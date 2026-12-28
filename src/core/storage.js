/* ============================================================
   storage.js — 本地存档 / 断点续存 / HA3- 灵魂存档码编解码
   ============================================================ */

const LS_KEY = 'human-atlas::state::v4';
const LS_LEGACY_KEY = 'human-atlas::state::v3';
const LS_PROFILES_INDEX = 'human-atlas::profiles::v1';
const LS_THEME = 'human-atlas::theme';
const LS_META = 'human-atlas::meta';
const LS_PEERS = 'human-atlas::peers::v1';
const LS_SCENARIO = 'human-atlas::activeScenario';
const SS_PENDING_INVITE = 'human-atlas::pendingCompareInvite';
const SS_PENDING_PAIR = 'human-atlas::pendingComparePair';
const MAX_PROFILES = 6;
export const SCHEMA_VERSION = '4.0';
export const BUNDLE_SCHEMA_VERSION = '4.1';
export const CODE_PREFIX = 'HA4-';
export const LEGACY_PREFIX = 'HA3-';

/** 十六卷全集（编码顺序 = bit 位序，禁止重排） */
export const ALL_VOLUMES = [
  'vol1', 'vol2', 'vol3', 'vol4', 'vol5', 'vol6', 'vol7', 'vol8',
  'vol9', 'vol10', 'vol11', 'vol12', 'vol13', 'vol14', 'vol15', 'vol16',
];

/** 第一辑 · 本源八卷 / 第二辑 · 破圈深水八卷 */
export const CORE_VOLUMES = ALL_VOLUMES.slice(0, 8);
export const EXPANSION_VOLUMES = ALL_VOLUMES.slice(8);

function emptyState() {
  return {
    version: SCHEMA_VERSION,
    nickname: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    completedVolumes: [],
    inProgress: {},
    answersByVolume: {},
    computedScores: {},
    maskIndex: null,
    topValues: [],
    initialSnapshot: {},
    johariReplies: [],
    notes: {},
    flags: {},
    telemetry: {},
  };
}

function safeParse(raw, fallback) {
  try {
    const v = JSON.parse(raw);
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------
   多档案槽位管理（default 沿用 LS_KEY 保持 100% 向后兼容）
   ------------------------------------------------------------ */

function profileStorageKey(id) {
  return !id || id === 'default' ? LS_KEY : `${LS_KEY}::p::${id}`;
}

function readProfilesIndex() {
  if (typeof localStorage === 'undefined') {
    return { activeId: 'default', items: [{ id: 'default', label: '主档案', updatedAt: Date.now() }] };
  }
  const parsed = safeParse(localStorage.getItem(LS_PROFILES_INDEX), null);
  const items = Array.isArray(parsed?.items)
    ? parsed.items.filter((it) => it && typeof it.id === 'string' && it.id.trim())
    : [];
  if (!items.some((it) => it.id === 'default')) {
    items.unshift({ id: 'default', label: '主档案', updatedAt: Date.now() });
  }
  const activeId = items.some((it) => it.id === parsed?.activeId) ? parsed.activeId : 'default';
  return { activeId, items: items.slice(0, MAX_PROFILES) };
}

function writeProfilesIndex(index) {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LS_PROFILES_INDEX, JSON.stringify({
      activeId: index.activeId || 'default',
      items: (index.items || []).slice(0, MAX_PROFILES),
    }));
  } catch { /* ignore */ }
}

export function getActiveProfileId() {
  return readProfilesIndex().activeId;
}

function sanitizeLoadedState(parsed) {
  if (!parsed || typeof parsed !== 'object') return emptyState();
  const migrated = migrate({ ...emptyState(), ...parsed });
  const state = { ...emptyState(), ...migrated };
  if (!Array.isArray(state.completedVolumes)) state.completedVolumes = [];
  if (!state.inProgress || typeof state.inProgress !== 'object') state.inProgress = {};
  if (!state.answersByVolume || typeof state.answersByVolume !== 'object') state.answersByVolume = {};
  if (!state.computedScores || typeof state.computedScores !== 'object') state.computedScores = {};
  if (!Array.isArray(state.topValues)) state.topValues = [];
  if (!state.telemetry || typeof state.telemetry !== 'object') state.telemetry = {};
  if (!state.flags || typeof state.flags !== 'object') state.flags = {};
  state.completedVolumes = state.completedVolumes.filter((v) => ALL_VOLUMES.includes(v));
  if (!state.initialSnapshot || typeof state.initialSnapshot !== 'object') state.initialSnapshot = {};
  if (!Array.isArray(state.johariReplies)) state.johariReplies = [];
  if (!state.notes || typeof state.notes !== 'object' || Array.isArray(state.notes)) state.notes = {};
  return state;
}

function readSlotState(id) {
  if (typeof localStorage === 'undefined') return emptyState();
  const key = profileStorageKey(id);
  let raw = localStorage.getItem(key);
  if (!raw && (!id || id === 'default')) {
    raw = localStorage.getItem(LS_LEGACY_KEY);
    if (raw) {
      try { localStorage.setItem(LS_KEY, raw); } catch { /* ignore */ }
    }
  }
  const parsed = raw ? safeParse(raw, null) : null;
  return sanitizeLoadedState(parsed);
}

export function loadProfileSummary(id) {
  const idx = readProfilesIndex();
  const meta = idx.items.find((it) => it.id === id) || { id, label: id === 'default' ? '主档案' : id, updatedAt: 0 };
  const st = readSlotState(id);
  const dimCount = Object.values(st.computedScores || {}).filter(Number.isFinite).length;
  return {
    id: meta.id,
    label: meta.label,
    updatedAt: st.updatedAt || meta.updatedAt || 0,
    completedCount: (st.completedVolumes || []).length,
    dimCount,
    nickname: st.nickname || '',
    active: idx.activeId === meta.id,
    state: st,
  };
}

