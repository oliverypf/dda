import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../domain/models';
import {
  collectSessionToolBreakdown,
  collectTurnWebSources,
  extractMarkdownLinks,
  normalizePublicHttpUrl,
  renderWebSourcesBarHtml,
  type ToolWebSource
} from './web-sources';

const escapeHtml = (value: string): string => value.replace(/[&<>"']/gu, (ch) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]!));

const item = (partial: Partial<TimelineItem> & Pick<TimelineItem, 'itemId' | 'kind'>): TimelineItem => ({
  title: '',
  body: '',
  status: 'COMPLETE',
  createdAtMs: 1_700_000_000_000,
  ...partial
});

describe('web-sources', () => {
  it('normalizes public http(s) URLs and rejects private/unsafe targets', () => {
    expect(normalizePublicHttpUrl('https://www.WorkBuddy.ai/pricing#top')).toEqual({
      url: 'https://www.workbuddy.ai/pricing',
      host: 'workbuddy.ai'
    });
    expect(normalizePublicHttpUrl('https://openai.com/api/pricing。')).toEqual({
      url: 'https://openai.com/api/pricing',
      host: 'openai.com'
    });
    expect(normalizePublicHttpUrl('http://localhost:3000/test')).toBeUndefined();
    expect(normalizePublicHttpUrl('javascript:alert(1)')).toBeUndefined();
    expect(normalizePublicHttpUrl('https://user:pass@example.com')).toBeUndefined();
  });

  it('extracts both Markdown links and bare URLs without duplication', () => {
    const md = '参考 [WorkBuddy 定价](https://workbuddy.ai/pricing) 和 https://openai.com/pricing，重复 https://workbuddy.ai/pricing。';
    expect(extractMarkdownLinks(md)).toEqual([
      { url: 'https://workbuddy.ai/pricing', title: 'WorkBuddy 定价' },
      { url: 'https://openai.com/pricing' }
    ]);
  });

  it('ignores URLs inside inline code spans, fenced code blocks, and diagnosis reports', () => {
    const md = [
      '- `seq 325` url `https://raw.githubusercontent.com/org/repo/main/README.md`',
      '```json',
      '{ "url": "https://codingplan.fyi/models/gpt-6.3-astra/" }',
      '```',
      '参考 https://docs.example.com/guide'
    ].join('\n');
    expect(extractMarkdownLinks(md)).toEqual([
      { url: 'https://docs.example.com/guide' }
    ]);

    const timeline: TimelineItem[] = [
      item({ itemId: 'u-diag', kind: 'USER', body: '问题定位：「demo」' }),
      item({
        itemId: 'a-diag',
        kind: 'AGENT',
        body: '# DDA 任务问题根因定位报告（已脱敏）\n\n- 失败 URL: https://linux.do/t/topic/3375947'
      })
    ];
    expect(collectTurnWebSources(timeline, 1)).toEqual([]);
  });

  it('collects and deduplicates turn sources with cited > fetched > discovered priority and scopes to current turn', () => {
    const timeline: TimelineItem[] = [
      item({ itemId: 'u1', kind: 'USER', body: '上一轮问题' }),
      item({ itemId: 't-old', kind: 'STATUS', toolName: 'web.fetch', networkTarget: 'https://old.example.com/a' }),
      item({ itemId: 'a1', kind: 'AGENT', body: '上一轮回答' }),
      item({ itemId: 'u2', kind: 'USER', body: '查 WorkBuddy 额度' }),
      item({ itemId: 't-search', kind: 'STATUS', toolName: 'web.search', networkTarget: 'WorkBuddy pricing' }),
      item({ itemId: 't-fetch', kind: 'STATUS', toolName: 'web.fetch', networkTarget: 'https://workbuddy.ai/pricing' }),
      item({ itemId: 't-fail', kind: 'ERROR', status: 'ERROR', toolName: 'web.fetch', networkTarget: 'https://blocked.example.com/403' }),
      item({ itemId: 'a2', kind: 'AGENT', body: '详见 [WorkBuddy 国际版定价](https://workbuddy.ai/pricing) 和 [OpenAI 定价](https://openai.com/pricing)。' })
    ];
    const extra = new Map<string, ToolWebSource[]>([
      ['t-search', [
        { url: 'https://workbuddy.ai/pricing', title: 'WorkBuddy Plans' },
        { url: 'https://github.com/org/repo/issues/435', title: 'Issue #435' }
      ]],
      ['t-fetch', [
        { url: 'https://workbuddy.ai/pricing', title: 'WorkBuddy Pricing Page' }
      ]]
    ]);

    const sources = collectTurnWebSources(timeline, timeline.length - 1, extra);
    expect(sources.map((s) => ({ url: s.url, originKind: s.originKind, title: s.title }))).toEqual([
      { url: 'https://workbuddy.ai/pricing', originKind: 'cited', title: 'WorkBuddy 国际版定价' },
      { url: 'https://openai.com/pricing', originKind: 'cited', title: 'OpenAI 定价' },
      { url: 'https://github.com/org/repo/issues/435', originKind: 'discovered', title: 'Issue #435' }
    ]);
  });

  it('renders an expandable sources drawer with external safe links', () => {
    const html = renderWebSourcesBarHtml([
      { url: 'https://workbuddy.ai/pricing', title: 'WorkBuddy 定价', host: 'workbuddy.ai', originKind: 'cited' },
      { url: 'https://openai.com/pricing', title: 'OpenAI 定价', host: 'openai.com', originKind: 'fetched' }
    ], escapeHtml);
    expect(html).toContain('data-source-count="2"');
    expect(html).toContain('2 个来源');
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
    expect(html).toContain('已引用');
    expect(html).toContain('已读取');
  });

  it('aggregates tool steps sorted by frequency for the session telemetry popover', () => {
    const timeline: TimelineItem[] = [
      item({ itemId: '1', kind: 'STATUS', toolName: 'web.search' }),
      item({ itemId: '2', kind: 'STATUS', toolName: 'web.fetch' }),
      item({ itemId: '3', kind: 'ERROR', status: 'ERROR', toolName: 'web.fetch' }),
      item({ itemId: '4', kind: 'STATUS', toolName: 'web.fetch' }),
      item({ itemId: '5', kind: 'STATUS', toolName: 'kernel.workspace_read' })
    ];
    expect(collectSessionToolBreakdown(timeline)).toEqual([
      { toolName: 'web.fetch', count: 3, failedCount: 1 },
      { toolName: 'web.search', count: 1, failedCount: 0 },
      { toolName: 'workspace.read', count: 1, failedCount: 0 }
    ]);
  });
});
