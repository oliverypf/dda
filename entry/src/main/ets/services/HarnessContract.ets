import {
  ApprovalRequest,
  ConnectionState,
  ModelUsage,
  SessionEvent,
  SessionEventKind
} from '../models/CodexTypes';
import { LocalRunReceipt, LocalRunState } from './LocalRunJournal';

export interface PlatformCapabilitySnapshot {
  harmonyApi: number;
  deviceType: string;
  appFlavor: string;
  websocket: boolean;
  secureAssetStore: boolean;
  relationalStore: boolean;
  systemFilePicker: boolean;
  backgroundMode: string;
  localExecutor: string;
  enterpriseAppService: boolean;
  capturedAtMs: number;
}

export interface HarnessRuntimeEvent {
  type: string;
  schemaVersion: string;
  runId: string;
  sequence: number;
  kind: string;
  payload: Record<string, Object>;
  emittedAtMs: number;
}

export interface HarnessReadModelRun {
  runId: string;
  threadId: string;
  state: string;
  phase: string;
  role: string;
  round: number;
  receiptCount: number;
}

export interface HarnessReadModelApproval {
  requestId: string;
  command: string;
  reason: string;
  requestDigest: string;
  state: string;
}

export interface HarnessReadModelTimelineItem {
  id: string;
  tool: string;
  path: string;
  status: string;
  exitCode?: number;
}

export interface HarnessReadModelRecovery {
  status: string;
  hasPendingIntent: boolean;
  pendingPath: string;
  pendingTool: string;
}

export interface HarnessReadModel {
  schemaVersion: string;
  platform: string;
  mode: string;
  connectionState: string;
  activeRun: HarnessReadModelRun;
  approvalQueue: HarnessReadModelApproval[];
  toolTimeline: HarnessReadModelTimelineItem[];
  recovery: HarnessReadModelRecovery;
  capabilities: PlatformCapabilitySnapshot;
  updatedAtMs: number;
}

export interface DiagnosticReportInput {
  mode: string;
  connectionState: ConnectionState;
  statusText: string;
  model: string;
  baseUrl: string;
  jevEnabled: boolean;
  jevModel: string;
  projectId: string;
  threadId: string;
  taskCount: number;
  checkpoint?: LocalRunState;
  usage?: ModelUsage;
  capabilities: PlatformCapabilitySnapshot;
  generatedAtMs?: number;
}

export interface DiagnosticReport {
  schemaVersion: string;
  platform: string;
  generatedAtMs: number;
  mode: string;
  connectionState: string;
  statusText: string;
  model: string;
  endpointHost: string;
  jevEnabled: boolean;
  jevModel: string;
  projectId: string;
  threadId: string;
  taskCount: number;
  checkpointSummary?: HarnessReadModelRun;
  recovery: HarnessReadModelRecovery;
  usage?: ModelUsage;
  capabilities: PlatformCapabilitySnapshot;
}

export function buildHarmonyCapabilitySnapshot(
  deviceType: string = '2in1',
  harmonyApi: number = 24,
  capturedAtMs: number = Date.now()
): PlatformCapabilitySnapshot {
  const normalizedDevice = deviceType === 'phone' || deviceType === 'tablet' ? deviceType : '2in1';
  return {
    harmonyApi: harmonyApi,
    deviceType: normalizedDevice,
    appFlavor: 'consumer',
    websocket: true,
    secureAssetStore: true,
    relationalStore: false,
    systemFilePicker: true,
    backgroundMode: 'BOUNDED_CHECKPOINT',
    localExecutor: 'CONTROLLED',
    enterpriseAppService: false,
    capturedAtMs: capturedAtMs
  };
}

export function mapLocalPhaseToRunState(phase: string, isBusy: boolean, hasApproval: boolean): string {
  if (hasApproval) { return 'WAITING_APPROVAL'; }
  if (phase === 'done') { return 'SUCCEEDED'; }
  if (phase === 'discarded') { return 'CANCELLED'; }
  if (phase === 'review') { return 'VERIFYING'; }
  if (phase === 'plan' || phase === 'route') { return 'PLANNING'; }
  if (phase === 'execute') { return isBusy ? 'EXECUTING' : 'RECOVERING'; }
  return isBusy ? 'EXECUTING' : 'IDLE';
}

