import { existsSync } from 'node:fs';
import { planFailureFacts } from './plan-failure-facts.mjs';
import {
  processOutputLogPath,
  readProcessOutputLogs,
  readRunGoal,
  readRunImages,
  readRunResponse,
  readRunThinking
} from './run-response-store.mjs';
import { classifyToolFailure, isSearchCommandNoMatch } from './tool-outcome.mjs';
import { createHash } from 'node:crypto';
import { archiveDatabasePath, archiveIndexPath, readArchivedRunIds } from './harness-event-archive.mjs';
import {
  hasHarnessTombstones,
  openHarnessDatabase,
  readHarnessEventTail,
  readThreadProjectionEvents
} from './harness-store-schema.mjs';
import { THREAD_STATES, checkpointDigest, titleDigest,
  compareThreadEvents as compare, checkpointClearApplies, checkpointResumeMode,
  checkpointRecoveryBlock } from './thread-store.mjs';
import { readPersistentJsonFile } from './persistent-json-store.mjs';

const historyKinds = [
  'TaskRunCreated', 'RunStateChanged', 'ModelRouteResolved', 'RoleContextsAllocated',
  'WorkspaceSnapshotCreated', 'PlanStepStateChanged', 'ToolCallRequested', 'ToolInvocationCompleted', 'ToolActionNotExecuted',
  'VerificationCompleted', 'SemanticVerificationCompleted', 'CouncilPlanReviewCompleted',
  'TaskRunCompleted', 'TaskRunFailed', 'TaskRunPaused', 'TaskHarnessProgress', 'ApprovalRequested', 'ApprovalResolved',
  'ActionIntentCreated', 'LeaseIssued', 'LeaseClaimed', 'LeaseConsumed', 'LeaseFailed',
  'CandidateSelected', 'CandidateVerificationCompleted', 'FeedbackFactRecorded'
];
const canonical = (v) => Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    : JSON.stringify(v) ?? 'null';
const digestText = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const canonicalWithoutRecordDigest = (event, payloadCanonical) => {
  const keys = Object.keys(event).filter((k) => k !== 'recordDigest').sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${k === 'payload' ? payloadCanonical : canonical(event[k])}`).join(',')}}`;
};
const validate = (event) => {
  const payloadCanonical = canonical(event.payload);
  if (event.payloadDigest !== digestText(payloadCanonical)
    || event.recordDigest !== digestText(canonicalWithoutRecordDigest(event, payloadCanonical))) {
    throw new Error('THREAD_HISTORY_EVENT_DIGEST_INVALID');
  }
  return event;
};
const recoverySummary = (checkpoint) => {
  const resumeMode = checkpointResumeMode(checkpoint);
  const recoveryBlock = checkpointRecoveryBlock(checkpoint);
  return {
    resumeMode,
    resumable: (resumeMode === 'PLAN' || resumeMode === 'PREPARATION') && !recoveryBlock,
    ...(recoveryBlock ? { recoveryBlock } : {})
  };
};
const rememberHistoryRun = (ids, runId) => {
  if (typeof runId === 'string' && runId && !runId.startsWith('thread:')) ids.add(runId);
};
const unwrapCoordinatorPayload = (event) => {
  const p = event?.payload;
  if (p && typeof p === 'object' && !Array.isArray(p)
    && p.type === 'RuntimeEvent' && p.kind === event.kind
    && p.payload && typeof p.payload === 'object' && !Array.isArray(p.payload)) {
    return p.payload;
  }
  return p;
};

const summary = ({ turns = [], checkpoint, runIds: _runIds, ...thread }) => {
  // A stale block must never survive a checkpoint replacement or clear.
  delete thread.recoveryBlock;
  return { ...thread, turnCount: turns.length, ...recoverySummary(checkpoint) };
};

// Thread titles are local presentation metadata. The durable event keeps only
// titleDigest so support bundles and event exports never contain the prompt.
// Restore the display title only when the local cache still matches that
// digest; stale or tampered cache entries safely fall back to Thread <id>.
const readThreadTitleCache = async (threadPath) => {
  if (!threadPath) return new Map();
  try {
    const titles = await readPersistentJsonFile(threadPath + '.titles.json');
    const parsed = await readPersistentJsonFile(threadPath);
    const legacy = parsed?.schemaVersion === '1.0' && Array.isArray(parsed.threads) ? parsed.threads : [];
    return new Map([...Object.entries(titles ?? {}), ...legacy.flatMap((thread) => typeof thread?.id === 'string' && thread.id
      && typeof thread.title === 'string' && thread.title && thread.title.length <= 240
      ? [[thread.id, thread.title]] : [])]);
  } catch {
    return new Map();
  }
};
const displayTitle = (threadId, expectedDigest, titles) => {
  const candidate = titles.get(threadId);
  return candidate && typeof expectedDigest === 'string' && titleDigest(candidate) === expectedDigest
    ? candidate
    : `Thread ${threadId.slice(-8)}`;
};

function foldSqliteProjectionEvents(events, includeRuns, titles, invalidCheckpointThreads) {
  const records = new Map();
  const ordered = events.slice().sort(compare);
  // Fold only summary fields and membership. In particular, never clone/store
  // all turn summaries or old checkpoint plans just to populate the sidebar.
  for (const raw of ordered) {
    if (raw.kind !== 'ThreadCreated') continue;
    const event = validate(raw);
    const p = event.payload;
    if (typeof p.threadId !== 'string' || !p.threadId) continue;
    const turns = Array.isArray(p.turns) ? p.turns : [];
    records.set(p.threadId, {
      thread: { id: p.threadId, title: displayTitle(p.threadId, p.titleDigest, titles),
        cwd: typeof p.cwd === 'string' ? p.cwd : '', state: THREAD_STATES.includes(p.state) ? p.state : 'IDLE',
        createdAtMs: Number.isFinite(p.createdAtMs) ? p.createdAtMs : event.emittedAtMs,
        updatedAtMs: Number.isFinite(p.updatedAtMs) ? p.updatedAtMs : event.emittedAtMs,
        turnCount: turns.length, ...recoverySummary(undefined),
        ...(typeof p.forkedFrom === 'string' ? { forkedFrom: p.forkedFrom } : {}) },
      turnIds: new Set(turns.map((turn) => turn.id)),
      runIds: new Set(includeRuns ? turns.map((turn) => turn.runId).filter(Boolean) : []),
      checkpointRunId: undefined
    });
  }
  for (const raw of ordered) {
    if (raw.kind === 'ThreadCreated') continue;
    const event = validate(raw);
    const p = event.payload;
    const record = records.get(p.threadId);
    if (!record) continue;
    const thread = record.thread;
    if (event.kind === 'ThreadTurnAppended' && p.turn?.id) {
      if (!record.turnIds.has(p.turn.id)) {
        record.turnIds.add(p.turn.id);
        thread.turnCount++;
        if (includeRuns && p.turn.runId) record.runIds.add(p.turn.runId);
      }
    } else if (event.kind === 'ThreadWorkspaceBound') {
      if (typeof p.cwd === 'string' && (p.rebind === true || !thread.cwd)) thread.cwd = p.cwd;
    } else if (event.kind === 'ThreadStateChanged') {
      if (p.expectedRunId && (thread.activeRunId !== p.expectedRunId || thread.state !== 'RUNNING')) continue;
      if (THREAD_STATES.includes(p.state)) thread.state = p.state;
      if (typeof p.activeRunId === 'string' && p.activeRunId) thread.activeRunId = p.activeRunId;
      else delete thread.activeRunId;
      if (typeof p.stateReason === 'string' && p.stateReason) thread.stateReason = p.stateReason;
    } else if (event.kind === 'ThreadRunAttached') {
      // Once a conversation has a session id, later runs of that same task
      // join it. A different session's checkpoint must not be pulled in.
      const attachedSession = typeof p.sessionId === 'string' && p.sessionId ? p.sessionId : undefined;
      if (!thread.sessionId && attachedSession) thread.sessionId = attachedSession;
      if (includeRuns && (!thread.sessionId || !attachedSession || attachedSession === thread.sessionId)) {
        rememberHistoryRun(record.runIds, p.runId);
      }
    } else if (event.kind === 'ThreadCheckpointCommitted') {
      // Runs from before session ids were stored are still one conversation:
      // every checkpoint on the thread belongs to it until a session is bound.
      if (includeRuns && !thread.sessionId) {
        rememberHistoryRun(record.runIds, p.runId);
        rememberHistoryRun(record.runIds, p.checkpoint?.runId);
        rememberHistoryRun(record.runIds, event.runId);
      }
      if (THREAD_STATES.includes(p.state)) thread.state = p.state;
      if (typeof p.runId === 'string' && p.runId) thread.activeRunId = p.runId;
      if (p.checkpoint && p.checkpoint.checkpointDigest === checkpointDigest(p.checkpoint)) {
        record.checkpointRunId = p.checkpoint.runId;
        delete thread.recoveryBlock;
        Object.assign(thread, recoverySummary(p.checkpoint));
        thread.state = THREAD_STATES.includes(p.checkpoint.state) ? p.checkpoint.state : 'RUNNING';
      } else if (p.checkpoint && invalidCheckpointThreads) {
        invalidCheckpointThreads.add(p.threadId);
      }
    } else if (event.kind === 'ThreadCheckpointCleared') {
      if (!checkpointClearApplies(record.checkpointRunId, event)) continue;
      record.checkpointRunId = undefined;
      delete thread.recoveryBlock;
      Object.assign(thread, recoverySummary(undefined));
      if (THREAD_STATES.includes(p.state)) thread.state = p.state;
      delete thread.activeRunId;
    }
    if (Number.isFinite(p.updatedAtMs)) thread.updatedAtMs = Math.max(thread.updatedAtMs, p.updatedAtMs);
  }
  return records;
}

