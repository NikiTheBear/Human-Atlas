/* ============================================================
   dossierCore.js — 前端可共享的确定性底稿 / 行为遥测取证 / BYOK 直连引擎
   · 供 Exporter / ReportView 与本地工具链共用
   · 严格零外部依赖，默认纯本地运行；BYOK 仅在用户主动点击时直连自填端点
   ============================================================ */

import { round, clamp } from './utils.js';
import {
  readingBaseline, questionChars, isBlindPick,
} from './telemetry.js';

const BYOK_META_KEY = 'human-atlas::byok::meta';
const BYOK_SECRET_KEY = 'human-atlas::byok::key';
const BYOK_HISTORY_KEY = 'human-atlas::byok::history::v1';
const BYOK_HISTORY_LIMIT = 3;

export const TIER_LABEL = (s) => (
  s >= 80 ? '极显锋芒' : s >= 60 ? '清晰倾向' : s >= 40 ? '弹性灰度' : '反向深潜'
);

/**
 * 刻度防误读规范（从 local-studio 下放至开源主站，纯前端零依赖）。
 * 强制注入个人 / 双人 / 群像 AI 精读密文，避免模型拿百分制直觉误读。
 */
export const SCALE_BRIEF = [
  '1. **绝对分 50 是中性，不是低分。** 计分引擎对每个维度做贝叶斯证据收缩（先验权重 1.2），题目覆盖少的维度会被拉回 50，因此 28 题/10 题快诊档天然偏温和。判断核心驱动优先看 **Z 分**（个人内部相对尖峰，σ 下限 6.0）：Z ≥ +1.2 为显著凸起，Z ≤ −1.2 为显著凹陷。',
  '2. **双人总契合度 = 0.58 × 价值观共振 + 0.42 × 性格互补。** 把同一个人的两份拷贝放进合盘，最高也只能拿到 **81.1 分**（完全同频但零互补张力）。因此 **A 级（≥75）已是现实黄金高配**，S 级（≥84）属罕见统计事件，切勿拿百分制直觉把 60 分误判成“很差”。',
  '3. **七大关系生态位经过 5,000 对随机人群校准**，人群均值落在 **43.1–54.8 分**（SD 7.2–12.1）。单项 **≥58 即明显优于人群均值**，**≥65 属人群顶尖**；45–55 是“中性可见”，不是不及格。',
  '4. **尊重证据置信度**：覆盖维度不足（生态位覆盖 <5 维属初探，5–9 维属中，≥10 维属高）的结论必须标注为“待现实校验的信号”，不要伪装成定论。',
].join('\n');

export const SCALE_GUARD = [
  '## 刻度防误读（分析时必须遵守）',
  SCALE_BRIEF,
  '- 区分**绝对高**（≥60）与**相对高**（Z ≥ +1.2），不可混用。',
  '- 禁止复述裸分清单凑字数，禁止星座宿命腔与廉价鸡汤，禁止使用 DSM 临床精神病学贴标签。',
  '- 每条核心判断绑定具体维度组合与可拍出来的生活微场景，行动建议需具体可验证。',
].join('\n');

/**
 * 咨询师写作纪律精简版（从 local-studio/prompts.mjs 提炼下放至开源主站，纯前端零依赖）。
 */
export const WRITING_LORE_COMPACT = [
  '## 写作纪律（不可协商）',
  '- 禁止：复述分数清单凑字数（每次最多带 2 个数字且紧跟人话解释）；星座玄学腔与宿命判词；廉价鸡汤；DSM 临床诊断贴标签；无证据瞎猜。',
  '- 必须：每条洞察绑定「维度组合 × 可拍出来的生活微场景」；点出自我叙述里可能回避的防御与它在保护什么；给出一周/30天内可验证的微行动（含成功/失败判据）和可直接说出口的句式；证据不足（覆盖 < 60 或生态位 < 10 维）显式标注「假设」。',
  '- 体例：简体中文第二人称，区分「引擎数据」与「推断」，多写连贯分析段落而非纯要点堆砌。',
].join('\n');

export const BYOK_FOCUS_TEMPLATES = [
  {
    id: 'demystify',
    label: '综合去魅深谈',
    prompt: '请帮我做一次彻底去魅的综合深谈：优先穿透我最可能回避的防御机制、两股互相拉扯的高分能量，以及我犹豫/改选最多那几题背后的未竟意图。',
  },
  {
    id: 'relationship',
    label: '亲密关系卡点',
    prompt: '请聚焦我的亲密关系与依恋/冲突模式：当我感到不被理解或关系即将深入时，我会如何防御或撤退？给出 2 句不带指责、可直接说出口的沟通句式。',
  },
  {
    id: 'career',
    label: '职业与精力定位',
    prompt: '请聚焦我的事业动机、认知风格与金钱观：什么工作环境会迅速把我耗干，什么结构能让我进入心流？给我 2 条 30 天内可验证的精力分配实验。',
  },
  {
    id: 'stress',
    label: '高压失控复盘',
    prompt: '请聚焦我在高压耗竭时的退行路径：哪些早期触发点会让我从高光滑向失控？请给我一套可立即执行的「红灯刹车协议」和恢复节奏。',
  },
];

