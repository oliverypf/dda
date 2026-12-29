// Durable SQLite state store for DDA BotHub:
// - Persistent specialized bots (Grok Bot / OpenAI Dot / Meta Muse roles)
// - Scoped memories (PRIVATE_1ON1 vs SHARED_PUBLIC with shareable field tags)
// - Teach-a-Task reusable Routines
// - Multi-human + multi-bot DIRECT / GROUP rooms with invite codes & external bindings
// - Room message stream with @mention & handoff lineage metadata
// - Meta Muse shareable Spaces (checklists, notes, decision logs, schedule boards)
// - Human-in-the-Loop approval check-ins & Muse Network privacy-scoped coordination pacts
//
// Uses Node 24 built-in node:sqlite (DatabaseSync) with STRICT tables and WAL mode.
// Every call opens and closes its handle in try/finally to avoid Windows EBUSY locks.

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPlatformPaths } from './platform/paths.mjs';
import { persistJsonFile, readPersistentJsonFile } from './persistent-json-store.mjs';

export const BOTHUB_SCHEMA_VERSION = '1.0';
export const MAX_BOTS_PER_ROOM = 6;
export const MAX_CUSTOM_BOTS = 32;
export const DEFAULT_MAX_HANDOFF_DEPTH = 3;
export const MAX_HANDOFF_DEPTH_LIMIT = 5;
export const BOTHUB_SELF_ECHO_MARKER = '<!-- dda-bothub -->';
export const DEFAULT_TEAM_ROOM_ID = 'room-team-hub';

export const BOT_STATUSES = Object.freeze(['IDLE', 'WORKING', 'WAITING_APPROVAL', 'PAUSED']);
export const BOT_ROOM_KINDS = Object.freeze(['DIRECT', 'GROUP']);
export const BOT_HANDOFF_POLICIES = Object.freeze(['auto', 'mention_only', 'ask_before_handoff']);
export const BOT_MEMORY_SCOPES = Object.freeze(['PRIVATE_1ON1', 'SHARED_PUBLIC']);
export const BOT_SPACE_KINDS = Object.freeze(['PLAN_CHECKLIST', 'SHARED_NOTES', 'DECISION_LOG', 'SCHEDULE_BOARD']);
export const BOT_CHECKIN_STATUSES = Object.freeze(['PENDING', 'APPROVED', 'REJECTED']);
export const BOT_CHECKIN_KINDS = Object.freeze(['ROUTINE_SIDE_EFFECT', 'BOT_HANDOFF', 'EXTERNAL_ACTION']);

const BOT_HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,31}$/u;

export class BothubStoreError extends Error {
  constructor(code, message = '') {
    super(message ? `${code}:${message}` : code);
    this.name = 'BothubStoreError';
    this.code = code;
  }
}

export const defaultBothubConfigPath = (env = process.env) => createPlatformPaths(env).bothubConfigPath();
export const defaultBothubDbPath = (env = process.env) => createPlatformPaths(env).bothubDbPath();

export const normalizeBotHandle = (raw) => {
  let clean = String(raw ?? '').trim().toLowerCase();
  while (clean.startsWith('@')) clean = clean.slice(1);
  clean = clean.replace(/[^a-z0-9_-]+/gu, '-').replace(/^[-_]+|[-_]+$/gu, '').slice(0, 32);
  return BOT_HANDLE_RE.test(clean) ? clean : '';
};

export const createDefaultBotPrivacyPolicy = () => ({
  isolatePrivateMemoryInGroups: true,
  redactSecretsInHandoffs: true,
  shareableFields: ['availability', 'public_summary', 'space_artifacts', 'action_items'],
  requireApprovalForSideEffects: true
});

export const createDefaultBothubConfig = () => ({
  schemaVersion: BOTHUB_SCHEMA_VERSION,
  enabled: true,
  defaultModel: '',
  defaultReasoningEffort: 'auto',
  offlineResponderFallback: true,
  defaultHandoffPolicy: 'auto',
  defaultMaxHandoffDepth: DEFAULT_MAX_HANDOFF_DEPTH,
  isolatePrivateMemoryInGroups: true,
  redactSecretsInHandoffs: true,
  requireApprovalForSideEffects: true,
  wechatBridge: {
    enabled: true,
    defaultRoomId: DEFAULT_TEAM_ROOM_ID,
    requireMentionInGroups: true,
    autoReply: true
  },
  updatedAtMs: 0
});

