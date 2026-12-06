// Native editable diagram engines for presentation-builder.mjs:
// 1. architecture: multi-tier system architecture with typed component nodes,
//    optional cross-cutting vertical sidebar, and directional connector edges.
// 2. flowchart: auto-laid-out directed graph with start/end/process/decision/io/data
//    nodes, LR/TB directions, optional swimlanes, branches, and loop-back routing.
// 3. sequence: actor lifelines with numbered sync/async/self-call message arrows.
// 4. diagram: offline-sanitized custom SVG rasterized at 2x DPI into PNG for PPTX
//    and embedded directly in the 16:9 HTML preview.

import { mixHex } from './presentation-style-extractor.mjs';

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

const estimateEdgePillW = (text) => (text ? Math.min(2.6, Math.max(0.58, visualUnits(text) * 0.128 + 0.30)) : 0);

const addPptxEdgeLabel = (slideObj, theme, { x, y, text, color, pillH = 0.22 }) => {
  if (!text) return;
  const pillW = estimateEdgePillW(text);
  const pillX = Math.max(0.28, Math.min(13.05 - pillW, x - pillW / 2));
  const pillY = Math.max(0.18, Math.min(7.20 - pillH, y - pillH / 2));
  slideObj.addShape('roundRect', {
    x: pillX,
    y: pillY,
    w: pillW,
    h: pillH,
    rectRadius: 0.11,
    fill: { color: theme.bg },
    line: { color: color || theme.border, width: 0.75 }
  });
  slideObj.addText(text, {
    x: pillX + 0.04,
    y: pillY,
    w: pillW - 0.08,
    h: pillH,
    fontFace: fontCjkOf(theme),
    fontSize: 8.5,
    bold: true,
    color: color || theme.title,
    align: 'center',
    valign: 'middle',
    margin: 0
  });
};

const svgMarkerDef = (id, color) =>
  `<marker id="${escapeHtml(id)}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 0 1.2 L 9.5 5 L 0 8.8 z" fill="${hexCss(color)}"/></marker>`;

