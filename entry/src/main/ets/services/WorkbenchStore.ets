import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { asset } from '@kit.AssetStoreKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  AlwaysAllowRule,
  ExecutionRecord,
  PhaseEgressStat,
  RoutingDecisionRecord,
  SessionMetrics,
  TaskBudget
} from '@dda/workbench-shared';
import { ChatMessage, ImageAttachment, MessageRole, ModelUsage } from '../models/CodexTypes';
import { cleanupStalePendingFiles, encodeUtf8, publishText } from './LocalFileIO';
import { resolveDataRoot } from './LocalDataRoot';
import { validAttachments } from './LocalImages';
import { LocalSkill, validLocalSkill } from './LocalSkills';

export interface StoredTask {
  threadId: string;
  title: string;
  messages: ChatMessage[];
  draft: string;
  draftImages?: ImageAttachment[];
  incomplete?: boolean;
  runId?: string;
  queued?: string[];
  usage?: ModelUsage;
  projectId?: string;
  createdAtMs?: number;
  updatedAtMs?: number;
  composerModel?: string;
  composerReasoningEffort?: string;
  composerReasoningEfforts?: Record<string, string>;
  attentionState?: string; // 'approval' | 'running' | 'unseen' | 'seen'
  metrics?: SessionMetrics;
}

export interface StoredProject {
  id: string;
  name: string;
  sourcePath?: string;
  sourceUri?: string;
}

export interface ArchivedProject {
  id: string;
  name: string;
  archivedAtMs: number;
  sourcePath?: string;
  sourceUri?: string;
}

export interface ArchivedTask {
  task: StoredTask;
  archivedAtMs: number;
}

export interface StoredExperience {
  id: string;
  kind: string; // 'SKILL' | 'MEMORY' | 'SKIP'
  statement: string;
  scope: string;
  confidence: number;
  sensitivity: string; // 'PUBLIC' | 'INTERNAL' | 'SENSITIVE' | 'RESTRICTED'
  status: string; // 'ACTIVE' | 'RETRACTED' | 'PROPOSED' | 'CONFLICT'
  version: number;
  projectId?: string;
  sourceRunId?: string;
  updatedAtMs: number;
  expiresAtMs?: number;
  conflictWithId?: string;
  reviewReason?: string;
}

export interface DreamRunRecord {
  id: string;
  phase: string;
  status: string;
  candidates: number;
  merged: number;
  createdAtMs: number;
  summary: string;
}

export interface StoredTurnInput {
  history: ChatMessage[];
  prompt: string;
  images: ImageAttachment[];
}

export function restoreTurnInput(messages: ChatMessage[]): StoredTurnInput | undefined {
  let index = messages.length - 1;
  while (index >= 0 && messages[index].role !== MessageRole.User) { index--; }
  if (index < 0) { return undefined; }
  return { history: messages.slice(0, index), prompt: messages[index].text, images: messages[index].images?.slice() ?? [] };
}

// Capture the prompt and its assigned run together before a model or tool can
// run. The caller supplies a detached task snapshot and publishes it atomically.
export function stageStoredTurn(task: StoredTask, message: ChatMessage, title: string, runId: string, fromQueue: boolean): void {
  task.messages = task.messages.concat([message]);
  task.runId = runId;
  task.incomplete = true;
  task.title = title;
  task.updatedAtMs = Date.now();
  if (!task.createdAtMs) { task.createdAtMs = task.updatedAtMs; }
  if (fromQueue) { task.queued = (task.queued ?? []).slice(1); }
  else { task.draft = ''; task.draftImages = []; }
}

export interface StoredModelProfile {
  id?: string;
  name?: string;
  enabled?: boolean;
  baseUrl: string;
  model: string;
  visionModel?: string;
  hasSavedKey: boolean;
  provider?: string;
  protocol?: string;
  endpointOverride?: string;
  sessionHeader?: string;
  reasoningEffort?: string;
}

