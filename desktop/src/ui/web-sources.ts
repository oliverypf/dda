import type { TimelineItem } from '../domain/models';
import { normalizeToolDisplayKey } from '../domain/tool-command';

export type WebSourceOriginKind = 'cited' | 'fetched' | 'discovered';

export interface ToolWebSource {
  url: string;
  title?: string;
}

export interface WebSourceEntry {
  url: string;
  title: string;
  host: string;
  originKind: WebSourceOriginKind;
}

const ORIGIN_RANK: Record<WebSourceOriginKind, number> = {
  cited: 3,
  fetched: 2,
  discovered: 1
};

const ORIGIN_LABELS: Record<WebSourceOriginKind, string> = {
  cited: '已引用',
  fetched: '已读取',
  discovered: '搜索发现'
};

const MAX_DISPLAY_SOURCES = 24;

const STRIP_TRAILING_PUNCT_RE = /[),.;:!?，。；：！？】》」』\]]+$/u;

export const normalizePublicHttpUrl = (raw: string): { url: string; host: string } | undefined => {
  const trimmed = String(raw ?? '').trim().replace(STRIP_TRAILING_PUNCT_RE, '');
  if (!trimmed || trimmed.length > 2048) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    if (parsed.username || parsed.password) return undefined;
    const host = parsed.hostname.replace(/^www\./iu, '').toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return undefined;
    parsed.hash = '';
    return { url: parsed.href, host };
  } catch {
    return undefined;
  }
};

