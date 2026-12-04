// Reference style extraction for presentation.inspect_style and presentation.build.
// Reads .pptx/.potx packages purely in memory via yauzl + saxes (no disk unpack,
// no external relationships, DTD/XXE rejected, strict byte/entry caps), or parses
// style tokens from .html/.css/.json/.md/.txt/.js/.mjs reference files.

import { open, readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { crc32 } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { fromBufferPromise } from 'yauzl';
import { MAX_PPTX_BYTES, openZipFromFileHandle } from './decision/pptx-metadata.mjs';

const MAX_TEXT_STYLE_BYTES = 512 * 1024;
const MAX_ZIP_ENTRIES = 8192;
const MAX_PART_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_XML_BYTES = 24 * 1024 * 1024;
const MAX_INSPECTED_SLIDES = 20;
const MAX_SAMPLE_SLIDES = 8;

const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_PKG = 'http://schemas.openxmlformats.org/package/2006';

const PPTX_EXTS = new Set(['.pptx', '.potx']);
const TEXT_STYLE_EXTS = new Set(['.html', '.htm', '.css', '.json', '.md', '.txt', '.js', '.mjs', '.ts']);

const HEX6_RE = /^#?([0-9a-f]{6})$/iu;

export function normalizeHex(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  const match = HEX6_RE.exec(trimmed);
  if (match) return match[1].toUpperCase();
  const shortMatch = /^#?([0-9a-f]{3})$/iu.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].toUpperCase().split('');
    return `${r}${r}${g}${g}${b}${b}`;
  }
  return '';
}

export function hexToRgb(hex) {
  const clean = normalizeHex(hex);
  if (!clean) return null;
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16)
  };
}

export function rgbToHex(r, g, b) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  return [clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function relativeLuminance(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0.5;
  const channel = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

export function colorSaturation(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta < 1e-6) return 0;
  const l = (max + min) / 2;
  return delta / (1 - Math.abs(2 * l - 1));
}

export function colorDistance(a, b) {
  const ra = hexToRgb(a);
  const rb = hexToRgb(b);
  if (!ra || !rb) return 0;
  return Math.hypot(ra.r - rb.r, ra.g - rb.g, ra.b - rb.b);
}

export function mixHex(hexA, hexB, weightB = 0.5) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a) return normalizeHex(hexB) || '000000';
  if (!b) return normalizeHex(hexA) || '000000';
  const w = Math.max(0, Math.min(1, weightB));
  return rgbToHex(
    a.r * (1 - w) + b.r * w,
    a.g * (1 - w) + b.g * w,
    a.b * (1 - w) + b.b * w
  );
}

export function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

export function isDarkColor(hex) {
  return relativeLuminance(hex) < 0.34;
}

const applyColorTransforms = (baseHex, transforms = []) => {
  const rgb = hexToRgb(baseHex);
  if (!rgb || transforms.length === 0) return normalizeHex(baseHex);
  let { r, g, b } = rgb;
  for (const tf of transforms) {
    const val = Number(tf.val);
    if (!Number.isFinite(val)) continue;
    const ratio = val / 100000;
    if (tf.name === 'tint') {
      r = r * ratio + 255 * (1 - ratio);
      g = g * ratio + 255 * (1 - ratio);
      b = b * ratio + 255 * (1 - ratio);
    } else if (tf.name === 'shade') {
      r *= ratio;
      g *= ratio;
      b *= ratio;
    } else if (tf.name === 'lumMod' || tf.name === 'lumOff') {
      // Convert RGB -> HSL, adjust L, convert back to RGB
      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const max = Math.max(rn, gn, bn);
      const min = Math.min(rn, gn, bn);
      let h = 0;
      let s = 0;
      let l = (max + min) / 2;
      if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
        else if (max === gn) h = ((bn - rn) / d + 2) / 6;
        else h = ((rn - gn) / d + 4) / 6;
      }
      l = tf.name === 'lumMod' ? Math.max(0, Math.min(1, l * ratio)) : Math.max(0, Math.min(1, l + ratio));
      const hue2rgb = (p, q, t) => {
        let tt = t;
        if (tt < 0) tt += 1;
        if (tt > 1) tt -= 1;
        if (tt < 1 / 6) return p + (q - p) * 6 * tt;
        if (tt < 1 / 2) return q;
        if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
        return p;
      };
      if (s === 0) {
        r = g = b = l * 255;
      } else {
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        r = hue2rgb(p, q, h + 1 / 3) * 255;
        g = hue2rgb(p, q, h) * 255;
        b = hue2rgb(p, q, h - 1 / 3) * 255;
      }
    }
  }
  return rgbToHex(r, g, b);
};

const SCHEME_ALIAS = {
  tx1: 'dk1',
  tx2: 'dk2',
  bg1: 'lt1',
  bg2: 'lt2',
  phClr: 'accent1'
};

const resolveSchemeColor = (schemeName, clrScheme, clrMap = {}) => {
  const key = clrMap[schemeName] || SCHEME_ALIAS[schemeName] || schemeName;
  return clrScheme[key] || clrScheme[schemeName] || '';
};

const bump = (map, key, weight = 1) => {
  if (!key) return;
  map.set(key, (map.get(key) ?? 0) + weight);
};

const topEntries = (map, limit = 8) => [...map.entries()]
  .sort((a, b) => b[1] - a[1])
  .slice(0, limit)
  .map(([value, weight]) => ({ value, weight }));

const isChromatic = (hex) => {
  const rgb = hexToRgb(hex);
  if (!rgb) return false;
  const chroma = (Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b)) / 255;
  const sat = colorSaturation(hex);
  const lum = relativeLuminance(hex);
  return chroma >= 0.18 && sat >= 0.28 && lum > 0.03 && lum < 0.88;
};