function sanitizePromptText(text) {
  return String(text ?? '')
    .replace(/\bundefined\b/g, '—')
    .replace(/\bNaN\b/g, '—')
    .replace(/\bInfinity\b/g, '—');
}

/** 把不同题型的原始作答格式化为可读中文 */
export function formatChosenOption(q, value) {
  if (!q || value === undefined || value === null) return '—';
  if (q.type === 'stealth_scale') {
    return `在 7 点量表上选了第 ${value} 档（左端：${q.scale?.left || ''} ／ 右端：${q.scale?.right || ''}）`;
  }
  if (q.type === 'budget_100') {
    const map = typeof value === 'object' ? value : {};
    return (q.items || []).map((it) => `${it.label} ${map[it.key] ?? 0} 点`).join('、');
  }
  if (q.type === 'pyramid_top3') {
    const arr = Array.isArray(value) ? value : [];
    return arr
      .map((k, i) => `第${i + 1}顺位「${(q.values || []).find((v) => v.key === k)?.label || k}」`)
      .join(' → ');
  }
  const opt = (q.options || []).find((x) => x.key === value);
  return opt ? `${value}. ${opt.text}` : String(value);
}

/**
 * 从作答记录 + 静默遥测中提取可展示/可喂给大模型的「反自陈行为证据」。
 * 会自动忽略 draft 草稿与切屏/发呆脏样本。
 */
export function extractBehavioralEvidence(state = {}, volumes = {}, { limit = 3 } = {}) {
  const answersByVolume = state.answersByVolume || {};
  const telemetry = state.telemetry || {};
  const answeredQs = [];
  const rows = [];

  for (const [vid, vol] of Object.entries(volumes || {})) {
    const ansMap = answersByVolume[vid] || {};
    for (const q of vol.questions || []) {
      const rec = ansMap[q.id];
      if (!rec || rec.draft || rec.value === undefined || rec.value === null) continue;
      answeredQs.push(q);
      const tel = telemetry[q.id] || rec;
      const ms = Number(tel.ms ?? rec.ms) || 0;
      const changes = Number(tel.changes ?? rec.changes) || 0;
      const dirty = Boolean(tel.dirty);
      rows.push({
        q,
        qid: q.id,
        volId: vid,
        volIndex: vol.index ?? 0,
        volTitle: vol.title || vid,
        prompt: q.prompt || '',
        context: q.context || '',
        isSensitive: Boolean(q.is_sensitive),
        type: q.type,
        value: rec.value,
        choice: formatChosenOption(q, rec.value),
        ms,
        changes,
        dirty,
        blind: isBlindPick(q, { ms }),
      });
    }
  }

  const baselineMsPerChar = round(readingBaseline({ telemetry }, answeredQs), 0);
  const validRows = rows.filter((r) => !r.dirty && r.ms > 0).map((r) => {
    const chars = questionChars(r.q);
    const expectedMs = Math.max(400, baselineMsPerChar * chars);
    const ratio = round(r.ms / expectedMs, 2);
    // 矛盾显著度得分：敏感题 / 改选次数 / 相对自身基线的停留倍数
    const conflictScore = (r.isSensitive ? 1.15 : 1)
      * (Math.max(0, ratio - 1) + r.changes * 0.9);
    return {
      ...r,
      chars,
      expectedMs: Math.round(expectedMs),
      ratio,
      conflictScore: round(conflictScore, 2),
    };
  });

  const slowest = [...validRows].sort((a, b) => b.ms - a.ms).slice(0, limit);
  const mostChanged = [...validRows]
    .filter((r) => r.changes > 0)
    .sort((a, b) => b.changes - a.changes || b.ms - a.ms)
    .slice(0, limit);

  // 高张力行为证据榜：优先异常慢选或反复改选，不限制是否含敏感标记
  const spotlight = [...validRows]
    .filter((r) => r.ratio >= 1.7 || r.changes >= 1)
    .sort((a, b) => b.conflictScore - a.conflictScore)
    .slice(0, limit);

  const avgMs = validRows.length
    ? Math.round(validRows.reduce((s, r) => s + r.ms, 0) / validRows.length)
    : 0;
  const blindCount = rows.filter((r) => r.blind).length;
  const changedCount = rows.filter((r) => r.changes > 0).length;
  const dirtyCount = rows.filter((r) => r.dirty).length;

  return {
    hasTelemetry: validRows.length > 0,
    totalAnswered: rows.length,
    measuredCount: validRows.length,
    baselineMsPerChar,
    avgMs,
    blindCount,
    changedCount,
    dirtyCount,
    slowest,
    mostChanged,
    spotlight: spotlight.length ? spotlight : slowest,
  };
}

/**
 * 提取全部非脏作答样本的字数 × 耗时散点数据，供「面具解剖室」散点图渲染。
 */
