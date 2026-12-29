import { describe, expect, it } from 'vitest';
// Vitest stubs CSS imports to ''; read the stylesheet from disk (no @types/node in this tsconfig).
// @ts-ignore node builtin available under vitest
import { readFileSync } from 'node:fs';
import {
  BOTHUB_SNAPSHOT_CACHE_KEY,
  appendBotMention,
  bothubHandoffPolicyLabel,
  countBothubPendingCheckins,
  createSeedBothubSnapshot,
  deriveBotHandleSuggestion,
  findDirectRoomForBot,
  listGroupRooms,
  readCachedBothubSnapshot,
  resolveBotAvatarTone,
  resolvePrimaryBotId,
  sortBotsForRoster,
  writeCachedBothubSnapshot
} from '../domain/bothub';
import { renderBothubPage } from './bothub-panel';
import { desktopBridge } from '../services/desktopBridge';
import type { RuntimeBothubBot, RuntimeBothubRoom } from '../domain/models';

const stylesSource: string = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

const makeBot = (overrides: Partial<RuntimeBothubBot> = {}): RuntimeBothubBot => ({
  botId: 'bot-dot',
  handle: 'dot',
  name: 'Dot 全栈推进官',
  avatarBadge: 'DT',
  roleTitle: 'Engineering Bot',
  systemPrompt: '负责工程拆解与推进',
  specialtyKeywords: ['代码', '工程'],
  workspacePath: '',
  model: '',
  reasoningEffort: 'auto',
  allowedCapabilities: [],
  allowedConnectors: [],
  builtin: true,
  enabled: true,
  status: 'IDLE',
  privacyPolicy: {
    isolatePrivateMemoryInGroups: true,
    redactSecretsInHandoffs: true,
    shareableFields: ['public_summary'],
    requireApprovalForSideEffects: true
  },
  createdAtMs: 1,
  updatedAtMs: 1,
  ...overrides
});

const makeRoom = (overrides: Partial<RuntimeBothubRoom> = {}): RuntimeBothubRoom => ({
  roomId: 'room-1',
  kind: 'GROUP',
  title: '发布协同群',
  description: '',
  humanMembers: [{ actorId: 'u1', displayName: '我', handle: 'owner', role: 'owner', joinedAtMs: 1 }],
  botIds: ['bot-dot'],
  handoffPolicy: 'auto',
  maxHandoffDepth: 3,
  inviteCode: 'INV-888',
  workspacePath: '',
  lastMessagePreview: 'hi',
  messageCount: 1,
  createdAtMs: 1,
  updatedAtMs: 1,
  ...overrides
});