export const extractMarkdownLinks = (markdown: string): ToolWebSource[] => {
  if (!markdown) return [];
  const proseOnly = markdown
    .replace(/(?:```|~~~)[\s\S]*?(?:```|~~~|$)/gu, ' ')
    .replace(/`[^`\r\n]+`/gu, ' ');
  const results: ToolWebSource[] = [];
  const seen = new Set<string>();
  const record = (rawUrl: string, rawTitle = ''): void => {
    const normalized = normalizePublicHttpUrl(rawUrl);
    if (!normalized || seen.has(normalized.url)) return;
    seen.add(normalized.url);
    const title = rawTitle.replace(/\s+/gu, ' ').trim().slice(0, 160);
    results.push({ url: normalized.url, ...(title ? { title } : {}) });
  };

  // Match Markdown links [label](https://...)
  const mdLinkRe = /\[([^\]\n]{1,180})\]\((https?:\/\/[^\s)<>]+)\)/gu;
  let match: RegExpExecArray | null;
  while ((match = mdLinkRe.exec(proseOnly)) !== null) {
    record(match[2], match[1]);
  }

  // Match bare URLs not already captured (stop before whitespace or CJK/non-URL chars)
  const bareUrlRe = /(?<![(\["'=])(https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/gu;
  while ((match = bareUrlRe.exec(proseOnly)) !== null) {
    record(match[1]);
  }
  return results;
};

const fallbackTitleForUrl = (url: string, host: string): string => {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const tail = segments.length > 0 ? decodeURIComponent(segments[segments.length - 1]).slice(0, 60) : '';
    return tail ? `${host} · ${tail}` : host;
  } catch {
    return host;
  }
};

const hostMonogram = (host: string): string => {
  const clean = host.replace(/^www\./iu, '');
  const letter = clean.match(/[a-z0-9]/iu)?.[0] ?? 'W';
  return letter.toUpperCase();
};

const hostAccentIndex = (host: string): number => {
  let hash = 0;
  for (let i = 0; i < host.length; i += 1) {
    hash = ((hash * 31) + host.charCodeAt(i)) >>> 0;
  }
  return hash % 6;
};

export const collectTurnWebSources = (
  timeline: readonly TimelineItem[],
  agentItemIndex: number,
  extraToolSources?: ReadonlyMap<string, readonly ToolWebSource[]>
): WebSourceEntry[] => {
  const agentItem = timeline[agentItemIndex];
  if (!agentItem || agentItem.kind !== 'AGENT' || agentItem.thinking) return [];
  if (/^#\s+DDA\s*任务(?:问题根因定位报告|原始脱敏诊断摘要)/mu.test(agentItem.body.trim())) return [];

  const byUrl = new Map<string, WebSourceEntry>();
  const add = (rawUrl: string, rawTitle: string | undefined, originKind: WebSourceOriginKind): void => {
    const normalized = normalizePublicHttpUrl(rawUrl);
    if (!normalized) return;
    const cleanTitle = typeof rawTitle === 'string' ? rawTitle.replace(/\s+/gu, ' ').trim().slice(0, 160) : '';
    const existing = byUrl.get(normalized.url);
    if (!existing) {
      byUrl.set(normalized.url, {
        url: normalized.url,
        host: normalized.host,
        title: cleanTitle || fallbackTitleForUrl(normalized.url, normalized.host),
        originKind
      });
      return;
    }
    if (ORIGIN_RANK[originKind] > ORIGIN_RANK[existing.originKind]) {
      existing.originKind = originKind;
    }
    if (cleanTitle && (existing.title === existing.host || existing.title.startsWith(`${existing.host} · `))) {
      existing.title = cleanTitle;
    }
  };

  // 1. Links explicitly cited in the assistant's Markdown reply
  for (const link of extractMarkdownLinks(agentItem.body)) {
    add(link.url, link.title, 'cited');
  }

  // 2. Web sources fetched or discovered by tools in this turn (since last USER message)
  let start = agentItemIndex - 1;
  while (start >= 0 && timeline[start].kind !== 'USER') {
    start -= 1;
  }
  for (let i = start + 1; i < agentItemIndex; i += 1) {
    const step = timeline[i];
    if (!step.toolName || step.status === 'ERROR') continue;
    const toolKey = normalizeToolDisplayKey(step.toolName);
    const isFetchTool = toolKey === 'web.fetch' || toolKey === 'network.request' || toolKey === 'browser.open';
    const isSearchTool = toolKey === 'web.search';
    if (!isFetchTool && !isSearchTool) continue;

    const extras = extraToolSources?.get(step.itemId)
      ?? (step.toolCallId ? extraToolSources?.get(step.toolCallId) : undefined);
    if (extras && extras.length > 0) {
      for (const source of extras) {
        add(source.url, source.title, isFetchTool ? 'fetched' : 'discovered');
      }
    }
    if (isFetchTool && step.networkTarget) {
      add(step.networkTarget, undefined, 'fetched');
    }
  }

  return [...byUrl.values()]
    .sort((left, right) => ORIGIN_RANK[right.originKind] - ORIGIN_RANK[left.originKind])
    .slice(0, MAX_DISPLAY_SOURCES);
};

export const renderWebSourcesBarHtml = (
  sources: readonly WebSourceEntry[],
  escapeHtml: (value: string) => string
): string => {
  if (!sources.length) return '';
  const distinctHosts: string[] = [];
  for (const source of sources) {
    if (!distinctHosts.includes(source.host)) {
      distinctHosts.push(source.host);
      if (distinctHosts.length >= 3) break;
    }
  }
  const avatars = distinctHosts
    .map((host) => `<span class="timeline-source-avatar timeline-source-avatar-${hostAccentIndex(host)}" aria-hidden="true">${escapeHtml(hostMonogram(host))}</span>`)
    .join('');

  const items = sources.map((source) => `
    <li class="timeline-source-item">
      <a class="timeline-source-link" href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(source.url)}">
        <span class="timeline-source-avatar timeline-source-avatar-${hostAccentIndex(source.host)}" aria-hidden="true">${escapeHtml(hostMonogram(source.host))}</span>
        <span class="timeline-source-copy">
          <strong>${escapeHtml(source.title)}</strong>
          <small>${escapeHtml(source.host)}</small>
        </span>
        <span class="timeline-source-tag timeline-source-tag-${source.originKind}">${ORIGIN_LABELS[source.originKind]}</span>
      </a>
    </li>`).join('');

  return `
    <details class="timeline-sources" data-source-count="${sources.length}">
      <summary class="timeline-sources-summary">
        <span class="timeline-source-avatars">${avatars}</span>
        <span class="timeline-sources-count">${sources.length} 个来源</span>
        <i class="timeline-sources-chevron" data-lucide="chevron-right" aria-hidden="true"></i>
      </summary>
      <ul class="timeline-sources-list">${items}</ul>
    </details>`;
};

export interface ToolBreakdownEntry {
  toolName: string;
  count: number;
  failedCount: number;
}

export const collectSessionToolBreakdown = (timeline: readonly TimelineItem[]): ToolBreakdownEntry[] => {
  const counts = new Map<string, ToolBreakdownEntry>();
  for (const item of timeline) {
    if (!item.toolName) continue;
    const key = normalizeToolDisplayKey(item.toolName) || item.toolName;
    const entry = counts.get(key) ?? { toolName: key, count: 0, failedCount: 0 };
    entry.count += 1;
    if (item.status === 'ERROR') entry.failedCount += 1;
    counts.set(key, entry);
  }
  return [...counts.values()]
    .sort((left, right) => right.count - left.count || left.toolName.localeCompare(right.toolName))
    .slice(0, 8);
};
