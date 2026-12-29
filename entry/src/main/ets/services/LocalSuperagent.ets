// Local HarmonyOS persistence & orchestration store for DeepSeek SuperAgent architecture.
// Strict ArkTS-compatible: no any/unknown, no destructuring, no spread, no Object.assign.

import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  buildGithubIssueThreadKey,
  buildSuperagentHelpText,
  buildSuperagentThreadKey,
  createDefaultSuperagentConfig,
  evaluateSuperagentFastPath,
  evaluateWatchdogAnomaly,
  formatSuperagentChannelCompletionReply,
  heuristicRouterDecision,
  intersectMandatePaths,
  isSuperagentSelfComment,
  isTicketSubscribableStatus,
  matchesExternalTriggerMention,
  NetworkTargetOption,
  normalizeSuperagentTitle,
  SUPERAGENT_BOT_COMMENT_MARKER,
  SUPERAGENT_POLICY_VERSION,
  SUPERAGENT_SCHEMA_VERSION,
  SuperagentAssignmentRecord,
  SuperagentChannelMeta,
  SuperagentConfig,
  SuperagentDecisionRecord,
  SuperagentEffectRecord,
  SuperagentGithubBridgeConfig,
  SuperagentMandate,
  SuperagentStatusSummary,
  SuperagentSubscriptionRecord,
  SuperagentThreadRecord,
  SuperagentTicketRecord,
  SuperagentTriggerRecord,
  SuperagentWatchdogEventRecord,
  SuperagentWechatBridgeConfig,
  truncateSuperagentRouterNote
} from '@dda/workbench-shared';
import { resolveDataRoot } from './LocalDataRoot';
import { publishText } from './LocalFileIO';
import { LocalConnectorStore } from './LocalConnectors';

const MAX_RECORDS: number = 120;

export interface SuperagentStoreState {
  schemaVersion: string;
  config: SuperagentConfig;
  triggers: SuperagentTriggerRecord[];
  threads: SuperagentThreadRecord[];
  tickets: SuperagentTicketRecord[];
  subscriptions: SuperagentSubscriptionRecord[];
  decisions: SuperagentDecisionRecord[];
  assignments: SuperagentAssignmentRecord[];
  effects: SuperagentEffectRecord[];
  watchdogEvents: SuperagentWatchdogEventRecord[];
  seenChannelKeys: string[];
  nextEffectSeq: number;
}

export interface SuperagentSubmitInput {
  text: string;
  channel?: string;
  conversationId?: string;
  threadKey?: string;
  actorId?: string;
  workspacePath?: string;
  allowedPaths?: string[];
  channelMeta?: SuperagentChannelMeta | null;
  nowMs?: number;
}

export interface SuperagentSubmitResult {
  ok: boolean;
  route: string;
  routerCalled: boolean;
  directReply: string;
  ticket: SuperagentTicketRecord | null;
  thread: SuperagentThreadRecord;
  decision: SuperagentDecisionRecord;
  effects: SuperagentEffectRecord[];
}

export interface SuperagentConfigPatch {
  enabled?: boolean;
  routerModel?: string;
  workerModel?: string;
  maxConcurrentWorkers?: number;
  defaultWorkspacePath?: string;
  isolationMode?: 'git_worktree' | 'workspace_sandbox';
  allowedPaths?: string[];
  allowedCapabilities?: string[];
  allowedCommands?: string[];
  heartbeatTimeoutMs?: number;
  maxWorkerDurationMs?: number;
  offlineRouterFallback?: boolean;
  wechatBridge?: SuperagentWechatBridgeConfig;
  githubBridge?: SuperagentGithubBridgeConfig;
}

interface GithubIssueUserPayload {
  login?: string;
}

interface GithubIssuePayload {
  number?: number;
  title?: string;
  body?: string;
  updated_at?: string;
  user?: GithubIssueUserPayload;
}

export interface SuperagentGithubPollResult {
  ok: boolean;
  ingested: number;
  ignored: number;
  error: string;
}

function stableMandateCanonical(m: SuperagentMandate): string {
  return [
    m.schemaVersion,
    m.policyVersion,
    m.workspacePath,
    m.unboundProject ? '1' : '0',
    m.isolationMode,
    m.allowedPaths.slice().sort().join('|'),
    m.allowedCapabilities.slice().sort().join('|'),
    m.allowedCommands.slice().sort().join('|'),
    String(m.maxDurationMs),
    String(m.maxRecoveryAttempts),
    m.model,
    m.reasoningEffort,
    m.authorizedBy,
    String(m.authorizedAtMs)
  ].join('\n');
}

function simpleDigest(input: string): string {
  let h1: number = 0xdeadbeef;
  let h2: number = 0x41c6ce57;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const p1 = (h2 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h1 >>> 0).toString(16).padStart(8, '0');
  return 'mandate:' + p1 + p2;
}

