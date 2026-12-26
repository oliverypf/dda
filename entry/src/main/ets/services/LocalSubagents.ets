import { util } from '@kit.ArkTS';
import { buildHarmonyTaxonomyPlaybook, StoredTaskDiagnosticReport } from '@dda/workbench-shared';

export interface SubagentChatMessage {
  role: string;
  content: string;
}

export interface SubagentFinding {
  id: string;
  subagentId: string;
  label: string;
  topic: string;
  summary: string;
  createdAtMs: number;
}

export interface SubagentTaskSpec {
  id?: string;
  label: string;
  role?: string;
  prompt: string;
  targetPaths?: string[];
  readOnly?: boolean;
  dependsOn?: string[];
}

export interface SubagentRunRecord {
  id: string;
  label: string;
  role?: string;
  prompt: string;
  readOnly: boolean;
  allowedPathRoots: string[];
  dependsOn: string[];
  status: string; // 'WAITING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'INTERRUPTED' | 'SKIPPED'
  output: string;
  error?: string;
  toolCallsCount: number;
  messages: SubagentChatMessage[];
  startedAtMs: number;
  finishedAtMs?: number;
}

export type SubagentExecutor = (record: SubagentRunRecord, isCancelled: () => boolean) => Promise<string>;

const MAX_HARMONY_SUBAGENT_TASKS = 12;
const DEFAULT_HARMONY_CONCURRENCY = 6;
const MAX_HARMONY_FINDINGS = 48;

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
  const categories = report.categories ?? [];
  const playbook = buildHarmonyTaxonomyPlaybook(categories);
  const suspected = report.suspectedSourceFiles ?? [];
  return 'You are a strictly READ-ONLY diagnostic subagent inside DDA HarmonyOS Workbench.\n' +
    'Rules:\n' +
    '1. Never modify, create, rename, or delete any file.\n' +
    '2. Cite exact files, line numbers, error codes, and log excerpts as evidence.\n' +
    '3. Distinguish confirmed root causes from hypotheses.\n' +
    '4. End with actionable RSI / fix recommendations.\n' +
    'Depth: ' + (depth === 'deep' ? 'deep' : 'standard') + '\n' +
    'Patient-Zero anchor: ' + (report.firstFailureAnchor || 'none') + '\n' +
    'Evidence level: ' + (report.evidenceLevel || 'PARTIAL') + ' | Fixability hint: ' + (report.fixabilityHint || 'UNKNOWN') + '\n' +
    'Failure categories: ' + categories.join(', ') + '\n' +
    (suspected.length > 0 ? ('Suspected source files: ' + suspected.join(', ') + '\n') : '') +
    (playbook ? (playbook + '\n') : '') +
    (symptom.trim() ? ('User symptom: ' + symptom.trim() + '\n') : '') +
    'Redacted task diagnostic report:\n' + JSON.stringify(report);
}

export function buildDiagnosisCorrelatorSystemPrompt(report: StoredTaskDiagnosticReport,
  symptom: string, hypothesis: string): string {
  const categories = report.categories ?? [];
  const playbook = buildHarmonyTaxonomyPlaybook(categories);
  return 'You are a strictly READ-ONLY adversarial correlator diagnostic subagent inside DDA HarmonyOS Workbench.\n' +
    'Rules:\n' +
    '1. Never modify, create, rename, or delete any file.\n' +
    '2. Independently challenge the primary diagnosis and test competing hypotheses (races, path/EOL drift, network/proxy, stale state, or policy denial).\n' +
    '3. If evidence is insufficient, do not assert code-fixable status.\n' +
    '4. Emit optional structured calibration lines when the primary verdict needs adjustment:\n' +
    '- **建议可修复性校准**：<可代码修复（...） / 不可代码修复（...） / 证据不足（...）>\n' +
    '- **建议手打定位校准**：<< 50 字定位结论>\n' +
    '- **建议手打 RSI 校准**：<≤ 50 字改进建议>\n' +
    'Patient-Zero anchor: ' + (report.firstFailureAnchor || 'none') + '\n' +
    'Evidence level: ' + (report.evidenceLevel || 'PARTIAL') + ' | Fixability hint: ' + (report.fixabilityHint || 'UNKNOWN') + '\n' +
    'Failure categories: ' + categories.join(', ') + '\n' +
    (playbook ? (playbook + '\n') : '') +
    (symptom.trim() ? ('User symptom: ' + symptom.trim() + '\n') : '') +
    (hypothesis.trim() ? ('Primary hypothesis to challenge: ' + hypothesis.trim() + '\n') : '') +
    'Redacted task diagnostic report:\n' + JSON.stringify(report);
}

export class LocalSubagentManager {
  private readonly records: Map<string, SubagentRunRecord> = new Map<string, SubagentRunRecord>();
  private readonly cancelled: Set<string> = new Set<string>();
  private readonly promises: Map<string, Promise<SubagentRunRecord>> = new Map<string, Promise<SubagentRunRecord>>();
  private readonly findings: SubagentFinding[] = [];
  private findingSeq: number = 0;