export interface WorkbenchState {
  current: StoredTask;
  tasks: StoredTask[];
  instructions: string;
  memories: string[];
  skills?: string[];
  localSkills?: LocalSkill[];
  projects?: StoredProject[];
  profiles?: StoredModelProfile[];
  maxOutputTokens?: number;
  baseUrl: string;
  model: string;
  visionModel?: string;
  hasSavedKey?: boolean;
  provider?: string;
  protocol?: string;
  endpointOverride?: string;
  sessionHeader?: string;
  reasoningEffort?: string;
  modelContextLimits?: Record<string, number>;
  modelReasoningEfforts?: Record<string, string>;
  providerCatalogs?: Record<string, string[]>;
  jevEnabled?: boolean;
  jevEndpoint?: string;
  jevModel?: string;
  jevHasSavedKey?: boolean;
  jevTimeoutMs?: number;
  jevFallbackEnabled?: boolean;
  jevFallbackEndpoint?: string;
  jevFallbackModel?: string;
  jevFallbackHasSavedKey?: boolean;
  archivedProjects?: ArchivedProject[];
  archivedTasks?: ArchivedTask[];
  accessMode?: string;
  alwaysAllowRules?: AlwaysAllowRule[];
  networkTargetsText?: string;
  experiences?: StoredExperience[];
  routingDecisions?: RoutingDecisionRecord[];
  phaseStats?: PhaseEgressStat[];
  executionRecords?: ExecutionRecord[];
  taskBudget?: TaskBudget;
  remoteEndpoint?: string;
  remoteProjectRoot?: string;
  execBridgeUrl?: string;
  execBridgeToken?: string;
  execBridgeHasSavedToken?: boolean;
  gitToken?: string;
  gitHasSavedToken?: boolean;
  lastProjectId?: string;
  dreamAutoEnabled?: boolean;
  dreamRuns?: DreamRunRecord[];
  imageGenEndpoint?: string;
  imageGenModel?: string;
  imageGenHasSavedKey?: boolean;
  notificationsEnabled?: boolean;
}

function stringList(list: string[]): boolean {
  return Array.isArray(list) && list.every((item: string) => typeof item === 'string');
}

function validProjectId(id: string): boolean {
  return id === 'default' || id === '__projectless__' || /^p-\d+$/.test(id);
}

function validCount(count: number): boolean {
  return Number.isSafeInteger(count) && count >= 0;
}

function validStringRecord(record: Record<string, string>): boolean {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return false;
  }
  const keys = Object.keys(record);
  for (let i = 0; i < keys.length; i += 1) {
    if (typeof record[keys[i]] !== 'string') {
      return false;
    }
  }
  return true;
}

function validMessage(msg: ChatMessage): boolean {
  return !!msg && typeof msg.id === 'string' && typeof msg.text === 'string' &&
    (msg.images === undefined || validAttachments(msg.images)) &&
    (msg.durationMs === undefined || typeof msg.durationMs === 'number') &&
    (msg.networkTarget === undefined || typeof msg.networkTarget === 'string') &&
    (msg.modelLabel === undefined || typeof msg.modelLabel === 'string') &&
    (msg.outcomeClass === undefined || typeof msg.outcomeClass === 'string') &&
    (msg.errorCode === undefined || typeof msg.errorCode === 'string') &&
    (msg.subagentLabel === undefined || typeof msg.subagentLabel === 'string') &&
    (msg.role === MessageRole.User || msg.role === MessageRole.Assistant ||
    msg.role === MessageRole.System || msg.role === MessageRole.Tool);
}

function validTask(task: StoredTask): boolean {
  return !!task && typeof task.threadId === 'string' && typeof task.title === 'string' &&
    typeof task.draft === 'string' && Array.isArray(task.messages) && task.messages.every(validMessage) &&
    (task.draftImages === undefined || validAttachments(task.draftImages)) &&
    (task.incomplete === undefined || typeof task.incomplete === 'boolean') &&
    (task.runId === undefined || typeof task.runId === 'string') &&
    (task.queued === undefined || stringList(task.queued)) &&
    (task.composerReasoningEffort === undefined || typeof task.composerReasoningEffort === 'string') &&
    (task.composerReasoningEfforts === undefined || validStringRecord(task.composerReasoningEfforts)) &&
    (task.usage === undefined || (!!task.usage && validCount(task.usage.inputTokens) &&
      validCount(task.usage.outputTokens) &&
      (task.usage.cachedTokens === undefined || validCount(task.usage.cachedTokens)))) &&
    (task.projectId === undefined || validProjectId(task.projectId));
}

