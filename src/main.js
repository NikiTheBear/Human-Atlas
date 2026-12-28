/* ============================================================
   main.js — 应用启动 / Hash 路由 / 全局状态
   ============================================================ */

import {
  DIMENSIONS, VOLUMES, MIRRORS, ARCHETYPES, CROSS_RULES, PAIR_RULES,
  DIM_ORDER, DIM_MAP, EXPRESS,
} from './data/bundle.js';

import {
  load, save, reset, loadTheme, saveTheme, encodeSoulCode, decodeSoulCode,
  listProfiles, switchProfile,
} from './core/storage.js';

import { resolveEffectiveComputed } from './core/synthesizer.js';
import { el, qs, go, parseHash, toast } from './core/utils.js';

import { renderHub } from './components/VolumeHub.js';
import { renderQuiz } from './components/QuizRunner.js';
import { renderReport } from './components/ReportView.js';
import { renderCompare } from './components/CompareView.js';
import { renderExpressIntro, renderExpressResult } from './components/ExpressView.js';
import { renderJohari, renderJohariGuest, renderSquad } from './components/SocialView.js';
import { renderE2eeRoomJoin } from './components/E2eeRoomPanel.js';
import { renderGuide, guideSeen, markSeen } from './components/GuideView.js';
import { openProfilesDialog } from './components/Dialogs.js';
import { buildExpressVolume, seedFromVolumes } from './core/express.js';
import { getAdapter, LocalOnlyAdapter, CONSENT_COPY } from './core/cloudAdapter.js';

/* ------------------------------------------------------------
   数据装配
   ------------------------------------------------------------ */

export const DATA = {
  dimensions: DIMENSIONS,
  volumes: VOLUMES,
  mirrors: MIRRORS,
  archetypes: ARCHETYPES,
  crossRules: CROSS_RULES,
  pairRules: PAIR_RULES,
  dimOrder: DIM_ORDER,
  dimMap: DIM_MAP,
  values: DIMENSIONS.values || [],
  pressureStyles: DIMENSIONS.pressureStyles || [],
  express: EXPRESS,
};

export const VOL_IDS = Object.keys(VOLUMES).sort((a, b) => VOLUMES[a].index - VOLUMES[b].index);

/* ------------------------------------------------------------
   全局状态
   ------------------------------------------------------------ */

const FONT_SCALE_KEY = 'human-atlas::fontScale';

function loadFontScale() {
  try {
    return localStorage.getItem(FONT_SCALE_KEY) === 'lg' ? 'lg' : 'std';
  } catch {
    return 'std';
  }
}

function applyFontScale(scale) {
  const next = scale === 'lg' ? 'lg' : 'std';
  document.documentElement.setAttribute('data-font-scale', next);
  try { localStorage.setItem(FONT_SCALE_KEY, next); } catch { /* ignore */ }
  const btn = qs('#font-toggle');
  if (btn) {
    btn.textContent = next === 'lg' ? 'A-' : 'A+';
    btn.setAttribute('aria-pressed', String(next === 'lg'));
    btn.setAttribute('aria-label', next === 'lg' ? '切回标准字号' : '切换至舒朗大字号（112%）');
    btn.title = next === 'lg' ? '当前：舒朗大字（112%）' : '当前：标准字号（100%）';
  }
}

function showSwUpdateBar(detail) {
  if (!detail || typeof detail.apply !== 'function') return;
  if (document.getElementById('sw-update-bar')) return;
  const bar = el('div', { class: 'sw-update-bar no-print', id: 'sw-update-bar', role: 'status' }, [
    el('span', { text: '发现新版本档案引擎' }),
    el('button', {
      type: 'button',
      class: 'btn btn--xs btn--solid',
      text: '点击立即升级',
      onclick: () => {
        const applied = detail.apply();
        if (!applied) {
          toast('答题进行中暂不刷新，离开答题页后再点升级');
        }
      },
    }),
    el('button', {
      type: 'button',
      class: 'sw-update-bar__x',
      'aria-label': '暂不升级',
      text: '×',
      onclick: () => bar.remove(),
    }),
  ]);
  document.body.appendChild(bar);
}

export const App = {
  state: load(),
  theme: loadTheme(),
  fontScale: loadFontScale(),
  route: '',
};

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  App.theme = theme;
  saveTheme(theme);
  const btn = qs('#theme-toggle');
  if (btn) {
    btn.setAttribute('aria-label', theme === 'dark' ? '切换到光之纸境' : '切换到暗夜档案馆');
    btn.innerHTML = theme === 'dark'
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="12" cy="12" r="4.4"/><path d="M12 3v2.4M12 18.6V21M3 12h2.4M18.6 12H21M5.6 5.6l1.7 1.7M16.7 16.7l1.7 1.7M18.4 5.6l-1.7 1.7M7.3 16.7l-1.7 1.7"/></svg>`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M20.2 14.6A8.4 8.4 0 1 1 9.4 3.8a6.6 6.6 0 0 0 10.8 10.8Z"/></svg>`;
  }
}

