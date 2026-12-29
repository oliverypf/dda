// Shared pure domain model and deterministic rules for DDA BotHub
// (Grok Bot persistent specialized bots & multi-bot rooms + Teach-a-Task routines,
// OpenAI Dot persistent work context & ChatGPT-style multi-human/bot group privacy,
// Meta Muse shareable Spaces & privacy-scoped bot-to-bot coordination pacts).
//
// Strict ArkTS-compatible TypeScript: no any/unknown, no destructuring, no spread, no Object.assign.

export const BOTHUB_SCHEMA_VERSION: string = '1.0';
export const MAX_BOTS_PER_ROOM: number = 6;
export const MAX_CUSTOM_BOTS: number = 32;
export const DEFAULT_MAX_HANDOFF_DEPTH: number = 3;
export const MAX_HANDOFF_DEPTH_LIMIT: number = 5;
export const BOTHUB_SELF_ECHO_MARKER: string = '<!-- dda-bothub -->';

export type BotStatus = 'IDLE' | 'WORKING' | 'WAITING_APPROVAL' | 'PAUSED';
export type BotRoomKind = 'DIRECT' | 'GROUP';
export type BotHandoffPolicy = 'auto' | 'mention_only' | 'ask_before_handoff';
export type BotMemoryScope = 'PRIVATE_1ON1' | 'SHARED_PUBLIC';
export type BotRoutineStepKind = 'OBSERVE' | 'ANALYZE' | 'UPDATE_SPACE' | 'SIDE_EFFECT';
export type BotSpaceKind = 'PLAN_CHECKLIST' | 'SHARED_NOTES' | 'DECISION_LOG' | 'SCHEDULE_BOARD';
export type BotCheckinStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type BotCheckinKind = 'ROUTINE_SIDE_EFFECT' | 'BOT_HANDOFF' | 'EXTERNAL_ACTION';
export type BotSenderKind = 'HUMAN' | 'BOT' | 'SYSTEM';

export interface BotPrivacyPolicy {
  isolatePrivateMemoryInGroups: boolean;
  redactSecretsInHandoffs: boolean;
  shareableFields: string[];
  requireApprovalForSideEffects: boolean;
}

