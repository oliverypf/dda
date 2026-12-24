// Governed schedule.* agent tools and host `dda schedule` command handler.
// Schedules are persisted in <dataDir>/schedules.json via persistent-json-store
// and mutations always pass through RuntimeSafetyMonitor PolicyLease + Approval.

import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAPABILITIES, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import { currentAccessMode } from './filesystem-access.mjs';
import { arg, argValue, currentArgs, hasFlag } from './host/cli-args-and-commands.mjs';
import {
  CATCH_UP_POLICIES,
  MAX_SCHEDULE_DESCRIPTION_CHARS,
  MAX_SCHEDULE_NAME_CHARS,
  MAX_SCHEDULE_PROMPT_CHARS,
  REASONING_EFFORTS,
  SCHEDULE_KINDS,
  ScheduleStoreError,
  THREAD_MODES,
  assertWorkspaceDirectoryExists,
  claimDueSchedules,
  claimScheduleManual,
  completeScheduleRun,
  createSchedule,
  defaultSchedulesPath,
  deleteSchedule,
  getSchedule,
  listSchedules,
  normalizeScheduleInput,
  updateSchedule,
  validateScheduleId
} from './schedule-store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME_ENTRY_PATH = join(HERE, 'index.mjs');
const DEFAULT_DAEMON_INTERVAL_MS = 30_000;
const MIN_DAEMON_INTERVAL_MS = 5_000;
const MAX_DAEMON_INTERVAL_MS = 3_600_000;

const parseJsonArg = (raw, fieldName) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', `${fieldName} must be valid JSON`);
  }
};

const parseBooleanFlag = (raw) => {
  if (raw === undefined) return undefined;
  const text = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(text)) return true;
  if (['false', '0', 'no', 'off'].includes(text)) return false;
  throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', `invalid boolean "${raw}"`);
};

const parseDaysArg = (raw) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('[')) {
    const parsed = parseJsonArg(trimmed, '--days-of-week');
    if (!Array.isArray(parsed)) {
      throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', '--days-of-week must be an array');
    }
    return parsed;
  }
  return trimmed.split(',').map((item) => Number(item.trim())).filter((n) => Number.isFinite(n));
};

const sameWorkspacePath = (left, right) => {
  const a = String(left ?? '').trim();
  const b = String(right ?? '').trim();
  if (!a || !b) return a === b;
  const resolvedA = resolve(a);
  const resolvedB = resolve(b);
  return process.platform === 'win32'
    ? resolvedA.toLowerCase() === resolvedB.toLowerCase()
    : resolvedA === resolvedB;
};

const toScheduleSummary = (record) => ({
  id: record.id,
  name: record.name,
  description: record.description ?? '',
  schedule: record.schedule,
  scheduleSummary: record.scheduleSummary,
  workspacePath: record.workspacePath ?? '',
  unboundProject: Boolean(record.unboundProject || !record.workspacePath),
  threadMode: record.threadMode ?? 'new_thread',
  ...(record.boundThreadId ? { boundThreadId: record.boundThreadId } : {}),
  catchUpPolicy: record.catchUpPolicy ?? 'run_once',
  ...(record.model ? { model: record.model } : {}),
  ...(record.reasoningEffort ? { reasoningEffort: record.reasoningEffort } : {}),
  enabled: record.enabled !== false,
  createdAtMs: record.createdAtMs,
  updatedAtMs: record.updatedAtMs,
  nextRunAtMs: record.nextRunAtMs ?? null,
  running: Boolean(record.activeClaim),
  ...(record.activeClaim ? { activeClaim: record.activeClaim } : {}),
  runCount: record.runCount ?? 0,
  ...(Number.isFinite(record.lastRunAtMs) ? { lastRunAtMs: record.lastRunAtMs } : {}),
  ...(Number.isFinite(record.lastFinishedAtMs) ? { lastFinishedAtMs: record.lastFinishedAtMs } : {}),
  ...(record.lastRunStatus ? { lastRunStatus: record.lastRunStatus } : {}),
  ...(record.lastRunId ? { lastRunId: record.lastRunId } : {}),
  ...(record.lastThreadId ? { lastThreadId: record.lastThreadId } : {}),
  ...(record.lastError ? { lastError: record.lastError } : {})
});

