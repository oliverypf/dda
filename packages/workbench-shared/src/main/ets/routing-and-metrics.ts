export interface RoutingOptionRecord {
  id: string;
  label: string;
  adopted: boolean;
  reason: string;
}

export interface RoutingDecisionRecord {
  id: string;
  runId: string;
  threadId: string;
  decisionType: string;
  role: string;
  chosenId: string;
  status: string;
  latencyMs: number;
  usedFallback: boolean;
  endpointLabel: string;
  options: RoutingOptionRecord[];
  createdAtMs: number;
}

export interface PhaseEgressStat {
  phase: string;
  calls: number;
  failures: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

export interface SessionMetrics {
  calls: number;
  steps: number;
  failures?: number;
  modelDurationMs: number;
  toolDurationMs: number;
  ttftMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  generationDurationMs?: number;
  ttftSamples?: number;
  cacheReportedCalls?: number;
  cacheEligibleInputTokens?: number;
  latestInputTokens?: number;
}

export interface MarkdownBlock {
  id: string;
  kind: string; // 'heading' | 'code' | 'list' | 'quote' | 'table' | 'hr' | 'paragraph'
  level?: number;
  language?: string;
  text: string;
  rows?: string[][];
}

export interface ParsedThinkingContent {
  thinking: string;
  visible: string;
  inThinking: boolean;
}

export function phaseDisplayName(phase: string): string {
  switch (phase) {
    case 'route': return '路由决策阶段';
    case 'plan': return '规划阶段';
    case 'execute': return '执行阶段';
    case 'review': return '验证阶段';
    case 'verify': return '验证阶段';
    case 'coordinate': return '协调阶段';
    default: return '模型调用';
  }
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) { return '0'; }
  if (tokens >= 1000000) {
    return (tokens / 1000000).toFixed(2).replace(/\.?0+$/, '') + 'M';
  }
  if (tokens >= 1000) {
    return (tokens / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  }
  return String(Math.round(tokens));
}

export function computeCacheHitRate(inputTokens: number, cachedTokens: number, cacheReported?: boolean): string {
  if (cacheReported === false) { return '未知'; }
  if (inputTokens <= 0) { return cacheReported ? '0%' : '未知'; }
  if (cachedTokens <= 0) { return '0%'; }
  const pct = Math.min(100, (cachedTokens / inputTokens) * 100);
  return (pct >= 10 || pct === Math.round(pct) ? Math.round(pct).toString() : pct.toFixed(1)) + '%';
}

export function computeTps(outputTokens: number, modelDurationMs: number): string {
  if (outputTokens <= 0 || modelDurationMs <= 0) { return '—'; }
  return (outputTokens / (modelDurationMs / 1000)).toFixed(1);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) { return '0 B'; }
  if (bytes < 1024) { return Math.round(bytes) + ' B'; }
  if (bytes < 1024 * 1024) { return (bytes / 1024).toFixed(1) + ' KB'; }
  if (bytes < 1024 * 1024 * 1024) { return (bytes / (1024 * 1024)).toFixed(2) + ' MB'; }
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

export function storageStatusLabel(ratio: number): string {
  if (ratio >= 0.9) { return '偏满（建议归档）'; }
  if (ratio >= 0.75) { return '接近上限'; }
  if (ratio >= 0.5) { return '偏高'; }
  return '正常';
}

export function formatTimestamp(ms: number): string {
  if (!ms || !Number.isFinite(ms)) { return ''; }
  const d = new Date(ms);
  const pad = (n: number): string => (n < 10 ? '0' + n : String(n));
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
    pad(d.getHours()) + ':' + pad(d.getMinutes());
}

export function splitInlineThinking(raw: string): ParsedThinkingContent {
  let thinking = '';
  let visible = '';
  let cursor = 0;
  let inThinking = false;
  let currentTag = '';
  const openRe = /<(think|thinking|reasoning)>/gi;
  while (cursor < raw.length) {
    if (!inThinking) {
      openRe.lastIndex = cursor;
      const match = openRe.exec(raw);
      if (!match) {
        visible += raw.slice(cursor);
        break;
      }
      visible += raw.slice(cursor, match.index);
      currentTag = match[1].toLowerCase();
      cursor = match.index + match[0].length;
      inThinking = true;
    } else {
      const closeTag = '</' + currentTag + '>';
      const lowerSlice = raw.slice(cursor).toLowerCase();
      const relClose = lowerSlice.indexOf(closeTag);
      if (relClose < 0) {
        thinking += raw.slice(cursor);
        break;
      }
      thinking += raw.slice(cursor, cursor + relClose);
      cursor = cursor + relClose + closeTag.length;
      inThinking = false;
      currentTag = '';
    }
  }
  return {
    thinking: thinking.trim(),
    visible: visible.trimStart(),
    inThinking: inThinking
  };
}

function cleanInlineMarkdown(text: string): string {
  const codeSpans: string[] = [];
  const withPlaceholders = text.replace(/`([^`]+)`/g, (_m: string, code: string): string => {
    const idx = codeSpans.length;
    codeSpans.push(code);
    return '\u0000CODE_' + idx + '\u0000';
  });
  const cleaned = withPlaceholders
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)');
  return cleaned.replace(/\u0000CODE_(\d+)\u0000/g, (_m: string, idxStr: string): string => {
    const idx = Number(idxStr);
    return '「' + (codeSpans[idx] ?? '') + '」';
  });
}

function isTableSeparator(line: string): boolean {
  return /^\|?[\s:-]+\|[\s|:-]*$/.test(line.trim());
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell: string): string => cleanInlineMarkdown(cell.trim()));
}

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  let blockId = 0;

  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed) {
      index++;
      continue;
    }
    if (trimmed.startsWith('```')) {
      const language = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      index++;
      while (index < lines.length && !lines[index].trim().startsWith('```')) {
        codeLines.push(lines[index]);
        index++;
      }
      if (index < lines.length) { index++; }
      blocks.push({
        id: 'b-' + (blockId++),
        kind: 'code',
        language: language,
        text: codeLines.join('\n')
      });
      continue;
    }
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        id: 'b-' + (blockId++),
        kind: 'heading',
        level: headingMatch[1].length,
        text: cleanInlineMarkdown(headingMatch[2].trim())
      });
      index++;
      continue;
    }
    if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
      blocks.push({ id: 'b-' + (blockId++), kind: 'hr', text: '' });
      index++;
      continue;
    }
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (index < lines.length && lines[index].trim().startsWith('>')) {
        quoteLines.push(cleanInlineMarkdown(lines[index].trim().replace(/^>\s?/, '')));
        index++;
      }
      if (quoteLines.length > 0) {
        const calloutMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+(.*))?$/i.exec(quoteLines[0]);
        if (calloutMatch) {
          const kind = calloutMatch[1].toUpperCase();
          const label = kind === 'NOTE' ? '说明'
            : kind === 'TIP' ? '提示'
              : kind === 'IMPORTANT' ? '重要'
                : kind === 'WARNING' ? '注意' : '警告';
          const restFirst = calloutMatch[2] ? calloutMatch[2].trim() : '';
          quoteLines[0] = restFirst ? `【${label}】${restFirst}` : `【${label}】`;
        }
      }
      blocks.push({ id: 'b-' + (blockId++), kind: 'quote', text: quoteLines.join('\n') });
      continue;
    }
    if (trimmed.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
      const rows: string[][] = [splitTableRow(trimmed)];
      index += 2;
      while (index < lines.length && lines[index].trim().includes('|')) {
        rows.push(splitTableRow(lines[index]));
        index++;
      }
      blocks.push({ id: 'b-' + (blockId++), kind: 'table', text: '', rows: rows });
      continue;
    }
    if (/^(?:[-*+]\s+|\d+\.\s+)/.test(trimmed)) {
      const listLines: string[] = [];
      while (index < lines.length && /^(?:[-*+]\s+|\d+\.\s+)/.test(lines[index].trim())) {
        const itemText = lines[index].trim().replace(/^[-*+]\s+/, '• ');
        listLines.push(cleanInlineMarkdown(itemText));
        index++;
      }
      blocks.push({ id: 'b-' + (blockId++), kind: 'list', text: listLines.join('\n') });
      continue;
    }
    const paraLines: string[] = [];
    while (index < lines.length) {
      const cur = lines[index].trim();
      if (!cur || cur.startsWith('```') || /^(#{1,6})\s+/.test(cur) || cur.startsWith('>') ||
        /^(?:[-*+]\s+|\d+\.\s+)/.test(cur) || /^(?:---|\*\*\*|___)$/.test(cur)) {
        break;
      }
      if (cur.includes('|') && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
        break;
      }
      paraLines.push(cleanInlineMarkdown(lines[index]));
      index++;
    }
    blocks.push({ id: 'b-' + (blockId++), kind: 'paragraph', text: paraLines.join('\n') });
  }
  return blocks;
}