const pickReadableText = (candidates, bgHex, fallbackLight, fallbackDark, minContrast = 4.5) => {
  for (const hex of candidates) {
    if (hex && contrastRatio(hex, bgHex) >= minContrast) return hex;
  }
  return isDarkColor(bgHex) ? fallbackLight : fallbackDark;
};

const resolveOpcTarget = (basePart, target) => {
  if (!target) return '';
  if (target.startsWith('/')) return target.slice(1);
  const baseDir = basePart.includes('/') ? basePart.slice(0, basePart.lastIndexOf('/')) : '';
  const parts = (baseDir ? `${baseDir}/${target}` : target).split('/');
  const resolved = [];
  for (const segment of parts) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (resolved.length === 0) return '';
      resolved.pop();
    } else {
      resolved.push(segment);
    }
  }
  return resolved.join('/');
};

const relsPathFor = (partPath) => {
  const idx = partPath.lastIndexOf('/');
  if (idx < 0) return `_rels/${partPath}.rels`;
  return `${partPath.slice(0, idx + 1)}_rels/${partPath.slice(idx + 1)}.rels`;
};

const cleanFontFace = (raw) => {
  const value = String(raw ?? '').trim().replace(/^["']+|["']+$/gu, '');
  if (!value || value.startsWith('+')) return '';
  return value.slice(0, 80);
};

const isLikelyCjkFont = (name) => /yahei|hei|song|kai|fangsong|pingfang|noto\s*sans\s*(sc|tc|cjk)|source\s*han|harmonyos\s*sans\s*sc|simhei|simsun|dengxian|思源|微软雅黑|黑体|宋体|楷体|鸿蒙/iu.test(name);

const isGenericCssFont = (name) => /^(?:sans-serif|serif|monospace|system-ui|-apple-system|blinkmacsystemfont|ui-sans-serif|ui-serif|ui-monospace|inherit|initial)$/iu.test(name);

const buildRecommendedProfile = ({
  bodyBg,
  coverBg,
  surfaceCandidate,
  borderCandidate,
  accentCandidates,
  titleCandidates,
  bodyCandidates,
  fontCjk,
  fontLatin,
  cornerStyle,
  headerStyle,
  coverStyle,
  cardStyle,
  density,
  footerRule,
  sourceName
}) => {
  const bg = normalizeHex(bodyBg) || 'FFFFFF';
  const isDark = isDarkColor(bg);
  const resolvedCoverBg = normalizeHex(coverBg) || bg;
  const coverIsDark = isDarkColor(resolvedCoverBg);

  const uniqueAccents = [];
  for (const cand of accentCandidates) {
    const hex = normalizeHex(cand);
    if (!hex || !isChromatic(hex)) continue;
    if (colorDistance(hex, bg) < 55) continue;
    if (uniqueAccents.some((existing) => colorDistance(existing, hex) < 35)) continue;
    uniqueAccents.push(hex);
  }
  const accent = uniqueAccents[0] || (isDark ? '38BDF8' : 'C7000B');
  const accentSecondary = uniqueAccents[1] || (isDark ? mixHex(accent, 'A78BFA', 0.45) : mixHex(accent, '1F2937', 0.55));
  const accentSoft = isDark ? mixHex(bg, accent, 0.22) : mixHex('FFFFFF', accent, 0.10);

  let surface = normalizeHex(surfaceCandidate);
  if (!surface || colorDistance(surface, bg) < 8 || isDarkColor(surface) !== isDark) {
    surface = isDark ? mixHex(bg, 'FFFFFF', 0.08) : (bg === 'FFFFFF' ? 'F7F8FA' : 'FFFFFF');
  }
  const surfaceAlt = isDark ? mixHex(surface, 'FFFFFF', 0.06) : mixHex(surface, '0F172A', 0.04);

  let border = normalizeHex(borderCandidate);
  if (!border || colorDistance(border, bg) < 12 || colorDistance(border, bg) > 220) {
    border = isDark ? mixHex(bg, 'FFFFFF', 0.20) : mixHex(bg, '0F172A', 0.15);
  }

  const title = pickReadableText(titleCandidates, bg, 'F8FAFC', '111827', 6.0);
  const body = pickReadableText(bodyCandidates, bg, 'CBD5E1', '374151', 4.5);
  const muted = isDark ? mixHex(body, bg, 0.35) : mixHex(body, bg, 0.36);

  const coverHasDistinctTone = colorDistance(resolvedCoverBg, bg) > 45;
  const coverTitle = coverHasDistinctTone
    ? (coverIsDark ? 'FFFFFF' : '111827')
    : title;
  const coverBody = coverHasDistinctTone
    ? (coverIsDark ? 'E5E7EB' : '374151')
    : body;
  const coverMuted = coverHasDistinctTone
    ? (coverIsDark ? '9CA3AF' : '6B7280')
    : muted;
  const coverAccent = coverHasDistinctTone && contrastRatio(accent, resolvedCoverBg) < 3.0
    ? (coverIsDark ? mixHex(accent, 'FFFFFF', 0.35) : mixHex(accent, '000000', 0.25))
    : accent;

  const chartColors = [...uniqueAccents];
  const fallbackPalette = isDark
    ? [accent, accentSecondary, '34D399', 'FBBF24', 'A78BFA']
    : [accent, accentSecondary, '0F766E', 'D97706', '475569'];
  for (const fallback of fallbackPalette) {
    if (chartColors.length >= 5) break;
    if (!chartColors.some((existing) => colorDistance(existing, fallback) < 30)) {
      chartColors.push(fallback);
    }
  }

  const customTheme = {
    name: sourceName ? `参考风格 (${sourceName})` : '参考文件风格',
    bg,
    surface,
    surfaceAlt,
    border,
    title,
    body,
    muted,
    accent,
    accentSecondary,
    accentSoft,
    chartColors: chartColors.slice(0, 5),
    isDark,
    ...(coverHasDistinctTone ? {
      coverBg: resolvedCoverBg,
      coverSurface: coverIsDark ? mixHex(resolvedCoverBg, 'FFFFFF', 0.08) : mixHex(resolvedCoverBg, '000000', 0.04),
      coverBorder: coverIsDark ? mixHex(resolvedCoverBg, 'FFFFFF', 0.20) : mixHex(resolvedCoverBg, '000000', 0.14),
      coverTitle,
      coverBody,
      coverMuted,
      coverAccent
    } : {}),
    ...(fontCjk ? { fontCjk } : {}),
    ...(fontLatin ? { fontLatin } : {})
  };

  const style = {
    cornerStyle: cornerStyle || 'subtle',
    headerStyle: headerStyle || (isDark ? 'bar' : 'executive'),
    coverStyle: coverStyle || (coverHasDistinctTone ? 'executive' : 'split'),
    cardStyle: cardStyle || (cornerStyle === 'sharp' ? 'top-accent' : 'outlined'),
    density: density || 'balanced',
    footerRule: Boolean(footerRule),
    showPageNumber: true
  };

  return { customTheme, style };
};

// ---------- OOXML (.pptx / .potx) Style Extractor ----------

async function extractPptxStyleFromZip(zip, { sourceName = '' } = {}) {
  try {
    if (zip.entryCount > MAX_ZIP_ENTRIES) {
      throw new Error('STYLE_INSPECT_INVALID:too many archive entries');
    }
    const entries = new Map();
    for await (const entry of zip.eachEntry()) {
      if (entries.has(entry.fileName) || entries.size >= MAX_ZIP_ENTRIES) {
        throw new Error('STYLE_INSPECT_INVALID:duplicate or excessive archive entries');
      }
      entries.set(entry.fileName, entry);
    }

    let totalXmlBytes = 0;
    const readXmlPart = async (partPath, handlers, { optional = false } = {}) => {
      const entry = entries.get(partPath);
      if (!entry) return false;
      if (entry.uncompressedSize > MAX_PART_BYTES) return false;
      if (totalXmlBytes + entry.uncompressedSize > MAX_TOTAL_XML_BYTES) {
        if (optional) return false;
        throw new Error('STYLE_INSPECT_INVALID:xml budget exceeded');
      }
      totalXmlBytes += entry.uncompressedSize;
      const chunks = [];
      let size = 0;
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        size += chunk.length;
        if (size > entry.uncompressedSize) throw new Error('STYLE_INSPECT_INVALID:entry size mismatch');
        chunks.push(chunk);
      }
      const data = Buffer.concat(chunks, size);
      if (size !== entry.uncompressedSize || crc32(data) !== entry.crc32) {
        throw new Error('STYLE_INSPECT_INVALID:crc mismatch');
      }

      const parser = new SaxesParser({ xmlns: true });
      const stack = [];
      parser.on('doctype', () => {
        throw new Error('STYLE_INSPECT_INVALID:doctype forbidden');
      });
      parser.on('opentag', (tag) => {
        if (stack.length >= 128) throw new Error('STYLE_INSPECT_INVALID:xml depth exceeded');
        handlers.onOpen?.(tag, stack);
        stack.push(tag);
      });
      parser.on('closetag', () => {
        const closed = stack.pop();
        handlers.onClose?.(closed, stack);
      });
      if (handlers.onText) {
        parser.on('text', (text) => handlers.onText(text, stack));
        parser.on('cdata', (text) => handlers.onText(text, stack));
      }
      parser.write(new TextDecoder('utf-8', { fatal: true }).decode(data)).close();
      return true;
    };

    const readRels = async (ownerPart) => {
      const rels = new Map();
      await readXmlPart(relsPathFor(ownerPart), {
        onOpen: (tag, stack) => {
          if (stack.length !== 1 || tag.uri !== `${NS_PKG}/relationships` || tag.local !== 'Relationship') return;
          const id = tag.attributes.Id?.value;
          const type = tag.attributes.Type?.value || '';
          const target = tag.attributes.Target?.value || '';
          const mode = tag.attributes.TargetMode?.value;
          if (!id || (mode && mode !== 'Internal')) return;
          const resolved = resolveOpcTarget(ownerPart, target);
          if (resolved) rels.set(id, { type, target: resolved });
        }
      });
      return rels;
    };

    // 1. Parse presentation.xml -> slide size, slide list, slideMaster list
    const presRels = await readRels('ppt/presentation.xml');
    let slideCx = 12192000;
    let slideCy = 6858000;
    const slideParts = [];
    const masterParts = [];
    await readXmlPart('ppt/presentation.xml', {
      onOpen: (tag, stack) => {
        if (tag.uri !== NS_P) return;
        if (tag.local === 'sldSz') {
          const cx = Number(tag.attributes.cx?.value);
          const cy = Number(tag.attributes.cy?.value);
          if (cx > 0 && cy > 0) {
            slideCx = cx;
            slideCy = cy;
          }
        } else if (tag.local === 'sldId' && stack.at(-1)?.local === 'sldIdLst') {
          const rid = Object.values(tag.attributes).find((a) => a.uri === NS_R && a.local === 'id')?.value;
          const rel = rid ? presRels.get(rid) : null;
          if (rel?.target && entries.has(rel.target)) slideParts.push(rel.target);
        } else if (tag.local === 'sldMasterId' && stack.at(-1)?.local === 'sldMasterIdLst') {
          const rid = Object.values(tag.attributes).find((a) => a.uri === NS_R && a.local === 'id')?.value;
          const rel = rid ? presRels.get(rid) : null;
          if (rel?.target && entries.has(rel.target)) masterParts.push(rel.target);
        }
      }
    });

    // 2. Find theme part via slideMaster rels (or fallback to ppt/theme/theme1.xml)
    let themePart = entries.has('ppt/theme/theme1.xml') ? 'ppt/theme/theme1.xml' : '';
    const clrMap = {};
    if (masterParts.length > 0) {
      const mRels = await readRels(masterParts[0]);
      for (const rel of mRels.values()) {
        if (rel.type.endsWith('/theme') && entries.has(rel.target)) {
          themePart = rel.target;
          break;
        }
      }
    }

    // 3. Parse theme XML (clrScheme + fontScheme)
    const clrScheme = {};
    const themeFonts = { majorLatin: '', majorEa: '', minorLatin: '', minorEa: '' };
    if (themePart) {
      let currentColorSlot = '';
      let currentFontGroup = '';
      await readXmlPart(themePart, {
        onOpen: (tag, stack) => {
          if (tag.uri !== NS_A) return;
          const parent = stack.at(-1);
          if (parent?.uri === NS_A && parent.local === 'clrScheme') {
            currentColorSlot = tag.local;
          } else if (currentColorSlot && tag.local === 'srgbClr') {
            const hex = normalizeHex(tag.attributes.val?.value);
            if (hex) clrScheme[currentColorSlot] = hex;
          } else if (currentColorSlot && tag.local === 'sysClr') {
            const hex = normalizeHex(tag.attributes.lastClr?.value);
            if (hex && !clrScheme[currentColorSlot]) clrScheme[currentColorSlot] = hex;
          } else if (tag.local === 'majorFont' || tag.local === 'minorFont') {
            currentFontGroup = tag.local;
          } else if (currentFontGroup && tag.local === 'latin') {
            const face = cleanFontFace(tag.attributes.typeface?.value);
            if (face) themeFonts[currentFontGroup === 'majorFont' ? 'majorLatin' : 'minorLatin'] = face;
          } else if (currentFontGroup && tag.local === 'ea') {
            const face = cleanFontFace(tag.attributes.typeface?.value);
            if (face) themeFonts[currentFontGroup === 'majorFont' ? 'majorEa' : 'minorEa'] = face;
          } else if (currentFontGroup && tag.local === 'font' && /^(?:Hans|Hant|Jpan|Kore)$/u.test(tag.attributes.script?.value || '')) {
            const face = cleanFontFace(tag.attributes.typeface?.value);
            const slot = currentFontGroup === 'majorFont' ? 'majorEa' : 'minorEa';
            if (face && !themeFonts[slot]) themeFonts[slot] = face;
          }
        },
        onClose: (closed, stack) => {
          if (closed.uri === NS_A && stack.at(-1)?.local === 'clrScheme') currentColorSlot = '';
          if (closed.uri === NS_A && (closed.local === 'majorFont' || closed.local === 'minorFont')) currentFontGroup = '';
        }
      });
    }

    // 4. Parse slideMaster + slides for actual backgrounds, fills, text colors, geometry, fonts & structure
    const bgCounts = new Map();
    const fillCounts = new Map();
    const lineCounts = new Map();
    const titleColorCounts = new Map();
    const bodyColorCounts = new Map();
    const cjkFontCounts = new Map();
    const latinFontCounts = new Map();
    const titleSizePts = [];
    const bodySizePts = [];
    let rectCount = 0;
    let roundRectCount = 0;
    let topBarCount = 0;
    let topBandCount = 0;
    let headerRuleCount = 0;
    let footerRuleCount = 0;
    let masterBg = '';
    let coverBg = '';
    const slideSamples = [];

    const parseSlideLike = async (partPath, { isMaster = false, isCover = false, slideNumber = 0 } = {}) => {
      let slideBg = '';
      let activeColor = null;
      let colorTarget = '';
      let currentShape = null;
      let currentFontSizePt = 0;
      let inBg = false;
      let inTxBody = false;
      let inRunProps = false;
      let inLine = false;
      let inSpPr = false;
      let inTable = false;
      let shapeCount = 0;
      let tableCount = 0;
      let chartCount = 0;
      let imageCount = 0;
      let textChars = 0;
      const slideTexts = [];
      let currentShapeText = '';
      let currentShapeMaxFontPt = 0;

      const commitActiveColor = () => {
        if (!activeColor) return;
        let resolved = activeColor.rawHex;
        if (!resolved && activeColor.scheme) {
          resolved = resolveSchemeColor(activeColor.scheme, clrScheme, clrMap);
        }
        if (resolved) {
          resolved = applyColorTransforms(resolved, activeColor.transforms);
        }
        if (resolved) {
          if (colorTarget === 'bg' && !slideBg) {
            slideBg = resolved;
          } else if (colorTarget === 'fill') {
            if (currentShape) {
              currentShape.fill = resolved;
            }
            bump(fillCounts, resolved, isMaster ? 2 : 1);
          } else if (colorTarget === 'line') {
            bump(lineCounts, resolved, 1);
          } else if (colorTarget === 'text') {
            if (currentFontSizePt >= 18) bump(titleColorCounts, resolved, 2);
            else bump(bodyColorCounts, resolved, 1);
          }
        }
        activeColor = null;
        colorTarget = '';
      };

      const parsed = await readXmlPart(partPath, {
        onOpen: (tag, stack) => {
          const uri = tag.uri;
          const local = tag.local;

          if (isMaster && uri === NS_P && local === 'clrMap') {
            for (const attr of Object.values(tag.attributes)) {
              if (attr.local && attr.value) clrMap[attr.local] = attr.value;
            }
          }

          if (uri === NS_P && local === 'bg') inBg = true;
          if (uri === NS_P && local === 'sp') {
            shapeCount += 1;
            currentShape = { x: 0, y: 0, cx: 0, cy: 0, prst: '', fill: '', text: '', maxFontPt: 0 };
            currentShapeText = '';
            currentShapeMaxFontPt = 0;
          }
          if (uri === NS_P && local === 'pic') imageCount += 1;
          if (uri === NS_A && local === 'tbl') {
            inTable = true;
            tableCount += 1;
          }
          if (local === 'chart') chartCount += 1;
          if (uri === NS_P && local === 'spPr') inSpPr = true;
          if (uri === NS_P && local === 'txBody') inTxBody = true;
          if (uri === NS_A && local === 'ln') inLine = true;
          if (uri === NS_A && (local === 'rPr' || local === 'defRPr' || local === 'endParaRPr')) {
            inRunProps = true;
            const sz = Number(tag.attributes.sz?.value);
            if (Number.isFinite(sz) && sz > 0) {
              const pt = sz / 100;
              currentFontSizePt = pt;
              if (pt > currentShapeMaxFontPt) currentShapeMaxFontPt = pt;
              if (!isMaster && !isCover) {
                if (pt >= 18) titleSizePts.push(pt);
                else if (pt >= 8 && pt <= 16.5) bodySizePts.push(pt);
              }
            }
          }

          if (currentShape && inSpPr && uri === NS_A) {
            if (local === 'off') {
              currentShape.x = Number(tag.attributes.x?.value) || 0;
              currentShape.y = Number(tag.attributes.y?.value) || 0;
            } else if (local === 'ext') {
              currentShape.cx = Number(tag.attributes.cx?.value) || 0;
              currentShape.cy = Number(tag.attributes.cy?.value) || 0;
            } else if (local === 'prstGeom') {
              const prst = tag.attributes.prst?.value || '';
              currentShape.prst = prst;
              if (!isMaster) {
                if (prst === 'rect') rectCount += 1;
                else if (prst === 'roundRect') roundRectCount += 1;
              }
            }
          }

          if (inRunProps && uri === NS_A) {
            if (local === 'ea') {
              const face = cleanFontFace(tag.attributes.typeface?.value);
              if (face) bump(cjkFontCounts, face, 1);
            } else if (local === 'latin') {
              const face = cleanFontFace(tag.attributes.typeface?.value);
              if (face) {
                if (isLikelyCjkFont(face)) bump(cjkFontCounts, face, 1);
                else bump(latinFontCounts, face, 1);
              }
            }
          }

          // Color nodes inside solidFill / gradFill / ln
          if (uri === NS_A && (local === 'srgbClr' || local === 'schemeClr' || local === 'sysClr')) {
            const parentLocal = stack.at(-1)?.local || '';
            const grandLocal = stack.at(-2)?.local || '';
            let target = '';
            if (inBg && (parentLocal === 'solidFill' || grandLocal === 'gsLst' || parentLocal === 'gs')) {
              target = 'bg';
            } else if (inRunProps && parentLocal === 'solidFill') {
              target = 'text';
            } else if (inLine && parentLocal === 'solidFill') {
              target = 'line';
            } else if ((inSpPr || inTable) && (parentLocal === 'solidFill' || parentLocal === 'gs')) {
              target = 'fill';
            }
            if (target) {
              colorTarget = target;
              activeColor = {
                rawHex: local === 'srgbClr'
                  ? normalizeHex(tag.attributes.val?.value)
                  : (local === 'sysClr' ? normalizeHex(tag.attributes.lastClr?.value) : ''),
                scheme: local === 'schemeClr' ? (tag.attributes.val?.value || '') : '',
                transforms: []
              };
            }
          } else if (activeColor && uri === NS_A && (local === 'lumMod' || local === 'lumOff' || local === 'tint' || local === 'shade')) {
            activeColor.transforms.push({ name: local, val: tag.attributes.val?.value });
          }
        },
        onClose: (closed) => {
          const uri = closed.uri;
          const local = closed.local;
          if (uri === NS_A && (local === 'srgbClr' || local === 'schemeClr' || local === 'sysClr') && activeColor) {
            commitActiveColor();
          }
          if (uri === NS_P && local === 'bg') inBg = false;
          if (uri === NS_P && local === 'spPr') inSpPr = false;
          if (uri === NS_P && local === 'txBody') inTxBody = false;
          if (uri === NS_A && local === 'ln') inLine = false;
          if (uri === NS_A && local === 'tbl') inTable = false;
          if (uri === NS_A && (local === 'rPr' || local === 'defRPr' || local === 'endParaRPr')) {
            inRunProps = false;
            currentFontSizePt = 0;
          }
          if (uri === NS_P && local === 'sp' && currentShape) {
            const text = currentShapeText.trim().replace(/\s+/gu, ' ');
            currentShape.text = text;
            currentShape.maxFontPt = currentShapeMaxFontPt;
            if (text) {
              textChars += text.length;
              slideTexts.push({ text, y: currentShape.y, maxFontPt: currentShapeMaxFontPt });
            }
            // Detect structural chrome shapes (top bar, top header band, header/footer horizontal rules, full-bleed background rect)
            const wRatio = slideCx > 0 ? currentShape.cx / slideCx : 0;
            const hRatio = slideCy > 0 ? currentShape.cy / slideCy : 0;
            const yRatio = slideCy > 0 ? currentShape.y / slideCy : 0;
            if (currentShape.fill && wRatio >= 0.92 && hRatio >= 0.92 && !slideBg) {
              slideBg = currentShape.fill;
            }
            if (!isCover && currentShape.fill && wRatio >= 0.72) {
              if (yRatio <= 0.04 && hRatio > 0 && hRatio <= 0.03) topBarCount += 1;
              else if (yRatio <= 0.04 && hRatio > 0.06 && hRatio <= 0.22) topBandCount += 1;
              else if (yRatio >= 0.12 && yRatio <= 0.26 && hRatio > 0 && hRatio <= 0.012) headerRuleCount += 1;
              else if (yRatio >= 0.88 && yRatio <= 0.96 && hRatio > 0 && hRatio <= 0.012) footerRuleCount += 1;
            }
            currentShape = null;
          }
        },
        onText: (text, stack) => {
          if (!inTxBody) return;
          const top = stack.at(-1);
          if (top?.uri === NS_A && top.local === 't') {
            currentShapeText += text;
          }
        }
      }, { optional: !isMaster && !isCover });
      if (!parsed) return;

      const resolvedBg = slideBg || masterBg || clrScheme.lt1 || 'FFFFFF';
      if (isMaster) {
        if (slideBg) masterBg = slideBg;
      } else if (isCover) {
        coverBg = resolvedBg;
      } else {
        bump(bgCounts, resolvedBg, 1);
      }

      if (!isMaster && slideSamples.length < MAX_SAMPLE_SLIDES) {
        const sortedTitles = [...slideTexts].sort((a, b) => (b.maxFontPt - a.maxFontPt) || (a.y - b.y));
        const title = (sortedTitles[0]?.text || '').slice(0, 120);
        slideSamples.push({
          slide: slideNumber,
          title,
          bg: resolvedBg,
          textChars,
          shapeCount,
          hasTable: tableCount > 0,
          hasChart: chartCount > 0,
          hasImages: imageCount > 0
        });
      }
    };

    if (masterParts.length > 0) {
      await parseSlideLike(masterParts[0], { isMaster: true });
    }
    const slidesToInspect = slideParts.slice(0, MAX_INSPECTED_SLIDES);
    for (let i = 0; i < slidesToInspect.length; i += 1) {
      await parseSlideLike(slidesToInspect[i], { isCover: i === 0, slideNumber: i + 1 });
    }

    const dominantBodyBg = topEntries(bgCounts, 1)[0]?.value || masterBg || coverBg || clrScheme.lt1 || 'FFFFFF';
    const bodyIsDark = isDarkColor(dominantBodyBg);

    // Candidate accents: prefer saturated fills observed on slides, then theme accent1..6
    const observedAccents = [
      ...topEntries(fillCounts, 12).map((e) => e.value).filter((hex) => isChromatic(hex) && colorDistance(hex, dominantBodyBg) >= 55),
      ...topEntries(titleColorCounts, 6).map((e) => e.value).filter((hex) => isChromatic(hex) && colorDistance(hex, dominantBodyBg) >= 55),
      ...['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'].map((k) => clrScheme[k]).filter(Boolean)
    ];

    // Candidate surface: non-chromatic fill with same polarity as bodyBg but distinct from bodyBg
    const surfaceCandidate = topEntries(fillCounts, 12)
      .map((e) => e.value)
      .find((hex) => !isChromatic(hex) && isDarkColor(hex) === bodyIsDark && colorDistance(hex, dominantBodyBg) >= 8 && colorDistance(hex, dominantBodyBg) <= 90)
      || '';

    const borderCandidate = topEntries(lineCounts, 8)
      .map((e) => e.value)
      .find((hex) => colorDistance(hex, dominantBodyBg) >= 12 && colorDistance(hex, dominantBodyBg) <= 210)
      || '';

    const fontCjk = topEntries(cjkFontCounts, 1)[0]?.value
      || themeFonts.majorEa
      || themeFonts.minorEa
      || 'Microsoft YaHei';
    const fontLatin = topEntries(latinFontCounts, 1)[0]?.value
      || themeFonts.majorLatin
      || themeFonts.minorLatin
      || 'Segoe UI';

    const median = (arr, fallback) => {
      if (arr.length === 0) return fallback;
      const sorted = [...arr].sort((a, b) => a - b);
      return sorted[Math.floor(sorted.length / 2)];
    };
    const titleSizePt = Math.round(median(titleSizePts, 23) * 10) / 10;
    const bodySizePt = Math.round(median(bodySizePts, 13) * 10) / 10;

    const totalGeom = rectCount + roundRectCount;
    const sharpRatio = totalGeom > 0 ? rectCount / totalGeom : 0.5;
    const cornerStyle = totalGeom === 0
      ? 'subtle'
      : (sharpRatio >= 0.72 ? 'sharp' : (sharpRatio <= 0.35 ? 'rounded' : 'subtle'));

    const bodySlideCount = Math.max(1, slidesToInspect.length - 1);
    const headerStyle = topBandCount / bodySlideCount >= 0.45
      ? 'band'
      : ((headerRuleCount / bodySlideCount >= 0.35 || (!bodyIsDark && cornerStyle !== 'rounded'))
          ? 'executive'
          : (topBarCount > 0 ? 'bar' : 'minimal'));

    const avgChars = slideSamples.slice(1).length > 0
      ? slideSamples.slice(1).reduce((sum, s) => sum + s.textChars, 0) / slideSamples.slice(1).length
      : 0;
    const density = avgChars >= 360 || bodySizePt <= 11.5
      ? 'compact'
      : (avgChars > 0 && avgChars <= 140 ? 'airy' : 'balanced');

    const footerRule = footerRuleCount / bodySlideCount >= 0.3 || headerStyle === 'executive';
    const coverHasDistinctTone = coverBg && colorDistance(coverBg, dominantBodyBg) > 45;
    const coverStyle = coverHasDistinctTone || headerStyle === 'executive' ? 'executive' : 'split';
    const cardStyle = cornerStyle === 'sharp' ? 'top-accent' : (headerStyle === 'executive' ? 'left-accent' : 'outlined');

    const recommendedStyle = buildRecommendedProfile({
      bodyBg: dominantBodyBg,
      coverBg: coverBg || dominantBodyBg,
      surfaceCandidate,
      borderCandidate,
      accentCandidates: observedAccents,
      titleCandidates: [...topEntries(titleColorCounts, 4).map((e) => e.value), clrScheme.dk1, clrScheme.lt1],
      bodyCandidates: [...topEntries(bodyColorCounts, 4).map((e) => e.value), clrScheme.dk2, clrScheme.dk1, clrScheme.lt2],
      fontCjk,
      fontLatin,
      cornerStyle,
      headerStyle,
      coverStyle,
      cardStyle,
      density,
      footerRule,
      sourceName
    });

    const ratio = slideCy > 0 ? slideCx / slideCy : 16 / 9;
    const aspectRatio = Math.abs(ratio - 16 / 9) < 0.08 ? '16:9'
      : (Math.abs(ratio - 4 / 3) < 0.08 ? '4:3' : `${ratio.toFixed(2)}:1`);

    return {
      sourceFormat: 'pptx',
      slideCount: slideParts.length,
      inspectedSlides: slidesToInspect.length,
      aspectRatio,
      palette: {
        themeScheme: clrScheme,
        dominantBodyBg,
        coverBg: coverBg || dominantBodyBg,
        observedFills: topEntries(fillCounts, 8),
        observedTitleColors: topEntries(titleColorCounts, 4),
        observedBodyColors: topEntries(bodyColorCounts, 4)
      },
      typography: {
        fontCjk,
        fontLatin,
        themeFonts,
        medianTitleSizePt: titleSizePt,
        medianBodySizePt: bodySizePt
      },
      chrome: {
        cornerStyle,
        headerStyle,
        coverStyle,
        cardStyle,
        density,
        footerRule,
        rectCount,
        roundRectCount,
        coverDistinctFromBody: Boolean(coverHasDistinctTone)
      },
      slideSamples,
      recommendedStyle
    };
  } finally {
    zip.close();
  }
}

export async function extractPptxStyleFromBuffer(bytes, { sourceName = '' } = {}) {
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new Error('STYLE_INSPECT_INVALID:empty buffer');
  }
  if (bytes.length > MAX_PPTX_BYTES) {
    throw new Error(`STYLE_INSPECT_TOO_LARGE:file exceeds ${MAX_PPTX_BYTES} bytes`);
  }
  const zip = await fromBufferPromise(bytes, { strictFileNames: true });
  return extractPptxStyleFromZip(zip, { sourceName });
}