function readSqliteMetadata(db, threadId, includeRuns, titles = new Map()) {
  if (!db) return new Map();
  const latestCheckpointsOnly = !threadId && !includeRuns;
  const events = readThreadProjectionEvents(db, threadId, { latestCheckpointsOnly });
  const invalidCheckpointThreads = latestCheckpointsOnly ? new Set() : undefined;
  const records = foldSqliteProjectionEvents(events, includeRuns, titles, invalidCheckpointThreads);
  // If a thread's latest checkpoint failed digest verification during a
  // sidebar summary scan, fall back to its full projection so an earlier
  // valid checkpoint is still restored identically to a full replay.
  if (invalidCheckpointThreads?.size) {
    for (const fallbackThreadId of invalidCheckpointThreads) {
      const fullRecords = foldSqliteProjectionEvents(
        readThreadProjectionEvents(db, fallbackThreadId),
        false,
        titles
      );
      const restored = fullRecords.get(fallbackThreadId);
      if (restored) records.set(fallbackThreadId, restored);
    }
  }
  return records;
}

export function parseHistoryOptions({ limit = 100, before, threadId } = {}) {
  limit = Number(limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error('THREAD_HISTORY_LIMIT_INVALID');
  let cursor;
  if (before !== undefined) {
    try {
      if (typeof before !== 'string' || before.length > 2048) throw new Error();
      cursor = JSON.parse(Buffer.from(before, 'base64url').toString('utf8'));
      if (cursor.threadId !== threadId || !Number.isSafeInteger(cursor.emittedAtMs) || cursor.emittedAtMs < 0
        || typeof cursor.runId !== 'string' || !cursor.runId || cursor.runId.length > 240
        || !Number.isSafeInteger(cursor.sequence) || cursor.sequence < 1) throw new Error();
    } catch { throw new Error('THREAD_HISTORY_CURSOR_INVALID'); }
  }
  return { limit, before: cursor };
}

// This is a read-only UI projection, never a checkpoint or execution authority.
// SQLite opens a read transaction and validates only the metadata/current page;
// the normal Harness APIs retain whole-store verification for audits/writes.
const mergeHistoryPages = (pages, limit) => {
  const byId = new Map();
  for (const page of pages) {
    for (const event of page.events ?? []) byId.set(event.eventId, event);
  }
  const events = [...byId.values()].sort(compare);
  return {
    events: events.length > limit ? events.slice(-limit) : events,
    hasMore: pages.some((page) => page.hasMore) || events.length > limit
  };
};

export async function readThreadHistory({ harnessPath, threadPath, trajectoryPath, explicitThreadStore,
  threadId, limit = 100, before, listOnly = false, summariesOnly = false }) {
  const options = parseHistoryOptions({ limit, before, threadId });
  const sqlite = harnessPath?.endsWith('.db');
  const titleCache = explicitThreadStore ? new Map() : await readThreadTitleCache(threadPath);
  const readers = [];
  let db;
  try {
    if (sqlite && existsSync(harnessPath)) {
      db = openHarnessDatabase(harnessPath, { readOnly: true, verifyIntegrity: false });
      db.exec('BEGIN');
      readers.push(db);
    }
    let threads;
    let thread;
    let runIds;
    if (!explicitThreadStore && sqlite) {
      const records = readSqliteMetadata(db, threadId, !listOnly && !summariesOnly, titleCache);
      if (listOnly) return { ok: true, threads: [...records.values()].map((r) => r.thread).sort((a, b) => b.updatedAtMs - a.updatedAtMs) };
      const record = records.get(threadId);
      thread = record?.thread;
      runIds = !record ? [] : thread.sessionId
        ? [...record.runIds]
        : [...new Set([...record.runIds, thread.activeRunId, record.checkpointRunId].filter(Boolean))];
    } else {
      const [{ createThreadStore }, { createHarnessEventStore }] = await Promise.all([
        import('./thread-store.mjs'),
        import('./harness-event-store.mjs')
      ]);
      threads = createThreadStore(!explicitThreadStore && harnessPath
        ? { storagePath: threadPath, eventStore: createHarnessEventStore({ storagePath: harnessPath, validateOnRead: true }) }
        : { storagePath: threadPath });
      if (listOnly) return { ok: true, threads: (await threads.list()).map(summary) };
      const fullThread = await threads.get(threadId);
      thread = fullThread ? summary(fullThread) : undefined;
      const attached = Array.isArray(fullThread?.runIds) ? fullThread.runIds : [];
      const turnRuns = (fullThread?.turns ?? []).map((turn) => turn.runId);
      runIds = thread?.sessionId
        ? [...new Set([...attached, ...turnRuns].filter((id) => typeof id === 'string' && id))]
        : [...new Set([...attached, ...turnRuns, fullThread?.activeRunId, fullThread?.checkpoint?.runId].filter((id) => typeof id === 'string' && id))];
    }
    if (!thread) throw new Error('THREAD_NOT_FOUND');
    if (summariesOnly) return { ok: true, thread };
    let page;
    if (db) {
      let archivedRunIds = [];
      if (sqlite) {
        archivedRunIds = await readArchivedRunIds(harnessPath, threadId);
        if (archivedRunIds.length) runIds = [...new Set([...runIds, ...archivedRunIds])];
      }
      const archivePath = sqlite ? archiveDatabasePath(harnessPath) : undefined;
      const pages = [readHarnessEventTail(db, { runIds, kinds: historyKinds, ...options })];
      // Only open the archive database when this thread actually has archived
      // or tombstoned runs (or no archive index exists yet).
      const shouldInspectArchive = Boolean(
        archivePath && existsSync(archivePath)
        && (archivedRunIds.length > 0 || !existsSync(archiveIndexPath(harnessPath)) || hasHarnessTombstones(db, runIds))
      );
      if (shouldInspectArchive) {
        const archiveDb = openHarnessDatabase(archivePath, { readOnly: true, verifyIntegrity: false });
        archiveDb.exec('BEGIN');
        readers.push(archiveDb);
        pages.push(readHarnessEventTail(archiveDb, { runIds, kinds: historyKinds, ...options }));
      }
      page = pages.length === 1 ? pages[0] : mergeHistoryPages(pages, options.limit);
      page.events.forEach(validate);
    } else if (sqlite) {
      page = { events: [], hasMore: false };
    } else {
      const { createTrajectoryStore } = await import('./trajectory-store.mjs');
      const trajectory = createTrajectoryStore(trajectoryPath, harnessPath ? { harnessStoragePath: harnessPath } : {});
      const listed = await trajectory.list();
      const members = new Set(runIds);
      if (!thread.sessionId) {
        for (const event of listed) {
          if (event?.kind !== 'ThreadCheckpointCommitted' || event.payload?.threadId !== threadId) continue;
          rememberHistoryRun(members, event.payload?.runId);
          rememberHistoryRun(members, event.payload?.checkpoint?.runId);
          rememberHistoryRun(members, event.runId);
        }
      }
      const events = listed.filter((event) => members.has(event.runId)
        && historyKinds.includes(event.kind) && (!options.before || compare(event, options.before) < 0)).sort(compare);
      page = { events: events.slice(-options.limit), hasMore: events.length > options.limit };
    }
    const prompts = new Map();
    const responses = new Map();
    const thinking = new Map();
    const images = new Map();
    const contentStoragePath = harnessPath ?? trajectoryPath ?? threadPath;
    const contentReads = [];
    for (const event of page.events) {
      if (event.kind === 'TaskRunCreated') {
        if (typeof event.payload?.promptDigest === 'string') {
          contentReads.push(readRunGoal(contentStoragePath, event.runId, event.payload.promptDigest).then((promptText) => {
            if (promptText !== undefined) prompts.set(event.eventId, promptText);
          }));
        }
        if (Array.isArray(event.payload?.imageRefs) && event.payload.imageRefs.length > 0) {
          contentReads.push(readRunImages(contentStoragePath, event.runId, event.payload.imageRefs).then((restored) => {
            if (restored.length) images.set(event.eventId, restored);
          }));
        }
      }
      if (!['TaskRunCompleted', 'TaskRunFailed', 'TaskRunPaused'].includes(event.kind)) continue;
      if (typeof event.payload?.outputDigest === 'string') {
        contentReads.push(readRunResponse(contentStoragePath, event.runId, event.payload.outputDigest).then((responseText) => {
          if (responseText !== undefined) responses.set(event.eventId, responseText);
        }));
      }
      if (typeof event.payload?.reasoningDigest === 'string') {
        contentReads.push(readRunThinking(contentStoragePath, event.runId, event.payload.reasoningDigest).then((thinkingText) => {
          if (thinkingText !== undefined) thinking.set(event.eventId, thinkingText);
        }));
      }
    }
    if (contentReads.length) await Promise.all(contentReads);
    const first = page.events[0];
    return {
      ok: true, threadId, thread, limit: options.limit, hasMore: page.hasMore,
      ...(page.hasMore && first ? { nextCursor: Buffer.from(JSON.stringify({ threadId,
        emittedAtMs: first.emittedAtMs, runId: first.runId, sequence: first.sequence })).toString('base64url') } : {}),
      events: page.events.map((event) => {
        const rawPayload = unwrapCoordinatorPayload(event);
        const basePayload = rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? rawPayload : {};
        return { eventId: event.eventId, type: 'runtime_event', schemaVersion: '1.0',
          runId: event.runId, sequence: event.sequence, emittedAtMs: event.emittedAtMs,
          kind: `history.${event.kind.replace(/([a-z0-9])([A-Z])/g, '$1.$2').toLowerCase()}`,
          payload: { ...basePayload, persistedKind: event.kind,
            ...(event.kind === 'TaskRunFailed' && basePayload.stepId && !basePayload.stepFacts
              ? { stepFacts: planFailureFacts(page.events.filter(item => item.sequence < event.sequence),
                  event.runId, basePayload.stepId) } : {}),
            ...(prompts.has(event.eventId) ? { promptText: prompts.get(event.eventId) } : {}),
            ...(images.has(event.eventId) ? { images: images.get(event.eventId) } : {}),
            ...(thinking.has(event.eventId) ? { thinkingText: thinking.get(event.eventId) } : {}),
            ...(responses.has(event.eventId) ? { responseText: responses.get(event.eventId) }
              : event.kind === 'TaskRunCompleted' ? { responseUnavailable: true } : {}) } };
      })
    };
  } finally {
    for (const item of readers) {
      try { item.exec('ROLLBACK'); } finally { item.close(); }
    }
  }
}

const TERMINAL_RUN_STATES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'PAUSED', 'COMPLETED']);

