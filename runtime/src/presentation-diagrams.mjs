// Native editable diagram engines for presentation-builder.mjs:
// 1. architecture: multi-tier system architecture with typed component nodes,
//    optional cross-cutting vertical sidebar, and directional connector edges.
// 2. flowchart: auto-laid-out directed graph with start/end/process/decision/io/data
//    nodes, LR/TB directions, optional swimlanes, branches, and loop-back routing.
// 3. sequence: actor lifelines with numbered sync/async/self-call message arrows.
// 4. diagram: offline-sanitized custom SVG rasterized at 2x DPI into PNG for PPTX
//    and embedded directly in the 16:9 HTML preview.

import { isDarkColor, mixHex } from './presentation-style-extractor.mjs';

const onColorFor = (hex) => (isDarkColor(hex) ? 'FFFFFF' : '111827');

const FONT_SANS_CJK = 'Microsoft YaHei';
const FONT_SANS_LATIN = 'Segoe UI';

const fontCjkOf = (theme) => theme?.fontCjk || FONT_SANS_CJK;
const fontLatinOf = (theme) => theme?.fontLatin || FONT_SANS_LATIN;
const diagramBoxShape = (deck, defaultRadius = 0.08) => {
  const corner = deck?.style?.cornerStyle || 'rounded';
  if (corner === 'sharp') return { shape: 'rect', extra: {} };
  if (corner === 'subtle') return { shape: 'roundRect', extra: { rectRadius: Math.min(defaultRadius, 0.03) } };
  return { shape: 'roundRect', extra: { rectRadius: defaultRadius } };
};

const hexCss = (hex) => `#${String(hex).replace(/^#/, '')}`;

const escapeHtml = (value) => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const visualUnits = (text) => {
  let units = 0;
  for (const ch of String(text ?? '')) {
    const code = ch.charCodeAt(0);
    if (code > 0x2e80) units += 1.0;
    else if ((code >= 65 && code <= 90) || ch === '_') units += 0.72;
    else if ((code >= 48 && code <= 57) || '/+%&@#='.includes(ch)) units += 0.62;
    else units += 0.56;
  }
  return units;
};

// ---------- Semantic Tone Palette ----------

const DIAGRAM_TONE_ALIASES = Object.freeze({
  blue: 'accent',
  sky: 'accent',
  cyan: 'accent',
  info: 'accent',
  indigo: 'secondary',
  green: 'emerald',
  teal: 'emerald',
  mint: 'emerald',
  orange: 'amber',
  yellow: 'amber',
  gold: 'amber',
  red: 'rose',
  pink: 'rose',
  crimson: 'rose',
  error: 'rose',
  purple: 'violet',
  magenta: 'violet',
  lavender: 'violet',
  gray: 'neutral',
  grey: 'neutral',
  slate: 'neutral',
  muted: 'neutral',
  default: 'neutral'
});

export function resolveDiagramTone(tone, theme, fallbackIndex = 0) {
  const rawKey = String(tone ?? '').trim().toLowerCase();
  const key = DIAGRAM_TONE_ALIASES[rawKey] ?? rawKey;
  const isDark = theme.isDark;
  const accentFill = theme.accentSoft || (isDark ? mixHex(theme.bg, theme.accent, 0.22) : mixHex('FFFFFF', theme.accent, 0.10));
  const secondaryFill = isDark ? mixHex(theme.bg, theme.accentSecondary, 0.22) : mixHex('FFFFFF', theme.accentSecondary, 0.10);
  const customTones = theme.diagramTones && typeof theme.diagramTones === 'object' ? theme.diagramTones : null;
  const presets = {
    accent: { stroke: theme.accent, fill: accentFill, badge: theme.accent, text: theme.title },
    primary: { stroke: theme.accent, fill: accentFill, badge: theme.accent, text: theme.title },
    secondary: { stroke: theme.accentSecondary, fill: secondaryFill, badge: theme.accentSecondary, text: theme.title },
    emerald: { stroke: isDark ? '34D399' : '059669', fill: isDark ? '0E2C27' : 'ECFDF5', badge: isDark ? '34D399' : '059669', text: theme.title },
    success: { stroke: isDark ? '34D399' : '059669', fill: isDark ? '0E2C27' : 'ECFDF5', badge: isDark ? '34D399' : '059669', text: theme.title },
    amber: { stroke: isDark ? 'FBBF24' : 'D97706', fill: isDark ? '2D2412' : 'FFFBEB', badge: isDark ? 'FBBF24' : 'D97706', text: theme.title },
    warning: { stroke: isDark ? 'FBBF24' : 'D97706', fill: isDark ? '2D2412' : 'FFFBEB', badge: isDark ? 'FBBF24' : 'D97706', text: theme.title },
    rose: { stroke: isDark ? 'FB7185' : 'E11D48', fill: isDark ? '2F1722' : 'FFF1F2', badge: isDark ? 'FB7185' : 'E11D48', text: theme.title },
    danger: { stroke: isDark ? 'FB7185' : 'E11D48', fill: isDark ? '2F1722' : 'FFF1F2', badge: isDark ? 'FB7185' : 'E11D48', text: theme.title },
    violet: { stroke: isDark ? 'A78BFA' : '7C3AED', fill: isDark ? '211B3B' : 'F5F3FF', badge: isDark ? 'A78BFA' : '7C3AED', text: theme.title },
    neutral: { stroke: theme.border, fill: theme.surfaceAlt, badge: theme.muted, text: theme.title }
  };
  const pick = (toneName) => customTones?.[toneName] || presets[toneName];
  if (key && pick(key)) return pick(key);
  const cycle = ['accent', 'secondary', 'emerald', 'amber', 'violet'];
  return pick(cycle[fallbackIndex % cycle.length]);
}

const defaultEdgeColorOf = (theme) => theme?.diagramEdgeColor || theme?.accent;

const LEAD_IN_PREFIX_RE = /^([^:：\n]{2,18}[:：])(\s*[\s\S]+)$/u;

const parseInlineBoldSegments = (raw, { autoLeadIn = false } = {}) => {
  const text = String(raw ?? '');
  if (!text) return [];
  const hasExplicitBold = /\*\*[^*\n]+\*\*/u.test(text);
  const segments = [];
  if (hasExplicitBold) {
    const regex = /\*\*([^*\n]+)\*\*/gu;
    let last = 0;
    let match;
    while ((match = regex.exec(text)) !== null) {
      if (match.index > last) segments.push({ text: text.slice(last, match.index), bold: false });
      segments.push({ text: match[1], bold: true });
      last = match.index + match[0].length;
    }
    if (last < text.length) segments.push({ text: text.slice(last), bold: false });
    return segments;
  }
  if (autoLeadIn) {
    const m = LEAD_IN_PREFIX_RE.exec(text);
    if (m && !/^https?:/iu.test(m[1])) {
      segments.push({ text: m[1], bold: true });
      segments.push({ text: m[2], bold: false });
      return segments;
    }
  }
  return [{ text, bold: false }];
};

const renderDiagramRichHtml = (text, { autoLeadIn = false, accentLeadIn = false } = {}) => {
  const segments = parseInlineBoldSegments(text, { autoLeadIn });
  return segments.map((seg, idx) => (
    seg.bold
      ? `<strong class="lead-in"${accentLeadIn && idx === 0 ? ' style="color:var(--accent);"' : ''}>${escapeHtml(seg.text)}</strong>`
      : escapeHtml(seg.text)
  )).join('');
};

const diagramRichPptxRuns = (text, theme, {
  fontSize = 11.5,
  color = theme.title,
  boldColor = theme.accent,
  autoLeadIn = true
} = {}) => {
  const cjk = fontCjkOf(theme);
  const segments = parseInlineBoldSegments(text, { autoLeadIn });
  return segments.map((seg, idx) => ({
    text: seg.text,
    options: {
      fontFace: cjk,
      fontSize,
      bold: seg.bold,
      color: seg.bold ? (idx === 0 ? boldColor : theme.title) : color
    }
  }));
};

const renderDiagramCalloutPptx = (slideObj, cb, text, theme, cbBox) => {
  const isExec = Boolean(theme.diagramTones);
  const tintFill = isExec && !theme.isDark ? mixHex('FFFFFF', theme.accent, 0.045) : theme.surfaceAlt;
  slideObj.addShape(cbBox.shape, {
    x: cb.x, y: cb.y, w: cb.w, h: cb.h, ...cbBox.extra,
    fill: { color: tintFill },
    line: { color: isExec && !theme.isDark ? mixHex(theme.border, theme.accent, 0.28) : theme.border, width: 0.9 }
  });
  slideObj.addShape('rect', {
    x: cb.x, y: cb.y + 0.06, w: 0.065, h: Math.max(0.18, cb.h - 0.12),
    fill: { color: theme.accent }, line: { type: 'none' }
  });
  slideObj.addText(diagramRichPptxRuns(text, theme, { fontSize: cb.h < 0.56 ? 10.5 : 11.5, color: theme.title, boldColor: isExec ? theme.accent : theme.title, autoLeadIn: true }), {
    x: cb.x + 0.20, y: cb.y + 0.05, w: cb.w - 0.34, h: Math.max(0.20, cb.h - 0.10),
    valign: 'middle', margin: 0
  });
};

const renderDiagramCalloutHtml = (boxName, cb, text, theme, box) => {
  const isExec = Boolean(theme.diagramTones);
  const tintBg = isExec && !theme.isDark ? hexCss(mixHex('FFFFFF', theme.accent, 0.045)) : 'var(--surface-alt)';
  const tintBorder = isExec && !theme.isDark ? hexCss(mixHex(theme.border, theme.accent, 0.28)) : 'var(--border)';
  return box(
    boxName,
    cb.x, cb.y, cb.w, cb.h,
    `padding:8px 16px;border:1px solid ${tintBorder};border-left:5px solid var(--accent);background:${tintBg};display:flex;align-items:center;`,
    `<div class="body-sm" style="margin:0;color:var(--title);font-size:${cb.h < 0.56 ? '13.5px' : '14.5px'};line-height:1.34;">${renderDiagramRichHtml(text, { autoLeadIn: true, accentLeadIn: isExec })}</div>`
  );
};

// ---------- Low-Level Vector Connector Helpers ----------

const addPptxSegment = (slideObj, x1, y1, x2, y2, { color, width = 1.5, dashType = 'solid', beginArrow = false, endArrow = false }) => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  if (Math.abs(dx) < 0.005 && Math.abs(dy) < 0.005) return;
  const lineOpts = { color, width, dashType };
  if (beginArrow) lineOpts.beginArrowType = 'triangle';
  if (endArrow) lineOpts.endArrowType = 'triangle';
  slideObj.addShape('line', {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(dx),
    h: Math.abs(dy),
    ...(dx < 0 ? { flipH: true } : {}),
    ...(dy < 0 ? { flipV: true } : {}),
    line: lineOpts
  });
};

const addPptxPolyline = (slideObj, points, { color, width = 1.5, dashType = 'solid', bidirectional = false }) => {
  const clean = [];
  for (const pt of points) {
    const prev = clean[clean.length - 1];
    if (!prev || Math.abs(prev.x - pt.x) > 0.005 || Math.abs(prev.y - pt.y) > 0.005) {
      clean.push(pt);
    }
  }
  for (let i = 0; i < clean.length - 1; i += 1) {
    addPptxSegment(slideObj, clean[i].x, clean[i].y, clean[i + 1].x, clean[i + 1].y, {
      color,
      width,
      dashType,
      beginArrow: bidirectional && i === 0,
      endArrow: i === clean.length - 2
    });
  }
};

const estimateEdgePillW = (text, compact = false) => {
  if (!text) return 0;
  return compact
    ? Math.min(2.3, Math.max(0.50, visualUnits(text) * 0.112 + 0.24))
    : Math.min(2.6, Math.max(0.58, visualUnits(text) * 0.128 + 0.30));
};

const addPptxEdgeLabel = (slideObj, theme, { x, y, text, color, pillH = 0.22, compact = false, bounds = null }) => {
  if (!text) return;
  const effH = compact ? Math.min(pillH, 0.19) : pillH;
  const pillW = estimateEdgePillW(text, compact);
  const minX = bounds ? bounds.minX : 0.28;
  const maxX = bounds ? bounds.maxX : 13.05;
  const minY = bounds ? bounds.minY : 0.18;
  const maxY = bounds ? bounds.maxY : 7.20;
  const pillX = Math.max(minX, Math.min(maxX - pillW, x - pillW / 2));
  const pillY = Math.max(minY, Math.min(maxY - effH, y - effH / 2));
  slideObj.addShape('roundRect', {
    x: pillX,
    y: pillY,
    w: pillW,
    h: effH,
    rectRadius: effH / 2,
    fill: { color: theme.bg },
    line: { color: color || theme.border, width: 0.75 }
  });
  slideObj.addText(text, {
    x: pillX + 0.03,
    y: pillY,
    w: pillW - 0.06,
    h: effH,
    fontFace: fontCjkOf(theme),
    fontSize: compact ? 7.8 : 8.5,
    bold: true,
    color: color || theme.title,
    align: 'center',
    valign: 'middle',
    margin: 0
  });
};

const svgMarkerDef = (id, color) =>
  `<marker id="${escapeHtml(id)}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 0 1.2 L 9.5 5 L 0 8.8 z" fill="${hexCss(color)}"/></marker>`;

export const roundedSvgPathD = (points, { scaleX = 1, scaleY = 1, radius = 7 } = {}) => {
  const scaled = [];
  for (const pt of Array.isArray(points) ? points : []) {
    const px = pt.x * scaleX;
    const py = pt.y * scaleY;
    const prev = scaled[scaled.length - 1];
    if (!prev || Math.hypot(px - prev.x, py - prev.y) >= 0.5) {
      scaled.push({ x: px, y: py });
    }
  }
  if (scaled.length === 0) return '';
  if (scaled.length === 1) return `M ${scaled[0].x.toFixed(1)} ${scaled[0].y.toFixed(1)}`;
  const cmds = [`M ${scaled[0].x.toFixed(1)} ${scaled[0].y.toFixed(1)}`];
  for (let i = 1; i < scaled.length - 1; i += 1) {
    const prev = scaled[i - 1];
    const curr = scaled[i];
    const next = scaled[i + 1];
    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    const cross = Math.abs(dx1 * dy2 - dy1 * dx2);
    if (len1 >= 4 && len2 >= 4 && cross > 0.5 && radius > 0) {
      const r = Math.min(radius, len1 * 0.35, len2 * 0.35);
      const sx = curr.x - (dx1 / len1) * r;
      const sy = curr.y - (dy1 / len1) * r;
      const ex = curr.x + (dx2 / len2) * r;
      const ey = curr.y + (dy2 / len2) * r;
      cmds.push(`L ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`);
    } else {
      cmds.push(`L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`);
    }
  }
  const last = scaled[scaled.length - 1];
  cmds.push(`L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`);
  return cmds.join(' ');
};

export const svgKindIcon = (kind, color, { x = 0, y = 0, size = 14 } = {}) => {
  const c = hexCss(color || '163A6B');
  const k = String(kind || 'service').trim().toLowerCase();
  const s = (size / 16).toFixed(3);
  let inner;
  if (k === 'client' || k === 'portal' || k === 'channel') {
    inner = `<rect x="2" y="3" width="12" height="8" rx="1.2" fill="none" stroke="${c}" stroke-width="1.4"/><line x1="5" y1="13" x2="11" y2="13" stroke="${c}" stroke-width="1.4" stroke-linecap="round"/>`;
  } else if (k === 'gateway') {
    inner = `<polygon points="8,1.5 14,4.2 14,8.6 8,14.5 2,8.6 2,4.2" fill="none" stroke="${c}" stroke-width="1.4"/><circle cx="8" cy="7.5" r="1.8" fill="${c}"/>`;
  } else if (k === 'database' || k === 'store') {
    inner = `<ellipse cx="8" cy="4" rx="5.2" ry="2" fill="none" stroke="${c}" stroke-width="1.4"/><path d="M 2.8 4 L 2.8 11.8 A 5.2 2 0 0 0 13.2 11.8 L 13.2 4" fill="none" stroke="${c}" stroke-width="1.4"/><path d="M 2.8 7.9 A 5.2 2 0 0 0 13.2 7.9" fill="none" stroke="${c}" stroke-width="1.2"/>`;
  } else if (k === 'queue' || k === 'mq' || k === 'bus') {
    inner = `<rect x="2" y="4" width="12" height="8" rx="1" fill="none" stroke="${c}" stroke-width="1.4"/><line x1="6" y1="4" x2="6" y2="12" stroke="${c}" stroke-width="1.2"/><line x1="10" y1="4" x2="10" y2="12" stroke="${c}" stroke-width="1.2"/>`;
  } else if (k === 'ai' || k === 'model' || k === 'agent') {
    inner = `<path d="M8 1.5 L9.8 6.2 L14.5 8 L9.8 9.8 L8 14.5 L6.2 9.8 L1.5 8 L6.2 6.2 Z" fill="none" stroke="${c}" stroke-width="1.35" stroke-linejoin="round"/>`;
  } else if (k === 'tee' || k === 'enclave' || k === 'security' || k === 'lock') {
    inner = `<rect x="3.5" y="7" width="9" height="6.8" rx="1.2" fill="none" stroke="${c}" stroke-width="1.4"/><path d="M5.3 7 V5.2 A2.7 2.7 0 0 1 10.7 5.2 V7" fill="none" stroke="${c}" stroke-width="1.4"/>`;
  } else if (k === 'external' || k === 'thirdparty') {
    inner = `<path d="M4.5 11.8 H11.8 A2.5 2.5 0 0 0 11.5 6.8 A3.6 3.6 0 0 0 4.6 7.5 A2.2 2.2 0 0 0 4.5 11.8 Z" fill="none" stroke="${c}" stroke-width="1.35"/>`;
  } else if (k === 'ledger' || k === 'audit') {
    inner = `<rect x="3" y="2.5" width="10" height="11" rx="1.2" fill="none" stroke="${c}" stroke-width="1.4"/><line x1="5.5" y1="6" x2="10.5" y2="6" stroke="${c}" stroke-width="1.2"/><line x1="5.5" y1="8.7" x2="10.5" y2="8.7" stroke="${c}" stroke-width="1.2"/><line x1="5.5" y1="11.2" x2="8.5" y2="11.2" stroke="${c}" stroke-width="1.2"/>`;
  } else {
    inner = `<rect x="2.5" y="2.8" width="11" height="4.4" rx="1" fill="none" stroke="${c}" stroke-width="1.35"/><rect x="2.5" y="8.8" width="11" height="4.4" rx="1" fill="none" stroke="${c}" stroke-width="1.35"/><circle cx="5" cy="5" r="0.9" fill="${c}"/><circle cx="5" cy="11" r="0.9" fill="${c}"/>`;
  }
  return `<g transform="translate(${x.toFixed(1)}, ${y.toFixed(1)}) scale(${s})" aria-hidden="true">${inner}</g>`;
};

const svgPolyline = (points, { color, width = 2, dashed = false, markerId, bidirectional = false, scaleX, scaleY, edgeIndex, cornerRadius = 7 } = {}) => {
  const d = roundedSvgPathD(points, { scaleX, scaleY, radius: cornerRadius });
  if (!d) return '';
  const attrs = [
    edgeIndex !== undefined ? `data-svg-edge="${escapeHtml(edgeIndex)}"` : '',
    `d="${d}"`,
    'fill="none"',
    `stroke="${hexCss(color)}"`,
    `stroke-width="${width}"`,
    'stroke-linejoin="round"',
    'stroke-linecap="round"',
    dashed ? 'stroke-dasharray="6 4"' : '',
    markerId ? `marker-end="url(#${escapeHtml(markerId)})"` : '',
    bidirectional && markerId ? `marker-start="url(#${escapeHtml(markerId)})"` : ''
  ].filter(Boolean).join(' ');
  return `<path ${attrs}/>`;
};

const svgEdgeLabel = (theme, { x, y, text, color, scaleX, scaleY, edgeIndex, compact = false } = {}) => {
  if (!text) return '';
  const w = compact
    ? Math.min(220, Math.max(48, Math.round(visualUnits(text) * 10.6 + 22)))
    : Math.min(240, Math.max(54, Math.round(visualUnits(text) * 12.0 + 26)));
  const h = compact ? 18 : 21;
  const rectLeft = Math.max(24, Math.min(1256 - w, x * scaleX - w / 2));
  const rectTop = Math.max(16, Math.min(700 - h, y * scaleY - h / 2));
  const cx = rectLeft + w / 2;
  const cy = rectTop + h / 2;
  const edgeAttr = edgeIndex !== undefined ? ` data-edge-index="${escapeHtml(edgeIndex)}"` : '';
  return `<g>
    <rect data-svg-box="edge-label" x="${rectLeft.toFixed(1)}" y="${rectTop.toFixed(1)}" width="${w}" height="${h}" rx="${(h / 2).toFixed(1)}"${edgeAttr} fill="${hexCss(theme.bg)}" stroke="${hexCss(color || theme.border)}" stroke-width="1"/>
    <text x="${cx.toFixed(1)}" y="${(cy + (compact ? 3.5 : 4)).toFixed(1)}" text-anchor="middle" fill="${hexCss(color || theme.title)}" font-size="${compact ? '10.5' : '11.5'}" font-weight="700">${escapeHtml(text)}</text>
  </g>`;
};

const pointToSegmentDist = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
};

const pointToPolylineDist = (px, py, points) => {
  if (!Array.isArray(points) || points.length === 0) return Number.POSITIVE_INFINITY;
  if (points.length === 1) return Math.hypot(px - points[0].x, py - points[0].y);
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length - 1; i += 1) {
    const d = pointToSegmentDist(px, py, points[i].x, points[i].y, points[i + 1].x, points[i + 1].y);
    if (d < best) best = d;
  }
  return best;
};

// =========================================================================
// 1. ARCHITECTURE DIAGRAM LAYOUT ENGINE (Layered + Domain-Grouped + Dual Pillars)
// =========================================================================

const ARCH_KIND_BADGE = Object.freeze({
  database: 'DB',
  store: 'DB',
  gateway: 'GW',
  queue: 'MQ',
  mq: 'MQ',
  bus: 'BUS',
  external: 'EXT',
  thirdparty: 'EXT',
  ai: 'AI',
  model: 'AI',
  agent: 'AI'
});

const archKindCategory = (kind) => {
  const k = String(kind || 'service').trim().toLowerCase();
  if (k === 'database' || k === 'store') return 'store';
  if (k === 'gateway') return 'gateway';
  if (k === 'queue' || k === 'mq' || k === 'bus') return 'queue';
  if (k === 'external' || k === 'thirdparty') return 'external';
  if (k === 'client' || k === 'portal' || k === 'channel') return 'client';
  if (k === 'ai' || k === 'model' || k === 'agent') return 'ai';
  return 'service';
};

const resolveStatusTone = (status, theme) => {
  const raw = String(status || '').trim().toLowerCase();
  if (!raw) return null;
  if (/^(?:新建|新增|new|build|首建|待建)$/u.test(raw)) return resolveDiagramTone('rose', theme);
  if (/^(?:升级|改造|增强|重构|演进|upgrade|refactor|enhance)$/u.test(raw)) return resolveDiagramTone('amber', theme);
  if (/^(?:核心|重点|关键|主干|core|key|primary)$/u.test(raw)) return resolveDiagramTone('accent', theme);
  if (/^(?:已有|复用|现网|底座|existing|reuse|base)$/u.test(raw)) return resolveDiagramTone('emerald', theme);
  if (/^(?:规划|远期|试验|pilot|planned|beta)$/u.test(raw)) return resolveDiagramTone('violet', theme);
  return resolveDiagramTone('secondary', theme);
};

const pickGroupColumns = (group, groupW, estAvailH) => {
  const count = Math.max(1, group.nodes.length);
  if (Number.isInteger(group.columns) && group.columns >= 1) {
    return Math.min(count, Math.max(1, group.columns));
  }
  if (count <= 1) return 1;
  const maxLabelUnits = Math.max(...group.nodes.map((n) => visualUnits(n.label || '')));
  const minColW = maxLabelUnits > 6.5 ? 1.12 : 0.86;
  const maxColsByW = Math.max(1, Math.min(3, Math.floor((groupW - 0.14) / minColW)));
  if (count === 2) {
    if (maxColsByW >= 2 && (groupW >= 2.55 || estAvailH < 0.95)) return 2;
    return 1;
  }
  if (count <= 4) {
    if (maxColsByW >= 2 && (estAvailH < 1.55 || groupW >= 1.85)) return 2;
    return 1;
  }
  if (count <= 6) {
    if (maxColsByW >= 3 && estAvailH < 1.10) return 3;
    return Math.min(2, maxColsByW);
  }
  return Math.min(3, maxColsByW);
};

const estimateLayerRowCount = (layer, estInnerW) => {
  if (Array.isArray(layer.groups) && layer.groups.length > 0) {
    const groupCount = layer.groups.length;
    const totalWeight = layer.groups.reduce((acc, g) => acc + (g.weight > 0 ? g.weight : Math.sqrt(Math.max(1, g.nodes.length))), 0);
    let maxRows = 1;
    for (const g of layer.groups) {
      const gw = (estInnerW - 0.12 * (groupCount - 1)) * ((g.weight > 0 ? g.weight : Math.sqrt(Math.max(1, g.nodes.length))) / totalWeight);
      const cols = pickGroupColumns(g, gw, 1.35);
      const rows = Math.ceil(g.nodes.length / cols);
      if (rows > maxRows) maxRows = rows;
    }
    return { hasGroups: true, rows: maxRows };
  }
  const count = Array.isArray(layer.nodes) ? layer.nodes.length : 0;
  if (Number.isInteger(layer.columns) && layer.columns >= 1 && count > layer.columns) {
    return { hasGroups: false, rows: Math.ceil(count / layer.columns) };
  }
  if (count > 6) {
    const cols = Math.ceil(count / 2);
    return { hasGroups: false, rows: Math.ceil(count / cols) };
  }
  return { hasGroups: false, rows: 1 };
};

