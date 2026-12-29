import type { ContinuousVerifierConfig } from './verifier-config';
import type { ComposerImageAttachment } from './image-attachments';
import type { ReasoningEffort } from './reasoning-effort';

export type ConnectionState = 'DISCONNECTED' | 'CONNECTING' | 'READY' | 'ERROR';
export type ConnectionMode = 'MOCK' | 'LOCAL_RUNTIME';
export type RuntimeExecutionMode = 'CONTROLLED';
export type RunState =
  | 'CREATED'
  | 'CLASSIFYING'
  | 'PRECHECKING'
  | 'ROUTING'
  | 'ALLOCATING_CONTEXTS'
  | 'PLANNING'
  | 'EXECUTING_READ'
  | 'SAFETY_EVALUATING'
  | 'WAITING_APPROVAL'
  | 'EXECUTING'
  | 'VERIFYING'
  | 'DIAGNOSING'
  | 'RECOVERING'
  | 'PAUSING'
  | 'PAUSED'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'PAUSED_UNSUPPORTED';
export type TimelineKind = 'USER' | 'AGENT' | 'STATUS' | 'WORKSPACE' | 'ERROR';
export type TimelineStatus = 'PENDING' | 'STREAMING' | 'COMPLETE' | 'ERROR';
export type ToolOutcomeClass = 'EXPECTED_MISS' | 'BLOCKED' | 'HARD_FAILURE';

export interface ConnectionReadModel {
  state: ConnectionState;
  mode: ConnectionMode;
  label: string;
}

export interface RuntimeReadModel {
  releaseChannel?: string;
  buildId?: string;
  platform: 'WINDOWS' | 'WEB_PREVIEW';
  version: string;
  /** Legacy capability field, independent of the execution mode. */
  readOnly: boolean;
  workspaceRead: boolean;
  commandExecution: boolean;
  networkSideEffects: boolean;
  runtimeReady?: boolean;
  nodeVersion?: string | null;
  model?: RuntimeModelSummary | null;
  configLoaded?: boolean;
  contextSidecar?: RuntimeContextSidecarStatus;
  dreamMaintenance?: RuntimeDreamMaintenanceStatus;
  /** Fresh per-invoke health only. Steps 3–5 are not visible here. */
  cellsAvailability?: CellsAvailabilityReadModel;
}

export interface CellsAvailabilityReadModel {
  available: boolean;
  reason?: string;
  source?: 'fresh-health' | 'live-session';
  sandboxAvailable?: boolean;
}

export interface CellsSessionReadModel {
  available: boolean;
  reason?: string;
  source: 'live-session';
  sandboxAvailable?: boolean;
}

export type ModelProviderKind = 'openai' | 'openai-responses' | 'openai-chat' | 'compatible' | 'anthropic' | 'deepseek';
export type ModelProtocolKind = 'responses' | 'chat-completions' | 'anthropic-messages' | 'deepseek-harness';

export interface ModelProviderEntry {
  id: string;
  name?: string;
  enabled?: boolean;
  provider: ModelProviderKind;
  protocol?: ModelProtocolKind;
  model: string;
  visionModel?: string;
  baseURL?: string;
  endpoint?: string;
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  sessionHeader?: string;
  reasoningEffort?: ReasoningEffort;
}

export interface ModelConfig {
  schemaVersion: '1.0';
  provider: ModelProviderKind;
  protocol: ModelProtocolKind;
  model: string;
  /** Optional fallback vision model used automatically when the primary model does not support vision. */
  visionModel?: string;
  baseURL?: string;
  endpoint?: string;
  apiKeyEnv: string;
  sessionHeader?: string;
  reasoningEffort?: ReasoningEffort;
  customInstructions?: string;
  /** Active default provider entry ID when multi-provider `providers` is configured. */
  activeProviderId?: string;
  /** Named model provider connections for cross-provider switching, vision fallback, and multi-model councils. */
  providers?: ModelProviderEntry[];
  /** Per-model context window in tokens. Reaching it compresses older tool rounds. */
  modelContextLimits?: Record<string, number>;
  /** Per-model default reasoning effort persisted when saving model settings. */
  modelReasoningEfforts?: Record<string, ReasoningEffort>;
  decision?: JevDecisionConfig;
  /** Optional text-to-image / visual storyboard model config for short-drama live-action generation. */
  imageGeneration?: ImageGenerationConfig;
  // Operator-set continuous-verifier budget and thresholds. Leaving the section
  // out keeps the runtime defaults; clearing every field removes it again.
  verifier?: ContinuousVerifierConfig;
}

export type ImageGenerationRefMode = 'auto' | 'openai-edits' | 'reference-body' | 'prompt-only';

export interface ImageGenerationConfig {
  enabled?: boolean;
  baseURL?: string;
  endpoint?: string;
  apiKeyEnv?: string;
  model?: string;
  refMode?: ImageGenerationRefMode;
}

export interface JevDecisionConfig {
  enabled?: boolean;
  enforce?: boolean;
  endpoint?: string;
  apiKeyEnv?: string;
  model?: string;
  timeoutMs?: number;
  maxStateChars?: number;
  fallback?: JevDecisionFallbackConfig;
}

export interface JevDecisionFallbackConfig {
  enabled?: boolean;
  endpoint?: string;
  apiKeyEnv?: string;
  model?: string;
  timeoutMs?: number;
  verificationTimeoutMs?: number;
}

export interface ModelConfigResponse {
  config: ModelConfig;
  configPath: string;
  exists: boolean;
}

export type RuntimeContextSidecarState =
  | 'DISABLED'
  | 'MISCONFIGURED'
  | 'UNAVAILABLE'
  | 'STARTING'
  | 'READY'
  | 'EXTERNAL'
  | 'DEGRADED'
  | 'STOPPED';

export interface RuntimeContextSidecarStatus {
  enabled: boolean;
  state: RuntimeContextSidecarState | string;
  managed: boolean;
  running: boolean;
  ready: boolean;
  pid?: number | null;
  startedAtMs?: number | null;
  errorCode?: string | null;
}

export interface RuntimeDreamMaintenanceStatus {
  enabled: boolean;
  state: string;
  running: boolean;
  pid?: number | null;
  projectId?: string | null;
  intervalMs?: number;
  failureLimit?: number;
  startedAtMs?: number | null;
  lastEventAtMs?: number | null;
  cycleCount?: number;
  consecutiveFailures?: number;
  lastErrorCode?: string | null;
}

export interface RunReadModel {
  runId: string;
  title: string;
  state: RunState;
  startedAtMs: number;
}

export interface ThreadReadModel {
  id: string;
  title: string;
  cwd: string;
  turnCount: number;
  resumable?: boolean;
  resumeMode?: 'NONE' | 'PREPARATION' | 'PLAN' | 'INVALID';
  recoveryBlock?: {
    reasonCode: 'SIDE_EFFECT_OUTCOME_UNCERTAIN' | 'VERIFICATION_SERVICE_UNAVAILABLE';
    stepIds: string[];
    verificationOnly?: boolean;
  };
  createdAtMs: number;
  updatedAtMs: number;
  forkedFrom?: string;
  /** Stable conversation id. Later runs of this task join this session. */
  sessionId?: string;
  state?: 'IDLE' | 'RUNNING' | 'PAUSED' | 'FAILED' | 'COMPLETED';
  checkpoint?: {
    runId?: string;
    phase?: string;
    state?: string;
    plan?: unknown;
    blockers?: string[];
  };
}