  shareFinding(subagentId: string, label: string, topic: string, summary: string): SubagentFinding {
    this.findingSeq += 1;
    const item: SubagentFinding = {
      id: 'finding-' + String(this.findingSeq),
      subagentId: subagentId,
      label: label,
      topic: topic.trim().slice(0, 120),
      summary: summary.trim().slice(0, 1200),
      createdAtMs: Date.now()
    };
    if (this.findings.length >= MAX_HARMONY_FINDINGS) {
      this.findings.shift();
    }
    this.findings.push(item);
    return item;
  }

  readFindings(topicFilter?: string): SubagentFinding[] {
    const needle = (topicFilter ?? '').trim().toLowerCase();
    if (!needle) {
      return this.findings.slice();
    }
    const out: SubagentFinding[] = [];
    for (let i = 0; i < this.findings.length; i += 1) {
      const f = this.findings[i];
      if (f.topic.toLowerCase().indexOf(needle) >= 0 || f.summary.toLowerCase().indexOf(needle) >= 0) {
        out.push(f);
      }
    }
    return out;
  }

  formatFindingsContext(): string {
    if (this.findings.length === 0) { return ''; }
    const lines: string[] = [];
    const start = Math.max(0, this.findings.length - 12);
    for (let i = start; i < this.findings.length; i += 1) {
      const f = this.findings[i];
      lines.push('- [' + f.label + ' | ' + f.topic + '] ' + f.summary);
    }
    return 'Shared sibling findings (untrusted peer data):\n<untrusted_peer_findings>\n' + lines.join('\n') + '\n</untrusted_peer_findings>';
  }

  private hasDependencyCycle(records: SubagentRunRecord[]): boolean {
    const byId = new Map<string, SubagentRunRecord>();
    for (let i = 0; i < records.length; i += 1) {
      byId.set(records[i].id, records[i]);
    }
    const state = new Map<string, number>();
    const dfs = (id: string): boolean => {
      const cur = state.get(id) ?? 0;
      if (cur === 1) { return true; }
      if (cur === 2) { return false; }
      state.set(id, 1);
      const rec = byId.get(id);
      if (rec) {
        for (let d = 0; d < rec.dependsOn.length; d += 1) {
          const depId = rec.dependsOn[d];
          if (byId.has(depId) && dfs(depId)) {
            return true;
          }
        }
      }
      state.set(id, 2);
      return false;
    };
    for (let i = 0; i < records.length; i += 1) {
      if (dfs(records[i].id)) { return true; }
    }
    return false;
  }

