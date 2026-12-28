#!/usr/bin/env node
/* ============================================================
   optional-relay/local-relay.mjs — 零依赖 Node 18+ 本地内存 E2EE 中继
   · 与 worker.js 100% 同协议，仅存不透明 AES-256-GCM 密文
   · 默认监听 127.0.0.1:8787；支持 --port=0（随机空闲端口）
   · 供本地开发与 tests/verify-e2ee-relay.mjs 真实 HTTP 集成测试使用
   ============================================================ */

import http from 'node:http';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const ROOM_ID_RE = /^rm_[A-Za-z0-9\-_]{12,32}$/;
const B64U_IV_RE = /^[A-Za-z0-9\-_]{16}$/;
const B64U_CT_RE = /^[A-Za-z0-9\-_]{24,}$/;
const MAX_BLOB_BYTES = 4096;
const MAX_BODY_BYTES = 16384;
const MAX_GUESTS = 12;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Host-Token',
  'Cache-Control': 'no-store',
};

function sendJson(res, data, status = 200) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...CORS_HEADERS,
  });
  res.end(payload);
}

function isValidBlob(blob) {
  if (!blob || typeof blob !== 'object') return false;
  if (blob.v !== 1 || blob.alg !== 'A256GCM') return false;
  if (typeof blob.iv !== 'string' || !B64U_IV_RE.test(blob.iv)) return false;
  if (typeof blob.ct !== 'string' || !B64U_CT_RE.test(blob.ct)) return false;
  const serialized = JSON.stringify({ v: 1, alg: 'A256GCM', iv: blob.iv, ct: blob.ct });
  return Buffer.byteLength(serialized, 'utf8') <= MAX_BLOB_BYTES;
}

function randomToken() {
  return crypto.randomBytes(16).toString('base64url');
}

function hashToken(tok) {
  return crypto.createHash('sha256').update(String(tok || '')).digest();
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('payload-too-large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('invalid-json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

export function createLocalRelayServer() {
  const store = new Map();

  const pruneExpired = () => {
    const now = Date.now();
    for (const [id, rec] of store.entries()) {
      if (now > rec.expiresAt) store.delete(id);
    }
  };

  const server = http.createServer(async (req, res) => {
    pruneExpired();
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

    if (req.method === 'POST' && reqUrl.pathname === '/rooms') {
      let body;
      try { body = await readJsonBody(req); } catch (e) {
        sendJson(res, { ok: false, error: e.message }, e.status || 400);
        return;
      }
      const { roomId, hostBlob, ttlSec } = body || {};
      if (!ROOM_ID_RE.test(String(roomId || ''))) {
        sendJson(res, { ok: false, error: 'invalid-room-id' }, 400);
        return;
      }
      if (Buffer.byteLength(JSON.stringify(hostBlob || {}), 'utf8') > MAX_BLOB_BYTES) {
        sendJson(res, { ok: false, error: 'payload-too-large' }, 413);
        return;
      }
      if (!isValidBlob(hostBlob)) {
        sendJson(res, { ok: false, error: 'invalid-blob' }, 400);
        return;
      }
      if (store.has(roomId)) {
        sendJson(res, { ok: false, error: 'room-exists' }, 409);
        return;
      }
      const ttl = Math.min(86400, Math.max(60, Number(ttlSec) || 86400));
      const now = Date.now();
      const expiresAt = now + ttl * 1000;
      const hostToken = randomToken();
      store.set(roomId, {
        roomId,
        hostBlob: { v: 1, alg: 'A256GCM', iv: hostBlob.iv, ct: hostBlob.ct },
        guests: [],
        hostTokenHash: hashToken(hostToken),
        createdAt: now,
        expiresAt,
      });
      sendJson(res, { ok: true, roomId, hostToken, expiresAt }, 201);
      return;
    }

    const m = reqUrl.pathname.match(/^\/rooms\/([^/]+)(\/guests)?$/);
    if (!m) {
      sendJson(res, { ok: false, error: 'not-found' }, 404);
      return;
    }
    const roomId = m[1];
    const isGuests = Boolean(m[2]);
    if (!ROOM_ID_RE.test(roomId)) {
      sendJson(res, { ok: false, error: 'invalid-room-id' }, 400);
      return;
    }
    const rec = store.get(roomId);
    if (!rec || Date.now() > rec.expiresAt) {
      store.delete(roomId);
      sendJson(res, { ok: false, error: 'room-not-found' }, 404);
      return;
    }

    if (req.method === 'GET' && !isGuests) {
      sendJson(res, {
        ok: true,
        roomId: rec.roomId,
        hostBlob: rec.hostBlob,
        guests: rec.guests,
        createdAt: rec.createdAt,
        expiresAt: rec.expiresAt,
      });
      return;
    }

    if (req.method === 'POST' && isGuests) {
      let body;
      try { body = await readJsonBody(req); } catch (e) {
        sendJson(res, { ok: false, error: e.message }, e.status || 400);
        return;
      }
      const { guestBlob } = body || {};
      if (Buffer.byteLength(JSON.stringify(guestBlob || {}), 'utf8') > MAX_BLOB_BYTES) {
        sendJson(res, { ok: false, error: 'payload-too-large' }, 413);
        return;
      }
      if (!isValidBlob(guestBlob)) {
        sendJson(res, { ok: false, error: 'invalid-blob' }, 400);
        return;
      }
      if (rec.guests.length >= MAX_GUESTS) {
        sendJson(res, { ok: false, error: 'room-full' }, 429);
        return;
      }
      const id = `g_${randomToken().slice(0, 10)}`;
      rec.guests.push({
        id,
        blob: { v: 1, alg: 'A256GCM', iv: guestBlob.iv, ct: guestBlob.ct },
        at: Date.now(),
      });
      sendJson(res, { ok: true, id, count: rec.guests.length }, 201);
      return;
    }

    if (req.method === 'DELETE' && !isGuests) {
      const provided = hashToken(req.headers['x-host-token'] || '');
      if (provided.length !== rec.hostTokenHash.length || !crypto.timingSafeEqual(provided, rec.hostTokenHash)) {
        sendJson(res, { ok: false, error: 'forbidden' }, 403);
        return;
      }
      store.delete(roomId);
      sendJson(res, { ok: true, deleted: true });
      return;
    }

    sendJson(res, { ok: false, error: 'method-not-allowed' }, 405);
  });

  // 供测试脚本直接审计内存密文（绝不含密钥或明文短码）
  server.dumpStoreForAudit = () => JSON.stringify([...store.values()].map((r) => ({
    roomId: r.roomId,
    hostBlob: r.hostBlob,
    guests: r.guests,
    createdAt: r.createdAt,
    expiresAt: r.expiresAt,
  })));

  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const portArg = process.argv.find((a) => a.startsWith('--port='));
  const port = portArg ? Number(portArg.slice('--port='.length)) : 8787;
  const host = '127.0.0.1';
  const server = createLocalRelayServer();
  server.listen(Number.isFinite(port) ? port : 8787, host, () => {
    const addr = server.address();
    console.log(JSON.stringify({ ok: true, url: `http://${host}:${addr.port}` }));
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
