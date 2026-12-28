/* ============================================================
   Exporter.js — 导出工作室
   · Canvas 2D 离线绘制 1080×1920 精简卡 / 1080×2800 全景长图
   · Markdown 结构化报告
   · JSON 完整备份
   · 打印 PDF（依赖 print.css）
   ============================================================ */

import { downloadBlob, downloadText, copyText, toast, round, formatDate } from '../core/utils.js';
import { buildStructuredPrompt } from '../core/dossierCore.js';

/* ------------------------------------------------------------
   中文字体与文本排版
   ------------------------------------------------------------ */

const FONT_SERIF = `'Noto Serif SC','Songti SC','STSong',Georgia,serif`;
const FONT_SANS = `'Noto Sans SC','PingFang SC','-apple-system','Helvetica Neue',sans-serif`;

const PALETTE = {
  /* 象牙典藏版 */
  light: {
    page: '#FAF8F4',
    card: '#FFFFFF',
    text: '#171918',
    sub: '#525753',
    faint: '#878C86',
    border: 'rgba(23,25,24,0.09)',
    gold: '#9A7B45',
    goldSoft: '#C5A875',
    sin: '#A64B35',
    virtue: '#2B6458',
  },
  /* 暗夜黑金版 */
  dark: {
    page: '#0B0C0E',
    card: '#14161A',
    text: '#F2EFE9',
    sub: '#9CA1AA',
    faint: '#666C76',
    border: 'rgba(242,239,233,0.10)',
    gold: '#D4B47B',
    goldSoft: '#A88C5B',
    sin: '#D67459',
    virtue: '#54A18F',
  },
};

/** 按字符宽度断行（中文逐字、英文按词优先） */
function wrapText(ctx, text, maxWidth) {
  const lines = [];
  const paragraphs = String(text ?? '').split('\n');

  for (const para of paragraphs) {
    if (!para) { lines.push(''); continue; }
    let line = '';
    let i = 0;
    while (i < para.length) {
      const ch = para[i];
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line) {
        // 英文单词尽量不从中间断
        if (/[A-Za-z0-9]/.test(ch) && /[A-Za-z0-9]$/.test(line)) {
          const cut = line.lastIndexOf(' ');
          if (cut > line.length * 0.5) {
            lines.push(line.slice(0, cut));
            line = line.slice(cut + 1) + ch;
            i += 1;
            continue;
          }
        }
        lines.push(line);
        line = ch;
      } else {
        line = test;
      }
      i += 1;
    }
    if (line) lines.push(line);
  }
  return lines;
}

function drawText(ctx, text, x, y, {
  maxWidth = 900, lineHeight = 44, font = `400 28px ${FONT_SANS}`,
  color = '#1E2220', maxLines = 99, align = 'left',
} = {}) {
  ctx.save();
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = 'alphabetic';
  const lines = wrapText(ctx, text, maxWidth).slice(0, maxLines);
  lines.forEach((ln, i) => {
    ctx.fillText(ln, x, y + i * lineHeight);
  });
  ctx.restore();
  return y + lines.length * lineHeight;
}

function measureLines(ctx, text, maxWidth, font) {
  ctx.save();
  ctx.font = font;
  const n = wrapText(ctx, text, maxWidth).length;
  ctx.restore();
  return n;
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function hairline(ctx, x1, y, x2, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x1, y + 0.5);
  ctx.lineTo(x2, y + 0.5);
  ctx.stroke();
  ctx.restore();
}

function drawBadge(ctx, text, x, y, { color, bg, border, font = `400 22px ${FONT_SANS}`, padX = 18, height = 40 }) {
  ctx.save();
  ctx.font = font;
  const w = ctx.measureText(text).width + padX * 2;
  roundRect(ctx, x, y, w, height, height / 2);
  if (bg) { ctx.fillStyle = bg; ctx.fill(); }
  if (border) { ctx.strokeStyle = border; ctx.lineWidth = 1; ctx.stroke(); }
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + w / 2, y + height / 2 + 1);
  ctx.restore();
  return w;
}

/* ------------------------------------------------------------
   密度计算（精灵图布局）
   ------------------------------------------------------------ */

function buildSections(report) {
  const { archetype, dual, cross, gifts, shadows, manual, values, mask } = report;
  const secs = [];

  secs.push({ type: 'archetype' });
  if (cross?.length) secs.push({ type: 'cross' });
  if (gifts?.length) secs.push({ type: 'gifts' });
  if (shadows?.length) secs.push({ type: 'shadows' });
  if (dual) secs.push({ type: 'dual' });
  if (manual) secs.push({ type: 'manual' });
  if (values?.length) secs.push({ type: 'values' });
  return secs;
}

/* ------------------------------------------------------------
   Canvas 雷达图（海报里必须有真实图形，不能只有文字条）
   ------------------------------------------------------------ */

