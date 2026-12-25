import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  RuntimeSnapshot,
  RuntimeContextSidecarStatus,
  RuntimeTaskResponse,
  RuntimeTaskOptions,
  RuntimeEvent,
  RuntimeCancellation,
  RuntimeProcessStatus,
  RuntimeRecoveryResponse,
  WorkspaceEntry,
  WorkspaceFile,
  WorkspaceGrant,
  ThreadReadModel,
  RuntimeExecutionRecord,
  RuntimeExecutionStateResponse,
  RuntimeDashboardResponse,
  RuntimeMemoryRecord,
  RuntimeSkillRecord,
  RuntimeCouncilDefinition,
  RuntimeCouncilExpertSpec,
  RuntimeConnectorRecord,
  RuntimeConnectorTemplate,
  RuntimeConnectorTestResult,
  RuntimeScheduleRecord,
  RuntimeDreamRun,
  RuntimeDreamMaintenanceStatus,
  RuntimePluginGovernanceRecord,
  RuntimePluginVersionLifecycleSnapshot,
  RuntimeEvolutionProposal,
  RuntimeEvolutionReport,
  RuntimeTimelinePage,
  TaskDiagnosticErrorIndexResponse,
  TaskDiagnosticPreview,
  TaskDiagnosticRsiSummaryResponse
} from '../domain/models';
import type { ModelConfig, ModelConfigResponse } from '../domain/models';
import type { DesktopNotice } from '../domain/desktop-notifications';
import type { AccessMode, AccessStatus } from '../domain/computer-access';
import {
  PROVIDER_CATALOG_COMMANDS,
  type ProviderCatalogFetchResult,
  type ProviderCatalogSaveResult,
  type ProviderCatalogSnapshot
} from '../domain/provider-catalog-session';

// Tauri injects the `isTauri` marker before the page scripts run.  Checking
// the internal IPC object directly is tempting, but it is not a stable public
// runtime check (and can be absent briefly in a WebView during startup).  Use
// the official helper and retain the IPC check as a compatibility fallback for
// older Tauri runtimes and test doubles.
const isTauriRuntime = (): boolean => {
  try {
    return isTauri() || '__TAURI_INTERNALS__' in window;
  } catch {
    return false;
  }
};

const mockEntries: WorkspaceEntry[] = [
  { name: 'contracts', relativePath: 'contracts', kind: 'DIRECTORY', sizeBytes: 0 },
  { name: 'desktop', relativePath: 'desktop', kind: 'DIRECTORY', sizeBytes: 0 },
  { name: 'docs', relativePath: 'docs', kind: 'DIRECTORY', sizeBytes: 0 },
  { name: 'README.md', relativePath: 'README.md', kind: 'FILE', sizeBytes: 1810 }
];

const mockSchedulesStore: RuntimeScheduleRecord[] = [];
const mockScheduleSummary = (spec: Record<string, unknown>): string => {
  const kind = String(spec.kind ?? 'daily');
  if (kind === 'interval') return `每 ${Number(spec.intervalMinutes ?? 60)} 分钟`;
  if (kind === 'cron') return `Cron (${String(spec.cron ?? '0 9 * * *')})`;
  if (kind === 'once') return '单次定时';
  if (kind === 'weekly') return `每周 ${String(spec.timeOfDay ?? '09:00')}`;
  return `每天 ${String(spec.timeOfDay ?? '09:00')}`;
};
const handleMockScheduleAction = (
  operation: string,
  options: { scheduleId?: string; config?: Record<string, unknown>; status?: string; runId?: string; threadId?: string; error?: string; claimId?: string }
) => {
  const now = Date.now();
  if (operation === 'create') {
    const cfg = options.config ?? {};
    const spec = (cfg.schedule && typeof cfg.schedule === 'object' ? cfg.schedule : { kind: 'daily', timeOfDay: '09:00', timezone: 'UTC' }) as RuntimeScheduleRecord['schedule'];
    const id = String(cfg.id ?? `sched-mock-${now.toString(36)}`);
    const record: RuntimeScheduleRecord = {
      id,
      name: String(cfg.name ?? '未命名定时任务'),
      description: String(cfg.description ?? ''),
      prompt: String(cfg.prompt ?? ''),
      schedule: spec,
      scheduleSummary: mockScheduleSummary(spec as unknown as Record<string, unknown>),
      workspacePath: String(cfg.workspacePath ?? ''),
      unboundProject: cfg.unboundProject !== false && !cfg.workspacePath,
      threadMode: cfg.threadMode === 'reuse_thread' ? 'reuse_thread' : 'new_thread',
      catchUpPolicy: cfg.catchUpPolicy === 'skip_missed' ? 'skip_missed' : 'run_once',
      model: typeof cfg.model === 'string' && cfg.model ? cfg.model : undefined,
      reasoningEffort: typeof cfg.reasoningEffort === 'string' && cfg.reasoningEffort ? cfg.reasoningEffort as RuntimeScheduleRecord['reasoningEffort'] : undefined,
      enabled: cfg.enabled !== false,
      createdAtMs: now,
      updatedAtMs: now,
      nextRunAtMs: cfg.enabled === false ? null : now + 3600_000,
      running: false,
      activeClaim: null,
      runCount: 0,
      recentRuns: []
    };
    mockSchedulesStore.push(record);
    return { ok: true, schedule: record };
  }
  const index = mockSchedulesStore.findIndex((item) => item.id === options.scheduleId);
  if (operation === 'claim-due') return { ok: true, claimed: [], skipped: [] };
  if (index < 0) return { ok: false };
  const current = mockSchedulesStore[index];
  if (operation === 'get') return { ok: true, schedule: current };
  if (operation === 'delete') {
    mockSchedulesStore.splice(index, 1);
    return { ok: true, deleted: true, schedule: current };
  }
  if (operation === 'enable' || operation === 'disable') {
    current.enabled = operation === 'enable';
    current.nextRunAtMs = current.enabled ? now + 3600_000 : null;
    current.updatedAtMs = now;
    return { ok: true, schedule: { ...current } };
  }
  if (operation === 'update') {
    const cfg = options.config ?? {};
    if (typeof cfg.name === 'string') current.name = cfg.name;
    if (typeof cfg.description === 'string') current.description = cfg.description;
    if (typeof cfg.prompt === 'string') current.prompt = cfg.prompt;
    if (typeof cfg.enabled === 'boolean') current.enabled = cfg.enabled;
    if (cfg.schedule && typeof cfg.schedule === 'object') {
      current.schedule = cfg.schedule as RuntimeScheduleRecord['schedule'];
      current.scheduleSummary = mockScheduleSummary(cfg.schedule as Record<string, unknown>);
    }
    current.nextRunAtMs = current.enabled ? now + 3600_000 : null;
    current.updatedAtMs = now;
    return { ok: true, schedule: { ...current } };
  }
  if (operation === 'claim-manual') {
    const claimId = `claim-mock-${now.toString(36)}`;
    current.running = true;
    current.lastRunStatus = 'RUNNING';
    current.lastRunAtMs = now;
    return { ok: true, claimId, schedule: { ...current } };
  }
  if (operation === 'complete-run') {
    current.running = false;
    current.runCount += 1;
    current.lastFinishedAtMs = now;
    current.lastRunStatus = (options.status ?? 'SUCCEEDED') as RuntimeScheduleRecord['lastRunStatus'];
    if (options.runId) current.lastRunId = options.runId;
    if (options.threadId) current.lastThreadId = options.threadId;
    current.recentRuns = [{
      claimId: options.claimId ?? '',
      trigger: 'manual' as const,
      startedAtMs: current.lastRunAtMs ?? now,
      finishedAtMs: now,
      status: current.lastRunStatus ?? 'SUCCEEDED',
      runId: options.runId,
      threadId: options.threadId,
      error: options.error
    }, ...(current.recentRuns ?? [])].slice(0, 20);
    return { ok: true, schedule: { ...current } };
  }
  return { ok: true, schedule: current };
};