export async function extractPptxStyleFromFileHandle(fileHandle, size, { sourceName = '' } = {}) {
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new Error('STYLE_INSPECT_INVALID:empty file');
  }
  if (size > MAX_PPTX_BYTES) {
    throw new Error(`STYLE_INSPECT_TOO_LARGE:file exceeds ${MAX_PPTX_BYTES} bytes`);
  }
  const zip = await openZipFromFileHandle(fileHandle, size, { maxBytes: MAX_PPTX_BYTES });
  return extractPptxStyleFromZip(zip, { sourceName });
}

// ---------- Text / CSS / JSON / Script Reference Style Extractor ----------

const extractHexFromNamedTokens = (text) => {
  const named = {};
  const patterns = [
    /["']?([a-zA-Z0-9_-]{2,40})["']?\s*:\s*["']?#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b["']?/gu,
    /["']?([a-zA-Z0-9_-]{2,40})["']?\s*:\s*['"]([0-9a-fA-F]{6})['"]/gu,
    /--([a-zA-Z0-9_-]{2,40})\s*:\s*#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/gu
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(text)) !== null) {
      const key = match[1].toLowerCase();
      const hex = normalizeHex(match[2]);
      if (hex && !named[key]) named[key] = hex;
    }
  }
  return named;
};

const pickNamed = (named, keys) => {
  for (const target of keys) {
    for (const [key, hex] of Object.entries(named)) {
      if (key === target || key.includes(target)) return hex;
    }
  }
  return '';
};

