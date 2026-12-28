/* ============================================================
   qrScan.js — 渐进式纯本地二维码识图导入（零第三方依赖）
   · 仅使用浏览器原生 BarcodeDetector API（不支持的环境自动优雅隐藏）
   · 从图片截图或链接文本安全提取 HA4- / HA3- / HA4J- 短码
   ============================================================ */

const ATLAS_CODE_RE = /(HA4J|HA4|HA3)-[A-Za-z0-9\-_]+/i;

/**
 * 从任意文本或分享链接中提取合法的人性图谱短码。
 * 兼容裸码、URL query（?with=...）、微信参数（?from=singlemessage）与 URL 编码。
 */
export function extractAtlasCode(rawText) {
  let text = String(rawText || '').trim();
  if (!text) return '';
  try {
    if (text.includes('%')) text = decodeURIComponent(text);
  } catch { /* 保留原文 */ }

  // 优先读取 ?with= 参数
  const withMatch = /[?&]with=([^&#\s]+)/i.exec(text);
  if (withMatch) {
    const m = ATLAS_CODE_RE.exec(withMatch[1].replace(/\s+/g, ''));
    if (m) return m[0];
  }

  // 直接匹配短码（避免吞进 trailing query 参数）
  const beforeQuery = text.split(/[?#&]/).find((seg) => ATLAS_CODE_RE.test(seg)) || text;
  const hit = ATLAS_CODE_RE.exec(beforeQuery.replace(/\s+/g, ''));
  if (hit) return hit[0];

  const fallback = ATLAS_CODE_RE.exec(text.replace(/\s+/g, ''));
  return fallback ? fallback[0] : '';
}

/**
 * 异步探测当前浏览器是否原生支持二维码图片识别。
 */
export async function canScanQrImage() {
  try {
    if (typeof window === 'undefined' || !('BarcodeDetector' in window)) return false;
    if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
      const fmts = await window.BarcodeDetector.getSupportedFormats();
      return Array.isArray(fmts) && fmts.includes('qr_code');
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 从用户选择的图片文件本地识别二维码并提取图谱短码。
 */
export async function decodeQrFromImageFile(file) {
  if (!file) return { ok: false, error: '未选择图片文件' };
  const supported = await canScanQrImage();
  if (!supported) {
    return { ok: false, error: '当前浏览器不支持本地二维码识图，请用系统相机扫码后复制短码' };
  }
  if (typeof createImageBitmap !== 'function') {
    return { ok: false, error: '当前环境不支持图片解码，请改用粘贴短码' };
  }

  let bmp = null;
  try {
    bmp = await createImageBitmap(file);
    const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    const hits = await detector.detect(bmp);
    if (!Array.isArray(hits) || !hits.length) {
      return { ok: false, error: '未识别到清晰二维码，请改用粘贴短码' };
    }
    for (const h of hits) {
      const raw = String(h?.rawValue || '').trim();
      const code = extractAtlasCode(raw);
      if (code) return { ok: true, code, raw };
    }
    return { ok: false, error: '识别到了二维码，但内容不是有效的 HA4-/HA3-/HA4J- 存档码' };
  } catch (err) {
    return { ok: false, error: `识图失败：${err?.message || '请改用粘贴短码'}` };
  } finally {
    try { bmp?.close?.(); } catch { /* ignore */ }
  }
}
