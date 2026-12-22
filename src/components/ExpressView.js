/* ============================================================
   ExpressView.js — 极速模式：入口页 + 简报页
   ============================================================ */

import { el, go, round, toast, copyText } from '../core/utils.js';
import { save, encodeSoulCode, loadPendingCompareInvite, clearPendingCompareInvite } from '../core/storage.js';
import { tierOf } from '../core/scoring.js';
import { mirrorFor, topGifts, topShadows, resolveEffectiveComputed } from '../core/synthesizer.js';
import { emblemSvg } from '../viz/emblemsSvg.js';
import {
  EXPRESS_BUCKET, THEMATIC_PACKS, buildExpressVolume, seedFromVolumes, commitExpress,
  resetExpress, previewResetExpress, recommendNextVolumes, expressProgress, expressDimCoverage,
} from '../core/express.js';
import { confirmDialog } from './Dialogs.js';
import { downloadExpressPoster } from './Exporter.js';

/* ------------------------------------------------------------
   入口页
   ------------------------------------------------------------ */

export function renderExpressIntro(root, ctx) {
  const { App, DATA, go: nav, packId = null } = ctx;
  const state = App.state;
  const vol = buildExpressVolume(DATA, DATA.express, packId);
  const { answered, total } = expressProgress(state, vol);
  const { count: dimCount } = expressDimCoverage(vol);

  root.classList.add('view');
  const wrap = el('div', { class: 'express-result' });
  root.appendChild(wrap);

  const hero = el('div', { class: 'express-hero' });
  hero.appendChild(el('div', {
    class: 'express-hero__kicker',
    text: vol.packId ? 'Micro-Diagnostic · 主题切面 10 题快诊' : 'Express · 初见微光',
  }));
  hero.appendChild(el('h1', { text: vol.title }));
  hero.appendChild(el('p', { text: vol.intro }));
  wrap.appendChild(hero);

  const pendingIntroInvite = loadPendingCompareInvite();
  if (pendingIntroInvite) {
    wrap.appendChild(el('div', { class: 'invite-banner', style: { marginBottom: '18px' } }, [
      el('div', {}, [
        el('b', { text: `正在承接来自「${pendingIntroInvite.name || '邀请人'}」的合盘邀约` }),
        el('p', { text: '完成以下速写后，简报页顶部会出现一键返回双人合盘的入口。' }),
      ]),
    ]));
  }

  // 主题切面切换栏
  const packBar = el('div', { class: 'express-packs' }, [
    el('a', {
      class: `express-pack-pill${!vol.packId ? ' is-on' : ''}`,
      href: '#/express',
      text: '全维速写 · 28 题',
    }),
    ...THEMATIC_PACKS.map((p) => el('a', {
      class: `express-pack-pill${vol.packId === p.id ? ' is-on' : ''}`,
      href: `#/express/pack/${p.id}`,
      text: p.badge,
    })),
  ]);
  wrap.appendChild(packBar);

  const stats = el('dl', { class: 'express-stats' });
  [
    ['题目', `${total}`],
    ['预计', `约 ${vol.estimated_minutes} 分钟`],
    ['覆盖维度', `${dimCount}`],
    ['互通机制', '写回十六正卷'],
  ].forEach(([k, v]) => {
    stats.appendChild(el('div', { class: 'express-stat' }, [
      el('dt', { text: k }),
      el('dd', { text: v }),
    ]));
  });
  wrap.appendChild(stats);

  const actions = el('div', { class: 'express-actions' }, [
    el('button', {
      class: 'btn btn--solid',
      type: 'button',
      text: answered > 0 ? `继续（已答 ${answered}/${total}）` : `开始 ${total} 题`,
      onclick: () => {
        seedFromVolumes(state, vol);
        save(state, { immediate: true });
        nav(vol.quizRoute || '#/express/quiz');
      },
    }),
    el('a', { class: 'btn btn--ghost', href: '#/', text: '返回大厅' }),
  ]);
  wrap.appendChild(actions);

  wrap.appendChild(el('p', {
    class: 'notice',
    style: { marginTop: '22px' },
    html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="12" r="9"/><path d="M12 8v.01M12 11v5"/></svg><span>这 ${total} 题是从十六卷里挑出来的高区分度原题，不重复造题。做过的题会自动同步到原卷，之后做完整卷时不会再让你答第二遍。</span>`,
  }));
}

/* ------------------------------------------------------------
   简报页
   ------------------------------------------------------------ */

export function renderExpressResult(root, ctx) {
  const { App, DATA, recompute, soulCode, go: nav, packId = null } = ctx;
  const state = App.state;
  const vol = buildExpressVolume(DATA, DATA.express, packId);

  /* ---------- 出码时序（P0 · 28 题/主题微诊存档码） ----------
     commitExpress（虚拟桶 → 原卷）
       → recompute（内部走 resolveEffectiveComputed：computeAll + 双源融合）
       → state.computedScores / zScores / maskIndex / topValues 落盘
       → encodeSoulCode（下方用的就是这份 state）
     以前只有 moved > 0 才 recompute：直接刷新 #/express/result、
     或答案已在原卷里而虚拟桶为空时，computedScores 可能还是空的，
     生成的存档码会只有 0 个维度分。现在无条件重算一次。 */
  commitExpress(state, vol);
  recompute({ silent: true });

  /* 展示层一律看融合后的分：就算某次 recompute 被主线程挤掉，
     也不会把一份有分的极速档渲染成「已测维度 0」。 */
  const eff = resolveEffectiveComputed(state, DATA);

  const answers = state.answersByVolume || {};
  const answeredCount = vol.questions.filter((q) => {
    const src = answers[q._srcVol]?.[q.id];
    return src && !src.draft && src.value !== undefined;
  }).length;

  root.classList.add('view');
  const wrap = el('div', { class: 'express-result' });
  root.appendChild(wrap);

  const hero = el('div', { class: 'express-hero' });
  hero.appendChild(el('div', {
    class: 'express-hero__kicker',
    text: vol.packId ? `Micro-Diagnostic · ${vol.title}` : 'Express · 初见微光简报',
  }));
  hero.appendChild(el('h1', { text: `这就是刚才那 ${vol.questions.length} 题的你` }));
  hero.appendChild(el('p', {
    text: answeredCount < vol.questions.length
      ? `已完成 ${answeredCount}/${vol.questions.length} 题。以下是基于目前作答的速写，不是完整档案。`
      : `这是速写，不是判决书。${vol.questions.length} 题只能勾出这一侧的轮廓，完整的十六卷才能画出全部细节。`,
  }));
  wrap.appendChild(hero);

  /* 若用户是从双人合盘邀约链接（#/compare?with=...）跳转来先测速写的，提供一键回跳合盘 */
  const pendingInvite = loadPendingCompareInvite();
  if (pendingInvite) {
    wrap.appendChild(el('div', { class: 'invite-banner is-ready', style: { marginBottom: '18px' } }, [
      el('div', {}, [
        el('b', { text: `可以和「${pendingInvite.name || '邀请人'}」合盘了` }),
        el('p', { text: '你的速写维度已同步写入本机存档，点击立刻返回双人对比室查看七大生态位合盘。' }),
      ]),
      el('div', { class: 'invite-banner__acts' }, [
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--solid',
          text: '立即查看双人合盘 →',
          onclick: () => {
            const code = pendingInvite.code;
            clearPendingCompareInvite();
            nav(`#/compare?with=${encodeURIComponent(code)}`);
          },
        }),
      ]),
    ]));
  }

  /* ---------- 得分 ---------- */
  const dims = (vol.dimensions || [])
    .map((d) => ({ id: d, score: eff.scores?.[d] ?? state.computedScores?.[d] }))
    .filter((d) => Number.isFinite(d.score));

  const scoreMap = Object.fromEntries(dims.map((d) => [d.id, d.score]));
  const zMap = eff.zScores
    ? Object.fromEntries(dims.map((d) => [d.id, eff.zScores[d.id]]).filter(([, z]) => Number.isFinite(z)))
    : null;
  const gifts = topGifts(scoreMap, DATA.mirrors, 3, zMap);
  const shadows = topShadows(scoreMap, DATA.mirrors, 3, zMap);
  const maskVal = Number.isFinite(eff.mask?.value) ? eff.mask.value : state.maskIndex;

  const stats = el('dl', { class: 'express-stats' });
  [
    ['已作答', `${answeredCount} / ${vol.questions.length}`],
    ['已测维度', `${dims.length}`],
    ['社会面具', Number.isFinite(maskVal) ? `${round(maskVal, 0)}` : '—'],
    ['完成卷宗', `${(state.completedVolumes || []).length} / 16`],
  ].forEach(([k, v]) => {
    stats.appendChild(el('div', { class: 'express-stat' }, [
      el('dt', { text: k }),
      el('dd', { text: v }),
    ]));
  });
  wrap.appendChild(stats);

  /* ---------- 速写/微诊专属战报卡 PNG ---------- */
  const exportExpressPng = async (theme, btn, idleText) => {
    btn.disabled = true;
    btn.textContent = '绘制中…';
    try {
      const name = await downloadExpressPoster({
        title: vol.title,
        packId: vol.packId,
        nickname: state.nickname || '',
        answered: answeredCount,
        total: vol.questions.length,
        dimCount: dims.length,
        maskVal,
        gifts,
        shadows,
        dims,
        dimMap: DATA.dimMap,
      }, { theme });
      toast(`已保存 ${name}`);
    } catch (err) {
      console.error(err);
      toast('战报图生成失败');
    }
    btn.textContent = idleText;
    btn.disabled = false;
  };
  wrap.appendChild(el('div', { class: 'cmp-share-bar', id: 'express-share-bar', style: { marginBottom: '18px' } }, [
    el('span', {
      class: 'cmp-share-bar__label',
      text: vol.packId ? '导出 10 题切面快诊战报 PNG：' : '导出 28 题初见微光速写战报 PNG：',
    }),
    el('button', {
      type: 'button',
      class: 'btn btn--sm btn--solid',
      text: '象牙战报卡',
      onclick: (e) => exportExpressPng('light', e.currentTarget, '象牙战报卡'),
    }),
    el('button', {
      type: 'button',
      class: 'btn btn--sm btn--ghost',
      text: '黑金战报卡',
      onclick: (e) => exportExpressPng('dark', e.currentTarget, '黑金战报卡'),
    }),
  ]));

  /* ---------- 王牌天赋 / 阴影预警 ---------- */
  if (gifts.length) {
    const card = el('div', { class: 'chart-card', style: { marginBottom: '18px' } });
    card.appendChild(el('div', { class: 'chart-card__head' }, [
      el('h3', { text: '这张速写里最亮的三处' }),
      el('span', { class: 'chart-card__note', text: '按绝对分与个人内部尖峰综合排序' }),
    ]));
    const body = el('div', { class: 'chart-card__body' });
    gifts.forEach((g) => {
      body.appendChild(el('div', {
        style: {
          padding: '14px 0',
          borderBottom: '1px solid var(--border-hair)',
        },
      }, [
        el('div', {
          style: {
            display: 'flex', justifyContent: 'space-between', gap: '14px', alignItems: 'baseline',
          },
        }, [
          el('b', { style: { fontFamily: 'var(--font-serif)', fontSize: '15px' }, text: g.gift_title }),
          el('span', {
            style: {
              fontSize: '11px', color: 'var(--gold)', fontVariantNumeric: 'tabular-nums',
            },
            text: `${round(g.strength ?? 0, 0)}`,
          }),
        ]),
        el('p', {
          style: {
            margin: '6px 0 0', fontSize: '12.5px', lineHeight: '1.85', color: 'var(--text-secondary)',
          },
          text: g.gift_desc,
        }),
      ]));
    });
    card.appendChild(body);
    wrap.appendChild(card);
  }

  if (shadows.length) {
    const card = el('div', { class: 'chart-card', style: { marginBottom: '18px' } });
    card.appendChild(el('div', { class: 'chart-card__head' }, [
      el('h3', { text: '同一个形状的另一面' }),
      el('span', { class: 'chart-card__note', text: '不是缺点，是力量用过头的样子' }),
    ]));
    const body = el('div', { class: 'chart-card__body' });
    shadows.forEach((s) => {
      body.appendChild(el('div', {
        style: { padding: '12px 0', borderBottom: '1px solid var(--border-hair)' },
      }, [
        el('b', { style: { fontFamily: 'var(--font-serif)', fontSize: '14px' }, text: s.shadow_title }),
        el('p', {
          style: {
            margin: '5px 0 0', fontSize: '12.5px', lineHeight: '1.85', color: 'var(--text-secondary)',
          },
          text: s.shadow_desc,
        }),
      ]));
    });
    card.appendChild(body);
    wrap.appendChild(card);
  }

  /* ---------- 维度速览 ---------- */
  if (dims.length) {
    const card = el('div', { class: 'chart-card', style: { marginBottom: '18px' } });
    card.appendChild(el('div', { class: 'chart-card__head' }, [
      el('h3', { text: '已测维度速览' }),
      el('span', { class: 'chart-card__note', text: `${dims.length} 维` }),
    ]));
    const body = el('div', { class: 'chart-card__body' });
    const rows = [...dims].sort((a, b) => b.score - a.score).slice(0, 12);
    rows.forEach((d) => {
      const m = mirrorFor(d.id, d.score, DATA.mirrors);
      const tier = tierOf(d.score);
      body.appendChild(el('div', {
        style: {
          display: 'grid',
          gridTemplateColumns: 'minmax(0,1fr) 56px 64px',
          gap: '12px',
          alignItems: 'center',
          padding: '9px 0',
          borderBottom: '1px solid var(--border-hair)',
        },
      }, [
        el('span', {
          style: { fontSize: '12.5px', color: 'var(--text-primary)' },
          text: DATA.dimMap[d.id]?.name || d.id,
        }),
        el('span', {
          style: {
            fontSize: '13px', textAlign: 'right', fontVariantNumeric: 'tabular-nums', color: 'var(--text-primary)',
          },
          text: String(round(d.score, 0)),
        }),
        el('span', {
          style: { fontSize: '10.5px', letterSpacing: '0.06em', color: 'var(--text-tertiary)', textAlign: 'right' },
          text: tier.name,
        }),
      ]));
    });
    card.appendChild(body);
    wrap.appendChild(card);
  }

  /* ---------- 存档码 ---------- */
  const codeBox = el('div', { class: 'code-box', text: '' });
  const codeCard = el('div', { class: 'chart-card', style: { marginBottom: '18px' } });
  codeCard.appendChild(el('div', { class: 'chart-card__head' }, [
    el('h3', { text: `把这 ${vol.questions.length} 题带走` }),
    el('span', { class: 'chart-card__note', text: 'HA4- 存档码' }),
  ]));
  const codeBody = el('div', { class: 'chart-card__body' });
  try {
    /* 出码前再落一次盘：确保 encodeSoulCode 读到的是刚写入的 computedScores，
       而不是空闲帧里还没合并的旧对象。 */
    save(state, { immediate: true });
    const code = encodeSoulCode(state, DATA.dimOrder);
    codeBox.textContent = code;
  } catch {
    codeBox.textContent = '（生成失败，请刷新重试）';
  }
  codeBody.appendChild(codeBox);
  const btnRow = el('div', { style: { display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' } }, [
    el('button', {
      class: 'btn btn--sm btn--solid',
      type: 'button',
      text: '复制存档码',
      onclick: async () => {
        const ok = await copyText(codeBox.textContent);
        toast(ok ? '已复制，发给朋友即可合盘' : '复制失败，请手动选择');
      },
    }),
    el('a', {
      class: 'btn btn--sm',
      href: '#/compare',
      text: '去合盘对比',
    }),
  ]);
  codeBody.appendChild(btnRow);
  codeCard.appendChild(codeBody);
  wrap.appendChild(codeCard);

  /* ---------- 推荐下一步启封（平滑衔接十六正卷） ---------- */
  const nextRecs = recommendNextVolumes(state, vol, DATA, eff.scores || state.computedScores || {}, eff.zScores || {}, 2);
  if (nextRecs.length) {
    const recCard = el('div', { class: 'chart-card express-next', style: { marginBottom: '18px' } });
    recCard.appendChild(el('div', { class: 'chart-card__head' }, [
      el('h3', { text: '顺着刚才的线索，推荐先补完这几卷' }),
      el('span', { class: 'chart-card__note', text: '已答题不会重做' }),
    ]));
    const recBody = el('div', { class: 'express-next__list' });
    nextRecs.forEach((rec) => {
      const pct = Math.round((rec.answered / Math.max(1, rec.total)) * 100);
      const item = el('div', { class: 'express-next__item', style: { '--vc': rec.theme_color } }, [
        el('div', { class: 'express-next__top' }, [
          el('span', { class: 'express-next__vol', text: `VOL.${String(rec.index).padStart(2, '0')} · ${rec.title}` }),
          el('span', { class: 'express-next__meta', text: `剩 ${rec.remaining} 题 · 约 ${rec.estMinutes} 分钟` }),
        ]),
        el('p', { class: 'express-next__reason', text: rec.reason }),
        el('div', { class: 'express-next__bar' }, [
          el('i', { style: { width: `${pct}%` } }),
        ]),
        el('div', { class: 'express-next__foot' }, [
          el('span', { class: 'express-next__prog', text: `已同步 ${rec.answered} / ${rec.total} 题` }),
          el('a', { class: 'btn btn--xs btn--solid', href: `#/quiz/${rec.volume_id}`, text: `继续补完 →` }),
        ]),
      ]);
      recBody.appendChild(item);
    });
    recCard.appendChild(recBody);
    wrap.appendChild(recCard);
  }

  /* ---------- 下一步 ---------- */
  wrap.appendChild(el('div', { class: 'express-actions' }, [
    el('a', { class: 'btn btn--solid', href: '#/', text: '进大厅做完整卷宗' }),
    el('a', { class: 'btn', href: '#/compare', text: '双人对比' }),
    el('button', {
      class: 'btn btn--ghost',
      type: 'button',
      text: `重做这 ${vol.questions.length} 题`,
      onclick: () => {
        const preview = previewResetExpress(state, vol, DATA);
        const bodyNodes = [];
        bodyNodes.push(el('p', {
          style: { margin: '0 0 10px', fontSize: '13px', lineHeight: '1.8', color: 'var(--text-secondary)' },
          text: `重做会清空这 ${preview.affectedAnswers || vol.questions.length} 道题的作答与遥测记录（含已同步写入对应正卷的原题），且无法撤销。`,
        }));
        if (preview.downgradedVolumes.length) {
          const warn = el('div', { class: 'reset-warn-box' }, [
            el('b', { text: `注意：以下 ${preview.downgradedVolumes.length} 卷已归档正卷将被退回「未完成」状态` }),
            el('div', { class: 'reset-warn-tags' }, preview.downgradedVolumes.map((v) => el('span', {
              class: 'reset-warn-tag',
              text: `VOL.${String(v.index).padStart(2, '0')} ${v.title}（清空 ${v.cleared} 题，剩余 ${v.remainingAfter}/${v.total}）`,
            }))),
          ]);
          bodyNodes.push(warn);
        } else if (preview.affectedVolumes.length) {
          bodyNodes.push(el('p', {
            class: 'sandbox__hint',
            text: `涉及未完成正卷：${preview.affectedVolumes.map((v) => `VOL.${String(v.index).padStart(2, '0')} ${v.title}`).join('、')}。`,
          }));
        }
        confirmDialog({
          title: preview.downgradedVolumes.length
            ? `强确认：清空并退回 ${preview.downgradedVolumes.length} 卷归档进度？`
            : `确认重做这 ${vol.questions.length} 题？`,
          sub: '由于极速版/主题快诊与十六正卷共享原题答案，清空重做会同步回退原卷对应作答。',
          body: el('div', {}, bodyNodes),
          confirmText: preview.downgradedVolumes.length ? '确认清空并退回' : '确认清空重做',
          danger: true,
          onConfirm: () => {
            resetExpress(state, vol, DATA);
            recompute({ silent: true });
            save(state, { immediate: true });
            toast('已清空对应作答，可重新开始');
            nav(vol.introRoute || '#/express');
          },
        });
      },
    }),
  ]));

  wrap.appendChild(el('p', {
    class: 'colophon',
    style: { marginTop: '26px' },
    text: `${vol.packId ? 'MICRO-DIAGNOSTIC' : 'EXPRESS'} · ${vol.questions.length} 题速写 · 全部计算在本地完成，无任何数据上传`,
  }));
}
