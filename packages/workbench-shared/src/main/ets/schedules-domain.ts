export interface ScheduleSpec {
  kind: string; // 'daily' | 'weekly' | 'interval' | 'once' | 'cron'
  timeOfDay?: string; // 'HH:MM'
  daysOfWeek?: number[]; // 0=Sun..6=Sat
  intervalMinutes?: number;
  runAtMs?: number;
  cron?: string; // 5-field cron: min hour dom month dow
  timezone: string;
}

export interface ScheduleRunHistoryEntry {
  runId: string;
  threadId: string;
  status: string; // 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'SKIPPED'
  startedAtMs: number;
  finishedAtMs?: number;
  summary?: string;
}

export interface ScheduleRecord {
  id: string;
  name: string;
  description: string;
  prompt: string;
  enabled: boolean;
  schedule: ScheduleSpec;
  projectId: string; // '__projectless__' | 'default' | 'p-...'
  threadMode: string; // 'new_thread' | 'reuse_thread'
  catchUpPolicy: string; // 'run_once' | 'skip_missed'
  boundThreadId?: string;
  model?: string;
  reasoningEffort?: string;
  nextRunAtMs?: number;
  lastRunAtMs?: number;
  lastStatus?: string;
  lastSummary?: string;
  lastThreadId?: string;
  recentRuns: ScheduleRunHistoryEntry[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface ScheduleWeekdayOption {
  value: number;
  shortLabel: string;
  label: string;
}

export interface ScheduleTemplate {
  templateId: string;
  name: string;
  description: string;
  kind: string;
  timeOfDay?: string;
  daysOfWeek?: number[];
  intervalMinutes?: number;
  cron?: string;
  threadMode: string;
  catchUpPolicy: string;
  unboundProject: boolean;
  prompt: string;
}

export interface ScheduleFormDraft {
  mode: string; // 'create' | 'edit'
  scheduleId?: string;
  name: string;
  description: string;
  prompt: string;
  kind: string;
  timeOfDay: string;
  daysOfWeek: number[];
  intervalMinutes: string;
  runAtLocal: string;
  cron: string;
  timezone: string;
  projectId: string;
  threadMode: string;
  catchUpPolicy: string;
  model: string;
  reasoningEffort: string;
  enabled: boolean;
}

export interface ScheduleCreateInput {
  id?: string;
  name: string;
  description: string;
  prompt: string;
  enabled: boolean;
  schedule: ScheduleSpec;
  projectId: string;
  threadMode: string;
  catchUpPolicy: string;
  model?: string;
  reasoningEffort?: string;
}

export interface SchedulePayloadResult {
  ok: boolean;
  error?: string;
  payload?: ScheduleCreateInput;
}

export interface DueScheduleDecision {
  schedule: ScheduleRecord;
  action: string; // 'run' | 'skip'
  nextRunAtMs?: number;
}

export const SCHEDULE_WEEKDAYS: ScheduleWeekdayOption[] = [
  { value: 1, shortLabel: '一', label: '周一' },
  { value: 2, shortLabel: '二', label: '周二' },
  { value: 3, shortLabel: '三', label: '周三' },
  { value: 4, shortLabel: '四', label: '周四' },
  { value: 5, shortLabel: '五', label: '周五' },
  { value: 6, shortLabel: '六', label: '周六' },
  { value: 0, shortLabel: '日', label: '周日' }
];

export const SCHEDULE_TEMPLATES: ScheduleTemplate[] = [
  {
    templateId: 'research-watch',
    name: '学术 / 开源动态盯盘',
    description: '每天定时检索 arXiv、GitHub 仓库和项目主页更新，与上次观察结果逐条比对并生成核查清单。',
    kind: 'daily',
    timeOfDay: '09:00',
    threadMode: 'reuse_thread',
    catchUpPolicy: 'run_once',
    unboundProject: true,
    prompt: '请按以下核查清单检查最新进展，并与本会话上次的核查结果逐条比对：\n1. 检查相关 arXiv 最新投稿是否有新论文或版本更新；\n2. 检查目标 GitHub 仓库是否放出代码、权重、Release 或重要 PR/Issue；\n3. 检查项目主页是否新增可复现说明、Demo 或评测结果。\n输出格式：先给出「今日是否有实质更新（有/无）」结论，再列变化明细、来源链接和下一步建议；如无变化请简洁说明。'
  },
  {
    templateId: 'repo-health',
    name: '代码仓每日健康巡检',
    description: '每个工作日早上只读检查当前项目的 Git 变更、未提交工作区与关键风险项。',
    kind: 'daily',
    timeOfDay: '09:30',
    daysOfWeek: [1, 2, 3, 4, 5],
    threadMode: 'new_thread',
    catchUpPolicy: 'skip_missed',
    unboundProject: false,
    prompt: '请对当前项目进行一次只读健康巡检（不要修改任何文件）：\n1. 查看最近 24 小时的 Git 提交记录与主要变更模块；\n2. 检查工作区是否存在未提交改动或可疑临时文件；\n3. 概括需要关注的潜在风险或建议优先跟进的测试/修复项。'
  },
  {
    templateId: 'weekly-summary',
    name: '项目进展周报汇总',
    description: '每周五傍晚汇总本周代码提交、已完成工作与下周待办重点，便于直接粘贴汇报。',
    kind: 'weekly',
    daysOfWeek: [5],
    timeOfDay: '17:30',
    threadMode: 'new_thread',
    catchUpPolicy: 'run_once',
    unboundProject: false,
    prompt: '请基于当前项目最近 7 天的 Git 记录与文档进展，整理一份结构简洁的周报草稿：\n1. 本周已闭环交付（附关键提交/模块）；\n2. 进行中与风险/阻塞项；\n3. 下周建议重点推进的 3 件事。'
  }
];

const SKIP_MISSED_GRACE_MS: number = 5 * 60 * 1000;
const MAX_CRON_SEARCH_MINUTES: number = 366 * 24 * 60;
const TIME_OF_DAY_RE: RegExp = /^([01]\d|2[0-3]):([0-5]\d)$/;

function pad2(n: number): string {
  return n < 10 ? '0' + String(n) : String(n);
}

export function defaultScheduleTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (_) {
    return 'UTC';
  }
}

export function toLocalDateTimeInputValue(epochMs: number): string {
  const date = new Date(epochMs);
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) +
    'T' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

export function createEmptyScheduleDraft(defaultProjectId: string = '__projectless__'): ScheduleFormDraft {
  return {
    mode: 'create',
    name: '',
    description: '',
    prompt: '',
    kind: 'daily',
    timeOfDay: '09:00',
    daysOfWeek: [1, 2, 3, 4, 5],
    intervalMinutes: '60',
    runAtLocal: toLocalDateTimeInputValue(Date.now() + 3600000),
    cron: '0 9 * * 1-5',
    timezone: defaultScheduleTimezone(),
    projectId: defaultProjectId || '__projectless__',
    threadMode: 'new_thread',
    catchUpPolicy: 'run_once',
    model: '',
    reasoningEffort: '',
    enabled: true
  };
}

export function createDraftFromTemplate(template: ScheduleTemplate,
  defaultProjectId: string = '__projectless__'): ScheduleFormDraft {
  return {
    mode: 'create',
    name: template.name,
    description: template.description,
    prompt: template.prompt,
    kind: template.kind,
    timeOfDay: template.timeOfDay ?? '09:00',
    daysOfWeek: template.daysOfWeek ? template.daysOfWeek.slice() : [1, 2, 3, 4, 5],
    intervalMinutes: String(template.intervalMinutes ?? 60),
    runAtLocal: toLocalDateTimeInputValue(Date.now() + 3600000),
    cron: template.cron ?? '0 9 * * 1-5',
    timezone: defaultScheduleTimezone(),
    projectId: template.unboundProject ? '__projectless__' : (defaultProjectId || '__projectless__'),
    threadMode: template.threadMode,
    catchUpPolicy: template.catchUpPolicy,
    model: '',
    reasoningEffort: '',
    enabled: true
  };
}

export function createDraftFromSchedule(record: ScheduleRecord): ScheduleFormDraft {
  return {
    mode: 'edit',
    scheduleId: record.id,
    name: record.name,
    description: record.description ?? '',
    prompt: record.prompt ?? '',
    kind: record.schedule.kind,
    timeOfDay: record.schedule.timeOfDay ?? '09:00',
    daysOfWeek: record.schedule.daysOfWeek ? record.schedule.daysOfWeek.slice() : [1, 2, 3, 4, 5],
    intervalMinutes: String(record.schedule.intervalMinutes ?? 60),
    runAtLocal: record.schedule.runAtMs
      ? toLocalDateTimeInputValue(record.schedule.runAtMs)
      : toLocalDateTimeInputValue(Date.now() + 3600000),
    cron: record.schedule.cron ?? '0 9 * * 1-5',
    timezone: record.schedule.timezone || defaultScheduleTimezone(),
    projectId: record.projectId || '__projectless__',
    threadMode: record.threadMode || 'new_thread',
    catchUpPolicy: record.catchUpPolicy || 'run_once',
    model: record.model ?? '',
    reasoningEffort: record.reasoningEffort ?? '',
    enabled: record.enabled !== false
  };
}

function normalizeDays(days: number[]): number[] {
  const unique: number[] = [];
  for (let i = 0; i < days.length; i += 1) {
    const d = days[i];
    if (Number.isInteger(d) && d >= 0 && d <= 6 && unique.indexOf(d) < 0) {
      unique.push(d);
    }
  }
  unique.sort((a: number, b: number) => a - b);
  return unique;
}

function parseCronField(field: string, min: number, max: number, normalizeSeven: boolean): number[] | undefined {
  const trimmed = field.trim();
  if (!trimmed) { return undefined; }
  const out: number[] = [];
  const parts = trimmed.split(',');
  for (let p = 0; p < parts.length; p += 1) {
    const part = parts[p].trim();
    if (!part) { return undefined; }
    const stepSplit = part.split('/');
    if (stepSplit.length > 2) { return undefined; }
    const rangeExpr = stepSplit[0];
    const step = stepSplit.length === 2 ? Number(stepSplit[1]) : 1;
    if (!Number.isInteger(step) || step <= 0) { return undefined; }
    let start = min;
    let end = max;
    if (rangeExpr !== '*') {
      const dash = rangeExpr.indexOf('-');
      if (dash >= 0) {
        start = Number(rangeExpr.slice(0, dash));
        end = Number(rangeExpr.slice(dash + 1));
      } else {
        start = Number(rangeExpr);
        end = start;
      }
      if (!Number.isInteger(start) || !Number.isInteger(end)) { return undefined; }
      if (normalizeSeven) {
        if (start === 7) { start = 0; }
        if (end === 7) { end = 0; }
      }
      if (start < min || end > max || start > end) { return undefined; }
    }
    for (let v = start; v <= end; v += step) {
      if (out.indexOf(v) < 0) { out.push(v); }
    }
  }
  return out.length > 0 ? out : undefined;
}

export function validateCronExpression(cron: string): boolean {
  const parts = (cron ?? '').trim().split(/\s+/);
  if (parts.length !== 5) { return false; }
  return !!parseCronField(parts[0], 0, 59, false) &&
    !!parseCronField(parts[1], 0, 23, false) &&
    !!parseCronField(parts[2], 1, 31, false) &&
    !!parseCronField(parts[3], 1, 12, false) &&
    !!parseCronField(parts[4], 0, 6, true);
}

export function buildSchedulePayloadFromDraft(draft: ScheduleFormDraft): SchedulePayloadResult {
  const name = draft.name.trim();
  const prompt = draft.prompt.trim();
  if (!name) { return { ok: false, error: '请填写定时任务名称。' }; }
  if (name.length > 120) { return { ok: false, error: '定时任务名称不能超过 120 个字符。' }; }
  if (!prompt) { return { ok: false, error: '请填写到期时要执行的任务需求（Prompt）。' }; }
  if (prompt.length > 8000) { return { ok: false, error: '任务需求不能超过 8000 个字符。' }; }

  const timezone = draft.timezone.trim() || defaultScheduleTimezone();
  let spec: ScheduleSpec;
  if (draft.kind === 'daily') {
    const timeOfDay = draft.timeOfDay.trim();
    if (!TIME_OF_DAY_RE.test(timeOfDay)) {
      return { ok: false, error: '请选择有效的执行时间（HH:MM）。' };
    }
    const days = normalizeDays(draft.daysOfWeek);
    spec = {
      kind: 'daily',
      timeOfDay: timeOfDay,
      daysOfWeek: days.length > 0 && days.length < 7 ? days : undefined,
      timezone: timezone
    };
  } else if (draft.kind === 'weekly') {
    const timeOfDay = draft.timeOfDay.trim();
    if (!TIME_OF_DAY_RE.test(timeOfDay)) {
      return { ok: false, error: '请选择有效的执行时间（HH:MM）。' };
    }
    const days = normalizeDays(draft.daysOfWeek);
    if (days.length === 0) {
      return { ok: false, error: '每周定时至少选择一天。' };
    }
    spec = {
      kind: 'weekly',
      daysOfWeek: days,
      timeOfDay: timeOfDay,
      timezone: timezone
    };
  } else if (draft.kind === 'interval') {
    const minutes = Math.trunc(Number(draft.intervalMinutes));
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 43200) {
      return { ok: false, error: '间隔分钟数须在 1 到 43200 之间。' };
    }
    spec = {
      kind: 'interval',
      intervalMinutes: minutes,
      timezone: timezone
    };
  } else if (draft.kind === 'once') {
    const parsed = Date.parse(draft.runAtLocal);
    if (!Number.isFinite(parsed)) {
      return { ok: false, error: '请输入有效的执行时间（如 2026-12-25T09:00）。' };
    }
    spec = {
      kind: 'once',
      runAtMs: parsed,
      timezone: timezone
    };
  } else if (draft.kind === 'cron') {
    if (!validateCronExpression(draft.cron)) {
      return { ok: false, error: 'Cron 表达式须为 5 段格式（分 时 日 月 周），如 0 9 * * 1-5。' };
    }
    spec = {
      kind: 'cron',
      cron: draft.cron.trim(),
      timezone: timezone
    };
  } else {
    return { ok: false, error: '不支持的调度类型。' };
  }

