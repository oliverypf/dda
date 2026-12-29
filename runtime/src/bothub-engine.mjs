// Core orchestration engine for DDA BotHub:
// - Grok Bot: multi-bot rooms (1-6 bots), autonomous [HANDOFF: @bot], anti-runaway guardrails,
//   Teach-a-Task reusable routines, and Human-in-the-Loop approval check-ins
// - OpenAI Dot & ChatGPT Group Chats: persistent bot context, multi-human + multi-bot rooms,
//   invite codes, and STRICT private 1:1 memory isolation in GROUP rooms & pacts
// - Meta Muse: shareable Space artifacts ([SPACE_UPDATE] protocol) & Muse Network
//   privacy-scoped Bot-to-Bot coordination pacts

import { randomUUID } from 'node:crypto';
import { loadModelConfig, defaultModelConfigPath, resolveModelConfig } from './model-config.mjs';
import { readEnvWithWindowsFallback } from './platform/windows-env.mjs';
import {
  defaultSuperagentConfigPath,
  defaultSuperagentDbPath,
  listOpenSuperagentTickets
} from './superagent-store.mjs';
import {
  adoptSuperagentTicket,
  buildSuperagentThreadKey,
  discardSuperagentTicket,
  drainSuperagentEffects,
  ingestSuperagentTrigger,
  stopSuperagentTicket
} from './superagent-engine.mjs';
import {
  BOTHUB_SELF_ECHO_MARKER,
  BothubStoreError,
  DEFAULT_MAX_HANDOFF_DEPTH,
  MAX_BOTS_PER_ROOM,
  MAX_HANDOFF_DEPTH_LIMIT,
  addBotMemoryNote,
  addHumanMemberToRoom,
  appendBothubMessage,
  createApprovalCheckin,
  defaultBothubConfigPath,
  defaultBothubDbPath,
  getApprovalCheckin,
  getBotRoutine,
  getBothubBot,
  getBothubRoom,
  incrementRoutineRun,
  listBotMemoryNotes,
  listBotRoutines,
  listBothubBots,
  listSpaceArtifacts,
  loadBothubConfig,
  normalizeBotHandle,
  saveCoordinationPact,
  setBothubBotStatus,
  updateApprovalCheckinStatus,
  updateBothubRoom,
  upsertBotRoutine,
  upsertSpaceArtifact
} from './bothub-store.mjs';

const MENTION_TOKEN_RE = /(?:^|[\s(,，。!！?？:：;；/])@([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})/gu;
const SIDE_EFFECT_STEP_RE = /(?:write|patch|delete|remove|send|publish|deploy|exec|commit|push|email|notify|post|修改|写入|删除|移除|发送|发布|部署|执行|提交|推送|通知|发信)/iu;
const SPACE_UPDATE_STEP_RE = /(?:space|checklist|board|notes?|schedule|看板|清单|笔记|空间|纪要|日程)/iu;
const ANALYZE_STEP_RE = /(?:analyze|compare|review|draft|plan|summarize|分析|对比|审校|审查|草拟|规划|总结|评估)/iu;

const SECRET_SK_RE = /\bsk-[A-Za-z0-9_-]{10,}\b/gu;
const SECRET_GHP_RE = /\bghp_[A-Za-z0-9]{10,}\b/gu;
const SECRET_BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]{8,}/giu;
const SECRET_KV_RE = /((?:api[_-]?key|token|secret|password)\s*[=:]\s*)[^\s,;'"`]+/giu;
const SECRET_PRIVATE_RE = /PRIVATE_SECRET:[^\n\r]*/giu;

export function extractMessageMentions(text = '') {
  const input = String(text ?? '');
  const out = [];
  const seen = new Set();
  MENTION_TOKEN_RE.lastIndex = 0;
  let match = MENTION_TOKEN_RE.exec(input);
  while (match !== null) {
    const raw = String(match[1] ?? '').toLowerCase();
    if (raw && !seen.has(raw)) {
      seen.add(raw);
      out.push(raw);
    }
    match = MENTION_TOKEN_RE.exec(input);
  }
  return out;
}

const TASK_CAPABILITY_SET = new Set(['shell.execute', 'file.write', 'file.patch', 'test.execute']);
const EXPLICIT_EXEC_QUESTION_RE = /[?？]|^(?:为什么|为何|怎么|如何|是什么|请问|能否解释|介绍一下)/iu;
const EXPLICIT_EXEC_REQUEST_RE = /(?:编译\s*exe|编译|构建|打包|安装包|运行测试|跑测试|执行测试|build:windows|build:exe|tauri\s+build|cargo\s+(?:build|test|check)|npm\s+(?:run\s+(?:build|test)|test)|\bcompile\b|\bbuild\b|\bpackage\b|\bbundle\b)/iu;
const BUILD_OR_VERIFY_PROMPT_RE = /(?:编译|构建|打包|安装包|\.exe\b|\bnsis\b|\bmsi\b|build:windows|build:exe|tauri\s+build|cargo\s+build)/iu;
const LOCAL_ENDPOINT_HOST_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/iu;

export function canBotExecuteWorkspaceTasks(bot) {
  if (!bot || bot.enabled === false) return false;
  if (bot.builtin === false) return true;
  const caps = Array.isArray(bot.allowedCapabilities) ? bot.allowedCapabilities : [];
  return caps.some((cap) => TASK_CAPABILITY_SET.has(String(cap ?? '').trim()));
}

export function isExplicitExecutionRequest(text = '') {
  const stripped = String(text ?? '')
    .replace(/(?:^|\s)@[a-zA-Z0-9][a-zA-Z0-9_-]{1,31}\b/gu, ' ')
    .trim();
  if (!stripped) return false;
  if (EXPLICIT_EXEC_QUESTION_RE.test(stripped)) return false;
  return EXPLICIT_EXEC_REQUEST_RE.test(stripped);
}

export function isBuildOrVerifyTaskPrompt(text = '') {
  return BUILD_OR_VERIFY_PROMPT_RE.test(String(text ?? ''));
}

export function parseBothubSlashCommand(rawText = '') {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed.startsWith('/')) {
    return { matched: false, kind: '', argsText: '', target: '', remainder: trimmed };
  }
  const spaceIdx = trimmed.search(/\s/u);
  const head = (spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed).toLowerCase();
  const rest = spaceIdx >= 0 ? trimmed.slice(spaceIdx).trim() : '';
  const supported = new Set([
    '/help', '/?', '/bots', '/members', '/invite', '/add-bot', '/remove-bot',
    '/policy', '/space', '/teach', '/routine', '/pact', '/approve', '/reject',
    '/remember', '/rule', '/task', '/exec', '/tickets', '/stop', '/adopt', '/discard'
  ]);
  if (!supported.has(head)) {
    return { matched: false, kind: '', argsText: '', target: '', remainder: trimmed };
  }
  const rawKind = head === '/?' ? 'help' : head.slice(1);
  const kind = rawKind === 'exec' ? 'task' : rawKind;
  const subIdx = rest.search(/\s/u);
  const target = subIdx >= 0 ? rest.slice(0, subIdx).trim() : rest;
  const remainder = subIdx >= 0 ? rest.slice(subIdx).trim() : '';
  return { matched: true, kind, argsText: rest, target, remainder };
}

export function parseTeachDemonstrationSteps(rawSpec = '') {
  const text = String(rawSpec ?? '').trim();
  if (!text) return [];
  const rawParts = text.includes('->')
    ? text.split('->')
    : (text.includes('→') ? text.split('→') : text.split(/\r?\n|;|；/u));
  const steps = [];
  for (const part of rawParts) {
    let cleaned = String(part ?? '').trim().replace(/^(?:\d+[.)、]\s*|[-*•]\s*)/u, '').trim();
    if (!cleaned) continue;
    let explicitApproval = false;
    if (/^\[(?:审批|确认|approval|approve)\]/iu.test(cleaned)) {
      explicitApproval = true;
      cleaned = cleaned.replace(/^\[(?:审批|确认|approval|approve)\]\s*/iu, '').trim();
    }
    if (!cleaned) continue;
    let kind = 'OBSERVE';
    let requiresApproval = explicitApproval;
    if (explicitApproval || SIDE_EFFECT_STEP_RE.test(cleaned)) {
      kind = 'SIDE_EFFECT';
      requiresApproval = true;
    } else if (SPACE_UPDATE_STEP_RE.test(cleaned)) {
      kind = 'UPDATE_SPACE';
    } else if (ANALYZE_STEP_RE.test(cleaned)) {
      kind = 'ANALYZE';
    }
    steps.push({
      stepIndex: steps.length,
      title: cleaned.length > 40 ? `${cleaned.slice(0, 39)}…` : cleaned,
      instruction: cleaned,
      kind,
      requiresApproval
    });
    if (steps.length >= 12) break;
  }
  return steps;
}

export function filterBotMemoryForContext(memories = [], roomKind = 'GROUP', privacy = {}, forPact = false) {
  const isolate = forPact || (roomKind === 'GROUP' && privacy.isolatePrivateMemoryInGroups !== false);
  const shareableSet = new Set(
    (Array.isArray(privacy.shareableFields) ? privacy.shareableFields : ['availability', 'public_summary', 'space_artifacts', 'action_items'])
      .map((f) => String(f ?? '').trim().toLowerCase())
      .filter(Boolean)
  );
  return memories.filter((note) => {
    if (!note) return false;
    if (isolate && note.scope === 'PRIVATE_1ON1') return false;
    if (forPact) {
      const tag = String(note.fieldTag ?? '').trim().toLowerCase();
      if (!shareableSet.has(tag)) return false;
    }
    return true;
  });
}

