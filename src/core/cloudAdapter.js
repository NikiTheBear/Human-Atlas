/* ============================================================
   cloudAdapter.js — 云端数据层抽象（默认不启用）

   目的：把「将来可能接 Supabase / Cloudflare D1」这件事
   收敛到一个接口里，现在不接，将来不需要重构业务代码。

   默认实现 LocalOnlyAdapter：所有方法本地静默处理，
   不发出任何网络请求，不上传任何数据。

   如果将来启用云端，需要满足三条：
     1. 用户在 UI 里明确勾选同意（consentGiven = true）
     2. 只上传维度分与面具指数，绝不上传答题原文与身份信息
     3. 管理员密钥永远不进前端仓库（用服务端函数或边缘函数代理）
   ============================================================ */

import {
  SYNTHETIC_NORM_META,
  getSyntheticDimPercentiles,
  getSyntheticEcologyPercentiles,
} from './syntheticNorms.js';
import {
  E2EE_DEFAULT_TTL_SEC,
  E2EE_MAX_BLOB_BYTES,
  E2EE_MAX_GUESTS,
  e2eeIsValidBlob,
  e2eeGenerateHostToken,
} from './e2eeRoom.js';

/** 统一接口 */
export const ADAPTER_INTERFACE = [
  'saveAnonymousSample',
  'fetchNormPercentiles',
  'createInviteRoom',
  'submitGuestToRoom',
];

const LS_CONSENT = 'human-atlas::consent::anonymous';
const LS_SAMPLES = 'human-atlas::local::samples';
const LS_ROOMS = 'human-atlas::local::rooms';
const LS_E2EE_RELAY_URL = 'human-atlas::e2ee::relayUrl';
const SS_E2EE_HOST_TOKENS = 'human-atlas::e2ee::hostTokens';
const SS_E2EE_PENDING_JOIN = 'human-atlas::e2ee::pendingJoin';
const E2EE_BC_NAME = 'human-atlas::e2ee-rooms';

/* ------------------------------------------------------------
   本地实现
   ------------------------------------------------------------ */

const readJSON = (key, fallback) => {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
};

const writeJSON = (key, value) => {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* 配额满了就静默放弃，本地适配器不该影响主流程 */ }
};

function readSessionJSON(key, fallback) {
  if (typeof sessionStorage === 'undefined') return fallback;
  try {
    return JSON.parse(sessionStorage.getItem(key) || 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

function writeSessionJSON(key, value) {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* ignore */ }
}

function notifyRoomBroadcast(payload) {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(E2EE_BC_NAME);
    ch.postMessage(payload);
    ch.close();
  } catch { /* ignore */ }
}

export function subscribeE2eeRoomUpdates(handler) {
  if (typeof BroadcastChannel === 'undefined' || typeof handler !== 'function') return () => {};
  try {
    const ch = new BroadcastChannel(E2EE_BC_NAME);
    ch.addEventListener('message', (e) => handler(e?.data));
    return () => {
      try { ch.close(); } catch { /* ignore */ }
    };
  } catch {
    return () => {};
  }
}

function pruneLocalRooms(rooms) {
  const now = Date.now();
  const next = {};
  let changed = false;
  for (const [id, room] of Object.entries(rooms || {})) {
    if (!room || typeof room !== 'object') {
      changed = true;
      continue;
    }
    const exp = Number.isFinite(room.expiresAt) ? room.expiresAt : (Number(room.at || now) + E2EE_DEFAULT_TTL_SEC * 1000);
    if (now > exp) {
      changed = true;
      continue;
    }
    next[id] = room;
  }
  return { rooms: next, changed };
}

function localQuantileR7(sorted, q) {
  const n = sorted.length;
  if (!n) return 50;
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
}

function assertRelayEndpointSafe(endpoint) {
  const raw = String(endpoint || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('中继地址为空');
  let u;
  try { u = new URL(raw); } catch { throw new Error('中继地址格式无效'); }
  const host = u.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback)) {
    throw new Error('公网中继必须使用 https://（仅本机 127.0.0.1 / localhost 允许 http://）');
  }
  return raw;
}