export function listProfiles() {
  const idx = readProfilesIndex();
  return idx.items.map((it) => {
    const s = loadProfileSummary(it.id);
    const { state: _ignore, ...summary } = s;
    void _ignore;
    return summary;
  });
}

export function createProfile(label = '访客档案') {
  const idx = readProfilesIndex();
  if (idx.items.length >= MAX_PROFILES) {
    return { ok: false, error: `最多支持 ${MAX_PROFILES} 个本地档案槽` };
  }
  const id = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  const cleanLabel = String(label || '').trim().slice(0, 12) || `访客 ${idx.items.length}`;
  const entry = { id, label: cleanLabel, updatedAt: Date.now() };
  idx.items.push(entry);
  writeProfilesIndex(idx);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(profileStorageKey(id), JSON.stringify({ ...emptyState(), nickname: cleanLabel === '访客档案' ? '' : cleanLabel }));
    }
  } catch { /* ignore */ }
  return { ok: true, profile: entry, profiles: listProfiles() };
}

export function renameProfile(id, label) {
  const idx = readProfilesIndex();
  const target = idx.items.find((it) => it.id === id);
  if (!target) return { ok: false, error: '未找到档案槽' };
  target.label = String(label || '').trim().slice(0, 12) || (id === 'default' ? '主档案' : target.label);
  target.updatedAt = Date.now();
  writeProfilesIndex(idx);
  return { ok: true, profile: target, profiles: listProfiles() };
}

export function switchProfile(id) {
  const idx = readProfilesIndex();
  if (!idx.items.some((it) => it.id === id)) return { ok: false, error: '未找到目标档案槽' };
  if (pendingState) {
    const s = pendingState;
    cancelPendingSave();
    writeNow(s);
  } else {
    cancelPendingSave();
  }
  lastCore = '';
  idx.activeId = id;
  writeProfilesIndex(idx);
  return { ok: true, activeId: id, state: readSlotState(id), profiles: listProfiles() };
}

export function deleteProfile(id) {
  if (!id || id === 'default') return { ok: false, error: '默认主档案不可删除' };
  const idx = readProfilesIndex();
  if (idx.activeId === id) return { ok: false, error: '不能删除当前正在使用的档案，请先切换到其他档案' };
  idx.items = idx.items.filter((it) => it.id !== id);
  writeProfilesIndex(idx);
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(profileStorageKey(id));
  } catch { /* ignore */ }
  return { ok: true, profiles: listProfiles() };
}

/* ------------------------------------------------------------
   基础读写
   ------------------------------------------------------------ */

export function load() {
  return readSlotState(getActiveProfileId());
}

/* ------------------------------------------------------------
   存档写入
   每次作答都会调用 save()。全量 JSON.stringify + localStorage.setItem
   在 298 题全部答完后是长会话里主要的序列化开销与抖动源。
   这里做两件事：
     1. 串行化结果缓存 —— 内容没变就不重复 stringify
     2. 合并写入 —— 用 requestIdleCallback 把写盘推到空闲帧
   ------------------------------------------------------------ */

let saveTimer = 0;
let idleHandle = 0;
let pendingState = null;
let lastCore = '';

function cancelPendingSave() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  if (idleHandle) {
    if (typeof cancelIdleCallback === 'function') cancelIdleCallback(idleHandle);
    else clearTimeout(idleHandle);
    idleHandle = 0;
  }
  pendingState = null;
}

function serialize(state) {
  return JSON.stringify(state);
}

function writeNow(state) {
  const activeId = getActiveProfileId();
  const key = profileStorageKey(activeId);
  const taggedCore = `${activeId}:${serialize({ ...state, updatedAt: 0 })}`;
  if (taggedCore === lastCore) return;
  state.updatedAt = Date.now();
  try {
    localStorage.setItem(key, serialize(state));
    lastCore = taggedCore;
    const idx = readProfilesIndex();
    const hit = idx.items.find((it) => it.id === activeId);
    if (hit) {
      hit.updatedAt = state.updatedAt;
      writeProfilesIndex(idx);
    }
  } catch (err) {
    console.warn('[storage] 写入失败', err);
  }
}

export function save(state, { immediate = false } = {}) {
  if (typeof localStorage === 'undefined') return state;
  cancelPendingSave();

  if (immediate) {
    writeNow(state);
    return state;
  }

  pendingState = state;
  // 空闲时再写：滚动、输入、过渡动画期间不阻塞主线程
  saveTimer = setTimeout(() => {
    saveTimer = 0;
    const flush = () => {
      idleHandle = 0;
      if (!pendingState) return;
      const s = pendingState;
      pendingState = null;
      writeNow(s);
    };
    if (typeof requestIdleCallback === 'function') {
      idleHandle = requestIdleCallback(flush, { timeout: 400 });
    } else {
      idleHandle = setTimeout(flush, 60);
    }
  }, 160);

  return state;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => {
    if (!pendingState) return;
    const s = pendingState;
    cancelPendingSave();
    writeNow(s);
  });
}

export function reset({ keepMeta = false } = {}) {
  cancelPendingSave();
  lastCore = '';
  if (typeof localStorage === 'undefined') return emptyState();
  const activeId = getActiveProfileId();
  try {
    localStorage.removeItem(profileStorageKey(activeId));
    if (activeId === 'default' && !keepMeta) localStorage.removeItem(LS_META);
  } catch { /* ignore */ }
  return emptyState();
}

export function clearVolumeProgress(state, volId) {
  state.completedVolumes = state.completedVolumes.filter((v) => v !== volId);
  delete state.inProgress[volId];
  delete state.answersByVolume[volId];
  return state;
}

