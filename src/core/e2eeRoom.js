/* ============================================================
   e2eeRoom.js — HA-12 端到端加密（E2EE）阅后即焚协同房协议
   · 原生 Web Crypto API (AES-256-GCM, 96-bit IV, 128-bit Auth Tag)
   · AAD 绑定 roomId 与 role，防跨房重放与角色篡改
   · 对称密钥仅存于 URL #key=<b64url> Fragment（RFC 3986 不发往服务端）
   · 严格明文白名单：只允许 HA3-/HA4-/HA4J- 短码，严禁 notes / BYOK Key
   ============================================================ */

export const E2EE_PROTOCOL_VERSION = 1;
export const E2EE_MAX_BLOB_BYTES = 4096;
export const E2EE_MAX_GUESTS = 12;
export const E2EE_DEFAULT_TTL_SEC = 86400;
export const E2EE_SEAL_PREFIX = 'HA4E1-';

const e2eeTextEnc = new TextEncoder();
const e2eeTextDec = new TextDecoder();

export function e2eeSupported() {
  const c = globalThis.crypto;
  return Boolean(c && c.subtle && typeof c.getRandomValues === 'function');
}

function e2eeRandomBytes(len) {
  const out = new Uint8Array(len);
  globalThis.crypto.getRandomValues(out);
  return out;
}

