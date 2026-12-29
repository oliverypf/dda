// Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1..16).
// Produces scannable QR matrices, terminal Unicode half-blocks, and compact inline SVGs.

const VERSION_SPECS = Object.freeze([
  null,
  { size: 21, data: 19, ec: 7, g1: 1, g1Data: 19, g2: 0, g2Data: 0, align: [] },
  { size: 25, data: 34, ec: 10, g1: 1, g1Data: 34, g2: 0, g2Data: 0, align: [6, 18] },
  { size: 29, data: 55, ec: 15, g1: 1, g1Data: 55, g2: 0, g2Data: 0, align: [6, 22] },
  { size: 33, data: 80, ec: 20, g1: 1, g1Data: 80, g2: 0, g2Data: 0, align: [6, 26] },
  { size: 37, data: 108, ec: 26, g1: 1, g1Data: 108, g2: 0, g2Data: 0, align: [6, 30] },
  { size: 41, data: 136, ec: 18, g1: 2, g1Data: 68, g2: 0, g2Data: 0, align: [6, 34] },
  { size: 45, data: 156, ec: 20, g1: 2, g1Data: 78, g2: 0, g2Data: 0, align: [6, 22, 38] },
  { size: 49, data: 194, ec: 24, g1: 2, g1Data: 97, g2: 0, g2Data: 0, align: [6, 24, 42] },
  { size: 53, data: 232, ec: 30, g1: 2, g1Data: 116, g2: 0, g2Data: 0, align: [6, 26, 46] },
  { size: 57, data: 274, ec: 18, g1: 2, g1Data: 68, g2: 2, g2Data: 69, align: [6, 28, 50] },
  { size: 61, data: 324, ec: 20, g1: 4, g1Data: 81, g2: 0, g2Data: 0, align: [6, 30, 54] },
  { size: 65, data: 370, ec: 24, g1: 2, g1Data: 92, g2: 2, g2Data: 93, align: [6, 32, 58] },
  { size: 69, data: 428, ec: 26, g1: 4, g1Data: 107, g2: 0, g2Data: 0, align: [6, 34, 62] },
  { size: 73, data: 461, ec: 30, g1: 3, g1Data: 115, g2: 1, g2Data: 116, align: [6, 26, 46, 66] },
  { size: 77, data: 523, ec: 22, g1: 5, g1Data: 87, g2: 1, g2Data: 88, align: [6, 26, 48, 70] },
  { size: 81, data: 589, ec: 24, g1: 5, g1Data: 98, g2: 1, g2Data: 99, align: [6, 26, 50, 74] }
]);

// GF(256) log/exp tables with primitive polynomial 0x11D.
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

function rsGeneratorPoly(degree) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function chooseVersion(byteLength) {
  for (let v = 1; v < VERSION_SPECS.length; v += 1) {
    const countBits = v <= 9 ? 8 : 16;
    const totalBits = 4 + countBits + byteLength * 8;
    const maxBits = VERSION_SPECS[v].data * 8;
    if (totalBits <= maxBits) return v;
  }
  throw new Error('WECHAT_QR_DATA_TOO_LONG');
}

function buildCodewords(bytes, version) {
  const spec = VERSION_SPECS[version];
  const bits = [];
  const pushBits = (value, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1);
    }
  };
  // Byte mode indicator: 0100.
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }
  const maxBits = spec.data * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.data);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | bits[i + b];
    }
    data[byteIdx] = val;
    byteIdx += 1;
  }
  let padToggle = 0;
  while (byteIdx < spec.data) {
    data[byteIdx] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
    byteIdx += 1;
  }

  // Split into RS blocks.
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < spec.g1; i += 1) {
    const block = data.subarray(offset, offset + spec.g1Data);
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ec));
    offset += spec.g1Data;
  }
  for (let i = 0; i < spec.g2; i += 1) {
    const block = data.subarray(offset, offset + spec.g2Data);
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ec));
    offset += spec.g2Data;
  }

  // Interleave data and EC codewords.
  const result = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let col = 0; col < maxDataLen; col += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      if (col < dataBlocks[b].length) result.push(dataBlocks[b][col]);
    }
  }
  for (let col = 0; col < spec.ec; col += 1) {
    for (let b = 0; b < ecBlocks.length; b += 1) {
      result.push(ecBlocks[b][col]);
    }
  }
  return Uint8Array.from(result);
}

