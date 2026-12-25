// Standalone vector solution-diagram builder (.svg + interactive .html + 2x .png).
// Reuses the exact layout geometry engines from presentation-diagrams.mjs and
// renders 100% pure offline SVG (zero <foreignObject>, zero external assets),
// making every generated diagram directly usable in browsers, chats, docs, and slides.

import {
  DEFAULT_THEME,
  PRESENTATION_THEMES,
  closeHeadlessBrowser,
  launchHeadlessBrowser,
  normalizeDeckSpec,
  resolveTheme
} from './presentation-builder.mjs';
import {
  computeArchitectureLayout,
  computeFlowchartLayout,
  computeSequenceLayout,
  computeTopologyLayout,
  defaultEdgeColorOf,
  describeSlideDiagramGeometry,
  edgeConditionColor,
  escapeHtml,
  flowNodeTone,
  hexCss,
  onColorFor,
  resolveDiagramTone,
  resolveStatusTone,
  svgKindIcon,
  svgMarkerDef,
  svgPolyline,
  topologyBorderSemantic,
  validateOfflineSvg,
  visualUnits
} from './presentation-diagrams.mjs';
import { mixHex } from './presentation-style-extractor.mjs';
import { parseMermaidToDiagramSpec } from './mermaid-compiler.mjs';

export const DIAGRAM_KINDS = Object.freeze([
  'topology',
  'architecture',
  'flowchart',
  'sequence',
  'comparison',
  'mermaid',
  'svg'
]);

const KIND_ALIASES = Object.freeze({
  topo: 'topology',
  'system-topology': 'topology',
  'domain-topology': 'topology',
  'trust-boundary': 'topology',
  dataflow: 'topology',
  'data-flow': 'topology',
  mechanism: 'topology',
  arch: 'architecture',
  layered: 'architecture',
  layers: 'architecture',
  flow: 'flowchart',
  'flow-chart': 'flowchart',
  flow_chart: 'flowchart',
  swimlane: 'flowchart',
  state: 'flowchart',
  seq: 'sequence',
  compare: 'comparison',
  vs: 'comparison',
  versus: 'comparison',
  custom: 'svg',
  diagram: 'svg'
});

const CANVAS_W = 1280;
const CANVAS_H = 760;
const IN_W = 13.333;
const IN_H = 7.5;
const SCALE_X = CANVAS_W / IN_W;
const SCALE_Y = CANVAS_H / IN_H;

const cleanText = (value, max = 200) => String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, '').trim().slice(0, max);

const plainObject = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));

const failSpec = (msg) => {
  const err = new Error(`DIAGRAM_SPEC_INVALID:${msg}`);
  err.code = 'DIAGRAM_SPEC_INVALID';
  throw err;
};

export function inferDiagramKind(rawSpec) {
  if (!plainObject(rawSpec)) return 'topology';
  const explicit = cleanText(rawSpec.kind ?? rawSpec.type ?? rawSpec.layout, 32).toLowerCase();
  if (explicit) {
    const mapped = KIND_ALIASES[explicit] ?? explicit;
    if (DIAGRAM_KINDS.includes(mapped)) return mapped;
  }
  if (typeof rawSpec.mermaid === 'string' && rawSpec.mermaid.trim()) return 'mermaid';
  if (typeof rawSpec.svg === 'string' && rawSpec.svg.trim()) return 'svg';
  if (plainObject(rawSpec.left) && plainObject(rawSpec.right)) return 'comparison';
  if (Array.isArray(rawSpec.stages) && rawSpec.stages.length > 0) return 'topology';
  if (Array.isArray(rawSpec.domains) && rawSpec.domains.length > 0) return 'topology';
  if (Array.isArray(rawSpec.zones) && rawSpec.zones.length > 0) return 'topology';
  if (Array.isArray(rawSpec.layers) && rawSpec.layers.length > 0) return 'architecture';
  if (Array.isArray(rawSpec.actors) && rawSpec.actors.length > 0) return 'sequence';
  if (Array.isArray(rawSpec.nodes) && rawSpec.nodes.length > 0) return 'flowchart';
  return 'topology';
}

const wrapTextLines = (text, maxWidthPx, fontSize = 12, maxLines = 3) => {
  const raw = String(text ?? '').replace(/\s+/gu, ' ').trim();
  if (!raw) return [];
  const lines = [];
  let current = '';
  let currentW = 0;
  for (const ch of raw) {
    const cw = visualUnits(ch) * fontSize;
    if (current && currentW + cw > maxWidthPx) {
      lines.push(current.trim());
      if (lines.length >= maxLines) {
        lines[maxLines - 1] = `${lines[maxLines - 1].slice(0, Math.max(1, lines[maxLines - 1].length - 1))}…`;
        return lines;
      }
      current = ch;
      currentW = cw;
    } else {
      current += ch;
      currentW += cw;
    }
  }
  if (current.trim()) lines.push(current.trim());
  return lines;
};

const svgTspans = (lines, x, firstY, lineHeight) => lines
  .map((line, idx) => `<tspan x="${x.toFixed(1)}" y="${(firstY + idx * lineHeight).toFixed(1)}">${escapeHtml(line)}</tspan>`)
  .join('');

const pxX = (inX, ox = 0, sx = SCALE_X) => ox + inX * sx;
const pxY = (inY, oy = 0, sy = SCALE_Y) => oy + inY * sy;
const pxW = (inW, sx = SCALE_X) => inW * sx;
const pxH = (inH, sy = SCALE_Y) => inH * sy;

const renderHeaderSvg = (spec, theme) => {
  const parts = [];
  const isExec = Boolean(theme.diagramTones);
  const accent = hexCss(theme.accent);
  const titleCol = hexCss(theme.title);
  const mutedCol = hexCss(theme.muted);
  const borderCol = hexCss(theme.border);
  const bgCol = hexCss(theme.bg);

  parts.push(`<rect x="0" y="0" width="${CANVAS_W}" height="${CANVAS_H}" fill="${bgCol}"/>`);
  if (spec.kicker) {
    parts.push(`<rect x="48" y="24" width="6" height="14" rx="1" fill="${accent}"/>`);
    parts.push(`<text x="62" y="36" font-size="12" font-weight="700" fill="${mutedCol}" letter-spacing="0.04em">${escapeHtml(spec.kicker)}</text>`);
  }
  const titleY = spec.kicker ? 68 : 54;
  parts.push(`<text x="48" y="${titleY}" font-size="25" font-weight="700" fill="${titleCol}">${escapeHtml(spec.title)}</text>`);
  let ruleY = spec.kicker ? 86 : 72;
  if (spec.subtitle) {
    parts.push(`<text x="48" y="${titleY + 24}" font-size="13.5" fill="${mutedCol}">${escapeHtml(spec.subtitle)}</text>`);
    ruleY = titleY + 38;
  }
  parts.push(`<rect x="48" y="${ruleY}" width="${CANVAS_W - 96}" height="1.2" fill="${borderCol}"/>`);
  parts.push(`<rect x="48" y="${ruleY - 1}" width="${isExec ? 68 : 96}" height="3" fill="${accent}"/>`);
  return { svg: parts.join(''), contentTopPx: ruleY + 18 };
};

const renderFooterCalloutSvg = (text, theme, yPx, hPx) => {
  if (!text) return '';
  const isExec = Boolean(theme.diagramTones);
  const bgHex = isExec && !theme.isDark ? mixHex('FFFFFF', theme.accent, 0.05) : theme.surfaceAlt;
  const bdHex = isExec && !theme.isDark ? mixHex(theme.border, theme.accent, 0.30) : theme.border;
  const lines = wrapTextLines(text, CANVAS_W - 148, 13.5, 2);
  const textY = lines.length === 1 ? yPx + hPx / 2 + 4.5 : yPx + hPx / 2 - 5;
  return `<g>
    <rect x="48" y="${yPx.toFixed(1)}" width="${CANVAS_W - 96}" height="${hPx.toFixed(1)}" rx="5" fill="${hexCss(bgHex)}" stroke="${hexCss(bdHex)}" stroke-width="1"/>
    <rect x="48" y="${yPx.toFixed(1)}" width="5" height="${hPx.toFixed(1)}" rx="2" fill="${hexCss(theme.accent)}"/>
    <text font-size="13" font-weight="600" fill="${hexCss(theme.title)}">${svgTspans(lines, 68, textY, 18)}</text>
  </g>`;
};

const renderSvgEdgePill = (theme, { x, y, text, color, compact = false, edgeFrom = '', edgeTo = '' }) => {
  if (!text) return '';
  const w = compact
    ? Math.min(220, Math.max(46, Math.round(visualUnits(text) * 10.6 + 22)))
    : Math.min(260, Math.max(54, Math.round(visualUnits(text) * 12.0 + 26)));
  const h = compact ? 19 : 22;
  const left = Math.max(16, Math.min(CANVAS_W - 16 - w, x - w / 2));
  const top = Math.max(16, Math.min(CANVAS_H - 16 - h, y - h / 2));
  const cx = left + w / 2;
  const cy = top + h / 2;
  const edgeAttrs = edgeFrom && edgeTo ? ` data-edge-from="${escapeHtml(edgeFrom)}" data-edge-to="${escapeHtml(edgeTo)}"` : '';
  return `<g class="dg-edge-label"${edgeAttrs}>
    <rect data-svg-box="edge-label" x="${left.toFixed(1)}" y="${top.toFixed(1)}" width="${w}" height="${h}" rx="${(h / 2).toFixed(1)}" fill="${hexCss(theme.bg)}" stroke="${hexCss(color || theme.border)}" stroke-width="1.1"/>
    <text x="${cx.toFixed(1)}" y="${(cy + (compact ? 3.8 : 4.2)).toFixed(1)}" text-anchor="middle" fill="${hexCss(color || theme.title)}" font-size="${compact ? '10.6' : '11.4'}" font-weight="700">${escapeHtml(text)}</text>
  </g>`;
};

