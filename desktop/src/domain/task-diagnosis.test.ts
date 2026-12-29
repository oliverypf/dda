import { describe, expect, it } from 'vitest';
import type { TaskDiagnosticPreview, ThreadDiagnosticErrorSummary, ThreadReadModel } from './models';
import {
  buildDiagnosisFixTaskPrompt,
  buildDiagnosisRsiTaskPrompt,
  buildRsiMemoryProposalFromReport,
  buildRsiMemoryProposalFromSuggestion,
  buildRsiSkillDraftFromReport,
  buildRsiSkillDraftFromSuggestion,
  buildTaskDiagnosisDisplayPrompt,
  buildTaskDiagnosisPrompt,
  extractDiagnosisReportShortcuts,
  formatRsiOffloopCandidateCard,
  isRsiMemoryStatementProposed,
  isRsiSkillDraftSaved,
  readRsiPersistedLedger,
  reconcileRsiLedgerWithMemories,
  reconcileRsiLedgerWithSkills,
  recordRsiMemoryInLedger,
  recordRsiSkillInLedger,
  removeRsiMemoryFromLedger,
  removeRsiSkillFromLedger,
  RSI_PERSISTED_LEDGER_STORAGE_KEY,
  writeRsiPersistedLedger,
  diagnosisThreadErrorBadge,
  diagnosisThreadStateBadge,
  filterDiagnosableThreads,
  formatDiagnosticFirstFailureLine,
  hasThreadErrors,
  isAttentionThread,
  mergeDiagnosticPreviewErrorSummary,
  resolveDiagnosisModelOptions,
  resolveDiagnosisTargetWorkspace,
  summarizeDiagnosisErrorCodes,
  summarizeDiagnosticPreview,
  threadDiagnosticErrorCodes
} from './task-diagnosis';

const makeThread = (overrides: Partial<ThreadReadModel>): ThreadReadModel => ({
  id: 'thread-default',
  title: '默认任务',
  cwd: 'C:/Projects/alpha',
  state: 'COMPLETED',
  createdAtMs: 1_000,
  updatedAtMs: 2_000,
  turnCount: 2,
  ...overrides
});