export const createBuiltinBotProfiles = (nowMs = Date.now()) => {
  const ts = Number(nowMs) > 0 ? Math.floor(Number(nowMs)) : Date.now();
  return [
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
};

const safeJsonParse = (raw, fallback) => {
  if (typeof raw !== 'string' || !raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
};

const normalizeStringList = (raw, maxItems = 32) => {
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/[,，;\n]+/u) : []);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const clean = String(item ?? '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
};

const normalizePrivacyPolicy = (raw) => {
  const defaults = createDefaultBotPrivacyPolicy();
  if (!raw || typeof raw !== 'object') return defaults;
  return {
    isolatePrivateMemoryInGroups: raw.isolatePrivateMemoryInGroups !== false,
    redactSecretsInHandoffs: raw.redactSecretsInHandoffs !== false,
    shareableFields: Array.isArray(raw.shareableFields) && raw.shareableFields.length > 0
      ? normalizeStringList(raw.shareableFields, 24)
      : defaults.shareableFields,
    requireApprovalForSideEffects: raw.requireApprovalForSideEffects !== false
  };
};

const makeShortId = (prefix) => `${prefix}-${randomUUID().replace(/-/gu, '').slice(0, 10)}`;
const makeInviteCode = () => `INV-${randomUUID().replace(/-/gu, '').slice(0, 6).toUpperCase()}`;
const makeShareToken = () => `spc_${randomUUID().replace(/-/gu, '').slice(0, 12)}`;

export async function loadBothubConfig(configPath = defaultBothubConfigPath()) {
  const defaults = createDefaultBothubConfig();
  if (!configPath) return defaults;
  const loaded = await readPersistentJsonFile(configPath, defaults).catch(() => defaults);
  return {
    ...defaults,
    ...(loaded && typeof loaded === 'object' ? loaded : {}),
    wechatBridge: {
      ...defaults.wechatBridge,
      ...(loaded?.wechatBridge && typeof loaded.wechatBridge === 'object' ? loaded.wechatBridge : {})
    }
  };
}

export async function saveBothubConfig(configPath = defaultBothubConfigPath(), patch = {}) {
  const current = await loadBothubConfig(configPath);
  const nextPolicy = patch.defaultHandoffPolicy && BOT_HANDOFF_POLICIES.includes(patch.defaultHandoffPolicy)
    ? patch.defaultHandoffPolicy
    : current.defaultHandoffPolicy;
  const nextDepth = patch.defaultMaxHandoffDepth !== undefined
    ? Math.max(1, Math.min(MAX_HANDOFF_DEPTH_LIMIT, Math.floor(Number(patch.defaultMaxHandoffDepth) || DEFAULT_MAX_HANDOFF_DEPTH)))
    : current.defaultMaxHandoffDepth;
  const next = {
    ...current,
    ...(patch.enabled !== undefined ? { enabled: Boolean(patch.enabled) } : {}),
    ...(patch.defaultModel !== undefined ? { defaultModel: String(patch.defaultModel ?? '').trim() } : {}),
    ...(patch.defaultReasoningEffort !== undefined ? { defaultReasoningEffort: String(patch.defaultReasoningEffort ?? 'auto').trim() || 'auto' } : {}),
    ...(patch.offlineResponderFallback !== undefined ? { offlineResponderFallback: Boolean(patch.offlineResponderFallback) } : {}),
    defaultHandoffPolicy: nextPolicy,
    defaultMaxHandoffDepth: nextDepth,
    ...(patch.isolatePrivateMemoryInGroups !== undefined ? { isolatePrivateMemoryInGroups: Boolean(patch.isolatePrivateMemoryInGroups) } : {}),
    ...(patch.redactSecretsInHandoffs !== undefined ? { redactSecretsInHandoffs: Boolean(patch.redactSecretsInHandoffs) } : {}),
    ...(patch.requireApprovalForSideEffects !== undefined ? { requireApprovalForSideEffects: Boolean(patch.requireApprovalForSideEffects) } : {}),
    wechatBridge: {
      ...current.wechatBridge,
      ...(patch.wechatBridge && typeof patch.wechatBridge === 'object' ? patch.wechatBridge : {})
    },
    updatedAtMs: Date.now()
  };
  await persistJsonFile(configPath, next);
  return next;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS bh_bots (
  bot_id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  avatar_badge TEXT NOT NULL,
  role_title TEXT NOT NULL,
  system_prompt TEXT NOT NULL,
  specialty_keywords_json TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  model TEXT NOT NULL,
  reasoning_effort TEXT NOT NULL,
  allowed_capabilities_json TEXT NOT NULL,
  allowed_connectors_json TEXT NOT NULL,
  builtin INTEGER NOT NULL,
  enabled INTEGER NOT NULL,
  status TEXT NOT NULL,
  privacy_json TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bh_bot_memories (
  memory_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  scope TEXT NOT NULL,
  field_tag TEXT NOT NULL,
  content TEXT NOT NULL,
  source_room_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bh_routines (
  routine_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  demonstration_text TEXT NOT NULL,
  trigger_phrases_json TEXT NOT NULL,
  steps_json TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  run_count INTEGER NOT NULL,
  last_run_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bh_rooms (
  room_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  human_members_json TEXT NOT NULL,
  bot_ids_json TEXT NOT NULL,
  handoff_policy TEXT NOT NULL,
  max_handoff_depth INTEGER NOT NULL,
  invite_code TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  external_bindings_json TEXT NOT NULL,
  last_message_preview TEXT NOT NULL,
  message_count INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bh_room_messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id TEXT NOT NULL UNIQUE,
  room_id TEXT NOT NULL,
  sender_kind TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  sender_name TEXT NOT NULL,
  sender_handle TEXT NOT NULL,
  text TEXT NOT NULL,
  mentions_json TEXT NOT NULL,
  reply_to_message_id TEXT NOT NULL,
  handoff_from_bot_id TEXT NOT NULL,
  handoff_depth INTEGER NOT NULL,
  routine_id TEXT NOT NULL,
  space_artifact_id TEXT NOT NULL,
  checkin_id TEXT NOT NULL,
  redacted INTEGER NOT NULL,
  external_channel TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_bh_messages_room ON bh_room_messages (room_id, seq);

CREATE TABLE IF NOT EXISTS bh_space_artifacts (
  space_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  items_json TEXT NOT NULL,
  share_token TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_by TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bh_approval_checkins (
  checkin_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  bot_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  pending_payload_json TEXT NOT NULL,
  requested_by TEXT NOT NULL,
  reviewed_by TEXT NOT NULL,
  review_note TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS bh_coordination_pacts (
  pact_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  topic TEXT NOT NULL,
  participant_bot_ids_json TEXT NOT NULL,
  shared_fields_json TEXT NOT NULL,
  turns_json TEXT NOT NULL,
  outcome_summary TEXT NOT NULL,
  space_artifact_id TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
) STRICT;
`;

const rowToBot = (row) => (row ? {
  botId: row.bot_id,
  handle: row.handle,
  name: row.name,
  avatarBadge: row.avatar_badge,
  roleTitle: row.role_title,
  systemPrompt: row.system_prompt,
  specialtyKeywords: safeJsonParse(row.specialty_keywords_json, []),
  workspacePath: row.workspace_path,
  model: row.model,
  reasoningEffort: row.reasoning_effort,
  allowedCapabilities: safeJsonParse(row.allowed_capabilities_json, []),
  allowedConnectors: safeJsonParse(row.allowed_connectors_json, []),
  builtin: row.builtin === 1,
  enabled: row.enabled === 1,
  status: row.status,
  privacyPolicy: normalizePrivacyPolicy(safeJsonParse(row.privacy_json, {})),
  createdAtMs: Number(row.created_at_ms),
  updatedAtMs: Number(row.updated_at_ms)
} : null);

const rowToMemory = (row) => (row ? {
  memoryId: row.memory_id,
  botId: row.bot_id,
  scope: row.scope,
  fieldTag: row.field_tag,
  content: row.content,
  sourceRoomId: row.source_room_id,
  createdBy: row.created_by,
  createdAtMs: Number(row.created_at_ms)
} : null);

const rowToRoutine = (row) => (row ? {
  routineId: row.routine_id,
  botId: row.bot_id,
  title: row.title,
  description: row.description,
  demonstrationText: row.demonstration_text,
  triggerPhrases: safeJsonParse(row.trigger_phrases_json, []),
  steps: safeJsonParse(row.steps_json, []),
  enabled: row.enabled === 1,
  runCount: Number(row.run_count),
  lastRunAtMs: Number(row.last_run_at_ms),
  createdAtMs: Number(row.created_at_ms),
  updatedAtMs: Number(row.updated_at_ms)
} : null);

const rowToRoom = (row) => (row ? {
  roomId: row.room_id,
  kind: row.kind,
  title: row.title,
  description: row.description,
  humanMembers: safeJsonParse(row.human_members_json, []),
  botIds: safeJsonParse(row.bot_ids_json, []),
  handoffPolicy: row.handoff_policy,
  maxHandoffDepth: Number(row.max_handoff_depth),
  inviteCode: row.invite_code,
  workspacePath: row.workspace_path,
  externalBindings: safeJsonParse(row.external_bindings_json, []),
  lastMessagePreview: row.last_message_preview,
  messageCount: Number(row.message_count),
  createdAtMs: Number(row.created_at_ms),
  updatedAtMs: Number(row.updated_at_ms)
} : null);

const rowToMessage = (row) => (row ? {
  messageId: row.message_id,
  roomId: row.room_id,
  senderKind: row.sender_kind,
  senderId: row.sender_id,
  senderName: row.sender_name,
  senderHandle: row.sender_handle,
  text: row.text,
  mentions: safeJsonParse(row.mentions_json, []),
  replyToMessageId: row.reply_to_message_id,
  handoffFromBotId: row.handoff_from_bot_id,
  handoffDepth: Number(row.handoff_depth),
  routineId: row.routine_id,
  spaceArtifactId: row.space_artifact_id,
  checkinId: row.checkin_id,
  redacted: row.redacted === 1,
  externalChannel: row.external_channel,
  createdAtMs: Number(row.created_at_ms)
} : null);

const rowToSpace = (row) => (row ? {
  spaceId: row.space_id,
  roomId: row.room_id,
  title: row.title,
  kind: row.kind,
  content: row.content,
  items: safeJsonParse(row.items_json, []),
  shareToken: row.share_token,
  version: Number(row.version),
  updatedBy: row.updated_by,
  createdAtMs: Number(row.created_at_ms),
  updatedAtMs: Number(row.updated_at_ms)
} : null);

const rowToCheckin = (row) => (row ? {
  checkinId: row.checkin_id,
  roomId: row.room_id,
  botId: row.bot_id,
  kind: row.kind,
  status: row.status,
  title: row.title,
  summary: row.summary,
  pendingPayloadJson: row.pending_payload_json,
  requestedBy: row.requested_by,
  reviewedBy: row.reviewed_by,
  reviewNote: row.review_note,
  createdAtMs: Number(row.created_at_ms),
  updatedAtMs: Number(row.updated_at_ms)
} : null);

const rowToPact = (row) => (row ? {
  pactId: row.pact_id,
  roomId: row.room_id,
  topic: row.topic,
  participantBotIds: safeJsonParse(row.participant_bot_ids_json, []),
  sharedFields: safeJsonParse(row.shared_fields_json, []),
  turns: safeJsonParse(row.turns_json, []),
  outcomeSummary: row.outcome_summary,
  spaceArtifactId: row.space_artifact_id,
  status: row.status,
  createdAtMs: Number(row.created_at_ms)
} : null);

function seedDatabaseInPlace(db, nowMs = Date.now()) {
  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM bh_bots').get();
  if (Number(countRow?.cnt ?? 0) > 0) return;

  const bots = createBuiltinBotProfiles(nowMs);
  const insertBot = db.prepare(`
    INSERT INTO bh_bots (
      bot_id, handle, name, avatar_badge, role_title, system_prompt,
      specialty_keywords_json, workspace_path, model, reasoning_effort,
      allowed_capabilities_json, allowed_connectors_json, builtin, enabled,
      status, privacy_json, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const bot of bots) {
    insertBot.run(
      bot.botId,
      bot.handle,
      bot.name,
      bot.avatarBadge,
      bot.roleTitle,
      bot.systemPrompt,
      JSON.stringify(bot.specialtyKeywords),
      bot.workspacePath,
      bot.model,
      bot.reasoningEffort,
      JSON.stringify(bot.allowedCapabilities),
      JSON.stringify(bot.allowedConnectors),
      bot.builtin ? 1 : 0,
      bot.enabled ? 1 : 0,
      bot.status,
      JSON.stringify(bot.privacyPolicy),
      bot.createdAtMs,
      bot.updatedAtMs
    );
  }

  const roomCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM bh_rooms').get()?.cnt ?? 0);
  if (roomCount === 0) {
    const ownerMember = {
      actorId: 'local-owner',
      displayName: '我',
      handle: 'owner',
      role: 'owner',
      joinedAtMs: nowMs
    };
    db.prepare(`
      INSERT INTO bh_rooms (
        room_id, kind, title, description, human_members_json, bot_ids_json,
        handoff_policy, max_handoff_depth, invite_code, workspace_path,
        external_bindings_json, last_message_preview, message_count,
        created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      DEFAULT_TEAM_ROOM_ID,
      'GROUP',
      'DDA 智能体协作群',
      '融合 Grok Bot（专职多 Bot 接力 + 流程教学）、OpenAI Dot（常驻上下文 + 群聊隐私隔离）与 Meta Muse（共享 Space + 跨 Bot 隐私协调）。',
      JSON.stringify([ownerMember]),
      JSON.stringify(bots.map((b) => b.botId)),
      'auto',
      DEFAULT_MAX_HANDOFF_DEPTH,
      makeInviteCode(),
      '',
      JSON.stringify([]),
      '欢迎使用 BotHub 协作群！可用 @dot @grok-ops @muse @reviewer @all 协作，或输入 /help 查看指令。',
      1,
      nowMs,
      nowMs
    );

    db.prepare(`
      INSERT INTO bh_room_messages (
        message_id, room_id, sender_kind, sender_id, sender_name, sender_handle,
        text, mentions_json, reply_to_message_id, handoff_from_bot_id,
        handoff_depth, routine_id, space_artifact_id, checkin_id, redacted,
        external_channel, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'msg-welcome-hub',
      DEFAULT_TEAM_ROOM_ID,
      'SYSTEM',
      'system',
      'BotHub 系统',
      'system',
      '欢迎来到 DDA 智能体协作群！本群已挂载 @dot、@grok-ops、@muse、@reviewer 四个常驻智能体，默认开启“群聊私密记忆隔离”与“副作用人工确认（Human-in-the-Loop）”。',
      JSON.stringify([]),
      '',
      '',
      0,
      '',
      'space-welcome-board',
      '',
      0,
      '',
      nowMs
    );

    db.prepare(`
      INSERT INTO bh_space_artifacts (
        space_id, room_id, title, kind, content, items_json, share_token,
        version, updated_by, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'space-welcome-board',
      DEFAULT_TEAM_ROOM_ID,
      '团队协作任务看板',
      'PLAN_CHECKLIST',
      '所有成员与常驻 Bot 共同维护的共享协作空间（Meta Muse Spaces 风格）。',
      JSON.stringify([
        { itemId: 'item-1', text: '在群内 @dot 拆解当前项目开发计划', done: false, ownerHandle: 'dot' },
        { itemId: 'item-2', text: '使用 /teach 教 @grok-ops 一项日常简报流程', done: false, ownerHandle: 'grok-ops' },
        { itemId: 'item-3', text: '点击发起跨 Bot 协调契约（Pact）汇总公开结论', done: false, ownerHandle: 'muse' }
      ]),
      makeShareToken(),
      1,
      'muse',
      nowMs,
      nowMs
    );
  }
}

export function withBothubDb(dbPath, fn) {
  const target = dbPath || defaultBothubDbPath();
  if (!target) throw new BothubStoreError('BOTHUB_DB_PATH_MISSING', 'Cannot resolve bothub sqlite path');
  mkdirSync(dirname(target), { recursive: true });
  const db = new DatabaseSync(target);
  try {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(SCHEMA_SQL);
    seedDatabaseInPlace(db);
    return fn(db);
  } finally {
    db.close();
  }
}

export function ensureBothubSeeded(dbPath = defaultBothubDbPath()) {
  return withBothubDb(dbPath, () => true);
}

export function listBothubBots(dbPath = defaultBothubDbPath()) {
  return withBothubDb(dbPath, (db) =>
    db.prepare('SELECT * FROM bh_bots ORDER BY builtin DESC, created_at_ms ASC').all().map(rowToBot)
  );
}

export function getBothubBot(dbPath = defaultBothubDbPath(), botIdOrHandle = '') {
  const key = String(botIdOrHandle ?? '').trim();
  if (!key) return null;
  const normHandle = normalizeBotHandle(key);
  return withBothubDb(dbPath, (db) => {
    let row = db.prepare('SELECT * FROM bh_bots WHERE bot_id = ?').get(key);
    if (!row && normHandle) {
      row = db.prepare('SELECT * FROM bh_bots WHERE lower(handle) = ?').get(normHandle);
    }
    return rowToBot(row);
  });
}

export function upsertBothubBot(dbPath = defaultBothubDbPath(), input = {}, nowMs = Date.now()) {
  return withBothubDb(dbPath, (db) => {
    const existingRow = input.botId
      ? db.prepare('SELECT * FROM bh_bots WHERE bot_id = ?').get(String(input.botId))
      : null;
    const handle = normalizeBotHandle(input.handle || existingRow?.handle || input.name || '');
    if (!handle) {
      throw new BothubStoreError('BOT_HANDLE_INVALID', 'Bot handle must match ^[a-z0-9][a-z0-9_-]{1,31}$');
    }
    if (!existingRow) {
      const customCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM bh_bots WHERE builtin = 0').get()?.cnt ?? 0);
      if (customCount >= MAX_CUSTOM_BOTS) {
        throw new BothubStoreError('BOT_LIMIT_REACHED', `Custom bot limit (${MAX_CUSTOM_BOTS}) reached`);
      }
      const dup = db.prepare('SELECT bot_id FROM bh_bots WHERE lower(handle) = ?').get(handle);
      if (dup) {
        throw new BothubStoreError('BOT_HANDLE_EXISTS', `Handle @${handle} is already in use`);
      }
    }
    const existing = rowToBot(existingRow);
    const botId = existing?.botId || (String(input.botId || '').trim() || makeShortId('bot'));
    const name = String(input.name ?? existing?.name ?? `@${handle}`).trim() || `@${handle}`;
    const avatarBadge = String(input.avatarBadge ?? existing?.avatarBadge ?? handle.slice(0, 2)).trim().toUpperCase().slice(0, 2) || 'BT';
    const roleTitle = String(input.roleTitle ?? existing?.roleTitle ?? 'Specialized Assistant').trim();
    const systemPrompt = String(input.systemPrompt ?? existing?.systemPrompt ?? `你是常驻智能体 @${handle}。`).trim();
    const specialtyKeywords = input.specialtyKeywords !== undefined
      ? normalizeStringList(input.specialtyKeywords, 32)
      : (existing?.specialtyKeywords ?? [handle]);
    const workspacePath = input.workspacePath !== undefined ? String(input.workspacePath ?? '').trim() : (existing?.workspacePath ?? '');
    const model = input.model !== undefined ? String(input.model ?? '').trim() : (existing?.model ?? '');
    const reasoningEffort = input.reasoningEffort !== undefined ? String(input.reasoningEffort ?? 'auto').trim() || 'auto' : (existing?.reasoningEffort ?? 'auto');
    const allowedCapabilities = input.allowedCapabilities !== undefined
      ? normalizeStringList(input.allowedCapabilities, 24)
      : (existing?.allowedCapabilities ?? ['file.read']);
    const allowedConnectors = input.allowedConnectors !== undefined
      ? normalizeStringList(input.allowedConnectors, 24)
      : (existing?.allowedConnectors ?? []);
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled ?? true);
    const status = input.status && BOT_STATUSES.includes(input.status) ? input.status : (existing?.status ?? 'IDLE');
    const privacyPolicy = input.privacyPolicy
      ? normalizePrivacyPolicy({ ...(existing?.privacyPolicy ?? createDefaultBotPrivacyPolicy()), ...input.privacyPolicy })
      : (existing?.privacyPolicy ?? createDefaultBotPrivacyPolicy());
    const createdAtMs = existing?.createdAtMs ?? nowMs;
    const builtin = existing?.builtin ? 1 : 0;

    if (existing) {
      db.prepare(`
        UPDATE bh_bots SET
          handle = ?, name = ?, avatar_badge = ?, role_title = ?, system_prompt = ?,
          specialty_keywords_json = ?, workspace_path = ?, model = ?, reasoning_effort = ?,
          allowed_capabilities_json = ?, allowed_connectors_json = ?, enabled = ?,
          status = ?, privacy_json = ?, updated_at_ms = ?
        WHERE bot_id = ?
      `).run(
        handle, name, avatarBadge, roleTitle, systemPrompt,
        JSON.stringify(specialtyKeywords), workspacePath, model, reasoningEffort,
        JSON.stringify(allowedCapabilities), JSON.stringify(allowedConnectors), enabled ? 1 : 0,
        status, JSON.stringify(privacyPolicy), nowMs, botId
      );
    } else {
      db.prepare(`
        INSERT INTO bh_bots (
          bot_id, handle, name, avatar_badge, role_title, system_prompt,
          specialty_keywords_json, workspace_path, model, reasoning_effort,
          allowed_capabilities_json, allowed_connectors_json, builtin, enabled,
          status, privacy_json, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        botId, handle, name, avatarBadge, roleTitle, systemPrompt,
        JSON.stringify(specialtyKeywords), workspacePath, model, reasoningEffort,
        JSON.stringify(allowedCapabilities), JSON.stringify(allowedConnectors), builtin, enabled ? 1 : 0,
        status, JSON.stringify(privacyPolicy), createdAtMs, nowMs
      );
    }
    return rowToBot(db.prepare('SELECT * FROM bh_bots WHERE bot_id = ?').get(botId));
  });
}

export function setBothubBotStatus(dbPath = defaultBothubDbPath(), botId, status, nowMs = Date.now()) {
  if (!BOT_STATUSES.includes(status)) {
    throw new BothubStoreError('BOT_STATUS_INVALID', `Unsupported status ${status}`);
  }
  return withBothubDb(dbPath, (db) => {
    db.prepare('UPDATE bh_bots SET status = ?, updated_at_ms = ? WHERE bot_id = ?').run(status, nowMs, String(botId));
    return rowToBot(db.prepare('SELECT * FROM bh_bots WHERE bot_id = ?').get(String(botId)));
  });
}

export function deleteBothubBot(dbPath = defaultBothubDbPath(), botId) {
  return withBothubDb(dbPath, (db) => {
    const existing = rowToBot(db.prepare('SELECT * FROM bh_bots WHERE bot_id = ?').get(String(botId)));
    if (!existing) return { ok: false, error: 'BOT_NOT_FOUND' };
    if (existing.builtin) {
      throw new BothubStoreError('BOT_BUILTIN_PROTECTED', 'Built-in bots cannot be deleted; disable instead');
    }
    db.prepare('DELETE FROM bh_bots WHERE bot_id = ?').run(existing.botId);
    const rooms = db.prepare('SELECT * FROM bh_rooms').all().map(rowToRoom);
    for (const room of rooms) {
      if (room.botIds.includes(existing.botId)) {
        const nextIds = room.botIds.filter((id) => id !== existing.botId);
        db.prepare('UPDATE bh_rooms SET bot_ids_json = ? WHERE room_id = ?').run(JSON.stringify(nextIds), room.roomId);
      }
    }
    return { ok: true, deletedBotId: existing.botId };
  });
}

export function addBotMemoryNote(dbPath = defaultBothubDbPath(), input = {}, nowMs = Date.now()) {
  const scope = BOT_MEMORY_SCOPES.includes(input.scope) ? input.scope : 'SHARED_PUBLIC';
  const content = String(input.content ?? '').trim();
  if (!content) throw new BothubStoreError('MEMORY_CONTENT_REQUIRED', 'content cannot be empty');
  const botId = String(input.botId ?? '').trim();
  if (!botId) throw new BothubStoreError('BOT_ID_REQUIRED', 'botId is required');
  const memoryId = String(input.memoryId || makeShortId('bmem'));
  const fieldTag = String(input.fieldTag || (scope === 'PRIVATE_1ON1' ? 'private_note' : 'public_summary')).trim().toLowerCase();
  return withBothubDb(dbPath, (db) => {
    db.prepare(`
      INSERT INTO bh_bot_memories (
        memory_id, bot_id, scope, field_tag, content, source_room_id, created_by, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      memoryId,
      botId,
      scope,
      fieldTag,
      content,
      String(input.sourceRoomId ?? ''),
      String(input.createdBy ?? 'local-owner'),
      nowMs
    );
    return rowToMemory(db.prepare('SELECT * FROM bh_bot_memories WHERE memory_id = ?').get(memoryId));
  });
}

export function listBotMemoryNotes(dbPath = defaultBothubDbPath(), { botId = '', scope = '' } = {}) {
  return withBothubDb(dbPath, (db) => {
    const clauses = [];
    const params = [];
    if (botId) {
      clauses.push('bot_id = ?');
      params.push(String(botId));
    }
    if (scope && BOT_MEMORY_SCOPES.includes(scope)) {
      clauses.push('scope = ?');
      params.push(scope);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    return db.prepare(`SELECT * FROM bh_bot_memories ${where} ORDER BY created_at_ms DESC`).all(...params).map(rowToMemory);
  });
}

export function upsertBotRoutine(dbPath = defaultBothubDbPath(), input = {}, nowMs = Date.now()) {
  const botId = String(input.botId ?? '').trim();
  if (!botId) throw new BothubStoreError('BOT_ID_REQUIRED', 'botId is required');
  const title = String(input.title ?? '').trim();
  if (!title) throw new BothubStoreError('ROUTINE_TITLE_REQUIRED', 'title is required');
  const steps = Array.isArray(input.steps) ? input.steps : [];
  if (steps.length === 0) throw new BothubStoreError('ROUTINE_STEPS_REQUIRED', 'at least one step is required');
  return withBothubDb(dbPath, (db) => {
    const existing = input.routineId
      ? rowToRoutine(db.prepare('SELECT * FROM bh_routines WHERE routine_id = ?').get(String(input.routineId)))
      : null;
    const routineId = existing?.routineId || String(input.routineId || makeShortId('rtn'));
    const description = String(input.description ?? existing?.description ?? '').trim();
    const demonstrationText = String(input.demonstrationText ?? existing?.demonstrationText ?? '').trim();
    const triggerPhrases = input.triggerPhrases !== undefined
      ? normalizeStringList(input.triggerPhrases, 16)
      : (existing?.triggerPhrases ?? []);
    const enabled = input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled ?? true);
    if (existing) {
      db.prepare(`
        UPDATE bh_routines SET
          bot_id = ?, title = ?, description = ?, demonstration_text = ?,
          trigger_phrases_json = ?, steps_json = ?, enabled = ?, updated_at_ms = ?
        WHERE routine_id = ?
      `).run(
        botId, title, description, demonstrationText,
        JSON.stringify(triggerPhrases), JSON.stringify(steps), enabled ? 1 : 0, nowMs, routineId
      );
    } else {
      db.prepare(`
        INSERT INTO bh_routines (
          routine_id, bot_id, title, description, demonstration_text,
          trigger_phrases_json, steps_json, enabled, run_count, last_run_at_ms,
          created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        routineId, botId, title, description, demonstrationText,
        JSON.stringify(triggerPhrases), JSON.stringify(steps), enabled ? 1 : 0, 0, 0, nowMs, nowMs
      );
    }
    return rowToRoutine(db.prepare('SELECT * FROM bh_routines WHERE routine_id = ?').get(routineId));
  });
}

export function incrementRoutineRun(dbPath = defaultBothubDbPath(), routineId, nowMs = Date.now()) {
  return withBothubDb(dbPath, (db) => {
    db.prepare('UPDATE bh_routines SET run_count = run_count + 1, last_run_at_ms = ?, updated_at_ms = ? WHERE routine_id = ?')
      .run(nowMs, nowMs, String(routineId));
    return rowToRoutine(db.prepare('SELECT * FROM bh_routines WHERE routine_id = ?').get(String(routineId)));
  });
}

export function listBotRoutines(dbPath = defaultBothubDbPath(), { botId = '' } = {}) {
  return withBothubDb(dbPath, (db) => {
    if (botId) {
      return db.prepare('SELECT * FROM bh_routines WHERE bot_id = ? ORDER BY updated_at_ms DESC').all(String(botId)).map(rowToRoutine);
    }
    return db.prepare('SELECT * FROM bh_routines ORDER BY updated_at_ms DESC').all().map(rowToRoutine);
  });
}

export function getBotRoutine(dbPath = defaultBothubDbPath(), routineId) {
  return withBothubDb(dbPath, (db) =>
    rowToRoutine(db.prepare('SELECT * FROM bh_routines WHERE routine_id = ?').get(String(routineId)))
  );
}

export function createBothubRoom(dbPath = defaultBothubDbPath(), input = {}, nowMs = Date.now()) {
  return withBothubDb(dbPath, (db) => {
    const kind = input.kind === 'DIRECT' ? 'DIRECT' : 'GROUP';
    const rawBotIds = normalizeStringList(input.botIds, MAX_BOTS_PER_ROOM);
    if (rawBotIds.length === 0) {
      throw new BothubStoreError('ROOM_BOTS_REQUIRED', 'At least one bot is required in a room');
    }
    if (kind === 'GROUP' && rawBotIds.length > MAX_BOTS_PER_ROOM) {
      throw new BothubStoreError('ROOM_BOT_LIMIT_EXCEEDED', `A room supports at most ${MAX_BOTS_PER_ROOM} bots`);
    }
    const existingBotRows = db.prepare('SELECT bot_id, handle FROM bh_bots').all();
    const resolvedBotIds = [];
    for (const token of rawBotIds) {
      const norm = normalizeBotHandle(token);
      const match = existingBotRows.find((r) => r.bot_id === token || (norm && r.handle.toLowerCase() === norm));
      if (match && !resolvedBotIds.includes(match.bot_id)) {
        resolvedBotIds.push(match.bot_id);
      }
    }
    if (resolvedBotIds.length === 0) {
      throw new BothubStoreError('ROOM_BOTS_NOT_FOUND', 'None of the requested botIds/handles exist');
    }
    const finalBotIds = kind === 'DIRECT' ? [resolvedBotIds[0]] : resolvedBotIds.slice(0, MAX_BOTS_PER_ROOM);
    const roomId = String(input.roomId || makeShortId('room'));
    const title = String(input.title ?? '').trim() || (kind === 'DIRECT' ? '常驻 Bot 私聊' : '新建协作群聊');
    const description = String(input.description ?? '').trim();
    const humanMembers = Array.isArray(input.humanMembers) && input.humanMembers.length > 0
      ? input.humanMembers
      : [{
          actorId: String(input.creatorId || 'local-owner'),
          displayName: String(input.creatorName || '我'),
          handle: normalizeBotHandle(input.creatorHandle || 'owner') || 'owner',
          role: 'owner',
          joinedAtMs: nowMs
        }];
    const handoffPolicy = BOT_HANDOFF_POLICIES.includes(input.handoffPolicy) ? input.handoffPolicy : 'auto';
    const maxHandoffDepth = Math.max(1, Math.min(MAX_HANDOFF_DEPTH_LIMIT, Math.floor(Number(input.maxHandoffDepth) || DEFAULT_MAX_HANDOFF_DEPTH)));
    const inviteCode = String(input.inviteCode || makeInviteCode());
    const workspacePath = String(input.workspacePath ?? '').trim();
    const externalBindings = Array.isArray(input.externalBindings) ? input.externalBindings : [];

    db.prepare(`
      INSERT INTO bh_rooms (
        room_id, kind, title, description, human_members_json, bot_ids_json,
        handoff_policy, max_handoff_depth, invite_code, workspace_path,
        external_bindings_json, last_message_preview, message_count,
        created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      roomId, kind, title, description, JSON.stringify(humanMembers), JSON.stringify(finalBotIds),
      handoffPolicy, maxHandoffDepth, inviteCode, workspacePath,
      JSON.stringify(externalBindings), '', 0, nowMs, nowMs
    );
    return rowToRoom(db.prepare('SELECT * FROM bh_rooms WHERE room_id = ?').get(roomId));
  });
}

export function listBothubRooms(dbPath = defaultBothubDbPath()) {
  return withBothubDb(dbPath, (db) =>
    db.prepare('SELECT * FROM bh_rooms ORDER BY updated_at_ms DESC').all().map(rowToRoom)
  );
}

export function getBothubRoom(dbPath = defaultBothubDbPath(), roomId) {
  return withBothubDb(dbPath, (db) =>
    rowToRoom(db.prepare('SELECT * FROM bh_rooms WHERE room_id = ?').get(String(roomId)))
  );
}

export function updateBothubRoom(dbPath = defaultBothubDbPath(), roomId, patch = {}, nowMs = Date.now()) {
  return withBothubDb(dbPath, (db) => {
    const existing = rowToRoom(db.prepare('SELECT * FROM bh_rooms WHERE room_id = ?').get(String(roomId)));
    if (!existing) throw new BothubStoreError('ROOM_NOT_FOUND', `Room ${roomId} not found`);
    let nextBotIds = existing.botIds;
    if (patch.botIds !== undefined) {
      const requested = normalizeStringList(patch.botIds, MAX_BOTS_PER_ROOM);
      const botRows = db.prepare('SELECT bot_id, handle FROM bh_bots').all();
      const resolved = [];
      for (const token of requested) {
        const norm = normalizeBotHandle(token);
        const match = botRows.find((r) => r.bot_id === token || (norm && r.handle.toLowerCase() === norm));
        if (match && !resolved.includes(match.bot_id)) resolved.push(match.bot_id);
      }
      if (resolved.length === 0) throw new BothubStoreError('ROOM_BOTS_REQUIRED', 'Room must retain at least 1 bot');
      nextBotIds = existing.kind === 'DIRECT' ? [resolved[0]] : resolved.slice(0, MAX_BOTS_PER_ROOM);
    }
    const nextPolicy = patch.handoffPolicy && BOT_HANDOFF_POLICIES.includes(patch.handoffPolicy)
      ? patch.handoffPolicy
      : existing.handoffPolicy;
    const nextDepth = patch.maxHandoffDepth !== undefined
      ? Math.max(1, Math.min(MAX_HANDOFF_DEPTH_LIMIT, Math.floor(Number(patch.maxHandoffDepth) || existing.maxHandoffDepth)))
      : existing.maxHandoffDepth;
    const nextMembers = Array.isArray(patch.humanMembers) ? patch.humanMembers : existing.humanMembers;
    const nextBindings = Array.isArray(patch.externalBindings) ? patch.externalBindings : existing.externalBindings;
    const nextTitle = patch.title !== undefined ? (String(patch.title).trim() || existing.title) : existing.title;
    const nextDesc = patch.description !== undefined ? String(patch.description).trim() : existing.description;
    const nextWs = patch.workspacePath !== undefined ? String(patch.workspacePath).trim() : existing.workspacePath;

    db.prepare(`
      UPDATE bh_rooms SET
        title = ?, description = ?, human_members_json = ?, bot_ids_json = ?,
        handoff_policy = ?, max_handoff_depth = ?, workspace_path = ?,
        external_bindings_json = ?, updated_at_ms = ?
      WHERE room_id = ?
    `).run(
      nextTitle, nextDesc, JSON.stringify(nextMembers), JSON.stringify(nextBotIds),
      nextPolicy, nextDepth, nextWs, JSON.stringify(nextBindings), nowMs, existing.roomId
    );
    return rowToRoom(db.prepare('SELECT * FROM bh_rooms WHERE room_id = ?').get(existing.roomId));
  });
}

export function addHumanMemberToRoom(dbPath = defaultBothubDbPath(), roomId, member = {}, nowMs = Date.now()) {
  const actorId = String(member.actorId || makeShortId('human')).trim();
  const displayName = String(member.displayName || member.name || actorId).trim();
  const handle = normalizeBotHandle(member.handle || displayName || actorId) || actorId.slice(0, 16).toLowerCase();
  const role = String(member.role || 'member').trim() || 'member';
  return withBothubDb(dbPath, (db) => {
    const existing = rowToRoom(db.prepare('SELECT * FROM bh_rooms WHERE room_id = ?').get(String(roomId)));
    if (!existing) throw new BothubStoreError('ROOM_NOT_FOUND', `Room ${roomId} not found`);
    const members = [...existing.humanMembers];
    const idx = members.findIndex((m) => m.actorId === actorId);
    const entry = { actorId, displayName, handle, role, joinedAtMs: nowMs };
    if (idx >= 0) members[idx] = { ...members[idx], displayName, handle };
    else members.push(entry);
    db.prepare('UPDATE bh_rooms SET human_members_json = ?, updated_at_ms = ? WHERE room_id = ?')
      .run(JSON.stringify(members), nowMs, existing.roomId);
    return {
      room: rowToRoom(db.prepare('SELECT * FROM bh_rooms WHERE room_id = ?').get(existing.roomId)),
      member: entry
    };
  });
}

export function appendBothubMessage(dbPath = defaultBothubDbPath(), input = {}, nowMs = Date.now()) {
  const roomId = String(input.roomId ?? '').trim();
  if (!roomId) throw new BothubStoreError('ROOM_ID_REQUIRED', 'roomId is required');
  const messageId = String(input.messageId || makeShortId('msg'));
  const text = String(input.text ?? '');
  const preview = text.replace(/\s+/gu, ' ').trim().slice(0, 120);
  return withBothubDb(dbPath, (db) => {
    db.prepare(`
      INSERT INTO bh_room_messages (
        message_id, room_id, sender_kind, sender_id, sender_name, sender_handle,
        text, mentions_json, reply_to_message_id, handoff_from_bot_id,
        handoff_depth, routine_id, space_artifact_id, checkin_id, redacted,
        external_channel, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      messageId,
      roomId,
      String(input.senderKind || 'HUMAN'),
      String(input.senderId || 'local-owner'),
      String(input.senderName || '我'),
      String(input.senderHandle || 'owner'),
      text,
      JSON.stringify(Array.isArray(input.mentions) ? input.mentions : []),
      String(input.replyToMessageId ?? ''),
      String(input.handoffFromBotId ?? ''),
      Number(input.handoffDepth || 0),
      String(input.routineId ?? ''),
      String(input.spaceArtifactId ?? ''),
      String(input.checkinId ?? ''),
      input.redacted ? 1 : 0,
      String(input.externalChannel ?? ''),
      nowMs
    );
    db.prepare('UPDATE bh_rooms SET last_message_preview = ?, message_count = message_count + 1, updated_at_ms = ? WHERE room_id = ?')
      .run(preview, nowMs, roomId);
    return rowToMessage(db.prepare('SELECT * FROM bh_room_messages WHERE message_id = ?').get(messageId));
  });
}

export function listBothubMessages(dbPath = defaultBothubDbPath(), roomId, limit = 100) {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)));
  return withBothubDb(dbPath, (db) => {
    const rows = db.prepare(`
      SELECT * FROM (
        SELECT * FROM bh_room_messages WHERE room_id = ? ORDER BY seq DESC LIMIT ?
      ) ORDER BY seq ASC
    `).all(String(roomId), safeLimit);
    return rows.map(rowToMessage);
  });
}

export function upsertSpaceArtifact(dbPath = defaultBothubDbPath(), input = {}, nowMs = Date.now()) {
  const roomId = String(input.roomId ?? '').trim();
  if (!roomId) throw new BothubStoreError('ROOM_ID_REQUIRED', 'roomId is required');
  const title = String(input.title ?? '').trim() || '共享协作空间';
  const kind = BOT_SPACE_KINDS.includes(input.kind) ? input.kind : 'PLAN_CHECKLIST';
  return withBothubDb(dbPath, (db) => {
    let existing = input.spaceId
      ? rowToSpace(db.prepare('SELECT * FROM bh_space_artifacts WHERE space_id = ?').get(String(input.spaceId)))
      : rowToSpace(db.prepare('SELECT * FROM bh_space_artifacts WHERE room_id = ? AND title = ?').get(roomId, title));
    const spaceId = existing?.spaceId || String(input.spaceId || makeShortId('space'));
    const content = input.content !== undefined ? String(input.content) : (existing?.content ?? '');
    const items = input.items !== undefined
      ? (Array.isArray(input.items) ? input.items : [])
      : (existing?.items ?? []);
    const updatedBy = String(input.updatedBy || 'muse');
    if (existing) {
      db.prepare(`
        UPDATE bh_space_artifacts SET
          title = ?, kind = ?, content = ?, items_json = ?,
          version = version + 1, updated_by = ?, updated_at_ms = ?
        WHERE space_id = ?
      `).run(title, kind, content, JSON.stringify(items), updatedBy, nowMs, spaceId);
    } else {
      db.prepare(`
        INSERT INTO bh_space_artifacts (
          space_id, room_id, title, kind, content, items_json, share_token,
          version, updated_by, created_at_ms, updated_at_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(spaceId, roomId, title, kind, content, JSON.stringify(items), makeShareToken(), 1, updatedBy, nowMs, nowMs);
    }
    return rowToSpace(db.prepare('SELECT * FROM bh_space_artifacts WHERE space_id = ?').get(spaceId));
  });
}

export function listSpaceArtifacts(dbPath = defaultBothubDbPath(), roomId = '') {
  return withBothubDb(dbPath, (db) => {
    if (roomId) {
      return db.prepare('SELECT * FROM bh_space_artifacts WHERE room_id = ? ORDER BY updated_at_ms DESC').all(String(roomId)).map(rowToSpace);
    }
    return db.prepare('SELECT * FROM bh_space_artifacts ORDER BY updated_at_ms DESC').all().map(rowToSpace);
  });
}

export function createApprovalCheckin(dbPath = defaultBothubDbPath(), input = {}, nowMs = Date.now()) {
  const checkinId = String(input.checkinId || makeShortId('chk'));
  const kind = BOT_CHECKIN_KINDS.includes(input.kind) ? input.kind : 'ROUTINE_SIDE_EFFECT';
  return withBothubDb(dbPath, (db) => {
    db.prepare(`
      INSERT INTO bh_approval_checkins (
        checkin_id, room_id, bot_id, kind, status, title, summary,
        pending_payload_json, requested_by, reviewed_by, review_note,
        created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, '', '', ?, ?)
    `).run(
      checkinId,
      String(input.roomId ?? ''),
      String(input.botId ?? ''),
      kind,
      String(input.title ?? '待人工确认操作'),
      String(input.summary ?? ''),
      JSON.stringify(input.pendingPayload ?? {}),
      String(input.requestedBy ?? ''),
      nowMs,
      nowMs
    );
    return rowToCheckin(db.prepare('SELECT * FROM bh_approval_checkins WHERE checkin_id = ?').get(checkinId));
  });
}

export function getApprovalCheckin(dbPath = defaultBothubDbPath(), checkinId) {
  return withBothubDb(dbPath, (db) =>
    rowToCheckin(db.prepare('SELECT * FROM bh_approval_checkins WHERE checkin_id = ?').get(String(checkinId)))
  );
}

export function updateApprovalCheckinStatus(dbPath = defaultBothubDbPath(), checkinId, { status, reviewedBy = 'local-owner', reviewNote = '' }, nowMs = Date.now()) {
  if (!BOT_CHECKIN_STATUSES.includes(status)) {
    throw new BothubStoreError('CHECKIN_STATUS_INVALID', `Unsupported status ${status}`);
  }
  return withBothubDb(dbPath, (db) => {
    db.prepare(`
      UPDATE bh_approval_checkins SET status = ?, reviewed_by = ?, review_note = ?, updated_at_ms = ?
      WHERE checkin_id = ?
    `).run(status, String(reviewedBy), String(reviewNote), nowMs, String(checkinId));
    return rowToCheckin(db.prepare('SELECT * FROM bh_approval_checkins WHERE checkin_id = ?').get(String(checkinId)));
  });
}

export function listApprovalCheckins(dbPath = defaultBothubDbPath(), { roomId = '', status = '' } = {}) {
  return withBothubDb(dbPath, (db) => {
    const clauses = [];
    const params = [];
    if (roomId) {
      clauses.push('room_id = ?');
      params.push(String(roomId));
    }
    if (status && BOT_CHECKIN_STATUSES.includes(status)) {
      clauses.push('status = ?');
      params.push(status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    return db.prepare(`SELECT * FROM bh_approval_checkins ${where} ORDER BY created_at_ms DESC`).all(...params).map(rowToCheckin);
  });
}

export function saveCoordinationPact(dbPath = defaultBothubDbPath(), input = {}, nowMs = Date.now()) {
  const pactId = String(input.pactId || makeShortId('pact'));
  return withBothubDb(dbPath, (db) => {
    db.prepare(`
      INSERT INTO bh_coordination_pacts (
        pact_id, room_id, topic, participant_bot_ids_json, shared_fields_json,
        turns_json, outcome_summary, space_artifact_id, status, created_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      pactId,
      String(input.roomId ?? ''),
      String(input.topic ?? ''),
      JSON.stringify(Array.isArray(input.participantBotIds) ? input.participantBotIds : []),
      JSON.stringify(Array.isArray(input.sharedFields) ? input.sharedFields : []),
      JSON.stringify(Array.isArray(input.turns) ? input.turns : []),
      String(input.outcomeSummary ?? ''),
      String(input.spaceArtifactId ?? ''),
      String(input.status || 'COMPLETED'),
      nowMs
    );
    return rowToPact(db.prepare('SELECT * FROM bh_coordination_pacts WHERE pact_id = ?').get(pactId));
  });
}

export function listCoordinationPacts(dbPath = defaultBothubDbPath(), roomId = '') {
  return withBothubDb(dbPath, (db) => {
    if (roomId) {
      return db.prepare('SELECT * FROM bh_coordination_pacts WHERE room_id = ? ORDER BY created_at_ms DESC').all(String(roomId)).map(rowToPact);
    }
    return db.prepare('SELECT * FROM bh_coordination_pacts ORDER BY created_at_ms DESC').all().map(rowToPact);
  });
}

export function queryBothubSnapshot(dbPath = defaultBothubDbPath(), { roomId = '', botId = '', limit = 100 } = {}) {
  return withBothubDb(dbPath, (db) => {
    const bots = db.prepare('SELECT * FROM bh_bots ORDER BY builtin DESC, created_at_ms ASC').all().map(rowToBot);
    const rooms = db.prepare('SELECT * FROM bh_rooms ORDER BY updated_at_ms DESC').all().map(rowToRoom);
    const routines = db.prepare('SELECT * FROM bh_routines ORDER BY updated_at_ms DESC').all().map(rowToRoutine);
    const spaces = db.prepare('SELECT * FROM bh_space_artifacts ORDER BY updated_at_ms DESC').all().map(rowToSpace);
    const checkins = db.prepare('SELECT * FROM bh_approval_checkins ORDER BY created_at_ms DESC LIMIT 80').all().map(rowToCheckin);
    const pacts = db.prepare('SELECT * FROM bh_coordination_pacts ORDER BY created_at_ms DESC LIMIT 40').all().map(rowToPact);
    const memories = db.prepare('SELECT * FROM bh_bot_memories ORDER BY created_at_ms DESC LIMIT 120').all().map(rowToMemory);
    let selectedRoomId = roomId;
    if (!selectedRoomId && botId) {
      const requested = String(botId).trim();
      const normHandle = normalizeBotHandle(requested);
      const targetBot = bots.find((b) => b.botId === requested || (normHandle && b.handle.toLowerCase() === normHandle));
      const targetBotId = targetBot?.botId || requested;
      const directRoom = rooms.find((r) => r.kind === 'DIRECT' && r.botIds.length === 1 && r.botIds[0] === targetBotId);
      selectedRoomId = directRoom ? directRoom.roomId : '';
    } else if (!selectedRoomId) {
      selectedRoomId = rooms[0]?.roomId || '';
    }
    const messages = selectedRoomId
      ? db.prepare(`
          SELECT * FROM (
            SELECT * FROM bh_room_messages WHERE room_id = ? ORDER BY seq DESC LIMIT ?
          ) ORDER BY seq ASC
        `).all(selectedRoomId, Math.max(1, Math.min(300, Math.floor(Number(limit) || 100)))).map(rowToMessage)
      : [];
    const counts = {
      totalBots: bots.length,
      activeBots: bots.filter((b) => b.enabled && b.status !== 'PAUSED').length,
      totalRooms: rooms.length,
      groupRooms: rooms.filter((r) => r.kind === 'GROUP').length,
      totalRoutines: routines.length,
      totalSpaces: spaces.length,
      pendingCheckins: checkins.filter((c) => c.status === 'PENDING').length,
      totalPacts: pacts.length
    };
    return {
      selectedRoomId,
      counts,
      bots,
      rooms,
      messages,
      routines,
      spaces,
      checkins,
      pacts,
      memories
    };
  });
}
