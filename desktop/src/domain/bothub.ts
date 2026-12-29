import type {
  RuntimeBothubBot,
  RuntimeBothubCheckin,
  RuntimeBothubMemory,
  RuntimeBothubPact,
  RuntimeBothubRoom,
  RuntimeBothubRoomMessage,
  RuntimeBothubRoutine,
  RuntimeBothubSpaceArtifact,
  RuntimeBothubStatusCounts
} from './models';

export const BOTHUB_SNAPSHOT_CACHE_KEY = 'hmcodex.bothub.snapshot.v1';

export interface BothubHydratedSnapshot {
  counts: RuntimeBothubStatusCounts;
  bots: RuntimeBothubBot[];
  rooms: RuntimeBothubRoom[];
  selectedRoomId: string;
  messages: RuntimeBothubRoomMessage[];
  messagesRoomId: string;
  routines: RuntimeBothubRoutine[];
  spaces: RuntimeBothubSpaceArtifact[];
  checkins: RuntimeBothubCheckin[];
  pacts: RuntimeBothubPact[];
  memories: RuntimeBothubMemory[];
  targetKind: 'bot' | 'room';
  selectedBotId: string;
}

export const BOT_AVATAR_TONES = ['blue', 'emerald', 'violet', 'amber', 'rose', 'slate'] as const;
export type BotAvatarTone = typeof BOT_AVATAR_TONES[number];

const BUILTIN_TONE_BY_HANDLE: Record<string, BotAvatarTone> = {
  dot: 'blue',
  'grok-ops': 'amber',
  muse: 'violet',
  reviewer: 'emerald'
};

export const bothubHandoffPolicyLabel = (policy?: string): string => {
  if (policy === 'mention_only') return '仅点名响应';
  if (policy === 'ask_before_handoff') return '接力前询问人类';
  return '自动跨 Bot 接力';
};

export const bothubBotStatusLabel = (status?: string): string => {
  if (status === 'WORKING') return '执行中';
  if (status === 'WAITING_APPROVAL') return '待人工确认';
  if (status === 'PAUSED') return '已暂停';
  return '常驻待命';
};

export const bothubSpaceKindLabel = (kind?: string): string => {
  if (kind === 'SHARED_NOTES') return '共享笔记';
  if (kind === 'DECISION_LOG') return '决策纪要';
  if (kind === 'SCHEDULE_BOARD') return '日程协调';
  return '任务清单';
};

export const countBothubPendingCheckins = (checkins: RuntimeBothubCheckin[] = []): number =>
  checkins.filter((item) => item.status === 'PENDING').length;

export const appendBotMention = (draft: string, handle: string): string => {
  const token = `@${handle.replace(/^@+/u, '').trim()}`;
  const current = draft.trimStart();
  if (!current) return `${token} `;
  if (current.includes(token)) return draft;
  return `${token} ${draft}`;
};

export const resolveRoomBots = (room: RuntimeBothubRoom | undefined, bots: RuntimeBothubBot[]): RuntimeBothubBot[] => {
  if (!room) return [];
  const byId = new Map(bots.map((b) => [b.botId, b]));
  return room.botIds.map((id) => byId.get(id)).filter((b): b is RuntimeBothubBot => Boolean(b));
};

export const resolveBotAvatarTone = (
  bot: Pick<RuntimeBothubBot, 'handle' | 'botId'>,
  customTone?: string
): BotAvatarTone => {
  if (customTone && (BOT_AVATAR_TONES as readonly string[]).includes(customTone)) {
    return customTone as BotAvatarTone;
  }
  const normalizedHandle = String(bot.handle ?? '').trim().toLowerCase();
  const mapped = BUILTIN_TONE_BY_HANDLE[normalizedHandle];
  if (mapped) return mapped;
  const seed = `${normalizedHandle}|${bot.botId ?? ''}`;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return BOT_AVATAR_TONES[Math.abs(hash) % BOT_AVATAR_TONES.length];
};

