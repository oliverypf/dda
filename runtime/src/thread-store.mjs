import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { mergeRecordsById, persistJsonFile, readPersistentJsonFile } from './persistent-json-store.mjs';
import { sameThreadWorkspace } from './thread-workspace.mjs';

const THREAD_STATES = Object.freeze(['IDLE', 'RUNNING', 'PAUSED', 'FAILED', 'COMPLETED']);
const CHECKPOINT_PHASES = Object.freeze(['CLASSIFYING', 'PRECHECKING', 'ROUTING', 'ALLOCATING_CONTEXTS', 'PLANNING', 'EXECUTING', 'VERIFYING', 'DIAGNOSING', 'RECOVERING']);
const CHECKPOINT_FORBIDDEN = /(?:prompt|message|reasoning|credential|password|secret|token|authorization|api[_-]?key|private[_-]?key)/i;
// Classify the legacy progress marker separately from a real planner DAG.
// PLAN is a shape hint for the UI; execution still validates the full DAG.
export const checkpointResumeMode = (checkpoint) => {
  if (!checkpoint) return 'NONE';
  const plan = checkpoint.plan;
  if (plan && !Array.isArray(plan) && Array.isArray(plan.steps ?? plan.plan)
    && (plan.steps ?? plan.plan).length > 0) return 'PLAN';
  if (['CLASSIFYING', 'PRECHECKING', 'ROUTING', 'ALLOCATING_CONTEXTS', 'PLANNING'].includes(checkpoint.phase)
    && Array.isArray(plan) && plan.length === 1 && plan[0]?.id === 'classify'
    && plan[0]?.status === 'RUNNING' && /^sha256:[0-9a-f]{64}$/u.test(plan[0]?.actionDigest ?? '')) {
    return 'PREPARATION';
  }
  // Backward compatibility for persisted PRECHECKING checkpoints written
  // before the classify preparation marker was restored. Empty/malformed
  // plan payloads (such as `{ steps: [] }`) still classify as INVALID.
  if (checkpoint.phase === 'PRECHECKING' && plan === undefined) {
    return 'PREPARATION';
  }
  return 'INVALID';
};

// An uncertain side-effect step is not resumed in place. Replaying it could
// apply the same external effect twice, and continue or retry of this plan
// would hit the same reconciliation block. Report the affected steps so the
// caller can start a fresh plan that inspects the workspace and finishes the
// original task. This is a read projection only; it is not a request for the
// user to verify the outcome. checkpointResumeMode stays the shape classifier.
export const checkpointRecoveryBlock = (checkpoint) => {
  const plan = checkpoint?.plan;
  const steps = plan && !Array.isArray(plan)
    ? (Array.isArray(plan.steps) ? plan.steps : Array.isArray(plan.plan) ? plan.plan : undefined)
    : undefined;
  if (!steps) return undefined;
  let blocked = false;
  let verificationPending = false;
  let uncertainSideEffect = false;
  const stepIds = [];
  for (const step of steps) {
    if (step?.status === 'SUCCEEDED' && step?.verificationPending === true) {
      verificationPending = true;
      blocked = true;
      const stepId = typeof step.stepId === 'string' && step.stepId && step.stepId.length <= 160 ? step.stepId : undefined;
      if (stepId && !stepIds.includes(stepId) && stepIds.length < 128) stepIds.push(stepId);
      continue;
    }
    if (step?.status !== 'BLOCKED' || step?.errorCode !== 'SIDE_EFFECT_OUTCOME_UNCERTAIN') continue;
    blocked = true;
    uncertainSideEffect = true;
    const stepId = typeof step.stepId === 'string' && step.stepId && step.stepId.length <= 160 ? step.stepId : undefined;
    if (stepId && !stepIds.includes(stepId) && stepIds.length < 128) stepIds.push(stepId);
  }
  return blocked && stepIds.length
    ? verificationPending && !uncertainSideEffect
      ? { reasonCode: 'VERIFICATION_SERVICE_UNAVAILABLE', stepIds, verificationOnly: true }
      : { reasonCode: 'SIDE_EFFECT_OUTCOME_UNCERTAIN', stepIds }
    : undefined;
};