const readAllEventsForRun = (dbs, runId) => {
  const byId = new Map();
  for (const db of dbs) {
    const rows = db.prepare('SELECT sequence, envelope FROM trajectory_events WHERE run_id = ? ORDER BY sequence ASC').all(runId);
    for (const row of rows) {
      try {
        const event = JSON.parse(row.envelope);
        if (event?.eventId) byId.set(event.eventId, event);
      } catch { /* skip malformed envelope */ }
    }
  }
  return [...byId.values()].sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || (a.emittedAtMs ?? 0) - (b.emittedAtMs ?? 0));
};

const findRunIdsByThreadId = (dbs, threadId) => {
  const ids = new Set();
  for (const db of dbs) {
    const rows = db.prepare(`
      SELECT DISTINCT run_id FROM trajectory_events
      WHERE json_extract(envelope, '$.payload.threadId') = ?
        AND run_id NOT LIKE 'thread:%'
        AND run_id NOT LIKE 'dream:%'
    `).all(threadId);
    for (const row of rows) rememberHistoryRun(ids, row.run_id);
  }
  return ids;
};

const findThreadIdForRun = (dbs, runId) => {
  for (const db of dbs) {
    const row = db.prepare(`
      SELECT json_extract(envelope, '$.payload.threadId') AS threadId
      FROM trajectory_events
      WHERE run_id = ? AND json_extract(envelope, '$.payload.threadId') IS NOT NULL
      ORDER BY sequence ASC LIMIT 1
    `).get(runId);
    if (typeof row?.threadId === 'string' && row.threadId) return row.threadId;
  }
  return undefined;
};

const extractSourceRunId = (events) => {
  for (const event of events) {
    const p = unwrapCoordinatorPayload(event);
    const src = p?.metadata?.sourceRunId ?? p?.sourceRunId;
    if (typeof src === 'string' && src && src !== event.runId) return src;
  }
  return undefined;
};

const classifyFailedPayload = (p, fallbackCapability, fallbackErrorCode) => {
  const toolName = typeof p.name === 'string' ? p.name : fallbackCapability;
  const rawCode = typeof p.errorCode === 'string' && p.errorCode
    ? p.errorCode
    : (typeof fallbackErrorCode === 'string' ? fallbackErrorCode : '');
  const searchNoMatch = !rawCode && isSearchCommandNoMatch({
    toolName,
    command: p.command,
    args: p.args,
    exitCode: p.exitCode,
    timedOut: p.timedOut,
    aborted: p.aborted,
    stderr: p.stderr,
    outputTail: p.outputTail
  });
  const errorCode = rawCode || (searchNoMatch ? 'SEARCH_NO_MATCH' : undefined);
  const outcomeClass = typeof p.outcomeClass === 'string' && p.outcomeClass
    ? p.outcomeClass
    : classifyToolFailure({
        errorCode,
        invocationAttempted: p.invocationAttempted !== false,
        effectApplied: p.effectApplied === true
      });
  return { toolName, errorCode, outcomeClass, expectedMiss: outcomeClass === 'EXPECTED_MISS' };
};

const NETWORK_CAPABILITY_TOOLS = new Set(['network.request', 'web.fetch', 'web.search', 'browser.open', 'browser.interact']);

const extractHostnameFromUrl = (rawUrl) => {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return undefined;
  try {
    return new URL(rawUrl.trim()).hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  } catch {
    return undefined;
  }
};

const isToolEventFailed = (tc) => Boolean(tc?.payload)
  && (tc.payload.ok === false || String(tc.payload.status ?? '').toUpperCase() === 'FAILED');

const isCompatibleNetworkHost = (afHost, tp) => {
  if (typeof afHost !== 'string' || !afHost.trim()) return true;
  const expected = afHost.trim().toLowerCase();
  const actualHost = typeof tp?.host === 'string' && tp.host.trim()
    ? tp.host.trim().toLowerCase()
    : extractHostnameFromUrl(tp?.url);
  if (!actualHost) return true;
  return actualHost === expected;
};

const DEGRADABLE_NETWORK_TOOLS = new Set(['web.search', 'web.fetch']);
const TRANSIENT_SELF_HEALABLE_WEB_CODES = new Set([
  'WEB_SOURCE_CHALLENGE',
  'WEB_SOURCE_UNAVAILABLE',
  'WEB_REQUEST_TIMEOUT',
  'WEB_PAGE_EMPTY',
  'WEB_SEARCH_EMPTY',
  'WEB_SEARCH_UNAVAILABLE',
  'WEB_URL_CIRCUIT_OPEN',
  'WEB_LOOKUP_FAILURE_BUDGET_EXCEEDED'
]);
const inferSearchEngineFromHost = (host) => {
  const normalized = typeof host === 'string' ? host.trim().toLowerCase() : '';
  if (normalized === 'mcp.exa.ai') return 'exa';
  if (normalized === 'www.bing.com') return 'bing';
  if (normalized === 'html.duckduckgo.com') return 'duckduckgo';
  return undefined;
};
const findNextSameToolCallIdSeq = (actionFailedEvents, idx, callId) => {
  if (!callId) return Infinity;
  for (let j = idx + 1; j < actionFailedEvents.length; j += 1) {
    const candidate = actionFailedEvents[j]?.payload?.toolCallId;
    if (typeof candidate === 'string' && candidate.trim() === callId) {
      return actionFailedEvents[j].sequence ?? Infinity;
    }
  }
  return Infinity;
};
const SHA256_FULL_DIGEST_RE = /^sha256:[0-9a-f]{64}$/u;
const LEGACY_WEB_HTTP_STATUSES = Object.freeze([
  null, 200, 202, 400, 401, 403, 404, 405, 408, 410, 429, 451,
  500, 502, 503, 504, 520, 521, 522, 523, 524
]);
const LEGACY_SEARCH_HTTP_STATUSES = Object.freeze([null, 403, 429, 500, 502, 503]);

const recoverLegacyWebLookupFailure = ({ toolName, tp = {}, afPayload = {} } = {}) => {
  if (toolName !== 'web.fetch' && toolName !== 'web.search') return undefined;
  if (tp?.errorCode || afPayload?.errorCode) return undefined;
  const outputDigest = typeof tp?.outputDigest === 'string' && SHA256_FULL_DIGEST_RE.test(tp.outputDigest)
    ? tp.outputDigest
    : undefined;
  const outcomeDigest = typeof afPayload?.outcomeDigest === 'string' && SHA256_FULL_DIGEST_RE.test(afPayload.outcomeDigest)
    ? afPayload.outcomeDigest
    : undefined;
  if (!outputDigest && !outcomeDigest) return undefined;

  const matchesDigest = (candidate) => {
    if (outputDigest && digestText(canonical(candidate)) === outputDigest) return true;
    if (outcomeDigest && digestText(JSON.stringify(candidate)) === outcomeDigest) return true;
    return false;
  };

  const toRecovered = (candidate) => ({
    errorCode: candidate.errorCode,
    ...(Number.isInteger(candidate.status) ? { httpStatus: candidate.status } : {}),
    message: candidate.message,
    nextAction: candidate.nextAction,
    ...(candidate.timedOut === true ? { timedOut: true } : {}),
    ...(candidate.aborted === true ? { aborted: true } : {}),
    ...(Number.isInteger(candidate.timeoutMs) ? { timeoutMs: candidate.timeoutMs } : {})
  });

  if (toolName === 'web.fetch') {
    if (typeof tp?.url !== 'string' || !tp.url.trim()) return undefined;
    let url = tp.url.trim();
    try {
      const parsed = new URL(url);
      parsed.hash = '';
      url = parsed.href;
    } catch {
      // Keep raw URL string when URL parsing fails.
    }
    const baseCandidates = [
      { ok: false, status: null, url, errorCode: 'WEB_REQUEST_TIMEOUT', message: '网页读取超时，未取得完整响应。', nextAction: 'TRY_ANOTHER_WEB_SOURCE', timedOut: true },
      { ok: false, status: null, url, errorCode: 'WEB_REQUEST_TIMEOUT', message: '网页读取超时（12000ms），未取得完整响应。', nextAction: 'TRY_ANOTHER_WEB_SOURCE', timedOut: true, timeoutMs: 12000 },
      { ok: false, status: null, url, errorCode: 'WEB_REQUEST_ABORTED', message: '网页读取已被中止，未取得完整响应。', nextAction: 'TRY_ANOTHER_WEB_SOURCE', aborted: true }
    ];
    for (const candidate of baseCandidates) {
      if (matchesDigest(candidate)) return toRecovered(candidate);
    }
    for (const status of LEGACY_WEB_HTTP_STATUSES) {
      const variants = [
        {
          ok: false,
          status,
          url,
          errorCode: 'WEB_SOURCE_UNAVAILABLE',
          message: Number.isInteger(status) ? `The source returned HTTP ${status}. Switch to another source.` : 'The source did not respond. Switch to another source.',
          nextAction: 'TRY_ANOTHER_WEB_SOURCE'
        },
        {
          ok: false,
          status,
          url,
          errorCode: 'WEB_SOURCE_CHALLENGE',
          message: 'The source returned a verification page. Switch to another source.',
          nextAction: 'TRY_ANOTHER_WEB_SOURCE'
        },
        {
          ok: false,
          status,
          url,
          errorCode: 'WEB_PAGE_EMPTY',
          message: 'The response contained no readable page content. Read another source.',
          nextAction: 'TRY_ANOTHER_WEB_SOURCE'
        }
      ];
      for (const candidate of variants) {
        if (matchesDigest(candidate)) return toRecovered(candidate);
      }
    }
    return undefined;
  }

  const engines = typeof tp?.engine === 'string' && tp.engine.trim()
    ? [tp.engine.trim()]
    : ['exa', 'bing', 'duckduckgo'];
  for (const engine of engines) {
    const baseCandidates = [
      { ok: false, status: null, engine, results: [], errorCode: 'WEB_REQUEST_TIMEOUT', message: '网页搜索超时，未取得搜索结果。', nextAction: 'TRY_ANOTHER_WEB_SOURCE', timedOut: true },
      { ok: false, status: null, engine, results: [], errorCode: 'WEB_REQUEST_TIMEOUT', message: '网页搜索超时（12000ms），未取得搜索结果。', nextAction: 'TRY_ANOTHER_WEB_SOURCE', timedOut: true, timeoutMs: 12000 },
      { ok: false, status: null, engine, results: [], errorCode: 'WEB_REQUEST_ABORTED', message: '网页搜索已被中止，未取得搜索结果。', nextAction: 'TRY_ANOTHER_WEB_SOURCE', aborted: true },
      { ok: false, status: 200, engine, results: [], errorCode: 'WEB_SEARCH_UNAVAILABLE', message: 'The search service returned no usable response. Switch search engines.', nextAction: 'TRY_ANOTHER_WEB_SOURCE' },
      { ok: false, status: 200, engine, results: [], errorCode: 'WEB_SEARCH_EMPTY', message: 'The search returned no usable links. Change search engines or read a known authoritative source.', nextAction: 'TRY_ANOTHER_WEB_SOURCE' }
    ];
    for (const candidate of baseCandidates) {
      if (matchesDigest(candidate)) return toRecovered(candidate);
    }
    for (const status of LEGACY_SEARCH_HTTP_STATUSES) {
      const variants = [
        {
          ok: false,
          status,
          engine,
          results: [],
          errorCode: 'WEB_SOURCE_UNAVAILABLE',
          message: Number.isInteger(status) ? `The source returned HTTP ${status}. Switch to another source.` : 'The source did not respond. Switch to another source.',
          nextAction: 'TRY_ANOTHER_WEB_SOURCE'
        },
        {
          ok: false,
          status,
          engine,
          results: [],
          errorCode: 'WEB_SOURCE_CHALLENGE',
          message: 'The source returned a verification page. Switch to another source.',
          nextAction: 'TRY_ANOTHER_WEB_SOURCE'
        }
      ];
      for (const candidate of variants) {
        if (matchesDigest(candidate)) return toRecovered(candidate);
      }
    }
  }
  return undefined;
};