export function projectSessionEventToRuntimeEvent(
  event: SessionEvent,
  sequence: number,
  emittedAtMs: number = Date.now()
): HarnessRuntimeEvent {
  const runId = event.turnId || event.threadId || 'local-session';
  const payload: Record<string, Object> = {};
  let kind = 'runtime.event';
  switch (event.kind) {
    case SessionEventKind.TurnStarted:
      kind = 'run.started';
      payload['executionMode'] = 'CONTROLLED';
      if (event.text) { payload['summary'] = event.text; }
      break;
    case SessionEventKind.RoleActivity:
      kind = 'runtime.phase';
      payload['phase'] = 'ROLE_ORCHESTRATION';
      if (event.text) { payload['detail'] = event.text; }
      break;
    case SessionEventKind.AssistantDelta:
      kind = 'model.text_delta';
      payload['text'] = event.text ?? '';
      if (event.itemId) { payload['itemId'] = event.itemId; }
      break;
    case SessionEventKind.ThinkingDelta:
      kind = 'model.reasoning_delta';
      payload['text'] = event.text ?? '';
      if (event.itemId) { payload['itemId'] = event.itemId; }
      break;
    case SessionEventKind.RoutingDecision:
      kind = 'routing.decision';
      if (event.text) { payload['summary'] = event.text; }
      break;
    case SessionEventKind.ContextCompacted:
      kind = 'harness.context_compacted';
      if (event.text) { payload['summary'] = event.text; }
      break;
    case SessionEventKind.ToolStarted:
      kind = 'tool.started';
      payload['tool'] = event.command ?? event.text ?? 'tool';
      if (event.itemId) { payload['itemId'] = event.itemId; }
      break;
    case SessionEventKind.CommandOutputDelta:
      kind = 'tool.output_delta';
      payload['text'] = event.text ?? '';
      if (event.itemId) { payload['itemId'] = event.itemId; }
      break;
    case SessionEventKind.ToolCompleted:
      kind = 'tool.completed';
      payload['summary'] = event.text ?? '';
      if (event.itemId) { payload['itemId'] = event.itemId; }
      break;
    case SessionEventKind.ApprovalRequired:
      kind = 'approval.requested';
      payload['requestId'] = event.requestId ?? event.id;
      payload['command'] = event.command ?? '';
      payload['reason'] = event.reason ?? '';
      if (event.digest) { payload['requestDigest'] = event.digest; }
      break;
    case SessionEventKind.ClarificationRequired:
      kind = 'clarification.requested';
      payload['requestId'] = event.requestId ?? event.id;
      payload['question'] = event.question ?? event.text ?? '';
      if (event.options) { payload['options'] = event.options; }
      break;
    case SessionEventKind.ModelUsage:
      kind = 'model.usage';
      if (event.usage) {
        payload['inputTokens'] = event.usage.inputTokens;
        payload['outputTokens'] = event.usage.outputTokens;
        if (event.usage.cachedTokens !== undefined) { payload['cachedInputTokens'] = event.usage.cachedTokens; }
        if (event.usage.cacheReported !== undefined) { payload['cacheReported'] = event.usage.cacheReported; }
        if (event.usage.latencyMs !== undefined) { payload['latencyMs'] = event.usage.latencyMs; }
        if (event.usage.ttftMs !== undefined) { payload['ttftMs'] = event.usage.ttftMs; }
      }
      break;
    case SessionEventKind.TurnCompleted:
      kind = event.text === '任务已取消' ? 'run.cancelled' : 'run.completed';
      if (event.text) { payload['summary'] = event.text; }
      break;
    case SessionEventKind.Error:
      kind = 'runtime.error';
      payload['message'] = event.text ?? 'UNKNOWN_ERROR';
      break;
    case SessionEventKind.ThreadStarted:
      kind = 'thread.created';
      payload['threadId'] = event.threadId ?? event.id;
      break;
    default:
      kind = 'connection.changed';
      payload['state'] = event.state ?? ConnectionState.Disconnected;
      break;
  }
  return {
    type: 'runtime_event',
    schemaVersion: '1.0',
    runId: runId,
    sequence: sequence,
    kind: kind,
    payload: payload,
    emittedAtMs: emittedAtMs
  };
}