function assertZeroKnowledgePayload(body, secretKeyB64 = '') {
  const serialized = typeof body === 'string' ? body : JSON.stringify(body || {});
  if (secretKeyB64 && serialized.includes(secretKeyB64)) {
    throw new Error('安全拦截：中继请求体检测到对称密钥泄露');
  }
  if (/(?:HA[34]-|HA4J-|#key=)/.test(serialized)) {
    throw new Error('安全拦截：中继请求体检测到明文存档码或密钥片段');
  }
}

export function loadE2eeRelayUrl() {
  if (typeof localStorage === 'undefined') return '';
  try { return String(localStorage.getItem(LS_E2EE_RELAY_URL) || '').trim(); } catch { return ''; }
}

export function saveE2eeRelayUrl(url) {
  if (typeof localStorage === 'undefined') return '';
  const clean = String(url || '').trim().replace(/\/+$/, '');
  if (!clean) {
    try { localStorage.removeItem(LS_E2EE_RELAY_URL); } catch { /* ignore */ }
    return '';
  }
  const safe = assertRelayEndpointSafe(clean);
  try { localStorage.setItem(LS_E2EE_RELAY_URL, safe); } catch { /* ignore */ }
  return safe;
}

export function saveE2eeHostToken(roomId, hostToken) {
  if (!roomId || !hostToken) return;
  const map = readSessionJSON(SS_E2EE_HOST_TOKENS, {});
  map[roomId] = hostToken;
  writeSessionJSON(SS_E2EE_HOST_TOKENS, map);
}

export function loadE2eeHostToken(roomId) {
  const map = readSessionJSON(SS_E2EE_HOST_TOKENS, {});
  return map[roomId] || '';
}

export function removeE2eeHostToken(roomId) {
  const map = readSessionJSON(SS_E2EE_HOST_TOKENS, {});
  if (roomId && roomId in map) {
    delete map[roomId];
    writeSessionJSON(SS_E2EE_HOST_TOKENS, map);
  }
}

export function savePendingE2eeJoin(ctx) {
  if (!ctx || typeof ctx !== 'object') return;
  writeSessionJSON(SS_E2EE_PENDING_JOIN, {
    roomId: String(ctx.roomId || ''),
    mode: ctx.mode === 'johari' ? 'johari' : 'compare',
    relayUrl: String(ctx.relayUrl || ''),
    keyB64: String(ctx.keyB64 || ''),
    seal: String(ctx.seal || ''),
    at: Date.now(),
  });
}

export function consumePendingE2eeJoin() {
  const cur = readSessionJSON(SS_E2EE_PENDING_JOIN, null);
  writeSessionJSON(SS_E2EE_PENDING_JOIN, null);
  if (!cur || !cur.keyB64) return null;
  if (Date.now() - Number(cur.at || 0) > 3600 * 1000) return null;
  return cur;
}

/** 把 state 压缩成「只含分数」的匿名样本 */
function toSample(state, dimOrder) {
  const scores = {};
  for (const d of dimOrder || []) {
    const v = state?.computedScores?.[d];
    if (Number.isFinite(v)) scores[d] = Math.round(v);
  }
  return {
    v: 1,
    at: Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1),
    mask: Number.isFinite(state?.maskIndex) ? Math.round(state.maskIndex) : null,
    vols: (state?.completedVolumes || []).length,
    scores,
  };
}

