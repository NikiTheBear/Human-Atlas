/* ============================================================
   optional-relay/worker.js — Cloudflare Workers + KV 无状态阅后即焚中继
   · 零依赖、零日志记录密钥（#key= Fragment 按 RFC 3986 永不发送到服务端）
   · 仅存储不透明 AES-256-GCM 密文对象（上限 4 KB/条、最多 12 位访客、24h TTL）
   · 删房需常量时间比对 X-Host-Token，防止他人恶意焚毁
   ============================================================ */

const ROOM_ID_RE = /^rm_[A-Za-z0-9\-_]{12,32}$/;
const B64U_IV_RE = /^[A-Za-z0-9\-_]{16}$/;
const B64U_CT_RE = /^[A-Za-z0-9\-_]{24,}$/;
const MAX_BLOB_BYTES = 4096;
const MAX_GUESTS = 12;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Host-Token',
  'Cache-Control': 'no-store',
};

function jsonResp(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...CORS_HEADERS },
  });
}

function isValidBlob(blob) {
  if (!blob || typeof blob !== 'object') return false;
  if (blob.v !== 1 || blob.alg !== 'A256GCM') return false;
  if (typeof blob.iv !== 'string' || !B64U_IV_RE.test(blob.iv)) return false;
  if (typeof blob.ct !== 'string' || !B64U_CT_RE.test(blob.ct)) return false;
  const serialized = JSON.stringify({ v: 1, alg: 'A256GCM', iv: blob.iv, ct: blob.ct });
  return new TextEncoder().encode(serialized).byteLength <= MAX_BLOB_BYTES;
}

function timingSafeEqualStr(a, b) {
  const sA = String(a || '');
  const sB = String(b || '');
  if (sA.length !== sB.length || sA.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < sA.length; i += 1) diff |= sA.charCodeAt(i) ^ sB.charCodeAt(i);
  return diff === 0;
}

function randomToken() {
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  let bin = '';
  for (let i = 0; i < buf.length; i += 1) bin += String.fromCharCode(buf[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(str) {
  const data = new TextEncoder().encode(String(str));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);
    const kv = env.ATLAS_ROOMS;
    if (!kv) return jsonResp({ ok: false, error: 'kv-not-bound' }, 500);

    // POST /rooms
    if (request.method === 'POST' && url.pathname === '/rooms') {
      let body;
      try { body = await request.json(); } catch { return jsonResp({ ok: false, error: 'invalid-json' }, 400); }
      const { roomId, hostBlob, ttlSec } = body || {};
      if (!ROOM_ID_RE.test(String(roomId || ''))) return jsonResp({ ok: false, error: 'invalid-room-id' }, 400);
      if (new TextEncoder().encode(JSON.stringify(hostBlob || {})).byteLength > MAX_BLOB_BYTES) {
        return jsonResp({ ok: false, error: 'payload-too-large' }, 413);
      }
      if (!isValidBlob(hostBlob)) return jsonResp({ ok: false, error: 'invalid-blob' }, 400);

      const exists = await kv.get(`room:${roomId}`);
      if (exists) return jsonResp({ ok: false, error: 'room-exists' }, 409);

      const ttl = Math.min(86400, Math.max(60, Number(ttlSec) || 86400));
      const now = Date.now();
      const expiresAt = now + ttl * 1000;
      const hostToken = randomToken();
      const record = {
        roomId,
        hostBlob: { v: 1, alg: 'A256GCM', iv: hostBlob.iv, ct: hostBlob.ct },
        guests: [],
        hostTokenHash: await sha256Hex(hostToken),
        createdAt: now,
        expiresAt,
      };
      await kv.put(`room:${roomId}`, JSON.stringify(record), { expirationTtl: ttl });
      return jsonResp({ ok: true, roomId, hostToken, expiresAt }, 201);
    }

    const roomMatch = url.pathname.match(/^\/rooms\/([^/]+)(\/guests)?$/);
    if (!roomMatch) return jsonResp({ ok: false, error: 'not-found' }, 404);
    const roomId = roomMatch[1];
    const isGuests = Boolean(roomMatch[2]);
    if (!ROOM_ID_RE.test(roomId)) return jsonResp({ ok: false, error: 'invalid-room-id' }, 400);

    const raw = await kv.get(`room:${roomId}`);
    if (!raw) return jsonResp({ ok: false, error: 'room-not-found' }, 404);
    const record = JSON.parse(raw);
    if (Date.now() > record.expiresAt) {
      await kv.delete(`room:${roomId}`);
      return jsonResp({ ok: false, error: 'room-expired' }, 404);
    }

    // GET /rooms/:id
    if (request.method === 'GET' && !isGuests) {
      return jsonResp({
        ok: true,
        roomId: record.roomId,
        hostBlob: record.hostBlob,
        guests: record.guests,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
      });
    }

    // POST /rooms/:id/guests
    if (request.method === 'POST' && isGuests) {
      let body;
      try { body = await request.json(); } catch { return jsonResp({ ok: false, error: 'invalid-json' }, 400); }
      const { guestBlob } = body || {};
      if (new TextEncoder().encode(JSON.stringify(guestBlob || {})).byteLength > MAX_BLOB_BYTES) {
        return jsonResp({ ok: false, error: 'payload-too-large' }, 413);
      }
      if (!isValidBlob(guestBlob)) return jsonResp({ ok: false, error: 'invalid-blob' }, 400);
      if (record.guests.length >= MAX_GUESTS) return jsonResp({ ok: false, error: 'room-full' }, 429);

      const id = `g_${randomToken().slice(0, 10)}`;
      record.guests.push({
        id,
        blob: { v: 1, alg: 'A256GCM', iv: guestBlob.iv, ct: guestBlob.ct },
        at: Date.now(),
      });
      const remainSec = Math.max(60, Math.ceil((record.expiresAt - Date.now()) / 1000));
      await kv.put(`room:${roomId}`, JSON.stringify(record), { expirationTtl: remainSec });
      return jsonResp({ ok: true, id, count: record.guests.length }, 201);
    }

    // DELETE /rooms/:id
    if (request.method === 'DELETE' && !isGuests) {
      const token = request.headers.get('X-Host-Token') || '';
      const tokenHash = await sha256Hex(token);
      if (!timingSafeEqualStr(tokenHash, record.hostTokenHash)) {
        return jsonResp({ ok: false, error: 'forbidden' }, 403);
      }
      await kv.delete(`room:${roomId}`);
      return jsonResp({ ok: true, deleted: true });
    }

    return jsonResp({ ok: false, error: 'method-not-allowed' }, 405);
  },
};
