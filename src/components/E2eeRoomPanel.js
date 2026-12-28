/* ============================================================
   E2eeRoomPanel.js — HA-12 端到端加密阅后即焚协同房 UI 组件
   · 支持双人合盘（compare）与乔哈里印象盲盒（johari）
   · 三轨传输：local-relay（默认零联网）/ offline-seal（HA4E1-）/ remote-relay（可选自托管）
   · 绝不泄露密钥至 URL pathname/query、localStorage 或中继服务端
   ============================================================ */

import { el, copyText, toast, formatDate } from '../core/utils.js';
import {
  E2EE_DEFAULT_TTL_SEC,
  e2eeSupported,
  e2eeGenerateKey,
  e2eeGenerateRoomId,
  e2eeEncryptEnvelope,
  e2eeDecryptEnvelope,
  e2eeFormatSeal,
  e2eeParseSeal,
  e2eeBuildJoinUrl,
  e2eeSafeNickname,
  e2eeSafeRelation,
} from '../core/e2eeRoom.js';
import {
  LocalOnlyAdapter,
  createE2eeRelayAdapter,
  loadE2eeRelayUrl,
  saveE2eeRelayUrl,
  saveE2eeHostToken,
  loadE2eeHostToken,
  removeE2eeHostToken,
  subscribeE2eeRoomUpdates,
  savePendingE2eeJoin,
} from '../core/cloudAdapter.js';
import { encodeSoulCode, decodeSoulCode } from '../core/storage.js';
import { encodeJohari, decodeJohari } from '../core/johari.js';
import { openQrDialog } from './Dialogs.js';

const E2EE_PANEL_TITLE_MAP = {
  compare: '端到端加密协同房 · 阅后即焚',
  johari: '端到端加密盲盒房 · 阅后即焚',
};

function e2eePanelAdapter(relayUrl, keyB64 = '') {
  if (relayUrl) return createE2eeRelayAdapter(relayUrl, { secretKeyB64: keyB64 });
  return LocalOnlyAdapter;
}

function e2eePanelRoleLabel(mode) {
  return mode === 'johari' ? '印象盲盒' : '双人合盘';
}

