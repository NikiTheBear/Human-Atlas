/* ============================================================
   timelineCurveSvg.js — 时间胶囊多节点演化折线图（纯原生 SVG）
   · 支持 2–6 个时间节点 × 1–5 条折线曲线
   · 水平参考线（含 50 中性虚线）、数据点悬浮提示与底部图例
   ============================================================ */

import { svg, svgText, clamp, round } from '../core/utils.js';

const TL_DEFAULT_COLORS = ['#9a7b45', '#a64b35', '#2b6458', '#345075', '#644a73'];

export function timelineCurveSvg(points = [], series = [], opts = {}) {
  const W = opts.width || 620;
  const H = opts.height || 260;
  const padL = 42;
  const padR = 26;
  const padT = 22;
  const legendRows = Math.max(1, Math.ceil((series.length || 1) / 3));
  const padB = 42 + legendRows * 20;
  const plotW = Math.max(80, W - padL - padR);
  const plotH = Math.max(80, H - padT - padB);

  const cText = opts.colorText || '#171918';
  const cMuted = opts.colorMuted || '#6e736e';
  const cBorder = opts.colorBorder || 'rgba(23,25,24,0.11)';
  const bg = opts.bg || '#ffffff';
  const minVal = Number.isFinite(opts.minVal) ? opts.minVal : 0;
  const maxVal = Number.isFinite(opts.maxVal) ? opts.maxVal : 100;
  const span = Math.max(1, maxVal - minVal);

  const root = svg('svg', {
    class: 'timeline-curve-svg',
    viewBox: `0 0 ${W} ${H}`,
    width: '100%',
    role: 'img',
    'aria-label': opts.ariaLabel || '时间胶囊演化曲线',
  });

  if (points.length < 2 || !series.length) {
    root.appendChild(svgText('至少选择 2 个时间节点后绘制演化曲线', {
      x: W / 2,
      y: H / 2,
      'text-anchor': 'middle',
      'font-size': 12,
      fill: cMuted,
      'font-family': "'Noto Sans SC','PingFang SC',sans-serif",
    }));
    return root;
  }

  const xOf = (i) => padL + (points.length <= 1 ? plotW / 2 : (plotW * i) / (points.length - 1));
  const yOf = (v) => padT + plotH - (clamp((v - minVal) / span, 0, 1) * plotH);

  // 水平参考线
  const ticks = opts.ticks || [0, 25, 50, 75, 100];
  ticks.forEach((tv) => {
    const yy = yOf(tv);
    const isMid = tv === 50;
    root.appendChild(svg('line', {
      x1: padL,
      y1: yy,
      x2: padL + plotW,
      y2: yy,
      stroke: cBorder,
      'stroke-width': isMid ? 1.1 : 0.7,
      'stroke-dasharray': isMid ? '4 4' : 'none',
      opacity: isMid ? 0.95 : 0.65,
    }));
    root.appendChild(svgText(String(tv), {
      x: padL - 8,
      y: yy + 3.5,
      'text-anchor': 'end',
      'font-size': 10,
      fill: cMuted,
      'font-family': "'SF Mono',Menlo,monospace",
    }));
  });

  // 垂直节点辅助线 + X 轴标签
  points.forEach((pt, idx) => {
    const xx = xOf(idx);
    root.appendChild(svg('line', {
      x1: xx,
      y1: padT,
      x2: xx,
      y2: padT + plotH,
      stroke: cBorder,
      'stroke-width': 0.6,
      opacity: 0.45,
    }));
    const rawLabel = String(pt.label || `T${idx + 1}`);
    const shortLabel = rawLabel.length > 9 ? `${rawLabel.slice(0, 8)}…` : rawLabel;
    const anchor = idx === 0 ? 'start' : idx === points.length - 1 ? 'end' : 'middle';
    const xLbl = svgText(shortLabel, {
      x: xx,
      y: padT + plotH + 18,
      'text-anchor': anchor,
      'font-size': 10.5,
      fill: cText,
      'font-family': "'Noto Sans SC','PingFang SC',sans-serif",
    });
    const title = svg('title', {});
    title.textContent = pt.sub ? `${rawLabel}（${pt.sub}）` : rawLabel;
    xLbl.appendChild(title);
    root.appendChild(xLbl);
  });

  // 折线与节点圆点
  series.slice(0, 5).forEach((sr, si) => {
    const color = sr.color || TL_DEFAULT_COLORS[si % TL_DEFAULT_COLORS.length];
    const segs = [];
    let current = [];
    points.forEach((pt, pi) => {
      const val = sr.values?.[pi];
      if (Number.isFinite(val)) {
        current.push({ x: xOf(pi), y: yOf(val), val, pt });
      } else if (current.length) {
        segs.push(current);
        current = [];
      }
    });
    if (current.length) segs.push(current);

    segs.forEach((seg) => {
      if (seg.length >= 2) {
        const d = seg.map((p, k) => `${k === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
        root.appendChild(svg('path', {
          d,
          fill: 'none',
          stroke: color,
          'stroke-width': 2.1,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }));
      }
      seg.forEach((p, k) => {
        const dot = svg('circle', {
          cx: p.x,
          cy: p.y,
          r: 3.8,
          fill: bg,
          stroke: color,
          'stroke-width': 2,
          class: 'tl-dot',
        });
        const t = svg('title', {});
        t.textContent = `${p.pt.label || ''} · ${sr.name}：${round(p.val, 1)}`;
        dot.appendChild(t);
        root.appendChild(dot);

        // 仅在单/双线时直接在点旁显示数值，避免多线叠字
        if (series.length <= 2) {
          root.appendChild(svgText(String(round(p.val, 0)), {
            x: p.x,
            y: p.y - 8,
            'text-anchor': k === 0 ? 'start' : k === seg.length - 1 ? 'end' : 'middle',
            'font-size': 9.5,
            fill: color,
            'font-family': "'SF Mono',Menlo,monospace",
          }));
        }
      });
    });
  });

  // 底部图例
  const legendStartY = padT + plotH + 38;
  const colW = plotW / Math.min(3, Math.max(1, series.length));
  series.slice(0, 5).forEach((sr, si) => {
    const color = sr.color || TL_DEFAULT_COLORS[si % TL_DEFAULT_COLORS.length];
    const row = Math.floor(si / 3);
    const col = si % 3;
    const lx = padL + col * colW;
    const ly = legendStartY + row * 18;
    root.appendChild(svg('line', {
      x1: lx,
      y1: ly - 3,
      x2: lx + 14,
      y2: ly - 3,
      stroke: color,
      'stroke-width': 2.2,
      'stroke-linecap': 'round',
    }));
    const nm = String(sr.name || sr.id || '');
    root.appendChild(svgText(nm.length > 10 ? `${nm.slice(0, 9)}…` : nm, {
      x: lx + 19,
      y: ly,
      'font-size': 10.5,
      fill: cMuted,
      'font-family': "'Noto Sans SC','PingFang SC',sans-serif",
    }));
  });

  return root;
}