const renderTopologyVectorSvg = (slide, theme, region) => {
  const deck = { theme, style: { cornerStyle: 'subtle' } };
  const layout = computeTopologyLayout(slide, region.topIn, region.hIn, { areaX: region.xIn, areaW: region.wIn });
  const sx = region.sx;
  const sy = region.sy;
  const ox = region.ox;
  const oy = region.oy;
  const parts = [];
  const defs = [];
  const edgeLabels = [];
  const defaultEdge = defaultEdgeColorOf(theme);

  // Legend
  if (layout.legendBox && Array.isArray(slide.legend) && slide.legend.length > 0) {
    const lb = layout.legendBox;
    const items = slide.legend.map((entry) => ({
      ...entry,
      w: Math.min(200, Math.max(82, visualUnits(entry.label) * 11 + 36))
    }));
    const gap = 14;
    const totalW = items.reduce((a, b) => a + b.w, 0) + gap * Math.max(0, items.length - 1);
    let lx = pxX(lb.x + lb.w, ox, sx) - totalW;
    const ly = pxY(lb.y + lb.h / 2, oy, sy);
    for (const item of items) {
      const styleKey = String(item.style || '').toLowerCase();
      const tone = resolveDiagramTone(item.tone || (styleKey === 'emphasis' ? 'accent' : (styleKey === 'evolution' ? 'secondary' : 'neutral')), theme, 0);
      if (styleKey === 'dashed') {
        parts.push(`<line x1="${lx.toFixed(1)}" y1="${ly.toFixed(1)}" x2="${(lx + 20).toFixed(1)}" y2="${ly.toFixed(1)}" stroke="${hexCss(tone.stroke)}" stroke-width="2" stroke-dasharray="5 3"/>`);
      } else {
        const sw = styleKey === 'emphasis' ? 2.2 : (styleKey === 'evolution' ? 1.8 : 1);
        parts.push(`<rect x="${lx.toFixed(1)}" y="${(ly - 5.5).toFixed(1)}" width="16" height="11" rx="2" fill="${hexCss(theme.surface)}" stroke="${hexCss(styleKey === 'baseline' ? theme.border : tone.stroke)}" stroke-width="${sw}"/>`);
      }
      parts.push(`<text x="${(lx + 22).toFixed(1)}" y="${(ly + 3.8).toFixed(1)}" font-size="11" font-weight="600" fill="${hexCss(theme.muted)}">${escapeHtml(item.label)}</text>`);
      lx += item.w + gap;
    }
  }

  // Stage containers & inner cards
  for (const stage of layout.stages) {
    const sTone = resolveDiagramTone(stage.tone || 'neutral', theme, stage.stageIndex);
    const stageBg = theme.isDark ? mixHex(theme.surface, sTone.stroke, 0.08) : (stage.tone && stage.tone !== 'neutral' ? mixHex('FFFFFF', sTone.fill, 0.36) : theme.surfaceAlt);
    const stageBorder = stage.tone && stage.tone !== 'neutral' ? mixHex(theme.border, sTone.stroke, 0.45) : theme.border;
    const headFill = theme.isDark ? mixHex(theme.surfaceAlt, sTone.stroke, 0.22) : (stage.tone && stage.tone !== 'neutral' ? sTone.fill : mixHex(theme.surfaceAlt, theme.border, 0.28));
    const headBar = stage.tone && stage.tone !== 'neutral' ? sTone.stroke : theme.accentSecondary;

    const x = pxX(stage.x, ox, sx);
    const y = pxY(stage.y, oy, sy);
    const w = pxW(stage.w, sx);
    const h = pxH(stage.h, sy);
    const hh = pxH(stage.headerH, sy);
    const dash = stage.borderStyle === 'solid' ? '' : ' stroke-dasharray="6 4"';

    parts.push(`<g class="dg-stage" data-stage-id="${escapeHtml(stage.id)}">
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="6" fill="${hexCss(stageBg)}" stroke="${hexCss(stageBorder)}" stroke-width="1.3"${dash}/>
      <rect x="${(x + 0.7).toFixed(1)}" y="${(y + 0.7).toFixed(1)}" width="${(w - 1.4).toFixed(1)}" height="${hh.toFixed(1)}" rx="5" fill="${hexCss(headFill)}"/>
      <rect x="${(x + 0.7).toFixed(1)}" y="${(y + 0.7).toFixed(1)}" width="${(w - 1.4).toFixed(1)}" height="3.2" fill="${hexCss(headBar)}"/>
      <line x1="${x.toFixed(1)}" y1="${(y + hh).toFixed(1)}" x2="${(x + w).toFixed(1)}" y2="${(y + hh).toFixed(1)}" stroke="${hexCss(stageBorder)}" stroke-width="0.9"/>
    </g>`);

    let tx = x + 11;
    if (stage.badge) {
      const bw = Math.min(72, Math.max(30, visualUnits(stage.badge) * 9.5 + 14));
      const by = y + (stage.subtitle ? 8 : (hh - 18) / 2);
      parts.push(`<rect x="${(x + 9).toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="18" rx="4" fill="${hexCss(headBar)}"/>`);
      parts.push(`<text x="${(x + 9 + bw / 2).toFixed(1)}" y="${(by + 12.6).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" fill="${hexCss(onColorFor(headBar))}">${escapeHtml(stage.badge)}</text>`);
      tx = x + 9 + bw + 7;
    }
    const stageTitleY = stage.subtitle ? y + 21 : y + hh / 2 + 4.5;
    parts.push(`<text x="${tx.toFixed(1)}" y="${stageTitleY.toFixed(1)}" font-size="${w < 250 ? 12.4 : 13.4}" font-weight="700" fill="${hexCss(theme.title)}">${escapeHtml(stage.title)}</text>`);
    if (stage.subtitle) {
      parts.push(`<text x="${(x + 11).toFixed(1)}" y="${(y + 38).toFixed(1)}" font-size="10.4" fill="${hexCss(theme.muted)}">${escapeHtml(stage.subtitle)}</text>`);
    }

    for (const node of stage.nodes) {
      const sem = topologyBorderSemantic(node, theme);
      const statusStr = node.status || node.badge || '';
      const pillFill = statusStr ? (resolveStatusTone(statusStr, theme)?.stroke || sem.pillColor) : '';
      const cardBg = node.emphasis && !theme.isDark ? mixHex('FFFFFF', theme.accent, 0.03) : theme.surface;
      const nx = pxX(node.x, ox, sx);
      const ny = pxY(node.y, oy, sy);
      const nw = pxW(node.w, sx);
      const nh = pxH(node.h, sy);
      const statusW = statusStr ? Math.min(68, Math.max(32, visualUnits(statusStr) * 9.5 + 14)) : 0;
      const titleFont = nw < 175 ? 11.8 : 12.8;
      const hasBody = Boolean(node.detail) || (Array.isArray(node.bullets) && node.bullets.length > 0);
      const iconReserve = node.kind && node.kind !== 'service' && nw >= 145 ? 18 : 0;
      const titleMaxW = Math.max(40, nw - 18 - statusW - (statusW ? 6 : 0) - iconReserve);
      const titleLines = wrapTextLines(node.label, titleMaxW, titleFont, hasBody ? 1 : 2);
      const detailText = [node.detail || '', ...(Array.isArray(node.bullets) ? node.bullets.map((b) => `• ${b}`) : [])].filter(Boolean).join('\n');

      const nodeParts = [
        `<rect x="${nx.toFixed(1)}" y="${ny.toFixed(1)}" width="${nw.toFixed(1)}" height="${nh.toFixed(1)}" rx="5" fill="${hexCss(cardBg)}" stroke="${hexCss(sem.color)}" stroke-width="${sem.widthPx}"/>`
      ];
      if (iconReserve) {
        nodeParts.push(svgKindIcon(node.kind, sem.color, { x: nx + 9, y: ny + (hasBody ? 9 : nh / 2 - 7), size: 13 }));
      }
      const titleX = nx + 9 + iconReserve;
      const titleY = hasBody ? ny + 21 : (ny + nh / 2 + (titleLines.length > 1 ? -3 : 4));
      nodeParts.push(`<text font-size="${titleFont}" font-weight="700" fill="${hexCss(theme.title)}">${svgTspans(titleLines, titleX, titleY, 15)}</text>`);
      if (statusStr) {
        nodeParts.push(`<rect x="${(nx + nw - statusW - 7).toFixed(1)}" y="${(ny + 7).toFixed(1)}" width="${statusW.toFixed(1)}" height="16" rx="8" fill="${hexCss(pillFill)}"/>`);
        nodeParts.push(`<text x="${(nx + nw - statusW / 2 - 7).toFixed(1)}" y="${(ny + 18.2).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="${hexCss(onColorFor(pillFill))}">${escapeHtml(statusStr)}</text>`);
      }
      let curY = titleY + (titleLines.length - 1) * 15 + 14;
      if (node.detail && curY <= ny + nh - 8) {
        const dLines = wrapTextLines(node.detail, nw - 18, 10.6, nh < 72 ? 1 : 2);
        nodeParts.push(`<text font-size="10.6" fill="${hexCss(theme.muted)}">${svgTspans(dLines, nx + 9, curY, 13.5)}</text>`);
        curY += dLines.length * 13.5 + 2;
      }
      if (Array.isArray(node.bullets) && node.bullets.length) {
        for (const bullet of node.bullets.slice(0, 4)) {
          if (curY > ny + nh - 8) break;
          const bLines = wrapTextLines(`• ${bullet}`, nw - 18, 10.4, 2);
          nodeParts.push(`<text font-size="10.4" fill="${hexCss(theme.body)}">${svgTspans(bLines, nx + 9, curY, 13)}</text>`);
          curY += bLines.length * 13 + 2;
        }
      }
      parts.push(`<g class="dg-node" data-node-id="${escapeHtml(node.id || node.label)}" data-node-label="${escapeHtml(node.label)}" data-node-detail="${escapeHtml(detailText)}" data-node-status="${escapeHtml(statusStr)}">${nodeParts.join('')}</g>`);
    }
  }

  // Bottom bar
  if (layout.bottomBarBox) {
    const bb = layout.bottomBarBox;
    const bbTone = resolveDiagramTone(bb.tone || 'secondary', theme, 1);
    const bbBg = theme.isDark ? mixHex(theme.surface, bbTone.stroke, 0.14) : bbTone.fill;
    const bx = pxX(bb.x, ox, sx);
    const by = pxY(bb.y, oy, sy);
    const bw = pxW(bb.w, sx);
    const bh = pxH(bb.h, sy);
    parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="6" fill="${hexCss(bbBg)}" stroke="${hexCss(bbTone.stroke)}" stroke-width="1.3"${bb.borderStyle === 'dashed' ? ' stroke-dasharray="6 4"' : ''}/>`);
    if (bb.nodes.length > 0) {
      parts.push(`<text x="${(bx + 14).toFixed(1)}" y="${(by + 19).toFixed(1)}" font-size="12" font-weight="700" fill="${hexCss(bbTone.badge)}">${escapeHtml(`${bb.badge ? `${bb.badge}  ` : ''}${bb.title}${bb.detail ? ` — ${bb.detail}` : ''}`)}</text>`);
      for (const n of bb.nodes) {
        const sem = topologyBorderSemantic(n, theme);
        const nx = pxX(n.x, ox, sx);
        const ny = pxY(n.y, oy, sy);
        const nw = pxW(n.w, sx);
        const nh = pxH(n.h, sy);
        parts.push(`<g class="dg-node" data-node-id="${escapeHtml(n.id || n.label)}" data-node-label="${escapeHtml(n.label)}" data-node-detail="${escapeHtml(n.detail || '')}">
          <rect x="${nx.toFixed(1)}" y="${ny.toFixed(1)}" width="${nw.toFixed(1)}" height="${nh.toFixed(1)}" rx="4" fill="${hexCss(theme.surface)}" stroke="${hexCss(sem.color)}" stroke-width="${sem.widthPx}"/>
          <text x="${(nx + nw / 2).toFixed(1)}" y="${(ny + nh / 2 + (n.detail ? -2 : 4)).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="700" fill="${hexCss(theme.title)}">${escapeHtml(n.label)}</text>
          ${n.detail ? `<text x="${(nx + nw / 2).toFixed(1)}" y="${(ny + nh / 2 + 12).toFixed(1)}" text-anchor="middle" font-size="9.8" fill="${hexCss(theme.muted)}">${escapeHtml(wrapTextLines(n.detail, nw - 12, 9.8, 1)[0] || '')}</text>` : ''}
        </g>`);
      }
    } else {
      parts.push(`<text x="${(bx + bw / 2).toFixed(1)}" y="${(by + bh / 2 + (bb.detail ? -4 : 4)).toFixed(1)}" text-anchor="middle" font-size="13" font-weight="700" fill="${hexCss(bbTone.badge)}">${escapeHtml(`${bb.badge ? `${bb.badge}  ` : ''}${bb.title}`)}</text>`);
      if (bb.detail) {
        parts.push(`<text x="${(bx + bw / 2).toFixed(1)}" y="${(by + bh / 2 + 14).toFixed(1)}" text-anchor="middle" font-size="11" fill="${hexCss(theme.body)}">${escapeHtml(bb.detail)}</text>`);
      }
    }
  }

  // Edges & labels
  const edgePaths = [];
  layout.edges.forEach((edge, idx) => {
    const color = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdge;
    const markerId = `${region.idPrefix}-topo-arr-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    const shiftedPts = edge.points.map((pt) => ({ x: ox + pt.x * sx, y: oy + pt.y * sy }));
    const pathEl = svgPolyline(shiftedPts, {
      color, width: edge.internal ? 1.5 : 2.1, dashed: edge.style === 'dashed',
      markerId, bidirectional: Boolean(edge.bidirectional), scaleX: 1, scaleY: 1, edgeIndex: idx
    });
    edgePaths.push(`<g class="dg-edge" data-edge-from="${escapeHtml(edge.from)}" data-edge-to="${escapeHtml(edge.to)}" data-edge-label="${escapeHtml(edge.label || '')}">${pathEl}</g>`);
    if (edge.label && edge.labelPos) {
      edgeLabels.push(renderSvgEdgePill(theme, {
        x: pxX(edge.labelPos.x, ox, sx),
        y: pxY(edge.labelPos.y, oy, sy),
        text: edge.label,
        color,
        compact: true,
        edgeFrom: edge.from,
        edgeTo: edge.to
      }));
    }
  });

  return { defs: defs.join(''), svg: `${parts.join('')}${edgePaths.join('')}${edgeLabels.join('')}`, deck };
};

