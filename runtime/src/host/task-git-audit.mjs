import { createGitObserver } from '../git-observer.mjs';

const PRE_ACTION_GIT_REUSE_TTL_MS = 30_000;
const READONLY_GIT_REUSE_TTL_MS = 30_000;
const POST_ACTION_RUN_COMPLETED_REUSE_TTL_MS = 5_000;
const PRE_ACTION_REUSABLE_KINDS = new Set(['ACTION_AUTHORIZED', 'ACTION_LEASED']);
const POST_ACTION_FOLLOWUP_REUSABLE_KINDS = new Set(['ACTION_OBSERVATION_DEGRADED', 'SCOPE_VIOLATION']);

/**
 * Coordinates pre/post-action Git audit checkpoints and trajectory action
 * events for a single task run, reusing fresh pre-action git observations
 * across immediate ACTION_REQUESTED -> ACTION_AUTHORIZED -> ACTION_LEASED
 * transitions (and post-execution checkpoints for read-only commands/network
 * requests) while always re-sampling post-execution checkpoints for mutating
 * commands. Identical observation payloads within a run are persisted once
 * and referenced by observationDigest + reusedFromEventId on subsequent
 * checkpoints to avoid bloating the trajectory database.
 */
export function createTaskGitAudit({
  runId,
  getWorkspaceRoot,
  isDeferredWorkspace,
  gitAudit,
  trajectory,
  gitObserverTimeoutMs = 60_000,
  gitObserverUntracked = 'normal',
  onInitialObservation
}) {
  let gitAuditLoadError;
  let gitObserver;
  let lastPreActionGitObservation;
  let lastPostActionGitObservation;
  let lastFreshGitObservation;
  let hasUnobservedActionSinceFreshSnapshot = false;
  const persistedObservationEventIds = new Map();

  const appendGitAuditCheckpoint = async (checkpointKind, correlation = {}, details = {}) => {
    const workspaceRoot = getWorkspaceRoot();
    if (isDeferredWorkspace() && !workspaceRoot) return {};
    if (!gitObserver) {
      try {
        await gitAudit.load();
      } catch (error) {
        gitAuditLoadError = error instanceof Error ? error.message.slice(0, 120) : 'GIT_AUDIT_LOAD_FAILED';
      }
      gitObserver = createGitObserver({
        workspaceRoot,
        timeoutMs: gitObserverTimeoutMs,
        untrackedFiles: gitObserverUntracked
      });
    }
    const safeCorrelation = Object.fromEntries(
      Object.entries(correlation).filter(([, value]) => typeof value === 'string' && value.trim())
    );
    const operationId = safeCorrelation.operationId;
    const isReadOnlyAction = details?.readOnly === true || details?.capability === 'network.request';
    let observation;
    let errorCode = gitAuditLoadError;
    const now = Date.now();
    const canReusePreAction = !errorCode
      && (PRE_ACTION_REUSABLE_KINDS.has(checkpointKind) || (isReadOnlyAction && (checkpointKind === 'ACTION_EXECUTED' || checkpointKind === 'ACTION_FAILED')))
      && operationId
      && lastPreActionGitObservation?.operationId === operationId
      && lastPreActionGitObservation.observation
      && (now - lastPreActionGitObservation.capturedAtMs) <= PRE_ACTION_GIT_REUSE_TTL_MS;
    const canReusePostActionFollowup = !errorCode
      && POST_ACTION_FOLLOWUP_REUSABLE_KINDS.has(checkpointKind)
      && operationId
      && lastPostActionGitObservation?.operationId === operationId
      && lastPostActionGitObservation.observation
      && (now - lastPostActionGitObservation.capturedAtMs) <= PRE_ACTION_GIT_REUSE_TTL_MS;
    const canReuseReadOnlyRecent = !errorCode
      && (isReadOnlyAction || details?.capability === 'shell.execute')
      && checkpointKind === 'ACTION_REQUESTED'
      && lastFreshGitObservation?.observation
      && (now - lastFreshGitObservation.capturedAtMs) <= READONLY_GIT_REUSE_TTL_MS;
    const canReuseCleanRunCompleted = !errorCode
      && checkpointKind === 'RUN_COMPLETED'
      && !hasUnobservedActionSinceFreshSnapshot
      && lastFreshGitObservation?.observation
      && (now - lastFreshGitObservation.capturedAtMs) <= POST_ACTION_RUN_COMPLETED_REUSE_TTL_MS;
    if (canReusePreAction) {
      observation = lastPreActionGitObservation.observation;
      if (PRE_ACTION_REUSABLE_KINDS.has(checkpointKind) && !isReadOnlyAction) {
        hasUnobservedActionSinceFreshSnapshot = true;
      }
      if (checkpointKind === 'ACTION_EXECUTED' || checkpointKind === 'ACTION_FAILED') {
        lastPreActionGitObservation = undefined;
        if (operationId && observation) {
          lastPostActionGitObservation = { operationId, observation, capturedAtMs: now };
        }
      }
    } else if (canReusePostActionFollowup) {
      observation = lastPostActionGitObservation.observation;
    } else if (canReuseReadOnlyRecent) {
      observation = lastFreshGitObservation.observation;
      if (!isReadOnlyAction) {
        hasUnobservedActionSinceFreshSnapshot = true;
      }
      if (operationId) {
        lastPreActionGitObservation = { operationId, observation, capturedAtMs: lastFreshGitObservation.capturedAtMs };
      }
    } else if (canReuseCleanRunCompleted) {
      observation = lastFreshGitObservation.observation;
    } else {
      try {
        if (errorCode) throw new Error(errorCode);
        observation = await gitObserver.snapshot({ reason: 'OBSERVATION' });
        const capturedAtMs = Date.now();
        if (observation) {
          lastFreshGitObservation = { observation, capturedAtMs };
          hasUnobservedActionSinceFreshSnapshot = false;
        }
        if (checkpointKind === 'ACTION_REQUESTED' && operationId && observation) {
          lastPreActionGitObservation = { operationId, observation, capturedAtMs };
          if (!isReadOnlyAction) {
            hasUnobservedActionSinceFreshSnapshot = true;
          }
        } else if (checkpointKind === 'ACTION_EXECUTED' || checkpointKind === 'ACTION_FAILED') {
          lastPreActionGitObservation = undefined;
          if (operationId && observation) {
            lastPostActionGitObservation = { operationId, observation, capturedAtMs };
          }
        } else if (!PRE_ACTION_REUSABLE_KINDS.has(checkpointKind)) {
          lastPreActionGitObservation = undefined;
        }
      } catch (error) {
        lastPreActionGitObservation = undefined;
        errorCode = error instanceof Error ? error.message.slice(0, 120) : 'GIT_OBSERVER_FAILED';
      }
    }
    const observationDigest = observation?.observationDigest;
    const reusedFromEventId = observationDigest ? persistedObservationEventIds.get(observationDigest) : undefined;
    const persistFullObservation = Boolean(observation && !reusedFromEventId);
    const event = await trajectory.append({
      runId,
      kind: 'GitStateObserved',
      payload: {
        checkpointKind,
        ...(Object.keys(safeCorrelation).length > 0 ? { correlation: safeCorrelation } : {}),
        ...(Object.keys(details).length > 0 ? { details } : {}),
        ...(persistFullObservation ? { observation } : {}),
        ...(observationDigest && reusedFromEventId ? { observationDigest, reusedFromEventId } : {}),
        ...(errorCode ? { errorCode } : {})
      },
      sensitivity: 'SECURITY_AUDIT'
    });
    if (persistFullObservation && observationDigest && event?.eventId) {
      persistedObservationEventIds.set(observationDigest, event.eventId);
    }
    try {
      const checkpoint = await gitAudit.append({
        runId,
        eventId: event.eventId,
        eventSequence: event.sequence,
        checkpointKind,
        status: details.auditStatus ?? (errorCode ? 'AUDIT_DEGRADED' : 'READY'),
        ...(details.scopeSnapshotDigest ? { scopeSnapshotDigest: details.scopeSnapshotDigest } : {}),
        ...(observationDigest ? { observationDigest } : {}),
        trajectoryRootDigest: event.recordDigest,
        ...(persistFullObservation ? { observation } : {}),
        ...(errorCode ? { errorCode } : {}),
        ...(Object.keys(safeCorrelation).length > 0 ? { correlation: safeCorrelation } : {})
      });
      return { event, checkpoint, ...(observation ? { observation } : {}) };
    } catch (error) {
      return {
        event,
        checkpoint: undefined,
        ...(observation ? { observation } : {}),
        status: 'AUDIT_DEGRADED',
        errorCode: error instanceof Error ? error.message.slice(0, 120) : 'GIT_AUDIT_STORE_FAILED'
      };
    }
  };

  const appendActionEvent = (kind, payload) => trajectory.append({
    runId,
    kind,
    payload,
    sensitivity: 'SECURITY_AUDIT'
  });

  const startGitAudit = async ({ setRuntimePhase, resumeRequested, thread, resumeSourceRunId }) => {
    setRuntimePhase('INITIAL_GIT_AUDIT');
    const initialAudit = await appendGitAuditCheckpoint(
      resumeRequested ? 'RESUME_STARTED' : 'RUN_STARTED',
      thread ? { threadId: thread.id } : {},
      resumeSourceRunId ? { resumedFromRunId: resumeSourceRunId } : {}
    );
    const observation = initialAudit.observation ?? initialAudit.checkpoint?.observation ?? initialAudit.event?.payload?.observation;
    onInitialObservation?.(observation);
    return observation;
  };

  return {
    appendGitAuditCheckpoint,
    appendActionEvent,
    startGitAudit
  };
}
