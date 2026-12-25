import { RECOVERY_LINEAGE_RUN_LIMIT } from './side-effect-step-reconcile.mjs';

export const WRITTEN_FILE_TOOL_NAMES = Object.freeze([
  'file.write',
  'file.patch',
  'presentation.build',
  'presentation.patch',
  'diagram.build',
  'diagram.patch',
  'drama.build',
  'drama.patch'
]);
const WRITTEN_FILE_TOOL_SET = new Set(WRITTEN_FILE_TOOL_NAMES);

const unwrap = event => event?.payload?.payload ?? event?.payload;
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const safeRelativePath = value => !/[:\u0000-\u001f\u007f]/.test(value)
  && !/^[\\/]/.test(value)
  && !value.replaceAll('\\', '/').split('/').some(part => part === '..' || part === '.');
const safeAbsolutePath = value => {
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (/^[A-Za-z]:[\\/](?![\\/])/.test(value)) {
    const rest = value.slice(3);
    const parts = rest.replaceAll('\\', '/').split('/');
    return rest.length > 0 && !rest.includes(':')
      && parts.some(Boolean)
      && !parts.some(part => part === '..' || part === '.');
  }
  if (/^\/(?!\/)/.test(value)) {
    const rest = value.slice(1);
    const parts = rest.split('/');
    return rest.length > 0 && !/[\\:]/.test(rest)
      && parts.some(Boolean)
      && !parts.some(part => part === '..' || part === '.');
  }
  return false;
};
export const isSafeWrittenFilePath = value => typeof value === 'string' && value.length > 0 && value.length <= 512
  && (safeRelativePath(value) || safeAbsolutePath(value));
export const isValidWrittenFileEvidence = (payload) => Boolean(
  payload
  && typeof payload === 'object'
  && payload.ok !== false
  && (payload.state === undefined || payload.state === 'SUCCEEDED')
  && !(typeof payload.errorCode === 'string' && payload.errorCode.trim().length > 0)
  && WRITTEN_FILE_TOOL_SET.has(payload.name)
  && isSafeWrittenFilePath(payload.path)
  && digest(payload.contentDigest)
  && digest(payload.outputDigest)
);
const invalidWrittenFileReason = (payload) => {
  if (!payload || typeof payload !== 'object') return 'MALFORMED_PAYLOAD';
  if (payload.ok === false || (typeof payload.state === 'string' && payload.state !== 'SUCCEEDED')
    || (typeof payload.errorCode === 'string' && payload.errorCode.trim().length > 0)) {
    return 'FAILED_WRITE_EVIDENCE';
  }
  if (!WRITTEN_FILE_TOOL_SET.has(payload.name)) return 'INVALID_TOOL';
  if (!isSafeWrittenFilePath(payload.path)) return 'UNSAFE_PATH';
  if (!digest(payload.contentDigest)) return 'INVALID_CONTENT_DIGEST';
  if (!digest(payload.outputDigest)) return 'INVALID_OUTPUT_DIGEST';
  return 'INVALID_EVIDENCE';
};
const key = path => process.platform === 'win32' ? path.replaceAll('\\', '/').toLowerCase() : path.replaceAll('\\', '/');