const normalizeThread = (thread: ThreadReadModel & { turns?: unknown[] }): ThreadReadModel => ({
  ...thread,
  turnCount: Number.isInteger(thread.turnCount)
    ? thread.turnCount
    : Array.isArray(thread.turns) ? thread.turns.length : 0
});

export interface ThreadEventPage {
  threadId: string;
  thread?: ThreadReadModel;
  events: RuntimeEvent[];
  limit: number;
  hasMore: boolean;
  nextCursor?: string;
}

export const desktopBridge = {
  isNative: isTauriRuntime,

  async hostNowMs(): Promise<number | undefined> {
    if (!isTauriRuntime()) return undefined;
    const value = await invoke<number>('host_now_ms');
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
  },

  async runtimeSnapshot(): Promise<RuntimeSnapshot | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<RuntimeSnapshot>('runtime_snapshot');
  },

  async modelConfig(): Promise<ModelConfigResponse | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<ModelConfigResponse>('model_config');
  },

  async configuredModelIds(): Promise<string[] | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<string[]>('configured_model_ids');
  },

  async saveModelConfig(config: ModelConfig): Promise<ModelConfigResponse> {
    if (!isTauriRuntime()) throw new Error('Web 预览不支持保存模型配置');
    return invoke<ModelConfigResponse>('save_model_config', { config });
  },

  async providerSecretStatus(envName: string): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('provider_secret_status', { envName });
  },

  async saveProviderSecret(envName: string, secret: string | null): Promise<boolean> {
    if (!isTauriRuntime()) throw new Error('Web 预览不支持保存密钥');
    return invoke<boolean>('save_provider_secret', { envName, secret });
  },

  async providerModelCatalog(): Promise<ProviderCatalogSnapshot | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<ProviderCatalogSnapshot>(PROVIDER_CATALOG_COMMANDS.show);
  },

  async fetchProviderModels(): Promise<ProviderCatalogFetchResult> {
    if (!isTauriRuntime()) throw new Error('Web 预览不支持获取可用模型');
    return invoke<ProviderCatalogFetchResult>(PROVIDER_CATALOG_COMMANDS.fetch);
  },

  async saveProviderModelCatalog(payload: { providerKey: string; checkedIds: string[]; remote: Array<{ id: string; name?: string }> }): Promise<ProviderCatalogSaveResult> {
    if (!isTauriRuntime()) throw new Error('Web 预览不支持保存模型目录');
    return invoke<ProviderCatalogSaveResult>(PROVIDER_CATALOG_COMMANDS.save, payload);
  },

  async desktopSettings(): Promise<{ experimentalCodeCells: boolean; settingsPath: string } | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<{ experimentalCodeCells: boolean; settingsPath: string }>('desktop_settings');
  },

  async saveDesktopSettings(experimentalCodeCells: boolean): Promise<{ experimentalCodeCells: boolean; settingsPath: string }> {
    if (!isTauriRuntime()) throw new Error('Web 预览不支持保存桌面设置');
    return invoke<{ experimentalCodeCells: boolean; settingsPath: string }>('save_desktop_settings', { experimentalCodeCells });
  },

  async contextSidecarStatus(): Promise<RuntimeContextSidecarStatus | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<RuntimeContextSidecarStatus>('context_sidecar_status');
  },

  async runtimeProcessStatus(): Promise<RuntimeProcessStatus> {
    if (!isTauriRuntime()) return {
      running: false,
      pid: null,
      startedAtMs: null,
      lastHeartbeatAtMs: null,
      healthy: false
    };
    return invoke<RuntimeProcessStatus>('runtime_process_status');
  },

  async exportData(scope: string): Promise<{ ok: boolean; output?: string; error?: string }> {
    if (!isTauriRuntime()) return { ok: false, error: 'Web 预览不支持导出数据' };
    return invoke<{ ok: boolean; output?: string; error?: string }>('export_data', { scope });
  },

  async saveTaskResult(fileName: string, content: string): Promise<{ ok: boolean; cancelled?: boolean; output?: string; error?: string }> {
    if (!isTauriRuntime()) return { ok: false, error: '请在桌面客户端中保存任务结果' };
    return invoke<{ ok: boolean; cancelled?: boolean; output?: string; error?: string }>('save_task_result', { fileName, content });
  },

  async reconcileRuntimeState(): Promise<RuntimeRecoveryResponse> {
    if (!isTauriRuntime()) return {
      ok: true,
      reconciled: 0,
      execution: { reconciled: 0, records: [] },
      roles: { reconciled: 0, contexts: [] }
    };
    return invoke<RuntimeRecoveryResponse>('reconcile_runtime_state');
  },

  async chooseWorkspace(): Promise<WorkspaceGrant> {
    if (!isTauriRuntime()) return { rootLabel: 'dda 演示工作区', rootPath: '/demo/dda' };
    return invoke<WorkspaceGrant>('choose_workspace');
  },

  async setWorkspace(path: string): Promise<WorkspaceGrant> {
    if (!isTauriRuntime()) {
      const normalized = path.trim();
      return { rootLabel: normalized.split(/[\\/]/).filter(Boolean).pop() ?? normalized, rootPath: normalized };
    }
    return invoke<WorkspaceGrant>('set_workspace', { path });
  },

  async defaultWorkspace(): Promise<WorkspaceGrant | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<WorkspaceGrant>('default_workspace');
  },

  async listWorkspace(relativePath = ''): Promise<WorkspaceEntry[]> {
    if (!isTauriRuntime()) {
      if (relativePath === '') return mockEntries;
      if (relativePath === 'desktop') {
        return [
          { name: 'src', relativePath: 'desktop/src', kind: 'DIRECTORY', sizeBytes: 0 },
          { name: 'package.json', relativePath: 'desktop/package.json', kind: 'FILE', sizeBytes: 642 }
        ];
      }
      return [];
    }
    return invoke<WorkspaceEntry[]>('list_workspace', { relativePath });
  },

  async readWorkspaceFile(relativePath: string, maxBytes?: number): Promise<WorkspaceFile> {
    if (!isTauriRuntime()) {
      return {
        relativePath,
        content: `# ${relativePath}\n\n这是 Web 预览中的只读文件示例。原生 Tauri 模式会从用户明确授权的目录读取内容。`,
        contentDigest: 'sha256:19f6eb548592afc03e8c68cb4f4927e53f48c4f851465df67ec61ec16b634f6e',
        totalBytes: 132,
        truncated: false,
        binary: false
      };
    }
    const effectiveMaxBytes = typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes > 0
      ? Math.floor(maxBytes)
      : (/\.html?$/iu.test(relativePath) ? 12 * 1024 * 1024 : 262144);
    return invoke<WorkspaceFile>('read_workspace_file', {
      relativePath,
      maxBytes: effectiveMaxBytes
    });
  },

  async readWorkspaceMedia(relativePath: string): Promise<{ relativePath: string; mimeType: string; base64Data: string; totalBytes: number } | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<{ relativePath: string; mimeType: string; base64Data: string; totalBytes: number }>('read_workspace_media', {
      relativePath
    });
  },

  async listThreads(): Promise<ThreadReadModel[]> {
    if (!isTauriRuntime()) return [];
    const response = await invoke<{ threads?: ThreadReadModel[] }>('list_threads');
    return Array.isArray(response.threads) ? response.threads.map(normalizeThread) : [];
  },

  async getThread(threadId: string): Promise<(ThreadReadModel & { turns: Array<{ id: string; summary: string; state: string; atMs: number }> }) | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ thread?: ThreadReadModel & { turns: Array<{ id: string; summary: string; state: string; atMs: number }> } }>('get_thread', { threadId });
    return response.thread
      ? normalizeThread(response.thread) as ThreadReadModel & { turns: Array<{ id: string; summary: string; state: string; atMs: number }> }
      : undefined;
  },

  async archiveThreads(threadIds: string[], { vacuum = false }: { vacuum?: boolean } = {}): Promise<{ movedEventCount?: number }> {
    if (!isTauriRuntime() || threadIds.length === 0) return { movedEventCount: 0 };
    return invoke('archive_threads', { threadIds, vacuum });
  },

  async archiveThreadEvents(threadId: string, { restore = false, vacuum = false }: { restore?: boolean; vacuum?: boolean } = {}): Promise<{ movedEventCount?: number; movedRunCount?: number; restoredEventCount?: number; restoredRunCount?: number }> {
    if (!isTauriRuntime()) return {};
    return invoke('archive_thread_events', { threadId, restore, vacuum });
  },

  async vacuumEventStore(): Promise<{ bytesBefore?: number; bytesAfter?: number }> {
    if (!isTauriRuntime()) return {};
    return invoke('vacuum_event_store');
  },

  async storageCapacity(): Promise<{ assessment?: { level?: string; totalBytes?: number; maxBytes?: number; ratio?: number; fileCount?: number } }> {
    if (!isTauriRuntime()) return {};
    return invoke('storage_capacity');
  },

  async archiveStaleEvents({ maxAgeDays = 14, vacuum = true }: { maxAgeDays?: number; vacuum?: boolean } = {}): Promise<{
    movedRunCount?: number;
    movedEventCount?: number;
    skippedRunCount?: number;
    bytesBefore?: number;
    bytesAfter?: number;
    vacuumError?: string;
  }> {
    if (!isTauriRuntime()) return {};
    return invoke('archive_stale_events', { maxAgeDays, vacuum });
  },

  async listThreadEvents(threadId: string, { limit = 100, before }: { limit?: number; before?: string } = {}): Promise<ThreadEventPage> {
    if (!isTauriRuntime()) return { threadId, events: [], limit, hasMore: false };
    const response = await invoke<ThreadEventPage>('list_thread_events', { threadId, limit, before });
    if (response.threadId !== threadId || !Array.isArray(response.events) || response.events.length > limit
      || (response.hasMore && !response.nextCursor)) throw new Error('THREAD_HISTORY_PAGE_INVALID');
    return { ...response, thread: response.thread ? normalizeThread(response.thread) : undefined };
  },

  async diagnoseTaskErrorIndex(): Promise<TaskDiagnosticErrorIndexResponse | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<TaskDiagnosticErrorIndexResponse>('diagnose_task_error_index');
    if (!response || typeof response !== 'object') return undefined;
    return {
      ok: response.ok !== false,
      scannedAtMs: typeof response.scannedAtMs === 'number' ? response.scannedAtMs : undefined,
      threads: response.threads && typeof response.threads === 'object' ? response.threads : {}
    };
  },

  async diagnoseTaskPreview(target: { threadId?: string; runId?: string }): Promise<TaskDiagnosticPreview | undefined> {
    if (!isTauriRuntime()) return undefined;
    const threadId = target.threadId?.trim() || undefined;
    const runId = target.runId?.trim() || undefined;
    if (!threadId && !runId) return undefined;
    return invoke<TaskDiagnosticPreview>('diagnose_task_preview', {
      ...(threadId ? { threadId } : {}),
      ...(runId ? { runId } : {})
    });
  },

  async diagnoseRsiSummary(options: { limit?: number; workspacePath?: string } = {}): Promise<TaskDiagnosticRsiSummaryResponse | undefined> {
    if (!isTauriRuntime()) return undefined;
    const limit = typeof options.limit === 'number' && Number.isInteger(options.limit)
      ? Math.min(Math.max(1, options.limit), 100)
      : undefined;
    const workspacePath = options.workspacePath?.trim() || undefined;
    return invoke<TaskDiagnosticRsiSummaryResponse>('diagnose_rsi_summary', {
      ...(limit !== undefined ? { limit } : {}),
      ...(workspacePath ? { workspacePath } : {})
    });
  },

  async forkThread(threadId: string, title?: string): Promise<ThreadReadModel | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ thread?: ThreadReadModel }>('fork_thread', { threadId, title });
    return response.thread;
  },

  async listExecutionState(recordType?: RuntimeExecutionRecord['recordType']): Promise<RuntimeExecutionRecord[]> {
    if (!isTauriRuntime()) return [];
    const response = await invoke<RuntimeExecutionStateResponse>('list_execution_state', { recordType });
    return Array.isArray(response.records) ? response.records : [];
  },

  async runtimeDashboard({ details = false }: { details?: boolean } = {}): Promise<RuntimeDashboardResponse | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<RuntimeDashboardResponse>('runtime_dashboard', { details });
    return {
      ...response,
      threads: Array.isArray(response.threads) ? response.threads.map(normalizeThread) : [],
      execution: {
        ...response.execution,
        records: Array.isArray(response.execution?.records) ? response.execution.records : []
      },
      feedback: Array.isArray(response.feedback) ? response.feedback : [],
      memories: Array.isArray(response.memories) ? response.memories : [],
      dreams: Array.isArray(response.dreams) ? response.dreams : [],
      plugins: Array.isArray(response.plugins) ? response.plugins : [],
      evolution: {
        proposals: Array.isArray(response.evolution?.proposals) ? response.evolution.proposals : [],
        reports: Array.isArray(response.evolution?.reports) ? response.evolution.reports : [],
        control: response.evolution?.control ?? { enabled: true, changedAtMs: 0 }
      }
    };
  },

  async runtimeTimelinePage(cursor: number, limit = 200): Promise<RuntimeTimelinePage | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ timelinePage?: RuntimeTimelinePage }>('runtime_timeline_page', { cursor, limit });
    return response.timelinePage;
  },

  async getExecutionState(recordId: string): Promise<RuntimeExecutionRecord | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ record?: RuntimeExecutionRecord }>('get_execution_state', { recordId });
    return response.record;
  },

  async reconcileExecutionState(): Promise<{ reconciled: number }> {
    if (!isTauriRuntime()) return { reconciled: 0 };
    return invoke<{ reconciled: number }>('reconcile_execution_state');
  },

  async cancelExecutionApproval(recordId: string, expectedDigest?: string): Promise<RuntimeExecutionRecord | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ record?: RuntimeExecutionRecord }>('cancel_execution_approval', { recordId, expectedDigest });
    return response.record;
  },

  async revokeExecutionLease(recordId: string, expectedDigest?: string): Promise<RuntimeExecutionRecord | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ record?: RuntimeExecutionRecord }>('revoke_execution_lease', { recordId, expectedDigest });
    return response.record;
  },

  async listSkills(source?: 'all' | 'user' | 'builtin'): Promise<RuntimeSkillRecord[]> {
    if (!isTauriRuntime()) return [];
    const response = await invoke<{ skills?: RuntimeSkillRecord[] }>('list_skills', { source });
    return Array.isArray(response.skills) ? response.skills : [];
  },

  async skillAction(operation: 'create' | 'update' | 'delete' | 'import', options: {
    skillId?: string;
    name?: string;
    description?: string;
    instructions?: string;
    matches?: string[];
    roles?: string[];
    enabled?: boolean;
    overwrite?: boolean;
    markdown?: string;
  } = {}): Promise<{ skill?: RuntimeSkillRecord; deleted?: boolean }> {
    if (!isTauriRuntime()) return {};
    return invoke<{ skill?: RuntimeSkillRecord; deleted?: boolean }>('skill_action', {
      operation,
      skillId: options.skillId,
      name: options.name,
      description: options.description,
      instructions: options.instructions,
      matches: options.matches,
      roles: options.roles,
      enabled: options.enabled,
      overwrite: options.overwrite,
      markdown: options.markdown
    });
  },

  async listCouncils(source?: 'all' | 'user' | 'builtin'): Promise<RuntimeCouncilDefinition[]> {
    if (!isTauriRuntime()) return [];
    const response = await invoke<{ councils?: RuntimeCouncilDefinition[] }>('list_councils', { source });
    return Array.isArray(response.councils) ? response.councils : [];
  },

  async councilAction(operation: 'create' | 'update' | 'delete', options: {
    councilId?: string;
    name?: string;
    description?: string;
    matches?: string[];
    rounds?: number;
    modelDiversity?: 'auto' | 'single' | 'prefer_distinct';
    modelIds?: string[];
    chairModelId?: string;
    chairModelTier?: 'fast' | 'default' | 'reasoning';
    experts?: RuntimeCouncilExpertSpec[];
    enabled?: boolean;
    overwrite?: boolean;
  } = {}): Promise<{ council?: RuntimeCouncilDefinition; deleted?: boolean }> {
    if (!isTauriRuntime()) return {};
    return invoke<{ council?: RuntimeCouncilDefinition; deleted?: boolean }>('council_action', {
      operation,
      councilId: options.councilId,
      name: options.name,
      description: options.description,
      matches: options.matches,
      rounds: options.rounds,
      modelDiversity: options.modelDiversity,
      modelIds: options.modelIds,
      chairModelId: options.chairModelId,
      chairModelTier: options.chairModelTier,
      experts: options.experts,
      enabled: options.enabled,
      overwrite: options.overwrite
    });
  },

  async listConnectors(): Promise<{ connectors: RuntimeConnectorRecord[]; configPath?: string }> {
    if (!isTauriRuntime()) {
      return { connectors: [] };
    }
    const response = await invoke<{ connectors?: RuntimeConnectorRecord[]; configPath?: string }>('list_connectors');
    return {
      connectors: Array.isArray(response.connectors) ? response.connectors : [],
      configPath: response.configPath
    };
  },

  async listConnectorTemplates(): Promise<RuntimeConnectorTemplate[]> {
    if (!isTauriRuntime()) {
      return [
        {
          templateId: 'github',
          id: 'github',
          name: 'GitHub',
          description: '查询 GitHub 仓库、Issue 与搜索问题；开启写权限后可在人工审批下创建 Issue 或发表评论。',
          type: 'github',
          baseUrl: 'https://api.github.com',
          auth: { type: 'bearer', secretRef: 'env:GITHUB_TOKEN' },
          allowWrite: true
        },
        {
          templateId: 'http-rest',
          id: 'rest-api',
          name: '通用 REST API',
          description: '连接任意公开 HTTPS/HTTP REST 接口，支持只读 GET 查询及审批后的 POST/PUT/PATCH/DELETE 写入。',
          type: 'http',
          baseUrl: 'https://api.example.com',
          healthPath: '/',
          auth: { type: 'bearer', secretRef: 'env:API_TOKEN' },
          allowWrite: false
        },
        {
          templateId: 'webhook',
          id: 'webhook',
          name: 'Webhook 通知推送',
          description: '接入飞书、钉钉、企业微信或 Slack 等自定义 Webhook 机器人，发送消息前强制经过人工审批。',
          type: 'http',
          baseUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook',
          auth: { type: 'none' },
          allowWrite: true
        },
        {
          templateId: 'mcp-http',
          id: 'remote-mcp',
          name: '远程 MCP 连接器',
          description: '通过 Streamable HTTP 协议连接外部 MCP 服务，支持 Bearer/Header 认证与读写分离治理。',
          type: 'mcp',
          transport: 'http',
          url: 'https://mcp.example.com/mcp',
          auth: { type: 'bearer', secretRef: 'env:MCP_API_TOKEN' },
          allowWrite: false
        },
        {
          templateId: 'mcp-stdio',
          id: 'local-mcp',
          name: '本地 MCP 连接器',
          description: '通过 Stdio 子进程运行本地 MCP Server，支持隔离环境变量与凭据映射，写工具默认需人工审批。',
          type: 'mcp',
          transport: 'stdio',
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-everything'],
          allowWrite: false
        }
      ];
    }
    const response = await invoke<{ templates?: RuntimeConnectorTemplate[] }>('list_connector_templates');
    return Array.isArray(response.templates) ? response.templates : [];
  },

  async connectorAction(
    operation: 'create' | 'update' | 'delete' | 'enable' | 'disable' | 'test' | 'set-secret' | 'clear-secret',
    options: {
      connectorId?: string;
      config?: Record<string, unknown>;
      secretValue?: string;
      clearSecret?: boolean;
      overwrite?: boolean;
    } = {}
  ): Promise<{ connector?: RuntimeConnectorRecord; deleted?: boolean; test?: RuntimeConnectorTestResult }> {
    if (!isTauriRuntime()) {
      throw new Error('请在桌面客户端中管理连接器');
    }
    return invoke<{ connector?: RuntimeConnectorRecord; deleted?: boolean; test?: RuntimeConnectorTestResult }>('connector_action', {
      payload: {
        operation,
        connectorId: options.connectorId,
        configJson: options.config ? JSON.stringify(options.config) : undefined,
        secretValue: options.secretValue,
        clearSecret: options.clearSecret,
        overwrite: options.overwrite
      }
    });
  },

  async listSchedules(includeDisabled = true): Promise<RuntimeScheduleRecord[]> {
    if (!isTauriRuntime()) {
      return mockSchedulesStore.filter((item) => includeDisabled || item.enabled);
    }
    const response = await invoke<{ schedules?: RuntimeScheduleRecord[] }>('list_schedules', { includeDisabled });
    return Array.isArray(response.schedules) ? response.schedules : [];
  },

  async scheduleAction(
    operation: 'get' | 'create' | 'update' | 'delete' | 'enable' | 'disable' | 'claim-due' | 'claim-manual' | 'complete-run',
    options: {
      scheduleId?: string;
      config?: Record<string, unknown>;
      overwrite?: boolean;
      maxClaims?: number;
      claimId?: string;
      status?: string;
      runId?: string;
      threadId?: string;
      error?: string;
    } = {}
  ): Promise<{
    ok?: boolean;
    schedule?: RuntimeScheduleRecord;
    deleted?: boolean;
    claimId?: string;
    claimed?: Array<{ claimId: string; schedule: RuntimeScheduleRecord }>;
    skipped?: Array<{ id: string; name: string; overdueMs: number }>;
  }> {
    if (!isTauriRuntime()) {
      return handleMockScheduleAction(operation, options);
    }
    return invoke('schedule_action', {
      payload: {
        operation,
        scheduleId: options.scheduleId,
        configJson: options.config ? JSON.stringify(options.config) : undefined,
        overwrite: options.overwrite,
        maxClaims: options.maxClaims,
        claimId: options.claimId,
        status: options.status,
        runId: options.runId,
        threadId: options.threadId,
        error: options.error
      }
    });
  },

  async listMemories(status?: string): Promise<RuntimeMemoryRecord[]> {
    if (!isTauriRuntime()) return [];
    const response = await invoke<{ memories?: RuntimeMemoryRecord[] }>('list_memories', { status });
    return Array.isArray(response.memories) ? response.memories : [];
  },

  async memoryAction(operation: 'propose' | 'edit' | 'resolve-conflict' | 'verify' | 'activate' | 'retract' | 'delete', options: {
    memoryId?: string;
    statement?: string;
    scope?: string;
    confidence?: number;
    sourceEventIds?: string[];
    sensitivity?: string;
    conflictsWithMemoryIds?: string[];
    accepted?: boolean;
    reason?: string;
  } = {}): Promise<RuntimeMemoryRecord | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ memory?: RuntimeMemoryRecord }>('memory_action', {
      operation,
      memoryId: options.memoryId,
      statement: options.statement,
      scope: options.scope,
      confidence: options.confidence,
      sourceEventIds: options.sourceEventIds,
      sensitivity: options.sensitivity,
      conflictsWithMemoryIds: options.conflictsWithMemoryIds,
      accepted: options.accepted,
      reason: options.reason
    });
    return response.memory;
  },

  async listDreamRuns(projectId?: string): Promise<RuntimeDreamRun[]> {
    if (!isTauriRuntime()) return [];
    const response = await invoke<{ runs?: RuntimeDreamRun[] }>('list_dream_runs', { projectId });
    return Array.isArray(response.runs) ? response.runs : [];
  },

  async runDream(options: { projectId?: string; idle?: boolean; safetyAllowed?: boolean; activeRuns?: number } = {}): Promise<{ dream?: RuntimeDreamRun; proposedMemories?: RuntimeMemoryRecord[] }> {
    if (!isTauriRuntime()) return {};
    return invoke<{ dream?: RuntimeDreamRun; proposedMemories?: RuntimeMemoryRecord[] }>('run_dream', options);
  },

  async dreamMaintenanceStatus(): Promise<RuntimeDreamMaintenanceStatus | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<RuntimeDreamMaintenanceStatus>('dream_maintenance_status');
  },

  async startDreamMaintenance(options: { projectId?: string; intervalMs?: number; failureLimit?: number } = {}): Promise<RuntimeDreamMaintenanceStatus | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<RuntimeDreamMaintenanceStatus>('start_dream_maintenance', options);
  },

  async stopDreamMaintenance(): Promise<RuntimeDreamMaintenanceStatus | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<RuntimeDreamMaintenanceStatus>('stop_dream_maintenance');
  },

  async listPluginGovernance(): Promise<{ plugins: RuntimePluginGovernanceRecord[]; versionLifecycle?: RuntimePluginVersionLifecycleSnapshot }> {
    if (!isTauriRuntime()) return { plugins: [] };
    const response = await invoke<{ plugins?: RuntimePluginGovernanceRecord[]; versionLifecycle?: RuntimePluginVersionLifecycleSnapshot }>('list_plugin_governance');
    return {
      plugins: Array.isArray(response.plugins) ? response.plugins : [],
      ...(response.versionLifecycle ? { versionLifecycle: response.versionLifecycle } : {})
    };
  },

  async pluginAction(pluginId: string, operation: 'validate' | 'transition', state?: string): Promise<RuntimePluginGovernanceRecord | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ plugin?: RuntimePluginGovernanceRecord }>('plugin_action', { pluginId, operation, state });
    return response.plugin;
  },

  async listEvolution(): Promise<{ proposals: RuntimeEvolutionProposal[]; reports: RuntimeEvolutionReport[] }> {
    if (!isTauriRuntime()) return { proposals: [], reports: [] };
    const response = await invoke<{ proposals?: RuntimeEvolutionProposal[]; reports?: RuntimeEvolutionReport[] }>('list_evolution');
    return {
      proposals: Array.isArray(response.proposals) ? response.proposals : [],
      reports: Array.isArray(response.reports) ? response.reports : []
    };
  },

  async evolutionAction(proposalId: string, operation: 'transition' | 'rollback' | 'monitor', state?: string, reason?: string, minSamples?: number): Promise<RuntimeEvolutionProposal | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ proposal?: RuntimeEvolutionProposal }>('evolution_action', { proposalId, operation, state, reason, minSamples });
    return response.proposal;
  },

  async runModelTask(prompt: string, model?: string, options: RuntimeTaskOptions = {}): Promise<RuntimeTaskResponse> {
    if (!isTauriRuntime()) {
      return {
        ok: false,
        error: 'Web 预览没有连接 Cordis runtime',
        plugins: []
      };
    }
    return invoke<RuntimeTaskResponse>('run_model_task', { prompt, model, ...options });
  },

  async readClipboardImages(): Promise<Array<{ name: string; mediaType: string; dataUrl: string; sizeBytes: number }>> {
    if (!isTauriRuntime()) return [];
    return invoke<Array<{ name: string; mediaType: string; dataUrl: string; sizeBytes: number }>>('read_clipboard_images');
  },

  async revealInFileManager(path: string): Promise<void> {
    if (!isTauriRuntime()) throw new Error('请在桌面应用中打开产物所在目录');
    return invoke<void>('reveal_in_file_manager', { path });
  },

  async openArtifactPath(path: string): Promise<void> {
    if (!isTauriRuntime()) throw new Error('请在桌面应用中打开该产物');
    return invoke<void>('open_artifact_path', { path });
  },

  async listenRuntimeEvents(handler: (event: RuntimeEvent) => void): Promise<UnlistenFn | undefined> {
    if (!isTauriRuntime()) return undefined;
    return listen<RuntimeEvent>('runtime-event', (event) => handler(event.payload));
  },

  async listenTaskWorktree(
    handler: (notice: {
      clientSessionId: string;
      path: string;
      branch: string;
      primary?: string;
      baseCommit?: string;
      primaryDirtyCount?: number;
    }) => void
  ): Promise<UnlistenFn | undefined> {
    if (!isTauriRuntime()) return undefined;
    return listen<{
      clientSessionId?: string;
      path?: string;
      branch?: string;
      primary?: string;
      baseCommit?: string;
      primaryDirtyCount?: number;
    }>('task-worktree', (event) => {
      const clientSessionId = event.payload?.clientSessionId ?? '';
      const path = event.payload?.path ?? '';
      const branch = event.payload?.branch ?? '';
      if (!clientSessionId || !path) return;
      handler({
        clientSessionId,
        path,
        branch,
        ...(typeof event.payload?.primary === 'string' && event.payload.primary ? { primary: event.payload.primary } : {}),
        ...(typeof event.payload?.baseCommit === 'string' && event.payload.baseCommit ? { baseCommit: event.payload.baseCommit } : {}),
        ...(typeof event.payload?.primaryDirtyCount === 'number' ? { primaryDirtyCount: event.payload.primaryDirtyCount } : {})
      });
    });
  },

  async workspaceOccupancyStatus(workspacePath?: string): Promise<{
    workspace: string;
    occupied: boolean;
    worktreeReady: boolean;
    worktreeReason?: string;
    strictIsolation: boolean;
    occupants: Array<{
      sessionId: string;
      runId?: string;
      threadId?: string;
      pid?: number;
      startedAtMs?: number;
      workspace?: string;
      promptPreview?: string;
      readOnly?: boolean;
    }>;
  } | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke('workspace_occupancy_status', { workspacePath });
  },

  async listenTaskWorkspaceOccupancy(
    handler: (notice: {
      clientSessionId: string;
      workspace: string;
      mode: 'shared_primary' | 'blocked';
      stage: 'startup_preflight' | 'workspace_claim';
      reason: string;
      occupants: Array<{
        sessionId: string;
        runId?: string;
        threadId?: string;
        pid?: number;
        startedAtMs?: number;
        workspace?: string;
        promptPreview?: string;
        readOnly?: boolean;
      }>;
    }) => void
  ): Promise<UnlistenFn | undefined> {
    if (!isTauriRuntime()) return undefined;
    return listen<{
      clientSessionId?: string;
      workspace?: string;
      mode?: string;
      stage?: string;
      reason?: string;
      occupants?: Array<{
        sessionId?: string;
        runId?: string;
        threadId?: string;
        pid?: number;
        startedAtMs?: number;
        workspace?: string;
        promptPreview?: string;
        readOnly?: boolean;
      }>;
    }>('task-workspace-occupancy', (event) => {
      const clientSessionId = event.payload?.clientSessionId?.trim() ?? '';
      const workspace = event.payload?.workspace?.trim() ?? '';
      if (!clientSessionId || !workspace) return;
      const mode = event.payload?.mode === 'blocked' ? 'blocked' : 'shared_primary';
      const stage = event.payload?.stage === 'workspace_claim' ? 'workspace_claim' : 'startup_preflight';
      const reason = typeof event.payload?.reason === 'string' ? event.payload.reason.trim() : '';
      const occupants = Array.isArray(event.payload?.occupants)
        ? event.payload.occupants
          .filter((item): item is NonNullable<typeof item> => Boolean(item && typeof item.sessionId === 'string' && item.sessionId.trim()))
          .map((item) => ({
            sessionId: item.sessionId!.trim(),
            ...(typeof item.runId === 'string' && item.runId.trim() ? { runId: item.runId.trim() } : {}),
            ...(typeof item.threadId === 'string' && item.threadId.trim() ? { threadId: item.threadId.trim() } : {}),
            ...(typeof item.pid === 'number' && Number.isFinite(item.pid) ? { pid: item.pid } : {}),
            ...(typeof item.startedAtMs === 'number' && Number.isFinite(item.startedAtMs) ? { startedAtMs: item.startedAtMs } : {}),
            ...(typeof item.workspace === 'string' && item.workspace.trim() ? { workspace: item.workspace.trim() } : {}),
            ...(typeof item.promptPreview === 'string' && item.promptPreview.trim() ? { promptPreview: item.promptPreview.trim() } : {}),
            ...(typeof item.readOnly === 'boolean' ? { readOnly: item.readOnly } : {})
          }))
        : [];
      handler({ clientSessionId, workspace, mode, stage, reason, occupants });
    });
  },

  async listenContextSidecarStatus(handler: (status: RuntimeContextSidecarStatus) => void): Promise<UnlistenFn | undefined> {
    if (!isTauriRuntime()) return undefined;
    return listen<RuntimeContextSidecarStatus>('context-sidecar-status', (event) => handler(event.payload));
  },

  async listenDreamMaintenanceStatus(handler: (status: RuntimeDreamMaintenanceStatus) => void): Promise<UnlistenFn | undefined> {
    if (!isTauriRuntime()) return undefined;
    return listen<RuntimeDreamMaintenanceStatus>('dream-maintenance-status', (event) => handler(event.payload));
  },

  async showDesktopNotification(request: DesktopNotice): Promise<{ accepted: boolean; reason?: string }> {
    if (!isTauriRuntime()) return { accepted: false, reason: 'unsupported' };
    return invoke('show_desktop_notification', { request });
  },

  async listenDesktopNotificationActivated(handler: (payload: { kind?: string; runId?: string; requestId?: string }) => void): Promise<UnlistenFn | undefined> {
    if (!isTauriRuntime()) return undefined;
    return listen('desktop-notification-activated', (event) => handler(event.payload as { kind?: string; runId?: string; requestId?: string }));
  },

  async accessMode(): Promise<AccessStatus> {
    if (!isTauriRuntime()) return { mode: 'REQUIRE_APPROVAL', scope: 'USER_FILESYSTEM' };
    return invoke('access_mode');
  },

  async setAccessMode(mode: AccessMode, confirmed: boolean): Promise<AccessStatus> {
    if (!isTauriRuntime()) throw new Error('ACCESS_MODE_UNAVAILABLE');
    return invoke('set_access_mode', { mode, confirmed });
  },

  async resolveRuntimeApproval(requestId: string, approved: boolean, displayedDigest: string,
    target?: { sessionId?: string; runId?: string; alwaysAllow?: boolean; allowForTask?: boolean }): Promise<void> {
    if (!isTauriRuntime()) return;
    await invoke('resolve_runtime_approval', {
      requestId, approved, displayedDigest,
      ...(target?.alwaysAllow ? { alwaysAllow: true } : {}),
      ...(target?.allowForTask ? { allowForTask: true } : {}),
      ...(target?.sessionId ? { sessionId: target.sessionId } : {}),
      ...(target?.runId ? { runId: target.runId } : {})
    });
  },

  async resolveRuntimeClarification(requestId: string, answer: string,
    target?: { sessionId?: string; runId?: string; selectedOptionId?: string }): Promise<void> {
    if (!isTauriRuntime()) throw new Error('CLARIFICATION_UNAVAILABLE');
    await invoke('resolve_runtime_clarification', {
      requestId,
      answer,
      ...(target?.selectedOptionId ? { selectedOptionId: target.selectedOptionId } : {}),
      ...(target?.sessionId ? { sessionId: target.sessionId } : {}),
      ...(target?.runId ? { runId: target.runId } : {})
    });
  },

  async steerRuntimeTask(text: string, target?: { sessionId?: string; runId?: string }): Promise<void> {
    if (!isTauriRuntime()) throw new Error('STEERING_UNAVAILABLE');
    await invoke('steer_runtime_task', {
      text,
      ...(target?.sessionId ? { sessionId: target.sessionId } : {}),
      ...(target?.runId ? { runId: target.runId } : {})
    });
  },

  async cancelModelTask(target?: { sessionId?: string; runId?: string }): Promise<RuntimeCancellation> {
    if (!isTauriRuntime()) return { cancelled: false };
    return invoke<RuntimeCancellation>('cancel_model_task', {
      ...(target?.sessionId ? { sessionId: target.sessionId } : {}),
      ...(target?.runId ? { runId: target.runId } : {})
    });
  }
};