function drawRadar(ctx, cx, cy, R, axes, opts = {}) {
  const n = axes.length;
  if (n < 3) return;

  const color = opts.color || '#A8894F';
  const border = opts.border || '#E4DFD4';
  const labelColor = opts.labelColor || '#5A5F5B';
  const font = opts.font || `400 16px ${FONT_SANS}`;
  const valueFont = opts.valueFont || `400 15px ${FONT_SERIF}`;

  const angle = (i) => (Math.PI * 2 * i) / n - Math.PI / 2;
  const pt = (i, f) => [cx + Math.cos(angle(i)) * R * f, cy + Math.sin(angle(i)) * R * f];

  ctx.save();

  // 网格
  [0.25, 0.5, 0.75, 1].forEach((f, idx) => {
    ctx.beginPath();
    for (let i = 0; i < n; i += 1) {
      const [x, y] = pt(i, f);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = border;
    ctx.globalAlpha = idx === 3 ? 0.95 : 0.5;
    ctx.lineWidth = idx === 3 ? 1.2 : 0.8;
    ctx.stroke();
  });

  // 轴线
  ctx.globalAlpha = 0.6;
  for (let i = 0; i < n; i += 1) {
    const [x, y] = pt(i, 1);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(x, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // 数据面
  ctx.beginPath();
  axes.forEach((a, i) => {
    const v = Math.max(0, Math.min(100, Number(a.value) || 0)) / 100;
    const [x, y] = pt(i, v);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.16;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.stroke();

  // 顶点
  axes.forEach((a, i) => {
    const v = Math.max(0, Math.min(100, Number(a.value) || 0)) / 100;
    const [x, y] = pt(i, v);
    ctx.beginPath();
    ctx.arc(x, y, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  });

  // 标签
  ctx.textAlign = 'left';
  axes.forEach((a, i) => {
    const [x, y] = pt(i, 1.16);
    const cos = Math.cos(angle(i));
    const sin = Math.sin(angle(i));
    ctx.textAlign = Math.abs(cos) < 0.25 ? 'center' : cos > 0 ? 'left' : 'right';
    const dy = sin > 0.5 ? 22 : sin < -0.5 ? -6 : 8;

    ctx.font = font;
    ctx.fillStyle = labelColor;
    ctx.fillText(a.label, x, y + dy);

    ctx.font = valueFont;
    ctx.fillStyle = color;
    if (!opts.hideValues) {
      ctx.fillText(String(Math.round(a.value)), x, y + dy + (sin < -0.5 ? -20 : 20));
    }
  });

  ctx.restore();
}

/* ------------------------------------------------------------
   共享画布装帧（安全 DPR + 顶部晨光 + Ex-Libris 藏书票双框）
   ------------------------------------------------------------ */

function createPosterFrame({
  width = 1080,
  height = 1920,
  theme = 'light',
  padX = 84,
  headerY = 104,
} = {}) {
  const P = PALETTE[theme] || PALETTE.light;

  // iOS Safari 对单张 canvas 有硬上限（约 4096×4096 或 1677 万像素，
  // 超出后 toDataURL 直接返回空字符串 → 白图）。按「最长边 ≤ 4096 且总面积 ≤ 1600 万」动态降 DPR。
  const SAFE_SIDE = 4096;
  const SAFE_AREA = 16_000_000;
  let dpr = 2;
  while (dpr > 1 && (width * dpr > SAFE_SIDE || height * dpr > SAFE_SIDE
    || width * dpr * height * dpr > SAFE_AREA)) {
    dpr -= 0.25;
  }
  dpr = Math.max(1, dpr);

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  // 背景 + 顶部柔和渐层
  ctx.fillStyle = P.page;
  ctx.fillRect(0, 0, width, height);

  const grad = ctx.createRadialGradient(width * 0.88, 40, 0, width * 0.88, 40, width * 0.9);
  grad.addColorStop(0, theme === 'dark' ? 'rgba(201,169,110,0.10)' : 'rgba(168,137,79,0.09)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height * 0.55);

  const cw = width - padX * 2;
  let y = headerY;

  // 页眉
  ctx.textAlign = 'left';
  ctx.fillStyle = P.faint;
  ctx.font = `400 22px ${FONT_SANS}`;
  ctx.letterSpacing = '4px';
  ctx.fillText('THE HUMAN ATLAS', padX, y);
  ctx.letterSpacing = '0px';

  ctx.textAlign = 'right';
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.fillStyle = P.faint;
  ctx.fillText(formatDate(Date.now()), width - padX, y);

  y += 26;
  hairline(ctx, padX, y, width - padX, P.border);
  y += 70;

  return { canvas, ctx, P, cw, padX, startY: y };
}

function finishPosterFrame(canvas, ctx, { width, height, padX = 84, P }) {
  const footY = height - 76;
  hairline(ctx, padX, footY - 40, width - padX, P.border);

  ctx.textAlign = 'left';
  ctx.fillStyle = P.faint;
  ctx.font = `400 17px ${FONT_SANS}`;
  ctx.letterSpacing = '3px';
  ctx.fillText('HUMAN-ATLAS · 人性全息图谱', padX, footY);

  ctx.textAlign = 'right';
  ctx.fillText('纯前端本地运算 · 无数据上传', width - padX, footY);
  ctx.letterSpacing = '0px';

  // 双线藏书票边框（Ex-Libris）
  const exOuter = 26;
  const exInner = 33;
  ctx.save();
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 1;
  ctx.strokeRect(exOuter + 0.5, exOuter + 0.5, width - exOuter * 2 - 1, height - exOuter * 2 - 1);
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = P.gold;
  ctx.lineWidth = 0.8;
  ctx.strokeRect(exInner + 0.5, exInner + 0.5, width - exInner * 2 - 1, height - exInner * 2 - 1);
  ctx.globalAlpha = 1;

  const corner = 22;
  ctx.strokeStyle = P.gold;
  ctx.lineWidth = 1.6;
  const cx0 = exOuter;
  const cy0 = exOuter;
  const cx1 = width - exOuter;
  const cy1 = height - exOuter;
  [[cx0, cy0, 1, 1], [cx1, cy0, -1, 1], [cx0, cy1, 1, -1], [cx1, cy1, -1, -1]].forEach(([x, y0, sx, sy]) => {
    ctx.beginPath();
    ctx.moveTo(x + sx * corner, y0);
    ctx.lineTo(x, y0);
    ctx.lineTo(x, y0 + sy * corner);
    ctx.stroke();
  });
  ctx.restore();

  return canvas;
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png', 1);
  });
}

/* ------------------------------------------------------------
   海报绘制
   ------------------------------------------------------------ */

export async function drawPoster(report, {
  width = 1080,
  height = 1920,
  theme = 'light',
  long = false,
  nickname = '',
  privacy = {},
} = {}) {
  const hideName = Boolean(privacy?.hideName);
  const hideScores = Boolean(privacy?.hideScores);
  const padX = long ? 92 : 84;
  const { canvas, ctx, P, cw, startY } = createPosterFrame({
    width, height, theme, padX, headerY: long ? 96 : 104,
  });
  let y = startY;

  /* ---------- 署名 ---------- */
  if (nickname && !hideName) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.sub;
    ctx.font = `400 24px ${FONT_SANS}`;
    ctx.fillText(`— ${nickname} 的人性档案`, padX, y);
    y += 54;
  }

  /* ---------- 原型标题 ---------- */
  const arch = report.archetype?.best;
  if (arch) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.gold;
    ctx.font = `400 22px ${FONT_SANS}`;
    ctx.letterSpacing = '5px';
    ctx.fillText('SOUL ARCHETYPE', padX, y);
    ctx.letterSpacing = '0px';
    y += 58;

    ctx.fillStyle = P.text;
    ctx.font = `500 68px ${FONT_SERIF}`;
    ctx.fillText(arch.name, padX, y);
    y += 46;

    ctx.fillStyle = P.faint;
    ctx.font = `400 22px ${FONT_SANS}`;
    ctx.letterSpacing = '4px';
    ctx.fillText(arch.latin.toUpperCase(), padX, y);
    ctx.letterSpacing = '0px';
    y += 44;

    // keywords
    let kx = padX;
    (arch.keywords || []).forEach((k) => {
      const w = drawBadge(ctx, k, kx, y, {
        color: P.gold,
        border: P.goldSoft,
        font: `400 21px ${FONT_SANS}`,
      });
      kx += w + 12;
    });
    y += 66;

    // 判词
    y = drawText(ctx, arch.verdict, padX, y, {
      maxWidth: cw,
      lineHeight: 40,
      font: `400 26px ${FONT_SERIF}`,
      color: P.sub,
      maxLines: long ? 8 : 4,
    });
    y += 40;
  }

  /* ---------- 三仪表 ---------- */
  const lightDark = hideScores ? '•• / ••' : computeLightDarkRatio(report);
  const gauges = [
    { label: '光暗能量比', value: lightDark, unit: '' },
    { label: '社会面具厚度', value: hideScores ? '••' : (Number.isFinite(report.mask?.value) ? Math.round(report.mask.value) : '—'), unit: '' },
    { label: '测评完成度', value: `${report.completed?.length ?? 0}/${report.totalVolumes ?? 16}`, unit: '卷' },
  ];

  y += 10;
  hairline(ctx, padX, y, width - padX, P.border);
  y += 44;

  const gW = cw / 3;
  gauges.forEach((g, i) => {
    const gx = padX + i * gW;
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 18px ${FONT_SANS}`;
    ctx.letterSpacing = '2.5px';
    ctx.fillText(g.label, gx, y);
    ctx.letterSpacing = '0px';

    ctx.fillStyle = P.text;
    ctx.font = `500 52px ${FONT_SERIF}`;
    ctx.fillText(`${g.value}`, gx, y + 64);

    if (g.unit) {
      ctx.fillStyle = P.faint;
      ctx.font = `400 22px ${FONT_SANS}`;
      const vw = ctx.measureText(`${g.value}`).width;
      ctx.fillText(g.unit, gx + vw + 6, y + 64);
    }
  });

  y += 100;
  hairline(ctx, padX, y, width - padX, P.border);
  y += 56;

  /* ---------- 核心图谱：真实雷达 ---------- */
  const radarDims = [
    { id: 'big5_open', label: '探索' },
    { id: 'big5_order', label: '秩序' },
    { id: 'big5_assert', label: '表达' },
    { id: 'big5_compassion', label: '共情' },
    { id: 'big5_compliance', label: '妥协' },
    { id: 'big5_rumination', label: '反刍' },
    { id: 'cog_global', label: '抽象' },
    { id: 'cog_speed', label: '决断' },
    { id: 'mot_autonomy', label: '主权' },
    { id: 'mot_belonging', label: '羁绊' },
  ]
    .filter((d) => Number.isFinite(report.scores?.[d.id]))
    .slice(0, long ? 8 : 6)
    .map((d) => ({ label: d.label, value: report.scores[d.id] }));

  if (radarDims.length >= 3 && y < height - 300) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 19px ${FONT_SANS}`;
    ctx.letterSpacing = '4px';
    ctx.fillText('SIGNATURE AXES · 核心图谱', padX, y);
    ctx.letterSpacing = '0px';
    y += 30;

    const radarH = long ? 340 : 300;
    const cx = width / 2;
    const cy = y + radarH / 2 + 6;
    const R = radarH * 0.33;

    drawRadar(ctx, cx, cy, R, radarDims, {
      color: P.gold,
      border: P.border,
      labelColor: P.sub,
      font: `400 20px ${FONT_SANS}`,
      valueFont: `400 18px ${FONT_SERIF}`,
      hideValues: hideScores,
    });

    y += radarH + 8;
  }

  /* ---------- 王牌天赋卡 ---------- */
  if (report.gifts?.length) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 19px ${FONT_SANS}`;
    ctx.letterSpacing = '4px';
    ctx.fillText('SIGNATURE GIFTS · 王牌天赋', padX, y);
    ctx.letterSpacing = '0px';
    y += 40;

    report.gifts.slice(0, long ? 4 : 2).forEach((g, i) => {
      const cardH = long ? 168 : 152;
      roundRect(ctx, padX, y, cw, cardH, 6);
      ctx.fillStyle = P.card;
      ctx.fill();
      ctx.strokeStyle = P.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      // 左侧色条
      ctx.fillStyle = P.virtue;
      ctx.fillRect(padX, y + 18, 3, cardH - 36);

      ctx.textAlign = 'left';
      ctx.fillStyle = P.faint;
      ctx.font = `400 17px ${FONT_SANS}`;
      ctx.letterSpacing = '2px';
      ctx.fillText(`0${i + 1} · ${g.name}`, padX + 26, y + 38);
      ctx.letterSpacing = '0px';

      ctx.fillStyle = P.text;
      ctx.font = `500 30px ${FONT_SERIF}`;
      ctx.fillText(g.gift_title, padX + 26, y + 78);

      drawText(ctx, g.gift_desc, padX + 26, y + 114, {
        maxWidth: cw - 52,
        lineHeight: 30,
        font: `400 20px ${FONT_SANS}`,
        color: P.sub,
        maxLines: long ? 2 : 1,
      });

      y += cardH + 16;
    });
    y += 24;
  }

  /* ---------- 阴影预警 ---------- */
  if (report.shadows?.length && (long || y < height - 420)) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 19px ${FONT_SANS}`;
    ctx.letterSpacing = '4px';
    ctx.fillText('SHADOW ALERTS · 阴影预警', padX, y);
    ctx.letterSpacing = '0px';
    y += 40;

    report.shadows.slice(0, long ? 3 : 1).forEach((s, i) => {
      const cardH = 132;
      roundRect(ctx, padX, y, cw, cardH, 6);
      ctx.fillStyle = P.card;
      ctx.fill();
      ctx.strokeStyle = P.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = P.sin;
      ctx.fillRect(padX, y + 18, 3, cardH - 36);

      ctx.textAlign = 'left';
      ctx.fillStyle = P.faint;
      ctx.font = `400 17px ${FONT_SANS}`;
      ctx.letterSpacing = '2px';
      ctx.fillText(`${s.name}`, padX + 26, y + 36);
      ctx.letterSpacing = '0px';

      ctx.fillStyle = P.text;
      ctx.font = `500 27px ${FONT_SERIF}`;
      ctx.fillText(s.shadow_title, padX + 26, y + 72);

      drawText(ctx, s.shadow_desc, padX + 26, y + 104, {
        maxWidth: cw - 52,
        lineHeight: 28,
        font: `400 19px ${FONT_SANS}`,
        color: P.sub,
        maxLines: 1,
      });

      y += cardH + 14;
    });
    y += 20;
  }

  /* ---------- 跨卷读心 ---------- */
  if (long && report.cross?.length) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 19px ${FONT_SANS}`;
    ctx.letterSpacing = '4px';
    ctx.fillText('CROSS-VOLUME INSIGHTS · 跨卷读心', padX, y);
    ctx.letterSpacing = '0px';
    y += 40;

    report.cross.slice(0, 3).forEach((c) => {
      const lineCount = Math.min(4, measureLines(ctx, c.insight, cw - 52, `400 19px ${FONT_SANS}`));
      const h = 100 + lineCount * 30 + 24;
      roundRect(ctx, padX, y, cw, h, 6);
      ctx.fillStyle = P.card;
      ctx.fill();
      ctx.strokeStyle = P.border;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = P.gold;
      ctx.font = `400 16px ${FONT_SANS}`;
      ctx.letterSpacing = '2px';
      ctx.fillText(c.tag, padX + 26, y + 30);
      ctx.letterSpacing = '0px';

      ctx.fillStyle = P.text;
      ctx.font = `500 26px ${FONT_SERIF}`;
      ctx.fillText(c.title, padX + 26, y + 68);

      const used = drawText(ctx, c.insight, padX + 26, y + 100, {
        maxWidth: cw - 52,
        lineHeight: 30,
        font: `400 19px ${FONT_SANS}`,
        color: P.sub,
        maxLines: 4,
      });
      y += Math.max(h, (used - y) + 20) + 14;
    });
    y += 20;
  }

  /* ---------- 核心价值 ---------- */
  if (report.values?.length) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 19px ${FONT_SANS}`;
    ctx.letterSpacing = '4px';
    ctx.fillText('CORE VALUES · 核心价值排序', padX, y);
    ctx.letterSpacing = '0px';
    y += 48;

    let vx = padX;
    report.values.slice(0, 3).forEach((v, i) => {
      ctx.fillStyle = P.gold;
      ctx.font = `500 34px ${FONT_SERIF}`;
      ctx.fillText(`0${i + 1}`, vx, y);
      ctx.fillStyle = P.text;
      ctx.font = `500 30px ${FONT_SERIF}`;
      ctx.fillText(v.name, vx + 54, y);
      vx += 54 + ctx.measureText(v.name).width + 40;
    });
    y += 56;
  }

  /* ---------- 核心刻度条 ---------- */
  const bars = (report.dimRows || []).slice(0, long ? 8 : 6);
  if (bars.length && y < height - (long ? 420 : 360)) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 19px ${FONT_SANS}`;
    ctx.letterSpacing = '4px';
    ctx.fillText('SIGNATURE AXES · 核心刻度', padX, y);
    ctx.letterSpacing = '0px';
    y += 44;

    const barW = cw - 132;
    bars.forEach((r) => {
      ctx.fillStyle = P.sub;
      ctx.font = `400 21px ${FONT_SANS}`;
      ctx.textAlign = 'left';
      ctx.fillText(r.name, padX, y + 6);

      const bx = padX + 150;
      ctx.fillStyle = P.border;
      ctx.fillRect(bx, y - 1, barW, 2);

      const frac = Math.max(0, Math.min(100, Number(r.score) || 0)) / 100;
      ctx.fillStyle = frac >= 0.5 ? P.gold : P.faint;
      ctx.fillRect(bx, y - 1, barW * frac, 2);

      ctx.textAlign = 'right';
      ctx.fillStyle = P.text;
      ctx.font = `500 22px ${FONT_SERIF}`;
      ctx.fillText(hideScores ? '••' : String(Math.round(r.score)), width - padX, y + 8);

      y += 46;
    });
    y += 20;
  }

  /* ---------- 页脚 ---------- */
  return finishPosterFrame(canvas, ctx, { width, height, padX, P });
}

function computeLightDarkRatio(report) {
  const s = report.scores || {};
  const lightKeys = ['light_humanism', 'light_kant', 'light_faith', 'virtue_humility', 'virtue_charity', 'virtue_kindness', 'virtue_patience', 'virtue_temperance', 'virtue_diligence', 'virtue_chastity'];
  const darkKeys = ['dark_mach', 'dark_narc', 'dark_psycho', 'sin_pride', 'sin_greed', 'sin_envy', 'sin_wrath', 'sin_sloth', 'sin_lust', 'sin_gluttony'];
  const l = lightKeys.map((k) => s[k]).filter(Number.isFinite);
  const d = darkKeys.map((k) => s[k]).filter(Number.isFinite);
  if (!l.length || !d.length) return '—';
  const lm = l.reduce((a, b) => a + b, 0) / l.length;
  const dm = d.reduce((a, b) => a + b, 0) / d.length;
  const sum = lm + dm;
  if (sum <= 0.5) return '光 50% / 暗 50%';
  const lp = Math.round((lm / sum) * 100);
  return `光 ${lp}% / 暗 ${100 - lp}%`;
}

export async function exportPoster(report, { long = false, theme = 'light', nickname = '', privacy = {} } = {}) {
  const w = 1080;
  const h = long ? 2800 : 1920;
  const canvas = await drawPoster(report, { width: w, height: h, theme, long, nickname, privacy });
  return canvasToPngBlob(canvas);
}

/* ------------------------------------------------------------
   HA-7 · 纯本地 SVG 节点光栅化（var(--x) 实值内联，防透明发黑）
   ------------------------------------------------------------ */

function inlineSvgCssVars(raw, cs) {
  return String(raw || '').replace(/var\(\s*(--[\w-]+)(?:\s*,\s*([^)]+))?\)/g, (_m, name, fb) => {
    const val = cs ? cs.getPropertyValue(name).trim() : '';
    return val || (fb ? fb.trim() : '#6E736E');
  });
}

function inlineSvgTree(node, cs) {
  if (!node || node.nodeType !== 1) return;
  const attrs = ['fill', 'stroke', 'color', 'stop-color', 'style'];
  attrs.forEach((a) => {
    const v = node.getAttribute?.(a);
    if (v && v.includes('var(')) {
      node.setAttribute(a, inlineSvgCssVars(v, cs));
    }
  });
  if (node.tagName && node.tagName.toLowerCase() === 'style' && node.textContent?.includes('var(')) {
    node.textContent = inlineSvgCssVars(node.textContent, cs);
  }
  for (const child of Array.from(node.children || [])) {
    inlineSvgTree(child, cs);
  }
}

export async function rasterizeSvgNode(svgEl, { width = 880, height = 560, bg = '' } = {}) {
  if (!svgEl || typeof XMLSerializer === 'undefined' || typeof Image === 'undefined') return null;
  let url = '';
  try {
    const clone = svgEl.cloneNode(true);
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(document.documentElement) : null;
    inlineSvgTree(clone, cs);
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

    const vb = (clone.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const vbW = vb.length === 4 && vb[2] > 0 ? vb[2] : (svgEl.clientWidth || width);
    const vbH = vb.length === 4 && vb[3] > 0 ? vb[3] : (svgEl.clientHeight || height);
    const scale = Math.min(width / vbW, height / vbH);
    const outW = Math.max(1, Math.round(vbW * scale));
    const outH = Math.max(1, Math.round(vbH * scale));
    clone.setAttribute('width', String(outW));
    clone.setAttribute('height', String(outH));

    if (bg) {
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', String(vb.length === 4 ? vb[0] : 0));
      rect.setAttribute('y', String(vb.length === 4 ? vb[1] : 0));
      rect.setAttribute('width', String(vbW));
      rect.setAttribute('height', String(vbH));
      rect.setAttribute('fill', bg);
      clone.insertBefore(rect, clone.firstChild);
    }

    const xml = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    url = URL.createObjectURL(blob);

    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = (err) => reject(err);
      im.src = url;
    });
    URL.revokeObjectURL(url);
    return { img, width: outW, height: outH };
  } catch {
    if (url) { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }
    return null;
  }
}

/* ------------------------------------------------------------
   HA-7 · 单卷真图谱藏书票战报卡（1080 × 1920）
   ------------------------------------------------------------ */

export async function drawVolumePoster(volMeta = {}, {
  typo = null,
  gifts = [],
  shadows = [],
  scores = {},
  dimRows = [],
  svgEl = null,
  width = 1080,
  height = 1920,
  theme = 'light',
  nickname = '',
  privacy = {},
} = {}) {
  const hideName = Boolean(privacy?.hideName);
  const hideScores = Boolean(privacy?.hideScores);
  const { canvas, ctx, P, cw, padX, startY } = createPosterFrame({
    width, height, theme, padX: 84, headerY: 98,
  });
  let y = startY - 8;

  const volNo = String(volMeta.index ?? 0).padStart(2, '0');
  ctx.textAlign = 'left';
  ctx.fillStyle = P.gold;
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.letterSpacing = '4px';
  ctx.fillText(`VOL.${volNo} · ${volMeta.subtitle || 'VOLUME REPORT'}`, padX, y);
  ctx.letterSpacing = '0px';
  y += 50;

  if (nickname && !hideName) {
    ctx.fillStyle = P.sub;
    ctx.font = `400 22px ${FONT_SANS}`;
    ctx.fillText(`— ${nickname} · 《${volMeta.title || ''}》`, padX, y);
    y += 42;
  }

  ctx.fillStyle = P.text;
  ctx.font = `500 54px ${FONT_SERIF}`;
  const headline = typo?.title || volMeta.title || '单卷档案';
  y = drawText(ctx, headline, padX, y, {
    maxWidth: cw,
    lineHeight: 68,
    font: `500 52px ${FONT_SERIF}`,
    color: P.text,
    maxLines: 2,
  });
  y += 10;

  if (typo?.tag) {
    y = drawText(ctx, typo.tag, padX, y, {
      maxWidth: cw,
      lineHeight: 36,
      font: `400 22px ${FONT_SANS}`,
      color: P.sub,
      maxLines: 2,
    });
  }
  y += 26;

  // 真 SVG 图谱嵌入框（光栅化失败自动降级至 Canvas 雷达）
  const chartBoxH = 660;
  roundRect(ctx, padX, y, cw, chartBoxH, 12);
  ctx.fillStyle = P.card;
  ctx.fill();
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  const raster = await rasterizeSvgNode(svgEl, {
    width: cw - 60,
    height: chartBoxH - 60,
    bg: P.card,
  });
  if (raster?.img) {
    const dx = padX + (cw - raster.width) / 2;
    const dy = y + (chartBoxH - raster.height) / 2;
    ctx.drawImage(raster.img, dx, dy, raster.width, raster.height);
  } else {
    const fallbackAxes = (dimRows || [])
      .filter((r) => Number.isFinite(r.score))
      .slice(0, 8)
      .map((r) => ({ label: String(r.name || r.id).slice(0, 4), value: r.score }));
    if (fallbackAxes.length >= 3) {
      drawRadar(ctx, width / 2, y + chartBoxH / 2, 200, fallbackAxes, {
        color: P.gold,
        border: P.border,
        labelColor: P.sub,
        font: `400 20px ${FONT_SANS}`,
        valueFont: `400 18px ${FONT_SERIF}`,
        hideValues: hideScores,
      });
    } else {
      ctx.textAlign = 'center';
      ctx.fillStyle = P.faint;
      ctx.font = `400 22px ${FONT_SANS}`;
      ctx.fillText(`本卷已测 ${Object.values(scores || {}).filter(Number.isFinite).length} 个维度`, width / 2, y + chartBoxH / 2);
      ctx.textAlign = 'left';
    }
  }
  y += chartBoxH + 34;

  // 最亮优势与阴影提醒
  if (gifts.length) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 18px ${FONT_SANS}`;
    ctx.letterSpacing = '3px';
    ctx.fillText('SIGNATURE GIFT · 最亮显影', padX, y);
    ctx.letterSpacing = '0px';
    y += 30;

    gifts.slice(0, 2).forEach((g) => {
      const cardH = 138;
      roundRect(ctx, padX, y, cw, cardH, 8);
      ctx.fillStyle = P.card;
      ctx.fill();
      ctx.strokeStyle = P.border;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = P.virtue;
      ctx.fillRect(padX, y + 18, 3.5, cardH - 36);

      ctx.textAlign = 'left';
      ctx.fillStyle = P.faint;
      ctx.font = `400 17px ${FONT_SANS}`;
      ctx.fillText(`${g.name || ''}${hideScores || !Number.isFinite(g.score) ? '' : ` · ${round(g.score, 0)} 分`}`, padX + 26, y + 36);

      ctx.fillStyle = P.text;
      ctx.font = `500 28px ${FONT_SERIF}`;
      ctx.fillText(g.gift_title || '', padX + 26, y + 74);

      drawText(ctx, g.gift_desc || '', padX + 26, y + 108, {
        maxWidth: cw - 52, lineHeight: 28, font: `400 19px ${FONT_SANS}`, color: P.sub, maxLines: 1,
      });
      y += cardH + 14;
    });
    y += 16;
  }

  if (shadows.length && y < height - 280) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 18px ${FONT_SANS}`;
    ctx.letterSpacing = '3px';
    ctx.fillText('SHADOW REMINDER · 阴影提醒', padX, y);
    ctx.letterSpacing = '0px';
    y += 30;

    const s = shadows[0];
    const cardH = 148;
    roundRect(ctx, padX, y, cw, cardH, 8);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = P.sin;
    ctx.fillRect(padX, y + 18, 3.5, cardH - 36);

    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 17px ${FONT_SANS}`;
    ctx.fillText(`${s.name || ''}${hideScores || !Number.isFinite(s.score) ? '' : ` · ${round(s.score, 0)} 分`}`, padX + 26, y + 36);

    ctx.fillStyle = P.text;
    ctx.font = `500 28px ${FONT_SERIF}`;
    ctx.fillText(s.shadow_title || '', padX + 26, y + 74);

    drawText(ctx, s.alchemy_tip || s.shadow_desc || '', padX + 26, y + 108, {
      maxWidth: cw - 52, lineHeight: 28, font: `400 19px ${FONT_SANS}`, color: P.sub, maxLines: 1,
    });
  }

  return finishPosterFrame(canvas, ctx, { width, height, padX, P });
}