const renderArchitectureVectorSvg = (slide, theme, region) => {
  const layout = computeArchitectureLayout(slide, region.topIn, region.hIn, { areaX: region.xIn, areaW: region.wIn });
  const sx = region.sx;
  const sy = region.sy;
  const ox = region.ox;
  const oy = region.oy;
  const parts = [];
  const defs = [];
  const edgePaths = [];
  const edgeLabels = [];
  const defaultEdge = defaultEdgeColorOf(theme);

  if (layout.legendBox && Array.isArray(slide.legend) && slide.legend.length > 0) {
    const lb = layout.legendBox;
    const items = slide.legend.map((entry) => ({
      ...entry,
      w: Math.min(180, Math.max(72, visualUnits(entry.label) * 10.5 + 32))
    }));
    const gap = 14;
    let lx = pxX(lb.x + lb.w, ox, sx) - (items.reduce((a, b) => a + b.w, 0) + gap * Math.max(0, items.length - 1));
    const ly = pxY(lb.y + lb.h / 2, oy, sy);
    for (const item of items) {
      const tone = resolveDiagramTone(item.tone || 'accent', theme, 0);
      parts.push(item.style === 'dashed'
        ? `<line x1="${lx.toFixed(1)}" y1="${ly.toFixed(1)}" x2="${(lx + 18).toFixed(1)}" y2="${ly.toFixed(1)}" stroke="${hexCss(tone.stroke)}" stroke-width="2" stroke-dasharray="5 3"/>`
        : `<rect x="${lx.toFixed(1)}" y="${(ly - 5).toFixed(1)}" width="13" height="10" rx="2" fill="${hexCss(tone.stroke)}"/>`);
      parts.push(`<text x="${(lx + 20).toFixed(1)}" y="${(ly + 3.5).toFixed(1)}" font-size="10.8" font-weight="600" fill="${hexCss(theme.muted)}">${escapeHtml(item.label)}</text>`);
      lx += item.w + gap;
    }
  }

  const drawArchNode = (node, layerIdx) => {
    const nodeTone = resolveDiagramTone(node.tone, theme, layerIdx);
    const nx = pxX(node.x, ox, sx);
    const ny = pxY(node.y, oy, sy);
    const nw = pxW(node.w, sx);
    const nh = pxH(node.h, sy);
    const cardFill = node.emphasis ? nodeTone.fill : theme.surface;
    const strokeCol = node.emphasis ? nodeTone.stroke : mixHex(theme.border, nodeTone.stroke, 0.45);
    const statusTone = node.status ? resolveStatusTone(node.status, theme) : null;
    const tFont = nh < 46 ? 10.8 : (nw < 135 ? 11.4 : 12.6);
    const hasIcon = nw >= 115 && nh >= 38;
    const labelX = node.inGroup ? nx + 10 + (hasIcon ? 16 : 0) : nx + nw / 2;
    const anchor = node.inGroup ? 'start' : 'middle';
    const dLines = node.detail && nh >= 40 ? wrapTextLines(node.detail, nw - 16, 10.0, 2) : [];
    const tY = dLines.length ? ny + Math.max(16, nh * 0.40) : ny + nh / 2 + 4;

    const gParts = [
      `<rect x="${nx.toFixed(1)}" y="${ny.toFixed(1)}" width="${nw.toFixed(1)}" height="${nh.toFixed(1)}" rx="5" fill="${hexCss(cardFill)}" stroke="${hexCss(strokeCol)}" stroke-width="${node.emphasis ? 1.8 : 1.0}"${node.kind === 'external' ? ' stroke-dasharray="5 3"' : ''}/>`,
      node.inGroup
        ? `<rect x="${nx.toFixed(1)}" y="${(ny + 3).toFixed(1)}" width="3.5" height="${Math.max(8, nh - 6).toFixed(1)}" rx="1.5" fill="${hexCss(nodeTone.stroke)}"/>`
        : `<rect x="${(nx + 1).toFixed(1)}" y="${ny.toFixed(1)}" width="${Math.max(8, nw - 2).toFixed(1)}" height="3" rx="1.5" fill="${hexCss(nodeTone.stroke)}"/>`
    ];
    if (hasIcon) {
      gParts.push(svgKindIcon(node.kind, nodeTone.stroke, { x: nx + (node.inGroup ? 9 : 7), y: ny + (dLines.length ? 8 : nh / 2 - 6), size: 12 }));
    }
    gParts.push(`<text x="${labelX.toFixed(1)}" y="${tY.toFixed(1)}" text-anchor="${anchor}" font-size="${tFont}" font-weight="700" fill="${hexCss(theme.title)}">${escapeHtml(wrapTextLines(node.label, nw - (hasIcon ? 30 : 14), tFont, 1)[0] || node.label)}</text>`);
    if (node.status && statusTone && nw >= 90 && nh >= 42) {
      const stW = Math.min(52, Math.max(26, visualUnits(node.status) * 8.5 + 10));
      gParts.push(`<rect x="${(nx + nw - stW - 5).toFixed(1)}" y="${(ny + 6).toFixed(1)}" width="${stW.toFixed(1)}" height="14" rx="7" fill="${hexCss(statusTone.stroke)}"/>`);
      gParts.push(`<text x="${(nx + nw - stW / 2 - 5).toFixed(1)}" y="${(ny + 16).toFixed(1)}" text-anchor="middle" font-size="8.6" font-weight="700" fill="${hexCss(onColorFor(statusTone.stroke))}">${escapeHtml(node.status)}</text>`);
    }
    if (dLines.length) {
      gParts.push(`<text text-anchor="${anchor}" font-size="10" fill="${hexCss(theme.muted)}">${svgTspans(dLines, labelX, tY + 14, 12.2)}</text>`);
    }
    parts.push(`<g class="dg-node" data-node-id="${escapeHtml(node.id || node.label)}" data-node-label="${escapeHtml(node.label)}" data-node-detail="${escapeHtml(node.detail || '')}" data-node-status="${escapeHtml(node.status || '')}">${gParts.join('')}</g>`);
  };

  for (const layer of layout.layerBoxes) {
    const tone = resolveDiagramTone(layer.tone, theme, layer.layerIndex);
    const layerBg = theme.isDark ? mixHex(theme.surface, tone.stroke, 0.08) : mixHex('FFFFFF', tone.fill, 0.42);
    const headerBg = theme.isDark ? mixHex(theme.surfaceAlt, tone.stroke, 0.24) : tone.fill;
    const x = pxX(layer.x, ox, sx);
    const y = pxY(layer.y, oy, sy);
    const w = pxW(layer.w, sx);
    const h = pxH(layer.h, sy);
    const lw = pxW(layer.labelW, sx);
    parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="5" fill="${hexCss(layerBg)}" stroke="${hexCss(mixHex(theme.border, tone.stroke, 0.24))}" stroke-width="1"/>`);
    parts.push(`<rect x="${(x + 0.7).toFixed(1)}" y="${(y + 0.7).toFixed(1)}" width="${(lw - 0.7).toFixed(1)}" height="${Math.max(12, h - 1.4).toFixed(1)}" rx="4" fill="${hexCss(headerBg)}"/>`);
    parts.push(`<rect x="${x.toFixed(1)}" y="${(y + 0.7).toFixed(1)}" width="5.5" height="${Math.max(12, h - 1.4).toFixed(1)}" rx="2" fill="${hexCss(tone.stroke)}"/>`);
    const lLines = wrapTextLines(layer.title, lw - 24, h < 54 ? 11.5 : 13.5, 2);
    parts.push(`<text font-size="${h < 54 ? 11.5 : 13.5}" font-weight="700" fill="${hexCss(theme.title)}">${svgTspans(lLines, x + 13, y + h / 2 - ((lLines.length - 1) * 8) + 4, 16)}</text>`);
    if (layer.groups.length > 0) {
      for (const grp of layer.groups) {
        const gTone = resolveDiagramTone(grp.tone, theme, layer.layerIndex);
        const gx = pxX(grp.x, ox, sx);
        const gy = pxY(grp.y, oy, sy);
        const gw = pxW(grp.w, sx);
        const gh = pxH(grp.h, sy);
        const ghh = pxH(grp.headerH || 0.26, sy);
        parts.push(`<rect x="${gx.toFixed(1)}" y="${gy.toFixed(1)}" width="${gw.toFixed(1)}" height="${gh.toFixed(1)}" rx="4" fill="${hexCss(theme.isDark ? theme.surface : 'FFFFFF')}" stroke="${hexCss(grp.emphasis ? gTone.stroke : mixHex(theme.border, gTone.stroke, 0.35))}" stroke-width="${grp.emphasis ? 1.5 : 1}"/>`);
        parts.push(`<rect x="${(gx + 0.6).toFixed(1)}" y="${(gy + 0.6).toFixed(1)}" width="${(gw - 1.2).toFixed(1)}" height="${ghh.toFixed(1)}" rx="3" fill="${hexCss(theme.isDark ? mixHex(theme.surfaceAlt, gTone.stroke, 0.24) : gTone.fill)}"/>`);
        parts.push(`<rect x="${(gx + 0.6).toFixed(1)}" y="${(gy + 0.6).toFixed(1)}" width="3.5" height="${ghh.toFixed(1)}" fill="${hexCss(gTone.stroke)}"/>`);
        parts.push(`<text x="${(gx + 10).toFixed(1)}" y="${(gy + ghh / 2 + 4).toFixed(1)}" font-size="${gw < 190 ? 10.6 : 11.6}" font-weight="700" fill="${hexCss(gTone.badge)}">${escapeHtml(grp.title)}</text>`);
        for (const n of grp.nodes) drawArchNode(n, layer.layerIndex);
      }
    } else {
      for (const n of layer.nodes) drawArchNode(n, layer.layerIndex);
    }
  }

  const drawSidebar = (sb) => {
    if (!sb) return;
    const sbTone = resolveDiagramTone(sb.tone || 'secondary', theme, 3);
    const x = pxX(sb.x, ox, sx);
    const y = pxY(sb.y, oy, sy);
    const w = pxW(sb.w, sx);
    const h = pxH(sb.h, sy);
    const hh = pxH(sb.headerH || 0.42, sy);
    parts.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="5" fill="${hexCss(theme.isDark ? mixHex(theme.surface, sbTone.stroke, 0.10) : mixHex('FFFFFF', sbTone.fill, 0.55))}" stroke="${hexCss(mixHex(theme.border, sbTone.stroke, 0.45))}" stroke-width="1" stroke-dasharray="5 3"/>`);
    parts.push(`<rect x="${(x + 0.6).toFixed(1)}" y="${(y + 0.6).toFixed(1)}" width="${(w - 1.2).toFixed(1)}" height="${hh.toFixed(1)}" rx="4" fill="${hexCss(theme.isDark ? mixHex(theme.surfaceAlt, sbTone.stroke, 0.28) : sbTone.fill)}"/>`);
    parts.push(`<text x="${(x + w / 2).toFixed(1)}" y="${(y + hh / 2 + 4.5).toFixed(1)}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${hexCss(sbTone.badge)}">${escapeHtml(sb.title)}</text>`);
    for (const item of sb.items) {
      const iTone = item.tone ? resolveDiagramTone(item.tone, theme, 3) : sbTone;
      const ix = pxX(item.x, ox, sx);
      const iy = pxY(item.y, oy, sy);
      const iw = pxW(item.w, sx);
      const ih = pxH(item.h, sy);
      parts.push(`<g class="dg-node" data-node-id="${escapeHtml(item.id || item.label)}" data-node-label="${escapeHtml(item.label)}" data-node-detail="${escapeHtml(item.detail || '')}">
        <rect x="${ix.toFixed(1)}" y="${iy.toFixed(1)}" width="${iw.toFixed(1)}" height="${ih.toFixed(1)}" rx="4" fill="${hexCss(item.emphasis ? iTone.fill : theme.surface)}" stroke="${hexCss(item.emphasis ? iTone.stroke : theme.border)}" stroke-width="1"/>
        <rect x="${ix.toFixed(1)}" y="${(iy + 3).toFixed(1)}" width="3.5" height="${Math.max(8, ih - 6).toFixed(1)}" fill="${hexCss(iTone.stroke)}"/>
        <text x="${(ix + 10).toFixed(1)}" y="${(iy + ih / 2 + (item.detail ? -2 : 4)).toFixed(1)}" font-size="11.5" font-weight="700" fill="${hexCss(theme.title)}">${escapeHtml(wrapTextLines(item.label, iw - 18, 11.5, 1)[0] || item.label)}</text>
        ${item.detail ? `<text x="${(ix + 10).toFixed(1)}" y="${(iy + ih / 2 + 12).toFixed(1)}" font-size="9.6" fill="${hexCss(theme.muted)}">${escapeHtml(wrapTextLines(item.detail, iw - 18, 9.6, 1)[0] || '')}</text>` : ''}
      </g>`);
    }
  };
  drawSidebar(layout.leftSidebarBox);
  drawSidebar(layout.sidebarBox);

  layout.edges.forEach((edge, idx) => {
    const color = edge.tone ? resolveDiagramTone(edge.tone, theme).stroke : defaultEdge;
    const markerId = `${region.idPrefix}-arch-arr-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    const shifted = edge.points.map((pt) => ({ x: ox + pt.x * sx, y: oy + pt.y * sy }));
    edgePaths.push(`<g class="dg-edge" data-edge-from="${escapeHtml(edge.from)}" data-edge-to="${escapeHtml(edge.to)}" data-edge-label="${escapeHtml(edge.label || '')}">${svgPolyline(shifted, { color, width: 2.0, dashed: edge.style === 'dashed', markerId, bidirectional: Boolean(edge.bidirectional), scaleX: 1, scaleY: 1, edgeIndex: idx })}</g>`);
    if (edge.label && edge.labelPos) {
      edgeLabels.push(renderSvgEdgePill(theme, { x: pxX(edge.labelPos.x, ox, sx), y: pxY(edge.labelPos.y, oy, sy), text: edge.label, color, compact: true, edgeFrom: edge.from, edgeTo: edge.to }));
    }
  });
  const autoCol = mixHex(defaultEdge, theme.bg, theme.isDark ? 0.2 : 0.28);
  layout.autoTierArrows.forEach((arr, idx) => {
    const markerId = `${region.idPrefix}-arch-auto-${idx}`;
    defs.push(svgMarkerDef(markerId, autoCol));
    const shifted = arr.points.map((pt) => ({ x: ox + pt.x * sx, y: oy + pt.y * sy }));
    edgePaths.push(svgPolyline(shifted, { color: autoCol, width: 1.8, markerId, bidirectional: Boolean(arr.bidirectional), scaleX: 1, scaleY: 1 }));
  });

  return { defs: defs.join(''), svg: `${parts.join('')}${edgePaths.join('')}${edgeLabels.join('')}` };
};

const renderFlowchartVectorSvg = (slide, theme, region) => {
  const layout = computeFlowchartLayout(slide, region.topIn, region.hIn, { areaX: region.xIn, areaW: region.wIn });
  const sx = region.sx;
  const sy = region.sy;
  const ox = region.ox;
  const oy = region.oy;
  const parts = [];
  const defs = [];
  const edgePaths = [];
  const edgeLabels = [];

  const laneTone = resolveDiagramTone('accent', theme, 0);
  layout.laneBands.forEach((band, idx) => {
    const bx = pxX(band.x, ox, sx);
    const by = pxY(band.y, oy, sy);
    const bw = pxW(band.w, sx);
    const bh = pxH(band.h, sy);
    parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="5" fill="${hexCss(idx % 2 === 0 ? theme.surface : theme.surfaceAlt)}" stroke="${hexCss(theme.border)}" stroke-width="1"/>`);
    if (layout.direction === 'LR') {
      const hw = pxW(band.headerW, sx);
      parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${hw.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="${hexCss(laneTone.fill)}" stroke="${hexCss(theme.border)}" stroke-width="0.9"/>`);
      parts.push(`<text x="${(bx + hw / 2).toFixed(1)}" y="${(by + bh / 2 + 4.5).toFixed(1)}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${hexCss(laneTone.badge)}">${escapeHtml(band.title)}</text>`);
    } else {
      const hh = pxH(band.headerH, sy);
      parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${hh.toFixed(1)}" rx="4" fill="${hexCss(laneTone.fill)}" stroke="${hexCss(theme.border)}" stroke-width="0.9"/>`);
      parts.push(`<text x="${(bx + bw / 2).toFixed(1)}" y="${(by + hh / 2 + 4.5).toFixed(1)}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${hexCss(laneTone.badge)}">${escapeHtml(band.title)}</text>`);
    }
  });

  layout.routedEdges.forEach((edge, idx) => {
    const color = edgeConditionColor(edge, theme);
    const markerId = `${region.idPrefix}-flow-arr-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    const shifted = edge.points.map((pt) => ({ x: ox + pt.x * sx, y: oy + pt.y * sy }));
    edgePaths.push(`<g class="dg-edge" data-edge-from="${escapeHtml(edge.from)}" data-edge-to="${escapeHtml(edge.to)}" data-edge-label="${escapeHtml(edge.label || '')}">${svgPolyline(shifted, { color, width: 2.2, dashed: edge.style === 'dashed' || edge.isBack, markerId, bidirectional: Boolean(edge.bidirectional), scaleX: 1, scaleY: 1, edgeIndex: idx })}</g>`);
    if (edge.label && edge.labelPos) {
      edgeLabels.push(renderSvgEdgePill(theme, { x: pxX(edge.labelPos.x, ox, sx), y: pxY(edge.labelPos.y, oy, sy), text: edge.label, color, edgeFrom: edge.from, edgeTo: edge.to }));
    }
  });

  const nodesSvg = [];
  for (const node of layout.placedNodes) {
    const tone = flowNodeTone(node, theme);
    const nx = pxX(node.x, ox, sx);
    const ny = pxY(node.y, oy, sy);
    const nw = pxW(node.w, sx);
    const nh = pxH(node.h, sy);
    const cx = nx + nw / 2;
    const cy = ny + nh / 2;
    if (node.kind === 'decision') {
      const lines = wrapTextLines(node.label, nw * 0.60, 12.2, 2);
      nodesSvg.push(`<g class="dg-node" data-node-id="${escapeHtml(node.id)}" data-node-label="${escapeHtml(node.label)}" data-node-detail="${escapeHtml(node.detail || '')}">
        <polygon points="${cx.toFixed(1)},${(ny + 2).toFixed(1)} ${(nx + nw - 2).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(ny + nh - 2).toFixed(1)} ${(nx + 2).toFixed(1)},${cy.toFixed(1)}" fill="${hexCss(tone.fill)}" stroke="${hexCss(tone.stroke)}" stroke-width="2.1"/>
        <text text-anchor="middle" font-size="12.2" font-weight="700" fill="${hexCss(theme.title)}">${svgTspans(lines, cx, cy - ((lines.length - 1) * 7.5) + 4, 15)}</text>
      </g>`);
    } else if (node.kind === 'io' || node.kind === 'data') {
      const sk = Math.min(18, nw * 0.14);
      const tLines = wrapTextLines(node.label, nw - sk * 2 - 12, 12.4, 2);
      nodesSvg.push(`<g class="dg-node" data-node-id="${escapeHtml(node.id)}" data-node-label="${escapeHtml(node.label)}" data-node-detail="${escapeHtml(node.detail || '')}">
        <polygon points="${(nx + sk).toFixed(1)},${ny.toFixed(1)} ${(nx + nw).toFixed(1)},${ny.toFixed(1)} ${(nx + nw - sk).toFixed(1)},${(ny + nh).toFixed(1)} ${nx.toFixed(1)},${(ny + nh).toFixed(1)}" fill="${hexCss(tone.fill)}" stroke="${hexCss(tone.stroke)}" stroke-width="1.8"/>
        <text text-anchor="middle" font-size="12.4" font-weight="700" fill="${hexCss(theme.title)}">${svgTspans(tLines, cx, cy - ((tLines.length - 1) * 7.5) + 4, 15)}</text>
      </g>`);
    } else {
      const rx = (node.kind === 'start' || node.kind === 'end') ? Math.min(nh / 2, 26) : 8;
      const tLines = wrapTextLines(node.label, nw - 18, 12.8, 2);
      const dLines = node.detail ? wrapTextLines(node.detail, nw - 16, 10.6, 2) : [];
      const tStart = cy - ((tLines.length + dLines.length - 1) * 7.2) + 4;
      nodesSvg.push(`<g class="dg-node" data-node-id="${escapeHtml(node.id)}" data-node-label="${escapeHtml(node.label)}" data-node-detail="${escapeHtml(node.detail || '')}">
        <rect x="${nx.toFixed(1)}" y="${ny.toFixed(1)}" width="${nw.toFixed(1)}" height="${nh.toFixed(1)}" rx="${rx.toFixed(1)}" fill="${hexCss(tone.fill)}" stroke="${hexCss(tone.stroke)}" stroke-width="1.9"/>
        <text text-anchor="middle" font-size="12.8" font-weight="700" fill="${hexCss(theme.title)}">${svgTspans(tLines, cx, tStart, 15.5)}</text>
        ${dLines.length ? `<text text-anchor="middle" font-size="10.6" fill="${hexCss(theme.muted)}">${svgTspans(dLines, cx, tStart + tLines.length * 15.5 + 1, 13)}</text>` : ''}
      </g>`);
    }
  }

  return { defs: defs.join(''), svg: `${parts.join('')}${edgePaths.join('')}${nodesSvg.join('')}${edgeLabels.join('')}` };
};

const renderSequenceVectorSvg = (slide, theme, region) => {
  const layout = computeSequenceLayout(slide, region.topIn, region.hIn, { areaX: region.xIn, areaW: region.wIn });
  const sx = region.sx;
  const sy = region.sy;
  const ox = region.ox;
  const oy = region.oy;
  const parts = [];
  const defs = [];
  const defaultEdge = defaultEdgeColorOf(theme);

  for (const band of layout.phaseBands || []) {
    const bTone = resolveDiagramTone(band.tone || 'neutral', theme, band.index);
    const fillHex = theme.isDark ? mixHex(theme.surface, bTone.stroke, 0.10) : mixHex(theme.bg, bTone.fill, 0.55);
    const bx = pxX(band.x, ox, sx);
    const by = pxY(band.y, oy, sy);
    const bw = pxW(band.w, sx);
    const bh = pxH(band.h, sy);
    const badgeW = Math.min(200, Math.max(64, Math.round(visualUnits(band.title) * 10.6 + 20)));
    parts.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="6" fill="${hexCss(fillHex)}" stroke="${hexCss(mixHex(theme.border, bTone.stroke, 0.45))}" stroke-width="1" stroke-dasharray="5 4"/>`);
    parts.push(`<rect x="${(bx + 6).toFixed(1)}" y="${(by + 4).toFixed(1)}" width="${badgeW}" height="18" rx="4" fill="${hexCss(bTone.stroke)}"/>`);
    parts.push(`<text x="${(bx + 6 + badgeW / 2).toFixed(1)}" y="${(by + 16.5).toFixed(1)}" text-anchor="middle" fill="${hexCss(onColorFor(bTone.stroke))}" font-size="10.2" font-weight="700">${escapeHtml(band.title)}</text>`);
  }

  for (const actor of layout.actors) {
    parts.push(`<line x1="${pxX(actor.cx, ox, sx).toFixed(1)}" y1="${pxY(layout.lifelineTopY, oy, sy).toFixed(1)}" x2="${pxX(actor.cx, ox, sx).toFixed(1)}" y2="${pxY(layout.lifelineBottomY, oy, sy).toFixed(1)}" stroke="${hexCss(theme.border)}" stroke-width="1.6" stroke-dasharray="6 5"/>`);
  }
  for (const act of layout.activations || []) {
    const aTone = resolveDiagramTone(act.tone || 'secondary', theme, 0);
    parts.push(`<rect x="${pxX(act.x, ox, sx).toFixed(1)}" y="${pxY(act.y, oy, sy).toFixed(1)}" width="${pxW(act.w, sx).toFixed(1)}" height="${pxH(act.h, sy).toFixed(1)}" rx="2" fill="${hexCss(theme.isDark ? mixHex(theme.surfaceAlt, aTone.stroke, 0.35) : aTone.fill)}" stroke="${hexCss(aTone.stroke)}" stroke-width="1"/>`);
  }

  for (const actor of layout.actors) {
    const tone = resolveDiagramTone(actor.tone, theme, actor.index);
    const ax = pxX(actor.x, ox, sx);
    const ay = pxY(actor.y, oy, sy);
    const aw = pxW(actor.w, sx);
    const ah = pxH(actor.h, sy);
    parts.push(`<g class="dg-node" data-node-id="${escapeHtml(actor.id)}" data-node-label="${escapeHtml(actor.label)}" data-node-detail="${escapeHtml(actor.detail || '')}">
      <rect x="${ax.toFixed(1)}" y="${ay.toFixed(1)}" width="${aw.toFixed(1)}" height="${ah.toFixed(1)}" rx="6" fill="${hexCss(tone.fill)}" stroke="${hexCss(tone.stroke)}" stroke-width="1.9"/>
      <text x="${(ax + aw / 2).toFixed(1)}" y="${(ay + ah / 2 + (actor.detail ? -3 : 4)).toFixed(1)}" text-anchor="middle" font-size="13" font-weight="700" fill="${hexCss(theme.title)}">${escapeHtml(actor.label)}</text>
      ${actor.detail ? `<text x="${(ax + aw / 2).toFixed(1)}" y="${(ay + ah / 2 + 13).toFixed(1)}" text-anchor="middle" font-size="10.4" fill="${hexCss(theme.muted)}">${escapeHtml(actor.detail)}</text>` : ''}
    </g>`);
  }

  const edgeLabels = [];
  layout.messages.forEach((msg, idx) => {
    const color = msg.tone ? resolveDiagramTone(msg.tone, theme).stroke : (msg.style === 'dashed' ? theme.muted : defaultEdge);
    const markerId = `${region.idPrefix}-seq-arr-${idx}`;
    defs.push(svgMarkerDef(markerId, color));
    const shifted = msg.points.map((pt) => ({ x: ox + pt.x * sx, y: oy + pt.y * sy }));
    parts.push(`<g class="dg-edge" data-edge-from="${escapeHtml(msg.from)}" data-edge-to="${escapeHtml(msg.to)}" data-edge-label="${escapeHtml(msg.label)}">${svgPolyline(shifted, { color, width: 2.1, dashed: msg.style === 'dashed', markerId, bidirectional: Boolean(msg.bidirectional), scaleX: 1, scaleY: 1 })}</g>`);
    const text = `${msg.number}. ${msg.label}`;
    const pillW = Math.min(440, Math.max(108, Math.round(visualUnits(text) * 12.2 + 32)));
    const rawLeft = msg.labelPos.align === 'left'
      ? pxX(msg.labelPos.x, ox, sx)
      : (msg.labelPos.align === 'right' ? pxX(msg.labelPos.x, ox, sx) - pillW : pxX(msg.labelPos.x, ox, sx) - pillW / 2);
    const minL = ox + region.xIn * sx + 4;
    const maxR = ox + (region.xIn + region.wIn) * sx - 4;
    const left = Math.max(minL, Math.min(maxR - pillW, rawLeft));
    const cy = pxY(msg.labelPos.y, oy, sy);
    edgeLabels.push(`<g class="dg-edge-label" data-edge-from="${escapeHtml(msg.from)}" data-edge-to="${escapeHtml(msg.to)}">
      <rect data-svg-box="seq-msg-${msg.number}" x="${left.toFixed(1)}" y="${(cy - 12).toFixed(1)}" width="${pillW}" height="24" rx="12" fill="${hexCss(theme.bg)}" stroke="${hexCss(color)}" stroke-width="1.1"/>
      <text x="${(left + pillW / 2).toFixed(1)}" y="${(cy + 4).toFixed(1)}" text-anchor="middle" fill="${hexCss(theme.title)}" font-size="11.2" font-weight="700">${escapeHtml(text)}</text>
    </g>`);
  });

  return { defs: defs.join(''), svg: `${parts.join('')}${edgeLabels.join('')}` };
};

