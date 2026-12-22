/* ============================================================
   qrSvg.js — 纯前端零依赖 ISO/IEC 18004 二维码生成器（SVG）
   · 支持 Byte 模式（UTF-8）Version 1–14，纠错等级 L（最高 458 字节）
   · 覆盖 HA4J- 印象码、HA4- 存档码及完整 #/compare?with=... 邀约链接
   · 完整 GF(256) Reed-Solomon 纠错、BCH 格式/版本位与 8 掩码罚分优选
   ============================================================ */

import { svg } from '../core/utils.js';

/* [version, dataCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data, alignCenters] */
const QR_SPECS_L = [
  null,
  [1, 19, 7, 1, 19, 0, 0, []],
  [2, 34, 10, 1, 34, 0, 0, [6, 18]],
  [3, 55, 15, 1, 55, 0, 0, [6, 22]],
  [4, 80, 20, 1, 80, 0, 0, [6, 26]],
  [5, 108, 26, 1, 108, 0, 0, [6, 30]],
  [6, 136, 18, 2, 68, 0, 0, [6, 34]],
  [7, 156, 20, 2, 78, 0, 0, [6, 22, 38]],
  [8, 194, 24, 2, 97, 0, 0, [6, 24, 42]],
  [9, 232, 30, 2, 116, 0, 0, [6, 26, 46]],
  [10, 274, 18, 2, 68, 2, 69, [6, 28, 50]],
  [11, 324, 20, 4, 81, 0, 0, [6, 30, 54]],
  [12, 370, 24, 2, 92, 2, 93, [6, 32, 58]],
  [13, 428, 26, 4, 107, 0, 0, [6, 34, 62]],
  [14, 461, 30, 3, 115, 1, 116, [6, 26, 46, 66]],
];

/* GF(256) 对数 / 反对数表（本原多项式 x^8 + x^4 + x^3 + x^2 + 1 = 0x11D） */
const QR_GF_EXP = new Uint8Array(512);
const QR_GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    QR_GF_EXP[i] = x;
    QR_GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
})();

function qrGfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]];
}

function qrRsGenerator(ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = QR_GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= qrGfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function qrRsCompute(data, ecLen) {
  const gen = qrRsGenerator(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecLen - 1; j += 1) rem[j] = rem[j + 1];
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j += 1) rem[j] ^= qrGfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function qrFormatBits(mask) {
  // ECC Level L = 01 (2 bits) + mask (3 bits)
  const data = (0b01 << 3) | (mask & 7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function qrVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function qrPickSpec(byteLen) {
  for (let v = 1; v < QR_SPECS_L.length; v += 1) {
    const spec = QR_SPECS_L[v];
    const ccBits = v <= 9 ? 8 : 16;
    const capBits = spec[1] * 8;
    if (4 + ccBits + byteLen * 8 <= capBits) return spec;
  }
  return null;
}

function qrEncodeCodewords(utf8Bytes, spec) {
  const [version, dataCap, ecLen, g1B, g1D, g2B, g2D] = spec;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(utf8Bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < utf8Bytes.length; i += 1) pushBits(utf8Bytes[i], 8);

  const capBits = dataCap * 8;
  const termLen = Math.min(4, capBits - bits.length);
  for (let i = 0; i < termLen; i += 1) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) b = (b << 1) | bits[i + j];
    data.push(b);
  }
  const padBytes = [0xec, 0x11];
  let pi = 0;
  while (data.length < dataCap) {
    data.push(padBytes[pi % 2]);
    pi += 1;
  }

  // 分块并生成 RS 纠错码字
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < g1B; i += 1) {
    const blk = data.slice(offset, offset + g1D);
    offset += g1D;
    dataBlocks.push(blk);
    ecBlocks.push(qrRsCompute(blk, ecLen));
  }
  for (let i = 0; i < g2B; i += 1) {
    const blk = data.slice(offset, offset + g2D);
    offset += g2D;
    dataBlocks.push(blk);
    ecBlocks.push(qrRsCompute(blk, ecLen));
  }

  // 交织输出
  const out = [];
  const maxD = Math.max(g1D, g2D);
  for (let i = 0; i < maxD; i += 1) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < ecLen; i += 1) {
    for (const ec of ecBlocks) out.push(ec[i]);
  }
  return out;
}