export async function exportVolumePoster(volMeta, opts = {}) {
  const canvas = await drawVolumePoster(volMeta, opts);
  return canvasToPngBlob(canvas);
}

export async function downloadVolumePoster(volMeta, opts = {}) {
  const blob = await exportVolumePoster(volMeta, opts);
  const name = `human-atlas-${volMeta?.volume_id || 'vol'}-${Date.now()}.png`;
  downloadBlob(name, blob);
  return name;
}

/* ------------------------------------------------------------
   战报卡 1：顺境 × 高压双态对比卡（1080 × 1620）
   ------------------------------------------------------------ */

export async function drawDualStatePoster(report, {
  width = 1080,
  height = 1620,
  theme = 'light',
  nickname = '',
  sandbox = null,
  dimMap = {},
  privacy = {},
} = {}) {
  const hideName = Boolean(privacy?.hideName);
  const hideScores = Boolean(privacy?.hideScores);
  const { canvas, ctx, P, cw, padX, startY } = createPosterFrame({
    width, height, theme, padX: 84, headerY: 98,
  });
  let y = startY - 12;

  ctx.textAlign = 'left';
  ctx.fillStyle = P.gold;
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.letterSpacing = '4px';
  ctx.fillText('DUAL-STATE MATRIX · 顺境舒展 × 高压退行', padX, y);
  ctx.letterSpacing = '0px';
  y += 54;

  const arch = report?.archetype?.best;
  const headline = arch?.name || (nickname && !hideName ? `${nickname} 的双态图谱` : '顺境与高压双态');
  ctx.fillStyle = P.text;
  ctx.font = `500 56px ${FONT_SERIF}`;
  ctx.fillText(headline, padX, y);
  y += 40;

  ctx.fillStyle = P.sub;
  ctx.font = `400 22px ${FONT_SANS}`;
  ctx.fillText(
    `${nickname && !hideName ? `${nickname} · ` : ''}${arch?.psych_tag || '同一个性格在高能量与低电量下的两张面孔'}`,
    padX, y,
  );
  y += 42;

  /* ---------- 左右双态对撞主卡 ---------- */
  const colGap = 24;
  const colW = (cw - colGap) / 2;
  const dualH = 330;
  const dual = report?.dual || {};
  const dualCards = [
    {
      x: padX,
      kicker: 'FLOURISH · 顺境舒展态',
      color: P.virtue,
      body: dual.flourish || '完成更多卷宗后将勾勒你的高能量舒展形态。',
    },
    {
      x: padX + colW + colGap,
      kicker: 'DEPLETED · 高压退行态',
      color: P.sin,
      body: dual.underPressure || '完成更多卷宗后将显影你的低电量防御形态。',
    },
  ];

  dualCards.forEach((c) => {
    roundRect(ctx, c.x, y, colW, dualH, 8);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    // 顶部色彩标识线
    roundRect(ctx, c.x, y, colW, 5, 3);
    ctx.fillStyle = c.color;
    ctx.fill();

    ctx.textAlign = 'left';
    ctx.fillStyle = c.color;
    ctx.font = `500 18px ${FONT_SANS}`;
    ctx.letterSpacing = '2.5px';
    ctx.fillText(c.kicker, c.x + 26, y + 46);
    ctx.letterSpacing = '0px';

    drawText(ctx, c.body, c.x + 26, y + 88, {
      maxWidth: colW - 52,
      lineHeight: 36,
      font: `400 22px ${FONT_SANS}`,
      color: P.text,
      maxLines: 6,
    });
  });

  y += dualH + 28;

  /* ---------- 退行触发点 & 刹车处方 ---------- */
  const style = dual.style;
  const styleBoxH = style ? 250 : 120;
  roundRect(ctx, padX, y, cw, styleBoxH, 8);
  ctx.fillStyle = P.card;
  ctx.fill();
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  if (style) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.gold;
    ctx.font = `500 23px ${FONT_SERIF}`;
    ctx.fillText(`高压退行路径 · ${style.name}`, padX + 28, y + 46);

    const wTag = drawBadge(ctx, 'Vol.8 高压剧场', padX + cw - 190, y + 18, {
      color: P.gold, border: P.goldSoft, font: `400 17px ${FONT_SANS}`, padX: 14, height: 32,
    });
    void wTag;

    let sy = y + 92;
    sy = drawText(ctx, `触发点：${style.trigger}`, padX + 28, sy, {
      maxWidth: cw - 56, lineHeight: 32, font: `400 20px ${FONT_SANS}`, color: P.sub, maxLines: 2,
    });
    sy += 8;
    drawText(ctx, `刹车处方：${style.brake}`, padX + 28, sy, {
      maxWidth: cw - 56, lineHeight: 32, font: `400 20px ${FONT_SANS}`, color: P.text, maxLines: 2,
    });
  } else {
    drawText(ctx, '完成 Vol.8「高压剧场」后，这里将显影你专属的高压触发词与现场刹车方案。', padX + 28, y + 52, {
      maxWidth: cw - 56, lineHeight: 34, font: `400 21px ${FONT_SANS}`, color: P.sub, maxLines: 2,
    });
  }

  y += styleBoxH + 34;

  /* ---------- 压力耗竭位移条（常态 → 极度耗竭） ---------- */
  ctx.textAlign = 'left';
  ctx.fillStyle = P.faint;
  ctx.font = `400 18px ${FONT_SANS}`;
  ctx.letterSpacing = '3px';
  ctx.fillText('STRESS SHIFT AT DEPLETED 15% · 低电量最易失衡维度', padX, y);
  ctx.letterSpacing = '0px';
  y += 32;

  const rising = (sandbox?.rising || []).map(([dim, delta]) => ({ dim, delta }));
  const falling = (sandbox?.falling || []).map(([dim, delta]) => ({ dim, delta }));
  const shifts = [...rising.slice(0, 3), ...falling.slice(0, 3)];

  if (shifts.length) {
    shifts.forEach((item) => {
      const label = dimMap?.[item.dim]?.name || item.dim;
      const base = Number(report?.scores?.[item.dim]);
      const dep = Number(sandbox?.scores?.[item.dim]);
      const valid = Number.isFinite(base) && Number.isFinite(dep);
      const isUp = item.delta > 0;
      const tone = isUp ? P.sin : P.virtue;

      roundRect(ctx, padX, y, cw, 62, 6);
      ctx.fillStyle = P.card;
      ctx.fill();
      ctx.strokeStyle = P.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = P.text;
      ctx.font = `500 21px ${FONT_SANS}`;
      ctx.fillText(label, padX + 22, y + 38);

      // 中间水平位移轨（260px）
      const trackX = padX + 340;
      const trackW = 280;
      const trackY = y + 31;
      ctx.fillStyle = P.border;
      ctx.fillRect(trackX, trackY - 2, trackW, 4);

      if (valid) {
        const bx = trackX + (Math.max(0, Math.min(100, base)) / 100) * trackW;
        const dx = trackX + (Math.max(0, Math.min(100, dep)) / 100) * trackW;
        const lo = Math.min(bx, dx);
        const span = Math.max(4, Math.abs(dx - bx));
        ctx.fillStyle = tone;
        ctx.globalAlpha = 0.45;
        ctx.fillRect(lo, trackY - 3, span, 6);
        ctx.globalAlpha = 1;

        ctx.beginPath();
        ctx.arc(bx, trackY, 5, 0, Math.PI * 2);
        ctx.fillStyle = P.faint;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(dx, trackY, 7, 0, Math.PI * 2);
        ctx.fillStyle = tone;
        ctx.fill();
      }

      ctx.textAlign = 'right';
      ctx.fillStyle = tone;
      ctx.font = `500 21px ${FONT_SERIF}`;
      const numText = hideScores
        ? (isUp ? '↑ 显著抬升' : '↓ 显著回落')
        : (valid ? `${Math.round(base)} → ${Math.round(dep)} (${isUp ? '+' : ''}${round(item.delta, 0)})` : `${isUp ? '+' : ''}${round(item.delta, 0)}`);
      ctx.fillText(numText, padX + cw - 22, y + 38);

      y += 74;
    });
  } else {
    roundRect(ctx, padX, y, cw, 110, 8);
    ctx.fillStyle = P.card;
    ctx.fill();
    drawText(ctx, '答完更多核心维度后，这里将画出常态与极度耗竭状态之间位移最剧烈的 6 条性格轨迹。', padX + 24, y + 48, {
      maxWidth: cw - 48, lineHeight: 32, font: `400 20px ${FONT_SANS}`, color: P.sub, maxLines: 2,
    });
  }

  return finishPosterFrame(canvas, ctx, { width, height, padX, P });
}

