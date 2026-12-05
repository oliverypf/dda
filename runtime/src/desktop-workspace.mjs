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
      if (typeof reply.path !== 'string' || !isAbsolute(reply.path) || reply.error)
        finish(new Error('WORKSPACE_CLAIM_FAILED:' + String(reply.error ?? 'invalid directory')));
      else finish(undefined, { path: reply.path, worktree: normalizeWorktreeInfo(reply.worktree) });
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