function bchFormatBits(mask) {
  // ECC Level L = 01
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function createEmptyGrid(size) {
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));
  return { modules, reserved };
}

function placeFinder(grid, top, left) {
  const size = grid.modules.length;
  for (let dy = -1; dy <= 7; dy += 1) {
    for (let dx = -1; dx <= 7; dx += 1) {
      const r = top + dy;
      const c = left + dx;
      if (r < 0 || r >= size || c < 0 || c >= size) continue;
      const isBorder = dy === -1 || dy === 7 || dx === -1 || dx === 7;
      const isOuter = dy === 0 || dy === 6 || dx === 0 || dx === 6;
      const isCenter = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
      grid.modules[r][c] = !isBorder && (isOuter || isCenter);
      grid.reserved[r][c] = true;
    }
  }
}

function placeAlignment(grid, centerR, centerC) {
  for (let dy = -2; dy <= 2; dy += 1) {
    for (let dx = -2; dx <= 2; dx += 1) {
      const r = centerR + dy;
      const c = centerC + dx;
      const dist = Math.max(Math.abs(dy), Math.abs(dx));
      grid.modules[r][c] = dist === 0 || dist === 2;
      grid.reserved[r][c] = true;
    }
  }
}

function reserveFormatAndVersion(grid, version) {
  const size = grid.modules.length;
  // Format info areas around finders.
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      grid.reserved[8][i] = true;
      grid.reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    grid.reserved[8][size - 1 - i] = true;
  }
  for (let i = 0; i < 7; i += 1) {
    grid.reserved[size - 1 - i][8] = true;
  }
  // Dark module.
  grid.modules[size - 8][8] = true;
  grid.reserved[size - 8][8] = true;

  if (version >= 7) {
    const verBits = bchVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((verBits >>> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      grid.modules[r][c] = bit;
      grid.reserved[r][c] = true;
      grid.modules[c][r] = bit;
      grid.reserved[c][r] = true;
    }
  }
}

function applyFormatBits(modules, mask) {
  const size = modules.length;
  const bits = bchFormatBits(mask);
  for (let i = 0; i < 15; i += 1) {
    const bit = ((bits >>> i) & 1) === 1;
    // Vertical copy (left top-down then bottom-up? ISO: bit 0 is near bottom-left or top-left)
    if (i < 6) modules[i][8] = bit;
    else if (i < 8) modules[i + 1][8] = bit;
    else modules[size - 15 + i][8] = bit;

    // Horizontal copy
    if (i < 8) modules[8][size - 1 - i] = bit;
    else if (i < 9) modules[8][7] = bit;
    else modules[8][14 - i] = bit;
  }
}

const maskCondition = (mask, r, c) => {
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
};

function placeDataBits(grid, codewords) {
  const size = grid.modules.length;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset += 1) {
        const c = right - colOffset;
        if (grid.reserved[r][c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex += 1;
        }
        grid.modules[r][c] = dark;
      }
    }
    upward = !upward;
  }
}

function penaltyScore(modules) {
  const size = modules.length;
  let score = 0;
  // Rule 1: horizontal & vertical runs >= 5.
  for (let r = 0; r < size; r += 1) {
    let run = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === modules[r][c - 1]) run += 1;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let run = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === modules[r - 1][c]) run += 1;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks of same color.
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (modules[r][c + 1] === v && modules[r + 1][c] === v && modules[r + 1][c + 1] === v) {
        score += 3;
      }
    }
  }
  // Rule 3: finder-like pattern.
  const isPatternAt = (arr) => {
    let hits = 0;
    for (let i = 0; i <= arr.length - 11; i += 1) {
      if (
        (arr[i] && !arr[i + 1] && arr[i + 2] && arr[i + 3] && arr[i + 4] && !arr[i + 5] && arr[i + 6]
          && !arr[i + 7] && !arr[i + 8] && !arr[i + 9] && !arr[i + 10])
        || (!arr[i] && !arr[i + 1] && !arr[i + 2] && !arr[i + 3] && arr[i + 4] && !arr[i + 5]
          && arr[i + 6] && arr[i + 7] && arr[i + 8] && !arr[i + 9] && arr[i + 10])
      ) {
        hits += 1;
      }
    }
    return hits;
  };
  for (let r = 0; r < size; r += 1) {
    score += isPatternAt(modules[r]) * 40;
  }
  const colArr = new Array(size);
  for (let c = 0; c < size; c += 1) {
    for (let r = 0; r < size; r += 1) colArr[r] = modules[r][c];
    score += isPatternAt(colArr) * 40;
  }
  // Rule 4: dark module ratio.
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) darkCount += 1;
    }
  }
  const pct = (darkCount * 100) / (size * size);
  const steps = Math.floor(Math.abs(pct - 50) / 5);
  score += steps * 10;
  return score;
}

