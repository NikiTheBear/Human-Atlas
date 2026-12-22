/* ============================================================
   telemetryScatterSvg.js — 作答行为犹豫散点图（原生 SVG，零依赖）
   · X 轴：题面字数
   · Y 轴：净作答耗时（秒）
   · 斜线：个人阅读基线（baselineMsPerChar）
   · 气泡：常态 / 超基线犹豫（≥1.6×）/ 当场改选（≥1 次）
   ============================================================ */

import { svg, svgText, round } from '../core/utils.js';

export function telemetryScatterSvg(scatter, {
  width = 580,
  height = 290,
  colorText = '#171918',
  colorMuted = '#878C86',
  colorBorder = 'rgba(23,25,24,0.12)',
  colorGold = '#9A7B45',
  colorSin = '#A64B35',
  colorVirtue = '#2B6458',
  bg = '#FFFFFF',
  onSelect = null,
} = {}) {
  const points = (scatter?.points || []).filter((p) => p.chars > 0 && p.ms > 0);
  const baseline = Number(scatter?.baselineMsPerChar) || 0;

  const padL = 48;
  const padR = 20;
  const padT = 22;
  const padB = 38;
  const iw = width - padL - padR;
  const ih = height - padT - padB;

  const root = svg('svg', {
    viewBox: `0 0 ${width} ${height}`,
    role: 'img',
    'aria-label': '作答耗时与题面字数散点图',
    class: 'scatter-svg',
  });

  root.appendChild(svg('rect', {
    x: 0, y: 0, width, height, rx: 10, fill: bg,
  }));

  if (!points.length) {
    root.appendChild(svgText('本机暂无单题作答耗时样本', {
      x: width / 2,
      y: height / 2,
      'text-anchor': 'middle',
      fill: colorMuted,
      'font-size': 12,
    }));
    return root;
  }

  const maxChars = Math.max(80, Math.ceil(Math.max(...points.map((p) => p.chars)) / 20) * 20);
  const maxSecRaw = Math.max(...points.map((p) => p.ms / 1000));
  const maxSec = Math.max(6, Math.ceil(maxSecRaw / 5) * 5);

  const sx = (c) => padL + (Math.min(c, maxChars) / maxChars) * iw;
  const sy = (sec) => padT + ih - (Math.min(sec, maxSec) / maxSec) * ih;

  // 水平网格线与 Y 刻度
  for (let i = 0; i <= 4; i += 1) {
    const frac = i / 4;
    const secVal = round(maxSec * frac, 0);
    const y = sy(secVal);
    root.appendChild(svg('line', {
      x1: padL, y1: y, x2: width - padR, y2: y,
      stroke: colorBorder,
      'stroke-width': i === 0 ? 1 : 0.7,
      'stroke-dasharray': i === 0 ? null : '3 3',
    }));
    root.appendChild(svgText(`${secVal}s`, {
      x: padL - 8,
      y: y + 4,
      'text-anchor': 'end',
      fill: colorMuted,
      'font-size': 10.5,
    }));
  }

  // X 轴刻度
  for (let i = 0; i <= 4; i += 1) {
    const chVal = Math.round((maxChars * i) / 4);
    const x = sx(chVal);
    root.appendChild(svgText(`${chVal}字`, {
      x,
      y: height - 14,
      'text-anchor': i === 0 ? 'start' : i === 4 ? 'end' : 'middle',
      fill: colorMuted,
      'font-size': 10.5,
    }));
  }

  // 个人阅读基线斜线（1.0× 与 1.6× 犹豫带）
  if (baseline > 0) {
    const drawSlope = (mult, dash, color, label) => {
      const endSec = (baseline * mult * maxChars) / 1000;
      let x2 = maxChars;
      let y2 = endSec;
      if (endSec > maxSec) {
        y2 = maxSec;
        x2 = (maxSec * 1000) / (baseline * mult);
      }
      root.appendChild(svg('line', {
        x1: sx(0),
        y1: sy(0),
        x2: sx(x2),
        y2: sy(y2),
        stroke: color,
        'stroke-width': 1.2,
        'stroke-dasharray': dash,
        opacity: 0.75,
      }));
      root.appendChild(svgText(label, {
        x: Math.min(width - padR - 4, sx(x2) - 4),
        y: Math.max(padT + 12, sy(y2) - 5),
        'text-anchor': 'end',
        fill: color,
        'font-size': 10,
      }));
    };
    drawSlope(1, '4 4', colorVirtue, `阅读基线 ~${baseline}ms/字`);
    drawSlope(1.6, '2 3', colorGold, '1.6× 犹豫线');
  }

  // 散点气泡（先画普通点，后画高亮与改选点，保证焦点不被遮挡）
  const ordered = [...points].sort((a, b) => {
    const pa = a.changes > 0 ? 2 : a.ratio >= 1.6 ? 1 : 0;
    const pb = b.changes > 0 ? 2 : b.ratio >= 1.6 ? 1 : 0;
    return pa - pb;
  });

  ordered.forEach((pt) => {
    const isChanged = pt.changes > 0;
    const isSlow = pt.ratio >= 1.6;
    const cx = sx(pt.chars);
    const cy = sy(pt.ms / 1000);
    const r = isChanged ? 6 : isSlow ? 5 : 3.4;
    const fill = isChanged ? colorSin : isSlow ? colorGold : colorMuted;
    const opacity = isChanged ? 0.92 : isSlow ? 0.85 : 0.45;

    const g = svg('g', {
      class: `scatter-pt${isChanged ? ' is-changed' : isSlow ? ' is-slow' : ''}`,
      tabindex: onSelect ? '0' : null,
      role: onSelect ? 'button' : null,
      style: onSelect ? 'cursor:pointer' : null,
    });

    if (isChanged) {
      g.appendChild(svg('circle', {
        cx, cy, r: r + 3, fill: 'none', stroke: colorSin, 'stroke-width': 1, opacity: 0.45,
      }));
    }
    g.appendChild(svg('circle', { cx, cy, r, fill, opacity }));

    const title = svg('title');
    title.textContent = `[${pt.volTitle}] ${pt.prompt.slice(0, 36)} · ${(pt.ms / 1000).toFixed(1)}s (${pt.ratio}×)${pt.changes ? ` · 改选 ${pt.changes} 次` : ''}`;
    g.appendChild(title);

    if (typeof onSelect === 'function') {
      g.addEventListener('click', () => onSelect(pt));
      g.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect(pt);
        }
      });
    }
    root.appendChild(g);
  });

  // 轴标题
  root.appendChild(svgText('字数 →', {
    x: width - padR, y: height - 2, 'text-anchor': 'end', fill: colorText, 'font-size': 10, opacity: 0.6,
  }));

  return root;
}
