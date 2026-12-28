/* ============================================================
   enneagramSvg.js — 九型人格九芒星环图（Vol.12）
   · 9 号居顶，顺时针 1–8
   · 内部 3-6-9 实线三角 + 1-4-2-8-5-7 虚线路径
   · 主型古铜金双环 + 循环侧翼弧（9↔1）+ 整合（成长）/ 压力（退行）方向箭头
   · 底部 SP / SX / SO 三大本能副型比例横条与排序徽章
   · 点击或键盘聚焦顶点可查看该型分数与四面镜核心恐惧提示
   ============================================================ */

import { el, svg, svgText, clamp, round } from '../core/utils.js';

export const ENNEAGRAM_TYPES = [
  { n: 1, id: 'enn_1', short: '完美者', fear: '害怕自己出错或不够公正' },
  { n: 2, id: 'enn_2', short: '给予者', fear: '害怕不被需要、不被爱' },
  { n: 3, id: 'enn_3', short: '成就者', fear: '害怕失去价值与认可' },
  { n: 4, id: 'enn_4', short: '独特者', fear: '害怕平庸、失去自我底色' },
  { n: 5, id: 'enn_5', short: '观察者', fear: '害怕资源被耗干、无法应对' },
  { n: 6, id: 'enn_6', short: '忠诚者', fear: '害怕失控、缺少可靠支撑' },
  { n: 7, id: 'enn_7', short: '活跃者', fear: '害怕被困在匮乏与痛苦里' },
  { n: 8, id: 'enn_8', short: '挑战者', fear: '害怕被掌控、被迫示弱' },
  { n: 9, id: 'enn_9', short: '调停者', fear: '害怕冲突导致关系断裂' },
];

export const ENNEAGRAM_GROWTH = {
  1: 7, 2: 4, 3: 6, 4: 1, 5: 8, 6: 9, 7: 5, 8: 2, 9: 3,
};

export const ENNEAGRAM_STRESS = {
  1: 4, 2: 8, 3: 9, 4: 2, 5: 7, 6: 3, 7: 1, 8: 5, 9: 6,
};

export const ENNEAGRAM_INSTINCTS = [
  { id: 'inst_sp', code: 'SP', name: '自保本能' },
  { id: 'inst_sx', code: 'SX', name: '一对一冲动' },
  { id: 'inst_so', code: 'SO', name: '社交本能' },
];

const ENN_TYPE_BY_N = Object.fromEntries(ENNEAGRAM_TYPES.map((t) => [t.n, t]));
const ENN_TRIANGLE_PATH = [9, 3, 6];
const ENN_HEXAD_PATH = [1, 4, 2, 8, 5, 7];

function ennAngleRad(n) {
  // 9 号居顶（-90°），顺时针 1..8（每步 40°）
  const idx = n === 9 ? 0 : n;
  return (-Math.PI / 2) + (idx * Math.PI * 2) / 9;
}

function ennPoint(cx, cy, r, n) {
  const a = ennAngleRad(n);
  return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
}

function ennNeighbors(n) {
  if (n === 1) return [9, 2];
  if (n === 9) return [8, 1];
  return [n - 1, n + 1];
}

/**
 * 计算九型主型、循环侧翼、整合/压力点与本能排序。
 * 任意缺失分数均安全跳过，绝不返回 NaN。
 */
