/* ============================================================
   Dialogs.js — 通用模态：昵称 / 导入存档码 / 存档码展示 / 确认
   ============================================================ */

import { el, copyText, toast, formatDateShort, downloadBlob } from '../core/utils.js';
import { qrSvg } from '../viz/qrSvg.js';
import { canScanQrImage, decodeQrFromImageFile, extractAtlasCode } from '../core/qrScan.js';
import {
  listProfiles, createProfile, renameProfile, deleteProfile,
} from '../core/storage.js';

let activeScrim = null;
let activeEscHandler = null;
let activePrevFocus = null;

function dialogFocusableEls(container) {
  if (!container) return [];
  const sel = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(container.querySelectorAll(sel)).filter((n) => (
    n.offsetParent !== null || n === document.activeElement
  ));
}

export function closeDialog() {
  if (activeEscHandler) {
    window.removeEventListener('keydown', activeEscHandler);
    activeEscHandler = null;
  }
  const restore = activePrevFocus;
  activePrevFocus = null;
  if (activeScrim) {
    activeScrim.remove();
    activeScrim = null;
    document.body.style.overflow = '';
  }
  if (restore && restore.isConnected && typeof restore.focus === 'function') {
    try { restore.focus(); } catch { /* ignore */ }
  }
}

function openDialog({ title, sub, body, foot, wide = false }) {
  const prevFocus = (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement)
    ? document.activeElement
    : null;
  closeDialog();
  activePrevFocus = prevFocus;

  const scrim = el('div', {
    class: 'scrim',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title,
    onclick: (e) => { if (e.target === scrim) closeDialog(); },
  });

  const dlg = el('div', { class: `dialog${wide ? ' dialog--wide' : ''}` });

  const head = el('div', { class: 'dialog__head' }, [
    el('h2', { text: title }),
    el('button', {
      class: 'dialog__x', type: 'button', 'aria-label': '关闭',
      text: '×',
      onclick: closeDialog,
    }),
  ]);

  dlg.appendChild(head);
  if (sub) dlg.appendChild(el('p', { class: 'dialog__sub', text: sub }));
  if (body) dlg.appendChild(el('div', { class: 'dialog__body' }, [body]));
  if (foot) dlg.appendChild(el('div', { class: 'dialog__foot' }, foot));

  scrim.appendChild(dlg);
  document.body.appendChild(scrim);
  document.body.style.overflow = 'hidden';
  activeScrim = scrim;

  // 将焦点移入弹窗首个可聚焦控件（WCAG 2.1 AA Focus Trap）
  const initFocus = dialogFocusableEls(dlg)[0];
  if (initFocus && typeof initFocus.focus === 'function') {
    try { initFocus.focus(); } catch { /* ignore */ }
  }

  activeEscHandler = (e) => {
    if (e.key === 'Escape') {
      closeDialog();
      return;
    }
    if (e.key === 'Tab') {
      const items = dialogFocusableEls(dlg);
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const cur = document.activeElement;
      if (!dlg.contains(cur)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && cur === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && cur === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  window.addEventListener('keydown', activeEscHandler);

  return { scrim, dlg };
}

/* ------------------------------------------------------------
   昵称
   ------------------------------------------------------------ */

export function openNicknameDialog(state, onSave) {
  const input = el('input', {
    class: 'field',
    type: 'text',
    maxlength: '12',
    placeholder: '一个你愿意被称呼的名字',
    value: state.nickname || '',
  });

  const body = el('div', {}, [
    el('label', { class: 'field-label', text: '署名 / 昵称' }),
    input,
    el('p', {
      class: 'notice',
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="12" r="9"/><path d="M12 8v.01M12 11v5"/></svg><span>所有数据只存于这台设备的浏览器本地，不会上传到任何服务器。</span>',
    }),
  ]);

  const { dlg } = openDialog({
    title: '你的署名',
    sub: '这份档案会以这个名字归档。它只保存在本机。',
    body,
    foot: [
      el('button', { class: 'btn', type: 'button', text: '取消', onclick: closeDialog }),
      el('button', {
        class: 'btn btn--solid',
        type: 'button',
        text: '保存',
        onclick: () => {
          const v = input.value.trim().slice(0, 12);
          state.nickname = v;
          onSave?.(v);
          closeDialog();
          toast(v ? `已记下：${v}` : '已清空署名');
        },
      }),
    ],
  });

  setTimeout(() => input.focus(), 60);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const v = input.value.trim().slice(0, 12);
      state.nickname = v;
      onSave?.(v);
      closeDialog();
      toast(v ? `已记下：${v}` : '已清空署名');
    }
  });
  return dlg;
}