export function extractTelemetryScatter(state = {}, volumes = {}) {
  const answersByVolume = state.answersByVolume || {};
  const telemetry = state.telemetry || {};
  const answeredQs = [];
  const raw = [];

  for (const [vid, vol] of Object.entries(volumes || {})) {
    const ansMap = answersByVolume[vid] || {};
    for (const q of vol.questions || []) {
      const rec = ansMap[q.id];
      if (!rec || rec.draft || rec.value === undefined || rec.value === null) continue;
      answeredQs.push(q);
      const tel = telemetry[q.id] || rec;
      const ms = Number(tel.ms ?? rec.ms) || 0;
      const changes = Number(tel.changes ?? rec.changes) || 0;
      if (tel.dirty || ms <= 0) continue;
      raw.push({
        q,
        qid: q.id,
        volId: vid,
        volTitle: vol.title || vid,
        prompt: q.prompt || '',
        choice: formatChosenOption(q, rec.value),
        ms,
        changes,
        isSensitive: Boolean(q.is_sensitive),
        blind: isBlindPick(q, { ms }),
      });
    }
  }

  const baselineMsPerChar = round(readingBaseline({ telemetry }, answeredQs), 0);
  const points = raw.map((r) => {
    const chars = questionChars(r.q);
    const expectedMs = Math.max(400, baselineMsPerChar * chars);
    const ratio = round(r.ms / expectedMs, 2);
    return {
      qid: r.qid,
      volId: r.volId,
      volTitle: r.volTitle,
      prompt: r.prompt,
      choice: r.choice,
      chars,
      ms: r.ms,
      expectedMs: Math.round(expectedMs),
      ratio,
      changes: r.changes,
      isSensitive: r.isSensitive,
      blind: r.blind,
    };
  });

  return {
    baselineMsPerChar,
    totalValid: points.length,
    points,
  };
}

/**
 * 提取「明线题 × 暗线/高压镜像题」成对作答实录，用于面具解剖室的明暗对撞展示。
 */
export function extractMirrorPairs(state = {}, volumes = {}, mirrorPairs = [], dimMap = {}, { limit = 5 } = {}) {
  const answersByVolume = state.answersByVolume || {};
  const explicitByKey = new Map();
  const stealthByKey = new Map();

  for (const [vid, vol] of Object.entries(volumes || {})) {
    const ansMap = answersByVolume[vid] || {};
    for (const q of vol.questions || []) {
      const key = q.mirror_key || '';
      if (!key) continue;
      const rec = ansMap[q.id];
      if (!rec || rec.draft || rec.value === undefined || rec.value === null) continue;
      const item = {
        qid: q.id,
        volId: vid,
        volTitle: vol.title || vid,
        context: q.context || '',
        prompt: q.prompt || '',
        choice: formatChosenOption(q, rec.value),
      };
      if (q.layer === 'stealth') {
        if (!stealthByKey.has(key)) stealthByKey.set(key, item);
      } else if (vid !== 'vol8') {
        if (!explicitByKey.has(key)) explicitByKey.set(key, item);
      }
    }
  }

  const diffMap = new Map();
  for (const mp of mirrorPairs || []) {
    if (mp?.mirrorKey) diffMap.set(mp.mirrorKey, mp);
  }

  const out = [];
  for (const [key, stealth] of stealthByKey.entries()) {
    const explicit = explicitByKey.get(key);
    if (!explicit) continue;
    const stat = diffMap.get(key);
    const dims = stat?.dims || [];
    const label = dims.length
      ? dims.map((d) => dimMap?.[d]?.name || d).slice(0, 2).join(' × ')
      : (dimMap?.[key]?.name || key);
    out.push({
      mirrorKey: key,
      label,
      diff: Number.isFinite(stat?.diff) ? round(stat.diff, 1) : null,
      explicit,
      stealth,
    });
  }

  out.sort((a, b) => (b.diff ?? -1) - (a.diff ?? -1));
  return out.slice(0, limit);
}

/**
 * 拼装面向大模型的确定性个人分析密文（含全维分、Z 尖峰、面具三分量、行为犹豫原文）。
 */