export interface BotProfileRecord {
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
  status: BotStatus;
  privacyPolicy: BotPrivacyPolicy;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface BotMemoryNoteRecord {
  memoryId: string;
  botId: string;
  scope: BotMemoryScope;
  fieldTag: string;
  content: string;
  sourceRoomId: string;
  createdBy: string;
  createdAtMs: number;
}

export interface BotRoutineStep {
  stepIndex: number;
  title: string;
  instruction: string;
  kind: BotRoutineStepKind;
  requiresApproval: boolean;
}

export interface BotRoutineRecord {
  routineId: string;
  botId: string;
  title: string;
  description: string;
  demonstrationText: string;
  triggerPhrases: string[];
  steps: BotRoutineStep[];
  enabled: boolean;
  runCount: number;
  lastRunAtMs: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface BotRoomHumanMember {
  actorId: string;
  displayName: string;
  handle: string;
  role: string;
  joinedAtMs: number;
}

export interface BotRoomExternalBinding {
  channel: string;
  externalRoomId: string;
  requireMention: boolean;
  enabled: boolean;
}

export interface BotRoomRecord {
  roomId: string;
  kind: BotRoomKind;
  title: string;
  description: string;
  humanMembers: BotRoomHumanMember[];
  botIds: string[];
  handoffPolicy: BotHandoffPolicy;
  maxHandoffDepth: number;
  inviteCode: string;
  workspacePath: string;
  externalBindings: BotRoomExternalBinding[];
  lastMessagePreview: string;
  messageCount: number;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface BotRoomMessageRecord {
  messageId: string;
  roomId: string;
  senderKind: BotSenderKind;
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

export interface BotSpaceChecklistItem {
  itemId: string;
  text: string;
  done: boolean;
  ownerHandle: string;
}

export interface BotSpaceArtifactRecord {
  spaceId: string;
  roomId: string;
  title: string;
  kind: BotSpaceKind;
  content: string;
  items: BotSpaceChecklistItem[];
  shareToken: string;
  version: number;
  updatedBy: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface BotApprovalCheckinRecord {
  checkinId: string;
  roomId: string;
  botId: string;
  kind: BotCheckinKind;
  status: BotCheckinStatus;
  title: string;
  summary: string;
  pendingPayloadJson: string;
  requestedBy: string;
  reviewedBy: string;
  reviewNote: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface BotCoordinationPactTurn {
  round: number;
  botId: string;
  handle: string;
  sharedFieldsUsed: string[];
  summary: string;
  createdAtMs: number;
}

export interface BotCoordinationPactRecord {
  pactId: string;
  roomId: string;
  topic: string;
  participantBotIds: string[];
  sharedFields: string[];
  turns: BotCoordinationPactTurn[];
  outcomeSummary: string;
  spaceArtifactId: string;
  status: string;
  createdAtMs: number;
}

export interface BothubStatusCounts {
  totalBots: number;
  activeBots: number;
  totalRooms: number;
  groupRooms: number;
  totalRoutines: number;
  totalSpaces: number;
  pendingCheckins: number;
  totalPacts: number;
}

export interface BotSlashParseResult {
  matched: boolean;
  kind: string;
  argsText: string;
  target: string;
  remainder: string;
}

export interface GroupSpeakerSelection {
  selectedBotIds: string[];
  selectedHandles: string[];
  reasonCode: string;
  explicitMention: boolean;
  broadcastAll: boolean;
}

export interface BotHandoffGuardVerdict {
  action: 'DISPATCH_NOW' | 'REQUIRE_CHECKIN' | 'BLOCKED';
  allowedBotIds: string[];
  allowedHandles: string[];
  blockedHandles: string[];
  reasonCode: string;
  detail: string;
}

export interface BotSpaceUpdateDirective {
  title: string;
  kind: BotSpaceKind;
  content: string;
}

export interface ParsedBotTurnDirectives {
  cleanText: string;
  handoffHandles: string[];
  spaceUpdates: BotSpaceUpdateDirective[];
  actionCheckins: string[];
}

export interface BotRedactionResult {
  text: string;
  redacted: boolean;
}

const BOT_HANDLE_RE: RegExp = /^[a-z0-9][a-z0-9_-]{1,31}$/;
const MENTION_TOKEN_RE: RegExp = /(?:^|[\s(,，。!！?？:：;；/])@([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})/g;
const SIDE_EFFECT_STEP_RE: RegExp = /(?:write|patch|delete|remove|send|publish|deploy|exec|commit|push|email|notify|post|修改|写入|删除|移除|发送|发布|部署|执行|提交|推送|通知|发信)/i;
const SPACE_UPDATE_STEP_RE: RegExp = /(?:space|checklist|board|notes?|schedule|看板|清单|笔记|空间|纪要|日程)/i;
const ANALYZE_STEP_RE: RegExp = /(?:analyze|compare|review|draft|plan|summarize|分析|对比|审校|审查|草拟|规划|总结|评估)/i;

const SECRET_SK_RE: RegExp = /\bsk-[A-Za-z0-9_-]{10,}\b/g;
const SECRET_GHP_RE: RegExp = /\bghp_[A-Za-z0-9]{10,}\b/g;
const SECRET_BEARER_RE: RegExp = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const SECRET_KV_RE: RegExp = /((?:api[_-]?key|token|secret|password)\s*[=:]\s*)[^\s,;'"`]+/gi;
const SECRET_PRIVATE_RE: RegExp = /PRIVATE_SECRET:[^\n\r]*/gi;

export function normalizeBotHandle(raw: string): string {
  let clean = (raw || '').trim().toLowerCase();
  while (clean.startsWith('@')) {
    clean = clean.slice(1);
  }
  clean = clean.replace(/[^a-z0-9_-]+/g, '-');
  while (clean.startsWith('-') || clean.startsWith('_')) {
    clean = clean.slice(1);
  }
  while (clean.endsWith('-') || clean.endsWith('_')) {
    clean = clean.slice(0, clean.length - 1);
  }
  if (clean.length > 32) {
    clean = clean.slice(0, 32);
  }
  if (!BOT_HANDLE_RE.test(clean)) {
    return '';
  }
  return clean;
}

export function formatBotMention(handle: string): string {
  const norm = normalizeBotHandle(handle);
  return norm ? ('@' + norm) : '';
}

export function createDefaultBotPrivacyPolicy(): BotPrivacyPolicy {
  return {
    isolatePrivateMemoryInGroups: true,
    redactSecretsInHandoffs: true,
    shareableFields: ['availability', 'public_summary', 'space_artifacts', 'action_items'],
    requireApprovalForSideEffects: true
  };
}

export function createBuiltinBotProfiles(nowMs: number): BotProfileRecord[] {
  const ts = nowMs > 0 ? nowMs : Date.now();
  return [
    {
      botId: 'bot-dot',
      handle: 'dot',
      name: 'Dot 全栈推进官',
      avatarBadge: 'DT',
      roleTitle: 'Persistent Engineering & Workflow Agent',
      systemPrompt: '你是 Dot，常驻全栈工程与工作流推进官（融合 OpenAI Dot 理念）。负责拆解任务、跟踪代码与跨工具进展，必要时通过 [HANDOFF: @grok-ops] 或 [HANDOFF: @reviewer] 接力协作，并在群聊中严格隔离私密 1:1 记忆。',
      specialtyKeywords: ['代码', '工程', '开发', '重构', 'bug', '修复', '测试', '架构', 'api', 'code', 'fix', 'build', 'debug', 'dot', 'repo'],
      workspacePath: '',
      model: '',
      reasoningEffort: 'auto',
      allowedCapabilities: ['file.read', 'file.write', 'file.patch', 'shell.execute'],
      allowedConnectors: ['github'],
      builtin: true,
      enabled: true,
      status: 'IDLE',
      privacyPolicy: createDefaultBotPrivacyPolicy(),
      createdAtMs: ts,
      updatedAtMs: ts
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
      privacyPolicy: createDefaultBotPrivacyPolicy(),
      createdAtMs: ts,
      updatedAtMs: ts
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
      privacyPolicy: createDefaultBotPrivacyPolicy(),
      createdAtMs: ts,
      updatedAtMs: ts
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
      privacyPolicy: createDefaultBotPrivacyPolicy(),
      createdAtMs: ts,
      updatedAtMs: ts
    }
  ];
}

export function extractMessageMentions(text: string): string[] {
  const input = text || '';
  const result: string[] = [];
  const seen: string[] = [];
  MENTION_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null = MENTION_TOKEN_RE.exec(input);
  while (match !== null) {
    const raw = (match[1] || '').toLowerCase();
    if (raw && seen.indexOf(raw) < 0) {
      seen.push(raw);
      result.push(raw);
    }
    match = MENTION_TOKEN_RE.exec(input);
  }
  return result;
}

export function parseBothubSlashCommand(rawText: string): BotSlashParseResult {
  const trimmed = (rawText || '').trim();
  if (!trimmed.startsWith('/')) {
    return { matched: false, kind: '', argsText: '', target: '', remainder: trimmed };
  }
  const spaceIdx = trimmed.search(/\s/);
  const head = (spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed).toLowerCase();
  const rest = spaceIdx >= 0 ? trimmed.slice(spaceIdx).trim() : '';

  const supported: string[] = [
    '/help', '/?', '/bots', '/members', '/invite', '/add-bot', '/remove-bot',
    '/policy', '/space', '/teach', '/routine', '/pact', '/approve', '/reject'
  ];
  if (supported.indexOf(head) < 0) {
    return { matched: false, kind: '', argsText: '', target: '', remainder: trimmed };
  }
  const kind = head === '/?' ? 'help' : head.slice(1);
  const subSpace = rest.search(/\s/);
  const target = subSpace >= 0 ? rest.slice(0, subSpace).trim() : rest;
  const remainder = subSpace >= 0 ? rest.slice(subSpace).trim() : '';
  return {
    matched: true,
    kind: kind,
    argsText: rest,
    target: target,
    remainder: remainder
  };
}

export function parseTeachDemonstrationSteps(rawSpec: string): BotRoutineStep[] {
  const text = (rawSpec || '').trim();
  if (!text) {
    return [];
  }
  let rawParts: string[] = [];
  if (text.indexOf('->') >= 0) {
    rawParts = text.split('->');
  } else if (text.indexOf('→') >= 0) {
    rawParts = text.split('→');
  } else {
    rawParts = text.split(/\r?\n|;|；/);
  }
  const steps: BotRoutineStep[] = [];
  for (let i = 0; i < rawParts.length; i += 1) {
    let cleaned = rawParts[i].trim();
    cleaned = cleaned.replace(/^(?:\d+[.)、]\s*|[-*•]\s*)/, '').trim();
    if (!cleaned) {
      continue;
    }
    let explicitApproval = false;
    if (/^\[(?:审批|确认|approval|approve)\]/i.test(cleaned)) {
      explicitApproval = true;
      cleaned = cleaned.replace(/^\[(?:审批|确认|approval|approve)\]\s*/i, '').trim();
    }
    if (!cleaned) {
      continue;
    }
    let kind: BotRoutineStepKind = 'OBSERVE';
    let requiresApproval = explicitApproval;
    if (explicitApproval || SIDE_EFFECT_STEP_RE.test(cleaned)) {
      kind = 'SIDE_EFFECT';
      requiresApproval = true;
    } else if (SPACE_UPDATE_STEP_RE.test(cleaned)) {
      kind = 'UPDATE_SPACE';
    } else if (ANALYZE_STEP_RE.test(cleaned)) {
      kind = 'ANALYZE';
    }
    const shortTitle = cleaned.length > 40 ? (cleaned.slice(0, 39) + '…') : cleaned;
    steps.push({
      stepIndex: steps.length,
      title: shortTitle,
      instruction: cleaned,
      kind: kind,
      requiresApproval: requiresApproval
    });
    if (steps.length >= 12) {
      break;
    }
  }
  return steps;
}

function findEnabledRoomBots(room: BotRoomRecord, allBots: BotProfileRecord[]): BotProfileRecord[] {
  const active: BotProfileRecord[] = [];
  for (let i = 0; i < room.botIds.length; i += 1) {
    const id = room.botIds[i];
    for (let j = 0; j < allBots.length; j += 1) {
      const bot = allBots[j];
      if (bot.botId === id && bot.enabled && bot.status !== 'PAUSED') {
        active.push(bot);
        break;
      }
    }
    if (active.length >= MAX_BOTS_PER_ROOM) {
      break;
    }
  }
  return active;
}

export function selectGroupRespondingBots(
  room: BotRoomRecord,
  bots: BotProfileRecord[],
  text: string,
  replyToBotId: string,
  isExternalChannel: boolean,
  requireExternalMention: boolean
): GroupSpeakerSelection {
  const activeBots = findEnabledRoomBots(room, bots);
  if (activeBots.length === 0) {
    return {
      selectedBotIds: [],
      selectedHandles: [],
      reasonCode: 'NO_ACTIVE_BOTS',
      explicitMention: false,
      broadcastAll: false
    };
  }
  const mentions = extractMessageMentions(text);
  if (isExternalChannel && requireExternalMention && mentions.length === 0) {
    return {
      selectedBotIds: [],
      selectedHandles: [],
      reasonCode: 'EXTERNAL_MENTION_REQUIRED',
      explicitMention: false,
      broadcastAll: false
    };
  }

  for (let i = 0; i < mentions.length; i += 1) {
    if (mentions[i] === 'all' || mentions[i] === 'bots') {
      const allIds: string[] = [];
      const allHandles: string[] = [];
      for (let j = 0; j < activeBots.length; j += 1) {
        allIds.push(activeBots[j].botId);
        allHandles.push(activeBots[j].handle);
      }
      return {
        selectedBotIds: allIds,
        selectedHandles: allHandles,
        reasonCode: 'MENTION_ALL',
        explicitMention: true,
        broadcastAll: true
      };
    }
  }

  const matchedIds: string[] = [];
  const matchedHandles: string[] = [];
  for (let i = 0; i < mentions.length; i += 1) {
    const mention = mentions[i];
    for (let j = 0; j < activeBots.length; j += 1) {
      const bot = activeBots[j];
      if (bot.handle.toLowerCase() === mention && matchedIds.indexOf(bot.botId) < 0) {
        matchedIds.push(bot.botId);
        matchedHandles.push(bot.handle);
        break;
      }
    }
  }
  if (matchedIds.length > 0) {
    return {
      selectedBotIds: matchedIds,
      selectedHandles: matchedHandles,
      reasonCode: 'MENTION_MATCHED',
      explicitMention: true,
      broadcastAll: false
    };
  }

  if (replyToBotId) {
    for (let j = 0; j < activeBots.length; j += 1) {
      if (activeBots[j].botId === replyToBotId) {
        return {
          selectedBotIds: [activeBots[j].botId],
          selectedHandles: [activeBots[j].handle],
          reasonCode: 'REPLY_TO_BOT',
          explicitMention: false,
          broadcastAll: false
        };
      }
    }
  }

  if (room.kind === 'GROUP' && room.handoffPolicy === 'mention_only' && activeBots.length > 1) {
    return {
      selectedBotIds: [],
      selectedHandles: [],
      reasonCode: 'MENTION_ONLY_POLICY',
      explicitMention: false,
      broadcastAll: false
    };
  }

  const lower = (text || '').toLowerCase();
  let bestBot: BotProfileRecord = activeBots[0];
  let bestScore = -1;
  for (let j = 0; j < activeBots.length; j += 1) {
    const bot = activeBots[j];
    let score = 0;
    for (let k = 0; k < bot.specialtyKeywords.length; k += 1) {
      const kw = bot.specialtyKeywords[k].trim().toLowerCase();
      if (kw && lower.indexOf(kw) >= 0) {
        score += 1;
      }
    }
    if (lower.indexOf(bot.handle.toLowerCase()) >= 0) {
      score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestBot = bot;
    }
  }

  return {
    selectedBotIds: [bestBot.botId],
    selectedHandles: [bestBot.handle],
    reasonCode: bestScore > 0 ? 'SPECIALTY_AUTO_SELECTED' : 'DEFAULT_PRIMARY_BOT',
    explicitMention: false,
    broadcastAll: false
  };
}

function normalizeSpaceKind(raw: string): BotSpaceKind {
  const upper = (raw || '').trim().toUpperCase();
  if (upper === 'SHARED_NOTES' || upper === 'NOTES') return 'SHARED_NOTES';
  if (upper === 'DECISION_LOG' || upper === 'DECISION') return 'DECISION_LOG';
  if (upper === 'SCHEDULE_BOARD' || upper === 'SCHEDULE') return 'SCHEDULE_BOARD';
  return 'PLAN_CHECKLIST';
}

export function parseBotTurnDirectives(rawOutput: string): ParsedBotTurnDirectives {
  let working = rawOutput || '';
  const handoffHandles: string[] = [];
  const spaceUpdates: BotSpaceUpdateDirective[] = [];
  const actionCheckins: string[] = [];

  const spaceRe = /\[SPACE_UPDATE:\s*([^\]]+)\]([\s\S]*?)\[\/SPACE_UPDATE\]/gi;
  let spaceMatch: RegExpExecArray | null = spaceRe.exec(working);
  while (spaceMatch !== null) {
    const meta = spaceMatch[1] || '';
    const body = (spaceMatch[2] || '').trim();
    const titleMatch = meta.match(/title\s*=\s*([^|\]]+)/i);
    const kindMatch = meta.match(/kind\s*=\s*([^|\]]+)/i);
    const title = titleMatch ? titleMatch[1].trim() : '协作空间更新';
    const kind = normalizeSpaceKind(kindMatch ? kindMatch[1].trim() : 'PLAN_CHECKLIST');
    if (body) {
      spaceUpdates.push({ title: title, kind: kind, content: body });
    }
    spaceMatch = spaceRe.exec(working);
  }
  working = working.replace(spaceRe, '');

  const handoffRe = /\[HANDOFF:\s*@?([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})\s*\]/gi;
  let handoffMatch: RegExpExecArray | null = handoffRe.exec(working);
  while (handoffMatch !== null) {
    const norm = normalizeBotHandle(handoffMatch[1] || '');
    if (norm && handoffHandles.indexOf(norm) < 0) {
      handoffHandles.push(norm);
    }
    handoffMatch = handoffRe.exec(working);
  }
  working = working.replace(handoffRe, '');

  const checkinRe = /\[ACTION_CHECKIN:\s*([^\]]+)\]/gi;
  let checkinMatch: RegExpExecArray | null = checkinRe.exec(working);
  while (checkinMatch !== null) {
    const desc = (checkinMatch[1] || '').trim();
    if (desc) {
      actionCheckins.push(desc);
    }
    checkinMatch = checkinRe.exec(working);
  }
  working = working.replace(checkinRe, '');

  const cleanText = working.replace(/\n{3,}/g, '\n\n').trim();
  return {
    cleanText: cleanText,
    handoffHandles: handoffHandles,
    spaceUpdates: spaceUpdates,
    actionCheckins: actionCheckins
  };
}

export function evaluateBotHandoffGuard(
  room: BotRoomRecord,
  fromBotId: string,
  targetHandles: string[],
  roomBots: BotProfileRecord[],
  currentDepth: number,
  visitedBotIds: string[]
): BotHandoffGuardVerdict {
  if (targetHandles.length === 0) {
    return {
      action: 'BLOCKED',
      allowedBotIds: [],
      allowedHandles: [],
      blockedHandles: [],
      reasonCode: 'NO_HANDOFF_TARGETS',
      detail: '未指定接力目标 Bot'
    };
  }
  const maxDepth = room.maxHandoffDepth > 0
    ? Math.min(MAX_HANDOFF_DEPTH_LIMIT, room.maxHandoffDepth)
    : DEFAULT_MAX_HANDOFF_DEPTH;
  if (currentDepth >= maxDepth) {
    return {
      action: 'BLOCKED',
      allowedBotIds: [],
      allowedHandles: [],
      blockedHandles: targetHandles.slice(),
      reasonCode: 'MAX_HANDOFF_DEPTH_REACHED',
      detail: '已达到群聊最大跨 Bot 接力深度（' + String(maxDepth) + '），已阻止潜在死循环。'
    };
  }

  const allowedIds: string[] = [];
  const allowedHandles: string[] = [];
  const blockedHandles: string[] = [];
  for (let i = 0; i < targetHandles.length; i += 1) {
    const norm = normalizeBotHandle(targetHandles[i]);
    let found: BotProfileRecord | null = null;
    for (let j = 0; j < roomBots.length; j += 1) {
      const candidate = roomBots[j];
      if (candidate.handle.toLowerCase() === norm && candidate.enabled && candidate.status !== 'PAUSED') {
        found = candidate;
        break;
      }
    }
    if (!found || found.botId === fromBotId || visitedBotIds.indexOf(found.botId) >= 0) {
      if (norm) {
        blockedHandles.push(norm);
      }
      continue;
    }
    if (allowedIds.indexOf(found.botId) < 0) {
      allowedIds.push(found.botId);
      allowedHandles.push(found.handle);
    }
  }

  if (allowedIds.length === 0) {
    return {
      action: 'BLOCKED',
      allowedBotIds: [],
      allowedHandles: [],
      blockedHandles: blockedHandles,
      reasonCode: 'HANDOFF_TARGET_UNAVAILABLE_OR_LOOP',
      detail: '接力目标不在当前房间、已停用，或已在本次接力链中发言。'
    };
  }

  if (room.handoffPolicy === 'mention_only') {
    return {
      action: 'BLOCKED',
      allowedBotIds: [],
      allowedHandles: [],
      blockedHandles: allowedHandles.concat(blockedHandles),
      reasonCode: 'MENTION_ONLY_BLOCKS_HANDOFF',
      detail: '当前群聊策略为“仅点名响应（mention_only）”，已拦截自动跨 Bot 接力。'
    };
  }

  if (room.handoffPolicy === 'ask_before_handoff') {
    return {
      action: 'REQUIRE_CHECKIN',
      allowedBotIds: allowedIds,
      allowedHandles: allowedHandles,
      blockedHandles: blockedHandles,
      reasonCode: 'ASK_BEFORE_HANDOFF_POLICY',
      detail: '当前群聊策略要求跨 Bot 接力前先由人类确认（ask_before_handoff）。'
    };
  }

  return {
    action: 'DISPATCH_NOW',
    allowedBotIds: allowedIds,
    allowedHandles: allowedHandles,
    blockedHandles: blockedHandles,
    reasonCode: 'AUTO_HANDOFF_ALLOWED',
    detail: '允许自动接力给 @' + allowedHandles.join(', @')
  };
}

export function filterBotMemoryForContext(
  memories: BotMemoryNoteRecord[],
  roomKind: BotRoomKind,
  privacy: BotPrivacyPolicy,
  forPact: boolean
): BotMemoryNoteRecord[] {
  const isolate = forPact || (roomKind === 'GROUP' && privacy.isolatePrivateMemoryInGroups);
  const result: BotMemoryNoteRecord[] = [];
  for (let i = 0; i < memories.length; i += 1) {
    const note = memories[i];
    if (isolate && note.scope === 'PRIVATE_1ON1') {
      continue;
    }
    if (forPact) {
      const tag = (note.fieldTag || '').trim().toLowerCase();
      let allowed = false;
      for (let j = 0; j < privacy.shareableFields.length; j += 1) {
        if (privacy.shareableFields[j].trim().toLowerCase() === tag) {
          allowed = true;
          break;
        }
      }
      if (!allowed) {
        continue;
      }
    }
    result.push(note);
  }
  return result;
}

export function redactBotOutboundText(text: string, redactEnabled: boolean): BotRedactionResult {
  const input = text || '';
  if (!redactEnabled) {
    return { text: input, redacted: false };
  }
  let output = input;
  output = output.replace(SECRET_SK_RE, '[REDACTED_KEY]');
  output = output.replace(SECRET_GHP_RE, '[REDACTED_GH_TOKEN]');
  output = output.replace(SECRET_BEARER_RE, 'Bearer [REDACTED]');
  output = output.replace(SECRET_KV_RE, '$1[REDACTED]');
  output = output.replace(SECRET_PRIVATE_RE, 'PRIVATE_SECRET:[REDACTED]');
  return {
    text: output,
    redacted: output !== input
  };
}

export function isBothubSelfEcho(text: string): boolean {
  return (text || '').indexOf(BOTHUB_SELF_ECHO_MARKER) >= 0;
}

export function bothubHandoffPolicyLabel(policy: string): string {
  if (policy === 'mention_only') return '仅点名响应';
  if (policy === 'ask_before_handoff') return '接力前询问人类';
  return '自动跨 Bot 接力';
}

export function bothubSpaceKindLabel(kind: string): string {
  if (kind === 'SHARED_NOTES') return '共享笔记';
  if (kind === 'DECISION_LOG') return '决策纪要';
  if (kind === 'SCHEDULE_BOARD') return '日程协调';
  return '任务清单';
}

export function bothubBotStatusLabel(status: string): string {
  if (status === 'WORKING') return '执行中';
  if (status === 'WAITING_APPROVAL') return '待人工确认';
  if (status === 'PAUSED') return '已暂停';
  return '常驻待命';
}

export function buildBothubHelpText(): string {
  return [
    'BotHub 群聊与常驻智能体快捷指令（零 Token）：',
    '- @handle <内容>：点名指定 Bot 回答（如 @dot、@grok-ops、@muse、@reviewer）',
    '- @all <内容>：群呼房间内全部启用 Bot 依次响应',
    '- /bots：查看当前房间挂载的常驻 Bot 列表',
    '- /members：查看群聊人类协作者列表',
    '- /invite [显示名]：生成邀请码或邀请人类协作者加入群聊',
    '- /add-bot @handle | /remove-bot @handle：在群聊中挂载或移除 Bot（最多 6 个）',
    '- /policy auto|mention_only|ask_before_handoff [深度]：调整防失控接力策略',
    '- /space：查看当前群聊共享 Space 看板摘要',
    '- /teach 标题 | 步骤1 -> 步骤2 -> [审批] 发送通知：为 Bot 沉淀可复用流程（Routine）',
    '- /routine <routineId>：运行已教学的可复用流程',
    '- /pact <议题>：发起 Muse Network 隐私受控的跨 Bot 协调契约',
    '- /approve <checkinId> | /reject <checkinId> [原因]：确认或拒绝待审批副作用动作',
    '- /help：显示本说明'
  ].join('\n');
}