export const LocalOnlyAdapter = {
  name: 'local-only',

  /** 是否已获得匿名贡献同意 */
  hasConsent() {
    return readJSON(LS_CONSENT, false) === true;
  },

  setConsent(flag) {
    writeJSON(LS_CONSENT, Boolean(flag));
    return this.hasConsent();
  },

  /**
   * 保存一条匿名样本。
   * 未同意时直接返回 { skipped: true }，不做任何事。
   */
  async saveAnonymousSample(state, dimOrder) {
    if (!this.hasConsent()) return { ok: true, skipped: true, reason: 'no-consent' };
    const list = readJSON(LS_SAMPLES, []);
    const sample = toSample(state, dimOrder);
    if (!Object.keys(sample.scores).length) return { ok: false, reason: 'empty' };
    list.push(sample);
    /* 只留最近 200 条，避免把 localStorage 撑满 */
    writeJSON(LS_SAMPLES, list.slice(-200));
    return { ok: true, sample, total: Math.min(list.length, 200) };
  },

  /**
   * 返回常模分位参考（P10 / P25 / P50 / P75 / P90）。
   * · 本地真实样本 >= 30 条时优先使用本地样本分布
   * · 否则默认回落至构建期 10,000 人合成蒙特卡洛常模（零网络请求）
   */
  async fetchNormPercentiles(dimOrder, { syntheticFallback = true } = {}) {
    const list = readJSON(LS_SAMPLES, []);
    if (list.length >= 30) {
      const out = {};
      for (const d of dimOrder || []) {
        const vals = list.map((s) => s.scores?.[d]).filter(Number.isFinite).sort((a, b) => a - b);
        if (vals.length < 30) continue;
        out[d] = {
          p10: localQuantileR7(vals, 0.10),
          p25: localQuantileR7(vals, 0.25),
          p50: localQuantileR7(vals, 0.50),
          p75: localQuantileR7(vals, 0.75),
          p90: localQuantileR7(vals, 0.90),
        };
      }
      return {
        ok: true,
        source: 'local-samples',
        badge: `本机累积样本 (N=${list.length})`,
        disclaimer: '基于本机已自愿保存的匿名样本分位计算，样本量较小，仅供参考。',
        percentiles: out,
        ecologies: getSyntheticEcologyPercentiles(),
        n: list.length,
        dyadN: SYNTHETIC_NORM_META.dyadN,
      };
    }

    if (!syntheticFallback) {
      return {
        ok: true,
        source: 'local-samples',
        badge: `本机累积样本 (N=${list.length})`,
        disclaimer: '本机样本不足 30 条，未生成常模分位。',
        percentiles: null,
        n: list.length,
      };
    }

    return {
      ok: true,
      source: SYNTHETIC_NORM_META.source,
      badge: SYNTHETIC_NORM_META.badge,
      disclaimer: SYNTHETIC_NORM_META.disclaimer,
      percentiles: getSyntheticDimPercentiles(dimOrder),
      ecologies: getSyntheticEcologyPercentiles(),
      n: SYNTHETIC_NORM_META.n,
      dyadN: SYNTHETIC_NORM_META.dyadN,
    };
  },

  /** 创建邀请房间（支持旧版明文字符串与 Wave 3C E2EE 密文对象，零网络） */
  async createInviteRoom(hostPayload, opts = {}) {
    const { rooms, changed } = pruneLocalRooms(readJSON(LS_ROOMS, {}));
    const isEncrypted = hostPayload && typeof hostPayload === 'object' && hostPayload.hostBlob;
    const isDirectBlob = hostPayload && typeof hostPayload === 'object' && hostPayload.alg === 'A256GCM';

    if (isEncrypted || isDirectBlob) {
      const blob = isEncrypted ? hostPayload.hostBlob : hostPayload;
      if (!e2eeIsValidBlob(blob)) return { ok: false, error: 'invalid-blob' };
      const roomId = String((isEncrypted ? hostPayload.roomId : opts.roomId) || `rm_${Math.random().toString(36).slice(2, 14)}`);
      if (rooms[roomId]) return { ok: false, error: 'room-exists' };
      const ttlSec = Math.min(E2EE_DEFAULT_TTL_SEC, Math.max(60, Number((isEncrypted ? hostPayload.ttlSec : opts.ttlSec) || E2EE_DEFAULT_TTL_SEC)));
      const now = Date.now();
      const expiresAt = now + ttlSec * 1000;
      const hostToken = String((isEncrypted ? hostPayload.hostToken : opts.hostToken) || (typeof globalThis.crypto?.getRandomValues === 'function' ? e2eeGenerateHostToken() : Math.random().toString(36).slice(2)));
      rooms[roomId] = {
        v: 1,
        roomId,
        encrypted: true,
        hostBlob: { v: 1, alg: 'A256GCM', iv: blob.iv, ct: blob.ct },
        guests: [],
        hostToken,
        createdAt: now,
        expiresAt,
      };
      writeJSON(LS_ROOMS, rooms);
      notifyRoomBroadcast({ type: 'room-created', roomId });
      return { ok: true, roomId, hostToken, expiresAt, transport: 'local-relay' };
    }

    const id = Math.random().toString(36).slice(2, 8);
    const now = Date.now();
    rooms[id] = {
      hostCode: hostPayload,
      guests: [],
      at: now,
      createdAt: now,
      expiresAt: now + E2EE_DEFAULT_TTL_SEC * 1000,
    };
    writeJSON(LS_ROOMS, rooms);
    if (changed) { /* already pruned */ }
    const loc = typeof location !== 'undefined' ? `${location.origin}${location.pathname}` : '';
    return { ok: true, roomId: id, url: `${loc}#/join?id=${id}` };
  },

  /** 读取本地房间（自动清理过期记录，绝不返回 hostToken） */
  async fetchInviteRoom(roomId) {
    const { rooms, changed } = pruneLocalRooms(readJSON(LS_ROOMS, {}));
    if (changed) writeJSON(LS_ROOMS, rooms);
    const room = rooms[roomId];
    if (!room) return { ok: false, error: 'room-not-found' };
    if (room.encrypted) {
      return {
        ok: true,
        roomId: room.roomId,
        hostBlob: room.hostBlob,
        guests: Array.isArray(room.guests) ? room.guests : [],
        createdAt: room.createdAt,
        expiresAt: room.expiresAt,
        transport: 'local-relay',
      };
    }
    return {
      ok: true,
      roomId,
      hostCode: room.hostCode,
      guests: Array.isArray(room.guests) ? room.guests : [],
      createdAt: room.createdAt || room.at,
      expiresAt: room.expiresAt,
      transport: 'local-relay',
    };
  },

  /** 好友加入房间（支持旧版明文字符串与 E2EE 密文对象） */
  async submitGuestToRoom(roomId, guestPayload) {
    const { rooms, changed } = pruneLocalRooms(readJSON(LS_ROOMS, {}));
    if (changed) writeJSON(LS_ROOMS, rooms);
    const room = rooms[roomId];
    if (!room) return { ok: false, reason: 'room-not-found', error: 'room-not-found' };

    if (room.encrypted || (guestPayload && typeof guestPayload === 'object' && guestPayload.alg === 'A256GCM')) {
      const serialized = JSON.stringify(guestPayload || {});
      if (new TextEncoder().encode(serialized).byteLength > E2EE_MAX_BLOB_BYTES) {
        return { ok: false, reason: 'payload-too-large', error: 'payload-too-large' };
      }
      if (!e2eeIsValidBlob(guestPayload)) {
        return { ok: false, reason: 'invalid-blob', error: 'invalid-blob' };
      }
      if ((room.guests || []).length >= E2EE_MAX_GUESTS) {
        return { ok: false, reason: 'room-full', error: 'room-full' };
      }
      const id = `g_${Math.random().toString(36).slice(2, 10)}`;
      room.guests.push({
        id,
        blob: { v: 1, alg: 'A256GCM', iv: guestPayload.iv, ct: guestPayload.ct },
        at: Date.now(),
      });
      writeJSON(LS_ROOMS, rooms);
      notifyRoomBroadcast({ type: 'guest-joined', roomId, id });
      return { ok: true, id, count: room.guests.length };
    }

    room.guests.push({ code: guestPayload, at: Date.now() });
    writeJSON(LS_ROOMS, rooms);
    return { ok: true, count: room.guests.length };
  },

  /** 房主销毁本地房间 */
  async deleteInviteRoom(roomId, hostToken = '') {
    const { rooms } = pruneLocalRooms(readJSON(LS_ROOMS, {}));
    const room = rooms[roomId];
    if (!room) return { ok: false, error: 'room-not-found' };
    if (room.encrypted && room.hostToken && hostToken && room.hostToken !== hostToken) {
      return { ok: false, error: 'forbidden' };
    }
    delete rooms[roomId];
    writeJSON(LS_ROOMS, rooms);
    notifyRoomBroadcast({ type: 'room-deleted', roomId });
    return { ok: true, deleted: true };
  },

  /** 清空本地所有云端适配器数据（用户行权「删除我的数据」） */
  async purge() {
    writeJSON(LS_SAMPLES, []);
    writeJSON(LS_ROOMS, {});
    writeJSON(LS_CONSENT, false);
    return { ok: true };
  },
};