export function computeArchitectureLayout(slide, topY, contentH, opts = {}) {
  const embedded = Boolean(opts?.embedded);
  const totalX = Number.isFinite(opts?.areaX) ? opts.areaX : 0.72;
  const totalW = Number.isFinite(opts?.areaW) ? opts.areaW : 11.88;
  const hasLegend = Array.isArray(slide.legend) && slide.legend.length > 0;
  const hasCallout = Boolean(slide.callout) && !embedded;
  const hasLeftSidebar = Boolean(slide.leftSidebar);
  const hasRightSidebar = Boolean(slide.sidebar);

  const legendH = hasLegend ? 0.24 : 0;
  const legendGap = hasLegend ? 0.08 : 0;
  const calloutH = hasCallout ? 0.62 : 0;
  const calloutGap = hasCallout ? 0.16 : 0;
  const diagramTopY = topY + legendH + legendGap;
  const diagramH = Math.max(embedded ? 1.4 : 2.2, contentH - (hasLegend ? legendH + legendGap : 0) - (hasCallout ? calloutH + calloutGap : 0));

  const sbScale = Math.min(1, totalW / 10.5);
  const dualSidebars = hasLeftSidebar && hasRightSidebar;
  const leftSidebarW = hasLeftSidebar ? (dualSidebars ? 1.88 : 2.24) * sbScale : 0;
  const rightSidebarW = hasRightSidebar ? (dualSidebars ? 1.88 : 2.24) * sbScale : 0;
  const leftSidebarGap = hasLeftSidebar ? (dualSidebars ? 0.18 : 0.24) * sbScale : 0;
  const rightSidebarGap = hasRightSidebar ? (dualSidebars ? 0.18 : 0.24) * sbScale : 0;
  const mainX = totalX + leftSidebarW + leftSidebarGap;
  const mainW = totalW - leftSidebarW - leftSidebarGap - rightSidebarW - rightSidebarGap;

  const layerCount = slide.layers.length;
  const labelColW = dualSidebars
    ? Math.min(1.44, mainW * 0.22)
    : (layerCount >= 6 ? Math.min(1.56, mainW * 0.22) : Math.min(1.70, Math.max(1.05, mainW * 0.18)));
  const estInnerW = mainW - labelColW - 0.24;

  // Pre-map ids to layer index so we can allocate per-gap vertical clearance intelligently
  const idToLayerIdx = new Map();
  slide.layers.forEach((layer, li) => {
    if (layer.id) idToLayerIdx.set(layer.id, li);
    if (Array.isArray(layer.groups) && layer.groups.length > 0) {
      layer.groups.forEach((group) => {
        if (group.id) idToLayerIdx.set(group.id, li);
        group.nodes.forEach((n) => { if (n.id) idToLayerIdx.set(n.id, li); });
      });
    } else if (Array.isArray(layer.nodes)) {
      layer.nodes.forEach((n) => { if (n.id) idToLayerIdx.set(n.id, li); });
    }
  });

  const rawEdges = Array.isArray(slide.edges) ? slide.edges : [];
  const gapMeta = Array.from({ length: Math.max(0, layerCount - 1) }, () => ({ labeled: 0, edges: 0, layerToLayerLabeled: 0 }));
  for (const edge of rawEdges) {
    const srcLi = idToLayerIdx.get(edge.from);
    const dstLi = idToLayerIdx.get(edge.to);
    if (typeof srcLi === 'number' && typeof dstLi === 'number' && srcLi !== dstLi) {
      const span = Math.abs(dstLi - srcLi);
      const isLayerEdge = slide.layers[srcLi]?.id === edge.from || slide.layers[dstLi]?.id === edge.to;
      if (span === 1) {
        const gi = Math.min(srcLi, dstLi);
        if (gapMeta[gi]) {
          gapMeta[gi].edges += 1;
          if (edge.label) {
            gapMeta[gi].labeled += 1;
            if (isLayerEdge) gapMeta[gi].layerToLayerLabeled += 1;
          }
        }
      } else {
        const goingDown = srcLi < dstLi;
        const exitGi = goingDown ? srcLi : srcLi - 1;
        const enterGi = goingDown ? dstLi - 1 : dstLi;
        if (gapMeta[exitGi]) {
          gapMeta[exitGi].edges += 1;
          if (edge.label) gapMeta[exitGi].labeled += 1;
        }
        if (gapMeta[enterGi] && enterGi !== exitGi) {
          gapMeta[enterGi].edges += 1;
        }
      }
    }
  }

  // Dynamic per-gap height: generous where labeled/multi edges pass, compact where unused
  const baseGap = layerCount >= 7 ? 0.11 : (layerCount === 6 ? 0.14 : (layerCount === 5 ? 0.21 : 0.27));
  const gapHeights = gapMeta.map((m) => {
    if (rawEdges.length === 0) return baseGap;
    if (m.layerToLayerLabeled > 0) {
      return layerCount >= 7 ? 0.22 : (layerCount === 6 ? 0.26 : 0.36);
    }
    if (m.labeled > 0) {
      const extra = m.edges >= 3 ? 0.04 : 0;
      return layerCount >= 7 ? 0.18 : (layerCount === 6 ? 0.22 : Math.min(0.38, 0.31 + extra));
    }
    if (m.edges >= 2) {
      return layerCount >= 7 ? 0.14 : (layerCount === 6 ? 0.17 : 0.24);
    }
    if (m.edges === 1) return baseGap;
    return Math.max(0.11, baseGap - 0.05);
  });

  // Cap total gap budget so layers never starve on dense 6-7 layer decks
  const maxGapBudget = diagramH * (layerCount >= 6 ? 0.22 : 0.28);
  const rawGapSum = gapHeights.reduce((a, b) => a + b, 0);
  if (rawGapSum > maxGapBudget && rawGapSum > 0) {
    const scale = maxGapBudget / rawGapSum;
    for (let i = 0; i < gapHeights.length; i += 1) {
      gapHeights[i] *= scale;
    }
  }
  const totalGapH = gapHeights.reduce((a, b) => a + b, 0);
  const availLayersH = Math.max(1.6, diagramH - totalGapH);

  // Content-aware weighted layer heights (equal when all layers are flat single-row without explicit weights)
  const layerWeights = slide.layers.map((layer) => {
    if (Number.isFinite(layer.weight) && layer.weight > 0) {
      return Math.max(0.5, Math.min(3.5, layer.weight));
    }
    const { hasGroups, rows } = estimateLayerRowCount(layer, estInnerW);
    if (hasGroups) {
      const hasAnyDetail = layer.groups.some((g) => g.nodes.some((n) => Boolean(n.detail)));
      return Math.min(2.65, 1.18 + (rows - 1) * (hasAnyDetail ? 0.62 : 0.46));
    }
    if (rows > 1) {
      return Math.min(2.3, 1.0 + (rows - 1) * 0.56);
    }
    return 1.0;
  });

  const minLayerH = layerCount >= 7 ? 0.42 : (layerCount === 6 ? 0.48 : (layerCount === 5 ? 0.58 : 0.68));
  const weightSum = layerWeights.reduce((a, b) => a + b, 0);
  const layerHeights = layerWeights.map((w) => (availLayersH * w) / weightSum);
  if (minLayerH * layerCount <= availLayersH) {
    let deficit = 0;
    let surplusWeight = 0;
    for (let i = 0; i < layerCount; i += 1) {
      if (layerHeights[i] < minLayerH) {
        deficit += minLayerH - layerHeights[i];
        layerHeights[i] = minLayerH;
      } else {
        surplusWeight += layerHeights[i] - minLayerH;
      }
    }
    if (deficit > 0.001 && surplusWeight > 0.001) {
      for (let i = 0; i < layerCount; i += 1) {
        if (layerHeights[i] > minLayerH) {
          layerHeights[i] -= deficit * ((layerHeights[i] - minLayerH) / surplusWeight);
        }
      }
    }
  }

  const nodeMap = new Map();
  let curY = diagramTopY;
  const layerBoxes = slide.layers.map((layer, layerIdx) => {
    const layerH = layerHeights[layerIdx];
    const y = curY;
    curY += layerH + (gapHeights[layerIdx] || 0);

    const innerX = mainX + labelColW + 0.14;
    const innerW = mainW - labelColW - 0.24;
    const hasGroups = Array.isArray(layer.groups) && layer.groups.length > 0;
    let placedGroups = [];
    let placedNodes = [];

    if (hasGroups) {
      const groupCount = layer.groups.length;
      const groupGap = groupCount >= 4 ? 0.10 : 0.14;
      const groupPadY = layerH >= 1.35 ? 0.10 : (layerH >= 0.90 ? 0.07 : 0.045);
      const groupY = y + groupPadY;
      const groupH = Math.max(0.50, layerH - groupPadY * 2);
      const rawWeights = layer.groups.map((g) => (
        Number.isFinite(g.weight) && g.weight > 0
          ? g.weight
          : Math.max(0.85, Math.min(1.85, Math.sqrt(Math.max(1, g.nodes.length))))
      ));
      const gWeightSum = rawWeights.reduce((a, b) => a + b, 0);
      const usableGroupsW = innerW - groupGap * (groupCount - 1);

      let gx = innerX;
      placedGroups = layer.groups.map((group, groupIdx) => {
        const gw = (usableGroupsW * rawWeights[groupIdx]) / gWeightSum;
        const headerH = groupH < 0.92 ? 0.23 : 0.27;
        const padX = gw < 1.7 ? 0.06 : 0.08;
        const padTop = headerH + (groupH < 0.95 ? 0.05 : 0.07);
        const padBot = groupH < 0.95 ? 0.05 : 0.07;
        const gInnerX = gx + padX;
        const gInnerY = groupY + padTop;
        const gInnerW = Math.max(0.6, gw - padX * 2);
        const gInnerH = Math.max(0.28, groupH - padTop - padBot);

        const cols = pickGroupColumns(group, gw, gInnerH);
        const rows = Math.max(1, Math.ceil(group.nodes.length / cols));
        const colGap = cols >= 3 ? 0.055 : 0.075;
        const rowGap = rows >= 4 ? 0.045 : (rows >= 3 ? 0.055 : 0.075);
        // Strictly fit all rows inside gInnerH so cards NEVER protrude past the group container
        const cellH = Math.max(0.18, (gInnerH - rowGap * (rows - 1)) / rows);
        const actualNodeH = rows === 1 ? Math.min(0.82, cellH) : cellH;
        const rowStartY = rows === 1 ? gInnerY + (gInnerH - actualNodeH) / 2 : gInnerY;

        const groupNodes = group.nodes.map((node, idx) => {
          const row = Math.floor(idx / cols);
          const col = idx % cols;
          const itemsInThisRow = row === rows - 1 ? group.nodes.length - row * cols : cols;
          const rowCols = Math.max(1, itemsInThisRow);
          const nodeW = (gInnerW - colGap * (rowCols - 1)) / rowCols;
          const nx = gInnerX + col * (nodeW + colGap);
          const ny = rowStartY + row * (actualNodeH + rowGap);
          const placed = {
            ...node,
            layerIndex: layerIdx,
            groupIndex: groupIdx,
            nodeIndex: placedNodes.length,
            inGroup: true,
            x: nx,
            y: ny,
            w: nodeW,
            h: actualNodeH,
            cx: nx + nodeW / 2,
            cy: ny + actualNodeH / 2,
            tone: node.tone || group.tone || layer.tone
          };
          if (node.id) nodeMap.set(node.id, placed);
          placedNodes.push(placed);
          return placed;
        });

        const groupBox = {
          ...group,
          layerIndex: layerIdx,
          groupIndex: groupIdx,
          x: gx,
          y: groupY,
          w: gw,
          h: groupH,
          headerH,
          cx: gx + gw / 2,
          cy: groupY + groupH / 2,
          tone: group.tone || layer.tone,
          nodes: groupNodes,
          isGroup: true
        };
        if (group.id) nodeMap.set(group.id, groupBox);
        gx += gw + groupGap;
        return groupBox;
      });
    } else {
      const nodeCount = layer.nodes.length;
      const cols = Number.isInteger(layer.columns) && layer.columns >= 1
        ? Math.min(nodeCount, layer.columns)
        : (nodeCount > 6 ? Math.ceil(nodeCount / 2) : nodeCount);
      const rows = Math.max(1, Math.ceil(nodeCount / cols));
      const nodeGapX = cols >= 5 ? 0.12 : 0.18;
      const nodeGapY = rows >= 2 ? 0.08 : 0;
      const nodePadY = layerH > 1.35 ? 0.15 : (layerH >= 0.85 ? 0.10 : Math.max(0.035, layerH * 0.075));
      const availInnerH = Math.max(0.30, layerH - nodePadY * 2);
      const rawRowH = (availInnerH - nodeGapY * (rows - 1)) / rows;
      const nodeH = rows === 1
        ? (layerH >= 0.85 ? Math.min(1.18, Math.max(0.58, rawRowH)) : rawRowH)
        : Math.max(0.30, rawRowH);
      const totalRowsH = rows * nodeH + nodeGapY * (rows - 1);
      const startNodeY = y + (layerH - totalRowsH) / 2;

      placedNodes = layer.nodes.map((node, nodeIdx) => {
        const row = Math.floor(nodeIdx / cols);
        const col = nodeIdx % cols;
        const itemsInRow = row === rows - 1 ? nodeCount - row * cols : cols;
        const rowCols = Math.max(1, itemsInRow);
        const nodeW = (innerW - nodeGapX * (rowCols - 1)) / rowCols;
        const nx = innerX + col * (nodeW + nodeGapX);
        const ny = startNodeY + row * (nodeH + nodeGapY);
        const placed = {
          ...node,
          layerIndex: layerIdx,
          nodeIndex: nodeIdx,
          rowIndex: row,
          colIndex: col,
          inGroup: false,
          x: nx,
          y: ny,
          w: nodeW,
          h: nodeH,
          cx: nx + nodeW / 2,
          cy: ny + nodeH / 2,
          tone: node.tone || layer.tone
        };
        if (node.id) nodeMap.set(node.id, placed);
        return placed;
      });
    }

    const box = {
      ...layer,
      layerIndex: layerIdx,
      x: mainX,
      y,
      w: mainW,
      h: layerH,
      labelW: labelColW,
      groups: placedGroups,
      nodes: placedNodes
    };
    if (layer.id) nodeMap.set(layer.id, { ...box, cx: box.x + box.labelW + (box.w - box.labelW) / 2, cy: box.y + box.h / 2, isLayer: true });
    return box;
  });

  // Helper to lay out left or right cross-cutting sidebar with unified header strip
  const buildSidebarLayout = (sbSpec, sx, sw, side) => {
    if (!sbSpec) return null;
    const headerH = 0.42;
    const padX = dualSidebars ? 0.10 : 0.13;
    const padTop = 0.12;
    const padBot = 0.12;
    const itemCount = Math.max(1, sbSpec.items.length);
    const itemGap = itemCount <= 3 ? 0.14 : (itemCount <= 4 ? 0.11 : 0.08);
    const availH = Math.max(0.8, diagramH - headerH - padTop - padBot);
    const rawItemH = (availH - itemGap * (itemCount - 1)) / itemCount;
    const itemH = Math.min(1.18, Math.max(0.38, rawItemH));
    const totalItemsH = itemH * itemCount + itemGap * (itemCount - 1);
    const startItemY = diagramTopY + headerH + padTop + Math.max(0, (availH - totalItemsH) * 0.42);
    const items = sbSpec.items.map((item, idx) => {
      const iy = startItemY + idx * (itemH + itemGap);
      const placed = {
        ...item,
        sidebarSide: side,
        x: sx + padX,
        y: iy,
        w: sw - padX * 2,
        h: itemH,
        cx: sx + sw / 2,
        cy: iy + itemH / 2
      };
      if (item.id) nodeMap.set(item.id, placed);
      return placed;
    });
    const placedSb = {
      ...sbSpec,
      sidebarSide: side,
      headerH,
      x: sx,
      y: diagramTopY,
      w: sw,
      h: diagramH,
      items
    };
    if (sbSpec.id) {
      nodeMap.set(sbSpec.id, { ...placedSb, cx: sx + sw / 2, cy: diagramTopY + diagramH / 2, isSidebar: true });
    }
    return placedSb;
  };

  const leftSidebarBox = hasLeftSidebar ? buildSidebarLayout(slide.leftSidebar, totalX, leftSidebarW, 'left') : null;
  const sidebarBox = hasRightSidebar ? buildSidebarLayout(slide.sidebar, mainX + mainW + rightSidebarGap, rightSidebarW, 'right') : null;

  // ---------- Obstacle-Avoiding, Port-Spread, Track-Separated Orthogonal Edge Router ----------
  const edges = [];
  const interLayerGapBounds = (upperIdx) => {
    const upper = layerBoxes[upperIdx];
    const lower = layerBoxes[upperIdx + 1];
    if (!upper || !lower) return { top: diagramTopY, bottom: diagramTopY + 0.16, mid: diagramTopY + 0.08, h: 0.16 };
    const top = upper.y + upper.h;
    const bottom = lower.y;
    return { top, bottom, mid: (top + bottom) / 2, h: Math.max(0.08, bottom - top) };
  };

  const isSidebarEntity = (entity) => Boolean(entity?.isSidebar || entity?.sidebarSide);
  const sidebarSideOf = (entity) => entity?.sidebarSide || (sidebarBox && entity.x >= sidebarBox.x - 0.05 ? 'right' : (leftSidebarBox && entity.x + entity.w <= leftSidebarBox.x + leftSidebarBox.w + 0.05 ? 'left' : null));

  let channelUse = 0;
  const usedSkipCorridors = new Map();
  const isVerticalCorridorClear = (x, minLayerIdx, maxLayerIdx, margin = 0.05) => {
    for (let li = minLayerIdx + 1; li < maxLayerIdx; li += 1) {
      const layer = layerBoxes[li];
      if (!layer) continue;
      for (const group of layer.groups || []) {
        if (x >= group.x - margin && x <= group.x + group.w + margin) return false;
      }
      for (const node of layer.nodes) {
        if (x >= node.x - margin && x <= node.x + node.w + margin) return false;
      }
    }
    return true;
  };
  const pickSkipCorridorX = (src, dst, minLayerIdx, maxLayerIdx) => {
    const candidates = [];
    const innerLeft = mainX + labelColW + 0.07;
    if (isVerticalCorridorClear(innerLeft, minLayerIdx, maxLayerIdx, 0.03)) {
      candidates.push({ x: innerLeft, innerNodeGap: false });
    }
    const rightGutterX = hasRightSidebar
      ? mainX + mainW + rightSidebarGap * 0.48
      : mainX + mainW - 0.06;
    candidates.push({ x: rightGutterX, innerNodeGap: false });
    if (hasLeftSidebar) {
      candidates.push({ x: mainX - leftSidebarGap * 0.48, innerNodeGap: false });
    }
    const firstMidLayer = layerBoxes[minLayerIdx + 1];
    const midItems = firstMidLayer?.groups?.length >= 2 ? firstMidLayer.groups : firstMidLayer?.nodes;
    if (midItems && midItems.length >= 2) {
      for (let i = 0; i < midItems.length - 1; i += 1) {
        const leftItem = midItems[i];
        const rightItem = midItems[i + 1];
        const gapMidX = (leftItem.x + leftItem.w + rightItem.x) / 2;
        if (isVerticalCorridorClear(gapMidX, minLayerIdx, maxLayerIdx, 0.04)) {
          candidates.push({ x: gapMidX, innerNodeGap: true });
        }
      }
    }

    const targetX = (src.cx + dst.cx) / 2;
    let bestX = candidates[0].x;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const cand of candidates) {
      const key = Math.round(cand.x * 20);
      const reusePenalty = (usedSkipCorridors.get(key) || 0) * 1.6;
      const slicePenalty = cand.innerNodeGap ? 2.4 : 0;
      const dist = Math.abs(cand.x - targetX) + reusePenalty + slicePenalty;
      if (dist < bestScore) {
        bestScore = dist;
        bestX = cand.x;
      }
    }
    const chosenKey = Math.round(bestX * 20);
    const usage = usedSkipCorridors.get(chosenKey) || 0;
    usedSkipCorridors.set(chosenKey, usage + 1);
    const nudge = usage > 0 ? ((usage % 2 === 1 ? 1 : -1) * Math.min(0.08, usage * 0.045)) : 0;
    return bestX + nudge;
  };

  // Pass 1: resolve edges, pre-assign skip corridors so port ordering prevents X-crossings, and group shared ports
  const resolvedEdges = [];
  const verticalPortBuckets = new Map();
  const horizontalPortBuckets = new Map();
  const gapTrackBuckets = new Map();

  const addPortBucket = (map, key, entry) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(entry);
  };

  rawEdges.forEach((edge, idx) => {
    const src = nodeMap.get(edge.from);
    const dst = nodeMap.get(edge.to);
    if (!src || !dst) return;
    const srcSide = isSidebarEntity(src) ? sidebarSideOf(src) : null;
    const dstSide = isSidebarEntity(dst) ? sidebarSideOf(dst) : null;
    const sameLayer = !srcSide && !dstSide
      && typeof src.layerIndex === 'number' && src.layerIndex === dst.layerIndex;
    const hasLayerIndices = typeof src.layerIndex === 'number' && typeof dst.layerIndex === 'number';
    const isSkipLayer = !sameLayer && !srcSide && !dstSide && hasLayerIndices && Math.abs(dst.layerIndex - src.layerIndex) > 1;
    const corridorX = isSkipLayer
      ? pickSkipCorridorX(src, dst, Math.min(src.layerIndex, dst.layerIndex), Math.max(src.layerIndex, dst.layerIndex))
      : null;

    const slot = { edge, idx, src, dst, srcSide, dstSide, sameLayer, corridorX, srcX: src.cx, dstX: dst.cx, srcY: src.cy, dstY: dst.cy };
    const edgeSlot = resolvedEdges.length;
    resolvedEdges.push(slot);

    if (!sameLayer && !srcSide && !dstSide) {
      const goingDown = src.cy < dst.cy;
      const srcPortSide = goingDown ? 'bottom' : 'top';
      const dstPortSide = goingDown ? 'top' : 'bottom';
      // Order skip-layer ports by their actual corridorX so they never cross adjacent-layer edges at the node face
      const srcSortX = corridorX !== null ? corridorX : dst.cx;
      const dstSortX = corridorX !== null ? corridorX : src.cx;
      if (!src.isLayer) addPortBucket(verticalPortBuckets, `${edge.from}:${srcPortSide}`, { edgeSlot, isSrc: true, otherX: srcSortX });
      if (!dst.isLayer) addPortBucket(verticalPortBuckets, `${edge.to}:${dstPortSide}`, { edgeSlot, isSrc: false, otherX: dstSortX });
    } else if (srcSide || dstSide) {
      const sbKey = srcSide ? edge.from : edge.to;
      const mainEntity = srcSide ? dst : src;
      const sbAttachSide = (srcSide || dstSide) === 'right' ? 'left' : 'right';
      addPortBucket(horizontalPortBuckets, `${sbKey}:${sbAttachSide}`, { edgeSlot, isSrc: Boolean(srcSide), otherY: mainEntity.cy });
    }
  });

  // Spread vertical ports cleanly across [0.26, 0.74] of node width (sorted by bend target X to eliminate crossings)
  for (const bucket of verticalPortBuckets.values()) {
    if (bucket.length <= 1) continue;
    bucket.sort((a, b) => a.otherX - b.otherX || a.edgeSlot - b.edgeSlot);
    bucket.forEach((item, pos) => {
      const slot = resolvedEdges[item.edgeSlot];
      const entity = item.isSrc ? slot.src : slot.dst;
      const frac = 0.26 + (0.48 * pos) / (bucket.length - 1);
      const px = entity.x + entity.w * frac;
      if (item.isSrc) slot.srcX = px;
      else slot.dstX = px;
    });
  }
  for (const bucket of horizontalPortBuckets.values()) {
    if (bucket.length <= 1) continue;
    bucket.sort((a, b) => a.otherY - b.otherY || a.edgeSlot - b.edgeSlot);
    bucket.forEach((item, pos) => {
      const slot = resolvedEdges[item.edgeSlot];
      const entity = item.isSrc ? slot.src : slot.dst;
      const frac = 0.30 + (0.40 * pos) / (bucket.length - 1);
      const py = entity.y + entity.h * frac;
      if (item.isSrc) slot.srcY = py;
      else slot.dstY = py;
    });
  }

  // Pass 2: Pre-register inter-layer horizontal tracks so parallel edges in the same gap NEVER merge collinearly
  resolvedEdges.forEach((slot, edgeSlot) => {
    const { src, dst, srcSide, dstSide, sameLayer } = slot;
    if (sameLayer || srcSide || dstSide) return;
    const hasLayerIndices = typeof src.layerIndex === 'number' && typeof dst.layerIndex === 'number';
    if (!hasLayerIndices) return;
    const span = Math.abs(dst.layerIndex - src.layerIndex);
    const goingDown = src.cy < dst.cy;
    if (span === 1) {
      if (Math.abs(slot.srcX - slot.dstX) >= 0.10) {
        const gi = Math.min(src.layerIndex, dst.layerIndex);
        addPortBucket(gapTrackBuckets, gi, {
          edgeSlot,
          kind: 'adj',
          minX: Math.min(slot.srcX, slot.dstX),
          maxX: Math.max(slot.srcX, slot.dstX),
          span: Math.abs(slot.srcX - slot.dstX)
        });
      }
    } else if (span > 1) {
      const exitGi = goingDown ? src.layerIndex : src.layerIndex - 1;
      const enterGi = goingDown ? dst.layerIndex - 1 : dst.layerIndex;
      addPortBucket(gapTrackBuckets, exitGi, { edgeSlot, kind: 'skip-exit', minX: Math.min(slot.srcX, slot.corridorX), maxX: Math.max(slot.srcX, slot.corridorX), span: 99 });
      addPortBucket(gapTrackBuckets, enterGi, { edgeSlot, kind: 'skip-enter', minX: Math.min(slot.dstX, slot.corridorX), maxX: Math.max(slot.dstX, slot.corridorX), span: 99 });
    }
  });

  // Assign distinct vertical trackY per (gapIdx, edgeSlot, kind)
  const trackYLookup = new Map();
  for (const [gi, list] of gapTrackBuckets.entries()) {
    const bounds = interLayerGapBounds(gi);
    if (list.length <= 1) {
      if (list.length === 1) trackYLookup.set(`${gi}:${list[0].edgeSlot}:${list[0].kind}`, bounds.mid);
      continue;
    }
    list.sort((a, b) => a.span - b.span || a.minX - b.minX);
    const pad = Math.min(0.06, bounds.h * 0.22);
    const usable = Math.max(0.04, bounds.h - pad * 2);
    list.forEach((item, pos) => {
      const ty = bounds.top + pad + (usable * pos) / (list.length - 1);
      trackYLookup.set(`${gi}:${item.edgeSlot}:${item.kind}`, ty);
    });
  }

  resolvedEdges.forEach((slot, edgeSlot) => {
    const { edge, idx, src, dst, srcSide, dstSide, sameLayer } = slot;
    let points;
    let labelPos;

    if (sameLayer) {
      const layer = layerBoxes[src.layerIndex];
      const sameRow = Math.abs(src.cy - dst.cy) < 0.12;
      const horizontalClear = sameRow && !layer.nodes.some((other) => (
        other !== src && other !== dst
        && other.y < Math.max(src.cy, dst.cy) + 0.05 && other.y + other.h > Math.min(src.cy, dst.cy) - 0.05
        && other.cx > Math.min(src.cx, dst.cx) && other.cx < Math.max(src.cx, dst.cx)
      ));
      if (horizontalClear) {
        const leftToRight = src.cx <= dst.cx;
        const x1 = leftToRight ? src.x + src.w : src.x;
        const x2 = leftToRight ? dst.x : dst.x + dst.w;
        const y = (src.cy + dst.cy) / 2;
        points = [{ x: x1, y }, { x: x2, y }];
        const pillW = estimateEdgePillW(edge.label, true);
        if (edge.label && Math.abs(x2 - x1) < pillW + 0.08 && layer) {
          const labelY = src.layerIndex > 0
            ? interLayerGapBounds(src.layerIndex - 1).mid
            : (src.layerIndex < layerBoxes.length - 1 ? interLayerGapBounds(src.layerIndex).mid : layer.y - 0.14);
          labelPos = { x: (x1 + x2) / 2, y: labelY };
        } else {
          labelPos = { x: (x1 + x2) / 2, y: y - 0.17 };
        }
      } else {
        const useTopGap = src.layerIndex > 0;
        const gapBounds = useTopGap
          ? interLayerGapBounds(src.layerIndex - 1)
          : interLayerGapBounds(src.layerIndex);
        const offset = (channelUse % 2) * Math.min(0.05, gapBounds.h * 0.22);
        channelUse += 1;
        const channelY = useTopGap ? gapBounds.mid - offset : gapBounds.mid + offset;
        const exitY = useTopGap ? src.y : src.y + src.h;
        const enterY = useTopGap ? dst.y : dst.y + dst.h;
        points = [
          { x: src.cx, y: exitY },
          { x: src.cx, y: channelY },
          { x: dst.cx, y: channelY },
          { x: dst.cx, y: enterY }
        ];
        labelPos = { x: (src.cx + dst.cx) / 2, y: channelY };
      }
    } else if (srcSide || dstSide) {
      const isRightSide = (srcSide || dstSide) === 'right';
      const isSrcSb = Boolean(srcSide);
      const mainNode = isSrcSb ? dst : src;
      const sbNode = isSrcSb ? src : dst;
      const sbAttachY = isSrcSb ? slot.srcY : slot.dstY;
      const layer = typeof mainNode.layerIndex === 'number' ? layerBoxes[mainNode.layerIndex] : null;
      const hasBlockingNode = Boolean(layer && !mainNode.isLayer && layer.nodes.some((other) => (
        other !== mainNode
        && Math.abs(other.cy - mainNode.cy) < (mainNode.h + other.h) * 0.45
        && (isRightSide ? other.x > mainNode.x + mainNode.w - 0.02 : other.x + other.w < mainNode.x + 0.02)
      )));
      const gutterX = isRightSide
        ? mainX + mainW + rightSidebarGap * 0.50
        : mainX - leftSidebarGap * 0.50;
      const sbEdgeX = isRightSide ? sbNode.x : sbNode.x + sbNode.w;

      if (!hasBlockingNode) {
        const mainEdgeX = isRightSide ? mainNode.x + mainNode.w : mainNode.x;
        const rawPts = Math.abs(mainNode.cy - sbAttachY) < 0.08
          ? [{ x: mainEdgeX, y: sbAttachY }, { x: sbEdgeX, y: sbAttachY }]
          : [
              { x: mainEdgeX, y: mainNode.cy },
              { x: gutterX, y: mainNode.cy },
              { x: gutterX, y: sbAttachY },
              { x: sbEdgeX, y: sbAttachY }
            ];
        points = isSrcSb ? rawPts.reverse() : rawPts;
        labelPos = { x: gutterX, y: (mainNode.cy + sbAttachY) / 2 - (Math.abs(mainNode.cy - sbAttachY) < 0.08 ? 0.16 : 0) };
      } else {
        const useBottomGap = mainNode.layerIndex < layerBoxes.length - 1;
        const gapBounds = useBottomGap
          ? interLayerGapBounds(mainNode.layerIndex)
          : interLayerGapBounds(mainNode.layerIndex - 1);
        const channelY = gapBounds.mid;
        const exitY = useBottomGap ? mainNode.y + mainNode.h : mainNode.y;
        const rawPts = [
          { x: mainNode.cx, y: exitY },
          { x: mainNode.cx, y: channelY },
          { x: gutterX, y: channelY },
          { x: gutterX, y: sbAttachY },
          { x: sbEdgeX, y: sbAttachY }
        ];
        points = isSrcSb ? rawPts.reverse() : rawPts;
        labelPos = { x: (mainNode.cx + gutterX) / 2, y: channelY };
      }
    } else {
      const goingDown = src.cy < dst.cy;
      const y1 = goingDown ? src.y + src.h : src.y;
      const y2 = goingDown ? dst.y : dst.y + dst.h;
      const x1 = slot.srcX;
      const x2 = slot.dstX;
      const hasLayerIndices = typeof src.layerIndex === 'number' && typeof dst.layerIndex === 'number';
      const layerSpan = hasLayerIndices ? Math.abs(dst.layerIndex - src.layerIndex) : 1;

      if (hasLayerIndices && layerSpan > 1) {
        const exitGapIdx = goingDown ? src.layerIndex : src.layerIndex - 1;
        const enterGapIdx = goingDown ? dst.layerIndex - 1 : dst.layerIndex;
        const exitGapY = trackYLookup.get(`${exitGapIdx}:${edgeSlot}:skip-exit`) ?? interLayerGapBounds(exitGapIdx).mid;
        const enterGapY = trackYLookup.get(`${enterGapIdx}:${edgeSlot}:skip-enter`) ?? interLayerGapBounds(enterGapIdx).mid;
        const corridorX = slot.corridorX ?? pickSkipCorridorX(src, dst, Math.min(src.layerIndex, dst.layerIndex), Math.max(src.layerIndex, dst.layerIndex));
        points = [
          { x: x1, y: y1 },
          { x: x1, y: exitGapY },
          { x: corridorX, y: exitGapY },
          { x: corridorX, y: enterGapY },
          { x: x2, y: enterGapY },
          { x: x2, y: y2 }
        ];
        const exitSpan = Math.abs(corridorX - x1);
        const enterSpan = Math.abs(corridorX - x2);
        const exitMid = { x: (x1 + corridorX) / 2, y: exitGapY };
        const enterMid = { x: (x2 + corridorX) / 2, y: enterGapY };
        labelPos = enterSpan >= exitSpan ? enterMid : exitMid;
        slot.altLabelPositions = enterSpan >= exitSpan ? [exitMid] : [enterMid];
      } else {
        const gi = hasLayerIndices ? Math.min(src.layerIndex, dst.layerIndex) : 0;
        const gapBounds = hasLayerIndices ? interLayerGapBounds(gi) : { top: Math.min(y1, y2), bottom: Math.max(y1, y2), mid: (y1 + y2) / 2, h: Math.abs(y2 - y1) };
        if (Math.abs(x1 - x2) < 0.10) {
          const xm = (x1 + x2) / 2;
          points = [{ x: xm, y: y1 }, { x: xm, y: y2 }];
          const spanH = Math.abs(y2 - y1);
          const pillW = estimateEdgePillW(edge.label, true);
          if (spanH >= 0.34) {
            const ly = goingDown ? y1 + (spanH - 0.13) * 0.44 : y1 - (spanH - 0.13) * 0.44;
            labelPos = { x: xm, y: ly };
          } else if (edge.label) {
            const sideX = xm + pillW / 2 + 0.09;
            const maxX = mainX + mainW - pillW / 2 - 0.04;
            const lx = sideX <= maxX ? sideX : xm - pillW / 2 - 0.09;
            labelPos = { x: lx, y: gapBounds.mid };
          } else {
            labelPos = { x: xm, y: gapBounds.mid };
          }
        } else {
          const trackY = trackYLookup.get(`${gi}:${edgeSlot}:adj`) ?? gapBounds.mid;
          points = [
            { x: x1, y: y1 },
            { x: x1, y: trackY },
            { x: x2, y: trackY },
            { x: x2, y: y2 }
          ];
          labelPos = { x: (x1 + x2) / 2, y: trackY };
        }
      }
    }

    edges.push({ ...edge, index: idx, points, labelPos, altLabelPositions: slot.altLabelPositions || [] });
  });

  // Collect all leaf node rects so edge label pills never collide with nodes OR with each other
  const allNodeRects = [];
  for (const layer of layerBoxes) {
    for (const node of layer.nodes) allNodeRects.push(node);
  }
  if (sidebarBox) {
    for (const item of sidebarBox.items) allNodeRects.push(item);
  }
  if (leftSidebarBox) {
    for (const item of leftSidebarBox.items) allNodeRects.push(item);
  }

  const placedLabelRects = [];
  for (const edge of edges) {
    if (!edge.label || !edge.labelPos) continue;
    const pillW = estimateEdgePillW(edge.label, true);
    const pillH = 0.20;
    let lx = edge.labelPos.x;
    let ly = edge.labelPos.y;
    const collidesLabel = (cx, cy) => placedLabelRects.some((r) => (
      Math.abs(cx - r.cx) < (pillW + r.w) / 2 + 0.07
      && Math.abs(cy - r.cy) < (pillH + r.h) / 2 + 0.03
    ));
    const collidesNode = (cx, cy) => allNodeRects.some((n) => (
      cx + pillW / 2 > n.x + 0.02 && cx - pillW / 2 < n.x + n.w - 0.02
      && cy + pillH / 2 > n.y + 0.02 && cy - pillH / 2 < n.y + n.h - 0.02
    ));
    const isNearOwnEdge = (cx, cy) => pointToPolylineDist(cx, cy, edge.points) <= Math.max(0.32, pillW * 0.55);

    if (collidesLabel(lx, ly) || collidesNode(lx, ly)) {
      let resolved = false;
      // First try alternate segments on the SAME edge (e.g. enterGapY vs exitGapY on skip-layer edges)
      for (const alt of edge.altLabelPositions || []) {
        if (!collidesLabel(alt.x, alt.y) && !collidesNode(alt.x, alt.y)) {
          lx = alt.x;
          ly = alt.y;
          resolved = true;
          break;
        }
      }
      if (!resolved) {
        const step = pillW * 0.55 + 0.14;
        const minBound = mainX + labelColW + pillW / 2 + 0.04;
        const maxBound = mainX + mainW - pillW / 2 - 0.04;
        for (const delta of [step, -step, step * 1.6, -step * 1.6]) {
          const candidateX = Math.max(minBound, Math.min(maxBound, lx + delta));
          if (!collidesLabel(candidateX, ly) && !collidesNode(candidateX, ly) && isNearOwnEdge(candidateX, ly)) {
            lx = candidateX;
            resolved = true;
            break;
          }
        }
      }
    }
    edge.labelPos = { x: lx, y: ly };
    placedLabelRects.push({ cx: lx, cy: ly, w: pillW, h: pillH });
  }

  // Subtle balanced tier-flow connectors when no explicit edges are supplied
  const autoTierArrows = [];
  const flowDir = String(slide.flowDirection || 'down').toLowerCase();
  if (edges.length === 0 && layerBoxes.length >= 2 && flowDir !== 'none') {
    for (let i = 0; i < layerBoxes.length - 1; i += 1) {
      const upper = layerBoxes[i];
      const lower = layerBoxes[i + 1];
      const innerStart = upper.x + upper.labelW + 0.14;
      const innerSpan = upper.w - upper.labelW - 0.24;
      const yTop = upper.y + upper.h + 0.025;
      const yBot = lower.y - 0.025;
      const anchors = innerSpan >= 6.4 ? [0.22, 0.50, 0.78] : [0.30, 0.70];
      for (const frac of anchors) {
        const ax = innerStart + innerSpan * frac;
        const pts = flowDir === 'up'
          ? [{ x: ax, y: yBot }, { x: ax, y: yTop }]
          : [{ x: ax, y: yTop }, { x: ax, y: yBot }];
        autoTierArrows.push({
          points: pts,
          bidirectional: flowDir === 'bidirectional'
        });
      }
    }
  }

  return {
    layerBoxes,
    leftSidebarBox,
    sidebarBox,
    edges,
    autoTierArrows,
    legendBox: hasLegend ? { x: totalX, y: topY, w: totalW, h: legendH } : null,
    calloutBox: hasCallout ? { x: totalX, y: diagramTopY + diagramH + calloutGap, w: totalW, h: calloutH } : null
  };
}

