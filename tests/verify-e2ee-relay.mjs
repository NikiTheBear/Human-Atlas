#!/usr/bin/env node
/* ============================================================
   verify-e2ee-relay.mjs — HA-12 真实 HTTP 零知识中继集成测试
   · 启动 optional-relay/local-relay.mjs --port=0（随机 loopback 端口）
   · 实测 createE2eeRelayAdapter 完整建房 → 拉取解密 → 访客回传 → 403/200 焚毁
   · 直接审计中继内存存储，确认不含 #key= / HA4- / HA4J- / 明文昵称
   · 边界压测：413（>4KB）、429（第 13 位访客）、400（非法房号）
   ============================================================ */

import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { DIMENSIONS, DIM_ORDER } from '../src/data/bundle.js';
import { encodeSoulCode } from '../src/core/storage.js';
import { JOHARI_DIMS, encodeJohari } from '../src/core/johari.js';
import { createE2eeRelayAdapter } from '../src/core/cloudAdapter.js';
import {
  e2eeGenerateKey,
  e2eeGenerateRoomId,
  e2eeEncryptEnvelope,
  e2eeDecryptEnvelope,
} from '../src/core/e2eeRoom.js';
import { createLocalRelayServer } from '../optional-relay/local-relay.mjs';

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, detail = '') {
  if (cond) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function startRelayProcess() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['optional-relay/local-relay.mjs', '--port=0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const rl = readline.createInterface({ input: child.stdout });
    const timer = setTimeout(() => reject(new Error('local-relay start timeout')), 5000);
    rl.once('line', (line) => {
      clearTimeout(timer);
      try {
        const info = JSON.parse(line);
        resolve({ child, url: info.url });
      } catch (e) {
        reject(new Error(`invalid relay banner: ${line}`));
      }
    });
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (code !== 0 && code !== null) reject(new Error(`relay exited early: ${code}`));
    });
  });
}