export function decodeWorkbenchState(source: string): WorkbenchState {
  const state = JSON.parse(source) as WorkbenchState;
  if (!state || !validTask(state.current) || !Array.isArray(state.tasks) || !state.tasks.every(validTask) ||
    typeof state.instructions !== 'string' || !stringList(state.memories) ||
    (state.skills !== undefined && !stringList(state.skills)) ||
    (state.localSkills !== undefined && (!Array.isArray(state.localSkills) || !state.localSkills.every(validLocalSkill))) ||
    (state.projects !== undefined && (!Array.isArray(state.projects) ||
      !state.projects.every((p: StoredProject) => !!p && validProjectId(p.id) && typeof p.name === 'string' &&
        (p.sourcePath === undefined || typeof p.sourcePath === 'string') &&
        (p.sourceUri === undefined || typeof p.sourceUri === 'string')))) ||
    (state.profiles !== undefined && (!Array.isArray(state.profiles) ||
      !state.profiles.every((p: StoredModelProfile) => !!p && typeof p.baseUrl === 'string' &&
        typeof p.model === 'string' && typeof p.hasSavedKey === 'boolean' &&
        (p.visionModel === undefined || typeof p.visionModel === 'string') &&
        (p.reasoningEffort === undefined || typeof p.reasoningEffort === 'string')))) ||
    typeof state.baseUrl !== 'string' || typeof state.model !== 'string' ||
    (state.visionModel !== undefined && typeof state.visionModel !== 'string') ||
    (state.reasoningEffort !== undefined && typeof state.reasoningEffort !== 'string') ||
    (state.modelReasoningEfforts !== undefined && !validStringRecord(state.modelReasoningEfforts)) ||
    (state.maxOutputTokens !== undefined && !validCount(state.maxOutputTokens)) ||
    (state.hasSavedKey !== undefined && typeof state.hasSavedKey !== 'boolean') ||
    (state.jevEnabled !== undefined && typeof state.jevEnabled !== 'boolean') ||
    (state.jevEndpoint !== undefined && typeof state.jevEndpoint !== 'string') ||
    (state.jevModel !== undefined && typeof state.jevModel !== 'string') ||
    (state.jevHasSavedKey !== undefined && typeof state.jevHasSavedKey !== 'boolean') ||
    (state.jevTimeoutMs !== undefined && !validCount(state.jevTimeoutMs)) ||
    (state.jevFallbackEnabled !== undefined && typeof state.jevFallbackEnabled !== 'boolean') ||
    (state.jevFallbackEndpoint !== undefined && typeof state.jevFallbackEndpoint !== 'string') ||
    (state.jevFallbackModel !== undefined && typeof state.jevFallbackModel !== 'string') ||
    (state.jevFallbackHasSavedKey !== undefined && typeof state.jevFallbackHasSavedKey !== 'boolean') ||
    (state.execBridgeHasSavedToken !== undefined && typeof state.execBridgeHasSavedToken !== 'boolean') ||
    (state.gitHasSavedToken !== undefined && typeof state.gitHasSavedToken !== 'boolean') ||
    (state.archivedTasks !== undefined && (!Array.isArray(state.archivedTasks) ||
      !state.archivedTasks.every((item: ArchivedTask) => !!item && validTask(item.task) && typeof item.archivedAtMs === 'number')))) {
    throw new Error('本机会话文件格式无效');
  }
  return state;
}

export class WorkbenchStore {
  private readonly context: common.UIAbilityContext;
  private static writes: Promise<void> = Promise.resolve();

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private directory(): string {
    return resolveDataRoot(this.context);
  }

