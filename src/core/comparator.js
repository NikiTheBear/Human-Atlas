/* ============================================================
   comparator.js — 双人局部 / 全量契合度
   · 底层共振度（三观 + 光明/黑暗）
   · 性格互补度（大五 + 思维）
   · 阴影碰撞预警
   ============================================================ */

import { clamp, round, mean, sortBy } from './utils.js';
import { ALL_VOLUMES } from './storage.js';
import { pressureSandbox } from './lab.js';
import { scoreAllEcologies } from './ecology.js';

/**
 * 「有效参与」的卷：已标记完成，或该卷里至少有一道题被答过。
 *
 * 第二类是为 28 题极速模式准备的 —— 极速模式**不写 completedVolumes**
 * （避免误触发跨卷解锁门槛），但它确实把 28 题按来源卷写回了 answersByVolume。
 * 如果只看 completedVolumes，极速用户与完整用户的交集恒为空，
 * 合盘会直接返回「你们还没有共同完成任何一卷」，等于把极速模式排除在合盘之外。
 */
export function activeVolumes(state) {
  const done = new Set(state?.completedVolumes || []);
  for (const [v, bucket] of Object.entries(state?.answersByVolume || {})) {
    if (v === '__express' || v.startsWith('__express_')) continue;
    if (bucket && Object.values(bucket).some((r) => r && !r.draft && r.value !== undefined && r.value !== null)) done.add(v);
  }
  return done;
}

export function commonVolumes(a, b) {
  const A = activeVolumes(a);
  const B = activeVolumes(b);
  return ALL_VOLUMES.filter((v) => A.has(v) && B.has(v));
}

export function commonDims(a, b, DATA) {
  /* v5.3：不再绕道 commonVolumes。
     28 题极速档不写 completedVolumes，靠 activeVolumes 也只能找回“被答过的原卷”；
     而两份极速档各自抽的 28 题很可能来自完全不同的卷，交集于是恒为空，
     合盘直接返回「你们还没有共同完成任何一卷」。
     可比性真正的判定标准只有一个：同一维度双方都有【有限】分数。 */
  const order = (DATA?.dimOrder && DATA.dimOrder.length)
    ? DATA.dimOrder
    : Object.keys(DATA?.dimMap || {});
  const aS = a?.computedScores || {};
  const bS = b?.computedScores || {};
  return order.filter((d) => Number.isFinite(aS[d]) && Number.isFinite(bS[d]));
}

/** 该档是否只有「28 题极速数据」：一卷都没标记完成，但确实有足够维度分 */
export function isExpressOnly(state) {
  const done = (state?.completedVolumes || []).length;
  if (done > 0) return false;
  const finite = Object.values(state?.computedScores || {}).filter(Number.isFinite).length;
  return finite >= MIN_COMPARABLE_DIMS;
}

/** 合盘最少可比维度：低于此数任何结论都是噪声 */
export const MIN_COMPARABLE_DIMS = 10;

/** 底层共振度 R_sync = 100 − 平均绝对差 */
export function resonance(a, b, dims, DATA) {
  const list = dims.filter((d) => (DATA.pairRules.coreDims || []).includes(d));
  if (!list.length) return null;
  const diffs = list.map((d) => Math.abs(a.computedScores[d] - b.computedScores[d]));
  return {
    value: round(100 - mean(diffs), 1),
    dims: list,
    meanDiff: round(mean(diffs), 1),
  };
}

/** 性格互补度：差异 20–45 视为黄金互补 */
export function complement(a, b, dims, DATA) {
  const list = dims.filter((d) => (DATA.pairRules.complementDims || []).includes(d));
  if (!list.length) return null;

  const rows = list.map((d) => {
    const diff = Math.abs(a.computedScores[d] - b.computedScores[d]);
    let score;
    if (diff < 12) score = 55 + diff * 1.4;          // 太像：缺张力
    else if (diff < 20) score = 72 + (diff - 12) * 2.6;
    else if (diff <= 45) score = 100 - (diff - 20) * 0.7; // 黄金互补区
    else score = 82 - (diff - 45) * 1.5;
    return { dim: d, diff: round(diff, 1), score: clamp(score, 0, 100) };
  });

  const value = mean(rows.map((r) => r.score));
  const golden = rows.filter((r) => r.diff >= 20 && r.diff <= 45);
  const twins = rows.filter((r) => r.diff < 12);
  return {
    value: round(value, 1),
    rows,
    golden: sortBy(golden, (r) => r.diff, -1),
    twins,
  };
}