/* ------------------------------------------------------------
   计分刷新
   ------------------------------------------------------------ */

/**
 * 重算并落盘。
 *
 * v5.2.2 关键修复（P0 · 导入存档码后报告页空态）：
 *   旧实现是 `s.computedScores = {}` 后再用 computeAll() 的结果回填。
 *   但 HA4- 存档码只带分数不带 answersByVolume，导入后 computeAll()
 *   对每个维度都返回 null，于是导入的 60–99 个维度被整对象洗白，
 *   报告页门禁（已测维度数 = 0）直接把用户拦成「档案尚未启封」。
 *   现在改用 resolveEffectiveComputed()：以已有分数为底盘，
 *   只用 live 中【有限】的值覆盖，null 永远不参与写入。
 */
export function recompute({ silent = true } = {}) {
  const s = App.state;

  const eff = resolveEffectiveComputed(s, DATA);

  s.computedScores = eff.scores;
  s.zScores = eff.zScores;

  s.maskIndex = eff.mask?.value === null || eff.mask?.value === undefined ? null : eff.mask.value;
  s.maskDetail = eff.maskDetail;

  // Top3 价值
  s.topValues = eff.topValues || [];

  // 压力退行态
  s.pressureStyle = eff.pressure || null;

  save(s, { immediate: silent });
  return eff.live;
}

/* ------------------------------------------------------------
   存档码
   ------------------------------------------------------------ */

export function soulCode() {
  return encodeSoulCode(App.state, DIM_ORDER);
}

export function importSoulCode(text, { merge = true } = {}) {
  const res = decodeSoulCode(text, DIM_ORDER);
  if (!res.ok) return res;

  const incoming = res.state;
  if (!merge) {
    App.state = { ...incoming, imported: true };
  } else {
    const s = App.state;
    s.nickname = s.nickname || incoming.nickname;
    s.completedVolumes = Array.from(new Set([...(s.completedVolumes || []), ...(incoming.completedVolumes || [])]));
    s.computedScores = { ...(incoming.computedScores || {}), ...(s.computedScores || {}) };
    s.maskIndex = Number.isFinite(s.maskIndex) ? s.maskIndex : incoming.maskIndex;
    if (!s.topValues?.length) s.topValues = incoming.topValues || [];
    s.imported = true;
    save(s, { immediate: true });
  }
  /* recompute() 现在走 resolveEffectiveComputed()，
     刚合并进来的导入分数不会再被空作答池洗掉。 */
  recompute({ silent: true });
  return { ok: true, state: App.state };
}

/* ------------------------------------------------------------
   外壳
   ------------------------------------------------------------ */

const BRAND_MARK = `<svg class="brand__mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
  <circle cx="16" cy="16" r="14" stroke="currentColor" stroke-width="0.8" opacity="0.45"/>
  <circle cx="16" cy="16" r="9.5" stroke="currentColor" stroke-width="0.6" opacity="0.28"/>
  <path d="M16 2v28M2 16h28" stroke="currentColor" stroke-width="0.5" opacity="0.22"/>
  <circle cx="16" cy="16" r="3.6" stroke="currentColor" stroke-width="1"/>
  <path d="M16 7.5v2M16 22.5v2M7.5 16h2M22.5 16h2" stroke="currentColor" stroke-width="0.9"/>
</svg>`;

function refreshProfileBadge() {
  const badge = qs('#profile-badge');
  if (!badge) return;
  const profiles = listProfiles();
  if (profiles.length < 2) {
    badge.style.display = 'none';
    badge.textContent = '';
    return;
  }
  const active = profiles.find((p) => p.active) || profiles[0];
  badge.style.display = '';
  badge.textContent = active.label;
  badge.title = `当前档案：${active.label}（点击切换）`;
}

export function switchActiveProfile(id) {
  const res = switchProfile(id);
  if (!res.ok) return res;
  App.state = res.state;
  recompute({ silent: true });
  refreshProfileBadge();
  render(parseHash());
  return res;
}

