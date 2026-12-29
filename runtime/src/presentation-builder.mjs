// Deck Spec (JSON) -> native editable PowerPoint (.pptx via pptxgenjs)
// + 1:1 16:9 HTML preview + static & Playwright DOM layout overflow checks.

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';
import PptxGenJSModule from 'pptxgenjs';
import {
  DIAGRAM_PREVIEW_CSS,
  computeArchitectureLayout,
  computeFlowchartLayout,
  computeFreeformLayout,
  computeTopologyLayout,
  rasterizeSvgMap,
  renderArchitectureHtml,
  renderArchitectureToPptx,
  renderFlowchartHtml,
  renderFlowchartToPptx,
  renderFreeformHtml,
  renderFreeformToPptx,
  renderSequenceHtml,
  renderSequenceToPptx,
  renderTopologyHtml,
  renderTopologyToPptx,
  resolveDiagramTone,
  resolveFreeformShapeSpec,
  stripLeadingSequencePrefix,
  validateOfflineSvg
} from './presentation-diagrams.mjs';

import {
  contrastRatio,
  isDarkColor,
  mixHex,
  normalizeHex
} from './presentation-style-extractor.mjs';
import {
  CONCRETE_ARCHITECTURAL_MECHANISM_RE,
  SLIDE_PLACEHOLDER_RE,
  VAGUE_RISK_FALLBACK_RE,
  findHollowBuzzwords,
  findVagueHighLevelPhrases,
  hasConcreteAnchor,
  hasExecutiveGranularity,
  jaccardBigrams
} from './presentation-content-review.mjs';

const PptxGenJS = PptxGenJSModule?.default ?? PptxGenJSModule;

export const SLIDE_WIDTH_IN = 13.333;
export const SLIDE_HEIGHT_IN = 7.5;
export const SLIDE_WIDTH_PX = 1280;
export const SLIDE_HEIGHT_PX = 720;
const PX_PER_IN = SLIDE_WIDTH_PX / SLIDE_WIDTH_IN;

const MAX_SLIDES = 40;
export const MAX_SOURCES = 24;
export const MAX_ARCHITECTURE_LAYERS = 7;
const FONT_SANS_CJK = 'Microsoft YaHei';
const FONT_SANS_LATIN = 'Segoe UI';
const FONT_CSS = '"Microsoft YaHei", "Segoe UI", system-ui, -apple-system, sans-serif';

export const PRESENTATION_LAYOUTS = Object.freeze([
  'cover',
  'section',
  'agenda',
  'executive-summary',
  'metrics',
  'two-column',
  'comparison',
  'cards',
  'qa-grid',
  'flow',
  'roadmap',
  'matrix',
  'architecture',
  'topology',
  'flowchart',
  'sequence',
  'freeform',
  'diagram',
  'table',
  'chart',
  'composite',
  'bullets',
  'summary',
  'sources'
]);

const VISUAL_DIAGRAM_LAYOUTS = new Set(['architecture', 'topology', 'flowchart', 'sequence', 'freeform', 'diagram', 'chart', 'roadmap', 'matrix', 'composite']);
const COMPOSITE_VISUAL_ZONE_KINDS = new Set(['topology', 'architecture', 'flowchart', 'sequence', 'freeform', 'svg', 'chart', 'layers', 'steps']);

const LAYOUT_SET = new Set(PRESENTATION_LAYOUTS);

export const PRESENTATION_LAYOUT_ALIASES = Object.freeze({
  title: 'cover',
  hero: 'cover',
  divider: 'section',
  chapter: 'section',
  'section-divider': 'section',
  toc: 'agenda',
  outline: 'agenda',
  'exec-summary': 'executive-summary',
  exec_summary: 'executive-summary',
  'one-pager': 'executive-summary',
  onepager: 'executive-summary',
  scqa: 'executive-summary',
  synthesis: 'executive-summary',
  pyramid: 'executive-summary',
  kpi: 'metrics',
  kpis: 'metrics',
  stats: 'metrics',
  twocolumn: 'two-column',
  two_column: 'two-column',
  '2-column': 'two-column',
  columns: 'two-column',
  compare: 'comparison',
  versus: 'comparison',
  vs: 'comparison',
  card: 'cards',
  grid: 'cards',
  qagrid: 'qa-grid',
  qa_grid: 'qa-grid',
  qa: 'qa-grid',
  faq: 'qa-grid',
  process: 'flow',
  timeline: 'flow',
  steps: 'flow',
  gantt: 'roadmap',
  milestone: 'roadmap',
  milestones: 'roadmap',
  quarterly: 'roadmap',
  plan: 'roadmap',
  schedule: 'roadmap',
  quadrant: 'matrix',
  '2x2': 'matrix',
  'priority-matrix': 'matrix',
  positioning: 'matrix',
  arch: 'architecture',
  layered: 'architecture',
  layers: 'architecture',
  架构图: 'architecture',
  'system-topology': 'topology',
  'domain-topology': 'topology',
  'e2e-topology': 'topology',
  'topology-diagram': 'topology',
  'asis-tobe': 'topology',
  'as-is-to-be': 'topology',
  拓扑图: 'topology',
  flow_chart: 'flowchart',
  'flow-chart': 'flowchart',
  流程图: 'flowchart',
  seq: 'sequence',
  interaction: 'sequence',
  'interaction-diagram': 'sequence',
  交互图: 'sequence',
  sketch: 'freeform',
  'sketch-canvas': 'freeform',
  'shape-canvas': 'freeform',
  'native-canvas': 'freeform',
  'ppt-elements': 'freeform',
  'ppt-shapes': 'freeform',
  shapes: 'freeform',
  elements: 'freeform',
  svg: 'diagram',
  custom: 'diagram',
  visual: 'diagram',
  graph: 'chart',
  dashboard: 'composite',
  'multi-zone': 'composite',
  multizone: 'composite',
  bento: 'composite',
  canvas: 'composite',
  grid_composite: 'composite',
  'grid-composite': 'composite',
  list: 'bullets',
  bullet: 'bullets',
  content: 'bullets',
  text: 'bullets',
  conclusion: 'summary',
  closing: 'summary',
  takeaway: 'summary',
  takeaways: 'summary',
  references: 'sources',
  reference: 'sources',
  refs: 'sources',
  citations: 'sources'
});

export const PRESENTATION_THEMES = Object.freeze({
  'dark-tech': Object.freeze({
    id: 'dark-tech',
    name: '深色科技',
    bg: '0B1120',
    surface: '131E35',
    surfaceAlt: '182644',
    border: '243554',
    title: 'F8FAFC',
    body: 'CBD5E1',
    muted: '94A3B8',
    accent: '38BDF8',
    accentSecondary: '818CF8',
    accentSoft: '172A45',
    chartColors: ['38BDF8', '818CF8', '34D399', 'FBBF24', 'F472B6'],
    isDark: true
  }),
  'light-exec': Object.freeze({
    id: 'light-exec',
    name: '浅色商务',
    bg: 'F8FAFC',
    surface: 'FFFFFF',
    surfaceAlt: 'F1F5F9',
    border: 'E2E8F0',
    title: '0F172A',
    body: '334155',
    muted: '64748B',
    accent: '1D4ED8',
    accentSecondary: '0F766E',
    accentSoft: 'DBEAFE',
    chartColors: ['1D4ED8', '0F766E', 'D97706', '7C3AED', 'DC2626'],
    isDark: false
  }),
  'minimal-paper': Object.freeze({
    id: 'minimal-paper',
    name: '极简纸面',
    bg: 'FAFAF9',
    surface: 'FFFFFF',
    surfaceAlt: 'F5F5F4',
    border: 'E7E5E4',
    title: '1C1917',
    body: '44403C',
    muted: '78716C',
    accent: 'EA580C',
    accentSecondary: '0369A1',
    accentSoft: 'FFEDD5',
    chartColors: ['EA580C', '0369A1', '15803D', 'A16207', '7E22CE'],
    isDark: false
  }),
  'midnight-emerald': Object.freeze({
    id: 'midnight-emerald',
    name: '午夜工程',
    bg: '071318',
    surface: '0F242D',
    surfaceAlt: '14303B',
    border: '1F4250',
    title: 'ECFDF5',
    body: 'C6E2E9',
    muted: '7CA4B0',
    accent: '10B981',
    accentSecondary: '22D3EE',
    accentSoft: '0C2E2B',
    chartColors: ['10B981', '22D3EE', 'F59E0B', 'A78BFA', 'FB7185'],
    isDark: true
  }),
  'huawei-exec': Object.freeze({
    id: 'huawei-exec',
    name: '华为标准汇报',
    huaweiClean: true,
    bg: 'FFFFFF',
    surface: 'FFFFFF',
    surfaceAlt: 'FFFFFF',
    border: '191919',
    ruleColor: 'BFBFBF',
    slideTitle: 'C7000B',
    title: '191919',
    body: '191919',
    muted: '262626',
    accent: 'C7000B',
    accentSecondary: '262626',
    accentSoft: 'FFFFFF',
    tableHeaderBg: '262626',
    diagramEdgeColor: '191919',
    corporateCycle: Object.freeze(['primary', 'secondary', 'neutral']),
    diagramTones: Object.freeze({
      accent: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: 'C7000B', text: '191919' }),
      primary: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: '191919', text: '191919' }),
      secondary: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: '191919', text: '191919' }),
      emerald: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: '191919', text: '191919' }),
      success: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: '191919', text: '191919' }),
      amber: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: '191919', text: '191919' }),
      warning: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: '191919', text: '191919' }),
      rose: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: 'C7000B', text: '191919' }),
      danger: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: 'C7000B', text: '191919' }),
      violet: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: '191919', text: '191919' }),
      neutral: Object.freeze({ stroke: '191919', fill: 'FFFFFF', badge: '191919', text: '191919' })
    }),
    coverBg: 'FFFFFF',
    coverSurface: 'FFFFFF',
    coverBorder: '191919',
    coverTitle: 'C7000B',
    coverBody: '191919',
    coverMuted: '262626',
    coverAccent: 'C7000B',
    chartColors: ['191919', 'C7000B', '595959', '8C8C8C', 'BFBFBF'],
    fontCjk: 'Microsoft YaHei',
    fontLatin: 'Microsoft YaHei',
    isDark: false,
    defaultStyle: Object.freeze({
      cornerStyle: 'sharp',
      headerStyle: 'executive',
      coverStyle: 'executive',
      cardStyle: 'outlined',
      density: 'compact',
      tableStyle: 'clean',
      footerRule: true,
      showPageNumber: true
    })
  }),
  'huawei-cloud': Object.freeze({
    id: 'huawei-cloud',
    name: '华为科技蓝',
    bg: 'FFFFFF',
    surface: 'F6F9FD',
    surfaceAlt: 'EBF2FC',
    border: 'D8E3F2',
    title: '191919',
    body: '2F3A4A',
    muted: '64748B',
    accent: '0A59F7',
    accentSecondary: '0F294A',
    accentSoft: 'EAF2FF',
    tableHeaderBg: '0F294A',
    diagramEdgeColor: '5A6B82',
    corporateCycle: Object.freeze(['primary', 'secondary', 'neutral']),
    diagramTones: Object.freeze({
      accent: Object.freeze({ stroke: '0A59F7', fill: 'EAF2FF', badge: '0A59F7', text: '191919' }),
      primary: Object.freeze({ stroke: '0A59F7', fill: 'EAF2FF', badge: '0A59F7', text: '191919' }),
      secondary: Object.freeze({ stroke: '0F294A', fill: 'EEF3F9', badge: '0F294A', text: '191919' }),
      emerald: Object.freeze({ stroke: '0E7490', fill: 'ECFEFF', badge: '0E7490', text: '191919' }),
      success: Object.freeze({ stroke: '1F6F5B', fill: 'EEF7F4', badge: '1F6F5B', text: '191919' }),
      amber: Object.freeze({ stroke: 'ED6D00', fill: 'FFF7ED', badge: 'ED6D00', text: '191919' }),
      warning: Object.freeze({ stroke: 'ED6D00', fill: 'FFF7ED', badge: 'ED6D00', text: '191919' }),
      rose: Object.freeze({ stroke: 'CF0A2C', fill: 'FFF5F5', badge: 'CF0A2C', text: '191919' }),
      danger: Object.freeze({ stroke: 'CF0A2C', fill: 'FFF5F5', badge: 'CF0A2C', text: '191919' }),
      violet: Object.freeze({ stroke: '475569', fill: 'F1F5F9', badge: '475569', text: '191919' }),
      neutral: Object.freeze({ stroke: 'CBD5E1', fill: 'F6F9FD', badge: '5A6B82', text: '191919' })
    }),
    coverBg: '0B1A33',
    coverSurface: '13284A',
    coverBorder: '234272',
    coverTitle: 'FFFFFF',
    coverBody: 'CBD8EB',
    coverMuted: '8DA4C7',
    coverAccent: 'CF0A2C',
    chartColors: ['0A59F7', '0F294A', 'CF0A2C', '00A870', 'ED6D00'],
    fontCjk: 'Microsoft YaHei',
    isDark: false,
    defaultStyle: Object.freeze({
      cornerStyle: 'sharp',
      headerStyle: 'executive',
      coverStyle: 'executive',
      cardStyle: 'outlined',
      density: 'compact',
      tableStyle: 'clean',
      footerRule: true,
      showPageNumber: true
    })
  }),
  'huawei-keynote': Object.freeze({
    id: 'huawei-keynote',
    name: '华为发布深色',
    bg: '0D0F12',
    surface: '181C24',
    surfaceAlt: '202633',
    border: '2E3646',
    title: 'FFFFFF',
    body: 'D1D8E3',
    muted: '94A3B8',
    accent: 'E60012',
    accentSecondary: '3B82F6',
    accentSoft: '2A171C',
    tableHeaderBg: '1F2736',
    diagramEdgeColor: '8B98AD',
    diagramTones: Object.freeze({
      accent: Object.freeze({ stroke: '3B82F6', fill: '172336', badge: '60A5FA', text: 'FFFFFF' }),
      primary: Object.freeze({ stroke: '3B82F6', fill: '172336', badge: '60A5FA', text: 'FFFFFF' }),
      secondary: Object.freeze({ stroke: '94A3B8', fill: '1E2430', badge: 'CBD5E1', text: 'FFFFFF' }),
      emerald: Object.freeze({ stroke: '22D3EE', fill: '132932', badge: '67E8F9', text: 'FFFFFF' }),
      success: Object.freeze({ stroke: '34D399', fill: '142A25', badge: '6EE7B7', text: 'FFFFFF' }),
      amber: Object.freeze({ stroke: 'F59E0B', fill: '2E2414', badge: 'FCD34D', text: 'FFFFFF' }),
      warning: Object.freeze({ stroke: 'F59E0B', fill: '2E2414', badge: 'FCD34D', text: 'FFFFFF' }),
      rose: Object.freeze({ stroke: 'E60012', fill: '2E1519', badge: 'F87171', text: 'FFFFFF' }),
      danger: Object.freeze({ stroke: 'E60012', fill: '2E1519', badge: 'F87171', text: 'FFFFFF' }),
      violet: Object.freeze({ stroke: '818CF8', fill: '1F223A', badge: 'A5B4FC', text: 'FFFFFF' }),
      neutral: Object.freeze({ stroke: '3B4457', fill: '181C24', badge: '94A3B8', text: 'FFFFFF' })
    }),
    coverBg: '0B0B0B',
    coverSurface: '141923',
    coverBorder: '263042',
    coverTitle: 'FFFFFF',
    coverBody: 'D1D8E3',
    coverMuted: '94A3B8',
    coverAccent: 'E60012',
    chartColors: ['3B82F6', 'E60012', '94A3B8', '34D399', 'F59E0B'],
    fontCjk: 'Microsoft YaHei',
    isDark: true,
    defaultStyle: Object.freeze({
      cornerStyle: 'sharp',
      headerStyle: 'executive',
      coverStyle: 'executive',
      cardStyle: 'outlined',
      density: 'balanced',
      footerRule: true,
      showPageNumber: true
    })
  })
});

export const PRESENTATION_THEME_ALIASES = Object.freeze({
  huawei: 'huawei-exec',
  'huawei-style': 'huawei-exec',
  'huawei-report': 'huawei-exec',
  'huawei-red': 'huawei-exec',
  'executive-red': 'huawei-exec',
  华为: 'huawei-exec',
  华为风格: 'huawei-exec',
  华为汇报: 'huawei-exec',
  'huawei-blue': 'huawei-cloud',
  'huawei-tech': 'huawei-cloud',
  harmonyos: 'huawei-cloud',
  华为蓝: 'huawei-cloud',
  华为云: 'huawei-cloud',
  华为科技蓝: 'huawei-cloud',
  鸿蒙风格: 'huawei-cloud',
  'huawei-dark': 'huawei-keynote',
  'huawei-launch': 'huawei-keynote',
  华为发布会: 'huawei-keynote',
  华为深色: 'huawei-keynote'
});

export const PRESENTATION_STYLE_OPTIONS = Object.freeze({
  cornerStyle: Object.freeze(['sharp', 'subtle', 'rounded']),
  headerStyle: Object.freeze(['bar', 'executive', 'band', 'minimal']),
  coverStyle: Object.freeze(['split', 'executive', 'band', 'minimal']),
  cardStyle: Object.freeze(['outlined', 'filled', 'top-accent', 'left-accent', 'flat']),
  density: Object.freeze(['balanced', 'compact', 'airy']),
  tableStyle: Object.freeze(['clean', 'executive', 'striped'])
});

export const DEFAULT_THEME = 'huawei-exec';

const fail = (detail) => {
  const error = new Error(`PRESENTATION_SPEC_INVALID:${detail}`);
  error.code = 'PRESENTATION_SPEC_INVALID';
  throw error;
};

const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const cleanText = (value, maxLength = 2000) => {
  if (value === undefined || value === null) return '';
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '').trim().slice(0, maxLength);
};

const cleanCalloutText = (value, maxLength = 240) => {
  if (plainObject(value)) {
    const title = cleanText(value.title ?? value.heading ?? value.label ?? value.badge, 100);
    const body = cleanText(value.body ?? value.text ?? value.detail ?? value.description, maxLength);
    return [title, body].filter(Boolean).join('：').slice(0, maxLength);
  }
  return cleanText(value, maxLength);
};

const cleanTakeawayText = (value, maxLength = 240) => {
  if (plainObject(value)) {
    const label = cleanText(value.label ?? value.badge ?? value.title ?? value.heading, 40);
    const body = cleanText(value.text ?? value.body ?? value.detail ?? value.description, maxLength);
    if (label && body) {
      const sep = /[:：]$/u.test(label) ? '' : '：';
      return `**${label}${sep}**${body}`.slice(0, maxLength);
    }
    return (body || label).slice(0, maxLength);
  }
  return cleanText(value, maxLength);
};

const cleanTableCellText = (value, maxLength = 420) => {
  if (value === undefined || value === null) return '';
  if (plainObject(value)) {
    const title = cleanText(value.title ?? value.heading ?? value.label ?? value.name, 100);
    const body = cleanText(value.text ?? value.body ?? value.detail ?? value.description, maxLength);
    const bullets = Array.isArray(value.bullets ?? value.items)
      ? (value.bullets ?? value.items)
        .slice(0, 6)
        .map((it) => cleanListItemText(it, 140))
        .filter(Boolean)
        .map((it) => `• ${it}`)
      : [];
    const lines = [
      ...(title ? [`**${title}**`] : []),
      ...(body ? [body] : []),
      ...bullets
    ];
    return lines.join('\n').slice(0, maxLength);
  }
  return String(value)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 8)
    .join('\n')
    .slice(0, maxLength);
};

const tableCellMaxLineUnits = (cellText) => {
  const lines = String(cellText ?? '').split('\n');
  return Math.max(0, ...lines.map((line) => visualUnits(stripRichMarks(line))));
};

const resolveTableStyle = (rawStyle, slideStyle, deckStyle) => {
  const pick = (v) => {
    const s = cleanText(v, 24).toLowerCase();
    return PRESENTATION_STYLE_OPTIONS.tableStyle.includes(s) ? s : '';
  };
  return pick(rawStyle) || pick(slideStyle) || pick(deckStyle?.tableStyle) || 'striped';
};

const cleanListItemText = (item, maxLength = 300) => {
  if (item === undefined || item === null) return '';
  if (plainObject(item)) {
    const heading = cleanText(item.title ?? item.heading ?? item.label ?? item.name, maxLength);
    const detail = cleanText(item.detail ?? item.body ?? item.description ?? item.text ?? item.note, maxLength);
    const nested = !detail && Array.isArray(item.bullets ?? item.items)
      ? (item.bullets ?? item.items)
        .map((entry) => (plainObject(entry) ? cleanListItemText(entry, maxLength) : cleanText(entry, maxLength)))
        .filter(Boolean)
        .join('；')
      : '';
    return [heading, detail || nested].filter(Boolean).join('：').slice(0, maxLength);
  }
  return cleanText(item, maxLength);
};

const splitInlineTextItems = (value, maxItems = 6, maxItemLength = 240) => {
  const raw = cleanText(value, maxItems * maxItemLength);
  if (!raw) return [];
  return raw
    .split(/\r?\n+/u)
    .map((line) => line.replace(/^\s*(?:[-*•·▪]|\d+[.)、])\s*/u, '').trim())
    .map((line) => cleanText(line, maxItemLength))
    .filter(Boolean)
    .slice(0, maxItems);
};

const cleanStringList = (value, maxItems = 12, maxItemLength = 300) => {
  if (!Array.isArray(value)) return [];
  return value.slice(0, maxItems).map((item) => cleanListItemText(item, maxItemLength)).filter(Boolean);
};

const firstNonEmptyStringList = (candidates, maxItems = 12, maxItemLength = 300) => {
  for (const candidate of candidates) {
    const list = cleanStringList(candidate, maxItems, maxItemLength);
    if (list.length > 0) return list;
  }
  return [];
};

const extractColumnLines = (col, maxItems = 6, maxItemLength = 220) => {
  if (!plainObject(col)) return [];
  const heading = cleanText(col.heading ?? col.title, 100);
  const bullets = firstNonEmptyStringList([col.bullets, col.items], maxItems, maxItemLength);
  const body = cleanText(col.body ?? col.text, maxItemLength);
  if (bullets.length > 0) {
    return bullets.map((b, idx) => (idx === 0 && heading ? `${heading}：${b}`.slice(0, maxItemLength) : b));
  }
  const combined = [heading, body].filter(Boolean).join('：').slice(0, maxItemLength);
  return combined ? [combined] : [];
};

const stripRichMarks = (text) => String(text ?? '').replace(/\*\*([^*]+)\*\*/gu, '$1');

const visualUnits = (text) => {
  let units = 0;
  for (const ch of stripRichMarks(text)) {
    units += ch.charCodeAt(0) > 0x2e80 ? 1.0 : 0.56;
  }
  return units;
};

const formatKickerText = (text) => {
  const s = String(text ?? '').trim();
  if (!s) return '';
  return /^[a-z0-9\s/·_-]+$/u.test(s) ? s.toUpperCase() : s;
};

const parseRichSegments = (text, { autoLeadIn = false } = {}) => {
  const raw = String(text ?? '');
  if (!raw.includes('**')) {
    if (autoLeadIn) {
      const m = /^([^：:\n]{2,22})([：:])\s*(.+)$/u.exec(raw);
      if (m && !/^https?$/iu.test(m[1].trim()) && visualUnits(m[1]) <= 14.5 && m[3].trim()) {
        return [
          { text: `${m[1]}${m[2]}`, bold: true, explicitBold: false },
          { text: m[2] === ':' ? ` ${m[3]}` : m[3], bold: false, explicitBold: false }
        ];
      }
    }
    return [{ text: raw, bold: false, explicitBold: false }];
  }
  const segments = [];
  const regex = /\*\*([^*]+)\*\*/gu;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: raw.slice(lastIndex, match.index), bold: false, explicitBold: false });
    }
    if (match[1]) {
      segments.push({ text: match[1], bold: true, explicitBold: true });
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < raw.length) {
    segments.push({ text: raw.slice(lastIndex), bold: false, explicitBold: false });
  }
  return segments.length > 0 ? segments : [{ text: raw, bold: false, explicitBold: false }];
};

const splitBulletHeading = (rawText) => {
  const s = String(rawText ?? '').trim();
  const boldPrefix = /^\*\*([^*\n]+)\*\*([：:])\s*([\s\S]+)$/u.exec(s);
  if (boldPrefix) {
    return { label: boldPrefix[1].trim(), explicitBold: true, body: boldPrefix[3].trim() };
  }
  const plainPrefix = /^([^：:\n]{2,18})([：:])\s*([\s\S]+)$/u.exec(s);
  if (plainPrefix && !/^https?$/iu.test(plainPrefix[1].trim()) && visualUnits(plainPrefix[1]) <= 12.5) {
    return { label: plainPrefix[1].trim(), explicitBold: false, body: plainPrefix[3].trim() };
  }
  return { label: '', explicitBold: false, body: s };
};

const ICON_BADGE_GLYPHS = Object.freeze({
  check: '✓',
  yes: '✓',
  ok: '✓',
  do: '✓',
  x: '✕',
  cross: '✕',
  no: '✕',
  dont: '✕',
  warn: '!',
  warning: '!',
  alert: '!',
  question: '?',
  qa: '?',
  info: 'i',
  star: '★',
  shield: '◆',
  lock: '◈',
  key: '◈',
  bolt: '▸',
  layers: '≡',
  database: '●',
  target: '◎',
  arrow: '→',
  code: '<>',
  git: 'Y'
});

const iconGlyphOf = (icon, fallback = '') => {
  const key = String(icon ?? '').trim().toLowerCase();
  if (!key) return fallback;
  return ICON_BADGE_GLYPHS[key] || (key.length <= 3 ? icon.trim() : fallback);
};

const escapeHtml = (value) => String(value ?? '')
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const renderRichInlineHtml = (text, opts = undefined) => parseRichSegments(text, opts)
  .map((seg, idx) => {
    if (!seg.bold) return escapeHtml(seg.text);
    const useAccent = Boolean((opts?.accentLeadIn && idx === 0) || (opts?.accentExplicitBold && seg.explicitBold));
    const cls = (opts?.accentExplicitBold && seg.explicitBold) ? 'lead-in emph' : 'lead-in';
    return `<strong class="${cls}"${useAccent ? ' style="color:var(--accent);"' : ''}>${escapeHtml(seg.text)}</strong>`;
  })
  .join('');

const renderRichTableCellHtml = (cellText, opts = undefined) => {
  const lines = String(cellText ?? '').split('\n').filter((line) => line.length > 0);
  if (lines.length <= 1) {
    return renderRichInlineHtml(lines[0] || '', { autoLeadIn: false, accentExplicitBold: opts?.accentExplicitBold });
  }
  return lines.map((line, idx) => {
    const isBullet = /^[•·▪-]\s+/u.test(line);
    const marginStyle = idx === lines.length - 1 ? '' : 'margin-bottom:2px;';
    const padStyle = isBullet ? 'padding-left:2px;' : '';
    return `<div style="${marginStyle}${padStyle}line-height:1.28;">${renderRichInlineHtml(line, { autoLeadIn: false, accentExplicitBold: opts?.accentExplicitBold })}</div>`;
  }).join('');
};

const hexCss = (hex) => `#${String(hex).replace(/^#/, '')}`;

const inToPx = (inches) => Math.round(inches * PX_PER_IN * 10) / 10;

const parseHexField = (value, fieldName) => {
  if (value === undefined || value === null || value === '') return undefined;
  const hex = normalizeHex(String(value));
  if (!hex) fail(`customTheme.${fieldName} must be a 6-digit hex color (got "${value}")`);
  return hex;
};

const cleanFontName = (value) => {
  if (typeof value !== 'string') return '';
  return cleanText(value.replace(/["';<>]/gu, ''), 64);
};

export function resolveTheme(themeId, customTheme = undefined) {
  let base;
  if (themeId) {
    const rawKey = String(themeId).trim().toLowerCase();
    const key = PRESENTATION_THEME_ALIASES[rawKey] || rawKey;
    if (!Object.prototype.hasOwnProperty.call(PRESENTATION_THEMES, key)) {
      fail(`unknown theme "${themeId}" (supported: ${Object.keys(PRESENTATION_THEMES).join(', ')})`);
    }
    base = PRESENTATION_THEMES[key];
  } else if (plainObject(customTheme)) {
    const hintedBg = parseHexField(customTheme.bg, 'bg');
    const hintedDark = typeof customTheme.isDark === 'boolean'
      ? customTheme.isDark
      : (hintedBg ? isDarkColor(hintedBg) : false);
    base = PRESENTATION_THEMES[hintedDark ? 'dark-tech' : 'light-exec'];
  } else {
    base = PRESENTATION_THEMES[DEFAULT_THEME];
  }

  if (customTheme === undefined || customTheme === null) {
    return Object.freeze({
      ...base,
      fontCjk: base.fontCjk || FONT_SANS_CJK,
      fontLatin: base.fontLatin || FONT_SANS_LATIN
    });
  }
  if (!plainObject(customTheme)) fail('deck.customTheme must be an object');

  const bg = parseHexField(customTheme.bg, 'bg') || base.bg;
  const isDark = typeof customTheme.isDark === 'boolean'
    ? customTheme.isDark
    : (customTheme.bg !== undefined ? isDarkColor(bg) : base.isDark);
  const bgChanged = bg !== base.bg;

  const accent = parseHexField(customTheme.accent, 'accent') || base.accent;
  const accentSecondary = parseHexField(customTheme.accentSecondary, 'accentSecondary')
    || (customTheme.accent ? (isDark ? mixHex(accent, 'A78BFA', 0.4) : mixHex(accent, '1F2937', 0.55)) : base.accentSecondary);
  const accentSoft = parseHexField(customTheme.accentSoft, 'accentSoft')
    || (customTheme.accent || bgChanged
      ? (isDark ? mixHex(bg, accent, 0.22) : mixHex('FFFFFF', accent, 0.10))
      : base.accentSoft);

  const surface = parseHexField(customTheme.surface, 'surface')
    || (bgChanged ? (isDark ? mixHex(bg, 'FFFFFF', 0.08) : (bg === 'FFFFFF' ? 'F7F8FA' : 'FFFFFF')) : base.surface);
  const surfaceAlt = parseHexField(customTheme.surfaceAlt, 'surfaceAlt')
    || (bgChanged ? (isDark ? mixHex(surface, 'FFFFFF', 0.06) : mixHex(surface, '0F172A', 0.04)) : base.surfaceAlt);
  const border = parseHexField(customTheme.border, 'border')
    || (bgChanged ? (isDark ? mixHex(bg, 'FFFFFF', 0.20) : mixHex(bg, '0F172A', 0.16)) : base.border);

  const title = parseHexField(customTheme.title, 'title')
    || (bgChanged ? (isDark ? 'F8FAFC' : '111827') : base.title);
  const body = parseHexField(customTheme.body, 'body')
    || (bgChanged ? (isDark ? 'CBD5E1' : '374151') : base.body);
  const muted = parseHexField(customTheme.muted, 'muted')
    || (bgChanged ? mixHex(body, bg, 0.36) : base.muted);

  let chartColors = base.chartColors;
  if (Array.isArray(customTheme.chartColors) && customTheme.chartColors.length > 0) {
    chartColors = customTheme.chartColors.slice(0, 6).map((c, idx) => parseHexField(c, `chartColors[${idx}]`)).filter(Boolean);
    if (chartColors.length === 0) chartColors = [accent, accentSecondary];
  } else if (customTheme.accent) {
    chartColors = [accent, accentSecondary, ...(isDark ? ['34D399', 'FBBF24', 'A78BFA'] : ['0F766E', 'D97706', '475569'])];
  }

  const coverBg = parseHexField(customTheme.coverBg, 'coverBg') || (!bgChanged ? base.coverBg : undefined);
  const coverIsDark = coverBg ? isDarkColor(coverBg) : isDark;
  const coverSurface = parseHexField(customTheme.coverSurface, 'coverSurface')
    || (coverBg ? (coverIsDark ? mixHex(coverBg, 'FFFFFF', 0.08) : mixHex(coverBg, '000000', 0.04)) : base.coverSurface);
  const coverBorder = parseHexField(customTheme.coverBorder, 'coverBorder')
    || (coverBg ? (coverIsDark ? mixHex(coverBg, 'FFFFFF', 0.20) : mixHex(coverBg, '000000', 0.14)) : base.coverBorder);
  const coverTitle = parseHexField(customTheme.coverTitle, 'coverTitle')
    || (coverBg ? (coverIsDark ? 'FFFFFF' : '111827') : base.coverTitle);
  const coverBody = parseHexField(customTheme.coverBody, 'coverBody')
    || (coverBg ? (coverIsDark ? 'E5E7EB' : '374151') : base.coverBody);
  const coverMuted = parseHexField(customTheme.coverMuted, 'coverMuted')
    || (coverBg ? (coverIsDark ? '9CA3AF' : '6B7280') : base.coverMuted);
  const coverAccent = parseHexField(customTheme.coverAccent, 'coverAccent')
    || (coverBg ? (contrastRatio(accent, coverBg) < 3.0 ? (coverIsDark ? mixHex(accent, 'FFFFFF', 0.35) : mixHex(accent, '000000', 0.25)) : accent) : base.coverAccent);

  const fontCjk = cleanFontName(customTheme.fontCjk) || base.fontCjk || FONT_SANS_CJK;
  const fontLatin = cleanFontName(customTheme.fontLatin) || base.fontLatin || FONT_SANS_LATIN;

  const tableHeaderBg = parseHexField(customTheme.tableHeaderBg, 'tableHeaderBg') || (!bgChanged ? base.tableHeaderBg : undefined);
  const diagramEdgeColor = parseHexField(customTheme.diagramEdgeColor, 'diagramEdgeColor') || (!bgChanged ? base.diagramEdgeColor : undefined);
  const slideTitle = parseHexField(customTheme.slideTitle, 'slideTitle') || (!bgChanged ? base.slideTitle : undefined);
  const ruleColor = parseHexField(customTheme.ruleColor, 'ruleColor') || (!bgChanged ? base.ruleColor : undefined);
  const huaweiClean = typeof customTheme.huaweiClean === 'boolean' ? customTheme.huaweiClean : (!bgChanged && Boolean(base.huaweiClean));

  return Object.freeze({
    id: cleanText(customTheme.id, 48) || (themeId ? `${base.id}-custom` : 'custom'),
    name: cleanText(customTheme.name, 80) || `${base.name} (自定义)`,
    ...(huaweiClean ? { huaweiClean: true } : {}),
    bg,
    surface,
    surfaceAlt,
    border,
    ...(ruleColor ? { ruleColor } : {}),
    ...(slideTitle ? { slideTitle } : {}),
    title,
    body,
    muted,
    accent,
    accentSecondary,
    accentSoft,
    ...(tableHeaderBg ? { tableHeaderBg } : {}),
    ...(diagramEdgeColor ? { diagramEdgeColor } : {}),
    ...(!bgChanged && base.corporateCycle ? { corporateCycle: base.corporateCycle } : {}),
    ...(!bgChanged && base.diagramTones ? { diagramTones: base.diagramTones } : {}),
    chartColors: Object.freeze(chartColors),
    isDark,
    ...(coverBg ? { coverBg, coverSurface, coverBorder, coverTitle, coverBody, coverMuted, coverAccent } : {}),
    ...(base.defaultStyle ? { defaultStyle: base.defaultStyle } : {}),
    fontCjk,
    fontLatin
  });
}

export function resolveDeckStyle(rawStyle, theme) {
  if (rawStyle !== undefined && rawStyle !== null && !plainObject(rawStyle)) {
    fail('deck.style must be an object');
  }
  const src = rawStyle || {};
  const defaults = theme?.defaultStyle || {};
  const pickEnum = (key, fallback) => {
    const val = src[key];
    if (val === undefined || val === null || val === '') return fallback;
    const normalized = String(val).trim().toLowerCase();
    if (!PRESENTATION_STYLE_OPTIONS[key].includes(normalized)) {
      fail(`deck.style.${key} "${val}" is unsupported (supported: ${PRESENTATION_STYLE_OPTIONS[key].join(', ')})`);
    }
    return normalized;
  };
  const headerStyle = pickEnum('headerStyle', defaults.headerStyle || 'bar');
  const cornerStyle = pickEnum('cornerStyle', defaults.cornerStyle || 'rounded');
  const coverStyle = pickEnum('coverStyle', defaults.coverStyle || (theme?.coverBg ? 'executive' : 'split'));
  const cardStyle = pickEnum('cardStyle', defaults.cardStyle || 'outlined');
  const density = pickEnum('density', defaults.density || 'balanced');
  const tableStyle = pickEnum('tableStyle', defaults.tableStyle || 'striped');
  const footerRule = typeof src.footerRule === 'boolean'
    ? src.footerRule
    : (typeof defaults.footerRule === 'boolean' ? defaults.footerRule : headerStyle === 'executive');
  const showPageNumber = typeof src.showPageNumber === 'boolean'
    ? src.showPageNumber
    : (typeof defaults.showPageNumber === 'boolean' ? defaults.showPageNumber : true);

  return Object.freeze({
    cornerStyle,
    headerStyle,
    coverStyle,
    cardStyle,
    density,
    tableStyle,
    footerRule,
    showPageNumber
  });
}

const hasNonEmptyArray = (value) => Array.isArray(value) && value.length > 0;

const normalizeLayoutToken = (value) => {
  const token = cleanText(value, 32).toLowerCase();
  if (!token) return '';
  if (LAYOUT_SET.has(token)) return token;
  if (Object.prototype.hasOwnProperty.call(PRESENTATION_LAYOUT_ALIASES, token)) {
    return PRESENTATION_LAYOUT_ALIASES[token];
  }
  const hyphenated = token.replace(/[\s_]+/gu, '-');
  if (LAYOUT_SET.has(hyphenated)) return hyphenated;
  if (Object.prototype.hasOwnProperty.call(PRESENTATION_LAYOUT_ALIASES, hyphenated)) {
    return PRESENTATION_LAYOUT_ALIASES[hyphenated];
  }
  return '';
};

export function inferSlideLayout(rawSlide, index = 0) {
  if (!plainObject(rawSlide)) return index === 0 ? 'cover' : 'bullets';
  if (hasNonEmptyArray(rawSlide.zones)) return 'composite';
  if (hasNonEmptyArray(rawSlide.layers)) return 'architecture';
  if (hasNonEmptyArray(rawSlide.stages) || hasNonEmptyArray(rawSlide.domains)) return 'topology';
  if (hasNonEmptyArray(rawSlide.elements) || hasNonEmptyArray(rawSlide.shapes)) return 'freeform';
  if (hasNonEmptyArray(rawSlide.nodes)) return 'flowchart';
  if (hasNonEmptyArray(rawSlide.actors) || hasNonEmptyArray(rawSlide.messages)) return 'sequence';
  if (cleanText(rawSlide.svg, 64)) return 'diagram';
  if (plainObject(rawSlide.chart)) return 'chart';
  if (hasNonEmptyArray(rawSlide.phases) || hasNonEmptyArray(rawSlide.tracks)) return 'roadmap';
  if (hasNonEmptyArray(rawSlide.quadrants) || plainObject(rawSlide.quadrants)) return 'matrix';
  if (hasNonEmptyArray(rawSlide.pillars)) return 'executive-summary';
  if (hasNonEmptyArray(rawSlide.columns) || hasNonEmptyArray(rawSlide.rows)) return 'table';
  if (hasNonEmptyArray(rawSlide.pairs)) return 'comparison';
  if (hasNonEmptyArray(rawSlide.metrics)) return 'metrics';
  if (plainObject(rawSlide.left) && plainObject(rawSlide.right)) return 'two-column';
  if (hasNonEmptyArray(rawSlide.cards)) return 'cards';
  if (hasNonEmptyArray(rawSlide.steps)) return 'flow';
  if (hasNonEmptyArray(rawSlide.sources)) return 'sources';
  if (hasNonEmptyArray(rawSlide.takeaways) || plainObject(rawSlide.highlight) || cleanText(rawSlide.cta, 240)) {
    return 'summary';
  }
  if (hasNonEmptyArray(rawSlide.items)) {
    const looksLikeQa = rawSlide.items.some(
      (item) => plainObject(item) && Boolean(cleanText(item.question ?? item.q, 120) || cleanText(item.answer ?? item.a, 220))
    );
    return looksLikeQa ? 'qa-grid' : 'agenda';
  }
  if (cleanText(rawSlide.number, 16) && index > 0) return 'section';
  if (
    hasNonEmptyArray(rawSlide.bullets)
    || hasNonEmptyArray(rawSlide.insights)
    || cleanText(rawSlide.body ?? rawSlide.summary ?? rawSlide.lead, 500)
    || cleanText(rawSlide.takeaway, 220)
  ) {
    return 'bullets';
  }
  return index === 0 ? 'cover' : 'section';
}

function resolveSlideLayout(rawSlide, index, label) {
  const explicitLayout = cleanText(rawSlide.layout, 32);
  if (explicitLayout) {
    const resolved = normalizeLayoutToken(explicitLayout);
    if (!resolved) {
      fail(`${label}.layout "${explicitLayout.toLowerCase()}" is unsupported (supported: ${PRESENTATION_LAYOUTS.join(', ')})`);
    }
    // Backward compatibility: layout="matrix" with columns/rows (no quadrants) maps cleanly to table.
    if (resolved === 'matrix' && !hasNonEmptyArray(rawSlide.quadrants) && !plainObject(rawSlide.quadrants) && (hasNonEmptyArray(rawSlide.columns) || hasNonEmptyArray(rawSlide.rows))) {
      return 'table';
    }
    // Preserve layout="canvas" + zones[] -> composite, while routing layout="canvas" + elements[]/shapes[] -> freeform.
    if (resolved === 'composite' && !hasNonEmptyArray(rawSlide.zones) && (hasNonEmptyArray(rawSlide.elements) || hasNonEmptyArray(rawSlide.shapes))) {
      return 'freeform';
    }
    return resolved;
  }
  for (const aliasKey of ['type', 'kind', 'template', 'slideType']) {
    const aliasValue = cleanText(rawSlide[aliasKey], 32);
    if (!aliasValue) continue;
    const resolved = normalizeLayoutToken(aliasValue);
    if (resolved) {
      if (resolved === 'matrix' && !hasNonEmptyArray(rawSlide.quadrants) && !plainObject(rawSlide.quadrants) && (hasNonEmptyArray(rawSlide.columns) || hasNonEmptyArray(rawSlide.rows))) {
        return 'table';
      }
      if (resolved === 'composite' && !hasNonEmptyArray(rawSlide.zones) && (hasNonEmptyArray(rawSlide.elements) || hasNonEmptyArray(rawSlide.shapes))) {
        return 'freeform';
      }
      return resolved;
    }
  }
  return inferSlideLayout(rawSlide, index);
}

const normalizeArchitectureBody = (rawSlide, label) => {
  const parseArchNode = (node, defaultId) => {
    if (typeof node === 'string') {
      const nodeLabel = cleanText(node, 64);
      if (!nodeLabel) return null;
      return { id: defaultId, label: nodeLabel, detail: '', tag: '', status: '', kind: 'service', tone: '', emphasis: false };
    }
    if (!plainObject(node)) return null;
    const nodeLabel = cleanText(node.label ?? node.title ?? node.name, 64);
    if (!nodeLabel) return null;
    return {
      id: cleanText(node.id, 48) || defaultId,
      label: nodeLabel,
      detail: cleanText(node.detail ?? node.description ?? node.subtitle ?? node.role, 100),
      tag: cleanText(node.tag ?? node.badge, 24),
      status: cleanText(node.status ?? node.state ?? node.phase, 16),
      kind: cleanText(node.kind ?? node.shape ?? node.type ?? 'service', 24).toLowerCase(),
      tone: cleanText(node.tone, 24).toLowerCase(),
      emphasis: Boolean(node.emphasis)
    };
  };

  const parseArchSidebar = (rawSb, defaultId, itemPrefix) => {
    if (!plainObject(rawSb)) return null;
    const sbTitle = cleanText(rawSb.title ?? rawSb.label ?? rawSb.name, 64);
    const rawSbItems = Array.isArray(rawSb.items) && rawSb.items.length > 0
      ? rawSb.items
      : rawSb.nodes;
    const sbItems = Array.isArray(rawSbItems) ? rawSbItems.slice(0, 6).map((item, idx) => {
      if (typeof item === 'string') {
        const itemLabel = cleanText(item, 60);
        return itemLabel ? { id: `${itemPrefix}_${idx + 1}`, label: itemLabel, detail: '', kind: '', tone: '', emphasis: false } : null;
      }
      if (!plainObject(item)) return null;
      const itemLabel = cleanText(item.label ?? item.title ?? item.name, 60);
      if (!itemLabel) return null;
      return {
        id: cleanText(item.id, 48) || `${itemPrefix}_${idx + 1}`,
        label: itemLabel,
        detail: cleanText(item.detail ?? item.description ?? item.subtitle ?? item.role, 80),
        kind: cleanText(item.kind ?? item.shape ?? item.type, 24).toLowerCase(),
        tone: cleanText(item.tone, 24).toLowerCase(),
        emphasis: Boolean(item.emphasis)
      };
    }).filter(Boolean) : [];
    if (!sbTitle || sbItems.length === 0) return null;
    return {
      id: cleanText(rawSb.id, 48) || defaultId,
      title: sbTitle,
      tone: cleanText(rawSb.tone, 24).toLowerCase(),
      items: sbItems
    };
  };

  const layers = Array.isArray(rawSlide.layers) ? rawSlide.layers.slice(0, MAX_ARCHITECTURE_LAYERS).map((layer, layerIdx) => {
    if (!plainObject(layer)) return null;
    const layerTitle = cleanText(layer.title ?? layer.name ?? layer.label, 80);
    if (!layerTitle) return null;
    const rawGroups = Array.isArray(layer.groups) && layer.groups.length > 0
      ? layer.groups
      : (Array.isArray(layer.domains) ? layer.domains : []);
    const groups = rawGroups.slice(0, 5).map((group, groupIdx) => {
      if (!plainObject(group)) return null;
      const groupTitle = cleanText(group.title ?? group.name ?? group.label, 48);
      if (!groupTitle) return null;
      const rawGroupNodes = Array.isArray(group.nodes) && group.nodes.length > 0
        ? group.nodes
        : group.items;
      const groupNodes = Array.isArray(rawGroupNodes)
        ? rawGroupNodes.slice(0, 8).map((node, nodeIdx) => parseArchNode(node, `l${layerIdx + 1}_g${groupIdx + 1}_n${nodeIdx + 1}`)).filter(Boolean)
        : [];
      if (groupNodes.length === 0) return null;
      const weight = Number(group.weight);
      const columns = Number(group.columns);
      return {
        id: cleanText(group.id, 48) || `l${layerIdx + 1}_g${groupIdx + 1}`,
        title: groupTitle,
        badge: cleanText(group.badge ?? group.tag, 20),
        tone: cleanText(group.tone, 24).toLowerCase(),
        emphasis: Boolean(group.emphasis),
        ...(Number.isFinite(weight) && weight > 0 ? { weight: Math.min(4, Math.max(0.4, weight)) } : {}),
        ...(Number.isInteger(columns) && columns >= 1 && columns <= 4 ? { columns } : {}),
        nodes: groupNodes
      };
    }).filter(Boolean);

    const nodes = groups.length > 0
      ? groups.flatMap((g) => g.nodes)
      : (Array.isArray(layer.nodes)
        ? layer.nodes.slice(0, 8).map((node, nodeIdx) => parseArchNode(node, `l${layerIdx + 1}_n${nodeIdx + 1}`)).filter(Boolean)
        : []);
    if (nodes.length === 0 && groups.length === 0) return null;
    const weight = Number(layer.weight);
    const columns = Number(layer.columns);
    return {
      id: cleanText(layer.id, 48) || `layer_${layerIdx + 1}`,
      title: layerTitle,
      subtitle: cleanText(layer.subtitle ?? layer.description ?? layer.role, 60),
      badge: cleanText(layer.badge, 28),
      tone: cleanText(layer.tone, 24).toLowerCase(),
      ...(Number.isFinite(weight) && weight > 0 ? { weight: Math.min(3.5, Math.max(0.5, weight)) } : {}),
      ...(Number.isInteger(columns) && columns >= 1 && columns <= 6 ? { columns } : {}),
      groups,
      nodes
    };
  }).filter(Boolean) : [];
  if (layers.length < 2) fail(`${label}.layers requires 2 to ${MAX_ARCHITECTURE_LAYERS} non-empty layers for architecture layout`);

  const leftSidebar = parseArchSidebar(rawSlide.leftSidebar, 'left_sidebar', 'lsb');
  const sidebar = parseArchSidebar(rawSlide.sidebar ?? rawSlide.rightSidebar, 'sidebar', 'sb');
  const legend = Array.isArray(rawSlide.legend) ? rawSlide.legend.slice(0, 6).map((item) => {
    if (typeof item === 'string') {
      const text = cleanText(item, 32);
      return text ? { label: text, tone: 'accent', style: 'solid' } : null;
    }
    if (!plainObject(item)) return null;
    const text = cleanText(item.label ?? item.title ?? item.name, 32);
    if (!text) return null;
    const rawStyle = cleanText(item.style ?? item.type ?? 'solid', 16).toLowerCase();
    return {
      label: text,
      tone: cleanText(item.tone, 24).toLowerCase() || 'accent',
      style: rawStyle === 'dashed' || rawStyle === 'async' || item.dashed === true ? 'dashed' : 'solid'
    };
  }).filter(Boolean) : [];

  const rawFlowDir = cleanText(rawSlide.flowDirection, 16).toLowerCase();
  const flowDirection = ['down', 'up', 'bidirectional', 'none'].includes(rawFlowDir) ? rawFlowDir : 'down';

  const edges = Array.isArray(rawSlide.edges) ? rawSlide.edges.slice(0, 18).map((edge) => {
    if (!plainObject(edge)) return null;
    const from = cleanText(edge.from, 48);
    const to = cleanText(edge.to, 48);
    if (!from || !to) return null;
    const rawStyle = cleanText(edge.style ?? edge.type ?? 'solid', 16).toLowerCase();
    return {
      from,
      to,
      label: cleanText(edge.label ?? edge.text ?? edge.detail ?? edge.note, 40),
      style: (rawStyle === 'dashed' || rawStyle === 'async' || edge.dashed === true) ? 'dashed' : 'solid',
      tone: cleanText(edge.tone, 24).toLowerCase(),
      bidirectional: Boolean(edge.bidirectional)
    };
  }).filter(Boolean) : [];

  return { layers, leftSidebar, sidebar, legend, flowDirection, edges };
};

const normalizeTopologyBody = (rawSlide, label) => {
  const rawStages = Array.isArray(rawSlide.stages) && rawSlide.stages.length > 0
    ? rawSlide.stages
    : (Array.isArray(rawSlide.domains) && rawSlide.domains.length > 0
      ? rawSlide.domains
      : (Array.isArray(rawSlide.zones) ? rawSlide.zones : []));
  const parseTopoNode = (node, defaultId) => {
    if (typeof node === 'string') {
      const lbl = cleanText(node, 72);
      return lbl ? { id: defaultId, label: lbl, detail: '', bullets: [], badge: '', status: '', kind: 'service', tone: '', emphasis: false } : null;
    }
    if (!plainObject(node)) return null;
    const lbl = cleanText(node.label ?? node.title ?? node.name, 72);
    if (!lbl) return null;
    return {
      id: cleanText(node.id, 48) || defaultId,
      label: lbl,
      detail: cleanText(node.detail ?? node.subtitle ?? node.description ?? node.role, 120),
      bullets: firstNonEmptyStringList([node.bullets, node.items, node.points], 4, 110),
      badge: cleanText(node.badge ?? node.tag, 24),
      status: cleanText(node.status ?? node.state ?? node.phase, 18),
      kind: cleanText(node.kind ?? node.shape ?? node.type ?? 'service', 24).toLowerCase(),
      tone: cleanText(node.tone, 24).toLowerCase(),
      emphasis: Boolean(node.emphasis)
    };
  };
  const stages = rawStages.slice(0, 5).map((st, sIdx) => {
    if (!plainObject(st)) return null;
    const stTitle = cleanText(st.title ?? st.name ?? st.label, 64);
    if (!stTitle) return null;
    const rawNodes = Array.isArray(st.nodes) && st.nodes.length > 0 ? st.nodes : (Array.isArray(st.items) ? st.items : []);
    const nodes = rawNodes.slice(0, 8).map((n, nIdx) => parseTopoNode(n, `s${sIdx + 1}_n${nIdx + 1}`)).filter(Boolean);
    if (nodes.length === 0) return null;
    const weight = Number(st.weight);
    const columns = Number(st.columns);
    const rawInternalFlow = cleanText(st.internalFlow ?? st.flow, 16).toLowerCase();
    const internalFlow = ['down', 'vertical'].includes(rawInternalFlow)
      ? 'down'
      : (rawInternalFlow === 'right' || rawInternalFlow === 'horizontal' ? 'right' : '');
    return {
      id: cleanText(st.id, 48) || `stage_${sIdx + 1}`,
      badge: cleanText(st.badge ?? st.tag, 20),
      title: stTitle,
      subtitle: cleanText(st.subtitle ?? st.description ?? st.role, 80),
      tone: cleanText(st.tone, 24).toLowerCase(),
      borderStyle: cleanText(st.borderStyle, 12).toLowerCase() === 'solid' ? 'solid' : 'dashed',
      ...(internalFlow ? { internalFlow } : {}),
      ...(Number.isFinite(weight) && weight > 0 ? { weight: Math.min(3.5, Math.max(0.5, weight)) } : {}),
      ...(Number.isInteger(columns) && columns >= 1 && columns <= 3 ? { columns } : {}),
      nodes
    };
  }).filter(Boolean);
  if (stages.length < 2) fail(`${label}.stages requires 2 to 5 horizontal domain stages for topology layout`);

  const rawBottom = rawSlide.bottomBar ?? rawSlide.bottomLayer ?? rawSlide.crossCutting;
  let bottomBar = null;
  if (plainObject(rawBottom)) {
    const bTitle = cleanText(rawBottom.title ?? rawBottom.name ?? rawBottom.label, 90);
    const bNodes = Array.isArray(rawBottom.nodes ?? rawBottom.items)
      ? (rawBottom.nodes ?? rawBottom.items).slice(0, 6).map((n, i) => parseTopoNode(n, `bb_n${i + 1}`)).filter(Boolean)
      : [];
    if (bTitle || bNodes.length > 0) {
      bottomBar = {
        id: cleanText(rawBottom.id, 48) || 'bottom_bar',
        badge: cleanText(rawBottom.badge ?? rawBottom.tag, 20),
        title: bTitle || '横贯底座层',
        detail: cleanText(rawBottom.detail ?? rawBottom.subtitle ?? rawBottom.description, 160),
        tone: cleanText(rawBottom.tone, 24).toLowerCase() || 'secondary',
        borderStyle: cleanText(rawBottom.borderStyle, 12).toLowerCase() === 'dashed' ? 'dashed' : 'solid',
        nodes: bNodes
      };
    }
  }

  const legend = Array.isArray(rawSlide.legend) ? rawSlide.legend.slice(0, 6).map((item) => {
    if (typeof item === 'string') {
      const text = cleanText(item, 36);
      return text ? { label: text, tone: 'neutral', style: 'baseline' } : null;
    }
    if (!plainObject(item)) return null;
    const text = cleanText(item.label ?? item.title ?? item.name, 36);
    if (!text) return null;
    const rawStyle = cleanText(item.style ?? item.type ?? 'solid', 16).toLowerCase();
    const style = ['dashed', 'emphasis', 'evolution', 'baseline', 'solid'].includes(rawStyle)
      ? rawStyle
      : (item.dashed ? 'dashed' : 'solid');
    return {
      label: text,
      tone: cleanText(item.tone, 24).toLowerCase(),
      style
    };
  }).filter(Boolean) : [];

  const edges = Array.isArray(rawSlide.edges) ? rawSlide.edges.slice(0, 18).map((edge) => {
    if (!plainObject(edge)) return null;
    const from = cleanText(edge.from, 48);
    const to = cleanText(edge.to, 48);
    if (!from || !to) return null;
    const rawStyle = cleanText(edge.style ?? edge.type ?? 'solid', 16).toLowerCase();
    return {
      from,
      to,
      label: cleanText(edge.label ?? edge.text ?? edge.detail ?? edge.note, 40),
      style: (rawStyle === 'dashed' || rawStyle === 'async' || edge.dashed === true) ? 'dashed' : 'solid',
      tone: cleanText(edge.tone, 24).toLowerCase(),
      bidirectional: Boolean(edge.bidirectional)
    };
  }).filter(Boolean) : [];

  return { stages, bottomBar, legend, edges };
};

const normalizeFlowchartBody = (rawSlide, label) => {
  const direction = cleanText(rawSlide.direction || 'LR', 8).toUpperCase() === 'TB' ? 'TB' : 'LR';
  const lanes = cleanStringList(rawSlide.lanes, 4, 40);
  const validKinds = new Set(['start', 'end', 'process', 'decision', 'io', 'data']);
  const nodes = Array.isArray(rawSlide.nodes) ? rawSlide.nodes.slice(0, 12).map((node, idx) => {
    if (!plainObject(node)) return null;
    const id = cleanText(node.id, 48) || `n${idx + 1}`;
    const nodeLabel = cleanText(node.label ?? node.title ?? node.name, 64);
    if (!nodeLabel) return null;
    const rawKind = cleanText(node.kind ?? node.shape ?? node.type ?? 'process', 20).toLowerCase();
    const group = cleanText(node.group ?? node.stage ?? node.domain ?? node.phase, 48);
    return {
      id,
      label: nodeLabel,
      detail: cleanText(node.detail ?? node.description ?? node.subtitle, 90),
      kind: validKinds.has(rawKind) ? rawKind : 'process',
      lane: cleanText(node.lane, 40),
      ...(group ? { group } : {}),
      tone: cleanText(node.tone, 24).toLowerCase(),
      emphasis: Boolean(node.emphasis)
    };
  }).filter(Boolean) : [];
  if (nodes.length < 2) fail(`${label}.nodes requires 2 to 12 nodes for flowchart layout`);

  const rawGroups = Array.isArray(rawSlide.groups) && rawSlide.groups.length > 0
    ? rawSlide.groups
    : (Array.isArray(rawSlide.stages) && rawSlide.stages.length > 0
      ? rawSlide.stages
      : (Array.isArray(rawSlide.phases) ? rawSlide.phases : []));
  const nodeIdSet = new Set(nodes.map((n) => n.id));
  const groups = [];
  const seenGroupTitles = new Set();
  for (let gi = 0; gi < rawGroups.length && groups.length < 6; gi += 1) {
    const g = rawGroups[gi];
    if (!plainObject(g)) continue;
    const gTitle = cleanText(g.title ?? g.label ?? g.name, 48);
    if (!gTitle) continue;
    const explicitNodeIds = Array.isArray(g.nodes ?? g.nodeIds ?? g.members)
      ? (g.nodes ?? g.nodeIds ?? g.members)
        .map((item) => (typeof item === 'string' ? cleanText(item, 48) : cleanText(item?.id, 48)))
        .filter((nid) => nid && nodeIdSet.has(nid))
      : [];
    const matchingNodeIds = explicitNodeIds.length > 0
      ? explicitNodeIds
      : nodes.filter((n) => n.group && n.group === gTitle).map((n) => n.id);
    if (matchingNodeIds.length === 0) continue;
    seenGroupTitles.add(gTitle);
    groups.push({
      id: cleanText(g.id, 48) || `fg_${groups.length + 1}`,
      title: gTitle,
      badge: cleanText(g.badge ?? g.tag, 20),
      tone: cleanText(g.tone, 24).toLowerCase(),
      borderStyle: cleanText(g.borderStyle, 12).toLowerCase() === 'solid' ? 'solid' : 'dashed',
      nodes: [...new Set(matchingNodeIds)]
    });
  }
  const autoGroupMap = new Map();
  for (const n of nodes) {
    if (!n.group || seenGroupTitles.has(n.group)) continue;
    if (!autoGroupMap.has(n.group)) autoGroupMap.set(n.group, []);
    autoGroupMap.get(n.group).push(n.id);
  }
  for (const [gTitle, memberIds] of autoGroupMap.entries()) {
    if (groups.length >= 6) break;
    groups.push({
      id: `fg_${groups.length + 1}`,
      title: gTitle,
      badge: '',
      tone: '',
      borderStyle: 'dashed',
      nodes: memberIds
    });
  }

  const validConditions = new Set(['yes', 'no', 'loop', 'default']);
  const edges = Array.isArray(rawSlide.edges) ? rawSlide.edges.slice(0, 18).map((edge) => {
    if (!plainObject(edge)) return null;
    const from = cleanText(edge.from, 48);
    const to = cleanText(edge.to, 48);
    if (!from || !to) return null;
    const rawCond = cleanText(edge.condition || 'default', 16).toLowerCase();
    return {
      from,
      to,
      label: cleanText(edge.label ?? edge.text, 36),
      condition: validConditions.has(rawCond) ? rawCond : 'default',
      style: cleanText(edge.style || 'solid', 16).toLowerCase() === 'dashed' ? 'dashed' : 'solid',
      tone: cleanText(edge.tone, 24).toLowerCase(),
      bidirectional: Boolean(edge.bidirectional)
    };
  }).filter(Boolean) : [];
  if (edges.length < 1) fail(`${label}.edges requires at least 1 edge for flowchart layout`);
  return { direction, lanes, ...(groups.length ? { groups } : {}), nodes, edges };
};

const normalizeSequenceBody = (rawSlide, label) => {
  const actors = Array.isArray(rawSlide.actors) ? rawSlide.actors.slice(0, 6).map((actor, idx) => {
    if (typeof actor === 'string') {
      const text = cleanText(actor, 48);
      return text ? { id: `a${idx + 1}`, label: text, detail: '', tone: '', emphasis: false } : null;
    }
    if (!plainObject(actor)) return null;
    const id = cleanText(actor.id, 48) || `a${idx + 1}`;
    const actorLabel = cleanText(actor.label ?? actor.name ?? actor.title, 48);
    if (!actorLabel) return null;
    const group = cleanText(actor.group ?? actor.domain ?? actor.subsystem, 48);
    return {
      id,
      label: actorLabel,
      detail: cleanText(actor.detail ?? actor.role ?? actor.description ?? actor.subtitle, 60),
      ...(group ? { group } : {}),
      tone: cleanText(actor.tone, 24).toLowerCase(),
      emphasis: Boolean(actor.emphasis)
    };
  }).filter(Boolean) : [];
  if (actors.length < 2) fail(`${label}.actors requires 2 to 6 actors for sequence layout`);

  const actorIdByAlias = new Map();
  for (const actor of actors) {
    actorIdByAlias.set(actor.id, actor.id);
    if (!actorIdByAlias.has(actor.label)) actorIdByAlias.set(actor.label, actor.id);
  }

  const rawActorGroups = Array.isArray(rawSlide.actorGroups) && rawSlide.actorGroups.length > 0
    ? rawSlide.actorGroups
    : (Array.isArray(rawSlide.groups) && rawSlide.groups.length > 0
      ? rawSlide.groups
      : (Array.isArray(rawSlide.domains) ? rawSlide.domains : []));
  const actorGroups = [];
  const seenActorGroupTitles = new Set();
  for (let gi = 0; gi < rawActorGroups.length && actorGroups.length < 4; gi += 1) {
    const g = rawActorGroups[gi];
    if (!plainObject(g)) continue;
    const gTitle = cleanText(g.title ?? g.label ?? g.name, 48);
    if (!gTitle) continue;
    const rawMembers = Array.isArray(g.actors ?? g.members ?? g.nodes) ? (g.actors ?? g.members ?? g.nodes) : [];
    const memberIds = rawMembers
      .map((item) => {
        const key = typeof item === 'string' ? cleanText(item, 48) : cleanText(item?.id ?? item?.label, 48);
        return actorIdByAlias.get(key) ?? '';
      })
      .filter(Boolean);
    const resolvedIds = memberIds.length > 0
      ? memberIds
      : actors.filter((a) => a.group && a.group === gTitle).map((a) => a.id);
    if (resolvedIds.length === 0) continue;
    seenActorGroupTitles.add(gTitle);
    actorGroups.push({
      id: cleanText(g.id, 48) || `ag_${actorGroups.length + 1}`,
      title: gTitle,
      badge: cleanText(g.badge ?? g.tag, 20),
      tone: cleanText(g.tone, 24).toLowerCase(),
      borderStyle: cleanText(g.borderStyle, 12).toLowerCase() === 'solid' ? 'solid' : 'dashed',
      actors: [...new Set(resolvedIds)]
    });
  }
  const autoActorGroups = new Map();
  for (const a of actors) {
    if (!a.group || seenActorGroupTitles.has(a.group)) continue;
    if (!autoActorGroups.has(a.group)) autoActorGroups.set(a.group, []);
    autoActorGroups.get(a.group).push(a.id);
  }
  for (const [gTitle, memberIds] of autoActorGroups.entries()) {
    if (actorGroups.length >= 4) break;
    actorGroups.push({
      id: `ag_${actorGroups.length + 1}`,
      title: gTitle,
      badge: '',
      tone: '',
      borderStyle: 'dashed',
      actors: memberIds
    });
  }

  const messages = Array.isArray(rawSlide.messages) ? rawSlide.messages.slice(0, 10).map((msg) => {
    if (!plainObject(msg)) return null;
    const rawFrom = cleanText(msg.from, 48);
    const rawTo = cleanText(msg.to, 48);
    const from = actorIdByAlias.get(rawFrom) ?? rawFrom;
    const to = actorIdByAlias.get(rawTo) ?? rawTo;
    const msgLabel = stripLeadingSequencePrefix(cleanText(msg.label ?? msg.text ?? msg.detail ?? msg.note, 80));
    if (!from || !to || !msgLabel) return null;
    const rawStyle = cleanText(msg.style ?? msg.type ?? 'solid', 16).toLowerCase();
    const style = (rawStyle === 'dashed' || rawStyle === 'async' || msg.async === true || msg.dashed === true) ? 'dashed' : 'solid';
    return {
      from,
      to,
      label: msgLabel,
      style,
      tone: cleanText(msg.tone, 24).toLowerCase(),
      bidirectional: Boolean(msg.bidirectional)
    };
  }).filter(Boolean) : [];
  if (messages.length < 1) fail(`${label}.messages requires 1 to 10 messages for sequence layout`);
  const phases = Array.isArray(rawSlide.phases) ? rawSlide.phases.slice(0, 6).map((p) => {
    if (!plainObject(p)) return null;
    const pTitle = cleanText(p.title ?? p.label ?? p.name, 48);
    const fromStep = Math.max(1, Math.min(messages.length, Number(p.fromStep ?? p.from ?? p.start) || 1));
    const toStep = Math.max(fromStep, Math.min(messages.length, Number(p.toStep ?? p.to ?? p.end) || fromStep));
    if (!pTitle) return null;
    return {
      title: pTitle,
      fromStep,
      toStep,
      tone: cleanText(p.tone, 24).toLowerCase()
    };
  }).filter(Boolean) : [];
  return { actors, ...(actorGroups.length ? { actorGroups } : {}), messages, ...(phases.length ? { phases } : {}) };
};

const extractSlidePointBands = (rawSlide, { allowBulletsFallback = false } = {}) => {
  let topBullets = firstNonEmptyStringList([rawSlide.topBullets, rawSlide.topPoints, rawSlide.upperBullets, rawSlide.leadBullets], 4, 220);
  let bottomBullets = firstNonEmptyStringList([rawSlide.bottomBullets, rawSlide.bottomPoints, rawSlide.lowerBullets, rawSlide.footerBullets], 4, 220);
  if (allowBulletsFallback) {
    if (topBullets.length === 0 && cleanText(rawSlide.lead, 240)) {
      topBullets = splitInlineTextItems(rawSlide.lead, 4, 220);
    }
    if (hasNonEmptyArray(rawSlide.bullets)) {
      if (topBullets.length === 0) topBullets = cleanStringList(rawSlide.bullets, 4, 220);
      else if (bottomBullets.length === 0) bottomBullets = cleanStringList(rawSlide.bullets, 4, 220);
    }
  }
  return {
    ...(topBullets.length ? { topBullets } : {}),
    ...(bottomBullets.length ? { bottomBullets } : {})
  };
};

export function normalizeDeckSpec(rawDeck) {
  if (!plainObject(rawDeck)) fail('deck must be an object');
  const title = cleanText(rawDeck.title, 180);
  if (!title) fail('deck.title is required');
  const theme = resolveTheme(rawDeck.theme, rawDeck.customTheme);
  const style = resolveDeckStyle(rawDeck.style, theme);
  const classification = cleanText(rawDeck.classification ?? rawDeck.securityLevel ?? rawDeck.confidentiality, 32);
  const allowImplementationPlan = Boolean(rawDeck.allowImplementationPlan);
  if (!Array.isArray(rawDeck.slides) || rawDeck.slides.length < 1) {
    fail('deck.slides must be a non-empty array');
  }
  if (rawDeck.slides.length > MAX_SLIDES) {
    fail(`deck.slides exceeds limit (${MAX_SLIDES})`);
  }

  const slides = rawDeck.slides.map((rawSlide, index) => {
    const label = `slides[${index}]`;
    if (!plainObject(rawSlide)) fail(`${label} must be an object`);
    const layout = resolveSlideLayout(rawSlide, index, label);
    const slideTitle = cleanText(rawSlide.title || (layout === 'cover' ? title : ''), 200);
    if (!slideTitle) fail(`${label}.title is required`);

    const rawKicker = cleanText(
      rawSlide.kicker ?? rawSlide.eyebrow ?? rawSlide.section ?? rawSlide.chapter ?? rawSlide.category ?? rawSlide.superTitle ?? rawSlide.badge ?? rawSlide.tag,
      60
    );
    const appendix = layout !== 'cover' && layout !== 'section'
      ? Boolean(rawSlide.appendix ?? rawSlide.isAppendix ?? rawSlide.backup ?? /^(?:附录|backup\b)/iu.test(rawKicker))
      : false;
    const rawSlideTableStyle = cleanText(rawSlide.tableStyle, 24).toLowerCase();
    const slideTableStyle = PRESENTATION_STYLE_OPTIONS.tableStyle.includes(rawSlideTableStyle) ? rawSlideTableStyle : '';

    const base = {
      index: index + 1,
      layout,
      title: slideTitle,
      subtitle: cleanText(
        rawSlide.subtitle ?? rawSlide.tagline ?? rawSlide.slogan ?? rawSlide.subTitle ?? rawSlide.coverSubtitle,
        260
      ),
      kicker: rawKicker,
      tone: cleanText(rawSlide.tone, 32).toLowerCase(),
      emphasis: Boolean(rawSlide.emphasis),
      appendix,
      ...(slideTableStyle ? { tableStyle: slideTableStyle } : {}),
      takeaway: layout !== 'cover'
        ? cleanTakeawayText(rawSlide.takeaway ?? rawSlide.keyTakeaway ?? rawSlide.conclusion ?? rawSlide.bottomNote, 240)
        : '',
      footer: cleanText(rawSlide.footer, 120),
      notes: cleanText(rawSlide.notes ?? rawSlide.speakerNotes ?? rawSlide.note, 2000)
    };

    switch (layout) {
      case 'cover': {
        const slideMetaString = typeof rawSlide.meta === 'string' ? rawSlide.meta : undefined;
        const deckMetaString = typeof rawDeck.meta === 'string' ? rawDeck.meta : undefined;
        const slideMetaTags = Array.isArray(rawSlide.meta) ? rawSlide.meta : undefined;
        const deckMetaTags = Array.isArray(rawDeck.meta) ? rawDeck.meta : undefined;
        return {
          ...base,
          subtitle: base.subtitle || cleanText(rawSlide.description ?? rawSlide.lead, 260),
          author: cleanText(
            rawSlide.author ?? rawSlide.presenter ?? rawSlide.speaker ?? rawSlide.department ?? rawSlide.organization ?? rawSlide.team ?? slideMetaString
            ?? rawDeck.author ?? rawDeck.presenter ?? rawDeck.speaker ?? rawDeck.department ?? rawDeck.organization ?? rawDeck.team ?? deckMetaString,
            100
          ),
          date: cleanText(rawSlide.date ?? rawSlide.version ?? rawDeck.date ?? rawDeck.version, 60),
          tags: cleanStringList(rawSlide.tags ?? slideMetaTags ?? deckMetaTags, 6, 40)
        };
      }
      case 'section': {
        return {
          ...base,
          takeaway: '',
          number: cleanText(rawSlide.number ?? rawSlide.kicker ?? '', 12),
          tags: cleanStringList(rawSlide.tags, 4, 36),
          bullets: firstNonEmptyStringList([rawSlide.bullets, rawSlide.items], 4, 90)
        };
      }
      case 'agenda': {
        const rawItems = [rawSlide.items, rawSlide.bullets, rawSlide.steps, rawSlide.cards, rawSlide.takeaways]
          .find((list) => Array.isArray(list) && list.length > 0);
        const items = Array.isArray(rawItems) ? rawItems.slice(0, 8).map((item, i) => {
          if (typeof item === 'string') return { number: String(i + 1).padStart(2, '0'), title: cleanText(item, 100), detail: '', pageRange: '' };
          if (!plainObject(item)) return null;
          const itemTitle = cleanText(item.title ?? item.heading ?? item.label ?? item.name, 100);
          if (!itemTitle) return null;
          return {
            number: cleanText(item.number, 8) || String(i + 1).padStart(2, '0'),
            title: itemTitle,
            detail: cleanText(item.detail ?? item.description ?? item.body, 180),
            pageRange: cleanText(item.pageRange ?? item.pages ?? item.ref, 32)
          };
        }).filter(Boolean) : [];
        if (items.length === 0) fail(`${label}.items is required for agenda layout`);
        return { ...base, items };
      }
      case 'executive-summary': {
        const verdict = cleanText(rawSlide.verdict ?? rawSlide.headline ?? rawSlide.conclusion ?? rawSlide.lead ?? rawSlide.body, 280);
        const verdictLabel = cleanText(rawSlide.verdictLabel ?? rawSlide.badge ?? rawSlide.tag, 24) || '核心结论';
        const rawPillars = [rawSlide.pillars, rawSlide.cards, rawSlide.columns, rawSlide.items]
          .find((list) => Array.isArray(list) && list.length > 0);
        const pillars = Array.isArray(rawPillars) ? rawPillars.slice(0, 4).map((p, idx) => {
          if (typeof p === 'string') {
            const text = cleanText(p, 220);
            return text ? { badge: `0${idx + 1}`, title: text.slice(0, 80), metric: '', detail: text.length > 80 ? text : '', bullets: [], tone: '', emphasis: false } : null;
          }
          if (!plainObject(p)) return null;
          const pTitle = cleanText(p.title ?? p.heading ?? p.label ?? p.name, 90);
          const pMetric = cleanText(p.metric ?? p.value ?? p.kpi, 36);
          const pDetail = cleanText(p.detail ?? p.body ?? p.description ?? p.text ?? p.subtitle, 220);
          const pBullets = firstNonEmptyStringList([p.bullets, p.items, p.points], 4, 140);
          if (!pTitle && !pDetail && pBullets.length === 0) return null;
          return {
            badge: cleanText(p.badge ?? p.number ?? p.tag, 24) || `0${idx + 1}`,
            title: pTitle || `支柱 ${idx + 1}`,
            metric: pMetric,
            detail: pDetail,
            bullets: pBullets,
            tone: cleanText(p.tone, 24).toLowerCase(),
            emphasis: Boolean(p.emphasis)
          };
        }).filter(Boolean) : [];
        if (pillars.length < 2) fail(`${label}.pillars requires 2 to 4 pillars for executive-summary layout`);
        const effectiveVerdict = verdict || base.subtitle || base.title;
        const decision = cleanCalloutText(rawSlide.decision ?? rawSlide.callout ?? rawSlide.cta, 240);
        return { ...base, verdict: effectiveVerdict, verdictLabel, pillars, decision };
      }
      case 'roadmap': {
        const rawPhases = Array.isArray(rawSlide.phases) ? rawSlide.phases : (Array.isArray(rawSlide.quarters) ? rawSlide.quarters : []);
        const phases = rawPhases.slice(0, 6).map((ph, idx) => {
          if (typeof ph === 'string') return { label: cleanText(ph, 40), subtitle: '' };
          if (!plainObject(ph)) return null;
          const phLabel = cleanText(ph.label ?? ph.title ?? ph.name ?? ph.quarter, 40) || `P${idx + 1}`;
          return { label: phLabel, subtitle: cleanText(ph.subtitle ?? ph.detail ?? ph.period ?? ph.date, 60) };
        }).filter(Boolean);
        if (phases.length < 2) fail(`${label}.phases requires 2 to 6 phases for roadmap layout`);
        const rawTracks = Array.isArray(rawSlide.tracks) ? rawSlide.tracks : (Array.isArray(rawSlide.workstreams) ? rawSlide.workstreams : []);
        const tracks = rawTracks.slice(0, 6).map((tr, trIdx) => {
          if (!plainObject(tr)) return null;
          const trName = cleanText(tr.name ?? tr.title ?? tr.label, 52);
          if (!trName) return null;
          const rawItems = Array.isArray(tr.items) ? tr.items : (Array.isArray(tr.bars) ? tr.bars : (Array.isArray(tr.milestones) ? tr.milestones : []));
          const items = rawItems.slice(0, 8).map((it) => {
            if (!plainObject(it)) return null;
            const itLabel = cleanText(it.label ?? it.title ?? it.name, 72);
            if (!itLabel) return null;
            const rawStart = Number.parseInt(it.start ?? it.phase ?? it.col ?? 1, 10);
            const start = Number.isInteger(rawStart) ? Math.max(1, Math.min(phases.length, rawStart)) : 1;
            const rawEnd = it.end !== undefined ? Number.parseInt(it.end, 10) : start;
            const end = Number.isInteger(rawEnd) ? Math.max(start, Math.min(phases.length, rawEnd)) : start;
            return {
              label: itLabel,
              detail: cleanText(it.detail ?? it.deliverable ?? it.note, 80),
              start,
              end,
              milestone: Boolean(it.milestone),
              tone: cleanText(it.tone, 24).toLowerCase()
            };
          }).filter(Boolean);
          if (items.length === 0) return null;
          return {
            name: trName,
            owner: cleanText(tr.owner ?? tr.lead ?? tr.raci ?? tr.team, 36),
            tone: cleanText(tr.tone, 24).toLowerCase(),
            items
          };
        }).filter(Boolean);
        if (tracks.length < 2) fail(`${label}.tracks requires 2 to 6 workstream tracks for roadmap layout`);
        return { ...base, phases, tracks, callout: cleanCalloutText(rawSlide.callout, 220) };
      }
      case 'matrix': {
        let rawQuadrants = [];
        if (Array.isArray(rawSlide.quadrants)) {
          rawQuadrants = rawSlide.quadrants;
        } else if (plainObject(rawSlide.quadrants)) {
          rawQuadrants = [
            rawSlide.quadrants.topLeft,
            rawSlide.quadrants.topRight,
            rawSlide.quadrants.bottomLeft,
            rawSlide.quadrants.bottomRight
          ].filter(Boolean);
        }
        const quadrants = rawQuadrants.slice(0, 4).map((q, idx) => {
          if (!plainObject(q)) return null;
          const qTitle = cleanText(q.title ?? q.heading ?? q.label ?? q.name, 72);
          const qItems = firstNonEmptyStringList([q.items, q.bullets, q.points], 4, 130);
          const qBody = cleanText(q.body ?? q.detail ?? q.description ?? q.subtitle, 180);
          if (!qTitle && qItems.length === 0 && !qBody) return null;
          return {
            badge: cleanText(q.badge ?? q.tag ?? q.priority, 24),
            title: qTitle || `Q${idx + 1}`,
            subtitle: cleanText(q.subtitle, 90),
            body: qBody,
            items: qItems,
            tone: cleanText(q.tone, 24).toLowerCase(),
            emphasis: Boolean(q.emphasis)
          };
        }).filter(Boolean);
        if (quadrants.length !== 4) fail(`${label}.quadrants requires exactly 4 quadrants [topLeft, topRight, bottomLeft, bottomRight] for matrix layout`);
        const parseAxis = (axis, fallbackLabel, fallbackLow, fallbackHigh) => {
          if (typeof axis === 'string') return { label: cleanText(axis, 48) || fallbackLabel, low: fallbackLow, high: fallbackHigh };
          if (plainObject(axis)) {
            return {
              label: cleanText(axis.label ?? axis.title ?? axis.name, 48) || fallbackLabel,
              low: cleanText(axis.low ?? axis.min ?? axis.start, 28) || fallbackLow,
              high: cleanText(axis.high ?? axis.max ?? axis.end, 28) || fallbackHigh
            };
          }
          return { label: fallbackLabel, low: fallbackLow, high: fallbackHigh };
        };
        const xAxis = parseAxis(rawSlide.xAxis, '实施复杂度 / 投入', '低', '高');
        const yAxis = parseAxis(rawSlide.yAxis, '业务价值 / 影响力', '低', '高');
        return { ...base, quadrants, xAxis, yAxis, callout: cleanCalloutText(rawSlide.callout, 220) };
      }
      case 'metrics': {
        const metrics = Array.isArray(rawSlide.metrics) ? rawSlide.metrics.slice(0, 4).map((item) => {
          if (!plainObject(item)) return null;
          const rawVal = cleanText(item.value, 40);
          const unit = cleanText(item.unit, 16);
          const value = rawVal && unit && !rawVal.endsWith(unit) ? `${rawVal}${unit}`.slice(0, 40) : rawVal;
          const metricLabel = cleanText(item.label ?? item.title ?? item.name, 80);
          if (!value || !metricLabel) return null;
          const rawTrend = cleanText(item.trend, 12).toLowerCase();
          return {
            value,
            label: metricLabel,
            detail: cleanText(item.detail ?? item.note ?? item.description ?? item.subtitle ?? item.body ?? item.text, 140),
            delta: cleanText(item.delta ?? item.change ?? item.target, 32),
            trend: ['up', 'down', 'flat'].includes(rawTrend) ? rawTrend : '',
            badge: cleanText(item.badge ?? item.tag, 24),
            icon: cleanText(item.icon, 24),
            tone: cleanText(item.tone, 32).toLowerCase(),
            emphasis: Boolean(item.emphasis)
          };
        }).filter(Boolean) : [];
        if (metrics.length === 0) fail(`${label}.metrics is required for metrics layout`);
        return {
          ...base,
          lead: cleanText(rawSlide.lead, 240),
          metrics,
          bullets: firstNonEmptyStringList([rawSlide.bullets, rawSlide.insights, rawSlide.takeaways], 4, 180)
        };
      }
      case 'two-column': {
        const parseCol = (col, side) => {
          if (!plainObject(col)) fail(`${label}.${side} is required for two-column layout`);
          const heading = cleanText(col.heading ?? col.title ?? col.label ?? col.name, 100);
          const bullets = firstNonEmptyStringList([col.bullets, col.items], 8, 220);
          const body = cleanText(col.body ?? col.text ?? col.detail ?? col.description ?? col.subtitle, 500);
          if (!heading && bullets.length === 0 && !body) fail(`${label}.${side} cannot be empty`);
          return {
            heading,
            badge: cleanText(col.badge ?? col.tag, 32),
            icon: cleanText(col.icon, 24),
            tone: cleanText(col.tone, 32).toLowerCase(),
            bullets,
            body,
            emphasis: Boolean(col.emphasis)
          };
        };
        return {
          ...base,
          left: parseCol(rawSlide.left, 'left'),
          right: parseCol(rawSlide.right, 'right')
        };
      }
      case 'comparison': {
        const rawPairs = Array.isArray(rawSlide.pairs) && rawSlide.pairs.length > 0
          ? rawSlide.pairs
          : (Array.isArray(rawSlide.items) ? rawSlide.items : []);
        const pairs = rawPairs.slice(0, 6).map((pair) => {
          if (!plainObject(pair)) return null;
          const topic = cleanText(pair.topic ?? pair.dimension ?? pair.label ?? pair.title ?? pair.name, 40);
          const left = cleanText(pair.left ?? pair.leftTitle ?? pair.do ?? pair.pro ?? pair.ours, 110);
          const leftDetail = cleanText(pair.leftDetail ?? pair.doDetail ?? pair.proDetail, 120);
          const right = cleanText(pair.right ?? pair.rightTitle ?? pair.dont ?? pair.con ?? pair.theirs, 110);
          const rightDetail = cleanText(pair.rightDetail ?? pair.dontDetail ?? pair.conDetail, 120);
          if (!left && !right) return null;
          return { topic, left, leftDetail, right, rightDetail };
        }).filter(Boolean);
        if (pairs.length < 2) fail(`${label}.pairs requires 2 to 6 comparison rows for comparison layout`);
        const leftHeading = cleanText(rawSlide.leftHeading ?? rawSlide.left?.heading ?? rawSlide.left?.title, 60) || '支持 / 收益';
        const rightHeading = cleanText(rawSlide.rightHeading ?? rawSlide.right?.heading ?? rawSlide.right?.title, 60) || '边界 / 代价';
        const eraEvolutionRe = /(时代|范式|代际|阶段|演进|era|paradigm|generation)/iu;
        const legacySideRe = /(传统|现状|旧|痛点|问题|之前|原方案|触控|上一代|语音助手|单应用|静态|早期|legacy|before|as-is|old|current|touch)/iu;
        const targetSideRe = /(目标|新|治理|升级|之后|新方案|智能体|零信任|target|after|to-be|new|proposed|agent)/iu;
        const autoNeutralEvolution = eraEvolutionRe.test(leftHeading) && eraEvolutionRe.test(rightHeading);
        const autoFlipLegacyToTarget = !autoNeutralEvolution
          && legacySideRe.test(leftHeading)
          && targetSideRe.test(rightHeading)
          && !legacySideRe.test(rightHeading);
        const explicitLeftTone = cleanText(rawSlide.leftTone ?? rawSlide.left?.tone, 32).toLowerCase();
        const explicitRightTone = cleanText(rawSlide.rightTone ?? rawSlide.right?.tone, 32).toLowerCase();
        const explicitLeftMark = rawSlide.leftMark ?? rawSlide.leftIcon;
        const explicitRightMark = rawSlide.rightMark ?? rawSlide.rightIcon;
        const defaultLeftTone = autoNeutralEvolution ? 'neutral' : (autoFlipLegacyToTarget ? 'danger' : 'success');
        const defaultRightTone = autoNeutralEvolution ? 'accent' : (autoFlipLegacyToTarget ? 'success' : 'danger');
        const defaultLeftMark = autoNeutralEvolution ? '●' : (autoFlipLegacyToTarget ? 'x' : 'check');
        const defaultRightMark = autoNeutralEvolution ? '▸' : (autoFlipLegacyToTarget ? 'check' : 'x');
        return {
          ...base,
          ...extractSlidePointBands(rawSlide, { allowBulletsFallback: true }),
          leftHeading,
          rightHeading,
          leftTone: explicitLeftTone || defaultLeftTone,
          rightTone: explicitRightTone || defaultRightTone,
          leftMark: iconGlyphOf(explicitLeftMark ?? defaultLeftMark, autoNeutralEvolution ? '●' : (autoFlipLegacyToTarget ? '✕' : '✓')),
          rightMark: iconGlyphOf(explicitRightMark ?? defaultRightMark, autoNeutralEvolution ? '▸' : (autoFlipLegacyToTarget ? '✓' : '✕')),
          pairs
        };
      }
      case 'cards': {
        const rawCards = Array.isArray(rawSlide.cards) && rawSlide.cards.length > 0 ? rawSlide.cards : rawSlide.items;
        const cards = Array.isArray(rawCards) ? rawCards.slice(0, 4).map((card) => {
          if (typeof card === 'string') {
            const text = cleanText(card, 260);
            return text ? { title: text.slice(0, 90), badge: '', tag: '', icon: '', tone: '', body: text.length > 90 ? text : '', bullets: [], emphasis: false } : null;
          }
          if (!plainObject(card)) return null;
          const cardTitle = cleanText(card.title ?? card.heading ?? card.label ?? card.name, 90);
          const body = cleanText(card.body ?? card.detail ?? card.description ?? card.text, 260);
          const bullets = firstNonEmptyStringList([card.bullets, card.items], 4, 120);
          if (!cardTitle && !body && bullets.length === 0) return null;
          return {
            title: cardTitle,
            badge: cleanText(card.badge ?? card.number, 28),
            tag: cleanText(card.tag, 36),
            icon: cleanText(card.icon, 24),
            tone: cleanText(card.tone, 32).toLowerCase(),
            body,
            bullets,
            emphasis: Boolean(card.emphasis)
          };
        }).filter(Boolean) : [];
        if (cards.length < 2) fail(`${label}.cards requires 2 to 4 cards`);
        return { ...base, cards };
      }
      case 'qa-grid': {
        const rawItems = Array.isArray(rawSlide.items) && rawSlide.items.length > 0
          ? rawSlide.items
          : (Array.isArray(rawSlide.cards) ? rawSlide.cards : []);
        const items = rawItems.slice(0, 6).map((item, idx) => {
          if (!plainObject(item)) return null;
          const question = cleanText(item.question ?? item.q ?? item.title ?? item.heading, 90);
          const answer = cleanText(item.answer ?? item.a ?? item.detail ?? item.body ?? item.text ?? item.description, 180);
          if (!question || !answer) return null;
          return {
            badge: cleanText(item.badge ?? item.number, 16) || `Q${idx + 1}`,
            question,
            answer,
            tag: cleanText(item.tag ?? item.ref ?? item.source, 48),
            tone: cleanText(item.tone, 32).toLowerCase()
          };
        }).filter(Boolean);
        if (items.length < 2) fail(`${label}.items requires 2 to 6 {question, answer} cards for qa-grid layout`);
        return { ...base, items };
      }
      case 'flow': {
        const rawSteps = Array.isArray(rawSlide.steps) && rawSlide.steps.length > 0 ? rawSlide.steps : rawSlide.items;
        const steps = Array.isArray(rawSteps) ? rawSteps.slice(0, 5).map((step, i) => {
          if (typeof step === 'string') return { label: `0${i + 1}`, title: cleanText(step, 80), detail: '' };
          if (!plainObject(step)) return null;
          const stepTitle = cleanText(step.title ?? step.heading ?? step.name ?? step.label, 80);
          if (!stepTitle) return null;
          const stepLabel = step.label && cleanText(step.label, 80) !== stepTitle ? step.label : step.number;
          const stepText = cleanText(step.text ?? step.body ?? step.description, 200);
          const stepDetailRaw = cleanText(step.detail, 200);
          const detail = stepText && stepDetailRaw && stepText !== stepDetailRaw
            ? `${stepText}；${stepDetailRaw}`.slice(0, 260)
            : (stepText || stepDetailRaw);
          return {
            label: cleanText(stepLabel, 20) || String(i + 1).padStart(2, '0'),
            title: stepTitle,
            detail
          };
        }).filter(Boolean) : [];
        if (steps.length < 2) fail(`${label}.steps requires 2 to 5 steps`);
        return { ...base, steps, callout: cleanCalloutText(rawSlide.callout, 220) };
      }
      case 'architecture': {
        const arch = normalizeArchitectureBody(rawSlide, label);
        return {
          ...base,
          ...extractSlidePointBands(rawSlide, { allowBulletsFallback: true }),
          ...arch,
          callout: cleanCalloutText(rawSlide.callout, 220)
        };
      }
      case 'topology': {
        const topo = normalizeTopologyBody(rawSlide, label);
        return {
          ...base,
          ...extractSlidePointBands(rawSlide, { allowBulletsFallback: true }),
          ...topo,
          callout: cleanCalloutText(rawSlide.callout, 240)
        };
      }
      case 'flowchart': {
        const flow = normalizeFlowchartBody(rawSlide, label);
        return {
          ...base,
          ...extractSlidePointBands(rawSlide, { allowBulletsFallback: true }),
          ...flow,
          callout: cleanCalloutText(rawSlide.callout, 220)
        };
      }
      case 'sequence': {
        const seq = normalizeSequenceBody(rawSlide, label);
        return {
          ...base,
          ...extractSlidePointBands(rawSlide, { allowBulletsFallback: true }),
          ...seq,
          callout: cleanCalloutText(rawSlide.callout, 220)
        };
      }
      case 'freeform': {
        const ff = normalizeFreeformBody(rawSlide, label);
        return {
          ...base,
          ...extractSlidePointBands(rawSlide, { allowBulletsFallback: false }),
          ...ff,
          bullets: firstNonEmptyStringList([rawSlide.bullets, rawSlide.insights, rawSlide.takeaways], 6, 200),
          callout: cleanCalloutText(rawSlide.callout, 220)
        };
      }
      case 'diagram': {
        const svg = validateOfflineSvg(rawSlide.svg, `${label}.svg`);
        return {
          ...base,
          ...extractSlidePointBands(rawSlide, { allowBulletsFallback: false }),
          svg,
          caption: cleanText(rawSlide.caption, 140),
          bullets: firstNonEmptyStringList([rawSlide.bullets, rawSlide.insights, rawSlide.takeaways], 6, 200),
          callout: cleanCalloutText(rawSlide.callout, 180)
        };
      }
      case 'table': {
        const columns = cleanStringList(rawSlide.columns, 8, 60);
        if (columns.length < 2) fail(`${label}.columns requires at least 2 columns`);
        const maxRows = base.appendix ? 12 : 10;
        const rows = Array.isArray(rawSlide.rows)
          ? rawSlide.rows.slice(0, maxRows).map((row) => Array.isArray(row)
            ? columns.map((_, colIndex) => cleanTableCellText(row[colIndex], 420))
            : null).filter(Boolean)
          : [];
        if (rows.length === 0) fail(`${label}.rows requires at least 1 row`);
        let colWidths = null;
        if (Array.isArray(rawSlide.colWidths) && rawSlide.colWidths.length === columns.length) {
          const nums = rawSlide.colWidths.map((n) => Number(n));
          if (nums.every((n) => Number.isFinite(n) && n > 0)) {
            const sum = nums.reduce((acc, n) => acc + n, 0);
            colWidths = nums.map((n) => n / sum);
          }
        }
        return {
          ...base,
          ...extractSlidePointBands(rawSlide, { allowBulletsFallback: true }),
          columns,
          rows,
          ...(colWidths ? { colWidths } : {}),
          summary: cleanTakeawayText(rawSlide.summary ?? rawSlide.callout, 260)
        };
      }
      case 'chart': {
        if (!plainObject(rawSlide.chart)) fail(`${label}.chart is required for chart layout`);
        const rawChartType = cleanText(rawSlide.chart.type || 'bar', 24).toLowerCase();
        const chartTypeAliases = {
          hbar: 'horizontal-bar',
          'bar-horizontal': 'horizontal-bar',
          horizontal_bar: 'horizontal-bar',
          stacked: 'stacked-bar',
          'bar-stacked': 'stacked-bar',
          stacked_bar: 'stacked-bar',
          donut: 'doughnut'
        };
        const chartType = chartTypeAliases[rawChartType] || rawChartType;
        if (!['bar', 'horizontal-bar', 'stacked-bar', 'line', 'pie', 'doughnut'].includes(chartType)) {
          fail(`${label}.chart.type must be one of bar, horizontal-bar, stacked-bar, line, pie, doughnut`);
        }
        const categories = cleanStringList(rawSlide.chart.categories, 12, 48);
        const series = Array.isArray(rawSlide.chart.series)
          ? rawSlide.chart.series.slice(0, 4).map((item, idx) => {
            if (!plainObject(item) || !Array.isArray(item.values)) return null;
            const values = item.values.slice(0, categories.length).map((v) => Number(v));
            if (values.length !== categories.length || values.some((v) => !Number.isFinite(v))) return null;
            return { name: cleanText(item.name, 48) || `Series ${idx + 1}`, values };
          }).filter(Boolean)
          : [];
        if (categories.length < 2 || series.length < 1) {
          fail(`${label}.chart requires >=2 categories and >=1 valid numeric series matching categories length`);
        }
        return {
          ...base,
          ...extractSlidePointBands(rawSlide, { allowBulletsFallback: false }),
          chart: {
            type: chartType,
            title: cleanText(rawSlide.chart.title, 80),
            unit: cleanText(rawSlide.chart.unit, 20),
            categories,
            series
          },
          bullets: firstNonEmptyStringList([rawSlide.bullets, rawSlide.insights, rawSlide.takeaways], 6, 200),
          callout: cleanCalloutText(rawSlide.callout, 180)
        };
      }
      case 'composite': {
        if (!Array.isArray(rawSlide.zones) || rawSlide.zones.length === 0) {
          fail(`${label}.zones requires 1-8 zones for composite layout`);
        }
        const ZONE_KIND_ALIASES = {
          'kpi-strip': 'kpi-strip',
          kpi: 'kpi-strip',
          kpis: 'kpi-strip',
          metrics: 'kpi-strip',
          metric: 'kpi-strip',
          stats: 'kpi-strip',
          bullets: 'bullets',
          list: 'bullets',
          text: 'bullets',
          card: 'bullets',
          panel: 'bullets',
          table: 'table',
          matrix: 'table',
          layers: 'layers',
          stack: 'layers',
          architecture: 'architecture',
          arch: 'architecture',
          topology: 'topology',
          domains: 'topology',
          'system-topology': 'topology',
          'e2e-topology': 'topology',
          'asis-tobe': 'topology',
          'as-is-to-be': 'topology',
          flowchart: 'flowchart',
          'flow-diagram': 'flowchart',
          sequence: 'sequence',
          seq: 'sequence',
          freeform: 'freeform',
          sketch: 'freeform',
          shapes: 'freeform',
          elements: 'freeform',
          'ppt-elements': 'freeform',
          svg: 'svg',
          diagram: 'svg',
          visual: 'svg',
          chart: 'chart',
          graph: 'chart',
          steps: 'steps',
          flow: 'steps',
          timeline: 'steps',
          process: 'steps',
          callout: 'callout',
          banner: 'callout',
          verdict: 'callout',
          decision: 'callout',
          highlight: 'callout',
          summary: 'callout'
        };
        const inferZoneKind = (z) => {
          const explicit = cleanText(z.kind ?? z.type, 24).toLowerCase();
          if (explicit && ZONE_KIND_ALIASES[explicit]) return ZONE_KIND_ALIASES[explicit];
          if (hasNonEmptyArray(z.metrics)) return 'kpi-strip';
          if (hasNonEmptyArray(z.stages) || hasNonEmptyArray(z.domains)) return 'topology';
          if (hasNonEmptyArray(z.layers)) {
            const hasArchExtras = hasNonEmptyArray(z.edges) || plainObject(z.sidebar) || plainObject(z.leftSidebar) || z.layers.some((l) => plainObject(l) && hasNonEmptyArray(l.groups));
            return hasArchExtras ? 'architecture' : 'layers';
          }
          if (hasNonEmptyArray(z.nodes) && hasNonEmptyArray(z.edges)) return 'flowchart';
          if (hasNonEmptyArray(z.elements) || hasNonEmptyArray(z.shapes)) return 'freeform';
          if (hasNonEmptyArray(z.actors) || hasNonEmptyArray(z.messages)) return 'sequence';
          if (cleanText(z.svg, 64)) return 'svg';
          if (plainObject(z.chart)) return 'chart';
          if (hasNonEmptyArray(z.columns) || hasNonEmptyArray(z.rows)) return 'table';
          if (hasNonEmptyArray(z.steps)) return 'steps';
          if (hasNonEmptyArray(z.bullets) || hasNonEmptyArray(z.items)) return 'bullets';
          if (cleanText(z.verdict ?? z.callout ?? z.body ?? z.text ?? z.detail, 400)) {
            return cleanText(z.title ?? z.heading, 100) ? 'bullets' : 'callout';
          }
          return 'bullets';
        };
        const rawZones = rawSlide.zones.slice(0, 8);
        let autoRow = 1;
        let autoCol = 1;
        const zones = rawZones.map((rawZone, zIdx) => {
          const zLabel = `${label}.zones[${zIdx}]`;
          if (!plainObject(rawZone)) fail(`${zLabel} must be an object`);
          const kind = inferZoneKind(rawZone);
          const rawColSpan = Number(rawZone.colSpan ?? rawZone.span ?? rawZone.widthCols);
          const colSpan = Number.isInteger(rawColSpan) && rawColSpan >= 1 && rawColSpan <= 12
            ? rawColSpan
            : (kind === 'kpi-strip' || kind === 'callout' ? 12 : 6);
          const rawRowSpan = Number(rawZone.rowSpan);
          const rowSpan = Number.isInteger(rawRowSpan) && rawRowSpan >= 1 && rawRowSpan <= 3 ? rawRowSpan : 1;
          let row = Number(rawZone.row);
          let col = Number(rawZone.col);
          if (!Number.isInteger(row) || row < 1) {
            if (autoCol + colSpan - 1 > 12) {
              autoRow += 1;
              autoCol = 1;
            }
            row = autoRow;
          }
          if (!Number.isInteger(col) || col < 1) {
            col = autoCol;
          }
          autoRow = Math.max(autoRow, row);
          autoCol = col + colSpan;
          if (autoCol > 12) {
            autoRow = row + rowSpan;
            autoCol = 1;
          }
          const zBase = {
            id: cleanText(rawZone.id, 40) || `zone-${zIdx + 1}`,
            kind,
            row,
            col,
            colSpan,
            rowSpan,
            title: cleanText(rawZone.title ?? rawZone.heading ?? rawZone.label ?? rawZone.name, 100),
            subtitle: cleanText(rawZone.subtitle, 140),
            badge: cleanText(rawZone.badge ?? rawZone.tag, 32),
            tone: cleanText(rawZone.tone, 32).toLowerCase(),
            emphasis: Boolean(rawZone.emphasis)
          };
          if (kind === 'kpi-strip') {
            const metrics = Array.isArray(rawZone.metrics) ? rawZone.metrics.slice(0, 4).map((item) => {
              if (!plainObject(item)) return null;
              const rawVal = cleanText(item.value, 40);
              const unit = cleanText(item.unit, 16);
              const value = rawVal && unit && !rawVal.endsWith(unit) ? `${rawVal}${unit}`.slice(0, 40) : rawVal;
              const metricLabel = cleanText(item.label ?? item.title ?? item.name, 80);
              if (!value || !metricLabel) return null;
              const rawTrend = cleanText(item.trend, 12).toLowerCase();
              return {
                value,
                label: metricLabel,
                detail: cleanText(item.detail ?? item.note ?? item.description ?? item.subtitle, 100),
                delta: cleanText(item.delta ?? item.change ?? item.target, 28),
                trend: ['up', 'down', 'flat'].includes(rawTrend) ? rawTrend : '',
                badge: cleanText(item.badge ?? item.tag, 24),
                tone: cleanText(item.tone, 32).toLowerCase(),
                emphasis: Boolean(item.emphasis)
              };
            }).filter(Boolean) : [];
            if (metrics.length === 0) fail(`${zLabel}.metrics requires at least 1 metric for kpi-strip zone`);
            return { ...zBase, metrics };
          }
          if (kind === 'table') {
            const columns = cleanStringList(rawZone.columns, 7, 50);
            if (columns.length < 2) fail(`${zLabel}.columns requires at least 2 columns`);
            const rows = Array.isArray(rawZone.rows)
              ? rawZone.rows.slice(0, 8).map((r) => (Array.isArray(r) ? columns.map((_, ci) => cleanTableCellText(r[ci], 300)) : null)).filter(Boolean)
              : [];
            if (rows.length === 0) fail(`${zLabel}.rows requires at least 1 row`);
            let colWidths = null;
            if (Array.isArray(rawZone.colWidths) && rawZone.colWidths.length === columns.length) {
              const nums = rawZone.colWidths.map((n) => Number(n));
              if (nums.every((n) => Number.isFinite(n) && n > 0)) {
                const sum = nums.reduce((acc, n) => acc + n, 0);
                colWidths = nums.map((n) => n / sum);
              }
            }
            const rawZoneTableStyle = cleanText(rawZone.tableStyle, 24).toLowerCase();
            const zoneTableStyle = PRESENTATION_STYLE_OPTIONS.tableStyle.includes(rawZoneTableStyle) ? rawZoneTableStyle : '';
            return { ...zBase, columns, rows, ...(colWidths ? { colWidths } : {}), ...(zoneTableStyle ? { tableStyle: zoneTableStyle } : {}) };
          }
          if (kind === 'topology') {
            return { ...zBase, ...normalizeTopologyBody(rawZone, zLabel) };
          }
          if (kind === 'architecture') {
            return { ...zBase, ...normalizeArchitectureBody(rawZone, zLabel) };
          }
          if (kind === 'flowchart') {
            return { ...zBase, ...normalizeFlowchartBody(rawZone, zLabel) };
          }
          if (kind === 'sequence') {
            return { ...zBase, ...normalizeSequenceBody(rawZone, zLabel) };
          }
          if (kind === 'freeform') {
            return { ...zBase, ...normalizeFreeformBody(rawZone, zLabel) };
          }
          if (kind === 'layers') {
            const layers = Array.isArray(rawZone.layers) ? rawZone.layers.slice(0, 5).map((rawL, li) => {
              if (!plainObject(rawL)) return null;
              const lTitle = cleanText(rawL.title ?? rawL.name ?? rawL.label, 60) || `Layer ${li + 1}`;
              const nodes = Array.isArray(rawL.nodes) ? rawL.nodes.slice(0, 6).map((n) => {
                if (typeof n === 'string') {
                  const lbl = cleanText(n, 48);
                  return lbl ? { label: lbl, detail: '', tone: '', emphasis: false } : null;
                }
                if (!plainObject(n)) return null;
                const lbl = cleanText(n.label ?? n.title ?? n.name, 48);
                if (!lbl) return null;
                return {
                  label: lbl,
                  detail: cleanText(n.detail ?? n.subtitle ?? n.description, 64),
                  tone: cleanText(n.tone, 32).toLowerCase(),
                  emphasis: Boolean(n.emphasis)
                };
              }).filter(Boolean) : [];
              return { title: lTitle, tone: cleanText(rawL.tone, 32).toLowerCase(), nodes };
            }).filter(Boolean) : [];
            if (layers.length < 2) fail(`${zLabel}.layers requires at least 2 layers`);
            return { ...zBase, layers };
          }
          if (kind === 'svg') {
            const svg = validateOfflineSvg(rawZone.svg, `${zLabel}.svg`);
            return { ...zBase, svg, caption: cleanText(rawZone.caption, 100) };
          }
          if (kind === 'chart') {
            if (!plainObject(rawZone.chart)) fail(`${zLabel}.chart is required for chart zone`);
            const rawChartType = cleanText(rawZone.chart.type || 'bar', 24).toLowerCase();
            const chartTypeAliases = {
              hbar: 'horizontal-bar',
              'bar-horizontal': 'horizontal-bar',
              horizontal_bar: 'horizontal-bar',
              stacked: 'stacked-bar',
              'bar-stacked': 'stacked-bar',
              stacked_bar: 'stacked-bar',
              donut: 'doughnut'
            };
            const chartType = chartTypeAliases[rawChartType] || rawChartType;
            if (!['bar', 'horizontal-bar', 'stacked-bar', 'line', 'pie', 'doughnut'].includes(chartType)) {
              fail(`${zLabel}.chart.type must be one of bar, horizontal-bar, stacked-bar, line, pie, doughnut`);
            }
            const categories = cleanStringList(rawZone.chart.categories, 10, 40);
            const series = Array.isArray(rawZone.chart.series)
              ? rawZone.chart.series.slice(0, 4).map((item, sIdx) => {
                if (!plainObject(item) || !Array.isArray(item.values)) return null;
                const values = item.values.slice(0, categories.length).map((v) => Number(v));
                if (values.length !== categories.length || values.some((v) => !Number.isFinite(v))) return null;
                return { name: cleanText(item.name, 40) || `Series ${sIdx + 1}`, values };
              }).filter(Boolean)
              : [];
            if (categories.length < 2 || series.length < 1) {
              fail(`${zLabel}.chart requires >=2 categories and >=1 valid numeric series`);
            }
            return {
              ...zBase,
              chart: {
                type: chartType,
                title: cleanText(rawZone.chart.title, 70),
                unit: cleanText(rawZone.chart.unit, 20),
                categories,
                series
              }
            };
          }
          if (kind === 'steps') {
            const steps = Array.isArray(rawZone.steps) ? rawZone.steps.slice(0, 5).map((item, sIdx) => {
              if (typeof item === 'string') {
                const t = cleanText(item, 90);
                return t ? { label: `0${sIdx + 1}`, title: t, detail: '', tone: '', emphasis: false } : null;
              }
              if (!plainObject(item)) return null;
              const t = cleanText(item.title ?? item.heading ?? item.name ?? item.label, 80);
              const d = cleanText(item.detail ?? item.description ?? item.body ?? item.text, 120);
              if (!t && !d) return null;
              return {
                label: cleanText(item.label ?? item.number ?? item.badge, 16) || `0${sIdx + 1}`,
                title: t || d.slice(0, 36),
                detail: t ? d : '',
                tone: cleanText(item.tone, 32).toLowerCase(),
                emphasis: Boolean(item.emphasis)
              };
            }).filter(Boolean) : [];
            if (steps.length < 2) fail(`${zLabel}.steps requires at least 2 steps`);
            return { ...zBase, steps };
          }
          if (kind === 'callout') {
            const body = cleanCalloutText(rawZone.body ?? rawZone.text ?? rawZone.verdict ?? rawZone.callout ?? rawZone.detail ?? rawZone.summary, 320);
            if (!body && !zBase.title) fail(`${zLabel} callout requires body or title`);
            return { ...zBase, body: body || zBase.title };
          }
          // Default: bullets / narrative card
          const bullets = firstNonEmptyStringList([rawZone.bullets, rawZone.items, rawZone.insights], 8, 200);
          const body = cleanText(rawZone.body ?? rawZone.text ?? rawZone.detail ?? rawZone.description, 320);
          if (!bullets.length && !body && !zBase.title) fail(`${zLabel} bullets zone requires body or bullets`);
          return { ...zBase, body, bullets, ...(rawZone.framed === true ? { framed: true } : {}) };
        });

        const rawGrid = plainObject(rawSlide.grid) ? rawSlide.grid : {};
        const rawWeights = Array.isArray(rawGrid.rowWeights)
          ? rawGrid.rowWeights
          : (Array.isArray(rawGrid.rowHeights) ? rawGrid.rowHeights : null);
        const rowWeights = rawWeights && rawWeights.every((n) => Number.isFinite(Number(n)) && Number(n) > 0)
          ? rawWeights.map((n) => Number(n))
          : null;
        return {
          ...base,
          zones,
          grid: {
            cols: 12,
            ...(rowWeights ? { rowWeights } : {})
          }
        };
      }
    case 'summary': {
        let takeaways = firstNonEmptyStringList([
          rawSlide.takeaways,
          rawSlide.bullets,
          rawSlide.insights,
          rawSlide.items,
          rawSlide.cards,
          rawSlide.steps
        ], 6, 220);
        if (takeaways.length === 0 && (plainObject(rawSlide.left) || plainObject(rawSlide.right))) {
          takeaways = [
            ...extractColumnLines(rawSlide.left, 3, 220),
            ...extractColumnLines(rawSlide.right, 3, 220)
          ].slice(0, 6);
        }
        if (takeaways.length === 0) {
          for (const textCandidate of [rawSlide.summary, rawSlide.body, rawSlide.lead]) {
            const items = splitInlineTextItems(textCandidate, 6, 220);
            if (items.length > 0) {
              takeaways = items;
              break;
            }
          }
        }
        let slideTakeaway = base.takeaway;
        if (takeaways.length === 0 && slideTakeaway) {
          takeaways = splitInlineTextItems(slideTakeaway, 6, 220);
          slideTakeaway = '';
        }

        let highlight = null;
        if (plainObject(rawSlide.highlight)) {
          const hlTitle = cleanText(rawSlide.highlight.title ?? rawSlide.highlight.heading ?? rawSlide.highlight.label, 80);
          const hlBody = cleanText(rawSlide.highlight.body ?? rawSlide.highlight.text ?? rawSlide.highlight.detail ?? rawSlide.highlight.description, 260);
          const hlBullets = firstNonEmptyStringList([rawSlide.highlight.bullets, rawSlide.highlight.items], 6, 180);
          if (hlTitle || hlBody || hlBullets.length > 0) {
            highlight = {
              title: hlTitle || 'Next Step',
              body: hlBody,
              ...(hlBullets.length > 0 ? { bullets: hlBullets } : {})
            };
          }
        } else if (cleanText(rawSlide.cta, 240)) {
          highlight = { title: 'Next Step', body: cleanText(rawSlide.cta, 240) };
        } else if (plainObject(rawSlide.callout)) {
          const cTitle = cleanText(rawSlide.callout.title, 80);
          const cBody = cleanText(rawSlide.callout.body ?? rawSlide.callout.text ?? rawSlide.callout.detail, 240);
          if (cTitle || cBody) highlight = { title: cTitle || 'Next Step', body: cBody || cTitle };
        } else if (cleanCalloutText(rawSlide.callout, 240)) {
          highlight = { title: 'Next Step', body: cleanCalloutText(rawSlide.callout, 240) };
        }

        if (takeaways.length === 0 && highlight) {
          const promoted = highlight.bullets?.length
            ? highlight.bullets
            : splitInlineTextItems(highlight.body || highlight.title, 6, 220);
          if (promoted.length > 0) {
            takeaways = promoted;
            highlight = null;
          }
        }
        if (takeaways.length === 0) fail(`${label}.takeaways is required for summary layout`);
        return {
          ...base,
          takeaway: slideTakeaway,
          takeaways,
          highlight
        };
      }
      case 'sources': {
        const rawSources = [rawSlide.sources, rawSlide.items, rawSlide.bullets]
          .find((list) => Array.isArray(list) && list.length > 0);
        const sources = Array.isArray(rawSources) ? rawSources.slice(0, MAX_SOURCES).map((item) => {
          if (typeof item === 'string') return { label: cleanText(item, 140), ref: '', note: '' };
          if (!plainObject(item)) return null;
          const labelText = cleanText(item.label ?? item.title ?? item.name ?? item.heading, 140);
          const refText = cleanText(item.ref ?? item.path ?? item.url, 260);
          const noteText = cleanText(item.note ?? item.description ?? item.detail ?? item.body, 160);
          if (!labelText && !refText) return null;
          return { label: labelText || refText, ref: refText, note: noteText };
        }).filter(Boolean) : [];
        if (sources.length === 0) fail(`${label}.sources is required for sources layout`);
        return { ...base, sources };
      }
      case 'bullets':
      default: {
        let bullets = firstNonEmptyStringList([rawSlide.bullets, rawSlide.items, rawSlide.insights, rawSlide.takeaways], 8, 240);
        const body = cleanText(rawSlide.body ?? rawSlide.description ?? rawSlide.text ?? rawSlide.content ?? rawSlide.summary ?? rawSlide.lead, 500);
        let slideTakeaway = base.takeaway;
        if (bullets.length === 0 && !body && slideTakeaway) {
          bullets = splitInlineTextItems(slideTakeaway, 8, 240);
          slideTakeaway = '';
        }
        if (bullets.length === 0 && !body) fail(`${label}.bullets or body is required`);
        const callout = plainObject(rawSlide.callout)
          ? { title: cleanText(rawSlide.callout.title, 80), body: cleanText(rawSlide.callout.body ?? rawSlide.callout.text ?? rawSlide.callout.detail, 280) }
          : (cleanText(rawSlide.callout, 280) ? { title: 'Key Takeaway', body: cleanText(rawSlide.callout, 280) } : null);
        return { ...base, takeaway: slideTakeaway, bullets, body, callout };
      }
    }
  });

  const appendixSlideCount = slides.filter((s) => s.appendix).length;
  const mainSlideCount = slides.length - appendixSlideCount;
  let mainSeq = 0;
  let appSeq = 0;
  for (const slide of slides) {
    if (appendixSlideCount === 0) {
      slide.pageNumberLabel = `${slide.index} / ${slides.length}`;
    } else if (slide.appendix) {
      appSeq += 1;
      slide.pageNumberLabel = `附录 ${appSeq} / ${appendixSlideCount}`;
    } else {
      mainSeq += 1;
      slide.pageNumberLabel = `${mainSeq} / ${mainSlideCount}`;
    }
  }

  // Extract structured chapter progress items (2..6) from first agenda slide or body kickers
  let chapters = [];
  const firstAgenda = slides.find((s) => s.layout === 'agenda' && Array.isArray(s.items) && s.items.length >= 2);
  if (firstAgenda) {
    chapters = firstAgenda.items.slice(0, 6).map((item, idx) => ({
      number: String(item.number || String(idx + 1).padStart(2, '0')).trim().padStart(2, '0'),
      label: stripDuplicateAgendaPrefix(item.title, item.number).slice(0, 14)
    }));
  } else {
    const seenChapter = new Set();
    for (const s of slides) {
      if (s.appendix || s.layout === 'cover' || s.layout === 'section' || s.layout === 'agenda' || s.layout === 'sources') continue;
      const m = /^0?(\d{1,2})\s*[/·\-—]\s*([^/·]+)$/u.exec(String(s.kicker || '').trim());
      if (!m) continue;
      const num = m[1].padStart(2, '0');
      if (seenChapter.has(num)) continue;
      seenChapter.add(num);
      chapters.push({ number: num, label: m[2].trim().slice(0, 12) });
      if (chapters.length >= 6) break;
    }
  }
  if (chapters.length < 2) chapters = [];
  if (chapters.length >= 2) {
    for (const s of slides) {
      if (s.appendix || s.layout === 'cover' || s.layout === 'section' || s.layout === 'agenda' || s.layout === 'sources') continue;
      const m = /^0?(\d{1,2})(?:\s*[/·\-—\s]|$)/u.exec(String(s.kicker || '').trim());
      if (m) {
        const num = m[1].padStart(2, '0');
        if (chapters.some((c) => c.number === num)) {
          s.activeChapterNumber = num;
        }
      }
    }
  }

  const baseFooter = cleanText(rawDeck.footer, 120) || title;
  const footer = classification && !baseFooter.startsWith(classification)
    ? `${classification}  |  ${baseFooter}`
    : baseFooter;

  return {
    title,
    subtitle: cleanText(rawDeck.subtitle ?? rawDeck.tagline ?? rawDeck.slogan ?? rawDeck.subTitle ?? rawDeck.description, 240),
    author: cleanText(
      rawDeck.author ?? rawDeck.presenter ?? rawDeck.speaker ?? rawDeck.department ?? rawDeck.organization ?? rawDeck.team
      ?? (typeof rawDeck.meta === 'string' ? rawDeck.meta : ''),
      100
    ),
    date: cleanText(rawDeck.date ?? rawDeck.version, 60),
    ...(classification ? { classification } : {}),
    ...(allowImplementationPlan ? { allowImplementationPlan: true } : {}),
    ...(chapters.length >= 2 ? { chapters } : {}),
    mainSlideCount,
    appendixSlideCount,
    footer,
    themeId: theme.id,
    theme,
    style,
    slides
  };
}

const sourceLinesOf = (sources) => sources.map((src) => {
  const parts = [src.label, src.ref && src.ref !== src.label ? src.ref : '', src.note].filter(Boolean);
  return parts.join(' — ');
});

const sourcesLayoutSpec = (count) => {
  if (count <= 8) {
    return { columns: 1, pptxPt: 12.5, lineHeight: 1.38, itemGapPx: 7, paraSpaceAfter: 6 };
  }
  if (count <= 16) {
    return { columns: 2, pptxPt: 10.0, lineHeight: 1.30, itemGapPx: 4, paraSpaceAfter: 4 };
  }
  return { columns: 2, pptxPt: 9.5, lineHeight: 1.26, itemGapPx: 3, paraSpaceAfter: 3 };
};

const VANITY_CHART_TITLE_RE = /(?:模块数|文件数|目录.*数|源码数|代码文件数|file\s*counts?|module\s*counts?|files?\s+per\s+dir)/iu;
const VANITY_CHART_CAT_RE = /^(?:src\s*根|src\s*root|根目录|root\s*dir)$/iu;
const TRADEOFF_PROMISE_RE = /(?:代价|权衡|局限|限制|风险|不足|trade-?offs?|limitations?|caveats?)/iu;
const TRADEOFF_DELIVERY_RE = /(?:代价|权衡|局限|限制|风险|不足|不适用|不该用|未实现|未落地|漂移|成本|短板|trade-?offs?|limitations?|caveats?|non-goals?)/iu;
const GENERIC_TOPIC_TITLE_RE = /^(?:背景|背景介绍|项目背景|业务背景|背景与现状|现状|现状分析|现状与挑战|现状与痛点|痛点分析|问题分析|架构|系统架构|架构设计|总体架构|技术架构|目标架构|核心架构|核心功能|功能介绍|核心机制|核心能力|核心优势|方案|方案设计|总体方案|技术方案|实施方案|实施计划|实施路线|项目计划|工作计划|行动计划|路线图|演进路线|风险分析|风险管理|风险与挑战|风险与应对|安全方案|测试方案|资源投入|预算规划|团队分工|竞品分析|行业趋势|总体目标|总结|总结与展望|展望|下一步计划|谢谢|致谢|overview|background|current\s+state|problem\s+statement|architecture|system\s+architecture|key\s+features?|implementation\s+plan|roadmap|summary|conclusion|next\s+steps?|risk\s+analysis|risks?\s*(?:&|and)\s*mitigations?|budget|resources)$/iu;
const COLLOQUIAL_EXEC_RE = /(?:干活|发疯|搞定|瞎猜|胡说|凑合|玩儿|扯皮|背锅|打脸|躺平|甩锅|大白话|黑客(?:具体)?怎么动手|拼坏事|脏记忆|拍脑袋|差不多就行|弄一下|这块儿|那块儿)/u;
const TEXT_HEAVY_LAYOUTS = new Set(['bullets', 'two-column', 'cards', 'qa-grid']);
const EXECUTIVE_THEMES = new Set(['huawei-exec', 'huawei-cloud', 'light-exec']);
const HUAWEI_THEMES = new Set(['huawei-exec', 'huawei-cloud', 'huawei-keynote']);
const HUAWEI_IMPLEMENTATION_PLAN_RE = /(?:实施计划|实施路线|落地计划|推进计划|实施排期|落地排期|分阶段实施|项目排期|implementation\s+plan|rollout\s+(?:plan|schedule))/iu;
const ANNUAL_WORK_PLAN_EXEMPT_RE = /(?:年度(?:技术演进与)?工作(?:规划|计划)|年度总结|年终复盘|明年(?:工作)?(?:规划|计划)|工作排期|annual\s+(?:work\s+)?plan)/iu;

const isVisualDeckSlide = (slide) => {
  if (slide.layout === 'composite') {
    return Array.isArray(slide.zones) && slide.zones.some((z) => COMPOSITE_VISUAL_ZONE_KINDS.has(z.kind));
  }
  return VISUAL_DIAGRAM_LAYOUTS.has(slide.layout);
};

const normalizeFreeformBody = (rawSlide, label) => {
  const cleanOptionalHex = (val) => {
    const raw = cleanText(val, 16).replace(/^#/u, '');
    if (/^[0-9a-f]{3}$/iu.test(raw)) return `#${raw.split('').map((c) => c + c).join('').toUpperCase()}`;
    if (/^[0-9a-f]{6}$/iu.test(raw)) return `#${raw.toUpperCase()}`;
    return '';
  };
  const mergedRaw = [];
  if (Array.isArray(rawSlide.containers)) {
    for (const c of rawSlide.containers) {
      if (plainObject(c)) mergedRaw.push({ ...c, shape: c.shape || c.kind || 'container' });
    }
  }
  const primaryList = Array.isArray(rawSlide.elements) && rawSlide.elements.length > 0
    ? rawSlide.elements
    : (Array.isArray(rawSlide.shapes) ? rawSlide.shapes : (Array.isArray(rawSlide.nodes) && mergedRaw.length > 0 ? rawSlide.nodes : []));
  for (const item of primaryList) {
    if (plainObject(item)) mergedRaw.push(item);
  }
  if (mergedRaw.length === 0) {
    fail(`${label}.elements requires at least 1 positioned shape or container element for freeform layout`);
  }
  const usedIds = new Set();
  const elements = mergedRaw.slice(0, 36).map((el, idx) => {
    const x = Number(el.x);
    const y = Number(el.y);
    const w = Number(el.w ?? el.width);
    const h = Number(el.h ?? el.height);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      fail(`${label}.elements[${idx}] requires finite x, y and positive w, h coordinates`);
    }
    let id = cleanText(el.id, 48) || `el_${idx + 1}`;
    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${id}_${suffix}`)) suffix += 1;
      id = `${id}_${suffix}`;
    }
    usedIds.add(id);
    const shapeSpec = resolveFreeformShapeSpec(el.shape ?? el.kind ?? el.type ?? 'roundRect');
    const borderStyleRaw = cleanText(el.borderStyle ?? el.lineStyle, 16).toLowerCase();
    const borderStyle = ['solid', 'dashed', 'dotted', 'none'].includes(borderStyleRaw)
      ? borderStyleRaw
      : (shapeSpec.isContainer ? 'dashed' : (shapeSpec.isTextOnly ? 'none' : 'solid'));
    const alignRaw = cleanText(el.align, 12).toLowerCase();
    const align = ['left', 'center', 'right'].includes(alignRaw) ? alignRaw : '';
    const fill = cleanOptionalHex(el.fill ?? el.fillColor ?? el.bg);
    const stroke = cleanOptionalHex(el.stroke ?? el.borderColor ?? el.lineColor);
    const textColor = cleanOptionalHex(el.textColor ?? el.color);
    const bullets = firstNonEmptyStringList([el.bullets, el.items], 5, 110);
    const entry = {
      id,
      shape: shapeSpec.kind,
      x,
      y,
      w,
      h,
      label: cleanText(el.label ?? el.title ?? el.text ?? el.name, 120),
      detail: cleanText(el.detail ?? el.subtitle ?? el.body ?? el.description, 160),
      ...(bullets.length ? { bullets } : {}),
      badge: cleanText(el.badge ?? el.tag, 24),
      status: cleanText(el.status ?? el.state ?? el.phase, 18),
      tone: cleanText(el.tone, 24).toLowerCase(),
      ...(fill ? { fill } : {}),
      ...(stroke ? { stroke } : {}),
      ...(textColor ? { textColor } : {}),
      borderStyle,
      ...(Number.isFinite(Number(el.borderWidth)) && Number(el.borderWidth) > 0 ? { borderWidth: Math.min(4, Math.max(0.4, Number(el.borderWidth))) } : {}),
      ...(align ? { align } : {}),
      ...(Number.isFinite(Number(el.fontSize)) && Number(el.fontSize) > 0 ? { fontSize: Math.min(28, Math.max(7, Number(el.fontSize))) } : {}),
      ...(Number.isFinite(Number(el.rotation ?? el.rotate)) ? { rotation: Number(el.rotation ?? el.rotate) } : {}),
      ...(Number.isFinite(Number(el.zIndex)) ? { zIndex: Number(el.zIndex) } : {}),
      emphasis: Boolean(el.emphasis),
      ...(el.allowOverlap === true ? { allowOverlap: true } : {})
    };
    return entry;
  });

  const rawCanvasW = Number(rawSlide.canvas?.width ?? rawSlide.canvas?.w);
  const rawCanvasH = Number(rawSlide.canvas?.height ?? rawSlide.canvas?.h);
  const canvas = (Number.isFinite(rawCanvasW) && rawCanvasW > 0 && Number.isFinite(rawCanvasH) && rawCanvasH > 0)
    ? { width: rawCanvasW, height: rawCanvasH }
    : undefined;

  const rawEdges = Array.isArray(rawSlide.edges) && rawSlide.edges.length > 0
    ? rawSlide.edges
    : (Array.isArray(rawSlide.connectors) ? rawSlide.connectors : (Array.isArray(rawSlide.arrows) ? rawSlide.arrows : (Array.isArray(rawSlide.lines) ? rawSlide.lines : [])));
  const edges = rawEdges.slice(0, 40).map((edge) => {
    if (!plainObject(edge)) return null;
    const from = cleanText(edge.from ?? edge.source, 48);
    const to = cleanText(edge.to ?? edge.target, 48);
    if (!from || !to) return null;
    const rawFromPort = cleanText(edge.fromPort, 12).toLowerCase();
    const rawToPort = cleanText(edge.toPort, 12).toLowerCase();
    const routingRaw = cleanText(edge.routing, 16).toLowerCase();
    const arrowRaw = cleanText(edge.arrow, 16).toLowerCase();
    const styleRaw = cleanText(edge.style ?? edge.type, 16).toLowerCase();
    const color = cleanOptionalHex(edge.color ?? edge.stroke);
    const rawWps = Array.isArray(edge.waypoints) ? edge.waypoints : (Array.isArray(edge.points) ? edge.points : []);
    const waypoints = rawWps.slice(0, 8)
      .map((pt) => (plainObject(pt) && Number.isFinite(Number(pt.x)) && Number.isFinite(Number(pt.y))
        ? { x: Number(pt.x), y: Number(pt.y) }
        : null))
      .filter(Boolean);
    return {
      from,
      to,
      label: cleanText(edge.label ?? edge.text ?? edge.detail ?? edge.note, 80),
      ...(['auto', 'top', 'bottom', 'left', 'right'].includes(rawFromPort) ? { fromPort: rawFromPort } : {}),
      ...(['auto', 'top', 'bottom', 'left', 'right'].includes(rawToPort) ? { toPort: rawToPort } : {}),
      routing: routingRaw === 'straight' ? 'straight' : 'orthogonal',
      style: edge.dashed === true ? 'dashed' : (['dashed', 'dotted'].includes(styleRaw) ? styleRaw : 'solid'),
      ...(edge.dashed === true ? { dashed: true } : {}),
      ...(['end', 'both', 'start', 'none'].includes(arrowRaw) ? { arrow: arrowRaw } : {}),
      bidirectional: edge.bidirectional === true || arrowRaw === 'both',
      tone: cleanText(edge.tone, 24).toLowerCase(),
      ...(color ? { color } : {}),
      ...(Number.isFinite(Number(edge.width)) && Number(edge.width) > 0 ? { width: Math.min(4.5, Math.max(0.75, Number(edge.width))) } : {}),
      ...(waypoints.length ? { waypoints } : {})
    };
  }).filter(Boolean);

  const legend = Array.isArray(rawSlide.legend) ? rawSlide.legend.slice(0, 6).map((item) => {
    if (typeof item === 'string') {
      const text = cleanText(item, 36);
      return text ? { label: text, tone: 'neutral', style: 'baseline' } : null;
    }
    if (!plainObject(item)) return null;
    const text = cleanText(item.label ?? item.title ?? item.name, 36);
    if (!text) return null;
    const rawStyle = cleanText(item.style ?? item.type ?? 'solid', 16).toLowerCase();
    const style = ['dashed', 'emphasis', 'evolution', 'baseline', 'solid'].includes(rawStyle)
      ? rawStyle
      : (item.dashed ? 'dashed' : 'solid');
    return {
      label: text,
      tone: cleanText(item.tone, 24).toLowerCase(),
      style
    };
  }).filter(Boolean) : [];

  return {
    ...(canvas ? { canvas } : {}),
    elements,
    edges,
    ...(legend.length ? { legend } : {})
  };
};

const validateFreeformSpec = (slideIndex, spec, addWarning, label = 'freeform', opts = {}) => {
  const validIds = new Set((spec.elements || []).map((e) => e.id).filter(Boolean));
  for (const edge of spec.edges || []) {
    if (!validIds.has(edge.from) || !validIds.has(edge.to)) {
      addWarning(slideIndex, 'DANGLING_EDGE', `Slide ${slideIndex} ${label} edge "${edge.from} -> ${edge.to}" references an unknown element id.`);
    }
  }
  const ffLayout = computeFreeformLayout(spec, opts.topY ?? 1.46, opts.contentH ?? 5.26, opts);
  for (const ov of ffLayout.overlappingElements) {
    addWarning(
      slideIndex,
      'FREEFORM_NODE_OVERLAP',
      `Slide ${slideIndex} ${label} elements "${ov.a}" (${ov.aLabel}) and "${ov.b}" (${ov.bLabel}) overlap (${Math.round(ov.overlapRatio * 100)}%); adjust x/y/w/h via presentation.patch (op="patch_diagram", updateNodes).`
    );
  }
};

const validateTopologyEdges = (slideIndex, spec, addWarning, label = 'topology') => {
  const validIds = new Set();
  for (const st of spec.stages || []) {
    if (st.id) validIds.add(st.id);
    for (const n of st.nodes || []) {
      if (n.id) validIds.add(n.id);
    }
  }
  if (spec.bottomBar) {
    if (spec.bottomBar.id) validIds.add(spec.bottomBar.id);
    for (const n of spec.bottomBar.nodes || []) {
      if (n.id) validIds.add(n.id);
    }
  }
  for (const edge of spec.edges || []) {
    if (!validIds.has(edge.from) || !validIds.has(edge.to)) {
      addWarning(slideIndex, 'DANGLING_EDGE', `Slide ${slideIndex} ${label} edge "${edge.from} -> ${edge.to}" references an unknown stage/node id.`);
    }
  }
};

const pillVisualUnits = (text) => {
  let units = 0;
  for (const ch of stripRichMarks(text)) {
    const code = ch.charCodeAt(0);
    if (code > 0x2e80) units += 1.0;
    else if ((code >= 65 && code <= 90) || ch === '_') units += 0.72;
    else if ((code >= 48 && code <= 57) || '/+%&@#='.includes(ch)) units += 0.62;
    else units += 0.56;
  }
  return units;
};

const redundantAgendaPrefixRegex = (number) => {
  const numStr = String(number ?? '').trim();
  if (!/^\d{1,2}$/u.test(numStr)) return null;
  const intVal = Number.parseInt(numStr, 10);
  const padded = String(intVal).padStart(2, '0');
  const pattern = padded === String(intVal) ? padded : `(?:${padded}|${intVal})`;
  return new RegExp(`^${pattern}(?:\\s+|[.、:：\\-—·]\\s*)`, 'u');
};

const stripDuplicateAgendaPrefix = (title, number) => {
  const raw = String(title ?? '').trim();
  const re = redundantAgendaPrefixRegex(number);
  if (!re) return raw;
  const stripped = raw.replace(re, '').trim();
  return stripped || raw;
};

const computeAgendaLayout = (slide, topY, contentBottomY) => {
  const count = slide.items.length;
  const contentH = contentBottomY - topY;
  // Keep <=5 items in a clean single-column stack to avoid a lopsided 2+2+1 orphan hole.
  const twoCol = count > 5;
  const cols = twoCol ? 2 : 1;
  const rows = Math.ceil(count / cols);
  const colW = twoCol ? 5.75 : 11.88;
  const gapX = 0.38;
  const gapY = count >= 5 && !twoCol ? 0.16 : 0.22;
  const maxCardH = twoCol ? 1.24 : (count === 5 ? 0.96 : 1.18);
  const cardH = Math.min(maxCardH, (contentH - gapY * (rows - 1)) / rows);
  const totalH = cardH * rows + gapY * (rows - 1);
  const startY = topY + Math.max(0, (contentH - totalH) * 0.26);
  return { twoCol, cols, rows, colW, gapX, gapY, cardH, startY };
};

const computeMetricsLayout = (slide, topY, contentBottomY, scale) => {
  const cursorY = slide.lead ? topY + 0.64 : topY;
  const availH = contentBottomY - cursorY;
  const pt = (size) => Math.round(size * scale * 10) / 10;
  const count = Math.max(1, slide.metrics.length);
  const cardW = (11.88 - 0.26 * (count - 1)) / count;
  const maxDetailLines = Math.max(
    0,
    ...slide.metrics.map((m) => (m.detail ? estimateWrappedLines(m.detail, cardW - 0.44, pt(11.5)) : 0))
  );
  const maxLabelLines = Math.max(
    1,
    ...slide.metrics.map((m) => estimateWrappedLines(m.label, cardW - 0.44, pt(13.5)))
  );
  const fittedCardH = Math.min(
    2.36,
    Math.max(1.74, 1.06 + (maxLabelLines * pt(13.5) * 1.28) / 72 + (maxDetailLines > 0 ? 0.16 + (maxDetailLines * pt(11.5) * 1.32) / 72 : 0) + 0.28)
  );
  if (!slide.bullets.length) {
    const cardH = Math.min(2.50, Math.max(fittedCardH, Math.min(2.25, availH * 0.56)));
    const cardY = cursorY + Math.max(0.08, (availH - cardH) * 0.30);
    return { cursorY, cardY, cardH, bulletY: 0, bulletH: 0 };
  }
  const estBulletH = estimateBulletsHeightIn(slide.bullets, 11.35, pt(13.5), 1.38, 0.12) + 0.46;
  const gapY = 0.28;
  const maxBulletH = Math.max(0.85, availH - fittedCardH - gapY - 0.04);
  const bulletH = Math.min(maxBulletH, Math.max(1.18, estBulletH));
  const cardH = Math.min(fittedCardH, Math.max(1.68, availH - bulletH - gapY - 0.04));
  const totalH = cardH + gapY + bulletH;
  const cardY = cursorY + Math.max(0, (availH - totalH) * 0.30);
  const bulletY = cardY + cardH + gapY;
  return { cursorY, cardY, cardH, bulletY, bulletH };
};

const computeTwoColumnLayout = (slide, topY, contentBottomY, scale) => {
  const contentH = contentBottomY - topY;
  const colW = 5.76;
  const gap = 0.36;
  const pt = (size) => Math.round(size * scale * 10) / 10;
  const estColH = (col) => {
    let h = 0.24;
    if (col.badge) h += 0.28;
    if (col.heading) h += 0.54;
    const items = col.bullets.length ? col.bullets : (col.body ? [col.body] : []);
    if (items.length) {
      h += estimateBulletsHeightIn(items, colW - 0.56, pt(14), 1.36, col.bullets.length ? 0.12 : 0.06);
    }
    return h + 0.26;
  };
  const neededH = Math.max(estColH(slide.left), estColH(slide.right));
  const colH = Math.min(contentH, Math.max(Math.min(contentH, 2.65), neededH + 0.12));
  const startY = topY + Math.max(0, (contentH - colH) * 0.26);
  return { colW, gap, colH, startY };
};

const computeCardsLayout = (slide, topY, contentBottomY, scale) => {
  const contentH = contentBottomY - topY;
  const isGrid2x2 = slide.cards.length === 4;
  const cols = isGrid2x2 ? 2 : slide.cards.length;
  const rows = isGrid2x2 ? 2 : 1;
  const gapX = 0.30;
  const gapY = 0.26;
  const cardW = (11.88 - gapX * (cols - 1)) / cols;
  const maxCardH = (contentH - gapY * (rows - 1)) / rows;
  const pt = (size) => Math.round(size * scale * 10) / 10;
  const estCardH = (card) => {
    let h = 0.22;
    if (card.badge || iconGlyphOf(card.icon, '')) h += 0.36;
    if (card.title) h += 0.42;
    const textW = cardW - 0.48;
    if (card.bullets.length) {
      if (card.body) h += (estimateWrappedLines(card.body, textW, pt(12.5)) * pt(12.5) * 1.36) / 72 + 0.10;
      h += estimateBulletsHeightIn(card.bullets, textW, pt(12.5), 1.36, 0.09);
    } else if (card.body) {
      h += (estimateWrappedLines(card.body, textW, pt(13)) * pt(13) * 1.40) / 72 + 0.10;
    }
    h += card.tag ? 0.50 : 0.24;
    return h + 0.18;
  };
  const maxNeededH = Math.max(...slide.cards.map(estCardH));
  const minCardH = isGrid2x2 ? 1.82 : 2.75;
  const cardH = Math.min(maxCardH, Math.max(Math.min(maxCardH, minCardH), maxNeededH));
  const totalGridH = cardH * rows + gapY * (rows - 1);
  const startY = topY + Math.max(0, (contentH - totalGridH) * 0.28);
  return { isGrid2x2, cols, rows, gapX, gapY, cardW, cardH, maxCardH, startY };
};

const computeSummaryLayout = (slide, topY, contentBottomY, scale) => {
  const contentH = contentBottomY - topY;
  const hasHighlight = Boolean(slide.highlight);
  const leftW = hasHighlight ? 7.65 : 11.88;
  const itemGap = 0.16;
  const itemH = Math.min(1.12, (contentH - itemGap * (slide.takeaways.length - 1)) / slide.takeaways.length);
  const totalItemsH = itemH * slide.takeaways.length + itemGap * (slide.takeaways.length - 1);
  const startY = topY + Math.max(0, (contentH - totalItemsH) * 0.22);
  let highlightY = startY;
  let highlightH = totalItemsH;
  if (hasHighlight) {
    const pt = (size) => Math.round(size * scale * 10) / 10;
    const rightW = 11.88 - leftW - 0.35;
    let estHlH = 0.96;
    if (slide.highlight.body) {
      estHlH += (estimateWrappedLines(slide.highlight.body, rightW - 0.52, pt(14)) * pt(14) * 1.42) / 72 + 0.18;
    }
    if (slide.highlight.bullets?.length) {
      estHlH += estimateBulletsHeightIn(slide.highlight.bullets, rightW - 0.52, pt(13), 1.38, 0.14);
    }
    estHlH += 0.34;
    if (estHlH > totalItemsH + 0.12) {
      highlightY = topY;
      highlightH = Math.min(contentH, Math.max(totalItemsH, estHlH));
    } else {
      highlightY = startY;
      highlightH = Math.min(contentBottomY - startY, Math.max(totalItemsH, estHlH));
    }
  }
  return { hasHighlight, leftW, itemGap, itemH, totalItemsH, startY, highlightY, highlightH };
};

const computeSourcesLayout = (slide, topY, contentBottomY, scale) => {
  const contentH = contentBottomY - topY;
  const lines = sourceLinesOf(slide.sources);
  const spec = sourcesLayoutSpec(lines.length);
  const pt = (size) => Math.round(size * scale * 10) / 10;
  const itemGapIn = spec.itemGapPx / 96;
  const columns = spec.columns === 2
    ? [lines.slice(0, Math.ceil(lines.length / 2)), lines.slice(Math.ceil(lines.length / 2))]
    : [lines];
  const colW = spec.columns === 2 ? 5.52 : 11.3;
  const estListH = Math.max(
    ...columns.map((colLines) => estimateBulletsHeightIn(colLines, colW, pt(spec.pptxPt), spec.lineHeight, itemGapIn))
  );
  const panelH = Math.min(contentH, Math.max(Math.min(contentH, 2.35), estListH + 0.44));
  const panelY = topY + Math.max(0, (contentH - panelH) * 0.22);
  return { lines, spec, panelY, panelH };
};

export const computeCompositeGridLayout = (slide, topY, contentBottomY) => {
  const zones = Array.isArray(slide?.zones) ? slide.zones : [];
  const canvasX = 0.72;
  const canvasW = 11.88;
  const cols = 12;
  const colGap = 0.22;
  const rowGap = 0.20;
  const unitW = (canvasW - colGap * (cols - 1)) / cols;
  const rowCount = Math.max(1, Math.min(4, zones.reduce((acc, z) => Math.max(acc, (z.row || 1) + (z.rowSpan || 1) - 1), 1)));
  const contentH = Math.max(1.2, contentBottomY - topY);
  const availH = Math.max(0.8, contentH - rowGap * (rowCount - 1));

  let weights = Array.isArray(slide?.grid?.rowWeights) && slide.grid.rowWeights.length >= rowCount
    ? slide.grid.rowWeights.slice(0, rowCount).map((n) => Math.max(0.2, Number(n) || 1))
    : null;
  if (!weights) {
    weights = Array.from({ length: rowCount }, (_, idx) => {
      const r = idx + 1;
      const singleRowZones = zones.filter((z) => z.row === r && (z.rowSpan || 1) === 1);
      if (singleRowZones.length > 0 && singleRowZones.every((z) => z.kind === 'callout')) return 0.78;
      if (singleRowZones.length > 0 && singleRowZones.every((z) => z.kind === 'kpi-strip')) return 1.24;
      return 3.20;
    });
  }
  const weightSum = weights.reduce((acc, w) => acc + w, 0) || 1;
  const rowRects = [];
  let cursorY = topY;
  for (let i = 0; i < rowCount; i += 1) {
    const h = availH * (weights[i] / weightSum);
    rowRects.push({ row: i + 1, y: cursorY, h });
    cursorY += h + rowGap;
  }

  const placedZones = zones.map((zone, idx) => {
    const startCol = Math.max(1, Math.min(cols, zone.col || 1));
    const endCol = Math.max(startCol, Math.min(cols, (zone.col || 1) + (zone.colSpan || 1) - 1));
    const startRow = Math.max(1, Math.min(rowCount, zone.row || 1));
    const endRow = Math.max(startRow, Math.min(rowCount, (zone.row || 1) + (zone.rowSpan || 1) - 1));
    const x = canvasX + (startCol - 1) * (unitW + colGap);
    const w = (endCol - startCol + 1) * unitW + (endCol - startCol) * colGap;
    const y = rowRects[startRow - 1].y;
    const lastRect = rowRects[endRow - 1];
    const h = (lastRect.y + lastRect.h) - y;
    const outOfBounds = (zone.col || 1) < 1
      || ((zone.col || 1) + (zone.colSpan || 1) - 1) > cols
      || (zone.row || 1) < 1
      || ((zone.row || 1) + (zone.rowSpan || 1) - 1) > 4;
    return { index: idx, zone, x, y, w, h, outOfBounds };
  });

  return { rowCount, rowRects, placedZones, unitW, colGap, rowGap };
};

const computeFlowLayout = (slide, topY, contentBottomY, style, scale) => {
  const count = slide.steps.length;
  const arrowW = 0.34;
  const stepW = (11.88 - arrowW * (count - 1)) / count;
  const contentH = contentBottomY - topY;
  const isExec = style?.headerStyle === 'executive';
  const pt = (size) => Math.round(size * scale * 10) / 10;
  const maxAllowedH = slide.callout
    ? Math.min(3.55, contentH - 1.15)
    : (isExec ? Math.min(3.65, contentH - 0.30) : contentH - 0.25);
  const maxDetailH = Math.max(
    0.45,
    ...slide.steps.map((step) => {
      const detailLines = step.detail ? estimateWrappedLines(step.detail, stepW - 0.36, pt(12)) : 0;
      const titleLines = estimateWrappedLines(step.title, stepW - 0.36, pt(14.5));
      return (titleLines * pt(14.5) * 1.28) / 72 + (detailLines * pt(12) * 1.38) / 72;
    })
  );
  const headerChromeH = isExec ? 1.04 : 0.96;
  const contentFittedH = Math.max(2.10, headerChromeH + maxDetailH + 0.34);
  const stepH = Math.min(maxAllowedH, contentFittedH);
  if (slide.callout) {
    const calloutH = Math.min(0.86, Math.max(0.64, contentBottomY - 0.04 - (topY + stepH + 0.24)));
    const groupH = stepH + 0.24 + calloutH;
    const stepY = topY + Math.max(0, (contentH - groupH) * 0.32);
    const calloutY = stepY + stepH + 0.24;
    return { arrowW, stepW, stepH, stepY, calloutY, calloutH };
  }
  const stepY = topY + Math.max(0.08, (contentH - stepH) * 0.36);
  return { arrowW, stepW, stepH, stepY, calloutY: 0, calloutH: 0 };
};

// ---------- Static Layout & Hygiene Audit ----------

const estimateWrappedLines = (text, boxWidthIn, fontSizePt) => {
  const usableWidthPt = Math.max(40, (boxWidthIn - 0.25) * 72);
  const charsPerLine = Math.max(8, Math.floor(usableWidthPt / (fontSizePt * 1.05)));
  return Math.max(1, Math.ceil(visualUnits(text) / charsPerLine));
};

const estimateBulletsHeightIn = (bullets, boxWidthIn, fontSizePt, lineSpacing = 1.38, itemGapIn = 0.14) => {
  let height = 0;
  for (const item of bullets) {
    const lines = estimateWrappedLines(item, boxWidthIn, fontSizePt);
    height += (lines * fontSizePt * lineSpacing) / 72 + itemGapIn;
  }
  return height;
};

export const BLOCKING_AUDIT_CODES = Object.freeze(new Set([
  'ESTIMATED_OVERFLOW',
  'DANGLING_EDGE',
  'FREEFORM_NODE_OVERLAP',
  'FLOWCHART_EDGE_CROSSES_NODE',
  'RAW_MARKDOWN_IN_PLAIN_TEXT',
  'GENERIC_TOPIC_TITLE',
  'DOUBLE_BOTTOM_BANNER',
  'TITLE_COUNT_MISMATCH',
  'COMPARISON_POLARITY_INVERTED',
  'SEQUENCE_UNCLOSED_HANDOFF',
  'DIAGRAM_SVG_LEGIBILITY',
  'CHART_VANITY_COUNT',
  'CHART_EXTREME_SKEW',
  'SECTION_NUMBERING_CONFLICT',
  'TIER_LABEL_COLLISION',
  'ARCH_LAYER_REF_UNLABELED',
  'PROMISE_DELIVERY_GAP',
  'REDUNDANT_PREFIX',
  'SOURCES_DENSE_WALL',
  'ANNUAL_MISSING_UNFINISHED_CARRYOVER',
  'ANNUAL_MISSING_INDUSTRY_TRENDS',
  'COMPOSITE_ZONE_OVERLAP',
  'COMPOSITE_GRID_OUT_OF_BOUNDS',
  'SLIDE_PLACEHOLDER_CONTENT',
  'HIGH_LEVEL_DECK_LACKS_GRANULARITY'
]));

export function auditDeckSpec(rawDeck) {
  const deck = rawDeck?.theme && rawDeck?.style && Array.isArray(rawDeck?.slides) && rawDeck.slides[0]?.index
    ? rawDeck
    : normalizeDeckSpec(rawDeck);
  const warnings = [];
  const addWarning = (slide, code, message) => warnings.push({
    slide,
    code,
    severity: BLOCKING_AUDIT_CODES.has(code) ? 'blocking' : 'advisory',
    message
  });
  const isCompact = deck.style?.density === 'compact';
  const isExecutive = deck.style?.headerStyle === 'executive';
  const titleLimit = isExecutive || isCompact ? 34 : 24;
  const maxBulletsSoft = isCompact ? 7 : 6;
  const bodyScale = isCompact ? 0.9 : 1;

  let streakLayout = null;
  let streakCount = 0;
  let textHeavyStreak = 0;
  let flaggedTextHeavy = false;
  let takeawaySlideCount = 0;
  let bodySlideCount = 0;
  let missingKickerCount = 0;
  const sectionNumbers = [];
  const kickerChapterNumbers = [];
  const isExecutiveTheme = EXECUTIVE_THEMES.has(deck.themeId);
  const exemptImplPlan = Boolean(deck.allowImplementationPlan) || ANNUAL_WORK_PLAN_EXEMPT_RE.test(`${deck.title || ''} ${deck.subtitle || ''}`);
  const sectionSlideCount = deck.slides.filter((s) => s.layout === 'section').length;
  const mainContentTotal = deck.slides.filter((s) => !s.appendix).length;

  const checkBulletLength = (slideIndex, list, label = 'bullet') => {
    for (const item of list) {
      if (visualUnits(item) > 34) {
        addWarning(slideIndex, 'BULLET_TOO_LONG', `Slide ${slideIndex} has a dense ${label} (${Math.round(visualUnits(item))} visual units); tighten to "**关键词**：短说明" (<=26 CJK chars) and move extra detail to speaker notes.`);
        break;
      }
    }
  };

  for (const slide of deck.slides) {
    if (slide.layout === 'section' && /^\d{1,2}$/u.test(slide.number || '')) {
      sectionNumbers.push(Number.parseInt(slide.number, 10));
    }
    if (slide.layout !== 'cover' && slide.layout !== 'section' && slide.layout !== 'sources') {
      bodySlideCount += 1;
      if (slide.takeaway || (slide.layout === 'table' && slide.summary)) takeawaySlideCount += 1;
      if (!slide.kicker) {
        missingKickerCount += 1;
      } else {
        const chapterMatch = /^0?(\d{1,2})\s*[/·\-—]/u.exec(slide.kicker.trim());
        if (chapterMatch) kickerChapterNumbers.push(Number.parseInt(chapterMatch[1], 10));
        const kickerTrim = slide.kicker.trim();
        if (
          kickerTrim.length >= 2
          && kickerTrim.length <= 12
          && !/^\d/u.test(kickerTrim)
          && (slide.title.startsWith(`${kickerTrim}：`) || slide.title.startsWith(`${kickerTrim}:`))
        ) {
          addWarning(slide.index, 'REDUNDANT_PREFIX', `Slide ${slide.index} title repeats its kicker "${kickerTrim}：" at the start; remove the duplicate prefix.`);
        }
      }
    }
    if (visualUnits(slide.title) > (slide.layout === 'cover' ? 32 : titleLimit)) {
      addWarning(slide.index, 'TITLE_TOO_LONG', `Slide ${slide.index} title may wrap or feel dense (${slide.title.length} chars).`);
    }
    if (slide.layout === 'cover' && deck.style.coverStyle === 'executive') {
      const coverUnits = visualUnits(slide.title);
      if (coverUnits > 18.7 && coverUnits <= 21.5) {
        addWarning(slide.index, 'COVER_TITLE_ORPHAN_WRAP', `Slide ${slide.index} executive cover title (${coverUnits.toFixed(1)} visual units) risks wrapping 1-2 orphan chars onto line 2; tighten to <=16 CJK chars and place qualifiers in subtitle.`);
      }
    }
    const plainTextFields = [
      ['title', slide.title],
      ['subtitle', slide.subtitle],
      ['kicker', slide.kicker],
      ...(slide.layout === 'agenda' && Array.isArray(slide.items)
        ? slide.items.map((it, idx) => [`agenda.items[${idx}].title`, it?.title])
        : []),
      ...(slide.layout === 'flowchart' && Array.isArray(slide.nodes)
        ? slide.nodes.map((n, idx) => [`flowchart.nodes[${idx}].label`, n?.label])
        : []),
      ...(slide.layout === 'architecture' && Array.isArray(slide.layers)
        ? slide.layers.flatMap((l, li) => [
            [`architecture.layers[${li}].title`, l?.title],
            ...(Array.isArray(l?.groups)
              ? l.groups.flatMap((g, gi) => [
                  [`architecture.layers[${li}].groups[${gi}].title`, g?.title],
                  ...(Array.isArray(g?.nodes) ? g.nodes.map((n, ni) => [`architecture.layers[${li}].groups[${gi}].nodes[${ni}].label`, n?.label]) : [])
                ])
              : []),
            ...(Array.isArray(l?.nodes) ? l.nodes.map((n, ni) => [`architecture.layers[${li}].nodes[${ni}].label`, n?.label]) : [])
          ])
        : [])
    ];
    const rawMdHit = plainTextFields.find(([, val]) => typeof val === 'string' && /\*\*[^*\n]+\*\*/u.test(val));
    if (rawMdHit) {
      addWarning(slide.index, 'RAW_MARKDOWN_IN_PLAIN_TEXT', `Slide ${slide.index} ${rawMdHit[0]} contains literal "**...**" markdown which is not parsed in plain-text fields; remove the asterisks.`);
    }
    // Placeholder leakage check (preserves [待校准] honesty markers)
    const slideVisibleText = [
      slide.title, slide.subtitle, slide.kicker, slide.callout && typeof slide.callout === 'string' ? slide.callout : [slide.callout?.title, slide.callout?.body].filter(Boolean).join(' '),
      slide.takeaway, slide.summary, slide.verdict, slide.decision,
      slide.left?.heading, slide.left?.body, ...(slide.left?.bullets || []),
      slide.right?.heading, slide.right?.body, ...(slide.right?.bullets || []),
      ...(slide.topBullets || []), ...(slide.bottomBullets || []),
      ...(slide.bullets || []), ...(slide.takeaways || []),
      ...(slide.columns || []), ...(slide.rows || []).flat(),
      ...(slide.pairs || []).map((p) => `${p.topic} ${p.left} ${p.leftDetail} ${p.right} ${p.rightDetail}`),
      ...(slide.cards || []).map((c) => `${c.title} ${c.body} ${(c.bullets || []).join(' ')}`),
      ...(slide.pillars || []).map((p) => `${p.title} ${p.detail} ${(p.bullets || []).join(' ')}`),
      ...(slide.items || []).map((i) => `${i.title || i.question || ''} ${i.detail || i.answer || ''}`),
      ...(slide.zones || []).flatMap((z) => [z.title, z.body, ...(z.bullets || []), ...(z.rows || []).flat()])
    ].filter(Boolean).join(' ');
    const placeholderHit = SLIDE_PLACEHOLDER_RE.exec(slideVisibleText);
    if (placeholderHit) {
      addWarning(
        slide.index,
        'SLIDE_PLACEHOLDER_CONTENT',
        `Slide ${slide.index} contains unfinished placeholder text ("${placeholderHit[0]}"); never leave "(待补充)" or TBD placeholders on executive slides—ask the user via user.clarify for the concrete baseline/deliverable facts, or ground from verified workspace/web evidence.`
      );
    }

    if (slide.layout !== 'cover' && slide.layout !== 'section' && slide.layout !== 'agenda' && slide.layout !== 'sources') {
      const cleanSlideTitle = String(slide.title || '').trim();
      const exemptSingleSketchTitle = deck.slides.length <= 2 && slide.layout === 'freeform';
      if (!exemptSingleSketchTitle && GENERIC_TOPIC_TITLE_RE.test(cleanSlideTitle)) {
        addWarning(slide.index, 'GENERIC_TOPIC_TITLE', `Slide ${slide.index} title "${cleanSlideTitle}" is a bare topic label rather than a conclusion-first Action Title; rewrite to state the key judgment or quantified outcome.`);
      }
      if (isExecutiveTheme) {
        const execSampleText = [
          slide.title,
          slide.subtitle,
          slide.callout && typeof slide.callout === 'string' ? slide.callout : slide.callout?.body,
          slide.takeaway,
          slide.verdict,
          slide.decision,
          ...(slide.bullets || []),
          ...(slide.takeaways || []),
          ...(slide.left?.bullets || []),
          ...(slide.right?.bullets || []),
          ...(slide.cards || []).flatMap((c) => [c.title, c.body, ...(c.bullets || [])]),
          ...(slide.pillars || []).flatMap((p) => [p.title, p.detail, ...(p.bullets || [])])
        ].filter(Boolean).join(' ');
        const slangHit = COLLOQUIAL_EXEC_RE.exec(execSampleText);
        if (slangHit) {
          addWarning(slide.index, 'EXECUTIVE_TONE_COLLOQUIAL', `Slide ${slide.index} contains colloquial wording ("${slangHit[0]}") unsuitable for executive presentations; replace with formal analytical/engineering language.`);
        }
      }
      if (slide.appendix) {
        streakLayout = null;
        streakCount = 0;
        textHeavyStreak = 0;
      } else if (slide.layout === streakLayout) {
        streakCount += 1;
        if (streakCount >= 3) {
          addWarning(slide.index, 'REPETITIVE_LAYOUT', `3+ consecutive slides use "${slide.layout}" layout; vary layout for readability.`);
        }
      } else {
        streakLayout = slide.layout;
        streakCount = 1;
      }
      if (!slide.appendix && TEXT_HEAVY_LAYOUTS.has(slide.layout)) {
        textHeavyStreak += 1;
        if (deck.slides.length >= 8 && textHeavyStreak >= 4 && !flaggedTextHeavy) {
          const visualSuggestions = HUAWEI_THEMES.has(deck.themeId)
            ? 'topology, matrix, architecture, sequence, chart, metrics, or comparison'
            : 'topology, roadmap, matrix, architecture, sequence, chart, metrics, or comparison';
          addWarning(slide.index, 'CONSECUTIVE_TEXT_HEAVY', `Slide ${slide.index} is the ${textHeavyStreak}th consecutive text-heavy slide; break visual monotony with ${visualSuggestions}.`);
          flaggedTextHeavy = true;
        }
      } else if (!slide.appendix) {
        textHeavyStreak = 0;
      }
      if (
        HUAWEI_THEMES.has(deck.themeId)
        && !exemptImplPlan
        && (slide.layout === 'roadmap' || HUAWEI_IMPLEMENTATION_PLAN_RE.test(`${slide.kicker || ''} ${slide.title || ''}`))
      ) {
        addWarning(
          slide.index,
          'HUAWEI_IMPLEMENTATION_PLAN_OMIT',
          `Slide ${slide.index} includes an implementation plan/schedule ("${slide.title}"); Huawei-style decks do not need implementation plans—remove this slide or refocus on architecture, tradeoffs, and value.`
        );
      }
    }

    if (
      (slide.takeaway && slide.callout && ['diagram', 'chart', 'flow', 'architecture', 'topology', 'flowchart', 'sequence', 'roadmap', 'matrix'].includes(slide.layout))
      || (slide.layout === 'executive-summary' && slide.takeaway && slide.decision)
    ) {
      addWarning(slide.index, 'DOUBLE_BOTTOM_BANNER', `Slide ${slide.index} sets both callout and slide.takeaway, creating duplicate conclusion banners; keep only one.`);
    }
    const takeawayReserve = slide.takeaway ? 0.68 : 0;
    if (slide.layout === 'agenda') {
      const dupItem = slide.items.find((item) => {
        const re = redundantAgendaPrefixRegex(item.number);
        return Boolean(re && re.test(item.title));
      });
      if (dupItem) {
        addWarning(slide.index, 'REDUNDANT_PREFIX', `Slide ${slide.index} agenda item "${dupItem.title}" repeats its own index "${dupItem.number}"; omit the leading number from item.title.`);
      }
    } else if (slide.layout === 'bullets') {
      if (slide.bullets.length > maxBulletsSoft) {
        addWarning(slide.index, 'TOO_MANY_BULLETS', `Slide ${slide.index} has ${slide.bullets.length} bullets (recommended <= ${maxBulletsSoft - 1}).`);
      }
      checkBulletLength(slide.index, slide.bullets);
      const boxW = slide.callout ? 7.6 : 11.7;
      const estimated = estimateBulletsHeightIn(slide.bullets, boxW, 15 * bodyScale);
      const maxH = 4.9 - takeawayReserve;
      if (estimated > maxH) {
        addWarning(slide.index, 'ESTIMATED_OVERFLOW', `Slide ${slide.index} bullets likely overflow content area (est. ${estimated.toFixed(1)}in > ${maxH.toFixed(1)}in).`);
      }
      const totalUnits = visualUnits(slide.body) + slide.bullets.reduce((acc, b) => acc + visualUnits(b), 0);
      if (totalUnits > 220) {
        addWarning(slide.index, 'SLIDE_TOO_WORDY', `Slide ${slide.index} body text is dense (${Math.round(totalUnits)} visual units); compress into shorter scannable points or switch to cards/qa-grid.`);
      }
    } else if (slide.layout === 'executive-summary') {
      slide.pillars.forEach((p, idx) => {
        checkBulletLength(slide.index, p.bullets || [], `pillar #${idx + 1} bullet`);
        const totalPillarUnits = visualUnits(p.detail) + (p.bullets || []).reduce((acc, b) => acc + visualUnits(b), 0);
        if (totalPillarUnits < 14 && !p.metric) {
          addWarning(slide.index, 'PANEL_SPARSE_VOID', `Slide ${slide.index} executive-summary pillar #${idx + 1} ("${p.title}") is sparse; add a metric or 2-3 concrete bullets.`);
        }
      });
    } else if (slide.layout === 'roadmap') {
      if (slide.tracks.length > 6) {
        addWarning(slide.index, 'ESTIMATED_OVERFLOW', `Slide ${slide.index} roadmap has ${slide.tracks.length} tracks; keep <=6 tracks per slide for legibility.`);
      }
      if (slide.tracks.every((t) => !t.owner) && deck.slides.length >= 10) {
        addWarning(slide.index, 'SP_BP_MISSING_RACI', `Slide ${slide.index} roadmap tracks omit owner/RACI labels; add track.owner ("主责团队") for executive accountability.`);
      }
    } else if (slide.layout === 'matrix') {
      slide.quadrants.forEach((q, idx) => {
        checkBulletLength(slide.index, q.items || [], `quadrant #${idx + 1} item`);
        const estH = estimateBulletsHeightIn([...(q.body ? [q.body] : []), ...(q.items || [])], 5.1, 12.5 * bodyScale, 1.32, 0.06);
        if (estH > 1.75) {
          addWarning(slide.index, 'ESTIMATED_OVERFLOW', `Slide ${slide.index} matrix quadrant #${idx + 1} ("${q.title}") may overflow; keep <=3 concise bullets per quadrant.`);
        }
      });
    } else if (slide.layout === 'metrics') {
      const tooLongMetric = slide.metrics.find((m) => visualUnits(m.value) > 9.5);
      if (tooLongMetric) {
        addWarning(slide.index, 'METRICS_VALUE_TOO_LONG', `Slide ${slide.index} metric value "${tooLongMetric.value}" is too long for a hero KPI numeral; keep metric.value crisp (<=8 chars) and move qualifiers to label/detail/delta.`);
      }
      checkBulletLength(slide.index, slide.bullets, 'metrics bullet');
    } else if (slide.layout === 'two-column') {
      let totalUnits = 0;
      let maxColItems = 0;
      const sideStats = [];
      for (const [side, col] of [['left', slide.left], ['right', slide.right]]) {
        if (col.bullets.length > maxBulletsSoft) {
          addWarning(slide.index, 'TOO_MANY_BULLETS', `Slide ${slide.index} ${side} column has ${col.bullets.length} bullets (recommended <= ${maxBulletsSoft - 1}).`);
        }
        checkBulletLength(slide.index, col.bullets, `${side} bullet`);
        const items = col.bullets.length ? col.bullets : (col.body ? [col.body] : []);
        maxColItems = Math.max(maxColItems, items.length);
        const sideUnits = items.reduce((acc, item) => acc + visualUnits(item), 0);
        sideStats.push({ count: items.length, units: sideUnits });
        totalUnits += sideUnits;
        const estimated = estimateBulletsHeightIn(items, 5.4, 14 * bodyScale);
        const maxH = 4.1 - takeawayReserve;
        if (estimated > maxH) {
          addWarning(slide.index, 'ESTIMATED_OVERFLOW', `Slide ${slide.index} ${side} column may overflow (est. ${estimated.toFixed(1)}in > ${maxH.toFixed(1)}in).`);
        }
      }
      const [ls, rs] = sideStats;
      const largerUnits = Math.max(ls.units, rs.units);
      const smallerUnits = Math.max(1, Math.min(ls.units, rs.units));
      if (
        (Math.max(ls.count, rs.count) >= 4 && Math.min(ls.count, rs.count) <= 1)
        || (largerUnits >= 70 && largerUnits / smallerUnits >= 3.2)
      ) {
        addWarning(slide.index, 'UNBALANCED_COLUMNS', `Slide ${slide.index} two-column sides are sharply unbalanced (${ls.count} vs ${rs.count} items); rebalance points across columns or switch to bullets+callout.`);
      }
      if (totalUnits > 230) {
        addWarning(slide.index, 'SLIDE_TOO_WORDY', `Slide ${slide.index} two-column body is dense (${Math.round(totalUnits)} visual units); consider layout="comparison" with concise paired rows.`);
      } else if (maxColItems <= 2 && totalUnits < 72) {
        addWarning(slide.index, 'PANEL_SPARSE_VOID', `Slide ${slide.index} two-column panels are sparse (${Math.round(totalUnits)} total visual units); expand each column to 3-5 "**关键词**：" bullets or switch to layout="comparison".`);
      }
    } else if (slide.layout === 'comparison') {
      const totalUnits = slide.pairs.reduce((acc, p) => acc + visualUnits(p.topic) + visualUnits(p.left) + visualUnits(p.leftDetail) + visualUnits(p.right) + visualUnits(p.rightDetail), 0);
      if (totalUnits > 260) {
        addWarning(slide.index, 'SLIDE_TOO_WORDY', `Slide ${slide.index} comparison rows are dense (${Math.round(totalUnits)} visual units); keep each cell concise (<=24 CJK chars).`);
      }
      const legacySideRe = /(传统|现状|旧|痛点|问题|之前|原方案|触控|上一代|语音助手|单应用|静态|早期|legacy|before|as-is|old|current|touch)/iu;
      const targetSideRe = /(目标|新|治理|升级|之后|新方案|智能体|零信任|target|after|to-be|new|proposed|agent)/iu;
      if (
        legacySideRe.test(slide.leftHeading)
        && targetSideRe.test(slide.rightHeading)
        && !legacySideRe.test(slide.rightHeading)
        && (slide.leftTone === 'success' || slide.rightTone === 'danger')
      ) {
        addWarning(
          slide.index,
          'COMPARISON_POLARITY_INVERTED',
          `Slide ${slide.index} compares "${slide.leftHeading}" (left) vs "${slide.rightHeading}" (right) with inverted success/danger polarity; set leftTone="danger"/leftMark="x" and rightTone="success"/rightMark="check".`
        );
      }
    } else if (slide.layout === 'qa-grid') {
      const cols = slide.items.length >= 5 ? 3 : 2;
      const rows = Math.ceil(slide.items.length / cols);
      const cardW = (11.88 - 0.28 * (cols - 1)) / cols - 0.36;
      const maxH = ((5.2 - takeawayReserve) - 0.24 * (rows - 1)) / rows - 0.85;
      slide.items.forEach((item, i) => {
        const estimated = estimateBulletsHeightIn([item.answer], cardW, 12.5 * bodyScale, 1.32, 0.06);
        if (estimated > Math.max(0.75, maxH)) {
          addWarning(slide.index, 'ESTIMATED_OVERFLOW', `Slide ${slide.index} Q&A card #${i + 1} may overflow; tighten answer length.`);
        }
      });
    } else if (slide.layout === 'cards') {
      const boxW = slide.cards.length <= 3 ? 3.5 : 5.5;
      const maxH = (slide.cards.length <= 3 ? 3.4 : 1.75) - (takeawayReserve / (slide.cards.length === 4 ? 2 : 1));
      slide.cards.forEach((card, i) => {
        checkBulletLength(slide.index, card.bullets, `card #${i + 1} bullet`);
        const items = [...(card.body ? [card.body] : []), ...card.bullets];
        const estimated = estimateBulletsHeightIn(items, boxW, 13.5 * bodyScale, 1.35, 0.08);
        if (estimated > maxH) {
          addWarning(slide.index, 'ESTIMATED_OVERFLOW', `Slide ${slide.index} card #${i + 1} may overflow (est. ${estimated.toFixed(1)}in > ${maxH.toFixed(1)}in).`);
        }
      });
      const cardsLayout = computeCardsLayout(slide, headerTopYFor(slide, deck.style), contentBottomYFor(slide), bodyScale);
      const allNoBullets = slide.cards.every((c) => c.bullets.length === 0);
      const maxBodyLines = Math.max(
        0,
        ...slide.cards.map((c) => (c.body ? estimateWrappedLines(c.body, cardsLayout.cardW - 0.48, 13 * bodyScale) : 0))
      );
      const avgBodyUnits = slide.cards.reduce((acc, c) => acc + visualUnits(c.body), 0) / slide.cards.length;
      const anyStrandedTag = slide.cards.some(
        (c) => Boolean(c.tag) && c.bullets.length === 0 && !c.badge && estimateWrappedLines(c.body || '', cardsLayout.cardW - 0.48, 13 * bodyScale) <= 1
      );
      const singleRowVerySparse = !cardsLayout.isGrid2x2 && allNoBullets && maxBodyLines <= 2 && avgBodyUnits < 32;
      const gridVerySparse = cardsLayout.isGrid2x2 && allNoBullets && maxBodyLines <= 1 && (anyStrandedTag || (avgBodyUnits < 20 && slide.cards.every((c) => !c.badge)));
      if (singleRowVerySparse || gridVerySparse) {
        addWarning(slide.index, 'PANEL_SPARSE_VOID', `Slide ${slide.index} cards have very thin 1-line bodies leaving large empty voids; add 2-3 concrete bullets ("**关键词**：说明") or richer mechanism/code-anchor details per card.`);
      }
    } else if (slide.layout === 'table') {
      const maxRowsSoft = slide.appendix ? 12 : (isCompact ? 10 : 8);
      if (slide.rows.length > maxRowsSoft) {
        addWarning(slide.index, 'TABLE_DENSE', `Slide ${slide.index} table has ${slide.rows.length} rows; consider splitting for legibility.`);
      }
      if (slide.summary && slide.takeaway) {
        addWarning(slide.index, 'DOUBLE_BOTTOM_BANNER', `Slide ${slide.index} sets both table.summary and slide.takeaway, creating stacked bottom banners; keep only one.`);
      }
      if (!slide.colWidths && slide.rows.length >= 4 && slide.columns.length >= 3) {
        const colMaxUnits = slide.columns.map((_, ci) => Math.max(
          visualUnits(slide.columns[ci]),
          ...slide.rows.map((r) => tableCellMaxLineUnits(r[ci] ?? ''))
        ));
        const maxCol = Math.max(...colMaxUnits);
        const minCol = Math.min(...colMaxUnits.filter((v) => v > 0));
        if (maxCol >= 22 && minCol > 0 && maxCol / minCol >= 2.3) {
          addWarning(slide.index, 'TABLE_MISSING_COLWIDTHS', `Slide ${slide.index} table columns vary sharply in length (${Math.round(minCol)} vs ${Math.round(maxCol)} units); pass colWidths for balanced readability.`);
        }
      }
    } else if (slide.layout === 'diagram') {
      if (!/\bviewBox\s*=/iu.test(slide.svg)) {
        addWarning(slide.index, 'DIAGRAM_SVG_LEGIBILITY', `Slide ${slide.index} custom SVG omits viewBox; set viewBox="0 0 740 480" (with right panel) or "0 0 1140 480" (full width) for clean aspect scaling.`);
      } else {
        const fontMatches = [...slide.svg.matchAll(/font-size\s*[:=]\s*["']?(\d+(?:\.\d+)?)/giu)];
        const minFont = fontMatches.length > 0 ? Math.min(...fontMatches.map((m) => Number(m[1]))) : 14;
        if (Number.isFinite(minFont) && minFont < 10) {
          addWarning(slide.index, 'DIAGRAM_SVG_LEGIBILITY', `Slide ${slide.index} custom SVG uses tiny font-size (${minFont}px); keep SVG text >=12px (prefer 13-16px) so rasterized diagrams stay legible.`);
        }
      }
      if (slide.bullets.length > 0 && slide.bullets.length <= 3 && !slide.callout) {
        const diagContentH = contentBottomYFor(slide) - headerTopYFor(slide, deck.style);
        const estRightH = estimateBulletsHeightIn(slide.bullets, 3.42, 13.5 * bodyScale, 1.38, 0.14);
        const totalUnits = slide.bullets.reduce((acc, b) => acc + visualUnits(b), 0);
        if (estRightH < diagContentH * 0.42 && totalUnits < 110) {
          addWarning(slide.index, 'PANEL_SPARSE_VOID', `Slide ${slide.index} diagram right panel leaves large vertical whitespace (${slide.bullets.length} short bullets, no callout); add a bottom callout conclusion box or 3-4 richer "**关键词**：" insights.`);
        }
      }
    } else if (slide.layout === 'chart') {
      const allVals = slide.chart.series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
      const allNonNeg = allVals.length >= 3 && allVals.every((v) => v >= 0);
      const isSingleSeries = slide.chart.series.length === 1;
      const chartText = `${slide.chart.title || ''} ${slide.title || ''}`;
      if (isSingleSeries && (VANITY_CHART_TITLE_RE.test(chartText) || slide.chart.categories.some((c) => VANITY_CHART_CAT_RE.test(c)))) {
        addWarning(slide.index, 'CHART_VANITY_COUNT', `Slide ${slide.index} plots raw directory/file/module counts, which rarely prove architecture quality or code weight; replace with layout="architecture", a custom SVG diagram, or a chart of real comparative metrics (latency, pass rate, LOC share, before/after).`);
      }
      if (allNonNeg && ['bar', 'horizontal-bar', 'line'].includes(slide.chart.type)) {
        const sorted = [...allVals].sort((a, b) => b - a);
        const maxVal = sorted[0];
        const secondVal = sorted[1] ?? 0;
        const minVal = sorted[sorted.length - 1] ?? 0;
        const mid = Math.floor(sorted.length / 2);
        const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        const extremeVsMedian = median > 0 && maxVal / median >= 6;
        const extremeOutlier = secondVal > 0 && maxVal / secondVal >= 4.5 && maxVal / Math.max(0.0001, minVal) >= 8;
        if (maxVal > 0 && (extremeVsMedian || extremeOutlier)) {
          addWarning(slide.index, 'CHART_EXTREME_SKEW', `Slide ${slide.index} chart has extreme value skew (${maxVal} vs median ${median}); smaller bars collapse into unreadable slivers. Split the outlier, normalize, or switch to a structural diagram/table.`);
        }
      }
      if (slide.bullets.length > 0 && slide.bullets.length <= 3 && !slide.callout) {
        const chartContentH = contentBottomYFor(slide) - headerTopYFor(slide, deck.style);
        const estRightH = estimateBulletsHeightIn(slide.bullets, 3.72, 13.5 * bodyScale, 1.38, 0.14);
        const totalUnits = slide.bullets.reduce((acc, b) => acc + visualUnits(b), 0);
        if (estRightH < chartContentH * 0.38 && totalUnits < 110) {
          addWarning(slide.index, 'PANEL_SPARSE_VOID', `Slide ${slide.index} chart right panel leaves large vertical whitespace (${slide.bullets.length} short bullets, no callout); add a callout conclusion box or richer "**关键词**：" insights.`);
        }
      }
    } else if (slide.layout === 'composite') {
      const topY = headerTopYFor(slide, deck.style);
      const bottomY = contentBottomYFor(slide);
      const gridLayout = computeCompositeGridLayout(slide, topY, bottomY);
      const occupied = new Map();
      let flaggedOverlap = false;
      for (const pz of gridLayout.placedZones) {
        const z = pz.zone;
        if (pz.outOfBounds) {
          addWarning(
            slide.index,
            'COMPOSITE_GRID_OUT_OF_BOUNDS',
            `Slide ${slide.index} composite zone "${z.id}" (row=${z.row}, col=${z.col}, colSpan=${z.colSpan}, rowSpan=${z.rowSpan}) exceeds the 12-column x 4-row grid.`
          );
        }
        for (let r = z.row; r < z.row + (z.rowSpan || 1); r += 1) {
          for (let c = z.col; c < z.col + (z.colSpan || 1); c += 1) {
            const cellKey = `${r}:${c}`;
            if (occupied.has(cellKey) && !flaggedOverlap) {
              addWarning(
                slide.index,
                'COMPOSITE_ZONE_OVERLAP',
                `Slide ${slide.index} composite zone "${z.id}" overlaps with "${occupied.get(cellKey)}" at grid cell (row ${r}, col ${c}).`
              );
              flaggedOverlap = true;
            } else {
              occupied.set(cellKey, z.id);
            }
          }
        }
        if (z.kind === 'bullets') {
          const items = [...(z.body ? [z.body] : []), ...(z.bullets || [])];
          const headerReserve = z.title ? 0.56 : 0.24;
          const estH = estimateBulletsHeightIn(items, Math.max(1.4, pz.w - 0.36), 12.2 * bodyScale, 1.32, 0.08);
          if (estH > Math.max(0.5, pz.h - headerReserve) + 0.12) {
            addWarning(
              slide.index,
              'ESTIMATED_OVERFLOW',
              `Slide ${slide.index} composite zone "${z.id}" bullets may overflow (est. ${estH.toFixed(1)}in > ${(pz.h - headerReserve).toFixed(1)}in); tighten bullets or increase row/col span.`
            );
          }
        } else if (z.kind === 'svg') {
          if (!/\bviewBox\s*=/iu.test(z.svg)) {
            addWarning(slide.index, 'DIAGRAM_SVG_LEGIBILITY', `Slide ${slide.index} composite SVG zone "${z.id}" omits viewBox; set explicit viewBox for clean aspect scaling.`);
          }
        } else if (z.kind === 'topology') {
          validateTopologyEdges(slide.index, z, addWarning, `composite topology zone "${z.id}"`);
        } else if (z.kind === 'freeform') {
          validateFreeformSpec(slide.index, z, addWarning, `composite freeform zone "${z.id}"`, {
            areaX: pz.x + 0.14,
            areaW: Math.max(2.0, pz.w - 0.28),
            topY: pz.y + 0.36,
            contentH: Math.max(0.95, pz.h - 0.46),
            embedded: true
          });
        } else if (z.kind === 'architecture') {
          const validIds = new Set();
          (z.layers || []).forEach((layer) => {
            if (layer.id) validIds.add(layer.id);
            (layer.groups || []).forEach((g) => { if (g.id) validIds.add(g.id); g.nodes.forEach((n) => { if (n.id) validIds.add(n.id); }); });
            (layer.nodes || []).forEach((n) => { if (n.id) validIds.add(n.id); });
          });
          for (const sb of [z.leftSidebar, z.sidebar]) {
            if (!sb) continue;
            if (sb.id) validIds.add(sb.id);
            sb.items.forEach((it) => { if (it.id) validIds.add(it.id); });
          }
          for (const edge of z.edges || []) {
            if (!validIds.has(edge.from) || !validIds.has(edge.to)) {
              addWarning(slide.index, 'DANGLING_EDGE', `Slide ${slide.index} composite architecture zone "${z.id}" edge "${edge.from} -> ${edge.to}" references an unknown id.`);
            }
          }
        } else if (z.kind === 'flowchart') {
          const nodeIds = new Set((z.nodes || []).map((n) => n.id));
          for (const edge of z.edges || []) {
            if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
              addWarning(slide.index, 'DANGLING_EDGE', `Slide ${slide.index} composite flowchart zone "${z.id}" edge "${edge.from} -> ${edge.to}" references an unknown node id.`);
            }
          }
        } else if (z.kind === 'sequence') {
          const actorIds = new Set((z.actors || []).map((a) => a.id));
          for (const msg of z.messages || []) {
            if (!actorIds.has(msg.from) || !actorIds.has(msg.to)) {
              addWarning(slide.index, 'DANGLING_EDGE', `Slide ${slide.index} composite sequence zone "${z.id}" message "${msg.from} -> ${msg.to}" references an unknown actor id.`);
            }
          }
        } else if (z.kind === 'chart') {
          const allVals = z.chart.series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
          const allNonNeg = allVals.length >= 3 && allVals.every((v) => v >= 0);
          if (allNonNeg && ['bar', 'horizontal-bar', 'line'].includes(z.chart.type)) {
            const sorted = [...allVals].sort((a, b) => b - a);
            const maxVal = sorted[0];
            const mid = Math.floor(sorted.length / 2);
            const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
            if (maxVal > 0 && median > 0 && maxVal / median >= 6) {
              addWarning(slide.index, 'CHART_EXTREME_SKEW', `Slide ${slide.index} composite chart zone "${z.id}" has extreme value skew (${maxVal} vs median ${median}).`);
            }
          }
        }
      }
    } else if (slide.layout === 'flow') {
      const echoedStep = slide.steps.find(
        (s) => s.title && s.detail && (s.detail.startsWith(`${s.title}：`) || s.detail.startsWith(`${s.title}:`))
      );
      if (echoedStep) {
        addWarning(slide.index, 'REDUNDANT_PREFIX', `Slide ${slide.index} flow step "${echoedStep.title}" repeats its title at the start of detail; keep detail focused on concrete mechanism/output.`);
      }
      if (!slide.callout && slide.steps.every((s) => visualUnits(s.detail) < 20)) {
        addWarning(slide.index, 'PANEL_SPARSE_VOID', `Slide ${slide.index} flow steps are very sparse; add concrete mechanism/deliverable details or a bottom callout to avoid empty tall cards.`);
      }
    } else if (slide.layout === 'summary') {
      checkBulletLength(slide.index, slide.takeaways, 'takeaway');
      if (slide.highlight) {
        const hlBullets = slide.highlight.bullets || [];
        const hlBulletUnits = hlBullets.reduce((acc, b) => acc + visualUnits(b), 0);
        const sparseBodyOnly = hlBullets.length === 0 && visualUnits(slide.highlight.body) < 22;
        const sparseBulletsOnly = !slide.highlight.body && hlBullets.length > 0 && hlBullets.length <= 3 && hlBulletUnits < 72;
        if (sparseBodyOnly || sparseBulletsOnly) {
          addWarning(slide.index, 'PANEL_SPARSE_VOID', `Slide ${slide.index} summary.highlight is sparse; pair a concise highlight.body with 2-4 substantive highlight.bullets.`);
        }
      }
    } else if (slide.layout === 'topology') {
      validateTopologyEdges(slide.index, slide, addWarning, 'topology');
    } else if (slide.layout === 'freeform') {
      const ffBands = computeSlidePointBands(slide, headerTopYFor(slide, deck.style), contentBottomYFor(slide), bodyScale);
      validateFreeformSpec(slide.index, slide, addWarning, 'freeform', {
        topY: ffBands.midTopY,
        contentH: ffBands.midH
      });
    } else if (slide.layout === 'architecture') {
      const validIds = new Set();
      slide.layers.forEach((layer) => {
        if (layer.id) validIds.add(layer.id);
        (layer.groups || []).forEach((group) => {
          if (group.id) validIds.add(group.id);
          group.nodes.forEach((node) => { if (node.id) validIds.add(node.id); });
        });
        layer.nodes.forEach((node) => { if (node.id) validIds.add(node.id); });
      });
      for (const sb of [slide.leftSidebar, slide.sidebar]) {
        if (!sb) continue;
        if (sb.id) validIds.add(sb.id);
        sb.items.forEach((item) => { if (item.id) validIds.add(item.id); });
      }
      for (const edge of slide.edges) {
        if (!validIds.has(edge.from) || !validIds.has(edge.to)) {
          addWarning(slide.index, 'DANGLING_EDGE', `Slide ${slide.index} architecture edge "${edge.from} -> ${edge.to}" references an unknown id.`);
        }
      }
      if (slide.edges.length > 12) {
        addWarning(slide.index, 'ARCH_TOO_MANY_EDGES', `Slide ${slide.index} architecture has ${slide.edges.length} edges; keep to <=12 primary call/data flows so connectors stay uncluttered.`);
      }
      const archBands = computeSlidePointBands(slide, headerTopYFor(slide, deck.style), contentBottomYFor(slide), bodyScale);
      const archTopY = archBands.midTopY;
      const archContentH = archBands.midH;
      const archLayout = computeArchitectureLayout(slide, archTopY, archContentH);
      let archOverflow = null;
      for (const layer of archLayout.layerBoxes) {
        for (const node of layer.nodes) {
          const compactNode = node.h < 0.62;
          const veryCompactNode = node.h < 0.46;
          const hasMetaRow = node.h >= 0.72 && Boolean(node.status || node.tag);
          const titlePt = veryCompactNode
            ? (node.w < 1.35 ? 7.8 : 8.6)
            : (compactNode ? (node.w < 1.35 ? 8.6 : 9.6) : (node.w < 1.5 ? 9.8 : 11.0));
          const detailPt = veryCompactNode ? 7.0 : (compactNode ? 7.8 : 8.8);
          const padIn = (veryCompactNode ? 0.055 : (compactNode ? 0.09 : 0.14)) + (hasMetaRow ? 0.18 : 0);
          const titleLines = estimateWrappedLines(node.label, Math.max(0.5, node.w - 0.14), titlePt);
          const detailLines = node.detail ? estimateWrappedLines(node.detail, Math.max(0.5, node.w - 0.14), detailPt) : 0;
          const estH = padIn
            + (titleLines * titlePt * 1.18) / 72
            + (detailLines > 0 ? 0.025 + (detailLines * detailPt * 1.2) / 72 : 0);
          if (estH > node.h + 0.04) {
            archOverflow = { layerTitle: layer.title, nodeLabel: node.label, estH, availH: node.h };
            break;
          }
        }
        if (archOverflow) break;
      }
      if (archOverflow) {
        addWarning(
          slide.index,
          'ESTIMATED_OVERFLOW',
          `Slide ${slide.index} architecture node "${archOverflow.nodeLabel}" in "${archOverflow.layerTitle}" may overflow (est. ${archOverflow.estH.toFixed(2)}in > ${archOverflow.availH.toFixed(2)}in); tighten node details, omit callout, or adjust groups/layers.`
        );
      }
      const archFooterRef = [slide.callout, slide.takeaway].filter(Boolean).join(' ');
      const layerRefMatch = /\b([LP])([1-7])\b/u.exec(archFooterRef);
      if (layerRefMatch) {
        const prefix = layerRefMatch[1];
        const hasLayerLabels = slide.layers.some((l) => new RegExp(`\\b${prefix}[1-7]\\b`, 'u').test([l.badge, l.title].filter(Boolean).join(' ')));
        if (!hasLayerLabels) {
          addWarning(
            slide.index,
            'ARCH_LAYER_REF_UNLABELED',
            `Slide ${slide.index} callout/takeaway references "${layerRefMatch[0]}" but architecture layers omit "${prefix}1–${prefix}${slide.layers.length}" labels; add explicit layer prefixes (prefer P1–P${slide.layers.length} to avoid colliding with L1–L4 risk tiers).`
          );
        }
      }
    } else if (slide.layout === 'flowchart') {
      const nodeIds = new Set(slide.nodes.map((n) => n.id));
      for (const edge of slide.edges) {
        if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
          addWarning(slide.index, 'DANGLING_EDGE', `Slide ${slide.index} flowchart edge "${edge.from} -> ${edge.to}" references an unknown node id.`);
        }
      }
      for (const node of slide.nodes) {
        if (node.kind === 'decision' && visualUnits(node.label) > 16) {
          addWarning(slide.index, 'DIAGRAM_LABEL_DENSE', `Slide ${slide.index} decision node "${node.id}" label is long (${node.label.length} chars); keep diamond labels concise.`);
        }
      }
      if (slide.direction === 'TB' && slide.nodes.length >= 8) {
        addWarning(slide.index, 'FLOWCHART_TB_DENSE', `Slide ${slide.index} uses TB direction with ${slide.nodes.length} nodes; prefer direction="LR" on 16:9 widescreen to avoid flattened decision diamonds.`);
      }
      const flowBands = computeSlidePointBands(slide, headerTopYFor(slide, deck.style), contentBottomYFor(slide), bodyScale);
      const flowTopY = flowBands.midTopY;
      const flowContentH = flowBands.midH;
      const flowLayout = computeFlowchartLayout(slide, flowTopY, flowContentH);
      for (const pNode of flowLayout.placedNodes) {
        if (pNode.kind === 'decision') continue;
        if (pNode.w < 1.55 && visualUnits(pNode.label) > 6.8) {
          addWarning(slide.index, 'FLOWCHART_LABEL_WRAP_RISK', `Slide ${slide.index} flowchart node "${pNode.label}" is narrow (${pNode.w.toFixed(2)}in) and risks awkward orphan-char wrapping; shorten label to <=6 CJK chars and move extra wording to detail.`);
          break;
        }
      }
      const segCrossesBox = (a, b, box) => {
        const pad = 0.04;
        const left = box.x + pad;
        const right = box.x + box.w - pad;
        const top = box.y + pad;
        const bottom = box.y + box.h - pad;
        if (left >= right || top >= bottom) return false;
        if (Math.abs(a.x - b.x) < 1e-4) {
          const minY = Math.min(a.y, b.y);
          const maxY = Math.max(a.y, b.y);
          return a.x > left && a.x < right && maxY > top && minY < bottom;
        }
        if (Math.abs(a.y - b.y) < 1e-4) {
          const minX = Math.min(a.x, b.x);
          const maxX = Math.max(a.x, b.x);
          return a.y > top && a.y < bottom && maxX > left && minX < right;
        }
        return false;
      };
      let flaggedCrossing = false;
      for (const rEdge of flowLayout.routedEdges) {
        if (flaggedCrossing || !Array.isArray(rEdge.points) || rEdge.points.length < 2) break;
        for (let i = 0; i < rEdge.points.length - 1; i += 1) {
          const p1 = rEdge.points[i];
          const p2 = rEdge.points[i + 1];
          const hit = flowLayout.placedNodes.find((n) => n.id !== rEdge.from && n.id !== rEdge.to && segCrossesBox(p1, p2, n));
          if (hit) {
            addWarning(
              slide.index,
              'FLOWCHART_EDGE_CROSSES_NODE',
              `Slide ${slide.index} flowchart edge "${rEdge.from} -> ${rEdge.to}" crosses through node "${hit.id}"; reorder branches or simplify skip-rank edges.`
            );
            flaggedCrossing = true;
            break;
          }
        }
      }
    } else if (slide.layout === 'sequence') {
      const actorIds = new Set(slide.actors.map((a) => a.id));
      let flaggedLongMsg = false;
      slide.messages.forEach((msg, msgIdx) => {
        if (!actorIds.has(msg.from) || !actorIds.has(msg.to)) {
          addWarning(slide.index, 'DANGLING_EDGE', `Slide ${slide.index} sequence message "${msg.from} -> ${msg.to}" references an unknown actor id.`);
        }
        const weightedLen = pillVisualUnits(`${msgIdx + 1}. ${msg.label}`);
        if (!flaggedLongMsg && weightedLen > 22) {
          addWarning(slide.index, 'SEQUENCE_LABEL_TOO_LONG', `Slide ${slide.index} sequence message #${msgIdx + 1} ("${msg.label}") is long (${Math.round(weightedLen)} weighted units) and may wrap or crowd lifelines; tighten to <=22 units.`);
          flaggedLongMsg = true;
        }
      });
      // Detect unclosed authorization/confirmation handoff: actor C asks B for approval, B confirms with A,
      // then C reports execution/result without B ever handing execution/credentials back to C.
      const SEQ_AUTH_REQ_RE = /(请求|申请|授权|确认|审批|校验|request|auth|confirm|approve)/iu;
      const SEQ_EXEC_DONE_RE = /(执行|回写|完成|结果|提交|上报|审计|result|done|exec|commit|report|audit)/iu;
      let flaggedUnclosedSeq = false;
      for (let i = 0; i < slide.messages.length && !flaggedUnclosedSeq; i += 1) {
        const req = slide.messages[i];
        if (req.from === req.to || !SEQ_AUTH_REQ_RE.test(req.label)) continue;
        let sawThirdPartyConfirm = false;
        let returnedToRequester = false;
        for (let k = i + 1; k < slide.messages.length; k += 1) {
          const next = slide.messages[k];
          if (next.to === req.from) {
            returnedToRequester = true;
            break;
          }
          if ((next.from === req.to || next.to === req.to) && next.from !== req.from && next.to !== req.from) {
            sawThirdPartyConfirm = true;
          }
          if (sawThirdPartyConfirm && !returnedToRequester && next.from === req.from && next.to !== req.to && SEQ_EXEC_DONE_RE.test(next.label)) {
            addWarning(
              slide.index,
              'SEQUENCE_UNCLOSED_HANDOFF',
              `Slide ${slide.index} sequence jumps from #${k} to #${k + 1} ("${next.from} -> ${next.to}: ${next.label}") without returning execution/credentials from "${req.to}" back to "${req.from}" after confirmation; insert the missing return hop.`
            );
            flaggedUnclosedSeq = true;
            break;
          }
        }
      }
    } else if (slide.layout === 'sources') {
      const lines = sourceLinesOf(slide.sources);
      const spec = sourcesLayoutSpec(lines.length);
      const maxH = 4.9 - takeawayReserve;
      const itemGapIn = spec.itemGapPx / 96;
      const columns = spec.columns === 2
        ? [lines.slice(0, Math.ceil(lines.length / 2)), lines.slice(Math.ceil(lines.length / 2))]
        : [lines];
      const colW = spec.columns === 2 ? 5.52 : 11.3;
      const estimated = Math.max(
        ...columns.map((colLines) => estimateBulletsHeightIn(colLines, colW, spec.pptxPt * bodyScale, spec.lineHeight, itemGapIn))
      );
      if (estimated > maxH) {
        addWarning(slide.index, 'ESTIMATED_OVERFLOW', `Slide ${slide.index} sources may overflow content area (est. ${estimated.toFixed(1)}in > ${maxH.toFixed(1)}in); tighten notes or split across two sources slides.`);
      }
      const maxColUnits = Math.max(...columns.map((colLines) => colLines.reduce((acc, l) => acc + visualUnits(l), 0)));
      if (maxColUnits > 420) {
        addWarning(slide.index, 'SOURCES_DENSE_WALL', `Slide ${slide.index} sources column is overly dense (${Math.round(maxColUnits)} visual units); shorten URLs/notes to <=1 concise line per source for projection legibility.`);
      }
    }
  }

  const visualDiagramCount = deck.slides.filter(isVisualDeckSlide).length;
  if (deck.slides.length >= 5 && visualDiagramCount === 0) {
    addWarning(0, 'LOW_VISUAL_DIVERSITY', `Deck has ${deck.slides.length} slides with no visual diagram or chart slides; add topology, architecture, flowchart, sequence, diagram, or chart slides instead of pure text.`);
  }
  if (sectionSlideCount >= 3 && mainContentTotal > 0 && sectionSlideCount / mainContentTotal > 0.18) {
    addWarning(0, 'EXCESSIVE_SECTION_DIVIDERS', `${sectionSlideCount}/${mainContentTotal} main slides are section dividers (>18%); keep chapter dividers to 0-2 and carry structure via structured kicker + problem subtitle.`);
  }
  if (bodySlideCount >= 6 && takeawaySlideCount / bodySlideCount > 0.60) {
    addWarning(0, 'TAKEAWAY_OVERUSE', `${takeawaySlideCount}/${bodySlideCount} content slides have a bottom takeaway/summary bar; reserve bottom banners for key decision slides (<=60%) to avoid visual fatigue.`);
  }
  if (bodySlideCount >= 8 && missingKickerCount / bodySlideCount > 0.6) {
    addWarning(0, 'MISSING_SECTION_KICKERS', `${missingKickerCount}/${bodySlideCount} content slides omit section kickers; add structured chapter breadcrumbs (e.g. "01 / 架构机制") on 10+ slide decks.`);
  }
  if (sectionNumbers.length >= 2 && kickerChapterNumbers.length >= 3) {
    const maxSectionNum = Math.max(...sectionNumbers);
    const maxKickerNum = Math.max(...kickerChapterNumbers);
    if (maxKickerNum > maxSectionNum) {
      addWarning(0, 'SECTION_NUMBERING_CONFLICT', `Section dividers number up to ${String(maxSectionNum).padStart(2, '0')} while body kickers number up to ${String(maxKickerNum).padStart(2, '0')}; unify chapter numbering across agenda, section dividers, and kickers.`);
    }
  }
  if (deck.slides.length >= 6) {
    const frontPromiseText = deck.slides
      .filter((s) => s.layout === 'cover' || s.layout === 'agenda')
      .map((s) => [s.title, s.subtitle, ...(s.items || []).map((i) => `${i.title} ${i.detail}`)].join(' '))
      .join(' ');
    if (TRADEOFF_PROMISE_RE.test(frontPromiseText)) {
      const hasTradeoffSlide = deck.slides.some((s) => {
        if (s.layout === 'cover' || s.layout === 'agenda' || s.layout === 'section' || s.layout === 'sources') return false;
        const headingText = [
          s.kicker,
          s.title,
          s.subtitle,
          s.left?.heading,
          s.right?.heading,
          s.leftHeading,
          s.rightHeading,
          ...(s.cards || []).map((c) => `${c.badge} ${c.title}`),
          ...(s.items || []).map((i) => `${i.question || i.title || ''} ${i.answer || ''}`),
          ...(s.pairs || []).map((p) => p.topic)
        ].filter(Boolean).join(' ');
        return TRADEOFF_DELIVERY_RE.test(headingText);
      });
      if (!hasTradeoffSlide) {
        addWarning(0, 'PROMISE_DELIVERY_GAP', 'Cover or agenda promises tradeoffs/costs/limitations, but no dedicated body slide explicitly addresses engineering costs, limitations, or non-goals; add a tradeoffs/boundaries slide (e.g. qa-grid or two-column).');
      }
    }
  }

  // Catch explicit title-vs-item count contradictions (e.g. "三句话讲完" above 4 summary takeaways)
  const CJK_COUNT_MAP = { '两': 2, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8 };
  const parseLeadingCount = (token) => CJK_COUNT_MAP[token] ?? Number.parseInt(token, 10);
  deck.slides.forEach((slide, idx) => {
    const num = idx + 1;
    const title = String(slide.title || '');
    if (slide.layout === 'summary' && Array.isArray(slide.takeaways)) {
      const m = /(?:^|[\s，,])([两二三四五六七八2-8])\s*(?:句话|条(?:核心)?(?:结论|要点|总结)|个(?:核心)?(?:结论|要点|总结))/u.exec(title);
      if (m) {
        const expected = parseLeadingCount(m[1]);
        if (expected >= 2 && expected !== slide.takeaways.length) {
          addWarning(num, 'TITLE_COUNT_MISMATCH', `Slide ${num} title promises ${expected} summary items ("${m[0].trim()}") but takeaways[] has ${slide.takeaways.length}; align title wording with item count.`);
        }
      }
    } else if (slide.layout === 'agenda' && Array.isArray(slide.items)) {
      const m = /(?:^|[\s，,]|汇报)([两二三四五六七八2-8])\s*(?:个部分|大部分|个章节|大模块)/u.exec(title);
      if (m) {
        const expected = parseLeadingCount(m[1]);
        if (expected >= 2 && expected !== slide.items.length) {
          addWarning(num, 'TITLE_COUNT_MISMATCH', `Slide ${num} agenda title promises ${expected} sections ("${m[0].trim()}") but items[] has ${slide.items.length}; align title wording with agenda count.`);
        }
      }
    } else if (slide.layout === 'cards' && Array.isArray(slide.cards)) {
      const m = /(?:^|[\s，,])([两二三四五六七八2-8])\s*(?:项(?:核心)?(?:差距|短板|能力|支柱)|条(?:核心)?主线|大(?:核心)?(?:差距|支柱|维度|挑战))/u.exec(title);
      if (m) {
        const expected = parseLeadingCount(m[1]);
        if (expected >= 2 && expected !== slide.cards.length) {
          addWarning(num, 'TITLE_COUNT_MISMATCH', `Slide ${num} cards title promises ${expected} items ("${m[0].trim()}") but cards[] has ${slide.cards.length}; align title wording with card count.`);
        }
      }
    }
  });

  // Detect cross-slide L1-L5 naming collision between architecture layers and risk/severity tiers
  const archUsingL = deck.slides.find((s) => {
    if (s.layout !== 'architecture') return false;
    const archText = [s.callout, s.takeaway, ...(s.layers || []).map((l) => l.title)].filter(Boolean).join(' ');
    return /\bL[1-5]\b/u.test(archText);
  });
  const riskUsingL = deck.slides.find((s) => {
    if (s.layout !== 'table' && s.layout !== 'cards') return false;
    const slideText = [
      s.title,
      ...(s.columns || []),
      ...(s.rows || []).flat(),
      ...(s.cards || []).map((c) => `${c.title} ${c.body}`)
    ].filter(Boolean).join(' ');
    return /(?:风险等级|低危|中危|高危|极高危)/u.test(slideText) && /\bL[1-4]\b/u.test(slideText);
  });
  if (archUsingL && riskUsingL) {
    addWarning(
      archUsingL.index,
      'TIER_LABEL_COLLISION',
      `Slide ${archUsingL.index} architecture uses L1–L5 while Slide ${riskUsingL.index} uses L1–L4 for risk levels; relabel architecture layers as P1–P${archUsingL.layers.length} (or 第1层–第${archUsingL.layers.length}层) to avoid naming collision.`
    );
  }

  // Executive deck craft & strategic depth checks:
  // - Annual review & next-year planning grounding checks (>=6 slides)
  // - SP/BP Non-Goals, RACI, budget, strategic choice, risks & quantified metrics (>=8 slides)
  // - Speaker notes (>=10 slides)
  if (deck.slides.length >= 6) {
    const deckFrontText = [
      deck.title,
      deck.subtitle,
      ...deck.slides.filter((s) => s.layout === 'cover' || s.layout === 'agenda' || s.layout === 'section').map((s) => `${s.title} ${s.subtitle}`)
    ].join(' ');
    const isSpBpDeck = /(SP\/BP|\bSP\s*20\d{2}\b|SP\s*规划|年度规划|年度计划|明年计划|明年工作|战略规划|安全规划|技术规划|架构规划|产品规划|业务规划|演进规划|研发规划|平台规划|建设规划|治理规划|能力规划|发展规划|三年规划|五年规划|明年规划|中长期规划|总结与规划|总结和规划|复盘与规划|BP\s*路线|路线图|战略解码|strategic\s+plan|annual\s+plan|planning\s+deck|strategy\s+deck|roadmap)/iu.test(deckFrontText);
    const isProposalDeck = /(?:技术方案|架构方案|解决方案|建设方案|改造方案|优化方案|治理方案|设计方案|项目方案|立项方案|售前方案|落地方案|演进方案|升级方案|方案汇报|可行性方案|solution\s+proposal|technical\s+proposal|architecture\s+proposal|proposal\s+deck|design\s+proposal|\brfc\b)/iu.test(deckFrontText);
    const isStrategicOrProposal = isSpBpDeck || isProposalDeck;
    const hasAnnualReviewSignal = /(?:年度总结|年终总结|今年总结|全年总结|年度复盘|年终复盘|工作总结|年终汇报|年度汇报|年度述职|总结与规划|总结和规划|总结与展望|复盘与规划|今年.{0,8}(?:总结|回顾|复盘|盘点|交付|工作)|annual\s+(?:review|summary)|year[- ]end\s+(?:review|summary)|year\s+in\s+review)/iu.test(deckFrontText);
    const hasNextYearPlanSignal = /(?:明年|来年|下一年|20\d{2}\s*年?.{0,8}(?:规划|计划|路线|重点|展望|目标)|(?:规划|计划|路线图|SP\/BP|roadmap|next[- ]year|plan))/iu.test(deckFrontText);
    const isAnnualReviewPlanDeck = hasAnnualReviewSignal && hasNextYearPlanSignal;

    const extractSlideBodyText = (s) => [
      s.title, s.subtitle, s.kicker, s.callout && typeof s.callout === 'string' ? s.callout : [s.callout?.title, s.callout?.body].filter(Boolean).join(' '),
      s.takeaway, s.summary, s.verdict, s.decision, s.leftHeading, s.rightHeading,
      s.left?.heading, s.right?.heading,
      ...(s.left?.bullets || []), ...(s.right?.bullets || []),
      ...(s.topBullets || []), ...(s.bottomBullets || []),
      ...(s.bullets || []),
      ...(s.takeaways || []),
      ...(s.columns || []),
      ...(s.rows || []).flat(),
      ...(s.pairs || []).map((p) => `${p.topic} ${p.left} ${p.leftDetail} ${p.right} ${p.rightDetail}`),
      ...(s.metrics || []).map((m) => `${m.value}${m.unit || ''} ${m.label} ${m.detail}`),
      ...(s.steps || []).map((st) => `${st.title} ${st.detail}`),
      ...(s.cards || []).map((c) => `${c.title} ${c.body} ${(c.bullets || []).join(' ')}`),
      ...(s.pillars || []).map((p) => `${p.title} ${p.detail} ${(p.bullets || []).join(' ')}`),
      ...(s.quadrants || []).map((q) => `${q.title} ${q.body} ${(q.items || []).join(' ')}`),
      ...(s.tracks || []).map((t) => `${t.name} ${t.owner} ${(t.items || []).map((it) => `${it.label} ${it.detail}`).join(' ')}`),
      ...(s.items || []).map((i) => `${i.title || i.question || ''} ${i.detail || i.answer || ''}`),
      ...(s.zones || []).flatMap((z) => [z.title, z.body, ...(z.bullets || []), ...(z.rows || []).flat()]),
      s.chart?.title,
      ...(s.chart?.categories || []),
      ...(s.sources || []).map((src) => typeof src === 'string' ? src : [src?.label, src?.ref, src?.note].filter(Boolean).join(' '))
    ].filter(Boolean).join(' ');

    const buildFullDeckText = () => deck.slides.map(extractSlideBodyText).join(' ');

    const fullDeckText = (isAnnualReviewPlanDeck || (deck.slides.length >= 8 && isStrategicOrProposal))
      ? buildFullDeckText()
      : '';

    // Hollow buzzword density & high-level abstract granularity checks across content slides
    let highLevelAbstractCount = 0;
    for (const slide of deck.slides) {
      if (['cover', 'section', 'agenda', 'sources'].includes(slide.layout)) continue;
      const slideText = extractSlideBodyText(slide);
      const buzzHits = findHollowBuzzwords(slideText);
      if (buzzHits.length >= 3 && !hasConcreteAnchor(slideText)) {
        addWarning(
          slide.index,
          'HOLLOW_BUZZWORD_DENSITY',
          `Slide ${slide.index} packs hollow buzzwords (${[...new Set(buzzHits)].slice(0, 4).join(', ')}) without concrete mechanisms, owners, or quantified metrics; rewrite with verifiable substance.`
        );
      }
      if (['bullets', 'two-column', 'cards', 'executive-summary', 'table'].includes(slide.layout)) {
        const vagueHits = findVagueHighLevelPhrases(slideText);
        const bulletItems = [
          ...(slide.bullets || []),
          ...(slide.left?.bullets || []),
          ...(slide.right?.bullets || []),
          ...(slide.cards || []).flatMap((c) => c.bullets || [])
        ];
        const abstractLedCount = bulletItems.filter((b) => /^(?:\*\*[^*]+\*\*[：:]\s*)?(?:优化|提升|加强|完善|推进|深化|构建|打造|强化|保障)/u.test(String(b).trim())).length;
        if ((vagueHits.length >= 2 || abstractLedCount >= 3) && !hasExecutiveGranularity(slideText) && !CONCRETE_ARCHITECTURAL_MECHANISM_RE.test(slideText)) {
          highLevelAbstractCount += 1;
          addWarning(
            slide.index,
            'HIGH_LEVEL_ABSTRACT_SLIDE',
            `Slide ${slide.index} reads too high-level/abstract${vagueHits.length ? ` (${[...new Set(vagueHits)].slice(0, 3).join(', ')})` : ''} without concrete mechanisms, boundary tradeoffs, or metrics; unpack concrete details (or ask the user via user.clarify).`
          );
        }
      }
      if (/(?:风险|预案|应对|缓解|回退|容灾|risk|mitigat)/iu.test(slideText) && Array.isArray(slide.rows)) {
        const vagueRow = slide.rows.find((row) =>
          Array.isArray(row) && row.some((cell) => VAGUE_RISK_FALLBACK_RE.test(String(cell ?? '').trim()))
        );
        if (vagueRow) {
          addWarning(
            slide.index,
            'VAGUE_RISK_FALLBACK',
            `Slide ${slide.index} risk table uses vague fallback wording (e.g. "加强协同/持续监控"); specify concrete trigger thresholds and rollback/circuit-breaker actions.`
          );
        }
      }
    }
    if (deck.slides.length >= 6 && highLevelAbstractCount >= 3) {
      addWarning(
        0,
        'HIGH_LEVEL_DECK_LACKS_GRANULARITY',
        `${highLevelAbstractCount} body slides remain purely high-level/abstract without concrete mechanisms, boundaries, or metrics; unpack real domain details via user.clarify and rewrite before delivery.`
      );
    }

    // Cross-slide content redundancy check across prose/card/table body slides (advisory)
    const comparableBodySlides = deck.slides
      .filter((s) => !['cover', 'section', 'agenda', 'summary', 'executive-summary', 'sources', 'architecture', 'sequence', 'flowchart', 'diagram'].includes(s.layout))
      .map((s) => ({ index: s.index, text: extractSlideBodyText(s) }))
      .filter((entry) => entry.text.length >= 45);
    let redundancyWarnings = 0;
    for (let i = 0; i < comparableBodySlides.length && redundancyWarnings < 3; i += 1) {
      for (let j = i + 1; j < comparableBodySlides.length && redundancyWarnings < 3; j += 1) {
        const sim = jaccardBigrams(comparableBodySlides[i].text, comparableBodySlides[j].text);
        if (sim >= 0.55) {
          addWarning(
            comparableBodySlides[j].index,
            'CROSS_SLIDE_REDUNDANCY',
            `Slide ${comparableBodySlides[j].index} strongly overlaps with Slide ${comparableBodySlides[i].index} (${Math.round(sim * 100)}% lexical overlap); deduplicate or merge into deeper causal detail.`
          );
          redundancyWarnings += 1;
        }
      }
    }

    if (isAnnualReviewPlanDeck) {
      const hasCompletedSignal = /(?:已完成|已交付|已落地|已上线|已闭环|已实现|核心成果|年度成果|主要成果|关键里程碑|今年完成|今年做了|今年交付|已建成|已发布|completed|shipped|delivered|achieved|milestones?)/iu.test(fullDeckText);
      if (!hasCompletedSignal) {
        addWarning(
          0,
          'ANNUAL_MISSING_COMPLETED_WORK',
          'Annual review & planning deck omits concrete completed/shipped deliverables from this year ("今年做了哪些 / 已闭环交付"); mine project files and git history to ground verified achievements.'
        );
      }
      const hasCarryOverSignal = /(?:未完成|尚未完成|未闭环|未落地|部分完成|遗留|结转|延期|搁置|待补齐|待闭环|待完善|待落地|待完成|续建|历史债|技术债|遗留项|carry-?over|unfinished|incomplete|deferred|remaining\s+gap|pending\s+deliverable)/iu.test(fullDeckText);
      if (!hasCarryOverSignal) {
        addWarning(
          0,
          'ANNUAL_MISSING_UNFINISHED_CARRYOVER',
          'Annual review & planning deck omits unfinished items from this year carried over to next year ("今年未完成 / 明年续建"); audit project gap/plan/TODO files and add a carry-over section with root causes and next-year closure criteria.'
        );
      }
      const hasIndustryTrendSignal = /(?:行业趋势|技术趋势|市场趋势|生态趋势|产业趋势|外部趋势|趋势洞察|趋势研判|行业演进|技术演进趋势|外部对标|竞品演进|行业标杆|主流范式|范式演进|业界趋势|行业方向|industry\s+trend|market\s+trend|tech(?:nology)?\s+trend|external\s+benchmark|ecosystem\s+shift)/iu.test(fullDeckText);
      if (!hasIndustryTrendSignal) {
        addWarning(
          0,
          'ANNUAL_MISSING_INDUSTRY_TRENDS',
          'Annual review & planning deck omits industry trends & external benchmark analysis ("行业趋势与外部对标"); ground 2-4 real domain trends via web.search and map each trend to concrete next-year project bets.'
        );
      }
      const isProjectScoped = /(?:项目|工程|系统|平台|代码|研发|产品|架构|模块|版本|仓库|客户端|运行时|桌面端|鸿蒙|引擎|网关|工具链|project|repo|codebase|system|platform|product|module|architecture)/iu.test(`${deckFrontText} ${fullDeckText}`);
      if (isProjectScoped) {
        const artifactAnchors = fullDeckText.match(/(?:[a-z0-9_-]+\/[a-z0-9_.-]+|\.(?:mjs|js|ts|tsx|ets|rs|py|go|md|json5?|yaml|yml|pptx)|Phase\s*\d+|\bv\d+\.\d+\b|ADR[- ]?\d+|PR\s*#?\d+|commit|提交记录|代码仓)/giu) || [];
        const quantAnchors = fullDeckText.match(/(?:\d+(?:\.\d+)?\s*(?:%|ms|秒|分钟|小时|天|周|月|项|个|次|条|倍|万|千万|亿|HC|人|页|模块|用例|提交)|[<>≤≥]=?\s*\d+)/giu) || [];
        if (artifactAnchors.length + quantAnchors.length < 2) {
          addWarning(
            0,
            'ANNUAL_MISSING_PROJECT_GROUNDING',
            'Project annual review & planning deck lacks concrete project evidence (file/doc/module references, phases/versions, or quantified delivery metrics); ground conclusions in real workspace files and git history.'
          );
        }
      }
    }

    if (deck.slides.length >= 10) {
      const notesCount = deck.slides.filter((s) => typeof s.notes === 'string' && s.notes.trim().length > 0).length;
      if (notesCount === 0 && (isStrategicOrProposal || isAnnualReviewPlanDeck || deck.themeId === 'huawei-exec')) {
        addWarning(0, 'MISSING_SPEAKER_NOTES', `All ${deck.slides.length} slides omit speaker notes; add concise talk tracks, likely executive Q&A pushback, and Q1 calibration disclaimers in slide.notes (patchable via presentation.patch).`);
      }
      if (isStrategicOrProposal) {
        const isTechnicalOnlyDeck = isProposalDeck && !isSpBpDeck;
        const openerLayouts = isTechnicalOnlyDeck
          ? new Set(['executive-summary', 'composite', 'architecture', 'topology'])
          : new Set(['executive-summary']);
        const hasEarlyExecSummary = deck.slides.slice(0, 4).some((s) => openerLayouts.has(s.layout));
        if (!hasEarlyExecSummary) {
          addWarning(
            0,
            'PROPOSAL_MISSING_EXEC_SUMMARY',
            isTechnicalOnlyDeck
              ? 'Substantive technical proposal (>=10 slides) omits an opening overview/architecture slide (executive-summary, composite, architecture, or topology) within slides 1-4.'
              : 'Substantive proposal/planning deck (>=10 slides) omits an opening layout="executive-summary" slide within slides 1-4; add a 1-page SCQA verdict + pillars + decision summary for executive scannability.'
          );
        }
      }
    }
    if (isProposalDeck && !isSpBpDeck && mainContentTotal >= 6) {
      const mainBodySlides = deck.slides.filter((s) => !s.appendix && !['cover', 'section', 'agenda', 'sources'].includes(s.layout));
      const mainDiagramCount = mainBodySlides.filter(isVisualDeckSlide).length;
      const minRequiredDiagrams = Math.max(2, Math.ceil((mainContentTotal - 2) * 0.35));
      if (mainDiagramCount < minRequiredDiagrams) {
        addWarning(
          0,
          'TECHNICAL_DECK_NEEDS_MORE_DIAGRAMS',
          `Technical proposal deck has only ${mainDiagramCount}/${mainBodySlides.length} block-diagram/composite body slides (recommended >=${minRequiredDiagrams}); convert prose slides into architecture, topology, flowchart, sequence, or composite frames.`
        );
      }
    }
    if (deck.slides.length >= 8 && isStrategicOrProposal) {
      if (!/(明确不做|不做清单|明确.*不做|non-?goals?|不做什么|战略取舍)/iu.test(fullDeckText)) {
        addWarning(0, 'SP_BP_MISSING_NON_GOALS', 'SP/BP or proposal deck omits explicit Non-Goals ("明确不做"); add a tradeoffs/Non-Goals section so leadership can review scope boundaries.');
      }
      const quarterlyTable = deck.slides.find((s) => {
        if (s.layout !== 'table' || !Array.isArray(s.columns)) return false;
        const colsJoined = s.columns.join(' ');
        return /\bQ1\b/i.test(colsJoined) && /\bQ2\b/i.test(colsJoined) && /\bQ3\b/i.test(colsJoined) && /\bQ4\b/i.test(colsJoined);
      });
      if (quarterlyTable && !/(主责|负责|牵头|协同|owner|lead|raci|团队|部门)/iu.test(quarterlyTable.columns.join(' '))) {
        addWarning(
          quarterlyTable.index,
          'SP_BP_MISSING_RACI',
          `Slide ${quarterlyTable.index} quarterly BP table lacks an owner/RACI column ("主责 / 协同"); add accountable lead & collaborator teams per workstream.`
        );
      }
      const asksForBudget = /(预算\s*[:：]?\s*\d|资源包|\d+(?:\.\d+)?\s*(?:亿|千万|万)\s*(?:预算|投入)|[三四五六]项拆分)/u.test(fullDeckText);
      if (asksForBudget) {
        const hasBudgetBreakdown = deck.slides.some((s) => {
          if (s.layout !== 'chart' && s.layout !== 'table') return false;
          const headText = [s.title, s.kicker, s.chart?.title, ...(s.columns || [])].filter(Boolean).join(' ');
          return /(预算|投入|资源|经费|费用|HC)/iu.test(headText) && /(拆|分|结构|明细|投入|预算|资源)/iu.test(headText);
        });
        if (!hasBudgetBreakdown) {
          addWarning(
            0,
            'SP_BP_MISSING_BUDGET_BREAKDOWN',
            'SP/BP or proposal deck asks for budget/resource approval without a dedicated budget & HC breakdown chart/table; add a chart or table slide showing itemized budget and team HC allocation matching the BP RACI.'
          );
        }
      }
      if (deck.slides.length >= 10 || isProposalDeck) {
        const hasStrategicChoice = deck.slides.some((s) => s.layout === 'comparison')
          || /(?:方案对比|路线对比|路径对比|策略对比|备选方案|方案选型|对标|竞品|范式|为什么不选|为什么选|vs\.?|benchmark|alternative|option\s*[AB12]|trade-?off)/iu.test(fullDeckText);
        if (!hasStrategicChoice) {
          addWarning(
            0,
            isSpBpDeck ? 'SP_BP_MISSING_STRATEGIC_CHOICE' : 'PROPOSAL_MISSING_OPTIONS',
            'Proposal/planning deck presents a single linear pitch without comparing competing options or peer benchmarks; add an options-comparison slide showing why rejected paths fail under constraints.'
          );
        } else if (isProposalDeck) {
          const hasGenuineMultiOptions = /(?:方案\s*[A-D1-4一二三四]|路线\s*[A-D1-4一二三四]|路径\s*[A-D1-4一二三四]|备选方案|方案选型|option\s*[A-D1-4]|approach\s*[A-D1-4]|自研.{0,8}外采|渐进.{0,8}重构|旁路.{0,8}内嵌|为什么不选)/iu.test(fullDeckText);
          if (!hasGenuineMultiOptions) {
            addWarning(
              0,
              'PROPOSAL_MISSING_OPTIONS',
              'Proposal deck mentions comparison/benchmarking but lacks an explicit comparison of >=2 competing candidate options (e.g. Option A vs Option B) with concrete hard constraints.'
            );
          }
        }
      }
      const hasRiskTerm = /(?:风险|卡点|瓶颈|隐患|失败模式|误报|越权|故障|退化|risk|bottleneck|failure\s+mode)/iu.test(fullDeckText);
      const hasMitigationTerm = /(?:预案|熔断|降级|回滚|兜底|护栏|缓解|止损|应对|隔离|撤销|门禁|mitigat|fallback|contingenc|circuit[- ]?breaker|guardrail|rollback)/iu.test(fullDeckText);
      if (!hasRiskTerm || !hasMitigationTerm) {
        addWarning(
          0,
          'SP_BP_MISSING_RISK_MITIGATION',
          'SP/BP or proposal deck omits concrete execution risks paired with mitigation/fallback triggers; add top risks with trigger thresholds and circuit-breaker/fallback plans (触发阈值 + 熔断/降级预案).'
        );
      }
      const hasMetricTerm = /(?:KPI|OKR|SLA|SLO|指标|验收|基线|目标值|护栏|P95|P99|时延|覆盖率|拦截率|通过率|转化率|误报率|漏检|metric|target|baseline|threshold)/iu.test(fullDeckText);
      const numericMatches = fullDeckText.match(/(?:\d+(?:\.\d+)?\s*(?:%|ms|秒|分钟|小时|天|周|月|倍|万|千万|亿|HC|人|项|个|次)|[<>≤≥]=?\s*\d+|0\s*(?:漏检|越权|事故|中断))/giu) || [];
      if (!hasMetricTerm || numericMatches.length < 2) {
        addWarning(
          0,
          'SP_BP_MISSING_QUANTIFIED_METRICS',
          'SP/BP or proposal deck lacks quantified KPIs, guardrail thresholds, or auditable acceptance criteria; add measurable baseline-to-target metrics (marked for Q1 calibration if estimated) and UX/latency/quality guardrails.'
        );
      }
      // Check ungrounded quantitative commitments when no sources slide and no calibration/provenance marker exist
      const hasSourcesSlide = deck.slides.some((s) => s.layout === 'sources' && Array.isArray(s.sources) && s.sources.length > 0);
      const quantBodySlides = deck.slides.filter((s) =>
        !['cover', 'section', 'agenda', 'sources'].includes(s.layout)
        && /(?:\d+(?:\.\d+)?\s*(?:%|亿|千万|万|ms|倍|HC|人天)|ROI|TCO)/iu.test(extractSlideBodyText(s))
      );
      const notesJoined = deck.slides.map((s) => s.notes || '').join(' ');
      const hasProvenance = /(?:待校准|估算|测算|公式|假设|实测|基线|依据|来源|参考|来自|benchmark|baseline|estimate|calibrat|source)/iu.test(`${fullDeckText} ${notesJoined}`);
      if (quantBodySlides.length >= 3 && !hasSourcesSlide && !hasProvenance) {
        addWarning(
          0,
          'UNGROUNDED_NUMBER_RISK',
          `Deck cites quantitative commitments across ${quantBodySlides.length} slides without a sources slide or provenance/calibration markers ("[实测]"/"[外部引用]"/"[推演估算]"/"[待校准]"); annotate methodology in slide.notes or append layout="sources".`
        );
      }
    }
  }

  const blockingWarningCount = warnings.filter((w) => w.severity === 'blocking').length;
  const advisoryWarningCount = warnings.length - blockingWarningCount;
  return {
    ok: warnings.filter((w) => w.code === 'ESTIMATED_OVERFLOW').length === 0,
    slideCount: deck.slides.length,
    visualDiagramCount,
    theme: deck.themeId,
    style: deck.style,
    layouts: deck.slides.map((s) => s.layout),
    warningCount: warnings.length,
    blockingWarningCount,
    advisoryWarningCount,
    warnings
  };
}

// ---------- PPTX Compiler (pptxgenjs) ----------

const fontCjkOf = (theme) => theme?.fontCjk || FONT_SANS_CJK;
const fontLatinOf = (theme) => theme?.fontLatin || FONT_SANS_LATIN;
const fontCssOf = (theme) => {
  const cjk = fontCjkOf(theme);
  const latin = fontLatinOf(theme);
  const names = [
    cjk,
    ...(cjk === 'HarmonyOS Sans SC' ? ['HarmonyOS Sans', 'Microsoft YaHei'] : []),
    latin,
    ...(latin !== 'Arial' ? ['Arial'] : [])
  ]
    .filter(Boolean)
    .map((n) => `"${n.replaceAll('"', '')}"`);
  return [...new Set(names), 'system-ui', '-apple-system', 'sans-serif'].join(', ');
};

const cardShapeSpec = (style, defaultRadius = 0.08) => {
  const corner = style?.cornerStyle || 'rounded';
  if (corner === 'sharp') return { shape: 'rect', extra: {} };
  if (corner === 'subtle') return { shape: 'roundRect', extra: { rectRadius: Math.min(defaultRadius, 0.03) } };
  return { shape: 'roundRect', extra: { rectRadius: defaultRadius } };
};

const pillShapeSpec = (style, defaultRadius = 0.13) => {
  const corner = style?.cornerStyle || 'rounded';
  if (corner === 'sharp') return { shape: 'rect', extra: {} };
  if (corner === 'subtle') return { shape: 'roundRect', extra: { rectRadius: Math.min(defaultRadius, 0.04) } };
  return { shape: 'roundRect', extra: { rectRadius: defaultRadius } };
};

const cornerRadiusPx = (style) => {
  const corner = style?.cornerStyle || 'rounded';
  if (corner === 'sharp') return 0;
  if (corner === 'subtle') return 3;
  return 8;
};

const pillRadiusCss = (style) => (style?.cornerStyle === 'sharp' ? '0px' : (style?.cornerStyle === 'subtle' ? '3px' : '999px'));

const buildChapterNavItems = (deck, activeChapterNumber) => {
  const chapters = Array.isArray(deck?.chapters) ? deck.chapters : [];
  if (chapters.length < 2 || !activeChapterNumber) return [];
  const fullLen = chapters.reduce((acc, ch) => acc + visualUnits(`${ch.number} ${ch.label}`), 0) + (chapters.length - 1) * 1.4;
  const compactMode = fullLen > 34;
  return chapters.map((ch) => {
    const active = ch.number === activeChapterNumber;
    const text = compactMode && !active ? ch.number : `${ch.number} ${ch.label}`;
    return { text, active };
  });
};

const onColorFor = (bgHex) => (contrastRatio('FFFFFF', bgHex) >= contrastRatio('0B1120', bgHex) ? 'FFFFFF' : '0B1120');

const coverPaletteOf = (theme) => ({
  bg: theme.coverBg || theme.bg,
  surface: theme.coverSurface || theme.surface,
  border: theme.coverBorder || theme.border,
  title: theme.coverTitle || theme.title,
  body: theme.coverBody || theme.body,
  muted: theme.coverMuted || theme.muted,
  accent: theme.coverAccent || theme.accent
});

const headerTopYFor = (slide, style) => {
  if (style?.headerStyle === 'band') return slide.subtitle ? 1.66 : 1.40;
  if (style?.headerStyle === 'executive') return slide.subtitle ? 1.62 : 1.38;
  return slide.subtitle ? 1.72 : 1.48;
};

const contentBottomYFor = (slide) => (slide.takeaway ? 6.12 : 6.82);

const addSlideChrome = (slideObj, slide, deck) => {
  const { theme, style } = deck;
  const cjk = fontCjkOf(theme);
  const latin = fontLatinOf(theme);
  const headerStyle = style?.headerStyle || 'bar';
  const coverPal = coverPaletteOf(theme);

  slideObj.background = { color: (slide.layout === 'cover' || slide.layout === 'section') ? coverPal.bg : theme.bg };

  if (slide.layout === 'cover' || slide.layout === 'section') {
    if (style?.coverStyle !== 'minimal' && style?.coverStyle !== 'executive') {
      slideObj.addShape('rect', {
        x: 0, y: 0, w: SLIDE_WIDTH_IN, h: 0.07,
        fill: { color: coverPal.accent }, line: { type: 'none' }
      });
    }
  } else if (headerStyle === 'band') {
    const bandBg = theme.coverBg || theme.accent;
    const bandFg = onColorFor(bandBg);
    const bandSub = bandFg === 'FFFFFF' ? 'E5E7EB' : '374151';
    const bandH = slide.subtitle ? 1.46 : 1.18;
    slideObj.addShape('rect', { x: 0, y: 0, w: SLIDE_WIDTH_IN, h: bandH, fill: { color: bandBg }, line: { type: 'none' } });
    slideObj.addShape('rect', { x: 0, y: bandH, w: SLIDE_WIDTH_IN, h: 0.05, fill: { color: theme.accent }, line: { type: 'none' } });
    if (slide.kicker) {
      slideObj.addText(formatKickerText(slide.kicker), {
        x: 0.72, y: 0.16, w: 9.0, h: 0.24,
        fontFace: cjk, fontSize: 9.5, bold: true, color: bandFg === 'FFFFFF' ? theme.coverAccent || 'F8FAFC' : theme.accent, margin: 0
      });
    }
    slideObj.addText(slide.title, {
      x: 0.72, y: slide.kicker ? 0.38 : 0.22, w: 11.8, h: 0.56,
      fontFace: cjk, fontSize: style?.density === 'compact' ? 21 : 23, bold: true, color: bandFg, margin: 0, valign: 'middle'
    });
    if (slide.subtitle) {
      slideObj.addText(slide.subtitle, {
        x: 0.72, y: slide.kicker ? 0.96 : 0.82, w: 11.8, h: 0.34,
        fontFace: cjk, fontSize: 12, color: bandSub, margin: 0
      });
    }
  } else if (headerStyle === 'executive') {
    const isCleanHw = Boolean(theme.huaweiClean);
    const headerY = 0.28;
    const navItems = !slide.appendix ? buildChapterNavItems(deck, slide.activeChapterNumber) : [];
    const hasNav = navItems.length >= 2;
    if (slide.kicker) {
      if (!isCleanHw) {
        slideObj.addShape('rect', {
          x: 0.72, y: headerY + 0.055, w: 0.04, h: 0.13,
          fill: { color: theme.accent }, line: { type: 'none' }
        });
      }
      slideObj.addText(slide.kicker, {
        x: isCleanHw ? 0.72 : 0.84, y: headerY, w: hasNav ? 6.0 : 9.5, h: 0.24,
        fontFace: cjk, fontSize: 9.5, bold: true, color: theme.muted, margin: 0, valign: 'middle'
      });
    }
    if (hasNav) {
      const navRuns = [];
      navItems.forEach((item, ni) => {
        if (ni > 0) {
          navRuns.push({ text: '  ·  ', options: { fontFace: cjk, fontSize: 8.5, color: theme.ruleColor || theme.border } });
        }
        navRuns.push({
          text: item.text,
          options: {
            fontFace: cjk,
            fontSize: 8.5,
            bold: item.active,
            color: item.active ? theme.accent : theme.muted
          }
        });
      });
      slideObj.addText(navRuns, {
        x: 7.00, y: headerY, w: 5.60, h: 0.24,
        align: 'right', valign: 'middle', margin: 0
      });
    }
    slideObj.addText(slide.title, {
      x: 0.72, y: slide.kicker ? headerY + 0.26 : 0.34, w: 11.88, h: 0.54,
      fontFace: cjk, fontSize: style?.density === 'compact' ? 20.5 : 22, bold: true, color: theme.slideTitle || theme.title, margin: 0, valign: 'middle'
    });
    if (slide.subtitle) {
      slideObj.addText(slide.subtitle, {
        x: 0.72, y: slide.kicker ? headerY + 0.80 : 0.90, w: 11.88, h: 0.30,
        fontFace: cjk, fontSize: 11.5, color: theme.muted, margin: 0, valign: 'middle'
      });
    }
    const ruleY = slide.subtitle ? 1.44 : 1.18;
    if (isCleanHw) {
      slideObj.addShape('rect', {
        x: 0.72, y: ruleY, w: SLIDE_WIDTH_IN - 1.44, h: 0.012,
        fill: { color: theme.ruleColor || 'BFBFBF' }, line: { type: 'none' }
      });
    } else {
      const redSegW = 0.62;
      slideObj.addShape('rect', {
        x: 0.72, y: ruleY, w: redSegW, h: 0.030,
        fill: { color: theme.accent }, line: { type: 'none' }
      });
      slideObj.addShape('rect', {
        x: 0.72 + redSegW, y: ruleY + 0.008, w: SLIDE_WIDTH_IN - 1.44 - redSegW, h: 0.014,
        fill: { color: theme.border }, line: { type: 'none' }
      });
    }
  } else {
    if (headerStyle !== 'minimal') {
      slideObj.addShape('rect', {
        x: 0, y: 0, w: SLIDE_WIDTH_IN, h: 0.07,
        fill: { color: theme.accent }, line: { type: 'none' }
      });
    }
    const headerY = 0.34;
    if (slide.kicker) {
      slideObj.addText(formatKickerText(slide.kicker), {
        x: 0.72, y: headerY, w: 9.0, h: 0.26,
        fontFace: cjk, fontSize: 10, bold: true, color: theme.accent, margin: 0
      });
    }
    slideObj.addText(slide.title, {
      x: 0.72, y: slide.kicker ? headerY + 0.24 : headerY, w: 11.4, h: 0.56,
      fontFace: cjk, fontSize: style?.density === 'compact' ? 21 : 23, bold: true, color: theme.title, margin: 0, valign: 'middle'
    });
    if (slide.subtitle) {
      slideObj.addText(slide.subtitle, {
        x: 0.72, y: slide.kicker ? headerY + 0.80 : headerY + 0.58, w: 11.4, h: 0.34,
        fontFace: cjk, fontSize: 12.5, color: theme.muted, margin: 0
      });
    }
    const ruleY = slide.subtitle ? 1.50 : 1.24;
    slideObj.addShape('rect', {
      x: 0.72, y: ruleY, w: SLIDE_WIDTH_IN - 1.44, h: 0.015,
      fill: { color: theme.border }, line: { type: 'none' }
    });
  }

  if (slide.layout !== 'cover' && slide.layout !== 'section') {
    if (style?.footerRule) {
      slideObj.addShape('rect', {
        x: 0.72, y: 6.96, w: SLIDE_WIDTH_IN - 1.44, h: 0.010,
        fill: { color: theme.ruleColor || theme.border }, line: { type: 'none' }
      });
    }
    slideObj.addText(slide.footer || deck.footer, {
      x: 0.72, y: 7.04, w: 9.5, h: 0.28,
      fontFace: cjk, fontSize: 9, color: theme.muted, margin: 0
    });
    if (style?.showPageNumber !== false) {
      const pageLabel = slide.pageNumberLabel || `${slide.index} / ${deck.slides.length}`;
      slideObj.addText(pageLabel, {
        x: 10.9, y: 7.04, w: 1.7, h: 0.28,
        fontFace: slide.appendix ? cjk : latin, fontSize: 9.5, bold: true, color: theme.muted, align: 'right', margin: 0
      });
    }
  }
  if (slide.notes) {
    slideObj.addNotes(slide.notes);
  }
};

const addCardPanel = (slideObj, theme, { x, y, w, h, accentTop = false, accentLeft = false, accentColor, fill, style, emphasis = false }) => {
  const cardStyle = style?.cardStyle || 'outlined';
  const isExec = style?.headerStyle === 'executive';
  const isCleanHw = Boolean(theme.huaweiClean);
  const boxSpec = cardShapeSpec(style, 0.08);
  if (isCleanHw) {
    slideObj.addShape('rect', {
      x, y, w, h,
      fill: { color: 'FFFFFF' },
      line: { color: theme.border, width: emphasis ? 1.5 : 0.9 }
    });
    return;
  }
  const borderLine = cardStyle === 'flat' ? { type: 'none' } : { color: theme.border, width: isExec ? 0.75 : 1 };
  const panelFill = fill || (cardStyle === 'filled' ? theme.surfaceAlt : theme.surface);
  slideObj.addShape(boxSpec.shape, {
    x, y, w, h, ...boxSpec.extra,
    fill: { color: panelFill },
    line: borderLine
  });
  const useTop = cardStyle === 'top-accent' || (accentTop && !isExec);
  const useSubtleExecTop = isExec && cardStyle === 'outlined' && accentTop;
  const isCalloutStrip = Boolean(accentLeft && fill && fill === theme.surfaceAlt);
  const useLeft = cardStyle === 'left-accent' || (accentLeft && (!isExec || cardStyle !== 'outlined' || isCalloutStrip));
  const inset = boxSpec.shape === 'rect' ? 0 : 0.02;
  const stripeColor = accentColor || (isExec && isCalloutStrip ? theme.accentSecondary : theme.accent);
  if (useTop) {
    slideObj.addShape('rect', { x: x + inset, y, w: w - inset * 2, h: 0.055, fill: { color: stripeColor }, line: { type: 'none' } });
  } else if (useSubtleExecTop) {
    slideObj.addShape('rect', {
      x: x + inset, y, w: w - inset * 2, h: 0.032,
      fill: { color: accentColor || theme.accentSecondary }, line: { type: 'none' }
    });
  }
  if (useLeft) {
    slideObj.addShape('rect', { x, y: y + (boxSpec.shape === 'rect' ? 0 : 0.06), w: 0.055, h: h - (boxSpec.shape === 'rect' ? 0 : 0.12), fill: { color: stripeColor }, line: { type: 'none' } });
  }
};

const addTakeawayBar = (slideObj, slide, deck) => {
  if (!slide.takeaway || slide.layout === 'cover' || slide.layout === 'section') return;
  const { theme, style } = deck;
  const isExec = style?.headerStyle === 'executive';
  const isCleanHw = Boolean(theme.huaweiClean);
  const boxSpec = cardShapeSpec(style, 0.05);
  const y = 6.26;
  const h = 0.56;
  if (isCleanHw) {
    slideObj.addShape('rect', {
      x: 0.72, y, w: 11.88, h,
      fill: { color: 'FFFFFF' },
      line: { color: theme.border, width: 1.0 }
    });
    const runs = richRunsFor(slide.takeaway, {
      color: theme.title,
      boldColor: theme.title,
      fontSize: 11.5,
      theme,
      autoLeadIn: true
    });
    slideObj.addText(runs, {
      x: 0.90, y: y + 0.05, w: 11.52, h: h - 0.10,
      valign: 'middle', margin: 0
    });
    return;
  }
  const tintFill = isExec && !theme.isDark ? mixHex('FFFFFF', theme.accent, 0.045) : (isExec ? theme.surfaceAlt : theme.accentSoft);
  const tintBorder = isExec && !theme.isDark ? mixHex(theme.border, theme.accent, 0.28) : (isExec ? theme.border : theme.accent);
  slideObj.addShape(boxSpec.shape, {
    x: 0.72, y, w: 11.88, h, ...boxSpec.extra,
    fill: { color: tintFill },
    line: { color: tintBorder, width: 0.75 }
  });
  slideObj.addShape('rect', {
    x: 0.72, y, w: isExec ? 0.065 : 0.10, h,
    fill: { color: theme.accent }, line: { type: 'none' }
  });
  const runs = richRunsFor(slide.takeaway, {
    color: theme.title,
    boldColor: isExec ? theme.accent : theme.title,
    fontSize: 11.5,
    theme,
    autoLeadIn: true
  });
  slideObj.addText(runs, {
    x: 0.96, y: y + 0.05, w: 11.48, h: h - 0.10,
    valign: 'middle', margin: 0
  });
};

const tableCellPptxRuns = (cellText, { fontSize, color, boldColor, theme, isFirstCol = false } = {}) => {
  const lines = String(cellText ?? '').split('\n').filter((line) => line.length > 0);
  if (lines.length <= 1 && !/\*\*[^*\n]+\*\*/u.test(lines[0] || '')) {
    return null;
  }
  const cjk = fontCjkOf(theme);
  const isCleanHw = Boolean(theme?.huaweiClean);
  const runs = [];
  lines.forEach((line, lIdx) => {
    const segs = parseRichSegments(line, { autoLeadIn: false });
    segs.forEach((seg, sIdx) => {
      const isLast = lIdx === lines.length - 1 && sIdx === segs.length - 1;
      const segColor = seg.explicitBold && isCleanHw
        ? theme.accent
        : (seg.bold ? (boldColor || theme.title) : color);
      runs.push({
        text: seg.text,
        options: {
          fontFace: cjk,
          fontSize,
          bold: seg.bold || (isFirstCol && lIdx === 0 && !line.startsWith('•')),
          color: segColor,
          ...(sIdx === 0 && lIdx < lines.length - 1 ? { paraSpaceAfter: 2 } : {}),
          ...(sIdx === segs.length - 1 && !isLast ? { breakLine: true } : {})
        }
      });
    });
  });
  return runs;
};

const computeTableRowHeights = (columns, rows, colWidthsRatio, totalW, maxTableH, fontSizePt, { minHeaderH = 0.42, minRowH = 0.38 } = {}) => {
  const colWidthsIn = Array.isArray(colWidthsRatio) && colWidthsRatio.length === columns.length
    ? colWidthsRatio.map((r) => totalW * r)
    : columns.map(() => totalW / Math.max(1, columns.length));
  const estCellH = (cellText, colWIn, fPt) => {
    const lines = String(cellText ?? '').split('\n').filter((l) => l.length > 0);
    if (lines.length === 0) return minRowH;
    let totalLines = 0;
    for (const line of lines) {
      totalLines += estimateWrappedLines(stripRichMarks(line), Math.max(0.6, colWIn - 0.14), fPt);
    }
    return Math.max(minRowH, 0.14 + (totalLines * fPt * 1.28) / 72);
  };
  const headerH = Math.max(minHeaderH, Math.min(0.58, ...[estCellH(columns.join(''), totalW, fontSizePt) * 0, minHeaderH]));
  const rawRowHeights = rows.map((row) => Math.max(
    minRowH,
    ...row.map((cell, ci) => estCellH(cell, colWidthsIn[ci] || 1.5, fontSizePt))
  ));
  const rawSum = headerH + rawRowHeights.reduce((a, b) => a + b, 0);
  if (rawSum <= maxTableH) {
    const stretchCap = Math.min(0.66, (maxTableH / (rows.length + 1)));
    return [headerH, ...rawRowHeights.map((rh) => Math.min(stretchCap, rh * (rawSum < maxTableH * 0.65 ? 1.18 : 1)))];
  }
  const availRowsH = Math.max(rows.length * 0.28, maxTableH - headerH);
  const sumRawRows = rawRowHeights.reduce((a, b) => a + b, 0) || 1;
  return [headerH, ...rawRowHeights.map((rh) => (rh / sumRawRows) * availRowsH)];
};

const addCircleBadge = (slideObj, { x, y, size = 0.30, glyph, fill, stroke, textColor, fontFace = FONT_SANS_LATIN, fontSize = 10.5, sharp = false }) => {
  slideObj.addShape(sharp ? 'rect' : 'ellipse', {
    x, y, w: size, h: size,
    fill: { color: fill },
    line: stroke ? { color: stroke, width: 1 } : { type: 'none' }
  });
  slideObj.addText(glyph, {
    x, y, w: size, h: size,
    fontFace, fontSize, bold: true, color: textColor, align: 'center', valign: 'middle', margin: 0
  });
};

const richRunsFor = (text, { color, boldColor, fontSize = 14.5, theme = undefined, bullet = false, breakLine = false, paraSpaceAfter = 0, autoLeadIn = false } = {}) => {
  const segments = parseRichSegments(text, { autoLeadIn });
  const cjk = fontCjkOf(theme);
  const isCleanHw = Boolean(theme?.huaweiClean);
  const hiColor = boldColor || theme?.title || color;
  return segments.map((seg, segIdx) => {
    const isFirst = segIdx === 0;
    const isLast = segIdx === segments.length - 1;
    const segColor = seg.explicitBold && isCleanHw
      ? theme.accent
      : (seg.bold ? hiColor : color);
    // Paragraph-level properties (bullet, paraSpaceAfter) MUST stay on the first run only;
    // placing paraSpaceAfter on a subsequent run causes pptxgenjs to emit a second <a:pPr><a:buNone/> mid-paragraph!
    return {
      text: seg.text,
      options: {
        ...(isFirst && bullet ? { bullet: { characterCode: '2022', indent: 14 } } : {}),
        ...(isFirst && paraSpaceAfter ? { paraSpaceAfter } : {}),
        color: segColor,
        bold: seg.bold,
        fontFace: cjk,
        fontSize,
        ...(isLast && breakLine ? { breakLine: true } : {})
      }
    };
  });
};

const computeSlidePointBands = (slide, topY, contentBottomY, scale = 1, { allowBottom = true } = {}) => {
  const topItems = Array.isArray(slide?.topBullets) ? slide.topBullets.filter(Boolean).slice(0, 4) : [];
  const bottomItems = allowBottom && Array.isArray(slide?.bottomBullets) ? slide.bottomBullets.filter(Boolean).slice(0, 4) : [];
  if (topItems.length === 0 && bottomItems.length === 0) {
    return {
      topBand: null,
      bottomBand: null,
      midTopY: topY,
      midBottomY: contentBottomY,
      midH: Math.max(1.2, contentBottomY - topY)
    };
  }
  const ptSize = Math.round(11.6 * scale * 10) / 10;
  const estBandH = (items) => {
    if (items.length === 0) return { h: 0, cols: 1 };
    const useTwoCols = items.length >= 2 && items.every((it) => visualUnits(it) <= 38);
    const cols = useTwoCols ? 2 : 1;
    const colW = useTwoCols ? 5.76 : 11.88;
    const rows = Math.ceil(items.length / cols);
    let h = 0;
    for (let r = 0; r < rows; r += 1) {
      const rowItems = items.slice(r * cols, (r + 1) * cols);
      const maxLines = Math.max(1, ...rowItems.map((it) => estimateWrappedLines(it, colW - 0.16, ptSize)));
      h += (maxLines * ptSize * 1.28) / 72 + 0.06;
    }
    return { h: Math.min(1.06, Math.max(0.36, h + 0.10)), cols };
  };
  const totalAvail = Math.max(1.5, contentBottomY - topY);
  const topEst = estBandH(topItems);
  const botEst = estBandH(bottomItems);
  const topGap = topItems.length ? 0.12 : 0;
  const botGap = bottomItems.length ? 0.12 : 0;
  const minMidH = Math.min(2.25, totalAvail * 0.52);
  let topH = topEst.h;
  let botH = botEst.h;
  const maxBandsH = Math.max(0.6, totalAvail - minMidH - topGap - botGap);
  if (topH + botH > maxBandsH && topH + botH > 0) {
    const ratio = maxBandsH / (topH + botH);
    topH *= ratio;
    botH *= ratio;
  }
  const topBand = topItems.length
    ? { y: topY, h: topH, cols: topEst.cols, items: topItems }
    : null;
  const midTopY = topBand ? topY + topH + topGap : topY;
  const bottomBand = bottomItems.length
    ? { y: contentBottomY - botH, h: botH, cols: botEst.cols, items: bottomItems }
    : null;
  const midBottomY = bottomBand ? contentBottomY - botH - botGap : contentBottomY;
  return {
    topBand,
    bottomBand,
    midTopY,
    midBottomY,
    midH: Math.max(1.2, midBottomY - midTopY)
  };
};

const renderPointBandPptx = (slideObj, band, theme, { isBottom = false, fontSize = 11.4 } = {}) => {
  if (!band || !Array.isArray(band.items) || band.items.length === 0) return;
  const ruleHex = theme.ruleColor || 'D9D9D9';
  if (isBottom) {
    slideObj.addShape('rect', {
      x: 0.72, y: band.y, w: 11.88, h: 0.010,
      fill: { color: ruleHex }, line: { type: 'none' }
    });
  } else {
    slideObj.addShape('rect', {
      x: 0.72, y: band.y + band.h - 0.010, w: 11.88, h: 0.010,
      fill: { color: ruleHex }, line: { type: 'none' }
    });
  }
  const textY = isBottom ? band.y + 0.06 : band.y + 0.01;
  const textH = Math.max(0.24, band.h - 0.08);
  if (band.cols === 2) {
    const colW = 5.76;
    const gapX = 0.36;
    const mid = Math.ceil(band.items.length / 2);
    [band.items.slice(0, mid), band.items.slice(mid)].forEach((colItems, ci) => {
      if (colItems.length === 0) return;
      slideObj.addText(bulletRuns(colItems, theme.body, fontSize, theme, 3), {
        x: 0.72 + ci * (colW + gapX), y: textY, w: colW, h: textH,
        valign: 'middle', margin: 0
      });
    });
  } else {
    slideObj.addText(bulletRuns(band.items, theme.body, fontSize, theme, 3), {
      x: 0.72, y: textY, w: 11.88, h: textH,
      valign: 'middle', margin: 0
    });
  }
};

const renderPointBandHtml = (boxName, band, theme, { box, isBottom = false, fontPx = 13.5 } = {}) => {
  if (!band || !Array.isArray(band.items) || band.items.length === 0) return '';
  const isCleanHw = Boolean(theme.huaweiClean);
  const ruleCss = isBottom
    ? `border-top:1px solid ${hexCss(theme.ruleColor || 'D9D9D9')};padding:6px 0 0;`
    : `border-bottom:1px solid ${hexCss(theme.ruleColor || 'D9D9D9')};padding:0 0 6px;`;
  const gridCss = band.cols === 2
    ? 'display:grid;grid-template-columns:1fr 1fr;column-gap:28px;row-gap:3px;'
    : 'display:flex;flex-direction:column;gap:3px;';
  const itemsHtml = band.items.map((b) =>
    `<div style="display:flex;align-items:baseline;gap:7px;font-size:${fontPx}px;line-height:1.30;color:var(--body);"><span style="color:var(--accent);font-weight:700;flex:none;">•</span><span style="min-width:0;">${renderRichInlineHtml(b, { autoLeadIn: true, accentExplicitBold: isCleanHw })}</span></div>`
  ).join('');
  return box(boxName, 0.72, band.y, 11.88, band.h, `border:none;background:transparent;display:flex;flex-direction:column;justify-content:center;${ruleCss}`, `<div style="${gridCss}">${itemsHtml}</div>`);
};

const renderHuaweiFramedBulletsPptx = (slideObj, items, theme, { x, y, w, h, fontSize = 12, gap = 0.09 } = {}) => {
  if (!Array.isArray(items) || items.length === 0) return;
  const paraSpace = Math.max(4, Math.min(8, Math.round(gap * 60)));
  slideObj.addText(bulletRuns(items, theme.body, fontSize, theme, paraSpace), {
    x, y, w, h, valign: 'top', margin: 0
  });
};

const renderHuaweiFramedBulletsHtml = (items, { accentExplicitBold = false, fontPx = 14, compact = false } = {}) => {
  if (!Array.isArray(items) || items.length === 0) return '';
  return `<ul class="bullets sm" style="margin:0;padding-left:18px;font-size:${fontPx}px;line-height:${compact ? '1.34' : '1.40'};">${items.map((b) => `<li style="margin-bottom:${compact ? 4 : 6}px;">${renderRichInlineHtml(b, { autoLeadIn: true, accentExplicitBold })}</li>`).join('')}</ul>`;
};

const bulletRuns = (items, color, fontSize = 14.5, theme = undefined, paraSpaceAfter = 7) => items.flatMap((text, idx) =>
  richRunsFor(text, {
    color,
    boldColor: theme?.title || color,
    fontSize,
    theme,
    bullet: true,
    breakLine: idx < items.length - 1,
    paraSpaceAfter,
    autoLeadIn: true
  }));

const renderSlideToPptx = (pptx, slideObj, slide, deck, { rasterizedSvgs } = {}) => {
  const { theme, style } = deck;
  const cjk = fontCjkOf(theme);
  const latin = fontLatinOf(theme);
  const scale = style?.density === 'compact' ? 0.91 : (style?.density === 'airy' ? 1.04 : 1);
  const pt = (size) => Math.round(size * scale * 10) / 10;
  addSlideChrome(slideObj, slide, deck);
  const topY = headerTopYFor(slide, style);
  const contentBottomY = contentBottomYFor(slide);
  const contentH = contentBottomY - topY;
  const panel = (opts) => addCardPanel(slideObj, theme, { ...opts, style });

  switch (slide.layout) {
    case 'cover': {
      const cp = coverPaletteOf(theme);
      const coverStyle = style?.coverStyle || 'split';
      const boxSpec = cardShapeSpec(style, 0.10);
      const coverIsDark = isDarkColor(cp.bg);
      if (coverStyle === 'band') {
        slideObj.addShape('rect', {
          x: 0, y: 1.55, w: SLIDE_WIDTH_IN, h: 3.35,
          fill: { color: cp.surface }, line: { type: 'none' }
        });
        slideObj.addShape('rect', {
          x: 0, y: 1.55, w: 0.22, h: 3.35,
          fill: { color: cp.accent }, line: { type: 'none' }
        });
      } else if (coverStyle === 'executive') {
        if (theme.huaweiClean) {
          slideObj.addShape('rect', {
            x: SLIDE_WIDTH_IN - 0.03, y: 0, w: 0.03, h: SLIDE_HEIGHT_IN,
            fill: { color: cp.accent }, line: { type: 'none' }
          });
          slideObj.addShape('rect', {
            x: 0.88, y: 5.36, w: 11.42, h: 0.012,
            fill: { color: cp.border }, line: { type: 'none' }
          });
        } else {
          // Authentic Huawei Corporate Cover: generous white/obsidian canvas with restrained narrow right structural edge bar
          // (top Huawei Red + bottom Charcoal/Accent) and clean bottom horizontal divider line.
          const barW = 0.12;
          const railW = 0.44;
          const railX = SLIDE_WIDTH_IN - railW;
          const lowerBarColor = coverIsDark ? mixHex(cp.surface, cp.border, 0.45) : (theme.accentSecondary || '262626');
          slideObj.addShape('rect', {
            x: railX, y: 0, w: railW, h: SLIDE_HEIGHT_IN,
            fill: { color: cp.surface }, line: { type: 'none' }
          });
          slideObj.addShape('rect', {
            x: railX, y: 0, w: 0.012, h: SLIDE_HEIGHT_IN,
            fill: { color: cp.border }, line: { type: 'none' }
          });
          slideObj.addShape('rect', {
            x: SLIDE_WIDTH_IN - barW, y: 0, w: barW, h: 2.35,
            fill: { color: cp.accent }, line: { type: 'none' }
          });
          slideObj.addShape('rect', {
            x: SLIDE_WIDTH_IN - barW, y: 2.35, w: barW, h: SLIDE_HEIGHT_IN - 2.35,
            fill: { color: lowerBarColor }, line: { type: 'none' }
          });
          // Full content-width bottom hairline rule separating title zone and metadata footer
          slideObj.addShape('rect', {
            x: 0.88, y: 5.36, w: 11.42, h: 0.014,
            fill: { color: cp.border }, line: { type: 'none' }
          });
        }
      } else if (coverStyle === 'minimal') {
        slideObj.addShape('rect', {
          x: 1.15, y: 4.95, w: 2.4, h: 0.08,
          fill: { color: cp.accent }, line: { type: 'none' }
        });
      } else {
        const layerFill = mixHex(cp.surface, cp.accent, coverIsDark ? 0.14 : 0.08);
        const softLayer = mixHex(cp.surface, cp.border, coverIsDark ? 0.25 : 0.35);
        slideObj.addShape('rect', { x: 0.78, y: 1.55, w: 0.08, h: 3.6, fill: { color: cp.accent }, line: { type: 'none' } });
        slideObj.addShape(boxSpec.shape, {
          x: 9.75, y: 0.72, w: 3.15, h: 6.05, ...boxSpec.extra,
          fill: { color: layerFill }, line: { color: cp.border, width: 0.75 }
        });
        slideObj.addShape(boxSpec.shape, {
          x: 10.22, y: 1.28, w: 2.38, h: 2.20, ...boxSpec.extra,
          fill: { color: cp.surface }, line: { color: cp.border, width: 0.75 }
        });
        slideObj.addShape('rect', { x: 10.22, y: 1.28, w: 2.38, h: 0.06, fill: { color: cp.accent }, line: { type: 'none' } });
        slideObj.addShape(boxSpec.shape, {
          x: 10.52, y: 1.72, w: 1.75, h: 0.14, ...boxSpec.extra,
          fill: { color: cp.accent }, line: { type: 'none' }
        });
        slideObj.addShape(boxSpec.shape, {
          x: 10.52, y: 2.06, w: 1.30, h: 0.10, ...boxSpec.extra,
          fill: { color: softLayer }, line: { type: 'none' }
        });
        slideObj.addShape(boxSpec.shape, {
          x: 10.52, y: 2.34, w: 1.55, h: 0.10, ...boxSpec.extra,
          fill: { color: softLayer }, line: { type: 'none' }
        });
        slideObj.addShape(boxSpec.shape, {
          x: 10.22, y: 3.84, w: 2.38, h: 2.35, ...boxSpec.extra,
          fill: { color: softLayer }, line: { color: cp.border, width: 0.75 }
        });
        slideObj.addShape('rect', { x: 10.22, y: 3.84, w: 0.07, h: 2.35, fill: { color: theme.accentSecondary }, line: { type: 'none' } });
        slideObj.addShape(boxSpec.shape, {
          x: 10.52, y: 4.30, w: 1.40, h: 0.12, ...boxSpec.extra,
          fill: { color: theme.accentSecondary }, line: { type: 'none' }
        });
        slideObj.addShape(boxSpec.shape, {
          x: 10.52, y: 4.66, w: 1.78, h: 0.10, ...boxSpec.extra,
          fill: { color: cp.border }, line: { type: 'none' }
        });
        slideObj.addShape(boxSpec.shape, {
          x: 10.52, y: 4.94, w: 1.15, h: 0.10, ...boxSpec.extra,
          fill: { color: cp.border }, line: { type: 'none' }
        });
      }

      const isExecCover = coverStyle === 'executive';
      const contentX = isExecCover ? 0.88 : 1.15;
      const contentW = isExecCover ? 11.42 : 8.2;
      if (slide.kicker) {
        if (isExecCover && !theme.huaweiClean) {
          slideObj.addShape('rect', {
            x: contentX, y: 1.62, w: 0.68, h: 0.055,
            fill: { color: cp.accent }, line: { type: 'none' }
          });
          slideObj.addText(formatKickerText(slide.kicker), {
            x: contentX + 0.84, y: 1.49, w: contentW - 0.84, h: 0.30,
            fontFace: cjk, fontSize: 11.5, bold: true, color: coverIsDark ? cp.body : cp.muted, margin: 0, valign: 'middle'
          });
        } else if (isExecCover && theme.huaweiClean) {
          slideObj.addText(formatKickerText(slide.kicker), {
            x: contentX, y: 1.49, w: contentW, h: 0.30,
            fontFace: cjk, fontSize: 11.5, bold: true, color: cp.muted, margin: 0, valign: 'middle'
          });
        } else {
          slideObj.addText(formatKickerText(slide.kicker), {
            x: contentX, y: 1.56, w: contentW, h: 0.36,
            fontFace: cjk, fontSize: 12, bold: true, color: cp.accent, margin: 0
          });
        }
      }
      const coverTitleUnits = visualUnits(slide.title);
      const execTitlePt = coverTitleUnits > 22 ? 32 : 38;
      const execTitleSingleLine = isExecCover && estimateWrappedLines(slide.title, contentW, execTitlePt) <= 1;
      const coverTitleY = isExecCover ? (execTitleSingleLine ? 2.18 : 2.02) : 2.04;
      const coverTitleH = isExecCover ? (execTitleSingleLine ? 0.82 : 1.52) : 1.65;
      slideObj.addText(slide.title, {
        x: contentX, y: coverTitleY, w: isExecCover ? contentW : 8.8, h: coverTitleH,
        fontFace: cjk, fontSize: isExecCover ? execTitlePt : 34, bold: true, color: cp.title, margin: 0, valign: 'top'
      });
      const execRuleY = execTitleSingleLine ? 3.12 : 3.60;
      if (isExecCover) {
        if (theme.huaweiClean) {
          slideObj.addShape('rect', {
            x: contentX, y: execRuleY, w: 1.4, h: 0.020,
            fill: { color: cp.accent }, line: { type: 'none' }
          });
        } else {
          // Signature short Huawei Red bar under the cover headline when no kicker placed one
          slideObj.addShape('rect', {
            x: contentX, y: execRuleY, w: 0.72, h: 0.048,
            fill: { color: cp.accent }, line: { type: 'none' }
          });
        }
      }
      if (slide.subtitle) {
        slideObj.addText(slide.subtitle, {
          x: contentX, y: isExecCover ? execRuleY + 0.28 : 3.82, w: contentW, h: 1.00,
          fontFace: cjk, fontSize: isExecCover ? 16 : 16.5, color: cp.body, margin: 0, valign: 'top'
        });
      }
      const metaParts = [slide.author, slide.date].filter(Boolean);
      if (metaParts.length > 0) {
        slideObj.addText(metaParts.join('  |  '), {
          x: contentX, y: isExecCover ? 5.52 : 5.55, w: deck.classification ? 8.0 : contentW, h: 0.34,
          fontFace: cjk, fontSize: isExecCover ? 12 : 12.5, color: isExecCover ? (coverIsDark ? cp.body : theme.body) : cp.muted, margin: 0
        });
      }
      if (deck.classification) {
        slideObj.addText(deck.classification, {
          x: isExecCover ? 9.6 : 7.0, y: isExecCover ? 5.52 : 5.55, w: isExecCover ? 2.70 : 2.23, h: 0.34,
          fontFace: cjk, fontSize: 11, bold: true, color: cp.muted, align: 'right', margin: 0
        });
      }
      if (slide.tags?.length) {
        let tagX = contentX;
        const tagSpec = cardShapeSpec(style, 0.14);
        const tagFill = isExecCover
          ? (coverIsDark ? mixHex(cp.surface, cp.border, 0.32) : cp.surface)
          : (coverIsDark ? mixHex(cp.bg, cp.accent, 0.22) : theme.accentSoft);
        const tagBorder = isExecCover ? cp.border : cp.accent;
        const tagText = isExecCover
          ? (coverIsDark ? 'E2E8F0' : (theme.body || '333333'))
          : (coverIsDark && contrastRatio(cp.accent, tagFill) < 4.5 ? 'FFFFFF' : cp.accent);
        const tagY = isExecCover ? 6.02 : 6.12;
        for (const tag of slide.tags.slice(0, 4)) {
          const tagW = Math.min(2.2, Math.max(1.15, visualUnits(tag) * 0.16 + 0.45));
          slideObj.addShape(tagSpec.shape, {
            x: tagX, y: tagY, w: tagW, h: 0.36, ...tagSpec.extra,
            fill: { color: tagFill }, line: { color: tagBorder, width: 0.75 }
          });
          slideObj.addText(tag, {
            x: tagX, y: tagY, w: tagW, h: 0.36,
            fontFace: cjk, fontSize: 10, bold: !isExecCover, color: tagText, align: 'center', valign: 'middle', margin: 0
          });
          tagX += tagW + 0.14;
          if (tagX > 11.8) break;
        }
      }
      break;
    }

    case 'section': {
      const cp = coverPaletteOf(theme);
      const isExecSection = style?.coverStyle === 'executive' || style?.headerStyle === 'executive';
      if (isExecSection && theme.huaweiClean) {
        slideObj.addShape('rect', {
          x: 0.92, y: 2.18, w: 1.92, h: 1.92,
          fill: { color: 'FFFFFF' },
          line: { color: theme.border, width: 1.5 }
        });
        if (slide.number) {
          slideObj.addText(slide.number, {
            x: 0.92, y: 2.26, w: 1.92, h: slide.kicker && slide.kicker !== slide.number ? 1.24 : 1.76,
            fontFace: latin, fontSize: 64, bold: true, color: theme.accent, align: 'center', valign: 'middle', margin: 0
          });
        }
        if (slide.kicker && slide.kicker !== slide.number) {
          slideObj.addText(formatKickerText(slide.kicker), {
            x: 1.00, y: 3.52, w: 1.76, h: 0.40,
            fontFace: cjk, fontSize: 10.5, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
          });
        }
        slideObj.addText(slide.title, {
          x: 3.36, y: 2.20, w: 9.0, h: 1.08,
          fontFace: cjk, fontSize: 32, bold: true, color: theme.slideTitle || theme.accent, margin: 0, valign: 'top'
        });
        slideObj.addShape('rect', {
          x: 3.36, y: 3.36, w: 8.80, h: 0.012,
          fill: { color: theme.ruleColor || 'BFBFBF' }, line: { type: 'none' }
        });
        if (slide.subtitle) {
          slideObj.addText(slide.subtitle, {
            x: 3.36, y: 3.56, w: 8.80, h: 0.85,
            fontFace: cjk, fontSize: 15, color: theme.body, margin: 0, valign: 'top'
          });
        }
        const chips = slide.tags?.length ? slide.tags : slide.bullets;
        if (chips?.length) {
          let chipX = 3.36;
          const chipY = 4.68;
          for (const chip of chips.slice(0, 4)) {
            const chipW = Math.min(2.65, Math.max(1.35, visualUnits(chip) * 0.15 + 0.48));
            if (chipX + chipW > 12.6) break;
            slideObj.addShape('rect', {
              x: chipX, y: chipY, w: chipW, h: 0.44,
              fill: { color: 'FFFFFF' }, line: { color: theme.border, width: 1.0 }
            });
            slideObj.addText(chip, {
              x: chipX + 0.10, y: chipY, w: chipW - 0.20, h: 0.44,
              fontFace: cjk, fontSize: 11, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
            });
            chipX += chipW + 0.18;
          }
        }
        break;
      }
      if (isExecSection) {
        // Authentic Huawei Chapter Divider: crisp neutral canvas (zero pink tint), solid Huawei Navy
        // left anchor block with white oversized numeral, razor-sharp Huawei Red vertical seam.
        const anchorBg = theme.tableHeaderBg || theme.accentSecondary || '262626';
        const anchorFg = onColorFor(anchorBg);
        const anchorMuted = anchorFg === 'FFFFFF' ? 'CBD8EB' : theme.muted;
        const anchorLower = mixHex(anchorBg, anchorFg === 'FFFFFF' ? 'FFFFFF' : '000000', 0.08);
        const redAccent = cp.accent;
        slideObj.addShape('rect', {
          x: 0, y: 0, w: SLIDE_WIDTH_IN, h: SLIDE_HEIGHT_IN,
          fill: { color: theme.bg }, line: { type: 'none' }
        });
        slideObj.addShape('rect', {
          x: 0, y: 0, w: 3.15, h: SLIDE_HEIGHT_IN,
          fill: { color: anchorBg }, line: { type: 'none' }
        });
        slideObj.addShape('rect', {
          x: 0, y: 5.60, w: 3.15, h: SLIDE_HEIGHT_IN - 5.60,
          fill: { color: anchorLower }, line: { type: 'none' }
        });
        slideObj.addShape('rect', {
          x: 3.15, y: 0, w: 0.015, h: SLIDE_HEIGHT_IN,
          fill: { color: theme.border }, line: { type: 'none' }
        });
        slideObj.addShape('rect', {
          x: 3.15, y: 1.95, w: 0.055, h: 3.20,
          fill: { color: redAccent }, line: { type: 'none' }
        });
        if (slide.number) {
          slideObj.addText(slide.number, {
            x: 0.42, y: 2.12, w: 2.30, h: 1.60,
            fontFace: latin, fontSize: 72, bold: true, color: anchorFg, align: 'center', valign: 'middle', margin: 0
          });
        }
        if (slide.kicker && slide.kicker !== slide.number) {
          slideObj.addText(formatKickerText(slide.kicker), {
            x: 0.42, y: 3.82, w: 2.30, h: 0.42,
            fontFace: cjk, fontSize: 11.5, bold: true, color: anchorMuted, align: 'center', valign: 'top', margin: 0
          });
        }
        slideObj.addShape('rect', {
          x: 3.88, y: 2.10, w: 0.78, h: 0.055,
          fill: { color: redAccent }, line: { type: 'none' }
        });
        slideObj.addText(slide.title, {
          x: 3.88, y: 2.32, w: 8.50, h: 1.15,
          fontFace: cjk, fontSize: 33, bold: true, color: theme.title, margin: 0, valign: 'top'
        });
        if (slide.subtitle) {
          slideObj.addText(slide.subtitle, {
            x: 3.88, y: 3.55, w: 8.30, h: 0.85,
            fontFace: cjk, fontSize: 15.5, color: theme.body, margin: 0, valign: 'top'
          });
        }
        const chips = slide.tags?.length ? slide.tags : slide.bullets;
        if (chips?.length) {
          const chipSpec = cardShapeSpec(style, 0.10);
          let chipX = 3.88;
          const chipY = 4.78;
          const chipTextCol = theme.isDark ? theme.title : (theme.accentSecondary || theme.title);
          for (const chip of chips.slice(0, 4)) {
            const chipW = Math.min(2.65, Math.max(1.35, visualUnits(chip) * 0.15 + 0.48));
            if (chipX + chipW > 12.6) break;
            slideObj.addShape(chipSpec.shape, {
              x: chipX, y: chipY, w: chipW, h: 0.44, ...chipSpec.extra,
              fill: { color: theme.surfaceAlt }, line: { color: theme.border, width: 0.75 }
            });
            slideObj.addText(chip, {
              x: chipX + 0.10, y: chipY, w: chipW - 0.20, h: 0.44,
              fontFace: cjk, fontSize: 11, bold: true, color: chipTextCol, align: 'center', valign: 'middle', margin: 0
            });
            chipX += chipW + 0.18;
          }
        }
        break;
      }
      const coverIsDark = isDarkColor(cp.bg);
      const railFill = mixHex(cp.surface, cp.border, coverIsDark ? 0.30 : 0.32);
      const softBg = mixHex(cp.bg, cp.accent, coverIsDark ? 0.16 : 0.05);
      slideObj.addShape('rect', {
        x: 0, y: 0, w: SLIDE_WIDTH_IN, h: SLIDE_HEIGHT_IN,
        fill: { color: softBg }, line: { type: 'none' }
      });
      slideObj.addShape('rect', {
        x: 0, y: 0, w: 3.15, h: SLIDE_HEIGHT_IN,
        fill: { color: cp.surface }, line: { type: 'none' }
      });
      slideObj.addShape('rect', {
        x: 3.15, y: 0, w: 0.018, h: SLIDE_HEIGHT_IN,
        fill: { color: cp.border }, line: { type: 'none' }
      });
      slideObj.addShape('rect', {
        x: 0, y: 2.15, w: 0.10, h: 2.80,
        fill: { color: cp.accent }, line: { type: 'none' }
      });
      if (slide.number) {
        slideObj.addText(slide.number, {
          x: 0.45, y: 2.15, w: 2.30, h: 1.60,
          fontFace: latin, fontSize: 72, bold: true, color: cp.accent, align: 'center', valign: 'middle', margin: 0
        });
      }
      if (slide.kicker && slide.kicker !== slide.number) {
        slideObj.addText(formatKickerText(slide.kicker), {
          x: 0.45, y: 3.85, w: 2.30, h: 0.42,
          fontFace: cjk, fontSize: 11.5, bold: true, color: cp.muted, align: 'center', valign: 'top', margin: 0
        });
      }
      slideObj.addShape('rect', {
        x: 3.88, y: 2.10, w: 0.78, h: 0.055,
        fill: { color: cp.accent }, line: { type: 'none' }
      });
      slideObj.addText(slide.title, {
        x: 3.88, y: 2.32, w: 8.50, h: 1.15,
        fontFace: cjk, fontSize: 33, bold: true, color: cp.title, margin: 0, valign: 'top'
      });
      if (slide.subtitle) {
        slideObj.addText(slide.subtitle, {
          x: 3.88, y: 3.55, w: 8.30, h: 0.85,
          fontFace: cjk, fontSize: 15.5, color: cp.body, margin: 0, valign: 'top'
        });
      }
      const chips = slide.tags?.length ? slide.tags : slide.bullets;
      if (chips?.length) {
        const chipSpec = cardShapeSpec(style, 0.10);
        let chipX = 3.88;
        const chipY = 4.78;
        for (const chip of chips.slice(0, 4)) {
          const chipW = Math.min(2.65, Math.max(1.35, visualUnits(chip) * 0.15 + 0.48));
          if (chipX + chipW > 12.6) break;
          slideObj.addShape(chipSpec.shape, {
            x: chipX, y: chipY, w: chipW, h: 0.44, ...chipSpec.extra,
            fill: { color: railFill }, line: { color: cp.border, width: 0.75 }
          });
          slideObj.addText(chip, {
            x: chipX + 0.10, y: chipY, w: chipW - 0.20, h: 0.44,
            fontFace: cjk, fontSize: 11, bold: true, color: cp.title, align: 'center', valign: 'middle', margin: 0
          });
          chipX += chipW + 0.18;
        }
      }
      break;
    }

    case 'agenda': {
      const { twoCol, rows, colW, gapX, gapY, cardH, startY } = computeAgendaLayout(slide, topY, contentBottomY);
      const isExec = style?.headerStyle === 'executive';
      const pSpec = pillShapeSpec(style, 0.14);
      slide.items.forEach((item, idx) => {
        const col = twoCol ? idx % 2 : 0;
        const row = twoCol ? Math.floor(idx / 2) : idx;
        const x = 0.72 + col * (colW + gapX);
        const y = startY + row * (cardH + gapY);
        const displayTitle = stripDuplicateAgendaPrefix(item.title, item.number);
        const hasPageRange = Boolean(item.pageRange);
        const rangeW = hasPageRange ? Math.min(1.55, Math.max(0.76, visualUnits(item.pageRange) * 0.11 + 0.28)) : 0;
        if (isExec && theme.huaweiClean) {
          slideObj.addShape('rect', {
            x, y, w: colW, h: cardH,
            fill: { color: 'FFFFFF' },
            line: { color: theme.border, width: 0.9 }
          });
          slideObj.addShape('rect', {
            x: x + 0.84, y, w: 0.012, h: cardH,
            fill: { color: theme.border }, line: { type: 'none' }
          });
          slideObj.addText(item.number, {
            x: x + 0.06, y: y + 0.04, w: 0.72, h: cardH - 0.08,
            fontFace: latin, fontSize: twoCol ? 20 : 23, bold: true, color: idx === 0 ? theme.accent : theme.title, valign: 'middle', align: 'center', margin: 0
          });
          const textX = x + 1.04;
          const textW = colW - 1.18 - (rangeW ? rangeW + 0.16 : 0);
          slideObj.addText(displayTitle, {
            x: textX, y: y + (item.detail ? 0.12 : 0.08), w: textW, h: item.detail ? 0.38 : cardH - 0.16,
            fontFace: cjk, fontSize: pt(twoCol ? 15.5 : 17.5), bold: true, color: theme.title, valign: 'middle', margin: 0
          });
          if (item.detail) {
            slideObj.addText(item.detail, {
              x: textX, y: y + 0.50, w: textW, h: cardH - 0.58,
              fontFace: cjk, fontSize: pt(11.5), color: theme.muted, valign: 'top', margin: 0
            });
          }
          if (hasPageRange) {
            slideObj.addText(item.pageRange, {
              x: x + colW - rangeW - 0.12, y: y + (cardH - 0.30) / 2, w: rangeW, h: 0.30,
              fontFace: cjk, fontSize: pt(10.5), bold: idx === 0, color: idx === 0 ? theme.accent : theme.title, align: 'right', valign: 'middle', margin: 0
            });
          }
        } else if (isExec) {
          // Authentic Huawei borderless divider-list TOC: bold numeral (01 red, 02+ muted charcoal),
          // clean white row, crisp 1px horizontal divider line between chapters.
          const numColor = idx === 0 ? theme.accent : (theme.isDark ? theme.body : '575756');
          slideObj.addText(item.number, {
            x: x + 0.08, y: y + 0.06, w: 0.72, h: cardH - 0.12,
            fontFace: latin, fontSize: twoCol ? 22 : 25, bold: true, color: numColor, valign: 'middle', align: 'left', margin: 0
          });
          const textX = x + 0.90;
          const textW = colW - 0.98 - (rangeW ? rangeW + 0.18 : 0);
          slideObj.addText(displayTitle, {
            x: textX, y: y + (item.detail ? 0.14 : 0.08), w: textW, h: item.detail ? 0.40 : cardH - 0.16,
            fontFace: cjk, fontSize: pt(twoCol ? 16 : 18), bold: true, color: theme.title, valign: 'middle', margin: 0
          });
          if (item.detail) {
            slideObj.addText(item.detail, {
              x: textX, y: y + 0.54, w: textW, h: cardH - 0.62,
              fontFace: cjk, fontSize: pt(12), color: theme.muted, valign: 'top', margin: 0
            });
          }
          if (hasPageRange) {
            slideObj.addText(item.pageRange, {
              x: x + colW - rangeW - 0.06, y: y + (cardH - 0.30) / 2, w: rangeW, h: 0.30,
              fontFace: cjk, fontSize: pt(10.5), bold: idx === 0, color: idx === 0 ? theme.accent : theme.muted, align: 'right', valign: 'middle', margin: 0
            });
          }
          if (row < rows - 1) {
            slideObj.addShape('rect', {
              x, y: y + cardH + gapY * 0.5, w: colW, h: 0.012,
              fill: { color: theme.border }, line: { type: 'none' }
            });
          }
        } else {
          panel({ x, y, w: colW, h: cardH, accentLeft: true });
          slideObj.addText(item.number, {
            x: x + 0.22, y: y + 0.12, w: 0.66, h: cardH - 0.24,
            fontFace: latin, fontSize: 20, bold: true, color: theme.accent, valign: 'middle', align: 'center', margin: 0
          });
          const textX = x + 1.0;
          const textW = colW - 1.24 - (rangeW ? rangeW + 0.14 : 0);
          slideObj.addText(displayTitle, {
            x: textX, y: y + (item.detail ? 0.14 : 0.12), w: textW, h: item.detail ? 0.36 : cardH - 0.24,
            fontFace: cjk, fontSize: pt(15.5), bold: true, color: theme.title, valign: 'middle', margin: 0
          });
          if (item.detail) {
            slideObj.addText(item.detail, {
              x: textX, y: y + 0.52, w: textW, h: cardH - 0.62,
              fontFace: cjk, fontSize: pt(12), color: theme.muted, valign: 'top', margin: 0
            });
          }
          if (hasPageRange) {
            slideObj.addShape(pSpec.shape, {
              x: x + colW - rangeW - 0.18, y: y + (cardH - 0.30) / 2, w: rangeW, h: 0.30, ...pSpec.extra,
              fill: { color: theme.surfaceAlt }, line: { color: theme.border, width: 0.6 }
            });
            slideObj.addText(item.pageRange, {
              x: x + colW - rangeW - 0.16, y: y + (cardH - 0.30) / 2, w: rangeW - 0.04, h: 0.30,
              fontFace: cjk, fontSize: pt(9.5), bold: true, color: theme.muted, align: 'center', valign: 'middle', margin: 0
            });
          }
        }
      });
      break;
    }

    case 'executive-summary': {
      const isExec = style?.headerStyle === 'executive';
      const hasDecision = Boolean(slide.decision);
      const verdictH = 0.88;
      const decisionH = hasDecision ? 0.66 : 0;
      const gapY = 0.22;
      const pillarsTopY = topY + verdictH + gapY;
      const pillarsH = contentBottomY - pillarsTopY - (hasDecision ? decisionH + gapY : 0);
      const boxSpec = cardShapeSpec(style, 0.06);
      const pSpec = pillShapeSpec(style, 0.13);

      // 1. Top Core Verdict Banner
      const isCleanHw = Boolean(theme.huaweiClean);
      const isLightExec = isExec && !theme.isDark;
      const bannerFill = isCleanHw ? 'FFFFFF' : (isLightExec ? theme.surfaceAlt : (isExec ? (theme.tableHeaderBg || theme.accentSecondary) : theme.accentSoft));
      const bannerBorder = isCleanHw ? theme.border : (isLightExec ? theme.border : (isExec ? bannerFill : theme.accent));
      const bannerFg = isLightExec ? theme.title : onColorFor(bannerFill);
      slideObj.addShape(boxSpec.shape, {
        x: 0.72, y: topY, w: 11.88, h: verdictH, ...boxSpec.extra,
        fill: { color: bannerFill }, line: { color: bannerBorder, width: isCleanHw ? 1.1 : 0.75 }
      });
      if (!isCleanHw) {
        slideObj.addShape('rect', {
          x: 0.72, y: topY, w: 0.075, h: verdictH,
          fill: { color: theme.accent }, line: { type: 'none' }
        });
      }
      const labelW = Math.min(1.65, Math.max(1.05, visualUnits(slide.verdictLabel) * 0.13 + 0.34));
      slideObj.addShape(pSpec.shape, {
        x: 0.92, y: topY + (verdictH - 0.34) / 2, w: labelW, h: 0.34, ...pSpec.extra,
        fill: { color: isCleanHw ? 'FFFFFF' : theme.accent },
        line: isCleanHw ? { color: theme.accent, width: 1.0 } : { type: 'none' }
      });
      slideObj.addText(slide.verdictLabel, {
        x: 0.92, y: topY + (verdictH - 0.34) / 2, w: labelW, h: 0.34,
        fontFace: cjk, fontSize: 10, bold: true, color: isCleanHw ? theme.accent : onColorFor(theme.accent), align: 'center', valign: 'middle', margin: 0
      });
      slideObj.addText(slide.verdict, {
        x: 0.92 + labelW + 0.18, y: topY + 0.08, w: 11.88 - (0.20 + labelW + 0.34), h: verdictH - 0.16,
        fontFace: cjk, fontSize: pt(14.5), bold: true, color: bannerFg, valign: 'middle', margin: 0
      });

      // 2. Supporting Pillars Grid
      const count = slide.pillars.length;
      const pGap = 0.24;
      const pillarW = (11.88 - pGap * (count - 1)) / count;
      slide.pillars.forEach((pillar, idx) => {
        const px = 0.72 + idx * (pillarW + pGap);
        const pTone = pillar.tone ? resolveDiagramTone(pillar.tone, theme, idx) : null;
        const accentCol = pTone ? pTone.stroke : (pillar.emphasis ? theme.accent : theme.accentSecondary);
        panel({ x: px, y: pillarsTopY, w: pillarW, h: pillarsH, accentTop: !isCleanHw, accentColor: accentCol, emphasis: Boolean(pillar.emphasis), ...(isLightExec ? { fill: 'FFFFFF' } : {}) });
        if (isCleanHw) {
          const headH = 0.56;
          slideObj.addShape('rect', {
            x: px, y: pillarsTopY + headH, w: pillarW, h: 0.012,
            fill: { color: theme.border }, line: { type: 'none' }
          });
          const badgeW = Math.min(pillarW * 0.34, Math.max(0.46, visualUnits(pillar.badge) * 0.11 + 0.20));
          slideObj.addShape('rect', {
            x: px + 0.14, y: pillarsTopY + 0.15, w: badgeW, h: 0.26,
            fill: { color: 'FFFFFF' }, line: { color: pillar.emphasis ? theme.accent : theme.border, width: 0.85 }
          });
          slideObj.addText(pillar.badge, {
            x: px + 0.14, y: pillarsTopY + 0.15, w: badgeW, h: 0.26,
            fontFace: cjk, fontSize: 8.5, bold: true, color: pillar.emphasis ? theme.accent : theme.title, align: 'center', valign: 'middle', margin: 0
          });
          if (pillar.metric) {
            slideObj.addText(pillar.metric, {
              x: px + 0.14 + badgeW + 0.08, y: pillarsTopY + 0.10, w: pillarW - 0.36 - badgeW, h: 0.36,
              fontFace: latin, fontSize: 15, bold: true, color: pillar.emphasis ? theme.accent : theme.title, align: 'right', valign: 'middle', margin: 0
            });
          }
          let curY = pillarsTopY + headH + 0.14;
          slideObj.addText(pillar.title, {
            x: px + 0.16, y: curY, w: pillarW - 0.32, h: 0.40,
            fontFace: cjk, fontSize: pt(14), bold: true, color: theme.title, valign: 'top', margin: 0
          });
          curY += 0.42;
          if (pillar.detail) {
            slideObj.addText(richRunsFor(pillar.detail, { color: theme.muted, boldColor: theme.title, fontSize: pt(11.5), theme }), {
              x: px + 0.16, y: curY, w: pillarW - 0.32, h: 0.48, valign: 'top', margin: 0
            });
            curY += 0.50;
          }
          const remH = Math.max(0.5, pillarsTopY + pillarsH - curY - 0.14);
          renderHuaweiFramedBulletsPptx(slideObj, pillar.bullets, theme, { x: px + 0.16, y: curY, w: pillarW - 0.32, h: remH, fontSize: pt(11.5) });
          return;
        }
        let curY = pillarsTopY + 0.18;
        const badgeW = Math.min(pillarW * 0.48, Math.max(0.56, visualUnits(pillar.badge) * 0.12 + 0.26));
        slideObj.addShape(pSpec.shape, {
          x: px + 0.20, y: curY, w: badgeW, h: 0.26, ...pSpec.extra,
          fill: { color: pTone ? pTone.fill : theme.surfaceAlt }, line: { type: 'none' }
        });
        slideObj.addText(pillar.badge, {
          x: px + 0.20, y: curY, w: badgeW, h: 0.26,
          fontFace: cjk, fontSize: 8.5, bold: true, color: pTone ? pTone.badge : accentCol, align: 'center', valign: 'middle', margin: 0
        });
        if (pillar.metric) {
          slideObj.addText(pillar.metric, {
            x: px + 0.20 + badgeW + 0.08, y: curY - 0.04, w: pillarW - 0.48 - badgeW, h: 0.34,
            fontFace: latin, fontSize: 15, bold: true, color: pillar.emphasis ? theme.accent : accentCol, align: 'right', valign: 'middle', margin: 0
          });
        }
        curY += 0.36;
        slideObj.addText(pillar.title, {
          x: px + 0.20, y: curY, w: pillarW - 0.40, h: 0.42,
          fontFace: cjk, fontSize: pt(14.5), bold: true, color: theme.title, valign: 'top', margin: 0
        });
        curY += 0.44;
        const remH = Math.max(0.5, pillarsTopY + pillarsH - curY - 0.16);
        const runs = [
          ...(pillar.detail ? richRunsFor(pillar.detail, { color: theme.muted, boldColor: theme.title, fontSize: pt(11.5), theme, breakLine: pillar.bullets.length > 0, paraSpaceAfter: 6 }) : []),
          ...(pillar.bullets.length ? bulletRuns(pillar.bullets, theme.body, pt(12), theme, 5) : [])
        ];
        if (runs.length) {
          slideObj.addText(runs, { x: px + 0.20, y: curY, w: pillarW - 0.40, h: remH, valign: 'top', margin: 0 });
        }
      });

      // 3. Optional Bottom Decision / Action Strip
      if (hasDecision) {
        const decY = pillarsTopY + pillarsH + gapY;
        panel({ x: 0.72, y: decY, w: 11.88, h: decisionH, accentLeft: true, accentColor: theme.accent, fill: theme.surfaceAlt });
        slideObj.addText(richRunsFor(slide.decision, { color: theme.title, boldColor: theme.accent, fontSize: pt(12.5), theme, autoLeadIn: true }), {
          x: 0.96, y: decY + 0.06, w: 11.42, h: decisionH - 0.12, valign: 'middle', margin: 0
        });
      }
      break;
    }

    case 'roadmap': {
      const hasCallout = Boolean(slide.callout);
      const calloutH = hasCallout ? 0.64 : 0;
      const gridH = contentH - (hasCallout ? calloutH + 0.18 : 0);
      const labelColW = 2.25;
      const phaseCount = slide.phases.length;
      const phaseAreaX = 0.72 + labelColW + 0.12;
      const phaseAreaW = 11.88 - labelColW - 0.12;
      const phaseColW = phaseAreaW / phaseCount;
      const headerH = 0.56;
      const trackCount = slide.tracks.length;
      const trackGap = 0.12;
      const trackAreaTop = topY + headerH + 0.12;
      const trackH = Math.min(0.96, (gridH - headerH - 0.12 - trackGap * (trackCount - 1)) / trackCount);
      const boxSpec = cardShapeSpec(style, 0.05);
      const isExecRoadmap = style?.headerStyle === 'executive';
      const isLightExecRm = isExecRoadmap && !theme.isDark;
      const headerBg = isLightExecRm ? 'EFEFEF' : (theme.tableHeaderBg || theme.accentSecondary);
      const headerFg = onColorFor(headerBg);

      // Left corner header
      slideObj.addShape(boxSpec.shape, {
        x: 0.72, y: topY, w: labelColW, h: headerH, ...boxSpec.extra,
        fill: { color: headerBg }, line: isLightExecRm ? { color: 'BFBFBF', width: 0.75 } : { type: 'none' }
      });
      slideObj.addText('工作流 / 主责', {
        x: 0.84, y: topY, w: labelColW - 0.24, h: headerH,
        fontFace: cjk, fontSize: pt(11.5), bold: true, color: headerFg, valign: 'middle', margin: 0
      });

      // Phase columns & vertical gridlines
      slide.phases.forEach((ph, pIdx) => {
        const cx = phaseAreaX + pIdx * phaseColW;
        const isFocusPhase = pIdx === 0;
        const colHeaderFill = isExecRoadmap ? headerBg : (isFocusPhase ? theme.accent : headerBg);
        const colHeaderFg = onColorFor(colHeaderFill);
        slideObj.addShape(boxSpec.shape, {
          x: cx + 0.03, y: topY, w: phaseColW - 0.06, h: headerH, ...boxSpec.extra,
          fill: { color: colHeaderFill }, line: isLightExecRm ? { color: 'BFBFBF', width: 0.75 } : { type: 'none' }
        });
        if (isExecRoadmap && isFocusPhase) {
          slideObj.addShape('rect', {
            x: cx + 0.03, y: topY + headerH - 0.04, w: phaseColW - 0.06, h: 0.04,
            fill: { color: theme.accent }, line: { type: 'none' }
          });
        }
        const phRuns = ph.subtitle
          ? [
              { text: ph.label, options: { fontFace: cjk, fontSize: pt(12), bold: true, color: colHeaderFg, breakLine: true } },
              { text: ph.subtitle, options: { fontFace: cjk, fontSize: pt(9), color: colHeaderFg === 'FFFFFF' ? 'CBD5E1' : theme.muted } }
            ]
          : [{ text: ph.label, options: { fontFace: cjk, fontSize: pt(12.5), bold: true, color: colHeaderFg } }];
        slideObj.addText(phRuns, {
          x: cx + 0.08, y: topY + 0.04, w: phaseColW - 0.16, h: headerH - 0.08,
          align: 'center', valign: 'middle', margin: 0
        });
        if (pIdx > 0) {
          slideObj.addShape('line', {
            x: cx, y: trackAreaTop, w: 0, h: trackH * trackCount + trackGap * (trackCount - 1),
            line: { color: theme.border, width: 0.75, dashType: 'dash' }
          });
        }
      });

      // Workstream swimlanes & phase bars
      slide.tracks.forEach((track, tIdx) => {
        const ty = trackAreaTop + tIdx * (trackH + trackGap);
        const trTone = resolveDiagramTone(track.tone || (tIdx === 0 ? 'accent' : 'secondary'), theme, tIdx);
        slideObj.addShape(boxSpec.shape, {
          x: 0.72, y: ty, w: 11.88, h: trackH, ...boxSpec.extra,
          fill: { color: isLightExecRm ? 'FFFFFF' : (tIdx % 2 === 0 ? theme.surface : theme.surfaceAlt) },
          line: { color: theme.border, width: 0.65 }
        });
        slideObj.addShape('rect', {
          x: 0.72, y: ty + 0.04, w: 0.06, h: trackH - 0.08,
          fill: { color: isLightExecRm ? (tIdx === 0 ? theme.accent : theme.accentSecondary) : trTone.stroke }, line: { type: 'none' }
        });
        const nameRuns = track.owner
          ? [
              { text: track.name, options: { fontFace: cjk, fontSize: pt(12), bold: true, color: theme.title, breakLine: true, paraSpaceAfter: 2 } },
              { text: track.owner, options: { fontFace: cjk, fontSize: pt(9.5), color: isLightExecRm ? theme.muted : trTone.badge, bold: true } }
            ]
          : [{ text: track.name, options: { fontFace: cjk, fontSize: pt(12.5), bold: true, color: theme.title } }];
        slideObj.addText(nameRuns, {
          x: 0.88, y: ty + 0.06, w: labelColW - 0.22, h: trackH - 0.12,
          valign: 'middle', margin: 0
        });

        for (const item of track.items) {
          const itTone = item.tone ? resolveDiagramTone(item.tone, theme, tIdx) : trTone;
          const bx = phaseAreaX + (item.start - 1) * phaseColW + 0.08;
          const bw = (item.end - item.start + 1) * phaseColW - 0.16;
          const barH = Math.min(trackH - 0.18, item.detail ? 0.62 : 0.46);
          const by = ty + (trackH - barH) / 2;
          const useHuaweiBar = isLightExecRm && !item.tone;
          if (useHuaweiBar) {
            const barFill = item.milestone ? theme.accent : '262626';
            slideObj.addShape(boxSpec.shape, {
              x: bx, y: by, w: bw, h: barH, ...boxSpec.extra,
              fill: { color: barFill },
              line: { type: 'none' }
            });
            if (!item.milestone) {
              slideObj.addShape('rect', {
                x: bx, y: by, w: 0.06, h: barH,
                fill: { color: theme.accent }, line: { type: 'none' }
              });
            }
          } else {
            slideObj.addShape(boxSpec.shape, {
              x: bx, y: by, w: bw, h: barH, ...boxSpec.extra,
              fill: { color: item.milestone ? itTone.stroke : itTone.fill },
              line: { color: itTone.stroke, width: item.milestone ? 0 : 1 }
            });
            if (!item.milestone && isExecRoadmap) {
              slideObj.addShape('rect', {
                x: bx, y: by + 0.01, w: 0.055, h: Math.max(0.16, barH - 0.02),
                fill: { color: itTone.stroke }, line: { type: 'none' }
              });
            }
          }
          if (item.milestone) {
            slideObj.addShape('diamond', {
              x: bx + 0.10, y: by + (barH - 0.16) / 2, w: 0.16, h: 0.16,
              fill: { color: 'FFFFFF' }, line: { type: 'none' }
            });
          }
          const barFg = useHuaweiBar ? 'FFFFFF' : (item.milestone ? onColorFor(itTone.stroke) : theme.title);
          const barRuns = item.detail
            ? [
                { text: item.label, options: { fontFace: cjk, fontSize: pt(10.5), bold: true, color: barFg, breakLine: true } },
                { text: item.detail, options: { fontFace: cjk, fontSize: pt(8.5), color: useHuaweiBar || item.milestone ? barFg : theme.muted } }
              ]
            : [{ text: item.label, options: { fontFace: cjk, fontSize: pt(10.5), bold: true, color: barFg } }];
          slideObj.addText(barRuns, {
            x: bx + (item.milestone ? 0.30 : (useHuaweiBar ? 0.14 : 0.10)), y: by + 0.02, w: bw - (item.milestone ? 0.38 : 0.22), h: barH - 0.04,
            valign: 'middle', margin: 0
          });
        }
      });

      if (hasCallout) {
        const cbY = topY + gridH + 0.18;
        panel({ x: 0.72, y: cbY, w: 11.88, h: calloutH, accentLeft: true, accentColor: theme.accent, fill: theme.surfaceAlt });
        slideObj.addText(richRunsFor(slide.callout, { color: theme.title, boldColor: theme.accent, fontSize: pt(12), theme, autoLeadIn: true }), {
          x: 0.96, y: cbY + 0.06, w: 11.42, h: calloutH - 0.12, valign: 'middle', margin: 0
        });
      }
      break;
    }

    case 'matrix': {
      const hasCallout = Boolean(slide.callout);
      const calloutH = hasCallout ? 0.62 : 0;
      const axisLeftW = 0.82;
      const axisBottomH = 0.38;
      const gridX = 0.72 + axisLeftW;
      const gridW = 11.88 - axisLeftW;
      const gridY = topY;
      const gridH = contentH - axisBottomH - (hasCallout ? calloutH + 0.16 : 0);
      const gapX = 0.22;
      const gapY = 0.20;
      const cellW = (gridW - gapX) / 2;
      const cellH = (gridH - gapY) / 2;

      // Y-axis rail
      slideObj.addShape('line', {
        x: 0.72 + axisLeftW - 0.12, y: gridY + 0.12, w: 0, h: gridH - 0.24,
        line: { color: theme.accentSecondary, width: 1.5, beginArrowType: 'triangle' }
      });
      slideObj.addText(slide.yAxis.high, {
        x: 0.64, y: gridY + 0.04, w: axisLeftW - 0.10, h: 0.32,
        fontFace: cjk, fontSize: 9, bold: true, color: theme.accent, align: 'center', valign: 'top', margin: 0
      });
      slideObj.addText(slide.yAxis.label, {
        x: 0.62, y: gridY + gridH / 2 - 0.55, w: axisLeftW - 0.10, h: 1.10,
        fontFace: cjk, fontSize: 9.5, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
      });
      slideObj.addText(slide.yAxis.low, {
        x: 0.64, y: gridY + gridH - 0.36, w: axisLeftW - 0.10, h: 0.32,
        fontFace: cjk, fontSize: 9, bold: true, color: theme.muted, align: 'center', valign: 'bottom', margin: 0
      });

      // X-axis rail
      const xAxisY = gridY + gridH + 0.08;
      slideObj.addShape('line', {
        x: gridX + 0.12, y: xAxisY + 0.08, w: gridW - 0.24, h: 0,
        line: { color: theme.accentSecondary, width: 1.5, endArrowType: 'triangle' }
      });
      slideObj.addText(slide.xAxis.low, {
        x: gridX, y: xAxisY + 0.12, w: 2.2, h: 0.24,
        fontFace: cjk, fontSize: 9, bold: true, color: theme.muted, align: 'left', valign: 'middle', margin: 0
      });
      slideObj.addText(slide.xAxis.label, {
        x: gridX + gridW / 2 - 1.8, y: xAxisY + 0.12, w: 3.6, h: 0.24,
        fontFace: cjk, fontSize: 10, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
      });
      slideObj.addText(slide.xAxis.high, {
        x: gridX + gridW - 2.2, y: xAxisY + 0.12, w: 2.2, h: 0.24,
        fontFace: cjk, fontSize: 9, bold: true, color: theme.accent, align: 'right', valign: 'middle', margin: 0
      });

      // 4 Quadrants: [0]=topLeft, [1]=topRight, [2]=bottomLeft, [3]=bottomRight
      const defaultQuadTones = ['secondary', 'accent', 'neutral', 'amber'];
      const isSharpPptx = style?.cornerStyle === 'sharp';
      const pSpec = pillShapeSpec(style, 0.13);
      slide.quadrants.forEach((quad, qIdx) => {
        const col = qIdx % 2;
        const row = Math.floor(qIdx / 2);
        const qx = gridX + col * (cellW + gapX);
        const qy = gridY + row * (cellH + gapY);
        const qTone = resolveDiagramTone(quad.tone || defaultQuadTones[qIdx], theme, qIdx);
        const accentCol = quad.emphasis ? theme.accent : qTone.stroke;
        panel({ x: qx, y: qy, w: cellW, h: cellH, accentTop: true, accentColor: accentCol, fill: quad.emphasis ? qTone.fill : theme.surface });
        let innerY = qy + 0.16;
        if (quad.badge) {
          const bW = Math.min(1.6, Math.max(0.68, visualUnits(quad.badge) * 0.12 + 0.26));
          slideObj.addShape(pSpec.shape, {
            x: qx + cellW - 0.18 - bW, y: innerY, w: bW, h: 0.26, ...pSpec.extra,
            fill: { color: qTone.fill }, line: { color: qTone.stroke, width: 0.6 }
          });
          slideObj.addText(quad.badge, {
            x: qx + cellW - 0.18 - bW, y: innerY, w: bW, h: 0.26,
            fontFace: cjk, fontSize: 8.5, bold: true, color: qTone.badge, align: 'center', valign: 'middle', margin: 0
          });
        }
        slideObj.addText(quad.title, {
          x: qx + 0.20, y: innerY - 0.02, w: cellW - (quad.badge ? 1.85 : 0.40), h: 0.34,
          fontFace: cjk, fontSize: pt(14), bold: true, color: theme.title, valign: 'middle', margin: 0
        });
        innerY += 0.40;
        const remH = Math.max(0.45, qy + cellH - innerY - 0.14);
        const qRuns = [
          ...(quad.body ? richRunsFor(quad.body, { color: theme.muted, boldColor: theme.title, fontSize: pt(11.5), theme, breakLine: quad.items.length > 0, paraSpaceAfter: 4 }) : []),
          ...(quad.items.length ? bulletRuns(quad.items, theme.body, pt(12), theme, 5) : [])
        ];
        if (qRuns.length) {
          slideObj.addText(qRuns, { x: qx + 0.20, y: innerY, w: cellW - 0.40, h: remH, valign: 'top', margin: 0 });
        }
      });

      if (hasCallout) {
        const cbY = xAxisY + axisBottomH + 0.08;
        panel({ x: 0.72, y: cbY, w: 11.88, h: calloutH, accentLeft: true, accentColor: theme.accent, fill: theme.surfaceAlt });
        slideObj.addText(richRunsFor(slide.callout, { color: theme.title, boldColor: theme.accent, fontSize: pt(12), theme, autoLeadIn: true }), {
          x: 0.96, y: cbY + 0.06, w: 11.42, h: calloutH - 0.12, valign: 'middle', margin: 0
        });
      }
      break;
    }

    case 'metrics': {
      if (slide.lead) {
        slideObj.addText(slide.lead, {
          x: 0.72, y: topY, w: 11.88, h: 0.52,
          fontFace: cjk, fontSize: pt(14.5), color: theme.body, margin: 0
        });
      }
      const count = slide.metrics.length;
      const gap = 0.26;
      const cardW = (11.88 - gap * (count - 1)) / count;
      const { cardY, cardH, bulletY, bulletH } = computeMetricsLayout(slide, topY, contentBottomY, scale);
      const isExecMetrics = style?.headerStyle === 'executive';
      const hasFocalMetric = slide.metrics.some((m) => m.emphasis);
      slide.metrics.forEach((metric, idx) => {
        const x = 0.72 + idx * (cardW + gap);
        const isCleanHw = Boolean(theme.huaweiClean);
        const tone = metric.tone ? resolveDiagramTone(metric.tone, theme, idx) : null;
        const isFocal = isExecMetrics ? (hasFocalMetric ? Boolean(metric.emphasis) : idx === 0) : Boolean(metric.emphasis);
        const accentCol = isCleanHw ? (isFocal ? theme.accent : theme.title) : (tone ? tone.stroke : (isFocal ? theme.accent : undefined));
        const valueColor = isCleanHw ? (isFocal ? theme.accent : theme.title) : (accentCol || (isExecMetrics ? theme.title : theme.accent));
        panel({ x, y: cardY, w: cardW, h: cardH, accentTop: !isCleanHw, emphasis: Boolean(isCleanHw && isFocal), ...(accentCol && !isCleanHw ? { accentColor: accentCol } : {}) });
        let pillReserveW = 0;
        if (metric.badge) {
          const pillW = Math.min(cardW * 0.44, Math.max(0.76, visualUnits(metric.badge) * 0.12 + 0.28));
          pillReserveW = pillW + 0.10;
          const mutedPill = isExecMetrics && !isFocal && !tone;
          const pillFill = isCleanHw ? 'FFFFFF' : (tone ? tone.fill : (mutedPill ? theme.surfaceAlt : theme.accentSoft));
          const pillColor = isCleanHw ? (isFocal ? theme.accent : theme.title) : (tone ? tone.badge : (mutedPill ? theme.accentSecondary : theme.accent));
          slideObj.addShape(pillShapeSpec(style, 0.14).shape, {
            x: x + cardW - 0.22 - pillW, y: cardY + 0.22, w: pillW, h: 0.28, ...pillShapeSpec(style, 0.14).extra,
            fill: { color: pillFill }, line: isCleanHw ? { color: pillColor, width: 0.85 } : { type: 'none' }
          });
          slideObj.addText(metric.badge, {
            x: x + cardW - 0.22 - pillW, y: cardY + 0.22, w: pillW, h: 0.28,
            fontFace: cjk, fontSize: 8.5, bold: true, color: pillColor, align: 'center', valign: 'middle', margin: 0
          });
        }
        const valUnits = visualUnits(metric.value);
        const valFontPt = valUnits > 8 ? 22 : (valUnits > 6 ? 25 : 28);
        slideObj.addText(metric.value, {
          x: x + 0.22, y: cardY + 0.20, w: Math.max(1.1, cardW - 0.44 - pillReserveW), h: 0.72,
          fontFace: latin, fontSize: valFontPt, bold: true, color: valueColor, margin: 0, valign: 'middle'
        });
        let labelY = cardY + 0.96;
        if (metric.delta) {
          const arrow = metric.trend === 'up' ? '▲ ' : (metric.trend === 'down' ? '▼ ' : '');
          const deltaColor = isCleanHw
            ? (isFocal ? theme.accent : theme.title)
            : (metric.trend === 'up' ? resolveDiagramTone('success', theme) : (metric.trend === 'down' ? resolveDiagramTone('danger', theme) : { badge: theme.accentSecondary })).badge;
          slideObj.addText(`${arrow}${metric.delta}`, {
            x: x + 0.22, y: cardY + 0.88, w: cardW - 0.44, h: 0.24,
            fontFace: cjk, fontSize: 10, bold: true, color: deltaColor, margin: 0, valign: 'middle'
          });
          labelY = cardY + 1.14;
        }
        slideObj.addText(metric.label, {
          x: x + 0.22, y: labelY, w: cardW - 0.44, h: 0.40,
          fontFace: cjk, fontSize: pt(13.5), bold: true, color: theme.title, margin: 0, valign: 'top'
        });
        if (metric.detail) {
          const detailY = labelY + 0.42;
          slideObj.addText(metric.detail, {
            x: x + 0.22, y: detailY, w: cardW - 0.44, h: Math.max(0.36, cardY + cardH - detailY - 0.12),
            fontFace: cjk, fontSize: pt(11.5), color: theme.muted, margin: 0, valign: 'top'
          });
        }
      });
      if (slide.bullets.length) {
        panel({ x: 0.72, y: bulletY, w: 11.88, h: bulletH, fill: theme.surfaceAlt });
        slideObj.addText(bulletRuns(slide.bullets, theme.body, pt(13.5), theme), {
          x: 0.98, y: bulletY + 0.16, w: 11.35, h: bulletH - 0.28, valign: 'middle', margin: 0
        });
      }
      break;
    }

    case 'two-column': {
      const { colW, gap, colH, startY } = computeTwoColumnLayout(slide, topY, contentBottomY, scale);
      const isExecTwoCol = style?.headerStyle === 'executive';
      const isCleanHw = Boolean(theme.huaweiClean);
      [slide.left, slide.right].forEach((col, idx) => {
        const x = 0.72 + idx * (colW + gap);
        const colTone = col.tone ? resolveDiagramTone(col.tone, theme, idx) : null;
        const accentCol = colTone ? colTone.stroke : (col.emphasis ? theme.accent : undefined);
        const defaultColAccent = isExecTwoCol ? theme.accentSecondary : (idx === 0 ? theme.accent : theme.accentSecondary);
        panel({ x, y: startY, w: colW, h: colH, accentTop: !isCleanHw, emphasis: Boolean(isCleanHw && col.emphasis), ...(accentCol && !isCleanHw ? { accentColor: accentCol } : {}) });
        if (isCleanHw) {
          const headH = col.badge ? 0.64 : 0.56;
          slideObj.addShape('rect', {
            x, y: startY + headH, w: colW, h: 0.012,
            fill: { color: theme.border }, line: { type: 'none' }
          });
          const badgeReserve = col.badge ? Math.min(1.6, Math.max(0.68, visualUnits(col.badge) * 0.11 + 0.24)) : 0;
          if (col.heading) {
            slideObj.addText(col.heading, {
              x: x + 0.20, y: startY + 0.08, w: colW - 0.40 - (badgeReserve ? badgeReserve + 0.12 : 0), h: headH - 0.14,
              fontFace: cjk, fontSize: pt(16), bold: true, color: col.emphasis ? theme.accent : theme.title, valign: 'middle', margin: 0
            });
          }
          if (col.badge) {
            slideObj.addShape('rect', {
              x: x + colW - 0.20 - badgeReserve, y: startY + (headH - 0.26) / 2, w: badgeReserve, h: 0.26,
              fill: { color: 'FFFFFF' }, line: { color: theme.border, width: 0.8 }
            });
            slideObj.addText(formatKickerText(col.badge), {
              x: x + colW - 0.20 - badgeReserve, y: startY + (headH - 0.26) / 2, w: badgeReserve, h: 0.26,
              fontFace: cjk, fontSize: 8.5, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
            });
          }
          const innerY = startY + headH + 0.16;
          const remainingH = startY + colH - innerY - 0.18;
          if (col.bullets.length) {
            renderHuaweiFramedBulletsPptx(slideObj, col.bullets, theme, { x: x + 0.20, y: innerY, w: colW - 0.40, h: remainingH, fontSize: pt(13) });
          } else if (col.body) {
            slideObj.addText(richRunsFor(col.body, { color: theme.body, boldColor: theme.title, fontSize: pt(13.5), theme }), {
              x: x + 0.20, y: innerY, w: colW - 0.40, h: remainingH, valign: 'top', margin: 0
            });
          }
          return;
        }
        let innerY = startY + 0.24;
        if (col.badge) {
          slideObj.addText(formatKickerText(col.badge), {
            x: x + 0.28, y: innerY, w: colW - 0.56, h: 0.26,
            fontFace: cjk, fontSize: 9.5, bold: true, color: accentCol || defaultColAccent, margin: 0
          });
          innerY += 0.28;
        }
        if (col.heading) {
          const glyph = iconGlyphOf(col.icon, '');
          if (glyph) {
            const badgeFill = colTone ? colTone.fill : (isExecTwoCol && !col.emphasis ? theme.surfaceAlt : theme.accentSoft);
            const badgeColor = colTone ? colTone.stroke : (accentCol || defaultColAccent);
            addCircleBadge(slideObj, {
              x: x + 0.28, y: innerY + 0.04, size: 0.34, glyph,
              fill: badgeFill, stroke: badgeColor, textColor: badgeColor, fontFace: latin, fontSize: 11,
              sharp: style?.cornerStyle === 'sharp'
            });
            slideObj.addText(col.heading, {
              x: x + 0.72, y: innerY, w: colW - 1.00, h: 0.42,
              fontFace: cjk, fontSize: pt(17), bold: true, color: theme.title, valign: 'middle', margin: 0
            });
          } else {
            slideObj.addText(col.heading, {
              x: x + 0.28, y: innerY, w: colW - 0.56, h: 0.42,
              fontFace: cjk, fontSize: pt(17), bold: true, color: theme.title, margin: 0
            });
          }
          innerY += 0.56;
        }
        const remainingH = startY + colH - innerY - 0.22;
        if (col.bullets.length) {
          slideObj.addText(bulletRuns(col.bullets, theme.body, pt(14), theme, 9), {
            x: x + 0.28, y: innerY, w: colW - 0.56, h: remainingH, valign: 'top', margin: 0
          });
        } else if (col.body) {
          slideObj.addText(richRunsFor(col.body, { color: theme.body, boldColor: theme.title, fontSize: pt(14), theme }), {
            x: x + 0.28, y: innerY, w: colW - 0.56, h: remainingH, valign: 'top', margin: 0
          });
        }
      });
      break;
    }

    case 'comparison': {
      const isCleanHw = Boolean(theme.huaweiClean);
      const bands = computeSlidePointBands(slide, topY, contentBottomY, scale);
      if (bands.topBand) renderPointBandPptx(slideObj, bands.topBand, theme, { isBottom: false, fontSize: pt(11.4) });
      const cmpTopY = bands.midTopY;
      const cmpBottomY = bands.midBottomY;
      const leftTone = resolveDiagramTone(slide.leftTone, theme, 0);
      const rightTone = resolveDiagramTone(slide.rightTone, theme, 1);
      const hasTopic = slide.pairs.some((p) => Boolean(p.topic));
      const topicW = hasTopic ? 1.56 : 0;
      const topicGap = hasTopic ? 0.16 : 0;
      const halfW = (11.88 - topicW - topicGap - 0.24) / 2;
      const leftX = 0.72 + topicW + topicGap;
      const rightX = leftX + halfW + 0.24;
      const headerH = 0.48;
      const headerSpec = cardShapeSpec(style, 0.06);

      // Column headers
      if (hasTopic) {
        slideObj.addShape(headerSpec.shape, {
          x: 0.72, y: cmpTopY, w: topicW, h: headerH, ...headerSpec.extra,
          fill: { color: isCleanHw ? 'FFFFFF' : theme.surfaceAlt }, line: { color: theme.border, width: isCleanHw ? 1.2 : 0.75 }
        });
        slideObj.addText('维度', {
          x: 0.72, y: cmpTopY, w: topicW, h: headerH,
          fontFace: cjk, fontSize: pt(12), bold: true, color: isCleanHw ? theme.title : theme.muted, align: 'center', valign: 'middle', margin: 0
        });
      }
      [
        { x: leftX, title: slide.leftHeading, tone: leftTone, mark: slide.leftMark, focal: isCleanHw && ['success', 'accent', 'primary'].includes(slide.leftTone) },
        { x: rightX, title: slide.rightHeading, tone: rightTone, mark: slide.rightMark, focal: isCleanHw && ['success', 'accent', 'primary'].includes(slide.rightTone) }
      ].forEach((hdr) => {
        slideObj.addShape(headerSpec.shape, {
          x: hdr.x, y: cmpTopY, w: halfW, h: headerH, ...headerSpec.extra,
          fill: { color: isCleanHw ? 'FFFFFF' : hdr.tone.fill }, line: { color: isCleanHw ? theme.border : hdr.tone.stroke, width: isCleanHw ? 1.2 : 1 }
        });
        addCircleBadge(slideObj, {
          x: hdr.x + 0.14, y: cmpTopY + 0.09, size: 0.30, glyph: hdr.mark,
          fill: isCleanHw ? 'FFFFFF' : hdr.tone.stroke,
          stroke: isCleanHw ? (hdr.focal ? theme.accent : theme.border) : undefined,
          textColor: isCleanHw ? (hdr.focal ? theme.accent : theme.title) : onColorFor(hdr.tone.stroke),
          fontFace: latin, fontSize: 10.5,
          sharp: style?.cornerStyle === 'sharp'
        });
        slideObj.addText(hdr.title, {
          x: hdr.x + 0.54, y: cmpTopY, w: halfW - 0.68, h: headerH,
          fontFace: cjk, fontSize: pt(14.5), bold: true, color: hdr.focal ? theme.accent : theme.title, valign: 'middle', margin: 0
        });
      });

      const rowsTopY = cmpTopY + headerH + 0.16;
      const rowGap = slide.pairs.length >= 5 ? 0.12 : 0.16;
      const availRowsH = cmpBottomY - rowsTopY;
      const rowH = Math.min(1.18, (availRowsH - rowGap * (slide.pairs.length - 1)) / slide.pairs.length);
      const totalRowsH = rowH * slide.pairs.length + rowGap * (slide.pairs.length - 1);
      const startY = rowsTopY + Math.max(0, (availRowsH - totalRowsH) * 0.22);
      const rowSpec = cardShapeSpec(style, 0.06);

      slide.pairs.forEach((pair, idx) => {
        const y = startY + idx * (rowH + rowGap);
        if (hasTopic) {
          slideObj.addShape(rowSpec.shape, {
            x: 0.72, y, w: topicW, h: rowH, ...rowSpec.extra,
            fill: { color: isCleanHw ? 'FFFFFF' : theme.surfaceAlt }, line: { color: theme.border, width: isCleanHw ? 0.9 : 0.75 }
          });
          slideObj.addText(pair.topic || `0${idx + 1}`, {
            x: 0.80, y, w: topicW - 0.16, h: rowH,
            fontFace: cjk, fontSize: pt(12.5), bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
          });
        }
        [
          { x: leftX, text: pair.left, detail: pair.leftDetail, tone: leftTone, mark: slide.leftMark, focal: isCleanHw && ['success', 'accent', 'primary'].includes(slide.leftTone) },
          { x: rightX, text: pair.right, detail: pair.rightDetail, tone: rightTone, mark: slide.rightMark, focal: isCleanHw && ['success', 'accent', 'primary'].includes(slide.rightTone) }
        ].forEach((cell) => {
          slideObj.addShape(rowSpec.shape, {
            x: cell.x, y, w: halfW, h: rowH, ...rowSpec.extra,
            fill: { color: isCleanHw ? 'FFFFFF' : theme.surface }, line: { color: theme.border, width: isCleanHw ? 0.9 : 0.75 }
          });
          if (!isCleanHw) {
            slideObj.addShape('rect', {
              x: cell.x, y: y + 0.08, w: 0.055, h: rowH - 0.16,
              fill: { color: cell.tone.stroke }, line: { type: 'none' }
            });
          }
          addCircleBadge(slideObj, {
            x: cell.x + 0.16, y: y + (rowH - 0.28) / 2, size: 0.28, glyph: cell.mark,
            fill: isCleanHw ? 'FFFFFF' : cell.tone.fill,
            stroke: isCleanHw ? (cell.focal ? theme.accent : theme.border) : cell.tone.stroke,
            textColor: isCleanHw ? (cell.focal ? theme.accent : theme.title) : cell.tone.stroke,
            fontFace: latin, fontSize: 9.5,
            sharp: style?.cornerStyle === 'sharp'
          });
          const textRuns = cell.detail
            ? [
              ...richRunsFor(cell.text, { color: theme.title, boldColor: theme.title, fontSize: pt(13), theme, breakLine: true, paraSpaceAfter: 2 }).map((r) => ({ ...r, options: { ...r.options, bold: true } })),
              ...richRunsFor(cell.detail, { color: theme.muted, boldColor: theme.body, fontSize: pt(11), theme })
            ]
            : richRunsFor(cell.text, { color: theme.body, boldColor: theme.title, fontSize: pt(13), theme });
          slideObj.addText(textRuns, {
            x: cell.x + 0.56, y: y + 0.06, w: halfW - 0.70, h: rowH - 0.12,
            valign: 'middle', margin: 0
          });
        });
      });
      if (bands.bottomBand) renderPointBandPptx(slideObj, bands.bottomBand, theme, { isBottom: true, fontSize: pt(11.4) });
      break;
    }

    case 'cards': {
      const { cols, gapX, gapY, cardW, cardH, startY } = computeCardsLayout(slide, topY, contentBottomY, scale);
      const isExecCards = style?.headerStyle === 'executive';
      const isCleanHw = Boolean(theme.huaweiClean);
      const hasFocalCard = slide.cards.some((c) => c.emphasis);
      slide.cards.forEach((card, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const x = 0.72 + col * (cardW + gapX);
        const y = startY + row * (cardH + gapY);
        const cardTone = card.tone ? resolveDiagramTone(card.tone, theme, idx) : null;
        const accentCol = cardTone ? cardTone.stroke : (card.emphasis ? theme.accent : undefined);
        panel({ x, y, w: cardW, h: cardH, accentTop: !isCleanHw, emphasis: Boolean(isCleanHw && card.emphasis), ...(accentCol && !isCleanHw ? { accentColor: accentCol } : {}) });
        if (isCleanHw) {
          const headH = 0.50;
          const glyph = iconGlyphOf(card.icon, '');
          const pillText = (card.badge || glyph) ? (glyph ? `${glyph}${card.badge ? ` ${card.badge}` : ''}` : formatKickerText(card.badge)) : '';
          const badgeW = pillText ? Math.min(cardW * 0.42, Math.max(0.56, visualUnits(pillText) * 0.115 + 0.24)) : 0;
          slideObj.addShape('rect', {
            x, y: y + headH, w: cardW, h: 0.012,
            fill: { color: theme.border }, line: { type: 'none' }
          });
          if (card.title) {
            slideObj.addText(card.title, {
              x: x + 0.16, y: y + 0.06, w: cardW - 0.32 - (badgeW ? badgeW + 0.10 : 0), h: headH - 0.10,
              fontFace: cjk, fontSize: pt(14.5), bold: true, color: card.emphasis ? theme.accent : theme.title, valign: 'middle', margin: 0
            });
          }
          if (pillText) {
            slideObj.addShape('rect', {
              x: x + cardW - 0.16 - badgeW, y: y + (headH - 0.24) / 2, w: badgeW, h: 0.24,
              fill: { color: 'FFFFFF' }, line: { color: card.emphasis ? theme.accent : theme.border, width: 0.8 }
            });
            slideObj.addText(pillText, {
              x: x + cardW - 0.16 - badgeW, y: y + (headH - 0.24) / 2, w: badgeW, h: 0.24,
              fontFace: cjk, fontSize: 8.2, bold: true, color: card.emphasis ? theme.accent : theme.title, align: 'center', valign: 'middle', margin: 0
            });
          }
          const innerY = y + headH + 0.12;
          const tagReserve = card.tag ? 0.36 : 0;
          const remH = Math.max(0.5, y + cardH - innerY - 0.14 - tagReserve);
          if (card.bullets.length) {
            let bStartY = innerY;
            if (card.body) {
              slideObj.addText(richRunsFor(card.body, { color: theme.body, boldColor: theme.title, fontSize: pt(12), theme }), {
                x: x + 0.16, y: innerY, w: cardW - 0.32, h: 0.38, valign: 'top', margin: 0
              });
              bStartY += 0.42;
            }
            renderHuaweiFramedBulletsPptx(slideObj, card.bullets, theme, { x: x + 0.16, y: bStartY, w: cardW - 0.32, h: Math.max(0.36, y + cardH - bStartY - 0.14 - tagReserve), fontSize: pt(12) });
          } else if (card.body) {
            slideObj.addText(richRunsFor(card.body, { color: theme.body, boldColor: theme.title, fontSize: pt(12.5), theme }), {
              x: x + 0.16, y: innerY, w: cardW - 0.32, h: remH, valign: 'top', margin: 0
            });
          }
          if (card.tag) {
            const tagY = y + cardH - 0.38;
            const tagW = Math.min(cardW - 0.32, Math.max(1.0, visualUnits(card.tag) * 0.12 + 0.28));
            slideObj.addShape('rect', {
              x: x + 0.16, y: tagY, w: tagW, h: 0.24,
              fill: { color: 'FFFFFF' }, line: { color: theme.ruleColor || 'BFBFBF', width: 0.75 }
            });
            slideObj.addText(card.tag, {
              x: x + 0.20, y: tagY, w: tagW - 0.08, h: 0.24,
              fontFace: cjk, fontSize: 8.5, bold: true, color: theme.title, align: 'center', valign: 'middle', margin: 0
            });
          }
          return;
        }
        let innerY = y + 0.20;
        const glyph = iconGlyphOf(card.icon, '');
        if (card.badge || glyph) {
          const pillText = glyph ? `${glyph}${card.badge ? ` ${card.badge}` : ''}` : formatKickerText(card.badge);
          const pillW = Math.min(cardW - 0.48, Math.max(0.64, visualUnits(pillText) * 0.13 + 0.30));
          const mutedExecBadge = isExecCards && !card.emphasis && !cardTone;
          const pillFill = cardTone ? cardTone.fill : (mutedExecBadge ? theme.surfaceAlt : theme.accentSoft);
          const pillColor = cardTone ? cardTone.badge : (mutedExecBadge ? theme.accentSecondary : (accentCol || theme.accent));
          slideObj.addShape(pillShapeSpec(style, 0.14).shape, {
            x: x + 0.24, y: innerY, w: pillW, h: 0.28, ...pillShapeSpec(style, 0.14).extra,
            fill: { color: pillFill }, line: { type: 'none' }
          });
          slideObj.addText(pillText, {
            x: x + 0.24, y: innerY, w: pillW, h: 0.28,
            fontFace: cjk, fontSize: 9, bold: true, color: pillColor, align: 'center', valign: 'middle', margin: 0
          });
          innerY += 0.36;
        }
        if (card.title) {
          slideObj.addText(card.title, {
            x: x + 0.24, y: innerY, w: cardW - 0.48, h: 0.38,
            fontFace: cjk, fontSize: pt(15.5), bold: true, color: theme.title, margin: 0
          });
          innerY += 0.42;
        }
        const tagReserve = card.tag ? 0.40 : 0;
        const remH = Math.max(0.5, y + cardH - innerY - 0.16 - tagReserve);
        if (card.bullets.length) {
          const allRuns = [
            ...(card.body ? richRunsFor(card.body, { color: theme.body, boldColor: theme.title, fontSize: pt(12.5), theme, breakLine: true, paraSpaceAfter: 6 }) : []),
            ...bulletRuns(card.bullets, theme.body, pt(12.5), theme)
          ];
          slideObj.addText(allRuns, { x: x + 0.24, y: innerY, w: cardW - 0.48, h: remH, valign: 'top', margin: 0 });
        } else if (card.body) {
          slideObj.addText(richRunsFor(card.body, { color: theme.body, boldColor: theme.title, fontSize: pt(13), theme }), {
            x: x + 0.24, y: innerY, w: cardW - 0.48, h: remH, valign: 'top', margin: 0
          });
        }
        if (card.tag) {
          const tagY = y + cardH - 0.42;
          const tagW = Math.min(cardW - 0.48, Math.max(1.1, visualUnits(card.tag) * 0.12 + 0.32));
          slideObj.addShape(pillShapeSpec(style, 0.14).shape, {
            x: x + 0.24, y: tagY, w: tagW, h: 0.28, ...pillShapeSpec(style, 0.14).extra,
            fill: { color: theme.surfaceAlt }, line: { color: theme.border, width: 0.5 }
          });
          slideObj.addText(card.tag, {
            x: x + 0.30, y: tagY, w: tagW - 0.12, h: 0.28,
            fontFace: cjk, fontSize: 8.5, bold: true, color: theme.muted, align: 'center', valign: 'middle', margin: 0
          });
        }
      });
      break;
    }

    case 'qa-grid': {
      const count = slide.items.length;
      const cols = count >= 5 ? 3 : 2;
      const rows = Math.ceil(count / cols);
      const gapX = 0.26;
      const gapY = 0.24;
      const cardW = (11.88 - gapX * (cols - 1)) / cols;
      const cardH = Math.min(2.45, (contentH - gapY * (rows - 1)) / rows);
      const totalGridH = cardH * rows + gapY * (rows - 1);
      const gridTopY = topY + Math.max(0, (contentH - totalGridH) * 0.25);
      const headH = 0.62;

      slide.items.forEach((item, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const x = 0.72 + col * (cardW + gapX);
        const y = gridTopY + row * (cardH + gapY);
        const isExecQa = style?.headerStyle === 'executive';
        const tone = resolveDiagramTone(item.tone || (isExecQa ? (idx === 0 ? 'accent' : 'primary') : 'accent'), theme, idx);
        const pSpec = pillShapeSpec(style, 0.14);
        panel({ x, y, w: cardW, h: cardH });
        slideObj.addShape('rect', {
          x: x + 0.015, y: y + 0.015, w: cardW - 0.03, h: headH,
          fill: { color: theme.surfaceAlt }, line: { type: 'none' }
        });
        slideObj.addShape('rect', {
          x: x + 0.015, y: y + headH, w: cardW - 0.03, h: 0.012,
          fill: { color: theme.border }, line: { type: 'none' }
        });
        const badgeW = Math.min(1.36, Math.max(0.48, visualUnits(item.badge) * 0.14 + 0.28));
        slideObj.addShape(pSpec.shape, {
          x: x + 0.16, y: y + 0.17, w: badgeW, h: 0.28, ...pSpec.extra,
          fill: { color: tone.stroke }, line: { type: 'none' }
        });
        slideObj.addText(item.badge, {
          x: x + 0.16, y: y + 0.17, w: badgeW, h: 0.28,
          fontFace: cjk, fontSize: 9, bold: true, color: onColorFor(tone.stroke), align: 'center', valign: 'middle', margin: 0
        });
        slideObj.addText(item.question, {
          x: x + 0.16 + badgeW + 0.12, y: y + 0.06, w: cardW - badgeW - 0.44, h: headH - 0.10,
          fontFace: cjk, fontSize: pt(cols === 3 ? 12.5 : 13.5), bold: true, color: theme.title, valign: 'middle', margin: 0
        });
        const tagH = item.tag ? 0.36 : 0;
        slideObj.addText(richRunsFor(item.answer, { color: theme.body, boldColor: theme.title, fontSize: pt(cols === 3 ? 11.5 : 12.5), theme }), {
          x: x + 0.18, y: y + headH + 0.12, w: cardW - 0.36, h: Math.max(0.45, cardH - headH - 0.22 - tagH),
          valign: 'top', margin: 0
        });
        if (item.tag) {
          const tagY = y + cardH - 0.36;
          slideObj.addText(item.tag, {
            x: x + 0.18, y: tagY, w: cardW - 0.36, h: 0.24,
            fontFace: cjk, fontSize: 8.5, bold: true, color: tone.badge, valign: 'middle', margin: 0
          });
        }
      });
      break;
    }

    case 'flow': {
      const count = slide.steps.length;
      const isExec = style?.headerStyle === 'executive';
      const { arrowW, stepW, stepH, stepY, calloutY, calloutH } = computeFlowLayout(slide, topY, contentBottomY, style, scale);
      slide.steps.forEach((step, idx) => {
        const x = 0.72 + idx * (stepW + arrowW);
        panel({ x, y: stepY, w: stepW, h: stepH, accentTop: !isExec });
        if (isExec && theme.huaweiClean) {
          const stepAccent = step.emphasis ? theme.accent : theme.title;
          slideObj.addShape('rect', {
            x: x + 0.01, y: stepY + 0.50, w: stepW - 0.02, h: 0.012,
            fill: { color: theme.border }, line: { type: 'none' }
          });
          slideObj.addText(step.label, {
            x: x + 0.16, y: stepY + 0.08, w: stepW - 0.32, h: 0.36,
            fontFace: cjk, fontSize: 13.5, bold: true, color: stepAccent, valign: 'middle', margin: 0
          });
          slideObj.addText(step.title, {
            x: x + 0.16, y: stepY + 0.62, w: stepW - 0.32, h: 0.54,
            fontFace: cjk, fontSize: pt(14.5), bold: true, color: theme.title, margin: 0, valign: 'top'
          });
          if (step.detail) {
            slideObj.addText(richRunsFor(step.detail, { color: theme.body, boldColor: theme.title, fontSize: pt(12), theme }), {
              x: x + 0.16, y: stepY + 1.20, w: stepW - 0.32, h: stepH - 1.38, margin: 0, valign: 'top'
            });
          }
        } else if (isExec) {
          // Structured stage header strip with Huawei Navy index label (red only when explicitly emphasized)
          const stepAccent = step.emphasis ? theme.accent : theme.accentSecondary;
          slideObj.addShape('rect', {
            x: x + 0.015, y: stepY + 0.015, w: stepW - 0.03, h: 0.50,
            fill: { color: theme.surfaceAlt }, line: { type: 'none' }
          });
          slideObj.addShape('rect', {
            x: x + 0.015, y: stepY + 0.515, w: stepW - 0.03, h: 0.012,
            fill: { color: theme.border }, line: { type: 'none' }
          });
          slideObj.addShape('rect', {
            x: x + 0.015, y: stepY, w: stepW - 0.03, h: 0.032,
            fill: { color: stepAccent }, line: { type: 'none' }
          });
          slideObj.addText(step.label, {
            x: x + 0.18, y: stepY + 0.08, w: stepW - 0.36, h: 0.36,
            fontFace: cjk, fontSize: 13.5, bold: true, color: stepAccent, valign: 'middle', margin: 0
          });
          slideObj.addText(step.title, {
            x: x + 0.18, y: stepY + 0.66, w: stepW - 0.36, h: 0.54,
            fontFace: cjk, fontSize: pt(14.5), bold: true, color: theme.title, margin: 0, valign: 'top'
          });
          if (step.detail) {
            slideObj.addText(step.detail, {
              x: x + 0.18, y: stepY + 1.24, w: stepW - 0.36, h: stepH - 1.44,
              fontFace: cjk, fontSize: pt(12), color: theme.body, margin: 0, valign: 'top'
            });
          }
        } else {
          slideObj.addText(step.label, {
            x: x + 0.20, y: stepY + 0.22, w: stepW - 0.40, h: 0.36,
            fontFace: latin, fontSize: 18, bold: true, color: theme.accent, margin: 0
          });
          slideObj.addText(step.title, {
            x: x + 0.20, y: stepY + 0.64, w: stepW - 0.40, h: 0.56,
            fontFace: cjk, fontSize: pt(14.5), bold: true, color: theme.title, margin: 0, valign: 'top'
          });
          if (step.detail) {
            slideObj.addText(step.detail, {
              x: x + 0.20, y: stepY + 1.28, w: stepW - 0.40, h: stepH - 1.48,
              fontFace: cjk, fontSize: pt(12), color: theme.body, margin: 0, valign: 'top'
            });
          }
        }
        if (idx < count - 1) {
          addCircleBadge(slideObj, {
            x: x + stepW + (arrowW - 0.26) / 2,
            y: stepY + stepH / 2 - 0.13,
            size: 0.26,
            glyph: '→',
            fill: theme.surfaceAlt,
            stroke: theme.border,
            textColor: isExec ? theme.accentSecondary : theme.accent,
            fontFace: latin,
            fontSize: 11,
            sharp: style?.cornerStyle === 'sharp'
          });
        }
      });
      if (slide.callout) {
        panel({ x: 0.72, y: calloutY, w: 11.88, h: calloutH, accentLeft: true, fill: theme.surfaceAlt });
        slideObj.addText(slide.callout, {
          x: 0.98, y: calloutY + 0.12, w: 11.35, h: calloutH - 0.24,
          fontFace: cjk, fontSize: pt(13.5), color: theme.title, valign: 'middle', margin: 0
        });
      }
      break;
    }

    case 'architecture': {
      const bands = computeSlidePointBands(slide, topY, contentBottomY, scale);
      if (bands.topBand) renderPointBandPptx(slideObj, bands.topBand, theme, { isBottom: false, fontSize: pt(11.4) });
      renderArchitectureToPptx(slideObj, slide, deck, bands.midTopY, bands.midH);
      if (bands.bottomBand) renderPointBandPptx(slideObj, bands.bottomBand, theme, { isBottom: true, fontSize: pt(11.4) });
      break;
    }

    case 'flowchart': {
      const bands = computeSlidePointBands(slide, topY, contentBottomY, scale);
      if (bands.topBand) renderPointBandPptx(slideObj, bands.topBand, theme, { isBottom: false, fontSize: pt(11.4) });
      renderFlowchartToPptx(slideObj, slide, deck, bands.midTopY, bands.midH);
      if (bands.bottomBand) renderPointBandPptx(slideObj, bands.bottomBand, theme, { isBottom: true, fontSize: pt(11.4) });
      break;
    }

    case 'sequence': {
      const bands = computeSlidePointBands(slide, topY, contentBottomY, scale);
      if (bands.topBand) renderPointBandPptx(slideObj, bands.topBand, theme, { isBottom: false, fontSize: pt(11.4) });
      renderSequenceToPptx(slideObj, slide, deck, bands.midTopY, bands.midH);
      if (bands.bottomBand) renderPointBandPptx(slideObj, bands.bottomBand, theme, { isBottom: true, fontSize: pt(11.4) });
      break;
    }

    case 'freeform': {
      const bands = computeSlidePointBands(slide, topY, contentBottomY, scale);
      if (bands.topBand) renderPointBandPptx(slideObj, bands.topBand, theme, { isBottom: false, fontSize: pt(11.4) });
      renderFreeformToPptx(slideObj, slide, deck, bands.midTopY, bands.midH);
      if (bands.bottomBand) renderPointBandPptx(slideObj, bands.bottomBand, theme, { isBottom: true, fontSize: pt(11.4) });
      break;
    }

    case 'diagram': {
      const isCleanHwDiag = Boolean(theme.huaweiClean);
      const bands = computeSlidePointBands(slide, topY, contentBottomY, scale);
      if (bands.topBand) renderPointBandPptx(slideObj, bands.topBand, theme, { isBottom: false, fontSize: pt(11.4) });
      const diagTopY = bands.midTopY;
      const diagContentH = bands.midH;
      const hasRight = slide.bullets.length > 0 || Boolean(slide.callout);
      const diagW = hasRight ? 7.65 : 11.88;
      const captionH = slide.caption ? 0.34 : 0;
      const frameH = diagContentH - captionH;
      if (!isCleanHwDiag) panel({ x: 0.72, y: diagTopY, w: diagW, h: frameH });
      const raster = rasterizedSvgs?.get(slide.index);
      if (raster?.dataUri) {
        slideObj.addImage({
          data: raster.dataUri,
          x: isCleanHwDiag ? 0.72 : 0.88,
          y: isCleanHwDiag ? diagTopY + 0.04 : diagTopY + 0.14,
          w: isCleanHwDiag ? diagW : diagW - 0.32,
          h: isCleanHwDiag ? frameH - 0.08 : frameH - 0.28,
          sizing: { type: 'contain', w: isCleanHwDiag ? diagW : diagW - 0.32, h: isCleanHwDiag ? frameH - 0.08 : frameH - 0.28 }
        });
      } else {
        slideObj.addText(slide.caption || 'SVG Diagram (headless browser unavailable for rasterization; view HTML preview)', {
          x: 1.0, y: diagTopY + 0.3, w: diagW - 0.56, h: frameH - 0.6,
          fontFace: cjk, fontSize: pt(13), color: theme.muted, align: 'center', valign: 'middle', margin: 0
        });
      }
      if (slide.caption) {
        slideObj.addText(slide.caption, {
          x: 0.72, y: diagTopY + frameH + 0.04, w: diagW, h: 0.28,
          fontFace: cjk, fontSize: 10.5, color: theme.muted, align: 'center', margin: 0
        });
      }
      if (hasRight) {
        const rightX = 0.72 + diagW + 0.33;
        const rightW = 11.88 - diagW - 0.33;
        if (!isCleanHwDiag) panel({ x: rightX, y: diagTopY, w: rightW, h: diagContentH, accentTop: true });
        if (slide.bullets.length) {
          slideObj.addText(bulletRuns(slide.bullets, theme.body, pt(13.5), theme), {
            x: rightX + 0.20, y: diagTopY + 0.20, w: rightW - 0.40, h: slide.callout ? diagContentH - 1.30 : diagContentH - 0.40,
            valign: 'top', margin: 0
          });
        }
        if (slide.callout) {
          const isExecDiag = style?.headerStyle === 'executive';
          const boxY = diagTopY + diagContentH - 1.05;
          const calloutSpec = cardShapeSpec(style, 0.06);
          if (isCleanHwDiag) {
            slideObj.addShape('rect', {
              x: rightX + 0.16, y: boxY, w: rightW - 0.32, h: 0.012,
              fill: { color: theme.border }, line: { type: 'none' }
            });
          } else {
            slideObj.addShape(calloutSpec.shape, {
              x: rightX + 0.20, y: boxY, w: rightW - 0.40, h: 0.85, ...calloutSpec.extra,
              fill: { color: isExecDiag ? theme.surfaceAlt : theme.accentSoft },
              line: { color: isExecDiag ? theme.border : theme.accent, width: 0.75 }
            });
            if (isExecDiag) {
              slideObj.addShape('rect', {
                x: rightX + 0.20, y: boxY, w: 0.05, h: 0.85,
                fill: { color: theme.accent }, line: { type: 'none' }
              });
            }
          }
          slideObj.addText(slide.callout, {
            x: rightX + 0.20, y: boxY + 0.08, w: rightW - 0.40, h: 0.69,
            fontFace: cjk, fontSize: pt(12), bold: true, color: isExecDiag ? theme.title : theme.accent, valign: 'middle', margin: 0
          });
        }
      }
      if (bands.bottomBand) renderPointBandPptx(slideObj, bands.bottomBand, theme, { isBottom: true, fontSize: pt(11.4) });
      break;
    }

    case 'topology': {
      const bands = computeSlidePointBands(slide, topY, contentBottomY, scale);
      if (bands.topBand) renderPointBandPptx(slideObj, bands.topBand, theme, { isBottom: false, fontSize: pt(11.4) });
      renderTopologyToPptx(slideObj, slide, deck, bands.midTopY, bands.midH);
      if (bands.bottomBand) renderPointBandPptx(slideObj, bands.bottomBand, theme, { isBottom: true, fontSize: pt(11.4) });
      break;
    }

    case 'table': {
      const isCleanHw = Boolean(theme.huaweiClean);
      const bands = computeSlidePointBands(slide, topY, contentBottomY, scale);
      if (bands.topBand) renderPointBandPptx(slideObj, bands.topBand, theme, { isBottom: false, fontSize: pt(11.4) });
      const tblTopY = bands.midTopY;
      const tblBottomY = bands.midBottomY;
      const tblAvailH = bands.midH;
      const tableStyle = resolveTableStyle(slide.tableStyle, style?.tableStyle, style);
      const isClean = tableStyle === 'clean';
      const isExec = style?.headerStyle === 'executive';
      const tableHeaderBg = isClean
        ? (theme.isDark ? '1E293B' : (isCleanHw ? 'F5F5F5' : 'EFEFEF'))
        : (theme.tableHeaderBg || theme.accent);
      const headerFg = onColorFor(tableHeaderBg);
      const firstColBg = isClean ? (theme.isDark ? theme.surfaceAlt : (isCleanHw ? 'FFFFFF' : 'F5F7FA')) : '';
      const hasMultiLine = slide.rows.some((row) => row.some((cell) => String(cell).includes('\n') || String(cell).length > 48));
      const baseCellPt = slide.rows.length >= 9 || hasMultiLine ? pt(9.8) : pt(11.6);
      const centeredCols = slide.columns.map((_, colIdx) => (
        colIdx > 0 && slide.rows.length > 0 && slide.rows.every((row) => !String(row[colIdx] ?? '').includes('\n') && visualUnits(row[colIdx] ?? '') <= 6)
      ));
      const tableRows = [
        slide.columns.map((col, colIdx) => ({
          text: col,
          options: {
            bold: true,
            color: headerFg,
            fill: { color: tableHeaderBg },
            fontFace: cjk,
            fontSize: pt(hasMultiLine ? 10.8 : 12.2),
            align: centeredCols[colIdx] ? 'center' : 'left',
            valign: 'middle'
          }
        })),
        ...slide.rows.map((row, rowIdx) => row.map((cell, colIdx) => {
          const isFirst = colIdx === 0;
          const cellBg = isClean
            ? (isFirst ? firstColBg : (theme.isDark ? theme.surface : 'FFFFFF'))
            : (rowIdx % 2 === 0 ? (isExec && !theme.isDark ? 'FFFFFF' : theme.surface) : theme.surfaceAlt);
          const richRuns = tableCellPptxRuns(cell, {
            fontSize: baseCellPt,
            color: isFirst && (isExec || isClean) ? theme.title : theme.body,
            boldColor: theme.title,
            theme,
            isFirstCol: isFirst && (isExec || isClean)
          });
          if (richRuns) {
            return {
              text: richRuns,
              options: {
                fill: { color: cellBg },
                align: centeredCols[colIdx] ? 'center' : 'left',
                valign: hasMultiLine ? 'top' : 'middle'
              }
            };
          }
          return {
            text: cell,
            options: {
              bold: (isExec || isClean) && isFirst,
              color: (isExec || isClean) && isFirst ? theme.title : theme.body,
              fill: { color: cellBg },
              fontFace: cjk,
              fontSize: baseCellPt,
              align: centeredCols[colIdx] ? 'center' : 'left',
              valign: 'middle'
            }
          };
        }))
      ];
      const maxTableH = slide.summary ? tblAvailH - 0.94 : tblAvailH;
      const rowHeights = computeTableRowHeights(slide.columns, slide.rows, slide.colWidths, 11.88, maxTableH, baseCellPt);
      const totalTableH = rowHeights.reduce((a, b) => a + b, 0);
      const colW = Array.isArray(slide.colWidths)
        ? slide.colWidths.map((ratio) => Math.round(11.88 * ratio * 1000) / 1000)
        : undefined;
      slideObj.addTable(tableRows, {
        x: 0.72, y: tblTopY, w: 11.88, ...(colW ? { colW } : {}), rowH: rowHeights,
        border: { type: 'solid', pt: 0.6, color: isClean ? (theme.isDark ? theme.border : (isCleanHw ? '191919' : 'D9D9D9')) : theme.border },
        margin: [0.05, 0.09, 0.05, 0.09]
      });
      if (isExec && !isClean && theme.tableHeaderBg) {
        slideObj.addShape('rect', {
          x: 0.72, y: tblTopY + rowHeights[0] - 0.01, w: 11.88, h: 0.024,
          fill: { color: theme.accent }, line: { type: 'none' }
        });
      }
      if (slide.summary) {
        const sumY = Math.min(tblBottomY - 0.74, tblTopY + totalTableH + 0.18);
        const sumH = Math.min(0.84, Math.max(0.54, tblBottomY - 0.04 - sumY));
        const sumTint = isCleanHw ? 'FFFFFF' : (isExec && !theme.isDark ? mixHex('FFFFFF', theme.accent, 0.045) : theme.surfaceAlt);
        if (isCleanHw) {
          slideObj.addShape('rect', {
            x: 0.72, y: sumY, w: 11.88, h: 0.010,
            fill: { color: theme.ruleColor || 'BFBFBF' }, line: { type: 'none' }
          });
        } else {
          panel({ x: 0.72, y: sumY, w: 11.88, h: sumH, accentLeft: true, accentColor: theme.accent, fill: sumTint });
        }
        slideObj.addText(richRunsFor(slide.summary, { color: theme.title, boldColor: isCleanHw ? theme.title : (isExec ? theme.accent : theme.title), fontSize: pt(11.8), theme, autoLeadIn: true }), {
          x: isCleanHw ? 0.72 : 0.96, y: sumY + 0.06, w: isCleanHw ? 11.88 : 11.40, h: sumH - 0.12, valign: 'middle', margin: 0
        });
      }
      if (bands.bottomBand) renderPointBandPptx(slideObj, bands.bottomBand, theme, { isBottom: true, fontSize: pt(11.4) });
      break;
    }

    case 'chart': {
      const isCleanHwChart = Boolean(theme.huaweiClean);
      const bands = computeSlidePointBands(slide, topY, contentBottomY, scale);
      if (bands.topBand) renderPointBandPptx(slideObj, bands.topBand, theme, { isBottom: false, fontSize: pt(11.4) });
      const chTopY = bands.midTopY;
      const chH = bands.midH;
      const hasRight = slide.bullets.length > 0 || Boolean(slide.callout);
      const chartW = hasRight ? 7.35 : 11.88;
      if (!isCleanHwChart) panel({ x: 0.72, y: chTopY, w: chartW, h: chH });
      const chartData = slide.chart.series.map((s) => ({
        name: s.name,
        labels: slide.chart.categories,
        values: s.values
      }));
      const typeMap = {
        bar: pptx.ChartType.bar,
        'horizontal-bar': pptx.ChartType.bar,
        'stacked-bar': pptx.ChartType.bar,
        line: pptx.ChartType.line,
        pie: pptx.ChartType.pie,
        doughnut: pptx.ChartType.doughnut
      };
      const isPieLike = ['pie', 'doughnut'].includes(slide.chart.type);
      const isHorizontalBar = slide.chart.type === 'horizontal-bar';
      const isStackedBar = slide.chart.type === 'stacked-bar';
      const isSingleSeriesBar = (slide.chart.type === 'bar' || isHorizontalBar) && slide.chart.series.length === 1;
      const effectiveChartColors = isSingleSeriesBar
        ? [theme.chartColors[0] || theme.accent]
        : theme.chartColors;
      const chartTitleText = slide.chart.title
        ? (slide.chart.unit && !slide.chart.title.includes(slide.chart.unit) ? `${slide.chart.title} (${slide.chart.unit})` : slide.chart.title)
        : undefined;
      slideObj.addChart(typeMap[slide.chart.type], chartData, {
        x: isCleanHwChart ? 0.76 : 0.92, y: chTopY + (isCleanHwChart ? 0.08 : 0.20), w: chartW - (isCleanHwChart ? 0.08 : 0.40), h: chH - (isCleanHwChart ? 0.16 : 0.40),
        ...(isHorizontalBar ? { barDir: 'bar' } : {}),
        ...(isStackedBar ? { barDir: 'col', barGrouping: 'stacked' } : {}),
        showTitle: Boolean(chartTitleText),
        title: chartTitleText,
        titleColor: theme.title,
        titleFontSize: 13,
        showLegend: slide.chart.series.length > 1 || isPieLike,
        legendPos: 'b',
        legendColor: theme.muted,
        chartColors: effectiveChartColors,
        catAxisLabelColor: theme.muted,
        catAxisLabelFontSize: 10,
        valAxisLabelColor: theme.muted,
        valAxisLabelFontSize: 9.5,
        valGridLine: { color: theme.border, pt: 0.5, style: 'dash' },
        catGridLine: { style: 'none' },
        dataLabelColor: theme.title,
        dataLabelFontSize: 10,
        ...(isPieLike ? { showPercent: true, showValue: false } : {
          showValue: slide.chart.type === 'bar' || isHorizontalBar || (isStackedBar && slide.chart.series.length <= 3) || (slide.chart.type === 'line' && slide.chart.categories.length <= 6 && slide.chart.series.length <= 3)
        })
      });

      if (hasRight) {
        const rightX = 0.72 + chartW + 0.33;
        const rightW = 11.88 - chartW - 0.33;
        if (!isCleanHwChart) panel({ x: rightX, y: chTopY, w: rightW, h: chH, accentTop: true });
        if (slide.bullets.length) {
          slideObj.addText(bulletRuns(slide.bullets, theme.body, pt(13.5), theme), {
            x: rightX + 0.20, y: chTopY + 0.20, w: rightW - 0.40, h: slide.callout ? chH - 1.30 : chH - 0.40,
            valign: 'top', margin: 0
          });
        }
        if (slide.callout) {
          const isExecChart = style?.headerStyle === 'executive';
          const boxY = chTopY + chH - 1.05;
          const calloutSpec = cardShapeSpec(style, 0.06);
          if (isCleanHwChart) {
            slideObj.addShape('rect', {
              x: rightX + 0.16, y: boxY, w: rightW - 0.32, h: 0.012,
              fill: { color: theme.border }, line: { type: 'none' }
            });
          } else {
            slideObj.addShape(calloutSpec.shape, {
              x: rightX + 0.20, y: boxY, w: rightW - 0.40, h: 0.85, ...calloutSpec.extra,
              fill: { color: isExecChart ? theme.surfaceAlt : theme.accentSoft },
              line: { color: isExecChart ? theme.border : theme.accent, width: 0.75 }
            });
            if (isExecChart) {
              slideObj.addShape('rect', {
                x: rightX + 0.20, y: boxY, w: 0.05, h: 0.85,
                fill: { color: theme.accent }, line: { type: 'none' }
              });
            }
          }
          slideObj.addText(slide.callout, {
            x: rightX + 0.20, y: boxY + 0.08, w: rightW - 0.40, h: 0.69,
            fontFace: cjk, fontSize: pt(12), bold: true, color: isExecChart ? theme.title : theme.accent, valign: 'middle', margin: 0
          });
        }
      }
      if (bands.bottomBand) renderPointBandPptx(slideObj, bands.bottomBand, theme, { isBottom: true, fontSize: pt(11.4) });
      break;
    }

    case 'composite': {
      const isExec = style?.headerStyle === 'executive';
      const gridLayout = computeCompositeGridLayout(slide, topY, contentBottomY);
      const boxSpec = cardShapeSpec(style, 0.05);
      const drawZoneHeader = (z, x, y, w) => {
        if (!z.title && !z.badge) return y + 0.14;
        const headerY = y + 0.14;
        const badgeW = z.badge ? Math.min(w * 0.36, Math.max(0.56, visualUnits(z.badge) * 0.105 + 0.24)) : 0;
        const titleW = Math.max(0.8, w - 0.36 - (badgeW > 0 ? badgeW + 0.12 : 0));
        if (z.title) {
          slideObj.addText(z.title, {
            x: x + 0.18, y: headerY, w: titleW, h: 0.30,
            fontFace: cjk, fontSize: pt(12.5), bold: true, color: theme.title, valign: 'middle', margin: 0
          });
        }
        if (z.badge) {
          const zTone = z.tone ? resolveDiagramTone(z.tone, theme, 0) : null;
          const pSpec = pillShapeSpec(style, 0.12);
          slideObj.addShape(pSpec.shape, {
            x: x + w - 0.18 - badgeW, y: headerY + 0.03, w: badgeW, h: 0.24, ...pSpec.extra,
            fill: { color: zTone ? zTone.fill : theme.surfaceAlt }, line: { color: theme.border, width: 0.5 }
          });
          slideObj.addText(z.badge, {
            x: x + w - 0.18 - badgeW, y: headerY + 0.03, w: badgeW, h: 0.24,
            fontFace: cjk, fontSize: 8.5, bold: true, color: zTone ? zTone.badge : (z.emphasis ? theme.accent : theme.accentSecondary),
            align: 'center', valign: 'middle', margin: 0
          });
        }
        slideObj.addShape('rect', {
          x: x + 0.18, y: headerY + 0.34, w: w - 0.36, h: 0.012,
          fill: { color: theme.border }, line: { type: 'none' }
        });
        return headerY + 0.42;
      };

      for (const pz of gridLayout.placedZones) {
        const { zone: z, x, y, w, h } = pz;
        const zTone = z.tone ? resolveDiagramTone(z.tone, theme, pz.index) : null;
        const accentCol = zTone ? zTone.stroke : (z.emphasis ? theme.accent : theme.accentSecondary);
        const isCleanHw = Boolean(theme.huaweiClean);

        if (z.kind === 'kpi-strip') {
          const count = z.metrics.length;
          const isVertical = w < h * 1.35 && count > 1;
          const hasTitle = Boolean(z.title);
          const innerTop = hasTitle ? y + 0.34 : y;
          const innerH = Math.max(0.6, h - (hasTitle ? 0.34 : 0));
          if (hasTitle) {
            slideObj.addText(z.title, {
              x: x + 0.04, y, w: w - 0.08, h: 0.28,
              fontFace: cjk, fontSize: pt(11.5), bold: true, color: theme.muted, valign: 'middle', margin: 0
            });
          }
          const gap = 0.16;
          const anyEmph = z.metrics.some((m) => m.emphasis);
          z.metrics.forEach((m, mi) => {
            const cardX = isVertical ? x : x + mi * ((w - gap * (count - 1)) / count + gap);
            const cardY = isVertical ? innerTop + mi * ((innerH - gap * (count - 1)) / count + gap) : innerTop;
            const cardW = isVertical ? w : (w - gap * (count - 1)) / count;
            const cardH = isVertical ? (innerH - gap * (count - 1)) / count : innerH;
            const isFocal = m.emphasis || (!anyEmph && mi === 0);
            const mTone = m.tone ? resolveDiagramTone(m.tone, theme, mi) : null;
            const valColor = isCleanHw ? (isFocal ? theme.accent : theme.title) : (mTone ? mTone.badge : (isFocal ? theme.accent : theme.title));
            panel({ x: cardX, y: cardY, w: cardW, h: cardH, accentTop: !isCleanHw, emphasis: Boolean(isCleanHw && isFocal), accentColor: mTone ? mTone.stroke : (isFocal ? theme.accent : theme.accentSecondary) });
            const valFont = cardH < 1.0 ? pt(18) : (cardW < 2.2 ? pt(21) : pt(25));
            const valH = Math.min(0.46, cardH * 0.44);
            const deltaW = m.delta ? Math.min(cardW * 0.42, Math.max(0.54, visualUnits(m.delta) * 0.10 + 0.20)) : 0;
            slideObj.addText(m.value, {
              x: cardX + 0.16, y: cardY + 0.12, w: Math.max(0.7, cardW - 0.32 - (deltaW > 0 ? deltaW + 0.08 : 0)), h: valH,
              fontFace: latin, fontSize: valFont, bold: true, color: valColor, valign: 'middle', margin: 0
            });
            if (m.delta) {
              const deltaColor = isCleanHw ? (isFocal ? theme.accent : theme.title) : (m.trend === 'up' ? '0F766E' : (m.trend === 'down' ? 'C7000B' : theme.accentSecondary));
              const dSpec = pillShapeSpec(style, 0.12);
              slideObj.addShape(dSpec.shape, {
                x: cardX + cardW - 0.14 - deltaW, y: cardY + 0.16, w: deltaW, h: 0.24, ...dSpec.extra,
                fill: { color: isCleanHw ? 'FFFFFF' : theme.surfaceAlt }, line: { color: isCleanHw ? (isFocal ? theme.accent : theme.border) : theme.border, width: isCleanHw ? 0.75 : 0.5 }
              });
              slideObj.addText(m.delta, {
                x: cardX + cardW - 0.14 - deltaW, y: cardY + 0.16, w: deltaW, h: 0.24,
                fontFace: latin, fontSize: 8.5, bold: true, color: deltaColor, align: 'center', valign: 'middle', margin: 0
              });
            }
            const lblY = cardY + 0.12 + valH + 0.02;
            const lblH = m.detail && cardH >= 1.1 ? 0.26 : Math.max(0.24, cardY + cardH - lblY - 0.08);
            slideObj.addText(m.label, {
              x: cardX + 0.16, y: lblY, w: cardW - 0.32, h: lblH,
              fontFace: cjk, fontSize: pt(11), bold: true, color: theme.title, valign: 'top', margin: 0
            });
            if (m.detail && cardH >= 1.1) {
              slideObj.addText(m.detail, {
                x: cardX + 0.16, y: lblY + 0.26, w: cardW - 0.32, h: Math.max(0.20, cardY + cardH - (lblY + 0.26) - 0.08),
                fontFace: cjk, fontSize: pt(9.5), color: theme.muted, valign: 'top', margin: 0
              });
            }
          });
        } else if (z.kind === 'callout') {
          if (isCleanHw) {
            slideObj.addShape('rect', {
              x, y, w, h: 0.010,
              fill: { color: theme.ruleColor || 'BFBFBF' }, line: { type: 'none' }
            });
            let textX = x;
            if (z.badge) {
              const bw = Math.min(w * 0.24, Math.max(0.76, visualUnits(z.badge) * 0.115 + 0.26));
              slideObj.addText(z.badge, {
                x: textX, y: y + 0.06, w: bw, h: Math.max(0.28, h - 0.10),
                fontFace: cjk, fontSize: 10, bold: true, color: z.emphasis ? theme.accent : theme.title, align: 'left', valign: 'middle', margin: 0
              });
              textX += bw + 0.10;
            }
            const calloutText = z.title && z.body && z.title !== z.body ? `**${z.title}**：${z.body}` : (z.body || z.title);
            slideObj.addText(richRunsFor(calloutText, { color: theme.title, boldColor: theme.title, fontSize: pt(12), theme, autoLeadIn: true }), {
              x: textX, y: y + 0.06, w: Math.max(1, x + w - textX), h: Math.max(0.3, h - 0.10),
              valign: 'middle', margin: 0
            });
          } else {
            const isDarkBanner = isExec && z.emphasis;
            const bgFill = isDarkBanner ? (theme.tableHeaderBg || theme.accentSecondary) : (zTone ? zTone.fill : theme.surfaceAlt);
            const fgColor = isDarkBanner ? onColorFor(bgFill) : theme.title;
            slideObj.addShape(boxSpec.shape, {
              x, y, w, h, ...boxSpec.extra,
              fill: { color: bgFill }, line: { color: isDarkBanner ? bgFill : theme.border, width: 0.75 }
            });
            slideObj.addShape('rect', {
              x, y, w: 0.07, h,
              fill: { color: accentCol }, line: { type: 'none' }
            });
            let textX = x + 0.22;
            if (z.badge) {
              const bw = Math.min(w * 0.24, Math.max(0.76, visualUnits(z.badge) * 0.115 + 0.26));
              const bSpec = pillShapeSpec(style, 0.15);
              slideObj.addShape(bSpec.shape, {
                x: textX, y: y + (h - 0.30) / 2, w: bw, h: 0.30, ...bSpec.extra,
                fill: { color: accentCol },
                line: { type: 'none' }
              });
              slideObj.addText(z.badge, {
                x: textX, y: y + (h - 0.30) / 2, w: bw, h: 0.30,
                fontFace: cjk, fontSize: 9.5, bold: true, color: onColorFor(accentCol), align: 'center', valign: 'middle', margin: 0
              });
              textX += bw + 0.16;
            }
            const calloutText = z.title && z.body && z.title !== z.body ? `**${z.title}**：${z.body}` : (z.body || z.title);
            slideObj.addText(richRunsFor(calloutText, { color: fgColor, boldColor: isDarkBanner ? fgColor : accentCol, fontSize: pt(12), theme, autoLeadIn: true }), {
              x: textX, y: y + 0.06, w: Math.max(1, x + w - textX - 0.18), h: Math.max(0.3, h - 0.12),
              valign: 'middle', margin: 0
            });
          }
        } else if (z.kind === 'bullets') {
          const drawOuterFrame = !isCleanHw || z.framed === true;
          if (drawOuterFrame) panel({ x, y, w, h, accentTop: !isCleanHw, emphasis: Boolean(isCleanHw && z.emphasis), accentColor: accentCol });
          const bodyY = drawOuterFrame ? drawZoneHeader(z, x, y, w) : (z.title ? (() => {
            slideObj.addText(z.title, { x, y, w, h: 0.28, fontFace: cjk, fontSize: pt(12.2), bold: true, color: theme.title, valign: 'middle', margin: 0 });
            slideObj.addShape('rect', { x, y: y + 0.30, w, h: 0.010, fill: { color: theme.ruleColor || 'D9D9D9' }, line: { type: 'none' } });
            return y + 0.36;
          })() : y + 0.02);
          const padX = drawOuterFrame ? 0.16 : 0;
          const innerW = w - padX * 2;
          const fontSize = h < 2.2 || (z.bullets?.length || 0) >= 5 ? pt(11) : pt(12);
          if (isCleanHw && z.bullets?.length) {
            let bY = bodyY;
            if (z.body) {
              slideObj.addText(richRunsFor(z.body, { color: theme.muted, boldColor: theme.title, fontSize, theme }), {
                x: x + padX, y: bodyY, w: innerW, h: 0.34, valign: 'top', margin: 0
              });
              bY += 0.36;
            }
            const remH = Math.max(0.32, y + h - bY - (drawOuterFrame ? 0.12 : 0.04));
            const useTwoColPoints = !drawOuterFrame && z.colSpan >= 10 && z.bullets.length >= 2 && z.bullets.length <= 4 && z.bullets.every((b) => visualUnits(b) <= 38);
            if (useTwoColPoints) {
              const mid = Math.ceil(z.bullets.length / 2);
              const colGap = 0.36;
              const colW = (innerW - colGap) / 2;
              [z.bullets.slice(0, mid), z.bullets.slice(mid)].forEach((colItems, ci) => {
                if (!colItems.length) return;
                renderHuaweiFramedBulletsPptx(slideObj, colItems, theme, { x: x + padX + ci * (colW + colGap), y: bY, w: colW, h: remH, fontSize, gap: 0.05 });
              });
            } else {
              renderHuaweiFramedBulletsPptx(slideObj, z.bullets, theme, { x: x + padX, y: bY, w: innerW, h: remH, fontSize, gap: 0.06 });
            }
          } else {
            const bodyH = Math.max(0.4, y + h - bodyY - 0.12);
            const runs = [
              ...(z.body ? richRunsFor(z.body, { color: z.bullets?.length ? theme.muted : theme.body, boldColor: theme.title, fontSize, theme, breakLine: Boolean(z.bullets?.length), paraSpaceAfter: 5 }) : []),
              ...(z.bullets?.length ? bulletRuns(z.bullets, theme.body, fontSize, theme, 4) : [])
            ];
            if (runs.length) {
              slideObj.addText(runs, { x: x + 0.18, y: bodyY, w: w - 0.36, h: bodyH, valign: 'top', margin: 0 });
            }
          }
        } else if (z.kind === 'table') {
          if (!isCleanHw) panel({ x, y, w, h, accentTop: true, accentColor: accentCol });
          const tblY = isCleanHw ? (z.title ? (() => {
            slideObj.addText(z.title, { x, y, w, h: 0.28, fontFace: cjk, fontSize: pt(12.2), bold: true, color: theme.title, valign: 'middle', margin: 0 });
            return y + 0.32;
          })() : y) : drawZoneHeader(z, x, y, w);
          const tblX = isCleanHw ? x : x + 0.14;
          const tblW = isCleanHw ? Math.max(1.2, w) : Math.max(1.2, w - 0.28);
          const tblMaxH = Math.max(0.6, y + h - tblY - (isCleanHw ? 0.02 : 0.12));
          const zTableStyle = resolveTableStyle(z.tableStyle, slide.tableStyle, style);
          const zIsClean = zTableStyle === 'clean';
          const tableHeaderBg = zIsClean ? (theme.isDark ? '1E293B' : (isCleanHw ? 'F5F5F5' : 'EFEFEF')) : (theme.tableHeaderBg || theme.accent);
          const headerFg = onColorFor(tableHeaderBg);
          const tblFont = tblMaxH < 2.2 || z.rows.length >= 5 ? pt(9.2) : pt(10.2);
          const tableRows = [
            z.columns.map((col) => ({
              text: col,
              options: { bold: true, color: headerFg, fill: { color: tableHeaderBg }, fontFace: cjk, fontSize: tblFont, align: 'left', valign: 'middle' }
            })),
            ...z.rows.map((row, ri) => row.map((cell, ci) => {
              const cellBg = zIsClean
                ? (ci === 0 ? (theme.isDark ? theme.surfaceAlt : (isCleanHw ? 'FFFFFF' : 'F5F7FA')) : (theme.isDark ? theme.surface : 'FFFFFF'))
                : (ri % 2 === 0 ? (isExec && !theme.isDark ? 'FFFFFF' : theme.surface) : theme.surfaceAlt);
              const richRuns = tableCellPptxRuns(cell, {
                fontSize: tblFont, color: (isExec || zIsClean) && ci === 0 ? theme.title : theme.body,
                boldColor: theme.title, theme, isFirstCol: (isExec || zIsClean) && ci === 0
              });
              return richRuns
                ? { text: richRuns, options: { fill: { color: cellBg }, align: 'left', valign: 'top' } }
                : { text: cell, options: { bold: (isExec || zIsClean) && ci === 0, color: (isExec || zIsClean) && ci === 0 ? theme.title : theme.body, fill: { color: cellBg }, fontFace: cjk, fontSize: tblFont, align: 'left', valign: 'middle' } };
            }))
          ];
          const rowHeights = computeTableRowHeights(z.columns, z.rows, z.colWidths, tblW, tblMaxH, tblFont, { minHeaderH: 0.34, minRowH: 0.28 });
          const colW = Array.isArray(z.colWidths)
            ? z.colWidths.map((ratio) => Math.round(tblW * ratio * 1000) / 1000)
            : undefined;
          slideObj.addTable(tableRows, {
            x: tblX, y: tblY, w: tblW, ...(colW ? { colW } : {}), rowH: rowHeights,
            border: { type: 'solid', pt: 0.5, color: zIsClean ? (theme.isDark ? theme.border : (isCleanHw ? '191919' : 'D9D9D9')) : theme.border },
            margin: [0.04, 0.06, 0.04, 0.06]
          });
          if (isExec && !zIsClean && theme.tableHeaderBg) {
            slideObj.addShape('rect', {
              x: tblX, y: tblY + rowHeights[0] - 0.01, w: tblW, h: 0.02,
              fill: { color: theme.accent }, line: { type: 'none' }
            });
          }
        } else if (z.kind === 'topology' || z.kind === 'architecture' || z.kind === 'flowchart' || z.kind === 'sequence' || z.kind === 'freeform') {
          if (!isCleanHw) panel({ x, y, w, h, accentTop: true, accentColor: accentCol });
          const innerY = isCleanHw ? (z.title ? (() => {
            slideObj.addText(z.title, { x, y, w, h: 0.26, fontFace: cjk, fontSize: pt(11.8), bold: true, color: theme.title, valign: 'middle', margin: 0 });
            return y + 0.30;
          })() : y) : drawZoneHeader(z, x, y, w);
          const diagOpts = { areaX: isCleanHw ? x : x + 0.14, areaW: Math.max(2.0, isCleanHw ? w : w - 0.28), embedded: true, zoneId: z.id };
          const diagH = Math.max(0.95, y + h - innerY - (isCleanHw ? 0.02 : 0.10));
          const subSlide = { ...z, layout: z.kind, callout: '' };
          if (z.kind === 'topology') renderTopologyToPptx(slideObj, subSlide, deck, innerY, diagH, diagOpts);
          else if (z.kind === 'architecture') renderArchitectureToPptx(slideObj, subSlide, deck, innerY, diagH, diagOpts);
          else if (z.kind === 'flowchart') renderFlowchartToPptx(slideObj, subSlide, deck, innerY, diagH, diagOpts);
          else if (z.kind === 'sequence') renderSequenceToPptx(slideObj, subSlide, deck, innerY, diagH, diagOpts);
          else if (z.kind === 'freeform') renderFreeformToPptx(slideObj, subSlide, deck, innerY, diagH, diagOpts);
        } else if (z.kind === 'layers') {
          panel({ x, y, w, h, accentTop: true, accentColor: accentCol });
          const innerY = drawZoneHeader(z, x, y, w);
          const innerH = Math.max(0.8, y + h - innerY - 0.14);
          const lCount = z.layers.length;
          const lGap = lCount >= 4 ? 0.12 : 0.16;
          const layerH = (innerH - lGap * (lCount - 1)) / lCount;
          const labelW = Math.min(1.65, Math.max(1.05, (w - 0.36) * 0.24));
          z.layers.forEach((layer, li) => {
            const ly = innerY + li * (layerH + lGap);
            const lTone = resolveDiagramTone(layer.tone || (li === 0 ? 'primary' : 'secondary'), theme, li);
            const lx = x + 0.16;
            const lw = w - 0.32;
            slideObj.addShape(boxSpec.shape, {
              x: lx, y: ly, w: lw, h: layerH, ...boxSpec.extra,
              fill: { color: theme.surfaceAlt }, line: { color: theme.border, width: 0.6 }
            });
            slideObj.addShape('rect', {
              x: lx, y: ly, w: labelW, h: layerH,
              fill: { color: lTone.stroke }, line: { type: 'none' }
            });
            slideObj.addText(layer.title, {
              x: lx + 0.06, y: ly + 0.04, w: labelW - 0.12, h: layerH - 0.08,
              fontFace: cjk, fontSize: layerH < 0.62 ? 9.5 : 10.5, bold: true, color: onColorFor(lTone.stroke), align: 'center', valign: 'middle', margin: 0
            });
            const nodesAreaX = lx + labelW + 0.12;
            const nodesAreaW = Math.max(0.8, lw - labelW - 0.24);
            const nCount = Math.max(1, layer.nodes.length);
            const nGap = 0.10;
            const nodeW = (nodesAreaW - nGap * (nCount - 1)) / nCount;
            const nodeH = Math.max(0.32, layerH - 0.16);
            layer.nodes.forEach((node, ni) => {
              const nx = nodesAreaX + ni * (nodeW + nGap);
              const ny = ly + (layerH - nodeH) / 2;
              const nTone = node.tone ? resolveDiagramTone(node.tone, theme, ni) : null;
              slideObj.addShape(boxSpec.shape, {
                x: nx, y: ny, w: nodeW, h: nodeH, ...boxSpec.extra,
                fill: { color: theme.surface },
                line: { color: node.emphasis ? theme.accent : (nTone ? nTone.stroke : theme.border), width: node.emphasis ? 1.1 : 0.6 }
              });
              const runs = [
                { text: node.label, options: { fontFace: cjk, fontSize: layerH < 0.62 ? 9 : 10, bold: true, color: node.emphasis ? theme.accent : theme.title, breakLine: Boolean(node.detail && nodeH >= 0.56) } },
                ...(node.detail && nodeH >= 0.56 ? [{ text: node.detail, options: { fontFace: cjk, fontSize: 8.2, color: theme.muted } }] : [])
              ];
              slideObj.addText(runs, {
                x: nx + 0.05, y: ny + 0.02, w: nodeW - 0.10, h: nodeH - 0.04,
                align: 'center', valign: 'middle', margin: 0
              });
            });
            if (li < lCount - 1) {
              slideObj.addText('▼', {
                x: lx + labelW + nodesAreaW / 2 - 0.18, y: ly + layerH - 0.02, w: 0.36, h: lGap + 0.04,
                fontFace: latin, fontSize: 8, color: theme.muted, align: 'center', valign: 'middle', margin: 0
              });
            }
          });
        } else if (z.kind === 'svg') {
          panel({ x, y, w, h, accentTop: true, accentColor: accentCol });
          const innerY = drawZoneHeader(z, x, y, w);
          const capH = z.caption ? 0.24 : 0;
          const imgH = Math.max(0.6, y + h - innerY - capH - 0.12);
          const raster = rasterizedSvgs?.get(`${slide.index}:${pz.index}`);
          if (raster?.dataUri) {
            slideObj.addImage({
              data: raster.dataUri,
              x: x + 0.14, y: innerY, w: w - 0.28, h: imgH,
              sizing: { type: 'contain', w: w - 0.28, h: imgH }
            });
          } else {
            slideObj.addText(z.caption || 'SVG Diagram', {
              x: x + 0.2, y: innerY, w: w - 0.4, h: imgH,
              fontFace: cjk, fontSize: 10.5, color: theme.muted, align: 'center', valign: 'middle', margin: 0
            });
          }
          if (z.caption) {
            slideObj.addText(z.caption, {
              x: x + 0.14, y: innerY + imgH + 0.02, w: w - 0.28, h: 0.22,
              fontFace: cjk, fontSize: 9, color: theme.muted, align: 'center', margin: 0
            });
          }
        } else if (z.kind === 'chart') {
          panel({ x, y, w, h, accentTop: true, accentColor: accentCol });
          const innerY = drawZoneHeader(z, x, y, w);
          const chartH = Math.max(0.8, y + h - innerY - 0.10);
          const chartData = z.chart.series.map((s) => ({ name: s.name, labels: z.chart.categories, values: s.values }));
          const typeMap = {
            bar: pptx.ChartType.bar,
            'horizontal-bar': pptx.ChartType.bar,
            'stacked-bar': pptx.ChartType.bar,
            line: pptx.ChartType.line,
            pie: pptx.ChartType.pie,
            doughnut: pptx.ChartType.doughnut
          };
          const isPieLike = ['pie', 'doughnut'].includes(z.chart.type);
          const isHBar = z.chart.type === 'horizontal-bar';
          const isStacked = z.chart.type === 'stacked-bar';
          slideObj.addChart(typeMap[z.chart.type] || pptx.ChartType.bar, chartData, {
            x: x + 0.12, y: innerY, w: w - 0.24, h: chartH,
            ...(z.chart.type === 'bar' ? { barDir: 'col', barGrouping: 'clustered' } : {}),
            ...(isHBar ? { barDir: 'bar', barGrouping: 'clustered' } : {}),
            ...(isStacked ? { barDir: 'col', barGrouping: 'stacked' } : {}),
            showTitle: Boolean(z.chart.title && !z.title),
            title: z.chart.title || '',
            titleColor: theme.title,
            titleFontSize: 11,
            showLegend: isPieLike || z.chart.series.length > 1,
            legendPos: 'b',
            legendColor: theme.muted,
            legendFontSize: 9,
            chartColors: theme.chartColors,
            catAxisLabelColor: theme.muted,
            catAxisLabelFontSize: 9,
            valAxisLabelColor: theme.muted,
            valAxisLabelFontSize: 8.5,
            valGridLine: { color: theme.border, pt: 0.4, style: 'dash' },
            catGridLine: { style: 'none' },
            dataLabelColor: theme.title,
            dataLabelFontSize: 9,
            ...(isPieLike ? { showPercent: true, showValue: false } : { showValue: z.chart.series.length <= 2 })
          });
        } else if (z.kind === 'steps') {
          panel({ x, y, w, h, accentTop: true, accentColor: accentCol });
          const innerY = drawZoneHeader(z, x, y, w);
          const innerH = Math.max(0.7, y + h - innerY - 0.14);
          const sCount = z.steps.length;
          const isHoriz = w >= h * 1.15;
          if (isHoriz) {
            const arrowGap = 0.22;
            const sW = (w - 0.32 - arrowGap * (sCount - 1)) / sCount;
            z.steps.forEach((step, si) => {
              const sx = x + 0.16 + si * (sW + arrowGap);
              const sAccent = step.emphasis ? theme.accent : theme.accentSecondary;
              slideObj.addShape(boxSpec.shape, {
                x: sx, y: innerY, w: sW, h: innerH, ...boxSpec.extra,
                fill: { color: theme.surfaceAlt }, line: { color: step.emphasis ? theme.accent : theme.border, width: step.emphasis ? 1 : 0.6 }
              });
              const sSpec = pillShapeSpec(style, 0.11);
              slideObj.addShape(sSpec.shape, {
                x: sx + 0.10, y: innerY + 0.10, w: Math.min(0.68, sW - 0.20), h: 0.22, ...sSpec.extra,
                fill: { color: sAccent }, line: { type: 'none' }
              });
              slideObj.addText(step.label, {
                x: sx + 0.10, y: innerY + 0.10, w: Math.min(0.68, sW - 0.20), h: 0.22,
                fontFace: latin, fontSize: 8.5, bold: true, color: onColorFor(sAccent), align: 'center', valign: 'middle', margin: 0
              });
              slideObj.addText(step.title, {
                x: sx + 0.10, y: innerY + 0.36, w: sW - 0.20, h: 0.34,
                fontFace: cjk, fontSize: pt(11), bold: true, color: theme.title, valign: 'top', margin: 0
              });
              if (step.detail) {
                slideObj.addText(step.detail, {
                  x: sx + 0.10, y: innerY + 0.72, w: sW - 0.20, h: Math.max(0.24, innerH - 0.80),
                  fontFace: cjk, fontSize: pt(9.5), color: theme.body, valign: 'top', margin: 0
                });
              }
              if (si < sCount - 1) {
                slideObj.addText('▸', {
                  x: sx + sW, y: innerY + innerH / 2 - 0.14, w: arrowGap, h: 0.28,
                  fontFace: latin, fontSize: 12, bold: true, color: theme.muted, align: 'center', valign: 'middle', margin: 0
                });
              }
            });
          } else {
            const vGap = 0.12;
            const sH = (innerH - vGap * (sCount - 1)) / sCount;
            z.steps.forEach((step, si) => {
              const sy = innerY + si * (sH + vGap);
              const sAccent = step.emphasis ? theme.accent : theme.accentSecondary;
              slideObj.addShape(boxSpec.shape, {
                x: x + 0.16, y: sy, w: w - 0.32, h: sH, ...boxSpec.extra,
                fill: { color: theme.surfaceAlt }, line: { color: step.emphasis ? theme.accent : theme.border, width: step.emphasis ? 1 : 0.6 }
              });
              const sSpec = pillShapeSpec(style, 0.13);
              slideObj.addShape(sSpec.shape, {
                x: x + 0.26, y: sy + (sH - 0.26) / 2, w: 0.44, h: 0.26, ...sSpec.extra,
                fill: { color: sAccent }, line: { type: 'none' }
              });
              slideObj.addText(step.label, {
                x: x + 0.26, y: sy + (sH - 0.26) / 2, w: 0.44, h: 0.26,
                fontFace: latin, fontSize: 8.5, bold: true, color: onColorFor(sAccent), align: 'center', valign: 'middle', margin: 0
              });
              const runs = [
                { text: step.title, options: { fontFace: cjk, fontSize: pt(10.5), bold: true, color: theme.title, breakLine: Boolean(step.detail) } },
                ...(step.detail ? [{ text: step.detail, options: { fontFace: cjk, fontSize: pt(9.2), color: theme.body } }] : [])
              ];
              slideObj.addText(runs, {
                x: x + 0.80, y: sy + 0.04, w: w - 1.04, h: sH - 0.08, valign: 'middle', margin: 0
              });
            });
          }
        }
      }
      break;
    }

    case 'summary': {
      const { hasHighlight, leftW, itemGap, itemH, startY, highlightY, highlightH } = computeSummaryLayout(slide, topY, contentBottomY, scale);
      const isExecSummary = style?.headerStyle === 'executive';
      const isCleanHw = Boolean(theme.huaweiClean);
      slide.takeaways.forEach((item, idx) => {
        const y = startY + idx * (itemH + itemGap);
        panel({ x: 0.72, y, w: leftW, h: itemH, accentLeft: !isCleanHw && idx === 0, ...(idx === 0 ? { accentColor: theme.accent } : {}) });
        addCircleBadge(slideObj, {
          x: 0.96, y: y + (itemH - 0.36) / 2, size: 0.36, glyph: String(idx + 1).padStart(2, '0'),
          fill: isCleanHw ? 'FFFFFF' : (idx === 0 ? theme.accent : (isExecSummary ? theme.surfaceAlt : theme.accentSoft)),
          stroke: isCleanHw ? (idx === 0 ? theme.accent : theme.border) : (idx === 0 ? undefined : theme.border),
          textColor: isCleanHw ? (idx === 0 ? theme.accent : theme.title) : (idx === 0 ? onColorFor(theme.accent) : (isExecSummary ? theme.accentSecondary : theme.accent)),
          fontFace: latin, fontSize: 10,
          sharp: style?.cornerStyle === 'sharp'
        });
        slideObj.addText(richRunsFor(item, { color: theme.body, boldColor: theme.title, fontSize: pt(14.5), theme, autoLeadIn: true }), {
          x: 1.48, y: y + 0.08, w: leftW - 0.96, h: itemH - 0.16, valign: 'middle', margin: 0
        });
      });
      if (hasHighlight) {
        const rightX = 0.72 + leftW + 0.35;
        const rightW = 11.88 - leftW - 0.35;
        panel({ x: rightX, y: highlightY, w: rightW, h: highlightH, accentTop: !isCleanHw, emphasis: isCleanHw, accentColor: theme.accent, fill: isCleanHw ? 'FFFFFF' : theme.surfaceAlt });
        slideObj.addText(slide.highlight.title, {
          x: rightX + 0.26, y: highlightY + 0.28, w: rightW - 0.52, h: 0.44,
          fontFace: cjk, fontSize: pt(16), bold: true, color: theme.accent, margin: 0
        });
        const hlRuns = [
          ...(slide.highlight.body ? richRunsFor(slide.highlight.body, {
            color: theme.title,
            boldColor: theme.title,
            fontSize: pt(14),
            theme,
            breakLine: Boolean(slide.highlight.bullets?.length),
            paraSpaceAfter: 12
          }).map((r) => ({ ...r, options: { ...r.options, bold: r.options.bold || Boolean(slide.highlight.bullets?.length) } })) : []),
          ...(slide.highlight.bullets?.length ? bulletRuns(slide.highlight.bullets, theme.body, pt(13), theme, 9) : [])
        ];
        if (hlRuns.length > 0) {
          slideObj.addText(hlRuns, {
            x: rightX + 0.26, y: highlightY + 0.82, w: rightW - 0.52, h: Math.max(0.6, highlightH - 1.04),
            valign: 'top', margin: 0
          });
        }
      }
      break;
    }

    case 'sources': {
      const { lines, spec, panelY, panelH } = computeSourcesLayout(slide, topY, contentBottomY, scale);
      panel({ x: 0.72, y: panelY, w: 11.88, h: panelH });
      if (spec.columns === 2) {
        const mid = Math.ceil(lines.length / 2);
        const leftLines = lines.slice(0, mid);
        const rightLines = lines.slice(mid);
        const colW = 5.52;
        slideObj.addText(bulletRuns(leftLines, theme.body, pt(spec.pptxPt), theme, spec.paraSpaceAfter), {
          x: 0.96, y: panelY + 0.22, w: colW, h: panelH - 0.42, valign: 'top', margin: 0
        });
        if (rightLines.length > 0) {
          slideObj.addShape('rect', {
            x: 6.66, y: panelY + 0.22, w: 0.012, h: panelH - 0.44,
            fill: { color: theme.border }, line: { type: 'none' }
          });
          slideObj.addText(bulletRuns(rightLines, theme.body, pt(spec.pptxPt), theme, spec.paraSpaceAfter), {
            x: 6.84, y: panelY + 0.22, w: colW, h: panelH - 0.42, valign: 'top', margin: 0
          });
        }
      } else {
        slideObj.addText(bulletRuns(lines, theme.body, pt(spec.pptxPt), theme, spec.paraSpaceAfter), {
          x: 1.0, y: panelY + 0.24, w: 11.3, h: panelH - 0.46, valign: 'top', margin: 0
        });
      }
      break;
    }

    case 'bullets':
    default: {
      const hasCallout = Boolean(slide.callout);
      const isCleanHw = Boolean(theme.huaweiClean);
      const mainW = hasCallout ? 7.85 : 11.88;
      if (isCleanHw && slide.bullets.length >= 2 && slide.bullets.length <= 6) {
        let rowTop = topY;
        let rowAvailH = contentH;
        if (slide.body) {
          const bodyBoxH = 0.56;
          slideObj.addText(richRunsFor(slide.body, { color: theme.body, boldColor: theme.title, fontSize: pt(13.5), theme }), {
            x: 0.72, y: rowTop, w: mainW, h: bodyBoxH - 0.08, valign: 'middle', margin: 0
          });
          slideObj.addShape('rect', {
            x: 0.72, y: rowTop + bodyBoxH - 0.02, w: mainW, h: 0.010,
            fill: { color: theme.ruleColor || 'D9D9D9' }, line: { type: 'none' }
          });
          rowTop += bodyBoxH + 0.12;
          rowAvailH = Math.max(1.2, contentH - bodyBoxH - 0.12);
        }
        const rowGap = 0.10;
        const rowH = Math.min(1.00, (rowAvailH - rowGap * (slide.bullets.length - 1)) / slide.bullets.length);
        const totalRowsH = rowH * slide.bullets.length + rowGap * (slide.bullets.length - 1);
        const startY = rowTop + Math.max(0, (rowAvailH - totalRowsH) * 0.16);
        const labelW = hasCallout ? 1.85 : 2.45;
        slide.bullets.forEach((rawBullet, idx) => {
          const y = startY + idx * (rowH + rowGap);
          const parsed = splitBulletHeading(rawBullet);
          const idxStr = String(idx + 1).padStart(2, '0');
          const labelRuns = parsed.label
            ? [
                { text: `${idxStr}  `, options: { fontFace: latin, fontSize: pt(13), bold: true, color: theme.accent } },
                { text: parsed.label, options: { fontFace: cjk, fontSize: pt(13), bold: true, color: parsed.explicitBold ? theme.accent : theme.title } }
              ]
            : [{ text: idxStr, options: { fontFace: latin, fontSize: pt(15.5), bold: true, color: theme.accent } }];
          slideObj.addText(labelRuns, {
            x: 0.72, y: y + 0.04, w: labelW - 0.16, h: rowH - 0.08, valign: 'middle', align: 'left', margin: 0
          });
          slideObj.addText(richRunsFor(parsed.body, { color: theme.body, boldColor: theme.title, fontSize: pt(13.8), theme }), {
            x: 0.72 + labelW + 0.08, y: y + 0.04, w: mainW - labelW - 0.08, h: rowH - 0.08, valign: 'middle', margin: 0
          });
          if (idx < slide.bullets.length - 1) {
            slideObj.addShape('rect', {
              x: 0.72, y: y + rowH + rowGap * 0.5, w: mainW, h: 0.008,
              fill: { color: 'E5E5E5' }, line: { type: 'none' }
            });
          }
        });
      } else {
        panel({ x: 0.72, y: topY, w: mainW, h: contentH });
        const runs = [
          ...(slide.body ? [{ text: slide.body, options: { color: theme.body, fontFace: cjk, fontSize: pt(14.5), breakLine: slide.bullets.length > 0, paraSpaceAfter: 10 } }] : []),
          ...bulletRuns(slide.bullets, theme.body, pt(15), theme)
        ];
        slideObj.addText(runs, {
          x: 1.0, y: topY + 0.26, w: mainW - 0.56, h: contentH - 0.50, valign: 'top', margin: 0
        });
      }
      if (hasCallout) {
        const rightX = 0.72 + mainW + 0.35;
        const rightW = 11.88 - mainW - 0.35;
        panel({ x: rightX, y: topY, w: rightW, h: contentH, accentTop: !isCleanHw, fill: isCleanHw ? 'FFFFFF' : theme.surfaceAlt });
        slideObj.addText(slide.callout.title, {
          x: rightX + 0.24, y: topY + 0.28, w: rightW - 0.48, h: 0.44,
          fontFace: cjk, fontSize: pt(15.5), bold: true, color: theme.accent, margin: 0
        });
        if (isCleanHw) {
          slideObj.addShape('rect', {
            x: rightX, y: topY + 0.76, w: rightW, h: 0.012,
            fill: { color: theme.border }, line: { type: 'none' }
          });
        }
        slideObj.addText(richRunsFor(slide.callout.body, { color: theme.body, boldColor: theme.title, fontSize: pt(13.5), theme }), {
          x: rightX + 0.24, y: topY + 0.88, w: rightW - 0.48, h: contentH - 1.12, valign: 'top', margin: 0
        });
      }
      break;
    }
  }

  addTakeawayBar(slideObj, slide, deck);
};

const sanitizeSlideDuplicatePPrXml = (xml) => xml.replace(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/gu, (para) => {
  let seenFirst = false;
  return para.replace(/<a:pPr\b[^>]*?(?:\/>|>[\s\S]*?<\/a:pPr>)/gu, (match) => {
    if (!seenFirst) {
      seenFirst = true;
      return match;
    }
    return '';
  });
});

export const EMBEDDED_DECK_SPEC_ENTRY = 'docProps/dda-deck-spec.json';
const MAX_EMBEDDED_DECK_SPEC_BYTES = 2 * 1024 * 1024;

function ensureJsonContentType(contentTypesXml) {
  if (!contentTypesXml || /Extension=["']json["']/iu.test(contentTypesXml)) return contentTypesXml;
  const tag = '<Default Extension="json" ContentType="application/json"/>';
  if (contentTypesXml.includes('</Types>')) {
    return contentTypesXml.replace('</Types>', `${tag}</Types>`);
  }
  return contentTypesXml;
}

async function finalizePptxPackage(rawBuffer, embeddedSpec) {
  const zip = await JSZip.loadAsync(rawBuffer);
  let mutated = false;
  const slideEntries = Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name));
  for (const name of slideEntries) {
    const xml = await zip.files[name].async('string');
    const cleaned = sanitizeSlideDuplicatePPrXml(xml);
    if (cleaned !== xml) {
      zip.file(name, cleaned);
      mutated = true;
    }
  }
  if (embeddedSpec && typeof embeddedSpec === 'object') {
    const encoded = JSON.stringify(embeddedSpec);
    if (Buffer.byteLength(encoded, 'utf8') <= MAX_EMBEDDED_DECK_SPEC_BYTES) {
      zip.file(EMBEDDED_DECK_SPEC_ENTRY, encoded);
      const ctEntry = zip.files['[Content_Types].xml'];
      if (ctEntry) {
        const ctXml = await ctEntry.async('string');
        const nextCt = ensureJsonContentType(ctXml);
        if (nextCt !== ctXml) zip.file('[Content_Types].xml', nextCt);
      }
      mutated = true;
    }
  }
  if (!mutated) return rawBuffer;
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/**
 * Safely extract the embedded DDA Deck Spec JSON from a previously built .pptx
 * buffer so cross-turn presentation.inspect / presentation.patch /
 * presentation.visual_review calls can reload the exact editable spec without
 * relying on single-run in-memory caches.
 */
export async function extractDeckSpecFromPptx(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) return null;
  try {
    const zip = await JSZip.loadAsync(buffer);
    const entry = zip.files[EMBEDDED_DECK_SPEC_ENTRY];
    if (!entry || entry.dir) return null;
    const rawBytes = await entry.async('nodebuffer');
    if (rawBytes.byteLength === 0 || rawBytes.byteLength > MAX_EMBEDDED_DECK_SPEC_BYTES) return null;
    const parsed = JSON.parse(rawBytes.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rawDeck = parsed.rawDeck && typeof parsed.rawDeck === 'object' && Array.isArray(parsed.rawDeck.slides)
      ? parsed.rawDeck
      : (Array.isArray(parsed.slides) ? parsed : null);
    if (!rawDeck) return null;
    return {
      schemaVersion: Number(parsed.schemaVersion) || 1,
      rawDeck,
      ...(typeof parsed.previewHtmlPath === 'string' && parsed.previewHtmlPath.trim()
        ? { previewHtmlPath: parsed.previewHtmlPath.trim() }
        : {}),
      ...(typeof parsed.referenceStylePath === 'string' && parsed.referenceStylePath.trim()
        ? { referenceStylePath: parsed.referenceStylePath.trim() }
        : {})
    };
  } catch {
    return null;
  }
}

export async function buildPresentationBuffer(rawDeck, { browserSession, signal, rasterTimeoutMs, embeddedMeta } = {}) {
  const deck = normalizeDeckSpec(rawDeck);
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = deck.title;
  if (deck.subtitle) pptx.subject = deck.subtitle;
  if (deck.author) pptx.author = deck.author;
  pptx.company = 'dda';

  const rasterizedSvgs = await rasterizeSvgMap(deck.slides, {
    launchHeadlessBrowser,
    closeHeadlessBrowser,
    browserSession,
    signal,
    timeoutMs: rasterTimeoutMs,
    theme: deck.theme
  });
  for (const slide of deck.slides) {
    const slideObj = pptx.addSlide();
    renderSlideToPptx(pptx, slideObj, slide, deck, { rasterizedSvgs });
  }

  const rawBuffer = await pptx.write({ outputType: 'nodebuffer' });
  const embeddedSpec = {
    schemaVersion: 1,
    rawDeck,
    ...(embeddedMeta && typeof embeddedMeta === 'object' ? embeddedMeta : {})
  };
  const buffer = await finalizePptxPackage(Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer), embeddedSpec);
  const audit = auditDeckSpec(deck);
  return {
    deck,
    buffer,
    audit
  };
}

// ---------- 1:1 16:9 HTML Preview Renderer (1280x720 per slide) ----------

const niceAxisMax = (rawMax) => {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 1;
  const exp = Math.floor(Math.log10(rawMax));
  const mag = 10 ** exp;
  const frac = rawMax / mag;
  // Prefer steps divisible by 4 so 25%/50%/75%/100% grid ticks stay crisp without .25/.75 artifacts.
  const step = frac <= 1 ? 1 : (frac <= 1.2 ? 1.2 : (frac <= 1.6 ? 1.6 : (frac <= 2 ? 2 : (frac <= 2.4 ? 2.4 : (frac <= 2.8 ? 2.8 : (frac <= 3.2 ? 3.2 : (frac <= 4 ? 4 : (frac <= 4.8 ? 4.8 : (frac <= 6 ? 6 : (frac <= 8 ? 8 : 10))))))))));
  return Math.round(step * mag * 1e6) / 1e6;
};

const formatChartTick = (v) => {
  if (!Number.isFinite(v)) return '0';
  if (Math.abs(v) >= 100) return String(Math.round(v));
  if (Math.abs(v) >= 10) return Number.isInteger(v) ? String(v) : String(Math.round(v * 10) / 10);
  const rounded = Math.round(v * 100) / 100;
  return String(rounded);
};

const renderSvgChart = (chart, theme) => {
  const width = 620;
  const height = 360;
  const chartTitleText = chart.title
    ? (chart.unit && !chart.title.includes(chart.unit) ? `${chart.title} (${chart.unit})` : chart.title)
    : '';
  const titleSvg = chartTitleText
    ? `<text x="${width / 2}" y="22" text-anchor="middle" fill="${hexCss(theme.title)}" font-size="15" font-weight="600">${escapeHtml(chartTitleText)}</text>`
    : '';

  if (chart.type === 'pie' || chart.type === 'doughnut') {
    const vals = (chart.series[0]?.values || []).map((v) => Math.max(0, Number(v) || 0));
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const cx = 205;
    const cy = 192;
    const outerR = 118;
    const innerR = chart.type === 'doughnut' ? 62 : 0;
    let angle = -Math.PI / 2;
    const slices = [];
    const legendItems = [];
    chart.categories.forEach((cat, ci) => {
      const v = vals[ci] ?? 0;
      const sweep = (v / total) * Math.PI * 2;
      const nextAngle = angle + sweep;
      const color = hexCss(theme.chartColors[ci % theme.chartColors.length]);
      if (sweep > 0.001) {
        const largeArc = sweep > Math.PI ? 1 : 0;
        const x1 = cx + outerR * Math.cos(angle);
        const y1 = cy + outerR * Math.sin(angle);
        const x2 = cx + outerR * Math.cos(nextAngle);
        const y2 = cy + outerR * Math.sin(nextAngle);
        if (innerR > 0) {
          const ix1 = cx + innerR * Math.cos(nextAngle);
          const iy1 = cy + innerR * Math.sin(nextAngle);
          const ix2 = cx + innerR * Math.cos(angle);
          const iy2 = cy + innerR * Math.sin(angle);
          slices.push(`<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} L ${ix1.toFixed(1)} ${iy1.toFixed(1)} A ${innerR} ${innerR} 0 ${largeArc} 0 ${ix2.toFixed(1)} ${iy2.toFixed(1)} Z" fill="${color}" stroke="${hexCss(theme.surface)}" stroke-width="1.5"/>`);
        } else {
          slices.push(`<path d="M ${cx} ${cy} L ${x1.toFixed(1)} ${y1.toFixed(1)} A ${outerR} ${outerR} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} Z" fill="${color}" stroke="${hexCss(theme.surface)}" stroke-width="1.5"/>`);
        }
      }
      const pct = Math.round((v / total) * 100);
      const ly = 96 + ci * 28;
      if (ly < height - 20) {
        legendItems.push(`<rect x="364" y="${ly - 10}" width="12" height="12" rx="2" fill="${color}"/>`);
        legendItems.push(`<text x="384" y="${ly}" fill="${hexCss(theme.body)}" font-size="12.5" font-weight="600">${escapeHtml(cat)} (${pct}%)</text>`);
      }
      angle = nextAngle;
    });
    const centerTotal = chart.type === 'doughnut'
      ? `<text x="${cx}" y="${cy - 2}" text-anchor="middle" fill="${hexCss(theme.title)}" font-size="17" font-weight="700">${escapeHtml(formatChartTick(total))}${chart.unit ? escapeHtml(chart.unit) : ''}</text><text x="${cx}" y="${cy + 16}" text-anchor="middle" fill="${hexCss(theme.muted)}" font-size="10.5">总计</text>`
      : '';
    return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" aria-label="${escapeHtml(chart.title || 'Chart')}">
      ${titleSvg}
      ${slices.join('')}
      ${centerTotal}
      ${legendItems.join('')}
    </svg>`;
  }

  const showLegend = chart.series.length > 1;
  let legendSvg = '';
  if (showLegend) {
    const itemW = Math.min(138, (width - 80) / chart.series.length);
    const startX = (width - itemW * chart.series.length) / 2;
    const ly = height - 14;
    legendSvg = chart.series.map((s, si) => {
      const lx = startX + si * itemW;
      const color = hexCss(theme.chartColors[si % theme.chartColors.length]);
      return `<rect x="${lx.toFixed(1)}" y="${ly - 9}" width="10" height="10" rx="2" fill="${color}"/>
        <text x="${(lx + 15).toFixed(1)}" y="${ly}" fill="${hexCss(theme.muted)}" font-size="11" font-weight="600">${escapeHtml(s.name || `系列${si + 1}`)}</text>`;
    }).join('');
  }

  if (chart.type === 'horizontal-bar') {
    const rawMax = Math.max(0, ...chart.series.flatMap((s) => s.values.map((v) => Math.max(0, Number(v) || 0))));
    const maxVal = niceAxisMax(rawMax);
    const labelW = Math.min(168, Math.max(96, Math.round(Math.max(...chart.categories.map((c) => visualUnits(c))) * 11 + 18)));
    const plotLeft = labelW + 14;
    const plotRight = width - 48;
    const plotW = Math.max(120, plotRight - plotLeft);
    const plotTop = 44;
    const plotBottom = showLegend ? height - 52 : height - 32;
    const plotH = plotBottom - plotTop;
    const gridLines = [0.25, 0.5, 0.75, 1].map((ratio) => {
      const gx = plotLeft + ratio * plotW;
      return `<line x1="${gx.toFixed(1)}" y1="${plotTop}" x2="${gx.toFixed(1)}" y2="${plotBottom}" stroke="${hexCss(theme.border)}" stroke-width="0.8" stroke-dasharray="4 4"/>
        <text x="${gx.toFixed(1)}" y="${plotBottom + 15}" text-anchor="middle" fill="${hexCss(theme.muted)}" font-size="10">${escapeHtml(formatChartTick(maxVal * ratio))}</text>`;
    });
    const rowH = plotH / Math.max(1, chart.categories.length);
    const barH = Math.max(10, Math.min(28, (rowH - 12) / chart.series.length));
    const groupH = barH * chart.series.length;
    const bodyElems = [];
    chart.categories.forEach((cat, ci) => {
      const gy = plotTop + ci * rowH;
      const startY = gy + (rowH - groupH) / 2;
      bodyElems.push(`<text x="${(plotLeft - 10).toFixed(1)}" y="${(gy + rowH / 2 + 4).toFixed(1)}" text-anchor="end" fill="${hexCss(theme.body)}" font-size="11.5" font-weight="600">${escapeHtml(cat)}</text>`);
      chart.series.forEach((s, si) => {
        const v = Math.max(0, s.values[ci] ?? 0);
        const bw = Math.max(2, (v / maxVal) * plotW);
        const by = startY + si * barH + 1;
        const bh = Math.max(8, barH - 2);
        const color = hexCss(theme.chartColors[si % theme.chartColors.length]);
        bodyElems.push(`<rect x="${plotLeft.toFixed(1)}" y="${by.toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="2.5" fill="${color}"/>`);
        bodyElems.push(`<text x="${(plotLeft + bw + 6).toFixed(1)}" y="${(by + bh / 2 + 4).toFixed(1)}" fill="${hexCss(theme.title)}" font-size="11" font-weight="600">${escapeHtml(String(v))}</text>`);
      });
    });
    return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" aria-label="${escapeHtml(chart.title || 'Chart')}">
      ${titleSvg}
      ${gridLines.join('')}
      <line x1="${plotLeft}" y1="${plotTop}" x2="${plotLeft}" y2="${plotBottom}" stroke="${hexCss(theme.border)}" stroke-width="1"/>
      ${bodyElems.join('')}
      ${legendSvg}
    </svg>`;
  }

  const rawMax = chart.type === 'stacked-bar'
    ? Math.max(0, ...chart.categories.map((_, ci) => chart.series.reduce((sum, s) => sum + Math.max(0, Number(s.values[ci]) || 0), 0)))
    : Math.max(0, ...chart.series.flatMap((s) => s.values.map((v) => Math.max(0, Number(v) || 0))));
  const maxVal = niceAxisMax(rawMax);
  const plotBottom = showLegend ? height - 66 : height - 44;
  const plotTop = 50;
  const plotH = plotBottom - plotTop;
  const gridLines = [0.25, 0.5, 0.75, 1].map((ratio) => {
    const gy = Math.round(plotBottom - ratio * plotH);
    const labelVal = formatChartTick(maxVal * ratio);
    return `<line x1="54" y1="${gy}" x2="${width - 18}" y2="${gy}" stroke="${hexCss(theme.border)}" stroke-width="0.8" stroke-dasharray="4 4"/>
      <text x="46" y="${gy + 4}" text-anchor="end" fill="${hexCss(theme.muted)}" font-size="10">${escapeHtml(labelVal)}</text>`;
  });
  const bodyElems = [];
  const groupW = (width - 86) / Math.max(1, chart.categories.length);

  if (chart.type === 'line') {
    const showLineValues = chart.categories.length <= 6 && chart.series.length <= 3;
    const placedLabelYs = chart.categories.map(() => []);
    chart.series.forEach((s, si) => {
      const color = hexCss(theme.chartColors[si % theme.chartColors.length]);
      const pts = chart.categories.map((_, ci) => {
        const v = Math.max(0, s.values[ci] ?? 0);
        const px = 58 + ci * groupW + groupW / 2;
        const py = plotBottom - (v / maxVal) * plotH;
        return { px, py, v, ci };
      });
      const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.px.toFixed(1)} ${p.py.toFixed(1)}`).join(' ');
      bodyElems.push(`<path d="${pathD}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`);
      pts.forEach((p) => {
        bodyElems.push(`<circle cx="${p.px.toFixed(1)}" cy="${p.py.toFixed(1)}" r="4" fill="${hexCss(theme.surface)}" stroke="${color}" stroke-width="2.2"/>`);
        if (showLineValues) {
          let ly = Math.max(plotTop - 6, p.py - 9);
          const used = placedLabelYs[p.ci];
          if (used.some((uy) => Math.abs(uy - ly) < 18)) {
            const below = Math.min(plotBottom - 4, p.py + 16);
            ly = used.some((uy) => Math.abs(uy - below) < 16) ? Math.max(plotTop - 6, ly - 15) : below;
          }
          used.push(ly);
          bodyElems.push(`<text x="${p.px.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" fill="${hexCss(theme.title)}" font-size="10.5" font-weight="600">${escapeHtml(String(p.v))}</text>`);
        }
      });
    });
    chart.categories.forEach((cat, ci) => {
      const cx = 58 + ci * groupW + groupW / 2;
      bodyElems.push(`<text x="${cx.toFixed(1)}" y="${plotBottom + 20}" text-anchor="middle" fill="${hexCss(theme.muted)}" font-size="11.5">${escapeHtml(cat)}</text>`);
    });
  } else if (chart.type === 'stacked-bar') {
    const barW = Math.max(18, Math.min(58, groupW - 22));
    chart.categories.forEach((cat, ci) => {
      const gx = 58 + ci * groupW;
      const bx = gx + (groupW - barW) / 2;
      let accY = plotBottom;
      let total = 0;
      chart.series.forEach((s, si) => {
        const v = Math.max(0, s.values[ci] ?? 0);
        total += v;
        const h = (v / maxVal) * plotH;
        const by = accY - h;
        const color = hexCss(theme.chartColors[si % theme.chartColors.length]);
        if (h > 0.5) {
          bodyElems.push(`<rect x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${color}"/>`);
        }
        accY = by;
      });
      bodyElems.push(`<text x="${(bx + barW / 2).toFixed(1)}" y="${Math.max(plotTop - 6, accY - 6).toFixed(1)}" text-anchor="middle" fill="${hexCss(theme.title)}" font-size="11" font-weight="700">${escapeHtml(formatChartTick(total))}</text>`);
      bodyElems.push(`<text x="${(gx + groupW / 2).toFixed(1)}" y="${plotBottom + 20}" text-anchor="middle" fill="${hexCss(theme.muted)}" font-size="11.5">${escapeHtml(cat)}</text>`);
    });
  } else {
    const barW = Math.max(12, Math.min(54, (groupW - 18) / chart.series.length));
    const groupSpan = barW * chart.series.length;
    chart.categories.forEach((cat, ci) => {
      const gx = 58 + ci * groupW;
      const startX = gx + (groupW - groupSpan) / 2;
      chart.series.forEach((s, si) => {
        const v = Math.max(0, s.values[ci] ?? 0);
        const h = Math.round((v / maxVal) * plotH);
        const bx = startX + si * barW + 2;
        const bw = Math.max(8, barW - 4);
        const by = plotBottom - h;
        const color = hexCss(theme.chartColors[si % theme.chartColors.length]);
        bodyElems.push(`<rect x="${bx.toFixed(1)}" y="${by}" width="${bw.toFixed(1)}" height="${h}" rx="2.5" fill="${color}"/>`);
        bodyElems.push(`<text x="${(bx + bw / 2).toFixed(1)}" y="${Math.max(plotTop - 6, by - 6)}" text-anchor="middle" fill="${hexCss(theme.title)}" font-size="11" font-weight="600">${escapeHtml(String(v))}</text>`);
      });
      bodyElems.push(`<text x="${(gx + groupW / 2).toFixed(1)}" y="${plotBottom + 20}" text-anchor="middle" fill="${hexCss(theme.muted)}" font-size="11.5">${escapeHtml(cat)}</text>`);
    });
  }

  return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" aria-label="${escapeHtml(chart.title || 'Chart')}">
    ${titleSvg}
    ${gridLines.join('')}
    <line x1="54" y1="${plotBottom}" x2="${width - 18}" y2="${plotBottom}" stroke="${hexCss(theme.border)}" stroke-width="1"/>
    ${bodyElems.join('')}
    ${legendSvg}
  </svg>`;
};

const renderSlideHtml = (slide, deck) => {
  const { theme, style } = deck;
  const topIn = headerTopYFor(slide, style);
  const contentBottomIn = contentBottomYFor(slide);
  const contentHIn = contentBottomIn - topIn;
  const headerStyle = style?.headerStyle || 'bar';
  const coverStyle = style?.coverStyle || 'split';
  const cardStyle = style?.cardStyle || 'outlined';
  const isExec = headerStyle === 'executive';
  const box = (name, xIn, yIn, wIn, hIn, extraStyle, innerHtml) =>
    `<div class="box" data-box="${escapeHtml(name)}" style="left:${inToPx(xIn)}px;top:${inToPx(yIn)}px;width:${inToPx(wIn)}px;height:${inToPx(hIn)}px;${extraStyle}">${innerHtml}</div>`;
  const panelStyle = (baseExtra = '', { accentTop = false, accentLeft = false, accentColor = '', emphasis = false } = {}) => {
    if (theme.huaweiClean) {
      const cleaned = String(baseExtra || '').replace(/background\s*:\s*[^;]+;?/giu, '');
      return `background:#FFFFFF;border:${emphasis ? '1.5px' : '1px'} solid var(--border);border-radius:0px;${cleaned}`;
    }
    const parts = [];
    if (cardStyle === 'flat') parts.push('border:none;');
    else if (cardStyle === 'filled') parts.push('background:var(--surface-alt);');
    const topColor = accentColor ? hexCss(accentColor) : (isExec && cardStyle === 'outlined' ? 'var(--secondary)' : 'var(--accent)');
    if (cardStyle === 'top-accent' || (accentTop && !isExec)) parts.push(`border-top:4px solid ${accentColor ? hexCss(accentColor) : 'var(--accent)'};`);
    else if (isExec && cardStyle === 'outlined' && accentTop) parts.push(`border-top:${accentColor ? '3.5px' : '3px'} solid ${topColor};`);
    const isCalloutStrip = Boolean(accentLeft && /background\s*:\s*var\(--surface-alt\)/u.test(baseExtra));
    if (cardStyle === 'left-accent' || (accentLeft && (!isExec || cardStyle !== 'outlined' || isCalloutStrip))) {
      parts.push(`border-left:5px solid ${accentColor ? hexCss(accentColor) : (isExec && isCalloutStrip ? 'var(--secondary)' : 'var(--accent)')};`);
    }
    if (baseExtra) parts.push(baseExtra);
    return parts.join('');
  };

  const parts = [];
  let slideInlineStyle = '';
  if (slide.layout === 'cover') {
    const cp = coverPaletteOf(theme);
    const coverIsDark = isDarkColor(cp.bg);
    const isExecCover = coverStyle === 'executive';
    const isCleanHw = Boolean(theme.huaweiClean);
    slideInlineStyle = `background:${hexCss(cp.bg)};color:${hexCss(cp.body)};border-top:${coverStyle === 'minimal' || isExecCover ? 'none' : `7px solid ${hexCss(cp.accent)}`};`;
    if (isExecCover && isCleanHw) {
      parts.push(`<div class="cover-exec-rail" style="width:3px;background:${hexCss(cp.accent)};border:none;"></div>`);
      parts.push(`<div style="position:absolute;left:${inToPx(0.88)}px;top:${inToPx(5.36)}px;width:${inToPx(11.42)}px;height:1px;background:${hexCss(cp.border)};"></div>`);
    } else if (isExecCover) {
      const lowerBarColor = coverIsDark ? mixHex(cp.surface, cp.border, 0.45) : (theme.accentSecondary || '262626');
      parts.push(`<div class="cover-exec-rail" style="background:${hexCss(cp.surface)};border-left:1px solid ${hexCss(cp.border)};">
        <div style="position:absolute;right:0;top:0;width:11.5px;height:${inToPx(2.35)}px;background:${hexCss(cp.accent)};"></div>
        <div style="position:absolute;right:0;top:${inToPx(2.35)}px;width:11.5px;bottom:0;background:${hexCss(lowerBarColor)};"></div>
      </div>`);
      parts.push(`<div style="position:absolute;left:${inToPx(0.88)}px;top:${inToPx(5.36)}px;width:${inToPx(11.42)}px;height:1.5px;background:${hexCss(cp.border)};"></div>`);
    } else if (coverStyle === 'band') {
      parts.push(`<div class="cover-decor-band" style="background:${hexCss(cp.surface)};border-left:20px solid ${hexCss(cp.accent)};"></div>`);
    } else if (coverStyle !== 'minimal') {
      const layerFill = mixHex(cp.surface, cp.accent, coverIsDark ? 0.14 : 0.08);
      const softLayer = mixHex(cp.surface, cp.border, coverIsDark ? 0.25 : 0.35);
      parts.push(`<div style="position:absolute;left:${inToPx(9.75)}px;top:${inToPx(0.72)}px;width:${inToPx(3.15)}px;height:${inToPx(6.05)}px;background:${hexCss(layerFill)};border:1px solid ${hexCss(cp.border)};border-radius:var(--radius);">
        <div style="position:absolute;left:44px;top:54px;width:228px;height:211px;background:${hexCss(cp.surface)};border:1px solid ${hexCss(cp.border)};border-top:5px solid ${hexCss(cp.accent)};border-radius:var(--radius);"></div>
        <div style="position:absolute;left:44px;top:300px;width:228px;height:226px;background:${hexCss(softLayer)};border:1px solid ${hexCss(cp.border)};border-left:6px solid ${hexCss(theme.accentSecondary)};border-radius:var(--radius);"></div>
      </div>`);
    }
    const tagsHtml = slide.tags?.length
      ? `<div class="cover-tags">${slide.tags.slice(0, 4).map((tag) => {
        const tBg = isExecCover ? (coverIsDark ? hexCss(mixHex(cp.surface, cp.border, 0.32)) : hexCss(cp.surface)) : hexCss(coverIsDark ? mixHex(cp.bg, cp.accent, 0.22) : theme.accentSoft);
        const tBorder = isExecCover ? hexCss(cp.border) : hexCss(cp.accent);
        const tColor = isExecCover ? (coverIsDark ? '#E2E8F0' : hexCss(theme.body || '333333')) : hexCss(cp.accent);
        return `<span class="cover-tag" style="background:${tBg};border:1px solid ${tBorder};color:${tColor};${isExecCover ? 'font-weight:400;' : ''}">${escapeHtml(tag)}</span>`;
      }).join('')}</div>`
      : '';
    if (isExecCover) {
      const execTitleUnits = visualUnits(slide.title);
      const execTitlePx = execTitleUnits > 22 ? 42 : 50;
      const execRuleTop = execTitleUnits > 22 ? 3.55 : 3.12;
      parts.push(box('cover-main', 0.88, 1.49, 11.42, 3.70, 'border:none;background:transparent;padding:0;', `
        ${slide.kicker ? `<div class="cover-exec-kicker" style="color:${hexCss(coverIsDark ? cp.body : cp.muted)};">${isCleanHw ? '' : `<span class="cover-exec-kicker-bar" style="background:${hexCss(cp.accent)};"></span>`}${escapeHtml(formatKickerText(slide.kicker))}</div>` : ''}
        <h1 class="cover-title" style="color:${hexCss(cp.title)};font-size:${execTitlePx}px;line-height:1.18;">${escapeHtml(slide.title)}</h1>
        <div class="cover-red-rule" style="background:${hexCss(cp.accent)};${isCleanHw ? 'height:2px;width:134px;' : ''}margin:${execRuleTop > 3.3 ? '20px' : '16px'} 0 22px;"></div>
        ${slide.subtitle ? `<p class="cover-sub" style="color:${hexCss(cp.body)};">${escapeHtml(slide.subtitle)}</p>` : ''}
      `));
      if ([slide.author, slide.date].filter(Boolean).length || deck.classification) {
        parts.push(`<div class="cover-meta" style="position:absolute;left:${inToPx(0.88)}px;top:${inToPx(5.52)}px;width:${inToPx(11.42)}px;color:${hexCss(coverIsDark ? cp.body : theme.body)};display:flex;justify-content:space-between;align-items:center;gap:12px;"><span>${escapeHtml([slide.author, slide.date].filter(Boolean).join('  |  '))}</span>${deck.classification ? `<span style="font-weight:700;color:${hexCss(cp.muted)};">${escapeHtml(deck.classification)}</span>` : ''}</div>`);
      }
      if (tagsHtml) {
        parts.push(`<div style="position:absolute;left:${inToPx(0.88)}px;top:${inToPx(6.02)}px;width:${inToPx(11.42)}px;">${tagsHtml.replace('class="cover-tags"', 'class="cover-tags" style="margin-top:0;"')}</div>`);
      }
    } else {
      parts.push(box('cover-main', 1.15, 1.52, 8.2, 4.9, 'border:none;background:transparent;padding:0;', `
        ${slide.kicker ? `<div class="kicker" style="color:${hexCss(cp.accent)};">${escapeHtml(formatKickerText(slide.kicker))}</div>` : ''}
        <h1 class="cover-title" style="color:${hexCss(cp.title)};">${escapeHtml(slide.title)}</h1>
        ${slide.subtitle ? `<p class="cover-sub" style="color:${hexCss(cp.body)};">${escapeHtml(slide.subtitle)}</p>` : ''}
        ${[slide.author, slide.date].filter(Boolean).length || deck.classification
          ? `<div class="cover-meta" style="color:${hexCss(cp.muted)};display:flex;justify-content:space-between;align-items:center;gap:12px;"><span>${escapeHtml([slide.author, slide.date].filter(Boolean).join(' · '))}</span>${deck.classification ? `<span style="font-weight:700;">${escapeHtml(deck.classification)}</span>` : ''}</div>`
          : ''}
        ${tagsHtml}
      `));
    }
  } else if (slide.layout === 'section') {
    const cp = coverPaletteOf(theme);
    const isExecSection = coverStyle === 'executive' || isExec;
    if (isExecSection && theme.huaweiClean) {
      slideInlineStyle = `background:${hexCss(theme.bg)};color:${hexCss(theme.body)};border-top:none;`;
      parts.push(box('section-num', 0.92, 2.18, 1.92, 1.92, 'border:1.5px solid var(--border);background:#FFFFFF;padding:10px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;', `
        ${slide.number ? `<div style="font-size:74px;font-weight:700;line-height:1;color:var(--accent);">${escapeHtml(slide.number)}</div>` : ''}
        ${slide.kicker && slide.kicker !== slide.number ? `<div style="font-size:13px;font-weight:700;color:var(--title);margin-top:8px;">${escapeHtml(formatKickerText(slide.kicker))}</div>` : ''}
      `));
      const chips = slide.tags?.length ? slide.tags : slide.bullets;
      const chipsHtml = chips?.length
        ? `<div class="cover-tags" style="margin-top:24px;">${chips.slice(0, 4).map((c) => `<span class="cover-tag" style="background:#FFFFFF;border:1px solid var(--border);color:var(--title);">${escapeHtml(c)}</span>`).join('')}</div>`
        : '';
      parts.push(box('section-main', 3.36, 2.18, 8.90, 3.30, 'border:none;background:transparent;padding:0;', `
        <h1 class="cover-title" style="font-size:40px;color:${hexCss(theme.slideTitle || theme.accent)};">${escapeHtml(slide.title)}</h1>
        <div style="width:100%;height:1px;background:${hexCss(theme.ruleColor || 'BFBFBF')};margin:16px 0;"></div>
        ${slide.subtitle ? `<p class="cover-sub" style="color:var(--body);">${escapeHtml(slide.subtitle)}</p>` : ''}
        ${chipsHtml}
      `));
    } else if (isExecSection) {
      const anchorBg = theme.tableHeaderBg || theme.accentSecondary || '262626';
      const anchorFg = onColorFor(anchorBg);
      const anchorMuted = anchorFg === 'FFFFFF' ? 'CBD8EB' : theme.muted;
      const anchorLower = mixHex(anchorBg, anchorFg === 'FFFFFF' ? 'FFFFFF' : '000000', 0.08);
      const redAccent = cp.accent;
      slideInlineStyle = `background:${hexCss(theme.bg)};color:${hexCss(theme.body)};border-top:none;`;
      parts.push(`<div style="position:absolute;left:0;top:0;width:${inToPx(3.15)}px;height:100%;background:${hexCss(anchorBg)};border-right:1.5px solid ${hexCss(theme.border)};">
        <div style="position:absolute;left:0;top:${inToPx(5.60)}px;right:0;bottom:0;background:${hexCss(anchorLower)};"></div>
        <div style="position:absolute;right:-4px;top:${inToPx(1.95)}px;width:5.5px;height:${inToPx(3.20)}px;background:${hexCss(redAccent)};"></div>
      </div>`);
      parts.push(box('section-num', 0.42, 2.12, 2.30, 2.25, 'border:none;background:transparent;padding:0;text-align:center;', `
        ${slide.number ? `<div style="font-size:88px;font-weight:700;line-height:1.1;color:${hexCss(anchorFg)};">${escapeHtml(slide.number)}</div>` : ''}
        ${slide.kicker && slide.kicker !== slide.number ? `<div style="font-size:14px;font-weight:700;color:${hexCss(anchorMuted)};margin-top:8px;">${escapeHtml(formatKickerText(slide.kicker))}</div>` : ''}
      `));
      const chips = slide.tags?.length ? slide.tags : slide.bullets;
      const chipTextCol = theme.isDark ? theme.title : (theme.accentSecondary || theme.title);
      const chipsHtml = chips?.length
        ? `<div class="cover-tags" style="margin-top:26px;">${chips.slice(0, 4).map((c) => `<span class="cover-tag" style="background:${hexCss(theme.surfaceAlt)};border:1px solid ${hexCss(theme.border)};color:${hexCss(chipTextCol)};">${escapeHtml(c)}</span>`).join('')}</div>`
        : '';
      parts.push(box('section-main', 3.88, 2.10, 8.50, 3.60, 'border:none;background:transparent;padding:0;', `
        <div style="width:74px;height:5px;background:${hexCss(redAccent)};margin-bottom:18px;"></div>
        <h1 class="cover-title" style="font-size:42px;color:${hexCss(theme.title)};">${escapeHtml(slide.title)}</h1>
        ${slide.subtitle ? `<p class="cover-sub" style="margin-top:14px;color:${hexCss(theme.body)};">${escapeHtml(slide.subtitle)}</p>` : ''}
        ${chipsHtml}
      `));
    } else {
      const coverIsDark = isDarkColor(cp.bg);
      const softBg = mixHex(cp.bg, cp.accent, coverIsDark ? 0.16 : 0.05);
      const railFill = mixHex(cp.surface, cp.border, coverIsDark ? 0.30 : 0.32);
      slideInlineStyle = `background:${hexCss(softBg)};color:${hexCss(cp.body)};border-top:${coverStyle === 'minimal' ? 'none' : `7px solid ${hexCss(cp.accent)}`};`;
      parts.push(`<div style="position:absolute;left:0;top:0;width:${inToPx(3.15)}px;height:100%;background:${hexCss(cp.surface)};border-right:1.5px solid ${hexCss(cp.border)};">
        <div style="position:absolute;left:0;top:${inToPx(2.15)}px;width:10px;height:${inToPx(2.80)}px;background:${hexCss(cp.accent)};"></div>
      </div>`);
      parts.push(box('section-num', 0.45, 2.15, 2.30, 2.25, 'border:none;background:transparent;padding:0;text-align:center;', `
        ${slide.number ? `<div style="font-size:88px;font-weight:700;line-height:1.1;color:${hexCss(cp.accent)};">${escapeHtml(slide.number)}</div>` : ''}
        ${slide.kicker && slide.kicker !== slide.number ? `<div style="font-size:14px;font-weight:700;color:${hexCss(cp.muted)};margin-top:8px;">${escapeHtml(formatKickerText(slide.kicker))}</div>` : ''}
      `));
      const chips = slide.tags?.length ? slide.tags : slide.bullets;
      const chipsHtml = chips?.length
        ? `<div class="cover-tags" style="margin-top:26px;">${chips.slice(0, 4).map((c) => `<span class="cover-tag" style="background:${hexCss(railFill)};border:1px solid ${hexCss(cp.border)};color:${hexCss(cp.title)};">${escapeHtml(c)}</span>`).join('')}</div>`
        : '';
      parts.push(box('section-main', 3.88, 2.10, 8.50, 3.60, 'border:none;background:transparent;padding:0;', `
        <div style="width:74px;height:5px;background:${hexCss(cp.accent)};margin-bottom:18px;"></div>
        <h1 class="cover-title" style="font-size:42px;color:${hexCss(cp.title)};">${escapeHtml(slide.title)}</h1>
        ${slide.subtitle ? `<p class="cover-sub" style="margin-top:14px;color:${hexCss(cp.body)};">${escapeHtml(slide.subtitle)}</p>` : ''}
        ${chipsHtml}
      `));
    }
  } else {
    if (headerStyle === 'band') {
      const bandBg = theme.coverBg || theme.accent;
      const bandFg = onColorFor(bandBg);
      const bandSub = bandFg === 'FFFFFF' ? 'E5E7EB' : '374151';
      const bandH = slide.subtitle ? 1.46 : 1.18;
      slideInlineStyle = 'border-top:none;';
      parts.push(`<div class="header-band" style="height:${inToPx(bandH)}px;background:${hexCss(bandBg)};border-bottom:5px solid var(--accent);"></div>`);
      parts.push(box('header', 0.72, 0.18, 11.8, bandH - 0.24, 'border:none;background:transparent;padding:0;', `
        ${slide.kicker ? `<div class="kicker" style="color:${hexCss(bandFg === 'FFFFFF' ? (theme.coverAccent || 'F8FAFC') : theme.accent)};">${escapeHtml(slide.kicker)}</div>` : ''}
        <h2 class="slide-title" style="color:${hexCss(bandFg)};">${escapeHtml(slide.title)}</h2>
        ${slide.subtitle ? `<p class="slide-sub" style="color:${hexCss(bandSub)};">${escapeHtml(slide.subtitle)}</p>` : ''}
      `));
    } else if (isExec) {
      const isCleanHw = Boolean(theme.huaweiClean);
      slideInlineStyle = 'border-top:none;';
      const headerH = slide.subtitle ? 1.14 : 0.88;
      const ruleY = slide.subtitle ? 1.44 : 1.18;
      const navItems = !slide.appendix ? buildChapterNavItems(deck, slide.activeChapterNumber) : [];
      const navHtml = navItems.length >= 2
        ? `<div class="exec-chapter-nav">${navItems.map((it) => `<span class="exec-chapter-item${it.active ? ' active' : ''}">${escapeHtml(it.text)}</span>`).join('<span class="exec-chapter-sep">·</span>')}</div>`
        : '';
      parts.push(box('header', 0.72, 0.28, 11.88, headerH, 'border:none;background:transparent;padding:0;', `
        ${(slide.kicker || navHtml) ? `<div class="exec-kicker-row">${slide.kicker ? `<div class="exec-kicker">${isCleanHw ? '' : '<span class="exec-kicker-dot"></span>'}${escapeHtml(slide.kicker)}</div>` : '<div></div>'}${navHtml}</div>` : ''}
        <h2 class="slide-title">${escapeHtml(slide.title)}</h2>
        ${slide.subtitle ? `<p class="slide-sub">${escapeHtml(slide.subtitle)}</p>` : ''}
      `));
      if (isCleanHw) {
        parts.push(`<div class="exec-header-rule" style="top:${inToPx(ruleY)}px;background:${hexCss(theme.ruleColor || 'BFBFBF')};"></div>`);
      } else {
        parts.push(`<div class="exec-header-rule" style="top:${inToPx(ruleY)}px;"><span class="exec-header-rule-accent"></span></div>`);
      }
    } else {
      if (headerStyle === 'minimal') slideInlineStyle = 'border-top:none;';
      const headerH = slide.subtitle ? 1.16 : 0.88;
      parts.push(box('header', 0.72, 0.34, 11.68, headerH, 'border:none;background:transparent;padding:0;', `
        ${slide.kicker ? `<div class="kicker">${escapeHtml(slide.kicker)}</div>` : ''}
        <h2 class="slide-title">${escapeHtml(slide.title)}</h2>
        ${slide.subtitle ? `<p class="slide-sub">${escapeHtml(slide.subtitle)}</p>` : ''}
      `));
    }

    const htmlScale = style?.density === 'compact' ? 0.91 : (style?.density === 'airy' ? 1.04 : 1);
    if (slide.layout === 'agenda') {
      const { twoCol, rows, colW, gapX, gapY, cardH, startY } = computeAgendaLayout(slide, topIn, contentBottomIn);
      slide.items.forEach((item, idx) => {
        const col = twoCol ? idx % 2 : 0;
        const row = twoCol ? Math.floor(idx / 2) : idx;
        const displayTitle = stripDuplicateAgendaPrefix(item.title, item.number);
        if (isExec && theme.huaweiClean) {
          const yIn = startY + row * (cardH + gapY);
          const xIn = 0.72 + col * (colW + gapX);
          const numColor = idx === 0 ? 'var(--accent)' : 'var(--title)';
          parts.push(box(`agenda-${idx + 1}`, xIn, yIn, colW, cardH, 'background:#FFFFFF;border:1px solid var(--border);padding:0;display:flex;align-items:stretch;', `
            <div style="flex:none;width:80px;border-right:1px solid var(--border);display:flex;align-items:center;justify-content:center;font-size:${twoCol ? 24 : 28}px;font-weight:700;color:${numColor};">${escapeHtml(item.number)}</div>
            <div style="flex:1;min-width:0;padding:8px 16px;display:flex;align-items:center;gap:12px;">
              <div style="flex:1;min-width:0;"><div class="card-title" style="margin:0;font-size:${twoCol ? 19 : 21}px;">${escapeHtml(displayTitle)}</div>${item.detail ? `<div class="muted-sm" style="margin-top:3px;">${escapeHtml(item.detail)}</div>` : ''}</div>
              ${item.pageRange ? `<span style="flex:none;font-size:13.5px;font-weight:${idx === 0 ? 700 : 400};color:${idx === 0 ? 'var(--accent)' : 'var(--title)'};white-space:nowrap;">${escapeHtml(item.pageRange)}</span>` : ''}
            </div>
          `));
        } else if (isExec) {
          const numColor = idx === 0 ? 'var(--accent)' : (theme.isDark ? 'var(--body)' : '#575756');
          const yIn = startY + row * (cardH + gapY);
          const xIn = 0.72 + col * (colW + gapX);
          parts.push(box(`agenda-${idx + 1}`, xIn, yIn, colW, cardH, 'background:transparent;border:none;padding:4px 8px;display:flex;gap:18px;align-items:center;', `
            <div class="num" style="margin:0;min-width:54px;text-align:left;font-size:${twoCol ? 28 : 32}px;color:${numColor};">${escapeHtml(item.number)}</div>
            <div style="flex:1;min-width:0;"><div class="card-title" style="margin:0;font-size:${twoCol ? 20 : 22}px;">${escapeHtml(displayTitle)}</div>${item.detail ? `<div class="muted-sm" style="margin-top:4px;">${escapeHtml(item.detail)}</div>` : ''}</div>
            ${item.pageRange ? `<span style="flex:none;font-size:14px;font-weight:${idx === 0 ? 700 : 400};color:${idx === 0 ? 'var(--accent)' : 'var(--muted)'};white-space:nowrap;">${escapeHtml(item.pageRange)}</span>` : ''}
          `));
          if (row < rows - 1) {
            parts.push(`<div style="position:absolute;left:${inToPx(xIn)}px;top:${inToPx(yIn + cardH + gapY * 0.5)}px;width:${inToPx(colW)}px;height:1px;background:var(--border);"></div>`);
          }
        } else {
          parts.push(box(`agenda-${idx + 1}`, 0.72 + col * (colW + gapX), startY + row * (cardH + gapY), colW, cardH, panelStyle('display:flex;gap:16px;align-items:center;', { accentLeft: true }), `
            <div class="num" style="margin:0;min-width:44px;text-align:center;color:var(--accent);">${escapeHtml(item.number)}</div>
            <div style="flex:1;min-width:0;"><div class="card-title">${escapeHtml(displayTitle)}</div>${item.detail ? `<div class="muted-sm">${escapeHtml(item.detail)}</div>` : ''}</div>
            ${item.pageRange ? `<span class="mini-pill" style="flex:none;background:var(--surface-alt);border:1px solid var(--border);color:var(--muted);">${escapeHtml(item.pageRange)}</span>` : ''}
          `));
        }
      });
    } else if (slide.layout === 'executive-summary') {
      const hasDecision = Boolean(slide.decision);
      const verdictH = 0.88;
      const decisionH = hasDecision ? 0.66 : 0;
      const gapY = 0.22;
      const pillarsTopY = topIn + verdictH + gapY;
      const pillarsH = contentBottomIn - pillarsTopY - (hasDecision ? decisionH + gapY : 0);
      const isCleanHw = Boolean(theme.huaweiClean);
      const isLightExec = isExec && !theme.isDark;
      const bannerBg = isCleanHw ? 'FFFFFF' : (isLightExec ? theme.surfaceAlt : (isExec ? (theme.tableHeaderBg || theme.accentSecondary) : theme.accentSoft));
      const bannerBorder = isCleanHw ? theme.border : (isLightExec ? theme.border : (isExec ? bannerBg : theme.accent));
      const bannerFg = isLightExec ? theme.title : onColorFor(bannerBg);
      parts.push(box('exec-verdict', 0.72, topIn, 11.88, verdictH,
        isCleanHw
          ? `padding:10px 20px;background:#FFFFFF;border:1px solid var(--border);display:flex;align-items:center;gap:14px;`
          : `padding:10px 20px;background:${hexCss(bannerBg)};border-color:${hexCss(bannerBorder)};border-left:7px solid var(--accent);display:flex;align-items:center;gap:14px;`, `
          <span class="mini-pill" style="${isCleanHw ? 'background:#FFFFFF;border:1px solid var(--accent);color:var(--accent);' : `background:var(--accent);color:${hexCss(onColorFor(theme.accent))};`}padding:5px 12px;font-size:12px;flex:none;">${escapeHtml(slide.verdictLabel)}</span>
          <div style="font-size:18px;font-weight:700;line-height:1.32;color:${hexCss(bannerFg)};">${escapeHtml(slide.verdict)}</div>
        `));
      const pGap = 0.24;
      const pillarW = (11.88 - pGap * (slide.pillars.length - 1)) / slide.pillars.length;
      slide.pillars.forEach((p, idx) => {
        const px = 0.72 + idx * (pillarW + pGap);
        const pTone = p.tone ? resolveDiagramTone(p.tone, theme, idx) : null;
        const accentCol = pTone ? pTone.stroke : (p.emphasis ? theme.accent : theme.accentSecondary);
        if (isCleanHw) {
          parts.push(box(`exec-pillar-${idx + 1}`, px, pillarsTopY, pillarW, pillarsH, panelStyle('padding:0;display:flex;flex-direction:column;', { emphasis: Boolean(p.emphasis) }), `
            <div style="padding:10px 14px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px;background:#FFFFFF;">
              <span class="mini-pill" style="background:#FFFFFF;border:1px solid ${p.emphasis ? 'var(--accent)' : 'var(--border)'};color:${p.emphasis ? 'var(--accent)' : 'var(--title)'};">${escapeHtml(p.badge)}</span>
              ${p.metric ? `<span style="font-size:18px;font-weight:700;color:${p.emphasis ? 'var(--accent)' : 'var(--title)'};">${escapeHtml(p.metric)}</span>` : ''}
            </div>
            <div style="padding:12px 14px;flex:1;display:flex;flex-direction:column;gap:8px;">
              <div class="card-title" style="margin:0;">${escapeHtml(p.title)}</div>
              ${p.detail ? `<p class="muted-sm" style="margin:0;">${renderRichInlineHtml(p.detail, { accentExplicitBold: true })}</p>` : ''}
              ${p.bullets.length ? renderHuaweiFramedBulletsHtml(p.bullets, { accentExplicitBold: true, fontPx: 13.5, compact: p.bullets.length > 3 }) : ''}
            </div>
          `));
        } else {
          parts.push(box(`exec-pillar-${idx + 1}`, px, pillarsTopY, pillarW, pillarsH, panelStyle(isLightExec ? 'background:#FFFFFF;' : '', { accentTop: true, accentColor: accentCol }), `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
              <span class="mini-pill" style="background:${hexCss(pTone ? pTone.fill : theme.surfaceAlt)};color:${hexCss(pTone ? pTone.badge : accentCol)};">${escapeHtml(p.badge)}</span>
              ${p.metric ? `<span style="font-size:19px;font-weight:700;color:${hexCss(p.emphasis ? theme.accent : accentCol)};">${escapeHtml(p.metric)}</span>` : ''}
            </div>
            <div class="card-title" style="margin-bottom:6px;">${escapeHtml(p.title)}</div>
            ${p.detail ? `<p class="muted-sm" style="margin:0 0 8px;">${renderRichInlineHtml(p.detail)}</p>` : ''}
            ${p.bullets.length ? `<ul class="bullets sm">${p.bullets.map((b) => `<li>${renderRichInlineHtml(b, { autoLeadIn: true })}</li>`).join('')}</ul>` : ''}
          `));
        }
      });
      if (hasDecision) {
        const decY = pillarsTopY + pillarsH + gapY;
        parts.push(box('exec-decision', 0.72, decY, 11.88, decisionH,
          panelStyle('background:var(--surface-alt);display:flex;align-items:center;padding:8px 18px;', { accentLeft: true, accentColor: theme.accent }),
          `<div class="body-sm" style="margin:0;color:var(--title);font-weight:600;">${renderRichInlineHtml(slide.decision, { autoLeadIn: true })}</div>`));
      }
    } else if (slide.layout === 'roadmap') {
      const hasCallout = Boolean(slide.callout);
      const calloutH = hasCallout ? 0.64 : 0;
      const gridH = contentHIn - (hasCallout ? calloutH + 0.18 : 0);
      const labelColW = 2.25;
      const phaseCount = slide.phases.length;
      const phaseAreaX = 0.72 + labelColW + 0.12;
      const phaseAreaW = 11.88 - labelColW - 0.12;
      const phaseColW = phaseAreaW / phaseCount;
      const headerH = 0.56;
      const trackCount = slide.tracks.length;
      const trackGap = 0.12;
      const trackAreaTop = topIn + headerH + 0.12;
      const trackH = Math.min(0.96, (gridH - headerH - 0.12 - trackGap * (trackCount - 1)) / trackCount);
      const isLightExecRm = isExec && !theme.isDark;
      const headerBg = isLightExecRm ? 'EFEFEF' : (theme.tableHeaderBg || theme.accentSecondary);
      const headerFg = onColorFor(headerBg);
      const headBorderCss = isLightExecRm ? 'border:1px solid #BFBFBF;' : 'border:none;';
      parts.push(box('rm-head-corner', 0.72, topIn, labelColW, headerH,
        `padding:0 12px;background:${hexCss(headerBg)};${headBorderCss}color:${hexCss(headerFg)};display:flex;align-items:center;font-weight:700;font-size:14px;`,
        '工作流 / 主责'));
      slide.phases.forEach((ph, pIdx) => {
        const cx = phaseAreaX + pIdx * phaseColW;
        const isFocus = pIdx === 0;
        const bg = isExec ? headerBg : (isFocus ? theme.accent : headerBg);
        const fg = onColorFor(bg);
        const focusRule = isExec && isFocus ? 'border-bottom:4px solid var(--accent);' : '';
        parts.push(box(`rm-phase-${pIdx + 1}`, cx + 0.03, topIn, phaseColW - 0.06, headerH,
          `padding:4px 8px;background:${hexCss(bg)};${headBorderCss}${focusRule}color:${hexCss(fg)};display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;`,
          `<div style="font-size:14.5px;font-weight:700;line-height:1.15;">${escapeHtml(ph.label)}</div>${ph.subtitle ? `<div style="font-size:10.5px;opacity:0.86;margin-top:2px;">${escapeHtml(ph.subtitle)}</div>` : ''}`));
      });
      slide.tracks.forEach((track, tIdx) => {
        const ty = trackAreaTop + tIdx * (trackH + trackGap);
        const trTone = resolveDiagramTone(track.tone || (tIdx === 0 ? 'accent' : 'secondary'), theme, tIdx);
        const rowLeftCol = isLightExecRm ? (tIdx === 0 ? theme.accent : theme.accentSecondary) : trTone.stroke;
        parts.push(`<div style="position:absolute;left:${inToPx(0.72)}px;top:${inToPx(ty)}px;width:${inToPx(11.88)}px;height:${inToPx(trackH)}px;background:${isLightExecRm ? '#FFFFFF' : (tIdx % 2 === 0 ? 'var(--surface)' : 'var(--surface-alt)')};border:1px solid var(--border);border-left:5px solid ${hexCss(rowLeftCol)};border-radius:var(--radius);"></div>`);
        parts.push(box(`rm-track-${tIdx + 1}`, 0.84, ty + 0.04, labelColW - 0.16, trackH - 0.08,
          'padding:4px 8px;background:transparent;border:none;display:flex;flex-direction:column;justify-content:center;',
          `<div style="font-size:14.5px;font-weight:700;color:var(--title);line-height:1.2;">${escapeHtml(track.name)}</div>${track.owner ? `<div style="font-size:11px;font-weight:700;color:${isLightExecRm ? 'var(--muted)' : hexCss(trTone.badge)};margin-top:2px;">${escapeHtml(track.owner)}</div>` : ''}`));
        track.items.forEach((item, iIdx) => {
          const itTone = item.tone ? resolveDiagramTone(item.tone, theme, tIdx) : trTone;
          const bx = phaseAreaX + (item.start - 1) * phaseColW + 0.08;
          const bw = (item.end - item.start + 1) * phaseColW - 0.16;
          const barH = Math.min(trackH - 0.18, item.detail ? 0.62 : 0.46);
          const by = ty + (trackH - barH) / 2;
          const useHuaweiBar = isLightExecRm && !item.tone;
          const barBg = useHuaweiBar ? (item.milestone ? theme.accent : '262626') : (item.milestone ? itTone.stroke : itTone.fill);
          const barBorder = useHuaweiBar ? 'none' : `1px solid ${hexCss(itTone.stroke)}`;
          const barFg = useHuaweiBar ? 'FFFFFF' : (item.milestone ? onColorFor(itTone.stroke) : theme.title);
          const barLeft = useHuaweiBar
            ? (!item.milestone ? `border-left:5.5px solid ${hexCss(theme.accent)};` : '')
            : (!item.milestone && isExec ? `border-left:5px solid ${hexCss(itTone.stroke)};` : '');
          parts.push(box(`rm-item-${tIdx + 1}-${iIdx + 1}`, bx, by, bw, barH,
            `padding:4px 10px;background:${hexCss(barBg)};border:${barBorder};${barLeft}display:flex;flex-direction:column;justify-content:center;`,
            `<div style="font-size:12.5px;font-weight:700;color:${hexCss(barFg)};line-height:1.2;">${item.milestone ? '◆ ' : ''}${escapeHtml(item.label)}</div>${item.detail ? `<div style="font-size:10.5px;color:${useHuaweiBar || item.milestone ? hexCss(barFg) : 'var(--muted)'};opacity:${useHuaweiBar || item.milestone ? '0.9' : '1'};margin-top:1px;">${escapeHtml(item.detail)}</div>` : ''}`));
        });
      });
      if (hasCallout) {
        const cbY = topIn + gridH + 0.18;
        parts.push(box('rm-callout', 0.72, cbY, 11.88, calloutH,
          panelStyle('background:var(--surface-alt);display:flex;align-items:center;padding:8px 18px;', { accentLeft: true, accentColor: theme.accent }),
          `<div class="body-sm" style="margin:0;color:var(--title);">${renderRichInlineHtml(slide.callout, { autoLeadIn: true })}</div>`));
      }
    } else if (slide.layout === 'matrix') {
      const hasCallout = Boolean(slide.callout);
      const calloutH = hasCallout ? 0.62 : 0;
      const axisLeftW = 0.82;
      const axisBottomH = 0.38;
      const gridX = 0.72 + axisLeftW;
      const gridW = 11.88 - axisLeftW;
      const gridY = topIn;
      const gridH = contentHIn - axisBottomH - (hasCallout ? calloutH + 0.16 : 0);
      const gapX = 0.22;
      const gapY = 0.20;
      const cellW = (gridW - gapX) / 2;
      const cellH = (gridH - gapY) / 2;
      parts.push(`<div style="position:absolute;left:${inToPx(0.62)}px;top:${inToPx(gridY)}px;width:${inToPx(axisLeftW - 0.04)}px;height:${inToPx(gridH)}px;display:flex;flex-direction:column;justify-content:space-between;align-items:center;text-align:center;border-right:2px solid var(--secondary);padding:4px 4px 4px 0;">
        <span style="font-size:11px;font-weight:700;color:var(--accent);">▲ ${escapeHtml(slide.yAxis.high)}</span>
        <span style="font-size:12px;font-weight:700;color:var(--title);writing-mode:vertical-rl;letter-spacing:0.06em;">${escapeHtml(slide.yAxis.label)}</span>
        <span style="font-size:11px;font-weight:700;color:var(--muted);">${escapeHtml(slide.yAxis.low)}</span>
      </div>`);
      const xAxisY = gridY + gridH + 0.08;
      parts.push(`<div style="position:absolute;left:${inToPx(gridX)}px;top:${inToPx(xAxisY)}px;width:${inToPx(gridW)}px;height:${inToPx(axisBottomH)}px;display:flex;justify-content:space-between;align-items:center;border-top:2px solid var(--secondary);padding-top:4px;">
        <span style="font-size:11px;font-weight:700;color:var(--muted);">${escapeHtml(slide.xAxis.low)}</span>
        <span style="font-size:12.5px;font-weight:700;color:var(--title);">${escapeHtml(slide.xAxis.label)}</span>
        <span style="font-size:11px;font-weight:700;color:var(--accent);">${escapeHtml(slide.xAxis.high)} ▶</span>
      </div>`);
      const defaultQuadTones = ['secondary', 'accent', 'neutral', 'amber'];
      slide.quadrants.forEach((quad, qIdx) => {
        const col = qIdx % 2;
        const row = Math.floor(qIdx / 2);
        const qx = gridX + col * (cellW + gapX);
        const qy = gridY + row * (cellH + gapY);
        const qTone = resolveDiagramTone(quad.tone || defaultQuadTones[qIdx], theme, qIdx);
        const accentCol = quad.emphasis ? theme.accent : qTone.stroke;
        parts.push(box(`matrix-q-${qIdx + 1}`, qx, qy, cellW, cellH,
          panelStyle(quad.emphasis ? `background:${hexCss(qTone.fill)};` : '', { accentTop: true, accentColor: accentCol }), `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
            <div class="card-title" style="margin:0;">${escapeHtml(quad.title)}</div>
            ${quad.badge ? `<span class="mini-pill" style="background:${hexCss(qTone.fill)};border:1px solid ${hexCss(qTone.stroke)};color:${hexCss(qTone.badge)};">${escapeHtml(quad.badge)}</span>` : ''}
          </div>
          ${quad.body ? `<p class="muted-sm" style="margin:0 0 6px;">${renderRichInlineHtml(quad.body)}</p>` : ''}
          ${quad.items.length ? `<ul class="bullets sm">${quad.items.map((it) => `<li>${renderRichInlineHtml(it, { autoLeadIn: true })}</li>`).join('')}</ul>` : ''}
        `));
      });
      if (hasCallout) {
        const cbY = xAxisY + axisBottomH + 0.08;
        parts.push(box('matrix-callout', 0.72, cbY, 11.88, calloutH,
          panelStyle('background:var(--surface-alt);display:flex;align-items:center;padding:8px 18px;', { accentLeft: true, accentColor: theme.accent }),
          `<div class="body-sm" style="margin:0;color:var(--title);">${renderRichInlineHtml(slide.callout, { autoLeadIn: true })}</div>`));
      }
    } else if (slide.layout === 'metrics') {
      if (slide.lead) {
        parts.push(box('metrics-lead', 0.72, topIn, 11.88, 0.52, 'border:none;background:transparent;padding:0;', `<div class="body-md">${renderRichInlineHtml(slide.lead)}</div>`));
      }
      const gap = 0.26;
      const cardW = (11.88 - gap * (slide.metrics.length - 1)) / slide.metrics.length;
      const { cardY, cardH, bulletY, bulletH } = computeMetricsLayout(slide, topIn, contentBottomIn, htmlScale);
      const hasFocalMetric = slide.metrics.some((m) => m.emphasis);
      slide.metrics.forEach((m, idx) => {
        const isCleanHw = Boolean(theme.huaweiClean);
        const tone = m.tone ? resolveDiagramTone(m.tone, theme, idx) : null;
        const isFocal = isExec ? (hasFocalMetric ? Boolean(m.emphasis) : idx === 0) : Boolean(m.emphasis);
        const accentCol = isCleanHw ? (isFocal ? theme.accent : theme.title) : (tone ? tone.stroke : (isFocal ? theme.accent : undefined));
        const valueCol = isCleanHw ? (isFocal ? theme.accent : theme.title) : (accentCol || (isExec ? theme.title : theme.accent));
        const mutedBadge = isExec && !isFocal && !tone;
        const valFontPx = visualUnits(m.value) > 8 ? 30 : (visualUnits(m.value) > 6 ? 34 : 38);
        const deltaArrow = m.trend === 'up' ? '▲ ' : (m.trend === 'down' ? '▼ ' : '');
        const deltaColor = isCleanHw
          ? (isFocal ? 'var(--accent)' : 'var(--title)')
          : (m.trend === 'up' ? hexCss(resolveDiagramTone('success', theme).badge) : (m.trend === 'down' ? hexCss(resolveDiagramTone('danger', theme).badge) : 'var(--secondary)'));
        parts.push(box(`metric-${idx + 1}`, 0.72 + idx * (cardW + gap), cardY, cardW, cardH, panelStyle('', { accentTop: !isCleanHw, emphasis: Boolean(isCleanHw && isFocal), ...(accentCol && !isCleanHw ? { accentColor: accentCol } : {}) }), `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div class="kpi-val" style="margin-bottom:4px;font-size:${valFontPx}px;color:${hexCss(valueCol)};">${escapeHtml(m.value)}</div>
            ${m.badge ? `<span class="mini-pill" style="flex:none;background:${isCleanHw ? '#FFFFFF' : hexCss(tone ? tone.fill : (mutedBadge ? theme.surfaceAlt : theme.accentSoft))};${isCleanHw ? `border:1px solid ${isFocal ? 'var(--accent)' : 'var(--border)'};` : ''}color:${isCleanHw ? (isFocal ? 'var(--accent)' : 'var(--title)') : hexCss(tone ? tone.badge : (mutedBadge ? theme.accentSecondary : theme.accent))};">${escapeHtml(m.badge)}</span>` : ''}
          </div>
          ${m.delta ? `<div style="font-size:13px;font-weight:700;color:${deltaColor};margin-bottom:4px;">${escapeHtml(`${deltaArrow}${m.delta}`)}</div>` : ''}
          <div class="card-title">${escapeHtml(m.label)}</div>
          ${m.detail ? `<div class="muted-sm">${escapeHtml(m.detail)}</div>` : ''}
        `));
      });
      if (slide.bullets.length) {
        parts.push(box('metrics-bullets', 0.72, bulletY, 11.88, bulletH, 'background:var(--surface-alt);display:flex;align-items:center;',
          `<ul class="bullets sm" style="margin:0;">${slide.bullets.map((b) => `<li>${renderRichInlineHtml(b, { autoLeadIn: true })}</li>`).join('')}</ul>`));
      }
    } else if (slide.layout === 'two-column') {
      const { colW, gap, colH, startY } = computeTwoColumnLayout(slide, topIn, contentBottomIn, htmlScale);
      const isCleanHw = Boolean(theme.huaweiClean);
      [slide.left, slide.right].forEach((col, idx) => {
        const colTone = col.tone ? resolveDiagramTone(col.tone, theme, idx) : null;
        const accentCol = colTone ? colTone.stroke : (col.emphasis ? theme.accent : undefined);
        const defaultColAccent = isExec ? theme.accentSecondary : (idx === 0 ? theme.accent : theme.accentSecondary);
        if (isCleanHw) {
          parts.push(box(idx === 0 ? 'left-column' : 'right-column', 0.72 + idx * (colW + gap), startY, colW, colH, panelStyle('padding:0;display:flex;flex-direction:column;', { emphasis: Boolean(col.emphasis) }), `
            <div style="padding:10px 18px;border-bottom:1px solid var(--border);background:#FFFFFF;display:flex;justify-content:space-between;align-items:center;gap:10px;">
              <div style="font-size:${Math.round(18.5 * htmlScale * 10) / 10}px;font-weight:700;color:${col.emphasis ? 'var(--accent)' : 'var(--title)'};">${escapeHtml(col.heading || '')}</div>
              ${col.badge ? `<span class="mini-pill" style="background:#FFFFFF;border:1px solid var(--border);color:var(--title);flex:none;">${escapeHtml(formatKickerText(col.badge))}</span>` : ''}
            </div>
            <div style="padding:14px 18px;flex:1;">
              ${col.bullets.length ? renderHuaweiFramedBulletsHtml(col.bullets, { accentExplicitBold: true, fontPx: Math.round(15 * htmlScale * 10) / 10, compact: col.bullets.length > 4 }) : `<p class="body-md">${renderRichInlineHtml(col.body, { accentExplicitBold: true })}</p>`}
            </div>
          `));
          return;
        }
        const glyph = iconGlyphOf(col.icon, '');
        const headHtml = col.heading
          ? (glyph
            ? `<div class="col-heading" style="display:flex;align-items:center;gap:10px;"><span class="circle-badge" style="background:${hexCss(colTone ? colTone.fill : (isExec && !col.emphasis ? theme.surfaceAlt : theme.accentSoft))};border-color:${hexCss(colTone ? colTone.stroke : (accentCol || defaultColAccent))};color:${hexCss(colTone ? colTone.stroke : (accentCol || defaultColAccent))};">${escapeHtml(glyph)}</span><span>${escapeHtml(col.heading)}</span></div>`
            : `<div class="col-heading">${escapeHtml(col.heading)}</div>`)
          : '';
        parts.push(box(idx === 0 ? 'left-column' : 'right-column', 0.72 + idx * (colW + gap), startY, colW, colH, panelStyle('', { accentTop: true, ...(accentCol ? { accentColor: accentCol } : {}) }), `
          ${col.badge ? `<div class="kicker" style="color:${hexCss(accentCol || defaultColAccent)};">${escapeHtml(formatKickerText(col.badge))}</div>` : ''}
          ${headHtml}
          ${col.bullets.length ? `<ul class="bullets">${col.bullets.map((b) => `<li>${renderRichInlineHtml(b, { autoLeadIn: true })}</li>`).join('')}</ul>` : `<p class="body-md">${renderRichInlineHtml(col.body)}</p>`}
        `));
      });
    } else if (slide.layout === 'comparison') {
      const bands = computeSlidePointBands(slide, topIn, contentBottomIn, htmlScale);
      if (bands.topBand) parts.push(renderPointBandHtml('slide-top-points', bands.topBand, theme, { box, isBottom: false, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
      const cmpTopIn = bands.midTopY;
      const cmpBottomIn = bands.midBottomY;
      const leftTone = resolveDiagramTone(slide.leftTone, theme, 0);
      const rightTone = resolveDiagramTone(slide.rightTone, theme, 1);
      const hasTopic = slide.pairs.some((p) => Boolean(p.topic));
      const topicW = hasTopic ? 1.56 : 0;
      const topicGap = hasTopic ? 0.16 : 0;
      const halfW = (11.88 - topicW - topicGap - 0.24) / 2;
      const leftX = 0.72 + topicW + topicGap;
      const rightX = leftX + halfW + 0.24;
      const headerH = 0.48;
      const isCleanHw = Boolean(theme.huaweiClean);
      const leftFocal = isCleanHw && ['success', 'accent', 'primary'].includes(slide.leftTone);
      const rightFocal = isCleanHw && ['success', 'accent', 'primary'].includes(slide.rightTone);
      if (hasTopic) {
        parts.push(box('cmp-head-topic', 0.72, cmpTopIn, topicW, headerH, `padding:0;background:${isCleanHw ? '#FFFFFF' : 'var(--surface-alt)'};border:${isCleanHw ? '1.2px solid var(--border)' : '1px solid var(--border)'};display:flex;align-items:center;justify-content:center;font-weight:700;font-size:15px;color:${isCleanHw ? 'var(--title)' : 'var(--muted)'};`, '维度'));
      }
      parts.push(box('cmp-head-left', leftX, cmpTopIn, halfW, headerH, `padding:0 14px;background:${isCleanHw ? '#FFFFFF' : hexCss(leftTone.fill)};border:${isCleanHw ? '1.2px solid var(--border)' : `1px solid ${hexCss(leftTone.stroke)}`};display:flex;align-items:center;gap:10px;`,
        `<span class="circle-badge solid" style="background:${isCleanHw ? '#FFFFFF' : hexCss(leftTone.stroke)};${isCleanHw ? `border:1px solid ${leftFocal ? 'var(--accent)' : 'var(--border)'};` : ''}color:${isCleanHw ? (leftFocal ? 'var(--accent)' : 'var(--title)') : hexCss(onColorFor(leftTone.stroke))};">${escapeHtml(slide.leftMark)}</span><span style="font-size:17px;font-weight:700;color:${leftFocal ? 'var(--accent)' : 'var(--title)'};">${escapeHtml(slide.leftHeading)}</span>`));
      parts.push(box('cmp-head-right', rightX, cmpTopIn, halfW, headerH, `padding:0 14px;background:${isCleanHw ? '#FFFFFF' : hexCss(rightTone.fill)};border:${isCleanHw ? '1.2px solid var(--border)' : `1px solid ${hexCss(rightTone.stroke)}`};display:flex;align-items:center;gap:10px;`,
        `<span class="circle-badge solid" style="background:${isCleanHw ? '#FFFFFF' : hexCss(rightTone.stroke)};${isCleanHw ? `border:1px solid ${rightFocal ? 'var(--accent)' : 'var(--border)'};` : ''}color:${isCleanHw ? (rightFocal ? 'var(--accent)' : 'var(--title)') : hexCss(onColorFor(rightTone.stroke))};">${escapeHtml(slide.rightMark)}</span><span style="font-size:17px;font-weight:700;color:${rightFocal ? 'var(--accent)' : 'var(--title)'};">${escapeHtml(slide.rightHeading)}</span>`));
      const rowsTopY = cmpTopIn + headerH + 0.16;
      const rowGap = slide.pairs.length >= 5 ? 0.12 : 0.16;
      const availRowsH = cmpBottomIn - rowsTopY;
      const rowH = Math.min(1.18, (availRowsH - rowGap * (slide.pairs.length - 1)) / slide.pairs.length);
      const totalRowsH = rowH * slide.pairs.length + rowGap * (slide.pairs.length - 1);
      const startY = rowsTopY + Math.max(0, (availRowsH - totalRowsH) * 0.22);
      slide.pairs.forEach((pair, idx) => {
        const y = startY + idx * (rowH + rowGap);
        if (hasTopic) {
          parts.push(box(`cmp-topic-${idx + 1}`, 0.72, y, topicW, rowH, `padding:6px 10px;background:${isCleanHw ? '#FFFFFF' : 'var(--surface-alt)'};display:flex;align-items:center;justify-content:center;text-align:center;font-weight:700;font-size:15.5px;color:var(--title);`, escapeHtml(pair.topic || `0${idx + 1}`)));
        }
        const renderCell = (name, x, text, detail, tone, mark, focal) => {
          const content = detail
            ? `<div><div style="font-size:16px;font-weight:700;color:var(--title);line-height:1.3;">${renderRichInlineHtml(text, { accentExplicitBold: isCleanHw })}</div><div class="muted-sm" style="margin-top:3px;">${renderRichInlineHtml(detail, { accentExplicitBold: isCleanHw })}</div></div>`
            : `<div style="font-size:16px;line-height:1.36;color:var(--body);">${renderRichInlineHtml(text, { accentExplicitBold: isCleanHw })}</div>`;
          const cellBorder = isCleanHw ? 'background:#FFFFFF;border:1px solid var(--border);' : `border-left:5px solid ${hexCss(tone.stroke)};`;
          const badgeStyle = isCleanHw
            ? `background:#FFFFFF;border-color:${focal ? 'var(--accent)' : 'var(--border)'};color:${focal ? 'var(--accent)' : 'var(--title)'};`
            : `background:${hexCss(tone.fill)};border-color:${hexCss(tone.stroke)};color:${hexCss(tone.stroke)};`;
          parts.push(box(name, x, y, halfW, rowH, `padding:8px 14px 8px 16px;${cellBorder}display:flex;align-items:center;gap:12px;`,
            `<span class="circle-badge sm" style="${badgeStyle}">${escapeHtml(mark)}</span>${content}`));
        };
        renderCell(`cmp-left-${idx + 1}`, leftX, pair.left, pair.leftDetail, leftTone, slide.leftMark, leftFocal);
        renderCell(`cmp-right-${idx + 1}`, rightX, pair.right, pair.rightDetail, rightTone, slide.rightMark, rightFocal);
      });
      if (bands.bottomBand) parts.push(renderPointBandHtml('slide-bottom-points', bands.bottomBand, theme, { box, isBottom: true, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
    } else if (slide.layout === 'cards') {
      const { cols, gapX, gapY, cardW, cardH, startY } = computeCardsLayout(slide, topIn, contentBottomIn, htmlScale);
      const hasFocalCard = slide.cards.some((c) => c.emphasis);
      const isCleanHw = Boolean(theme.huaweiClean);
      slide.cards.forEach((card, idx) => {
        const cardTone = card.tone ? resolveDiagramTone(card.tone, theme, idx) : null;
        const accentCol = cardTone ? cardTone.stroke : (card.emphasis ? theme.accent : undefined);
        const mutedExecBadge = isExec && !card.emphasis && !cardTone;
        const glyph = iconGlyphOf(card.icon, '');
        const pillText = glyph ? `${glyph}${card.badge ? ` ${card.badge}` : ''}` : formatKickerText(card.badge);
        if (isCleanHw) {
          parts.push(box(`card-${idx + 1}`, 0.72 + (idx % cols) * (cardW + gapX), startY + Math.floor(idx / cols) * (cardH + gapY), cardW, cardH, panelStyle('padding:0;display:flex;flex-direction:column;', { emphasis: Boolean(card.emphasis) }), `
            <div style="padding:9px 14px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px;background:#FFFFFF;">
              ${card.title ? `<div class="card-title" style="margin:0;color:${card.emphasis ? 'var(--accent)' : 'var(--title)'};">${escapeHtml(card.title)}</div>` : '<div></div>'}
              ${pillText ? `<span class="mini-pill" style="background:#FFFFFF;border:1px solid ${card.emphasis ? 'var(--accent)' : 'var(--border)'};color:${card.emphasis ? 'var(--accent)' : 'var(--title)'};flex:none;">${escapeHtml(pillText)}</span>` : ''}
            </div>
            <div style="padding:12px 14px;flex:1;display:flex;flex-direction:column;gap:8px;">
              ${card.body ? `<p class="body-sm" style="margin:0;">${renderRichInlineHtml(card.body, { accentExplicitBold: true })}</p>` : ''}
              ${card.bullets.length ? renderHuaweiFramedBulletsHtml(card.bullets, { accentExplicitBold: true, fontPx: 13.5, compact: card.bullets.length > 3 || slide.cards.length >= 4 }) : ''}
              ${card.tag ? `<div style="margin-top:auto;padding-top:4px;"><span class="tag-chip" style="background:#FFFFFF;border-color:#BFBFBF;color:var(--title);">${escapeHtml(card.tag)}</span></div>` : ''}
            </div>
          `));
          return;
        }
        parts.push(box(`card-${idx + 1}`, 0.72 + (idx % cols) * (cardW + gapX), startY + Math.floor(idx / cols) * (cardH + gapY), cardW, cardH, panelStyle('display:flex;flex-direction:column;', { accentTop: true, ...(accentCol ? { accentColor: accentCol } : {}) }), `
          ${pillText ? `<div style="margin-bottom:8px;"><span class="mini-pill" style="background:${hexCss(cardTone ? cardTone.fill : (mutedExecBadge ? theme.surfaceAlt : theme.accentSoft))};color:${hexCss(cardTone ? cardTone.badge : (mutedExecBadge ? theme.accentSecondary : (accentCol || theme.accent)))};">${escapeHtml(pillText)}</span></div>` : ''}
          ${card.title ? `<div class="card-title">${escapeHtml(card.title)}</div>` : ''}
          ${card.body ? `<p class="body-sm">${renderRichInlineHtml(card.body)}</p>` : ''}
          ${card.bullets.length ? `<ul class="bullets sm">${card.bullets.map((b) => `<li>${renderRichInlineHtml(b, { autoLeadIn: true })}</li>`).join('')}</ul>` : ''}
          ${card.tag ? `<div style="margin-top:auto;padding-top:6px;"><span class="tag-chip">${escapeHtml(card.tag)}</span></div>` : ''}
        `));
      });
    } else if (slide.layout === 'qa-grid') {
      const count = slide.items.length;
      const cols = count >= 5 ? 3 : 2;
      const rows = Math.ceil(count / cols);
      const gapX = 0.26;
      const gapY = 0.24;
      const cardW = (11.88 - gapX * (cols - 1)) / cols;
      const cardH = Math.min(2.45, (contentHIn - gapY * (rows - 1)) / rows);
      const totalGridH = cardH * rows + gapY * (rows - 1);
      const gridTopY = topIn + Math.max(0, (contentHIn - totalGridH) * 0.25);
      slide.items.forEach((item, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const tone = resolveDiagramTone(item.tone || (isExec ? (idx === 0 ? 'accent' : 'primary') : 'accent'), theme, idx);
        parts.push(box(`qa-${idx + 1}`, 0.72 + col * (cardW + gapX), gridTopY + row * (cardH + gapY), cardW, cardH, 'padding:0;display:flex;flex-direction:column;', `
          <div style="background:var(--surface-alt);border-bottom:1px solid var(--border);padding:10px 14px;display:flex;align-items:center;gap:10px;min-height:58px;">
            <span class="mini-pill" style="background:${hexCss(tone.stroke)};color:${hexCss(onColorFor(tone.stroke))};flex:none;">${escapeHtml(item.badge)}</span>
            <span style="font-size:${cols === 3 ? 15 : 16.5}px;font-weight:700;color:var(--title);line-height:1.28;">${escapeHtml(item.question)}</span>
          </div>
          <div style="padding:12px 14px;flex:1;display:flex;flex-direction:column;justify-content:space-between;">
            <div style="font-size:${cols === 3 ? 14 : 15.5}px;line-height:1.42;color:var(--body);">${renderRichInlineHtml(item.answer)}</div>
            ${item.tag ? `<div style="margin-top:8px;font-size:11.5px;font-weight:700;color:${hexCss(tone.badge)};">${escapeHtml(item.tag)}</div>` : ''}
          </div>
        `));
      });
    } else if (slide.layout === 'flow') {
      const count = slide.steps.length;
      const { arrowW, stepW, stepH, stepY, calloutY, calloutH } = computeFlowLayout(slide, topIn, contentBottomIn, style, htmlScale);
      slide.steps.forEach((step, idx) => {
        const xIn = 0.72 + idx * (stepW + arrowW);
        if (isExec && theme.huaweiClean) {
          const stepColorVar = step.emphasis ? 'var(--accent)' : 'var(--title)';
          parts.push(box(`step-${idx + 1}`, xIn, stepY, stepW, stepH, 'padding:0;background:#FFFFFF;border:1px solid var(--border);display:flex;flex-direction:column;', `
            <div style="background:#FFFFFF;border-bottom:1px solid var(--border);padding:10px 14px;font-size:16px;font-weight:700;color:${stepColorVar};">${escapeHtml(step.label)}</div>
            <div style="padding:12px 14px;flex:1;">
              <div class="card-title">${escapeHtml(step.title)}</div>
              ${step.detail ? `<p class="body-sm">${renderRichInlineHtml(step.detail, { autoLeadIn: false, accentExplicitBold: true })}</p>` : ''}
            </div>
          `));
        } else if (isExec) {
          const stepColorVar = step.emphasis ? 'var(--accent)' : 'var(--secondary)';
          parts.push(box(`step-${idx + 1}`, xIn, stepY, stepW, stepH, `padding:0;border-top:3px solid ${stepColorVar};`, `
            <div style="background:var(--surface-alt);border-bottom:1px solid var(--border);padding:12px 16px;font-size:17px;font-weight:700;color:${stepColorVar};">${escapeHtml(step.label)}</div>
            <div style="padding:14px 16px;">
              <div class="card-title">${escapeHtml(step.title)}</div>
              ${step.detail ? `<p class="body-sm">${escapeHtml(step.detail)}</p>` : ''}
            </div>
          `));
        } else {
          parts.push(box(`step-${idx + 1}`, xIn, stepY, stepW, stepH, panelStyle('', { accentTop: true }), `
            <div class="num">${escapeHtml(step.label)}</div>
            <div class="card-title">${escapeHtml(step.title)}</div>
            ${step.detail ? `<p class="body-sm">${escapeHtml(step.detail)}</p>` : ''}
          `));
        }
        if (idx < count - 1) {
          parts.push(`<div style="position:absolute;left:${inToPx(xIn + stepW + (arrowW - 0.26) / 2)}px;top:${inToPx(stepY + stepH / 2 - 0.13)}px;width:25px;height:25px;border-radius:${style?.cornerStyle === 'sharp' ? '0px' : '50%'};background:var(--surface-alt);border:1px solid var(--border);color:${isExec ? 'var(--secondary)' : 'var(--accent)'};display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;">→</div>`);
        }
      });
      if (slide.callout) {
        parts.push(box('flow-callout', 0.72, calloutY, 11.88, calloutH, panelStyle('background:var(--surface-alt);display:flex;align-items:center;padding:10px 18px;', { accentLeft: true }), `<div class="body-md" style="margin:0;color:var(--title);">${escapeHtml(slide.callout)}</div>`));
      }
    } else if (slide.layout === 'architecture') {
      const bands = computeSlidePointBands(slide, topIn, contentBottomIn, htmlScale);
      if (bands.topBand) parts.push(renderPointBandHtml('slide-top-points', bands.topBand, theme, { box, isBottom: false, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
      parts.push(renderArchitectureHtml(slide, deck, bands.midTopY, bands.midH, { inToPx, box }));
      if (bands.bottomBand) parts.push(renderPointBandHtml('slide-bottom-points', bands.bottomBand, theme, { box, isBottom: true, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
    } else if (slide.layout === 'topology') {
      const bands = computeSlidePointBands(slide, topIn, contentBottomIn, htmlScale);
      if (bands.topBand) parts.push(renderPointBandHtml('slide-top-points', bands.topBand, theme, { box, isBottom: false, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
      parts.push(renderTopologyHtml(slide, deck, bands.midTopY, bands.midH, { inToPx, box }));
      if (bands.bottomBand) parts.push(renderPointBandHtml('slide-bottom-points', bands.bottomBand, theme, { box, isBottom: true, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
    } else if (slide.layout === 'flowchart') {
      const bands = computeSlidePointBands(slide, topIn, contentBottomIn, htmlScale);
      if (bands.topBand) parts.push(renderPointBandHtml('slide-top-points', bands.topBand, theme, { box, isBottom: false, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
      parts.push(renderFlowchartHtml(slide, deck, bands.midTopY, bands.midH, { inToPx, box }));
      if (bands.bottomBand) parts.push(renderPointBandHtml('slide-bottom-points', bands.bottomBand, theme, { box, isBottom: true, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
    } else if (slide.layout === 'sequence') {
      const bands = computeSlidePointBands(slide, topIn, contentBottomIn, htmlScale);
      if (bands.topBand) parts.push(renderPointBandHtml('slide-top-points', bands.topBand, theme, { box, isBottom: false, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
      parts.push(renderSequenceHtml(slide, deck, bands.midTopY, bands.midH, { inToPx, box }));
      if (bands.bottomBand) parts.push(renderPointBandHtml('slide-bottom-points', bands.bottomBand, theme, { box, isBottom: true, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
    } else if (slide.layout === 'freeform') {
      const bands = computeSlidePointBands(slide, topIn, contentBottomIn, htmlScale);
      if (bands.topBand) parts.push(renderPointBandHtml('slide-top-points', bands.topBand, theme, { box, isBottom: false, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
      parts.push(renderFreeformHtml(slide, deck, bands.midTopY, bands.midH, { inToPx, box }));
      if (bands.bottomBand) parts.push(renderPointBandHtml('slide-bottom-points', bands.bottomBand, theme, { box, isBottom: true, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
    } else if (slide.layout === 'diagram') {
      const isCleanHwDiag = Boolean(theme.huaweiClean);
      const bands = computeSlidePointBands(slide, topIn, contentBottomIn, htmlScale);
      if (bands.topBand) parts.push(renderPointBandHtml('slide-top-points', bands.topBand, theme, { box, isBottom: false, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
      const diagTopIn = bands.midTopY;
      const diagHIn = bands.midH;
      const hasRight = slide.bullets.length > 0 || Boolean(slide.callout);
      const diagW = hasRight ? 7.65 : 11.88;
      const captionH = slide.caption ? 0.34 : 0;
      const frameH = diagHIn - captionH;
      parts.push(box('diagram-svg', 0.72, diagTopIn, diagW, frameH, isCleanHwDiag ? 'border:none;background:transparent;padding:0;' : panelStyle('padding:12px;'), `<div class="diagram-svg-frame">${slide.svg}</div>`));
      if (slide.caption) {
        parts.push(box('diagram-caption', 0.72, diagTopIn + frameH + 0.04, diagW, 0.28, 'border:none;background:transparent;padding:0;text-align:center;', `<div class="muted-sm">${escapeHtml(slide.caption)}</div>`));
      }
      if (hasRight) {
        const rightX = 0.72 + diagW + 0.33;
        const rightW = 11.88 - diagW - 0.33;
        parts.push(box('diagram-insights', rightX, diagTopIn, rightW, diagHIn, isCleanHwDiag ? 'border:none;background:transparent;padding:8px 0;display:flex;flex-direction:column;justify-content:space-between;' : panelStyle('display:flex;flex-direction:column;justify-content:space-between;', { accentTop: true }), `
          <div>${slide.bullets.length ? `<ul class="bullets sm">${slide.bullets.map((b) => `<li>${renderRichInlineHtml(b, { autoLeadIn: true, accentExplicitBold: isCleanHwDiag })}</li>`).join('')}</ul>` : ''}</div>
          ${slide.callout ? `<div class="callout-pill"${isCleanHwDiag ? ' style="border:none;border-top:1px solid var(--border);padding:8px 0 0;background:transparent;"' : ''}>${escapeHtml(slide.callout)}</div>` : ''}
        `));
      }
      if (bands.bottomBand) parts.push(renderPointBandHtml('slide-bottom-points', bands.bottomBand, theme, { box, isBottom: true, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
    } else if (slide.layout === 'table') {
      const bands = computeSlidePointBands(slide, topIn, contentBottomIn, htmlScale);
      if (bands.topBand) parts.push(renderPointBandHtml('slide-top-points', bands.topBand, theme, { box, isBottom: false, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
      const tblTopIn = bands.midTopY;
      const tblBottomIn = bands.midBottomY;
      const tblHIn = bands.midH;
      const tableStyle = resolveTableStyle(slide.tableStyle, style?.tableStyle, style);
      const isClean = tableStyle === 'clean';
      const hasMultiLine = slide.rows.some((r) => r.some((cell) => String(cell).includes('\n') || String(cell).length > 48));
      const totalLineEst = slide.rows.reduce((sum, r) => sum + Math.max(1, ...r.map((cell) => String(cell).split('\n').length)), 0);
      const denseTable = slide.rows.length >= 9 || totalLineEst >= 14;
      const cellFontPx = denseTable ? 12 : (hasMultiLine ? 12.8 : Math.round(15.5 * htmlScale * 10) / 10);
      const cellPadCss = denseTable ? '5px 8px' : (hasMultiLine ? '6px 10px' : '9px 12px');
      const tableBoxH = slide.summary ? tblHIn - 0.94 : tblHIn;
      const centeredCols = slide.columns.map((_, ci) => (
        ci > 0 && slide.rows.length > 0 && slide.rows.every((r) => !String(r[ci] ?? '').includes('\n') && visualUnits(r[ci] ?? '') <= 6)
      ));
      const colGroupHtml = Array.isArray(slide.colWidths)
        ? `<colgroup>${slide.colWidths.map((ratio) => `<col style="width:${(ratio * 100).toFixed(1)}%;">`).join('')}</colgroup>`
        : '';
      const isCleanHw = Boolean(theme.huaweiClean);
      const headBg = isClean ? (theme.isDark ? '#1E293B' : (isCleanHw ? '#F5F5F5' : '#EFEFEF')) : 'var(--table-head-bg)';
      const headFg = isClean ? (isCleanHw && !theme.isDark ? '#191919' : hexCss(onColorFor(theme.isDark ? '1E293B' : 'EFEFEF'))) : hexCss(onColorFor(theme.tableHeaderBg || theme.accent));
      const headBorder = isClean ? `border:1px solid ${theme.isDark ? 'var(--border)' : (isCleanHw ? '#191919' : '#BFBFBF')};` : '';
      parts.push(box('table', 0.72, tblTopIn, 11.88, tableBoxH, 'padding:0;overflow:hidden;border:none;background:transparent;', `
        <table class="data-table${isClean ? ' clean' : ''}" style="border:1px solid var(--border);background:${(isClean || isExec) && !theme.isDark ? '#FFFFFF' : 'var(--surface)'};font-size:${cellFontPx}px;">
          ${colGroupHtml}
          <thead><tr>${slide.columns.map((c, ci) => {
            const thStyles = [];
            if (isClean) thStyles.push(`background:${headBg};color:${headFg};${headBorder}`);
            if (denseTable || hasMultiLine) thStyles.push(`padding:${cellPadCss};`);
            if (centeredCols[ci]) thStyles.push('text-align:center;');
            return `<th${thStyles.length > 0 ? ` style="${thStyles.join('')}"` : ''}>${escapeHtml(c)}</th>`;
          }).join('')}</tr></thead>
          <tbody>${slide.rows.map((r) => `<tr>${r.map((cell, ci) => {
            const styles = [];
            if (denseTable || hasMultiLine) styles.push(`padding:${cellPadCss};`);
            if (hasMultiLine) styles.push('vertical-align:top;');
            if ((isExec || isClean) && ci === 0) styles.push('font-weight:700;color:var(--title);');
            if (isClean && ci === 0) styles.push(`background:${theme.isDark ? 'var(--surface-alt)' : (isCleanHw ? '#FFFFFF' : '#F5F7FA')};`);
            if (centeredCols[ci]) styles.push('text-align:center;');
            return `<td${styles.length > 0 ? ` style="${styles.join('')}"` : ''}>${renderRichTableCellHtml(cell, { accentExplicitBold: isCleanHw })}</td>`;
          }).join('')}</tr>`).join('')}</tbody>
        </table>
      `));
      if (slide.summary) {
        const estSumTop = Math.min(tblBottomIn - 0.74, tblTopIn + tableBoxH + 0.14);
        const sumH = Math.min(0.80, Math.max(0.54, tblBottomIn - 0.04 - estSumTop));
        const tintBg = isCleanHw ? 'transparent' : (isExec && !theme.isDark ? hexCss(mixHex('FFFFFF', theme.accent, 0.045)) : 'var(--surface-alt)');
        const sumStyle = isCleanHw
          ? 'border:none;border-top:1px solid var(--rule);background:transparent;display:flex;align-items:center;padding:6px 0 0;'
          : panelStyle(`background:${tintBg};display:flex;align-items:center;padding:6px 16px;`, { accentLeft: true, accentColor: theme.accent });
        parts.push(box('table-summary', 0.72, estSumTop, 11.88, sumH, sumStyle, `<div class="body-sm" style="margin:0;color:var(--title);font-size:14px;">${renderRichInlineHtml(slide.summary, { autoLeadIn: true, accentLeadIn: isExec, accentExplicitBold: isCleanHw })}</div>`));
      }
      if (bands.bottomBand) parts.push(renderPointBandHtml('slide-bottom-points', bands.bottomBand, theme, { box, isBottom: true, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
    } else if (slide.layout === 'chart') {
      const isCleanHwChart = Boolean(theme.huaweiClean);
      const bands = computeSlidePointBands(slide, topIn, contentBottomIn, htmlScale);
      if (bands.topBand) parts.push(renderPointBandHtml('slide-top-points', bands.topBand, theme, { box, isBottom: false, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
      const chTopIn = bands.midTopY;
      const chHIn = bands.midH;
      const hasRight = slide.bullets.length > 0 || Boolean(slide.callout);
      const chartW = hasRight ? 7.35 : 11.88;
      parts.push(box('chart', 0.72, chTopIn, chartW, chHIn, isCleanHwChart ? 'border:none;background:transparent;padding:4px 0;' : panelStyle('padding:12px;'), renderSvgChart(slide.chart, theme)));
      if (hasRight) {
        const rightX = 0.72 + chartW + 0.33;
        const rightW = 11.88 - chartW - 0.33;
        parts.push(box('chart-insights', rightX, chTopIn, rightW, chHIn, isCleanHwChart ? 'border:none;background:transparent;padding:8px 0;display:flex;flex-direction:column;justify-content:space-between;' : panelStyle('display:flex;flex-direction:column;justify-content:space-between;', { accentTop: true }), `
          <div>${slide.bullets.length ? `<ul class="bullets sm">${slide.bullets.map((b) => `<li>${renderRichInlineHtml(b, { autoLeadIn: true, accentExplicitBold: isCleanHwChart })}</li>`).join('')}</ul>` : ''}</div>
          ${slide.callout ? `<div class="callout-pill"${isCleanHwChart ? ' style="border:none;border-top:1px solid var(--border);padding:8px 0 0;background:transparent;"' : ''}>${escapeHtml(slide.callout)}</div>` : ''}
        `));
      }
      if (bands.bottomBand) parts.push(renderPointBandHtml('slide-bottom-points', bands.bottomBand, theme, { box, isBottom: true, fontPx: Math.round(13.8 * htmlScale * 10) / 10 }));
    } else if (slide.layout === 'composite') {
      const gridLayout = computeCompositeGridLayout(slide, topIn, contentBottomIn);
      const zoneHeaderHtml = (z, accentCol) => {
        if (!z.title && !z.badge) return '';
        const zTone = z.tone ? resolveDiagramTone(z.tone, theme, 0) : null;
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:6px;margin-bottom:8px;border-bottom:1px solid var(--border);flex:none;">
          <div style="font-size:15px;font-weight:700;color:var(--title);line-height:1.25;">${escapeHtml(z.title || '')}</div>
          ${z.badge ? `<span class="mini-pill" style="background:${hexCss(zTone ? zTone.fill : theme.surfaceAlt)};color:${hexCss(zTone ? zTone.badge : accentCol)};border:1px solid var(--border);font-size:11px;padding:2px 8px;flex:none;">${escapeHtml(z.badge)}</span>` : ''}
        </div>`;
      };
      for (const pz of gridLayout.placedZones) {
        const { zone: z, x, y, w, h } = pz;
        const zTone = z.tone ? resolveDiagramTone(z.tone, theme, pz.index) : null;
        const accentCol = zTone ? zTone.stroke : (z.emphasis ? theme.accent : theme.accentSecondary);
        if (z.kind === 'kpi-strip') {
          const isCleanHw = Boolean(theme.huaweiClean);
          const isVertical = w < h * 1.35 && z.metrics.length > 1;
          const anyEmph = z.metrics.some((m) => m.emphasis);
          const cardsHtml = z.metrics.map((m, mi) => {
            const isFocal = m.emphasis || (!anyEmph && mi === 0);
            const mTone = m.tone ? resolveDiagramTone(m.tone, theme, mi) : null;
            const topCol = mTone ? mTone.stroke : (isFocal ? theme.accent : theme.accentSecondary);
            const valCol = isCleanHw ? (isFocal ? theme.accent : theme.title) : (mTone ? mTone.badge : (isFocal ? theme.accent : theme.title));
            const deltaCol = isCleanHw ? (isFocal ? '#C7000B' : '#191919') : (m.trend === 'up' ? '#0F766E' : (m.trend === 'down' ? '#C7000B' : hexCss(theme.accentSecondary)));
            const cardBorderCss = isCleanHw
              ? `border:${isFocal ? '1.5px' : '1px'} solid var(--border);`
              : `border:1px solid var(--border);border-top:4px solid ${hexCss(topCol)};`;
            return `<div style="flex:1;min-width:0;background:#FFFFFF;${cardBorderCss}border-radius:${cornerRadiusPx(style)}px;padding:10px 14px;display:flex;flex-direction:column;justify-content:center;gap:2px;">
              <div style="display:flex;align-items:baseline;justify-content:space-between;gap:6px;">
                <span style="font-size:${h < 1.15 ? 24 : 28}px;font-weight:700;line-height:1.1;color:${hexCss(valCol)};">${escapeHtml(m.value)}</span>
                ${m.delta ? `<span style="font-size:11px;font-weight:700;color:${deltaCol};background:${isCleanHw ? '#FFFFFF' : 'var(--surface-alt)'};border:1px solid ${isCleanHw && isFocal ? 'var(--accent)' : 'var(--border)'};border-radius:var(--pill-radius);padding:1px 7px;white-space:nowrap;">${escapeHtml(m.delta)}</span>` : ''}
              </div>
              <div style="font-size:13px;font-weight:700;color:var(--title);line-height:1.25;">${escapeHtml(m.label)}</div>
              ${m.detail && h >= 1.1 ? `<div style="font-size:11.5px;color:var(--muted);line-height:1.25;">${escapeHtml(m.detail)}</div>` : ''}
            </div>`;
          }).join('');
          parts.push(box(`composite-${z.id}`, x, y, w, h, 'border:none;background:transparent;padding:0;display:flex;flex-direction:column;gap:6px;', `
            ${z.title ? `<div style="font-size:13px;font-weight:700;color:var(--muted);">${escapeHtml(z.title)}</div>` : ''}
            <div style="flex:1;display:flex;flex-direction:${isVertical ? 'column' : 'row'};gap:12px;min-height:0;">${cardsHtml}</div>
          `));
        } else if (z.kind === 'callout') {
          const isCleanHw = Boolean(theme.huaweiClean);
          if (isCleanHw) {
            const calloutText = z.title && z.body && z.title !== z.body ? `**${z.title}**：${z.body}` : (z.body || z.title);
            parts.push(box(`composite-${z.id}`, x, y, w, h,
              'padding:6px 0 0;background:transparent;border:none;border-top:1px solid var(--rule);display:flex;align-items:center;gap:10px;', `
              ${z.badge ? `<span style="font-size:12.5px;font-weight:700;color:${z.emphasis ? 'var(--accent)' : 'var(--title)'};flex:none;">${escapeHtml(z.badge)}</span>` : ''}
              <div style="font-size:14px;line-height:1.35;color:var(--title);">${renderRichInlineHtml(calloutText, { autoLeadIn: true, accentExplicitBold: true })}</div>
            `));
          } else {
            const isDarkBanner = isExec && z.emphasis;
            const bgFill = isDarkBanner ? (theme.tableHeaderBg || theme.accentSecondary) : (zTone ? zTone.fill : theme.surfaceAlt);
            const fgColor = isDarkBanner ? onColorFor(bgFill) : theme.title;
            const calloutText = z.title && z.body && z.title !== z.body ? `**${z.title}**：${z.body}` : (z.body || z.title);
            parts.push(box(`composite-${z.id}`, x, y, w, h,
              `padding:8px 16px;background:${hexCss(bgFill)};border-color:${hexCss(isDarkBanner ? bgFill : theme.border)};border-left:6px solid ${hexCss(accentCol)};display:flex;align-items:center;gap:12px;`, `
              ${z.badge ? `<span class="mini-pill" style="background:${hexCss(accentCol)};color:${hexCss(onColorFor(accentCol))};padding:4px 10px;font-size:11.5px;flex:none;">${escapeHtml(z.badge)}</span>` : ''}
              <div style="font-size:14.5px;line-height:1.35;color:${hexCss(fgColor)};">${renderRichInlineHtml(calloutText, { autoLeadIn: true })}</div>
            `));
          }
        } else if (z.kind === 'bullets') {
          const isCleanHw = Boolean(theme.huaweiClean);
          const drawOuterFrame = !isCleanHw || z.framed === true;
          const useTwoColPoints = !drawOuterFrame && z.colSpan >= 10 && Array.isArray(z.bullets) && z.bullets.length >= 2 && z.bullets.length <= 4 && z.bullets.every((b) => visualUnits(b) <= 38);
          const cleanHeadHtml = !drawOuterFrame && z.title
            ? `<div style="font-size:14.5px;font-weight:700;color:var(--title);padding-bottom:4px;margin-bottom:6px;border-bottom:1px solid var(--rule);flex:none;">${escapeHtml(z.title)}</div>`
            : '';
          const bulletsHtml = z.bullets?.length
            ? (useTwoColPoints
              ? `<div style="display:grid;grid-template-columns:1fr 1fr;column-gap:28px;row-gap:4px;">${z.bullets.map((b) => `<div style="display:flex;align-items:baseline;gap:7px;font-size:13.2px;line-height:1.32;color:var(--body);"><span style="color:var(--accent);font-weight:700;flex:none;">•</span><span style="min-width:0;">${renderRichInlineHtml(b, { autoLeadIn: true, accentExplicitBold: true })}</span></div>`).join('')}</div>`
              : (isCleanHw
                ? renderHuaweiFramedBulletsHtml(z.bullets, { accentExplicitBold: true, fontPx: 13.2, compact: h < 2.2 || z.bullets.length >= 4 })
                : `<ul class="bullets sm" style="margin:0;gap:5px;font-size:13.5px;">${z.bullets.map((b) => `<li>${renderRichInlineHtml(b, { autoLeadIn: true })}</li>`).join('')}</ul>`))
            : '';
          parts.push(box(`composite-${z.id}`, x, y, w, h,
            drawOuterFrame
              ? panelStyle('padding:12px 16px;display:flex;flex-direction:column;', { accentTop: !isCleanHw, emphasis: Boolean(isCleanHw && z.emphasis), accentColor: accentCol })
              : 'padding:2px 0;border:none;background:transparent;display:flex;flex-direction:column;justify-content:center;',
            `${drawOuterFrame ? zoneHeaderHtml(z, accentCol) : cleanHeadHtml}
            ${z.body ? `<p style="margin:0 0 6px;font-size:13.5px;line-height:1.4;color:${z.bullets?.length ? 'var(--muted)' : 'var(--body)'};">${renderRichInlineHtml(z.body, { accentExplicitBold: isCleanHw })}</p>` : ''}
            ${bulletsHtml}`));
        } else if (z.kind === 'table') {
          const isCleanHw = Boolean(theme.huaweiClean);
          const zTableStyle = resolveTableStyle(z.tableStyle, slide.tableStyle, style);
          const zIsClean = zTableStyle === 'clean';
          const tableHeaderBg = zIsClean ? (theme.isDark ? '1E293B' : (isCleanHw ? 'F5F5F5' : 'EFEFEF')) : (theme.tableHeaderBg || theme.accent);
          const headerFg = onColorFor(tableHeaderBg);
          const colGroup = Array.isArray(z.colWidths)
            ? `<colgroup>${z.colWidths.map((r) => `<col style="width:${(r * 100).toFixed(2)}%;">`).join('')}</colgroup>`
            : '';
          parts.push(box(`composite-${z.id}`, x, y, w, h,
            isCleanHw
              ? 'padding:0;border:none;background:transparent;display:flex;flex-direction:column;'
              : panelStyle('padding:12px 14px;display:flex;flex-direction:column;', { accentTop: true, accentColor: accentCol }), `
            ${isCleanHw ? (z.title ? `<div style="font-size:14px;font-weight:700;color:var(--title);margin-bottom:5px;flex:none;">${escapeHtml(z.title)}</div>` : '') : zoneHeaderHtml(z, accentCol)}
            <table class="data-table${zIsClean ? ' clean' : ''}" style="font-size:12px;flex:1;">
              ${colGroup}
              <thead><tr>${z.columns.map((c) => `<th style="padding:5px 8px;background:${hexCss(tableHeaderBg)};color:${hexCss(headerFg)};${zIsClean ? `border:1px solid ${theme.isDark ? 'var(--border)' : (isCleanHw ? '#191919' : '#BFBFBF')};` : (isExec && theme.tableHeaderBg ? 'border-bottom:2px solid var(--accent);' : '')}">${escapeHtml(c)}</th>`).join('')}</tr></thead>
              <tbody>${z.rows.map((r) => `<tr>${r.map((cell, ci) => `<td style="padding:4px 8px;${(isExec || zIsClean) && ci === 0 ? 'font-weight:700;color:var(--title);' : ''}${zIsClean && ci === 0 ? `background:${theme.isDark ? 'var(--surface-alt)' : (isCleanHw ? '#FFFFFF' : '#F5F7FA')};` : ''}">${renderRichTableCellHtml(cell, { accentExplicitBold: isCleanHw })}</td>`).join('')}</tr>`).join('')}</tbody>
            </table>
          `));
        } else if (z.kind === 'topology' || z.kind === 'architecture' || z.kind === 'flowchart' || z.kind === 'sequence' || z.kind === 'freeform') {
          const isCleanHw = Boolean(theme.huaweiClean);
          const headerReserve = isCleanHw ? (z.title ? 0.30 : 0.02) : (z.title || z.badge ? 0.44 : 0.14);
          if (!isCleanHw) {
            parts.push(`<div class="box" data-zone-frame="${escapeHtml(z.id)}" style="left:${inToPx(x)}px;top:${inToPx(y)}px;width:${inToPx(w)}px;height:${inToPx(h)}px;${panelStyle('padding:10px 14px;display:flex;flex-direction:column;z-index:0;', { accentTop: true, accentColor: accentCol })}">${zoneHeaderHtml(z, accentCol)}</div>`);
          } else if (z.title) {
            parts.push(`<div class="box" data-zone-title="${escapeHtml(z.id)}" style="left:${inToPx(x)}px;top:${inToPx(y)}px;width:${inToPx(w)}px;height:${inToPx(0.26)}px;border:none;background:transparent;padding:0;font-size:13.5px;font-weight:700;color:var(--title);display:flex;align-items:center;">${escapeHtml(z.title)}</div>`);
          }
          const diagOpts = { areaX: isCleanHw ? x : x + 0.14, areaW: Math.max(2.0, isCleanHw ? w : w - 0.28), embedded: true, zoneId: z.id };
          const diagY = y + headerReserve;
          const diagH = Math.max(0.95, h - headerReserve - (isCleanHw ? 0.02 : 0.10));
          const subSlide = { ...z, layout: z.kind, callout: '' };
          if (z.kind === 'topology') parts.push(renderTopologyHtml(subSlide, deck, diagY, diagH, { inToPx, box }, diagOpts));
          else if (z.kind === 'architecture') parts.push(renderArchitectureHtml(subSlide, deck, diagY, diagH, { inToPx, box }, diagOpts));
          else if (z.kind === 'flowchart') parts.push(renderFlowchartHtml(subSlide, deck, diagY, diagH, { inToPx, box }, diagOpts));
          else if (z.kind === 'sequence') parts.push(renderSequenceHtml(subSlide, deck, diagY, diagH, { inToPx, box }, diagOpts));
          else if (z.kind === 'freeform') parts.push(renderFreeformHtml(subSlide, deck, diagY, diagH, { inToPx, box }, diagOpts));
        } else if (z.kind === 'layers') {
          const layersHtml = z.layers.map((layer, li) => {
            const lTone = resolveDiagramTone(layer.tone || (li === 0 ? 'primary' : 'secondary'), theme, li);
            const nodesHtml = layer.nodes.map((node) => `
              <div style="flex:1;min-width:0;background:var(--surface);border:${node.emphasis ? '1.5px' : '1px'} solid ${hexCss(node.emphasis ? theme.accent : theme.border)};border-radius:${cornerRadiusPx(style)}px;padding:4px 6px;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;">
                <div style="font-size:12.5px;font-weight:700;color:${hexCss(node.emphasis ? theme.accent : theme.title)};line-height:1.2;">${escapeHtml(node.label)}</div>
                ${node.detail ? `<div style="font-size:10.5px;color:var(--muted);line-height:1.18;margin-top:2px;">${escapeHtml(node.detail)}</div>` : ''}
              </div>
            `).join('');
            return `<div style="flex:1;min-height:0;display:flex;background:var(--surface-alt);border:1px solid var(--border);border-radius:${cornerRadiusPx(style)}px;overflow:hidden;">
              <div style="width:24%;min-width:92px;background:${hexCss(lTone.stroke)};color:${hexCss(onColorFor(lTone.stroke))};font-size:12.5px;font-weight:700;display:flex;align-items:center;justify-content:center;text-align:center;padding:4px 8px;">${escapeHtml(layer.title)}</div>
              <div style="flex:1;display:flex;gap:8px;padding:6px 8px;min-width:0;">${nodesHtml}</div>
            </div>${li < z.layers.length - 1 ? '<div style="text-align:center;font-size:10px;line-height:1;color:var(--muted);flex:none;">▼</div>' : ''}`;
          }).join('');
          parts.push(box(`composite-${z.id}`, x, y, w, h, panelStyle('padding:12px 14px;display:flex;flex-direction:column;', { accentTop: true, accentColor: accentCol }), `
            ${zoneHeaderHtml(z, accentCol)}
            <div style="flex:1;display:flex;flex-direction:column;gap:4px;min-height:0;">${layersHtml}</div>
          `));
        } else if (z.kind === 'svg') {
          parts.push(box(`composite-${z.id}`, x, y, w, h, panelStyle('padding:10px 14px;display:flex;flex-direction:column;', { accentTop: true, accentColor: accentCol }), `
            ${zoneHeaderHtml(z, accentCol)}
            <div class="svg-wrap" style="flex:1;min-height:0;overflow:hidden;display:flex;align-items:center;justify-content:center;">${z.svg.replace(/<svg\b/i, '<svg style="max-width:100%;max-height:100%;width:100%;height:100%;display:block;"')}</div>
            ${z.caption ? `<div style="font-size:11px;color:var(--muted);text-align:center;margin-top:4px;flex:none;">${escapeHtml(z.caption)}</div>` : ''}
          `));
        } else if (z.kind === 'chart') {
          parts.push(box(`composite-${z.id}`, x, y, w, h, panelStyle('padding:10px 14px;display:flex;flex-direction:column;', { accentTop: true, accentColor: accentCol }), `
            ${zoneHeaderHtml(z, accentCol)}
            <div style="flex:1;min-height:0;overflow:hidden;">${renderSvgChart(z.chart, theme)}</div>
          `));
        } else if (z.kind === 'steps') {
          const isHoriz = w >= h * 1.15;
          const stepsHtml = z.steps.map((step, si) => {
            const sAccent = step.emphasis ? theme.accent : theme.accentSecondary;
            return `<div style="flex:1;min-width:0;background:var(--surface-alt);border:${step.emphasis ? '1.5px' : '1px'} solid ${hexCss(step.emphasis ? theme.accent : theme.border)};border-radius:${cornerRadiusPx(style)}px;padding:8px 10px;display:flex;flex-direction:${isHoriz ? 'column' : 'row'};align-items:${isHoriz ? 'flex-start' : 'center'};gap:${isHoriz ? '4px' : '10px'};">
              <span style="background:${hexCss(sAccent)};color:${hexCss(onColorFor(sAccent))};font-size:10.5px;font-weight:700;padding:2px 8px;border-radius:var(--pill-radius);flex:none;">${escapeHtml(step.label)}</span>
              <div style="min-width:0;">
                <div style="font-size:13px;font-weight:700;color:var(--title);line-height:1.25;">${escapeHtml(step.title)}</div>
                ${step.detail ? `<div style="font-size:11.5px;color:var(--body);line-height:1.3;margin-top:2px;">${escapeHtml(step.detail)}</div>` : ''}
              </div>
            </div>${isHoriz && si < z.steps.length - 1 ? '<div style="display:flex;align-items:center;color:var(--muted);font-weight:700;flex:none;">▸</div>' : ''}`;
          }).join('');
          parts.push(box(`composite-${z.id}`, x, y, w, h, panelStyle('padding:12px 14px;display:flex;flex-direction:column;', { accentTop: true, accentColor: accentCol }), `
            ${zoneHeaderHtml(z, accentCol)}
            <div style="flex:1;display:flex;flex-direction:${isHoriz ? 'row' : 'column'};gap:8px;min-height:0;">${stepsHtml}</div>
          `));
        }
      }
    } else if (slide.layout === 'summary') {
      const { hasHighlight, leftW, itemGap, itemH, startY, highlightY, highlightH } = computeSummaryLayout(slide, topIn, contentBottomIn, htmlScale);
      const isCleanHw = Boolean(theme.huaweiClean);
      slide.takeaways.forEach((t, idx) => {
        const y = startY + idx * (itemH + itemGap);
        parts.push(box(`summary-item-${idx + 1}`, 0.72, y, leftW, itemH, panelStyle('padding:10px 18px;display:flex;align-items:center;gap:14px;', { accentLeft: !isCleanHw && idx === 0, ...(idx === 0 && !isCleanHw ? { accentColor: theme.accent } : {}) }), `
          <span class="circle-badge" style="width:34px;height:34px;font-size:13px;background:${isCleanHw ? '#FFFFFF' : (idx === 0 ? 'var(--accent)' : (isExec ? 'var(--surface-alt)' : 'var(--accent-soft)'))};border-color:${idx === 0 ? 'var(--accent)' : 'var(--border)'};color:${isCleanHw ? (idx === 0 ? 'var(--accent)' : 'var(--title)') : (idx === 0 ? hexCss(onColorFor(theme.accent)) : (isExec ? 'var(--secondary)' : 'var(--accent)'))};">${String(idx + 1).padStart(2, '0')}</span>
          <div style="font-size:18px;line-height:1.38;color:var(--body);">${renderRichInlineHtml(t, { autoLeadIn: true, accentExplicitBold: isCleanHw })}</div>
        `));
      });
      if (hasHighlight) {
        parts.push(box('summary-highlight', 0.72 + leftW + 0.35, highlightY, 11.88 - leftW - 0.35, highlightH, panelStyle('background:var(--surface-alt);', { accentTop: true, accentColor: theme.accent }), `
          <div class="col-heading accent">${escapeHtml(slide.highlight.title)}</div>
          ${slide.highlight.body ? `<p class="body-md" style="${slide.highlight.bullets?.length ? 'font-weight:700;color:var(--title);' : ''}">${renderRichInlineHtml(slide.highlight.body)}</p>` : ''}
          ${slide.highlight.bullets?.length ? `<ul class="bullets sm">${slide.highlight.bullets.map((b) => `<li>${renderRichInlineHtml(b, { autoLeadIn: true })}</li>`).join('')}</ul>` : ''}
        `));
      }
    } else if (slide.layout === 'sources') {
      const { lines, spec, panelY, panelH } = computeSourcesLayout(slide, topIn, contentBottomIn, htmlScale);
      if (spec.columns === 2) {
        const mid = Math.ceil(lines.length / 2);
        const leftLines = lines.slice(0, mid);
        const rightLines = lines.slice(mid);
        const listClass = lines.length > 16 ? 'bullets xs' : 'bullets compact';
        parts.push(box('sources-list', 0.72, panelY, 11.88, panelH, panelStyle(), `
          <div class="sources-grid">
            <ul class="${listClass}">${leftLines.map((l) => `<li>${renderRichInlineHtml(l)}</li>`).join('')}</ul>
            <ul class="${listClass} sources-col-right">${rightLines.map((l) => `<li>${renderRichInlineHtml(l)}</li>`).join('')}</ul>
          </div>
        `));
      } else {
        parts.push(box('sources-list', 0.72, panelY, 11.88, panelH, panelStyle(),
          `<ul class="bullets sm">${lines.map((l) => `<li>${renderRichInlineHtml(l)}</li>`).join('')}</ul>`));
      }
    } else {
      const hasCallout = Boolean(slide.callout);
      const isCleanHw = Boolean(theme.huaweiClean);
      const mainW = hasCallout ? 7.85 : 11.88;
      if (isCleanHw && slide.bullets.length >= 2 && slide.bullets.length <= 6) {
        let rowTop = topIn;
        let rowAvailH = contentHIn;
        if (slide.body) {
          const bodyBoxH = 0.56;
          parts.push(box('bullets-lead', 0.72, rowTop, mainW, bodyBoxH, 'background:transparent;border:none;border-bottom:1px solid var(--rule);padding:4px 0 8px;display:flex;align-items:center;',
            `<p class="body-sm" style="margin:0;color:var(--body);">${renderRichInlineHtml(slide.body, { accentExplicitBold: true })}</p>`));
          rowTop += bodyBoxH + 0.12;
          rowAvailH = Math.max(1.2, contentHIn - bodyBoxH - 0.12);
        }
        const rowGap = 0.10;
        const rowH = Math.min(1.00, (rowAvailH - rowGap * (slide.bullets.length - 1)) / slide.bullets.length);
        const totalRowsH = rowH * slide.bullets.length + rowGap * (slide.bullets.length - 1);
        const startY = rowTop + Math.max(0, (rowAvailH - totalRowsH) * 0.16);
        const labelPx = Math.round(inToPx(hasCallout ? 1.85 : 2.45));
        slide.bullets.forEach((rawBullet, idx) => {
          const y = startY + idx * (rowH + rowGap);
          const parsed = splitBulletHeading(rawBullet);
          const idxStr = String(idx + 1).padStart(2, '0');
          const bottomLine = idx < slide.bullets.length - 1 ? 'border-bottom:1px solid #E5E5E5;' : '';
          parts.push(box(`bullet-item-${idx + 1}`, 0.72, y, mainW, rowH, `background:transparent;border:none;${bottomLine}padding:4px 0;display:flex;align-items:center;gap:16px;`, `
            <div style="flex:none;width:${labelPx}px;display:flex;align-items:baseline;gap:10px;">
              <span style="font-size:${parsed.label ? 16 : 19}px;font-weight:700;color:var(--accent);flex:none;">${idxStr}</span>
              ${parsed.label ? `<span style="font-size:16px;font-weight:700;color:${parsed.explicitBold ? 'var(--accent)' : 'var(--title)'};line-height:1.25;">${escapeHtml(parsed.label)}</span>` : ''}
            </div>
            <div style="flex:1;min-width:0;font-size:${Math.round(16.2 * htmlScale * 10) / 10}px;line-height:1.38;color:var(--body);">
              <div>${renderRichInlineHtml(parsed.body, { accentExplicitBold: true })}</div>
            </div>
          `));
        });
      } else {
        parts.push(box('bullets-main', 0.72, topIn, mainW, contentHIn, panelStyle(), `
          ${slide.body ? `<p class="body-md">${renderRichInlineHtml(slide.body, { accentExplicitBold: isCleanHw })}</p>` : ''}
          ${slide.bullets.length ? `<ul class="bullets">${slide.bullets.map((b) => `<li>${renderRichInlineHtml(b, { autoLeadIn: true, accentExplicitBold: isCleanHw })}</li>`).join('')}</ul>` : ''}
        `));
      }
      if (hasCallout) {
        parts.push(box('bullets-callout', 0.72 + mainW + 0.35, topIn, 11.88 - mainW - 0.35, contentHIn, panelStyle(isCleanHw ? 'padding:0;display:flex;flex-direction:column;' : 'background:var(--surface-alt);', { accentTop: !isCleanHw }),
          isCleanHw
            ? `<div style="padding:12px 18px;border-bottom:1px solid var(--border);font-size:17px;font-weight:700;color:var(--accent);">${escapeHtml(slide.callout.title)}</div><div style="padding:14px 18px;flex:1;"><p class="body-sm" style="margin:0;">${renderRichInlineHtml(slide.callout.body, { accentExplicitBold: true })}</p></div>`
            : `<div class="col-heading accent">${escapeHtml(slide.callout.title)}</div><p class="body-sm">${escapeHtml(slide.callout.body)}</p>`));
      }
    }
    if (slide.takeaway) {
      const isCleanHw = Boolean(theme.huaweiClean);
      const tintBg = isCleanHw ? '#FFFFFF' : (isExec && !theme.isDark ? hexCss(mixHex('FFFFFF', theme.accent, 0.045)) : (isExec ? 'var(--surface-alt)' : 'var(--accent-soft)'));
      const tintBorder = isCleanHw ? 'var(--border)' : (isExec && !theme.isDark ? hexCss(mixHex(theme.border, theme.accent, 0.28)) : (isExec ? 'var(--border)' : 'var(--accent)'));
      const tkStyle = isCleanHw
        ? 'background:#FFFFFF;border:1px solid var(--border);padding:6px 16px;display:flex;align-items:center;'
        : (isExec
          ? `background:${tintBg};border:1px solid ${tintBorder};border-left:6px solid var(--accent);padding:6px 18px;display:flex;align-items:center;`
          : 'background:var(--accent-soft);border:1px solid var(--accent);border-left:8px solid var(--accent);padding:6px 16px;display:flex;align-items:center;');
      parts.push(box('slide-takeaway', 0.72, 6.26, 11.88, 0.56, tkStyle,
        `<div class="takeaway-text" style="font-weight:${isExec ? 600 : 700};">${renderRichInlineHtml(slide.takeaway, { autoLeadIn: true, accentLeadIn: isExec, accentExplicitBold: isCleanHw })}</div>`));
    }
    const pageLabel = slide.pageNumberLabel || `${slide.index} / ${deck.slides.length}`;
    parts.push(`<div class="slide-footer${style?.footerRule ? ' with-rule' : ''}"><span>${escapeHtml(slide.footer || deck.footer)}</span>${style?.showPageNumber !== false ? `<span>${escapeHtml(pageLabel)}</span>` : ''}</div>`);
  }

  return `<section class="slide" data-slide="${slide.index}" data-layout="${escapeHtml(slide.layout)}"${slide.appendix ? ' data-appendix="true"' : ''}${slideInlineStyle ? ` style="${slideInlineStyle}"` : ''}>${parts.join('')}</section>`;
};

export function renderDeckPreviewHtml(rawDeck) {
  const deck = rawDeck?.theme && rawDeck?.style && Array.isArray(rawDeck?.slides) && rawDeck.slides[0]?.index
    ? rawDeck
    : normalizeDeckSpec(rawDeck);
  const { theme, style } = deck;
  const radius = cornerRadiusPx(style);
  const scale = style?.density === 'compact' ? 0.91 : (style?.density === 'airy' ? 1.04 : 1);
  const px = (n) => Math.round(n * scale * 10) / 10;
  const tableHeaderBgHex = theme.tableHeaderBg || theme.accent;
  const tableHeaderFg = hexCss(onColorFor(tableHeaderBgHex));
  const isExec = style?.headerStyle === 'executive';
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<title>${escapeHtml(deck.title)} — Preview</title>
<style>
  :root {
    --bg: ${hexCss(theme.bg)};
    --surface: ${hexCss(theme.surface)};
    --surface-alt: ${hexCss(theme.surfaceAlt)};
    --border: ${hexCss(theme.border)};
    --rule: ${hexCss(theme.ruleColor || theme.border)};
    --slide-title: ${hexCss(theme.slideTitle || theme.title)};
    --emph-color: ${theme.huaweiClean ? hexCss(theme.accent) : hexCss(theme.title)};
    --title: ${hexCss(theme.title)};
    --body: ${hexCss(theme.body)};
    --muted: ${hexCss(theme.muted)};
    --accent: ${hexCss(theme.accent)};
    --secondary: ${hexCss(theme.accentSecondary)};
    --accent-soft: ${hexCss(theme.accentSoft)};
    --table-head-bg: ${hexCss(tableHeaderBgHex)};
    --radius: ${radius}px;
    --pill-radius: ${pillRadiusCss(style)};
    --swatch-radius: ${style?.cornerStyle === 'sharp' ? '0px' : '2px'};
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: #090d16; font-family: ${fontCssOf(theme)}; display: flex; flex-direction: column; align-items: center; gap: 24px; }
  .slide { position: relative; width: ${SLIDE_WIDTH_PX}px; height: ${SLIDE_HEIGHT_PX}px; background: var(--bg); color: var(--body); overflow: hidden; border-top: 7px solid var(--accent); box-shadow: 0 12px 32px rgba(0,0,0,0.45); flex: none; }
  .header-band { position: absolute; left: 0; top: 0; right: 0; }
  .exec-kicker-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 4px; min-height: 20px; }
  .exec-kicker { display: flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 700; color: var(--muted); }
  .exec-kicker-dot { display: inline-block; width: 3.5px; height: 12px; background: var(--accent); flex: none; }
  .exec-chapter-nav { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--muted); white-space: nowrap; flex: none; }
  .exec-chapter-item.active { color: var(--accent); font-weight: 700; }
  .exec-chapter-sep { color: var(--border); }
  .exec-header-rule { position: absolute; left: 69px; right: 69px; height: 1px; background: var(--border); }
  .exec-header-rule-accent { position: absolute; left: 0; top: 0; width: 60px; height: 2px; background: var(--accent); }
  .cover-exec-rail { position: absolute; right: 0; top: 0; bottom: 0; width: 42px; }
  .cover-exec-kicker { display: flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 700; margin-bottom: 18px; }
  .cover-exec-kicker-bar { display: inline-block; width: 65px; height: 5px; flex: none; }
  .cover-red-rule { width: 70px; height: 4.5px; margin: 18px 0 22px; }
  .cover-bottom-rule { width: 100%; height: 1px; margin: 44px 0 16px; }
  .cover-tags { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 20px; }
  .cover-tag { display: inline-flex; align-items: center; justify-content: center; padding: 6px 16px; border-radius: var(--radius); font-size: 13px; font-weight: 600; }
  .cover-decor-band { position: absolute; left: 0; right: 0; top: 148px; height: 322px; }
  .box { position: absolute; background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius); padding: ${style?.density === 'compact' ? '14px 18px' : '18px 22px'}; overflow: hidden; }
  .kicker { font-size: 13px; font-weight: 700; letter-spacing: 0.04em; color: var(--accent); margin-bottom: 4px; }
  .lead-in { font-weight: 700; color: var(--title); }
  .lead-in.emph { color: var(--emph-color); }
  .circle-badge { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; border-radius: ${style?.cornerStyle === 'sharp' ? '0px' : '50%'}; border: 1.5px solid var(--accent); font-size: 14px; font-weight: 700; flex: none; }
  .circle-badge.solid { border: none; }
  .circle-badge.sm { width: 26px; height: 26px; font-size: 12px; }
  .mini-pill { display: inline-flex; align-items: center; justify-content: center; padding: 3px 10px; border-radius: var(--pill-radius); font-size: 11.5px; font-weight: 700; line-height: 1.2; }
  .tag-chip { display: inline-flex; align-items: center; padding: 3px 10px; border-radius: var(--pill-radius); background: var(--surface-alt); border: 1px solid var(--border); font-size: 11.5px; font-weight: 600; color: var(--muted); }
  .cover-title { margin: 4px 0 0; font-size: 46px; line-height: 1.20; color: var(--title); font-weight: 700; }
  .cover-sub { margin: 0; font-size: 20px; line-height: 1.50; color: var(--body); }
  .cover-meta { font-size: 15px; color: var(--muted); }
  .slide-title { margin: 0; font-size: ${px(29)}px; line-height: 1.25; color: var(--slide-title); }
  .slide-sub { margin: 4px 0 0; font-size: 15px; color: var(--muted); }
  .col-heading { font-size: ${px(21)}px; font-weight: 700; color: var(--title); margin-bottom: 10px; }
  .col-heading.accent { color: var(--accent); }
  .card-title { font-size: ${px(19)}px; font-weight: 700; color: var(--title); margin-bottom: 8px; }
  .num { font-size: 24px; font-weight: 700; color: var(--accent); margin-bottom: 6px; }
  .kpi-val { font-size: 38px; font-weight: 700; color: var(--accent); margin-bottom: 8px; }
  .body-md { font-size: ${px(18)}px; line-height: 1.44; margin: 0 0 10px; color: var(--body); }
  .body-sm { font-size: ${px(16)}px; line-height: 1.40; margin: 0 0 8px; color: var(--body); }
  .muted-sm { font-size: ${px(14.5)}px; line-height: 1.38; color: var(--muted); }
  .bullets { margin: 0; padding-left: 20px; font-size: ${px(18)}px; line-height: 1.44; }
  .bullets li { margin-bottom: 7px; }
  .bullets.sm { font-size: ${px(16)}px; line-height: 1.38; }
  .bullets.compact { font-size: ${px(13.5)}px; line-height: 1.32; }
  .bullets.compact li { margin-bottom: 4px; }
  .bullets.xs { font-size: ${px(12)}px; line-height: 1.26; }
  .bullets.xs li { margin-bottom: 3px; }
  .bullets.lg { font-size: ${px(20)}px; line-height: 1.48; color: var(--title); }
  .sources-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 22px; }
  .sources-col-right { padding-left: 34px; border-left: 1px solid var(--border); }
  .takeaway-text { font-size: 15px; font-weight: 700; color: var(--title); line-height: 1.3; }
  .callout-pill { margin-top: 12px; padding: 10px 14px; border-radius: var(--radius); background: ${theme.huaweiClean ? '#FFFFFF' : (isExec ? 'var(--surface-alt)' : 'var(--accent-soft)')}; border: 1px solid ${theme.huaweiClean ? 'var(--border)' : (isExec ? 'var(--border)' : 'var(--accent)')}; ${theme.huaweiClean ? '' : (isExec ? 'border-left: 4px solid var(--accent); ' : '')}color: ${isExec ? 'var(--title)' : 'var(--accent)'}; font-size: 14.5px; font-weight: 600; }
  .data-table { width: 100%; border-collapse: collapse; font-size: ${px(15.5)}px; }
  .data-table th { background: var(--table-head-bg); color: ${tableHeaderFg}; padding: 10px 12px; text-align: left;${isExec && theme.tableHeaderBg ? ' border-bottom: 2.5px solid var(--accent);' : ''} }
  .data-table td { padding: 9px 12px; border-top: 1px solid var(--border); }
  .data-table tbody tr:nth-child(even) td { background: var(--surface-alt); }
  .data-table.clean th { border: 1px solid ${theme.isDark ? 'var(--border)' : (theme.huaweiClean ? '#191919' : '#BFBFBF')}; }
  .data-table.clean td { border: 1px solid ${theme.isDark ? 'var(--border)' : (theme.huaweiClean ? '#BFBFBF' : '#D9D9D9')}; }
  .data-table.clean tbody tr:nth-child(even) td { background: ${theme.isDark ? 'var(--surface)' : '#FFFFFF'}; }
  svg { display: block; }
  ${DIAGRAM_PREVIEW_CSS}
  .slide-footer { position: absolute; left: 69px; right: 69px; bottom: 14px; display: flex; justify-content: space-between; font-size: 12px; color: var(--muted); }
  .slide-footer.with-rule { padding-top: 6px; border-top: 1px solid var(--rule); }
</style>
</head>
<body>
${deck.slides.map((slide) => renderSlideHtml(slide, deck)).join('\n')}
</body>
</html>`;
}

// ---------- Playwright DOM Layout & Overflow Checker ----------

const HEADLESS_BROWSER_ARGS = Object.freeze([
  '--disable-gpu',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-sync',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-default-apps',
  '--metrics-recording-only',
  '--mute-audio'
]);

const DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS = 8000;
const DEFAULT_BROWSER_CLOSE_TIMEOUT_MS = 2500;

function withTimeout(promise, ms, label = 'operation', { signal } = {}) {
  if (signal?.aborted) {
    return Promise.reject(new Error(`HEADLESS_BROWSER_ABORTED:${label}`));
  }
  const limitMs = Math.max(250, Number(ms) || 10000);
  let timer;
  let onAbort;
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      fn(value);
    };
    timer = setTimeout(() => {
      finish(reject, new Error(`HEADLESS_BROWSER_TIMEOUT:${label}`));
    }, limitMs);
    timer.unref?.();
    if (signal) {
      onAbort = () => finish(reject, new Error(`HEADLESS_BROWSER_ABORTED:${label}`));
      signal.addEventListener('abort', onAbort, { once: true });
    }
    Promise.resolve(promise).then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error)
    );
  });
}

export async function closeHeadlessBrowser(browser, { timeoutMs = DEFAULT_BROWSER_CLOSE_TIMEOUT_MS } = {}) {
  if (!browser || typeof browser.close !== 'function') return;
  let timer;
  try {
    await Promise.race([
      Promise.resolve(browser.close()).catch(() => {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, Math.max(200, Number(timeoutMs) || DEFAULT_BROWSER_CLOSE_TIMEOUT_MS));
        timer.unref?.();
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function launchHeadlessBrowser({ timeoutMs = DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS, signal } = {}) {
  if (signal?.aborted) {
    return { browser: null, engine: 'unavailable', error: 'aborted' };
  }
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch (error) {
    return { browser: null, engine: 'unavailable', error: error instanceof Error ? error.message : String(error ?? '') };
  }
  if (!chromium || typeof chromium.launch !== 'function') {
    return { browser: null, engine: 'unavailable', error: 'playwright chromium unavailable' };
  }
  const attemptTimeoutMs = Math.max(1500, Math.min(15000, Number(timeoutMs) || DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS));
  const baseArgs = [...HEADLESS_BROWSER_ARGS];
  const attempts = [
    { label: 'playwright-chromium', options: { headless: true, args: baseArgs, timeout: attemptTimeoutMs } },
    { label: 'playwright-chrome', options: { headless: true, channel: 'chrome', args: baseArgs, timeout: attemptTimeoutMs } },
    { label: 'playwright-msedge', options: { headless: true, channel: 'msedge', args: baseArgs, timeout: attemptTimeoutMs } }
  ];
  let lastError;
  for (const attempt of attempts) {
    if (signal?.aborted) {
      return { browser: null, engine: 'unavailable', error: 'aborted' };
    }
    try {
      const browser = await withTimeout(
        chromium.launch(attempt.options),
        attemptTimeoutMs + 1000,
        attempt.label,
        { signal }
      );
      return { browser, engine: attempt.label };
    } catch (error) {
      lastError = error;
    }
  }
  return { browser: null, engine: 'unavailable', error: lastError instanceof Error ? lastError.message : String(lastError ?? '') };
}

export function createHeadlessBrowserSession({
  launch = launchHeadlessBrowser,
  close = closeHeadlessBrowser,
  launchTimeoutMs = DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS,
  closeTimeoutMs = DEFAULT_BROWSER_CLOSE_TIMEOUT_MS,
  signal
} = {}) {
  let pending;
  let closed = false;
  return {
    async acquire() {
      if (closed || signal?.aborted) {
        return { browser: null, engine: 'unavailable', error: closed ? 'closed' : 'aborted' };
      }
      if (!pending) {
        pending = Promise.resolve(launch({ timeoutMs: launchTimeoutMs, signal }))
          .catch((error) => ({ browser: null, engine: 'unavailable', error: error instanceof Error ? error.message : String(error ?? '') }));
      }
      const launched = await pending;
      if (closed && launched?.browser) {
        await close(launched.browser, { timeoutMs: closeTimeoutMs });
        return { browser: null, engine: 'unavailable', error: 'closed' };
      }
      return launched;
    },
    async close() {
      if (closed) return;
      closed = true;
      if (!pending) return;
      const launched = await pending.catch(() => null);
      if (launched?.browser) {
        await close(launched.browser, { timeoutMs: closeTimeoutMs });
      }
    }
  };
}

export async function checkDeckPreviewLayout(html, {
  screenshotDir,
  timeoutMs = 15000,
  browserSession,
  signal
} = {}) {
  const effectiveTimeoutMs = Math.max(2000, Number(timeoutMs) || 15000);
  const ownsBrowser = !browserSession;
  const launched = ownsBrowser
    ? await launchHeadlessBrowser({ timeoutMs: Math.min(DEFAULT_BROWSER_LAUNCH_TIMEOUT_MS, effectiveTimeoutMs), signal })
    : await browserSession.acquire();
  if (!launched?.browser) {
    return {
      status: 'UNAVAILABLE',
      engine: 'unavailable',
      checkedSlides: 0,
      overflows: [],
      overlaps: [],
      outOfBounds: [],
      edgeLabelIssues: [],
      svgIssues: [],
      screenshots: [],
      note: 'Headless browser unavailable; static layout audit only.'
    };
  }

  const { browser, engine } = launched;
  let context;
  try {
    const runCheck = async () => {
      context = await browser.newContext({ viewport: { width: SLIDE_WIDTH_PX + 64, height: SLIDE_HEIGHT_PX + 64 } });
      const page = await context.newPage();
      page.setDefaultTimeout(effectiveTimeoutMs);
      await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: effectiveTimeoutMs });

      const report = await page.evaluate(() => {
        const slides = [...document.querySelectorAll('.slide')];
        const overflows = [];
        const overlaps = [];
        const outOfBounds = [];
        const edgeLabelIssues = [];
        const svgIssues = [];

        const parsePolylinePath = (d) => {
          const pts = [];
          const re = /[ML]\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/gi;
          let m;
          while ((m = re.exec(String(d || ''))) !== null) {
            pts.push({ x: Number(m[1]), y: Number(m[2]) });
          }
          return pts;
        };
        const distPointToPolyline = (px, py, pts) => {
          if (!pts || pts.length === 0) return Number.POSITIVE_INFINITY;
          if (pts.length === 1) return Math.hypot(px - pts[0].x, py - pts[0].y);
          let best = Number.POSITIVE_INFINITY;
          for (let i = 0; i < pts.length - 1; i += 1) {
            const ax = pts[i].x;
            const ay = pts[i].y;
            const bx = pts[i + 1].x;
            const by = pts[i + 1].y;
            const dx = bx - ax;
            const dy = by - ay;
            const lenSq = dx * dx + dy * dy;
            const t = lenSq < 1e-9 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
            const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
            if (d < best) best = d;
          }
          return best;
        };

        for (const slideEl of slides) {
          const slideIndex = Number(slideEl.getAttribute('data-slide')) || 0;
          const slideRect = slideEl.getBoundingClientRect();
          const boxes = [...slideEl.querySelectorAll('[data-box]')].map((el) => {
            const rect = el.getBoundingClientRect();
            const name = el.getAttribute('data-box') || 'box';
            const overflowY = Math.round(el.scrollHeight - el.clientHeight);
            const overflowX = Math.round(el.scrollWidth - el.clientWidth);
            if (overflowY > 3 || overflowX > 3) {
              overflows.push({ slide: slideIndex, box: name, overflowY: Math.max(0, overflowY), overflowX: Math.max(0, overflowX) });
            }
            if (rect.left < slideRect.left - 2 || rect.top < slideRect.top - 2
              || rect.right > slideRect.right + 2 || rect.bottom > slideRect.bottom + 2) {
              outOfBounds.push({ slide: slideIndex, box: name });
            }
            return { name, rect };
          });

          const svgBoxes = [];
          for (const svgEl of slideEl.querySelectorAll('[data-svg-box]')) {
            const rect = svgEl.getBoundingClientRect();
            const name = svgEl.getAttribute('data-svg-box') || 'svg-box';
            if (rect.width > 0 && rect.height > 0) {
              svgBoxes.push({ name, rect, el: svgEl });
              if (
                rect.left < slideRect.left - 2 || rect.top < slideRect.top - 2
                || rect.right > slideRect.right + 2 || rect.bottom > slideRect.bottom + 2
              ) {
                outOfBounds.push({ slide: slideIndex, box: name });
              }
            }
          }

          for (let i = 0; i < boxes.length; i += 1) {
            for (let j = i + 1; j < boxes.length; j += 1) {
              const a = boxes[i].rect;
              const b = boxes[j].rect;
              const overlapW = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const overlapH = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (overlapW > 4 && overlapH > 4) {
                overlaps.push({ slide: slideIndex, boxes: [boxes[i].name, boxes[j].name], overlapPx: Math.round(overlapW * overlapH) });
              }
            }
          }

          // Detect SVG edge-label pills colliding with diagram nodes/cards or with each other
          for (let i = 0; i < svgBoxes.length; i += 1) {
            const a = svgBoxes[i].rect;
            for (let j = 0; j < boxes.length; j += 1) {
              const b = boxes[j].rect;
              const overlapW = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const overlapH = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (overlapW > 6 && overlapH > 6) {
                overlaps.push({ slide: slideIndex, boxes: [svgBoxes[i].name, boxes[j].name], overlapPx: Math.round(overlapW * overlapH) });
              }
            }
            for (let j = i + 1; j < svgBoxes.length; j += 1) {
              const b = svgBoxes[j].rect;
              const overlapW = Math.min(a.right, b.right) - Math.max(a.left, b.left);
              const overlapH = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
              if (overlapW > 4 && overlapH > 4) {
                overlaps.push({ slide: slideIndex, boxes: [svgBoxes[i].name, svgBoxes[j].name], overlapPx: Math.round(overlapW * overlapH) });
              }
            }
          }

          // Edge-to-label affinity check: detect edge-label pills detached from their own path or swapped onto another edge
          const edgeMap = new Map();
          for (const pathEl of slideEl.querySelectorAll('path[data-svg-edge]')) {
            const key = pathEl.getAttribute('data-svg-edge');
            const pts = parsePolylinePath(pathEl.getAttribute('d'));
            if (key !== null && pts.length >= 2) edgeMap.set(key, pts);
          }
          if (edgeMap.size > 0) {
            for (const item of svgBoxes) {
              if (item.name !== 'edge-label') continue;
              const edgeKey = item.el.getAttribute('data-edge-index');
              if (edgeKey === null || !edgeMap.has(edgeKey)) continue;
              const rx = Number(item.el.getAttribute('x'));
              const ry = Number(item.el.getAttribute('y'));
              const rw = Number(item.el.getAttribute('width'));
              const rh = Number(item.el.getAttribute('height'));
              if (![rx, ry, rw, rh].every(Number.isFinite)) continue;
              const cx = rx + rw / 2;
              const cy = ry + rh / 2;
              const ownDist = distPointToPolyline(cx, cy, edgeMap.get(edgeKey));
              let closestOtherKey = null;
              let minOtherDist = Number.POSITIVE_INFINITY;
              for (const [otherKey, otherPts] of edgeMap.entries()) {
                if (otherKey === edgeKey) continue;
                const d = distPointToPolyline(cx, cy, otherPts);
                if (d < minOtherDist) {
                  minOtherDist = d;
                  closestOtherKey = otherKey;
                }
              }
              const labelText = item.el.nextElementSibling?.textContent?.trim() || '';
              if (minOtherDist < ownDist - 14 && minOtherDist < 36) {
                edgeLabelIssues.push({
                  slide: slideIndex,
                  edgeIndex: Number(edgeKey),
                  label: labelText,
                  kind: 'SWAPPED_ONTO_OTHER_EDGE',
                  ownDistPx: Math.round(ownDist),
                  otherEdgeIndex: Number(closestOtherKey),
                  otherDistPx: Math.round(minOtherDist)
                });
              } else if (ownDist > 144) {
                edgeLabelIssues.push({
                  slide: slideIndex,
                  edgeIndex: Number(edgeKey),
                  label: labelText,
                  kind: 'DETACHED_FROM_EDGE',
                  ownDistPx: Math.round(ownDist)
                });
              }
            }
          }

          // Inspect custom <svg> elements inside layout="diagram" for text clipping or text-on-text collisions
          for (const frameEl of slideEl.querySelectorAll('.diagram-svg-frame')) {
            const svgEl = frameEl.querySelector('svg');
            if (!svgEl) continue;
            const frameRect = frameEl.getBoundingClientRect();
            const svgRect = svgEl.getBoundingClientRect();
            const boundLeft = Math.max(slideRect.left, Math.min(frameRect.left, svgRect.left));
            const boundTop = Math.max(slideRect.top, Math.min(frameRect.top, svgRect.top));
            const boundRight = Math.min(slideRect.right, Math.max(frameRect.right, svgRect.right));
            const boundBottom = Math.min(slideRect.bottom, Math.max(frameRect.bottom, svgRect.bottom));
            const textEntries = [];
            for (const textEl of svgEl.querySelectorAll('text')) {
              const label = String(textEl.textContent || '').replace(/\s+/g, ' ').trim();
              if (!label) continue;
              const rect = textEl.getBoundingClientRect();
              if (rect.width <= 0 || rect.height <= 0) continue;
              textEntries.push({ label: label.slice(0, 60), rect });
              if (
                rect.left < boundLeft - 4 || rect.top < boundTop - 4
                || rect.right > boundRight + 4 || rect.bottom > boundBottom + 4
              ) {
                svgIssues.push({
                  slide: slideIndex,
                  kind: 'SVG_TEXT_OUT_OF_BOUNDS',
                  text: label.slice(0, 60)
                });
              }
            }
            for (let i = 0; i < textEntries.length; i += 1) {
              for (let j = i + 1; j < textEntries.length; j += 1) {
                const a = textEntries[i].rect;
                const b = textEntries[j].rect;
                const overlapW = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                const overlapH = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                if (overlapW > 5 && overlapH > 5) {
                  svgIssues.push({
                    slide: slideIndex,
                    kind: 'SVG_TEXT_OVERLAP',
                    texts: [textEntries[i].label, textEntries[j].label],
                    overlapPx: Math.round(overlapW * overlapH)
                  });
                }
              }
            }
          }
        }

        return { checkedSlides: slides.length, overflows, overlaps, outOfBounds, edgeLabelIssues, svgIssues };
      });

      const screenshots = [];
      if (screenshotDir) {
        await mkdir(screenshotDir, { recursive: true });
        const slideLocators = page.locator('.slide');
        const count = await slideLocators.count();
        for (let i = 0; i < count; i += 1) {
          const filePath = join(screenshotDir, `slide-${String(i + 1).padStart(2, '0')}.png`);
          await slideLocators.nth(i).screenshot({ path: filePath, animations: 'disabled', timeout: effectiveTimeoutMs });
          screenshots.push(filePath);
        }
      }

      const hasIssues = (report.overflows?.length ?? 0) > 0
        || (report.overlaps?.length ?? 0) > 0
        || (report.outOfBounds?.length ?? 0) > 0
        || (report.edgeLabelIssues?.length ?? 0) > 0
        || (report.svgIssues?.length ?? 0) > 0;
      return {
        status: hasIssues ? 'ISSUES_FOUND' : 'PASS',
        engine,
        edgeLabelIssues: [],
        svgIssues: [],
        ...report,
        screenshots
      };
    };

    return await withTimeout(runCheck(), effectiveTimeoutMs + (screenshotDir ? 15000 : 2000), 'layout-check', { signal });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error ?? 'unknown error');
    return {
      status: 'UNAVAILABLE',
      engine,
      checkedSlides: 0,
      overflows: [],
      overlaps: [],
      outOfBounds: [],
      edgeLabelIssues: [],
      svgIssues: [],
      screenshots: [],
      note: `Headless browser layout check skipped (${reason}); static layout audit only.`
    };
  } finally {
    if (context) {
      await closeHeadlessBrowser(context, { timeoutMs: 1500 });
    }
    if (ownsBrowser) {
      await closeHeadlessBrowser(browser);
    }
  }
}
