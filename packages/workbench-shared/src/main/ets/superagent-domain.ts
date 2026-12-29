// Shared pure domain model and deterministic rules for DeepSeek SuperAgent architecture.
// Strict ArkTS-compatible TypeScript: no any/unknown, no destructuring, no spread, no Object.assign.

export const SUPERAGENT_SCHEMA_VERSION: string = '1.0';
export const SUPERAGENT_POLICY_VERSION: string = 'mandate-sandbox-v1';
export const MAX_SUPERAGENT_ROUTER_NOTE_CHARS: number = 280;
export const MAX_SUPERAGENT_TITLE_CHARS: number = 96;
export const MAX_SUPERAGENT_CONCURRENT_WORKERS: number = 8;
export const MIN_SUPERAGENT_HEARTBEAT_TIMEOUT_MS: number = 5000;
export const MAX_SUPERAGENT_HEARTBEAT_TIMEOUT_MS: number = 600000;
export const MIN_SUPERAGENT_WORKER_DURATION_MS: number = 10000;
export const MAX_SUPERAGENT_WORKER_DURATION_MS: number = 7200000;
export const DEFAULT_SUPERAGENT_ALLOWED_CAPABILITIES: string[] = [
  'file.write',
  'file.patch',
  'shell.execute',
  'test.execute'
];
export const SUPPORTED_SUPERAGENT_CAPABILITIES: string[] = [
  'file.write',
  'file.patch',
  'shell.execute',
  'test.execute',
  'network.request'
];
export const DEFAULT_SUPERAGENT_ALLOWED_COMMANDS: string[] = [
  'node',
  'npm',
  'git',
  'cargo',
  'pytest',
  'python'
];
export const DEFAULT_SUPERAGENT_BLOCKED_KEYWORDS: string[] = [];
export const SUPERAGENT_BOT_COMMENT_MARKER: string = '<!-- dda-superagent -->';

export interface SuperagentWechatBridgeConfig {
  enabled: boolean;
  autoReply: boolean;
}

export interface SuperagentGithubBridgeConfig {
  enabled: boolean;
  connectorId: string;
  repos: string[];
  triggerMention: string;
  pollIssues: boolean;
  pollComments: boolean;
  autoComment: boolean;
}

export interface SuperagentChannelMeta {
  channel: string;
  wechatToUserId: string;
  wechatContextToken: string;
  githubConnectorId: string;
  githubOwner: string;
  githubRepo: string;
  githubIssueNumber: number;
}

export type SuperagentIsolationMode = 'git_worktree' | 'workspace_sandbox';
export type SuperagentTicketStatus =
  | 'OPEN'
  | 'RUNNING'
  | 'READY_FOR_REVIEW'
  | 'BLOCKED'
  | 'COMPLETED'
  | 'STOPPED'
  | 'FAILED';
export type SuperagentAssignmentStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'STOPPED' | 'INTERVENED';
export type SuperagentRouteLayer = 'FAST_FILTER' | 'SLASH_COMMAND' | 'THREAD_PASSTHROUGH' | 'SLOW_ROUTER';
export type SuperagentDecisionAction =
  | 'IGNORE'
  | 'SLASH_EXECUTED'
  | 'PASSTHROUGH_TO_WORKER'
  | 'ACCEPT_NEW_TICKET'
  | 'MERGE_INTO_TICKET'
  | 'STOP_TICKET'
  | 'REPLY_DIRECT';
export type SuperagentEffectKind =
  | 'SPAWN_WORKER'
  | 'DELIVER_TO_WORKER'
  | 'STOP_WORKER'
  | 'EMIT_ROUTER_NOTICE'
  | 'EMIT_CHANNEL_REPLY';
export type SuperagentEffectStatus = 'PENDING' | 'CLAIMED' | 'DONE' | 'FAILED';
export type SuperagentWatchdogAnomalyKind =
  | 'NONE'
  | 'ORPHAN_PROCESS'
  | 'HEARTBEAT_STALE'
  | 'DURATION_EXCEEDED'
  | 'MANDATE_SCOPE_DRIFT'
  | 'REPEATED_LOOP_STALL';
export type SuperagentSlashKind = 'help' | 'status' | 'tickets' | 'new' | 'stop' | 'adopt' | 'discard';

