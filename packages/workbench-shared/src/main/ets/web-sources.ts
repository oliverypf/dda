export interface ToolWebSource {
  url: string;
  title?: string;
}

export type WebSourceKind = 'cited' | 'fetched' | 'searched';

export interface WebSourceEntry {
  url: string;
  host: string;
  title: string;
  kind: WebSourceKind;
}

export interface TurnToolSourceInput {
  toolName?: string;
  networkTarget?: string;
  webSources?: ToolWebSource[];
}

export interface SessionToolMessageInput {
  toolName?: string;
  status?: string;
}

export interface ToolBreakdownEntry {
  toolName: string;
  calls: number;
  failures: number;
}

export interface DeliverableArtifact {
  path: string;
  label: string;
  ext: string;
}

const DELIVERABLE_EXTENSIONS: string[] = [
  'md', 'html', 'htm', 'pdf', 'pptx', 'docx', 'xlsx', 'csv',
  'svg', 'png', 'jpg', 'jpeg', 'webp', 'json', 'zip'
];

export function normalizePublicHttpUrl(raw: string): string {
  const trimmed = (raw ?? '').trim().replace(/[),.;!?]+$/, '');
  if (!trimmed) {
    return '';
  }
  const match = /^(https?):\/\/([^/\s?#]+)([^\s#]*)/i.exec(trimmed);
  if (!match) {
    return '';
  }
  const scheme = match[1].toLowerCase();
  const authority = match[2].toLowerCase();
  const rest = match[3] || '';
  const host = authority.split(':')[0];
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1') {
    return '';
  }
  return scheme + '://' + authority + rest;
}