export type SubAgentState = 'STARTING' | 'RUNNING' | 'WAITING' | 'SKIPPED' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'CLOSED';

export interface SubAgentReadModel {
  agentId: string;
  runId?: string;
  name: string;
  role?: string;
  task: string;
  state: SubAgentState;
  startedAtMs: number;
  updatedAtMs: number;
  mode?: 'readonly' | 'workspace_write';
  isolation?: 'worktree' | 'shared_scoped' | 'readonly';
  dependsOn?: string[];
  worktreeBranch?: string;
  changedFilesCount?: number;
  toolCallsCount?: number;
  model?: string;
  turn?: number;
  totalTokens?: number;
  round?: number;
  currentTool?: string;
  errorCode?: string;
  integrated?: boolean;
  summaryPreview?: string;
  runtimeRole?: string;
  runtimeRunId?: string;
  executionKind?: 'MODEL' | 'RULE' | 'SYSTEM';
  workStarted?: boolean;
  activityStopped?: boolean;
}

export type CouncilPhase = 'PROPOSALS' | 'CRITIQUE' | 'SYNTHESIS' | 'COMPLETED';
export type CouncilOutcome = 'CONSENSUS' | 'RECOMMEND_WITH_CAVEATS' | 'SPLIT_NEEDS_VERIFICATION' | 'ABSTAIN';

export interface CouncilExpertReadModel {
  id: string;
  name: string;
  role: string;
  model?: string;
  status?: string;
  roundsParticipated?: number;
  totalTokens?: number;
}

export interface CouncilReadModel {
  councilId: string;
  runId?: string;
  topic: string;
  preset: string;
  presetLabel?: string;
  state: 'RUNNING' | 'COMPLETED' | 'FAILED';
  phase: CouncilPhase;
  roundsPlanned?: number;
  roundsCompleted?: number;
  outcome?: CouncilOutcome;
  confidence?: 'HIGH' | 'MEDIUM' | 'LOW';
  verdictPreview?: string;
  chairModel?: string;
  expertCount?: number;
  succeededCount?: number;
  failedCount?: number;
  distinctModels?: string[];
  isMultiModel?: boolean;
  consensusCount?: number;
  disagreementCount?: number;
  totalTokens?: number;
  durationMs?: number;
  experts: CouncilExpertReadModel[];
  startedAtMs: number;
  updatedAtMs: number;
}

export interface TimelineItem {
  itemId: string;
  runId?: string;
  kind: TimelineKind;
  title: string;
  body: string;
  status: TimelineStatus;
  createdAtMs: number;
  eventId?: string;
  eventSequence?: number;
  operationId?: string;
  /** Stable correlation id for a live tool request/result pair. */
  toolCallId?: string;
  sourceRole?: string;
  pluginVersion?: string;
  digest?: string;
  commandText?: string;
  /** Concise single-line failure summary (test counts, error codes, first error) shown above raw outputTail. */
  failureSummary?: string;
  /** Actionable runtime diagnostic hint (e.g. CLI argument fix or network/proxy guidance). */
  diagnosticHint?: string;
  /** Bounded stderr/stdout tail shown under a failed process tool's message. */
  outputTail?: string;
  /** Process exit code. Null means the process ended without a numeric code. */
  exitCode?: number | null;
  /** Structured workspace-relative path from the tool payload; never extracted from body text. */
  targetPath?: string;
  /** Structured network request target (URL, search query, or browser action) from the tool payload. */
  networkTarget?: string;
  toolName?: string;
  evidenceKind?: string;
  failureReasonCode?: string;
  /** Runtime classification used to keep expected probes out of failure totals. */
  failureClass?: ToolOutcomeClass;
  diagnosticDetail?: string;
  truncated?: boolean;
  /** Worker READY fields. Badge only when both match WINDOWS_NO_OS_SANDBOX + none. */
  warning?: string;
  sandbox?: string;
  journalPath?: string;
  cellState?: 'STARTED' | 'UNKNOWN' | 'RESET';
  /** Live host.request rows for a Windows desktop cell. Merged by epoch + toolCallId. */
  rows?: CellExecRow[];
  /** The matching tool step is waiting for the user's approval. */
  awaitingApproval?: boolean;
  /** Live stage progress message emitted while a long-running tool is active. */
  progressMessage?: string;
  /** User-supplied image attachments displayed in the live conversation bubble. */
  images?: ComposerImageAttachment[];
  /** True when this row is a Cursor/Codex-style collapsible model thinking block. */
  thinking?: boolean;
  /** Role label for thinking rows (e.g. '思考规划', '思考过程'). */
  thinkingLabel?: string;
  /** Timestamp when this thinking segment completed. */
  thinkingCompletedAtMs?: number;
  /** Tool execution duration in milliseconds, when reported. */
  durationMs?: number;
  /** Actual model or direct execution label that produced an AGENT reply. */
  modelLabel?: string;
}

export type CellExecRowState =
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED'
  | 'REFUSED'
  | 'DECLINED'
  | 'EXPIRED'
  | 'UNKNOWN'
  | 'CANCELLED';

export interface CellExecRow {
  epoch: string;
  toolCallId: string;
  requestId?: string;
  cellId?: string;
  cellOpIndex: number;
  classification: 'read' | 'effect' | 'refused';
  kind?: string;
  title: string;
  state: CellExecRowState;
  errorCode?: string;
  approvalRequestId?: string;
  approvalWaiting?: boolean;
  approvalWaitMs?: number;
  approvalStartedAt?: number;
  startedAtMs?: number;
  durationMs?: number;
  output?: string;
  outputBytes?: number;
  truncated?: boolean;
  journalPath?: string;
}

export interface ApprovalReadModel {
  requestId: string;
  capability: string;
  requestDigest: string;
  subagentId?: string;
  subagentName?: string;
  worktreeBranch?: string;
  intentId?: string;
  approvalId?: string;
  risk?: 'LOW' | 'MEDIUM' | 'HIGH';
  scope?: {
    capability?: string;
    snapshotDigest?: string;
  };
  policyVersion?: string;
  approvalExpiresAt?: number;
  leaseId?: string;
  leaseExpiresAt?: number;
  leaseState?: 'ISSUED' | 'CLAIMED' | 'CONSUMED' | 'FAILED';
  executionOk?: boolean;
  command?: string;
  path?: string;
  cwd?: string;
  host?: string;
  port?: number;
  scheme?: string;
  method?: string;
  connectorId?: string;
  connectorType?: string;
  connectorTool?: string;
  state: 'REQUESTED' | 'APPROVED' | 'DECLINED' | 'EXPIRED' | 'CANCELLED';
  createdAtMs: number;
  cellOpIndex?: number;
  /** Display name for requestDigest. Approval still compares requestDigest only. */
  fingerprint?: string;
  codePreview?: string;
  toolName?: string;
  warning?: string;
  sandbox?: string;
  reasonCodes?: string[];
  commandPreview?: string;
  commandPreviewTruncated?: boolean;
  canAlwaysAllow?: boolean;
  alwaysAllowSaved?: boolean;
  canAllowForTask?: boolean;
  taskAllowGranted?: boolean;
  reviewKind?: 'DANGER' | 'REVIEW' | 'UNKNOWN';
  filePreview?: string;
  filePreviewKind?: 'DIFF' | 'CONTENT';
  filePreviewTruncated?: boolean;
  contentBytes?: number;
  networkUrl?: string;
  networkPreview?: string;
  networkPreviewTruncated?: boolean;
}