export function computeHarmonyMandateDigest(mandate: SuperagentMandate): string {
  return simpleDigest(stableMandateCanonical(mandate));
}

function verifyHarmonyMandate(ticket: SuperagentTicketRecord): boolean {
  return computeHarmonyMandateDigest(ticket.mandate) === ticket.mandateDigest;
}

function shortId(prefix: string): string {
  return prefix + '-' + util.generateRandomUUID().replace(/-/g, '').slice(0, 8);
}

function createEmptyState(): SuperagentStoreState {
  return {
    schemaVersion: SUPERAGENT_SCHEMA_VERSION,
    config: createDefaultSuperagentConfig(),
    triggers: [],
    threads: [],
    tickets: [],
    subscriptions: [],
    decisions: [],
    assignments: [],
    effects: [],
    watchdogEvents: [],
    seenChannelKeys: [],
    nextEffectSeq: 1
  };
}

export function computeSuperagentCounts(state: SuperagentStoreState): SuperagentStatusSummary {
  let openTickets = 0;
  let runningTickets = 0;
  let readyForReviewTickets = 0;
  let blockedTickets = 0;
  let completedTickets = 0;
  let stoppedTickets = 0;
  let failedTickets = 0;
  for (let i = 0; i < state.tickets.length; i += 1) {
    const s = state.tickets[i].status;
    if (s === 'OPEN') openTickets += 1;
    else if (s === 'RUNNING') runningTickets += 1;
    else if (s === 'READY_FOR_REVIEW') readyForReviewTickets += 1;
    else if (s === 'BLOCKED') blockedTickets += 1;
    else if (s === 'COMPLETED') completedTickets += 1;
    else if (s === 'STOPPED') stoppedTickets += 1;
    else if (s === 'FAILED') failedTickets += 1;
  }
  let activeSubscriptions = 0;
  for (let i = 0; i < state.subscriptions.length; i += 1) {
    if (state.subscriptions[i].active) activeSubscriptions += 1;
  }
  let pendingEffects = 0;
  for (let i = 0; i < state.effects.length; i += 1) {
    const st = state.effects[i].status;
    if (st === 'PENDING' || st === 'CLAIMED') pendingEffects += 1;
  }
  let runningWorkers = 0;
  for (let i = 0; i < state.assignments.length; i += 1) {
    if (state.assignments[i].status === 'RUNNING') runningWorkers += 1;
  }
  return {
    openTickets: openTickets,
    runningTickets: runningTickets,
    readyForReviewTickets: readyForReviewTickets,
    blockedTickets: blockedTickets,
    completedTickets: completedTickets,
    stoppedTickets: stoppedTickets,
    failedTickets: failedTickets,
    activeSubscriptions: activeSubscriptions,
    pendingEffects: pendingEffects,
    runningWorkers: runningWorkers,
    watchdogEvents: state.watchdogEvents.length
  };
}

export class LocalSuperagentStore {
  private readonly context: common.UIAbilityContext;
  private static writeQueue: Promise<void> = Promise.resolve();

  constructor(context: common.UIAbilityContext) {
    this.context = context;
  }

  private filePath(): string {
    return resolveDataRoot(this.context) + '/superagent.json';
  }

