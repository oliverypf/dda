import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  computeNextScheduleRunAtMs,
  DueScheduleDecision,
  evaluateDueSchedules,
  ScheduleCreateInput,
  ScheduleRecord,
  ScheduleRunHistoryEntry,
  ScheduleSpec
} from '@dda/workbench-shared';
import { resolveDataRoot } from './LocalDataRoot';
import { publishText } from './LocalFileIO';

const MAX_SCHEDULES: number = 128;
const MAX_RECENT_RUNS: number = 20;

export interface ScheduleUpdatePatch {
  name?: string;
  description?: string;
  prompt?: string;
  enabled?: boolean;
  schedule?: ScheduleSpec;
  projectId?: string;
  threadMode?: string;
  catchUpPolicy?: string;
  boundThreadId?: string;
  model?: string;
  reasoningEffort?: string;
}

interface SchedulesFilePayload {
  schemaVersion: string;
  schedules: ScheduleRecord[];
}

function generateScheduleId(name: string): string {
  const slug = (name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  const suffix = util.generateRandomUUID().replace(/-/g, '').slice(0, 8);
  return slug ? 'sched-' + slug + '-' + suffix : 'sched-' + suffix;
}

function cloneRecord(rec: ScheduleRecord): ScheduleRecord {
  const recent: ScheduleRunHistoryEntry[] = [];
  if (Array.isArray(rec.recentRuns)) {
    for (let i = 0; i < rec.recentRuns.length; i += 1) {
      const r = rec.recentRuns[i];
      recent.push({
        runId: r.runId,
        threadId: r.threadId,
        status: r.status,
        startedAtMs: r.startedAtMs,
        finishedAtMs: r.finishedAtMs,
        summary: r.summary
      });
    }
  }
  const spec: ScheduleSpec = {
    kind: rec.schedule.kind,
    timeOfDay: rec.schedule.timeOfDay,
    daysOfWeek: rec.schedule.daysOfWeek ? rec.schedule.daysOfWeek.slice() : undefined,
    intervalMinutes: rec.schedule.intervalMinutes,
    runAtMs: rec.schedule.runAtMs,
    cron: rec.schedule.cron,
    timezone: rec.schedule.timezone
  };
  return {
    id: rec.id,
    name: rec.name,
    description: rec.description,
    prompt: rec.prompt,
    enabled: rec.enabled,
    schedule: spec,
    projectId: rec.projectId,
    threadMode: rec.threadMode,
    catchUpPolicy: rec.catchUpPolicy,
    boundThreadId: rec.boundThreadId,
    model: rec.model,
    reasoningEffort: rec.reasoningEffort,
    nextRunAtMs: rec.nextRunAtMs,
    lastRunAtMs: rec.lastRunAtMs,
    lastStatus: rec.lastStatus,
    lastSummary: rec.lastSummary,
    lastThreadId: rec.lastThreadId,
    recentRuns: recent,
    createdAtMs: rec.createdAtMs,
    updatedAtMs: rec.updatedAtMs
  };
}

export class LocalScheduleStore {
  private readonly context: common.UIAbilityContext;
  private static writeQueue: Promise<void> = Promise.resolve();

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private directory(): string {
    return resolveDataRoot(this.context);
  }

  private filePath(): string {
    return this.directory() + '/schedules.json';
  }

  private async readAllInternal(): Promise<ScheduleRecord[]> {
    await LocalScheduleStore.writeQueue;
    try {
      const raw = await fs.readText(this.filePath());
      const parsed = JSON.parse(raw) as SchedulesFilePayload;
      if (parsed && Array.isArray(parsed.schedules)) {
        return parsed.schedules.map(cloneRecord);
      }
      return [];
    } catch (err) {
      if ((err as BusinessError).code === 13900002) {
        return [];
      }
      return [];
    }
  }

  private writeAllInternal(records: ScheduleRecord[]): Promise<void> {
    const payload: SchedulesFilePayload = {
      schemaVersion: '1.0',
      schedules: records.slice(0, MAX_SCHEDULES)
    };
    const data = JSON.stringify(payload);
    const dir = this.directory();
    const target = this.filePath();
    const task = LocalScheduleStore.writeQueue.then(() => publishText(dir, target, data, true));
    LocalScheduleStore.writeQueue = task.catch(() => {});
    return task;
  }

  async list(): Promise<ScheduleRecord[]> {
    return this.readAllInternal();
  }

  async get(id: string): Promise<ScheduleRecord | undefined> {
    const all = await this.readAllInternal();
    return all.find((item: ScheduleRecord) => item.id === id);
  }

  async create(input: ScheduleCreateInput, nowMs: number = Date.now()): Promise<ScheduleRecord> {
    const all = await this.readAllInternal();
    if (all.length >= MAX_SCHEDULES) {
      throw new Error('定时任务数量已达上限（' + MAX_SCHEDULES + ' 条）。');
    }
    const cleanName = (input.name ?? '').trim().slice(0, 120);
    const cleanPrompt = (input.prompt ?? '').trim().slice(0, 8000);
    if (!cleanName || !cleanPrompt) {
      throw new Error('定时任务名称与 Prompt 均不能为空。');
    }
    const id = input.id && /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/.test(input.id)
      ? input.id
      : generateScheduleId(cleanName);
    if (all.some((r: ScheduleRecord) => r.id === id)) {
      throw new Error('定时任务 ID 已存在：' + id);
    }
    const nextRunAtMs = input.enabled ? computeNextScheduleRunAtMs(input.schedule, nowMs) : undefined;
    const record: ScheduleRecord = {
      id: id,
      name: cleanName,
      description: (input.description ?? '').trim().slice(0, 500),
      prompt: cleanPrompt,
      enabled: input.enabled,
      schedule: {
        kind: input.schedule.kind,
        timeOfDay: input.schedule.timeOfDay,
        daysOfWeek: input.schedule.daysOfWeek ? input.schedule.daysOfWeek.slice() : undefined,
        intervalMinutes: input.schedule.intervalMinutes,
        runAtMs: input.schedule.runAtMs,
        cron: input.schedule.cron,
        timezone: input.schedule.timezone || 'UTC'
      },
      projectId: input.projectId || '__projectless__',
      threadMode: input.threadMode === 'reuse_thread' ? 'reuse_thread' : 'new_thread',
      catchUpPolicy: input.catchUpPolicy === 'skip_missed' ? 'skip_missed' : 'run_once',
      model: input.model?.trim() || undefined,
      reasoningEffort: input.reasoningEffort?.trim() || undefined,
      nextRunAtMs: nextRunAtMs,
      recentRuns: [],
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    const next = [record].concat(all);
    await this.writeAllInternal(next);
    return cloneRecord(record);
  }

  async update(id: string, patch: ScheduleUpdatePatch, nowMs: number = Date.now()): Promise<ScheduleRecord> {
    const all = await this.readAllInternal();
    const idx = all.findIndex((item: ScheduleRecord) => item.id === id);
    if (idx < 0) {
      throw new Error('未找到定时任务：' + id);
    }
    const existing = all[idx];
    const nextSpec = patch.schedule ?? existing.schedule;
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
    const scheduleChanged = patch.schedule !== undefined || patch.enabled !== undefined;
    const updated: ScheduleRecord = {
      id: existing.id,
      name: patch.name !== undefined ? patch.name.trim().slice(0, 120) : existing.name,
      description: patch.description !== undefined ? patch.description.trim().slice(0, 500) : existing.description,
      prompt: patch.prompt !== undefined ? patch.prompt.trim().slice(0, 8000) : existing.prompt,
      enabled: nextEnabled,
      schedule: nextSpec,
      projectId: patch.projectId !== undefined ? patch.projectId : existing.projectId,
      threadMode: patch.threadMode !== undefined ? patch.threadMode : existing.threadMode,
      catchUpPolicy: patch.catchUpPolicy !== undefined ? patch.catchUpPolicy : existing.catchUpPolicy,
      boundThreadId: patch.boundThreadId !== undefined ? patch.boundThreadId : existing.boundThreadId,
      model: patch.model !== undefined ? (patch.model.trim() || undefined) : existing.model,
      reasoningEffort: patch.reasoningEffort !== undefined ? (patch.reasoningEffort.trim() || undefined) : existing.reasoningEffort,
      nextRunAtMs: scheduleChanged
        ? (nextEnabled ? computeNextScheduleRunAtMs(nextSpec, nowMs) : undefined)
        : existing.nextRunAtMs,
      lastRunAtMs: existing.lastRunAtMs,
      lastStatus: existing.lastStatus,
      lastSummary: existing.lastSummary,
      lastThreadId: existing.lastThreadId,
      recentRuns: existing.recentRuns,
      createdAtMs: existing.createdAtMs,
      updatedAtMs: nowMs
    };
    if (!updated.name || !updated.prompt) {
      throw new Error('定时任务名称与 Prompt 均不能为空。');
    }
    all[idx] = updated;
    await this.writeAllInternal(all);
    return cloneRecord(updated);
  }

  async remove(id: string): Promise<boolean> {
    const all = await this.readAllInternal();
    const filtered = all.filter((item: ScheduleRecord) => item.id !== id);
    if (filtered.length === all.length) { return false; }
    await this.writeAllInternal(filtered);
    return true;
  }

  async markRunStarted(id: string, threadId: string, runId: string,
    startedAtMs: number = Date.now()): Promise<ScheduleRecord | undefined> {
    const all = await this.readAllInternal();
    const idx = all.findIndex((item: ScheduleRecord) => item.id === id);
    if (idx < 0) { return undefined; }
    const rec = all[idx];
    const entry: ScheduleRunHistoryEntry = {
      runId: runId,
      threadId: threadId,
      status: 'RUNNING',
      startedAtMs: startedAtMs
    };
    rec.lastRunAtMs = startedAtMs;
    rec.lastStatus = 'RUNNING';
    rec.lastThreadId = threadId;
    if (rec.threadMode === 'reuse_thread') {
      rec.boundThreadId = threadId;
    }
    rec.nextRunAtMs = rec.enabled ? computeNextScheduleRunAtMs(rec.schedule, startedAtMs) : undefined;
    if (rec.schedule.kind === 'once') {
      rec.enabled = false;
      rec.nextRunAtMs = undefined;
    }
    rec.recentRuns = [entry].concat(rec.recentRuns).slice(0, MAX_RECENT_RUNS);
    rec.updatedAtMs = startedAtMs;
    all[idx] = rec;
    await this.writeAllInternal(all);
    return cloneRecord(rec);
  }

  async markRunFinished(id: string, runId: string, status: string, summary: string,
    finishedAtMs: number = Date.now()): Promise<ScheduleRecord | undefined> {
    const all = await this.readAllInternal();
    const idx = all.findIndex((item: ScheduleRecord) => item.id === id);
    if (idx < 0) { return undefined; }
    const rec = all[idx];
    rec.lastStatus = status;
    rec.lastSummary = summary.slice(0, 300);
    rec.updatedAtMs = finishedAtMs;
    for (let i = 0; i < rec.recentRuns.length; i += 1) {
      if (rec.recentRuns[i].runId === runId || (i === 0 && rec.recentRuns[i].status === 'RUNNING')) {
        rec.recentRuns[i].status = status;
        rec.recentRuns[i].finishedAtMs = finishedAtMs;
        rec.recentRuns[i].summary = summary.slice(0, 300);
        break;
      }
    }
    all[idx] = rec;
    await this.writeAllInternal(all);
    return cloneRecord(rec);
  }

  async pollDueSchedules(nowMs: number = Date.now()): Promise<ScheduleRecord[]> {
    const all = await this.readAllInternal();
    const decisions: DueScheduleDecision[] = evaluateDueSchedules(all, nowMs);
    if (decisions.length === 0) { return []; }
    const toRun: ScheduleRecord[] = [];
    let dirty = false;
    for (let d = 0; d < decisions.length; d += 1) {
      const dec = decisions[d];
      const idx = all.findIndex((item: ScheduleRecord) => item.id === dec.schedule.id);
      if (idx < 0) { continue; }
      if (dec.action === 'skip') {
        all[idx].lastStatus = 'SKIPPED';
        all[idx].lastSummary = '错过执行窗口，已按策略跳过';
        all[idx].nextRunAtMs = dec.nextRunAtMs;
        if (all[idx].schedule.kind === 'once') { all[idx].enabled = false; }
        all[idx].updatedAtMs = nowMs;
        const skippedEntry: ScheduleRunHistoryEntry = {
          runId: 'skip-' + nowMs,
          threadId: '',
          status: 'SKIPPED',
          startedAtMs: nowMs,
          finishedAtMs: nowMs,
          summary: '错过执行窗口，已按策略跳过'
        };
        all[idx].recentRuns = [skippedEntry].concat(all[idx].recentRuns).slice(0, MAX_RECENT_RUNS);
        dirty = true;
      } else {
        toRun.push(cloneRecord(all[idx]));
      }
    }
    if (dirty) {
      await this.writeAllInternal(all);
    }
    return toRun;
  }
}