/* ------------------------------------------------------------
   阴影碰撞
   ------------------------------------------------------------ */

function hit(rules, scores, mask) {
  return rules.every((c) => {
    const v = c.dim === 'mask' ? mask : scores[c.dim];
    if (!Number.isFinite(v)) return false;
    switch (c.op) {
      case '>=': return v >= c.val;
      case '>': return v > c.val;
      case '<=': return v <= c.val;
      case '<': return v < c.val;
      default: return false;
    }
  });
}

export function collisions(a, b, dims, DATA) {
  const rules = DATA.pairRules.collisions || [];
  const out = [];
  const aScores = a.computedScores || {};
  const bScores = b.computedScores || {};

  for (const r of rules) {
    const dimsUsed = [...r.a.map((c) => c.dim), ...r.b.map((c) => c.dim)];
    if (!dimsUsed.every((d) => dims.includes(d))) continue;

    const direct = hit(r.a, aScores, a.maskIndex) && hit(r.b, bScores, b.maskIndex);
    const reverse = hit(r.b, aScores, a.maskIndex) && hit(r.a, bScores, b.maskIndex);
    if (!direct && !reverse) continue;
    out.push({ ...r, reversed: !direct && reverse });
  }
  return sortBy(out, (r) => ({ high: 0, mid: 1, low: 2 }[r.severity] ?? 3), 1);
}

export function resonances(a, b, dims, DATA) {
  const rules = DATA.pairRules.resonance || [];
  const out = [];
  const aS = a.computedScores || {};
  const bS = b.computedScores || {};

  for (const r of rules) {
    if (!r.dims.every((d) => dims.includes(d))) continue;
    let ok = true;
    for (const d of r.dims) {
      const av = aS[d];
      const bv = bS[d];
      if (!Number.isFinite(av) || !Number.isFinite(bv)) { ok = false; break; }
      if (r.op === 'bothHigh') {
        if (!(av >= r.threshold && bv >= r.threshold)) { ok = false; break; }
      } else if (r.op === 'bothLow') {
        if (!(av <= r.threshold && bv <= r.threshold)) { ok = false; break; }
      } else if (r.op === 'gapSmall') {
        if (Math.abs(av - bv) > (r.threshold || 15)) { ok = false; break; }
      }
    }
    if (ok) out.push(r);
  }
  return out;
}

/* ------------------------------------------------------------
   综合契合度
   ------------------------------------------------------------ */

