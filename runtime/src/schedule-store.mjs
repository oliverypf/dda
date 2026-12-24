import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveStoreFile } from './platform/paths.mjs';
import { persistJsonFile, readPersistentJsonFile } from './persistent-json-store.mjs';

export const SCHEDULE_SCHEMA_VERSION = '1.0';
export const MAX_SCHEDULES = 128;
export const MAX_SCHEDULE_NAME_CHARS = 120;
export const MAX_SCHEDULE_DESCRIPTION_CHARS = 500;
export const MAX_SCHEDULE_PROMPT_CHARS = 8000;
export const MAX_RECENT_RUNS = 20;
export const STALE_CLAIM_MS = 2 * 60 * 60 * 1000;
export const SKIP_MISSED_GRACE_MS = 5 * 60 * 1000;
export const MIN_INTERVAL_MINUTES = 1;
export const MAX_INTERVAL_MINUTES = 43_200; // 30 days
export const MAX_CRON_SEARCH_MINUTES = 366 * 24 * 60;

export const SCHEDULE_KINDS = Object.freeze(['daily', 'weekly', 'interval', 'once', 'cron']);
export const THREAD_MODES = Object.freeze(['new_thread', 'reuse_thread']);
export const CATCH_UP_POLICIES = Object.freeze(['run_once', 'skip_missed']);
export const REASONING_EFFORTS = Object.freeze(['auto', 'off', 'low', 'medium', 'high', 'max']);
export const RUN_STATUSES = Object.freeze(['RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'SKIPPED']);

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/u;
const TIME_OF_DAY_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/u;
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

const WEEKDAY_LABELS = Object.freeze(['周日', '周一', '周二', '周三', '周四', '周五', '周六']);
const WEEKDAY_SHORT_EN = Object.freeze({
  SUN: 0,
  MON: 1,
  TUE: 2,
  WED: 3,
  THU: 4,
  FRI: 5,
  SAT: 6
});
const MONTH_SHORT_EN = Object.freeze({
  JAN: 1,
  FEB: 2,
  MAR: 3,
  APR: 4,
  MAY: 5,
  JUN: 6,
  JUL: 7,
  AUG: 8,
  SEP: 9,
  OCT: 10,
  NOV: 11,
  DEC: 12
});
const EN_WEEKDAY_TO_INDEX = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
});

export class ScheduleStoreError extends Error {
  constructor(code, detail = '') {
    const cleanCode = String(code || 'SCHEDULE_ERROR');
    const cleanDetail = String(detail || '').trim();
    super(cleanDetail ? `${cleanCode}: ${cleanDetail}` : cleanCode);
    this.name = 'ScheduleStoreError';
    this.code = cleanCode;
  }
}

export const defaultSchedulesPath = (env = process.env) => resolveStoreFile('schedules.json', env);

export const defaultTimezone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

export function validateScheduleId(rawId) {
  const value = String(rawId ?? '').trim();
  if (!ID_PATTERN.test(value)) {
    throw new ScheduleStoreError(
      'SCHEDULE_ID_INVALID',
      'id must be 2-64 chars matching ^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$'
    );
  }
  return value;
}

export function slugifyScheduleId(name) {
  const raw = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 42);
  const suffix = randomUUID().replace(/-/gu, '').slice(0, 8);
  return raw ? `sched-${raw}-${suffix}` : `sched-${suffix}`;
}

export function validateTimezone(rawTimezone) {
  const candidate = typeof rawTimezone === 'string' && rawTimezone.trim()
    ? rawTimezone.trim()
    : defaultTimezone();
  if (candidate.length > 100 || CONTROL_CHAR_PATTERN.test(candidate)) {
    throw new ScheduleStoreError('SCHEDULE_TIMEZONE_INVALID', `invalid timezone "${candidate}"`);
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
  } catch {
    throw new ScheduleStoreError('SCHEDULE_TIMEZONE_INVALID', `unknown IANA timezone "${candidate}"`);
  }
  return candidate;
}

const formattersCache = new Map();
function getZonedFormatter(timeZone) {
  let formatter = formattersCache.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23'
    });
    if (formattersCache.size > 32) {
      const oldest = formattersCache.keys().next().value;
      formattersCache.delete(oldest);
    }
    formattersCache.set(timeZone, formatter);
  }
  return formatter;
}

export function getZonedParts(epochMs, timeZone) {
  const formatter = getZonedFormatter(timeZone);
  const parts = formatter.formatToParts(new Date(epochMs));
  let year = 0;
  let month = 0;
  let day = 0;
  let hour = 0;
  let minute = 0;
  let dayOfWeek = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'hour') hour = Number(part.value) % 24;
    else if (part.type === 'minute') minute = Number(part.value);
    else if (part.type === 'weekday') dayOfWeek = EN_WEEKDAY_TO_INDEX[part.value] ?? 0;
  }
  return { year, month, day, hour, minute, dayOfWeek };
}