export function buildStructuredPrompt(report, opt = {}) {
  const {
    nickname = '',
    telemetry = {},
    answersByVolume = {},
    volumes = {},
    mask = null,
    topValues = [],
    focusQuestion = '',
    style = 'deep',
  } = opt;

  const scores = report.scores || {};
  const zs = report.zScores || {};
  const nameOf = Object.fromEntries((report.dimRows || []).map((d) => [d.id, d.name]));
  const evidence = extractBehavioralEvidence({ answersByVolume, telemetry }, volumes, { limit: 3 });

  const L = [];
  L.push('你是我的私人心理分析师。下面是我在一个分卷式潜行测评里的完整计分与行为遥测结果。');
  L.push(
    style === 'commercial'
      ? '请用克制、专业、可执行的第二人称做结构化解析，不吹捧也不过度戏剧化。'
      : '请不要复述这些数字，也不要给我泛泛的鼓励或星座鸡汤。我要的是一次穿透自我美化的深谈。',
  );
  L.push('');
  L.push(SCALE_GUARD);
  L.push('');
  L.push('## 我的档案');
  L.push(`- 署名：${nickname || '（未署名）'}`);
  L.push(`- 已完成：${(report.completed || []).length} 卷`);
  if (Number.isFinite(report.mask?.value)) {
    L.push(`- 社会面具厚度 M：${Math.round(report.mask.value)} / 100（${report.mask.tier?.name || TIER_LABEL(report.mask.value)}）`);
    const bits = [];
    if (Number.isFinite(mask?.dsd)) bits.push(`社会期许偏移 D_sd=${Math.round(mask.dsd)}`);
    if (Number.isFinite(mask?.hlat)) bits.push(`犹豫修饰 H_lat=${Math.round(mask.hlat)}`);
    if (Number.isFinite(mask?.mirror)) bits.push(`跨卷镜像撕裂 G_mirror=${Math.round(mask.mirror)}`);
    if (bits.length) L.push(`  - ${bits.join(' · ')}`);
  }
  if (topValues.length) {
    L.push(`- 核心价值金字塔：${topValues.map((v) => v.name || v).join(' > ')}`);
  }

  const gifts = (report.gifts || []).slice(0, 4);
  const shadows = (report.shadows || []).slice(0, 3);
  if (gifts.length) L.push(`- 王牌天赋：${gifts.map((g) => g.gift_title).join(' / ')}`);
  if (shadows.length) L.push(`- 阴影预警：${shadows.map((s) => s.shadow_title).join(' / ')}`);
  if (report.archetype?.best?.name) {
    L.push(`- 原型匹配：${report.archetype.best.name}（拟合度 ${report.archetype.best.fit}）`);
  }
  if (evidence.hasTelemetry) {
    L.push(`- 阅读基线：${evidence.baselineMsPerChar} 毫秒/字 · 改选总次数：${evidence.changedCount} 题 · 快选低信度：${evidence.blindCount} 题`);
  }

  L.push('');
  L.push('## 全维得分（0–100，50 为中性；Z 是我个人内部的相对尖峰）');
  const rows = Object.entries(scores)
    .filter(([, v]) => Number.isFinite(v))
    .sort((a, b) => (zs[b[0]] ?? 0) - (zs[a[0]] ?? 0));
  rows.forEach(([id, v]) => {
    const z = zs[id];
    const zPart = Number.isFinite(z) ? `  Z=${z > 0 ? '+' : ''}${z}` : '';
    L.push(`- ${nameOf[id] || id}：${v} （${TIER_LABEL(v)}）${zPart}`);
  });

  if (evidence.slowest.length) {
    L.push('');
    L.push('## 我停留最久的三道题（可能是真正的内心冲突点）');
    evidence.slowest.forEach((r, i) => {
      L.push(`${i + 1}. [${r.volTitle}] ${r.context || ''}`);
      L.push(`   问：${r.prompt}`);
      L.push(`   我选：${r.choice}`);
      L.push(`   耗时：${(r.ms / 1000).toFixed(1)} 秒（约个人阅读基线的 ${r.ratio}x）`);
    });
  }

  if (evidence.mostChanged.length) {
    L.push('');
    L.push('## 我改选最多的题（可能是被压下去的那个第一反应）');
    evidence.mostChanged.forEach((r, i) => {
      L.push(`${i + 1}. ${r.prompt}`);
      L.push(`   最终选：${r.choice}`);
      L.push(`   改选次数：${r.changes}`);
    });
  }

  if (report.cross?.length) {
    L.push('');
    L.push('## 已触发跨卷化学反应');
    report.cross.slice(0, 8).forEach((c, i) => {
      L.push(`${i + 1}. 「${c.title}」（${c.tag}）：${c.insight}`);
    });
  }

  L.push('');
  L.push(SCALE_GUARD);
  L.push('');
  L.push(WRITING_LORE_COMPACT);
  L.push('');
  L.push('## 我要你做的事');
  L.push('1. 先指出三个我在自我叙述里最可能在回避的东西，并给出支撑它的具体分数组合（不要空谈）。');
  L.push('2. 找出我得分里最矛盾的一组：哪两个高分放在同一个人身上会互相拉扯？它在我生活里可能长什么样？');
  L.push('3. 结合「停留最久」和「改选最多」的题，说出那个我没选、但其实很想选的答案是什么。');
  L.push('4. 给我三条未来 30 天可验证的小实验，每条都要能被我自己判定成功或失败。');
  L.push('5. 最后用不超过 80 字，写一句只说给我听的话。不要鼓励，要准确。');
  if (focusQuestion && focusQuestion.trim()) {
    L.push('');
    L.push(`## 我当前最想追问的现实困惑\n${focusQuestion.trim()}`);
  }

  return sanitizePromptText(L.join('\n'));
}

/**
 * 拼装面向大模型的确定性「双人关系 / 投射对照」AI 精读密文（含 SCALE_GUARD，纯前端零依赖）。
 */