export const findDirectRoomForBot = (
  rooms: RuntimeBothubRoom[],
  botId: string
): RuntimeBothubRoom | undefined => {
  if (!botId) return undefined;
  return rooms.find((room) => room.kind === 'DIRECT' && room.botIds.length === 1 && room.botIds[0] === botId);
};

export const listGroupRooms = (rooms: RuntimeBothubRoom[]): RuntimeBothubRoom[] =>
  rooms.filter((room) => room.kind === 'GROUP');

export const resolvePrimaryBotId = (
  bots: RuntimeBothubBot[],
  preferredBotId?: string
): string => {
  if (preferredBotId && bots.some((b) => b.botId === preferredBotId)) return preferredBotId;
  const dotBot = bots.find((b) => b.botId === 'bot-dot' || b.handle === 'dot');
  if (dotBot) return dotBot.botId;
  return bots[0]?.botId ?? '';
};

export const sortBotsForRoster = (
  bots: RuntimeBothubBot[],
  primaryBotId: string
): RuntimeBothubBot[] => {
  const rank = (bot: RuntimeBothubBot): number => {
    if (bot.botId === primaryBotId) return 0;
    if (bot.enabled && bot.status !== 'PAUSED') return 1;
    return 2;
  };
  return [...bots].sort((a, b) => {
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    return a.createdAtMs - b.createdAtMs;
  });
};

export const deriveBotHandleSuggestion = (nameOrHandle: string): string => {
  const raw = String(nameOrHandle ?? '').trim().toLowerCase().replace(/^@+/u, '');
  const ascii = raw
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^[-_]+|[-_]+$/gu, '')
    .slice(0, 32);
  if (/^[a-z0-9][a-z0-9_-]{1,31}$/u.test(ascii)) return ascii;
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) {
    hash = ((hash << 5) - hash + raw.charCodeAt(i)) | 0;
  }
  const suffix = Math.abs(hash).toString(36).slice(0, 6) || 'custom';
  return `bot-${suffix}`;
};

const createSeedPrivacyPolicy = () => ({
  isolatePrivateMemoryInGroups: true,
  redactSecretsInHandoffs: true,
  shareableFields: ['availability', 'public_summary', 'space_artifacts', 'action_items'],
  requireApprovalForSideEffects: true
});

