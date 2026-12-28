/* ============================================================
   squad.js — 3–6 人小队群像星图

   · 生态位角色分配（定海神针 / 破冰点火器 / 隐形操盘手 /
     气氛调温师 / 冷静风控官 / 长期主义者）
   · N × N 缘分热力矩阵
   · 群体雷达覆盖与共同短板预警
   ============================================================ */

import { clamp, round, mean } from './utils.js';
import { decodeSoulCode } from './storage.js';
import { compareStates } from './comparator.js';
import { resolveEffectiveComputed } from './synthesizer.js';

/* ------------------------------------------------------------
   1. 生态位角色
   ------------------------------------------------------------ */

export const SQUAD_ROLES = [
  {
    id: 'anchor',
    name: '定海神针',
    latin: 'The Anchor',
    desc: '情绪最稳、最不容易被带动的那一个。事情一乱，所有人会先看TA的表情。',
    weights: { big5_order: 1.4, mot_security: 1.4, def_detach: 1.0, att_anxiety: -1.2 },
  },
  {
    id: 'igniter',
    name: '破冰点火器',
    latin: 'The Igniter',
    desc: '沉默一旦超过三秒，TA一定开口。TA不在乎话题是否完美，只在乎没人尴尬。',
    weights: { big5_social: 1.5, big5_assert: 1.2, hss_novelty: 1.0, big5_compliance: -0.8 },
  },
  {
    id: 'operator',
    name: '隐形操盘手',
    latin: 'The Operator',
    desc: 'TA很少在群里说话，但真正推动事情的那几条线都在TA手上。',
    weights: { covert_control: 1.6, dark_mach: 1.3, cog_global: 1.0, big5_assert: -0.6 },
  },
  {
    id: 'warmer',
    name: '气氛调温师',
    latin: 'The Warmer',
    desc: '谁被冷落了TA第一个发现，谁不高兴了TA第一个递台阶。整屋的温度由TA调。',
    weights: { big5_compassion: 1.5, jung_fe: 1.3, def_fawn: 0.9, big5_assert: -0.4 },
  },
  {
    id: 'risk',
    name: '冷静风控官',
    latin: 'The Risk Officer',
    desc: '所有人都在兴奋时，TA是那个说「等一下，这里有问题」的人。',
    weights: { big5_alert: 1.5, cog_logic: 1.3, light_kant: 1.0, big5_open: -0.5 },
  },
  {
    id: 'longhaul',
    name: '长期主义者',
    latin: 'The Long Hauler',
    desc: 'TA不参与当下的争论，TA在算三年后的事。小组里最不显眼也最不可缺的那个。',
    weights: { time_future: 1.4, big5_industry: 1.3, mot_purpose: 1.0, time_present_hed: -0.8 },
  },
];

/**
 * 为每个成员分配生态位。
 * 用加权契合度，同一角色不给两个人（贪心 + 分数降序）。
 */