export interface WorkspaceEntry {
  name: string;
  relativePath: string;
  kind: 'DIRECTORY' | 'FILE';
  sizeBytes: number;
}

export interface WorkspaceFile {
  relativePath: string;
  content: string;
  contentDigest: string;
  totalBytes: number;
  truncated: boolean;
  binary: boolean;
}

export interface WorkspaceReadModel {
  granted: boolean;
  rootLabel: string;
  rootPath?: string;
  currentPath: string;
  entries: WorkspaceEntry[];
  stale: boolean;
  selectedFile?: WorkspaceFile;
}

export interface ComposerReadModel {
  mode: RuntimeExecutionMode;
  enabled: boolean;
  placeholder: string;
}

export type RuntimePluginGovernanceStatus =
  | { state: 'AVAILABLE' }
  | { state: 'BLOCKED'; errorCode: 'PLUGIN_GOVERNANCE_INVALID' | 'PLUGIN_GOVERNANCE_READ_FAILED' };

export interface HarnessReadModel {
  schemaVersion: '1.0';
  projectionVersion: number;
  connection: ConnectionReadModel;
  runtime: RuntimeReadModel;
  activeRun?: RunReadModel;
  activeThreadId?: string;
  resumeThreadId?: string;
  threads: ThreadReadModel[];
  subAgents: SubAgentReadModel[];
  councils?: CouncilReadModel[];
  approvals: ApprovalReadModel[];
  feedback: RuntimeFeedbackSummary[];
  memories: RuntimeMemoryRecord[];
  dreamRuns: RuntimeDreamRun[];
  plugins: RuntimePluginGovernanceRecord[];
  pluginVersions: RuntimePluginVersionSummary[];
  pluginGovernanceStatus?: RuntimePluginGovernanceStatus;
  evolutionProposals: RuntimeEvolutionProposal[];
  evolutionReports: RuntimeEvolutionReport[];
  evolutionControl?: EvolutionControlState;
  decisions: RuntimeDecisionNode[];
  continuousVerification?: ContinuousVerificationRecord[];
  processVerification?: ProcessVerificationReadModel;
  supportBundle?: RuntimeSupportBundleReadiness;
  modelEgress?: RuntimeModelEgressSummary;
  modelUsage?: RuntimeModelUsageSummary;
  timeline: TimelineItem[];
  workspace: WorkspaceReadModel;
  composer: ComposerReadModel;
  /** Live session-keep cells state. Fresh health must not overwrite this. */
  cellsSession?: CellsSessionReadModel;
}

export interface ContinuousVerificationRecord {
  eventId: string;
  runId: string;
  stepId?: string;
  kind: 'CandidateVerificationSample' | 'CandidateVerificationCompleted';
  modelId?: string;
  eventSequence: number;
  leftId?: string;
  rightId?: string;
  leftScore?: number;
  rightScore?: number;
  leftVariance?: number;
  rightVariance?: number;
  leftDistribution?: ContinuousVerificationDistribution[];
  rightDistribution?: ContinuousVerificationDistribution[];
  config?: Record<string, unknown>;
  comparisonCount?: number;
  ranking?: Array<{ candidateId?: string; score?: number }>;
}

// Token-only probability evidence behind a continuous score. The runtime
// projection never carries prompt, output or reasoning text here.
export interface ContinuousVerificationDistribution {
  token: string;
  probability: number;
  value: number;
}

// The process (step) verifier's continuous A-T expectation. `score` is host
// derived from token probabilities, so the UI never shows a model-authored
// status or number as verification evidence.
export interface ProcessVerificationReadModel {
  status?: string;
  score?: number;
  variance?: number;
  distribution?: ContinuousVerificationDistribution[];
  method?: string;
  // The evidence channel, or the degradation reason when the host refused to
  // synthesise a score. Surfaced verbatim from the token-only projection.
  source?: string;
  thresholds?: { passThreshold: number; failThreshold: number };
  failureCodes?: string[];
  lastRunId?: string;
  lastEventSequence?: number;
}

export interface RuntimeSnapshot {
  releaseChannel?: string;
  buildId?: string;
  platform: 'WINDOWS';
  version: string;
  readOnly: boolean;
  workspaceRead: true;
  commandExecution: boolean;
  networkSideEffects: false;
  runtimeReady?: boolean;
  nodeVersion?: string | null;
  model?: RuntimeModelSummary | null;
  configLoaded?: boolean;
  contextSidecar?: RuntimeContextSidecarStatus;
  dreamMaintenance?: RuntimeDreamMaintenanceStatus;
  cellsAvailability?: CellsAvailabilityReadModel;
}

export interface WorkspaceGrant {
  rootLabel: string;
  rootPath?: string;
}

export interface RuntimePluginSummary {
  id: string;
  name: string;
  version: string;
  lifecycle: string;
  source: string;
  digest: string;
}

export interface RuntimeToolSummary {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly: boolean;
}

export interface RuntimeWorkspaceSummary {
  granted: boolean;
  rootLabel?: string;
  snapshotDigest?: string;
  entryCount?: number;
}

export interface RuntimeEvolutionSummary {
  proposalCount: number;
  store: 'PERSISTED' | 'MEMORY_ONLY';
  evaluationStore?: 'PERSISTED' | 'MEMORY_ONLY';
  outcomeCount?: number;
  evaluationError?: string;
}

export interface RuntimeTrajectorySummary {
  store: 'PERSISTED' | 'MEMORY_ONLY';
  eventCount: number;
}

export interface RuntimeVerificationCheck {
  id: string;
  status: string;
  message: string;
  evidence?: string[];
}

export interface RuntimeVerificationSummary {
  status: 'PASS' | 'FAIL' | 'UNKNOWN' | 'CONTINUE' | 'STALLED' | 'UNCERTAIN';
  summary: string;
  failureCodes?: string[];
  nextAction?: string;
  checks: RuntimeVerificationCheck[];
  semantic?: {
    status: 'PASS' | 'FAIL' | 'ABSTAIN';
    summary: string;
    progress?: number;
    evidenceRefs?: string[];
    failureCodes?: string[];
    source?: string;
    required?: boolean;
    modelIdentity?: Record<string, unknown>;
    gate?: Record<string, unknown>;
  };
}

export interface RuntimeContextSummary {
  provider: string;
  status: 'COMMITTED' | 'DEGRADED' | string;
  recalledCount?: number;
  usedCount?: number;
  recordedCount?: number;
  committedCount?: number;
  recallError?: string;
  failures?: Array<{ operation?: string; errorCode?: string }>;
}

export interface RuntimeCancellation {
  cancelled: boolean;
}

export interface RuntimeProcessStatus {
  running: boolean;
  pid?: number | null;
  startedAtMs?: number | null;
  lastHeartbeatAtMs?: number | null;
  healthy: boolean;
}

export interface RuntimeRemoteRecoveryStatus {
  state: 'LOCAL_ONLY' | 'CONFIGURED' | 'UNAVAILABLE';
  endpoint?: string | null;
  checkedAtMs?: number;
  reason?: string;
}

