import { describe, expect, it } from 'vitest';
import { TaskSessionController, formatRelativeThreadTime, newestTaskFirst, nextClientSessionId, normalizeDisplayTaskTitle, sessionActivityAtMs, sessionIsPristineDraft, sessionIsUnlaunchedDraft, sessionLatestMessageAtMs, sessionStatusText, sessionStillExecuting, sessionThreadActivity, threadActivityAtMs, threadRowMetaText, type TaskSession } from './task-session';

const runningSession = (controller: TaskSessionController, workspace: string): TaskSession => {
  const session = controller.create({ workspacePath: workspace });
  session.running = true;
  return session;
};

describe('session status after cancel', () => {
  const label = (state: string): string => (state === 'CANCELLED' ? '已取消' : state);

  it('lets a finished run replace leftover progress while the bridge lock is still held', () => {
    const progress = '已完成 23 次工具调用，尚未记录成功的受控文件写入';
    expect(sessionStatusText(true, progress, 'CANCELLED', label)).toBe('已取消');
    expect(sessionThreadActivity(true, progress, 'CANCELLED', label)).toBe('已取消');
    expect(sessionStillExecuting(true, 'CANCELLED')).toBe(false);
  });

  it('keeps progress text while the run has not finished', () => {
    expect(sessionStatusText(true, '正在读取工作区', 'EXECUTING', label)).toBe('正在读取工作区');
    expect(sessionThreadActivity(true, '', 'EXECUTING', label)).toBe('进行中');
    expect(sessionStillExecuting(true, 'EXECUTING')).toBe(true);
    expect(sessionStatusText(false, '', undefined, label)).toBe('待发送');
  });
});

describe('threadRowMetaText', () => {
  it('hides recovery badges and 0-turn prefix while the bound session is actively executing', () => {
    expect(threadRowMetaText({
      turnCount: 0,
      recoveryMode: 'INVALID',
      recoveryBlocked: false,
      executing: true,
      liveParts: ['进行中']
    })).toBe('进行中');

    expect(threadRowMetaText({
      turnCount: 0,
      recoveryMode: 'PLAN',
      recoveryBlocked: false,
      executing: true,
      liveParts: ['已完成 49 次工具调用']
    })).toBe('已完成 49 次工具调用');

    expect(threadRowMetaText({
      turnCount: 2,
      recoveryMode: 'PREPARATION',
      recoveryBlocked: true,
      executing: true,
      liveParts: ['进行中', '1 待批准']
    })).toBe('2 次 Turn · 进行中 · 1 待批准');
  });

  it('suppresses stale recovery badges while a terminal session is still settling', () => {
    expect(threadRowMetaText({
      turnCount: 0,
      recoveryMode: 'PREPARATION',
      recoveryBlocked: false,
      executing: false,
      settling: true,
      liveParts: ['已取消']
    })).toBe('已取消');

    expect(threadRowMetaText({
      turnCount: 1,
      recoveryMode: 'INVALID',
      recoveryBlocked: false,
      executing: false,
      settling: true,
      liveParts: ['已取消']
    })).toBe('1 次 Turn · 已取消');
  });

  it('keeps recovery badges when the task is not executing', () => {
    expect(threadRowMetaText({
      turnCount: 0,
      recoveryMode: 'INVALID',
      recoveryBlocked: false,
      executing: false,
      liveParts: []
    })).toBe('0 次 Turn · 恢复进度无效');

    expect(threadRowMetaText({
      turnCount: 0,
      recoveryMode: 'PREPARATION',
      recoveryBlocked: false,
      executing: false,
      liveParts: []
    })).toBe('未完成 · 待重新规划');

    expect(threadRowMetaText({
      turnCount: 0,
      recoveryMode: 'PLAN',
      recoveryBlocked: false,
      executing: false,
      liveParts: ['已取消']
    })).toBe('未完成 · 可恢复 · 已取消');

    expect(threadRowMetaText({
      turnCount: 1,
      recoveryMode: 'PLAN',
      recoveryBlocked: true,
      executing: false,
      liveParts: []
    })).toBe('1 次 Turn · 检查后继续');
  });
});

