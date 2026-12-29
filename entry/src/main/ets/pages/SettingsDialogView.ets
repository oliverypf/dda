import {
  computeCacheHitRate,
  defaultProtocolForProvider,
  deriveProviderKey,
  formatBytes,
  formatQualifiedModelId,
  formatTimestamp,
  formatTokenCount,
  MAX_CONTEXT_LIMIT_TOKENS,
  MIN_CONTEXT_LIMIT_TOKENS,
  MODEL_PROVIDER_PRESETS,
  ModelProviderPreset,
  normalizeReasoningEffort,
  parseContextLimitTokens,
  parseQualifiedModelId,
  PhaseEgressStat,
  phaseDisplayName,
  PROTOCOL_OPTIONS,
  protocolLabel,
  PROVIDER_OPTIONS,
  providerLabel,
  REASONING_EFFORT_OPTIONS,
  reasoningEffortLabel,
  reasoningEffortShortLabel,
  resolveContextLimitTokens,
  resolveModelReasoningEffort,
  RoutingDecisionRecord,
  RoutingOptionRecord,
  supportsVisionModelId,
  visionModelHintText
} from '@dda/workbench-shared';
import {
  DEFAULT_JEV_ENDPOINT,
  DEFAULT_JEV_FALLBACK_ENDPOINT,
  DEFAULT_JEV_FALLBACK_MODEL,
  DEFAULT_JEV_MODEL,
  DEFAULT_JEV_TIMEOUT_MS
} from '../services/LocalRoleOrchestrator';
import { DataRootStatus } from '../services/LocalDataRoot';
import { WorkbenchStorageSummary } from '../services/LocalStorageMaintenance';
import {
  ArchivedProject,
  ArchivedTask,
  StoredModelProfile,
  StoredTask
} from '../services/WorkbenchStore';
import { ConnectorRecord, ConnectorTestResult, ConnectorUpsertInput } from '../services/LocalConnectors';
import {
  WechatConfigPatch,
  WechatLocalState,
  WechatQrPollResult,
  WechatQrStartResult
} from '../services/LocalWechat';
import { ConnectorsSettingsView } from './ConnectorsSettingsView';

export interface SettingsModelSavePayload {
  providerName?: string;
  providerEnabled?: boolean;
  provider: string;
  protocol: string;
  baseUrl: string;
  endpointOverride: string;
  model: string;
  visionModel: string;
  contextLimitTokens: number;
  maxOutputTokens: number;
  apiKey: string;
  sessionHeader: string;
  reasoningEffort: string;
  modelContextLimits: Record<string, number>;
  modelReasoningEfforts: Record<string, string>;
}

export interface SettingsJevSavePayload {
  enabled: boolean;
  endpoint: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  fallbackEnabled: boolean;
  fallbackEndpoint: string;
  fallbackModel: string;
  fallbackApiKey: string;
}

interface SettingsSectionMeta {
  id: string;
  label: string;
  editable: boolean;
  keywords: string;
}

const SETTINGS_SECTIONS: SettingsSectionMeta[] = [
  { id: 'model', label: '模型配置', editable: true,
    keywords: '模型配置 provider 协议 protocol model 视觉模型 vision 思考强度 reasoning effort 上下文上限 base url endpoint api key 会话 header 模型目录 获取可用模型 连接方式 app server 演示' },
  { id: 'routing', label: '模型与路由', editable: false,
    keywords: '模型与路由 全局默认模型 缓存命中率 成本 token 规划 执行 验证 决策 路由' },
  { id: 'connectors', label: '连接器', editable: false,
    keywords: '连接器 connectors 微信 wechat weixin ilink 扫码 机器人 远程对话 github rest webhook mcp 外部服务 凭据' },
  { id: 'jev', label: 'Jev 决策平面', editable: true,
    keywords: 'jev 决策平面 角色编排 endpoint 超时 timeout 降级 fallback google opencode go gemini' },
  { id: 'personalization', label: '个性化', editable: true,
    keywords: '个性化 自定义指令 回复 偏好 instructions' },
  { id: 'storage', label: '存储', editable: false,
    keywords: '存储 数据库 占用 路径 投影 时间线 归档旧记录 压缩 清理' },
  { id: 'archive', label: '已归档', editable: false,
    keywords: '已归档 项目 会话 恢复 查看' }
];

@Component
struct SettingsFieldRow {
  @Prop label: string = '';
  @Prop hint: string = '';
  @Prop value: string = '';
  @Prop isPassword: boolean = false;
  @Prop subHint: string = '';
  onValueChange: (val: string) => void = () => {};

  build() {
    Column({ space: 5 }) {
      Text(this.label).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      if (this.subHint) {
        Text(this.subHint).fontSize(13).fontColor($r('app.color.wb_muted'));
      }
      TextInput({ text: this.value, placeholder: this.hint })
        .type(this.isPassword ? InputType.Password : InputType.Normal)
        .height(42).width('100%').fontSize(15)
        .fontColor($r('app.color.wb_text')).placeholderColor($r('app.color.wb_muted'))
        .padding({ left: 10, right: 10 }).borderRadius(7)
        .backgroundColor($r('app.color.wb_canvas'))
        .border({ width: 1, color: $r('app.color.wb_border') })
        .onChange((val: string) => this.onValueChange(val));
    }.width('100%').alignItems(HorizontalAlign.Start);
  }
}

@Component
struct SettingsSmallButton {
  @Prop label: string = '';
  @Prop primary: boolean = false;
  @Prop isEnabled: boolean = true;
  action: () => void = () => {};

  build() {
    Button(this.label, { type: ButtonType.Normal })
      .height(38).fontSize(14).borderRadius(6).padding({ left: 12, right: 12 })
      .fontColor(this.primary ? Color.White : $r('app.color.wb_text'))
      .backgroundColor(this.primary ? $r('app.color.wb_blue') : $r('app.color.wb_surface'))
      .border({ width: this.primary ? 0 : 1, color: $r('app.color.wb_border') })
      .enabled(this.isEnabled)
      .onClick(() => this.action());
  }
}

@Component
export struct SettingsDialogView {
  @Prop availableWidth: number = 1000;
  @Prop mode: string = 'local';
  @Prop hydrated: boolean = true;
  @Prop isBusy: boolean = false;
  @Prop switching: boolean = false;
  @Prop initialSection: string = 'model';
  @Prop connectors: ConnectorRecord[] = [];
  onSaveConnector: (input: ConnectorUpsertInput) => Promise<void> = async () => {};
  onDeleteConnector: (id: string) => Promise<void> = async () => {};
  onTestConnector: (id: string) => Promise<ConnectorTestResult> = async () => ({
    ok: false, toolNames: [], message: '未就绪', latencyMs: 0
  });
  @Prop wechatState: WechatLocalState | undefined = undefined;
  onWechatStartQr: () => Promise<WechatQrStartResult> = async () => ({
    ok: false, qrcode: '', qrcodeImgContent: '', error: '未就绪'
  });
  onWechatPollQr: (qrcode: string) => Promise<WechatQrPollResult> = async () => ({
    ok: false, status: 'wait', error: '未就绪'
  });
  onWechatUpdateConfig: (patch: WechatConfigPatch) => Promise<void> = async () => {};
  onWechatLogout: () => Promise<void> = async () => {};
  @Prop imageGenEndpoint: string = '';
  @Prop imageGenModel: string = '';
  @Prop imageGenHasSavedKey: boolean = false;
  @Prop notificationsEnabled: boolean = true;
  onSaveImageGen: (endpoint: string, model: string, apiKey: string) => Promise<void> = async () => {};
  onToggleNotifications: (enabled: boolean) => void = () => {};
  @Prop currentProvider: string = 'openai-chat';
  @Prop currentProtocol: string = 'chat-completions';
  @Prop currentBaseUrl: string = 'https://api.openai.com/v1';
  @Prop currentEndpointOverride: string = '';
  @Prop currentModel: string = '';
  @Prop currentVisionModel: string = '';
  @Prop currentMaxOutputTokens: number = 0;
  @Prop currentSessionHeader: string = '';
  @Prop currentReasoningEffort: string = 'auto';
  @Prop hasSavedKey: boolean = false;
  @Prop modelContextLimits: Record<string, number> = {};
  @Prop modelReasoningEfforts: Record<string, string> = {};
  @Prop providerCatalogs: Record<string, string[]> = {};
  @Prop profiles: StoredModelProfile[] = [];
  @Prop jevEnabled: boolean = false;
  @Prop jevEndpoint: string = DEFAULT_JEV_ENDPOINT;
  @Prop jevModel: string = DEFAULT_JEV_MODEL;
  @Prop jevHasSavedKey: boolean = false;
  @Prop jevTimeoutMs: number = DEFAULT_JEV_TIMEOUT_MS;
  @Prop jevFallbackEnabled: boolean = true;
  @Prop jevFallbackEndpoint: string = DEFAULT_JEV_FALLBACK_ENDPOINT;
  @Prop jevFallbackModel: string = DEFAULT_JEV_FALLBACK_MODEL;
  @Prop jevFallbackHasSavedKey: boolean = false;
  @Prop instructions: string = '';
  @Prop configFilePath: string = 'workbench-v1.json';
  @Prop timelineCount: number = 0;
  @Prop storageSummary: WorkbenchStorageSummary | undefined = undefined;
  @Prop dataRootStatus: DataRootStatus | undefined = undefined;
  @Prop archivedProjects: ArchivedProject[] = [];
  @Prop archivedTasks: ArchivedTask[] = [];
  @Prop routingDecisions: RoutingDecisionRecord[] = [];
  @Prop phaseStats: PhaseEgressStat[] = [];
  @Prop remoteEndpoint: string = '';
  @Prop remoteProjectRoot: string = '/workspace';
  @Prop execBridgeUrl: string = '';
  @Prop execBridgeToken: string = '';
  @Prop gitToken: string = '';
  @Prop notice: string = '';
  @Prop noticeIsError: boolean = false;