/* ------------------------------------------------------------
   主题 / 元信息
   ------------------------------------------------------------ */

export function loadTheme() {
  if (typeof localStorage === 'undefined') return 'light';
  const t = localStorage.getItem(LS_THEME);
  if (t === 'light' || t === 'dark') return t;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function saveTheme(theme) {
  if (typeof localStorage === 'undefined') return;
  try { localStorage.setItem(LS_THEME, theme); } catch { /* ignore */ }
}

export function loadMeta() {
  if (typeof localStorage === 'undefined') return { archives: [], experiments: [] };
  const parsed = safeParse(localStorage.getItem(LS_META), null);
  const base = parsed && typeof parsed === 'object' ? parsed : {};
  return {
    ...base,
    archives: Array.isArray(base.archives) ? base.archives : [],
    experiments: Array.isArray(base.experiments) ? base.experiments : [],
  };
}

export function saveMeta(meta) {
  if (typeof localStorage === 'undefined') return;
  try {
    const safe = {
      ...(meta && typeof meta === 'object' ? meta : {}),
      archives: Array.isArray(meta?.archives) ? meta.archives : [],
      experiments: Array.isArray(meta?.experiments) ? meta.experiments : [],
    };
    localStorage.setItem(LS_META, JSON.stringify(safe));
  } catch { /* ignore */ }
}

const MAX_TIMELINE_ARCHIVES = 24;
const MAX_EXPERIMENT_NOTE = 140;

function formatStampYm(ts) {
  const d = Number.isFinite(ts) && ts > 0 ? new Date(ts) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function compactFiniteScores(scores = {}, dimOrder = []) {
  const out = {};
  const keys = dimOrder.length ? dimOrder : Object.keys(scores || {});
  for (const d of keys) {
    const v = scores?.[d];
    if (Number.isFinite(v)) out[d] = Math.round(v * 10) / 10;
  }
  return out;
}

function capTimelineArchives(list, keepId = '') {
  const sorted = [...list].sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
  if (sorted.length <= MAX_TIMELINE_ARCHIVES) return sorted;
  const trimmed = sorted.slice(-MAX_TIMELINE_ARCHIVES);
  if (keepId && !trimmed.some((x) => x && x.id === keepId)) {
    const target = sorted.find((x) => x && x.id === keepId);
    if (target) trimmed[0] = target;
    trimmed.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
  }
  return trimmed;
}

/** 主动封存此刻档案快照至时间胶囊库（最多保留 24 条，独立存于 LS_META） */
export function saveTimelineSnapshot(state, dimOrder = [], { tag = '', note = '', archetype = '' } = {}) {
  const scores = compactFiniteScores(state?.computedScores || {}, dimOrder);
  if (!Object.keys(scores).length) return { ok: false, error: '当前没有可封存的维度分数' };
  const now = Date.now();
  const stamp = formatStampYm(now);
  const code = encodeSoulCode(state || {}, dimOrder);
  const entry = {
    id: `tl_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    tag: String(tag || '').trim().slice(0, 16) || `快照 ${stamp}`,
    note: String(note || '').trim().slice(0, 60),
    savedAt: now,
    stamp,
    code,
    archetype: String(archetype || '').trim().slice(0, 24),
    maskIndex: Number.isFinite(state?.maskIndex) ? Math.round(state.maskIndex * 10) / 10 : null,
    completedCount: (state?.completedVolumes || []).length,
    scores,
  };
  const meta = loadMeta();
  const archives = capTimelineArchives([...meta.archives, entry], entry.id);
  saveMeta({ ...meta, archives });
  return { ok: true, entry, archives };
}

/** 将外部粘贴的历史 HA4- / HA3- 码收进时间胶囊库 */
export function importCodeToTimeline(code, dimOrder = [], { tag = '', note = '', archetype = '' } = {}) {
  const cleanCode = String(code || '').replace(/\s+/g, '');
  const dec = decodeSoulCode(cleanCode, dimOrder);
  if (!dec.ok) return { ok: false, error: dec.error || '存档码无法解析' };
  const savedAt = Number.isFinite(dec.state.createdAt) ? dec.state.createdAt : Date.now();
  const stamp = dec.state.stamp || formatStampYm(savedAt);
  const scores = compactFiniteScores(dec.state.computedScores || {}, dimOrder);
  const meta = loadMeta();
  const existIdx = meta.archives.findIndex((x) => x && x.code === cleanCode);
  const entry = {
    id: existIdx >= 0 ? meta.archives[existIdx].id : `tl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    tag: String(tag || '').trim().slice(0, 16) || (existIdx >= 0 ? meta.archives[existIdx].tag : stamp),
    note: String(note || '').trim().slice(0, 60) || (existIdx >= 0 ? meta.archives[existIdx].note : ''),
    savedAt: existIdx >= 0 ? (meta.archives[existIdx].savedAt || savedAt) : savedAt,
    stamp,
    code: cleanCode,
    archetype: String(archetype || (existIdx >= 0 ? meta.archives[existIdx].archetype : '') || '').trim().slice(0, 24),
    maskIndex: Number.isFinite(dec.state.maskIndex) ? dec.state.maskIndex : null,
    completedCount: (dec.state.completedVolumes || []).length,
    scores,
  };
  const nextList = [...meta.archives];
  if (existIdx >= 0) nextList[existIdx] = entry;
  else nextList.push(entry);
  const archives = capTimelineArchives(nextList, entry.id);
  saveMeta({ ...meta, archives });
  return { ok: true, entry, archives, updated: existIdx >= 0 };
}

export function removeTimelineSnapshot(id) {
  const meta = loadMeta();
  const archives = meta.archives.filter((x) => x && x.id !== id);
  saveMeta({ ...meta, archives });
  return archives;
}

/* ------------------------------------------------------------
   30 天炼金微实验本（独立存于 LS_META.experiments，热路径零增长）
   ------------------------------------------------------------ */

const EXP_STATUSES = new Set(['active', 'kept', 'revised']);

export function loadExperiments() {
  return loadMeta().experiments;
}

export function upsertExperiment(item = {}) {
  const tip = String(item.tip || '').trim();
  const title = String(item.title || '').trim().slice(0, 40) || '炼金微实验';
  if (!tip) return { ok: false, error: '实验内容不能为空' };
  const meta = loadMeta();
  const now = Date.now();
  const list = [...meta.experiments];
  const byId = item.id ? list.findIndex((x) => x && x.id === item.id) : -1;
  const byTip = byId < 0 ? list.findIndex((x) => x && String(x.tip || '').trim() === tip) : -1;
  const idx = byId >= 0 ? byId : byTip;
  const status = EXP_STATUSES.has(item.status) ? item.status : (idx >= 0 ? list[idx].status : 'active');
  const entry = {
    id: idx >= 0 ? list[idx].id : `exp_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    source: String(item.source || (idx >= 0 ? list[idx].source : '报告')).trim().slice(0, 20),
    title,
    tip: tip.slice(0, 240),
    status,
    note: item.note !== undefined
      ? String(item.note || '').trim().slice(0, MAX_EXPERIMENT_NOTE)
      : (idx >= 0 ? String(list[idx].note || '') : ''),
    createdAt: idx >= 0 ? (list[idx].createdAt || now) : now,
    updatedAt: now,
  };
  if (idx >= 0) list[idx] = entry;
  else list.unshift(entry);
  const experiments = list.slice(0, 60);
  saveMeta({ ...meta, experiments });
  return { ok: true, entry, experiments, duplicate: byTip >= 0 && byId < 0 };
}

export function removeExperiment(id) {
  const meta = loadMeta();
  const experiments = meta.experiments.filter((x) => x && x.id !== id);
  saveMeta({ ...meta, experiments });
  return experiments;
}

/* ------------------------------------------------------------
   Base64url helpers（兼容无 padding）
   ------------------------------------------------------------ */

const B64U = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function bytesToB64url(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += B64U[b0 >> 2];
    out += B64U[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
    if (b1 === undefined) break;
    out += B64U[((b1 & 15) << 2) | ((b2 ?? 0) >> 6)];
    if (b2 === undefined) break;
    out += B64U[b2 & 63];
  }
  return out;
}

function b64urlToBytes(str) {
  const clean = str.replace(/[^A-Za-z0-9\-_]/g, '');
  const bytes = [];
  let buf = 0;
  let bits = 0;
  for (const ch of clean) {
    const idx = B64U.indexOf(ch);
    if (idx < 0) continue;
    buf = (buf << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buf >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

const enc = (str) => new TextEncoder().encode(str);
const dec = (bytes) => new TextDecoder().decode(bytes);

function checksum(bytes) {
  let h = 0x1f;
  for (let i = 0; i < bytes.length; i += 1) {
    h = (h * 31 + bytes[i]) & 0xff;
  }
  return h;
}

/* ------------------------------------------------------------
   HA4- 灵魂存档码（v4 · 十六卷 127 维）

   布局（字节）：
     0        : 版本号 4
     1,2      : 已完成卷位掩码（uint16 LE，bit0=vol1 … bit15=vol16）
     3        : 年月戳高字节 —— year - 2000
     4        : 年月戳低字节 —— month (1-12)
     5        : 面具厚度 M（0-100，255 = 未知）
     6,7,8    : Top3 价值索引（0-7，255 = 空）
     9..9+N-1 : N 个维度分数（0-100，255 = 未测，顺序 = dimensions.dims）
     其后      : 昵称 UTF-8（≤12 字符，中文占 3 字节）
     末尾      : 校验和 1 byte

   时间胶囊：3、4 字节存「年月」，跨年对照时能画「过去的我 vs. 现在的我」。

   HA3- 仍可解码（老用户/老分享码），按 60 维 + 1 字节卷掩码读取，
   因为注册表前 60 位就是本源八卷的维度，位序完全对齐。
   ------------------------------------------------------------ */

const VALUE_IDS = ['freedom', 'dignity', 'wealth', 'intimacy', 'security', 'breakthrough', 'fairness', 'ease'];

function stampBytes(state) {
  const t = Number.isFinite(state.createdAt) ? new Date(state.createdAt) : new Date();
  const y = Math.max(0, Math.min(255, t.getFullYear() - 2000));
  const m = Math.max(1, Math.min(12, t.getMonth() + 1));
  return [y, m];
}

export function encodeSoulCode(state, dimOrder = []) {
  let doneMask = 0;
  ALL_VOLUMES.forEach((v, i) => {
    if ((state.completedVolumes || []).includes(v)) doneMask |= 1 << i;
  });

  const body = [4, doneMask & 0xff, (doneMask >> 8) & 0xff];

  const [yy, mm] = stampBytes(state);
  body.push(yy, mm);

  body.push(Number.isFinite(state.maskIndex) ? Math.round(state.maskIndex) : 255);

  const top3 = (state.topValues || []).slice(0, 3).map((v) => {
    const idx = VALUE_IDS.indexOf(v);
    return idx >= 0 ? idx : 255;
  });
  while (top3.length < 3) top3.push(255);
  body.push(...top3);

  const scores = dimOrder.map((id) => {
    const s = state.computedScores?.[id];
    if (!Number.isFinite(s)) return 255;
    return Math.max(0, Math.min(100, Math.round(s)));
  });
  body.push(...scores);

  const nameBytes = enc((state.nickname || '').slice(0, 12));
  body.push(...nameBytes);

  const bytes = new Uint8Array(body.length + 1);
  bytes.set(body, 0);
  bytes[body.length] = checksum(Uint8Array.from(body));

  return CODE_PREFIX + bytesToB64url(bytes);
}

function decodeHA3(payload, dimOrder) {
  const bytes = b64urlToBytes(payload);
  if (bytes.length < 67) return { ok: false, error: '存档码长度异常，可能被截断' };
  if (checksum(bytes.subarray(0, bytes.length - 1)) !== bytes[bytes.length - 1]) {
    return { ok: false, error: '校验失败，请检查是否完整复制' };
  }
  if (bytes[0] !== 3) return { ok: false, error: `不支持的存档版本 v${bytes[0]}` };

  const doneMask = bytes[1];
  const completedVolumes = ALL_VOLUMES.filter((_, i) => i < 8 && (doneMask & (1 << i)));

  const computedScores = {};
  for (let i = 0; i < 60; i += 1) {
    const b = bytes[6 + i];
    if (b !== 255 && dimOrder[i]) computedScores[dimOrder[i]] = b;
  }

  /* HA3- 老码同样可能只带分数、不带卷位（极速版的祖先形态） */
  const isExpressOnly = completedVolumes.length === 0
    && Object.values(computedScores).filter(Number.isFinite).length >= 10;

  return {
    ok: true,
    legacy: true,
    isExpressOnly,
    state: {
      version: SCHEMA_VERSION,
      nickname: dec(bytes.subarray(66, bytes.length - 1)).replace(/\u0000/g, '').trim(),
      updatedAt: Date.now(),
      createdAt: Date.now(),
      completedVolumes,
      inProgress: {},
      answersByVolume: {},
      computedScores,
      zScores: {},
      maskIndex: bytes[2] === 255 ? null : bytes[2],
      maskDetail: null,
      pressureStyle: null,
      topValues: [bytes[3], bytes[4], bytes[5]]
        .filter((i) => i !== 255 && i < VALUE_IDS.length)
        .map((i) => VALUE_IDS[i]),
      initialSnapshot: {},
      johariReplies: [],
      flags: {},
      telemetry: {},
      imported: true,
    },
  };
}

export function decodeSoulCode(code, dimOrder = []) {
  const raw = String(code || '').trim().replace(/\s+/g, '');
  const upper = raw.toUpperCase();

  if (upper.startsWith(LEGACY_PREFIX)) return decodeHA3(raw.slice(4), dimOrder);
  if (!upper.startsWith(CODE_PREFIX)) {
    return { ok: false, error: `存档码需以 ${CODE_PREFIX} 开头` };
  }

  const bytes = b64urlToBytes(raw.slice(4));
  const headerLen = 9;
  if (bytes.length < headerLen + 1) return { ok: false, error: '存档码长度异常，可能被截断' };

  if (checksum(bytes.subarray(0, bytes.length - 1)) !== bytes[bytes.length - 1]) {
    return { ok: false, error: '校验失败，请检查是否完整复制' };
  }
  if (bytes[0] !== 4) return { ok: false, error: `不支持的存档版本 v${bytes[0]}` };

  const dimCount = Math.max(0, Math.min(dimOrder.length, bytes.length - headerLen - 1));

  const doneMask = bytes[1] | (bytes[2] << 8);

  const year = 2000 + bytes[3];
  const month = Math.max(1, Math.min(12, bytes[4] || 1));
  const createdAt = new Date(year, month - 1, 15).getTime();

  const computedScores = {};
  for (let i = 0; i < dimCount; i += 1) {
    const b = bytes[headerLen + i];
    if (b !== 255 && dimOrder[i]) computedScores[dimOrder[i]] = b;
  }

  const tail = bytes.subarray(headerLen + dimCount, bytes.length - 1);
  const completedVolumes = ALL_VOLUMES.filter((_, i) => doneMask & (1 << i));

  /* 「只做了 28 题极速版」的合法档：一卷都没标记完成，但有≥10 个维度分。
     极速版有意不写 completedVolumes（28 题≠完成一整卷），旧版合盘却拿
     «有没有共同卷» 当门禁，于是极速用户永远被拦在外面。
     这里不拒绝任何空卷存档码（字节布局与空态往返完全不变），
     只额外打一个标记，让下游 UI 自己决定文案与放行。 */
  const finiteCount = Object.values(computedScores).filter(Number.isFinite).length;
  const isExpressOnly = completedVolumes.length === 0 && finiteCount >= 10;

  return {
    ok: true,
    legacy: false,
    isExpressOnly,
    state: {
      version: SCHEMA_VERSION,
      nickname: dec(tail).replace(/\u0000/g, '').trim(),
      updatedAt: createdAt,
      createdAt,
      stamp: `${year}-${String(month).padStart(2, '0')}`,
      completedVolumes,
      inProgress: {},
      answersByVolume: {},
      computedScores,
      zScores: {},
      maskIndex: bytes[5] === 255 ? null : bytes[5],
      maskDetail: null,
      pressureStyle: null,
      topValues: [bytes[6], bytes[7], bytes[8]]
        .filter((i) => i !== 255 && i < VALUE_IDS.length)
        .map((i) => VALUE_IDS[i]),
      initialSnapshot: {},
      johariReplies: [],
      flags: {},
      telemetry: {},
      imported: true,
    },
  };
}

/* ------------------------------------------------------------
   全量 JSON 备份
   ------------------------------------------------------------ */

export function exportJSON(state) {
  return JSON.stringify(
    {
      app: 'human-atlas',
      schema: SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      state,
    },
    null,
    2,
  );
}

/** 剥离可能意外混入的敏感键（如 BYOK API Key / 私人便签） */
function stripSensitiveKeys(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(stripSensitiveKeys);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (/^(byok|apiKey|api_key|authorization|notes)$/i.test(k)) continue;
    out[k] = (v && typeof v === 'object') ? stripSensitiveKeys(v) : v;
  }
  return out;
}

/**
 * 全量档案馆备份包（schema 4.1）：打包 state + meta（时光库与炼金实验本）+ peers（关系簿）。
 * 严禁包含任何 BYOK API Key 或私人 notes。
 */
export function exportFullBundle(state) {
  const safeState = stripSensitiveKeys(state || emptyState());
  const safeMeta = stripSensitiveKeys(loadMeta());
  const safePeers = stripSensitiveKeys(loadSavedPeers());
  return JSON.stringify(
    {
      app: 'human-atlas',
      schema: BUNDLE_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      state: safeState,
      meta: safeMeta,
      peers: safePeers,
    },
    null,
    2,
  );
}

/**
 * 解析并选择性合并全量备份包（100% 向后兼容 schema 4.0 纯 state JSON）。
 */
export function importFullBundle(text, currentState = null, { includeState = true, includePeers = true, includeMeta = true } = {}) {
  const parsed = safeParse(text, null);
  if (!parsed || typeof parsed !== 'object') return { ok: false, error: 'JSON 解析失败' };
  const incomingState = parsed.state ?? parsed;
  if (!incomingState || typeof incomingState !== 'object' || !incomingState.version) {
    return { ok: false, error: '不是有效的图谱备份文件' };
  }

  const schema = String(parsed.schema || incomingState.version || SCHEMA_VERSION);
  const cleanIncoming = sanitizeLoadedState(stripSensitiveKeys(incomingState));
  const nextState = includeState
    ? mergeImportedState(currentState || emptyState(), cleanIncoming)
    : (currentState || emptyState());

  const hasPeers = Array.isArray(parsed.peers) && parsed.peers.length > 0;
  let mergedPeers = 0;
  if (includePeers && hasPeers) {
    const existing = loadSavedPeers();
    const byCode = new Map(existing.map((p) => [p.code, p]));
    for (const p of parsed.peers) {
      if (!p || typeof p.code !== 'string' || !/^HA[34]-/i.test(p.code.trim())) continue;
      const cc = p.code.replace(/\s+/g, '');
      if (!byCode.has(cc)) {
        byCode.set(cc, {
          id: String(p.id || `peer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`),
          name: String(p.name || '未署名').trim().slice(0, 12),
          relation: String(p.relation || '朋友').trim().slice(0, 8),
          code: cc,
          updatedAt: Number(p.updatedAt) || Date.now(),
        });
        mergedPeers += 1;
      }
    }
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LS_PEERS, JSON.stringify(Array.from(byCode.values()).slice(0, 24)));
      }
    } catch { /* ignore */ }
  }

  const incomingArchives = Array.isArray(parsed.meta?.archives) ? parsed.meta.archives : [];
  const incomingExps = Array.isArray(parsed.meta?.experiments) ? parsed.meta.experiments : [];
  const hasMeta = incomingArchives.length > 0 || incomingExps.length > 0;
  let mergedArchives = 0;
  let mergedExperiments = 0;
  if (includeMeta && hasMeta) {
    const curMeta = loadMeta();
    const archMap = new Map(curMeta.archives.map((a) => [a.code || a.id, a]));
    for (const a of incomingArchives) {
      if (!a || typeof a !== 'object' || !(a.code || a.id)) continue;
      const k = a.code || a.id;
      if (!archMap.has(k)) { archMap.set(k, stripSensitiveKeys(a)); mergedArchives += 1; }
    }
    const expMap = new Map(curMeta.experiments.map((e) => [String(e.tip || e.id || '').trim(), e]));
    for (const e of incomingExps) {
      if (!e || typeof e !== 'object' || !e.tip) continue;
      const k = String(e.tip).trim();
      if (!expMap.has(k)) { expMap.set(k, stripSensitiveKeys(e)); mergedExperiments += 1; }
    }
    saveMeta({
      ...curMeta,
      archives: Array.from(archMap.values())
        .sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0))
        .slice(-MAX_TIMELINE_ARCHIVES),
      experiments: Array.from(expMap.values()).slice(0, 60),
    });
  }

  return {
    ok: true,
    schema,
    state: nextState,
    hasPeers,
    hasMeta,
    mergedPeers,
    mergedArchives,
    mergedExperiments,
  };
}

export function importJSON(text) {
  const parsed = safeParse(text, null);
  if (!parsed) return { ok: false, error: 'JSON 解析失败' };
  const state = parsed.state ?? parsed;
  if (!state || typeof state !== 'object' || !state.version) {
    return { ok: false, error: '不是有效的图谱备份文件' };
  }
  const merged = { ...emptyState(), ...state, version: SCHEMA_VERSION };
  if (!Array.isArray(merged.completedVolumes)) merged.completedVolumes = [];
  if (!merged.answersByVolume || typeof merged.answersByVolume !== 'object') merged.answersByVolume = {};
  if (!merged.inProgress || typeof merged.inProgress !== 'object') merged.inProgress = {};
  return { ok: true, state: merged };
}

/** 将导入的 JSON 备份按题级精度合并到当前状态，保留本机优先及遥测/初印象快照 */
export function mergeImportedState(currentState, importedState) {
  const base = currentState || emptyState();
  const incoming = importedState || {};
  const merged = { ...base };

  merged.completedVolumes = Array.from(new Set([
    ...(base.completedVolumes || []),
    ...(incoming.completedVolumes || []),
  ]));

  const nextAnswers = {};
  for (const vid of new Set([
    ...Object.keys(incoming.answersByVolume || {}),
    ...Object.keys(base.answersByVolume || {}),
  ])) {
    const incMap = incoming.answersByVolume?.[vid] || {};
    const curMap = base.answersByVolume?.[vid] || {};
    const combined = { ...incMap };
    for (const [qid, rec] of Object.entries(curMap)) {
      // 本机非草稿优先；若本机只是草稿而导入的是完整作答，保留导入的完整作答
      if (!rec?.draft || !combined[qid] || combined[qid].draft) {
        combined[qid] = rec;
      }
    }
    nextAnswers[vid] = combined;
  }
  merged.answersByVolume = nextAnswers;

  merged.inProgress = { ...(incoming.inProgress || {}), ...(base.inProgress || {}) };
  merged.telemetry = { ...(incoming.telemetry || {}), ...(base.telemetry || {}) };
  merged.initialSnapshot = { ...(incoming.initialSnapshot || {}), ...(base.initialSnapshot || {}) };
  const replyMap = new Map();
  for (const r of [...(incoming.johariReplies || []), ...(base.johariReplies || [])]) {
    if (r && r.code) replyMap.set(r.code, r);
  }
  merged.johariReplies = Array.from(replyMap.values());
  merged.computedScores = { ...(incoming.computedScores || {}), ...(base.computedScores || {}) };
  merged.zScores = { ...(incoming.zScores || {}), ...(base.zScores || {}) };
  const nextNotes = { ...(incoming.notes && typeof incoming.notes === 'object' ? incoming.notes : {}) };
  for (const [k, v] of Object.entries(base.notes && typeof base.notes === 'object' ? base.notes : {})) {
    if (typeof v === 'string' && v.trim()) nextNotes[k] = v;
  }
  merged.notes = nextNotes;
  merged.nickname = base.nickname || incoming.nickname || '';
  merged.maskIndex = Number.isFinite(base.maskIndex)
    ? base.maskIndex
    : (Number.isFinite(incoming.maskIndex) ? incoming.maskIndex : null);
  if (!base.topValues?.length && incoming.topValues?.length) merged.topValues = incoming.topValues;
  return merged;
}

/* ------------------------------------------------------------
   统计辅助
   ------------------------------------------------------------ */

export function completion(state) {
  return (state.completedVolumes?.length || 0) / ALL_VOLUMES.length;
}

export function answeredCount(state, volumeId) {
  const ans = state.answersByVolume?.[volumeId];
  if (!ans || typeof ans !== 'object') return 0;
  return Object.values(ans).filter((rec) => rec && !rec.draft && rec.value !== undefined && rec.value !== null).length;
}

export function hasProgress(state, volumeId) {
  const prog = state.inProgress?.[volumeId];
  if (prog && Number.isFinite(prog.currentIdx)) return true;
  return answeredCount(state, volumeId) > 0;
}

/* ------------------------------------------------------------
   初印象快照
   每卷首次完成时封存一份只读副本，重测后可以对照「本能态 / 修正态」。
   ------------------------------------------------------------ */

export function hasInitialSnapshot(state, volumeId) {
  return Boolean(state.initialSnapshot?.[volumeId]?.scores);
}

export function sealInitialSnapshot(state, volumeId, dimIds) {
  if (hasInitialSnapshot(state, volumeId)) return state.initialSnapshot[volumeId];
  const scores = {};
  for (const d of dimIds || []) {
    const v = state.computedScores?.[d];
    if (Number.isFinite(v)) scores[d] = v;
  }
  if (!Object.keys(scores).length) return null;
  state.initialSnapshot ||= {};
  state.initialSnapshot[volumeId] = {
    sealedAt: Date.now(),
    scores,
    maskIndex: Number.isFinite(state.maskIndex) ? state.maskIndex : null,
    topValues: [...(state.topValues || [])],
  };
  return state.initialSnapshot[volumeId];
}

export function initialSnapshotOf(state, volumeId) {
  return state.initialSnapshot?.[volumeId] || null;
}

/* ------------------------------------------------------------
   Schema 迁移（v5.2.3）
   ------------------------------------------------------------ */

/**
 * 旧版 load() 只做「形状纠偏」，然后无条件 `state.version = SCHEMA_VERSION`。
 * 这意味着：如果某个字段的语义变了（比如 maskIndex 从 0–100 改成 0–1），
 * 老存档会被静默读成错误值，而且版本号已经被改写成新版，再也认不出它是老档。
 *
 * 这里补一张迁移表：按 state.version 逐级跑，每步只做「语义」转换，
 * 形状纠偏交给后面的 sanitize。
 *
 * 目前 3.0 → 4.0 只是加字段（vol9–16、topValues、initialSnapshot），
 * 形状纠偏已经能覆盖，所以迁移函数是空操作 —— 但表先建好，
 * 下次真动结构时不必再想「迁移逻辑该放哪」。
 */
const MIGRATIONS = {
  /* '3.0': (state) => { ... 语义转换 ... return state; } */
};

function migrate(state) {
  const from = String(state?.version || '3.0');
  const to = SCHEMA_VERSION;
  if (from === to) return state;

  const chain = Object.keys(MIGRATIONS).sort();
  let cur = { ...state };
  for (const ver of chain) {
    /* 只跑「比当前版本新」的迁移步骤 */
    if (ver <= from) continue;
    try {
      cur = MIGRATIONS[ver](cur) || cur;
    } catch {
      /* 迁移失败时宁可丢掉这一档的语义转换，也不让整个存档打不开 */
    }
  }
  cur.version = to;
  return cur;
}

/** 清空某卷作答（保留初印象快照），用于「封存初印象并重测」
 *
 * v5.2.2：recompute() 改为「已有分数为底盘」的双源融合后，
 * 光删作答已经不能把该卷旧分洗掉（live 为空，底盘里仍然有它）。
 * 这里同步删除该卷维度的 computedScores / zScores，保证重测语义不变。
 * 字节布局与存档码编解码不受影响。
 */
export function retakeVolume(state, volumeId, dimIds = null) {
  state.completedVolumes = (state.completedVolumes || []).filter((v) => v !== volumeId);
  if (state.inProgress) delete state.inProgress[volumeId];
  if (state.answersByVolume) delete state.answersByVolume[volumeId];
  if (Array.isArray(dimIds)) {
    for (const d of dimIds) {
      if (state.computedScores) delete state.computedScores[d];
      if (state.zScores) delete state.zScores[d];
    }
  }
  if (volumeId === 'vol4') state.topValues = [];
  if (volumeId === 'vol8') {
    state.pressureStyle = null;
    state.maskDetail = null;
  }
  return state;
}

export function snapshotForArchive(state) {
  return {
    nickname: state.nickname,
    savedAt: Date.now(),
    completedVolumes: [...(state.completedVolumes || [])],
    answersByVolume: JSON.parse(JSON.stringify(state.answersByVolume || {})),
    computedScores: { ...(state.computedScores || {}) },
    maskIndex: state.maskIndex,
    topValues: [...(state.topValues || [])],
    flags: { ...(state.flags || {}) },
    telemetry: JSON.parse(JSON.stringify(state.telemetry || {})),
  };
}

/* ------------------------------------------------------------
   本地关系簿（常用对比对象，独立于主作答进度，重置作答不清空）
   ------------------------------------------------------------ */

export function loadSavedPeers() {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LS_PEERS);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list)
      ? list.filter((p) => p && typeof p.code === 'string' && /^HA[34]-/i.test(p.code.trim()))
      : [];
  } catch {
    return [];
  }
}

export function savePeer({ name = '', relation = '朋友', code = '' } = {}) {
  const cleanCode = String(code || '').replace(/\s+/g, '');
  if (!/^HA[34]-/i.test(cleanCode)) return { ok: false, error: '无效的存档码' };
  const list = loadSavedPeers();
  const cleanName = String(name || '').trim().slice(0, 12) || '未署名';
  const cleanRel = String(relation || '朋友').trim().slice(0, 8) || '朋友';
  const existIdx = list.findIndex((p) => p.code === cleanCode);
  const entry = {
    id: existIdx >= 0 ? list[existIdx].id : `peer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    relation: cleanRel,
    code: cleanCode,
    updatedAt: Date.now(),
  };
  if (existIdx >= 0) list[existIdx] = entry;
  else list.unshift(entry);
  const next = list.slice(0, 24);
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LS_PEERS, JSON.stringify(next));
  } catch { /* 隐私模式忽略 */ }
  return { ok: true, entry, peers: next, updated: existIdx >= 0 };
}