const toScheduleDetail = (record) => ({
  ...toScheduleSummary(record),
  prompt: record.prompt,
  recentRuns: Array.isArray(record.recentRuns) ? record.recentRuns : []
});

const scheduleSpecProperty = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: [...SCHEDULE_KINDS] },
    timeOfDay: { type: 'string', maxLength: 8 },
    daysOfWeek: {
      type: 'array',
      maxItems: 7,
      items: { type: 'integer', minimum: 0, maximum: 6 }
    },
    intervalMinutes: { type: 'integer', minimum: 1, maximum: 43200 },
    runAtMs: { type: 'integer', minimum: 1 },
    runAtIso: { type: 'string', maxLength: 64 },
    cron: { type: 'string', maxLength: 120 },
    timezone: { type: 'string', maxLength: 100 }
  },
  required: ['kind'],
  additionalProperties: false
};

const scheduleListInputSchema = {
  type: 'object',
  properties: {
    includeDisabled: { type: 'boolean' },
    workspaceOnly: { type: 'boolean' }
  },
  additionalProperties: false
};

const scheduleGetInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 64 }
  },
  required: ['id'],
  additionalProperties: false
};

const scheduleCreateInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 64, pattern: '^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$' },
    name: { type: 'string', minLength: 1, maxLength: MAX_SCHEDULE_NAME_CHARS },
    description: { type: 'string', maxLength: MAX_SCHEDULE_DESCRIPTION_CHARS },
    prompt: { type: 'string', minLength: 1, maxLength: MAX_SCHEDULE_PROMPT_CHARS },
    schedule: scheduleSpecProperty,
    kind: { type: 'string', enum: [...SCHEDULE_KINDS] },
    timeOfDay: { type: 'string', maxLength: 8 },
    daysOfWeek: {
      type: 'array',
      maxItems: 7,
      items: { type: 'integer', minimum: 0, maximum: 6 }
    },
    intervalMinutes: { type: 'integer', minimum: 1, maximum: 43200 },
    runAtMs: { type: 'integer', minimum: 1 },
    runAtIso: { type: 'string', maxLength: 64 },
    cron: { type: 'string', maxLength: 120 },
    timezone: { type: 'string', maxLength: 100 },
    workspacePath: { type: 'string', maxLength: 1024 },
    unboundProject: { type: 'boolean' },
    threadMode: { type: 'string', enum: [...THREAD_MODES] },
    catchUpPolicy: { type: 'string', enum: [...CATCH_UP_POLICIES] },
    model: { type: 'string', maxLength: 160 },
    reasoningEffort: { type: 'string', enum: [...REASONING_EFFORTS] },
    enabled: { type: 'boolean' },
    overwrite: { type: 'boolean' }
  },
  required: ['name', 'prompt'],
  additionalProperties: false
};

const scheduleUpdateInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 64 },
    name: { type: 'string', minLength: 1, maxLength: MAX_SCHEDULE_NAME_CHARS },
    description: { type: 'string', maxLength: MAX_SCHEDULE_DESCRIPTION_CHARS },
    prompt: { type: 'string', minLength: 1, maxLength: MAX_SCHEDULE_PROMPT_CHARS },
    schedule: scheduleSpecProperty,
    kind: { type: 'string', enum: [...SCHEDULE_KINDS] },
    timeOfDay: { type: 'string', maxLength: 8 },
    daysOfWeek: {
      type: 'array',
      maxItems: 7,
      items: { type: 'integer', minimum: 0, maximum: 6 }
    },
    intervalMinutes: { type: 'integer', minimum: 1, maximum: 43200 },
    runAtMs: { type: 'integer', minimum: 1 },
    runAtIso: { type: 'string', maxLength: 64 },
    cron: { type: 'string', maxLength: 120 },
    timezone: { type: 'string', maxLength: 100 },
    workspacePath: { type: 'string', maxLength: 1024 },
    unboundProject: { type: 'boolean' },
    threadMode: { type: 'string', enum: [...THREAD_MODES] },
    catchUpPolicy: { type: 'string', enum: [...CATCH_UP_POLICIES] },
    model: { type: 'string', maxLength: 160 },
    reasoningEffort: { type: 'string', enum: [...REASONING_EFFORTS] },
    enabled: { type: 'boolean' }
  },
  required: ['id'],
  additionalProperties: false
};

const scheduleDeleteInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 2, maxLength: 64 }
  },
  required: ['id'],
  additionalProperties: false
};

async function withScheduleWriteLease({
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  leaseRequest,
  context,
  execute
}) {
  const getLease = typeof leaseProvider === 'function' ? leaseProvider : () => undefined;
  let lease;
  let effectStarted = false;
  try {
    lease = await getLease({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, context });
    if (typeof leaseProvider === 'function' && !lease) {
      throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED);
    }
    await onLeaseStarted?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, context });
    effectStarted = true;
    const result = await execute(lease);
    await onLeaseConsumed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, result, context });
    return result;
  } catch (error) {
    if (effectStarted) {
      await onLeaseFailed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, error, context });
    }
    throw error;
  }
}

const buildPreviewPayload = (record) => JSON.stringify({
  id: record.id,
  name: record.name,
  ...(record.description ? { description: record.description } : {}),
  schedule: record.schedule,
  scheduleSummary: record.scheduleSummary,
  workspacePath: record.workspacePath || '',
  unboundProject: record.unboundProject,
  threadMode: record.threadMode,
  catchUpPolicy: record.catchUpPolicy,
  ...(record.model ? { model: record.model } : {}),
  ...(record.reasoningEffort ? { reasoningEffort: record.reasoningEffort } : {}),
  enabled: record.enabled,
  nextRunAtMs: record.nextRunAtMs,
  prompt: record.prompt
}, null, 2);

async function resolveGovernedWorkspaceInput(input, { existing, getWorkspaceRoot, getAccessMode } = {}) {
  const activeRoot = String(getWorkspaceRoot?.() ?? '').trim();
  if (input.unboundProject === true) {
    return { workspacePath: '', unboundProject: true };
  }
  const hasExplicitPath = input.workspacePath !== undefined;
  const candidate = hasExplicitPath
    ? String(input.workspacePath ?? '').trim()
    : (existing !== undefined ? existing.workspacePath : activeRoot);
  if (!candidate) {
    return { workspacePath: '', unboundProject: true };
  }
  const resolved = resolve(candidate);
  assertWorkspaceDirectoryExists(resolved);
  if (hasExplicitPath) {
    const mode = await currentAccessMode(getAccessMode);
    if (mode !== 'FULL_ACCESS' && (!activeRoot || !sameWorkspacePath(resolved, activeRoot))) {
      throw new ScheduleStoreError(
        'SCHEDULE_WORKSPACE_OUTSIDE_SCOPE',
        'cannot bind a scheduled task to a directory outside the current authorized workspace under REQUIRE_APPROVAL'
      );
    }
  }
  return { workspacePath: resolved, unboundProject: false };
}