const renderArchNodePptx = (slideObj, node, theme, deck, layerIdx, nodeBox, isCorporateDiagram) => {
  const cjk = fontCjkOf(theme);
  const latin = fontLatinOf(theme);
  const nodeTone = resolveDiagramTone(node.tone, theme, layerIdx);
  const kindCat = archKindCategory(node.kind);
  const inGroup = Boolean(node.inGroup);

  const nodeFill = node.emphasis
    ? nodeTone.fill
    : (kindCat === 'ai'
      ? (theme.isDark ? mixHex(theme.surfaceAlt, nodeTone.stroke, 0.18) : mixHex('FFFFFF', nodeTone.fill, 0.65))
      : (inGroup
        ? (theme.isDark ? theme.surfaceAlt : 'F8FAFC')
        : (isCorporateDiagram && !theme.isDark ? 'FFFFFF' : theme.surfaceAlt)));
  const nodeBorderColor = node.emphasis
    ? nodeTone.stroke
    : (kindCat === 'external'
      ? nodeTone.stroke
      : (isCorporateDiagram ? theme.border : mixHex(theme.border, nodeTone.stroke, 0.45)));
  const borderWidth = node.emphasis ? 1.4 : (kindCat === 'external' ? 1.0 : (isCorporateDiagram ? 0.85 : 1.0));

  slideObj.addShape(nodeBox.shape, {
    x: node.x, y: node.y, w: node.w, h: node.h,
    ...nodeBox.extra,
    fill: { color: nodeFill },
    line: {
      color: nodeBorderColor,
      width: borderWidth,
      ...(kindCat === 'external' ? { dashType: 'dash' } : {})
    }
  });

  const inset = nodeBox.shape === 'rect' ? 0 : 0.02;
  if (inGroup) {
    slideObj.addShape('rect', {
      x: node.x, y: node.y + 0.03, w: 0.04, h: Math.max(0.14, node.h - 0.06),
      fill: { color: nodeTone.stroke }, line: { type: 'none' }
    });
  } else if (kindCat === 'store') {
    const capH = Math.min(0.085, node.h * 0.16);
    slideObj.addShape('rect', {
      x: node.x + inset, y: node.y, w: node.w - inset * 2, h: capH,
      fill: { color: nodeTone.fill }, line: { type: 'none' }
    });
    slideObj.addShape('rect', {
      x: node.x + inset, y: node.y, w: node.w - inset * 2, h: 0.03,
      fill: { color: nodeTone.stroke }, line: { type: 'none' }
    });
    slideObj.addShape('rect', {
      x: node.x + inset, y: node.y + capH, w: node.w - inset * 2, h: 0.014,
      fill: { color: nodeTone.stroke }, line: { type: 'none' }
    });
  } else if (kindCat === 'queue') {
    slideObj.addShape('rect', {
      x: node.x, y: node.y + 0.03, w: 0.045, h: Math.max(0.14, node.h - 0.06),
      fill: { color: nodeTone.stroke }, line: { type: 'none' }
    });
    slideObj.addShape('rect', {
      x: node.x + node.w - 0.045, y: node.y + 0.03, w: 0.045, h: Math.max(0.14, node.h - 0.06),
      fill: { color: nodeTone.stroke }, line: { type: 'none' }
    });
  } else if (kindCat === 'gateway') {
    slideObj.addShape('rect', {
      x: node.x + inset, y: node.y, w: node.w - inset * 2, h: 0.045,
      fill: { color: nodeTone.stroke }, line: { type: 'none' }
    });
    slideObj.addShape('rect', {
      x: node.x + inset + 0.04, y: node.y + 0.062, w: Math.max(0.2, node.w - inset * 2 - 0.08), h: 0.015,
      fill: { color: mixHex(nodeTone.stroke, theme.bg, 0.45) }, line: { type: 'none' }
    });
  } else if (kindCat === 'client') {
    slideObj.addShape('rect', {
      x: node.x + inset, y: node.y, w: node.w - inset * 2, h: Math.min(0.065, node.h * 0.12),
      fill: { color: mixHex(nodeTone.stroke, theme.bg, 0.72) }, line: { type: 'none' }
    });
    slideObj.addShape('rect', {
      x: node.x + inset, y: node.y, w: node.w - inset * 2, h: 0.025,
      fill: { color: nodeTone.stroke }, line: { type: 'none' }
    });
  } else if (kindCat !== 'external') {
    slideObj.addShape('rect', {
      x: node.x + inset, y: node.y, w: node.w - inset * 2, h: isCorporateDiagram ? 0.032 : 0.045,
      fill: { color: nodeTone.stroke }, line: { type: 'none' }
    });
  }

  const compactNode = node.h < 0.62;
  const veryCompactNode = node.h < 0.46;
  const statusTone = resolveStatusTone(node.status, theme);
  const kindBadge = ARCH_KIND_BADGE[String(node.kind || '').toLowerCase()] || '';
  const showTopMetaRow = node.h >= 0.72 && (Boolean(node.status) || Boolean(node.tag) || Boolean(kindBadge));
  const showInlineStatus = !showTopMetaRow && Boolean(node.status) && node.w >= 1.35 && node.h >= 0.40;

  const padTop = kindCat === 'store'
    ? Math.max(0.09, Math.min(0.14, node.h * 0.20))
    : (veryCompactNode ? 0.03 : (compactNode ? 0.05 : 0.075));
  const padBottom = veryCompactNode ? 0.025 : (compactNode ? 0.04 : 0.055);
  let cursorY = node.y + padTop;

  if (showTopMetaRow) {
    const metaH = 0.17;
    if (node.status && statusTone) {
      const stW = Math.min(node.w - 0.16, Math.max(0.36, visualUnits(node.status) * 0.105 + 0.16));
      const stX = inGroup ? node.x + node.w - stW - 0.07 : node.x + (node.w - stW) / 2;
      slideObj.addShape('roundRect', {
        x: stX, y: cursorY, w: stW, h: metaH, rectRadius: 0.08,
        fill: { color: statusTone.stroke }, line: { type: 'none' }
      });
      slideObj.addText(node.status, {
        x: stX + 0.02, y: cursorY, w: stW - 0.04, h: metaH,
        fontFace: cjk, fontSize: 6.8, bold: true, color: onColorFor(statusTone.stroke), align: 'center', valign: 'middle', margin: 0
      });
      if (kindBadge && !inGroup && node.w >= 1.75) {
        slideObj.addText(kindBadge, {
          x: node.x + 0.08, y: cursorY, w: 0.34, h: metaH,
          fontFace: latin, fontSize: 6.8, bold: true, color: nodeTone.badge, align: 'left', valign: 'middle', margin: 0
        });
      }
    } else if (node.tag || kindBadge) {
      const badgeText = (node.tag || kindBadge).toUpperCase();
      slideObj.addText(badgeText, {
        x: node.x + 0.08, y: cursorY, w: node.w - 0.16, h: metaH,
        fontFace: latin, fontSize: 7.2, bold: true, color: nodeTone.badge, align: inGroup ? 'left' : 'center', valign: 'middle', margin: 0
      });
    }
    cursorY += metaH + 0.02;
  }

  const hasDetail = Boolean(node.detail) && node.h >= 0.38;
  const availNodeH = Math.max(0.18, node.y + node.h - cursorY - padBottom);
  const titleH = hasDetail ? Math.min(compactNode ? 0.22 : 0.32, availNodeH * 0.52) : availNodeH;
  const nodeTitleSize = veryCompactNode
    ? (node.w < 1.35 ? 7.8 : (node.w < 1.8 ? 8.5 : 9.2))
    : (compactNode
      ? (node.w < 1.35 ? 8.6 : (node.w < 1.8 ? 9.5 : 10.4))
      : (node.w < 1.5 ? 9.8 : (node.w < 1.9 ? 10.5 : 11.5)));
  const nodeDetailSize = veryCompactNode
    ? (node.w < 1.5 ? 6.8 : 7.4)
    : (compactNode ? (node.w < 1.6 ? 7.5 : 8.2) : (node.w < 1.7 ? 8.2 : 9.0));

  const padL = inGroup ? 0.10 : 0.08;
  const statusReserveR = showInlineStatus ? Math.min(0.50, Math.max(0.36, visualUnits(node.status) * 0.095 + 0.14)) : 0;
  const titleW = Math.max(0.4, node.w - padL - 0.08 - statusReserveR);
  slideObj.addText(node.label, {
    x: node.x + padL, y: cursorY, w: titleW, h: Math.max(0.16, titleH),
    fontFace: cjk, fontSize: nodeTitleSize, bold: true, color: theme.title,
    align: inGroup || showInlineStatus ? 'left' : 'center',
    valign: hasDetail ? 'bottom' : 'middle',
    margin: 0
  });
  if (showInlineStatus && statusTone) {
    const stH = 0.15;
    const stW = Math.max(0.32, statusReserveR - 0.04);
    const stX = node.x + node.w - stW - 0.06;
    const stY = cursorY + Math.max(0, (titleH - stH) / 2);
    slideObj.addShape('roundRect', {
      x: stX, y: stY, w: stW, h: stH, rectRadius: 0.07,
      fill: { color: statusTone.stroke }, line: { type: 'none' }
    });
    slideObj.addText(node.status, {
      x: stX + 0.01, y: stY, w: stW - 0.02, h: stH,
      fontFace: cjk, fontSize: 6.4, bold: true, color: onColorFor(statusTone.stroke), align: 'center', valign: 'middle', margin: 0
    });
  }
  if (hasDetail) {
    slideObj.addText(node.detail, {
      x: node.x + padL,
      y: cursorY + titleH + (compactNode ? 0.01 : 0.02),
      w: node.w - padL - 0.08,
      h: Math.max(0.14, node.y + node.h - cursorY - titleH - padBottom - (compactNode ? 0.01 : 0.02)),
      fontFace: cjk, fontSize: nodeDetailSize, color: theme.muted,
      align: inGroup ? 'left' : 'center', valign: 'top', margin: 0
    });
  }
};

const renderArchSidebarPptx = (slideObj, sb, theme, sbBox, itemBox, isCorporateDiagram) => {
  const cjk = fontCjkOf(theme);
  const sbTone = resolveDiagramTone(sb.tone || (isCorporateDiagram ? 'secondary' : 'amber'), theme, 3);
  const headerH = sb.headerH || 0.42;
  const sbFill = theme.isDark ? mixHex(theme.surface, sbTone.stroke, 0.10) : mixHex('FFFFFF', sbTone.fill, 0.55);

  slideObj.addShape(sbBox.shape, {
    x: sb.x, y: sb.y, w: sb.w, h: sb.h, ...sbBox.extra,
    fill: { color: sbFill },
    line: { color: mixHex(theme.border, sbTone.stroke, 0.45), width: 1.0, dashType: 'dash' }
  });
  slideObj.addShape('rect', {
    x: sb.x + 0.01, y: sb.y + 0.01, w: sb.w - 0.02, h: headerH,
    fill: { color: theme.isDark ? mixHex(theme.surfaceAlt, sbTone.stroke, 0.28) : sbTone.fill },
    line: { type: 'none' }
  });
  slideObj.addShape('rect', {
    x: sb.x + 0.01, y: sb.y + 0.01, w: sb.w - 0.02, h: 0.04,
    fill: { color: sbTone.stroke }, line: { type: 'none' }
  });
  slideObj.addShape('rect', {
    x: sb.x + 0.01, y: sb.y + headerH, w: sb.w - 0.02, h: 0.012,
    fill: { color: mixHex(theme.border, sbTone.stroke, 0.35) }, line: { type: 'none' }
  });
  slideObj.addText(sb.title, {
    x: sb.x + 0.10, y: sb.y + 0.05, w: sb.w - 0.20, h: headerH - 0.06,
    fontFace: cjk, fontSize: sb.w < 2.0 ? 10.5 : 11.5, bold: true, color: sbTone.badge,
    align: 'center', valign: 'middle', margin: 0
  });

  for (const item of sb.items) {
    const itemTone = item.tone ? resolveDiagramTone(item.tone, theme, 3) : sbTone;
    slideObj.addShape(itemBox.shape, {
      x: item.x, y: item.y, w: item.w, h: item.h, ...itemBox.extra,
      fill: { color: item.emphasis ? itemTone.fill : (isCorporateDiagram && !theme.isDark ? 'FFFFFF' : theme.surface) },
      line: { color: item.emphasis ? itemTone.stroke : theme.border, width: item.emphasis ? 1.2 : 0.85 }
    });
    slideObj.addShape('rect', {
      x: item.x, y: item.y + 0.03, w: 0.04, h: Math.max(0.14, item.h - 0.06),
      fill: { color: itemTone.stroke }, line: { type: 'none' }
    });
    const compactItem = item.h < 0.62;
    const hasDetail = Boolean(item.detail);
    const titleH = hasDetail ? item.h * 0.48 : item.h - 0.10;
    slideObj.addText(item.label, {
      x: item.x + 0.11, y: item.y + 0.05, w: item.w - 0.18, h: titleH,
      fontFace: cjk, fontSize: compactItem ? 9.2 : (sb.w < 2.0 ? 9.8 : 10.5), bold: true, color: theme.title,
      align: 'left', valign: hasDetail ? 'bottom' : 'middle', margin: 0
    });
    if (hasDetail) {
      slideObj.addText(item.detail, {
        x: item.x + 0.11, y: item.y + 0.05 + titleH + 0.01, w: item.w - 0.18, h: Math.max(0.16, item.h - titleH - 0.10),
        fontFace: cjk, fontSize: compactItem ? 7.8 : 8.5, color: theme.muted,
        align: 'left', valign: 'top', margin: 0
      });
    }
  }
};

export function renderArchitectureToPptx(slideObj, slide, deck, topY, contentH, opts = {}) {
  const { theme } = deck;
  const embedded = Boolean(opts?.embedded);
  const layout = computeArchitectureLayout(slide, topY, contentH, opts);
  const areaX = Number.isFinite(opts?.areaX) ? opts.areaX : 0.72;
  const areaW = Number.isFinite(opts?.areaW) ? opts.areaW : 11.88;
  const labelBounds = embedded ? { minX: areaX + 0.02, maxX: areaX + areaW - 0.02, minY: topY, maxY: topY + contentH } : null;
  const cjk = fontCjkOf(theme);
  const latin = fontLatinOf(theme);
  const layerBox = diagramBoxShape(deck, 0.05);
  const groupBoxShape = diagramBoxShape(deck, 0.05);
  const nodeBox = diagramBoxShape(deck, 0.06);
  const sbBox = diagramBoxShape(deck, 0.06);
  const itemBox = diagramBoxShape(deck, 0.05);
  const isCorporateDiagram = Boolean(theme.diagramTones);

  // 0. Optional Legend Strip
  if (layout.legendBox && Array.isArray(slide.legend) && slide.legend.length > 0) {
    const lb = layout.legendBox;
    const items = slide.legend.map((entry) => ({
      ...entry,
      w: Math.min(2.0, Math.max(0.75, visualUnits(entry.label) * 0.11 + 0.34))
    }));
    const gap = 0.14;
    const totalLegW = items.reduce((acc, it) => acc + it.w, 0) + gap * Math.max(0, items.length - 1);
    let lx = lb.x + lb.w - totalLegW;
    for (const item of items) {
      const tone = resolveDiagramTone(item.tone || 'accent', theme, 0);
      if (item.style === 'dashed') {
        addPptxSegment(slideObj, lx, lb.y + lb.h / 2, lx + 0.22, lb.y + lb.h / 2, { color: tone.stroke, width: 1.5, dashType: 'dash', endArrow: true });
      } else {
        slideObj.addShape('roundRect', {
          x: lx, y: lb.y + (lb.h - 0.13) / 2, w: 0.16, h: 0.13, rectRadius: 0.03,
          fill: { color: tone.stroke }, line: { type: 'none' }
        });
      }
      slideObj.addText(item.label, {
        x: lx + (item.style === 'dashed' ? 0.25 : 0.20), y: lb.y, w: item.w - 0.22, h: lb.h,
        fontFace: cjk, fontSize: 8.5, bold: true, color: theme.muted, align: 'left', valign: 'middle', margin: 0
      });
      lx += item.w + gap;
    }
  }

  // 1. Layer containers + flush left tier header + domain groups or nodes
  for (const layer of layout.layerBoxes) {
    const tone = resolveDiagramTone(layer.tone, theme, layer.layerIndex);
    const layerBg = theme.isDark
      ? mixHex(theme.surface, tone.stroke, 0.08)
      : mixHex('FFFFFF', tone.fill, 0.42);
    const layerBorder = mixHex(theme.border, tone.stroke, 0.22);

    slideObj.addShape(layerBox.shape, {
      x: layer.x, y: layer.y, w: layer.w, h: layer.h, ...layerBox.extra,
      fill: { color: layerBg },
      line: { color: layerBorder, width: 0.9 }
    });

    const headerFill = theme.isDark ? mixHex(theme.surfaceAlt, tone.stroke, 0.24) : tone.fill;
    slideObj.addShape('rect', {
      x: layer.x + 0.01, y: layer.y + 0.01, w: layer.labelW - 0.01, h: Math.max(0.20, layer.h - 0.02),
      fill: { color: headerFill }, line: { type: 'none' }
    });
    slideObj.addShape('rect', {
      x: layer.x, y: layer.y + 0.01, w: 0.065, h: Math.max(0.20, layer.h - 0.02),
      fill: { color: tone.stroke }, line: { type: 'none' }
    });
    slideObj.addShape('rect', {
      x: layer.x + layer.labelW, y: layer.y + 0.01, w: 0.012, h: Math.max(0.20, layer.h - 0.02),
      fill: { color: mixHex(theme.border, tone.stroke, 0.35) }, line: { type: 'none' }
    });

    const hasBadge = Boolean(layer.badge) && layer.h >= 0.56;
    const hasSub = Boolean(layer.subtitle) && layer.h >= 0.90;
    const textX = layer.x + 0.14;
    const textW = layer.labelW - 0.22;
    let curLabelY = layer.y + (layer.h < 0.72 ? 0.05 : 0.10);

    if (hasBadge) {
      const badgeW = Math.min(textW, Math.max(0.36, visualUnits(layer.badge) * 0.105 + 0.18));
      const badgeH = layer.h < 0.78 ? 0.16 : 0.19;
      slideObj.addShape('roundRect', {
        x: textX, y: curLabelY, w: badgeW, h: badgeH, rectRadius: 0.06,
        fill: { color: tone.stroke }, line: { type: 'none' }
      });
      slideObj.addText(layer.badge.toUpperCase(), {
        x: textX + 0.02, y: curLabelY, w: badgeW - 0.04, h: badgeH,
        fontFace: latin, fontSize: layer.h < 0.78 ? 6.8 : 7.5, bold: true, color: onColorFor(tone.stroke),
        align: 'center', valign: 'middle', margin: 0
      });
      curLabelY += badgeH + 0.04;
    }

    const titleUnits = visualUnits(layer.title);
    const layerTitleSize = layer.h < 0.56
      ? 9.0
      : (layer.h < 0.78 || titleUnits > 10.5 ? 10.0 : (layer.h < 1.05 || titleUnits > 8.5 ? 11.0 : 12.0));
    const remLabelH = Math.max(0.20, layer.y + layer.h - curLabelY - (layer.h < 0.72 ? 0.05 : 0.08));
    const titleH = hasSub ? Math.min(0.42, remLabelH * 0.58) : remLabelH;
    slideObj.addText(layer.title, {
      x: textX, y: curLabelY, w: textW, h: titleH,
      fontFace: cjk, fontSize: layerTitleSize, bold: true, color: theme.title,
      valign: hasBadge || hasSub ? 'top' : 'middle', margin: 0
    });
    if (hasSub) {
      slideObj.addText(layer.subtitle, {
        x: textX, y: curLabelY + titleH + 0.02, w: textW, h: Math.max(0.18, remLabelH - titleH - 0.02),
        fontFace: cjk, fontSize: 8.0, color: theme.muted, valign: 'top', margin: 0
      });
    }

    if (layer.groups.length > 0) {
      for (const group of layer.groups) {
        const gTone = resolveDiagramTone(group.tone, theme, layer.layerIndex);
        const gHeaderH = group.headerH || 0.26;
        slideObj.addShape(groupBoxShape.shape, {
          x: group.x, y: group.y, w: group.w, h: group.h, ...groupBoxShape.extra,
          fill: { color: theme.isDark ? theme.surface : 'FFFFFF' },
          line: { color: group.emphasis ? gTone.stroke : mixHex(theme.border, gTone.stroke, 0.35), width: group.emphasis ? 1.25 : 0.9 }
        });
        slideObj.addShape('rect', {
          x: group.x + 0.01, y: group.y + 0.01, w: group.w - 0.02, h: gHeaderH,
          fill: { color: theme.isDark ? mixHex(theme.surfaceAlt, gTone.stroke, 0.24) : gTone.fill },
          line: { type: 'none' }
        });
        slideObj.addShape('rect', {
          x: group.x + 0.01, y: group.y + 0.01, w: 0.045, h: gHeaderH,
          fill: { color: gTone.stroke }, line: { type: 'none' }
        });
        slideObj.addShape('rect', {
          x: group.x + 0.01, y: group.y + gHeaderH, w: group.w - 0.02, h: 0.01,
          fill: { color: mixHex(theme.border, gTone.stroke, 0.28) }, line: { type: 'none' }
        });
        const badgeW = group.badge ? Math.min(0.85, Math.max(0.36, visualUnits(group.badge) * 0.095 + 0.14)) : 0;
        slideObj.addText(group.title, {
          x: group.x + 0.10, y: group.y + 0.02, w: group.w - 0.16 - badgeW, h: gHeaderH - 0.02,
          fontFace: cjk, fontSize: group.w < 2.0 ? 8.8 : 9.6, bold: true, color: gTone.badge,
          align: 'left', valign: 'middle', margin: 0
        });
        if (group.badge) {
          slideObj.addText(group.badge, {
            x: group.x + group.w - badgeW - 0.05, y: group.y + 0.02, w: badgeW, h: gHeaderH - 0.02,
            fontFace: latin, fontSize: 7.2, bold: true, color: theme.muted,
            align: 'right', valign: 'middle', margin: 0
          });
        }
        for (const node of group.nodes) {
          renderArchNodePptx(slideObj, node, theme, deck, layer.layerIndex, nodeBox, isCorporateDiagram);
        }
      }
    } else {
      for (const node of layer.nodes) {
        renderArchNodePptx(slideObj, node, theme, deck, layer.layerIndex, nodeBox, isCorporateDiagram);
      }
    }
  }

  // 3. Optional left & right cross-cutting sidebars
  if (layout.leftSidebarBox) {
    renderArchSidebarPptx(slideObj, layout.leftSidebarBox, theme, sbBox, itemBox, isCorporateDiagram);
  }
  if (layout.sidebarBox) {
    renderArchSidebarPptx(slideObj, layout.sidebarBox, theme, sbBox, itemBox, isCorporateDiagram);
  }

  // 4. Explicit edges or refined auto tier arrows
  const defaultEdgeColor = defaultEdgeColorOf(theme);
  for (const edge of layout.edges) {
    const edgeTone = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdgeColor;
    addPptxPolyline(slideObj, edge.points, {
      color: edgeTone,
      width: 1.5,
      dashType: edge.style === 'dashed' ? 'dash' : 'solid',
      bidirectional: Boolean(edge.bidirectional)
    });
  }
  const autoArrowColor = mixHex(defaultEdgeColor, theme.bg, theme.isDark ? 0.20 : 0.28);
  for (const arrow of layout.autoTierArrows) {
    addPptxPolyline(slideObj, arrow.points, {
      color: autoArrowColor,
      width: 1.4,
      bidirectional: Boolean(arrow.bidirectional)
    });
  }
  for (const edge of layout.edges) {
    if (!edge.label) continue;
    const edgeTone = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdgeColor;
    addPptxEdgeLabel(slideObj, theme, { x: edge.labelPos.x, y: edge.labelPos.y, text: edge.label, color: edgeTone, compact: true, bounds: labelBounds });
  }

  // 5. Optional bottom callout strip
  if (layout.calloutBox) {
    renderDiagramCalloutPptx(slideObj, layout.calloutBox, slide.callout, theme, itemBox);
  }
}