export function enneagramSummary(scores = {}) {
  const valid = ENNEAGRAM_TYPES
    .filter((t) => Number.isFinite(scores?.[t.id]))
    .map((t) => ({ ...t, score: clamp(Number(scores[t.id]), 0, 100) }));

  const presentCount = valid.length;
  const missing = ENNEAGRAM_TYPES.length - presentCount;

  const instRanked = ENNEAGRAM_INSTINCTS
    .filter((it) => Number.isFinite(scores?.[it.id]))
    .map((it) => ({ ...it, score: clamp(Number(scores[it.id]), 0, 100) }))
    .sort((a, b) => b.score - a.score);

  if (!valid.length) {
    return {
      main: null,
      wing: null,
      wingCode: '',
      growth: null,
      stress: null,
      instincts: instRanked,
      instinctOrder: instRanked.map((x) => x.code).join(' > '),
      presentCount: 0,
      missing: ENNEAGRAM_TYPES.length,
    };
  }

  const ranked = [...valid].sort((a, b) => b.score - a.score || a.n - b.n);
  const main = ranked[0];

  const nbrNums = ennNeighbors(main.n);
  const nbrs = nbrNums
    .map((num) => valid.find((v) => v.n === num))
    .filter(Boolean)
    .sort((a, b) => b.score - a.score || a.n - b.n);

  const wing = nbrs[0] || null;
  const wingCode = wing ? `${main.n}w${wing.n}` : `${main.n}`;
  const growthN = ENNEAGRAM_GROWTH[main.n];
  const stressN = ENNEAGRAM_STRESS[main.n];
  const growth = growthN ? { n: growthN, ...(ENN_TYPE_BY_N[growthN] || {}) } : null;
  const stress = stressN ? { n: stressN, ...(ENN_TYPE_BY_N[stressN] || {}) } : null;

  return {
    main,
    wing,
    wingCode,
    growth,
    stress,
    instincts: instRanked,
    instinctOrder: instRanked.map((x) => x.code).join(' > '),
    presentCount,
    missing,
  };
}

function ennShortArrowLine(p1, p2, shrink1, shrink2) {
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const len = Math.hypot(dx, dy) || 1;
  return [
    p1[0] + (dx / len) * shrink1,
    p1[1] + (dy / len) * shrink1,
    p2[0] - (dx / len) * shrink2,
    p2[1] - (dy / len) * shrink2,
  ];
}