export function encodeQrMatrix(text) {
  const value = String(text ?? '');
  const bytes = Buffer.from(value, 'utf8');
  const version = chooseVersion(bytes.length);
  const spec = VERSION_SPECS[version];
  const size = spec.size;
  const codewords = buildCodewords(bytes, version);

  const grid = createEmptyGrid(size);
  placeFinder(grid, 0, 0);
  placeFinder(grid, 0, size - 7);
  placeFinder(grid, size - 7, 0);

  // Timing patterns.
  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    grid.modules[6][i] = dark;
    grid.reserved[6][i] = true;
    grid.modules[i][6] = dark;
    grid.reserved[i][6] = true;
  }

  // Alignment patterns (skip corners occupied by finders).
  const coords = spec.align;
  for (let i = 0; i < coords.length; i += 1) {
    for (let j = 0; j < coords.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === coords.length - 1) || (i === coords.length - 1 && j === 0)) {
        continue;
      }
      placeAlignment(grid, coords[i], coords[j]);
    }
  }

  reserveFormatAndVersion(grid, version);
  placeDataBits(grid, codewords);

  let bestMask = 0;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestModules = null;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = grid.modules.map((row) => row.slice());
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!grid.reserved[r][c] && maskCondition(mask, r, c)) {
          candidate[r][c] = !candidate[r][c];
        }
      }
    }
    applyFormatBits(candidate, mask);
    const s = penaltyScore(candidate);
    if (s < bestScore) {
      bestScore = s;
      bestMask = mask;
      bestModules = candidate;
    }
  }

  return bestModules;
}

export function renderQrTerminal(text, { margin = 2 } = {}) {
  const matrix = encodeQrMatrix(text);
  const size = matrix.length;
  const pad = Math.max(1, Math.min(4, Math.floor(margin)));
  const total = size + pad * 2;
  const isDark = (r, c) => {
    const mr = r - pad;
    const mc = c - pad;
    if (mr < 0 || mr >= size || mc < 0 || mc >= size) return false;
    return matrix[mr][mc] === true;
  };
  const lines = [];
  for (let r = 0; r < total; r += 2) {
    let line = '';
    for (let c = 0; c < total; c += 1) {
      const top = isDark(r, c);
      const bottom = r + 1 < total ? isDark(r + 1, c) : false;
      // Dark on white terminal vs light: invert so phone camera sees dark modules on white quiet zone.
      if (!top && !bottom) line += '█';
      else if (!top && bottom) line += '▀';
      else if (top && !bottom) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}

export function renderQrSvg(text, { size = 216, margin = 2 } = {}) {
  const matrix = encodeQrMatrix(text);
  const n = matrix.length;
  const pad = Math.max(1, Math.min(6, Math.floor(margin)));
  const total = n + pad * 2;
  const px = Math.max(96, Math.min(512, Math.floor(size)));
  let path = '';
  for (let r = 0; r < n; r += 1) {
    let c = 0;
    while (c < n) {
      if (!matrix[r][c]) {
        c += 1;
        continue;
      }
      let end = c + 1;
      while (end < n && matrix[r][end]) end += 1;
      path += `M${c + pad} ${r + pad}h${end - c}v1h-${end - c}z`;
      c = end;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" shape-rendering="crispEdges" role="img" aria-label="微信扫码绑定二维码"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${path}" fill="#111111"/></svg>`;
}