export function extractTextStyleFromContent(content, { ext = '.txt', sourceName = '' } = {}) {
  const text = String(content ?? '').slice(0, MAX_TEXT_STYLE_BYTES);
  const named = extractHexFromNamedTokens(text);

  // Collect all hex occurrences
  const hexCounts = new Map();
  const hexRe = /#([0-9a-fA-F]{6})\b/gu;
  let match;
  while ((match = hexRe.exec(text)) !== null) {
    bump(hexCounts, match[1].toUpperCase(), 1);
  }
  const rgbRe = /rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/giu;
  while ((match = rgbRe.exec(text)) !== null) {
    bump(hexCounts, rgbToHex(Number(match[1]), Number(match[2]), Number(match[3])), 1);
  }

  // Also capture quoted 6-hex tokens in JS/JSON color tables (e.g. bg: '070B16')
  for (const hex of Object.values(named)) {
    bump(hexCounts, hex, 3);
  }

  // Fonts
  let fontCjk = '';
  let fontLatin = '';
  const fontRe = /(?:font-family|fontFace|FONT_EA|FONT_CJK|FONT_LATIN|fontCjk|fontLatin)\s*[:=]\s*([^;\n}]+)/giu;
  while ((match = fontRe.exec(text)) !== null) {
    const rawList = match[1].split(',');
    for (const rawItem of rawList) {
      const face = cleanFontFace(rawItem.replace(/[;,\]]+$/u, ''));
      if (!face || isGenericCssFont(face)) continue;
      if (!fontCjk && isLikelyCjkFont(face)) fontCjk = face;
      else if (!fontLatin && !isLikelyCjkFont(face) && /^[a-zA-Z0-9\s._-]{2,50}$/u.test(face)) fontLatin = face;
    }
  }

  // Border-radius cues
  let cornerStyle = 'subtle';
  const radiusMatches = [...text.matchAll(/border-radius\s*:\s*(\d+(?:\.\d+)?)px/giu)].map((m) => Number(m[1]));
  if (radiusMatches.length > 0) {
    const avgRadius = radiusMatches.reduce((a, b) => a + b, 0) / radiusMatches.length;
    cornerStyle = avgRadius <= 2 ? 'sharp' : (avgRadius >= 10 ? 'rounded' : 'subtle');
  } else if (/直角|sharp|square/iu.test(text)) {
    cornerStyle = 'sharp';
  }

  // Explicit polarity & Huawei / corporate cues in markdown/text style guides
  const mentionsLight = /(?:白底|浅色|浅灰底|light\s*(?:bg|background|theme|mode))/iu.test(text);
  const mentionsDark = /(?:深色|暗色|黑底|dark\s*(?:bg|background|theme|mode))/iu.test(text);
  const mentionsCompact = /(?:高密度|compact|密集|紧凑|汇报风格|华为风格|executive)/iu.test(text);

  const allColors = topEntries(hexCounts, 16).map((e) => e.value);
  let bodyBg = pickNamed(named, ['bg', 'background', 'canvas', 'page-bg', 'slide-bg']);
  if (!bodyBg) {
    if (mentionsLight && !mentionsDark) {
      bodyBg = allColors.find((hex) => !isChromatic(hex) && !isDarkColor(hex)) || 'FFFFFF';
    } else if (mentionsDark && !mentionsLight) {
      bodyBg = allColors.find((hex) => isDarkColor(hex)) || '0B1120';
    } else {
      bodyBg = allColors.find((hex) => !isChromatic(hex)) || 'FFFFFF';
    }
  }
  const coverBg = pickNamed(named, ['coverbg', 'cover-bg', 'hero-bg']) || bodyBg;
  const surfaceCandidate = pickNamed(named, ['surface', 'panel', 'card', 'card-bg']);
  const borderCandidate = pickNamed(named, ['border', 'divider', 'line', 'rule']);
  const titleCandidate = pickNamed(named, ['title', 'heading', 'ink', 'text-primary']);
  const bodyCandidate = pickNamed(named, ['body', 'text', 'foreground', 'fg']);
  const namedAccent = pickNamed(named, ['accent', 'primary', 'brand', 'highlight', 'red']);
  const namedSecondary = pickNamed(named, ['accentsecondary', 'secondary', 'accent2']);

  const accentCandidates = [
    namedAccent,
    namedSecondary,
    ...allColors.filter((hex) => isChromatic(hex))
  ].filter(Boolean);

  const headerStyle = mentionsCompact || !isDarkColor(bodyBg) ? 'executive' : 'bar';
  const recommendedStyle = buildRecommendedProfile({
    bodyBg,
    coverBg,
    surfaceCandidate,
    borderCandidate,
    accentCandidates,
    titleCandidates: [titleCandidate],
    bodyCandidates: [bodyCandidate],
    fontCjk: fontCjk || 'Microsoft YaHei',
    fontLatin: fontLatin || 'Segoe UI',
    cornerStyle,
    headerStyle,
    coverStyle: colorDistance(coverBg, bodyBg) > 45 ? 'executive' : 'split',
    cardStyle: cornerStyle === 'sharp' ? 'top-accent' : 'outlined',
    density: mentionsCompact ? 'compact' : 'balanced',
    footerRule: headerStyle === 'executive',
    sourceName
  });

  return {
    sourceFormat: ext.replace(/^\./u, '') || 'text',
    palette: {
      namedTokens: named,
      observedColors: topEntries(hexCounts, 12)
    },
    typography: {
      fontCjk: fontCjk || 'Microsoft YaHei',
      fontLatin: fontLatin || 'Segoe UI'
    },
    chrome: recommendedStyle.style,
    recommendedStyle
  };
}