describe('newestTaskFirst', () => {
  it('orders by latest activity timestamp first and breaks ties by sortId', () => {
    const ordered = newestTaskFirst([
      { sortAtMs: 1000, createdAtMs: 5000, sortId: 'thread:b', name: 'b' },
      { sortAtMs: 2000, createdAtMs: 100, sortId: 'thread:c', name: 'c' },
      { sortAtMs: 2000, createdAtMs: 200, sortId: 'thread:a', name: 'a' },
      { updatedAtMs: 3000, createdAtMs: 50, sortId: 'thread:d', name: 'd' },
      { createdAtMs: 1500, sortId: 'thread:e', name: 'e' },
      { createdAtMs: Number.NaN, sortId: 'session:z', name: 'z' }
    ]);
    expect(ordered.map((item) => item.name)).toEqual(['d', 'a', 'c', 'e', 'b', 'z']);
  });

  it('moves an older thread to the top when new message activity arrives without lifting read-only history views', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/demo', now: () => 5000 });
    const olderThread = { id: 'older', createdAtMs: 1000, updatedAtMs: 1000 };
    const newerThread = { id: 'newer', createdAtMs: 2000, updatedAtMs: 2000 };

    // Read-only history view opened at t=5000 must not lift the older thread.
    const readonlySession = controller.create({ workspacePath: 'C:/demo', threadId: 'older', createdAtMs: 5000 });
    readonlySession.model = {
      ...readonlySession.model,
      timeline: [{ itemId: 'msg-old', kind: 'AGENT', title: 'dda', body: 'old reply', status: 'COMPLETE', createdAtMs: 4500 }]
    };
    expect(sessionLatestMessageAtMs(readonlySession)).toBe(0);
    expect(threadActivityAtMs(olderThread, readonlySession)).toBe(1000);
    expect(sessionActivityAtMs(readonlySession, olderThread)).toBe(1000);

    // Persisted updatedAtMs from a completed new turn moves the older thread above newerThread.
    const persistedUpdated = { ...olderThread, updatedAtMs: 3000 };
    expect(newestTaskFirst([
      { sortAtMs: threadActivityAtMs(newerThread), sortId: 'thread:newer' },
      { sortAtMs: threadActivityAtMs(persistedUpdated), sortId: 'thread:older' }
    ]).map((item) => item.sortId)).toEqual(['thread:older', 'thread:newer']);

    // Submitting a follow-up (lastSubmitReceipt.atMs) moves the older thread up immediately.
    const submitSession = controller.create({ workspacePath: 'C:/demo', threadId: 'older', createdAtMs: 5000 });
    submitSession.lastSubmitReceipt = { id: 'cmd-1', prompt: '追问', status: 'pending', atMs: 3000 };
    expect(threadActivityAtMs(olderThread, submitSession)).toBe(3000);
    expect(sessionActivityAtMs(submitSession, olderThread)).toBe(3000);

    // Background run start (activeRun.startedAtMs) moves the older thread up.
    const runSession = controller.create({ workspacePath: 'C:/demo', threadId: 'older', createdAtMs: 5000 });
    runSession.running = true;
    runSession.model = {
      ...runSession.model,
      activeRun: { runId: 'run-2', title: 'old', state: 'EXECUTING_READ', startedAtMs: 3200 }
    };
    expect(threadActivityAtMs(olderThread, runSession)).toBe(3200);
    expect(sessionActivityAtMs(runSession, olderThread)).toBe(3200);

    // New USER/AGENT message bubbles during an active run advance activity timestamp; thinking items do not.
    runSession.model = {
      ...runSession.model,
      timeline: [
        { itemId: 'u-2', kind: 'USER', title: '你', body: '排队追问', status: 'COMPLETE', createdAtMs: 3500 },
        { itemId: 't-2', kind: 'AGENT', title: '思考', body: 'thinking', status: 'STREAMING', createdAtMs: 9000, thinking: true }
      ]
    };
    expect(sessionLatestMessageAtMs(runSession)).toBe(3500);
    expect(newestTaskFirst([
      { sortAtMs: threadActivityAtMs(newerThread), sortId: 'thread:newer' },
      { sortAtMs: threadActivityAtMs(olderThread, runSession), sortId: 'thread:older' }
    ]).map((item) => item.sortId)).toEqual(['thread:older', 'thread:newer']);
  });
});

