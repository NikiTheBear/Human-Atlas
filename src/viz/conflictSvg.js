/* ============================================================
   conflictSvg.js — TKI 冲突象限 × PAC 自我态剧场图（Vol.15）
   · 左侧：Thomas-Kilmann 二维冲突象限（坚定度 Y × 合作度 X），5 气泡映射得分
   · 右侧：PAC（父母态 / 成人态 / 儿童态）三态能量竖条 + 失衡提示
   · 纯原生 SVG，零外部依赖，适配日夜主题与 A4 打印
   ============================================================ */

import { el, svg, svgText, clamp, round } from '../core/utils.js';

export const TKI_MODES = [
  { id: 'tki_competing', name: '竞争', x: 0.22, y: 0.78, hint: '坚定推进立场，优先赢下分歧' },
  { id: 'tki_collaborating', name: '协作', x: 0.78, y: 0.78, hint: '直面矛盾，寻找双方共赢解' },
  { id: 'tki_compromising', name: '妥协', x: 0.50, y: 0.50, hint: '各退一步，用效率换和平' },
  { id: 'tki_avoiding', name: '回避', x: 0.22, y: 0.22, hint: '暂缓正面冲突，先撤离冷却' },
  { id: 'tki_accommodating', name: '迁就', x: 0.78, y: 0.22, hint: '优先护住关系，让渡己方诉求' },
];

export const PAC_STATES = [
  { id: 'pac_parent', code: 'P', name: '父母态', desc: '规则 / 评判 / 照料' },
  { id: 'pac_adult', code: 'A', name: '成人态', desc: '理性 / 事实 / 权衡' },
  { id: 'pac_child', code: 'C', name: '儿童态', desc: '情绪 / 需求 / 本能' },
];

/**
 * 汇总 TKI 主次路径与 PAC 三态失衡提示（无 NaN）。
 */
export function conflictSummary(scores = {}) {
  const tki = TKI_MODES
    .filter((m) => Number.isFinite(scores?.[m.id]))
    .map((m) => ({ ...m, score: clamp(Number(scores[m.id]), 0, 100) }))
    .sort((a, b) => b.score - a.score);

  const pac = PAC_STATES
    .filter((p) => Number.isFinite(scores?.[p.id]))
    .map((p) => ({ ...p, score: clamp(Number(scores[p.id]), 0, 100) }));

  const byId = Object.fromEntries(pac.map((p) => [p.id, p.score]));
  const hints = [];
  if (Number.isFinite(byId.pac_adult) && Number.isFinite(byId.pac_child) && byId.pac_adult >= 65 && byId.pac_adult - byId.pac_child >= 16) {
    hints.push('成人态过载：冲突中习惯冷静讲道理，容易把真实情绪需求压在底下');
  }
  if (Number.isFinite(byId.pac_child) && byId.pac_child <= 38) {
    hints.push('内在儿童被压抑：即使委屈也少直接示弱或索求安抚');
  }
  if (Number.isFinite(byId.pac_parent) && byId.pac_parent >= 66 && (byId.pac_parent - (byId.pac_child ?? 50) >= 14)) {
    hints.push('父母态偏强：容易在矛盾里下意识扮演评判者或兜底者');
  }
  if (Number.isFinite(byId.pac_child) && byId.pac_child >= 68 && byId.pac_child - (byId.pac_adult ?? 50) >= 14) {
    hints.push('儿童态高燃：情绪张力直观外露，适合先降温 20 分钟再谈解决方案');
  }
  if (!hints.length && pac.length === 3) {
    hints.push('PAC 三态相对均衡：能按情境在原则、事实与情绪之间灵活切换');
  }

  return {
    tkiPrimary: tki[0] || null,
    tkiSecondary: tki[1] || null,
    tkiRanked: tki,
    pacRanked: [...pac].sort((a, b) => b.score - a.score),
    pacHint: hints[0] || '',
    pacHints: hints,
    missing: (TKI_MODES.length - tki.length) + (PAC_STATES.length - pac.length),
  };
}

/**
 * 渲染 TKI 冲突象限 × PAC 三态对比组合 SVG。
 * @param {Object} scores
 * @param {Object} opt { width, color, gold, colorText, colorMuted, colorBorder, bg, calmColor }
 * @returns {HTMLElement}
 */