function parseCronTokenValue(raw, min, max, nameMap, isDayOfWeek) {
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) {
    throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', 'empty cron field value');
  }
  let numeric;
  if (nameMap && Object.hasOwn(nameMap, trimmed)) {
    numeric = nameMap[trimmed];
  } else if (/^\d+$/u.test(trimmed)) {
    numeric = Number(trimmed);
  } else {
    throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', `invalid cron token "${raw}"`);
  }
  if (isDayOfWeek && numeric === 7) return 0;
  if (numeric < min || numeric > max) {
    throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', `cron value "${raw}" out of range ${min}-${max}`);
  }
  return numeric;
}

function parseCronField(fieldText, min, max, { nameMap = null, isDayOfWeek = false } = {}) {
  const text = String(fieldText ?? '').trim();
  if (!text) {
    throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', 'empty cron field');
  }
  const bits = new Uint8Array(max + 1);
  const isWildcard = text === '*';
  const segments = text.split(',');
  for (const rawSeg of segments) {
    const seg = rawSeg.trim();
    if (!seg) {
      throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', `empty segment in "${fieldText}"`);
    }
    const slashParts = seg.split('/');
    if (slashParts.length > 2) {
      throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', `invalid step syntax in "${seg}"`);
    }
    const rangeExpr = slashParts[0];
    let step = 1;
    if (slashParts.length === 2) {
      if (!/^\d+$/u.test(slashParts[1])) {
        throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', `invalid step "${slashParts[1]}"`);
      }
      step = Number(slashParts[1]);
      if (step < 1 || step > (max - min + 1)) {
        throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', `step ${step} out of range`);
      }
    }
    let start;
    let end;
    if (rangeExpr === '*') {
      start = min;
      end = max;
    } else if (rangeExpr.includes('-')) {
      const bounds = rangeExpr.split('-');
      if (bounds.length !== 2) {
        throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', `invalid range "${rangeExpr}"`);
      }
      start = parseCronTokenValue(bounds[0], min, max, nameMap, isDayOfWeek);
      end = parseCronTokenValue(bounds[1], min, max, nameMap, isDayOfWeek);
      // Support 0/7 edge case where e.g. 5-7 means Fri, Sat, Sun.
      if (isDayOfWeek && bounds[1].trim() === '7' && start <= 6) {
        for (let v = start; v <= 6; v += step) bits[v] = 1;
        if ((7 - start) % step === 0) bits[0] = 1;
        continue;
      }
      if (end < start) {
        throw new ScheduleStoreError('SCHEDULE_CRON_INVALID', `reversed range "${rangeExpr}"`);
      }
    } else {
      start = parseCronTokenValue(rangeExpr, min, max, nameMap, isDayOfWeek);
      end = slashParts.length === 2 ? max : start;
    }
    for (let v = start; v <= end; v += step) {
      bits[v] = 1;
    }
  }
  return { bits, isWildcard };
}

export function parseCronExpression(expr) {
  const normalized = String(expr ?? '').trim().replace(/\s+/gu, ' ');
  const parts = normalized ? normalized.split(' ') : [];
  if (parts.length !== 5) {
    throw new ScheduleStoreError(
      'SCHEDULE_CRON_INVALID',
      `expected 5-field cron expression (minute hour dayOfMonth month dayOfWeek), got "${expr}"`
    );
  }
  return {
    expression: normalized,
    minute: parseCronField(parts[0], 0, 59),
    hour: parseCronField(parts[1], 0, 23),
    dayOfMonth: parseCronField(parts[2], 1, 31),
    month: parseCronField(parts[3], 1, 12, { nameMap: MONTH_SHORT_EN }),
    dayOfWeek: parseCronField(parts[4], 0, 6, { nameMap: WEEKDAY_SHORT_EN, isDayOfWeek: true })
  };
}