export interface RuntimeRecoveryResponse {
  ok: true;
  reconciled: number;
  execution: {
    reconciled: number;
    records: RuntimeExecutionRecord[];
  };
  roles: {
    reconciled: number;
    contexts: Array<Record<string, unknown>>;
  };
  dream?: { reconciled?: number; records?: Array<Record<string, unknown>> };
  workspace?: { status?: string; head?: string | null; observationDigest?: string | null; changedFiles?: number; staged?: number; unstaged?: number; untracked?: number; conflicted?: number; statusCodes?: string[]; pathDigests?: string[]; pathDigestTruncated?: boolean };
  remote?: RuntimeRemoteRecoveryStatus;
  pendingApprovals?: number;
  pendingApprovalRecords?: Array<Record<string, unknown>>;
  revokedLeases?: number;
  revokedLeaseRecords?: Array<Record<string, unknown>>;
  leaseRecords?: RuntimeExecutionRecord[];
}

export interface RuntimeTaskOptions {
  threadId?: string;
  resume?: boolean;
  forceResume?: boolean;
  verificationOnly?: boolean;
  /** Per-task reasoning effort selected by the operator ('auto' | 'off' | 'low' | 'medium' | 'high' | 'max'). */
  reasoningEffort?: ReasoningEffort;
  /** Per-task execution guardrails selected by the operator. */
  maxToolRounds?: number;
  maxTokens?: number;
  maxCost?: number;
  executionMode?: RuntimeExecutionMode;
  leaseCapabilities?: string[];
  leaseCommands?: string[];
  leaseNetworkTargets?: NetworkTargetOption[];
  /** Stable frontend session id; the host reserves its own runtime slot for it. */
  clientSessionId?: string;
  /** Workspace root frozen at launch so later project switches can't move it. */
  workspacePath?: string;
  /** Explicitly launch without falling back to the global active workspace. */
  unboundProject?: boolean;
  /** Validated multimodal image inputs attached to this user turn. */
  images?: Array<{ name?: string; mediaType: string; dataUrl: string }>;
}

export interface NetworkTargetOption {
  host: string;
  port?: number;
  scheme?: 'https' | 'http';
  methods?: string[];
}

export interface RuntimeExecutionRecord {
  recordId: string;
  recordType: 'intent' | 'approval' | 'lease';
  state: string;
  capability?: string;
  operationId?: string;
  intentId?: string;
  approvalId?: string;
  runId?: string;
  recordDigest?: string;
  createdAtMs: number;
  updatedAtMs: number;
  requestSummary?: Record<string, unknown>;
  commands?: string[];
  expiresAt?: number;
  transition?: { from?: string; to?: string; atMs?: number; metadata?: Record<string, unknown> };
  transitionHistory?: Array<{ from?: string; to?: string; atMs?: number; metadata?: Record<string, unknown> }>;
}

export interface RuntimeExecutionStateResponse {
  ok: true;
  records: RuntimeExecutionRecord[];
}

export interface RuntimeProjection {
  schemaVersion: '1.0';
  projectionVersion: number;
  projectionChecksum: string;
  lastEventSequence: Record<string, number>;
  runCount: number;
  runs: Array<{ runId: string; title: string; state: string; startedAtMs: number; lastEventSequence: number; terminal: boolean }>;
  timeline: Array<{ itemId: string; runId: string; kind: string; title: string; status: string; createdAtMs: number; eventId: string; eventSequence: number }>;
  approvals: Array<Record<string, unknown>>;
  decisions?: RuntimeDecisionNode[];
  continuousVerification?: ContinuousVerificationRecord[];
  workspace: Record<string, unknown>;
  verifier: Record<string, unknown>;
  unknownEventKinds: string[];
  timelinePage?: RuntimeTimelinePage;
}

export interface RuntimeDecisionNode {
  decisionId: string;
  runId?: string;
  decisionType?: string;
  role?: string;
  stepId?: string;
  agentInstanceId?: string;
  parentDecisionIds?: string[];
  supersedesDecisionId?: string;
  status: string;
  optionCount: number;
  options?: RuntimeDecisionOption[];
  selectedOptionId?: string;
  reasonCodes?: string[];
  selectionCriteria?: string[];
  outcomeStatus?: string;
  eventId?: string;
  eventSequence?: number;
  updatedAtMs?: number;
}

export interface RuntimeDecisionOption {
  optionId: string;
  actionKind?: string;
  expectedQuality?: number;
  expectedCost?: number;
  expectedLatencyMs?: number;
  rejectionReasonCodes: string[];
}

export interface RuntimeTimelinePage {
  items: RuntimeProjection['timeline'];
  cursor: number;
  limit: number;
  total: number;
  hasMore: boolean;
  nextCursor?: number;
}

export interface RuntimeFeedbackSummary {
  feedbackId?: string;
  runId?: string;
  outcomeStatus?: string;
  eventId?: string;
  eventSequence?: number;
  scenarioKey?: string;
  candidateKey?: string;
  [key: string]: unknown;
}

export interface RuntimeDashboardResponse {
  ok: true;
  summaryOnly?: boolean;
  deletedRunIds?: string[];
  projection?: RuntimeProjection;
  projectionError?: string;
  supportBundle?: RuntimeSupportBundleReadiness;
  modelEgress?: RuntimeModelEgressSummary;
  modelUsage?: RuntimeModelUsageSummary;
  threads: ThreadReadModel[];
  execution: RuntimeExecutionStateResponse;
  feedback: RuntimeFeedbackSummary[];
  memories: RuntimeMemoryRecord[];
  dreams: RuntimeDreamRun[];
  plugins: RuntimePluginGovernanceRecord[];
  pluginVersions?: RuntimePluginVersionSummary[];
  pluginGovernanceStatus?: RuntimePluginGovernanceStatus;
  evolution: {
    proposals: RuntimeEvolutionProposal[];
    reports: RuntimeEvolutionReport[];
    control: EvolutionControlState;
  };
}

export interface RuntimeSupportBundleReadiness {
  ok: boolean;
  privacy: {
    rawPromptIncluded: false;
    modelOutputIncluded: false;
    reasoningIncluded: false;
    credentialsIncluded: false;
    sourceCodeIncluded: false;
    rawTrajectoryIncluded: false;
    commandTextIncluded: false;
    scan: { ok: boolean; violations: Array<{ path: string; reason: string }> };
  };
  stores: Record<string, Record<string, unknown>>;
  exportInvocation: string;
  evidenceSource: string;
}

export interface RuntimeModelEgressBucket {
  calls: number;
  failures: number;
  expectedCost: number | null;
  actualCost: number | null;
  expectedCostKnown: number;
  actualCostKnown: number;
  expectedTokens: number;
  actualTokens: number;
  latencyMs: number;
}

export interface RuntimeModelEgressSummary {
  schemaVersion: string;
  recordCount: number;
  totals: RuntimeModelEgressBucket;
  byProvider: Record<string, RuntimeModelEgressBucket>;
  byPhase: Record<string, RuntimeModelEgressBucket>;
  byCandidate: Record<string, RuntimeModelEgressBucket & { provider?: string; modelId?: string }>;
  redaction: { promptIncluded: false; outputIncluded: false; credentialsIncluded: false };
}

export interface RuntimeModelUsageBucket {
  schemaVersion: string;
  calls: number;
  usageReportedCalls: number;
  cacheReportedCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheEligibleInputTokens: number;
  cachedInputTokens: number;
  uncachedInputTokens: number;
  cacheHitRate: number | null;
  cacheCoverage: number | null;
  estimated: false;
  source: 'PROVIDER_USAGE';
  prefixChangedCalls: number;
}

