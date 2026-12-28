#!/usr/bin/env node
/* ============================================================
   render-smoke.mjs — 渲染层冒烟测试（v5.2.3 新增）

   为什么需要它
   ------------
   2026-11 连续四轮出现同一类故障：**数据层全对、测试全绿、用户看不到东西**。

     · `content-visibility: auto` 把报告页 8 个板块永久掐死
       → 9 个 .rsec 都在 DOM 里，高度恒等于占位的 720px，
         innerText 只有 1153 字符，滚动也不补渲染
     · 对比页渲染抛异常 → 整页静默空白
     · `#/join` 死链 → 按钮点下去没反应

   三类问题的共同点：`tests/` 里 4160 行 Node 测试**一条都测不到**，
   因为没有任何一行碰过 `document`。
   这个文件补的就是这一层：真开一个浏览器，真数 DOM 节点，真读 innerText。

   依赖
   ----
   不装 npm 包。用 Node 内置 `node:child_process` 起本地静态服务，
   再用 CDP（Chrome DevTools Protocol）连本机已安装的 Chrome/Edge。
   找不到浏览器就 SKIP，不阻塞 CI。

   用法
   ----
     node tests/render-smoke.mjs             # 默认
     node tests/render-smoke.mjs --verbose   # 打印每条断言的实测值

   退出码
   ------
     0  全部通过（或浏览器不可用而跳过）
     1  有断言失败
   ============================================================ */

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERBOSE = process.argv.includes('--verbose');
/** --url=https://... 时直接测远端站点，不启本地服务 */
const REMOTE = (process.argv.find((a) => a.startsWith('--url=')) || '').slice(6).replace(/\/+$/, '');

let pass = 0;
let fail = 0;
const failures = [];
const line = (c = '─') => c.repeat(70);
const hr = (t) => { console.log(`\n${line()}`); console.log(`  ${t}`); console.log(line()); };

function check(name, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}${detail && VERBOSE ? ` · ${detail}` : ''}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` · ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` · ${detail}` : ''}`);
  }
}

/* ------------------------------------------------------------
   1 · 找一个能用的浏览器
   ------------------------------------------------------------ */

let PROFILE = '';

const CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  process.env.CHROME_PATH || '',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];

function findBrowser() {
  for (const p of CANDIDATES) {
    if (p && existsSync(p)) return p;
  }
  return null;
}

/* ------------------------------------------------------------
   1.5 · 极简 WebSocket 客户端
   ------------------------------------------------------------
   Node 20 没有全局 WebSocket（Node 21 才加，22 才稳定）。
   CI runner 用的是 node-version: '20'，直接 new WebSocket() 会
   `WebSocket is not defined` —— 实测在 GitHub Actions 上炸过一次。
   这里手写一个够用的客户端：握手 + 帧编解码 + ping/pong + 分片。
   只用 node:http 与 node:crypto，零依赖。
   ------------------------------------------------------------ */

class MiniWs {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.frags = [];
    this.onmessage = null;
    this.onclose = null;
    socket.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this._drain(); });
    socket.on('close', () => { if (this.onclose) this.onclose(); });
    socket.on('error', () => { if (this.onclose) this.onclose(); });
  }

  _drain() {
    for (;;) {
      if (this.buf.length < 2) return;
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (this.buf.length < off + 2) return;
        len = this.buf.readUInt16BE(off); off += 2;
      } else if (len === 127) {
        if (this.buf.length < off + 8) return;
        len = Number(this.buf.readBigUInt64BE(off)); off += 8;
      }
      let maskKey = null;
      if (masked) {
        if (this.buf.length < off + 4) return;
        maskKey = this.buf.subarray(off, off + 4); off += 4;
      }
      if (this.buf.length < off + len) return;
      const payload = Buffer.from(this.buf.subarray(off, off + len));
      if (maskKey) for (let i = 0; i < payload.length; i += 1) payload[i] ^= maskKey[i & 3];
      this.buf = this.buf.subarray(off + len);

      if (opcode === 0x9) { this._frame(payload, 0xA); continue; }   // ping → pong
      if (opcode === 0xA) continue;                                  // pong
      if (opcode === 0x8) { try { this.socket.end(); } catch { /* ignore */ } return; }

      this.frags.push(payload);
      if (fin) {
        const full = Buffer.concat(this.frags).toString('utf8');
        this.frags = [];
        if (this.onmessage) this.onmessage(full);
      }
    }
  }

  _frame(payload, opcode) {
    const maskKey = randomBytes(4);
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    const body = Buffer.from(payload);
    for (let i = 0; i < body.length; i += 1) body[i] ^= maskKey[i & 3];
    this.socket.write(Buffer.concat([header, maskKey, body]));
  }

  send(str) { this._frame(Buffer.from(str, 'utf8'), 0x1); }

  close() { try { this.socket.end(); } catch { /* ignore */ } }
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/** 连 CDP 的 ws:// 端点，返回带 send/onmessage/close 的对象 */
function connectWs(url) {
  const u = new URL(url);
  const key = randomBytes(16).toString('base64');
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });
    req.on('upgrade', (res, socket) => {
      const expect = createHash('sha1').update(key + WS_GUID).digest('base64');
      if (res.headers['sec-websocket-accept'] !== expect) {
        reject(new Error('WebSocket 握手校验失败'));
        return;
      }
      resolve(new MiniWs(socket));
    });
    req.on('error', reject);
    req.setTimeout(15000, () => reject(new Error('WebSocket 连接超时')));
    req.end();
  });
}

/* ------------------------------------------------------------
   2 · 极简 CDP 客户端（不依赖 puppeteer）
   ------------------------------------------------------------ */

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.events = [];
    ws.onmessage = (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || 'cdp error'));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    };
  }

  send(method, params = {}, sessionId = null) {
    this.id += 1;
    const id = this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const msg = { id, method, params };
      /* CDP 的 sessionId 是消息顶层字段，塞进 params 会变成未知参数 → 方法找不到 */
      if (sessionId) msg.sessionId = sessionId;
      this.ws.send(JSON.stringify(msg));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`cdp timeout: ${method}`));
        }
      }, 20000);
    });
  }
}

/** 等一个小睡（CDP 里没有 timer，用 Promise 包一层） */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------
   3 · 主流程
   ------------------------------------------------------------ */

async function main() {
  hr('渲染层冒烟测试（真浏览器 / 真 DOM）');

  /* ---- 3.0 先确认构建产物在 ---- */
  const indexHtml = path.join(ROOT, 'index.html');
  const distRoot = path.join(ROOT, 'dist');
  check('index.html 存在', existsSync(indexHtml));

  if (!existsSync(distRoot)) {
    console.log('\n  ! 没有 dist/，先跑 npm run build:pages。本次跳过浏览器部分。');
    return summary();
  }

  if (!REMOTE && !existsSync(distRoot)) {
    console.log('\n  ! 没有 dist/，先跑 npm run build:pages。本次跳过。');
    return summary({ skipped: true });
  }

  const chrome = findBrowser();
  if (!chrome) {
    console.log('\n  ! 没找到 Chrome / Chromium / Edge。');
    console.log('    这条测试需要真浏览器才能验证「元素是否真的渲染出来」。');
    console.log('    装一个，或设 CHROME_PATH 环境变量，或直接跳过（CI 里也跳过）。');
    console.log('\n  ⚠ SKIP —— 未验证');
    return summary({ skipped: true });
  }
  console.log(`  浏览器：${chrome.replace(/^.*\/([^/]+)$/, '$1')}`);

  /* ---- 3.1 起本地静态服务（或用 --url 直连远端） ---- */
  let server = { close() {} };
  let base;
  if (REMOTE) {
    base = REMOTE;
    console.log(`  直连远端：${base}`);
  } else {
    server = serveDist(distRoot);
    const port = await server.port;
    base = `http://127.0.0.1:${port}`;
    console.log(`  本地服务：${base}`);
  }

  /* ---- 3.2 起无头浏览器（每次用全新临时 profile，避免锁残留） ---- */
  PROFILE = mkdtempSync(path.join(tmpdir(), 'atlas-smoke-'));
  const browser = await launch(chrome);
  if (!browser) {
    server.close();
    return summary({ skipped: true });
  }

  try {
    await runChecks(browser, base);
  } finally {
    await browser.kill();
    server.close();
    try { rmSync(PROFILE, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  return summary();
}

/** 极简静态服务器：只服务 dist/，够用就行 */
function serveDist(root) {
  const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
  };
  const srv = createServer(async (req, res) => {
    try {
      let p = decodeURIComponent((req.url || '/').split('?')[0]);
      if (p === '/') p = '/index.html';
      const abs = path.join(root, p);
      if (!abs.startsWith(root)) { res.statusCode = 403; res.end(); return; }
      const buf = await readFile(abs);
      res.setHeader('content-type', MIME[path.extname(abs)] || 'application/octet-stream');
      res.end(buf);
    } catch {
      res.statusCode = 404;
      res.end('not found');
    }
  });
  const port = new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve(srv.address().port));
  });
  return { port, close: () => srv.close() };
}

/** 起浏览器 + 连 CDP */
async function launch(exe) {
  const proc = spawn(exe, [
    '--headless=new',
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    /* CI 容器里通常以 root 跑，且 /dev/shm 很小 —— 不加这两个会直接崩 */
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--user-data-dir=' + PROFILE,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  /* --remote-debugging-port=0 会把实际端口写到 stderr，格式：
     DevTools listening on ws://127.0.0.1:PORT/devtools/browser/xxx */
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('浏览器启动超时')), 25000);
    proc.stderr.on('data', (d) => {
      buf += d.toString();
      const m = buf.match(/ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[^\s]+/);
      if (m) { clearTimeout(timer); resolve(m[0]); }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`浏览器退出 code=${code}`)); });
  }).catch((e) => { console.log(`  ! ${e.message}`); return null; });

  if (!wsUrl) { proc.kill(); return null; }

  /* 连 CDP：Node 20 没有全局 WebSocket，用上面的 MiniWs */
  let ws;
  try {
    ws = await connectWs(wsUrl);
  } catch (e) {
    console.log(`  ! CDP 连接失败：${e.message}`);
    proc.kill();
    return null;
  }
  const cdp = new Cdp(ws);

  /* 开一个新 page target 并 attach */
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

  /* 把 sessionId 作为顶层字段带上 */
  const raw = cdp.send.bind(cdp);
  const session = {
    send: (method, params = {}) => raw(method, params, sessionId),
    _raw: raw,
    _sessionId: sessionId,
  };
  await session.send('Page.enable');
  await session.send('Runtime.enable');
  await session.send('Log.enable');
  await session.send('Network.enable');

  return {
    session,
    cdp,
    async kill() {
      try { ws.close(); } catch { /* ignore */ }
      proc.kill();
    },
  };
}