export function removeSavedPeer(id) {
  const next = loadSavedPeers().filter((p) => p.id !== id);
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LS_PEERS, JSON.stringify(next));
  } catch { /* ignore */ }
  return next;
}

/* ------------------------------------------------------------
   待承接的合盘邀约（新访客经 #/compare?with= 去做 28 题后自动回跳）
   ------------------------------------------------------------ */

export function savePendingCompareInvite(code, name = '') {
  const clean = String(code || '').replace(/\s+/g, '');
  if (!/^HA[34]-/i.test(clean)) return;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(SS_PENDING_INVITE, JSON.stringify({
        code: clean,
        name: String(name || '').trim().slice(0, 12),
        at: Date.now(),
      }));
    }
  } catch { /* ignore */ }
}

export function loadPendingCompareInvite() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(SS_PENDING_INVITE);
    const obj = raw ? JSON.parse(raw) : null;
    if (!obj || typeof obj.code !== 'string' || !/^HA[34]-/i.test(obj.code)) return null;
    return obj;
  } catch {
    return null;
  }
}

export function clearPendingCompareInvite() {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SS_PENDING_INVITE);
  } catch { /* ignore */ }
}

/** 群像矩阵点击穿透 → 双人对比室临时交接 A/B 存档码（仅 sessionStorage，不污染 URL） */
export function savePendingComparePair(codeA, codeB, nameA = '', nameB = '') {
  const cA = String(codeA || '').replace(/\s+/g, '');
  const cB = String(codeB || '').replace(/\s+/g, '');
  if (!/^HA[34]-/i.test(cA) || !/^HA[34]-/i.test(cB)) return false;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(SS_PENDING_PAIR, JSON.stringify({
        codeA: cA,
        codeB: cB,
        nameA: String(nameA || '').trim().slice(0, 12),
        nameB: String(nameB || '').trim().slice(0, 12),
        at: Date.now(),
      }));
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

export function consumePendingComparePair() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(SS_PENDING_PAIR);
    sessionStorage.removeItem(SS_PENDING_PAIR);
    const obj = raw ? JSON.parse(raw) : null;
    if (!obj || !/^HA[34]-/i.test(obj.codeA || '') || !/^HA[34]-/i.test(obj.codeB || '')) return null;
    return obj;
  } catch {
    return null;
  }
}

/** 情境导诊台：记录当前用户选中的通关路线 id（纯本地偏好） */
export function loadActiveScenario() {
  try {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem(LS_SCENARIO) || '';
  } catch {
    return '';
  }
}

export function saveActiveScenario(id) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (id) localStorage.setItem(LS_SCENARIO, String(id));
    else localStorage.removeItem(LS_SCENARIO);
  } catch { /* ignore */ }
}
