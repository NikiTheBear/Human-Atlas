/* ============================================================
   LabView.js — 个人深度实验室（Phase 3 的三个模块）
   · sandboxSection   压力变形沙盒（交互滑杆 + 实时形变雷达）
   · parliamentSection 内在议会（双声部对话）
   · timelineSection   时间胶囊（双层对照 + 变化 Top 5）
   ============================================================ */

import { el, round, toast, copyText, formatDateShort } from '../core/utils.js';
import { radarSvg } from '../viz/radarSvg.js';
import { timelineCurveSvg } from '../viz/timelineCurveSvg.js';
import { telemetryScatterSvg } from '../viz/telemetryScatterSvg.js';
import {
  pressureSandbox, stageOf, ENERGY_STAGES, innerParliament, timelineDiff,
  simulateStressImpact, PARLIAMENT_PAIRS,
} from '../core/lab.js';
import {
  extractTelemetryScatter, extractMirrorPairs, buildCapsulePrompt,
} from '../core/dossierCore.js';
import {
  decodeSoulCode, loadMeta, saveTimelineSnapshot, importCodeToTimeline,
  removeTimelineSnapshot, loadExperiments, upsertExperiment,
} from '../core/storage.js';
import { downloadCapsulePoster } from './Exporter.js';

/**
 * 全局统一「+ 收入实验本」胶囊按钮（防重复、不触发父卡翻转）。
 */
export function makeExperimentBtn({ source = '报告', title = '', tip = '', onChanged = null } = {}) {
  const cleanTip = String(tip || '').trim();
  const isSaved = () => loadExperiments().some((x) => x && String(x.tip || '').trim() === cleanTip);
  const btn = el('button', {
    type: 'button',
    class: `exp-add-btn${isSaved() ? ' is-saved' : ''}`,
    text: isSaved() ? '✓ 已在实验本' : '+ 收入实验本',
    onclick: (e) => {
      e.stopPropagation();
      if (!cleanTip) return;
      const r = upsertExperiment({ source, title: title || source, tip: cleanTip });
      if (!r.ok) { toast(r.error || '添加失败'); return; }
      btn.classList.add('is-saved');
      btn.textContent = '✓ 已在实验本';
      toast(r.duplicate ? '该处方已在实验本中' : '已收入 30 天炼金实验本');
      onChanged?.();
      window.dispatchEvent(new CustomEvent('ha:experiments-updated'));
    },
  });
  return btn;
}

/* ------------------------------------------------------------
   小工具
   ------------------------------------------------------------ */

const labHead = (no, title, hint) => el('div', { class: 'rsec__head' }, [
  el('span', { class: 'rsec__no', text: no }),
  el('h2', { text: title }),
  hint ? el('p', { text: hint }) : null,
]);

/* ------------------------------------------------------------
   雷达共用：挑一组有信息量的维度
   ------------------------------------------------------------ */

const RADAR_PICKS = [
  ['sin_pride', '自尊'],
  ['virtue_humility', '谦逊'],
  ['mot_autonomy', '自主'],
  ['mot_security', '安全'],
  ['big5_order', '秩序'],
  ['hsp_sensory', '敏感'],
  ['big5_assert', '表达'],
  ['light_kant', '原则'],
  ['dark_mach', '谋略'],
  ['att_anxiety', '焦虑'],
];

function pickAxes(scores, max = 8) {
  const out = [];
  for (const [id, label] of RADAR_PICKS) {
    if (Number.isFinite(scores?.[id])) out.push({ id, label, value: scores[id] });
    if (out.length >= max) break;
  }
  if (out.length < 3) return [];
  return out;
}

/* ============================================================
   1 · 压力变形沙盒
   ============================================================ */

