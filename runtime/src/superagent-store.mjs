// Durable SQLite state store + transactional Effects Outbox for DDA SuperAgent architecture.
// Uses Node 24 built-in node:sqlite (DatabaseSync) with STRICT tables and WAL mode.
// Every call opens and closes its handle in try/finally to avoid Windows file locks (EBUSY).

import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPlatformPaths } from './platform/paths.mjs';
import { persistJsonFile, readPersistentJsonFile } from './persistent-json-store.mjs';

export const SUPERAGENT_SCHEMA_VERSION = '1.0';
export const SUPERAGENT_POLICY_VERSION = 'mandate-sandbox-v1';
export const SUPERAGENT_DATABASE_VERSION = 1;
export const MAX_SUPERAGENT_ROUTER_NOTE_CHARS = 280;
export const MAX_SUPERAGENT_TITLE_CHARS = 96;
export const MAX_SUPERAGENT_CONCURRENT_WORKERS = 8;
export const MIN_SUPERAGENT_HEARTBEAT_TIMEOUT_MS = 5_000;
export const MAX_SUPERAGENT_HEARTBEAT_TIMEOUT_MS = 600_000;
export const MIN_SUPERAGENT_WORKER_DURATION_MS = 10_000;
export const MAX_SUPERAGENT_WORKER_DURATION_MS = 7_200_000;

export const SUPPORTED_SUPERAGENT_CAPABILITIES = Object.freeze([
  'file.write',
  'file.patch',
  'shell.execute',
  'test.execute',
  'network.request'
]);

export const DEFAULT_SUPERAGENT_ALLOWED_CAPABILITIES = Object.freeze([
  'file.write',
  'file.patch',
  'shell.execute',
  'test.execute'
]);

export const DEFAULT_SUPERAGENT_ALLOWED_COMMANDS = Object.freeze([
  'node',
  'npm',
  'git',
  'cargo',
  'pytest',
  'python'
]);

export const TICKET_STATUSES = Object.freeze([
  'OPEN',
  'RUNNING',
  'READY_FOR_REVIEW',
  'BLOCKED',
  'COMPLETED',
  'STOPPED',
  'FAILED'
]);

export const SUPERAGENT_BOT_COMMENT_MARKER = '<!-- dda-superagent -->';

export const SUBSCRIBABLE_TICKET_STATUSES = new Set(['OPEN', 'RUNNING', 'BLOCKED', 'READY_FOR_REVIEW']);

export class SuperagentStoreError extends Error {
  constructor(code, message = '') {
    super(message ? `${code}:${message}` : code);
    this.name = 'SuperagentStoreError';
    this.code = code;
  }
}

export const defaultSuperagentConfigPath = (env = process.env) => createPlatformPaths(env).superagentConfigPath();
export const defaultSuperagentDbPath = (env = process.env) => createPlatformPaths(env).superagentDbPath();

const canonical = (value) => {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};

export const computeMandateDigest = (mandate) =>
  `sha256:${createHash('sha256').update(canonical(mandate), 'utf8').digest('hex')}`;

export const verifyMandateIntegrity = (mandateJson, expectedDigest) => {
  if (typeof mandateJson !== 'string' || !mandateJson) {
    throw new SuperagentStoreError('MANDATE_INVALID', 'Missing mandate payload');
  }
  if (typeof expectedDigest !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(expectedDigest)) {
    throw new SuperagentStoreError('MANDATE_DIGEST_INVALID', 'Invalid mandate digest format');
  }
  let parsed;
  try {
    parsed = JSON.parse(mandateJson);
  } catch {
    throw new SuperagentStoreError('MANDATE_INVALID', 'Malformed mandate JSON');
  }
  const actual = computeMandateDigest(parsed);
  if (actual !== expectedDigest) {
    throw new SuperagentStoreError('MANDATE_TAMPERED', `Expected ${expectedDigest} but got ${actual}`);
  }
  return parsed;
};

export const createDefaultSuperagentConfig = () => ({
  schemaVersion: SUPERAGENT_SCHEMA_VERSION,
  enabled: true,
  routerModel: '',
  routerReasoningEffort: 'off',
  workerModel: '',
  workerReasoningEffort: 'auto',
  maxConcurrentWorkers: 3,
  defaultWorkspacePath: '',
  isolationMode: 'git_worktree',
  allowedPaths: ['.'],
  allowedCapabilities: [...DEFAULT_SUPERAGENT_ALLOWED_CAPABILITIES],
  allowedCommands: [...DEFAULT_SUPERAGENT_ALLOWED_COMMANDS],
  allowedActors: [],
  blockedKeywords: [],
  heartbeatTimeoutMs: 90_000,
  maxWorkerDurationMs: 1_800_000,
  maxWatchdogStrikes: 2,
  maxRecoveryAttempts: 2,
  offlineRouterFallback: true,
  wechatBridge: {
    enabled: true,
    autoReply: true
  },
  githubBridge: {
    enabled: false,
    connectorId: 'github',
    repos: [],
    triggerMention: '@dda',
    pollIssues: true,
    pollComments: true,
    autoComment: true
  },
  updatedAtMs: 0
});

export function normalizeMandateAllowedPath(rawPath) {
  const raw = String(rawPath ?? '').trim();
  if (!raw) return '';
  if (raw === '.' || raw === '*' || raw === './') return '.';
  let normalized = raw.replaceAll('\\', '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  while (normalized.startsWith('/')) normalized = normalized.slice(1);
  while (normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  if (!normalized || /^[A-Za-z]:/u.test(normalized)) return '';
  const safeParts = [];
  for (const part of normalized.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return '';
    safeParts.push(part);
  }
  return safeParts.length > 0 ? safeParts.join('/') : '.';
}

export function isPathAllowedByMandate(relPath, allowedPaths = ['.']) {
  const normalizedTarget = normalizeMandateAllowedPath(relPath);
  if (!normalizedTarget || normalizedTarget === '.') return false;
  if (!Array.isArray(allowedPaths) || allowedPaths.length === 0) return false;
  const targetLower = normalizedTarget.toLowerCase();
  for (const rawScope of allowedPaths) {
    const scope = normalizeMandateAllowedPath(rawScope);
    if (!scope) continue;
    if (scope === '.') return true;
    const scopeLower = scope.toLowerCase();
    if (targetLower === scopeLower || targetLower.startsWith(`${scopeLower}/`)) return true;
  }
  return false;
}

export function intersectMandatePaths(requestedPaths = [], policyAllowedPaths = ['.']) {
  const policy = [];
  for (const entry of Array.isArray(policyAllowedPaths) ? policyAllowedPaths : []) {
    const cleaned = normalizeMandateAllowedPath(entry);
    if (cleaned && !policy.includes(cleaned)) policy.push(cleaned);
  }
  if (policy.length === 0) return [];
  if (!Array.isArray(requestedPaths) || requestedPaths.length === 0) return [...policy];
  const policyHasAll = policy.includes('.');
  const out = [];
  for (const entry of requestedPaths) {
    const req = normalizeMandateAllowedPath(entry);
    if (!req) continue;
    if (req === '.') return [...policy];
    if (policyHasAll) {
      if (!out.includes(req)) out.push(req);
      continue;
    }
    if (isPathAllowedByMandate(req, policy)) {
      if (!out.includes(req)) out.push(req);
    } else {
      const reqLower = req.toLowerCase();
      for (const pol of policy) {
        if (pol.toLowerCase().startsWith(`${reqLower}/`) && !out.includes(pol)) {
          out.push(pol);
        }
      }
    }
  }
  return out;
}

const normalizeStringList = (value, { fallback = [], allowEmpty = false, transform } = {}) => {
  if (value === undefined) return [...fallback];
  const rawList = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(',').map((item) => item.trim()) : []);
  const out = [];
  for (const entry of rawList) {
    const cleaned = transform ? transform(entry) : String(entry ?? '').trim();
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  }
  if (out.length === 0 && !allowEmpty) return [...fallback];
  return out;
};

const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
};