export function registerScheduleTools(registry, {
  schedulesPath = defaultSchedulesPath(),
  getWorkspaceRoot = () => '',
  getAccessMode,
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed
} = {}) {
  const available = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.WRITE_FILE)
    : true;

  registry.register({
    name: 'schedule.list',
    description: 'List DDA scheduled tasks (enabled and optionally disabled), including frequency summary, nextRunAtMs, workspace binding, thread mode, and last run status.',
    inputSchema: scheduleListInputSchema,
    readOnly: true,
    metadata: { actionClass: 'READ_ONLY', available: true },
    handler: async (input = {}) => {
      const includeDisabled = input.includeDisabled !== false;
      const activeRoot = String(getWorkspaceRoot?.() ?? '').trim();
      const workspaceFilter = input.workspaceOnly === true ? activeRoot : undefined;
      const schedules = await listSchedules(schedulesPath, {
        includeDisabled,
        workspacePath: workspaceFilter
      });
      return {
        ok: true,
        schedules: schedules.map(toScheduleSummary),
        counts: {
          total: schedules.length,
          enabled: schedules.filter((item) => item.enabled !== false).length,
          running: schedules.filter((item) => Boolean(item.activeClaim)).length
        }
      };
    }
  });

  registry.register({
    name: 'schedule.get',
    description: 'Read full specification, prompt, schedule timing, and recent execution history for a DDA scheduled task by id.',
    inputSchema: scheduleGetInputSchema,
    readOnly: true,
    metadata: { actionClass: 'READ_ONLY', available: true },
    handler: async (input) => {
      const id = validateScheduleId(input?.id);
      const record = await getSchedule(schedulesPath, id);
      if (!record) {
        throw new ScheduleStoreError('SCHEDULE_NOT_FOUND', `schedule "${id}" not found`);
      }
      return {
        ok: true,
        schedule: toScheduleDetail(record)
      };
    }
  });

  registry.register({
    name: 'schedule.create',
    description: [
      'Create a persistent DDA scheduled task saved in <dataDir>/schedules.json that runs automatically on the desktop host (or `dda schedule daemon`).',
      'Supports daily (`kind:"daily", timeOfDay:"09:00", optional daysOfWeek`), weekly (`kind:"weekly", daysOfWeek:[1,4], timeOfDay:"09:30"`), interval (`kind:"interval", intervalMinutes:60`), once (`kind:"once", runAtIso:"2026-12-25T09:00:00+08:00"`), and 5-field cron (`kind:"cron", cron:"0 9 * * 1-5"`).',
      'Use `threadMode:"reuse_thread"` for ongoing tracking/diffing tasks (e.g. watching arXiv, GitHub repos, or project pages daily so prior context is preserved); use `threadMode:"new_thread"` for standalone checks.',
      'Always call schedule.list first to avoid creating duplicates.'
    ].join(' '),
    inputSchema: scheduleCreateInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const ws = await resolveGovernedWorkspaceInput(input, { getWorkspaceRoot, getAccessMode });
      const mergedInput = {
        ...input,
        workspacePath: ws.workspacePath,
        unboundProject: ws.unboundProject
      };
      const normalized = normalizeScheduleInput(mergedInput);
      const overwrite = input?.overwrite === true;
      const existing = await getSchedule(schedulesPath, normalized.id);
      if (existing && !overwrite) {
        throw new ScheduleStoreError(
          'SCHEDULE_ALREADY_EXISTS',
          `schedule "${normalized.id}" already exists; use schedule.update or pass overwrite=true`
        );
      }
      const preview = buildPreviewPayload(normalized);
      const leaseRequest = {
        path: `schedules/${normalized.id}.json`,
        action: 'schedule.create',
        scheduleId: normalized.id,
        name: normalized.name,
        content: preview,
        overwrite,
        bytes: Buffer.byteLength(preview, 'utf8')
      };
      return withScheduleWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async (lease) => {
          const { schedule, overwritten } = await createSchedule(schedulesPath, mergedInput, { overwrite });
          return {
            ok: true,
            action: 'create_schedule',
            overwritten,
            schedule: toScheduleDetail(schedule),
            lease: lease?.id ?? null,
            state: 'OBSERVED'
          };
        }
      });
    }
  });

  registry.register({
    name: 'schedule.update',
    description: 'Update an existing DDA scheduled task (name, description, prompt, timing/cron, enabled state, workspace binding, threadMode, catchUpPolicy, model, or reasoningEffort).',
    inputSchema: scheduleUpdateInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const id = validateScheduleId(input?.id);
      const existing = await getSchedule(schedulesPath, id);
      if (!existing) {
        throw new ScheduleStoreError('SCHEDULE_NOT_FOUND', `schedule "${id}" not found`);
      }
      const ws = await resolveGovernedWorkspaceInput(input, { existing, getWorkspaceRoot, getAccessMode });
      const { id: _ignored, ...patch } = input ?? {};
      const mergedPatch = {
        ...patch,
        workspacePath: ws.workspacePath,
        unboundProject: ws.unboundProject
      };
      const previewRecord = normalizeScheduleInput({ ...mergedPatch, id }, { existing });
      const preview = buildPreviewPayload(previewRecord);
      const leaseRequest = {
        path: `schedules/${id}.json`,
        action: 'schedule.update',
        scheduleId: id,
        name: previewRecord.name,
        content: preview,
        bytes: Buffer.byteLength(preview, 'utf8')
      };
      return withScheduleWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async (lease) => {
          const { schedule } = await updateSchedule(schedulesPath, id, mergedPatch);
          return {
            ok: true,
            action: 'update_schedule',
            schedule: toScheduleDetail(schedule),
            lease: lease?.id ?? null,
            state: 'OBSERVED'
          };
        }
      });
    }
  });

  registry.register({
    name: 'schedule.delete',
    description: 'Delete a persistent DDA scheduled task by id.',
    inputSchema: scheduleDeleteInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'SIDE_EFFECT',
      capability: CAPABILITIES.WRITE_FILE,
      available
    },
    handler: async (input, context) => {
      const id = validateScheduleId(input?.id);
      const existing = await getSchedule(schedulesPath, id);
      if (!existing) {
        throw new ScheduleStoreError('SCHEDULE_NOT_FOUND', `schedule "${id}" not found`);
      }
      const preview = buildPreviewPayload(existing);
      const leaseRequest = {
        path: `schedules/${id}.json`,
        action: 'schedule.delete',
        scheduleId: id,
        name: existing.name,
        content: preview,
        bytes: Buffer.byteLength(preview, 'utf8')
      };
      return withScheduleWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async (lease) => {
          const { deleted, schedule } = await deleteSchedule(schedulesPath, id);
          return {
            ok: true,
            action: 'delete_schedule',
            deleted,
            schedule: toScheduleSummary(schedule),
            lease: lease?.id ?? null,
            state: 'OBSERVED'
          };
        }
      });
    }
  });
}