describe('task-diagnosis domain helpers', () => {
  it('detects attention threads and computes state badges', () => {
    const failed = makeThread({ id: 't-fail', state: 'FAILED' });
    const paused = makeThread({ id: 't-pause', state: 'PAUSED' });
    const blocked = makeThread({
      id: 't-block',
      state: 'IDLE',
      recoveryBlock: { reasonCode: 'SIDE_EFFECT_OUTCOME_UNCERTAIN', stepIds: ['step-1'] }
    });
    const ok = makeThread({ id: 't-ok', state: 'COMPLETED' });

    expect(isAttentionThread(failed)).toBe(true);
    expect(isAttentionThread(paused)).toBe(true);
    expect(isAttentionThread(blocked)).toBe(true);
    expect(isAttentionThread(ok)).toBe(false);

    expect(diagnosisThreadStateBadge(failed)).toEqual({ label: '失败', tone: 'failed' });
    expect(diagnosisThreadStateBadge(blocked)).toEqual({ label: '中断待恢复', tone: 'failed' });
    expect(diagnosisThreadStateBadge(paused)).toEqual({ label: '已暂停', tone: 'pending' });
    expect(diagnosisThreadStateBadge(ok)).toEqual({ label: '已完成', tone: 'active' });
  });

  it('filters and prioritizes diagnosable threads cleanly', () => {
    const threads: ThreadReadModel[] = [
      makeThread({ id: 't-1', title: '完成任务', cwd: 'C:/Projects/alpha', state: 'COMPLETED', updatedAtMs: 5000 }),
      makeThread({ id: 't-2', title: '暂停任务', cwd: 'C:/Projects/beta', state: 'PAUSED', updatedAtMs: 4000 }),
      makeThread({ id: 't-3', title: '打包失败任务', cwd: 'C:/Projects/alpha', state: 'FAILED', updatedAtMs: 3000 })
    ];

    const attention = filterDiagnosableThreads(threads, { filter: 'attention' });
    expect(attention.map((t) => t.id)).toEqual(['t-3', 't-2']);

    const projectOnly = filterDiagnosableThreads(threads, {
      filter: 'current_project',
      currentProjectCwd: 'C:/Projects/alpha'
    });
    expect(projectOnly.map((t) => t.id)).toEqual(['t-1', 't-3']);

    const searched = filterDiagnosableThreads(threads, {
      filter: 'all',
      query: '打包'
    });
    expect(searched.map((t) => t.id)).toEqual(['t-3']);
  });

  it('filters all threads containing internal errors regardless of final state', () => {
    const threads: ThreadReadModel[] = [
      makeThread({ id: 't-completed-err', title: '编译exe', cwd: 'C:/Projects/alpha', state: 'COMPLETED', updatedAtMs: 6000 }),
      makeThread({ id: 't-running-err', title: '问题定位', cwd: 'C:/Projects/alpha', state: 'RUNNING', updatedAtMs: 5500 }),
      makeThread({ id: 't-paused-clean', title: '等待审批', cwd: 'C:/Projects/alpha', state: 'PAUSED', updatedAtMs: 5000 }),
      makeThread({ id: 't-failed', title: '打包失败', cwd: 'C:/Projects/alpha', state: 'FAILED', updatedAtMs: 4000 }),
      makeThread({ id: 't-clean', title: '正常完成', cwd: 'C:/Projects/alpha', state: 'COMPLETED', updatedAtMs: 3000 })
    ];
    const errorSummaries: Record<string, ThreadDiagnosticErrorSummary> = {
      't-completed-err': {
        hasErrors: true,
        errorCount: 3,
        hardFailureCount: 2,
        failedRunCount: 0,
        leaseFailureCount: 0,
        subagentFailureCount: 1,
        verificationFailureCount: 0,
        latestErrorCode: 'EXECUTOR_RESULT_FAILED'
      },
      't-running-err': {
        hasErrors: true,
        errorCount: 2,
        hardFailureCount: 2,
        failedRunCount: 0,
        leaseFailureCount: 0,
        subagentFailureCount: 0,
        verificationFailureCount: 0
      }
    };

    expect(hasThreadErrors(threads[0], errorSummaries['t-completed-err'])).toBe(true);
    expect(hasThreadErrors(threads[2], errorSummaries['t-paused-clean'])).toBe(false);
    expect(isAttentionThread(threads[0], errorSummaries['t-completed-err'])).toBe(true);

    // errors filter includes FAILED + completed/running with internal errors, newest first
    const withErrors = filterDiagnosableThreads(threads, { filter: 'errors', errorSummaries });
    expect(withErrors.map((t) => t.id)).toEqual(['t-completed-err', 't-running-err', 't-failed']);

    // attention filter includes internal-error completed tasks too, prioritized after FAILED
    const attention = filterDiagnosableThreads(threads, { filter: 'attention', errorSummaries });
    expect(attention.map((t) => t.id)).toEqual(['t-failed', 't-completed-err', 't-running-err', 't-paused-clean']);

    // search matches latestErrorCode as well
    const byCode = filterDiagnosableThreads(threads, {
      filter: 'errors',
      query: 'EXECUTOR_RESULT_FAILED',
      errorSummaries
    });
    expect(byCode.map((t) => t.id)).toEqual(['t-completed-err']);

    const badge = diagnosisThreadErrorBadge(errorSummaries['t-completed-err']);
    expect(badge?.label).toBe('含 3 处错误');
    expect(badge?.title).toContain('工具/命令硬失败 2 次');
    expect(badge?.title).toContain('子Agent失败 1 次');
    expect(badge?.title).toContain('EXECUTOR_RESULT_FAILED');
    expect(diagnosisThreadErrorBadge(undefined)).toBeUndefined();

    const merged = mergeDiagnosticPreviewErrorSummary(undefined, {
      ok: true,
      threadId: 't-clean',
      runCount: 1,
      totalActionFailed: 2,
      totalHardFailures: 2,
      warnings: [],
      preliminarySignals: [{ code: 'TOOL_OR_COMMAND_HARD_FAILURE', severity: 'HIGH', summary: '2次硬失败' }],
      runs: []
    });
    expect(merged?.hasErrors).toBe(true);
    expect(merged?.hardFailureCount).toBe(2);
    expect(merged?.errorCount).toBe(2);
  });

  it('summarizes error codes by task count and filters tasks by selected error code', () => {
    const threads: ThreadReadModel[] = [
      makeThread({ id: 't-1', title: '构建失败', updatedAtMs: 5000, state: 'FAILED' }),
      makeThread({ id: 't-2', title: '编译曾报错', updatedAtMs: 4000, state: 'COMPLETED' }),
      makeThread({
        id: 't-3',
        title: '副作用中断',
        updatedAtMs: 3000,
        state: 'FAILED',
        recoveryBlock: { reasonCode: 'SIDE_EFFECT_OUTCOME_UNCERTAIN', stepIds: ['s1'] }
      }),
      makeThread({ id: 't-4', title: '正常完成', updatedAtMs: 2000, state: 'COMPLETED' })
    ];
    const errorSummaries: Record<string, ThreadDiagnosticErrorSummary> = {
      't-1': {
        hasErrors: true,
        errorCount: 3,
        hardFailureCount: 2,
        failedRunCount: 1,
        leaseFailureCount: 0,
        subagentFailureCount: 0,
        verificationFailureCount: 0,
        latestErrorCode: 'MODEL_HTTP_429',
        errorCodes: ['EXECUTOR_RESULT_FAILED', 'MODEL_HTTP_429', 'EXECUTOR_RESULT_FAILED']
      },
      't-2': {
        hasErrors: true,
        errorCount: 2,
        hardFailureCount: 1,
        failedRunCount: 0,
        leaseFailureCount: 0,
        subagentFailureCount: 1,
        verificationFailureCount: 0,
        latestErrorCode: 'SUBAGENT_TIMEOUT',
        errorCodes: ['EXECUTOR_RESULT_FAILED', 'SUBAGENT_TIMEOUT']
      }
    };

    expect(threadDiagnosticErrorCodes(threads[0], errorSummaries['t-1'])).toEqual([
      'EXECUTOR_RESULT_FAILED',
      'MODEL_HTTP_429'
    ]);

    const counts = summarizeDiagnosisErrorCodes(threads, errorSummaries);
    expect(counts).toEqual([
      { code: 'EXECUTOR_RESULT_FAILED', taskCount: 2 },
      { code: 'MODEL_HTTP_429', taskCount: 1 },
      { code: 'SIDE_EFFECT_OUTCOME_UNCERTAIN', taskCount: 1 },
      { code: 'SUBAGENT_TIMEOUT', taskCount: 1 }
    ]);

    // error_code tab with no specific code selected lists all tasks that have any error code
    const allCoded = filterDiagnosableThreads(threads, {
      filter: 'error_code',
      errorSummaries
    });
    expect(allCoded.map((t) => t.id)).toEqual(['t-1', 't-2', 't-3']);

    // Selecting a specific error code filters down to tasks containing that code (even if non-latest)
    const executorFailed = filterDiagnosableThreads(threads, {
      filter: 'error_code',
      errorCode: 'EXECUTOR_RESULT_FAILED',
      errorSummaries
    });
    expect(executorFailed.map((t) => t.id)).toEqual(['t-1', 't-2']);

    // Combining errorCode with search query further narrows results
    const narrowed = filterDiagnosableThreads(threads, {
      filter: 'error_code',
      errorCode: 'EXECUTOR_RESULT_FAILED',
      query: '编译',
      errorSummaries
    });
    expect(narrowed.map((t) => t.id)).toEqual(['t-2']);

    // Free-text search also matches non-latest error codes
    const searchNonLatest = filterDiagnosableThreads(threads, {
      filter: 'all',
      query: 'EXECUTOR_RESULT_FAILED',
      errorSummaries
    });
    expect(searchNonLatest.map((t) => t.id)).toEqual(['t-1', 't-2']);

    // Preview merge preserves existing errorCodes and appends run failure codes
    const mergedWithPreview = mergeDiagnosticPreviewErrorSummary(errorSummaries['t-2'], {
      ok: true,
      threadId: 't-2',
      runCount: 1,
      totalActionFailed: 1,
      totalHardFailures: 1,
      warnings: [],
      preliminarySignals: [],
      runs: [
        {
          runId: 'run-preview-1',
          state: 'FAILED',
          isLive: false,
          eventCount: 5,
          latestSequence: 5,
          firstEventAtMs: 1000,
          lastEventAtMs: 2000,
          durationMs: 1000,
          actionFailedCount: 1,
          hardFailureCount: 1,
          taskFailed: { code: 'TASK_VERIFICATION_FAILED' }
        }
      ]
    });
    expect(mergedWithPreview?.errorCodes).toEqual([
      'EXECUTOR_RESULT_FAILED',
      'SUBAGENT_TIMEOUT',
      'TASK_VERIFICATION_FAILED'
    ]);
  });

  it('builds structured prompts and concise display prompts for standard and deep diagnosis', () => {
    const thread = makeThread({ id: 'thread-abc123', title: '安装依赖超时', state: 'FAILED' });
    const prompt = buildTaskDiagnosisPrompt({
      thread,
      runId: 'run-99',
      depth: 'deep',
      modelId: 'claude-opus-4',
      symptom: '弹窗报网络重置',
      hasImages: true
    });
    expect(prompt.startsWith('问题定位：「安装依赖超时」')).toBe(true);
    expect(prompt).toContain('diagnostics.diagnose_task');
    expect(prompt).toContain('thread-abc123');
    expect(prompt).toContain('run-99');
    expect(prompt).toContain('depth: "deep"');
    expect(prompt).toContain('指定定位模型：claude-opus-4');
    expect(prompt).toContain('modelId: "claude-opus-4"');
    expect(prompt).toContain('弹窗报网络重置');
    expect(prompt).toContain('截图');
    expect(prompt).toContain('RSI 改进建议');
    expect(prompt).toContain('offloop');
    expect(prompt).toContain('可代码修复');
    expect(prompt).toContain('不可修复的外部问题');
    expect(prompt).toContain('手打定位结论');
    expect(prompt).toContain('小于 50 字');
    expect(prompt).toContain('手打 RSI 改进');
    expect(prompt).toContain('不超过 50 字');

    const display = buildTaskDiagnosisDisplayPrompt({
      thread,
      depth: 'deep',
      modelId: 'claude-opus-4',
      symptom: '弹窗报网络重置'
    });
    expect(display).toContain('深度定位 · claude-opus-4');
    expect(display).toContain('安装依赖超时');
    expect(display).toContain('弹窗报网络重置');

    const shortcuts = extractDiagnosisReportShortcuts([
      '# DDA 任务问题根因定位报告（已脱敏）',
      '',
      '## 最终结论（手打速记版）',
      '- **问题性质**：不可代码修复',
      '- **手打定位结论**：`联网读取超时，属外部网络环境问题`',
      '- **手打 RSI 改进**：`补齐web.fetch结构化错误码与同URL熔断回归单测`'
    ].join('\n'));
    expect(shortcuts).toEqual({
      isDiagnosisReport: true,
      hasActionableRsi: true,
      shortRootCause: '联网读取超时，属外部网络环境问题',
      shortRsi: '补齐web.fetch结构化错误码与同URL熔断回归单测'
    });
    expect(extractDiagnosisReportShortcuts('普通回复内容')).toEqual({ isDiagnosisReport: false });

    const fixableReport = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '',
      '## 3. 根因定位结论',
      '- 重点模块：`runtime/src/web-lookup.mjs:14` 与 `runtime/src/controlled-tools.mjs:1357-1486`',
      '',
      '## 5. 最小复现线索与修复建议',
      '- 调整超时阈值并补回归单测。',
      '',
      '## 最终结论（手打速记版）',
      '- **问题性质**：可代码修复（外部触发 + DDA 侧可修）',
      '- **手打定位结论**：web.fetch 12s 超时，多站超时已降级检索完成',
      '- **手打 RSI 改进**：联网护栏优化连接/读取超时阈值并补单测'
    ].join('\n');
    const fixableShortcuts = extractDiagnosisReportShortcuts(fixableReport);
    expect(fixableShortcuts).toEqual({
      isDiagnosisReport: true,
      isCodeFixable: true,
      hasActionableRsi: true,
      shortRootCause: 'web.fetch 12s 超时，多站超时已降级检索完成',
      shortRsi: '联网护栏优化连接/读取超时阈值并补单测',
      targetFiles: ['runtime/src/web-lookup.mjs', 'runtime/src/controlled-tools.mjs']
    });
    const fixPrompt = buildDiagnosisFixTaskPrompt(fixableReport, fixableShortcuts);
    expect(fixPrompt).toContain('请根据以下 DDA 本机问题定位结论修复对应代码');
    expect(fixPrompt).toContain('`runtime/src/web-lookup.mjs`');
    expect(fixPrompt).toContain('`runtime/src/controlled-tools.mjs`');
    expect(fixPrompt).toContain('## 3. 根因定位结论');
    expect(fixPrompt).toContain('## 5. 最小复现线索与修复建议');
  });

  it('builds deduplicated diagnosis model options from selected, default, catalog, and configured models', () => {
    const options = resolveDiagnosisModelOptions({
      selectedModelId: 'gpt-5-mini',
      defaultModelId: 'gpt-5',
      catalogModels: [
        { id: 'gpt-5', displayName: 'GPT-5' },
        { id: 'claude-opus-4', displayName: 'Claude Opus 4' },
        { id: 'gpt-5-mini' }
      ],
      configuredModels: ['gpt-5', 'deepseek-reasoner']
    });
    expect(options).toEqual([
      { id: 'gpt-5-mini', label: 'gpt-5-mini' },
      { id: 'gpt-5', label: 'GPT-5 (gpt-5)' },
      { id: 'claude-opus-4', label: 'Claude Opus 4 (claude-opus-4)' },
      { id: 'deepseek-reasoner', label: 'deepseek-reasoner' }
    ]);
  });

  it('summarizes offline diagnostic previews', () => {
    const preview: TaskDiagnosticPreview = {
      ok: true,
      threadId: 'thread-1',
      runCount: 2,
      totalActionFailed: 1,
      totalHardFailures: 1,
      warnings: [],
      preliminarySignals: [
        { code: 'MODEL_OR_TRANSPORT_FAILURE', severity: 'HIGH', summary: 'HTTP 429 限流' }
      ],
      rsiSuggestions: [
        {
          id: 'rsi-transport-resilience',
          dimension: 'HARNESS_GUARD',
          dimensionLabel: 'Harness 护栏/容错',
          priority: 'HIGH',
          title: '强化模型限流退避与断点续跑',
          suggestion: '增加跨会话冷却与备选路由降级。',
          shortNote: '传输容错：强化HTTP 429退避冷却、备选路由提示与断点续跑并补单测。',
          verificationProbe: '模拟 429 验证冷却与恢复。'
        }
      ],
      runs: [
        {
          runId: 'run-1',
          state: 'FAILED',
          isLive: false,
          eventCount: 10,
          latestSequence: 10,
          firstEventAtMs: 1000,
          lastEventAtMs: 2000,
          durationMs: 1000,
          actionFailedCount: 1,
          hardFailureCount: 1,
          taskFailed: { code: 'MODEL_HTTP_429', httpStatus: 429 },
          processLogs: [{ outputDigest: 'sha256:abc', command: 'npm', exitCode: 1 }]
        }
      ],
      hostLogs: {
        logDirAvailable: true,
        scannedFiles: ['desktop-20261215.log'],
        matchedCount: 3,
        truncated: false
      },
      offlineHandoffMarkdown: '# 离线报告'
    };

    const summary = summarizeDiagnosticPreview(preview);
    expect(summary.headline).toContain('MODEL_HTTP_429');
    expect(summary.statsLine).toContain('共 2 次运行');
    expect(summary.statsLine).toContain('硬失败 1 次');
    expect(summary.statsLine).toContain('进程日志 1 份');
    expect(summary.statsLine).toContain('宿主日志命中 3 条');
    expect(summary.statsLine).toContain('RSI 建议 1 条');
    expect(summary.hasOfflineReport).toBe(true);
    expect(summary.rsiSuggestions).toHaveLength(1);
    expect(summary.rsiSuggestions[0].dimensionLabel).toBe('Harness 护栏/容错');
    expect(summary.rsiShortNote).toBe('传输容错：强化HTTP 429退避冷却、备选路由提示与断点续跑并补单测。');
    expect(summary.rsiShortNote.length).toBeLessThanOrEqual(50);
  });

  it('resolves the diagnosis target workspace to stay under the original task project and working directory', () => {
    // Regular project task keeps exact cwd first and saved project path as fallback
    expect(resolveDiagnosisTargetWorkspace({
      threadId: 'thread-beta',
      cwd: 'C:/Projects/beta/sub',
      savedProjectPath: 'C:/Projects/beta'
    })).toEqual({
      unboundProject: false,
      candidatePaths: ['C:/Projects/beta/sub', 'C:/Projects/beta'],
      projectRootPath: 'C:/Projects/beta'
    });

    // Deduplicates identical cwd and saved project path (case-insensitive on Windows)
    expect(resolveDiagnosisTargetWorkspace({
      threadId: 'thread-beta-same',
      cwd: 'C:\\Projects\\Beta',
      savedProjectPath: 'c:/projects/beta'
    })).toEqual({
      unboundProject: false,
      candidatePaths: ['C:\\Projects\\Beta'],
      projectRootPath: 'c:/projects/beta'
    });

    // Linked task worktree prefers exact worktree first, then falls back to main checkout
    expect(resolveDiagnosisTargetWorkspace({
      threadId: 'thread-wt',
      cwd: 'C:\\Projects\\alpha.worktrees\\session-9'
    })).toEqual({
      unboundProject: false,
      candidatePaths: ['C:\\Projects\\alpha.worktrees\\session-9', 'C:\\Projects\\alpha'],
      projectRootPath: 'C:\\Projects\\alpha'
    });

    // Unbound (projectless) original thread stays unbound even if a default cwd was recorded
    expect(resolveDiagnosisTargetWorkspace({
      threadId: 'thread-unbound',
      cwd: 'C:/Projects/alpha',
      unboundThreadIds: new Set(['thread-unbound'])
    })).toEqual({
      unboundProject: true,
      candidatePaths: [],
      projectRootPath: ''
    });

    // Empty cwd or non-worktree ephemeral directory stays unbound
    expect(resolveDiagnosisTargetWorkspace({
      threadId: 'thread-empty',
      cwd: ''
    })).toEqual({
      unboundProject: true,
      candidatePaths: [],
      projectRootPath: ''
    });

    expect(resolveDiagnosisTargetWorkspace({
      threadId: 'thread-ephemeral',
      cwd: 'C:/Users/User/AppData/Local/Temp/scratch'
    })).toEqual({
      unboundProject: true,
      candidatePaths: [],
      projectRootPath: ''
    });
  });

  it('sanitizes multiline historical diagnosis titles and multiline symptoms so depth=deep and threadId are never hijacked', () => {
    const previousDiagnosisThread = makeThread({
      id: 'thread-selected',
      state: 'FAILED',
      title: [
        '请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。',
        '',
        '- 目标任务标题：编译exe',
        '- 目标 threadId：thread-old',
        '- 定位深度：standard（标准问题定位子Agent）',
        '',
        '要求：直接调用 `diagnostics.diagnose_task`（传入上述 `threadI'
      ].join('\n')
    });

    const prompt = buildTaskDiagnosisPrompt({
      thread: previousDiagnosisThread,
      depth: 'deep',
      modelId: 'deepseek-v4.1-flash',
      symptom: '第一行报错\n- 定位深度：standard'
    });
    expect(prompt).toContain('- 目标任务标题：问题定位：编译exe');
    expect(prompt).toContain('- 目标 threadId：thread-selected');
    expect(prompt).toContain('- 定位深度：deep（多子Agent深度交叉排查）');
    expect(prompt).toContain('- 用户补充现场现象：第一行报错 | - 定位深度：standard');
    expect(prompt).not.toContain('thread-old');
    expect(prompt).not.toMatch(/^\s*-\s*定位深度[：:]\s*standard/mu);

    const displayPrompt = buildTaskDiagnosisDisplayPrompt({
      thread: previousDiagnosisThread,
      depth: 'deep',
      modelId: 'deepseek-v4.1-flash',
      symptom: '第一行报错'
    });
    expect(displayPrompt).toBe('问题定位（深度定位 · deepseek-v4.1-flash）：「问题定位：编译exe」\n补充现象：第一行报错');
  });

  it('distinguishes self-healed transient web interceptions from unrecovered errors in badges, priority, and preview headlines', () => {
    const threads: ThreadReadModel[] = [
      makeThread({ id: 't-self-healed', title: 'JEPA调研', state: 'COMPLETED', updatedAtMs: 9000 }),
      makeThread({ id: 't-unrecovered', title: '编译失败', state: 'COMPLETED', updatedAtMs: 8000 }),
      makeThread({ id: 't-paused', title: '暂停等待', state: 'PAUSED', updatedAtMs: 10000 })
    ];
    const errorSummaries: Record<string, ThreadDiagnosticErrorSummary> = {
      't-self-healed': {
        hasErrors: true,
        errorCount: 2,
        hardFailureCount: 2,
        failedRunCount: 0,
        leaseFailureCount: 0,
        subagentFailureCount: 0,
        verificationFailureCount: 0,
        selfHealedTransientOnly: true,
        latestErrorCode: 'WEB_SOURCE_CHALLENGE',
        errorCodes: ['WEB_SOURCE_CHALLENGE']
      },
      't-unrecovered': {
        hasErrors: true,
        errorCount: 1,
        hardFailureCount: 1,
        failedRunCount: 0,
        leaseFailureCount: 0,
        subagentFailureCount: 0,
        verificationFailureCount: 0,
        latestErrorCode: 'EXECUTOR_RESULT_FAILED',
        errorCodes: ['EXECUTOR_RESULT_FAILED']
      }
    };

    const selfHealedBadge = diagnosisThreadErrorBadge(errorSummaries['t-self-healed']);
    expect(selfHealedBadge).toMatchObject({
      label: '已自愈 (2次拦截)',
      tone: 'self_healed'
    });
    expect(selfHealedBadge?.title).toContain('任务已换源/降级自愈完成');

    const unrecoveredBadge = diagnosisThreadErrorBadge(errorSummaries['t-unrecovered']);
    expect(unrecoveredBadge?.label).toBe('含 1 处错误');
    expect(unrecoveredBadge?.tone).toBe('failed');

    const attention = filterDiagnosableThreads(threads, { filter: 'attention', errorSummaries });
    expect(attention.map((t) => t.id)).toEqual(['t-unrecovered', 't-self-healed', 't-paused']);

    const selfHealedPreviewSummary = summarizeDiagnosticPreview({
      ok: true,
      threadId: 't-self-healed',
      runCount: 1,
      totalActionFailed: 3,
      totalHardFailures: 2,
      warnings: [],
      preliminarySignals: [{ code: 'WEB_NETWORK_FAILURE', severity: 'HIGH', summary: '联网失败' }],
      runs: [
        {
          runId: 'run-jepa-1',
          state: 'SUCCEEDED',
          isLive: false,
          eventCount: 100,
          latestSequence: 100,
          firstEventAtMs: 1000,
          lastEventAtMs: 5000,
          durationMs: 4000,
          actionFailedCount: 3,
          hardFailureCount: 2
        }
      ]
    });
    expect(selfHealedPreviewSummary.headline).toBe('检测到 2 次外部联网拦截/失败（任务已自愈完成）');
  });

  it('builds actionable RSI evolution tasks, disabled skill drafts, workspace memory proposals, and offloop cards', () => {
    const actionableReport = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 3. 根因定位结论',
      '- **问题性质**：不可代码修复（外部 429 限流）',
      '## 6. RSI 改进建议（递归自我改进 / 防复发演进）',
      '- **[HIGH][Harness 护栏/容错] 强化限流冷却退避**：跨会话共享冷却',
      '## 最终结论（手打速记版）',
      '- **问题性质**：不可代码修复（外部 429 限流）',
      '- **手打定位结论**：无需改代码：上游 HTTP 429 限流',
      '- **手打 RSI 改进**：传输容错：强化 429 退避冷却并补模拟断流单测。'
    ].join('\n');
    const shortcuts = extractDiagnosisReportShortcuts(actionableReport);
    expect(shortcuts.hasActionableRsi).toBe(true);
    expect(shortcuts.rsiSectionExcerpt).toContain('强化限流冷却退避');

    const noRsiReport = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 最终结论（手打速记版）',
      '- **手打 RSI 改进**：无需 RSI 改造：未见系统性缺陷。'
    ].join('\n');
    expect(extractDiagnosisReportShortcuts(noRsiReport).hasActionableRsi).toBeUndefined();

    const reportTaskPrompt = buildDiagnosisRsiTaskPrompt(actionableReport);
    expect(reportTaskPrompt).toContain('RSI 演进目标：传输容错');

    const reportSkill = buildRsiSkillDraftFromReport(actionableReport);
    expect(reportSkill.enabled).toBe(false);
    expect(reportSkill.skillId).toMatch(/^[a-z0-9][a-z0-9_-]{1,63}$/u);
    expect(reportSkill.roles).toEqual(['planner', 'executor', 'critic']);

    const reportMemory = buildRsiMemoryProposalFromReport(actionableReport);
    expect(reportMemory.scope).toBe('workspace');
    expect(reportMemory.statement).toContain('强化 429 退避冷却');

    const suggestion = {
      id: 'rsi-patch-context-grounding',
      signatureKey: 'patch:context-grounding',
      dimension: 'HARNESS_GUARD' as const,
      dimensionLabel: 'Harness 护栏/容错',
      priority: 'HIGH' as const,
      title: '补丁失配行号引导',
      suggestion: '返回 nearestMatches 并在重试前分段读取。',
      targetSurface: 'runtime/src/text-patch.mjs',
      verificationProbe: '构造行偏移失配单测。'
    };
    const skillDraft = buildRsiSkillDraftFromSuggestion(suggestion, { affectedThreadCount: 3 });
    expect(skillDraft.enabled).toBe(false);
    expect(skillDraft.skillId).toBe('rsi-patch-context-grounding');
    expect(skillDraft.instructions).toContain('跨 3 个任务复发');

    const memProposal = buildRsiMemoryProposalFromSuggestion(suggestion);
    expect(memProposal.scope).toBe('workspace');
    expect(memProposal.sensitivity).toBe('INTERNAL');

    const offloopCard = formatRsiOffloopCandidateCard(suggestion, { affectedThreadCount: 3, impactScore: 41 });
    expect(offloopCard).toContain('REVIEW_REQUIRED_NOT_AUTO_APPLIED');
    expect(offloopCard).toContain('patch:context-grounding');
  });

  it('formats firstFailureAnchor cleanly when present on preview', () => {
    expect(formatDiagnosticFirstFailureLine(undefined)).toBe('');
    expect(formatDiagnosticFirstFailureLine({
      ok: true,
      runCount: 1,
      totalActionFailed: 1,
      totalHardFailures: 1,
      warnings: [],
      preliminarySignals: [],
      runs: [],
      firstFailureAnchor: {
        runId: 'run-1',
        sequence: 7,
        tool: 'web.fetch',
        errorCode: 'WEB_REQUEST_TIMEOUT',
        summary: 'headers timeout after 12000ms'
      }
    })).toBe('首因锚点：seq=7 web.fetch · WEB_REQUEST_TIMEOUT · headers timeout after 12000ms');
  });

  it('generates distinct skillIds for pure-Chinese reports while preserving long ASCII slugs', () => {
    const reportA = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 最终结论（手打速记版）',
      '- **手打 RSI 改进**：完善中文编码回退保护避免终端崩溃。'
    ].join('\n');
    const reportB = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 最终结论（手打速记版）',
      '- **手打 RSI 改进**：增强参数校验错误提示并给出邻近字段。'
    ].join('\n');
    const reportAscii = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 最终结论（手打速记版）',
      '- **手打 RSI 改进**：shell 默认注入 PYTHONUTF8；presentation 示例须给合法字段'
    ].join('\n');
    const skillA = buildRsiSkillDraftFromReport(reportA);
    const skillB = buildRsiSkillDraftFromReport(reportB);
    const skillAscii = buildRsiSkillDraftFromReport(reportAscii);
    expect(skillA.skillId).not.toBe('rsi-report');
    expect(skillB.skillId).not.toBe('rsi-report');
    expect(skillA.skillId).not.toBe(skillB.skillId);
    expect(skillAscii.skillId).toBe('rsi-report-shell-pythonutf8-pr');
  });

  it('persists, reconciles, matches, and removes RSI skill and memory ledger entries', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); }
    };

    let ledger = readRsiPersistedLedger(storage);
    expect(ledger).toEqual({ skills: [], memories: [] });

    ledger = recordRsiSkillInLedger(ledger, { skillId: 'rsi-report-abc123', name: '[RSI] 中文护栏' }, 100);
    ledger = recordRsiMemoryInLedger(ledger, 'RSI 防复发约束： 加 429 退避冷却', 'mem-1', 200);
    writeRsiPersistedLedger(ledger, storage);
    expect(store.has(RSI_PERSISTED_LEDGER_STORAGE_KEY)).toBe(true);

    const reloaded = readRsiPersistedLedger(storage);
    expect(isRsiSkillDraftSaved({ skillId: 'rsi-report-abc123', name: '[RSI] 中文护栏' }, { ledger: reloaded })).toBe(true);
    // Legacy 'rsi-report' ID must only match by name, never cause false positives for unrelated reports
    expect(isRsiSkillDraftSaved({ skillId: 'rsi-report', name: '[RSI] 不相关报告' }, { ledger: recordRsiSkillInLedger(reloaded, { skillId: 'rsi-report', name: '[RSI] 旧报告' }) })).toBe(false);
    expect(isRsiSkillDraftSaved({ skillId: 'rsi-report', name: '[RSI] 旧报告' }, { ledger: recordRsiSkillInLedger(reloaded, { skillId: 'rsi-report', name: '[RSI] 旧报告' }) })).toBe(true);
    expect(isRsiSkillDraftSaved({ skillId: 'rsi-patch-context', name: '[RSI] 补丁' }, { ledger: { skills: [], memories: [] }, alreadyCoveredSkillId: 'rsi-patch-context' })).toBe(true);

    expect(isRsiMemoryStatementProposed('RSI 防复发约束：加 429 退避冷却', { ledger: reloaded })).toBe(false);
    expect(isRsiMemoryStatementProposed('RSI 防复发约束： 加 429 退避冷却', { ledger: reloaded })).toBe(true);
    expect(isRsiMemoryStatementProposed('RSI 防复发约束：  加 429 退避冷却 ', {
      ledger: reloaded,
      runtimeMemories: [{ memoryId: 'mem-1', statement: 'RSI 防复发约束： 加 429 退避冷却', status: 'RETRACTED' }]
    })).toBe(false);
    expect(isRsiMemoryStatementProposed('RSI 防复发约束： 加 429 退避冷却', {
      ledger: reloaded,
      runtimeMemories: [
        { memoryId: 'mem-1', statement: 'RSI 防复发约束： 加 429 退避冷却', status: 'REJECTED' },
        { memoryId: 'mem-2', statement: 'RSI 防复发约束： 加 429 退避冷却', status: 'VERIFIED' }
      ]
    })).toBe(true);
    expect(isRsiMemoryStatementProposed('RSI 防复发约束： 加 429 退避冷却', {
      ledger: reloaded,
      runtimeMemories: [{ memoryId: 'mem-3', statement: 'RSI 防复发约束： 加 429 退避冷却', status: 'ACTIVE' }]
    })).toBe(true);

    // Reconcile skills: adds user RSI skills, prunes missing entries only when builtin skills are present
    const addedNoBuiltin = reconcileRsiLedgerWithSkills(reloaded, [
      { id: 'rsi-extra', name: '[RSI] 额外规则', source: 'user' }
    ]);
    expect(addedNoBuiltin.skills.some((s) => s.skillId === 'rsi-report-abc123')).toBe(true);
    expect(addedNoBuiltin.skills.some((s) => s.skillId === 'rsi-extra')).toBe(true);

    const prunedWithBuiltin = reconcileRsiLedgerWithSkills(addedNoBuiltin, [
      { id: 'builtin-core', name: '内置', source: 'builtin' },
      { id: 'rsi-extra', name: '[RSI] 额外规则', source: 'user' }
    ]);
    expect(prunedWithBuiltin.skills.some((s) => s.skillId === 'rsi-report-abc123')).toBe(false);
    expect(prunedWithBuiltin.skills.some((s) => s.skillId === 'rsi-extra')).toBe(true);

    // Reconcile memories: keeps PROPOSED/VERIFIED/ACTIVE RSI memories and prunes retracted ones
    const reconciledMem = reconcileRsiLedgerWithMemories(reloaded, [
      { memoryId: 'mem-1', statement: 'RSI 防复发约束： 加 429 退避冷却', status: 'RETRACTED' },
      { memoryId: 'mem-9', statement: 'RSI 防复发约束：补充 UTF-8 默认环境变量', status: 'PROPOSED' },
      { memoryId: 'mem-other', statement: '普通项目记忆', status: 'ACTIVE' }
    ]);
    expect(reconciledMem.memories.map((m) => m.memoryId)).toEqual(['mem-9']);

    const afterRemoveSkill = removeRsiSkillFromLedger(prunedWithBuiltin, { skillId: 'rsi-extra' });
    expect(afterRemoveSkill.skills).toEqual([]);
    const afterRemoveMem = removeRsiMemoryFromLedger(reconciledMem, { memoryId: 'mem-9' });
    expect(afterRemoveMem.memories).toEqual([]);
  });
});