export function normalizeDiagramSpec(rawSpec) {
  if (!plainObject(rawSpec)) failSpec('spec must be an object');
  let working = structuredClone(rawSpec);
  const initialKind = inferDiagramKind(working);

  if (initialKind === 'mermaid') {
    const parsed = parseMermaidToDiagramSpec(working.mermaid, {
      title: cleanText(working.title, 180),
      theme: cleanText(working.theme, 48) || DEFAULT_THEME
    });
    if (!parsed.ok) failSpec(parsed.error);
    working = {
      ...parsed.spec,
      title: cleanText(working.title, 180) || parsed.spec.title,
      ...(working.subtitle ? { subtitle: cleanText(working.subtitle, 240) } : {}),
      ...(working.kicker ? { kicker: cleanText(working.kicker, 64) } : {}),
      ...(working.callout ? { callout: working.callout } : {}),
      ...(working.theme ? { theme: working.theme } : {})
    };
  }

  const kind = inferDiagramKind(working);
  const title = cleanText(working.title, 180) || '技术方案图';
  const subtitle = cleanText(working.subtitle, 240);
  const kicker = cleanText(working.kicker, 64);
  const callout = typeof working.callout === 'string'
    ? cleanText(working.callout, 280)
    : (plainObject(working.callout) ? cleanText(working.callout.body ?? working.callout.text ?? working.callout.title, 280) : '');
  const theme = resolveTheme(working.theme || DEFAULT_THEME, working.customTheme);

  if (kind === 'svg') {
    const validatedSvg = validateOfflineSvg(working.svg, 'diagram.svg');
    return {
      kind: 'svg',
      title,
      subtitle,
      kicker,
      callout,
      themeId: theme.id,
      theme,
      svg: validatedSvg,
      rawSpec: working
    };
  }

  if (kind === 'comparison') {
    const normalizeSide = (side, sideLabel) => {
      if (!plainObject(side)) failSpec(`comparison.${sideLabel} must be an object`);
      const sideTitle = cleanText(side.title ?? side.heading ?? side.label, 80) || sideLabel;
      const sideSub = cleanText(side.subtitle ?? side.badge, 80);
      const sideTone = cleanText(side.tone, 24).toLowerCase() || (sideLabel === 'left' ? 'neutral' : 'accent');
      const innerKind = inferDiagramKind(side);
      const hasSubDiagram = (innerKind === 'topology' && (Array.isArray(side.stages) || Array.isArray(side.domains) || Array.isArray(side.zones)))
        || (innerKind === 'architecture' && Array.isArray(side.layers))
        || (innerKind === 'flowchart' && Array.isArray(side.nodes))
        || (innerKind === 'sequence' && Array.isArray(side.actors))
        || (innerKind === 'svg' && typeof side.svg === 'string');
      if (hasSubDiagram) {
        if (innerKind === 'svg') {
          return { mode: 'svg', title: sideTitle, subtitle: sideSub, tone: sideTone, svg: validateOfflineSvg(side.svg, `comparison.${sideLabel}.svg`) };
        }
        const synthetic = normalizeDeckSpec({ title: sideTitle, theme: theme.id, slides: [{ layout: innerKind, title: sideTitle, ...side }] }).slides[0];
        return { mode: innerKind, title: sideTitle, subtitle: sideSub, tone: sideTone, slide: synthetic };
      }
      const items = Array.isArray(side.items ?? side.bullets ?? side.nodes)
        ? (side.items ?? side.bullets ?? side.nodes).slice(0, 8).map((it) => (
            typeof it === 'string'
              ? { label: cleanText(it, 120), detail: '' }
              : { label: cleanText(it?.label ?? it?.title ?? it?.name, 80), detail: cleanText(it?.detail ?? it?.body ?? it?.description, 160) }
          )).filter((x) => x.label)
        : [];
      if (!items.length) failSpec(`comparison.${sideLabel} requires a sub-diagram or items[]`);
      return { mode: 'cards', title: sideTitle, subtitle: sideSub, tone: sideTone, items };
    };
    return {
      kind: 'comparison',
      title,
      subtitle,
      kicker,
      callout,
      themeId: theme.id,
      theme,
      left: normalizeSide(working.left, 'left'),
      right: normalizeSide(working.right, 'right'),
      rawSpec: working
    };
  }

  // Reuse presentation-builder's hardened normalizer for topology, architecture, flowchart, sequence
  const syntheticDeck = normalizeDeckSpec({
    title,
    theme: theme.id,
    ...(plainObject(working.customTheme) ? { customTheme: working.customTheme } : {}),
    slides: [{ ...working, layout: kind, title, callout: '' }]
  });
  const slide = syntheticDeck.slides[0];
  return {
    kind,
    title,
    subtitle,
    kicker,
    callout,
    themeId: theme.id,
    theme: syntheticDeck.theme,
    slide,
    rawSpec: working
  };
}