export interface SuperagentMandate {
  schemaVersion: string;
  policyVersion: string;
  workspacePath: string;
  unboundProject: boolean;
  isolationMode: SuperagentIsolationMode;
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

export interface SuperagentConfig {
  schemaVersion: string;
  enabled: boolean;
  routerModel: string;
  routerReasoningEffort: string;
  workerModel: string;
  workerReasoningEffort: string;
  maxConcurrentWorkers: number;
  defaultWorkspacePath: string;
  isolationMode: SuperagentIsolationMode;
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
  wechatBridge: SuperagentWechatBridgeConfig;
  githubBridge: SuperagentGithubBridgeConfig;
  updatedAtMs: number;
}

export interface SuperagentTriggerRecord {
  triggerId: string;
  channel: string;
  conversationId: string;
  threadKey: string;
  actorId: string;
  text: string;
  createdAtMs: number;
}

export interface SuperagentThreadRecord {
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

export interface SuperagentSubscriptionRecord {
  ticketId: string;
  threadKey: string;
  active: boolean;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SuperagentDecisionRecord {
  decisionId: string;
  triggerId: string;
  threadKey: string;
  layer: SuperagentRouteLayer;
  action: SuperagentDecisionAction;
  source: string;
  ticketId: string;
  routerNote: string;
  reasonCode: string;
  createdAtMs: number;
}

export interface SuperagentWorktreeSummary {
  path: string;
  branch: string;
  startCommit: string;
  headCommit: string;
  changedFiles: string[];
  diffStat: string;
}

export interface SuperagentTicketRecord {
  ticketId: string;
  threadKey: string;
  title: string;
  prompt: string;
  status: SuperagentTicketStatus;
  routerNote: string;
  mandate: SuperagentMandate;
  mandateDigest: string;
  ddaThreadId: string;
  activeAssignmentId: string;
  worktree: SuperagentWorktreeSummary | null;
  resultSummary: string;
  lastError: string;
  watchdogStrikes: number;
  channelMeta?: SuperagentChannelMeta | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SuperagentAssignmentRecord {
  assignmentId: string;
  ticketId: string;
  status: SuperagentAssignmentStatus;
  pid: number;
  ddaRunId: string;
  ddaThreadId: string;
  worktreePath: string;
  worktreeBranch: string;
  toolCallCount: number;
  writeCount: number;
  repeatedErrorCount: number;
  lastProgressSummary: string;
  startedAtMs: number;
  heartbeatAtMs: number;
  finishedAtMs: number;
  lastError: string;
}

export interface SuperagentEffectRecord {
  seq: number;
  effectKey: string;
  kind: SuperagentEffectKind;
  payloadJson: string;
  status: SuperagentEffectStatus;
  generation: number;
  attempts: number;
  maxAttempts: number;
  dueAtMs: number;
  claimedBy: string;
  lastError: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SuperagentWatchdogEventRecord {
  eventId: string;
  ticketId: string;
  assignmentId: string;
  anomalyKind: SuperagentWatchdogAnomalyKind;
  actionTaken: string;
  detail: string;
  createdAtMs: number;
}

export interface SuperagentStatusSummary {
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

export interface SuperagentSlashParseResult {
  matched: boolean;
  kind: SuperagentSlashKind;
  targetTicketId: string;
  remainderPrompt: string;
}

export interface SuperagentFastPathInput {
  text: string;
  actorId: string;
  allowedActors: string[];
  blockedKeywords: string[];
  activeTicketId: string;
  activeTicketStatus: string;
}

export interface SuperagentFastPathOutcome {
  route: 'IGNORE' | 'SLASH_COMMAND' | 'THREAD_PASSTHROUGH' | 'SLOW_ROUTER';
  reasonCode: string;
  slashKind: string;
  targetTicketId: string;
  promptText: string;
}

export interface SuperagentHeuristicDecision {
  action: 'ACCEPT_NEW_TICKET' | 'MERGE_INTO_TICKET' | 'STOP_TICKET' | 'REPLY_DIRECT' | 'IGNORE';
  targetTicketId: string;
  title: string;
  routerNote: string;
  reasonCode: string;
}

export interface SuperagentWatchdogVerdict {
  anomaly: SuperagentWatchdogAnomalyKind;
  shouldIntervene: boolean;
  shouldRecover: boolean;
  nextTicketStatus: SuperagentTicketStatus;
  actionTaken: string;
  detail: string;
}

export function createDefaultSuperagentConfig(): SuperagentConfig {
  return {
    schemaVersion: SUPERAGENT_SCHEMA_VERSION,
    enabled: true,
    routerModel: '',
    routerReasoningEffort: 'off',
    workerModel: '',
    workerReasoningEffort: 'auto',
    maxConcurrentWorkers: 3,
    defaultWorkspacePath: '',
    isolationMode: 'git_worktree',
    allowedPaths: ['.'],
    allowedCapabilities: DEFAULT_SUPERAGENT_ALLOWED_CAPABILITIES.slice(),
    allowedCommands: DEFAULT_SUPERAGENT_ALLOWED_COMMANDS.slice(),
    allowedActors: [],
    blockedKeywords: DEFAULT_SUPERAGENT_BLOCKED_KEYWORDS.slice(),
    heartbeatTimeoutMs: 90000,
    maxWorkerDurationMs: 1800000,
    maxWatchdogStrikes: 2,
    maxRecoveryAttempts: 2,
    offlineRouterFallback: true,
    wechatBridge: {
      enabled: true,
      autoReply: true
    },
    githubBridge: {
      enabled: false,
      connectorId: 'github',
      repos: [],
      triggerMention: '@dda',
      pollIssues: true,
      pollComments: true,
      autoComment: true
    },
    updatedAtMs: 0
  };
}

export function truncateSuperagentRouterNote(text: string): string {
  const cleaned = (text ?? '').replace(/\s+/g, ' ').trim();
  if (cleaned.length <= MAX_SUPERAGENT_ROUTER_NOTE_CHARS) {
    return cleaned;
  }
  return cleaned.slice(0, MAX_SUPERAGENT_ROUTER_NOTE_CHARS - 1) + '…';
}

export function normalizeSuperagentTitle(text: string): string {
  const cleaned = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return 'SuperAgent 任务';
  }
  if (cleaned.length <= MAX_SUPERAGENT_TITLE_CHARS) {
    return cleaned;
  }
  return cleaned.slice(0, MAX_SUPERAGENT_TITLE_CHARS - 1) + '…';
}

export function buildSuperagentThreadKey(channel: string, conversationId: string, rootId: string): string {
  const cleanChannel = sanitizeThreadSegment(channel, 'local');
  const cleanConv = sanitizeThreadSegment(conversationId, 'default');
  const cleanRoot = sanitizeThreadSegment(rootId, 'root');
  return cleanChannel + ':' + cleanConv + ':' + cleanRoot;
}

function sanitizeThreadSegment(value: string, fallback: string): string {
  const trimmed = (value ?? '').trim();
  if (!trimmed) {
    return fallback;
  }
  let out = '';
  for (let i = 0; i < trimmed.length && out.length < 64; i += 1) {
    const ch = trimmed.charAt(i);
    const ok = /[A-Za-z0-9._-]/.test(ch);
    out += ok ? ch : '-';
  }
  while (out.startsWith('-')) {
    out = out.slice(1);
  }
  while (out.endsWith('-')) {
    out = out.slice(0, -1);
  }
  return out || fallback;
}

export function normalizeMandateAllowedPath(rawPath: string): string {
  const raw = (rawPath ?? '').trim();
  if (!raw) {
    return '';
  }
  if (raw === '.' || raw === '*' || raw === './') {
    return '.';
  }
  let normalized = raw.replace(/\\/g, '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  while (normalized.startsWith('/')) {
    normalized = normalized.slice(1);
  }
  while (normalized.endsWith('/')) {
    normalized = normalized.slice(0, -1);
  }
  if (!normalized || /^[A-Za-z]:/.test(normalized)) {
    return '';
  }
  const parts = normalized.split('/');
  const safeParts: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part || part === '.') {
      continue;
    }
    if (part === '..') {
      return '';
    }
    safeParts.push(part);
  }
  return safeParts.length > 0 ? safeParts.join('/') : '.';
}

export function isPathAllowedByMandate(relPath: string, allowedPaths: string[]): boolean {
  const normalizedTarget = normalizeMandateAllowedPath(relPath);
  if (!normalizedTarget || normalizedTarget === '.') {
    return false;
  }
  if (!Array.isArray(allowedPaths) || allowedPaths.length === 0) {
    return false;
  }
  const targetLower = normalizedTarget.toLowerCase();
  for (let i = 0; i < allowedPaths.length; i += 1) {
    const scope = normalizeMandateAllowedPath(allowedPaths[i]);
    if (!scope) {
      continue;
    }
    if (scope === '.') {
      return true;
    }
    const scopeLower = scope.toLowerCase();
    if (targetLower === scopeLower || targetLower.startsWith(scopeLower + '/')) {
      return true;
    }
  }
  return false;
}

export function intersectMandatePaths(requestedPaths: string[], policyAllowedPaths: string[]): string[] {
  const normalizedPolicy: string[] = [];
  if (Array.isArray(policyAllowedPaths)) {
    for (let i = 0; i < policyAllowedPaths.length; i += 1) {
      const cleaned = normalizeMandateAllowedPath(policyAllowedPaths[i]);
      if (cleaned && normalizedPolicy.indexOf(cleaned) < 0) {
        normalizedPolicy.push(cleaned);
      }
    }
  }
  if (normalizedPolicy.length === 0) {
    return [];
  }
  if (!Array.isArray(requestedPaths) || requestedPaths.length === 0) {
    return normalizedPolicy.slice();
  }
  const policyHasAll = normalizedPolicy.indexOf('.') >= 0;
  const result: string[] = [];
  for (let i = 0; i < requestedPaths.length; i += 1) {
    const req = normalizeMandateAllowedPath(requestedPaths[i]);
    if (!req) {
      continue;
    }
    if (req === '.') {
      return normalizedPolicy.slice();
    }
    if (policyHasAll) {
      if (result.indexOf(req) < 0) {
        result.push(req);
      }
      continue;
    }
    if (isPathAllowedByMandate(req, normalizedPolicy)) {
      if (result.indexOf(req) < 0) {
        result.push(req);
      }
    } else {
      const reqLower = req.toLowerCase();
      for (let j = 0; j < normalizedPolicy.length; j += 1) {
        const pol = normalizedPolicy[j];
        if (pol.toLowerCase().startsWith(reqLower + '/') && result.indexOf(pol) < 0) {
          result.push(pol);
        }
      }
    }
  }
  return result;
}

export function parseSuperagentSlashCommand(rawText: string): SuperagentSlashParseResult {
  const trimmed = (rawText ?? '').trim();
  const none: SuperagentSlashParseResult = {
    matched: false,
    kind: 'help',
    targetTicketId: '',
    remainderPrompt: trimmed
  };
  if (!trimmed.startsWith('/')) {
    return none;
  }
  const firstSpace = trimmed.search(/\s/);
  const head = (firstSpace >= 0 ? trimmed.slice(0, firstSpace) : trimmed).toLowerCase();
  const rest = firstSpace >= 0 ? trimmed.slice(firstSpace).trim() : '';

  if (head === '/help' || head === '/?') {
    return { matched: true, kind: 'help', targetTicketId: '', remainderPrompt: '' };
  }
  if (head === '/status') {
    return { matched: true, kind: 'status', targetTicketId: '', remainderPrompt: '' };
  }
  if (head === '/tickets') {
    return { matched: true, kind: 'tickets', targetTicketId: '', remainderPrompt: '' };
  }
  if (head === '/new' || head === '/reset') {
    return { matched: true, kind: 'new', targetTicketId: '', remainderPrompt: rest };
  }
  if (head === '/stop') {
    return { matched: true, kind: 'stop', targetTicketId: rest, remainderPrompt: '' };
  }
  if (head === '/adopt' || head === '/merge') {
    return { matched: true, kind: 'adopt', targetTicketId: rest, remainderPrompt: '' };
  }
  if (head === '/discard' || head === '/drop') {
    return { matched: true, kind: 'discard', targetTicketId: rest, remainderPrompt: '' };
  }
  return none;
}

function isNoiseOnlyMessage(text: string): boolean {
  const trimmed = (text ?? '').trim();
  if (!trimmed) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'ping' || lower === 'pong' || lower === 'ok' || lower === 'ack' || lower === '收到' || lower === '好的' || lower === '嗯' || lower === '哦') {
    return true;
  }
  // Ignore pure punctuation/symbols/emoji-like strings with no alphanumeric or CJK characters.
  return !/[A-Za-z0-9\u4e00-\u9fff]/.test(trimmed);
}

export function isTicketSubscribableStatus(status: string): boolean {
  const s = (status ?? '').toUpperCase();
  return s === 'OPEN' || s === 'RUNNING' || s === 'BLOCKED' || s === 'READY_FOR_REVIEW';
}

export function evaluateSuperagentFastPath(input: SuperagentFastPathInput): SuperagentFastPathOutcome {
  const text = (input.text ?? '').trim();
  const actorId = (input.actorId ?? '').trim();

  if (Array.isArray(input.allowedActors) && input.allowedActors.length > 0) {
    let allowed = false;
    for (let i = 0; i < input.allowedActors.length; i += 1) {
      const entry = (input.allowedActors[i] ?? '').trim();
      if (entry === '*' || (entry && entry === actorId)) {
        allowed = true;
        break;
      }
    }
    if (!allowed) {
      return {
        route: 'IGNORE',
        reasonCode: 'ACTOR_NOT_ALLOWED',
        slashKind: '',
        targetTicketId: '',
        promptText: text
      };
    }
  }

  const slash = parseSuperagentSlashCommand(text);
  if (slash.matched) {
    if (slash.kind === 'new') {
      if (!slash.remainderPrompt) {
        return {
          route: 'IGNORE',
          reasonCode: 'EMPTY_NEW_PROMPT',
          slashKind: 'new',
          targetTicketId: '',
          promptText: ''
        };
      }
      return {
        route: 'SLOW_ROUTER',
        reasonCode: 'EXPLICIT_NEW_THREAD',
        slashKind: 'new',
        targetTicketId: '',
        promptText: slash.remainderPrompt
      };
    }
    return {
      route: 'SLASH_COMMAND',
      reasonCode: 'SLASH_' + slash.kind.toUpperCase(),
      slashKind: slash.kind,
      targetTicketId: slash.targetTicketId,
      promptText: text
    };
  }

  if (isNoiseOnlyMessage(text)) {
    return {
      route: 'IGNORE',
      reasonCode: 'NOISE_FILTERED',
      slashKind: '',
      targetTicketId: '',
      promptText: text
    };
  }

  if (Array.isArray(input.blockedKeywords) && input.blockedKeywords.length > 0) {
    const lowerText = text.toLowerCase();
    for (let i = 0; i < input.blockedKeywords.length; i += 1) {
      const kw = (input.blockedKeywords[i] ?? '').trim().toLowerCase();
      if (kw && lowerText.indexOf(kw) >= 0) {
        return {
          route: 'IGNORE',
          reasonCode: 'KEYWORD_BLOCKED',
          slashKind: '',
          targetTicketId: '',
          promptText: text
        };
      }
    }
  }

  if (input.activeTicketId && isTicketSubscribableStatus(input.activeTicketStatus)) {
    return {
      route: 'THREAD_PASSTHROUGH',
      reasonCode: 'ACTIVE_SUBSCRIPTION_MATCH',
      slashKind: '',
      targetTicketId: input.activeTicketId,
      promptText: text
    };
  }

  return {
    route: 'SLOW_ROUTER',
    reasonCode: 'UNSUBSCRIBED_THREAD',
    slashKind: '',
    targetTicketId: '',
    promptText: text
  };
}

export function heuristicRouterDecision(prompt: string, openTickets: SuperagentTicketRecord[]): SuperagentHeuristicDecision {
  const text = (prompt ?? '').trim();
  const lower = text.toLowerCase();
  if (!text) {
    return {
      action: 'IGNORE',
      targetTicketId: '',
      title: '',
      routerNote: '空输入，已忽略。',
      reasonCode: 'EMPTY_PROMPT'
    };
  }

  const stopMatch = text.match(/(?:停止|取消|终止|stop|cancel|abort)\s*(sa-[a-z0-9_-]+)/i);
  if (stopMatch && stopMatch[1]) {
    const id = stopMatch[1];
    return {
      action: 'STOP_TICKET',
      targetTicketId: id,
      title: '',
      routerNote: truncateSuperagentRouterNote('请求停止工单 ' + id),
      reasonCode: 'HEURISTIC_STOP_EXPLICIT_ID'
    };
  }

  const mergeMatch = text.match(/(?:合并到|追加到|补充到|继续|merge into|follow up)\s*(sa-[a-z0-9_-]+)/i);
  if (mergeMatch && mergeMatch[1]) {
    const targetId = mergeMatch[1];
    let exists = false;
    if (Array.isArray(openTickets)) {
      for (let i = 0; i < openTickets.length; i += 1) {
        if (openTickets[i].ticketId === targetId && isTicketSubscribableStatus(openTickets[i].status)) {
          exists = true;
          break;
        }
      }
    }
    if (exists) {
      return {
        action: 'MERGE_INTO_TICKET',
        targetTicketId: targetId,
        title: '',
        routerNote: truncateSuperagentRouterNote('追加到既有工单 ' + targetId + ' 继续处理'),
        reasonCode: 'HEURISTIC_MERGE_EXPLICIT_ID'
      };
    }
  }

  const isPureGreeting = /^(hi|hello|hey|你好|您好|在吗|谢谢|thanks|thank you)[!！。.\s]*$/i.test(text);
  if (isPureGreeting) {
    return {
      action: 'REPLY_DIRECT',
      targetTicketId: '',
      title: '',
      routerNote: '轻量问候，由 Router 直接回复，不占用 Worker。',
      reasonCode: 'HEURISTIC_GREETING'
    };
  }

  const isStatusQuestion = /(当前状态|有多少个任务|哪些工单|ticket.*status|list.*tickets)/i.test(lower) && text.length < 48;
  if (isStatusQuestion) {
    const count = Array.isArray(openTickets) ? openTickets.length : 0;
    return {
      action: 'REPLY_DIRECT',
      targetTicketId: '',
      title: '',
      routerNote: truncateSuperagentRouterNote('当前共有 ' + String(count) + ' 个活跃工单。可使用 /tickets 查看详情。'),
      reasonCode: 'HEURISTIC_STATUS_QUERY'
    };
  }

  const title = normalizeSuperagentTitle(text);
  return {
    action: 'ACCEPT_NEW_TICKET',
    targetTicketId: '',
    title: title,
    routerNote: truncateSuperagentRouterNote('已受理并派发隔离 Worker 执行：' + title),
    reasonCode: 'HEURISTIC_ACCEPT_WORK'
  };
}

export function evaluateWatchdogAnomaly(
  assignment: SuperagentAssignmentRecord,
  mandate: SuperagentMandate,
  changedFiles: string[],
  nowMs: number,
  heartbeatTimeoutMs: number,
  maxStrikes: number,
  processAlive: boolean,
  existingStrikes: number
): SuperagentWatchdogVerdict {
  const noneVerdict: SuperagentWatchdogVerdict = {
    anomaly: 'NONE',
    shouldIntervene: false,
    shouldRecover: false,
    nextTicketStatus: 'RUNNING',
    actionTaken: 'OK',
    detail: '健康'
  };
  if (assignment.status !== 'RUNNING') {
    return noneVerdict;
  }

  // 1. Mandate scope drift check (hard boundary: never auto-recover silently).
  if (Array.isArray(changedFiles) && changedFiles.length > 0) {
    const outOfScope: string[] = [];
    for (let i = 0; i < changedFiles.length; i += 1) {
      if (!isPathAllowedByMandate(changedFiles[i], mandate.allowedPaths)) {
        outOfScope.push(changedFiles[i]);
      }
    }
    if (outOfScope.length > 0) {
      return {
        anomaly: 'MANDATE_SCOPE_DRIFT',
        shouldIntervene: true,
        shouldRecover: false,
        nextTicketStatus: 'BLOCKED',
        actionTaken: 'TERMINATED_AND_BLOCKED',
        detail: '检测到超出 Mandate 授权范围的文件改动：' + outOfScope.slice(0, 5).join(', ')
      };
    }
  }

  // 2. Duration exceeded check (hard deadline).
  const maxDuration = mandate.maxDurationMs > 0 ? mandate.maxDurationMs : 1800000;
  const elapsed = nowMs - assignment.startedAtMs;
  if (assignment.startedAtMs > 0 && elapsed > maxDuration) {
    return {
      anomaly: 'DURATION_EXCEEDED',
      shouldIntervene: true,
      shouldRecover: false,
      nextTicketStatus: 'FAILED',
      actionTaken: 'TERMINATED_TIMEOUT',
      detail: 'Worker 执行时长已超过 Mandate 上限（' + String(Math.round(elapsed / 1000)) + 's > ' + String(Math.round(maxDuration / 1000)) + 's）'
    };
  }

  // 3. Repeated loop stall check.
  if (assignment.repeatedErrorCount >= 5) {
    return {
      anomaly: 'REPEATED_LOOP_STALL',
      shouldIntervene: true,
      shouldRecover: false,
      nextTicketStatus: 'BLOCKED',
      actionTaken: 'TERMINATED_LOOP_GUARD',
      detail: '检测到连续重复错误停滞（' + String(assignment.repeatedErrorCount) + ' 次），已熔断等待人工介入'
    };
  }

  // 4. Orphan process check (recoverable up to maxStrikes).
  if (assignment.pid > 0 && !processAlive) {
    const canRecover = existingStrikes < maxStrikes;
    return {
      anomaly: 'ORPHAN_PROCESS',
      shouldIntervene: true,
      shouldRecover: canRecover,
      nextTicketStatus: canRecover ? 'OPEN' : 'FAILED',
      actionTaken: canRecover ? 'REQUEUED_AFTER_ORPHAN' : 'MARKED_FAILED_MAX_STRIKES',
      detail: 'Worker 进程 PID ' + String(assignment.pid) + ' 已退出但仍处于 RUNNING 状态'
    };
  }

  // 5. Heartbeat stale check (recoverable up to maxStrikes).
  const hbTimeout = heartbeatTimeoutMs >= MIN_SUPERAGENT_HEARTBEAT_TIMEOUT_MS ? heartbeatTimeoutMs : 90000;
  const hbAge = nowMs - assignment.heartbeatAtMs;
  if (assignment.heartbeatAtMs > 0 && hbAge > hbTimeout) {
    const canRecover = existingStrikes < maxStrikes;
    return {
      anomaly: 'HEARTBEAT_STALE',
      shouldIntervene: true,
      shouldRecover: canRecover,
      nextTicketStatus: canRecover ? 'OPEN' : 'FAILED',
      actionTaken: canRecover ? 'TERMINATED_AND_REQUEUED' : 'TERMINATED_MAX_STRIKES',
      detail: 'Worker 心跳超时（' + String(Math.round(hbAge / 1000)) + 's > ' + String(Math.round(hbTimeout / 1000)) + 's）'
    };
  }

  return noneVerdict;
}

export function superagentTicketStatusLabel(status: string): string {
  switch ((status ?? '').toUpperCase()) {
    case 'OPEN':
      return '待派发';
    case 'RUNNING':
      return '执行中';
    case 'READY_FOR_REVIEW':
      return '待审合并';
    case 'BLOCKED':
      return '阻塞待决';
    case 'COMPLETED':
      return '已完成';
    case 'STOPPED':
      return '已停止';
    case 'FAILED':
      return '已失败';
    default:
      return status || '未知';
  }
}

export function superagentRouteLayerLabel(layer: string): string {
  switch ((layer ?? '').toUpperCase()) {
    case 'FAST_FILTER':
      return 'Fast Path 过滤';
    case 'SLASH_COMMAND':
      return '斜杠指令直达';
    case 'THREAD_PASSTHROUGH':
      return 'Thread 订阅直通';
    case 'SLOW_ROUTER':
      return 'Router 慢路径';
    default:
      return layer || '未知';
  }
}

export function buildSuperagentHelpText(): string {
  return [
    'SuperAgent 确定性快捷指令（Fast Path，零 Token）：',
    '- 直接输入任务：由 Router 评估并创建 Ticket + 不可变 Mandate，派发隔离 Worker 执行',
    '- 在同一 Thread 继续输入：命中订阅后直通既有 Worker，不重复触发 Router',
    '- /new 任务内容：忽略当前 Thread 订阅，强制开启新话题与新 Ticket',
    '- /status：查看 Router/Worker/订阅/Watchdog 实时概览',
    '- /tickets：查看当前工单列表与 Mandate 摘要',
    '- /stop <ticketId>：终止指定工单的活跃 Worker',
    '- /adopt <ticketId>：将隔离分支成果校验并合并回主工作区',
    '- /discard <ticketId>：丢弃隔离分支改动并清理临时工作树',
    '- /help：显示本说明'
  ].join('\n');
}

export function isSuperagentSelfComment(text: string): boolean {
  return (text ?? '').indexOf(SUPERAGENT_BOT_COMMENT_MARKER) >= 0;
}

export function matchesExternalTriggerMention(
  text: string,
  triggerMention: string,
  hasActiveSubscription: boolean
): boolean {
  if (hasActiveSubscription) {
    return true;
  }
  const cleanMention = (triggerMention ?? '').trim().toLowerCase();
  if (!cleanMention) {
    return true;
  }
  const cleanText = (text ?? '').toLowerCase();
  const idx = cleanText.indexOf(cleanMention);
  if (idx < 0) {
    return false;
  }
  const before = idx > 0 ? cleanText.charAt(idx - 1) : ' ';
  const afterIdx = idx + cleanMention.length;
  const after = afterIdx < cleanText.length ? cleanText.charAt(afterIdx) : ' ';
  const beforeOk = !/[a-z0-9_]/i.test(before);
  const afterOk = !/[a-z0-9_]/i.test(after);
  return beforeOk && afterOk;
}

export function buildGithubIssueThreadKey(owner: string, repo: string, issueNumber: number): string {
  const cleanOwner = sanitizeThreadSegment((owner ?? '').toLowerCase(), 'owner');
  const cleanRepo = sanitizeThreadSegment((repo ?? '').toLowerCase(), 'repo');
  const num = Number.isFinite(issueNumber) && issueNumber > 0 ? Math.floor(issueNumber) : 0;
  return 'github:' + cleanOwner + '/' + cleanRepo + ':issue-' + String(num);
}

export function buildWechatSuperagentThreadKey(botId: string, fromUserId: string, topicSeq: number): string {
  const cleanConv = sanitizeThreadSegment((fromUserId ?? '').trim() || (botId ?? '').trim(), 'user');
  const seq = Number.isFinite(topicSeq) && topicSeq > 0 ? Math.floor(topicSeq) : 1;
  return 'wechat:' + cleanConv + ':topic-' + String(seq);
}

export function formatSuperagentChannelCompletionReply(ticket: SuperagentTicketRecord): string {
  const lines: string[] = [];
  const label = superagentTicketStatusLabel(ticket.status);
  lines.push('[SuperAgent · ' + label + '] ' + ticket.title + ' (' + ticket.ticketId + ')');
  const errPrefix: string = (ticket.lastError ?? '').slice(0, 48);
  const redundantFailureNote: boolean = (ticket.status === 'FAILED' || ticket.status === 'BLOCKED')
    && errPrefix.length > 0
    && (ticket.routerNote ?? '').indexOf(errPrefix) >= 0;
  if (ticket.resultSummary) {
    lines.push(ticket.resultSummary);
  } else if (ticket.routerNote && !redundantFailureNote) {
    lines.push(ticket.routerNote);
  }
  if (ticket.status === 'READY_FOR_REVIEW' && ticket.worktree) {
    const fileCount = Array.isArray(ticket.worktree.changedFiles) ? ticket.worktree.changedFiles.length : 0;
    lines.push('隔离分支：' + ticket.worktree.branch + '（变更 ' + String(fileCount) + ' 个文件）');
    lines.push('回复 /adopt ' + ticket.ticketId + ' 采纳合并，或 /discard ' + ticket.ticketId + ' 丢弃改动。');
  } else if (ticket.status === 'BLOCKED' && ticket.lastError) {
    lines.push('阻塞原因：' + ticket.lastError);
    lines.push('可在此话题直接补充说明继续处理，或回复 /stop ' + ticket.ticketId + ' 终止。');
  } else if (ticket.status === 'FAILED' && ticket.lastError) {
    lines.push('失败原因：' + ticket.lastError);
  }
  return lines.join('\n');
}
