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
  RuntimeSuperagentActionResponse,
  RuntimeSuperagentConfig,
  RuntimeSuperagentDecision,
  RuntimeSuperagentStatusCounts,
  RuntimeSuperagentThread,
  RuntimeSuperagentTicket,
  RuntimeSuperagentWatchdogEvent,
  RuntimeBothubActionResponse,
  RuntimeBothubBot,
  RuntimeBothubCheckin,
  RuntimeBothubMemory,
  RuntimeBothubPact,
  RuntimeBothubRoom,
  RuntimeBothubRoomMessage,
  RuntimeBothubRoutine,
  RuntimeBothubSpaceArtifact,
  RuntimeWechatActionResponse,
  RuntimeWechatConfig,
  RuntimeWechatStateSummary,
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
let mockSuperagentConfig: RuntimeSuperagentConfig = {
  schemaVersion: '1.0',
  enabled: true,
  routerModel: '',
  routerReasoningEffort: 'off',
  workerModel: '',
  workerReasoningEffort: 'auto',
  maxConcurrentWorkers: 3,
  defaultWorkspacePath: '',
  isolationMode: 'git_worktree',
  allowedPaths: ['.'],
  allowedCapabilities: ['file.write', 'file.patch', 'shell.execute', 'test.execute'],
  allowedCommands: ['node', 'npm', 'git', 'cargo', 'pytest', 'python'],
  allowedActors: [],
  blockedKeywords: [],
  heartbeatTimeoutMs: 90_000,
  maxWorkerDurationMs: 1_800_000,
  maxWatchdogStrikes: 2,
  maxRecoveryAttempts: 2,
  offlineRouterFallback: true,
  updatedAtMs: Date.now()
};
const mockSuperagentTickets: RuntimeSuperagentTicket[] = [];
const mockSuperagentThreads: RuntimeSuperagentThread[] = [];
const mockSuperagentDecisions: RuntimeSuperagentDecision[] = [];
const mockSuperagentWatchdogEvents: RuntimeSuperagentWatchdogEvent[] = [];
let mockSuperagentSeq = 1;

const mockSuperagentCounts = (): RuntimeSuperagentStatusCounts => ({
  openTickets: mockSuperagentTickets.filter((t) => t.status === 'OPEN').length,
  runningTickets: mockSuperagentTickets.filter((t) => t.status === 'RUNNING').length,
  readyForReviewTickets: mockSuperagentTickets.filter((t) => t.status === 'READY_FOR_REVIEW').length,
  blockedTickets: mockSuperagentTickets.filter((t) => t.status === 'BLOCKED').length,
  completedTickets: mockSuperagentTickets.filter((t) => t.status === 'COMPLETED').length,
  stoppedTickets: mockSuperagentTickets.filter((t) => t.status === 'STOPPED').length,
  failedTickets: mockSuperagentTickets.filter((t) => t.status === 'FAILED').length,
  activeSubscriptions: mockSuperagentThreads.filter((t) => Boolean(t.activeTicketId)).length,
  pendingEffects: mockSuperagentTickets.filter((t) => t.status === 'OPEN').length,
  runningWorkers: mockSuperagentTickets.filter((t) => t.status === 'RUNNING').length,
  watchdogEvents: mockSuperagentWatchdogEvents.length
});