export async function inspectReferenceStyleFile(absolutePath, { displayPath = '' } = {}) {
  const ext = extname(absolutePath).toLowerCase();
  const sourceName = (displayPath || absolutePath).split(/[\\/]/u).pop() || '';
  if (PPTX_EXTS.has(ext)) {
    const file = await open(absolutePath, 'r');
    try {
      const meta = await file.stat();
      const result = await extractPptxStyleFromFileHandle(file, meta.size, { sourceName });
      return {
        ok: true,
        path: displayPath || absolutePath,
        ...result
      };
    } finally {
      await file.close();
    }
  }
  if (TEXT_STYLE_EXTS.has(ext)) {
    const buf = await readFile(absolutePath);
    if (buf.byteLength > MAX_TEXT_STYLE_BYTES) {
      throw new Error(`STYLE_INSPECT_TOO_LARGE:text reference exceeds ${MAX_TEXT_STYLE_BYTES} bytes`);
    }
    const result = extractTextStyleFromContent(buf.toString('utf8'), { ext, sourceName });
    return {
      ok: true,
      path: displayPath || absolutePath,
      ...result
    };
  }
  throw new Error(`STYLE_INSPECT_UNSUPPORTED_FORMAT:${ext || 'none'} (supported: .pptx, .potx, .html, .css, .json, .md, .txt, .js, .mjs)`);
}