const resolveOperation = () => {
  const explicit = argValue('--operation');
  if (explicit) return explicit.trim().toLowerCase();
  const positional = currentArgs().find((token) => !token.startsWith('-'));
  return (positional ?? 'list').trim().toLowerCase();
};

const buildDraftFromFlags = (base = {}) => {
  const draft = structuredClone(base);
  const configJson = argValue('--config-json');
  if (configJson) {
    const parsed = parseJsonArg(configJson, '--config-json');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', '--config-json must be an object');
    }
    Object.assign(draft, parsed);
  }
  const id = argValue('--schedule-id');
  if (id !== undefined) draft.id = id;
  const name = argValue('--name');
  if (name !== undefined) draft.name = name;
  const description = argValue('--description');
  if (description !== undefined) draft.description = description;
  const prompt = argValue('--prompt');
  if (prompt !== undefined) draft.prompt = prompt;
  const kind = argValue('--schedule-kind');
  if (kind !== undefined) draft.kind = kind;
  const timeOfDay = argValue('--time-of-day');
  if (timeOfDay !== undefined) draft.timeOfDay = timeOfDay;
  const daysOfWeek = parseDaysArg(argValue('--days-of-week'));
  if (daysOfWeek !== undefined) draft.daysOfWeek = daysOfWeek;
  const intervalMinutes = argValue('--interval-minutes');
  if (intervalMinutes !== undefined) draft.intervalMinutes = Number(intervalMinutes);
  const runAt = argValue('--run-at');
  if (runAt !== undefined) {
    if (/^\d+$/u.test(runAt.trim())) draft.runAtMs = Number(runAt.trim());
    else draft.runAtIso = runAt.trim();
  }
  const cron = argValue('--cron');
  if (cron !== undefined) draft.cron = cron;
  const timezone = argValue('--timezone');
  if (timezone !== undefined) draft.timezone = timezone;
  const workspace = argValue('--workspace');
  if (workspace !== undefined) draft.workspacePath = workspace;
  if (hasFlag('--unbound-project')) draft.unboundProject = true;
  const threadMode = argValue('--thread-mode');
  if (threadMode !== undefined) draft.threadMode = threadMode;
  const catchUpPolicy = argValue('--catch-up-policy');
  if (catchUpPolicy !== undefined) draft.catchUpPolicy = catchUpPolicy;
  const model = argValue('--model');
  if (model !== undefined) draft.model = model;
  const reasoningEffort = argValue('--reasoning-effort');
  if (reasoningEffort !== undefined) draft.reasoningEffort = reasoningEffort;
  const enabled = argValue('--enabled');
  if (enabled !== undefined) draft.enabled = parseBooleanFlag(enabled);
  else if (hasFlag('--disabled')) draft.enabled = false;
  return draft;
};

