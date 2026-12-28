#!/usr/bin/env node
/* ============================================================
   build-norms.js — 构建期 10,000 人蒙特卡洛合成常模参考带生成器

   输出：src/core/syntheticNorms.js（严禁写入只读目录 src/data/）
   复现性：确定性 mulberry32(0x48415F31) + Box-Muller，跨平台字节级一致。
   用途：仅为 100% 离线用户提供量表自身分布参考带（P10/P25/P50/P75/P90），
         绝非真实人口流行病学常模。
   ============================================================ */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  DIMENSIONS, VOLUMES, MIRRORS, ARCHETYPES, CROSS_RULES, PAIR_RULES, DIM_ORDER,
} from '../src/data/bundle.js';
import { computeAll } from '../src/core/scoring.js';
import { ECOLOGIES, scoreAllEcologies } from '../src/core/ecology.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_FILE = path.join(ROOT, 'src', 'core', 'syntheticNorms.js');

const SEED = 0x48415F31; // 1212243761 ('HA_1')
const SAMPLE_N = 10000;
const DYAD_N = 10000;
const DYAD_STRIDE = 3571; // 与 10000 互质的素数，保证无自比且全员参与两次不同配对

const DATA = {
  dimensions: DIMENSIONS,
  volumes: VOLUMES,
  mirrors: MIRRORS,
  archetypes: ARCHETYPES,
  crossRules: CROSS_RULES,
  pairRules: PAIR_RULES,
  dimOrder: DIM_ORDER,
  dimMap: Object.fromEntries(DIMENSIONS.dims.map((d) => [d.id, d])),
  values: DIMENSIONS.values || [],
};

const VOL_IDS = Object.keys(VOLUMES).sort((a, b) => VOLUMES[a].index - VOLUMES[b].index);
const TOTAL_Q = VOL_IDS.reduce((s, vid) => s + (VOLUMES[vid].questions?.length || 0), 0);

/* ---------- 确定性 PRNG ---------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = mulberry32(SEED);

function normGauss() {
  const u = Math.max(1e-12, rng());
  const v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/* ---------- R-7 线性插值分位数 ---------- */
function quantileR7(sorted, q) {
  const n = sorted.length;
  if (!n) return 50;
  if (n === 1) return Math.min(100, Math.max(0, Math.round(sorted[0])));
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  const frac = pos - lo;
  const val = sorted[lo] + (sorted[hi] - sorted[lo]) * frac;
  return Math.min(100, Math.max(0, Math.round(val)));
}

function band5(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return [
    quantileR7(sorted, 0.10),
    quantileR7(sorted, 0.25),
    quantileR7(sorted, 0.50),
    quantileR7(sorted, 0.75),
    quantileR7(sorted, 0.90),
  ];
}

