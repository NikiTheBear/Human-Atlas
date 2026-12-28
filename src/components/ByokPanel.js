/* ============================================================
   ByokPanel.js — 跨场景通用浏览器直连 AI 深谈面板（BYOK / 本地 Ollama）
   · 供个人报告、双人合盘/投射对照、群像星图、乔哈里窗复用
   · 默认严格零联网；API Key 仅存于 sessionStorage（勾选后存 localStorage）
   · 绝不写入历史记录或任何导出文件
   ============================================================ */

import { el, copyText, downloadText, toast } from '../core/utils.js';
import {
  BYOK_PRESETS, BYOK_SCOPE_TEMPLATES, SCALE_GUARD, WRITING_LORE_COMPACT,
  loadByokConfig, saveByokConfig, clearByokKey, streamOpenAICompatible,
  testOpenAIConnection, loadByokHistory, saveByokHistory, clearByokHistory,
  parseInlineMarkdown, parseMarkdownBlocks,
} from '../core/dossierCore.js';
import {
  detectOnDeviceAI,
  trimPromptForOnDevice,
  createOnDeviceSession,
  streamOnDeviceTurn,
} from '../core/localAiAdapter.js';

function byokRenderInlineMd(container, text) {
  parseInlineMarkdown(text).forEach((tok) => {
    if (tok.type === 'strong') container.appendChild(el('strong', { text: tok.value }));
    else if (tok.type === 'code') container.appendChild(el('code', { class: 'byok-code', text: tok.value }));
    else container.appendChild(document.createTextNode(tok.value));
  });
}

function byokRenderSafeMarkdown(container, md) {
  container.innerHTML = '';
  const blocks = parseMarkdownBlocks(md);
  if (!blocks.length) {
    container.appendChild(el('p', { class: 'byok-md__empty', text: '（等待模型输出…）' }));
    return;
  }
  blocks.forEach((b) => {
    if (b.type === 'heading') {
      const tag = `h${Math.min(4, Math.max(2, b.level + 1))}`;
      const h = el(tag, { class: `byok-md__h byok-md__h--${b.level}` });
      byokRenderInlineMd(h, b.text);
      container.appendChild(h);
    } else if (b.type === 'hr') {
      container.appendChild(el('hr', { class: 'byok-md__hr' }));
    } else if (b.type === 'blockquote') {
      const q = el('blockquote', { class: 'byok-md__quote' });
      byokRenderInlineMd(q, b.text);
      container.appendChild(q);
    } else if (b.type === 'ul' || b.type === 'ol') {
      const lst = el(b.type, { class: 'byok-md__list' });
      b.items.forEach((it) => {
        const li = el('li');
        byokRenderInlineMd(li, it);
        lst.appendChild(li);
      });
      container.appendChild(lst);
    } else {
      const p = el('p', { class: 'byok-md__p' });
      const lines = b.text.split('\n');
      lines.forEach((ln, idx) => {
        if (idx > 0) p.appendChild(el('br'));
        byokRenderInlineMd(p, ln);
      });
      container.appendChild(p);
    }
  });
}