  private filename(): string {
    return this.directory() + '/workbench-v1.json';
  }

  configFilePath(): string {
    return this.filename();
  }

  async load(): Promise<WorkbenchState | null> {
    await WorkbenchStore.writes;
    const dir = this.directory();
    await cleanupStalePendingFiles(dir);
    try {
      return decodeWorkbenchState(await fs.readText(dir + '/workbench-v1.json'));
    } catch (err) {
      if ((err as BusinessError).code === 13900002) { return null; }
      throw err as Error;
    }
  }

  save(state: WorkbenchState): Promise<void> {
    // Snapshot the caller's state before scheduling I/O. Credentials are
    // handled separately; only these named fields belong in the history file.
    const snapshot: WorkbenchState = {
      current: state.current,
      tasks: state.tasks,
      instructions: state.instructions,
      memories: state.memories,
      skills: state.skills,
      localSkills: state.localSkills,
      projects: state.projects,
      profiles: state.profiles,
      baseUrl: state.baseUrl,
      model: state.model,
      visionModel: state.visionModel,
      hasSavedKey: state.hasSavedKey,
      maxOutputTokens: state.maxOutputTokens,
      provider: state.provider,
      protocol: state.protocol,
      endpointOverride: state.endpointOverride,
      sessionHeader: state.sessionHeader,
      reasoningEffort: state.reasoningEffort,
      modelContextLimits: state.modelContextLimits,
      modelReasoningEfforts: state.modelReasoningEfforts,
      providerCatalogs: state.providerCatalogs,
      jevEnabled: state.jevEnabled,
      jevEndpoint: state.jevEndpoint,
      jevModel: state.jevModel,
      jevHasSavedKey: state.jevHasSavedKey,
      jevTimeoutMs: state.jevTimeoutMs,
      jevFallbackEnabled: state.jevFallbackEnabled,
      jevFallbackEndpoint: state.jevFallbackEndpoint,
      jevFallbackModel: state.jevFallbackModel,
      jevFallbackHasSavedKey: state.jevFallbackHasSavedKey,
      archivedProjects: state.archivedProjects,
      archivedTasks: state.archivedTasks,
      accessMode: state.accessMode,
      alwaysAllowRules: state.alwaysAllowRules,
      networkTargetsText: state.networkTargetsText,
      experiences: state.experiences,
      routingDecisions: state.routingDecisions,
      phaseStats: state.phaseStats,
      executionRecords: state.executionRecords,
      taskBudget: state.taskBudget,
      remoteEndpoint: state.remoteEndpoint,
      remoteProjectRoot: state.remoteProjectRoot,
      execBridgeUrl: state.execBridgeUrl,
      execBridgeHasSavedToken: state.execBridgeHasSavedToken,
      gitHasSavedToken: state.gitHasSavedToken,
      lastProjectId: state.lastProjectId,
      dreamAutoEnabled: state.dreamAutoEnabled,
      dreamRuns: state.dreamRuns,
      imageGenEndpoint: state.imageGenEndpoint,
      imageGenModel: state.imageGenModel,
      imageGenHasSavedKey: state.imageGenHasSavedKey,
      notificationsEnabled: state.notificationsEnabled
    };
    const data = JSON.stringify(snapshot);
    const dir = this.directory();
    const targetFile = dir + '/workbench-v1.json';
    const write = WorkbenchStore.writes.then(() => publishText(dir, targetFile, data, true));
    WorkbenchStore.writes = write.catch(() => {});
    return write;
  }

  private async keyQueryByPrefix(baseUrl: string, prefix: string): Promise<asset.AssetMap> {
    const endpoint = baseUrl.trim().replace(/\/+$/, '');
    if (!endpoint) { throw new Error('保存凭据需要模型服务地址'); }
    const hash = cryptoFramework.createMd('SHA256');
    await hash.update({ data: encodeUtf8(prefix + endpoint) });
    const digest = await hash.digest();
    const attrs: asset.AssetMap = new Map<asset.Tag, asset.Value>();
    attrs.set(asset.Tag.ALIAS, digest.data);
    return attrs;
  }