export function sandboxSection({ scores, colors, DATA = null, completedVolumes = [], mask = null }) {
  const axes = pickAxes(scores);
  if (axes.length < 3) return null;

  const sec = el('section', { class: 'rsec', id: 'r-sandbox' });

  sec.appendChild(labHead('05', '压力变形沙盒', '拖动滑杆，看同一套特质在不同电量下会长成什么形状'));

  /* ---- 说明 ---- */
  sec.appendChild(el('p', {
    class: 'sandbox__lead',
    text: '下面这张雷达会随滑杆实时变形。往左是耗竭，暗面维度会涨、明面维度会退；往右是充沛，反过来。'
      + '它不是预测，是一个可解释的线性模型：满偏移最多移动 16 分。',
  }));

  /* ---- 滑杆 + 舞台 ---- */
  const stageBox = el('div', { class: 'sandbox' });
  sec.appendChild(stageBox);

  const control = el('div', { class: 'sandbox__control' });

  const valueTag = el('div', { class: 'sandbox__value' });
  const sliderWrap = el('div', { class: 'sandbox__slider' });

  const input = el('input', {
    type: 'range',
    min: '0',
    max: '100',
    step: '1',
    value: '50',
    class: 'sandbox__range',
    'aria-label': '内在能量模拟',
  });
  sliderWrap.appendChild(input);

  /* 刻度牌必须与滑杆同向：0 在左 = 极度耗竭，100 在右 = 充沛顺境。
     ENERGY_STAGES 本身已按 电量从低到高 排列，直接用即可，不要再 reverse。 */
  const ticks = el('div', { class: 'sandbox__ticks' });
  ENERGY_STAGES.forEach((st) => {
    ticks.appendChild(el('span', {
      class: 'sandbox__tick',
      text: st.name,
    }));
  });
  sliderWrap.appendChild(ticks);

  control.appendChild(valueTag);
  control.appendChild(sliderWrap);

  const stageCard = el('div', { class: 'sandbox__stage' });
  control.appendChild(stageCard);

  stageBox.appendChild(control);

  const canvas = el('div', { class: 'sandbox__canvas' });
  stageBox.appendChild(canvas);

  const deltaList = el('div', { class: 'sandbox__delta' });
  stageBox.appendChild(deltaList);

  const chainBox = el('div', { class: 'sandbox__chain', id: 'sandbox-chain' });
  stageBox.appendChild(chainBox);

  /* ---- 渲染 ---- */
  let chainTimer = 0;

  function renderChain(energy) {
    chainBox.innerHTML = '';
    const impact = simulateStressImpact(scores, energy, DATA || {}, {
      completedVolumes,
      mask: typeof mask === 'number' ? mask : mask?.value ?? null,
    });
    const isBase = Math.abs(energy - 50) < 0.5;
    const isLow = energy < 50;

    const leftCol = el('div', { class: 'sandbox-chain__col' });
    leftCol.appendChild(el('div', { class: 'sandbox-chain__h', text: '新亮灯 / 消退的跨卷规则' }));
    if (completedVolumes.length < 3) {
      leftCol.appendChild(el('p', {
        class: 'sandbox__hint',
        text: '完成 3 卷后解锁跨卷规则联动，当前仅展示议会与维度位移。',
      }));
    } else if (isBase || (!impact.addedRules.length && !impact.clearedRules.length)) {
      leftCol.appendChild(el('p', {
        class: 'sandbox__hint',
        text: isBase ? '常态 50 基准下无新增变化，向左右拖动滑杆触发连锁推演。' : '当前电量未引起跨卷规则阈值翻转。',
      }));
    } else {
      impact.addedRules.slice(0, 4).forEach((r) => {
        leftCol.appendChild(el('div', { class: 'sandbox-chain__item is-added' }, [
          el('span', { class: 'sandbox-chain__badge', text: isLow ? '耗竭激活' : '充沛激活' }),
          el('b', { text: r.title }),
          el('span', { class: 'sandbox-chain__tag', text: r.tag || '' }),
        ]));
      });
      impact.clearedRules.slice(0, 4).forEach((r) => {
        leftCol.appendChild(el('div', { class: 'sandbox-chain__item is-cleared' }, [
          el('span', { class: 'sandbox-chain__badge', text: isLow ? '低电消退' : '充沛消解' }),
          el('b', { text: r.title }),
          el('span', { class: 'sandbox-chain__tag', text: r.tag || '' }),
        ]));
      });
    }

    const rightCol = el('div', { class: 'sandbox-chain__col' });
    rightCol.appendChild(el('div', { class: 'sandbox-chain__h', text: '议会张力迁移' }));
    if (isBase || !impact.addedParliament.length) {
      rightCol.appendChild(el('p', {
        class: 'sandbox__hint',
        text: isBase ? '暂无新增议会席位突破阈值。' : '当前电量下未触发新的内在议会争吵席位。',
      }));
    } else {
      impact.addedParliament.slice(0, 3).forEach((p) => {
        const det = el('details', { class: 'sandbox-parl-item' }, [
          el('summary', {}, [
            el('span', { class: 'sandbox-chain__badge is-warn', text: '新爆表' }),
            el('b', { text: p.title }),
            el('span', { class: 'sandbox-chain__tag', text: `张力 ${p.intensity}` }),
          ]),
          el('div', { class: 'sandbox-parl-item__body' }, [
            el('p', { text: `A（${p.aScore}）：${p.voiceA}` }),
            el('p', { text: `B（${p.bScore}）：${p.voiceB}` }),
            el('p', { class: 'sandbox-parl-item__tip', text: `处方：${p.tip}` }),
          ]),
        ]);
        rightCol.appendChild(det);
      });
    }

    chainBox.appendChild(el('div', { class: 'sandbox-chain__title', text: '电量引发的结构连锁反应' }));
    chainBox.appendChild(el('div', { class: 'sandbox-chain__grid' }, [leftCol, rightCol]));
  }

  function render(energy, immediateChain = false) {
    const sim = pressureSandbox(scores, energy);
    const stage = stageOf(energy);

    valueTag.innerHTML = '';
    valueTag.appendChild(el('b', { text: String(Math.round(energy)) }));
    valueTag.appendChild(el('i', { text: stage.name }));

    stageCard.innerHTML = '';
    stageCard.appendChild(el('h4', { text: stage.headline }));
    stageCard.appendChild(el('p', { text: stage.body }));

    canvas.innerHTML = '';
    const simAxes = axes.map((a) => ({
      ...a,
      value: Number.isFinite(sim.scores[a.id]) ? sim.scores[a.id] : a.value,
    }));

    canvas.appendChild(radarSvg(simAxes, {
      width: 480,
      colorText: colors.text,
      colorMuted: colors.muted,
      colorBorder: colors.border,
      bg: colors.card,
      series: [
        {
          name: '日常常态',
          values: axes.map((a) => a.value),
          color: colors.faint,
          dashed: true,
          fillOpacity: 0.03,
          width: 1.1,
        },
        {
          name: stage.name,
          values: simAxes.map((a) => a.value),
          color: energy < 45 ? colors.sin : energy > 60 ? colors.virtue : colors.gold,
          fillOpacity: 0.14,
        },
      ],
      showValues: false,
      labelSize: 10.5,
      ariaLabel: '压力变形沙盒雷达',
    }));

    deltaList.innerHTML = '';
    const moved = [...sim.rising, ...sim.falling]
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .slice(0, 6);

    if (!moved.length) {
      deltaList.appendChild(el('p', {
        class: 'sandbox__hint',
        text: '这就是你的日常常态，没有偏移。',
      }));
    } else {
      moved.forEach(([dim, d]) => {
        deltaList.appendChild(el('div', {
          class: `sandbox__chip is-${d > 0 ? 'up' : 'down'}`,
        }, [
          el('span', { text: colors.dimName(dim) }),
          el('b', { text: `${d > 0 ? '+' : ''}${round(d, 1)}` }),
        ]));
      });
    }

    /* 耗竭态的红色警示 */
    const warnBox = sec.querySelector('.sandbox__warn');
    if (warnBox) warnBox.remove();

    if (sim.warnings.length && energy < 42) {
      const w = el('div', { class: 'sandbox__warn' });
      w.appendChild(el('b', { text: '此刻最需要拉响的刹车' }));
      sim.warnings.forEach((x) => {
        w.appendChild(el('p', {
          text: `${colors.dimName(x.dim)} 被推到 ${x.value}——这个高度通常是耗竭带来的，不是你本来的样子。`,
        }));
      });
      stageBox.appendChild(w);
    }

    clearTimeout(chainTimer);
    if (immediateChain) renderChain(energy);
    else chainTimer = setTimeout(() => renderChain(energy), 60);
  }

  input.addEventListener('input', () => render(Number(input.value)));

  /* 三档快捷按钮 */
  const presets = el('div', { class: 'sandbox__presets' });
  [
    ['充沛顺境', 88],
    ['日常常态', 50],
    ['极度耗竭', 12],
  ].forEach(([label, v]) => {
    presets.appendChild(el('button', {
      class: 'btn btn--sm',
      type: 'button',
      text: label,
      onclick: () => {
        input.value = String(v);
        render(v, true);
      },
    }));
  });
  stageBox.appendChild(presets);

  render(Number(input.value), true);
  return sec;
}