function mountShell() {
  const app = qs('#app');
  app.innerHTML = '';

  /* 键盘用户跳过顶栏直达主内容。
     默认移出视口，聚焦时才出现 —— 不影响视觉，只在需要时存在。 */
  app.appendChild(el('a', {
    class: 'skip-link',
    href: '#view-root',
    text: '跳到主内容',
  }));

  const masthead = el('header', { class: 'masthead' });
  const inner = el('div', { class: 'masthead__inner' });

  const brand = el('a', {
    class: 'brand',
    href: '#/',
    'aria-label': '返回卷宗大厅',
    onclick: () => markSeen(),
  });
  brand.innerHTML = `${BRAND_MARK}
    <span class="brand__name">人性全息图谱</span>
    <span class="brand__latin">The Human Atlas</span>`;
  inner.appendChild(brand);

  const nav = el('nav', { class: 'masthead__nav', 'aria-label': '主导航' });

  const navItems = [
    { href: '#/guide', label: '导览', key: 'guide' },
    { href: '#/', label: '卷宗大厅', key: 'hub' },
    { href: '#/report', label: '全息报告', key: 'report' },
    { href: '#/compare', label: '关系实验室', key: 'compare' },
  ];

  navItems.forEach((it) => {
    nav.appendChild(el('a', {
      class: 'nav-btn nav-btn--text',
      href: it.href,
      dataset: { nav: it.key },
      onclick: it.key === 'hub' ? () => markSeen() : null,
    }, [el('span', { class: 'nav-btn__label', text: it.label })]));
  });

  const profileBadge = el('button', {
    class: 'profile-badge',
    id: 'profile-badge',
    type: 'button',
    style: { display: 'none' },
    onclick: () => openProfilesDialog({
      onSwitch: (id) => switchActiveProfile(id),
      onChanged: refreshProfileBadge,
    }),
  });
  nav.appendChild(profileBadge);

  const fontBtn = el('button', {
    class: 'font-toggle',
    id: 'font-toggle',
    type: 'button',
    onclick: () => {
      const next = document.documentElement.getAttribute('data-font-scale') === 'lg' ? 'std' : 'lg';
      App.fontScale = next;
      applyFontScale(next);
    },
  });
  nav.appendChild(fontBtn);

  const themeBtn = el('button', {
    class: 'theme-toggle',
    id: 'theme-toggle',
    type: 'button',
    onclick: () => applyTheme(App.theme === 'dark' ? 'light' : 'dark'),
  });
  nav.appendChild(themeBtn);

  inner.appendChild(nav);
  masthead.appendChild(inner);
  app.appendChild(masthead);

  const main = el('main', { id: 'view-root', class: 'page' });
  app.appendChild(main);

  applyTheme(App.theme);
  applyFontScale(App.fontScale);
  refreshProfileBadge();
  window.addEventListener('ha:sw-update', (e) => showSwUpdateBar(e.detail));

  // 键盘快捷键：T 切换主题
  window.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) return;
    if (e.key === 't' || e.key === 'T') {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      applyTheme(App.theme === 'dark' ? 'light' : 'dark');
    }
  });
}

export function setActiveNav(key) {
  document.querySelectorAll('[data-nav]').forEach((n) => {
    if (n.dataset.nav === key) n.setAttribute('aria-current', 'page');
    else n.removeAttribute('aria-current');
  });
}

/* ------------------------------------------------------------
   路由
   ------------------------------------------------------------ */