const renderArchNodeHtml = (node, theme, layerIdx, isCorporateDiagram, box) => {
  const nodeTone = resolveDiagramTone(node.tone, theme, layerIdx);
  const kindCat = archKindCategory(node.kind);
  const inGroup = Boolean(node.inGroup);
  const radius = isCorporateDiagram ? '4px' : '7px';
  const nodeBg = node.emphasis
    ? nodeTone.fill
    : (kindCat === 'ai'
      ? (theme.isDark ? mixHex(theme.surfaceAlt, nodeTone.stroke, 0.18) : mixHex('FFFFFF', nodeTone.fill, 0.65))
      : (inGroup
        ? (theme.isDark ? theme.surfaceAlt : 'F8FAFC')
        : (isCorporateDiagram && !theme.isDark ? 'FFFFFF' : theme.surfaceAlt)));
  const nodeBorderColor = node.emphasis
    ? nodeTone.stroke
    : (kindCat === 'external'
      ? nodeTone.stroke
      : (isCorporateDiagram ? theme.border : mixHex(theme.border, nodeTone.stroke, 0.45)));
  const borderW = node.emphasis ? 1.6 : (kindCat === 'external' ? 1.3 : 1);
  const borderStyle = kindCat === 'external' ? 'dashed' : 'solid';

  let motifStyle = '';
  let capHtml = '';
  if (inGroup) {
    motifStyle = `border-left:3.5px solid ${hexCss(nodeTone.stroke)};`;
  } else if (kindCat === 'store') {
    motifStyle = `border-top:3px solid ${hexCss(nodeTone.stroke)};`;
    capHtml = `<div style="position:absolute;left:0;right:0;top:0;height:6px;background:${hexCss(nodeTone.fill)};border-bottom:1.2px solid ${hexCss(nodeTone.stroke)};pointer-events:none;"></div>`;
  } else if (kindCat === 'queue') {
    motifStyle = `border-left:4px solid ${hexCss(nodeTone.stroke)};border-right:4px solid ${hexCss(nodeTone.stroke)};`;
  } else if (kindCat === 'gateway') {
    motifStyle = `border-top:4px solid ${hexCss(nodeTone.stroke)};box-shadow:inset 0 2px 0 0 ${hexCss(mixHex(nodeTone.stroke, theme.bg, 0.55))};`;
  } else if (kindCat === 'client') {
    motifStyle = `border-top:2.5px solid ${hexCss(nodeTone.stroke)};`;
    capHtml = `<div style="position:absolute;left:0;right:0;top:0;height:5px;background:${hexCss(mixHex(nodeTone.stroke, theme.bg, 0.72))};pointer-events:none;"></div>`;
  } else if (kindCat !== 'external') {
    motifStyle = `border-top:${isCorporateDiagram ? 3 : 4}px solid ${hexCss(nodeTone.stroke)};`;
  }

  const compactNode = node.h < 0.62;
  const veryCompactNode = node.h < 0.46;
  const statusTone = resolveStatusTone(node.status, theme);
  const kindBadge = ARCH_KIND_BADGE[String(node.kind || '').toLowerCase()] || '';
  const showTopMetaRow = node.h >= 0.72 && (Boolean(node.status) || Boolean(node.tag) || Boolean(kindBadge));
  const showInlineStatus = !showTopMetaRow && Boolean(node.status) && node.w >= 1.35 && node.h >= 0.40;
  const hasDetail = Boolean(node.detail) && node.h >= 0.38;

  const padTopPx = kindCat === 'store' ? 8 : (veryCompactNode ? 2 : (compactNode ? 4 : 6));
  const padSidePx = inGroup ? 8 : (veryCompactNode ? 5 : 8);
  const alignCss = inGroup ? 'align-items:flex-start;text-align:left;' : 'align-items:center;text-align:center;';

  const titleFontPx = veryCompactNode
    ? (node.w < 1.35 ? 10.5 : (node.w < 1.8 ? 11.2 : 12))
    : (compactNode
      ? (node.w < 1.35 ? 11.5 : (node.w < 1.8 ? 12.5 : 13.5))
      : (node.w < 1.5 ? 13 : (node.w < 1.9 ? 13.8 : 14.8)));
  const detailFontPx = veryCompactNode
    ? (node.w < 1.5 ? 9 : 9.8)
    : (compactNode ? (node.w < 1.6 ? 10 : 10.8) : (node.w < 1.7 ? 10.8 : 11.6));

  let topMetaHtml = '';
  if (showTopMetaRow) {
    const statusPillHtml = node.status && statusTone
      ? `<span class="diag-status-pill" style="background:${hexCss(statusTone.stroke)};color:${hexCss(onColorFor(statusTone.stroke))};">${escapeHtml(node.status)}</span>`
      : '';
    const badgeText = node.tag || (!node.status ? kindBadge : (node.w >= 1.75 && !inGroup ? kindBadge : ''));
    const kindTagHtml = badgeText
      ? `<span class="diag-kind-tag" style="color:${hexCss(nodeTone.badge)};">${escapeHtml(badgeText)}</span>`
      : '';
    if (statusPillHtml && kindTagHtml) {
      topMetaHtml = `<div class="diag-node-meta-row" style="justify-content:space-between;width:100%;">${kindTagHtml}${statusPillHtml}</div>`;
    } else {
      topMetaHtml = `<div class="diag-node-meta-row" style="justify-content:${inGroup ? 'flex-start' : 'center'};width:100%;">${statusPillHtml || kindTagHtml}</div>`;
    }
  }

  const titleRowHtml = showInlineStatus && statusTone
    ? `<div class="diag-node-title-row"><span class="diag-node-title" style="font-size:${titleFontPx}px;line-height:1.14;">${escapeHtml(node.label)}</span><span class="diag-status-pill sm" style="background:${hexCss(statusTone.stroke)};color:${hexCss(onColorFor(statusTone.stroke))};">${escapeHtml(node.status)}</span></div>`
    : `<div class="diag-node-title" style="font-size:${titleFontPx}px;line-height:1.15;">${escapeHtml(node.label)}</div>`;

  const detailHtml = hasDetail
    ? `<div class="diag-node-detail" style="font-size:${detailFontPx}px;line-height:1.2;margin-top:${veryCompactNode ? 1 : 2}px;">${escapeHtml(node.detail)}</div>`
    : '';

  return box(
    `arch-${node.id || `${layerIdx}-${node.nodeIndex}`}`,
    node.x, node.y, node.w, node.h,
    `padding:${padTopPx}px ${padSidePx}px ${veryCompactNode ? 2 : 4}px;border-radius:${radius};background:${hexCss(nodeBg)};border:${borderW}px ${borderStyle} ${hexCss(nodeBorderColor)};${motifStyle}display:flex;flex-direction:column;justify-content:center;${alignCss}`,
    `${capHtml}${topMetaHtml}${titleRowHtml}${detailHtml}`
  );
};

const renderArchSidebarHtml = (sb, theme, isCorporateDiagram, inToPx, box, prefix) => {
  const sbTone = resolveDiagramTone(sb.tone || (isCorporateDiagram ? 'secondary' : 'amber'), theme, 3);
  const headerH = sb.headerH || 0.42;
  const sbBg = theme.isDark ? mixHex(theme.surface, sbTone.stroke, 0.10) : mixHex('FFFFFF', sbTone.fill, 0.55);
  const sbBorder = mixHex(theme.border, sbTone.stroke, 0.45);
  const headerBg = theme.isDark ? mixHex(theme.surfaceAlt, sbTone.stroke, 0.28) : sbTone.fill;
  const out = [];

  out.push(`<div class="diag-sidebar" style="left:${inToPx(sb.x)}px;top:${inToPx(sb.y)}px;width:${inToPx(sb.w)}px;height:${inToPx(sb.h)}px;background:${hexCss(sbBg)};border:1.3px dashed ${hexCss(sbBorder)};overflow:hidden;">
    <div class="diag-sidebar-head" style="height:${inToPx(headerH)}px;background:${hexCss(headerBg)};border-top:4px solid ${hexCss(sbTone.stroke)};border-bottom:1px solid ${hexCss(mixHex(theme.border, sbTone.stroke, 0.35))};color:${hexCss(sbTone.badge)};font-size:${sb.w < 2.0 ? '13.5px' : '14.5px'};">${escapeHtml(sb.title)}</div>
  </div>`);

  for (const item of sb.items) {
    const itemTone = item.tone ? resolveDiagramTone(item.tone, theme, 3) : sbTone;
    const compactItem = item.h < 0.62;
    const itemBg = item.emphasis ? itemTone.fill : (isCorporateDiagram && !theme.isDark ? 'FFFFFF' : theme.surface);
    out.push(box(`${prefix}-${item.id || item.label}`, item.x, item.y, item.w, item.h,
      `padding:${compactItem ? '4px 8px 4px 11px' : '6px 10px 6px 12px'};background:${hexCss(itemBg)};border:1px solid ${hexCss(item.emphasis ? itemTone.stroke : theme.border)};border-left:4px solid ${hexCss(itemTone.stroke)};display:flex;flex-direction:column;justify-content:center;align-items:flex-start;text-align:left;`,
      `<div class="diag-node-title" style="font-size:${compactItem ? '12px' : (sb.w < 2.0 ? '12.8px' : '13.8px')};line-height:1.18;">${escapeHtml(item.label)}</div>${item.detail ? `<div class="diag-node-detail" style="font-size:${compactItem ? '10.2px' : '11.2px'};line-height:1.22;margin-top:2px;">${escapeHtml(item.detail)}</div>` : ''}`));
  }
  return out.join('');
};