/* ============================================================
   2 · 内在议会
   ============================================================ */

function buildParliamentCard(p, idx, isBorderline = false) {
  const card = el('div', { class: `parliament${isBorderline ? ' is-borderline' : ''}` });

  card.appendChild(el('div', { class: 'parliament__top' }, [
    el('span', { class: 'parliament__no', text: isBorderline ? '边缘' : String(idx + 1).padStart(2, '0') }),
    el('h3', { text: p.title }),
    el('span', { class: 'parliament__intensity', text: isBorderline ? `潜伏张力 ${p.intensity}` : `张力 ${p.intensity}` }),
  ]));

  const voices = el('div', { class: 'parliament__voices' });
  voices.appendChild(el('div', { class: 'voice voice--a' }, [
    el('div', { class: 'voice__head' }, [
      el('span', { class: 'voice__dot' }),
      el('span', { class: 'voice__score', text: String(p.aScore) }),
    ]),
    el('p', { class: 'voice__text', text: p.voiceA }),
  ]));
  voices.appendChild(el('div', { class: 'voice voice--b' }, [
    el('div', { class: 'voice__head' }, [
      el('span', { class: 'voice__dot' }),
      el('span', { class: 'voice__score', text: String(p.bScore) }),
    ]),
    el('p', { class: 'voice__text', text: p.voiceB }),
  ]));
  card.appendChild(voices);

  card.appendChild(el('div', { class: 'parliament__verdict' }, [
    el('b', { text: '议会调解' }),
    el('p', { text: p.verdict }),
  ]));

  card.appendChild(el('div', { class: 'parliament__tip' }, [
    el('div', { class: 'parliament__tip-head' }, [
      el('b', { text: '可执行' }),
      makeExperimentBtn({ source: '内在议会', title: p.title, tip: p.tip }),
    ]),
    el('p', { text: p.tip }),
  ]));
  return card;
}

export function parliamentSection({ scores }) {
  const allTriggered = innerParliament(scores, PARLIAMENT_PAIRS.length, { includeBorderline: false });
  const borderline = allTriggered.borderline || [];
  if (!allTriggered.length) return null;

  const sec = el('section', { class: 'rsec', id: 'r-parliament' });

  sec.appendChild(labHead('06', '内在议会', '同时偏高、却在互相拉扯的那几组驱动力'));

  sec.appendChild(el('p', {
    class: 'sandbox__lead',
    text: '下面每一组，都是你身上两股同时为真的力量。它们不是你不够坚定，是两件事对你都很重要。',
  }));

  allTriggered.slice(0, 3).forEach((p, idx) => {
    sec.appendChild(buildParliamentCard(p, idx, false));
  });

  const restTriggered = allTriggered.slice(3);
  if (restTriggered.length || borderline.length) {
    const moreWrap = el('div', { class: 'parliament-more', style: { display: 'none' } });
    restTriggered.forEach((p, i) => moreWrap.appendChild(buildParliamentCard(p, i + 3, false)));
    if (borderline.length) {
      moreWrap.appendChild(el('div', {
        class: 'parliament-more__label',
        text: `边缘潜伏席位（双侧 ≥52 未达主阈值 · ${borderline.length} 席）`,
      }));
      borderline.forEach((p, i) => moreWrap.appendChild(buildParliamentCard(p, i, true)));
    }
    const labelClosed = restTriggered.length
      ? `展开其余 ${restTriggered.length} 席已触发对话${borderline.length ? ` / ${borderline.length} 席边缘潜伏` : ''} ▾`
      : `查看 ${borderline.length} 席边缘潜伏席位 ▾`;
    const toggleBtn = el('button', {
      type: 'button',
      class: 'btn btn--sm btn--ghost parliament-more__btn',
      text: labelClosed,
      onclick: () => {
        const open = moreWrap.style.display === 'none';
        moreWrap.style.display = open ? 'block' : 'none';
        toggleBtn.textContent = open ? '收起其余议会席位 ▴' : labelClosed;
      },
    });
    sec.appendChild(toggleBtn);
    sec.appendChild(moreWrap);
  }

  return sec;
}