const parseDaemonIntervalMs = (raw) => {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_DAEMON_INTERVAL_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < MIN_DAEMON_INTERVAL_MS || value > MAX_DAEMON_INTERVAL_MS) {
    throw new ScheduleStoreError(
      'SCHEDULE_SPEC_INVALID',
      `--interval-ms must be an integer between ${MIN_DAEMON_INTERVAL_MS} and ${MAX_DAEMON_INTERVAL_MS}`
    );
  }
  return value;
};

function spawnScheduledTaskSubprocess(schedule, { runtimeEntry = RUNTIME_ENTRY_PATH } = {}) {
  return new Promise((resolveRun) => {
    const taskArgs = [runtimeEntry, 'task', '--prompt', schedule.prompt, '--execution-mode', 'CONTROLLED'];
    if (schedule.workspacePath && !schedule.unboundProject) {
      taskArgs.push('--workspace', schedule.workspacePath);
    } else {
      taskArgs.push('--workspace', '', '--defer-workspace', '--unbound-project');
    }
    if (schedule.model) taskArgs.push('--model', schedule.model);
    if (schedule.reasoningEffort) taskArgs.push('--reasoning-effort', schedule.reasoningEffort);
    if (schedule.threadMode === 'reuse_thread' && schedule.boundThreadId) {
      taskArgs.push('--thread-id', schedule.boundThreadId);
    }
    const child = spawn(process.execPath, taskArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: process.env
    });
    let stdoutText = '';
    let stderrText = '';
    child.stdout?.on('data', (chunk) => {
      if (stdoutText.length < 2 * 1024 * 1024) stdoutText += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      if (stderrText.length < 256 * 1024) stderrText += String(chunk);
    });
    child.on('error', (error) => {
      resolveRun({
        status: 'FAILED',
        error: error instanceof Error ? error.message : String(error)
      });
    });
    child.on('close', (code) => {
      const lines = stdoutText.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
      let finalPayload;
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          const parsed = JSON.parse(lines[i]);
          if (parsed && typeof parsed === 'object' && parsed.type === undefined) {
            finalPayload = parsed;
            break;
          }
        } catch {
          // ignore non-JSON lines
        }
      }
      const ok = code === 0 && finalPayload?.ok !== false;
      resolveRun({
        status: ok ? 'SUCCEEDED' : 'FAILED',
        runId: typeof finalPayload?.runId === 'string' ? finalPayload.runId : undefined,
        threadId: typeof finalPayload?.threadId === 'string' ? finalPayload.threadId : undefined,
        error: ok
          ? undefined
          : (typeof finalPayload?.error === 'string' && finalPayload.error
            ? finalPayload.error
            : (stderrText.trim().slice(-300) || `EXIT_${code ?? 'UNKNOWN'}`))
      });
    });
  });
}