export function buildComparePrompt(payload = {}) {
  const {
    res = {},
    eco = { list: [] },
    script = null,
    subtextA = [],
    subtextB = [],
    board = null,
    nameA = 'A',
    nameB = 'B',
    A = {},
    B = {},
    dimMap = {},
    isProjection = false,
    projectionDiffs = null,
    focusQuestion = '',
  } = payload;

  const dName = (id) => dimMap?.[id]?.name || id;
  const L = [];
  L.push(
    isProjection
      ? '你是我的私人关系分析师。下面是一份「我以为的 TA（投射档） vs 真实 TA」的心理对照底稿。请帮我穿透投射滤镜，看清我究竟高估或误读了对方什么。'
      : '你是我们的私人关系分析师。下面是两个人在「人性全息图谱」中生成的双人合盘确定性底稿。请克制、犀利、基于证据剖析这段关系的底层动力学，拒绝星座鸡汤与宿命判词。',
  );
  L.push('');
  L.push(SCALE_GUARD);
  L.push('');
  L.push('## 合盘总览');
  L.push(`- 对比双方：${nameA} × ${nameB}${isProjection ? '（投射对照模式）' : ''}`);
  L.push(`- 总契合度：${Number.isFinite(res.overall) ? round(res.overall, 1) : '—'}（${res.grade?.name || '—'} · ${res.grade?.id || '—'} 级；参照：克隆人上限 81.1 / A 级 ≥75 为黄金高配）`);
  L.push(`- 可比维度：${(res.dims || []).length} 维 · 交汇范围：${res.isExpressPair ? '极速速写' : `${(res.common || []).length} 卷`}`);
  if (res.sync) L.push(`- 价值观共振：${round(res.sync.value, 1)}（覆盖 ${res.sync.count} 维）`);
  if (res.complement) L.push(`- 性格互补度：${round(res.complement.value, 1)}（覆盖 ${res.complement.count} 维）`);
  if (Number.isFinite(A?.maskIndex) || Number.isFinite(B?.maskIndex)) {
    L.push(`- 社会面具厚度：${nameA}=${Number.isFinite(A.maskIndex) ? Math.round(A.maskIndex) : '—'} · ${nameB}=${Number.isFinite(B.maskIndex) ? Math.round(B.maskIndex) : '—'}`);
  }

  if (isProjection && projectionDiffs?.length) {
    L.push('');
    L.push('## 投射偏差 Top 6（正值 = 我高估了 TA，负值 = 我低估了 TA）');
    projectionDiffs.slice(0, 6).forEach((d, i) => {
      const sgn = d.signed > 0 ? `+${Math.round(d.signed)}` : `${Math.round(d.signed)}`;
      L.push(`${i + 1}. ${dName(d.dim)}：我猜 ${Math.round(d.a)} vs TA真实 ${Math.round(d.b)}（偏差 ${sgn}）`);
    });
  }

  if (eco?.list?.length) {
    L.push('');
    L.push(`## ${eco.list.length} 大关系生态位（含覆盖维数与置信度）`);
    eco.list.forEach((e, i) => {
      const conf = e.covered >= 10 ? '高' : e.covered >= 5 ? '中' : '初探';
      const pen = (e.penalties || []).length
        ? ` · 扣分项：${e.penalties.map((p) => `${p.label}(−${p.w})`).join('、')}`
        : '';
      L.push(`${i + 1}. ${e.name}：${round(e.value, 1)} 分（覆盖 ${e.covered}/${e.total} 维 · 置信度 ${conf}）${pen}`);
    });
  }

  if (res.resonances?.length) {
    L.push('');
    L.push('## 深度共振点');
    res.resonances.slice(0, 5).forEach((r, i) => {
      L.push(`${i + 1}. 「${r.title}」：${r.text}`);
    });
  }

  if (res.complement?.golden?.length) {
    L.push('');
    L.push('## 黄金互补带（差异 20–45 分）');
    res.complement.golden.slice(0, 5).forEach((g) => {
      L.push(`- ${dName(g.dim)}：${nameA} ${Math.round(g.a)} vs ${nameB} ${Math.round(g.b)}（差 ${Math.round(g.diff)}）`);
    });
  }

  if (res.collisions?.length) {
    L.push('');
    L.push('## 阴影碰撞预警');
    res.collisions.slice(0, 5).forEach((c, i) => {
      L.push(`${i + 1}. 「${c.title}」（${c.severity === 'high' ? '高危' : '中危'}）：${c.text}${c.advice ? `｜化解：${c.advice}` : ''}`);
    });
  }

  if (res.topGaps?.length) {
    L.push('');
    L.push('## 差异最大的五处维度');
    res.topGaps.slice(0, 5).forEach((g) => {
      L.push(`- ${dName(g.dim)}：${nameA} ${Math.round(g.a)} vs ${nameB} ${Math.round(g.b)}（差 ${Math.round(g.diff)}）`);
    });
  }

  if (script?.acts?.length) {
    L.push('');
    L.push('## 引擎推演：关系演变三幕剧');
    script.acts.forEach((act) => {
      L.push(`- **${act.title}**：${act.body}${act.bodyPlus ? ` ${act.bodyPlus}` : ''}`);
    });
  }

  if (subtextB?.length || subtextA?.length) {
    L.push('');
    L.push('## 双向潜台词信号');
    (subtextB || []).slice(0, 3).forEach((d) => {
      L.push(`- [${nameB}·${d.tag} ${d.score}] 表面：「${d.line}」→ 底层：${d.real} → 建议回应：${d.better}`);
    });
    (subtextA || []).slice(0, 2).forEach((d) => {
      L.push(`- [${nameA}·${d.tag} ${d.score}] 表面：「${d.line}」→ 底层：${d.real}`);
    });
  }

  if (board && (board.green?.length || board.red?.length)) {
    L.push('');
    L.push('## 相处红黑榜');
    (board.green || []).slice(0, 4).forEach((g) => {
      L.push(`- [加分·${g.for}] ${g.title}：${g.text}`);
    });
    (board.red || []).slice(0, 4).forEach((r) => {
      L.push(`- [禁区·${r.for}] ${r.title}：${r.text}`);
    });
  }

  L.push('');
  L.push(SCALE_GUARD);
  L.push('');
  L.push(WRITING_LORE_COMPACT);
  L.push('');
  L.push('## 我要你做的事');
  if (isProjection) {
    L.push('1. 结合投射偏差 Top 6，分析我为什么会在这几条轴上高估或低估 TA（是把自己的需求投射给了 TA，还是只看到了 TA 的社交面具？）。');
    L.push('2. 指出这份误解在现实相处里最容易引发的一场具体误会场景。');
    L.push('3. 给我 2 句不带指责、可直接说出口的核对句式，用来校准我对 TA 的想象。');
    L.push('4. 给我 2 条 14 天内可验证的观察实验，确认 TA 真实的需求边界。');
  } else {
    L.push('1. 用一段克制精准的话定义你们最稳的生态位位置，并说明为什么某些生态位低分不代表关系差（严格按刻度防误读）。');
    L.push('2. 还原你们「第一次真正冷战或吵架」的微场景剧本：谁先防御、谁会误读哪句潜台词、怎么一步步卡死。');
    L.push('3. 分别给双方各写 2 句**可直接说出口的降噪句式**（带停顿与语气，不要写“多沟通”）。');
    L.push('4. 给出 3 条未来 30 天两人可一起验证的「相处协议微实验」，每条附成功/失败判据。');
    L.push('5. 最后用不超过 80 字，写一句同时说给两个人听的现实提醒。');
  }

  if (focusQuestion && focusQuestion.trim()) {
    L.push('');
    L.push(`## 我们当下最想追问的现实困惑\n${focusQuestion.trim()}`);
  }

  return sanitizePromptText(L.join('\n'));
}

