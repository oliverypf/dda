// Zero-dependency ISO/IEC 18004 QR Code SVG encoder (Byte mode, ECC Level L, Versions 1..16).
// Keeps QR rendering purely local inline SVG to comply with strict Tauri CSP rules.

interface QrVersionSpec {
  size: number;
  data: number;
  ec: number;
  g1: number;
  g1Data: number;
  g2: number;
  g2Data: number;
  align: number[];
}

const VERSION_SPECS: Array<QrVersionSpec | null> = [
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
];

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

const gfMul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

const rsGeneratorPoly = (degree: number): Uint8Array => {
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
};

const rsRemainder = (data: Uint8Array, ecCount: number): Uint8Array => {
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
};

const chooseVersion = (byteLength: number): number => {
  for (let v = 1; v < VERSION_SPECS.length; v += 1) {
    const spec = VERSION_SPECS[v]!;
    const countBits = v <= 9 ? 8 : 16;
    if (4 + countBits + byteLength * 8 <= spec.data * 8) return v;
  }
  throw new Error('WECHAT_QR_DATA_TOO_LONG');
};

const buildCodewords = (bytes: Uint8Array, version: number): Uint8Array => {
  const spec = VERSION_SPECS[version]!;
  const bits: number[] = [];
  const pushBits = (value: number, len: number): void => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((value >>> i) & 1);
    }
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i += 1) pushBits(bytes[i], 8);
  const maxBits = spec.data * 8;
  pushBits(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(spec.data);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) val = (val << 1) | bits[i + b];
    data[byteIdx++] = val;
  }
  let toggle = 0;
  while (byteIdx < spec.data) {
    data[byteIdx++] = toggle === 0 ? 0xec : 0x11;
    toggle ^= 1;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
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

  const result: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let col = 0; col < maxDataLen; col += 1) {
    for (const block of dataBlocks) {
      if (col < block.length) result.push(block[col]);
    }
  }
  for (let col = 0; col < spec.ec; col += 1) {
    for (const ec of ecBlocks) result.push(ec[col]);
  }
  return Uint8Array.from(result);
};

const bchFormatBits = (mask: number): number => {
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
};

const bchVersionBits = (version: number): number => {
  let rem = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
};

const maskCondition = (mask: number, r: number, c: number): boolean => {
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

const penaltyScore = (modules: boolean[][]): number => {
  const size = modules.length;
  let score = 0;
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
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (modules[r][c + 1] === v && modules[r + 1][c] === v && modules[r + 1][c + 1] === v) score += 3;
    }
  }
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) darkCount += 1;
    }
  }
  score += Math.floor(Math.abs((darkCount * 100) / (size * size) - 50) / 5) * 10;
  return score;
};

export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const version = chooseVersion(bytes.length);
  const spec = VERSION_SPECS[version]!;
  const size = spec.size;
  const codewords = buildCodewords(bytes, version);

  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  const placeFinder = (top: number, left: number): void => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const r = top + dy;
        const c = left + dx;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const isBorder = dy === -1 || dy === 7 || dx === -1 || dx === 7;
        const isOuter = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const isCenter = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        modules[r][c] = !isBorder && (isOuter || isCenter);
        reserved[r][c] = true;
      }
    }
  };
  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    const dark = i % 2 === 0;
    modules[6][i] = dark;
    reserved[6][i] = true;
    modules[i][6] = dark;
    reserved[i][6] = true;
  }

  for (let i = 0; i < spec.align.length; i += 1) {
    for (let j = 0; j < spec.align.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === spec.align.length - 1) || (i === spec.align.length - 1 && j === 0)) continue;
      const cr = spec.align[i];
      const cc = spec.align[j];
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dist = Math.max(Math.abs(dy), Math.abs(dx));
          modules[cr + dy][cc + dx] = dist === 0 || dist === 2;
          reserved[cr + dy][cc + dx] = true;
        }
      }
    }
  }

  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i += 1) reserved[8][size - 1 - i] = true;
  for (let i = 0; i < 7; i += 1) reserved[size - 1 - i][8] = true;
  modules[size - 8][8] = true;
  reserved[size - 8][8] = true;

  if (version >= 7) {
    const verBits = bchVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = ((verBits >>> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      modules[r][c] = bit;
      reserved[r][c] = true;
      modules[c][r] = bit;
      reserved[c][r] = true;
    }
  }

  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let colOffset = 0; colOffset < 2; colOffset += 1) {
        const c = right - colOffset;
        if (reserved[r][c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
          bitIndex += 1;
        }
        modules[r][c] = dark;
      }
    }
    upward = !upward;
  }

  let bestScore = Number.POSITIVE_INFINITY;
  let best = modules;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = modules.map((row) => row.slice());
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!reserved[r][c] && maskCondition(mask, r, c)) candidate[r][c] = !candidate[r][c];
      }
    }
    const fmt = bchFormatBits(mask);
    for (let i = 0; i < 15; i += 1) {
      const bit = ((fmt >>> i) & 1) === 1;
      if (i < 6) candidate[i][8] = bit;
      else if (i < 8) candidate[i + 1][8] = bit;
      else candidate[size - 15 + i][8] = bit;
      if (i < 8) candidate[8][size - 1 - i] = bit;
      else if (i < 9) candidate[8][7] = bit;
      else candidate[8][14 - i] = bit;
    }
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

export function renderQrSvg(text: string, options: { size?: number; margin?: number } = {}): string {
  const matrix = encodeQrMatrix(text);
  const n = matrix.length;
  const pad = Math.max(1, Math.min(6, Math.floor(options.margin ?? 2)));
  const total = n + pad * 2;
  const px = Math.max(96, Math.min(512, Math.floor(options.size ?? 216)));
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