async function runDueBatch(schedulesPath, { maxClaims = 2, emitDaemon = false, runtimeEntry = RUNTIME_ENTRY_PATH } = {}) {
  const { claimed, skipped } = await claimDueSchedules(schedulesPath, { maxClaims });
  const results = [];
  for (const item of claimed) {
    if (emitDaemon) {
      process.stdout.write(`${JSON.stringify({
        type: 'schedule_daemon',
        event: 'started',
        scheduleId: item.schedule.id,
        claimId: item.claimId,
        atMs: Date.now()
      })}\n`);
    }
    const outcome = await spawnScheduledTaskSubprocess(item.schedule, { runtimeEntry });
    const completed = await completeScheduleRun(schedulesPath, {
      id: item.schedule.id,
      claimId: item.claimId,
      status: outcome.status,
      runId: outcome.runId,
      threadId: outcome.threadId,
      error: outcome.error
    });
    const entry = {
      scheduleId: item.schedule.id,
      claimId: item.claimId,
      status: outcome.status,
      runId: outcome.runId,
      threadId: outcome.threadId,
      ...(outcome.error ? { error: outcome.error } : {}),
      nextRunAtMs: completed.schedule.nextRunAtMs
    };
    results.push(entry);
    if (emitDaemon) {
      process.stdout.write(`${JSON.stringify({
        type: 'schedule_daemon',
        event: 'finished',
        ...entry,
        atMs: Date.now()
      })}\n`);
    }
  }
  return { claimed: claimed.length, skipped, results };
}