export const createSeedBothubSnapshot = (preferredPrimaryBotId?: string): BothubHydratedSnapshot => {
  const bots: RuntimeBothubBot[] = [
    {
      botId: 'bot-dot',
      handle: 'dot',
      name: 'Dot 全栈推进官',
      avatarBadge: 'DT',
      roleTitle: 'Persistent Engineering & Workflow Agent',
      systemPrompt: '你是 Dot，常驻全栈工程与工作流推进官（融合 OpenAI Dot 理念）。负责拆解任务、跟踪代码与跨工具进展，必要时通过 [HANDOFF: @grok-ops] 或 [HANDOFF: @reviewer] 接力协作，并在群聊中严格隔离私密 1:1 记忆。',
      specialtyKeywords: ['代码', '工程', '开发', '重构', 'bug', '修复', '测试', '架构', 'api', 'code', 'fix', 'build', 'debug', 'dot', 'repo', '编译', '构建', '打包', '运行', '脚本', '桌面端', '安装包', 'exe', 'compile', 'package', 'bundle', 'run'],
      workspacePath: '',
      model: '',
      reasoningEffort: 'auto',
      allowedCapabilities: ['file.read', 'file.write', 'file.patch', 'shell.execute', 'test.execute'],
      allowedConnectors: ['github'],
      builtin: true,
      enabled: true,
      status: 'IDLE',
      privacyPolicy: createSeedPrivacyPolicy(),
      createdAtMs: 0,
      updatedAtMs: 0
    },
    {
      botId: 'bot-grok-ops',
      handle: 'grok-ops',
      name: 'Grok 流程执行官',
      avatarBadge: 'GK',
      roleTitle: 'Operations, Routines & Briefing Bot',
      systemPrompt: '你是 Grok-Ops，常驻流程与简报执行官（融合 xAI Grok Bot 理念）。擅长沉淀 Teach-a-Task 可复用流程、生成每日简报、分派任务并在副作用步骤前发起人工确认（Human-in-the-Loop Check-in）。',
      specialtyKeywords: ['流程', '日常', '简报', '运营', '通知', '邮件', '发布', 'routine', 'brief', 'ops', 'workflow', 'task', 'teach', 'grok'],
      workspacePath: '',
      model: '',
      reasoningEffort: 'auto',
      allowedCapabilities: ['file.read', 'network.request'],
      allowedConnectors: ['wechat', 'github'],
      builtin: true,
      enabled: true,
      status: 'IDLE',
      privacyPolicy: createSeedPrivacyPolicy(),
      createdAtMs: 0,
      updatedAtMs: 0
    },
    {
      botId: 'bot-muse',
      handle: 'muse',
      name: 'Muse 空间协调官',
      avatarBadge: 'MS',
      roleTitle: 'Shareable Spaces & Network Coordinator',
      systemPrompt: '你是 Muse，共享协作空间与多方协调官（融合 Meta Muse & Muse Network 理念）。擅长维护共享清单、笔记与日程看板（使用 [SPACE_UPDATE: title=... | kind=PLAN_CHECKLIST] 协议），并在跨 Bot 协调中仅交换公开白名单字段。',
      specialtyKeywords: ['空间', '清单', '笔记', '日程', '计划', '安排', '协调', '旅行', '购物', '会议', 'space', 'plan', 'schedule', 'checklist', 'notes', 'muse', 'pact'],
      workspacePath: '',
      model: '',
      reasoningEffort: 'auto',
      allowedCapabilities: ['file.read'],
      allowedConnectors: [],
      builtin: true,
      enabled: true,
      status: 'IDLE',
      privacyPolicy: createSeedPrivacyPolicy(),
      createdAtMs: 0,
      updatedAtMs: 0
    },
    {
      botId: 'bot-reviewer',
      handle: 'reviewer',
      name: 'Reviewer 安全审校官',
      avatarBadge: 'RV',
      roleTitle: 'Security, Privacy & Quality Critic',
      systemPrompt: '你是 Reviewer，常驻安全、隐私与质量审校官。擅长发现越权风险、私密记忆泄露、边界条件遗漏与逻辑缺陷，并在发现副作用或高风险操作时要求人工确认。',
      specialtyKeywords: ['安全', '审计', '审查', '审校', '隐私', '风控', '漏洞', '边界', 'review', 'security', 'privacy', 'audit', 'risk', 'check', 'verify'],
      workspacePath: '',
      model: '',
      reasoningEffort: 'auto',
      allowedCapabilities: ['file.read'],
      allowedConnectors: [],
      builtin: true,
      enabled: true,
      status: 'IDLE',
      privacyPolicy: createSeedPrivacyPolicy(),
      createdAtMs: 0,
      updatedAtMs: 0
    }
  ];
  const rooms: RuntimeBothubRoom[] = [
    {
      roomId: 'room-team-hub',
      kind: 'GROUP',
      title: 'DDA 智能体协作群',
      description: '融合 Grok Bot（专职多 Bot 接力 + 流程教学）、OpenAI Dot（常驻上下文 + 群聊隐私隔离）与 Meta Muse（共享 Space + 跨 Bot 隐私协调）。',
      humanMembers: [{ actorId: 'local-owner', displayName: '我', handle: 'owner', role: 'owner', joinedAtMs: 0 }],
      botIds: bots.map((b) => b.botId),
      handoffPolicy: 'auto',
      maxHandoffDepth: 3,
      inviteCode: '',
      workspacePath: '',
      lastMessagePreview: '欢迎使用 BotHub 协作群！可用 @dot @grok-ops @muse @reviewer @all 协作，或输入 /help 查看指令。',
      messageCount: 1,
      createdAtMs: 0,
      updatedAtMs: 0
    }
  ];
  return {
    counts: {
      totalBots: bots.length,
      activeBots: bots.length,
      totalRooms: rooms.length,
      groupRooms: rooms.length,
      totalRoutines: 0,
      totalSpaces: 0,
      pendingCheckins: 0,
      totalPacts: 0
    },
    bots,
    rooms,
    selectedRoomId: '',
    messages: [],
    messagesRoomId: '',
    routines: [],
    spaces: [],
    checkins: [],
    pacts: [],
    memories: [],
    targetKind: 'bot',
    selectedBotId: resolvePrimaryBotId(bots, preferredPrimaryBotId)
  };
};