/* ---------- 潜特质作答仿真（复用 monte-carlo-audit.js 模型） ---------- */
function buildSyntheticState(latent, noise = 1.0) {
  const answersByVolume = {};
  const telemetry = {};
  for (const vid of VOL_IDS) {
    const vol = VOLUMES[vid];
    const ans = {};
    for (const q of vol.questions || []) {
      let value;
      if (q.type === 'forced_choice' || q.type === 'impulse_3s') {
        let best = null;
        let bestScore = -Infinity;
        for (const o of q.options || []) {
          let s = 0;
          for (const [d, w] of Object.entries(o.effects || {})) {
            s += (latent[d] ?? 0) * Number(w || 0);
          }
          s += normGauss() * noise;
          if (s > bestScore) { bestScore = s; best = o.key; }
        }
        value = best;
      } else if (q.type === 'stealth_scale') {
        let signal = 0;
        for (const [d, r] of Object.entries(q.effects || {})) {
          const span = Array.isArray(r) ? (r[1] - r[0]) : 0;
          signal += (latent[d] ?? 0) * span * 0.5;
        }
        const t = 1 / (1 + Math.exp(-(signal + normGauss() * noise)));
        value = Math.max(1, Math.min(7, Math.round(1 + t * 6)));
      } else if (q.type === 'budget_100') {
        const items = q.items || [];
        const raw = items.map((it) => Math.exp((latent[it.dim] ?? 0) * 0.8 + normGauss() * 0.4));
        const total = raw.reduce((a, b) => a + b, 0) || 1;
        const map = {};
        let used = 0;
        items.forEach((it, idx) => {
          const pts = Math.floor((raw[idx] / total) * 100);
          map[it.key] = pts;
          used += pts;
        });
        let rest = 100 - used;
        let idx = 0;
        while (rest > 0 && items.length) {
          map[items[idx % items.length].key] += 1;
          rest -= 1;
          idx += 1;
        }
        value = map;
      } else if (q.type === 'pyramid_top3') {
        const vals = [...(q.values || [])];
        vals.sort((a, b) => {
          const sa = Object.entries(a.effects || {}).reduce((x, [d, w]) => x + (latent[d] ?? 0) * w, 0);
          const sb = Object.entries(b.effects || {}).reduce((x, [d, w]) => x + (latent[d] ?? 0) * w, 0);
          return sb - sa;
        });
        value = vals.slice(0, 3).map((v) => v.key);
      }
      const chars = (q.prompt || '').length + (q.context || '').length;
      const baseMs = Math.max(2500, chars * 200);
      const ms = Math.round(5000 + rng() * 4000);
      ans[q.id] = { value, ms, changes: 0, at: 0 };
      telemetry[q.id] = { ms: baseMs, readMs: 0, changes: 0 };
    }
    answersByVolume[vid] = ans;
  }
  return {
    version: '4.0',
    completedVolumes: VOL_IDS,
    inProgress: {},
    answersByVolume,
    computedScores: {},
    maskIndex: null,
    topValues: [],
    flags: {},
    telemetry,
  };
}