// Restore actual successful writes only from the selected checkpoint lineage.
// These facts cannot authorize another write or upgrade its verification.
export async function resumeWrittenFiles({
  events = [],
  sourceRunId,
  checkpointDigest,
  threadId,
  promptDigest,
  workspace,
  mode,
  degradeOnInvalidEvidence = false,
  forceResume = false,
  onDegraded
} = {}) {
  if (mode !== 'CONTROLLED' || !sourceRunId || !digest(checkpointDigest)) return [];
  const allowEvidenceDegrade = degradeOnInvalidEvidence === true || forceResume === true;
  const allowLineageDegrade = forceResume === true;
  const runs = [], visited = new Set();
  let runId = sourceRunId, expectedCheckpoint = checkpointDigest;
  while (runId) {
    if (visited.has(runId) || visited.size >= RECOVERY_LINEAGE_RUN_LIMIT) {
      if (allowLineageDegrade) {
        await onDegraded?.({
          code: 'RECOVERY_LINEAGE_INVALID',
          reason: visited.has(runId) ? 'LINEAGE_CYCLE' : 'LINEAGE_DEPTH_LIMIT',
          runId,
          degraded: true,
          forced: true,
          skippedInvalidCount: 0,
          skippedEvents: [],
          truncatedFileCount: 0,
          restoredCount: 0
        });
        return [];
      }
      throw new Error('RECOVERY_LINEAGE_INVALID');
    }
    visited.add(runId);
    const source = events.filter(event => event.runId === runId);
    const created = source.filter(event => event.kind === 'TaskRunCreated');
    const creation = unwrap(created[0]);
    // Each prior turn has its own prompt; the continuation belongs to the new run.
    if (created.length !== 1 || creation?.requestedMode !== 'CONTROLLED' || !digest(creation.promptDigest)
      || !digest(promptDigest)
      || !source.some(event => event.kind === 'ThreadCheckpointCommitted' && unwrap(event)?.threadId === threadId
        && unwrap(event)?.checkpointDigest === expectedCheckpoint && unwrap(event)?.checkpoint?.runId === runId)) {
      if (allowLineageDegrade) {
        await onDegraded?.({
          code: 'RECOVERY_LINEAGE_INVALID',
          reason: 'LINEAGE_CHECKPOINT_MISMATCH',
          runId,
          degraded: true,
          forced: true,
          skippedInvalidCount: 0,
          skippedEvents: [],
          truncatedFileCount: 0,
          restoredCount: 0
        });
        return [];
      }
      throw new Error('RECOVERY_LINEAGE_INVALID');
    }
    runs.unshift(source);
    runId = creation.sourceRunId;
    expectedCheckpoint = creation.sourceCheckpointDigest;
    if (runId && !digest(expectedCheckpoint)) {
      if (allowLineageDegrade) {
        await onDegraded?.({
          code: 'RECOVERY_LINEAGE_INVALID',
          reason: 'LINEAGE_PARENT_DIGEST_INVALID',
          runId,
          degraded: true,
          forced: true,
          skippedInvalidCount: 0,
          skippedEvents: [],
          truncatedFileCount: 0,
          restoredCount: 0
        });
        return [];
      }
      throw new Error('RECOVERY_LINEAGE_INVALID');
    }
  }
  const files = new Map();
  const skippedEvents = [];
  let skippedInvalidCount = 0;
  for (const event of runs.flat()) {
    if (event.kind !== 'TaskFileWritten') continue;
    const p = unwrap(event);
    if (!isValidWrittenFileEvidence(p)) {
      if (!allowEvidenceDegrade) throw new Error('RECOVERY_FILE_EVIDENCE_INVALID');
      // Drop any earlier restored claim for the same path when a later event
      // for that path recorded failed/incomplete/EBUSY write evidence.
      if (typeof p?.path === 'string' && p.path.trim()) files.delete(key(p.path));
      skippedInvalidCount += 1;
      if (skippedEvents.length < 16) {
        skippedEvents.push({
          ...(typeof event.eventId === 'string' && event.eventId ? { eventId: event.eventId.slice(0, 120) } : {}),
          ...(typeof event.runId === 'string' && event.runId ? { runId: event.runId.slice(0, 120) } : {}),
          reason: invalidWrittenFileReason(p),
          ...(typeof p?.name === 'string' && p.name ? { name: p.name.slice(0, 64) } : {}),
          ...(typeof p?.errorCode === 'string' && p.errorCode.trim() ? { errorCode: p.errorCode.trim().slice(0, 64) } : {})
        });
      }
      continue;
    }
    files.set(key(p.path), { id: event.eventId, name: p.name, path: p.path, contentDigest: p.contentDigest,
      outputDigest: p.outputDigest, state: 'SUCCEEDED', sourceEventId: event.eventId });
  }
  let truncatedFileCount = 0;
  let candidateFiles = [...files.values()];
  if (candidateFiles.length > 128) {
    if (!allowEvidenceDegrade) throw new Error('RECOVERY_FILE_LIMIT');
    truncatedFileCount = candidateFiles.length - 128;
    candidateFiles = candidateFiles.slice(-128);
  }
  // A later edit or a missing file must not be replayed as a successful write.
  // Dropping that record lets an explicit continue proceed from the current
  // workspace instead of aborting before the model starts.
  const restored = [];
  for (const file of candidateFiles) {
    let current;
    try { current = await workspace.read(file.path, 1); }
    catch (error) {
      if (String(error?.message ?? '').startsWith('WORKSPACE_BINARY_FILE:')
        && typeof workspace.readForInspection === 'function') {
        try { current = await workspace.readForInspection(file.path, 1); }
        catch { continue; }
      } else {
        continue;
      }
    }
    if (current?.digest === file.contentDigest) restored.push(file);
  }
  if (skippedInvalidCount > 0 || truncatedFileCount > 0) {
    await onDegraded?.({
      code: skippedInvalidCount > 0 ? 'RECOVERY_FILE_EVIDENCE_INVALID' : 'RECOVERY_FILE_LIMIT',
      degraded: true,
      forced: forceResume === true,
      skippedInvalidCount,
      skippedEvents,
      truncatedFileCount,
      restoredCount: restored.length
    });
  }
  return restored;
}