export interface RuntimeModelUsageSummary extends RuntimeModelUsageBucket {
  status: 'REPORTED' | 'UNKNOWN';
  reason?: 'PROVIDER_CACHE_USAGE_NOT_REPORTED' | 'NO_RECORDED_PROVIDER_USAGE';
  historicalCoverage: 'SINCE_USAGE_INSTRUMENTATION';
  legacyEgressRecords: number;
  byModel: Record<string, RuntimeModelUsageBucket>;
}

export interface EvolutionControlState {
  enabled: boolean;
  reason?: string;
  actor?: string;
  changedAtMs: number;
  commandId?: string;
}

export interface RuntimeSkillRecord {
  id: string;
  ref: string;
  name: string;
  description: string;
  source: 'user' | 'builtin';
  enabled: boolean;
  matches: string[];
  roles: string[];
  instructions?: string;
  markdown?: string;
  path?: string;
  contentDigest?: string;
  bytes?: number;
  updatedAtMs?: number;
}

export interface RuntimeCouncilExpertSpec {
  id?: string;
  name: string;
  role?: string;
  lens: string;
  modelId?: string;
  modelTier?: 'fast' | 'default' | 'reasoning';
  focusPaths?: string[];
}

export interface RuntimeCouncilDefinition {
  id: string;
  ref: string;
  name: string;
  description: string;
  source: 'user' | 'builtin';
  enabled: boolean;
  matches: string[];
  rounds: number;
  modelDiversity: 'auto' | 'single' | 'prefer_distinct';
  modelIds?: string[];
  chairModelId?: string;
  chairModelTier?: 'fast' | 'default' | 'reasoning';
  expertCount?: number;
  experts: RuntimeCouncilExpertSpec[];
  path?: string;
  contentDigest?: string;
  bytes?: number;
  createdAtMs?: number;
  updatedAtMs?: number;
}

export type RuntimeConnectorType = 'github' | 'http' | 'mcp' | 'wechat';
export type RuntimeConnectorAuthType = 'none' | 'bearer' | 'header' | 'basic';

export interface RuntimeConnectorAuth {
  type: RuntimeConnectorAuthType;
  secretRef?: string;
  headerName?: string;
}

export interface RuntimeConnectorRecord {
  id: string;
  name: string;
  description: string;
  type: RuntimeConnectorType;
  enabled: boolean;
  allowWrite: boolean;
  baseUrl?: string;
  defaultOwner?: string;
  defaultRepo?: string;
  healthPath?: string;
  headers?: Record<string, string>;
  transport?: 'stdio' | 'http';
  url?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  secretEnv?: Record<string, string>;
  readOnlyTools?: string[];
  allowedTools?: string[];
  auth?: RuntimeConnectorAuth;
  secretStatus?: 'none' | 'configured' | 'missing';
  hasSecret?: boolean;
  missingSecretRefs?: string[];
  createdAtMs?: number;
  updatedAtMs?: number;
}

export interface RuntimeConnectorTemplate {
  templateId: string;
  id: string;
  name: string;
  description: string;
  type: RuntimeConnectorType;
  baseUrl?: string;
  url?: string;
  transport?: 'stdio' | 'http';
  command?: string;
  args?: string[];
  defaultOwner?: string;
  defaultRepo?: string;
  healthPath?: string;
  auth?: RuntimeConnectorAuth;
  readOnlyTools?: string[];
  allowWrite: boolean;
}

export interface RuntimeConnectorTestResult {
  ok: boolean;
  connectorId: string;
  type: RuntimeConnectorType;
  transport?: 'stdio' | 'http';
  status?: number;
  latencyMs: number;
  secretStatus?: string;
  summary: string;
  toolCount?: number;
  tools?: Array<{ name: string; readOnly: boolean; exposed?: boolean; description?: string }>;
  error?: string;
}

export type RuntimeScheduleKind = 'daily' | 'weekly' | 'interval' | 'once' | 'cron';
export type RuntimeScheduleThreadMode = 'new_thread' | 'reuse_thread';
export type RuntimeScheduleCatchUpPolicy = 'run_once' | 'skip_missed';
export type RuntimeScheduleRunStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'SKIPPED';

export interface RuntimeScheduleSpec {
  kind: RuntimeScheduleKind;
  timeOfDay?: string;
  daysOfWeek?: number[];
  intervalMinutes?: number;
  runAtMs?: number;
  cron?: string;
  timezone: string;
}

export interface RuntimeScheduleRunRecord {
  claimId: string;
  trigger: 'scheduled' | 'manual';
  startedAtMs: number;
  finishedAtMs?: number;
  status: RuntimeScheduleRunStatus;
  runId?: string;
  threadId?: string;
  error?: string;
}

export interface RuntimeScheduleRecord {
  id: string;
  name: string;
  description: string;
  prompt: string;
  schedule: RuntimeScheduleSpec;
  scheduleSummary: string;
  workspacePath: string;
  unboundProject: boolean;
  threadMode: RuntimeScheduleThreadMode;
  boundThreadId?: string;
  catchUpPolicy: RuntimeScheduleCatchUpPolicy;
  model?: string;
  reasoningEffort?: ReasoningEffort;
  enabled: boolean;
  createdAtMs: number;
  updatedAtMs: number;
  nextRunAtMs: number | null;
  running: boolean;
  activeClaim?: { claimId: string; trigger: 'scheduled' | 'manual'; claimedAtMs: number; ownerPid?: number } | null;
  runCount: number;
  lastRunAtMs?: number;
  lastFinishedAtMs?: number;
  lastRunStatus?: RuntimeScheduleRunStatus;
  lastRunId?: string;
  lastThreadId?: string;
  lastError?: string;
  recentRuns?: RuntimeScheduleRunRecord[];
}

export type RuntimeWechatThreadMode = 'reuse_thread' | 'new_thread' | 'superagent';