const findPairedToolCompleted = (af, toolCompletedBySeq, matchedToolSeqs, modelUsageSeqs = [], nextActionFailedSeq = Infinity, nextSameCallIdSeq = Infinity) => {
  const afCallId = typeof af?.payload?.toolCallId === 'string' && af.payload.toolCallId.trim()
    ? af.payload.toolCallId.trim()
    : undefined;
  if (afCallId) {
    const byCallId = toolCompletedBySeq.find((tc) =>
      tc.sequence > af.sequence
      && ((tc.payload?.toolCallId ?? tc.payload?.id) === afCallId)
    );
    if (byCallId) {
      if (isToolEventFailed(byCallId) && !matchedToolSeqs.has(byCallId.sequence) && byCallId.sequence < nextSameCallIdSeq) {
        return byCallId;
      }
      if (DEGRADABLE_NETWORK_TOOLS.has(byCallId.payload?.name)
        && (!isToolEventFailed(byCallId) || nextSameCallIdSeq < byCallId.sequence)) {
        return { ...byCallId, degradedFallback: true };
      }
    }
  }
  const cap = af?.payload?.capability;
  const explicitTool = typeof af?.payload?.toolName === 'string' && af.payload.toolName.trim()
    ? af.payload.toolName.trim()
    : undefined;
  const candidates = toolCompletedBySeq.filter((tc) =>
    tc.sequence > af.sequence && tc.sequence <= af.sequence + 32
    && tc.sequence < nextActionFailedSeq
    && !matchedToolSeqs.has(tc.sequence)
    && !modelUsageSeqs.some((mSeq) => mSeq > af.sequence && mSeq < tc.sequence)
  );
  if (explicitTool) {
    const byExplicit = candidates.find((tc) =>
      tc.payload.name === explicitTool
      && isToolEventFailed(tc)
      && isCompatibleNetworkHost(af.payload?.host, tc.payload)
    );
    if (byExplicit) return byExplicit;
  }
  const byCapFailed = candidates.find((tc) => (!cap || tc.payload.name === cap) && isToolEventFailed(tc));
  if (byCapFailed) return byCapFailed;
  if (cap === 'network.request') {
    const byNetFailed = candidates.find((tc) =>
      NETWORK_CAPABILITY_TOOLS.has(tc.payload.name)
      && isToolEventFailed(tc)
      && isCompatibleNetworkHost(af.payload?.host, tc.payload)
    );
    if (byNetFailed) return byNetFailed;
    // Orphan ActionFailed(capability="network.request") with no failed outer tool
    // before the next network ToolInvocationCompleted in the same LLM round
    // indicates an internal primary-engine/redirect fallback attempt (which can
    // span ~20-45 lease/approval events per hop under WINDOWS_FULL_LOCAL).
    if (!explicitTool || DEGRADABLE_NETWORK_TOOLS.has(explicitTool)) {
      const firstNetTool = toolCompletedBySeq.find((tc) =>
        tc.sequence > af.sequence && tc.sequence <= af.sequence + 80
        && NETWORK_CAPABILITY_TOOLS.has(tc.payload?.name)
        && !modelUsageSeqs.some((mSeq) => mSeq > af.sequence && mSeq < tc.sequence)
      );
      if (
        firstNetTool
        && DEGRADABLE_NETWORK_TOOLS.has(firstNetTool.payload?.name)
        && (!explicitTool || firstNetTool.payload.name === explicitTool)
        && (!isToolEventFailed(firstNetTool) || nextActionFailedSeq < firstNetTool.sequence)
      ) {
        return { ...firstNetTool, degradedFallback: true };
      }
    }
  }
  return undefined;
};