function render(route) {
  const root = qs('#view-root');
  if (!root) return;
  document.body.classList.remove('is-immersive');
  root.innerHTML = '';
  root.className = 'page';

  const { parts } = route;
  const head = parts[0] || '';

  if (head === 'guide') {
    setActiveNav('guide');
    root.className = 'page page--guide';
    renderGuide(root, { App, DATA, VOL_IDS, go });
    return;
  }

  if (head === '' || head === 'hub') {
    /* 新访客进根路由先看导览；有进度或已看过直接进大厅。 */
    const s = App.state;
    const has = (o) => Object.keys(o || {}).length > 0;
    const hasProgress = s.completedVolumes?.length > 0 || has(s.inProgress) || has(s.answersByVolume)
      || Object.values(s.computedScores || {}).some(Number.isFinite);

    if (!hasProgress && !guideSeen()) {
      setActiveNav('guide');
      root.className = 'page page--guide';
      renderGuide(root, { App, DATA, VOL_IDS, go });
      return;
    }

    setActiveNav('hub');
    renderHub(root, { App, DATA, VOL_IDS, recompute, soulCode, importSoulCode, switchActiveProfile, refreshProfileBadge, go });
    return;
  }

  if (head === 'vol' && parts[1]) {
    setActiveNav('hub');
    root.className = 'page page--narrow';
    renderQuiz(root, { App, DATA, volId: parts[1], mode: 'intro', recompute, go });
    return;
  }

  // 乔哈里窗 / 群像星图（归属「关系实验室」导航）
  if (head === 'johari') {
    setActiveNav('compare');
    root.className = 'page';
    renderJohari(root, { App, DATA, go });
    return;
  }

  if (head === 'squad') {
    setActiveNav('compare');
    root.className = 'page';
    renderSquad(root, { App, DATA, go });
    return;
  }

  // 极速模式：入口 / 答题 / 简报（含主题 10 题切面微诊断）
  if (head === 'express') {
    document.body.classList.remove('is-immersive');
    if (parts[1] === 'pack' && parts[2]) {
      const packId = parts[2];
      const action = parts[3] || '';
      if (action === 'quiz') {
        root.className = 'page page--narrow page--immersive';
        document.body.classList.add('is-immersive');
        const vol = buildExpressVolume(DATA, DATA.express, packId);
        const dataWithExpress = { ...DATA, volumes: { ...DATA.volumes, [vol.volume_id]: vol } };
        seedFromVolumes(App.state, vol);
        renderQuiz(root, {
          App,
          DATA: dataWithExpress,
          volId: vol.volume_id,
          mode: 'run',
          recompute,
          go,
        });
        return;
      }
      if (action === 'result') {
        root.className = 'page';
        renderExpressResult(root, { App, DATA, recompute, soulCode, go, packId });
        return;
      }
      root.className = 'page';
      renderExpressIntro(root, { App, DATA, go, packId });
      return;
    }
    if (parts[1] === 'quiz') {
      root.className = 'page page--narrow page--immersive';
      document.body.classList.add('is-immersive');
      const vol = buildExpressVolume(DATA, DATA.express);
      // 只把虚拟卷挂进 DATA，App.state 保持同一个引用 ——
      // 否则 renderQuiz 里的 save() 会写入一份副本，进度就存不回来了。
      const dataWithExpress = { ...DATA, volumes: { ...DATA.volumes, [vol.volume_id]: vol } };
      seedFromVolumes(App.state, vol);
      renderQuiz(root, {
        App,
        DATA: dataWithExpress,
        volId: vol.volume_id,
        mode: 'run',
        recompute,
        go,
      });
      return;
    }
    if (parts[1] === 'result') {
      root.className = 'page';
      renderExpressResult(root, { App, DATA, recompute, soulCode, go });
      return;
    }
    root.className = 'page';
    renderExpressIntro(root, { App, DATA, go });
    return;
  }

  if (head === 'quiz' && parts[1]) {
    setActiveNav('hub');
    root.className = 'page page--narrow page--immersive';
    // 沉浸模式：收起顶栏冗余入口，答题区独占整屏
    document.body.classList.add('is-immersive');
    renderQuiz(root, { App, DATA, volId: parts[1], mode: 'run', recompute, go });
    return;
  }
  document.body.classList.remove('is-immersive');

  if (head === 'report') {
    setActiveNav('report');
    root.className = 'page';
    renderReport(root, { App, DATA, volId: parts[1] || null, VOL_IDS, recompute, soulCode, importSoulCode, go });
    return;
  }

  if (head === 'compare' || head === 'join') {
    setActiveNav('compare');
    root.className = 'page';
    const query = route.query || {};
    const fragmentKey = route.fragmentKey || '';
    if (head === 'join' && (query.room || query.id || query.blob) && fragmentKey) {
      renderE2eeRoomJoin(root, {
        App,
        DATA,
        query,
        fragmentKey,
        go,
        renderCompareFn: renderCompare,
        renderJohariGuestFn: renderJohariGuest,
      });
      return;
    }
    let decodedPart = '';
    if (parts[1] && /^HA[34]-/i.test(parts[1])) {
      try { decodedPart = decodeURIComponent(parts[1]); } catch { decodedPart = parts[1]; }
    }
    const inviteCode = query.with || decodedPart;
    if (head === 'join' && !inviteCode) {
      toast('本地离线模式下请直接在双人对比室粘贴 HA4- 存档码');
    }
    renderCompare(root, { App, DATA, VOL_IDS, soulCode, importSoulCode, go, query, inviteCode });
    return;
  }

  // fallback
  go('#/');
}

function onRouteChange() {
  App.route = location.hash || '#/';
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  render(parseHash());
}

/* ------------------------------------------------------------
   启动
   ------------------------------------------------------------ */

export function boot() {
  mountShell();

  // 首次启动：确保分数与当前存档一致
  if (Object.keys(App.state.answersByVolume || {}).length) {
    try { recompute({ silent: true }); } catch (e) { console.warn('[boot] recompute failed', e); }
  }

  if (!location.hash) {
    location.replace('#/');
  }

  window.addEventListener('hashchange', onRouteChange);
  onRouteChange();

  // 导出钩子，供控制台/测试使用
  window.HumanAtlas = {
    App, DATA, recompute, soulCode, importSoulCode, switchActiveProfile,
    reset: (opts) => { App.state = reset(opts); recompute(); refreshProfileBadge(); go('#/'); },
    /* 云端适配层：默认本地静默实现，暴露出来便于将来切换与调试 */
    cloud: { adapter: getAdapter(), local: LocalOnlyAdapter, consentCopy: CONSENT_COPY },
  };
}

boot();