export interface RuntimeWechatConfig {
  enabled: boolean;
  allowWrite?: boolean;
  remoteApproval?: boolean;
  baseUrl: string;
  botId: string;
  ownerUserId: string;
  allowedUsers: string[];
  workspacePath: string;
  unboundProject: boolean;
  threadMode: RuntimeWechatThreadMode;
  model: string;
  reasoningEffort: ReasoningEffort;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RuntimeWechatRecentMessage {
  id: string;
  direction: 'IN' | 'OUT';
  status: 'RECEIVED' | 'REPLIED' | 'REJECTED' | 'FAILED';
  userId: string;
  preview: string;
  atMs: number;
  threadId?: string;
  runId?: string;
  error?: string;
}

export interface RuntimeWechatPollerInfo {
  owner: string;
  pid: number;
  leaseUntilMs: number;
}

export interface RuntimeWechatStateSummary {
  bound: boolean;
  hasToken: boolean;
  tokenSource: 'store' | 'env' | 'none';
  tokenExpired: boolean;
  lastPollAtMs: number | null;
  lastError: string;
  activePoller: RuntimeWechatPollerInfo | null;
  userSessions: Record<string, { threadId?: string; hasContextToken: boolean; updatedAtMs: number }>;
  recentMessages: RuntimeWechatRecentMessage[];
}

export interface RuntimeWechatInboundItem {
  messageKey: string;
  fromUserId: string;
  contextToken: string;
  prompt: string;
  threadMode?: RuntimeWechatThreadMode;
  superagentThreadKey?: string;
  threadId?: string;
  workspacePath: string;
  unboundProject: boolean;
  model?: string;
  reasoningEffort?: ReasoningEffort;
}

export interface RuntimeWechatActionResponse {
  ok: boolean;
  error?: string;
  configPath?: string;
  skipped?: string;
  loggedOut?: boolean;
  status?: string;
  qrcode?: string;
  qrcodeImgContent?: string;
  qrSvg?: string;
  sentChunks?: number;
  config?: RuntimeWechatConfig;
  state?: RuntimeWechatStateSummary;
  inbound?: RuntimeWechatInboundItem[];
}

export interface RuntimeSuperagentMandate {
  schemaVersion: string;
  policyVersion: string;
  workspacePath: string;
  unboundProject: boolean;
  isolationMode: 'git_worktree' | 'workspace_sandbox';
  allowedPaths: string[];
  allowedCapabilities: string[];
  allowedCommands: string[];
  maxDurationMs: number;
  maxRecoveryAttempts: number;
  model: string;
  reasoningEffort: string;
  authorizedBy: string;
  authorizedAtMs: number;
}

export interface RuntimeSuperagentWechatBridgeConfig {
  enabled: boolean;
  autoReply: boolean;
}

export interface RuntimeSuperagentGithubBridgeConfig {
  enabled: boolean;
  connectorId: string;
  repos: string[];
  triggerMention: string;
  pollIssues: boolean;
  pollComments: boolean;
  autoComment: boolean;
}

export interface RuntimeSuperagentChannelMeta {
  channel: string;
  wechatToUserId?: string;
  wechatContextToken?: string;
  githubConnectorId?: string;
  githubOwner?: string;
  githubRepo?: string;
  githubIssueNumber?: number;
}

export interface RuntimeSuperagentConfig {
  schemaVersion: string;
  enabled: boolean;
  routerModel: string;
  routerReasoningEffort: string;
  workerModel: string;
  workerReasoningEffort: string;
  maxConcurrentWorkers: number;
  defaultWorkspacePath: string;
  isolationMode: 'git_worktree' | 'workspace_sandbox';
  allowedPaths: string[];
  allowedCapabilities: string[];
  allowedCommands: string[];
  allowedActors: string[];
  blockedKeywords: string[];
  heartbeatTimeoutMs: number;
  maxWorkerDurationMs: number;
  maxWatchdogStrikes: number;
  maxRecoveryAttempts: number;
  offlineRouterFallback: boolean;
  wechatBridge?: RuntimeSuperagentWechatBridgeConfig;
  githubBridge?: RuntimeSuperagentGithubBridgeConfig;
  updatedAtMs: number;
}

export interface RuntimeSuperagentWorktreeSummary {
  primary?: string;
  path: string;
  branch: string;
  startCommit: string;
  headCommit: string;
  changedFiles: string[];
  diffStat: string;
}

export interface RuntimeSuperagentTicket {
  ticketId: string;
  threadKey: string;
  title: string;
  prompt: string;
  status: 'OPEN' | 'RUNNING' | 'READY_FOR_REVIEW' | 'BLOCKED' | 'COMPLETED' | 'STOPPED' | 'FAILED';
  routerNote: string;
  mandate: RuntimeSuperagentMandate | null;
  mandateDigest: string;
  ddaThreadId: string;
  activeAssignmentId: string;
  worktree: RuntimeSuperagentWorktreeSummary | null;
  resultSummary: string;
  lastError: string;
  watchdogStrikes: number;
  channelMeta?: RuntimeSuperagentChannelMeta | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RuntimeSuperagentThread {
  threadKey: string;
  channel: string;
  conversationId: string;
  rootId: string;
  title: string;
  activeTicketId: string;
  messageCount: number;
  lastMessagePreview: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RuntimeSuperagentDecision {
  decisionId: string;
  triggerId: string;
  threadKey: string;
  layer: string;
  action: string;
  source: string;
  ticketId: string;
  routerNote: string;
  reasonCode: string;
  createdAtMs: number;
}

export interface RuntimeSuperagentWatchdogEvent {
  eventId: string;
  ticketId: string;
  assignmentId: string;
  anomalyKind: string;
  actionTaken: string;
  detail: string;
  createdAtMs: number;
}

export interface RuntimeSuperagentStatusCounts {
  openTickets: number;
  runningTickets: number;
  readyForReviewTickets: number;
  blockedTickets: number;
  completedTickets: number;
  stoppedTickets: number;
  failedTickets: number;
  activeSubscriptions: number;
  pendingEffects: number;
  runningWorkers: number;
  watchdogEvents: number;
}

export interface RuntimeSuperagentActionResponse {
  ok: boolean;
  error?: string;
  dbPath?: string;
  configPath?: string;
  config?: RuntimeSuperagentConfig;
  counts?: RuntimeSuperagentStatusCounts;
  threads?: RuntimeSuperagentThread[];
  tickets?: RuntimeSuperagentTicket[];
  ticket?: RuntimeSuperagentTicket;
  recentDecisions?: RuntimeSuperagentDecision[];
  recentWatchdogEvents?: RuntimeSuperagentWatchdogEvent[];
  route?: string;
  routerCalled?: boolean;
  directReply?: string;
  checked?: number;
  interventions?: unknown[];
  dryRun?: boolean;
  merge?: { ok: boolean; applied?: boolean; mergedFiles?: string[]; errorCode?: string };
  worktreeRemoved?: boolean;
  channels?: {
    wechat?: { routed?: Array<{ route: string; ticketId: string; fromUserId: string }>; skipped?: string };
    github?: { ok?: boolean; ingested?: Array<{ source: string; repo: string; issueNumber: number; route: string; ticketId: string }>; ignored?: number; skipped?: string; error?: string };
  };
  snapshot?: {
    counts: RuntimeSuperagentStatusCounts;
    threads: RuntimeSuperagentThread[];
    tickets: RuntimeSuperagentTicket[];
    recentDecisions: RuntimeSuperagentDecision[];
    recentWatchdogEvents: RuntimeSuperagentWatchdogEvent[];
  };
}

export interface RuntimeBothubPrivacyPolicy {
  isolatePrivateMemoryInGroups: boolean;
  redactSecretsInHandoffs: boolean;
  shareableFields: string[];
  requireApprovalForSideEffects: boolean;
}

export interface RuntimeBothubBot {
  botId: string;
  handle: string;
  name: string;
  avatarBadge: string;
  roleTitle: string;
  systemPrompt: string;
  specialtyKeywords: string[];
  workspacePath: string;
  model: string;
  reasoningEffort: string;
  allowedCapabilities: string[];
  allowedConnectors: string[];
  builtin: boolean;
  enabled: boolean;
  status: 'IDLE' | 'WORKING' | 'WAITING_APPROVAL' | 'PAUSED';
  privacyPolicy: RuntimeBothubPrivacyPolicy;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RuntimeBothubMemory {
  memoryId: string;
  botId: string;
  scope: 'PRIVATE_1ON1' | 'SHARED_PUBLIC';
  fieldTag: string;
  content: string;
  sourceRoomId: string;
  createdBy: string;
  createdAtMs: number;
}

export interface RuntimeBothubRoutineStep {
  stepIndex: number;
  title: string;
  instruction: string;
  kind: 'OBSERVE' | 'ANALYZE' | 'UPDATE_SPACE' | 'SIDE_EFFECT';
  requiresApproval: boolean;
}

export interface RuntimeBothubRoutine {
  routineId: string;
  botId: string;
  title: string;
  description: string;
  demonstrationText: string;
  triggerPhrases: string[];
  steps: RuntimeBothubRoutineStep[];
  enabled: boolean;
  runCount: number;
  lastRunAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RuntimeBothubRoomHumanMember {
  actorId: string;
  displayName: string;
  handle: string;
  role: string;
  joinedAtMs: number;
}

export interface RuntimeBothubRoom {
  roomId: string;
  kind: 'DIRECT' | 'GROUP';
  title: string;
  description: string;
  humanMembers: RuntimeBothubRoomHumanMember[];
  botIds: string[];
  handoffPolicy: 'auto' | 'mention_only' | 'ask_before_handoff';
  maxHandoffDepth: number;
  inviteCode: string;
  workspacePath: string;
  lastMessagePreview: string;
  messageCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RuntimeBothubRoomMessage {
  messageId: string;
  roomId: string;
  senderKind: 'HUMAN' | 'BOT' | 'SYSTEM';
  senderId: string;
  senderName: string;
  senderHandle: string;
  text: string;
  mentions: string[];
  replyToMessageId: string;
  handoffFromBotId: string;
  handoffDepth: number;
  routineId: string;
  spaceArtifactId: string;
  checkinId: string;
  redacted: boolean;
  externalChannel: string;
  createdAtMs: number;
}

export interface RuntimeBothubSpaceArtifact {
  spaceId: string;
  roomId: string;
  title: string;
  kind: 'PLAN_CHECKLIST' | 'SHARED_NOTES' | 'DECISION_LOG' | 'SCHEDULE_BOARD';
  content: string;
  items: Array<{ itemId: string; text: string; done: boolean; ownerHandle: string }>;
  shareToken: string;
  version: number;
  updatedBy: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RuntimeBothubCheckin {
  checkinId: string;
  roomId: string;
  botId: string;
  kind: 'ROUTINE_SIDE_EFFECT' | 'BOT_HANDOFF' | 'EXTERNAL_ACTION';
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  title: string;
  summary: string;
  pendingPayloadJson: string;
  requestedBy: string;
  reviewedBy: string;
  reviewNote: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RuntimeBothubPact {
  pactId: string;
  roomId: string;
  topic: string;
  participantBotIds: string[];
  sharedFields: string[];
  turns: Array<{ round: number; botId: string; handle: string; sharedFieldsUsed: string[]; summary: string; createdAtMs: number }>;
  outcomeSummary: string;
  spaceArtifactId: string;
  status: string;
  createdAtMs: number;
}

export interface RuntimeBothubStatusCounts {
  totalBots: number;
  activeBots: number;
  totalRooms: number;
  groupRooms: number;
  totalRoutines: number;
  totalSpaces: number;
  pendingCheckins: number;
  totalPacts: number;
}

export interface RuntimeBothubSnapshot {
  selectedRoomId: string;
  counts: RuntimeBothubStatusCounts;
  bots: RuntimeBothubBot[];
  rooms: RuntimeBothubRoom[];
  messages: RuntimeBothubRoomMessage[];
  routines: RuntimeBothubRoutine[];
  spaces: RuntimeBothubSpaceArtifact[];
  checkins: RuntimeBothubCheckin[];
  pacts: RuntimeBothubPact[];
  memories: RuntimeBothubMemory[];
}

export interface RuntimeBothubActionResponse extends Partial<RuntimeBothubSnapshot> {
  ok: boolean;
  error?: string;
  route?: string;
  deletedBotId?: string;
  bot?: RuntimeBothubBot;
  room?: RuntimeBothubRoom;
  routine?: RuntimeBothubRoutine;
  space?: RuntimeBothubSpaceArtifact;
  checkin?: RuntimeBothubCheckin;
  pact?: RuntimeBothubPact;
  memory?: RuntimeBothubMemory;
  inviteCode?: string;
  generatedMessages?: RuntimeBothubRoomMessage[];
  generatedCheckins?: RuntimeBothubCheckin[];
  updatedSpaces?: RuntimeBothubSpaceArtifact[];
  dispatchedTickets?: Array<{
    ticketId: string;
    title?: string;
    status: string;
    workspacePath?: string;
    isolationMode?: string;
  }>;
  pausedForApproval?: boolean;
  snapshot?: RuntimeBothubSnapshot;
}

export interface RuntimeMemoryRecord {
  memoryId: string;
  runId?: string;
  statement: string;
  scope: string;
  kind?: string;
  key?: string;
  /** Directory the skill was learned in. Display name comes from this path. */
  workspacePath?: string;
  confidence: number;
  status: string;
  sourceEventIds?: string[];
  createdAtMs: number;
  updatedAtMs: number;
  verifiedAtMs?: number;
  expiresAtMs?: number;
  lastUsedAtMs?: number;
  untrainable?: boolean;
  untrainableAtMs?: number;
  sensitivity?: string;
  version?: number | string;
  supersedesMemoryId?: string;
  conflictsWithMemoryIds?: string[];
}

export interface RuntimeDreamRun {
  runId: string;
  projectId: string;
  state: string;
  phase?: string;
  startedAtMs: number;
  ownerPid?: number;
  runtimeInstanceId?: string;
  finishedAtMs?: number;
  phaseUpdatedAtMs?: number;
  candidateCount?: number;
  gateReasons?: string[];
  errorCode?: string;
  checkpoint?: Record<string, unknown>;
}

export interface RuntimePluginGovernanceRecord {
  pluginId: string;
  version: string;
  manifest: Record<string, unknown>;
  source: string;
  packageDigest: string;
  state: string;
  createdAtMs: number;
  updatedAtMs: number;
  history?: Array<Record<string, unknown>>;
}

export type RuntimePluginVersionState = 'INSTALLED' | 'ACTIVE' | 'ROLLED_BACK_AVAILABLE' | 'ROLLED_BACK' | 'DEGRADED';

export interface RuntimePluginVersionRecord {
  pluginId: string;
  version: string;
  packageDigest: string;
  config: Record<string, unknown>;
  state: RuntimePluginVersionState;
  installedAtMs: number;
  activatedAtMs?: number;
  failureCode?: string;
  lifecycleId: string;
}

export interface RuntimePluginVersionSummary {
  pluginId: string;
  activeVersion?: string;
  governanceState?: string;
  quarantineReason?: string;
  versions: RuntimePluginVersionRecord[];
}

export interface RuntimePluginVersionLifecycleSnapshot {
  schemaVersion: '1.0';
  versions: RuntimePluginVersionRecord[];
  active: Record<string, string>;
}

export interface RuntimeEvolutionProposal {
  proposalId: string;
  candidateId: string;
  status: string;
  proposalDigest: string;
  createdAtMs: number;
  updatedAtMs: number;
  lastTransition?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface RuntimeEvolutionReport {
  reportId: string;
  proposalId: string;
  stage: string;
  baseline?: Record<string, unknown>;
  candidate?: Record<string, unknown>;
  decision?: Record<string, unknown>;
  evaluatedAtMs: number;
  reportDigest: string;
}

export interface RuntimeEvent {
  type: 'runtime_event';
  schemaVersion: '1.0';
  eventId?: string;
  /** Owning frontend session injected by the native host per runtime slot. */
  clientSessionId?: string;
  runId: string;
  sequence: number;
  kind: string;
  payload: Record<string, unknown>;
  aggregateType?: string;
  aggregateId?: string;
  actorType?: string;
  actorId?: string;
  payloadDigest?: string;
  recordDigest?: string;
  sensitivity?: string;
  redactionState?: string;
  emittedAtMs: number;
  observedAtMs?: number;
}

export interface RuntimeModelSummary {
  provider: string;
  protocol: string;
  model: string;
}

export type RuntimeTaskResponse =
  | {
      ok: true;
      runId?: string;
      threadId: string;
      thread: ThreadReadModel;
      text: string;
      reasoningChars: number;
      toolRounds?: number;
      toolCallCount?: number;
      executionSource?: string;
      durationMs?: number;
      executionMode?: RuntimeExecutionMode;
      plugins: RuntimePluginSummary[];
      tools?: RuntimeToolSummary[];
      workspace: RuntimeWorkspaceSummary;
      evolution?: RuntimeEvolutionSummary;
      trajectory?: RuntimeTrajectorySummary;
      model?: RuntimeModelSummary;
      verification?: RuntimeVerificationSummary;
      context?: RuntimeContextSummary;
      decisionTrace?: {
        store: 'PERSISTED' | 'MEMORY_ONLY';
        decisionCount: number;
        outcomeCount: number;
        eventCount: number;
      };
    }
  | {
      ok: false;
      runId?: string;
      error: string;
      plugins: RuntimePluginSummary[];
      tools?: RuntimeToolSummary[];
    };

export interface TaskDiagnosticSignal {
  code: string;
  severity: 'HIGH' | 'MEDIUM' | 'WARN' | 'INFO' | string;
  summary: string;
  runId?: string;
}

export interface TaskDiagnosticRunSummary {
  runId: string;
  sourceRunId?: string;
  supersededBy?: string;
  state: string;
  isLive: boolean;
  eventCount: number;
  latestSequence: number;
  firstEventAtMs: number | null;
  lastEventAtMs: number | null;
  durationMs: number | null;
  actionFailedCount: number;
  hardFailureCount: number;
  taskFailed?: {
    code?: string;
    message?: string;
    phase?: string;
    httpStatus?: number;
    transportCause?: string;
  };
  processLogs?: Array<{
    outputDigest: string;
    command?: string;
    exitCode?: number | null;
    failureSummary?: string;
  }>;
}

export interface ThreadDiagnosticErrorSummary {
  hasErrors: boolean;
  errorCount: number;
  hardFailureCount: number;
  failedRunCount: number;
  leaseFailureCount: number;
  subagentFailureCount: number;
  verificationFailureCount: number;
  selfHealedTransientOnly?: boolean;
  latestErrorCode?: string;
  errorCodes?: string[];
}

export interface TaskDiagnosticErrorIndexResponse {
  ok: boolean;
  scannedAtMs?: number;
  threads: Record<string, ThreadDiagnosticErrorSummary>;
}

export type TaskDiagnosticRsiDimension =
  | 'HARNESS_GUARD'
  | 'PROMPT_WORKFLOW'
  | 'TOOL_CONTRACT'
  | 'VERIFIER_EVAL'
  | 'MEMORY_SKILL'
  | 'OFFLOOP_CANDIDATE';

export interface TaskDiagnosticRsiSkillCoverage {
  id: string;
  name: string;
  enabled: boolean;
  source?: string;
}

export interface TaskDiagnosticRsiLandingDraft {
  evolutionTaskPrompt?: string;
  skillDraft?: {
    skillId: string;
    name: string;
    description: string;
    matches: string[];
    roles: string[];
    instructions: string;
    enabled?: boolean;
  };
  memoryProposal?: {
    statement: string;
    scope?: string;
    confidence?: number;
    sensitivity?: string;
  };
  offloopCandidate?: {
    kind: string;
    slug: string;
    signatureKey?: string;
    summary: string;
    verificationProbe?: string;
  };
}

export interface TaskDiagnosticRsiSuggestion {
  id: string;
  signatureKey?: string;
  dimension: TaskDiagnosticRsiDimension;
  dimensionLabel: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  evidenceCount?: number;
  confidence?: 'HIGH' | 'MEDIUM' | 'LOW';
  title: string;
  suggestion: string;
  shortNote?: string;
  targetSurface?: string;
  verificationProbe?: string;
  sourceSignalCode?: string;
  alreadyCoveredBySkill?: TaskDiagnosticRsiSkillCoverage;
  landingDraft?: TaskDiagnosticRsiLandingDraft;
}

export interface TaskDiagnosticRsiCohortItem extends TaskDiagnosticRsiSuggestion {
  affectedThreadCount: number;
  totalEvidenceCount: number;
  impactScore: number;
  sampleThreads?: Array<{ threadId: string; title: string }>;
}

export interface TaskDiagnosticRsiSummaryResponse {
  ok: boolean;
  schemaVersion?: string;
  scannedAtMs?: number;
  workspaceLabel?: string;
  scannedThreadCount: number;
  analyzedThreadCount: number;
  errorThreadCount: number;
  selfHealedThreadCount?: number;
  highTurnThreadCount: number;
  totalHardFailures: number;
  topErrorCodes: Array<{
    code: string;
    threadCount: number;
    occurrenceCount: number;
    sampleThreads?: Array<{ threadId: string; title: string }>;
  }>;
  topFailureTools?: Array<{
    tool: string;
    threadCount: number;
    failureCount: number;
    topErrorCode?: string;
  }>;
  rsiBacklog: TaskDiagnosticRsiCohortItem[];
  topRsiShortNote?: string;
  redactionApplied?: boolean;
  summaryMarkdown?: string;
}

export interface TaskDiagnosticFirstFailureAnchor {
  runId: string;
  sequence?: number;
  kind?: string;
  tool?: string;
  taxonomy?: string;
  errorCode?: string;
  summary: string;
}

export interface TaskDiagnosticQualityDeduction {
  code: string;
  points: number;
  reason: string;
}

export interface TaskDiagnosticQualitySummary {
  score: number;
  grade: 'EXCELLENT' | 'GOOD' | 'FAIR' | 'NEEDS_IMPROVEMENT';
  groundingChecked: boolean;
  groundingOk: boolean;
  repairFollowupUsed?: boolean;
  deductions?: TaskDiagnosticQualityDeduction[];
}

export interface TaskDiagnosticPreview {
  ok: boolean;
  threadId?: string;
  thread?: ThreadReadModel & { workspaceLabel?: string };
  runCount: number;
  totalActionFailed: number;
  totalHardFailures: number;
  warnings: string[];
  preliminarySignals: TaskDiagnosticSignal[];
  firstFailureAnchor?: TaskDiagnosticFirstFailureAnchor;
  evidenceAssessment?: {
    level?: 'CONFIRMED' | 'PARTIAL' | 'INSUFFICIENT' | 'NONE';
    canAssertCodeFixable?: boolean;
  };
  diagnosisQuality?: TaskDiagnosticQualitySummary;
  rsiSuggestions?: TaskDiagnosticRsiSuggestion[];
  rsiShortNote?: string;
  runs: TaskDiagnosticRunSummary[];
  hostLogs?: {
    logDirAvailable: boolean;
    scannedFiles: string[];
    matchedCount: number;
    truncated: boolean;
  };
  redactionApplied?: boolean;
  offlineHandoffMarkdown?: string;
}