const handleMockSuperagentAction = (
  operation: string,
  options: {
    text?: string;
    threadKey?: string;
    ticketId?: string;
    workspacePath?: string;
    allowedPaths?: string[];
    config?: Record<string, unknown>;
    dryRun?: boolean;
  } = {}
): RuntimeSuperagentActionResponse => {
  const now = Date.now();
  const snapshot = () => ({
    counts: mockSuperagentCounts(),
    threads: mockSuperagentThreads.map((t) => ({ ...t })),
    tickets: mockSuperagentTickets.map((t) => ({ ...t })),
    recentDecisions: mockSuperagentDecisions.slice(0, 30).map((d) => ({ ...d })),
    recentWatchdogEvents: mockSuperagentWatchdogEvents.slice(0, 30).map((e) => ({ ...e }))
  });
  if (operation === 'config') {
    return { ok: true, config: { ...mockSuperagentConfig } };
  }
  if (operation === 'update-config' && options.config) {
    mockSuperagentConfig = {
      ...mockSuperagentConfig,
      ...(options.config as Partial<RuntimeSuperagentConfig>),
      updatedAtMs: now
    };
    return { ok: true, config: { ...mockSuperagentConfig }, ...snapshot() };
  }
  if (operation === 'submit') {
    const text = String(options.text ?? '').trim();
    const threadKey = options.threadKey?.trim() || `local:default:mock-${mockSuperagentSeq++}`;
    if (text.startsWith('/status')) {
      mockSuperagentDecisions.unshift({
        decisionId: `dec-${now}`, triggerId: `trg-${now}`, threadKey,
        layer: 'SLASH_COMMAND', action: 'SLASH_EXECUTED', source: 'rule',
        ticketId: '', routerNote: '状态查询（零 Token）', reasonCode: 'SLASH_STATUS', createdAtMs: now
      });
      return { ok: true, route: 'SLASH_COMMAND', routerCalled: false, directReply: `工单总数：${mockSuperagentTickets.length}`, snapshot: snapshot() };
    }
    const existingThread = mockSuperagentThreads.find((t) => t.threadKey === threadKey && t.activeTicketId);
    if (existingThread) {
      const existingTicket = mockSuperagentTickets.find((t) => t.ticketId === existingThread.activeTicketId);
      existingThread.messageCount += 1;
      existingThread.lastMessagePreview = text.slice(0, 100);
      existingThread.updatedAtMs = now;
      mockSuperagentDecisions.unshift({
        decisionId: `dec-${now}`, triggerId: `trg-${now}`, threadKey,
        layer: 'THREAD_PASSTHROUGH', action: 'PASSTHROUGH_TO_WORKER', source: 'subscription',
        ticketId: existingThread.activeTicketId, routerNote: `直通工单 ${existingThread.activeTicketId}`, reasonCode: 'ACTIVE_SUBSCRIPTION_MATCH', createdAtMs: now
      });
      return { ok: true, route: 'THREAD_PASSTHROUGH', routerCalled: false, ticket: existingTicket, directReply: `已通过 Thread 订阅直通工单 ${existingThread.activeTicketId}`, snapshot: snapshot() };
    }
    const ticketId = `sa-mock-${mockSuperagentSeq++}`;
    const ticket: RuntimeSuperagentTicket = {
      ticketId,
      threadKey,
      title: text.slice(0, 60) || 'SuperAgent 预览任务',
      prompt: text,
      status: 'READY_FOR_REVIEW',
      routerNote: `已受理并派发隔离 Worker 执行：${text.slice(0, 60)}`,
      mandate: {
        schemaVersion: '1.0',
        policyVersion: 'mandate-sandbox-v1',
        workspacePath: options.workspacePath || mockSuperagentConfig.defaultWorkspacePath || 'C:\\preview',
        unboundProject: false,
        isolationMode: mockSuperagentConfig.isolationMode,
        allowedPaths: options.allowedPaths?.length ? options.allowedPaths : mockSuperagentConfig.allowedPaths,
        allowedCapabilities: mockSuperagentConfig.allowedCapabilities,
        allowedCommands: mockSuperagentConfig.allowedCommands,
        maxDurationMs: mockSuperagentConfig.maxWorkerDurationMs,
        maxRecoveryAttempts: mockSuperagentConfig.maxRecoveryAttempts,
        model: mockSuperagentConfig.workerModel,
        reasoningEffort: mockSuperagentConfig.workerReasoningEffort,
        authorizedBy: 'local-user',
        authorizedAtMs: now
      },
      mandateDigest: `sha256:${ticketId.padEnd(64, '0').slice(0, 64)}`,
      ddaThreadId: '',
      activeAssignmentId: '',
      worktree: {
        path: `.worktrees/${ticketId}`,
        branch: `dda/sa-${ticketId}`,
        startCommit: '0000000',
        headCommit: '1111111',
        changedFiles: ['src/example.ts'],
        diffStat: '1 file changed, 12 insertions(+)'
      },
      resultSummary: '模拟隔离分支已完成，待审合并。',
      lastError: '',
      watchdogStrikes: 0,
      createdAtMs: now,
      updatedAtMs: now
    };
    mockSuperagentTickets.unshift(ticket);
    mockSuperagentThreads.unshift({
      threadKey, channel: 'local', conversationId: 'default', rootId: ticketId,
      title: ticket.title, activeTicketId: ticketId, messageCount: 1,
      lastMessagePreview: text.slice(0, 100), createdAtMs: now, updatedAtMs: now
    });
    mockSuperagentDecisions.unshift({
      decisionId: `dec-${now}`, triggerId: `trg-${now}`, threadKey,
      layer: 'SLOW_ROUTER', action: 'ACCEPT_NEW_TICKET', source: 'heuristic',
      ticketId, routerNote: ticket.routerNote, reasonCode: 'HEURISTIC_ACCEPT_WORK', createdAtMs: now
    });
    return { ok: true, route: 'SLOW_ROUTER', routerCalled: false, ticket, directReply: `已受理并创建工单 ${ticketId}`, snapshot: snapshot() };
  }
  if (operation === 'adopt' && options.ticketId) {
    const ticket = mockSuperagentTickets.find((t) => t.ticketId === options.ticketId);
    if (!ticket) return { ok: false, error: `TICKET_NOT_FOUND:${options.ticketId}` };
    if (!options.dryRun) {
      ticket.status = 'COMPLETED';
      ticket.updatedAtMs = now;
      const th = mockSuperagentThreads.find((t) => t.threadKey === ticket.threadKey);
      if (th) th.activeTicketId = '';
    }
    return { ok: true, dryRun: Boolean(options.dryRun), ticket, merge: { ok: true, applied: !options.dryRun, mergedFiles: ticket.worktree?.changedFiles ?? [] }, snapshot: snapshot() };
  }
  if ((operation === 'discard' || operation === 'stop') && options.ticketId) {
    const ticket = mockSuperagentTickets.find((t) => t.ticketId === options.ticketId);
    if (!ticket) return { ok: false, error: `TICKET_NOT_FOUND:${options.ticketId}` };
    ticket.status = 'STOPPED';
    if (operation === 'discard') ticket.worktree = null;
    ticket.updatedAtMs = now;
    const th = mockSuperagentThreads.find((t) => t.threadKey === ticket.threadKey);
    if (th) th.activeTicketId = '';
    return { ok: true, ticket, worktreeRemoved: operation === 'discard', snapshot: snapshot() };
  }
  if (operation === 'watchdog') {
    return { ok: true, checked: mockSuperagentTickets.filter((t) => t.status === 'RUNNING').length, interventions: [], ...snapshot() };
  }
  if (operation === 'poll-channels') {
    return {
      ok: true,
      channels: {
        wechat: { routed: [], skipped: 'MOCK_IDLE' },
        github: { ok: true, ingested: [], ignored: 0, skipped: mockSuperagentConfig.githubBridge?.enabled ? undefined : 'GITHUB_BRIDGE_DISABLED' }
      },
      ...snapshot()
    };
  }
  return { ok: true, config: { ...mockSuperagentConfig }, ...snapshot() };
};