export function redactBotOutboundText(text = '', redactEnabled = true) {
  const input = String(text ?? '');
  if (!redactEnabled) return { text: input, redacted: false };
  let output = input;
  output = output.replace(SECRET_SK_RE, '[REDACTED_KEY]');
  output = output.replace(SECRET_GHP_RE, '[REDACTED_GH_TOKEN]');
  output = output.replace(SECRET_BEARER_RE, 'Bearer [REDACTED]');
  output = output.replace(SECRET_KV_RE, '$1[REDACTED]');
  output = output.replace(SECRET_PRIVATE_RE, 'PRIVATE_SECRET:[REDACTED]');
  return { text: output, redacted: output !== input };
}

export function selectGroupRespondingBots(room, bots, text, {
  replyToBotId = '',
  isExternalChannel = false,
  requireExternalMention = false
} = {}) {
  const byId = new Map(bots.map((b) => [b.botId, b]));
  const activeBots = (room?.botIds ?? [])
    .map((id) => byId.get(id))
    .filter((b) => b && b.enabled && b.status !== 'PAUSED')
    .slice(0, MAX_BOTS_PER_ROOM);

  if (activeBots.length === 0) {
    return { selectedBotIds: [], selectedHandles: [], reasonCode: 'NO_ACTIVE_BOTS', explicitMention: false, broadcastAll: false };
  }
  const mentions = extractMessageMentions(text);
  if (isExternalChannel && requireExternalMention && mentions.length === 0) {
    return { selectedBotIds: [], selectedHandles: [], reasonCode: 'EXTERNAL_MENTION_REQUIRED', explicitMention: false, broadcastAll: false };
  }
  if (mentions.includes('all') || mentions.includes('bots')) {
    return {
      selectedBotIds: activeBots.map((b) => b.botId),
      selectedHandles: activeBots.map((b) => b.handle),
      reasonCode: 'MENTION_ALL',
      explicitMention: true,
      broadcastAll: true
    };
  }
  const matched = [];
  const seen = new Set();
  for (const mention of mentions) {
    const bot = activeBots.find((b) => b.handle.toLowerCase() === mention);
    if (bot && !seen.has(bot.botId)) {
      seen.add(bot.botId);
      matched.push(bot);
    }
  }
  if (matched.length > 0) {
    return {
      selectedBotIds: matched.map((b) => b.botId),
      selectedHandles: matched.map((b) => b.handle),
      reasonCode: 'MENTION_MATCHED',
      explicitMention: true,
      broadcastAll: false
    };
  }
  if (replyToBotId) {
    const target = activeBots.find((b) => b.botId === replyToBotId);
    if (target) {
      return {
        selectedBotIds: [target.botId],
        selectedHandles: [target.handle],
        reasonCode: 'REPLY_TO_BOT',
        explicitMention: false,
        broadcastAll: false
      };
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
  const lower = String(text ?? '').toLowerCase();
  const wantsExec = isExplicitExecutionRequest(text);
  let bestBot = activeBots[0];
  let bestScore = -1;
  for (const bot of activeBots) {
    let score = 0;
    for (const kw of bot.specialtyKeywords ?? []) {
      const clean = String(kw ?? '').trim().toLowerCase();
      if (clean && lower.includes(clean)) score += 1;
    }
    if (lower.includes(bot.handle.toLowerCase())) score += 2;
    if (wantsExec && canBotExecuteWorkspaceTasks(bot)) score += 2;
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

export function parseBotTurnDirectives(rawOutput = '') {
  let working = String(rawOutput ?? '');
  const handoffHandles = [];
  const spaceUpdates = [];
  const actionCheckins = [];
  const taskDispatches = [];

  const spaceRe = /\[SPACE_UPDATE:\s*([^\]]+)\]([\s\S]*?)\[\/SPACE_UPDATE\]/giu;
  working = working.replace(spaceRe, (_, meta = '', body = '') => {
    const titleMatch = String(meta).match(/title\s*=\s*([^|\]]+)/iu);
    const kindMatch = String(meta).match(/kind\s*=\s*([^|\]]+)/iu);
    const rawKind = String(kindMatch?.[1] ?? 'PLAN_CHECKLIST').trim().toUpperCase();
    const kind = rawKind === 'SHARED_NOTES' || rawKind === 'NOTES'
      ? 'SHARED_NOTES'
      : rawKind === 'DECISION_LOG' || rawKind === 'DECISION'
        ? 'DECISION_LOG'
        : rawKind === 'SCHEDULE_BOARD' || rawKind === 'SCHEDULE'
          ? 'SCHEDULE_BOARD'
          : 'PLAN_CHECKLIST';
    const content = String(body).trim();
    if (content) {
      spaceUpdates.push({
        title: String(titleMatch?.[1] ?? '协作空间更新').trim() || '协作空间更新',
        kind,
        content
      });
    }
    return '';
  });

  const handoffRe = /\[HANDOFF:\s*@?([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})\s*\]/giu;
  working = working.replace(handoffRe, (_, handle = '') => {
    const norm = normalizeBotHandle(handle);
    if (norm && !handoffHandles.includes(norm)) handoffHandles.push(norm);
    return '';
  });

  const checkinRe = /\[ACTION_CHECKIN:\s*([^\]]+)\]/giu;
  working = working.replace(checkinRe, (_, desc = '') => {
    const clean = String(desc).trim();
    if (clean) actionCheckins.push(clean);
    return '';
  });

  const taskDispatchRe = /\[(?:TASK_DISPATCH|DISPATCH_TASK):\s*([^\]]+)\]/giu;
  working = working.replace(taskDispatchRe, (_, desc = '') => {
    const clean = String(desc).trim();
    if (clean) taskDispatches.push(clean);
    return '';
  });

  return {
    cleanText: working.replace(/\n{3,}/gu, '\n\n').trim(),
    handoffHandles,
    spaceUpdates,
    actionCheckins,
    taskDispatches
  };
}

export function evaluateBotHandoffGuard(room, fromBotId, targetHandles = [], roomBots = [], currentDepth = 0, visitedBotIds = []) {
  if (!Array.isArray(targetHandles) || targetHandles.length === 0) {
    return { action: 'BLOCKED', allowedBotIds: [], allowedHandles: [], blockedHandles: [], reasonCode: 'NO_HANDOFF_TARGETS', detail: '未指定接力目标 Bot' };
  }
  const maxDepth = Number(room?.maxHandoffDepth) > 0
    ? Math.min(MAX_HANDOFF_DEPTH_LIMIT, Number(room.maxHandoffDepth))
    : DEFAULT_MAX_HANDOFF_DEPTH;
  if (currentDepth >= maxDepth) {
    return {
      action: 'BLOCKED',
      allowedBotIds: [],
      allowedHandles: [],
      blockedHandles: [...targetHandles],
      reasonCode: 'MAX_HANDOFF_DEPTH_REACHED',
      detail: `已达到群聊最大跨 Bot 接力深度（${maxDepth}），已阻止潜在死循环。`
    };
  }
  const visited = new Set(visitedBotIds);
  const allowedBotIds = [];
  const allowedHandles = [];
  const blockedHandles = [];
  for (const raw of targetHandles) {
    const norm = normalizeBotHandle(raw);
    const found = roomBots.find((b) => b.handle.toLowerCase() === norm && b.enabled && b.status !== 'PAUSED');
    if (!found || found.botId === fromBotId || visited.has(found.botId)) {
      if (norm) blockedHandles.push(norm);
      continue;
    }
    if (!allowedBotIds.includes(found.botId)) {
      allowedBotIds.push(found.botId);
      allowedHandles.push(found.handle);
    }
  }
  if (allowedBotIds.length === 0) {
    return {
      action: 'BLOCKED',
      allowedBotIds: [],
      allowedHandles: [],
      blockedHandles,
      reasonCode: 'HANDOFF_TARGET_UNAVAILABLE_OR_LOOP',
      detail: '接力目标不在当前房间、已停用，或已在本次接力链中发言。'
    };
  }
  if (room.handoffPolicy === 'mention_only') {
    return {
      action: 'BLOCKED',
      allowedBotIds: [],
      allowedHandles: [],
      blockedHandles: [...allowedHandles, ...blockedHandles],
      reasonCode: 'MENTION_ONLY_BLOCKS_HANDOFF',
      detail: '当前群聊策略为“仅点名响应（mention_only）”，已拦截自动跨 Bot 接力。'
    };
  }
  if (room.handoffPolicy === 'ask_before_handoff') {
    return {
      action: 'REQUIRE_CHECKIN',
      allowedBotIds,
      allowedHandles,
      blockedHandles,
      reasonCode: 'ASK_BEFORE_HANDOFF_POLICY',
      detail: '当前群聊策略要求跨 Bot 接力前先由人类确认（ask_before_handoff）。'
    };
  }
  return {
    action: 'DISPATCH_NOW',
    allowedBotIds,
    allowedHandles,
    blockedHandles,
    reasonCode: 'AUTO_HANDOFF_ALLOWED',
    detail: `允许自动接力给 @${allowedHandles.join(', @')}`
  };
}

export function buildBothubHelpText() {
  return [
    'BotHub 群聊与常驻智能体快捷指令（零 Token）：',
    '- @handle <内容>：点名指定 Bot 回答（如 @dot、@grok-ops、@muse、@reviewer）',
    '- @all <内容>：群呼房间内全部启用 Bot 依次响应',
    '- /bots：查看当前房间挂载的常驻 Bot 列表',
    '- /members：查看群聊人类协作者列表',
    '- /invite [显示名]：生成邀请码或邀请人类协作者加入群聊',
    '- /add-bot @handle | /remove-bot @handle：挂载或移除群内 Bot（上限 6 个）',
    '- /policy auto|mention_only|ask_before_handoff [深度]：调整防失控接力策略',
    '- /space：查看当前群聊共享 Space 看板摘要',
    '- /teach 标题 | 步骤1 -> 步骤2 -> [审批] 发送通知：为 Bot 沉淀可复用流程（Routine）',
    '- /routine <routineId>：运行已教学的可复用流程',
    '- /pact <议题>：发起 Muse Network 隐私受控的跨 Bot 协调契约',
    '- /approve <checkinId> | /reject <checkinId> [原因]：确认或拒绝待审批副作用动作',
    '- /remember <规则内容>（或 /rule <规则内容>）：写入持久规则（1:1 私聊存为私密记忆并群聊隔离，群聊存为共享规则）',
    '- /task [@handle] <任务描述>（或 /exec）：立即派发受控后台 Worker 执行本地任务并回传结果',
    '- /tickets：查看当前活跃的后台执行工单',
    '- /stop <ticketId> | /adopt <ticketId> | /discard <ticketId>：停止、采纳合并或丢弃后台工单',
    '- /help：显示本说明'
  ].join('\n');
}