  private async loadKeyByPrefix(baseUrl: string, prefix: string): Promise<string> {
    const query = await this.keyQueryByPrefix(baseUrl, prefix);
    query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    try {
      const records = await asset.query(query);
      if (!records.length) { return ''; }
      const value = records[0].get(asset.Tag.SECRET);
      if (!(value instanceof Uint8Array)) { throw new Error('模型凭据无法读取'); }
      return util.TextDecoder.create().decodeToString(value);
    } catch (err) {
      if ((err as BusinessError).code === asset.ErrorCode.NOT_FOUND) { return ''; }
      throw err as Error;
    }
  }

  private async saveKeyByPrefix(baseUrl: string, key: string, prefix: string): Promise<void> {
    const attrs = await this.keyQueryByPrefix(baseUrl, prefix);
    if (!key) {
      try {
        await asset.remove(attrs);
      } catch (err) {
        if ((err as BusinessError).code !== asset.ErrorCode.NOT_FOUND) { throw err as Error; }
      }
      return;
    }
    attrs.set(asset.Tag.SECRET, encodeUtf8(key));
    attrs.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.DEVICE_UNLOCKED);
    attrs.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    await asset.add(attrs);
  }

  async loadKey(baseUrl: string, jev: boolean = false): Promise<string> {
    return this.loadKeyByPrefix(baseUrl, jev ? 'dda-jev-key-v1:' : 'dda-provider-key-v1:');
  }

  async saveKey(baseUrl: string, key: string, jev: boolean = false): Promise<void> {
    await this.saveKeyByPrefix(baseUrl, key, jev ? 'dda-jev-key-v1:' : 'dda-provider-key-v1:');
  }

  async loadFallbackJevKey(endpoint: string): Promise<string> {
    return this.loadKeyByPrefix(endpoint, 'dda-jev-fallback-key-v1:');
  }

  async saveFallbackJevKey(endpoint: string, key: string): Promise<void> {
    await this.saveKeyByPrefix(endpoint, key, 'dda-jev-fallback-key-v1:');
  }

  async loadExecBridgeToken(bridgeUrl: string = 'default'): Promise<string> {
    const keyTarget = bridgeUrl.trim() || 'default';
    return this.loadKeyByPrefix(keyTarget, 'dda-exec-bridge-token-v1:');
  }

  async saveExecBridgeToken(token: string, bridgeUrl: string = 'default'): Promise<void> {
    const keyTarget = bridgeUrl.trim() || 'default';
    await this.saveKeyByPrefix(keyTarget, token.trim(), 'dda-exec-bridge-token-v1:');
  }

  async clearExecBridgeToken(bridgeUrl: string = 'default'): Promise<void> {
    const keyTarget = bridgeUrl.trim() || 'default';
    await this.saveKeyByPrefix(keyTarget, '', 'dda-exec-bridge-token-v1:');
  }

  async loadGitToken(): Promise<string> {
    return this.loadKeyByPrefix('default', 'dda-git-token-v1:');
  }

  async saveGitToken(token: string): Promise<void> {
    await this.saveKeyByPrefix('default', token.trim(), 'dda-git-token-v1:');
  }

  async clearGitToken(): Promise<void> {
    await this.saveKeyByPrefix('default', '', 'dda-git-token-v1:');
  }

  async loadNamedSecret(alias: string): Promise<string> {
    const clean = alias.trim();
    if (!clean) { return ''; }
    return this.loadKeyByPrefix(clean, 'dda-named-secret-v1:');
  }

  async saveNamedSecret(alias: string, secret: string): Promise<void> {
    const clean = alias.trim();
    if (!clean) { throw new Error('保存凭据需要有效的别名'); }
    await this.saveKeyByPrefix(clean, secret.trim(), 'dda-named-secret-v1:');
  }

  async deleteNamedSecret(alias: string): Promise<void> {
    const clean = alias.trim();
    if (!clean) { return; }
    await this.saveKeyByPrefix(clean, '', 'dda-named-secret-v1:');
  }
}
