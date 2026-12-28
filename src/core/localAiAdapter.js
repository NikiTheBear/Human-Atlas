/* ============================================================
   localAiAdapter.js — HA-11 零出境浏览器端侧内置 AI 适配器
   · 渐进探测标准 LanguageModel（Chrome 138+）与旧版 window.ai.languageModel
   · 只读探测 WebGPU 适配器（绝不调用 requestDevice，零权重/零 SDK 打包）
   · 统一增量（delta）与累积（cumulative）双流式协议
   · 端侧小模型上下文窗口防爆裁剪器
   ============================================================ */

export const ONDEVICE_CONTEXT_LIMIT = 4600;

function localAiNormalizeAvail(raw) {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'available' || s === 'readily') return 'available';
  if (s === 'downloadable' || s === 'after-download') return 'downloadable';
  if (s === 'downloading') return 'downloading';
  return 'unavailable';
}

function localAiWithTimeout(promise, ms = 1500, fallback = null) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    Promise.resolve(promise).then(
      (val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      },
    );
  });
}

export async function probeWebGpuCapability(timeoutMs = 1500) {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  if (!nav || !('gpu' in nav) || typeof nav.gpu?.requestAdapter !== 'function') {
    return {
      supported: false,
      hasAdapter: false,
      isFallback: false,
      hasF16: false,
      maxBufferMB: 0,
    };
  }
  try {
    const adapter = await localAiWithTimeout(nav.gpu.requestAdapter(), timeoutMs, null);
    if (!adapter) {
      return {
        supported: true,
        hasAdapter: false,
        isFallback: false,
        hasF16: false,
        maxBufferMB: 0,
      };
    }
    const maxBytes = Number(adapter.limits?.maxBufferSize || 0);
    const hasF16 = typeof adapter.features?.has === 'function'
      ? Boolean(adapter.features.has('shader-f16'))
      : false;
    return {
      supported: true,
      hasAdapter: true,
      isFallback: Boolean(adapter.isFallbackAdapter),
      hasF16,
      maxBufferMB: maxBytes > 0 ? Math.round(maxBytes / (1024 * 1024)) : 0,
    };
  } catch {
    return {
      supported: true,
      hasAdapter: false,
      isFallback: false,
      hasF16: false,
      maxBufferMB: 0,
    };
  }
}

export async function detectOnDeviceAI({ timeoutMs = 1500 } = {}) {
  const g = typeof globalThis !== 'undefined' ? globalThis : {};
  const promptApi = {
    supported: false,
    api: null,
    availability: 'unavailable',
    reason: '当前浏览器未暴露 Built-in Prompt API（需桌面 Chrome 138+ 或开启实验项）',
  };

  try {
    const lm = g.LanguageModel;
    if (lm && typeof lm.availability === 'function' && typeof lm.create === 'function') {
      let rawAvail = null;
      try {
        rawAvail = await localAiWithTimeout(
          lm.availability({
            expectedInputs: [{ type: 'text', languages: ['zh', 'en'] }],
            expectedOutputs: [{ type: 'text', languages: ['zh', 'en'] }],
          }),
          timeoutMs,
          null,
        );
      } catch (err) {
        if (err?.name === 'TypeError') {
          rawAvail = await localAiWithTimeout(lm.availability(), timeoutMs, null);
        }
      }
      if (rawAvail === null) {
        rawAvail = await localAiWithTimeout(lm.availability(), timeoutMs, 'unavailable');
      }
      const norm = localAiNormalizeAvail(rawAvail);
      promptApi.supported = true;
      promptApi.api = 'LanguageModel';
      promptApi.availability = norm;
      promptApi.reason = norm === 'available'
        ? '浏览器内置语言模型已就绪（零出境）'
        : norm === 'downloadable'
          ? '检测到内置模型入口，首次点击深谈时将由浏览器下载模型组件'
          : norm === 'downloading'
            ? '浏览器正在下载内置模型组件…'
            : '内置模型当前不可用（硬件空间、策略或实验标志未满足）';
    } else if (g.ai?.languageModel && typeof g.ai.languageModel.capabilities === 'function' && typeof g.ai.languageModel.create === 'function') {
      const caps = await localAiWithTimeout(g.ai.languageModel.capabilities(), timeoutMs, null);
      const norm = localAiNormalizeAvail(caps?.available);
      promptApi.supported = true;
      promptApi.api = 'window.ai';
      promptApi.availability = norm;
      promptApi.reason = norm === 'available'
        ? '已检测到旧版 window.ai.languageModel（零出境）'
        : norm === 'downloadable'
          ? '旧版端侧模型待浏览器按需下载'
          : norm === 'downloading'
            ? '旧版端侧模型下载中…'
            : '旧版端侧模型当前不可用';
    }
  } catch (err) {
    promptApi.reason = `端侧 AI 探测受限：${err?.message || '未知原因'}`;
  }

  const webgpu = await probeWebGpuCapability(timeoutMs);
  const recommendedMode = promptApi.availability === 'available' ? 'on-device' : 'byok';
  return { promptApi, webgpu, recommendedMode };
}

function localAiTrimScoreSection(sectionText, keepCount = 16) {
  const lines = sectionText.split('\n');
  const head = [];
  const dataLines = [];
  const tail = [];
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    if (i === 0 || ln.startsWith('## ')) {
      head.push(ln);
    } else if (/^\s*[-*•]\s+.+/.test(ln) || /\|/.test(ln) || /Z[+-]?\d/.test(ln)) {
      dataLines.push(ln);
    } else if (dataLines.length === 0) {
      head.push(ln);
    } else {
      tail.push(ln);
    }
  }
  if (dataLines.length <= keepCount) return sectionText;
  const half = Math.floor(keepCount / 2);
  const kept = [...dataLines.slice(0, half), ...dataLines.slice(dataLines.length - half)];
  return [
    ...head,
    ...kept,
    `（端侧上下文保护：已精简展示最突出 ${kept.length} 维，原共 ${dataLines.length} 条）`,
    ...tail,
  ].join('\n');
}

