import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';

export const needsProjectTool = name => /^(?:workspace\.|kernel\.workspace_|file\.|presentation\.|drama\.|subagent\.)/u.test(name)
  || name === 'shell.execute' || name === 'test.execute';

export function normalizeWorktreeInfo(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const branch = typeof raw.branch === 'string' ? raw.branch.trim() : '';
  const primary = typeof raw.primary === 'string' ? raw.primary.trim() : '';
  const baseCommit = typeof raw.baseCommit === 'string' ? raw.baseCommit.trim() : '';
  const primaryDirtyCount = Number.isInteger(raw.primaryDirtyCount) && raw.primaryDirtyCount >= 0
    ? raw.primaryDirtyCount
    : 0;
  if (!branch && !primary && !baseCommit && primaryDirtyCount === 0) return undefined;
  return { branch, primary, baseCommit, primaryDirtyCount };
}

export function normalizeWorkspaceOccupants(raw) {
  if (!Array.isArray(raw)) return [];
  const result = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const sessionId = typeof item.sessionId === 'string' ? item.sessionId.trim() : '';
    if (!sessionId) continue;
    const runId = typeof item.runId === 'string' && item.runId.trim() ? item.runId.trim() : undefined;
    const threadId = typeof item.threadId === 'string' && item.threadId.trim() ? item.threadId.trim() : undefined;
    const pid = Number.isInteger(item.pid) && item.pid > 0 ? item.pid : undefined;
    const startedAtMs = Number.isFinite(item.startedAtMs) && item.startedAtMs > 0 ? Math.trunc(item.startedAtMs) : undefined;
    const workspace = typeof item.workspace === 'string' && item.workspace.trim() ? item.workspace.trim() : undefined;
    const promptPreview = typeof item.promptPreview === 'string' && item.promptPreview.trim()
      ? item.promptPreview.replace(/\s+/gu, ' ').trim()
      : undefined;
    result.push({
      sessionId,
      ...(runId ? { runId } : {}),
      ...(threadId ? { threadId } : {}),
      ...(pid !== undefined ? { pid } : {}),
      ...(startedAtMs !== undefined ? { startedAtMs } : {}),
      ...(workspace ? { workspace } : {}),
      ...(promptPreview ? { promptPreview } : {}),
      readOnly: item.readOnly === true
    });
  }
  return result;
}

function formatElapsedZh(startedAtMs, nowMs) {
  const secs = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m${secs % 60}s`;
  return `${Math.floor(secs / 3600)}h${Math.floor((secs % 3600) / 60)}m`;
}

export function formatWorkspaceOccupants(occupants, nowMs = Date.now()) {
  const list = normalizeWorkspaceOccupants(occupants);
  if (list.length === 0) return '';
  const maxShown = 3;
  const parts = list.slice(0, maxShown).map((occ) => {
    const details = [];
    if (occ.runId) details.push(`run=${occ.runId}`);
    if (occ.pid !== undefined) details.push(`pid=${occ.pid}`);
    if (occ.startedAtMs !== undefined) details.push(`已运行 ${formatElapsedZh(occ.startedAtMs, nowMs)}`);
    if (occ.promptPreview) details.push(`任务="${occ.promptPreview}"`);
    return details.length > 0
      ? `会话 ${occ.sessionId}（${details.join(', ')}）`
      : `会话 ${occ.sessionId}`;
  });
  const summary = parts.join('；');
  return list.length > maxShown ? `${summary} 等共 ${list.length} 个并发任务` : summary;
}

// The parent owns the launch directory and the concurrent worktree lease.
// A reply is accepted only on the task's stdin and for this claim.
export function claimDesktopWorkspace(input, emit, signal, options = {}) {
  if (!input) throw new Error('WORKSPACE_HOST_UNAVAILABLE');
  signal.throwIfAborted();
  const requestId = randomUUID();
  const preferPrimary = options?.preferPrimary === true;
  const readOnly = options?.readOnly === true;
  return new Promise((resolve, reject) => {
    const finish = (error, claimed) => {
      clearTimeout(timer);
      input.off('line', receive);
      input.off('close', closed);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error);
      else resolve(claimed);
    };
    const aborted = () => finish(signal.reason);
    const closed = () => finish(new Error('WORKSPACE_HOST_UNAVAILABLE'));
    const receive = line => {
      let reply;
      try { reply = JSON.parse(line); } catch { return; }
      if (reply?.type !== 'workspace.claim_result' || reply.requestId !== requestId) return;
      if (typeof reply.path !== 'string' || !isAbsolute(reply.path) || reply.error) {
        const occupants = normalizeWorkspaceOccupants(reply.occupants);
        const baseError = String(reply.error ?? 'invalid directory');
        const occupantSummary = occupants.length > 0 && !baseError.includes('占用方')
          ? formatWorkspaceOccupants(occupants)
          : '';
        const detail = occupantSummary ? `${baseError} 占用方：${occupantSummary}` : baseError;
        const err = new Error('WORKSPACE_CLAIM_FAILED:' + detail);
        err.code = 'WORKSPACE_CLAIM_FAILED';
        if (occupants.length > 0) err.occupants = occupants;
        finish(err);
      } else {
        const sharedWithOccupants = normalizeWorkspaceOccupants(reply.sharedWithOccupants);
        const sharedReason = typeof reply.sharedReason === 'string' && reply.sharedReason.trim()
          ? reply.sharedReason.trim()
          : undefined;
        finish(undefined, {
          path: reply.path,
          worktree: normalizeWorktreeInfo(reply.worktree),
          ...(sharedWithOccupants.length > 0
            ? { sharedWithOccupants, ...(sharedReason ? { sharedReason } : {}) }
            : {})
        });
      }
    };
    const timer = setTimeout(() => finish(new Error('WORKSPACE_CLAIM_TIMEOUT')), 120000);
    input.on('line', receive);
    input.once('close', closed);
    signal.addEventListener('abort', aborted, { once: true });
    emit('workspace.claim_requested', {
      requestId,
      ...(preferPrimary ? { preferPrimary: true } : {}),
      ...(readOnly ? { readOnly: true } : {})
    });
  });
}