  private async readStateInternal(): Promise<SuperagentStoreState> {
    await LocalSuperagentStore.writeQueue;
    try {
      const raw = await fs.readText(this.filePath());
      const parsed = JSON.parse(raw) as SuperagentStoreState;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.tickets)) {
        if (!parsed.config) parsed.config = createDefaultSuperagentConfig();
        if (!Array.isArray(parsed.triggers)) parsed.triggers = [];
        if (!Array.isArray(parsed.threads)) parsed.threads = [];
        if (!Array.isArray(parsed.subscriptions)) parsed.subscriptions = [];
        if (!Array.isArray(parsed.decisions)) parsed.decisions = [];
        if (!Array.isArray(parsed.assignments)) parsed.assignments = [];
        if (!Array.isArray(parsed.effects)) parsed.effects = [];
        if (!Array.isArray(parsed.watchdogEvents)) parsed.watchdogEvents = [];
        if (!Array.isArray(parsed.seenChannelKeys)) parsed.seenChannelKeys = [];
        if (!parsed.config.wechatBridge) parsed.config.wechatBridge = { enabled: true, autoReply: true };
        if (!parsed.config.githubBridge) {
          parsed.config.githubBridge = {
            enabled: false,
            connectorId: 'github',
            repos: [],
            triggerMention: '@dda',
            pollIssues: true,
            pollComments: true,
            autoComment: true
          };
        }
        if (!parsed.nextEffectSeq || parsed.nextEffectSeq < 1) parsed.nextEffectSeq = 1;
        return parsed;
      }
      return createEmptyState();
    } catch (err) {
      if ((err as BusinessError).code === 13900002) {
        return createEmptyState();
      }
      return createEmptyState();
    }
  }

  private async saveStateInternal(state: SuperagentStoreState): Promise<void> {
    if (state.triggers.length > MAX_RECORDS) state.triggers = state.triggers.slice(0, MAX_RECORDS);
    if (state.decisions.length > MAX_RECORDS) state.decisions = state.decisions.slice(0, MAX_RECORDS);
    if (state.watchdogEvents.length > MAX_RECORDS) state.watchdogEvents = state.watchdogEvents.slice(0, MAX_RECORDS);
    await publishText(resolveDataRoot(this.context), this.filePath(), JSON.stringify(state, null, 2), true);
  }

  async loadState(): Promise<SuperagentStoreState> {
    return this.readStateInternal();
  }

  async updateConfig(patch: SuperagentConfigPatch): Promise<SuperagentConfig> {
    const state = await this.readStateInternal();
    const cur = state.config;
    const next: SuperagentConfig = {
      schemaVersion: SUPERAGENT_SCHEMA_VERSION,
      enabled: patch.enabled !== undefined ? patch.enabled : cur.enabled,
      routerModel: patch.routerModel !== undefined ? patch.routerModel.trim() : cur.routerModel,
      routerReasoningEffort: cur.routerReasoningEffort,
      workerModel: patch.workerModel !== undefined ? patch.workerModel.trim() : cur.workerModel,
      workerReasoningEffort: cur.workerReasoningEffort,
      maxConcurrentWorkers: patch.maxConcurrentWorkers !== undefined
        ? Math.max(1, Math.min(8, Math.floor(patch.maxConcurrentWorkers)))
        : cur.maxConcurrentWorkers,
      defaultWorkspacePath: patch.defaultWorkspacePath !== undefined ? patch.defaultWorkspacePath.trim() : cur.defaultWorkspacePath,
      isolationMode: patch.isolationMode !== undefined ? patch.isolationMode : cur.isolationMode,
      allowedPaths: patch.allowedPaths && patch.allowedPaths.length > 0 ? patch.allowedPaths.slice() : cur.allowedPaths.slice(),
      allowedCapabilities: patch.allowedCapabilities ? patch.allowedCapabilities.slice() : cur.allowedCapabilities.slice(),
      allowedCommands: patch.allowedCommands ? patch.allowedCommands.slice() : cur.allowedCommands.slice(),
      allowedActors: cur.allowedActors.slice(),
      blockedKeywords: cur.blockedKeywords.slice(),
      heartbeatTimeoutMs: patch.heartbeatTimeoutMs !== undefined
        ? Math.max(5000, Math.min(600000, Math.floor(patch.heartbeatTimeoutMs)))
        : cur.heartbeatTimeoutMs,
      maxWorkerDurationMs: patch.maxWorkerDurationMs !== undefined
        ? Math.max(10000, Math.min(7200000, Math.floor(patch.maxWorkerDurationMs)))
        : cur.maxWorkerDurationMs,
      maxWatchdogStrikes: cur.maxWatchdogStrikes,
      maxRecoveryAttempts: cur.maxRecoveryAttempts,
      offlineRouterFallback: patch.offlineRouterFallback !== undefined ? patch.offlineRouterFallback : cur.offlineRouterFallback,
      wechatBridge: patch.wechatBridge ? { enabled: patch.wechatBridge.enabled, autoReply: patch.wechatBridge.autoReply } : cur.wechatBridge,
      githubBridge: patch.githubBridge ? {
        enabled: patch.githubBridge.enabled,
        connectorId: patch.githubBridge.connectorId,
        repos: patch.githubBridge.repos.slice(),
        triggerMention: patch.githubBridge.triggerMention,
        pollIssues: patch.githubBridge.pollIssues,
        pollComments: patch.githubBridge.pollComments,
        autoComment: patch.githubBridge.autoComment
      } : cur.githubBridge,
      updatedAtMs: Date.now()
    };
    state.config = next;
    await this.saveStateInternal(state);
    return next;
  }

  private findSubscribedTicket(state: SuperagentStoreState, threadKey: string): SuperagentTicketRecord | null {
    for (let i = 0; i < state.subscriptions.length; i += 1) {
      const sub = state.subscriptions[i];
      if (!sub.active || sub.threadKey !== threadKey) continue;
      for (let j = 0; j < state.tickets.length; j += 1) {
        const t = state.tickets[j];
        if (t.ticketId === sub.ticketId && isTicketSubscribableStatus(t.status)) {
          return t;
        }
      }
    }
    return null;
  }

  private upsertThread(
    state: SuperagentStoreState,
    threadKey: string,
    channel: string,
    conversationId: string,
    title: string,
    activeTicketId: string,
    preview: string,
    nowMs: number
  ): SuperagentThreadRecord {
    for (let i = 0; i < state.threads.length; i += 1) {
      const existing = state.threads[i];
      if (existing.threadKey === threadKey) {
        existing.title = title || existing.title;
        if (activeTicketId) existing.activeTicketId = activeTicketId;
        existing.messageCount += 1;
        existing.lastMessagePreview = preview;
        existing.updatedAtMs = nowMs;
        return existing;
      }
    }
    const created: SuperagentThreadRecord = {
      threadKey: threadKey,
      channel: channel,
      conversationId: conversationId,
      rootId: threadKey,
      title: title || threadKey,
      activeTicketId: activeTicketId,
      messageCount: 1,
      lastMessagePreview: preview,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    state.threads.unshift(created);
    return created;
  }

  private enqueueEffect(
    state: SuperagentStoreState,
    effectKey: string,
    kind: 'SPAWN_WORKER' | 'DELIVER_TO_WORKER' | 'STOP_WORKER' | 'EMIT_ROUTER_NOTICE',
    payloadJson: string,
    nowMs: number
  ): SuperagentEffectRecord {
    const eff: SuperagentEffectRecord = {
      seq: state.nextEffectSeq,
      effectKey: effectKey,
      kind: kind,
      payloadJson: payloadJson,
      status: 'PENDING',
      generation: 1,
      attempts: 0,
      maxAttempts: 3,
      dueAtMs: nowMs,
      claimedBy: '',
      lastError: '',
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    state.nextEffectSeq += 1;
    state.effects.push(eff);
    return eff;
  }

  async submitTrigger(input: SuperagentSubmitInput): Promise<SuperagentSubmitResult> {
    const nowMs = input.nowMs !== undefined ? input.nowMs : Date.now();
    const state = await this.readStateInternal();
    const channel = (input.channel ?? 'harmony').trim() || 'harmony';
    const convId = (input.conversationId ?? 'default').trim() || 'default';
    const threadKey = (input.threadKey ?? '').trim() || buildSuperagentThreadKey(channel, convId, shortId('t'));
    const actorId = (input.actorId ?? 'local-user').trim() || 'local-user';
    const rawText = input.text ?? '';
    const preview = rawText.replace(/\s+/g, ' ').trim().slice(0, 120);

    const trigger: SuperagentTriggerRecord = {
      triggerId: shortId('trg'),
      channel: channel,
      conversationId: convId,
      threadKey: threadKey,
      actorId: actorId,
      text: rawText,
      createdAtMs: nowMs
    };
    state.triggers.unshift(trigger);

    const subTicket = this.findSubscribedTicket(state, threadKey);
    const fast = evaluateSuperagentFastPath({
      text: rawText,
      actorId: actorId,
      allowedActors: state.config.allowedActors,
      blockedKeywords: state.config.blockedKeywords,
      activeTicketId: subTicket ? subTicket.ticketId : '',
      activeTicketStatus: subTicket ? subTicket.status : ''
    });

    if (fast.route === 'IGNORE') {
      const dec: SuperagentDecisionRecord = {
        decisionId: shortId('dec'),
        triggerId: trigger.triggerId,
        threadKey: threadKey,
        layer: 'FAST_FILTER',
        action: 'IGNORE',
        source: 'rule',
        ticketId: '',
        routerNote: '噪音或受限消息，已由 Fast Path 过滤。',
        reasonCode: fast.reasonCode,
        createdAtMs: nowMs
      };
      state.decisions.unshift(dec);
      const th = this.upsertThread(state, threadKey, channel, convId, '', '', preview, nowMs);
      await this.saveStateInternal(state);
      return {
        ok: true,
        route: 'FAST_FILTER',
        routerCalled: false,
        directReply: dec.routerNote,
        ticket: null,
        thread: th,
        decision: dec,
        effects: []
      };
    }

    if (fast.route === 'SLASH_COMMAND') {
      let reply = '';
      if (fast.slashKind === 'help') {
        reply = buildSuperagentHelpText();
      } else if (fast.slashKind === 'status') {
        const c = computeSuperagentCounts(state);
        reply = '活跃 Worker: ' + String(c.runningWorkers) + '/' + String(state.config.maxConcurrentWorkers) +
          ' | 待审: ' + String(c.readyForReviewTickets) + ' | 阻塞: ' + String(c.blockedTickets);
      } else if (fast.slashKind === 'tickets') {
        reply = state.tickets.length === 0
          ? '当前暂无工单。'
          : state.tickets.slice(0, 8).map((t: SuperagentTicketRecord): string => '[' + t.status + '] ' + t.ticketId + ' ' + t.title).join('\n');
      } else if (fast.slashKind === 'stop' && fast.targetTicketId) {
        const stopped = this.applyStopInState(state, fast.targetTicketId, '斜杠指令停止', nowMs);
        reply = stopped ? '已停止工单 ' + fast.targetTicketId : '未找到工单 ' + fast.targetTicketId;
      } else {
        reply = '已执行指令 ' + fast.slashKind;
      }
      const dec: SuperagentDecisionRecord = {
        decisionId: shortId('dec'),
        triggerId: trigger.triggerId,
        threadKey: threadKey,
        layer: 'SLASH_COMMAND',
        action: 'SLASH_EXECUTED',
        source: 'rule',
        ticketId: fast.targetTicketId,
        routerNote: truncateSuperagentRouterNote(reply),
        reasonCode: fast.reasonCode,
        createdAtMs: nowMs
      };
      state.decisions.unshift(dec);
      const th = this.upsertThread(state, threadKey, channel, convId, '', '', preview, nowMs);
      await this.saveStateInternal(state);
      return {
        ok: true,
        route: 'SLASH_COMMAND',
        routerCalled: false,
        directReply: reply,
        ticket: null,
        thread: th,
        decision: dec,
        effects: []
      };
    }

    if (fast.route === 'THREAD_PASSTHROUGH' && subTicket) {
      if (input.channelMeta) {
        subTicket.channelMeta = input.channelMeta;
      }
      const payloadJson = JSON.stringify({
        ticketId: subTicket.ticketId,
        threadKey: threadKey,
        prompt: fast.promptText
      });
      const eff = this.enqueueEffect(state, 'deliver:' + trigger.triggerId, 'DELIVER_TO_WORKER', payloadJson, nowMs);
      const dec: SuperagentDecisionRecord = {
        decisionId: shortId('dec'),
        triggerId: trigger.triggerId,
        threadKey: threadKey,
        layer: 'THREAD_PASSTHROUGH',
        action: 'PASSTHROUGH_TO_WORKER',
        source: 'subscription',
        ticketId: subTicket.ticketId,
        routerNote: truncateSuperagentRouterNote('命中订阅，已直通工单 ' + subTicket.ticketId),
        reasonCode: fast.reasonCode,
        createdAtMs: nowMs
      };
      state.decisions.unshift(dec);
      const th = this.upsertThread(state, threadKey, channel, convId, subTicket.title, subTicket.ticketId, preview, nowMs);
      await this.saveStateInternal(state);
      return {
        ok: true,
        route: 'THREAD_PASSTHROUGH',
        routerCalled: false,
        directReply: '已直通工单 ' + subTicket.ticketId + '（绕过 Router 重复推理）',
        ticket: subTicket,
        thread: th,
        decision: dec,
        effects: [eff]
      };
    }

    const openTickets: SuperagentTicketRecord[] = [];
    for (let i = 0; i < state.tickets.length; i += 1) {
      if (isTicketSubscribableStatus(state.tickets[i].status)) {
        openTickets.push(state.tickets[i]);
      }
    }
    const routerRes = heuristicRouterDecision(fast.promptText, openTickets);
    if (routerRes.action === 'REPLY_DIRECT' || routerRes.action === 'IGNORE') {
      const dec: SuperagentDecisionRecord = {
        decisionId: shortId('dec'),
        triggerId: trigger.triggerId,
        threadKey: threadKey,
        layer: 'SLOW_ROUTER',
        action: routerRes.action,
        source: 'heuristic',
        ticketId: '',
        routerNote: routerRes.routerNote,
        reasonCode: routerRes.reasonCode,
        createdAtMs: nowMs
      };
      state.decisions.unshift(dec);
      const th = this.upsertThread(state, threadKey, channel, convId, '', '', preview, nowMs);
      await this.saveStateInternal(state);
      return {
        ok: true,
        route: 'SLOW_ROUTER',
        routerCalled: true,
        directReply: routerRes.routerNote,
        ticket: null,
        thread: th,
        decision: dec,
        effects: []
      };
    }

    const ticketId = shortId('sa');
    const safePaths = intersectMandatePaths(
      input.allowedPaths ? input.allowedPaths : [],
      state.config.allowedPaths
    );
    const effectivePaths = safePaths.length > 0 ? safePaths : state.config.allowedPaths.slice();
    const mandate: SuperagentMandate = {
      schemaVersion: SUPERAGENT_SCHEMA_VERSION,
      policyVersion: SUPERAGENT_POLICY_VERSION,
      workspacePath: (input.workspacePath ?? state.config.defaultWorkspacePath).trim(),
      unboundProject: !((input.workspacePath ?? state.config.defaultWorkspacePath).trim()),
      isolationMode: state.config.isolationMode,
      allowedPaths: effectivePaths,
      allowedCapabilities: state.config.allowedCapabilities.slice(),
      allowedCommands: state.config.allowedCommands.slice(),
      maxDurationMs: state.config.maxWorkerDurationMs,
      maxRecoveryAttempts: state.config.maxRecoveryAttempts,
      model: state.config.workerModel,
      reasoningEffort: state.config.workerReasoningEffort,
      authorizedBy: actorId,
      authorizedAtMs: nowMs
    };
    const ticket: SuperagentTicketRecord = {
      ticketId: ticketId,
      threadKey: threadKey,
      title: normalizeSuperagentTitle(routerRes.title || fast.promptText),
      prompt: fast.promptText,
      status: 'OPEN',
      routerNote: truncateSuperagentRouterNote(routerRes.routerNote),
      mandate: mandate,
      mandateDigest: computeHarmonyMandateDigest(mandate),
      ddaThreadId: '',
      activeAssignmentId: '',
      worktree: null,
      resultSummary: '',
      lastError: '',
      watchdogStrikes: 0,
      channelMeta: input.channelMeta ? input.channelMeta : null,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    state.tickets.unshift(ticket);
    state.subscriptions.push({
      ticketId: ticketId,
      threadKey: threadKey,
      active: true,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    });
    const dec: SuperagentDecisionRecord = {
      decisionId: shortId('dec'),
      triggerId: trigger.triggerId,
      threadKey: threadKey,
      layer: 'SLOW_ROUTER',
      action: 'ACCEPT_NEW_TICKET',
      source: 'heuristic',
      ticketId: ticketId,
      routerNote: ticket.routerNote,
      reasonCode: routerRes.reasonCode,
      createdAtMs: nowMs
    };
    state.decisions.unshift(dec);
    const eff = this.enqueueEffect(
      state,
      'spawn:' + ticketId,
      'SPAWN_WORKER',
      JSON.stringify({ ticketId: ticketId, threadKey: threadKey, prompt: fast.promptText }),
      nowMs
    );
    const th = this.upsertThread(state, threadKey, channel, convId, ticket.title, ticketId, preview, nowMs);
    await this.saveStateInternal(state);
    return {
      ok: true,
      route: 'SLOW_ROUTER',
      routerCalled: true,
      directReply: '已创建工单 ' + ticketId + '，等待 Worker 并发派发。',
      ticket: ticket,
      thread: th,
      decision: dec,
      effects: [eff]
    };
  }

  private applyStopInState(state: SuperagentStoreState, ticketId: string, reason: string, nowMs: number): boolean {
    let found = false;
    for (let i = 0; i < state.tickets.length; i += 1) {
      if (state.tickets[i].ticketId === ticketId) {
        state.tickets[i].status = 'STOPPED';
        state.tickets[i].lastError = reason;
        state.tickets[i].activeAssignmentId = '';
        state.tickets[i].updatedAtMs = nowMs;
        found = true;
      }
    }
    for (let i = 0; i < state.subscriptions.length; i += 1) {
      if (state.subscriptions[i].ticketId === ticketId) {
        state.subscriptions[i].active = false;
        state.subscriptions[i].updatedAtMs = nowMs;
      }
    }
    for (let i = 0; i < state.assignments.length; i += 1) {
      if (state.assignments[i].ticketId === ticketId && state.assignments[i].status === 'RUNNING') {
        state.assignments[i].status = 'STOPPED';
        state.assignments[i].lastError = reason;
        state.assignments[i].finishedAtMs = nowMs;
      }
    }
    return found;
  }

  async claimPendingEffects(limit: number, nowMs: number = Date.now()): Promise<SuperagentEffectRecord[]> {
    const state = await this.readStateInternal();
    let running = 0;
    for (let i = 0; i < state.assignments.length; i += 1) {
      if (state.assignments[i].status === 'RUNNING') running += 1;
    }
    const capacity = Math.max(0, state.config.maxConcurrentWorkers - running);
    const cap = Math.min(capacity, Math.max(0, limit));
    const claimed: SuperagentEffectRecord[] = [];
    for (let i = 0; i < state.effects.length && claimed.length < cap; i += 1) {
      const eff = state.effects[i];
      if (eff.status !== 'PENDING' || eff.dueAtMs > nowMs) continue;
      if (eff.kind !== 'SPAWN_WORKER' && eff.kind !== 'DELIVER_TO_WORKER') continue;
      eff.status = 'CLAIMED';
      eff.attempts += 1;
      eff.claimedBy = 'harmony-ui';
      eff.updatedAtMs = nowMs;
      claimed.push(eff);
    }
    if (claimed.length > 0) await this.saveStateInternal(state);
    return claimed;
  }

  async markWorkerStarted(ticketId: string, ddaThreadId: string, effectSeq: number, nowMs: number = Date.now()): Promise<SuperagentAssignmentRecord | null> {
    const state = await this.readStateInternal();
    let target: SuperagentTicketRecord | null = null;
    for (let i = 0; i < state.tickets.length; i += 1) {
      if (state.tickets[i].ticketId === ticketId) {
        target = state.tickets[i];
        break;
      }
    }
    if (!target || !verifyHarmonyMandate(target)) return null;
    const asgnId = shortId('asgn');
    const asgn: SuperagentAssignmentRecord = {
      assignmentId: asgnId,
      ticketId: ticketId,
      status: 'RUNNING',
      pid: 0,
      ddaRunId: '',
      ddaThreadId: ddaThreadId,
      worktreePath: '',
      worktreeBranch: '',
      toolCallCount: 0,
      writeCount: 0,
      repeatedErrorCount: 0,
      lastProgressSummary: '鸿蒙 Worker 执行中',
      startedAtMs: nowMs,
      heartbeatAtMs: nowMs,
      finishedAtMs: 0,
      lastError: ''
    };
    state.assignments.unshift(asgn);
    target.status = 'RUNNING';
    target.ddaThreadId = ddaThreadId;
    target.activeAssignmentId = asgnId;
    target.updatedAtMs = nowMs;
    for (let i = 0; i < state.effects.length; i += 1) {
      if (state.effects[i].seq === effectSeq) {
        state.effects[i].status = 'DONE';
        state.effects[i].updatedAtMs = nowMs;
      }
    }
    await this.saveStateInternal(state);
    return asgn;
  }

  async completeWorker(ticketId: string, ok: boolean, summary: string, errorText: string, nowMs: number = Date.now()): Promise<SuperagentTicketRecord | null> {
    const state = await this.readStateInternal();
    let updatedTicket: SuperagentTicketRecord | null = null;
    for (let i = 0; i < state.tickets.length; i += 1) {
      const t = state.tickets[i];
      if (t.ticketId !== ticketId) continue;
      if (!verifyHarmonyMandate(t)) {
        t.status = 'BLOCKED';
        t.lastError = 'MANDATE_TAMPERED';
      } else {
        t.status = ok ? 'COMPLETED' : 'FAILED';
        t.resultSummary = summary.slice(0, 2000);
        t.lastError = errorText.slice(0, 500);
      }
      t.activeAssignmentId = '';
      t.updatedAtMs = nowMs;
      updatedTicket = t;
    }
    for (let i = 0; i < state.assignments.length; i += 1) {
      if (state.assignments[i].ticketId === ticketId && state.assignments[i].status === 'RUNNING') {
        state.assignments[i].status = ok ? 'SUCCEEDED' : 'FAILED';
        state.assignments[i].finishedAtMs = nowMs;
        state.assignments[i].heartbeatAtMs = nowMs;
        state.assignments[i].lastError = errorText.slice(0, 500);
      }
    }
    if (ok) {
      for (let i = 0; i < state.subscriptions.length; i += 1) {
        if (state.subscriptions[i].ticketId === ticketId) {
          state.subscriptions[i].active = false;
          state.subscriptions[i].updatedAtMs = nowMs;
        }
      }
    }
    await this.saveStateInternal(state);
    return updatedTicket;
  }

  async pollGithubTriggers(
    connectorStore: LocalConnectorStore,
    networkTargets: NetworkTargetOption[],
    nowMs: number = Date.now()
  ): Promise<SuperagentGithubPollResult> {
    const state = await this.readStateInternal();
    const ghCfg = state.config.githubBridge;
    if (!ghCfg || !ghCfg.enabled || ghCfg.repos.length === 0) {
      return { ok: true, ingested: 0, ignored: 0, error: '' };
    }
    let ingested = 0;
    let ignored = 0;
    for (let r = 0; r < ghCfg.repos.length; r += 1) {
      const slug = ghCfg.repos[r];
      const parts = slug.split('/');
      if (parts.length !== 2 || !parts[0] || !parts[1]) continue;
      const owner = parts[0];
      const repo = parts[1];
      const callRes = await connectorStore.callConnector(
        ghCfg.connectorId || 'github',
        'GET',
        '/repos/' + owner + '/' + repo + '/issues?state=open&sort=updated&direction=desc&per_page=15',
        '',
        '',
        networkTargets
      );
      if (!callRes.ok || !callRes.data) {
        return { ok: false, ingested: ingested, ignored: ignored, error: callRes.message };
      }
      let issues: GithubIssuePayload[] = [];
      try {
        issues = JSON.parse(callRes.data) as GithubIssuePayload[];
      } catch (_) {
        issues = [];
      }
      for (let i = 0; i < issues.length; i += 1) {
        const issue = issues[i];
        const num = issue.number ?? 0;
        if (num <= 0) continue;
        const eventKey = 'gh:' + owner + '/' + repo + ':' + String(num) + ':' + (issue.updated_at ?? '');
        if (state.seenChannelKeys.indexOf(eventKey) >= 0) continue;
        const bodyText = ((issue.title ?? '') + '\n' + (issue.body ?? '')).trim();
        state.seenChannelKeys.push(eventKey);
        if (state.seenChannelKeys.length > 300) {
          state.seenChannelKeys = state.seenChannelKeys.slice(state.seenChannelKeys.length - 300);
        }
        if (isSuperagentSelfComment(bodyText)) continue;
        const threadKey = buildGithubIssueThreadKey(owner, repo, num);
        const curState = await this.readStateInternal();
        const hasSub = this.findSubscribedTicket(curState, threadKey) !== null;
        if (!matchesExternalTriggerMention(bodyText, ghCfg.triggerMention, hasSub)) {
          ignored += 1;
          continue;
        }
        await this.submitTrigger({
          text: bodyText,
          channel: 'github',
          conversationId: slug,
          threadKey: threadKey,
          actorId: issue.user?.login ?? 'github-user',
          channelMeta: {
            channel: 'github',
            wechatToUserId: '',
            wechatContextToken: '',
            githubConnectorId: ghCfg.connectorId || 'github',
            githubOwner: owner,
            githubRepo: repo,
            githubIssueNumber: num
          },
          nowMs: nowMs
        });
        ingested += 1;
      }
    }
    const latest = await this.readStateInternal();
    latest.seenChannelKeys = state.seenChannelKeys.slice();
    await this.saveStateInternal(latest);
    return { ok: true, ingested: ingested, ignored: ignored, error: '' };
  }

  buildCompletionReplyText(ticket: SuperagentTicketRecord): string {
    return SUPERAGENT_BOT_COMMENT_MARKER + '\n' + formatSuperagentChannelCompletionReply(ticket);
  }

  async stopTicket(ticketId: string, reason: string = '用户手动停止'): Promise<boolean> {
    const state = await this.readStateInternal();
    const ok = this.applyStopInState(state, ticketId, reason, Date.now());
    if (ok) await this.saveStateInternal(state);
    return ok;
  }

  async adoptTicket(ticketId: string): Promise<boolean> {
    const state = await this.readStateInternal();
    const nowMs = Date.now();
    let found = false;
    for (let i = 0; i < state.tickets.length; i += 1) {
      if (state.tickets[i].ticketId === ticketId) {
        state.tickets[i].status = 'COMPLETED';
        state.tickets[i].routerNote = '已确认采纳成果';
        state.tickets[i].updatedAtMs = nowMs;
        found = true;
      }
    }
    for (let i = 0; i < state.subscriptions.length; i += 1) {
      if (state.subscriptions[i].ticketId === ticketId) {
        state.subscriptions[i].active = false;
        state.subscriptions[i].updatedAtMs = nowMs;
      }
    }
    if (found) await this.saveStateInternal(state);
    return found;
  }

  async runWatchdogSweep(nowMs: number = Date.now()): Promise<SuperagentWatchdogEventRecord[]> {
    const state = await this.readStateInternal();
    const events: SuperagentWatchdogEventRecord[] = [];
    for (let i = 0; i < state.assignments.length; i += 1) {
      const asgn = state.assignments[i];
      if (asgn.status !== 'RUNNING') continue;
      let ticket: SuperagentTicketRecord | null = null;
      for (let j = 0; j < state.tickets.length; j += 1) {
        if (state.tickets[j].ticketId === asgn.ticketId) {
          ticket = state.tickets[j];
          break;
        }
      }
      if (!ticket) continue;
      const verdict = evaluateWatchdogAnomaly(
        asgn,
        ticket.mandate,
        [],
        nowMs,
        state.config.heartbeatTimeoutMs,
        state.config.maxWatchdogStrikes,
        true,
        ticket.watchdogStrikes
      );
      if (!verdict.shouldIntervene) continue;
      asgn.status = 'INTERVENED';
      asgn.finishedAtMs = nowMs;
      asgn.lastError = verdict.detail;
      ticket.watchdogStrikes += 1;
      ticket.status = verdict.nextTicketStatus;
      ticket.activeAssignmentId = '';
      ticket.lastError = verdict.detail;
      ticket.updatedAtMs = nowMs;
      const ev: SuperagentWatchdogEventRecord = {
        eventId: shortId('wd'),
        ticketId: ticket.ticketId,
        assignmentId: asgn.assignmentId,
        anomalyKind: verdict.anomaly,
        actionTaken: verdict.actionTaken,
        detail: verdict.detail,
        createdAtMs: nowMs
      };
      state.watchdogEvents.unshift(ev);
      events.push(ev);
      if (verdict.shouldRecover) {
        this.enqueueEffect(
          state,
          'wd-recover:' + ticket.ticketId + ':' + String(ticket.watchdogStrikes),
          'SPAWN_WORKER',
          JSON.stringify({ ticketId: ticket.ticketId, threadKey: ticket.threadKey, prompt: ticket.prompt }),
          nowMs
        );
      }
    }
    if (events.length > 0) await this.saveStateInternal(state);
    return events;
  }
}