  @State private activeSection: string = 'model';
  @State private searchQuery: string = '';
  @State private editProviderName: string = '';
  @State private editProviderEnabled: boolean = true;
  @State private editProvider: string = 'openai-chat';
  @State private editProtocol: string = 'chat-completions';
  @State private editBaseUrl: string = '';
  @State private editEndpointOverride: string = '';
  @State private editModel: string = '';
  @State private editVisionModel: string = '';
  @State private editContextLimit: string = '128000';
  @State private editMaxOutputTokens: string = '';
  @State private editApiKey: string = '';
  @State private editSessionHeader: string = '';
  @State private editReasoningEffort: string = 'auto';
  @State private editLimitsMap: Record<string, string> = {};
  @State private editReasoningMap: Record<string, string> = {};
  @State private editJevEnabled: boolean = false;
  @State private editJevEndpoint: string = DEFAULT_JEV_ENDPOINT;
  @State private editJevModel: string = DEFAULT_JEV_MODEL;
  @State private editJevKey: string = '';
  @State private editJevTimeoutMs: string = String(DEFAULT_JEV_TIMEOUT_MS);
  @State private editJevFallbackEnabled: boolean = true;
  @State private editJevFallbackEndpoint: string = DEFAULT_JEV_FALLBACK_ENDPOINT;
  @State private editJevFallbackModel: string = DEFAULT_JEV_FALLBACK_MODEL;
  @State private editJevFallbackKey: string = '';
  @State private editInstructions: string = '';
  @State private editRemoteEndpoint: string = '';
  @State private editRemoteProjectRoot: string = '/workspace';
  @State private editExecBridgeUrl: string = '';
  @State private editExecBridgeToken: string = '';
  @State private editGitToken: string = '';
  @State private editImageGenEndpoint: string = '';
  @State private editImageGenModel: string = '';
  @State private editImageGenKey: string = '';
  @State private testingBridge: boolean = false;
  @State private fetchedCatalog: string[] = [];
  @State private catalogPickerOpen: boolean = false;
  @State private catalogSelection: string[] = [];
  @State private fetchingCatalog: boolean = false;
  @State private selectedRunId: string = '';
  @State private localNotice: string = '';
  @State private localError: boolean = false;

  onClose: () => void = () => {};
  onSaveModel: (payload: SettingsModelSavePayload) => Promise<void> = async () => {};
  onSaveJev: (payload: SettingsJevSavePayload) => Promise<void> = async () => {};
  onSavePersonalization: (instructions: string) => Promise<void> = async () => {};
  onFetchCatalog: (baseUrl: string, protocol: string, apiKey: string, provider?: string) => Promise<string[]> = async () => [];
  onSaveProviderCatalog: (providerKey: string, models: string[]) => Promise<void> = async () => {};
  onForgetKey: () => Promise<void> = async () => {};
  onForgetJevKey: () => Promise<void> = async () => {};
  onForgetFallbackJevKey: () => Promise<void> = async () => {};
  onDeleteProfile: (baseUrl: string, model: string) => Promise<void> = async () => {};
  onArchiveStale: () => Promise<string> = async () => '';
  onRefreshStorage: () => Promise<void> = async () => {};
  onUsePublicDocumentsDir: () => Promise<string> = async () => '';
  onPickPublicDataDir: () => Promise<string> = async () => '';
  onReauthorizeDataDir: () => Promise<string> = async () => '';
  onResetDataDirToSandbox: () => Promise<string> = async () => '';
  onRestoreProject: (id: string) => Promise<void> = async () => {};
  onRestoreTask: (threadId: string) => Promise<void> = async () => {};
  onViewArchivedTask: (task: StoredTask) => Promise<void> = async () => {};
  onSwitchMode: (mode: string, remoteEndpoint: string, remoteProjectRoot: string) => Promise<void> = async () => {};
  onSaveExecBridge: (bridgeUrl: string, bridgeToken: string) => Promise<void> = async () => {};
  onTestExecBridge: (bridgeUrl: string, bridgeToken: string) => Promise<string> = async () => '';
  onSaveGitToken: (token: string) => Promise<void> = async () => {};

  aboutToAppear(): void {
    this.activeSection = this.initialSection || 'model';
    this.editProvider = this.currentProvider || 'openai-chat';
    this.editProtocol = this.currentProtocol || defaultProtocolForProvider(this.editProvider);
    const matchingProfile = this.profiles.find((p: StoredModelProfile) =>
      p.model === this.currentModel && p.baseUrl === this.currentBaseUrl);
    this.editProviderName = matchingProfile?.name ?? '';
    this.editProviderEnabled = matchingProfile ? (matchingProfile.enabled !== false) : true;
    this.editBaseUrl = this.currentBaseUrl.replace(/\/(?:chat\/completions|responses|messages)$/, '');
    this.editEndpointOverride = this.currentEndpointOverride;
    this.editModel = this.currentModel;
    this.editVisionModel = this.currentVisionModel;
    this.editContextLimit = String(resolveContextLimitTokens({
      modelId: this.currentModel,
      limits: this.modelContextLimits
    }).tokens);
    this.editMaxOutputTokens = this.currentMaxOutputTokens > 0 ? String(this.currentMaxOutputTokens) : '';
    this.editApiKey = '';
    this.editSessionHeader = this.currentSessionHeader;
    const limitsCopy: Record<string, string> = {};
    const keys = Object.keys(this.modelContextLimits);
    for (const key of keys) {
      limitsCopy[key] = String(this.modelContextLimits[key]);
    }
    this.editLimitsMap = limitsCopy;
    const effortsCopy: Record<string, string> = {};
    const effortKeys = Object.keys(this.modelReasoningEfforts);
    for (const key of effortKeys) {
      effortsCopy[key] = normalizeReasoningEffort(this.modelReasoningEfforts[key]);
    }
    this.editReasoningMap = effortsCopy;
    this.editReasoningEffort = resolveModelReasoningEffort({
      modelId: this.currentModel,
      efforts: effortsCopy,
      defaultEffort: this.currentReasoningEffort,
      defaultModelId: this.currentModel
    }).effort;
    this.editJevEnabled = this.jevEnabled;
    this.editJevEndpoint = this.jevEndpoint || DEFAULT_JEV_ENDPOINT;
    this.editJevModel = this.jevModel || DEFAULT_JEV_MODEL;
    this.editJevKey = '';
    this.editJevTimeoutMs = String(this.jevTimeoutMs || DEFAULT_JEV_TIMEOUT_MS);
    this.editJevFallbackEnabled = this.jevFallbackEnabled;
    this.editJevFallbackEndpoint = this.jevFallbackEndpoint || DEFAULT_JEV_FALLBACK_ENDPOINT;
    this.editJevFallbackModel = this.jevFallbackModel || DEFAULT_JEV_FALLBACK_MODEL;
    this.editJevFallbackKey = '';
    this.editInstructions = this.instructions;
    this.editRemoteEndpoint = this.remoteEndpoint;
    this.editRemoteProjectRoot = this.remoteProjectRoot || '/workspace';
    this.editExecBridgeUrl = this.execBridgeUrl;
    this.editExecBridgeToken = this.execBridgeToken;
    this.editGitToken = this.gitToken;
    this.editImageGenEndpoint = this.imageGenEndpoint;
    this.editImageGenModel = this.imageGenModel;
    this.editImageGenKey = '';
    if (this.routingDecisions.length > 0) {
      this.selectedRunId = this.routingDecisions[0].runId;
    }
  }

  private currentProviderKey(): string {
    return deriveProviderKey(this.editProvider, this.editBaseUrl);
  }

  private savedCatalogForCurrentProvider(): string[] {
    const key = this.currentProviderKey();
    return (this.providerCatalogs[key] ?? []).slice();
  }

  private visionCatalogEntries(): Array<{ value: string; label: string }> {
    const entries: Array<{ value: string; label: string }> = [{ value: '', label: '无（不单独配置）' }];
    const seen = new Set<string>();
    const currentKey = this.currentProviderKey();
    const currentList = this.savedCatalogForCurrentProvider();
    for (let i = 0; i < currentList.length; i += 1) {
      const id = currentList[i].trim();
      if (!id) { continue; }
      const qualified = formatQualifiedModelId(currentKey, id);
      if (seen.has(qualified)) { continue; }
      seen.add(qualified);
      entries.push({
        value: qualified,
        label: supportsVisionModelId(id, this.editProvider, this.editProtocol) ? id + '（视觉）' : id
      });
    }
    for (let pIdx = 0; pIdx < this.profiles.length; pIdx += 1) {
      const profile = this.profiles[pIdx];
      if (!profile || profile.enabled === false) { continue; }
      const pProvider = profile.provider || 'openai-chat';
      const pProtocol = profile.protocol || defaultProtocolForProvider(pProvider);
      if (pProvider === 'deepseek' || pProtocol === 'deepseek-harness') { continue; }
      const pKey = deriveProviderKey(pProvider, profile.baseUrl);
      const pName = profile.name?.trim() || pKey;
      const candidateIds: string[] = [];
      if (profile.model?.trim()) { candidateIds.push(profile.model.trim()); }
      const pCatalog = this.providerCatalogs[pKey] ?? [];
      for (let mIdx = 0; mIdx < pCatalog.length; mIdx += 1) {
        const mId = pCatalog[mIdx].trim();
        if (mId && !candidateIds.includes(mId)) { candidateIds.push(mId); }
      }
      for (let cIdx = 0; cIdx < candidateIds.length; cIdx += 1) {
        const mId = candidateIds[cIdx];
        const qualified = formatQualifiedModelId(pKey, mId);
        if (seen.has(qualified)) { continue; }
        seen.add(qualified);
        const tag = supportsVisionModelId(mId, pProvider, pProtocol) ? '（视觉）' : '';
        entries.push({
          value: qualified,
          label: pName + ' · ' + mId + tag
        });
      }
    }
    return entries;
  }

  private visionCatalogOptions(): SelectOption[] {
    return this.visionCatalogEntries().map((item): SelectOption => { return { value: item.label }; });
  }

