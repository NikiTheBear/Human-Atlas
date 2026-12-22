/* ============================================================
   SocialView.js — Phase 4 社交拓展实验室
   · JohariView：12 题印象盲盒（TA评）+ 四象限
   · SquadView：3–6 人群像星图
   ============================================================ */

import { el, round, toast, copyText, downloadText, uid } from '../core/utils.js';
import { radarSvg } from '../viz/radarSvg.js';
import { decodeSoulCode, encodeSoulCode, save, loadSavedPeers, savePeer } from '../core/storage.js';
import { buildSquadPrompt } from '../core/dossierCore.js';
import { downloadJohariPoster, downloadSquadPoster } from './Exporter.js';
import { openQrDialog } from './Dialogs.js';
import {
  JOHARI_DIMS, JOHARI_QUESTIONS, encodeJohari, decodeJohari,
  johariResult, aggregateJohariReplies, fillName,
} from '../core/johari.js';
import {
  assignRoles, roleMeta, affinityMatrix, coverage, squadCharter, SQUAD_ROLES,
} from '../core/squad.js';

const socialHead = (no, title, hint) => el('div', { class: 'rsec__head' }, [
  el('span', { class: 'rsec__no', text: no }),
  el('h2', { text: title }),
  hint ? el('p', { text: hint }) : null,
]);

/* ============================================================
   1 · 乔哈里窗
   ============================================================ */