export function createE2eeRoomPanel({
  mode = 'compare',
  id = 'e2ee-room-panel',
  getHostCode,
  nickname = '',
  onGuestCode = null,
  onGuestJohari = null,
  onBatchJohari = null,
} = {}) {
  const isFile = typeof location !== 'undefined' && location.protocol === 'file:';
  const det = el('details', { class: 'e2ee-room', id });
  const summary = el('summary', { class: 'e2ee-room__summary' }, [
    el('span', { text: E2EE_PANEL_TITLE_MAP[mode] || E2EE_PANEL_TITLE_MAP.compare }),
    el('span', { class: 'e2ee-badge', text: 'AES-256-GCM · 零知识可选' }),
  ]);
  det.appendChild(summary);

  const body = el('div', { class: 'e2ee-room__body' });
  det.appendChild(body);

  if (!e2eeSupported()) {
    body.appendChild(el('p', {
      class: 'e2ee-room__warn',
      text: '当前非安全上下文无法启用 Web Crypto（如局域网裸 HTTP）。请使用 HTTPS / localhost，或直接复制上方默认短码分享。',
    }));
    return det;
  }

  let activeRoom = null; // { roomId, keyB64, hostToken, relayUrl, seal, joinUrl, expiresAt, transport, guests: [] }
  let unsubBc = null;
  let lastSavedRelay = loadE2eeRelayUrl();

  body.appendChild(el('p', {
    class: 'e2ee-room__note',
    text: '默认仍以离线 HA4-/HA4J- 短码为主路径。此加密房在浏览器本地用 AES-256-GCM 加密短码，对称密钥只放在 URL 的 #key= 片段中（永不发送给服务器）。'
      + (isFile ? ' 当前为 file:// 单文件离线态，将自动生成可复制的离线加密封签 HA4E1-。' : ' 默认使用本机离线存储 + 同源跨标签同步；填写自托管中继地址后可跨设备即焚互通。'),
  }));

  const relayInput = el('input', {
    class: 'field e2ee-room__relay-in',
    type: 'url',
    value: lastSavedRelay,
    placeholder: '可选：自托管中继 URL（如 https://relay.example.com 或 http://127.0.0.1:8787，留空则纯本地/离线）',
  });
  const saveRelayBtn = el('button', {
    type: 'button',
    class: 'btn btn--xs btn--ghost',
    text: '保存中继',
    onclick: () => {
      try {
        lastSavedRelay = saveE2eeRelayUrl(relayInput.value);
        relayInput.value = lastSavedRelay;
        toast(lastSavedRelay ? `已保存加密中继：${lastSavedRelay}` : '已切回纯本地零联网模式');
      } catch (err) {
        toast(err?.message || '中继地址校验失败');
      }
    },
  });
  const ttlSelect = el('select', { class: 'field e2ee-room__ttl', 'aria-label': '房间有效期' }, [
    el('option', { value: '3600', text: '1 小时后焚毁' }),
    el('option', { value: '21600', text: '6 小时后焚毁' }),
    el('option', { value: String(E2EE_DEFAULT_TTL_SEC), text: '24 小时后焚毁', selected: true }),
  ]);

  const statusLine = el('div', { class: 'e2ee-room__status', text: '' });
  const activeBox = el('div', { class: 'e2ee-room__active', style: { display: 'none' } });
  const guestBox = el('div', { class: 'e2ee-guest-list' });
  const sealImportTa = el('textarea', {
    class: 'field field--code',
    rows: '2',
    placeholder: '离线模式回执拆封：粘贴访客发回的 HA4E1-... 加密回执',
  });

  const renderDecryptedGuests = (items) => {
    guestBox.innerHTML = '';
    if (!items.length) {
      guestBox.appendChild(el('p', { class: 'sandbox__hint', text: '暂无访客回传。发送邀请链接或封签给对方后点击「刷新并解密访客」。' }));
      return;
    }
    if (mode === 'johari' && typeof onBatchJohari === 'function' && items.length >= 1) {
      guestBox.appendChild(el('button', {
        type: 'button',
        class: 'btn btn--sm btn--solid',
        style: { marginBottom: '8px' },
        text: `一键归档全部 ${items.length} 位访客盲盒`,
        onclick: () => {
          onBatchJohari(items);
          toast(`已将 ${items.length} 份解密盲盒归档到本地收件箱`);
        },
      }));
    }
    items.forEach((g) => {
      const label = `${g.nickname || '访客'}${g.relation ? ` · ${g.relation}` : ''}`;
      const row = el('div', { class: 'e2ee-guest-row' }, [
        el('div', { class: 'e2ee-guest-row__meta' }, [
          el('b', { text: label }),
          el('span', { text: g.at ? formatDate(g.at) : '' }),
        ]),
        el('div', { class: 'e2ee-guest-row__acts' }, [
          mode === 'compare' && typeof onGuestCode === 'function'
            ? el('button', {
              type: 'button',
              class: 'btn btn--xs btn--solid',
              text: '填入 B 槽成盘',
              onclick: () => {
                onGuestCode(g.code, g.nickname);
                toast(`已解密并填入「${g.nickname || '访客'}」的档案`);
              },
            })
            : null,
          mode === 'johari' && typeof onGuestJohari === 'function'
            ? el('button', {
              type: 'button',
              class: 'btn btn--xs btn--solid',
              text: '拆开盲盒',
              onclick: () => {
                onGuestJohari(g);
                toast(`已拆开「${g.nickname || '访客'}」的加密盲盒`);
              },
            })
            : null,
        ]),
      ]);
      guestBox.appendChild(row);
    });
  };

  const refreshGuests = async () => {
    if (!activeRoom) return;
    if (activeRoom.transport === 'offline-seal') {
      statusLine.textContent = '当前为离线加密封签模式：请在下方粘贴对方发回的 HA4E1- 回执拆封。';
      return;
    }
    try {
      const adapter = e2eePanelAdapter(activeRoom.relayUrl, activeRoom.keyB64);
      const res = await adapter.fetchInviteRoom(activeRoom.roomId);
      if (!res.ok) {
        statusLine.textContent = `拉取失败：${res.error || '房间不存在或已焚毁'}`;
        return;
      }
      const decrypted = [];
      let rejected = 0;
      for (const g of res.guests || []) {
        const dec = await e2eeDecryptEnvelope({
          roomId: activeRoom.roomId,
          role: 'guest',
          blob: g.blob,
          keyB64: activeRoom.keyB64,
        });
        if (dec.ok && dec.envelope.kind === mode) {
          decrypted.push({
            id: g.id,
            code: dec.envelope.code,
            nickname: dec.envelope.nickname,
            relation: dec.envelope.relation,
            at: dec.envelope.at || g.at,
          });
        } else {
          rejected += 1;
        }
      }
      activeRoom.guests = decrypted;
      renderDecryptedGuests(decrypted);
      statusLine.textContent = `已同步：解密 ${decrypted.length} 位访客${rejected ? `（拒收 ${rejected} 条无效/篡改密文）` : ''}`;
    } catch (err) {
      statusLine.textContent = `拉取异常：${err?.message || '网络不可达'}`;
    }
  };

  const renderActiveRoom = () => {
    activeBox.innerHTML = '';
    if (!activeRoom) {
      activeBox.style.display = 'none';
      return;
    }
    activeBox.style.display = 'grid';
    const modeText = activeRoom.transport === 'remote-relay'
      ? `自托管零知识中继（${activeRoom.relayUrl}）`
      : activeRoom.transport === 'offline-seal'
        ? '离线加密封签（HA4E1-）'
        : '本机离线中继（同源跨标签同步）';

    activeBox.appendChild(el('div', { class: 'e2ee-room__meta-bar' }, [
      el('span', { class: 'e2ee-badge is-live', text: `房间 ${activeRoom.roomId}` }),
      el('span', { class: 'sandbox__hint', text: `${modeText} · 到期 ${formatDate(activeRoom.expiresAt)}` }),
    ]));

    activeBox.appendChild(el('div', { class: 'code-box e2ee-room__url', text: activeRoom.joinUrl }));

    activeBox.appendChild(el('div', { class: 'e2ee-room__acts' }, [
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--solid',
        text: '复制加密邀请链接',
        onclick: async () => {
          const ok = await copyText(activeRoom.joinUrl);
          toast(ok ? '已复制加密链接（#key= 仅在本地片段中）' : '复制失败');
        },
      }),
      el('button', {
        type: 'button',
        class: 'btn btn--sm',
        text: '复制离线封签 HA4E1-',
        onclick: async () => {
          const ok = await copyText(activeRoom.seal);
          toast(ok ? '已复制 HA4E1- 离线密文封签' : '复制失败');
        },
      }),
      el('button', {
        type: 'button',
        class: 'btn btn--sm',
        text: '扫码进房',
        onclick: () => openQrDialog({
          title: `E2EE ${e2eePanelRoleLabel(mode)} · 面对面扫码`,
          sub: '密钥位于 URL #key= 片段，扫码直达本地解密',
          text: activeRoom.joinUrl,
          note: '全本地生成标准二维码，中继服务端无法看到你的分数。',
        }),
      }),
      activeRoom.transport !== 'offline-seal'
        ? el('button', {
          type: 'button',
          class: 'btn btn--sm btn--ghost',
          text: '刷新并解密访客',
          onclick: refreshGuests,
        })
        : null,
      el('button', {
        type: 'button',
        class: 'btn btn--sm btn--ghost e2ee-burn-btn',
        text: '一键焚毁房间',
        onclick: async () => {
          const cur = activeRoom;
          if (!cur) return;
          if (cur.transport !== 'offline-seal') {
            try {
              const adapter = e2eePanelAdapter(cur.relayUrl, cur.keyB64);
              await adapter.deleteInviteRoom(cur.roomId, cur.hostToken || loadE2eeHostToken(cur.roomId));
            } catch { /* ignore */ }
          }
          removeE2eeHostToken(cur.roomId);
          if (unsubBc) { unsubBc(); unsubBc = null; }
          activeRoom = null;
          renderActiveRoom();
          statusLine.textContent = '房间已焚毁，本地房主令牌已清除。';
          toast('加密房间已焚毁');
        },
      }),
    ]));

    activeBox.appendChild(el('div', { class: 'e2ee-seal-box' }, [
      el('div', { class: 'sandbox__hint', text: '离线/跨设备密文回执拆封（粘贴对方发回的 HA4E1-...）：' }),
      sealImportTa,
      el('div', { class: 'e2ee-room__acts' }, [
        el('button', {
          type: 'button',
          class: 'btn btn--xs btn--solid',
          text: '解密回执封签',
          onclick: async () => {
            const parsed = e2eeParseSeal(sealImportTa.value);
            if (!parsed.ok) { toast(parsed.error); return; }
            const dec = await e2eeDecryptEnvelope({
              roomId: activeRoom.roomId,
              role: 'guest',
              blob: parsed.blob,
              keyB64: activeRoom.keyB64,
            });
            if (!dec.ok || dec.envelope.kind !== mode) {
              toast(dec.error || '回执类型与当前房间不符');
              return;
            }
            const entry = {
              id: `seal_${Date.now()}`,
              code: dec.envelope.code,
              nickname: dec.envelope.nickname,
              relation: dec.envelope.relation,
              at: dec.envelope.at,
            };
            activeRoom.guests = [...(activeRoom.guests || []), entry];
            sealImportTa.value = '';
            renderDecryptedGuests(activeRoom.guests);
            statusLine.textContent = `已成功离线拆封「${entry.nickname || '访客'}」的加密回执`;
            toast('离线回执解密成功');
          },
        }),
      ]),
    ]));

    activeBox.appendChild(guestBox);
    renderDecryptedGuests(activeRoom.guests || []);
  };

  const createRoom = async ({ forceOfflineSeal = false } = {}) => {
    const code = typeof getHostCode === 'function' ? String(getHostCode() || '').trim() : '';
    if (!code) {
      toast('需要先有有效的本人档案码才能创建加密房');
      return;
    }
    let relayUrl = '';
    if (!forceOfflineSeal && relayInput.value.trim()) {
      try {
        relayUrl = saveE2eeRelayUrl(relayInput.value);
        lastSavedRelay = relayUrl;
      } catch (err) {
        statusLine.textContent = `中继地址无效：${err?.message || ''}`;
        return;
      }
    }

    const ttlSec = Number(ttlSelect.value) || E2EE_DEFAULT_TTL_SEC;
    const roomId = e2eeGenerateRoomId();
    const keyB64 = await e2eeGenerateKey();
    let hostBlob;
    try {
      hostBlob = await e2eeEncryptEnvelope({
        roomId,
        role: 'host',
        kind: mode,
        code,
        nickname: e2eeSafeNickname(nickname),
        keyB64,
      });
    } catch (err) {
      statusLine.textContent = `本地加密失败：${err?.message || ''}`;
      return;
    }

    const seal = e2eeFormatSeal(hostBlob);
    if (forceOfflineSeal || (isFile && !relayUrl)) {
      const joinUrl = e2eeBuildJoinUrl({
        baseHref: isFile ? 'https://example.invalid/human-atlas.html' : undefined,
        roomId,
        mode,
        keyB64,
        seal,
      });
      activeRoom = {
        roomId,
        keyB64,
        hostToken: '',
        relayUrl: '',
        seal,
        joinUrl,
        expiresAt: Date.now() + ttlSec * 1000,
        transport: 'offline-seal',
        guests: [],
      };
      renderActiveRoom();
      statusLine.textContent = '已生成离线加密邀约封签（零联网、零中继）。';
      return;
    }

    statusLine.textContent = relayUrl ? '正在向自托管中继提交不透明密文…' : '正在创建本机加密协同房…';
    const adapter = e2eePanelAdapter(relayUrl, keyB64);
    try {
      const created = await adapter.createInviteRoom({ roomId, hostBlob, ttlSec });
      if (!created.ok) {
        statusLine.textContent = `建房失败：${created.error || '未知错误'}`;
        return;
      }
      if (created.hostToken) saveE2eeHostToken(roomId, created.hostToken);
      const joinUrl = e2eeBuildJoinUrl({ roomId, mode, keyB64, relayUrl });
      activeRoom = {
        roomId,
        keyB64,
        hostToken: created.hostToken || '',
        relayUrl,
        seal,
        joinUrl,
        expiresAt: created.expiresAt || (Date.now() + ttlSec * 1000),
        transport: relayUrl ? 'remote-relay' : 'local-relay',
        guests: [],
      };
      if (unsubBc) { unsubBc(); unsubBc = null; }
      if (!relayUrl) {
        unsubBc = subscribeE2eeRoomUpdates((msg) => {
          if (msg?.roomId === roomId && msg?.type === 'guest-joined') refreshGuests();
        });
      }
      renderActiveRoom();
      statusLine.textContent = relayUrl
        ? `已建立零知识远程加密房 ${roomId}（密钥未上传中继）`
        : `已建立本机加密房 ${roomId}（密文已存 localStorage，不含明文）`;
    } catch (err) {
      statusLine.textContent = `建房异常：${err?.message || '网络错误'}`;
    }
  };

  body.appendChild(el('div', { class: 'e2ee-room__config' }, [
    relayInput,
    saveRelayBtn,
    ttlSelect,
  ]));
  body.appendChild(el('div', { class: 'e2ee-room__acts' }, [
    el('button', {
      type: 'button',
      class: 'btn btn--sm btn--solid e2ee-create-btn',
      text: mode === 'johari'
        ? '创建加密盲盒房（本地/离线模式）'
        : '创建加密合盘房（本地/离线模式）',
      onclick: () => createRoom({ forceOfflineSeal: false }),
    }),
    el('button', {
      type: 'button',
      class: 'btn btn--sm btn--ghost',
      text: '仅生成离线封签 HA4E1-',
      onclick: () => createRoom({ forceOfflineSeal: true }),
    }),
  ]));
  body.appendChild(statusLine);
  body.appendChild(activeBox);

  window.addEventListener('hashchange', () => {
    if (unsubBc) { unsubBc(); unsubBc = null; }
  }, { once: true });

  return det;
}