/* ------------------------------------------------------------
   4 · 断言
   ------------------------------------------------------------ */

async function runChecks(browser, base) {
  const s = browser.session;

  let nonce = 0;
  /**
   * 导航到某路由并等渲染真正稳定。
   *
   * 两个坑：
   *  1. 同 URL 的 Page.navigate 在 Chrome 里可能是 no-op，页面保留上一帧旧渲染
   *     —— 表现为「导入成功但页面没变」。所以每次带不同 nonce。
   *  2. 固定 sleep 在远端不可靠（GitHub Pages 首字节就慢）。
   *     改成轮询：等 #view-root 真的有子节点、且 loading 文案消失。
   */
  async function open(hash) {
    nonce += 1;
    await s.send('Page.navigate', { url: `${base}/?smoke=${nonce}${hash}` });
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      await sleep(150);
      const ready = await evalJson(`(() => {
        const root = document.querySelector('#view-root');
        const loading = document.querySelector('.loading');
        return {
          hasRoot: !!root,
          children: root ? root.children.length : 0,
          loading: !!loading,
          hasApi: !!(window.HumanAtlas && window.HumanAtlas.App)
        };
      })()`);
      if (ready.hasRoot && ready.children > 0 && !ready.loading) return;
    }
    console.log(`    ! ${hash || '#/'} 渲染超时（20s）`);
  }

  /** 在页面里取值 */
  async function evalJson(expr) {
    const { result, exceptionDetails } = await s.send('Runtime.evaluate', {
      expression: `(async () => { try { return JSON.stringify(await (${expr})); } catch (e) { return JSON.stringify({__err: String(e)}); } })()`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) return { __err: exceptionDetails.text };
    try { return JSON.parse(result.value); } catch { return { __err: 'parse' }; }
  }

  /* ============ 4.1 空态：干净 localStorage 下 #/report 应显示空态卡 ============ */
  await open('#/report');
  await s.send('Runtime.evaluate', { expression: 'localStorage.clear()' });
  await open('#/report');

  const emptyState = await evalJson(`{
    hasEmptyCard: !!document.querySelector('.empty-dossier'),
    rsec: document.querySelectorAll('.rsec').length,
    textLen: document.body.innerText.length
  }`);
  check('空态下显示「档案尚未启封」空态卡', emptyState.hasEmptyCard === true,
    JSON.stringify(emptyState));
  check('空态下不渲染任何 .rsec 板块', emptyState.rsec === 0, `rsec=${emptyState.rsec}`);

  /* ============ 4.2 导入 8 卷存档码 → 报告页必须真的出现内容 ============ */
  const CODE8 = process.env.SMOKE_CODE || 'HA4-BP8AGgsk____OSJYCApeBl1FLg9QJjokPj4uJCAqSDMoNTw3JTQuQP8qKz8OSS0POBMTPiIRGx4lQlURMz4wUTYoID48_________________________________________________________________________________________-mqjOaUtueUslg';

  const imported = await evalJson(`(() => {
    const r = window.HumanAtlas.importSoulCode(${JSON.stringify(CODE8)}, { merge: true });
    return { ok: !!r.ok, dims: Object.values(window.HumanAtlas.App.state.computedScores || {}).filter(Number.isFinite).length };
  })()`);
  /* 8 卷实测 59 维（vol1–8 声明维度去重后）—— 阈值取 55，留一点余量 */
  check('8 卷存档码可导入', imported.ok === true && imported.dims >= 55,
    `dims=${imported.dims}`);

  await open('#/report');
  const report = await evalJson(`{
    hasEmptyCard: !!document.querySelector('.empty-dossier'),
    rsec: document.querySelectorAll('.rsec').length,
    charts: document.querySelectorAll('.chart-card').length,
    textLen: document.body.innerText.length,
    heights: [...document.querySelectorAll('.rsec')].map(function(n){ return Math.round(n.getBoundingClientRect().height); })
  }`);

  check('导入后不再显示空态卡', report.hasEmptyCard === false);
  check('导入后有 10 个报告板块（含面具解剖室）', report.rsec === 10, `rsec=${report.rsec}`);
  check('导入后至少 3 张图表', (report.charts || 0) >= 3, `charts=${report.charts}`);

  /* 这一条是 content-visibility 事故的直接防线：
     当时 9 个板块高度全是 720（占位值），innerText 只有 1153。 */
  check('报告正文 ≥ 4000 字符（不是空壳）',
    (report.textLen || 0) >= 4000, `innerText=${report.textLen}`);
  check('没有任何板块高度恒等于 720 占位值',
    !(report.heights || []).every((h) => h === 720),
    `heights=${JSON.stringify(report.heights)}`);
  /* 折叠态的板块只有「标题 + 展开按钮」，实测 71px 是正常的。
     这里只要求：没有 0 高度的板块（那是真的没渲染）。 */
  check('所有板块高度都 > 40px（没有 0 高度空块）',
    (report.heights || []).every((h) => h > 40),
    `heights=${JSON.stringify(report.heights)}`);

  /* ============ 4.3 其他路由不白屏 ============ */
  const routes = [
    ['#/hub', '卷宗大厅'],
    ['#/guide', '导览'],
    ['#/compare', '双人对比'],
    ['#/express', '极速版'],
    ['#/johari', '印象盲盒'],
    ['#/squad', '群像星图'],
  ];

  for (const [hash, label] of routes) {
    await open(hash);
    const r = await evalJson(`{
      len: document.body.innerText.length,
      nodes: document.querySelectorAll('#view-root *').length,
      rootEmpty: (document.querySelector('#view-root') || {}).children.length === 0
    }`);
    check(`${label} ${hash} 有内容渲染`, r.len > 80 && r.nodes > 10 && !r.rootEmpty,
      `innerText=${r.len} nodes=${r.nodes}`);
  }

  /* ============ 4.3b 双人对比真 DOM 渲染全部 7 个生态位（含同行挚友） ============ */
  await open('#/compare');
  await evalJson(`(() => {
    const tas = document.querySelectorAll('.cmp-form textarea');
    if (tas.length >= 2) {
      tas[0].value = ${JSON.stringify(CODE8)};
      tas[0].dispatchEvent(new Event('input', { bubbles: true }));
      tas[1].value = ${JSON.stringify(CODE8)};
      tas[1].dispatchEvent(new Event('input', { bubbles: true }));
    }
    return tas.length;
  })()`);
  await sleep(500);
  const cmp7 = await evalJson(`{
    cards: document.querySelectorAll('.eco-card').length,
    hasCompanion: document.body.innerText.includes('同行挚友'),
    radarAxes: document.querySelectorAll('.chart-card svg polygon').length
  }`);
  check('双人对比页真 DOM 渲染全部 7 个生态位卡片（含同行挚友）',
    cmp7.cards === 7 && cmp7.hasCompanion,
    JSON.stringify(cmp7));

  /* ============ 4.4 单卷报告 ============ */
  await open('#/report/vol1');
  const vol1 = await evalJson(`{
    len: document.body.innerText.length,
    hasEmpty: !!document.querySelector('.empty-dossier'),
    secs: document.querySelectorAll('.rsec, .vol-report__sec').length
  }`);
  check('单卷报告 vol1 有内容', vol1.len > 800 && !vol1.hasEmpty,
    `innerText=${vol1.len}`);

  /* ============ 4.6 折叠：默认收起三块，且能展开 ============ */
  await open('#/report');   // 4.4 切走了，先切回来
  const fold0 = await evalJson(`{
    toggles: document.querySelectorAll('.rfold__toggle').length,
    opened: document.querySelectorAll('.rfold.is-open').length,
    firstExpandable: !!document.querySelector('.rfold__toggle')
  }`);
  check('报告页有 3 个可折叠板块', fold0.toggles === 3, `toggles=${fold0.toggles}`);
  check('默认全部收起', fold0.opened === 0, `opened=${fold0.opened}`);

  if (fold0.firstExpandable) {
    /* 用 .rfold__body 的实测高度判断，不用 innerText：
       折叠是靠 grid-template-rows: 0fr + overflow:hidden 做的，
       innerText 会把被裁剪的内容也算进去，测不出「有没有真的收起来」。 */
    const beforeH = await evalJson("Math.round(document.querySelector('.rfold__body').getBoundingClientRect().height)");
    await s.send('Runtime.evaluate', { expression: "document.querySelector('.rfold__toggle').click()" });
    await sleep(600);
    const after = await evalJson(`{
      h: Math.round(document.querySelector('.rfold__body').getBoundingClientRect().height),
      opened: document.querySelectorAll('.rfold.is-open').length,
      aria: document.querySelector('.rfold__toggle').getAttribute('aria-expanded')
    }`);
    check('展开后 body 从 0 高度长出来',
      beforeH <= 2 && after.h > 100 && after.opened === 1 && after.aria === 'true',
      `height ${beforeH} → ${after.h}`);
  }

  /* ============ 4.7 新能力真实 DOM 端到端交互验证 ============ */
  const byokDom = await evalJson(`(() => {
    const panel = document.querySelector('#byok-panel');
    const ollama = [...document.querySelectorAll('.byok-preset')].find((b) => b.textContent.includes('Ollama'));
    if (ollama) ollama.click();
    const url = panel?.querySelector('input[type="url"]')?.value || '';
    return { hasPanel: !!panel, ollamaUrl: url };
  })()`);
  check('报告页含 BYOK AI 面板且预设切换正常',
    byokDom.hasPanel && byokDom.ollamaUrl.includes('11434'),
    JSON.stringify(byokDom));

  // 主题 10 题切面微诊断 + budget < 100 草稿拦截 + impulse_3s 直觉锁定
  await open('#/express/pack/rel');
  const packIntro = await evalJson(`{
    len: document.body.innerText.length,
    hasRel: document.body.innerText.includes('亲密与依恋剧本'),
    hasStart: !!document.querySelector('.express-actions button')
  }`);
  check('主题切面微诊断 #/express/pack/rel 可打开',
    packIntro.hasRel && packIntro.hasStart && packIntro.len > 120,
    JSON.stringify(packIntro));

  // 筹码题只填 10 点（<100）时只能存草稿，不计入正式已答数
  await open('#/quiz/vol6');
  await evalJson(`(() => {
    const slider = document.querySelector('.budget input[type="range"]');
    if (slider) {
      slider.value = '10';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }
  })()`);
  await sleep(150);
  const vol6Draft = await evalJson(`(() => {
    const st = window.HumanAtlas.App.state;
    const rec = st.answersByVolume?.vol6?.v6_q01;
    return {
      isDraft: !!rec?.draft,
      doneCount: Object.values(st.answersByVolume?.vol6 || {}).filter((x) => x && !x.draft).length
    };
  })()`);
  check('budget_100 未满 100 时只写 draft 不计入已答数',
    vol6Draft.isDraft && vol6Draft.doneCount === 0,
    JSON.stringify(vol6Draft));

  // impulse_3s：首次选中即进入直觉锁定，点击手滑改选解锁后可改写
  await evalJson(`(() => {
    window.HumanAtlas.App.state.inProgress.vol3 = { currentIdx: 2, updatedAt: Date.now() };
    localStorage.setItem('human-atlas::state::v4', JSON.stringify(window.HumanAtlas.App.state));
  })()`);
  await open('#/quiz/vol3');
  const impFlow = await evalJson(`(() => {
    const autoBtn = document.querySelector('.auto-toggle');
    if (autoBtn && autoBtn.getAttribute('aria-pressed') === 'true') autoBtn.click();
    const opts = document.querySelectorAll('.opt');
    if (!opts.length) return { ok: false, reason: 'no opts' };
    opts[0].click();
    const lockedAfterPick = !!document.querySelector('.impulse-halo.is-locked');
    const optDisabled = !!document.querySelector('.opt')?.disabled;
    const unlockBtn = document.querySelector('.impulse-unlock');
    if (unlockBtn) unlockBtn.click();
    const lockedAfterUnlock = !!document.querySelector('.impulse-halo.is-locked');
    return { ok: true, lockedAfterPick, optDisabled, lockedAfterUnlock };
  })()`);
  check('impulse_3s 选中后锁定直觉、显式解锁可改选',
    impFlow.ok && impFlow.lockedAfterPick && impFlow.optDisabled && !impFlow.lockedAfterUnlock,
    JSON.stringify(impFlow));

  // 双人对比页「我以为的 TA」投射对照抽屉
  await open('#/compare');
  const projFlow = await evalJson(`(() => {
    const det = document.querySelector('#cmp-projection');
    if (det) det.open = true;
    const qs = [...document.querySelectorAll('.cmp-proj__q')];
    qs.slice(0, 6).forEach((q) => {
      const btn = q.querySelector('.cmp-proj__dot, .cmp-proj__opt');
      if (btn) btn.click();
    });
    const applyBtn = [...document.querySelectorAll('.cmp-proj__foot button')].find((b) => b.textContent.includes('填入左侧'));
    if (applyBtn) applyBtn.click();
    const tas = document.querySelectorAll('.cmp-form textarea');
    if (tas[1]) {
      tas[1].value = ${JSON.stringify(CODE8)};
      tas[1].dispatchEvent(new Event('input', { bubbles: true }));
    }
    return { qCount: qs.length, hasApply: !!applyBtn && !applyBtn.disabled };
  })()`);
  await sleep(400);
  const projInsight = await evalJson(`({
    hasInsight: !!document.querySelector('.cmp-proj__insight'),
    rowCount: document.querySelectorAll('.cmp-proj__row').length,
    shareBtns: document.querySelectorAll('.cmp-share-bar button').length,
    projBtn: !!document.querySelector('.cmp-proj__insight button')
  })`);
  check('双人对比「我以为的 TA」投射抽屉可算出投射偏差透视且含战报按钮',
    projFlow.qCount === 10 && projFlow.hasApply && projInsight.hasInsight && projInsight.rowCount > 0 && projInsight.shareBtns >= 2 && projInsight.projBtn,
    JSON.stringify({ ...projFlow, ...projInsight }));

  // 战报图 Canvas PNG 真浏览器生成能力验证
  await open('#/report');
  const posterSmoke = await evalJson(`(async () => {
    const dualBtn = !!document.querySelector('.dual-export-row button');
    const mod = await import('/src/components/Exporter.js');
    const dualBlob = await mod.exportDualStatePoster({
      archetype: { best: { name: '古典守门人', psych_tag: '原则守卫' } },
      dual: { flourish: '舒展表现', underPressure: '高压反应', style: { name: '理智冻结', trigger: '失控', brake: '先撤退' } },
      scores: { sin_pride: 60, virtue_kindness: 55 },
    }, {
      theme: 'light',
      nickname: 'Smoke',
      sandbox: { scores: { sin_pride: 76, virtue_kindness: 39 }, rising: [['sin_pride', 16]], falling: [['virtue_kindness', -16]] },
      dimMap: { sin_pride: { name: '傲慢' }, virtue_kindness: { name: '仁慈' } },
    });
    const cmpBlob = await mod.exportComparePoster({
      res: {
        overall: 82, grade: { id: 'A', name: '深度同盟', desc: '稳固默契' },
        common: ['vol1'], dims: ['sin_pride'], sync: { value: 78 }, collisions: [],
        resonances: [{ title: '原则共振' }], topGaps: [],
      },
      eco: { list: [{ id: 'partner', name: '长期伴侣', value: 76 }] },
      nameA: 'A',
      nameB: 'B',
      isProjection: true,
      projectionDiffs: [{ dim: 'sin_pride', a: 72, b: 48, signed: 24 }],
      dimMap: { sin_pride: { name: '傲慢' } },
    }, { theme: 'dark' });
    return {
      dualBtn,
      dualType: dualBlob?.type,
      dualSize: dualBlob?.size || 0,
      cmpType: cmpBlob?.type,
      cmpSize: cmpBlob?.size || 0,
    };
  })()`);
  check('双态对比卡与合盘/投射战报卡真 Canvas 可导出非空 PNG',
    posterSmoke.dualBtn
      && posterSmoke.dualType === 'image/png' && posterSmoke.dualSize > 10000
      && posterSmoke.cmpType === 'image/png' && posterSmoke.cmpSize > 10000,
    JSON.stringify(posterSmoke));

  /* ============ 4.4b Wave 1 新功能真浏览器端到端冒烟 ============ */

  // 1) budget_100 配满 100 后调低至 <100 实时回落草稿且禁止前进
  await open('#/quiz/vol6');
  const b100Guard = await evalJson(`(() => {
    const sliders = [...document.querySelectorAll('.budget input[type="range"]')];
    if (!sliders.length) return { ok: false };
    sliders[0].value = '100';
    sliders[0].dispatchEvent(new Event('input', { bubbles: true }));
    const afterFull = window.HumanAtlas.App.state.answersByVolume?.vol6?.v6_q01;
    sliders[0].value = '40';
    sliders[0].dispatchEvent(new Event('input', { bubbles: true }));
    const afterDrop = window.HumanAtlas.App.state.answersByVolume?.vol6?.v6_q01;
    const nextBtn = [...document.querySelectorAll('.quiz__foot button')].find((b) => b.textContent.includes('下一题'));
    if (nextBtn) nextBtn.click();
    const stillQ1 = document.querySelector('.q-meta__no')?.textContent?.trim();
    return { ok: true, fullNotDraft: !!afterFull && !afterFull.draft, dropIsDraft: !!afterDrop?.draft, stillQ1 };
  })()`);
  check('budget_100 配满 100 后调低会降级草稿并阻止前进',
    b100Guard.ok && b100Guard.fullNotDraft && b100Guard.dropIsDraft && b100Guard.stillQ1 === 'Q 01',
    JSON.stringify(b100Guard));

  // 2) 乔哈里窗 HA4J 回传码导入 + 多好友聚合 + 盲盒战报按钮
  await open('#/johari');
  const johariWave1 = await evalJson(`(async () => {
    const jmod = await import('/src/core/johari.js');
    const c1 = jmod.encodeJohari(Object.fromEntries(jmod.JOHARI_DIMS.map((d, i) => [d, i === 0 ? 100 : 66])), '伴侣A');
    const c2 = jmod.encodeJohari(Object.fromEntries(jmod.JOHARI_DIMS.map((d, i) => [d, i === 0 ? 0 : 66])), '同事B');
    const inbox = document.querySelector('#johari-inbox');
    const guestEntry = !!document.querySelector('#johari-guest-entry');
    if (!inbox) return { ok: false, guestEntry };
    const ta = inbox.querySelector('textarea');
    const addBtn = [...inbox.querySelectorAll('button')].find((b) => b.textContent.includes('拆开并归档'));
    ta.value = c1; addBtn.click();
    ta.value = c2; addBtn.click();
    return {
      ok: true,
      guestEntry,
      tabCount: inbox.querySelectorAll('.johari-tab, .johari-tab-wrap').length,
      divRows: inbox.querySelectorAll('.johari-div__row').length,
      shareBtns: document.querySelectorAll('#johari-inbox-share button').length,
    };
  })()`);
  check('乔哈里窗支持 2 位好友 HA4J 回传聚合、情境分歧榜与战报导出',
    johariWave1.ok && johariWave1.guestEntry && johariWave1.tabCount >= 3 && johariWave1.divRows > 0 && johariWave1.shareBtns >= 2,
    JSON.stringify(johariWave1));

  // 3) 双人合盘邀约链接 #/compare?with=<CODE8> + 本地关系簿 + 双人 AI 精读密文
  await open(`#/compare?with=${encodeURIComponent(CODE8)}`);
  await sleep(300);
  const cmpWave1 = await evalJson(`(() => {
    const hasBanner = !!document.querySelector('#cmp-invite-banner');
    const hasAi = !!document.querySelector('#cmp-ai-prompt');
    const saveBtn = [...document.querySelectorAll('#cmp-peer-book button')].find((b) => b.textContent.includes('收藏'));
    if (saveBtn && !saveBtn.disabled) saveBtn.click();
    const peerChips = document.querySelectorAll('#cmp-peer-book .peer-chip').length;
    return { hasBanner, hasAi, peerChips, resultLen: (document.querySelector('#cmp-result')?.innerText || '').length };
  })()`);
  check('双人邀约链接自动成盘，支持本地关系簿收藏与双人 AI 密文',
    cmpWave1.hasBanner && cmpWave1.hasAi && cmpWave1.peerChips >= 1 && cmpWave1.resultLen > 120,
    JSON.stringify(cmpWave1));

  // 4) 群像星图预填本人 + 关系簿 + 群像战报与小队 AI 密文
  await open('#/squad');
  const squadWave1 = await evalJson(`(() => {
    const tas = [...document.querySelectorAll('.squad-slot textarea')];
    const selfFilled = tas[0] && tas[0].value.trim().startsWith('HA4-');
    if (tas[1]) tas[1].value = ${JSON.stringify(CODE8)};
    if (tas[2]) tas[2].value = ${JSON.stringify(CODE8)};
    const genBtn = [...document.querySelectorAll('.squad-input button')].find((b) => b.textContent.includes('生成群像'));
    if (genBtn) genBtn.click();
    return {
      selfFilled,
      hasPeerBook: !!document.querySelector('#squad-peer-book'),
      shareBtns: document.querySelectorAll('#squad-share-bar button').length,
      hasAi: !!document.querySelector('#squad-ai-prompt'),
    };
  })()`);
  check('群像星图自动预填本人档案并渲染战报卡与小队 AI 密文',
    squadWave1.selfFilled && squadWave1.hasPeerBook && squadWave1.shareBtns >= 2 && squadWave1.hasAi,
    JSON.stringify(squadWave1));

  // 5) 微诊/极速简报：推荐下一卷 + 战报卡按钮 + 重做强确认退回弹窗
  await open('#/express/pack/rel/result');
  const expWave1 = await evalJson(`(() => {
    const shareBtns = document.querySelectorAll('#express-share-bar button').length;
    const nextCards = document.querySelectorAll('.express-next__item').length;
    const redoBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.includes('重做这'));
    if (redoBtn) redoBtn.click();
    const hasDialog = !!document.querySelector('.dialog');
    const dialogText = document.querySelector('.dialog')?.innerText || '';
    const closeBtn = document.querySelector('.dialog__x');
    if (closeBtn) closeBtn.click();
    return { shareBtns, nextCards, hasDialog, hasWarn: dialogText.includes('确认') };
  })()`);
  check('快诊简报具备战报卡按钮、推荐下一卷与重做强确认退回弹窗',
    expWave1.shareBtns >= 2 && expWave1.nextCards >= 1 && expWave1.hasDialog && expWave1.hasWarn,
    JSON.stringify(expWave1));

  // 6) 新增三套战报卡真 Canvas PNG 导出验证（极速/快诊、乔哈里窗、群像星图）
  const extraPosters = await evalJson(`(async () => {
    const mod = await import('/src/components/Exporter.js');
    const exBlob = await mod.exportExpressPoster({
      title: '亲密与依恋剧本', packId: 'rel', nickname: 'Smoke', answered: 10, total: 10, dimCount: 16, maskVal: 42,
      gifts: [{ gift_title: '温柔共情', gift_desc: '敏锐接住情绪', strength: 74 }],
      shadows: [{ shadow_title: '过度揣测', shadow_desc: '容易反复确认', strength: 68 }],
      dims: [{ id: 'att_anxiety', score: 72 }, { id: 'att_avoidance', score: 38 }],
      dimMap: { att_anxiety: { name: '依恋焦虑' }, att_avoidance: { name: '依恋回避' } },
    }, { theme: 'light' });
    const jBlob = await mod.exportJohariPoster({
      title: '多视角共识乔哈里窗', subtitle: '2 位好友均值',
      res: { open: [{ dim: 'big5_order', self: 75, friend: 70 }], blind: [{ dim: 'sin_pride', self: 30, friend: 80 }], facade: [], unknown: [], agreement: 78 },
      dimMap: { big5_order: { name: '秩序' }, sin_pride: { name: '自尊' } },
    }, { theme: 'dark' });
    const sqBlob = await mod.exportSquadPoster({
      members: [{ name: '甲' }, { name: '乙' }, { name: '丙' }],
      roles: [
        { name: '甲', role: 'anchor', roleFit: 78 },
        { name: '乙', role: 'igniter', roleFit: 74 },
        { name: '丙', role: 'risk', roleFit: 71 },
      ],
      roleMetaFn: (id) => ({ name: id, desc: '角色描述' }),
      aff: { matrix: [[100, 72, 65], [72, 100, 68], [65, 68, 100]], best: { i: 0, j: 1, score: 72 }, worst: { i: 0, j: 2, score: 65 } },
      cov: { gaps: [{ name: '长远规划', max: 52, avg: 48 }], strong: [] },
      charter: ['保持透明分工。', '定期复盘节奏。'],
    }, { theme: 'light' });
    return {
      exSize: exBlob?.size || 0, exType: exBlob?.type,
      jSize: jBlob?.size || 0, jType: jBlob?.type,
      sqSize: sqBlob?.size || 0, sqType: sqBlob?.type,
    };
  })()`);
  check('极速/快诊、乔哈里窗与群像星图三套新战报卡真 Canvas 可导出非空 PNG',
    extraPosters.exType === 'image/png' && extraPosters.exSize > 10000
      && extraPosters.jType === 'image/png' && extraPosters.jSize > 10000
      && extraPosters.sqType === 'image/png' && extraPosters.sqSize > 10000,
    JSON.stringify(extraPosters));

  /* ============ 4.4 Wave 2 (P1) 真浏览器冒烟断言 ============ */
  // 1) 导览页与大厅情境导诊台
  await open('#/guide');
  const guideSc = await evalJson(`(() => {
    const pills = [...document.querySelectorAll('#guide-scenario-desk .scenario-pill')];
    if (pills.length) pills[0].click();
    return { count: pills.length };
  })()`);
  await sleep(180);
  const hubSc = await evalJson(`(() => ({
    hash: location.hash,
    hasActive: !!document.querySelector('#hub-scenario-desk .scenario-active'),
    hits: document.querySelectorAll('.vol-card.is-scenario-hit').length,
  }))()`);
  check('情境导诊台支持从导览页选中并在大厅置顶路线与高亮卷卡',
    guideSc.count === 6 && hubSc.hasActive,
    JSON.stringify({ guideSc, hubSc }));

  // 2) 答题舱题号胶囊导航
  await open('#/quiz/vol1');
  const jumpCheck = await evalJson(`(() => {
    const tgl = document.querySelector('.quiz-jump__toggle');
    if (!tgl) return { ok: false };
    tgl.click();
    const pills = document.querySelectorAll('.quiz-jump__grid .quiz-pill');
    const before = document.querySelector('.quiz__count')?.textContent || '';
    if (pills[2]) pills[2].click();
    const after = document.querySelector('.quiz__count')?.textContent || '';
    return { ok: true, pillCount: pills.length, before, after };
  })()`);
  check('答题舱题号胶囊导航可展开并跳转题目',
    jumpCheck.ok && jumpCheck.pillCount >= 16 && jumpCheck.after.includes('03'),
    JSON.stringify(jumpCheck));

  // 3) 关系实验室导航 + 全息报告第二辑图谱 + 动态章节编号 + 面具解剖室 + BYOK 主题模板 + 单卷下一站
  await evalJson(`(() => {
    localStorage.setItem('human-atlas::state::v4', JSON.stringify(window.HumanAtlas.App.state));
  })()`);
  await open(`#/report`);
  await evalJson(`(() => {
    const st = window.HumanAtlas.App.state;
    const raw = ${JSON.stringify(CODE8)};
    if (window.HumanAtlas.importSoulCode) window.HumanAtlas.importSoulCode(raw);
  })()`);
  await sleep(150);
  await open('#/report');
  const w2Report = await evalJson(`(() => {
    const navText = [...document.querySelectorAll('.nav a, nav a')].map((a) => a.textContent.trim()).join('|');
    const nos = [...document.querySelectorAll('.rsec__no')].map((n) => n.textContent.trim());
    const uniqNos = new Set(nos).size === nos.length;
    const hasMaskAnatomy = !!document.querySelector('#r-mask-lab');
    const tplCount = document.querySelectorAll('#byok-panel .byok-tpl').length;
    const testBtn = [...document.querySelectorAll('#byok-panel button')].some((b) => b.textContent.includes('测试连通性'));
    const hasSeriesTabs = document.body.innerText.includes('第一辑 · 本源图谱') && document.body.innerText.includes('第二辑 · 破圈深水');
    return { navText, nos, uniqNos, hasMaskAnatomy, tplCount, testBtn, hasSeriesTabs };
  })()`);
  check('关系实验室顶栏、双 Tab 图谱、动态章节无重号、面具解剖室与 BYOK 升级正常渲染',
    w2Report.navText.includes('关系实验室')
      && w2Report.uniqNos
      && w2Report.hasMaskAnatomy
      && w2Report.hasSeriesTabs
      && w2Report.tplCount === 4
      && w2Report.testBtn,
    JSON.stringify(w2Report));

  // 4) 单卷报告底部下一站推荐卡片
  await open('#/report/vol1');
  const nextStation = await evalJson(`(() => ({
    exists: !!document.querySelector('#vol-next-station'),
    text: document.querySelector('#vol-next-station')?.innerText || '',
  }))()`);
  check('单卷报告底部渲染下一站解锁推荐卡片',
    nextStation.exists && nextStation.text.includes('Vol.'),
    JSON.stringify(nextStation));

  // 5) 清理导诊偏好以免污染后续检查
  await evalJson(`localStorage.removeItem('human-atlas::activeScenario')`);

  /* ============ 4.4c P0/P1 回归冒烟（带参数乔哈里链接 / 长图海报 / 单卷重测） ============ */
  const jParamCode = await evalJson(`(async () => {
    const jmod = await import('/src/core/johari.js');
    return jmod.encodeJohari(Object.fromEntries(jmod.JOHARI_DIMS.map((d) => [d, 60])), '外链好友');
  })()`);
  await open(`#/johari/${jParamCode}?from=singlemessage`);
  const jParamCheck = await evalJson(`({
    hasError: document.body.innerText.includes('印象码无法解析'),
    qCount: document.querySelectorAll('.johari-q').length,
  })`);
  check('乔哈里邀约链接带微信 ?from= 参数时仍正常加载 12 题盲猜',
    !jParamCheck.hasError && jParamCheck.qCount === 12,
    JSON.stringify(jParamCheck));

  await open('#/report');
  const longPosterCheck = await evalJson(`(async () => {
    const mod = await import('/src/components/Exporter.js');
    const rep = {
      archetype: { best: { name: '古典守门人', latin: 'The Gatekeeper', keywords: ['秩序', '克制'], verdict: '稳固而清醒。' } },
      scores: { big5_open: 62, big5_order: 74, big5_assert: 55, big5_compassion: 66, big5_compliance: 58, big5_rumination: 48, light_humanism: 70, dark_mach: 40 },
      gifts: [{ name: '秩序', gift_title: '有序推进', gift_desc: '稳定落地复杂事务' }],
      shadows: [{ name: '警觉', shadow_title: '过度设防', shadow_desc: '难以彻底松弛' }],
      cross: [
        { id: 'CR_01', tag: '核心张力', title: '跨卷示例一', insight: '第一条跨卷读心洞察文案，用来验证长图卡片不会把绝对 Y 累加到下一张卡片。' },
        { id: 'CR_02', tag: '行为镜像', title: '跨卷示例二', insight: '第二条跨卷读心洞察文案，同样需要落在 2800px 画布内部。' },
      ],
      values: [{ name: '自由' }, { name: '尊严' }],
      dimRows: [{ name: '秩序', score: 74 }, { name: '开放', score: 62 }],
      completed: ['vol1', 'vol2', 'vol3'],
      totalVolumes: 16,
      mask: { value: 42 },
    };
    const blob = await mod.exportPoster(rep, { long: true, theme: 'light', nickname: 'Smoke' });
    return { type: blob?.type, size: blob?.size || 0 };
  })()`);
  check('全景长图 PNG（含跨卷读心卡片）真 Canvas 可正常导出',
    longPosterCheck.type === 'image/png' && longPosterCheck.size > 10000,
    JSON.stringify(longPosterCheck));

  await open('#/report/vol1');
  const retakeCheck = await evalJson(`(async () => {
    const beforeDone = window.HumanAtlas.App.state.completedVolumes.includes('vol1');
    const vol1Dims = window.HumanAtlas.DATA.volumes.vol1.dimensions || [];
    const beforeDims = vol1Dims.filter((d) => Number.isFinite(window.HumanAtlas.App.state.computedScores?.[d])).length;
    const retakeBtn = [...document.querySelectorAll('.report-actions button')].find((b) => /重新作答此卷|重测/.test(b.textContent));
    if (!retakeBtn) return { ok: false, reason: 'no retake btn' };
    retakeBtn.click();
    const confirmBtn = [...document.querySelectorAll('.dialog__foot button')].find((b) => /重测/.test(b.textContent));
    if (!confirmBtn) return { ok: false, reason: 'no confirm btn' };
    confirmBtn.click();
    const afterDone = window.HumanAtlas.App.state.completedVolumes.includes('vol1');
    const afterDims = vol1Dims.filter((d) => Number.isFinite(window.HumanAtlas.App.state.computedScores?.[d])).length;
    return { ok: true, beforeDone, beforeDims, afterDone, afterDims };
  })()`);
  check('单卷报告点击重测确认后会真实清除 App.state.completedVolumes 与该卷维度分',
    retakeCheck.ok && retakeCheck.beforeDone && !retakeCheck.afterDone && retakeCheck.beforeDims > 0 && retakeCheck.afterDims === 0,
    JSON.stringify(retakeCheck));

  /* ============ 4.4d Wave 3A (HA-1..HA-5) 真浏览器 E2E 冒烟 ============ */
  await evalJson(`(() => {
    window.HumanAtlas.importSoulCode(${JSON.stringify(CODE8)}, { merge: true });
    return true;
  })()`);
  await open('#/report');
  const ha1Check = await evalJson(`(() => {
    const toggle = document.querySelector('.arch-drawer__toggle');
    if (toggle) toggle.click();
    const dualCards = document.querySelectorAll('.arch-dual-card').length;
    const archCards = document.querySelectorAll('.arch-mini').length;
    const archFold = document.querySelector('#r-archives .rfold__toggle');
    if (archFold) archFold.click();
    const totalRows = document.querySelectorAll('.solo-micro__row').length;
    const search = document.querySelector('.solo-micro__search');
    if (search) { search.value = '傲慢'; search.dispatchEvent(new Event('input', { bubbles: true })); }
    const filteredRows = document.querySelectorAll('.solo-micro__row').length;
    const firstRow = document.querySelector('.solo-micro__row');
    if (firstRow) firstRow.click();
    const hasDrawer = !!document.querySelector('.solo-micro__drawer')?.innerText?.includes('原题证据溯源');
    if (search) { search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true })); }
    return { dualCards, archCards, totalRows, filteredRows, hasDrawer };
  })()`);
  check('HA-1 36 原型双轨抽屉、127 维显微镜检索与单维溯源抽屉正常渲染',
    ha1Check.dualCards === 2 && ha1Check.archCards === 36 && ha1Check.totalRows >= 50
      && ha1Check.filteredRows >= 1 && ha1Check.filteredRows < ha1Check.totalRows && ha1Check.hasDrawer,
    JSON.stringify(ha1Check));

  const ha2Solo = await evalJson(`(() => {
    const rng = document.querySelector('#r-sandbox input[type="range"]');
    if (rng) { rng.value = '12'; rng.dispatchEvent(new Event('input', { bubbles: true })); }
    return new Promise((resolve) => setTimeout(() => {
      const text = document.querySelector('#sandbox-chain')?.innerText || '';
      resolve({ ok: text.includes('电量引发的结构连锁反应') && text.length > 30, len: text.length });
    }, 120));
  })()`);
  check('HA-2 压力沙盒拖至 12 实时更新联动连锁面板', ha2Solo.ok, JSON.stringify(ha2Solo));

  const ha3Check = await evalJson(`(async () => {
    const sealBtn = document.querySelector('#timeline-seal-btn');
    const ta = document.querySelector('#r-timeline textarea');
    const saveCodeBtn = [...document.querySelectorAll('#r-timeline button')].find((b) => b.textContent.includes('收进时光库'));
    if (ta && saveCodeBtn) { ta.value = ${JSON.stringify(CODE8)}; saveCodeBtn.click(); }
    if (sealBtn) sealBtn.click();
    const hasCurve = !!document.querySelector('.timeline-curve-svg');
    const expBtn = document.querySelector('.mirror-card .exp-add-btn');
    if (expBtn) expBtn.click();
    const btnSaved = !!expBtn?.classList.contains('is-saved');
    const trackerCount = document.querySelectorAll('#alchemy-experiments .exp-item').length;
    const mod = await import('/src/components/Exporter.js');
    const capBlob = await mod.exportCapsulePoster({
      nickname: 'Smoke',
      past: { tag: '过去', stamp: '2025-11', maskIndex: 42, completedCount: 8, archetype: '古典守门人' },
      now: { tag: '此刻', stamp: '2026-12', maskIndex: 48, completedCount: 16, archetype: '丝绒棋手' },
      diff: { rows: [1, 2, 3], meanShift: 2.5, verdict: '局部稳步演化', top5: [{ name: '傲慢', past: 45, now: 58, delta: 13 }] },
    }, { theme: 'light' });
    return { hasCurve, btnSaved, trackerCount, capType: capBlob?.type, capSize: capBlob?.size || 0 };
  })()`);
  check('HA-3 时间胶囊 2.0 封存/折线图/战报 PNG 与炼金实验本持久化正常',
    ha3Check.hasCurve && ha3Check.btnSaved && ha3Check.trackerCount >= 1
      && ha3Check.capType === 'image/png' && ha3Check.capSize > 10000,
    JSON.stringify(ha3Check));

  await open(`#/compare?with=${encodeURIComponent(CODE8)}`);
  await sleep(350);
  const ha2Cmp = await evalJson(`(() => {
    const det = document.querySelector('#cmp-stress');
    if (det) det.open = true;
    const preset = [...document.querySelectorAll('#cmp-stress button')].find((b) => b.textContent.includes('深夜双双耗竭'));
    if (preset) preset.click();
    const ecoRows = document.querySelectorAll('.cmp-stress__eco').length;
    const swA = document.querySelector('#subtext-switch button[data-side="a"]');
    if (swA) swA.click();
    const swOk = !swA || swA.classList.contains('is-on');
    const hasCmpByok = !!document.querySelector('#cmp-byok-panel');
    return { ecoRows, swOk, hasCmpByok };
  })()`);
  check('HA-2 & HA-4 双人高压冲突模拟、潜台词双向切换与 BYOK 面板正常',
    ha2Cmp.ecoRows === 7 && ha2Cmp.swOk && ha2Cmp.hasCmpByok,
    JSON.stringify(ha2Cmp));

  await open('#/squad');
  const ha4Squad = await evalJson(`(() => {
    const tas = [...document.querySelectorAll('.squad-slot textarea')];
    if (tas[0] && !tas[0].value.trim()) tas[0].value = ${JSON.stringify(CODE8)};
    if (tas[1]) tas[1].value = ${JSON.stringify(CODE8)};
    if (tas[2]) tas[2].value = ${JSON.stringify(CODE8)};
    const genBtn = [...document.querySelectorAll('.squad-input button')].find((b) => b.textContent.includes('生成群像'));
    if (genBtn) genBtn.click();
    const hasRadar = !!document.querySelector('#squad-radar svg');
    const cellBtn = document.querySelector('.aff-cell-btn');
    if (cellBtn) cellBtn.click();
    const drawerOpen = document.querySelector('#squad-pair-drawer')?.style?.display === 'block';
    const hasPatch = !!document.querySelector('#squad-patch');
    const hasSqByok = !!document.querySelector('#squad-byok-panel');
    return { hasRadar, drawerOpen, hasPatch, hasSqByok };
  })()`);
  check('HA-4 群像能力包络雷达、缘分矩阵点击穿透、补位蓝图与 BYOK 面板正常',
    ha4Squad.hasRadar && ha4Squad.drawerOpen && ha4Squad.hasPatch && ha4Squad.hasSqByok,
    JSON.stringify(ha4Squad));

  await open('#/johari');
  const ha4Johari = await evalJson(`(() => ({
    hasAiBar: !!document.querySelector('#johari-ai-prompt'),
    hasByok: !!document.querySelector('#johari-byok-panel'),
  }))()`);
  check('HA-4 乔哈里窗具备 AI 精读密文按钮与 BYOK 面板',
    ha4Johari.hasAiBar && ha4Johari.hasByok,
    JSON.stringify(ha4Johari));

  await open('#/hub');
  const ha5Hub = await evalJson(`(() => {
    const profCard = [...document.querySelectorAll('.tool-card')].find((b) => b.textContent.includes('切换本地档案'));
    if (profCard) profCard.click();
    const inp = document.querySelector('.profiles-create input');
    const addBtn = document.querySelector('.profiles-create button');
    if (inp && addBtn) { inp.value = '访客冒烟'; addBtn.click(); }
    const countAfterAdd = document.querySelectorAll('.profile-row').length;
    const delBtn = document.querySelector('.profile-row__del');
    if (delBtn) delBtn.click();
    const closeBtn = document.querySelector('.dialog__x');
    if (closeBtn) closeBtn.click();
    const impCard = [...document.querySelectorAll('.tool-card')].find((b) => b.textContent.includes('导入存档码'));
    if (impCard) impCard.click();
    const hasFileIn = !!document.querySelector('.import-dropzone input[type="file"]');
    const closeBtn2 = document.querySelector('.dialog__x');
    if (closeBtn2) closeBtn2.click();
    return { hasProfCard: !!profCard, countAfterAdd, hasFileIn };
  })()`);
  check('HA-5 多档案槽位新建/清理与导入弹窗 .json 文件控件正常',
    ha5Hub.hasProfCard && ha5Hub.countAfterAdd === 2 && ha5Hub.hasFileIn,
    JSON.stringify(ha5Hub));

  /* ============ 4.4e Wave 3B (HA-6..HA-9) 真浏览器 E2E 冒烟 ============ */
  // HA-6: 注入 vol12 / vol15 分数验证九型九芒星与 TKI×PAC 冲突剧场图
  await evalJson(`(() => {
    const st = window.HumanAtlas.App.state;
    Object.assign(st.computedScores, {
      enn_1: 62, enn_2: 48, enn_3: 55, enn_4: 74, enn_5: 84, enn_6: 58, enn_7: 44, enn_8: 52, enn_9: 60,
      inst_sp: 78, inst_sx: 64, inst_so: 42,
      tki_competing: 50, tki_collaborating: 80, tki_compromising: 66, tki_avoiding: 38, tki_accommodating: 46,
      pac_parent: 54, pac_adult: 82, pac_child: 34,
    });
    if (!st.completedVolumes.includes('vol12')) st.completedVolumes.push('vol12');
    if (!st.completedVolumes.includes('vol15')) st.completedVolumes.push('vol15');
    localStorage.setItem('human-atlas::state::v4', JSON.stringify(st));
    return true;
  })()`);
  await open('#/report/vol12');
  const ha6v12 = await evalJson(`({
    hasSvg: !!document.querySelector('.enneagram-svg'),
    nodes: document.querySelectorAll('.enneagram-svg [data-enn]').length,
    instRows: document.querySelectorAll('.enneagram-inst-row').length,
    title: document.querySelector('.cover-title')?.textContent || '',
  })`);
  check('HA-6 vol12 单卷报告渲染九型九芒星（9 顶点 + 本能副型 + 侧翼标题）',
    ha6v12.hasSvg && ha6v12.nodes === 9 && ha6v12.instRows === 3 && ha6v12.title.includes('5w4'),
    JSON.stringify(ha6v12));

  await open('#/report/vol15');
  const ha6v15 = await evalJson(`({
    hasSvg: !!document.querySelector('.conflict-svg'),
    bubbles: document.querySelectorAll('.conflict-svg [data-tki-bubble]').length,
    bars: document.querySelectorAll('.conflict-svg [data-pac-bar]').length,
  })`);
  check('HA-6 vol15 单卷报告渲染 TKI×PAC 冲突剧场图（5 气泡 + 3 柱）',
    ha6v15.hasSvg && ha6v15.bubbles === 5 && ha6v15.bars === 3,
    JSON.stringify(ha6v15));

  // HA-7: 单卷真图谱海报 + 隐私脱敏模式 + 打印编排器 afterprint 清理
  await open('#/report/vol1');
  const ha7VolPoster = await evalJson(`(async () => {
    const mod = await import('/src/components/Exporter.js');
    const svgEl = document.querySelector('.chart-card svg');
    const blob = await mod.exportVolumePoster(
      { volume_id: 'vol1', index: 1, title: '光影圣殿', subtitle: '七美德与七原罪' },
      {
        typo: { title: '谦卑 × 傲慢张力型', tag: '示例张力' },
        gifts: [{ name: '谦卑', score: 66, gift_title: '克制自省', gift_desc: '保持清醒边界' }],
        shadows: [{ name: '傲慢', score: 60, shadow_title: '难以示弱', alchemy_tip: '先问对方怎么看' }],
        svgEl,
        theme: 'light',
        nickname: 'PrivacyName',
        privacy: { hideName: true, hideScores: true },
      },
    );
    const fullPrivacy = await mod.exportPoster({
      archetype: { best: { name: '古典守门人', latin: 'Gatekeeper', keywords: ['秩序'], verdict: '稳固。' } },
      scores: { big5_open: 62, big5_order: 74, big5_assert: 55, light_humanism: 70, dark_mach: 40 },
      gifts: [], shadows: [], values: [], dimRows: [{ name: '秩序', score: 74 }],
      completed: ['vol1'], totalVolumes: 16, mask: { value: 42 },
    }, { long: false, theme: 'dark', nickname: 'HiddenNick', privacy: { hideName: true, hideScores: true } });
    return { hasSvg: !!svgEl, vType: blob?.type, vSize: blob?.size || 0, pType: fullPrivacy?.type, pSize: fullPrivacy?.size || 0 };
  })()`);
  check('HA-7 单卷真图谱海报与隐私脱敏海报真 Canvas 可导出 >15KB PNG',
    ha7VolPoster.hasSvg && ha7VolPoster.vType === 'image/png' && ha7VolPoster.vSize > 15000
      && ha7VolPoster.pType === 'image/png' && ha7VolPoster.pSize > 10000,
    JSON.stringify(ha7VolPoster));

  // HA-9: 在 vol1 单卷报告写入馆员手记并验证刷新后保留 + Markdown 导出包含
  const ha9Note = await evalJson(`(async () => {
    const tgl = document.querySelector('.note-box__toggle');
    if (tgl) tgl.click();
    const ta = document.querySelector('.note-box__input');
    if (!ta) return { ok: false, reason: 'no note ta' };
    ta.value = '冒烟馆员手记测试文本';
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    const mod = await import('/src/components/Exporter.js');
    const md = mod.buildMarkdown({ completed: ['vol1'], scores: {} }, {
      notes: window.HumanAtlas.App.state.notes,
      volumes: window.HumanAtlas.DATA.volumes,
    });
    return { ok: true, hasMd: md.includes('冒烟馆员手记测试文本') && md.includes('馆员私人手记') };
  })()`);
  await open('#/report/vol1');
  const ha9Persist = await evalJson(`({
    val: document.querySelector('.note-box__input')?.value || '',
  })`);
  check('HA-9 单卷馆员手记可持久化并收录于 Markdown 导出',
    ha9Note.ok && ha9Note.hasMd && ha9Persist.val === '冒烟馆员手记测试文本',
    JSON.stringify({ ha9Note, ha9Persist }));

  // HA-7 打印编排器 + HA-8 弹窗焦点陷阱与归还 + 双面镜全部翻转 + 大字号 375px 零溢出
  await open('#/report');
  const ha78Report = await evalJson(`(() => {
    // 双面镜全部翻转
    const flipAll = document.querySelector('#mirror-flip-all');
    if (flipAll) flipAll.click();
    const cards = [...document.querySelectorAll('#r-mirror .mirror-card')];
    const allFlipped = cards.length > 0 && cards.every((c) => c.classList.contains('is-flipped'));
    // 打开打印编排器并验证焦点陷阱 + dataset.printHide + Esc 归还焦点
    const expFold = document.querySelector('#r-export .rfold__toggle');
    if (expFold) expFold.click();
    const printBtn = document.querySelector('#report-print-btn');
    if (printBtn) { printBtn.focus(); printBtn.click(); }
    const dlg = document.querySelector('.dialog');
    const preset = document.querySelector('#print-preset-compact');
    if (preset) preset.click();
    const hideCompact = document.body.dataset.printHide || '';
    // 测试 Tab 焦点循环不逃逸
    const evTab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    window.dispatchEvent(evTab);
    const focusInside = !!(dlg && dlg.contains(document.activeElement));
    // 测试开始打印后 afterprint 清理
    const goPrint = [...document.querySelectorAll('.dialog__foot button')].find((b) => b.textContent.includes('开始打印'));
    const origPrint = window.print;
    window.print = () => {};
    if (goPrint) goPrint.click();
    window.dispatchEvent(new Event('afterprint'));
    window.print = origPrint;
    const hideAfter = document.body.dataset.printHide || '';
    // 再开弹窗按 Esc 验证焦点归还
    if (printBtn) { printBtn.focus(); printBtn.click(); }
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const restoredFocus = document.activeElement === printBtn;
    return {
      allFlipped,
      hasToc: !!document.querySelector('.report-toc'),
      hideCompact,
      hideAfter,
      focusInside,
      restoredFocus,
    };
  })()`);
  check('HA-7 & HA-8 双面镜全翻、悬浮目录、打印编排器清理与弹窗焦点陷阱/归还正常',
    ha78Report.allFlipped && ha78Report.hasToc
      && ha78Report.hideCompact.includes('archives') && ha78Report.hideAfter === ''
      && ha78Report.focusInside && ha78Report.restoredFocus,
    JSON.stringify(ha78Report));

  // HA-8 舒朗大字号 375px 零横向溢出
  await s.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await evalJson(`document.documentElement.setAttribute('data-font-scale', 'lg')`);
  await sleep(150);
  const lgOverflow = await evalJson(`({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })`);
  await evalJson(`document.documentElement.setAttribute('data-font-scale', 'std')`);
  await s.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  check('HA-8 大字号模式下 375px 视口仍零横向溢出',
    lgOverflow.sw <= lgOverflow.iw + 1,
    JSON.stringify(lgOverflow));

  // HA-9 第二辑 10 题切面微诊包路由渲染
  await open('#/express/pack/mind');
  const ha9Mind = await evalJson(`({ text: document.body.innerText })`);
  await open('#/express/pack/wealth');
  const ha9Wealth = await evalJson(`({ text: document.body.innerText })`);
  check('HA-9 #/express/pack/mind 与 #/express/pack/wealth 正常渲染',
    ha9Mind.text.includes('认知星盘与道德阵营') && ha9Mind.text.includes('10')
      && ha9Wealth.text.includes('金钱脚本与时间观') && ha9Wealth.text.includes('10'),
    'pack intro check');

  /* ============ 4.4f Wave 3C (HA-10..HA-12) 真浏览器 E2E 冒烟 ============ */
  // E2E-14: HA-10 个人报告 127 维合成常模参考带
  await open('#/report');
  await sleep(220);
  const ha10Solo = await evalJson(`(async () => {
    const fold = document.querySelector('#r-archives .rfold__toggle');
    if (fold && fold.getAttribute('aria-expanded') !== 'true') fold.click();
    await new Promise((r) => setTimeout(r, 120));
    const micro = document.querySelector('#solo-microscope');
    const badge = micro?.querySelector('.norm-badge')?.textContent?.trim() || '';
    const disc = micro?.querySelector('.norm-legend__disc')?.textContent || '';
    const outer = micro?.querySelector('.solo-micro__norm-outer');
    const iqr = micro?.querySelector('.solo-micro__norm-iqr');
    const p50 = micro?.querySelector('.solo-micro__norm-p50');
    const row = micro?.querySelector('.solo-micro__row');
    if (row) row.click();
    const normCardText = micro?.querySelector('.norm-card')?.innerText || '';
    const tgl = micro?.querySelector('.norm-legend__toggle input[type="checkbox"]');
    if (tgl) { tgl.checked = false; tgl.dispatchEvent(new Event('change', { bubbles: true })); }
    const hiddenOk = !!micro?.querySelector('.solo-micro.is-norm-hidden');
    if (tgl) { tgl.checked = true; tgl.dispatchEvent(new Event('change', { bubbles: true })); }
    return {
      badge,
      disc,
      hasBands: !!(outer && iqr && p50),
      outerLeft: outer?.style?.left || '',
      normCardHasP: /P\\d+/.test(normCardText) && normCardText.includes('P10='),
      hiddenOk,
      rsec: document.querySelectorAll('.rsec').length,
      toggles: document.querySelectorAll('.rfold__toggle').length,
    };
  })()`);
  check('HA-10 个人报告 #solo-microscope 渲染合成常模参考带与开关（不破坏 rsec/toggles）',
    ha10Solo.badge === '合成参考常模 (N=10,000)'
      && ha10Solo.disc.includes('非真实人口流行病学常模')
      && ha10Solo.hasBands
      && ha10Solo.normCardHasP
      && ha10Solo.hiddenOk
      && ha10Solo.rsec === 10
      && ha10Solo.toggles === 3,
    JSON.stringify(ha10Solo));

  // E2E-15: HA-10 双人合盘 7 生态位合成常模分位胶囊
  await open(`#/compare?with=${encodeURIComponent(CODE8)}`);
  await sleep(300);
  const ha10Cmp = await evalJson(`(() => {
    const ecoBadge = document.querySelector('.norm-legend--eco .norm-badge')?.textContent?.trim() || '';
    const pills = [...document.querySelectorAll('.eco-norm-pill')].map((n) => n.textContent.trim());
    const tgl = document.querySelector('.eco-break__toggle');
    if (tgl) tgl.click();
    const normLine = document.querySelector('.eco-break__norm-line')?.textContent || '';
    return { ecoBadge, pillCount: pills.length, allValid: pills.every((t) => /^合成常模 P\\d+$/.test(t)), normLine };
  })()`);
  check('HA-10 双人合盘 7 大生态位全部展示合法合成常模分位胶囊与参考带',
    ha10Cmp.ecoBadge === '合成参考常模 (N=10,000)'
      && ha10Cmp.pillCount === 7
      && ha10Cmp.allValid
      && ha10Cmp.normLine.includes('P10') && !ha10Cmp.normLine.includes('NaN'),
    JSON.stringify(ha10Cmp));

  // E2E-16: HA-11 浏览器端侧 AI 真实降级路径（无头默认）
  await open('#/report');
  await sleep(200);
  const ha11Fallback = await evalJson(`(async () => {
    const expFold = document.querySelector('#r-export .rfold__toggle');
    if (expFold && expFold.getAttribute('aria-expanded') !== 'true') expFold.click();
    const panel = document.querySelector('#byok-panel');
    const defaultByokVisible = !!panel?.querySelector('input[type="url"]')?.offsetParent;
    const capPrompt = document.querySelector('#byok-panel-cap-prompt')?.textContent || '';
    const capGpu = document.querySelector('#byok-panel-cap-gpu')?.textContent || '';
    const localTab = panel?.querySelector('.byok-mode-btn[data-mode="on-device"]');
    if (localTab) localTab.click();
    await new Promise((r) => setTimeout(r, 150));
    const hasFallback = !!panel?.querySelector('.byok-ondevice-fallback') && panel.querySelector('.byok-ondevice-fallback').style.display !== 'none';
    const ollamaBtn = [...(panel?.querySelectorAll('.byok-ondevice-fallback button') || [])].find((b) => b.textContent.includes('Ollama'));
    if (ollamaBtn) ollamaBtn.click();
    const backUrl = panel?.querySelector('input[type="url"]')?.value || '';
    return { defaultByokVisible, capPrompt, capGpu, hasFallback, backUrl };
  })()`);
  check('HA-11 端侧内置 AI 无头默认优雅降级并可一键切回本地 Ollama',
    ha11Fallback.defaultByokVisible
      && ha11Fallback.capPrompt.includes('Prompt API')
      && ha11Fallback.capGpu.includes('WebGPU')
      && ha11Fallback.hasFallback
      && ha11Fallback.backUrl.includes('11434'),
    JSON.stringify(ha11Fallback));

  // E2E-17: HA-11 Mock window.LanguageModel 流式深谈、多轮追问与 destroy()
  const ha11MockNetStart = (browser.cdp.events || []).length;
  await evalJson(`(() => {
    window.__lmDestroyCount = 0;
    window.LanguageModel = {
      availability: async () => 'available',
      create: async () => ({
        async *promptStreaming(q) {
          if (String(q).includes('追问测试')) {
            yield '**追问回应**：继续观察你的触发点。';
          } else {
            yield '## 端侧分析\\n\\n';
            yield '**零出境结论**：数据未离开本机。';
          }
        },
        destroy() { window.__lmDestroyCount += 1; },
      }),
    };
  })()`);
  await evalJson(`(async () => {
    location.hash = '#/guide';
    await new Promise((r) => setTimeout(r, 80));
    location.hash = '#/report';
    await new Promise((r) => setTimeout(r, 150));
  })()`);
  await sleep(180);
  const ha11Mock = await evalJson(`(async () => {
    const expFold = document.querySelector('#r-export .rfold__toggle');
    if (expFold && expFold.getAttribute('aria-expanded') !== 'true') expFold.click();
    await new Promise((r) => setTimeout(r, 120));
    const panel = document.querySelector('#byok-panel');
    const capText = document.querySelector('#byok-panel-cap-prompt')?.textContent || '';
    const localTab = panel?.querySelector('.byok-mode-btn[data-mode="on-device"]');
    if (localTab) localTab.click();
    await new Promise((r) => setTimeout(r, 120));
    const runBtn = [...(panel?.querySelectorAll('.byok-actions button') || [])].find((b) => b.textContent.includes('开始端侧深谈'));
    if (runBtn) runBtn.click();
    await new Promise((r) => setTimeout(r, 180));
    const firstTurn = panel?.querySelector('.byok-turn--assistant .byok-md')?.innerText || '';
    const followTa = panel?.querySelector('.byok-follow textarea');
    const followBtn = [...(panel?.querySelectorAll('.byok-follow button') || [])].find((b) => b.textContent.includes('继续追问'));
    if (followTa && followBtn) {
      followTa.value = '追问测试：明天怎么办？';
      followBtn.click();
      await new Promise((r) => setTimeout(r, 180));
    }
    const turnCount = panel?.querySelectorAll('.byok-turn--assistant').length || 0;
    const resetBtn = [...(panel?.querySelectorAll('.byok-follow button') || [])].find((b) => b.textContent.includes('开启新对话'));
    if (resetBtn) resetBtn.click();
    const destroys = window.__lmDestroyCount || 0;
    delete window.LanguageModel;
    delete window.__lmDestroyCount;
    return { capText, firstTurn, turnCount, destroys };
  })()`);
  const ha11MockHttp = (browser.cdp.events || []).slice(ha11MockNetStart)
    .filter((e) => e.method === 'Network.requestWillBeSent')
    .map((e) => e.params?.request?.url || '')
    .filter((u) => /^https?:\/\//.test(u)
      && !u.startsWith(base)
      && !u.startsWith('https://fonts.loli.net/')
      && !u.startsWith('https://gstatic.loli.net/'));
  check('HA-11 mock LanguageModel 流式推理、追问、destroy() 与零外部 HTTP 请求正常',
    ha11Mock.capText.includes('就绪')
      && ha11Mock.firstTurn.includes('零出境结论')
      && ha11Mock.turnCount === 2
      && ha11Mock.destroys >= 1
      && ha11MockHttp.length === 0,
    JSON.stringify({ ha11Mock, ha11MockHttp }));

  // E2E-18: HA-12 双人合盘 E2EE 本地房间完整往返（建房 -> 解密进房 -> 加密回传 -> 刷新解密 -> 焚毁）
  await open('#/compare');
  await sleep(200);
  const ha12CmpCreate = await evalJson(`(async () => {
    const det = document.querySelector('#cmp-e2ee-room');
    if (!det) return { ok: false, reason: 'missing #cmp-e2ee-room' };
    det.open = true;
    const createBtn = det.querySelector('.e2ee-create-btn');
    if (createBtn) createBtn.click();
    await new Promise((r) => setTimeout(r, 250));
    const url = det.querySelector('.e2ee-room__url')?.textContent?.trim() || '';
    const rawStore = localStorage.getItem('human-atlas::local::rooms') || '';
    const key = (url.match(/#key=([A-Za-z0-9\\-_]+)/) || [])[1] || '';
    return {
      ok: true,
      url,
      key,
      hasPlainCode: rawStore.includes('HA4-'),
      hasKeyLeak: key ? rawStore.includes(key) : true,
    };
  })()`);
  let ha12CmpRoundtrip = { ok: false };
  if (ha12CmpCreate.ok && ha12CmpCreate.url) {
    const joinHash = ha12CmpCreate.url.slice(ha12CmpCreate.url.indexOf('#/join'));
    await open(joinHash);
    await sleep(350);
    const guestSend = await evalJson(`(async () => {
      const banner = !!document.querySelector('#e2ee-compare-join-banner');
      const btn = document.querySelector('#e2ee-send-compare-reply');
      if (btn) btn.click();
      await new Promise((r) => setTimeout(r, 200));
      return { banner, sentText: btn?.textContent || '' };
    })()`);
    // 回到原页面测试焚毁后无法再进房
    const roomIdMatch = (joinHash.match(/room=(rm_[A-Za-z0-9\-_]+)/) || [])[1] || '';
    const burnRes = await evalJson(`(async () => {
      const mod = await import('/src/core/cloudAdapter.js');
      const tok = mod.loadE2eeHostToken(${JSON.stringify(roomIdMatch)});
      const rm = await mod.LocalOnlyAdapter.fetchInviteRoom(${JSON.stringify(roomIdMatch)});
      const del = await mod.LocalOnlyAdapter.deleteInviteRoom(${JSON.stringify(roomIdMatch)}, tok);
      return { guestCount: rm.guests?.length || 0, deleted: !!del.ok };
    })()`);
    await open(joinHash);
    await sleep(220);
    const afterBurn = await evalJson(`document.body.innerText`);
    ha12CmpRoundtrip = {
      ok: guestSend.banner && guestSend.sentText.includes('已加密回传') && burnRes.guestCount >= 1 && burnRes.deleted && afterBurn.includes('不存在或已焚毁'),
      guestSend,
      burnRes,
    };
  }
  check('HA-12 E2EE 双人合盘本地房间往返、零明文存储与焚毁失效全闭环',
    ha12CmpCreate.ok
      && ha12CmpCreate.url.includes('#/join?room=rm_')
      && ha12CmpCreate.url.includes('#key=')
      && !ha12CmpCreate.hasPlainCode
      && !ha12CmpCreate.hasKeyLeak
      && ha12CmpRoundtrip.ok,
    JSON.stringify({ ha12CmpCreate, ha12CmpRoundtrip }));

  // E2E-19: HA-12 E2EE 乔哈里盲盒房间往返 + 错密钥 100% 拒收
  await open('#/johari');
  await sleep(200);
  const ha12JCreate = await evalJson(`(async () => {
    const det = document.querySelector('#johari-e2ee-room');
    if (!det) return { ok: false };
    det.open = true;
    const createBtn = det.querySelector('.e2ee-create-btn');
    if (createBtn) createBtn.click();
    await new Promise((r) => setTimeout(r, 250));
    const url = det.querySelector('.e2ee-room__url')?.textContent?.trim() || '';
    return { ok: Boolean(url), url };
  })()`);
  let ha12JCheck = { ok: false };
  if (ha12JCreate.ok) {
    const joinHash = ha12JCreate.url.slice(ha12JCreate.url.indexOf('#/join'));
    const badChar = joinHash.slice(-1) === 'A' ? 'B' : 'A';
    const tamperedHash = joinHash.slice(0, -1) + badChar;
    await open(tamperedHash);
    await sleep(250);
    const badRes = await evalJson(`({
      hasErr: !!document.querySelector('#e2ee-decrypt-error'),
      qCount: document.querySelectorAll('.johari-q').length,
    })`);
    await open(joinHash);
    await sleep(250);
    const goodRes = await evalJson(`(async () => {
      const qs = [...document.querySelectorAll('.johari-q')];
      qs.forEach((card) => { card.querySelector('.johari-opt')?.click(); });
      const submitBtn = [...document.querySelectorAll('.express-actions button')].find((b) => b.textContent.includes('揭晓四象限'));
      if (submitBtn) submitBtn.click();
      await new Promise((r) => setTimeout(r, 150));
      const encBtn = document.querySelector('#e2ee-send-johari-reply');
      if (encBtn) encBtn.click();
      await new Promise((r) => setTimeout(r, 200));
      return { qCount: qs.length, sent: encBtn?.textContent || '' };
    })()`);
    ha12JCheck = {
      ok: badRes.hasErr && badRes.qCount === 0 && goodRes.qCount === 12 && goodRes.sent.includes('已加密投递'),
      badRes,
      goodRes,
    };
  }
  check('HA-12 E2EE 乔哈里盲盒房间错密钥拒收与 12 题加密投递闭环正常',
    ha12JCheck.ok,
    JSON.stringify({ ha12JCreate, ha12JCheck }));

  // E2E-20: HA-12 真实无状态 HTTP 中继往返（optional-relay/local-relay.mjs）
  const { createLocalRelayServer } = await import('../optional-relay/local-relay.mjs');
  const relayServer = createLocalRelayServer();
  await new Promise((resolve) => relayServer.listen(0, '127.0.0.1', resolve));
  const relayPort = relayServer.address().port;
  const relayBase = `http://127.0.0.1:${relayPort}`;
  const relayEvtStart = (browser.cdp.events || []).length;
  let ha12HttpOk = false;
  let ha12HttpDetail = '';
  try {
    await open('#/compare');
    await sleep(180);
    const created = await evalJson(`(async () => {
      const det = document.querySelector('#cmp-e2ee-room');
      det.open = true;
      const relayIn = det.querySelector('.e2ee-room__relay-in');
      relayIn.value = ${JSON.stringify(relayBase)};
      det.querySelector('.e2ee-create-btn').click();
      await new Promise((r) => setTimeout(r, 350));
      return { url: det.querySelector('.e2ee-room__url')?.textContent?.trim() || '' };
    })()`);
    const relayKey = (created.url.match(/#key=([A-Za-z0-9\-_]+)/) || [])[1] || '';
    const joinHash = created.url.includes('#/join') ? created.url.slice(created.url.indexOf('#/join')) : '';
    if (joinHash) {
      await open(joinHash);
      await sleep(350);
      const sent = await evalJson(`(async () => {
        const btn = document.querySelector('#e2ee-send-compare-reply');
        if (btn) btn.click();
        await new Promise((r) => setTimeout(r, 300));
        return { text: btn?.textContent || '' };
      })()`);
      const relayReqs = (browser.cdp.events || []).slice(relayEvtStart)
        .filter((e) => e.method === 'Network.requestWillBeSent' && (e.params?.request?.url || '').startsWith(relayBase))
        .map((e) => e.params.request);
      const reqLeak = relayReqs.some((r) => (
        (relayKey && (r.url.includes(relayKey) || (r.postData || '').includes(relayKey)))
        || /(?:HA[34]-|HA4J-|#key=)/.test(r.postData || '')
      ));
      const storeDump = relayServer.dumpStoreForAudit();
      const storeLeak = (relayKey && storeDump.includes(relayKey)) || /(?:HA[34]-|HA4J-|#key=)/.test(storeDump);
      // 清理保存的测试 relayUrl
      await evalJson(`localStorage.removeItem('human-atlas::e2ee::relayUrl')`);
      ha12HttpOk = sent.text.includes('已加密回传') && relayReqs.length >= 2 && !reqLeak && !storeLeak;
      ha12HttpDetail = JSON.stringify({ reqCount: relayReqs.length, reqLeak, storeLeak, sent });
    } else {
      ha12HttpDetail = JSON.stringify(created);
    }
  } finally {
    await new Promise((resolve) => relayServer.close(resolve));
  }
  check('HA-12 真实 HTTP 中继跨域 CORS 往返与请求/存储零知识断言通过', ha12HttpOk, ha12HttpDetail);

  // E2E-21: 375px + lg 大字号 Wave 3C 面板零溢出 & console.error === 0 & 默认零外部请求
  await s.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
  await evalJson(`document.documentElement.setAttribute('data-font-scale', 'lg')`);
  await open('#/compare');
  await sleep(180);
  const w3cMobileCmp = await evalJson(`(() => {
    const det = document.querySelector('#cmp-e2ee-room');
    if (det) det.open = true;
    return { sw: document.documentElement.scrollWidth, iw: window.innerWidth };
  })()`);
  await evalJson(`document.documentElement.setAttribute('data-font-scale', 'std')`);
  await s.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false });
  check('Wave 3C 375px + 大字号下 E2EE/常模面板零横向溢出',
    w3cMobileCmp.sw <= w3cMobileCmp.iw + 1,
    JSON.stringify(w3cMobileCmp));

  // 默认流程外部网络请求检查（排除本机 127.0.0.1 / 可选字体 fonts.loli.net & gstatic.loli.net）
  const extReqs = (browser.cdp.events || [])
    .filter((e) => e.method === 'Network.requestWillBeSent')
    .map((e) => e.params?.request?.url || '')
    .filter((u) => /^https?:\/\//.test(u)
      && !u.startsWith('http://127.0.0.1:')
      && !u.startsWith('http://localhost:')
      && !u.startsWith('https://fonts.loli.net/')
      && !u.startsWith('https://gstatic.loli.net/'));
  check('全程零默认外部网络请求（零出境）', extReqs.length === 0, extReqs.slice(0, 5).join(' | '));

  const consoleErrs = (browser.cdp.events || [])
    .filter((e) => e.method === 'Runtime.consoleAPICalled' && e.params?.type === 'error')
    .map((e) => (e.params?.args || []).map((a) => a.value || a.description || '').join(' '));
  check('全程零 console.error', consoleErrs.length === 0, consoleErrs.slice(0, 3).join(' | '));

  /* ============ 4.5 页面无未捕获异常 ============ */
  const errs = (browser.cdp.events || [])
    .filter((e) => e.method === 'Runtime.exceptionThrown')
    .map((e) => e.params?.exceptionDetails?.exception?.description || e.params?.exceptionDetails?.text || '');
  check('全程无未捕获 JS 异常', errs.length === 0, errs.slice(0, 3).join(' | '));
}

/* ------------------------------------------------------------
   5 · 汇总
   ------------------------------------------------------------ */

function summary({ skipped = false } = {}) {
  hr('汇总');
  if (skipped) {
    console.log('  ⚠ 已跳过（未找到可用浏览器或未构建）');
    console.log('  这不是通过，只是没验。装个 Chrome 就能真跑。');
  } else if (fail) {
    console.log(`  失败 ${fail} 项：`);
    failures.forEach((f, i) => console.log(`   ${i + 1}. ${f}`));
  } else {
    console.log(`  全部通过 · ${pass} 条断言 · 0 失败`);
  }
  console.log(line());
  process.exit(skipped ? 0 : (fail ? 1 : 0));
}

main().catch((e) => {
  console.error('\n渲染冒烟测试异常：', e.message);
  process.exit(1);
});
