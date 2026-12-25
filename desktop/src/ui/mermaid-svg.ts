import DOMPurify from 'dompurify';

const FORBIDDEN_SVG_TAG_RE = /<\s*(?:script|foreignObject|iframe|object|embed|image|a|animate|animateTransform|animateMotion|set|handler|feImage|link|meta)\b/iu;
const FORBIDDEN_EVENT_ATTR_RE = /\bon[a-z]+\s*=/iu;
const FORBIDDEN_SCHEME_RE = /(?:javascript|vbscript|data\s*:\s*text\/html|data\s*:\s*image\/svg)/iu;
const FORBIDDEN_HREF_ATTR_RE = /\b(?:xlink:)?href\s*=/iu;
const FORBIDDEN_EXTERNAL_URL_RE = /(?:https?:\/\/|file:\/\/|ftp:\/\/)/iu;
const ALLOWED_XMLNS_RE = /\bxmlns(?::[a-z0-9_-]+)?\s*=\s*(?:"https?:\/\/www\.w3\.org\/[^"]*"|'https?:\/\/www\.w3\.org\/[^']*')/giu;
const FORBIDDEN_CSS_URL_RE = /url\s*\(\s*['"]?(?!#)/iu;
const FORBIDDEN_DATA_URI_RE = /data\s*:/iu;

const XML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

const escXml = (value: string): string => String(value ?? '').replace(/[&<>"']/g, (ch) => XML_ESCAPE_MAP[ch] ?? ch);

const stripComments = (raw: string): string => raw.replace(/<!--[\s\S]*?-->/gu, '');

/**
 * Strictly validates and sanitizes an inline offline SVG diagram.
 * Returns null if the markup contains any active content, event handlers,
 * foreignObject/image/link tags, href attributes, or external URLs outside
 * standard W3C xmlns declarations.
 */
export const sanitizeInlineDiagramSvg = (rawSvg: string): string | null => {
  const source = String(rawSvg ?? '').trim();
  if (!source || source.length > 262_144) return null;
  if (!/^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!DOCTYPE[^>]*>\s*)?<svg\b/iu.test(source) || !/<\/svg\s*>$/iu.test(source)) {
    return null;
  }
  const withoutComments = stripComments(source);
  if (FORBIDDEN_SVG_TAG_RE.test(withoutComments)) return null;
  if (FORBIDDEN_EVENT_ATTR_RE.test(withoutComments)) return null;
  if (FORBIDDEN_SCHEME_RE.test(withoutComments)) return null;
  if (FORBIDDEN_HREF_ATTR_RE.test(withoutComments)) return null;
  if (FORBIDDEN_CSS_URL_RE.test(withoutComments)) return null;
  if (FORBIDDEN_DATA_URI_RE.test(withoutComments)) return null;
  const withoutAllowedXmlns = withoutComments.replace(ALLOWED_XMLNS_RE, '');
  if (FORBIDDEN_EXTERNAL_URL_RE.test(withoutAllowedXmlns)) return null;
  if (/\b(?:src|poster|formaction|action|background)\s*=/iu.test(withoutAllowedXmlns)) return null;

  const clean = DOMPurify.sanitize(source, {
    USE_PROFILES: { svg: true, svgFilters: true },
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: [
      'script', 'foreignObject', 'iframe', 'object', 'embed', 'image', 'a',
      'animate', 'animateTransform', 'animateMotion', 'set', 'feImage', 'link', 'meta', 'style'
    ],
    FORBID_ATTR: [
      'href', 'xlink:href', 'src', 'poster', 'formaction', 'action',
      'onload', 'onerror', 'onclick', 'onmouseover', 'onmouseout', 'onmousemove',
      'onmousedown', 'onmouseup', 'onfocus', 'onblur', 'onchange', 'oninput'
    ],
    ALLOW_DATA_ATTR: false
  });
  const svgEl = clean.querySelector('svg');
  if (!svgEl) return null;
  // Double-check sanitized DOM contains zero forbidden descendants or external attrs
  if (svgEl.querySelector('script, foreignObject, iframe, object, embed, image, a, style')) {
    return null;
  }
  svgEl.classList.add('inline-diagram-svg');
  svgEl.setAttribute('role', 'img');
  if (!svgEl.getAttribute('preserveAspectRatio')) {
    svgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  }
  return svgEl.outerHTML;
};

// -------------------- Offline Mermaid Compiler --------------------

interface TonePalette {
  stroke: string;
  fill: string;
  badgeBg: string;
  text: string;
}

const TONE_PALETTES: Record<string, TonePalette> = {
  secondary: { stroke: '#163a6b', fill: '#f0f5fc', badgeBg: '#163a6b', text: '#0f294a' },
  accent: { stroke: '#c7000b', fill: '#fff5f5', badgeBg: '#c7000b', text: '#7f1d1d' },
  emerald: { stroke: '#059669', fill: '#ecfdf5', badgeBg: '#059669', text: '#064e3b' },
  amber: { stroke: '#d97706', fill: '#fffbeb', badgeBg: '#d97706', text: '#78350f' },
  violet: { stroke: '#7c3aed', fill: '#f5f3ff', badgeBg: '#7c3aed', text: '#4c1d95' },
  rose: { stroke: '#e11d48', fill: '#fff1f2', badgeBg: '#e11d48', text: '#881337' },
  neutral: { stroke: '#475569', fill: '#f8fafc', badgeBg: '#334155', text: '#0f172a' }
};

const TONE_ORDER = ['secondary', 'accent', 'emerald', 'amber', 'violet'];

const visualUnits = (text: string): number => {
  let units = 0;
  for (const ch of String(text ?? '')) {
    const code = ch.codePointAt(0) ?? 0;
    units += code > 0x2e7f ? 1.85 : code >= 65 && code <= 90 ? 1.15 : 0.92;
  }
  return units;
};

const truncateText = (text: string, maxUnits: number): string => {
  const s = String(text ?? '').trim();
  if (visualUnits(s) <= maxUnits) return s;
  let acc = 0;
  let out = '';
  for (const ch of s) {
    const u = visualUnits(ch);
    if (acc + u > maxUnits - 1.5) return `${out}…`;
    out += ch;
    acc += u;
  }
  return out;
};

const wrapLines = (text: string, maxUnits: number, maxLines: number): string[] => {
  const s = String(text ?? '').trim();
  if (!s) return [];
  const lines: string[] = [];
  let cur = '';
  let curU = 0;
  for (const ch of s) {
    const u = visualUnits(ch);
    if (cur && curU + u > maxUnits) {
      if (lines.length === maxLines - 1) {
        lines.push(truncateText(cur, maxUnits));
        return lines;
      }
      lines.push(cur.trimEnd());
      cur = ch === ' ' ? '' : ch;
      curU = ch === ' ' ? 0 : u;
    } else {
      cur += ch;
      curU += u;
    }
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines.slice(0, maxLines);
};

interface Pt { x: number; y: number; }

const roundedOrthogonalPath = (pts: Pt[], radius = 8): string => {
  const deduped: Pt[] = [];
  for (const p of pts) {
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) >= 0.5) deduped.push(p);
  }
  if (deduped.length < 2) return '';
  if (deduped.length === 2) {
    return `M ${deduped[0].x.toFixed(1)} ${deduped[0].y.toFixed(1)} L ${deduped[1].x.toFixed(1)} ${deduped[1].y.toFixed(1)}`;
  }
  let d = `M ${deduped[0].x.toFixed(1)} ${deduped[0].y.toFixed(1)}`;
  for (let i = 1; i < deduped.length - 1; i += 1) {
    const prev = deduped[i - 1];
    const curr = deduped[i];
    const next = deduped[i + 1];
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    const r = Math.min(radius, l1 * 0.45, l2 * 0.45);
    if (r < 1) {
      d += ` L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`;
      continue;
    }
    const ax = curr.x - (v1x / l1) * r;
    const ay = curr.y - (v1y / l1) * r;
    const bx = curr.x + (v2x / l2) * r;
    const by = curr.y + (v2y / l2) * r;
    d += ` L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`;
  }
  const last = deduped[deduped.length - 1];
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
};

const unquote = (raw: string): string => {
  const s = String(raw ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
};

const stripMermaidLines = (source: string): string[] => {
  let text = String(source ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');
  if (text.trimStart().startsWith('---\n')) {
    const start = text.indexOf('---\n');
    const end = text.indexOf('\n---', start + 4);
    if (end >= 0) text = text.slice(end + 4);
  }
  text = text.replace(/%%\{[\s\S]*?\}%%/gu, '');
  return text.split('\n').map((l) => l.replace(/%%.*$/u, '').trim()).filter(Boolean);
};

const inferToneFromStyle = (styleStr: string): string => {
  const s = styleStr.toLowerCase();
  if (/#(?:c7000b|e11d48|dc2626|ef4444|b91c1c|f43f5e|cf0a2c)/u.test(s) || /\b(?:red|rose|danger|error|alert|risk)\b/u.test(s)) return 'rose';
  if (/#(?:d97706|f59e0b|ea580c|d96b00|fbbf24)/u.test(s) || /\b(?:amber|orange|yellow|warn|gold)\b/u.test(s)) return 'amber';
  if (/#(?:059669|10b981|16a34a|0f766e|1f6f5b|34d399)/u.test(s) || /\b(?:green|emerald|teal|mint|success|ok)\b/u.test(s)) return 'emerald';
  if (/#(?:7c3aed|8b5cf6|a78bfa|6d28d9|9333ea)/u.test(s) || /\b(?:purple|violet|magenta|ai)\b/u.test(s)) return 'violet';
  if (/#(?:163a6b|0a59f7|1d4ed8|2563eb|2b6cb0|0f294a|38bdf8|3b82f6)/u.test(s) || /\b(?:blue|navy|sky|cyan|primary|accent)\b/u.test(s)) return 'secondary';
  return '';
};

const splitLabelAndDetail = (rawText: string): { label: string; detail: string } => {
  const cleaned = unquote(rawText).replace(/<br\s*\/?>/giu, '\n').replace(/\\n/gu, '\n').replace(/<\/?[a-z][^>]*>/giu, '').trim();
  const lines = cleaned.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return { label: '', detail: '' };
  if (lines.length === 1) return { label: lines[0].slice(0, 72), detail: '' };
  return { label: lines[0].slice(0, 72), detail: lines.slice(1).join(' · ').slice(0, 96) };
};

interface FlowNode {
  id: string;
  label: string;
  detail: string;
  kind: 'process' | 'decision' | 'database' | 'start' | 'end' | 'gateway' | 'service' | 'io';
  tone: string;
  subgraphId: string;
}

interface FlowEdge {
  from: string;
  to: string;
  label: string;
  dashed: boolean;
  bidirectional: boolean;
}

interface FlowSubgraph {
  id: string;
  title: string;
  nodeIds: string[];
}

const parseNodeToken = (rawToken: string): { id: string; label: string; detail: string; kind: FlowNode['kind'] | ''; className: string } | null => {
  let token = rawToken.trim();
  if (!token) return null;
  let className = '';
  const clsMatch = /^([\s\S]+?):::([A-Za-z0-9_-]+)$/u.exec(token);
  if (clsMatch) {
    token = clsMatch[1].trim();
    className = clsMatch[2];
  }
  const patterns: Array<{ re: RegExp; kind: FlowNode['kind'] | '' }> = [
    { re: /^([A-Za-z0-9_.-]+)\[\(([\s\S]*?)\)\]$/u, kind: 'database' },
    { re: /^([A-Za-z0-9_.-]+)\(\[([\s\S]*?)\]\)$/u, kind: 'start' },
    { re: /^([A-Za-z0-9_.-]+)\(\(([\s\S]*?)\)\)$/u, kind: 'start' },
    { re: /^([A-Za-z0-9_.-]+)\[\[([\s\S]*?)\]\]$/u, kind: 'service' },
    { re: /^([A-Za-z0-9_.-]+)\{\{([\s\S]*?)\}\}$/u, kind: 'gateway' },
    { re: /^([A-Za-z0-9_.-]+)\{([\s\S]*?)\}$/u, kind: 'decision' },
    { re: /^([A-Za-z0-9_.-]+)\[\/([\s\S]*?)\/\]$/u, kind: 'io' },
    { re: /^([A-Za-z0-9_.-]+)\[\\([\s\S]*?)\\\]$/u, kind: 'io' },
    { re: /^([A-Za-z0-9_.-]+)\[([\s\S]*?)\]$/u, kind: 'process' },
    { re: /^([A-Za-z0-9_.-]+)\(([\s\S]*?)\)$/u, kind: 'start' },
    { re: /^([A-Za-z0-9_.-]+)$/u, kind: '' }
  ];
  for (const { re, kind } of patterns) {
    const m = re.exec(token);
    if (!m) continue;
    if (m[2] !== undefined) {
      const { label, detail } = splitLabelAndDetail(m[2]);
      return { id: m[1], label: label || m[1], detail, kind, className };
    }
    return { id: m[1], label: '', detail: '', kind, className };
  }
  return null;
};

const splitEdgeChain = (line: string): { parts: string[]; edges: Array<{ label: string; dashed: boolean; bidirectional: boolean }> } | null => {
  const opRe = /(<-->|-\.->|\.\.->|<==>|==>|-->|---|-\.-|===|--\s+([^-\n]+?)\s+-->|-\.\s+([^\n]+?)\s+\.->|==\s+([^\n]+?)\s+==>)(?:\|([^|\n]*)\|)?/gu;
  const parts: string[] = [];
  const edges: Array<{ label: string; dashed: boolean; bidirectional: boolean }> = [];
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = opRe.exec(line)) !== null) {
    const left = line.slice(last, match.index).trim();
    if (!left) return null;
    parts.push(left);
    const fullOp = match[1];
    const inlineLabel = match[2] ?? match[3] ?? match[4] ?? match[5] ?? '';
    edges.push({
      label: unquote(inlineLabel).replace(/<br\s*\/?>/giu, ' ').trim().slice(0, 60),
      dashed: fullOp.includes('.'),
      bidirectional: fullOp.startsWith('<')
    });
    last = match.index + match[0].length;
  }
  if (edges.length === 0) return null;
  const tail = line.slice(last).trim();
  if (!tail) return null;
  parts.push(tail);
  return { parts, edges };
};

const kindIconSvg = (kind: FlowNode['kind'], color: string, x: number, y: number): string => {
  if (kind === 'database') {
    return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})" fill="none" stroke="${color}" stroke-width="1.5">
      <ellipse cx="7" cy="3.5" rx="5.5" ry="2.2"/>
      <path d="M1.5 3.5 V10.5 A5.5 2.2 0 0 0 12.5 10.5 V3.5"/>
    </g>`;
  }
  if (kind === 'gateway') {
    return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})" fill="none" stroke="${color}" stroke-width="1.5">
      <polygon points="7,1 12.5,4.2 12.5,9.8 7,13 1.5,9.8 1.5,4.2"/>
      <circle cx="7" cy="7" r="1.8" fill="${color}"/>
    </g>`;
  }
  if (kind === 'decision') {
    return `<g transform="translate(${x.toFixed(1)},${y.toFixed(1)})" fill="none" stroke="${color}" stroke-width="1.5">
      <polygon points="7,1 13,7 7,13 1,7"/>
    </g>`;
  }
  return '';
};

const svgDefs = (uid: string): string => `<defs>
  <filter id="${uid}-sh" x="-6%" y="-6%" width="112%" height="118%">
    <feDropShadow dx="0" dy="2" stdDeviation="2.5" flood-color="#0f172a" flood-opacity="0.08"/>
  </filter>
  <marker id="${uid}-arr" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
    <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="#475569"/>
  </marker>
  <marker id="${uid}-arr-accent" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
    <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="#c7000b"/>
  </marker>
  <marker id="${uid}-arr-blue" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
    <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="#163a6b"/>
  </marker>
</defs>`;

const edgeLabelPill = (x: number, y: number, label: string, color = '#334155'): string => {
  const short = truncateText(label, 22);
  const w = Math.max(36, Math.round(visualUnits(short) * 7 + 16));
  return `<g>
    <rect x="${(x - w / 2).toFixed(1)}" y="${(y - 10).toFixed(1)}" width="${w}" height="20" rx="10" fill="#ffffff" stroke="#cbd5e1" stroke-width="1"/>
    <text x="${x.toFixed(1)}" y="${(y + 4).toFixed(1)}" text-anchor="middle" font-size="11.5" font-weight="600" fill="${color}" font-family="'Microsoft YaHei','PingFang SC',sans-serif">${escXml(short)}</text>
  </g>`;
};

const renderFlowchartOrState = (
  nodes: FlowNode[],
  edges: FlowEdge[],
  subgraphs: FlowSubgraph[],
  direction: 'LR' | 'TB',
  uid: string
): string | null => {
  if (nodes.length === 0) return null;
  const nodeMap = new Map<string, FlowNode>(nodes.map((n) => [n.id, n]));
  const activeSgs = subgraphs.filter((sg) => sg.nodeIds.length > 0);
  const font = `'Microsoft YaHei','PingFang SC','Segoe UI',sans-serif`;

  if (activeSgs.length >= 2 && activeSgs.length <= 6) {
    // Horizontal domain topology layout (grouped stages)
    const stageCount = activeSgs.length;
    const padX = 28;
    const padTop = 32;
    const stageGap = 32;
    const innerPad = 14;
    const headerH = 38;
    const nodeH = 62;
    const nodeGapY = 16;
    const maxNodesInStage = Math.max(...activeSgs.map((sg) => sg.nodeIds.length), 1);
    const stageW = Math.max(188, Math.min(280, Math.round((1120 - padX * 2 - stageGap * (stageCount - 1)) / stageCount)));
    const totalW = Math.max(680, padX * 2 + stageW * stageCount + stageGap * (stageCount - 1));
    const hasSkipEdges = edges.some((e) => {
      const si = activeSgs.findIndex((s) => s.nodeIds.includes(e.from));
      const di = activeSgs.findIndex((s) => s.nodeIds.includes(e.to));
      return si >= 0 && di >= 0 && Math.abs(di - si) > 1;
    });
    const bodyH = headerH + innerPad + maxNodesInStage * nodeH + Math.max(0, maxNodesInStage - 1) * nodeGapY + innerPad + 12;
    const corridorReserve = hasSkipEdges ? 58 : 26;
    const totalH = padTop + bodyH + corridorReserve;

    interface Box { x: number; y: number; w: number; h: number; stageIdx: number; node: FlowNode; }
    const boxes = new Map<string, Box>();
    const out: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="100%">`,
      svgDefs(uid),
      `<rect x="0" y="0" width="${totalW}" height="${totalH}" rx="12" fill="#f8fafc"/>`
    ];

    activeSgs.forEach((sg, si) => {
      const pal = TONE_PALETTES[TONE_ORDER[si % TONE_ORDER.length]];
      const sx = padX + si * (stageW + stageGap);
      const sy = padTop;
      out.push(
        `<rect x="${sx}" y="${sy}" width="${stageW}" height="${bodyH}" rx="12" fill="${pal.fill}" stroke="${pal.stroke}" stroke-width="1.5" stroke-dasharray="6 4"/>`,
        `<rect x="${sx + 10}" y="${sy + 8}" width="${stageW - 20}" height="24" rx="6" fill="${pal.badgeBg}"/>`,
        `<text x="${(sx + stageW / 2).toFixed(1)}" y="${sy + 24}" text-anchor="middle" font-size="12.5" font-weight="700" fill="#ffffff" font-family="${font}">${escXml(truncateText(sg.title, (stageW - 36) / 7))}</text>`
      );
      sg.nodeIds.forEach((nid, ni) => {
        const n = nodeMap.get(nid);
        if (!n) return;
        const nx = sx + innerPad;
        const ny = sy + headerH + innerPad + ni * (nodeH + nodeGapY);
        const nw = stageW - innerPad * 2;
        boxes.set(nid, { x: nx, y: ny, w: nw, h: nodeH, stageIdx: si, node: n });
      });
    });

    // Place stray nodes inside the last stage below existing nodes if any
    const stray = nodes.filter((n) => !boxes.has(n.id));
    if (stray.length > 0) {
      const lastIdx = activeSgs.length - 1;
      const sx = padX + lastIdx * (stageW + stageGap);
      stray.forEach((n, idx) => {
        const nx = sx + innerPad;
        const ny = padTop + headerH + innerPad + (activeSgs[lastIdx].nodeIds.length + idx) * (nodeH + nodeGapY);
        boxes.set(n.id, { x: nx, y: ny, w: stageW - innerPad * 2, h: nodeH, stageIdx: lastIdx, node: n });
      });
    }

    // Draw edges behind nodes
    let skipSlot = 0;
    const edgeLabels: Array<{ x: number; y: number; label: string; color: string }> = [];
    for (const e of edges) {
      const a = boxes.get(e.from);
      const b = boxes.get(e.to);
      if (!a || !b || a === b) continue;
      const isSkip = Math.abs(b.stageIdx - a.stageIdx) > 1;
      const stroke = isSkip ? '#163a6b' : e.dashed ? '#64748b' : '#475569';
      const markerEnd = isSkip ? `url(#${uid}-arr-blue)` : `url(#${uid}-arr)`;
      const markerStart = e.bidirectional ? ` marker-start="${markerEnd}"` : '';
      const dash = e.dashed ? ' stroke-dasharray="5 4"' : '';

      let pts: Pt[];
      let lx = 0;
      let ly = 0;
      if (a.stageIdx === b.stageIdx) {
        const top = a.y < b.y ? a : b;
        const bot = a.y < b.y ? b : a;
        const startY = a.y < b.y ? top.y + top.h : bot.y;
        const endY = a.y < b.y ? bot.y : top.y + top.h;
        pts = [{ x: a.x + a.w / 2, y: startY }, { x: b.x + b.w / 2, y: endY }];
        lx = a.x + a.w / 2;
        ly = (startY + endY) / 2;
      } else if (isSkip) {
        const corridorY = padTop + bodyH + 18 + (skipSlot % 3) * 18;
        skipSlot += 1;
        pts = [
          { x: a.x + a.w / 2, y: a.y + a.h },
          { x: a.x + a.w / 2, y: corridorY },
          { x: b.x + b.w / 2, y: corridorY },
          { x: b.x + b.w / 2, y: b.y + b.h }
        ];
        lx = (a.x + a.w / 2 + b.x + b.w / 2) / 2;
        ly = corridorY;
      } else {
        const forward = b.stageIdx > a.stageIdx;
        const sx = forward ? a.x + a.w : a.x;
        const ex = forward ? b.x : b.x + b.w;
        const sy = a.y + a.h / 2;
        const ey = b.y + b.h / 2;
        const midX = (sx + ex) / 2;
        pts = [{ x: sx, y: sy }, { x: midX, y: sy }, { x: midX, y: ey }, { x: ex, y: ey }];
        lx = midX;
        ly = (sy + ey) / 2;
      }
      out.push(`<path d="${roundedOrthogonalPath(pts, 8)}" fill="none" stroke="${stroke}" stroke-width="${isSkip ? 1.8 : 1.6}" stroke-linecap="round"${dash} marker-end="${markerEnd}"${markerStart}/>`);
      if (e.label) edgeLabels.push({ x: lx, y: ly, label: e.label, color: isSkip ? '#163a6b' : '#334155' });
    }

    // Draw nodes
    boxes.forEach((b) => {
      const n = b.node;
      const pal = TONE_PALETTES[n.tone] ?? TONE_PALETTES[TONE_ORDER[b.stageIdx % TONE_ORDER.length]] ?? TONE_PALETTES.neutral;
      const rx = n.kind === 'start' || n.kind === 'end' ? b.h / 2 : 9;
      const icon = kindIconSvg(n.kind, pal.stroke, b.x + 10, b.y + (n.detail ? 12 : 24));
      const textX = icon ? b.x + 30 : b.x + b.w / 2;
      const anchor = icon ? 'start' : 'middle';
      const maxU = (b.w - (icon ? 38 : 18)) / 7.2;
      const labelLines = wrapLines(n.label, maxU, n.detail ? 1 : 2);
      out.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${rx}" fill="#ffffff" stroke="${pal.stroke}" stroke-width="1.5" filter="url(#${uid}-sh)"/>`);
      if (icon) out.push(icon);
      if (n.detail) {
        out.push(
          `<text x="${textX.toFixed(1)}" y="${(b.y + 26).toFixed(1)}" text-anchor="${anchor}" font-size="13" font-weight="700" fill="${pal.text}" font-family="${font}">${escXml(labelLines[0] ?? n.label)}</text>`,
          `<text x="${textX.toFixed(1)}" y="${(b.y + 45).toFixed(1)}" text-anchor="${anchor}" font-size="12" fill="#475569" font-family="${font}">${escXml(truncateText(n.detail, maxU * 1.08))}</text>`
        );
      } else if (labelLines.length === 2) {
        out.push(
          `<text x="${textX.toFixed(1)}" y="${(b.y + 27).toFixed(1)}" text-anchor="${anchor}" font-size="13" font-weight="700" fill="${pal.text}" font-family="${font}">${escXml(labelLines[0])}</text>`,
          `<text x="${textX.toFixed(1)}" y="${(b.y + 45).toFixed(1)}" text-anchor="${anchor}" font-size="13" font-weight="700" fill="${pal.text}" font-family="${font}">${escXml(labelLines[1])}</text>`
        );
      } else {
        out.push(`<text x="${textX.toFixed(1)}" y="${(b.y + 36).toFixed(1)}" text-anchor="${anchor}" font-size="13" font-weight="700" fill="${pal.text}" font-family="${font}">${escXml(labelLines[0] ?? n.label)}</text>`);
      }
    });

    edgeLabels.forEach((lbl) => out.push(edgeLabelPill(lbl.x, lbl.y, lbl.label, lbl.color)));
    out.push('</svg>');
    return out.join('\n');
  }

  // Topological layered flowchart layout (supports LR and TB)
  const indeg = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  const adj = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (nodeMap.has(e.from) && nodeMap.has(e.to) && e.from !== e.to) {
      adj.get(e.from)!.push(e.to);
      indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
    }
  }
  const layerOf = new Map<string, number>();
  const q: string[] = [];
  nodes.forEach((n) => {
    if ((indeg.get(n.id) ?? 0) === 0) {
      q.push(n.id);
      layerOf.set(n.id, 0);
    }
  });
  if (q.length === 0) {
    q.push(nodes[0].id);
    layerOf.set(nodes[0].id, 0);
  }
  while (q.length > 0) {
    const cur = q.shift()!;
    const lv = layerOf.get(cur) ?? 0;
    for (const nxt of adj.get(cur) ?? []) {
      const nextLv = Math.min(nodes.length, lv + 1);
      if (!layerOf.has(nxt) || (layerOf.get(nxt)! < nextLv && nextLv <= 6)) {
        layerOf.set(nxt, nextLv);
      }
      indeg.set(nxt, (indeg.get(nxt) ?? 1) - 1);
      if (indeg.get(nxt) === 0) q.push(nxt);
    }
  }
  nodes.forEach((n, idx) => {
    if (!layerOf.has(n.id)) layerOf.set(n.id, idx % 4);
  });

  const layers = new Map<number, FlowNode[]>();
  for (const n of nodes) {
    const lv = layerOf.get(n.id) ?? 0;
    if (!layers.has(lv)) layers.set(lv, []);
    layers.get(lv)!.push(n);
  }
  const sortedKeys = [...layers.keys()].sort((a, b) => a - b);
  const maxPerLayer = Math.max(...sortedKeys.map((k) => layers.get(k)!.length), 1);

  const nodeW = 186;
  const nodeH = 62;
  const gapMain = direction === 'LR' ? 68 : 54;
  const gapCross = direction === 'LR' ? 28 : 34;
  const pad = 34;
  const hasBackEdge = edges.some((e) => (layerOf.get(e.to) ?? 0) < (layerOf.get(e.from) ?? 0));
  const extraBack = hasBackEdge ? 48 : 0;

  const totalW = direction === 'LR'
    ? Math.max(620, pad * 2 + sortedKeys.length * nodeW + Math.max(0, sortedKeys.length - 1) * gapMain)
    : Math.max(620, pad * 2 + maxPerLayer * nodeW + Math.max(0, maxPerLayer - 1) * gapCross + extraBack);
  const totalH = direction === 'LR'
    ? Math.max(260, pad * 2 + maxPerLayer * nodeH + Math.max(0, maxPerLayer - 1) * gapCross + extraBack)
    : Math.max(280, pad * 2 + sortedKeys.length * nodeH + Math.max(0, sortedKeys.length - 1) * gapMain);

  const pos = new Map<string, { x: number; y: number; w: number; h: number; lv: number; node: FlowNode }>();
  sortedKeys.forEach((key, li) => {
    const items = layers.get(key)!;
    if (direction === 'LR') {
      const span = items.length * nodeH + (items.length - 1) * gapCross;
      const startY = (totalH - extraBack - span) / 2;
      const x = pad + li * (nodeW + gapMain);
      items.forEach((n, ii) => {
        pos.set(n.id, { x, y: startY + ii * (nodeH + gapCross), w: nodeW, h: nodeH, lv: li, node: n });
      });
    } else {
      const span = items.length * nodeW + (items.length - 1) * gapCross;
      const startX = (totalW - extraBack - span) / 2;
      const y = pad + li * (nodeH + gapMain);
      items.forEach((n, ii) => {
        pos.set(n.id, { x: startX + ii * (nodeW + gapCross), y, w: nodeW, h: nodeH, lv: li, node: n });
      });
    }
  });

  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="100%">`,
    svgDefs(uid),
    `<rect x="0" y="0" width="${totalW}" height="${totalH}" rx="12" fill="#f8fafc"/>`
  ];

  // Edges
  const labels: Array<{ x: number; y: number; label: string; color: string }> = [];
  edges.forEach((e) => {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b || a === b) return;
    const isBack = b.lv < a.lv;
    const stroke = isBack ? '#c7000b' : e.dashed ? '#64748b' : '#475569';
    const markerEnd = isBack ? `url(#${uid}-arr-accent)` : `url(#${uid}-arr)`;
    const markerStart = e.bidirectional ? ` marker-start="${markerEnd}"` : '';
    const dash = e.dashed ? ' stroke-dasharray="5 4"' : '';

    let pts: Pt[];
    let lx: number;
    let ly: number;
    if (direction === 'LR') {
      if (isBack) {
        const cy = totalH - 22;
        pts = [
          { x: a.x + a.w / 2, y: a.y + a.h },
          { x: a.x + a.w / 2, y: cy },
          { x: b.x + b.w / 2, y: cy },
          { x: b.x + b.w / 2, y: b.y + b.h }
        ];
        lx = (a.x + a.w / 2 + b.x + b.w / 2) / 2;
        ly = cy;
      } else {
        const sx = a.x + a.w;
        const sy = a.y + a.h / 2;
        const ex = b.x;
        const ey = b.y + b.h / 2;
        const mx = (sx + ex) / 2;
        pts = a.lv === b.lv
          ? [{ x: a.x + a.w / 2, y: a.y < b.y ? a.y + a.h : a.y }, { x: b.x + b.w / 2, y: a.y < b.y ? b.y : b.y + b.h }]
          : [{ x: sx, y: sy }, { x: mx, y: sy }, { x: mx, y: ey }, { x: ex, y: ey }];
        lx = a.lv === b.lv ? a.x + a.w / 2 : mx;
        ly = (sy + ey) / 2;
      }
    } else if (isBack) {
      const cx = totalW - 22;
      pts = [
        { x: a.x + a.w, y: a.y + a.h / 2 },
        { x: cx, y: a.y + a.h / 2 },
        { x: cx, y: b.y + b.h / 2 },
        { x: b.x + b.w, y: b.y + b.h / 2 }
      ];
      lx = cx;
      ly = (a.y + a.h / 2 + b.y + b.h / 2) / 2;
    } else {
      const sx = a.x + a.w / 2;
      const sy = a.y + a.h;
      const ex = b.x + b.w / 2;
      const ey = b.y;
      const my = (sy + ey) / 2;
      pts = [{ x: sx, y: sy }, { x: sx, y: my }, { x: ex, y: my }, { x: ex, y: ey }];
      lx = (sx + ex) / 2;
      ly = my;
    }
    out.push(`<path d="${roundedOrthogonalPath(pts, 8)}" fill="none" stroke="${stroke}" stroke-width="${isBack ? 1.8 : 1.6}" stroke-linecap="round"${dash} marker-end="${markerEnd}"${markerStart}/>`);
    if (e.label) labels.push({ x: lx, y: ly, label: e.label, color: isBack ? '#c7000b' : '#334155' });
  });

  // Nodes
  pos.forEach((b) => {
    const n = b.node;
    const pal = TONE_PALETTES[n.tone] ?? (n.kind === 'decision' ? TONE_PALETTES.amber : n.kind === 'database' ? TONE_PALETTES.emerald : TONE_PALETTES.secondary);
    if (n.kind === 'decision') {
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      out.push(
        `<polygon points="${cx},${b.y - 4} ${b.x + b.w + 4},${cy} ${cx},${b.y + b.h + 4} ${b.x - 4},${cy}" fill="${pal.fill}" stroke="${pal.stroke}" stroke-width="1.6" filter="url(#${uid}-sh)"/>`,
        `<text x="${cx}" y="${cy + 4.5}" text-anchor="middle" font-size="12.5" font-weight="700" fill="${pal.text}" font-family="${font}">${escXml(truncateText(n.label, 14))}</text>`
      );
      return;
    }
    const rx = n.kind === 'start' || n.kind === 'end' ? b.h / 2 : 10;
    const icon = kindIconSvg(n.kind, pal.stroke, b.x + 12, b.y + (n.detail ? 14 : 24));
    const tx = icon ? b.x + 32 : b.x + b.w / 2;
    const anchor = icon ? 'start' : 'middle';
    const maxU = (b.w - (icon ? 40 : 20)) / 7.2;
    out.push(`<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="${rx}" fill="${n.kind === 'start' || n.kind === 'end' ? pal.fill : '#ffffff'}" stroke="${pal.stroke}" stroke-width="1.6" filter="url(#${uid}-sh)"/>`);
    if (icon) out.push(icon);
    if (n.detail) {
      out.push(
        `<text x="${tx}" y="${b.y + 26}" text-anchor="${anchor}" font-size="13" font-weight="700" fill="${pal.text}" font-family="${font}">${escXml(truncateText(n.label, maxU))}</text>`,
        `<text x="${tx}" y="${b.y + 45}" text-anchor="${anchor}" font-size="12" fill="#475569" font-family="${font}">${escXml(truncateText(n.detail, maxU * 1.05))}</text>`
      );
    } else {
      out.push(`<text x="${tx}" y="${b.y + 36}" text-anchor="${anchor}" font-size="13" font-weight="700" fill="${pal.text}" font-family="${font}">${escXml(truncateText(n.label, maxU))}</text>`);
    }
  });

  labels.forEach((lbl) => out.push(edgeLabelPill(lbl.x, lbl.y, lbl.label, lbl.color)));
  out.push('</svg>');
  return out.join('\n');
};

const compileFlowchartMermaid = (lines: string[], dirRaw: string, uid: string): string | null => {
  const direction: 'LR' | 'TB' = /^(?:TD|TB|BT)$/iu.test(dirRaw) ? 'TB' : 'LR';
  const nodeMap = new Map<string, FlowNode>();
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const subgraphs: FlowSubgraph[] = [];
  const stack: FlowSubgraph[] = [];
  const classDefs = new Map<string, string>();
  const classAssign = new Map<string, string>();
  const styleMap = new Map<string, string>();

  const ensureNode = (rawTok: string): FlowNode | null => {
    const parsed = parseNodeToken(rawTok);
    if (!parsed) return null;
    if (parsed.className) classAssign.set(parsed.id, parsed.className);
    let node = nodeMap.get(parsed.id);
    if (!node) {
      node = {
        id: parsed.id,
        label: parsed.label || parsed.id,
        detail: parsed.detail,
        kind: (parsed.kind || 'process'),
        tone: '',
        subgraphId: stack.length ? stack[stack.length - 1].id : ''
      };
      nodeMap.set(parsed.id, node);
      nodes.push(node);
    } else {
      if (parsed.label) node.label = parsed.label;
      if (parsed.detail) node.detail = parsed.detail;
      if (parsed.kind && node.kind === 'process') node.kind = parsed.kind;
      if (!node.subgraphId && stack.length) node.subgraphId = stack[stack.length - 1].id;
    }
    return node;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(?:direction|linkStyle|click|accTitle|accDescr)\b/iu.test(line)) continue;
    const cdm = /^classDef\s+([A-Za-z0-9_-]+)\s+(.+)$/iu.exec(line);
    if (cdm) { classDefs.set(cdm[1], inferToneFromStyle(cdm[2])); continue; }
    const cam = /^class\s+([A-Za-z0-9_.,\s-]+)\s+([A-Za-z0-9_-]+)$/iu.exec(line);
    if (cam) {
      cam[1].split(',').map((s) => s.trim()).filter(Boolean).forEach((id) => classAssign.set(id, cam[2]));
      continue;
    }
    const sm = /^style\s+([A-Za-z0-9_.-]+)\s+(.+)$/iu.exec(line);
    if (sm) { styleMap.set(sm[1], inferToneFromStyle(sm[2])); continue; }
    const sgm = /^subgraph\s+(?:([A-Za-z0-9_.-]+)\s*\[([^\]]+)\]|([A-Za-z0-9_.-]+)\s+"([^"]+)"|(.+))$/iu.exec(line);
    if (sgm) {
      const sgId = (sgm[1] || sgm[3] || `sg_${subgraphs.length + 1}`).trim();
      const sgTitle = unquote(sgm[2] || sgm[4] || sgm[5] || sgId).replace(/<br\s*\/?>/giu, ' ').trim();
      const sg: FlowSubgraph = { id: sgId, title: sgTitle || sgId, nodeIds: [] };
      subgraphs.push(sg);
      stack.push(sg);
      continue;
    }
    if (/^end$/iu.test(line)) {
      if (stack.length > 0) stack.pop();
      continue;
    }
    const chain = splitEdgeChain(line);
    if (chain) {
      for (let p = 0; p < chain.edges.length; p += 1) {
        const left = chain.parts[p].split('&').map((t) => ensureNode(t)).filter((n): n is FlowNode => Boolean(n));
        const right = chain.parts[p + 1].split('&').map((t) => ensureNode(t)).filter((n): n is FlowNode => Boolean(n));
        const meta = chain.edges[p];
        for (const a of left) {
          for (const b of right) {
            edges.push({ from: a.id, to: b.id, label: meta.label, dashed: meta.dashed, bidirectional: meta.bidirectional });
          }
        }
      }
      continue;
    }
    if (!line.includes(' ') || /^([A-Za-z0-9_.-]+)[\[\(\{]/.test(line)) {
      ensureNode(line);
    }
  }

  for (const n of nodes) {
    const cls = classAssign.get(n.id);
    n.tone = styleMap.get(n.id) || (cls ? classDefs.get(cls) ?? '' : '');
    if (n.subgraphId) {
      const sg = subgraphs.find((s) => s.id === n.subgraphId);
      if (sg && !sg.nodeIds.includes(n.id)) sg.nodeIds.push(n.id);
    }
  }
  const hasOut = new Set(edges.map((e) => e.from));
  nodes.forEach((n) => { if (n.kind === 'start' && !hasOut.has(n.id) && nodes.length > 1) n.kind = 'end'; });
  return renderFlowchartOrState(nodes, edges, subgraphs, direction, uid);
};

const compileSequenceMermaid = (lines: string[], uid: string): string | null => {
  interface Actor { id: string; label: string; }
  interface Msg { from: string; to: string; label: string; dashed: boolean; }
  interface Phase { title: string; fromStep: number; toStep: number; tone: string; }

  const actorMap = new Map<string, Actor>();
  const actors: Actor[] = [];
  const messages: Msg[] = [];
  const phases: Phase[] = [];
  const blockStack: Array<{ title: string; startIdx: number; tone: string }> = [];

  const ensureActor = (rawId: string, alias = ''): Actor => {
    const id = rawId.trim();
    let a = actorMap.get(id);
    if (!a) {
      a = { id, label: alias ? unquote(alias) : id };
      actorMap.set(id, a);
      actors.push(a);
    } else if (alias) {
      a.label = unquote(alias);
    }
    return a;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(?:autonumber|activate|deactivate|note\b|title\b)/iu.test(line)) continue;
    const pm = /^(?:participant|actor)\s+([A-Za-z0-9_.-]+)(?:\s+as\s+(.+))?$/iu.exec(line);
    if (pm) { ensureActor(pm[1], pm[2] ?? ''); continue; }
    const bm = /^(loop|alt|opt|par|critical|break|rect)\s*(.*)$/iu.exec(line);
    if (bm) {
      const kw = bm[1].toLowerCase();
      const title = kw === 'rect' ? (inferToneFromStyle(bm[2]) ? '关键阶段' : '阶段') : (bm[2].trim() || kw.toUpperCase());
      const tone = kw === 'loop' ? 'emerald' : kw === 'alt' ? 'amber' : kw === 'critical' || kw === 'break' ? 'rose' : 'secondary';
      blockStack.push({ title, startIdx: messages.length, tone });
      continue;
    }
    if (/^(?:else|and|option)\b/iu.test(line)) continue;
    if (/^end$/iu.test(line)) {
      const blk = blockStack.pop();
      if (blk && messages.length > blk.startIdx) {
        phases.push({ title: blk.title, fromStep: blk.startIdx + 1, toStep: messages.length, tone: blk.tone });
      }
      continue;
    }
    const mm = /^([A-Za-z0-9_.-]+)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*[+-]?\s*([A-Za-z0-9_.-]+)\s*:\s*(.*)$/u.exec(line);
    if (mm) {
      ensureActor(mm[1]);
      ensureActor(mm[3]);
      messages.push({ from: mm[1], to: mm[3], label: mm[4].trim(), dashed: mm[2].startsWith('--') });
    }
  }
  if (actors.length < 2 || messages.length === 0) return null;

  const font = `'Microsoft YaHei','PingFang SC','Segoe UI',sans-serif`;
  const padX = 48;
  const colW = Math.max(150, Math.min(220, Math.round((1020 - padX * 2) / Math.max(actors.length - 1, 1))));
  const totalW = Math.max(660, padX * 2 + (actors.length - 1) * colW + 140);
  const headY = 24;
  const headH = 44;
  const stepH = 54;
  const topMsgY = headY + headH + 38;
  const totalH = topMsgY + messages.length * stepH + 38;
  const actorX = new Map<string, number>();
  const leftMargin = 70;
  actors.forEach((a, idx) => actorX.set(a.id, leftMargin + idx * ((totalW - leftMargin * 2) / Math.max(actors.length - 1, 1))));

  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${totalH}" width="100%">`,
    svgDefs(uid),
    `<rect x="0" y="0" width="${totalW}" height="${totalH}" rx="12" fill="#f8fafc"/>`
  ];

  // Phase bands behind lifelines
  phases.forEach((ph) => {
    const pal = TONE_PALETTES[ph.tone] ?? TONE_PALETTES.secondary;
    const y0 = topMsgY + (ph.fromStep - 1) * stepH - 22;
    const y1 = topMsgY + (ph.toStep - 1) * stepH + 22;
    out.push(
      `<rect x="20" y="${y0}" width="${totalW - 40}" height="${y1 - y0}" rx="8" fill="${pal.fill}" fill-opacity="0.72" stroke="${pal.stroke}" stroke-width="1" stroke-dasharray="5 3"/>`,
      `<rect x="28" y="${y0 + 6}" width="${Math.max(54, visualUnits(ph.title) * 6.5 + 16)}" height="20" rx="5" fill="${pal.badgeBg}"/>`,
      `<text x="36" y="${y0 + 20}" font-size="11.5" font-weight="700" fill="#ffffff" font-family="${font}">${escXml(truncateText(ph.title, 18))}</text>`
    );
  });

  // Lifelines + activation bars
  const spans = new Map<string, Array<[number, number]>>();
  messages.forEach((m, idx) => {
    if (!spans.has(m.to)) spans.set(m.to, []);
    spans.get(m.to)!.push([topMsgY + idx * stepH - 6, topMsgY + idx * stepH + 22]);
  });
  actors.forEach((a) => {
    const cx = actorX.get(a.id)!;
    out.push(`<line x1="${cx}" y1="${headY + headH}" x2="${cx}" y2="${totalH - 20}" stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="5 4"/>`);
    const merged: Array<[number, number]> = [];
    for (const seg of (spans.get(a.id) ?? []).sort((p, q) => p[0] - q[0])) {
      const last = merged[merged.length - 1];
      if (last && seg[0] <= last[1] + 24) last[1] = Math.max(last[1], seg[1]);
      else merged.push([seg[0], seg[1]]);
    }
    merged.forEach(([y0, y1]) => {
      out.push(`<rect x="${cx - 5.5}" y="${y0}" width="11" height="${y1 - y0}" rx="3" fill="#dbeafe" stroke="#163a6b" stroke-width="1.2"/>`);
    });
  });

  // Actor headers
  actors.forEach((a, idx) => {
    const cx = actorX.get(a.id)!;
    const pal = TONE_PALETTES[TONE_ORDER[idx % TONE_ORDER.length]];
    const w = Math.max(108, Math.min(156, Math.round(visualUnits(a.label) * 7.6 + 24)));
    out.push(
      `<rect x="${cx - w / 2}" y="${headY}" width="${w}" height="${headH}" rx="9" fill="#ffffff" stroke="${pal.stroke}" stroke-width="1.8" filter="url(#${uid}-sh)"/>`,
      `<text x="${cx}" y="${headY + 27}" text-anchor="middle" font-size="13" font-weight="700" fill="${pal.text}" font-family="${font}">${escXml(truncateText(a.label, (w - 16) / 7.5))}</text>`
    );
  });

  // Messages
  messages.forEach((m, idx) => {
    const x1 = actorX.get(m.from)!;
    const x2 = actorX.get(m.to)!;
    const y = topMsgY + idx * stepH;
    const stroke = m.dashed ? '#475569' : '#163a6b';
    const marker = m.dashed ? `url(#${uid}-arr)` : `url(#${uid}-arr-blue)`;
    const dash = m.dashed ? ' stroke-dasharray="5 4"' : '';
    if (x1 === x2) {
      out.push(`<path d="${roundedOrthogonalPath([{ x: x1, y: y - 6 }, { x: x1 + 42, y: y - 6 }, { x: x1 + 42, y: y + 16 }, { x: x1 + 6, y: y + 16 }], 6)}" fill="none" stroke="${stroke}" stroke-width="1.6"${dash} marker-end="${marker}"/>`);
      if (m.label) out.push(edgeLabelPill(x1 + 52, y + 5, `${idx + 1}. ${m.label}`, stroke));
    } else {
      out.push(`<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" stroke="${stroke}" stroke-width="1.7"${dash} marker-end="${marker}"/>`);
      if (m.label) out.push(edgeLabelPill((x1 + x2) / 2, y - 13, `${idx + 1}. ${m.label}`, stroke));
    }
  });

  out.push('</svg>');
  return out.join('\n');
};

const compileStateMermaid = (lines: string[], uid: string): string | null => {
  const nodeMap = new Map<string, FlowNode>();
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const subgraphs: FlowSubgraph[] = [];
  const stack: FlowSubgraph[] = [];
  let startCount = 0;
  let endCount = 0;

  const ensureState = (rawId: string, alias = '', isSource = true): FlowNode => {
    let id = rawId.trim();
    let kind: FlowNode['kind'] = 'process';
    let label = alias ? unquote(alias) : id;
    if (id === '[*]') {
      if (isSource) { startCount += 1; id = `__start_${startCount}`; label = '开始'; kind = 'start'; }
      else { endCount += 1; id = `__end_${endCount}`; label = '结束'; kind = 'end'; }
    }
    let n = nodeMap.get(id);
    if (!n) {
      n = { id, label, detail: '', kind, tone: '', subgraphId: stack.length ? stack[stack.length - 1].id : '' };
      nodeMap.set(id, n);
      nodes.push(n);
    } else if (alias) {
      n.label = unquote(alias);
    }
    if (n.subgraphId) {
      const sg = subgraphs.find((s) => s.id === n!.subgraphId);
      if (sg && !sg.nodeIds.includes(n.id)) sg.nodeIds.push(n.id);
    }
    return n;
  };

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^(?:direction|note\b|classDef|class)\b/iu.test(line)) continue;
    const cm = /^state\s+(?:"([^"]+)"\s+as\s+)?([A-Za-z0-9_.-]+)\s*\{$/iu.exec(line);
    if (cm) {
      const sg: FlowSubgraph = { id: cm[2], title: cm[1] || cm[2], nodeIds: [] };
      subgraphs.push(sg);
      stack.push(sg);
      continue;
    }
    if (line === '}') { if (stack.length > 0) stack.pop(); continue; }
    const am = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/iu.exec(line);
    if (am) { ensureState(am[2], am[1], true); continue; }
    const tm = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/u.exec(line);
    if (tm) {
      const src = ensureState(tm[1], '', true);
      const dst = ensureState(tm[2], '', false);
      edges.push({ from: src.id, to: dst.id, label: (tm[3] ?? '').trim(), dashed: false, bidirectional: false });
    }
  }
  return renderFlowchartOrState(nodes, edges, subgraphs, 'LR', uid);
};

let renderSeq = 0;

/**
 * Compiles Mermaid flowchart/graph, sequenceDiagram, or stateDiagram-v2 markup
 * offline into a sanitized pure-vector inline SVG string. Returns null for
 * unsupported diagram types or empty/invalid syntax so callers fall back cleanly
 * to the highlighted code view.
 */
export const renderMermaidToInlineSvg = (source: string): string | null => {
  const lines = stripMermaidLines(source);
  if (lines.length < 2) return null;
  renderSeq += 1;
  const uid = `mdg${renderSeq}`;
  const header = lines[0];
  let rawSvg: string | null = null;
  const flowMatch = /^(flowchart|graph)\s+(LR|RL|TD|TB|BT)\b/iu.exec(header);
  if (flowMatch) {
    rawSvg = compileFlowchartMermaid(lines, flowMatch[2], uid);
  } else if (/^sequenceDiagram\b/iu.test(header)) {
    rawSvg = compileSequenceMermaid(lines, uid);
  } else if (/^stateDiagram(?:-v2)?\b/iu.test(header)) {
    rawSvg = compileStateMermaid(lines, uid);
  }
  return rawSvg ? sanitizeInlineDiagramSvg(rawSvg) : null;
};