export function cronMatchesZonedParts(parsedCron, parts) {
  if (!parsedCron.month.bits[parts.month]) return false;
  if (!parsedCron.hour.bits[parts.hour]) return false;
  if (!parsedCron.minute.bits[parts.minute]) return false;
  const domMatch = Boolean(parsedCron.dayOfMonth.bits[parts.day]);
  const dowMatch = Boolean(parsedCron.dayOfWeek.bits[parts.dayOfWeek]);
  if (!parsedCron.dayOfMonth.isWildcard && !parsedCron.dayOfWeek.isWildcard) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

function normalizeDaysOfWeek(rawDays, { required = false } = {}) {
  if (rawDays === undefined || rawDays === null) {
    if (required) {
      throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', 'daysOfWeek is required for weekly schedules');
    }
    return undefined;
  }
  const list = Array.isArray(rawDays)
    ? rawDays
    : (typeof rawDays === 'string'
      ? rawDays.split(',').map((item) => item.trim()).filter(Boolean)
      : []);
  if (!Array.isArray(list) || list.length === 0) {
    if (required) {
      throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', 'daysOfWeek must contain at least one weekday (0-6)');
    }
    return undefined;
  }
  const normalized = new Set();
  for (const item of list) {
    const rawNum = typeof item === 'number' ? item : (/^\d+$/u.test(String(item)) ? Number(item) : NaN);
    if (!Number.isInteger(rawNum) || rawNum < 0 || rawNum > 7) {
      throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', `invalid weekday "${item}" (expected 0-6)`);
    }
    normalized.add(rawNum === 7 ? 0 : rawNum);
  }
  return [...normalized].sort((a, b) => a - b);
}

function normalizeTimeOfDay(rawTime) {
  const value = String(rawTime ?? '').trim();
  const match = TIME_OF_DAY_PATTERN.exec(value);
  if (!match) {
    throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', `timeOfDay must match HH:MM (00:00-23:59), got "${rawTime}"`);
  }
  return `${match[1]}:${match[2]}`;
}

export function normalizeScheduleSpec(rawInput) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', 'schedule spec must be an object');
  }
  const kind = String(rawInput.kind ?? '').trim().toLowerCase();
  if (!SCHEDULE_KINDS.includes(kind)) {
    throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', `unsupported schedule kind "${rawInput.kind}"`);
  }
  const timezone = validateTimezone(rawInput.timezone);

  if (kind === 'daily') {
    const timeOfDay = normalizeTimeOfDay(rawInput.timeOfDay ?? '09:00');
    const daysOfWeek = normalizeDaysOfWeek(rawInput.daysOfWeek, { required: false });
    return {
      kind: 'daily',
      timeOfDay,
      ...(daysOfWeek && daysOfWeek.length < 7 ? { daysOfWeek } : {}),
      timezone
    };
  }
  if (kind === 'weekly') {
    const timeOfDay = normalizeTimeOfDay(rawInput.timeOfDay ?? '09:00');
    const daysOfWeek = normalizeDaysOfWeek(rawInput.daysOfWeek, { required: true });
    return {
      kind: 'weekly',
      daysOfWeek,
      timeOfDay,
      timezone
    };
  }
  if (kind === 'interval') {
    const minutes = Number(rawInput.intervalMinutes);
    if (!Number.isInteger(minutes) || minutes < MIN_INTERVAL_MINUTES || minutes > MAX_INTERVAL_MINUTES) {
      throw new ScheduleStoreError(
        'SCHEDULE_SPEC_INVALID',
        `intervalMinutes must be an integer between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES}`
      );
    }
    return {
      kind: 'interval',
      intervalMinutes: minutes,
      timezone
    };
  }
  if (kind === 'once') {
    let runAtMs = rawInput.runAtMs !== undefined ? Number(rawInput.runAtMs) : NaN;
    if (!Number.isFinite(runAtMs) && typeof rawInput.runAtIso === 'string' && rawInput.runAtIso.trim()) {
      runAtMs = Date.parse(rawInput.runAtIso.trim());
    }
    if (!Number.isFinite(runAtMs) || runAtMs <= 0) {
      throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', 'once schedule requires a valid runAtMs or runAtIso');
    }
    return {
      kind: 'once',
      runAtMs: Math.trunc(runAtMs),
      timezone
    };
  }
  const parsed = parseCronExpression(rawInput.cron);
  return {
    kind: 'cron',
    cron: parsed.expression,
    timezone
  };
}

function buildEffectiveCronForSpec(spec) {
  if (spec.kind === 'cron') {
    return parseCronExpression(spec.cron);
  }
  if (spec.kind === 'daily') {
    const [hh, mm] = spec.timeOfDay.split(':');
    const dow = Array.isArray(spec.daysOfWeek) && spec.daysOfWeek.length > 0 && spec.daysOfWeek.length < 7
      ? spec.daysOfWeek.join(',')
      : '*';
    return parseCronExpression(`${Number(mm)} ${Number(hh)} * * ${dow}`);
  }
  if (spec.kind === 'weekly') {
    const [hh, mm] = spec.timeOfDay.split(':');
    return parseCronExpression(`${Number(mm)} ${Number(hh)} * * ${spec.daysOfWeek.join(',')}`);
  }
  return undefined;
}

export function computeNextRunAtMs(scheduleSpec, afterMs = Date.now(), { anchorMs } = {}) {
  const spec = normalizeScheduleSpec(scheduleSpec);
  const baseMs = Number.isFinite(afterMs) ? Math.trunc(afterMs) : Date.now();
  if (spec.kind === 'once') {
    return spec.runAtMs > baseMs ? spec.runAtMs : null;
  }
  if (spec.kind === 'interval') {
    const periodMs = spec.intervalMinutes * 60_000;
    if (Number.isFinite(anchorMs) && anchorMs > 0) {
      if (anchorMs > baseMs) return Math.trunc(anchorMs);
      const elapsed = baseMs - anchorMs;
      const steps = Math.floor(elapsed / periodMs) + 1;
      return Math.trunc(anchorMs + steps * periodMs);
    }
    return baseMs + periodMs;
  }
  const parsedCron = buildEffectiveCronForSpec(spec);
  if (!parsedCron) return null;

  let cursor = Math.floor(baseMs / 60_000) * 60_000 + 60_000;
  const limit = cursor + MAX_CRON_SEARCH_MINUTES * 60_000;

  while (cursor <= limit) {
    const parts = getZonedParts(cursor, spec.timezone);
    if (!parsedCron.month.bits[parts.month]) {
      // Jump ahead by almost a day when month doesn't match, then back up carefully at month boundaries.
      const remainingMinutesInHour = 60 - parts.minute;
      const skipHours = 23 - parts.hour;
      cursor += (skipHours * 60 + remainingMinutesInHour) * 60_000;
      continue;
    }
    const domMatch = Boolean(parsedCron.dayOfMonth.bits[parts.day]);
    const dowMatch = Boolean(parsedCron.dayOfWeek.bits[parts.dayOfWeek]);
    const dayMatches = (!parsedCron.dayOfMonth.isWildcard && !parsedCron.dayOfWeek.isWildcard)
      ? (domMatch || dowMatch)
      : (domMatch && dowMatch);
    if (!dayMatches) {
      const remainingMinutesInHour = 60 - parts.minute;
      const skipHours = 23 - parts.hour;
      cursor += (skipHours * 60 + remainingMinutesInHour) * 60_000;
      continue;
    }
    if (!parsedCron.hour.bits[parts.hour]) {
      const remainingMinutesInHour = 60 - parts.minute;
      cursor += remainingMinutesInHour * 60_000;
      continue;
    }
    if (parsedCron.minute.bits[parts.minute]) {
      return cursor;
    }
    cursor += 60_000;
  }
  return null;
}

