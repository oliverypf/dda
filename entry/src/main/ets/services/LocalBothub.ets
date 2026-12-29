// Local HarmonyOS persistence & orchestration store for DDA BotHub
// (Grok Bot specialized bots + multi-bot handoffs + Teach-a-Task routines,
// OpenAI Dot persistent context + multi-human/bot group privacy isolation,
// Meta Muse shareable Spaces & privacy-scoped coordination pacts).
//
// Strict ArkTS-compatible: no any/unknown, no destructuring, no spread, no Object.assign.

import { common } from '@kit.AbilityKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import {
  BOTHUB_SCHEMA_VERSION,
  BotApprovalCheckinRecord,
  BotCheckinKind,
  BotCoordinationPactRecord,
  BotCoordinationPactTurn,
  BotHandoffPolicy,
  BotMemoryNoteRecord,
  BotMemoryScope,
  BotProfileRecord,
  BotRoomHumanMember,
  BotRoomKind,
  BotRoomMessageRecord,
  BotRoomRecord,
  BotRoutineRecord,
  BotRoutineStep,
  BotSpaceArtifactRecord,
  BotSpaceChecklistItem,
  BotSpaceKind,
  buildBothubHelpText,
  createBuiltinBotProfiles,
  createDefaultBotPrivacyPolicy,
  DEFAULT_MAX_HANDOFF_DEPTH,
  evaluateBotHandoffGuard,
  extractMessageMentions,
  filterBotMemoryForContext,
  MAX_BOTS_PER_ROOM,
  MAX_CUSTOM_BOTS,
  MAX_HANDOFF_DEPTH_LIMIT,
  normalizeBotHandle,
  parseBothubSlashCommand,
  parseBotTurnDirectives,
  parseTeachDemonstrationSteps,
  redactBotOutboundText,
  selectGroupRespondingBots
} from '@dda/workbench-shared';
import { resolveDataRoot } from './LocalDataRoot';
import { publishText } from './LocalFileIO';

const DEFAULT_ROOM_ID: string = 'room-team-hub';

export interface BothubStoreState {
  schemaVersion: string;
  bots: BotProfileRecord[];
  memories: BotMemoryNoteRecord[];
  routines: BotRoutineRecord[];
  rooms: BotRoomRecord[];
  messages: BotRoomMessageRecord[];
  spaces: BotSpaceArtifactRecord[];
  checkins: BotApprovalCheckinRecord[];
  pacts: BotCoordinationPactRecord[];
}

export interface BothubCreateRoomInput {
  kind?: BotRoomKind;
  title: string;
  description?: string;
  botIds: string[];
  handoffPolicy?: BotHandoffPolicy;
  maxHandoffDepth?: number;
}

export interface BothubUpsertBotInput {
  handle: string;
  name: string;
  roleTitle?: string;
  systemPrompt?: string;
  specialtyKeywords?: string[];
}

export interface BothubMemoryInput {
  botId: string;
  scope: BotMemoryScope;
  fieldTag?: string;
  content: string;
  sourceRoomId?: string;
}

export interface BothubSendResult {
  ok: boolean;
  route: string;
  userMessage: BotRoomMessageRecord;
  generatedMessages: BotRoomMessageRecord[];
  generatedCheckins: BotApprovalCheckinRecord[];
  updatedSpaces: BotSpaceArtifactRecord[];
  visibleMemoriesCount: number;
  visibleMemoriesSnapshot: string[];
}

function shortId(prefix: string): string {
  return prefix + '-' + util.generateRandomUUID().replace(/-/g, '').slice(0, 8);
}