export async function exportDualStatePoster(report, opts = {}) {
  const canvas = await drawDualStatePoster(report, opts);
  return canvasToPngBlob(canvas);
}

export async function downloadDualStatePoster(report, opts = {}) {
  const blob = await exportDualStatePoster(report, opts);
  const name = `human-atlas-dual-${Date.now()}.png`;
  downloadBlob(name, blob);
  return name;
}

/* ------------------------------------------------------------
   战报卡 2：双人合盘 & 「我以为的 TA」投射对照卡（1080 × 1720）
   ------------------------------------------------------------ */

export async function drawComparePoster(payload, {
  width = 1080,
  height = 1720,
  theme = 'light',
  privacy = {},
} = {}) {
  const hideName = Boolean(privacy?.hideName);
  const hideScores = Boolean(privacy?.hideScores);
  const {
    res = {},
    eco = { list: [] },
    nameA: rawA = '我',
    nameB: rawB = '对方',
    projectionDiffs = null,
    dimMap = {},
    isProjection = false,
  } = payload || {};
  const nameA = hideName ? 'A 方' : rawA;
  const nameB = hideName ? 'B 方' : rawB;

  const { canvas, ctx, P, cw, padX, startY } = createPosterFrame({
    width, height, theme, padX: 84, headerY: 96,
  });
  let y = startY - 14;

  ctx.textAlign = 'left';
  ctx.fillStyle = P.gold;
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.letterSpacing = '4px';
  ctx.fillText(
    isProjection
      ? 'PROJECTION VS REALITY · 「我以为的 TA」投射偏差战报'
      : 'SOUL ALIGNMENT · 双人全息合盘战报',
    padX, y,
  );
  ctx.letterSpacing = '0px';
  y += 46;

  /* ---------- 对阵卡 + 总契合定级 ---------- */
  const heroH = 266;
  roundRect(ctx, padX, y, cw, heroH, 10);
  ctx.fillStyle = P.card;
  ctx.fill();
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 左：双方名字 & 判词
  ctx.textAlign = 'left';
  ctx.fillStyle = P.text;
  ctx.font = `500 36px ${FONT_SERIF}`;
  ctx.fillText(`${nameA}  ×  ${nameB}`, padX + 30, y + 58);

  const grade = res.grade || { id: '—', name: '合盘速写', desc: '' };
  ctx.fillStyle = P.gold;
  ctx.font = `500 24px ${FONT_SERIF}`;
  ctx.fillText(`${grade.name} · ${grade.id} 级`, padX + 30, y + 100);

  drawText(ctx, grade.desc || '只基于双方真正共有的核心维度对比推演。', padX + 30, y + 142, {
    maxWidth: cw - 270,
    lineHeight: 32,
    font: `400 20px ${FONT_SANS}`,
    color: P.sub,
    maxLines: 3,
  });

  // 右：大号总契合度圆盾
  const scoreX = padX + cw - 122;
  const scoreY = y + 114;
  ctx.save();
  ctx.beginPath();
  ctx.arc(scoreX, scoreY, 72, 0, Math.PI * 2);
  ctx.strokeStyle = P.goldSoft;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = P.text;
  ctx.font = `500 52px ${FONT_SERIF}`;
  ctx.fillText(hideScores ? '••' : (Number.isFinite(res.overall) ? `${Math.round(res.overall)}` : '—'), scoreX, scoreY + 12);
  ctx.fillStyle = P.faint;
  ctx.font = `400 17px ${FONT_SANS}`;
  ctx.fillText('契合度 %', scoreX, scoreY + 42);
  ctx.restore();

  y += heroH + 22;

  /* ---------- 四项关键指标 ---------- */
  const metrics = [
    { k: '交汇范围', v: res.isExpressPair ? '极速速写' : `${(res.common || []).length} 卷` },
    { k: '可比维度', v: `${(res.dims || []).length} 维` },
    { k: '价值观共振', v: res.sync ? `${Math.round(res.sync.value)}` : '—' },
    { k: '阴影碰撞', v: `${(res.collisions || []).length} 处` },
  ];
  const mw = cw / 4;
  metrics.forEach((m, i) => {
    const mx = padX + i * mw;
    roundRect(ctx, mx + (i ? 6 : 0), y, mw - (i ? 6 : 6), 90, 6);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 17px ${FONT_SANS}`;
    ctx.fillText(m.k, mx + 22, y + 32);

    ctx.fillStyle = P.text;
    ctx.font = `500 28px ${FONT_SERIF}`;
    ctx.fillText(m.v, mx + 22, y + 70);
  });
  y += 116;

  /* ---------- 主视觉模块：投射模式优先画「投射偏差透视」，常规合盘画「七大生态位排行」 ---------- */
  if (isProjection && projectionDiffs?.length) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 18px ${FONT_SANS}`;
    ctx.letterSpacing = '3px';
    ctx.fillText('PROJECTION GAPS · 你误解 TA 最深的维度 Top 5', padX, y);
    ctx.letterSpacing = '0px';
    y += 26;

    projectionDiffs.slice(0, 5).forEach((d) => {
      const name = dimMap?.[d.dim]?.name || d.dim;
      const absD = Math.round(Math.abs(d.signed));
      const tag = absD < 8 ? '直觉命中' : d.signed > 0 ? `高估 +${absD}` : `低估 -${absD}`;
      const barTone = absD < 8 ? P.virtue : d.signed > 0 ? P.gold : P.sin;

      roundRect(ctx, padX, y, cw, 64, 6);
      ctx.fillStyle = P.card;
      ctx.fill();
      ctx.strokeStyle = P.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = P.text;
      ctx.font = `500 21px ${FONT_SANS}`;
      ctx.fillText(name, padX + 20, y + 39);

      // 双点对照轨（你猜金点 vs 真实红褐点）
      const tx = padX + 310;
      const tw = 290;
      const ty = y + 32;
      ctx.fillStyle = P.border;
      ctx.fillRect(tx, ty - 2, tw, 4);
      const ax = tx + (Math.max(0, Math.min(100, d.a)) / 100) * tw;
      const bx = tx + (Math.max(0, Math.min(100, d.b)) / 100) * tw;
      ctx.fillStyle = barTone;
      ctx.globalAlpha = 0.4;
      ctx.fillRect(Math.min(ax, bx), ty - 3, Math.max(4, Math.abs(bx - ax)), 6);
      ctx.globalAlpha = 1;
      ctx.beginPath(); ctx.arc(ax, ty, 6, 0, Math.PI * 2); ctx.fillStyle = P.gold; ctx.fill();
      ctx.beginPath(); ctx.arc(bx, ty, 6, 0, Math.PI * 2); ctx.fillStyle = P.sin; ctx.fill();

      ctx.textAlign = 'right';
      ctx.fillStyle = barTone;
      ctx.font = `500 20px ${FONT_SERIF}`;
      ctx.fillText(hideScores ? tag : `猜${Math.round(d.a)} / 真${Math.round(d.b)} · ${tag}`, padX + cw - 20, y + 39);

      y += 74;
    });
    y += 14;
  }

  const ecoList = (eco?.list || []).slice(0, isProjection ? 3 : 7);
  if (ecoList.length) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 18px ${FONT_SANS}`;
    ctx.letterSpacing = '3px';
    ctx.fillText(
      isProjection ? 'ECOLOGY FIT · 投射关系生态位前 3' : `RELATIONSHIP ECOLOGIES · ${eco.list.length} 大关系生态位排行`,
      padX, y,
    );
    ctx.letterSpacing = '0px';
    y += 28;

    ecoList.forEach((r, idx) => {
      const best = idx === 0;
      const rowH = isProjection ? 56 : 62;
      roundRect(ctx, padX, y, cw, rowH, 6);
      ctx.fillStyle = P.card;
      ctx.fill();
      ctx.strokeStyle = best ? P.goldSoft : P.border;
      ctx.lineWidth = best ? 1.5 : 1;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = best ? P.gold : P.text;
      ctx.font = `500 21px ${FONT_SERIF}`;
      ctx.fillText(`${best ? '★ ' : ''}${r.name}`, padX + 20, y + (rowH / 2 + 7));

      const barX = padX + 230;
      const barW = 540;
      const barY = y + rowH / 2;
      ctx.fillStyle = P.border;
      ctx.fillRect(barX, barY - 3, barW, 6);
      const frac = Math.max(0, Math.min(100, Number(r.value) || 0)) / 100;
      ctx.fillStyle = best ? P.gold : P.sub;
      ctx.fillRect(barX, barY - 3, barW * frac, 6);

      ctx.textAlign = 'right';
      ctx.fillStyle = best ? P.gold : P.text;
      ctx.font = `500 24px ${FONT_SERIF}`;
      ctx.fillText(hideScores ? '••' : String(Math.round(r.value)), padX + cw - 20, y + (rowH / 2 + 8));

      y += rowH + 10;
    });
    y += 14;
  }

  /* ---------- 底部双栏结论：共振亮点 vs 阴影/最大分叉 ---------- */
  const bottomRemain = height - 132 - y;
  if (bottomRemain >= 190) {
    const bw = (cw - 24) / 2;
    const bh = Math.min(280, bottomRemain);

    const resItems = (res.resonances || []).slice(0, 3).map((r) => `· ${r.title}`);
    if (!resItems.length && res.complement?.golden?.length) {
      res.complement.golden.slice(0, 3).forEach((g) => {
        resItems.push(`· ${dimMap?.[g.dim]?.name || g.dim}（差 ${Math.round(g.diff)}）`);
      });
    }
    if (!resItems.length) resItems.push('· 跨卷共振维度尚未完全解锁');

    const colItems = (res.collisions || []).slice(0, 3).map((c) => `· ${c.title}`);
    if (!colItems.length && res.topGaps?.length) {
      res.topGaps.slice(0, 3).forEach((g) => {
        colItems.push(`· ${dimMap?.[g.dim]?.name || g.dim}（相差 ${Math.round(g.diff)} 分）`);
      });
    }
    if (!colItems.length) colItems.push('· 暂未触发高危冲突闭环');

    [
      { x: padX, title: '同频与互补亮点', color: P.virtue, lines: resItems },
      { x: padX + bw + 24, title: '碰撞预警与最大分叉', color: P.sin, lines: colItems },
    ].forEach((b) => {
      roundRect(ctx, b.x, y, bw, bh, 8);
      ctx.fillStyle = P.card;
      ctx.fill();
      ctx.strokeStyle = P.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = b.color;
      ctx.font = `500 18px ${FONT_SANS}`;
      ctx.letterSpacing = '2px';
      ctx.fillText(b.title, b.x + 22, y + 40);
      ctx.letterSpacing = '0px';

      drawText(ctx, b.lines.join('\n'), b.x + 22, y + 82, {
        maxWidth: bw - 44,
        lineHeight: 36,
        font: `400 20px ${FONT_SANS}`,
        color: P.text,
        maxLines: 5,
      });
    });
  }

  return finishPosterFrame(canvas, ctx, { width, height, padX, P });
}

export async function exportComparePoster(payload, opts = {}) {
  const canvas = await drawComparePoster(payload, opts);
  return canvasToPngBlob(canvas);
}

export async function downloadComparePoster(payload, opts = {}) {
  const blob = await exportComparePoster(payload, opts);
  const tag = payload?.isProjection ? 'projection' : 'compare';
  const name = `human-atlas-${tag}-${Date.now()}.png`;
  downloadBlob(name, blob);
  return name;
}

/* ------------------------------------------------------------
   战报卡 3：极速 28 题 / 10 题切面快诊速写卡（1080 × 1620）
   ------------------------------------------------------------ */

export async function drawExpressPoster(payload, {
  width = 1080,
  height = 1620,
  theme = 'light',
} = {}) {
  const {
    title = '初见微光',
    packId = null,
    nickname = '',
    answered = 0,
    total = 28,
    dimCount = 0,
    maskVal = null,
    gifts = [],
    shadows = [],
    dims = [],
    dimMap = {},
  } = payload || {};

  const { canvas, ctx, P, cw, padX, startY } = createPosterFrame({
    width, height, theme, padX: 84, headerY: 96,
  });
  let y = startY - 14;

  ctx.textAlign = 'left';
  ctx.fillStyle = P.gold;
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.letterSpacing = '4px';
  ctx.fillText(
    packId ? 'MICRO-DIAGNOSTIC · 10 题切面快诊战报' : 'EXPRESS ATLAS · 28 题初见微光速写',
    padX, y,
  );
  ctx.letterSpacing = '0px';
  y += 46;

  /* ---------- 标题主卡 ---------- */
  const heroH = 220;
  roundRect(ctx, padX, y, cw, heroH, 10);
  ctx.fillStyle = P.card;
  ctx.fill();
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = P.text;
  ctx.font = `500 42px ${FONT_SERIF}`;
  ctx.fillText(title, padX + 30, y + 66);

  ctx.fillStyle = P.sub;
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.fillText(
    `${nickname ? `${nickname} · ` : ''}已作答 ${answered}/${total} 题 · 覆盖 ${dimCount} 条心理轴`,
    padX + 30, y + 114,
  );

  drawText(ctx, '这是速写，不是判决书；50 分为人群中性，优先看个人突出峰谷。', padX + 30, y + 158, {
    maxWidth: cw - 240,
    lineHeight: 30,
    font: `400 18px ${FONT_SANS}`,
    color: P.faint,
    maxLines: 2,
  });

  // 右侧：社会面具圆盾
  const sx = padX + cw - 110;
  const sy = y + 110;
  ctx.save();
  ctx.beginPath();
  ctx.arc(sx, sy, 64, 0, Math.PI * 2);
  ctx.strokeStyle = P.goldSoft;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = P.text;
  ctx.font = `500 44px ${FONT_SERIF}`;
  ctx.fillText(Number.isFinite(maskVal) ? String(Math.round(maskVal)) : '—', sx, sy + 10);
  ctx.fillStyle = P.faint;
  ctx.font = `400 16px ${FONT_SANS}`;
  ctx.fillText('社会面具', sx, sy + 38);
  ctx.restore();

  y += heroH + 24;

  /* ---------- 双栏：最亮三处 vs 另一面显影 ---------- */
  const colW = (cw - 24) / 2;
  const colH = 380;
  const cols = [
    {
      x: padX,
      kicker: 'SIGNATURE GIFTS · 最亮的三处',
      accent: P.virtue,
      items: (gifts || []).slice(0, 3).map((g) => ({
        title: g.gift_title || g.name || '—',
        desc: g.gift_desc || '',
        score: Number.isFinite(g.strength) ? Math.round(g.strength) : null,
      })),
    },
    {
      x: padX + colW + 24,
      kicker: 'SHADOW SIGNALS · 同形状的另一面',
      accent: P.sin,
      items: (shadows || []).slice(0, 3).map((s) => ({
        title: s.shadow_title || s.name || '—',
        desc: s.shadow_desc || '',
        score: Number.isFinite(s.strength) ? Math.round(s.strength) : null,
      })),
    },
  ];

  cols.forEach((col) => {
    roundRect(ctx, col.x, y, colW, colH, 10);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = col.accent;
    ctx.font = `500 17px ${FONT_SANS}`;
    ctx.letterSpacing = '2px';
    ctx.fillText(col.kicker, col.x + 24, y + 38);
    ctx.letterSpacing = '0px';

    let iy = y + 76;
    if (!col.items.length) {
      ctx.fillStyle = P.faint;
      ctx.font = `400 19px ${FONT_SANS}`;
      ctx.fillText('暂无显著信号，完成更多题后显影。', col.x + 24, iy);
    } else {
      col.items.forEach((it) => {
        ctx.fillStyle = P.text;
        ctx.font = `500 22px ${FONT_SERIF}`;
        ctx.fillText(it.title, col.x + 24, iy);
        if (it.score !== null) {
          ctx.textAlign = 'right';
          ctx.fillStyle = col.accent;
          ctx.font = `500 20px ${FONT_SERIF}`;
          ctx.fillText(String(it.score), col.x + colW - 24, iy);
          ctx.textAlign = 'left';
        }
        iy = drawText(ctx, it.desc, col.x + 24, iy + 28, {
          maxWidth: colW - 48,
          lineHeight: 26,
          font: `400 17px ${FONT_SANS}`,
          color: P.sub,
          maxLines: 2,
        }) + 18;
      });
    }
  });
  y += colH + 28;

  /* ---------- Top 6 突出维度刻度轨 ---------- */
  ctx.textAlign = 'left';
  ctx.fillStyle = P.faint;
  ctx.font = `400 18px ${FONT_SANS}`;
  ctx.letterSpacing = '3px';
  ctx.fillText('DIMENSION SPECTRUM · 本次突出维度（中线 50 为中性）', padX, y);
  ctx.letterSpacing = '0px';
  y += 28;

  const rankedDims = [...(dims || [])]
    .filter((d) => Number.isFinite(d.score))
    .sort((a, b) => Math.abs(b.score - 50) - Math.abs(a.score - 50))
    .slice(0, 6);

  rankedDims.forEach((d) => {
    const rowH = 74;
    roundRect(ctx, padX, y, cw, rowH, 6);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    const label = dimMap?.[d.id]?.name || d.id;
    ctx.textAlign = 'left';
    ctx.fillStyle = P.text;
    ctx.font = `500 21px ${FONT_SERIF}`;
    ctx.fillText(label, padX + 22, y + 44);

    const bx = padX + 270;
    const bw = 510;
    const by = y + 37;
    const midX = bx + bw * 0.5;
    ctx.fillStyle = P.border;
    ctx.fillRect(bx, by - 3, bw, 6);
    ctx.fillStyle = P.faint;
    ctx.fillRect(midX - 1, by - 10, 2, 20);

    const frac = Math.max(0, Math.min(100, d.score)) / 100;
    const px = bx + bw * frac;
    ctx.fillStyle = d.score >= 50 ? P.gold : P.sin;
    ctx.fillRect(Math.min(midX, px), by - 4, Math.max(4, Math.abs(px - midX)), 8);
    ctx.beginPath();
    ctx.arc(px, by, 7, 0, Math.PI * 2);
    ctx.fill();

    ctx.textAlign = 'right';
    ctx.fillStyle = d.score >= 50 ? P.gold : P.sin;
    ctx.font = `500 25px ${FONT_SERIF}`;
    ctx.fillText(String(Math.round(d.score)), padX + cw - 22, y + 45);
    y += rowH + 12;
  });

  return finishPosterFrame(canvas, ctx, { width, height, padX, P });
}

export async function exportExpressPoster(payload, opts = {}) {
  const canvas = await drawExpressPoster(payload, opts);
  return canvasToPngBlob(canvas);
}

export async function downloadExpressPoster(payload, opts = {}) {
  const blob = await exportExpressPoster(payload, opts);
  const tag = payload?.packId ? `pack-${payload.packId}` : 'express';
  const name = `human-atlas-${tag}-${Date.now()}.png`;
  downloadBlob(name, blob);
  return name;
}

/* ------------------------------------------------------------
   战报卡 4：乔哈里窗印象盲盒四象限战报（1080 × 1620）
   ------------------------------------------------------------ */

export async function drawJohariPoster(payload, {
  width = 1080,
  height = 1620,
  theme = 'light',
} = {}) {
  const {
    title = '乔哈里窗 · 印象盲盒',
    subtitle = '',
    res = { open: [], blind: [], facade: [], unknown: [], agreement: null },
    summary = '',
    divergences = [],
    dimMap = {},
  } = payload || {};

  const { canvas, ctx, P, cw, padX, startY } = createPosterFrame({
    width, height, theme, padX: 84, headerY: 96,
  });
  let y = startY - 14;

  ctx.textAlign = 'left';
  ctx.fillStyle = P.gold;
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.letterSpacing = '4px';
  ctx.fillText('JOHARI WINDOW · 印象盲盒四象限战报', padX, y);
  ctx.letterSpacing = '0px';
  y += 46;

  /* ---------- 顶卡：标题 + 一致度圆盾 ---------- */
  const heroH = 210;
  roundRect(ctx, padX, y, cw, heroH, 10);
  ctx.fillStyle = P.card;
  ctx.fill();
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = P.text;
  ctx.font = `500 36px ${FONT_SERIF}`;
  ctx.fillText(title, padX + 30, y + 66);

  drawText(ctx, subtitle || '自评与他评的对照：公开、盲区、隐藏与未知潜能。', padX + 30, y + 112, {
    maxWidth: cw - 250,
    lineHeight: 30,
    font: `400 19px ${FONT_SANS}`,
    color: P.sub,
    maxLines: 3,
  });

  const sx = padX + cw - 112;
  const sy = y + 105;
  ctx.save();
  ctx.beginPath();
  ctx.arc(sx, sy, 66, 0, Math.PI * 2);
  ctx.strokeStyle = P.goldSoft;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = P.text;
  ctx.font = `500 44px ${FONT_SERIF}`;
  ctx.fillText(Number.isFinite(res.agreement) ? `${Math.round(res.agreement)}%` : '—', sx, sy + 10);
  ctx.fillStyle = P.faint;
  ctx.font = `400 16px ${FONT_SANS}`;
  ctx.fillText('内外一致度', sx, sy + 38);
  ctx.restore();

  y += heroH + 24;

  /* ---------- 2×2 四象限 ---------- */
  const cellW = (cw - 22) / 2;
  const cellH = 385;
  const cells = [
    { no: '01', name: '公开区', sub: '彼此看见的共识', rows: res.open || [], color: P.virtue },
    { no: '02', name: '盲区', sub: '别人看见、自己未察觉', rows: res.blind || [], color: P.sin },
    { no: '03', name: '隐藏区', sub: '内在很强、但藏得较深', rows: res.facade || [], color: P.gold },
    { no: '04', name: '未知潜能区', sub: '双方都尚未触及的留白', rows: res.unknown || [], color: P.faint },
  ];

  cells.forEach((c, idx) => {
    const cx = padX + (idx % 2) * (cellW + 22);
    const cy = y + Math.floor(idx / 2) * (cellH + 22);

    roundRect(ctx, cx, cy, cellW, cellH, 10);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = c.color;
    ctx.font = `500 16px ${FONT_SANS}`;
    ctx.fillText(c.no, cx + 24, cy + 38);

    ctx.fillStyle = P.text;
    ctx.font = `500 26px ${FONT_SERIF}`;
    ctx.fillText(`${c.name}（${c.rows.length}）`, cx + 56, cy + 40);

    ctx.fillStyle = P.faint;
    ctx.font = `400 17px ${FONT_SANS}`;
    ctx.fillText(c.sub, cx + 24, cy + 72);

    hairline(ctx, cx + 24, cy + 88, cx + cellW - 24, P.border);

    let ry = cy + 124;
    if (!c.rows.length) {
      ctx.fillStyle = P.faint;
      ctx.font = `400 18px ${FONT_SANS}`;
      ctx.fillText('这一区目前为空。', cx + 24, ry);
    } else {
      c.rows.slice(0, 6).forEach((r) => {
        ctx.textAlign = 'left';
        ctx.fillStyle = P.text;
        ctx.font = `400 20px ${FONT_SANS}`;
        ctx.fillText(dimMap?.[r.dim]?.name || r.dim, cx + 24, ry);

        ctx.textAlign = 'right';
        ctx.fillStyle = c.color;
        ctx.font = `500 20px ${FONT_SERIF}`;
        ctx.fillText(`${r.self} / ${r.friend}`, cx + cellW - 24, ry);
        ry += 40;
      });
    }
  });

  y += cellH * 2 + 44;

  /* ---------- 底部总结或情境面具分歧 ---------- */
  const remainH = height - 130 - y;
  if (remainH >= 150) {
    roundRect(ctx, padX, y, cw, Math.min(250, remainH), 10);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'left';
    if (divergences && divergences.length) {
      ctx.fillStyle = P.gold;
      ctx.font = `500 18px ${FONT_SANS}`;
      ctx.letterSpacing = '2px';
      ctx.fillText('CONTEXTUAL MASK · 不同好友眼中的最大反差', padX + 26, y + 40);
      ctx.letterSpacing = '0px';
      let dy = y + 80;
      divergences.slice(0, 3).forEach((d) => {
        const line = `· ${dimMap?.[d.dim]?.name || d.dim}（反差 ${d.spread}）：${d.maxBy.name} 眼里 ${d.max} vs ${d.minBy.name} 眼里 ${d.min}`;
        dy = drawText(ctx, line, padX + 26, dy, {
          maxWidth: cw - 52,
          lineHeight: 34,
          font: `400 19px ${FONT_SANS}`,
          color: P.text,
          maxLines: 2,
        }) + 8;
      });
    } else {
      ctx.fillStyle = P.gold;
      ctx.font = `500 18px ${FONT_SANS}`;
      ctx.letterSpacing = '2px';
      ctx.fillText('MIRROR NOTE · 象限解读（格式：自评 / 他评）', padX + 26, y + 40);
      ctx.letterSpacing = '0px';
      drawText(ctx, summary || '这是他人视角下的一个切面，用来看见平时看不见的自己。', padX + 26, y + 84, {
        maxWidth: cw - 52,
        lineHeight: 34,
        font: `400 20px ${FONT_SANS}`,
        color: P.sub,
        maxLines: 4,
      });
    }
  }

  return finishPosterFrame(canvas, ctx, { width, height, padX, P });
}

export async function exportJohariPoster(payload, opts = {}) {
  const canvas = await drawJohariPoster(payload, opts);
  return canvasToPngBlob(canvas);
}

export async function downloadJohariPoster(payload, opts = {}) {
  const blob = await exportJohariPoster(payload, opts);
  const name = `human-atlas-johari-${Date.now()}.png`;
  downloadBlob(name, blob);
  return name;
}

/* ------------------------------------------------------------
   战报卡 5：3–6 人群像星图小队战报（1080 × 1720）
   ------------------------------------------------------------ */

export async function drawSquadPoster(payload, {
  width = 1080,
  height = 1720,
  theme = 'light',
} = {}) {
  const {
    members = [],
    roles = [],
    roleMetaFn = null,
    aff = { matrix: [], best: null, worst: null },
    cov = { gaps: [], strong: [] },
    charter = [],
  } = payload || {};

  const { canvas, ctx, P, cw, padX, startY } = createPosterFrame({
    width, height, theme, padX: 84, headerY: 96,
  });
  let y = startY - 14;

  ctx.textAlign = 'left';
  ctx.fillStyle = P.gold;
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.letterSpacing = '4px';
  ctx.fillText(`SQUAD ATLAS · ${members.length} 人群像星图战报`, padX, y);
  ctx.letterSpacing = '0px';
  y += 46;

  /* ---------- 标题与最合拍/最需留意组合 ---------- */
  const heroH = 186;
  roundRect(ctx, padX, y, cw, heroH, 10);
  ctx.fillStyle = P.card;
  ctx.fill();
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.fillStyle = P.text;
  ctx.font = `500 38px ${FONT_SERIF}`;
  ctx.fillText(`一支 ${members.length} 人队伍的隐形生态`, padX + 30, y + 64);

  const pairLine = aff?.best
    ? `最合拍：${members[aff.best.i]?.name} × ${members[aff.best.j]?.name}（${aff.best.score}）`
      + (aff.worst && aff.worst !== aff.best
        ? `   ·   最需对齐：${members[aff.worst.i]?.name} × ${members[aff.worst.j]?.name}（${aff.worst.score}）`
        : '')
    : '六大隐形角色自动分配与能力覆盖图谱';
  drawText(ctx, pairLine, padX + 30, y + 114, {
    maxWidth: cw - 60,
    lineHeight: 32,
    font: `400 20px ${FONT_SANS}`,
    color: P.gold,
    maxLines: 2,
  });

  y += heroH + 22;

  /* ---------- 小队生态位角色卡（两列） ---------- */
  const cardW = (cw - 20) / 2;
  const cardH = roles.length > 4 ? 132 : 156;
  roles.slice(0, 6).forEach((m, idx) => {
    const cx = padX + (idx % 2) * (cardW + 20);
    const cy = y + Math.floor(idx / 2) * (cardH + 14);
    const meta = typeof roleMetaFn === 'function' ? roleMetaFn(m.role) : null;

    roundRect(ctx, cx, cy, cardW, cardH, 8);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = P.text;
    ctx.font = `500 24px ${FONT_SERIF}`;
    ctx.fillText(m.name, cx + 20, cy + 40);

    ctx.textAlign = 'right';
    ctx.fillStyle = P.gold;
    ctx.font = `500 20px ${FONT_SERIF}`;
    ctx.fillText(`${meta?.name || m.role || '—'} · ${Math.round(m.roleFit || 0)}`, cx + cardW - 20, cy + 40);

    drawText(ctx, meta?.desc || '', cx + 20, cy + 74, {
      maxWidth: cardW - 40,
      lineHeight: 26,
      font: `400 16.5px ${FONT_SANS}`,
      color: P.sub,
      maxLines: roles.length > 4 ? 2 : 3,
    });
  });

  const rowsUsed = Math.ceil(Math.min(roles.length, 6) / 2);
  y += rowsUsed * (cardH + 14) + 14;

  /* ---------- N × N 缘分矩阵 ---------- */
  const n = Math.min(members.length, 6);
  if (n >= 3 && aff?.matrix?.length) {
    ctx.textAlign = 'left';
    ctx.fillStyle = P.faint;
    ctx.font = `400 18px ${FONT_SANS}`;
    ctx.letterSpacing = '3px';
    ctx.fillText('AFFINITY MATRIX · 两两缘分矩阵（克隆上限 81.1 / A 级 ≥75）', padX, y);
    ctx.letterSpacing = '0px';
    y += 24;

    const headW = 136;
    const cellW = (cw - headW) / n;
    const cellH = n <= 4 ? 54 : 46;
    const tblH = cellH * (n + 1);

    roundRect(ctx, padX, y, cw, tblH, 8);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    for (let j = 0; j < n; j += 1) {
      ctx.textAlign = 'center';
      ctx.fillStyle = P.sub;
      ctx.font = `500 17px ${FONT_SANS}`;
      ctx.fillText(String(members[j].name).slice(0, 5), padX + headW + j * cellW + cellW / 2, y + cellH / 2 + 6);
    }

    for (let i = 0; i < n; i += 1) {
      const ry = y + (i + 1) * cellH;
      hairline(ctx, padX, ry, padX + cw, P.border);
      ctx.textAlign = 'left';
      ctx.fillStyle = P.text;
      ctx.font = `500 17px ${FONT_SANS}`;
      ctx.fillText(String(members[i].name).slice(0, 6), padX + 16, ry + cellH / 2 + 6);

      for (let j = 0; j < n; j += 1) {
        const v = aff.matrix[i]?.[j];
        const cx = padX + headW + j * cellW;
        if (i !== j && Number.isFinite(v)) {
          const alpha = Math.max(0.05, Math.min(0.45, ((v - 40) / 45) * 0.45));
          ctx.fillStyle = theme === 'dark' ? `rgba(212,180,123,${alpha})` : `rgba(154,123,69,${alpha})`;
          ctx.fillRect(cx + 3, ry + 3, cellW - 6, cellH - 6);
        }
        ctx.textAlign = 'center';
        ctx.fillStyle = i === j ? P.faint : P.text;
        ctx.font = `500 19px ${FONT_SERIF}`;
        ctx.fillText(Number.isFinite(v) ? String(Math.round(v)) : '—', cx + cellW / 2, ry + cellH / 2 + 6);
      }
    }
    y += tblH + 24;
  }

  /* ---------- 底部双栏：共同短板 vs 小队相处公约 ---------- */
  const remainH = height - 130 - y;
  if (remainH >= 150) {
    const bw = (cw - 22) / 2;
    const bh = Math.min(260, remainH);

    const gapLines = (cov?.gaps || []).length
      ? cov.gaps.slice(0, 4).map((g) => `· ${g.name}（最高 ${g.max} / 均 ${g.avg}）`)
      : ['· 15 条核心能力轴全员均有覆盖，暂无明显结构缺口'];
    const charterLines = (charter || []).slice(0, 2).map((ln) => `· ${ln}`);

    [
      { x: padX, title: '共同短板预警', color: P.sin, lines: gapLines },
      { x: padX + bw + 22, title: '小队相处公约', color: P.virtue, lines: charterLines },
    ].forEach((b) => {
      roundRect(ctx, b.x, y, bw, bh, 8);
      ctx.fillStyle = P.card;
      ctx.fill();
      ctx.strokeStyle = P.border;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.fillStyle = b.color;
      ctx.font = `500 18px ${FONT_SANS}`;
      ctx.letterSpacing = '2px';
      ctx.fillText(b.title, b.x + 22, y + 38);
      ctx.letterSpacing = '0px';

      drawText(ctx, b.lines.join('\n'), b.x + 22, y + 76, {
        maxWidth: bw - 44,
        lineHeight: 30,
        font: `400 17.5px ${FONT_SANS}`,
        color: P.text,
        maxLines: 6,
      });
    });
  }

  return finishPosterFrame(canvas, ctx, { width, height, padX, P });
}

export async function exportSquadPoster(payload, opts = {}) {
  const canvas = await drawSquadPoster(payload, opts);
  return canvasToPngBlob(canvas);
}

export async function downloadSquadPoster(payload, opts = {}) {
  const blob = await exportSquadPoster(payload, opts);
  const name = `human-atlas-squad-${Date.now()}.png`;
  downloadBlob(name, blob);
  return name;
}

/* ------------------------------------------------------------
   战报卡 6：时间胶囊跨期演化战报（1080 × 1620）
   ------------------------------------------------------------ */

export async function drawCapsulePoster(payload, {
  width = 1080,
  height = 1620,
  theme = 'light',
} = {}) {
  const {
    nickname = '',
    past = {},
    now = {},
    diff = { top5: [], meanShift: null, verdict: '', rows: [] },
  } = payload || {};

  const { canvas, ctx, P, cw, padX, startY } = createPosterFrame({
    width, height, theme, padX: 84, headerY: 96,
  });
  let y = startY - 12;

  ctx.textAlign = 'left';
  ctx.fillStyle = P.gold;
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.letterSpacing = '4px';
  ctx.fillText('TIME CAPSULE · 跨期演化档案战报', padX, y);
  ctx.letterSpacing = '0px';
  y += 50;

  ctx.fillStyle = P.text;
  ctx.font = `500 50px ${FONT_SERIF}`;
  ctx.fillText(`${past.tag || past.stamp || '过去'}  →  ${now.tag || now.stamp || '此刻'}`, padX, y);
  y += 38;

  ctx.fillStyle = P.sub;
  ctx.font = `400 20px ${FONT_SANS}`;
  ctx.fillText(
    `${nickname ? `${nickname} · ` : ''}重叠 ${(diff.rows || []).length} 维 · 整体均值漂移 ${Number.isFinite(diff.meanShift) ? `${diff.meanShift > 0 ? '+' : ''}${diff.meanShift}` : '—'}`,
    padX, y,
  );
  y += 42;

  /* ---------- 原型迁徙与面具对照卡 ---------- */
  const heroH = 200;
  roundRect(ctx, padX, y, cw, heroH, 10);
  ctx.fillStyle = P.card;
  ctx.fill();
  ctx.strokeStyle = P.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  const colW = (cw - 60) / 2;
  ctx.fillStyle = P.faint;
  ctx.font = `400 17px ${FONT_SANS}`;
  ctx.fillText(`PAST · ${past.stamp || ''}`, padX + 28, y + 40);
  ctx.fillStyle = P.text;
  ctx.font = `500 30px ${FONT_SERIF}`;
  ctx.fillText(past.archetype || '过往快照', padX + 28, y + 92);
  ctx.fillStyle = P.sub;
  ctx.font = `400 19px ${FONT_SANS}`;
  ctx.fillText(`面具厚度 ${Number.isFinite(past.maskIndex) ? Math.round(past.maskIndex) : '—'} · ${past.completedCount ?? '—'} 卷`, padX + 28, y + 138);

  const rx = padX + cw / 2 + 20;
  ctx.fillStyle = P.gold;
  ctx.font = `400 17px ${FONT_SANS}`;
  ctx.fillText(`NOW · ${now.stamp || '此刻'}`, rx, y + 40);
  ctx.fillStyle = P.text;
  ctx.font = `500 30px ${FONT_SERIF}`;
  ctx.fillText(now.archetype || '此刻档案', rx, y + 92);
  ctx.fillStyle = P.sub;
  ctx.font = `400 19px ${FONT_SANS}`;
  ctx.fillText(`面具厚度 ${Number.isFinite(now.maskIndex) ? Math.round(now.maskIndex) : '—'} · ${now.completedCount ?? '—'} 卷`, rx, y + 138);

  ctx.textAlign = 'center';
  ctx.fillStyle = P.gold;
  ctx.font = `400 34px ${FONT_SERIF}`;
  ctx.fillText('→', padX + cw / 2 - 4, y + 96);
  ctx.textAlign = 'left';
  void colW;

  y += heroH + 34;

  /* ---------- Top 5 漂移条 ---------- */
  ctx.fillStyle = P.faint;
  ctx.font = `400 18px ${FONT_SANS}`;
  ctx.letterSpacing = '3px';
  ctx.fillText('TOP DRIFT · 变化最剧烈的五条心理轴', padX, y);
  ctx.letterSpacing = '0px';
  y += 30;

  (diff.top5 || []).slice(0, 5).forEach((r) => {
    const rowH = 82;
    roundRect(ctx, padX, y, cw, rowH, 8);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    const isUp = r.delta > 0;
    const tone = r.delta === 0 ? P.faint : isUp ? P.gold : P.virtue;

    ctx.textAlign = 'left';
    ctx.fillStyle = P.text;
    ctx.font = `500 22px ${FONT_SERIF}`;
    ctx.fillText(r.name || r.id, padX + 24, y + 48);

    const tx = padX + 320;
    const tw = 310;
    const ty = y + 41;
    ctx.fillStyle = P.border;
    ctx.fillRect(tx, ty - 2, tw, 4);
    const px = tx + (Math.max(0, Math.min(100, Number(r.past) || 0)) / 100) * tw;
    const nx = tx + (Math.max(0, Math.min(100, Number(r.now) || 0)) / 100) * tw;
    ctx.fillStyle = tone;
    ctx.globalAlpha = 0.45;
    ctx.fillRect(Math.min(px, nx), ty - 3, Math.max(4, Math.abs(nx - px)), 6);
    ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.arc(px, ty, 5.5, 0, Math.PI * 2); ctx.fillStyle = P.faint; ctx.fill();
    ctx.beginPath(); ctx.arc(nx, ty, 7.5, 0, Math.PI * 2); ctx.fillStyle = tone; ctx.fill();

    ctx.textAlign = 'right';
    ctx.fillStyle = tone;
    ctx.font = `500 22px ${FONT_SERIF}`;
    ctx.fillText(`${Math.round(r.past)} → ${Math.round(r.now)} (${r.delta > 0 ? '+' : ''}${r.delta})`, padX + cw - 24, y + 48);
    y += rowH + 14;
  });

  y += 20;
  /* ---------- 演化结语 ---------- */
  const remainH = height - 140 - y;
  if (remainH >= 150) {
    roundRect(ctx, padX, y, cw, Math.min(260, remainH), 10);
    ctx.fillStyle = P.card;
    ctx.fill();
    ctx.strokeStyle = P.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = P.gold;
    ctx.font = `500 18px ${FONT_SANS}`;
    ctx.letterSpacing = '2px';
    ctx.fillText('EVOLUTION NOTE · 演化结语', padX + 26, y + 42);
    ctx.letterSpacing = '0px';
    drawText(ctx, diff.verdict || '每次封存，都是一份诚实的时间坐标。', padX + 26, y + 86, {
      maxWidth: cw - 52,
      lineHeight: 38,
      font: `400 22px ${FONT_SERIF}`,
      color: P.text,
      maxLines: 4,
    });
  }

  return finishPosterFrame(canvas, ctx, { width, height, padX, P });
}

export async function exportCapsulePoster(payload, opts = {}) {
  const canvas = await drawCapsulePoster(payload, opts);
  return canvasToPngBlob(canvas);
}

export async function downloadCapsulePoster(payload, opts = {}) {
  const blob = await exportCapsulePoster(payload, opts);
  const name = `human-atlas-capsule-${Date.now()}.png`;
  downloadBlob(name, blob);
  return name;
}

/* ------------------------------------------------------------
   Markdown
   ------------------------------------------------------------ */

export function buildMarkdown(report, { nickname = '', experiments = [], timeline = [], notes = {}, volumes = {}, crossRules = [] } = {}) {
  const L = [];
  const arch = report.archetype?.best;
  const date = formatDate(Date.now());

  L.push(`# 人性全息图谱 · ${nickname || '未署名'}`);
  L.push('');
  L.push(`> 生成于 ${date} · 已完成 ${(report.completed || []).length}/${report.totalVolumes ?? 16} 卷 · 纯前端本地运算`);
  L.push('');

  if (arch) {
    L.push(`## ${arch.name}`);
    L.push('');
    L.push(`*${arch.latin}*`);
    L.push('');
    L.push(arch.verdict);
    L.push('');
    L.push(`关键词：${(arch.keywords || []).join(' · ')}`);
    L.push('');
  }

  L.push('## 核心仪表');
  L.push('');
  L.push('| 指标 | 数值 |');
  L.push('| --- | --- |');
  L.push(`| 光暗能量比 | ${computeLightDarkRatio(report)} |`);
  L.push(`| 社会面具厚度 | ${Number.isFinite(report.mask?.value) ? Math.round(report.mask.value) : '—'} |`);
  L.push(`| 完成卷宗 | ${(report.completed || []).length}/${report.totalVolumes ?? 16} |`);
  L.push('');

  if (report.values?.length) {
    L.push('## 核心价值排序');
    L.push('');
    report.values.forEach((v, i) => L.push(`${i + 1}. **${v.name}** — ${v.desc}`));
    L.push('');
  }

  if (report.gifts?.length) {
    L.push('## 王牌天赋');
    L.push('');
    report.gifts.forEach((g) => {
      L.push(`### ${g.gift_title}`);
      L.push('');
      L.push(`*维度：${g.name} · ${g.score}（${g.tier.name}）*`);
      L.push('');
      L.push(g.gift_desc);
      L.push('');
    });
  }

  if (report.shadows?.length) {
    L.push('## 阴影预警');
    L.push('');
    report.shadows.forEach((s) => {
      L.push(`### ${s.shadow_title}`);
      L.push('');
      L.push(`*维度：${s.name} · ${s.score}*`);
      L.push('');
      L.push(s.shadow_desc);
      L.push('');
      L.push(`**炼金处方：** ${s.alchemy_tip}`);
      L.push('');
    });
  }

  if (report.cross?.length) {
    L.push('## 跨卷读心');
    L.push('');
    report.cross.forEach((c) => {
      L.push(`### ${c.title} · ${c.tag}`);
      L.push('');
      L.push(c.insight);
      L.push('');
      L.push(`**行动建议：** ${c.advice}`);
      L.push('');
    });
  }

  if (report.dual) {
    L.push('## 顺境与高压双态');
    L.push('');
    L.push(`**顺境舒展态：** ${report.dual.flourish}`);
    L.push('');
    L.push(`**高压退行态：** ${report.dual.underPressure}`);
    L.push('');
    if (report.dual.style) {
      L.push(`**触发点：** ${report.dual.style.trigger}`);
      L.push('');
      L.push(`**刹车处方：** ${report.dual.style.brake}`);
      L.push('');
    }
  }

  if (report.manual) {
    L.push('## 人生使用说明书');
    L.push('');
    if (report.manual.occupation?.length) {
      L.push('### 最佳生态位');
      report.manual.occupation.forEach((t) => L.push(`- ${t}`));
      L.push('');
    }
    if (report.manual.partner?.length) {
      L.push('### 灵魂同频画像');
      report.manual.partner.forEach((t) => L.push(`- ${t}`));
      L.push('');
    }
    if (report.manual.toxic?.length) {
      L.push('### 绝对避雷');
      report.manual.toxic.forEach((t) => L.push(`- ${t}`));
      L.push('');
    }
    if (report.manual.actions?.length) {
      L.push('### 行动处方');
      report.manual.actions.forEach((t) => L.push(`- ${t}`));
      L.push('');
    }
  }

  if (report.dimRows?.length) {
    L.push('## 维度明细');
    L.push('');
    L.push('| 维度 | 分数 | 档位 |');
    L.push('| --- | --- | --- |');
    report.dimRows.forEach((r) => {
      L.push(`| ${r.name} | ${r.score} | ${r.tier.name} |`);
    });
    L.push('');
  }

  if (Array.isArray(experiments) && experiments.length) {
    L.push('## 我的炼金微实验');
    L.push('');
    const stMap = { active: '进行中', kept: '有效 ✓', revised: '踩坑重写' };
    experiments.forEach((ex, i) => {
      L.push(`${i + 1}. **[${stMap[ex.status] || '进行中'}] ${ex.title}**（来源：${ex.source || '报告'}）`);
      L.push(`   - 行动：${ex.tip}`);
      if (ex.note) L.push(`   - 观察笔记：${ex.note}`);
    });
    L.push('');
  }

  if (Array.isArray(timeline) && timeline.length) {
    L.push('## 时间胶囊快照摘要');
    L.push('');
    L.push('| 标签 | 年月 | 完成卷数 | 面具厚度 | 主原型 |');
    L.push('| --- | --- | --- | --- | --- |');
    timeline.forEach((t) => {
      L.push(`| ${t.tag || '—'} | ${t.stamp || '—'} | ${t.completedCount ?? '—'} | ${Number.isFinite(t.maskIndex) ? Math.round(t.maskIndex) : '—'} | ${t.archetype || '—'} |`);
    });
    L.push('');
  }

  const noteEntries = notes && typeof notes === 'object'
    ? Object.entries(notes).filter(([, v]) => typeof v === 'string' && v.trim())
    : [];
  if (noteEntries.length) {
    L.push('## 馆员私人手记');
    L.push('');
    noteEntries.forEach(([key, val]) => {
      let heading = key;
      if (key.startsWith('vol:')) {
        const vid = key.slice(4);
        const vMeta = volumes?.[vid];
        heading = vMeta ? `Vol.${vMeta.index}《${vMeta.title}》` : vid;
      } else if (key.startsWith('rule:')) {
        const rid = key.slice(5);
        const rMeta = (crossRules || []).find((r) => r.id === rid)
          || (report.cross || []).find((r) => r.id === rid);
        heading = rMeta ? `跨卷规则 · ${rMeta.title}（${rid}）` : rid;
      }
      L.push(`### ${heading}`);
      L.push('');
      L.push(val.trim());
      L.push('');
    });
  }

  L.push('---');
  L.push('');
  L.push('*本报告由 The Human Atlas 于本地浏览器生成。所有原始作答均未离开你的设备。*');

  return L.join('\n');
}

/* ------------------------------------------------------------
   导出动作
   ------------------------------------------------------------ */

export async function downloadPoster(report, { long = false, theme = 'light', nickname = '', privacy = {} } = {}) {
  const blob = await exportPoster(report, { long, theme, nickname, privacy });
  const name = `human-atlas-${long ? 'full' : 'card'}-${Date.now()}.png`;
  downloadBlob(name, blob);
  return name;
}

export function downloadMarkdown(report, opts = {}) {
  const md = buildMarkdown(report, opts);
  const name = `human-atlas-${Date.now()}.md`;
  downloadText(name, md, 'text/markdown;charset=utf-8');
  return name;
}

export async function copyMarkdown(report, opts = {}) {
  const md = buildMarkdown(report, opts);
  const ok = await copyText(md);
  if (ok) toast('Markdown 报告已复制');
  else toast('复制失败，请改用下载');
  return ok;
}

/* ------------------------------------------------------------
   AI 深度精读密文（由 dossierCore.js 共享编译）
   把全维得分、Z 尖峰、面具三分量、以及「耗时最久 / 改选最多」的
   犹豫题原文与选项，拼成一段可直接粘给任意大模型的分析师 Prompt。
   ------------------------------------------------------------ */

/**
 * @param {Object} report   buildHolographicReport() 的产物（可带 dimRows）
 * @param {Object} opt      { nickname, answersByVolume, telemetry, volumes, mask, topValues }
 * @returns {string}
 */
export function buildAIPrompt(report, opt = {}) {
  return buildStructuredPrompt(report, opt);
}

export async function copyAIPrompt(report, opt = {}) {
  const text = buildAIPrompt(report, opt);
  const ok = await copyText(text);
  toast(ok ? 'AI 精读密文已复制，粘给任意大模型即可' : '复制失败，请改用下载');
  return ok;
}