export function normalizeSuperagentConfig(raw = {}, base = createDefaultSuperagentConfig()) {
  const merged = { ...createDefaultSuperagentConfig(), ...base, ...(raw && typeof raw === 'object' ? raw : {}) };
  const isolationMode = merged.isolationMode === 'workspace_sandbox' ? 'workspace_sandbox' : 'git_worktree';
  const allowedCapabilities = normalizeStringList(merged.allowedCapabilities, {
    fallback: [...DEFAULT_SUPERAGENT_ALLOWED_CAPABILITIES],
    allowEmpty: true,
    transform: (item) => String(item ?? '').trim()
  });
  for (const cap of allowedCapabilities) {
    if (!SUPPORTED_SUPERAGENT_CAPABILITIES.includes(cap)) {
      throw new SuperagentStoreError('SUPERAGENT_CONFIG_INVALID', `Unsupported capability "${cap}"`);
    }
  }
  const allowedPaths = normalizeStringList(merged.allowedPaths, {
    fallback: ['.'],
    allowEmpty: false,
    transform: (item) => normalizeMandateAllowedPath(item)
  });
  const allowedCommands = normalizeStringList(merged.allowedCommands, {
    fallback: [...DEFAULT_SUPERAGENT_ALLOWED_COMMANDS],
    allowEmpty: true,
    transform: (item) => String(item ?? '').trim()
  }).filter((cmd) => /^[A-Za-z0-9._+-]{1,64}$/u.test(cmd));
  const allowedActors = normalizeStringList(merged.allowedActors, {
    fallback: [],
    allowEmpty: true
  });
  const blockedKeywords = normalizeStringList(merged.blockedKeywords, {
    fallback: [],
    allowEmpty: true
  });
  const routerEffort = ['auto', 'off', 'low', 'medium', 'high', 'max'].includes(String(merged.routerReasoningEffort ?? '').toLowerCase())
    ? String(merged.routerReasoningEffort).toLowerCase()
    : 'off';
  const workerEffort = ['auto', 'off', 'low', 'medium', 'high', 'max'].includes(String(merged.workerReasoningEffort ?? '').toLowerCase())
    ? String(merged.workerReasoningEffort).toLowerCase()
    : 'auto';

  const rawWechat = merged.wechatBridge && typeof merged.wechatBridge === 'object' ? merged.wechatBridge : {};
  const rawGithub = merged.githubBridge && typeof merged.githubBridge === 'object' ? merged.githubBridge : {};
  const githubRepos = normalizeStringList(rawGithub.repos, {
    fallback: [],
    allowEmpty: true,
    transform: (item) => {
      const cleaned = String(item ?? '').trim().replace(/^\/+|\/+$/gu, '');
      return /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u.test(cleaned) ? cleaned : '';
    }
  });

  return {
    schemaVersion: SUPERAGENT_SCHEMA_VERSION,
    enabled: merged.enabled !== false,
    routerModel: String(merged.routerModel ?? '').trim().slice(0, 160),
    routerReasoningEffort: routerEffort,
    workerModel: String(merged.workerModel ?? '').trim().slice(0, 160),
    workerReasoningEffort: workerEffort,
    maxConcurrentWorkers: clampInt(merged.maxConcurrentWorkers, 1, MAX_SUPERAGENT_CONCURRENT_WORKERS, 3),
    defaultWorkspacePath: String(merged.defaultWorkspacePath ?? '').trim(),
    isolationMode,
    allowedPaths: allowedPaths.length > 0 ? allowedPaths : ['.'],
    allowedCapabilities,
    allowedCommands,
    allowedActors,
    blockedKeywords,
    heartbeatTimeoutMs: clampInt(merged.heartbeatTimeoutMs, MIN_SUPERAGENT_HEARTBEAT_TIMEOUT_MS, MAX_SUPERAGENT_HEARTBEAT_TIMEOUT_MS, 90_000),
    maxWorkerDurationMs: clampInt(merged.maxWorkerDurationMs, MIN_SUPERAGENT_WORKER_DURATION_MS, MAX_SUPERAGENT_WORKER_DURATION_MS, 1_800_000),
    maxWatchdogStrikes: clampInt(merged.maxWatchdogStrikes, 0, 8, 2),
    maxRecoveryAttempts: clampInt(merged.maxRecoveryAttempts, 1, 8, 2),
    offlineRouterFallback: merged.offlineRouterFallback !== false,
    wechatBridge: {
      enabled: rawWechat.enabled !== false,
      autoReply: rawWechat.autoReply !== false
    },
    githubBridge: {
      enabled: rawGithub.enabled === true,
      connectorId: String(rawGithub.connectorId || 'github').trim().slice(0, 64) || 'github',
      repos: githubRepos,
      triggerMention: rawGithub.triggerMention === undefined ? '@dda' : String(rawGithub.triggerMention).trim().slice(0, 64),
      pollIssues: rawGithub.pollIssues !== false,
      pollComments: rawGithub.pollComments !== false,
      autoComment: rawGithub.autoComment !== false
    },
    updatedAtMs: Number.isFinite(Number(merged.updatedAtMs)) ? Number(merged.updatedAtMs) : 0
  };
}

export async function loadSuperagentConfig(configPath = defaultSuperagentConfigPath()) {
  if (!configPath) return createDefaultSuperagentConfig();
  const parsed = await readPersistentJsonFile(configPath, undefined);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return createDefaultSuperagentConfig();
  }
  return normalizeSuperagentConfig(parsed, createDefaultSuperagentConfig());
}

export async function saveSuperagentConfig(configPath = defaultSuperagentConfigPath(), patch = {}) {
  if (!configPath) throw new SuperagentStoreError('SUPERAGENT_CONFIG_PATH_REQUIRED');
  const current = await loadSuperagentConfig(configPath);
  const next = normalizeSuperagentConfig({ ...current, ...patch, updatedAtMs: Date.now() }, current);
  await persistJsonFile(configPath, next);
  return next;
}

const isSqliteBusyError = (error) => {
  const code = String(error?.errcode ?? error?.code ?? '');
  const message = String(error?.message ?? '');
  return code === '5' || code === '6' || /SQLITE_BUSY|SQLITE_LOCKED|database is locked/iu.test(message);
};

const sleepSyncMs = (ms) => {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch { /* ignore */ }
};

const rollbackQuietly = (db) => {
  try { db.exec('ROLLBACK'); } catch { /* ignore */ }
};