async function runRoundtrip(baseUrl, dumpStoreFn = null) {
  const keyB64 = await e2eeGenerateKey();
  const roomId = e2eeGenerateRoomId();
  const hostCode = encodeSoulCode({
    nickname: '绝密房主',
    completedVolumes: ['vol1', 'vol2'],
    computedScores: { sin_pride: 68, big5_open: 74 },
  }, DIM_ORDER);
  const guestCode = encodeSoulCode({
    nickname: '绝密访客',
    completedVolumes: ['vol1', 'vol2'],
    computedScores: { sin_pride: 42, big5_open: 80 },
  }, DIM_ORDER);
  const jCode = encodeJohari(Object.fromEntries(JOHARI_DIMS.map((d) => [d, 60])), '密友小陈');

  const hostBlob = await e2eeEncryptEnvelope({
    roomId, role: 'host', kind: 'compare', code: hostCode, nickname: '绝密房主', keyB64,
  });
  const guestBlob = await e2eeEncryptEnvelope({
    roomId, role: 'guest', kind: 'compare', code: guestCode, nickname: '绝密访客', keyB64,
  });
  const jBlob = await e2eeEncryptEnvelope({
    roomId, role: 'guest', kind: 'johari', code: jCode, nickname: '密友小陈', relation: '挚友', keyB64,
  });

  const adapter = createE2eeRelayAdapter(baseUrl, { secretKeyB64: keyB64 });

  // 1) POST /rooms
  const created = await adapter.createInviteRoom({ roomId, hostBlob, ttlSec: 600 });
  check('POST /rooms 建房返回 201 与 hostToken', created.ok && created.status === 201 && Boolean(created.hostToken), JSON.stringify(created));

  // 2) GET /rooms/:id
  const fetched = await adapter.fetchInviteRoom(roomId);
  const decHost = await e2eeDecryptEnvelope({ roomId, role: 'host', blob: fetched.hostBlob, keyB64 });
  check('GET /rooms/:id 拉取并本地解密 Host 信封',
    fetched.ok && decHost.ok && decHost.envelope.code === hostCode && decHost.envelope.nickname === '绝密房主');

  // 3) POST /rooms/:id/guests
  const sub1 = await adapter.submitGuestToRoom(roomId, guestBlob);
  const sub2 = await adapter.submitGuestToRoom(roomId, jBlob);
  const fetched2 = await adapter.fetchInviteRoom(roomId);
  const decG1 = await e2eeDecryptEnvelope({ roomId, role: 'guest', blob: fetched2.guests[0].blob, keyB64 });
  const decG2 = await e2eeDecryptEnvelope({ roomId, role: 'guest', blob: fetched2.guests[1].blob, keyB64 });
  check('POST /rooms/:id/guests 加密回传并被房主完整解密',
    sub1.ok && sub2.ok && fetched2.guests.length === 2
      && decG1.ok && decG1.envelope.code === guestCode
      && decG2.ok && decG2.envelope.code === jCode);

  // 4) 中继零知识审计
  if (typeof dumpStoreFn === 'function') {
    const rawDump = dumpStoreFn();
    check('中继内存密文零知识审计（不含密钥/明文短码/明文昵称）',
      !rawDump.includes(keyB64)
        && !rawDump.includes('#key=')
        && !rawDump.includes('HA4-')
        && !rawDump.includes('HA4J-')
        && !rawDump.includes('绝密房主')
        && !rawDump.includes('绝密访客')
        && !rawDump.includes('密友小陈'));
  }

  // 5) 边界压测：非法 roomId (400)、>4KB (413)、第 13 位访客 (429)
  const badRoomRes = await fetch(`${baseUrl}/rooms/bad_id`);
  check('非法 roomId 返回 400', badRoomRes.status === 400, String(badRoomRes.status));

  const bigRes = await fetch(`${baseUrl}/rooms/${roomId}/guests`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ guestBlob: { v: 1, alg: 'A256GCM', iv: guestBlob.iv, ct: 'A'.repeat(4200) } }),
  });
  check('>4,096 B 密文载荷返回 413', bigRes.status === 413, String(bigRes.status));

  for (let i = 0; i < 10; i += 1) {
    const r = await adapter.submitGuestToRoom(roomId, guestBlob);
    if (!r.ok) check(`填充访客 #${i + 3}`, false, JSON.stringify(r));
  }
  const res13 = await adapter.submitGuestToRoom(roomId, guestBlob);
  check('第 13 位访客触发上限返回 429', !res13.ok && res13.status === 429, JSON.stringify(res13));

  // 6) DELETE 鉴权与焚毁后 404
  const delWrong = await adapter.deleteInviteRoom(roomId, 'wrong_host_token');
  check('错误 X-Host-Token 删房返回 403', !delWrong.ok && delWrong.status === 403, JSON.stringify(delWrong));
  const delOk = await adapter.deleteInviteRoom(roomId, created.hostToken);
  const afterDel = await adapter.fetchInviteRoom(roomId);
  check('正确 X-Host-Token 删房返回 200 且再查返回 404',
    delOk.ok && delOk.status === 200 && !afterDel.ok && afterDel.status === 404);
}

async function main() {
  console.log('\n[HA-12 Relay] 真实 HTTP 零知识中继集成测试');
  // 1) CLI 子进程模式验证（确保 --port=0 可直接拉起）
  const { child, url } = await startRelayProcess();
  try {
    await runRoundtrip(url);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => child.once('exit', r));
  }

  // 2) 同进程实例审计内存密文零知识
  const server = createLocalRelayServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address();
    await runRoundtrip(`http://127.0.0.1:${addr.port}`, () => server.dumpStoreForAudit());
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  console.log(`\n  通过 ${pass} · 失败 ${fail}`);
  if (fail) {
    failures.forEach((f) => console.log(`  · ${f}`));
    process.exit(1);
  }
  void DIMENSIONS;
}

main().catch((err) => {
  console.error('[verify-e2ee-relay] fatal:', err);
  process.exit(1);
});