const mockBothubBots: RuntimeBothubBot[] = [
  {
    botId: 'bot-dot', handle: 'dot', name: 'Dot 全栈推进官', avatarBadge: 'DT',
    roleTitle: 'Persistent Engineering Agent', systemPrompt: '常驻全栈推进官',
    specialtyKeywords: ['代码', 'bug', '修复', 'dot'], workspacePath: '', model: '', reasoningEffort: 'auto',
    allowedCapabilities: ['file.read', 'file.write'], allowedConnectors: ['github'], builtin: true, enabled: true, status: 'IDLE',
    privacyPolicy: { isolatePrivateMemoryInGroups: true, redactSecretsInHandoffs: true, shareableFields: ['availability', 'public_summary'], requireApprovalForSideEffects: true },
    createdAtMs: 1, updatedAtMs: 1
  },
  {
    botId: 'bot-grok-ops', handle: 'grok-ops', name: 'Grok 流程执行官', avatarBadge: 'GK',
    roleTitle: 'Operations & Routines Bot', systemPrompt: '流程与简报执行官',
    specialtyKeywords: ['流程', '简报', 'routine', 'grok'], workspacePath: '', model: '', reasoningEffort: 'auto',
    allowedCapabilities: ['file.read'], allowedConnectors: ['wechat'], builtin: true, enabled: true, status: 'IDLE',
    privacyPolicy: { isolatePrivateMemoryInGroups: true, redactSecretsInHandoffs: true, shareableFields: ['availability', 'public_summary'], requireApprovalForSideEffects: true },
    createdAtMs: 1, updatedAtMs: 1
  },
  {
    botId: 'bot-muse', handle: 'muse', name: 'Muse 空间协调官', avatarBadge: 'MS',
    roleTitle: 'Shareable Spaces Coordinator', systemPrompt: '共享空间与跨 Bot 协调官',
    specialtyKeywords: ['空间', '清单', '日程', 'muse'], workspacePath: '', model: '', reasoningEffort: 'auto',
    allowedCapabilities: ['file.read'], allowedConnectors: [], builtin: true, enabled: true, status: 'IDLE',
    privacyPolicy: { isolatePrivateMemoryInGroups: true, redactSecretsInHandoffs: true, shareableFields: ['availability', 'public_summary', 'space_artifacts'], requireApprovalForSideEffects: true },
    createdAtMs: 1, updatedAtMs: 1
  }
];
const mockBothubRooms: RuntimeBothubRoom[] = [{
  roomId: 'room-team-hub', kind: 'GROUP', title: 'DDA 智能体协作群', description: '默认协作群',
  humanMembers: [{ actorId: 'local-owner', displayName: '我', handle: 'owner', role: 'owner', joinedAtMs: 1 }],
  botIds: ['bot-dot', 'bot-grok-ops', 'bot-muse'], handoffPolicy: 'auto', maxHandoffDepth: 3,
  inviteCode: 'INV-MOCK01', workspacePath: '', lastMessagePreview: '欢迎使用 BotHub 协作群', messageCount: 1,
  createdAtMs: 1, updatedAtMs: 1
}];
const mockBothubMessages: RuntimeBothubRoomMessage[] = [{
  messageId: 'msg-mock-1', roomId: 'room-team-hub', senderKind: 'SYSTEM', senderId: 'system',
  senderName: 'BotHub 系统', senderHandle: 'system', text: '欢迎使用 BotHub 多智能体协作群！',
  mentions: [], replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0, routineId: '',
  spaceArtifactId: 'space-mock-1', checkinId: '', redacted: false, externalChannel: '', createdAtMs: Date.now()
}];
const mockBothubRoutines: RuntimeBothubRoutine[] = [];
const mockBothubSpaces: RuntimeBothubSpaceArtifact[] = [{
  spaceId: 'space-mock-1', roomId: 'room-team-hub', title: '团队协作任务看板', kind: 'PLAN_CHECKLIST',
  content: '共享协作空间', items: [{ itemId: 'it-1', text: '在群内 @dot 开始拆解任务', done: false, ownerHandle: 'dot' }],
  shareToken: 'spc_mock01', version: 1, updatedBy: 'muse', createdAtMs: 1, updatedAtMs: 1
}];
const mockBothubCheckins: RuntimeBothubCheckin[] = [];
const mockBothubPacts: RuntimeBothubPact[] = [];
const mockBothubMemories: RuntimeBothubMemory[] = [];