function formatZonedDateTime(epochMs, timeZone) {
  const parts = getZonedParts(epochMs, timeZone);
  const pad = (n) => String(n).padStart(2, '0');
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)} ${pad(parts.hour)}:${pad(parts.minute)}`;
}

function isWeekdays(days) {
  return Array.isArray(days) && days.length === 5 && days.every((d, i) => d === i + 1);
}

function isWeekends(days) {
  return Array.isArray(days) && days.length === 2 && days[0] === 0 && days[1] === 6;
}

export function describeScheduleSpec(scheduleSpec) {
  const spec = normalizeScheduleSpec(scheduleSpec);
  if (spec.kind === 'daily') {
    if (!spec.daysOfWeek || spec.daysOfWeek.length === 0 || spec.daysOfWeek.length === 7) {
      return `每天 ${spec.timeOfDay}`;
    }
    if (isWeekdays(spec.daysOfWeek)) {
      return `工作日 ${spec.timeOfDay}`;
    }
    if (isWeekends(spec.daysOfWeek)) {
      return `周末 ${spec.timeOfDay}`;
    }
    return `每${spec.daysOfWeek.map((d) => WEEKDAY_LABELS[d]).join('、')} ${spec.timeOfDay}`;
  }
  if (spec.kind === 'weekly') {
    if (isWeekdays(spec.daysOfWeek)) return `工作日 ${spec.timeOfDay}`;
    if (isWeekends(spec.daysOfWeek)) return `周末 ${spec.timeOfDay}`;
    return `每周${spec.daysOfWeek.map((d) => WEEKDAY_LABELS[d].replace('周', '')).join('、')} ${spec.timeOfDay}`;
  }
  if (spec.kind === 'interval') {
    if (spec.intervalMinutes % 1440 === 0) return `每 ${spec.intervalMinutes / 1440} 天`;
    if (spec.intervalMinutes % 60 === 0) return `每 ${spec.intervalMinutes / 60} 小时`;
    return `每 ${spec.intervalMinutes} 分钟`;
  }
  if (spec.kind === 'once') {
    return `单次 ${formatZonedDateTime(spec.runAtMs, spec.timezone)}`;
  }
  return `Cron (${spec.cron})`;
}

const cleanBoundedText = (raw, maxChars, fieldName, { required = false } = {}) => {
  const text = String(raw ?? '').replace(/\r\n?/gu, '\n').trim();
  if (!text) {
    if (required) throw new ScheduleStoreError(`SCHEDULE_${fieldName.toUpperCase()}_INVALID`, `${fieldName} is required`);
    return '';
  }
  if (CONTROL_CHAR_PATTERN.test(text)) {
    throw new ScheduleStoreError(`SCHEDULE_${fieldName.toUpperCase()}_INVALID`, `${fieldName} contains control characters`);
  }
  if (text.length > maxChars) {
    throw new ScheduleStoreError(
      `SCHEDULE_${fieldName.toUpperCase()}_INVALID`,
      `${fieldName} exceeds max length of ${maxChars} chars`
    );
  }
  return text;
};

const normalizeWorkspacePath = (rawPath, unboundProject) => {
  if (unboundProject === true) return '';
  const trimmed = String(rawPath ?? '').trim();
  if (!trimmed) return '';
  if (CONTROL_CHAR_PATTERN.test(trimmed)) {
    throw new ScheduleStoreError('SCHEDULE_WORKSPACE_INVALID', 'workspacePath contains invalid characters');
  }
  return resolve(trimmed);
};

export function assertWorkspaceDirectoryExists(workspacePath) {
  if (!workspacePath) return;
  if (!existsSync(workspacePath)) {
    throw new ScheduleStoreError('SCHEDULE_WORKSPACE_NOT_FOUND', `workspace directory not found: ${workspacePath}`);
  }
  let stat;
  try {
    stat = statSync(workspacePath);
  } catch {
    throw new ScheduleStoreError('SCHEDULE_WORKSPACE_INVALID', `workspace directory unreadable: ${workspacePath}`);
  }
  if (!stat.isDirectory()) {
    throw new ScheduleStoreError('SCHEDULE_WORKSPACE_INVALID', `workspacePath is not a directory: ${workspacePath}`);
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function isClaimStale(claim, nowMs) {
  if (!claim || typeof claim !== 'object') return true;
  if (Number.isFinite(claim.claimedAtMs) && nowMs - claim.claimedAtMs > STALE_CLAIM_MS) return true;
  if (Number.isInteger(claim.ownerPid) && !isProcessAlive(claim.ownerPid)) return true;
  return false;
}

function normalizeRecentRun(entry) {
  if (!entry || typeof entry !== 'object') return undefined;
  return {
    claimId: String(entry.claimId ?? ''),
    trigger: entry.trigger === 'manual' ? 'manual' : 'scheduled',
    startedAtMs: Number.isFinite(entry.startedAtMs) ? Math.trunc(entry.startedAtMs) : 0,
    ...(Number.isFinite(entry.finishedAtMs) ? { finishedAtMs: Math.trunc(entry.finishedAtMs) } : {}),
    status: RUN_STATUSES.includes(entry.status) ? entry.status : 'FAILED',
    ...(typeof entry.runId === 'string' && entry.runId.trim() ? { runId: entry.runId.trim().slice(0, 160) } : {}),
    ...(typeof entry.threadId === 'string' && entry.threadId.trim() ? { threadId: entry.threadId.trim().slice(0, 160) } : {}),
    ...(typeof entry.error === 'string' && entry.error.trim() ? { error: entry.error.trim().slice(0, 400) } : {})
  };
}

export function normalizeScheduleInput(input, { existing, nowMs = Date.now() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', 'schedule input must be an object');
  }
  const nameSource = input.name !== undefined ? input.name : existing?.name;
  const name = cleanBoundedText(nameSource, MAX_SCHEDULE_NAME_CHARS, 'name', { required: true });
  const id = existing
    ? existing.id
    : (input.id !== undefined && String(input.id).trim() ? validateScheduleId(input.id) : slugifyScheduleId(name));
  const description = cleanBoundedText(
    input.description !== undefined ? input.description : (existing?.description ?? ''),
    MAX_SCHEDULE_DESCRIPTION_CHARS,
    'description'
  );
  const prompt = cleanBoundedText(
    input.prompt !== undefined ? input.prompt : existing?.prompt,
    MAX_SCHEDULE_PROMPT_CHARS,
    'prompt',
    { required: true }
  );

  const rawSpec = input.schedule && typeof input.schedule === 'object' && !Array.isArray(input.schedule)
    ? input.schedule
    : (input.kind !== undefined
      ? {
          kind: input.kind,
          timeOfDay: input.timeOfDay,
          daysOfWeek: input.daysOfWeek,
          intervalMinutes: input.intervalMinutes,
          runAtMs: input.runAtMs,
          runAtIso: input.runAtIso,
          cron: input.cron,
          timezone: input.timezone ?? existing?.schedule?.timezone
        }
      : existing?.schedule);
  const schedule = normalizeScheduleSpec(rawSpec);
  const scheduleSummary = describeScheduleSpec(schedule);

  const explicitUnbound = input.unboundProject !== undefined
    ? Boolean(input.unboundProject)
    : (input.workspacePath !== undefined ? !String(input.workspacePath ?? '').trim() : existing?.unboundProject ?? true);
  const workspacePath = normalizeWorkspacePath(
    input.workspacePath !== undefined ? input.workspacePath : (existing?.workspacePath ?? ''),
    explicitUnbound
  );
  const unboundProject = !workspacePath;

  const threadModeRaw = input.threadMode !== undefined ? input.threadMode : (existing?.threadMode ?? 'new_thread');
  if (!THREAD_MODES.includes(threadModeRaw)) {
    throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', `invalid threadMode "${threadModeRaw}"`);
  }
  const threadMode = threadModeRaw;

  const catchUpRaw = input.catchUpPolicy !== undefined ? input.catchUpPolicy : (existing?.catchUpPolicy ?? 'run_once');
  if (!CATCH_UP_POLICIES.includes(catchUpRaw)) {
    throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', `invalid catchUpPolicy "${catchUpRaw}"`);
  }
  const catchUpPolicy = catchUpRaw;

  const rawModel = input.model !== undefined ? input.model : existing?.model;
  const model = typeof rawModel === 'string' && rawModel.trim() ? rawModel.trim().slice(0, 160) : undefined;

  const rawEffort = input.reasoningEffort !== undefined ? input.reasoningEffort : existing?.reasoningEffort;
  let reasoningEffort;
  if (rawEffort !== undefined && rawEffort !== null && String(rawEffort).trim() !== '') {
    const normalizedEffort = String(rawEffort).trim().toLowerCase() === 'none'
      ? 'off'
      : String(rawEffort).trim().toLowerCase();
    if (!REASONING_EFFORTS.includes(normalizedEffort)) {
      throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', `invalid reasoningEffort "${rawEffort}"`);
    }
    reasoningEffort = normalizedEffort;
  }

  const enabled = input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled ?? true);
  const boundThreadRaw = input.boundThreadId !== undefined ? input.boundThreadId : existing?.boundThreadId;
  const boundThreadId = threadMode === 'reuse_thread' && typeof boundThreadRaw === 'string' && boundThreadRaw.trim()
    ? boundThreadRaw.trim().slice(0, 160)
    : undefined;

  const createdAtMs = Number.isFinite(existing?.createdAtMs) ? existing.createdAtMs : nowMs;
  const nextRunAtMs = enabled ? computeNextRunAtMs(schedule, nowMs) : null;

  return {
    id,
    name,
    description,
    prompt,
    schedule,
    scheduleSummary,
    workspacePath,
    unboundProject,
    threadMode,
    ...(boundThreadId ? { boundThreadId } : {}),
    catchUpPolicy,
    ...(model ? { model } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    enabled,
    createdAtMs,
    updatedAtMs: nowMs,
    nextRunAtMs,
    activeClaim: existing?.activeClaim ?? null,
    runCount: Number.isInteger(existing?.runCount) && existing.runCount >= 0 ? existing.runCount : 0,
    ...(Number.isFinite(existing?.lastRunAtMs) ? { lastRunAtMs: existing.lastRunAtMs } : {}),
    ...(Number.isFinite(existing?.lastFinishedAtMs) ? { lastFinishedAtMs: existing.lastFinishedAtMs } : {}),
    ...(RUN_STATUSES.includes(existing?.lastRunStatus) ? { lastRunStatus: existing.lastRunStatus } : {}),
    ...(typeof existing?.lastRunId === 'string' && existing.lastRunId ? { lastRunId: existing.lastRunId } : {}),
    ...(typeof existing?.lastThreadId === 'string' && existing.lastThreadId ? { lastThreadId: existing.lastThreadId } : {}),
    ...(typeof existing?.lastError === 'string' && existing.lastError ? { lastError: existing.lastError } : {}),
    recentRuns: Array.isArray(existing?.recentRuns)
      ? existing.recentRuns.map(normalizeRecentRun).filter(Boolean).slice(0, MAX_RECENT_RUNS)
      : []
  };
}

function emptyStore() {
  return { schemaVersion: SCHEDULE_SCHEMA_VERSION, schedules: [] };
}

function sanitizeLoadedStore(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyStore();
  const rawList = Array.isArray(parsed.schedules) ? parsed.schedules : [];
  const schedules = rawList
    .filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
    .slice(0, MAX_SCHEDULES)
    .map((item) => structuredClone(item));
  return { schemaVersion: SCHEDULE_SCHEMA_VERSION, schedules };
}

async function readStore(schedulesPath) {
  const parsed = await readPersistentJsonFile(schedulesPath);
  return sanitizeLoadedStore(parsed);
}

const samePathNormalized = (a, b) => {
  const left = String(a ?? '').trim();
  const right = String(b ?? '').trim();
  if (!left || !right) return left === right;
  const resolvedLeft = resolve(left);
  const resolvedRight = resolve(right);
  return process.platform === 'win32'
    ? resolvedLeft.toLowerCase() === resolvedRight.toLowerCase()
    : resolvedLeft === resolvedRight;
};

export async function listSchedules(schedulesPath = defaultSchedulesPath(), { includeDisabled = true, workspacePath } = {}) {
  const store = await readStore(schedulesPath);
  const filtered = store.schedules.filter((item) => {
    if (!includeDisabled && item.enabled === false) return false;
    if (workspacePath !== undefined) {
      return samePathNormalized(item.workspacePath, workspacePath);
    }
    return true;
  });
  filtered.sort((left, right) => {
    const leftEnabled = left.enabled !== false ? 0 : 1;
    const rightEnabled = right.enabled !== false ? 0 : 1;
    if (leftEnabled !== rightEnabled) return leftEnabled - rightEnabled;
    const leftNext = Number.isFinite(left.nextRunAtMs) ? left.nextRunAtMs : Number.MAX_SAFE_INTEGER;
    const rightNext = Number.isFinite(right.nextRunAtMs) ? right.nextRunAtMs : Number.MAX_SAFE_INTEGER;
    if (leftNext !== rightNext) return leftNext - rightNext;
    return (right.updatedAtMs ?? 0) - (left.updatedAtMs ?? 0);
  });
  return filtered;
}

export async function getSchedule(schedulesPath = defaultSchedulesPath(), rawId) {
  const id = validateScheduleId(rawId);
  const store = await readStore(schedulesPath);
  return store.schedules.find((item) => item.id === id);
}

export async function createSchedule(schedulesPath = defaultSchedulesPath(), input, { overwrite = false, now = Date.now } = {}) {
  const nowMs = now();
  const draft = normalizeScheduleInput(input, { nowMs });
  let createdRecord;
  let overwritten = false;
  await persistJsonFile(schedulesPath, emptyStore(), {
    merge: (existingRaw) => {
      const store = sanitizeLoadedStore(existingRaw);
      const index = store.schedules.findIndex((item) => item.id === draft.id);
      if (index >= 0) {
        if (!overwrite) {
          throw new ScheduleStoreError(
            'SCHEDULE_ALREADY_EXISTS',
            `schedule "${draft.id}" already exists; use update or pass overwrite=true`
          );
        }
        overwritten = true;
        createdRecord = normalizeScheduleInput(input, { existing: store.schedules[index], nowMs });
        store.schedules[index] = createdRecord;
      } else {
        if (store.schedules.length >= MAX_SCHEDULES) {
          throw new ScheduleStoreError('SCHEDULE_LIMIT_REACHED', `maximum of ${MAX_SCHEDULES} schedules allowed`);
        }
        createdRecord = draft;
        store.schedules.push(createdRecord);
      }
      return store;
    }
  });
  return { schedule: structuredClone(createdRecord), overwritten };
}

export async function updateSchedule(schedulesPath = defaultSchedulesPath(), rawId, patch, { now = Date.now } = {}) {
  const id = validateScheduleId(rawId);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ScheduleStoreError('SCHEDULE_SPEC_INVALID', 'update patch must be an object');
  }
  const nowMs = now();
  let updatedRecord;
  await persistJsonFile(schedulesPath, emptyStore(), {
    merge: (existingRaw) => {
      const store = sanitizeLoadedStore(existingRaw);
      const index = store.schedules.findIndex((item) => item.id === id);
      if (index < 0) {
        throw new ScheduleStoreError('SCHEDULE_NOT_FOUND', `schedule "${id}" not found`);
      }
      const existing = store.schedules[index];
      const mergedPatch = { ...patch, id };
      updatedRecord = normalizeScheduleInput(mergedPatch, { existing, nowMs });
      // Preserve existing activeClaim and run history; only recompute nextRunAtMs when enabled or schedule changed.
      const scheduleChanged = patch.schedule !== undefined
        || patch.kind !== undefined
        || patch.timeOfDay !== undefined
        || patch.daysOfWeek !== undefined
        || patch.intervalMinutes !== undefined
        || patch.runAtMs !== undefined
        || patch.runAtIso !== undefined
        || patch.cron !== undefined
        || patch.timezone !== undefined;
      if (!scheduleChanged && updatedRecord.enabled && existing.enabled && Number.isFinite(existing.nextRunAtMs) && existing.nextRunAtMs > nowMs) {
        updatedRecord.nextRunAtMs = existing.nextRunAtMs;
      }
      if (!updatedRecord.enabled) {
        updatedRecord.nextRunAtMs = null;
      }
      store.schedules[index] = updatedRecord;
      return store;
    }
  });
  return { schedule: structuredClone(updatedRecord) };
}

export async function deleteSchedule(schedulesPath = defaultSchedulesPath(), rawId) {
  const id = validateScheduleId(rawId);
  let removed;
  await persistJsonFile(schedulesPath, emptyStore(), {
    merge: (existingRaw) => {
      const store = sanitizeLoadedStore(existingRaw);
      const index = store.schedules.findIndex((item) => item.id === id);
      if (index < 0) {
        throw new ScheduleStoreError('SCHEDULE_NOT_FOUND', `schedule "${id}" not found`);
      }
      [removed] = store.schedules.splice(index, 1);
      return store;
    }
  });
  return { deleted: true, schedule: structuredClone(removed) };
}

export async function claimDueSchedules(schedulesPath = defaultSchedulesPath(), {
  nowMs = Date.now(),
  maxClaims = 2,
  ownerPid = process.pid
} = {}) {
  const limit = Number.isInteger(maxClaims) && maxClaims >= 1 ? Math.min(maxClaims, 16) : 2;
  const claimed = [];
  const skipped = [];
  await persistJsonFile(schedulesPath, emptyStore(), {
    merge: (existingRaw) => {
      const store = sanitizeLoadedStore(existingRaw);
      let mutated = false;
      for (const record of store.schedules) {
        if (record.activeClaim && isClaimStale(record.activeClaim, nowMs)) {
          const staleClaim = record.activeClaim;
          record.activeClaim = null;
          record.lastFinishedAtMs = nowMs;
          record.lastRunStatus = 'CANCELLED';
          record.lastError = 'SCHEDULE_CLAIM_STALE_RECOVERED';
          record.recentRuns = [
            normalizeRecentRun({
              claimId: staleClaim.claimId,
              trigger: staleClaim.trigger,
              startedAtMs: staleClaim.claimedAtMs,
              finishedAtMs: nowMs,
              status: 'CANCELLED',
              error: 'SCHEDULE_CLAIM_STALE_RECOVERED'
            }),
            ...(Array.isArray(record.recentRuns) ? record.recentRuns : [])
          ].slice(0, MAX_RECENT_RUNS);
          mutated = true;
        }
        if (record.enabled === false) continue;
        if (record.activeClaim) continue;
        if (!Number.isFinite(record.nextRunAtMs) || record.nextRunAtMs > nowMs) continue;

        const overdueMs = nowMs - record.nextRunAtMs;
        if (record.catchUpPolicy === 'skip_missed' && overdueMs > SKIP_MISSED_GRACE_MS) {
          record.lastRunStatus = 'SKIPPED';
          record.lastFinishedAtMs = nowMs;
          record.lastError = undefined;
          record.updatedAtMs = nowMs;
          if (record.schedule?.kind === 'once') {
            record.enabled = false;
            record.nextRunAtMs = null;
          } else {
            record.nextRunAtMs = computeNextRunAtMs(record.schedule, nowMs);
          }
          skipped.push({ id: record.id, name: record.name, overdueMs });
          mutated = true;
          continue;
        }

        if (claimed.length >= limit) continue;
        const claimId = `claim-${randomUUID()}`;
        record.activeClaim = {
          claimId,
          trigger: 'scheduled',
          claimedAtMs: nowMs,
          ownerPid
        };
        record.lastRunAtMs = nowMs;
        record.lastRunStatus = 'RUNNING';
        delete record.lastError;
        record.updatedAtMs = nowMs;
        if (record.schedule?.kind === 'once') {
          record.enabled = false;
          record.nextRunAtMs = null;
        } else {
          record.nextRunAtMs = computeNextRunAtMs(record.schedule, nowMs);
        }
        claimed.push({
          claimId,
          schedule: structuredClone(record)
        });
        mutated = true;
      }
      return mutated ? store : store;
    }
  });
  return { claimed, skipped };
}

export async function claimScheduleManual(schedulesPath = defaultSchedulesPath(), rawId, {
  nowMs = Date.now(),
  ownerPid = process.pid
} = {}) {
  const id = validateScheduleId(rawId);
  let claimedItem;
  await persistJsonFile(schedulesPath, emptyStore(), {
    merge: (existingRaw) => {
      const store = sanitizeLoadedStore(existingRaw);
      const record = store.schedules.find((item) => item.id === id);
      if (!record) {
        throw new ScheduleStoreError('SCHEDULE_NOT_FOUND', `schedule "${id}" not found`);
      }
      if (record.activeClaim && !isClaimStale(record.activeClaim, nowMs)) {
        throw new ScheduleStoreError('SCHEDULE_BUSY', `schedule "${id}" is already running`);
      }
      const claimId = `claim-${randomUUID()}`;
      record.activeClaim = {
        claimId,
        trigger: 'manual',
        claimedAtMs: nowMs,
        ownerPid
      };
      record.lastRunAtMs = nowMs;
      record.lastRunStatus = 'RUNNING';
      delete record.lastError;
      record.updatedAtMs = nowMs;
      if (record.schedule?.kind === 'once' && record.enabled !== false && Number.isFinite(record.nextRunAtMs) && record.nextRunAtMs <= nowMs) {
        record.enabled = false;
        record.nextRunAtMs = null;
      } else if (record.enabled !== false && record.schedule?.kind !== 'once' && (!Number.isFinite(record.nextRunAtMs) || record.nextRunAtMs <= nowMs)) {
        record.nextRunAtMs = computeNextRunAtMs(record.schedule, nowMs);
      }
      claimedItem = { claimId, schedule: structuredClone(record) };
      return store;
    }
  });
  return claimedItem;
}

export async function completeScheduleRun(schedulesPath = defaultSchedulesPath(), {
  id: rawId,
  claimId,
  status,
  runId,
  threadId,
  error,
  nowMs = Date.now()
} = {}) {
  const id = validateScheduleId(rawId);
  const normalizedStatus = RUN_STATUSES.includes(status) && status !== 'RUNNING' ? status : 'FAILED';
  let updatedRecord;
  await persistJsonFile(schedulesPath, emptyStore(), {
    merge: (existingRaw) => {
      const store = sanitizeLoadedStore(existingRaw);
      const record = store.schedules.find((item) => item.id === id);
      if (!record) {
        throw new ScheduleStoreError('SCHEDULE_NOT_FOUND', `schedule "${id}" not found`);
      }
      const activeClaim = record.activeClaim;
      const matchesClaim = activeClaim && (!claimId || activeClaim.claimId === claimId);
      const startedAtMs = matchesClaim ? activeClaim.claimedAtMs : (record.lastRunAtMs ?? nowMs);
      const trigger = matchesClaim ? activeClaim.trigger : 'scheduled';
      if (matchesClaim) {
        record.activeClaim = null;
      }
      record.runCount = (Number.isInteger(record.runCount) && record.runCount >= 0 ? record.runCount : 0) + 1;
      record.lastFinishedAtMs = nowMs;
      record.lastRunStatus = normalizedStatus;
      if (typeof runId === 'string' && runId.trim()) {
        record.lastRunId = runId.trim().slice(0, 160);
      }
      if (typeof threadId === 'string' && threadId.trim()) {
        record.lastThreadId = threadId.trim().slice(0, 160);
        if (record.threadMode === 'reuse_thread') {
          record.boundThreadId = record.lastThreadId;
        }
      }
      if (typeof error === 'string' && error.trim()) {
        record.lastError = error.trim().slice(0, 400);
      } else {
        delete record.lastError;
      }
      if (record.enabled !== false && record.schedule?.kind !== 'once' && (!Number.isFinite(record.nextRunAtMs) || record.nextRunAtMs <= nowMs)) {
        record.nextRunAtMs = computeNextRunAtMs(record.schedule, nowMs);
      }
      record.updatedAtMs = nowMs;
      record.recentRuns = [
        normalizeRecentRun({
          claimId: claimId || activeClaim?.claimId || '',
          trigger,
          startedAtMs,
          finishedAtMs: nowMs,
          status: normalizedStatus,
          runId,
          threadId,
          error
        }),
        ...(Array.isArray(record.recentRuns) ? record.recentRuns : [])
      ].filter(Boolean).slice(0, MAX_RECENT_RUNS);
      updatedRecord = record;
      return store;
    }
  });
  return { schedule: structuredClone(updatedRecord) };
}
