import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claimDueSchedules,
  claimScheduleManual,
  completeScheduleRun,
  computeNextRunAtMs,
  createSchedule,
  cronMatchesZonedParts,
  deleteSchedule,
  describeScheduleSpec,
  getSchedule,
  getZonedParts,
  listSchedules,
  parseCronExpression,
  updateSchedule
} from '../src/schedule-store.mjs';
import { registerScheduleTools } from '../src/schedule-tools.mjs';
import {
  isScheduleManagementPrompt,
  resolveRoleWorkflows,
  scheduledTasksWorkflow,
  validateWorkflow
} from '../src/role-workflows.mjs';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { dispatchHostCommand } from '../src/host/command-dispatcher.mjs';
import { manifests } from '../src/host/session-environment.mjs';

test('cron parsing, matching, describeScheduleSpec, and computeNextRunAtMs cover all 5 schedule kinds', () => {
  // Invalid cron expressions fail closed
  assert.throws(() => parseCronExpression('0 9 * *'), /SCHEDULE_CRON_INVALID/);
  assert.throws(() => parseCronExpression('65 9 * * *'), /SCHEDULE_CRON_INVALID/);
  assert.throws(() => parseCronExpression('0 9 * JAN-FOO *'), /SCHEDULE_CRON_INVALID/);

  // 2026-12-24 08:30:00+08:00 (Thursday)
  const baseMs = Date.parse('2026-12-24T08:30:00+08:00');
  const tz = 'Asia/Shanghai';

  // Daily 09:00 -> same day 09:00
  const dailyNext = computeNextRunAtMs({ kind: 'daily', timeOfDay: '09:00', timezone: tz }, baseMs);
  assert.equal(dailyNext, Date.parse('2026-12-24T09:00:00+08:00'));
  assert.equal(describeScheduleSpec({ kind: 'daily', timeOfDay: '09:00', timezone: tz }), '每天 09:00');
  assert.equal(describeScheduleSpec({ kind: 'daily', timeOfDay: '09:00', daysOfWeek: [1, 2, 3, 4, 5], timezone: tz }), '工作日 09:00');

  // Weekly Friday 09:30 -> next day 2026-12-25 09:30
  const weeklyNext = computeNextRunAtMs({ kind: 'weekly', daysOfWeek: [5], timeOfDay: '09:30', timezone: tz }, baseMs);
  assert.equal(weeklyNext, Date.parse('2026-12-25T09:30:00+08:00'));
  assert.equal(describeScheduleSpec({ kind: 'weekly', daysOfWeek: [1, 4], timeOfDay: '09:30', timezone: tz }), '每周一、四 09:30');

  // Interval 45 min
  assert.equal(computeNextRunAtMs({ kind: 'interval', intervalMinutes: 45, timezone: tz }, baseMs), baseMs + 45 * 60_000);
  assert.equal(describeScheduleSpec({ kind: 'interval', intervalMinutes: 60, timezone: tz }), '每 1 小时');

  // Once future vs past
  const futureMs = baseMs + 3600_000;
  assert.equal(computeNextRunAtMs({ kind: 'once', runAtMs: futureMs, timezone: tz }, baseMs), futureMs);
  assert.equal(computeNextRunAtMs({ kind: 'once', runAtMs: baseMs - 1000, timezone: tz }, baseMs), null);

  // Cron weekdays 09:00 stepping over weekend
  const fridayAfternoon = Date.parse('2026-12-25T10:00:00+08:00');
  const cronWeekday = computeNextRunAtMs({ kind: 'cron', cron: '0 9 * * 1-5', timezone: tz }, fridayAfternoon);
  assert.equal(cronWeekday, Date.parse('2026-12-28T09:00:00+08:00'));

  // Cron DOM + DOW both non-wildcard -> OR semantics
  const parsedOr = parseCronExpression('0 9 15 * 1');
  const mondayNot15 = getZonedParts(Date.parse('2026-12-28T09:00:00+08:00'), tz);
  assert.equal(cronMatchesZonedParts(parsedOr, mondayNot15), true);
  const tuesday15 = getZonedParts(Date.parse('2026-12-15T09:00:00+08:00'), tz);
  assert.equal(cronMatchesZonedParts(parsedOr, tuesday15), true);
  const wednesday16 = getZonedParts(Date.parse('2026-12-16T09:00:00+08:00'), tz);
  assert.equal(cronMatchesZonedParts(parsedOr, wednesday16), false);

  // Cron year rollover (Jan 1)
  const dec31 = Date.parse('2026-12-31T23:50:00+08:00');
  const jan1 = computeNextRunAtMs({ kind: 'cron', cron: '0 8 1 JAN *', timezone: tz }, dec31);
  assert.equal(jan1, Date.parse('2027-01-01T08:00:00+08:00'));

  // Invalid timezone rejected
  assert.throws(() => computeNextRunAtMs({ kind: 'daily', timeOfDay: '09:00', timezone: 'Mars/Olympus' }, baseMs), /SCHEDULE_TIMEZONE_INVALID/);
});