function extractUrlHost(url: string): string {
  const match = /^https?:\/\/([^/\s:?#]+)/i.exec(url);
  return match ? match[1].toLowerCase().replace(/^www\./, '') : '';
}

export function extractMarkdownLinks(markdown: string): ToolWebSource[] {
  const text = markdown ?? '';
  if (!text) {
    return [];
  }
  const results: ToolWebSource[] = [];
  const seen: Record<string, boolean> = {};

  const mdLinkRe = /\[([^\]\n]{1,160})\]\((https?:\/\/[^\s)]+)\)/gi;
  let match: RegExpExecArray | null = mdLinkRe.exec(text);
  while (match !== null) {
    const normalized = normalizePublicHttpUrl(match[2]);
    if (normalized && !seen[normalized]) {
      seen[normalized] = true;
      const title = match[1].trim();
      results.push({ url: normalized, title: title || extractUrlHost(normalized) });
    }
    match = mdLinkRe.exec(text);
  }

  const bareUrlRe = /(?:^|[\s(（【"'`])(https?:\/\/[^\s<>()'"`）】，。；！？]+)/gi;
  let bare: RegExpExecArray | null = bareUrlRe.exec(text);
  while (bare !== null) {
    const normalized = normalizePublicHttpUrl(bare[1]);
    if (normalized && !seen[normalized]) {
      seen[normalized] = true;
      results.push({ url: normalized, title: extractUrlHost(normalized) });
    }
    bare = bareUrlRe.exec(text);
  }

  return results;
}

function sourceKindRank(kind: WebSourceKind): number {
  if (kind === 'cited') {
    return 3;
  }
  if (kind === 'fetched') {
    return 2;
  }
  return 1;
}

export function collectTurnWebSources(
  replyText: string,
  toolItems: TurnToolSourceInput[]
): WebSourceEntry[] {
  const byUrl: Record<string, WebSourceEntry> = {};
  const order: string[] = [];

  const upsert = (rawUrl: string, rawTitle: string | undefined, kind: WebSourceKind): void => {
    const normalized = normalizePublicHttpUrl(rawUrl);
    if (!normalized) {
      return;
    }
    const host = extractUrlHost(normalized);
    if (!host) {
      return;
    }
    const cleanTitle = (rawTitle ?? '').trim() || host;
    const existing = byUrl[normalized];
    if (!existing) {
      byUrl[normalized] = { url: normalized, host, title: cleanTitle, kind };
      order.push(normalized);
      return;
    }
    if (sourceKindRank(kind) > sourceKindRank(existing.kind)) {
      existing.kind = kind;
    }
    if (existing.title === existing.host && cleanTitle !== host) {
      existing.title = cleanTitle;
    }
  };

  const cited = extractMarkdownLinks(replyText);
  for (let i = 0; i < cited.length; i += 1) {
    upsert(cited[i].url, cited[i].title, 'cited');
  }

  for (let i = 0; i < toolItems.length; i += 1) {
    const item = toolItems[i];
    const kind: WebSourceKind = item.toolName === 'web_fetch' ? 'fetched' : 'searched';
    if (item.webSources && item.webSources.length > 0) {
      for (let j = 0; j < item.webSources.length; j += 1) {
        upsert(item.webSources[j].url, item.webSources[j].title, kind);
      }
    }
    if (item.networkTarget) {
      const targetUrl = item.networkTarget.replace(/^(?:GET|POST|PUT|DELETE|HEAD)\s+/i, '').trim();
      if (item.toolName === 'web_fetch') {
        upsert(targetUrl, '', 'fetched');
      }
    }
  }

  const entries: WebSourceEntry[] = [];
  for (let i = 0; i < order.length; i += 1) {
    entries.push(byUrl[order[i]]);
  }
  entries.sort((a: WebSourceEntry, b: WebSourceEntry) => sourceKindRank(b.kind) - sourceKindRank(a.kind));
  return entries.slice(0, 24);
}

export function collectSessionToolBreakdown(
  toolMessages: SessionToolMessageInput[]
): ToolBreakdownEntry[] {
  const counts: Record<string, ToolBreakdownEntry> = {};
  const names: string[] = [];
  for (let i = 0; i < toolMessages.length; i += 1) {
    const msg = toolMessages[i];
    const toolName = (msg.toolName ?? '').trim();
    if (!toolName) {
      continue;
    }
    let entry = counts[toolName];
    if (!entry) {
      entry = { toolName, calls: 0, failures: 0 };
      counts[toolName] = entry;
      names.push(toolName);
    }
    entry.calls += 1;
    const status = (msg.status ?? '').trim().toLowerCase();
    if (status === 'error' || status === 'failed' || status === 'denied') {
      entry.failures += 1;
    }
  }
  const result: ToolBreakdownEntry[] = [];
  for (let i = 0; i < names.length; i += 1) {
    result.push(counts[names[i]]);
  }
  result.sort((a: ToolBreakdownEntry, b: ToolBreakdownEntry) => b.calls - a.calls || b.failures - a.failures);
  return result;
}

export function formatToolStepDuration(durationMs?: number): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return '';
  }
  const ms = Math.round(durationMs);
  if (ms < 1000) {
    return String(ms) + 'ms';
  }
  const seconds = ms / 1000;
  if (seconds < 60) {
    return seconds.toFixed(1) + 's';
  }
  const mins = Math.floor(seconds / 60);
  const remSec = Math.round(seconds - mins * 60);
  return String(mins) + 'm ' + String(remSec) + 's';
}

export function formatRelativeThreadTime(timestampMs?: number, nowMs?: number): string {
  if (timestampMs === undefined || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return '';
  }
  const now = nowMs !== undefined ? nowMs : Date.now();
  const diffMs = Math.max(0, now - timestampMs);
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) {
    return '刚刚';
  }
  if (diffMin < 60) {
    return String(diffMin) + ' 分钟前';
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return String(diffHours) + ' 小时前';
  }
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) {
    return '昨天';
  }
  if (diffDays < 7) {
    return String(diffDays) + ' 天前';
  }
  const date = new Date(timestampMs);
  return String(date.getMonth() + 1) + '月' + String(date.getDate()) + '日';
}

export function normalizeDisplayTaskTitle(rawTitle: string): string {
  let text = (rawTitle ?? '').trim();
  if (!text) {
    return '新任务';
  }
  text = text.replace(/^\[DDA_DIAGNOSE_TASK\]\s*/i, '问题定位：');
  text = text.replace(/^\[HOST_INTERRUPTED_TASK_CONTINUATION\]\s*/i, '');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) {
    return '新任务';
  }
  return text.length > 48 ? text.slice(0, 48) + '…' : text;
}

function isDeliverableExt(ext: string): boolean {
  for (let i = 0; i < DELIVERABLE_EXTENSIONS.length; i += 1) {
    if (DELIVERABLE_EXTENSIONS[i] === ext) {
      return true;
    }
  }
  return false;
}

export function extractDeliverableArtifacts(
  replyText: string,
  toolTouches: string[]
): DeliverableArtifact[] {
  const results: DeliverableArtifact[] = [];
  const seen: Record<string, boolean> = {};

  const addPath = (rawPath: string): void => {
    const cleaned = rawPath.trim().replace(/^['"`(（【]+|['"`.,;!?）)】]+$/g, '');
    if (!cleaned || cleaned.indexOf('://') >= 0 || cleaned.length > 180) {
      return;
    }
    const normalized = cleaned.split('\\').join('/').replace(/^(?:\.\/|\/)+/, '');
    const dot = normalized.lastIndexOf('.');
    if (dot <= 0 || dot >= normalized.length - 1) {
      return;
    }
    const ext = normalized.slice(dot + 1).toLowerCase();
    if (!isDeliverableExt(ext)) {
      return;
    }
    if (seen[normalized]) {
      return;
    }
    seen[normalized] = true;
    const slash = normalized.lastIndexOf('/');
    const label = slash >= 0 ? normalized.slice(slash + 1) : normalized;
    results.push({ path: normalized, label, ext });
  };

  for (let i = 0; i < toolTouches.length; i += 1) {
    addPath(toolTouches[i]);
  }

  const codeSpanRe = /`([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]{2,5})`/g;
  let match: RegExpExecArray | null = codeSpanRe.exec(replyText ?? '');
  while (match !== null) {
    addPath(match[1]);
    match = codeSpanRe.exec(replyText ?? '');
  }

  return results.slice(0, 12);
}
