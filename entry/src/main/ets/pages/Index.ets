import { common } from '@kit.AbilityKit';
import { deviceInfo } from '@kit.BasicServicesKit';
import { KeyboardAvoidMode as WindowKeyboardAvoidMode } from '@kit.ArkUI';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { url, util } from '@kit.ArkTS';
import {
  ACCESS_MODE_FULL_ACCESS,
  ACCESS_MODE_REQUIRE_APPROVAL,
  AlwaysAllowRule,
  buildDiagnosisFixTaskPrompt,
  buildHarmonyInterruptedContinuationPrompt,
  buildHarmonyTaskDiagnosisPrompt,
  buildTaskDiagnosisDisplayPrompt,
  canAlwaysAllowTool,
  classifyHarmonyToolOutcome,
  collectSessionToolBreakdown,
  collectTurnWebSources,
  computeCacheHitRate,
  computeTps,
  computeWechatShortCode,
  consolidateStoredExperiences,
  ContinuationMessageInput,
  ContinuationReceiptInput,
  CouncilDefinition,
  defaultProtocolForProvider,
  DeliverableArtifact,
  deriveProviderKey,
  describeExecutionRecord,
  DiagnosableMessageInput,
  DiagnosableTaskInput,
  ExecutionRecord,
  extractDeliverableArtifacts,
  extractTurnReusableExperiences,
  formatBytes,
  formatRelativeThreadTime,
  formatTimestamp,
  formatQualifiedModelId,
  formatTokenCount,
  formatToolStepDuration,
  formatWechatApprovalPrompt,
  formatWechatClarificationPrompt,
  groupHarmonyTimelineEntries,
  HarmonyTimelineGroupEntry,
  HarmonyTimelineMessageInput,
  isContinuationControlPrompt,
  MemoryCandidateInput,
  networkAccessSummary,
  normalizeContextModelId,
  normalizeDisplayTaskTitle,
  normalizeReasoningEffort,
  effectiveLeaseNetworkTargets,
  parseNetworkTargetsText,
  parseQualifiedModelId,
  PhaseEgressStat,
  rankRelevantExperiences,
  REASONING_EFFORT_OPTIONS,
  reasoningEffortShortLabel,
  resolveContextLimitTokens,
  resolveModelReasoningEffort,
  resolveWechatRemoteReply,
  RoutingDecisionRecord,
  ScheduleCreateInput,
  ScheduleRecord,
  createDefaultSuperagentConfig,
  SuperagentConfig,
  SuperagentDecisionRecord,
  SuperagentThreadRecord,
  SuperagentTicketRecord,
  SuperagentWatchdogEventRecord,
  BotApprovalCheckinRecord,
  BotProfileRecord,
  BotRoomMessageRecord,
  BotRoomRecord,
  BotRoutineRecord,
  BotSpaceArtifactRecord,
  SessionMetrics,
  SessionToolMessageInput,
  splitInlineThinking,
  supportsVisionModelId,
  TaskBudget,
  TOOL_OUTCOME_BLOCKED,
  TOOL_OUTCOME_EXPECTED_MISS,
  TOOL_OUTCOME_HARD_FAILURE,
  toolActionLabel,
  ToolBreakdownEntry,
  ToolWebSource,
  TurnToolObservationInput,
  TurnToolSourceInput,
  verifyMemoryCandidate,
  WechatClarificationOptionItem,
  WechatPendingPrompt,
  WebSourceEntry
} from '@dda/workbench-shared';
import {
  ApprovalRequest,
  ChatMessage,
  ClarificationOption,
  ClarificationRequest,
  CodexTransport,
  ConnectionState,
  ImageAttachment,
  MessageRole,
  ModelUsage,
  SessionEvent,
  SessionEventKind,
  WorkspaceEntry
} from '../models/CodexTypes';
import { AppServerWebSocketTransport } from '../services/AppServerWebSocketTransport';
import { CodexSession } from '../services/CodexSession';
import { encodeUtf8 } from '../services/LocalFileIO';
import { MockCodexTransport } from '../services/MockCodexTransport';
import { LocalMemoryOps, LocalModelTransport, LocalSkillOps, validateModelEndpoint } from '../services/LocalModelTransport';
import { fetchModelCatalog } from '../services/ModelCatalog';
import { chooseImages, imageLocalUri, readImageData } from '../services/LocalImages';
import { importSkill, LocalSkill } from '../services/LocalSkills';
import {
  LocalWorkspace,
  pickLocalFolder,
  reauthorizeDirectoryAccess,
  WorkspaceSearchMatch
} from '../services/LocalWorkspace';
import { LOCAL_COMMAND_HELP, LocalCommandResult, parseProjectCommand, runProjectCommand } from '../services/LocalCommandExecutor';
import { probeExecBridge, validateExecBridgeUrl } from '../services/LocalExecBridge';
import { LocalRunReceipt, LocalRunState } from '../services/LocalRunJournal';
import {
  DEFAULT_JEV_ENDPOINT,
  DEFAULT_JEV_FALLBACK_ENDPOINT,
  DEFAULT_JEV_FALLBACK_MODEL,
  DEFAULT_JEV_MODEL,
  DEFAULT_JEV_TIMEOUT_MS,
  LocalJevConfig,
  validateJevEndpoint
} from '../services/LocalRoleOrchestrator';
import {
  ArchivedProject,
  ArchivedTask,
  DreamRunRecord,
  restoreTurnInput,
  stageStoredTurn,
  StoredExperience,
  StoredModelProfile,
  StoredProject,
  StoredTask,
  WorkbenchState,
  WorkbenchStore
} from '../services/WorkbenchStore';
import {
  buildHarmonyCapabilitySnapshot,
  buildRedactedDiagnosticReport,
  HarnessReadModelTimelineItem,
  PlatformCapabilitySnapshot,
  projectSessionEventToRuntimeEvent,
  projectWorkbenchReadModel
} from '../services/HarnessContract';
import {
  DataRootStatus,
  initializeDataRoot,
  reauthorizeConfiguredDataRoot,
  resolveDataRoot,
  switchDataRootToPickedFolder,
  switchDataRootToPublicDocuments,
  switchDataRootToSandbox
} from '../services/LocalDataRoot';
import {
  calculateWorkbenchStorage,
  cleanupOrphanImages,
  WorkbenchStorageSummary
} from '../services/LocalStorageMaintenance';
import { LocalKnowledgePanel } from './LocalKnowledgePanel';
import { RichMessageView } from './RichMessageView';
import {
  SettingsDialogView,
  SettingsJevSavePayload,
  SettingsModelSavePayload
} from './SettingsDialogView';
import { AccessModeSheet, BudgetDialogSheet, NewProjectSheet, ProjectPickerSheet } from './AccessAndDialogsView';
import { DiagnosisLaunchPayload, TaskDiagnosisSheet } from './TaskDiagnosisSheet';
import { SchedulesPanel } from './SchedulesPanel';
import { LocalScheduleStore } from '../services/LocalSchedules';
import { SuperagentPanel } from './SuperagentPanel';
import { LocalSuperagentStore, SuperagentStoreState } from '../services/LocalSuperagent';
import { BothubPanel } from './BothubPanel';
import { BothubStoreState, LocalBothubStore } from '../services/LocalBothub';
import { ConnectorRecord, ConnectorTestResult, ConnectorUpsertInput, LocalConnectorStore } from '../services/LocalConnectors';
import {
  LocalWechatStore,
  WechatConfigPatch,
  WechatInboundTask,
  WechatLocalState,
  WechatQrPollResult,
  WechatQrStartResult
} from '../services/LocalWechat';
import { LocalCouncilStore } from '../services/LocalCouncils';
import { deliverWorkbenchNotice } from '../services/LocalNotifications';

interface PendingWechatReply {
  toUserId: string;
  contextToken: string;
  runId: string;
}

interface TimelineEntry {
  id: string;
  isGroup: boolean;
  groupKey?: string;
  groupExpanded?: boolean;
  groupAutoOpen?: boolean;
  groupActive?: boolean;
  awaitingApproval?: boolean;
  groupStatus?: string;
  message?: ChatMessage;
  groupItems?: ChatMessage[];
  groupSummary?: string;
  stepProgressLabel?: string;
  failedCount?: number;
  expectedMissCount?: number;
  blockedCount?: number;
  hideThinking?: boolean;
}

interface BackgroundAttentionInfo {
  threadId: string;
  title: string;
  badge: string;
  message: string;
}

interface ArchiveUndoAction {
  kind: string; // 'project' | 'task'
  id: string;
  label: string;
}

const ICON_PATHS: Record<string, string> = {
  'image': 'M3 3h18v18H3zM3 17l6-6 4 4 3-3 5 5M16 7h.1',
  'image-plus': 'M3 5q0-2 2-2h7M21 12v7q0 2-2 2H5q-2 0-2-2V5M16 5h6M19 2v6M11 9a2 2 0 1 1-4 0a2 2 0 1 1 4 0M21 15l-4-4-11 10',
  'square': 'M5 5h14v14H5z',
  'plus': 'M12 5v14M5 12h14',
  'close': 'M6 6l12 12M18 6L6 18',
  'search': 'M18 10a8 8 0 1 1-16 0a8 8 0 0 1 16 0M16 16l5 5',
  'panel': 'M4 3h16q1 0 1 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 1-2zM15 3v18',
  'folder': 'M3 6q0-2 2-2h5l2 3h7q2 0 2 2v9q0 2-2 2H5q-2 0-2-2z',
  'settings': 'M9 3h6l.7 2.4 2 .9 2.3-.5 2 3.5-1.6 1.8v2l1.6 1.9-2 3.5-2.3-.6-2 .9L15 21H9l-.7-2.2-2-.9-2.3.6-2-3.5 1.6-1.9v-2L2 9.3l2-3.5 2.3.5 2-.9zM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
  'chevron-down': 'M6 9l6 6 6-6',
  'chevron-right': 'M9 6l6 6-6 6',
  'chevron-left': 'M15 6l-6 6 6 6',
  'dashboard': 'M3 3h7v10H3zM14 3h7v6h-7zM14 13h7v8h-7zM3 17h7v4H3z',
  'history': 'M3 11a9 9 0 1 1 2 7M3 4v6h6M12 7v5l3 2',
  'tree': 'M4 4v14h5M4 8h5M13 5h8v6h-8zM13 15h8v6h-8z',
  'file': 'M5 3h9l5 5v13H5zM14 3v6h5',
  'shield': 'M12 2l8 4v6q0 6-8 10-8-4-8-10V6zM8.5 12l2.5 2.5 4.5-5',
  'pulse': 'M3 13Q-1 5 6 4q4-1 6 3 3-5 8-2 6 4 0 11l-8 6-5-4M2 13h5l2-3 3 7 2-5h5',
  'user': 'M16 7a4 4 0 1 1-8 0a4 4 0 1 1 8 0M4 21v-2q0-5 8-5t8 5v2',
  'bot': 'M5 7h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V9q0-2 2-2zM12 7V3H9M8 12v2M16 12v2',
  'terminal': 'M4 5l6 6-6 6M12 18h8',
  'alert': 'M12 3l10 18H2zM12 9v5M12 17v1',
  'send': 'M22 2L9 15M22 2l-7 20-4-9-9-4z',
  'cpu': 'M6 6h12v12H6zM10 10h4v4h-4zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4',
  'server': 'M3 3h18v7H3zM3 14h18v7H3zM7 6v1M7 17v1',
  'check': 'M4 12l5 5L20 6',
  'refresh': 'M20 8a8 8 0 0 0-14-2L3 9m0-6v6h6M4 16a8 8 0 0 0 14 2l3-3m0 6v-6h-6',
  'archive': 'M3 4h18v4H3zM5 8v12h14V8M10 12h4'
};

@Entry
@Component
struct Index {
  private session?: CodexSession;
  private store?: WorkbenchStore;
  private workspace?: LocalWorkspace;
  private localTransport?: LocalModelTransport;
  private saveTimer: number = -1;
  private hydrated: boolean = false;
  private pageActive: boolean = false;
  private sendSequence: number = 0;
  private directoryRequest: number = 0;
  private fileRequest: number = 0;
  private activeAssistantId: string = '';
  private activeToolId: string = '';
  private activeRunId: string = '';
  private replaceAnswerId: string = '';
  private resumingTurn: boolean = false;
  private checkpointRequest: number = 0;
  private focusSearchOnAppear: boolean = false;
  private runtimeEventSeq: number = 0;
  private turnStartMs: number = 0;
  private firstTokenMs: number = 0;
  private thinkingStartMs: number = 0;
  private toolStartMs: number = 0;
  private toolStartMap: Map<string, number> = new Map();
  private roundUsageReported: boolean = false;
  private transcriptScroller: Scroller = new Scroller();
  private transcriptAutoScroll: boolean = true;
  private scrollBottomTimer: number = -1;
  private programmaticScrollResetTimer: number = -1;
  private isProgrammaticScroll: boolean = false;
  private composerFocused: boolean = false;
  private restoreComposerFocusTimer: number = -1;
  private currentTaskCreatedAtMs: number = Date.now();
  private currentTaskUpdatedAtMs: number = Date.now();
  private capabilities: PlatformCapabilitySnapshot = buildHarmonyCapabilitySnapshot(deviceInfo.deviceType, deviceInfo.sdkApiVersion);
  private folderSelectionSupported: boolean = false;

  @State messages: ChatMessage[] = [];
  @State tasks: StoredTask[] = [];
  @State currentTitle: string = '新任务';
  @State panel: string = '任务对话';
  @State availableWidth: number = 360;
  @State compactLayout: boolean = true;
  @State shortViewport: boolean = false;
  @State contextOpen: boolean = false;
  @State settingsOpen: boolean = false;
  @State settingsInitialSection: string = 'model';
  @State accessSheetOpen: boolean = false;
  @State projectPickerOpen: boolean = false;
  @State projectPickerMode: string = 'switch';
  @State newProjectOpen: boolean = false;
  @State newProjectBusy: boolean = false;
  @State newProjectError: string = '';
  @State newProjectFolderPath: string = '';
  @State newProjectFolderUri: string = '';
  @State newProjectFolderName: string = '';
  @State workspaceExternalActive: boolean = false;
  @State budgetSheetOpen: boolean = false;
  @State diagnosisSheetOpen: boolean = false;
  @State diagnosisInitialThreadId: string = '';
  @State taskFilter: string = '';
  @State focusedRunId: string = '';
  @State historyPage: number = 0;
  @State projectExpanded: boolean = true;
  @State mode: string = 'local';
  @State switching: boolean = false;

  // Model & Provider Settings (Windows aligned)
  @State provider: string = 'openai-chat';
  @State protocol: string = 'chat-completions';
  @State baseUrl: string = 'https://api.openai.com/v1';
  @State endpointOverride: string = '';
  @State model: string = '';
  @State visionModel: string = '';
  @State composerModel: string = '';
  @State reasoningEffort: string = 'auto';
  @State composerReasoningEfforts: Record<string, string> = {};
  @State sessionHeader: string = '';
  @State hasSavedKey: boolean = false;
  @State maxOutputTokens: number = 0;
  @State modelContextLimits: Record<string, number> = {};
  @State modelReasoningEfforts: Record<string, string> = {};
  @State providerCatalogs: Record<string, string[]> = {};
  @State profiles: StoredModelProfile[] = [];

  // Jev Decision Plane Settings (Windows aligned)
  @State jevEnabled: boolean = false;
  @State jevEndpoint: string = DEFAULT_JEV_ENDPOINT;
  @State jevModel: string = DEFAULT_JEV_MODEL;
  @State jevHasSavedKey: boolean = false;
  @State jevTimeoutMs: number = DEFAULT_JEV_TIMEOUT_MS;
  @State jevFallbackEnabled: boolean = true;
  @State jevFallbackEndpoint: string = DEFAULT_JEV_FALLBACK_ENDPOINT;
  @State jevFallbackModel: string = DEFAULT_JEV_FALLBACK_MODEL;
  @State jevFallbackHasSavedKey: boolean = false;

  // Archive, Storage & Routing Observability (Windows aligned)
  @State archivedProjects: ArchivedProject[] = [];
  @State archivedTasks: ArchivedTask[] = [];
  @State archiveUndo: ArchiveUndoAction | undefined = undefined;
  @State storageSummary: WorkbenchStorageSummary | undefined = undefined;
  @State dataRootStatus: DataRootStatus | undefined = undefined;
  @State routingDecisions: RoutingDecisionRecord[] = [];
  @State phaseStats: PhaseEgressStat[] = [];
  @State routeFailureText: string = '';

  // Permissions, Access Mode, Network Targets & Budget (Windows aligned)
  @State accessMode: string = ACCESS_MODE_REQUIRE_APPROVAL;
  @State alwaysAllowRules: AlwaysAllowRule[] = [];
  @State networkTargetsText: string = '';
  @State execBridgeUrl: string = '';
  @State execBridgeToken: string = '';
  @State execBridgeHasSavedToken: boolean = false;
  @State gitToken: string = '';
  @State gitHasSavedToken: boolean = false;
  @State privacyScanSummary: string = '尚未执行导出扫描（导出时将自动剥离凭据与敏感记忆）';
  @State executionRecords: ExecutionRecord[] = [];
  @State taskBudget: TaskBudget = {};
  @State approvalConfirmPending: string = ''; // '' | 'once'
  @State approvalDigestOpen: boolean = false;

  // Experiences, Skills & Dream Maintenance (Windows aligned)
  @State instructions: string = '';
  @State memories: string[] = [];
  @State skills: string[] = [];
  @State localSkills: LocalSkill[] = [];
  @State experiences: StoredExperience[] = [];
  @State dreamAutoEnabled: boolean = true;
  @State dreamRuns: DreamRunRecord[] = [];
  @State skillPreview: string = '';
  @State skillNotice: string = '';

  // Projects & Workspace
  @State projects: StoredProject[] = [{ id: 'default', name: '本机工作区' }];
  @State projectId: string = 'default';
  @State lastProjectId: string = 'default';
  @State projectNameDraft: string = '';
  @State renamingProjectId: string = '';
  @State renamingProjectDraft: string = '';
  @State fileNotice: string = '';
  @State commandPanelOpen: boolean = false;
  @State commandInput: string = 'ls /';
  @State commandRunning: boolean = false;
  @State commandResult: LocalCommandResult | undefined = undefined;
  @State workspaceRoot: string = '未选择项目';
  @State projectRoot: string = '/workspace';
  @State workspacePath: string = '/';
  @State workspaceEntries: Array<WorkspaceEntry> = [];
  @State selectedFilePath: string = '';
  @State selectedFileContent: string = '';
  @State selectedFileDigest: string = '';
  @State renameFileDraft: string = '';
  @State searchQuery: string = '';
  @State searchMatches: WorkspaceSearchMatch[] = [];
  @State searchRunning: boolean = false;
  @State searchNotice: string = '';
  @State newFilePathDraft: string = '';
  @State editingFile: boolean = false;
  @State editingFileDraft: string = '';
  @State confirmDeletePath: string = '';
  @State endpoint: string = '';

  // Composer, Metrics & Timeline State
  @State composer: string = '';
  @State draftImages: ImageAttachment[] = [];
  @State preparingTurn: boolean = false;
  @State queued: string[] = [];
  @State lastUsage: ModelUsage | undefined = undefined;
  @State sessionMetrics: SessionMetrics = {
    calls: 0, steps: 0, failures: 0, modelDurationMs: 0, toolDurationMs: 0, ttftMs: 0,
    inputTokens: 0, outputTokens: 0, cachedTokens: 0
  };
  @State activeStatsTab: string = ''; // '' | 'session' | 'tokens' | 'context'
  @State activeToolIds: string[] = [];
  @State expandedToolGroups: string[] = [];
  @State collapsedToolGroups: string[] = [];
  @State expandedSingleToolIds: string[] = [];
  @State collapsedSingleToolIds: string[] = [];
  @State activeThinkingId: string = '';
  @State expandedThinkingIds: string[] = [];
  @State collapsedThinkingIds: string[] = [];
  @State expandedToolIds: string[] = [];
  @State inputNotice: string = '';
  @State settingsNotice: string = '';
  @State settingsNoticeError: boolean = false;
  @State connectionState: ConnectionState = ConnectionState.Disconnected;
  @State isBusy: boolean = false;
  @State statusText: string = '正在准备连接';
  @State checkpointState: LocalRunState | undefined = undefined;
  @State checkpointLoading: boolean = false;
  @State checkpointError: string = '';
  @State hasApproval: boolean = false;
  @State approval: ApprovalRequest = { id: '', command: '', reason: '' };
  @State hasClarification: boolean = false;
  @State clarification: ClarificationRequest = { id: '', question: '', options: [] };
  @State clarificationDraft: string = '';
  @State diagnosticNotice: string = '';

  // Context Panel Disclosures
  @State disclosureWorkspace: boolean = false;
  @State disclosureMemory: boolean = true;
  @State disclosurePermissions: boolean = false;
  @State disclosureTroubleshooting: boolean = false;

  // Schedules, Connectors, Expert Councils & Multi-Session Background State
  @State schedules: ScheduleRecord[] = [];
  @State scheduleNotice: string = '';
  @State superagentConfig: SuperagentConfig = createDefaultSuperagentConfig();
  @State superagentTickets: SuperagentTicketRecord[] = [];
  @State superagentThreads: SuperagentThreadRecord[] = [];
  @State superagentDecisions: SuperagentDecisionRecord[] = [];
  @State superagentWatchdogEvents: SuperagentWatchdogEventRecord[] = [];
  @State superagentNotice: string = '';
  @State bothubBots: BotProfileRecord[] = [];
  @State bothubRooms: BotRoomRecord[] = [];
  @State bothubSelectedRoomId: string = '';
  @State bothubMessages: BotRoomMessageRecord[] = [];
  @State bothubRoutines: BotRoutineRecord[] = [];
  @State bothubSpaces: BotSpaceArtifactRecord[] = [];
  @State bothubCheckins: BotApprovalCheckinRecord[] = [];
  @State bothubNotice: string = '';
  @State connectors: ConnectorRecord[] = [];
  @State wechatState: WechatLocalState | undefined = undefined;
  @State allCouncils: CouncilDefinition[] = [];
  @State runningThreadIds: string[] = [];
  @State backgroundAttention: BackgroundAttentionInfo | undefined = undefined;
  @State notificationsEnabled: boolean = true;
  @State imageGenEndpoint: string = '';
  @State imageGenModel: string = '';
  @State imageGenHasSavedKey: boolean = false;
  private scheduleStore?: LocalScheduleStore;
  private superagentStore?: LocalSuperagentStore;
  private bothubStore?: LocalBothubStore;
  private connectorStore?: LocalConnectorStore;
  private wechatStore?: LocalWechatStore;
  private councilStore?: LocalCouncilStore;
  private schedulePollTimer: number = -1;
  private superagentPollTimer: number = -1;
  private wechatPollTimer: number = -1;
  private wechatPolling: boolean = false;
  private dreamMaintenanceTimer: number = -1;
  private bgApprovals: Map<string, ApprovalRequest> = new Map<string, ApprovalRequest>();
  private bgClarifications: Map<string, ClarificationRequest> = new Map<string, ClarificationRequest>();
  private scheduleRunIdByThread: Map<string, string> = new Map<string, string>();
  private scheduleIdByThread: Map<string, string> = new Map<string, string>();
  private wechatPendingByThread: Map<string, PendingWechatReply> = new Map<string, PendingWechatReply>();
  private wechatRemotePrompts: Map<string, WechatPendingPrompt> = new Map<string, WechatPendingPrompt>();
  private wechatRemoteThreadByReq: Map<string, string> = new Map<string, string>();
  private wechatRemoteRecentCodes: string[] = [];
  private nextDiagnosisReadOnly: boolean = false;

  aboutToAppear(): void {
    this.pageActive = true;
    this.folderSelectionSupported = canIUse('SystemCapability.FileManagement.UserFileService.FolderSelection');
    if (this.capabilities.deviceType === 'phone') {
      this.getUIContext().setKeyboardAvoidMode(WindowKeyboardAvoidMode.RESIZE);
    }
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.store = new WorkbenchStore(context);
    this.scheduleStore = new LocalScheduleStore(context);
    this.superagentStore = new LocalSuperagentStore(context);
    this.bothubStore = new LocalBothubStore(context);
    this.connectorStore = new LocalConnectorStore(context, this.store);
    this.wechatStore = new LocalWechatStore(context, this.store);
    this.councilStore = new LocalCouncilStore(context);
    this.restoreLocalWorkbench();
    this.startBackgroundTimers();
  }

  aboutToDisappear(): void {
    this.sendSequence++;
    if (this.schedulePollTimer >= 0) {
      clearInterval(this.schedulePollTimer);
      this.schedulePollTimer = -1;
    }
    if (this.superagentPollTimer >= 0) {
      clearInterval(this.superagentPollTimer);
      this.superagentPollTimer = -1;
    }
    if (this.wechatPollTimer >= 0) {
      clearInterval(this.wechatPollTimer);
      this.wechatPollTimer = -1;
    }
    if (this.dreamMaintenanceTimer >= 0) {
      clearInterval(this.dreamMaintenanceTimer);
      this.dreamMaintenanceTimer = -1;
    }
    if (this.scrollBottomTimer >= 0) {
      clearTimeout(this.scrollBottomTimer);
      this.scrollBottomTimer = -1;
    }
    if (this.programmaticScrollResetTimer >= 0) {
      clearTimeout(this.programmaticScrollResetTimer);
      this.programmaticScrollResetTimer = -1;
    }
    if (this.restoreComposerFocusTimer >= 0) {
      clearTimeout(this.restoreComposerFocusTimer);
      this.restoreComposerFocusTimer = -1;
    }
    this.localTransport?.cancelTurn();
    this.pageActive = false;
    this.persistNow().catch((error: Error) => { this.statusText = error.message; });
    this.preparingTurn = false;
    this.session?.disconnect().catch((error: Error) => { this.statusText = error.message; });
  }

  onPageShow(): void {
    if (this.panel === '任务对话' && this.composerFocused) {
      this.requestComposerFocus(40);
    }
  }

  onPageHide(): void {
    this.persistNow().catch((error: Error) => { this.statusText = '本机保存失败：' + error.message; });
  }

  private attachmentUri(item: ImageAttachment): string {
    return imageLocalUri(this.getUIContext().getHostContext() as common.UIAbilityContext, item.id);
  }

  private async attach(transport: CodexTransport): Promise<void> {
    const previous = this.session;
    this.session = undefined;
    await previous?.disconnect();
    if (!this.pageActive) { return; }
    const session = new CodexSession(transport);
    this.session = session;
    session.setListener((event: SessionEvent) => {
      if (this.pageActive && this.session === session) { this.handleSessionEvent(event); }
    });
    await session.connect();
  }

  private async openLocalProject(id: string): Promise<void> {
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const workspaceId = id === '__projectless__' ? 'default' : id;
    const project = this.projects.find((item: StoredProject) => item.id === id);
    const workspace = new LocalWorkspace(context, workspaceId, project?.sourcePath ?? '', project?.sourceUri ?? '');
    await workspace.initialize();
    const transport = new LocalModelTransport(workspace);
    this.workspace = workspace;
    this.workspaceExternalActive = workspace.isExternalRoot();
    this.commandInput = 'ls /';
    this.commandResult = undefined;
    this.commandRunning = false;
    this.commandPanelOpen = false;
    this.localTransport = transport;
    this.mode = 'local';
    await this.attach(transport);
    this.projectId = id;
    if (id !== '__projectless__') { this.lastProjectId = id; }
    this.fileNotice = project?.sourcePath && !workspace.isExternalRoot() ?
      '当前未获得原目录直接访问权限，正在显示本地副本；点击「重新授权目录」可直连真实工作区。' : '';
    this.selectedFilePath = '';
    this.selectedFileContent = '';
    this.selectedFileDigest = '';
    this.renameFileDraft = '';
    this.editingFile = false;
    this.editingFileDraft = '';
    this.confirmDeletePath = '';
    this.searchQuery = '';
    this.searchMatches = [];
    this.searchNotice = '';
    await this.loadWorkspace('/');
  }

  private async restoreLocalWorkbench(preserveSwitching: boolean = false): Promise<void> {
    this.switching = true;
    this.hydrated = false;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      this.dataRootStatus = await initializeDataRoot(context);
      if (!this.pageActive) { return; }
      const saved = await this.store!.load();
      if (!this.pageActive) { return; }
      if (saved) {
        this.baseUrl = saved.baseUrl;
        this.model = saved.model;
        const legacyProfileVision = (saved.profiles ?? []).find((p: StoredModelProfile) => p && typeof p.visionModel === 'string' && p.visionModel.trim())?.visionModel?.trim() ?? '';
        this.visionModel = saved.visionModel?.trim() || legacyProfileVision;
        this.provider = saved.provider ?? (saved.baseUrl.endsWith('/responses') ? 'openai' : 'openai-chat');
        this.protocol = saved.protocol ?? (saved.baseUrl.endsWith('/responses') ? 'responses' : 'chat-completions');
        this.endpointOverride = saved.endpointOverride ?? '';
        this.sessionHeader = saved.sessionHeader ?? '';
        this.reasoningEffort = normalizeReasoningEffort(saved.reasoningEffort);
        this.maxOutputTokens = saved.maxOutputTokens ?? 0;
        this.hasSavedKey = saved.hasSavedKey === true;
        this.modelContextLimits = saved.modelContextLimits ?? {};
        this.modelReasoningEfforts = saved.modelReasoningEfforts ?? {};
        this.providerCatalogs = saved.providerCatalogs ?? {};
        this.jevEnabled = saved.jevEnabled === true;
        this.jevEndpoint = saved.jevEndpoint ?? DEFAULT_JEV_ENDPOINT;
        this.jevModel = saved.jevModel ?? DEFAULT_JEV_MODEL;
        this.jevHasSavedKey = saved.jevHasSavedKey === true;
        this.jevTimeoutMs = saved.jevTimeoutMs ?? DEFAULT_JEV_TIMEOUT_MS;
        this.jevFallbackEnabled = saved.jevFallbackEnabled !== false;
        this.jevFallbackEndpoint = saved.jevFallbackEndpoint ?? DEFAULT_JEV_FALLBACK_ENDPOINT;
        this.jevFallbackModel = saved.jevFallbackModel ?? DEFAULT_JEV_FALLBACK_MODEL;
        this.jevFallbackHasSavedKey = saved.jevFallbackHasSavedKey === true;
        this.instructions = saved.instructions;
        this.memories = saved.memories;
        this.skills = saved.skills ?? [];
        this.localSkills = saved.localSkills ?? [];
        this.experiences = saved.experiences ?? [];
        this.dreamAutoEnabled = saved.dreamAutoEnabled !== false;
        this.dreamRuns = saved.dreamRuns ?? [];
        this.profiles = saved.profiles ?? [];
        this.projects = saved.projects?.length ? saved.projects : [{ id: 'default', name: '本机工作区' }];
        this.archivedProjects = saved.archivedProjects ?? [];
        this.archivedTasks = saved.archivedTasks ?? [];
        this.accessMode = saved.accessMode ?? ACCESS_MODE_REQUIRE_APPROVAL;
        this.alwaysAllowRules = saved.alwaysAllowRules ?? [];
        this.networkTargetsText = saved.networkTargetsText ?? '';
        this.routingDecisions = saved.routingDecisions ?? [];
        this.phaseStats = saved.phaseStats ?? [];
        this.executionRecords = saved.executionRecords ?? [];
        this.taskBudget = saved.taskBudget ?? {};
        this.endpoint = saved.remoteEndpoint ?? '';
        this.projectRoot = saved.remoteProjectRoot ?? '/workspace';
        this.execBridgeUrl = saved.execBridgeUrl ?? '';
        this.execBridgeToken = '';
        this.execBridgeHasSavedToken = saved.execBridgeHasSavedToken === true;
        this.gitToken = '';
        this.gitHasSavedToken = saved.gitHasSavedToken === true;
        this.lastProjectId = saved.lastProjectId ?? 'default';
        this.notificationsEnabled = saved.notificationsEnabled !== false;
        this.imageGenEndpoint = saved.imageGenEndpoint ?? '';
        this.imageGenModel = saved.imageGenModel ?? '';
        this.imageGenHasSavedKey = saved.imageGenHasSavedKey === true;
      }
      await this.openLocalProject(saved?.current.projectId ?? 'default');
      if (!this.pageActive) { return; }
      this.resetTranscript();
      if (saved) {
        await this.displayTask(saved.current);
      }
      this.tasks = saved?.tasks ?? [];
      let keyStateCorrected = false;
      if (saved?.execBridgeToken && saved.execBridgeToken.trim()) {
        const legacyToken = saved.execBridgeToken.trim();
        try {
          await this.store!.saveExecBridgeToken(legacyToken, this.execBridgeUrl);
          this.execBridgeToken = legacyToken;
          this.execBridgeHasSavedToken = true;
          keyStateCorrected = true;
        } catch (_err) {
          this.execBridgeToken = legacyToken;
        }
      } else if (this.execBridgeHasSavedToken) {
        try {
          this.execBridgeToken = await this.store!.loadExecBridgeToken(this.execBridgeUrl);
          if (!this.execBridgeToken && this.execBridgeUrl.trim()) {
            this.execBridgeToken = await this.store!.loadExecBridgeToken('default');
          }
          if (!this.execBridgeToken) {
            this.execBridgeHasSavedToken = false;
            keyStateCorrected = true;
          }
        } catch (_err) {
          // 启动恢复阶段忽略瞬态凭据库异常。
        }
      }
      if (this.gitHasSavedToken) {
        try {
          this.gitToken = await this.store!.loadGitToken();
          if (!this.gitToken) {
            this.gitHasSavedToken = false;
            keyStateCorrected = true;
          }
        } catch (_err) {
          // 启动恢复阶段忽略瞬态凭据库异常。
        }
      }
      if (this.hasSavedKey && this.baseUrl.trim()) {
        try {
          const existingKey = await this.store!.loadKey(this.baseUrl);
          if (!this.pageActive) { return; }
          if (!existingKey) {
            keyStateCorrected = this.clearMissingKeyFlag(this.baseUrl);
          }
        } catch (_err) {
          // 启动恢复阶段忽略瞬态凭据库异常（例如设备锁定），避免误清标记。
        }
      }
      this.hydrated = true;
      this.loadAuxStores().catch(() => {});
      this.statusText = this.dataRootStatus?.fallbackReason
        ? this.dataRootStatus.fallbackReason
        : (keyStateCorrected
          ? '设备密钥已失效，请在设置中重新填写 API Key'
          : (this.model ? '本机工作台已就绪' : '先配置模型，即可发送真实任务'));
      if (saved?.current.incomplete || keyStateCorrected) { await this.persistNow(); }
      this.refreshStorageSummary().catch(() => {});
    } catch (error) {
      this.connectionState = ConnectionState.Error;
      this.statusText = '本机工作台加载失败：' + (error as Error).message;
    } finally {
      if (!preserveSwitching) {
        this.switching = false;
        this.requestComposerFocus(40);
      }
    }
  }

  private async refreshStorageSummary(): Promise<void> {
    if (this.mode !== 'local') { return; }
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      this.storageSummary = await calculateWorkbenchStorage(resolveDataRoot(context));
    } catch (_) {
      // Non-fatal storage stat error.
    }
  }

  private async displayTask(task: StoredTask): Promise<void> {
    if (task.threadId) { this.session?.selectThread(task.threadId); }
    this.currentTitle = task.title;
    this.currentTaskCreatedAtMs = task.createdAtMs ?? Date.now();
    this.currentTaskUpdatedAtMs = task.updatedAtMs ?? task.createdAtMs ?? Date.now();
    this.composerModel = task.composerModel ?? '';
    const restoredEfforts: Record<string, string> = {};
    if (task.composerReasoningEfforts) {
      const keys = Object.keys(task.composerReasoningEfforts);
      for (const k of keys) {
        restoredEfforts[k] = normalizeReasoningEffort(task.composerReasoningEfforts[k]);
      }
    } else if (task.composerReasoningEffort) {
      const fallbackKey = normalizeContextModelId(task.composerModel || this.model);
      if (fallbackKey) {
        restoredEfforts[fallbackKey] = normalizeReasoningEffort(task.composerReasoningEffort);
      }
    }
    this.composerReasoningEfforts = restoredEfforts;
    this.queued = (task.queued ?? []).slice();
    this.lastUsage = task.usage;
    this.sessionMetrics = task.metrics ? {
      calls: task.metrics.calls,
      steps: task.metrics.steps,
      failures: task.metrics.failures ?? 0,
      modelDurationMs: task.metrics.modelDurationMs,
      toolDurationMs: task.metrics.toolDurationMs,
      ttftMs: task.metrics.ttftMs,
      inputTokens: task.metrics.inputTokens,
      outputTokens: task.metrics.outputTokens,
      cachedTokens: task.metrics.cachedTokens,
      generationDurationMs: task.metrics.generationDurationMs,
      ttftSamples: task.metrics.ttftSamples,
      cacheReportedCalls: task.metrics.cacheReportedCalls,
      cacheEligibleInputTokens: task.metrics.cacheEligibleInputTokens,
      latestInputTokens: task.metrics.latestInputTokens
    } : { calls: 0, steps: 0, failures: 0, modelDurationMs: 0, toolDurationMs: 0, ttftMs: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
    this.messages = task.messages.slice();
    this.activeToolIds = [];
    this.expandedToolGroups = [];
    this.collapsedToolGroups = [];
    this.expandedSingleToolIds = [];
    this.collapsedSingleToolIds = [];
    this.activeThinkingId = '';
    this.expandedThinkingIds = [];
    this.collapsedThinkingIds = [];
    this.thinkingStartMs = 0;
    this.expandedToolIds = [];
    this.composer = task.draft;
    this.draftImages = (task.draftImages ?? []).slice();
    this.inputNotice = '';
    this.routeFailureText = '';
    this.activeRunId = task.runId ?? '';
    this.scheduleScrollToBottom(true);
    await this.refreshCheckpoint(task.incomplete === true);
  }

  private async refreshCheckpoint(interrupted: boolean = false): Promise<void> {
    const transport = this.localTransport;
    const thread = this.session?.currentThread();
    const request = ++this.checkpointRequest;
    this.checkpointState = undefined;
    this.checkpointError = '';
    if (!transport || !thread || this.mode !== 'local') { this.checkpointLoading = false; return; }
    this.checkpointLoading = true;
    try {
      const state = await transport.latestCheckpoint(thread);
      if (request !== this.checkpointRequest || transport !== this.localTransport || thread !== this.session?.currentThread()) { return; }
      if (state && state.phase !== 'done') {
        this.checkpointState = state;
        this.activeRunId = state.runId;
      } else {
        if (interrupted && state && this.activeRunId === state.runId && state.draft) {
          const answerId = state.runId + '-answer-' + state.round;
          const answer: ChatMessage = { id: answerId, role: MessageRole.Assistant, text: state.draft };
          const index = this.messages.findIndex((message: ChatMessage) => message.id === answerId);
          if (index < 0) { this.appendMessage(answer); }
          else if (this.messages[index].text !== state.draft) {
            const restored = this.messages.slice();
            restored[index] = answer;
            this.messages = restored;
          }
        } else if (interrupted) {
          this.inputNotice = '已恢复任务记录。上次发送没有可继续的执行断点。';
        }
        this.activeRunId = '';
      }
    } catch (error) {
      if (request === this.checkpointRequest) { this.checkpointError = '断点读取失败：' + (error as Error).message; }
    } finally {
      if (request === this.checkpointRequest) { this.checkpointLoading = false; }
    }
  }

  private async updateCheckpoint(state: LocalRunState, verify: boolean): Promise<void> {
    const transport = this.localTransport;
    const thread = this.session?.currentThread();
    if (!transport || !thread || this.isBusy || this.switching || this.checkpointLoading ||
      this.checkpointState?.runId !== state.runId || this.checkpointState?.revision !== state.revision) { return; }
    this.switching = true;
    let verified: LocalRunState | undefined = undefined;
    try {
      if (verify) {
        verified = await transport.verifyCheckpoint(thread, state.runId, state.revision);
        this.inputNotice = '文件内容已核对。';
      } else {
        await transport.discardCheckpoint(thread, state.runId, state.revision);
        this.inputNotice = '已放弃断点，项目文件和对话记录已保留。';
      }
    } catch (error) {
      this.inputNotice = (verify ? '请查看项目文件。核对失败：' : '放弃断点失败：') + (error as Error).message;
    } finally {
      await this.refreshCheckpoint();
      this.switching = false;
      this.queueSave();
    }
    if (verified && this.pageActive && transport === this.localTransport && thread === this.session?.currentThread()) {
      await this.sendPrompt(false, verified);
    }
  }

  private queueSave(): void {
    if (!this.hydrated || this.mode !== 'local' || this.switching || this.saveTimer >= 0) { return; }
    this.saveTimer = setTimeout(() => {
      this.persistNow().catch((error: Error) => { this.statusText = '本机保存失败：' + error.message; });
    }, 350);
  }

  private async persistNow(current?: StoredTask): Promise<void> {
    if (this.saveTimer >= 0) { clearTimeout(this.saveTimer); this.saveTimer = -1; }
    if (!this.store || !this.session || !this.hydrated || this.mode !== 'local') { return; }
    const state: WorkbenchState = {
      current: current ?? this.snapshot(),
      tasks: this.tasks.slice(),
      instructions: this.instructions,
      memories: this.memories.slice(),
      skills: this.skills.slice(),
      localSkills: this.localSkills.slice(),
      projects: this.projects.slice(),
      profiles: this.profiles.slice(),
      maxOutputTokens: this.maxOutputTokens,
      baseUrl: this.baseUrl,
      model: this.model,
      visionModel: this.visionModel || undefined,
      hasSavedKey: this.hasSavedKey,
      provider: this.provider,
      protocol: this.protocol,
      endpointOverride: this.endpointOverride,
      sessionHeader: this.sessionHeader,
      reasoningEffort: this.reasoningEffort === 'auto' ? undefined : this.reasoningEffort,
      modelContextLimits: this.modelContextLimits,
      modelReasoningEfforts: this.modelReasoningEfforts,
      providerCatalogs: this.providerCatalogs,
      jevEnabled: this.jevEnabled,
      jevEndpoint: this.jevEndpoint,
      jevModel: this.jevModel,
      jevHasSavedKey: this.jevHasSavedKey,
      jevTimeoutMs: this.jevTimeoutMs,
      jevFallbackEnabled: this.jevFallbackEnabled,
      jevFallbackEndpoint: this.jevFallbackEndpoint,
      jevFallbackModel: this.jevFallbackModel,
      jevFallbackHasSavedKey: this.jevFallbackHasSavedKey,
      archivedProjects: this.archivedProjects.slice(),
      archivedTasks: this.archivedTasks.slice(),
      accessMode: this.accessMode,
      alwaysAllowRules: this.alwaysAllowRules.slice(),
      networkTargetsText: this.networkTargetsText,
      experiences: this.experiences.slice(),
      routingDecisions: this.routingDecisions.slice(0, 60),
      phaseStats: this.phaseStats.slice(),
      executionRecords: this.executionRecords.slice(0, 120),
      taskBudget: this.taskBudget,
      remoteEndpoint: this.endpoint,
      remoteProjectRoot: this.projectRoot,
      execBridgeUrl: this.execBridgeUrl,
      execBridgeHasSavedToken: this.execBridgeHasSavedToken,
      gitHasSavedToken: this.gitHasSavedToken,
      lastProjectId: this.lastProjectId,
      dreamAutoEnabled: this.dreamAutoEnabled,
      dreamRuns: this.dreamRuns.slice(0, 20),
      notificationsEnabled: this.notificationsEnabled,
      imageGenEndpoint: this.imageGenEndpoint || undefined,
      imageGenModel: this.imageGenModel || undefined,
      imageGenHasSavedKey: this.imageGenHasSavedKey
    };
    await this.store.save(state);
  }

  private showSettings(section: string = 'model'): void {
    if (this.switching) { return; }
    this.settingsInitialSection = section;
    this.settingsNotice = '';
    this.settingsNoticeError = false;
    if (section === 'storage') { this.refreshStorageSummary().catch(() => {}); }
    this.settingsOpen = true;
  }

  private modeLabel(): string {
    return this.mode === 'local' ? '鸿蒙本机工作台' : this.mode === 'demo' ? '鸿蒙演示模式' : '鸿蒙 App Server';
  }

  private effectiveModelForCurrentTask(): string {
    return this.composerModel.trim() || this.model;
  }

  private effectiveReasoningEffortForCurrentTask(): string {
    const activeModel = this.effectiveModelForCurrentTask();
    const modelKey = normalizeContextModelId(activeModel);
    if (modelKey && this.composerReasoningEfforts[modelKey]) {
      return normalizeReasoningEffort(this.composerReasoningEfforts[modelKey]);
    }
    return resolveModelReasoningEffort({
      modelId: activeModel,
      efforts: this.modelReasoningEfforts,
      defaultEffort: this.reasoningEffort,
      defaultModelId: this.model
    }).effort;
  }

  private currentContextLimitTokens(): number {
    return resolveContextLimitTokens({
      modelId: this.effectiveModelForCurrentTask(),
      limits: this.modelContextLimits
    }).tokens;
  }

  private availableComposerModels(): string[] {
    const list: string[] = [];
    const primaryKey = deriveProviderKey(this.provider, this.baseUrl);
    if (this.model && !list.includes(this.model)) { list.push(this.model); }
    const saved = this.providerCatalogs[primaryKey] ?? [];
    for (const id of saved) {
      if (!list.includes(id)) { list.push(id); }
    }
    for (let i = 0; i < this.profiles.length; i += 1) {
      const p = this.profiles[i];
      if (p.enabled === false) { continue; }
      const pKey = p.id?.trim() || deriveProviderKey(p.provider || 'openai-chat', p.baseUrl);
      if (pKey === primaryKey && p.baseUrl === this.baseUrl) { continue; }
      const qDefault = formatQualifiedModelId(pKey, p.model);
      if (qDefault && !list.includes(qDefault)) { list.push(qDefault); }
      const catKey = deriveProviderKey(p.provider || 'openai-chat', p.baseUrl);
      const pCatalog = this.providerCatalogs[catKey] ?? [];
      for (const id of pCatalog) {
        const qId = formatQualifiedModelId(pKey, id);
        if (qId && !list.includes(qId)) { list.push(qId); }
      }
    }
    return list;
  }

  private findProfileForQualifiedId(rawModel: string): StoredModelProfile | undefined {
    const parsed = parseQualifiedModelId(rawModel);
    if (!parsed.providerId) { return undefined; }
    for (let i = 0; i < this.profiles.length; i += 1) {
      const p = this.profiles[i];
      if (p.enabled === false) { continue; }
      const pKey = p.id?.trim() || deriveProviderKey(p.provider || 'openai-chat', p.baseUrl);
      if (pKey === parsed.providerId) { return p; }
    }
    return undefined;
  }

  private formatComposerModelLabel(rawModel: string): string {
    const parsed = parseQualifiedModelId(rawModel);
    if (!parsed.providerId) { return rawModel; }
    const profile = this.findProfileForQualifiedId(rawModel);
    const label = profile?.name?.trim() || parsed.providerId;
    return label + ' · ' + parsed.modelId;
  }

  @Builder
  private icon(name: string, size: number, color: ResourceColor) {
    Shape() {
      Path().commands(ICON_PATHS[name] ?? ICON_PATHS['file']).fill(Color.Transparent).stroke(color)
        .strokeWidth(1.8).strokeLineCap(LineCapStyle.Round).strokeLineJoin(LineJoinStyle.Round);
    }.viewPort({ x: 0, y: 0, width: 24, height: 24 }).width(size).height(size)
      .accessibilityLevel('no');
  }

  @Builder
  private iconButton(name: string, label: string, action: () => void, enabled: boolean = true) {
    Button({ type: ButtonType.Normal }) {
      this.icon(name, this.compactLayout ? 21 : 18, $r('app.color.wb_secondary'));
    }.width(this.compactLayout ? 44 : 38).height(this.compactLayout ? 44 : 38)
      .padding(0).borderRadius(6).backgroundColor(Color.Transparent)
      .enabled(enabled).accessibilityText(label).onClick(action);
  }

  @Builder
  private smallAction(label: string, action: () => void, enabled: boolean = true) {
    Button(label, { type: ButtonType.Normal }).fontSize(14).height(38).borderRadius(6)
      .padding({ left: 11, right: 11 }).fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border') }).enabled(enabled && !this.switching).onClick(action);
  }

  private updateViewport(width: number, height: number): void {
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) { return; }
    if (width <= 1120 && this.availableWidth > 1120) { this.contextOpen = false; }
    this.availableWidth = width;
    // Keep a landscape phone single-pane; a wide unfolded display can use the desktop layout.
    this.compactLayout = width <= 600 || (this.capabilities.deviceType === 'phone' && width <= 1120);
    this.shortViewport = height < 480;
  }

  private sheetWidth(limit: number): number {
    return Math.min(limit, Math.max(1, this.availableWidth - 24));
  }

  build() {
    Stack({ alignContent: Alignment.End }) {
      Row() {
        if (!this.compactLayout) { this.sidebar(); }
        Column() {
          this.topbar();
          if (!this.compactLayout || !this.shortViewport || this.hasApproval || this.hasClarification ||
            this.backgroundAttention || this.focusedRunId) {
            this.statusStrip();
          }
          if (this.panel === '任务对话') {
            this.buildTranscript();
          } else {
            Scroll() {
              Column({ space: 12 }) {
                this.secondaryPage();
              }.constraintSize({ maxWidth: 860 }).width('100%').alignItems(HorizontalAlign.Start)
                .padding(this.availableWidth <= 760 ? 12 : 28);
            }.layoutWeight(1).width('100%').align(Alignment.Top).scrollBar(BarState.Auto);
          }
          if (!this.compactLayout || this.panel === '任务对话') { this.buildComposer(); }
        }.layoutWeight(1).height('100%').backgroundColor($r('app.color.wb_canvas'));
        if (this.availableWidth > 1120 && this.contextOpen) {
          this.contextPanel();
        }
      }.width('100%').height('100%').alignItems(VerticalAlign.Top);
      if (this.availableWidth <= 1120 && this.contextOpen) {
        Column().width('100%').height('100%').backgroundColor('#40000000')
          .onClick(() => { this.contextOpen = false; }).accessibilityText('关闭任务上下文');
        this.contextPanel();
      }
      // Hidden sheet anchors for Access Mode, Project Picker, New Project and Task Budget
      Row() {}
        .width(0).height(0)
        .bindSheet($$this.accessSheetOpen, this.accessModeSheetBuilder(), {
          preferType: SheetType.CENTER, height: SheetSize.FIT_CONTENT,
          width: this.sheetWidth(520),
          dragBar: false, showClose: false, backgroundColor: $r('app.color.wb_surface'),
          onDisappear: () => { this.accessSheetOpen = false; }
        });
      Row() {}
        .width(0).height(0)
        .bindSheet($$this.projectPickerOpen, this.projectPickerSheetBuilder(), {
          preferType: SheetType.CENTER, height: SheetSize.FIT_CONTENT,
          width: this.sheetWidth(480),
          dragBar: false, showClose: false, backgroundColor: $r('app.color.wb_surface'),
          onDisappear: () => { this.projectPickerOpen = false; }
        });
      Row() {}
        .width(0).height(0)
        .bindSheet($$this.newProjectOpen, this.newProjectSheetBuilder(), {
          preferType: SheetType.CENTER, height: SheetSize.FIT_CONTENT,
          width: this.sheetWidth(480),
          dragBar: false, showClose: false, backgroundColor: $r('app.color.wb_surface'),
          onDisappear: () => {
            if (!this.newProjectBusy) { this.newProjectOpen = false; }
          }
        });
      Row() {}
        .width(0).height(0)
        .bindSheet($$this.budgetSheetOpen, this.budgetSheetBuilder(), {
          preferType: SheetType.CENTER, height: SheetSize.FIT_CONTENT,
          width: this.sheetWidth(460),
          dragBar: false, showClose: false, backgroundColor: $r('app.color.wb_surface'),
          onDisappear: () => { this.budgetSheetOpen = false; }
        });
      Row() {}
        .width(0).height(0)
        .bindSheet($$this.diagnosisSheetOpen, this.diagnosisSheetBuilder(), {
          preferType: SheetType.CENTER,
          height: this.availableWidth > 760 ? '84%' : SheetSize.LARGE,
          width: this.sheetWidth(720),
          dragBar: false, showClose: false, backgroundColor: $r('app.color.wb_surface'),
          onDisappear: () => { this.diagnosisSheetOpen = false; }
        });
    }.width('100%').height('100%')
      .bindSheet($$this.settingsOpen, this.settingsDialog(), {
        preferType: SheetType.CENTER,
        height: this.availableWidth > 760 ? '86%' : SheetSize.LARGE,
        width: this.sheetWidth(960),
        dragBar: false,
        showClose: false,
        backgroundColor: $r('app.color.wb_surface')
      })
      .onAreaChange((_old: Area, area: Area) => {
        this.updateViewport(Number(area.width), Number(area.height));
      });
  }

  onBackPress(): boolean {
    if (this.settingsOpen) { this.settingsOpen = false; return true; }
    if (this.accessSheetOpen) { this.accessSheetOpen = false; return true; }
    if (this.newProjectOpen) {
      if (!this.newProjectBusy) { this.newProjectOpen = false; }
      return true;
    }
    if (this.projectPickerOpen) { this.projectPickerOpen = false; return true; }
    if (this.budgetSheetOpen) { this.budgetSheetOpen = false; return true; }
    if (this.diagnosisSheetOpen) { this.diagnosisSheetOpen = false; return true; }
    if (this.availableWidth <= 1120 && this.contextOpen) { this.contextOpen = false; return true; }
    if (this.panel !== '任务对话') { this.openPanel('任务对话'); return true; }
    return false;
  }

  private syncLocalTransportAccessPolicy(): void {
    if (!this.localTransport) { return; }
    const allowKeys = this.alwaysAllowRules
      .filter((r: AlwaysAllowRule) => r.projectId === this.projectId)
      .map((r: AlwaysAllowRule): string => r.key);
    this.localTransport.updateAccessPolicy(this.accessMode, allowKeys);
  }

  @Builder
  private accessModeSheetBuilder() {
    AccessModeSheet({
      currentMode: this.accessMode,
      onSelectMode: (nextMode: string) => {
        this.accessMode = nextMode;
        this.statusText = nextMode === ACCESS_MODE_FULL_ACCESS ? '已切换为允许完全访问' : '已切换为逐项确认';
        this.syncLocalTransportAccessPolicy();
        if (nextMode === ACCESS_MODE_FULL_ACCESS && this.mode === 'local' &&
          this.hasApproval && this.approval.riskLevel !== 'HIGH') {
          this.resolveApproval(true, false);
        }
        this.queueSave();
      },
      onClose: () => { this.accessSheetOpen = false; }
    });
  }

  @Builder
  private projectPickerSheetBuilder() {
    ProjectPickerSheet({
      projects: this.projects,
      currentProjectId: this.projectId,
      lastProjectId: this.lastProjectId,
      mode: this.projectPickerMode,
      onSelectProject: (id: string) => { this.switchProject(id); },
      onRequestAddProject: () => {
        this.projectPickerOpen = false;
        this.openNewProjectSheet();
      },
      onClose: () => { this.projectPickerOpen = false; }
    });
  }

  @Builder
  private newProjectSheetBuilder() {
    NewProjectSheet({
      existingNames: this.projects.map((item: StoredProject) => item.name),
      busy: this.newProjectBusy,
      errorText: this.newProjectError,
      folderSelectionSupported: this.folderSelectionSupported,
      selectedFolderPath: this.newProjectFolderPath,
      suggestedFolderName: this.newProjectFolderName,
      onPickFolder: () => { this.pickFolderForNewProject(); },
      onClearFolder: () => {
        this.newProjectFolderPath = '';
        this.newProjectFolderUri = '';
        this.newProjectFolderName = '';
        this.newProjectError = '';
      },
      onSubmitProject: (name: string) => { this.createProjectWithName(name); },
      onClose: () => {
        if (!this.newProjectBusy) { this.newProjectOpen = false; }
      }
    });
  }

  @Builder
  private budgetSheetBuilder() {
    BudgetDialogSheet({
      budget: this.taskBudget,
      onSaveBudget: (next: TaskBudget) => {
        this.taskBudget = next;
        this.statusText = '任务用量上限已更新';
        this.queueSave();
      },
      onClose: () => { this.budgetSheetOpen = false; }
    });
  }

  private collectDiagnosableTasks(): DiagnosableTaskInput[] {
    const allStored: StoredTask[] = [];
    const currentSnap = this.snapshot();
    if (currentSnap.messages.length > 0 || currentSnap.draft.length > 0) {
      allStored.push(currentSnap);
    }
    for (let i = 0; i < this.tasks.length; i += 1) {
      if (this.tasks[i].threadId !== currentSnap.threadId) {
        allStored.push(this.tasks[i]);
      }
    }
    return allStored.map((task: StoredTask): DiagnosableTaskInput => {
      const msgs: DiagnosableMessageInput[] = task.messages.map((m: ChatMessage): DiagnosableMessageInput => {
        return {
          id: m.id,
          role: m.role,
          text: m.text,
          title: m.title,
          status: m.status,
          toolName: m.toolName,
          createdAtMs: m.createdAtMs,
          durationMs: m.durationMs,
          networkTarget: m.networkTarget
        };
      });
      return {
        threadId: task.threadId,
        title: task.title,
        projectId: task.projectId,
        projectName: this.projectTitle(task.projectId ?? 'default'),
        updatedAtMs: task.updatedAtMs,
        createdAtMs: task.createdAtMs,
        incomplete: task.incomplete,
        attentionState: task.attentionState,
        composerModel: task.composerModel,
        messages: msgs,
        metrics: task.metrics
      };
    });
  }

  private openDiagnosisSheet(threadId: string = ''): void {
    this.diagnosisInitialThreadId = threadId;
    this.diagnosisSheetOpen = true;
  }

  private async launchTaskDiagnosis(payload: DiagnosisLaunchPayload): Promise<void> {
    this.diagnosisSheetOpen = false;
    if (this.switching) { return; }
    const targetProjectId = payload.targetTask.projectId ?? this.projectId;
    if (this.mode === 'local' && targetProjectId && targetProjectId !== this.projectId) {
      await this.switchProject(targetProjectId);
    }
    await this.newTask();
    if (payload.modelId && payload.modelId !== this.model) {
      this.composerModel = payload.modelId;
    }
    const displayTitle = buildTaskDiagnosisDisplayPrompt(payload.targetTask.title, payload.depth);
    this.currentTitle = displayTitle;
    this.nextDiagnosisReadOnly = true;
    this.composer = buildHarmonyTaskDiagnosisPrompt(payload.report, payload.symptom, payload.depth);
    await this.sendPrompt(false);
  }

  private async createFixTaskFromDiagnosis(reportMarkdown: string): Promise<void> {
    if (this.isBusy || this.switching) { return; }
    const sourceTitle = this.currentTitle;
    await this.newTask();
    this.composer = buildDiagnosisFixTaskPrompt(reportMarkdown, sourceTitle);
    this.openPanel('任务对话');
    this.queueSave();
    this.requestComposerFocus(40);
  }

  @Builder
  private diagnosisSheetBuilder() {
    TaskDiagnosisSheet({
      tasks: this.collectDiagnosableTasks(),
      currentProjectId: this.projectId,
      availableModels: this.availableComposerModels(),
      defaultModel: this.effectiveModelForCurrentTask() || this.model,
      initialThreadId: this.diagnosisInitialThreadId,
      onClose: () => { this.diagnosisSheetOpen = false; },
      onLaunch: (payload: DiagnosisLaunchPayload) => this.launchTaskDiagnosis(payload)
    });
  }

  @Builder
  private settingsDialog() {
    SettingsDialogView({
      availableWidth: this.availableWidth,
      mode: this.mode,
      hydrated: this.hydrated,
      isBusy: this.isBusy,
      switching: this.switching,
      initialSection: this.settingsInitialSection,
      currentProvider: this.provider,
      currentProtocol: this.protocol,
      currentBaseUrl: this.baseUrl,
      currentEndpointOverride: this.endpointOverride,
      currentModel: this.model,
      currentVisionModel: this.visionModel,
      currentMaxOutputTokens: this.maxOutputTokens,
      currentSessionHeader: this.sessionHeader,
      currentReasoningEffort: this.reasoningEffort,
      hasSavedKey: this.hasSavedKey,
      modelContextLimits: this.modelContextLimits,
      modelReasoningEfforts: this.modelReasoningEfforts,
      providerCatalogs: this.providerCatalogs,
      profiles: this.profiles,
      jevEnabled: this.jevEnabled,
      jevEndpoint: this.jevEndpoint,
      jevModel: this.jevModel,
      jevHasSavedKey: this.jevHasSavedKey,
      jevTimeoutMs: this.jevTimeoutMs,
      jevFallbackEnabled: this.jevFallbackEnabled,
      jevFallbackEndpoint: this.jevFallbackEndpoint,
      jevFallbackModel: this.jevFallbackModel,
      jevFallbackHasSavedKey: this.jevFallbackHasSavedKey,
      instructions: this.instructions,
      configFilePath: this.store?.configFilePath() ?? 'workbench-v1.json',
      timelineCount: this.messages.length,
      storageSummary: this.storageSummary,
      dataRootStatus: this.dataRootStatus,
      archivedProjects: this.archivedProjects,
      archivedTasks: this.archivedTasks,
      routingDecisions: this.routingDecisions,
      phaseStats: this.phaseStats,
      remoteEndpoint: this.endpoint,
      remoteProjectRoot: this.projectRoot,
      execBridgeUrl: this.execBridgeUrl,
      execBridgeToken: this.execBridgeToken,
      gitToken: this.gitToken,
      notice: this.settingsNotice,
      noticeIsError: this.settingsNoticeError,
      onClose: () => { this.settingsOpen = false; },
      onSaveModel: (payload: SettingsModelSavePayload) => this.saveModelSettingsPayload(payload),
      onSaveJev: (payload: SettingsJevSavePayload) => this.saveJevSettingsPayload(payload),
      onSavePersonalization: (text: string) => this.savePersonalizationPayload(text),
      onFetchCatalog: (urlText: string, proto: string, key: string, prov?: string) => this.fetchCatalogForSettings(urlText, proto, key, prov),
      onSaveProviderCatalog: (key: string, models: string[]) => this.saveProviderCatalog(key, models),
      onForgetKey: () => this.forgetKey(),
      onForgetJevKey: () => this.forgetJevKey(),
      onForgetFallbackJevKey: () => this.forgetFallbackJevKey(),
      onDeleteProfile: (urlText: string, modelId: string) => this.deleteProfile(urlText, modelId),
      onArchiveStale: () => this.archiveStaleRecords(),
      onRefreshStorage: () => this.refreshStorageSummary(),
      onUsePublicDocumentsDir: () => this.switchDataRootToDocuments(),
      onPickPublicDataDir: () => this.switchDataRootToPicked(),
      onReauthorizeDataDir: () => this.reauthorizeDataRoot(),
      onResetDataDirToSandbox: () => this.resetDataRootToSandbox(),
      onRestoreProject: (id: string) => this.restoreArchivedProject(id),
      onRestoreTask: (threadId: string) => this.restoreArchivedTask(threadId),
      onViewArchivedTask: (task: StoredTask) => this.viewArchivedTask(task),
      onSwitchMode: (nextMode: string, remoteUrl: string, remoteRoot: string) => {
        this.endpoint = remoteUrl;
        this.projectRoot = remoteRoot;
        return this.switchMode(nextMode);
      },
      onSaveExecBridge: (bridgeUrl: string, bridgeToken: string) => this.saveExecBridgeSettings(bridgeUrl, bridgeToken),
      onTestExecBridge: (bridgeUrl: string, bridgeToken: string) => this.testExecBridgeSettings(bridgeUrl, bridgeToken),
      onSaveGitToken: (token: string) => this.saveGitTokenSettings(token),
      connectors: this.connectors,
      onSaveConnector: async (input: ConnectorUpsertInput) => {
        if (!this.connectorStore) { return; }
        await this.connectorStore.upsertConnector(input);
        this.connectors = await this.connectorStore.listConnectors();
      },
      onDeleteConnector: async (id: string) => {
        if (!this.connectorStore) { return; }
        await this.connectorStore.deleteConnector(id);
        this.connectors = await this.connectorStore.listConnectors();
      },
      onTestConnector: async (id: string): Promise<ConnectorTestResult> => {
        if (!this.connectorStore) {
          return { ok: false, toolNames: [], message: '连接器服务未就绪', latencyMs: 0 };
        }
        const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
        const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
        return this.connectorStore.testConnector(id, targets, this.execBridgeUrl, this.execBridgeToken, this.workspaceRoot);
      },
      wechatState: this.wechatState,
      onWechatStartQr: async (): Promise<WechatQrStartResult> => {
        if (!this.wechatStore) {
          return { ok: false, qrcode: '', qrcodeImgContent: '', error: '微信服务未就绪' };
        }
        const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
        const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
        return this.wechatStore.startQrLogin(targets);
      },
      onWechatPollQr: async (qrcode: string): Promise<WechatQrPollResult> => {
        if (!this.wechatStore) {
          return { ok: false, status: 'wait', error: '微信服务未就绪' };
        }
        const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
        const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
        const res = await this.wechatStore.pollQrStatus(qrcode, targets);
        if (res.state) { this.wechatState = res.state; }
        return res;
      },
      onWechatUpdateConfig: async (patch: WechatConfigPatch): Promise<void> => {
        if (!this.wechatStore) { return; }
        this.wechatState = await this.wechatStore.updateConfig(patch);
      },
      onWechatLogout: async (): Promise<void> => {
        if (!this.wechatStore) { return; }
        this.wechatState = await this.wechatStore.logout();
      },
      imageGenEndpoint: this.imageGenEndpoint,
      imageGenModel: this.imageGenModel,
      imageGenHasSavedKey: this.imageGenHasSavedKey,
      notificationsEnabled: this.notificationsEnabled,
      onSaveImageGen: async (ep: string, mdl: string, key: string) => {
        this.imageGenEndpoint = ep.trim();
        this.imageGenModel = mdl.trim();
        if (this.store && key.trim()) {
          await this.store.saveNamedSecret('image-gen', key.trim());
          this.imageGenHasSavedKey = true;
        }
        await this.persistNow();
      },
      onToggleNotifications: (enabled: boolean) => {
        this.notificationsEnabled = enabled;
        this.queueSave();
      }
    });
  }

  private async saveExecBridgeSettings(bridgeUrl: string, bridgeToken: string): Promise<void> {
    if (this.isBusy) {
      throw new Error('当前有任务正在执行，请等待完成后再保存命令桥。');
    }
    const normalizedUrl = validateExecBridgeUrl(bridgeUrl);
    const normalizedToken = normalizedUrl ? bridgeToken.trim() : '';
    const previousUrl = this.execBridgeUrl;
    this.execBridgeUrl = normalizedUrl;
    this.execBridgeToken = normalizedToken;
    this.execBridgeHasSavedToken = Boolean(normalizedToken);
    if (this.store) {
      if (previousUrl && previousUrl !== normalizedUrl) {
        try { await this.store.clearExecBridgeToken(previousUrl); } catch (_) {}
      }
      if (normalizedToken) {
        await this.store.saveExecBridgeToken(normalizedToken, normalizedUrl);
      } else {
        await this.store.clearExecBridgeToken(normalizedUrl || previousUrl || 'default');
      }
    }
    await this.persistNow();
    this.settingsNoticeError = false;
    this.settingsNotice = normalizedUrl
      ? '已保存本机命令桥：' + normalizedUrl
      : '已关闭本机命令桥（仅使用内置沙箱命令）';
    this.statusText = this.settingsNotice;
  }

  private async testExecBridgeSettings(bridgeUrl: string, bridgeToken: string): Promise<string> {
    const result = await probeExecBridge(bridgeUrl, bridgeToken);
    return result.message;
  }

  private async saveGitTokenSettings(token: string): Promise<void> {
    if (this.isBusy) {
      throw new Error('当前有任务正在执行，请等待完成后再保存 Git 访问令牌。');
    }
    const normalizedToken = token.trim();
    this.gitToken = normalizedToken;
    this.gitHasSavedToken = Boolean(normalizedToken);
    if (this.store) {
      if (normalizedToken) {
        await this.store.saveGitToken(normalizedToken);
      } else {
        await this.store.clearGitToken();
      }
    }
    await this.persistNow();
    this.settingsNoticeError = false;
    this.settingsNotice = normalizedToken
      ? '已安全保存 Git 访问令牌（PAT）至设备密钥库。'
      : '已清除 Git 访问令牌（PAT）。';
    this.statusText = this.settingsNotice;
  }

  private resolveSettingsEndpoint(baseUrlText: string, protocolId: string, overrideText: string): string {
    const override = overrideText.trim();
    if (override) {
      return validateModelEndpoint(override, true);
    }
    const entered = baseUrlText.trim().replace(/\/+$/, '');
    if (!entered) { throw new Error('请输入模型服务地址（Base URL）'); }
    const base = entered.replace(/\/(?:chat\/completions|responses|messages)$/, '');
    const suffix = protocolId === 'anthropic-messages'
      ? '/messages'
      : (protocolId === 'responses' ? '/responses' : '/chat/completions');
    return validateModelEndpoint(base + suffix);
  }

  private clearMissingKeyFlag(endpoint: string): boolean {
    const normalized = endpoint.trim().replace(/\/+$/, '');
    let changed = false;
    if (this.hasSavedKey && this.baseUrl.trim().replace(/\/+$/, '') === normalized) {
      this.hasSavedKey = false;
      changed = true;
    }
    let profilesChanged = false;
    const nextProfiles = this.profiles.map((item: StoredModelProfile): StoredModelProfile => {
      if (item.hasSavedKey && item.baseUrl.trim().replace(/\/+$/, '') === normalized) {
        profilesChanged = true;
        return {
          id: item.id,
          name: item.name,
          enabled: item.enabled,
          baseUrl: item.baseUrl,
          model: item.model,
          visionModel: item.visionModel,
          hasSavedKey: false,
          provider: item.provider,
          protocol: item.protocol,
          endpointOverride: item.endpointOverride,
          sessionHeader: item.sessionHeader,
          reasoningEffort: item.reasoningEffort
        };
      }
      return item;
    });
    if (profilesChanged) {
      this.profiles = nextProfiles;
      changed = true;
    }
    return changed;
  }

  private async fetchCatalogForSettings(baseUrlText: string, protocolId: string, enteredKey: string, providerId: string = ''): Promise<string[]> {
    const endpoint = this.resolveSettingsEndpoint(baseUrlText, protocolId, '');
    const key = enteredKey.trim() || await this.store!.loadKey(endpoint);
    return fetchModelCatalog(endpoint, key, '', providerId);
  }

  private async saveProviderCatalog(providerKey: string, models: string[]): Promise<void> {
    const next: Record<string, string[]> = {};
    const keys = Object.keys(this.providerCatalogs);
    for (const k of keys) { next[k] = this.providerCatalogs[k]; }
    next[providerKey] = models.slice();
    this.providerCatalogs = next;
    await this.persistNow();
  }

  private async saveModelSettingsPayload(payload: SettingsModelSavePayload): Promise<void> {
    if (this.mode !== 'local' || !this.hydrated || this.isBusy || this.switching) {
      throw new Error('请先切换回本机工作台并等待当前任务结束。');
    }
    this.switching = true;
    try {
      const endpoint = this.resolveSettingsEndpoint(payload.baseUrl, payload.protocol, payload.endpointOverride);
      const name = payload.model.trim();
      if (!name) { throw new Error('请输入服务提供的模型 ID'); }
      const key = payload.apiKey.trim();
      const keep = key ? false : !!(await this.store!.loadKey(endpoint));
      if (key) { await this.store!.saveKey(endpoint, key); }
      this.hasSavedKey = key.length > 0 || keep;
      if (!this.hasSavedKey) {
        this.clearMissingKeyFlag(endpoint);
      }
      this.provider = payload.provider || 'openai-chat';
      this.protocol = payload.protocol || defaultProtocolForProvider(this.provider);
      this.endpointOverride = payload.endpointOverride.trim();
      this.sessionHeader = payload.sessionHeader.trim();
      this.reasoningEffort = normalizeReasoningEffort(payload.reasoningEffort);
      this.model = name;
      this.visionModel = payload.visionModel.trim();
      this.maxOutputTokens = payload.maxOutputTokens;
      this.baseUrl = endpoint;
      this.modelContextLimits = payload.modelContextLimits;
      this.modelReasoningEfforts = payload.modelReasoningEfforts;
      const profile: StoredModelProfile = {
        id: deriveProviderKey(this.provider, endpoint),
        name: payload.providerName?.trim() || undefined,
        enabled: payload.providerEnabled !== false,
        baseUrl: endpoint,
        model: name,
        hasSavedKey: this.hasSavedKey,
        provider: this.provider,
        protocol: this.protocol,
        endpointOverride: this.endpointOverride,
        sessionHeader: this.sessionHeader,
        reasoningEffort: this.reasoningEffort === 'auto' ? undefined : this.reasoningEffort
      };
      this.profiles = [profile].concat(this.profiles.filter((item: StoredModelProfile) =>
        item.baseUrl !== endpoint || item.model !== name));
      await this.persistNow();
      this.statusText = '已选择模型 ' + name;
    } finally {
      this.switching = false;
    }
  }

  private async saveJevSettingsPayload(payload: SettingsJevSavePayload): Promise<void> {
    if (!this.store || this.mode !== 'local' || !this.hydrated || this.switching || this.isBusy) {
      throw new Error('请先切换回本机工作台并等待当前任务结束。');
    }
    this.switching = true;
    try {
      const endpoint = validateJevEndpoint(payload.endpoint.trim());
      const model = payload.model.trim();
      if (!model) { throw new Error('请输入 Jev 模型 ID'); }
      const key = payload.apiKey.trim();
      const saved = key ? true : !!(await this.store.loadKey(endpoint, true));
      if (payload.enabled && !saved) { throw new Error('启用 Jev 编排需要填写此 Jev 服务的独立 API 密钥'); }
      if (key) { await this.store.saveKey(endpoint, key, true); }

      const fbEndpoint = payload.fallbackEndpoint.trim() ? validateJevEndpoint(payload.fallbackEndpoint.trim()) : DEFAULT_JEV_FALLBACK_ENDPOINT;
      const fbModel = payload.fallbackModel.trim() || DEFAULT_JEV_FALLBACK_MODEL;
      const fbKey = payload.fallbackApiKey.trim();
      const fbSaved = fbKey ? true : !!(await this.store.loadFallbackJevKey(fbEndpoint));
      if (fbKey) { await this.store.saveFallbackJevKey(fbEndpoint, fbKey); }

      this.jevHasSavedKey = saved;
      this.jevEndpoint = endpoint;
      this.jevModel = model;
      this.jevEnabled = payload.enabled;
      this.jevTimeoutMs = payload.timeoutMs;
      this.jevFallbackEnabled = payload.fallbackEnabled;
      this.jevFallbackEndpoint = fbEndpoint;
      this.jevFallbackModel = fbModel;
      this.jevFallbackHasSavedKey = fbSaved;
      await this.persistNow();
      this.statusText = this.jevEnabled ? '已启用 Jev 决策平面' : '已停用 Jev 决策平面';
    } finally {
      this.switching = false;
    }
  }

  private async savePersonalizationPayload(text: string): Promise<void> {
    this.instructions = text.slice(0, 8000);
    await this.persistNow();
    this.statusText = this.instructions.trim() ? '自定义指令已保存' : '已清空自定义指令';
  }

  private async forgetKey(): Promise<void> {
    if (!this.hasSavedKey || this.switching || this.isBusy) { return; }
    this.switching = true;
    try {
      await this.store!.saveKey(this.baseUrl, '');
      this.hasSavedKey = false;
      this.profiles = this.profiles.map((item: StoredModelProfile): StoredModelProfile => {
        return {
          id: item.id, name: item.name, enabled: item.enabled,
          baseUrl: item.baseUrl, model: item.model,
          visionModel: item.visionModel,
          hasSavedKey: item.baseUrl !== this.baseUrl && item.hasSavedKey,
          provider: item.provider, protocol: item.protocol,
          endpointOverride: item.endpointOverride, sessionHeader: item.sessionHeader,
          reasoningEffort: item.reasoningEffort
        };
      });
      await this.persistNow();
      this.settingsNotice = '已移除当前服务的密钥';
      this.settingsNoticeError = false;
    } catch (error) {
      this.settingsNotice = (error as Error).message;
      this.settingsNoticeError = true;
    } finally { this.switching = false; }
  }

  private async forgetJevKey(): Promise<void> {
    if (!this.store || !this.jevHasSavedKey || this.switching || this.isBusy) { return; }
    this.switching = true;
    try {
      await this.store.saveKey(this.jevEndpoint, '', true);
      this.jevHasSavedKey = false;
      this.jevEnabled = false;
      await this.persistNow();
      this.settingsNotice = '已移除 Jev 密钥并停用决策平面';
      this.settingsNoticeError = false;
    } catch (error) {
      this.settingsNotice = (error as Error).message;
      this.settingsNoticeError = true;
    } finally { this.switching = false; }
  }

  private async forgetFallbackJevKey(): Promise<void> {
    if (!this.store || !this.jevFallbackHasSavedKey || this.switching || this.isBusy) { return; }
    this.switching = true;
    try {
      await this.store.saveFallbackJevKey(this.jevFallbackEndpoint, '');
      this.jevFallbackHasSavedKey = false;
      await this.persistNow();
      this.settingsNotice = '已移除降级通道密钥';
      this.settingsNoticeError = false;
    } catch (error) {
      this.settingsNotice = (error as Error).message;
      this.settingsNoticeError = true;
    } finally { this.switching = false; }
  }

  private async deleteProfile(urlText: string, modelId: string): Promise<void> {
    if (this.switching || this.isBusy) { return; }
    this.profiles = this.profiles.filter((p: StoredModelProfile) => !(p.baseUrl === urlText && p.model === modelId));
    await this.persistNow();
    this.settingsNotice = '已删除模型配置 ' + modelId;
    this.settingsNoticeError = false;
  }

  private async archiveStaleRecords(): Promise<string> {
    if (this.mode !== 'local' || this.isBusy || this.switching) { return '当前不可归档'; }
    this.switching = true;
    try {
      const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
      const kept: StoredTask[] = [];
      const newlyArchived: ArchivedTask[] = [];
      for (const task of this.tasks) {
        const ts = task.updatedAtMs ?? task.createdAtMs ?? Date.now();
        if (ts < cutoff) {
          newlyArchived.push({ task: task, archivedAtMs: Date.now() });
        } else {
          kept.push(task);
        }
      }
      this.tasks = kept;
      this.archivedTasks = newlyArchived.concat(this.archivedTasks);
      const referenced = new Set<string>();
      const collectImages = (msgs: ChatMessage[], drafts?: ImageAttachment[]): void => {
        for (const m of msgs) {
          for (const img of m.images ?? []) { referenced.add(img.id); }
        }
        for (const img of drafts ?? []) { referenced.add(img.id); }
      };
      collectImages(this.messages, this.draftImages);
      for (const t of this.tasks) { collectImages(t.messages, t.draftImages); }
      for (const a of this.archivedTasks) { collectImages(a.task.messages, a.task.draftImages); }
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const cleaned = await cleanupOrphanImages(resolveDataRoot(context), referenced);
      await this.persistNow();
      await this.refreshStorageSummary();
      return '已归档 ' + newlyArchived.length + ' 条超过 14 天的旧会话，清理 ' +
        cleaned.removedOrphanImages + ' 个孤立图片（释放 ' + formatBytes(cleaned.freedBytes) + '）。';
    } finally {
      this.switching = false;
    }
  }

  private async switchDataRootToDocuments(): Promise<string> {
    if (this.isBusy || this.switching || this.mode !== 'local') {
      throw new Error('当前有任务正在执行，请等待完成后再切换数据目录。');
    }
    await this.persistNow();
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const result = await switchDataRootToPublicDocuments(context);
    this.dataRootStatus = result.status;
    await this.restoreLocalWorkbench();
    return result.reusedExisting
      ? '已切换到个人文档目录并复用已有数据：' + result.status.activePath
      : '已切换到个人文档目录（迁移 ' + result.copiedFiles + ' 个文件）：' + result.status.activePath;
  }

  private async switchDataRootToPicked(): Promise<string> {
    if (this.isBusy || this.switching || this.mode !== 'local') {
      throw new Error('当前有任务正在执行，请等待完成后再切换数据目录。');
    }
    await this.persistNow();
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const result = await switchDataRootToPickedFolder(context);
    if (!result) {
      return '';
    }
    this.dataRootStatus = result.status;
    await this.restoreLocalWorkbench();
    return result.reusedExisting
      ? '已切换到所选公共目录并复用已有数据：' + result.status.activePath
      : '已切换到所选公共目录（迁移 ' + result.copiedFiles + ' 个文件）：' + result.status.activePath;
  }

  private async reauthorizeDataRoot(): Promise<string> {
    if (this.isBusy || this.switching || this.mode !== 'local') {
      throw new Error('当前有任务正在执行，请等待完成后再重新授权。');
    }
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    this.dataRootStatus = await reauthorizeConfiguredDataRoot(context);
    await this.restoreLocalWorkbench();
    return '已重新授权个人公共目录：' + this.dataRootStatus.activePath;
  }

  private async resetDataRootToSandbox(): Promise<string> {
    if (this.isBusy || this.switching || this.mode !== 'local') {
      throw new Error('当前有任务正在执行，请等待完成后再切回应用沙箱。');
    }
    await this.persistNow();
    const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
    const result = await switchDataRootToSandbox(context);
    this.dataRootStatus = result.status;
    await this.restoreLocalWorkbench();
    return '已恢复使用应用沙箱目录（同步 ' + result.copiedFiles + ' 个文件）。';
  }

  private archiveProject(id: string): void {
    if (this.isBusy || this.switching || id === 'default' || id === '__projectless__') { return; }
    const target = this.projects.find((p: StoredProject) => p.id === id);
    if (!target) { return; }
    this.projects = this.projects.filter((p: StoredProject) => p.id !== id);
    const archived: ArchivedProject = {
      id: target.id,
      name: target.name,
      archivedAtMs: Date.now(),
      sourcePath: target.sourcePath,
      sourceUri: target.sourceUri
    };
    this.archivedProjects = [archived].concat(this.archivedProjects);
    this.archiveUndo = { kind: 'project', id: target.id, label: '已归档项目「' + target.name + '」' };
    if (this.projectId === id) {
      this.switchProject('default');
    } else {
      this.queueSave();
    }
  }

  private async restoreArchivedProject(id: string): Promise<void> {
    const target = this.archivedProjects.find((p: ArchivedProject) => p.id === id);
    if (!target) { return; }
    this.archivedProjects = this.archivedProjects.filter((p: ArchivedProject) => p.id !== id);
    if (!this.projects.some((p: StoredProject) => p.id === target.id)) {
      const restored: StoredProject = {
        id: target.id,
        name: target.name,
        sourcePath: target.sourcePath,
        sourceUri: target.sourceUri
      };
      this.projects = this.projects.concat([restored]);
    }
    this.archiveUndo = undefined;
    await this.persistNow();
  }

  private archiveTask(task: StoredTask): void {
    if (this.isBusy || this.switching) { return; }
    this.tasks = this.tasks.filter((item: StoredTask) => item.threadId !== task.threadId);
    const archived: ArchivedTask = { task: task, archivedAtMs: Date.now() };
    this.archivedTasks = [archived].concat(this.archivedTasks);
    this.archiveUndo = { kind: 'task', id: task.threadId, label: '已归档会话「' + task.title.slice(0, 18) + '」' };
    this.queueSave();
  }

  private async restoreArchivedTask(threadId: string): Promise<void> {
    const entry = this.archivedTasks.find((item: ArchivedTask) => item.task.threadId === threadId);
    if (!entry) { return; }
    this.archivedTasks = this.archivedTasks.filter((item: ArchivedTask) => item.task.threadId !== threadId);
    this.tasks = [entry.task].concat(this.tasks);
    this.archiveUndo = undefined;
    await this.persistNow();
  }

  private async viewArchivedTask(task: StoredTask): Promise<void> {
    if (this.isBusy || this.switching) { return; }
    await this.restoreArchivedTask(task.threadId);
    this.settingsOpen = false;
    await this.restoreTask(task);
  }

  private async undoLastArchive(): Promise<void> {
    if (!this.archiveUndo) { return; }
    const action = this.archiveUndo;
    this.archiveUndo = undefined;
    if (action.kind === 'project') {
      await this.restoreArchivedProject(action.id);
    } else {
      await this.restoreArchivedTask(action.id);
    }
  }

  private startRenameProject(project: StoredProject): void {
    this.renamingProjectId = project.id;
    this.renamingProjectDraft = project.name;
  }

  private commitRenameProject(): void {
    const name = this.renamingProjectDraft.trim().slice(0, 80);
    const id = this.renamingProjectId;
    this.renamingProjectId = '';
    if (!name || !id) { return; }
    this.projects = this.projects.map((p: StoredProject): StoredProject =>
      p.id === id ? { id: p.id, name: name, sourcePath: p.sourcePath, sourceUri: p.sourceUri } : p);
    if (this.projectId === id) { this.workspaceRoot = name; }
    this.queueSave();
  }

  private sortedProjectTasks(projId: string): StoredTask[] {
    return this.tasks
      .filter((item: StoredTask) => this.mode !== 'local' || (item.projectId ?? 'default') === projId)
      .slice()
      .sort((a: StoredTask, b: StoredTask) =>
        ((b.updatedAtMs ?? b.createdAtMs ?? 0) - (a.updatedAtMs ?? a.createdAtMs ?? 0))
        || ((b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)));
  }

  private visibleSidebarProjects(): StoredProject[] {
    if (this.mode === 'local') { return this.projects; }
    const single: StoredProject = { id: 'default', name: this.workspaceRoot };
    return [single];
  }

  private composerModelSelectOptions(): SelectOption[] {
    const first: SelectOption = { value: '全局默认（' + (this.model || '未配置') + '）' };
    const rest: SelectOption[] = this.availableComposerModels().map((id: string): SelectOption => {
      return { value: this.formatComposerModelLabel(id) };
    });
    return [first].concat(rest);
  }

  private composerReasoningSelectOptions(): SelectOption[] {
    return REASONING_EFFORT_OPTIONS.map((item): SelectOption => {
      return { value: item.label + ' · ' + item.description };
    });
  }

  private attentionBadgeText(task: StoredTask): string {
    if (task.attentionState === 'approval') { return '需授权'; }
    if (task.attentionState === 'running') { return '执行中'; }
    if (task.attentionState === 'unseen') { return '未查看'; }
    return '';
  }

  @Builder
  private sidebar() {
    Column() {
      Row({ space: 10 }) {
        Text('dda').fontSize(15).fontWeight(FontWeight.Bold).fontColor(Color.White)
          .textAlign(TextAlign.Center).width(34).height(34).borderRadius(7).backgroundColor('#16191E');
        if (this.availableWidth > 760) {
          Column({ space: 2 }) {
            Text('dda').fontSize(16).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
            Text(this.modeLabel()).fontSize(13).fontColor($r('app.color.wb_muted'));
          }.alignItems(HorizontalAlign.Start);
        }
      }.width('100%').height(44).padding({ left: this.availableWidth <= 760 ? 0 : 6 })
        .justifyContent(this.availableWidth <= 760 ? FlexAlign.Center : FlexAlign.Start);

      Button({ type: ButtonType.Normal }) {
        Row({ space: 8 }) {
          this.icon('plus', 17, Color.White);
          if (this.availableWidth > 760) {
            Text('新建任务').fontColor(Color.White).fontWeight(FontWeight.Medium).fontSize(16);
          }
        }
      }.width(this.availableWidth <= 760 ? 42 : '100%').height(42)
        .padding(0).borderRadius(6).backgroundColor($r('app.color.wb_blue'))
        .margin({ top: 16, bottom: 6 }).accessibilityText('新建任务')
        .enabled(!this.switching && !this.isBusy && this.connectionState === ConnectionState.Connected)
        .onClick(() => this.newTask());

      if (this.mode === 'local' && this.availableWidth > 760) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 6 }) {
            this.icon('bot', 14, $r('app.color.wb_secondary'));
            Text('通用对话').fontColor($r('app.color.wb_text')).fontSize(14).fontWeight(FontWeight.Medium);
          }
        }.width('100%').height(36).padding(0).borderRadius(6)
          .backgroundColor($r('app.color.wb_canvas'))
          .border({ width: 1, color: $r('app.color.wb_border') })
          .margin({ bottom: 10 }).accessibilityText('新建通用对话')
          .enabled(!this.switching && !this.isBusy && this.connectionState === ConnectionState.Connected)
          .onClick(() => { this.startGeneralChat(); });
      }

      if (this.availableWidth > 760) {
        Row({ space: 6 }) {
          Row({ space: 4 }) {
            Text('项目').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_muted'));
            this.icon(this.projectExpanded ? 'chevron-down' : 'chevron-right', 13, $r('app.color.wb_muted'));
          }.layoutWeight(1).onClick(() => { this.projectExpanded = !this.projectExpanded; });
          if (this.mode === 'local') {
            Button({ type: ButtonType.Normal }) {
              this.icon('plus', 14, $r('app.color.wb_secondary'));
            }.width(28).height(28).padding(0).borderRadius(5).backgroundColor(Color.Transparent)
              .enabled(!this.isBusy && !this.switching)
              .accessibilityText('新建项目').onClick(() => { this.openNewProjectSheet(); });
          }
        }.height(36).width('100%').padding({ left: 6, right: 2 });

        Scroll() {
          Column({ space: 6 }) {
            if (this.projectExpanded) {
              ForEach(this.visibleSidebarProjects(),
                (proj: StoredProject) => {
                  Column({ space: 2 }) {
                    if (this.renamingProjectId === proj.id) {
                      Row({ space: 4 }) {
                        TextInput({ text: this.renamingProjectDraft }).height(34).layoutWeight(1).fontSize(14)
                          .onChange((val: string) => { this.renamingProjectDraft = val; })
                          .onSubmit(() => this.commitRenameProject());
                        Button('✓', { type: ButtonType.Normal }).width(32).height(32).fontSize(14)
                          .fontColor(Color.White).backgroundColor($r('app.color.wb_blue')).borderRadius(4)
                          .onClick(() => this.commitRenameProject());
                      }.width('100%').padding({ left: 4, right: 4 });
                    } else {
                      Row({ space: 5 }) {
                        this.icon('folder', 15, proj.id === this.projectId ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'));
                        Text(proj.name).fontSize(15).fontWeight(FontWeight.Medium)
                          .fontColor(proj.id === this.projectId ? $r('app.color.wb_accent_text') : $r('app.color.wb_text'))
                          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1)
                          .onClick(() => {
                            if (this.mode === 'local' && proj.id !== this.projectId) {
                              this.switchProject(proj.id);
                            } else {
                              this.openPanel('项目文件');
                            }
                          });
                        if (this.mode === 'local') {
                          Button('改', { type: ButtonType.Normal }).height(26).fontSize(12).padding({ left: 5, right: 5 })
                            .fontColor($r('app.color.wb_muted')).backgroundColor(Color.Transparent)
                            .onClick(() => this.startRenameProject(proj));
                          if (proj.id !== 'default') {
                            Button('档', { type: ButtonType.Normal }).height(26).fontSize(12).padding({ left: 5, right: 5 })
                              .fontColor($r('app.color.wb_muted')).backgroundColor(Color.Transparent)
                              .enabled(!this.isBusy).onClick(() => this.archiveProject(proj.id));
                          }
                        }
                      }.width('100%').height(38).padding({ left: 6, right: 2 }).borderRadius(6)
                        .backgroundColor(proj.id === this.projectId ? $r('app.color.wb_selected') : Color.Transparent);
                    }
                    if (proj.id === this.projectId && (this.messages.length || this.composer.length || this.draftImages.length)) {
                      this.activeTaskRow(true);
                    }
                    ForEach(this.sortedProjectTasks(proj.id), (task: StoredTask) => {
                      Row({ space: 2 }) {
                        Column() {
                          this.taskRow(normalizeDisplayTaskTitle(task.title), false, this.attentionBadgeText(task),
                            () => this.restoreTask(task), formatRelativeThreadTime(task.updatedAtMs ?? task.createdAtMs));
                        }.layoutWeight(1);
                        if (this.mode === 'local') {
                          Button('×', { type: ButtonType.Normal }).width(26).height(30).padding(0).fontSize(14)
                            .fontColor($r('app.color.wb_muted')).backgroundColor(Color.Transparent)
                            .accessibilityText('归档会话').enabled(!this.isBusy)
                            .onClick(() => this.archiveTask(task));
                        }
                      }.width('100%');
                    }, (task: StoredTask) => task.threadId + '|' + task.title + '|' + this.attentionBadgeText(task) + '|' + String(task.updatedAtMs ?? task.createdAtMs ?? 0));
                  }.width('100%');
                }, (proj: StoredProject) => proj.id + '-' + proj.name);

              if (this.mode === 'local' && (this.projectId === '__projectless__' ||
                this.sortedProjectTasks('__projectless__').length > 0)) {
                Column({ space: 2 }) {
                  Row({ space: 4 }) {
                    Text('未绑定项目').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_muted'))
                      .layoutWeight(1);
                    Button({ type: ButtonType.Normal }) {
                      this.icon('plus', 12, $r('app.color.wb_muted'));
                    }.width(24).height(24).padding(0).backgroundColor(Color.Transparent)
                      .enabled(!this.isBusy && !this.switching)
                      .accessibilityText('新建未绑定项目通用对话')
                      .onClick(() => { this.startGeneralChat(); });
                  }.width('100%').padding({ left: 8, right: 2, top: 6 });
                  if (this.projectId === '__projectless__' && (this.messages.length || this.composer.length)) {
                    this.activeTaskRow(false);
                  }
                  ForEach(this.sortedProjectTasks('__projectless__'), (task: StoredTask) => {
                    this.taskRow(normalizeDisplayTaskTitle(task.title), false, this.attentionBadgeText(task), () => this.restoreTask(task),
                      formatRelativeThreadTime(task.updatedAtMs ?? task.createdAtMs));
                  }, (task: StoredTask) => 'unbound-' + task.threadId + '|' + task.title + '|' + this.attentionBadgeText(task) + '|' + String(task.updatedAtMs ?? task.createdAtMs ?? 0));
                }.width('100%');
              }

              if (!this.messages.length && !this.composer.length && !this.tasks.length) {
                Text('暂无会话').width('100%').padding({ left: 26, top: 6 }).fontSize(14).fontColor($r('app.color.wb_muted'));
              }
            }
          }.width('100%');
        }.layoutWeight(1).width('100%').align(Alignment.TopStart);
      } else {
        this.iconButton('folder', '项目与历史任务', () => this.openPanel('历史任务'));
        Blank();
      }

      if (this.availableWidth > 760 && this.archiveUndo) {
        Row({ space: 6 }) {
          Text(this.archiveUndo.label).fontSize(13).fontColor($r('app.color.wb_text'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          Button('撤销归档', { type: ButtonType.Normal }).height(28).fontSize(12).borderRadius(4)
            .padding({ left: 6, right: 6 }).fontColor($r('app.color.wb_accent_text'))
            .backgroundColor($r('app.color.wb_selected'))
            .onClick(() => { this.undoLastArchive(); });
        }.width('100%').padding(6).margin({ bottom: 6 }).borderRadius(6)
          .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border') });
      }

      Divider().color($r('app.color.wb_soft_border'));
      if (this.mode === 'local' && this.availableWidth > 760) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            this.icon('clock', 16, this.panel === '定时任务' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'));
            Text('定时任务').fontSize(15).fontColor(this.panel === '定时任务' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'));
          }.width('100%').justifyContent(FlexAlign.Start);
        }.width('100%').height(38).padding({ left: 8 }).margin({ top: 4 }).borderRadius(6)
          .backgroundColor(this.panel === '定时任务' ? $r('app.color.wb_selected') : Color.Transparent)
          .accessibilityText('定时任务')
          .onClick(() => { this.loadAuxStores().catch(() => {}); this.openPanel('定时任务'); });
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            this.icon('bot', 16, this.panel === '超级智能体' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'));
            Text('超级智能体').fontSize(15).fontColor(this.panel === '超级智能体' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'));
          }.width('100%').justifyContent(FlexAlign.Start);
        }.width('100%').height(38).padding({ left: 8 }).margin({ top: 2 }).borderRadius(6)
          .backgroundColor(this.panel === '超级智能体' ? $r('app.color.wb_selected') : Color.Transparent)
          .accessibilityText('超级智能体')
          .onClick(() => { this.loadAuxStores().catch(() => {}); this.openPanel('超级智能体'); });
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            this.icon('user', 16, this.panel === '智能体群聊' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'));
            Text('智能体群聊').fontSize(15).fontColor(this.panel === '智能体群聊' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'));
          }.width('100%').justifyContent(FlexAlign.Start);
        }.width('100%').height(38).padding({ left: 8 }).margin({ top: 2 }).borderRadius(6)
          .backgroundColor(this.panel === '智能体群聊' ? $r('app.color.wb_selected') : Color.Transparent)
          .accessibilityText('智能体群聊')
          .onClick(() => { this.loadAuxStores().catch(() => {}); this.openPanel('智能体群聊'); });
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            this.icon('pulse', 16, $r('app.color.wb_secondary'));
            Text('问题定位').fontSize(15).fontColor($r('app.color.wb_secondary'));
          }.width('100%').justifyContent(FlexAlign.Start);
        }.width('100%').height(38).padding({ left: 8 }).margin({ top: 2 })
          .backgroundColor(Color.Transparent).accessibilityText('任务问题定位')
          .onClick(() => this.openDiagnosisSheet(this.session?.currentThread() ?? ''));
      }
      Row({ space: 6 }) {
        Button({ type: ButtonType.Normal }) {
          Row({ space: 8 }) {
            this.icon('settings', 17, $r('app.color.wb_secondary'));
            if (this.availableWidth > 760) {
              Text('设置').fontSize(15).fontColor($r('app.color.wb_secondary'));
            }
          }.width('100%').justifyContent(this.availableWidth <= 760 ? FlexAlign.Center : FlexAlign.Start);
        }.layoutWeight(1).height(42).padding({ left: this.availableWidth <= 760 ? 0 : 8 })
          .backgroundColor(Color.Transparent).accessibilityText('设置')
          .onClick(() => this.showSettings('model'));
        if (this.availableWidth > 760) {
          Text('v1.0.0').fontSize(12).fontColor($r('app.color.wb_muted')).padding({ right: 6 });
        }
      }.width('100%').margin({ top: 6 });
    }.height('100%').width(this.availableWidth <= 760 ? 64 : this.availableWidth <= 1120 ? 236 : 268)
      .padding({ left: this.availableWidth <= 760 ? 8 : 10, right: this.availableWidth <= 760 ? 8 : 10,
        top: this.availableWidth <= 760 ? 12 : 14, bottom: 10 })
      .backgroundColor($r('app.color.wb_surface')).border({ width: { right: 1 }, color: $r('app.color.wb_border') });
  }

  @Builder
  private activeTaskRow(showApproval: boolean) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 4 }) {
        Text(this.currentTitle).layoutWeight(1).fontSize(14).fontColor($r('app.color.wb_text')).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if ((showApproval && this.hasApproval) || this.isBusy) {
          Text(showApproval && this.hasApproval ? '需授权' : '执行中')
            .fontSize(12).padding({ left: 4, right: 4, top: 1, bottom: 1 }).borderRadius(4)
            .fontColor(showApproval && this.hasApproval ? $r('app.color.wb_amber') : $r('app.color.wb_accent_text'))
            .backgroundColor(showApproval && this.hasApproval ? $r('app.color.wb_warning_bg') : $r('app.color.wb_selected'));
        }
      }.width('100%');
    }.width('100%').height(38).padding({ left: 22, right: 6 }).borderRadius(6)
      .backgroundColor($r('app.color.wb_hover'))
      .enabled(true).onClick(() => this.openPanel('任务对话'));
  }

  @Builder
  private taskRow(title: string, active: boolean, badge: string, action: () => void, timeLabel: string = '') {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 4 }) {
        Text(title).layoutWeight(1).fontSize(14).fontColor($r('app.color.wb_text')).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (timeLabel && !badge) {
          Text(timeLabel).fontSize(12).fontColor($r('app.color.wb_muted'));
        }
        if (badge) {
          Text(badge).fontSize(12).padding({ left: 4, right: 4, top: 1, bottom: 1 }).borderRadius(4)
            .fontColor(badge === '需授权' ? $r('app.color.wb_amber') : $r('app.color.wb_accent_text'))
            .backgroundColor(badge === '需授权' ? $r('app.color.wb_warning_bg') : $r('app.color.wb_selected'));
        }
      }.width('100%');
    }.width('100%').height(38).padding({ left: 22, right: 6 }).borderRadius(6)
      .backgroundColor(active ? $r('app.color.wb_hover') : Color.Transparent)
      .enabled(!this.switching).onClick(action);
  }

  @Builder
  private topbar() {
    Row({ space: 6 }) {
      if (this.compactLayout) {
        if (this.panel === '任务对话') {
          this.iconButton('history', '历史任务', () => this.openPanel('历史任务'));
        } else {
          this.iconButton('chevron-left', '返回任务对话', () => this.openPanel('任务对话'));
        }
      }
      Column({ space: 2 }) {
        Text(this.compactLayout && this.panel !== '任务对话' ? this.panel : this.currentTitle)
          .fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'))
          .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        if (!this.compactLayout || !this.shortViewport) {
          Text(this.compactLayout && this.mode === 'local' ? this.projectTitle(this.projectId) : '当前工作区  ' + this.workspaceRoot)
            .fontSize(13).fontColor($r('app.color.wb_muted')).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1);
      if (this.compactLayout) {
        this.iconButton('plus', '新建任务', () => { this.newTask(); },
          !this.switching && !this.isBusy && this.connectionState === ConnectionState.Connected);
      } else if (this.availableWidth > 760) {
        this.iconButton('search', '搜索历史任务', () => {
          if (this.panel === '历史任务') {
            this.getUIContext().getFocusController().requestFocus('task-search');
          } else {
            this.focusSearchOnAppear = true;
            this.openPanel('历史任务');
          }
        });
      }
      this.iconButton('panel', this.contextOpen ? '收起功能区' : '展开功能区', () => {
        if (this.compactLayout) { this.getUIContext().getFocusController().clearFocus(); }
        this.contextOpen = !this.contextOpen;
      });
    }.width('100%').height(this.compactLayout ? (this.shortViewport ? 44 : 56) : 66)
      .padding({ left: this.availableWidth <= 760 ? 10 : 18, right: 10 })
      .backgroundColor($r('app.color.wb_surface')).border({ width: { bottom: 1 }, color: $r('app.color.wb_border') });
  }

  private connectionLabel(): string {
    switch (this.connectionState) {
      case ConnectionState.Connected: return this.mode === 'local' ? '鸿蒙本机运行时已就绪' : this.mode === 'demo' ? '演示模式已连接' : 'App Server 已连接';
      case ConnectionState.Connecting: return '正在连接';
      case ConnectionState.Error: return '连接失败';
      default: return '未连接';
    }
  }

  @Builder
  private statusStrip() {
    if (this.compactLayout) {
      Scroll() {
        this.statusItems();
      }.width('100%').scrollable(ScrollDirection.Horizontal).align(Alignment.Start)
        .backgroundColor($r('app.color.wb_surface'));
    } else {
      this.statusItems();
    }
  }

  @Builder
  private statusItems() {
    Row({ space: 8 }) {
      Circle().width(8).height(8).fill(this.connectionState === ConnectionState.Connected ? $r('app.color.wb_green') :
        this.connectionState === ConnectionState.Error ? $r('app.color.wb_red') : $r('app.color.wb_amber'));
      Text(this.connectionLabel()).fontSize(13).fontColor($r('app.color.wb_secondary'));
      if (this.hasApproval) {
        Button('查看待审批操作', { type: ButtonType.Normal }).height(30).fontSize(13).borderRadius(6)
          .backgroundColor($r('app.color.wb_warning_bg')).fontColor($r('app.color.wb_amber'))
          .onClick(() => { this.openPanel('任务对话'); this.scheduleScrollToBottom(true); });
      } else if (this.hasClarification) {
        Button('回答澄清问题', { type: ButtonType.Normal }).height(30).fontSize(13).borderRadius(6)
          .backgroundColor($r('app.color.wb_warning_bg')).fontColor($r('app.color.wb_amber'))
          .onClick(() => { this.openPanel('任务对话'); this.scheduleScrollToBottom(true); });
      } else if (this.compactLayout && !this.backgroundAttention && !this.focusedRunId) {
        Text(this.statusText).fontSize(13).fontColor($r('app.color.wb_secondary')).maxLines(1);
      } else if (this.availableWidth > 760 && !this.compactLayout) {
        Divider().vertical(true).height(14).color($r('app.color.wb_border')).margin({ left: 4, right: 4 });
        this.icon('shield', 14, $r('app.color.wb_secondary'));
        Text(this.statusText).fontSize(13).fontColor($r('app.color.wb_secondary')).maxLines(1)
          .textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
      }
      if (this.backgroundAttention) {
        Button(this.backgroundAttention.badge + ' · ' + this.backgroundAttention.title.slice(0, 14),
          { type: ButtonType.Normal }).height(30).fontSize(12).borderRadius(6)
          .padding({ left: 8, right: 8 })
          .backgroundColor($r('app.color.wb_warning_bg')).fontColor($r('app.color.wb_amber'))
          .onClick(() => {
            const tid = this.backgroundAttention?.threadId ?? '';
            this.backgroundAttention = undefined;
            const target = this.tasks.find((t: StoredTask) => t.threadId === tid);
            if (target) { this.restoreTask(target); }
          });
      }
      if (this.focusedRunId) {
        Button('清除运行筛选', { type: ButtonType.Normal }).height(28).fontSize(12).borderRadius(5)
          .padding({ left: 8, right: 8 }).fontColor($r('app.color.wb_accent_text'))
          .backgroundColor($r('app.color.wb_selected'))
          .onClick(() => { this.focusedRunId = ''; });
      }
    }.width(this.compactLayout ? 'auto' : '100%').height(this.compactLayout ? 36 : 42)
      .padding({ left: this.availableWidth <= 760 ? 10 : 18, right: 10 })
      .backgroundColor($r('app.color.wb_surface')).border({ width: { bottom: 1 }, color: $r('app.color.wb_border') });
  }

  @Builder
  private navItem(label: string, hint: string, icon: string) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        this.icon(icon, 16, this.panel === label ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'));
        Column({ space: 2 }) {
          Text(label).fontSize(15).fontWeight(FontWeight.Medium)
            .fontColor(this.panel === label ? $r('app.color.wb_accent_text') : $r('app.color.wb_text'));
          Text(hint).fontSize(13).fontColor($r('app.color.wb_secondary'));
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
      }.width('100%').alignItems(VerticalAlign.Top);
    }.layoutWeight(1).constraintSize({ minHeight: 46 }).padding(8).borderRadius(6)
      .backgroundColor(this.panel === label ? $r('app.color.wb_selected') : Color.Transparent)
      .onClick(() => this.openPanel(label));
  }

  @Builder
  private navPair(a: string, ah: string, ai: string, b: string, bh: string, bi: string) {
    Row({ space: 4 }) {
      this.navItem(a, ah, ai);
      this.navItem(b, bh, bi);
    }.width('100%');
  }

  @Builder
  private navigationLinks() {
    Column({ space: 4 }) {
      if (this.compactLayout) {
        Flex({ wrap: FlexWrap.Wrap }) {
          if (this.mode === 'local') {
            this.smallAction('切换项目', () => {
              this.contextOpen = false;
              this.projectPickerMode = 'switch';
              this.projectPickerOpen = true;
            }, !this.isBusy && this.hydrated);
            this.smallAction('通用对话', () => {
              this.contextOpen = false;
              this.startGeneralChat();
            }, !this.isBusy && this.hydrated && this.connectionState === ConnectionState.Connected);
          }
          this.smallAction('设置', () => { this.contextOpen = false; this.showSettings('model'); });
        }.width('100%');
      }
      this.navPair('任务对话', '提需求、看回答', 'dashboard', '定时任务', '自动周期执行', 'clock');
      this.navPair('超级智能体', '并发 Router/Worker', 'bot', '智能体群聊', '多 Bot 协作与共享空间', 'user');
      this.navPair('历史任务', '查找过去的任务', 'history', '项目文件', '浏览文件内容', 'tree');
      this.navPair('技能与记忆', '专家团、记忆治理', 'file', '操作权限', '授权、连接与审批', 'shield');
      this.navPair('设置与排查', '配置连接、查故障', 'pulse', '已归档', '恢复旧任务与项目', 'folder');
    }.padding({ left: 12, right: 12, bottom: 10 }).width('100%');
    Divider().color($r('app.color.wb_border'));
  }

  @Builder
  private contextPanel() {
    Column() {
      Row() {
        Text('功能导航').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_muted')).layoutWeight(1);
        if (this.availableWidth <= 1120) {
          this.iconButton('close', '关闭任务上下文', () => { this.contextOpen = false; });
        }
      }.width('100%').padding({ left: 12, right: 12, top: 10, bottom: 4 });
      if (!this.compactLayout) { this.navigationLinks(); }
      Scroll() {
        Column() {
          if (this.compactLayout) {
            this.navigationLinks();
            if (this.mode === 'local') { this.buildSessionMetricsBar(); }
          }
          this.taskContext();
        }.width('100%');
      }.layoutWeight(1).width('100%').align(Alignment.TopStart);
    }.width(this.availableWidth > 1120 ? 400 : Math.min(380, this.availableWidth * 0.92))
      .height('100%').backgroundColor($r('app.color.wb_surface'))
      .border({ width: { left: 1 }, color: $r('app.color.wb_border') });
  }

  @Builder
  private disclosureHeader(title: string, detail: string, open: boolean, toggle: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Text(title).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          Text(detail).fontSize(13).fontColor($r('app.color.wb_secondary')).maxLines(1)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        this.icon(open ? 'chevron-down' : 'chevron-right', 15, $r('app.color.wb_muted'));
      }.width('100%');
    }.width('100%').padding(10).borderRadius(7).backgroundColor($r('app.color.wb_canvas'))
      .border({ width: 1, color: $r('app.color.wb_border') }).onClick(toggle);
  }

  @Builder
  private taskContext() {
    Column({ space: 10 }) {
      Text('任务 Agent').fontSize(18).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
      Text('先看下一步，需要时再展开工具。').fontSize(14).fontColor($r('app.color.wb_secondary'));
      Divider().color($r('app.color.wb_border')).margin({ top: 2, bottom: 4 });

      if (this.hasApproval && this.panel !== '任务对话') {
        Text('需要你确认的操作').fontSize(16).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_amber'));
        this.buildApprovalCard();
      }

      Text('现在需要做什么').fontSize(17).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
      Column({ space: 6 }) {
        Text(this.hasApproval ? '等待你确认受控操作' : this.isBusy ? '任务执行中' :
          this.messages.length ? this.currentTitle : '还没有开始任务')
          .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        Text(this.hasApproval ? this.approval.reason : this.isBusy ? '进展会自动更新。' :
          this.messages.length ? '可以查看已有回答、导出会话，或在下方继续追问。' :
          '在中间下方输入要完成的事情，例如“总结这个项目的功能”，然后发送。')
          .fontSize(14).lineHeight(23).fontColor($r('app.color.wb_secondary'));
      }.alignItems(HorizontalAlign.Start).width('100%').padding(12).borderRadius(6)
        .backgroundColor($r('app.color.wb_user_bg')).border({ width: { left: 3 }, color: $r('app.color.wb_blue') });

      if (!this.isBusy) {
        this.actionRow(this.messages.length ? '继续当前对话' : '输入任务需求', '告诉 Agent 你想得到什么结果', () => {
          this.openPanel('任务对话');
          this.getUIContext().getFocusController().requestFocus('task-input');
        });
        if (this.mode === 'local' && this.messages.length > 0) {
          this.actionRow('定位当前任务问题', '离线脱敏预检或启动只读问题定位子 Agent', () => {
            this.openDiagnosisSheet(this.session?.currentThread() ?? '');
          });
        }
      }
      if (this.mode === 'local' && this.messages.length > 0) {
        Row({ space: 6 }) {
          this.smallAction('导出会话', () => { this.exportContent(true); });
          this.smallAction('设置用量上限', () => { this.budgetSheetOpen = true; });
        }
      } else if (this.mode === 'local') {
        this.smallAction('设置任务用量上限', () => { this.budgetSheetOpen = true; });
      }
      if (this.taskBudget.maxTokens || this.taskBudget.maxToolRounds || this.taskBudget.maxCost) {
        Text('当前上限：' +
          (this.taskBudget.maxToolRounds ? this.taskBudget.maxToolRounds + ' 轮 ' : '') +
          (this.taskBudget.maxTokens ? formatTokenCount(this.taskBudget.maxTokens) + ' tok ' : '') +
          (this.taskBudget.maxCost ? '$' + this.taskBudget.maxCost : ''))
          .fontSize(13).fontColor($r('app.color.wb_muted'));
      }

      Divider().color($r('app.color.wb_soft_border')).margin({ top: 4 });
      Text('需要时使用').fontSize(16).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));

      this.disclosureHeader('查看项目文件', this.workspaceRoot + ' · ' + this.workspaceEntries.length + ' 项',
        this.disclosureWorkspace, () => { this.disclosureWorkspace = !this.disclosureWorkspace; });
      if (this.disclosureWorkspace) {
        Column({ space: 6 }) {
          Text('当前路径：' + this.workspacePath).fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_muted'));
          this.smallAction('打开项目文件页', () => this.openPanel('项目文件'));
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 8, bottom: 4 });
      }

      this.disclosureHeader('让 Agent 记住有用记忆',
        this.experiences.filter((e: StoredExperience) => e.status === 'ACTIVE').length + ' 条已生效经验 · ' + this.localSkills.length + ' 个导入技能',
        this.disclosureMemory, () => { this.disclosureMemory = !this.disclosureMemory; });
      if (this.disclosureMemory) {
        Column({ space: 6 }) {
          Text(this.instructions.trim() ? '已配置自定义指令（' + this.instructions.length + ' 字符）' : '尚未配置自定义指令')
            .fontSize(13).fontColor($r('app.color.wb_secondary'));
          Row({ space: 6 }) {
            this.smallAction('管理技能与记忆', () => this.openPanel('技能与记忆'));
            this.smallAction('个性化指令', () => this.showSettings('personalization'));
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 8, bottom: 4 });
      }

      this.disclosureHeader('Agent 能做什么',
        (this.accessMode === ACCESS_MODE_FULL_ACCESS ? '允许完全访问' : '逐项确认') + ' · ' + this.alwaysAllowRules.length + ' 条始终允许',
        this.disclosurePermissions, () => { this.disclosurePermissions = !this.disclosurePermissions; });
      if (this.disclosurePermissions) {
        Column({ space: 6 }) {
          Text('网络范围：' + this.currentNetworkSummaryLabel()).fontSize(13).fontColor($r('app.color.wb_secondary'));
          Row({ space: 6 }) {
            this.smallAction('权限与审批页', () => this.openPanel('操作权限'));
            this.smallAction('切换访问权限', () => { this.accessSheetOpen = true; });
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 8, bottom: 4 });
      }

      this.disclosureHeader('遇到问题 / 查看执行细节',
        this.executionRecords.length + ' 条执行记录 · ' + this.routingDecisions.length + ' 条路由决策',
        this.disclosureTroubleshooting, () => { this.disclosureTroubleshooting = !this.disclosureTroubleshooting; });
      if (this.disclosureTroubleshooting) {
        Column({ space: 6 }) {
          Row({ space: 6 }) {
            this.smallAction('设置与排查', () => this.openPanel('设置与排查'));
            this.smallAction('模型与路由', () => this.showSettings('routing'));
          }
        }.width('100%').alignItems(HorizontalAlign.Start).padding({ left: 8, bottom: 4 });
      }
    }.padding(14).width('100%').alignItems(HorizontalAlign.Start);
  }

  private currentNetworkSummaryLabel(): string {
    const parsed = parseNetworkTargetsText(this.networkTargetsText);
    return networkAccessSummary(this.networkTargetsText, parsed.targets, parsed.error).label;
  }

  @Builder
  private actionRow(title: string, detail: string, action: () => void) {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 8 }) {
        Column({ space: 3 }) {
          Text(title).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          Text(detail).fontSize(14).fontColor($r('app.color.wb_secondary')).maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }.layoutWeight(1).alignItems(HorizontalAlign.Start);
        this.icon('chevron-right', 16, $r('app.color.wb_muted'));
      }.width('100%');
    }.width('100%').padding(12).borderRadius(7).backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border') }).onClick(action);
  }

  @Builder
  private pageHeading(label: string, title: string) {
    Text(label).fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_muted'));
    Text(title).fontSize(24).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
  }

  @Builder
  private pageNotice(detail: string) {
    Text(detail).width('100%').padding(12).fontSize(15).fontColor($r('app.color.wb_secondary'))
      .backgroundColor($r('app.color.wb_surface')).borderRadius(6)
      .border({ width: 1, color: $r('app.color.wb_soft_border') });
  }

  private matchesTask(title: string): boolean {
    return title.toLowerCase().includes(this.taskFilter.trim().toLowerCase());
  }

  private filteredTasksForHistory(): StoredTask[] {
    return this.tasks
      .filter((item: StoredTask) => this.matchesTask(item.title))
      .slice()
      .sort((a: StoredTask, b: StoredTask) =>
        ((b.updatedAtMs ?? b.createdAtMs ?? 0) - (a.updatedAtMs ?? a.createdAtMs ?? 0))
        || ((b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)));
  }

  @Builder
  private secondaryPage() {
    if (this.panel === '项目文件') {
      this.buildWorkspacePanel();
    } else if (this.panel === '定时任务') {
      SchedulesPanel({
        schedules: this.schedules,
        projects: this.projects,
        currentProjectId: this.projectId,
        notice: this.scheduleNotice,
        onCreate: async (input: ScheduleCreateInput) => {
          if (!this.scheduleStore) { return; }
          await this.scheduleStore.create(input);
          this.schedules = await this.scheduleStore.list();
          this.scheduleNotice = '已创建定时任务：' + input.name;
        },
        onUpdate: async (id: string, input: ScheduleCreateInput) => {
          if (!this.scheduleStore) { return; }
          await this.scheduleStore.update(id, {
            name: input.name,
            description: input.description,
            prompt: input.prompt,
            enabled: input.enabled,
            schedule: input.schedule,
            projectId: input.projectId,
            threadMode: input.threadMode,
            catchUpPolicy: input.catchUpPolicy
          });
          this.schedules = await this.scheduleStore.list();
          this.scheduleNotice = '已更新定时任务：' + input.name;
        },
        onToggleEnabled: async (id: string, enabled: boolean) => {
          if (!this.scheduleStore) { return; }
          await this.scheduleStore.update(id, { enabled: enabled });
          this.schedules = await this.scheduleStore.list();
        },
        onDelete: async (id: string) => {
          if (!this.scheduleStore) { return; }
          await this.scheduleStore.remove(id);
          this.schedules = await this.scheduleStore.list();
          this.scheduleNotice = '已删除定时任务';
        },
        onRunNow: async (rec: ScheduleRecord) => {
          await this.dispatchScheduleRecord(rec);
        },
        onOpenThread: (tid: string) => {
          if (tid === this.session?.currentThread()) {
            this.openPanel('任务对话');
            return;
          }
          const found = this.tasks.find((t: StoredTask) => t.threadId === tid);
          if (found) { this.restoreTask(found); }
        }
      });
    } else if (this.panel === '超级智能体') {
      SuperagentPanel({
        config: this.superagentConfig,
        tickets: this.superagentTickets,
        threads: this.superagentThreads,
        decisions: this.superagentDecisions,
        watchdogEvents: this.superagentWatchdogEvents,
        notice: this.superagentNotice,
        onSubmitTrigger: (text: string, threadKey: string, allowedPathsText: string) => {
          this.submitHarmonySuperagentTrigger(text, threadKey, allowedPathsText).catch(() => {});
        },
        onStopTicket: (ticketId: string) => {
          if (!this.superagentStore) { return; }
          this.superagentStore.stopTicket(ticketId, '用户手动停止').then(() => {
            this.superagentNotice = '已停止工单 ' + ticketId;
            return this.loadAuxStores();
          }).catch(() => {});
        },
        onAdoptTicket: (ticketId: string) => {
          if (!this.superagentStore) { return; }
          this.superagentStore.adoptTicket(ticketId).then(() => {
            this.superagentNotice = '已采纳工单 ' + ticketId;
            return this.loadAuxStores();
          }).catch(() => {});
        },
        onOpenThread: (tid: string) => {
          if (tid === this.session?.currentThread()) {
            this.openPanel('任务对话');
            return;
          }
          const found = this.tasks.find((t: StoredTask) => t.threadId === tid);
          if (found) { this.restoreTask(found); }
        },
        onRunWatchdog: () => {
          if (!this.superagentStore) { return; }
          this.superagentStore.runWatchdogSweep(Date.now()).then((events) => {
            this.superagentNotice = 'Watchdog 巡检完成，介入 ' + String(events.length) + ' 次';
            return this.loadAuxStores();
          }).catch(() => {});
        },
        onPollChannels: () => {
          if (!this.superagentStore || !this.connectorStore) { return; }
          const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
          const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
          this.superagentStore.pollGithubTriggers(this.connectorStore, targets, Date.now()).then((res) => {
            this.superagentNotice = res.ok
              ? ('GitHub 事件拉取完成：受理 ' + String(res.ingested) + ' 条，过滤 ' + String(res.ignored) + ' 条')
              : ('GitHub 拉取失败：' + res.error);
            return this.loadAuxStores().then(() => this.tickHarmonySuperagent());
          }).catch(() => {});
        },
        onRefresh: () => {
          this.loadAuxStores().catch(() => {});
        }
      });
    } else if (this.panel === '智能体群聊') {
      BothubPanel({
        bots: this.bothubBots,
        rooms: this.bothubRooms,
        selectedRoomId: this.bothubSelectedRoomId,
        messages: this.bothubMessages,
        routines: this.bothubRoutines,
        spaces: this.bothubSpaces,
        checkins: this.bothubCheckins,
        notice: this.bothubNotice,
        onSelectRoom: (roomId: string) => { this.bothubSelectedRoomId = roomId; },
        onSendMessage: (roomId: string, text: string) => {
          if (!this.bothubStore) { return; }
          this.bothubStore.sendMessage(roomId, text).then(() => {
            return this.loadAuxStores();
          }).catch(() => {});
        },
        onCreateGroup: (title: string) => {
          if (!this.bothubStore) { return; }
          this.bothubStore.createRoom({ kind: 'GROUP', title: title, botIds: ['dot', 'grok-ops', 'muse'] }).then((room) => {
            this.bothubSelectedRoomId = room.roomId;
            this.bothubNotice = '已创建协作群：' + room.title;
            return this.loadAuxStores();
          }).catch(() => {});
        },
        onTeachRoutine: (botId: string, title: string, demo: string) => {
          if (!this.bothubStore) { return; }
          this.bothubStore.teachRoutine(botId, title, demo).then((rt) => {
            this.bothubNotice = '已保存教学流程：' + rt.title;
            return this.loadAuxStores();
          }).catch(() => {});
        },
        onRunRoutine: (roomId: string, routineId: string) => {
          if (!this.bothubStore) { return; }
          this.bothubStore.runRoutine(roomId, routineId).then((chk) => {
            this.bothubNotice = chk ? '流程含副作用步骤，已暂停等待人工确认' : '流程已执行完成';
            return this.loadAuxStores();
          }).catch(() => {});
        },
        onResolveCheckin: (checkinId: string, approved: boolean) => {
          if (!this.bothubStore) { return; }
          this.bothubStore.resolveCheckin(checkinId, approved).then(() => {
            this.bothubNotice = approved ? '已批准并继续执行' : '已拒绝该操作';
            return this.loadAuxStores();
          }).catch(() => {});
        },
        onRunPact: (roomId: string, topic: string) => {
          if (!this.bothubStore) { return; }
          this.bothubStore.runCoordinationPact(roomId, topic).then(() => {
            this.bothubNotice = '已完成隐私受控跨 Bot 协调并写入 Space';
            return this.loadAuxStores();
          }).catch(() => {});
        },
        onRefresh: () => {
          this.loadAuxStores().catch(() => {});
        }
      });
    } else if (this.panel === '历史任务') {
      this.buildHistoryPage();
    } else if (this.panel === '操作权限') {
      this.buildSafetyPage();
    } else if (this.panel === '设置与排查') {
      this.buildDiagnosticsPage();
    } else if (this.panel === '已归档') {
      this.buildDiagnosticsPage();
    } else {
      this.buildKnowledgePage();
    }
  }

  @Builder
  private buildHistoryPage() {
    this.pageHeading('运行记录', '历史任务');
    Row({ space: 8 }) {
      if (this.mode === 'local' && this.messages.length) {
        this.smallAction('导出当前会话', () => { this.exportContent(true); });
      }
      this.smallAction('查看已归档', () => this.showSettings('archive'));
    }
    TextInput({ text: this.taskFilter, placeholder: '搜索任务标题' }).id('task-search').fontSize(15)
      .fontColor($r('app.color.wb_text')).placeholderColor($r('app.color.wb_muted'))
      .height(42).borderRadius(6).backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border') })
      .onAppear(() => {
        if (this.focusSearchOnAppear) {
          this.focusSearchOnAppear = false;
          this.getUIContext().getFocusController().requestFocus('task-search');
        }
      })
      .onChange((value: string) => { this.taskFilter = value; this.historyPage = 0; });
    if ((this.messages.length || this.composer.length || this.draftImages.length) && this.matchesTask(this.currentTitle)) {
      Button({ type: ButtonType.Normal }) {
        Column({ space: 2 }) {
          Text(this.currentTitle).fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
          Text('当前会话 · ' + this.messages.length + ' 条消息').fontSize(13).fontColor($r('app.color.wb_muted'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
        }.width('100%').alignItems(HorizontalAlign.Start);
      }.width('100%').padding(10).borderRadius(6).backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border') }).onClick(() => this.openPanel('任务对话'));
    }
    ForEach(
      this.filteredTasksForHistory().slice(this.historyPage * 20, (this.historyPage + 1) * 20),
      (task: StoredTask) => {
        Row({ space: 6 }) {
          Column() {
            this.actionRow(
              normalizeDisplayTaskTitle(task.title),
              (this.mode === 'local' ? this.projectTitle(task.projectId ?? 'default') + ' · ' : '') +
              task.messages.length + ' 条消息' +
              (task.updatedAtMs || task.createdAtMs ? ' · ' + formatRelativeThreadTime(task.updatedAtMs ?? task.createdAtMs) : ''),
              () => this.restoreTask(task)
            );
          }.layoutWeight(1).enabled(!this.isBusy);
          if (this.mode === 'local') {
            this.smallAction('定位', () => { this.openDiagnosisSheet(task.threadId); }, !this.isBusy);
          }
          if (task.runId) {
            this.smallAction('筛选运行', () => {
              this.focusedRunId = task.runId ?? '';
              this.restoreTask(task);
            }, !this.isBusy);
          }
          if (this.mode === 'local') {
            this.smallAction('归档', () => { this.archiveTask(task); }, !this.isBusy);
          }
        }.width('100%').alignItems(VerticalAlign.Center);
      }, (task: StoredTask) => task.threadId + '|' + task.title + '|' + task.messages.length);
    if (this.filteredTasksForHistory().length > 20) {
      Row({ space: 8 }) {
        this.smallAction('上一页', () => { if (this.historyPage > 0) { this.historyPage--; } }, this.historyPage > 0);
        Text('第 ' + (this.historyPage + 1) + ' 页').fontSize(14).fontColor($r('app.color.wb_secondary'));
        this.smallAction('下一页', () => { this.historyPage++; },
          (this.historyPage + 1) * 20 < this.filteredTasksForHistory().length);
      }
    }
    if ((!this.messages.length && !this.composer.length && !this.draftImages.length || !this.matchesTask(this.currentTitle)) &&
      !this.filteredTasksForHistory().length) {
      this.pageNotice(this.taskFilter.trim() ? '没有匹配的任务' : '暂无运行记录');
    }
  }

  @Builder
  private buildSafetyPage() {
    this.pageHeading('能力与安全', '操作权限');

    // Computer Access Mode Card (Windows parity)
    Column({ space: 8 }) {
      Row({ space: 8 }) {
        Column({ space: 2 }) {
          Text('当前设备的访问权限').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          Text(this.accessMode === ACCESS_MODE_FULL_ACCESS ?
            '允许完全访问 · 工作区内文件与命令自动放行' :
            '逐项确认（推荐）· 每次写入与执行命令前均需核对批准')
            .fontSize(14).fontColor($r('app.color.wb_secondary'));
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        this.smallAction(this.accessMode === ACCESS_MODE_FULL_ACCESS ? '允许完全访问' : '逐项确认',
          () => { this.accessSheetOpen = true; });
      }.width('100%');
    }.width('100%').padding(12).backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

    // Capabilities Matrix Card
    Column({ space: 6 }) {
      Text('基线授权能力').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      Text('• 工作区文件读写（list / read / create / edit / rename / delete）\n' +
        '• 本机内置项目命令（ls / tree / find / grep / rg / cat / head / tail / wc / stat / diff / sed / sort / uniq / echo / mkdir / touch / cp / mv / rm / check-json / check-js / git 只读命令 / npm test）\n' +
        '• 联网与代码同步工具（web_search / web_fetch / sync_repo）\n' +
        '• 网络访问范围：' + this.currentNetworkSummaryLabel())
        .fontSize(14).lineHeight(23).fontColor($r('app.color.wb_secondary'));
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

    // Network Targets Allowlist (Windows parity, powered by @dda/workbench-shared)
    Column({ space: 6 }) {
      Text('设置网络访问范围（高级）').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      Text('留空表示默认开放公网；填 [] 关闭；填 JSON 数组限制目标域名，如 [{"host":"api.example.com","scheme":"https"}]。')
        .fontSize(13).fontColor($r('app.color.wb_muted'));
      TextInput({ text: this.networkTargetsText, placeholder: '留空默认开放公网，或填 JSON 数组' })
        .height(42).width('100%').fontSize(14).fontFamily('monospace')
        .backgroundColor($r('app.color.wb_canvas')).border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
        .onChange((val: string) => { this.networkTargetsText = val; this.queueSave(); });
      Text('生效策略：' + this.currentNetworkSummaryLabel() +
        (parseNetworkTargetsText(this.networkTargetsText).error ?
          '（' + parseNetworkTargetsText(this.networkTargetsText).error + '）' : ''))
        .fontSize(14)
        .fontColor(parseNetworkTargetsText(this.networkTargetsText).error ? $r('app.color.wb_red') : $r('app.color.wb_secondary'));
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

    // Always-Allow Rules List
    Column({ space: 6 }) {
      Text('已保存的始终允许规则（' + this.alwaysAllowRules.length + '）')
        .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      if (this.alwaysAllowRules.length === 0) {
        Text('暂无始终允许规则。在审批卡片中选择「始终允许」后，精确匹配的操作将在该项目内自动放行。')
          .fontSize(14).fontColor($r('app.color.wb_muted'));
      } else {
        ForEach(this.alwaysAllowRules, (rule: AlwaysAllowRule) => {
          Row({ space: 8 }) {
            Column({ space: 2 }) {
              Text(rule.label).fontSize(14).fontFamily('monospace').fontColor($r('app.color.wb_text'))
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              Text(this.projectTitle(rule.projectId) + ' · ' + formatTimestamp(rule.createdAtMs))
                .fontSize(12).fontColor($r('app.color.wb_muted'));
            }.alignItems(HorizontalAlign.Start).layoutWeight(1);
            this.smallAction('撤销', () => {
              this.alwaysAllowRules = this.alwaysAllowRules.filter((r: AlwaysAllowRule) => r.id !== rule.id);
              this.syncLocalTransportAccessPolicy();
              this.queueSave();
            });
          }.width('100%').padding(8).backgroundColor($r('app.color.wb_canvas')).borderRadius(6);
        }, (rule: AlwaysAllowRule) => rule.id);
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });

    // Pending Approval Card
    if (this.hasApproval) {
      this.buildApprovalCard();
    } else {
      this.pageNotice('当前没有待审批操作');
    }

    // Execution Records (Windows parity)
    Column({ space: 6 }) {
      Text('操作处理记录（' + this.executionRecords.length + '）')
        .fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      if (this.executionRecords.length === 0) {
        Text('暂无受控操作记录。').fontSize(14).fontColor($r('app.color.wb_muted'));
      } else {
        ForEach(this.executionRecords.slice(0, 20), (rec: ExecutionRecord) => {
          Column({ space: 3 }) {
            Text(describeExecutionRecord(rec)).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
            Text(rec.summary).fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_secondary'))
              .maxLines(2).textOverflow({ overflow: TextOverflow.Ellipsis });
            Text(rec.reason + ' · ' + formatTimestamp(rec.createdAtMs)).fontSize(12).fontColor($r('app.color.wb_muted'));
          }.width('100%').alignItems(HorizontalAlign.Start).padding(8)
            .backgroundColor($r('app.color.wb_canvas')).borderRadius(6);
        }, (rec: ExecutionRecord) => rec.id);
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12).backgroundColor($r('app.color.wb_surface'))
      .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
  }

  @Builder
  private buildDiagnosticsPage() {
    this.pageHeading('设置与排查', '设置与诊断');
    this.pageNotice('运行时状态  ·  ' + this.connectionLabel() + '  ·  ' + this.statusText);
    this.actionRow('打开工作台设置', '模型配置、模型与路由、Jev 决策平面、个性化、存储与已归档', () => this.showSettings('model'));
    if (this.mode === 'local') {
      this.actionRow('任务问题定位（子 Agent）', '离线零模型预检与只读根因定位，支持生成 RSI 改进与修复任务',
        () => this.openDiagnosisSheet(this.session?.currentThread() ?? ''));
    }
    this.buildDiagnosticsSection();
  }

  @Builder
  private buildKnowledgePage() {
    this.pageHeading('供后续任务参考', '技能与记忆');
    if (this.mode === 'local') {
      this.importedSkillList();
      LocalKnowledgePanel({
        instructions: this.instructions,
        skills: this.skills,
        localSkills: this.localSkills,
        councils: this.allCouncils,
        memories: this.memories,
        experiences: this.experiences,
        dreamAutoEnabled: this.dreamAutoEnabled,
        dreamRuns: this.dreamRuns,
        currentProjectId: this.projectId,
        currentProjectName: this.workspaceRoot,
        onInstructions: (value: string) => { this.instructions = value; this.queueSave(); },
        onChangeList: (isSkill: boolean, items: string[]) => {
          if (isSkill) { this.skills = items; } else { this.memories = items; }
          this.queueSave();
        },
        onUseSkill: (value: string) => {
          this.composer = this.composer ? this.composer + '\n' + value : value;
          this.openPanel('任务对话');
          this.queueSave();
        },
        onDeleteLocalSkill: (name: string) => {
          this.localSkills = this.localSkills.filter((sk: LocalSkill) => sk.name !== name);
          this.queueSave();
        },
        onSaveCouncil: async (council: CouncilDefinition) => {
          if (!this.councilStore) { return; }
          const existing = await this.councilStore.getCouncil(council.id);
          if (existing && existing.source === 'user') {
            await this.councilStore.updateCouncil(council.id, council);
          } else {
            await this.councilStore.createCouncil(council);
          }
          this.allCouncils = await this.councilStore.listAllCouncils();
        },
        onDeleteCouncil: async (id: string) => {
          if (!this.councilStore) { return; }
          await this.councilStore.deleteCouncil(id);
          this.allCouncils = await this.councilStore.listAllCouncils();
        },
        onExperiencesChange: (items: StoredExperience[]) => {
          this.experiences = items;
          this.queueSave();
        },
        onRunDream: () => { this.runLocalDreamMaintenance(); },
        onToggleDreamAuto: (enabled: boolean) => {
          this.dreamAutoEnabled = enabled;
          this.queueSave();
        },
        onOpenSettingsPersonalization: () => { this.showSettings('personalization'); }
      });
    } else {
      this.pageNotice('切换到本机工作台可管理项目技能、长期记忆与后台整理。');
    }
  }

  private runLocalDreamMaintenance(): void {
    const nowMs = Date.now();
    const consolidated = consolidateStoredExperiences(this.experiences, nowMs);
    this.experiences = consolidated.items;
    const summaryParts: string[] = [];
    if (consolidated.mergedCount > 0) {
      summaryParts.push('合并 ' + consolidated.mergedCount + ' 条重复/近似记忆');
    }
    if (consolidated.expiredCount > 0) {
      summaryParts.push('归档 ' + consolidated.expiredCount + ' 条过期临时记忆');
    }
    const record: DreamRunRecord = {
      id: 'dream-' + nowMs,
      phase: 'COMPLETE',
      status: 'COMPLETE',
      candidates: consolidated.items.length + consolidated.mergedCount,
      merged: consolidated.mergedCount + consolidated.expiredCount,
      createdAtMs: nowMs,
      summary: summaryParts.length > 0
        ? '已' + summaryParts.join('、') + '，保留 ' + consolidated.items.length + ' 条记录'
        : '已巡检 ' + consolidated.items.length + ' 条经验记录，无重复或过期项'
    };
    this.dreamRuns = [record].concat(this.dreamRuns).slice(0, 20);
    this.statusText = '后台整理已完成';
    this.queueSave();
  }

  @Builder
  private buildDiagnosticsSection() {
    Column({ space: 10 }) {
      Text('提示缓存与诊断导出').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      this.pageNotice(
        '诊断隐私扫描：' + this.privacyScanSummary + '\n' +
        '当前会话提示缓存：命中率 ' + this.sessionCacheRateText() +
        ' · 累计输入 ' + formatTokenCount(this.sessionMetrics.inputTokens) +
        ' · 累计输出 ' + formatTokenCount(this.sessionMetrics.outputTokens)
      );
      Text('平台能力矩阵').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      this.pageNotice(
        'HarmonyOS API ' + this.capabilities.harmonyApi + ' · ' + this.capabilities.deviceType +
        ' · 本地执行器 ' + this.capabilities.localExecutor +
        '\n凭据库 AssetStore=' + (this.capabilities.secureAssetStore ? '已启用' : '不可用') +
        ' · 系统文件选择器=' + (this.capabilities.systemFilePicker ? '已启用' : '不可用') +
        ' · 后台策略=' + this.capabilities.backgroundMode
      );
      Text('契约读模型摘要与恢复检查').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      this.pageNotice(this.readModelSummaryText());
      if (this.checkpointState && this.checkpointState.receipts.length > 0) {
        Column({ space: 4 }) {
          Text('最近工具时间线（来自契约读模型）').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_secondary'));
          ForEach(this.readModelTimelineItems().slice(-8), (item: HarnessReadModelTimelineItem) => {
            Text('• ' + item.tool + ' ' + item.path + ' · ' + item.status +
              (item.exitCode !== undefined ? ' (exit ' + item.exitCode + ')' : ''))
              .fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_text'));
          }, (item: HarnessReadModelTimelineItem) => item.id);
        }.width('100%').alignItems(HorizontalAlign.Start).padding(10)
          .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
      }
      if (this.mode === 'local') {
        Flex({ wrap: FlexWrap.Wrap }) {
          this.smallAction('导出脱敏诊断报告', () => { this.exportDiagnosticsReport(); }, !this.isBusy);
          Row().width(8);
          this.smallAction('导出全部数据', () => { this.exportAllWorkbenchData(); }, !this.isBusy);
          if (this.hasApproval) {
            Row().width(8);
            this.smallAction('安全取消待审批', () => { this.resolveApproval(false, false); });
          }
          if (this.alwaysAllowRules.length > 0) {
            Row().width(8);
            this.smallAction('撤销全部始终允许', () => {
              this.alwaysAllowRules = [];
              this.syncLocalTransportAccessPolicy();
              this.diagnosticNotice = '已撤销全部始终允许规则';
              this.queueSave();
            });
          }
        }
      }
      if (this.diagnosticNotice) { this.pageNotice(this.diagnosticNotice); }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  private readModelTimelineItems(): HarnessReadModelTimelineItem[] {
    const model = projectWorkbenchReadModel(
      this.mode, this.connectionState, this.session?.currentThread() ?? '',
      this.isBusy, this.checkpointState, this.hasApproval ? this.approval : undefined, this.capabilities
    );
    return model.toolTimeline;
  }

  private readModelSummaryText(): string {
    const model = projectWorkbenchReadModel(
      this.mode,
      this.connectionState,
      this.session?.currentThread() ?? '',
      this.isBusy,
      this.checkpointState,
      this.hasApproval ? this.approval : undefined,
      this.capabilities
    );
    return '运行状态 ' + model.activeRun.state +
      ' · 阶段 ' + model.activeRun.phase +
      ' · 角色 ' + model.activeRun.role +
      ' · 轮次 ' + model.activeRun.round +
      ' · 恢复状态 ' + model.recovery.status +
      '\n已记录操作 ' + model.activeRun.receiptCount + ' 项 · 待审批 ' + model.approvalQueue.length +
      ' 项 · Jev 编排 ' + (this.jevEnabled ? '已启用' : '未启用');
  }

  private async exportDiagnosticsReport(): Promise<void> {
    if (!this.workspace || this.switching) { return; }
    this.switching = true;
    try {
      const report = buildRedactedDiagnosticReport({
        mode: this.mode,
        connectionState: this.connectionState,
        statusText: this.statusText,
        model: this.model,
        baseUrl: this.baseUrl,
        jevEnabled: this.jevEnabled,
        jevModel: this.jevModel,
        projectId: this.projectId,
        threadId: this.session?.currentThread() ?? '',
        taskCount: this.tasks.length + (this.messages.length ? 1 : 0),
        checkpoint: this.checkpointState,
        usage: this.lastUsage,
        capabilities: this.capabilities
      });
      const exported = await this.workspace.exportText(
        'dda-diagnostics-' + Date.now() + '.json',
        JSON.stringify(report, null, 2)
      );
      if (exported) { this.diagnosticNotice = '已导出脱敏诊断报告（不含 API 密钥）'; }
    } catch (error) {
      this.diagnosticNotice = '导出诊断报告失败：' + (error as Error).message;
    } finally { this.switching = false; }
  }

  private redactExportPayload(rawJson: string): [string, number] {
    let redacted = rawJson;
    let hits = 0;
    const patterns: RegExp[] = [
      /Bearer\s+[A-Za-z0-9._\-]{8,}/g,
      /\bsk-[A-Za-z0-9_\-]{16,}\b/g,
      /\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
    ];
    for (const pattern of patterns) {
      const matches = redacted.match(pattern);
      if (matches && matches.length > 0) {
        hits += matches.length;
        redacted = redacted.replace(pattern, '[REDACTED]');
      }
    }
    const knownToken = this.execBridgeToken.trim();
    if (knownToken.length >= 6 && redacted.includes(knownToken)) {
      hits += redacted.split(knownToken).length - 1;
      redacted = redacted.split(knownToken).join('[REDACTED]');
    }
    const knownGitToken = this.gitToken.trim();
    if (knownGitToken.length >= 6 && redacted.includes(knownGitToken)) {
      hits += redacted.split(knownGitToken).length - 1;
      redacted = redacted.split(knownGitToken).join('[REDACTED]');
    }
    return [redacted, hits];
  }

  private async exportAllWorkbenchData(): Promise<void> {
    if (!this.workspace || !this.store || this.switching || this.isBusy) { return; }
    this.switching = true;
    try {
      await this.persistNow();
      const loaded = await this.store.load();
      let strippedSensitive = 0;
      if (loaded) {
        loaded.execBridgeToken = undefined;
        loaded.gitToken = undefined;
        if (Array.isArray(loaded.experiences)) {
          const before = loaded.experiences.length;
          loaded.experiences = loaded.experiences.filter((item: StoredExperience) =>
            item.sensitivity !== 'SENSITIVE' && item.sensitivity !== 'RESTRICTED');
          strippedSensitive = before - loaded.experiences.length;
        }
      }
      const rawText = JSON.stringify(loaded ?? {}, null, 2);
      const scanResult = this.redactExportPayload(rawText);
      const safeText = scanResult[0];
      const redactedSecrets = scanResult[1];
      this.privacyScanSummary = redactedSecrets > 0 || strippedSensitive > 0
        ? '已脱敏导出（拦截 ' + redactedSecrets + ' 处疑似凭据，剔除 ' + strippedSensitive + ' 条敏感/受限记忆）'
        : '通过（最近一次导出扫描：0 处明文凭据，已排除敏感/受限记忆）';
      const exported = await this.workspace.exportText(
        'dda-export-all-' + Date.now() + '.json',
        safeText
      );
      if (exported) {
        this.diagnosticNotice = '已导出脱敏工作台数据（已剥离凭据及敏感/受限记忆，拦截 ' + redactedSecrets + ' 处潜在泄露）';
      }
    } catch (error) {
      this.diagnosticNotice = '导出全部数据失败：' + (error as Error).message;
    } finally { this.switching = false; }
  }

  @Builder
  private importedSkillList() {
    Text('本机导入技能（SKILL.md）').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
    this.smallAction('导入 SKILL.md', () => { this.addLocalSkill(); });
    if (this.skillNotice) { this.pageNotice(this.skillNotice); }
    ForEach(this.localSkills, (skill: LocalSkill) => {
      Column({ space: 6 }) {
        Text(skill.name).fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
        Text(skill.description).fontSize(14).fontColor($r('app.color.wb_secondary'));
        Flex({ wrap: FlexWrap.Wrap }) {
          this.smallAction(this.skillPreview === skill.name ? '收起' : '预览', () => {
            this.skillPreview = this.skillPreview === skill.name ? '' : skill.name;
          });
          Row().width(6);
          this.smallAction('加入任务', () => {
            this.composer = (this.composer ? this.composer + '\n\n' : '') + skill.body;
            this.openPanel('任务对话');
            this.queueSave();
          });
          Row().width(6);
          this.smallAction('移除', () => {
            this.localSkills = this.localSkills.filter((item: LocalSkill) => item.name !== skill.name);
            this.queueSave();
          });
        }
        if (this.skillPreview === skill.name) {
          Text(skill.body).fontSize(14).fontColor($r('app.color.wb_secondary')).copyOption(CopyOptions.InApp);
        }
      }.width('100%').padding(12).alignItems(HorizontalAlign.Start).borderRadius(6)
        .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border') });
    }, (skill: LocalSkill) => skill.name);
  }

  private async addLocalSkill(): Promise<void> {
    if (this.switching || this.mode !== 'local' || !this.hydrated) { return; }
    this.switching = true;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const skill = await importSkill(context);
      if (!skill) { return; }
      if (this.localSkills.some((item: LocalSkill) => item.name === skill.name)) {
        this.skillNotice = '已有同名技能，请先移除旧版本'; return;
      }
      this.localSkills = this.localSkills.concat([skill]);
      await this.persistNow();
      this.skillNotice = '已导入 ' + skill.name;
    } catch (error) { this.skillNotice = (error as Error).message; }
    finally { this.switching = false; }
  }

  private async loadAuxStores(): Promise<void> {
    if (this.mode !== 'local') { return; }
    try {
      if (this.scheduleStore) { this.schedules = await this.scheduleStore.list(); }
      if (this.superagentStore) {
        const sa: SuperagentStoreState = await this.superagentStore.loadState();
        this.superagentConfig = sa.config;
        this.superagentTickets = sa.tickets;
        this.superagentThreads = sa.threads;
        this.superagentDecisions = sa.decisions;
        this.superagentWatchdogEvents = sa.watchdogEvents;
      }
      if (this.bothubStore) {
        const bh: BothubStoreState = await this.bothubStore.load();
        this.bothubBots = bh.bots;
        this.bothubRooms = bh.rooms;
        this.bothubMessages = bh.messages;
        this.bothubRoutines = bh.routines;
        this.bothubSpaces = bh.spaces;
        this.bothubCheckins = bh.checkins;
        if (!this.bothubSelectedRoomId && bh.rooms.length > 0) {
          this.bothubSelectedRoomId = bh.rooms[0].roomId;
        }
      }
      if (this.connectorStore) { this.connectors = await this.connectorStore.listConnectors(); }
      if (this.wechatStore) { this.wechatState = await this.wechatStore.loadState(); }
      if (this.councilStore) { this.allCouncils = await this.councilStore.listAllCouncils(); }
    } catch (_) {}
  }

  private startBackgroundTimers(): void {
    if (this.schedulePollTimer < 0) {
      this.schedulePollTimer = setInterval(() => {
        if (!this.pageActive || !this.hydrated || this.mode !== 'local' || !this.scheduleStore) { return; }
        this.scheduleStore.pollDueSchedules(Date.now()).then((due: ScheduleRecord[]) => {
          for (let i = 0; i < due.length; i += 1) {
            this.dispatchScheduleRecord(due[i]).catch(() => {});
          }
        }).catch(() => {});
      }, 20000);
    }
    if (this.superagentPollTimer < 0) {
      this.superagentPollTimer = setInterval(() => {
        if (!this.pageActive || !this.hydrated || this.mode !== 'local' || !this.superagentStore) { return; }
        this.tickHarmonySuperagent().catch(() => {});
      }, 12000);
    }
    if (this.dreamMaintenanceTimer < 0) {
      this.dreamMaintenanceTimer = setInterval(() => {
        if (!this.pageActive || !this.hydrated || this.mode !== 'local' || !this.dreamAutoEnabled) { return; }
        if (!this.isBusy && this.runningThreadIds.length === 0 && this.experiences.length > 0) {
          this.runLocalDreamMaintenance();
        }
      }, 300000);
    }
    if (this.wechatPollTimer < 0) {
      this.wechatPollTimer = setInterval(() => {
        if (!this.pageActive || !this.hydrated || this.mode !== 'local' || !this.wechatStore || this.wechatPolling) { return; }
        if (!this.wechatState || !this.wechatState.enabled || !this.wechatState.hasToken || this.wechatState.tokenExpired) { return; }
        this.wechatPolling = true;
        const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
        const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
        this.wechatStore.pollInboundOnce(targets).then((res) => {
          this.wechatState = res.state;
          for (let i = 0; i < res.inbound.length; i += 1) {
            this.dispatchWechatInbound(res.inbound[i]).catch(() => {});
          }
        }).catch(() => {}).finally(() => {
          this.wechatPolling = false;
        });
      }, 8000);
    }
  }

  private lastAssistantTextFromMessages(msgs: ChatMessage[]): string {
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i].role === MessageRole.Assistant && (msgs[i].text ?? '').trim()) {
        return msgs[i].text;
      }
    }
    return '';
  }

  private flushPendingWechatReply(tid: string, msgs: ChatMessage[], failed: boolean, fallbackText: string): void {
    const pending = this.wechatPendingByThread.get(tid);
    if (!pending || !this.wechatStore) { return; }
    this.wechatPendingByThread.delete(tid);
    const replyText = failed ? (fallbackText || '发生错误') : (this.lastAssistantTextFromMessages(msgs) || fallbackText || '任务已完成。');
    const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
    const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
    this.wechatStore.sendTyping(pending.toUserId, false, targets).catch(() => {});
    this.wechatStore.sendReply(pending.toUserId, pending.contextToken, replyText, tid, pending.runId, failed, targets)
      .then(() => { this.loadAuxStores().catch(() => {}); })
      .catch(() => {});
  }

  private wechatTargetForThread(tid: string): { userId: string; contextToken: string } | undefined {
    if (!this.wechatStore || !this.wechatState || !this.wechatState.enabled || !this.wechatState.hasToken || this.wechatState.tokenExpired) {
      return undefined;
    }
    if (this.wechatState.remoteApproval === false) {
      return undefined;
    }
    const pending = tid ? this.wechatPendingByThread.get(tid) : undefined;
    if (pending && pending.toUserId) {
      return { userId: pending.toUserId, contextToken: pending.contextToken };
    }
    const owner = (this.wechatState.ownerUserId ?? '').trim();
    if (!owner) { return undefined; }
    const ownerSession = this.wechatState.userSessions[owner];
    return { userId: owner, contextToken: ownerSession?.lastContextToken ?? '' };
  }

  private pushWechatRemoteApproval(tid: string, title: string, req: ApprovalRequest): void {
    const target = this.wechatTargetForThread(tid);
    if (!target || !this.wechatStore) { return; }
    if (this.wechatRemotePrompts.has(req.id)) { return; }
    const used: string[] = [];
    this.wechatRemotePrompts.forEach((p: WechatPendingPrompt) => { used.push(p.shortCode); });
    const shortCode = computeWechatShortCode(req.id, used);
    const prompt: WechatPendingPrompt = {
      kind: 'approval',
      requestId: req.id,
      shortCode: shortCode,
      targetUserId: target.userId,
      taskTitle: title,
      toolLabel: req.toolName ? toolActionLabel(req.toolName) : '受保护操作',
      questionOrSummary: req.command,
      reasons: req.reason ? [req.reason] : [],
      options: [],
      danger: req.riskLevel === 'HIGH',
      canAllowForTask: req.canAllowForTask === true,
      canAlwaysAllow: req.canAlwaysAllow === true,
      reviewBlockedReason: '',
      requestDigest: req.digest ?? '',
      createdAtMs: Date.now()
    };
    this.wechatRemotePrompts.set(req.id, prompt);
    this.wechatRemoteThreadByReq.set(req.id, tid);
    const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
    const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
    this.wechatStore.sendHostNotice(target.userId, formatWechatApprovalPrompt(prompt), targets, target.contextToken).catch(() => {});
  }

  private pushWechatRemoteClarification(tid: string, title: string, creq: ClarificationRequest): void {
    const target = this.wechatTargetForThread(tid);
    if (!target || !this.wechatStore) { return; }
    if (this.wechatRemotePrompts.has(creq.id)) { return; }
    const used: string[] = [];
    this.wechatRemotePrompts.forEach((p: WechatPendingPrompt) => { used.push(p.shortCode); });
    const shortCode = computeWechatShortCode(creq.id, used);
    const opts: WechatClarificationOptionItem[] = [];
    for (let i = 0; i < creq.options.length && i < 4; i += 1) {
      opts.push({ optionId: creq.options[i].optionId, label: creq.options[i].label });
    }
    const prompt: WechatPendingPrompt = {
      kind: 'clarification',
      requestId: creq.id,
      shortCode: shortCode,
      targetUserId: target.userId,
      taskTitle: title,
      toolLabel: '补充说明',
      questionOrSummary: creq.question,
      reasons: [],
      options: opts,
      danger: false,
      canAllowForTask: false,
      canAlwaysAllow: false,
      reviewBlockedReason: '',
      requestDigest: '',
      createdAtMs: Date.now()
    };
    this.wechatRemotePrompts.set(creq.id, prompt);
    this.wechatRemoteThreadByReq.set(creq.id, tid);
    const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
    const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
    this.wechatStore.sendHostNotice(target.userId, formatWechatClarificationPrompt(prompt), targets, target.contextToken).catch(() => {});
  }

  private clearWechatRemoteRequest(requestId: string): void {
    const existing = this.wechatRemotePrompts.get(requestId);
    if (!existing) { return; }
    this.wechatRemotePrompts.delete(requestId);
    this.wechatRemoteThreadByReq.delete(requestId);
    this.wechatRemoteRecentCodes = [existing.shortCode].concat(this.wechatRemoteRecentCodes).slice(0, 32);
  }

  private tryHandleWechatRemoteReply(item: WechatInboundTask): boolean {
    if (!this.wechatStore || (this.wechatState && this.wechatState.remoteApproval === false)) {
      return false;
    }
    const activeForUser: WechatPendingPrompt[] = [];
    this.wechatRemotePrompts.forEach((p: WechatPendingPrompt) => {
      if (!p.targetUserId || p.targetUserId === item.fromUserId) {
        activeForUser.push(p);
      }
    });
    const decision = resolveWechatRemoteReply(item.prompt, activeForUser, this.wechatRemoteRecentCodes);
    if (!decision.consumed) {
      return false;
    }
    const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
    const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
    const sendNotice = (msg: string): void => {
      this.wechatStore?.sendHostNotice(item.fromUserId, msg, targets, item.contextToken).catch(() => {});
    };
    if (decision.action === 'APPROVE' || decision.action === 'DENY') {
      const reqId = decision.requestId;
      const reqTid = this.wechatRemoteThreadByReq.get(reqId) ?? '';
      const activeTid = this.session?.currentThread() ?? '';
      this.clearWechatRemoteRequest(reqId);
      if (this.hasApproval && this.approval.id === reqId) {
        this.resolveApproval(decision.approved, decision.alwaysAllow, decision.allowForTask);
        sendNotice(decision.feedbackText);
      } else if (reqTid && reqTid !== activeTid && this.bgApprovals.has(reqTid)) {
        const bgReq = this.bgApprovals.get(reqTid);
        if (bgReq && bgReq.id === reqId) {
          this.bgApprovals.delete(reqTid);
          this.session?.resolveApproval(reqId, decision.approved, bgReq.digest);
          sendNotice(decision.feedbackText);
        } else {
          sendNotice('请求 #' + decision.shortCode + ' 已处理或已失效。');
        }
      } else {
        sendNotice('请求 #' + decision.shortCode + ' 已在本地处理或已结束。');
      }
      return true;
    }
    if (decision.action === 'CLARIFY' && (decision.answer || decision.selectedOptionId)) {
      const reqId = decision.requestId;
      const reqTid = this.wechatRemoteThreadByReq.get(reqId) ?? '';
      const activeTid = this.session?.currentThread() ?? '';
      this.clearWechatRemoteRequest(reqId);
      if (this.hasClarification && this.clarification.id === reqId) {
        this.submitClarification(decision.answer, decision.selectedOptionId || undefined);
        sendNotice(decision.feedbackText);
      } else if (reqTid && reqTid !== activeTid && this.bgClarifications.has(reqTid)) {
        const bgCreq = this.bgClarifications.get(reqTid);
        if (bgCreq && bgCreq.id === reqId) {
          this.bgClarifications.delete(reqTid);
          this.session?.resolveClarification(reqId, decision.answer, decision.selectedOptionId || undefined);
          sendNotice(decision.feedbackText);
        } else {
          sendNotice('请求 #' + decision.shortCode + ' 已处理或已失效。');
        }
      } else {
        sendNotice('请求 #' + decision.shortCode + ' 已在本地处理或已结束。');
      }
      return true;
    }
    if (decision.feedbackText) {
      sendNotice(decision.feedbackText);
    }
    return true;
  }

  private async dispatchWechatInbound(item: WechatInboundTask): Promise<void> {
    if (!this.hydrated || this.mode !== 'local' || !this.session || !this.localTransport || !this.model) {
      return;
    }
    if (item.contextToken) {
      this.wechatPendingByThread.forEach((pending: PendingWechatReply) => {
        if (pending.toUserId === item.fromUserId) {
          pending.contextToken = item.contextToken;
        }
      });
    }
    if (this.tryHandleWechatRemoteReply(item)) {
      return;
    }
    if (this.wechatState?.threadMode === 'superagent' && this.superagentStore) {
      const parsedNetSa = parseNetworkTargetsText(this.networkTargetsText);
      const targetsSa = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNetSa.targets, parsedNetSa.error);
      const routed = await this.superagentStore.submitTrigger({
        text: item.prompt,
        channel: 'wechat',
        conversationId: item.fromUserId,
        threadKey: 'wechat:' + item.fromUserId + ':topic-1',
        actorId: item.fromUserId,
        channelMeta: {
          channel: 'wechat',
          wechatToUserId: item.fromUserId,
          wechatContextToken: item.contextToken,
          githubConnectorId: '',
          githubOwner: '',
          githubRepo: '',
          githubIssueNumber: 0
        }
      });
      if (this.wechatStore) {
        this.wechatStore.sendReply(
          item.fromUserId,
          item.contextToken,
          routed.directReply,
          routed.thread.threadKey,
          routed.ticket ? routed.ticket.ticketId : '',
          false,
          targetsSa
        ).catch(() => {});
      }
      await this.loadAuxStores();
      await this.tickHarmonySuperagent();
      return;
    }
    const targetThreadId = item.threadId && item.threadId.trim()
      ? item.threadId.trim()
      : ('wx-' + Date.now() + '-' + Math.floor(Math.random() * 10000));
    const runId = 'wx-run-' + Date.now();
    this.wechatPendingByThread.set(targetThreadId, {
      toUserId: item.fromUserId,
      contextToken: item.contextToken,
      runId: runId
    });
    const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
    const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
    if (this.wechatStore) {
      this.wechatStore.sendTyping(item.fromUserId, true, targets).catch(() => {});
    }
    const existingTask = this.tasks.find((t: StoredTask) => t.threadId === targetThreadId);
    const history: ChatMessage[] = existingTask ? existingTask.messages.slice() : [];
    const userMsg: ChatMessage = {
      id: 'user-wx-' + Date.now(),
      role: MessageRole.User,
      text: item.prompt,
      createdAtMs: Date.now(),
      runId: runId
    };
    const nextTask: StoredTask = {
      threadId: targetThreadId,
      projectId: existingTask?.projectId || this.projectId,
      title: existingTask?.title || ('微信 · ' + item.prompt.slice(0, 20)),
      messages: history.concat([userMsg]),
      draft: '',
      incomplete: true,
      runId: runId,
      attentionState: 'running',
      createdAtMs: existingTask?.createdAtMs ?? Date.now(),
      updatedAtMs: Date.now()
    };
    this.tasks = [nextTask].concat(this.tasks.filter((t: StoredTask) => t.threadId !== targetThreadId));
    this.runningThreadIds = this.runningThreadIds.indexOf(targetThreadId) >= 0
      ? this.runningThreadIds
      : this.runningThreadIds.concat([targetThreadId]);
    this.queueSave();

    const key = this.hasSavedKey && this.store ? await this.store.loadKey(this.baseUrl) : '';
    const allowKeys = this.alwaysAllowRules
      .filter((r: AlwaysAllowRule) => r.projectId === nextTask.projectId)
      .map((r: AlwaysAllowRule): string => r.key);
    this.localTransport.configure({
      baseUrl: this.baseUrl,
      endpointOverride: this.endpointOverride || undefined,
      provider: this.provider,
      protocol: this.protocol,
      model: this.model,
      visionModel: this.visionModel || undefined,
      apiKey: key,
      maxOutputTokens: this.maxOutputTokens || undefined,
      sessionHeader: this.sessionHeader || undefined,
      reasoningEffort: this.effectiveReasoningEffortForCurrentTask(),
      contextLimitTokens: this.currentContextLimitTokens(),
      accessMode: this.accessMode,
      alwaysAllowKeys: allowKeys,
      networkTargets: targets,
      execBridgeUrl: this.execBridgeUrl || undefined,
      execBridgeToken: this.execBridgeToken || undefined,
      gitToken: this.gitToken || undefined,
      taskBudget: this.taskBudget,
      diagnosticTasksProvider: () => this.collectDiagnosableTasks(),
      scheduleStore: this.scheduleStore,
      connectorStore: this.connectorStore,
      wechatStore: this.wechatStore,
      councilStore: this.councilStore,
      skillOps: this.buildSkillOps(),
      memoryOps: this.buildMemoryOps(),
      onSchedulesChanged: () => { this.loadAuxStores().catch(() => {}); }
    });
    this.localTransport.prepareTurnForThread(targetThreadId, {
      history: history,
      instructions: this.buildCombinedInstructions()
    });
    this.session.sendThreadPrompt(targetThreadId, item.prompt).catch((err: Error) => {
      this.flushPendingWechatReply(targetThreadId, [], true, err.message);
    });
  }

  private async dispatchScheduleRecord(rec: ScheduleRecord): Promise<void> {
    if (!this.hydrated || this.mode !== 'local' || !this.session || !this.localTransport || !this.model) {
      return;
    }
    const targetThreadId = (rec.threadMode === 'reuse_thread' && rec.boundThreadId)
      ? rec.boundThreadId
      : ('sched-' + rec.id + '-' + Date.now());
    const runId = 'sched-run-' + Date.now();
    this.scheduleRunIdByThread.set(targetThreadId, runId);
    this.scheduleIdByThread.set(targetThreadId, rec.id);
    if (this.scheduleStore) {
      await this.scheduleStore.markRunStarted(rec.id, targetThreadId, runId, Date.now());
      this.schedules = await this.scheduleStore.list();
    }
    const existingTask = this.tasks.find((t: StoredTask) => t.threadId === targetThreadId);
    const history: ChatMessage[] = existingTask ? existingTask.messages.slice() : [];
    const userMsg: ChatMessage = {
      id: 'user-sched-' + Date.now(),
      role: MessageRole.User,
      text: rec.prompt,
      createdAtMs: Date.now(),
      runId: runId
    };
    const nextTask: StoredTask = {
      threadId: targetThreadId,
      projectId: rec.projectId || this.projectId,
      title: '定时 · ' + rec.name,
      messages: history.concat([userMsg]),
      draft: '',
      incomplete: true,
      runId: runId,
      attentionState: 'running',
      createdAtMs: existingTask?.createdAtMs ?? Date.now(),
      updatedAtMs: Date.now()
    };
    this.tasks = [nextTask].concat(this.tasks.filter((t: StoredTask) => t.threadId !== targetThreadId));
    this.runningThreadIds = this.runningThreadIds.indexOf(targetThreadId) >= 0
      ? this.runningThreadIds
      : this.runningThreadIds.concat([targetThreadId]);
    this.scheduleNotice = '已触发定时任务：' + rec.name;
    this.queueSave();

    const key = this.hasSavedKey && this.store ? await this.store.loadKey(this.baseUrl) : '';
    const allowKeys = this.alwaysAllowRules
      .filter((r: AlwaysAllowRule) => r.projectId === (rec.projectId || this.projectId))
      .map((r: AlwaysAllowRule): string => r.key);
    const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
    const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
    this.localTransport.configure({
      baseUrl: this.baseUrl,
      endpointOverride: this.endpointOverride || undefined,
      provider: this.provider,
      protocol: this.protocol,
      model: rec.model || this.model,
      visionModel: this.visionModel || undefined,
      apiKey: key,
      maxOutputTokens: this.maxOutputTokens || undefined,
      sessionHeader: this.sessionHeader || undefined,
      reasoningEffort: rec.reasoningEffort || this.effectiveReasoningEffortForCurrentTask(),
      contextLimitTokens: this.currentContextLimitTokens(),
      accessMode: this.accessMode,
      alwaysAllowKeys: allowKeys,
      networkTargets: targets,
      execBridgeUrl: this.execBridgeUrl || undefined,
      execBridgeToken: this.execBridgeToken || undefined,
      gitToken: this.gitToken || undefined,
      taskBudget: this.taskBudget,
      diagnosticTasksProvider: () => this.collectDiagnosableTasks(),
      scheduleStore: this.scheduleStore,
      connectorStore: this.connectorStore,
      wechatStore: this.wechatStore,
      councilStore: this.councilStore,
      skillOps: this.buildSkillOps(),
      memoryOps: this.buildMemoryOps(),
      onSchedulesChanged: () => { this.loadAuxStores().catch(() => {}); }
    });
    this.localTransport.prepareTurnForThread(targetThreadId, {
      history: history,
      instructions: this.buildCombinedInstructions(),
      modelOverride: rec.model,
      reasoningEffortOverride: rec.reasoningEffort
    });
    this.session.sendThreadPrompt(targetThreadId, rec.prompt).catch((err: Error) => {
      if (this.scheduleStore) {
        this.scheduleStore.markRunFinished(rec.id, runId, 'FAILED', err.message, Date.now())
          .then(() => this.loadAuxStores()).catch(() => {});
      }
      deliverWorkbenchNotice({
        kind: 'schedule_failed',
        title: '定时任务失败',
        body: rec.name + '：' + err.message,
        threadId: targetThreadId,
        dedupeKey: runId
      }, this.notificationsEnabled).catch(() => {});
    });
  }

  private async submitHarmonySuperagentTrigger(text: string, threadKey: string, allowedPathsText: string): Promise<void> {
    if (!this.superagentStore) { return; }
    const allowedPaths: string[] = [];
    const parts = (allowedPathsText || '').split(',');
    for (let i = 0; i < parts.length; i += 1) {
      const cleaned = parts[i].trim();
      if (cleaned) { allowedPaths.push(cleaned); }
    }
    const res = await this.superagentStore.submitTrigger({
      text: text,
      threadKey: threadKey || undefined,
      allowedPaths: allowedPaths.length > 0 ? allowedPaths : undefined
    });
    this.superagentNotice = res.directReply;
    await this.loadAuxStores();
    await this.tickHarmonySuperagent();
  }

  private async tickHarmonySuperagent(): Promise<void> {
    if (!this.superagentStore) { return; }
    await this.superagentStore.runWatchdogSweep(Date.now());
    const claimed = await this.superagentStore.claimPendingEffects(2, Date.now());
    if (claimed.length === 0) { return; }
    for (let i = 0; i < claimed.length; i += 1) {
      const eff = claimed[i];
      let ticketId = '';
      let promptText = '';
      try {
        const parsed = JSON.parse(eff.payloadJson) as Record<string, string>;
        ticketId = parsed['ticketId'] ?? '';
        promptText = parsed['prompt'] ?? '';
      } catch (_) {}
      if (!ticketId || !promptText) { continue; }
      const ddaThreadId = 'sa-thread-' + ticketId;
      await this.superagentStore.markWorkerStarted(ticketId, ddaThreadId, eff.seq, Date.now());
      if (this.localTransport && this.session) {
        this.localTransport.prepareTurnForThread(ddaThreadId, {
          history: [],
          instructions: this.buildCombinedInstructions()
        });
        this.session.sendThreadPrompt(ddaThreadId, promptText).then(() => {
          this.superagentStore?.completeWorker(ticketId, true, '鸿蒙隔离 Worker 执行完成', '', Date.now())
            .then((doneTicket) => {
              this.notifyHarmonySuperagentChannel(doneTicket);
              return this.loadAuxStores();
            }).catch(() => {});
        }).catch((err: Error) => {
          this.superagentStore?.completeWorker(ticketId, false, '', err.message, Date.now())
            .then((failedTicket) => {
              this.notifyHarmonySuperagentChannel(failedTicket);
              return this.loadAuxStores();
            }).catch(() => {});
        });
      }
    }
    await this.loadAuxStores();
  }

  private notifyHarmonySuperagentChannel(ticket: SuperagentTicketRecord | null): void {
    if (!ticket || !ticket.channelMeta || !this.superagentStore) { return; }
    const meta = ticket.channelMeta;
    const replyText = this.superagentStore.buildCompletionReplyText(ticket);
    const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
    const targets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
    if (meta.channel === 'wechat' && this.wechatStore && meta.wechatToUserId && meta.wechatContextToken) {
      this.wechatStore.sendReply(
        meta.wechatToUserId,
        meta.wechatContextToken,
        replyText,
        ticket.threadKey,
        ticket.ticketId,
        ticket.status === 'FAILED',
        targets
      ).catch(() => {});
    } else if (meta.channel === 'github' && this.connectorStore && meta.githubOwner && meta.githubRepo && meta.githubIssueNumber > 0) {
      this.connectorStore.callConnector(
        meta.githubConnectorId || 'github',
        'POST',
        '/repos/' + meta.githubOwner + '/' + meta.githubRepo + '/issues/' + String(meta.githubIssueNumber) + '/comments',
        '',
        JSON.stringify({ body: replyText }),
        targets
      ).catch(() => {});
    }
  }

  private buildSkillOps(): LocalSkillOps {
    return {
      list: (): LocalSkill[] => this.localSkills.slice(),
      upsert: (skill: LocalSkill): void => {
        const idx = this.localSkills.findIndex((s: LocalSkill) => s.name === skill.name);
        if (idx >= 0) {
          const next = this.localSkills.slice();
          next[idx] = skill;
          this.localSkills = next;
        } else {
          this.localSkills = this.localSkills.concat([skill]);
        }
        this.queueSave();
      },
      remove: (name: string): boolean => {
        const filtered = this.localSkills.filter((s: LocalSkill) => s.name !== name);
        if (filtered.length === this.localSkills.length) { return false; }
        this.localSkills = filtered;
        this.queueSave();
        return true;
      }
    };
  }

  private buildMemoryOps(): LocalMemoryOps {
    return {
      list: (): MemoryCandidateInput[] => this.experiences.map((e: StoredExperience): MemoryCandidateInput => ({
        id: e.id, statement: e.statement, scope: e.scope, status: e.status
      })),
      search: (query: string): MemoryCandidateInput[] => {
        const ranked = rankRelevantExperiences(this.experiences, query ?? '', this.projectId, 12, 6000, Date.now());
        return ranked.map((e): MemoryCandidateInput => ({
          id: e.id, statement: e.statement, scope: e.scope, status: e.status
        }));
      },
      write: (statement: string, scope: string, kind: string, expiresAtMs?: number, conflictWithId?: string): string => {
        const id = 'exp-' + Date.now() + '-' + this.experiences.length;
        const entry: StoredExperience = {
          id: id,
          kind: kind === 'SKILL' ? 'SKILL' : 'MEMORY',
          statement: statement.slice(0, 2000),
          scope: scope || 'global',
          confidence: 0.85,
          sensitivity: 'INTERNAL',
          status: conflictWithId ? 'CONFLICT' : 'ACTIVE',
          version: 1,
          projectId: kind === 'SKILL' ? this.projectId : undefined,
          updatedAtMs: Date.now(),
          expiresAtMs: expiresAtMs,
          conflictWithId: conflictWithId
        };
        this.experiences = [entry].concat(this.experiences);
        this.queueSave();
        return id;
      },
      retract: (id: string): boolean => {
        let found = false;
        const next: StoredExperience[] = this.experiences.map((e: StoredExperience): StoredExperience => {
          if (e.id !== id || e.status === 'RETRACTED') { return e; }
          found = true;
          return {
            id: e.id,
            kind: e.kind,
            statement: e.statement,
            scope: e.scope,
            confidence: e.confidence,
            sensitivity: e.sensitivity,
            status: 'RETRACTED',
            version: e.version,
            projectId: e.projectId,
            sourceRunId: e.sourceRunId,
            updatedAtMs: Date.now(),
            expiresAtMs: e.expiresAtMs,
            conflictWithId: e.conflictWithId
          };
        });
        if (found) {
          this.experiences = next;
          this.queueSave();
        }
        return found;
      }
    };
  }

  private openPanel(label: string): void {
    this.panel = label;
    this.settingsOpen = false;
    if (this.availableWidth <= 1120) { this.contextOpen = false; }
  }

  private snapshot(): StoredTask {
    return {
      threadId: this.session?.currentThread() ?? '',
      projectId: this.projectId,
      title: this.currentTitle,
      messages: this.messages.slice(),
      draft: this.composer,
      draftImages: this.draftImages.slice(),
      queued: this.queued.slice(),
      usage: this.lastUsage,
      runId: this.activeRunId || undefined,
      incomplete: this.mode === 'local' && (!!this.activeRunId || (this.isBusy && !this.preparingTurn)),
      createdAtMs: this.currentTaskCreatedAtMs,
      updatedAtMs: this.currentTaskUpdatedAtMs,
      composerModel: this.composerModel || undefined,
      composerReasoningEfforts: Object.keys(this.composerReasoningEfforts).length > 0 ? this.composerReasoningEfforts : undefined,
      attentionState: this.hasApproval ? 'approval' : this.isBusy ? 'running' : 'seen',
      metrics: this.sessionMetrics
    };
  }

  private async newTask(): Promise<void> {
    if (this.isBusy || this.switching || !this.session) { return; }
    this.openPanel('任务对话');
    if (!this.messages.length && !this.composer.trim() && !this.draftImages.length) {
      this.requestComposerFocus(20);
      return;
    }
    const previous = this.snapshot();
    this.isBusy = true;
    try {
      await this.session.newThread();
      this.tasks = [previous].concat(this.tasks);
      this.resetTranscript();
      this.queueSave();
    } catch (error) {
      this.statusText = (error as Error).message;
      this.appendMessage({
        id: 'thread-error-' + Date.now(),
        role: MessageRole.System,
        text: '新建任务失败：' + this.statusText
      });
    } finally {
      this.isBusy = false;
      this.requestComposerFocus(40);
    }
  }

  private async restoreTask(task: StoredTask): Promise<void> {
    if (this.switching) { return; }
    const id = task.projectId ?? 'default';
    if (this.mode === 'local' && id !== this.projectId && !this.isBusy) {
      await this.switchProject(id, task);
      return;
    }
    const previous = this.snapshot();
    this.tasks = this.tasks.filter((item: StoredTask) => item.threadId !== task.threadId);
    if (previous.messages.length || previous.draft || previous.draftImages?.length) {
      this.tasks = [previous].concat(this.tasks);
    }
    this.switching = true;
    try {
      await this.displayTask(task);
      const targetBusy = (this.localTransport ? this.localTransport.isThreadRunning(task.threadId) : false) ||
        this.runningThreadIds.indexOf(task.threadId) >= 0;
      this.isBusy = targetBusy;
      const pendingApproval = this.bgApprovals.get(task.threadId);
      if (pendingApproval) {
        this.approval = pendingApproval;
        this.hasApproval = true;
        this.approvalConfirmPending = '';
        this.approvalDigestOpen = false;
        this.bgApprovals.delete(task.threadId);
      } else {
        this.hasApproval = false;
        this.approvalConfirmPending = '';
        this.approvalDigestOpen = false;
      }
      const pendingClarify = this.bgClarifications.get(task.threadId);
      if (pendingClarify) {
        this.clarification = pendingClarify;
        this.hasClarification = true;
        this.bgClarifications.delete(task.threadId);
      } else {
        this.hasClarification = false;
      }
      this.openPanel('任务对话');
    } finally {
      this.switching = false;
      this.queueSave();
      this.requestComposerFocus(40);
    }
  }

  private projectTitle(id: string): string {
    if (id === '__projectless__') { return '未绑定项目'; }
    return this.projects.find((item: StoredProject) => item.id === id)?.name ?? '本机工作区';
  }

  private async startGeneralChat(): Promise<void> {
    if (this.mode !== 'local' || this.isBusy || this.switching || !this.hydrated) { return; }
    if (this.projectId === '__projectless__') {
      await this.newTask();
      return;
    }
    const previous = this.snapshot();
    this.switching = true;
    try {
      await this.persistNow();
      await this.openLocalProject('__projectless__');
      if (previous.messages.length || previous.draft || previous.draftImages?.length) {
        this.tasks = [previous].concat(this.tasks);
      }
      this.resetTranscript();
      if (this.session) {
        await this.session.newThread();
      }
      this.openPanel('任务对话');
      await this.persistNow();
    } catch (error) {
      this.statusText = '新建通用对话失败：' + (error as Error).message;
    } finally {
      this.switching = false;
      this.requestComposerFocus(40);
    }
  }

  private async switchProject(id: string, task?: StoredTask): Promise<void> {
    if (this.mode !== 'local' || this.switching || this.isBusy || !this.hydrated) { return; }
    const preserveEmptyDraft = !task && this.messages.length === 0 && !this.checkpointState;
    const preservedComposer = preserveEmptyDraft ? this.composer : '';
    const preservedImages = preserveEmptyDraft ? this.draftImages.slice() : [];
    const previous = this.snapshot();
    this.switching = true;
    try {
      await this.persistNow();
      const target = preserveEmptyDraft
        ? undefined
        : (task ?? this.tasks.find((item: StoredTask) => (item.projectId ?? 'default') === id));
      await this.openLocalProject(id);
      if (target) {
        this.tasks = this.tasks.filter((item: StoredTask) => item.threadId !== target.threadId);
      }
      if (!preserveEmptyDraft && (previous.messages.length || previous.draft || previous.draftImages?.length)) {
        this.tasks = [previous].concat(this.tasks);
      }
      this.resetTranscript();
      if (preserveEmptyDraft) {
        this.composer = preservedComposer;
        this.draftImages = preservedImages;
        this.openPanel('任务对话');
      } else {
        if (target) { await this.displayTask(target); }
        this.openPanel(task ? '任务对话' : '项目文件');
      }
      await this.persistNow();
    } catch (error) {
      this.statusText = '切换项目失败：' + (error as Error).message;
      this.fileNotice = this.statusText;
    } finally { this.switching = false; }
  }

  private openNewProjectSheet(): void {
    if (this.mode !== 'local' || this.switching || this.isBusy || !this.hydrated) { return; }
    this.newProjectError = '';
    this.newProjectFolderPath = '';
    this.newProjectFolderUri = '';
    this.newProjectFolderName = '';
    this.newProjectBusy = false;
    this.newProjectOpen = true;
  }

  private async pickFolderForNewProject(): Promise<void> {
    if (this.newProjectBusy) { return; }
    this.newProjectError = '';
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const folder = await pickLocalFolder(context);
      if (!folder || !this.pageActive) { return; }
      this.newProjectFolderPath = folder.path;
      this.newProjectFolderUri = folder.uri;
      this.newProjectFolderName = folder.name;
    } catch (error) {
      this.newProjectError = (error as Error).message || '无法选择文件夹';
    }
  }

  private currentProjectSourcePath(): string {
    const proj = this.projects.find((item: StoredProject) => item.id === this.projectId);
    return proj?.sourcePath ?? '';
  }

  private async reauthorizeProjectFolder(): Promise<void> {
    if (this.mode !== 'local' || !this.hydrated) { return; }
    if (this.switching || this.isBusy) {
      const busyTip = '当前有任务或切换操作正在进行，请等待完成后再授权目录。';
      this.fileNotice = busyTip;
      this.statusText = busyTip;
      return;
    }
    this.switching = true;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const existingSourcePath = this.currentProjectSourcePath();
      if (existingSourcePath) {
        const directGranted = await reauthorizeDirectoryAccess(context, existingSourcePath);
        if (!this.pageActive) { return; }
        if (directGranted) {
          await this.openLocalProject(this.projectId);
          if (this.workspace && this.workspace.isExternalRoot()) {
            this.fileNotice = '已直连本机目录：' + existingSourcePath;
            this.statusText = this.fileNotice;
            await this.persistNow();
            return;
          }
        }
      }
      const folder = await pickLocalFolder(context);
      if (!folder || !this.pageActive) { return; }
      this.projects = this.projects.map((p: StoredProject): StoredProject =>
        p.id === this.projectId ? { id: p.id, name: p.name, sourcePath: folder.path, sourceUri: folder.uri } : p);
      await this.openLocalProject(this.projectId);
      if (this.workspace && !this.workspace.isExternalRoot()) {
        const result = await this.workspace.importFolder(folder.path);
        await this.loadWorkspace('/');
        this.fileNotice = result.imported > 0 ?
          '已同步 ' + result.imported + ' 个文本文件' + (result.skipped > 0 ? '（跳过 ' + result.skipped + ' 个非文本或超大项）' : '') :
          '所选目录中未找到可导入的文本文件';
      } else {
        this.fileNotice = '已直连本机目录：' + folder.path;
      }
      this.statusText = this.fileNotice;
      await this.persistNow();
    } catch (error) {
      const errMsg = '重新授权目录失败：' + (error as Error).message;
      this.fileNotice = errMsg;
      this.statusText = errMsg;
    } finally {
      this.switching = false;
    }
  }

  private async createProjectWithName(rawName: string): Promise<void> {
    const name = rawName.trim().slice(0, 80);
    if (!name || this.newProjectBusy || this.switching || this.isBusy || !this.hydrated) { return; }
    if (this.projects.some((item: StoredProject) => item.name === name)) {
      this.newProjectError = '已有同名项目，请换一个名称。';
      return;
    }
    const folderPath = this.newProjectFolderPath;
    const folderUri = this.newProjectFolderUri;
    this.newProjectBusy = true;
    this.newProjectError = '';
    try {
      const project: StoredProject = folderPath ?
        { id: 'p-' + Date.now(), name: name, sourcePath: folderPath, sourceUri: folderUri || undefined } :
        { id: 'p-' + Date.now(), name: name };
      this.projects = this.projects.concat([project]);
      this.projectNameDraft = '';
      await this.switchProject(project.id);
      if (folderPath && this.workspace && this.projectId === project.id) {
        if (this.workspace.isExternalRoot()) {
          await this.loadWorkspace('/');
          this.fileNotice = '已直连本机目录：' + folderPath;
        } else {
          const result = await this.workspace.importFolder(folderPath);
          await this.loadWorkspace('/');
          this.fileNotice = result.imported > 0 ?
            '已导入 ' + result.imported + ' 个文本文件' + (result.skipped > 0 ? '（跳过 ' + result.skipped + ' 个非文本或超大项）' : '') :
            '已创建项目（所选目录中未找到可导入的文本文件）';
        }
        this.statusText = '已新建项目「' + name + '」';
      } else {
        this.statusText = '已新建项目「' + name + '」';
      }
      this.newProjectFolderPath = '';
      this.newProjectFolderUri = '';
      this.newProjectFolderName = '';
      this.newProjectOpen = false;
      await this.persistNow();
    } catch (error) {
      this.newProjectError = '创建项目失败：' + (error as Error).message;
    } finally {
      this.newProjectBusy = false;
    }
  }

  private async createProject(): Promise<void> {
    await this.createProjectWithName(this.projectNameDraft);
  }

  private parentDirectory(): string {
    const root: string = this.mode === 'remote' ? this.workspaceRoot : '/';
    const path: string = this.workspacePath;
    if (path === root || !path.startsWith(root.endsWith('/') ? root : root + '/')) {
      return path;
    }
    const parent: string = path.substring(0, path.lastIndexOf('/'));
    return parent.length > root.length ? parent : root;
  }

  @Builder
  private projectControls() {
    Column({ space: 8 }) {
      Text('本机项目').fontSize(18).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      Flex({ wrap: FlexWrap.Wrap }) {
        ForEach(this.projects, (project: StoredProject) => {
          Button(project.name, { type: ButtonType.Normal }).height(36).fontSize(14).borderRadius(6)
            .padding({ left: 10, right: 10 }).margin({ right: 6, bottom: 6 })
            .fontColor(project.id === this.projectId ? $r('app.color.wb_accent_text') : $r('app.color.wb_text'))
            .backgroundColor(project.id === this.projectId ? $r('app.color.wb_selected') : $r('app.color.wb_surface'))
            .border({ width: 1, color: project.id === this.projectId ? $r('app.color.wb_blue') : $r('app.color.wb_border') })
            .enabled(project.id !== this.projectId && !this.isBusy && !this.switching)
            .onClick(() => { this.switchProject(project.id); });
        }, (project: StoredProject) => project.id);
      }
      Row({ space: 6 }) {
        this.smallAction('新建项目', () => { this.openNewProjectSheet(); }, !this.isBusy && !this.switching);
        this.smallAction('导入文件副本', () => { this.importDocuments(); }, !this.isBusy);
      }.width('100%');
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private projectCommandPanel() {
    Column({ space: 7 }) {
      this.smallAction(this.commandPanelOpen ? '收起项目命令' : '项目命令', () => { this.commandPanelOpen = !this.commandPanelOpen; });
      if (this.commandPanelOpen) {
        Text(LOCAL_COMMAND_HELP).fontFamily('monospace').fontSize(14).fontColor($r('app.color.wb_secondary'));
        Row({ space: 6 }) {
          TextInput({ text: this.commandInput, placeholder: '例如 wc -l "/项目说明.txt"' })
            .accessibilityText('本机项目命令').height(40).layoutWeight(1).fontSize(15).fontFamily('monospace')
            .maxLength(8192).enabled(!this.commandRunning).onChange((value: string) => { this.commandInput = value; })
            .onSubmit(() => { this.executeManualCommand(); });
          this.smallAction(this.commandRunning ? '运行中' : '运行', () => { this.executeManualCommand(); },
            !this.commandRunning && !!this.commandInput.trim());
        }.width('100%');
        if (this.commandResult) {
          Text('退出码 ' + this.commandResult.exitCode + (this.commandResult.truncated ? ' · 输出已截断' : ''))
            .fontSize(14).fontColor($r('app.color.wb_secondary'));
          if (this.commandResult.stdout || this.commandResult.stderr) {
            Scroll() {
              Text((this.commandResult.stdout ? 'stdout\n' + this.commandResult.stdout : '') +
                (this.commandResult.stderr ? 'stderr\n' + this.commandResult.stderr : '')).width('100%')
                .fontFamily('monospace').fontSize(14).copyOption(CopyOptions.LocalDevice)
                .fontColor(this.commandResult.stderr ? $r('app.color.wb_red') : $r('app.color.wb_text'));
            }.width('100%').constraintSize({ maxHeight: 200 }).padding(8).backgroundColor($r('app.color.wb_surface'));
          }
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  private async executeManualCommand(): Promise<void> {
    const workspace = this.workspace;
    if (!workspace || this.mode !== 'local' || this.commandRunning || this.switching) { return; }
    this.commandRunning = true;
    this.commandResult = undefined;
    try {
      const request = parseProjectCommand(this.commandInput);
      const result = await runProjectCommand(workspace, request.command, request.args);
      if (this.pageActive && this.mode === 'local' && this.workspace === workspace) { this.commandResult = result; }
    } catch (error) {
      if (this.workspace === workspace) {
        this.commandResult = { exitCode: 2, stdout: '', stderr: (error as Error).message, truncated: false };
      }
    } finally { if (this.workspace === workspace) { this.commandRunning = false; } }
  }

  private async runWorkspaceSearch(): Promise<void> {
    const workspace = this.workspace;
    const query = this.searchQuery.trim();
    if (!workspace || this.mode !== 'local' || this.searchRunning || !query) { return; }
    this.searchRunning = true;
    this.searchNotice = '';
    try {
      const result = await workspace.search(query, this.workspacePath, 40);
      if (this.pageActive && this.workspace === workspace) {
        this.searchMatches = result.matches;
        this.searchNotice = result.matches.length
          ? '命中 ' + result.matches.length + ' 处（扫描 ' + result.filesScanned + ' 个文件' + (result.truncated ? '，已截断' : '') + '）'
          : '未在 ' + this.workspacePath + ' 中找到匹配内容';
      }
    } catch (error) {
      if (this.workspace === workspace) {
        this.searchMatches = [];
        this.searchNotice = '搜索失败：' + (error as Error).message;
      }
    } finally { if (this.workspace === workspace) { this.searchRunning = false; } }
  }

  private async createWorkspaceFile(): Promise<void> {
    const workspace = this.workspace;
    const raw = this.newFilePathDraft.trim();
    if (!workspace || this.mode !== 'local' || this.switching || this.isBusy || !raw) { return; }
    const target = raw.startsWith('/') ? raw : (this.workspacePath === '/' ? '/' + raw : this.workspacePath + '/' + raw);
    this.switching = true;
    try {
      await workspace.createFile(target, '');
      this.newFilePathDraft = '';
      this.fileNotice = '已创建 ' + target;
      await this.loadWorkspace(this.workspacePath);
      this.selectedFilePath = target;
      this.selectedFileContent = '';
      this.renameFileDraft = target;
      this.editingFile = true;
      this.editingFileDraft = '';
      this.confirmDeletePath = '';
    } catch (error) {
      this.fileNotice = '创建文件失败：' + (error as Error).message;
    } finally { this.switching = false; }
  }

  private async saveEditedFile(): Promise<void> {
    const workspace = this.workspace;
    if (!workspace || this.mode !== 'local' || this.switching || this.isBusy || !this.selectedFilePath) { return; }
    this.switching = true;
    try {
      await workspace.replaceFile(this.selectedFilePath, this.selectedFileContent, this.editingFileDraft);
      this.selectedFileContent = this.editingFileDraft;
      this.selectedFileDigest = await this.computeTextSha256(this.selectedFileContent);
      this.editingFile = false;
      this.fileNotice = '已保存 ' + this.selectedFilePath;
    } catch (error) {
      this.fileNotice = '保存文件失败：' + (error as Error).message;
    } finally { this.switching = false; }
  }

  private async renameSelectedFile(): Promise<void> {
    const workspace = this.workspace;
    const from = this.selectedFilePath;
    const to = this.renameFileDraft.trim();
    if (!workspace || this.mode !== 'local' || this.switching || this.isBusy || !from || !to || from === to) { return; }
    this.switching = true;
    try {
      await workspace.renameFile(from, to);
      this.selectedFilePath = to;
      this.fileNotice = '已重命名 ' + from + ' → ' + to;
      await this.loadWorkspace(this.workspacePath);
    } catch (error) {
      this.fileNotice = '重命名失败：' + (error as Error).message;
    } finally { this.switching = false; }
  }

  private async deleteSelectedFile(): Promise<void> {
    const workspace = this.workspace;
    const target = this.selectedFilePath;
    if (!workspace || this.mode !== 'local' || this.switching || this.isBusy || !target) { return; }
    this.switching = true;
    try {
      await workspace.deleteFile(target);
      this.selectedFilePath = '';
      this.selectedFileContent = '';
      this.selectedFileDigest = '';
      this.renameFileDraft = '';
      this.editingFile = false;
      this.editingFileDraft = '';
      this.confirmDeletePath = '';
      this.fileNotice = '已删除 ' + target;
      await this.loadWorkspace(this.workspacePath);
    } catch (error) {
      this.fileNotice = '删除文件失败：' + (error as Error).message;
    } finally { this.switching = false; }
  }

  private async computeTextSha256(text: string): Promise<string> {
    try {
      const md = cryptoFramework.createMd('SHA256');
      const bytes = encodeUtf8(text);
      if (bytes.length > 0) {
        await md.update({ data: bytes });
      }
      const digest = await md.digest();
      let hex = '';
      for (let i = 0; i < digest.data.length; i++) {
        hex += digest.data[i].toString(16).padStart(2, '0');
      }
      return 'sha256:' + hex;
    } catch (_) {
      return '';
    }
  }

  @Builder
  private changeEvidenceCard() {
    Column({ space: 8 }) {
      Text('变更证据（三阶段追踪）').fontSize(16).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      Flex({ wrap: FlexWrap.Wrap }) {
        Column({ space: 4 }) {
          Text('建议变更').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_muted'));
          Text(this.checkpointState?.pending ?
            this.checkpointState.pending.tool + ' ' + this.checkpointState.pending.path : '无待落盘意图')
            .fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_text'));
        }.width('32%').padding(8).backgroundColor($r('app.color.wb_canvas')).borderRadius(6).margin({ right: 6, bottom: 6 });

        Column({ space: 4 }) {
          Text('已执行变更').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_muted'));
          Text(this.executedChangeSummary()).fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_text'));
        }.width('32%').padding(8).backgroundColor($r('app.color.wb_canvas')).borderRadius(6).margin({ right: 6, bottom: 6 });

        Column({ space: 4 }) {
          Text('已验证变更').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_muted'));
          Text(this.verifiedChangeSummary()).fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_green'));
        }.width('32%').padding(8).backgroundColor($r('app.color.wb_canvas')).borderRadius(6).margin({ bottom: 6 });
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
      .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
  }

  private executedChangeSummary(): string {
    const receipts = this.checkpointState?.receipts ?? [];
    const writes = receipts.filter((r: LocalRunReceipt) =>
      r.tool === 'create_file' || r.tool === 'edit_file' || r.tool === 'delete_file' || r.tool === 'rename_file');
    if (writes.length === 0) { return '暂无文件写入记录'; }
    return writes.map((r: LocalRunReceipt) => r.tool + ' ' + r.path).slice(-3).join('\n');
  }

  private verifiedChangeSummary(): string {
    const receipts = this.checkpointState?.receipts ?? [];
    const checks = receipts.filter((r: LocalRunReceipt) =>
      r.status === 'ok' && (r.tool === 'command_check_js' || r.tool === 'command_check_json' || r.tool === 'command_npm'));
    if (checks.length === 0) { return '暂无通过的校验项'; }
    return checks.map((r: LocalRunReceipt) => '✓ ' + r.tool + ' ' + r.path).slice(-3).join('\n');
  }

  @Builder
  private buildWorkspacePanel() {
    Column({ space: 12 }) {
      if (this.mode === 'local') {
        this.projectControls();
        this.projectCommandPanel();
        this.changeEvidenceCard();
        Column({ space: 6 }) {
          Text('跨文件搜索与新建').fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          Row({ space: 6 }) {
            TextInput({ text: this.searchQuery, placeholder: '在当前目录及子目录中搜索文本' })
              .height(40).layoutWeight(1).fontSize(15).maxLength(256)
              .onChange((value: string) => { this.searchQuery = value; })
              .onSubmit(() => { this.runWorkspaceSearch(); });
            this.smallAction(this.searchRunning ? '搜索中' : '搜索', () => { this.runWorkspaceSearch(); },
              !this.searchRunning && !!this.searchQuery.trim());
          }.width('100%');
          if (this.searchNotice) {
            Text(this.searchNotice).fontSize(14).fontColor($r('app.color.wb_secondary'));
          }
          if (this.searchMatches.length) {
            Column({ space: 3 }) {
              ForEach(this.searchMatches, (match: WorkspaceSearchMatch) => {
                Button({ type: ButtonType.Normal }) {
                  Column({ space: 2 }) {
                    Text(match.path + ':' + match.line).fontSize(14).fontWeight(FontWeight.Medium)
                      .fontFamily('monospace').fontColor($r('app.color.wb_accent_text'));
                    Text(match.text).fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_secondary'))
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
                  }.width('100%').alignItems(HorizontalAlign.Start);
                }.width('100%').padding(8).borderRadius(5).backgroundColor($r('app.color.wb_surface'))
                  .border({ width: 1, color: $r('app.color.wb_soft_border') })
                  .onClick(() => {
                    this.loadFile({
                      path: match.path,
                      fileName: match.path.substring(match.path.lastIndexOf('/') + 1),
                      isDirectory: false,
                      isFile: true
                    });
                  });
              }, (match: WorkspaceSearchMatch) => match.path + ':' + match.line + ':' + match.text.length);
            }.width('100%');
          }
          Row({ space: 6 }) {
            TextInput({ text: this.newFilePathDraft, placeholder: '新建文件路径，例如 /notes.md' })
              .height(40).layoutWeight(1).fontSize(15).fontFamily('monospace').maxLength(256)
              .onChange((value: string) => { this.newFilePathDraft = value; })
              .onSubmit(() => { this.createWorkspaceFile(); });
            this.smallAction('新建文件', () => { this.createWorkspaceFile(); },
              !this.isBusy && !!this.newFilePathDraft.trim());
          }.width('100%');
        }.width('100%').alignItems(HorizontalAlign.Start);
      }
      if (this.fileNotice) { this.pageNotice(this.fileNotice); }
      if (this.mode === 'local' && this.currentProjectSourcePath() && !this.workspaceExternalActive) {
        Row({ space: 8 }) {
          Text('原目录：' + this.currentProjectSourcePath()).fontSize(13).fontColor($r('app.color.wb_muted'))
            .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
          this.smallAction('重新授权目录', () => { this.reauthorizeProjectFolder(); }, !this.isBusy && !this.switching);
        }.width('100%').alignItems(VerticalAlign.Center);
      }
      Text('工作区').fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_muted'));
      Row({ space: 8 }) {
        Column({ space: 4 }) {
          Text(this.workspaceRoot).fontSize(22).fontWeight(FontWeight.Bold).fontColor($r('app.color.wb_text'));
          Text(this.workspacePath).fontSize(13).fontFamily('monospace').fontColor($r('app.color.wb_muted'))
            .copyOption(CopyOptions.InApp);
        }.alignItems(HorizontalAlign.Start).layoutWeight(1);
        if (this.parentDirectory() !== this.workspacePath) {
          Button({ type: ButtonType.Normal }) {
            this.icon('chevron-left', 16, $r('app.color.wb_secondary'));
          }.width(38).height(38).padding(0).borderRadius(6).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_border') }).accessibilityText('返回上级')
            .onClick(() => {
              this.selectedFileContent = '';
              this.selectedFilePath = '';
              this.selectedFileDigest = '';
              this.loadWorkspace(this.parentDirectory());
            });
        }
        Button({ type: ButtonType.Normal }) {
          this.icon('refresh', 16, $r('app.color.wb_secondary'));
        }.width(38).height(38).padding(0).borderRadius(6).backgroundColor($r('app.color.wb_surface'))
          .border({ width: 1, color: $r('app.color.wb_border') }).accessibilityText('刷新目录')
          .onClick(() => this.loadWorkspace(this.workspacePath));
      }.width('100%');
      Divider().color($r('app.color.wb_border'));
      Column({ space: 2 }) {
        if (this.workspaceEntries.length === 0) {
          Text(this.connectionState === ConnectionState.Connected ? '此目录为空' : this.statusText)
            .fontSize(14).fontColor($r('app.color.wb_muted')).padding(8);
        }
        ForEach(this.workspaceEntries, (entry: WorkspaceEntry) => {
          Button({ type: ButtonType.Normal }) {
            Row({ space: 8 }) {
              this.icon(entry.isDirectory ? 'folder' : 'file', 15, $r('app.color.wb_secondary'));
              Text(entry.fileName).layoutWeight(1).fontSize(15).fontColor($r('app.color.wb_text'))
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
              if (entry.isDirectory) {
                this.icon('chevron-right', 14, $r('app.color.wb_muted'));
              }
            }.width('100%');
          }.width('100%').height(42).borderRadius(4).padding({ left: 8, right: 8 })
            .backgroundColor(this.selectedFilePath === entry.path ? $r('app.color.wb_selected') : Color.Transparent)
            .accessibilityText(entry.fileName).onClick(() => this.openWorkspaceEntry(entry));
        }, (entry: WorkspaceEntry) => entry.path);
      }.width('100%').alignItems(HorizontalAlign.Start);

      if (this.mode === 'local' && this.selectedFilePath) {
        Flex({ wrap: FlexWrap.Wrap }) {
          if (!this.editingFile) {
            this.smallAction('编辑此文件', () => {
              this.editingFileDraft = this.selectedFileContent;
              this.editingFile = true;
              this.confirmDeletePath = '';
            }, !this.isBusy);
          } else {
            this.smallAction('保存修改', () => { this.saveEditedFile(); }, !this.isBusy);
            Row().width(6);
            this.smallAction('取消编辑', () => { this.editingFile = false; });
          }
          Row().width(6);
          this.smallAction('导出此文件', () => { this.exportContent(false); });
          Row().width(6);
          if (this.confirmDeletePath === this.selectedFilePath) {
            this.smallAction('确认删除', () => { this.deleteSelectedFile(); }, !this.isBusy);
            Row().width(6);
            this.smallAction('取消', () => { this.confirmDeletePath = ''; });
          } else {
            this.smallAction('删除此文件', () => { this.confirmDeletePath = this.selectedFilePath; }, !this.isBusy);
          }
        }
        Row({ space: 6 }) {
          TextInput({ text: this.renameFileDraft, placeholder: '重命名路径，例如 /renamed.md' })
            .height(38).layoutWeight(1).fontSize(14).fontFamily('monospace')
            .onChange((val: string) => { this.renameFileDraft = val; });
          this.smallAction('重命名', () => { this.renameSelectedFile(); },
            !this.isBusy && !!this.renameFileDraft.trim() && this.renameFileDraft.trim() !== this.selectedFilePath);
        }.width('100%');
      }

      if (this.selectedFilePath.length > 0) {
        Divider().color($r('app.color.wb_soft_border'));
        Column({ space: 6 }) {
          Text(this.editingFile ? '编辑文件' : '只读预览').fontSize(12).fontColor($r('app.color.wb_muted')).fontWeight(FontWeight.Medium);
          Text(this.selectedFilePath + ' · ' + formatBytes(this.selectedFileContent.length))
            .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
          if (this.selectedFileDigest) {
            Text('文件校验摘要  ' + this.selectedFileDigest.slice(0, 36) + '…')
              .fontSize(12).fontFamily('monospace').fontColor($r('app.color.wb_muted'))
              .copyOption(CopyOptions.LocalDevice);
          }
          if (this.editingFile) {
            TextArea({ text: this.editingFileDraft })
              .width('100%').constraintSize({ minHeight: 220 }).fontSize(14).fontFamily('monospace')
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_blue'), radius: 5 }).padding(10)
              .onChange((value: string) => { this.editingFileDraft = value; });
          } else {
            Text(this.selectedFileContent).width('100%').fontSize(14).fontColor($r('app.color.wb_text'))
              .fontFamily('monospace').lineHeight(23).copyOption(CopyOptions.InApp).padding(10)
              .backgroundColor($r('app.color.wb_canvas')).borderRadius(5)
              .border({ width: 1, color: $r('app.color.wb_soft_border') });
          }
        }.width('100%').alignItems(HorizontalAlign.Start);
      }
    }.width('100%').alignItems(HorizontalAlign.Start);
  }

  @Builder
  private recoveryActions(state: LocalRunState) {
    Column({ space: 8 }) {
      Text('任务断点').fontSize(17).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'));
      Text('当前阶段 · ' + (state.phase === 'route' ? '角色分配' : state.phase === 'plan' ? '规划' :
        state.phase === 'review' ? '复核' : '执行') + '　已记录 ' + state.receipts.length + ' 项操作')
        .fontSize(15).fontColor($r('app.color.wb_secondary'));
      if (state.pending) {
        Text('上次写入的结果待核对。\n' + state.pending.tool + '　' + state.pending.path)
          .fontSize(15).fontColor($r('app.color.wb_text')).copyOption(CopyOptions.LocalDevice);
      }
      Flex({ wrap: FlexWrap.Wrap }) {
        if (state.pending) {
          if (state.pending.expectedHash || state.pending.tool === 'delete_file') {
            this.smallAction('核对写入并继续', () => { this.updateCheckpoint(state, true); },
              !this.switching && !this.checkpointLoading);
            Row().width(6);
          }
          this.smallAction('查看项目文件', () => this.openPanel('项目文件'));
          Row().width(6);
        } else {
          this.smallAction('从断点继续', () => { this.sendPrompt(false, state); }, !this.switching && !this.checkpointLoading);
          Row().width(6);
        }
        this.smallAction('降级强制续跑', () => { this.forceResumeCheckpoint(state); }, !this.switching && !this.checkpointLoading);
        Row().width(6);
        this.smallAction('放弃断点', () => { this.updateCheckpoint(state, false); }, !this.switching && !this.checkpointLoading);
      }
    }.width('100%').padding(12).alignItems(HorizontalAlign.Start).backgroundColor($r('app.color.wb_warning_bg'))
      .border({ width: 1, color: $r('app.color.wb_amber'), radius: 6 });
  }

  private groupedTimelineEntries(): TimelineEntry[] {
    const visible = this.focusedRunId ?
      this.messages.filter((m: ChatMessage) => !m.runId || m.runId === this.focusedRunId) :
      this.messages;
    const msgMap: Map<string, ChatMessage> = new Map<string, ChatMessage>();
    const inputs: HarmonyTimelineMessageInput[] = [];
    for (let i = 0; i < visible.length; i += 1) {
      const m = visible[i];
      msgMap.set(m.id, m);
      inputs.push({
        id: m.id,
        role: m.role,
        text: m.text,
        title: m.title,
        status: m.status,
        thinkingText: m.thinkingText,
        thinkingDurationMs: m.thinkingDurationMs,
        toolName: m.toolName,
        createdAtMs: m.createdAtMs,
        runId: m.runId,
        durationMs: m.durationMs,
        outcomeClass: m.outcomeClass,
        errorCode: m.errorCode,
        subagentLabel: m.subagentLabel,
        networkTarget: m.networkTarget
      });
    }
    const awaitingToolId = this.hasApproval && this.activeToolIds.length > 0
      ? this.activeToolIds[this.activeToolIds.length - 1]
      : '';
    const grouped: HarmonyTimelineGroupEntry[] = groupHarmonyTimelineEntries(inputs, {
      liveTaskActive: this.isBusy,
      activeToolIds: this.activeToolIds,
      activeThinkingId: this.activeThinkingId,
      awaitingApprovalToolId: awaitingToolId,
      expandedGroupKeys: this.expandedToolGroups,
      collapsedGroupKeys: this.collapsedToolGroups,
      expandedThinkingIds: this.expandedThinkingIds,
      collapsedThinkingIds: this.collapsedThinkingIds,
      expandedSingleToolIds: this.expandedSingleToolIds,
      collapsedSingleToolIds: this.collapsedSingleToolIds
    });
    const out: TimelineEntry[] = [];
    for (let g = 0; g < grouped.length; g += 1) {
      const entry = grouped[g];
      if (entry.isGroup && entry.groupItems) {
        const items: ChatMessage[] = [];
        let innerExpandKey = '';
        for (let k = 0; k < entry.groupItems.length; k += 1) {
          const gItem = entry.groupItems[k];
          const orig = msgMap.get(gItem.sourceMessageId ?? gItem.id);
          if (orig) {
            if (gItem.sourceMessageId) {
              const synth: ChatMessage = {
                id: gItem.id,
                role: MessageRole.Assistant,
                title: orig.title,
                text: '',
                thinkingText: gItem.thinkingText,
                thinkingDurationMs: gItem.thinkingDurationMs,
                runId: orig.runId
              };
              items.push(synth);
              innerExpandKey += this.expandedThinkingIds.includes(synth.id) ? '1' : '0';
            } else {
              items.push(orig);
              innerExpandKey += orig.role === MessageRole.Assistant
                ? (this.expandedThinkingIds.includes(orig.id) ? '1' : '0')
                : (this.expandedToolIds.includes(orig.id) ? '1' : '0');
            }
          }
        }
        out.push({
          id: entry.id + ':' + innerExpandKey,
          isGroup: true,
          groupKey: entry.groupKey,
          groupExpanded: entry.groupExpanded,
          groupAutoOpen: entry.groupAutoOpen,
          groupActive: entry.groupActive,
          awaitingApproval: entry.awaitingApproval,
          groupStatus: entry.groupStatus,
          groupSummary: entry.groupSummary,
          stepProgressLabel: entry.stepProgressLabel,
          groupItems: items,
          failedCount: entry.failedCount,
          expectedMissCount: entry.expectedMissCount,
          blockedCount: entry.blockedCount
        });
      } else if (entry.messageId) {
        const orig = msgMap.get(entry.messageId);
        if (orig) {
          out.push({
            id: entry.id + ':' + (this.expandedToolIds.includes(orig.id) ? '1' : '0'),
            isGroup: false,
            message: orig,
            hideThinking: entry.hideThinking
          });
        }
      }
    }
    return out;
  }

  private isToolActive(message: ChatMessage): boolean {
    if (!this.isBusy) { return false; }
    return this.activeToolIds.includes(message.id);
  }

  private isSingleToolExpanded(message: ChatMessage): boolean {
    if (this.isToolActive(message)) {
      return !this.collapsedSingleToolIds.includes(message.id);
    }
    return this.expandedSingleToolIds.includes(message.id);
  }

  private startActiveTool(toolId: string): void {
    if (!toolId) { return; }
    if (!this.activeToolIds.includes(toolId)) {
      this.activeToolIds = this.activeToolIds.concat([toolId]);
    }
  }

  private finishActiveTool(toolId: string): void {
    if (toolId && this.activeToolIds.includes(toolId)) {
      this.activeToolIds = this.activeToolIds.filter((id: string) => id !== toolId);
    }
    if (toolId && this.activeToolId === toolId) {
      this.activeToolId = '';
    }
  }

  private finishActiveTools(): void {
    if (this.activeToolIds.length > 0) {
      this.activeToolIds = [];
    }
    this.activeToolId = '';
  }

  private extractThinkingBody(item: ChatMessage): string {
    const parts: string[] = [];
    const field = (item.thinkingText ?? '').trim();
    if (field.length > 0) { parts.push(field); }
    const inline = splitInlineThinking(item.text).thinking.trim();
    if (inline.length > 0) { parts.push(inline); }
    return parts.join('\n\n');
  }

  private thinkingPreviewLine(text: string): string {
    const lines = text.split('\n');
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        return trimmed.length > 52 ? trimmed.slice(0, 52) + '…' : trimmed;
      }
    }
    return '';
  }

  private toolPreviewLine(text: string): string {
    const lines = text.split('\n');
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        return trimmed.length > 48 ? trimmed.slice(0, 48) + '…' : trimmed;
      }
    }
    return '';
  }

  private singleToolSummary(message: ChatMessage): string {
    const label = message.toolName ? toolActionLabel(message.toolName) : (message.title ?? '工具调用');
    const preview = this.toolPreviewLine(message.text);
    const dur = formatToolStepDuration(message.durationMs);
    const durSuffix = dur ? ' (' + dur + ')' : '';
    const prefix = this.isToolActive(message) ?
      (label.startsWith('正在') ? label : '正在' + label) :
      ((message.status === 'error' || message.status === 'failed') ? '失败 · ' : '已完成 · ') + label + durSuffix;
    return preview ? prefix + ' · ' + preview : prefix;
  }

  private collectWebSourcesForAssistant(message: ChatMessage): WebSourceEntry[] {
    if (message.role !== MessageRole.Assistant) { return []; }
    const idx = this.messages.findIndex((m: ChatMessage) => m.id === message.id);
    if (idx < 0) { return []; }
    const turnTools: TurnToolSourceInput[] = [];
    for (let i = idx - 1; i >= 0; i -= 1) {
      const prev = this.messages[i];
      if (prev.role === MessageRole.User) { break; }
      if (prev.role === MessageRole.Tool) {
        const sources: ToolWebSource[] = prev.webSources ? prev.webSources.map((s): ToolWebSource => {
          return { url: s.url, title: s.title };
        }) : [];
        turnTools.push({
          toolName: prev.toolName,
          networkTarget: prev.networkTarget,
          webSources: sources
        });
      }
    }
    return collectTurnWebSources(message.text, turnTools);
  }

  private collectDeliverablesForAssistant(message: ChatMessage): DeliverableArtifact[] {
    if (message.role !== MessageRole.Assistant) { return []; }
    const idx = this.messages.findIndex((m: ChatMessage) => m.id === message.id);
    if (idx < 0) { return []; }
    const touches: string[] = [];
    for (let i = idx - 1; i >= 0; i -= 1) {
      const prev = this.messages[i];
      if (prev.role === MessageRole.User) { break; }
      if (prev.role === MessageRole.Tool && (prev.toolName === 'create_file' || prev.toolName === 'edit_file')) {
        const m = /(?:创建新文件|编辑文件)\s+(\/[^\s\n]+)/.exec(prev.text);
        if (m) { touches.push(m[1]); }
      }
    }
    return extractDeliverableArtifacts(message.text, touches);
  }

  private async previewDeliverablePath(rawPath: string): Promise<void> {
    const virtualPath = rawPath.startsWith('/') ? rawPath : '/' + rawPath;
    const slash = virtualPath.lastIndexOf('/');
    const fileName = slash >= 0 ? virtualPath.slice(slash + 1) : virtualPath;
    this.openPanel('项目文件');
    await this.loadFile({ path: virtualPath, fileName: fileName, isDirectory: false, isFile: true });
  }

  private async regenerateFromAssistantMessage(assistantMsgId: string): Promise<void> {
    if (this.isBusy || this.switching) { return; }
    const idx = this.messages.findIndex((m: ChatMessage) => m.id === assistantMsgId);
    if (idx <= 0) { return; }
    let userIdx = idx - 1;
    while (userIdx >= 0 && this.messages[userIdx].role !== MessageRole.User) {
      userIdx -= 1;
    }
    if (userIdx < 0) { return; }
    const userMsg = this.messages[userIdx];
    this.composer = userMsg.text;
    this.draftImages = userMsg.images ? userMsg.images.slice() : [];
    this.messages = this.messages.slice(0, userIdx);
    this.queueSave();
    await this.sendPrompt(false);
  }

  private sessionToolBreakdownText(): string {
    const toolMsgs: SessionToolMessageInput[] = [];
    for (let i = 0; i < this.messages.length; i += 1) {
      if (this.messages[i].role === MessageRole.Tool) {
        toolMsgs.push({ toolName: this.messages[i].toolName, status: this.messages[i].status });
      }
    }
    const entries: ToolBreakdownEntry[] = collectSessionToolBreakdown(toolMsgs);
    if (entries.length === 0) { return ''; }
    const top = entries.slice(0, 5).map((e: ToolBreakdownEntry): string =>
      e.toolName + ' ×' + e.calls + (e.failures > 0 ? ' (' + e.failures + ' 失败)' : ''));
    return '\n工具分布：' + top.join(' · ');
  }

  private toggleToolGroup(groupKey: string, autoOpen: boolean): void {
    if (autoOpen) {
      if (this.collapsedToolGroups.includes(groupKey)) {
        this.collapsedToolGroups = this.collapsedToolGroups.filter((id: string) => id !== groupKey);
      } else {
        this.collapsedToolGroups = this.collapsedToolGroups.concat([groupKey]);
      }
      return;
    }
    if (this.expandedToolGroups.includes(groupKey)) {
      this.expandedToolGroups = this.expandedToolGroups.filter((id: string) => id !== groupKey);
    } else {
      this.expandedToolGroups = this.expandedToolGroups.concat([groupKey]);
    }
  }

  private toggleSingleTool(messageId: string): void {
    const target = this.messages.find((m: ChatMessage) => m.id === messageId);
    if (target && this.isToolActive(target)) {
      if (this.collapsedSingleToolIds.includes(messageId)) {
        this.collapsedSingleToolIds = this.collapsedSingleToolIds.filter((id: string) => id !== messageId);
      } else {
        this.collapsedSingleToolIds = this.collapsedSingleToolIds.concat([messageId]);
      }
      return;
    }
    if (this.expandedSingleToolIds.includes(messageId)) {
      this.expandedSingleToolIds = this.expandedSingleToolIds.filter((id: string) => id !== messageId);
    } else {
      this.expandedSingleToolIds = this.expandedSingleToolIds.concat([messageId]);
    }
  }

  private isThinkingActive(message: ChatMessage): boolean {
    if (!this.isBusy) { return false; }
    if (this.activeThinkingId === message.id) { return true; }
    return message.id === this.activeAssistantId && splitInlineThinking(message.text).inThinking;
  }

  private isThinkingExpanded(message: ChatMessage): boolean {
    if (this.isThinkingActive(message)) {
      return !this.collapsedThinkingIds.includes(message.id);
    }
    return this.expandedThinkingIds.includes(message.id);
  }

  private finishActiveThinking(): void {
    if (this.activeThinkingId) {
      this.activeThinkingId = '';
    }
    this.thinkingStartMs = 0;
  }

  private toggleThinking(messageId: string): void {
    const target = this.messages.find((m: ChatMessage) => m.id === messageId);
    if (target && this.isThinkingActive(target)) {
      if (this.collapsedThinkingIds.includes(messageId)) {
        this.collapsedThinkingIds = this.collapsedThinkingIds.filter((id: string) => id !== messageId);
      } else {
        this.collapsedThinkingIds = this.collapsedThinkingIds.concat([messageId]);
      }
      return;
    }
    if (this.expandedThinkingIds.includes(messageId)) {
      this.expandedThinkingIds = this.expandedThinkingIds.filter((id: string) => id !== messageId);
    } else {
      this.expandedThinkingIds = this.expandedThinkingIds.concat([messageId]);
    }
  }

  private toggleToolOutput(messageId: string): void {
    if (this.expandedToolIds.includes(messageId)) {
      this.expandedToolIds = this.expandedToolIds.filter((id: string) => id !== messageId);
    } else {
      this.expandedToolIds = this.expandedToolIds.concat([messageId]);
    }
  }

  private isLongToolOutput(text: string): boolean {
    return text.length > 600 || text.split('\n').length > 14;
  }

  private toolDisplayText(message: ChatMessage): string {
    if (!this.isLongToolOutput(message.text) || this.expandedToolIds.includes(message.id)) {
      return message.text;
    }
    const lines = message.text.split('\n');
    let preview = lines.slice(0, 12).join('\n');
    if (preview.length > 600) {
      preview = preview.slice(0, 600);
    }
    return preview + '\n…（已折叠，共 ' + lines.length + ' 行）';
  }

  private requestComposerFocus(delayMs: number = 0): void {
    const run = (): void => {
      if (this.compactLayout || !this.pageActive || this.switching || this.settingsOpen || this.accessSheetOpen ||
        this.projectPickerOpen || this.newProjectOpen || this.budgetSheetOpen || this.renamingProjectId !== '') {
        return;
      }
      try {
        this.getUIContext().getFocusController().requestFocus('task-input');
      } catch (_) {}
    };
    if (this.restoreComposerFocusTimer >= 0) {
      clearTimeout(this.restoreComposerFocusTimer);
      this.restoreComposerFocusTimer = -1;
    }
    if (delayMs <= 0) {
      run();
      return;
    }
    this.restoreComposerFocusTimer = setTimeout(() => {
      this.restoreComposerFocusTimer = -1;
      run();
    }, delayMs);
  }

  private isUserScrollSource(source: ScrollSource): boolean {
    return source === ScrollSource.DRAG ||
      source === ScrollSource.FLING ||
      source === ScrollSource.SCROLL_BAR ||
      source === ScrollSource.SCROLL_BAR_FLING ||
      source === ScrollSource.OTHER_USER_INPUT;
  }

  private performScrollToBottom(): void {
    if (!this.pageActive || !this.transcriptAutoScroll) {
      return;
    }
    if (this.programmaticScrollResetTimer >= 0) {
      clearTimeout(this.programmaticScrollResetTimer);
      this.programmaticScrollResetTimer = -1;
    }
    this.isProgrammaticScroll = true;
    try {
      this.transcriptScroller.scrollEdge(Edge.Bottom);
    } catch (_) {}
    this.programmaticScrollResetTimer = setTimeout(() => {
      this.programmaticScrollResetTimer = -1;
      this.isProgrammaticScroll = false;
    }, 160);
  }

  private scheduleScrollToBottom(force: boolean = false): void {
    if (force) {
      this.transcriptAutoScroll = true;
    }
    if (!this.transcriptAutoScroll) {
      return;
    }
    if (this.scrollBottomTimer >= 0) {
      if (!force) {
        return;
      }
      clearTimeout(this.scrollBottomTimer);
      this.scrollBottomTimer = -1;
    }
    const delayMs = force ? 16 : 32;
    this.scrollBottomTimer = setTimeout(() => {
      this.scrollBottomTimer = -1;
      this.performScrollToBottom();
    }, delayMs);
  }

  @Builder
  private buildTranscript() {
    Scroll(this.transcriptScroller) {
      Column({ space: 12 }) {
        if (this.routeFailureText) {
          Row({ space: 8 }) {
            Text(this.routeFailureText).fontSize(14).fontColor($r('app.color.wb_red')).layoutWeight(1);
            this.smallAction('查看原因', () => this.showSettings('routing'));
          }.width('100%').padding(10).backgroundColor($r('app.color.wb_warning_bg'))
            .border({ width: 1, color: $r('app.color.wb_red'), radius: 6 });
        }
        if (this.mode === 'local' && !this.model && !this.switching && this.hydrated) {
          this.actionRow('配置模型', '前往工作台设置连接自己的模型服务，即可开始本机任务', () => this.showSettings('model'));
        } else if (this.mode === 'local' && !this.hydrated && !this.switching) {
          this.actionRow('重新加载本机工作台', this.statusText, () => { this.restoreLocalWorkbench(); });
        }
        if (this.mode === 'local' && this.hydrated && !this.switching &&
          this.currentProjectSourcePath() && !this.workspaceExternalActive) {
          this.actionRow('授权直连原目录',
            '当前项目正在使用本地副本（未直连 ' + this.currentProjectSourcePath() + '），点击授权后可直接读取 .git 配置并同步代码',
            () => { this.reauthorizeProjectFolder(); });
          if (this.fileNotice.startsWith('重新授权目录失败')) {
            this.pageNotice(this.fileNotice);
          }
        }
        if (this.messages.length > 0) {
          Column() {
            ForEach(this.groupedTimelineEntries(), (entry: TimelineEntry) => {
              if (entry.isGroup && entry.groupItems) {
                this.buildToolGroup(entry.groupKey ?? entry.id, entry.groupSummary ?? '',
                  entry.stepProgressLabel ?? '', entry.groupItems,
                  entry.groupExpanded === true, entry.groupAutoOpen === true);
              } else if (entry.message) {
                this.buildMessage(entry.message, entry.hideThinking === true);
              }
            }, (entry: TimelineEntry) => entry.id);
          }.width('100%').padding({ left: this.compactLayout ? 0 : 15 });
        }
        // Long approvals and recovery details scroll with the conversation, not the input bar.
        if (this.compactLayout) { this.pendingActions(); }
      }.width('100%').constraintSize({ maxWidth: 860 }).alignItems(HorizontalAlign.Start);
    }.layoutWeight(1).width('100%').align(Alignment.Top)
      .padding({ left: this.availableWidth <= 760 ? 12 : 20, right: this.availableWidth <= 760 ? 12 : 20,
        top: this.availableWidth <= 760 ? 16 : 22, bottom: 28 })
      .scrollBar(BarState.Auto).backgroundColor($r('app.color.wb_canvas'))
      .onWillScroll((_xOffset: number, yOffset: number, _scrollState: ScrollState, scrollSource: ScrollSource) => {
        if (!this.isProgrammaticScroll && yOffset < -2 && this.isUserScrollSource(scrollSource)) {
          this.transcriptAutoScroll = false;
        }
      })
      .onScrollEdge((side: Edge) => {
        if (side === Edge.Bottom) {
          this.transcriptAutoScroll = true;
        }
      })
      .onScrollStop(() => {
        try {
          if (this.transcriptScroller.isAtEnd()) {
            this.transcriptAutoScroll = true;
          }
        } catch (_) {}
      });
  }

  @Builder
  private buildToolGroup(groupKey: string, summary: string, stepProgressLabel: string, items: ChatMessage[],
    expanded: boolean, autoOpen: boolean) {
    Column({ space: 6 }) {
      Row({ space: 8 }) {
        this.icon('terminal', 14, $r('app.color.wb_secondary'));
        Text(summary).fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
        if (stepProgressLabel) {
          Text(stepProgressLabel)
            .fontSize(11).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text'))
            .padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(4)
            .backgroundColor($r('app.color.wb_selected'));
        }
        Text(expanded ? '收起' : '展开详情')
          .fontSize(13).fontColor($r('app.color.wb_accent_text'));
      }.width('100%').padding(10).borderRadius(6)
        .backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border') })
        .onClick(() => this.toggleToolGroup(groupKey, autoOpen));

      if (expanded) {
        Column({ space: 6 }) {
          ForEach(items, (item: ChatMessage) => {
            if (item.role === MessageRole.Assistant) {
              Column({ space: 4 }) {
                Row({ space: 6 }) {
                  Text('已思考过程' + (item.thinkingDurationMs && item.thinkingDurationMs >= 1000
                    ? ('（' + Math.round(item.thinkingDurationMs / 1000) + ' 秒）') : ''))
                    .fontSize(12).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text'));
                  if (this.thinkingPreviewLine(this.extractThinkingBody(item))) {
                    Text(this.thinkingPreviewLine(this.extractThinkingBody(item)))
                      .fontSize(12).fontColor($r('app.color.wb_muted'))
                      .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
                  } else {
                    Blank();
                  }
                  Text(this.isThinkingExpanded(item) ? '收起' : '展开')
                    .fontSize(12).fontColor($r('app.color.wb_accent_text'));
                }.width('100%').padding({ top: 4, bottom: 4, left: 6, right: 6 })
                  .borderRadius(4).backgroundColor($r('app.color.wb_surface'))
                  .onClick(() => { this.toggleThinking(item.id); });
                if (this.isThinkingExpanded(item)) {
                  Text(this.extractThinkingBody(item))
                    .width('100%').padding(8).fontSize(13).lineHeight(20)
                    .fontColor($r('app.color.wb_secondary')).copyOption(CopyOptions.LocalDevice)
                    .backgroundColor($r('app.color.wb_canvas'))
                    .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 5 });
                }
              }.width('100%').alignItems(HorizontalAlign.Start);
            } else {
              Column({ space: 4 }) {
                Row({ space: 6 }) {
                  Text(item.title ?? '工具调用').fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_secondary')).layoutWeight(1);
                  if (item.outcomeClass === TOOL_OUTCOME_EXPECTED_MISS) {
                    Text('未命中').fontSize(11).fontColor($r('app.color.wb_muted'));
                  } else if (item.outcomeClass === TOOL_OUTCOME_BLOCKED) {
                    Text('已拦截').fontSize(11).fontColor($r('app.color.wb_amber'));
                  } else if (item.outcomeClass === TOOL_OUTCOME_HARD_FAILURE) {
                    Text('失败').fontSize(11).fontColor($r('app.color.wb_red'));
                  }
                }.width('100%');
                Text(this.toolDisplayText(item)).width('100%').padding(8).fontFamily('monospace')
                  .fontSize(13).lineHeight(21).fontColor($r('app.color.wb_text')).copyOption(CopyOptions.LocalDevice)
                  .backgroundColor($r('app.color.wb_canvas'))
                  .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 5 });
                if (this.isLongToolOutput(item.text)) {
                  Row() {
                    Text(this.expandedToolIds.includes(item.id) ? '收起输出' : '展开全部输出')
                      .fontSize(12).fontColor($r('app.color.wb_accent_text'))
                      .onClick(() => { this.toggleToolOutput(item.id); });
                  }.width('100%').justifyContent(FlexAlign.End);
                }
              }.width('100%').alignItems(HorizontalAlign.Start);
            }
          }, (item: ChatMessage) => item.id + ':' + item.text.length + ':' + (item.thinkingText?.length ?? 0) +
            ':' + (this.expandedToolIds.includes(item.id) ? '1' : '0') +
            ':' + (this.expandedThinkingIds.includes(item.id) ? '1' : '0'));
        }.width('100%').padding({ left: 10 });
      }
    }.width('100%').padding({ top: 8, bottom: 8, left: 12 })
      .border({ width: { left: 1 }, color: $r('app.color.wb_border') });
  }

  @Builder
  private buildMessage(message: ChatMessage, hideThinking: boolean = false) {
    Row({ space: this.availableWidth <= 760 ? 9 : 13 }) {
      Row() {
        this.icon(message.role === MessageRole.User ? 'user' : message.role === MessageRole.Tool ? 'terminal' :
          message.role === MessageRole.System ? 'alert' : 'bot', 16,
          message.role === MessageRole.User ? $r('app.color.wb_accent_text') :
          message.role === MessageRole.System ? $r('app.color.wb_red') : $r('app.color.wb_secondary'));
      }.width(31).height(31).justifyContent(FlexAlign.Center)
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 16 })
        .backgroundColor(message.role === MessageRole.User ? $r('app.color.wb_user_bg') : $r('app.color.wb_surface'))
        .margin({ left: -16 });

      Column({ space: 6 }) {
        Text(message.role === MessageRole.User ? '你' :
          (message.title ?? (message.role === MessageRole.System ? '系统' : 'dda')))
          .fontSize(13).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_secondary'));
        if (message.images?.length) {
          ForEach(message.images, (attachment: ImageAttachment) => {
            Row({ space: 6 }) {
              Image(this.attachmentUri(attachment)).width(58).height(58).borderRadius(5).objectFit(ImageFit.Cover);
              Text(attachment.name).fontSize(14).fontColor($r('app.color.wb_accent_text')).layoutWeight(1);
            }.width('100%');
          }, (attachment: ImageAttachment) => attachment.id);
        }
        if (message.role === MessageRole.Tool) {
          Column({ space: 6 }) {
            Row({ space: 8 }) {
              Text(this.singleToolSummary(message))
                .fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text'))
                .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis }).layoutWeight(1);
              Text(this.isSingleToolExpanded(message) ? '收起' : '展开详情')
                .fontSize(13).fontColor($r('app.color.wb_accent_text'));
            }.width('100%').padding(9).borderRadius(6)
              .backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => { this.toggleSingleTool(message.id); });

            if (this.isSingleToolExpanded(message)) {
              Column({ space: 6 }) {
                if (message.networkTarget) {
                  Text('目标：' + message.networkTarget)
                    .fontSize(12).fontFamily('monospace').fontColor($r('app.color.wb_accent_text'))
                    .copyOption(CopyOptions.LocalDevice);
                }
                Text(this.toolDisplayText(message)).width('100%').fontFamily('monospace')
                  .fontSize(14).lineHeight(22).fontColor($r('app.color.wb_text')).copyOption(CopyOptions.LocalDevice);
                if (this.isLongToolOutput(message.text)) {
                  Row() {
                    Text(this.expandedToolIds.includes(message.id) ? '收起输出' : '展开全部输出')
                      .fontSize(13).fontColor($r('app.color.wb_accent_text'))
                      .onClick(() => { this.toggleToolOutput(message.id); });
                  }.width('100%').justifyContent(FlexAlign.End);
                }
              }.width('100%').alignItems(HorizontalAlign.Start).padding(9)
                .backgroundColor($r('app.color.wb_surface'))
                .border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
            }
          }.width('100%').alignItems(HorizontalAlign.Start);
        } else if (message.role === MessageRole.System) {
          Text(message.text).fontSize(15).lineHeight(24).fontColor($r('app.color.wb_red'))
            .copyOption(CopyOptions.LocalDevice);
        } else {
          RichMessageView({
            text: hideThinking ? splitInlineThinking(message.text).visible : message.text,
            thinkingText: hideThinking ? '' : (message.thinkingText ?? ''),
            thinkingDurationMs: hideThinking ? 0 : (message.thinkingDurationMs ?? 0),
            isAssistant: message.role === MessageRole.Assistant,
            showCopy: true,
            thinkingExpanded: this.isThinkingExpanded(message),
            isThinkingActive: this.isThinkingActive(message),
            webSources: message.role === MessageRole.Assistant ? this.collectWebSourcesForAssistant(message) : [],
            deliverables: message.role === MessageRole.Assistant ? this.collectDeliverablesForAssistant(message) : [],
            modelLabel: message.modelLabel ?? '',
            canRegenerate: message.role === MessageRole.Assistant && !this.isBusy && !this.switching,
            onToggleThinking: () => { this.toggleThinking(message.id); },
            onRegenerate: () => { this.regenerateFromAssistantMessage(message.id); },
            onPreviewDeliverable: (p: string) => { this.previewDeliverablePath(p); },
            onCreateFixTask: (md: string) => { this.createFixTaskFromDiagnosis(md); }
          });
        }
      }.alignItems(HorizontalAlign.Start).layoutWeight(1).padding({ top: 2 });
    }.width('100%').alignItems(VerticalAlign.Top).padding({ top: 14, bottom: 14 })
      .border({ width: { left: 1 }, color: $r('app.color.wb_border') });
  }

  @Builder
  private buildApprovalCard() {
    Column({ space: 8 }) {
      Row({ space: 7 }) {
        this.icon('shield', 16, this.approval.riskLevel === 'HIGH' ? $r('app.color.wb_amber') : $r('app.color.wb_blue'));
        Text(toolActionLabel(this.approval.toolName ?? '') + (this.approval.riskLevel === 'HIGH' ? ' · 需确认风险' : ' · 等待确认'))
          .fontSize(15).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_text')).layoutWeight(1);
        Text(this.approval.riskLevel === 'HIGH' ? '检测到风险' : '待确认')
          .fontSize(12).padding({ left: 6, right: 6, top: 2, bottom: 2 }).borderRadius(4)
          .fontColor(this.approval.riskLevel === 'HIGH' ? $r('app.color.wb_red') : $r('app.color.wb_accent_text'))
          .backgroundColor(this.approval.riskLevel === 'HIGH' ? $r('app.color.wb_surface') : $r('app.color.wb_selected'));
      }.width('100%');
      Text(this.approval.reason).fontSize(15).lineHeight(24).fontColor($r('app.color.wb_secondary'));
      if (this.approval.command.length > 0) {
        Scroll() {
          Text(this.approval.command).fontSize(14).fontFamily('monospace').fontColor($r('app.color.wb_text'))
            .copyOption(CopyOptions.LocalDevice).width('100%').padding(9)
            .backgroundColor(this.approval.riskLevel === 'HIGH' ? $r('app.color.wb_surface') : $r('app.color.wb_canvas'))
            .borderRadius(6);
        }.width('100%').constraintSize({ maxHeight: 220 }).scrollBar(BarState.Auto)
          .nestedScroll({ scrollForward: NestedScrollMode.SELF_FIRST, scrollBackward: NestedScrollMode.SELF_FIRST });
      }
      if (this.approval.digest) {
        Column({ space: 4 }) {
          Button(this.approvalDigestOpen ? '收起核验摘要' : '查看核验摘要', { type: ButtonType.Normal })
            .height(26).fontSize(12).borderRadius(4).padding({ left: 6, right: 6 })
            .fontColor($r('app.color.wb_muted')).backgroundColor(Color.Transparent)
            .onClick(() => { this.approvalDigestOpen = !this.approvalDigestOpen; });
          if (this.approvalDigestOpen) {
            Text('核验摘要  ' + this.approval.digest)
              .fontSize(12).fontFamily('monospace').fontColor($r('app.color.wb_muted'))
              .copyOption(CopyOptions.LocalDevice).width('100%');
          }
        }.width('100%').alignItems(HorizontalAlign.Start);
      }
      if (this.approvalConfirmPending) {
        Column({ space: 8 }) {
          Text('已检测到高危风险，请再次确认已核对上方完整预览。授权仅用于本次请求。')
            .fontSize(14).fontColor($r('app.color.wb_red'));
          Row({ space: 6 }) {
            Button('返回检查', { type: ButtonType.Normal }).height(40).layoutWeight(1).fontSize(14).borderRadius(6)
              .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => { this.approvalConfirmPending = ''; });
            Button('确认批准一次', { type: ButtonType.Normal })
              .height(40).layoutWeight(1).fontSize(14).borderRadius(6)
              .fontColor(Color.White).backgroundColor($r('app.color.wb_amber'))
              .onClick(() => {
                this.approvalConfirmPending = '';
                this.resolveApproval(true, false);
              });
          }.width('100%');
        }.width('100%').padding(8).backgroundColor($r('app.color.wb_surface')).borderRadius(6);
      } else {
        Flex({ wrap: FlexWrap.Wrap }) {
          Button('拒绝操作', { type: ButtonType.Normal }).height(40).fontSize(14).borderRadius(6)
            .padding({ left: 12, right: 12 }).margin({ right: 6, bottom: 4 })
            .fontColor($r('app.color.wb_text')).backgroundColor($r('app.color.wb_surface'))
            .border({ width: 1, color: $r('app.color.wb_border') })
            .onClick(() => this.resolveApproval(false, false));
          Button('批准一次', { type: ButtonType.Normal }).height(40).fontSize(14).borderRadius(6)
            .padding({ left: 12, right: 12 }).margin({ right: 6, bottom: 4 })
            .fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
            .onClick(() => {
              if (this.approval.riskLevel === 'HIGH' && !this.approval.canAllowForTask) {
                this.approvalConfirmPending = 'once';
              } else {
                this.resolveApproval(true, false);
              }
            });
          if (this.mode === 'local' && this.approval.canAllowForTask && this.accessMode !== ACCESS_MODE_FULL_ACCESS) {
            Button('本任务允许', { type: ButtonType.Normal }).height(40).fontSize(14).borderRadius(6)
              .padding({ left: 12, right: 12 }).margin({ right: 6, bottom: 4 })
              .fontColor($r('app.color.wb_accent_text')).backgroundColor($r('app.color.wb_selected'))
              .border({ width: 1, color: $r('app.color.wb_blue') })
              .onClick(() => this.resolveApproval(true, false, true));
          }
          if (this.mode === 'local' && this.approval.canAlwaysAllow && this.approval.allowKey) {
            Button('始终允许', { type: ButtonType.Normal }).height(40).fontSize(14).borderRadius(6)
              .padding({ left: 12, right: 12 }).margin({ right: 6, bottom: 4 })
              .fontColor($r('app.color.wb_accent_text')).backgroundColor($r('app.color.wb_selected'))
              .border({ width: 1, color: $r('app.color.wb_blue') })
              .onClick(() => this.resolveApproval(true, true));
          }
          if (this.mode === 'local') {
            Button('取消任务', { type: ButtonType.Normal }).height(40).fontSize(14).borderRadius(6)
              .padding({ left: 12, right: 12 }).margin({ bottom: 4 })
              .fontColor($r('app.color.wb_red')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border') })
              .onClick(() => this.cancelLocalTurn());
          }
        }
      }
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
      .backgroundColor(this.approval.riskLevel === 'HIGH' ? $r('app.color.wb_warning_bg') : $r('app.color.wb_surface'))
      .border({ width: 1, color: this.approval.riskLevel === 'HIGH' ? $r('app.color.wb_amber') : $r('app.color.wb_blue'), radius: 8 });
  }

  @Builder
  private buildClarificationCard() {
    Column({ space: 8 }) {
      Row({ space: 6 }) {
        Circle().width(7).height(7).fill($r('app.color.wb_amber'));
        Text('需要你补充后才能继续').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_accent_text'));
      }.alignItems(VerticalAlign.Center);
      Text(this.clarification.question).fontSize(15).lineHeight(25).fontWeight(FontWeight.Medium)
        .fontColor($r('app.color.wb_text'));
      if (this.clarification.options.length > 0) {
        Flex({ wrap: FlexWrap.Wrap }) {
          ForEach(this.clarification.options, (option: ClarificationOption) => {
            Button(option.label, { type: ButtonType.Normal }).fontSize(14).height(38).borderRadius(6)
              .padding({ left: 12, right: 12 }).margin({ right: 6, bottom: 6 })
              .fontColor($r('app.color.wb_accent_text')).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_blue') })
              .onClick(() => this.submitClarification(option.label, option.optionId));
          }, (option: ClarificationOption) => option.optionId);
        }.width('100%');
      }
      Row({ space: 6 }) {
        TextInput({ text: this.clarificationDraft, placeholder: '或输入补充说明（最多 4000 字）' })
          .height(42).layoutWeight(1).fontSize(15).maxLength(4000)
          .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
          .onChange((value: string) => { this.clarificationDraft = value; })
          .onSubmit(() => {
            if (this.clarificationDraft.trim()) { this.submitClarification(this.clarificationDraft.trim()); }
          });
        Button('发送回复', { type: ButtonType.Normal }).height(42).fontSize(14).borderRadius(6)
          .padding({ left: 14, right: 14 }).fontColor(Color.White).backgroundColor($r('app.color.wb_blue'))
          .enabled(this.clarificationDraft.trim().length > 0)
          .onClick(() => this.submitClarification(this.clarificationDraft.trim()));
      }.width('100%');
      Text('可以选择上面的一项，或在下面输入框直接回复。这只补充任务目标，不会批准任何操作。')
        .fontSize(13).fontColor($r('app.color.wb_muted'));
    }.width('100%').alignItems(HorizontalAlign.Start).padding(12)
      .backgroundColor($r('app.color.wb_user_bg'))
      .border({ width: 1, color: $r('app.color.wb_blue'), radius: 8 });
  }

  private estimatedContextUsedTokens(): number {
    if (this.sessionMetrics.latestInputTokens && this.sessionMetrics.latestInputTokens > 0) {
      return this.sessionMetrics.latestInputTokens;
    }
    if (this.lastUsage && this.lastUsage.inputTokens > 0) {
      return this.lastUsage.inputTokens;
    }
    let chars = this.instructions.length;
    for (const m of this.messages) { chars += m.text.length; }
    return Math.round(chars / 2);
  }

  private sessionCacheRateText(): string {
    const reported = (this.sessionMetrics.cacheReportedCalls ?? 0) > 0;
    const eligible = reported ? (this.sessionMetrics.cacheEligibleInputTokens ?? this.sessionMetrics.inputTokens) : this.sessionMetrics.inputTokens;
    return computeCacheHitRate(eligible, this.sessionMetrics.cachedTokens, reported);
  }

  private sessionTpsText(): string {
    const duration = this.sessionMetrics.generationDurationMs && this.sessionMetrics.generationDurationMs > 0
      ? this.sessionMetrics.generationDurationMs
      : this.sessionMetrics.modelDurationMs;
    return computeTps(this.sessionMetrics.outputTokens, duration);
  }

  private sessionAverageTtftMs(): number {
    const samples = this.sessionMetrics.ttftSamples ?? 0;
    if (samples > 0 && this.sessionMetrics.ttftMs > 0) {
      return Math.round(this.sessionMetrics.ttftMs / samples);
    }
    return this.sessionMetrics.ttftMs;
  }

  @Builder
  private buildSessionMetricsBar() {
    Column({ space: 6 }) {
      Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween, alignItems: ItemAlign.Center }) {
        Flex({ wrap: FlexWrap.Wrap }) {
          Button(this.sessionMetrics.calls + ' 轮 ' + this.sessionMetrics.steps + ' 步 · ' +
            this.sessionTpsText() + ' tok/s',
            { type: ButtonType.Normal })
            .height(28).fontSize(12).borderRadius(4).padding({ left: 7, right: 7 })
            .fontColor(this.activeStatsTab === 'session' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'))
            .backgroundColor(this.activeStatsTab === 'session' ? $r('app.color.wb_selected') : Color.Transparent)
            .onClick(() => { this.activeStatsTab = this.activeStatsTab === 'session' ? '' : 'session'; });

          Button(formatTokenCount(this.sessionMetrics.inputTokens + this.sessionMetrics.outputTokens) +
            ' tok · 缓存 ' + this.sessionCacheRateText(),
            { type: ButtonType.Normal })
            .height(28).fontSize(12).borderRadius(4).padding({ left: 7, right: 7 })
            .fontColor(this.activeStatsTab === 'tokens' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'))
            .backgroundColor(this.activeStatsTab === 'tokens' ? $r('app.color.wb_selected') : Color.Transparent)
            .onClick(() => { this.activeStatsTab = this.activeStatsTab === 'tokens' ? '' : 'tokens'; });

          Button('上下文 ' + formatTokenCount(this.estimatedContextUsedTokens()) + ' / ' +
            formatTokenCount(this.currentContextLimitTokens()),
            { type: ButtonType.Normal })
            .height(28).fontSize(12).borderRadius(4).padding({ left: 7, right: 7 })
            .fontColor(this.activeStatsTab === 'context' ? $r('app.color.wb_accent_text') : $r('app.color.wb_secondary'))
            .backgroundColor(this.activeStatsTab === 'context' ? $r('app.color.wb_selected') : Color.Transparent)
            .onClick(() => { this.activeStatsTab = this.activeStatsTab === 'context' ? '' : 'context'; });
        }
        if (this.availableWidth > 760) {
          Text(this.queued.length > 0
            ? ('已排队 ' + this.queued.length + ' 条，当前任务结束后继续。')
            : (this.accessMode === ACCESS_MODE_FULL_ACCESS ? '允许完全访问 · 极高危操作仍需确认' : '执行命令或修改文件前，会先询问你是否同意。'))
            .fontSize(12).fontColor($r('app.color.wb_muted'));
        }
      }.width('100%');

      if (this.activeStatsTab === 'session') {
        Text('模型用时 ' + (this.sessionMetrics.modelDurationMs / 1000).toFixed(1) + 's · 工具用时 ' +
          (this.sessionMetrics.toolDurationMs / 1000).toFixed(1) + 's · 首 Token ' +
          (this.sessionAverageTtftMs() > 0 ? this.sessionAverageTtftMs() + ' ms' : '未知') + ' · 输出速度 ' +
          this.sessionTpsText() + ' tok/s' +
          ((this.sessionMetrics.failures ?? 0) > 0 ? (' · 失败 ' + (this.sessionMetrics.failures ?? 0) + ' 次') : '') +
          this.sessionToolBreakdownText())
          .width('100%').padding(8).fontSize(13).fontColor($r('app.color.wb_secondary'))
          .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
      } else if (this.activeStatsTab === 'tokens') {
        Text('总 Token ' + (this.sessionMetrics.inputTokens + this.sessionMetrics.outputTokens) +
          ' · 缓存读取 ' + this.sessionMetrics.cachedTokens +
          ' · 未缓存输入 ' + Math.max(0, this.sessionMetrics.inputTokens - this.sessionMetrics.cachedTokens) +
          ' · 输出 ' + this.sessionMetrics.outputTokens)
          .width('100%').padding(8).fontSize(13).fontColor($r('app.color.wb_secondary'))
          .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
      } else if (this.activeStatsTab === 'context') {
        Column({ space: 4 }) {
          Progress({
            value: Math.min(100, Math.round((this.estimatedContextUsedTokens() / Math.max(1, this.currentContextLimitTokens())) * 100)),
            total: 100,
            type: ProgressType.Linear
          }).width('100%').color($r('app.color.wb_blue'));
          Text('上下文占用 ' + Math.min(100, Math.round((this.estimatedContextUsedTokens() / Math.max(1, this.currentContextLimitTokens())) * 100)) +
            '%（上限 ' + this.currentContextLimitTokens() + ' token）· 接近上限时会自动压缩较早的工具记录。')
            .fontSize(13).fontColor($r('app.color.wb_secondary'));
        }.width('100%').alignItems(HorizontalAlign.Start).padding(8)
          .backgroundColor($r('app.color.wb_surface')).border({ width: 1, color: $r('app.color.wb_soft_border'), radius: 6 });
      }
    }.width('100%').constraintSize({ maxWidth: 860 });
  }

  @Builder
  private pendingActions() {
    if (this.hasApproval) {
      Column() {
        this.buildApprovalCard();
      }.width('100%').constraintSize({ maxWidth: 860 });
    }
    if (this.hasClarification) {
      Column() {
        this.buildClarificationCard();
      }.width('100%').constraintSize({ maxWidth: 860 });
    }
    if (this.mode === 'local' && !this.isBusy && this.checkpointState) {
      Column() {
        this.recoveryActions(this.checkpointState);
      }.width('100%').constraintSize({ maxWidth: 860 });
    } else if (this.mode === 'local' && !this.isBusy && this.checkpointError) {
      Column() {
        this.actionRow('重新读取任务断点', this.checkpointError, () => { this.refreshCheckpoint(!!this.activeRunId); });
      }.width('100%').constraintSize({ maxWidth: 860 });
    }
  }

  private separateComposerOptions(): boolean {
    return this.compactLayout && (!this.shortViewport || this.availableWidth < 480);
  }

  @Builder
  private buildComposer() {
    Column({ space: 6 }) {
      if (!this.compactLayout) { this.pendingActions(); }
      Column() {
        if (this.mode === 'local' && this.queued.length) {
          Row({ space: 6 }) {
            Text('等待发送 ' + this.queued.length + ' 条 · ' + this.queued[0]).fontSize(14).layoutWeight(1)
              .fontColor($r('app.color.wb_secondary')).maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis });
            if (this.isBusy && !this.preparingTurn) {
              if (this.hasClarification) {
                this.smallAction('回复澄清', () => { this.useQueuedForClarification(); });
              } else {
                this.smallAction('立即插队', () => { this.steerFromQueue(); });
              }
            } else if (!this.isBusy) {
              this.smallAction('发送下一条', () => { this.sendPrompt(true); },
                !this.checkpointState && !this.checkpointError && !this.checkpointLoading);
            }
            this.smallAction('取回', () => {
              this.composer = [this.queued[0], this.composer].filter((value: string) => !!value).join('\n');
              this.queued = this.queued.slice(1);
              this.queueSave();
              this.requestComposerFocus(20);
            }, !this.preparingTurn);
          }.width('100%').padding(5);
        }
        if (this.draftImages.length) {
          Scroll() {
            Row({ space: 6 }) {
              ForEach(this.draftImages, (attachment: ImageAttachment) => {
                Row({ space: 3 }) {
                  Image(this.attachmentUri(attachment)).width(32).height(32).objectFit(ImageFit.Cover);
                  this.smallAction(attachment.name.slice(0, 16) + ' ×', () => {
                    this.draftImages = this.draftImages.filter((item: ImageAttachment) => item.id !== attachment.id);
                    this.queueSave();
                  }, !this.isBusy);
                }
              }, (attachment: ImageAttachment) => attachment.id);
            }.padding(6);
          }.width('100%').scrollable(ScrollDirection.Horizontal).align(Alignment.Start);
        }
        if (this.inputNotice) { Text(this.inputNotice).fontSize(14).fontColor($r('app.color.wb_red')).padding({ left: 12, top: 4 }); }
        TextArea({
          placeholder: this.hasClarification
            ? '回答上面的澄清问题，发送后当前任务会继续'
            : (this.mode === 'local' && this.isBusy
              ? '任务运行中：点“插队”立即干预，或发送排队'
              : (this.hasPendingCheckpoint()
                ? '请先处理上方的文件写入断点，再继续发送'
                : (this.checkpointState ? '可点上方“从断点继续”，或直接输入新指令发送' : '描述你要完成的任务'))),
          text: this.composer
        })
          .id('task-input').defaultFocus(!this.compactLayout).enabled(!this.switching).width('100%')
          .height(this.compactLayout ? (this.shortViewport ? 42 : 60) : 72).maxLength(8000)
          .padding({ left: 14, right: 14, top: 10, bottom: 4 })
          .fontSize(18).fontColor($r('app.color.wb_text')).placeholderColor($r('app.color.wb_muted'))
          .backgroundColor(Color.Transparent).borderRadius(8)
          .enterKeyType(EnterKeyType.Send)
          .onFocus(() => { this.composerFocused = true; })
          .onBlur(() => { this.composerFocused = false; })
          .onSubmit((_enterKey: EnterKeyType, event?: SubmitEvent) => { this.submitComposer(event); })
          .onChange((value: string) => { this.composer = value; this.queueSave(); });
        if (this.separateComposerOptions()) {
          Scroll() {
            this.composerOptions();
          }.width('100%').scrollable(ScrollDirection.Horizontal).align(Alignment.Start)
            .padding({ left: 8, right: 8 }).scrollBar(BarState.Auto);
        }
        Row({ space: 8 }) {
          if (!this.separateComposerOptions()) {
            Scroll() {
              this.composerOptions();
            }.layoutWeight(1).scrollable(ScrollDirection.Horizontal).align(Alignment.Start);
          } else {
            Blank();
          }
          this.composerActions();
        }.width('100%').constraintSize({ minHeight: 44 }).alignItems(VerticalAlign.Center)
          .padding({ left: 7, right: 7, top: 5, bottom: 7 });
      }.width('100%').constraintSize({ maxWidth: 860 }).backgroundColor($r('app.color.wb_surface'))
        .border({ width: 1, color: $r('app.color.wb_border'), radius: 8 });
      if (!this.compactLayout && this.mode === 'local') {
        this.buildSessionMetricsBar();
      } else if (!this.compactLayout && this.availableWidth > 760) {
        Text('需要授权时，可在对话中批准或拒绝操作。')
          .width('100%').constraintSize({ maxWidth: 860 }).textAlign(TextAlign.End)
          .fontSize(12).fontColor($r('app.color.wb_muted'));
      }
    }.width('100%').padding({ left: this.availableWidth <= 760 ? 10 : 20,
      right: this.availableWidth <= 760 ? 10 : 20, top: this.availableWidth <= 760 ? 8 : 10,
      bottom: this.availableWidth <= 760 ? 8 : 10 })
      .backgroundColor($r('app.color.wb_canvas')).border({ width: { top: 1 }, color: $r('app.color.wb_border') });
  }

  @Builder
  private composerOptions() {
          Row({ space: this.compactLayout ? 6 : 10 }) {
            if (!this.compactLayout && this.availableWidth > 760) {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 4 }) {
                  this.icon('folder', 13, $r('app.color.wb_secondary'));
                  Text(this.workspaceRoot)
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    .fontSize(14).fontColor($r('app.color.wb_text'))
                    .constraintSize({ maxWidth: 156 });
                  this.icon('chevron-down', 12, $r('app.color.wb_secondary'));
                }.alignItems(VerticalAlign.Center);
              }.height(32).padding({ left: 8, right: 8 }).borderRadius(16)
                .backgroundColor($r('app.color.wb_surface'))
                .border({ width: 1, color: $r('app.color.wb_border'), radius: 16 })
                .enabled(this.mode === 'local' && !this.isBusy)
                .accessibilityText('切换项目：' + this.workspaceRoot)
                .onClick(() => {
                  this.projectPickerMode = 'switch';
                  this.projectPickerOpen = true;
                });
            }
            if (this.mode === 'local' && this.availableComposerModels().length > 1) {
              Select(this.composerModelSelectOptions()).value(this.formatComposerModelLabel(this.effectiveModelForCurrentTask()) || '配置模型')
                .height(32).font({ size: 14 }).fontColor($r('app.color.wb_text'))
                .backgroundColor($r('app.color.wb_surface')).borderRadius(16)
                .border({ width: 1, color: $r('app.color.wb_border'), radius: 16 })
                .padding({ left: 8, right: 8 })
                .constraintSize({ maxWidth: this.availableWidth <= 760 ? 128 : 204 })
                .onSelect((index: number) => {
                  if (index === 0) {
                    this.composerModel = '';
                  } else {
                    this.composerModel = this.availableComposerModels()[index - 1];
                  }
                  this.queueSave();
                });
            } else {
              Button({ type: ButtonType.Normal }) {
                Row({ space: 4 }) {
                  this.icon('cpu', 13, $r('app.color.wb_secondary'));
                  Text(this.mode === 'local' ? (this.effectiveModelForCurrentTask() || '配置模型') :
                    this.mode === 'demo' ? '演示模式' : 'App Server')
                    .maxLines(1).textOverflow({ overflow: TextOverflow.Ellipsis })
                    .fontSize(14).fontColor($r('app.color.wb_text'))
                    .constraintSize({ maxWidth: this.availableWidth <= 760 ? 84 : 152 });
                  this.icon('chevron-down', 12, $r('app.color.wb_secondary'));
                }.alignItems(VerticalAlign.Center);
              }.height(32).padding({ left: 8, right: 8 }).borderRadius(16)
                .backgroundColor($r('app.color.wb_surface'))
                .border({ width: 1, color: $r('app.color.wb_border'), radius: 16 })
                .accessibilityText('打开模型设置').onClick(() => this.showSettings('model'));
            }
            if (this.mode === 'local') {
              Select(this.composerReasoningSelectOptions())
                .value('思考: ' + reasoningEffortShortLabel(this.effectiveReasoningEffortForCurrentTask()))
                .height(32).font({ size: 14 })
                .fontColor(this.effectiveReasoningEffortForCurrentTask() !== 'auto'
                  ? $r('app.color.wb_blue') : $r('app.color.wb_text'))
                .backgroundColor($r('app.color.wb_surface')).borderRadius(16)
                .border({
                  width: 1,
                  color: this.effectiveReasoningEffortForCurrentTask() !== 'auto'
                    ? $r('app.color.wb_blue') : $r('app.color.wb_border'),
                  radius: 16
                })
                .padding({ left: 8, right: 8 })
                .onSelect((index: number) => {
                  if (index >= 0 && index < REASONING_EFFORT_OPTIONS.length) {
                    const chosen = REASONING_EFFORT_OPTIONS[index].id;
                    const modelKey = normalizeContextModelId(this.effectiveModelForCurrentTask());
                    if (modelKey) {
                      const next: Record<string, string> = {};
                      const keys = Object.keys(this.composerReasoningEfforts);
                      for (const k of keys) { next[k] = this.composerReasoningEfforts[k]; }
                      next[modelKey] = chosen;
                      this.composerReasoningEfforts = next;
                    }
                    this.queueSave();
                  }
                });
              Button(this.accessMode === ACCESS_MODE_FULL_ACCESS ? '允许完全访问' : '逐项确认', { type: ButtonType.Normal })
                .height(32).fontSize(13).fontWeight(FontWeight.Medium)
                .padding({ left: 10, right: 10 }).borderRadius(16)
                .fontColor(this.accessMode === ACCESS_MODE_FULL_ACCESS ? $r('app.color.wb_amber') : $r('app.color.wb_muted'))
                .backgroundColor(this.accessMode === ACCESS_MODE_FULL_ACCESS ? $r('app.color.wb_warning_bg') : $r('app.color.wb_canvas'))
                .border({ width: 1, color: this.accessMode === ACCESS_MODE_FULL_ACCESS ? $r('app.color.wb_amber') : $r('app.color.wb_border'), radius: 16 })
                .onClick(() => { this.accessSheetOpen = true; });
            }
          }.alignItems(VerticalAlign.Center);
  }

  @Builder
  private composerActions() {
          Row({ space: 8 }) {
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                this.icon('image-plus', 15, $r('app.color.wb_secondary'));
                if (this.availableWidth > 760) {
                  Text('图片').fontSize(14).fontWeight(FontWeight.Medium).fontColor($r('app.color.wb_secondary'));
                }
              }.alignItems(VerticalAlign.Center);
            }.height(38).padding(this.availableWidth > 760 ? { left: 11, right: 11 } : { left: 9, right: 9 })
              .borderRadius(6).backgroundColor($r('app.color.wb_surface'))
              .border({ width: 1, color: $r('app.color.wb_border'), radius: 6 })
              .accessibilityText('添加图片')
              .enabled(this.canAttachComposerImage())
              .onClick(() => { this.addImages(); });
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                this.icon('square', 13, this.canCancelComposerRun() ? $r('app.color.wb_red') : '#9AA4B1');
                if (this.availableWidth > 760) {
                  Text('取消任务').fontSize(14).fontWeight(FontWeight.Medium)
                    .fontColor(this.canCancelComposerRun() ? $r('app.color.wb_red') : '#9AA4B1');
                }
              }.alignItems(VerticalAlign.Center);
            }.height(38).padding(this.availableWidth > 760 ? { left: 12, right: 12 } : { left: 10, right: 10 })
              .borderRadius(6)
              .backgroundColor(this.canCancelComposerRun() ? '#FFF5F5' : '#F4F6F8')
              .border({ width: 1, color: this.canCancelComposerRun() ? '#F0C2C2' : '#DFE3E8', radius: 6 })
              .accessibilityText('取消任务')
              .enabled(this.canCancelComposerRun())
              .onClick(() => this.cancelLocalTurn());
            if (this.mode === 'local' && this.isBusy && !this.hasClarification) {
              Button({ type: ButtonType.Normal }) {
                Text('插队').fontSize(14).fontWeight(FontWeight.Medium)
                  .fontColor(this.canSteerComposer() ? $r('app.color.wb_accent_text') : '#9AA4B1');
              }.height(38).padding({ left: 12, right: 12 }).borderRadius(6)
                .backgroundColor(this.canSteerComposer() ? $r('app.color.wb_selected') : '#F4F6F8')
                .border({ width: 1, color: this.canSteerComposer() ? $r('app.color.wb_blue') : '#DFE3E8', radius: 6 })
                .accessibilityText('插队发送给当前任务')
                .enabled(this.canSteerComposer())
                .onClick(() => this.steerComposer());
            }
            Button({ type: ButtonType.Normal }) {
              Row({ space: 6 }) {
                this.icon('send', 15, Color.White);
                Text(this.hasClarification ? '回复' : (this.mode === 'local' && this.isBusy ? '排队' : '发送'))
                  .fontSize(14).fontWeight(FontWeight.Medium).fontColor(Color.White);
              }.alignItems(VerticalAlign.Center);
            }.width(this.availableWidth > 760 ? 94 : 80).height(38).borderRadius(6)
              .backgroundColor(this.canSendComposer() ? $r('app.color.wb_blue') : '#AAB3BF')
              .accessibilityText(this.hasClarification ? '发送澄清回复' : (this.mode === 'local' && this.isBusy ? '排队发送' : '发送任务'))
              .enabled(this.canSendComposer())
              .onClick(() => this.submitComposer());
          }.alignItems(VerticalAlign.Center);
  }

  private hasPendingCheckpoint(): boolean {
    return this.checkpointState !== undefined && this.checkpointState.pending !== undefined;
  }

  private canAttachComposerImage(): boolean {
    return this.mode === 'local' && !this.switching && !this.isBusy && !this.preparingTurn &&
      !this.hasPendingCheckpoint() && !this.checkpointLoading && !this.checkpointError && this.draftImages.length < 4;
  }

  private canCancelComposerRun(): boolean {
    return this.mode === 'local' && this.isBusy;
  }

  private canSendComposer(): boolean {
    if (this.switching || this.preparingTurn) { return false; }
    if (this.hasClarification) {
      return this.composer.trim().length > 0;
    }
    if (this.mode === 'local' && this.isBusy) {
      return this.composer.trim().length > 0;
    }
    return !this.isBusy && !this.hasPendingCheckpoint() && !this.checkpointLoading &&
      !this.checkpointError && (this.composer.trim().length > 0 || this.draftImages.length > 0);
  }

  private canSteerComposer(): boolean {
    return this.mode === 'local' && this.isBusy && !this.preparingTurn && !this.switching &&
      !this.hasClarification && this.composer.trim().length > 0;
  }

  private async addImages(): Promise<void> {
    if (this.mode !== 'local' || this.switching || this.isBusy || this.draftImages.length >= 4) { return; }
    this.switching = true;
    try {
      const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
      const added = await chooseImages(context, 4 - this.draftImages.length);
      this.draftImages = this.draftImages.concat(added);
      this.inputNotice = '';
    } catch (error) { this.inputNotice = (error as Error).message; }
    finally { this.switching = false; this.queueSave(); }
  }

  private cancelLocalTurn(): void {
    if (this.preparingTurn) {
      this.sendSequence++;
      this.preparingTurn = false;
      this.finishActiveThinking();
      this.finishActiveTools();
      this.isBusy = false;
      this.statusText = '任务已取消';
      this.queueSave();
    } else { this.localTransport?.cancelTurn(); }
  }

  private queueFollowUp(): void {
    const value = this.composer.trim();
    if (!value || !this.isBusy || this.mode !== 'local') { return; }
    this.queued = this.queued.concat([value]);
    this.composer = '';
    this.queueSave();
  }

  private steerCurrentTurn(text: string): boolean {
    const value = text.trim();
    if (!value || !this.isBusy || this.mode !== 'local') { return false; }
    const accepted = this.session?.steerTurn(value) ?? this.localTransport?.steerTurn(value) ?? false;
    if (!accepted) { return false; }
    this.appendMessage({
      id: 'steer-' + Date.now() + '-' + this.messages.length,
      role: MessageRole.User,
      title: '插队消息',
      text: value,
      runId: this.activeRunId || undefined
    });
    this.statusText = '已发送插队消息，将在下一轮优先处理';
    this.queueSave();
    return true;
  }

  private steerComposer(): void {
    const value = this.composer.trim();
    if (!this.canSteerComposer() || !value) { return; }
    if (this.steerCurrentTurn(value)) {
      this.composer = '';
      this.queueSave();
    } else {
      this.queueFollowUp();
    }
    this.requestComposerFocus(20);
  }

  private steerFromQueue(): void {
    if (!this.queued.length || !this.isBusy || this.preparingTurn || this.mode !== 'local') { return; }
    const next = this.queued[0];
    if (this.steerCurrentTurn(next)) {
      this.queued = this.queued.slice(1);
      this.queueSave();
    }
  }

  private useQueuedForClarification(): void {
    if (!this.queued.length || !this.hasClarification) { return; }
    const next = this.queued[0];
    this.queued = this.queued.slice(1);
    this.submitClarification(next);
  }

  private submitComposer(event?: SubmitEvent): void {
    if (this.switching || this.preparingTurn) {
      event?.keepEditableState();
      return;
    }
    if (this.hasClarification) {
      const reply = this.composer.trim();
      if (reply.length > 0) {
        this.composer = '';
        this.submitClarification(reply);
      }
      event?.keepEditableState();
      if (!event) {
        this.requestComposerFocus(20);
      }
      return;
    }
    if (this.mode === 'local' && this.isBusy) {
      if (this.composer.trim().length > 0) {
        this.queueFollowUp();
      }
      event?.keepEditableState();
      if (!event) {
        this.requestComposerFocus(20);
      }
      return;
    }
    const canSend = !this.isBusy && !this.hasPendingCheckpoint() && !this.checkpointLoading &&
      !this.checkpointError && (this.composer.trim().length > 0 || this.draftImages.length > 0);
    if (!canSend) {
      event?.keepEditableState();
      return;
    }
    event?.keepEditableState();
    this.sendPrompt();
    if (!event) {
      this.requestComposerFocus(20);
    }
  }

  private buildCombinedInstructions(): string {
    const queryHint = (this.composer.trim() || this.currentTitle || '').slice(0, 400);
    const ranked = rankRelevantExperiences(this.experiences, queryHint, this.projectId, 12, 3200, Date.now());
    const activeExp = ranked.map((item): string => '[' + item.kind + '] ' + item.statement);
    return [this.instructions]
      .concat(this.memories)
      .concat(activeExp)
      .filter((item: string) => item.trim().length > 0)
      .join('\n');
  }

  private async forceResumeCheckpoint(state: LocalRunState): Promise<void> {
    if (this.mode !== 'local' || this.isBusy || this.switching || !this.localTransport || !this.session) { return; }
    const threadId = this.session.currentThread();
    if (!threadId) { return; }
    try {
      await this.localTransport.discardCheckpoint(threadId, state.runId, state.revision);
    } catch (_) {
      // Best-effort discard even if revision drifted.
    }
    this.checkpointState = undefined;
    this.checkpointError = '';
    const receipts: ContinuationReceiptInput[] = state.receipts.map((r: LocalRunReceipt): ContinuationReceiptInput => {
      return { tool: r.tool, target: r.path, result: r.status + (r.exitCode !== undefined ? ' exit=' + r.exitCode : '') };
    });
    const contMessages: ContinuationMessageInput[] = this.messages.map((m: ChatMessage): ContinuationMessageInput => {
      return { role: m.role, text: m.text, title: m.title, status: m.status, toolName: m.toolName };
    });
    const handoffPrompt = buildHarmonyInterruptedContinuationPrompt({
      messages: contMessages,
      userFollowUp: '请基于当前工作区状态继续完成未结束的任务。',
      currentModel: this.effectiveModelForCurrentTask(),
      interruptionReason: state.pending ? ('上次写入待核对：' + state.pending.path) : (state.feedback || '用户触发降级强制续跑'),
      receipts: receipts,
      planText: state.plan,
      partialAssistantText: state.draft
    });
    this.appendMessage({
      id: 'force-resume-' + Date.now(),
      role: MessageRole.Tool,
      title: '恢复已强制降级继续',
      text: '已跳过原断点严格校验，携带 ' + receipts.length + ' 项已完成回执切换为续跑上下文继续执行。'
    });
    this.composer = handoffPrompt;
    await this.sendPrompt(false);
  }

  private async resolveVisionRouteForModel(activeModel: string, activeEndpoint?: string): Promise<StoredModelProfile | undefined> {
    const currentEndpoint = (activeEndpoint || this.baseUrl).trim();
    const wantedVision = this.visionModel.trim();
    if (wantedVision) {
      const wantedRef = parseQualifiedModelId(wantedVision);
      if (wantedRef.providerId) {
        const qualifiedMatch = this.findProfileForQualifiedId(wantedVision);
        if (qualifiedMatch && qualifiedMatch.enabled !== false) { return qualifiedMatch; }
        return undefined;
      }
      const wantedLower = wantedRef.modelId.toLowerCase();
      const exact = this.profiles.find((p: StoredModelProfile) =>
        p.enabled !== false && p.baseUrl !== currentEndpoint && p.model.trim().toLowerCase() === wantedLower);
      if (exact) { return exact; }
      const catalogMatch = this.profiles.find((p: StoredModelProfile) => {
        if (p.enabled === false || p.baseUrl === currentEndpoint) { return false; }
        const pKey = deriveProviderKey(p.provider || 'openai-chat', p.baseUrl);
        const list = this.providerCatalogs[pKey] ?? [];
        return list.some((item: string) => item.trim().toLowerCase() === wantedLower);
      });
      if (catalogMatch) { return catalogMatch; }
      return undefined;
    }
    if (!supportsVisionModelId(activeModel, this.provider, this.protocol)) {
      return this.profiles.find((p: StoredModelProfile) =>
        p.enabled !== false && supportsVisionModelId(p.model, p.provider, p.protocol));
    }
    return undefined;
  }

  private shouldInjectInterruptedContinuation(promptText: string, history: ChatMessage[]): boolean {
    if (!isContinuationControlPrompt(promptText) || history.length === 0) {
      return false;
    }
    for (let i = history.length - 1; i >= 0; i -= 1) {
      const m = history[i];
      if (m.role === MessageRole.System && (m.text.includes('失败') || m.text.includes('取消') || m.text.includes('中断'))) {
        return true;
      }
      if (m.role === MessageRole.Tool && (m.status === 'error' || m.status === 'failed')) {
        return true;
      }
      if (m.role === MessageRole.Assistant && m.text.trim().length > 0) {
        return false;
      }
    }
    return false;
  }

  private async sendPrompt(fromQueue: boolean = false, resume?: LocalRunState): Promise<void> {
    if (this.isBusy || this.switching || !this.session || this.checkpointLoading || this.checkpointError) { return; }
    if (resume) {
      if (resume.pending || !this.checkpointState || resume.runId !== this.checkpointState.runId ||
        resume.revision !== this.checkpointState.revision) { return; }
    } else if (this.hasPendingCheckpoint()) { return; }
    let history = this.messages.slice();
    let prompt = fromQueue ? (this.queued[0] ?? '') : this.composer.trim();
    let attachments: ImageAttachment[] = fromQueue ? [] : this.draftImages.slice();
    if (resume) {
      const input = restoreTurnInput(history);
      if (!input) { this.inputNotice = '未找到断点对应的原始任务消息。'; return; }
      prompt = input.prompt;
      attachments = input.images;
      history = input.history;
    }
    if (!prompt && !attachments.length) { return; }
    const activeModel = this.effectiveModelForCurrentTask();
    if (this.mode === 'local' && !activeModel) {
      this.showSettings('model');
      this.settingsNotice = '保存服务地址和模型 ID 后即可发送，草稿已保留。';
      return;
    }
    this.openPanel('任务对话');
    this.routeFailureText = '';
    const sendId = ++this.sendSequence;
    const keepFocus = this.composerFocused;
    const session = this.session;
    const threadId = session.currentThread();
    const transport = this.localTransport;
    const endpoint = this.baseUrl;
    this.isBusy = true;
    this.preparingTurn = true;
    this.turnStartMs = Date.now();
    this.firstTokenMs = 0;
    this.thinkingStartMs = 0;
    let preparedRunId = '';
    try {
      if (this.mode === 'local') {
        if (!this.hydrated) { throw new Error('本机工作台尚未就绪'); }
        if (!resume && this.checkpointState && !this.checkpointState.pending && transport && threadId) {
          await transport.discardCheckpoint(threadId, this.checkpointState.runId, this.checkpointState.revision);
          this.checkpointState = undefined;
        }
        const targetRef = parseQualifiedModelId(activeModel);
        const targetProfile = targetRef.providerId ? this.findProfileForQualifiedId(activeModel) : undefined;
        const effectiveEndpoint = targetProfile ? targetProfile.baseUrl : endpoint;
        const effectiveProvider = targetProfile ? (targetProfile.provider || this.provider) : this.provider;
        const effectiveProtocol = targetProfile ? (targetProfile.protocol || defaultProtocolForProvider(effectiveProvider)) : this.protocol;
        const effectiveEndpointOverride = targetProfile ? (targetProfile.endpointOverride || undefined) : (this.endpointOverride || undefined);
        const effectiveSessionHeader = targetProfile ? (targetProfile.sessionHeader || undefined) : (this.sessionHeader || undefined);
        const effectiveModelName = targetProfile ? targetRef.modelId : activeModel;
        const effectiveHasSavedKey = targetProfile ? targetProfile.hasSavedKey : this.hasSavedKey;
        const key = effectiveHasSavedKey ? await this.store!.loadKey(effectiveEndpoint) : '';
        let jev: LocalJevConfig | undefined = undefined;
        if (this.jevEnabled) {
          const jevKey = this.jevHasSavedKey ? await this.store!.loadKey(this.jevEndpoint, true) : '';
          if (!jevKey) { throw new Error('未找到 Jev 密钥，请在设置中重新填写'); }
          const fbKey = this.jevFallbackEnabled && this.jevFallbackHasSavedKey ?
            await this.store!.loadFallbackJevKey(this.jevFallbackEndpoint) : '';
          jev = {
            endpoint: this.jevEndpoint,
            model: this.jevModel,
            apiKey: jevKey,
            timeoutMs: this.jevTimeoutMs,
            fallbackEnabled: this.jevFallbackEnabled,
            fallbackEndpoint: this.jevFallbackEndpoint,
            fallbackModel: this.jevFallbackModel,
            fallbackApiKey: fbKey
          };
        }
        if (sendId !== this.sendSequence || !this.pageActive || this.session !== session) { return; }
        if (effectiveHasSavedKey && !key) {
          if (this.clearMissingKeyFlag(effectiveEndpoint)) {
            await this.persistNow().catch(() => {});
          }
          throw new Error('未找到 ' + effectiveEndpoint + ' 的设备密钥（可能因重装应用或更换签名已失效），请在设置中重新填写');
        }
        const combinedInstructions = this.buildCombinedInstructions();
        const context = this.getUIContext().getHostContext() as common.UIAbilityContext;
        const images = await Promise.all(attachments.map((item: ImageAttachment) => readImageData(context, item.id)));
        if (sendId !== this.sendSequence || !this.pageActive || this.session !== session ||
          transport !== this.localTransport || endpoint !== this.baseUrl || threadId !== session.currentThread()) { return; }
        const allowKeys = this.alwaysAllowRules
          .filter((r: AlwaysAllowRule) => r.projectId === this.projectId)
          .map((r: AlwaysAllowRule): string => r.key);
        const parsedNet = parseNetworkTargetsText(this.networkTargetsText);
        const effectiveNetTargets = effectiveLeaseNetworkTargets(this.networkTargetsText, parsedNet.targets, parsedNet.error);
        const visionProfile = attachments.length > 0 ? await this.resolveVisionRouteForModel(activeModel, effectiveEndpoint) : undefined;
        let visionApiKey = '';
        if (visionProfile && visionProfile.hasSavedKey && this.store) {
          try { visionApiKey = await this.store.loadKey(visionProfile.baseUrl); } catch (_) {}
        }
        const rawVisionModel = this.visionModel.trim() || visionProfile?.model || '';
        const resolvedVisionModel = parseQualifiedModelId(rawVisionModel).modelId || rawVisionModel || undefined;
        transport!.configure({
          baseUrl: effectiveEndpoint,
          endpointOverride: effectiveEndpointOverride,
          provider: effectiveProvider,
          protocol: effectiveProtocol,
          model: effectiveModelName,
          visionModel: resolvedVisionModel,
          visionEndpoint: visionProfile ? (visionProfile.endpointOverride || visionProfile.baseUrl) : undefined,
          visionApiKey: visionApiKey || undefined,
          visionProvider: visionProfile?.provider,
          visionProtocol: visionProfile?.protocol,
          visionReasoningEffort: visionProfile?.reasoningEffort,
          apiKey: key,
          maxOutputTokens: this.maxOutputTokens || undefined,
          sessionHeader: effectiveSessionHeader,
          reasoningEffort: this.effectiveReasoningEffortForCurrentTask(),
          contextLimitTokens: this.currentContextLimitTokens(),
          accessMode: this.accessMode,
          alwaysAllowKeys: allowKeys,
          networkTargets: effectiveNetTargets,
          execBridgeUrl: this.execBridgeUrl || undefined,
          execBridgeToken: this.execBridgeToken || undefined,
          gitToken: this.gitToken || undefined,
          taskBudget: this.taskBudget,
          jev: jev,
          diagnosticTasksProvider: () => this.collectDiagnosableTasks(),
          scheduleStore: this.scheduleStore,
          connectorStore: this.connectorStore,
      wechatStore: this.wechatStore,
          councilStore: this.councilStore,
          skillOps: this.buildSkillOps(),
          memoryOps: this.buildMemoryOps(),
          onSchedulesChanged: () => { this.loadAuxStores().catch(() => {}); }
        });
        const imageNames = attachments.map((item: ImageAttachment): string => item.name);
        const readOnlyFlag = this.nextDiagnosisReadOnly;
        this.nextDiagnosisReadOnly = false;
        preparedRunId = transport!.prepareTurn(history, combinedInstructions, images, imageNames, threadId, readOnlyFlag);
      }
      this.inputNotice = '';
      this.resumingTurn = resume !== undefined;
      if (resume) {
        this.replaceAnswerId = resume.runId + '-answer-' + (resume.phase === 'review' ? resume.round : resume.round + 1);
        this.preparingTurn = false;
        await transport!.resumeTurn(threadId, prompt);
      } else {
        const title = this.messages.length ? this.currentTitle : prompt ? prompt.slice(0, 60) : '图片任务';
        const message: ChatMessage = {
          id: 'user-' + Date.now(),
          role: MessageRole.User,
          text: prompt,
          images: attachments,
          createdAtMs: Date.now(),
          runId: preparedRunId || undefined
        };
        if (this.mode === 'local') {
          const task = this.snapshot();
          stageStoredTurn(task, message, title, preparedRunId, fromQueue);
          await this.persistNow(task);
        }
        if (sendId !== this.sendSequence || !this.pageActive || this.session !== session) { return; }
        this.activeRunId = preparedRunId;
        this.currentTitle = title;
        this.appendMessage(message);
        if (fromQueue) {
          this.queued = this.queued.slice(1);
        } else {
          this.draftImages = [];
          this.composer = '';
        }
        this.replaceAnswerId = '';
        this.preparingTurn = false;
        if (keepFocus) { this.requestComposerFocus(20); }
        let wirePrompt = prompt;
        if (this.mode === 'local' && this.shouldInjectInterruptedContinuation(prompt, history)) {
          const contMessages: ContinuationMessageInput[] = history.map((m: ChatMessage): ContinuationMessageInput => {
            return { role: m.role, text: m.text, title: m.title, status: m.status, toolName: m.toolName };
          });
          wirePrompt = buildHarmonyInterruptedContinuationPrompt({
            messages: contMessages,
            userFollowUp: prompt,
            currentModel: activeModel
          });
        }
        await session.sendPrompt(wirePrompt);
      }
    } catch (error) {
      if (sendId !== this.sendSequence || !this.pageActive) { return; }
      this.preparingTurn = false;
      if (keepFocus) { this.requestComposerFocus(20); }
      this.finishActiveThinking();
      this.finishActiveTools();
      this.isBusy = false;
      this.hasApproval = false;
      this.hasClarification = false;
      this.statusText = '任务未完成';
      const errMsg = (error as Error).message;
      if (errMsg.includes('Jev')) {
        this.routeFailureText = '路由决策失败：' + errMsg;
      }
      this.recordPhaseStat('execute', true, undefined);
      this.recordSessionFailure();
      this.appendMessage({
        id: 'request-error-' + Date.now(),
        role: MessageRole.System,
        text: '请求失败：' + errMsg,
        runId: this.activeRunId || undefined
      });
      if (this.mode === 'local') { await this.refreshCheckpoint(); }
      this.queueSave();
    }
  }

  private openWorkspaceEntry(entry: WorkspaceEntry): void {
    if (entry.isDirectory) {
      this.selectedFilePath = '';
      this.selectedFileContent = '';
      this.selectedFileDigest = '';
      this.loadWorkspace(entry.path);
    } else { this.loadFile(entry); }
  }

  private async loadWorkspace(path: string): Promise<void> {
    const session = this.session;
    if (!session) { return; }
    const request = ++this.directoryRequest;
    ++this.fileRequest;
    try {
      const entries = await session.readDirectory(path);
      if (request !== this.directoryRequest || session !== this.session) { return; }
      this.workspacePath = path;
      this.workspaceEntries = entries;
      this.workspaceRoot = this.mode === 'local' ? this.projectTitle(this.projectId) :
        this.mode === 'demo' ? '演示工作区' : this.projectRoot;
    } catch (error) {
      if (request === this.directoryRequest && session === this.session) {
        this.fileNotice = '读取目录失败：' + (error as Error).message;
      }
    }
  }

  private async loadFile(entry: WorkspaceEntry): Promise<void> {
    const session = this.session;
    if (!session) { return; }
    const request = ++this.fileRequest;
    try {
      const content = await session.readFile(entry.path);
      if (request !== this.fileRequest || session !== this.session) { return; }
      this.selectedFilePath = entry.path;
      this.selectedFileContent = content;
      this.renameFileDraft = entry.path;
      this.selectedFileDigest = await this.computeTextSha256(content);
      this.editingFile = false;
      this.editingFileDraft = '';
      this.confirmDeletePath = '';
      this.statusText = '已打开 ' + entry.fileName;
    } catch (error) {
      if (request === this.fileRequest && session === this.session) { this.fileNotice = '读取文件失败：' + (error as Error).message; }
    }
  }

  private async importDocuments(): Promise<void> {
    if (!this.workspace || this.switching || this.isBusy) { return; }
    this.switching = true;
    try {
      const count = await this.workspace.importFiles();
      if (count) {
        this.selectedFilePath = '';
        this.selectedFileContent = '';
        this.selectedFileDigest = '';
        await this.loadWorkspace('/');
        this.fileNotice = '已导入 ' + count + ' 个文件副本';
      }
    } catch (error) {
      await this.loadWorkspace('/');
      this.fileNotice = (error as Error).message;
    } finally { this.switching = false; }
  }

  private async exportContent(chat: boolean): Promise<void> {
    if (!this.workspace || this.switching) { return; }
    this.switching = true;
    try {
      if (chat) {
        const body = '# ' + this.currentTitle + '\n\n' + this.messages.map((item: ChatMessage) => {
          const files = item.images?.map((image: ImageAttachment) => image.name).join('、');
          return '## ' + (item.title || item.role) + '\n\n' + (files ? '附图：' + files + '\n\n' : '') + item.text;
        }).join('\n\n');
        if (await this.workspace.exportText('dda-' + Date.now() + '.md', body)) { this.statusText = '会话已导出'; }
      } else if (await this.workspace.exportFile(this.selectedFilePath)) { this.fileNotice = '已导出选中文件'; }
    } catch (error) {
      this.statusText = '导出失败：' + (error as Error).message;
      this.fileNotice = this.statusText;
    } finally { this.switching = false; }
  }

  private resolveApproval(approved: boolean, alwaysAllow: boolean = false, allowForTask: boolean = false): void {
    if (!this.hasApproval) { return; }
    const request = this.approval;
    this.hasApproval = false;
    this.approvalConfirmPending = '';
    this.approvalDigestOpen = false;
    if (approved && allowForTask) {
      this.localTransport?.grantTurnAutoApprove(this.session?.currentThread() ?? undefined);
    }
    if (approved && alwaysAllow && request.allowKey && canAlwaysAllowTool(request.toolName ?? '')) {
      const exists = this.alwaysAllowRules.some((r: AlwaysAllowRule) =>
        r.projectId === this.projectId && r.key === request.allowKey);
      if (!exists) {
        const nextRule: AlwaysAllowRule = {
          id: 'allow-' + Date.now(),
          projectId: this.projectId,
          key: request.allowKey,
          label: request.command.split('\n')[0] ?? request.allowKey,
          createdAtMs: Date.now()
        };
        this.alwaysAllowRules = [nextRule].concat(this.alwaysAllowRules);
        this.syncLocalTransportAccessPolicy();
      }
    }
    const execRec: ExecutionRecord = {
      id: 'exec-' + request.id,
      kind: approved ? 'lease' : 'approval',
      toolName: request.toolName ?? 'tool',
      summary: request.command.split('\n')[0] ?? '',
      status: approved ? ((alwaysAllow || allowForTask) ? 'AUTO_ALLOWED' : 'APPROVED') : 'DECLINED',
      reason: request.reason,
      runId: this.activeRunId,
      projectId: this.projectId,
      createdAtMs: Date.now(),
      digest: request.digest
    };
    this.executionRecords = [execRec].concat(this.executionRecords).slice(0, 120);
    this.appendMessage({
      id: 'decision-' + request.id,
      role: MessageRole.Tool,
      title: '操作审批',
      toolName: request.toolName,
      runId: this.activeRunId || undefined,
      text: (approved ? (allowForTask ? '已批准（本任务自动放行常规操作）' : (alwaysAllow ? '已始终允许' : '已批准一次')) : '已拒绝') +
        ' · ' + request.command.split('\n')[0] + '\n' + request.reason
    });
    this.clearWechatRemoteRequest(request.id);
    this.session?.resolveApproval(request.id, approved, request.digest);
    this.queueSave();
  }

  private submitClarification(answer: string, selectedOptionId?: string): void {
    if (!this.hasClarification || !answer.trim()) { return; }
    const request = this.clarification;
    this.hasClarification = false;
    this.clarificationDraft = '';
    this.appendMessage({
      id: 'clarify-reply-' + request.id,
      role: MessageRole.User,
      text: answer.trim(),
      runId: this.activeRunId || undefined
    });
    this.clearWechatRemoteRequest(request.id);
    this.session?.resolveClarification(request.id, answer.trim(), selectedOptionId);
    this.queueSave();
  }

  private resetTranscript(): void {
    this.checkpointRequest++;
    this.checkpointState = undefined;
    this.checkpointError = '';
    this.checkpointLoading = false;
    this.activeRunId = '';
    this.replaceAnswerId = '';
    this.focusedRunId = '';
    this.routeFailureText = '';
    this.messages = [];
    this.activeToolIds = [];
    this.expandedToolGroups = [];
    this.collapsedToolGroups = [];
    this.expandedSingleToolIds = [];
    this.collapsedSingleToolIds = [];
    this.activeThinkingId = '';
    this.expandedThinkingIds = [];
    this.collapsedThinkingIds = [];
    this.thinkingStartMs = 0;
    this.expandedToolIds = [];
    this.transcriptAutoScroll = true;
    this.composer = '';
    this.composerModel = '';
    this.composerReasoningEfforts = {};
    this.draftImages = [];
    this.queued = [];
    this.lastUsage = undefined;
    this.sessionMetrics = {
      calls: 0, steps: 0, failures: 0, modelDurationMs: 0, toolDurationMs: 0, ttftMs: 0,
      inputTokens: 0, outputTokens: 0, cachedTokens: 0
    };
    this.inputNotice = '';
    this.currentTitle = '新任务';
    const nowMs: number = Date.now();
    this.currentTaskCreatedAtMs = nowMs;
    this.currentTaskUpdatedAtMs = nowMs;
    this.taskFilter = '';
    this.activeAssistantId = '';
    this.activeToolId = '';
    this.hasApproval = false;
    this.approvalConfirmPending = '';
    this.approvalDigestOpen = false;
    this.hasClarification = false;
    this.clarificationDraft = '';
    this.isBusy = false;
  }

  private async switchMode(next: string): Promise<void> {
    if (this.switching || this.isBusy) { return; }
    if (next === 'remote') {
      const trimmedRemote = this.endpoint.trim();
      if (!/^wss?:\/\/[^\s]+$/.test(trimmedRemote)) {
        this.settingsNotice = '请填写 ws:// 或 wss:// 开头的 App Server 地址';
        this.settingsNoticeError = true;
        return;
      }
      try {
        const parsedRemote = url.URL.parseURL(trimmedRemote);
        const remoteScheme = parsedRemote.protocol.replace(/:$/, '').toLowerCase();
        const remoteHost = parsedRemote.hostname.replace(/^\[|\]$/g, '').toLowerCase();
        const isLoopback = remoteHost === '127.0.0.1' || remoteHost === 'localhost' || remoteHost === '::1';
        if (remoteScheme === 'ws' && !isLoopback) {
          this.settingsNotice = '出于安全限制，非本机地址必须使用加密连接 wss://';
          this.settingsNoticeError = true;
          return;
        }
      } catch (_) {
        this.settingsNotice = 'App Server 地址格式无效，请检查后重试';
        this.settingsNoticeError = true;
        return;
      }
    }
    this.switching = true;
    try {
      await this.persistNow();
      if (next === 'local') {
        await this.restoreLocalWorkbench(true);
        if (!this.hydrated) { this.settingsNotice = this.statusText; this.settingsNoticeError = true; return; }
      } else {
        this.hydrated = false;
        this.mode = next;
        this.localTransport = undefined;
        this.tasks = [];
        this.resetTranscript();
        this.selectedFilePath = '';
        this.selectedFileContent = '';
        this.selectedFileDigest = '';
        this.workspaceEntries = [];
        this.fileNotice = '';
        this.workspaceRoot = '未选择项目';
        this.projectRoot = this.projectRoot.trim() || '/workspace';
        const transport: CodexTransport = next === 'demo' ? new MockCodexTransport() :
          new AppServerWebSocketTransport(this.endpoint.trim(), this.projectRoot);
        await this.attach(transport);
        await this.loadWorkspace(next === 'demo' ? '/' : this.projectRoot);
      }
      this.openPanel('任务对话');
    } catch (error) {
      this.connectionState = ConnectionState.Error;
      this.settingsNotice = (error as Error).message;
      this.settingsNoticeError = true;
      this.statusText = this.settingsNotice;
    } finally { this.switching = false; }
  }

  private recordSessionFailure(): void {
    const prev = this.sessionMetrics;
    this.sessionMetrics = {
      calls: prev.calls,
      steps: prev.steps,
      failures: (prev.failures ?? 0) + 1,
      modelDurationMs: prev.modelDurationMs,
      toolDurationMs: prev.toolDurationMs,
      ttftMs: prev.ttftMs,
      inputTokens: prev.inputTokens,
      outputTokens: prev.outputTokens,
      cachedTokens: prev.cachedTokens,
      generationDurationMs: prev.generationDurationMs,
      ttftSamples: prev.ttftSamples,
      cacheReportedCalls: prev.cacheReportedCalls,
      cacheEligibleInputTokens: prev.cacheEligibleInputTokens,
      latestInputTokens: prev.latestInputTokens
    };
  }

  private recordPhaseStat(phase: string, failed: boolean, usage?: ModelUsage): void {
    const next: PhaseEgressStat[] = [];
    let found = false;
    for (const stat of this.phaseStats) {
      if (stat.phase === phase) {
        found = true;
        next.push({
          phase: stat.phase,
          calls: stat.calls + 1,
          failures: stat.failures + (failed ? 1 : 0),
          inputTokens: stat.inputTokens + (usage?.inputTokens ?? 0),
          outputTokens: stat.outputTokens + (usage?.outputTokens ?? 0),
          cachedTokens: stat.cachedTokens + (usage?.cachedTokens ?? 0)
        });
      } else {
        next.push(stat);
      }
    }
    if (!found) {
      next.push({
        phase: phase,
        calls: 1,
        failures: failed ? 1 : 0,
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cachedTokens: usage?.cachedTokens ?? 0
      });
    }
    this.phaseStats = next;
  }

  private handleBackgroundSessionEvent(event: SessionEvent): void {
    const tid = event.threadId ?? '';
    if (!tid) { return; }
    const idx = this.tasks.findIndex((t: StoredTask) => t.threadId === tid);
    if (idx < 0) { return; }
    const task = this.tasks[idx];
    const msgs = task.messages.slice();
    const title = normalizeDisplayTaskTitle(task.title);
    if (event.kind === SessionEventKind.TurnStarted) {
      if (event.turnId) {
        task.runId = event.turnId;
      }
      task.attentionState = 'running';
      if (this.runningThreadIds.indexOf(tid) < 0) {
        this.runningThreadIds = this.runningThreadIds.concat([tid]);
      }
    } else if (event.kind === SessionEventKind.ThinkingDelta) {
      const msgId = event.itemId || ('bg-assistant-' + tid);
      const found = msgs.findIndex((m: ChatMessage) => m.id === msgId);
      if (found >= 0) {
        const existing = msgs[found];
        msgs[found] = {
          id: existing.id,
          role: existing.role,
          title: existing.title,
          text: existing.text,
          status: existing.status,
          images: existing.images,
          thinkingText: (existing.thinkingText ?? '') + (event.text ?? ''),
          thinkingDurationMs: existing.thinkingDurationMs,
          runId: existing.runId ?? (event.turnId || task.runId || undefined)
        };
      } else {
        msgs.push({
          id: msgId,
          role: MessageRole.Assistant,
          title: 'dda',
          text: '',
          thinkingText: event.text ?? '',
          runId: event.turnId || task.runId || undefined
        });
      }
      task.messages = msgs;
    } else if (event.kind === SessionEventKind.AssistantDelta) {
      const msgId = event.itemId || ('bg-assistant-' + tid);
      const found = msgs.findIndex((m: ChatMessage) => m.id === msgId);
      if (found >= 0) {
        const existing = msgs[found];
        msgs[found] = {
          id: existing.id,
          role: existing.role,
          title: existing.title,
          text: existing.text + (event.text ?? ''),
          status: existing.status,
          images: existing.images,
          thinkingText: existing.thinkingText,
          thinkingDurationMs: existing.thinkingDurationMs,
          runId: existing.runId ?? (event.turnId || task.runId || undefined)
        };
      } else {
        msgs.push({
          id: msgId,
          role: MessageRole.Assistant,
          title: 'dda',
          text: event.text ?? '',
          runId: event.turnId || task.runId || undefined
        });
      }
      task.messages = msgs;
    } else if (event.kind === SessionEventKind.ToolStarted) {
      const toolId = event.itemId || event.id || ('bg-tool-' + Date.now());
      const found = msgs.findIndex((m: ChatMessage) => m.id === toolId);
      if (found < 0) {
        msgs.push({
          id: toolId,
          role: MessageRole.Tool,
          title: event.toolName ? toolActionLabel(event.toolName) : '工具调用',
          toolName: event.toolName,
          networkTarget: event.networkTarget,
          text: event.command ?? event.text ?? '正在调用工具',
          runId: event.turnId || task.runId || undefined
        });
        task.messages = msgs;
      }
    } else if (event.kind === SessionEventKind.CommandOutputDelta) {
      const toolId = event.itemId ?? event.id;
      const found = toolId ? msgs.findIndex((m: ChatMessage) => m.id === toolId) : -1;
      if (found >= 0) {
        const existing = msgs[found];
        msgs[found] = {
          id: existing.id,
          role: existing.role,
          title: existing.title,
          toolName: existing.toolName,
          text: existing.text + (event.text ?? ''),
          status: existing.status,
          runId: existing.runId,
          durationMs: existing.durationMs,
          networkTarget: existing.networkTarget,
          webSources: existing.webSources
        };
        task.messages = msgs;
      }
    } else if (event.kind === SessionEventKind.ToolCompleted) {
      const toolId = event.itemId || event.id || ('bg-tool-' + Date.now());
      const found = msgs.findIndex((m: ChatMessage) => m.id === toolId);
      const computedOutcome = event.outcomeClass ?? classifyHarmonyToolOutcome(event.toolName ?? '', '', event.text ?? '', event.errorCode);
      const status = computedOutcome === TOOL_OUTCOME_BLOCKED ? 'denied' :
        (computedOutcome === TOOL_OUTCOME_HARD_FAILURE ? 'failed' : 'ok');
      if (found >= 0) {
        const target = msgs[found];
        msgs[found] = {
          id: target.id,
          role: target.role,
          title: target.title,
          toolName: target.toolName ?? event.toolName,
          text: target.text,
          status: status,
          durationMs: event.durationMs ?? target.durationMs,
          networkTarget: event.networkTarget ?? target.networkTarget,
          webSources: target.webSources,
          outcomeClass: computedOutcome,
          errorCode: event.errorCode ?? target.errorCode,
          subagentLabel: event.subagentLabel ?? target.subagentLabel,
          runId: target.runId ?? (event.turnId || task.runId || undefined)
        };
      } else {
        msgs.push({
          id: toolId,
          role: MessageRole.Tool,
          title: event.toolName ? toolActionLabel(event.toolName) : '工具调用',
          toolName: event.toolName,
          text: event.text ?? '已完成',
          status: status,
          outcomeClass: computedOutcome,
          errorCode: event.errorCode,
          subagentLabel: event.subagentLabel,
          networkTarget: event.networkTarget,
          runId: event.turnId || task.runId || undefined
        });
      }
      task.messages = msgs;
    } else if (event.kind === SessionEventKind.ApprovalRequired) {
      const req: ApprovalRequest = {
        id: event.requestId ?? event.id, command: event.command ?? '',
        reason: event.reason ?? '请求执行受保护操作。', digest: event.digest,
        toolName: event.toolName, riskLevel: event.riskLevel,
        canAlwaysAllow: event.canAlwaysAllow, canAllowForTask: event.canAllowForTask, allowKey: event.allowKey
      };
      this.bgApprovals.set(tid, req);
      task.attentionState = 'approval';
      this.backgroundAttention = { threadId: tid, title: title, badge: '需授权', message: req.command.slice(0, 60) };
      this.pushWechatRemoteApproval(tid, title, req);
      deliverWorkbenchNotice({
        kind: 'approval_required', title: '后台任务等待审批', body: title + '：' + req.command.slice(0, 80),
        threadId: tid, dedupeKey: req.id
      }, this.notificationsEnabled).catch(() => {});
    } else if (event.kind === SessionEventKind.ClarificationRequired) {
      const creq: ClarificationRequest = {
        id: event.requestId ?? event.id, question: event.question ?? event.text ?? '',
        options: event.options ? event.options.slice() : []
      };
      this.bgClarifications.set(tid, creq);
      task.attentionState = 'approval';
      this.backgroundAttention = { threadId: tid, title: title, badge: '需澄清', message: creq.question.slice(0, 60) };
      this.pushWechatRemoteClarification(tid, title, creq);
      deliverWorkbenchNotice({
        kind: 'clarification_required', title: '后台任务等待回答', body: title + '：' + creq.question.slice(0, 80),
        threadId: tid, dedupeKey: creq.id
      }, this.notificationsEnabled).catch(() => {});
    } else if (event.kind === SessionEventKind.TurnCompleted || event.kind === SessionEventKind.Error) {
      this.runningThreadIds = this.runningThreadIds.filter((id: string) => id !== tid);
      task.incomplete = false;
      task.attentionState = 'unseen';
      const failed = event.kind === SessionEventKind.Error;
      this.backgroundAttention = { threadId: tid, title: title, badge: failed ? '失败' : '已完成', message: event.text ?? '' };
      const schedId = this.scheduleIdByThread.get(tid);
      const schedRunId = this.scheduleRunIdByThread.get(tid);
      if (schedId && schedRunId && this.scheduleStore) {
        this.scheduleStore.markRunFinished(schedId, schedRunId, failed ? 'FAILED' : 'SUCCEEDED',
          event.text ?? (failed ? '失败' : '已完成'), Date.now()).then(() => this.loadAuxStores()).catch(() => {});
        this.scheduleIdByThread.delete(tid);
        this.scheduleRunIdByThread.delete(tid);
      }
      this.flushPendingWechatReply(tid, task.messages, failed, event.text ?? '');
      deliverWorkbenchNotice({
        kind: failed ? 'task_failed' : 'task_completed',
        title: failed ? '后台任务失败' : '后台任务已完成',
        body: title + '：' + (event.text ?? (failed ? '发生错误' : '执行完成')),
        threadId: tid, dedupeKey: tid + ':' + (event.turnId ?? Date.now())
      }, this.notificationsEnabled).catch(() => {});
    }
    task.updatedAtMs = Date.now();
    const updatedTasks = this.tasks.slice();
    updatedTasks[idx] = task;
    this.tasks = updatedTasks;
    this.queueSave();
  }

  private handleSessionEvent(event: SessionEvent): void {
    projectSessionEventToRuntimeEvent(event, ++this.runtimeEventSeq);
    const activeTid = this.session?.currentThread() ?? '';
    if (event.threadId && activeTid && event.threadId !== activeTid &&
      event.kind !== SessionEventKind.ConnectionChanged && event.kind !== SessionEventKind.ThreadStarted) {
      this.handleBackgroundSessionEvent(event);
      return;
    }
    switch (event.kind) {
      case SessionEventKind.ConnectionChanged:
        this.connectionState = event.state ?? ConnectionState.Disconnected;
        this.statusText = event.text ?? this.connectionState;
        if (this.connectionState === ConnectionState.Error || this.connectionState === ConnectionState.Disconnected) {
          this.finishActiveThinking();
          this.finishActiveTools();
          this.isBusy = false; this.hasApproval = false; this.hasClarification = false;
        }
        break;
      case SessionEventKind.ThreadStarted:
        this.statusText = '会话已就绪';
        break;
      case SessionEventKind.TurnStarted:
        this.isBusy = true;
        this.currentTaskUpdatedAtMs = Date.now();
        this.roundUsageReported = false;
        this.toolStartMap.clear();
        this.transcriptAutoScroll = true;
        this.statusText = event.text ?? 'dda 工作中';
        if (event.turnId) {
          this.activeRunId = event.turnId;
        }
        if (this.mode === 'local') {
          this.activeRunId = event.turnId ?? '';
          this.checkpointState = undefined;
          this.persistNow().catch((error: Error) => { this.inputNotice = '本机记录保存失败：' + error.message; });
        }
        this.activeAssistantId = '';
        this.finishActiveTools();
        break;
      case SessionEventKind.RoleActivity:
        this.statusText = event.text ?? '角色编排中';
        this.appendMessage({
          id: 'role-' + Date.now() + '-' + this.messages.length,
          role: MessageRole.Tool,
          title: '角色编排',
          runId: this.activeRunId || undefined,
          text: this.statusText
        });
        break;
      case SessionEventKind.RoutingDecision:
        if (event.routingJson) {
          try {
            const dec = JSON.parse(event.routingJson) as RoutingDecisionRecord;
            this.routingDecisions = [dec].concat(this.routingDecisions).slice(0, 60);
            this.recordPhaseStat('route', false, undefined);
          } catch (_) {}
        }
        break;
      case SessionEventKind.ContextCompacted:
        this.appendMessage({
          id: 'compact-' + Date.now(),
          role: MessageRole.Tool,
          title: '上下文压缩',
          runId: this.activeRunId || undefined,
          text: event.text ?? '已压缩较早的工具记录'
        });
        break;
      case SessionEventKind.ThinkingDelta:
        this.finishActiveTools();
        this.appendThinkingDelta(event);
        break;
      case SessionEventKind.AssistantDelta:
        this.finishActiveTools();
        if (this.firstTokenMs === 0 && this.turnStartMs > 0) {
          this.firstTokenMs = Math.max(1, Date.now() - this.turnStartMs);
        }
        this.appendAssistantDelta(event);
        break;
      case SessionEventKind.ToolStarted:
        this.finishActiveThinking();
        this.activeToolId = event.itemId ?? event.id;
        this.startActiveTool(this.activeToolId);
        this.toolStartMs = Date.now();
        this.toolStartMap.set(this.activeToolId, this.toolStartMs);
        this.sessionMetrics = {
          calls: this.sessionMetrics.calls,
          steps: this.sessionMetrics.steps + 1,
          failures: this.sessionMetrics.failures ?? 0,
          modelDurationMs: this.sessionMetrics.modelDurationMs,
          toolDurationMs: this.sessionMetrics.toolDurationMs,
          ttftMs: this.sessionMetrics.ttftMs,
          inputTokens: this.sessionMetrics.inputTokens,
          outputTokens: this.sessionMetrics.outputTokens,
          cachedTokens: this.sessionMetrics.cachedTokens,
          generationDurationMs: this.sessionMetrics.generationDurationMs,
          ttftSamples: this.sessionMetrics.ttftSamples,
          cacheReportedCalls: this.sessionMetrics.cacheReportedCalls,
          cacheEligibleInputTokens: this.sessionMetrics.cacheEligibleInputTokens,
          latestInputTokens: this.sessionMetrics.latestInputTokens
        };
        this.appendMessage({
          id: this.activeToolId,
          role: MessageRole.Tool,
          title: event.toolName ? toolActionLabel(event.toolName) : '工具调用',
          toolName: event.toolName,
          networkTarget: event.networkTarget,
          runId: this.activeRunId || undefined,
          text: event.command ?? event.text ?? '正在调用工具'
        });
        break;
      case SessionEventKind.CommandOutputDelta:
        this.appendToolDelta(event);
        break;
      case SessionEventKind.ApprovalRequired:
        this.finishActiveThinking();
        this.approval = {
          id: event.requestId ?? event.id,
          command: event.command ?? '',
          reason: event.reason ?? '请求执行受保护操作。',
          digest: event.digest,
          toolName: event.toolName,
          riskLevel: event.riskLevel,
          canAlwaysAllow: event.canAlwaysAllow,
          canAllowForTask: event.canAllowForTask,
          allowKey: event.allowKey
        };
        this.approvalConfirmPending = '';
        this.approvalDigestOpen = false;
        this.hasApproval = true;
        this.statusText = '等待确认';
        this.pushWechatRemoteApproval(activeTid, this.currentTaskTitle(), this.approval);
        this.scheduleScrollToBottom(true);
        break;
      case SessionEventKind.ClarificationRequired:
        this.finishActiveThinking();
        this.clarification = {
          id: event.requestId ?? event.id,
          question: event.question ?? event.text ?? '',
          options: event.options ? event.options.slice() : []
        };
        this.clarificationDraft = '';
        this.hasClarification = true;
        this.statusText = '等待补充说明';
        this.pushWechatRemoteClarification(activeTid, this.currentTaskTitle(), this.clarification);
        this.scheduleScrollToBottom(true);
        this.requestComposerFocus(40);
        break;
      case SessionEventKind.ToolCompleted:
        {
          const completedToolId = event.itemId ?? (this.activeToolIds.includes(event.id) ? event.id : this.activeToolId);
          this.finishActiveTool(completedToolId);
          const startedAt = this.toolStartMap.get(completedToolId) ?? this.toolStartMs;
          this.toolStartMap.delete(completedToolId);
          const computedDuration = event.durationMs ?? (startedAt > 0 ? Math.max(1, Date.now() - startedAt) : undefined);
          let parsedSources: ToolWebSource[] | undefined = undefined;
          if (event.webSourcesJson) {
            try { parsedSources = JSON.parse(event.webSourcesJson) as ToolWebSource[]; } catch (_) {}
          }
          const summaryStr = event.text ?? '';
          const computedOutcome = event.outcomeClass ?? classifyHarmonyToolOutcome(event.toolName ?? '', '', summaryStr, event.errorCode);
          const failedTool = computedOutcome === TOOL_OUTCOME_HARD_FAILURE;
          const idx = this.messages.findIndex((m: ChatMessage) => m.id === completedToolId);
          if (idx >= 0) {
            const target = this.messages[idx];
            const updated: ChatMessage = {
              id: target.id,
              role: target.role,
              text: target.text,
              title: target.title,
              status: computedOutcome === TOOL_OUTCOME_BLOCKED ? 'denied' : (failedTool ? 'failed' : 'ok'),
              images: target.images,
              thinkingText: target.thinkingText,
              thinkingDurationMs: target.thinkingDurationMs,
              toolName: target.toolName ?? event.toolName,
              createdAtMs: target.createdAtMs,
              runId: target.runId,
              durationMs: computedDuration,
              networkTarget: event.networkTarget ?? target.networkTarget,
              webSources: parsedSources ?? target.webSources,
              modelLabel: target.modelLabel,
              outcomeClass: computedOutcome,
              errorCode: event.errorCode ?? target.errorCode,
              subagentLabel: event.subagentLabel ?? target.subagentLabel
            };
            const nextMsgs = this.messages.slice();
            nextMsgs[idx] = updated;
            this.messages = nextMsgs;
          }
          if (startedAt > 0) {
            const toolElapsed = Math.max(1, Date.now() - startedAt);
            this.toolStartMs = 0;
            this.sessionMetrics = {
              calls: this.sessionMetrics.calls,
              steps: this.sessionMetrics.steps,
              failures: this.sessionMetrics.failures ?? 0,
              modelDurationMs: this.sessionMetrics.modelDurationMs,
              toolDurationMs: this.sessionMetrics.toolDurationMs + toolElapsed,
              ttftMs: this.sessionMetrics.ttftMs,
              inputTokens: this.sessionMetrics.inputTokens,
              outputTokens: this.sessionMetrics.outputTokens,
              cachedTokens: this.sessionMetrics.cachedTokens,
              generationDurationMs: this.sessionMetrics.generationDurationMs,
              ttftSamples: this.sessionMetrics.ttftSamples,
              cacheReportedCalls: this.sessionMetrics.cacheReportedCalls,
              cacheEligibleInputTokens: this.sessionMetrics.cacheEligibleInputTokens,
              latestInputTokens: this.sessionMetrics.latestInputTokens
            };
          }
        }
        this.statusText = event.text || '工具执行完成';
        if (this.mode === 'local') { this.loadWorkspace(this.workspacePath); }
        break;
      case SessionEventKind.ModelUsage:
        if (event.usage) {
          this.roundUsageReported = true;
          const u = event.usage;
          this.lastUsage = u;
          const prev = this.sessionMetrics;
          const cacheHit = u.cacheReported === true && u.cachedTokens !== undefined
            ? Math.min(u.cachedTokens, u.inputTokens) : 0;
          const genDelta = u.outputTokens > 0 ? (u.generationMs ?? u.latencyMs ?? 0) : 0;
          this.sessionMetrics = {
            calls: prev.calls + 1,
            steps: prev.steps,
            failures: prev.failures ?? 0,
            modelDurationMs: prev.modelDurationMs + (u.latencyMs ?? 0),
            toolDurationMs: prev.toolDurationMs,
            ttftMs: u.ttftMs !== undefined ? prev.ttftMs + u.ttftMs : prev.ttftMs,
            inputTokens: prev.inputTokens + u.inputTokens,
            outputTokens: prev.outputTokens + u.outputTokens,
            cachedTokens: prev.cachedTokens + cacheHit,
            generationDurationMs: (prev.generationDurationMs ?? 0) + genDelta,
            ttftSamples: u.ttftMs !== undefined ? (prev.ttftSamples ?? 0) + 1 : (prev.ttftSamples ?? 0),
            cacheReportedCalls: (prev.cacheReportedCalls ?? 0) + (u.cacheReported === true ? 1 : 0),
            cacheEligibleInputTokens: (prev.cacheEligibleInputTokens ?? 0) + (u.cacheReported === true ? u.inputTokens : 0),
            latestInputTokens: u.inputTokens > 0 ? u.inputTokens : prev.latestInputTokens
          };
          this.recordPhaseStat('execute', false, u);
        }
        break;
      case SessionEventKind.TurnCompleted:
        this.finishActiveThinking();
        this.finishActiveTools();
        this.isBusy = false;
        this.currentTaskUpdatedAtMs = Date.now();
        this.hasApproval = false;
        this.approvalConfirmPending = '';
        this.hasClarification = false;
        this.statusText = event.text || '准备就绪';
        if (!this.roundUsageReported) {
          this.lastUsage = event.usage;
          if (this.turnStartMs > 0) {
            const totalMs = Math.max(1, Date.now() - this.turnStartMs);
            this.turnStartMs = 0;
            const prev = this.sessionMetrics;
            const cacheReported = event.usage?.cacheReported === true || event.usage?.cachedTokens !== undefined;
            this.sessionMetrics = {
              calls: prev.calls + 1,
              steps: prev.steps,
              failures: prev.failures ?? 0,
              modelDurationMs: prev.modelDurationMs + totalMs,
              toolDurationMs: prev.toolDurationMs,
              ttftMs: this.firstTokenMs || prev.ttftMs,
              inputTokens: prev.inputTokens + (event.usage?.inputTokens ?? 0),
              outputTokens: prev.outputTokens + (event.usage?.outputTokens ?? 0),
              cachedTokens: prev.cachedTokens + (event.usage?.cachedTokens ?? 0),
              generationDurationMs: (prev.generationDurationMs ?? 0) + totalMs,
              ttftSamples: this.firstTokenMs > 0 ? (prev.ttftSamples ?? 0) + 1 : prev.ttftSamples,
              cacheReportedCalls: (prev.cacheReportedCalls ?? 0) + (cacheReported ? 1 : 0),
              cacheEligibleInputTokens: (prev.cacheEligibleInputTokens ?? 0) + (cacheReported ? (event.usage?.inputTokens ?? 0) : 0),
              latestInputTokens: event.usage?.inputTokens && event.usage.inputTokens > 0 ? event.usage.inputTokens : prev.latestInputTokens
            };
            this.recordPhaseStat('execute', false, event.usage);
          }
        } else {
          this.turnStartMs = 0;
        }
        if (event.text === '任务已取消') {
          this.appendMessage({ id: 'cancel-' + event.id, role: MessageRole.System, text: event.text });
        }
        if (this.mode === 'local') {
          this.settleLocalTurn(event.text !== '任务已取消');
          if (activeTid) {
            this.flushPendingWechatReply(activeTid, this.messages, false, event.text ?? '');
          }
          if (event.text !== '任务已取消' && this.dreamAutoEnabled && this.experiences.length > 0) {
            this.runLocalDreamMaintenance();
          }
        }
        break;
      case SessionEventKind.Error:
        this.finishActiveThinking();
        this.finishActiveTools();
        this.isBusy = false;
        this.hasApproval = false;
        this.approvalConfirmPending = '';
        this.hasClarification = false;
        this.recordPhaseStat('execute', true, undefined);
      this.recordSessionFailure();
        this.appendMessage({
          id: 'error-' + Date.now(),
          role: MessageRole.System,
          text: event.text ?? '发生未知错误',
          runId: this.activeRunId || undefined
        });
        if (this.mode === 'local') {
          if (activeTid) {
            this.flushPendingWechatReply(activeTid, this.messages, true, event.text ?? '发生未知错误');
          }
          this.refreshCheckpoint();
        }
        break;
      default:
        break;
    }
    this.queueSave();
  }

  private extractAndRecordTurnExperiences(): void {
    try {
      let lastUserIdx = -1;
      for (let i = this.messages.length - 1; i >= 0; i -= 1) {
        if (this.messages[i].role === MessageRole.User) {
          lastUserIdx = i;
          break;
        }
      }
      if (lastUserIdx < 0) { return; }
      const userPrompt = this.messages[lastUserIdx].text ?? '';
      let taintedByWeb = false;
      const observations: TurnToolObservationInput[] = [];
      for (let i = lastUserIdx + 1; i < this.messages.length; i += 1) {
        const msg = this.messages[i];
        if (msg.role !== MessageRole.Tool) { continue; }
        const tName = (msg.toolName ?? '').toLowerCase();
        if (tName.indexOf('web_') >= 0 || tName.indexOf('browser_') >= 0 || tName.indexOf('network') >= 0) {
          taintedByWeb = true;
        }
        const status = msg.status === 'failed' || msg.status === 'error' ? 'failed' :
          msg.status === 'blocked' ? 'blocked' : 'ok';
        observations.push({
          tool: msg.toolName ?? '',
          command: msg.title && (tName.indexOf('command') >= 0 || tName.indexOf('shell') >= 0 || tName.indexOf('exec') >= 0)
            ? msg.title : undefined,
          status: status,
          errorText: status === 'failed' ? (msg.text ?? '').slice(0, 120) : undefined
        });
      }
      const drafts = extractTurnReusableExperiences(
        this.projectId,
        this.projectTitle(this.projectId),
        userPrompt,
        taintedByWeb,
        observations
      );
      if (drafts.length === 0) { return; }
      const existingInputs: MemoryCandidateInput[] = this.experiences.map((e: StoredExperience): MemoryCandidateInput => ({
        id: e.id, statement: e.statement, scope: e.scope, status: e.status
      }));
      let changed = false;
      let nextList = this.experiences.slice();
      for (let i = 0; i < drafts.length; i += 1) {
        const draft = drafts[i];
        const norm = draft.statement.trim().toLowerCase();
        const duplicate = nextList.some((e: StoredExperience) =>
          e.status === 'ACTIVE' && e.statement.trim().toLowerCase() === norm);
        if (duplicate) { continue; }
        const verified = verifyMemoryCandidate(draft.statement, draft.scope, 'TURN_EXTRACTOR', taintedByWeb, existingInputs, Date.now());
        if (!verified.ok) { continue; }
        const entry: StoredExperience = {
          id: 'exp-auto-' + Date.now() + '-' + i,
          kind: draft.kind === 'SKILL' ? 'SKILL' : 'MEMORY',
          statement: draft.statement,
          scope: draft.scope,
          confidence: draft.confidence,
          sensitivity: 'INTERNAL',
          status: verified.conflictWithId ? 'CONFLICT' : 'ACTIVE',
          version: 1,
          projectId: draft.kind === 'SKILL' ? this.projectId : undefined,
          sourceRunId: this.activeRunId || undefined,
          updatedAtMs: Date.now(),
          expiresAtMs: verified.expiresAtMs,
          conflictWithId: verified.conflictWithId
        };
        nextList = [entry].concat(nextList);
        existingInputs.push({ id: entry.id, statement: entry.statement, scope: entry.scope, status: entry.status });
        changed = true;
      }
      if (changed) {
        this.experiences = nextList;
        this.queueSave();
      }
    } catch (_) {}
  }

  private async settleLocalTurn(completed: boolean): Promise<void> {
    const session = this.session;
    const thread = session?.currentThread();
    const sequence = this.sendSequence;
    const sendQueued = completed && !this.resumingTurn;
    await this.refreshCheckpoint(completed);
    if (completed) {
      this.extractAndRecordTurnExperiences();
    }
    if (!this.pageActive || session !== this.session || thread !== this.session?.currentThread() ||
      sequence !== this.sendSequence) { return; }
    this.queueSave();
    if (sendQueued && !this.checkpointState && !this.checkpointError && !this.checkpointLoading &&
      !this.isBusy && !this.switching && this.queued.length) { await this.sendPrompt(true); }
  }

  private appendThinkingDelta(event: SessionEvent): void {
    const messageId: string = event.itemId || this.activeAssistantId || 'assistant-' + Date.now();
    this.activeAssistantId = messageId;
    const switchedMessage = this.activeThinkingId !== messageId;
    this.activeThinkingId = messageId;
    const next: ChatMessage[] = this.messages.slice();
    let index = -1;
    for (let cursor = 0; cursor < next.length; cursor += 1) {
      if (next[cursor].id === messageId) { index = cursor; break; }
    }
    if (index === -1 || switchedMessage || this.thinkingStartMs === 0) {
      this.thinkingStartMs = Date.now();
    }
    const elapsed = Math.max(0, Date.now() - this.thinkingStartMs);
    if (index === -1) {
      next.push({
        id: messageId,
        role: MessageRole.Assistant,
        title: 'dda',
        text: '',
        thinkingText: event.text ?? '',
        thinkingDurationMs: elapsed,
        runId: this.activeRunId || undefined
      });
    } else {
      const existing = next[index];
      next[index] = {
        id: existing.id,
        role: existing.role,
        title: existing.title,
        text: existing.text,
        status: existing.status,
        images: existing.images,
        thinkingText: (existing.thinkingText ?? '') + (event.text ?? ''),
        thinkingDurationMs: elapsed,
        runId: existing.runId
      };
    }
    this.messages = next;
    this.scheduleScrollToBottom();
  }

  private appendAssistantDelta(event: SessionEvent): void {
    this.currentTaskUpdatedAtMs = Date.now();
    const messageId: string = event.itemId || this.activeAssistantId || 'assistant-' + Date.now();
    this.activeAssistantId = messageId;
    const next: ChatMessage[] = this.messages.slice();
    let index: number = -1;
    for (let cursor = 0; cursor < next.length; cursor += 1) {
      if (next[cursor].id === messageId) {
        index = cursor;
        break;
      }
    }
    let updatedText: string = event.text ?? '';
    if (index === -1) {
      next.push({
        id: messageId,
        role: MessageRole.Assistant,
        title: 'dda',
        text: updatedText,
        runId: this.activeRunId || undefined,
        modelLabel: this.mode === 'local' ? (this.effectiveModelForCurrentTask() || undefined) : undefined
      });
    } else {
      const existing: ChatMessage = next[index];
      updatedText = (messageId === this.replaceAnswerId ? '' : existing.text) + (event.text ?? '');
      next[index] = {
        id: existing.id,
        role: existing.role,
        title: existing.title,
        text: updatedText,
        status: existing.status,
        images: existing.images,
        thinkingText: existing.thinkingText,
        thinkingDurationMs: existing.thinkingDurationMs,
        runId: existing.runId,
        modelLabel: existing.modelLabel ?? (this.mode === 'local' ? (this.effectiveModelForCurrentTask() || undefined) : undefined)
      };
    }
    const inlineState = splitInlineThinking(updatedText);
    if (inlineState.inThinking) {
      this.activeThinkingId = messageId;
    } else if ((event.text ?? '').length > 0 && this.activeThinkingId === messageId) {
      this.finishActiveThinking();
    }
    this.messages = next;
    if (messageId === this.replaceAnswerId) { this.replaceAnswerId = ''; }
    this.scheduleScrollToBottom();
  }

  private appendToolDelta(event: SessionEvent): void {
    const messageId: string = event.itemId ?? this.activeToolId;
    const next: ChatMessage[] = this.messages.slice();
    for (let index = 0; index < next.length; index += 1) {
      if (next[index].id === messageId) {
        const existing: ChatMessage = next[index];
        next[index] = {
          id: existing.id,
          role: existing.role,
          title: existing.title,
          toolName: existing.toolName,
          text: existing.text + (event.text ?? ''),
          status: existing.status,
          runId: existing.runId,
          durationMs: existing.durationMs,
          networkTarget: existing.networkTarget,
          webSources: existing.webSources
        };
        this.messages = next;
        this.scheduleScrollToBottom();
        return;
      }
    }
  }

  private appendMessage(message: ChatMessage): void {
    this.currentTaskUpdatedAtMs = message.createdAtMs ?? Date.now();
    this.messages = this.messages.concat([message]);
    this.scheduleScrollToBottom();
  }
}