export function auditDiagramSpec(spec) {
  const warnings = [];
  const add = (severity, code, message) => warnings.push({ severity, code, message });
  if (!spec || typeof spec !== 'object') {
    add('blocking', 'DIAGRAM_EMPTY', 'Diagram spec is missing.');
    return { ok: false, blockingCount: 1, warnings };
  }
  const checkSummary = (summary, prefix = '') => {
    if (!summary) return;
    const tag = prefix ? `${prefix}: ` : '';
    if (Array.isArray(summary.danglingEdges) && summary.danglingEdges.length > 0) {
      add('blocking', 'DIAGRAM_DANGLING_EDGE', `${tag}${summary.danglingEdges.length} edge(s) reference missing node/stage IDs.`);
    }
    if (Array.isArray(summary.danglingMessages) && summary.danglingMessages.length > 0) {
      add('blocking', 'DIAGRAM_DANGLING_MESSAGE', `${tag}${summary.danglingMessages.length} sequence message(s) reference missing actor IDs.`);
    }
    if (summary.layout === 'flowchart' && Array.isArray(summary.nodes)) {
      const seen = new Set();
      for (const n of summary.nodes) {
        if (seen.has(n.id)) add('blocking', 'DIAGRAM_DUPLICATE_NODE_ID', `${tag}Duplicate node id "${n.id}".`);
        seen.add(n.id);
        if (visualUnits(n.label) > 16) add('advisory', 'DIAGRAM_NODE_LABEL_LONG', `${tag}Node "${n.id}" label exceeds 16 visual units.`);
      }
    }
  };
  if (spec.kind === 'comparison') {
    if (spec.left?.slide) checkSummary(describeSlideDiagramGeometry(spec.left.slide), 'left');
    if (spec.right?.slide) checkSummary(describeSlideDiagramGeometry(spec.right.slide), 'right');
  } else if (spec.slide) {
    checkSummary(describeSlideDiagramGeometry(spec.slide));
  } else if (spec.kind === 'svg' && !/viewBox\s*=/iu.test(spec.svg || '')) {
    add('advisory', 'DIAGRAM_SVG_MISSING_VIEWBOX', 'Custom SVG omits viewBox attribute.');
  }
  const blockingCount = warnings.filter((w) => w.severity === 'blocking').length;
  return { ok: blockingCount === 0, blockingCount, warnings };
}

