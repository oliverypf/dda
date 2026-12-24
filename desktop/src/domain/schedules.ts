import type { ReasoningEffort } from './reasoning-effort';
import type {
  RuntimeScheduleCatchUpPolicy,
  RuntimeScheduleKind,
  RuntimeScheduleRecord,
  RuntimeScheduleRunStatus,
  RuntimeScheduleThreadMode
} from './models';

export interface ScheduleTemplate {
  templateId: string;
  idPrefix: string;
  name: string;
  description: string;
  kind: RuntimeScheduleKind;
  timeOfDay?: string;
  daysOfWeek?: number[];
  intervalMinutes?: number;
  cron?: string;
  threadMode: RuntimeScheduleThreadMode;
  catchUpPolicy: RuntimeScheduleCatchUpPolicy;
  unboundProject: boolean;
  prompt: string;
}

export const SCHEDULE_WEEKDAYS: ReadonlyArray<{ value: number; short: string; label: string }> = [
  { value: 1, short: '一', label: '周一' },
  { value: 2, short: '二', label: '周二' },
  { value: 3, short: '三', label: '周三' },
  { value: 4, short: '四', label: '周四' },
  { value: 5, short: '五', label: '周五' },
  { value: 6, short: '六', label: '周六' },
  { value: 0, short: '日', label: '周日' }
];