export function renderJohari(root, ctx) {
  const { App, DATA, go } = ctx;
  const state = App.state;

  const parts = (location.hash || '').replace(/^#\//, '').split('/').filter(Boolean);
  // #/johari            → 发起（生成邀请链接）
  // #/johari/<HA4J码>    → 好友作答
  let code = null;
  if (parts[1] && /^HA4J-/i.test(parts[1])) {
    try { code = decodeURIComponent(parts[1]); } catch { code = parts[1]; }
  }

  root.classList.add('view');
  const wrap = el('div', { class: 'express-result' });
  root.appendChild(wrap);

  /* ---------- 好友作答模式 ---------- */
  if (code) {
    const dec = decodeJohari(code);
    if (!dec.ok) {
      wrap.appendChild(el('div', { class: 'empty' }, [
        el('h3', { text: '印象码无法解析' }),
        el('p', { text: dec.error }),
        el('a', { class: 'btn', href: '#/', text: '返回大厅' }),
      ]));
      return;
    }
    renderJohariGuest(wrap, dec, DATA);
    return;
  }

  /* ---------- 发起模式 ---------- */
  wrap.appendChild(el('nav', { class: 'social-subnav', 'aria-label': '关系实验室子导航' }, [
    el('a', { class: 'social-subnav__tab', href: '#/compare', text: '双人合盘 · 投射对照' }),
    el('a', { class: 'social-subnav__tab is-on', href: '#/johari', text: '印象盲盒 · 乔哈里窗' }),
    el('a', { class: 'social-subnav__tab', href: '#/squad', text: '群像星图 · 3–6 人小队' }),
  ]));

  const hero = el('div', { class: 'express-hero' });
  hero.appendChild(el('div', { class: 'express-hero__kicker', text: 'Johari · 印象盲盒' }));
  hero.appendChild(el('h1', { text: '别人眼中的你' }));
  hero.appendChild(el('p', {
    text: '生成一条邀请链接，让朋友凭直觉回答 12 道关于你的短题。'
      + '对方不需要自己测，90 秒就能答完。提交后会立刻画出一张「乔哈里窗」：'
      + '你们都知道的、只有你看见的、只有对方知道的，以及谁都没触及的。',
  }));
  wrap.appendChild(hero);

  const dims = JOHARI_DIMS.filter((d) => Number.isFinite(state.computedScores?.[d]));
  const stats = el('dl', { class: 'express-stats' });
  [
    ['题目', '12'],
    ['好友耗时', '约 90 秒'],
    ['可测维度', `${dims.length}`],
    ['需要你的数据', dims.length >= 8 ? '已就绪' : '不足'],
  ].forEach(([k, v]) => {
    stats.appendChild(el('div', { class: 'express-stat' }, [
      el('dt', { text: k }),
      el('dd', { text: v }),
    ]));
  });
  wrap.appendChild(stats);

  if (dims.length >= 8) {
    const jCode = encodeJohari(state.computedScores, state.nickname || '');
    const isFile = typeof location !== 'undefined' && location.protocol === 'file:';
    const url = `${location.origin}${location.pathname}#/johari/${jCode}`;

    if (isFile) {
      wrap.appendChild(el('p', {
        class: 'notice',
        style: { marginBottom: '12px' },
        html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="12" r="9"/><path d="M12 8v.01M12 11v5"/></svg><span>当前为本地离线单文件模式，<code>file://</code> 链接无法直接发给他人；请点击下方「复制印象码」发送 <code>HA4J-</code> 短码给好友。</span>',
      }));
    }

    const linkBox = el('div', { class: 'code-box', text: isFile ? jCode : url });
    wrap.appendChild(linkBox);

    wrap.appendChild(el('div', { class: 'express-actions' }, [
      !isFile ? el('button', {
        class: 'btn btn--solid',
        type: 'button',
        text: '复制邀请链接',
        onclick: async () => {
          const ok = await copyText(url);
          toast(ok ? '已复制，发给朋友即可' : '复制失败，请手动选择');
        },
      }) : null,
      el('button', {
        class: isFile ? 'btn btn--solid' : 'btn',
        type: 'button',
        text: '复制印象码',
        onclick: async () => {
          const ok = await copyText(jCode);
          toast(ok ? '已复制 HA4J- 短码' : '复制失败');
        },
      }),
      el('button', {
        class: 'btn',
        type: 'button',
        text: '面对面扫码盲猜',
        onclick: () => openQrDialog({
          title: '印象盲盒 · 面对面扫码',
          sub: isFile ? '离线单文件模式：扫码复制 HA4J- 印象码' : '朋友手机扫码即可直接盲猜 12 题',
          text: isFile ? jCode : url,
          note: '二维码由浏览器纯本地算法即时绘制，不经过任何外部服务器。',
        }),
      }),
      el('a', { class: 'btn btn--ghost', href: '#/', text: '返回大厅' }),
    ]));

    wrap.appendChild(el('p', {
      class: 'notice',
      style: { marginTop: '18px' },
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="12" r="9"/><path d="M12 8v.01M12 11v5"/></svg><span>印象码只包含你的 12 个维度分数与昵称，不含任何答题原文。好友提交后会得到一条 <code>HA4J-</code> 回传码，发回给你后在下方粘贴即可拆开盲盒。</span>',
    }));

    /* ---------- 拆开好友回传盲盒（单人四象限 + 多好友共识与情境分歧） ---------- */
    wrap.appendChild(buildJohariInbox(state, DATA));
  } else {
    wrap.appendChild(el('p', {
      class: 'sandbox__hint',
      style: { marginTop: '16px' },
      text: '你的核心显性维度还不够（至少需要 8 个）。先完成 2–3 卷再来生成你自己的印象盲盒邀请。',
    }));
    wrap.appendChild(el('div', { class: 'express-actions' }, [
      el('a', { class: 'btn btn--solid', href: '#/', text: '去作答' }),
    ]));
  }

  /* ---------- 收到好友的 HA4J- 印象码：直接进入盲猜（不要求本人已测） ---------- */
  const guestCard = el('section', { class: 'johari-box', id: 'johari-guest-entry' });
  guestCard.appendChild(socialHead('GO', '收到朋友的印象码？', '粘贴朋友发来的 HA4J- 印象码（或整条邀请链接），直接帮 TA 盲猜 12 题'));
  const guestInput = el('textarea', {
    class: 'field field--code',
    rows: '2',
    placeholder: '粘贴 HA4J-xxxxxxx 或含 #/johari/HA4J-... 的邀请链接',
  });
  const goGuest = () => {
    const raw = guestInput.value.trim();
    const m = raw.match(/HA4J-[A-Za-z0-9\-_\s]+/i);
    const candidate = m ? m[0].replace(/\s+/g, '') : raw.replace(/\s+/g, '');
    const dec = decodeJohari(candidate);
    if (!dec.ok) {
      toast(dec.error || '未识别到有效的 HA4J- 印象码');
      return;
    }
    go(`#/johari/${encodeURIComponent(candidate)}`);
  };
  guestCard.appendChild(guestInput);
  guestCard.appendChild(el('div', { class: 'express-actions', style: { marginTop: '12px' } }, [
    el('button', {
      class: 'btn btn--sm btn--solid',
      type: 'button',
      text: '进入盲猜 12 题 →',
      onclick: goGuest,
    }),
  ]));
  wrap.appendChild(guestCard);
}

const JOHARI_RELATIONS = ['朋友', '伴侣', '挚友', '同事', '家人'];

function buildJohariInbox(state, DATA) {
  const sec = el('section', { class: 'johari-box', id: 'johari-inbox' });
  sec.appendChild(socialHead(
    '01',
    '拆开好友回传盲盒',
    '粘贴 1–N 位好友发回的 HA4J- 回传码；2 位及以上自动生成多视角共识窗与「情境面具分歧榜」',
  ));

  const codeTa = el('textarea', {
    class: 'field field--code',
    rows: '2',
    placeholder: '粘贴好友回传的 HA4J- 码（可多次添加不同关系圈的好友）',
  });
  const nameIn = el('input', {
    class: 'field',
    type: 'text',
    maxlength: '12',
    placeholder: '好友称呼（留空自动读取）',
    style: { maxWidth: '200px' },
  });
  let relPick = JOHARI_RELATIONS[0];
  const relRow = el('div', { class: 'johari-rels' });
  const relBtns = [];
  JOHARI_RELATIONS.forEach((rel) => {
    const b = el('button', {
      type: 'button',
      class: `johari-rel-pill${rel === relPick ? ' is-on' : ''}`,
      text: rel,
      onclick: () => {
        relPick = rel;
        relBtns.forEach((x) => x.classList.toggle('is-on', x.textContent === rel));
      },
    });
    relBtns.push(b);
    relRow.appendChild(b);
  });

  const board = el('div', { class: 'johari-inbox__board' });
  let activeKey = 'consensus';

  const addBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--solid',
    text: '拆开并归档',
    onclick: () => {
      const raw = codeTa.value.trim();
      const m = raw.match(/HA4J-[A-Za-z0-9\-_\s]+/i);
      const clean = (m ? m[0] : raw).replace(/\s+/g, '');
      const dec = decodeJohari(clean);
      if (!dec.ok) {
        toast(dec.error || '回传码无法解析');
        return;
      }
      const list = Array.isArray(state.johariReplies) ? state.johariReplies : [];
      state.johariReplies = list;
      const label = nameIn.value.trim()
        || (dec.nickname && dec.nickname !== state.nickname ? dec.nickname : '')
        || `${relPick} ${list.length + 1}`;

      const existIdx = list.findIndex((r) => r.code === clean);
      const entry = {
        id: existIdx >= 0 ? list[existIdx].id : uid('jr'),
        name: label,
        relation: relPick,
        code: clean,
        scores: dec.scores,
        addedAt: Date.now(),
      };
      if (existIdx >= 0) list[existIdx] = entry;
      else list.push(entry);

      save(state, { immediate: true });
      codeTa.value = '';
      nameIn.value = '';
      activeKey = list.length >= 2 ? 'consensus' : entry.id;
      toast(existIdx >= 0 ? `已更新「${label}」的印象回传` : `已拆开「${label}」的印象盲盒`);
      paint();
    },
  });

  sec.appendChild(el('div', { class: 'johari-inbox__form' }, [
    codeTa,
    el('div', { class: 'johari-inbox__meta' }, [nameIn, relRow, addBtn]),
  ]));
  sec.appendChild(board);

  function paint() {
    board.innerHTML = '';
    const replies = Array.isArray(state.johariReplies) ? state.johariReplies : [];
    if (!replies.length) {
      board.appendChild(el('p', {
        class: 'sandbox__hint',
        text: '还没有拆开过好友回传码。把上方链接发给朋友，收到 TA 的回传码后粘在这里即可。',
      }));
      return;
    }

    const agg = aggregateJohariReplies(state.computedScores, replies);
    if (agg.count === 1) activeKey = agg.items[0].id;
    else if (activeKey !== 'consensus' && !agg.items.some((x) => x.id === activeKey)) {
      activeKey = 'consensus';
    }

    // 视图切换胶囊 + 删除
    const tabBar = el('div', { class: 'johari-tabs' });
    if (agg.count >= 2) {
      tabBar.appendChild(el('button', {
        type: 'button',
        class: `johari-tab${activeKey === 'consensus' ? ' is-on' : ''}`,
        text: `多视角共识（${agg.count} 位）`,
        onclick: () => { activeKey = 'consensus'; paint(); },
      }));
    }
    agg.items.forEach((it) => {
      const wrapBtn = el('span', { class: `johari-tab-wrap${activeKey === it.id ? ' is-on' : ''}` });
      wrapBtn.appendChild(el('button', {
        type: 'button',
        class: 'johari-tab-btn',
        text: `${it.name} · ${it.relation}`,
        onclick: () => { activeKey = it.id; paint(); },
      }));
      wrapBtn.appendChild(el('button', {
        type: 'button',
        class: 'johari-tab-del',
        'aria-label': `移除 ${it.name}`,
        text: '×',
        onclick: () => {
          state.johariReplies = state.johariReplies.filter((x) => x.id !== it.id);
          save(state, { immediate: true });
          toast(`已移除「${it.name}」`);
          paint();
        },
      }));
      tabBar.appendChild(wrapBtn);
    });
    board.appendChild(tabBar);

    const isConsensus = activeKey === 'consensus' && agg.count >= 2;
    const currentItem = isConsensus ? null : agg.items.find((x) => x.id === activeKey) || agg.items[0];
    const viewRes = isConsensus ? agg.consensus : currentItem.result;
    const viewTitle = isConsensus
      ? `多视角共识乔哈里窗（${agg.count} 位好友均值）`
      : `${currentItem.name}（${currentItem.relation}）眼中的你`;

    renderQuadrantGrid(board, viewRes, DATA, {
      title: viewTitle,
      hint: Number.isFinite(viewRes.agreement)
        ? `${isConsensus ? '群体平均视角' : `${currentItem.name} 视角`}与你自评一致度 ${viewRes.agreement}%`
        : '',
      scoreCaption: '格式为：你的自评分 / 好友看到的（均值）',
    });

    board.appendChild(el('p', {
      class: 'sandbox__lead',
      text: summaryForSelf(viewRes, isConsensus ? `这 ${agg.count} 位朋友` : currentItem.name),
    }));

    const exportInboxJohari = async (theme, btn, idle) => {
      btn.disabled = true;
      btn.textContent = '绘制中…';
      try {
        const fname = await downloadJohariPoster({
          title: viewTitle,
          subtitle: Number.isFinite(viewRes.agreement) ? `内外一致度 ${viewRes.agreement}% · ${state.nickname || '个人档案'}` : '',
          res: viewRes,
          summary: summaryForSelf(viewRes, isConsensus ? `这 ${agg.count} 位朋友` : currentItem.name),
          divergences: isConsensus ? agg.divergences : [],
          dimMap: DATA.dimMap,
        }, { theme });
        toast(`已保存 ${fname}`);
      } catch (err) {
        console.error(err);
        toast('战报图生成失败');
      }
      btn.textContent = idle;
      btn.disabled = false;
    };
    board.appendChild(el('div', { class: 'cmp-share-bar', id: 'johari-inbox-share' }, [
      el('span', { class: 'cmp-share-bar__label', text: '导出乔哈里窗战报 PNG：' }),
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--solid',
        text: '象牙盲盒卡',
        onclick: (e) => exportInboxJohari('light', e.currentTarget, '象牙盲盒卡'),
      }),
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--ghost',
        text: '黑金盲盒卡',
        onclick: (e) => exportInboxJohari('dark', e.currentTarget, '黑金盲盒卡'),
      }),
    ]));

    // 多好友情境面具分歧榜
    if (agg.count >= 2 && agg.divergences.length) {
      const divBox = el('div', { class: 'johari-div' });
      divBox.appendChild(el('div', { class: 'section-head' }, [
        el('h3', { text: '情境面具分歧榜' }),
        el('div', { class: 'section-head__hint', text: '不同关系里的朋友对你的判断反差越大，越可能存在情境面具切换' }),
      ]));
      const divList = el('div', { class: 'johari-div__list' });
      agg.divergences.slice(0, 5).forEach((d) => {
        divList.appendChild(el('div', { class: 'johari-div__row' }, [
          el('div', { class: 'johari-div__head' }, [
            el('b', { text: labelOfLocal(d.dim, DATA) }),
            el('span', { class: 'johari-div__spread', text: `反差 ${d.spread} 分 · 你自评 ${d.self ?? '—'}` }),
          ]),
          el('div', {
            class: 'johari-div__detail',
            text: `${d.maxBy.name}（${d.maxBy.relation}）眼里 ${d.max} vs ${d.minBy.name}（${d.minBy.relation}）眼里 ${d.min}`,
          }),
        ]));
      });
      divBox.appendChild(divList);
      board.appendChild(divBox);
    }
  }

  paint();
  return sec;
}

