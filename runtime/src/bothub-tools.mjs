// Governed bothub.* agent tools and host `dda bothub` command handler.
// Provides persistent specialized bots (Grok Bot / OpenAI Dot / Meta Muse),
// multi-human + multi-bot group rooms, Teach-a-Task routines, shareable Spaces,
// privacy-scoped coordination pacts, and Human-in-the-Loop approval check-ins.

import { CAPABILITIES, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import { currentAccessMode } from './filesystem-access.mjs';
import { arg, argValue, currentArgs, hasFlag } from './host/cli-args-and-commands.mjs';
import {
  BothubStoreError,
  addBotMemoryNote,
  addHumanMemberToRoom,
  createBothubRoom,
  defaultBothubConfigPath,
  defaultBothubDbPath,
  deleteBothubBot,
  getBothubBot,
  getBothubRoom,
  listApprovalCheckins,
  listBotMemoryNotes,
  listBotRoutines,
  listBothubBots,
  listBothubRooms,
  listSpaceArtifacts,
  loadBothubConfig,
  queryBothubSnapshot,
  saveBothubConfig,
  updateBothubRoom,
  upsertBothubBot,
  upsertSpaceArtifact
} from './bothub-store.mjs';
let enginePromise;
const loadBothubEngine = () => {
  if (!enginePromise) enginePromise = import('./bothub-engine.mjs');
  return enginePromise;
};

let channelsPromise;
const loadBothubChannels = () => {
  if (!channelsPromise) channelsPromise = import('./bothub-channels.mjs');
  return channelsPromise;
};

const parseJsonArg = (raw, fieldName) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new BothubStoreError('BOTHUB_ARG_INVALID', `${fieldName} must be valid JSON`);
  }
};

const parseListArg = (raw) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const trimmed = String(raw).trim();
  if (trimmed.startsWith('[')) {
    const parsed = parseJsonArg(trimmed, 'list');
    if (Array.isArray(parsed)) return parsed.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  return trimmed.split(/[,，]/u).map((item) => item.trim()).filter(Boolean);
};

const resolveOperation = () => {
  const explicit = argValue('--operation');
  if (explicit) return explicit.trim().toLowerCase();
  const positional = currentArgs().find((token) => !token.startsWith('--'));
  return String(positional || 'status').trim().toLowerCase();
};

const toCompactBot = (b) => ({
  botId: b.botId,
  handle: b.handle,
  name: b.name,
  roleTitle: b.roleTitle,
  status: b.status,
  enabled: b.enabled,
  builtin: b.builtin,
  specialtyKeywords: b.specialtyKeywords,
  isolatePrivateMemoryInGroups: b.privacyPolicy?.isolatePrivateMemoryInGroups !== false,
  requireApprovalForSideEffects: b.privacyPolicy?.requireApprovalForSideEffects !== false
});

const toCompactRoom = (r) => ({
  roomId: r.roomId,
  kind: r.kind,
  title: r.title,
  botIds: r.botIds,
  humanMemberCount: r.humanMembers?.length ?? 0,
  handoffPolicy: r.handoffPolicy,
  maxHandoffDepth: r.maxHandoffDepth,
  inviteCode: r.inviteCode,
  messageCount: r.messageCount,
  lastMessagePreview: r.lastMessagePreview,
  updatedAtMs: r.updatedAtMs
});

