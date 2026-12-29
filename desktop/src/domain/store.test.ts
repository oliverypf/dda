import { describe, expect, it } from 'vitest';
import {
  appendTimelineItem,
  beginRun,
  reconcileRunStartTimestamp,
  cancelPendingApprovals,
  expireRequestedApprovals,
  completeStreamingAgent,
  completeStreamingResponses,
  streamingResponseItemId,
  streamingThinkingItemId,
  createInitialReadModel,
  setActiveThread,
  setThreads,
  setRunState,
  setRuntimeReady,
  setContextSidecarStatus,
  setDreamMaintenanceStatus,
  shouldAutoStartDreamMaintenance,
  setWorkspace,
  setWorkspaceFile,
  upsertCouncil,
  upsertSubAgent,
  upsertStreamingAgent,
  discardStreamingTail,
  settleFinalTaskResponse
} from './store';

describe('HarnessReadModel store', () => {
  it('expires requests at the deadline without changing approved or undated records', () => {
    const request = { requestId: 'timed', capability: 'shell.execute', requestDigest: 'digest', state: 'REQUESTED' as const, createdAtMs: 1, approvalExpiresAt: 100 };
    const model = { ...createInitialReadModel(), approvals: [request, { ...request, requestId: 'approved', state: 'APPROVED' as const }, { ...request, requestId: 'undated', approvalExpiresAt: undefined }] };
    expect(expireRequestedApprovals(model, 99)).toBe(model);
    const expired = expireRequestedApprovals(model, 100);
    expect(expired.approvals.map(item => item.state)).toEqual(['EXPIRED', 'APPROVED', 'REQUESTED']);
    expect(expired.projectionVersion).toBeGreaterThan(model.projectionVersion);
    expect(expireRequestedApprovals(expired, 101)).toBe(expired);
    expect(model.approvals[0].state).toBe('REQUESTED');
  });

  it.each(['SUCCEEDED', 'FAILED', 'CANCELLED'] as const)('removes pending approval actions on terminal state %s', (state) => {
    const model = { ...beginRun(createInitialReadModel(), 'task'), approvals: [{ requestId: 'pending', capability: 'shell.execute', requestDigest: 'digest', state: 'REQUESTED' as const, createdAtMs: 1 }] };
    expect(setRunState(model, state).approvals[0].state).toBe('CANCELLED');
    expect(setRunState(model, 'VERIFYING').approvals[0].state).toBe('REQUESTED');
  });
  it('starts a fresh task when the workspace root changes without deleting saved threads', () => {
    const thread = { id: 'thread-old', title: 'Saved task', cwd: 'C:\\projects\\old', turnCount: 1, createdAtMs: 1, updatedAtMs: 2 };
    let model = setWorkspace(createInitialReadModel(), 'old', '', [], thread.cwd);
    model = setActiveThread(setThreads(model, [thread]), thread.id, true);
    model = setWorkspaceFile(beginRun(model, 'old workspace task'), {
      relativePath: 'README.md', content: 'old file', contentDigest: 'sha256:old', totalBytes: 8, truncated: false, binary: false
    });
    const switched = setWorkspace(model, 'new', '', [], 'C:\\projects\\new');
    expect(switched.activeThreadId).toBeUndefined();
    expect(switched.resumeThreadId).toBeUndefined();
    expect(switched.activeRun).toBeUndefined();
    expect(switched.timeline).toEqual([]);
    expect(switched.subAgents).toEqual([]);
    expect(switched.approvals).toEqual([]);
    expect(switched.decisions).toEqual([]);
    expect(switched.processVerification).toBeUndefined();
    expect(switched.continuousVerification).toEqual([]);
    expect(switched.workspace.selectedFile).toBeUndefined();
    expect(switched.threads).toEqual([thread]);
    expect(model.activeThreadId).toBe(thread.id);
  });

  it.each([
    ['C:\\', 'c:/'],
    ['C:\\Projects\\Demo', 'c:/projects/demo/'],
    ['\\\\?\\C:\\Projects\\Demo', 'C:\\Projects\\Demo'],
    ['\\\\?\\UNC\\Server\\Share\\Demo', '\\\\server\\share\\demo\\'],
    ['/projects/demo', '/projects/demo/']
  ])('keeps the thread when reopening the same root: %s -> %s', (current, selected) => {
    let model = setWorkspace(createInitialReadModel(), 'demo', '', [], current);
    model = setActiveThread(model, 'thread-same', true);
    const reopened = setWorkspace(model, 'demo', '', [], selected);
    expect(reopened.activeThreadId).toBe('thread-same');
    expect(reopened.resumeThreadId).toBe('thread-same');
  });

  it.each([
    ['C:\\first\\demo', 'C:\\second\\demo'],
    ['/projects/Demo', '/projects/demo']
  ])('does not equate different roots with the same label: %s -> %s', (current, selected) => {
    const model = setActiveThread(setWorkspace(createInitialReadModel(), 'demo', '', [], current), 'thread-old', true);
    expect(setWorkspace(model, 'demo', '', [], selected).activeThreadId).toBeUndefined();
  });

  it('checks a restored thread cwd before the first workspace grant', () => {
    const thread = { id: 'restored', title: 'Restored task', cwd: 'C:\\old', turnCount: 1, createdAtMs: 1, updatedAtMs: 2 };
    const model = setActiveThread(setThreads(createInitialReadModel(), [thread]), thread.id, true);
    expect(setWorkspace(model, 'new', '', [], 'C:\\new').activeThreadId).toBeUndefined();
    expect(setWorkspace(model, 'old', '', [], 'C:\\old').activeThreadId).toBe(thread.id);
  });

  it('keeps the thread and checkpoint when browsing workspace subdirectories', () => {
    const model = setActiveThread(setWorkspace(createInitialReadModel(), 'demo', '', [], 'C:\\demo'), 'thread-same', true);
    const nested = setWorkspace(model, 'demo', 'src/components', []);
    expect(nested.activeThreadId).toBe('thread-same');
    expect(nested.resumeThreadId).toBe('thread-same');
    expect(nested.workspace.rootPath).toBe('C:\\demo');
  });

  it('does not discard a viewed historical thread when only navigating workspace entries', () => {
    const thread = { id: 'history', title: 'History', cwd: 'C:\\old', turnCount: 1, createdAtMs: 1, updatedAtMs: 2 };
    const model = setActiveThread(setThreads(setWorkspace(createInitialReadModel(), 'new', '', [], 'C:\\new'), [thread]), thread.id);
    expect(setWorkspace(model, 'new', 'src', []).activeThreadId).toBe(thread.id);
    expect(setWorkspace(model, 'new', '', [], 'C:\\new').activeThreadId).toBeUndefined();
  });

  it('retains runtime ownership while updating streaming content', () => {
    let model = upsertStreamingAgent(createInitialReadModel(), 'response', 'first', false, 'runtime-run');
    model = upsertStreamingAgent(model, 'response', ' second', true);
    const item = model.timeline.find((entry) => entry.itemId === 'response');
    expect(item?.runId).toBe('runtime-run');
    expect(item?.body).toBe('first second');
    expect(item?.status).toBe('COMPLETE');
  });

  it('keeps each model round in its own bubble and finishes the previous one before the next', () => {
    let model = upsertStreamingAgent(createInitialReadModel(), streamingResponseItemId('run', 1), '先看工作区。', false, 'run');
    model = completeStreamingResponses(model, 'run');
    model = upsertStreamingAgent(model, streamingResponseItemId('run', 2), '再改一处。', false, 'run');
    const replies = model.timeline.filter((entry) => entry.runId === 'run' && entry.kind === 'AGENT' && !entry.thinking);
    expect(replies.map((entry) => entry.body)).toEqual(['先看工作区。', '再改一处。']);
    expect(replies[0]?.status).toBe('COMPLETE');
    expect(replies[1]?.status).toBe('STREAMING');
  });

  it('scopes streaming response and thinking item IDs by stepId and attempt without breaking legacy IDs', () => {
    expect(streamingResponseItemId('run-1', 1)).toBe('run-1-response-r1');
    expect(streamingThinkingItemId('run-1', 1)).toBe('run-1-thinking-r1');
    const stepA1 = streamingResponseItemId('run-1', 1, { stepId: 'step-a', attempt: 1 });
    const stepB1 = streamingResponseItemId('run-1', 1, { stepId: 'step-b', attempt: 1 });
    const stepA2 = streamingResponseItemId('run-1', 1, { stepId: 'step-a', attempt: 2 });
    expect(new Set([stepA1, stepB1, stepA2]).size).toBe(3);
    expect(streamingThinkingItemId('run-1', 1, { stepId: 'step-a', attempt: 1 })).not.toBe(
      streamingThinkingItemId('run-1', 1, { stepId: 'step-b', attempt: 1 })
    );

    let model = upsertStreamingAgent(createInitialReadModel(), stepA1, '第一阶段结论。', false, 'run-1');
    model = completeStreamingResponses(model, 'run-1');
    model = appendTimelineItem(model, { kind: 'STATUS', title: '工具调用', body: '读取网页', status: 'COMPLETE', runId: 'run-1' });
    model = upsertStreamingAgent(model, stepB1, '最终报告。', true, 'run-1');
    const runItems = model.timeline.filter((entry) => entry.runId === 'run-1');
    expect(runItems.map((entry) => entry.kind)).toEqual(['AGENT', 'STATUS', 'AGENT']);
    expect(runItems[0]?.body).toBe('第一阶段结论。');
    expect(runItems[2]?.body).toBe('最终报告。');
  });

  it('discardStreamingTail keeps earlier rounds and ignores COMPLETE bubbles', () => {
    let model = upsertStreamingAgent(createInitialReadModel(), 'run-response', '第一轮。', false, 'run');
    model = upsertStreamingAgent(model, 'run-response', '半截失败', false, 'run');
    model = discardStreamingTail(model, 'run-response', '半截失败'.length);
    expect(model.timeline.find((entry) => entry.itemId === 'run-response')?.body).toBe('第一轮。');
    model = upsertStreamingAgent(model, 'run-response', '第二轮。', true, 'run');
    const before = model.timeline.find((entry) => entry.itemId === 'run-response')?.body;
    model = discardStreamingTail(model, 'run-response', 3);
    expect(model.timeline.find((entry) => entry.itemId === 'run-response')?.body).toBe(before);
    expect(model.timeline.find((entry) => entry.itemId === 'run-response')?.status).toBe('COMPLETE');
  });

  it('discardStreamingTail removes emptied streaming draft bubbles when dropIfEmpty is set', () => {
    let model = upsertStreamingAgent(createInitialReadModel(), 'draft-r1', '草稿内容', false, 'run-rt');
    model = discardStreamingTail(model, 'draft-r1', '草稿内容'.length, { dropIfEmpty: true });
    expect(model.timeline.some((entry) => entry.itemId === 'draft-r1')).toBe(false);
  });

  it('settleFinalTaskResponse does not duplicate zero-tool streamed reply followed by hidden harness.progress', () => {
    let model = beginRun(createInitialReadModel(), '你好');
    const localRunId = model.activeRun!.runId;
    model = upsertStreamingAgent(model, streamingResponseItemId('run-zero', 1), '你好，有什么可以帮你的？', false, 'run-zero');
    model = appendTimelineItem(model, {
      itemId: 'harness-progress-run-zero',
      runId: 'run-zero',
      kind: 'STATUS',
      title: '执行记录',
      body: '已完成',
      status: 'COMPLETE'
    });
    const settled = settleFinalTaskResponse(model, {
      localRunId,
      runtimeRunId: 'run-zero',
      rawText: '你好，有什么可以帮你的？',
      streamObserved: true,
      nowMs: 5000,
      modelLabel: 'deepseek-v4.1-flash'
    });
    const replies = settled.timeline.filter((entry) => entry.runId === 'run-zero' && entry.kind === 'AGENT' && !entry.thinking);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.body).toBe('你好，有什么可以帮你的？');
    expect(replies[0]?.status).toBe('COMPLETE');
    expect(replies[0]?.modelLabel).toBe('deepseek-v4.1-flash');
    expect(settled.timeline.some((entry) => entry.itemId === `${localRunId}-response-final`)).toBe(false);
  });

  it('settleFinalTaskResponse does not duplicate scheduled or tool-using streamed replies and stamps modelLabel', () => {
    let model = beginRun(createInitialReadModel(), '看看jepa的进展');
    const localRunId = model.activeRun!.runId;
    model = appendTimelineItem(model, {
      itemId: 'tool-run-sched-1',
      runId: 'run-sched',
      kind: 'STATUS',
      title: '工具执行完成',
      body: '已完成：网页搜索',
      status: 'COMPLETE',
      toolName: 'web.search'
    });
    const streamId = streamingResponseItemId('run-sched', 8, { stepId: 'execute', attempt: 1 });
    model = upsertStreamingAgent(model, streamId, '结论：2026 年 JEPA 进展总结。', false, 'run-sched');
    const settled = settleFinalTaskResponse(model, {
      localRunId,
      runtimeRunId: 'run-sched',
      rawText: '结论：2026 年 JEPA 进展总结。',
      streamObserved: true,
      nowMs: 6000,
      modelLabel: 'deepseek-v4.1-flash'
    });
    const replies = settled.timeline.filter((entry) => entry.runId === 'run-sched' && entry.kind === 'AGENT' && !entry.thinking);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.itemId).toBe(streamId);
    expect(replies[0]?.modelLabel).toBe('deepseek-v4.1-flash');
  });

  it('settleFinalTaskResponse appends final conclusion after a trailing tool step only when text differs', () => {
    let base = beginRun(createInitialReadModel(), '调研一下');
    const localRunId = base.activeRun!.runId;
    base = upsertStreamingAgent(base, streamingResponseItemId('run-multi', 1), '先查一下', false, 'run-multi');
    base = appendTimelineItem(base, {
      itemId: 'tool-run-multi-1',
      runId: 'run-multi',
      kind: 'STATUS',
      title: '工具执行完成',
      body: '已完成：网页搜索',
      status: 'COMPLETE',
      toolName: 'web.search'
    });

    const withNewConclusion = settleFinalTaskResponse(base, {
      localRunId,
      runtimeRunId: 'run-multi',
      rawText: '最终结论内容。',
      streamObserved: true,
      nowMs: 7000
    });
    expect(withNewConclusion.timeline.filter((entry) => entry.runId === 'run-multi' && entry.kind === 'AGENT' && !entry.thinking).map((entry) => entry.body))
      .toEqual(['先查一下', '最终结论内容。']);

    const withSameText = settleFinalTaskResponse(base, {
      localRunId,
      runtimeRunId: 'run-multi',
      rawText: '先查一下',
      streamObserved: true,
      nowMs: 7000
    });
    expect(withSameText.timeline.filter((entry) => entry.runId === 'run-multi' && entry.kind === 'AGENT' && !entry.thinking).map((entry) => entry.body))
      .toEqual(['先查一下']);
  });

  it('settleFinalTaskResponse splits inline thinking for non-streaming runs and creates one response item', () => {
    const model = beginRun(createInitialReadModel(), '总结');
    const localRunId = model.activeRun!.runId;
    const settled = settleFinalTaskResponse(model, {
      localRunId,
      runtimeRunId: 'run-nostream',
      rawText: '<think>先理清要点。</think>\n\n最终回复正文。',
      streamObserved: false,
      nowMs: 8000,
      modelLabel: 'deepseek-v4.1-flash'
    });
    const thinking = settled.timeline.filter((entry) => entry.runId === 'run-nostream' && entry.thinking);
    const replies = settled.timeline.filter((entry) => entry.runId === 'run-nostream' && entry.kind === 'AGENT' && !entry.thinking);
    expect(thinking).toHaveLength(1);
    expect(thinking[0]?.body).toBe('先理清要点。');
    expect(replies).toHaveLength(1);
    expect(replies[0]?.itemId).toBe(`${localRunId}-response`);
    expect(replies[0]?.body).toBe('最终回复正文。');
    expect(replies[0]?.modelLabel).toBe('deepseek-v4.1-flash');
  });

  it('settleFinalTaskResponse updates streamed reply in-place when rawText appends a host suffix', () => {
    let model = beginRun(createInitialReadModel(), '构建');
    const localRunId = model.activeRun!.runId;
    const streamId = streamingResponseItemId('run-suffix', 2);
    model = upsertStreamingAgent(model, streamId, '构建已完成。', false, 'run-suffix');
    const settled = settleFinalTaskResponse(model, {
      localRunId,
      runtimeRunId: 'run-suffix',
      rawText: '构建已完成。\n\n**运行时核验**\n- PASS',
      streamObserved: true,
      nowMs: 9000
    });
    const replies = settled.timeline.filter((entry) => entry.runId === 'run-suffix' && entry.kind === 'AGENT' && !entry.thinking);
    expect(replies).toHaveLength(1);
    expect(replies[0]?.itemId).toBe(streamId);
    expect(replies[0]?.body).toBe('构建已完成。\n\n**运行时核验**\n- PASS');
  });
  it('projects legacy runtime capabilities without restoring a retired execution mode', () => {
    const selected = createInitialReadModel();
    expect(selected.composer.mode).toBe('CONTROLLED');
    const connected = setRuntimeReady(selected, {
      platform: 'WINDOWS', version: '0.1.0', readOnly: true, workspaceRead: true,
      commandExecution: false, networkSideEffects: false,
      releaseChannel: 'WINDOWS_PHASE1_READ_ONLY'
    });
    expect(connected.composer.mode).toBe('CONTROLLED');
    expect(connected.runtime.commandExecution).toBe(false);
    expect(connected.runtime.releaseChannel).toBe('WINDOWS_PHASE1_READ_ONLY');
  });
  it('starts in a side-effect-free connecting state', () => {
    const model = createInitialReadModel();

    expect(model.connection.state).toBe('CONNECTING');
    expect(model.composer.mode).toBe('CONTROLLED');
    expect(model.runtime).toMatchObject({
      readOnly: true,
      commandExecution: false,
      networkSideEffects: false
    });
  });

  it('projects the native Windows runtime snapshot', () => {
    const model = setRuntimeReady(createInitialReadModel(), {
      platform: 'WINDOWS',
      version: '0.1.0',
      readOnly: true,
      workspaceRead: true,
      commandExecution: false,
      networkSideEffects: false,
      runtimeReady: true,
      nodeVersion: 'v24.19.0',
      model: { provider: 'openai', protocol: 'responses', model: 'gpt-4.1-mini' },
      configLoaded: true
    });

    expect(model.connection).toMatchObject({ state: 'READY', mode: 'LOCAL_RUNTIME' });
    expect(model.runtime.platform).toBe('WINDOWS');
    expect(model.runtime.model).toMatchObject({ provider: 'openai', protocol: 'responses' });
    expect(model.runtime.configLoaded).toBe(true);
  });

  it('uses controlled execution on a modern release channel', () => {
    const model = setRuntimeReady(createInitialReadModel(), {
      platform: 'WINDOWS',
      version: '0.1.0',
      readOnly: true,
      workspaceRead: true,
      commandExecution: false,
      networkSideEffects: false,
      releaseChannel: 'WINDOWS_FULL_LOCAL'
    });
    expect(model.composer.mode).toBe('CONTROLLED');
    expect(model.composer.placeholder).toContain('审批');
  });

  it('projects OpenViking sidecar lifecycle status without changing execution policy', () => {
    const initial = createInitialReadModel();
    const projected = setContextSidecarStatus(initial, {
      enabled: true,
      state: 'READY',
      managed: true,
      running: true,
      ready: true,
      pid: 1933,
      startedAtMs: 42,
      errorCode: null
    });

    expect(projected.runtime.contextSidecar).toMatchObject({
      state: 'READY',
      managed: true,
      pid: 1933
    });
    expect(projected.runtime.commandExecution).toBe(false);
    expect(projected.runtime.networkSideEffects).toBe(false);
    expect(projected.projectionVersion).toBeGreaterThan(initial.projectionVersion);
  });

  it('starts Dream maintenance with the desktop app unless this session stopped it', () => {
    expect(shouldAutoStartDreamMaintenance({
      native: true,
      runtimeReady: true,
      userStopped: false,
      taskRunning: false,
      alreadyRunning: false,
      attempted: false
    })).toBe(true);
    expect(shouldAutoStartDreamMaintenance({
      native: true,
      runtimeReady: true,
      userStopped: true,
      taskRunning: false,
      alreadyRunning: false,
      attempted: false
    })).toBe(false);
    expect(shouldAutoStartDreamMaintenance({
      native: true,
      runtimeReady: true,
      userStopped: false,
      taskRunning: true,
      alreadyRunning: false,
      attempted: false
    })).toBe(false);
    expect(shouldAutoStartDreamMaintenance({
      native: false,
      runtimeReady: true,
      userStopped: false,
      taskRunning: false,
      alreadyRunning: false,
      attempted: false
    })).toBe(false);
  });

  it('projects Dream maintenance status without enabling side effects', () => {
    const initial = createInitialReadModel();
    const projected = setDreamMaintenanceStatus(initial, {
      enabled: true,
      state: 'RUNNING',
      running: true,
      pid: 2048,
      projectId: 'dda',
      cycleCount: 2,
      consecutiveFailures: 0,
      lastErrorCode: null
    });

    expect(projected.runtime.dreamMaintenance).toMatchObject({
      state: 'RUNNING',
      running: true,
      cycleCount: 2
    });
    expect(projected.runtime.commandExecution).toBe(false);
    expect(projected.runtime.networkSideEffects).toBe(false);
  });

  it('runs through planning, streaming, verification and completion', () => {
    let model = beginRun(createInitialReadModel(), '检查工作区结构');
    expect(model.activeRun?.state).toBe('PLANNING');
    expect(model.composer.enabled).toBe(true);
    expect(model.timeline.at(-1)?.body).toBe('检查工作区结构');

    model = setRunState(model, 'EXECUTING_READ');
    expect(model.composer.enabled).toBe(true);
    model = upsertStreamingAgent(model, 'agent-1', '第一段');
    model = upsertStreamingAgent(model, 'agent-1', '，第二段', true);
    expect(model.timeline.at(-1)).toMatchObject({
      itemId: 'agent-1',
      body: '第一段，第二段',
      status: 'COMPLETE'
    });

    model = setRunState(model, 'VERIFYING');
    expect(model.composer.enabled).toBe(true);
    model = setRunState(model, 'SUCCEEDED');
    expect(model.activeRun?.state).toBe('SUCCEEDED');
    expect(model.composer.enabled).toBe(true);
  });

  it('does not create an empty response when completion arrives without deltas', () => {
    const initial = createInitialReadModel();
    const untouched = completeStreamingAgent(initial, 'runtime-run-response');

    expect(untouched).toBe(initial);

    const streaming = upsertStreamingAgent(initial, 'runtime-run-response', '结果');
    const completed = completeStreamingAgent(streaming, 'runtime-run-response');
    expect(completed.timeline).toContainEqual(expect.objectContaining({
      itemId: 'runtime-run-response',
      body: '结果',
      status: 'COMPLETE'
    }));
  });

  it('re-enables the composer after cancellation', () => {
    const running = beginRun(createInitialReadModel(), '取消这个任务');
    const cancelled = setRunState(running, 'CANCELLED');

    expect(cancelled.activeRun?.state).toBe('CANCELLED');
    expect(cancelled.composer.enabled).toBe(true);
  });

  it('keeps sidebar creation time when a later snapshot reports a different one', () => {
    const older = { id: 'compile', title: '编译exe', cwd: 'C:\\demo', turnCount: 1, createdAtMs: 10, updatedAtMs: 10 };
    const newer = { id: 'price', title: '腾讯的hy 4', cwd: 'C:\\demo', turnCount: 1, createdAtMs: 20, updatedAtMs: 20 };
    const listed = setThreads(createInitialReadModel(), [older, newer]);
    const opened = setThreads(listed, [
      { ...older, title: '编译exe', createdAtMs: 99, updatedAtMs: 40 },
      newer
    ]);
    expect(opened.threads.map((thread) => [thread.id, thread.createdAtMs])).toEqual([
      ['compile', 10],
      ['price', 20]
    ]);
    const filled = setThreads(setThreads(createInitialReadModel(), [{ ...older, createdAtMs: 0 }]), [{ ...older, createdAtMs: 15, updatedAtMs: 16 }]);
    expect(filled.threads[0].createdAtMs).toBe(15);
  });

  it('sorts threads by latest updatedAtMs and prevents stale snapshots from regressing updatedAtMs', () => {
    const older = { id: 'compile', title: '编译exe', cwd: 'C:\\demo', turnCount: 1, createdAtMs: 10, updatedAtMs: 10 };
    const newer = { id: 'price', title: '腾讯的hy 4', cwd: 'C:\\demo', turnCount: 1, createdAtMs: 20, updatedAtMs: 20 };
    const listed = setThreads(createInitialReadModel(), [older, newer]);
    expect(listed.threads.map((thread) => thread.id)).toEqual(['price', 'compile']);

    const updated = setThreads(listed, [
      { ...older, updatedAtMs: 50 },
      newer
    ]);
    expect(updated.threads.map((thread) => [thread.id, thread.updatedAtMs])).toEqual([
      ['compile', 50],
      ['price', 20]
    ]);

    const withStaleSnapshot = setThreads(updated, [
      { ...older, updatedAtMs: 10 },
      newer
    ]);
    expect(withStaleSnapshot.threads.map((thread) => [thread.id, thread.updatedAtMs])).toEqual([
      ['compile', 50],
      ['price', 20]
    ]);
  });

  it('preserves the original task title when sending a follow-up like 继续', () => {
    const initial = setWorkspace(createInitialReadModel(), 'demo', '', [], 'C:\\demo');
    const first = beginRun(initial, '把自动启动做成开关，打开后后面一直自动启动');
    const failed = setRunState(first, 'FAILED');
    const continued = beginRun(failed, '继续');
    expect(continued.activeRun?.title).toBe('把自动启动做成开关，打开后后面一直自动启动');
    expect(continued.timeline.at(-1)).toMatchObject({ kind: 'USER', body: '继续' });

    const withThread = setActiveThread(
      setThreads(initial, [{ id: 'thread-1', title: '编译exe', cwd: 'C:\\demo', turnCount: 0, createdAtMs: 1, updatedAtMs: 2 }]),
      'thread-1',
      true
    );
    const resumed = beginRun(withThread, '继续');
    expect(resumed.activeRun?.title).toBe('编译exe');
  });

  it('cancels approvals left pending when a runtime run terminates', () => {
    const initial = createInitialReadModel();
    const pending = {
      requestId: 'approval-1',
      capability: 'shell.execute',
      requestDigest: 'sha256:request',
      state: 'REQUESTED' as const,
      createdAtMs: 1
    };
    const settled = cancelPendingApprovals({
      ...initial,
      approvals: [pending, { ...pending, requestId: 'approval-2', state: 'APPROVED' as const }]
    });

    expect(settled.approvals).toMatchObject([
      { requestId: 'approval-1', state: 'CANCELLED' },
      { requestId: 'approval-2', state: 'APPROVED' }
    ]);
    expect(settled.projectionVersion).toBeGreaterThan(initial.projectionVersion);
  });

  it('projects workspace navigation and a selected file without mutating prior state', () => {
    const initial = createInitialReadModel();
    const workspace = setWorkspace(initial, 'demo', 'src', [
      { name: 'main.ts', relativePath: 'src/main.ts', kind: 'FILE', sizeBytes: 12 }
    ], 'C:\\projects\\demo');
    const nestedWorkspace = setWorkspace(workspace, 'demo', 'src/components', []);
    const withFile = setWorkspaceFile(workspace, {
      relativePath: 'src/main.ts',
      content: 'const x = 1;',
      contentDigest: 'sha256:123',
      totalBytes: 12,
      truncated: false,
      binary: false
    });

    expect(initial.workspace.granted).toBe(false);
    expect(workspace.workspace).toMatchObject({ granted: true, rootLabel: 'demo', rootPath: 'C:\\projects\\demo', currentPath: 'src' });
    expect(nestedWorkspace.workspace.rootPath).toBe('C:\\projects\\demo');
    expect(withFile.workspace.selectedFile?.relativePath).toBe('src/main.ts');
    expect(withFile.projectionVersion).toBeGreaterThan(workspace.projectionVersion);
  });

  it('tracks parallel subagent lifecycle, worktree branch, and integration state via upsertSubAgent', () => {
    const initial = createInitialReadModel();
    const started = upsertSubAgent(initial, {
      agentId: 'fix-auth',
      name: 'Auth Fix',
      task: 'Fix token refresh',
      state: 'RUNNING',
      mode: 'workspace_write',
      worktreeBranch: 'dda/sub-run1-fix-auth',
      startedAtMs: 100,
      updatedAtMs: 100
    });
    const progressed = upsertSubAgent(started, {
      agentId: 'fix-auth',
      currentTool: 'file.patch',
      toolCallsCount: 3,
      round: 2,
      updatedAtMs: 150
    });
    const completed = upsertSubAgent(progressed, {
      agentId: 'fix-auth',
      state: 'SUCCEEDED',
      changedFilesCount: 2,
      currentTool: undefined,
      integrated: true,
      updatedAtMs: 220
    });

    expect(completed.subAgents).toHaveLength(1);
    expect(completed.subAgents[0]).toMatchObject({
      agentId: 'fix-auth',
      name: 'Auth Fix',
      mode: 'workspace_write',
      worktreeBranch: 'dda/sub-run1-fix-auth',
      state: 'SUCCEEDED',
      changedFilesCount: 2,
      toolCallsCount: 3,
      integrated: true
    });
    const dagAdded = upsertSubAgent(completed, {
      agentId: 'verify-auth',
      name: 'Auth Verify',
      role: 'verifier',
      mode: 'readonly',
      isolation: 'readonly',
      dependsOn: ['fix-auth'],
      state: 'WAITING',
      summaryPreview: 'Awaiting fix-auth',
      startedAtMs: 225,
      updatedAtMs: 225
    });
    expect(dagAdded.subAgents).toHaveLength(2);
    expect(dagAdded.subAgents[1]).toMatchObject({
      agentId: 'verify-auth',
      role: 'verifier',
      isolation: 'readonly',
      dependsOn: ['fix-auth'],
      state: 'WAITING',
      summaryPreview: 'Awaiting fix-auth'
    });
    expect(completed.projectionVersion).toBeGreaterThan(started.projectionVersion);
  });

  it('tracks Expert Council lifecycle via upsertCouncil and clears councils on beginRun', () => {
    const initial = createInitialReadModel();
    const started = upsertCouncil(initial, {
      councilId: 'council-1-abc',
      topic: '评审架构方案',
      preset: 'architecture',
      presetLabel: '架构评审专家团',
      state: 'RUNNING',
      phase: 'PROPOSALS',
      roundsPlanned: 2,
      experts: [
        { id: 'architect', name: '系统架构师', role: 'System Architect' },
        { id: 'security', name: '安全与风控专家', role: 'Security & Risk Critic' }
      ],
      startedAtMs: 100,
      updatedAtMs: 100
    });
    const critiquing = upsertCouncil(started, {
      councilId: 'council-1-abc',
      phase: 'CRITIQUE',
      updatedAtMs: 150
    });
    const completed = upsertCouncil(critiquing, {
      councilId: 'council-1-abc',
      state: 'COMPLETED',
      phase: 'COMPLETED',
      roundsCompleted: 2,
      outcome: 'RECOMMEND_WITH_CAVEATS',
      confidence: 'HIGH',
      verdictPreview: '采用分层方案并补充探针。',
      isMultiModel: true,
      distinctModels: ['deepseek-reasoner', 'mimo-v2.5-pro'],
      succeededCount: 2,
      expertCount: 2,
      consensusCount: 2,
      disagreementCount: 1,
      totalTokens: 1800,
      updatedAtMs: 250
    });

    expect(completed.councils).toHaveLength(1);
    expect(completed.councils?.[0]).toMatchObject({
      councilId: 'council-1-abc',
      state: 'COMPLETED',
      phase: 'COMPLETED',
      outcome: 'RECOMMEND_WITH_CAVEATS',
      isMultiModel: true,
      totalTokens: 1800
    });

    const nextRun = beginRun(completed, '下一轮任务');
    expect(nextRun.councils).toEqual([]);
  });

  it('stamps beginRun with the supplied host timestamp and reconciles skewed user turns on run.started', () => {
    const staleMs = Date.parse('2026-12-06T00:26:38.000Z'); // 08:26+08:00
    const runtimeMs = Date.parse('2026-12-06T04:29:51.000Z'); // 12:29+08:00
    const priorTurnMs = Date.parse('2026-12-05T10:06:42.000Z');

    const withPriorTurn = appendTimelineItem(createInitialReadModel(), {
      kind: 'USER',
      title: '你',
      body: '上一轮任务',
      status: 'COMPLETE',
      createdAtMs: priorTurnMs
    });

    const launched = beginRun(withPriorTurn, '编译exe', undefined, undefined, staleMs);
    expect(launched.activeRun?.startedAtMs).toBe(staleMs);
    expect(launched.timeline.at(-1)).toMatchObject({ kind: 'USER', body: '编译exe', createdAtMs: staleMs });

    // Small drift within threshold is left untouched.
    expect(reconcileRunStartTimestamp(launched, staleMs + 3_000)).toBe(launched);

    // Large post-sleep skew aligns both activeRun.startedAtMs and the launch USER item without altering earlier turns.
    const reconciled = reconcileRunStartTimestamp(launched, runtimeMs);
    expect(reconciled.activeRun?.startedAtMs).toBe(runtimeMs);
    expect(reconciled.timeline.at(-1)).toMatchObject({ kind: 'USER', body: '编译exe', createdAtMs: runtimeMs });
    expect(reconciled.timeline.find((item) => item.body === '上一轮任务')?.createdAtMs).toBe(priorTurnMs);
  });
});