function renderQuadrantGrid(container, res, DATA, { title, hint, scoreCaption }) {
  container.appendChild(el('div', { class: 'section-head' }, [
    el('h2', { text: title }),
    el('div', { class: 'section-head__hint', text: hint || '' }),
  ]));

  const grid = el('div', { class: 'johari-grid' });
  const cell = (key, cellTitle, sub, rows, no) => {
    const c = el('div', { class: `johari-cell is-${key}` });
    c.appendChild(el('div', { class: 'johari-cell__top' }, [
      el('span', { class: 'johari-cell__no', text: no }),
      el('h3', { text: cellTitle }),
    ]));
    c.appendChild(el('p', { class: 'johari-cell__sub', text: sub }));
    if (!rows.length) {
      c.appendChild(el('p', { class: 'sandbox__hint', text: '这一区目前是空的。' }));
    } else {
      const list = el('div', { class: 'johari-cell__list' });
      rows.forEach((r) => {
        list.appendChild(el('div', { class: 'johari-cell__row' }, [
          el('span', { text: labelOfLocal(r.dim, DATA) }),
          el('b', { text: `${r.self} / ${r.friend}` }),
        ]));
      });
      c.appendChild(list);
      c.appendChild(el('p', {
        class: 'sandbox__hint',
        style: { marginTop: '8px' },
        text: scoreCaption,
      }));
    }
    return c;
  };

  grid.appendChild(cell('open', '公开区', '你们看法一致的地方', res.open, '01'));
  grid.appendChild(cell('blind', '盲区', '好友看见、你自己没注意到的', res.blind, '02'));
  grid.appendChild(cell('facade', '隐藏区', '你心里很强、但藏得较深的', res.facade, '03'));
  grid.appendChild(cell('unknown', '未知潜能区', '双方都尚未触及的留白', res.unknown, '04'));
  container.appendChild(grid);
}