export function renderArchitectureHtml(slide, deck, topIn, contentHIn, { inToPx, box }, opts = {}) {
  const { theme } = deck;
  const layout = computeArchitectureLayout(slide, topIn, contentHIn, opts);
  const idSuffix = opts?.zoneId ? `-${opts.zoneId}` : '';
  const scaleX = 1280 / 13.333;
  const scaleY = 720 / 7.5;
  const parts = [];
  const isCorporateDiagram = Boolean(theme.diagramTones);

  // 0. Optional Legend Strip
  if (layout.legendBox && Array.isArray(slide.legend) && slide.legend.length > 0) {
    const lb = layout.legendBox;
    const legendItems = slide.legend.map((entry) => {
      const tone = resolveDiagramTone(entry.tone || 'accent', theme, 0);
      const swatch = entry.style === 'dashed'
        ? `<span class="diag-legend-line" style="border-top:2px dashed ${hexCss(tone.stroke)};"></span>`
        : `<span class="diag-legend-swatch" style="background:${hexCss(tone.stroke)};"></span>`;
      return `<span class="diag-legend-item">${swatch}<span>${escapeHtml(entry.label)}</span></span>`;
    }).join('');
    parts.push(`<div class="diag-legend" style="left:${inToPx(lb.x)}px;top:${inToPx(lb.y)}px;width:${inToPx(lb.w)}px;height:${inToPx(lb.h)}px;">${legendItems}</div>`);
  }

  // 1. Layers + Flush Left Header + Domain Groups / Nodes
  for (const layer of layout.layerBoxes) {
    const tone = resolveDiagramTone(layer.tone, theme, layer.layerIndex);
    const layerBg = theme.isDark
      ? mixHex(theme.surface, tone.stroke, 0.08)
      : mixHex('FFFFFF', tone.fill, 0.42);
    const layerBorder = mixHex(theme.border, tone.stroke, 0.22);
    const headerBg = theme.isDark ? mixHex(theme.surfaceAlt, tone.stroke, 0.24) : tone.fill;
    const compactLayer = layer.h < 0.78;
    const veryCompactLayer = layer.h < 0.56;
    const titleUnits = visualUnits(layer.title);
    const showLayerBadge = Boolean(layer.badge) && layer.h >= 0.56;
    const showLayerSub = Boolean(layer.subtitle) && layer.h >= 0.90;
    const layerTitleStyle = veryCompactLayer
      ? 'font-size:12px;line-height:1.14;'
      : (compactLayer || titleUnits > 10.5 ? 'font-size:13.2px;line-height:1.18;' : (titleUnits > 8.5 ? 'font-size:14.2px;line-height:1.2;' : 'font-size:15px;line-height:1.22;'));

    parts.push(`<div class="diag-layer" style="left:${inToPx(layer.x)}px;top:${inToPx(layer.y)}px;width:${inToPx(layer.w)}px;height:${inToPx(layer.h)}px;background:${hexCss(layerBg)};border-color:${hexCss(layerBorder)};overflow:hidden;">
      <div class="diag-layer-head" style="width:${inToPx(layer.labelW)}px;background:${hexCss(headerBg)};border-left:6px solid ${hexCss(tone.stroke)};border-right:1px solid ${hexCss(mixHex(theme.border, tone.stroke, 0.35))};padding:${veryCompactLayer ? '3px 8px' : (compactLayer ? '5px 10px' : '8px 12px')};">
        ${showLayerBadge ? `<span class="diag-tier-pill" style="background:${hexCss(tone.stroke)};color:${hexCss(onColorFor(tone.stroke))};">${escapeHtml(layer.badge)}</span>` : ''}
        <div class="diag-layer-title" style="${layerTitleStyle}">${escapeHtml(layer.title)}</div>
        ${showLayerSub ? `<div class="diag-layer-sub">${escapeHtml(layer.subtitle)}</div>` : ''}
      </div>
    </div>`);

    if (layer.groups.length > 0) {
      for (const group of layer.groups) {
        const gTone = resolveDiagramTone(group.tone, theme, layer.layerIndex);
        const gHeaderH = group.headerH || 0.26;
        const gHeaderBg = theme.isDark ? mixHex(theme.surfaceAlt, gTone.stroke, 0.24) : gTone.fill;
        parts.push(`<div class="diag-group" style="left:${inToPx(group.x)}px;top:${inToPx(group.y)}px;width:${inToPx(group.w)}px;height:${inToPx(group.h)}px;background:${hexCss(theme.isDark ? theme.surface : 'FFFFFF')};border:${group.emphasis ? 1.5 : 1}px solid ${hexCss(group.emphasis ? gTone.stroke : mixHex(theme.border, gTone.stroke, 0.35))};">
          <div class="diag-group-head" style="height:${inToPx(gHeaderH)}px;background:${hexCss(gHeaderBg)};border-left:4px solid ${hexCss(gTone.stroke)};border-bottom:1px solid ${hexCss(mixHex(theme.border, gTone.stroke, 0.28))};">
            <span class="diag-group-title" style="color:${hexCss(gTone.badge)};font-size:${group.w < 2.0 ? '11.5px' : '12.5px'};">${escapeHtml(group.title)}</span>
            ${group.badge ? `<span class="diag-group-badge">${escapeHtml(group.badge)}</span>` : ''}
          </div>
        </div>`);
        for (const node of group.nodes) {
          parts.push(renderArchNodeHtml(node, theme, layer.layerIndex, isCorporateDiagram, box));
        }
      }
    } else {
      for (const node of layer.nodes) {
        parts.push(renderArchNodeHtml(node, theme, layer.layerIndex, isCorporateDiagram, box));
      }
    }
  }

  // 2. Sidebars
  if (layout.leftSidebarBox) {
    parts.push(renderArchSidebarHtml(layout.leftSidebarBox, theme, isCorporateDiagram, inToPx, box, 'arch-lsb'));
  }
  if (layout.sidebarBox) {
    parts.push(renderArchSidebarHtml(layout.sidebarBox, theme, isCorporateDiagram, inToPx, box, 'arch-sb'));
  }

  // 3. SVG overlay for connectors
  const defs = [];
  const paths = [];
  const labels = [];
  const defaultEdgeColor = defaultEdgeColorOf(theme);
  layout.edges.forEach((edge, idx) => {
    const color = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdgeColor;
    const markerId = `arch-arr-${slide.index}${idSuffix}-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    paths.push(svgPolyline(edge.points, { color, width: 2.0, dashed: edge.style === 'dashed', markerId, bidirectional: Boolean(edge.bidirectional), scaleX, scaleY, edgeIndex: idx }));
    if (edge.label) labels.push(svgEdgeLabel(theme, { ...edge.labelPos, text: edge.label, color, scaleX, scaleY, edgeIndex: idx, compact: true }));
  });
  const autoArrowColor = mixHex(defaultEdgeColor, theme.bg, theme.isDark ? 0.20 : 0.28);
  layout.autoTierArrows.forEach((arrow, idx) => {
    const markerId = `arch-tier-${slide.index}${idSuffix}-${idx}`;
    defs.push(svgMarkerDef(markerId, autoArrowColor));
    paths.push(svgPolyline(arrow.points, { color: autoArrowColor, width: 1.9, markerId, bidirectional: Boolean(arrow.bidirectional), scaleX, scaleY }));
  });
  if (paths.length) {
    parts.push(`<svg class="diag-overlay" viewBox="0 0 1280 720" width="1280" height="720"><defs>${defs.join('')}</defs>${paths.join('')}${labels.join('')}</svg>`);
  }

  if (layout.calloutBox) {
    parts.push(renderDiagramCalloutHtml('arch-callout', layout.calloutBox, slide.callout, theme, box));
  }

  return parts.join('');
}

// =========================================================================
// 2. FLOWCHART LAYOUT ENGINE (Auto-rank + Branches + Loop-back Routing)
// =========================================================================

export function computeFlowchartLayout(slide, topY, contentH, opts = {}) {
  const embedded = Boolean(opts?.embedded);
  const hasCallout = Boolean(slide.callout) && !embedded;
  const calloutH = hasCallout ? 0.66 : 0;
  const areaX = Number.isFinite(opts?.areaX) ? opts.areaX : 0.72;
  const areaW = Number.isFinite(opts?.areaW) ? opts.areaW : 11.88;
  const areaY = topY + 0.06;
  const areaH = contentH - (hasCallout ? calloutH + 0.24 : 0.10);
  const direction = slide.direction === 'TB' ? 'TB' : 'LR';

  const nodes = slide.nodes;
  const edges = slide.edges;
  const nodeIndexById = new Map(nodes.map((n, i) => [n.id, i]));

  // Assign topological ranks via true cycle detection (preserving explicit loop
  // edges and self-loops) so appending/reordering nodes during diagram patches
  // never misclassifies legitimate forward edges as dashed loop-backs.
  const ranks = new Map(nodes.map((n) => [n.id, 0]));
  const forwardAdj = new Map(nodes.map((n) => [n.id, []]));
  const backEdgeSet = new Set();

  const canReachForward = (startId, targetId) => {
    if (startId === targetId) return true;
    const visited = new Set([startId]);
    const queue = [startId];
    while (queue.length > 0) {
      const curr = queue.shift();
      for (const nxt of forwardAdj.get(curr) || []) {
        if (nxt === targetId) return true;
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    return false;
  };

  edges.forEach((edge, idx) => {
    const fromIdx = nodeIndexById.get(edge.from);
    const toIdx = nodeIndexById.get(edge.to);
    if (fromIdx === undefined || toIdx === undefined) return;
    const isSelfOrExplicitLoop = edge.condition === 'loop' || edge.from === edge.to;
    if (isSelfOrExplicitLoop || canReachForward(edge.to, edge.from)) {
      backEdgeSet.add(idx);
    } else {
      forwardAdj.get(edge.from).push(edge.to);
    }
  });

  // Longest-path layering on the forward DAG
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let changed = false;
    for (const node of nodes) {
      const r = ranks.get(node.id);
      for (const nextId of forwardAdj.get(node.id)) {
        if (ranks.get(nextId) <= r) {
          ranks.set(nextId, r + 1);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  const maxRank = Math.max(0, ...ranks.values());
  const lanes = Array.isArray(slide.lanes) && slide.lanes.length > 0 ? slide.lanes : null;
  const laneIndexByName = lanes ? new Map(lanes.map((name, i) => [name, i])) : null;

  // Group nodes by rank
  const groups = Array.from({ length: maxRank + 1 }, () => []);
  nodes.forEach((node) => {
    groups[ranks.get(node.id)].push(node);
  });

  // Reserve a bottom/side channel if there are loop-back edges (expand slightly for multiple loops)
  const hasBackEdges = backEdgeSet.size > 0;
  const loopChannelReserve = hasBackEdges
    ? (direction === 'LR'
      ? Math.min(1.04, 0.56 + Math.max(0, backEdgeSet.size - 1) * 0.24)
      : Math.min(1.24, 0.72 + Math.max(0, backEdgeSet.size - 1) * 0.26))
    : 0;
  const laneHeaderW = lanes && direction === 'LR' ? 1.25 : 0;
  const laneHeaderH = lanes && direction === 'TB' ? 0.42 : 0;

  const usableX = areaX + laneHeaderW;
  const usableW = areaW - laneHeaderW - (direction === 'TB' ? loopChannelReserve : 0);
  const usableY = areaY + laneHeaderH;
  const usableH = areaH - laneHeaderH - (direction === 'LR' ? loopChannelReserve : 0);

  const laneBands = [];
  if (lanes) {
    lanes.forEach((laneTitle, idx) => {
      if (direction === 'LR') {
        const bandH = usableH / lanes.length;
        laneBands.push({ title: laneTitle, x: areaX, y: usableY + idx * bandH, w: areaW, h: bandH, headerW: laneHeaderW });
      } else {
        const bandW = usableW / lanes.length;
        laneBands.push({ title: laneTitle, x: usableX + idx * bandW, y: areaY, w: bandW, h: areaH, headerH: laneHeaderH });
      }
    });
  }

  const placedMap = new Map();
  const placedNodes = [];

  if (direction === 'LR') {
    const rankCount = maxRank + 1;
    const gapX = rankCount >= 6 ? 0.34 : 0.48;
    const cellW = (usableW - gapX * (rankCount - 1)) / rankCount;
    const maxPerRank = Math.max(1, ...groups.map((g) => g.length));
    const slotCountY = lanes ? lanes.length : maxPerRank;
    const gapY = slotCountY >= 3 ? 0.28 : 0.42;

    groups.forEach((group, rank) => {
      const xBase = usableX + rank * (cellW + gapX);
      group.forEach((node, posInRank) => {
        const isDecision = node.kind === 'decision';
        const isTerminal = node.kind === 'start' || node.kind === 'end';
        const w = Math.min(2.35, Math.max(1.18, isTerminal ? cellW * 0.86 : cellW * 0.96));
        const x = xBase + (cellW - w) / 2;

        let y;
        let h;
        if (lanes) {
          const laneIdx = laneIndexByName.get(node.lane) ?? (posInRank % lanes.length);
          const band = laneBands[laneIdx];
          const sameLaneInRank = group.filter((n) => (laneIndexByName.get(n.lane) ?? 0) === laneIdx);
          const subIdx = sameLaneInRank.indexOf(node);
          const subH = (band.h - 0.16 * (sameLaneInRank.length + 1)) / sameLaneInRank.length;
          h = Math.min(isDecision ? 1.18 : 1.05, Math.max(0.62, subH));
          y = band.y + 0.16 + subIdx * (subH + 0.16) + (subH - h) / 2;
        } else {
          const count = group.length;
          const totalGroupH = Math.min(usableH, count * 1.25 + (count - 1) * gapY);
          const cellH = (totalGroupH - gapY * (count - 1)) / count;
          h = Math.min(isDecision ? 1.32 : 1.16, Math.max(0.68, cellH));
          const startY = usableY + (usableH - totalGroupH) / 2;
          y = startY + posInRank * (cellH + gapY) + (cellH - h) / 2;
        }

        const placed = { ...node, rank, x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
        placedMap.set(node.id, placed);
        placedNodes.push(placed);
      });
    });
  } else {
    // Top-to-Bottom flowchart
    const rankCount = maxRank + 1;
    const gapY = rankCount >= 5 ? 0.30 : 0.42;
    const cellH = (usableH - gapY * (rankCount - 1)) / rankCount;
    const gapX = 0.40;

    groups.forEach((group, rank) => {
      const yBase = usableY + rank * (cellH + gapY);
      group.forEach((node, posInRank) => {
        const isDecision = node.kind === 'decision';
        const h = Math.min(isDecision ? 1.12 : 0.96, Math.max(0.58, cellH * 0.92));
        const y = yBase + (cellH - h) / 2;

        let x;
        let w;
        if (lanes) {
          const laneIdx = laneIndexByName.get(node.lane) ?? (posInRank % lanes.length);
          const band = laneBands[laneIdx];
          w = Math.min(2.65, Math.max(1.4, band.w - 0.36));
          x = band.x + (band.w - w) / 2;
        } else {
          const count = group.length;
          const maxNodeW = Math.min(2.85, (usableW - gapX * (count - 1)) / count);
          w = Math.max(1.45, maxNodeW);
          const totalW = count * w + (count - 1) * gapX;
          const startX = usableX + (usableW - totalW) / 2;
          x = startX + posInRank * (w + gapX);
        }

        const placed = { ...node, rank, x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
        placedMap.set(node.id, placed);
        placedNodes.push(placed);
      });
    });
  }

  // Route edges cleanly (forward orthogonal + concentric outer channels for skip-rank & loop-back edges)
  let loopIdx = 0;
  const routedEdges = [];
  const allMinX = Math.min(...placedNodes.map((n) => n.x));
  const allMaxX = Math.max(...placedNodes.map((n) => n.x + n.w));
  const allMinY = Math.min(...placedNodes.map((n) => n.y));
  const allMaxY = Math.max(...placedNodes.map((n) => n.y + n.h));

  const hasIntermediateBlock = (src, dst) => {
    const rankSpan = Math.abs(dst.rank - src.rank);
    if (rankSpan <= 1) return false;
    const minRank = Math.min(src.rank, dst.rank);
    const maxRank = Math.max(src.rank, dst.rank);
    return placedNodes.some((n) => {
      if (n.rank <= minRank || n.rank >= maxRank) return false;
      if (direction === 'LR') {
        const yMin = Math.min(src.cy, dst.cy) - 0.12;
        const yMax = Math.max(src.cy, dst.cy) + 0.12;
        return n.y + n.h >= yMin && n.y <= yMax;
      }
      const xMin = Math.min(src.cx, dst.cx) - 0.12;
      const xMax = Math.max(src.cx, dst.cx) + 0.12;
      return n.x + n.w >= xMin && n.x <= xMax;
    });
  };

  const hasNodeBlockingVertical = (node, towardBottom) => placedNodes.some((other) => (
    other.id !== node.id
    && other.x - 0.04 <= node.cx && other.x + other.w + 0.04 >= node.cx
    && (towardBottom ? other.y >= node.y + node.h - 0.05 : other.y + other.h <= node.y + 0.05)
  ));
  const hasNodeBlockingHorizontal = (node, towardRight) => placedNodes.some((other) => (
    other.id !== node.id
    && other.y - 0.04 <= node.cy && other.y + other.h + 0.04 >= node.cy
    && (towardRight ? other.x >= node.x + node.w - 0.05 : other.x + other.w <= node.x + 0.05)
  ));
  const chooseLrSkipTop = (src, dst) => {
    const midY = usableY + usableH * 0.5;
    const dstBlockedAbove = hasNodeBlockingVertical(dst, false);
    const dstBlockedBelow = hasNodeBlockingVertical(dst, true);
    if (dstBlockedAbove && !dstBlockedBelow) return false;
    if (dstBlockedBelow && !dstBlockedAbove) return true;
    if (dst.cy > midY + 0.12) return false;
    if (dst.cy < midY - 0.12) return true;
    return src.cy <= midY;
  };

  // Pre-assign concentric skip-rank channel slots (shorter rank spans inner, wider spans outer -> zero crossings)
  // and distribute shared entry ports on destination nodes so converging arrows never pile onto the same point.
  const skipChannelByEdgeIdx = new Map();
  const skipPortOffsetByEdgeIdx = new Map();
  const skipBuckets = { top: [], bottom: [], left: [], right: [] };
  const dstPortGroups = new Map();

  edges.forEach((edge, idx) => {
    if (backEdgeSet.has(idx)) return;
    const src = placedMap.get(edge.from);
    const dst = placedMap.get(edge.to);
    if (!src || !dst || src.rank === dst.rank || !hasIntermediateBlock(src, dst)) return;
    const span = Math.abs(dst.rank - src.rank);
    if (direction === 'LR') {
      const useTop = chooseLrSkipTop(src, dst);
      const side = useTop ? 'top' : 'bottom';
      skipBuckets[side].push({ idx, span, srcCx: src.cx });
      const portKey = `${dst.id}:${side}`;
      if (!dstPortGroups.has(portKey)) dstPortGroups.set(portKey, []);
      dstPortGroups.get(portKey).push({ idx, span, srcCx: src.cx });
    } else {
      const useRight = src.cx >= usableX + usableW * 0.5;
      const side = useRight ? 'right' : 'left';
      skipBuckets[side].push({ idx, span, srcCy: src.cy });
      const portKey = `${dst.id}:${side}`;
      if (!dstPortGroups.has(portKey)) dstPortGroups.set(portKey, []);
      dstPortGroups.get(portKey).push({ idx, span, srcCy: src.cy });
    }
  });

  for (const list of Object.values(skipBuckets)) {
    list.sort((a, b) => a.span - b.span || a.idx - b.idx);
    list.forEach((item, rankSlot) => {
      skipChannelByEdgeIdx.set(item.idx, rankSlot);
    });
  }
  for (const group of dstPortGroups.values()) {
    if (group.length <= 1) continue;
    // Order left-to-right (or top-to-bottom) by source position so shorter inner arches land on the inner side
    group.sort((a, b) => (a.srcCx ?? a.srcCy ?? 0) - (b.srcCx ?? b.srcCy ?? 0) || b.span - a.span);
    group.forEach((item, pos) => {
      const frac = 0.28 + (0.44 * pos) / (group.length - 1);
      skipPortOffsetByEdgeIdx.set(item.idx, frac);
    });
  }

  const lrRankCount = maxRank + 1;
  const lrGapX = lrRankCount >= 6 ? 0.34 : 0.48;
  const tbGapY = lrRankCount >= 5 ? 0.30 : 0.42;
  const bottomSkipCount = skipBuckets.bottom.length;
  const rightSkipCount = skipBuckets.right.length;

  const lrSideGutterX = (node, preferRight) => {
    const offset = Math.min(0.22, lrGapX * 0.42);
    if (preferRight) {
      return Math.min(areaX + areaW - 0.08, node.x + node.w + offset);
    }
    return Math.max(usableX - 0.14, node.x - offset);
  };
  const tbSideGutterY = (node, preferBottom) => {
    const offset = Math.min(0.20, tbGapY * 0.42);
    if (preferBottom) {
      return Math.min(areaY + areaH - 0.08, node.y + node.h + offset);
    }
    return Math.max(usableY - 0.12, node.y - offset);
  };

  edges.forEach((edge, idx) => {
    const src = placedMap.get(edge.from);
    const dst = placedMap.get(edge.to);
    if (!src || !dst) return;

    const isBack = backEdgeSet.has(idx);
    let points;
    let labelPos;
    let branchSide = null;
    let branchAnchorY = null;

    if (isBack) {
      loopIdx += 1;
      if (direction === 'LR') {
        const baseLoopY = bottomSkipCount > 0
          ? allMaxY + 0.22 + bottomSkipCount * 0.28
          : Math.max(usableY + usableH + 0.16, allMaxY + 0.22);
        const channelY = Math.min(areaY + areaH + 0.06, baseLoopY + (loopIdx - 1) * 0.26);
        const srcBlocked = hasNodeBlockingVertical(src, true);
        const dstBlocked = hasNodeBlockingVertical(dst, true);
        const srcGoRight = dst.cx > src.cx;
        const dstEnterFromRight = src.cx > dst.cx;
        const startPts = srcBlocked
          ? [
              { x: srcGoRight ? src.x + src.w : src.x, y: src.cy },
              { x: lrSideGutterX(src, srcGoRight), y: src.cy },
              { x: lrSideGutterX(src, srcGoRight), y: channelY }
            ]
          : [
              { x: src.cx, y: src.y + src.h },
              { x: src.cx, y: channelY }
            ];
        const endPts = dstBlocked
          ? [
              { x: lrSideGutterX(dst, dstEnterFromRight), y: channelY },
              { x: lrSideGutterX(dst, dstEnterFromRight), y: dst.cy },
              { x: dstEnterFromRight ? dst.x + dst.w : dst.x, y: dst.cy }
            ]
          : [
              { x: dst.cx, y: channelY },
              { x: dst.cx, y: dst.y + dst.h }
            ];
        points = [...startPts, ...endPts];
        const spanLeft = startPts[startPts.length - 1].x;
        const spanRight = endPts[0].x;
        labelPos = { x: (spanLeft + spanRight) / 2, y: channelY };
      } else {
        const baseLoopX = rightSkipCount > 0
          ? allMaxX + 0.26 + rightSkipCount * 0.28
          : Math.max(usableX + usableW + 0.22, allMaxX + 0.26);
        const channelX = Math.min(areaX + areaW + 0.08, baseLoopX + (loopIdx - 1) * 0.26);
        const srcBlocked = hasNodeBlockingHorizontal(src, true);
        const dstBlocked = hasNodeBlockingHorizontal(dst, true);
        const startPts = srcBlocked
          ? [
              { x: src.cx, y: src.y + src.h },
              { x: src.cx, y: tbSideGutterY(src, true) },
              { x: channelX, y: tbSideGutterY(src, true) }
            ]
          : [
              { x: src.x + src.w, y: src.cy },
              { x: channelX, y: src.cy }
            ];
        const endPts = dstBlocked
          ? [
              { x: channelX, y: tbSideGutterY(dst, false) },
              { x: dst.cx, y: tbSideGutterY(dst, false) },
              { x: dst.cx, y: dst.y }
            ]
          : [
              { x: channelX, y: dst.cy },
              { x: dst.x + dst.w, y: dst.cy }
            ];
        points = [...startPts, ...endPts];
        labelPos = { x: channelX, y: (startPts[startPts.length - 1].y + endPts[0].y) / 2 };
      }
    } else if (direction === 'LR') {
      if (src.rank === dst.rank) {
        const goingDown = src.cy < dst.cy;
        const y1 = goingDown ? src.y + src.h : src.y;
        const y2 = goingDown ? dst.y : dst.y + dst.h;
        points = [{ x: src.cx, y: y1 }, { x: dst.cx, y: y2 }];
        labelPos = { x: src.cx + 0.36, y: (y1 + y2) / 2 };
      } else if (hasIntermediateBlock(src, dst)) {
        // Concentric detour above or below intermediate ranks so arrows never cut behind nodes or cross each other!
        const useTop = chooseLrSkipTop(src, dst);
        const slot = skipChannelByEdgeIdx.get(idx) ?? 0;
        const gutterY = useTop
          ? Math.max(areaY + 0.10, allMinY - 0.24 - slot * 0.26)
          : Math.min(areaY + areaH - 0.14 - (hasBackEdges ? 0.26 : 0), allMaxY + 0.20 + slot * 0.26);
        const exitY = useTop ? src.y : src.y + src.h;
        const enterY = useTop ? dst.y : dst.y + dst.h;
        const portFrac = skipPortOffsetByEdgeIdx.get(idx);
        const enterX = portFrac !== undefined ? dst.x + dst.w * portFrac : dst.cx;
        const srcBlocked = hasNodeBlockingVertical(src, !useTop);
        const dstBlocked = hasNodeBlockingVertical(dst, !useTop);
        const startPts = srcBlocked
          ? [
              { x: src.x + src.w, y: src.cy },
              { x: lrSideGutterX(src, true), y: src.cy },
              { x: lrSideGutterX(src, true), y: gutterY }
            ]
          : [
              { x: src.cx, y: exitY },
              { x: src.cx, y: gutterY }
            ];
        const endPts = dstBlocked
          ? [
              { x: lrSideGutterX(dst, false), y: gutterY },
              { x: lrSideGutterX(dst, false), y: dst.cy },
              { x: dst.x, y: dst.cy }
            ]
          : [
              { x: enterX, y: gutterY },
              { x: enterX, y: enterY }
            ];
        points = [...startPts, ...endPts];
        labelPos = { x: (startPts[startPts.length - 1].x + endPts[0].x) / 2, y: gutterY };
      } else {
        const x1 = src.x + src.w;
        const y1 = src.cy;
        const x2 = dst.x;
        const y2 = dst.cy;
        if (Math.abs(y1 - y2) < 0.08) {
          points = [{ x: x1, y: y1 }, { x: x2, y: y2 }];
          const gapW = x2 - x1;
          const neededW = edge.label ? estimateEdgePillW(edge.label) + 0.08 : 0;
          labelPos = neededW > gapW
            ? { x: (x1 + x2) / 2, y: Math.min(src.y, dst.y) - 0.17 }
            : { x: (x1 + x2) / 2, y: y1 - 0.22 };
        } else if (src.kind === 'decision' && Math.abs(dst.rank - src.rank) === 1 && groups[src.rank].length === 1) {
          // Exit from top/bottom tip of diamond only when no sibling node occupies the same rank!
          const goingDown = y2 > y1;
          const exitY = goingDown ? src.y + src.h : src.y;
          points = [
            { x: src.cx, y: exitY },
            { x: src.cx, y: y2 },
            { x: x2, y: y2 }
          ];
          branchSide = goingDown ? 'bottom' : 'top';
          branchAnchorY = src.cy;
          // Center cleanly on the horizontal branch segment so it stays clear of the diamond and preserves branch polarity
          labelPos = { x: (src.cx + x2) / 2, y: y2 };
        } else {
          const midX = (x1 + x2) / 2;
          points = [
            { x: x1, y: y1 },
            { x: midX, y: y1 },
            { x: midX, y: y2 },
            { x: x2, y: y2 }
          ];
          labelPos = { x: midX, y: (y1 + y2) / 2 };
        }
      }
    } else {
      // TB forward edge
      if (src.rank === dst.rank) {
        const leftToRight = src.cx < dst.cx;
        const x1 = leftToRight ? src.x + src.w : src.x;
        const x2 = leftToRight ? dst.x : dst.x + dst.w;
        points = [{ x: x1, y: src.cy }, { x: x2, y: dst.cy }];
        labelPos = { x: (x1 + x2) / 2, y: src.cy - 0.14 };
      } else if (hasIntermediateBlock(src, dst)) {
        // Concentric detour via outer left/right gutter so skip-rank connectors never cut behind intermediate boxes!
        const useRight = src.cx >= usableX + usableW * 0.5;
        const slot = skipChannelByEdgeIdx.get(idx) ?? 0;
        const gutterX = useRight
          ? Math.min(areaX + areaW - 0.16, allMaxX + 0.30 + slot * 0.26)
          : Math.max(areaX + 0.16, allMinX - 0.30 - slot * 0.26);
        const exitX = useRight ? src.x + src.w : src.x;
        const enterX = useRight ? dst.x + dst.w : dst.x;
        const portFrac = skipPortOffsetByEdgeIdx.get(idx);
        const enterY = portFrac !== undefined ? dst.y + dst.h * portFrac : dst.cy;
        points = [
          { x: exitX, y: src.cy },
          { x: gutterX, y: src.cy },
          { x: gutterX, y: enterY },
          { x: enterX, y: enterY }
        ];
        labelPos = { x: gutterX, y: (src.cy + enterY) / 2 };
      } else {
        const y1 = src.y + src.h;
        const y2 = dst.y;
        if (Math.abs(src.cx - dst.cx) < 0.08) {
          points = [{ x: src.cx, y: y1 }, { x: dst.cx, y: y2 }];
          labelPos = { x: src.cx, y: (y1 + y2) / 2 };
        } else {
          const midY = (y1 + y2) / 2;
          points = [
            { x: src.cx, y: y1 },
            { x: src.cx, y: midY },
            { x: dst.cx, y: midY },
            { x: dst.cx, y: y2 }
          ];
          labelPos = { x: (src.cx + dst.cx) / 2, y: midY };
        }
      }
    }

    routedEdges.push({ ...edge, index: idx, isBack, points, labelPos, branchSide, branchAnchorY });
  });

  // De-conflict flowchart edge-label pills against placed nodes, sibling labels, and OTHER edges
  // while strictly preserving branch polarity (top decision branches stay above the diamond midline,
  // bottom decision branches stay below) and choosing the closest non-colliding slot to the edge's own polyline.
  const placedFlowLabels = [];
  const pillH = 0.24;
  const nodePad = 0.04;
  const hitNodes = (cx, cy, pillW) => placedNodes.filter((n) => (
    cx + pillW / 2 > n.x - nodePad
    && cx - pillW / 2 < n.x + n.w + nodePad
    && cy + pillH / 2 > n.y - nodePad
    && cy - pillH / 2 < n.y + n.h + nodePad
  ));
  const pillHitsNodes = (cx, cy, pillW) => hitNodes(cx, cy, pillW).length > 0;
  const pillHitsLabels = (cx, cy, pillW) => placedFlowLabels.some((r) => (
    Math.abs(cx - r.cx) < (pillW + r.w) / 2 + 0.06
    && Math.abs(cy - r.cy) < (pillH + r.h) / 2 + 0.04
  ));
  const inBounds = (cx, cy, pillW) => (
    cx - pillW / 2 >= Math.min(0.30, areaX - 0.12) && cx - pillW / 2 >= (embedded ? areaX : 0.30)
    && cx + pillW / 2 <= (embedded ? areaX + areaW : 13.02)
    && cy - pillH / 2 >= areaY - 0.14
    && cy + pillH / 2 <= areaY + areaH + 0.20
  );
  const respectsBranchSide = (edge, cy) => {
    if (!edge.branchSide || edge.branchAnchorY === null || edge.branchAnchorY === undefined) return true;
    return edge.branchSide === 'top'
      ? cy <= edge.branchAnchorY - 0.08
      : cy >= edge.branchAnchorY + 0.08;
  };
  const scoreCandidate = (edge, cx, cy, initX, initY) => {
    const ownDist = pointToPolylineDist(cx, cy, edge.points);
    let minOtherDist = Number.POSITIVE_INFINITY;
    for (const other of routedEdges) {
      if (other.index === edge.index || !other.points?.length) continue;
      const d = pointToPolylineDist(cx, cy, other.points);
      if (d < minOtherDist) minOtherDist = d;
    }
    const closerToOtherPenalty = minOtherDist < ownDist - 0.06 ? 12.0 + (ownDist - minOtherDist) * 4.0 : 0;
    const onOtherEdgePenalty = minOtherDist < 0.20 && ownDist > 0.22 ? 8.0 : 0;
    const driftPenalty = Math.hypot(cx - initX, cy - initY) * 0.25;
    return ownDist + closerToOtherPenalty + onOtherEdgePenalty + driftPenalty;
  };

  const sitsOnOtherEdge = (edge, cx, cy) => {
    const ownDist = pointToPolylineDist(cx, cy, edge.points);
    for (const other of routedEdges) {
      if (other.index === edge.index || !other.points?.length) continue;
      const d = pointToPolylineDist(cx, cy, other.points);
      if (d < ownDist - 0.12 && d < 0.36) return true;
    }
    return false;
  };

  for (const edge of routedEdges) {
    if (!edge.label || !edge.labelPos) continue;
    const pillW = estimateEdgePillW(edge.label);
    const { x: initX, y: initY } = edge.labelPos;
    let lx = initX;
    let ly = initY;
    const initialBlockers = hitNodes(lx, ly, pillW);
    if (initialBlockers.length > 0 || pillHitsLabels(lx, ly, pillW) || !inBounds(lx, ly, pillW) || sitsOnOtherEdge(edge, lx, ly)) {
      const src = placedMap.get(edge.from);
      const dst = placedMap.get(edge.to);
      const topClearY = src && dst ? Math.min(src.y, dst.y) - pillH / 2 - 0.08 : initY - 0.36;
      const botClearY = src && dst ? Math.max(src.y + src.h, dst.y + dst.h) + pillH / 2 + 0.08 : initY + 0.36;
      const preferTopFirst = edge.branchSide === 'top' || (!edge.branchSide && initY <= (src ? src.cy : initY));
      const blockerCandidates = initialBlockers.flatMap((b) => {
        const above = { x: initX, y: b.y - pillH / 2 - 0.06 };
        const below = { x: initX, y: b.y + b.h + pillH / 2 + 0.06 };
        const left = { x: b.x - pillW / 2 - 0.08, y: initY };
        const right = { x: b.x + b.w + pillW / 2 + 0.08, y: initY };
        return preferTopFirst ? [above, right, left, below] : [below, right, left, above];
      });
      // Sample points directly along the edge's own segments so labels cling to their wire
      const segmentSamples = [];
      for (let i = 0; i < edge.points.length - 1; i += 1) {
        const a = edge.points[i];
        const b = edge.points[i + 1];
        for (const frac of [0.25, 0.5, 0.75]) {
          const sx = a.x + (b.x - a.x) * frac;
          const sy = a.y + (b.y - a.y) * frac;
          segmentSamples.push(
            { x: sx, y: sy },
            { x: sx, y: sy - 0.20 },
            { x: sx, y: sy + 0.20 }
          );
        }
      }
      const candidates = [
        ...segmentSamples,
        ...blockerCandidates,
        { x: initX, y: topClearY },
        { x: initX, y: botClearY },
        { x: initX, y: initY - 0.22 },
        { x: initX, y: initY + 0.22 },
        { x: initX, y: initY - 0.38 },
        { x: initX, y: initY + 0.38 },
        { x: initX + pillW * 0.65, y: initY },
        { x: initX - pillW * 0.65, y: initY },
        { x: initX + pillW * 0.65, y: topClearY },
        { x: initX - pillW * 0.65, y: topClearY },
        { x: initX + pillW * 0.65, y: botClearY },
        { x: initX - pillW * 0.65, y: botClearY },
        { x: initX, y: topClearY - 0.24 },
        { x: initX, y: botClearY + 0.24 },
        { x: initX, y: allMinY - pillH / 2 - 0.08 },
        { x: initX, y: allMaxY + pillH / 2 + 0.08 }
      ];
      let bestCand = null;
      let bestScore = Number.POSITIVE_INFINITY;
      for (const cand of candidates) {
        if (!respectsBranchSide(edge, cand.y)) continue;
        if (!inBounds(cand.x, cand.y, pillW)) continue;
        if (pillHitsNodes(cand.x, cand.y, pillW)) continue;
        if (pillHitsLabels(cand.x, cand.y, pillW)) continue;
        const score = scoreCandidate(edge, cand.x, cand.y, initX, initY);
        if (score < bestScore) {
          bestScore = score;
          bestCand = cand;
        }
      }
      if (bestCand) {
        lx = bestCand.x;
        ly = bestCand.y;
      }
    }
    edge.labelPos = { x: lx, y: ly };
    placedFlowLabels.push({ cx: lx, cy: ly, w: pillW, h: pillH });
  }

  return {
    direction,
    laneBands,
    placedNodes,
    routedEdges,
    calloutBox: hasCallout ? { x: areaX, y: topY + contentH - calloutH, w: areaW, h: calloutH } : null
  };
}

const edgeConditionColor = (edge, theme) => {
  if (edge.condition === 'yes') return resolveDiagramTone('success', theme).stroke;
  if (edge.condition === 'no') return resolveDiagramTone('danger', theme).stroke;
  if (edge.condition === 'loop' || edge.isBack) return resolveDiagramTone('amber', theme).stroke;
  if (edge.tone) return resolveDiagramTone(edge.tone, theme).stroke;
  return defaultEdgeColorOf(theme);
};

const flowNodeTone = (node, theme) => {
  if (node.tone) return resolveDiagramTone(node.tone, theme);
  if (node.kind === 'start') return resolveDiagramTone('success', theme);
  if (node.kind === 'end') return resolveDiagramTone('secondary', theme);
  if (node.kind === 'decision') return resolveDiagramTone('amber', theme);
  if (node.kind === 'io' || node.kind === 'data') return resolveDiagramTone('violet', theme);
  return resolveDiagramTone('secondary', theme);
};

export function renderFlowchartToPptx(slideObj, slide, deck, topY, contentH, opts = {}) {
  const { theme } = deck;
  const embedded = Boolean(opts?.embedded);
  const layout = computeFlowchartLayout(slide, topY, contentH, opts);
  const areaX = Number.isFinite(opts?.areaX) ? opts.areaX : 0.72;
  const areaW = Number.isFinite(opts?.areaW) ? opts.areaW : 11.88;
  const labelBounds = embedded ? { minX: areaX + 0.02, maxX: areaX + areaW - 0.02, minY: topY, maxY: topY + contentH } : null;
  const cjk = fontCjkOf(theme);
  const laneBox = diagramBoxShape(deck, 0.04);
  const procBox = diagramBoxShape(deck, 0.10);
  const cbBox = diagramBoxShape(deck, 0.06);

  // 1. Optional swimlanes background
  const laneTone = resolveDiagramTone('accent', theme, 0);
  layout.laneBands.forEach((band, idx) => {
    slideObj.addShape(laneBox.shape, {
      x: band.x, y: band.y, w: band.w, h: band.h, ...laneBox.extra,
      fill: { color: idx % 2 === 0 ? theme.surface : theme.surfaceAlt },
      line: { color: theme.border, width: 0.75 }
    });
    if (layout.direction === 'LR') {
      slideObj.addShape('rect', {
        x: band.x, y: band.y, w: band.headerW, h: band.h,
        fill: { color: laneTone.fill }, line: { color: theme.border, width: 0.75 }
      });
      slideObj.addText(band.title, {
        x: band.x + 0.08, y: band.y + 0.08, w: band.headerW - 0.16, h: band.h - 0.16,
        fontFace: cjk, fontSize: 11, bold: true, color: laneTone.badge, align: 'center', valign: 'middle', margin: 0
      });
    } else {
      slideObj.addShape('rect', {
        x: band.x, y: band.y, w: band.w, h: band.headerH,
        fill: { color: laneTone.fill }, line: { color: theme.border, width: 0.75 }
      });
      slideObj.addText(band.title, {
        x: band.x + 0.08, y: band.y + 0.04, w: band.w - 0.16, h: band.headerH - 0.08,
        fontFace: cjk, fontSize: 11, bold: true, color: laneTone.badge, align: 'center', valign: 'middle', margin: 0
      });
    }
  });

  // 2. Edges underneath labels (drawn before or after nodes? Draw edges first, then nodes, then edge labels so arrows tuck cleanly behind node borders)
  for (const edge of layout.routedEdges) {
    const color = edgeConditionColor(edge, theme);
    addPptxPolyline(slideObj, edge.points, {
      color,
      width: 1.75,
      dashType: edge.style === 'dashed' || edge.isBack ? 'dash' : 'solid',
      bidirectional: Boolean(edge.bidirectional)
    });
  }

  // 3. Flowchart nodes
  for (const node of layout.placedNodes) {
    const tone = flowNodeTone(node, theme);
    let shapeName = procBox.shape;
    let extraShape = procBox.extra;
    if (node.kind === 'start' || node.kind === 'end') {
      shapeName = 'roundRect';
      extraShape = { rectRadius: 0.24 };
    } else if (node.kind === 'decision') {
      shapeName = 'diamond';
      extraShape = {};
    } else if (node.kind === 'io' || node.kind === 'data') {
      shapeName = 'parallelogram';
      extraShape = {};
    }

    slideObj.addShape(shapeName, {
      x: node.x, y: node.y, w: node.w, h: node.h,
      ...extraShape,
      fill: { color: tone.fill },
      line: { color: tone.stroke, width: node.kind === 'decision' ? 1.8 : 1.4 }
    });

    const isShallow = node.h < 0.72;
    const isNarrow = node.w < 1.45;
    const padX = isNarrow ? 0.08 : 0.12;
    const labelPt = isShallow ? 10.5 : (isNarrow ? 10.5 : 11.5);
    const detailPt = isShallow ? 8.2 : (isNarrow ? 8.5 : 9);

    if (node.kind === 'decision') {
      slideObj.addText(node.label, {
        x: node.x + node.w * 0.14, y: node.y + node.h * 0.16, w: node.w * 0.72, h: node.h * 0.68,
        fontFace: cjk, fontSize: isShallow ? 9.5 : 10.5, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
      });
    } else if (node.detail) {
      slideObj.addText([
        {
          text: node.label,
          options: { fontFace: cjk, fontSize: labelPt, bold: true, color: theme.title, breakLine: true, paraSpaceAfter: isShallow ? 1 : 3 }
        },
        {
          text: node.detail,
          options: { fontFace: cjk, fontSize: detailPt, color: theme.muted }
        }
      ], {
        x: node.x + padX, y: node.y + 0.04, w: node.w - padX * 2, h: node.h - 0.08,
        align: 'center', valign: 'middle', margin: 0
      });
    } else {
      slideObj.addText(node.label, {
        x: node.x + padX, y: node.y + 0.06, w: node.w - padX * 2, h: node.h - 0.12,
        fontFace: cjk, fontSize: labelPt, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
      });
    }
  }

  // 4. Edge label pills on top
  for (const edge of layout.routedEdges) {
    if (!edge.label) continue;
    const color = edgeConditionColor(edge, theme);
    addPptxEdgeLabel(slideObj, theme, { x: edge.labelPos.x, y: edge.labelPos.y, text: edge.label, color, bounds: labelBounds });
  }

  // 5. Optional callout
  if (layout.calloutBox) {
    renderDiagramCalloutPptx(slideObj, layout.calloutBox, slide.callout, theme, cbBox);
  }
}

export function renderFlowchartHtml(slide, deck, topIn, contentHIn, { inToPx, box }, opts = {}) {
  const { theme } = deck;
  const layout = computeFlowchartLayout(slide, topIn, contentHIn, opts);
  const idSuffix = opts?.zoneId ? `-${opts.zoneId}` : '';
  const scaleX = 1280 / 13.333;
  const scaleY = 720 / 7.5;
  const parts = [];

  const laneTone = resolveDiagramTone('accent', theme, 0);
  layout.laneBands.forEach((band, idx) => {
    const bg = idx % 2 === 0 ? theme.surface : theme.surfaceAlt;
    parts.push(`<div class="diag-lane" style="left:${inToPx(band.x)}px;top:${inToPx(band.y)}px;width:${inToPx(band.w)}px;height:${inToPx(band.h)}px;background:${hexCss(bg)};">
      <div class="diag-lane-head" style="background:${hexCss(laneTone.fill)};color:${hexCss(laneTone.badge)};${layout.direction === 'LR' ? `width:${inToPx(band.headerW)}px;height:100%;` : `width:100%;height:${inToPx(band.headerH)}px;`}">${escapeHtml(band.title)}</div>
    </div>`);
  });

  // Edges SVG behind nodes, edge labels SVG on top
  const defs = [];
  const edgePaths = [];
  const edgeLabels = [];
  layout.routedEdges.forEach((edge, idx) => {
    const color = edgeConditionColor(edge, theme);
    const markerId = `flow-arr-${slide.index}${idSuffix}-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    edgePaths.push(svgPolyline(edge.points, {
      color, width: 2.3, dashed: edge.style === 'dashed' || edge.isBack,
      markerId, bidirectional: Boolean(edge.bidirectional), scaleX, scaleY, edgeIndex: idx
    }));
    if (edge.label) edgeLabels.push(svgEdgeLabel(theme, { ...edge.labelPos, text: edge.label, color, scaleX, scaleY, edgeIndex: idx }));
  });
  parts.push(`<svg class="diag-overlay under" viewBox="0 0 1280 720" width="1280" height="720"><defs>${defs.join('')}</defs>${edgePaths.join('')}</svg>`);

  for (const node of layout.placedNodes) {
    const tone = flowNodeTone(node, theme);
    if (node.kind === 'decision') {
      const px = inToPx(node.x);
      const py = inToPx(node.y);
      const pw = inToPx(node.w);
      const ph = inToPx(node.h);
      parts.push(`<div class="flow-diamond-wrap" data-box="flow-${escapeHtml(node.id)}" style="left:${px}px;top:${py}px;width:${pw}px;height:${ph}px;">
        <svg viewBox="0 0 ${pw} ${ph}" width="${pw}" height="${ph}" style="position:absolute;inset:0;">
          <polygon points="${pw / 2},2 ${pw - 2},${ph / 2} ${pw / 2},${ph - 2} 2,${ph / 2}" fill="${hexCss(tone.fill)}" stroke="${hexCss(tone.stroke)}" stroke-width="2.2"/>
        </svg>
        <div class="flow-diamond-text">${escapeHtml(node.label)}</div>
      </div>`);
    } else {
      const radius = (node.kind === 'start' || node.kind === 'end') ? '22px' : '10px';
      const skew = (node.kind === 'io' || node.kind === 'data') ? 'transform:skewX(-10deg);' : '';
      const unskew = (node.kind === 'io' || node.kind === 'data') ? 'transform:skewX(10deg);' : '';
      parts.push(box(`flow-${node.id}`, node.x, node.y, node.w, node.h,
        `padding:5px 8px;border-radius:${radius};background:${hexCss(tone.fill)};border:2px solid ${hexCss(tone.stroke)};display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;${skew}`,
        `<div style="${unskew}width:100%;">
          <div class="diag-node-title">${escapeHtml(node.label)}</div>
          ${node.detail ? `<div class="diag-node-detail">${escapeHtml(node.detail)}</div>` : ''}
        </div>`));
    }
  }

  if (edgeLabels.length) {
    parts.push(`<svg class="diag-overlay" viewBox="0 0 1280 720" width="1280" height="720">${edgeLabels.join('')}</svg>`);
  }

  if (layout.calloutBox) {
    parts.push(renderDiagramCalloutHtml('flow-callout', layout.calloutBox, slide.callout, theme, box));
  }

  return parts.join('');
}