  private matchesSearch(section: SettingsSectionMeta): boolean {
    const q = this.searchQuery.trim().toLowerCase();
    if (!q) { return true; }
    return section.label.toLowerCase().includes(q) || section.keywords.toLowerCase().includes(q);
  }

  private visibleSections(): SettingsSectionMeta[] {
    return SETTINGS_SECTIONS.filter((item: SettingsSectionMeta) => this.matchesSearch(item));
  }

  private showSaveBar(): boolean {
    const q = this.searchQuery.trim();
    if (q) {
      return this.visibleSections().some((item: SettingsSectionMeta) => item.editable);
    }
    const current = SETTINGS_SECTIONS.find((item: SettingsSectionMeta) => item.id === this.activeSection);
    return current ? current.editable : false;
  }

  private setFeedback(msg: string, isError: boolean = false): void {
    this.localNotice = msg;
    this.localError = isError;
  }

  private updateModelAndContext(modelId: string): void {
    this.editModel = modelId;
    const resolved = resolveContextLimitTokens({ modelId: modelId, limits: this.modelContextLimits });
    this.editContextLimit = String(resolved.tokens);
    this.editReasoningEffort = resolveModelReasoningEffort({
      modelId: modelId,
      efforts: this.editReasoningMap,
      defaultEffort: this.currentReasoningEffort,
      defaultModelId: this.currentModel
    }).effort;
  }

  private async handleFetchCatalog(): Promise<void> {
    if (this.fetchingCatalog || this.switching) { return; }
    this.fetchingCatalog = true;
    this.setFeedback('正在获取可用模型…', false);
    try {
      const remote = await this.onFetchCatalog(this.editBaseUrl, this.editProtocol, this.editApiKey, this.editProvider);
      const saved = this.savedCatalogForCurrentProvider();
      const merged: string[] = [];
      for (const id of remote) {
        if (!merged.includes(id)) { merged.push(id); }
      }
      for (const id of saved) {
        if (!merged.includes(id)) { merged.push(id); }
      }
      this.fetchedCatalog = merged;
      this.catalogSelection = saved.length > 0 ? saved.slice() : remote.slice(0, 12);
      this.catalogPickerOpen = true;
      this.setFeedback('已读取 ' + remote.length + ' 个远程模型，勾选需要加入模型目录的项目。', false);
    } catch (error) {
      this.setFeedback('获取可用模型失败：' + (error as Error).message, true);
    } finally {
      this.fetchingCatalog = false;
    }
  }

  private toggleCatalogItem(modelId: string): void {
    if (this.catalogSelection.includes(modelId)) {
      this.catalogSelection = this.catalogSelection.filter((item: string) => item !== modelId);
    } else {
      this.catalogSelection = this.catalogSelection.concat([modelId]);
    }
  }

  private async confirmCatalogPicker(): Promise<void> {
    const key = this.currentProviderKey();
    await this.onSaveProviderCatalog(key, this.catalogSelection.slice());
    this.catalogPickerOpen = false;
    this.setFeedback('已更新提供方模型目录（' + this.catalogSelection.length + ' 个模型）。', false);
  }

  private async handleSave(): Promise<void> {
    if (this.switching || this.isBusy) { return; }
    this.setFeedback('', false);
    try {
      const section = this.activeSection;
      if (section === 'model') {
        const parsedLimit = parseContextLimitTokens(this.editContextLimit);
        if (parsedLimit === undefined) {
          this.setFeedback('上下文上限须为 ' + MIN_CONTEXT_LIMIT_TOKENS + ' 至 ' + MAX_CONTEXT_LIMIT_TOKENS + ' 之间的整数。', true);
          return;
        }
        const maxOutStr = this.editMaxOutputTokens.trim();
        let maxOut = 0;
        if (maxOutStr) {
          if (!/^[1-9]\d*$/.test(maxOutStr) || !Number.isSafeInteger(Number(maxOutStr))) {
            this.setFeedback('输出上限须为正整数，留空使用服务默认值。', true);
            return;
          }
          maxOut = Number(maxOutStr);
        }
        const nextLimits: Record<string, number> = {};
        const limitKeys = Object.keys(this.editLimitsMap);
        for (const k of limitKeys) {
          const parsed = parseContextLimitTokens(this.editLimitsMap[k]);
          if (parsed !== undefined) { nextLimits[k] = parsed; }
        }
        if (this.editModel.trim()) {
          nextLimits[this.editModel.trim()] = parsedLimit;
        }
        const nextEfforts: Record<string, string> = {};
        const effortKeys = Object.keys(this.editReasoningMap);
        for (const k of effortKeys) {
          nextEfforts[k] = normalizeReasoningEffort(this.editReasoningMap[k]);
        }
        if (this.editModel.trim()) {
          nextEfforts[this.editModel.trim()] = normalizeReasoningEffort(this.editReasoningEffort);
        }
        await this.onSaveModel({
          providerName: this.editProviderName.trim() || undefined,
          providerEnabled: this.editProviderEnabled,
          provider: this.editProvider,
          protocol: this.editProtocol,
          baseUrl: this.editBaseUrl,
          endpointOverride: this.editEndpointOverride,
          model: this.editModel,
          visionModel: this.editVisionModel.trim(),
          contextLimitTokens: parsedLimit,
          maxOutputTokens: maxOut,
          apiKey: this.editApiKey,
          sessionHeader: this.editSessionHeader,
          reasoningEffort: normalizeReasoningEffort(this.editReasoningEffort),
          modelContextLimits: nextLimits,
          modelReasoningEfforts: nextEfforts
        });
        await this.onSaveExecBridge(this.editExecBridgeUrl, this.editExecBridgeToken);
        this.editApiKey = '';
        this.setFeedback('配置已保存，下一次任务会使用新配置。', false);
      } else if (section === 'jev') {
        const timeoutNum = Number(this.editJevTimeoutMs.trim() || String(DEFAULT_JEV_TIMEOUT_MS));
        if (!Number.isInteger(timeoutNum) || timeoutNum < 100 || timeoutNum > 10000) {
          this.setFeedback('请求超时须在 100 至 10000 毫秒之间。', true);
          return;
        }
        await this.onSaveJev({
          enabled: this.editJevEnabled,
          endpoint: this.editJevEndpoint,
          model: this.editJevModel,
          apiKey: this.editJevKey,
          timeoutMs: timeoutNum,
          fallbackEnabled: this.editJevFallbackEnabled,
          fallbackEndpoint: this.editJevFallbackEndpoint,
          fallbackModel: this.editJevFallbackModel,
          fallbackApiKey: this.editJevFallbackKey
        });
        this.editJevKey = '';
        this.editJevFallbackKey = '';
        this.setFeedback('配置已保存，下一次任务会使用新配置。', false);
      } else if (section === 'personalization') {
        await this.onSavePersonalization(this.editInstructions);
        this.setFeedback('配置已保存，下一次任务会使用新配置。', false);
      }
    } catch (error) {
      this.setFeedback((error as Error).message, true);
    }
  }

  private recentRunIds(): string[] {
    const ids: string[] = [];
    for (const dec of this.routingDecisions) {
      if (!ids.includes(dec.runId)) { ids.push(dec.runId); }
      if (ids.length >= 8) { break; }
    }
    return ids;
  }

  private totalUsageSummary(): string {
    let input = 0;
    let output = 0;
    let cached = 0;
    for (const stat of this.phaseStats) {
      input += stat.inputTokens;
      output += stat.outputTokens;
      cached += stat.cachedTokens;
    }
    if (input === 0 && output === 0) { return '暂无累计调用统计'; }
    return '输入 ' + formatTokenCount(input) + ' · 输出 ' + formatTokenCount(output) +
      ' · 缓存命中率 ' + computeCacheHitRate(input, cached);
  }

  private totalCacheHitRate(): string {
    let input = 0;
    let cached = 0;
    for (const stat of this.phaseStats) {
      input += stat.inputTokens;
      cached += stat.cachedTokens;
    }
    return input > 0 ? computeCacheHitRate(input, cached) : '未知';
  }