function summaryForSelf(res, fromName) {
  const parts = [`基于 ${fromName} 的反馈：`];
  if (res.blind.length) {
    parts.push(`有 ${res.blind.length} 处进入了「盲区」——这是你在别人面前显露、但自己未必察觉的气质。`);
  }
  if (res.facade.length) {
    parts.push(`另有 ${res.facade.length} 处在「隐藏区」——你内在其实很强，但平时不太向对方展示。`);
  }
  if (!res.blind.length && !res.facade.length) {
    parts.push('对方眼中的你与你对自己的认知高度重合，你在这个关系里几乎不戴面具。');
  }
  return parts.join('');
}

function renderJohariGuest(wrap, dec, DATA) {
  const name = dec.nickname || '这位朋友';
  const picks = {};
  let submitted = false;

  const hero = el('div', { class: 'express-hero' });
  hero.appendChild(el('div', { class: 'express-hero__kicker', text: 'Johari · 印象盲盒' }));
  const known = Boolean(dec.nickname);
  hero.appendChild(el('h1', { text: `${name} 想看看你眼中的${known ? 'TA' : '这位朋友'}` }));
  hero.appendChild(el('p', {
    text: '下面 12 道题都不需要你想太多，凭第一印象选一个最像的即可。'
      + '你答的不是自己，是对方。全部答完后会立刻画出一张四象限图。',
  }));
  wrap.appendChild(hero);

  const form = el('div', { class: 'johari-form' });
  wrap.appendChild(form);

  const resultBox = el('div', { class: 'johari-result' });
  wrap.appendChild(resultBox);

  JOHARI_QUESTIONS.forEach((q, qi) => {
    const card = el('div', { class: 'johari-q', dataset: { dim: q.dim } });
    card.appendChild(el('div', { class: 'johari-q__no', text: `Q ${String(qi + 1).padStart(2, '0')}` }));
    card.appendChild(el('p', { class: 'johari-q__prom', text: fillName(q.prom, dec.nickname) }));

    const opts = el('div', { class: 'johari-q__opts' });
    q.opts.forEach((text, oi) => {
      const btn = el('button', {
        class: 'johari-opt',
        type: 'button',
        text: fillName(text, dec.nickname),
        onclick: () => {
          picks[q.dim] = oi;
          opts.querySelectorAll('.johari-opt').forEach((b) => b.classList.remove('is-sel'));
          btn.classList.add('is-sel');
          card.classList.add('is-done');
          checkReady();
        },
      });
      opts.appendChild(btn);
    });
    card.appendChild(opts);
    form.appendChild(card);
  });

  const guestNameInput = el('input', {
    class: 'field',
    type: 'text',
    maxlength: '12',
    placeholder: '你的称呼（选填，会写入回传码方便对方识别）',
    style: { maxWidth: '340px', marginBottom: '14px' },
  });

  const submitBtn = el('button', {
    class: 'btn btn--solid',
    type: 'button',
    text: '还没答完',
    disabled: true,
    onclick: () => {
      if (submitted) return;
      submitted = true;
      const guesses = JOHARI_DIMS
        .filter((d) => picks[d] !== undefined)
        .map((d) => ({ dim: d, pick: picks[d] }));
      showQuadrants(resultBox, dec, guesses, DATA, name, guestNameInput.value.trim());
      submitBtn.disabled = true;
      submitBtn.textContent = '已完成';
      resultBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
  });

  wrap.appendChild(el('div', { style: { marginTop: '18px' } }, [guestNameInput]));
  wrap.appendChild(el('div', { class: 'express-actions' }, [submitBtn]));

  function checkReady() {
    const n = Object.keys(picks).length;
    if (n < JOHARI_DIMS.length) {
      submitBtn.textContent = `还剩 ${JOHARI_DIMS.length - n} 题`;
      submitBtn.disabled = true;
    } else {
      submitBtn.textContent = '揭晓四象限';
      submitBtn.disabled = false;
    }
  }
  checkReady();
}

function showQuadrants(box, dec, guesses, DATA, name, guestName = '') {
  box.innerHTML = '';
  const res = johariResult(dec.scores, guesses);

  renderQuadrantGrid(box, res, DATA, {
    title: '乔哈里窗',
    hint: Number.isFinite(res.agreement) ? `你眼中的TA vs TA眼中的自己，一致度 ${res.agreement}%` : '',
    scoreCaption: '格式为：TA自己的分 / 你猜的分',
  });

  box.appendChild(el('p', { class: 'sandbox__lead', text: summaryOf(res, name) }));

  /* 回传码：优先写入作答好友自己的称呼，方便发起者拆盲盒时直接认出是谁 */
  const backCode = encodeJohari(
    Object.fromEntries([...res.open, ...res.blind, ...res.facade, ...res.unknown].map((r) => [r.dim, r.friend])),
    guestName || name,
  );

  box.appendChild(el('div', { class: 'express-actions' }, [
    el('button', {
      class: 'btn btn--solid',
      type: 'button',
      text: '复制回传码',
      onclick: async () => {
        const ok = await copyText(backCode);
        toast(ok ? '已复制，把它发回给 TA' : '复制失败');
      },
    }),
    el('button', {
      class: 'btn',
      type: 'button',
      text: '保存战报 PNG',
      onclick: async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = '绘制中…';
        try {
          const curTheme = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
          const fname = await downloadJohariPoster({
            title: `你眼中的 ${name}`,
            subtitle: Number.isFinite(res.agreement) ? `你眼中的TA vs TA自评一致度 ${res.agreement}%` : '',
            res,
            summary: summaryOf(res, name),
            dimMap: DATA.dimMap,
          }, { theme: curTheme });
          toast(`已保存 ${fname}`);
        } catch (err) {
          console.error(err);
          toast('战报图生成失败');
        }
        btn.textContent = '保存战报 PNG';
        btn.disabled = false;
      },
    }),
    el('button', {
      class: 'btn btn--ghost',
      type: 'button',
      text: '下载结果',
      onclick: () => {
        downloadText(
          `johari-${Date.now()}.txt`,
          `乔哈里窗 · ${name}\n一致度 ${res.agreement}%\n\n公开区 ${res.open.length} · 盲区 ${res.blind.length} · 隐藏区 ${res.facade.length} · 未知 ${res.unknown.length}\n\n回传码：${backCode}`,
          'text/plain;charset=utf-8',
        );
        toast('已下载');
      },
    }),
  ]));
}

