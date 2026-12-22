/* ============================================================
   LabView.js — 个人深度实验室（Phase 3 的三个模块）
   · sandboxSection   压力变形沙盒（交互滑杆 + 实时形变雷达）
   · parliamentSection 内在议会（双声部对话）
   · timelineSection   时间胶囊（双层对照 + 变化 Top 5）
   ============================================================ */

import { el, round, toast, formatDateShort } from '../core/utils.js';
import { radarSvg } from '../viz/radarSvg.js';
import { telemetryScatterSvg } from '../viz/telemetryScatterSvg.js';
import {
  pressureSandbox, stageOf, ENERGY_STAGES, innerParliament, timelineDiff,
} from '../core/lab.js';
import { extractTelemetryScatter, extractMirrorPairs } from '../core/dossierCore.js';
import { decodeSoulCode, initialSnapshotOf } from '../core/storage.js';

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

export function sandboxSection({ scores, colors }) {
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

  /* ---- 渲染 ---- */
  function render(energy) {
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
        render(v);
      },
    }));
  });
  stageBox.appendChild(presets);

  render(Number(input.value));
  return sec;
}

/* ============================================================
   2 · 内在议会
   ============================================================ */

export function parliamentSection({ scores }) {
  const pairs = innerParliament(scores, 3);
  if (!pairs.length) return null;

  const sec = el('section', { class: 'rsec', id: 'r-parliament' });

  sec.appendChild(labHead('06', '内在议会', '同时偏高、却在互相拉扯的那几组驱动力'));

  sec.appendChild(el('p', {
    class: 'sandbox__lead',
    text: '下面每一组，都是你身上两股同时为真的力量。它们不是你不够坚定，是两件事对你都很重要。',
  }));

  pairs.forEach((p, idx) => {
    const card = el('div', { class: 'parliament' });

    card.appendChild(el('div', { class: 'parliament__top' }, [
      el('span', { class: 'parliament__no', text: `0${idx + 1}` }),
      el('h3', { text: p.title }),
      el('span', { class: 'parliament__intensity', text: `张力 ${p.intensity}` }),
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
      el('b', { text: '可执行' }),
      el('p', { text: p.tip }),
    ]));

    sec.appendChild(card);
  });

  return sec;
}

/* ============================================================
   3 · 时间胶囊
   ============================================================ */

export function timelineSection({ state, scores, colors, dimMap, dimOrder = [] }) {
  const sec = el('section', { class: 'rsec', id: 'r-timeline' });

  sec.appendChild(labHead('07', '时间胶囊', '把过去的自己调出来，放在同一张图上'));

  /* 候选来源：1) 各卷的初印象快照 2) 手动粘贴的历史存档码 */
  const snaps = [];
  const initial = state.initialSnapshot || {};
  for (const [volId, snap] of Object.entries(initial)) {
    if (!snap?.scores) continue;
    const ts = Number(snap.sealedAt);
    const dateText = Number.isFinite(ts) && ts > 0 && !Number.isNaN(new Date(ts).getTime())
      ? formatDateShort(ts).replace(/\./g, '-')
      : '已封存';
    snaps.push({
      key: `snap:${volId}`,
      label: `${volId.toUpperCase()} 初印象 · ${dateText}`,
      scores: snap.scores,
      at: Number.isFinite(ts) ? ts : 0,
    });
  }

  const body = el('div', { class: 'timeline' });

  const status = el('p', { class: 'sandbox__hint', text: '' });
  const resultBox = el('div', { class: 'timeline__result' });

  const inputRow = el('div', { class: 'timeline__input' });
  const ta = el('textarea', {
    class: 'field field--code',
    rows: '3',
    placeholder: '粘贴一份历史 HA4- 存档码（可选）',
  });
  inputRow.appendChild(ta);
  inputRow.appendChild(el('button', {
    class: 'btn btn--sm btn--solid',
    type: 'button',
    text: '对照',
    onclick: () => {
      const raw = ta.value.trim();
      if (!raw) { toast('先粘贴一份存档码'); return; }
      const order = dimOrder.length ? dimOrder : (state.__dimOrder || []);
      const res = decodeSoulCode(raw, order);
      if (!res.ok) { toast(res.error || '解码失败'); return; }
      renderDiff(res.state.computedScores, res.state.stamp || '历史存档');
    },
  }));
  body.appendChild(inputRow);

  /* 初印象快捷按钮 */
  if (snaps.length) {
    const chips = el('div', { class: 'timeline__chips' });
    snaps.slice(0, 4).forEach((s) => {
      chips.appendChild(el('button', {
        class: 'btn btn--sm btn--ghost',
        type: 'button',
        text: s.label,
        onclick: () => renderDiff(s.scores, s.label),
      }));
    });
    body.appendChild(chips);
  } else {
    body.appendChild(el('p', {
      class: 'sandbox__hint',
      text: '还没有初印象快照。每卷第一次完成时会自动封存一份，重测之后就能在这里对照。',
    }));
  }

  body.appendChild(status);
  body.appendChild(resultBox);

  function renderDiff(pastScores, label) {
    const diff = timelineDiff(pastScores, scores, dimMap);
    resultBox.innerHTML = '';

    if (!diff.rows.length) {
      resultBox.appendChild(el('p', { class: 'sandbox__hint', text: '两份数据没有重叠维度，无法对照。' }));
      return;
    }

    status.textContent = `对照：${label} · ${diff.rows.length} 个重叠维度`;

    /* 双层雷达 */
    const axes = pickAxes(scores, 8).filter((a) => Number.isFinite(pastScores[a.id]));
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
              name: '过去',
              values: axes.map((a) => pastScores[a.id]),
              color: colors.faint,
              dashed: true,
              fillOpacity: 0.03,
              width: 1.1,
            },
            {
              name: '此刻',
              values: axes.map((a) => scores[a.id]),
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
  }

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