/* ------------------------------------------------------------
   可选自托管无状态 E2EE 中继适配器（用户显式填写 URL 后启用）
   ------------------------------------------------------------ */

export function createE2eeRelayAdapter(endpoint, { secretKeyB64 = '' } = {}) {
  const base = assertRelayEndpointSafe(endpoint);

  const req = async (path, { method = 'GET', body = null, hostToken = '' } = {}) => {
    const headers = { 'content-type': 'application/json' };
    if (hostToken) headers['X-Host-Token'] = hostToken;
    let payloadStr;
    if (body !== null) {
      assertZeroKnowledgePayload(body, secretKeyB64);
      payloadStr = JSON.stringify(body);
    }
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: payloadStr,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({ ok: false, error: `http-${res.status}` }));
    if (!res.ok) return { ...data, ok: false, status: res.status };
    return { ...data, ok: true, status: res.status, transport: 'remote-relay' };
  };

  return {
    name: 'e2ee-relay',
    endpoint: base,
    createInviteRoom: ({ roomId, hostBlob, ttlSec = E2EE_DEFAULT_TTL_SEC }) => req('/rooms', {
      method: 'POST',
      body: { roomId, hostBlob, ttlSec },
    }),
    fetchInviteRoom: (roomId) => req(`/rooms/${encodeURIComponent(roomId)}`, { method: 'GET' }),
    submitGuestToRoom: (roomId, guestBlob) => req(`/rooms/${encodeURIComponent(roomId)}/guests`, {
      method: 'POST',
      body: { guestBlob },
    }),
    deleteInviteRoom: (roomId, hostToken) => req(`/rooms/${encodeURIComponent(roomId)}`, {
      method: 'DELETE',
      hostToken,
    }),
  };
}