/* ------------------------------------------------------------
   导入存档码 / JSON
   ------------------------------------------------------------ */

export function openImportDialog({ importSoulCode, importJSONText, importBundleText = null, onDone }) {
  const ta = el('textarea', {
    class: 'field field--code',
    rows: '5',
    placeholder: 'HA4-xxxxxxxxxxxx……  或粘贴完整 JSON 备份',
  });

  const status = el('div', { class: 'cmp-slot__status', text: '' });

  // 全量包选择性合并复选框（检测到 schema 4.1 含 peers/meta 时显示）
  const optState = el('input', { type: 'checkbox', checked: true });
  const optPeers = el('input', { type: 'checkbox', checked: true });
  const optMeta = el('input', { type: 'checkbox', checked: true });
  const bundleOpts = el('div', { class: 'import-bundle-opts', style: { display: 'none' } }, [
    el('span', { class: 'import-bundle-opts__title', text: '检测到全量备份包，选择要合并的内容：' }),
    el('label', {}, [optState, el('span', { text: '作答与分数' })]),
    el('label', {}, [optPeers, el('span', { text: '本地关系簿' })]),
    el('label', {}, [optMeta, el('span', { text: '时光库与实验本' })]),
  ]);

  const inspectBundleFlags = () => {
    const raw = ta.value.trim();
    if (!raw || /^HA[34]-/i.test(raw)) { bundleOpts.style.display = 'none'; return; }
    try {
      const obj = JSON.parse(raw);
      const hasExtra = (Array.isArray(obj?.peers) && obj.peers.length > 0)
        || (Array.isArray(obj?.meta?.archives) && obj.meta.archives.length > 0)
        || (Array.isArray(obj?.meta?.experiments) && obj.meta.experiments.length > 0);
      bundleOpts.style.display = hasExtra ? 'flex' : 'none';
    } catch {
      bundleOpts.style.display = 'none';
    }
  };
  ta.addEventListener('input', inspectBundleFlags);

  // 拖拽 / 选择 .json 备份文件
  const fileInput = el('input', {
    type: 'file',
    accept: '.json,application/json,.atlas.json',
    style: { display: 'none' },
  });
  const readJsonFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      ta.value = String(reader.result || '');
      inspectBundleFlags();
      status.textContent = `已载入文件：${file.name}`;
      status.className = 'cmp-slot__status is-ok';
    };
    reader.onerror = () => {
      status.textContent = '文件读取失败';
      status.className = 'cmp-slot__status is-err';
    };
    reader.readAsText(file, 'utf-8');
  };
  fileInput.addEventListener('change', () => {
    readJsonFile(fileInput.files?.[0]);
    fileInput.value = '';
  });

  const dropZone = el('div', {
    class: 'import-dropzone',
    role: 'button',
    tabindex: '0',
    onclick: () => fileInput.click(),
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } },
  }, [
    el('span', { text: '点击选择或拖入 .json / .atlas.json 备份文件' }),
    fileInput,
  ]);
  dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('is-over'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('is-over');
    readJsonFile(e.dataTransfer?.files?.[0]);
  });

  // 渐进式二维码识图导入（不支持 BarcodeDetector 自动隐藏）
  const qrImgInput = el('input', {
    type: 'file',
    accept: 'image/*',
    style: { display: 'none' },
  });
  const qrScanBtn = el('button', {
    type: 'button',
    class: 'btn btn--xs btn--ghost',
    style: { display: 'none' },
    text: '识图导码',
    onclick: () => qrImgInput.click(),
  });
  qrImgInput.addEventListener('change', async () => {
    const file = qrImgInput.files?.[0];
    qrImgInput.value = '';
    if (!file) return;
    status.textContent = '正在本地识别二维码…';
    status.className = 'cmp-slot__status';
    const r = await decodeQrFromImageFile(file);
    if (!r.ok) {
      status.textContent = r.error || '未识别到清晰二维码，请改用粘贴短码';
      status.className = 'cmp-slot__status is-err';
      toast(r.error || '未识别到清晰二维码');
      return;
    }
    ta.value = r.code;
    inspectBundleFlags();
    status.textContent = '已从图片识别存档码';
    status.className = 'cmp-slot__status is-ok';
    toast('已识别二维码中的存档码');
  });
  const scanRow = el('div', { class: 'import-scan-row' }, [qrScanBtn, qrImgInput]);
  canScanQrImage().then((ok) => {
    if (ok) qrScanBtn.style.display = '';
  });

  const body = el('div', {}, [
    dropZone,
    el('div', { class: 'import-label-row' }, [
      el('label', { class: 'field-label', text: '存档码 / 备份文件内容' }),
      scanRow,
    ]),
    ta,
    bundleOpts,
    el('div', { class: 'cmp-slot__foot' }, [status]),
    el('p', {
      class: 'notice',
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M12 3v12M7 10l5 5 5-5M4 20h16"/></svg><span>存档码只包含得分、面具指数与价值排序（HA4- 为十六卷新码，HA3- 老码仍可导入），不含答案原文；全量 .json 备份包可同时恢复关系簿、时光库与炼金实验本，且绝不包含 BYOK API Key。</span>',
    }),
  ]);

  const doImport = () => {
    const raw = ta.value.trim();
    if (!raw) {
      status.textContent = '请先粘贴内容或选择备份文件';
      status.className = 'cmp-slot__status is-err';
      return;
    }
    const code = extractAtlasCode(raw);
    let res;
    if (code && /^HA[34]-/i.test(code) && raw.length < 1200 && !raw.trim().startsWith('{')) {
      res = importSoulCode(code, { merge: true });
    } else if (typeof importBundleText === 'function') {
      res = importBundleText(raw, {
        includeState: optState.checked,
        includePeers: optPeers.checked,
        includeMeta: optMeta.checked,
      });
    } else {
      res = importJSONText(raw);
    }
    if (!res.ok) {
      status.textContent = res.error || '导入失败';
      status.className = 'cmp-slot__status is-err';
      return;
    }
    const extra = [];
    if (res.mergedPeers) extra.push(`关系簿 +${res.mergedPeers}`);
    if (res.mergedArchives) extra.push(`时光节点 +${res.mergedArchives}`);
    if (res.mergedExperiments) extra.push(`实验 +${res.mergedExperiments}`);
    status.textContent = extra.length ? `导入成功（${extra.join(' · ')}）` : '导入成功';
    status.className = 'cmp-slot__status is-ok';
    setTimeout(() => {
      closeDialog();
      toast(extra.length ? `存档已合并（${extra.join(' · ')}）` : '存档已合并');
      onDone?.(res);
    }, 420);
  };

  const { dlg } = openDialog({
    title: '导入存档',
    sub: '支持拖入 .json 全量备份包、粘贴 HA4-/HA3- 短码，或本地识图导入二维码。',
    body,
    foot: [
      el('button', { class: 'btn', type: 'button', text: '取消', onclick: closeDialog }),
      el('button', { class: 'btn btn--solid', type: 'button', text: '导入', onclick: doImport }),
    ],
  });

  setTimeout(() => ta.focus(), 60);
  return dlg;
}