  return {
    ok: true,
    payload: {
      id: draft.scheduleId,
      name: name,
      description: draft.description.trim().slice(0, 500),
      prompt: prompt,
      enabled: draft.enabled,
      schedule: spec,
      projectId: draft.projectId || '__projectless__',
      threadMode: draft.threadMode === 'reuse_thread' ? 'reuse_thread' : 'new_thread',
      catchUpPolicy: draft.catchUpPolicy === 'skip_missed' ? 'skip_missed' : 'run_once',
      model: draft.model.trim() || undefined,
      reasoningEffort: draft.reasoningEffort.trim() || undefined
    }
  };
}

export function computeNextScheduleRunAtMs(spec: ScheduleSpec, afterMs: number): number | undefined {
  const base = Math.floor(afterMs / 60000) * 60000;
  if (spec.kind === 'once') {
    if (spec.runAtMs && spec.runAtMs > afterMs) {
      return spec.runAtMs;
    }
    return undefined;
  }
  if (spec.kind === 'interval') {
    const mins = Math.max(1, Math.min(43200, Math.trunc(spec.intervalMinutes ?? 60)));
    return afterMs + mins * 60000;
  }
  if (spec.kind === 'daily' || spec.kind === 'weekly') {
    const match = TIME_OF_DAY_RE.exec((spec.timeOfDay ?? '09:00').trim());
    if (!match) { return undefined; }
    const targetHour = Number(match[1]);
    const targetMin = Number(match[2]);
    const allowedDays = spec.daysOfWeek && spec.daysOfWeek.length > 0 ? spec.daysOfWeek : undefined;
    for (let offset = 0; offset <= 370; offset += 1) {
      const candidate = new Date(base);
      candidate.setDate(candidate.getDate() + offset);
      candidate.setHours(targetHour, targetMin, 0, 0);
      const ts = candidate.getTime();
      if (ts <= afterMs) { continue; }
      if (!allowedDays || allowedDays.indexOf(candidate.getDay()) >= 0) {
        return ts;
      }
    }
    return undefined;
  }
  if (spec.kind === 'cron') {
    const parts = (spec.cron ?? '').trim().split(/\s+/);
    if (parts.length !== 5) { return undefined; }
    const mins = parseCronField(parts[0], 0, 59, false);
    const hours = parseCronField(parts[1], 0, 23, false);
    const doms = parseCronField(parts[2], 1, 31, false);
    const months = parseCronField(parts[3], 1, 12, false);
    const dows = parseCronField(parts[4], 0, 6, true);
    if (!mins || !hours || !doms || !months || !dows) { return undefined; }
    let cursor = base + 60000;
    const limit = Math.min(MAX_CRON_SEARCH_MINUTES, 120 * 24 * 60);
    for (let step = 0; step < limit; step += 1) {
      const d = new Date(cursor);
      if (months.indexOf(d.getMonth() + 1) >= 0 &&
        doms.indexOf(d.getDate()) >= 0 &&
        dows.indexOf(d.getDay()) >= 0 &&
        hours.indexOf(d.getHours()) >= 0 &&
        mins.indexOf(d.getMinutes()) >= 0) {
        return cursor;
      }
      cursor += 60000;
    }
    return undefined;
  }
  return undefined;
}