export function assignRoles(members, DATA) {
  if (!members.length) return [];

  const scored = [];
  for (let i = 0; i < members.length; i += 1) {
    const s = members[i].state.computedScores || {};
    for (const role of SQUAD_ROLES) {
      let acc = 0;
      let wSum = 0;      // 覆盖到的权重（用于算覆盖率）
      let totalW = 0;    // 该角色的全部权重

      for (const [dim, w] of Object.entries(role.weights)) {
        const mag = Math.abs(w);
        totalW += mag;
        const v = s[dim];
        /* 缺测维度按中性 50 计入，而不是直接跳过。
           跳过会让「只测了一维但那一维极高」的人拿到接近 100 的分母归一化，
           于是 1 卷用户能靠单维劫持 16 卷用户的团队角色。 */
        if (!Number.isFinite(v)) {
          acc += 50 * mag;
          wSum += mag;
          continue;
        }
        acc += (w < 0 ? 100 - v : v) * mag;
        wSum += mag;
      }

      if (totalW <= 0) continue;

      /* 覆盖率置信系数（与 matchArchetype() 同一判别力）：
         真正覆盖到的权重占比越低，分数越往 50 收缩。
         全覆盖 → 1.0；只覆盖 25% → 0.75。 */
      let coveredW = 0;
      for (const [dim, w] of Object.entries(role.weights)) {
        if (Number.isFinite(s[dim])) coveredW += Math.abs(w);
      }
      const conf = 0.75 + 0.25 * Math.min(1, coveredW / totalW);
      scored.push({ idx: i, role: role.id, fit: round((acc / totalW) * conf, 1) });
    }
  }

  scored.sort((a, b) => b.fit - a.fit);

  const usedMember = new Set();
  const usedRole = new Set();
  const out = members.map((m, i) => ({
    idx: i,
    name: m.name,
    state: m.state,
    role: null,
    roleFit: 0,
  }));

  for (const s of scored) {
    if (usedMember.has(s.idx) || usedRole.has(s.role)) continue;
    usedMember.add(s.idx);
    usedRole.add(s.role);
    out[s.idx].role = s.role;
    out[s.idx].roleFit = s.fit;
    if (usedMember.size === members.length) break;
  }

  /* 剩下的人（角色数少于人数时）按最高分补 */
  for (const m of out) {
    if (m.role) continue;
    const best = scored.filter((s) => s.idx === m.idx).sort((a, b) => b.fit - a.fit)[0];
    if (best) { m.role = best.role; m.roleFit = best.fit; }
  }

  void DATA;
  return out;
}

export function roleMeta(id) {
  return SQUAD_ROLES.find((r) => r.id === id) || null;
}

/* ------------------------------------------------------------
   2. 缘分热力矩阵
   ------------------------------------------------------------ */

/**
 * 缘分热力矩阵。
 *
 * v5.3：小队里可能混进「只做过 28 题极速版」的成员 —— 他们的 state 里
 * completedVolumes 为空，只有 computedScores。这里不再依赖任何卷交集，
 * 直接按维度对齐；每个格子都用 Number.isFinite 兜底，矩阵里永不出现 NaN。
 *
 * @returns {{ matrix: number[][], best: {i,j,score}, worst: {i,j,score} }}
 */
export function affinityMatrix(members, DATA) {
  const n = members.length;
  const matrix = Array.from({ length: n }, () => Array(n).fill(null));

  /* 每个成员先洗成「分数齐全再进合盘」的形态：
     只有 answersByVolume 的成员靠融合补分，已带 computedScores 的成员原样保留。 */
  const states = members.map((m) => {
    const st = m?.state || {};
    if (Object.values(st.computedScores || {}).some(Number.isFinite)) return st;
    const eff = resolveEffectiveComputed(st, DATA);
    return {
      ...st,
      computedScores: eff.scores,
      zScores: eff.zScores,
      maskIndex: eff.mask?.value ?? st.maskIndex ?? null,
    };
  });

  for (let i = 0; i < n; i += 1) {
    matrix[i][i] = 100;
    for (let j = i + 1; j < n; j += 1) {
      let score = null;
      try {
        const res = compareStates(states[i], states[j], DATA);
        const v = res?.overall;
        if (res?.ok && Number.isFinite(v)) score = round(clamp(v, 0, 100), 1);
      } catch {
        score = null;
      }
      /* 极端兜底：上面任何一步算出一个非有限值，都归为「不可比」，而不是 NaN。 */
      matrix[i][j] = Number.isFinite(score) ? score : null;
      matrix[j][i] = matrix[i][j];
    }
    if (!Number.isFinite(matrix[i][i])) matrix[i][i] = 100;
  }

  const pairs = [];
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) {
      if (Number.isFinite(matrix[i][j])) pairs.push({ i, j, score: matrix[i][j] });
    }
  }
  pairs.sort((a, b) => b.score - a.score);

  return {
    matrix,
    best: pairs[0] || null,
    worst: pairs[pairs.length - 1] || null,
    pairs,
  };
}