function main() {
  const t0 = Date.now();
  const dataHash = crypto
    .createHash('sha256')
    .update(`${DIM_ORDER.join(',')}|${TOTAL_Q}|${JSON.stringify(VOLUMES)}`)
    .digest('hex')
    .slice(0, 12);

  console.log(`[build-norms] Running ${SAMPLE_N} personas × ${TOTAL_Q} questions (${DIM_ORDER.length} dims), seed=${SEED}...`);

  const dimBuckets = DIM_ORDER.map(() => new Float32Array(SAMPLE_N));
  const pool = new Array(SAMPLE_N);

  for (let i = 0; i < SAMPLE_N; i += 1) {
    const latent = {};
    for (let d = 0; d < DIM_ORDER.length; d += 1) {
      latent[DIM_ORDER[d]] = normGauss();
    }
    const st = buildSyntheticState(latent, 1.0);
    const all = computeAll(st, DATA);
    const compactScores = {};
    for (let d = 0; d < DIM_ORDER.length; d += 1) {
      const dimId = DIM_ORDER[d];
      const v = all.scores[dimId];
      dimBuckets[d][i] = Number.isFinite(v) ? v : NaN;
      compactScores[dimId] = v;
    }
    pool[i] = {
      computedScores: compactScores,
      mask: Number.isFinite(all.mask?.value) ? all.mask.value : 50,
    };
  }

  const dimQuantiles = dimBuckets.map((arr) => band5(Array.from(arr)));

  console.log(`[build-norms] Running ${DYAD_N} synthetic dyads across ${ECOLOGIES.length} ecologies (stride=${DYAD_STRIDE})...`);
  const ecoIds = ECOLOGIES.map((e) => e.id);
  const ecoBuckets = Object.fromEntries(ecoIds.map((id) => [id, new Float32Array(DYAD_N).fill(NaN)]));

  for (let i = 0; i < DYAD_N; i += 1) {
    const j = (i + DYAD_STRIDE) % SAMPLE_N;
    const res = scoreAllEcologies(pool[i], pool[j], DIM_ORDER, { a: pool[i].mask, b: pool[j].mask });
    for (const r of res.list) {
      if (ecoBuckets[r.id] && Number.isFinite(r.value)) {
        ecoBuckets[r.id][i] = r.value;
      }
    }
  }

  const ecoQuantiles = {};
  for (const id of ecoIds) {
    ecoQuantiles[id] = band5(Array.from(ecoBuckets[id]));
  }

  const dimLines = dimQuantiles.map((q, idx) => `  [${q.join(',')}], // ${idx}: ${DIM_ORDER[idx]}`).join('\n');
  const ecoLines = ecoIds.map((id) => `  ${id}: [${ecoQuantiles[id].join(',')}],`).join('\n');

  const source = `/* ============================================================
   syntheticNorms.js — AUTO-GENERATED by scripts/build-norms.js
   · Deterministic N=${SAMPLE_N} Monte Carlo synthetic reference bands
   · DO NOT edit by hand; regenerate via \`npm run build:norms\`
   ============================================================ */

import { DIM_ORDER } from '../data/bundle.js';

export const SYNTHETIC_NORM_META = {
  version: 1,
  source: 'synthetic-mc',
  badge: '合成参考常模 (N=10,000)',
  disclaimer: '基于 10,000 份合成人格样本（及 10,000 对合成双人配对）的蒙特卡洛仿真分位参考，用于刻画量表自身分布，非真实人口流行病学常模。',
  n: ${SAMPLE_N},
  dyadN: ${DYAD_N},
  seed: ${SEED},
  dimCount: ${DIM_ORDER.length},
  dataHash: '${dataHash}',
};

// ${DIM_ORDER.length} 行 × [p10, p25, p50, p75, p90]，严格按 DIM_ORDER 位序排列
export const SYNTHETIC_DIM_QUANTILES = [
${dimLines}
];

export const SYNTHETIC_ECO_QUANTILES = {
${ecoLines}
};

const normDimIdxMap = new Map();
DIM_ORDER.forEach((id, i) => normDimIdxMap.set(id, i));

function normBuildBand(row) {
  if (!Array.isArray(row) || row.length < 5) return null;
  return { p10: row[0], p25: row[1], p50: row[2], p75: row[3], p90: row[4] };
}

function normLerp(x, x0, y0, x1, y1) {
  if (x1 === x0) return (y0 + y1) / 2;
  return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
}

export function getSyntheticDimPercentiles(dimOrder = DIM_ORDER) {
  const out = {};
  const list = Array.isArray(dimOrder) && dimOrder.length ? dimOrder : DIM_ORDER;
  for (let i = 0; i < list.length; i += 1) {
    const id = list[i];
    const idx = normDimIdxMap.get(id);
    if (idx === undefined) continue;
    const band = normBuildBand(SYNTHETIC_DIM_QUANTILES[idx]);
    if (band) out[id] = band;
  }
  return out;
}

export function getSyntheticEcologyPercentiles() {
  const out = {};
  const keys = Object.keys(SYNTHETIC_ECO_QUANTILES);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const band = normBuildBand(SYNTHETIC_ECO_QUANTILES[k]);
    if (band) out[k] = band;
  }
  return out;
}

export function estimatePercentileRank(score, band) {
  if (!Number.isFinite(score) || !band) return null;
  const s = Math.min(100, Math.max(0, score));
  const anchors = [
    [0, 0],
    [band.p10, 10],
    [band.p25, 25],
    [band.p50, 50],
    [band.p75, 75],
    [band.p90, 90],
    [100, 100],
  ];
  let rawPct = 50;
  for (let i = 0; i < anchors.length - 1; i += 1) {
    const [x0, y0] = anchors[i];
    const [x1, y1] = anchors[i + 1];
    if (s <= x1 || i === anchors.length - 2) {
      rawPct = normLerp(s, x0, y0, x1, y1);
      break;
    }
  }
  const pct = Math.min(99, Math.max(1, Math.round(rawPct)));
  const bandLabel = pct < 25 ? '低位区 (<P25)' : pct > 75 ? '高位区 (>P75)' : '中位带 (P25–P75)';
  return { pct, topPct: 100 - pct, bandLabel };
}
`;

  fs.writeFileSync(OUT_FILE, source, 'utf8');
  console.log(`[build-norms] Wrote ${path.relative(ROOT, OUT_FILE)} (${Buffer.byteLength(source)} bytes, dataHash=${dataHash}) in ${Date.now() - t0}ms`);
}

main();