export const SCHEDULE_TEMPLATES: readonly ScheduleTemplate[] = [
  {
    templateId: 'research-watch',
    idPrefix: 'research-watch',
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
    idPrefix: 'repo-health',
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
    idPrefix: 'weekly-summary',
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

export interface ScheduleFormDraft {
  mode: 'create' | 'edit';
  scheduleId?: string;
  name: string;
  description: string;
  prompt: string;
  kind: RuntimeScheduleKind;
  timeOfDay: string;
  daysOfWeek: number[];
  intervalMinutes: string;
  runAtLocal: string;
  cron: string;
  timezone: string;
  workspaceTarget: string; // '__projectless__' or absolute path
  threadMode: RuntimeScheduleThreadMode;
  catchUpPolicy: RuntimeScheduleCatchUpPolicy;
  model: string;
  reasoningEffort: string;
  enabled: boolean;
}

export const defaultScheduleTimezone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

const pad2 = (n: number): string => String(n).padStart(2, '0');

export const toLocalDateTimeInputValue = (epochMs: number): string => {
  const date = new Date(epochMs);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

export const createEmptyScheduleDraft = (defaultWorkspacePath = ''): ScheduleFormDraft => ({
  mode: 'create',
  name: '',
  description: '',
  prompt: '',
  kind: 'daily',
  timeOfDay: '09:00',
  daysOfWeek: [1, 2, 3, 4, 5],
  intervalMinutes: '60',
  runAtLocal: toLocalDateTimeInputValue(Date.now() + 3600_000),
  cron: '0 9 * * 1-5',
  timezone: defaultScheduleTimezone(),
  workspaceTarget: defaultWorkspacePath.trim() || '__projectless__',
  threadMode: 'new_thread',
  catchUpPolicy: 'run_once',
  model: '',
  reasoningEffort: '',
  enabled: true
});

export const createDraftFromTemplate = (
  template: ScheduleTemplate,
  defaultWorkspacePath = ''
): ScheduleFormDraft => ({
  mode: 'create',
  name: template.name,
  description: template.description,
  prompt: template.prompt,
  kind: template.kind,
  timeOfDay: template.timeOfDay ?? '09:00',
  daysOfWeek: template.daysOfWeek ? template.daysOfWeek.slice() : [1, 2, 3, 4, 5],
  intervalMinutes: String(template.intervalMinutes ?? 60),
  runAtLocal: toLocalDateTimeInputValue(Date.now() + 3600_000),
  cron: template.cron ?? '0 9 * * 1-5',
  timezone: defaultScheduleTimezone(),
  workspaceTarget: template.unboundProject || !defaultWorkspacePath.trim()
    ? '__projectless__'
    : defaultWorkspacePath.trim(),
  threadMode: template.threadMode,
  catchUpPolicy: template.catchUpPolicy,
  model: '',
  reasoningEffort: '',
  enabled: true
});

export const createDraftFromSchedule = (record: RuntimeScheduleRecord): ScheduleFormDraft => ({
  mode: 'edit',
  scheduleId: record.id,
  name: record.name,
  description: record.description ?? '',
  prompt: record.prompt ?? '',
  kind: record.schedule.kind,
  timeOfDay: record.schedule.timeOfDay ?? '09:00',
  daysOfWeek: Array.isArray(record.schedule.daysOfWeek) ? record.schedule.daysOfWeek.slice() : [1, 2, 3, 4, 5],
  intervalMinutes: String(record.schedule.intervalMinutes ?? 60),
  runAtLocal: record.schedule.runAtMs
    ? toLocalDateTimeInputValue(record.schedule.runAtMs)
    : toLocalDateTimeInputValue(Date.now() + 3600_000),
  cron: record.schedule.cron ?? '0 9 * * 1-5',
  timezone: record.schedule.timezone || defaultScheduleTimezone(),
  workspaceTarget: record.unboundProject || !record.workspacePath ? '__projectless__' : record.workspacePath,
  threadMode: record.threadMode ?? 'new_thread',
  catchUpPolicy: record.catchUpPolicy ?? 'run_once',
  model: record.model ?? '',
  reasoningEffort: record.reasoningEffort ?? '',
  enabled: record.enabled !== false
});

export function buildSchedulePayloadFromDraft(draft: ScheduleFormDraft):
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; error: string } {
  const name = draft.name.trim();
  const prompt = draft.prompt.trim();
  if (!name) return { ok: false, error: '请填写定时任务名称。' };
  if (name.length > 120) return { ok: false, error: '定时任务名称不能超过 120 个字符。' };
  if (!prompt) return { ok: false, error: '请填写到期时要执行的任务需求（Prompt）。' };
  if (prompt.length > 8000) return { ok: false, error: '任务需求不能超过 8000 个字符。' };

  const timezone = draft.timezone.trim() || defaultScheduleTimezone();
  let schedule: Record<string, unknown>;

  if (draft.kind === 'daily') {
    const timeOfDay = draft.timeOfDay.trim();
    if (!/^([01]\d|2[0-3]):([0-5]\d)$/u.test(timeOfDay)) {
      return { ok: false, error: '请选择有效的执行时间（HH:MM）。' };
    }
    const days = [...new Set(draft.daysOfWeek)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
    schedule = {
      kind: 'daily',
      timeOfDay,
      ...(days.length > 0 && days.length < 7 ? { daysOfWeek: days } : {}),
      timezone
    };
  } else if (draft.kind === 'weekly') {
    const timeOfDay = draft.timeOfDay.trim();
    if (!/^([01]\d|2[0-3]):([0-5]\d)$/u.test(timeOfDay)) {
      return { ok: false, error: '请选择有效的执行时间（HH:MM）。' };
    }
    const days = [...new Set(draft.daysOfWeek)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6).sort((a, b) => a - b);
    if (days.length === 0) {
      return { ok: false, error: '每周定时至少选择一天。' };
    }
    schedule = {
      kind: 'weekly',
      daysOfWeek: days,
      timeOfDay,
      timezone
    };
  } else if (draft.kind === 'interval') {
    const intervalMinutes = Number(draft.intervalMinutes);
    if (!Number.isInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 43200) {
      return { ok: false, error: '间隔分钟数必须是 1 到 43200 之间的整数。' };
    }
    schedule = {
      kind: 'interval',
      intervalMinutes,
      timezone
    };
  } else if (draft.kind === 'once') {
    const parsed = Date.parse(draft.runAtLocal);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return { ok: false, error: '请选择有效的单次执行时间。' };
    }
    schedule = {
      kind: 'once',
      runAtMs: Math.trunc(parsed),
      timezone
    };
  } else {
    const cron = draft.cron.trim().replace(/\s+/gu, ' ');
    if (cron.split(' ').length !== 5) {
      return { ok: false, error: 'Cron 表达式必须包含 5 段（分 时 日 月 星期），例如 0 9 * * 1-5。' };
    }
    schedule = {
      kind: 'cron',
      cron,
      timezone
    };
  }

  const unboundProject = draft.workspaceTarget === '__projectless__' || !draft.workspaceTarget.trim();
  const payload: Record<string, unknown> = {
    name,
    description: draft.description.trim(),
    prompt,
    schedule,
    workspacePath: unboundProject ? '' : draft.workspaceTarget.trim(),
    unboundProject,
    threadMode: draft.threadMode,
    catchUpPolicy: draft.catchUpPolicy,
    enabled: draft.enabled
  };
  if (draft.model.trim()) payload.model = draft.model.trim();
  if (draft.reasoningEffort.trim()) payload.reasoningEffort = draft.reasoningEffort.trim() as ReasoningEffort;
  return { ok: true, payload };
}

export const scheduleRunStatusLabel = (status?: RuntimeScheduleRunStatus): string => {
  switch (status) {
    case 'RUNNING': return '运行中';
    case 'SUCCEEDED': return '已完成';
    case 'FAILED': return '失败';
    case 'CANCELLED': return '已取消';
    case 'SKIPPED': return '已跳过';
    default: return '尚未执行';
  }
};

export const scheduleRunStatusTone = (status?: RuntimeScheduleRunStatus): string => {
  switch (status) {
    case 'RUNNING': return 'running';
    case 'SUCCEEDED': return 'ok';
    case 'FAILED': return 'failed';
    case 'CANCELLED': return 'muted';
    case 'SKIPPED': return 'pending';
    default: return 'muted';
  }
};

export const formatScheduleTimestamp = (epochMs?: number | null): string => {
  if (typeof epochMs !== 'number' || !Number.isFinite(epochMs) || epochMs <= 0) return '—';
  const date = new Date(epochMs);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
};

export const formatNextRunCountdown = (nextRunAtMs?: number | null, nowMs = Date.now()): string => {
  if (typeof nextRunAtMs !== 'number' || !Number.isFinite(nextRunAtMs) || nextRunAtMs <= 0) {
    return '未安排';
  }
  const diffMs = nextRunAtMs - nowMs;
  if (diffMs <= 0) return '即将执行';
  const diffMinutes = Math.ceil(diffMs / 60_000);
  if (diffMinutes < 60) return `${diffMinutes} 分钟后`;
  const diffHours = Math.floor(diffMinutes / 60);
  const remainMinutes = diffMinutes % 60;
  if (diffHours < 24) {
    return remainMinutes > 0 ? `${diffHours} 小时 ${remainMinutes} 分钟后` : `${diffHours} 小时后`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return `${diffDays} 天后`;
};