  @Builder
  private sectionCard(title: string, subtitle: string = '') {
    Column({ space: 4 }) {
      Text(title).fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
      if (subtitle) {
        Text(subtitle).fontSize(14).fontColor($r('app.color.wb_secondary'));
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private renderModelSection() {
    Column({ space: 14 }) {
      this.sectionCard('模型配置', '配置全局默认模型连接与提供方模型目录。API 密钥由鸿蒙 Asset Store 安全加密存储。');

      Column({ space: 12 }) {
        Text('模型连接').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        if (this.profiles.length > 0) {
          Row({ space: 8 }) {
            Select(this.profiles.map((p: StoredModelProfile): SelectOption => {
              const title = p.name?.trim() ? p.name.trim() + ' · ' + p.model : p.model;
              return { value: title + (p.enabled === false ? '（停用）' : '') + ' · ' + p.baseUrl };
            })).value('从已保存供应商切换').layoutWeight(1).height(40)
              .onSelect((index: number) => {
                const p = this.profiles[index];
                this.editProviderName = p.name ?? '';
                this.editProviderEnabled = p.enabled !== false;
                this.editProvider = p.provider || (p.baseUrl.endsWith('/responses') ? 'openai' : (p.baseUrl.endsWith('/messages') ? 'anthropic' : 'openai-chat'));
                this.editProtocol = p.protocol || defaultProtocolForProvider(this.editProvider);
                this.editBaseUrl = p.baseUrl.replace(/\/(?:chat\/completions|responses|messages)$/, '');
                this.editEndpointOverride = p.endpointOverride ?? '';
                this.editSessionHeader = p.sessionHeader ?? '';
                this.updateModelAndContext(p.model);
                if (p.reasoningEffort) {
                  this.editReasoningEffort = normalizeReasoningEffort(p.reasoningEffort);
                }
                this.editApiKey = '';
              });
            if (this.editModel) {
              SettingsSmallButton({
                label: '删除配置',
                isEnabled: !this.isBusy && !this.switching,
                action: () => { this.onDeleteProfile(this.currentBaseUrl, this.editModel); }
              });
            }
          }.width('100%');
        }

        Column({ space: 5 }) {
          Text('快速填入厂商预设').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          Select(MODEL_PROVIDER_PRESETS.map((preset: ModelProviderPreset): SelectOption => {
            return { value: preset.name };
          })).value('选择常用厂商预设快速填入…').width('100%').height(42)
            .onSelect((index: number) => {
              const preset = MODEL_PROVIDER_PRESETS[index];
              if (!preset) { return; }
              this.editProviderName = preset.name;
              this.editProviderEnabled = true;
              this.editProvider = preset.provider;
              this.editProtocol = preset.protocol;
              this.editBaseUrl = preset.baseURL;
              this.editEndpointOverride = '';
              this.editSessionHeader = preset.sessionHeader ?? '';
              this.updateModelAndContext(preset.defaultModel);
              this.editApiKey = '';
              this.setFeedback('已填入 ' + preset.name + ' 预设，填写 API Key 后保存即可生效。', false);
            });
        }.width('100%').alignItems(HorizontalAlign.Start);

        Row({ space: 10 }) {
          Column({ space: 4 }) {
            Text('供应商名称（可选）').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            TextInput({ text: this.editProviderName, placeholder: '例如 Anthropic / 硅基流动' })
              .height(42).width('100%').fontSize(15)
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
              .border({ width: 1, color: $r('app.color.wb_border'), radius: 7 })
              .onChange((val: string) => { this.editProviderName = val; });
          }.layoutWeight(2).alignItems(HorizontalAlign.Start);
          Column({ space: 4 }) {
            Text('启用').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            Select([{ value: '启用' }, { value: '停用' }])
              .value(this.editProviderEnabled ? '启用' : '停用')
              .height(42).width('100%')
              .onSelect((index: number) => {
                this.editProviderEnabled = index === 0;
              });
          }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        }.width('100%');

        Column({ space: 5 }) {
          Text('Provider').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          Select(PROVIDER_OPTIONS.map((item): SelectOption => { return { value: item.label }; }))
            .value(providerLabel(this.editProvider)).width('100%').height(42)
            .onSelect((index: number) => {
              const selected = PROVIDER_OPTIONS[index];
              this.editProvider = selected.id;
              this.editProtocol = selected.defaultProtocol;
            });
        }.width('100%').alignItems(HorizontalAlign.Start);

        Column({ space: 5 }) {
          Text('协议').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          Select(PROTOCOL_OPTIONS.map((item): SelectOption => { return { value: item.label }; }))
            .value(protocolLabel(this.editProtocol)).width('100%').height(42)
            .onSelect((index: number) => {
              this.editProtocol = PROTOCOL_OPTIONS[index].id;
            });
        }.width('100%').alignItems(HorizontalAlign.Start);

        Column({ space: 5 }) {
          Row({ space: 6 }) {
            Text('模型').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
            if (this.editModel.trim() && this.savedCatalogForCurrentProvider().length > 0 &&
              !this.savedCatalogForCurrentProvider().includes(this.editModel.trim())) {
              Text('不在目录').fontSize(13).fontColor($r('app.color.wb_amber'));
            }
          }.width('100%');
          Row({ space: 6 }) {
            TextInput({ text: this.editModel, placeholder: '例如 gpt-5.2-codex / deepseek-chat' })
              .height(42).layoutWeight(1).fontSize(15)
              .fontColor($r('app.color.wb_text')).placeholderColor($r('app.color.wb_muted'))
              .padding({ left: 10, right: 10 }).borderRadius(7)
              .backgroundColor($r('app.color.wb_canvas'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onChange((val: string) => { this.updateModelAndContext(val); });
            if (this.savedCatalogForCurrentProvider().length > 0) {
              Select(this.savedCatalogForCurrentProvider().map((id: string): SelectOption => { return { value: id }; }))
                .value('目录').height(42)
                .onSelect((index: number) => {
                  const list = this.savedCatalogForCurrentProvider();
                  if (index >= 0 && index < list.length) { this.updateModelAndContext(list[index]); }
                });
            }
          }.width('100%');
        }.width('100%').alignItems(HorizontalAlign.Start);

        Column({ space: 5 }) {
          Text('推理强度（与当前模型绑定）').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          Select(REASONING_EFFORT_OPTIONS.map((item): SelectOption => {
            return { value: item.label + ' · ' + item.description };
          }))
            .value(reasoningEffortLabel(this.editReasoningEffort)).width('100%').height(42)
            .onSelect((index: number) => {
              if (index >= 0 && index < REASONING_EFFORT_OPTIONS.length) {
                const chosen = REASONING_EFFORT_OPTIONS[index].id;
                this.editReasoningEffort = chosen;
                const activeId = this.editModel.trim();
                if (activeId) {
                  const updated: Record<string, string> = {};
                  const keys = Object.keys(this.editReasoningMap);
                  for (const k of keys) { updated[k] = this.editReasoningMap[k]; }
                  updated[activeId] = chosen;
                  this.editReasoningMap = updated;
                }
              }
            });
        }.width('100%').alignItems(HorizontalAlign.Start);

        Row({ space: 10 }) {
          Column({ space: 4 }) {
            Text('上下文上限（token）').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            TextInput({ text: this.editContextLimit, placeholder: '128000' })
              .type(InputType.Number).height(42).width('100%').fontSize(15)
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
              .border({ width: 1, color: $r('app.color.wb_border'), radius: 7 })
              .onChange((val: string) => { this.editContextLimit = val; });
          }.layoutWeight(1).alignItems(HorizontalAlign.Start);
          Column({ space: 4 }) {
            Text('单次输出上限（可选）').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            TextInput({ text: this.editMaxOutputTokens, placeholder: '留空默认' })
              .type(InputType.Number).height(42).width('100%').fontSize(15)
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_canvas'))
              .border({ width: 1, color: $r('app.color.wb_border'), radius: 7 })
              .onChange((val: string) => { this.editMaxOutputTokens = val; });
          }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        }.width('100%');

        SettingsFieldRow({
          label: 'Base URL',
          hint: '例如 https://api.openai.com/v1',
          value: this.editBaseUrl,
          onValueChange: (val: string) => { this.editBaseUrl = val; }
        });
        SettingsFieldRow({
          label: '完整 Endpoint（可选）',
          hint: '留空时由 Base URL 和协议生成',
          value: this.editEndpointOverride,
          onValueChange: (val: string) => { this.editEndpointOverride = val; }
        });
        SettingsFieldRow({
          label: 'API 密钥',
          hint: this.hasSavedKey ? '此服务已安全保存密钥，留空继续使用' : '填写 API Key（无鉴权服务可留空）',
          value: this.editApiKey,
          isPassword: true,
          subHint: '密钥独立存储在鸿蒙设备凭据库（Asset Store），不会写入明文配置。',
          onValueChange: (val: string) => { this.editApiKey = val; }
        });
        SettingsFieldRow({
          label: '会话 Header（可选）',
          hint: '例如 x-opencode-session',
          value: this.editSessionHeader,
          onValueChange: (val: string) => { this.editSessionHeader = val; }
        });

        Flex({ wrap: FlexWrap.Wrap }) {
          SettingsSmallButton({
            label: this.fetchingCatalog ? '正在获取…' : '获取可用模型',
            isEnabled: !this.isBusy && !this.fetchingCatalog && !this.switching,
            action: () => { this.handleFetchCatalog(); }
          });
          if (this.hasSavedKey) {
            Row().width(8);
            SettingsSmallButton({
              label: '移除已存密钥',
              isEnabled: !this.isBusy && !this.switching,
              action: () => { this.onForgetKey(); }
            });
          }
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 8 }) {
        Text('全局视觉模型').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        Text('全局生效，不与单个供应商绑定；当主模型不支持视觉时，会自动跨供应商切换至此处配置的视觉模型并在完成后切回主模型。')
          .fontSize(13).fontColor($r('app.color.wb_muted'));
        Text(visionModelHintText(
          this.editVisionModel,
          this.editModel,
          supportsVisionModelId(this.editModel, this.editProvider, this.editProtocol)
        ))
          .fontSize(13)
          .fontColor(!this.editVisionModel.trim() && this.editModel.trim().length > 0 &&
            !supportsVisionModelId(this.editModel, this.editProvider, this.editProtocol)
            ? $r('app.color.wb_amber')
            : $r('app.color.wb_muted'));
        Row({ space: 6 }) {
          TextInput({ text: this.editVisionModel, placeholder: '无（可填模型 ID 或 供应商ID::模型ID）' })
            .height(42).layoutWeight(1).fontSize(15)
            .fontColor($r('app.color.wb_text')).placeholderColor($r('app.color.wb_muted'))
            .padding({ left: 10, right: 10 }).borderRadius(7)
            .backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onChange((val: string) => { this.editVisionModel = val; });
          if (this.visionCatalogEntries().length > 1) {
            Select(this.visionCatalogOptions())
              .value('选择').height(42)
              .onSelect((index: number) => {
                const entries = this.visionCatalogEntries();
                if (index >= 0 && index < entries.length) {
                  this.editVisionModel = entries[index].value;
                }
              });
          }
        }.width('100%');
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 10 }) {
        Row() {
          Column({ space: 2 }) {
            Text('模型目录').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            Text('当前提供方：' + this.currentProviderKey()).fontSize(13).fontColor($r('app.color.wb_muted'));
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          SettingsSmallButton({
            label: this.fetchingCatalog ? '正在获取…' : '获取可用模型',
            isEnabled: !this.isBusy && !this.fetchingCatalog && !this.switching,
            action: () => { this.handleFetchCatalog(); }
          });
        }.width('100%');

        if (this.catalogPickerOpen) {
          Column({ space: 8 }) {
            Text('勾选要加入本地模型目录的模型（' + this.catalogSelection.length + ' 已选）')
              .fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text'));
            Scroll() {
              Column({ space: 4 }) {
                ForEach(this.fetchedCatalog, (modelId: string) => {
                  Row({ space: 8 }) {
                    Checkbox({ name: modelId, group: 'catalog' })
                      .select(this.catalogSelection.includes(modelId))
                      .onChange(() => this.toggleCatalogItem(modelId));
                    Text(modelId).fontSize(14).fontFamily('monospace').fontColor($r('app.color.wb_text')).layoutWeight(1);
                  }.width('100%').padding({ top: 3, bottom: 3 });
                }, (modelId: string) => 'pick-' + modelId);
              }.width('100%');
            }.width('100%').constraintSize({ maxHeight: 180 });
            Row({ space: 8 }) {
              SettingsSmallButton({
                label: '确认',
                primary: true,
                isEnabled: !this.switching,
                action: () => { this.confirmCatalogPicker(); }
              });
              SettingsSmallButton({
                label: '取消',
                isEnabled: !this.switching,
                action: () => { this.catalogPickerOpen = false; }
              });
            }
          }.width('100%').padding(10).backgroundColor($r('app.color.wb_user_bg'))
            .border({ width: 1, color: $r('app.color.wb_blue'), radius: 7 });
        }

        if (this.savedCatalogForCurrentProvider().length === 0) {
          Text('当前提供方暂无已保存的模型目录。点击「获取可用模型」拉取并选择常用模型，即可在对话输入框中按任务切换。')
            .fontSize(14).fontColor($r('app.color.wb_secondary'));
        } else {
          ForEach(this.savedCatalogForCurrentProvider(), (modelId: string) => {
            Row({ space: 8 }) {
              Text(modelId).fontSize(14).fontFamily('monospace').fontColor($r('app.color.wb_text')).layoutWeight(1)
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              if (modelId === this.editModel.trim()) {
                Text('与上方当前模型相同').fontSize(13).fontColor($r('app.color.wb_muted'));
              } else {
                Text('上限').fontSize(13).fontColor($r('app.color.wb_muted'));
                TextInput({
                  text: this.editLimitsMap[modelId] ??
                    String(resolveContextLimitTokens({ modelId: modelId, limits: this.modelContextLimits }).tokens)
                }).type(InputType.Number).width(96).height(34).fontSize(13)
                  .backgroundColor($r('app.color.wb_canvas'))
                  .border({ width: 1, color: $r('app.color.wb_border'), radius: 5 })
                  .onChange((val: string) => {
                    const next: Record<string, string> = {};
                    const ks = Object.keys(this.editLimitsMap);
                    for (const k of ks) { next[k] = this.editLimitsMap[k]; }
                    next[modelId] = val;
                    this.editLimitsMap = next;
                  });
                Select(REASONING_EFFORT_OPTIONS.map((item): SelectOption => {
                  return { value: item.shortLabel };
                }))
                  .value(reasoningEffortShortLabel(this.editReasoningMap[modelId] ?? 'auto'))
                  .height(34).font({ size: 13 })
                  .onSelect((index: number) => {
                    if (index >= 0 && index < REASONING_EFFORT_OPTIONS.length) {
                      const nextEfforts: Record<string, string> = {};
                      const ks = Object.keys(this.editReasoningMap);
                      for (const k of ks) { nextEfforts[k] = this.editReasoningMap[k]; }
                      nextEfforts[modelId] = REASONING_EFFORT_OPTIONS[index].id;
                      this.editReasoningMap = nextEfforts;
                    }
                  });
              }
            }.width('100%').padding({ top: 4, bottom: 4 });
          }, (modelId: string) => 'cat-' + modelId);
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 10 }) {
        Text('本机命令执行桥（执行 node / hvigor / git）').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        Text('在鸿蒙 PC 终端运行 sh gateway/start-harmony-bridge.sh 启动本机桥接服务后，填入地址和 Token，即可在本机模式下直接调用 node、hvigorw.js、git 等真实命令（留空则仅使用内置沙箱命令）。')
          .fontSize(14).lineHeight(22).fontColor($r('app.color.wb_secondary'));
        SettingsFieldRow({
          label: '命令桥地址',
          hint: 'http://127.0.0.1:18765',
          value: this.editExecBridgeUrl,
          onValueChange: (val: string) => { this.editExecBridgeUrl = val; }
        });
        SettingsFieldRow({
          label: '命令桥 Token',
          hint: '粘贴终端启动时打印的 Token',
          value: this.editExecBridgeToken,
          isPassword: true,
          onValueChange: (val: string) => { this.editExecBridgeToken = val; }
        });
        Flex({ wrap: FlexWrap.Wrap }) {
          SettingsSmallButton({
            label: '保存命令桥',
            primary: true,
            isEnabled: !this.isBusy && !this.switching && !this.testingBridge,
            action: async () => {
              this.localNotice = '';
              this.localError = false;
              try {
                await this.onSaveExecBridge(this.editExecBridgeUrl, this.editExecBridgeToken);
                this.setFeedback(this.editExecBridgeUrl.trim() ? '已保存本机命令桥配置。' : '已关闭本机命令桥。', false);
              } catch (err) {
                this.setFeedback((err as Error).message || '保存本机命令桥失败', true);
              }
            }
          });
          Row().width(8);
          SettingsSmallButton({
            label: this.testingBridge ? '检测中...' : '测试连接',
            isEnabled: !this.testingBridge && !!this.editExecBridgeUrl.trim(),
            action: async () => {
              this.testingBridge = true;
              this.localNotice = '';
              this.localError = false;
              try {
                const msg = await this.onTestExecBridge(this.editExecBridgeUrl, this.editExecBridgeToken);
                this.localNotice = msg;
                this.localError = msg.startsWith('无法') || msg.startsWith('Token') || msg.startsWith('命令桥');
              } catch (err) {
                this.localNotice = '测试失败：' + (err as Error).message;
                this.localError = true;
              } finally {
                this.testingBridge = false;
              }
            }
          });
          if (this.editExecBridgeUrl.trim()) {
            Row().width(8);
            SettingsSmallButton({
              label: '清空关闭',
              isEnabled: !this.isBusy && !this.switching && !this.testingBridge,
              action: async () => {
                this.editExecBridgeUrl = '';
                this.editExecBridgeToken = '';
                try {
                  await this.onSaveExecBridge('', '');
                  this.setFeedback('已清空并关闭本机命令桥。', false);
                } catch (err) {
                  this.setFeedback((err as Error).message || '关闭失败', true);
                }
              }
            });
          }
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 10 }) {
        Text('Git 推送凭据（可选 · PAT）').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        Text('保存至设备安全密钥库，供 sync_repo(mode="push") 及本机命令桥执行 git push（通过临时 GIT_ASKPASS 注入，不写入历史文件）共享使用。')
          .fontSize(14).lineHeight(22).fontColor($r('app.color.wb_secondary'));
        SettingsFieldRow({
          label: 'Git 访问令牌',
          hint: '粘贴 GitHub / Gitee Personal Access Token',
          value: this.editGitToken,
          isPassword: true,
          onValueChange: (val: string) => { this.editGitToken = val; }
        });
        Flex({ wrap: FlexWrap.Wrap }) {
          SettingsSmallButton({
            label: '保存 Git 令牌',
            primary: true,
            isEnabled: !this.isBusy && !this.switching,
            action: async () => {
              this.localNotice = '';
              this.localError = false;
              try {
                await this.onSaveGitToken(this.editGitToken);
                this.setFeedback(this.editGitToken.trim() ? '已安全保存 Git 访问令牌。' : '已清除 Git 访问令牌。', false);
              } catch (err) {
                this.setFeedback((err as Error).message || '保存 Git 访问令牌失败', true);
              }
            }
          });
          if (this.editGitToken.trim()) {
            Row().width(8);
            SettingsSmallButton({
              label: '清除令牌',
              isEnabled: !this.isBusy && !this.switching,
              action: async () => {
                this.editGitToken = '';
                try {
                  await this.onSaveGitToken('');
                  this.setFeedback('已清除 Git 访问令牌。', false);
                } catch (err) {
                  this.setFeedback((err as Error).message || '清除失败', true);
                }
              }
            });
          }
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 10 }) {
        Text('配图生成服务（可选，用于演示文稿与短剧配图）').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        Text('凭据隔离存储在设备安全密钥库 AssetStore 中，留空则保留已保存密钥。')
          .fontSize(13).fontColor($r('app.color.wb_secondary'));
        SettingsFieldRow({
          label: '配图服务 Endpoint',
          hint: 'https://api.example.com/v1/images/generations',
          value: this.editImageGenEndpoint,
          onValueChange: (val: string) => { this.editImageGenEndpoint = val; }
        });
        SettingsFieldRow({
          label: '配图模型 ID',
          hint: '例如 gpt-image-1',
          value: this.editImageGenModel,
          onValueChange: (val: string) => { this.editImageGenModel = val; }
        });
        SettingsFieldRow({
          label: '配图 API 密钥',
          hint: this.imageGenHasSavedKey ? '已安全保存在此设备，留空继续使用' : '填写配图服务 API 密钥',
          value: this.editImageGenKey,
          isPassword: true,
          onValueChange: (val: string) => { this.editImageGenKey = val; }
        });
        SettingsSmallButton({
          label: '保存配图服务',
          primary: true,
          isEnabled: !this.isBusy && !this.switching,
          action: async () => {
            this.localNotice = '';
            this.localError = false;
            try {
              await this.onSaveImageGen(this.editImageGenEndpoint, this.editImageGenModel, this.editImageGenKey);
              this.editImageGenKey = '';
              this.setFeedback('已保存配图生成服务配置。', false);
            } catch (err) {
              this.setFeedback((err as Error).message || '保存配图生成服务失败', true);
            }
          }
        });
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 10 }) {
        Text('运行模式与远程连接（鸿蒙扩展）').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        Text('当前模式：' + (this.mode === 'local' ? '鸿蒙本机工作台' : this.mode === 'demo' ? '鸿蒙演示模式' : '鸿蒙 App Server'))
          .fontSize(14).fontColor($r('app.color.wb_secondary'));
        SettingsFieldRow({
          label: 'App Server 地址',
          hint: 'wss://your-codex-host/app-server',
          value: this.editRemoteEndpoint,
          onValueChange: (val: string) => { this.editRemoteEndpoint = val; }
        });
        SettingsFieldRow({
          label: '远程项目目录',
          hint: '/workspace',
          value: this.editRemoteProjectRoot,
          onValueChange: (val: string) => { this.editRemoteProjectRoot = val; }
        });
        Flex({ wrap: FlexWrap.Wrap }) {
          if (this.mode !== 'local') {
            SettingsSmallButton({
              label: '切换回本机工作台',
              primary: true,
              isEnabled: !this.isBusy && !this.switching,
              action: () => { this.onSwitchMode('local', this.editRemoteEndpoint, this.editRemoteProjectRoot); }
            });
            Row().width(8);
          }
          SettingsSmallButton({
            label: '连接 App Server',
            isEnabled: !this.isBusy && !this.switching,
            action: () => { this.onSwitchMode('remote', this.editRemoteEndpoint, this.editRemoteProjectRoot); }
          });
          Row().width(8);
          SettingsSmallButton({
            label: '使用演示模式',
            isEnabled: !this.isBusy && !this.switching,
            action: () => { this.onSwitchMode('demo', this.editRemoteEndpoint, this.editRemoteProjectRoot); }
          });
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private renderRoutingSection() {
    Column({ space: 14 }) {
      this.sectionCard('模型与路由', '查看全局默认模型、累计缓存命中率、各阶段调用统计与 Jev 路由决策轨迹。');

      Column({ space: 8 }) {
        Row() {
          Text('全局默认模型').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
          Text(this.currentModel || '未配置').fontSize(15).fontFamily('monospace').fontColor($r('app.color.wb_accent_text'));
        }.width('100%');
        Row() {
          Text('默认视觉模型').fontSize(15).fontColor($r('app.color.wb_secondary')).layoutWeight(1);
          Text(this.currentVisionModel.trim().length > 0 ? this.currentVisionModel.trim() : '未单独配置（跟随主模型）')
            .fontSize(14).fontFamily('monospace').fontColor($r('app.color.wb_text'));
        }.width('100%');
        Text('在「模型配置」中修改；任务里另选的模型只属于该任务。').fontSize(13).fontColor($r('app.color.wb_muted'));
        Divider().color($r('app.color.wb_soft_border'));
        Row() {
          Text('累计缓存命中率（全部任务）').fontSize(15).fontColor($r('app.color.wb_secondary')).layoutWeight(1);
          Text(this.totalCacheHitRate()).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        }.width('100%');
        Row() {
          Text('累计用量（全部任务）').fontSize(15).fontColor($r('app.color.wb_secondary')).layoutWeight(1);
          Text(this.totalUsageSummary()).fontSize(14).fontColor($r('app.color.wb_text'));
        }.width('100%');
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 8 }) {
        Text('分阶段调用统计').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        if (this.phaseStats.length === 0) {
          Text('运行任务后将按规划、执行、验证等阶段记录调用与失败次数。').fontSize(14).fontColor($r('app.color.wb_muted'));
        } else {
          ForEach(this.phaseStats, (stat: PhaseEgressStat) => {
            Row({ space: 8 }) {
              Text(phaseDisplayName(stat.phase)).fontSize(15).fontWeight(FontWeight.Medium)
                .fontColor($r('app.color.wb_text')).layoutWeight(1);
              Text('调用 ' + stat.calls + ' 次 · 失败 ' + stat.failures + ' 次 · ' +
                formatTokenCount(stat.inputTokens + stat.outputTokens) + ' tok')
                .fontSize(14).fontColor($r('app.color.wb_secondary'));
            }.width('100%').padding({ top: 4, bottom: 4 });
          }, (stat: PhaseEgressStat) => stat.phase);
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 10 }) {
        Text('最近路由决策轨迹').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        if (this.routingDecisions.length === 0) {
          Text('暂无路由决策记录。启用 Jev 决策平面并运行任务后可在此回看每轮候选方案与采用理由。')
            .fontSize(14).fontColor($r('app.color.wb_muted'));
        } else {
          Flex({ wrap: FlexWrap.Wrap }) {
            ForEach(this.recentRunIds(), (runId: string) => {
              Button(runId.slice(-10), { type: ButtonType.Normal })
                .height(32).fontSize(13).borderRadius(5).padding({ left: 8, right: 8 }).margin({ right: 6, bottom: 6 })
                .fontColor(this.selectedRunId === runId ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'))
                .backgroundColor(this.selectedRunId === runId ? $r('app.color.wb_selected') : $r('app.color.wb_canvas'))
                .border({ width: 1, color: this.selectedRunId === runId ? $r('app.color.wb_blue') : $r('app.color.wb_border') })
                .onClick(() => { this.selectedRunId = runId; });
            }, (runId: string) => 'run-' + runId);
          }
          ForEach(
            this.routingDecisions.filter((d: RoutingDecisionRecord) => !this.selectedRunId || d.runId === this.selectedRunId).slice(0, 12),
            (dec: RoutingDecisionRecord) => {
              Column({ space: 6 }) {
                Row({ space: 6 }) {
                  Text(dec.decisionType + ' · ' + dec.role).fontSize(15).fontWeight(FontWeight.Medium)
                    .fontColor($r('app.color.wb_text')).layoutWeight(1);
                  Text(dec.usedFallback ? '降级生效' : '已采用').fontSize(13)
                    .fontColor(dec.usedFallback ? $r('app.color.wb_amber') : $r('app.color.wb_green'));
                }.width('100%');
                Text('耗时 ' + dec.latencyMs + ' ms · ' + formatTimestamp(dec.createdAtMs) + ' · ' + dec.endpointLabel)
                  .fontSize(13).fontColor($r('app.color.wb_muted'));
                ForEach(dec.options, (opt: RoutingOptionRecord) => {
                  Row({ space: 6 }) {
                    Text(opt.adopted ? '✓ 已采用' : '○ 未采用').fontSize(13)
                      .fontColor(opt.adopted ? $r('app.color.wb_green') : $r('app.color.wb_muted'));
                    Text(opt.label + ' · ' + opt.reason).fontSize(14).fontColor($r('app.color.wb_secondary')).layoutWeight(1);
                  }.width('100%');
                }, (opt: RoutingOptionRecord) => dec.id + '-' + opt.id);
              }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
                .backgroundColor($r('app.color.wb_canvas'))
                .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
            },
            (dec: RoutingDecisionRecord) => dec.id
          );
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private renderJevSection() {
    Column({ space: 14 }) {
      this.sectionCard('Jev 决策平面', '配置 System One 角色路由、超时与主模型不可用时的 Google（OpenCode Go）降级通道。');

      Column({ space: 12 }) {
        Row({ space: 8 }) {
          Column({ space: 2 }) {
            Text('启用 Jev').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            Text('启用后由 Jev 决定直接执行或启用规划 → 执行 → 复核多角色流程。')
              .fontSize(13).fontColor($r('app.color.wb_secondary'));
          }.alignItems(HorizontalAlign.Start).layoutWeight(1);
          Toggle({ type: ToggleType.Switch, isOn: this.editJevEnabled })
            .onChange((val: boolean) => { this.editJevEnabled = val; });
        }.width('100%');

        SettingsFieldRow({
          label: 'Jev 模型',
          hint: DEFAULT_JEV_MODEL,
          value: this.editJevModel,
          onValueChange: (val: string) => { this.editJevModel = val; }
        });
        SettingsFieldRow({
          label: 'Jev Endpoint（含端口）',
          hint: '例如 http://127.0.0.1:8787/decide',
          value: this.editJevEndpoint,
          onValueChange: (val: string) => {
            if (this.editJevEndpoint !== val) { this.editJevKey = ''; }
            this.editJevEndpoint = val;
          }
        });
        SettingsFieldRow({
          label: 'Jev API 密钥',
          hint: this.jevHasSavedKey && this.editJevEndpoint === this.jevEndpoint ? '已安全保存在此设备，留空继续使用' : '填写 Jev 独立 API 密钥',
          value: this.editJevKey,
          isPassword: true,
          onValueChange: (val: string) => { this.editJevKey = val; }
        });
        SettingsFieldRow({
          label: '请求超时（毫秒）',
          hint: '100 - 10000（默认 1200）',
          value: this.editJevTimeoutMs,
          onValueChange: (val: string) => { this.editJevTimeoutMs = val; }
        });

        if (this.jevHasSavedKey && this.editJevEndpoint === this.jevEndpoint) {
          SettingsSmallButton({
            label: '移除 Jev 密钥',
            isEnabled: !this.isBusy && !this.switching,
            action: () => { this.onForgetJevKey(); }
          });
        }

        Divider().color($r('app.color.wb_border')).margin({ top: 4, bottom: 4 });
        Text('主模型不可用时降级到 Google（OpenCode Go）')
          .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text'));

        Row({ space: 8 }) {
          Text('启用不可用降级').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
          Toggle({ type: ToggleType.Switch, isOn: this.editJevFallbackEnabled })
            .onChange((val: boolean) => { this.editJevFallbackEnabled = val; });
        }.width('100%');

        SettingsFieldRow({
          label: '降级模型',
          hint: DEFAULT_JEV_FALLBACK_MODEL,
          value: this.editJevFallbackModel,
          onValueChange: (val: string) => { this.editJevFallbackModel = val; }
        });
        SettingsFieldRow({
          label: '降级 Endpoint（含端口）',
          hint: DEFAULT_JEV_FALLBACK_ENDPOINT,
          value: this.editJevFallbackEndpoint,
          onValueChange: (val: string) => {
            if (this.editJevFallbackEndpoint !== val) { this.editJevFallbackKey = ''; }
            this.editJevFallbackEndpoint = val;
          }
        });
        SettingsFieldRow({
          label: '降级 API 密钥',
          hint: this.jevFallbackHasSavedKey && this.editJevFallbackEndpoint === this.jevFallbackEndpoint ?
            '已安全保存在此设备，留空继续使用' : '填写降级通道 API 密钥',
          value: this.editJevFallbackKey,
          isPassword: true,
          onValueChange: (val: string) => { this.editJevFallbackKey = val; }
        });

        if (this.jevFallbackHasSavedKey && this.editJevFallbackEndpoint === this.jevFallbackEndpoint) {
          SettingsSmallButton({
            label: '移除降级密钥',
            isEnabled: !this.isBusy && !this.switching,
            action: () => { this.onForgetFallbackJevKey(); }
          });
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private renderPersonalizationSection() {
    Column({ space: 14 }) {
      this.sectionCard('个性化', '配置系统级回复风格与行为约定，从下一次任务起自动生效；清空并保存即可停用。');

      Column({ space: 10 }) {
        Text('自定义指令').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        Text('希望助手如何回复？').fontSize(15).fontColor($r('app.color.wb_text'));
        Text('例如：每次回复都使用中文；先给结论，再解释原因。').fontSize(13).fontColor($r('app.color.wb_muted'));
        TextArea({ text: this.editInstructions, placeholder: '每次回复都使用中文，保持简洁。' })
          .width('100%').height(180).maxLength(8000).fontSize(15)
          .fontColor($r('app.color.wb_text')).placeholderColor($r('app.color.wb_muted'))
          .backgroundColor($r('app.color.wb_canvas'))
          .border({ width: 1, color: $r('app.color.wb_border'), radius: 7 })
          .onChange((val: string) => { this.editInstructions = val; });
        Text(this.editInstructions.length + ' / 8000 字符').fontSize(13).fontColor($r('app.color.wb_muted'));
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 8 }) {
        Row({ space: 8 }) {
          Text('系统通知提醒（审批、澄清与后台任务完成时推送系统通知）')
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
          Toggle({ type: ToggleType.Switch, isOn: this.notificationsEnabled })
            .onChange((val: boolean) => { this.onToggleNotifications(val); });
        }.width('100%');
        Text('仅在后台会话需要确认或结束时按去重策略推送，可随时关闭。')
          .fontSize(13).fontColor($r('app.color.wb_muted'));
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private renderStorageSection() {
    Column({ space: 14 }) {
      this.sectionCard('存储', '管理运行数据目录（支持存放到个人公共目录，卸载重装不丢数据）、查看存储占用，并归档旧会话与清理孤立图片。');

      Column({ space: 10 }) {
        Row() {
          Text('运行数据目录').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
          Text(this.dataRootStatus?.isPublicActive ? '个人公共目录' :
            (this.dataRootStatus?.mode === 'public' ? '公共目录（待重新授权，已回退沙箱）' : '应用沙箱'))
            .fontSize(14)
            .fontColor(this.dataRootStatus?.isPublicActive ? $r('app.color.wb_blue') : $r('app.color.wb_secondary'));
        }.width('100%');
        Text(this.dataRootStatus?.activePath || this.configFilePath)
          .fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_muted'))
          .width('100%').maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
        if (this.dataRootStatus?.fallbackReason) {
          Text(this.dataRootStatus.fallbackReason)
            .fontSize(14).fontColor($r('app.color.wb_red')).lineHeight(22).width('100%');
        }
        Text('会话记录、记忆、图片附件与断点数据存放在此目录；API 密钥与命令桥 Token 始终保留在系统加密凭据库（Asset Store），不会明文写入公共目录。')
          .fontSize(13).fontColor($r('app.color.wb_muted')).lineHeight(21).width('100%');
        Flex({ wrap: FlexWrap.Wrap, space: { main: { value: 8, unit: 1 }, cross: { value: 8, unit: 1 } } }) {
          if (this.dataRootStatus?.mode === 'public' && !this.dataRootStatus?.isPublicActive) {
            SettingsSmallButton({
              label: '重新授权目录',
              primary: true,
              isEnabled: !this.isBusy && !this.switching && this.mode === 'local',
              action: () => {
                this.onReauthorizeDataDir().then((msg: string) => {
                  this.setFeedback(msg || '已恢复个人公共目录访问权限。', false);
                }).catch((err: Error) => {
                  this.setFeedback('重新授权失败：' + err.message, true);
                });
              }
            });
          }
          SettingsSmallButton({
            label: '使用个人文档目录 (Documents/DDA)',
            primary: !(this.dataRootStatus?.isPublicActive),
            isEnabled: !this.isBusy && !this.switching && this.mode === 'local',
            action: () => {
              this.onUsePublicDocumentsDir().then((msg: string) => {
                if (msg) { this.setFeedback(msg, false); }
              }).catch((err: Error) => {
                this.setFeedback('切换失败：' + err.message, true);
              });
            }
          });
          SettingsSmallButton({
            label: '自选公共目录…',
            isEnabled: !this.isBusy && !this.switching && this.mode === 'local',
            action: () => {
              this.onPickPublicDataDir().then((msg: string) => {
                if (msg) { this.setFeedback(msg, false); }
              }).catch((err: Error) => {
                this.setFeedback('切换失败：' + err.message, true);
              });
            }
          });
          if (this.dataRootStatus?.mode === 'public') {
            SettingsSmallButton({
              label: '恢复应用沙箱',
              isEnabled: !this.isBusy && !this.switching && this.mode === 'local',
              action: () => {
                this.onResetDataDirToSandbox().then((msg: string) => {
                  if (msg) { this.setFeedback(msg, false); }
                }).catch((err: Error) => {
                  this.setFeedback('切回沙箱失败：' + err.message, true);
                });
              }
            });
          }
        }.width('100%').margin({ top: 4 });
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 10 }) {
        Row() {
          Text('数据库 / 工作台占用').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
          Text(this.storageSummary ?
            formatBytes(this.storageSummary.usedBytes) + ' / ' + formatBytes(this.storageSummary.maxBytes) +
            '（' + this.storageSummary.percent + '%）· ' + this.storageSummary.statusLabel :
            '正在统计…')
            .fontSize(14).fontColor($r('app.color.wb_secondary'));
        }.width('100%');
        if (this.storageSummary) {
          Progress({ value: this.storageSummary.percent, total: 100, type: ProgressType.Linear })
            .width('100%').color($r('app.color.wb_blue'));
        }
        Divider().color($r('app.color.wb_soft_border'));
        Row() {
          Text('模型配置路径').fontSize(15).fontColor($r('app.color.wb_secondary'));
          Blank();
          Text(this.configFilePath).fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_muted'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).constraintSize({ maxWidth: '65%' });
        }.width('100%');
        Row() {
          Text('运行投影版本').fontSize(15).fontColor($r('app.color.wb_secondary')).layoutWeight(1);
          Text('v1.0').fontSize(14).fontFamily('monospace').fontColor($r('app.color.wb_text'));
        }.width('100%');
        Row() {
          Text('时间线').fontSize(15).fontColor($r('app.color.wb_secondary')).layoutWeight(1);
          Text(this.timelineCount + ' 条当前窗口记录').fontSize(14).fontColor($r('app.color.wb_text'));
        }.width('100%');
        Row({ space: 8 }) {
          SettingsSmallButton({
            label: '归档旧记录并压缩',
            primary: true,
            isEnabled: !this.isBusy && !this.switching && this.mode === 'local',
            action: () => {
              this.onArchiveStale().then((msg: string) => {
                this.setFeedback(msg || '已完成旧记录归档与空间压缩。', false);
              }).catch((err: Error) => {
                this.setFeedback('归档失败：' + err.message, true);
              });
            }
          });
          SettingsSmallButton({
            label: '刷新占用统计',
            isEnabled: !this.switching && this.mode === 'local',
            action: () => { this.onRefreshStorage(); }
          });
        }.margin({ top: 6 });
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private renderArchiveSection() {
    Column({ space: 14 }) {
      this.sectionCard('已归档', '管理已隐藏的项目和历史会话；可随时恢复到侧边栏列表，或直接查看会话内容。');

      Column({ space: 8 }) {
        Text('已归档项目（' + this.archivedProjects.length + '）')
          .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        if (this.archivedProjects.length === 0) {
          Text('暂无已归档项目。').fontSize(14).fontColor($r('app.color.wb_muted'));
        } else {
          ForEach(this.archivedProjects, (proj: ArchivedProject) => {
            Row({ space: 8 }) {
              Column({ space: 2 }) {
                Text(proj.name).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
                Text('归档于 ' + formatTimestamp(proj.archivedAtMs)).fontSize(13).fontColor($r('app.color.wb_muted'));
              }.alignItems(HorizontalAlign.Start).layoutWeight(1);
              SettingsSmallButton({
                label: '恢复项目',
                isEnabled: !this.isBusy && !this.switching,
                action: () => {
                  this.onRestoreProject(proj.id).then(() => {
                    this.setFeedback('已恢复项目「' + proj.name + '」。', false);
                  });
                }
              });
            }.width('100%').padding(8).backgroundColor($r('app.color.wb_canvas')).borderRadius(6);
          }, (proj: ArchivedProject) => proj.id + '-' + proj.archivedAtMs);
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

      Column({ space: 8 }) {
        Text('已归档会话（' + this.archivedTasks.length + ' / ' + this.archivedTasks.length + '）')
          .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        if (this.archivedTasks.length === 0) {
          Text('暂无已归档会话。').fontSize(14).fontColor($r('app.color.wb_muted'));
        } else {
          ForEach(this.archivedTasks, (entry: ArchivedTask) => {
            Row({ space: 8 }) {
              Column({ space: 2 }) {
                Text(entry.task.title).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'))
                  .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                Text(entry.task.messages.length + ' 条消息 · 归档于 ' + formatTimestamp(entry.archivedAtMs))
                  .fontSize(13).fontColor($r('app.color.wb_muted'));
              }.alignItems(HorizontalAlign.Start).layoutWeight(1);
              SettingsSmallButton({
                label: '查看会话',
                isEnabled: !this.isBusy && !this.switching,
                action: () => { this.onViewArchivedTask(entry.task); }
              });
              SettingsSmallButton({
                label: '恢复到列表',
                isEnabled: !this.isBusy && !this.switching,
                action: () => {
                  this.onRestoreTask(entry.task.threadId).then(() => {
                    this.setFeedback('已恢复会话「' + entry.task.title + '」。', false);
                  });
                }
              });
            }.width('100%').padding(8).backgroundColor($r('app.color.wb_canvas')).borderRadius(6);
          }, (entry: ArchivedTask) => entry.task.threadId + '-' + entry.archivedAtMs);
        }
      }.width('100%').alignItems(HorizontalAlign.Start).padding(14)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private renderActiveSection() {
    if (this.activeSection === 'model') {
      this.renderModelSection();
    } else if (this.activeSection === 'routing') {
      this.renderRoutingSection();
    } else if (this.activeSection === 'connectors') {
      ConnectorsSettingsView({
        connectors: this.connectors,
        onSaveConnector: this.onSaveConnector,
        onDeleteConnector: this.onDeleteConnector,
        onTestConnector: this.onTestConnector,
        wechatState: this.wechatState,
        onWechatStartQr: this.onWechatStartQr,
        onWechatPollQr: this.onWechatPollQr,
        onWechatUpdateConfig: this.onWechatUpdateConfig,
        onWechatLogout: this.onWechatLogout
      });
    } else if (this.activeSection === 'jev') {
      this.renderJevSection();
    } else if (this.activeSection === 'personalization') {
      this.renderPersonalizationSection();
    } else if (this.activeSection === 'storage') {
      this.renderStorageSection();
    } else {
      this.renderArchiveSection();
    }
  }

  @Builder
  private renderSectionById(sectionId: string) {
    if (sectionId === 'model') {
      this.renderModelSection();
    } else if (sectionId === 'routing') {
      this.renderRoutingSection();
    } else if (sectionId === 'connectors') {
      ConnectorsSettingsView({
        connectors: this.connectors,
        onSaveConnector: this.onSaveConnector,
        onDeleteConnector: this.onDeleteConnector,
        onTestConnector: this.onTestConnector,
        wechatState: this.wechatState,
        onWechatStartQr: this.onWechatStartQr,
        onWechatPollQr: this.onWechatPollQr,
        onWechatUpdateConfig: this.onWechatUpdateConfig,
        onWechatLogout: this.onWechatLogout
      });
    } else if (sectionId === 'jev') {
      this.renderJevSection();
    } else if (sectionId === 'personalization') {
      this.renderPersonalizationSection();
    } else if (sectionId === 'storage') {
      this.renderStorageSection();
    } else {
      this.renderArchiveSection();
    }
  }

  @Builder
  private renderNavRail() {
    Column({ space: 8 }) {
      Button('← 返回应用', { type: ButtonType.Normal })
        .width('100%').height(38).fontSize(15).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_hover')).borderRadius(6)
        .onClick(() => this.onClose());
      TextInput({ text: this.searchQuery, placeholder: '搜索设置…' })
        .height(38).width('100%').fontSize(14)
        .fontColor($r('app.color.wb_text')).placeholderColor($r('app.color.wb_muted'))
        .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.searchQuery = val; });
      Text('个人').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_muted')).margin({ top: 4 });
      Column({ space: 3 }) {
        ForEach(SETTINGS_SECTIONS, (sec: SettingsSectionMeta) => {
          Button(sec.label, { type: ButtonType.Normal })
            .width('100%').height(40).fontSize(15)
            .fontWeight(this.activeSection === sec.id ? FontWeight.Medium : FontWeight.Normal)
            .fontColor(this.activeSection === sec.id ? $r('app.color.wb_accent_text') : $r('app.color.wb_text'))
            .backgroundColor(this.activeSection === sec.id ? $r('app.color.wb_selected') : Color.Transparent)
            .borderRadius(6)
            .onClick(() => {
              this.activeSection = sec.id;
              this.searchQuery = '';
              this.localNotice = '';
              if (sec.id === 'storage') { this.onRefreshStorage(); }
            });
        }, (sec: SettingsSectionMeta) => sec.id);
      }.width('100%');
      Blank();
      Text('dda · 设置').fontSize(13).fontColor($r('app.color.wb_muted'));
    }.width(220).height('100%').padding(14).alignItems(HorizontalAlign.Start)
      .backgroundColor($r('app.color.wb_surface'))
      .border({ width: { right: 1 }, color: $r('app.color.wb_border') });
  }

  @Builder
  private renderSaveFooter() {
    Column({ space: 6 }) {
      if (this.localNotice || this.notice) {
        Text(this.localNotice || this.notice)
          .fontSize(14)
          .fontColor(this.localError || this.noticeIsError ? $r('app.color.wb_red') : $r('app.color.wb_green'))
          .width('100%');
      }
      Row({ space: 8 }) {
        Text(this.configFilePath).fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_muted'))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
        SettingsSmallButton({
          label: '取消',
          isEnabled: !this.switching,
          action: () => this.onClose()
        });
        SettingsSmallButton({
          label: '保存配置',
          primary: true,
          isEnabled: !this.isBusy && !this.switching && this.mode === 'local',
          action: () => { this.handleSave(); }
        });
      }.width('100%');
    }.width('100%').padding({ left: 18, right: 18, top: 10, bottom: 12 })
      .backgroundColor($r('app.color.wb_surface'))
      .border({ width: { top: 1 }, color: $r('app.color.wb_border') });
  }

  build() {
    if (this.availableWidth > 760) {
      Row() {
        this.renderNavRail();
        Column() {
          Scroll() {
            Column({ space: 16 }) {
              if (this.searchQuery.trim().length > 0) {
                if (this.visibleSections().length === 0) {
                  Text('没有找到匹配的设置，请尝试“模型”“Jev”“个性化”或“已归档”。')
                    .fontSize(15).fontColor($r('app.color.wb_secondary')).padding(20);
                } else {
                  ForEach(this.visibleSections(), (sec: SettingsSectionMeta) => {
                    this.renderSectionById(sec.id);
                  }, (sec: SettingsSectionMeta) => 'search-' + sec.id);
                }
              } else {
                this.renderActiveSection();
              }
            }.width('100%').padding(20).alignItems(HorizontalAlign.Start);
          }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Auto);
          if (this.showSaveBar()) {
            this.renderSaveFooter();
          } else if (this.localNotice || this.notice) {
            Text(this.localNotice || this.notice)
              .fontSize(14).width('100%').padding({ left: 18, right: 18, top: 8, bottom: 10 })
              .fontColor(this.localError || this.noticeIsError ? $r('app.color.wb_red') : $r('app.color.wb_green'));
          }
        }.layoutWeight(1).height('100%').backgroundColor($r('app.color.wb_canvas'));
      }.width('100%').height('100%');
    } else {
      Column() {
        Row({ space: 8 }) {
          Button('← 返回', { type: ButtonType.Normal }).height(36).fontSize(14).borderRadius(6)
            .padding({ left: 10, right: 10 }).fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_hover'))
            .onClick(() => this.onClose());
          TextInput({ text: this.searchQuery, placeholder: '搜索设置…' })
            .height(36).layoutWeight(1).fontSize(14).backgroundColor($r('app.color.wb_canvas'))
            .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
            .onChange((val: string) => { this.searchQuery = val; });
        }.width('100%').padding({ left: 12, right: 12, top: 10, bottom: 6 })
          .backgroundColor($r('app.color.wb_surface'));
        Scroll() {
          Row({ space: 6 }) {
            ForEach(SETTINGS_SECTIONS, (sec: SettingsSectionMeta) => {
              Button(sec.label, { type: ButtonType.Normal }).height(34).fontSize(14).borderRadius(6)
                .padding({ left: 10, right: 10 })
                .fontColor(this.activeSection === sec.id ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'))
                .backgroundColor(this.activeSection === sec.id ? $r('app.color.wb_selected') : $r('app.color.wb_canvas'))
                .onClick(() => {
                  this.activeSection = sec.id;
                  this.searchQuery = '';
                  if (sec.id === 'storage') { this.onRefreshStorage(); }
                });
            }, (sec: SettingsSectionMeta) => 'm-' + sec.id);
          }.padding({ left: 12, right: 12, bottom: 8 });
        }.width('100%').scrollable(ScrollDirection.Horizontal).scrollBar(BarState.Off)
          .backgroundColor($r('app.color.wb_surface'))
          .border({ width: { bottom: 1 }, color: $r('app.color.wb_border') });
        Scroll() {
          Column({ space: 14 }) {
            if (this.searchQuery.trim().length > 0 && this.visibleSections().length === 0) {
              Text('没有找到匹配的设置，请尝试“模型”“Jev”“个性化”或“已归档”。')
                .fontSize(15).fontColor($r('app.color.wb_secondary')).padding(16);
            } else if (this.searchQuery.trim().length > 0) {
              ForEach(this.visibleSections(), (sec: SettingsSectionMeta) => {
                this.renderSectionById(sec.id);
              }, (sec: SettingsSectionMeta) => 'ms-' + sec.id);
            } else {
              this.renderActiveSection();
            }
          }.width('100%').padding(14).alignItems(HorizontalAlign.Start);
        }.layoutWeight(1).width('100%').align(Alignment.Top).backgroundColor($r('app.color.wb_canvas'));
        if (this.showSaveBar()) {
          this.renderSaveFooter();
        } else if (this.localNotice || this.notice) {
          Text(this.localNotice || this.notice)
            .fontSize(14).width('100%').padding(10)
            .fontColor(this.localError || this.noticeIsError ? $r('app.color.wb_red') : $r('app.color.wb_green'));
        }
      }.width('100%').height('100%');
    }
  }
}