function ensureChannelSchemaMigrations(db) {
  const hasChannelMeta = db.prepare("SELECT name FROM pragma_table_info('sa_tickets') WHERE name = 'channel_meta_json'").get();
  if (!hasChannelMeta) {
    db.exec("ALTER TABLE sa_tickets ADD COLUMN channel_meta_json TEXT NOT NULL DEFAULT '';");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS sa_channel_cursors (
      cursor_key TEXT PRIMARY KEY,
      cursor_value TEXT NOT NULL DEFAULT '',
      seen_keys_json TEXT NOT NULL DEFAULT '[]',
      updated_at_ms INTEGER NOT NULL
    ) STRICT;
  `);
}

function initSchema(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version === SUPERAGENT_DATABASE_VERSION) {
    ensureChannelSchemaMigrations(db);
    return;
  }
  if (version > SUPERAGENT_DATABASE_VERSION) {
    throw new SuperagentStoreError('SUPERAGENT_DB_VERSION_UNSUPPORTED', `user_version=${version}`);
  }
  db.exec(`BEGIN IMMEDIATE;
    CREATE TABLE IF NOT EXISTS sa_triggers (
      trigger_id TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      thread_key TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sa_threads (
      thread_key TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      root_id TEXT NOT NULL,
      title TEXT NOT NULL,
      active_ticket_id TEXT NOT NULL DEFAULT '',
      message_count INTEGER NOT NULL DEFAULT 0,
      last_message_preview TEXT NOT NULL DEFAULT '',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sa_tickets (
      ticket_id TEXT PRIMARY KEY,
      thread_key TEXT NOT NULL,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      status TEXT NOT NULL,
      router_note TEXT NOT NULL DEFAULT '',
      mandate_json TEXT NOT NULL,
      mandate_digest TEXT NOT NULL,
      dda_thread_id TEXT NOT NULL DEFAULT '',
      active_assignment_id TEXT NOT NULL DEFAULT '',
      worktree_json TEXT NOT NULL DEFAULT '',
      result_summary TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      watchdog_strikes INTEGER NOT NULL DEFAULT 0,
      channel_meta_json TEXT NOT NULL DEFAULT '',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sa_subscriptions (
      ticket_id TEXT NOT NULL,
      thread_key TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (ticket_id, thread_key)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sa_decisions (
      decision_id TEXT PRIMARY KEY,
      trigger_id TEXT NOT NULL,
      thread_key TEXT NOT NULL,
      layer TEXT NOT NULL,
      action TEXT NOT NULL,
      source TEXT NOT NULL,
      ticket_id TEXT NOT NULL DEFAULT '',
      router_note TEXT NOT NULL DEFAULT '',
      reason_code TEXT NOT NULL DEFAULT '',
      created_at_ms INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sa_assignments (
      assignment_id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      status TEXT NOT NULL,
      pid INTEGER NOT NULL DEFAULT 0,
      dda_run_id TEXT NOT NULL DEFAULT '',
      dda_thread_id TEXT NOT NULL DEFAULT '',
      worktree_path TEXT NOT NULL DEFAULT '',
      worktree_branch TEXT NOT NULL DEFAULT '',
      tool_call_count INTEGER NOT NULL DEFAULT 0,
      write_count INTEGER NOT NULL DEFAULT 0,
      repeated_error_count INTEGER NOT NULL DEFAULT 0,
      last_progress_summary TEXT NOT NULL DEFAULT '',
      started_at_ms INTEGER NOT NULL,
      heartbeat_at_ms INTEGER NOT NULL,
      finished_at_ms INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT ''
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sa_effects (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      effect_key TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING',
      generation INTEGER NOT NULL DEFAULT 1,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      due_at_ms INTEGER NOT NULL,
      claimed_by TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS sa_watchdog_events (
      event_id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL,
      assignment_id TEXT NOT NULL,
      anomaly_kind TEXT NOT NULL,
      action_taken TEXT NOT NULL,
      detail TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_sa_triggers_thread ON sa_triggers (thread_key, created_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_sa_tickets_status ON sa_tickets (status, updated_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_sa_subscriptions_thread ON sa_subscriptions (thread_key, active);
    CREATE INDEX IF NOT EXISTS idx_sa_decisions_time ON sa_decisions (created_at_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_sa_assignments_status ON sa_assignments (status, heartbeat_at_ms ASC);
    CREATE INDEX IF NOT EXISTS idx_sa_effects_due ON sa_effects (status, due_at_ms ASC, seq ASC);
    CREATE INDEX IF NOT EXISTS idx_sa_watchdog_time ON sa_watchdog_events (created_at_ms DESC);

    CREATE TABLE IF NOT EXISTS sa_channel_cursors (
      cursor_key TEXT PRIMARY KEY,
      cursor_value TEXT NOT NULL DEFAULT '',
      seen_keys_json TEXT NOT NULL DEFAULT '[]',
      updated_at_ms INTEGER NOT NULL
    ) STRICT;

    PRAGMA user_version = ${SUPERAGENT_DATABASE_VERSION};
    COMMIT;`);
}

export function openSuperagentDb(dbPath = defaultSuperagentDbPath()) {
  if (typeof dbPath !== 'string' || !dbPath.trim()) {
    throw new SuperagentStoreError('SUPERAGENT_DB_PATH_REQUIRED');
  }
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout=30000; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON;');
    if (dbPath !== ':memory:') {
      const mode = String(db.prepare('PRAGMA journal_mode').get()?.journal_mode ?? '').toLowerCase();
      if (mode !== 'wal') db.exec('PRAGMA journal_mode=WAL;');
    }
    initSchema(db);
    return db;
  } catch (error) {
    try { db.close(); } catch { /* ignore */ }
    throw error;
  }
}

export function withSuperagentDb(dbPath, fn) {
  let attempt = 0;
  for (;;) {
    let db;
    try {
      db = openSuperagentDb(dbPath);
      return fn(db);
    } catch (error) {
      attempt += 1;
      if (attempt >= 5 || !isSqliteBusyError(error)) throw error;
      sleepSyncMs(25 * attempt);
    } finally {
      if (db) {
        try { db.close(); } catch { /* ignore */ }
      }
    }
  }
}

const mapThreadRow = (row) => (row ? {
  threadKey: row.thread_key,
  channel: row.channel,
  conversationId: row.conversation_id,
  rootId: row.root_id,
  title: row.title,
  activeTicketId: row.active_ticket_id,
  messageCount: row.message_count,
  lastMessagePreview: row.last_message_preview,
  createdAtMs: row.created_at_ms,
  updatedAtMs: row.updated_at_ms
} : null);

const safeParseJson = (raw, fallback) => {
  if (!raw || typeof raw !== 'string') return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
};

const mapTicketRow = (row) => {
  if (!row) return null;
  const mandate = verifyMandateIntegrity(row.mandate_json, row.mandate_digest);
  return {
    ticketId: row.ticket_id,
    threadKey: row.thread_key,
    title: row.title,
    prompt: row.prompt,
    status: row.status,
    routerNote: row.router_note,
    mandate,
    mandateDigest: row.mandate_digest,
    ddaThreadId: row.dda_thread_id,
    activeAssignmentId: row.active_assignment_id,
    worktree: row.worktree_json ? safeParseJson(row.worktree_json, null) : null,
    resultSummary: row.result_summary,
    lastError: row.last_error,
    watchdogStrikes: row.watchdog_strikes,
    channelMeta: row.channel_meta_json ? safeParseJson(row.channel_meta_json, null) : null,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms
  };
};

const mapDecisionRow = (row) => (row ? {
  decisionId: row.decision_id,
  triggerId: row.trigger_id,
  threadKey: row.thread_key,
  layer: row.layer,
  action: row.action,
  source: row.source,
  ticketId: row.ticket_id,
  routerNote: row.router_note,
  reasonCode: row.reason_code,
  createdAtMs: row.created_at_ms
} : null);

const mapAssignmentRow = (row) => (row ? {
  assignmentId: row.assignment_id,
  ticketId: row.ticket_id,
  status: row.status,
  pid: row.pid,
  ddaRunId: row.dda_run_id,
  ddaThreadId: row.dda_thread_id,
  worktreePath: row.worktree_path,
  worktreeBranch: row.worktree_branch,
  toolCallCount: row.tool_call_count,
  writeCount: row.write_count,
  repeatedErrorCount: row.repeated_error_count,
  lastProgressSummary: row.last_progress_summary,
  startedAtMs: row.started_at_ms,
  heartbeatAtMs: row.heartbeat_at_ms,
  finishedAtMs: row.finished_at_ms,
  lastError: row.last_error
} : null);

const mapEffectRow = (row) => (row ? {
  seq: row.seq,
  effectKey: row.effect_key,
  kind: row.kind,
  payloadJson: row.payload_json,
  payload: safeParseJson(row.payload_json, {}),
  status: row.status,
  generation: row.generation,
  attempts: row.attempts,
  maxAttempts: row.max_attempts,
  dueAtMs: row.due_at_ms,
  claimedBy: row.claimed_by,
  lastError: row.last_error,
  createdAtMs: row.created_at_ms,
  updatedAtMs: row.updated_at_ms
} : null);

const mapWatchdogRow = (row) => (row ? {
  eventId: row.event_id,
  ticketId: row.ticket_id,
  assignmentId: row.assignment_id,
  anomalyKind: row.anomaly_kind,
  actionTaken: row.action_taken,
  detail: row.detail,
  createdAtMs: row.created_at_ms
} : null);

const mapSubscriptionRow = (row) => (row ? {
  ticketId: row.ticket_id,
  threadKey: row.thread_key,
  active: row.active === 1,
  createdAtMs: row.created_at_ms,
  updatedAtMs: row.updated_at_ms
} : null);

const enqueueEffectInTx = (db, { effectKey, kind, payload, maxAttempts = 3, dueAtMs = Date.now(), nowMs = Date.now() }) => {
  const key = effectKey || `${kind}:${randomUUID()}`;
  const payloadJson = JSON.stringify(payload ?? {});
  db.prepare(`
    INSERT INTO sa_effects (
      effect_key, kind, payload_json, status, generation, attempts, max_attempts, due_at_ms, claimed_by, last_error, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, 'PENDING', 1, 0, ?, ?, '', '', ?, ?)
    ON CONFLICT(effect_key) DO NOTHING
  `).run(key, kind, payloadJson, maxAttempts, dueAtMs, nowMs, nowMs);
  return mapEffectRow(db.prepare('SELECT * FROM sa_effects WHERE effect_key = ?').get(key));
};

export function findActiveSubscriptionForThread(dbPath, threadKey) {
  return withSuperagentDb(dbPath, (db) => {
    const row = db.prepare(`
      SELECT t.*
      FROM sa_subscriptions s
      JOIN sa_tickets t ON t.ticket_id = s.ticket_id
      WHERE s.thread_key = ? AND s.active = 1
      ORDER BY s.updated_at_ms DESC
      LIMIT 1
    `).get(threadKey);
    if (!row) return null;
    if (!SUBSCRIBABLE_TICKET_STATUSES.has(row.status)) return null;
    return mapTicketRow(row);
  });
}

export function getSuperagentTicket(dbPath, ticketId) {
  return withSuperagentDb(dbPath, (db) => {
    const row = db.prepare('SELECT * FROM sa_tickets WHERE ticket_id = ?').get(ticketId);
    return mapTicketRow(row);
  });
}

export function listOpenSuperagentTickets(dbPath, limit = 20) {
  return withSuperagentDb(dbPath, (db) => {
    const rows = db.prepare(`
      SELECT * FROM sa_tickets
      WHERE status IN ('OPEN', 'RUNNING', 'BLOCKED', 'READY_FOR_REVIEW')
      ORDER BY updated_at_ms DESC
      LIMIT ?
    `).all(Math.max(1, Math.min(200, limit)));
    return rows.map(mapTicketRow);
  });
}

export function recordTriggerAndRouteTx(dbPath, {
  trigger,
  thread,
  decision,
  newTicket,
  subscription,
  effects = [],
  nowMs = Date.now(),
  simulateFailureAfterTrigger = false
}) {
  return withSuperagentDb(dbPath, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(`
        INSERT INTO sa_triggers (trigger_id, channel, conversation_id, thread_key, actor_id, text, created_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        trigger.triggerId,
        trigger.channel,
        trigger.conversationId,
        trigger.threadKey,
        trigger.actorId,
        trigger.text,
        nowMs
      );

      if (simulateFailureAfterTrigger) {
        throw new SuperagentStoreError('SIMULATED_TX_ABORT', 'Injected rollback test');
      }

      const existingThread = db.prepare('SELECT * FROM sa_threads WHERE thread_key = ?').get(trigger.threadKey);
      const preview = String(trigger.text ?? '').replace(/\s+/gu, ' ').trim().slice(0, 120);
      const activeTicketId = subscription?.ticketId
        ?? newTicket?.ticketId
        ?? existingThread?.active_ticket_id
        ?? '';
      const threadTitle = thread?.title
        || existingThread?.title
        || newTicket?.title
        || preview.slice(0, 64)
        || trigger.threadKey;

      if (existingThread) {
        db.prepare(`
          UPDATE sa_threads
          SET title = ?, active_ticket_id = ?, message_count = message_count + 1, last_message_preview = ?, updated_at_ms = ?
          WHERE thread_key = ?
        `).run(threadTitle, activeTicketId, preview, nowMs, trigger.threadKey);
      } else {
        db.prepare(`
          INSERT INTO sa_threads (thread_key, channel, conversation_id, root_id, title, active_ticket_id, message_count, last_message_preview, created_at_ms, updated_at_ms)
          VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        `).run(
          trigger.threadKey,
          trigger.channel,
          trigger.conversationId,
          thread?.rootId || trigger.threadKey.split(':').slice(2).join(':') || 'root',
          threadTitle,
          activeTicketId,
          preview,
          nowMs,
          nowMs
        );
      }

      let createdTicket = null;
      if (newTicket) {
        const mandateJson = JSON.stringify(newTicket.mandate);
        const mandateDigest = computeMandateDigest(newTicket.mandate);
        const channelMetaJson = newTicket.channelMeta ? JSON.stringify(newTicket.channelMeta) : '';
        db.prepare(`
          INSERT INTO sa_tickets (
            ticket_id, thread_key, title, prompt, status, router_note,
            mandate_json, mandate_digest, dda_thread_id, active_assignment_id,
            worktree_json, result_summary, last_error, watchdog_strikes, channel_meta_json, created_at_ms, updated_at_ms
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', '', '', '', '', 0, ?, ?, ?)
        `).run(
          newTicket.ticketId,
          trigger.threadKey,
          newTicket.title,
          newTicket.prompt,
          newTicket.status || 'OPEN',
          String(newTicket.routerNote ?? '').slice(0, MAX_SUPERAGENT_ROUTER_NOTE_CHARS),
          mandateJson,
          mandateDigest,
          channelMetaJson,
          nowMs,
          nowMs
        );
        createdTicket = mapTicketRow(db.prepare('SELECT * FROM sa_tickets WHERE ticket_id = ?').get(newTicket.ticketId));
      } else if (subscription?.ticketId && subscription.channelMeta) {
        db.prepare(`
          UPDATE sa_tickets SET channel_meta_json = ?, updated_at_ms = ? WHERE ticket_id = ?
        `).run(JSON.stringify(subscription.channelMeta), nowMs, subscription.ticketId);
      }

      if (subscription?.ticketId) {
        const subThreadKey = subscription.threadKey || trigger.threadKey;
        db.prepare(`
          INSERT INTO sa_subscriptions (ticket_id, thread_key, active, created_at_ms, updated_at_ms)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(ticket_id, thread_key) DO UPDATE SET active = excluded.active, updated_at_ms = excluded.updated_at_ms
        `).run(subscription.ticketId, subThreadKey, subscription.active === false ? 0 : 1, nowMs, nowMs);
      }

      const decisionId = decision.decisionId || `dec-${randomUUID().slice(0, 12)}`;
      db.prepare(`
        INSERT INTO sa_decisions (decision_id, trigger_id, thread_key, layer, action, source, ticket_id, router_note, reason_code, created_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        decisionId,
        trigger.triggerId,
        trigger.threadKey,
        decision.layer,
        decision.action,
        decision.source || 'rule',
        decision.ticketId || createdTicket?.ticketId || '',
        String(decision.routerNote ?? '').slice(0, MAX_SUPERAGENT_ROUTER_NOTE_CHARS),
        decision.reasonCode || '',
        nowMs
      );

      const enqueuedEffects = [];
      for (const effect of effects) {
        enqueuedEffects.push(enqueueEffectInTx(db, { ...effect, nowMs }));
      }

      const savedThread = mapThreadRow(db.prepare('SELECT * FROM sa_threads WHERE thread_key = ?').get(trigger.threadKey));
      const savedDecision = mapDecisionRow(db.prepare('SELECT * FROM sa_decisions WHERE decision_id = ?').get(decisionId));

      db.exec('COMMIT');
      return {
        thread: savedThread,
        decision: savedDecision,
        ticket: createdTicket,
        effects: enqueuedEffects
      };
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  });
}

export function enqueueSuperagentEffect(dbPath, effect) {
  return withSuperagentDb(dbPath, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = enqueueEffectInTx(db, effect);
      db.exec('COMMIT');
      return row;
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  });
}

export function claimDueEffects(dbPath, { workerOwner = 'engine', limit = 4, kinds, nowMs = Date.now() } = {}) {
  return withSuperagentDb(dbPath, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const maxRows = Math.max(1, Math.min(32, limit));
      const rows = Array.isArray(kinds) && kinds.length > 0
        ? db.prepare(`
            SELECT * FROM sa_effects
            WHERE status = 'PENDING' AND due_at_ms <= ? AND kind IN (${kinds.map(() => '?').join(',')})
            ORDER BY due_at_ms ASC, seq ASC
            LIMIT ?
          `).all(nowMs, ...kinds, maxRows)
        : db.prepare(`
            SELECT * FROM sa_effects
            WHERE status = 'PENDING' AND due_at_ms <= ?
            ORDER BY due_at_ms ASC, seq ASC
            LIMIT ?
          `).all(nowMs, maxRows);

      const claimed = [];
      for (const row of rows) {
        const res = db.prepare(`
          UPDATE sa_effects
          SET status = 'CLAIMED', attempts = attempts + 1, claimed_by = ?, updated_at_ms = ?
          WHERE seq = ? AND status = 'PENDING'
        `).run(workerOwner, nowMs, row.seq);
        if (res.changes === 1) {
          claimed.push(mapEffectRow(db.prepare('SELECT * FROM sa_effects WHERE seq = ?').get(row.seq)));
        }
      }
      db.exec('COMMIT');
      return claimed;
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  });
}

export function completeEffect(dbPath, { seq, status = 'DONE', error = '', retryDelayMs = 0, nowMs = Date.now() }) {
  return withSuperagentDb(dbPath, (db) => {
    const row = db.prepare('SELECT * FROM sa_effects WHERE seq = ?').get(seq);
    if (!row) return null;
    let nextStatus = status;
    let nextDue = row.due_at_ms;
    if (status === 'RETRY' && row.attempts < row.max_attempts) {
      nextStatus = 'PENDING';
      nextDue = nowMs + Math.max(0, retryDelayMs);
    } else if (status === 'RETRY') {
      nextStatus = 'FAILED';
    }
    db.prepare(`
      UPDATE sa_effects
      SET status = ?, due_at_ms = ?, last_error = ?, updated_at_ms = ?
      WHERE seq = ?
    `).run(nextStatus, nextDue, String(error ?? '').slice(0, 600), nowMs, seq);
    return mapEffectRow(db.prepare('SELECT * FROM sa_effects WHERE seq = ?').get(seq));
  });
}

export function getEffectsBySeqs(dbPath, seqs = []) {
  const cleanSeqs = [...new Set(
    (Array.isArray(seqs) ? seqs : [])
      .map((value) => Number(value))
      .filter((num) => Number.isInteger(num) && num > 0)
  )];
  if (cleanSeqs.length === 0) return [];
  return withSuperagentDb(dbPath, (db) => {
    const placeholders = cleanSeqs.map(() => '?').join(',');
    const rows = db.prepare(`SELECT * FROM sa_effects WHERE seq IN (${placeholders}) ORDER BY seq ASC`).all(...cleanSeqs);
    return rows.map(mapEffectRow);
  });
}

export function reassignClaimedEffectsOwner(dbPath, { seqs = [], workerOwner, nowMs = Date.now() } = {}) {
  const cleanSeqs = [...new Set(
    (Array.isArray(seqs) ? seqs : [])
      .map((value) => Number(value))
      .filter((num) => Number.isInteger(num) && num > 0)
  )];
  if (cleanSeqs.length === 0 || !workerOwner) return 0;
  return withSuperagentDb(dbPath, (db) => {
    const placeholders = cleanSeqs.map(() => '?').join(',');
    const res = db.prepare(`
      UPDATE sa_effects
      SET claimed_by = ?, updated_at_ms = ?
      WHERE seq IN (${placeholders}) AND status = 'CLAIMED'
    `).run(String(workerOwner), nowMs, ...cleanSeqs);
    return Number(res.changes ?? 0);
  });
}

export function getAssignment(dbPath, assignmentId) {
  if (!assignmentId) return null;
  return withSuperagentDb(dbPath, (db) => {
    const row = db.prepare('SELECT * FROM sa_assignments WHERE assignment_id = ?').get(String(assignmentId));
    return mapAssignmentRow(row);
  });
}

const isEffectOwnerAlive = (claimedBy, processAliveFn) => {
  const match = String(claimedBy ?? '').match(/^engine-(\d+)$/u);
  if (!match?.[1]) return { hasPid: false, alive: false };
  const ownerPid = Number(match[1]);
  if (!Number.isInteger(ownerPid) || ownerPid <= 0) return { hasPid: false, alive: false };
  const alive = typeof processAliveFn === 'function' ? Boolean(processAliveFn(ownerPid)) : true;
  return { hasPid: true, alive };
};

export function reconcileStaleClaimedEffects(dbPath, { processAliveFn, staleAfterMs = 5_000, nowMs = Date.now() } = {}) {
  return withSuperagentDb(dbPath, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const openEffects = db.prepare(`SELECT * FROM sa_effects WHERE status IN ('PENDING', 'CLAIMED') ORDER BY seq ASC`).all();
      const parsedEffects = openEffects.map((row) => ({
        row,
        payload: safeParseJson(row.payload_json, {}),
        owner: row.status === 'CLAIMED' ? isEffectOwnerAlive(row.claimed_by, processAliveFn) : { hasPid: false, alive: false }
      }));

      let reconciledCount = 0;
      let requeuedCount = 0;
      let supersededCount = 0;

      for (const entry of parsedEffects) {
        const { row, payload, owner } = entry;
        if (row.status !== 'CLAIMED') continue;
        if (owner.hasPid) {
          if (owner.alive) continue;
        } else if ((nowMs - Number(row.updated_at_ms || 0)) <= staleAfterMs) {
          continue;
        }

        const ticketId = String(payload?.ticketId || '');
        if (!ticketId) {
          db.prepare(`UPDATE sa_effects SET status = 'DONE', last_error = 'STALE_CLAIM_NO_TICKET', updated_at_ms = ? WHERE seq = ?`).run(nowMs, row.seq);
          reconciledCount += 1;
          supersededCount += 1;
          continue;
        }

        const ticket = db.prepare('SELECT status FROM sa_tickets WHERE ticket_id = ?').get(ticketId);
        const hasRunning = Boolean(db.prepare(`SELECT 1 FROM sa_assignments WHERE ticket_id = ? AND status = 'RUNNING' LIMIT 1`).get(ticketId));
        const hasNewerEffect = parsedEffects.some((other) => (
          other.row.seq > row.seq
          && String(other.payload?.ticketId || '') === ticketId
          && (other.row.status === 'PENDING' || (other.row.status === 'CLAIMED' && other.owner.hasPid && other.owner.alive))
        ));

        if (!ticket || ['COMPLETED', 'STOPPED', 'FAILED', 'READY_FOR_REVIEW', 'BLOCKED'].includes(ticket.status) || hasRunning || hasNewerEffect) {
          db.prepare(`UPDATE sa_effects SET status = 'DONE', last_error = 'STALE_CLAIM_SUPERSEDED', updated_at_ms = ? WHERE seq = ?`).run(nowMs, row.seq);
          reconciledCount += 1;
          supersededCount += 1;
        } else if (row.attempts < row.max_attempts) {
          db.prepare(`UPDATE sa_effects SET status = 'PENDING', claimed_by = '', last_error = 'STALE_CLAIM_REQUEUED', updated_at_ms = ? WHERE seq = ?`).run(nowMs, row.seq);
          reconciledCount += 1;
          requeuedCount += 1;
        } else {
          db.prepare(`UPDATE sa_effects SET status = 'FAILED', last_error = 'STALE_CLAIM_MAX_ATTEMPTS', updated_at_ms = ? WHERE seq = ?`).run(nowMs, row.seq);
          reconciledCount += 1;
        }
      }

      db.exec('COMMIT');
      return { reconciledCount, requeuedCount, supersededCount };
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  });
}

export function createAssignment(dbPath, {
  assignmentId = `asgn-${randomUUID().slice(0, 12)}`,
  ticketId,
  pid = 0,
  ddaThreadId = '',
  worktreePath = '',
  worktreeBranch = '',
  routerNote,
  nowMs = Date.now()
}) {
  return withSuperagentDb(dbPath, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const ticket = db.prepare('SELECT * FROM sa_tickets WHERE ticket_id = ?').get(ticketId);
      if (!ticket) throw new SuperagentStoreError('TICKET_NOT_FOUND', ticketId);
      verifyMandateIntegrity(ticket.mandate_json, ticket.mandate_digest);

      const strikes = Number(ticket.watchdog_strikes || 0);
      const nextRouterNote = (routerNote !== undefined
        ? String(routerNote)
        : (strikes > 0
          ? `Watchdog 恢复重跑中（第 ${strikes} 次）：${ticket.title}`
          : `隔离 Worker 执行中：${ticket.title}`)
      ).slice(0, MAX_SUPERAGENT_ROUTER_NOTE_CHARS);

      db.prepare(`
        INSERT INTO sa_assignments (
          assignment_id, ticket_id, status, pid, dda_run_id, dda_thread_id,
          worktree_path, worktree_branch, tool_call_count, write_count, repeated_error_count,
          last_progress_summary, started_at_ms, heartbeat_at_ms, finished_at_ms, last_error
        ) VALUES (?, ?, 'RUNNING', ?, '', ?, ?, ?, 0, 0, 0, 'Worker 已启动', ?, ?, 0, '')
      `).run(assignmentId, ticketId, pid, ddaThreadId, worktreePath, worktreeBranch, nowMs, nowMs);

      db.prepare(`
        UPDATE sa_tickets
        SET status = 'RUNNING',
            router_note = ?,
            last_error = '',
            active_assignment_id = ?,
            dda_thread_id = CASE WHEN ? != '' THEN ? ELSE dda_thread_id END,
            updated_at_ms = ?
        WHERE ticket_id = ?
      `).run(nextRouterNote, assignmentId, ddaThreadId, ddaThreadId, nowMs, ticketId);

      const saved = mapAssignmentRow(db.prepare('SELECT * FROM sa_assignments WHERE assignment_id = ?').get(assignmentId));
      db.exec('COMMIT');
      return saved;
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  });
}

export function updateAssignmentHeartbeat(dbPath, {
  assignmentId,
  pid,
  ddaRunId,
  ddaThreadId,
  worktreePath,
  worktreeBranch,
  toolCallCount,
  writeCount,
  repeatedErrorCount,
  lastProgressSummary,
  nowMs = Date.now()
}) {
  return withSuperagentDb(dbPath, (db) => {
    const existing = db.prepare('SELECT * FROM sa_assignments WHERE assignment_id = ?').get(assignmentId);
    if (!existing || existing.status !== 'RUNNING') return null;
    db.prepare(`
      UPDATE sa_assignments
      SET pid = ?,
          dda_run_id = ?,
          dda_thread_id = ?,
          worktree_path = ?,
          worktree_branch = ?,
          tool_call_count = ?,
          write_count = ?,
          repeated_error_count = ?,
          last_progress_summary = ?,
          heartbeat_at_ms = ?
      WHERE assignment_id = ?
    `).run(
      Number.isInteger(pid) ? pid : existing.pid,
      ddaRunId !== undefined ? String(ddaRunId) : existing.dda_run_id,
      ddaThreadId !== undefined ? String(ddaThreadId) : existing.dda_thread_id,
      worktreePath !== undefined ? String(worktreePath) : existing.worktree_path,
      worktreeBranch !== undefined ? String(worktreeBranch) : existing.worktree_branch,
      Number.isFinite(toolCallCount) ? Math.max(0, Math.floor(toolCallCount)) : existing.tool_call_count,
      Number.isFinite(writeCount) ? Math.max(0, Math.floor(writeCount)) : existing.write_count,
      Number.isFinite(repeatedErrorCount) ? Math.max(0, Math.floor(repeatedErrorCount)) : existing.repeated_error_count,
      lastProgressSummary !== undefined ? String(lastProgressSummary).slice(0, 240) : existing.last_progress_summary,
      nowMs,
      assignmentId
    );
    return mapAssignmentRow(db.prepare('SELECT * FROM sa_assignments WHERE assignment_id = ?').get(assignmentId));
  });
}

export function completeAssignment(dbPath, {
  assignmentId,
  status = 'SUCCEEDED',
  lastError = '',
  lastProgressSummary,
  ddaThreadId,
  ddaRunId,
  nowMs = Date.now()
}) {
  return withSuperagentDb(dbPath, (db) => {
    const existing = db.prepare('SELECT * FROM sa_assignments WHERE assignment_id = ?').get(assignmentId);
    if (!existing) return null;
    db.prepare(`
      UPDATE sa_assignments
      SET status = ?,
          dda_thread_id = ?,
          dda_run_id = ?,
          last_progress_summary = ?,
          last_error = ?,
          finished_at_ms = ?,
          heartbeat_at_ms = ?
      WHERE assignment_id = ?
    `).run(
      status,
      ddaThreadId !== undefined ? String(ddaThreadId) : existing.dda_thread_id,
      ddaRunId !== undefined ? String(ddaRunId) : existing.dda_run_id,
      lastProgressSummary !== undefined ? String(lastProgressSummary).slice(0, 240) : existing.last_progress_summary,
      String(lastError ?? '').slice(0, 600),
      nowMs,
      nowMs,
      assignmentId
    );
    return mapAssignmentRow(db.prepare('SELECT * FROM sa_assignments WHERE assignment_id = ?').get(assignmentId));
  });
}

export function settleWorkerAssignmentTx(dbPath, {
  assignmentId,
  ticketId,
  assignmentStatus = 'SUCCEEDED',
  assignmentError = '',
  assignmentProgressSummary,
  ddaThreadId,
  ddaRunId,
  ticketStatus,
  worktree,
  resultSummary,
  ticketError,
  routerNote,
  nowMs = Date.now()
}) {
  return withSuperagentDb(dbPath, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const existingTicket = db.prepare('SELECT * FROM sa_tickets WHERE ticket_id = ?').get(ticketId);
      if (!existingTicket) throw new SuperagentStoreError('TICKET_NOT_FOUND', ticketId);
      verifyMandateIntegrity(existingTicket.mandate_json, existingTicket.mandate_digest);

      const existingAsgn = assignmentId
        ? db.prepare('SELECT * FROM sa_assignments WHERE assignment_id = ?').get(assignmentId)
        : null;
      if (!existingAsgn || existingAsgn.status !== 'RUNNING') {
        db.exec('COMMIT');
        return {
          settled: false,
          reason: 'ASSIGNMENT_NOT_RUNNING',
          ticket: mapTicketRow(existingTicket),
          assignment: mapAssignmentRow(existingAsgn)
        };
      }

      const superseded =
        ['COMPLETED', 'STOPPED'].includes(existingTicket.status)
        || (existingTicket.active_assignment_id !== '' && existingTicket.active_assignment_id !== assignmentId)
        || (existingTicket.status === 'READY_FOR_REVIEW' && existingTicket.active_assignment_id !== assignmentId);
      if (superseded) {
        db.prepare(`
          UPDATE sa_assignments
          SET status = 'STOPPED',
              last_progress_summary = '工单状态已变更或已被新 Worker 接管',
              finished_at_ms = ?,
              heartbeat_at_ms = ?
          WHERE assignment_id = ? AND status = 'RUNNING'
        `).run(nowMs, nowMs, assignmentId);
        const stoppedAsgn = mapAssignmentRow(db.prepare('SELECT * FROM sa_assignments WHERE assignment_id = ?').get(assignmentId));
        db.exec('COMMIT');
        return {
          settled: false,
          reason: 'TICKET_SUPERSEDED',
          ticket: mapTicketRow(existingTicket),
          assignment: stoppedAsgn
        };
      }

      const resolvedThreadId = String(ddaThreadId || existingAsgn.dda_thread_id || existingTicket.dda_thread_id || '');
      const resolvedRunId = ddaRunId !== undefined ? String(ddaRunId) : existingAsgn.dda_run_id;
      db.prepare(`
        UPDATE sa_assignments
        SET status = ?,
            dda_thread_id = ?,
            dda_run_id = ?,
            last_progress_summary = ?,
            last_error = ?,
            finished_at_ms = ?,
            heartbeat_at_ms = ?
        WHERE assignment_id = ? AND status = 'RUNNING'
      `).run(
        assignmentStatus,
        resolvedThreadId,
        resolvedRunId,
        assignmentProgressSummary !== undefined ? String(assignmentProgressSummary).slice(0, 240) : existingAsgn.last_progress_summary,
        String(assignmentError ?? '').slice(0, 600),
        nowMs,
        nowMs,
        assignmentId
      );

      const nextStatus = ticketStatus && TICKET_STATUSES.includes(ticketStatus) ? ticketStatus : existingTicket.status;
      const nextRouterNote = routerNote !== undefined
        ? String(routerNote).slice(0, MAX_SUPERAGENT_ROUTER_NOTE_CHARS)
        : existingTicket.router_note;
      const nextWorktreeJson = worktree !== undefined
        ? (worktree ? JSON.stringify(worktree) : '')
        : existingTicket.worktree_json;
      const nextResult = resultSummary !== undefined ? String(resultSummary).slice(0, 4000) : existingTicket.result_summary;
      const nextError = ticketError !== undefined ? String(ticketError).slice(0, 1000) : existingTicket.last_error;

      db.prepare(`
        UPDATE sa_tickets
        SET status = ?,
            router_note = ?,
            dda_thread_id = ?,
            active_assignment_id = '',
            worktree_json = ?,
            result_summary = ?,
            last_error = ?,
            updated_at_ms = ?
        WHERE ticket_id = ?
      `).run(
        nextStatus,
        nextRouterNote,
        resolvedThreadId,
        nextWorktreeJson,
        nextResult,
        nextError,
        nowMs,
        ticketId
      );

      if (['COMPLETED', 'STOPPED', 'FAILED'].includes(nextStatus)) {
        db.prepare(`UPDATE sa_subscriptions SET active = 0, updated_at_ms = ? WHERE ticket_id = ?`).run(nowMs, ticketId);
      }

      const savedTicket = mapTicketRow(db.prepare('SELECT * FROM sa_tickets WHERE ticket_id = ?').get(ticketId));
      const savedAsgn = mapAssignmentRow(db.prepare('SELECT * FROM sa_assignments WHERE assignment_id = ?').get(assignmentId));
      db.exec('COMMIT');
      return {
        settled: true,
        reason: 'SETTLED',
        ticket: savedTicket,
        assignment: savedAsgn
      };
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  });
}

export function listRunningAssignments(dbPath) {
  return withSuperagentDb(dbPath, (db) => {
    const rows = db.prepare(`SELECT * FROM sa_assignments WHERE status = 'RUNNING' ORDER BY started_at_ms ASC`).all();
    return rows.map(mapAssignmentRow);
  });
}

export function countRunningAssignments(dbPath) {
  return withSuperagentDb(dbPath, (db) => {
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM sa_assignments WHERE status = 'RUNNING'`).get();
    return Number(row?.cnt ?? 0);
  });
}

export function updateTicketLifecycle(dbPath, ticketId, {
  status,
  routerNote,
  ddaThreadId,
  worktree,
  resultSummary,
  lastError,
  deactivateSubscription,
  clearActiveAssignment,
  incrementWatchdogStrikes = false,
  nowMs = Date.now()
}) {
  return withSuperagentDb(dbPath, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const existing = db.prepare('SELECT * FROM sa_tickets WHERE ticket_id = ?').get(ticketId);
      if (!existing) throw new SuperagentStoreError('TICKET_NOT_FOUND', ticketId);
      // Enforce immutable mandate check on every lifecycle transition.
      verifyMandateIntegrity(existing.mandate_json, existing.mandate_digest);

      const nextStatus = status && TICKET_STATUSES.includes(status) ? status : existing.status;
      const nextRouterNote = routerNote !== undefined
        ? String(routerNote).slice(0, MAX_SUPERAGENT_ROUTER_NOTE_CHARS)
        : existing.router_note;
      const nextDdaThreadId = ddaThreadId !== undefined ? String(ddaThreadId) : existing.dda_thread_id;
      const nextWorktreeJson = worktree !== undefined
        ? (worktree ? JSON.stringify(worktree) : '')
        : existing.worktree_json;
      const nextResult = resultSummary !== undefined ? String(resultSummary).slice(0, 4000) : existing.result_summary;
      const nextError = lastError !== undefined ? String(lastError).slice(0, 1000) : existing.last_error;
      const nextActiveAssignment = clearActiveAssignment ? '' : existing.active_assignment_id;
      const nextStrikes = incrementWatchdogStrikes ? existing.watchdog_strikes + 1 : existing.watchdog_strikes;

      db.prepare(`
        UPDATE sa_tickets
        SET status = ?,
            router_note = ?,
            dda_thread_id = ?,
            active_assignment_id = ?,
            worktree_json = ?,
            result_summary = ?,
            last_error = ?,
            watchdog_strikes = ?,
            updated_at_ms = ?
        WHERE ticket_id = ?
      `).run(
        nextStatus,
        nextRouterNote,
        nextDdaThreadId,
        nextActiveAssignment,
        nextWorktreeJson,
        nextResult,
        nextError,
        nextStrikes,
        nowMs,
        ticketId
      );

      if (deactivateSubscription || ['COMPLETED', 'STOPPED', 'FAILED'].includes(nextStatus)) {
        db.prepare(`UPDATE sa_subscriptions SET active = 0, updated_at_ms = ? WHERE ticket_id = ?`).run(nowMs, ticketId);
      }

      const saved = mapTicketRow(db.prepare('SELECT * FROM sa_tickets WHERE ticket_id = ?').get(ticketId));
      db.exec('COMMIT');
      return saved;
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  });
}

export function recordWatchdogInterventionTx(dbPath, {
  eventId = `wd-${randomUUID().slice(0, 12)}`,
  ticketId,
  assignmentId,
  anomalyKind,
  actionTaken,
  detail,
  nextTicketStatus,
  shouldRecover = false,
  nowMs = Date.now()
}) {
  return withSuperagentDb(dbPath, (db) => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const ticket = db.prepare('SELECT * FROM sa_tickets WHERE ticket_id = ?').get(ticketId);
      if (!ticket) throw new SuperagentStoreError('TICKET_NOT_FOUND', ticketId);
      verifyMandateIntegrity(ticket.mandate_json, ticket.mandate_digest);

      const asgn = db.prepare('SELECT status, dda_thread_id FROM sa_assignments WHERE assignment_id = ?').get(assignmentId);
      if (!asgn || asgn.status !== 'RUNNING' || ['COMPLETED', 'READY_FOR_REVIEW', 'STOPPED'].includes(ticket.status)) {
        db.exec('COMMIT');
        return null;
      }

      db.prepare(`
        INSERT INTO sa_watchdog_events (event_id, ticket_id, assignment_id, anomaly_kind, action_taken, detail, created_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(eventId, ticketId, assignmentId, anomalyKind, actionTaken, String(detail ?? '').slice(0, 600), nowMs);

      db.prepare(`
        UPDATE sa_assignments
        SET status = 'INTERVENED', finished_at_ms = ?, last_error = ?, last_progress_summary = ?
        WHERE assignment_id = ? AND status = 'RUNNING'
      `).run(nowMs, String(detail ?? '').slice(0, 600), `Watchdog: ${actionTaken}`, assignmentId);

      const strikes = ticket.watchdog_strikes + 1;
      db.prepare(`
        UPDATE sa_tickets
        SET status = ?,
            active_assignment_id = '',
            dda_thread_id = CASE WHEN dda_thread_id != '' THEN dda_thread_id ELSE ? END,
            watchdog_strikes = ?,
            last_error = ?,
            router_note = ?,
            updated_at_ms = ?
        WHERE ticket_id = ?
      `).run(
        nextTicketStatus,
        String(asgn.dda_thread_id || ''),
        strikes,
        String(detail ?? '').slice(0, 1000),
        `Watchdog [${anomalyKind}]: ${actionTaken}`.slice(0, MAX_SUPERAGENT_ROUTER_NOTE_CHARS),
        nowMs,
        ticketId
      );

      if (['COMPLETED', 'STOPPED', 'FAILED'].includes(nextTicketStatus)) {
        db.prepare(`UPDATE sa_subscriptions SET active = 0, updated_at_ms = ? WHERE ticket_id = ?`).run(nowMs, ticketId);
      }

      if (shouldRecover) {
        enqueueEffectInTx(db, {
          effectKey: `watchdog-recover:${ticketId}:${strikes}`,
          kind: 'SPAWN_WORKER',
          payload: {
            ticketId,
            threadKey: ticket.thread_key,
            prompt: ticket.prompt,
            recoveredFromAssignmentId: assignmentId,
            anomalyKind
          },
          dueAtMs: nowMs,
          nowMs
        });
      } else {
        enqueueEffectInTx(db, {
          effectKey: `watchdog-notice:${eventId}`,
          kind: 'EMIT_ROUTER_NOTICE',
          payload: {
            ticketId,
            anomalyKind,
            actionTaken,
            detail
          },
          dueAtMs: nowMs,
          nowMs
        });
      }

      const event = mapWatchdogRow(db.prepare('SELECT * FROM sa_watchdog_events WHERE event_id = ?').get(eventId));
      db.exec('COMMIT');
      return event;
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  });
}

export function querySuperagentSnapshot(dbPath, { ticketStatus, threadKey, limit = 50 } = {}) {
  return withSuperagentDb(dbPath, (db) => {
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
    const statusRows = db.prepare(`SELECT status, COUNT(*) AS cnt FROM sa_tickets GROUP BY status`).all();
    const byStatus = {};
    for (const row of statusRows) byStatus[row.status] = Number(row.cnt ?? 0);

    const activeSubs = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM sa_subscriptions WHERE active = 1`).get()?.cnt ?? 0);
    const pendingEffectsCount = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM sa_effects WHERE status IN ('PENDING', 'CLAIMED')`).get()?.cnt ?? 0);
    const runningWorkers = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM sa_assignments WHERE status = 'RUNNING'`).get()?.cnt ?? 0);
    const watchdogCount = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM sa_watchdog_events`).get()?.cnt ?? 0);

    const ticketRows = ticketStatus
      ? db.prepare(`SELECT * FROM sa_tickets WHERE status = ? ORDER BY updated_at_ms DESC LIMIT ?`).all(ticketStatus, safeLimit)
      : (threadKey
        ? db.prepare(`SELECT * FROM sa_tickets WHERE thread_key = ? ORDER BY updated_at_ms DESC LIMIT ?`).all(threadKey, safeLimit)
        : db.prepare(`SELECT * FROM sa_tickets ORDER BY updated_at_ms DESC LIMIT ?`).all(safeLimit));

    const tickets = [];
    for (const row of ticketRows) {
      try {
        tickets.push(mapTicketRow(row));
      } catch (err) {
        tickets.push({
          ticketId: row.ticket_id,
          threadKey: row.thread_key,
          title: row.title,
          prompt: row.prompt,
          status: 'BLOCKED',
          routerNote: 'MANDATE 校验失败，已阻断展示',
          mandate: null,
          mandateDigest: row.mandate_digest,
          ddaThreadId: row.dda_thread_id,
          activeAssignmentId: row.active_assignment_id,
          worktree: null,
          resultSummary: '',
          lastError: err instanceof Error ? err.message : String(err),
          watchdogStrikes: row.watchdog_strikes,
          createdAtMs: row.created_at_ms,
          updatedAtMs: row.updated_at_ms
        });
      }
    }

    const threads = db.prepare(`SELECT * FROM sa_threads ORDER BY updated_at_ms DESC LIMIT ?`).all(safeLimit).map(mapThreadRow);
    const subscriptions = db.prepare(`SELECT * FROM sa_subscriptions WHERE active = 1 ORDER BY updated_at_ms DESC LIMIT ?`).all(safeLimit).map(mapSubscriptionRow);
    const recentDecisions = db.prepare(`SELECT * FROM sa_decisions ORDER BY created_at_ms DESC LIMIT ?`).all(safeLimit).map(mapDecisionRow);
    const assignments = db.prepare(`SELECT * FROM sa_assignments ORDER BY started_at_ms DESC LIMIT ?`).all(safeLimit).map(mapAssignmentRow);
    const pendingEffects = db.prepare(`SELECT * FROM sa_effects WHERE status IN ('PENDING', 'CLAIMED', 'FAILED') ORDER BY seq DESC LIMIT ?`).all(safeLimit).map(mapEffectRow);
    const recentWatchdogEvents = db.prepare(`SELECT * FROM sa_watchdog_events ORDER BY created_at_ms DESC LIMIT ?`).all(safeLimit).map(mapWatchdogRow);

    return {
      counts: {
        openTickets: byStatus.OPEN ?? 0,
        runningTickets: byStatus.RUNNING ?? 0,
        readyForReviewTickets: byStatus.READY_FOR_REVIEW ?? 0,
        blockedTickets: byStatus.BLOCKED ?? 0,
        completedTickets: byStatus.COMPLETED ?? 0,
        stoppedTickets: byStatus.STOPPED ?? 0,
        failedTickets: byStatus.FAILED ?? 0,
        activeSubscriptions: activeSubs,
        pendingEffects: pendingEffectsCount,
        runningWorkers,
        watchdogEvents: watchdogCount
      },
      threads,
      tickets,
      subscriptions,
      assignments,
      recentDecisions,
      pendingEffects,
      recentWatchdogEvents
    };
  });
}

export function readChannelCursor(dbPath, cursorKey) {
  return withSuperagentDb(dbPath, (db) => {
    const row = db.prepare('SELECT * FROM sa_channel_cursors WHERE cursor_key = ?').get(String(cursorKey ?? ''));
    if (!row) return { cursorKey: String(cursorKey ?? ''), cursorValue: '', seenKeys: [], updatedAtMs: 0 };
    const parsedSeen = safeParseJson(row.seen_keys_json, []);
    return {
      cursorKey: row.cursor_key,
      cursorValue: row.cursor_value || '',
      seenKeys: Array.isArray(parsedSeen) ? parsedSeen.filter((v) => typeof v === 'string') : [],
      updatedAtMs: row.updated_at_ms
    };
  });
}

export function saveChannelCursor(dbPath, cursorKey, { cursorValue = '', seenKeys = [], nowMs = Date.now() } = {}) {
  return withSuperagentDb(dbPath, (db) => {
    const cleanKey = String(cursorKey ?? '');
    const boundedSeen = (Array.isArray(seenKeys) ? seenKeys : [])
      .filter((v) => typeof v === 'string' && v)
      .slice(-300);
    db.prepare(`
      INSERT INTO sa_channel_cursors (cursor_key, cursor_value, seen_keys_json, updated_at_ms)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(cursor_key) DO UPDATE SET
        cursor_value = excluded.cursor_value,
        seen_keys_json = excluded.seen_keys_json,
        updated_at_ms = excluded.updated_at_ms
    `).run(cleanKey, String(cursorValue ?? ''), JSON.stringify(boundedSeen), nowMs);
    return { cursorKey: cleanKey, cursorValue: String(cursorValue ?? ''), seenKeys: boundedSeen, updatedAtMs: nowMs };
  });
}