export function trimPromptForOnDevice(prompt, maxChars = ONDEVICE_CONTEXT_LIMIT) {
  const raw = String(prompt || '');
  if (raw.length <= maxChars) return { text: raw, trimmed: false, originalChars: raw.length };

  const sections = raw.split(/\n(?=##\s)/);
  const next = sections.map((sec) => {
    if (sec.startsWith('## 全维得分')) {
      return localAiTrimScoreSection(sec, 16);
    }
    return sec;
  });
  let text = next.join('\n');

  if (text.length > maxChars) {
    // 若仍偏长，保留首段角色 + 刻度防误读 + 我的档案 + 写作纪律 + 我要你做的事 + 追问
    const priorityRe = /^##\s*(刻度防误读|我的档案|写作纪律|我要你做的事|我当前最想追问)/;
    const mandatory = [];
    const optional = [];
    next.forEach((sec, idx) => {
      if (idx === 0 || priorityRe.test(sec)) mandatory.push(sec);
      else optional.push(sec);
    });
    text = mandatory.join('\n');
    for (let i = 0; i < optional.length; i += 1) {
      if (text.length + optional[i].length + 1 <= maxChars) {
        text += `\n${optional[i]}`;
      }
    }
    if (text.length > maxChars) {
      // 确保末尾追问与核心刻度防误读不被裁掉
      const suffix = '\n\n（端侧上下文保护：超出窗口预算的内容已截断）';
      const budget = Math.max(200, maxChars - suffix.length);
      text = text.slice(0, budget) + suffix;
    }
  }
  return { text, trimmed: true, originalChars: raw.length };
}

function localAiExtractText(chunk) {
  if (typeof chunk === 'string') return chunk;
  if (chunk && typeof chunk.value === 'string') return chunk.value;
  return chunk == null ? '' : String(chunk);
}

async function localAiIterateStream(stream, onRawChunk, signal) {
  if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
    for await (const part of stream) {
      if (signal?.aborted) {
        const ab = new Error('Aborted');
        ab.name = 'AbortError';
        throw ab;
      }
      onRawChunk(localAiExtractText(part));
    }
    return;
  }
  if (stream && typeof stream.getReader === 'function') {
    const reader = stream.getReader();
    try {
      while (true) {
        if (signal?.aborted) {
          try { await reader.cancel(); } catch { /* ignore */ }
          const ab = new Error('Aborted');
          ab.name = 'AbortError';
          throw ab;
        }
        const { done, value } = await reader.read();
        if (done) break;
        onRawChunk(localAiExtractText(value));
      }
    } finally {
      try { reader.releaseLock?.(); } catch { /* ignore */ }
    }
    return;
  }
  onRawChunk(localAiExtractText(stream));
}

export async function createOnDeviceSession({
  systemPrompt = '',
  signal = null,
  onDownloadProgress = null,
} = {}) {
  const g = typeof globalThis !== 'undefined' ? globalThis : {};
  const monitor = typeof onDownloadProgress === 'function'
    ? (m) => {
      if (m && typeof m.addEventListener === 'function') {
        m.addEventListener('downloadprogress', (e) => {
          const loaded = Number(e?.loaded ?? 0);
          const total = Number(e?.total ?? 1);
          const pct = total > 0 ? Math.min(100, Math.max(0, Math.round((loaded / total) * 100))) : Math.min(100, Math.max(0, Math.round(loaded * 100)));
          onDownloadProgress(pct, e);
        });
      }
    }
    : undefined;

  if (g.LanguageModel && typeof g.LanguageModel.create === 'function') {
    const opts = {
      initialPrompts: systemPrompt ? [{ role: 'system', content: systemPrompt }] : undefined,
      signal: signal || undefined,
      monitor,
    };
    let session;
    try {
      session = await g.LanguageModel.create(opts);
    } catch (err) {
      if (err?.name === 'TypeError' && systemPrompt) {
        session = await g.LanguageModel.create({ systemPrompt, signal: signal || undefined, monitor });
      } else {
        throw err;
      }
    }
    return { api: 'LanguageModel', session };
  }

  if (g.ai?.languageModel && typeof g.ai.languageModel.create === 'function') {
    const session = await g.ai.languageModel.create({
      systemPrompt: systemPrompt || undefined,
      signal: signal || undefined,
      monitor,
    });
    return { api: 'window.ai', session };
  }

  throw new Error('当前浏览器不支持内置 Prompt API');
}

export async function streamOnDeviceTurn({
  session,
  prompt,
  signal = null,
  onToken = null,
} = {}) {
  if (!session) throw new Error('端侧模型会话未初始化');
  let acc = '';
  const handleChunk = (raw) => {
    const chunk = String(raw || '');
    if (!chunk) return;
    let delta;
    if (acc.length > 0 && chunk.startsWith(acc) && chunk.length >= acc.length) {
      delta = chunk.slice(acc.length);
      acc = chunk;
    } else {
      delta = chunk;
      acc += chunk;
    }
    if (delta && typeof onToken === 'function') onToken(delta, acc);
  };

  if (typeof session.promptStreaming === 'function') {
    const stream = await session.promptStreaming(prompt, signal ? { signal } : undefined);
    await localAiIterateStream(stream, handleChunk, signal);
    return acc;
  }
  if (typeof session.prompt === 'function') {
    const full = await session.prompt(prompt, signal ? { signal } : undefined);
    handleChunk(full);
    return acc;
  }
  throw new Error('端侧模型会话不支持 promptStreaming');
}