function labelOfLocal(dim, DATA) {
  return DATA.dimMap?.[dim]?.name || dim;
}

function summaryOf(res, name) {
  const parts = [];
  if (res.blind.length) {
    parts.push(`你看见了 ${res.blind.length} 处TA自己没注意的地方——这通常是TA在别人面前比在自己心里更清楚的部分。`);
  }
  if (res.facade.length) {
    parts.push(`另有 ${res.facade.length} 处TA很强，但藏得比较好，你这次没接住。`);
  }
  if (res.unknown.length > 4) {
    parts.push('还有不少留白，说明这些题不足以覆盖TA的全部。');
  }
  parts.unshift(`这是 ${name} 在一个人眼里的一个切面，不是结论。`);
  return parts.join('');
}

/* ============================================================
   2 · 群像星图
   ============================================================ */

export function renderSquad(root, ctx) {
  const { App, DATA } = ctx;

  root.classList.add('view');
  const wrap = el('div', { class: 'express-result' });
  root.appendChild(wrap);

  wrap.appendChild(el('nav', { class: 'social-subnav', 'aria-label': '关系实验室子导航' }, [
    el('a', { class: 'social-subnav__tab', href: '#/compare', text: '双人合盘 · 投射对照' }),
    el('a', { class: 'social-subnav__tab', href: '#/johari', text: '印象盲盒 · 乔哈里窗' }),
    el('a', { class: 'social-subnav__tab is-on', href: '#/squad', text: '群像星图 · 3–6 人小队' }),
  ]));

  const hero = el('div', { class: 'express-hero' });
  hero.appendChild(el('div', { class: 'express-hero__kicker', text: 'Squad · 群像星图' }));
  hero.appendChild(el('h1', { text: '一支队伍的形状' }));
  hero.appendChild(el('p', {
    text: '把 3–6 份存档码放在一起。系统会给每个人分配一个隐形生态位，'
      + '算出一张两两之间的缘分矩阵，并指出整支队伍共同缺的那块板。',
  }));
  wrap.appendChild(hero);

  const box = el('div', { class: 'squad-input' });
  wrap.appendChild(box);

  const rows = [];
  const resultBox = el('div', { class: 'squad-result' });
  wrap.appendChild(resultBox);

  const slotList = el('div', { class: 'squad-slots' });
  box.appendChild(slotList);

  function addSlot(idx) {
    const ta = el('textarea', {
      class: 'field field--code',
      rows: '2',
      placeholder: `第 ${idx + 1} 个人的 HA4- 存档码`,
    });
    const nameInput = el('input', {
      class: 'field',
      type: 'text',
      maxlength: '8',
      placeholder: '称呼（可空）',
      style: { maxWidth: '140px' },
    });
    const row = el('div', { class: 'squad-slot' }, [
      el('span', { class: 'squad-slot__no', text: String(idx + 1) }),
      ta,
      nameInput,
    ]);
    rows.push({ ta, nameInput, row });
    slotList.appendChild(row);
    return rows[rows.length - 1];
  }

  for (let i = 0; i < 3; i += 1) addSlot(i);

  // 本人有数据时自动预填第 1 槽
  const state = App?.state;
  const selfHasData = Boolean(
    state && (
      (state.completedVolumes || []).length > 0
      || Object.values(state.computedScores || {}).some(Number.isFinite)
    ),
  );
  if (selfHasData) {
    try {
      const selfCode = encodeSoulCode(state, DATA.dimOrder);
      rows[0].ta.value = selfCode;
      if (state.nickname) rows[0].nameInput.value = state.nickname.slice(0, 8);
    } catch { /* ignore */ }
  }

  /* ---------- 关系簿快捷填入 ---------- */
  const peerBar = el('div', { class: 'peer-book', id: 'squad-peer-book' });
  const peerChips = el('div', { class: 'peer-book__list' });
  function fillCodeIntoSlot(code, name) {
    if (rows.some((r) => r.ta.value.replace(/\s+/g, '') === code)) {
      toast(`「${name}」已在列表中`);
      return;
    }
    let target = rows.find((r) => !r.ta.value.trim());
    if (!target) {
      if (rows.length >= 6) { toast('最多 6 人，请先清空一栏'); return; }
      target = addSlot(rows.length);
    }
    target.ta.value = code;
    if (name && !target.nameInput.value.trim()) target.nameInput.value = name.slice(0, 8);
    toast(`已填入「${name}」`);
  }
  function paintPeers() {
    peerChips.innerHTML = '';
    const peers = loadSavedPeers();
    if (!peers.length) {
      peerChips.appendChild(el('span', {
        class: 'peer-book__empty',
        text: '关系簿暂无收藏成员；生成群像前可点右侧按钮把已填成员一键收藏。',
      }));
      return;
    }
    peers.forEach((p) => {
      peerChips.appendChild(el('button', {
        type: 'button',
        class: 'peer-chip peer-chip__pick',
        text: `+ ${p.name}（${p.relation}）`,
        onclick: () => fillCodeIntoSlot(p.code, p.name),
      }));
    });
  }
  peerBar.appendChild(el('div', { class: 'peer-book__head' }, [
    el('span', { class: 'peer-book__title', text: '从本地关系簿快速填入' }),
    el('button', {
      type: 'button',
      class: 'btn btn--xs btn--ghost',
      text: '收藏已填成员到关系簿',
      onclick: () => {
        let savedCount = 0;
        rows.forEach((r, idx) => {
          if (idx === 0 && selfHasData) return;
          const raw = r.ta.value.replace(/\s+/g, '');
          if (!raw) return;
          const dec = decodeSoulCode(raw, DATA.dimOrder);
          if (!dec.ok) return;
          const res = savePeer({
            name: r.nameInput.value.trim() || dec.state.nickname || `成员 ${idx + 1}`,
            relation: '小队',
            code: raw,
          });
          if (res.ok) savedCount += 1;
        });
        paintPeers();
        toast(savedCount ? `已收藏 ${savedCount} 位成员到本地关系簿` : '没有可收藏的其他成员存档码');
      },
    }),
  ]));
  peerBar.appendChild(peerChips);
  paintPeers();
  box.appendChild(peerBar);

  box.appendChild(el('div', { class: 'express-actions' }, [
    el('button', {
      class: 'btn btn--sm',
      type: 'button',
      text: '+ 加一个人',
      onclick: () => {
        if (rows.length >= 6) { toast('最多 6 人'); return; }
        addSlot(rows.length);
      },
    }),
    el('button', {
      class: 'btn btn--solid',
      type: 'button',
      text: '生成群像',
      onclick: () => build(),
    }),
  ]));

  function build() {
    const members = [];
    const dimOrder = DATA.dimOrder;

    for (let slotIdx = 0; slotIdx < rows.length; slotIdx += 1) {
      const r = rows[slotIdx];
      const raw = r.ta.value.trim();
      if (!raw) continue;
      const dec = decodeSoulCode(raw, dimOrder);
      if (!dec.ok) { toast(`第 ${slotIdx + 1} 栏解析失败：${dec.error}`); return; }
      members.push({
        name: r.nameInput.value.trim() || dec.state.nickname || `成员 ${members.length + 1}`,
        state: dec.state,
      });
    }

    if (members.length < 3) { toast('至少需要 3 份有效存档码'); return; }

    resultBox.innerHTML = '';
    renderSquadResult(resultBox, members, DATA);
    resultBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function renderSquadResult(box, members, DATA) {
  const roles = assignRoles(members, DATA);
  const aff = affinityMatrix(members, DATA);
  const cov = coverage(members, DATA);
  const charter = squadCharter(members, roles, cov.gaps);

  /* ---- 群像星图专属战报 PNG ---- */
  const exportSquadPng = async (theme, btn, idle) => {
    btn.disabled = true;
    btn.textContent = '绘制中…';
    try {
      const fname = await downloadSquadPoster({
        members,
        roles,
        roleMetaFn: roleMeta,
        aff,
        cov,
        charter,
      }, { theme });
      toast(`已保存 ${fname}`);
    } catch (err) {
      console.error(err);
      toast('群像战报生成失败');
    }
    btn.textContent = idle;
    btn.disabled = false;
  };
  box.appendChild(el('div', { class: 'cmp-share-bar', id: 'squad-share-bar', style: { marginTop: '0', marginBottom: '22px' } }, [
    el('span', { class: 'cmp-share-bar__label', text: '导出小队群像星图战报 PNG：' }),
    el('button', {
      type: 'button',
      class: 'btn btn--sm btn--solid',
      text: '群像战报 · 象牙版',
      onclick: (e) => exportSquadPng('light', e.currentTarget, '群像战报 · 象牙版'),
    }),
    el('button', {
      type: 'button',
      class: 'btn btn--sm btn--ghost',
      text: '群像战报 · 黑金版',
      onclick: (e) => exportSquadPng('dark', e.currentTarget, '群像战报 · 黑金版'),
    }),
  ]));

  /* ---- 生态位 ---- */
  box.appendChild(socialHead('01', '小队生态位', `${members.length} 人 · 六种角色自动分配`));
  const roleGrid = el('div', { class: 'squad-roles' });
  roles.forEach((m) => {
    const meta = roleMeta(m.role);
    roleGrid.appendChild(el('div', { class: 'squad-role' }, [
      el('div', { class: 'squad-role__name', text: m.name }),
      el('div', { class: 'squad-role__tag', text: meta?.name || '—' }),
      el('p', { class: 'squad-role__desc', text: meta?.desc || '' }),
      el('span', { class: 'squad-role__fit', text: `契合 ${Math.round(m.roleFit)}` }),
    ]));
  });
  box.appendChild(roleGrid);

  /* ---- 缘分矩阵 ---- */
  if (aff.pairs.length) {
    box.appendChild(socialHead('02', '缘分热力矩阵', '数值为双人契合度，深色代表更合拍'));
    const table = el('table', { class: 'affinity' });
    const thead = el('thead');
    const hr = el('tr');
    hr.appendChild(el('th', { text: '' }));
    members.forEach((m) => hr.appendChild(el('th', { text: m.name })));
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = el('tbody');
    members.forEach((m, i) => {
      const tr = el('tr');
      tr.appendChild(el('th', { text: m.name }));
      members.forEach((_, j) => {
        const v = aff.matrix[i][j];
        const td = el('td');
        if (Number.isFinite(v)) {
          td.textContent = String(Math.round(v));
          td.style.background = `color-mix(in srgb, var(--gold) ${Math.round((v - 30) * 0.9)}%, transparent)`;
          if (i === j) td.style.opacity = '0.35';
        } else {
          td.textContent = '—';
        }
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    box.appendChild(table);

    if (aff.best) {
      box.appendChild(el('p', {
        class: 'sandbox__lead',
        text: `最合拍的两人：${members[aff.best.i].name} × ${members[aff.best.j].name}（${aff.best.score}）；`
          + `最需要留意的：${members[aff.worst.i].name} × ${members[aff.worst.j].name}（${aff.worst.score}）。`,
      }));
    }
  }

  /* ---- 覆盖与短板 ---- */
  box.appendChild(socialHead('03', '群体覆盖与共同短板', '这条轴有没有人在 60 分以上'));

  const covList = el('div', { class: 'squad-cov' });
  cov.rows.forEach((r) => {
    covList.appendChild(el('div', { class: `squad-cov__row${r.covered ? '' : ' is-gap'}` }, [
      el('span', { class: 'squad-cov__name', text: r.name }),
      el('span', { class: 'squad-cov__avg', text: `均 ${r.avg}` }),
      el('span', { class: 'squad-cov__max', text: `最高 ${r.max}` }),
      el('span', { class: 'squad-cov__tag', text: r.covered ? '已覆盖' : '缺口' }),
    ]));
  });
  box.appendChild(covList);

  /* ---- 公约 ---- */
  box.appendChild(socialHead('04', '小队相处公约', '从角色与缺口自动提炼'));
  const list = el('div', { class: 'squad-charter' });
  charter.forEach((line, i) => {
    list.appendChild(el('div', { class: 'squad-charter__item' }, [
      el('span', { class: 'squad-charter__no', text: String(i + 1).padStart(2, '0') }),
      el('p', { text: line }),
    ]));
  });
  box.appendChild(list);

  /* ---- 小队 AI 深度精读密文（含刻度防误读 SCALE_GUARD） ---- */
  const getSquadPrompt = () => buildSquadPrompt({
    members,
    roles,
    roleMetaFn: roleMeta,
    aff,
    cov,
    charter,
  });
  box.appendChild(el('div', { class: 'ai-prompt-bar', id: 'squad-ai-prompt' }, [
    el('div', {}, [
      el('b', { text: '小队群像 AI 精读密文（含刻度防误读）' }),
      el('p', { text: '已打包生态位分工、两两缘分矩阵、共同短板与相处公约，粘给大模型即可深度剖析团队动力学。' }),
    ]),
    el('div', { class: 'ai-prompt-bar__acts' }, [
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--solid',
        text: '复制小队密文',
        onclick: async () => {
          const ok = await copyText(getSquadPrompt());
          toast(ok ? '已复制小队 AI 精读密文' : '复制失败，请重试');
        },
      }),
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--ghost',
        text: '下载 .md',
        onclick: () => {
          downloadText(`human-atlas-squad-prompt-${Date.now()}.md`, getSquadPrompt(), 'text/markdown;charset=utf-8');
          toast('小队密文已下载');
        },
      }),
    ]),
  ]));
}