/* ------------------------------------------------------------
   3. 群体覆盖与短板
   ------------------------------------------------------------ */

/** 常用能力维度：整个小队在这些轴上的覆盖情况 */
export const COVER_DIMS = [
  'big5_order', 'big5_open', 'big5_assert', 'big5_compassion',
  'cog_global', 'cog_logic', 'mot_autonomy', 'mot_belonging',
  'mot_mastery', 'mot_purpose', 'light_kant', 'dark_mach',
  'tki_collaborating', 'time_future', 'hsp_sensory',
];

/**
 * 每个人的强项是否被整个小队覆盖。
 * 「共同短板」= 所有人在这条轴上都低于 60。
 */
export function coverage(members, DATA) {
  const dims = COVER_DIMS.slice();
  const rows = [];

  for (const d of dims) {
    const vals = members
      .map((m) => m.state.computedScores?.[d])
      .filter(Number.isFinite);
    if (!vals.length) continue;
    const max = Math.max(...vals);
    const avg = mean(vals);
    rows.push({
      dim: d,
      name: DATA.dimMap?.[d]?.name || d,
      max: round(max, 0),
      avg: round(avg, 0),
      covered: max >= 60,
    });
  }

  const gaps = rows.filter((r) => !r.covered);
  const strong = rows.filter((r) => r.covered).sort((a, b) => b.max - a.max);

  return { rows, gaps, strong };
}

/* ------------------------------------------------------------
   4. 小队公约
   ------------------------------------------------------------ */

export function squadCharter(members, roles, gaps) {
  const lines = [];

  const r = (id) => roles.find((x) => x.role === id);

  if (r('operator')) {
    lines.push(`${r('operator').name} 大概率是真正推动事情的人，但TA的动作不一定让所有人看见。定期问一句「现在是谁在推」，能省掉很多误会。`);
  }
  if (r('igniter') && r('risk')) {
    lines.push(`${r('igniter').name} 会先冲，${r('risk').name} 会先拦。这不是矛盾，是这支队伍最值钱的一组刹车与油门——只要两个人互相知道对方在做什么。`);
  }
  if (r('warmer')) {
    lines.push(`${r('warmer').name} 承担的调温工作通常不会被记功。把「谁在照顾气氛」明确说出来，能防止这种劳动长期隐形。`);
  }
  if (r('anchor')) {
    lines.push(`${r('anchor').name} 一沉默，全队会本能地紧张。TA的稳定是公共资源，也需要被回充——别只在出事时才找TA。`);
  }
  if (r('longhaul')) {
    lines.push(`${r('longhaul').name} 说的是三年后的事，容易被当下的紧迫感压过去。每次决策留五分钟专门听这一段。`);
  }

  if (gaps.length) {
    lines.push(`整支队伍在「${gaps.slice(0, 3).map((g) => g.name).join('、')}」上都没有人明显强——这不是谁的错，是结构缺口。要么外请一个补位，要么明确承认这块没人负责。`);
  } else {
    lines.push('这支队伍在常见的能力轴上都有人覆盖，真正的风险不在能力，而在分工是否被说清楚过。');
  }

  return lines;
}

/* ------------------------------------------------------------
   5. 缺口补位蓝图（Gap-Filler Blueprint）
   ------------------------------------------------------------ */

/**
 * 依据小队能力缺口与空缺生态位角色，推荐理想补位维度、最契合原型（Top 2），
 * 并试算本地关系簿中尚未入队的好友谁能最大程度填补缺口。
 */