const summarizeRunForDiagnosis = async (runId, events, contentStoragePath) => {
  let state = 'UNKNOWN';
  let firstEventAtMs = null;
  let lastEventAtMs = null;
  let latestSequence = 0;
  let sourceRunId;
  let responseDigest;
  let finalOutcomeStatus;
  const actionFailedEvents = [];
  const failedToolEvents = [];
  const buildTestObservations = [];
  const toolCompletedBySeq = [];
  const modelUsageSeqs = [];

  for (const event of events) {
    const ts = Number.isFinite(event.emittedAtMs) ? event.emittedAtMs : null;
    if (ts !== null) {
      firstEventAtMs = firstEventAtMs === null ? ts : Math.min(firstEventAtMs, ts);
      lastEventAtMs = lastEventAtMs === null ? ts : Math.max(lastEventAtMs, ts);
    }
    if (Number.isInteger(event.sequence)) latestSequence = Math.max(latestSequence, event.sequence);
    const p = unwrapCoordinatorPayload(event) ?? {};
    if (!sourceRunId) {
      const candidate = p?.metadata?.sourceRunId ?? p?.sourceRunId;
      if (typeof candidate === 'string' && candidate && candidate !== runId) sourceRunId = candidate;
    }
    if (event.kind === 'RunStateChanged' && typeof p.to === 'string' && p.to) {
      state = p.to.toUpperCase();
    } else if (event.kind === 'TaskRunCompleted') {
      finalOutcomeStatus = typeof p.outcomeStatus === 'string' ? p.outcomeStatus.toUpperCase() : 'SUCCEEDED';
      state = finalOutcomeStatus;
      if (typeof p.outputDigest === 'string') responseDigest = p.outputDigest;
    } else if (event.kind === 'TaskRunFailed') {
      state = 'FAILED';
      if (typeof p.outputDigest === 'string') responseDigest = p.outputDigest;
    } else if (event.kind === 'TaskRunCancelled') {
      state = 'CANCELLED';
    } else if (event.kind === 'TaskRunPaused') {
      state = 'PAUSED';
    } else if (event.kind === 'ActionFailed') {
      actionFailedEvents.push({ eventId: event.eventId, sequence: event.sequence, emittedAtMs: ts, payload: p });
    } else if (event.kind === 'ModelUsageRecorded') {
      if (Number.isInteger(event.sequence)) modelUsageSeqs.push(event.sequence);
    } else if (event.kind === 'ToolInvocationCompleted') {
      toolCompletedBySeq.push({ eventId: event.eventId, sequence: event.sequence, emittedAtMs: ts, payload: p });
      if (p.ok === false || String(p.status ?? '').toUpperCase() === 'FAILED') {
        failedToolEvents.push({ eventId: event.eventId, sequence: event.sequence, emittedAtMs: ts, kind: event.kind, payload: p });
      }
    } else if (event.kind === 'ToolActionNotExecuted') {
      failedToolEvents.push({ eventId: event.eventId, sequence: event.sequence, emittedAtMs: ts, kind: event.kind, payload: p });
    } else if (event.kind === 'BuildTestProcessObserved' && p.receipt) {
      const r = p.receipt;
      buildTestObservations.push({
        sequence: event.sequence,
        emittedAtMs: ts,
        kind: r.kind,
        command: r.command,
        args: r.args,
        cwd: r.cwd,
        exitCode: r.exitCode,
        timedOut: r.timedOut === true,
        aborted: r.aborted === true,
        outputTruncated: r.outputTruncated === true,
        outputDigest: r.outputDigest,
        ...(r.testCounts ? { testCounts: r.testCounts } : {}),
        ...(Array.isArray(r.testFailures) && r.testFailures.length ? { testFailures: r.testFailures } : {}),
        ...(r.failureCountsByCode ? { failureCountsByCode: r.failureCountsByCode } : {})
      });
    }
  }

  const savedProcessLogs = await readProcessOutputLogs(contentStoragePath, runId);
  const savedLogPath = Object.keys(savedProcessLogs).length ? processOutputLogPath(contentStoragePath, runId) : undefined;
  const matchedToolSeqs = new Set();

  const extractFailureExtraFields = (tp, afPayload = {}) => {
    const httpStatus = Number.isInteger(tp.httpStatus)
      ? tp.httpStatus
      : Number.isInteger(tp.status) && tp.status >= 100 && tp.status <= 599
        ? tp.status
        : Number.isInteger(afPayload?.httpStatus) && afPayload.httpStatus >= 100 && afPayload.httpStatus <= 599
          ? afPayload.httpStatus
          : undefined;
    const decisionReason = typeof tp.decisionReason === 'string' && tp.decisionReason
      ? tp.decisionReason
      : typeof tp.gateReason === 'string' && tp.gateReason
        ? tp.gateReason
        : typeof afPayload?.reason === 'string' && afPayload.reason
          ? afPayload.reason
          : typeof tp.reason === 'string' && tp.reason
            ? tp.reason
            : undefined;
    const url = typeof tp.url === 'string' && tp.url
      ? tp.url
      : typeof afPayload?.url === 'string' && afPayload.url
        ? afPayload.url
        : undefined;
    const host = typeof tp.host === 'string' && tp.host
      ? tp.host
      : typeof afPayload?.host === 'string' && afPayload.host
        ? afPayload.host
        : undefined;
    const message = typeof tp.message === 'string' && tp.message
      ? tp.message
      : typeof afPayload?.message === 'string' && afPayload.message
        ? afPayload.message
        : undefined;
    const causeCode = typeof tp.causeCode === 'string' && tp.causeCode
      ? tp.causeCode
      : typeof afPayload?.causeCode === 'string' && afPayload.causeCode
        ? afPayload.causeCode
        : undefined;
    const timeoutMs = Number.isInteger(tp.timeoutMs) && tp.timeoutMs >= 1
      ? tp.timeoutMs
      : Number.isInteger(afPayload?.timeoutMs) && afPayload.timeoutMs >= 1
        ? afPayload.timeoutMs
        : undefined;
    const circuitBroken = tp.circuitBroken === true || afPayload?.circuitBroken === true;
    const consecutiveFailures = Number.isInteger(tp.consecutiveFailures) && tp.consecutiveFailures >= 1
      ? tp.consecutiveFailures
      : Number.isInteger(afPayload?.consecutiveFailures) && afPayload.consecutiveFailures >= 1
        ? afPayload.consecutiveFailures
        : undefined;
    const toolCallId = typeof tp.toolCallId === 'string' && tp.toolCallId.trim()
      ? tp.toolCallId.trim()
      : typeof tp.id === 'string' && tp.id.trim()
        ? tp.id.trim()
        : typeof afPayload?.toolCallId === 'string' && afPayload.toolCallId.trim()
          ? afPayload.toolCallId.trim()
          : undefined;
    const httpDurationMs = Number.isInteger(tp.httpDurationMs) && tp.httpDurationMs >= 0
      ? tp.httpDurationMs
      : Number.isInteger(afPayload?.httpDurationMs) && afPayload.httpDurationMs >= 0
        ? afPayload.httpDurationMs
        : undefined;
    const redirectHops = Number.isInteger(tp.redirectHops) && tp.redirectHops >= 1
      ? tp.redirectHops
      : Number.isInteger(afPayload?.redirectHops) && afPayload.redirectHops >= 1
        ? afPayload.redirectHops
        : undefined;
    return {
      ...(Number.isInteger(tp.round) ? { round: tp.round } : {}),
      ...(toolCallId ? { toolCallId } : {}),
      ...(url ? { url } : {}),
      ...(host ? { host } : {}),
      ...(typeof tp.method === 'string' && tp.method ? { method: tp.method } : {}),
      ...(typeof tp.path === 'string' && tp.path ? { path: tp.path } : {}),
      ...(typeof tp.query === 'string' && tp.query ? { query: tp.query } : {}),
      ...(typeof tp.engine === 'string' && tp.engine ? { engine: tp.engine } : {}),
      ...(typeof tp.browserAction === 'string' && tp.browserAction ? { browserAction: tp.browserAction } : {}),
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      ...(httpDurationMs !== undefined ? { httpDurationMs } : {}),
      ...(redirectHops !== undefined ? { redirectHops } : {}),
      ...(causeCode ? { causeCode } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(circuitBroken ? { circuitBroken: true } : {}),
      ...(consecutiveFailures !== undefined ? { consecutiveFailures } : {}),
      ...(decisionReason ? { decisionReason } : {}),
      ...(message ? { message } : {}),
      ...(typeof tp.nextAction === 'string' && tp.nextAction ? { nextAction: tp.nextAction } : {})
    };
  };

  const actionFailures = actionFailedEvents.map((af, idx) => {
    const cap = af.payload.capability;
    const nextActionFailedSeq = actionFailedEvents[idx + 1]?.sequence ?? Infinity;
    const afCallId = typeof af.payload?.toolCallId === 'string' && af.payload.toolCallId.trim()
      ? af.payload.toolCallId.trim()
      : undefined;
    const nextSameCallIdSeq = findNextSameToolCallIdSeq(actionFailedEvents, idx, afCallId);
    const paired = findPairedToolCompleted(af, toolCompletedBySeq, matchedToolSeqs, modelUsageSeqs, nextActionFailedSeq, nextSameCallIdSeq);
    if (paired && !paired.degradedFallback) matchedToolSeqs.add(paired.sequence);
    const rawTp = paired?.payload ?? {};
    const degradedFallback = paired?.degradedFallback === true;
    const prelimToolName = degradedFallback
      ? (rawTp.name || af.payload.toolName || 'web.search')
      : (typeof rawTp.name === 'string' ? rawTp.name : (af.payload.toolName || cap));
    const recoveredLegacy = degradedFallback
      ? undefined
      : recoverLegacyWebLookupFailure({ toolName: prelimToolName, tp: rawTp, afPayload: af.payload });
    const tp = recoveredLegacy ? { ...rawTp, ...recoveredLegacy } : rawTp;
    const classified = classifyFailedPayload(tp, af.payload.toolName || cap, af.payload.errorCode);
    const toolName = degradedFallback ? (tp.name || af.payload.toolName || 'web.search') : classified.toolName;
    const errorCode = classified.errorCode;
    const outcomeClass = degradedFallback ? 'DEGRADED_FALLBACK' : classified.outcomeClass;
    const expectedMiss = degradedFallback ? true : classified.expectedMiss;
    const failedEngine = degradedFallback
      ? (typeof af.payload?.searchEngine === 'string' && af.payload.searchEngine.trim()
          ? af.payload.searchEngine.trim()
          : inferSearchEngineFromHost(af.payload?.host))
      : undefined;
    const recoveredEngine = degradedFallback && typeof tp.engine === 'string' && tp.engine.trim()
      ? tp.engine.trim()
      : undefined;
    const failedHost = degradedFallback && typeof af.payload?.host === 'string' && af.payload.host.trim()
      ? af.payload.host.trim()
      : undefined;
    const fallbackErrorCode = degradedFallback && typeof af.payload?.errorCode === 'string' && af.payload.errorCode.trim()
      ? af.payload.errorCode.trim()
      : undefined;
    const outDigest = typeof tp.outputDigest === 'string' ? tp.outputDigest : undefined;
    const savedLog = outDigest ? savedProcessLogs[outDigest] : undefined;
    const eventId = paired?.eventId ?? af.eventId;
    return {
      ...(eventId ? { eventId } : {}),
      actionFailedSequence: af.sequence,
      ...(paired ? { toolCompletedSequence: paired.sequence } : {}),
      emittedAtMs: af.emittedAtMs,
      tool: toolName,
      ...(typeof tp.command === 'string' ? { command: tp.command } : {}),
      ...(Array.isArray(tp.args) ? { args: tp.args } : {}),
      ...(typeof tp.cwd === 'string' ? { cwd: tp.cwd } : {}),
      exitCode: tp.exitCode ?? af.payload.exitCode ?? null,
      ...(Number.isFinite(tp.durationMs) ? { durationMs: tp.durationMs } : {}),
      ...(tp.timedOut === true || af.payload.timedOut === true ? { timedOut: true } : {}),
      ...(tp.aborted === true || af.payload.aborted === true ? { aborted: true } : {}),
      outcomeClass,
      expectedMiss,
      ...(degradedFallback ? { degradedFallback: true } : {}),
      ...(failedEngine ? { failedEngine } : {}),
      ...(recoveredEngine ? { recoveredEngine } : {}),
      ...(failedHost ? { failedHost } : {}),
      ...(fallbackErrorCode ? { fallbackErrorCode } : {}),
      ...(errorCode ? { errorCode } : {}),
      ...extractFailureExtraFields(tp, af.payload),
      ...(typeof tp.failureSummary === 'string' && tp.failureSummary ? { failureSummary: tp.failureSummary } : savedLog?.failureSummary ? { failureSummary: savedLog.failureSummary } : {}),
      ...(typeof tp.outputTail === 'string' && tp.outputTail ? { outputTail: tp.outputTail } : {}),
      ...(outDigest ? { outputDigest: outDigest } : {}),
      ...(savedLog ? { hasSavedProcessLog: true } : {})
    };
  });

  const unmatchedToolFailures = failedToolEvents
    .filter((item) => !matchedToolSeqs.has(item.sequence))
    .map((item) => {
      const recoveredLegacy = recoverLegacyWebLookupFailure({ toolName: item.payload?.name, tp: item.payload });
      const tp = recoveredLegacy ? { ...item.payload, ...recoveredLegacy } : item.payload;
      const { toolName, errorCode, outcomeClass, expectedMiss } = classifyFailedPayload(tp, tp.name);
      return {
        ...(item.eventId ? { eventId: item.eventId } : {}),
        sequence: item.sequence,
        emittedAtMs: item.emittedAtMs,
        kind: item.kind,
        tool: toolName,
        ...(typeof tp.command === 'string' ? { command: tp.command } : {}),
        ...(Array.isArray(tp.args) ? { args: tp.args } : {}),
        ...(tp.exitCode !== undefined ? { exitCode: tp.exitCode } : {}),
        ...(Number.isFinite(tp.durationMs) ? { durationMs: tp.durationMs } : {}),
        ...(tp.timedOut === true ? { timedOut: true } : {}),
        ...(tp.aborted === true ? { aborted: true } : {}),
        outcomeClass,
        expectedMiss,
        ...(errorCode ? { errorCode } : {}),
        ...extractFailureExtraFields(tp),
        ...(typeof tp.failureSummary === 'string' && tp.failureSummary ? { failureSummary: tp.failureSummary } : {}),
        ...(typeof tp.outputTail === 'string' && tp.outputTail ? { outputTail: tp.outputTail } : {})
      };
    });

  const responseText = responseDigest
    ? await readRunResponse(contentStoragePath, runId, responseDigest)
    : undefined;
  const isLive = !TERMINAL_RUN_STATES.has(state);

  return {
    runId,
    ...(sourceRunId ? { sourceRunId } : {}),
    state,
    isLive,
    eventCount: events.length,
    latestSequence,
    firstEventAtMs,
    lastEventAtMs,
    actionFailedCount: actionFailures.length,
    hardFailureCount: actionFailures.filter((item) => !item.expectedMiss).length
      + unmatchedToolFailures.filter((item) => !item.expectedMiss).length,
    actionFailures,
    ...(unmatchedToolFailures.length ? { otherToolFailures: unmatchedToolFailures } : {}),
    ...(buildTestObservations.length ? { buildTestObservations } : {}),
    ...(savedLogPath ? { processLogPath: savedLogPath, savedProcessLogCount: Object.keys(savedProcessLogs).length } : {}),
    responseAvailable: typeof responseText === 'string',
    ...(typeof responseText === 'string' ? { responsePreview: responseText.slice(0, 1200) } : {})
  };
};

/**
 * Structured, read-only diagnostic view of a thread or run. Automatically
 * resolves `sourceRunId` resume chains, live vs terminal state, archived runs,
 * paired ActionFailed/ToolInvocationCompleted failures, test observations,
 * saved process logs, and saved responses in a single call.
 */
export async function diagnoseThreadHistory({
  harnessPath,
  threadPath,
  trajectoryPath,
  explicitThreadStore = false,
  threadId,
  runId,
  titleQuery
} = {}) {
  const sqlite = harnessPath?.endsWith('.db');
  if (!sqlite || !existsSync(harnessPath)) throw new Error('DIAGNOSE_REQUIRES_SQLITE_STORE');
  const titleCache = explicitThreadStore ? new Map() : await readThreadTitleCache(threadPath);
  const readers = [];
  try {
    const db = openHarnessDatabase(harnessPath, { readOnly: true, verifyIntegrity: false });
    db.exec('BEGIN');
    readers.push(db);
    const archivePath = archiveDatabasePath(harnessPath);
    if (archivePath && existsSync(archivePath)) {
      const archiveDb = openHarnessDatabase(archivePath, { readOnly: true, verifyIntegrity: false });
      archiveDb.exec('BEGIN');
      readers.push(archiveDb);
    }

    let resolvedThreadId = threadId;
    if (!resolvedThreadId && runId) {
      resolvedThreadId = findThreadIdForRun(readers, runId);
    }
    const allRecords = !explicitThreadStore
      ? readSqliteMetadata(db, resolvedThreadId, true, titleCache)
      : new Map();
    if (!resolvedThreadId && titleQuery) {
      const needle = titleQuery.trim().toLowerCase();
      const matched = [...allRecords.values()]
        .filter((rec) => rec.thread.title.toLowerCase().includes(needle))
        .sort((a, b) => (b.thread.updatedAtMs ?? 0) - (a.thread.updatedAtMs ?? 0));
      if (matched.length === 0) throw new Error('THREAD_NOT_FOUND');
      resolvedThreadId = matched[0].thread.id;
    }

    const record = resolvedThreadId ? allRecords.get(resolvedThreadId) : undefined;
    const thread = record?.thread;
    const runIds = new Set();
    if (runId) rememberHistoryRun(runIds, runId);
    if (record) {
      for (const id of record.runIds) rememberHistoryRun(runIds, id);
      rememberHistoryRun(runIds, thread?.activeRunId);
      rememberHistoryRun(runIds, record.checkpointRunId);
    }
    if (resolvedThreadId) {
      for (const id of findRunIdsByThreadId(readers, resolvedThreadId)) rememberHistoryRun(runIds, id);
      const archivedRunIds = await readArchivedRunIds(harnessPath, resolvedThreadId);
      for (const id of archivedRunIds) rememberHistoryRun(runIds, id);
    }
    if (runIds.size === 0) throw new Error(runId ? 'RUN_NOT_FOUND' : 'THREAD_NOT_FOUND');

    // Follow EXPLICIT_RESUME / sourceRunId lineage so predecessor runs are never missed.
    const eventsByRun = new Map();
    const queue = [...runIds];
    while (queue.length > 0) {
      const currentRunId = queue.shift();
      if (eventsByRun.has(currentRunId)) continue;
      const events = readAllEventsForRun(readers, currentRunId);
      eventsByRun.set(currentRunId, events);
      const src = extractSourceRunId(events);
      if (src && !eventsByRun.has(src)) {
        runIds.add(src);
        queue.push(src);
      }
    }

    const contentStoragePath = harnessPath ?? trajectoryPath ?? threadPath;
    const runs = (await Promise.all(
      [...eventsByRun.entries()]
        .filter(([, events]) => events.length > 0)
        .map(([id, events]) => summarizeRunForDiagnosis(id, events, contentStoragePath))
    )).sort((a, b) => (a.firstEventAtMs ?? 0) - (b.firstEventAtMs ?? 0));

    const supersededBy = new Map();
    for (const run of runs) {
      if (run.sourceRunId) supersededBy.set(run.sourceRunId, run.runId);
    }
    for (const run of runs) {
      const successor = supersededBy.get(run.runId);
      if (successor) {
        run.supersededBy = successor;
        if (run.isLive) {
          run.state = 'SUPERSEDED';
          run.isLive = false;
        }
      }
    }

    const warnings = [];
    const liveRuns = runs.filter((r) => r.isLive);
    if (liveRuns.length > 0) {
      warnings.push(
        `RUN_STILL_IN_PROGRESS: ${liveRuns.map((r) => `${r.runId} (${r.state}, seq=${r.latestSequence})`).join(', ')} — snapshot captured before completion; re-check after termination before asserting final failure counts.`
      );
    }
    if (runs.length > 1) {
      warnings.push(`MULTI_RUN_THREAD: Thread spans ${runs.length} runs (including resumed predecessor runs).`);
    }

    return {
      ok: true,
      snapshotAtMs: Date.now(),
      ...(resolvedThreadId ? { threadId: resolvedThreadId } : {}),
      ...(thread ? { thread } : {}),
      runCount: runs.length,
      totalActionFailed: runs.reduce((sum, r) => sum + r.actionFailedCount, 0),
      totalHardFailures: runs.reduce((sum, r) => sum + r.hardFailureCount, 0),
      warnings,
      runs
    };
  } finally {
    for (const item of readers) {
      try { item.exec('ROLLBACK'); } finally { item.close(); }
    }
  }
}

const FAILURE_SCAN_SQL = `
  SELECT run_id AS runId, sequence, envelope
  FROM trajectory_events
  WHERE json_extract(envelope, '$.kind') IN (
    'TaskRunFailed',
    'TaskRunCompleted',
    'ActionFailed',
    'ToolInvocationCompleted',
    'ToolActionNotExecuted',
    'LeaseFailed',
    'LeaseExecutionFailed',
    'SubagentCompleted',
    'VerificationCompleted',
    'SemanticVerificationCompleted',
    'ModelUsageRecorded'
  )
    AND run_id NOT LIKE 'thread:%'
    AND run_id NOT LIKE 'dream:%'
    AND (
      json_extract(envelope, '$.kind') IN ('TaskRunFailed', 'TaskRunCompleted', 'ActionFailed', 'ToolActionNotExecuted', 'LeaseFailed', 'LeaseExecutionFailed', 'ModelUsageRecorded')
      OR (
        json_extract(envelope, '$.kind') = 'ToolInvocationCompleted'
        AND (
          json_extract(envelope, '$.payload.ok') = 0
          OR UPPER(COALESCE(json_extract(envelope, '$.payload.status'), '')) = 'FAILED'
          OR json_extract(envelope, '$.payload.payload.ok') = 0
          OR UPPER(COALESCE(json_extract(envelope, '$.payload.payload.status'), '')) = 'FAILED'
          OR COALESCE(
            json_extract(envelope, '$.payload.name'),
            json_extract(envelope, '$.payload.payload.name')
          ) IN ('web.search', 'web.fetch')
        )
      )
      OR (
        json_extract(envelope, '$.kind') = 'SubagentCompleted'
        AND (
          json_extract(envelope, '$.payload.ok') = 0
          OR json_extract(envelope, '$.payload.payload.ok') = 0
          OR UPPER(COALESCE(json_extract(envelope, '$.payload.state'), json_extract(envelope, '$.payload.payload.state'), '')) NOT IN ('', 'SUCCEEDED', 'COMPLETED')
        )
      )
      OR (
        json_extract(envelope, '$.kind') IN ('VerificationCompleted', 'SemanticVerificationCompleted')
        AND UPPER(COALESCE(
          json_extract(envelope, '$.payload.status'),
          json_extract(envelope, '$.payload.reportStatus'),
          json_extract(envelope, '$.payload.payload.status'),
          json_extract(envelope, '$.payload.payload.reportStatus'),
          ''
        )) NOT IN ('', 'PASS', 'PASSED', 'SUCCEEDED')
      )
    )
  ORDER BY run_id ASC, sequence ASC
`;

const RUN_LINK_SQL = `
  SELECT
    run_id AS runId,
    COALESCE(
      json_extract(envelope, '$.payload.threadId'),
      json_extract(envelope, '$.payload.payload.threadId')
    ) AS threadId,
    COALESCE(
      json_extract(envelope, '$.payload.sourceRunId'),
      json_extract(envelope, '$.payload.metadata.sourceRunId'),
      json_extract(envelope, '$.payload.payload.sourceRunId'),
      json_extract(envelope, '$.payload.payload.metadata.sourceRunId')
    ) AS sourceRunId
  FROM trajectory_events
  WHERE json_extract(envelope, '$.kind') = 'TaskRunCreated'
    AND run_id NOT LIKE 'thread:%'
    AND run_id NOT LIKE 'dream:%'
`;

const summarizeRunFailureEvents = (events) => {
  const ordered = events
    .slice()
    .sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || (a.emittedAtMs ?? 0) - (b.emittedAtMs ?? 0));
  const actionFailedEvents = [];
  const failedToolEvents = [];
  const toolCompletedBySeq = [];
  const modelUsageSeqs = [];
  let failedRunCount = 0;
  let leaseFailureCount = 0;
  let subagentFailureCount = 0;
  let verificationFailureCount = 0;
  let runSucceeded = false;
  let latestErrorCode;
  let latestErrorAtMs = -Infinity;
  const errorCodes = new Set();

  const rememberErrorCode = (code, emittedAtMs) => {
    if (typeof code !== 'string') return;
    const clean = code.trim();
    if (!clean) return;
    errorCodes.add(clean);
    const ts = Number.isFinite(emittedAtMs) ? emittedAtMs : 0;
    if (ts >= latestErrorAtMs) {
      latestErrorAtMs = ts;
      latestErrorCode = clean;
    }
  };

  for (const event of ordered) {
    const p = unwrapCoordinatorPayload(event) ?? {};
    if (event.kind === 'TaskRunFailed') {
      failedRunCount += 1;
      runSucceeded = false;
      rememberErrorCode(p.code ?? p.stepErrorCode ?? 'TASK_RUN_FAILED', event.emittedAtMs);
    } else if (event.kind === 'TaskRunCompleted') {
      const status = String(p.outcomeStatus ?? 'SUCCEEDED').toUpperCase();
      if (status === 'SUCCEEDED' || status === 'COMPLETED') runSucceeded = true;
    } else if (event.kind === 'ActionFailed') {
      actionFailedEvents.push({ sequence: event.sequence, emittedAtMs: event.emittedAtMs, payload: p });
    } else if (event.kind === 'ModelUsageRecorded') {
      if (Number.isInteger(event.sequence)) modelUsageSeqs.push(event.sequence);
    } else if (event.kind === 'ToolInvocationCompleted') {
      toolCompletedBySeq.push({ sequence: event.sequence, emittedAtMs: event.emittedAtMs, payload: p });
      if (p.ok === false || String(p.status ?? '').toUpperCase() === 'FAILED') {
        failedToolEvents.push({ sequence: event.sequence, emittedAtMs: event.emittedAtMs, kind: event.kind, payload: p });
      }
    } else if (event.kind === 'ToolActionNotExecuted') {
      failedToolEvents.push({ sequence: event.sequence, emittedAtMs: event.emittedAtMs, kind: event.kind, payload: p });
    } else if (event.kind === 'LeaseFailed' || event.kind === 'LeaseExecutionFailed') {
      leaseFailureCount += 1;
      rememberErrorCode(p.errorCode ?? p.reason ?? event.kind, event.emittedAtMs);
    } else if (event.kind === 'SubagentCompleted') {
      const state = typeof p.state === 'string' ? p.state.toUpperCase() : '';
      if (p.ok === false || (state && !['SUCCEEDED', 'COMPLETED'].includes(state))) {
        subagentFailureCount += 1;
        rememberErrorCode(p.errorCode ?? 'SUBAGENT_FAILURE', event.emittedAtMs);
      }
    } else if (event.kind === 'VerificationCompleted' || event.kind === 'SemanticVerificationCompleted') {
      const status = String(p.status ?? p.reportStatus ?? '').toUpperCase();
      if (status && !['PASS', 'PASSED', 'SUCCEEDED'].includes(status)) {
        verificationFailureCount += 1;
        const failureCodes = Array.isArray(p.failureCodes)
          ? p.failureCodes.filter((code) => typeof code === 'string' && code.trim())
          : [];
        if (failureCodes.length > 0) {
          for (const code of failureCodes) {
            rememberErrorCode(code, event.emittedAtMs);
          }
        } else {
          rememberErrorCode('VERIFICATION_FAILED', event.emittedAtMs);
        }
      }
    }
  }

  const matchedToolSeqs = new Set();
  let hardFailureCount = 0;
  let transientWebHardFailureCount = 0;

  for (let idx = 0; idx < actionFailedEvents.length; idx += 1) {
    const af = actionFailedEvents[idx];
    const cap = af.payload.capability;
    const nextActionFailedSeq = actionFailedEvents[idx + 1]?.sequence ?? Infinity;
    const afCallId = typeof af.payload?.toolCallId === 'string' && af.payload.toolCallId.trim()
      ? af.payload.toolCallId.trim()
      : undefined;
    const nextSameCallIdSeq = findNextSameToolCallIdSeq(actionFailedEvents, idx, afCallId);
    const paired = findPairedToolCompleted(af, toolCompletedBySeq, matchedToolSeqs, modelUsageSeqs, nextActionFailedSeq, nextSameCallIdSeq);
    if (paired && !paired.degradedFallback) matchedToolSeqs.add(paired.sequence);
    if (paired?.degradedFallback === true) continue;
    const rawTp = paired?.payload ?? {};
    const prelimToolName = typeof rawTp.name === 'string' ? rawTp.name : (af.payload.toolName || cap);
    const recoveredLegacy = recoverLegacyWebLookupFailure({ toolName: prelimToolName, tp: rawTp, afPayload: af.payload });
    const tp = recoveredLegacy ? { ...rawTp, ...recoveredLegacy } : rawTp;
    const { toolName, errorCode, outcomeClass, expectedMiss } = classifyFailedPayload(tp, af.payload.toolName || cap, af.payload.errorCode);
    if (!expectedMiss) {
      hardFailureCount += 1;
      if ((toolName === 'web.fetch' || toolName === 'web.search') && typeof errorCode === 'string' && TRANSIENT_SELF_HEALABLE_WEB_CODES.has(errorCode)) {
        transientWebHardFailureCount += 1;
      }
      rememberErrorCode(errorCode ?? outcomeClass ?? 'TOOL_FAILURE', af.emittedAtMs);
    }
  }

  for (const item of failedToolEvents) {
    if (matchedToolSeqs.has(item.sequence)) continue;
    const recoveredLegacy = recoverLegacyWebLookupFailure({ toolName: item.payload?.name, tp: item.payload });
    const tp = recoveredLegacy ? { ...item.payload, ...recoveredLegacy } : item.payload;
    const { toolName, errorCode, outcomeClass, expectedMiss } = classifyFailedPayload(tp, tp.name);
    if (!expectedMiss) {
      hardFailureCount += 1;
      if ((toolName === 'web.fetch' || toolName === 'web.search') && typeof errorCode === 'string' && TRANSIENT_SELF_HEALABLE_WEB_CODES.has(errorCode)) {
        transientWebHardFailureCount += 1;
      }
      rememberErrorCode(errorCode ?? outcomeClass ?? 'TOOL_FAILURE', item.emittedAtMs);
    }
  }

  const errorCount = hardFailureCount + failedRunCount + leaseFailureCount + subagentFailureCount + verificationFailureCount;
  const selfHealedTransientOnly = runSucceeded
    && failedRunCount === 0
    && leaseFailureCount === 0
    && subagentFailureCount === 0
    && verificationFailureCount === 0
    && hardFailureCount > 0
    && transientWebHardFailureCount === hardFailureCount;
  return {
    errorCount,
    hardFailureCount,
    failedRunCount,
    leaseFailureCount,
    subagentFailureCount,
    verificationFailureCount,
    selfHealedTransientOnly,
    latestErrorCode,
    latestErrorAtMs,
    errorCodes: [...errorCodes]
  };
};