// =========================================================================
// 3. SEQUENCE DIAGRAM LAYOUT ENGINE
// =========================================================================

export const stripLeadingSequencePrefix = (label) => {
  const raw = String(label ?? '').trim();
  if (!raw) return '';
  const stripped = raw.replace(/^(?:\s*(?:(?:step|步骤)\s*\d{1,2}\s*[:：.、\-—]\s*|\d{1,2}\s*[.、:：)\]]\s*|[①②③④⑤⑥⑦⑧⑨⑩]\s*))+/iu, '').trim();
  return stripped || raw;
};

export function computeSequenceLayout(slide, topY, contentH, opts = {}) {
  const embedded = Boolean(opts?.embedded);
  const hasCallout = Boolean(slide.callout) && !embedded;
  const calloutH = hasCallout ? 0.64 : 0;
  const areaX = Number.isFinite(opts?.areaX) ? opts.areaX : 0.72;
  const areaW = Number.isFinite(opts?.areaW) ? opts.areaW : 11.88;
  const rightEdge = embedded ? areaX + areaW - 0.04 : 12.92;
  const leftEdge = embedded ? areaX + 0.04 : 0.38;
  const diagramH = contentH - (hasCallout ? calloutH + 0.18 : 0);

  const actorCount = slide.actors.length;
  const actorW = Math.min(2.05, (areaW - 0.25 * (actorCount - 1)) / actorCount);
  const actorH = embedded && contentH < 3.2 ? 0.52 : 0.64;
  const stepX = actorCount > 1 ? (areaW - actorW) / (actorCount - 1) : 0;

  const actorMap = new Map();
  const actors = slide.actors.map((actor, idx) => {
    const x = actorCount === 1 ? areaX + (areaW - actorW) / 2 : areaX + idx * stepX;
    const placed = { ...actor, index: idx, x, y: topY, w: actorW, h: actorH, cx: x + actorW / 2 };
    actorMap.set(actor.id, placed);
    return placed;
  });

  const lifelineTopY = topY + actorH + 0.04;
  const lifelineBottomY = topY + diagramH - 0.12;
  const msgAreaTop = lifelineTopY + (embedded && contentH < 3.2 ? 0.28 : 0.38);
  const msgAreaH = Math.max(0.65, lifelineBottomY - msgAreaTop - 0.16);
  const msgCount = slide.messages.length;
  const msgStepY = msgCount > 1 ? msgAreaH / (msgCount - 1) : 0;

  const messages = slide.messages.map((msg, idx) => {
    const cleanLabel = stripLeadingSequencePrefix(msg.label);
    const src = actorMap.get(msg.from);
    const dst = actorMap.get(msg.to);
    const y = msgCount === 1 ? msgAreaTop + msgAreaH * 0.4 : msgAreaTop + idx * msgStepY;
    const isSelf = src && dst && src.id === dst.id;
    let points = [];
    let labelPos = { x: areaX + areaW / 2, y: y - 0.19 };
    if (src && dst) {
      if (isSelf) {
        const loopW = Math.min(0.85, stepX * 0.42 || 0.78);
        const loopH = Math.min(0.28, (msgStepY || 0.4) * 0.45);
        const labelText = `${idx + 1}. ${cleanLabel}`;
        const estPillW = Math.min(4.6, Math.max(1.15, visualUnits(labelText) * 0.132 + 0.40));
        const flipLeft = (src.cx + loopW + 0.08 + estPillW > rightEdge) && (src.cx - loopW - 0.08 - estPillW >= leftEdge);
        if (flipLeft) {
          points = [
            { x: src.cx, y },
            { x: src.cx - loopW, y },
            { x: src.cx - loopW, y: y + loopH },
            { x: src.cx, y: y + loopH }
          ];
          labelPos = { x: src.cx - loopW - 0.08, y: y + loopH / 2, align: 'right' };
        } else {
          points = [
            { x: src.cx, y },
            { x: src.cx + loopW, y },
            { x: src.cx + loopW, y: y + loopH },
            { x: src.cx, y: y + loopH }
          ];
          labelPos = { x: src.cx + loopW + 0.08, y: y + loopH / 2, align: 'left' };
        }
      } else {
        points = [{ x: src.cx, y }, { x: dst.cx, y }];
        labelPos = { x: (src.cx + dst.cx) / 2, y: y - 0.19, align: 'center' };
      }
    }
    return { ...msg, label: cleanLabel, number: idx + 1, src, dst, isSelf, y, points, labelPos };
  }).filter((m) => m.src && m.dst);

  const rawPhases = Array.isArray(slide.phases) ? slide.phases : [];
  const phaseBands = [];
  for (let pi = 0; pi < rawPhases.length; pi += 1) {
    const p = rawPhases[pi];
    if (!p || typeof p !== 'object' || !p.title) continue;
    const fromStep = Math.max(1, Math.min(messages.length || 1, Number(p.fromStep) || 1));
    const toStep = Math.max(fromStep, Math.min(messages.length || 1, Number(p.toStep) || fromStep));
    const matching = messages.filter((m) => m.number >= fromStep && m.number <= toStep);
    if (!matching.length) continue;
    const minMsgY = Math.min(...matching.map((m) => Math.min(...m.points.map((pt) => pt.y))));
    const maxMsgY = Math.max(...matching.map((m) => Math.max(...m.points.map((pt) => pt.y))));
    const bandTop = Math.max(lifelineTopY + 0.04, minMsgY - (embedded ? 0.24 : 0.30));
    const bandBottom = Math.min(lifelineBottomY - 0.02, maxMsgY + (embedded ? 0.14 : 0.18));
    if (bandBottom <= bandTop + 0.08) continue;
    phaseBands.push({
      index: pi,
      title: p.title,
      fromStep,
      toStep,
      tone: p.tone || '',
      x: Math.max(leftEdge, areaX - 0.04),
      y: bandTop,
      w: Math.min(rightEdge - Math.max(leftEdge, areaX - 0.04), areaW + 0.08),
      h: bandBottom - bandTop
    });
  }

  // Compute merged lifeline activation intervals for active sender/receiver steps
  const activationsByActor = new Map();
  const addActivation = (actorId, startY, endY) => {
    if (!actorId) return;
    if (!activationsByActor.has(actorId)) activationsByActor.set(actorId, []);
    activationsByActor.get(actorId).push({ startY, endY });
  };
  const actPad = Math.min(0.11, (msgStepY || 0.4) * 0.22);
  for (const msg of messages) {
    const minY = Math.min(...msg.points.map((pt) => pt.y));
    const maxY = Math.max(...msg.points.map((pt) => pt.y));
    addActivation(msg.src.id, Math.max(lifelineTopY, minY - actPad), Math.min(lifelineBottomY, maxY + actPad));
    if (msg.dst.id !== msg.src.id) {
      addActivation(msg.dst.id, Math.max(lifelineTopY, minY - actPad), Math.min(lifelineBottomY, maxY + actPad));
    }
  }
  const activations = [];
  const mergeGap = Math.max(0.16, (msgStepY || 0.4) * 0.55);
  for (const actor of actors) {
    const spans = (activationsByActor.get(actor.id) || []).sort((a, b) => a.startY - b.startY);
    const merged = [];
    for (const sp of spans) {
      const prev = merged[merged.length - 1];
      if (prev && sp.startY <= prev.endY + mergeGap) {
        prev.endY = Math.max(prev.endY, sp.endY);
      } else {
        merged.push({ ...sp });
      }
    }
    for (const sp of merged) {
      activations.push({
        actorId: actor.id,
        x: actor.cx - 0.055,
        y: sp.startY,
        w: 0.11,
        h: Math.max(0.16, sp.endY - sp.startY),
        tone: actor.tone || ''
      });
    }
  }

  return {
    actors,
    lifelineTopY,
    lifelineBottomY,
    messages,
    phaseBands,
    activations,
    calloutBox: hasCallout ? { x: areaX, y: topY + diagramH + 0.18, w: areaW, h: calloutH } : null
  };
}

export function renderSequenceToPptx(slideObj, slide, deck, topY, contentH, opts = {}) {
  const { theme } = deck;
  const embedded = Boolean(opts?.embedded);
  const layout = computeSequenceLayout(slide, topY, contentH, opts);
  const areaX = Number.isFinite(opts?.areaX) ? opts.areaX : 0.72;
  const areaW = Number.isFinite(opts?.areaW) ? opts.areaW : 11.88;
  const minPillX = embedded ? areaX + 0.02 : 0.38;
  const maxPillRight = embedded ? areaX + areaW - 0.02 : 12.95;
  const cjk = fontCjkOf(theme);

  // 0. Optional phase grouping bands behind lifelines
  for (const band of layout.phaseBands || []) {
    const bTone = resolveDiagramTone(band.tone || 'neutral', theme, band.index);
    const fillHex = theme.isDark ? mixHex(theme.surface, bTone.stroke, 0.10) : mixHex(theme.bg, bTone.fill, 0.55);
    slideObj.addShape('roundRect', {
      x: band.x, y: band.y, w: band.w, h: band.h, rectRadius: 0.05,
      fill: { color: fillHex },
      line: { color: mixHex(theme.border, bTone.stroke, 0.45), width: 0.85, dashType: 'dash' }
    });
    const badgeW = Math.min(2.1, Math.max(0.68, visualUnits(band.title) * 0.11 + 0.22));
    slideObj.addShape('roundRect', {
      x: band.x + 0.06, y: band.y + 0.04, w: badgeW, h: 0.19, rectRadius: 0.04,
      fill: { color: bTone.stroke }, line: { type: 'none' }
    });
    slideObj.addText(band.title, {
      x: band.x + 0.09, y: band.y + 0.04, w: badgeW - 0.06, h: 0.19,
      fontFace: cjk, fontSize: 7.2, bold: true, color: onColorFor(bTone.stroke), align: 'center', valign: 'middle', margin: 0
    });
  }

  // 1. Lifelines & activation bars
  for (const actor of layout.actors) {
    addPptxSegment(slideObj, actor.cx, layout.lifelineTopY, actor.cx, layout.lifelineBottomY, {
      color: theme.border, width: 1.2, dashType: 'dash'
    });
  }
  for (const act of layout.activations || []) {
    const aTone = resolveDiagramTone(act.tone || 'secondary', theme, 0);
    slideObj.addShape('rect', {
      x: act.x, y: act.y, w: act.w, h: act.h,
      fill: { color: theme.isDark ? mixHex(theme.surfaceAlt, aTone.stroke, 0.35) : aTone.fill },
      line: { color: aTone.stroke, width: 0.75 }
    });
  }

  const actorBox = diagramBoxShape(deck, 0.08);
  const cbBox = diagramBoxShape(deck, 0.06);

  // 2. Actor header boxes
  for (const actor of layout.actors) {
    const tone = resolveDiagramTone(actor.tone, theme, actor.index);
    slideObj.addShape(actorBox.shape, {
      x: actor.x, y: actor.y, w: actor.w, h: actor.h, ...actorBox.extra,
      fill: { color: tone.fill },
      line: { color: tone.stroke, width: 1.5 }
    });
    slideObj.addText(actor.label, {
      x: actor.x + 0.08, y: actor.y + 0.06, w: actor.w - 0.16, h: actor.detail ? actor.h * 0.52 : actor.h - 0.12,
      fontFace: cjk, fontSize: 11.5, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
    });
    if (actor.detail) {
      slideObj.addText(actor.detail, {
        x: actor.x + 0.08, y: actor.y + actor.h * 0.54, w: actor.w - 0.16, h: actor.h * 0.40,
        fontFace: cjk, fontSize: 8.5, color: theme.muted, align: 'center', valign: 'top', margin: 0
      });
    }
  }

  // 3. Numbered message arrows
  const defaultEdgeColor = defaultEdgeColorOf(theme);
  for (const msg of layout.messages) {
    const color = msg.tone ? resolveDiagramTone(msg.tone, theme).stroke : (msg.style === 'dashed' ? theme.muted : defaultEdgeColor);
    addPptxPolyline(slideObj, msg.points, {
      color,
      width: 1.6,
      dashType: msg.style === 'dashed' ? 'dash' : 'solid',
      bidirectional: Boolean(msg.bidirectional)
    });
    const text = `${msg.number}. ${msg.label}`;
    const rawPillW = visualUnits(text) * 0.132 + 0.40;
    const pillW = Math.min(4.6, Math.max(1.15, rawPillW));
    const needsCompactFont = rawPillW > 4.6;
    const pillH = needsCompactFont ? 0.32 : 0.25;
    const rawPillX = msg.labelPos.align === 'left'
      ? msg.labelPos.x
      : (msg.labelPos.align === 'right' ? msg.labelPos.x - pillW : msg.labelPos.x - pillW / 2);
    const pillX = Math.max(minPillX, Math.min(maxPillRight - pillW, rawPillX));
    const pillY = msg.labelPos.y - pillH / 2 - (needsCompactFont && !msg.isSelf ? 0.03 : 0);
    slideObj.addShape('roundRect', {
      x: pillX, y: pillY, w: pillW, h: pillH, rectRadius: 0.12,
      fill: { color: theme.bg }, line: { color, width: 0.75 }
    });
    slideObj.addText(text, {
      x: pillX + 0.08, y: pillY, w: pillW - 0.16, h: pillH,
      fontFace: cjk, fontSize: needsCompactFont ? 8.0 : 9, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
    });
  }

  if (layout.calloutBox) {
    renderDiagramCalloutPptx(slideObj, layout.calloutBox, slide.callout, theme, cbBox);
  }
}