/* ------------------------------------------------------------
   本地多档案槽位管理（共用设备 / 访客现场测）
   ------------------------------------------------------------ */

export function openProfilesDialog({ onSwitch, onChanged } = {}) {
  const listWrap = el('div', { class: 'profiles-list' });
  const newInput = el('input', {
    class: 'field',
    type: 'text',
    maxlength: '12',
    placeholder: '新档案标签（如 朋友阿哲 / 访客槽）',
  });
  const status = el('div', { class: 'cmp-slot__status', text: '' });

  const renderList = () => {
    listWrap.innerHTML = '';
    const profiles = listProfiles();
    profiles.forEach((p) => {
      const card = el('div', { class: `profile-row${p.active ? ' is-active' : ''}` }, [
        el('div', { class: 'profile-row__info' }, [
          el('div', { class: 'profile-row__title' }, [
            el('b', { text: p.label }),
            p.nickname && p.nickname !== p.label ? el('span', { class: 'profile-row__nick', text: `（${p.nickname}）` }) : null,
            p.active ? el('span', { class: 'profile-row__badge', text: '当前' }) : null,
          ]),
          el('div', {
            class: 'profile-row__meta',
            text: `已完成 ${p.completedCount} 卷 · ${p.dimCount} 维 · 更新于 ${p.updatedAt ? formatDateShort(p.updatedAt) : '空白'}`,
          }),
        ]),
        el('div', { class: 'profile-row__acts' }, [
          !p.active ? el('button', {
            type: 'button',
            class: 'btn btn--xs btn--solid',
            text: '切换',
            onclick: () => {
              onSwitch?.(p.id);
              renderList();
              onChanged?.();
              closeDialog();
              toast(`已切换至档案「${p.label}」`);
            },
          }) : null,
          el('button', {
            type: 'button',
            class: 'btn btn--xs btn--ghost',
            text: '重命名',
            onclick: () => {
              const nextName = typeof window !== 'undefined'
                ? window.prompt('输入新的档案名称（≤12 字）', p.label)
                : null;
              if (nextName === null) return;
              const r = renameProfile(p.id, nextName);
              if (r.ok) {
                renderList();
                onChanged?.();
                toast(`已重命名为「${r.profile.label}」`);
              }
            },
          }),
          p.id !== 'default' && !p.active ? el('button', {
            type: 'button',
            class: 'btn btn--xs btn--ghost profile-row__del',
            text: '删除',
            onclick: () => {
              const r = deleteProfile(p.id);
              if (!r.ok) { toast(r.error || '删除失败'); return; }
              renderList();
              onChanged?.();
              toast(`已删除档案「${p.label}」`);
            },
          }) : null,
        ]),
      ]);
      listWrap.appendChild(card);
    });
  };

  const addBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--solid',
    text: '+ 新建空白档案',
    onclick: () => {
      const r = createProfile(newInput.value.trim() || '访客档案');
      if (!r.ok) {
        status.textContent = r.error || '创建失败';
        status.className = 'cmp-slot__status is-err';
        return;
      }
      newInput.value = '';
      status.textContent = `已创建「${r.profile.label}」`;
      status.className = 'cmp-slot__status is-ok';
      renderList();
      onChanged?.();
      toast(`已新建档案槽「${r.profile.label}」`);
    },
  });

  renderList();

  const body = el('div', {}, [
    listWrap,
    el('div', { class: 'profiles-create' }, [newInput, addBtn]),
    status,
    el('p', {
      class: 'notice',
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="12" r="9"/><path d="M12 8v.01M12 11v5"/></svg><span>最多支持 6 个独立档案槽，各槽位进度互不覆盖。朋友用访客槽测完 28 题后，切回主档案即可在双人对比室或群像星图直接点选填入。</span>',
    }),
  ]);

  return openDialog({
    title: '本地多档案槽位',
    sub: '线下聚会或伴侣同机体验时，可新建空白访客槽独立答题。',
    body,
    wide: true,
    foot: [
      el('button', { class: 'btn', type: 'button', text: '关闭', onclick: closeDialog }),
    ],
  });
}