export function compareStates(a, b, DATA) {
  const common = commonVolumes(a, b);
  const dims = commonDims(a, b, DATA);

  /* 放行闸门：看可比维度数，不看是否同卷。
     两份 28 题极速档往往一卷都不重合，但有 85–110 个共同维度，
     完全足够算生态位与契合度。 */
  if (dims.length < MIN_COMPARABLE_DIMS) {
    return {
      ok: false,
      common,
      dims,
      isExpressPair: false,
      reason: dims.length
        ? `双方只有 ${dims.length} 个可比较维度，不足 ${MIN_COMPARABLE_DIMS} 个，暂时算不出可信的契合度。`
        : '双方还没有任何重叠的可测维度，暂时无法计算契合度。',
    };
  }

  /* 极速对档：卷交集为空，但维度足够。
     两点补充：
       1. 解码后的存档码 answersByVolume 恒为空 → common 必为空，命中前半条；
       2. 内存里刚做完 28 题的状态，commitExpress 会把答案写回原卷，
          activeVolumes 于是能枚举出 16 卷，common 不再是空数组 ——
          所以再用 isExpressOnly() 看「谁一卷都没标记完成」兜底。 */
  const isExpressPair = (common.length === 0 || isExpressOnly(a) || isExpressOnly(b))
    && dims.length >= MIN_COMPARABLE_DIMS;

  /* 同一份存档码自比：分数低不是 bug，是「张力类生态位需要差异」的设计结果。
     UI 据此显示一条说明，免得用户以为系统坏了。 */
  const isSelfPair = (() => {
    const aS = a.computedScores || {};
    const bS = b.computedScores || {};
    if (!dims.length) return false;
    for (const d of dims) {
      if (Math.abs((aS[d] ?? 0) - (bS[d] ?? 0)) > 0.01) return false;
    }
    return true;
  })();

  const res = resonance(a, b, dims, DATA);
  const comp = complement(a, b, dims, DATA);
  const coll = collisions(a, b, dims, DATA);
  const reson = resonances(a, b, dims, DATA);

  /* ---- 合成总契合度 ----
     旧实现：`const sync = res?.value ?? 50;` —— 用 50 顶替「没有数据」。
     问题是 resonance() 只在 coreDims（22 个）里找、complement() 只在
     complementDims（20 个）里找，而 dims 是全部可比维度（最多 127）。
     于是出现一个很危险的错配：

       双方在 12 个维度上分别是 80 / 20（完全相反）
       真正进了 resonance 的只有 2 个维度
       UI 却显示「12 个可比维度」
       overall 靠 2 个维度定级，另外 10 个维度白算

     这跟 v5.2.1 在报告页修掉的「?? 50 伪造假点」是同一个毛病 ——
     报告页已经不伪造了，比较页还在伪造。

     现在改成：
       1. 只在真的有核心轴时才算 overall，缺失就返回 null 并说明原因
       2. 顺手给出 basis（实际参与计算的维度数 / 覆盖比例），供 UI 披露
       3. 覆盖过低时给 confidence 降级，等级文案据此加限定词 */
  const syncRaw = res?.value ?? null;
  const tensionRaw = comp?.value ?? null;
  const syncDims = res?.dims?.length ?? 0;
  const compDims = comp?.rows?.length ?? 0;
  const hasSync = Number.isFinite(syncRaw);
  const hasTension = Number.isFinite(tensionRaw);

  /* 两轴全缺 → 无法定级。宁可说「算不出」，也不拿 50 顶。 */
  let overall = null;
  let basis = null;

  if (hasSync || hasTension) {
    /* 只有一轴时，按该轴单轴结算，不做 50/50 补半 */
    const syncW = hasSync && hasTension ? 0.58 : (hasSync ? 1 : 0);
    const tensionW = hasSync && hasTension ? 0.42 : (hasTension ? 1 : 0);
    const syncV = hasSync ? syncRaw : 0;
    const tensionV = hasTension ? tensionRaw : 0;
    overall = syncV * syncW + tensionV * tensionW;

    // 高严重度碰撞扣分，但不至于归零（冲突本身就是关系的一部分）
    const highHits = coll.filter((c) => c.severity === 'high').length;
    const midHits = coll.filter((c) => c.severity === 'mid').length;
    const penalty = Math.min(20, highHits * 5.5 + midHits * 2.5);
    overall = clamp(overall - penalty, 20, 100);

    /* 覆盖率 = 真正进了两轴计算的维度 / 全部可比维度。
       低于 0.5 时，这个总分只能当方向参考，不能当结论。 */
    const usedDims = new Set([...(res?.dims || []), ...(comp?.rows || []).map((r) => r.dim)]);
    const coverage = dims.length ? usedDims.size / dims.length : 0;
    basis = {
      comparable: dims.length,     // 可比维度总数（UI 原来说的那个数）
      syncDims,                    // 进了共振计算的
      compDims,                    // 进了互补计算的
      usedDims: usedDims.size,     // 去重后实际参与定级的
      coverage: round(coverage, 2),
      hasSync,
      hasTension,
      axes: (hasSync && hasTension) ? 'both' : (hasSync ? 'sync-only' : 'tension-only'),
      /* high：两轴齐全且覆盖 ≥70%；mid：≥40%；low：单轴或覆盖 <40%
         低置信度时等级文案会带「方向性」限定词，不让用户当铁结论。 */
      confidence: !(hasSync && hasTension) || coverage < 0.4
        ? 'low'
        : (coverage < 0.7 ? 'mid' : 'high'),
    };
  }

  const grade = overall === null
    ? {
      id: '—',
      name: '核心轴数据不足',
      desc: '你们共同的维度里，没有任何一条落在价值观共振轴或性格互补轴上，暂时无法给出总契合度。'
        + '多完成一两卷（尤其是 Vol.2 性格底色、Vol.4 三观罗盘）之后再回来。',
    }
    : overall >= 84
      ? { id: 'S', name: '深度共振', desc: '你们的核心价值与节奏高度接近，同时保留了足够的性格张力。' }
      : overall >= 72
        ? { id: 'A', name: '稳固互补', desc: '有共同的地基，也有彼此没有的部分；多数分歧可以靠沟通穿过。' }
        : overall >= 60
          ? { id: 'B', name: '需要校准', desc: '基础是好的，但有几处结构性的差异，需要明确的规则来承接。' }
          : { id: 'C', name: '张力偏高', desc: '你们的核心逻辑差异明显，靠近需要更多耐心与更少的假设。' };

  /* 置信度低时，别让用户把方向性结论当铁板钉钉 */
  if (basis && basis.confidence === 'low' && overall !== null) {
    grade.caveat = basis.hasSync && basis.hasTension
      ? `仅有 ${basis.usedDims}/${basis.comparable} 条维度落在核心轴上，这个等级只能当方向参考。`
      : `只有${basis.axes === 'sync-only' ? '价值观共振' : '性格互补'}一条轴有数据，这个等级参考价值有限。`;
  }

  // 维度对照表
  const rows = sortBy(
    dims.map((d) => {
      const av = a.computedScores[d];
      const bv = b.computedScores[d];
      return { dim: d, a: av, b: bv, diff: round(Math.abs(av - bv), 1) };
    }),
    (r) => r.diff,
    -1,
  );

  return {
    ok: true,
    common,
    dims,
    isExpressPair,
    isSelfPair,
    sync: res,
    complement: comp,
    collisions: coll,
    resonances: reson,
    overall: overall === null ? null : round(overall, 1),
    basis,
    grade,
    topGaps: rows.slice(0, 5),
    topMatches: rows.slice(-5).reverse(),
    rows,
    maskGap: Number.isFinite(a.maskIndex) && Number.isFinite(b.maskIndex)
      ? round(Math.abs(a.maskIndex - b.maskIndex), 1)
      : null,
  };
}