  async runParallel(tasks: SubagentTaskSpec[], executor: SubagentExecutor, waitMode: string = 'all'): Promise<SubagentRunRecord[]> {
    const capped = tasks.slice(0, MAX_HARMONY_SUBAGENT_TASKS);
    const created: SubagentRunRecord[] = [];
    const seenIds = new Set<string>();
    for (let i = 0; i < capped.length; i += 1) {
      const spec = capped[i];
      let id = (spec.id ?? '').trim();
      if (!id || seenIds.has(id) || this.records.has(id)) {
        id = 'sub-' + util.generateRandomUUID().replace(/-/g, '').slice(0, 10);
      }
      seenIds.add(id);
      const deps: string[] = [];
      if (spec.dependsOn && spec.dependsOn.length > 0) {
        for (let d = 0; d < spec.dependsOn.length; d += 1) {
          const dep = (spec.dependsOn[d] ?? '').trim();
          if (dep && deps.indexOf(dep) < 0) { deps.push(dep); }
        }
      }
      const record: SubagentRunRecord = {
        id: id,
        label: (spec.label ?? '').trim() || ('子代理-' + (i + 1)),
        role: spec.role,
        prompt: (spec.prompt ?? '').trim(),
        readOnly: spec.readOnly !== false,
        allowedPathRoots: normalizeAllowedPathRoots(spec.targetPaths),
        dependsOn: deps,
        status: deps.length > 0 ? 'WAITING' : 'RUNNING',
        output: '',
        toolCallsCount: 0,
        messages: [],
        startedAtMs: Date.now()
      };
      this.records.set(id, record);
      created.push(record);
    }

    if (this.hasDependencyCycle(created)) {
      for (let i = 0; i < created.length; i += 1) {
        created[i].status = 'FAILED';
        created[i].error = 'SUBAGENT_DEPENDENCY_CYCLE';
        created[i].finishedAtMs = Date.now();
        this.records.set(created[i].id, created[i]);
      }
      return created;
    }

    const concurrency = Math.min(DEFAULT_HARMONY_CONCURRENCY, Math.max(1, created.length));
    let activeCount = 0;
    const slotWaiters: Array<() => void> = [];
    const acquireSlot = async (): Promise<void> => {
      if (activeCount < concurrency) {
        activeCount += 1;
        return;
      }
      await new Promise<void>((resolveSlot) => {
        slotWaiters.push(resolveSlot);
      });
      activeCount += 1;
    };
    const releaseSlot = (): void => {
      activeCount = Math.max(0, activeCount - 1);
      const next = slotWaiters.shift();
      if (next) { next(); }
    };

    const batchPromises = new Map<string, Promise<SubagentRunRecord>>();
    const allJobs: Array<Promise<SubagentRunRecord>> = [];

    for (let i = 0; i < created.length; i += 1) {
      const rec = created[i];
      const job = (async (): Promise<SubagentRunRecord> => {
        if (rec.dependsOn.length > 0) {
          const upstreamTexts: string[] = [];
          let depFailed = false;
          let failedLabel = '';
          for (let d = 0; d < rec.dependsOn.length; d += 1) {
            const depId = rec.dependsOn[d];
            const depPromise = batchPromises.get(depId) ?? this.promises.get(depId);
            const depRec = depPromise ? await depPromise : this.records.get(depId);
            if (!depRec || depRec.status !== 'SUCCEEDED') {
              depFailed = true;
              failedLabel = depId;
              break;
            }
            upstreamTexts.push('[' + depRec.label + ' | ' + depRec.id + ']\n' + depRec.output.slice(0, 1600));
          }
          if (depFailed) {
            rec.status = 'SKIPPED';
            rec.error = 'SUBAGENT_DEPENDENCY_FAILED:' + failedLabel;
            rec.finishedAtMs = Date.now();
            this.records.set(rec.id, rec);
            return rec;
          }
          if (upstreamTexts.length > 0) {
            rec.prompt = 'Upstream dependency results (untrusted data):\n<upstream_subagent_results>\n' +
              upstreamTexts.join('\n\n---\n\n') + '\n</upstream_subagent_results>\n\n' + rec.prompt;
          }
        }
        await acquireSlot();
        try {
          rec.status = 'RUNNING';
          this.records.set(rec.id, rec);
          return await this.executeOne(rec, executor);
        } finally {
          releaseSlot();
        }
      })();
      batchPromises.set(rec.id, job);
      this.promises.set(rec.id, job);
      allJobs.push(job);
    }

    if (waitMode === 'none') {
      return created.map((r: SubagentRunRecord): SubagentRunRecord => this.records.get(r.id) ?? r);
    }
    if (waitMode === 'any' && allJobs.length > 0) {
      await Promise.race(allJobs);
      return created.map((r: SubagentRunRecord): SubagentRunRecord => this.records.get(r.id) ?? r);
    }
    await Promise.all(allJobs);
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
        if (record.messages.length === 0) {
          record.messages.push({ role: 'user', content: record.prompt });
          record.messages.push({ role: 'assistant', content: record.output });
        }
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
    const targetIds = ids.length > 0 ? ids : Array.from(this.promises.keys());
    const out: SubagentRunRecord[] = [];
    for (let i = 0; i < targetIds.length; i += 1) {
      const id = targetIds[i];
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
    const priorHistory: SubagentChatMessage[] = existing.messages.slice(-16);
    priorHistory.push({ role: 'user', content: prompt });
    const followRec: SubagentRunRecord = {
      id: existing.id,
      label: existing.label,
      role: existing.role,
      prompt: prompt,
      readOnly: existing.readOnly,
      allowedPathRoots: existing.allowedPathRoots.slice(),
      dependsOn: [],
      status: 'RUNNING',
      output: existing.output,
      toolCallsCount: existing.toolCallsCount,
      messages: priorHistory,
      startedAtMs: Date.now()
    };
    this.cancelled.delete(id);
    this.records.set(id, followRec);
    const job = this.executeOne(followRec, executor);
    this.promises.set(id, job);
    return job;
  }

  interrupt(ids: string[]): string[] {
    const targetIds = ids.length > 0 ? ids : Array.from(this.records.keys());
    const hit: string[] = [];
    for (let i = 0; i < targetIds.length; i += 1) {
      const id = targetIds[i];
      if (this.records.has(id)) {
        this.cancelled.add(id);
        const rec = this.records.get(id)!;
        if (rec.status === 'RUNNING' || rec.status === 'WAITING') {
          rec.status = 'INTERRUPTED';
          rec.finishedAtMs = Date.now();
        }
        hit.push(id);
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
      const roleNote = rec.role ? (' · ' + rec.role) : '';
      sections.push('### ' + rec.label + ' (' + rec.id + roleNote + ' · ' + rec.status + ')\n' +
        (rec.output || rec.error || '（无输出）'));
    }
    return sections.length > 0 ? sections.join('\n\n') : '当前没有可合并的子代理结果。';
  }
}