const renderComparisonPanelSvg = (panel, theme, x, y, w, h, idPrefix) => {
  const tone = resolveDiagramTone(panel.tone || 'secondary', theme, idPrefix === 'L' ? 0 : 1);
  const parts = [
    `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="7" fill="${hexCss(theme.surfaceAlt)}" stroke="${hexCss(mixHex(theme.border, tone.stroke, 0.5))}" stroke-width="1.3"/>`,
    `<rect x="${(x + 0.7).toFixed(1)}" y="${(y + 0.7).toFixed(1)}" width="${(w - 1.4).toFixed(1)}" height="38" rx="6" fill="${hexCss(theme.isDark ? mixHex(theme.surfaceAlt, tone.stroke, 0.25) : tone.fill)}"/>`,
    `<rect x="${(x + 0.7).toFixed(1)}" y="${(y + 0.7).toFixed(1)}" width="${(w - 1.4).toFixed(1)}" height="3.5" fill="${hexCss(tone.stroke)}"/>`,
    `<text x="${(x + 14).toFixed(1)}" y="${(y + 25).toFixed(1)}" font-size="14" font-weight="700" fill="${hexCss(theme.title)}">${escapeHtml(panel.title)}</text>`
  ];
  if (panel.subtitle) {
    parts.push(`<text x="${(x + w - 14).toFixed(1)}" y="${(y + 24).toFixed(1)}" text-anchor="end" font-size="11" font-weight="600" fill="${hexCss(tone.badge)}">${escapeHtml(panel.subtitle)}</text>`);
  }
  const innerX = x + 10;
  const innerY = y + 48;
  const innerW = w - 20;
  const innerH = h - 58;
  let defs = '';
  if (panel.mode === 'cards') {
    const gap = 10;
    const ch = Math.max(40, (innerH - gap * (panel.items.length - 1)) / panel.items.length);
    panel.items.forEach((item, idx) => {
      const cy = innerY + idx * (ch + gap);
      const tLines = wrapTextLines(item.label, innerW - 26, 12.6, item.detail ? 1 : 2);
      const dLines = item.detail ? wrapTextLines(item.detail, innerW - 26, 11.2, 2) : [];
      parts.push(`<g class="dg-node" data-node-id="${idPrefix}_${idx + 1}" data-node-label="${escapeHtml(item.label)}" data-node-detail="${escapeHtml(item.detail || '')}">
        <rect x="${innerX.toFixed(1)}" y="${cy.toFixed(1)}" width="${innerW.toFixed(1)}" height="${ch.toFixed(1)}" rx="5" fill="${hexCss(theme.surface)}" stroke="${hexCss(theme.border)}" stroke-width="1"/>
        <rect x="${innerX.toFixed(1)}" y="${(cy + 4).toFixed(1)}" width="4" height="${Math.max(8, ch - 8).toFixed(1)}" rx="2" fill="${hexCss(tone.stroke)}"/>
        <text font-size="12.6" font-weight="700" fill="${hexCss(theme.title)}">${svgTspans(tLines, innerX + 14, cy + (dLines.length ? 22 : ch / 2 + 4), 16)}</text>
        ${dLines.length ? `<text font-size="11.2" fill="${hexCss(theme.muted)}">${svgTspans(dLines, innerX + 14, cy + 40, 14.5)}</text>` : ''}
      </g>`);
    });
  } else if (panel.mode === 'svg') {
    const inner = panel.svg.replace(/^<svg\b([^>]*)>/iu, `<svg x="${innerX.toFixed(1)}" y="${innerY.toFixed(1)}" width="${innerW.toFixed(1)}" height="${innerH.toFixed(1)}"$1>`);
    parts.push(inner);
  } else {
    const sx = innerW / 11.88;
    const sy = innerH / 5.26;
    const region = { xIn: 0, wIn: 11.88, topIn: 0, hIn: 5.26, ox: innerX, oy: innerY, sx, sy, idPrefix };
    const rendered = panel.mode === 'topology'
      ? renderTopologyVectorSvg(panel.slide, theme, region)
      : panel.mode === 'architecture'
        ? renderArchitectureVectorSvg(panel.slide, theme, region)
        : panel.mode === 'sequence'
          ? renderSequenceVectorSvg(panel.slide, theme, region)
          : renderFlowchartVectorSvg(panel.slide, theme, region);
    defs = rendered.defs;
    parts.push(rendered.svg);
  }
  return { defs, svg: parts.join('') };
};