// ThreadCreated stores only a title digest. The visible title in the local
// snapshot is the original user task, recovered when its digest matches.
export const recoverableThreadGoal = (thread) => {
  const title = String(thread?.title ?? '').trim();
  if (!title) return '';
  if (/^(?:dda task|new thread)$/iu.test(title)) return '';
  if (/^Thread [a-f0-9]{8}$/iu.test(title)) return '';
  return title;
};
const checkpointDigest = (value) => {
  const { checkpointDigest: _ignored, ...unsigned } = value;
  return `sha256:${createHash('sha256').update(canonical(unsigned), 'utf8').digest('hex')}`;
};
const titleDigest = (value) => `sha256:${createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex')}`;
// Storage pages are ordered by random run ID for stable pagination, not time.
// A thread can span several runs; replay it in the same order as its history.
export const compareThreadEvents = (a, b) => a.emittedAtMs - b.emittedAtMs
  || (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0) || a.sequence - b.sequence;
export const checkpointClearApplies = (checkpointRunId, event) => {
  const clearingRunId = event.payload?.runId ?? event.runId;
  return !checkpointRunId || clearingRunId === checkpointRunId
    || clearingRunId === `thread:${event.payload?.threadId}`;
};
const canonical = (value) => Array.isArray(value)
  ? `[${value.map(canonical).join(',')}]`
  : value && typeof value === 'object'
    ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
    : JSON.stringify(value) ?? 'null';

const MAX_CHECKPOINT_BYTES = 80 * 1024;

const compactCheckpointContext = (context, { maxText = 500, maxActions = 16 } = {}) => {
  if (!context || typeof context !== 'object' || Array.isArray(context)) return undefined;
  return {
    ...(typeof context.text === 'string' ? { text: context.text.slice(0, maxText) } : {}),
    ...(typeof context.conclusionText === 'string' ? { conclusionText: context.conclusionText.slice(0, maxText) } : {}),
    ...(maxActions > 0 && Array.isArray(context.actions) ? { actions: structuredClone(context.actions.slice(-maxActions)) } : {})
  };
};

const boundCheckpointForEvent = (record, maxBytes = MAX_CHECKPOINT_BYTES) => {
  if (Buffer.byteLength(JSON.stringify(record), 'utf8') <= maxBytes) return record;
  const bounded = structuredClone(record);
  const fits = () => Buffer.byteLength(JSON.stringify(bounded), 'utf8') <= maxBytes;
  const steps = bounded.plan && !Array.isArray(bounded.plan) && Array.isArray(bounded.plan.steps)
    ? bounded.plan.steps
    : [];
  for (const step of steps) {
    if (step.verificationContextRef) delete step.verificationContext;
  }
  if (fits()) return bounded;
  for (const [maxText, maxActions] of [[500, 16], [200, 4], [120, 0]]) {
    for (const step of steps) {
      if (!step.verificationContext) continue;
      step.verificationContext = compactCheckpointContext(step.verificationContext, { maxText, maxActions });
    }
    if (fits()) return bounded;
  }
  for (const step of steps) delete step.verificationContext;
  if (fits()) return bounded;
  delete bounded.roleContexts;
  if (fits()) return bounded;
  if (Array.isArray(bounded.actionDigests)) {
    bounded.actionDigests = bounded.actionDigests.slice(-8);
    if (fits()) return bounded;
    delete bounded.actionDigests;
    if (fits()) return bounded;
  }
  if (bounded.recovery && typeof bounded.recovery === 'object') {
    if (Array.isArray(bounded.recovery.previousActionObservations)) {
      for (const keep of [8, 4, 0]) {
        if (keep === 0) delete bounded.recovery.previousActionObservations;
        else bounded.recovery.previousActionObservations = bounded.recovery.previousActionObservations.slice(-keep);
        if (fits()) return bounded;
      }
    }
    if (Array.isArray(bounded.recovery.previousActionDigests)) {
      bounded.recovery.previousActionDigests = bounded.recovery.previousActionDigests.slice(-8);
      if (fits()) return bounded;
    }
  }
  if (Array.isArray(bounded.pendingActions)) {
    bounded.pendingActions = bounded.pendingActions.slice(0, 4).map((item) => String(item).slice(0, 160));
    if (fits()) return bounded;
  }
  for (const maxAnswer of [400, 160, 64]) {
    for (const step of steps) {
      if (typeof step.userAnswer === 'string' && step.userAnswer.length > maxAnswer) {
        step.userAnswer = step.userAnswer.slice(0, maxAnswer);
      }
    }
    if (fits()) return bounded;
  }
  for (const maxSummary of [300, 160, 80, 40]) {
    for (const step of steps) {
      if (typeof step.summary === 'string' && step.summary.length > maxSummary) {
        step.summary = step.summary.slice(0, maxSummary);
      }
    }
    if (fits()) return bounded;
  }
  return bounded;
};