export function projectWorkbenchReadModel(
  mode: string,
  connectionState: ConnectionState,
  threadId: string,
  isBusy: boolean,
  checkpoint: LocalRunState | undefined,
  approval: ApprovalRequest | undefined,
  capabilities: PlatformCapabilitySnapshot,
  updatedAtMs: number = Date.now()
): HarnessReadModel {
  const phase = checkpoint?.phase ?? (isBusy ? 'execute' : 'idle');
  const activeRun: HarnessReadModelRun = {
    runId: checkpoint?.runId ?? '',
    threadId: checkpoint?.threadId ?? threadId,
    state: mapLocalPhaseToRunState(phase, isBusy, !!approval),
    phase: phase,
    role: checkpoint?.role ?? 'executor-only',
    round: checkpoint?.round ?? 0,
    receiptCount: checkpoint?.receipts.length ?? 0
  };
  const approvalQueue: HarnessReadModelApproval[] = approval ? [{
    requestId: approval.id,
    command: approval.command.split('\n')[0] ?? '',
    reason: approval.reason,
    requestDigest: approval.digest ?? '',
    state: 'PRESENTED'
  }] : [];
  const toolTimeline: HarnessReadModelTimelineItem[] = (checkpoint?.receipts ?? []).map(
    (item: LocalRunReceipt): HarnessReadModelTimelineItem => {
      return {
        id: item.id,
        tool: item.tool,
        path: item.path,
        status: item.status,
        exitCode: item.exitCode
      };
    }
  );
  const recovery: HarnessReadModelRecovery = {
    status: checkpoint?.pending ? 'PENDING_VERIFICATION' : checkpoint && checkpoint.phase !== 'done' ? 'RECOVERABLE' : 'CLEAN',
    hasPendingIntent: !!checkpoint?.pending,
    pendingPath: checkpoint?.pending?.path ?? '',
    pendingTool: checkpoint?.pending?.tool ?? ''
  };
  return {
    schemaVersion: '1.0',
    platform: 'harmonyos',
    mode: mode,
    connectionState: connectionState,
    activeRun: activeRun,
    approvalQueue: approvalQueue,
    toolTimeline: toolTimeline,
    recovery: recovery,
    capabilities: capabilities,
    updatedAtMs: updatedAtMs
  };
}

function redactSecretLikeText(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[REDACTED]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_KEY]');
}

function extractSafeHost(endpoint: string): string {
  const trimmed = endpoint.trim();
  const match = /^https?:\/\/([^/?#]+)/i.exec(trimmed);
  return match ? match[1] : '';
}

export function buildRedactedDiagnosticReport(input: DiagnosticReportInput): DiagnosticReport {
  const checkpoint = input.checkpoint;
  const checkpointSummary: HarnessReadModelRun | undefined = checkpoint ? {
    runId: checkpoint.runId,
    threadId: checkpoint.threadId,
    state: mapLocalPhaseToRunState(checkpoint.phase, false, false),
    phase: checkpoint.phase,
    role: checkpoint.role,
    round: checkpoint.round,
    receiptCount: checkpoint.receipts.length
  } : undefined;
  const recovery: HarnessReadModelRecovery = {
    status: checkpoint?.pending ? 'PENDING_VERIFICATION' : checkpoint && checkpoint.phase !== 'done' ? 'RECOVERABLE' : 'CLEAN',
    hasPendingIntent: !!checkpoint?.pending,
    pendingPath: checkpoint?.pending?.path ?? '',
    pendingTool: checkpoint?.pending?.tool ?? ''
  };
  return {
    schemaVersion: '1.0',
    platform: 'harmonyos',
    generatedAtMs: input.generatedAtMs ?? Date.now(),
    mode: input.mode,
    connectionState: input.connectionState,
    statusText: redactSecretLikeText(input.statusText),
    model: input.model,
    endpointHost: extractSafeHost(input.baseUrl),
    jevEnabled: input.jevEnabled,
    jevModel: input.jevEnabled ? input.jevModel : '',
    projectId: input.projectId,
    threadId: input.threadId,
    taskCount: input.taskCount,
    checkpointSummary: checkpointSummary,
    recovery: recovery,
    usage: input.usage,
    capabilities: input.capabilities
  };
}