const handleMockBothubAction = (operation: string, options: Record<string, unknown> = {}): RuntimeBothubActionResponse => {
  const now = Date.now();
  const explicitRoomId = typeof options.roomId === 'string' && options.roomId ? options.roomId : '';
  let roomId = explicitRoomId || mockBothubRooms[0].roomId;
  if (operation === 'status' && !explicitRoomId && typeof options.botId === 'string' && options.botId) {
    const targetBotId = options.botId.trim();
    const directRoom = mockBothubRooms.find((r) => r.kind === 'DIRECT' && r.botIds.length === 1 && r.botIds[0] === targetBotId);
    roomId = directRoom?.roomId ?? '';
  }
  const snapshot = () => ({
    selectedRoomId: roomId,
    counts: {
      totalBots: mockBothubBots.length,
      activeBots: mockBothubBots.filter((b) => b.enabled).length,
      totalRooms: mockBothubRooms.length,
      groupRooms: mockBothubRooms.filter((r) => r.kind === 'GROUP').length,
      totalRoutines: mockBothubRoutines.length,
      totalSpaces: mockBothubSpaces.length,
      pendingCheckins: mockBothubCheckins.filter((c) => c.status === 'PENDING').length,
      totalPacts: mockBothubPacts.length
    },
    bots: mockBothubBots.map((b) => ({ ...b })),
    rooms: mockBothubRooms.map((r) => ({ ...r })),
    messages: roomId ? mockBothubMessages.filter((m) => m.roomId === roomId).map((m) => ({ ...m })) : [],
    routines: mockBothubRoutines.map((r) => ({ ...r })),
    spaces: mockBothubSpaces.map((s) => ({ ...s })),
    checkins: mockBothubCheckins.map((c) => ({ ...c })),
    pacts: mockBothubPacts.map((p) => ({ ...p })),
    memories: mockBothubMemories.map((m) => ({ ...m }))
  });
  if (operation === 'room-create') {
    const botIds = Array.isArray(options.botIds) && options.botIds.length > 0 ? (options.botIds as string[]) : ['bot-dot', 'bot-muse'];
    const roomKind = options.roomKind === 'DIRECT' ? 'DIRECT' : 'GROUP';
    const room: RuntimeBothubRoom = {
      roomId: `room-mock-${mockBothubRooms.length + 1}-${now % 10000}`,
      kind: roomKind,
      title: String(options.title || (roomKind === 'DIRECT' ? '常驻 Bot 私聊' : '新建协作群聊')),
      description: String(options.description || ''),
      humanMembers: [{ actorId: 'local-owner', displayName: '我', handle: 'owner', role: 'owner', joinedAtMs: now }],
      botIds: roomKind === 'DIRECT' ? [botIds[0]] : botIds.slice(0, 6),
      handoffPolicy: (options.handoffPolicy as RuntimeBothubRoom['handoffPolicy']) || 'auto',
      maxHandoffDepth: Number(options.maxHandoffDepth || 3),
      inviteCode: `INV-${mockBothubRooms.length + 10}`,
      workspacePath: typeof options.workspacePath === 'string' ? options.workspacePath.trim() : '',
      lastMessagePreview: '', messageCount: 0, createdAtMs: now, updatedAtMs: now
    };
    mockBothubRooms.unshift(room);
    return {
      ok: true,
      room,
      snapshot: {
        ...snapshot(),
        selectedRoomId: room.roomId,
        messages: mockBothubMessages.filter((m) => m.roomId === room.roomId).map((m) => ({ ...m }))
      }
    };
  }
  if (operation === 'room-update') {
    const targetRoom = mockBothubRooms.find((r) => r.roomId === roomId);
    if (!targetRoom) return { ok: false, error: `ROOM_NOT_FOUND:${roomId}` };
    if (typeof options.title === 'string' && options.title.trim()) targetRoom.title = options.title.trim();
    if (typeof options.description === 'string') targetRoom.description = options.description.trim();
    if (Array.isArray(options.botIds) && options.botIds.length > 0) {
      targetRoom.botIds = targetRoom.kind === 'DIRECT'
        ? [String(options.botIds[0])]
        : [...new Set((options.botIds as string[]).map((id) => String(id)).filter(Boolean))].slice(0, 6);
    }
    if (options.handoffPolicy === 'auto' || options.handoffPolicy === 'mention_only' || options.handoffPolicy === 'ask_before_handoff') {
      targetRoom.handoffPolicy = options.handoffPolicy;
    }
    if (options.maxHandoffDepth !== undefined) {
      targetRoom.maxHandoffDepth = Math.max(1, Math.min(5, Number(options.maxHandoffDepth) || targetRoom.maxHandoffDepth));
    }
    if (typeof options.workspacePath === 'string') {
      targetRoom.workspacePath = options.workspacePath.trim();
    }
    targetRoom.updatedAtMs = now;
    return { ok: true, room: { ...targetRoom }, snapshot: snapshot() };
  }
  if (operation === 'invite') {
    const targetRoom = mockBothubRooms.find((r) => r.roomId === roomId);
    if (!targetRoom) return { ok: false, error: `ROOM_NOT_FOUND:${roomId}` };
    const displayName = String(options.displayName || '').trim();
    if (displayName) {
      targetRoom.humanMembers.push({
        actorId: `human-${now}`,
        displayName,
        handle: displayName.toLowerCase().replace(/[^a-z0-9_-]+/gu, '-') || `member-${mockBothubRooms.length}`,
        role: 'member',
        joinedAtMs: now
      });
      targetRoom.updatedAtMs = now;
    }
    return { ok: true, inviteCode: targetRoom.inviteCode, room: { ...targetRoom }, snapshot: snapshot() };
  }
  if (operation === 'bot-upsert' || operation === 'bot-add') {
    let configPatch: Record<string, unknown> = {};
    if (typeof options.configJson === 'string' && options.configJson.trim()) {
      try {
        const parsed = JSON.parse(options.configJson);
        if (parsed && typeof parsed === 'object') configPatch = parsed as Record<string, unknown>;
      } catch {
        configPatch = {};
      }
    }
    const rawHandle = String(options.handle || configPatch.handle || '').toLowerCase().replace(/^@+/u, '').trim();
    const existing = mockBothubBots.find((b) =>
      (typeof options.botId === 'string' && options.botId && b.botId === options.botId)
      || (rawHandle && b.handle.toLowerCase() === rawHandle)
    );
    if (existing) {
      if (typeof options.name === 'string' && options.name.trim()) existing.name = options.name.trim();
      if (typeof options.description === 'string') existing.roleTitle = options.description.trim();
      if (typeof configPatch.roleTitle === 'string') existing.roleTitle = configPatch.roleTitle.trim();
      if (typeof options.instructions === 'string') existing.systemPrompt = options.instructions.trim();
      if (Array.isArray(options.specialtyKeywords)) {
        existing.specialtyKeywords = (options.specialtyKeywords as string[]).map((s) => String(s).trim()).filter(Boolean);
      }
      if (typeof options.model === 'string') existing.model = options.model.trim();
      if (typeof configPatch.avatarBadge === 'string' && configPatch.avatarBadge.trim()) {
        existing.avatarBadge = configPatch.avatarBadge.trim().toUpperCase().slice(0, 2);
      }
      if (typeof configPatch.enabled === 'boolean') existing.enabled = configPatch.enabled;
      if (configPatch.status === 'IDLE' || configPatch.status === 'WORKING' || configPatch.status === 'WAITING_APPROVAL' || configPatch.status === 'PAUSED') {
        existing.status = configPatch.status;
      }
      existing.updatedAtMs = now;
      return { ok: true, bot: { ...existing }, snapshot: snapshot() };
    }
    const handle = rawHandle || 'custom';
    const avatarBadge = (typeof configPatch.avatarBadge === 'string' && configPatch.avatarBadge.trim())
      ? configPatch.avatarBadge.trim().toUpperCase().slice(0, 2)
      : handle.slice(0, 2).toUpperCase();
    const bot: RuntimeBothubBot = {
      botId: typeof options.botId === 'string' && options.botId ? options.botId : `bot-${handle}`,
      handle,
      name: String(options.name || `@${handle}`),
      avatarBadge,
      roleTitle: String(options.description || configPatch.roleTitle || 'Custom Bot'),
      systemPrompt: String(options.instructions || ''),
      specialtyKeywords: Array.isArray(options.specialtyKeywords) ? (options.specialtyKeywords as string[]) : [handle],
      workspacePath: '', model: String(options.model || ''), reasoningEffort: 'auto', allowedCapabilities: ['file.read'], allowedConnectors: [],
      builtin: false,
      enabled: configPatch.enabled !== false,
      status: configPatch.status === 'PAUSED' ? 'PAUSED' : 'IDLE',
      privacyPolicy: { isolatePrivateMemoryInGroups: true, redactSecretsInHandoffs: true, shareableFields: ['availability', 'public_summary'], requireApprovalForSideEffects: true },
      createdAtMs: now, updatedAtMs: now
    };
    mockBothubBots.push(bot);
    return { ok: true, bot, snapshot: snapshot() };
  }
  if (operation === 'bot-delete') {
    const botId = String(options.botId || options.handle || '').trim();
    const idx = mockBothubBots.findIndex((b) => b.botId === botId || b.handle === botId.replace(/^@+/u, ''));
    if (idx < 0) return { ok: false, error: 'BOT_NOT_FOUND' };
    if (mockBothubBots[idx].builtin) return { ok: false, error: 'BOT_BUILTIN_PROTECTED:Built-in bots cannot be deleted; disable instead' };
    const [removed] = mockBothubBots.splice(idx, 1);
    for (const r of mockBothubRooms) {
      if (r.botIds.includes(removed.botId)) {
        r.botIds = r.botIds.filter((id) => id !== removed.botId);
      }
    }
    return { ok: true, deletedBotId: removed.botId, snapshot: snapshot() };
  }
  if (operation === 'send') {
    const text = String(options.text || '');
    const targetRoom = mockBothubRooms.find((r) => r.roomId === roomId) ?? mockBothubRooms[0];
    mockBothubMessages.push({
      messageId: `msg-u-${now}`, roomId: targetRoom.roomId, senderKind: 'HUMAN', senderId: 'local-owner', senderName: '我', senderHandle: 'owner',
      text, mentions: [], replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0, routineId: '',
      spaceArtifactId: '', checkinId: '', redacted: false, externalChannel: '', createdAtMs: now
    });
    const ruleMatch = text.trim().match(/^\/(?:remember|rule)\s+([\s\S]+)$/iu);
    if (ruleMatch) {
      const content = ruleMatch[1].trim();
      const targetBot = mockBothubBots.find((b) => targetRoom.botIds.includes(b.botId) && text.toLowerCase().includes(`@${b.handle}`))
        ?? mockBothubBots.find((b) => targetRoom.botIds.includes(b.botId))
        ?? mockBothubBots[0];
      const scope = targetRoom.kind === 'DIRECT' ? 'PRIVATE_1ON1' : 'SHARED_PUBLIC';
      mockBothubMemories.unshift({
        memoryId: `bmem-mock-${now}`,
        botId: targetBot.botId,
        scope,
        fieldTag: scope === 'PRIVATE_1ON1' ? 'private_note' : 'public_summary',
        content,
        sourceRoomId: targetRoom.roomId,
        createdBy: 'local-owner',
        createdAtMs: now
      });
      const reply: RuntimeBothubRoomMessage = {
        messageId: `msg-b-${now}`, roomId: targetRoom.roomId, senderKind: 'BOT', senderId: targetBot.botId, senderName: targetBot.name, senderHandle: targetBot.handle,
        text: `已记住${scope === 'PRIVATE_1ON1' ? '1:1 私密持久规则（群聊与跨 Bot 协调自动隔离）' : '群聊共享规则'}：${content}`,
        mentions: [], replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0,
        routineId: '', spaceArtifactId: '', checkinId: '', redacted: false, externalChannel: '', createdAtMs: now + 1
      };
      mockBothubMessages.push(reply);
      targetRoom.lastMessagePreview = reply.text.slice(0, 120);
      targetRoom.messageCount += 2;
      targetRoom.updatedAtMs = now + 1;
      return { ok: true, route: 'SLASH_REMEMBER', generatedMessages: [reply], snapshot: snapshot() };
    }
    const mountedBots = mockBothubBots.filter((b) => targetRoom.botIds.includes(b.botId));
    const targetBot = mountedBots.find((b) => text.toLowerCase().includes(`@${b.handle}`)) ?? mountedBots[0] ?? mockBothubBots[0];
    const reply: RuntimeBothubRoomMessage = {
      messageId: `msg-b-${now}`, roomId: targetRoom.roomId, senderKind: 'BOT', senderId: targetBot.botId, senderName: targetBot.name, senderHandle: targetBot.handle,
      text: `（Mock）已收到“${text}”，${targetRoom.kind === 'GROUP' ? '群聊私密记忆已隔离。' : '已纳入 1:1 私密上下文。'}`,
      mentions: [], replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0,
      routineId: '', spaceArtifactId: '', checkinId: '', redacted: false, externalChannel: '', createdAtMs: now + 1
    };
    mockBothubMessages.push(reply);
    targetRoom.lastMessagePreview = reply.text.slice(0, 120);
    targetRoom.messageCount += 2;
    targetRoom.updatedAtMs = now + 1;
    return { ok: true, generatedMessages: [reply], snapshot: snapshot() };
  }
  if (operation === 'space-upsert') {
    const title = String(options.title || '共享协作看板').trim() || '共享协作看板';
    const existing = mockBothubSpaces.find((s) =>
      (typeof options.spaceId === 'string' && options.spaceId && s.spaceId === options.spaceId)
      || (s.roomId === roomId && s.title === title)
    );
    if (existing) {
      existing.kind = (options.spaceKind as RuntimeBothubSpaceArtifact['kind']) || existing.kind;
      if (typeof options.content === 'string') existing.content = options.content;
      existing.version += 1;
      existing.updatedAtMs = now;
      return { ok: true, space: { ...existing }, snapshot: snapshot() };
    }
    const space: RuntimeBothubSpaceArtifact = {
      spaceId: `space-mock-${mockBothubSpaces.length + 1}`,
      roomId,
      title,
      kind: (options.spaceKind as RuntimeBothubSpaceArtifact['kind']) || 'PLAN_CHECKLIST',
      content: String(options.content || ''),
      items: [],
      shareToken: `spc_mock${mockBothubSpaces.length + 1}`,
      version: 1,
      updatedBy: 'local-owner',
      createdAtMs: now,
      updatedAtMs: now
    };
    mockBothubSpaces.unshift(space);
    return { ok: true, space, snapshot: snapshot() };
  }
  if (operation === 'teach') {
    const routine: RuntimeBothubRoutine = {
      routineId: `rtn-mock-${mockBothubRoutines.length + 1}`,
      botId: String(options.botId || 'bot-grok-ops'),
      title: String(options.title || '示范流程'),
      description: '', demonstrationText: String(options.demonstration || ''), triggerPhrases: [],
      steps: [{ stepIndex: 0, title: '整理', instruction: '整理信息', kind: 'ANALYZE', requiresApproval: false }, { stepIndex: 1, title: '发送通知', instruction: '发送通知', kind: 'SIDE_EFFECT', requiresApproval: true }],
      enabled: true, runCount: 0, lastRunAtMs: 0, createdAtMs: now, updatedAtMs: now
    };
    mockBothubRoutines.unshift(routine);
    return { ok: true, routine, snapshot: snapshot() };
  }
  if (operation === 'routine-run') {
    const chk: RuntimeBothubCheckin = {
      checkinId: `chk-mock-${mockBothubCheckins.length + 1}`, roomId, botId: 'bot-grok-ops', kind: 'ROUTINE_SIDE_EFFECT',
      status: 'PENDING', title: '确认执行流程步骤：发送通知', summary: '涉及外部副作用，需人工确认。',
      pendingPayloadJson: '{}', requestedBy: 'grok-ops', reviewedBy: '', reviewNote: '', createdAtMs: now, updatedAtMs: now
    };
    mockBothubCheckins.unshift(chk);
    return { ok: true, pausedForApproval: true, checkin: chk, snapshot: snapshot() };
  }
  if (operation === 'approve' || operation === 'reject') {
    const chk = mockBothubCheckins.find((c) => c.checkinId === options.checkinId);
    if (chk) chk.status = operation === 'approve' ? 'APPROVED' : 'REJECTED';
    return { ok: true, checkin: chk, snapshot: snapshot() };
  }
  if (operation === 'pact') {
    const pact: RuntimeBothubPact = {
      pactId: `pact-mock-${mockBothubPacts.length + 1}`, roomId, topic: String(options.text || '协作对齐'),
      participantBotIds: ['bot-dot', 'bot-muse'], sharedFields: ['availability', 'public_summary'],
      turns: [], outcomeSummary: '（Mock）已完成跨 Bot 隐私受控协调并沉淀至共享 Space。', spaceArtifactId: mockBothubSpaces[0].spaceId,
      status: 'COMPLETED', createdAtMs: now
    };
    mockBothubPacts.unshift(pact);
    return { ok: true, pact, snapshot: snapshot() };
  }
  if (operation === 'bot-memory-add') {
    const memory: RuntimeBothubMemory = {
      memoryId: `bmem-mock-${now}`, botId: String(options.botId || 'bot-dot'),
      scope: options.memoryScope === 'PRIVATE_1ON1' ? 'PRIVATE_1ON1' : 'SHARED_PUBLIC',
      fieldTag: 'public_summary', content: String(options.content || ''), sourceRoomId: roomId, createdBy: 'local-owner', createdAtMs: now
    };
    mockBothubMemories.unshift(memory);
    return { ok: true, memory, snapshot: snapshot() };
  }
  return { ok: true, ...snapshot() };
};