/** 判定昵称展示 */
export function displayName(state, fallback = '这位朋友') {
  return (state?.nickname || '').trim() || fallback;
}

/**
 * 双人高压冲突模拟：独立调节双方电量，对比常态（50/50）下的生态位涨跌与新爆发阴影碰撞。
 * 纯函数，绝不修改输入 A / B。
 */
export function simulateDyadStress(A, B, energyA = 50, energyB = 50, DATA = {}) {
  const eA = clamp(Number.isFinite(energyA) ? energyA : 50, 0, 100);
  const eB = clamp(Number.isFinite(energyB) ? energyB : 50, 0, 100);
  const baseScoresA = { ...(A?.computedScores || {}) };
  const baseScoresB = { ...(B?.computedScores || {}) };

  const baseA = { ...(A || {}), computedScores: baseScoresA };
  const baseB = { ...(B || {}), computedScores: baseScoresB };
  const base = compareStates(baseA, baseB, DATA);
  const baseEco = base.ok
    ? scoreAllEcologies(baseA, baseB, base.dims, { a: baseA.maskIndex, b: baseB.maskIndex })
    : { list: [], best: null, missing: [] };

  const simA = pressureSandbox(baseScoresA, eA);
  const simB = pressureSandbox(baseScoresB, eB);
  const stA = { ...(A || {}), computedScores: simA.scores };
  const stB = { ...(B || {}), computedScores: simB.scores };
  const stressed = compareStates(stA, stB, DATA);
  const stressedEco = stressed.ok
    ? scoreAllEcologies(stA, stB, stressed.dims, { a: stA.maskIndex, b: stB.maskIndex })
    : { list: [], best: null, missing: [] };

  const baseEcoMap = new Map((baseEco.list || []).map((e) => [e.id, e]));
  const ecoDeltas = (stressedEco.list || []).map((e) => {
    const b = baseEcoMap.get(e.id);
    const baseVal = b ? round(b.value, 1) : round(e.value, 1);
    const stVal = round(e.value, 1);
    return { id: e.id, name: e.name, base: baseVal, stressed: stVal, delta: round(stVal - baseVal, 1) };
  });

  const colKey = (c) => c.id || c.title;
  const baseColSet = new Set((base.collisions || []).map(colKey));
  const stressColSet = new Set((stressed.collisions || []).map(colKey));
  const newCollisions = (stressed.collisions || []).filter((c) => !baseColSet.has(colKey(c)));
  const resolvedCollisions = (base.collisions || []).filter((c) => !stressColSet.has(colKey(c)));

  const overallDelta = (Number.isFinite(stressed.overall) && Number.isFinite(base.overall))
    ? round(stressed.overall - base.overall, 1)
    : 0;

  return {
    base,
    stressed,
    baseEco,
    stressedEco,
    ecoDeltas,
    newCollisions,
    resolvedCollisions,
    overallDelta,
    energyA: eA,
    energyB: eB,
  };
}
