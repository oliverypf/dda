import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { desktopBridge } from './desktopBridge';

vi.mock('@tauri-apps/api/core', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tauri-apps/api/core')>(),
  invoke: vi.fn(),
  isTauri: vi.fn(() => true)
}));

vi.mock('@tauri-apps/api/event', async (importOriginal) => ({
  ...await importOriginal<typeof import('@tauri-apps/api/event')>(),
  listen: vi.fn(async () => () => {})
}));

const mockedInvoke = vi.mocked(invoke);
const mockedIsTauri = vi.mocked(isTauri);
const mockedListen = vi.mocked(listen);

describe('desktopBridge', () => {
  beforeEach(() => {
    mockedInvoke.mockReset();
    mockedListen.mockReset();
    mockedIsTauri.mockReturnValue(true);
  });

  it('passes the model chosen for this submission and its session to the desktop host', async () => {
    const options = { threadId: 'thread-A', clientSessionId: 'session-A' };
    await desktopBridge.runModelTask('继续', 'composer-model', options);
    expect(mockedInvoke).toHaveBeenCalledWith('run_model_task', { prompt: '继续', model: 'composer-model', ...options });
  });

  it('returns safe fallbacks and rejects mutating actions when outside Tauri runtime', async () => {
    mockedIsTauri.mockReturnValue(false);

    expect(desktopBridge.isNative()).toBe(false);
    expect(await desktopBridge.hostNowMs()).toBeUndefined();
    expect(await desktopBridge.runtimeSnapshot()).toBeUndefined();
    expect(await desktopBridge.listWorkspace('')).toHaveLength(4);
    expect(await desktopBridge.accessMode()).toEqual({ mode: 'REQUIRE_APPROVAL', scope: 'USER_FILESYSTEM' });
    expect(await desktopBridge.cancelModelTask()).toEqual({ cancelled: false });
    expect(await desktopBridge.runModelTask('hello')).toEqual({
      ok: false,
      error: 'Web 预览没有连接 Cordis runtime',
      plugins: []
    });

    await expect(desktopBridge.saveModelConfig({} as never)).rejects.toThrow('Web 预览不支持保存模型配置');
    await expect(desktopBridge.setAccessMode('FULL_ACCESS', true)).rejects.toThrow('ACCESS_MODE_UNAVAILABLE');
    await expect(desktopBridge.resolveRuntimeClarification('req-1', 'yes')).rejects.toThrow('CLARIFICATION_UNAVAILABLE');
    expect(mockedInvoke).not.toHaveBeenCalled();
  });

  it('normalizes thread counts and validates thread event pages', async () => {
    mockedInvoke.mockResolvedValueOnce({
      threads: [
        { id: 't1', title: 'One', cwd: 'C:/a', turns: [{ id: '1' }, { id: '2' }], createdAtMs: 1, updatedAtMs: 2 }
      ]
    });
    const threads = await desktopBridge.listThreads();
    expect(threads[0]?.turnCount).toBe(2);

    mockedInvoke.mockResolvedValueOnce({ threadId: 'other', events: [], limit: 10, hasMore: false });
    await expect(desktopBridge.listThreadEvents('t1', { limit: 10 })).rejects.toThrow('THREAD_HISTORY_PAGE_INVALID');

    mockedInvoke.mockResolvedValueOnce({ threadId: 't1', events: [1, 2], limit: 1, hasMore: false });
    await expect(desktopBridge.listThreadEvents('t1', { limit: 1 })).rejects.toThrow('THREAD_HISTORY_PAGE_INVALID');

    mockedInvoke.mockResolvedValueOnce({ threadId: 't1', events: [], limit: 10, hasMore: true });
    await expect(desktopBridge.listThreadEvents('t1', { limit: 10 })).rejects.toThrow('THREAD_HISTORY_PAGE_INVALID');

    mockedInvoke.mockResolvedValueOnce({
      threadId: 't1',
      thread: { id: 't1', title: 'One', cwd: 'C:/a', turns: [{}], createdAtMs: 1, updatedAtMs: 2 },
      events: [],
      limit: 10,
      hasMore: true,
      nextCursor: 'cursor-2'
    });
    const page = await desktopBridge.listThreadEvents('t1', { limit: 10 });
    expect(page.thread?.turnCount).toBe(1);
    expect(page.nextCursor).toBe('cursor-2');
  });

  it('shapes approval, clarification, archive and worktree listener payloads', async () => {
    expect(await desktopBridge.archiveThreads([])).toEqual({ movedEventCount: 0 });
    expect(mockedInvoke).not.toHaveBeenCalled();

    await desktopBridge.storageCapacity();
    expect(mockedInvoke).toHaveBeenLastCalledWith('storage_capacity');

    await desktopBridge.archiveStaleEvents({ maxAgeDays: 7, vacuum: true });
    expect(mockedInvoke).toHaveBeenLastCalledWith('archive_stale_events', { maxAgeDays: 7, vacuum: true });

    await desktopBridge.resolveRuntimeApproval('req-1', true, 'sha256:abc', { alwaysAllow: true, sessionId: 's1' });
    expect(mockedInvoke).toHaveBeenLastCalledWith('resolve_runtime_approval', {
      requestId: 'req-1',
      approved: true,
      displayedDigest: 'sha256:abc',
      alwaysAllow: true,
      sessionId: 's1'
    });

    await desktopBridge.resolveRuntimeClarification('req-2', 'answer', { selectedOptionId: 'opt-1', runId: 'r1' });
    expect(mockedInvoke).toHaveBeenLastCalledWith('resolve_runtime_clarification', {
      requestId: 'req-2',
      answer: 'answer',
      selectedOptionId: 'opt-1',
      runId: 'r1'
    });

    await desktopBridge.steerRuntimeTask('bsk已经启动了', { sessionId: 's1', runId: 'r1' });
    expect(mockedInvoke).toHaveBeenLastCalledWith('steer_runtime_task', {
      text: 'bsk已经启动了',
      sessionId: 's1',
      runId: 'r1'
    });

    let capturedHandler: ((event: { payload: unknown }) => void) | undefined;
    mockedListen.mockImplementationOnce(async (_event, cb) => {
      capturedHandler = cb as (event: { payload: unknown }) => void;
      return () => {};
    });
    const received: Array<{
      clientSessionId: string;
      path: string;
      branch: string;
      primary?: string;
      baseCommit?: string;
      primaryDirtyCount?: number;
    }> = [];
    await desktopBridge.listenTaskWorktree((notice) => received.push(notice));
    capturedHandler?.({ payload: { clientSessionId: 's1', path: '' } });
    capturedHandler?.({ payload: { clientSessionId: 's1', path: 'C:/wt', branch: 'feat' } });
    capturedHandler?.({
      payload: {
        clientSessionId: 's2',
        path: 'C:/wt2',
        branch: 'feat2',
        primary: 'C:/repo',
        baseCommit: 'abc1234def5678',
        primaryDirtyCount: 3
      }
    });
    expect(received).toEqual([
      { clientSessionId: 's1', path: 'C:/wt', branch: 'feat' },
      {
        clientSessionId: 's2',
        path: 'C:/wt2',
        branch: 'feat2',
        primary: 'C:/repo',
        baseCommit: 'abc1234def5678',
        primaryDirtyCount: 3
      }
    ]);
  });

  it('reads authoritative host wall clock timestamps when running in Tauri', async () => {
    mockedInvoke.mockResolvedValueOnce(1796531391508);
    expect(await desktopBridge.hostNowMs()).toBe(1796531391508);
    expect(mockedInvoke).toHaveBeenLastCalledWith('host_now_ms');

    mockedInvoke.mockResolvedValueOnce(0);
    expect(await desktopBridge.hostNowMs()).toBeUndefined();
  });
});