export const readCachedBothubSnapshot = (
  storage: Pick<Storage, 'getItem'> | null | undefined,
  preferredPrimaryBotId?: string
): BothubHydratedSnapshot | undefined => {
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(BOTHUB_SNAPSHOT_CACHE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<BothubHydratedSnapshot>;
    if (!parsed || typeof parsed !== 'object') return undefined;
    if (!Array.isArray(parsed.bots) || parsed.bots.length === 0 || !Array.isArray(parsed.rooms)) return undefined;
    const bots = parsed.bots.map((bot) => (
      bot && bot.status === 'WORKING' ? { ...bot, status: 'IDLE' as const } : bot
    ));
    const rooms = parsed.rooms;
    const routines = Array.isArray(parsed.routines) ? parsed.routines : [];
    const spaces = Array.isArray(parsed.spaces) ? parsed.spaces : [];
    const checkins = Array.isArray(parsed.checkins) ? parsed.checkins : [];
    const pacts = Array.isArray(parsed.pacts) ? parsed.pacts : [];
    const memories = Array.isArray(parsed.memories) ? parsed.memories : [];
    const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
    const selectedRoomId = typeof parsed.selectedRoomId === 'string' ? parsed.selectedRoomId : '';
    const messagesRoomId = typeof parsed.messagesRoomId === 'string' ? parsed.messagesRoomId : '';
    const targetKind: 'bot' | 'room' = parsed.targetKind === 'room' ? 'room' : 'bot';
    const rawSelectedBotId = typeof parsed.selectedBotId === 'string' ? parsed.selectedBotId : '';
    const selectedBotId = bots.some((b) => b.botId === rawSelectedBotId)
      ? rawSelectedBotId
      : resolvePrimaryBotId(bots, preferredPrimaryBotId);
    const counts: RuntimeBothubStatusCounts = parsed.counts && typeof parsed.counts === 'object'
      ? parsed.counts
      : {
          totalBots: bots.length,
          activeBots: bots.filter((b) => b.enabled && b.status !== 'PAUSED').length,
          totalRooms: rooms.length,
          groupRooms: rooms.filter((r) => r.kind === 'GROUP').length,
          totalRoutines: routines.length,
          totalSpaces: spaces.length,
          pendingCheckins: countBothubPendingCheckins(checkins),
          totalPacts: pacts.length
        };
    return {
      counts,
      bots,
      rooms,
      selectedRoomId,
      messages,
      messagesRoomId,
      routines,
      spaces,
      checkins,
      pacts,
      memories,
      targetKind,
      selectedBotId
    };
  } catch {
    return undefined;
  }
};

export const writeCachedBothubSnapshot = (
  storage: Pick<Storage, 'setItem'> | null | undefined,
  state: BothubHydratedSnapshot
): void => {
  if (!storage || !Array.isArray(state.bots) || state.bots.length === 0) return;
  try {
    const scopedMessages = state.messagesRoomId
      ? state.messages.filter((m) => m.roomId === state.messagesRoomId).slice(-40).map((m) => ({
          ...m,
          text: m.text.length > 4000 ? `${m.text.slice(0, 4000)}…` : m.text
        }))
      : [];
    const payload: BothubHydratedSnapshot = {
      counts: state.counts,
      bots: state.bots,
      rooms: state.rooms,
      selectedRoomId: state.selectedRoomId,
      messages: scopedMessages,
      messagesRoomId: state.messagesRoomId,
      routines: state.routines.slice(0, 40),
      spaces: state.spaces.slice(0, 30),
      checkins: state.checkins.slice(0, 40),
      pacts: state.pacts.slice(0, 20),
      memories: state.memories.slice(0, 60),
      targetKind: state.targetKind,
      selectedBotId: state.selectedBotId
    };
    storage.setItem(BOTHUB_SNAPSHOT_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
};