function e2eeB64uEncode(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u8.length; i += 1) bin += String.fromCharCode(u8[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function e2eeB64uDecode(str) {
  const clean = String(str || '').trim();
  if (!/^[A-Za-z0-9\-_]+$/.test(clean)) throw new Error('invalid-base64url');
  const pad = clean.length % 4 ? '='.repeat(4 - (clean.length % 4)) : '';
  const bin = atob(clean.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export function e2eeSafeNickname(str) {
  return String(str || '').trim().slice(0, 12);
}

export function e2eeSafeRelation(str) {
  return String(str || '').trim().slice(0, 8);
}

export async function e2eeGenerateKey() {
  if (!e2eeSupported()) throw new Error('当前环境不支持 Web Crypto API');
  const key = await globalThis.crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const raw = await globalThis.crypto.subtle.exportKey('raw', key);
  return e2eeB64uEncode(new Uint8Array(raw));
}

export function e2eeGenerateRoomId() {
  return `rm_${e2eeB64uEncode(e2eeRandomBytes(12))}`;
}

export function e2eeGenerateHostToken() {
  return e2eeB64uEncode(e2eeRandomBytes(16));
}

export function e2eeValidateShareCode(kind, code) {
  const s = String(code || '').trim();
  if (!s) return false;
  if (kind === 'compare') return /^HA[34]-[A-Za-z0-9\-_]{16,420}$/.test(s);
  if (kind === 'johari') return /^HA4J-[A-Za-z0-9\-_]{12,140}$/.test(s);
  return false;
}

function e2eeSanitizeEnvelope(env) {
  if (!env || typeof env !== 'object') return { ok: false, error: '信封格式无效' };
  const kind = env.kind === 'johari' ? 'johari' : env.kind === 'compare' ? 'compare' : '';
  const role = env.role === 'host' ? 'host' : env.role === 'guest' ? 'guest' : '';
  if (!kind || !role) return { ok: false, error: '信封类型或角色非法' };
  const code = String(env.code || '').trim();
  if (!e2eeValidateShareCode(kind, code)) {
    return { ok: false, error: kind === 'johari' ? '仅允许加密标准 HA4J- 印象码' : '仅允许加密标准 HA3-/HA4- 存档码' };
  }
  return {
    ok: true,
    envelope: {
      v: E2EE_PROTOCOL_VERSION,
      kind,
      role,
      code,
      nickname: e2eeSafeNickname(env.nickname),
      relation: e2eeSafeRelation(env.relation),
      at: Number.isFinite(env.at) ? env.at : Date.now(),
    },
  };
}

async function e2eeImportKey(keyB64, usages) {
  const raw = e2eeB64uDecode(keyB64);
  if (raw.byteLength !== 32) throw new Error('密钥长度必须为 256-bit');
  return globalThis.crypto.subtle.importKey(
    'raw',
    raw,
    { name: 'AES-GCM', length: 256 },
    false,
    usages,
  );
}

function e2eeAadBytes(roomId, role) {
  return e2eeTextEnc.encode(`human-atlas:room:v${E2EE_PROTOCOL_VERSION}:${roomId}:${role}`);
}

export function e2eeIsValidBlob(blob) {
  if (!blob || typeof blob !== 'object') return false;
  if (blob.v !== E2EE_PROTOCOL_VERSION || blob.alg !== 'A256GCM') return false;
  if (typeof blob.iv !== 'string' || !/^[A-Za-z0-9\-_]{16}$/.test(blob.iv)) return false;
  if (typeof blob.ct !== 'string' || !/^[A-Za-z0-9\-_]{24,}$/.test(blob.ct)) return false;
  const serialized = JSON.stringify({ v: blob.v, alg: blob.alg, iv: blob.iv, ct: blob.ct });
  return e2eeTextEnc.encode(serialized).byteLength <= E2EE_MAX_BLOB_BYTES;
}

export async function e2eeEncryptEnvelope({ roomId, role, kind, code, nickname = '', relation = '', keyB64 }) {
  if (!e2eeSupported()) throw new Error('当前非安全上下文无法启用 Web Crypto');
  if (!/^rm_[A-Za-z0-9\-_]{12,32}$/.test(String(roomId || ''))) {
    throw new Error('房号格式无效');
  }
  const clean = e2eeSanitizeEnvelope({ kind, role, code, nickname, relation, at: Date.now() });
  if (!clean.ok) throw new Error(clean.error);

  const key = await e2eeImportKey(keyB64, ['encrypt']);
  const iv = e2eeRandomBytes(12);
  const aad = e2eeAadBytes(roomId, clean.envelope.role);
  const pt = e2eeTextEnc.encode(JSON.stringify(clean.envelope));
  const ctBuf = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    key,
    pt,
  );
  const blob = {
    v: E2EE_PROTOCOL_VERSION,
    alg: 'A256GCM',
    iv: e2eeB64uEncode(iv),
    ct: e2eeB64uEncode(new Uint8Array(ctBuf)),
  };
  if (!e2eeIsValidBlob(blob)) throw new Error('加密载荷超过 4 KB 上限');
  return blob;
}

export async function e2eeDecryptEnvelope({ roomId, role, blob, keyB64 }) {
  if (!e2eeSupported()) return { ok: false, error: '当前非安全上下文无法启用 Web Crypto' };
  if (!e2eeIsValidBlob(blob)) return { ok: false, error: '密文信封格式非法或超限' };
  try {
    const key = await e2eeImportKey(keyB64, ['decrypt']);
    const iv = e2eeB64uDecode(blob.iv);
    const ct = e2eeB64uDecode(blob.ct);
    const aad = e2eeAadBytes(roomId, role);
    const ptBuf = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
      key,
      ct,
    );
    const parsed = JSON.parse(e2eeTextDec.decode(ptBuf));
    const clean = e2eeSanitizeEnvelope(parsed);
    if (!clean.ok) return clean;
    if (clean.envelope.role !== role) return { ok: false, error: '信封角色校验失败' };
    return { ok: true, envelope: clean.envelope };
  } catch {
    return { ok: false, error: '解密失败：密钥不匹配、房号/角色不符或密文已被篡改' };
  }
}

export function e2eeFormatSeal(blob) {
  if (!e2eeIsValidBlob(blob)) throw new Error('无效密文信封');
  return `${E2EE_SEAL_PREFIX}${blob.iv}.${blob.ct}`;
}

export function e2eeParseSeal(text) {
  const raw = String(text || '').trim();
  const match = raw.match(/HA4E1-([A-Za-z0-9\-_]{16})\.([A-Za-z0-9\-_]{24,})/);
  if (!match) return { ok: false, error: '未识别到有效的 HA4E1- 加密封签' };
  const blob = { v: E2EE_PROTOCOL_VERSION, alg: 'A256GCM', iv: match[1], ct: match[2] };
  if (!e2eeIsValidBlob(blob)) return { ok: false, error: '加密封签校验未通过或超限' };
  return { ok: true, blob };
}

export function e2eeBuildJoinUrl({
  baseHref = '',
  roomId,
  mode = 'compare',
  keyB64,
  relayUrl = '',
  seal = '',
} = {}) {
  const base = baseHref
    || (typeof location !== 'undefined' ? `${location.origin}${location.pathname}` : 'https://example.com/');
  const sp = new URLSearchParams();
  sp.set('room', String(roomId || ''));
  sp.set('mode', mode === 'johari' ? 'johari' : 'compare');
  if (relayUrl) sp.set('relay', relayUrl);
  if (seal) sp.set('blob', seal);
  return `${base}#/join?${sp.toString()}#key=${String(keyB64 || '')}`;
}