/* ============================================================
   3 · 时间胶囊
   ============================================================ */

function tlLightPct(sc = {}) {
  const lightKeys = ['light_humanism', 'light_kant', 'light_faith', 'virtue_humility', 'virtue_charity', 'virtue_kindness', 'virtue_patience', 'virtue_temperance', 'virtue_diligence', 'virtue_chastity'];
  const darkKeys = ['dark_mach', 'dark_narc', 'dark_psycho', 'sin_pride', 'sin_greed', 'sin_envy', 'sin_wrath', 'sin_sloth', 'sin_lust', 'sin_gluttony'];
  const l = lightKeys.map((k) => sc[k]).filter(Number.isFinite);
  const d = darkKeys.map((k) => sc[k]).filter(Number.isFinite);
  if (!l.length || !d.length) return null;
  const lm = l.reduce((a, b) => a + b, 0) / l.length;
  const dm = d.reduce((a, b) => a + b, 0) / d.length;
  return (lm + dm) > 0.5 ? round((lm / (lm + dm)) * 100, 1) : 50;
}

export function timelineSection({ state, scores, colors, dimMap, dimOrder = [], archetype = '', maskValue = null, nickname = '' }) {
  const sec = el('section', { class: 'rsec', id: 'r-timeline' });

  sec.appendChild(labHead('07', '时间胶囊', '主动封存多期快照，追踪你的演化折线与原型迁徙'));

  const order = dimOrder.length ? dimOrder : (state.__dimOrder || Object.keys(dimMap || {}));
  const nowStamp = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  })();

  const body = el('div', { class: 'timeline' });
  const curveModes = [
    { id: 'top5', label: '变化 Top 5 维度' },
    { id: 'mask', label: '面具厚度 M 走势' },
    { id: 'lightDark', label: '光暗能量比走势' },
    { id: 'custom', label: '自定义关注轴' },
  ];
  let curveMode = 'top5';
  let customDims = [];
  let selectedIds = [];
  let activeDiff = null;
  let activePastNode = null;

  /* ---------- 1. 主动封存此刻快照 ---------- */
  const tagIn = el('input', {
    class: 'field timeline__tag-in',
    type: 'text',
    maxlength: '16',
    placeholder: '里程碑标签（如 换工作前 / 2026年中）',
  });
  const noteIn = el('input', {
    class: 'field timeline__note-in',
    type: 'text',
    maxlength: '60',
    placeholder: '可选一句自注（≤60 字）',
  });
  const sealCard = el('div', { class: 'timeline__seal', id: 'timeline-seal-card' }, [
    el('div', { class: 'timeline__seal-head' }, [
      el('b', { text: '封存此刻档案快照' }),
      el('span', { class: 'sandbox__hint', text: '存入本机时光库（独立存储，最多 24 条）' }),
    ]),
    el('div', { class: 'timeline__seal-row' }, [
      tagIn,
      noteIn,
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--solid',
        id: 'timeline-seal-btn',
        text: '封存此刻快照',
        onclick: () => {
          const snapState = {
            ...state,
            computedScores: scores,
            maskIndex: Number.isFinite(maskValue) ? maskValue : state.maskIndex,
          };
          const r = saveTimelineSnapshot(snapState, order, {
            tag: tagIn.value.trim(),
            note: noteIn.value.trim(),
            archetype,
          });
          if (!r.ok) { toast(r.error || '封存失败'); return; }
          tagIn.value = '';
          noteIn.value = '';
          selectedIds = [];
          toast(`已封存时光节点「${r.entry.tag}」`);
          paintLibrary();
        },
      }),
    ]),
  ]);
  body.appendChild(sealCard);

  /* ---------- 2. 粘贴历史 HA4- 码 ---------- */
  const inputRow = el('div', { class: 'timeline__input' });
  const ta = el('textarea', {
    class: 'field field--code',
    rows: '2',
    placeholder: '粘贴一份历史 HA4- / HA3- 存档码（可直接对照或收进时光库）',
  });
  inputRow.appendChild(ta);
  inputRow.appendChild(el('div', { class: 'timeline__input-acts' }, [
    el('button', {
      class: 'btn btn--sm btn--solid',
      type: 'button',
      text: '对照',
      onclick: () => {
        const raw = ta.value.trim();
        if (!raw) { toast('先粘贴一份存档码'); return; }
        const res = decodeSoulCode(raw, order);
        if (!res.ok) { toast(res.error || '解码失败'); return; }
        renderDiff({
          tag: res.state.stamp || '历史存档',
          stamp: res.state.stamp || '历史存档',
          completedCount: (res.state.completedVolumes || []).length,
          maskIndex: res.state.maskIndex,
          archetype: '',
          scores: res.state.computedScores,
        });
      },
    }),
    el('button', {
      class: 'btn btn--sm btn--ghost',
      type: 'button',
      text: '收进时光库',
      onclick: () => {
        const raw = ta.value.trim();
        if (!raw) { toast('先粘贴一份存档码'); return; }
        const r = importCodeToTimeline(raw, order, { tag: tagIn.value.trim(), note: noteIn.value.trim() });
        if (!r.ok) { toast(r.error || '导入失败'); return; }
        ta.value = '';
        tagIn.value = '';
        noteIn.value = '';
        selectedIds = [];
        toast(r.updated ? `已更新时光节点「${r.entry.tag}」` : `已收进时光库「${r.entry.tag}」`);
        paintLibrary();
      },
    }),
  ]));
  body.appendChild(inputRow);

  /* 初印象快捷按钮 */
  const snaps = [];
  for (const [volId, snap] of Object.entries(state.initialSnapshot || {})) {
    if (!snap?.scores) continue;
    const ts = Number(snap.sealedAt);
    const dateText = Number.isFinite(ts) && ts > 0 && !Number.isNaN(new Date(ts).getTime())
      ? formatDateShort(ts).replace(/\./g, '-')
      : '已封存';
    snaps.push({
      key: `snap:${volId}`,
      label: `${volId.toUpperCase()} 初印象 · ${dateText}`,
      stamp: dateText,
      scores: snap.scores,
      maskIndex: snap.maskIndex ?? null,
    });
  }
  if (snaps.length) {
    const chips = el('div', { class: 'timeline__chips' });
    snaps.slice(0, 4).forEach((s) => {
      chips.appendChild(el('button', {
        class: 'btn btn--sm btn--ghost',
        type: 'button',
        text: s.label,
        onclick: () => renderDiff({
          tag: s.label,
          stamp: s.stamp,
          completedCount: 1,
          maskIndex: s.maskIndex,
          archetype: '',
          scores: s.scores,
        }),
      }));
    });
    body.appendChild(chips);
  }

  const libWrap = el('div', { class: 'timeline__lib' });
  const curveWrap = el('div', { class: 'timeline__curve-wrap' });
  const status = el('p', { class: 'sandbox__hint', text: '' });
  const resultBox = el('div', { class: 'timeline__result' });

  body.appendChild(libWrap);
  body.appendChild(curveWrap);
  body.appendChild(status);
  body.appendChild(resultBox);

  const nowNode = {
    id: '__now__',
    tag: '此刻',
    note: '当前实时档案',
    stamp: nowStamp,
    savedAt: Date.now() + 1000,
    completedCount: (state.completedVolumes || []).length,
    maskIndex: Number.isFinite(maskValue) ? maskValue : state.maskIndex,
    archetype,
    scores,
  };

  function allNodes() {
    const archives = loadMeta().archives || [];
    return [...archives, nowNode];
  }

  function ensureSelection(nodes) {
    const validSet = new Set(nodes.map((n) => n.id));
    selectedIds = selectedIds.filter((id) => validSet.has(id));
    if (selectedIds.length < 2 && nodes.length >= 2) {
      selectedIds = [nodes[0].id, '__now__'];
    }
  }

  function paintCurve(nodes) {
    curveWrap.innerHTML = '';
    const picked = nodes.filter((n) => selectedIds.includes(n.id));
    if (picked.length < 2) return;

    const earliest = picked[0];
    const latest = picked[picked.length - 1];
    const diff = timelineDiff(earliest.scores, latest.scores, dimMap);

    // 原型迁徙条
    if (picked.some((n) => n.archetype)) {
      const mig = el('div', { class: 'timeline__migration' }, [
        el('span', { class: 'timeline__mig-label', text: '原型迁徙：' }),
      ]);
      picked.forEach((n, idx) => {
        if (idx > 0) mig.appendChild(el('span', { class: 'timeline__arrow', text: '→' }));
        mig.appendChild(el('span', {
          class: 'timeline__mig-node',
          text: `${n.stamp || n.tag} ${n.archetype || '（未记录）'}`,
        }));
      });
      curveWrap.appendChild(mig);
    }

    // 视图切换
    const tabRow = el('div', { class: 'timeline__curve-tabs' });
    curveModes.forEach((m) => {
      tabRow.appendChild(el('button', {
        type: 'button',
        class: `johari-rel-pill${curveMode === m.id ? ' is-on' : ''}`,
        text: m.label,
        onclick: () => {
          curveMode = m.id;
          paintCurve(allNodes());
        },
      }));
    });
    curveWrap.appendChild(tabRow);

    if (curveMode === 'custom') {
      const avail = diff.rows.slice(0, 16);
      if (!customDims.length) customDims = diff.top5.slice(0, 3).map((r) => r.id);
      const picker = el('div', { class: 'timeline__dim-picker' });
      avail.forEach((r) => {
        const on = customDims.includes(r.id);
        picker.appendChild(el('button', {
          type: 'button',
          class: `timeline__dim-chip${on ? ' is-on' : ''}`,
          text: r.name,
          onclick: () => {
            if (on) customDims = customDims.filter((x) => x !== r.id);
            else if (customDims.length < 4) customDims = [...customDims, r.id];
            else toast('最多同时叠加 4 条维度曲线');
            paintCurve(allNodes());
          },
        }));
      });
      curveWrap.appendChild(picker);
    }

    const palette = [colors.gold, colors.sin, colors.virtue, '#345075', '#644a73'];
    let series = [];
    if (curveMode === 'mask') {
      series = [{
        id: 'mask',
        name: '社会面具厚度 M',
        color: colors.sin,
        values: picked.map((n) => (Number.isFinite(n.maskIndex) ? n.maskIndex : null)),
      }];
    } else if (curveMode === 'lightDark') {
      series = [{
        id: 'light',
        name: '光明能量占比 %',
        color: colors.virtue,
        values: picked.map((n) => tlLightPct(n.scores)),
      }];
    } else {
      const targetIds = curveMode === 'custom' && customDims.length
        ? customDims
        : diff.top5.map((r) => r.id);
      series = targetIds.slice(0, 5).map((id, i) => ({
        id,
        name: dimMap?.[id]?.name || id,
        color: palette[i % palette.length],
        values: picked.map((n) => (Number.isFinite(n.scores?.[id]) ? n.scores[id] : null)),
      }));
    }

    curveWrap.appendChild(timelineCurveSvg(
      picked.map((n) => ({ id: n.id, label: n.tag || n.stamp, sub: n.stamp })),
      series,
      {
        width: 620,
        height: 255,
        colorText: colors.text,
        colorMuted: colors.muted,
        colorBorder: colors.border,
        bg: colors.card,
      },
    ));
  }

  function paintLibrary() {
    libWrap.innerHTML = '';
    const nodes = allNodes();
    const archives = nodes.filter((n) => n.id !== '__now__');
    if (!archives.length) {
      curveWrap.innerHTML = '';
      libWrap.appendChild(el('p', {
        class: 'sandbox__hint',
        text: '时光库暂无历史节点。点击上方「封存此刻快照」或导入一条历史 HA4- 码即可开启多期演化曲线。',
      }));
      return;
    }

    ensureSelection(nodes);

    const axis = el('div', { class: 'timeline__axis' });
    nodes.forEach((n) => {
      const isNow = n.id === '__now__';
      const checked = selectedIds.includes(n.id);
      const cb = el('input', { type: 'checkbox', checked });
      cb.addEventListener('change', () => {
        if (cb.checked) {
          if (selectedIds.length >= 6) {
            cb.checked = false;
            toast('最多同时勾选 6 个时间节点');
            return;
          }
          selectedIds = [...selectedIds, n.id];
        } else {
          selectedIds = selectedIds.filter((x) => x !== n.id);
        }
        paintCurve(nodes);
        const picked = nodes.filter((x) => selectedIds.includes(x.id));
        if (picked.length >= 2) renderDiff(picked[0], picked[picked.length - 1]);
      });

      const chip = el('div', { class: `timeline__node${checked ? ' is-sel' : ''}${isNow ? ' is-now' : ''}` }, [
        el('label', { class: 'timeline__node-lbl', title: n.note || n.stamp }, [
          cb,
          el('span', { class: 'timeline__node-tag', text: n.tag || n.stamp }),
          el('small', { text: n.stamp }),
        ]),
        !isNow ? el('button', {
          type: 'button',
          class: 'timeline__node-del',
          'aria-label': `删除快照 ${n.tag}`,
          text: '×',
          onclick: () => {
            removeTimelineSnapshot(n.id);
            selectedIds = selectedIds.filter((x) => x !== n.id);
            toast(`已删除快照「${n.tag}」`);
            paintLibrary();
          },
        }) : null,
      ]);
      axis.appendChild(chip);
    });
    libWrap.appendChild(axis);

    paintCurve(nodes);
    const picked = nodes.filter((x) => selectedIds.includes(x.id));
    if (picked.length >= 2) renderDiff(picked[0], picked[picked.length - 1]);
  }

  function renderDiff(pastNode, endNode = nowNode) {
    const pastScores = pastNode?.scores || {};
    const endScores = endNode?.scores || scores;
    const diff = timelineDiff(pastScores, endScores, dimMap);
    activeDiff = diff;
    activePastNode = pastNode;
    resultBox.innerHTML = '';

    if (!diff.rows.length) {
      resultBox.appendChild(el('p', { class: 'sandbox__hint', text: '两份数据没有重叠维度，无法对照。' }));
      return;
    }

    status.textContent = `精细对照：${pastNode.tag || pastNode.stamp} → ${endNode.tag || '此刻'} · ${diff.rows.length} 个重叠维度`;

    /* 双层雷达 */
    const axes = pickAxes(endScores, 8).filter((a) => Number.isFinite(pastScores[a.id]));
    if (axes.length >= 3) {
      const radarBox = el('div', { class: 'timeline__radar' });
      radarBox.appendChild(radarSvg(
        axes.map((a) => ({ ...a, value: pastScores[a.id] })),
        {
          width: 480,
          colorText: colors.text,
          colorMuted: colors.muted,
          colorBorder: colors.border,
          bg: colors.card,
          series: [
            {
              name: pastNode.tag || '过去',
              values: axes.map((a) => pastScores[a.id]),
              color: colors.faint,
              dashed: true,
              fillOpacity: 0.03,
              width: 1.1,
            },
            {
              name: endNode.tag || '此刻',
              values: axes.map((a) => endScores[a.id]),
              color: colors.gold,
              fillOpacity: 0.13,
            },
          ],
          labelSize: 10.5,
          ariaLabel: '时间胶囊双层雷达',
        },
      ));
      resultBox.appendChild(radarBox);
    }

    /* 变化 Top 5 */
    const list = el('div', { class: 'timeline__list' });
    diff.top5.forEach((r) => {
      const dir = r.delta > 0 ? 'up' : r.delta < 0 ? 'down' : 'flat';
      list.appendChild(el('div', { class: 'timeline__row' }, [
        el('span', { class: 'timeline__name', text: r.name }),
        el('span', { class: 'timeline__past', text: String(Math.round(r.past)) }),
        el('span', { class: 'timeline__arrow', text: '→' }),
        el('span', { class: 'timeline__now', text: String(Math.round(r.now)) }),
        el('span', { class: `timeline__delta is-${dir}`, text: `${r.delta > 0 ? '+' : ''}${r.delta}` }),
      ]));
    });
    resultBox.appendChild(list);
    resultBox.appendChild(el('p', { class: 'timeline__verdict', text: diff.verdict }));

    // 导出战报 PNG 与 capsule_pro AI 密文
    const shareBar = el('div', { class: 'cmp-share-bar', id: 'timeline-share-bar' }, [
      el('span', { class: 'cmp-share-bar__label', text: '跨期战报与 AI 精读：' }),
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--solid',
        text: '象牙胶囊卡 PNG',
        onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            const fname = await downloadCapsulePoster({
              nickname, past: activePastNode, now: endNode, diff: activeDiff,
            }, { theme: 'light' });
            toast(`已保存 ${fname}`);
          } catch (err) {
            console.error(err);
            toast('战报导出失败');
          }
          btn.disabled = false;
        },
      }),
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--ghost',
        text: '黑金胶囊卡 PNG',
        onclick: async (e) => {
          const btn = e.currentTarget;
          btn.disabled = true;
          try {
            const fname = await downloadCapsulePoster({
              nickname, past: activePastNode, now: endNode, diff: activeDiff,
            }, { theme: 'dark' });
            toast(`已保存 ${fname}`);
          } catch (err) {
            console.error(err);
            toast('战报导出失败');
          }
          btn.disabled = false;
        },
      }),
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--gold',
        text: '复制时间胶囊 AI 密文',
        onclick: async () => {
          const prompt = buildCapsulePrompt({
            past: activePastNode, now: endNode, diff: activeDiff, dimMap, nickname,
          });
          const ok = await copyText(prompt);
          toast(ok ? '已复制时间胶囊 AI 精读密文' : '复制失败，请重试');
        },
      }),
    ]);
    resultBox.appendChild(shareBar);
  }

  paintLibrary();
  sec.appendChild(body);
  return sec;
}