export function suggestSquadPatch(members = [], roles = [], cov = { rows: [], gaps: [] }, DATA = {}, savedPeers = [], existingCodes = []) {
  const usedRoles = new Set((roles || []).map((r) => r.role).filter(Boolean));
  const missingRoles = SQUAD_ROLES.filter((r) => !usedRoles.has(r.id));

  const gaps = Array.isArray(cov?.gaps) ? cov.gaps : [];
  const baseRows = gaps.length
    ? [...gaps].sort((a, b) => a.max - b.max)
    : [...(cov?.rows || [])].sort((a, b) => a.max - b.max);
  const targetDims = baseRows.slice(0, 3).map((r) => ({
    dim: r.dim,
    name: r.name || DATA.dimMap?.[r.dim]?.name || r.dim,
    max: r.max,
    avg: r.avg,
  }));

  // 匹配最能补强目标维度的 2 个原型
  const targetIds = new Set(targetDims.map((t) => t.dim));
  const archList = DATA.archetypes?.archetypes || [];
  const idealArchetypes = archList
    .map((a) => {
      let score = 0;
      let hitCount = 0;
      for (const [d, w] of Object.entries(a.weights || {})) {
        if (targetIds.has(d) && w > 0) { score += w; hitCount += 1; }
      }
      if (hitCount === 0 && missingRoles.length) {
        for (const mr of missingRoles) {
          for (const [d, w] of Object.entries(mr.weights || {})) {
            const aw = a.weights?.[d];
            if (aw && w > 0 && aw > 0) score += Math.min(aw, w) * 0.35;
          }
        }
      }
      return {
        id: a.id,
        name: a.name,
        latin: a.latin,
        psych_tag: a.psych_tag || '',
        hitCount,
        score: round(score, 2),
      };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => (b.score - a.score) || (b.hitCount - a.hitCount))
    .slice(0, 2);

  // 试算本地关系簿中未入队好友的补位增益
  const codeSet = new Set((existingCodes || []).map((c) => String(c || '').replace(/\s+/g, '')));
  const memberNames = new Set((members || []).map((m) => String(m.name || '').trim()));
  const gapsBefore = gaps.length;
  const peerRecommendations = [];

  for (const peer of savedPeers || []) {
    const cleanCode = String(peer?.code || '').replace(/\s+/g, '');
    if (!cleanCode || codeSet.has(cleanCode)) continue;
    const dec = decodeSoulCode(cleanCode, DATA.dimOrder || []);
    if (!dec.ok) continue;
    // 若无 existingCodes 传入，也尽量避免同昵称完全同分重复推荐
    if (!codeSet.size && memberNames.has(String(peer.name || '').trim())) continue;

    const candidate = {
      name: peer.name || dec.state.nickname || '好友',
      state: dec.state,
    };
    const nextCov = coverage([...members, candidate], DATA);
    const gapsAfter = nextCov.gaps.length;
    const reduced = Math.max(0, gapsBefore - gapsAfter);
    const afterSet = new Set(nextCov.gaps.map((g) => g.dim));
    const filledDims = gaps
      .filter((g) => !afterSet.has(g.dim))
      .map((g) => g.name || DATA.dimMap?.[g.dim]?.name || g.dim);

    // 即便没降缺口数，若能显著拉高 targetDims 上限也记作 lift
    let lift = 0;
    for (const t of targetDims) {
      const pv = dec.state.computedScores?.[t.dim];
      if (Number.isFinite(pv) && pv > t.max) lift += (pv - t.max);
    }

    if (reduced > 0 || lift > 5) {
      peerRecommendations.push({
        id: peer.id,
        name: peer.name || dec.state.nickname || '好友',
        relation: peer.relation || '朋友',
        code: cleanCode,
        gapsBefore,
        gapsAfter,
        reduced,
        filledDims,
        lift: round(lift, 1),
      });
    }
  }

  peerRecommendations.sort((a, b) => (b.reduced - a.reduced) || (b.lift - a.lift));

  return {
    missingRoles,
    targetDims,
    idealArchetypes,
    peerRecommendations: peerRecommendations.slice(0, 3),
    gapsBefore,
  };
}