export function registerBothubTools(registry, {
  dbPath = defaultBothubDbPath(),
  configPath = defaultBothubConfigPath(),
  getWorkspaceRoot = () => '',
  getAccessMode = () => currentAccessMode(),
  leaseProvider,
  onApprovalRequested,
  onApprovalResolved
} = {}) {
  const runWriteWithLease = async (capability, payload, fn) => {
    const mode = typeof getAccessMode === 'function' ? getAccessMode() : 'REQUIRE_APPROVAL';
    if (mode !== 'FULL_ACCESS') {
      if (!leaseProvider || typeof leaseProvider.issue !== 'function') {
        throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED, `BotHub action requires ${capability} approval lease`);
      }
      const lease = await leaseProvider.issue({
        capability,
        action: payload.action || 'bothub.mutate',
        target: payload.target || 'bothub',
        reason: payload.reason || 'BotHub control action',
        onApprovalRequested,
        onApprovalResolved
      });
      if (!lease) {
        throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED, `Approval denied for ${capability}`);
      }
    }
    return fn();
  };

  const compactBotSchema = {
    type: 'object',
    properties: {
      botId: { type: 'string' },
      handle: { type: 'string' },
      name: { type: 'string' },
      roleTitle: { type: 'string' },
      status: { type: 'string' },
      enabled: { type: 'boolean' },
      builtin: { type: 'boolean' },
      specialtyKeywords: { type: 'array', items: { type: 'string' } },
      isolatePrivateMemoryInGroups: { type: 'boolean' },
      requireApprovalForSideEffects: { type: 'boolean' }
    },
    additionalProperties: false
  };

  const compactRoomSchema = {
    type: 'object',
    properties: {
      roomId: { type: 'string' },
      kind: { type: 'string' },
      title: { type: 'string' },
      botIds: { type: 'array', items: { type: 'string' } },
      humanMemberCount: { type: 'integer' },
      handoffPolicy: { type: 'string' },
      maxHandoffDepth: { type: 'integer' },
      inviteCode: { type: 'string' },
      messageCount: { type: 'integer' },
      lastMessagePreview: { type: 'string' },
      updatedAtMs: { type: 'integer' }
    },
    additionalProperties: false
  };

  const countsSchema = {
    type: 'object',
    properties: {
      totalBots: { type: 'integer' },
      activeBots: { type: 'integer' },
      totalRooms: { type: 'integer' },
      groupRooms: { type: 'integer' },
      totalRoutines: { type: 'integer' },
      totalSpaces: { type: 'integer' },
      pendingCheckins: { type: 'integer' },
      totalPacts: { type: 'integer' }
    },
    additionalProperties: false
  };

  registry.register({
    name: 'bothub.status',
    description: 'Inspect DDA BotHub status including persistent bots, group rooms, routines, shared spaces, and pending approval check-ins.',
    inputSchema: { type: 'object', properties: { roomId: { type: 'string' } }, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        selectedRoomId: { type: 'string' },
        counts: countsSchema
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async ({ roomId } = {}) => {
      const snap = queryBothubSnapshot(dbPath, { roomId: roomId || '' });
      return { ok: true, selectedRoomId: snap.selectedRoomId, counts: snap.counts };
    }
  });

  registry.register({
    name: 'bothub.list_bots',
    description: 'List persistent specialized bots (Dot, Grok-Ops, Muse, Reviewer, and custom bots).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: { ok: { type: 'boolean' }, bots: { type: 'array', items: compactBotSchema } },
      required: ['ok', 'bots'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async () => ({ ok: true, bots: listBothubBots(dbPath).map(toCompactBot) })
  });

  registry.register({
    name: 'bothub.list_rooms',
    description: 'List direct 1:1 bot chats and multi-human/multi-bot group rooms.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: { ok: { type: 'boolean' }, rooms: { type: 'array', items: compactRoomSchema } },
      required: ['ok', 'rooms'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async () => ({ ok: true, rooms: listBothubRooms(dbPath).map(toCompactRoom) })
  });

  registry.register({
    name: 'bothub.get_room',
    description: 'Get room summary, recent message count, spaces count, and pending check-in count for a BotHub room.',
    inputSchema: { type: 'object', properties: { roomId: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200 } }, required: ['roomId'], additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        error: { type: 'string' },
        room: compactRoomSchema,
        messageCount: { type: 'integer' },
        spaceCount: { type: 'integer' },
        pendingCheckinCount: { type: 'integer' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async ({ roomId, limit = 50 }) => {
      const room = getBothubRoom(dbPath, roomId);
      if (!room) return { ok: false, error: `ROOM_NOT_FOUND:${roomId}` };
      const snap = queryBothubSnapshot(dbPath, { roomId, limit });
      return {
        ok: true,
        room: toCompactRoom(room),
        messageCount: snap.messages.length,
        spaceCount: snap.spaces.filter((s) => s.roomId === roomId).length,
        pendingCheckinCount: snap.checkins.filter((c) => c.roomId === roomId && c.status === 'PENDING').length
      };
    }
  });

  registry.register({
    name: 'bothub.list_routines',
    description: 'List Teach-a-Task reusable bot routines.',
    inputSchema: { type: 'object', properties: { botId: { type: 'string' } }, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        routines: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              routineId: { type: 'string' },
              botId: { type: 'string' },
              title: { type: 'string' },
              stepCount: { type: 'integer' },
              runCount: { type: 'integer' }
            },
            additionalProperties: false
          }
        }
      },
      required: ['ok', 'routines'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async ({ botId = '' } = {}) => ({
      ok: true,
      routines: listBotRoutines(dbPath, { botId }).map((r) => ({
        routineId: r.routineId,
        botId: r.botId,
        title: r.title,
        stepCount: r.steps?.length ?? 0,
        runCount: r.runCount
      }))
    })
  });

  registry.register({
    name: 'bothub.list_spaces',
    description: 'List Meta Muse shareable Space artifacts.',
    inputSchema: { type: 'object', properties: { roomId: { type: 'string' } }, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        spaces: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              spaceId: { type: 'string' },
              roomId: { type: 'string' },
              title: { type: 'string' },
              kind: { type: 'string' },
              version: { type: 'integer' },
              shareToken: { type: 'string' }
            },
            additionalProperties: false
          }
        }
      },
      required: ['ok', 'spaces'],
      additionalProperties: false
    },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async ({ roomId = '' } = {}) => ({
      ok: true,
      spaces: listSpaceArtifacts(dbPath, roomId).map((s) => ({
        spaceId: s.spaceId,
        roomId: s.roomId,
        title: s.title,
        kind: s.kind,
        version: s.version,
        shareToken: s.shareToken
      }))
    })
  });

  registry.register({
    name: 'bothub.upsert_bot',
    description: 'Create or update a persistent specialized BotHub bot.',
    inputSchema: {
      type: 'object',
      properties: {
        botId: { type: 'string' },
        handle: { type: 'string' },
        name: { type: 'string' },
        roleTitle: { type: 'string' },
        systemPrompt: { type: 'string' },
        specialtyKeywords: { type: 'array', items: { type: 'string' } },
        model: { type: 'string' },
        enabled: { type: 'boolean' }
      },
      required: ['handle'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: { ok: { type: 'boolean' }, bot: compactBotSchema },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'MUTATE' },
    handler: async (args) => runWriteWithLease(CAPABILITIES.FILE_WRITE, { action: 'bothub.upsert_bot', target: args.handle, reason: 'Create/update persistent bot' }, () => {
      const bot = upsertBothubBot(dbPath, { ...args, workspacePath: args.workspacePath || getWorkspaceRoot() });
      return { ok: true, bot: toCompactBot(bot) };
    })
  });

  registry.register({
    name: 'bothub.create_room',
    description: 'Create a 1:1 DIRECT bot chat or multi-human + multi-bot GROUP room.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['DIRECT', 'GROUP'] },
        title: { type: 'string' },
        description: { type: 'string' },
        botIds: { type: 'array', items: { type: 'string' } },
        handoffPolicy: { type: 'string', enum: ['auto', 'mention_only', 'ask_before_handoff'] },
        maxHandoffDepth: { type: 'integer', minimum: 1, maximum: 5 }
      },
      required: ['botIds'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: { ok: { type: 'boolean' }, room: compactRoomSchema },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'MUTATE' },
    handler: async (args) => runWriteWithLease(CAPABILITIES.FILE_WRITE, { action: 'bothub.create_room', target: args.title || 'room', reason: 'Create BotHub room' }, () => {
      const room = createBothubRoom(dbPath, { ...args, workspacePath: getWorkspaceRoot() });
      return { ok: true, room: toCompactRoom(room) };
    })
  });

  registry.register({
    name: 'bothub.send_message',
    description: 'Send a message into a BotHub room with @mention routing, specialty auto-selection, and anti-runaway handoffs.',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string' },
        text: { type: 'string' },
        replyToBotId: { type: 'string' }
      },
      required: ['roomId', 'text'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        route: { type: 'string' },
        replyCount: { type: 'integer' },
        checkinCount: { type: 'integer' },
        summary: { type: 'string' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'MUTATE' },
    handler: async (args) => runWriteWithLease(CAPABILITIES.FILE_WRITE, { action: 'bothub.send_message', target: args.roomId, reason: 'Post message to BotHub room' }, async () => {
      const { sendBothubRoomMessage } = await loadBothubEngine();
      const res = await sendBothubRoomMessage({
        dbPath,
        configPath,
        roomId: args.roomId,
        text: args.text,
        replyToBotId: args.replyToBotId || '',
        workspacePath: getWorkspaceRoot() || '',
        disableTaskDispatch: process.env.DDA_SUPERAGENT_WORKER === '1'
      });
      return {
        ok: true,
        route: String(res.route || ''),
        replyCount: res.generatedMessages.length,
        checkinCount: res.generatedCheckins.length,
        summary: res.generatedMessages.map((m) => `@${m.senderHandle}: ${m.text.slice(0, 120)}`).join(' | ')
      };
    })
  });

  registry.register({
    name: 'bothub.teach_routine',
    description: 'Teach a persistent bot a reusable workflow routine from natural language demonstration text.',
    inputSchema: {
      type: 'object',
      properties: {
        botIdOrHandle: { type: 'string' },
        title: { type: 'string' },
        demonstrationText: { type: 'string' },
        triggerPhrases: { type: 'array', items: { type: 'string' } }
      },
      required: ['botIdOrHandle', 'demonstrationText'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        routineId: { type: 'string' },
        title: { type: 'string' },
        stepCount: { type: 'integer' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'MUTATE' },
    handler: async (args) => runWriteWithLease(CAPABILITIES.FILE_WRITE, { action: 'bothub.teach_routine', target: args.botIdOrHandle, reason: 'Save Teach-a-Task routine' }, async () => {
      const { teachBotRoutine } = await loadBothubEngine();
      const res = await teachBotRoutine({ dbPath, ...args });
      return { ok: true, routineId: res.routine.routineId, title: res.routine.title, stepCount: res.routine.steps.length };
    })
  });

  registry.register({
    name: 'bothub.run_routine',
    description: 'Run a taught routine inside a BotHub room; side-effect steps pause for approval check-in.',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string' },
        routineId: { type: 'string' },
        inputPrompt: { type: 'string' }
      },
      required: ['roomId', 'routineId'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        pausedForApproval: { type: 'boolean' },
        checkinId: { type: 'string' },
        summary: { type: 'string' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'MUTATE' },
    handler: async (args) => runWriteWithLease(CAPABILITIES.FILE_WRITE, { action: 'bothub.run_routine', target: args.routineId, reason: 'Execute bot routine' }, async () => {
      const { runBotRoutine } = await loadBothubEngine();
      const res = await runBotRoutine({ dbPath, ...args });
      return { ok: true, pausedForApproval: Boolean(res.pausedForApproval), checkinId: res.checkin?.checkinId || '', summary: res.message?.text || '' };
    })
  });

  registry.register({
    name: 'bothub.upsert_space',
    description: 'Create or update a Meta Muse shareable Space artifact in a room.',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string' },
        spaceId: { type: 'string' },
        title: { type: 'string' },
        kind: { type: 'string', enum: ['PLAN_CHECKLIST', 'SHARED_NOTES', 'DECISION_LOG', 'SCHEDULE_BOARD'] },
        content: { type: 'string' }
      },
      required: ['roomId', 'title'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        spaceId: { type: 'string' },
        shareToken: { type: 'string' },
        version: { type: 'integer' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'MUTATE' },
    handler: async (args) => runWriteWithLease(CAPABILITIES.FILE_WRITE, { action: 'bothub.upsert_space', target: args.roomId, reason: 'Update shared Space artifact' }, () => {
      const space = upsertSpaceArtifact(dbPath, args);
      return { ok: true, spaceId: space.spaceId, shareToken: space.shareToken, version: space.version };
    })
  });

  registry.register({
    name: 'bothub.coordinate_pact',
    description: 'Run a privacy-scoped Muse Network bot-to-bot coordination pact sharing only allowlisted public fields.',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: { type: 'string' },
        topic: { type: 'string' },
        participantBotIds: { type: 'array', items: { type: 'string' } }
      },
      required: ['roomId', 'topic'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        pactId: { type: 'string' },
        spaceArtifactId: { type: 'string' },
        outcomeSummary: { type: 'string' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'MUTATE' },
    handler: async (args) => runWriteWithLease(CAPABILITIES.FILE_WRITE, { action: 'bothub.coordinate_pact', target: args.roomId, reason: 'Run bot-to-bot coordination pact' }, async () => {
      const { runBotCoordinationPact } = await loadBothubEngine();
      const res = await runBotCoordinationPact({ dbPath, configPath, ...args });
      return { ok: true, pactId: res.pact.pactId, spaceArtifactId: res.space.spaceId, outcomeSummary: res.pact.outcomeSummary };
    })
  });

  registry.register({
    name: 'bothub.resolve_checkin',
    description: 'Approve or reject a pending Human-in-the-Loop approval check-in in BotHub.',
    inputSchema: {
      type: 'object',
      properties: {
        checkinId: { type: 'string' },
        approved: { type: 'boolean' },
        note: { type: 'string' }
      },
      required: ['checkinId', 'approved'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        checkinId: { type: 'string' },
        status: { type: 'string' }
      },
      required: ['ok'],
      additionalProperties: false
    },
    readOnly: false,
    metadata: { actionClass: 'MUTATE' },
    handler: async (args) => runWriteWithLease(CAPABILITIES.FILE_WRITE, { action: 'bothub.resolve_checkin', target: args.checkinId, reason: 'Resolve BotHub check-in' }, async () => {
      const { resolveBothubCheckin } = await loadBothubEngine();
      const res = await resolveBothubCheckin({ dbPath, configPath, ...args });
      return { ok: true, checkinId: res.checkin.checkinId, status: res.checkin.status };
    })
  });
}

export async function runBothubCommand() {
  const operation = resolveOperation();
  const dbPath = argValue('--bothub-db') || defaultBothubDbPath();
  const configPath = argValue('--bothub-config') || defaultBothubConfigPath();
  const offlineMode = hasFlag('--offline-bot');

  try {
    if (operation === 'status') {
      const config = await loadBothubConfig(configPath);
      const snapshot = queryBothubSnapshot(dbPath, {
        roomId: argValue('--room-id') || '',
        botId: argValue('--bot-id') || argValue('--handle') || '',
        limit: Number(argValue('--limit') || 100)
      });
      return { ok: true, dbPath, configPath, config, ...snapshot };
    }

    if (operation === 'config') {
      const config = await loadBothubConfig(configPath);
      return { ok: true, configPath, config };
    }

    if (operation === 'update-config') {
      const jsonPatch = parseJsonArg(argValue('--config-json'), '--config-json') ?? {};
      const patch = {
        ...jsonPatch,
        ...(argValue('--handoff-policy') ? { defaultHandoffPolicy: argValue('--handoff-policy') } : {}),
        ...(argValue('--max-handoff-depth') ? { defaultMaxHandoffDepth: Number(argValue('--max-handoff-depth')) } : {})
      };
      const config = await saveBothubConfig(configPath, patch);
      return { ok: true, configPath, config };
    }

    if (operation === 'bots') {
      return { ok: true, dbPath, bots: listBothubBots(dbPath) };
    }

    if (operation === 'bot-upsert' || operation === 'bot-add') {
      const jsonInput = parseJsonArg(argValue('--config-json'), '--config-json') ?? {};
      const privacyPolicy = {
        ...(jsonInput.privacyPolicy && typeof jsonInput.privacyPolicy === 'object' ? jsonInput.privacyPolicy : {}),
        ...(argValue('--shareable-fields') ? { shareableFields: parseListArg(argValue('--shareable-fields')) } : {})
      };
      const bot = upsertBothubBot(dbPath, {
        ...jsonInput,
        ...(argValue('--bot-id') ? { botId: argValue('--bot-id') } : {}),
        ...(argValue('--handle') ? { handle: argValue('--handle') } : {}),
        ...(argValue('--name') ? { name: argValue('--name') } : {}),
        ...(argValue('--description') ? { roleTitle: argValue('--description') } : {}),
        ...(argValue('--instructions') ? { systemPrompt: argValue('--instructions') } : {}),
        ...(argValue('--specialty-keywords') ? { specialtyKeywords: parseListArg(argValue('--specialty-keywords')) } : {}),
        ...(argValue('--model') ? { model: argValue('--model') } : {}),
        ...(argValue('--workspace') ? { workspacePath: argValue('--workspace') } : {}),
        ...(Object.keys(privacyPolicy).length > 0 ? { privacyPolicy } : {})
      });
      return {
        ok: true,
        dbPath,
        bot,
        bots: listBothubBots(dbPath),
        snapshot: queryBothubSnapshot(dbPath, { roomId: argValue('--room-id') || '', limit: Number(argValue('--limit') || 100) })
      };
    }

    if (operation === 'bot-delete') {
      const botId = argValue('--bot-id') || argValue('--handle');
      if (!botId) return { ok: false, error: 'BOT_ID_REQUIRED' };
      const target = getBothubBot(dbPath, botId);
      if (!target) return { ok: false, error: `BOT_NOT_FOUND:${botId}` };
      const deleted = deleteBothubBot(dbPath, target.botId);
      return {
        ...deleted,
        snapshot: queryBothubSnapshot(dbPath, { roomId: argValue('--room-id') || '', limit: Number(argValue('--limit') || 100) })
      };
    }

    if (operation === 'bot-memory-add') {
      const botRef = argValue('--bot-id') || argValue('--handle');
      const bot = getBothubBot(dbPath, botRef);
      if (!bot) return { ok: false, error: `BOT_NOT_FOUND:${botRef}` };
      const memory = addBotMemoryNote(dbPath, {
        botId: bot.botId,
        scope: arg('--memory-scope', 'SHARED_PUBLIC'),
        fieldTag: argValue('--field-tag') || '',
        content: argValue('--content') || argValue('--text') || '',
        sourceRoomId: argValue('--room-id') || ''
      });
      return {
        ok: true,
        dbPath,
        memory,
        snapshot: queryBothubSnapshot(dbPath, { roomId: argValue('--room-id') || '', limit: Number(argValue('--limit') || 100) })
      };
    }

    if (operation === 'bot-memories') {
      const botRef = argValue('--bot-id') || argValue('--handle') || '';
      const bot = botRef ? getBothubBot(dbPath, botRef) : null;
      return {
        ok: true,
        dbPath,
        memories: listBotMemoryNotes(dbPath, {
          botId: bot?.botId || '',
          scope: argValue('--memory-scope') || ''
        })
      };
    }

    if (operation === 'rooms') {
      return { ok: true, dbPath, rooms: listBothubRooms(dbPath) };
    }

    if (operation === 'room-create') {
      const botIds = parseListArg(argValue('--bot-ids')) || ['dot', 'muse'];
      const room = createBothubRoom(dbPath, {
        kind: arg('--room-kind', 'GROUP'),
        title: argValue('--title') || argValue('--name') || '新建协作群聊',
        description: argValue('--description') || '',
        botIds,
        handoffPolicy: arg('--handoff-policy', 'auto'),
        maxHandoffDepth: argValue('--max-handoff-depth') ? Number(argValue('--max-handoff-depth')) : 3,
        workspacePath: argValue('--workspace') || ''
      });
      return {
        ok: true,
        dbPath,
        room,
        rooms: listBothubRooms(dbPath),
        snapshot: queryBothubSnapshot(dbPath, { roomId: room.roomId, limit: Number(argValue('--limit') || 100) })
      };
    }

    if (operation === 'room-get' || operation === 'room') {
      const roomId = argValue('--room-id');
      if (!roomId) return { ok: false, error: 'ROOM_ID_REQUIRED' };
      const room = getBothubRoom(dbPath, roomId);
      if (!room) return { ok: false, error: `ROOM_NOT_FOUND:${roomId}` };
      const snapshot = queryBothubSnapshot(dbPath, { roomId, limit: Number(argValue('--limit') || 100) });
      return { ok: true, dbPath, room, ...snapshot };
    }

    if (operation === 'room-update') {
      const roomId = argValue('--room-id');
      if (!roomId) return { ok: false, error: 'ROOM_ID_REQUIRED' };
      const room = updateBothubRoom(dbPath, roomId, {
        ...(argValue('--title') ? { title: argValue('--title') } : {}),
        ...(argValue('--description') ? { description: argValue('--description') } : {}),
        ...(argValue('--bot-ids') ? { botIds: parseListArg(argValue('--bot-ids')) } : {}),
        ...(argValue('--handoff-policy') ? { handoffPolicy: argValue('--handoff-policy') } : {}),
        ...(argValue('--max-handoff-depth') ? { maxHandoffDepth: Number(argValue('--max-handoff-depth')) } : {}),
        ...(argValue('--workspace') !== undefined ? { workspacePath: argValue('--workspace') } : {})
      });
      return {
        ok: true,
        dbPath,
        room,
        snapshot: queryBothubSnapshot(dbPath, { roomId: room.roomId, limit: Number(argValue('--limit') || 100) })
      };
    }

    if (operation === 'invite') {
      const roomId = argValue('--room-id') || 'room-team-hub';
      const displayName = argValue('--display-name') || argValue('--name') || argValue('--sender-name');
      const room = getBothubRoom(dbPath, roomId);
      if (!room) return { ok: false, error: `ROOM_NOT_FOUND:${roomId}` };
      if (displayName) {
        const added = addHumanMemberToRoom(dbPath, roomId, {
          actorId: argValue('--actor') || undefined,
          displayName,
          handle: argValue('--handle') || displayName
        });
        return {
          ok: true,
          dbPath,
          inviteCode: room.inviteCode,
          ...added,
          snapshot: queryBothubSnapshot(dbPath, { roomId, limit: Number(argValue('--limit') || 100) })
        };
      }
      return { ok: true, dbPath, roomId: room.roomId, inviteCode: room.inviteCode, humanMembers: room.humanMembers };
    }

    if (operation === 'send' || operation === 'message') {
      const roomId = argValue('--room-id') || listBothubRooms(dbPath)[0]?.roomId;
      const text = argValue('--text') || argValue('--prompt') || '';
      if (!roomId) return { ok: false, error: 'ROOM_ID_REQUIRED' };
      if (!text) return { ok: false, error: 'MESSAGE_TEXT_REQUIRED' };
      const { sendBothubRoomMessage } = await loadBothubEngine();
      const result = await sendBothubRoomMessage({
        dbPath,
        configPath,
        roomId,
        text,
        senderId: arg('--actor', 'local-owner'),
        senderName: arg('--sender-name', '我'),
        senderHandle: arg('--handle', 'owner'),
        inviteCode: argValue('--invite-code') || '',
        replyToBotId: argValue('--reply-to') || '',
        workspacePath: argValue('--workspace') || '',
        offlineMode
      });
      const snapshot = queryBothubSnapshot(dbPath, { roomId, limit: Number(argValue('--limit') || 100) });
      return { ok: true, dbPath, ...result, snapshot };
    }

    if (operation === 'teach') {
      const botRef = argValue('--bot-id') || argValue('--handle') || 'grok-ops';
      const steps = parseJsonArg(argValue('--steps-json'), '--steps-json');
      const { teachBotRoutine } = await loadBothubEngine();
      const res = await teachBotRoutine({
        dbPath,
        botIdOrHandle: botRef,
        title: argValue('--title') || argValue('--name') || '',
        description: argValue('--description') || '',
        demonstrationText: argValue('--demonstration') || argValue('--text') || '',
        steps,
        triggerPhrases: parseListArg(argValue('--trigger-phrases')) || []
      });
      return {
        ok: true,
        dbPath,
        ...res,
        routines: listBotRoutines(dbPath),
        snapshot: queryBothubSnapshot(dbPath, { roomId: argValue('--room-id') || '', limit: Number(argValue('--limit') || 100) })
      };
    }

    if (operation === 'routines') {
      const botRef = argValue('--bot-id') || argValue('--handle') || '';
      const bot = botRef ? getBothubBot(dbPath, botRef) : null;
      return { ok: true, dbPath, routines: listBotRoutines(dbPath, { botId: bot?.botId || '' }) };
    }

    if (operation === 'routine-run') {
      const routineId = argValue('--routine-id');
      const roomId = argValue('--room-id') || listBothubRooms(dbPath)[0]?.roomId;
      if (!routineId) return { ok: false, error: 'ROUTINE_ID_REQUIRED' };
      const { runBotRoutine } = await loadBothubEngine();
      const res = await runBotRoutine({ dbPath, roomId, routineId, inputPrompt: argValue('--text') || '' });
      const snapshot = queryBothubSnapshot(dbPath, { roomId, limit: 100 });
      return { ok: true, dbPath, ...res, snapshot };
    }

    if (operation === 'spaces') {
      return { ok: true, dbPath, spaces: listSpaceArtifacts(dbPath, argValue('--room-id') || '') };
    }

    if (operation === 'space-upsert') {
      const roomId = argValue('--room-id') || listBothubRooms(dbPath)[0]?.roomId;
      const items = parseJsonArg(argValue('--items-json'), '--items-json');
      const space = upsertSpaceArtifact(dbPath, {
        roomId,
        spaceId: argValue('--space-id') || undefined,
        title: argValue('--title') || argValue('--name') || '共享协作看板',
        kind: arg('--space-kind', 'PLAN_CHECKLIST'),
        content: argValue('--content') ?? argValue('--text') ?? undefined,
        ...(Array.isArray(items) ? { items } : {}),
        updatedBy: arg('--actor', 'local-owner')
      });
      return {
        ok: true,
        dbPath,
        space,
        spaces: listSpaceArtifacts(dbPath, roomId),
        snapshot: queryBothubSnapshot(dbPath, { roomId, limit: Number(argValue('--limit') || 100) })
      };
    }

    if (operation === 'pact') {
      const roomId = argValue('--room-id') || listBothubRooms(dbPath)[0]?.roomId;
      const topic = argValue('--text') || argValue('--title') || argValue('--prompt') || '';
      const participantBotIds = parseListArg(argValue('--bot-ids')) || [];
      const { runBotCoordinationPact } = await loadBothubEngine();
      const res = await runBotCoordinationPact({
        dbPath,
        configPath,
        roomId,
        topic,
        participantBotIds,
        offlineMode
      });
      const snapshot = queryBothubSnapshot(dbPath, { roomId, limit: 100 });
      return { ok: true, dbPath, ...res, snapshot };
    }

    if (operation === 'checkins') {
      return {
        ok: true,
        dbPath,
        checkins: listApprovalCheckins(dbPath, {
          roomId: argValue('--room-id') || '',
          status: argValue('--status') || ''
        })
      };
    }

    if (operation === 'approve' || operation === 'reject') {
      const checkinId = argValue('--checkin-id');
      if (!checkinId) return { ok: false, error: 'CHECKIN_ID_REQUIRED' };
      const { resolveBothubCheckin } = await loadBothubEngine();
      const res = await resolveBothubCheckin({
        dbPath,
        configPath,
        checkinId,
        approved: operation === 'approve',
        reviewerId: arg('--actor', 'local-owner'),
        note: argValue('--reason') || argValue('--text') || '',
        offlineMode
      });
      const roomId = res.checkin?.roomId || argValue('--room-id') || '';
      const snapshot = queryBothubSnapshot(dbPath, { roomId, limit: 100 });
      return { ok: true, dbPath, ...res, snapshot };
    }

    if (operation === 'poll-external') {
      const { pollBothubWechatOnce } = await loadBothubChannels();
      const result = await pollBothubWechatOnce({ dbPath, configPath, offlineMode });
      const snapshot = queryBothubSnapshot(dbPath, { roomId: argValue('--room-id') || '', limit: 100 });
      return { ok: result.ok !== false, dbPath, poll: result, ...snapshot };
    }

    return { ok: false, error: `BOTHUB_OPERATION_INVALID:${operation}` };
  } catch (error) {
    if (error instanceof BothubStoreError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}