function buildOfflineBotReply({ bot, room, prompt, memories, spaces, handoffFromBot }) {
  const cleanPrompt = String(prompt ?? '').trim();
  const memSummary = memories.length > 0
    ? `（参考可见记忆 ${memories.length} 条：${memories.slice(0, 2).map((m) => m.content.slice(0, 48)).join('；')}）`
    : (room.kind === 'GROUP' ? '（群聊隐私隔离已启用：未加载任何 1:1 私密记忆）' : '');
  const spaceHint = spaces.length > 0 ? ` 当前空间已有「${spaces[0].title}」。` : '';
  const relayPrefix = handoffFromBot ? `接棒 @${handoffFromBot.handle}：` : '';

  if (bot.handle === 'muse') {
    return `${relayPrefix}我已整理到共享 Space「${spaces[0]?.title || '协作计划看板'}」：围绕“${cleanPrompt.slice(0, 60)}”更新了公开要点。${memSummary}\n[SPACE_UPDATE: title=${spaces[0]?.title || '协作计划看板'} | kind=PLAN_CHECKLIST]\n- 确认目标：${cleanPrompt.slice(0, 80)}\n- 跟进角色：@${bot.handle}\n[/SPACE_UPDATE]`;
  }
  if (bot.handle === 'reviewer') {
    return `${relayPrefix}安全与边界审校意见：针对“${cleanPrompt.slice(0, 60)}”，建议确认权限最小化、私密记忆未泄露到群聊，并对任何写入/外部发送操作保留人工确认。${memSummary}`;
  }
  if (bot.handle === 'grok-ops') {
    return `${relayPrefix}运营与流程建议：可为“${cleanPrompt.slice(0, 60)}”创建可复用 Routine（使用 /teach 示范步骤），涉及外部通知或写入的步骤将自动挂起等待 /approve。${memSummary}${spaceHint}`;
  }
  return `${relayPrefix}已收到“${cleanPrompt.slice(0, 80)}”。我是 @${bot.handle}（${bot.name}），将按工程优先级推进并保持受控留证。${memSummary}${spaceHint}`;
}

function buildModelFailureBotReply({ bot, detail }) {
  return `⚠️ @${bot.handle} 模型调用未成功（${detail || '未知错误'}）。本次未执行任何后台任务，请检查设置中的模型网关、API Key 或网络后重试。`;
}

function buildModelEndpointUrl(resolved) {
  if (resolved.endpoint) return String(resolved.endpoint).trim();
  const baseUrl = String(resolved.baseURL || '').trim().replace(/\/+$/u, '');
  if (!baseUrl) return '';
  if (resolved.protocol === 'anthropic-messages') {
    if (baseUrl.endsWith('/v1/messages')) return baseUrl;
    return baseUrl.endsWith('/v1') ? `${baseUrl}/messages` : `${baseUrl}/v1/messages`;
  }
  if (resolved.protocol === 'responses') {
    return baseUrl.endsWith('/responses') ? baseUrl : `${baseUrl}/responses`;
  }
  return baseUrl.endsWith('/chat/completions') ? baseUrl : `${baseUrl}/chat/completions`;
}

function extractModelReplyText(protocol, data) {
  if (!data || typeof data !== 'object') return '';
  if (protocol === 'anthropic-messages') {
    return Array.isArray(data.content)
      ? data.content.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('\n').trim()
      : '';
  }
  if (protocol === 'responses') {
    if (typeof data.output_text === 'string' && data.output_text.trim()) return data.output_text.trim();
    if (Array.isArray(data.output)) {
      const parts = [];
      for (const item of data.output) {
        if (Array.isArray(item?.content)) {
          for (const block of item.content) {
            if (typeof block?.text === 'string' && block.text.trim()) parts.push(block.text.trim());
          }
        }
      }
      return parts.join('\n').trim();
    }
    return '';
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((block) => (typeof block === 'string' ? block : (typeof block?.text === 'string' ? block.text : '')))
      .join('\n')
      .trim();
  }
  return '';
}