test('schedule store enforces atomic claim-due, skip_missed, stale claim recovery, reuse_thread binding, and once auto-disable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-schedule-store-'));
  const schedulesPath = join(dir, 'schedules.json');
  try {
    const t0 = Date.parse('2026-12-24T08:00:00+08:00');
    await createSchedule(schedulesPath, {
      id: 'arxiv-watch',
      name: 'arXiv Watch',
      prompt: 'Check arXiv updates',
      kind: 'daily',
      timeOfDay: '09:00',
      timezone: 'Asia/Shanghai',
      unboundProject: true,
      threadMode: 'reuse_thread',
      catchUpPolicy: 'run_once'
    }, { now: () => t0 });

    await createSchedule(schedulesPath, {
      id: 'skip-missed-check',
      name: 'Skip Missed',
      prompt: 'Daily check',
      kind: 'daily',
      timeOfDay: '09:00',
      timezone: 'Asia/Shanghai',
      unboundProject: true,
      catchUpPolicy: 'skip_missed'
    }, { now: () => t0 });

    await createSchedule(schedulesPath, {
      id: 'one-shot',
      name: 'One Shot',
      prompt: 'Run once',
      kind: 'once',
      runAtMs: Date.parse('2026-12-24T09:00:00+08:00'),
      timezone: 'Asia/Shanghai',
      unboundProject: true
    }, { now: () => t0 });

    // Before due time -> nothing claimed
    const early = await claimDueSchedules(schedulesPath, { nowMs: Date.parse('2026-12-24T08:59:00+08:00') });
    assert.equal(early.claimed.length, 0);

    // 20 minutes late -> skip_missed skips, run_once and once get claimed
    const lateMs = Date.parse('2026-12-24T09:20:00+08:00');
    const due = await claimDueSchedules(schedulesPath, { nowMs: lateMs, maxClaims: 5 });
    assert.deepEqual(due.skipped.map((s) => s.id), ['skip-missed-check']);
    assert.deepEqual(due.claimed.map((c) => c.schedule.id).sort(), ['arxiv-watch', 'one-shot']);

    // Re-entrant claim must return empty
    const second = await claimDueSchedules(schedulesPath, { nowMs: lateMs, maxClaims: 5 });
    assert.equal(second.claimed.length, 0);

    // Manual claim while running throws SCHEDULE_BUSY
    const arxivClaim = due.claimed.find((c) => c.schedule.id === 'arxiv-watch');
    await assert.rejects(() => claimScheduleManual(schedulesPath, 'arxiv-watch', { nowMs: lateMs }), /SCHEDULE_BUSY/);

    // Complete run binds threadId on reuse_thread schedule
    const completed = await completeScheduleRun(schedulesPath, {
      id: 'arxiv-watch',
      claimId: arxivClaim.claimId,
      status: 'SUCCEEDED',
      runId: 'run-1',
      threadId: 'thread-watch-1',
      nowMs: lateMs + 60_000
    });
    assert.equal(completed.schedule.boundThreadId, 'thread-watch-1');
    assert.equal(completed.schedule.runCount, 1);
    assert.equal(completed.schedule.activeClaim, null);
    assert.equal(completed.schedule.nextRunAtMs, Date.parse('2026-12-25T09:00:00+08:00'));
    assert.equal(completed.schedule.recentRuns.length, 1);

    // Once schedule auto-disabled upon claim
    const onceClaim = due.claimed.find((c) => c.schedule.id === 'one-shot');
    await completeScheduleRun(schedulesPath, {
      id: 'one-shot',
      claimId: onceClaim.claimId,
      status: 'SUCCEEDED',
      nowMs: lateMs + 60_000
    });
    const onceAfter = await getSchedule(schedulesPath, 'one-shot');
    assert.equal(onceAfter.enabled, false);
    assert.equal(onceAfter.nextRunAtMs, null);

    // Stale claim with dead PID is automatically recovered
    await updateSchedule(schedulesPath, 'arxiv-watch', { enabled: true }, { now: () => lateMs + 60_000 });
    const manual = await claimScheduleManual(schedulesPath, 'arxiv-watch', { nowMs: lateMs + 120_000, ownerPid: 999_999 });
    assert.ok(manual.claimId);
    const recovered = await claimDueSchedules(schedulesPath, { nowMs: Date.parse('2026-12-25T09:01:00+08:00') });
    assert.deepEqual(recovered.claimed.map((c) => c.schedule.id).sort(), ['arxiv-watch', 'skip-missed-check']);
    const arxivRecovered = recovered.claimed.find((c) => c.schedule.id === 'arxiv-watch').schedule;
    assert.equal(arxivRecovered.recentRuns[0].status, 'CANCELLED');
    assert.equal(arxivRecovered.recentRuns[0].error, 'SCHEDULE_CLAIM_STALE_RECOVERED');

    const all = await listSchedules(schedulesPath);
    assert.equal(all.length, 3);
    const del = await deleteSchedule(schedulesPath, 'skip-missed-check');
    assert.equal(del.deleted, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('governed schedule.* tools enforce leases, emit full JSON preview, and guard workspace scope', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-schedule-tools-'));
  const wsA = await mkdtemp(join(tmpdir(), 'dda-sched-ws-a-'));
  const wsB = await mkdtemp(join(tmpdir(), 'dda-sched-ws-b-'));
  const schedulesPath = join(dir, 'schedules.json');
  try {
    let allowLease = false;
    let lastLeaseRequest;
    const leaseProvider = async ({ capability, request }) => {
      lastLeaseRequest = request;
      if (!allowLease) return undefined;
      return { id: `lease-${request.action}`, capability };
    };
    leaseProvider.canLease = () => true;

    const registry = createToolRegistry({ allowSideEffects: true });
    registerScheduleTools(registry, {
      schedulesPath,
      getWorkspaceRoot: () => wsA,
      getAccessMode: async () => 'REQUIRE_APPROVAL',
      leaseProvider
    });

    // List works read-only without lease
    const emptyList = await registry.invoke('schedule.list', {});
    assert.equal(emptyList.ok, true);
    assert.equal(emptyList.counts.total, 0);

    // Cross-workspace creation denied under REQUIRE_APPROVAL
    await assert.rejects(
      () => registry.invoke('schedule.create', {
        id: 'escape-ws',
        name: 'Outside WS',
        prompt: 'Inspect outside',
        kind: 'daily',
        timeOfDay: '09:00',
        workspacePath: wsB
      }),
      /SCHEDULE_WORKSPACE_OUTSIDE_SCOPE/
    );

    // Create without lease fails closed
    await assert.rejects(
      () => registry.invoke('schedule.create', {
        id: 'jepa-watch',
        name: 'JEPA Watch',
        prompt: '盯 arXiv 新投稿与 GitHub 代码放出',
        kind: 'daily',
        timeOfDay: '09:00',
        unboundProject: true,
        threadMode: 'reuse_thread'
      }),
      /SAFETY_LEASE_REQUIRED/
    );

    // Create with lease succeeds and supplies JSON content preview for approval card
    allowLease = true;
    const created = await registry.invoke('schedule.create', {
      id: 'jepa-watch',
      name: 'JEPA Watch',
      prompt: '盯 arXiv 新投稿与 GitHub 代码放出',
      kind: 'daily',
      timeOfDay: '09:00',
      unboundProject: true,
      threadMode: 'reuse_thread'
    });
    assert.equal(created.ok, true);
    assert.equal(created.schedule.id, 'jepa-watch');
    assert.equal(created.schedule.threadMode, 'reuse_thread');
    assert.equal(lastLeaseRequest.path, 'schedules/jepa-watch.json');
    const previewParsed = JSON.parse(lastLeaseRequest.content);
    assert.equal(previewParsed.name, 'JEPA Watch');
    assert.equal(previewParsed.prompt, '盯 arXiv 新投稿与 GitHub 代码放出');

    const fetched = await registry.invoke('schedule.get', { id: 'jepa-watch' });
    assert.equal(fetched.schedule.id, 'jepa-watch');

    const updated = await registry.invoke('schedule.update', { id: 'jepa-watch', enabled: false });
    assert.equal(updated.schedule.enabled, false);
    assert.equal(updated.schedule.nextRunAtMs, null);

    const deleted = await registry.invoke('schedule.delete', { id: 'jepa-watch' });
    assert.equal(deleted.deleted, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(wsA, { recursive: true, force: true });
    await rm(wsB, { recursive: true, force: true });
  }
});

test('scheduledTasksWorkflow matches natural language tracking/cron prompts without false positives', () => {
  assert.doesNotThrow(() => validateWorkflow(scheduledTasksWorkflow));
  assert.equal(isScheduleManagementPrompt('选 1，每天早上 9 点帮我盯 arXiv 新投稿'), true);
  assert.equal(isScheduleManagementPrompt('帮我创建一个定时任务，每周一巡检代码仓'), true);
  assert.equal(isScheduleManagementPrompt('设一个核查清单每天定时检查 GitHub 仓库'), true);
  assert.equal(isScheduleManagementPrompt('Please schedule a recurring task to check releases weekly'), true);
  assert.equal(isScheduleManagementPrompt('修复登录接口的 500 错误'), false);
  assert.equal(isScheduleManagementPrompt('查看一下 package.json 的依赖'), false);

  const resolved = resolveRoleWorkflows({
    manifests: manifests(),
    prompt: '每天早上 9 点帮我盯 arXiv 新投稿和 GitHub 动态'
  });
  assert.ok(resolved.executor?.refs.includes('schedule-workflows:scheduled-tasks'));
});

test('dispatchHostCommand schedule supports full host CRUD lifecycle', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-schedule-cli-host-'));
  const schedulesPath = join(dir, 'schedules.json');
  try {
    const created = await dispatchHostCommand('schedule', {
      args: ['create', '--schedules-path', schedulesPath, '--schedule-id', 'daily-check', '--name', 'Daily Check', '--prompt', 'Run read-only summary', '--schedule-kind', 'daily', '--time-of-day', '08:30', '--unbound-project']
    });
    assert.equal(created.ok, true);
    assert.equal(created.schedule.id, 'daily-check');

    const listed = await dispatchHostCommand('schedule', {
      args: ['list', '--schedules-path', schedulesPath]
    });
    assert.equal(listed.ok, true);
    assert.equal(listed.counts.total, 1);

    const disabled = await dispatchHostCommand('schedule', {
      args: ['disable', '--schedules-path', schedulesPath, '--schedule-id', 'daily-check']
    });
    assert.equal(disabled.ok, true);
    assert.equal(disabled.schedule.enabled, false);

    const enabled = await dispatchHostCommand('schedule', {
      args: ['enable', '--schedules-path', schedulesPath, '--schedule-id', 'daily-check']
    });
    assert.equal(enabled.ok, true);
    assert.equal(enabled.schedule.enabled, true);

    const deleted = await dispatchHostCommand('schedule', {
      args: ['delete', '--schedules-path', schedulesPath, '--schedule-id', 'daily-check']
    });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