export function renderDiagramSvg(normalizedSpec, { embedMetadata = true } = {}) {
  const spec = normalizedSpec?.theme && normalizedSpec?.rawSpec ? normalizedSpec : normalizeDiagramSpec(normalizedSpec);
  const { theme } = spec;
  const header = renderHeaderSvg(spec, theme);
  const hasCallout = Boolean(spec.callout);
  const calloutH = hasCallout ? 50 : 0;
  const calloutY = CANVAS_H - 22 - calloutH;
  const bodyTopPx = header.contentTopPx;
  const bodyBottomPx = hasCallout ? calloutY - 14 : CANVAS_H - 24;
  const bodyHPx = Math.max(260, bodyBottomPx - bodyTopPx);

  let bodyDefs = '';
  let bodySvg = '';
  if (spec.kind === 'svg') {
    bodySvg = spec.svg.replace(/^<svg\b([^>]*)>/iu, `<svg x="48" y="${bodyTopPx.toFixed(1)}" width="${CANVAS_W - 96}" height="${bodyHPx.toFixed(1)}"$1>`);
  } else if (spec.kind === 'comparison') {
    const gap = 28;
    const pw = (CANVAS_W - 96 - gap) / 2;
    const L = renderComparisonPanelSvg(spec.left, theme, 48, bodyTopPx, pw, bodyHPx, 'L');
    const R = renderComparisonPanelSvg(spec.right, theme, 48 + pw + gap, bodyTopPx, pw, bodyHPx, 'R');
    bodyDefs = `${L.defs}${R.defs}`;
    const dividerX = 48 + pw + gap / 2;
    bodySvg = `${L.svg}<line x1="${dividerX}" y1="${bodyTopPx + 12}" x2="${dividerX}" y2="${bodyTopPx + bodyHPx - 12}" stroke="${hexCss(theme.border)}" stroke-width="1" stroke-dasharray="4 4"/>${R.svg}`;
  } else {
    const region = {
      xIn: 0,
      wIn: 11.88,
      topIn: 0,
      hIn: 5.26,
      ox: 48,
      oy: bodyTopPx,
      sx: (CANVAS_W - 96) / 11.88,
      sy: bodyHPx / 5.26,
      idPrefix: 'dg'
    };
    const rendered = spec.kind === 'topology'
      ? renderTopologyVectorSvg(spec.slide, theme, region)
      : spec.kind === 'architecture'
        ? renderArchitectureVectorSvg(spec.slide, theme, region)
        : spec.kind === 'sequence'
          ? renderSequenceVectorSvg(spec.slide, theme, region)
          : renderFlowchartVectorSvg(spec.slide, theme, region);
    bodyDefs = rendered.defs;
    bodySvg = rendered.svg;
  }

  const footerSvg = hasCallout ? renderFooterCalloutSvg(spec.callout, theme, calloutY, calloutH) : '';
  const metadataPayload = embedMetadata
    ? Buffer.from(JSON.stringify({ version: 1, rawSpec: spec.rawSpec }), 'utf8').toString('base64url')
    : '';
  const metadataSvg = embedMetadata ? `<metadata id="dda-diagram-spec">${metadataPayload}</metadata>` : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS_W} ${CANVAS_H}" width="${CANVAS_W}" height="${CANVAS_H}" font-family="Microsoft YaHei, Segoe UI, system-ui, sans-serif" role="img" aria-label="${escapeHtml(spec.title)}">${metadataSvg}<defs>${bodyDefs}</defs>${header.svg}${bodySvg}${footerSvg}</svg>`;
}