export async function callConfiguredModelForBot({
  bot,
  room,
  prompt,
  recentMessages = [],
  memories = [],
  spaces = [],
  config = {},
  modelConfigPath = '',
  workspacePath = '',
  canExecuteTasks = false,
  fetchImpl = globalThis.fetch,
  env = process.env
}) {
  let resolved;
  try {
    const fileConfig = await loadModelConfig(modelConfigPath || defaultModelConfigPath(env)).catch(() => ({}));
    resolved = resolveModelConfig({
      fileConfig,
      env,
      overrides: bot.model ? { model: bot.model } : (config.defaultModel ? { model: config.defaultModel } : {})
    });
  } catch (err) {
    const msg = redactBotOutboundText(err instanceof Error ? err.message : String(err), true).text;
    return { ok: false, reasonCode: 'MODEL_CONFIG_INVALID', detail: `模型配置无效：${msg.slice(0, 180)}` };
  }

  const endpoint = buildModelEndpointUrl(resolved);
  if (!endpoint || !resolved.model) {
    return { ok: false, reasonCode: 'MODEL_NOT_CONFIGURED', detail: '未配置有效的模型 endpoint/baseURL 或 model' };
  }

  let apiKey = resolved.apiKeyEnv && typeof env[resolved.apiKeyEnv] === 'string' ? env[resolved.apiKeyEnv].trim() : '';
  if (!apiKey && resolved.apiKeyEnv && env === process.env && process.platform === 'win32') {
    apiKey = String(await readEnvWithWindowsFallback(resolved.apiKeyEnv, env).catch(() => '') ?? '').trim();
  }
  const isLocalRoute = LOCAL_ENDPOINT_HOST_RE.test(endpoint);
  if (!apiKey && !isLocalRoute) {
    const envLabel = resolved.apiKeyEnv || 'API_KEY';
    return { ok: false, reasonCode: 'MISSING_API_KEY', detail: `缺少环境变量 ${envLabel} 对应的 API Key` };
  }

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
  if (resolved.headers && typeof resolved.headers === 'object' && !Array.isArray(resolved.headers)) {
    for (const [name, value] of Object.entries(resolved.headers)) {
      if (typeof name === 'string' && name && typeof value === 'string') {
        headers[name] = value;
      }
    }
  }
  if (resolved.sessionHeader) {
    const hasSession = Object.keys(headers).some((k) => k.toLowerCase() === resolved.sessionHeader.toLowerCase());
    if (!hasSession) headers[resolved.sessionHeader] = randomUUID();
  }
  if (resolved.protocol === 'anthropic-messages') {
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const systemParts = [
    bot.systemPrompt,
    `当前房间类型：${room.kind}（${room.title}）。`,
    `群聊隐私规则：${room.kind === 'GROUP' ? '严禁泄露私密 1:1 记忆或密钥，仅依据可见公开上下文回复。' : '1:1 私聊模式。'}`,
    `可选协作指令：若需要另一位群内 Bot 接力请写 [HANDOFF: @handle]；若需更新共享 Space 请写 [SPACE_UPDATE: title=标题 | kind=PLAN_CHECKLIST]...[/SPACE_UPDATE]；若需申请副作用人工确认请写 [ACTION_CHECKIN: 操作说明]。`,
    canExecuteTasks
      ? `后台执行能力：你可以把需要实际执行本地命令的任务派发给受控的 SuperAgent 后台 Worker（当前关联工作区：${workspacePath || '未绑定，将按默认配置运行'}）。当用户要求实际执行本地编译、打包（如编译 exe）、运行测试/脚本或修改工作区文件/代码时，请在回复末尾附带 [TASK_DISPATCH: 具体任务说明]，且不要对常规工作区任务输出 [ACTION_CHECKIN]；如果只是纯问答、解释或讨论方案，请不要输出 [TASK_DISPATCH]。`
      : '',
    spaces.length > 0 ? `当前房间 Space 摘要：\n${spaces.slice(0, 3).map((s) => `- ${s.title} (${s.kind}): ${s.content.slice(0, 120)}`).join('\n')}` : '',
    memories.length > 0 ? `可见记忆：\n${memories.slice(0, 8).map((m) => `- [${m.scope}/${m.fieldTag}] ${m.content}`).join('\n')}` : ''
  ].filter(Boolean);

  const historyLines = recentMessages.slice(-8).map((m) => `${m.senderKind === 'BOT' ? '@' + m.senderHandle : m.senderName}: ${m.text}`);
  const userPrompt = historyLines.length > 0
    ? `最近会话：\n${historyLines.join('\n')}\n\n当前输入：\n${prompt}`
    : prompt;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    let body;
    if (resolved.protocol === 'anthropic-messages') {
      body = { model: resolved.model, max_tokens: 1024, system: systemParts.join('\n'), messages: [{ role: 'user', content: userPrompt }] };
    } else if (resolved.protocol === 'responses') {
      body = { model: resolved.model, instructions: systemParts.join('\n'), input: userPrompt };
    } else {
      body = { model: resolved.model, temperature: 0.4, messages: [{ role: 'system', content: systemParts.join('\n') }, { role: 'user', content: userPrompt }] };
    }
    const resp = await fetchImpl(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
    if (!resp.ok) {
      const rawErr = await resp.text().catch(() => '');
      const cleanErr = redactBotOutboundText(rawErr.replace(/\s+/gu, ' ').trim().slice(0, 200), true).text;
      return {
        ok: false,
        reasonCode: `HTTP_${resp.status}`,
        detail: `HTTP ${resp.status}${cleanErr ? `：${cleanErr}` : ''}`
      };
    }
    const data = await resp.json().catch(() => null);
    const text = extractModelReplyText(resolved.protocol, data);
    if (!text) {
      return { ok: false, reasonCode: 'EMPTY_MODEL_RESPONSE', detail: '模型返回内容为空' };
    }
    return { ok: true, text };
  } catch (err) {
    const isAbort = err?.name === 'AbortError';
    const rawMsg = isAbort ? '请求超时（30s）' : (err instanceof Error ? err.message : String(err));
    const cleanMsg = redactBotOutboundText(rawMsg.slice(0, 200), true).text;
    return { ok: false, reasonCode: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR', detail: cleanMsg };
  } finally {
    clearTimeout(timer);
  }
}

async function invokeBotResponderDetailed({
  bot,
  room,
  prompt,
  recentMessages = [],
  memories = [],
  spaces = [],
  handoffFromBot = null,
  config = {},
  offlineMode = false,
  botResponder = null,
  modelConfigPath = '',
  workspacePath = '',
  canExecuteTasks = false,
  fetchImpl = globalThis.fetch,
  env = process.env
}) {
  if (typeof botResponder === 'function') {
    const res = await botResponder({ bot, room, prompt, recentMessages, memories, spaces, handoffFromBot });
    return {
      text: typeof res === 'string' ? res : String(res?.text ?? ''),
      modelFailed: false,
      failureDetail: ''
    };
  }
  if (offlineMode) {
    return {
      text: buildOfflineBotReply({ bot, room, prompt, memories, spaces, handoffFromBot }),
      modelFailed: false,
      failureDetail: ''
    };
  }
  const live = await callConfiguredModelForBot({
    bot,
    room,
    prompt,
    recentMessages,
    memories,
    spaces,
    config,
    modelConfigPath,
    workspacePath,
    canExecuteTasks,
    fetchImpl,
    env
  });
  if (live.ok) {
    return { text: live.text, modelFailed: false, failureDetail: '' };
  }
  if (config.offlineResponderFallback === false) {
    throw new BothubStoreError('BOT_MODEL_UNAVAILABLE', `No live model configured for @${bot.handle}: ${live.detail}`);
  }
  return {
    text: buildModelFailureBotReply({ bot, detail: live.detail }),
    modelFailed: true,
    failureDetail: live.detail
  };
}

export async function invokeBotResponder(options) {
  const res = await invokeBotResponderDetailed(options);
  return res.text;
}

export async function dispatchBothubBackgroundTask({
  dbPath = defaultBothubDbPath(),
  room,
  bot,
  taskPrompt,
  workspacePath = '',
  superagentDbPath = defaultSuperagentDbPath(),
  superagentConfigPath = defaultSuperagentConfigPath(),
  spawnNow = true,
  offlineMode = false,
  taskDispatcher = null,
  nowMs = Date.now()
}) {
  const cleanTask = String(taskPrompt ?? '').trim();
  if (!cleanTask) return { ok: false, error: 'TASK_PROMPT_EMPTY' };
  const effectiveWorkspace = String(workspacePath || room?.workspacePath || bot?.workspacePath || '').trim();
  const isolationMode = isBuildOrVerifyTaskPrompt(cleanTask) ? 'workspace_sandbox' : undefined;
  const threadKey = buildSuperagentThreadKey('bothub', room.roomId, `task-${randomUUID().slice(0, 8)}`);
  const channelMeta = {
    channel: 'bothub',
    bothubRoomId: room.roomId,
    bothubBotId: bot.botId,
    bothubBotHandle: bot.handle,
    bothubBotName: bot.name,
    bothubDbPath: dbPath
  };

  if (typeof taskDispatcher === 'function') {
    const custom = await taskDispatcher({
      dbPath,
      room,
      bot,
      taskPrompt: cleanTask,
      workspacePath: effectiveWorkspace,
      isolationMode,
      threadKey,
      channelMeta,
      superagentDbPath,
      superagentConfigPath,
      spawnNow,
      nowMs
    });
    if (custom?.ok !== false && custom?.ticket) {
      setBothubBotStatus(dbPath, bot.botId, 'WORKING', nowMs);
    }
    return custom;
  }

  const routed = await ingestSuperagentTrigger({
    dbPath: superagentDbPath,
    configPath: superagentConfigPath,
    text: cleanTask,
    channel: 'bothub',
    conversationId: room.roomId,
    threadKey,
    actorId: `bot:${bot.handle}`,
    workspacePath: effectiveWorkspace || undefined,
    isolationMode,
    workerModel: bot.model || undefined,
    channelMeta,
    offlineRouter: true,
    nowMs
  });
  if (!routed?.ticket?.ticketId) {
    return {
      ok: false,
      error: routed?.directReply || '未能创建后台执行工单',
      routed
    };
  }
  setBothubBotStatus(dbPath, bot.botId, 'WORKING', nowMs);
  let drain = null;
  if (spawnNow && !offlineMode) {
    drain = await drainSuperagentEffects({
      dbPath: superagentDbPath,
      configPath: superagentConfigPath,
      detachWorkers: true,
      nowMs
    }).catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  }
  return {
    ok: true,
    ticket: routed.ticket,
    drain
  };
}

export async function teachBotRoutine({
  dbPath = defaultBothubDbPath(),
  botIdOrHandle = 'dot',
  title = '',
  description = '',
  demonstrationText = '',
  steps = undefined,
  triggerPhrases = [],
  nowMs = Date.now()
} = {}) {
  const bot = getBothubBot(dbPath, botIdOrHandle);
  if (!bot) throw new BothubStoreError('BOT_NOT_FOUND', `Bot ${botIdOrHandle} not found`);
  const parsedSteps = Array.isArray(steps) && steps.length > 0
    ? steps.map((s, idx) => ({
        stepIndex: idx,
        title: String(s.title ?? s.instruction ?? `步骤 ${idx + 1}`).trim(),
        instruction: String(s.instruction ?? s.title ?? '').trim(),
        kind: ['OBSERVE', 'ANALYZE', 'UPDATE_SPACE', 'SIDE_EFFECT'].includes(s.kind) ? s.kind : 'OBSERVE',
        requiresApproval: s.requiresApproval === true || s.kind === 'SIDE_EFFECT'
      }))
    : parseTeachDemonstrationSteps(demonstrationText);
  if (parsedSteps.length === 0) {
    throw new BothubStoreError('ROUTINE_STEPS_REQUIRED', 'Please provide demonstrationText or structured steps');
  }
  const routine = upsertBotRoutine(dbPath, {
    botId: bot.botId,
    title: title || `流程：${parsedSteps[0].title}`,
    description,
    demonstrationText,
    triggerPhrases,
    steps: parsedSteps
  }, nowMs);
  return { ok: true, bot, routine };
}

async function continueRoutineSteps({
  dbPath,
  roomId,
  bot,
  routine,
  startStepIndex = 0,
  inputPrompt = '',
  completedLogs = [],
  nowMs = Date.now()
}) {
  const steps = Array.isArray(routine.steps) ? routine.steps : [];
  const logs = [...completedLogs];
  let spaceArtifactId = '';
  for (let i = startStepIndex; i < steps.length; i += 1) {
    const step = steps[i];
    const needsApproval = (step.requiresApproval === true || step.kind === 'SIDE_EFFECT')
      && bot.privacyPolicy.requireApprovalForSideEffects !== false;
    if (needsApproval && i >= startStepIndex && !(startStepIndex > 0 && i === startStepIndex && logs.some((l) => l.includes(`[APPROVED:${i}]`)))) {
      const checkin = createApprovalCheckin(dbPath, {
        roomId,
        botId: bot.botId,
        kind: 'ROUTINE_SIDE_EFFECT',
        title: `确认执行流程步骤：${step.title}`,
        summary: `Bot @${bot.handle} 在流程「${routine.title}」第 ${i + 1}/${steps.length} 步请求执行副作用动作：${step.instruction}`,
        pendingPayload: {
          routineId: routine.routineId,
          nextStepIndex: i,
          approvedStepIndex: i,
          inputPrompt,
          completedLogs: logs
        },
        requestedBy: bot.handle
      }, nowMs);
      setBothubBotStatus(dbPath, bot.botId, 'WAITING_APPROVAL', nowMs);
      const msg = appendBothubMessage(dbPath, {
        roomId,
        senderKind: 'BOT',
        senderId: bot.botId,
        senderName: bot.name,
        senderHandle: bot.handle,
        text: `流程「${routine.title}」已执行 ${i}/${steps.length} 步，下一步涉及副作用操作「${step.title}」，已暂停等待人工确认（/approve ${checkin.checkinId}）。`,
        routineId: routine.routineId,
        checkinId: checkin.checkinId
      }, nowMs);
      return { ok: true, pausedForApproval: true, checkin, message: msg, completedLogs: logs };
    }

    if (step.kind === 'UPDATE_SPACE') {
      const content = [
        `流程：${routine.title}`,
        inputPrompt ? `触发输入：${inputPrompt}` : '',
        `执行步骤：${step.instruction}`,
        logs.length > 0 ? `前置结果：\n${logs.map((l) => `- ${l}`).join('\n')}` : ''
      ].filter(Boolean).join('\n');
      const space = upsertSpaceArtifact(dbPath, {
        roomId,
        title: `${routine.title} · 空间记录`,
        kind: 'SHARED_NOTES',
        content,
        updatedBy: bot.handle
      }, nowMs);
      spaceArtifactId = space.spaceId;
    }
    logs.push(`步骤 ${i + 1} [${step.kind}] ${step.title}：已完成`);
  }

  incrementRoutineRun(dbPath, routine.routineId, nowMs);
  setBothubBotStatus(dbPath, bot.botId, 'IDLE', nowMs);
  const doneMsg = appendBothubMessage(dbPath, {
    roomId,
    senderKind: 'BOT',
    senderId: bot.botId,
    senderName: bot.name,
    senderHandle: bot.handle,
    text: `流程「${routine.title}」已完成全部 ${steps.length} 步：\n${logs.map((l) => `- ${l}`).join('\n')}`,
    routineId: routine.routineId,
    spaceArtifactId
  }, nowMs);
  return { ok: true, pausedForApproval: false, message: doneMsg, spaceArtifactId, completedLogs: logs };
}

export async function runBotRoutine({
  dbPath = defaultBothubDbPath(),
  roomId,
  routineId,
  inputPrompt = '',
  nowMs = Date.now()
} = {}) {
  const routine = getBotRoutine(dbPath, routineId);
  if (!routine) throw new BothubStoreError('ROUTINE_NOT_FOUND', `Routine ${routineId} not found`);
  const bot = getBothubBot(dbPath, routine.botId);
  if (!bot) throw new BothubStoreError('BOT_NOT_FOUND', `Bot ${routine.botId} not found`);
  return continueRoutineSteps({ dbPath, roomId, bot, routine, startStepIndex: 0, inputPrompt, completedLogs: [], nowMs });
}

export async function runBotCoordinationPact({
  dbPath = defaultBothubDbPath(),
  configPath = defaultBothubConfigPath(),
  roomId,
  topic,
  participantBotIds = [],
  offlineMode = false,
  botResponder = null,
  nowMs = Date.now()
} = {}) {
  const room = getBothubRoom(dbPath, roomId);
  if (!room) throw new BothubStoreError('ROOM_NOT_FOUND', `Room ${roomId} not found`);
  const cleanTopic = String(topic ?? '').trim();
  if (!cleanTopic) throw new BothubStoreError('PACT_TOPIC_REQUIRED', 'topic is required');
  const config = await loadBothubConfig(configPath);
  const allBots = listBothubBots(dbPath);
  const candidateIds = Array.isArray(participantBotIds) && participantBotIds.length >= 2
    ? participantBotIds
    : room.botIds;
  const participants = [];
  for (const idOrHandle of candidateIds) {
    const norm = normalizeBotHandle(idOrHandle);
    const bot = allBots.find((b) => b.enabled && (b.botId === idOrHandle || (norm && b.handle.toLowerCase() === norm)));
    if (bot && !participants.some((p) => p.botId === bot.botId)) participants.push(bot);
    if (participants.length >= 4) break;
  }
  if (participants.length < 2) {
    throw new BothubStoreError('PACT_PARTICIPANTS_INSUFFICIENT', 'At least 2 bots are required for a coordination pact');
  }

  const turns = [];
  const sharedFieldsUnion = new Set();
  const transcript = [];
  for (const round of [1, 2]) {
    for (const bot of participants) {
      const rawMemories = listBotMemoryNotes(dbPath, { botId: bot.botId });
      // Muse Network privacy invariant: NEVER include PRIVATE_1ON1 notes and ONLY shareableFields!
      const pactMemories = filterBotMemoryForContext(rawMemories, 'GROUP', bot.privacyPolicy, true);
      for (const f of bot.privacyPolicy.shareableFields ?? []) sharedFieldsUnion.add(f);
      const prompt = round === 1
        ? `Muse Network 跨 Bot 隐私协调（第 1 轮）：议题「${cleanTopic}」。仅基于公开白名单字段陈述你的建议与约束。`
        : `Muse Network 跨 Bot 隐私协调（第 2 轮收敛）：议题「${cleanTopic}」。请结合前一轮公开纪要收敛可执行方案：\n${transcript.join('\n')}`;
      const rawReply = await invokeBotResponder({
        bot,
        room: { ...room, kind: 'GROUP' },
        prompt,
        memories: pactMemories,
        spaces: listSpaceArtifacts(dbPath, room.roomId),
        config,
        offlineMode,
        botResponder
      });
      const directives = parseBotTurnDirectives(rawReply);
      const redacted = redactBotOutboundText(directives.cleanText || rawReply, bot.privacyPolicy.redactSecretsInHandoffs !== false);
      turns.push({
        round,
        botId: bot.botId,
        handle: bot.handle,
        sharedFieldsUsed: [...(bot.privacyPolicy.shareableFields ?? [])],
        summary: redacted.text.slice(0, 600),
        createdAtMs: nowMs + turns.length
      });
      transcript.push(`R${round} @${bot.handle}: ${redacted.text.slice(0, 260)}`);
    }
  }

  const outcomeSummary = [
    `议题「${cleanTopic}」已完成 ${participants.length} 个 Bot 的两轮隐私受控协商（已严格隔离 PRIVATE_1ON1 私密记忆）：`,
    ...turns.filter((t) => t.round === 2).map((t) => `- @${t.handle}：${t.summary.slice(0, 180)}`)
  ].join('\n');

  const space = upsertSpaceArtifact(dbPath, {
    roomId: room.roomId,
    title: `协调纪要：${cleanTopic.slice(0, 28)}`,
    kind: 'DECISION_LOG',
    content: outcomeSummary,
    items: turns.filter((t) => t.round === 2).map((t, idx) => ({
      itemId: `pact-item-${idx + 1}`,
      text: `@${t.handle}: ${t.summary.slice(0, 100)}`,
      done: false,
      ownerHandle: t.handle
    })),
    updatedBy: 'muse'
  }, nowMs);

  const pact = saveCoordinationPact(dbPath, {
    roomId: room.roomId,
    topic: cleanTopic,
    participantBotIds: participants.map((p) => p.botId),
    sharedFields: [...sharedFieldsUnion],
    turns,
    outcomeSummary,
    spaceArtifactId: space.spaceId,
    status: 'COMPLETED'
  }, nowMs);

  const message = appendBothubMessage(dbPath, {
    roomId: room.roomId,
    senderKind: 'SYSTEM',
    senderId: 'muse-network',
    senderName: 'Muse Network 协调契约',
    senderHandle: 'muse-network',
    text: outcomeSummary,
    spaceArtifactId: space.spaceId
  }, nowMs);

  return { ok: true, pact, space, message };
}

async function dispatchBotTurnChain({
  dbPath,
  config,
  room,
  allBots,
  targetBots,
  prompt,
  recentMessages,
  handoffFromBot = null,
  handoffDepth = 0,
  visitedBotIds = [],
  externalChannel = '',
  offlineMode = false,
  botResponder = null,
  modelConfigPath = '',
  workspacePath = '',
  superagentDbPath = defaultSuperagentDbPath(),
  superagentConfigPath = defaultSuperagentConfigPath(),
  spawnTaskNow = true,
  disableTaskDispatch = false,
  taskDispatcher = null,
  fetchImpl = globalThis.fetch,
  env = process.env,
  generatedMessages = [],
  generatedCheckins = [],
  updatedSpaces = [],
  dispatchedTickets = [],
  nowMs = Date.now()
}) {
  const roomBots = room.botIds
    .map((id) => allBots.find((b) => b.botId === id))
    .filter(Boolean);
  const currentVisited = new Set(visitedBotIds);

  for (const bot of targetBots) {
    currentVisited.add(bot.botId);
    setBothubBotStatus(dbPath, bot.botId, 'WORKING', nowMs);
    const rawMemories = listBotMemoryNotes(dbPath, { botId: bot.botId });
    const privacy = {
      ...bot.privacyPolicy,
      isolatePrivateMemoryInGroups: config.isolatePrivateMemoryInGroups !== false && bot.privacyPolicy.isolatePrivateMemoryInGroups !== false,
      redactSecretsInHandoffs: config.redactSecretsInHandoffs !== false && bot.privacyPolicy.redactSecretsInHandoffs !== false
    };
    // STRICT privacy invariant: GROUP rooms never see PRIVATE_1ON1 notes!
    const visibleMemories = filterBotMemoryForContext(rawMemories, room.kind, privacy, false);
    const roomSpaces = listSpaceArtifacts(dbPath, room.roomId);
    const canExec = !disableTaskDispatch && canBotExecuteWorkspaceTasks(bot);
    const effectiveWorkspace = String(workspacePath || room.workspacePath || bot.workspacePath || '').trim();

    const responderOutcome = await invokeBotResponderDetailed({
      bot,
      room,
      prompt,
      recentMessages: [...recentMessages, ...generatedMessages],
      memories: visibleMemories,
      spaces: roomSpaces,
      handoffFromBot,
      config,
      offlineMode,
      botResponder,
      modelConfigPath,
      workspacePath: effectiveWorkspace,
      canExecuteTasks: canExec,
      fetchImpl,
      env
    });
    const rawReply = responderOutcome.text;
    const directives = parseBotTurnDirectives(rawReply);
    const redacted = redactBotOutboundText(directives.cleanText || rawReply, privacy.redactSecretsInHandoffs);

    let spaceArtifactId = '';
    for (const upd of directives.spaceUpdates) {
      const safeContent = redactBotOutboundText(upd.content, privacy.redactSecretsInHandoffs).text;
      const lines = safeContent.split(/\r?\n/u).map((l) => l.replace(/^[-*•]\s*/u, '').trim()).filter(Boolean);
      const savedSpace = upsertSpaceArtifact(dbPath, {
        roomId: room.roomId,
        title: upd.title,
        kind: upd.kind,
        content: safeContent,
        ...(upd.kind === 'PLAN_CHECKLIST' && lines.length > 0
          ? { items: lines.slice(0, 20).map((txt, idx) => ({ itemId: `itm-${idx + 1}`, text: txt, done: false, ownerHandle: bot.handle })) }
          : {}),
        updatedBy: bot.handle
      }, nowMs);
      spaceArtifactId = savedSpace.spaceId;
      updatedSpaces.push(savedSpace);
    }

    let dispatchedTicket = null;
    const autoExecPrompt = !disableTaskDispatch
      && !responderOutcome.modelFailed
      && canExec
      && directives.actionCheckins.length === 0
      && !offlineMode
      && typeof botResponder !== 'function'
      && isExplicitExecutionRequest(prompt)
      ? prompt
      : '';
    const dispatchPrompt = !disableTaskDispatch
      ? (directives.taskDispatches[0] || autoExecPrompt)
      : '';

    let messageText = redacted.text;
    if (dispatchPrompt) {
      const dispatched = await dispatchBothubBackgroundTask({
        dbPath,
        room,
        bot,
        taskPrompt: dispatchPrompt,
        workspacePath: effectiveWorkspace,
        superagentDbPath,
        superagentConfigPath,
        spawnNow: spawnTaskNow,
        offlineMode,
        taskDispatcher,
        nowMs
      });
      if (dispatched?.ok && dispatched.ticket) {
        dispatchedTicket = dispatched.ticket;
        dispatchedTickets.push({
          ticketId: dispatched.ticket.ticketId,
          title: dispatched.ticket.title,
          status: dispatched.ticket.status,
          workspacePath: dispatched.ticket.mandate?.workspacePath || effectiveWorkspace,
          isolationMode: dispatched.ticket.mandate?.isolationMode || ''
        });
        const wsLabel = dispatched.ticket.mandate?.workspacePath || effectiveWorkspace || '默认/未绑定';
        const modeLabel = dispatched.ticket.mandate?.isolationMode || 'workspace_sandbox';
        const receipt = `🚀 已派发后台执行任务（工单 \`${dispatched.ticket.ticketId}\`，模式：${modeLabel}，工作区：${wsLabel}）。完成后会自动回传本群/会话；可用 /tickets 查看状态，或 /stop ${dispatched.ticket.ticketId} 终止。`;
        messageText = messageText ? `${messageText}\n\n${receipt}` : receipt;
      } else {
        const failReceipt = `⚠️ 派发后台执行任务失败：${dispatched?.error || '未知错误'}`;
        messageText = messageText ? `${messageText}\n\n${failReceipt}` : failReceipt;
      }
    }

    let checkinId = '';
    if (directives.actionCheckins.length > 0) {
      const chk = createApprovalCheckin(dbPath, {
        roomId: room.roomId,
        botId: bot.botId,
        kind: 'EXTERNAL_ACTION',
        title: `@${bot.handle} 请求人工确认操作`,
        summary: directives.actionCheckins.join('；'),
        pendingPayload: { description: directives.actionCheckins.join('；') },
        requestedBy: bot.handle
      }, nowMs);
      checkinId = chk.checkinId;
      generatedCheckins.push(chk);
      setBothubBotStatus(dbPath, bot.botId, 'WAITING_APPROVAL', nowMs);
    } else if (!dispatchedTicket) {
      setBothubBotStatus(dbPath, bot.botId, 'IDLE', nowMs);
    }

    const botMsg = appendBothubMessage(dbPath, {
      roomId: room.roomId,
      senderKind: 'BOT',
      senderId: bot.botId,
      senderName: bot.name,
      senderHandle: bot.handle,
      text: messageText,
      mentions: directives.handoffHandles,
      handoffFromBotId: handoffFromBot?.botId ?? '',
      handoffDepth,
      spaceArtifactId,
      checkinId,
      redacted: redacted.redacted,
      externalChannel
    }, nowMs);
    generatedMessages.push(botMsg);

    if (directives.handoffHandles.length > 0) {
      const verdict = evaluateBotHandoffGuard(
        room,
        bot.botId,
        directives.handoffHandles,
        roomBots,
        handoffDepth,
        [...currentVisited]
      );
      if (verdict.action === 'DISPATCH_NOW') {
        const nextBots = verdict.allowedBotIds
          .map((id) => roomBots.find((b) => b.botId === id))
          .filter(Boolean);
        await dispatchBotTurnChain({
          dbPath,
          config,
          room,
          allBots,
          targetBots: nextBots,
          prompt: `来自 @${bot.handle} 的接力请求：${redacted.text}`,
          recentMessages,
          handoffFromBot: bot,
          handoffDepth: handoffDepth + 1,
          visitedBotIds: [...currentVisited],
          externalChannel,
          offlineMode,
          botResponder,
          modelConfigPath,
          workspacePath: effectiveWorkspace,
          superagentDbPath,
          superagentConfigPath,
          spawnTaskNow,
          disableTaskDispatch,
          taskDispatcher,
          fetchImpl,
          env,
          generatedMessages,
          generatedCheckins,
          updatedSpaces,
          dispatchedTickets,
          nowMs: nowMs + 1
        });
      } else if (verdict.action === 'REQUIRE_CHECKIN') {
        const chk = createApprovalCheckin(dbPath, {
          roomId: room.roomId,
          botId: bot.botId,
          kind: 'BOT_HANDOFF',
          title: `确认跨 Bot 接力：@${bot.handle} → @${verdict.allowedHandles.join(', @')}`,
          summary: verdict.detail,
          pendingPayload: {
            fromBotId: bot.botId,
            targetBotIds: verdict.allowedBotIds,
            handoffDepth: handoffDepth + 1,
            prompt: redacted.text,
            visitedBotIds: [...currentVisited]
          },
          requestedBy: bot.handle
        }, nowMs);
        generatedCheckins.push(chk);
        const sysMsg = appendBothubMessage(dbPath, {
          roomId: room.roomId,
          senderKind: 'SYSTEM',
          senderId: 'handoff-guard',
          senderName: '接力护栏',
          senderHandle: 'guard',
          text: `${verdict.detail}（回复 /approve ${chk.checkinId} 放行接力，或 /reject ${chk.checkinId} 取消）`,
          checkinId: chk.checkinId
        }, nowMs);
        generatedMessages.push(sysMsg);
      } else if (verdict.reasonCode === 'MAX_HANDOFF_DEPTH_REACHED' || verdict.reasonCode === 'MENTION_ONLY_BLOCKS_HANDOFF') {
        const sysMsg = appendBothubMessage(dbPath, {
          roomId: room.roomId,
          senderKind: 'SYSTEM',
          senderId: 'handoff-guard',
          senderName: '接力护栏',
          senderHandle: 'guard',
          text: verdict.detail
        }, nowMs);
        generatedMessages.push(sysMsg);
      }
    }
  }
}

export async function resolveBothubCheckin({
  dbPath = defaultBothubDbPath(),
  configPath = defaultBothubConfigPath(),
  checkinId,
  approved = true,
  reviewerId = 'local-owner',
  note = '',
  offlineMode = false,
  botResponder = null,
  nowMs = Date.now()
} = {}) {
  const existing = getApprovalCheckin(dbPath, checkinId);
  if (!existing) throw new BothubStoreError('CHECKIN_NOT_FOUND', `Checkin ${checkinId} not found`);
  if (existing.status !== 'PENDING') {
    return { ok: true, alreadyResolved: true, checkin: existing };
  }
  const updated = updateApprovalCheckinStatus(dbPath, checkinId, {
    status: approved ? 'APPROVED' : 'REJECTED',
    reviewedBy: reviewerId,
    reviewNote: note
  }, nowMs);
  const bot = getBothubBot(dbPath, existing.botId);
  if (bot) setBothubBotStatus(dbPath, bot.botId, 'IDLE', nowMs);

  let followUp = null;
  let payload = {};
  try { payload = JSON.parse(existing.pendingPayloadJson || '{}'); } catch { payload = {}; }

  if (!approved) {
    const msg = appendBothubMessage(dbPath, {
      roomId: existing.roomId,
      senderKind: 'SYSTEM',
      senderId: reviewerId,
      senderName: '人工确认',
      senderHandle: 'approval',
      text: `已拒绝待确认操作「${existing.title}」（${checkinId}）${note ? `：${note}` : ''}。`,
      checkinId
    }, nowMs);
    return { ok: true, checkin: updated, message: msg };
  }

  if (existing.kind === 'ROUTINE_SIDE_EFFECT' && payload.routineId) {
    const routine = getBotRoutine(dbPath, payload.routineId);
    if (routine && bot) {
      const approvedIdx = Number(payload.approvedStepIndex ?? payload.nextStepIndex ?? 0);
      const logs = [...(Array.isArray(payload.completedLogs) ? payload.completedLogs : []), `[APPROVED:${approvedIdx}] 人工已确认放行`];
      followUp = await continueRoutineSteps({
        dbPath,
        roomId: existing.roomId,
        bot,
        routine,
        startStepIndex: approvedIdx,
        inputPrompt: String(payload.inputPrompt ?? ''),
        completedLogs: logs,
        nowMs
      });
    }
  } else if (existing.kind === 'BOT_HANDOFF' && Array.isArray(payload.targetBotIds) && payload.targetBotIds.length > 0) {
    const room = getBothubRoom(dbPath, existing.roomId);
    const allBots = listBothubBots(dbPath);
    const config = await loadBothubConfig(configPath);
    const nextBots = payload.targetBotIds.map((id) => allBots.find((b) => b.botId === id)).filter(Boolean);
    const generatedMessages = [];
    const generatedCheckins = [];
    const updatedSpaces = [];
    await dispatchBotTurnChain({
      dbPath,
      config,
      room,
      allBots,
      targetBots: nextBots,
      prompt: String(payload.prompt ?? ''),
      recentMessages: [],
      handoffFromBot: bot,
      handoffDepth: Number(payload.handoffDepth || 1),
      visitedBotIds: Array.isArray(payload.visitedBotIds) ? payload.visitedBotIds : [],
      offlineMode,
      botResponder,
      generatedMessages,
      generatedCheckins,
      updatedSpaces,
      nowMs
    });
    followUp = { generatedMessages, generatedCheckins, updatedSpaces };
  } else {
    const msg = appendBothubMessage(dbPath, {
      roomId: existing.roomId,
      senderKind: 'SYSTEM',
      senderId: reviewerId,
      senderName: '人工确认',
      senderHandle: 'approval',
      text: `已批准操作「${existing.title}」（${checkinId}）${note ? `：${note}` : ''}。`,
      checkinId
    }, nowMs);
    followUp = { message: msg };
  }

  return { ok: true, checkin: updated, followUp };
}

export async function sendBothubRoomMessage({
  dbPath = defaultBothubDbPath(),
  configPath = defaultBothubConfigPath(),
  roomId,
  text,
  senderId = 'local-owner',
  senderName = '我',
  senderHandle = 'owner',
  inviteCode = '',
  replyToMessageId = '',
  replyToBotId = '',
  externalChannel = '',
  isExternalChannel = false,
  requireExternalMention = false,
  offlineMode = false,
  botResponder = null,
  modelConfigPath = '',
  workspacePath = '',
  superagentDbPath = defaultSuperagentDbPath(),
  superagentConfigPath = defaultSuperagentConfigPath(),
  spawnTaskNow = true,
  disableTaskDispatch = false,
  taskDispatcher = null,
  fetchImpl = globalThis.fetch,
  env = process.env,
  nowMs = Date.now()
} = {}) {
  const cleanText = String(text ?? '').trim();
  if (!cleanText) throw new BothubStoreError('MESSAGE_EMPTY', 'Message text cannot be empty');
  let room = getBothubRoom(dbPath, roomId);
  if (!room) throw new BothubStoreError('ROOM_NOT_FOUND', `Room ${roomId} not found`);
  const cleanWorkspace = String(workspacePath ?? '').trim();
  if (cleanWorkspace && !room.workspacePath) {
    room = updateBothubRoom(dbPath, room.roomId, { workspacePath: cleanWorkspace }, nowMs);
  }
  const effectiveWorkspace = cleanWorkspace || room.workspacePath || '';
  const config = await loadBothubConfig(configPath);
  const allBots = listBothubBots(dbPath);

  if (senderId && !room.humanMembers.some((m) => m.actorId === senderId)) {
    if (inviteCode && inviteCode === room.inviteCode) {
      addHumanMemberToRoom(dbPath, room.roomId, { actorId: senderId, displayName: senderName, handle: senderHandle, role: 'member' }, nowMs);
    } else if (senderId === 'local-owner' || isExternalChannel) {
      addHumanMemberToRoom(dbPath, room.roomId, { actorId: senderId, displayName: senderName, handle: senderHandle, role: 'member' }, nowMs);
    }
  }

  const mentions = extractMessageMentions(cleanText);
  const userMsg = appendBothubMessage(dbPath, {
    roomId: room.roomId,
    senderKind: 'HUMAN',
    senderId,
    senderName,
    senderHandle,
    text: cleanText,
    mentions,
    replyToMessageId,
    externalChannel
  }, nowMs);

  // Fast Path Slash Commands (zero token)
  const slash = parseBothubSlashCommand(cleanText);
  if (slash.matched) {
    let replyText = '';
    if (slash.kind === 'help') {
      replyText = buildBothubHelpText();
    } else if (slash.kind === 'bots') {
      const mounted = room.botIds.map((id) => allBots.find((b) => b.botId === id)).filter(Boolean);
      replyText = mounted.map((b) => `- @${b.handle} (${b.name}) · ${b.status}`).join('\n') || '当前房间暂无挂载 Bot';
    } else if (slash.kind === 'members') {
      replyText = room.humanMembers.map((m) => `- ${m.displayName} (@${m.handle}, ${m.role})`).join('\n');
    } else if (slash.kind === 'invite') {
      if (slash.argsText) {
        const added = addHumanMemberToRoom(dbPath, room.roomId, { displayName: slash.argsText, handle: slash.argsText }, nowMs);
        replyText = `已邀请人类协作者「${added.member.displayName}」(@${added.member.handle}) 加入群聊。房间邀请码：${room.inviteCode}`;
      } else {
        replyText = `当前群聊邀请码：${room.inviteCode}（可使用 /invite 张三 直接加入，或携邀请码发言加入）。`;
      }
    } else if (slash.kind === 'add-bot') {
      const targetBot = getBothubBot(dbPath, slash.target);
      if (!targetBot) replyText = `未找到 Bot：${slash.target}`;
      else {
        const nextIds = [...new Set([...room.botIds, targetBot.botId])].slice(0, MAX_BOTS_PER_ROOM);
        updateBothubRoom(dbPath, room.roomId, { botIds: nextIds }, nowMs);
        replyText = `已将 @${targetBot.handle} 挂载到当前房间（当前 ${nextIds.length}/${MAX_BOTS_PER_ROOM}）。`;
      }
    } else if (slash.kind === 'remove-bot') {
      const targetBot = getBothubBot(dbPath, slash.target);
      if (!targetBot) replyText = `未找到 Bot：${slash.target}`;
      else if (room.botIds.length <= 1) replyText = '房间至少需要保留 1 个常驻 Bot。';
      else {
        const nextIds = room.botIds.filter((id) => id !== targetBot.botId);
        updateBothubRoom(dbPath, room.roomId, { botIds: nextIds }, nowMs);
        replyText = `已将 @${targetBot.handle} 移出当前房间。`;
      }
    } else if (slash.kind === 'policy') {
      const policy = ['auto', 'mention_only', 'ask_before_handoff'].includes(slash.target) ? slash.target : room.handoffPolicy;
      const depth = slash.remainder ? Math.max(1, Math.min(MAX_HANDOFF_DEPTH_LIMIT, Number(slash.remainder) || room.maxHandoffDepth)) : room.maxHandoffDepth;
      updateBothubRoom(dbPath, room.roomId, { handoffPolicy: policy, maxHandoffDepth: depth }, nowMs);
      replyText = `已更新群聊接力护栏：policy=${policy}，maxHandoffDepth=${depth}`;
    } else if (slash.kind === 'space') {
      const spaces = listSpaceArtifacts(dbPath, room.roomId);
      replyText = spaces.length > 0
        ? spaces.map((s) => `- 「${s.title}」(${s.kind}, v${s.version}) share=${s.shareToken}`).join('\n')
        : '当前房间暂无共享 Space 卡片。';
    } else if (slash.kind === 'remember' || slash.kind === 'rule') {
      const rawRule = String(slash.argsText ?? '').trim();
      const ruleMentions = extractMessageMentions(rawRule);
      const mountedBots = room.botIds
        .map((id) => allBots.find((b) => b.botId === id))
        .filter(Boolean);
      let targetBots = [];
      let content = rawRule;
      if (ruleMentions.includes('all')) {
        targetBots = mountedBots;
        content = rawRule.replace(/(?:^|\s)@all\b/giu, ' ').trim();
      } else if (ruleMentions.length > 0) {
        const mentionedBot = mountedBots.find((b) => b.handle.toLowerCase() === ruleMentions[0]);
        if (mentionedBot) {
          targetBots = [mentionedBot];
          content = rawRule.replace(new RegExp(`(?:^|\\s)@${ruleMentions[0]}\\b`, 'iu'), ' ').trim();
        }
      }
      if (targetBots.length === 0) {
        const fallbackBot = mountedBots[0] || allBots[0];
        if (fallbackBot) targetBots = [fallbackBot];
      }
      if (!content || targetBots.length === 0) {
        replyText = '用法：/remember [@handle] <持久规则内容>（例如：/remember 以后先列风险再给方案）';
      } else {
        const scope = room.kind === 'DIRECT' ? 'PRIVATE_1ON1' : 'SHARED_PUBLIC';
        const fieldTag = room.kind === 'DIRECT' ? 'private_note' : 'public_summary';
        for (const tb of targetBots) {
          addBotMemoryNote(dbPath, {
            botId: tb.botId,
            scope,
            fieldTag,
            content,
            sourceRoomId: room.roomId,
            createdBy: senderId || 'local-owner'
          }, nowMs);
        }
        const scopeLabel = room.kind === 'DIRECT'
          ? '1:1 私密持久规则（群聊与跨 Bot 协调自动隔离）'
          : '群聊共享规则';
        const primaryTarget = targetBots[0];
        const ruleMsg = appendBothubMessage(dbPath, {
          roomId: room.roomId,
          senderKind: 'BOT',
          senderId: primaryTarget.botId,
          senderName: primaryTarget.name,
          senderHandle: primaryTarget.handle,
          text: `已记住${scopeLabel}${targetBots.length > 1 ? `（同步给 @${targetBots.map((b) => b.handle).join(', @')}）` : ''}：${content}`,
          externalChannel
        }, nowMs + 1);
        return {
          ok: true,
          route: 'SLASH_REMEMBER',
          userMessage: userMsg,
          generatedMessages: [ruleMsg],
          generatedCheckins: [],
          updatedSpaces: []
        };
      }
    } else if (slash.kind === 'task') {
      if (disableTaskDispatch) {
        replyText = '当前处于后台 Worker 执行上下文中，已阻止递归派发任务。';
      } else {
        const rawTask = String(slash.argsText ?? '').trim();
        const taskMentions = extractMessageMentions(rawTask);
        const mountedBots = room.botIds
          .map((id) => allBots.find((b) => b.botId === id))
          .filter(Boolean);
        let taskBot = null;
        let taskPrompt = rawTask;
        if (taskMentions.length > 0) {
          const matched = mountedBots.find((b) => b.handle.toLowerCase() === taskMentions[0]);
          if (matched) {
            taskBot = matched;
            taskPrompt = rawTask.replace(new RegExp(`(?:^|\\s)@${taskMentions[0]}\\b`, 'iu'), ' ').trim();
          }
        }
        if (!taskBot) {
          taskBot = mountedBots.find((b) => canBotExecuteWorkspaceTasks(b)) || mountedBots[0] || allBots[0];
        }
        if (!taskPrompt || !taskBot) {
          replyText = '用法：/task [@handle] <任务描述>（例如：/task @dot 编译exe）';
        } else {
          const dispatched = await dispatchBothubBackgroundTask({
            dbPath,
            room,
            bot: taskBot,
            taskPrompt,
            workspacePath: effectiveWorkspace,
            superagentDbPath,
            superagentConfigPath,
            spawnNow: spawnTaskNow,
            offlineMode,
            taskDispatcher,
            nowMs
          });
          if (dispatched?.ok && dispatched.ticket) {
            const wsLabel = dispatched.ticket.mandate?.workspacePath || effectiveWorkspace || '默认/未绑定';
            const modeLabel = dispatched.ticket.mandate?.isolationMode || 'workspace_sandbox';
            const botMsg = appendBothubMessage(dbPath, {
              roomId: room.roomId,
              senderKind: 'BOT',
              senderId: taskBot.botId,
              senderName: taskBot.name,
              senderHandle: taskBot.handle,
              text: `🚀 已派发后台执行任务：${taskPrompt}\n工单：\`${dispatched.ticket.ticketId}\`（模式：${modeLabel}，工作区：${wsLabel}）。完成后会自动回传本群/会话；可用 /tickets 查看状态，或 /stop ${dispatched.ticket.ticketId} 终止。`,
              externalChannel
            }, nowMs + 1);
            return {
              ok: true,
              route: 'SLASH_TASK',
              userMessage: userMsg,
              generatedMessages: [botMsg],
              generatedCheckins: [],
              updatedSpaces: [],
              dispatchedTickets: [{
                ticketId: dispatched.ticket.ticketId,
                title: dispatched.ticket.title,
                status: dispatched.ticket.status,
                workspacePath: dispatched.ticket.mandate?.workspacePath || effectiveWorkspace,
                isolationMode: dispatched.ticket.mandate?.isolationMode || ''
              }]
            };
          }
          replyText = `派发后台执行任务失败：${dispatched?.error || '未知错误'}`;
        }
      }
    } else if (slash.kind === 'tickets') {
      const open = listOpenSuperagentTickets(superagentDbPath, 20);
      replyText = open.length === 0
        ? '当前没有活跃的后台执行工单。'
        : open.map((t) => `- [${t.status}] ${t.ticketId}: ${t.title}`).join('\n');
    } else if (slash.kind === 'stop') {
      if (!slash.target) replyText = '请指定工单 ID，例如：/stop sa-xxxx';
      else {
        const res = await stopSuperagentTicket({ dbPath: superagentDbPath, ticketId: slash.target, reason: slash.remainder || 'BotHub 手动停止', nowMs });
        if (res.ok) {
          const botId = res.ticket?.channelMeta?.bothubBotId;
          if (botId) setBothubBotStatus(dbPath, botId, 'IDLE', nowMs);
          replyText = `已停止工单 ${slash.target}`;
        } else {
          replyText = `停止失败：${res.error}`;
        }
      }
    } else if (slash.kind === 'adopt') {
      if (!slash.target) replyText = '请指定工单 ID，例如：/adopt sa-xxxx';
      else {
        const res = await adoptSuperagentTicket({ dbPath: superagentDbPath, ticketId: slash.target, nowMs });
        replyText = res.ok ? `已采纳并合并工单 ${slash.target}` : `采纳失败：${res.error}`;
      }
    } else if (slash.kind === 'discard') {
      if (!slash.target) replyText = '请指定工单 ID，例如：/discard sa-xxxx';
      else {
        const res = await discardSuperagentTicket({ dbPath: superagentDbPath, ticketId: slash.target, nowMs });
        replyText = res.ok ? `已丢弃工单 ${slash.target} 的隔离改动` : `丢弃失败：${res.error}`;
      }
    } else if (slash.kind === 'teach') {
      const parts = slash.argsText.split('|');
      const title = parts.length > 1 ? parts[0].trim() : '示范教学流程';
      const spec = parts.length > 1 ? parts.slice(1).join('|').trim() : slash.argsText;
      const primaryBotId = room.botIds[0] || allBots[0]?.botId || 'bot-grok-ops';
      const taught = await teachBotRoutine({ dbPath, botIdOrHandle: primaryBotId, title, demonstrationText: spec, nowMs });
      replyText = `已为 @${taught.bot.handle} 沉淀流程「${taught.routine.title}」（${taught.routine.routineId}，共 ${taught.routine.steps.length} 步）。使用 /routine ${taught.routine.routineId} 运行。`;
    } else if (slash.kind === 'routine') {
      const runRes = await runBotRoutine({ dbPath, roomId: room.roomId, routineId: slash.target, inputPrompt: slash.remainder, nowMs });
      return {
        ok: true,
        route: 'SLASH_ROUTINE',
        userMessage: userMsg,
        generatedMessages: [runRes.message],
        generatedCheckins: runRes.checkin ? [runRes.checkin] : [],
        updatedSpaces: []
      };
    } else if (slash.kind === 'pact') {
      const pactRes = await runBotCoordinationPact({ dbPath, configPath, roomId: room.roomId, topic: slash.argsText || '协作对齐', offlineMode, botResponder, nowMs });
      return {
        ok: true,
        route: 'SLASH_PACT',
        userMessage: userMsg,
        generatedMessages: [pactRes.message],
        generatedCheckins: [],
        updatedSpaces: [pactRes.space],
        pact: pactRes.pact
      };
    } else if (slash.kind === 'approve' || slash.kind === 'reject') {
      const res = await resolveBothubCheckin({
        dbPath,
        configPath,
        checkinId: slash.target,
        approved: slash.kind === 'approve',
        reviewerId: senderId,
        note: slash.remainder,
        offlineMode,
        botResponder,
        nowMs
      });
      return {
        ok: true,
        route: `SLASH_${slash.kind.toUpperCase()}`,
        userMessage: userMsg,
        generatedMessages: res.message ? [res.message] : (res.followUp?.generatedMessages ?? (res.followUp?.message ? [res.followUp.message] : [])),
        generatedCheckins: [res.checkin],
        updatedSpaces: res.followUp?.updatedSpaces ?? []
      };
    }
    const sysMsg = appendBothubMessage(dbPath, {
      roomId: room.roomId,
      senderKind: 'SYSTEM',
      senderId: 'bothub-system',
      senderName: 'BotHub 助手',
      senderHandle: 'system',
      text: replyText,
      externalChannel
    }, nowMs + 1);
    return { ok: true, route: 'SLASH_COMMAND', userMessage: userMsg, generatedMessages: [sysMsg], generatedCheckins: [], updatedSpaces: [] };
  }

  // Routine trigger phrase check
  const routines = listBotRoutines(dbPath).filter((r) => r.enabled && room.botIds.includes(r.botId));
  const lowerInput = cleanText.toLowerCase();
  const matchedRoutine = routines.find((r) => r.triggerPhrases.some((p) => p && lowerInput.includes(p.toLowerCase())));
  if (matchedRoutine) {
    const runRes = await runBotRoutine({ dbPath, roomId: room.roomId, routineId: matchedRoutine.routineId, inputPrompt: cleanText, nowMs });
    return {
      ok: true,
      route: 'ROUTINE_TRIGGERED',
      userMessage: userMsg,
      generatedMessages: [runRes.message],
      generatedCheckins: runRes.checkin ? [runRes.checkin] : [],
      updatedSpaces: []
    };
  }

  const selection = selectGroupRespondingBots(room, allBots, cleanText, {
    replyToBotId,
    isExternalChannel,
    requireExternalMention
  });
  if (selection.selectedBotIds.length === 0) {
    return {
      ok: true,
      route: selection.reasonCode,
      selection,
      userMessage: userMsg,
      generatedMessages: [],
      generatedCheckins: [],
      updatedSpaces: []
    };
  }

  const targetBots = selection.selectedBotIds.map((id) => allBots.find((b) => b.botId === id)).filter(Boolean);
  const generatedMessages = [];
  const generatedCheckins = [];
  const updatedSpaces = [];
  const dispatchedTickets = [];
  await dispatchBotTurnChain({
    dbPath,
    config,
    room: getBothubRoom(dbPath, room.roomId),
    allBots,
    targetBots,
    prompt: cleanText,
    recentMessages: [],
    handoffDepth: 0,
    visitedBotIds: [],
    externalChannel,
    offlineMode,
    botResponder,
    modelConfigPath,
    workspacePath: effectiveWorkspace,
    superagentDbPath,
    superagentConfigPath,
    spawnTaskNow,
    disableTaskDispatch,
    taskDispatcher,
    fetchImpl,
    env,
    generatedMessages,
    generatedCheckins,
    updatedSpaces,
    dispatchedTickets,
    nowMs: nowMs + 1
  });

  return {
    ok: true,
    route: selection.reasonCode,
    selection,
    userMessage: userMsg,
    generatedMessages,
    generatedCheckins,
    updatedSpaces,
    dispatchedTickets
  };
}

export function formatBothubOutboundSummary(messages = []) {
  const lines = messages.map((m) => `@${m.senderHandle}: ${m.text}`);
  return `${BOTHUB_SELF_ECHO_MARKER}\n${lines.join('\n\n')}`;
}