function createSeededState(nowMs: number): BothubStoreState {
  const ts = nowMs > 0 ? nowMs : Date.now();
  const bots = createBuiltinBotProfiles(ts);
  const botIds: string[] = [];
  for (let i = 0; i < bots.length; i += 1) {
    botIds.push(bots[i].botId);
  }
  const owner: BotRoomHumanMember = {
    actorId: 'local-owner',
    displayName: '我',
    handle: 'owner',
    role: 'owner',
    joinedAtMs: ts
  };
  const welcomeRoom: BotRoomRecord = {
    roomId: DEFAULT_ROOM_ID,
    kind: 'GROUP',
    title: 'DDA 智能体协作群',
    description: '鸿蒙端常驻多智能体协作空间：支持 @dot / @grok-ops / @muse / @reviewer 群聊协作与私密记忆隔离。',
    humanMembers: [owner],
    botIds: botIds,
    handoffPolicy: 'auto',
    maxHandoffDepth: DEFAULT_MAX_HANDOFF_DEPTH,
    inviteCode: 'INV-' + shortId('r').slice(2, 8).toUpperCase(),
    workspacePath: '',
    externalBindings: [],
    lastMessagePreview: '欢迎使用 BotHub 多智能体协作群！',
    messageCount: 1,
    createdAtMs: ts,
    updatedAtMs: ts
  };
  const welcomeMsg: BotRoomMessageRecord = {
    messageId: 'msg-welcome-hub',
    roomId: DEFAULT_ROOM_ID,
    senderKind: 'SYSTEM',
    senderId: 'system',
    senderName: 'BotHub 系统',
    senderHandle: 'system',
    text: '欢迎来到 DDA 智能体协作群！已开启群聊私密记忆隔离与副作用人工确认护栏。',
    mentions: [],
    replyToMessageId: '',
    handoffFromBotId: '',
    handoffDepth: 0,
    routineId: '',
    spaceArtifactId: 'space-welcome-board',
    checkinId: '',
    redacted: false,
    externalChannel: '',
    createdAtMs: ts
  };
  const welcomeSpace: BotSpaceArtifactRecord = {
    spaceId: 'space-welcome-board',
    roomId: DEFAULT_ROOM_ID,
    title: '团队协作任务看板',
    kind: 'PLAN_CHECKLIST',
    content: '所有成员与常驻 Bot 共同维护的共享协作空间。',
    items: [
      { itemId: 'item-1', text: '在群内 @dot 拆解任务计划', done: false, ownerHandle: 'dot' },
      { itemId: 'item-2', text: '使用 /teach 教 @grok-ops 流程', done: false, ownerHandle: 'grok-ops' }
    ],
    shareToken: 'spc_' + shortId('s').slice(2, 10),
    version: 1,
    updatedBy: 'muse',
    createdAtMs: ts,
    updatedAtMs: ts
  };
  return {
    schemaVersion: BOTHUB_SCHEMA_VERSION,
    bots: bots,
    memories: [],
    routines: [],
    rooms: [welcomeRoom],
    messages: [welcomeMsg],
    spaces: [welcomeSpace],
    checkins: [],
    pacts: []
  };
}

export class LocalBothubStore {
  private readonly dirPath: string;
  private readonly filePath: string;
  private state: BothubStoreState;
  private loaded: boolean = false;

  constructor(context: common.Context) {
    this.dirPath = resolveDataRoot(context);
    this.filePath = this.dirPath + '/bothub-state.json';
    this.state = createSeededState(Date.now());
  }

  async load(): Promise<BothubStoreState> {
    if (this.loaded) {
      return this.state;
    }
    try {
      const raw = await fs.readText(this.filePath);
      const parsed = JSON.parse(raw) as BothubStoreState;
      if (parsed && Array.isArray(parsed.bots) && parsed.bots.length > 0 && Array.isArray(parsed.rooms)) {
        this.state = parsed;
      } else {
        this.state = createSeededState(Date.now());
        await this.save();
      }
    } catch (err) {
      const berr = err as BusinessError;
      if (berr.code === 13900002) {
        this.state = createSeededState(Date.now());
        await this.save();
      } else {
        this.state = createSeededState(Date.now());
      }
    }
    this.loaded = true;
    return this.state;
  }

  private async save(): Promise<void> {
    await publishText(this.dirPath, this.filePath, JSON.stringify(this.state, null, 2), true);
  }

  private findBot(botIdOrHandle: string): BotProfileRecord | null {
    const norm = normalizeBotHandle(botIdOrHandle);
    for (let i = 0; i < this.state.bots.length; i += 1) {
      const b = this.state.bots[i];
      if (b.botId === botIdOrHandle || (norm && b.handle.toLowerCase() === norm)) {
        return b;
      }
    }
    return null;
  }