/* ============================================================
   4 · 面具解剖室（反自陈行为遥测可视化专章）
   ============================================================ */

export function maskAnatomySection({ state, report, DATA, colors }) {
  const maskVal = report?.mask?.value;
  const detail = state?.maskDetail || null;
  const scatter = extractTelemetryScatter(state, DATA?.volumes || {});
  const mirrorDuels = extractMirrorPairs(
    state,
    DATA?.volumes || {},
    detail?.mirrorPairs || [],
    DATA?.dimMap || {},
    { limit: 4 },
  );

  if (!Number.isFinite(maskVal) && scatter.totalValid === 0 && !mirrorDuels.length) return null;

  const sec = el('section', { class: 'rsec', id: 'r-mask-lab' });
  sec.appendChild(labHead(
    '05',
    '面具解剖室',
    '拆解社会面具厚度的三大反自陈分量，透视明暗镜像对撞与作答犹豫曲线',
  ));

  /* ---------- 1. 三分量拆解仪 ---------- */
  const compCard = el('div', { class: 'mask-anatomy__card' });
  const comps = [
    {
      key: 'dsd',
      label: '社会期许偏移 · D_sd（权 35%）',
      val: detail?.dsd,
      desc: '在敏感题中倾向选更体面、更符合主流期待选项的程度。',
    },
    {
      key: 'hlat',
      label: '敏感题犹豫修饰 · H_lat（权 25%）',
      val: detail?.hlat,
      desc: '相对你个人阅读基线的超长停留与当场改选摇摆幅度。',
    },
    {
      key: 'mirror',
      label: '跨卷明暗镜像撕裂 · G_mirror（权 40%）',
      val: detail?.mirror,
      desc: '日常体面场景与高压/暗箱镜像题之间的真实回答落差。',
    },
  ];

  const hasSub = comps.some((c) => Number.isFinite(c.val));
  const headLine = el('div', { class: 'mask-anatomy__head' }, [
    el('b', {
      text: Number.isFinite(maskVal)
        ? `综合社会面具厚度：${Math.round(maskVal)} / 100${report.mask?.tier?.name ? ` · ${report.mask.tier.name}` : ''}`
        : '面具行为遥测剖面',
    }),
    el('span', {
      class: 'mask-anatomy__sub',
      text: scatter.baselineMsPerChar ? `个人阅读基线 ~${scatter.baselineMsPerChar} ms/字` : '基于当前档案计算',
    }),
  ]);
  compCard.appendChild(headLine);

  if (hasSub) {
    const barList = el('div', { class: 'mask-bars' });
    comps.forEach((c) => {
      const v = Number.isFinite(c.val) ? Math.round(c.val) : null;
      barList.appendChild(el('div', { class: 'mask-bar' }, [
        el('div', { class: 'mask-bar__top' }, [
          el('span', { text: c.label }),
          el('b', { text: v === null ? '待解锁' : `${v} / 100` }),
        ]),
        el('div', { class: 'mask-bar__track' }, [
          el('i', { style: { width: `${v === null ? 0 : Math.min(100, Math.max(0, v))}%` } }),
        ]),
        el('p', { class: 'mask-bar__desc', text: c.desc }),
      ]));
    });
    compCard.appendChild(barList);

    const ranked = comps.filter((c) => Number.isFinite(c.val)).sort((a, b) => b.val - a.val);
    if (ranked.length) {
      const topComp = ranked[0];
      const diagMap = {
        dsd: '你的面具主要由「主动选择体面」驱动——你在日常社交里很清楚什么回答更得体。',
        hlat: '你的面具主要由「临场犹豫与自我审查」驱动——第一直觉和最终出口之间经过了二次加工。',
        mirror: '你的面具主要由「明暗情境切换」驱动——顺境与高压暗箱里，你运行着两套不同策略。',
      };
      compCard.appendChild(el('p', { class: 'mask-anatomy__diag', text: diagMap[topComp.key] || '' }));
    }
  } else {
    compCard.appendChild(el('p', {
      class: 'sandbox__hint',
      text: '当前档案仅含 HA4 分享码维度分与总面具指数，未携带本机逐题耗时与镜像原文；在本机完成正卷答题后，此处会自动展开三分量拆解、明暗镜像对撞台与犹豫散点图。',
    }));
  }
  sec.appendChild(compCard);

  /* ---------- 2. 明暗镜像对撞台 ---------- */
  if (mirrorDuels.length) {
    const duelBox = el('div', { class: 'mask-anatomy__card' });
    duelBox.appendChild(el('div', { class: 'mask-anatomy__head' }, [
      el('b', { text: '明暗镜像对撞台' }),
      el('span', { class: 'mask-anatomy__sub', text: `同一心理轴在体面明线 vs 暗箱潜行题中的真实对照（Top ${mirrorDuels.length}）` }),
    ]));
    const grid = el('div', { class: 'mirror-duel-list' });
    mirrorDuels.forEach((m) => {
      grid.appendChild(el('div', { class: 'mirror-duel' }, [
        el('div', { class: 'mirror-duel__head' }, [
          el('b', { text: m.label }),
          m.diff !== null ? el('span', { class: 'mirror-duel__gap', text: `落差 ${m.diff} 分` }) : null,
        ]),
        el('div', { class: 'mirror-duel__cols' }, [
          el('div', { class: 'mirror-duel__side is-light' }, [
            el('span', { class: 'mirror-duel__tag', text: `明线 · ${m.explicit.volTitle}` }),
            el('p', { class: 'mirror-duel__q', text: m.explicit.prompt }),
            el('div', { class: 'mirror-duel__a', text: `选择：${m.explicit.choice}` }),
          ]),
          el('div', { class: 'mirror-duel__side is-dark' }, [
            el('span', { class: 'mirror-duel__tag', text: `潜行 · ${m.stealth.volTitle}` }),
            el('p', { class: 'mirror-duel__q', text: m.stealth.prompt }),
            el('div', { class: 'mirror-duel__a', text: `选择：${m.stealth.choice}` }),
          ]),
        ]),
      ]));
    });
    duelBox.appendChild(grid);
    sec.appendChild(duelBox);
  }

  /* ---------- 3. 作答犹豫散点图 ---------- */
  if (scatter.totalValid >= 3) {
    const scatCard = el('div', { class: 'mask-anatomy__card scatter-panel' });
    let filterMode = 'all';

    const filters = el('div', { class: 'scatter-filters' });
    const filterDefs = [
      { id: 'all', label: `全部样本（${scatter.totalValid}）` },
      { id: 'slow', label: `超基线犹豫（${scatter.points.filter((p) => p.ratio >= 1.6).length}）` },
      { id: 'changed', label: `当场改选（${scatter.points.filter((p) => p.changes > 0).length}）` },
    ];
    const chartWrap = el('div', { class: 'scatter-chart' });
    const inspectBox = el('div', { class: 'scatter-inspect' }, [
      el('span', { class: 'sandbox__hint', text: '点击散点图中的任一气泡，查看该题原文、耗时倍率与改选记录。' }),
    ]);

    function inspectPoint(pt) {
      inspectBox.innerHTML = '';
      inspectBox.appendChild(el('div', { class: 'scatter-inspect__top' }, [
        el('b', { text: `[${pt.volTitle}] 耗时 ${(pt.ms / 1000).toFixed(1)}s（阅读基线 ${pt.ratio}×）` }),
        pt.changes ? el('span', { class: 'telemetry-badge', text: `当场改选 ${pt.changes} 次` }) : null,
      ]));
      inspectBox.appendChild(el('p', { class: 'scatter-inspect__q', text: `「${pt.prompt}」` }));
      inspectBox.appendChild(el('div', { class: 'scatter-inspect__a', text: `最终选择：${pt.choice}` }));
    }

    function paintScatter() {
      const subset = filterMode === 'slow'
        ? scatter.points.filter((p) => p.ratio >= 1.6)
        : filterMode === 'changed'
          ? scatter.points.filter((p) => p.changes > 0)
          : scatter.points;
      chartWrap.innerHTML = '';
      chartWrap.appendChild(telemetryScatterSvg(
        { baselineMsPerChar: scatter.baselineMsPerChar, points: subset },
        {
          width: 580,
          height: 290,
          colorText: colors.text,
          colorMuted: colors.muted,
          colorBorder: colors.border,
          colorGold: colors.gold,
          colorSin: colors.sin,
          colorVirtue: colors.virtue,
          bg: colors.card,
          onSelect: inspectPoint,
        },
      ));
    }

    filterDefs.forEach((f) => {
      const btn = el('button', {
        type: 'button',
        class: `johari-rel-pill${f.id === filterMode ? ' is-on' : ''}`,
        text: f.label,
        onclick: () => {
          filterMode = f.id;
          filters.querySelectorAll('button').forEach((b, i) => {
            b.classList.toggle('is-on', filterDefs[i].id === filterMode);
          });
          paintScatter();
        },
      });
      filters.appendChild(btn);
    });

    scatCard.appendChild(el('div', { class: 'mask-anatomy__head' }, [
      el('b', { text: '作答行为犹豫散点图' }),
      filters,
    ]));
    scatCard.appendChild(chartWrap);
    scatCard.appendChild(inspectBox);
    paintScatter();
    sec.appendChild(scatCard);
  }

  return sec;
}