describe('TaskSessionController', () => {
  it('keeps an unbound choice on the next draft', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/repo' });
    const parked = controller.selected()!;
    parked.unboundProject = true;
    const draft = controller.ensureDraftSession('', { unboundProject: true });
    expect(draft.clientSessionId).not.toBe(parked.clientSessionId);
    expect(draft.unboundProject).toBe(true);
    expect(draft.workspacePath).toBe('');
    expect(controller.selected()?.unboundProject).toBe(true);
  });

  it('starts with one selected draft session', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/work' });
    expect(controller.sessions.size).toBe(1);
    expect(controller.selected()?.workspacePath).toBe('C:/work');
    expect(controller.anyTaskRunning()).toBe(false);
  });

  it('keeps per-session run state isolated', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const a = controller.selected()!;
    const b = runningSession(controller, 'C:/b');
    b.lastRuntimeEventSequence = 9;
    b.activeRuntimeRunId = 'run-b';
    b.pendingApprovalResolutions.add('req-1');
    expect(a.lastRuntimeEventSequence).toBe(0);
    expect(a.activeRuntimeRunId).toBeUndefined();
    expect(a.pendingApprovalResolutions.size).toBe(0);
    expect(controller.anyTaskRunning()).toBe(true);
    b.running = false;
    expect(controller.anyTaskRunning()).toBe(false);
  });

  it('parks a running session and selects a clean draft without cancelling', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const a = controller.selected()!;
    a.running = true;
    a.promptDraft = 'unfinished a draft';
    const draft = controller.ensureDraftSession('C:/b', { promptDraft: 'b idea' });
    expect(controller.selectedId).toBe(draft.clientSessionId);
    expect(a.running).toBe(true);
    expect(a.promptDraft).toBe('unfinished a draft');
    expect(draft.promptDraft).toBe('b idea');
    expect(draft.workspacePath).toBe('C:/b');
    // switching back keeps both drafts intact
    controller.select(a.clientSessionId);
    expect(controller.selected()?.promptDraft).toBe('unfinished a draft');
  });

  it('binds runIds to exactly one owner and resolves sessions by id or run', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const a = controller.selected()!;
    const b = controller.create({ workspacePath: 'C:/b' });
    controller.bindRunId(a.clientSessionId, 'run-1');
    controller.bindRunId(b.clientSessionId, 'run-1'); // never rebinds
    expect(controller.forRunId('run-1')?.clientSessionId).toBe(a.clientSessionId);
    expect(controller.forRunId('run-2')).toBeUndefined();
    expect(controller.forClientSessionId('ui-nope')).toBeUndefined();
  });

  it('matches a session by direct or bound run thread', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const a = controller.selected()!;
    a.threadId = 'thread-a';
    const b = controller.create({ workspacePath: 'C:/b' });
    b.currentRunThreadId = 'thread-b';
    expect(controller.sessionForThread('thread-b')?.clientSessionId).toBe(b.clientSessionId);
    expect(controller.sessionForThread('thread-a')?.clientSessionId).toBe(a.clientSessionId);
    expect(controller.sessionForThread('thread-c')).toBeUndefined();
  });

  it('summaries list running and pending sessions including unbound starts', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const a = controller.selected()!;
    a.running = true;
    a.taskProgressMessage = '正在启动';
    const b = runningSession(controller, 'C:/b');
    b.model = { ...b.model, approvals: [{ requestId: 'r1', state: 'REQUESTED' } as never] };
    const summaries = controller.summaries();
    expect(summaries).toHaveLength(2);
    expect(summaries.find((s) => s.clientSessionId === a.clientSessionId)?.running).toBe(true);
    expect(summaries.find((s) => s.clientSessionId === b.clientSessionId)?.pendingApprovals).toBe(1);
  });

  it('never removes a running session and reselects a draft when the selected one closes', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const a = controller.selected()!;
    const b = controller.create({ workspacePath: 'C:/b' });
    controller.bindRunId(b.clientSessionId, 'run-b');
    a.running = true;
    controller.remove(a.clientSessionId);
    expect(controller.sessions.has(a.clientSessionId)).toBe(true);
    controller.select(b.clientSessionId);
    controller.remove(b.clientSessionId);
    expect(controller.sessions.has(b.clientSessionId)).toBe(false);
    expect(controller.forRunId('run-b')).toBeUndefined();
    expect(controller.selectedId).toBe(a.clientSessionId);
  });

  it('prunes pristine drafts but keeps running, drafted, bound, or pending sessions', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const a = controller.selected()!;
    const keep = controller.ensureDraftSession('C:/b');

    const drafted = controller.create({ workspacePath: 'C:/c' });
    drafted.promptDraft = 'half typed';
    const running = runningSession(controller, 'C:/d');
    const bound = controller.create({ workspacePath: 'C:/e' });
    bound.threadId = 'thread-bound';
    const ran = controller.create({ workspacePath: 'C:/f' });
    ran.model = { ...ran.model, activeRun: { runId: 'run-f', state: 'COMPLETED', title: 'done' } as never };
    const pending = controller.create({ workspacePath: 'C:/g' });
    pending.model = { ...pending.model, approvals: [{ requestId: 'r1', state: 'REQUESTED' } as never] };
    const pristine = controller.create({ workspacePath: 'C:/h' });

    controller.pruneIdleDrafts(keep.clientSessionId);

    expect(controller.sessions.has(pristine.clientSessionId)).toBe(false);
    expect(controller.sessions.has(a.clientSessionId)).toBe(false);
    for (const session of [keep, drafted, running, bound, ran, pending]) {
      expect(controller.sessions.has(session.clientSessionId)).toBe(true);
    }
    expect(controller.selectedId).toBe(keep.clientSessionId);

    // A second prune with nothing pristine is a no-op.
    controller.pruneIdleDrafts(keep.clientSessionId);
    expect(controller.sessions.size).toBe(6);
  });

  it('keeps each session composer model across selection and does not copy it onto a new draft', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const a = controller.selected()!;
    a.composerModelId = 'model-a';
    const b = controller.create({ workspacePath: 'C:/b', composerModelId: ' model-b ' });
    expect(b.composerModelId).toBe('model-b');
    controller.select(b.clientSessionId);
    expect(controller.selected()?.composerModelId).toBe('model-b');
    controller.select(a.clientSessionId);
    expect(controller.selected()?.composerModelId).toBe('model-a');
    const draft = controller.ensureDraftSession('C:/c');
    expect(draft.composerModelId).toBeUndefined();
    expect(a.composerModelId).toBe('model-a');
  });

  it('moves a settled conversation onto its stored session id', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const draft = controller.selected()!;
    const fromId = draft.clientSessionId;
    controller.bindRunId(fromId, 'run-1');
    const moved = controller.adoptId(fromId, 'ui-session-1');
    expect(moved?.clientSessionId).toBe('ui-session-1');
    expect(controller.selectedId).toBe('ui-session-1');
    expect(controller.forRunId('run-1')?.clientSessionId).toBe('ui-session-1');
    expect(controller.sessions.has(fromId)).toBe(false);
    const running = runningSession(controller, 'C:/b');
    expect(controller.adoptId(running.clientSessionId, 'ui-session-2')).toBe(running);
    expect(running.clientSessionId).not.toBe('ui-session-2');
  });

  it('generates unique non-empty client session ids', () => {
    expect(nextClientSessionId()).not.toBe(nextClientSessionId());
    expect(nextClientSessionId(0)).toMatch(/^ui-/u);
  });

  it('uses an injected host clock for session createdAtMs and generated clientSessionId', () => {
    const hostNowMs = Date.parse('2026-12-06T04:29:43.000Z');
    const controller = new TaskSessionController({ workspacePath: 'C:/a', now: () => hostNowMs });
    const session = controller.selected()!;
    expect(session.createdAtMs).toBe(hostNowMs);
    expect(session.clientSessionId.startsWith(`ui-${hostNowMs.toString(36)}-`)).toBe(true);
  });

  it('treats typed unlaunched drafts as unlaunched (preserving input on project change) but not pristine', () => {
    const controller = new TaskSessionController({ workspacePath: 'C:/a' });
    const draft = controller.selected()!;
    expect(sessionIsUnlaunchedDraft(undefined)).toBe(false);
    expect(sessionIsUnlaunchedDraft(draft)).toBe(true);
    expect(sessionIsPristineDraft(draft)).toBe(true);

    draft.promptDraft = 'fix login bug';
    expect(sessionIsUnlaunchedDraft(draft)).toBe(true);
    expect(sessionIsPristineDraft(draft)).toBe(false);

    draft.model = { ...draft.model, activeThreadId: 'thread-1' };
    expect(sessionIsUnlaunchedDraft(draft)).toBe(false);
    draft.model = { ...draft.model, activeThreadId: undefined };

    draft.running = true;
    expect(sessionIsUnlaunchedDraft(draft)).toBe(false);
    draft.running = false;

    draft.threadId = 'thread-2';
    expect(sessionIsUnlaunchedDraft(draft)).toBe(false);
  });

  it('formats relative thread timestamps and normalizes multi-line task titles', () => {
    const now = new Date(2026, 11, 17, 21, 15, 0).getTime();
    expect(formatRelativeThreadTime(now - 20_000, now)).toBe('刚刚');
    expect(formatRelativeThreadTime(now - 4 * 60_000, now)).toBe('4分钟前');
    expect(formatRelativeThreadTime(now - 3 * 3_600_000, now)).toBe('3小时前');
    expect(formatRelativeThreadTime(new Date(2026, 11, 16, 10, 0, 0).getTime(), now)).toBe('昨天');
    expect(formatRelativeThreadTime(new Date(2026, 11, 4, 10, 0, 0).getTime(), now)).toBe('12月4日');
    expect(formatRelativeThreadTime(0, now)).toBe('');

    expect(normalizeDisplayTaskTitle('  \n  workbuddy   包月额度 \n 第二行  ')).toBe('workbuddy 包月额度');
    expect(normalizeDisplayTaskTitle('   ')).toBe('未命名会话');
    expect(normalizeDisplayTaskTitle(
      '请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位。\n\n- 目标任务标题：workbuddy包月每月能调gpt-6.3-astra多少额度\n- 目标 threadId：thread-1'
    )).toBe('问题定位：workbuddy包月每月能调gpt-6.3-astra多少额度');
    expect(normalizeDisplayTaskTitle(
      '问题定位：「workbuddy包月每月能调gpt-6.3-astra多少额度」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位。\n\n- 目标任务标题：workbuddy包月每月能调gpt-6.3-astra多少额度\n- 目标 threadId：thread-1'
    )).toBe('问题定位：workbuddy包月每月能调gpt-6.3-astra多少额度');
    expect(normalizeDisplayTaskTitle(
      '问题定位：「workbuddy包月每月能调gpt-6.3-astra多少额度」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务...'
    )).toBe('问题定位：workbuddy包月每月能调gpt-6.3-astra多少额度');
    expect(normalizeDisplayTaskTitle(
      '请使用问题定位子Agent (diagnostics.diagnose_task) 对指定任务做本机错误根因定位'
    )).toBe('请使用问题定位子Agent (diagnostics.diagnose_task) 对指定任务做本机错误根因定位');
    expect(normalizeDisplayTaskTitle(
      '问题定位：「请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位。\n\n- 目标任务标题：请使用问题定位子Agent（diagnostics.diagnose_task）\n- 目标任务标题：编译exe\n- 目标 threadId：thread-old\n- 定位深度：standard（标准问题定位子Agent）'
    )).toBe('问题定位：编译exe');
    expect(normalizeDisplayTaskTitle(
      '问题定位：「问题定位：编译exe」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位'
    )).toBe('问题定位：编译exe');

    expect(threadRowMetaText({
      turnCount: 2,
      recoveryMode: 'NONE',
      recoveryBlocked: false,
      executing: false,
      liveParts: [],
      relativeTime: '4分钟前'
    })).toBe('2 次 Turn · 4分钟前');
  });
});