export async function runScheduleCommand() {
  const operation = resolveOperation();
  const schedulesPath = arg('--schedules-path', '') || defaultSchedulesPath();

  try {
    if (operation === 'list') {
      const includeDisabled = !hasFlag('--disabled') && argValue('--enabled') !== 'true';
      const schedules = await listSchedules(schedulesPath, { includeDisabled });
      const filtered = hasFlag('--disabled')
        ? schedules.filter((item) => item.enabled === false)
        : (argValue('--enabled') === 'true'
          ? schedules.filter((item) => item.enabled !== false)
          : schedules);
      return {
        ok: true,
        schedulesPath,
        schedules: filtered.map(toScheduleDetail),
        counts: {
          total: filtered.length,
          enabled: filtered.filter((item) => item.enabled !== false).length,
          running: filtered.filter((item) => Boolean(item.activeClaim)).length
        }
      };
    }

    if (operation === 'get') {
      const id = validateScheduleId(argValue('--schedule-id'));
      const record = await getSchedule(schedulesPath, id);
      if (!record) return { ok: false, error: `SCHEDULE_NOT_FOUND:${id}` };
      return { ok: true, schedulesPath, schedule: toScheduleDetail(record) };
    }

    if (operation === 'create' || operation === 'add') {
      const draft = buildDraftFromFlags();
      if (draft.workspacePath && !draft.unboundProject) {
        draft.workspacePath = resolve(draft.workspacePath);
        assertWorkspaceDirectoryExists(draft.workspacePath);
      }
      const { schedule, overwritten } = await createSchedule(schedulesPath, draft, {
        overwrite: hasFlag('--overwrite')
      });
      return { ok: true, schedulesPath, overwritten, schedule: toScheduleDetail(schedule) };
    }

    if (operation === 'update') {
      const draft = buildDraftFromFlags();
      const id = validateScheduleId(draft.id);
      const { id: _ignored, ...patch } = draft;
      if (patch.workspacePath && !patch.unboundProject) {
        patch.workspacePath = resolve(patch.workspacePath);
        assertWorkspaceDirectoryExists(patch.workspacePath);
      }
      const { schedule } = await updateSchedule(schedulesPath, id, patch);
      return { ok: true, schedulesPath, schedule: toScheduleDetail(schedule) };
    }

    if (operation === 'enable' || operation === 'disable') {
      const id = validateScheduleId(argValue('--schedule-id'));
      const { schedule } = await updateSchedule(schedulesPath, id, { enabled: operation === 'enable' });
      return { ok: true, schedulesPath, schedule: toScheduleDetail(schedule) };
    }

    if (operation === 'delete') {
      const id = validateScheduleId(argValue('--schedule-id'));
      const { deleted, schedule } = await deleteSchedule(schedulesPath, id);
      return { ok: true, schedulesPath, deleted, schedule: toScheduleDetail(schedule) };
    }

    if (operation === 'claim-due') {
      const maxRaw = argValue('--max-claims');
      const maxClaims = maxRaw !== undefined ? Number(maxRaw) : 2;
      const { claimed, skipped } = await claimDueSchedules(schedulesPath, { maxClaims });
      return {
        ok: true,
        schedulesPath,
        claimed: claimed.map((item) => ({ claimId: item.claimId, schedule: toScheduleDetail(item.schedule) })),
        skipped
      };
    }

    if (operation === 'claim-manual') {
      const id = validateScheduleId(argValue('--schedule-id'));
      const { claimId, schedule } = await claimScheduleManual(schedulesPath, id);
      return {
        ok: true,
        schedulesPath,
        claimId,
        schedule: toScheduleDetail(schedule)
      };
    }

    if (operation === 'complete-run') {
      const id = validateScheduleId(argValue('--schedule-id'));
      const claimId = argValue('--claim-id');
      const status = String(argValue('--status') ?? 'FAILED').trim().toUpperCase();
      const runId = argValue('--run-id');
      const threadId = argValue('--thread-id');
      const error = argValue('--error');
      const { schedule } = await completeScheduleRun(schedulesPath, {
        id,
        claimId,
        status,
        runId,
        threadId,
        error
      });
      return { ok: true, schedulesPath, schedule: toScheduleDetail(schedule) };
    }

    if (operation === 'run-due') {
      const maxRaw = argValue('--max-claims');
      const maxClaims = maxRaw !== undefined ? Number(maxRaw) : 2;
      const batch = await runDueBatch(schedulesPath, { maxClaims, emitDaemon: false });
      return { ok: true, schedulesPath, ...batch };
    }

    if (operation === 'daemon') {
      const intervalMs = parseDaemonIntervalMs(argValue('--interval-ms'));
      let stopping = false;
      const stop = () => { stopping = true; };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      process.stdout.write(`${JSON.stringify({ type: 'schedule_daemon', event: 'ready', intervalMs, atMs: Date.now() })}\n`);
      let cycles = 0;
      while (!stopping) {
        cycles += 1;
        try {
          await runDueBatch(schedulesPath, { maxClaims: 2, emitDaemon: true });
        } catch (error) {
          process.stdout.write(`${JSON.stringify({
            type: 'schedule_daemon',
            event: 'error',
            error: error instanceof Error ? error.message : String(error),
            atMs: Date.now()
          })}\n`);
        }
        if (stopping) break;
        await new Promise((resolveSleep) => {
          const timer = setTimeout(resolveSleep, intervalMs);
          timer.unref?.();
        });
      }
      return { ok: true, schedulesPath, state: 'STOPPED', cycles };
    }

    return { ok: false, error: `SCHEDULE_OPERATION_INVALID:${operation}` };
  } catch (error) {
    if (error instanceof ScheduleStoreError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}