function ennArcPath(cx, cy, r, nA, nB) {
  const a1 = ennAngleRad(nA);
  const a2 = ennAngleRad(nB);
  const p1 = [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r];
  const p2 = [cx + Math.cos(a2) * r, cy + Math.sin(a2) * r];
  // 相邻两点仅差 40°；判定顺时针还是逆时针
  let diff = a2 - a1;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const sweep = diff >= 0 ? 1 : 0;
  return `M ${p1[0].toFixed(1)} ${p1[1].toFixed(1)} A ${r} ${r} 0 0 ${sweep} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
}

/**
 * 渲染九型人格九芒星环图（原生 SVG + 顶点交互 + 本能副型条）。
 * @param {Object} scores
 * @param {Object} opt { width, color, colorText, colorMuted, colorBorder, bg, growthColor, stressColor, gold, mirrors }
 * @returns {HTMLElement}
 */
export function enneagramSvg(scores = {}, opt = {}) {
  const W = opt.width || 480;
  const H = opt.height || 436;
  const cx = W / 2;
  const cy = H / 2 - 4;
  const R = Math.min(W, H) * 0.315;

  const cMain = opt.color || '#823B4B';
  const cGold = opt.gold || '#9A7B45';
  const cGrowth = opt.growthColor || '#2B6458';
  const cStress = opt.stressColor || '#A64B35';
  const cText = opt.colorText || '#171918';
  const cMuted = opt.colorMuted || '#6E736E';
  const cBorder = opt.colorBorder || 'rgba(23,25,24,0.14)';
  const bg = opt.bg || '#FFFFFF';
  const mirrors = opt.mirrors || {};

  const summary = enneagramSummary(scores);
  const wrap = el('div', { class: 'enneagram-wrap' });

  if (!summary.main) {
    wrap.appendChild(el('p', {
      class: 'sandbox__hint',
      text: '本卷完成后显示九型九芒星环图。',
    }));
    return wrap;
  }

  const root = svg('svg', {
    class: 'enneagram-svg',
    viewBox: `0 0 ${W} ${H}`,
    width: '100%',
    role: 'img',
    'aria-label': `九型人格九芒星环图，主型 ${summary.wingCode} ${summary.main.short}`,
  });

  // 箭头标记（整合 / 压力）
  const uidTag = `enn_${Math.random().toString(36).slice(2, 7)}`;
  const defs = svg('defs', {});
  [
    [`${uidTag}_g`, cGrowth],
    [`${uidTag}_s`, cStress],
  ].forEach(([id, col]) => {
    const marker = svg('marker', {
      id,
      viewBox: '0 0 10 10',
      refX: '7.5',
      refY: '5',
      markerWidth: '6.5',
      markerHeight: '6.5',
      orient: 'auto-start-reverse',
    });
    marker.appendChild(svg('path', { d: 'M 0 1.2 L 8.5 5 L 0 8.8 z', fill: col }));
    defs.appendChild(marker);
  });
  root.appendChild(defs);

  // 外环底圈
  root.appendChild(svg('circle', {
    cx, cy, r: R,
    fill: 'none',
    stroke: cBorder,
    'stroke-width': 1.2,
  }));

  // 3-6-9 实线三角
  const triPts = ENN_TRIANGLE_PATH.map((n) => ennPoint(cx, cy, R, n).map((v) => v.toFixed(1)).join(',')).join(' ');
  root.appendChild(svg('polygon', {
    points: triPts,
    fill: 'none',
    stroke: cBorder,
    'stroke-width': 1.15,
    opacity: 0.9,
  }));

  // 1-4-2-8-5-7 虚线路径
  const hexPts = ENN_HEXAD_PATH.map((n) => ennPoint(cx, cy, R, n).map((v) => v.toFixed(1)).join(',')).join(' ');
  root.appendChild(svg('polygon', {
    points: hexPts,
    fill: 'none',
    stroke: cBorder,
    'stroke-width': 1,
    'stroke-dasharray': '4 4',
    opacity: 0.85,
  }));

  // 侧翼连接弧
  if (summary.wing) {
    root.appendChild(svg('path', {
      d: ennArcPath(cx, cy, R, summary.main.n, summary.wing.n),
      fill: 'none',
      stroke: cGold,
      'stroke-width': 3.4,
      'stroke-linecap': 'round',
      opacity: 0.85,
      class: 'enneagram-wing-arc',
    }));
  }

  // 半径计算（依据得分 0-100 映射 10-22）
  const nodeRadius = (id) => {
    const v = scores?.[id];
    if (!Number.isFinite(v)) return 10;
    return 10 + (clamp(v, 0, 100) / 100) * 12;
  };

  // 整合（成长）与压力（退行）方向箭头
  if (summary.growth) {
    const p1 = ennPoint(cx, cy, R, summary.main.n);
    const p2 = ennPoint(cx, cy, R, summary.growth.n);
    const [x1, y1, x2, y2] = ennShortArrowLine(p1, p2, nodeRadius(summary.main.id) + 5, nodeRadius(summary.growth.id) + 7);
    root.appendChild(svg('line', {
      x1, y1, x2, y2,
      stroke: cGrowth,
      'stroke-width': 1.9,
      opacity: 0.9,
      'marker-end': `url(#${uidTag}_g)`,
      class: 'enneagram-arrow is-growth',
    }));
  }
  if (summary.stress) {
    const p1 = ennPoint(cx, cy, R, summary.main.n);
    const p2 = ennPoint(cx, cy, R, summary.stress.n);
    const [x1, y1, x2, y2] = ennShortArrowLine(p1, p2, nodeRadius(summary.main.id) + 5, nodeRadius(summary.stress.id) + 7);
    root.appendChild(svg('line', {
      x1, y1, x2, y2,
      stroke: cStress,
      'stroke-width': 1.75,
      'stroke-dasharray': '5 3',
      opacity: 0.88,
      'marker-end': `url(#${uidTag}_s)`,
      class: 'enneagram-arrow is-stress',
    }));
  }

  // 中心微标识
  root.appendChild(svgText(summary.wingCode, {
    x: cx,
    y: cy - 2,
    'text-anchor': 'middle',
    'font-family': "'Noto Serif SC','Songti SC',Georgia,serif",
    'font-size': 20,
    'font-weight': 600,
    fill: cGold,
    opacity: 0.9,
  }));
  root.appendChild(svgText(`${summary.main.short}`, {
    x: cx,
    y: cy + 16,
    'text-anchor': 'middle',
    'font-size': 11,
    fill: cMuted,
    'letter-spacing': '0.12em',
  }));

  // 详情卡（随点击/聚焦更新）
  const detailBox = el('div', { class: 'enneagram-detail', 'aria-live': 'polite' });
  const renderDetail = (t) => {
    const v = scores?.[t.id];
    const hasVal = Number.isFinite(v);
    const m = mirrors[t.id];
    const hint = m?.high?.shadow_title || t.fear;
    const roleTag = t.n === summary.main.n
      ? `主型 · ${summary.wingCode}`
      : summary.wing && t.n === summary.wing.n
        ? '侧翼'
        : summary.growth && t.n === summary.growth.n
          ? '整合（成长）方向'
          : summary.stress && t.n === summary.stress.n
            ? '压力（退行）方向'
            : '参照型';
    detailBox.innerHTML = '';
    detailBox.appendChild(el('div', { class: 'enneagram-detail__top' }, [
      el('b', { text: `${t.n}号 · ${t.short}` }),
      el('span', { class: 'enneagram-detail__role', text: roleTag }),
      el('span', { class: 'enneagram-detail__score', text: hasVal ? `${round(v, 0)} 分` : '未测' }),
    ]));
    detailBox.appendChild(el('p', {
      text: `${t.fear}。${hint && hint !== t.fear ? `过载提醒：「${hint}」。` : ''}`,
    }));
  };

  // 9 个顶点节点
  const nodeEls = [];
  ENNEAGRAM_TYPES.forEach((t) => {
    const [px, py] = ennPoint(cx, cy, R, t.n);
    const a = ennAngleRad(t.n);
    const r = nodeRadius(t.id);
    const hasVal = Number.isFinite(scores?.[t.id]);
    const isMain = t.n === summary.main.n;
    const isWing = summary.wing && t.n === summary.wing.n;
    const isGrowth = summary.growth && t.n === summary.growth.n;
    const isStress = summary.stress && t.n === summary.stress.n;

    const g = svg('g', {
      class: `enneagram-node${isMain ? ' is-main' : ''}${isWing ? ' is-wing' : ''}`,
      tabindex: '0',
      role: 'button',
      'aria-label': `${t.n}号 ${t.short}，${hasVal ? `${round(scores[t.id], 0)} 分` : '未测'}`,
      'data-enn': String(t.n),
      style: 'cursor:pointer',
    });

    if (isMain) {
      g.appendChild(svg('circle', {
        cx: px, cy: py, r: r + 5.5,
        fill: 'none', stroke: cGold, 'stroke-width': 2.1, opacity: 0.9,
      }));
    } else if (isWing) {
      g.appendChild(svg('circle', {
        cx: px, cy: py, r: r + 3.5,
        fill: 'none', stroke: cGold, 'stroke-width': 1.2, 'stroke-dasharray': '3 2', opacity: 0.78,
      }));
    }

    const fillCol = isMain
      ? cGold
      : isWing
        ? cMain
        : isGrowth
          ? cGrowth
          : isStress
            ? cStress
            : cMain;

    const circle = svg('circle', {
      class: 'enneagram-dot',
      cx: px, cy: py, r,
      fill: hasVal ? fillCol : bg,
      'fill-opacity': hasVal ? (isMain ? 0.96 : isWing ? 0.78 : 0.24) : 1,
      stroke: hasVal ? fillCol : cBorder,
      'stroke-width': isMain ? 2 : 1.3,
    });
    g.appendChild(circle);

    const numTxt = svgText(String(t.n), {
      x: px,
      y: py + 4.5,
      'text-anchor': 'middle',
      'font-family': "'Noto Serif SC','Songti SC',Georgia,serif",
      'font-size': isMain ? 13 : 11.5,
      'font-weight': isMain || isWing ? 700 : 500,
      fill: isMain || isWing ? '#FFFFFF' : cText,
    });
    g.appendChild(numTxt);

    // 外圈中文短名与分值（避开圆点与连线）
    const labelDist = R + 33;
    const lx = cx + Math.cos(a) * labelDist;
    const ly = cy + Math.sin(a) * labelDist;
    const cos = Math.cos(a);
    const anchor = Math.abs(cos) < 0.22 ? 'middle' : cos > 0 ? 'start' : 'end';
    const labelY = t.n === 9 ? ly - 6 : (Math.sin(a) > 0.7 ? ly + 6 : ly + 2);

    g.appendChild(svgText(t.short, {
      x: lx,
      y: labelY,
      'text-anchor': anchor,
      'font-size': 11.5,
      'font-weight': isMain ? 600 : 400,
      fill: isMain ? cGold : cText,
    }));
    g.appendChild(svgText(hasVal ? `${round(scores[t.id], 0)}` : '—', {
      x: lx,
      y: labelY + 13,
      'text-anchor': anchor,
      'font-size': 11,
      fill: cMuted,
    }));

    const pick = () => {
      nodeEls.forEach((n) => n.classList.remove('is-selected'));
      g.classList.add('is-selected');
      renderDetail(t);
    };
    g.addEventListener('click', pick);
    g.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
    });
    nodeEls.push(g);
    root.appendChild(g);
  });

  wrap.appendChild(root);

  // 图例条（整合 / 压力 / 侧翼）
  wrap.appendChild(el('div', { class: 'enneagram-legend' }, [
    el('span', { style: { color: cGold }, html: '<i></i>主型与侧翼弧' }),
    summary.growth ? el('span', {
      style: { color: cGrowth },
      html: `<i></i>整合 → ${summary.growth.n}号${summary.growth.short}`,
    }) : null,
    summary.stress ? el('span', {
      style: { color: cStress },
      html: `<i class="dash"></i>压力 → ${summary.stress.n}号${summary.stress.short}`,
    }) : null,
  ]));

  // 默认展示主型详情
  renderDetail(summary.main);
  wrap.appendChild(detailBox);

  // 底部 SP / SX / SO 本能副型横条与排序徽章
  if (summary.instincts.length) {
    const instWrap = el('div', { class: 'enneagram-instincts' }, [
      el('div', { class: 'enneagram-instincts__head' }, [
        el('span', { text: '三大本能副型分布' }),
        el('span', { class: 'enneagram-instincts__badge', text: summary.instinctOrder }),
      ]),
    ]);
    ENNEAGRAM_INSTINCTS.forEach((it) => {
      const val = Number.isFinite(scores?.[it.id]) ? clamp(round(scores[it.id], 0), 0, 100) : null;
      const isLead = summary.instincts[0]?.id === it.id;
      instWrap.appendChild(el('div', { class: `enneagram-inst-row${isLead ? ' is-lead' : ''}` }, [
        el('span', { class: 'enneagram-inst-row__code', text: it.code }),
        el('span', { class: 'enneagram-inst-row__name', text: it.name }),
        el('div', { class: 'enneagram-inst-row__bar' }, [
          el('i', { style: { width: `${val ?? 0}%`, background: isLead ? cGold : cMain } }),
        ]),
        el('b', { class: 'enneagram-inst-row__val', text: val !== null ? String(val) : '—' }),
      ]));
    });
    wrap.appendChild(instWrap);
  }

  return wrap;
}

export default enneagramSvg;
