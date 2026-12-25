import { util } from '@kit.ArkTS';
import { StoredTaskDiagnosticReport } from '@dda/workbench-shared';

export interface SubagentTaskSpec {
  label: string;
  prompt: string;
  targetPaths?: string[];
  readOnly?: boolean;
}

export interface SubagentRunRecord {
  id: string;
  label: string;
  prompt: string;
  readOnly: boolean;
  allowedPathRoots: string[];
  status: string; // 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED'
  output: string;
  error?: string;
  startedAtMs: number;
  finishedAtMs?: number;
}

export type SubagentExecutor = (record: SubagentRunRecord, isCancelled: () => boolean) => Promise<string>;

export function normalizeAllowedPathRoots(targetPaths?: string[]): string[] {
  if (!targetPaths || targetPaths.length === 0) {
    return [];
  }
  const roots: string[] = [];
  for (let i = 0; i < targetPaths.length; i += 1) {
    const raw = (targetPaths[i] ?? '').trim();
    if (!raw) { continue; }
    const norm = raw.startsWith('/') ? raw : '/' + raw;
    if (roots.indexOf(norm) < 0) { roots.push(norm); }
    const slash = norm.lastIndexOf('/');
    const parent = slash > 0 ? norm.slice(0, slash) : '/';
    if (parent !== '/' && roots.indexOf(parent) < 0) {
      roots.push(parent);
    }
  }
  return roots;
}

export function isPathAllowedByRoots(path: string, allowedRoots: string[]): boolean {
  if (allowedRoots.length === 0) { return true; }
  const norm = path.startsWith('/') ? path : '/' + path;
  for (let i = 0; i < allowedRoots.length; i += 1) {
    const root = allowedRoots[i].replace(/\/+$/, '');
    if (norm === root || norm.indexOf(root + '/') === 0) {
      return true;
    }
  }
  return false;
}

export function buildDiagnosisSubagentSystemPrompt(report: StoredTaskDiagnosticReport,
  symptom: string, depth: string): string {
  return 'You are a strictly READ-ONLY diagnostic subagent inside DDA HarmonyOS Workbench.\n' +
    'Rules:\n' +
    '1. Never modify, create, rename, or delete any file.\n' +
    '2. Cite exact files, line numbers, error codes, and log excerpts as evidence.\n' +
    '3. Distinguish confirmed root causes from hypotheses.\n' +
    '4. End with actionable RSI / fix recommendations.\n' +
    'Depth: ' + (depth === 'deep' ? 'deep' : 'standard') + '\n' +
    (symptom.trim() ? ('User symptom: ' + symptom.trim() + '\n') : '') +
    'Redacted task diagnostic report:\n' + JSON.stringify(report);
}

export class LocalSubagentManager {
  private readonly records: Map<string, SubagentRunRecord> = new Map<string, SubagentRunRecord>();
  private readonly cancelled: Set<string> = new Set<string>();
  private readonly promises: Map<string, Promise<SubagentRunRecord>> = new Map<string, Promise<SubagentRunRecord>>();

  async runParallel(tasks: SubagentTaskSpec[], executor: SubagentExecutor): Promise<SubagentRunRecord[]> {
    const capped = tasks.slice(0, 4);
    const created: SubagentRunRecord[] = [];
    for (let i = 0; i < capped.length; i += 1) {
      const spec = capped[i];
      const id = 'sub-' + util.generateRandomUUID().replace(/-/g, '').slice(0, 10);
      const record: SubagentRunRecord = {
        id: id,
        label: (spec.label ?? '').trim() || ('子代理-' + (i + 1)),
        prompt: (spec.prompt ?? '').trim(),
        readOnly: spec.readOnly !== false,
        allowedPathRoots: normalizeAllowedPathRoots(spec.targetPaths),
        status: 'RUNNING',
        output: '',
        startedAtMs: Date.now()
      };
      this.records.set(id, record);
      created.push(record);
    }

    const concurrency = Math.min(3, created.length);
    let nextIdx = 0;
    const worker = async (): Promise<void> => {
      while (nextIdx < created.length) {
        const rec = created[nextIdx++];
        const job = this.executeOne(rec, executor);
        this.promises.set(rec.id, job);
        await job;
      }
    };
    const workers: Array<Promise<void>> = [];
    for (let w = 0; w < concurrency; w += 1) {
      workers.push(worker());
    }
    await Promise.all(workers);
    return created.map((r: SubagentRunRecord): SubagentRunRecord => this.records.get(r.id) ?? r);
  }

  private async executeOne(record: SubagentRunRecord, executor: SubagentExecutor): Promise<SubagentRunRecord> {
    if (this.cancelled.has(record.id)) {
      record.status = 'INTERRUPTED';
      record.finishedAtMs = Date.now();
      return record;
    }
    try {
      const output = await executor(record, (): boolean => this.cancelled.has(record.id));
      if (this.cancelled.has(record.id)) {
        record.status = 'INTERRUPTED';
      } else {
        record.status = 'SUCCEEDED';
        record.output = output.slice(0, 12000);
      }
    } catch (err) {
      record.status = this.cancelled.has(record.id) ? 'INTERRUPTED' : 'FAILED';
      record.error = (err as Error).message ?? '子代理执行失败';
    }
    record.finishedAtMs = Date.now();
    this.records.set(record.id, record);
    return record;
  }

  async wait(ids: string[]): Promise<SubagentRunRecord[]> {
    const out: SubagentRunRecord[] = [];
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i];
      const pending = this.promises.get(id);
      if (pending) {
        await pending;
      }
      const rec = this.records.get(id);
      if (rec) { out.push(rec); }
    }
    return out;
  }

  async followup(id: string, prompt: string, executor: SubagentExecutor): Promise<SubagentRunRecord | undefined> {
    const existing = this.records.get(id);
    if (!existing) { return undefined; }
    const followRec: SubagentRunRecord = {
      id: existing.id,
      label: existing.label,
      prompt: 'Prior output:\n' + existing.output.slice(0, 3000) + '\n\nFollow-up:\n' + prompt,
      readOnly: existing.readOnly,
      allowedPathRoots: existing.allowedPathRoots.slice(),
      status: 'RUNNING',
      output: existing.output,
      startedAtMs: Date.now()
    };
    this.cancelled.delete(id);
    this.records.set(id, followRec);
    return this.executeOne(followRec, executor);
  }

  interrupt(ids: string[]): string[] {
    const hit: string[] = [];
    for (let i = 0; i < ids.length; i += 1) {
      if (this.records.has(ids[i])) {
        this.cancelled.add(ids[i]);
        const rec = this.records.get(ids[i])!;
        if (rec.status === 'RUNNING') {
          rec.status = 'INTERRUPTED';
          rec.finishedAtMs = Date.now();
        }
        hit.push(ids[i]);
      }
    }
    return hit;
  }

  integrate(ids: string[]): string {
    const targetIds = ids.length > 0 ? ids : Array.from(this.records.keys());
    const sections: string[] = [];
    for (let i = 0; i < targetIds.length; i += 1) {
      const rec = this.records.get(targetIds[i]);
      if (!rec) { continue; }
      sections.push('### ' + rec.label + ' (' + rec.id + ' · ' + rec.status + ')\n' +
        (rec.output || rec.error || '（无输出）'));
    }
    return sections.length > 0 ? sections.join('\n\n') : '当前没有可合并的子代理结果。';
  }
}