export function renderSequenceHtml(slide, deck, topIn, contentHIn, { inToPx, box }, opts = {}) {
  const { theme } = deck;
  const embedded = Boolean(opts?.embedded);
  const layout = computeSequenceLayout(slide, topIn, contentHIn, opts);
  const idSuffix = opts?.zoneId ? `-${opts.zoneId}` : '';
  const areaX = Number.isFinite(opts?.areaX) ? opts.areaX : 0.72;
  const areaW = Number.isFinite(opts?.areaW) ? opts.areaW : 11.88;
  const minLeftPx = embedded ? areaX * (1280 / 13.333) + 4 : 36;
  const maxRightPx = embedded ? (areaX + areaW) * (1280 / 13.333) - 4 : 1244;
  const scaleX = 1280 / 13.333;
  const scaleY = 720 / 7.5;
  const parts = [];

  const defs = [];
  const underLayer = [];
  const lines = [];
  const labels = [];

  for (const band of layout.phaseBands || []) {
    const bTone = resolveDiagramTone(band.tone || 'neutral', theme, band.index);
    const fillHex = theme.isDark ? mixHex(theme.surface, bTone.stroke, 0.10) : mixHex(theme.bg, bTone.fill, 0.55);
    const bx = band.x * scaleX;
    const by = band.y * scaleY;
    const bw = band.w * scaleX;
    const bh = band.h * scaleY;
    const badgeW = Math.min(200, Math.max(64, Math.round(visualUnits(band.title) * 10.6 + 20)));
    underLayer.push(`<g>
      <rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="6" fill="${hexCss(fillHex)}" stroke="${hexCss(mixHex(theme.border, bTone.stroke, 0.45))}" stroke-width="1" stroke-dasharray="5 4"/>
      <rect x="${(bx + 6).toFixed(1)}" y="${(by + 4).toFixed(1)}" width="${badgeW}" height="18" rx="4" fill="${hexCss(bTone.stroke)}"/>
      <text x="${(bx + 6 + badgeW / 2).toFixed(1)}" y="${(by + 16.5).toFixed(1)}" text-anchor="middle" fill="${hexCss(onColorFor(bTone.stroke))}" font-size="10.2" font-weight="700">${escapeHtml(band.title)}</text>
    </g>`);
  }

  for (const actor of layout.actors) {
    lines.push(`<line x1="${(actor.cx * scaleX).toFixed(1)}" y1="${(layout.lifelineTopY * scaleY).toFixed(1)}" x2="${(actor.cx * scaleX).toFixed(1)}" y2="${(layout.lifelineBottomY * scaleY).toFixed(1)}" stroke="${hexCss(theme.border)}" stroke-width="1.8" stroke-dasharray="6 5"/>`);
  }
  for (const act of layout.activations || []) {
    const aTone = resolveDiagramTone(act.tone || 'secondary', theme, 0);
    const fillHex = theme.isDark ? mixHex(theme.surfaceAlt, aTone.stroke, 0.35) : aTone.fill;
    lines.push(`<rect x="${(act.x * scaleX).toFixed(1)}" y="${(act.y * scaleY).toFixed(1)}" width="${(act.w * scaleX).toFixed(1)}" height="${(act.h * scaleY).toFixed(1)}" rx="2" fill="${hexCss(fillHex)}" stroke="${hexCss(aTone.stroke)}" stroke-width="1"/>`);
  }

  const defaultEdgeColor = defaultEdgeColorOf(theme);
  layout.messages.forEach((msg, idx) => {
    const color = msg.tone ? resolveDiagramTone(msg.tone, theme).stroke : (msg.style === 'dashed' ? theme.muted : defaultEdgeColor);
    const markerId = `seq-arr-${slide.index}${idSuffix}-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    lines.push(svgPolyline(msg.points, { color, width: 2.2, dashed: msg.style === 'dashed', markerId, bidirectional: Boolean(msg.bidirectional), scaleX, scaleY }));
    const text = `${msg.number}. ${msg.label}`;
    const w = Math.min(440, Math.max(108, Math.round(visualUnits(text) * 12.6 + 34)));
    const rawLeft = msg.labelPos.align === 'left'
      ? msg.labelPos.x * scaleX
      : (msg.labelPos.align === 'right' ? msg.labelPos.x * scaleX - w : msg.labelPos.x * scaleX - w / 2);
    const rectLeft = Math.max(minLeftPx, Math.min(maxRightPx - w, rawLeft));
    const cx = rectLeft + w / 2;
    const cy = msg.labelPos.y * scaleY;
    labels.push(`<g>
      <rect data-svg-box="seq-msg-${msg.number}" x="${rectLeft.toFixed(1)}" y="${(cy - 12).toFixed(1)}" width="${w}" height="24" rx="12" fill="${hexCss(theme.bg)}" stroke="${hexCss(color)}" stroke-width="1.1"/>
      <text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" fill="${hexCss(theme.title)}" font-size="11.5" font-weight="700">${escapeHtml(text)}</text>
    </g>`);
  });

  if (underLayer.length) {
    parts.push(`<svg class="diag-overlay under" viewBox="0 0 1280 720" width="1280" height="720">${underLayer.join('')}</svg>`);
  }
  parts.push(`<svg class="diag-overlay" viewBox="0 0 1280 720" width="1280" height="720"><defs>${defs.join('')}</defs>${lines.join('')}${labels.join('')}</svg>`);

  for (const actor of layout.actors) {
    const tone = resolveDiagramTone(actor.tone, theme, actor.index);
    parts.push(box(`seq-${actor.id}`, actor.x, actor.y, actor.w, actor.h,
      `padding:6px 10px;background:${hexCss(tone.fill)};border:2px solid ${hexCss(tone.stroke)};display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;`,
      `<div class="diag-node-title">${escapeHtml(actor.label)}</div>${actor.detail ? `<div class="diag-node-detail">${escapeHtml(actor.detail)}</div>` : ''}`));
  }

  if (layout.calloutBox) {
    parts.push(renderDiagramCalloutHtml('seq-callout', layout.calloutBox, slide.callout, theme, box));
  }

  return parts.join('');
}

// =========================================================================
// 3B. HORIZONTAL DOMAIN TOPOLOGY / AS-IS -> TO-BE DIAGRAM ENGINE
// =========================================================================

const topologyNodeWeight = (node) => {
  const bulletsCount = Array.isArray(node.bullets) ? Math.min(4, node.bullets.length) : 0;
  const detailLines = node.detail ? Math.max(1, Math.min(2, Math.ceil(visualUnits(node.detail) / 22))) : 0;
  return 1.0 + detailLines * 0.55 + bulletsCount * 0.62 + (node.badge || node.status ? 0.30 : 0);
};

const topologyBorderSemantic = (node, theme) => {
  const statusStr = String(node.status || '');
  if (node.emphasis || /新建|新增|核心|重点|new|core|target/iu.test(statusStr)) {
    return { color: theme.accent, width: 1.9, widthPx: 2.2, pillColor: theme.accent };
  }
  if (/改造|升级|演进|to-be|upgrade|refactor|enhance/iu.test(statusStr) || node.tone === 'secondary') {
    const col = theme.accentSecondary || theme.title;
    return { color: col, width: 1.6, widthPx: 2.0, pillColor: col };
  }
  if (node.tone && node.tone !== 'neutral') {
    const col = resolveDiagramTone(node.tone, theme).stroke;
    return { color: col, width: 1.5, widthPx: 1.8, pillColor: col };
  }
  return { color: theme.border, width: 0.95, widthPx: 1.2, pillColor: theme.muted };
};

export function computeTopologyLayout(slide, topY, contentH, opts = {}) {
  const embedded = Boolean(opts?.embedded);
  const areaX = Number.isFinite(opts?.areaX) ? opts.areaX : 0.72;
  const areaW = Number.isFinite(opts?.areaW) ? opts.areaW : 11.88;
  const hasLegend = Array.isArray(slide.legend) && slide.legend.length > 0;
  const hasCallout = Boolean(slide.callout) && !embedded;
  const hasBottomBar = Boolean(slide.bottomBar);
  const stages = Array.isArray(slide.stages) ? slide.stages : [];
  const stageCount = Math.max(1, stages.length);
  const rawEdges = Array.isArray(slide.edges) ? slide.edges : [];

  const legendH = hasLegend ? (embedded ? 0.22 : 0.26) : 0;
  const legendGap = hasLegend ? 0.06 : 0;
  const calloutH = hasCallout ? 0.58 : 0;
  const calloutGap = hasCallout ? 0.14 : 0;
  const mainTopY = topY + legendH + legendGap;
  const mainAvailH = Math.max(1.2, contentH - (hasLegend ? legendH + legendGap : 0) - (hasCallout ? calloutH + calloutGap : 0));

  const bottomBarH = hasBottomBar
    ? Math.min(embedded ? 0.86 : 1.04, Math.max(0.58, mainAvailH * (Array.isArray(slide.bottomBar.nodes) && slide.bottomBar.nodes.length ? 0.25 : 0.20)))
    : 0;
  // Pre-count skip-stage return edges so concentric outer corridors never cut through stage borders
  const idToStageIdx = new Map();
  stages.forEach((st, sIdx) => {
    if (st.id) idToStageIdx.set(st.id, sIdx);
    for (const n of Array.isArray(st.nodes) ? st.nodes : []) {
      if (n.id) idToStageIdx.set(n.id, sIdx);
    }
  });
  const skipEdgeIndices = [];
  rawEdges.forEach((edge, idx) => {
    const sLi = idToStageIdx.get(edge.from);
    const dLi = idToStageIdx.get(edge.to);
    if (typeof sLi === 'number' && typeof dLi === 'number' && Math.abs(dLi - sLi) > 1) {
      skipEdgeIndices.push({ idx, span: Math.abs(dLi - sLi) });
    }
  });
  skipEdgeIndices.sort((a, b) => a.span - b.span || a.idx - b.idx);
  const skipSlotByIdx = new Map(skipEdgeIndices.map((item, slot) => [item.idx, slot]));
  const skipCount = skipEdgeIndices.length;

  const bottomBarGap = hasBottomBar
    ? (rawEdges.length || skipCount ? Math.max(embedded ? 0.28 : 0.34, skipCount > 1 ? 0.28 + (skipCount - 1) * 0.20 : 0) : 0.16)
    : 0;
  const skipCorridorReserve = !hasBottomBar && skipCount > 0
    ? Math.min(0.76, 0.32 + (skipCount - 1) * 0.22)
    : 0;
  const stagesH = Math.max(0.95, mainAvailH - (hasBottomBar ? bottomBarH + bottomBarGap : skipCorridorReserve));

  const hasLabeledEdges = rawEdges.some((e) => Boolean(e.label));
  const stageGap = stageCount <= 1
    ? 0
    : (stageCount === 2
      ? (hasLabeledEdges ? Math.min(0.68, areaW * 0.07) : Math.min(0.46, areaW * 0.045))
      : (hasLabeledEdges ? (embedded ? 0.40 : 0.48) : (embedded ? 0.24 : 0.32)));

  const weights = stages.map((st) => (Number.isFinite(st.weight) && st.weight > 0 ? st.weight : 1));
  const weightSum = weights.reduce((a, b) => a + b, 0) || 1;
  const usableStagesW = Math.max(1.2, areaW - stageGap * (stageCount - 1));

  const entityMap = new Map();
  let curX = areaX;

  const placedStages = stages.map((stage, sIdx) => {
    const sw = (usableStagesW * weights[sIdx]) / weightSum;
    const sx = curX;
    curX += sw + stageGap;

    const headerH = stage.subtitle ? (embedded && stagesH < 2.2 ? 0.42 : 0.50) : (embedded && stagesH < 2.2 ? 0.32 : 0.38);
    const padX = embedded ? 0.10 : 0.14;
    const padTop = 0.09;
    const padBot = 0.10;
    const innerX = sx + padX;
    const innerW = Math.max(0.6, sw - padX * 2);
    const innerY = mainTopY + headerH + padTop;
    const innerH = Math.max(0.45, stagesH - headerH - padTop - padBot);

    const nodes = Array.isArray(stage.nodes) ? stage.nodes : [];
    const nodeCount = nodes.length;
    const hasBullets = nodes.some((n) => Array.isArray(n.bullets) && n.bullets.length > 0);
    const cols = Number.isInteger(stage.columns) && stage.columns >= 1
      ? Math.min(Math.max(1, nodeCount), stage.columns)
      : (!hasBullets && nodeCount >= 4 && sw >= 3.3 ? 2 : 1);
    const rows = Math.max(1, Math.ceil(nodeCount / cols));
    const colGap = cols >= 2 ? 0.10 : 0;
    const rowGap = rows >= 4 ? 0.07 : (rows >= 3 ? 0.09 : 0.12);
    const availRowsH = Math.max(0.28, innerH - rowGap * (rows - 1));

    const rowWeights = [];
    for (let r = 0; r < rows; r += 1) {
      let rw = 1;
      for (let c = 0; c < cols; c += 1) {
        const n = nodes[r * cols + c];
        if (n) rw = Math.max(rw, topologyNodeWeight(n));
      }
      rowWeights.push(rw);
    }
    const rowWeightSum = rowWeights.reduce((a, b) => a + b, 0) || 1;
    let ny = innerY;
    const placedNodes = [];
    for (let r = 0; r < rows; r += 1) {
      const rh = (availRowsH * rowWeights[r]) / rowWeightSum;
      const itemsInRow = r === rows - 1 ? nodeCount - r * cols : cols;
      const nw = (innerW - colGap * (Math.max(1, itemsInRow) - 1)) / Math.max(1, itemsInRow);
      for (let c = 0; c < itemsInRow; c += 1) {
        const node = nodes[r * cols + c];
        const nx = innerX + c * (nw + colGap);
        const placed = {
          ...node,
          stageIndex: sIdx,
          stageId: stage.id,
          x: nx,
          y: ny,
          w: nw,
          h: rh,
          cx: nx + nw / 2,
          cy: ny + rh / 2
        };
        if (node.id) entityMap.set(node.id, placed);
        placedNodes.push(placed);
      }
      ny += rh + rowGap;
    }

    const stageBox = {
      ...stage,
      stageIndex: sIdx,
      x: sx,
      y: mainTopY,
      w: sw,
      h: stagesH,
      headerH,
      cx: sx + sw / 2,
      cy: mainTopY + stagesH / 2,
      nodes: placedNodes,
      isStage: true
    };
    if (stage.id) entityMap.set(stage.id, stageBox);
    return stageBox;
  });

  let bottomBarBox = null;
  if (hasBottomBar) {
    const bb = slide.bottomBar;
    const bbY = mainTopY + stagesH + bottomBarGap;
    const bbNodes = Array.isArray(bb.nodes) ? bb.nodes : [];
    const bbHeaderH = bbNodes.length > 0 ? 0.28 : 0;
    const bbInnerX = areaX + 0.14;
    const bbInnerW = areaW - 0.28;
    const bbGapX = 0.14;
    const bbNodeW = bbNodes.length > 0 ? (bbInnerW - bbGapX * (bbNodes.length - 1)) / bbNodes.length : 0;
    const bbNodeY = bbY + bbHeaderH + 0.06;
    const bbNodeH = Math.max(0.26, bottomBarH - bbHeaderH - 0.13);
    const placedBbNodes = bbNodes.map((n, idx) => {
      const nx = bbInnerX + idx * (bbNodeW + bbGapX);
      const placed = {
        ...n,
        isBottomNode: true,
        x: nx,
        y: bbNodeY,
        w: bbNodeW,
        h: bbNodeH,
        cx: nx + bbNodeW / 2,
        cy: bbNodeY + bbNodeH / 2
      };
      if (n.id) entityMap.set(n.id, placed);
      return placed;
    });
    bottomBarBox = {
      ...bb,
      x: areaX,
      y: bbY,
      w: areaW,
      h: bottomBarH,
      headerH: bbHeaderH,
      cx: areaX + areaW / 2,
      cy: bbY + bottomBarH / 2,
      nodes: placedBbNodes,
      isBottomBar: true
    };
    if (bb.id) entityMap.set(bb.id, bottomBarBox);
  }

  // Orthogonal routing across stages, within stages, and to/from bottomBar with port spreading & pill de-confliction
  const horizontalBuckets = new Map();
  const verticalBuckets = new Map();
  const resolved = [];
  rawEdges.forEach((edge, idx) => {
    const src = entityMap.get(edge.from);
    const dst = entityMap.get(edge.to);
    if (!src || !dst) return;
    const slot = { edge, idx, src, dst, srcX: src.cx, srcY: src.cy, dstX: dst.cx, dstY: dst.cy };
    const slotIdx = resolved.length;
    resolved.push(slot);
    const touchesBottom = Boolean(src.isBottomBar || src.isBottomNode || dst.isBottomBar || dst.isBottomNode);
    const sameStage = !touchesBottom && typeof src.stageIndex === 'number' && src.stageIndex === dst.stageIndex;
    if (touchesBottom || sameStage) {
      const goingDown = src.cy <= dst.cy;
      const sKey = `${edge.from}:${goingDown ? 'bottom' : 'top'}`;
      const dKey = `${edge.to}:${goingDown ? 'top' : 'bottom'}`;
      if (!verticalBuckets.has(sKey)) verticalBuckets.set(sKey, []);
      if (!verticalBuckets.has(dKey)) verticalBuckets.set(dKey, []);
      verticalBuckets.get(sKey).push({ slotIdx, isSrc: true, otherX: dst.cx });
      verticalBuckets.get(dKey).push({ slotIdx, isSrc: false, otherX: src.cx });
    } else {
      const leftToRight = src.cx <= dst.cx;
      const sKey = `${edge.from}:${leftToRight ? 'right' : 'left'}`;
      const dKey = `${edge.to}:${leftToRight ? 'left' : 'right'}`;
      if (!horizontalBuckets.has(sKey)) horizontalBuckets.set(sKey, []);
      if (!horizontalBuckets.has(dKey)) horizontalBuckets.set(dKey, []);
      horizontalBuckets.get(sKey).push({ slotIdx, isSrc: true, otherY: dst.cy });
      horizontalBuckets.get(dKey).push({ slotIdx, isSrc: false, otherY: src.cy });
    }
  });

  for (const list of horizontalBuckets.values()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => a.otherY - b.otherY || a.slotIdx - b.slotIdx);
    list.forEach((item, pos) => {
      const slot = resolved[item.slotIdx];
      const entity = item.isSrc ? slot.src : slot.dst;
      const frac = 0.28 + (0.44 * pos) / (list.length - 1);
      const py = entity.y + entity.h * frac;
      if (item.isSrc) slot.srcY = py;
      else slot.dstY = py;
    });
  }
  for (const list of verticalBuckets.values()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => a.otherX - b.otherX || a.slotIdx - b.slotIdx);
    list.forEach((item, pos) => {
      const slot = resolved[item.slotIdx];
      const entity = item.isSrc ? slot.src : slot.dst;
      const frac = 0.24 + (0.52 * pos) / (list.length - 1);
      const px = entity.x + entity.w * frac;
      if (item.isSrc) slot.srcX = px;
      else slot.dstX = px;
    });
  }

  const placedLabels = [];
  const edges = resolved.map((slot) => {
    const { edge, idx, src, dst } = slot;
    const touchesBottom = Boolean(src.isBottomBar || src.isBottomNode || dst.isBottomBar || dst.isBottomNode);
    const sameStage = !touchesBottom && typeof src.stageIndex === 'number' && src.stageIndex === dst.stageIndex;
    let points;
    let labelPos;
    if (touchesBottom) {
      const goingDown = src.cy <= dst.cy;
      const y1 = goingDown ? src.y + src.h : src.y;
      const y2 = goingDown ? dst.y : dst.y + dst.h;
      const gapMidY = bottomBarBox ? (mainTopY + stagesH + bottomBarBox.y) / 2 : (y1 + y2) / 2;
      if (Math.abs(slot.srcX - slot.dstX) < 0.08) {
        points = [{ x: slot.srcX, y: y1 }, { x: slot.srcX, y: y2 }];
        labelPos = { x: slot.srcX, y: gapMidY };
      } else {
        points = [
          { x: slot.srcX, y: y1 },
          { x: slot.srcX, y: gapMidY },
          { x: slot.dstX, y: gapMidY },
          { x: slot.dstX, y: y2 }
        ];
        labelPos = { x: (slot.srcX + slot.dstX) / 2, y: gapMidY };
      }
    } else if (sameStage) {
      const goingDown = src.cy <= dst.cy;
      const y1 = goingDown ? src.y + src.h : src.y;
      const y2 = goingDown ? dst.y : dst.y + dst.h;
      points = [{ x: slot.srcX, y: y1 }, { x: slot.dstX, y: y2 }];
      labelPos = { x: (slot.srcX + slot.dstX) / 2, y: (y1 + y2) / 2 };
    } else {
      const leftToRight = src.cx <= dst.cx;
      const x1 = leftToRight ? src.x + src.w : src.x;
      const x2 = leftToRight ? dst.x : dst.x + dst.w;
      const srcStage = !src.isStage && typeof src.stageIndex === 'number' ? placedStages[src.stageIndex] : null;
      const dstStage = !dst.isStage && typeof dst.stageIndex === 'number' ? placedStages[dst.stageIndex] : null;
      const span = srcStage && dstStage ? Math.abs(dstStage.stageIndex - srcStage.stageIndex) : 1;
      const midX = span === 1 && srcStage && dstStage
        ? (leftToRight ? (srcStage.x + srcStage.w + dstStage.x) / 2 : (dstStage.x + dstStage.w + srcStage.x) / 2)
        : (x1 + x2) / 2;
      if (span > 1) {
        const skipSlot = skipSlotByIdx.get(idx) ?? 0;
        const corridorY = hasBottomBar
          ? mainTopY + stagesH + (skipCount > 1
            ? bottomBarGap * (0.26 + (0.48 * skipSlot) / (skipCount - 1))
            : bottomBarGap * 0.48)
          : mainTopY + stagesH + 0.16 + skipSlot * 0.22;
        points = [
          { x: src.cx, y: src.y + src.h },
          { x: src.cx, y: corridorY },
          { x: dst.cx, y: corridorY },
          { x: dst.cx, y: dst.y + dst.h }
        ];
        labelPos = { x: (src.cx + dst.cx) / 2, y: corridorY };
      } else if (Math.abs(slot.srcY - slot.dstY) < 0.08) {
        points = [{ x: x1, y: slot.srcY }, { x: x2, y: slot.dstY }];
        labelPos = { x: midX, y: slot.srcY - 0.16 };
      } else {
        points = [
          { x: x1, y: slot.srcY },
          { x: midX, y: slot.srcY },
          { x: midX, y: slot.dstY },
          { x: x2, y: slot.dstY }
        ];
        labelPos = { x: midX, y: (slot.srcY + slot.dstY) / 2 };
      }
    }

    if (edge.label && labelPos) {
      const pillW = estimateEdgePillW(edge.label, true);
      const pillH = 0.20;
      let lx = labelPos.x;
      let ly = labelPos.y;
      const collides = (cx, cy) => placedLabels.some((r) => (
        Math.abs(cx - r.cx) < (pillW + r.w) / 2 + 0.05 && Math.abs(cy - r.cy) < (pillH + r.h) / 2 + 0.04
      ));
      if (collides(lx, ly)) {
        for (const dy of [-0.24, 0.24, -0.46, 0.46]) {
          if (!collides(lx, ly + dy)) {
            ly += dy;
            break;
          }
        }
      }
      labelPos = { x: lx, y: ly };
      placedLabels.push({ cx: lx, cy: ly, w: pillW, h: pillH });
    }

    return { ...edge, index: idx, points, labelPos };
  });

  // Synthesize subtle internal sub-pipeline arrows inside stages that opt into stage.internalFlow
  const explicitSameStagePairs = new Set(
    rawEdges
      .filter((e) => {
        const s = entityMap.get(e.from);
        const d = entityMap.get(e.to);
        return s && d && typeof s.stageIndex === 'number' && s.stageIndex === d.stageIndex;
      })
      .map((e) => `${e.from}->${e.to}`)
  );
  for (const stage of placedStages) {
    const flow = String(stage.internalFlow || '').toLowerCase();
    if (!flow || flow === 'none' || stage.nodes.length < 2) continue;
    for (let ni = 0; ni < stage.nodes.length - 1; ni += 1) {
      const a = stage.nodes[ni];
      const b = stage.nodes[ni + 1];
      if (explicitSameStagePairs.has(`${a.id}->${b.id}`) || explicitSameStagePairs.has(`${b.id}->${a.id}`)) continue;
      const sameCol = Math.abs(a.cx - b.cx) < 0.15;
      const sameRow = Math.abs(a.cy - b.cy) < 0.15;
      if ((flow === 'down' || flow === 'vertical') && sameCol && b.y > a.y + a.h) {
        edges.push({
          from: a.id,
          to: b.id,
          label: '',
          style: 'solid',
          tone: stage.tone && stage.tone !== 'neutral' ? stage.tone : '',
          internal: true,
          index: edges.length,
          points: [{ x: a.cx, y: a.y + a.h }, { x: b.cx, y: b.y }],
          labelPos: { x: a.cx, y: (a.y + a.h + b.y) / 2 }
        });
      } else if (flow === 'right' && sameRow && b.x > a.x + a.w) {
        edges.push({
          from: a.id,
          to: b.id,
          label: '',
          style: 'solid',
          tone: stage.tone && stage.tone !== 'neutral' ? stage.tone : '',
          internal: true,
          index: edges.length,
          points: [{ x: a.x + a.w, y: a.cy }, { x: b.x, y: b.cy }],
          labelPos: { x: (a.x + a.w + b.x) / 2, y: a.cy }
        });
      }
    }
  }

  return {
    stages: placedStages,
    bottomBarBox,
    edges,
    legendBox: hasLegend ? { x: areaX, y: topY, w: areaW, h: legendH } : null,
    calloutBox: hasCallout ? { x: areaX, y: topY + contentH - calloutH, w: areaW, h: calloutH } : null
  };
}

export function renderTopologyToPptx(slideObj, slide, deck, topY, contentH, opts = {}) {
  const { theme } = deck;
  const embedded = Boolean(opts?.embedded);
  const layout = computeTopologyLayout(slide, topY, contentH, opts);
  const areaX = Number.isFinite(opts?.areaX) ? opts.areaX : 0.72;
  const areaW = Number.isFinite(opts?.areaW) ? opts.areaW : 11.88;
  const cjk = fontCjkOf(theme);
  const stageBoxShape = diagramBoxShape(deck, 0.06);
  const cardBoxShape = diagramBoxShape(deck, 0.05);
  const labelBounds = embedded ? { minX: areaX + 0.02, maxX: areaX + areaW - 0.02, minY: topY, maxY: topY + contentH } : null;

  // 0. Legend strip
  if (layout.legendBox && Array.isArray(slide.legend) && slide.legend.length > 0) {
    const lb = layout.legendBox;
    const items = slide.legend.map((entry) => ({
      ...entry,
      w: Math.min(2.3, Math.max(0.85, visualUnits(entry.label) * 0.11 + 0.36))
    }));
    const gap = 0.16;
    const totalW = items.reduce((a, b) => a + b.w, 0) + gap * Math.max(0, items.length - 1);
    let lx = lb.x + lb.w - totalW;
    for (const item of items) {
      const styleKey = String(item.style || '').toLowerCase();
      const tone = resolveDiagramTone(item.tone || (styleKey === 'emphasis' ? 'accent' : (styleKey === 'evolution' ? 'secondary' : 'neutral')), theme, 0);
      if (styleKey === 'dashed') {
        addPptxSegment(slideObj, lx, lb.y + lb.h / 2, lx + 0.22, lb.y + lb.h / 2, { color: tone.stroke, width: 1.5, dashType: 'dash', endArrow: true });
      } else {
        const bw = styleKey === 'emphasis' ? 1.8 : (styleKey === 'evolution' ? 1.5 : 0.9);
        slideObj.addShape('rect', {
          x: lx, y: lb.y + (lb.h - 0.13) / 2, w: 0.18, h: 0.13,
          fill: { color: theme.surface },
          line: { color: styleKey === 'baseline' ? theme.border : tone.stroke, width: bw }
        });
      }
      slideObj.addText(item.label, {
        x: lx + (styleKey === 'dashed' ? 0.25 : 0.22), y: lb.y, w: item.w - 0.24, h: lb.h,
        fontFace: cjk, fontSize: 8.2, bold: true, color: theme.muted, align: 'left', valign: 'middle', margin: 0
      });
      lx += item.w + gap;
    }
  }

  // 1. Horizontal stage domain containers + inner module cards
  for (const stage of layout.stages) {
    const sTone = resolveDiagramTone(stage.tone || 'neutral', theme, stage.stageIndex);
    const stageBg = theme.isDark ? mixHex(theme.surface, sTone.stroke, 0.08) : (stage.tone && stage.tone !== 'neutral' ? mixHex('FFFFFF', sTone.fill, 0.36) : theme.surfaceAlt);
    const stageBorder = stage.tone && stage.tone !== 'neutral' ? mixHex(theme.border, sTone.stroke, 0.45) : theme.border;
    slideObj.addShape(stageBoxShape.shape, {
      x: stage.x, y: stage.y, w: stage.w, h: stage.h, ...stageBoxShape.extra,
      fill: { color: stageBg },
      line: { color: stageBorder, width: 1.15, dashType: stage.borderStyle === 'solid' ? 'solid' : 'dash' }
    });
    const headFill = theme.isDark ? mixHex(theme.surfaceAlt, sTone.stroke, 0.22) : (stage.tone && stage.tone !== 'neutral' ? sTone.fill : mixHex(theme.surfaceAlt, theme.border, 0.28));
    slideObj.addShape('rect', {
      x: stage.x + 0.01, y: stage.y + 0.01, w: stage.w - 0.02, h: stage.headerH - 0.01,
      fill: { color: headFill }, line: { type: 'none' }
    });
    slideObj.addShape('rect', {
      x: stage.x + 0.01, y: stage.y + 0.01, w: stage.w - 0.02, h: 0.032,
      fill: { color: stage.tone && stage.tone !== 'neutral' ? sTone.stroke : theme.accentSecondary }, line: { type: 'none' }
    });
    const badgeW = stage.badge ? Math.min(0.80, Math.max(0.32, visualUnits(stage.badge) * 0.10 + 0.14)) : 0;
    const textLeft = stage.x + 0.10 + (badgeW ? badgeW + 0.06 : 0);
    if (stage.badge) {
      const bColor = stage.tone && stage.tone !== 'neutral' ? sTone.stroke : theme.accentSecondary;
      slideObj.addShape('roundRect', {
        x: stage.x + 0.08, y: stage.y + (stage.subtitle ? 0.09 : (stage.headerH - 0.19) / 2), w: badgeW, h: 0.19, rectRadius: 0.05,
        fill: { color: bColor }, line: { type: 'none' }
      });
      slideObj.addText(stage.badge, {
        x: stage.x + 0.10, y: stage.y + (stage.subtitle ? 0.09 : (stage.headerH - 0.19) / 2), w: badgeW - 0.04, h: 0.19,
        fontFace: cjk, fontSize: 7.2, bold: true, color: onColorFor(bColor), align: 'center', valign: 'middle', margin: 0
      });
    }
    slideObj.addText(stage.title, {
      x: textLeft, y: stage.y + (stage.subtitle ? 0.07 : 0.04), w: Math.max(0.4, stage.x + stage.w - textLeft - 0.08), h: stage.subtitle ? 0.22 : stage.headerH - 0.06,
      fontFace: cjk, fontSize: stage.w < 2.6 ? 9.5 : 10.6, bold: true, color: theme.title, align: 'left', valign: 'middle', margin: 0
    });
    if (stage.subtitle) {
      slideObj.addText(stage.subtitle, {
        x: stage.x + 0.10, y: stage.y + 0.28, w: stage.w - 0.20, h: 0.18,
        fontFace: cjk, fontSize: 7.6, color: theme.muted, align: 'left', valign: 'top', margin: 0
      });
    }

    for (const node of stage.nodes) {
      const sem = topologyBorderSemantic(node, theme);
      slideObj.addShape(cardBoxShape.shape, {
        x: node.x, y: node.y, w: node.w, h: node.h, ...cardBoxShape.extra,
        fill: { color: node.emphasis && !theme.isDark ? mixHex('FFFFFF', theme.accent, 0.03) : theme.surface },
        line: { color: sem.color, width: sem.width }
      });
      const padX = 0.09;
      const statusStr = node.status || node.badge || '';
      const statusW = statusStr ? Math.min(0.68, Math.max(0.32, visualUnits(statusStr) * 0.095 + 0.14)) : 0;
      const titleH = node.detail || (node.bullets && node.bullets.length) ? Math.min(0.24, node.h * 0.44) : node.h - 0.08;
      slideObj.addText(node.label, {
        x: node.x + padX, y: node.y + 0.05, w: Math.max(0.35, node.w - padX * 2 - (statusW ? statusW + 0.04 : 0)), h: titleH,
        fontFace: cjk, fontSize: node.w < 1.8 ? 8.8 : 9.6, bold: true, color: theme.title,
        align: 'left', valign: node.detail || (node.bullets && node.bullets.length) ? 'top' : 'middle', margin: 0
      });
      if (statusStr) {
        const pillFill = resolveStatusTone(statusStr, theme)?.stroke || sem.pillColor;
        slideObj.addShape('roundRect', {
          x: node.x + node.w - statusW - 0.07, y: node.y + 0.06, w: statusW, h: 0.17, rectRadius: 0.06,
          fill: { color: pillFill }, line: { type: 'none' }
        });
        slideObj.addText(statusStr, {
          x: node.x + node.w - statusW - 0.05, y: node.y + 0.06, w: statusW - 0.04, h: 0.17,
          fontFace: cjk, fontSize: 6.6, bold: true, color: onColorFor(pillFill), align: 'center', valign: 'middle', margin: 0
        });
      }
      const bodyTop = node.y + 0.05 + titleH + 0.02;
      const bodyH = Math.max(0.12, node.y + node.h - bodyTop - 0.05);
      const runs = [];
      if (node.detail) {
        runs.push({
          text: node.detail,
          options: { fontFace: cjk, fontSize: node.w < 2.0 ? 7.6 : 8.1, color: theme.muted, breakLine: Boolean(node.bullets && node.bullets.length), paraSpaceAfter: 2 }
        });
      }
      if (Array.isArray(node.bullets) && node.bullets.length) {
        node.bullets.slice(0, 4).forEach((b, bi) => {
          const isLast = bi === Math.min(4, node.bullets.length) - 1;
          const bRuns = diagramRichPptxRuns(`• ${b}`, theme, {
            fontSize: node.h < 0.95 ? 7.4 : 8.0,
            color: theme.body,
            boldColor: theme.title,
            autoLeadIn: true
          });
          if (!isLast && bRuns.length) {
            bRuns[bRuns.length - 1].options = { ...bRuns[bRuns.length - 1].options, breakLine: true, paraSpaceAfter: 1.5 };
          }
          runs.push(...bRuns);
        });
      }
      if (runs.length) {
        slideObj.addText(runs, {
          x: node.x + padX, y: bodyTop, w: node.w - padX * 2, h: bodyH,
          valign: 'top', margin: 0
        });
      }
    }
  }

  // 2. Optional bottom cross-cutting bar
  if (layout.bottomBarBox) {
    const bb = layout.bottomBarBox;
    const bbTone = resolveDiagramTone(bb.tone || 'secondary', theme, 1);
    slideObj.addShape(stageBoxShape.shape, {
      x: bb.x, y: bb.y, w: bb.w, h: bb.h, ...stageBoxShape.extra,
      fill: { color: theme.isDark ? mixHex(theme.surface, bbTone.stroke, 0.14) : bbTone.fill },
      line: { color: bbTone.stroke, width: 1.25, dashType: bb.borderStyle === 'dashed' ? 'dash' : 'solid' }
    });
    if (bb.nodes.length > 0) {
      slideObj.addText(`${bb.badge ? `${bb.badge}  ` : ''}${bb.title}${bb.detail ? ` — ${bb.detail}` : ''}`, {
        x: bb.x + 0.14, y: bb.y + 0.04, w: bb.w - 0.28, h: bb.headerH,
        fontFace: cjk, fontSize: 9.2, bold: true, color: bbTone.badge, align: 'left', valign: 'middle', margin: 0
      });
      for (const n of bb.nodes) {
        const sem = topologyBorderSemantic(n, theme);
        slideObj.addShape(cardBoxShape.shape, {
          x: n.x, y: n.y, w: n.w, h: n.h, ...cardBoxShape.extra,
          fill: { color: theme.surface },
          line: { color: sem.color, width: sem.width }
        });
        slideObj.addText([
          { text: n.label, options: { fontFace: cjk, fontSize: 8.6, bold: true, color: theme.title, breakLine: Boolean(n.detail) } },
          ...(n.detail ? [{ text: n.detail, options: { fontFace: cjk, fontSize: 7.5, color: theme.muted } }] : [])
        ], {
          x: n.x + 0.08, y: n.y + 0.04, w: n.w - 0.16, h: n.h - 0.08,
          align: 'center', valign: 'middle', margin: 0
        });
      }
    } else {
      slideObj.addText([
        { text: `${bb.badge ? `${bb.badge}  ` : ''}${bb.title}`, options: { fontFace: cjk, fontSize: 10.0, bold: true, color: bbTone.badge, breakLine: Boolean(bb.detail) } },
        ...(bb.detail ? [{ text: bb.detail, options: { fontFace: cjk, fontSize: 8.5, color: theme.body } }] : [])
      ], {
        x: bb.x + 0.18, y: bb.y + 0.06, w: bb.w - 0.36, h: bb.h - 0.12,
        align: 'center', valign: 'middle', margin: 0
      });
    }
  }

  // 3. Connectors & label pills
  const defaultEdgeColor = defaultEdgeColorOf(theme);
  for (const edge of layout.edges) {
    const color = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdgeColor;
    addPptxPolyline(slideObj, edge.points, {
      color,
      width: 1.5,
      dashType: edge.style === 'dashed' ? 'dash' : 'solid',
      bidirectional: Boolean(edge.bidirectional)
    });
  }
  for (const edge of layout.edges) {
    if (!edge.label) continue;
    const color = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdgeColor;
    addPptxEdgeLabel(slideObj, theme, { x: edge.labelPos.x, y: edge.labelPos.y, text: edge.label, color, compact: true, bounds: labelBounds });
  }

  if (layout.calloutBox) {
    renderDiagramCalloutPptx(slideObj, layout.calloutBox, slide.callout, theme, cardBoxShape);
  }
}

export function renderTopologyHtml(slide, deck, topIn, contentHIn, { inToPx, box }, opts = {}) {
  const { theme } = deck;
  const layout = computeTopologyLayout(slide, topIn, contentHIn, opts);
  const idSuffix = opts?.zoneId ? `-${opts.zoneId}` : '';
  const scaleX = 1280 / 13.333;
  const scaleY = 720 / 7.5;
  const parts = [];

  if (layout.legendBox && Array.isArray(slide.legend) && slide.legend.length > 0) {
    const lb = layout.legendBox;
    const itemsHtml = slide.legend.map((entry) => {
      const styleKey = String(entry.style || '').toLowerCase();
      const tone = resolveDiagramTone(entry.tone || (styleKey === 'emphasis' ? 'accent' : (styleKey === 'evolution' ? 'secondary' : 'neutral')), theme, 0);
      const swatch = styleKey === 'dashed'
        ? `<span class="diag-legend-line" style="border-top:2px dashed ${hexCss(tone.stroke)};"></span>`
        : `<span class="diag-legend-swatch" style="background:var(--surface);border:${styleKey === 'emphasis' ? 2.2 : (styleKey === 'evolution' ? 1.8 : 1)}px solid ${hexCss(styleKey === 'baseline' ? theme.border : tone.stroke)};"></span>`;
      return `<span class="diag-legend-item">${swatch}<span>${escapeHtml(entry.label)}</span></span>`;
    }).join('');
    parts.push(`<div class="diag-legend" style="left:${inToPx(lb.x)}px;top:${inToPx(lb.y)}px;width:${inToPx(lb.w)}px;height:${inToPx(lb.h)}px;">${itemsHtml}</div>`);
  }

  for (const stage of layout.stages) {
    const sTone = resolveDiagramTone(stage.tone || 'neutral', theme, stage.stageIndex);
    const stageBg = theme.isDark ? mixHex(theme.surface, sTone.stroke, 0.08) : (stage.tone && stage.tone !== 'neutral' ? mixHex('FFFFFF', sTone.fill, 0.36) : theme.surfaceAlt);
    const stageBorder = stage.tone && stage.tone !== 'neutral' ? mixHex(theme.border, sTone.stroke, 0.45) : theme.border;
    const headFill = theme.isDark ? mixHex(theme.surfaceAlt, sTone.stroke, 0.22) : (stage.tone && stage.tone !== 'neutral' ? sTone.fill : mixHex(theme.surfaceAlt, theme.border, 0.28));
    const headBar = stage.tone && stage.tone !== 'neutral' ? sTone.stroke : theme.accentSecondary;
    parts.push(`<div class="topo-stage" style="left:${inToPx(stage.x)}px;top:${inToPx(stage.y)}px;width:${inToPx(stage.w)}px;height:${inToPx(stage.h)}px;background:${hexCss(stageBg)};border:1.5px ${stage.borderStyle === 'solid' ? 'solid' : 'dashed'} ${hexCss(stageBorder)};">
      <div class="topo-stage-head" style="height:${inToPx(stage.headerH)}px;background:${hexCss(headFill)};border-top:3px solid ${hexCss(headBar)};">
        <div style="display:flex;align-items:center;gap:6px;min-width:0;">
          ${stage.badge ? `<span class="diag-tier-pill" style="background:${hexCss(headBar)};color:${hexCss(onColorFor(headBar))};flex:none;">${escapeHtml(stage.badge)}</span>` : ''}
          <span style="font-size:${stage.w < 2.6 ? '12.5px' : '13.5px'};font-weight:700;color:var(--title);line-height:1.18;">${escapeHtml(stage.title)}</span>
        </div>
        ${stage.subtitle ? `<div style="font-size:10.2px;color:var(--muted);line-height:1.15;margin-top:2px;">${escapeHtml(stage.subtitle)}</div>` : ''}
      </div>
    </div>`);

    for (const node of stage.nodes) {
      const sem = topologyBorderSemantic(node, theme);
      const statusStr = node.status || node.badge || '';
      const pillFill = statusStr ? (resolveStatusTone(statusStr, theme)?.stroke || sem.pillColor) : '';
      const cardBg = node.emphasis && !theme.isDark ? mixHex('FFFFFF', theme.accent, 0.03) : theme.surface;
      const bulletsHtml = Array.isArray(node.bullets) && node.bullets.length
        ? `<ul class="topo-node-bullets">${node.bullets.slice(0, 4).map((b) => `<li>${renderDiagramRichHtml(b, { autoLeadIn: true })}</li>`).join('')}</ul>`
        : '';
      parts.push(box(
        `topo${idSuffix}-${node.id || `${stage.stageIndex}-${node.label}`}`,
        node.x, node.y, node.w, node.h,
        `padding:6px 9px;border-radius:4px;background:${hexCss(cardBg)};border:${sem.widthPx}px solid ${hexCss(sem.color)};display:flex;flex-direction:column;justify-content:${node.detail || bulletsHtml ? 'flex-start' : 'center'};gap:2px;`,
        `<div style="display:flex;align-items:center;justify-content:space-between;gap:5px;">
          <span style="font-size:${node.w < 1.8 ? '11.5px' : '12.6px'};font-weight:700;color:var(--title);line-height:1.2;">${escapeHtml(node.label)}</span>
          ${statusStr ? `<span class="diag-status-pill sm" style="background:${hexCss(pillFill)};color:${hexCss(onColorFor(pillFill))};">${escapeHtml(statusStr)}</span>` : ''}
        </div>
        ${node.detail ? `<div style="font-size:${node.w < 2.0 ? '10.2px' : '10.8px'};color:var(--muted);line-height:1.22;">${escapeHtml(node.detail)}</div>` : ''}
        ${bulletsHtml}`
      ));
    }
  }

  if (layout.bottomBarBox) {
    const bb = layout.bottomBarBox;
    const bbTone = resolveDiagramTone(bb.tone || 'secondary', theme, 1);
    const bbBg = theme.isDark ? mixHex(theme.surface, bbTone.stroke, 0.14) : bbTone.fill;
    parts.push(`<div class="topo-bottom-bar" style="left:${inToPx(bb.x)}px;top:${inToPx(bb.y)}px;width:${inToPx(bb.w)}px;height:${inToPx(bb.h)}px;background:${hexCss(bbBg)};border:1.5px ${bb.borderStyle === 'dashed' ? 'dashed' : 'solid'} ${hexCss(bbTone.stroke)};">
      ${bb.nodes.length > 0
        ? `<div style="padding:4px 12px;font-size:12px;font-weight:700;color:${hexCss(bbTone.badge)};">${bb.badge ? `${escapeHtml(bb.badge)}  ` : ''}${escapeHtml(bb.title)}${bb.detail ? `<span style="font-weight:400;color:var(--body);"> — ${escapeHtml(bb.detail)}</span>` : ''}</div>`
        : `<div style="height:100%;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:6px 16px;">
            <div style="font-size:13px;font-weight:700;color:${hexCss(bbTone.badge)};">${bb.badge ? `${escapeHtml(bb.badge)}  ` : ''}${escapeHtml(bb.title)}</div>
            ${bb.detail ? `<div style="font-size:11.2px;color:var(--body);margin-top:2px;">${escapeHtml(bb.detail)}</div>` : ''}
          </div>`}
    </div>`);
    for (const n of bb.nodes) {
      const sem = topologyBorderSemantic(n, theme);
      parts.push(box(
        `topo-bb${idSuffix}-${n.id || n.label}`,
        n.x, n.y, n.w, n.h,
        `padding:4px 8px;border-radius:4px;background:var(--surface);border:${sem.widthPx}px solid ${hexCss(sem.color)};display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;`,
        `<div style="font-size:11.5px;font-weight:700;color:var(--title);line-height:1.18;">${escapeHtml(n.label)}</div>${n.detail ? `<div style="font-size:10px;color:var(--muted);line-height:1.15;margin-top:1px;">${escapeHtml(n.detail)}</div>` : ''}`
      ));
    }
  }

  const defs = [];
  const paths = [];
  const labels = [];
  const defaultEdgeColor = defaultEdgeColorOf(theme);
  layout.edges.forEach((edge, idx) => {
    const color = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdgeColor;
    const markerId = `topo-arr-${slide.index}${idSuffix}-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    paths.push(svgPolyline(edge.points, { color, width: 2.0, dashed: edge.style === 'dashed', markerId, bidirectional: Boolean(edge.bidirectional), scaleX, scaleY, edgeIndex: idx }));
    if (edge.label) labels.push(svgEdgeLabel(theme, { ...edge.labelPos, text: edge.label, color, scaleX, scaleY, edgeIndex: idx, compact: true }));
  });
  if (paths.length) {
    parts.push(`<svg class="diag-overlay" viewBox="0 0 1280 720" width="1280" height="720"><defs>${defs.join('')}</defs>${paths.join('')}${labels.join('')}</svg>`);
  }

  if (layout.calloutBox) {
    parts.push(renderDiagramCalloutHtml('topo-callout', layout.calloutBox, slide.callout, theme, box));
  }

  return parts.join('');
}