function qrBuildFunctionGrid(spec) {
  const version = spec[0];
  const align = spec[7];
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // 三个定位符 + 分隔空白
  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        const dark = dist !== 2 && dist !== 4;
        setFunc(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // 对齐图案
  for (let i = 0; i < align.length; i += 1) {
    for (let j = 0; j < align.length; j += 1) {
      const cr = align[i];
      const cc = align[j];
      const isCorner = (i === 0 && j === 0)
        || (i === 0 && j === align.length - 1)
        || (i === align.length - 1 && j === 0);
      if (isCorner) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          setFunc(cr + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // 时序图案
  for (let i = 8; i < size - 8; i += 1) {
    if (!isFunc[6][i]) setFunc(6, i, i % 2 === 0);
    if (!isFunc[i][6]) setFunc(i, 6, i % 2 === 0);
  }

  // 预留格式信息区域 + 固定暗模块
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunc(8, size - 1 - i, false);
    if (i < 7) setFunc(size - 1 - i, 8, false);
  }
  setFunc(size - 8, 8, true);

  // 版本信息（Version >= 7）
  if (version >= 7) {
    const vBits = qrVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = Boolean((vBits >> i) & 1);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(b, a, bit);
      setFunc(a, b, bit);
    }
  }

  return { size, modules, isFunc };
}

function qrApplyFormat(modules, size, mask) {
  const bits = qrFormatBits(mask);
  const bitAt = (i) => ((bits >> i) & 1);

  for (let i = 0; i <= 5; i += 1) modules[8][i] = bitAt(14 - i);
  modules[8][7] = bitAt(8);
  modules[8][8] = bitAt(7);
  modules[7][8] = bitAt(6);
  for (let i = 9; i < 15; i += 1) modules[14 - i][8] = bitAt(14 - i);

  for (let i = 0; i < 8; i += 1) modules[8][size - 1 - i] = bitAt(i);
  for (let i = 0; i < 7; i += 1) modules[size - 1 - i][8] = bitAt(14 - i);
  modules[size - 8][8] = 1;
}

function qrMaskCond(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function qrPenalty(modules, size) {
  let score = 0;
  // Rule 1: 同色连续 ≥5
  for (let r = 0; r < size; r += 1) {
    let run = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === modules[r][c - 1]) {
        run += 1;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let c = 0; c < size; c += 1) {
    let run = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === modules[r - 1][c]) {
        run += 1;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else {
        run = 1;
      }
    }
  }
  // Rule 2: 2×2 同色块
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }
  // Rule 4: 暗模块占比偏离 50%
  let dark = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) dark += modules[r][c];
  }
  const pct = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

/**
 * 生成标准 QR 矩阵（返回 { version, size, mask, modules }，超长返回 null）。
 */
export function qrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const spec = qrPickSpec(bytes.length);
  if (!spec) return null;

  const codewords = qrEncodeCodewords(bytes, spec);
  const { size, modules: base, isFunc } = qrBuildFunctionGrid(spec);

  // 蛇形放置码字位流
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = (((right + 1) & 2) === 0);
    for (let vert = 0; vert < size; vert += 1) {
      const r = upward ? (size - 1 - vert) : vert;
      for (let j = 0; j < 2; j += 1) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1;
          bitIdx += 1;
        }
        base[r][c] = bit;
      }
    }
  }

  // 8 掩码择优
  let bestMask = 0;
  let bestScore = Infinity;
  let bestGrid = null;
  for (let m = 0; m < 8; m += 1) {
    const grid = base.map((row) => new Uint8Array(row));
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunc[r][c] && qrMaskCond(m, r, c)) grid[r][c] ^= 1;
      }
    }
    qrApplyFormat(grid, size, m);
    const sc = qrPenalty(grid, size);
    if (sc < bestScore) {
      bestScore = sc;
      bestMask = m;
      bestGrid = grid;
    }
  }

  return { version: spec[0], size, mask: bestMask, modules: bestGrid };
}

/**
 * 渲染高对比度可扫码的原生 SVG 二维码（保留 4 模块静音区 quiet zone）。
 */
export function qrSvg(text, {
  sizePx = 220,
  fg = '#171918',
  bg = '#FFFFFF',
  ariaLabel = '二维码',
} = {}) {
  const qr = qrMatrix(text);
  if (!qr) return null;

  const quiet = 4;
  const total = qr.size + quiet * 2;
  const parts = [];
  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (qr.modules[r][c]) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }

  const node = svg('svg', {
    viewBox: `0 0 ${total} ${total}`,
    width: sizePx,
    height: sizePx,
    role: 'img',
    'aria-label': ariaLabel,
    class: 'qr-svg',
    'shape-rendering': 'crispEdges',
  });
  node.appendChild(svg('rect', { x: 0, y: 0, width: total, height: total, fill: bg }));
  node.appendChild(svg('path', { d: parts.join(''), fill: fg }));
  return node;
}