const safeCheckpoint = (value, depth = 0) => {
  if (depth > 5) throw new Error('THREAD_CHECKPOINT_TOO_DEEP');
  if (value === undefined || value === null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return value.replace(/[\u0000-\u001f\u007f\r\n]+/g, ' ').trim().slice(0, 1000);
  if (Array.isArray(value)) {
    if (value.length > 64) throw new Error('THREAD_CHECKPOINT_TOO_LARGE');
    return value.map((item) => safeCheckpoint(item, depth + 1));
  }
  if (typeof value !== 'object') throw new Error('THREAD_CHECKPOINT_INVALID');
  const result = {};
  const entries = Object.entries(value);
  if (entries.length > 64) throw new Error('THREAD_CHECKPOINT_TOO_LARGE');
  for (const [key, child] of entries) {
    if (!/^[A-Za-z][A-Za-z0-9_.:-]{0,119}$/.test(key) || CHECKPOINT_FORBIDDEN.test(key)) throw new Error(`THREAD_CHECKPOINT_FORBIDDEN_FIELD:${key}`);
    // JSON.stringify omits undefined object properties.  Omit them here too
    // so the signed checkpoint representation is stable across reloads.
    if (child === undefined) continue;
    result[key] = safeCheckpoint(child, depth + 1);
  }
  return result;
};

export class ThreadStore {
  #storagePath;
  #threads = new Map();
  #loaded = false;
  #loadPromise;
  #queue = Promise.resolve();
  #eventStore;
  #runThreadId;
  #checkpointRuns = new Set();
  hasCheckpointRun(runId) { return this.#checkpointRuns.has(runId); }
  #useTitleCache;
  // null starts an empty per-run projection. An omitted scope is the history/list view.
  constructor({ storagePath, eventStore, runThreadId, useTitleCache = false } = {}) {
    this.#storagePath = storagePath;
    this.#eventStore = eventStore;
    this.#runThreadId = runThreadId;
    this.#loaded = runThreadId === null;
    this.#useTitleCache = useTitleCache;
  }
  async load() {
    if (this.#loaded) return;
    // Coalesce concurrent calls in one process and only mark the store loaded
    // after a complete, validated snapshot is installed.  A failed load must
    // remain retryable instead of poisoning all subsequent operations.
    if (!this.#loadPromise) {
      this.#loadPromise = (async () => {
        if (this.#eventStore?.listThreadProjection || this.#eventStore?.list) {
          let events;
          try {
            // listThreadProjection reads the indexed thread aggregate and
            // thread receipts. The kind scan pages across every task event.
            events = typeof this.#eventStore.listThreadProjection === 'function'
              ? await this.#eventStore.listThreadProjection(this.#runThreadId)
              : await this.#eventStore.list({
                kinds: ['ThreadCreated', 'ThreadTurnAppended', 'ThreadStateChanged', 'ThreadCheckpointCommitted', 'ThreadCheckpointCleared', 'ThreadRunAttached', 'ThreadWorkspaceBound']
              });
          } catch { throw new Error('THREAD_STORE_INVALID'); }
          if (this.#runThreadId) events = events.filter(event => event.payload?.threadId === this.#runThreadId);
          events = [...events].sort(compareThreadEvents);
          const restoredThreads = new Map();
          const titleDigests = new Map();
          for (const event of events) {
            const payload = event.payload ?? {};
            if (event.kind !== 'ThreadCreated') continue;
            if (typeof payload.threadId !== 'string' || !payload.threadId) continue;
            if (typeof payload.titleDigest === 'string') titleDigests.set(payload.threadId, payload.titleDigest);
            const thread = {
              id: payload.threadId,
              title: `Thread ${payload.threadId.slice(-8)}`,
              cwd: typeof payload.cwd === 'string' ? payload.cwd : '',
              turns: Array.isArray(payload.turns) ? structuredClone(payload.turns) : [],
              state: THREAD_STATES.includes(payload.state) ? payload.state : 'IDLE',
              createdAtMs: Number.isFinite(payload.createdAtMs) ? payload.createdAtMs : event.emittedAtMs,
              updatedAtMs: Number.isFinite(payload.updatedAtMs) ? payload.updatedAtMs : event.emittedAtMs,
              ...(typeof payload.forkedFrom === 'string' ? { forkedFrom: payload.forkedFrom } : {})
            };
            restoredThreads.set(thread.id, thread);
          }
          for (const event of events) {
            const payload = event.payload ?? {};
            if (event.kind === 'ThreadCreated') continue;
            const thread = restoredThreads.get(payload.threadId);
            if (!thread) continue;
            if (event.kind === 'ThreadTurnAppended' && payload.turn?.id) {
              if (!thread.turns.some((turn) => turn.id === payload.turn.id)) thread.turns.push(structuredClone(payload.turn));
            } else if (event.kind === 'ThreadStateChanged') {
              if (payload.expectedRunId && (thread.activeRunId !== payload.expectedRunId || thread.state !== 'RUNNING')) continue;
              if (THREAD_STATES.includes(payload.state)) thread.state = payload.state;
              if (typeof payload.activeRunId === 'string' && payload.activeRunId) thread.activeRunId = payload.activeRunId;
              else delete thread.activeRunId;
              if (typeof payload.stateReason === 'string' && payload.stateReason) thread.stateReason = payload.stateReason;
            } else if (event.kind === 'ThreadWorkspaceBound') {
              if (typeof payload.cwd === 'string' && (payload.rebind === true || !thread.cwd)) thread.cwd = payload.cwd;
            } else if (event.kind === 'ThreadRunAttached') {
              const runId = typeof payload.runId === 'string' ? payload.runId : '';
              const sessionId = typeof payload.sessionId === 'string' && payload.sessionId ? payload.sessionId : undefined;
              if (!thread.sessionId && sessionId) thread.sessionId = sessionId;
              if (runId && !runId.startsWith('thread:') && (!thread.sessionId || !sessionId || sessionId === thread.sessionId)) {
                if (!Array.isArray(thread.runIds)) thread.runIds = [];
                if (!thread.runIds.includes(runId)) thread.runIds.push(runId);
              }
            } else if (event.kind === 'ThreadCheckpointCommitted') {
              if (THREAD_STATES.includes(payload.state)) thread.state = payload.state;
              if (typeof payload.runId === 'string' && payload.runId) thread.activeRunId = payload.runId;
              const checkpoint = payload.checkpoint;
              if (checkpoint && checkpoint.checkpointDigest === checkpointDigest(checkpoint)) {
                if (this.#runThreadId) this.#checkpointRuns.add(checkpoint.runId);
                thread.checkpoint = structuredClone(checkpoint);
                thread.state = THREAD_STATES.includes(checkpoint.state) ? checkpoint.state : 'RUNNING';
              }
            } else if (event.kind === 'ThreadCheckpointCleared') {
              // A late completion from another run must not clear this run's
              // checkpoint or overwrite its state with COMPLETED.
              if (!checkpointClearApplies(thread.checkpoint?.runId, event)) continue;
              delete thread.checkpoint;
              if (THREAD_STATES.includes(payload.state)) thread.state = payload.state;
              delete thread.activeRunId;
            } else {
              continue;
            }
            if (Number.isFinite(payload.updatedAtMs)) thread.updatedAtMs = Math.max(thread.updatedAtMs ?? 0, payload.updatedAtMs);
          }
          if (restoredThreads.size > 0) {
            // The event stream remains authoritative for membership, turns,
            // state and checkpoints. A matching local snapshot contributes
            // only the user-visible title because ThreadCreated intentionally
            // persists its digest instead of the original prompt text.
            if (this.#storagePath) {
              try {
                const titles = await readPersistentJsonFile(this.#storagePath + '.titles.json');
                for (const [id, thread] of restoredThreads) {
                  const title = titles?.[id];
                  if (typeof title === 'string' && titleDigest(title) === titleDigests.get(id)) thread.title = title;
                }
                const local = this.#runThreadId && titles?.[this.#runThreadId] ? undefined : await readPersistentJsonFile(this.#storagePath);
                if (local?.schemaVersion === '1.0' && Array.isArray(local.threads)) {
                  for (const candidate of local.threads) {
                    const restored = typeof candidate?.id === 'string' ? restoredThreads.get(candidate.id) : undefined;
                    const expected = restored ? titleDigests.get(candidate.id) : undefined;
                    if (restored && typeof candidate.title === 'string' && candidate.title
                      && candidate.title.length <= 240 && typeof expected === 'string'
                      && titleDigest(candidate.title) === expected) restored.title = candidate.title;
                  }
                }
              } catch {
                // A corrupt optional title cache must not make durable thread
                // history unreadable. The placeholder is the fail-closed UI.
              }
            }
            this.#threads = restoredThreads;
            return;
          }
        }
        // A legacy JSON snapshot supplies membership only when the event store
        // has no thread history. A missing scoped row cannot revive a stale task.
        if (this.#runThreadId && await this.#eventStore?.hasThreadRecords?.()) return;
        if (!this.#storagePath) return;
        let parsed;
        try {
          parsed = await readPersistentJsonFile(this.#storagePath);
        } catch {
          throw new Error('THREAD_STORE_INVALID');
        }
        if (parsed === undefined) return;
        if (parsed?.schemaVersion !== '1.0' || !Array.isArray(parsed.threads)) throw new Error('THREAD_STORE_INVALID');
        const restoredThreads = new Map();
        for (const thread of parsed.threads) {
          if (this.#runThreadId && thread?.id !== this.#runThreadId) continue;
          if (!thread?.id || typeof thread.id !== 'string') continue;
          const restored = structuredClone(thread);
          if (restored.state === undefined) restored.state = 'IDLE';
          if (!THREAD_STATES.includes(restored.state)) throw new Error('THREAD_STORE_INVALID');
          if (restored.checkpoint !== undefined) {
            if (!restored.checkpoint || restored.checkpoint.checkpointDigest !== checkpointDigest(restored.checkpoint) ||
                typeof restored.checkpoint.runId !== 'string' || !CHECKPOINT_PHASES.includes(restored.checkpoint.phase)) {
              throw new Error('THREAD_STORE_INVALID');
            }
          }
          restoredThreads.set(restored.id, restored);
        }
        this.#threads = restoredThreads;
      })();
    }
    try {
      await this.#loadPromise;
      this.#loaded = true;
    } finally {
      this.#loadPromise = undefined;
    }
  }
  async create({ cwd, title = 'New thread' } = {}) {
    await this.load();
    const thread = { id: `thread-${randomUUID()}`, title: String(title).slice(0, 240), cwd: String(cwd ?? '').slice(0, 1024), turns: [], state: 'IDLE', checkpoint: undefined, createdAtMs: Date.now(), updatedAtMs: Date.now() };
    this.#threads.set(thread.id, thread);
    await this.#appendThreadEvent('ThreadCreated', {
      threadId: thread.id,
      titleDigest: titleDigest(thread.title),
      cwd: thread.cwd,
      state: thread.state,
      createdAtMs: thread.createdAtMs,
      updatedAtMs: thread.updatedAtMs,
      turns: []
    }, `thread-created:${thread.id}`);
    if (this.#useTitleCache && this.#storagePath) {
      await persistJsonFile(this.#storagePath + '.titles.json', { [thread.id]: thread.title }, {
        merge: (existing, added) => ({ ...existing, ...added })
      });
    }
    await this.#persist();
    return structuredClone(thread);
  }
  async bindWorkspace(threadId, cwd) {
    await this.load();
    const thread = this.#threads.get(threadId);
    if (!thread || !cwd || (thread.cwd && cwd !== thread.cwd)) throw new Error('THREAD_WORKSPACE_MISMATCH');
    if (!thread.cwd) {
      const updatedAtMs = Date.now();
      await this.#appendThreadEvent(
        'ThreadWorkspaceBound',
        { threadId, cwd, updatedAtMs },
        `thread-workspace:${threadId}:${updatedAtMs}:${randomUUID().slice(0, 8)}`
      );
      Object.assign(thread, { cwd, updatedAtMs });
      await this.#persist();
    }
    return structuredClone(thread);
  }

  async rebindWorkspace(threadId, cwd) {
    await this.load();
    const thread = this.#threads.get(threadId);
    if (!thread) throw new Error('THREAD_NOT_FOUND');
    const nextCwd = String(cwd ?? '').trim().slice(0, 1024);
    const previousCwd = String(thread.cwd ?? '').trim();
    const sameWorkspace = (!previousCwd && !nextCwd)
      || (Boolean(previousCwd) && Boolean(nextCwd) && sameThreadWorkspace(previousCwd, nextCwd));
    if (!sameWorkspace && thread.checkpoint) {
      const clearedState = Array.isArray(thread.turns) && thread.turns.length > 0 ? 'COMPLETED' : 'IDLE';
      await this.clearCheckpoint(threadId, { state: clearedState, reason: 'WORKSPACE_REBOUND' });
    }
    if (thread.cwd !== nextCwd) {
      const updatedAtMs = Date.now();
      await this.#appendThreadEvent(
        'ThreadWorkspaceBound',
        { threadId, cwd: nextCwd, previousCwd: thread.cwd, rebind: true, updatedAtMs },
        `thread-workspace-rebind:${threadId}:${updatedAtMs}:${randomUUID().slice(0, 8)}`
      );
      Object.assign(thread, { cwd: nextCwd, updatedAtMs });
      await this.#persist();
    }
    return structuredClone(thread);
  }

  async appendTurn(threadId, turn) {
    await this.load();
    const thread = this.#threads.get(threadId); if (!thread) throw new Error('THREAD_NOT_FOUND');
    const summary = String(turn?.summary ?? '')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .trim()
      .slice(0, 2000);
    const turnRecord = {
      id: turn?.id ?? `turn-${randomUUID()}`,
      ...(typeof turn?.runId === 'string' && turn.runId.trim() ? { runId: turn.runId.trim().slice(0, 160) } : {}),
      summary,
      state: typeof turn?.state === 'string' ? turn.state.slice(0, 40) : 'COMPLETED',
      atMs: Date.now()
    };
    thread.turns.push(turnRecord);
    thread.updatedAtMs = Date.now();
    await this.#appendThreadEvent('ThreadTurnAppended', {
      threadId,
      turn: structuredClone(turnRecord),
      updatedAtMs: thread.updatedAtMs
    }, `thread-turn:${threadId}:${turnRecord.id}`);
    await this.#persist();
    return structuredClone(thread);
  }

  async setState(threadId, state, { runId, reason, expectedRunId } = {}) {
    await this.load();
    if (!THREAD_STATES.includes(state)) throw new Error('THREAD_STATE_INVALID');
    const thread = this.#threads.get(threadId); if (!thread) throw new Error('THREAD_NOT_FOUND');
    if (expectedRunId && (thread.activeRunId !== expectedRunId || thread.state !== 'RUNNING')) return structuredClone(thread);
    thread.state = state;
    if (runId !== undefined) thread.activeRunId = String(runId).slice(0, 240);
    if (reason !== undefined) thread.stateReason = String(reason).replace(/[\u0000-\u001f\u007f\r\n]+/g, ' ').slice(0, 500);
    if (state === 'COMPLETED' || state === 'IDLE') delete thread.activeRunId;
    thread.updatedAtMs = Date.now();
    await this.#appendThreadEvent('ThreadStateChanged', {
      threadId,
      state,
      ...(expectedRunId ? { expectedRunId } : {}),
      ...(thread.activeRunId ? { activeRunId: thread.activeRunId } : {}),
      ...(thread.stateReason ? { stateReason: thread.stateReason } : {}),
      updatedAtMs: thread.updatedAtMs
    }, `thread-state:${threadId}:${state}:${thread.updatedAtMs}`);
    await this.#persist(expectedRunId ? { threadId, expectedRunId } : undefined);
    return structuredClone(thread);
  }

  async setCheckpoint(threadId, checkpoint = {}) {
    await this.load();
    const thread = this.#threads.get(threadId); if (!thread) throw new Error('THREAD_NOT_FOUND');
    const safe = safeCheckpoint(checkpoint);
    if (typeof safe.runId !== 'string' || !safe.runId || typeof safe.phase !== 'string' || !CHECKPOINT_PHASES.includes(safe.phase)) throw new Error('THREAD_CHECKPOINT_INVALID');
    const record = boundCheckpointForEvent({ ...safe, updatedAtMs: Date.now() });
    record.checkpointDigest = checkpointDigest(record);
    if (this.#eventStore) await this.#commitCheckpointEvent({
      threadId, runId: record.runId, kind: 'ThreadCheckpointCommitted',
      payload: { threadId, runId: record.runId, phase: record.phase, state: record.state, checkpointDigest: record.checkpointDigest, checkpoint: structuredClone(record), updatedAtMs: record.updatedAtMs },
      commandId: `thread-checkpoint:${threadId}:${record.checkpointDigest}`
    });
    thread.checkpoint = record;
    thread.state = safe.state && THREAD_STATES.includes(safe.state) ? safe.state : 'RUNNING';
    thread.activeRunId = safe.runId;
    thread.updatedAtMs = record.updatedAtMs;
    await this.#persist();
    return structuredClone(record);
  }

  async clearCheckpoint(threadId, { state = 'IDLE', reason } = {}) {
    await this.load();
    const thread = this.#threads.get(threadId); if (!thread) throw new Error('THREAD_NOT_FOUND');
    if (!THREAD_STATES.includes(state)) throw new Error('THREAD_STATE_INVALID');
    const runId = typeof thread.activeRunId === 'string' && thread.activeRunId
      ? thread.activeRunId
      : (thread.checkpoint?.runId || `thread:${threadId}`);
    if (this.#eventStore) await this.#commitCheckpointEvent({
      threadId, runId, kind: 'ThreadCheckpointCleared',
      payload: { threadId, runId, state, reasonCode: typeof reason === 'string' ? reason.slice(0, 120) : undefined, updatedAtMs: thread.updatedAtMs },
      commandId: `thread-checkpoint-clear:${threadId}:${state}:${thread.updatedAtMs}:${randomUUID().slice(0, 8)}`
    });
    delete thread.checkpoint;
    thread.state = state;
    delete thread.activeRunId;
    if (reason !== undefined) thread.stateReason = String(reason).replace(/[\u0000-\u001f\u007f\r\n]+/g, ' ').slice(0, 500);
    thread.updatedAtMs = Date.now();
    await this.#persist();
    return structuredClone(thread);
  }

  // The first session id sticks for the thread. Later runs of the same task
  // join that conversation even if the desktop slot id changes.
  async attachRun(threadId, { runId, sessionId } = {}) {
    await this.load();
    const thread = this.#threads.get(threadId);
    if (!thread) throw new Error('THREAD_NOT_FOUND');
    const safeRun = typeof runId === 'string' ? runId.trim().slice(0, 160) : '';
    if (!safeRun || safeRun.startsWith('thread:')) throw new Error('THREAD_RUN_INVALID');
    let safeSession;
    if (typeof sessionId === 'string' && sessionId.trim()) {
      safeSession = sessionId.trim().slice(0, 160);
      if (/[\u0000-\u001f\u007f]/u.test(safeSession)) throw new Error('SESSION_ID_INVALID');
    }
    const conversationSession = thread.sessionId || safeSession;
    if (!Array.isArray(thread.runIds)) thread.runIds = [];
    if (thread.runIds.includes(safeRun) && (!conversationSession || thread.sessionId === conversationSession)) {
      return structuredClone(thread);
    }
    await this.#appendThreadEvent('ThreadRunAttached', {
      threadId,
      runId: safeRun,
      ...(conversationSession ? { sessionId: conversationSession } : {}),
      updatedAtMs: Date.now()
    }, `thread-run:${threadId}:${safeRun}`);
    if (!thread.sessionId && conversationSession) thread.sessionId = conversationSession;
    if (!thread.runIds.includes(safeRun)) thread.runIds.push(safeRun);
    thread.updatedAtMs = Date.now();
    await this.#persist();
    return structuredClone(thread);
  }

  async fork(threadId, { title } = {}) {
    await this.load(); const source = this.#threads.get(threadId); if (!source) throw new Error('THREAD_NOT_FOUND');
    const fork = { ...structuredClone(source), id: `thread-${randomUUID()}`, title: String(title ?? `${source.title} (fork)`).slice(0, 240), turns: source.turns.slice(), createdAtMs: Date.now(), updatedAtMs: Date.now(), forkedFrom: source.id };
    delete fork.sessionId;
    delete fork.runIds;
    this.#threads.set(fork.id, fork);
    await this.#appendThreadEvent('ThreadCreated', {
      threadId: fork.id,
      titleDigest: titleDigest(fork.title),
      cwd: fork.cwd,
      state: fork.state,
      createdAtMs: fork.createdAtMs,
      updatedAtMs: fork.updatedAtMs,
      forkedFrom: source.id,
      turns: []
    }, `thread-created:${fork.id}`);
    if (fork.turns.length > 0 && this.#eventStore) {
      if (typeof this.#eventStore.appendBatch === 'function') {
        const turnInputs = fork.turns.map((turn) => ({
          runId: `thread:${fork.id}`,
          aggregateType: 'Thread',
          aggregateId: fork.id,
          kind: 'ThreadTurnAppended',
          payload: { threadId: fork.id, turn: structuredClone(turn), updatedAtMs: fork.updatedAtMs },
          sensitivity: 'INTERNAL',
          commandId: `thread-turn:${fork.id}:${turn.id}`
        }));
        for (let offset = 0; offset < turnInputs.length; offset += 128) {
          await this.#eventStore.appendBatch(turnInputs.slice(offset, offset + 128));
        }
      } else {
        for (const turn of fork.turns) {
          await this.#appendThreadEvent('ThreadTurnAppended', {
            threadId: fork.id,
            turn: structuredClone(turn),
            updatedAtMs: fork.updatedAtMs
          }, `thread-turn:${fork.id}:${turn.id}`);
        }
      }
    }
    await this.#persist();
    return structuredClone(fork);
  }
  async get(threadId) { await this.load(); const value = this.#threads.get(threadId); return value ? structuredClone(value) : undefined; }
  async list() { await this.load(); return [...this.#threads.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs).map((thread) => structuredClone(thread)); }
  async #commitCheckpointEvent({ threadId, runId, kind, payload, commandId }) {
    await this.#eventStore.append({
      runId, aggregateType: 'TaskRun', aggregateId: runId, kind, payload,
      sensitivity: 'SECURITY_AUDIT', commandId
    });
  }

  async #appendThreadEvent(kind, payload, commandId) {
    if (!this.#eventStore?.append) return;
    await this.#eventStore.append({
      runId: `thread:${payload.threadId}`,
      aggregateType: 'Thread',
      aggregateId: payload.threadId,
      kind,
      payload,
      sensitivity: 'INTERNAL',
      ...(commandId ? { commandId } : {})
    });
  }

  async #persist(guard) {
    if (!this.#storagePath || this.#useTitleCache) return;
    const write = async () => {
      const incoming = { schemaVersion: '1.0', threads: [...this.#threads.values()] };
      await persistJsonFile(this.#storagePath, incoming, {
        merge: (existing, snapshot) => mergeRecordsById(existing, snapshot, {
          collection: 'threads',
          merge: (left, right) => {
            if (guard && left.id === guard.threadId
              && (left.activeRunId !== guard.expectedRunId || left.state !== 'RUNNING')) return left;
            const newest = (right.updatedAtMs ?? 0) >= (left.updatedAtMs ?? 0) ? right : left;
            const turns = new Map();
            for (const turn of [...(Array.isArray(left.turns) ? left.turns : []), ...(Array.isArray(right.turns) ? right.turns : [])]) {
              const previous = turn?.id ? turns.get(turn.id) : undefined;
              if (turn?.id && (!previous || (turn.atMs ?? 0) >= (previous.atMs ?? 0))) turns.set(turn.id, turn);
            }
            return { ...newest, turns: [...turns.values()].sort((a, b) => (a.atMs ?? 0) - (b.atMs ?? 0)) };
          }
        })
      });
    };
    this.#queue = this.#queue.then(write, write); await this.#queue;
  }
}

export const createThreadStore = (options) => new ThreadStore(options);
export { THREAD_STATES, CHECKPOINT_PHASES, checkpointDigest, titleDigest };
