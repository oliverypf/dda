import { describe, expect, it } from 'vitest';
import {
  SUPERAGENT_COMPLETED_COLLAPSED_STORAGE_KEY,
  SUPERAGENT_DEFAULT_MODE_STORAGE_KEY,
  buildSuperagentConfigPayload,
  countSuperagentAttentionTickets,
  createSuperagentConfigDraft,
  formatSuperagentCompletedRailMeta,
  partitionSuperagentTickets,
  readSuperagentCompletedCollapsed,
  readSuperagentDefaultMode,
  resolveBottomComposerSuperagentThreadKey,
  shouldRouteBottomComposerToSuperagent,
  writeSuperagentCompletedCollapsed,
  writeSuperagentDefaultMode
} from '../domain/superagent';
import { renderSuperagentPage, renderSuperagentRailCompletedSection } from './superagent-panel';
import { desktopBridge } from '../services/desktopBridge';

describe('SuperAgent Desktop console & mock bridge', () => {
  it('renders Router composer, Mandate badges, worktree summary, and Fast/Pass-through decisions', () => {
    const draft = createSuperagentConfigDraft();
    const payload = buildSuperagentConfigPayload({
      ...draft,
      maxConcurrentWorkers: '5',
      allowedPathsText: 'src, docs'
    });
    expect(payload.maxConcurrentWorkers).toBe(5);
    expect(payload.allowedPaths).toEqual(['src', 'docs']);

    const tickets = [{
      ticketId: 'sa-1001',
      threadKey: 'local:default:t1',
      title: '重构路由模块',
      prompt: '重构路由模块',
      status: 'READY_FOR_REVIEW' as const,
      routerNote: '隔离分支就绪，请审阅并采纳',
      mandate: {
        schemaVersion: '1.0',
        policyVersion: 'mandate-sandbox-v1',
        workspacePath: 'C:\\repo',
        unboundProject: false,
        isolationMode: 'git_worktree' as const,
        allowedPaths: ['src'],
        allowedCapabilities: ['file.write', 'test.execute'],
        allowedCommands: ['node'],
        maxDurationMs: 1800000,
        maxRecoveryAttempts: 2,
        model: '',
        reasoningEffort: 'auto',
        authorizedBy: 'local-user',
        authorizedAtMs: 100
      },
      mandateDigest: 'sha256:abcdef0123456789',
      ddaThreadId: '',
      activeAssignmentId: '',
      worktree: {
        path: '.worktrees/sa-1001',
        branch: 'dda/sa-1001',
        startCommit: 'aaa',
        headCommit: 'bbb',
        changedFiles: ['src/router.ts'],
        diffStat: '1 file changed'
      },
      resultSummary: 'done',
      lastError: '',
      watchdogStrikes: 0,
      createdAtMs: 100,
      updatedAtMs: 200
    }];

    expect(countSuperagentAttentionTickets(tickets)).toBe(1);

    const html = renderSuperagentPage({
      tickets: [{
        ...tickets[0],
        channelMeta: {
          channel: 'github',
          githubOwner: 'acme',
          githubRepo: 'demo',
          githubIssueNumber: 42
        }
      }],
      threads: [{
        threadKey: 'local:default:t1',
        channel: 'local',
        conversationId: 'default',
        rootId: 't1',
        title: '重构路由模块',
        activeTicketId: 'sa-1001',
        messageCount: 2,
        lastMessagePreview: '补充测试',
        createdAtMs: 100,
        updatedAtMs: 200
      }],
      decisions: [{
        decisionId: 'dec-1',
        triggerId: 'trg-1',
        threadKey: 'local:default:t1',
        layer: 'THREAD_PASSTHROUGH',
        action: 'PASSTHROUGH_TO_WORKER',
        source: 'subscription',
        ticketId: 'sa-1001',
        routerNote: '直通工单',
        reasonCode: 'ACTIVE_SUBSCRIPTION_MATCH',
        createdAtMs: 200
      }],
      watchdogEvents: [],
      loading: false,
      busy: false,
      error: '',
      notice: '已直通',
      lastRouteBadge: 'Thread 订阅直通 · routerCalled=no',
      selectedThreadKey: 'local:default:t1',
      composerText: '',
      selectedWorkspace: '',
      allowedPathsText: 'src',
      configOpen: false,
      configDraft: draft,
      projects: [{ path: 'C:\\repo', label: 'repo' }]
    });

    expect(html).toContain('data-superagent-page');
    expect(html).toContain('sa-1001');
    expect(html).toContain('dda/sa-1001');
    expect(html).toContain('data-action="superagent-adopt"');
    expect(html).toContain('Thread 订阅直通');
    expect(html).toContain('Paths: src');
    expect(html).toContain('GitHub #42');
    expect(html).toContain('data-action="superagent-poll-channels"');
  });

  it('supports offline mock flow: Slow Router ticket -> Thread Pass-through -> Adopt', async () => {
    const first = await desktopBridge.superagentAction('submit', {
      text: '实现 SuperAgent 看板',
      threadKey: 'local:test:mock-thread',
      allowedPaths: ['desktop/src']
    });
    expect(first.ok).toBe(true);
    expect(first.route).toBe('SLOW_ROUTER');
    expect(first.ticket?.ticketId).toBeTruthy();

    const second = await desktopBridge.superagentAction('submit', {
      text: '顺便补充样式',
      threadKey: 'local:test:mock-thread'
    });
    expect(second.route).toBe('THREAD_PASSTHROUGH');
    expect(second.routerCalled).toBe(false);

    const adopted = await desktopBridge.superagentAction('adopt', {
      ticketId: first.ticket!.ticketId
    });
    expect(adopted.ok).toBe(true);
    expect(adopted.ticket?.status).toBe('COMPLETED');
  });

  it('persists bottom-composer SuperAgent default mode and computes routing/thread targets', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); }
    };

    expect(readSuperagentDefaultMode(null)).toBe(false);
    expect(readSuperagentDefaultMode(storage)).toBe(false);

    writeSuperagentDefaultMode(true, storage);
    expect(store.get(SUPERAGENT_DEFAULT_MODE_STORAGE_KEY)).toBe('1');
    expect(readSuperagentDefaultMode(storage)).toBe(true);

    writeSuperagentDefaultMode(false, storage);
    expect(store.get(SUPERAGENT_DEFAULT_MODE_STORAGE_KEY)).toBe('0');
    expect(readSuperagentDefaultMode(storage)).toBe(false);

    const throwingStorage = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); }
    };
    expect(readSuperagentDefaultMode(throwingStorage)).toBe(false);
    expect(() => writeSuperagentDefaultMode(true, throwingStorage)).not.toThrow();

    expect(shouldRouteBottomComposerToSuperagent({
      superagentDefaultMode: true,
      hasActiveClarification: false
    })).toBe(true);
    expect(shouldRouteBottomComposerToSuperagent({
      superagentDefaultMode: true,
      hasActiveClarification: true
    })).toBe(false);
    expect(shouldRouteBottomComposerToSuperagent({
      superagentDefaultMode: false,
      hasActiveClarification: false
    })).toBe(false);

    expect(resolveBottomComposerSuperagentThreadKey({
      activePage: 'workbench',
      selectedThreadKey: 'local:default:t1'
    })).toBeUndefined();
    expect(resolveBottomComposerSuperagentThreadKey({
      activePage: 'superagent',
      selectedThreadKey: '   '
    })).toBeUndefined();
    expect(resolveBottomComposerSuperagentThreadKey({
      activePage: 'superagent',
      selectedThreadKey: ' local:default:t1 '
    })).toBe('local:default:t1');
  });

  it('partitions completed tickets to the left rail and cleans up terminal card rendering', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); }
    };
    expect(readSuperagentCompletedCollapsed(null)).toBe(false);
    expect(readSuperagentCompletedCollapsed(storage)).toBe(false);
    writeSuperagentCompletedCollapsed(true, storage);
    expect(store.get(SUPERAGENT_COMPLETED_COLLAPSED_STORAGE_KEY)).toBe('1');
    expect(readSuperagentCompletedCollapsed(storage)).toBe(true);

    const baseMandate = {
      schemaVersion: '1.0',
      policyVersion: 'mandate-sandbox-v1',
      workspacePath: 'C:\\repo',
      unboundProject: false,
      isolationMode: 'git_worktree' as const,
      allowedPaths: ['.'],
      allowedCapabilities: ['file.write'],
      allowedCommands: ['node'],
      maxDurationMs: 1800000,
      maxRecoveryAttempts: 2,
      model: '',
      reasoningEffort: 'auto',
      authorizedBy: 'local-user',
      authorizedAtMs: 100
    };
    const nowMs = new Date(2026, 11, 27, 16, 0, 0).getTime();
    const completedAtMs = new Date(2026, 11, 27, 13, 36, 0).getTime();
    const tickets = [
      {
        ticketId: 'sa-active',
        threadKey: 'local:default:a',
        title: '进行中任务',
        prompt: '进行中任务',
        status: 'RUNNING' as const,
        routerNote: '执行中',
        mandate: baseMandate,
        mandateDigest: 'sha256:aaa',
        ddaThreadId: 'thr-a',
        activeAssignmentId: 'asgn-a',
        worktree: null,
        resultSummary: '',
        lastError: '',
        watchdogStrikes: 0,
        createdAtMs: 100,
        updatedAtMs: completedAtMs + 10_000
      },
      {
        ticketId: 'sa-done',
        threadKey: 'local:default:d',
        title: '写一个介绍dda的视频',
        prompt: '写一个介绍dda的视频',
        status: 'COMPLETED' as const,
        routerNote: '成果已采纳合并（2 个文件）',
        mandate: baseMandate,
        mandateDigest: 'sha256:ddd',
        ddaThreadId: 'thr-done',
        activeAssignmentId: '',
        worktree: {
          path: '.worktrees/sa-done',
          branch: 'dda/sub-sa-done',
          startCommit: 'aaa',
          headCommit: 'bbb',
          changedFiles: ['docs/a.html', 'docs/a.srt'],
          diffStat: '2 files changed'
        },
        resultSummary: '已合并 2 个文件到主工作区',
        lastError: 'Worker 进程 PID 7416 已退出但仍处于 RUNNING 状态',
        watchdogStrikes: 2,
        createdAtMs: 100,
        updatedAtMs: completedAtMs
      },
      {
        ticketId: 'sa-stopped',
        threadKey: 'local:default:s',
        title: '已取消任务',
        prompt: '已取消任务',
        status: 'STOPPED' as const,
        routerNote: '已停止',
        mandate: baseMandate,
        mandateDigest: 'sha256:sss',
        ddaThreadId: '',
        activeAssignmentId: '',
        worktree: {
          path: '.worktrees/sa-stopped',
          branch: 'dda/sub-sa-stopped',
          startCommit: 'aaa',
          headCommit: 'aaa',
          changedFiles: [],
          diffStat: ''
        },
        resultSummary: '',
        lastError: '用户手动停止',
        watchdogStrikes: 0,
        createdAtMs: 100,
        updatedAtMs: completedAtMs - 10_000
      }
    ];

    const parts = partitionSuperagentTickets(tickets);
    expect(parts.activeTickets.map((t) => t.ticketId)).toEqual(['sa-active']);
    expect(parts.completedTickets.map((t) => t.ticketId)).toEqual(['sa-done']);
    expect(parts.terminatedTickets.map((t) => t.ticketId)).toEqual(['sa-stopped']);
    expect(formatSuperagentCompletedRailMeta(tickets[1], nowMs)).toBe('合并 2 个文件 · 13:36');

    expect(renderSuperagentRailCompletedSection({
      tickets: [tickets[0]],
      collapsed: false,
      activePage: 'superagent'
    })).toBe('');

    const railExpanded = renderSuperagentRailCompletedSection({
      tickets,
      collapsed: false,
      activePage: 'workbench',
      activeThreadId: 'thr-done'
    });
    expect(railExpanded).toContain('data-superagent-rail-completed');
    expect(railExpanded).toContain('data-action="toggle-superagent-completed"');
    expect(railExpanded).toContain('data-action="open-superagent-completed"');
    expect(railExpanded).not.toContain('data-action="navigate"');
    expect(railExpanded).toContain('rail-superagent-ticket-row active');
    expect(railExpanded).toContain('写一个介绍dda的视频');

    const railCollapsed = renderSuperagentRailCompletedSection({
      tickets,
      collapsed: true,
      activePage: 'superagent'
    });
    expect(railCollapsed).toContain('aria-expanded="false"');
    expect(railCollapsed).not.toContain('open-superagent-completed');

    const pageHtml = renderSuperagentPage({
      tickets,
      threads: [],
      decisions: [],
      watchdogEvents: [],
      loading: false,
      busy: false,
      error: '',
      notice: '',
      lastRouteBadge: '',
      selectedThreadKey: '',
      inspectedTicketId: 'sa-done',
      composerText: '',
      selectedWorkspace: '',
      allowedPathsText: '.',
      configOpen: false,
      configDraft: createSuperagentConfigDraft(),
      projects: []
    });

    expect(pageHtml).toContain('进行中与待审工单（1）');
    expect(pageHtml).toContain('data-superagent-ticket="sa-active"');
    expect(pageHtml).not.toContain('data-superagent-ticket="sa-done"');
    expect(pageHtml).toContain('data-superagent-inspected="sa-done"');
    expect(pageHtml).not.toContain('PID 7416');
    expect(pageHtml).toContain('data-superagent-terminated');
    expect(pageHtml).toContain('已停止 / 失败记录（1）');
    expect(pageHtml).not.toContain('data-action="superagent-discard"');
  });
});