/* ------------------------------------------------------------
   展示存档码
   ------------------------------------------------------------ */

export function openSoulDialog(code, state, totalVolumes = 16) {
  const box = el('div', { class: 'code-box', text: code });

  const stats = el('div', {
    style: { display: 'flex', gap: '18px', marginTop: '14px', flexWrap: 'wrap' },
  }, [
    el('span', { class: 'chip', text: `已完成 ${(state.completedVolumes || []).length}/${totalVolumes} 卷` }),
    el('span', { class: 'chip', text: `面具 ${Number.isFinite(state.maskIndex) ? Math.round(state.maskIndex) : '—'}` }),
    el('span', { class: 'chip', text: `${code.length} 字符` }),
  ]);

  const qrBox = el('div', { class: 'qr-panel', style: { display: 'none' } });
  let qrBuilt = false;
  const qrToggleBtn = el('button', {
    class: 'btn btn--ghost',
    type: 'button',
    text: '显示二维码',
    onclick: () => {
      const open = qrBox.style.display === 'none';
      if (open && !qrBuilt) {
        const isWeb = typeof location !== 'undefined' && location.protocol !== 'file:';
        const qrPayload = isWeb
          ? `${location.origin}${location.pathname}#/compare?with=${encodeURIComponent(code)}`
          : code;
        const node = qrSvg(qrPayload, { sizePx: 224, ariaLabel: '灵魂存档码二维码' });
        qrBox.innerHTML = '';
        if (node) {
          qrBox.appendChild(node);
          qrBox.appendChild(el('p', {
            class: 'qr-panel__hint',
            text: isWeb
              ? '对方微信/相机扫码可直接打开与你的双人合盘邀约（全本地生成，零联网）。'
              : '离线单文件模式：二维码内容为你的 HA4- 存档短码，扫码复制即可导入。',
          }));
        } else {
          qrBox.appendChild(el('p', { class: 'qr-panel__hint', text: '内容过长，请使用复制存档码。' }));
        }
        qrBuilt = true;
      }
      qrBox.style.display = open ? 'flex' : 'none';
      qrToggleBtn.textContent = open ? '收起二维码' : '显示二维码';
    },
  });

  const body = el('div', {}, [
    el('label', { class: 'field-label', text: '灵魂存档码' }),
    box,
    stats,
    qrBox,
    el('p', {
      class: 'notice',
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M12 3v12M7 10l5 5 5-5M4 20h16"/></svg><span>可直接粘贴到微信 / 备忘录。在另一台设备打开本站，点「导入存档」把它粘进去，即可继续。</span>',
    }),
  ]);

  const copyBtn = el('button', {
    class: 'btn btn--solid',
    type: 'button',
    text: '复制存档码',
    onclick: async () => {
      const ok = await copyText(code);
      toast(ok ? '已复制到剪贴板' : '复制失败，请手动选择');
      if (!ok) {
        const range = document.createRange();
        range.selectNodeContents(box);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
    },
  });

  return openDialog({
    title: '灵魂存档码',
    sub: '这段字符串包含你的得分向量、面具指数与核心价值排序。它不含答案原文。',
    body,
    foot: [
      el('button', { class: 'btn', type: 'button', text: '关闭', onclick: closeDialog }),
      qrToggleBtn,
      copyBtn,
    ],
  });
}

/* ------------------------------------------------------------
   面对面扫码二维码弹窗（合盘邀约 / 印象盲盒通用）
   ------------------------------------------------------------ */

export function openQrDialog({ title = '面对面扫码', sub = '', text = '', note = '' }) {
  const node = qrSvg(text, { sizePx: 244, ariaLabel: title });
  const qrWrap = el('div', { class: 'qr-panel', style: { display: 'flex' } }, [
    node || el('p', { class: 'qr-panel__hint', text: '当前内容超出二维码容量，请改为复制文本。' }),
    note ? el('p', { class: 'qr-panel__hint', text: note }) : null,
  ]);
  const copyBtn = el('button', {
    class: 'btn btn--solid',
    type: 'button',
    text: '复制内容',
    onclick: async () => {
      const ok = await copyText(text);
      toast(ok ? '已复制到剪贴板' : '复制失败，请手动复制');
    },
  });
  return openDialog({
    title,
    sub,
    body: qrWrap,
    foot: [
      el('button', { class: 'btn', type: 'button', text: '关闭', onclick: closeDialog }),
      copyBtn,
    ],
  });
}

/* ------------------------------------------------------------
   确认
   ------------------------------------------------------------ */

export function confirmDialog({ title, sub, body = null, confirmText = '确认', danger = false, onConfirm }) {
  return openDialog({
    title,
    sub,
    body,
    foot: [
      el('button', { class: 'btn', type: 'button', text: '取消', onclick: closeDialog }),
      el('button', {
        class: `btn ${danger ? 'btn--accent' : 'btn--solid'}`,
        type: 'button',
        text: confirmText,
        onclick: () => {
          closeDialog();
          onConfirm?.();
        },
      }),
    ],
  });
}

/* ------------------------------------------------------------
   HA-7 · 海报预览与隐私脱敏弹窗
   ------------------------------------------------------------ */

export function openPosterPreviewDialog({
  title = '定制并预览海报',
  sub = '实时切换主题与隐私脱敏选项，确认满意后一键下载 PNG。',
  defaultTheme = 'light',
  filenamePrefix = 'human-atlas-poster',
  renderCanvas,
} = {}) {
  let theme = defaultTheme === 'dark' ? 'dark' : 'light';
  let hideName = false;
  let hideScores = false;
  let lastCanvas = null;
  let seq = 0;

  const previewImg = el('img', {
    class: 'poster-preview__img',
    alt: '海报预览',
  });
  const previewMeta = el('div', { class: 'poster-preview__meta', text: '正在渲染预览…' });

  const btnLight = el('button', {
    type: 'button',
    class: `cmp-pill${theme === 'light' ? ' is-on' : ''}`,
    text: '象牙典藏',
    onclick: () => {
      theme = 'light';
      btnLight.classList.add('is-on');
      btnDark.classList.remove('is-on');
      paint();
    },
  });
  const btnDark = el('button', {
    type: 'button',
    class: `cmp-pill${theme === 'dark' ? ' is-on' : ''}`,
    text: '暗夜黑金',
    onclick: () => {
      theme = 'dark';
      btnDark.classList.add('is-on');
      btnLight.classList.remove('is-on');
      paint();
    },
  });

  const chkName = el('input', { type: 'checkbox', checked: false });
  const chkScores = el('input', { type: 'checkbox', checked: false });
  chkName.addEventListener('change', () => { hideName = chkName.checked; paint(); });
  chkScores.addEventListener('change', () => { hideScores = chkScores.checked; paint(); });

  async function paint() {
    seq += 1;
    const mySeq = seq;
    previewMeta.textContent = '正在渲染预览…';
    try {
      const canvas = await renderCanvas({ theme, privacy: { hideName, hideScores } });
      if (mySeq !== seq || !canvas) return;
      lastCanvas = canvas;
      previewImg.src = canvas.toDataURL('image/png');
      previewMeta.textContent = `${theme === 'dark' ? '暗夜黑金' : '象牙典藏'}${hideName ? ' · 已隐藏署名' : ''}${hideScores ? ' · 已隐藏具体分值' : ''}`;
    } catch (err) {
      if (mySeq !== seq) return;
      console.error(err);
      previewMeta.textContent = '预览生成失败，请重试';
    }
  }

  const controls = el('div', { class: 'poster-preview__controls' }, [
    el('div', { class: 'poster-preview__themes' }, [btnLight, btnDark]),
    el('label', { class: 'poster-preview__opt' }, [chkName, el('span', { text: '隐藏署名' })]),
    el('label', { class: 'poster-preview__opt' }, [chkScores, el('span', { text: '隐藏具体分值与面具数' })]),
  ]);

  const body = el('div', { class: 'poster-preview' }, [
    controls,
    el('div', { class: 'poster-preview__stage' }, [previewImg]),
    previewMeta,
  ]);

  const downloadBtn = el('button', {
    class: 'btn btn--solid',
    type: 'button',
    text: '下载 PNG',
    onclick: () => {
      if (!lastCanvas) { toast('预览尚未就绪'); return; }
      lastCanvas.toBlob((blob) => {
        if (!blob) { toast('下载失败'); return; }
        const name = `${filenamePrefix}-${theme}-${Date.now()}.png`;
        downloadBlob(name, blob);
        toast(`已保存 ${name}`);
      }, 'image/png', 1);
    },
  });

  const { dlg } = openDialog({
    title,
    sub,
    body,
    wide: true,
    foot: [
      el('button', { class: 'btn', type: 'button', text: '关闭', onclick: closeDialog }),
      downloadBtn,
    ],
  });
  paint();
  return dlg;
}

/* ------------------------------------------------------------
   HA-7 · A4 打印编排器（精简典藏 vs 完整白皮书 + afterprint 清理）
   ------------------------------------------------------------ */

export function applyPrintHide(hiddenKeys = []) {
  const clean = (hiddenKeys || []).filter((k) => ['mask', 'sandbox', 'timeline', 'archives'].includes(k));
  if (clean.length) document.body.dataset.printHide = clean.join(' ');
  else delete document.body.dataset.printHide;
  return clean;
}

export function openPrintComposerDialog(onPrint) {
  const opts = [
    { key: 'mask', label: '面具解剖室', defaultOn: true },
    { key: 'sandbox', label: '压力沙盒与内在议会', defaultOn: true },
    { key: 'timeline', label: '时间胶囊', defaultOn: false },
    { key: 'archives', label: '127 维分卷明细', defaultOn: false },
  ];
  const inputs = {};
  opts.forEach((o) => {
    inputs[o.key] = el('input', { type: 'checkbox', checked: o.defaultOn, 'data-print-key': o.key });
  });

  const syncDataset = () => {
    const hidden = opts.filter((o) => !inputs[o.key].checked).map((o) => o.key);
    applyPrintHide(hidden);
    return hidden;
  };

  const presetRow = el('div', { class: 'print-composer__presets' }, [
    el('button', {
      type: 'button',
      class: 'btn btn--sm btn--solid',
      id: 'print-preset-compact',
      text: '精简典藏版（约 5 页）',
      onclick: () => {
        inputs.mask.checked = false;
        inputs.sandbox.checked = false;
        inputs.timeline.checked = false;
        inputs.archives.checked = false;
        syncDataset();
        toast('已选精简典藏版');
      },
    }),
    el('button', {
      type: 'button',
      class: 'btn btn--sm btn--ghost',
      id: 'print-preset-full',
      text: '完整全息白皮书',
      onclick: () => {
        opts.forEach((o) => { inputs[o.key].checked = true; });
        syncDataset();
        toast('已选完整全息白皮书');
      },
    }),
  ]);

  const checkList = el('div', { class: 'print-composer__list' }, opts.map((o) => el('label', { class: 'print-composer__opt' }, [
    inputs[o.key],
    el('span', { text: o.label }),
  ])));
  opts.forEach((o) => inputs[o.key].addEventListener('change', syncDataset));

  const body = el('div', { class: 'print-composer' }, [
    presetRow,
    el('div', { class: 'field-label', style: { marginTop: '14px' }, text: '自由勾选要打印的可选板块：' }),
    checkList,
    el('p', {
      class: 'notice',
      html: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><circle cx="12" cy="12" r="9"/><path d="M12 8v.01M12 11v5"/></svg><span>封面、核心图谱、双面镜、跨卷读心、双态推演与使用说明书始终保留；打印完成后会自动恢复页面状态。</span>',
    }),
  ]);

  syncDataset();

  const startPrint = () => {
    syncDataset();
    const cleanup = () => {
      applyPrintHide([]);
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    closeDialog();
    if (typeof onPrint === 'function') onPrint();
    else setTimeout(() => window.print(), 160);
  };

  return openDialog({
    title: 'A4 打印编排器',
    sub: '选择打印「精简典藏版（约 5 页）」或「完整全息白皮书」。',
    body,
    foot: [
      el('button', { class: 'btn', type: 'button', text: '取消', onclick: () => { applyPrintHide([]); closeDialog(); } }),
      el('button', { class: 'btn btn--solid', type: 'button', text: '开始打印 / 导出 PDF', onclick: startPrint }),
    ],
  });
}