/* ------------------------------------------------------------
   将来可插拔的服务端实现骨架（现在不启用）
   ------------------------------------------------------------ */

/**
 * @param {string} endpoint 例如 https://xxx.supabase.co/functions/v1/atlas
 * @returns 与 LocalOnlyAdapter 同接口的对象
 */
export function createRemoteAdapter(endpoint) {
  const call = async (action, payload) => {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, payload }),
    });
    if (!res.ok) throw new Error(`remote ${action} failed: ${res.status}`);
    return res.json();
  };

  return {
    name: 'remote',
    hasConsent: () => LocalOnlyAdapter.hasConsent(),
    setConsent: (f) => LocalOnlyAdapter.setConsent(f),
    saveAnonymousSample: (state, dimOrder) => (
      LocalOnlyAdapter.hasConsent()
        ? call('sample', toSample(state, dimOrder))
        : Promise.resolve({ ok: true, skipped: true })
    ),
    fetchNormPercentiles: (dimOrder) => call('percentiles', { dimOrder }),
    createInviteRoom: (hostCode) => call('room.create', { hostCode }),
    submitGuestToRoom: (roomId, guestCode) => call('room.join', { roomId, guestCode }),
    purge: () => call('purge', {}),
  };
}

/* ------------------------------------------------------------
   当前生效的适配器
   ------------------------------------------------------------ */

let current = LocalOnlyAdapter;

export function getAdapter() {
  return current;
}

export function setAdapter(next) {
  current = next || LocalOnlyAdapter;
  return current;
}

/** 给 UI 用的知情同意文案 */
export const CONSENT_COPY = {
  title: '是否愿意匿名贡献维度分',
  body: '勾选后，你的 127 个维度分与面具厚度会被压缩成一条匿名样本，只保存在这台设备上。'
    + '不包含任何答题原文、昵称或身份信息。你随时可以关闭并清空。',
  accept: '我愿意匿名贡献',
  decline: '暂不参与',
};