export function evaluateDueSchedules(records: ScheduleRecord[], nowMs: number): DueScheduleDecision[] {
  const decisions: DueScheduleDecision[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    if (!rec.enabled) { continue; }
    if (rec.lastStatus === 'RUNNING') { continue; }
    if (!rec.nextRunAtMs || rec.nextRunAtMs > nowMs) { continue; }
    const overdueMs = nowMs - rec.nextRunAtMs;
    const nextAfter = computeNextScheduleRunAtMs(rec.schedule, nowMs);
    if (rec.catchUpPolicy === 'skip_missed' && overdueMs > SKIP_MISSED_GRACE_MS) {
      decisions.push({ schedule: rec, action: 'skip', nextRunAtMs: nextAfter });
    } else {
      decisions.push({ schedule: rec, action: 'run', nextRunAtMs: nextAfter });
    }
  }
  return decisions;
}

function formatDaysList(days?: number[]): string {
  if (!days || days.length === 0 || days.length >= 7) { return '每天'; }
  const names: string[] = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const labels: string[] = [];
  const sorted = normalizeDays(days);
  if (sorted.join(',') === '1,2,3,4,5') { return '工作日'; }
  for (let i = 0; i < sorted.length; i += 1) {
    labels.push(names[sorted[i]]);
  }
  return labels.join('、');
}

export function formatScheduleRuleSummary(spec: ScheduleSpec): string {
  if (spec.kind === 'daily') {
    return formatDaysList(spec.daysOfWeek) + ' ' + (spec.timeOfDay ?? '09:00');
  }
  if (spec.kind === 'weekly') {
    return '每' + formatDaysList(spec.daysOfWeek) + ' ' + (spec.timeOfDay ?? '09:00');
  }
  if (spec.kind === 'interval') {
    const mins = spec.intervalMinutes ?? 60;
    return mins >= 60 && mins % 60 === 0 ? '每 ' + (mins / 60) + ' 小时' : '每 ' + mins + ' 分钟';
  }
  if (spec.kind === 'once') {
    return spec.runAtMs ? '单次 ' + toLocalDateTimeInputValue(spec.runAtMs).replace('T', ' ') : '单次执行';
  }
  if (spec.kind === 'cron') {
    return 'Cron: ' + (spec.cron ?? '');
  }
  return spec.kind;
}