/**
 * Single-pass indexed scan across live and archived trajectory stores to find
 * every thread that contains internal errors (hard tool/command failures,
 * failed runs, lease failures, subagent failures, verification failures) or
 * failed/recovery-blocked state — regardless of the thread's final status.
 */
export async function scanThreadDiagnosticErrors({
  harnessPath,
  threadPath,
  trajectoryPath,
  explicitThreadStore = false
} = {}) {
  const sqlite = harnessPath?.endsWith('.db');
  const readers = [];
  const runToThread = new Map();
  const runSource = new Map();
  const threadMeta = new Map();
  const eventsByRun = new Map();

  const linkRun = (runId, threadId) => {
    if (typeof runId !== 'string' || !runId || runId.startsWith('thread:') || runId.startsWith('dream:')) return;
    if (typeof threadId !== 'string' || !threadId) return;
    if (!runToThread.has(runId)) runToThread.set(runId, threadId);
  };

  try {
    if (sqlite && existsSync(harnessPath)) {
      const db = openHarnessDatabase(harnessPath, { readOnly: true, verifyIntegrity: false });
      db.exec('BEGIN');
      readers.push(db);
      const archivePath = archiveDatabasePath(harnessPath);
      if (archivePath && existsSync(archivePath)) {
        const archiveDb = openHarnessDatabase(archivePath, { readOnly: true, verifyIntegrity: false });
        archiveDb.exec('BEGIN');
        readers.push(archiveDb);
      }

      if (!explicitThreadStore) {
        const records = readSqliteMetadata(db, undefined, true);
        for (const [threadId, record] of records.entries()) {
          threadMeta.set(threadId, record.thread);
          for (const runId of record.runIds) linkRun(runId, threadId);
          linkRun(record.thread?.activeRunId, threadId);
          linkRun(record.checkpointRunId, threadId);
        }
      } else if (threadPath && existsSync(threadPath)) {
        const { createThreadStore } = await import('./thread-store.mjs');
        const threads = createThreadStore({ storagePath: threadPath });
        for (const fullThread of await threads.list()) {
          threadMeta.set(fullThread.id, summary(fullThread));
          for (const id of fullThread.runIds ?? []) linkRun(id, fullThread.id);
          for (const turn of fullThread.turns ?? []) linkRun(turn?.runId, fullThread.id);
          linkRun(fullThread.activeRunId, fullThread.id);
          linkRun(fullThread.checkpoint?.runId, fullThread.id);
        }
      }

      const indexFile = archiveIndexPath(harnessPath);
      if (existsSync(indexFile)) {
        try {
          const indexJson = await readPersistentJsonFile(indexFile);
          const archivedThreads = indexJson?.threads;
          if (archivedThreads && typeof archivedThreads === 'object' && !Array.isArray(archivedThreads)) {
            for (const [threadId, runIds] of Object.entries(archivedThreads)) {
              if (!Array.isArray(runIds)) continue;
              for (const runId of runIds) linkRun(runId, threadId);
            }
          }
        } catch {
          // Ignore malformed archive index; TaskRunCreated scan still covers archived runs.
        }
      }

      for (const reader of readers) {
        const linkRows = reader.prepare(RUN_LINK_SQL).all();
        for (const row of linkRows) {
          if (typeof row.threadId === 'string' && row.threadId) linkRun(row.runId, row.threadId);
          if (typeof row.sourceRunId === 'string' && row.sourceRunId && row.sourceRunId !== row.runId) {
            runSource.set(row.runId, row.sourceRunId);
          }
        }

        const failureRows = reader.prepare(FAILURE_SCAN_SQL).all();
        for (const row of failureRows) {
          let event;
          try {
            event = JSON.parse(row.envelope);
          } catch {
            continue;
          }
          if (!event?.eventId) continue;
          let bucket = eventsByRun.get(row.runId);
          if (!bucket) {
            bucket = new Map();
            eventsByRun.set(row.runId, bucket);
          }
          bucket.set(event.eventId, event);
        }
      }

      // Propagate thread ownership backwards along sourceRunId resume chains.
      let changed = true;
      let passes = 0;
      while (changed && passes < 16) {
        changed = false;
        passes += 1;
        for (const [childRunId, parentRunId] of runSource.entries()) {
          const tid = runToThread.get(childRunId);
          if (tid && !runToThread.has(parentRunId)) {
            runToThread.set(parentRunId, tid);
            changed = true;
          }
        }
      }

      // Fallback lookup only for any run with failure events that still has no thread mapping.
      for (const runId of eventsByRun.keys()) {
        if (runToThread.has(runId)) continue;
        const resolved = findThreadIdForRun(readers, runId);
        if (resolved) linkRun(runId, resolved);
      }
    } else if (trajectoryPath && existsSync(trajectoryPath)) {
      const [{ createThreadStore }, { createTrajectoryStore }] = await Promise.all([
        import('./thread-store.mjs'),
        import('./trajectory-store.mjs')
      ]);
      const threads = createThreadStore({ storagePath: threadPath });
      for (const fullThread of await threads.list()) {
        threadMeta.set(fullThread.id, summary(fullThread));
        for (const id of fullThread.runIds ?? []) linkRun(id, fullThread.id);
        for (const turn of fullThread.turns ?? []) linkRun(turn?.runId, fullThread.id);
        linkRun(fullThread.activeRunId, fullThread.id);
        linkRun(fullThread.checkpoint?.runId, fullThread.id);
      }
      const trajectory = createTrajectoryStore(trajectoryPath, harnessPath ? { harnessStoragePath: harnessPath } : {});
      const listed = await trajectory.list();
      for (const event of listed) {
        if (!event?.runId || event.runId.startsWith('thread:') || event.runId.startsWith('dream:')) continue;
        const p = unwrapCoordinatorPayload(event) ?? {};
        if (typeof p.threadId === 'string' && p.threadId) linkRun(event.runId, p.threadId);
        const src = p?.metadata?.sourceRunId ?? p?.sourceRunId;
        if (typeof src === 'string' && src && src !== event.runId) runSource.set(event.runId, src);
        let bucket = eventsByRun.get(event.runId);
        if (!bucket) {
          bucket = new Map();
          eventsByRun.set(event.runId, bucket);
        }
        if (event.eventId) bucket.set(event.eventId, event);
      }
      let changed = true;
      let passes = 0;
      while (changed && passes < 16) {
        changed = false;
        passes += 1;
        for (const [childRunId, parentRunId] of runSource.entries()) {
          const tid = runToThread.get(childRunId);
          if (tid && !runToThread.has(parentRunId)) {
            runToThread.set(parentRunId, tid);
            changed = true;
          }
        }
      }
    }

    const aggregated = new Map();
    const ensureThread = (threadId) => {
      let entry = aggregated.get(threadId);
      if (!entry) {
        entry = {
          hasErrors: false,
          errorCount: 0,
          hardFailureCount: 0,
          failedRunCount: 0,
          leaseFailureCount: 0,
          subagentFailureCount: 0,
          verificationFailureCount: 0,
          allErrorRunsSelfHealed: true,
          latestErrorCode: undefined,
          latestErrorAtMs: -Infinity,
          errorCodes: new Set()
        };
        aggregated.set(threadId, entry);
      }
      return entry;
    };

    for (const [runId, eventMap] of eventsByRun.entries()) {
      const threadId = runToThread.get(runId);
      if (!threadId) continue;
      const runSummary = summarizeRunFailureEvents([...eventMap.values()]);
      if (runSummary.errorCount <= 0) continue;
      const entry = ensureThread(threadId);
      entry.hasErrors = true;
      entry.errorCount += runSummary.errorCount;
      entry.hardFailureCount += runSummary.hardFailureCount;
      entry.failedRunCount += runSummary.failedRunCount;
      entry.leaseFailureCount += runSummary.leaseFailureCount;
      entry.subagentFailureCount += runSummary.subagentFailureCount;
      entry.verificationFailureCount += runSummary.verificationFailureCount;
      entry.allErrorRunsSelfHealed = entry.allErrorRunsSelfHealed && runSummary.selfHealedTransientOnly === true;
      if (runSummary.latestErrorCode && runSummary.latestErrorAtMs >= entry.latestErrorAtMs) {
        entry.latestErrorAtMs = runSummary.latestErrorAtMs;
        entry.latestErrorCode = runSummary.latestErrorCode;
      }
      for (const code of runSummary.errorCodes) {
        entry.errorCodes.add(code);
      }
    }

    for (const [threadId, thread] of threadMeta.entries()) {
      const state = String(thread?.state ?? '').toUpperCase();
      if (state === 'FAILED' || Boolean(thread?.recoveryBlock)) {
        const entry = ensureThread(threadId);
        entry.hasErrors = true;
        entry.allErrorRunsSelfHealed = false;
        if (typeof thread.stateReason === 'string' && thread.stateReason.trim()) {
          const reason = thread.stateReason.trim();
          entry.errorCodes.add(reason);
          if (!entry.latestErrorCode) entry.latestErrorCode = reason;
        }
        if (typeof thread.recoveryBlock?.reasonCode === 'string' && thread.recoveryBlock.reasonCode.trim()) {
          const reason = thread.recoveryBlock.reasonCode.trim();
          entry.errorCodes.add(reason);
          if (!entry.latestErrorCode) entry.latestErrorCode = reason;
        }
      } else if (state === 'PAUSED' || state === 'RUNNING') {
        const entry = aggregated.get(threadId);
        if (entry) entry.allErrorRunsSelfHealed = false;
      }
    }

    const threads = {};
    for (const [threadId, entry] of aggregated.entries()) {
      if (!entry.hasErrors) continue;
      const codes = [...entry.errorCodes];
      threads[threadId] = {
        hasErrors: true,
        errorCount: entry.errorCount,
        hardFailureCount: entry.hardFailureCount,
        failedRunCount: entry.failedRunCount,
        leaseFailureCount: entry.leaseFailureCount,
        subagentFailureCount: entry.subagentFailureCount,
        verificationFailureCount: entry.verificationFailureCount,
        ...(entry.allErrorRunsSelfHealed && entry.errorCount > 0 ? { selfHealedTransientOnly: true } : {}),
        ...(entry.latestErrorCode ? { latestErrorCode: entry.latestErrorCode } : {}),
        ...(codes.length > 0 ? { errorCodes: codes } : {})
      };
    }

    return {
      ok: true,
      scannedAtMs: Date.now(),
      threads
    };
  } finally {
    for (const item of readers) {
      try { item.exec('ROLLBACK'); } finally { item.close(); }
    }
  }
}
