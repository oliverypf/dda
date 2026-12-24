import { describe, expect, it } from 'vitest';
import {
  SCHEDULE_TEMPLATES,
  buildSchedulePayloadFromDraft,
  createDraftFromSchedule,
  createDraftFromTemplate,
  createEmptyScheduleDraft,
  formatNextRunCountdown,
  scheduleRunStatusLabel
} from './schedules';

describe('schedules domain helpers', () => {
  it('validates and builds payloads from templates and drafts', () => {
    const research = SCHEDULE_TEMPLATES.find((tpl) => tpl.templateId === 'research-watch')!;
    const draft = createDraftFromTemplate(research, 'C:/repo');
    expect(draft.workspaceTarget).toBe('__projectless__');
    expect(draft.threadMode).toBe('reuse_thread');

    const built = buildSchedulePayloadFromDraft(draft);
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.payload.unboundProject).toBe(true);
      expect(built.payload.threadMode).toBe('reuse_thread');
      expect((built.payload.schedule as { kind: string }).kind).toBe('daily');
    }

    const empty = createEmptyScheduleDraft();
    expect(buildSchedulePayloadFromDraft(empty).ok).toBe(false);

    const badWeekly = { ...createEmptyScheduleDraft(), name: 'W', prompt: 'P', kind: 'weekly' as const, daysOfWeek: [] };
    expect(buildSchedulePayloadFromDraft(badWeekly).ok).toBe(false);

    const badCron = { ...createEmptyScheduleDraft(), name: 'C', prompt: 'P', kind: 'cron' as const, cron: '0 9 * *' };
    expect(buildSchedulePayloadFromDraft(badCron).ok).toBe(false);

    const validInterval = { ...createEmptyScheduleDraft('C:/proj'), name: 'I', prompt: 'Check', kind: 'interval' as const, intervalMinutes: '30' };
    const builtInterval = buildSchedulePayloadFromDraft(validInterval);
    expect(builtInterval.ok).toBe(true);
    if (builtInterval.ok) {
      expect(builtInterval.payload.unboundProject).toBe(false);
      expect(builtInterval.payload.workspacePath).toBe('C:/proj');
      expect((builtInterval.payload.schedule as { intervalMinutes: number }).intervalMinutes).toBe(30);
    }
  });

  it('round-trips schedule record to edit draft and formats countdown/status labels', () => {
    const draft = createDraftFromSchedule({
      id: 'watch-1',
      name: 'Watch',
      description: 'desc',
      prompt: 'Check',
      schedule: { kind: 'cron', cron: '0 9 * * 1-5', timezone: 'Asia/Shanghai' },
      scheduleSummary: 'Cron (0 9 * * 1-5)',
      workspacePath: '',
      unboundProject: true,
      threadMode: 'reuse_thread',
      catchUpPolicy: 'skip_missed',
      enabled: true,
      createdAtMs: 1000,
      updatedAtMs: 2000,
      nextRunAtMs: 3600_000,
      running: false,
      runCount: 2
    });
    expect(draft.mode).toBe('edit');
    expect(draft.scheduleId).toBe('watch-1');
    expect(draft.cron).toBe('0 9 * * 1-5');
    expect(draft.workspaceTarget).toBe('__projectless__');

    expect(formatNextRunCountdown(null, 1000)).toBe('未安排');
    expect(formatNextRunCountdown(1000, 1000)).toBe('即将执行');
    expect(formatNextRunCountdown(1000 + 25 * 60_000, 1000)).toBe('25 分钟后');
    expect(formatNextRunCountdown(1000 + 125 * 60_000, 1000)).toBe('2 小时 5 分钟后');
    expect(formatNextRunCountdown(1000 + 48 * 3600_000, 1000)).toBe('2 天后');
    expect(scheduleRunStatusLabel('RUNNING')).toBe('运行中');
    expect(scheduleRunStatusLabel('SUCCEEDED')).toBe('已完成');
    expect(scheduleRunStatusLabel('SKIPPED')).toBe('已跳过');
  });
});