/**
 * 拼装面向大模型的确定性「3–6 人群像星图」AI 精读密文（含 SCALE_GUARD，纯前端零依赖）。
 */
export function buildSquadPrompt(payload = {}) {
  const {
    members = [],
    roles = [],
    roleMetaFn = null,
    aff = { matrix: [], pairs: [], best: null, worst: null },
    cov = { rows: [], gaps: [], strong: [] },
    charter = [],
    focusQuestion = '',
  } = payload;

  const L = [];
  L.push('你是我们的团队动力学与组织心理分析师。下面是一支 3–6 人小队在「人性全息图谱」中生成的群像星图确定性底稿。请围绕分工盲区、隐形权力与沟通机制给出犀利、可落地的分析。');
  L.push('');
  L.push(SCALE_GUARD);
  L.push('');
  L.push(`## 小队总览（共 ${members.length} 人）`);
  roles.forEach((m, idx) => {
    const meta = typeof roleMetaFn === 'function' ? roleMetaFn(m.role) : null;
    const vols = (m.state?.completedVolumes || []).length;
    const dims = Object.values(m.state?.computedScores || {}).filter(Number.isFinite).length;
    L.push(`${idx + 1}. **${m.name}** → 生态位「${meta?.name || m.role || '—'}」（契合 ${Math.round(m.roleFit || 0)} · ${vols ? `已完成 ${vols} 卷` : `覆盖 ${dims} 维`}）：${meta?.desc || ''}`);
  });

  if (aff?.pairs?.length) {
    L.push('');
    L.push('## 两两缘分矩阵摘要（克隆人上限 81.1 / A 级 ≥75）');
    if (aff.best) {
      L.push(`- 最合拍组合：${members[aff.best.i]?.name} × ${members[aff.best.j]?.name}（${aff.best.score} 分）`);
    }
    if (aff.worst && aff.pairs.length > 1) {
      L.push(`- 最需刻意对齐的组合：${members[aff.worst.i]?.name} × ${members[aff.worst.j]?.name}（${aff.worst.score} 分）`);
    }
    aff.pairs.forEach((p) => {
      L.push(`  - ${members[p.i]?.name} × ${members[p.j]?.name}：${p.score}`);
    });
  }

  if (cov?.strong?.length || cov?.gaps?.length) {
    L.push('');
    L.push('## 群体能力覆盖与结构缺口（最高分 ≥60 为已覆盖）');
    if (cov.strong?.length) {
      L.push(`- 强覆盖优势轴：${cov.strong.slice(0, 6).map((r) => `${r.name}(最高${r.max}/均${r.avg})`).join('、')}`);
    }
    if (cov.gaps?.length) {
      L.push(`- 共同短板缺口：${cov.gaps.map((r) => `${r.name}(最高${r.max}/均${r.avg})`).join('、')}`);
    } else {
      L.push('- 共同短板缺口：无明显空缺（15 条常用能力轴均有人 ≥60）');
    }
  }

  if (charter?.length) {
    L.push('');
    L.push('## 引擎提炼：小队相处公约');
    charter.forEach((line, i) => L.push(`${i + 1}. ${line}`));
  }

  L.push('');
  L.push(SCALE_GUARD);
  L.push('');
  L.push(WRITING_LORE_COMPACT);
  L.push('');
  L.push('## 我要你做的事');
  L.push('1. 剖析这支队伍最真实的分工结构：谁在明面推进、谁在隐形承压、谁容易成为沉默的风控或情绪缓冲垫？');
  L.push('2. 针对缘分分最低的一对组合，还原一个最可能发生摩擦的具体协作/聚会场景，并给出中间人（可点名队伍里的其他人）如何协调的机制。');
  L.push('3. 针对「共同短板缺口」（或分工重叠风险），给出 2 条不靠“大家多自觉”而是靠明确流程/轮值就能兜底的制度安排。');
  L.push('4. 给每位成员写一句 30 字以内的「队内使用说明」。');

  if (focusQuestion && focusQuestion.trim()) {
    L.push('');
    L.push(`## 我们这支队伍当下最想解决的问题\n${focusQuestion.trim()}`);
  }

  return sanitizePromptText(L.join('\n'));
}

