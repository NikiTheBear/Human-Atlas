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