let mockWechatConfig: RuntimeWechatConfig = {
  enabled: false,
  allowWrite: true,
  remoteApproval: true,
  baseUrl: 'https://ilinkai.weixin.qq.com',
  botId: '',
  ownerUserId: '',
  allowedUsers: [],
  workspacePath: '',
  unboundProject: true,
  threadMode: 'reuse_thread',
  model: '',
  reasoningEffort: 'auto',
  createdAtMs: Date.now(),
  updatedAtMs: Date.now()
};
let mockWechatState: RuntimeWechatStateSummary = {
  bound: false,
  hasToken: false,
  tokenSource: 'none',
  tokenExpired: false,
  lastPollAtMs: null,
  lastError: '',
  activePoller: null,
  userSessions: {},
  recentMessages: []
};
let mockWechatQrPolls = 0;
const handleMockWechatAction = (operation: string, options: { config?: Record<string, unknown> } = {}): RuntimeWechatActionResponse => {
  if (operation === 'status' || operation === 'poll-once') {
    return { ok: true, config: { ...mockWechatConfig }, state: { ...mockWechatState }, inbound: [] };
  }
  if (operation === 'qr-start') {
    mockWechatQrPolls = 0;
    return { ok: true, qrcode: 'mock-qr-token', qrcodeImgContent: 'https://ilinkai.weixin.qq.com/qr/mock-dda-bind' };
  }
  if (operation === 'qr-poll') {
    mockWechatQrPolls += 1;
    if (mockWechatQrPolls >= 2) {
      mockWechatConfig = { ...mockWechatConfig, enabled: true, botId: 'mock-bot@im.bot', ownerUserId: 'mock-user@im.wechat', updatedAtMs: Date.now() };
      mockWechatState = { ...mockWechatState, bound: true, hasToken: true, tokenSource: 'store', tokenExpired: false };
      return { ok: true, status: 'confirmed', config: { ...mockWechatConfig }, state: { ...mockWechatState } };
    }
    return { ok: true, status: 'scaned' };
  }
  if (operation === 'update' && options.config) {
    mockWechatConfig = { ...mockWechatConfig, ...(options.config as Partial<RuntimeWechatConfig>), updatedAtMs: Date.now() };
    return { ok: true, config: { ...mockWechatConfig }, state: { ...mockWechatState } };
  }
  if (operation === 'enable' || operation === 'disable') {
    mockWechatConfig = { ...mockWechatConfig, enabled: operation === 'enable', updatedAtMs: Date.now() };
    return { ok: true, config: { ...mockWechatConfig }, state: { ...mockWechatState } };
  }
  if (operation === 'logout') {
    mockWechatConfig = { ...mockWechatConfig, enabled: false, botId: '', ownerUserId: '', updatedAtMs: Date.now() };
    mockWechatState = { ...mockWechatState, bound: false, hasToken: false, tokenSource: 'none', tokenExpired: false, userSessions: {} };
    return { ok: true, loggedOut: true, config: { ...mockWechatConfig }, state: { ...mockWechatState } };
  }
  return { ok: true, config: { ...mockWechatConfig }, state: { ...mockWechatState } };
};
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

  async systemEnvVarStatus(envName: string): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('system_env_var_status', { envName }).catch(() => false);
  },

  async saveProviderSecret(envName: string, secret: string | null): Promise<boolean> {
    if (!isTauriRuntime()) throw new Error('Web 预览不支持保存密钥');
    return invoke<boolean>('save_provider_secret', { envName, secret });
  },

  async providerModelCatalog(providerId?: string): Promise<ProviderCatalogSnapshot | undefined> {
    if (!isTauriRuntime()) return undefined;
    return invoke<ProviderCatalogSnapshot>(
      PROVIDER_CATALOG_COMMANDS.show,
      providerId ? { providerId } : undefined
    );
  },

  async fetchProviderModels(providerId?: string): Promise<ProviderCatalogFetchResult> {
    if (!isTauriRuntime()) throw new Error('Web 预览不支持获取可用模型');
    return invoke<ProviderCatalogFetchResult>(
      PROVIDER_CATALOG_COMMANDS.fetch,
      providerId ? { providerId } : undefined
    );
  },

  async saveProviderModelCatalog(payload: { providerKey: string; providerId?: string; checkedIds: string[]; remote: Array<{ id: string; name?: string }> }): Promise<ProviderCatalogSaveResult> {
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

  async rebindThreadWorkspace(threadId: string, workspacePath: string): Promise<ThreadReadModel | undefined> {
    if (!isTauriRuntime()) return undefined;
    const response = await invoke<{ thread?: ThreadReadModel & { turns?: unknown[] } }>('rebind_thread_workspace', {
      threadId,
      workspacePath
    });
    return response.thread ? normalizeThread(response.thread) : undefined;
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

  async wechatAction(
    operation: 'status' | 'qr-start' | 'qr-poll' | 'update' | 'enable' | 'disable' | 'logout' | 'poll-once' | 'reply' | 'send',
    options: {
      qrcode?: string;
      config?: Record<string, unknown>;
      toUserId?: string;
      contextToken?: string;
      text?: string;
      imagePath?: string;
      threadId?: string;
      runId?: string;
      status?: string;
      error?: string;
      messageKey?: string;
      pollerOwner?: string;
      timeoutMs?: number;
    } = {}
  ): Promise<RuntimeWechatActionResponse> {
    if (!isTauriRuntime()) {
      return handleMockWechatAction(operation, options);
    }
    return invoke<RuntimeWechatActionResponse>('wechat_action', {
      payload: {
        operation,
        qrcode: options.qrcode,
        configJson: options.config ? JSON.stringify(options.config) : undefined,
        toUserId: options.toUserId,
        contextToken: options.contextToken,
        text: options.text,
        imagePath: options.imagePath,
        threadId: options.threadId,
        runId: options.runId,
        status: options.status,
        error: options.error,
        messageKey: options.messageKey,
        pollerOwner: options.pollerOwner,
        timeoutMs: options.timeoutMs
      }
    });
  },

  async bothubAction(
    operation:
      | 'status' | 'config' | 'update-config' | 'bots' | 'bot-upsert' | 'bot-add' | 'bot-delete'
      | 'bot-memory-add' | 'bot-memories' | 'rooms' | 'room-create' | 'room-get' | 'room-update'
      | 'invite' | 'send' | 'teach' | 'routines' | 'routine-run' | 'spaces' | 'space-upsert'
      | 'pact' | 'checkins' | 'approve' | 'reject' | 'poll-external',
    options: Record<string, unknown> = {}
  ): Promise<RuntimeBothubActionResponse> {
    if (!isTauriRuntime()) {
      return handleMockBothubAction(operation, options);
    }
    return invoke<RuntimeBothubActionResponse>('bothub_action', {
      payload: { operation, ...options }
    });
  },

  async superagentAction(
    operation: 'status' | 'config' | 'update-config' | 'submit' | 'tickets' | 'ticket-get' | 'threads' | 'decisions' | 'effects' | 'adopt' | 'discard' | 'stop' | 'watchdog' | 'poll-channels' | 'tick',
    options: {
      text?: string;
      threadKey?: string;
      ticketId?: string;
      channel?: string;
      conversationId?: string;
      actorId?: string;
      workspacePath?: string;
      allowedPaths?: string[];
      allowedCapabilities?: string[];
      allowedCommands?: string[];
      config?: Record<string, unknown>;
      status?: string;
      reason?: string;
      dryRun?: boolean;
      offlineRouter?: boolean;
      spawnNow?: boolean;
      limit?: number;
    } = {}
  ): Promise<RuntimeSuperagentActionResponse> {
    if (!isTauriRuntime()) {
      return handleMockSuperagentAction(operation, options);
    }
    return invoke<RuntimeSuperagentActionResponse>('superagent_action', {
      payload: {
        operation,
        text: options.text,
        threadKey: options.threadKey,
        ticketId: options.ticketId,
        channel: options.channel,
        conversationId: options.conversationId,
        actorId: options.actorId,
        workspacePath: options.workspacePath,
        allowedPaths: options.allowedPaths,
        allowedCapabilities: options.allowedCapabilities,
        allowedCommands: options.allowedCommands,
        configJson: options.config ? JSON.stringify(options.config) : undefined,
        status: options.status,
        reason: options.reason,
        dryRun: options.dryRun,
        offlineRouter: options.offlineRouter,
        spawnNow: options.spawnNow,
        limit: options.limit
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