describe('BotHub Grok Bot roster & messenger panel', () => {
  it('supports Grok Bot domain helpers (primary bot, direct room matching, sorting, tone, handle suggestion)', () => {
    const dot = makeBot();
    const dev = makeBot({ botId: 'bot-dev', handle: 'developer', name: '开发者', builtin: false, createdAtMs: 5 });
    const paused = makeBot({ botId: 'bot-paused', handle: 'paused', name: '已暂停官', enabled: false, status: 'PAUSED', builtin: false, createdAtMs: 2 });
    const groupRoom = makeRoom();
    const directRoom = makeRoom({ roomId: 'room-dm-dev', kind: 'DIRECT', title: '开发者', botIds: ['bot-dev'] });

    expect(resolvePrimaryBotId([dev, dot])).toBe('bot-dot');
    expect(resolvePrimaryBotId([dev, dot], 'bot-dev')).toBe('bot-dev');
    expect(sortBotsForRoster([paused, dev, dot], 'bot-dev').map((b) => b.botId)).toEqual(['bot-dev', 'bot-dot', 'bot-paused']);
    expect(findDirectRoomForBot([groupRoom, directRoom], 'bot-dev')?.roomId).toBe('room-dm-dev');
    expect(findDirectRoomForBot([groupRoom], 'bot-dot')).toBeUndefined();
    expect(listGroupRooms([groupRoom, directRoom]).map((r) => r.roomId)).toEqual(['room-1']);
    expect(resolveBotAvatarTone(dot)).toBe('blue');
    expect(deriveBotHandleSuggestion('@Frontend_Bot')).toBe('frontend_bot');
    expect(deriveBotHandleSuggestion('前端助手')).toMatch(/^bot-[a-z0-9]+$/u);
  });

  it('renders Grok Bot 1:1 First Brief onboarding, quick mount action, and defensive message scoping', () => {
    const dot = makeBot();
    const dev = makeBot({ botId: 'bot-dev', handle: 'developer', name: '开发者', avatarBadge: 'DV', builtin: false });
    const groupRoom = makeRoom({ roomId: 'room-group', title: 'DDA 智能体协作群', botIds: ['bot-dot'] });

    const html = renderBothubPage({
      bots: [dot, dev],
      rooms: [groupRoom],
      selectedRoomId: 'room-group',
      targetKind: 'bot',
      selectedBotId: 'bot-dev',
      primaryBotId: 'bot-dot',
      messages: [{
        messageId: 'm-group-leak',
        roomId: 'room-group',
        senderKind: 'BOT',
        senderId: 'bot-dot',
        senderName: 'Dot 全栈推进官',
        senderHandle: 'dot',
        text: '这段群聊消息绝不能出现在 1:1 视图中',
        mentions: [],
        replyToMessageId: '',
        handoffFromBotId: '',
        handoffDepth: 0,
        routineId: '',
        spaceArtifactId: '',
        checkinId: '',
        redacted: false,
        externalChannel: '',
        createdAtMs: 200
      }],
      routines: [],
      spaces: [],
      checkins: [],
      pacts: [],
      memories: [],
      loading: false,
      busy: false,
      error: '',
      notice: '',
      composerText: '',
      newRoomOpen: false,
      newBotOpen: false
    });

    expect(html).toContain('data-bothub-mode="bot"');
    expect(html).toContain('★ 主 Bot');
    expect(html).toContain('data-action="bothub-select-bot"');
    expect(html).toContain('data-action="bothub-select-room"');
    expect(html).toContain('data-bothub-first-brief');
    expect(html).toContain('一键挂载到「DDA 智能体协作群」');
    expect(html).toContain('1:1 私密记忆');
    expect(html).not.toContain('这段群聊消息绝不能出现在 1:1 视图中');
  });

  it('renders 1:1 direct messages, group chat mention bar, and pending check-in card', () => {
    expect(appendBotMention('帮我拆解任务', 'dot')).toBe('@dot 帮我拆解任务');
    expect(appendBotMention('@dot 已在', 'dot')).toBe('@dot 已在');
    expect(bothubHandoffPolicyLabel('ask_before_handoff')).toBe('接力前询问人类');

    const checkins = [{
      checkinId: 'chk-1',
      roomId: 'room-1',
      botId: 'bot-dot',
      kind: 'ROUTINE_SIDE_EFFECT' as const,
      status: 'PENDING' as const,
      title: '发送版本发布通知',
      summary: '外部副作用操作需人工确认',
      pendingPayloadJson: '{}',
      requestedBy: 'dot',
      reviewedBy: '',
      reviewNote: '',
      createdAtMs: 100,
      updatedAtMs: 100
    }];
    expect(countBothubPendingCheckins(checkins)).toBe(1);

    const groupHtml = renderBothubPage({
      bots: [makeBot()],
      rooms: [makeRoom()],
      selectedRoomId: 'room-1',
      targetKind: 'room',
      messages: [{
        messageId: 'm1', roomId: 'room-1', senderKind: 'BOT', senderId: 'bot-dot',
        senderName: 'Dot 全栈推进官', senderHandle: 'dot', text: '已完成任务拆解',
        mentions: [], replyToMessageId: '', handoffFromBotId: 'bot-dot', handoffDepth: 1,
        routineId: '', spaceArtifactId: '', checkinId: '', redacted: false, externalChannel: '', createdAtMs: 200
      }],
      routines: [],
      spaces: [],
      checkins,
      pacts: [],
      memories: [],
      loading: false, busy: false, error: '', notice: '', composerText: '',
      newRoomOpen: false, newBotOpen: false
    });

    expect(groupHtml).toContain('data-bothub-mode="room"');
    expect(groupHtml).toContain('发布协同群');
    expect(groupHtml).toContain('私密记忆已隔离');
    expect(groupHtml).toContain('待人工确认：发送版本发布通知');
    expect(groupHtml).toContain('待你确认 (1)');
    expect(groupHtml).toContain('@dot');
    expect(groupHtml).toContain('@all');

    const dmRoom = makeRoom({ roomId: 'room-dm-1', kind: 'DIRECT', title: 'Dot 全栈推进官', botIds: ['bot-dot'] });
    const dmHtml = renderBothubPage({
      bots: [makeBot()],
      rooms: [dmRoom],
      selectedRoomId: 'room-dm-1',
      targetKind: 'bot',
      selectedBotId: 'bot-dot',
      messages: [{
        messageId: 'dm1', roomId: 'room-dm-1', senderKind: 'BOT', senderId: 'bot-dot',
        senderName: 'Dot 全栈推进官', senderHandle: 'dot', text: '这是专属 1:1 私聊消息',
        mentions: [], replyToMessageId: '', handoffFromBotId: '', handoffDepth: 0,
        routineId: '', spaceArtifactId: '', checkinId: '', redacted: false, externalChannel: '', createdAtMs: 300
      }],
      routines: [], spaces: [], checkins: [], pacts: [], memories: [],
      loading: false, busy: false, error: '', notice: '', composerText: '',
      newRoomOpen: false, newBotOpen: false
    });
    expect(dmHtml).toContain('这是专属 1:1 私聊消息');
    expect(dmHtml).not.toContain('data-bothub-first-brief');
  });

  it('renders collapsible inspector drawer tabs and roster search filtering', () => {
    const dot = makeBot();
    const dev = makeBot({ botId: 'bot-dev', handle: 'developer', name: '开发者', builtin: false });
    const groupRoom = makeRoom({ botIds: ['bot-dot'] });

    const profileHtml = renderBothubPage({
      bots: [dot, dev],
      rooms: [groupRoom],
      selectedRoomId: '',
      targetKind: 'bot',
      selectedBotId: 'bot-dev',
      rosterQuery: 'developer',
      inspectorOpen: true,
      inspectorTab: 'profile',
      confirmDeleteBotId: 'bot-dev',
      messages: [], routines: [], spaces: [], checkins: [], pacts: [], memories: [],
      loading: false, busy: false, error: '', notice: '', composerText: '',
      newRoomOpen: false, newBotOpen: false
    });
    expect(profileHtml).toContain('data-form="bothub-edit-bot" data-key="bothub-edit-bot-bot-dev"');
    expect(profileHtml).toContain('data-role="bothub-roster-search" data-sync-value');
    expect(profileHtml).toContain('data-role="bothub-composer-input" data-sync-value');
    expect(profileHtml).toContain('data-action="bothub-toggle-bot-enabled"');
    expect(profileHtml).toContain('确认永久删除 @developer');
    expect(profileHtml).toContain('data-action="bothub-toggle-bot-in-room"');
    expect(profileHtml).not.toContain('data-action="bothub-select-bot" data-bot-id="bot-dot"');

    const rulesHtml = renderBothubPage({
      bots: [dot], rooms: [groupRoom], selectedRoomId: '', targetKind: 'bot', selectedBotId: 'bot-dot',
      inspectorOpen: true, inspectorTab: 'rules', composerMode: 'rule',
      messages: [], routines: [], spaces: [], checkins: [], pacts: [],
      memories: [{ memoryId: 'mem1', botId: 'bot-dot', scope: 'PRIVATE_1ON1', fieldTag: 'private_note', content: '私密偏好规则', sourceRoomId: '', createdBy: 'owner', createdAtMs: 1 }],
      loading: false, busy: false, error: '', notice: '', composerText: '',
      newRoomOpen: false, newBotOpen: false
    });
    expect(rulesHtml).toContain('data-form="bothub-memory"');
    expect(rulesHtml).toContain('私密偏好规则');
    expect(rulesHtml).toContain('保存规则');

    const membersHtml = renderBothubPage({
      bots: [dot, dev], rooms: [groupRoom], selectedRoomId: 'room-1', targetKind: 'room',
      inspectorOpen: true, inspectorTab: 'members',
      messages: [], routines: [], spaces: [], checkins: [], pacts: [], memories: [],
      loading: false, busy: false, error: '', notice: '', composerText: '',
      newRoomOpen: false, newBotOpen: false
    });
    expect(membersHtml).toContain('data-form="bothub-update-room" data-key="bothub-update-room-room-1"');
    expect(membersHtml).toContain('name="workspacePath"');
    expect(membersHtml).toContain('data-text="/task "');
    expect(membersHtml).toContain('data-form="bothub-invite"');

    const pactsHtml = renderBothubPage({
      bots: [dot, dev], rooms: [groupRoom], selectedRoomId: 'room-1', targetKind: 'room',
      inspectorOpen: true, inspectorTab: 'pacts',
      messages: [], routines: [], spaces: [], checkins: [], pacts: [], memories: [],
      loading: false, busy: false, error: '', notice: '', composerText: '',
      newRoomOpen: false, newBotOpen: false
    });
    expect(pactsHtml).toContain('data-form="bothub-pact"');

    const spacesHtml = renderBothubPage({
      bots: [dot], rooms: [groupRoom], selectedRoomId: 'room-1', targetKind: 'room',
      inspectorOpen: true, inspectorTab: 'spaces',
      messages: [], routines: [], spaces: [], checkins: [], pacts: [], memories: [],
      loading: false, busy: false, error: '', notice: '', composerText: '',
      newRoomOpen: false, newBotOpen: false
    });
    expect(spacesHtml).toContain('data-form="bothub-space-upsert"');
  });

  it('renders modal bot/room creation forms and full-viewport CSS overrides', () => {
    const html = renderBothubPage({
      bots: [],
      rooms: [],
      selectedRoomId: '',
      messages: [],
      routines: [],
      spaces: [],
      checkins: [],
      pacts: [],
      memories: [],
      loading: false,
      busy: false,
      error: '',
      notice: '',
      composerText: '',
      newRoomOpen: true,
      newBotOpen: true
    });

    expect(html).toContain('data-bothub-modal="create-bot"');
    expect(html).toContain('data-bothub-modal="create-room"');
    expect(html).toContain('data-form="bothub-create-bot" class="bothub-form-grid"');
    expect(html).toContain('data-form="bothub-create-room" class="bothub-form-grid"');
    expect(html).toContain('Handle（用于 @点名）');
    expect(html).toContain('name="handle"');
    expect(html).toContain('name="instructions"');
    expect(html).toContain('name="title"');
    expect(html).toContain('name="handoffPolicy"');

    const fieldRule = stylesSource.match(/\.bothub-form-grid\s+\.settings-field\s*\{([^}]+)\}/u);
    expect(fieldRule).not.toBeNull();
    expect(fieldRule![1]).toContain('flex-direction: column');
    expect(fieldRule![1]).toContain('padding: 0');
    expect(stylesSource).toContain('.app-shell[data-active-page="bothub"] .composer-wrap');
    expect(stylesSource).toContain('.app-shell[data-active-page="bothub"] .topbar');
    expect(stylesSource).toContain('.app-shell[data-active-page="bothub"] .transcript-inner');
    expect(stylesSource).toMatch(/\.secondary-action\s*\{/u);
    expect(stylesSource).toMatch(/\.page-panel\s+\.primary-action\s*\{/u);
  });

  it('supports mock bridge roundtrip for bot CRUD, room update, /remember, teach, and check-in approval', async () => {
    const status = await desktopBridge.bothubAction('status');
    expect(status.ok).toBe(true);
    expect((status.bots ?? []).length).toBeGreaterThanOrEqual(3);

    const created = await desktopBridge.bothubAction('bot-upsert', {
      handle: 'qa-bot',
      name: 'QA 验收官',
      description: 'QA Specialist',
      instructions: '负责回归测试',
      configJson: JSON.stringify({ avatarBadge: 'QA' })
    });
    expect(created.ok).toBe(true);
    expect(created.bot?.avatarBadge).toBe('QA');

    const edited = await desktopBridge.bothubAction('bot-upsert', {
      botId: created.bot?.botId,
      handle: 'qa-bot',
      name: 'QA 自动化官',
      configJson: JSON.stringify({ enabled: false, status: 'PAUSED' })
    });
    expect(edited.ok).toBe(true);
    expect(edited.bot?.name).toBe('QA 自动化官');
    expect(edited.bot?.status).toBe('PAUSED');

    const dm = await desktopBridge.bothubAction('room-create', {
      title: 'QA 自动化官',
      roomKind: 'DIRECT',
      botIds: [created.bot?.botId]
    });
    expect(dm.ok).toBe(true);
    const remembered = await desktopBridge.bothubAction('send', {
      roomId: dm.room?.roomId,
      text: '/remember 所有发布前先跑回归用例'
    });
    expect(remembered.route).toBe('SLASH_REMEMBER');
    expect(remembered.snapshot?.memories.some((m) => m.scope === 'PRIVATE_1ON1' && m.content.includes('回归用例'))).toBe(true);

    const groupId = status.rooms?.find((r) => r.kind === 'GROUP')?.roomId;
    const mounted = await desktopBridge.bothubAction('room-update', {
      roomId: groupId,
      botIds: ['bot-dot', created.bot?.botId]
    });
    expect(mounted.ok).toBe(true);
    expect(mounted.room?.botIds).toContain(created.bot?.botId);

    const deletedBuiltin = await desktopBridge.bothubAction('bot-delete', { botId: 'bot-dot' });
    expect(deletedBuiltin.ok).toBe(false);

    const deleted = await desktopBridge.bothubAction('bot-delete', { botId: created.bot?.botId });
    expect(deleted.ok).toBe(true);
    expect(deleted.snapshot?.bots.some((b) => b.botId === created.bot?.botId)).toBe(false);

    const taught = await desktopBridge.bothubAction('teach', {
      botId: 'bot-grok-ops',
      title: '测试简报',
      demonstration: '整理 -> 发送通知'
    });
    expect(taught.ok).toBe(true);
    const run = await desktopBridge.bothubAction('routine-run', {
      routineId: taught.routine?.routineId,
      roomId: groupId
    });
    expect(run.pausedForApproval).toBe(true);
    const approved = await desktopBridge.bothubAction('approve', {
      checkinId: run.checkin?.checkinId,
      roomId: groupId
    });
    expect(approved.checkin?.status).toBe('APPROVED');
  });

  it('hydrates immediately from seed/cached snapshots and resolves botId direct room in one status call', async () => {
    const seed = createSeedBothubSnapshot();
    expect(seed.bots.length).toBe(4);
    expect(seed.rooms[0]?.roomId).toBe('room-team-hub');
    expect(seed.targetKind).toBe('bot');
    expect(seed.selectedBotId).toBe('bot-dot');
    expect(seed.messages).toEqual([]);

    const backing = new Map<string, string>();
    const storage: Pick<Storage, 'getItem' | 'setItem'> = {
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => { backing.set(key, value); }
    };

    const workingSeed = {
      ...seed,
      bots: seed.bots.map((b, i) => (i === 0 ? { ...b, status: 'WORKING' as const } : b)),
      messagesRoomId: 'room-dm-dot',
      selectedRoomId: 'room-dm-dot',
      messages: [{
        messageId: 'm-cache-1',
        roomId: 'room-dm-dot',
        senderKind: 'HUMAN' as const,
        senderId: 'local-owner',
        senderName: '我',
        senderHandle: 'owner',
        text: 'x'.repeat(5000),
        mentions: [],
        replyToMessageId: '',
        handoffFromBotId: '',
        handoffDepth: 0,
        routineId: '',
        spaceArtifactId: '',
        checkinId: '',
        redacted: false,
        externalChannel: '',
        createdAtMs: 10
      }]
    };
    writeCachedBothubSnapshot(storage, workingSeed);
    const cached = readCachedBothubSnapshot(storage, 'bot-dot');
    expect(cached).toBeDefined();
    expect(cached!.bots[0].status).toBe('IDLE');
    expect(cached!.messages.length).toBe(1);
    expect(cached!.messages[0].text.length).toBeLessThanOrEqual(4001);

    backing.set(BOTHUB_SNAPSHOT_CACHE_KEY, '{not-valid-json');
    expect(readCachedBothubSnapshot(storage, 'bot-dot')).toBeUndefined();

    // Bot without a DIRECT room resolves empty selectedRoomId/messages instead of group room.
    const noDmStatus = await desktopBridge.bothubAction('status', { botId: 'bot-muse' });
    expect(noDmStatus.ok).toBe(true);
    expect(noDmStatus.selectedRoomId).toBe('');
    expect(noDmStatus.messages).toEqual([]);

    // Creating a DIRECT room for bot-grok-ops makes status({ botId }) return that room in one call.
    const dm = await desktopBridge.bothubAction('room-create', {
      title: 'Grok 私聊',
      roomKind: 'DIRECT',
      botIds: ['bot-grok-ops']
    });
    expect(dm.ok).toBe(true);
    const withDmStatus = await desktopBridge.bothubAction('status', { botId: 'bot-grok-ops' });
    expect(withDmStatus.ok).toBe(true);
    expect(withDmStatus.selectedRoomId).toBe(dm.room?.roomId);
    expect((withDmStatus.messages ?? []).every((m) => m.roomId === dm.room?.roomId)).toBe(true);
  });
});