// =========================================================================
// 4. OFFLINE-SAFE CUSTOM SVG DIAGRAM SANITIZATION & RASTERIZATION
// =========================================================================

const FORBIDDEN_SVG_PATTERNS = [
  /<\s*script\b/iu,
  /<\s*foreignObject\b/iu,
  /<\s*iframe\b/iu,
  /<\s*object\b/iu,
  /<\s*embed\b/iu,
  /\bon[a-z]+\s*=/iu,
  /javascript\s*:/iu,
  /https?:\/\//iu,
  /file:\/\//iu,
  /<\s*image\b/iu,
  /<!ENTITY\b/iu,
  /<!DOCTYPE\b/iu
];

export function validateOfflineSvg(rawSvg, label = 'svg') {
  const svg = String(rawSvg ?? '').trim();
  if (!svg || !/^<svg\b[\s\S]*<\/svg>$/iu.test(svg)) {
    const err = new Error(`PRESENTATION_SPEC_INVALID:${label} must be a complete <svg>...</svg> markup string`);
    err.code = 'PRESENTATION_SPEC_INVALID';
    throw err;
  }
  if (svg.length > 64 * 1024) {
    const err = new Error(`PRESENTATION_SPEC_INVALID:${label} exceeds 64KB limit`);
    err.code = 'PRESENTATION_SPEC_INVALID';
    throw err;
  }
  // Standard W3C XML namespace URIs are static identifiers, not network fetches.
  const withoutStandardXmlns = svg
    .replaceAll('xmlns="http://www.w3.org/2000/svg"', '')
    .replaceAll("xmlns='http://www.w3.org/2000/svg'", '')
    .replaceAll('xmlns:xlink="http://www.w3.org/1999/xlink"', '')
    .replaceAll("xmlns:xlink='http://www.w3.org/1999/xlink'", '');
  for (const pattern of FORBIDDEN_SVG_PATTERNS) {
    if (pattern.test(withoutStandardXmlns)) {
      const err = new Error(`PRESENTATION_SPEC_INVALID:${label} contains disallowed active or external SVG construct (${pattern})`);
      err.code = 'PRESENTATION_SPEC_INVALID';
      throw err;
    }
  }
  return svg;
}

const closeWithBoundedWait = async (target, timeoutMs = 2000) => {
  if (!target || typeof target.close !== 'function') return;
  let timer;
  try {
    await Promise.race([
      Promise.resolve(target.close()).catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

export async function rasterizeSvgMap(slides, {
  launchHeadlessBrowser,
  closeHeadlessBrowser,
  browserSession,
  signal,
  timeoutMs = 15000,
  theme
} = {}) {
  const svgTasks = [];
  for (const slide of slides) {
    if (slide.layout === 'diagram' && slide.svg) {
      const hasRight = slide.bullets.length > 0 || Boolean(slide.callout);
      svgTasks.push({
        key: slide.index,
        svg: slide.svg,
        boxW: hasRight ? 740 : 1140,
        boxH: 490
      });
    } else if (slide.layout === 'composite' && Array.isArray(slide.zones)) {
      slide.zones.forEach((zone, zIdx) => {
        if (zone?.kind === 'svg' && zone.svg) {
          const colRatio = Math.max(0.25, Math.min(1, (zone.colSpan || 6) / 12));
          const rowRatio = Math.max(0.35, Math.min(1, (zone.rowSpan || 1) / 2));
          svgTasks.push({
            key: `${slide.index}:${zIdx}`,
            svg: zone.svg,
            boxW: Math.round(Math.max(300, Math.min(1120, 1140 * colRatio))),
            boxH: Math.round(Math.max(200, Math.min(500, 480 * rowRatio)))
          });
        }
      });
    }
  }
  const rendered = new Map();
  if (svgTasks.length === 0 || signal?.aborted) return rendered;

  const ownsBrowser = !browserSession;
  const launched = ownsBrowser
    ? await launchHeadlessBrowser({ timeoutMs: Math.min(8000, timeoutMs), signal })
    : await browserSession.acquire();
  if (!launched?.browser) return rendered;

  const { browser } = launched;
  const perSlideTimeoutMs = Math.max(2000, Math.min(10000, Number(timeoutMs) || 8000));
  const deadlineMs = Date.now() + Math.max(perSlideTimeoutMs, Number(timeoutMs) || 15000) * Math.min(4, Math.max(1, svgTasks.length));
  let context;
  try {
    context = await browser.newContext({
      viewport: { width: 1200, height: 760 },
      deviceScaleFactor: 2
    });
    const page = await context.newPage();
    page.setDefaultTimeout(perSlideTimeoutMs);
    for (const task of svgTasks) {
      if (signal?.aborted || Date.now() > deadlineMs) break;
      const { key, svg, boxW, boxH } = task;
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>
        *{box-sizing:border-box;}
        html,body{margin:0;padding:0;background:${hexCss(theme.surface)};width:${boxW}px;height:${boxH}px;overflow:hidden;display:flex;align-items:center;justify-content:center;font-family:"Microsoft YaHei","Segoe UI",sans-serif;}
        svg{max-width:100%;max-height:100%;width:100%;height:100%;display:block;}
      </style></head><body>${svg}</body></html>`;
      try {
        await page.setViewportSize({ width: boxW, height: boxH });
        await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: perSlideTimeoutMs });
        const pngBuffer = await page.screenshot({ type: 'png', animations: 'disabled', timeout: perSlideTimeoutMs });
        rendered.set(key, {
          dataUri: `image/png;base64,${pngBuffer.toString('base64')}`,
          widthPx: boxW * 2,
          heightPx: boxH * 2
        });
      } catch {
        // Degrade gracefully for this slide if the headless browser stalls or times out.
        break;
      }
    }
  } catch {
    // Degrade gracefully when headless browser context/page creation fails or stalls.
  } finally {
    await closeWithBoundedWait(context, 1500);
    if (ownsBrowser) {
      if (typeof closeHeadlessBrowser === 'function') {
        await closeHeadlessBrowser(browser);
      } else {
        await closeWithBoundedWait(browser, 2500);
      }
    }
  }
  return rendered;
}

export const DIAGRAM_PREVIEW_CSS = `
  .diag-layer { position: absolute; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); }
  .diag-layer-head { position: absolute; left: 0; top: 0; bottom: 0; display: flex; flex-direction: column; justify-content: center; gap: 3px; }
  .diag-tier-pill { display: inline-flex; align-self: flex-start; align-items: center; justify-content: center; padding: 1px 7px; border-radius: 999px; font-size: 9.5px; font-weight: 700; letter-spacing: 0.04em; line-height: 1.3; text-transform: uppercase; }
  .diag-layer-title { font-size: 15px; font-weight: 700; color: var(--title); line-height: 1.22; }
  .diag-layer-sub { font-size: 10.5px; color: var(--muted); line-height: 1.22; }
  .diag-group { position: absolute; border-radius: var(--radius); overflow: hidden; z-index: 1; }
  .diag-group-head { display: flex; align-items: center; justify-content: space-between; padding: 0 9px; gap: 6px; }
  .diag-group-title { font-size: 12.5px; font-weight: 700; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .diag-group-badge { font-size: 9.5px; font-weight: 700; color: var(--muted); text-transform: uppercase; flex: none; }
  .diag-node-meta-row { display: flex; align-items: center; gap: 4px; margin-bottom: 2px; }
  .diag-node-title-row { display: flex; align-items: center; justify-content: space-between; gap: 4px; width: 100%; }
  .diag-kind-tag { font-size: 9px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; line-height: 1.1; }
  .diag-status-pill { display: inline-flex; align-items: center; justify-content: center; padding: 1px 6px; border-radius: 999px; font-size: 9px; font-weight: 700; line-height: 1.25; white-space: nowrap; flex: none; }
  .diag-status-pill.sm { padding: 0 5px; font-size: 8.5px; }
  .diag-legend { position: absolute; display: flex; align-items: center; justify-content: flex-end; gap: 16px; font-size: 11px; font-weight: 600; color: var(--muted); }
  .diag-legend-item { display: inline-flex; align-items: center; gap: 5px; }
  .diag-legend-swatch { display: inline-block; width: 12px; height: 10px; border-radius: 2px; flex: none; }
  .diag-legend-line { display: inline-block; width: 18px; height: 0; flex: none; }
  .diag-badge { font-size: 10.5px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 3px; }
  .diag-node-title { font-size: 14.5px; font-weight: 700; color: var(--title); line-height: 1.2; }
  .diag-node-detail { font-size: 11.5px; color: var(--muted); line-height: 1.25; margin-top: 2px; }
  .diag-sidebar { position: absolute; border-radius: var(--radius); }
  .diag-sidebar-head { display: flex; align-items: center; justify-content: center; text-align: center; padding: 0 10px; font-size: 14.5px; font-weight: 700; line-height: 1.2; }
  .diag-overlay { position: absolute; left: 0; top: 0; width: 1280px; height: 720px; pointer-events: none; z-index: 4; }
  .diag-overlay.under { z-index: 1; }
  .diag-lane { position: absolute; border: 1px solid var(--border); border-radius: var(--radius); z-index: 0; }
  .diag-lane-head { background: var(--accent-soft); color: var(--accent); font-size: 14px; font-weight: 700; display: flex; align-items: center; justify-content: center; text-align: center; padding: 6px; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
  .flow-diamond-wrap { position: absolute; z-index: 2; display: flex; align-items: center; justify-content: center; text-align: center; padding: 16px 24px; }
  .flow-diamond-text { position: relative; z-index: 2; font-size: 13.5px; font-weight: 700; color: var(--title); line-height: 1.25; }
  .topo-stage { position: absolute; border-radius: var(--radius); overflow: hidden; z-index: 1; }
  .topo-stage-head { padding: 5px 10px; display: flex; flex-direction: column; justify-content: center; border-bottom: 1px solid var(--border); }
  .topo-bottom-bar { position: absolute; border-radius: var(--radius); overflow: hidden; z-index: 1; }
  .topo-node-bullets { margin: 2px 0 0; padding-left: 14px; font-size: 10.6px; line-height: 1.24; color: var(--body); }
  .topo-node-bullets li { margin-bottom: 2px; }
  .box { z-index: 2; }
  .diagram-svg-frame { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
  .diagram-svg-frame svg { max-width: 100%; max-height: 100%; width: 100%; height: 100%; }
`;

// =========================================================================
// 5. DETERMINISTIC DIAGRAM GEOMETRY & TOPOLOGY SUMMARY (FOR INSPECT/REVIEW)
// =========================================================================

const SCALE_X_PX = 1280 / 13.333;
const SCALE_Y_PX = 720 / 7.5;

const roundPx = (inches, scale) => Math.round(inches * scale);

const describeGridRegion = (cx, cy, { minX = 0.72, maxX = 12.60, minY = 1.40, maxY = 6.80 } = {}) => {
  const rx = maxX > minX ? (cx - minX) / (maxX - minX) : 0.5;
  const ry = maxY > minY ? (cy - minY) / (maxY - minY) : 0.5;
  const horiz = rx < 0.34 ? '左' : (rx > 0.66 ? '右' : '中');
  const vert = ry < 0.34 ? '上' : (ry > 0.66 ? '下' : '中');
  if (horiz === '中' && vert === '中') return '中央';
  return `${horiz}${vert}`;
};

const describeVectorDirection = (src, dst) => {
  if (!src || !dst) return 'unknown';
  if (src.id && dst.id && src.id === dst.id) return '自调用 (self-loop)';
  const dx = dst.cx - src.cx;
  const dy = dst.cy - src.cy;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? '向右 (left->right)' : '向左 (right->left)';
  }
  return dy >= 0 ? '向下 (top->bottom)' : '向上 (bottom->top)';
};

/**
 * Produces a compact, deterministic spatial & topological inventory for any
 * diagram slide (architecture, flowchart, sequence, custom SVG diagram) so
 * both text-only models and VLMs can map visual user feedback ("the arrow on
 * the right points backwards") directly onto exact node IDs, edge indices,
 * and SVG text elements before issuing presentation.patch.
 */
export function describeSlideDiagramGeometry(slide, { topY = 1.46, contentH = 5.26, areaX = 0.72, areaW = 11.88, embedded = false } = {}) {
  if (!slide || typeof slide !== 'object') return null;
  const bounds = { minX: areaX, maxX: areaX + areaW, minY: topY, maxY: topY + contentH };
  const layoutKind = slide.layout || slide.kind;

  if (layoutKind === 'composite' && Array.isArray(slide.zones)) {
    const diagramZones = [];
    for (const zone of slide.zones) {
      if (!zone || !['topology', 'architecture', 'flowchart', 'sequence', 'svg'].includes(zone.kind)) continue;
      const synthetic = zone.kind === 'svg'
        ? { ...zone, layout: 'diagram' }
        : { ...zone, layout: zone.kind };
      const summary = describeSlideDiagramGeometry(synthetic, { topY: 0.2, contentH: 3.6, embedded: true });
      if (summary) diagramZones.push({ zoneId: zone.id || null, kind: zone.kind, title: zone.title || null, ...summary });
    }
    return diagramZones.length ? { layout: 'composite', zones: diagramZones } : null;
  }

  if (layoutKind === 'topology' && Array.isArray(slide.stages) && slide.stages.length > 0) {
    const layout = computeTopologyLayout(slide, topY, contentH, { areaX, areaW, embedded });
    const refById = new Map();
    const stages = layout.stages.map((stage) => {
      if (stage.id) refById.set(stage.id, { id: stage.id, label: stage.title, cx: stage.cx, cy: stage.cy });
      const nodes = stage.nodes.map((node) => {
        if (node.id) refById.set(node.id, node);
        return {
          id: node.id,
          label: node.label,
          ...(node.detail ? { detail: node.detail } : {}),
          ...(node.status ? { status: node.status } : {}),
          ...(Array.isArray(node.bullets) && node.bullets.length ? { bullets: node.bullets } : {}),
          region: describeGridRegion(node.cx, node.cy, bounds),
          px: { x: roundPx(node.x, SCALE_X_PX), y: roundPx(node.y, SCALE_Y_PX), w: roundPx(node.w, SCALE_X_PX), h: roundPx(node.h, SCALE_Y_PX) }
        };
      });
      return {
        stageIndex: stage.stageIndex,
        ...(stage.id ? { id: stage.id } : {}),
        title: stage.title,
        region: describeGridRegion(stage.cx, stage.cy, bounds),
        nodes
      };
    });
    let bottomBar = null;
    if (layout.bottomBarBox) {
      const bb = layout.bottomBarBox;
      if (bb.id) refById.set(bb.id, { id: bb.id, label: bb.title, cx: bb.cx, cy: bb.cy });
      bottomBar = {
        ...(bb.id ? { id: bb.id } : {}),
        title: bb.title,
        region: '底部横贯',
        nodes: bb.nodes.map((n) => {
          if (n.id) refById.set(n.id, n);
          return { id: n.id, label: n.label, ...(n.detail ? { detail: n.detail } : {}) };
        })
      };
    }
    const rawEdges = Array.isArray(slide.edges) ? slide.edges : [];
    const danglingEdges = [];
    const edges = rawEdges.map((edge, idx) => {
      const src = refById.get(edge.from);
      const dst = refById.get(edge.to);
      if (!src || !dst) {
        danglingEdges.push({ index: idx, from: edge.from, to: edge.to, missing: [!src ? edge.from : null, !dst ? edge.to : null].filter(Boolean) });
      }
      return {
        index: idx,
        from: edge.from,
        fromLabel: src?.label ?? null,
        to: edge.to,
        toLabel: dst?.label ?? null,
        ...(edge.label ? { label: edge.label } : {}),
        direction: src && dst ? describeVectorDirection(src, dst) : 'dangling',
        ...(edge.bidirectional ? { bidirectional: true } : {}),
        ...(edge.style === 'dashed' ? { dashed: true } : {})
      };
    });
    return {
      layout: 'topology',
      stages,
      ...(bottomBar ? { bottomBar } : {}),
      edges,
      ...(danglingEdges.length ? { danglingEdges } : {})
    };
  }

  if (layoutKind === 'architecture' && Array.isArray(slide.layers) && slide.layers.length > 0) {
    const layout = computeArchitectureLayout(slide, topY, contentH, { areaX, areaW, embedded });
    const refById = new Map();
    const layers = layout.layerBoxes.map((layer) => {
      if (layer.id) refById.set(layer.id, { id: layer.id, label: layer.title, cx: layer.x + layer.w / 2, cy: layer.y + layer.h / 2 });
      const groups = (layer.groups || []).map((group) => {
        if (group.id) refById.set(group.id, { id: group.id, label: group.title, cx: group.cx, cy: group.cy });
        return {
          ...(group.id ? { id: group.id } : {}),
          title: group.title,
          region: describeGridRegion(group.cx, group.cy, bounds),
          nodeIds: group.nodes.map((n) => n.id)
        };
      });
      const nodes = layer.nodes.map((node) => {
        if (node.id) refById.set(node.id, node);
        return {
          id: node.id,
          label: node.label,
          ...(node.detail ? { detail: node.detail } : {}),
          ...(node.kind ? { kind: node.kind } : {}),
          ...(node.status ? { status: node.status } : {}),
          region: describeGridRegion(node.cx, node.cy, bounds),
          px: { x: roundPx(node.x, SCALE_X_PX), y: roundPx(node.y, SCALE_Y_PX), w: roundPx(node.w, SCALE_X_PX), h: roundPx(node.h, SCALE_Y_PX) }
        };
      });
      return {
        layerIndex: layer.layerIndex,
        ...(layer.id ? { id: layer.id } : {}),
        title: layer.title,
        ...(groups.length ? { groups } : {}),
        nodes
      };
    });
    const describeSb = (sbBox, regionLabel) => {
      if (!sbBox) return null;
      if (sbBox.id) {
        refById.set(sbBox.id, {
          id: sbBox.id,
          label: sbBox.title,
          cx: sbBox.x + sbBox.w / 2,
          cy: sbBox.y + sbBox.h / 2
        });
      }
      return {
        ...(sbBox.id ? { id: sbBox.id } : {}),
        title: sbBox.title,
        region: regionLabel,
        items: sbBox.items.map((item) => {
          if (item.id) refById.set(item.id, item);
          return {
            id: item.id,
            label: item.label,
            ...(item.detail ? { detail: item.detail } : {}),
            region: describeGridRegion(item.cx, item.cy, bounds)
          };
        })
      };
    };
    const leftSidebar = describeSb(layout.leftSidebarBox, '左侧栏');
    const sidebar = describeSb(layout.sidebarBox, '右侧栏');

    const rawEdges = Array.isArray(slide.edges) ? slide.edges : [];
    const danglingEdges = [];
    const edges = rawEdges.map((edge, idx) => {
      const src = refById.get(edge.from);
      const dst = refById.get(edge.to);
      if (!src || !dst) {
        danglingEdges.push({ index: idx, from: edge.from, to: edge.to, missing: [!src ? edge.from : null, !dst ? edge.to : null].filter(Boolean) });
      }
      return {
        index: idx,
        from: edge.from,
        fromLabel: src?.label ?? null,
        fromRegion: src ? describeGridRegion(src.cx, src.cy, bounds) : null,
        to: edge.to,
        toLabel: dst?.label ?? null,
        toRegion: dst ? describeGridRegion(dst.cx, dst.cy, bounds) : null,
        ...(edge.label ? { label: edge.label } : {}),
        direction: src && dst ? describeVectorDirection(src, dst) : 'dangling',
        ...(edge.bidirectional ? { bidirectional: true } : {}),
        ...(edge.style === 'dashed' ? { dashed: true } : {})
      };
    });

    return {
      layout: 'architecture',
      layers,
      ...(leftSidebar ? { leftSidebar } : {}),
      ...(sidebar ? { sidebar } : {}),
      edges,
      ...(danglingEdges.length ? { danglingEdges } : {})
    };
  }

  if (layoutKind === 'flowchart' && Array.isArray(slide.nodes) && slide.nodes.length > 0) {
    const layout = computeFlowchartLayout(slide, topY, contentH, { areaX, areaW, embedded });
    const byId = new Map(layout.placedNodes.map((n) => [n.id, n]));
    const nodes = layout.placedNodes.map((node) => ({
      id: node.id,
      label: node.label,
      ...(node.detail ? { detail: node.detail } : {}),
      kind: node.kind || 'process',
      rank: node.rank,
      ...(node.lane ? { lane: node.lane } : {}),
      region: describeGridRegion(node.cx, node.cy, bounds),
      px: { x: roundPx(node.x, SCALE_X_PX), y: roundPx(node.y, SCALE_Y_PX), w: roundPx(node.w, SCALE_X_PX), h: roundPx(node.h, SCALE_Y_PX) }
    }));
    const routedByIndex = new Map(layout.routedEdges.map((e) => [e.index, e]));
    const rawEdges = Array.isArray(slide.edges) ? slide.edges : [];
    const danglingEdges = [];
    const edges = rawEdges.map((edge, idx) => {
      const src = byId.get(edge.from);
      const dst = byId.get(edge.to);
      const routed = routedByIndex.get(idx);
      if (!src || !dst) {
        danglingEdges.push({ index: idx, from: edge.from, to: edge.to, missing: [!src ? edge.from : null, !dst ? edge.to : null].filter(Boolean) });
      }
      return {
        index: idx,
        from: edge.from,
        fromLabel: src?.label ?? null,
        fromRegion: src ? describeGridRegion(src.cx, src.cy, bounds) : null,
        to: edge.to,
        toLabel: dst?.label ?? null,
        toRegion: dst ? describeGridRegion(dst.cx, dst.cy, bounds) : null,
        ...(edge.label ? { label: edge.label } : {}),
        ...(edge.condition ? { condition: edge.condition } : {}),
        isBackLoop: Boolean(routed?.isBack),
        direction: src && dst ? describeVectorDirection(src, dst) : 'dangling'
      };
    });

    return {
      layout: 'flowchart',
      direction: layout.direction,
      ...(Array.isArray(slide.lanes) && slide.lanes.length ? { lanes: slide.lanes } : {}),
      nodes,
      edges,
      ...(danglingEdges.length ? { danglingEdges } : {})
    };
  }

  if (layoutKind === 'sequence' && Array.isArray(slide.actors) && slide.actors.length > 0) {
    const layout = computeSequenceLayout(slide, topY, contentH, { areaX, areaW, embedded });
    const byId = new Map(layout.actors.map((a) => [a.id, a]));
    const actors = layout.actors.map((actor) => ({
      order: actor.index + 1,
      id: actor.id,
      label: actor.label,
      ...(actor.detail ? { detail: actor.detail } : {}),
      region: describeGridRegion(actor.cx, actor.y + actor.h / 2, bounds)
    }));
    const rawMessages = Array.isArray(slide.messages) ? slide.messages : [];
    const danglingMessages = [];
    const messages = rawMessages.map((msg, idx) => {
      const src = byId.get(msg.from);
      const dst = byId.get(msg.to);
      if (!src || !dst) {
        danglingMessages.push({ step: idx + 1, from: msg.from, to: msg.to, missing: [!src ? msg.from : null, !dst ? msg.to : null].filter(Boolean) });
      }
      const dir = !src || !dst
        ? 'dangling'
        : (src.id === dst.id ? '自调用 (self)' : (dst.index > src.index ? '向右 (left->right)' : '向左 (right->left)'));
      return {
        step: idx + 1,
        from: msg.from,
        fromLabel: src?.label ?? null,
        to: msg.to,
        toLabel: dst?.label ?? null,
        ...(msg.label ? { label: msg.label } : {}),
        direction: dir,
        ...(msg.style === 'dashed' ? { dashed: true } : {}),
        ...(msg.bidirectional ? { bidirectional: true } : {})
      };
    });

    return {
      layout: 'sequence',
      actors,
      ...(layout.phaseBands?.length ? { phases: layout.phaseBands.map((b) => ({ title: b.title, fromStep: b.fromStep, toStep: b.toStep, ...(b.tone ? { tone: b.tone } : {}) })) } : {}),
      messages,
      ...(danglingMessages.length ? { danglingMessages } : {})
    };
  }

  if (layoutKind === 'diagram' && typeof slide.svg === 'string' && slide.svg.trim()) {
    const svg = slide.svg;
    const viewBoxMatch = /viewBox\s*=\s*["']([^"']+)["']/iu.exec(svg);
    const countTag = (tag) => (svg.match(new RegExp(`<\\s*${tag}\\b`, 'giu')) || []).length;
    const texts = [];
    const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/giu;
    let m;
    while ((m = textRegex.exec(svg)) !== null && texts.length < 40) {
      const attrs = m[1] || '';
      const rawContent = m[2].replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
      if (!rawContent) continue;
      const xMatch = /\bx\s*=\s*["'](-?\d+(?:\.\d+)?)["']/iu.exec(attrs);
      const yMatch = /\by\s*=\s*["'](-?\d+(?:\.\d+)?)["']/iu.exec(attrs);
      const fsMatch = /font-size\s*[:=]\s*["']?(\d+(?:\.\d+)?)/iu.exec(attrs);
      texts.push({
        text: rawContent.slice(0, 120),
        ...(xMatch ? { x: Number(xMatch[1]) } : {}),
        ...(yMatch ? { y: Number(yMatch[1]) } : {}),
        ...(fsMatch ? { fontSize: Number(fsMatch[1]) } : {})
      });
    }
    return {
      layout: 'diagram',
      viewBox: viewBoxMatch?.[1] ?? null,
      svgChars: svg.length,
      elementCounts: {
        rect: countTag('rect'),
        polygon: countTag('polygon'),
        circle: countTag('circle'),
        ellipse: countTag('ellipse'),
        path: countTag('path'),
        line: countTag('line'),
        text: countTag('text')
      },
      texts
    };
  }

  return null;
}

export {
  defaultEdgeColorOf,
  edgeConditionColor,
  escapeHtml,
  estimateEdgePillW,
  flowNodeTone,
  hexCss,
  onColorFor,
  resolveStatusTone,
  svgMarkerDef,
  svgPolyline,
  topologyBorderSemantic,
  visualUnits
};