export function createByokPanel({
  scope = 'solo',
  id = 'byok-panel',
  getPrompt,
  templates = null,
  titlePrefix = '可选 · 浏览器直连 AI 深谈（自带 Key / 本地 Ollama）',
  note = '默认完全零联网；仅在你点击发送时，直接向你填写的 OpenAI 兼容接口发送确定性密文（已内置刻度防误读与写作纪律）。API Key 默认仅存于当前标签页 sessionStorage，会话历史仅保留最近 3 条且绝不含 Key。',
  sceneOptions = null,
  collapsed = false,
  downloadPrefix = 'human-atlas-ai-reply',
} = {}) {
  const cfg = loadByokConfig();
  const tplList = Array.isArray(templates) && templates.length
    ? templates
    : (BYOK_SCOPE_TEMPLATES[scope] || BYOK_SCOPE_TEMPLATES.solo);
  let controller = null;
  let onDeviceSession = null;
  let onDeviceApi = null;
  let onDeviceCaps = null;
  let activeMode = 'byok'; // 默认停留在 BYOK 标签，零破坏既有交互与单测
  let sessionId = `byok_${scope}_${Date.now()}`;
  let activeTemplate = tplList[0];
  let selectedScene = Array.isArray(sceneOptions) && sceneOptions.length ? sceneOptions[0] : '';
  let turns = [];
  let apiMessages = [];
  let histories = loadByokHistory(scope);

  const panel = el('div', { class: 'byok-panel', id });
  panel.appendChild(el('div', { class: 'byok-panel__head' }, [
    el('div', {}, [
      el('div', { class: 'byok-panel__title', text: titlePrefix }),
      el('p', { class: 'byok-panel__note', text: note }),
    ]),
  ]));

  const destroyOnDeviceSession = () => {
    if (onDeviceSession) {
      try { onDeviceSession.destroy?.(); } catch { /* ignore */ }
      onDeviceSession = null;
      onDeviceApi = null;
    }
  };

  // HA-11 · 引擎切换栏与实时能力徽章（只读探测，零权重/零 SDK）
  const modeBtnByok = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--ghost byok-mode-btn is-on',
    dataset: { mode: 'byok' },
    text: '云端 / Ollama (BYOK)',
  });
  const modeBtnLocal = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--ghost byok-mode-btn',
    dataset: { mode: 'on-device' },
    text: '端侧内置 AI（零出境）',
  });
  const capPromptPill = el('span', { class: 'byok-cap-pill is-off', id: `${id}-cap-prompt`, text: '端侧 Prompt API · 探测中…' });
  const capGpuPill = el('span', { class: 'byok-cap-pill is-off', id: `${id}-cap-gpu`, text: 'WebGPU · 探测中…' });
  panel.appendChild(el('div', { class: 'byok-mode-bar' }, [
    el('div', { class: 'byok-mode-tabs' }, [modeBtnByok, modeBtnLocal]),
    el('div', { class: 'byok-cap-row' }, [capPromptPill, capGpuPill]),
  ]));

  const onDeviceBanner = el('div', { class: 'byok-ondevice-box', style: { display: 'none' } });
  const onDeviceDlBar = el('div', { class: 'byok-dl-bar', style: { display: 'none' } }, [
    el('div', { class: 'byok-dl-bar__fill' }),
  ]);
  const onDeviceFallback = el('div', { class: 'byok-ondevice-fallback', style: { display: 'none' } });
  panel.appendChild(onDeviceBanner);
  panel.appendChild(onDeviceDlBar);
  panel.appendChild(onDeviceFallback);

  const urlInput = el('input', {
    class: 'byok-input',
    type: 'url',
    value: cfg.baseUrl,
    placeholder: 'https://api.deepseek.com/v1 或 http://localhost:11434/v1',
  });
  const modelInput = el('input', {
    class: 'byok-input',
    type: 'text',
    value: cfg.model,
    placeholder: 'deepseek-chat / gpt-4o-mini / qwen2.5:14b',
  });
  const keyInput = el('input', {
    class: 'byok-input',
    type: 'password',
    value: cfg.apiKey,
    autocomplete: 'off',
    placeholder: '填入你的 API Key（本地 Ollama 可留空）',
  });
  const rememberCheck = el('input', {
    type: 'checkbox',
    checked: cfg.rememberKey,
  });
  const focusInput = el('textarea', {
    class: 'byok-textarea',
    rows: 2,
    value: activeTemplate.prompt,
    placeholder: '输入你想深挖的现实问题，或直接点选上方主题模板…',
  });
  const followInput = el('textarea', {
    class: 'byok-textarea',
    rows: 2,
    placeholder: '继续追问上一轮分析：例如「如果我在周日晚上遇到这个触发点，第一句话该怎么说？」',
  });

  const persist = () => saveByokConfig({
    baseUrl: urlInput.value,
    model: modelInput.value,
    apiKey: keyInput.value,
    rememberKey: rememberCheck.checked,
  });
  [urlInput, modelInput, keyInput, rememberCheck].forEach((inp) => {
    inp.addEventListener('change', persist);
  });

  // 可选关系场景选择器（双人合盘 / 投射对照）
  if (Array.isArray(sceneOptions) && sceneOptions.length) {
    const sceneRow = el('div', { class: 'byok-scenes' }, [
      el('span', { class: 'byok-presets__label', text: '关系场景：' }),
    ]);
    const sceneBtns = sceneOptions.map((sc) => {
      const b = el('button', {
        type: 'button',
        class: `btn btn--sm btn--ghost byok-scene${sc === selectedScene ? ' is-on' : ''}`,
        text: sc,
        onclick: () => {
          selectedScene = sc;
          sceneBtns.forEach((x, idx) => x.classList.toggle('is-on', sceneOptions[idx] === sc));
        },
      });
      sceneRow.appendChild(b);
      return b;
    });
    panel.appendChild(sceneRow);
  }

  // 主题分析模板
  const tplRow = el('div', { class: 'byok-templates' }, [
    el('span', { class: 'byok-presets__label', text: '深谈主题：' }),
  ]);
  const tplButtons = tplList.map((tpl) => {
    const b = el('button', {
      type: 'button',
      class: `btn btn--sm btn--ghost byok-tpl${tpl.id === activeTemplate.id ? ' is-on' : ''}`,
      text: tpl.label,
      onclick: () => {
        activeTemplate = tpl;
        focusInput.value = tpl.prompt;
        tplButtons.forEach((x, idx) => x.classList.toggle('is-on', tplList[idx].id === tpl.id));
      },
    });
    tplRow.appendChild(b);
    return b;
  });
  panel.appendChild(tplRow);

  // 预设切换
  const presets = el('div', { class: 'byok-presets' }, [
    el('span', { class: 'byok-presets__label', text: '快速预设：' }),
    ...BYOK_PRESETS.map((p) => el('button', {
      type: 'button',
      class: 'btn btn--sm btn--ghost byok-preset',
      text: p.label,
      onclick: () => {
        urlInput.value = p.baseUrl;
        modelInput.value = p.model;
        persist();
        toast(`已填入 ${p.label} 预设`);
      },
    })),
    el('button', {
      type: 'button',
      class: 'btn btn--sm btn--ghost',
      text: '清除已存 Key',
      onclick: () => {
        clearByokKey();
        keyInput.value = '';
        rememberCheck.checked = false;
        toast('本地保存的 Key 已清除');
      },
    }),
  ]);
  const form = el('div', { class: 'byok-form' }, [
    el('label', { class: 'byok-field' }, [el('span', { text: 'API Base URL' }), urlInput]),
    el('label', { class: 'byok-field' }, [el('span', { text: '模型名称（Model）' }), modelInput]),
    el('label', { class: 'byok-field byok-field--wide' }, [el('span', { text: 'API Key（浏览器本地发送，不经过本站服务器）' }), keyInput]),
    el('label', { class: 'byok-check' }, [rememberCheck, el('span', { text: '将 Key 保存在本机 localStorage（仅私人设备建议勾选）' })]),
  ]);
  const byokFieldsWrap = el('div', { class: 'byok-remote-wrap' }, [presets, form]);
  panel.appendChild(byokFieldsWrap);

  const statusLine = el('div', { class: 'byok-status', text: '' });
  const threadBox = el('div', { class: 'byok-thread', style: { display: 'none' } });
  const followBox = el('div', { class: 'byok-follow', style: { display: 'none' } });
  const historyBox = el('div', { class: 'byok-history' });

  const formatThreadMarkdown = () => turns.map((t) => (
    t.role === 'user'
      ? `## 提问${t.label ? ` · ${t.label}` : ''}\n\n${t.content}`
      : `## AI 深谈回应\n\n${t.content}`
  )).join('\n\n---\n\n');

  const renderThread = () => {
    threadBox.innerHTML = '';
    if (!turns.length) {
      threadBox.style.display = 'none';
      followBox.style.display = 'none';
      return;
    }
    threadBox.style.display = 'flex';
    followBox.style.display = 'flex';
    turns.forEach((t, idx) => {
      const bubble = el('article', { class: `byok-turn byok-turn--${t.role}` });
      bubble.appendChild(el('div', {
        class: 'byok-turn__role',
        text: t.role === 'user'
          ? (t.label ? `提问 · ${t.label}` : `追问 #${Math.ceil((idx + 1) / 2)}`)
          : `咨询师回应 · ${activeMode === 'on-device' ? '浏览器内置 AI (On-Device)' : (modelInput.value.trim() || 'AI')}`,
      }));
      const body = el('div', { class: 'byok-md' });
      byokRenderSafeMarkdown(body, t.content);
      bubble.appendChild(body);
      threadBox.appendChild(bubble);
    });
  };

  const SYSTEM_PROMPT_TEXT = [
    '你是一位克制、犀利、基于心理测量数据与行为证据进行分析的深度咨询师。不要阿谀奉承，不要输出星座鸡汤，严格围绕具体分数、矛盾结构与可验证微行动给出中文回应。',
    SCALE_GUARD,
    WRITING_LORE_COMPACT,
  ].join('\n\n');

  const renderHistory = () => {
    historyBox.innerHTML = '';
    if (!histories.length) return;
    historyBox.appendChild(el('span', { class: 'byok-presets__label', text: '最近深谈：' }));
    histories.forEach((h) => {
      historyBox.appendChild(el('button', {
        type: 'button',
        class: 'btn btn--sm btn--ghost byok-hist-btn',
        text: `${h.title}（${Math.ceil(h.turns.length / 2)}轮）`,
        onclick: () => {
          sessionId = h.id;
          turns = h.turns.map((x) => ({ ...x }));
          apiMessages = [
            { role: 'system', content: SYSTEM_PROMPT_TEXT },
            ...turns.map((x) => ({ role: x.role, content: x.content })),
          ];
          renderThread();
          copyReplyBtn.disabled = false;
          downloadReplyBtn.disabled = false;
          statusLine.textContent = `已载入历史深谈「${h.title}」（${h.model || '本地缓存'}）`;
        },
      }));
    });
    historyBox.appendChild(el('button', {
      type: 'button',
      class: 'btn btn--sm btn--ghost',
      text: '清空历史',
      onclick: () => {
        clearByokHistory(scope);
        histories = [];
        renderHistory();
        toast('已清除本场景本地深谈历史');
      },
    }));
  };

  const copyReplyBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--ghost',
    text: '复制对话全文',
    disabled: true,
    onclick: async () => {
      const text = formatThreadMarkdown();
      if (!text) return;
      const ok = await copyText(text);
      if (ok) toast('已复制深谈全文');
      else {
        downloadText(`${downloadPrefix}-${Date.now()}.md`, text, 'text/markdown;charset=utf-8');
        toast('已下载深谈文本');
      }
    },
  });
  const downloadReplyBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--ghost',
    text: '下载 .md',
    disabled: true,
    onclick: () => {
      const text = formatThreadMarkdown();
      if (!text) return;
      downloadText(`${downloadPrefix}-${Date.now()}.md`, text, 'text/markdown;charset=utf-8');
      toast('已下载深谈 Markdown');
    },
  });
  const testBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--ghost',
    text: '测试连通性',
    onclick: async () => {
      persist();
      const base = urlInput.value.trim();
      const mod = modelInput.value.trim();
      const key = keyInput.value.trim();
      if (!base || !mod) {
        statusLine.textContent = '请先填写 API Base URL 与模型名称。';
        return;
      }
      testBtn.disabled = true;
      statusLine.textContent = `正在探测 ${mod} 连通性…`;
      try {
        await testOpenAIConnection({ baseUrl: base, apiKey: key, model: mod });
        statusLine.textContent = `连通成功：${mod} 已就绪，可开始深谈。`;
      } catch (err) {
        statusLine.textContent = `连通失败：${err?.message || String(err)}（注意部分接口限制浏览器 CORS，可改用 Ollama 或复制上方密文）`;
      } finally {
        testBtn.disabled = false;
      }
    },
  });
  const stopBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--ghost',
    text: '停止生成',
    disabled: true,
    onclick: () => {
      if (controller) controller.abort();
    },
  });

  const validateEndpoint = () => {
    const base = urlInput.value.trim();
    const mod = modelInput.value.trim();
    const key = keyInput.value.trim();
    const isLocal = /localhost|127\.0\.0\.1/.test(base);
    if (!base || !mod) {
      statusLine.textContent = '请先填写 API Base URL 与模型名称。';
      return null;
    }
    if (!isLocal && !key) {
      statusLine.textContent = '远程接口需要填写 API Key（若使用本地 Ollama 请点击上方「Ollama 本地」预设）。';
      return null;
    }
    return { base, mod, key };
  };

  const runOnDeviceTurn = async ({ userLabel, userDisplay, userPrompt, isNew }) => {
    const trimmed = trimPromptForOnDevice(userPrompt);
    if (isNew) {
      if (controller) controller.abort();
      destroyOnDeviceSession();
      sessionId = `ondevice_${scope}_${Date.now()}`;
      turns = [];
      apiMessages = [];
    }
    turns.push({ role: 'user', label: userLabel, content: userDisplay });
    const assistantTurn = { role: 'assistant', label: '', content: '' };
    turns.push(assistantTurn);
    renderThread();

    const assistantBody = threadBox.lastElementChild?.querySelector('.byok-md');
    controller = new AbortController();
    runBtn.disabled = true;
    followBtn.disabled = true;
    stopBtn.disabled = false;
    copyReplyBtn.disabled = true;
    downloadReplyBtn.disabled = true;
    onDeviceDlBar.style.display = 'none';
    const dlFill = onDeviceDlBar.querySelector('.byok-dl-bar__fill');

    try {
      if (!onDeviceSession) {
        statusLine.textContent = '正在启动浏览器端侧内置 AI（零出境）…';
        const created = await createOnDeviceSession({
          systemPrompt: SYSTEM_PROMPT_TEXT,
          signal: controller.signal,
          onDownloadProgress: (pct) => {
            onDeviceDlBar.style.display = 'block';
            if (dlFill) dlFill.style.width = `${pct}%`;
            statusLine.textContent = `浏览器正在准备内置模型组件：${pct}%（本站零权重打包）`;
          },
        });
        onDeviceSession = created.session;
        onDeviceApi = created.api;
        onDeviceDlBar.style.display = 'none';
      }
      statusLine.textContent = trimmed.trimmed
        ? `端侧 ${onDeviceApi || 'Prompt API'} 推理中…（端侧上下文保护：已从 ${trimmed.originalChars} 字精简至 ${trimmed.text.length} 字）`
        : `端侧 ${onDeviceApi || 'Prompt API'} 零出境推理中…`;
      const full = await streamOnDeviceTurn({
        session: onDeviceSession,
        prompt: trimmed.text,
        signal: controller.signal,
        onToken: (_, acc) => {
          assistantTurn.content = acc;
          if (assistantBody) byokRenderSafeMarkdown(assistantBody, acc);
        },
      });
      assistantTurn.content = full;
      if (assistantBody) byokRenderSafeMarkdown(assistantBody, full);
      histories = saveByokHistory({
        id: sessionId,
        scope,
        title: selectedScene ? `${selectedScene} · ${activeTemplate.label}` : activeTemplate.label,
        model: '浏览器内置 AI (On-Device)',
        updatedAt: Date.now(),
        turns,
      });
      renderHistory();
      statusLine.textContent = `已完成（端侧零出境 · 本轮 ${full.length} 字 · 共 ${Math.ceil(turns.length / 2)} 轮）${trimmed.trimmed ? ' · 已启用上下文保护精简' : ''}`;
      copyReplyBtn.disabled = !full;
      downloadReplyBtn.disabled = !full;
    } catch (err) {
      if (err?.name === 'AbortError') {
        statusLine.textContent = `已手动停止（已生成 ${assistantTurn.content.length} 字）`;
        copyReplyBtn.disabled = !assistantTurn.content;
        downloadReplyBtn.disabled = !assistantTurn.content;
      } else {
        turns.pop();
        turns.pop();
        renderThread();
        destroyOnDeviceSession();
        statusLine.textContent = `端侧推理失败：${err?.message || String(err)}（可切回本地 Ollama 或一键复制密文）`;
      }
    } finally {
      controller = null;
      runBtn.disabled = false;
      followBtn.disabled = false;
      stopBtn.disabled = true;
      onDeviceDlBar.style.display = 'none';
    }
  };

  const runTurn = async ({ userLabel, userDisplay, userPrompt, isNew }) => {
    if (activeMode === 'on-device') {
      await runOnDeviceTurn({ userLabel, userDisplay, userPrompt, isNew });
      return;
    }
    persist();
    const ep = validateEndpoint();
    if (!ep) return;
    if (isNew) {
      sessionId = `byok_${scope}_${Date.now()}`;
      turns = [];
      apiMessages = [{ role: 'system', content: SYSTEM_PROMPT_TEXT }];
    }
    turns.push({ role: 'user', label: userLabel, content: userDisplay });
    const assistantTurn = { role: 'assistant', label: '', content: '' };
    turns.push(assistantTurn);
    apiMessages.push({ role: 'user', content: userPrompt });
    renderThread();

    const assistantBody = threadBox.lastElementChild?.querySelector('.byok-md');
    controller = new AbortController();
    runBtn.disabled = true;
    followBtn.disabled = true;
    stopBtn.disabled = false;
    copyReplyBtn.disabled = true;
    downloadReplyBtn.disabled = true;
    statusLine.textContent = `正在直连 ${ep.mod}，流式解析中…`;

    try {
      const full = await streamOpenAICompatible({
        baseUrl: ep.base,
        apiKey: ep.key,
        model: ep.mod,
        signal: controller.signal,
        messages: apiMessages,
        onToken: (_, acc) => {
          assistantTurn.content = acc;
          if (assistantBody) byokRenderSafeMarkdown(assistantBody, acc);
        },
      });
      assistantTurn.content = full;
      if (assistantBody) byokRenderSafeMarkdown(assistantBody, full);
      apiMessages.push({ role: 'assistant', content: full });
      histories = saveByokHistory({
        id: sessionId,
        scope,
        title: selectedScene ? `${selectedScene} · ${activeTemplate.label}` : activeTemplate.label,
        model: ep.mod,
        updatedAt: Date.now(),
        turns,
      });
      renderHistory();
      statusLine.textContent = `已完成（本轮 ${full.length} 字 · 共 ${Math.ceil(turns.length / 2)} 轮）· 仅保存在本机`;
      copyReplyBtn.disabled = !full;
      downloadReplyBtn.disabled = !full;
    } catch (err) {
      if (err?.name === 'AbortError') {
        if (assistantTurn.content) apiMessages.push({ role: 'assistant', content: assistantTurn.content });
        statusLine.textContent = `已手动停止（已生成 ${assistantTurn.content.length} 字）`;
        copyReplyBtn.disabled = !assistantTurn.content;
        downloadReplyBtn.disabled = !assistantTurn.content;
      } else {
        apiMessages.pop();
        turns.pop();
        turns.pop();
        renderThread();
        statusLine.textContent = `请求失败：${err?.message || String(err)}（注意部分服务商限制浏览器直连跨域 CORS，可改用本地 Ollama 或一键复制密文粘贴到网页对话）`;
      }
    } finally {
      controller = null;
      runBtn.disabled = false;
      followBtn.disabled = false;
      stopBtn.disabled = true;
    }
  };

  const runBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--gold',
    text: '开始流式深谈',
    onclick: () => {
      const prompt = typeof getPrompt === 'function'
        ? getPrompt({ focusQuestion: focusInput.value, scene: selectedScene })
        : '';
      runTurn({
        userLabel: selectedScene ? `${selectedScene} · ${activeTemplate.label}` : activeTemplate.label,
        userDisplay: focusInput.value.trim() || activeTemplate.prompt,
        userPrompt: prompt,
        isNew: true,
      });
    },
  });

  const followBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--solid',
    text: '继续追问',
    onclick: () => {
      const q = followInput.value.trim();
      if (!q) { toast('先写下你想追问的问题'); return; }
      followInput.value = '';
      runTurn({ userLabel: '', userDisplay: q, userPrompt: q, isNew: false });
    },
  });

  const resetConvBtn = el('button', {
    type: 'button',
    class: 'btn btn--sm btn--ghost',
    text: '开启新对话',
    onclick: () => {
      if (controller) controller.abort();
      destroyOnDeviceSession();
      turns = [];
      apiMessages = [];
      renderThread();
      copyReplyBtn.disabled = true;
      downloadReplyBtn.disabled = true;
      statusLine.textContent = '已开启新对话，可重选主题模板发起深谈。';
    },
  });

  const focusWrap = el('label', { class: 'byok-field byok-field--wide' }, [
    el('span', { text: '首轮深谈切入点（可编辑）' }),
    focusInput,
  ]);
  const actionsRow = el('div', { class: 'byok-actions' }, [
    runBtn, testBtn, stopBtn, copyReplyBtn, downloadReplyBtn,
  ]);

  const applyModeUi = () => {
    const isLocal = activeMode === 'on-device';
    modeBtnByok.classList.toggle('is-on', !isLocal);
    modeBtnLocal.classList.toggle('is-on', isLocal);

    if (!isLocal) {
      byokFieldsWrap.style.display = '';
      testBtn.style.display = '';
      onDeviceBanner.style.display = 'none';
      onDeviceFallback.style.display = 'none';
      onDeviceDlBar.style.display = 'none';
      focusWrap.style.display = '';
      actionsRow.style.display = '';
      runBtn.textContent = '开始流式深谈';
      runBtn.disabled = false;
      return;
    }

    byokFieldsWrap.style.display = 'none';
    testBtn.style.display = 'none';
    const avail = onDeviceCaps?.promptApi?.availability || 'unavailable';
    const gpu = onDeviceCaps?.webgpu;
    const gpuText = gpu?.hasAdapter
      ? `WebGPU 适配器可用${gpu.hasF16 ? '（支持 shader-f16）' : ''}${gpu.maxBufferMB ? ` · maxBuffer ${gpu.maxBufferMB} MB` : ''}`
      : gpu?.supported
        ? '浏览器支持 WebGPU 但未获得硬件适配器'
        : '当前环境无 WebGPU 接口';

    if (avail === 'available' || avail === 'downloadable' || avail === 'downloading') {
      onDeviceFallback.style.display = 'none';
      onDeviceBanner.style.display = 'block';
      onDeviceBanner.innerHTML = '';
      onDeviceBanner.appendChild(el('b', {
        text: `零出境端侧模式已激活 · ${onDeviceCaps.promptApi.api || 'Prompt API'}`,
      }));
      onDeviceBanner.appendChild(el('p', {
        text: `${onDeviceCaps.promptApi.reason}。推理完全在浏览器本地进行，零 API Key、零数据出境、本站零模型权重打包。${gpuText}。`,
      }));
      focusWrap.style.display = '';
      actionsRow.style.display = '';
      runBtn.textContent = '开始端侧深谈';
      runBtn.disabled = false;
    } else {
      onDeviceBanner.style.display = 'none';
      focusWrap.style.display = 'none';
      actionsRow.style.display = 'none';
      onDeviceFallback.style.display = 'block';
      onDeviceFallback.innerHTML = '';
      onDeviceFallback.appendChild(el('b', { text: '当前浏览器暂未开放端侧内置 AI' }));
      onDeviceFallback.appendChild(el('p', {
        text: `探测结果：${onDeviceCaps?.promptApi?.reason || 'Prompt API 不可用'}。${gpuText}。可在桌面 Chrome 138+ 中启用 chrome://flags/#prompt-api-for-gemini-nano 后刷新体验，或直接使用下方零出境替代方案。`,
      }));
      onDeviceFallback.appendChild(el('div', { class: 'byok-actions' }, [
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--solid',
          text: '切回本地 Ollama（同样零出境）',
          onclick: () => {
            activeMode = 'byok';
            urlInput.value = 'http://localhost:11434/v1';
            if (!modelInput.value.trim()) modelInput.value = 'qwen2.5:14b';
            persist();
            applyModeUi();
            toast('已切回本地 Ollama 零出境地址');
          },
        }),
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--ghost',
          text: '切回远程 BYOK 接口',
          onclick: () => {
            activeMode = 'byok';
            applyModeUi();
          },
        }),
        el('button', {
          type: 'button',
          class: 'btn btn--sm btn--ghost',
          text: '一键复制确定性密文',
          onclick: async () => {
            const prompt = typeof getPrompt === 'function'
              ? getPrompt({ focusQuestion: focusInput.value, scene: selectedScene })
              : '';
            const ok = await copyText(prompt);
            toast(ok ? '已复制确定性密文，可粘给任意大模型' : '复制失败，请手动复制');
          },
        }),
      ]));
    }
  };

  const refreshCaps = (caps) => {
    onDeviceCaps = caps;
    const avail = caps?.promptApi?.availability || 'unavailable';
    if (avail === 'available') {
      capPromptPill.className = 'byok-cap-pill is-ready';
      capPromptPill.textContent = `端侧 Prompt API · 就绪（${caps.promptApi.api}）`;
    } else if (avail === 'downloadable' || avail === 'downloading') {
      capPromptPill.className = 'byok-cap-pill is-dl';
      capPromptPill.textContent = `端侧 Prompt API · ${avail === 'downloading' ? '下载中' : '待下载'}`;
    } else {
      capPromptPill.className = 'byok-cap-pill is-off';
      capPromptPill.textContent = '端侧 Prompt API · 不可用';
    }
    const gpu = caps?.webgpu;
    if (gpu?.hasAdapter) {
      capGpuPill.className = 'byok-cap-pill is-ready';
      capGpuPill.textContent = `WebGPU · ${gpu.isFallback ? '软件回落' : '可用'}${gpu.hasF16 ? ' f16' : ''}`;
    } else {
      capGpuPill.className = 'byok-cap-pill is-off';
      capGpuPill.textContent = gpu?.supported ? 'WebGPU · 无适配器' : 'WebGPU · 不支持';
    }
    if (activeMode === 'on-device') applyModeUi();
  };

  modeBtnByok.addEventListener('click', () => {
    if (activeMode === 'byok') return;
    if (controller) controller.abort();
    destroyOnDeviceSession();
    activeMode = 'byok';
    applyModeUi();
  });
  modeBtnLocal.addEventListener('click', async () => {
    if (activeMode === 'on-device') return;
    if (controller) controller.abort();
    activeMode = 'on-device';
    if (!onDeviceCaps) refreshCaps(await detectOnDeviceAI());
    applyModeUi();
  });

  // 初始异步探测（只读、零联网、不自动切走用户正在使用的 BYOK 标签）
  detectOnDeviceAI().then(refreshCaps).catch(() => {});

  followBox.appendChild(followInput);
  followBox.appendChild(el('div', { class: 'byok-actions' }, [followBtn, resetConvBtn]));

  panel.appendChild(focusWrap);
  panel.appendChild(actionsRow);
  panel.appendChild(historyBox);
  panel.appendChild(statusLine);
  panel.appendChild(threadBox);
  panel.appendChild(followBox);
  renderHistory();

  window.addEventListener('hashchange', () => {
    if (controller) controller.abort();
    destroyOnDeviceSession();
  }, { once: true });

  if (collapsed) {
    const det = el('details', { class: 'byok-collapse', id: `${id}-collapse` }, [
      el('summary', { class: 'byok-collapse__summary', text: '展开浏览器直连 AI 深谈（BYOK / 本地 Ollama）' }),
      panel,
    ]);
    return det;
  }
  return panel;
}