  private findRoom(roomId: string): BotRoomRecord | null {
    for (let i = 0; i < this.state.rooms.length; i += 1) {
      if (this.state.rooms[i].roomId === roomId) {
        return this.state.rooms[i];
      }
    }
    return null;
  }

  private findRoutine(routineId: string): BotRoutineRecord | null {
    for (let i = 0; i < this.state.routines.length; i += 1) {
      if (this.state.routines[i].routineId === routineId) {
        return this.state.routines[i];
      }
    }
    return null;
  }

  private memoriesForBot(botId: string): BotMemoryNoteRecord[] {
    const list: BotMemoryNoteRecord[] = [];
    for (let i = 0; i < this.state.memories.length; i += 1) {
      if (this.state.memories[i].botId === botId) {
        list.push(this.state.memories[i]);
      }
    }
    return list;
  }

  async upsertBot(input: BothubUpsertBotInput, nowMs: number = Date.now()): Promise<BotProfileRecord> {
    await this.load();
    const handle = normalizeBotHandle(input.handle);
    if (!handle) {
      throw new Error('BOT_HANDLE_INVALID');
    }
    let customCount = 0;
    for (let i = 0; i < this.state.bots.length; i += 1) {
      if (!this.state.bots[i].builtin) {
        customCount += 1;
      }
    }
    if (customCount >= MAX_CUSTOM_BOTS) {
      throw new Error('BOT_LIMIT_REACHED');
    }
    const existing = this.findBot(handle);
    if (existing) {
      existing.name = input.name.trim() || existing.name;
      existing.roleTitle = input.roleTitle ? input.roleTitle.trim() : existing.roleTitle;
      existing.systemPrompt = input.systemPrompt ? input.systemPrompt.trim() : existing.systemPrompt;
      if (input.specialtyKeywords && input.specialtyKeywords.length > 0) {
        existing.specialtyKeywords = input.specialtyKeywords.slice();
      }
      existing.updatedAtMs = nowMs;
      await this.save();
      return existing;
    }
    const bot: BotProfileRecord = {
      botId: shortId('bot'),
      handle: handle,
      name: input.name.trim() || ('@' + handle),
      avatarBadge: handle.slice(0, 2).toUpperCase(),
      roleTitle: input.roleTitle ? input.roleTitle.trim() : 'Specialized Assistant',
      systemPrompt: input.systemPrompt ? input.systemPrompt.trim() : ('你是常驻智能体 @' + handle + '。'),
      specialtyKeywords: input.specialtyKeywords && input.specialtyKeywords.length > 0 ? input.specialtyKeywords.slice() : [handle],
      workspacePath: '',
      model: '',
      reasoningEffort: 'auto',
      allowedCapabilities: ['file.read'],
      allowedConnectors: [],
      builtin: false,
      enabled: true,
      status: 'IDLE',
      privacyPolicy: createDefaultBotPrivacyPolicy(),
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    this.state.bots.push(bot);
    await this.save();
    return bot;
  }

  async addMemoryNote(input: BothubMemoryInput, nowMs: number = Date.now()): Promise<BotMemoryNoteRecord> {
    await this.load();
    const note: BotMemoryNoteRecord = {
      memoryId: shortId('bmem'),
      botId: input.botId,
      scope: input.scope,
      fieldTag: input.fieldTag ? input.fieldTag.trim().toLowerCase() : (input.scope === 'PRIVATE_1ON1' ? 'private_note' : 'public_summary'),
      content: input.content.trim(),
      sourceRoomId: input.sourceRoomId ? input.sourceRoomId : '',
      createdBy: 'local-owner',
      createdAtMs: nowMs
    };
    this.state.memories.unshift(note);
    await this.save();
    return note;
  }

  async createRoom(input: BothubCreateRoomInput, nowMs: number = Date.now()): Promise<BotRoomRecord> {
    await this.load();
    const kind: BotRoomKind = input.kind === 'DIRECT' ? 'DIRECT' : 'GROUP';
    const resolved: string[] = [];
    for (let i = 0; i < input.botIds.length; i += 1) {
      const bot = this.findBot(input.botIds[i]);
      if (bot && resolved.indexOf(bot.botId) < 0) {
        resolved.push(bot.botId);
      }
      if (resolved.length >= MAX_BOTS_PER_ROOM) {
        break;
      }
    }
    if (resolved.length === 0) {
      throw new Error('ROOM_BOTS_REQUIRED');
    }
    const maxDepth = input.maxHandoffDepth && input.maxHandoffDepth > 0
      ? Math.min(MAX_HANDOFF_DEPTH_LIMIT, input.maxHandoffDepth)
      : DEFAULT_MAX_HANDOFF_DEPTH;
    const room: BotRoomRecord = {
      roomId: shortId('room'),
      kind: kind,
      title: input.title.trim() || (kind === 'DIRECT' ? '常驻 Bot 私聊' : '新建协作群聊'),
      description: input.description ? input.description.trim() : '',
      humanMembers: [{
        actorId: 'local-owner',
        displayName: '我',
        handle: 'owner',
        role: 'owner',
        joinedAtMs: nowMs
      }],
      botIds: kind === 'DIRECT' ? [resolved[0]] : resolved,
      handoffPolicy: input.handoffPolicy ? input.handoffPolicy : 'auto',
      maxHandoffDepth: maxDepth,
      inviteCode: 'INV-' + shortId('i').slice(2, 8).toUpperCase(),
      workspacePath: '',
      externalBindings: [],
      lastMessagePreview: '',
      messageCount: 0,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    this.state.rooms.unshift(room);
    await this.save();
    return room;
  }

  async inviteMember(roomId: string, displayName: string, nowMs: number = Date.now()): Promise<BotRoomHumanMember> {
    await this.load();
    const room = this.findRoom(roomId);
    if (!room) {
      throw new Error('ROOM_NOT_FOUND');
    }
    const clean = displayName.trim();
    const member: BotRoomHumanMember = {
      actorId: shortId('human'),
      displayName: clean,
      handle: normalizeBotHandle(clean) || shortId('u'),
      role: 'member',
      joinedAtMs: nowMs
    };
    room.humanMembers.push(member);
    room.updatedAtMs = nowMs;
    await this.save();
    return member;
  }

  async upsertSpace(roomId: string, title: string, kind: BotSpaceKind, content: string, updatedBy: string, nowMs: number = Date.now()): Promise<BotSpaceArtifactRecord> {
    await this.load();
    let existing: BotSpaceArtifactRecord | null = null;
    for (let i = 0; i < this.state.spaces.length; i += 1) {
      const sp = this.state.spaces[i];
      if (sp.roomId === roomId && sp.title === title) {
        existing = sp;
        break;
      }
    }
    if (existing) {
      existing.kind = kind;
      existing.content = content;
      existing.version += 1;
      existing.updatedBy = updatedBy;
      existing.updatedAtMs = nowMs;
      await this.save();
      return existing;
    }
    const lines = content.split(/\r?\n/);
    const items: BotSpaceChecklistItem[] = [];
    if (kind === 'PLAN_CHECKLIST') {
      for (let i = 0; i < lines.length; i += 1) {
        const cleaned = lines[i].replace(/^[-*•]\s*/, '').trim();
        if (cleaned) {
          items.push({ itemId: 'it-' + String(i + 1), text: cleaned, done: false, ownerHandle: updatedBy });
        }
      }
    }
    const space: BotSpaceArtifactRecord = {
      spaceId: shortId('space'),
      roomId: roomId,
      title: title,
      kind: kind,
      content: content,
      items: items,
      shareToken: 'spc_' + shortId('t').slice(2, 10),
      version: 1,
      updatedBy: updatedBy,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    this.state.spaces.unshift(space);
    await this.save();
    return space;
  }

  async teachRoutine(botIdOrHandle: string, title: string, demonstrationText: string, nowMs: number = Date.now()): Promise<BotRoutineRecord> {
    await this.load();
    const bot = this.findBot(botIdOrHandle);
    if (!bot) {
      throw new Error('BOT_NOT_FOUND');
    }
    const steps: BotRoutineStep[] = parseTeachDemonstrationSteps(demonstrationText);
    if (steps.length === 0) {
      throw new Error('ROUTINE_STEPS_REQUIRED');
    }
    const routine: BotRoutineRecord = {
      routineId: shortId('rtn'),
      botId: bot.botId,
      title: title.trim() || steps[0].title,
      description: '',
      demonstrationText: demonstrationText,
      triggerPhrases: [],
      steps: steps,
      enabled: true,
      runCount: 0,
      lastRunAtMs: 0,
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    this.state.routines.unshift(routine);
    await this.save();
    return routine;
  }

  private pushMessage(room: BotRoomRecord, msg: BotRoomMessageRecord): void {
    this.state.messages.push(msg);
    room.lastMessagePreview = msg.text.replace(/\s+/g, ' ').trim().slice(0, 120);
    room.messageCount += 1;
    room.updatedAtMs = msg.createdAtMs;
  }

  private createCheckin(roomId: string, botId: string, kind: BotCheckinKind, title: string, summary: string, pendingPayloadJson: string, requestedBy: string, nowMs: number): BotApprovalCheckinRecord {
    const chk: BotApprovalCheckinRecord = {
      checkinId: shortId('chk'),
      roomId: roomId,
      botId: botId,
      kind: kind,
      status: 'PENDING',
      title: title,
      summary: summary,
      pendingPayloadJson: pendingPayloadJson,
      requestedBy: requestedBy,
      reviewedBy: '',
      reviewNote: '',
      createdAtMs: nowMs,
      updatedAtMs: nowMs
    };
    this.state.checkins.unshift(chk);
    return chk;
  }

  async runRoutine(roomId: string, routineId: string, nowMs: number = Date.now()): Promise<BotApprovalCheckinRecord | null> {
    await this.load();
    const room = this.findRoom(roomId);
    const routine = this.findRoutine(routineId);
    if (!room || !routine) {
      throw new Error('ROUTINE_OR_ROOM_NOT_FOUND');
    }
    const bot = this.findBot(routine.botId);
    if (!bot) {
      throw new Error('BOT_NOT_FOUND');
    }
    return this.executeRoutineFrom(room, bot, routine, 0, [], nowMs);
  }

  private async executeRoutineFrom(room: BotRoomRecord, bot: BotProfileRecord, routine: BotRoutineRecord, startIdx: number, logs: string[], nowMs: number): Promise<BotApprovalCheckinRecord | null> {
    for (let i = startIdx; i < routine.steps.length; i += 1) {
      const step = routine.steps[i];
      if (step.requiresApproval && bot.privacyPolicy.requireApprovalForSideEffects) {
        const marker = '[APPROVED:' + String(i) + ']';
        let alreadyApproved = false;
        for (let k = 0; k < logs.length; k += 1) {
          if (logs[k].indexOf(marker) >= 0) {
            alreadyApproved = true;
            break;
          }
        }
        if (!alreadyApproved) {
          const payload = JSON.stringify({ routineId: routine.routineId, stepIndex: i, logs: logs });
          const chk = this.createCheckin(room.roomId, bot.botId, 'ROUTINE_SIDE_EFFECT', '确认步骤：' + step.title, step.instruction, payload, bot.handle, nowMs);
          bot.status = 'WAITING_APPROVAL';
          this.pushMessage(room, {
            messageId: shortId('msg'), roomId: room.roomId, senderKind: 'BOT', senderId: bot.botId,
            senderName: bot.name, senderHandle: bot.handle,
            text: '流程「' + routine.title + '」暂停等待人工确认：' + step.title + '（/approve ' + chk.checkinId + '）',
            mentions: [], replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0,
            routineId: routine.routineId, spaceArtifactId: '', checkinId: chk.checkinId,
            redacted: false, externalChannel: '', createdAtMs: nowMs
          });
          await this.save();
          return chk;
        }
      }
      if (step.kind === 'UPDATE_SPACE') {
        await this.upsertSpace(room.roomId, routine.title + ' · 空间记录', 'SHARED_NOTES', step.instruction, bot.handle, nowMs);
      }
      logs.push('步骤 ' + String(i + 1) + '：已完成 ' + step.title);
    }
    routine.runCount += 1;
    routine.lastRunAtMs = nowMs;
    bot.status = 'IDLE';
    this.pushMessage(room, {
      messageId: shortId('msg'), roomId: room.roomId, senderKind: 'BOT', senderId: bot.botId,
      senderName: bot.name, senderHandle: bot.handle,
      text: '流程「' + routine.title + '」已完成全部 ' + String(routine.steps.length) + ' 步。',
      mentions: [], replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0,
      routineId: routine.routineId, spaceArtifactId: '', checkinId: '',
      redacted: false, externalChannel: '', createdAtMs: nowMs
    });
    await this.save();
    return null;
  }

  async resolveCheckin(checkinId: string, approved: boolean, note: string = '', nowMs: number = Date.now()): Promise<BotApprovalCheckinRecord> {
    await this.load();
    let target: BotApprovalCheckinRecord | null = null;
    for (let i = 0; i < this.state.checkins.length; i += 1) {
      if (this.state.checkins[i].checkinId === checkinId) {
        target = this.state.checkins[i];
        break;
      }
    }
    if (!target) {
      throw new Error('CHECKIN_NOT_FOUND');
    }
    target.status = approved ? 'APPROVED' : 'REJECTED';
    target.reviewedBy = 'local-owner';
    target.reviewNote = note;
    target.updatedAtMs = nowMs;
    const bot = this.findBot(target.botId);
    if (bot) {
      bot.status = 'IDLE';
    }
    const room = this.findRoom(target.roomId);
    if (approved && target.kind === 'ROUTINE_SIDE_EFFECT' && room && bot) {
      let routineId = '';
      let stepIndex = 0;
      let logs: string[] = [];
      try {
        const parsed = JSON.parse(target.pendingPayloadJson) as Record<string, Object>;
        routineId = String(parsed['routineId'] ?? '');
        stepIndex = Number(parsed['stepIndex'] ?? 0);
        const rawLogs = parsed['logs'];
        if (Array.isArray(rawLogs)) {
          logs = (rawLogs as string[]).slice();
        }
      } catch (_) {}
      const routine = this.findRoutine(routineId);
      if (routine) {
        logs.push('[APPROVED:' + String(stepIndex) + '] 人工已确认');
        await this.executeRoutineFrom(room, bot, routine, stepIndex, logs, nowMs);
        return target;
      }
    }
    if (room) {
      this.pushMessage(room, {
        messageId: shortId('msg'), roomId: room.roomId, senderKind: 'SYSTEM', senderId: 'approval',
        senderName: '人工确认', senderHandle: 'approval',
        text: (approved ? '已批准 ' : '已拒绝 ') + target.title + (note ? ('：' + note) : ''),
        mentions: [], replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0,
        routineId: '', spaceArtifactId: '', checkinId: target.checkinId,
        redacted: false, externalChannel: '', createdAtMs: nowMs
      });
    }
    await this.save();
    return target;
  }

  async runCoordinationPact(roomId: string, topic: string, nowMs: number = Date.now()): Promise<BotCoordinationPactRecord> {
    await this.load();
    const room = this.findRoom(roomId);
    if (!room) {
      throw new Error('ROOM_NOT_FOUND');
    }
    const participants: BotProfileRecord[] = [];
    for (let i = 0; i < room.botIds.length; i += 1) {
      const b = this.findBot(room.botIds[i]);
      if (b && b.enabled) {
        participants.push(b);
      }
      if (participants.length >= 4) {
        break;
      }
    }
    if (participants.length < 2) {
      throw new Error('PACT_PARTICIPANTS_INSUFFICIENT');
    }
    const turns: BotCoordinationPactTurn[] = [];
    const summaryLines: string[] = ['议题「' + topic + '」隐私受控协调结论（已剔除 PRIVATE_1ON1 私密记忆）：'];
    for (let i = 0; i < participants.length; i += 1) {
      const b = participants[i];
      const allowedMemories = filterBotMemoryForContext(this.memoriesForBot(b.botId), 'GROUP', b.privacyPolicy, true);
      const memText = allowedMemories.length > 0 ? allowedMemories[0].content : '仅公开白名单约束';
      const redacted = redactBotOutboundText(memText, b.privacyPolicy.redactSecretsInHandoffs);
      turns.push({
        round: 1,
        botId: b.botId,
        handle: b.handle,
        sharedFieldsUsed: b.privacyPolicy.shareableFields.slice(),
        summary: '建议按 @' + b.handle + ' 职责对齐：' + redacted.text,
        createdAtMs: nowMs + i
      });
      summaryLines.push('- @' + b.handle + '：' + redacted.text);
    }
    const outcome = summaryLines.join('\n');
    const space = await this.upsertSpace(room.roomId, '协调纪要：' + topic.slice(0, 24), 'DECISION_LOG', outcome, 'muse', nowMs);
    const pact: BotCoordinationPactRecord = {
      pactId: shortId('pact'),
      roomId: room.roomId,
      topic: topic,
      participantBotIds: participants.map((p: BotProfileRecord) => p.botId),
      sharedFields: ['availability', 'public_summary', 'space_artifacts', 'action_items'],
      turns: turns,
      outcomeSummary: outcome,
      spaceArtifactId: space.spaceId,
      status: 'COMPLETED',
      createdAtMs: nowMs
    };
    this.state.pacts.unshift(pact);
    this.pushMessage(room, {
      messageId: shortId('msg'), roomId: room.roomId, senderKind: 'SYSTEM', senderId: 'muse-network',
      senderName: 'Muse Network 协调契约', senderHandle: 'muse-network',
      text: outcome, mentions: [], replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0,
      routineId: '', spaceArtifactId: space.spaceId, checkinId: '',
      redacted: false, externalChannel: '', createdAtMs: nowMs
    });
    await this.save();
    return pact;
  }

  async sendMessage(roomId: string, text: string, nowMs: number = Date.now(), forcedHandoffHandle: string = ''): Promise<BothubSendResult> {
    await this.load();
    const room = this.findRoom(roomId);
    if (!room) {
      throw new Error('ROOM_NOT_FOUND');
    }
    const clean = text.trim();
    const userMsg: BotRoomMessageRecord = {
      messageId: shortId('msg'), roomId: room.roomId, senderKind: 'HUMAN', senderId: 'local-owner',
      senderName: '我', senderHandle: 'owner', text: clean, mentions: extractMessageMentions(clean),
      replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0, routineId: '',
      spaceArtifactId: '', checkinId: '', redacted: false, externalChannel: '', createdAtMs: nowMs
    };
    this.pushMessage(room, userMsg);

    const slash = parseBothubSlashCommand(clean);
    if (slash.matched) {
      let sysText = buildBothubHelpText();
      if (slash.kind === 'space') {
        const spLines: string[] = [];
        for (let i = 0; i < this.state.spaces.length; i += 1) {
          if (this.state.spaces[i].roomId === room.roomId) {
            spLines.push('- ' + this.state.spaces[i].title + ' (v' + String(this.state.spaces[i].version) + ')');
          }
        }
        sysText = spLines.length > 0 ? spLines.join('\n') : '暂无共享 Space';
      } else if (slash.kind === 'approve' && slash.target) {
        await this.resolveCheckin(slash.target, true, slash.remainder, nowMs);
        sysText = '已批准 ' + slash.target;
      } else if (slash.kind === 'reject' && slash.target) {
        await this.resolveCheckin(slash.target, false, slash.remainder, nowMs);
        sysText = '已拒绝 ' + slash.target;
      }
      const sysMsg: BotRoomMessageRecord = {
        messageId: shortId('msg'), roomId: room.roomId, senderKind: 'SYSTEM', senderId: 'bothub',
        senderName: 'BotHub 助手', senderHandle: 'system', text: sysText, mentions: [],
        replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0, routineId: '',
        spaceArtifactId: '', checkinId: '', redacted: false, externalChannel: '', createdAtMs: nowMs + 1
      };
      this.pushMessage(room, sysMsg);
      await this.save();
      return { ok: true, route: 'SLASH_COMMAND', userMessage: userMsg, generatedMessages: [sysMsg], generatedCheckins: [], updatedSpaces: [], visibleMemoriesCount: 0, visibleMemoriesSnapshot: [] };
    }

    const selection = selectGroupRespondingBots(room, this.state.bots, clean, '', false, false);
    const generated: BotRoomMessageRecord[] = [];
    const checkins: BotApprovalCheckinRecord[] = [];
    const updatedSpaces: BotSpaceArtifactRecord[] = [];
    const visibleMemoriesSnapshot: string[] = [];

    for (let i = 0; i < selection.selectedBotIds.length; i += 1) {
      const bot = this.findBot(selection.selectedBotIds[i]);
      if (!bot) {
        continue;
      }
      const visible = filterBotMemoryForContext(this.memoriesForBot(bot.botId), room.kind, bot.privacyPolicy, false);
      for (let m = 0; m < visible.length; m += 1) {
        visibleMemoriesSnapshot.push(visible[m].content);
      }
      let rawText = '收到“' + clean + '”。我是 @' + bot.handle + '（' + bot.name + '）';
      if (visible.length > 0) {
        rawText += '，参考记忆：' + visible[0].content;
      } else if (room.kind === 'GROUP') {
        rawText += '（群聊已隔离 1:1 私密记忆）';
      }
      if (forcedHandoffHandle && i === 0) {
        rawText += '\n[HANDOFF: @' + forcedHandoffHandle + ']';
      }
      const directives = parseBotTurnDirectives(rawText);
      const redacted = redactBotOutboundText(directives.cleanText, bot.privacyPolicy.redactSecretsInHandoffs);
      const botMsg: BotRoomMessageRecord = {
        messageId: shortId('msg'), roomId: room.roomId, senderKind: 'BOT', senderId: bot.botId,
        senderName: bot.name, senderHandle: bot.handle, text: redacted.text, mentions: directives.handoffHandles,
        replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0, routineId: '',
        spaceArtifactId: '', checkinId: '', redacted: redacted.redacted, externalChannel: '', createdAtMs: nowMs + 1 + i
      };
      this.pushMessage(room, botMsg);
      generated.push(botMsg);

      if (directives.handoffHandles.length > 0) {
        const roomBots: BotProfileRecord[] = [];
        for (let r = 0; r < room.botIds.length; r += 1) {
          const rb = this.findBot(room.botIds[r]);
          if (rb) {
            roomBots.push(rb);
          }
        }
        const verdict = evaluateBotHandoffGuard(room, bot.botId, directives.handoffHandles, roomBots, 0, [bot.botId]);
        if (verdict.action === 'DISPATCH_NOW' && verdict.allowedBotIds.length > 0) {
          const nextBot = this.findBot(verdict.allowedBotIds[0]);
          if (nextBot) {
            const nextMsg: BotRoomMessageRecord = {
              messageId: shortId('msg'), roomId: room.roomId, senderKind: 'BOT', senderId: nextBot.botId,
              senderName: nextBot.name, senderHandle: nextBot.handle,
              text: '接棒 @' + bot.handle + '：已继续跟进“' + clean + '”。', mentions: [],
              replyToMessageId: '', handoffFromBotId: bot.botId, handoffDepth: 1, routineId: '',
              spaceArtifactId: '', checkinId: '', redacted: false, externalChannel: '', createdAtMs: nowMs + 10 + i
            };
            this.pushMessage(room, nextMsg);
            generated.push(nextMsg);
          }
        } else if (verdict.action === 'REQUIRE_CHECKIN') {
          const chk = this.createCheckin(room.roomId, bot.botId, 'BOT_HANDOFF', '确认跨 Bot 接力', verdict.detail, '{}', bot.handle, nowMs);
          checkins.push(chk);
        }
      }
    }

    await this.save();
    return {
      ok: true,
      route: selection.reasonCode,
      userMessage: userMsg,
      generatedMessages: generated,
      generatedCheckins: checkins,
      updatedSpaces: updatedSpaces,
      visibleMemoriesCount: visibleMemoriesSnapshot.length,
      visibleMemoriesSnapshot: visibleMemoriesSnapshot
    };
  }
}