/* ------------------------------------------------------------
   #/join 受邀方解密进房与加密回传视图
   ------------------------------------------------------------ */

export async function renderE2eeRoomJoin(root, {
  App,
  DATA,
  query = {},
  fragmentKey = '',
  go,
  renderCompareFn,
  renderJohariGuestFn,
} = {}) {
  const roomId = String(query.room || query.id || '').trim();
  const mode = query.mode === 'johari' ? 'johari' : 'compare';
  const relayRaw = String(query.relay || '').trim();
  const sealParam = String(query.blob || '').trim();

  const wrap = el('div', { class: 'express-result e2ee-join-view', id: 'e2ee-join-view' });
  root.appendChild(wrap);

  if (!e2eeSupported()) {
    wrap.appendChild(el('div', { class: 'empty' }, [
      el('h3', { text: '当前环境不支持端到端加密' }),
      el('p', { text: 'Web Crypto 需要 HTTPS 或 localhost 环境。请改用默认 HA4-/HA4J- 短码。' }),
      el('a', { class: 'btn', href: '#/', text: '返回大厅' }),
    ]));
    return;
  }

  if (!fragmentKey || !roomId) {
    wrap.appendChild(el('div', { class: 'empty' }, [
      el('h3', { text: '加密房间链接不完整' }),
      el('p', { text: '缺少房间号或 #key= 解密片段。请确认复制了完整邀请链接。' }),
      el('a', { class: 'btn', href: '#/', text: '返回大厅' }),
    ]));
    return;
  }

  const loading = el('div', { class: 'empty', text: '正在本地解密房间信封…' });
  wrap.appendChild(loading);

  let hostBlob = null;
  let transport = 'local-relay';
  let safeRelayUrl = '';

  if (sealParam) {
    const parsed = e2eeParseSeal(sealParam);
    if (!parsed.ok) {
      wrap.innerHTML = '';
      wrap.appendChild(el('div', { class: 'empty' }, [
        el('h3', { text: '离线加密封签无效' }),
        el('p', { text: parsed.error }),
        el('a', { class: 'btn', href: '#/', text: '返回大厅' }),
      ]));
      return;
    }
    hostBlob = parsed.blob;
    transport = 'offline-seal';
  } else {
    try {
      const adapter = relayRaw
        ? createE2eeRelayAdapter(relayRaw, { secretKeyB64: fragmentKey })
        : LocalOnlyAdapter;
      if (relayRaw) {
        safeRelayUrl = adapter.endpoint;
        transport = 'remote-relay';
      }
      const fetched = await adapter.fetchInviteRoom(roomId);
      if (!fetched.ok || !fetched.hostBlob) {
        wrap.innerHTML = '';
        wrap.appendChild(el('div', { class: 'empty' }, [
          el('h3', { text: '房间不存在或已焚毁' }),
          el('p', { text: `状态：${fetched.error || 'room-not-found'}。房间过期或被房主销毁后无法再访问。` }),
          el('a', { class: 'btn', href: '#/', text: '返回大厅' }),
        ]));
        return;
      }
      hostBlob = fetched.hostBlob;
    } catch (err) {
      wrap.innerHTML = '';
      wrap.appendChild(el('div', { class: 'empty' }, [
        el('h3', { text: '无法连接加密中继' }),
        el('p', { text: err?.message || '网络不可达或中继地址被安全策略拒绝' }),
        el('a', { class: 'btn', href: '#/', text: '返回大厅' }),
      ]));
      return;
    }
  }

  const dec = await e2eeDecryptEnvelope({
    roomId,
    role: 'host',
    blob: hostBlob,
    keyB64: fragmentKey,
  });
  wrap.innerHTML = '';

  if (!dec.ok) {
    wrap.appendChild(el('div', { class: 'empty', id: 'e2ee-decrypt-error' }, [
      el('h3', { text: '密文解密失败（已拒收）' }),
      el('p', { text: dec.error || '密钥不匹配或密文已被篡改（AES-GCM 认证失败）。' }),
      el('a', { class: 'btn', href: '#/', text: '返回大厅' }),
    ]));
    return;
  }

  const hostEnv = dec.envelope;
  const e2eeRoomCtx = {
    roomId,
    mode: hostEnv.kind,
    keyB64: fragmentKey,
    relayUrl: safeRelayUrl,
    transport,
    hostNickname: hostEnv.nickname,
  };

  if (hostEnv.kind === 'johari') {
    const jDec = decodeJohari(hostEnv.code);
    if (!jDec.ok) {
      wrap.appendChild(el('div', { class: 'empty' }, [
        el('h3', { text: '盲盒印象码无效' }),
        el('p', { text: jDec.error }),
      ]));
      return;
    }
    wrap.appendChild(el('div', { class: 'e2ee-join-banner' }, [
      el('span', { class: 'e2ee-badge is-live', text: 'E2EE 已本地解密' }),
      el('span', { text: `来自「${hostEnv.nickname || '朋友'}」的加密印象盲盒（房号 ${roomId}）。答完后可加密投递回房间，中继全程不可见。` }),
    ]));
    if (typeof renderJohariGuestFn === 'function') {
      renderJohariGuestFn(wrap, jDec, DATA, { e2eeRoom: e2eeRoomCtx });
    }
    return;
  }

  // compare 模式
  const selfHasScores = Object.values(App.state.computedScores || {}).some(Number.isFinite);
  if (!selfHasScores) {
    savePendingE2eeJoin({
      roomId,
      mode: 'compare',
      relayUrl: safeRelayUrl,
      keyB64: fragmentKey,
      seal: sealParam,
    });
    wrap.appendChild(el('div', { class: 'e2ee-join-banner' }, [
      el('span', { class: 'e2ee-badge is-live', text: 'E2EE 已本地解密' }),
      el('span', { text: `已解开「${hostEnv.nickname || '对方'}」的加密合盘邀约。你还没有本机档案，完成 28 题极速版即可回来自动成盘（房号与密钥仅暂存在本次标签页 sessionStorage）。` }),
    ]));
    wrap.appendChild(el('div', { class: 'express-actions', style: { marginTop: '14px' } }, [
      el('button', {
        type: 'button',
        class: 'btn btn--solid',
        text: '先测 28 题极速版（约 3 分钟）',
        onclick: () => go('#/express'),
      }),
      el('a', { class: 'btn btn--ghost', href: '#/', text: '去选完整卷宗' }),
    ]));
    return;
  }

  const hostDec = decodeSoulCode(hostEnv.code, DATA.dimOrder);
  if (!hostDec.ok) {
    wrap.appendChild(el('div', { class: 'empty' }, [
      el('h3', { text: '解密出的存档码无效' }),
      el('p', { text: hostDec.error }),
    ]));
    return;
  }

  const guestCode = encodeSoulCode(App.state, DATA.dimOrder);
  const replyStatus = el('span', { class: 'e2ee-room__status', text: '' });
  const sealOut = el('div', { class: 'code-box', style: { display: 'none', marginTop: '10px' } });
  const replyBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--solid',
    id: 'e2ee-send-compare-reply',
    text: transport === 'offline-seal' ? '生成加密回执封签 HA4E1-' : '加密回传我的档案',
    onclick: async () => {
      try {
        const guestBlob = await e2eeEncryptEnvelope({
          roomId,
          role: 'guest',
          kind: 'compare',
          code: guestCode,
          nickname: e2eeSafeNickname(App.state.nickname || ''),
          relation: e2eeSafeRelation(''),
          keyB64: fragmentKey,
        });
        const seal = e2eeFormatSeal(guestBlob);
        if (transport === 'offline-seal') {
          sealOut.style.display = 'block';
          sealOut.textContent = seal;
          await copyText(seal);
          replyStatus.textContent = '已生成并复制 HA4E1- 离线加密回执，发回给发起人即可拆封。';
          toast('已复制 HA4E1- 加密回执');
          return;
        }
        const adapter = e2eePanelAdapter(safeRelayUrl, fragmentKey);
        const sub = await adapter.submitGuestToRoom(roomId, guestBlob);
        if (!sub.ok) {
          replyStatus.textContent = `回传失败：${sub.error || sub.reason || '未知错误'}`;
          return;
        }
        replyBtn.disabled = true;
        replyBtn.textContent = '已加密回传 ✓';
        replyStatus.textContent = '已通过 AES-256-GCM 加密投递到房间（中继无法读取内容）。';
        toast('已加密回传你的档案');
      } catch (err) {
        replyStatus.textContent = `加密回传失败：${err?.message || '未知错误'}`;
      }
    },
  });

  wrap.appendChild(el('div', { class: 'e2ee-join-banner', id: 'e2ee-compare-join-banner' }, [
    el('span', { class: 'e2ee-badge is-live', text: 'E2EE 已本地解密' }),
    el('span', { text: `已解开「${hostEnv.nickname || '对方'}」的加密邀约（房号 ${roomId}）。下方已自动完成双人合盘，可一键将你的档案加密回传给对方。` }),
    el('div', { class: 'e2ee-room__acts', style: { marginTop: '8px' } }, [replyBtn, replyStatus]),
    sealOut,
  ]));

  const cmpRoot = el('div', { id: 'e2ee-compare-host' });
  wrap.appendChild(cmpRoot);
  if (typeof renderCompareFn === 'function') {
    renderCompareFn(cmpRoot, {
      App,
      DATA,
      go,
      query,
      inviteCode: hostEnv.code,
      soulCode: () => guestCode,
    });
  }
}

/* 供 SocialView showQuadrants 使用的加密回传工具 */
export async function submitEncryptedJohariReply(e2eeRoom, { backCode, guestName = '', relation = '' }) {
  const guestBlob = await e2eeEncryptEnvelope({
    roomId: e2eeRoom.roomId,
    role: 'guest',
    kind: 'johari',
    code: backCode,
    nickname: e2eeSafeNickname(guestName || ''),
    relation: e2eeSafeRelation(relation),
    keyB64: e2eeRoom.keyB64,
  });
  const seal = e2eeFormatSeal(guestBlob);
  if (e2eeRoom.transport === 'offline-seal') {
    return { ok: true, offline: true, seal };
  }
  const adapter = e2eePanelAdapter(e2eeRoom.relayUrl || '', e2eeRoom.keyB64);
  const sub = await adapter.submitGuestToRoom(e2eeRoom.roomId, guestBlob);
  return { ...sub, seal, offline: false };
}