/* ------------------------------------------------------------
   浏览器端可选 BYOK 配置（不入存档码、不主动联网）
   ------------------------------------------------------------ */

export const BYOK_PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat' },
  { id: 'siliconflow', label: 'SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' },
  { id: 'ollama', label: 'Ollama 本地', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:14b' },
];

export function loadByokHistory() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = JSON.parse(localStorage.getItem(BYOK_HISTORY_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw.filter((item) => item && Array.isArray(item.turns) && item.turns.length).slice(0, BYOK_HISTORY_LIMIT);
  } catch {
    return [];
  }
}

export function saveByokHistory(entry) {
  try {
    if (typeof localStorage === 'undefined' || !entry || !Array.isArray(entry.turns) || !entry.turns.length) return [];
    const safeEntry = {
      id: String(entry.id || `byok_${Date.now()}`),
      title: String(entry.title || '深度解析').slice(0, 48),
      model: String(entry.model || '').slice(0, 64),
      updatedAt: Number(entry.updatedAt) || Date.now(),
      turns: entry.turns
        .filter((t) => t && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
        .map((t) => ({ role: t.role, label: String(t.label || ''), content: t.content })),
    };
    const prev = loadByokHistory().filter((x) => x.id !== safeEntry.id);
    const next = [safeEntry, ...prev].slice(0, BYOK_HISTORY_LIMIT);
    localStorage.setItem(BYOK_HISTORY_KEY, JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

export function clearByokHistory() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(BYOK_HISTORY_KEY);
  } catch { /* ignore */ }
}

/**
 * 零依赖安全 Markdown → 结构化块数组（供 ReportView 用 DOM textContent 构建，零 innerHTML）。
 * 支持标题（#..####）、无序/有序列表、引用块、分割线、以及行内粗体 **..** 与代码 `..`。
 */
export function parseInlineMarkdown(text) {
  const src = String(text ?? '');
  const tokens = [];
  const re = /(\*\*([^*]+)\*\*|`([^`]+)`)/g;
  let last = 0;
  let m;
  while ((m = re.exec(src)) !== null) {
    if (m.index > last) tokens.push({ type: 'text', value: src.slice(last, m.index) });
    if (m[2] !== undefined) tokens.push({ type: 'strong', value: m[2] });
    else if (m[3] !== undefined) tokens.push({ type: 'code', value: m[3] });
    last = re.lastIndex;
  }
  if (last < src.length) tokens.push({ type: 'text', value: src.slice(last) });
  return tokens;
}

export function parseMarkdownBlocks(md) {
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  let list = null;
  let quote = [];

  const flushPara = () => {
    if (!para.length) return;
    blocks.push({ type: 'p', text: para.join('\n') });
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    blocks.push(list);
    list = null;
  };
  const flushQuote = () => {
    if (!quote.length) return;
    blocks.push({ type: 'blockquote', text: quote.join('\n') });
    quote = [];
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushAll();
      continue;
    }
    const h = /^(#{1,4})\s+(.+)$/.exec(line);
    if (h) {
      flushAll();
      blocks.push({ type: 'heading', level: h[1].length, text: h[2].trim() });
      continue;
    }
    if (/^\s*[-*_]{3,}\s*$/.test(line)) {
      flushAll();
      blocks.push({ type: 'hr' });
      continue;
    }
    const qm = /^\s*>\s?(.*)$/.exec(line);
    if (qm) {
      flushPara();
      flushList();
      quote.push(qm[1]);
      continue;
    }
    const ul = /^\s*[-*•]\s+(.+)$/.exec(line);
    if (ul) {
      flushPara();
      flushQuote();
      if (!list || list.type !== 'ul') { flushList(); list = { type: 'ul', items: [] }; }
      list.items.push(ul[1]);
      continue;
    }
    const ol = /^\s*\d+[.)、]\s+(.+)$/.exec(line);
    if (ol) {
      flushPara();
      flushQuote();
      if (!list || list.type !== 'ol') { flushList(); list = { type: 'ol', items: [] }; }
      list.items.push(ol[1]);
      continue;
    }
    flushList();
    flushQuote();
    para.push(line.trim());
  }
  flushAll();
  return blocks;
}

/** 测试 OpenAI 兼容端点连通性（轻量 1-token ping 或 /models 探测） */
export async function testOpenAIConnection({ baseUrl, apiKey = '', model, signal }) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) throw new Error('请先填写 API Base URL');
  const cleanModel = String(model || '').trim();
  if (!cleanModel) throw new Error('请先填写模型名称');
  const endpoint = /\/chat\/completions$/.test(cleanBase)
    ? cleanBase
    : `${cleanBase}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  const trimmedKey = String(apiKey || '').trim();
  if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model: cleanModel,
      messages: [{ role: 'user', content: '回复 OK' }],
      max_tokens: 6,
      temperature: 0,
      stream: false,
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}${errText ? `：${errText.slice(0, 120)}` : ''}`);
  }
  return true;
}

export function loadByokConfig() {
  const def = { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '', rememberKey: false };
  try {
    const meta = typeof localStorage !== 'undefined'
      ? JSON.parse(localStorage.getItem(BYOK_META_KEY) || 'null')
      : null;
    const sessKey = typeof sessionStorage !== 'undefined' ? (sessionStorage.getItem(BYOK_SECRET_KEY) || '') : '';
    const lsKey = typeof localStorage !== 'undefined' ? (localStorage.getItem(BYOK_SECRET_KEY) || '') : '';
    return {
      baseUrl: String(meta?.baseUrl || def.baseUrl),
      model: String(meta?.model || def.model),
      rememberKey: Boolean(meta?.rememberKey),
      apiKey: sessKey || (meta?.rememberKey ? lsKey : ''),
    };
  } catch {
    return def;
  }
}

export function saveByokConfig({ baseUrl, model, apiKey = '', rememberKey = false }) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(BYOK_META_KEY, JSON.stringify({
        baseUrl: String(baseUrl || '').trim(),
        model: String(model || '').trim(),
        rememberKey: Boolean(rememberKey),
      }));
      if (rememberKey && apiKey) localStorage.setItem(BYOK_SECRET_KEY, String(apiKey));
      else localStorage.removeItem(BYOK_SECRET_KEY);
    }
    if (typeof sessionStorage !== 'undefined') {
      if (apiKey) sessionStorage.setItem(BYOK_SECRET_KEY, String(apiKey));
      else sessionStorage.removeItem(BYOK_SECRET_KEY);
    }
  } catch { /* 隐私模式忽略 */ }
}

export function clearByokKey() {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(BYOK_SECRET_KEY);
    if (typeof localStorage !== 'undefined') localStorage.removeItem(BYOK_SECRET_KEY);
  } catch { /* ignore */ }
}

/**
 * 直连 OpenAI 兼容接口（支持流式 SSE 与普通 JSON 回落）。
 * 仅由用户在报告页点击「开始 AI 深谈」时调用，日常评测零网络请求。
 */
export async function streamOpenAICompatible({
  baseUrl,
  apiKey = '',
  model,
  messages,
  signal,
  onToken,
}) {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!cleanBase) throw new Error('请填写 API Base URL');
  const cleanModel = String(model || '').trim();
  if (!cleanModel) throw new Error('请填写模型名称');

  const endpoint = /\/chat\/completions$/.test(cleanBase)
    ? cleanBase
    : `${cleanBase}/chat/completions`;

  const headers = { 'Content-Type': 'application/json' };
  const trimmedKey = String(apiKey || '').trim();
  if (trimmedKey) headers.Authorization = `Bearer ${trimmedKey}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify({
      model: cleanModel,
      messages,
      temperature: 0.55,
      stream: true,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}${errText ? `：${errText.slice(0, 160)}` : ''}`);
  }

  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!res.body || ctype.includes('application/json')) {
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content || data?.message?.content || '';
    if (content && onToken) onToken(content, content);
    return content;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let full = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith(':')) continue;
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') return full;
      try {
        const obj = JSON.parse(payload);
        const delta = obj?.choices?.[0]?.delta?.content
          ?? obj?.choices?.[0]?.message?.content
          ?? '';
        if (delta) {
          full += delta;
          if (onToken) onToken(delta, full);
        }
      } catch { /* 忽略半包 JSON 行 */ }
    }
  }
  return full;
}

export function clampScore(v) {
  return clamp(Number(v) || 0, 0, 100);
}