export function conflictSvg(scores = {}, opt = {}) {
  const W = opt.width || 620;
  const H = opt.height || 312;

  const cMain = opt.color || '#9A5643';
  const cGold = opt.gold || '#9A7B45';
  const cCalm = opt.calmColor || '#2B6458';
  const cText = opt.colorText || '#171918';
  const cMuted = opt.colorMuted || '#6E736E';
  const cBorder = opt.colorBorder || 'rgba(23,25,24,0.14)';
  const bg = opt.bg || '#FFFFFF';

  const summary = conflictSummary(scores);
  const wrap = el('div', { class: 'conflict-wrap' });

  if (!summary.tkiRanked.length && !summary.pacRanked.length) {
    wrap.appendChild(el('p', {
      class: 'sandbox__hint',
      text: '本卷完成后显示 TKI×PAC 冲突剧场图。',
    }));
    return wrap;
  }

  const root = svg('svg', {
    class: 'conflict-svg',
    viewBox: `0 0 ${W} ${H}`,
    width: '100%',
    role: 'img',
    'aria-label': `TKI 与 PAC 冲突剧场图，主导路径 ${summary.tkiPrimary?.name || '—'}`,
  });

  // 左侧：TKI 二维象限
  const qL = 44;
  const qT = 38;
  const qSize = 232;
  const qR = qL + qSize;
  const qB = qT + qSize;

  root.appendChild(svgText('TKI 冲突应对五象限', {
    x: qL,
    y: 20,
    'font-size': 12.5,
    'font-weight': 600,
    fill: cText,
  }));

  root.appendChild(svg('rect', {
    x: qL, y: qT, width: qSize, height: qSize, rx: 6,
    fill: cMain, 'fill-opacity': 0.025,
    stroke: cBorder, 'stroke-width': 1.1,
  }));

  // 十字虚线参考轴
  root.appendChild(svg('line', {
    x1: qL + qSize / 2, y1: qT, x2: qL + qSize / 2, y2: qB,
    stroke: cBorder, 'stroke-width': 1, 'stroke-dasharray': '3 4',
  }));
  root.appendChild(svg('line', {
    x1: qL, y1: qT + qSize / 2, x2: qR, y2: qT + qSize / 2,
    stroke: cBorder, 'stroke-width': 1, 'stroke-dasharray': '3 4',
  }));

  // 坐标轴文字（≥11px）
  root.appendChild(svgText('坚定度 ↑', {
    x: qL - 10, y: qT + 14, 'text-anchor': 'end', 'font-size': 11, fill: cMuted,
  }));
  root.appendChild(svgText('低', {
    x: qL - 10, y: qB - 4, 'text-anchor': 'end', 'font-size': 11, fill: cMuted,
  }));
  root.appendChild(svgText('合作度 →', {
    x: qR, y: qB + 22, 'text-anchor': 'end', 'font-size': 11, fill: cMuted,
  }));
  root.appendChild(svgText('低合作', {
    x: qL, y: qB + 22, 'text-anchor': 'start', 'font-size': 11, fill: cMuted,
  }));

  // 主次路径连线
  if (summary.tkiPrimary && summary.tkiSecondary) {
    const p1x = qL + summary.tkiPrimary.x * qSize;
    const p1y = qB - summary.tkiPrimary.y * qSize;
    const p2x = qL + summary.tkiSecondary.x * qSize;
    const p2y = qB - summary.tkiSecondary.y * qSize;
    root.appendChild(svg('line', {
      x1: p1x, y1: p1y, x2: p2x, y2: p2y,
      stroke: cGold, 'stroke-width': 1.8, 'stroke-dasharray': '4 3', opacity: 0.72,
    }));
  }

  // 5 枚气泡（面积映射分数）
  TKI_MODES.forEach((m) => {
    const raw = scores?.[m.id];
    const hasVal = Number.isFinite(raw);
    const val = hasVal ? clamp(round(raw, 0), 0, 100) : 0;
    const r = hasVal ? Math.round(14 + Math.sqrt(val / 100) * 24) : 13;
    const bx = qL + m.x * qSize;
    const by = qB - m.y * qSize;
    const isPrimary = summary.tkiPrimary?.id === m.id;
    const isSecondary = summary.tkiSecondary?.id === m.id;

    const g = svg('g', {
      class: `tki-bubble${isPrimary ? ' is-primary' : ''}${isSecondary ? ' is-secondary' : ''}`,
      'data-tki-bubble': m.id,
    });
    const tEl = svg('title', {});
    tEl.textContent = `${m.name}：${hasVal ? `${val} 分` : '未测'} — ${m.hint}`;
    g.appendChild(tEl);

    if (isPrimary) {
      g.appendChild(svg('circle', {
        cx: bx, cy: by, r: r + 5,
        fill: 'none', stroke: cGold, 'stroke-width': 2, opacity: 0.85,
      }));
    }

    g.appendChild(svg('circle', {
      cx: bx, cy: by, r,
      fill: hasVal ? (isPrimary ? cMain : isSecondary ? cGold : cCalm) : bg,
      'fill-opacity': hasVal ? (isPrimary ? 0.88 : isSecondary ? 0.62 : 0.24) : 1,
      stroke: hasVal ? (isPrimary ? cMain : isSecondary ? cGold : cCalm) : cBorder,
      'stroke-width': isPrimary ? 2 : 1.2,
    }));

    g.appendChild(svgText(m.name, {
      x: bx, y: by - 1,
      'text-anchor': 'middle',
      'font-size': 12,
      'font-weight': isPrimary ? 700 : 500,
      fill: isPrimary || isSecondary ? '#FFFFFF' : cText,
    }));
    g.appendChild(svgText(hasVal ? `${val}` : '—', {
      x: bx, y: by + 13,
      'text-anchor': 'middle',
      'font-size': 11,
      fill: isPrimary || isSecondary ? 'rgba(255,255,255,0.92)' : cMuted,
    }));

    root.appendChild(g);
  });

  // 右侧：PAC 三态能量对比竖条
  const pX = 330;
  const pW = W - pX - 24;
  const barTop = 58;
  const barH = 192;
  const barBase = barTop + barH;

  root.appendChild(svgText('PAC 自我态能量对比', {
    x: pX,
    y: 20,
    'font-size': 12.5,
    'font-weight': 600,
    fill: cText,
  }));

  // 50 中性参考虚线与刻度
  [0, 50, 100].forEach((tick) => {
    const ty = barBase - (tick / 100) * barH;
    root.appendChild(svg('line', {
      x1: pX, y1: ty, x2: pX + pW, y2: ty,
      stroke: cBorder,
      'stroke-width': tick === 50 ? 1.1 : 0.8,
      'stroke-dasharray': tick === 50 ? '4 4' : 'none',
    }));
    root.appendChild(svgText(`${tick}`, {
      x: pX - 8, y: ty + 4,
      'text-anchor': 'end',
      'font-size': 11,
      fill: cMuted,
    }));
  });

  const colW = pW / 3;
  const rectW = Math.min(52, colW * 0.58);
  const pacColors = [cMain, cCalm, cGold];

  PAC_STATES.forEach((st, idx) => {
    const raw = scores?.[st.id];
    const hasVal = Number.isFinite(raw);
    const val = hasVal ? clamp(round(raw, 0), 0, 100) : 0;
    const h = hasVal ? Math.max(4, (val / 100) * barH) : 0;
    const cxCol = pX + colW * (idx + 0.5);
    const rx = cxCol - rectW / 2;
    const ry = barBase - h;
    const col = pacColors[idx];
    const isTop = summary.pacRanked[0]?.id === st.id;

    const g = svg('g', {
      class: `pac-bar${isTop ? ' is-top' : ''}`,
      'data-pac-bar': st.id,
    });
    const tEl = svg('title', {});
    tEl.textContent = `${st.name}（${st.code}）：${hasVal ? `${val} 分` : '未测'} — ${st.desc}`;
    g.appendChild(tEl);

    // 底槽
    g.appendChild(svg('rect', {
      x: rx, y: barTop, width: rectW, height: barH, rx: 6,
      fill: cBorder, 'fill-opacity': 0.25,
    }));
    if (hasVal) {
      g.appendChild(svg('rect', {
        x: rx, y: ry, width: rectW, height: h, rx: 6,
        fill: col, 'fill-opacity': isTop ? 0.92 : 0.72,
      }));
      g.appendChild(svgText(`${val}`, {
        x: cxCol, y: Math.max(barTop - 6, ry - 7),
        'text-anchor': 'middle',
        'font-size': 12,
        'font-weight': 600,
        fill: isTop ? col : cText,
      }));
    }
    g.appendChild(svgText(`${st.name} (${st.code})`, {
      x: cxCol, y: barBase + 20,
      'text-anchor': 'middle',
      'font-size': 11.5,
      'font-weight': isTop ? 600 : 400,
      fill: cText,
    }));
    g.appendChild(svgText(st.desc.split(' / ')[0], {
      x: cxCol, y: barBase + 36,
      'text-anchor': 'middle',
      'font-size': 11,
      fill: cMuted,
    }));
    root.appendChild(g);
  });

  wrap.appendChild(root);

  // 主次路径与 PAC 失衡提示
  const metaRow = el('div', { class: 'conflict-meta' });
  if (summary.tkiPrimary) {
    metaRow.appendChild(el('span', {
      class: 'conflict-chip is-primary',
      text: `主导：${summary.tkiPrimary.name}（${round(summary.tkiPrimary.score, 0)}）`,
    }));
  }
  if (summary.tkiSecondary) {
    metaRow.appendChild(el('span', {
      class: 'conflict-chip',
      text: `次主导：${summary.tkiSecondary.name}（${round(summary.tkiSecondary.score, 0)}）`,
    }));
  }
  wrap.appendChild(metaRow);

  if (summary.pacHint) {
    wrap.appendChild(el('p', {
      class: 'conflict-hint',
      text: `失衡提示：${summary.pacHint}`,
    }));
  }

  return wrap;
}

export default conflictSvg;