export function extractDiagramSpecFromSvg(svgText) {
  const match = /<metadata\s+id=["']dda-diagram-spec["']\s*>([A-Za-z0-9_-]+)<\/metadata>/u.exec(String(svgText ?? ''));
  if (!match) return null;
  try {
    const parsed = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'));
    if (plainObject(parsed?.rawSpec)) return parsed.rawSpec;
  } catch {
    return null;
  }
  return null;
}

export function describeDiagramSpecGeometry(spec) {
  if (!spec || typeof spec !== 'object') return null;
  if (spec.kind === 'comparison') {
    return {
      layout: 'comparison',
      left: spec.left?.slide ? describeSlideDiagramGeometry(spec.left.slide) : { layout: spec.left?.mode, items: spec.left?.items?.length || 0 },
      right: spec.right?.slide ? describeSlideDiagramGeometry(spec.right.slide) : { layout: spec.right?.mode, items: spec.right?.items?.length || 0 }
    };
  }
  if (spec.slide) return describeSlideDiagramGeometry(spec.slide);
  if (spec.kind === 'svg') return describeSlideDiagramGeometry({ layout: 'diagram', svg: spec.svg });
  return null;
}

export function renderMermaidToSvg(mermaidText, { title = '', theme = DEFAULT_THEME } = {}) {
  const parsed = parseMermaidToDiagramSpec(mermaidText, { title, theme });
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const normalized = normalizeDiagramSpec(parsed.spec);
  return { ok: true, kind: normalized.kind, svg: renderDiagramSvg(normalized, { embedMetadata: false }), spec: normalized };
}

export function renderDiagramInteractiveHtml(normalizedSpec, svgMarkup) {
  const spec = normalizedSpec?.theme && normalizedSpec?.rawSpec ? normalizedSpec : normalizeDiagramSpec(normalizedSpec);
  const svgClean = String(svgMarkup || renderDiagramSvg(spec)).replace(/<metadata\s+id=["']dda-diagram-spec["'][\s\S]*?<\/metadata>/u, '');
  const darkBg = PRESENTATION_THEMES['dark-tech']?.bg ? `#${PRESENTATION_THEMES['dark-tech'].bg}` : '#0B1120';
  const kindLabels = {
    topology: '方案拓扑图',
    architecture: '分层架构图',
    flowchart: '流程图',
    sequence: '时序图',
    comparison: '对比方案图',
    svg: '矢量方案图'
  };
  const kindLabel = kindLabels[spec.kind] || '方案图';
  const isDefaultDark = Boolean(spec.theme?.isDark);
  const jsonTitle = JSON.stringify(String(spec.title || 'diagram').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 48));

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(spec.title)} — ${escapeHtml(kindLabel)}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;height:100vh;display:flex;flex-direction:column;font-family:"Microsoft YaHei","Segoe UI",system-ui,sans-serif;background:${isDefaultDark ? darkBg : '#f1f5f9'};color:${isDefaultDark ? '#e2e8f0' : '#0f172a'};overflow:hidden}
  body.theme-light{background:#f1f5f9;color:#0f172a}
  body.theme-dark{background:${darkBg};color:#e2e8f0}
  .bar{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 16px;background:rgba(255,255,255,.92);border-bottom:1px solid #cbd5e1;flex:none;flex-wrap:wrap}
  body.theme-dark .bar{background:rgba(15,23,42,.92);border-color:#334155}
  .title-wrap{display:flex;align-items:center;gap:10px;min-width:0}
  .badge{font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;background:#163a6b;color:#fff;white-space:nowrap}
  h1{margin:0;font-size:15px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:44vw}
  .controls{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
  button{font:inherit;font-size:12px;padding:5px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#0f172a;cursor:pointer}
  button:hover{background:#e2e8f0}
  body.theme-dark button{background:#1e293b;border-color:#475569;color:#e2e8f0}
  body.theme-dark button:hover{background:#334155}
  .zoom-val{font-family:ui-monospace,monospace;font-size:12px;min-width:42px;text-align:center}
  .stage{position:relative;flex:1;overflow:hidden;cursor:grab;display:flex;align-items:center;justify-content:center}
  .stage.grabbing{cursor:grabbing}
  .canvas{transform-origin:center center;transition:transform 60ms linear;box-shadow:0 12px 32px rgba(15,23,42,.18);border-radius:8px;overflow:hidden;background:#fff}
  body.theme-dark .canvas{box-shadow:0 12px 36px rgba(0,0,0,.5)}
  .canvas svg{display:block;max-width:none}
  .dimmed{opacity:0.22;transition:opacity 140ms ease}
  .dg-node{cursor:pointer}
  .dg-node.active rect,.dg-node.active polygon{filter:drop-shadow(0 0 6px rgba(199,0,11,.45))}
  .hint{position:fixed;left:16px;bottom:14px;font-size:11.5px;padding:5px 10px;border-radius:6px;background:rgba(15,23,42,.78);color:#f8fafc;pointer-events:none}
  .tip{position:fixed;display:none;max-width:300px;padding:8px 11px;border-radius:8px;background:rgba(15,23,42,.94);color:#f8fafc;font-size:12px;line-height:1.45;box-shadow:0 8px 24px rgba(0,0,0,.3);pointer-events:none;z-index:20;white-space:pre-line}
</style>
</head>
<body class="${isDefaultDark ? 'theme-dark' : 'theme-light'}">
<header class="bar">
  <div class="title-wrap">
    <span class="badge">${escapeHtml(kindLabel)}</span>
    <h1>${escapeHtml(spec.title)}</h1>
  </div>
  <div class="controls">
    <button id="zoomOut" type="button" title="缩小">−</button>
    <span class="zoom-val" id="zoomVal">100%</span>
    <button id="zoomIn" type="button" title="放大">＋</button>
    <button id="zoomFit" type="button">适应窗口</button>
    <button id="themeToggle" type="button">切换明暗</button>
    <button id="copySvg" type="button">复制 SVG</button>
    <button id="exportPng" type="button">导出高清 PNG</button>
  </div>
</header>
<main class="stage" id="stage">
  <div class="canvas" id="canvas">${svgClean}</div>
</main>
<div class="hint">拖拽平移 · 滚轮缩放 · 点击节点高亮上下游链路 · 点击空白重置</div>
<div class="tip" id="tip"></div>
<script>
(() => {
  const stage = document.getElementById('stage');
  const canvas = document.getElementById('canvas');
  const svg = canvas.querySelector('svg');
  const zoomVal = document.getElementById('zoomVal');
  const tip = document.getElementById('tip');
  const fileBase = ${jsonTitle};
  let scale = 1, tx = 0, ty = 0, dragging = false, sx = 0, sy = 0, activeNode = null;
  const apply = () => {
    canvas.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
    zoomVal.textContent = Math.round(scale * 100) + '%';
  };
  const fit = () => {
    const sw = Math.max(200, stage.clientWidth - 48);
    const sh = Math.max(200, stage.clientHeight - 48);
    const vw = 1280, vh = 760;
    scale = Math.max(0.25, Math.min(2, Math.min(sw / vw, sh / vh)));
    tx = 0; ty = 0; apply();
  };
  fit();
  window.addEventListener('resize', fit);
  document.getElementById('zoomIn').onclick = () => { scale = Math.min(3.5, scale * 1.18); apply(); };
  document.getElementById('zoomOut').onclick = () => { scale = Math.max(0.2, scale / 1.18); apply(); };
  document.getElementById('zoomFit').onclick = fit;
  document.getElementById('themeToggle').onclick = () => {
    document.body.classList.toggle('theme-dark');
    document.body.classList.toggle('theme-light');
  };
  document.getElementById('copySvg').onclick = async (e) => {
    const btn = e.currentTarget;
    try {
      await navigator.clipboard.writeText(svg.outerHTML);
      btn.textContent = '已复制';
      setTimeout(() => btn.textContent = '复制 SVG', 1400);
    } catch { btn.textContent = '复制失败'; }
  };
  document.getElementById('exportPng').onclick = () => {
    const xml = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = 2560; c.height = 1520;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const a = document.createElement('a');
      a.download = fileBase + '.png';
      a.href = c.toDataURL('image/png');
      a.click();
    };
    img.src = url;
  };
  stage.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    scale = Math.max(0.2, Math.min(4, scale * factor));
    apply();
  }, { passive: false });
  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.dg-node')) return;
    dragging = true; sx = e.clientX - tx; sy = e.clientY - ty;
    stage.classList.add('grabbing');
  });
  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    tx = e.clientX - sx; ty = e.clientY - sy; apply();
  });
  window.addEventListener('pointerup', () => { dragging = false; stage.classList.remove('grabbing'); });

  const nodes = [...svg.querySelectorAll('.dg-node')];
  const edges = [...svg.querySelectorAll('.dg-edge, .dg-edge-label')];
  const clearHighlight = () => {
    activeNode = null;
    nodes.forEach((n) => n.classList.remove('dimmed', 'active'));
    edges.forEach((el) => el.classList.remove('dimmed'));
  };
  const highlightNode = (id) => {
    if (activeNode === id) { clearHighlight(); return; }
    activeNode = id;
    const connected = new Set([id]);
    edges.forEach((el) => {
      const f = el.getAttribute('data-edge-from'), t = el.getAttribute('data-edge-to');
      if (f === id || t === id) { connected.add(f); connected.add(t); el.classList.remove('dimmed'); }
      else el.classList.add('dimmed');
    });
    nodes.forEach((n) => {
      const nid = n.getAttribute('data-node-id');
      n.classList.toggle('active', nid === id);
      n.classList.toggle('dimmed', !connected.has(nid));
    });
  };
  nodes.forEach((n) => {
    n.addEventListener('click', (e) => { e.stopPropagation(); highlightNode(n.getAttribute('data-node-id')); });
    n.addEventListener('pointerenter', (e) => {
      const detail = n.getAttribute('data-node-detail');
      const label = n.getAttribute('data-node-label');
      if (!detail) return;
      tip.textContent = label + '\\n' + detail;
      tip.style.display = 'block';
      tip.style.left = Math.min(window.innerWidth - 320, e.clientX + 14) + 'px';
      tip.style.top = Math.min(window.innerHeight - 120, e.clientY + 14) + 'px';
    });
    n.addEventListener('pointermove', (e) => {
      tip.style.left = Math.min(window.innerWidth - 320, e.clientX + 14) + 'px';
      tip.style.top = Math.min(window.innerHeight - 120, e.clientY + 14) + 'px';
    });
    n.addEventListener('pointerleave', () => { tip.style.display = 'none'; });
  });
  stage.addEventListener('click', clearHighlight);
})();
</script>
</body>
</html>`;
}

export async function checkAndRasterizeDiagram(svgMarkup, { exportPng = true, timeoutMs = 12000, signal } = {}) {
  const empty = { status: 'UNAVAILABLE', engine: 'unavailable', svgIssues: [], pngBuffer: null, widthPx: CANVAS_W * 2, heightPx: CANVAS_H * 2 };
  if (typeof svgMarkup !== 'string' || !svgMarkup.trim() || signal?.aborted) return empty;
  const launched = await launchHeadlessBrowser({ timeoutMs: Math.min(8000, timeoutMs), signal });
  if (!launched?.browser) return empty;
  const { browser, engine } = launched;
  let context;
  try {
    context = await browser.newContext({ viewport: { width: CANVAS_W, height: CANVAS_H }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;padding:0;width:${CANVAS_W}px;height:${CANVAS_H}px;overflow:hidden;background:#fff}svg{display:block;width:${CANVAS_W}px;height:${CANVAS_H}px}</style></head><body>${svgMarkup}</body></html>`;
    await page.setContent(html, { waitUntil: 'load', timeout: timeoutMs });
    await page.evaluate(() => document.fonts?.ready).catch(() => {});

    const svgIssues = await page.evaluate(() => {
      const issues = [];
      const svgEl = document.querySelector('svg');
      if (!svgEl) return issues;
      const svgRect = svgEl.getBoundingClientRect();
      const textEls = [...svgEl.querySelectorAll('text')].filter((el) => (el.textContent || '').trim().length > 0);
      const boxes = textEls.map((el) => ({ text: (el.textContent || '').trim().slice(0, 40), rect: el.getBoundingClientRect() }));
      for (const b of boxes) {
        if (b.rect.width < 1 || b.rect.height < 1) continue;
        if (b.rect.right > svgRect.right + 4 || b.rect.bottom > svgRect.bottom + 4 || b.rect.left < svgRect.left - 4 || b.rect.top < svgRect.top - 4) {
          issues.push({ kind: 'SVG_TEXT_OUT_OF_BOUNDS', text: b.text });
        }
      }
      for (let i = 0; i < boxes.length && issues.length < 12; i += 1) {
        for (let j = i + 1; j < boxes.length && issues.length < 12; j += 1) {
          const a = boxes[i].rect;
          const b = boxes[j].rect;
          if (a.width < 1 || a.height < 1 || b.width < 1 || b.height < 1) continue;
          const ix = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const iy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (ix > 6 && iy > 6) {
            issues.push({ kind: 'SVG_TEXT_OVERLAP', text: `${boxes[i].text} × ${boxes[j].text}` });
          }
        }
      }
      return issues;
    });

    const pngBuffer = exportPng
      ? await page.screenshot({ type: 'png', animations: 'disabled', timeout: timeoutMs })
      : null;

    return {
      status: svgIssues.length > 0 ? 'ISSUES_FOUND' : 'PASS',
      engine,
      svgIssues,
      pngBuffer,
      widthPx: CANVAS_W * 2,
      heightPx: CANVAS_H * 2
    };
  } catch (error) {
    return {
      ...empty,
      note: error instanceof Error ? error.message.slice(0, 180) : String(error ?? 'diagram render failed')
    };
  } finally {
    if (context) await closeHeadlessBrowser(context, { timeoutMs: 1500 }).catch(() => {});
    await closeHeadlessBrowser(browser, { timeoutMs: 2500 }).catch(() => {});
  }
}