const svgPolyline = (points, { color, width = 2, dashed = false, markerId, bidirectional = false, scaleX, scaleY, edgeIndex } = {}) => {
  const d = points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${(pt.x * scaleX).toFixed(1)} ${(pt.y * scaleY).toFixed(1)}`).join(' ');
  const attrs = [
    edgeIndex !== undefined ? `data-svg-edge="${escapeHtml(edgeIndex)}"` : '',
    `d="${d}"`,
    'fill="none"',
    `stroke="${hexCss(color)}"`,
    `stroke-width="${width}"`,
    dashed ? 'stroke-dasharray="6 4"' : '',
    `marker-end="url(#${escapeHtml(markerId)})"`,
    bidirectional ? `marker-start="url(#${escapeHtml(markerId)})"` : ''
  ].filter(Boolean).join(' ');
  return `<path ${attrs}/>`;
};

const svgEdgeLabel = (theme, { x, y, text, color, scaleX, scaleY, edgeIndex } = {}) => {
  if (!text) return '';
  const w = Math.min(240, Math.max(54, Math.round(visualUnits(text) * 12.0 + 26)));
  const h = 21;
  const rectLeft = Math.max(24, Math.min(1256 - w, x * scaleX - w / 2));
  const rectTop = Math.max(16, Math.min(700 - h, y * scaleY - h / 2));
  const cx = rectLeft + w / 2;
  const cy = rectTop + h / 2;
  const edgeAttr = edgeIndex !== undefined ? ` data-edge-index="${escapeHtml(edgeIndex)}"` : '';
  return `<g>
    <rect data-svg-box="edge-label" x="${rectLeft.toFixed(1)}" y="${rectTop.toFixed(1)}" width="${w}" height="${h}" rx="10.5"${edgeAttr} fill="${hexCss(theme.bg)}" stroke="${hexCss(color || theme.border)}" stroke-width="1"/>
    <text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" fill="${hexCss(color || theme.title)}" font-size="11.5" font-weight="700">${escapeHtml(text)}</text>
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
// 1. ARCHITECTURE DIAGRAM LAYOUT ENGINE
// =========================================================================

export function computeArchitectureLayout(slide, topY, contentH) {
  const hasCallout = Boolean(slide.callout);
  const hasSidebar = Boolean(slide.sidebar);
  const calloutH = hasCallout ? 0.68 : 0;
  const diagramH = contentH - (hasCallout ? calloutH + 0.18 : 0);
  const totalX = 0.72;
  const totalW = 11.88;
  const sidebarW = hasSidebar ? 2.42 : 0;
  const sidebarGap = hasSidebar ? 0.26 : 0;
  const mainW = totalW - sidebarW - sidebarGap;

  const layerCount = slide.layers.length;
  const layerGap = layerCount >= 7 ? 0.11 : (layerCount >= 6 ? 0.14 : (layerCount >= 4 ? 0.24 : 0.30));
  const layerH = (diagramH - layerGap * (layerCount - 1)) / layerCount;
  const labelColW = 1.72;

  const nodeMap = new Map();
  const layerBoxes = slide.layers.map((layer, layerIdx) => {
    const y = topY + layerIdx * (layerH + layerGap);
    const innerX = totalX + labelColW + 0.14;
    const innerW = mainW - labelColW - 0.28;
    const nodeCount = layer.nodes.length;
    const nodeGap = nodeCount >= 5 ? 0.14 : 0.20;
    const nodeW = (innerW - nodeGap * (nodeCount - 1)) / nodeCount;
    const nodePadY = layerH > 1.35 ? 0.16 : (layerH >= 0.85 ? 0.11 : Math.max(0.035, layerH * 0.08));
    const maxNodeH = Math.max(0.30, layerH - nodePadY * 2);
    const nodeH = layerH >= 0.85 ? Math.max(0.62, maxNodeH) : maxNodeH;
    const nodeY = y + (layerH - nodeH) / 2;

    const nodes = layer.nodes.map((node, nodeIdx) => {
      const x = innerX + nodeIdx * (nodeW + nodeGap);
      const placed = {
        ...node,
        layerIndex: layerIdx,
        nodeIndex: nodeIdx,
        x,
        y: nodeY,
        w: nodeW,
        h: nodeH,
        cx: x + nodeW / 2,
        cy: nodeY + nodeH / 2,
        tone: node.tone || layer.tone
      };
      if (node.id) nodeMap.set(node.id, placed);
      return placed;
    });

    const box = {
      ...layer,
      layerIndex: layerIdx,
      x: totalX,
      y,
      w: mainW,
      h: layerH,
      labelW: labelColW,
      nodes
    };
    if (layer.id) nodeMap.set(layer.id, { ...box, cx: box.x + box.w / 2, cy: box.y + box.h / 2, isLayer: true });
    return box;
  });

  let sidebarBox = null;
  if (hasSidebar) {
    const sx = totalX + mainW + sidebarGap;
    const headerH = 0.56;
    const itemCount = Math.max(1, slide.sidebar.items.length);
    const itemGap = itemCount <= 3 ? 0.20 : 0.14;
    const availH = diagramH - headerH - 0.24;
    const itemH = Math.min(1.12, (availH - itemGap * (itemCount - 1)) / itemCount);
    const totalItemsH = itemH * itemCount + itemGap * (itemCount - 1);
    const startItemY = topY + headerH + 0.08 + Math.max(0, (availH - totalItemsH) * 0.35);
    const items = slide.sidebar.items.map((item, idx) => {
      const iy = startItemY + idx * (itemH + itemGap);
      const placed = {
        ...item,
        x: sx + 0.16,
        y: iy,
        w: sidebarW - 0.32,
        h: itemH,
        cx: sx + sidebarW / 2,
        cy: iy + itemH / 2
      };
      if (item.id) nodeMap.set(item.id, placed);
      return placed;
    });
    sidebarBox = {
      ...slide.sidebar,
      x: sx,
      y: topY,
      w: sidebarW,
      h: diagramH,
      items
    };
    if (slide.sidebar.id) {
      nodeMap.set(slide.sidebar.id, { ...sidebarBox, cx: sx + sidebarW / 2, cy: topY + diagramH / 2, isSidebar: true });
    }
  }

  // Compute obstacle-avoiding orthogonal edges between nodes/layers/sidebar
  const edges = [];
  const rawEdges = Array.isArray(slide.edges) ? slide.edges : [];
  let channelUse = 0;
  const usedSkipCorridors = new Map();
  const interLayerGapY = (upperIdx) => {
    const upper = layerBoxes[upperIdx];
    const lower = layerBoxes[upperIdx + 1];
    if (!upper || !lower) return topY;
    return (upper.y + upper.h + lower.y) / 2;
  };
  const isVerticalCorridorClear = (x, minLayerIdx, maxLayerIdx, margin = 0.05) => {
    for (let li = minLayerIdx + 1; li < maxLayerIdx; li += 1) {
      const layer = layerBoxes[li];
      if (!layer) continue;
      for (const node of layer.nodes) {
        if (x >= node.x - margin && x <= node.x + node.w + margin) return false;
      }
    }
    return true;
  };
  const pickSkipCorridorX = (src, dst, minLayerIdx, maxLayerIdx) => {
    const candidates = [];
    const innerLeft = totalX + labelColW + 0.07;
    if (isVerticalCorridorClear(innerLeft, minLayerIdx, maxLayerIdx)) candidates.push({ x: innerLeft, innerNodeGap: false });
    const firstMidLayer = layerBoxes[minLayerIdx + 1];
    if (firstMidLayer && firstMidLayer.nodes.length >= 2) {
      for (let i = 0; i < firstMidLayer.nodes.length - 1; i += 1) {
        const leftNode = firstMidLayer.nodes[i];
        const rightNode = firstMidLayer.nodes[i + 1];
        const gapMidX = (leftNode.x + leftNode.w + rightNode.x) / 2;
        if (isVerticalCorridorClear(gapMidX, minLayerIdx, maxLayerIdx)) candidates.push({ x: gapMidX, innerNodeGap: true });
      }
    }
    const rightGutterX = hasSidebar
      ? totalX + mainW + sidebarGap * 0.48
      : totalX + mainW - 0.07;
    candidates.push({ x: rightGutterX, innerNodeGap: false });

    const targetX = (src.cx + dst.cx) / 2;
    let bestX = candidates[0].x;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const cand of candidates) {
      const key = Math.round(cand.x * 20);
      const reusePenalty = (usedSkipCorridors.get(key) || 0) * 1.8;
      // Prefer clean outer gutters over slicing vertically through narrow gaps between intermediate-layer cards.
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
    const nudge = usage > 0 ? ((usage % 2 === 1 ? 1 : -1) * Math.min(0.05, usage * 0.03)) : 0;
    return bestX + nudge;
  };

  rawEdges.forEach((edge, idx) => {
    const src = nodeMap.get(edge.from);
    const dst = nodeMap.get(edge.to);
    if (!src || !dst) return;

    let points;
    let labelPos;
    const isSrcSidebar = Boolean(src.isSidebar || (sidebarBox && src.x >= sidebarBox.x - 0.05));
    const isDstSidebar = Boolean(dst.isSidebar || (sidebarBox && dst.x >= sidebarBox.x - 0.05));
    const sameLayer = !isSrcSidebar && !isDstSidebar
      && typeof src.layerIndex === 'number' && src.layerIndex === dst.layerIndex;

    if (sameLayer) {
      const adjacent = Math.abs(src.nodeIndex - dst.nodeIndex) <= 1;
      if (adjacent) {
        const leftToRight = src.cx <= dst.cx;
        const x1 = leftToRight ? src.x + src.w : src.x;
        const x2 = leftToRight ? dst.x : dst.x + dst.w;
        const y = (src.cy + dst.cy) / 2;
        points = [{ x: x1, y }, { x: x2, y }];
        const pillW = estimateEdgePillW(edge.label);
        const layer = layerBoxes[src.layerIndex];
        if (edge.label && Math.abs(x2 - x1) < pillW + 0.08 && layer) {
          const labelY = src.layerIndex > 0
            ? interLayerGapY(src.layerIndex - 1)
            : (src.layerIndex < layerBoxes.length - 1 ? interLayerGapY(src.layerIndex) : layer.y - 0.14);
          labelPos = { x: (x1 + x2) / 2, y: labelY };
        } else {
          labelPos = { x: (x1 + x2) / 2, y: y - 0.18 };
        }
      } else {
        // Non-adjacent nodes in the same tier: detour cleanly via the gap channel above/below the tier
        const layer = layerBoxes[src.layerIndex];
        const useTopGap = src.layerIndex > 0;
        const offset = (channelUse % 2) * Math.min(0.06, layerGap * 0.25);
        channelUse += 1;
        const channelY = useTopGap
          ? layer.y - layerGap * 0.45 - offset
          : layer.y + layer.h + layerGap * 0.45 + offset;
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
    } else if (isSrcSidebar || isDstSidebar) {
      // Connection into/from right sidebar: avoid crossing nodes to the right of a non-rightmost node
      const mainNode = isSrcSidebar ? dst : src;
      const sbNode = isSrcSidebar ? src : dst;
      const layer = typeof mainNode.layerIndex === 'number' ? layerBoxes[mainNode.layerIndex] : null;
      const hasBlockingRightNode = Boolean(layer && typeof mainNode.nodeIndex === 'number'
        && mainNode.nodeIndex < layer.nodes.length - 1);

      if (!hasBlockingRightNode) {
        const srcOnRight = src.cx > dst.cx;
        const x1 = srcOnRight ? src.x : src.x + src.w;
        const x2 = srcOnRight ? dst.x + dst.w : dst.x;
        const y1 = src.cy;
        const y2 = dst.cy;
        const mx = totalX + mainW + sidebarGap * 0.5;
        points = Math.abs(y1 - y2) < 0.08
          ? [{ x: x1, y: y1 }, { x: x2, y: y2 }]
          : [{ x: x1, y: y1 }, { x: mx, y: y1 }, { x: mx, y: y2 }, { x: x2, y: y2 }];
        labelPos = { x: mx, y: (y1 + y2) / 2 - (Math.abs(y1 - y2) < 0.08 ? 0.18 : 0) };
      } else {
        // Route out into the inter-layer gap channel, over to the sidebar gutter, then horizontally into sidebar!
        const useBottomGap = mainNode.layerIndex < layerBoxes.length - 1;
        const channelY = useBottomGap
          ? layer.y + layer.h + layerGap * 0.48
          : layer.y - layerGap * 0.48;
        const exitY = useBottomGap ? mainNode.y + mainNode.h : mainNode.y;
        const gutterX = totalX + mainW + sidebarGap * 0.48;
        const sbEdgeX = sbNode.x;
        const rawPts = [
          { x: mainNode.cx, y: exitY },
          { x: mainNode.cx, y: channelY },
          { x: gutterX, y: channelY },
          { x: gutterX, y: sbNode.cy },
          { x: sbEdgeX, y: sbNode.cy }
        ];
        points = isSrcSidebar ? rawPts.reverse() : rawPts;
        labelPos = { x: (mainNode.cx + gutterX) / 2, y: channelY };
      }
    } else {
      const goingDown = src.cy < dst.cy;
      const y1 = goingDown ? src.y + src.h : src.y;
      const y2 = goingDown ? dst.y : dst.y + dst.h;
      const x1 = src.cx;
      const x2 = dst.cx;
      const hasLayerIndices = typeof src.layerIndex === 'number' && typeof dst.layerIndex === 'number';
      const layerSpan = hasLayerIndices ? Math.abs(dst.layerIndex - src.layerIndex) : 1;

      if (hasLayerIndices && layerSpan > 1) {
        // Skip-layer edge: NEVER cut through intermediate layer nodes or place labels on top of them.
        // Route out into the adjacent inter-layer gap, traverse a clear vertical corridor, then enter target gap.
        const minLayerIdx = Math.min(src.layerIndex, dst.layerIndex);
        const maxLayerIdx = Math.max(src.layerIndex, dst.layerIndex);
        const exitGapIdx = goingDown ? src.layerIndex : src.layerIndex - 1;
        const enterGapIdx = goingDown ? dst.layerIndex - 1 : dst.layerIndex;
        const exitGapY = interLayerGapY(exitGapIdx);
        const enterGapY = interLayerGapY(enterGapIdx);
        const corridorX = pickSkipCorridorX(src, dst, minLayerIdx, maxLayerIdx);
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
        if (exitSpan >= enterSpan) {
          labelPos = { x: (x1 + corridorX) / 2, y: exitGapY };
        } else {
          labelPos = { x: (x2 + corridorX) / 2, y: enterGapY };
        }
      } else {
        const gapY = hasLayerIndices
          ? interLayerGapY(Math.min(src.layerIndex, dst.layerIndex))
          : (y1 + y2) / 2;
        if (Math.abs(x1 - x2) < 0.15) {
          const xm = (x1 + x2) / 2;
          points = [{ x: xm, y: y1 }, { x: xm, y: y2 }];
          labelPos = { x: xm, y: gapY };
        } else {
          points = [
            { x: x1, y: y1 },
            { x: x1, y: gapY },
            { x: x2, y: gapY },
            { x: x2, y: y2 }
          ];
          labelPos = { x: (x1 + x2) / 2, y: gapY };
        }
      }
    }

    edges.push({ ...edge, index: idx, points, labelPos });
  });

  // De-conflict edge label pills that land near each other on the same inter-layer gap
  const placedLabelRects = [];
  for (const edge of edges) {
    if (!edge.label || !edge.labelPos) continue;
    const pillW = Math.min(2.1, Math.max(0.58, visualUnits(edge.label) * 0.12 + 0.28));
    const pillH = 0.24;
    let lx = edge.labelPos.x;
    const ly = edge.labelPos.y;
    const collides = (cx, cy) => placedLabelRects.some((r) => (
      Math.abs(cx - r.cx) < (pillW + r.w) / 2 + 0.08
      && Math.abs(cy - r.cy) < (pillH + r.h) / 2 + 0.04
    ));
    if (collides(lx, ly)) {
      const step = pillW * 0.65 + 0.18;
      for (const delta of [step, -step, step * 2, -step * 2]) {
        const candidateX = Math.max(totalX + labelColW + pillW / 2, Math.min(totalX + mainW - pillW / 2, lx + delta));
        if (!collides(candidateX, ly)) {
          lx = candidateX;
          break;
        }
      }
    }
    edge.labelPos = { x: lx, y: ly };
    placedLabelRects.push({ cx: lx, cy: ly, w: pillW, h: pillH });
  }

  // If no explicit edges were supplied, draw subtle vertical tier flow arrows between adjacent layers
  const autoTierArrows = [];
  if (edges.length === 0 && layerBoxes.length >= 2) {
    for (let i = 0; i < layerBoxes.length - 1; i += 1) {
      const upper = layerBoxes[i];
      const lower = layerBoxes[i + 1];
      const cx = upper.x + upper.labelW + (upper.w - upper.labelW) / 2;
      autoTierArrows.push({
        points: [{ x: cx, y: upper.y + upper.h + 0.02 }, { x: cx, y: lower.y - 0.02 }]
      });
    }
  }

  return {
    layerBoxes,
    sidebarBox,
    edges,
    autoTierArrows,
    calloutBox: hasCallout ? { x: totalX, y: topY + diagramH + 0.18, w: totalW, h: calloutH } : null
  };
}

const NODE_SHAPE_MAP = {
  service: 'roundRect',
  component: 'roundRect',
  client: 'roundRect',
  gateway: 'hexagon',
  store: 'flowChartMagneticDisk',
  database: 'flowChartMagneticDisk',
  external: 'cloud',
  queue: 'parallelogram'
};

export function renderArchitectureToPptx(slideObj, slide, deck, topY, contentH) {
  const { theme } = deck;
  const layout = computeArchitectureLayout(slide, topY, contentH);
  const cjk = fontCjkOf(theme);
  const latin = fontLatinOf(theme);
  const layerBox = diagramBoxShape(deck, 0.06);
  const labelBox = diagramBoxShape(deck, 0.05);
  const nodeBox = diagramBoxShape(deck, 0.08);
  const sbBox = diagramBoxShape(deck, 0.08);
  const itemBox = diagramBoxShape(deck, 0.06);

  // 1. Layer containers + left tier badge
  for (const layer of layout.layerBoxes) {
    const tone = resolveDiagramTone(layer.tone, theme, layer.layerIndex);
    slideObj.addShape(layerBox.shape, {
      x: layer.x, y: layer.y, w: layer.w, h: layer.h, ...layerBox.extra,
      fill: { color: theme.surface },
      line: { color: theme.border, width: 1 }
    });
    // Left tier header band
    const labelInset = layer.h < 0.72 ? 0.04 : 0.06;
    slideObj.addShape(labelBox.shape, {
      x: layer.x + labelInset, y: layer.y + labelInset, w: layer.labelW - 0.10, h: Math.max(0.20, layer.h - labelInset * 2), ...labelBox.extra,
      fill: { color: tone.fill },
      line: { color: tone.stroke, width: 1 }
    });
    slideObj.addShape('rect', {
      x: layer.x + labelInset, y: layer.y + labelInset * 1.5, w: 0.06, h: Math.max(0.14, layer.h - labelInset * 3),
      fill: { color: tone.stroke }, line: { type: 'none' }
    });
    const hasBadge = Boolean(layer.badge) && layer.h >= 0.62;
    if (hasBadge) {
      slideObj.addText(layer.badge.toUpperCase(), {
        x: layer.x + 0.18, y: layer.y + (layer.h < 0.80 ? 0.07 : 0.14), w: layer.labelW - 0.30, h: layer.h < 0.80 ? 0.17 : 0.22,
        fontFace: latin, fontSize: layer.h < 0.80 ? 7.5 : 8.5, bold: true, color: tone.badge, margin: 0
      });
    }
    const layerTitleSize = layer.h < 0.65 ? 9.5 : (layer.h < 0.85 ? 10.5 : (layer.h < 1.1 ? 11.5 : 13));
    slideObj.addText(layer.title, {
      x: layer.x + 0.18,
      y: hasBadge ? layer.y + (layer.h < 0.80 ? 0.24 : 0.34) : layer.y + (layer.h < 0.80 ? 0.05 : 0.12),
      w: layer.labelW - 0.30,
      h: hasBadge ? Math.max(0.22, layer.h - (layer.h < 0.80 ? 0.30 : 0.44)) : Math.max(0.22, layer.h - (layer.h < 0.80 ? 0.10 : 0.24)),
      fontFace: cjk,
      fontSize: layerTitleSize,
      bold: true,
      color: theme.title,
      valign: 'middle',
      margin: 0
    });

    // 2. Component nodes inside the layer
    const isCorporateDiagram = Boolean(theme.diagramTones);
    for (const node of layer.nodes) {
      const nodeTone = resolveDiagramTone(node.tone, theme, layer.layerIndex);
      const mappedShape = NODE_SHAPE_MAP[node.kind] || 'roundRect';
      const isBox = mappedShape === 'roundRect';
      const shapeName = isBox ? nodeBox.shape : mappedShape;
      const isStore = shapeName === 'flowChartMagneticDisk';
      const nodeFill = node.emphasis
        ? nodeTone.fill
        : (isCorporateDiagram && !theme.isDark ? 'FFFFFF' : theme.surfaceAlt);
      const nodeBorderColor = isCorporateDiagram && !node.emphasis ? theme.border : nodeTone.stroke;
      slideObj.addShape(shapeName, {
        x: node.x, y: node.y, w: node.w, h: node.h,
        ...(isBox ? nodeBox.extra : {}),
        fill: { color: nodeFill },
        line: { color: nodeBorderColor, width: node.emphasis ? 1.5 : (isCorporateDiagram ? 0.9 : 1.1) }
      });
      if (isBox) {
        slideObj.addShape('rect', {
          x: node.x + (shapeName === 'rect' ? 0 : 0.03), y: node.y, w: node.w - (shapeName === 'rect' ? 0 : 0.06), h: isCorporateDiagram ? 0.032 : 0.05,
          fill: { color: nodeTone.stroke }, line: { type: 'none' }
        });
      }
      const compactNode = node.h < 0.62;
      const veryCompactNode = node.h < 0.50;
      const padTop = isStore ? Math.max(0.18, node.h * 0.28) : (veryCompactNode ? 0.04 : (compactNode ? 0.055 : 0.09));
      const padBottom = veryCompactNode ? 0.03 : (compactNode ? 0.045 : 0.06);
      const hasDetail = Boolean(node.detail);
      const hasTag = Boolean(node.tag) && node.h >= 0.95;
      let cursorY = node.y + padTop;
      if (hasTag) {
        slideObj.addText(node.tag.toUpperCase(), {
          x: node.x + 0.10, y: cursorY, w: node.w - 0.20, h: 0.20,
          fontFace: latin, fontSize: 8, bold: true, color: nodeTone.badge, align: 'center', margin: 0
        });
        cursorY += 0.20;
      }
      const availNodeH = Math.max(0.20, node.y + node.h - cursorY - padBottom);
      const titleH = hasDetail ? Math.min(compactNode ? 0.24 : 0.36, availNodeH * 0.50) : availNodeH;
      const nodeTitleSize = veryCompactNode
        ? (node.w < 1.8 ? 8.5 : 9.5)
        : (compactNode ? (node.w < 1.8 ? 9.5 : 10.5) : (node.w < 1.8 ? 10.5 : 12));
      const nodeDetailSize = veryCompactNode
        ? (node.w < 1.8 ? 7.2 : 7.8)
        : (compactNode ? (node.w < 1.8 ? 7.8 : 8.5) : (node.w < 1.8 ? 8.5 : 9.5));
      slideObj.addText(node.label, {
        x: node.x + 0.08, y: cursorY, w: node.w - 0.16, h: Math.max(0.18, titleH),
        fontFace: cjk, fontSize: nodeTitleSize, bold: true, color: theme.title,
        align: 'center', valign: hasDetail ? 'bottom' : 'middle', margin: 0
      });
      if (hasDetail) {
        slideObj.addText(node.detail, {
          x: node.x + 0.08, y: cursorY + titleH + (compactNode ? 0.01 : 0.02), w: node.w - 0.16, h: Math.max(0.16, node.y + node.h - cursorY - titleH - padBottom - (compactNode ? 0.01 : 0.02)),
          fontFace: cjk, fontSize: nodeDetailSize, color: theme.muted,
          align: 'center', valign: 'top', margin: 0
        });
      }
    }
  }

  // 3. Optional cross-cutting vertical sidebar
  if (layout.sidebarBox) {
    const sb = layout.sidebarBox;
    const isCorporateDiagram = Boolean(theme.diagramTones);
    const sbTone = resolveDiagramTone(sb.tone || (isCorporateDiagram ? 'secondary' : 'amber'), theme, 3);
    slideObj.addShape(sbBox.shape, {
      x: sb.x, y: sb.y, w: sb.w, h: sb.h, ...sbBox.extra,
      fill: { color: isCorporateDiagram ? theme.surface : sbTone.fill },
      line: { color: isCorporateDiagram ? theme.border : sbTone.stroke, width: 1.1, dashType: 'dash' }
    });
    slideObj.addText(sb.title, {
      x: sb.x + 0.14, y: sb.y + 0.14, w: sb.w - 0.28, h: 0.36,
      fontFace: cjk, fontSize: 12.5, bold: true, color: sbTone.badge, align: 'center', valign: 'middle', margin: 0
    });
    for (const item of sb.items) {
      slideObj.addShape(itemBox.shape, {
        x: item.x, y: item.y, w: item.w, h: item.h, ...itemBox.extra,
        fill: { color: isCorporateDiagram && !theme.isDark ? 'FFFFFF' : theme.surface },
        line: { color: isCorporateDiagram ? theme.border : sbTone.stroke, width: 0.85 }
      });
      slideObj.addText(item.label, {
        x: item.x + 0.10, y: item.y + 0.06, w: item.w - 0.20, h: item.detail ? item.h * 0.46 : item.h - 0.12,
        fontFace: cjk, fontSize: 10.5, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
      });
      if (item.detail) {
        slideObj.addText(item.detail, {
          x: item.x + 0.10, y: item.y + item.h * 0.48, w: item.w - 0.20, h: item.h * 0.46,
          fontFace: cjk, fontSize: 8.8, color: theme.muted, align: 'center', valign: 'top', margin: 0
        });
      }
    }
  }

  // 4. Explicit edges or auto tier arrows (polylines first, then label pills on top)
  const defaultEdgeColor = defaultEdgeColorOf(theme);
  for (const edge of layout.edges) {
    const edgeTone = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdgeColor;
    addPptxPolyline(slideObj, edge.points, {
      color: edgeTone,
      width: 1.6,
      dashType: edge.style === 'dashed' ? 'dash' : 'solid',
      bidirectional: Boolean(edge.bidirectional)
    });
  }
  for (const arrow of layout.autoTierArrows) {
    addPptxPolyline(slideObj, arrow.points, { color: defaultEdgeColor, width: 1.8 });
  }
  for (const edge of layout.edges) {
    if (!edge.label) continue;
    const edgeTone = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdgeColor;
    addPptxEdgeLabel(slideObj, theme, { x: edge.labelPos.x, y: edge.labelPos.y, text: edge.label, color: edgeTone });
  }

  // 5. Optional bottom callout strip
  if (layout.calloutBox) {
    const cb = layout.calloutBox;
    slideObj.addShape(itemBox.shape, {
      x: cb.x, y: cb.y, w: cb.w, h: cb.h, ...itemBox.extra,
      fill: { color: theme.surfaceAlt }, line: { color: theme.border, width: 1 }
    });
    slideObj.addShape('rect', {
      x: cb.x, y: cb.y + 0.08, w: 0.07, h: cb.h - 0.16,
      fill: { color: theme.accent }, line: { type: 'none' }
    });
    slideObj.addText(slide.callout, {
      x: cb.x + 0.22, y: cb.y + 0.08, w: cb.w - 0.36, h: cb.h - 0.16,
      fontFace: cjk, fontSize: 12, color: theme.title, valign: 'middle', margin: 0
    });
  }
}

export function renderArchitectureHtml(slide, deck, topIn, contentHIn, { inToPx, box }) {
  const { theme } = deck;
  const layout = computeArchitectureLayout(slide, topIn, contentHIn);
  const scaleX = 1280 / 13.333;
  const scaleY = 720 / 7.5;
  const parts = [];

  const isCorporateDiagram = Boolean(theme.diagramTones);
  for (const layer of layout.layerBoxes) {
    const tone = resolveDiagramTone(layer.tone, theme, layer.layerIndex);
    const compactLayer = layer.h < 0.85;
    const veryCompactLayer = layer.h < 0.65;
    const labelStyle = veryCompactLayer
      ? 'left:4px;top:4px;bottom:4px;padding:3px 8px;'
      : (compactLayer ? 'left:5px;top:5px;bottom:5px;padding:4px 9px;' : '');
    const layerTitleStyle = veryCompactLayer
      ? 'font-size:12.5px;line-height:1.15;'
      : (compactLayer ? 'font-size:14px;line-height:1.18;' : '');
    const layerBadgeStyle = compactLayer ? 'font-size:9.5px;margin-bottom:1px;' : '';
    const showLayerBadge = Boolean(layer.badge) && layer.h >= 0.62;
    parts.push(`<div class="diag-layer" style="left:${inToPx(layer.x)}px;top:${inToPx(layer.y)}px;width:${inToPx(layer.w)}px;height:${inToPx(layer.h)}px;">
      <div class="diag-layer-label" style="${labelStyle}width:${inToPx(layer.labelW - 0.10)}px;background:${hexCss(tone.fill)};border-color:${hexCss(tone.stroke)};border-left:5px solid ${hexCss(tone.stroke)};">
        ${showLayerBadge ? `<div class="diag-badge" style="color:${hexCss(tone.badge)};${layerBadgeStyle}">${escapeHtml(layer.badge)}</div>` : ''}
        <div class="diag-layer-title" style="${layerTitleStyle}">${escapeHtml(layer.title)}</div>
      </div>
    </div>`);
    for (const node of layer.nodes) {
      const nodeTone = resolveDiagramTone(node.tone, theme, layer.layerIndex);
      const radius = node.kind === 'store' || node.kind === 'database' ? '14px / 8px' : node.kind === 'external' ? '20px' : (isCorporateDiagram ? '4px' : '8px');
      const nodeBg = node.emphasis ? nodeTone.fill : (isCorporateDiagram && !theme.isDark ? 'FFFFFF' : theme.surfaceAlt);
      const nodeBorderColor = isCorporateDiagram && !node.emphasis ? theme.border : nodeTone.stroke;
      const borderW = node.emphasis ? 1.8 : (isCorporateDiagram ? 1 : 1.5);
      const topW = isCorporateDiagram ? 3 : 4;
      const compactNode = node.h < 0.62;
      const veryCompactNode = node.h < 0.50;
      const nodePadding = veryCompactNode ? '2px 6px' : (compactNode ? '4px 8px' : '8px 10px');
      const nodeTitleStyle = veryCompactNode
        ? 'font-size:11.5px;line-height:1.12;'
        : (compactNode ? 'font-size:13px;line-height:1.16;' : '');
      const nodeDetailStyle = veryCompactNode
        ? 'font-size:9.5px;line-height:1.14;margin-top:1px;'
        : (compactNode ? 'font-size:10.5px;line-height:1.18;margin-top:2px;' : '');
      parts.push(box(`arch-${node.id || `${layer.layerIndex}-${node.nodeIndex}`}`, node.x, node.y, node.w, node.h,
        `padding:${nodePadding};border-radius:${radius};background:${hexCss(nodeBg)};border:${borderW}px solid ${hexCss(nodeBorderColor)};border-top:${topW}px solid ${hexCss(nodeTone.stroke)};display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;`,
        `${node.tag && node.h >= 0.95 ? `<div class="diag-badge" style="color:${hexCss(nodeTone.badge)};">${escapeHtml(node.tag)}</div>` : ''}
         <div class="diag-node-title" style="${nodeTitleStyle}">${escapeHtml(node.label)}</div>
         ${node.detail ? `<div class="diag-node-detail" style="${nodeDetailStyle}">${escapeHtml(node.detail)}</div>` : ''}`));
    }
  }

  if (layout.sidebarBox) {
    const sb = layout.sidebarBox;
    const sbTone = resolveDiagramTone(sb.tone || (isCorporateDiagram ? 'secondary' : 'amber'), theme, 3);
    parts.push(`<div class="diag-sidebar" style="left:${inToPx(sb.x)}px;top:${inToPx(sb.y)}px;width:${inToPx(sb.w)}px;height:${inToPx(sb.h)}px;background:${hexCss(isCorporateDiagram ? theme.surface : sbTone.fill)};border:1.5px dashed ${hexCss(isCorporateDiagram ? theme.border : sbTone.stroke)};">
      <div class="diag-sidebar-title" style="color:${hexCss(sbTone.badge)};">${escapeHtml(sb.title)}</div>
    </div>`);
    for (const item of sb.items) {
      parts.push(box(`arch-sb-${item.id || item.label}`, item.x, item.y, item.w, item.h,
        `padding:6px 10px;background:${hexCss(isCorporateDiagram && !theme.isDark ? 'FFFFFF' : theme.surface)};border:1px solid ${hexCss(isCorporateDiagram ? theme.border : sbTone.stroke)};display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;`,
        `<div class="diag-node-title">${escapeHtml(item.label)}</div>${item.detail ? `<div class="diag-node-detail">${escapeHtml(item.detail)}</div>` : ''}`));
    }
  }

  // SVG overlay for connectors
  const defs = [];
  const paths = [];
  const labels = [];
  const defaultEdgeColor = defaultEdgeColorOf(theme);
  layout.edges.forEach((edge, idx) => {
    const color = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdgeColor;
    const markerId = `arch-arr-${slide.index}-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    paths.push(svgPolyline(edge.points, { color, width: 2.2, dashed: edge.style === 'dashed', markerId, bidirectional: Boolean(edge.bidirectional), scaleX, scaleY, edgeIndex: idx }));
    if (edge.label) labels.push(svgEdgeLabel(theme, { ...edge.labelPos, text: edge.label, color, scaleX, scaleY, edgeIndex: idx }));
  });
  layout.autoTierArrows.forEach((arrow, idx) => {
    const markerId = `arch-tier-${slide.index}-${idx}`;
    defs.push(svgMarkerDef(markerId, defaultEdgeColor));
    paths.push(svgPolyline(arrow.points, { color: defaultEdgeColor, width: 2.4, markerId, scaleX, scaleY }));
  });
  if (paths.length) {
    parts.push(`<svg class="diag-overlay" viewBox="0 0 1280 720" width="1280" height="720"><defs>${defs.join('')}</defs>${paths.join('')}${labels.join('')}</svg>`);
  }

  if (layout.calloutBox) {
    const cb = layout.calloutBox;
    parts.push(box('arch-callout', cb.x, cb.y, cb.w, cb.h, 'padding:10px 18px;border-left:5px solid var(--accent);background:var(--surface-alt);display:flex;align-items:center;',
      `<div class="body-sm" style="margin:0;color:var(--title);">${escapeHtml(slide.callout)}</div>`));
  }

  return parts.join('');
}

// =========================================================================
// 2. FLOWCHART LAYOUT ENGINE (Auto-rank + Branches + Loop-back Routing)
// =========================================================================

export function computeFlowchartLayout(slide, topY, contentH) {
  const hasCallout = Boolean(slide.callout);
  const calloutH = hasCallout ? 0.66 : 0;
  const areaX = 0.72;
  const areaW = 11.88;
  const areaY = topY + 0.06;
  const areaH = contentH - (hasCallout ? calloutH + 0.24 : 0.10);
  const direction = slide.direction === 'TB' ? 'TB' : 'LR';

  const nodes = slide.nodes;
  const edges = slide.edges;
  const nodeIndexById = new Map(nodes.map((n, i) => [n.id, i]));

  // Assign topological ranks (ignoring back-edges so cycles/loops lay out cleanly!)
  const ranks = new Map(nodes.map((n) => [n.id, 0]));
  const forwardAdj = new Map(nodes.map((n) => [n.id, []]));
  const backEdgeSet = new Set();

  edges.forEach((edge, idx) => {
    const fromIdx = nodeIndexById.get(edge.from);
    const toIdx = nodeIndexById.get(edge.to);
    if (fromIdx === undefined || toIdx === undefined) return;
    const explicitLoop = edge.condition === 'loop' || toIdx <= fromIdx;
    if (explicitLoop) {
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
    cx - pillW / 2 >= 0.30
    && cx + pillW / 2 <= 13.02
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

export function renderFlowchartToPptx(slideObj, slide, deck, topY, contentH) {
  const { theme } = deck;
  const layout = computeFlowchartLayout(slide, topY, contentH);
  const cjk = fontCjkOf(theme);
  const laneBox = diagramBoxShape(deck, 0.04);
  const procBox = diagramBoxShape(deck, 0.10);
  const cbBox = diagramBoxShape(deck, 0.06);

  // 1. Optional swimlanes background
  layout.laneBands.forEach((band, idx) => {
    slideObj.addShape(laneBox.shape, {
      x: band.x, y: band.y, w: band.w, h: band.h, ...laneBox.extra,
      fill: { color: idx % 2 === 0 ? theme.surface : theme.surfaceAlt },
      line: { color: theme.border, width: 0.75 }
    });
    if (layout.direction === 'LR') {
      slideObj.addShape('rect', {
        x: band.x, y: band.y, w: band.headerW, h: band.h,
        fill: { color: theme.accentSoft }, line: { color: theme.border, width: 0.75 }
      });
      slideObj.addText(band.title, {
        x: band.x + 0.08, y: band.y + 0.08, w: band.headerW - 0.16, h: band.h - 0.16,
        fontFace: cjk, fontSize: 11, bold: true, color: theme.accent, align: 'center', valign: 'middle', margin: 0
      });
    } else {
      slideObj.addShape('rect', {
        x: band.x, y: band.y, w: band.w, h: band.headerH,
        fill: { color: theme.accentSoft }, line: { color: theme.border, width: 0.75 }
      });
      slideObj.addText(band.title, {
        x: band.x + 0.08, y: band.y + 0.04, w: band.w - 0.16, h: band.headerH - 0.08,
        fontFace: cjk, fontSize: 11, bold: true, color: theme.accent, align: 'center', valign: 'middle', margin: 0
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
    addPptxEdgeLabel(slideObj, theme, { x: edge.labelPos.x, y: edge.labelPos.y, text: edge.label, color });
  }

  // 5. Optional callout
  if (layout.calloutBox) {
    const cb = layout.calloutBox;
    slideObj.addShape(cbBox.shape, {
      x: cb.x, y: cb.y, w: cb.w, h: cb.h, ...cbBox.extra,
      fill: { color: theme.surfaceAlt }, line: { color: theme.border, width: 1 }
    });
    slideObj.addShape('rect', {
      x: cb.x, y: cb.y + 0.08, w: 0.07, h: cb.h - 0.16,
      fill: { color: theme.accent }, line: { type: 'none' }
    });
    slideObj.addText(slide.callout, {
      x: cb.x + 0.22, y: cb.y + 0.08, w: cb.w - 0.36, h: cb.h - 0.16,
      fontFace: cjk, fontSize: 12, color: theme.title, valign: 'middle', margin: 0
    });
  }
}

export function renderFlowchartHtml(slide, deck, topIn, contentHIn, { inToPx, box }) {
  const { theme } = deck;
  const layout = computeFlowchartLayout(slide, topIn, contentHIn);
  const scaleX = 1280 / 13.333;
  const scaleY = 720 / 7.5;
  const parts = [];

  layout.laneBands.forEach((band, idx) => {
    const bg = idx % 2 === 0 ? theme.surface : theme.surfaceAlt;
    parts.push(`<div class="diag-lane" style="left:${inToPx(band.x)}px;top:${inToPx(band.y)}px;width:${inToPx(band.w)}px;height:${inToPx(band.h)}px;background:${hexCss(bg)};">
      <div class="diag-lane-head" style="${layout.direction === 'LR' ? `width:${inToPx(band.headerW)}px;height:100%;` : `width:100%;height:${inToPx(band.headerH)}px;`}">${escapeHtml(band.title)}</div>
    </div>`);
  });

  // Edges SVG behind nodes, edge labels SVG on top
  const defs = [];
  const edgePaths = [];
  const edgeLabels = [];
  layout.routedEdges.forEach((edge, idx) => {
    const color = edgeConditionColor(edge, theme);
    const markerId = `flow-arr-${slide.index}-${idx}`;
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
    const cb = layout.calloutBox;
    parts.push(box('flow-callout', cb.x, cb.y, cb.w, cb.h, 'padding:10px 18px;border-left:5px solid var(--accent);background:var(--surface-alt);display:flex;align-items:center;',
      `<div class="body-sm" style="margin:0;color:var(--title);">${escapeHtml(slide.callout)}</div>`));
  }

  return parts.join('');
}

// =========================================================================
// 3. SEQUENCE DIAGRAM LAYOUT ENGINE
// =========================================================================

export function computeSequenceLayout(slide, topY, contentH) {
  const hasCallout = Boolean(slide.callout);
  const calloutH = hasCallout ? 0.64 : 0;
  const areaX = 0.72;
  const areaW = 11.88;
  const diagramH = contentH - (hasCallout ? calloutH + 0.18 : 0);

  const actorCount = slide.actors.length;
  const actorW = Math.min(2.05, (areaW - 0.25 * (actorCount - 1)) / actorCount);
  const actorH = 0.64;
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
  const msgAreaTop = lifelineTopY + 0.38;
  const msgAreaH = Math.max(0.8, lifelineBottomY - msgAreaTop - 0.16);
  const msgCount = slide.messages.length;
  const msgStepY = msgCount > 1 ? msgAreaH / (msgCount - 1) : 0;

  const messages = slide.messages.map((msg, idx) => {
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
        const labelText = `${idx + 1}. ${msg.label}`;
        const estPillW = Math.min(4.6, Math.max(1.15, visualUnits(labelText) * 0.132 + 0.40));
        const flipLeft = (src.cx + loopW + 0.08 + estPillW > 12.92) && (src.cx - loopW - 0.08 - estPillW >= 0.38);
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
    return { ...msg, number: idx + 1, src, dst, isSelf, y, points, labelPos };
  }).filter((m) => m.src && m.dst);

  return {
    actors,
    lifelineTopY,
    lifelineBottomY,
    messages,
    calloutBox: hasCallout ? { x: areaX, y: topY + diagramH + 0.18, w: areaW, h: calloutH } : null
  };
}

export function renderSequenceToPptx(slideObj, slide, deck, topY, contentH) {
  const { theme } = deck;
  const layout = computeSequenceLayout(slide, topY, contentH);

  // 1. Lifelines first
  for (const actor of layout.actors) {
    addPptxSegment(slideObj, actor.cx, layout.lifelineTopY, actor.cx, layout.lifelineBottomY, {
      color: theme.border, width: 1.2, dashType: 'dash'
    });
  }

  const cjk = fontCjkOf(theme);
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
    const pillX = Math.max(0.38, Math.min(12.95 - pillW, rawPillX));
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
    const cb = layout.calloutBox;
    slideObj.addShape(cbBox.shape, {
      x: cb.x, y: cb.y, w: cb.w, h: cb.h, ...cbBox.extra,
      fill: { color: theme.surfaceAlt }, line: { color: theme.border, width: 1 }
    });
    slideObj.addShape('rect', {
      x: cb.x, y: cb.y + 0.08, w: 0.07, h: cb.h - 0.16,
      fill: { color: theme.accent }, line: { type: 'none' }
    });
    slideObj.addText(slide.callout, {
      x: cb.x + 0.22, y: cb.y + 0.08, w: cb.w - 0.36, h: cb.h - 0.16,
      fontFace: cjk, fontSize: 12, color: theme.title, valign: 'middle', margin: 0
    });
  }
}

export function renderSequenceHtml(slide, deck, topIn, contentHIn, { inToPx, box }) {
  const { theme } = deck;
  const layout = computeSequenceLayout(slide, topIn, contentHIn);
  const scaleX = 1280 / 13.333;
  const scaleY = 720 / 7.5;
  const parts = [];

  const defs = [];
  const lines = [];
  const labels = [];

  for (const actor of layout.actors) {
    lines.push(`<line x1="${(actor.cx * scaleX).toFixed(1)}" y1="${(layout.lifelineTopY * scaleY).toFixed(1)}" x2="${(actor.cx * scaleX).toFixed(1)}" y2="${(layout.lifelineBottomY * scaleY).toFixed(1)}" stroke="${hexCss(theme.border)}" stroke-width="1.8" stroke-dasharray="6 5"/>`);
  }

  const defaultEdgeColor = defaultEdgeColorOf(theme);
  layout.messages.forEach((msg, idx) => {
    const color = msg.tone ? resolveDiagramTone(msg.tone, theme).stroke : (msg.style === 'dashed' ? theme.muted : defaultEdgeColor);
    const markerId = `seq-arr-${slide.index}-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    lines.push(svgPolyline(msg.points, { color, width: 2.2, dashed: msg.style === 'dashed', markerId, bidirectional: Boolean(msg.bidirectional), scaleX, scaleY }));
    const text = `${msg.number}. ${msg.label}`;
    const w = Math.min(440, Math.max(108, Math.round(visualUnits(text) * 12.6 + 34)));
    const rawLeft = msg.labelPos.align === 'left'
      ? msg.labelPos.x * scaleX
      : (msg.labelPos.align === 'right' ? msg.labelPos.x * scaleX - w : msg.labelPos.x * scaleX - w / 2);
    const rectLeft = Math.max(36, Math.min(1244 - w, rawLeft));
    const cx = rectLeft + w / 2;
    const cy = msg.labelPos.y * scaleY;
    labels.push(`<g>
      <rect data-svg-box="seq-msg-${msg.number}" x="${rectLeft.toFixed(1)}" y="${(cy - 12).toFixed(1)}" width="${w}" height="24" rx="12" fill="${hexCss(theme.bg)}" stroke="${hexCss(color)}" stroke-width="1.1"/>
      <text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" fill="${hexCss(theme.title)}" font-size="11.5" font-weight="700">${escapeHtml(text)}</text>
    </g>`);
  });

  parts.push(`<svg class="diag-overlay" viewBox="0 0 1280 720" width="1280" height="720"><defs>${defs.join('')}</defs>${lines.join('')}${labels.join('')}</svg>`);

  for (const actor of layout.actors) {
    const tone = resolveDiagramTone(actor.tone, theme, actor.index);
    parts.push(box(`seq-${actor.id}`, actor.x, actor.y, actor.w, actor.h,
      `padding:6px 10px;background:${hexCss(tone.fill)};border:2px solid ${hexCss(tone.stroke)};display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;`,
      `<div class="diag-node-title">${escapeHtml(actor.label)}</div>${actor.detail ? `<div class="diag-node-detail">${escapeHtml(actor.detail)}</div>` : ''}`));
  }

  if (layout.calloutBox) {
    const cb = layout.calloutBox;
    parts.push(box('seq-callout', cb.x, cb.y, cb.w, cb.h, 'padding:10px 18px;border-left:5px solid var(--accent);background:var(--surface-alt);display:flex;align-items:center;',
      `<div class="body-sm" style="margin:0;color:var(--title);">${escapeHtml(slide.callout)}</div>`));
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
  const svgSlides = slides.filter((s) => s.layout === 'diagram' && s.svg);
  const rendered = new Map();
  if (svgSlides.length === 0 || signal?.aborted) return rendered;

  const ownsBrowser = !browserSession;
  const launched = ownsBrowser
    ? await launchHeadlessBrowser({ timeoutMs: Math.min(8000, timeoutMs), signal })
    : await browserSession.acquire();
  if (!launched?.browser) return rendered;

  const { browser } = launched;
  const perSlideTimeoutMs = Math.max(2000, Math.min(10000, Number(timeoutMs) || 8000));
  const deadlineMs = Date.now() + Math.max(perSlideTimeoutMs, Number(timeoutMs) || 15000) * Math.min(4, Math.max(1, svgSlides.length));
  let context;
  try {
    context = await browser.newContext({
      viewport: { width: 1200, height: 760 },
      deviceScaleFactor: 2
    });
    const page = await context.newPage();
    page.setDefaultTimeout(perSlideTimeoutMs);
    for (const slide of svgSlides) {
      if (signal?.aborted || Date.now() > deadlineMs) break;
      const hasRight = slide.bullets.length > 0 || Boolean(slide.callout);
      const boxW = hasRight ? 740 : 1140;
      const boxH = 490;
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>
        *{box-sizing:border-box;}
        html,body{margin:0;padding:0;background:${hexCss(theme.surface)};width:${boxW}px;height:${boxH}px;overflow:hidden;display:flex;align-items:center;justify-content:center;font-family:"Microsoft YaHei","Segoe UI",sans-serif;}
        svg{max-width:100%;max-height:100%;width:100%;height:100%;display:block;}
      </style></head><body>${slide.svg}</body></html>`;
      try {
        await page.setViewportSize({ width: boxW, height: boxH });
        await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: perSlideTimeoutMs });
        const pngBuffer = await page.screenshot({ type: 'png', animations: 'disabled', timeout: perSlideTimeoutMs });
        rendered.set(slide.index, {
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
  .diag-layer-label { position: absolute; left: 6px; top: 6px; bottom: 6px; border: 1px solid var(--border); border-radius: var(--radius); padding: 8px 10px; display: flex; flex-direction: column; justify-content: center; }
  .diag-layer-title { font-size: 16px; font-weight: 700; color: var(--title); line-height: 1.25; }
  .diag-badge { font-size: 10.5px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; margin-bottom: 3px; }
  .diag-node-title { font-size: 15px; font-weight: 700; color: var(--title); line-height: 1.22; }
  .diag-node-detail { font-size: 12px; color: var(--muted); line-height: 1.3; margin-top: 3px; }
  .diag-sidebar { position: absolute; border-radius: var(--radius); }
  .diag-sidebar-title { padding: 12px 10px 6px; text-align: center; font-size: 15.5px; font-weight: 700; }
  .diag-overlay { position: absolute; left: 0; top: 0; width: 1280px; height: 720px; pointer-events: none; z-index: 4; }
  .diag-overlay.under { z-index: 1; }
  .diag-lane { position: absolute; border: 1px solid var(--border); border-radius: var(--radius); z-index: 0; }
  .diag-lane-head { background: var(--accent-soft); color: var(--accent); font-size: 14px; font-weight: 700; display: flex; align-items: center; justify-content: center; text-align: center; padding: 6px; border-right: 1px solid var(--border); border-bottom: 1px solid var(--border); }
  .flow-diamond-wrap { position: absolute; z-index: 2; display: flex; align-items: center; justify-content: center; text-align: center; padding: 16px 24px; }
  .flow-diamond-text { position: relative; z-index: 2; font-size: 13.5px; font-weight: 700; color: var(--title); line-height: 1.25; }
  .box { z-index: 2; }
  .diagram-svg-frame { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
  .diagram-svg-frame svg { max-width: 100%; max-height: 100%; width: 100%; height: 100%; }
`;
