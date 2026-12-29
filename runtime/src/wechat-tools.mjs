// Host `dda wechat` command handler and iLink polling/reply orchestration.
// Credentials live in `<configDir>/wechat-secrets.json` (0o600) or env `DDA_WECHAT_BOT_TOKEN`.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arg, argValue, currentArgs, hasFlag } from './host/cli-args-and-commands.mjs';
import {
  DEFAULT_WECHAT_ILINK_BASE_URL,
  WECHAT_REASONING_EFFORTS,
  WECHAT_THREAD_MODES,
  WechatStoreError,
  appendWechatRecentMessage,
  claimWechatPollerLease,
  clearWechatBotSecret,
  defaultWechatConfigPath,
  defaultWechatSecretsPath,
  defaultWechatStatePath,
  loadWechatConfig,
  loadWechatState,
  releaseWechatPollerLease,
  rememberWechatMessageKey,
  resolveWechatBotToken,
  saveWechatBotSecret,
  saveWechatState,
  toSanitizedWechatView,
  updateWechatConfig
} from './wechat-store.mjs';
import {
  extractWechatInboundText,
  fetchWechatBotQrCode,
  fetchWechatTypingTicket,
  fetchWechatUpdates,
  pollWechatBotQrStatus,
  sendWechatImage,
  sendWechatText,
  sendWechatTyping
} from './wechat-ilink.mjs';
import { resolveGovernedWechatImage } from './wechat-image.mjs';
import { renderQrSvg, renderQrTerminal } from './wechat-qrcode.mjs';
import {
  createWechatRemoteCoordinator,
  formatWechatApprovalPrompt,
  formatWechatClarificationPrompt
} from './wechat-remote-auth.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME_ENTRY_PATH = join(HERE, 'index.mjs');
const TYPING_TICKET_TTL_MS = 12 * 60 * 60 * 1000;

export function isWechatSenderAllowed(senderId, ownerUserId, allowedUsers = []) {
  const cleanSender = String(senderId ?? '').trim();
  if (!cleanSender) return false;
  const cleanOwner = String(ownerUserId ?? '').trim();
  const normalizedAllowed = (Array.isArray(allowedUsers) ? allowedUsers : [])
    .map((item) => String(item ?? '').trim())
    .filter(Boolean);
  if (!cleanOwner && normalizedAllowed.length === 0) return false;
  if (cleanOwner && cleanSender === cleanOwner) return true;
  return normalizedAllowed.includes('*') || normalizedAllowed.includes(cleanSender);
}

export function parseWechatSlashCommand(rawText) {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower === '/help' || lower === '/?' || trimmed === '帮助' || trimmed === '/帮助') {
    return { kind: 'help', remainderPrompt: '' };
  }
  if (lower === '/status' || trimmed === '/状态') {
    return { kind: 'status', remainderPrompt: '' };
  }
  if (lower === '/new' || lower === '/reset' || trimmed === '/新对话') {
    return { kind: 'new', remainderPrompt: '' };
  }
  for (const prefix of ['/new ', '/new\n', '/reset ', '/reset\n', '/新对话 ', '/新对话\n']) {
    if (lower.startsWith(prefix)) {
      return { kind: 'new', remainderPrompt: trimmed.slice(prefix.length).trim() };
    }
  }
  return undefined;
}

export function buildWechatHelpText() {
  return [
    'DDA 微信助手指令说明：',
    '- 直接发送文字：向本机 DDA 下发任务或继续当前对话',
    '- /pending（或 /待审批）：查看当前等待授权或补充说明的请求',
    '- 补充说明：回复选项数字（1-4）或直接回复说明文字（不会批准任何操作）',
    '- 常规操作授权：回复「批准」/「本任务批准」/「始终允许」或「拒绝」（多条时前加 #编号）',
    '- 高危操作授权：必须回复「确认批准 编号」（如 确认批准 A3F9）或「拒绝」',
    '- /new（或 /new 任务内容）：清空当前上下文并开启新对话',
    '- /status：查看当前绑定的工作区、会话模式与模型状态',
    '- /help：查看本帮助说明'
  ].join('\n');
}

function sanitizeWechatThreadSegment(value, fallback = 'user') {
  const cleaned = String(value ?? '').trim().replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 64);
  return cleaned || fallback;
}

export function buildWechatSuperagentThreadKey(fromUserId, topicSeq = 1) {
  const seq = Number.isFinite(topicSeq) && topicSeq > 0 ? Math.floor(topicSeq) : 1;
  return `wechat:${sanitizeWechatThreadSegment(fromUserId, 'user')}:topic-${seq}`;
}

function buildWechatStatusText(config, session) {
  const ws = config.unboundProject || !config.workspacePath ? '通用对话（未绑定项目）' : config.workspacePath;
  const mode = config.threadMode === 'superagent'
    ? 'SuperAgent 双层并发调度'
    : (config.threadMode === 'reuse_thread' ? '延续同一会话' : '每条消息新建会话');
  const modelText = config.model || '默认模型';
  const threadText = config.threadMode === 'superagent'
    ? (session?.superagentThreadKey || buildWechatSuperagentThreadKey(config.ownerUserId, session?.superagentTopicSeq || 1))
    : (session?.threadId || '（尚未建立）');
  return [
    'DDA 微信通道状态：',
    `- 状态：${config.enabled ? '已启用' : '已暂停'}`,
    `- 远程授权：${config.remoteApproval !== false ? '已开启' : '已关闭'}`,
    `- 工作区：${ws}`,
    `- 会话模式：${mode}`,
    `- 当前会话 ID：${threadText}`,
    `- 模型：${modelText}`
  ].join('\n');
}

function computeMessageKey(msg, fromUserId, text) {
  const explicitId = msg?.message_id ?? msg?.msg_id ?? msg?.seq ?? msg?.client_id;
  if (explicitId !== undefined && explicitId !== null && String(explicitId).trim()) {
    return `id:${fromUserId}:${String(explicitId).trim()}`;
  }
  const digest = createHash('sha256')
    .update(`${fromUserId}|${msg?.create_time_ms ?? ''}|${msg?.context_token ?? ''}|${text}`)
    .digest('hex')
    .slice(0, 16);
  return `h:${digest}`;
}

async function resolveCachedTypingTicket({
  state,
  config,
  botToken,
  userId,
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest
}) {
  const session = state.userSessions[userId] ?? {};
  const now = Date.now();
  if (session.typingTicket && session.typingTicketAtMs && now - session.typingTicketAtMs < TYPING_TICKET_TTL_MS) {
    return session.typingTicket;
  }
  const ticket = await fetchWechatTypingTicket({
    baseUrl: config.baseUrl,
    botToken,
    userId,
    fetchImpl,
    lookupImpl,
    allowPrivateHostsForTest
  });
  if (ticket) {
    state.userSessions[userId] = {
      ...session,
      typingTicket: ticket,
      typingTicketAtMs: now,
      updatedAtMs: now
    };
  }
  return ticket;
}

export async function pollWechatOnce({
  configPath = defaultWechatConfigPath(),
  secretsPath = defaultWechatSecretsPath(),
  statePath = defaultWechatStatePath(),
  env = process.env,
  pollerOwner = 'cli-daemon',
  pid = process.pid,
  force = false,
  timeoutMs = 25_000,
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false,
  signal
} = {}) {
  const config = await loadWechatConfig(configPath, { allowPrivateHostsForTest });
  const tokenInfo = await resolveWechatBotToken({ secretsPath, env });
  if (!config.enabled && !force) {
    const state = await loadWechatState(statePath);
    return { ok: true, skipped: 'DISABLED', inbound: [], ...toSanitizedWechatView(config, state, tokenInfo) };
  }
  if (!tokenInfo.token) {
    const state = await loadWechatState(statePath);
    return { ok: false, error: 'WECHAT_NOT_BOUND', inbound: [], ...toSanitizedWechatView(config, state, tokenInfo) };
  }

  const lease = await claimWechatPollerLease({
    statePath,
    owner: pollerOwner,
    pid,
    ttlMs: Math.max(45_000, timeoutMs + 20_000)
  });
  if (!lease.acquired) {
    return {
      ok: true,
      skipped: 'POLLER_BUSY',
      holder: lease.holder,
      inbound: [],
      ...toSanitizedWechatView(config, lease.state, tokenInfo)
    };
  }

  const state = lease.state;
  const nowMs = Date.now();
  state.lastPollAtMs = nowMs;

  if (state.tokenExpired && !force) {
    await saveWechatState(state, statePath);
    return { ok: false, error: 'WECHAT_TOKEN_EXPIRED', inbound: [], ...toSanitizedWechatView(config, state, tokenInfo) };
  }

  let updates;
  try {
    updates = await fetchWechatUpdates({
      baseUrl: config.baseUrl,
      botToken: tokenInfo.token,
      getUpdatesBuf: state.getUpdatesBuf,
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest,
      timeoutMs,
      signal
    });
  } catch (error) {
    state.lastError = error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300);
    await saveWechatState(state, statePath);
    return {
      ok: false,
      error: state.lastError,
      inbound: [],
      ...toSanitizedWechatView(config, state, tokenInfo)
    };
  }

  if (updates.tokenExpired) {
    state.tokenExpired = true;
    state.lastError = 'WECHAT_TOKEN_EXPIRED';
    await saveWechatState(state, statePath);
    return { ok: false, error: 'WECHAT_TOKEN_EXPIRED', inbound: [], ...toSanitizedWechatView(config, state, tokenInfo) };
  }
  if (!updates.ok) {
    state.lastError = updates.errmsg || `WECHAT_ILINK_ERR_${updates.errcode ?? 'UNKNOWN'}`;
    await saveWechatState(state, statePath);
    return { ok: false, error: state.lastError, inbound: [], ...toSanitizedWechatView(config, state, tokenInfo) };
  }

  state.tokenExpired = false;
  state.lastError = '';
  state.getUpdatesBuf = updates.getUpdatesBuf;

  const inbound = [];
  let stateDirty = true;

  for (const msg of updates.msgs ?? []) {
    if (!msg || typeof msg !== 'object') continue;
    const fromUserId = typeof msg.from_user_id === 'string' ? msg.from_user_id.trim() : '';
    const contextToken = typeof msg.context_token === 'string' ? msg.context_token.trim() : '';
    if (!fromUserId || (config.botId && fromUserId === config.botId)) continue;

    const text = extractWechatInboundText(msg.item_list);
    if (!text) continue;

    const messageKey = computeMessageKey(msg, fromUserId, text);
    if (!rememberWechatMessageKey(state, messageKey)) continue;

    if (!isWechatSenderAllowed(fromUserId, config.ownerUserId, config.allowedUsers)) {
      appendWechatRecentMessage(state, {
        direction: 'IN',
        status: 'REJECTED',
        userId: fromUserId,
        preview: text,
        error: 'UNAUTHORIZED_SENDER'
      }, [tokenInfo.token]);
      continue;
    }

    const session = state.userSessions[fromUserId] ?? { updatedAtMs: Date.now() };
    state.userSessions[fromUserId] = {
      ...session,
      ...(contextToken ? { lastContextToken: contextToken } : {}),
      updatedAtMs: Date.now()
    };

    const slash = parseWechatSlashCommand(text);
    if (slash?.kind === 'help') {
      appendWechatRecentMessage(state, { direction: 'IN', status: 'RECEIVED', userId: fromUserId, preview: text }, [tokenInfo.token]);
      if (contextToken) {
        const helpText = buildWechatHelpText();
        await sendWechatText({
          baseUrl: config.baseUrl,
          botToken: tokenInfo.token,
          toUserId: fromUserId,
          contextToken,
          text: helpText,
          fetchImpl,
          lookupImpl,
          allowPrivateHostsForTest
        }).catch(() => undefined);
        appendWechatRecentMessage(state, { direction: 'OUT', status: 'REPLIED', userId: fromUserId, preview: helpText }, [tokenInfo.token]);
      }
      continue;
    }

    if (slash?.kind === 'status') {
      appendWechatRecentMessage(state, { direction: 'IN', status: 'RECEIVED', userId: fromUserId, preview: text }, [tokenInfo.token]);
      if (contextToken) {
        const statusText = buildWechatStatusText(config, state.userSessions[fromUserId]);
        await sendWechatText({
          baseUrl: config.baseUrl,
          botToken: tokenInfo.token,
          toUserId: fromUserId,
          contextToken,
          text: statusText,
          fetchImpl,
          lookupImpl,
          allowPrivateHostsForTest
        }).catch(() => undefined);
        appendWechatRecentMessage(state, { direction: 'OUT', status: 'REPLIED', userId: fromUserId, preview: statusText }, [tokenInfo.token]);
      }
      continue;
    }

    let promptToRun = text;
    let forceNewThread = config.threadMode !== 'reuse_thread';
    if (slash?.kind === 'new') {
      delete state.userSessions[fromUserId].threadId;
      const nextTopicSeq = (Number.isInteger(state.userSessions[fromUserId].superagentTopicSeq)
        ? state.userSessions[fromUserId].superagentTopicSeq
        : 1) + 1;
      state.userSessions[fromUserId].superagentTopicSeq = nextTopicSeq;
      state.userSessions[fromUserId].superagentThreadKey = buildWechatSuperagentThreadKey(fromUserId, nextTopicSeq);
      stateDirty = true;
      forceNewThread = true;
      if (!slash.remainderPrompt) {
        appendWechatRecentMessage(state, { direction: 'IN', status: 'RECEIVED', userId: fromUserId, preview: text }, [tokenInfo.token]);
        if (contextToken) {
          const resetMsg = config.threadMode === 'superagent'
            ? `已开启新 SuperAgent 话题（${state.userSessions[fromUserId].superagentThreadKey}），下一条消息将创建独立并发工单。`
            : '已开启新会话，下一条消息将在全新上下文中执行。';
          await sendWechatText({
            baseUrl: config.baseUrl,
            botToken: tokenInfo.token,
            toUserId: fromUserId,
            contextToken,
            text: resetMsg,
            fetchImpl,
            lookupImpl,
            allowPrivateHostsForTest
          }).catch(() => undefined);
          appendWechatRecentMessage(state, { direction: 'OUT', status: 'REPLIED', userId: fromUserId, preview: resetMsg }, [tokenInfo.token]);
        }
        continue;
      }
      promptToRun = slash.remainderPrompt;
    }

    let superagentThreadKey = '';
    if (config.threadMode === 'superagent') {
      const topicSeq = Number.isInteger(state.userSessions[fromUserId].superagentTopicSeq) && state.userSessions[fromUserId].superagentTopicSeq > 0
        ? state.userSessions[fromUserId].superagentTopicSeq
        : 1;
      superagentThreadKey = state.userSessions[fromUserId].superagentThreadKey
        || buildWechatSuperagentThreadKey(fromUserId, topicSeq);
      state.userSessions[fromUserId].superagentTopicSeq = topicSeq;
      state.userSessions[fromUserId].superagentThreadKey = superagentThreadKey;
      stateDirty = true;
    }

    const threadId = forceNewThread ? '' : (state.userSessions[fromUserId].threadId || '');
    appendWechatRecentMessage(state, {
      direction: 'IN',
      status: 'RECEIVED',
      userId: fromUserId,
      preview: promptToRun,
      ...(threadId ? { threadId } : {})
    }, [tokenInfo.token]);

    // Best-effort typing indicator.
    if (contextToken) {
      const ticket = await resolveCachedTypingTicket({
        state,
        config,
        botToken: tokenInfo.token,
        userId: fromUserId,
        fetchImpl,
        lookupImpl,
        allowPrivateHostsForTest
      });
      if (ticket) {
        await sendWechatTyping({
          baseUrl: config.baseUrl,
          botToken: tokenInfo.token,
          userId: fromUserId,
          typingTicket: ticket,
          typing: true,
          fetchImpl,
          lookupImpl,
          allowPrivateHostsForTest
        });
      }
    }

    inbound.push({
      messageKey,
      fromUserId,
      contextToken,
      prompt: promptToRun,
      threadMode: config.threadMode,
      ...(superagentThreadKey ? { superagentThreadKey } : {}),
      ...(threadId ? { threadId } : {}),
      workspacePath: config.unboundProject ? '' : config.workspacePath,
      unboundProject: config.unboundProject !== false,
      ...(config.model ? { model: config.model } : {}),
      reasoningEffort: config.reasoningEffort || 'auto'
    });
  }

  if (stateDirty) {
    await saveWechatState(state, statePath);
  }
  return {
    ok: true,
    inbound,
    ...toSanitizedWechatView(config, state, tokenInfo)
  };
}

export async function completeWechatReply({
  configPath = defaultWechatConfigPath(),
  secretsPath = defaultWechatSecretsPath(),
  statePath = defaultWechatStatePath(),
  env = process.env,
  toUserId,
  contextToken,
  text,
  imagePath,
  workspaceRoot,
  status = 'SUCCEEDED',
  error: errorMessage,
  threadId,
  runId,
  bindThread = true,
  keepTyping = false,
  fetchImpl,
  lookupImpl,
  allowPrivateHostsForTest = false
} = {}) {
  const config = await loadWechatConfig(configPath, { allowPrivateHostsForTest });
  const tokenInfo = await resolveWechatBotToken({ secretsPath, env });
  const state = await loadWechatState(statePath);
  if (!tokenInfo.token) {
    return { ok: false, error: 'WECHAT_NOT_BOUND' };
  }
  const targetUser = String(toUserId || config.ownerUserId || '').trim();
  if (!isWechatSenderAllowed(targetUser, config.ownerUserId, config.allowedUsers)) {
    return { ok: false, error: 'WECHAT_RECIPIENT_FORBIDDEN' };
  }
  const effectiveContext = String(contextToken || state.userSessions[targetUser]?.lastContextToken || '').trim();
  if (!targetUser) return { ok: false, error: 'WECHAT_TO_USER_ID_REQUIRED' };
  if (!effectiveContext) return { ok: false, error: 'WECHAT_CONTEXT_TOKEN_REQUIRED' };

  const session = state.userSessions[targetUser] ?? { updatedAtMs: Date.now() };
  if (!keepTyping && session.typingTicket) {
    await sendWechatTyping({
      baseUrl: config.baseUrl,
      botToken: tokenInfo.token,
      userId: targetUser,
      typingTicket: session.typingTicket,
      typing: false,
      fetchImpl,
      lookupImpl,
      allowPrivateHostsForTest
    });
  }

  if (bindThread && config.threadMode === 'reuse_thread' && threadId) {
    session.threadId = String(threadId);
  }
  session.lastContextToken = effectiveContext;
  session.updatedAtMs = Date.now();
  state.userSessions[targetUser] = session;

  const isFailed = String(status).toUpperCase() === 'FAILED';
  const cleanImagePath = typeof imagePath === 'string' ? imagePath.trim() : '';
  const replyText = isFailed
    ? `任务执行失败：${String(errorMessage || text || '未知错误').slice(0, 600)}`
    : String(text || (cleanImagePath ? '' : '任务已完成。'));

  try {
    let sent;
    let previewText = replyText;
    if (cleanImagePath && !isFailed) {
      const prepared = await resolveGovernedWechatImage({
        imagePath: cleanImagePath,
        workspaceRoot: workspaceRoot || (!config.unboundProject ? config.workspacePath : '') || process.cwd()
      });
      previewText = `[图片] ${prepared.displayPath}${replyText ? ` · ${replyText}` : ''}`;
      sent = await sendWechatImage({
        baseUrl: config.baseUrl,
        botToken: tokenInfo.token,
        toUserId: targetUser,
        contextToken: effectiveContext,
        imageBytes: prepared.bytes,
        caption: replyText,
        fetchImpl,
        lookupImpl,
        allowPrivateHostsForTest
      });
    } else {
      sent = await sendWechatText({
        baseUrl: config.baseUrl,
        botToken: tokenInfo.token,
        toUserId: targetUser,
        contextToken: effectiveContext,
        text: replyText,
        fetchImpl,
        lookupImpl,
        allowPrivateHostsForTest
      });
    }
    if (sent.tokenExpired) {
      state.tokenExpired = true;
      state.lastError = 'WECHAT_TOKEN_EXPIRED';
      appendWechatRecentMessage(state, {
        direction: 'OUT',
        status: 'FAILED',
        userId: targetUser,
        preview: previewText,
        threadId,
        runId,
        error: 'WECHAT_TOKEN_EXPIRED'
      }, [tokenInfo.token]);
      await saveWechatState(state, statePath);
      return { ok: false, error: 'WECHAT_TOKEN_EXPIRED', ...toSanitizedWechatView(config, state, tokenInfo) };
    }
    appendWechatRecentMessage(state, {
      direction: 'OUT',
      status: isFailed ? 'FAILED' : 'REPLIED',
      userId: targetUser,
      preview: previewText,
      threadId,
      runId,
      ...(isFailed && errorMessage ? { error: errorMessage } : {})
    }, [tokenInfo.token]);
    await saveWechatState(state, statePath);
    return {
      ok: true,
      sentChunks: sent.sentChunks ?? 0,
      ...(sent.sentImages ? { sentImages: sent.sentImages } : {}),
      ...toSanitizedWechatView(config, state, tokenInfo)
    };
  } catch (sendError) {
    const msg = sendError instanceof Error ? sendError.message : String(sendError);
    appendWechatRecentMessage(state, {
      direction: 'OUT',
      status: 'FAILED',
      userId: targetUser,
      preview: replyText,
      threadId,
      runId,
      error: msg
    }, [tokenInfo.token]);
    await saveWechatState(state, statePath);
    return { ok: false, error: msg, ...toSanitizedWechatView(config, state, tokenInfo) };
  }
}

export function spawnWechatTaskSubprocess(
  item,
  {
    runtimeEntry = RUNTIME_ENTRY_PATH,
    onEvent,
    onChildReady,
    env = process.env
  } = {}
) {
  return new Promise((resolveRun) => {
    const taskArgs = [
      runtimeEntry,
      'task',
      '--prompt', item.prompt,
      '--execution-mode', 'CONTROLLED',
      '--events', 'stdout'
    ];
    if (item.workspacePath && !item.unboundProject) {
      taskArgs.push('--workspace', item.workspacePath);
    } else {
      taskArgs.push('--workspace', '', '--defer-workspace', '--unbound-project');
    }
    if (item.model) taskArgs.push('--model', item.model);
    if (item.reasoningEffort) taskArgs.push('--reasoning-effort', item.reasoningEffort);
    if (item.threadId) taskArgs.push('--thread-id', item.threadId);

    const child = spawn(process.execPath, taskArgs, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env
    });

    const sendControl = (message) => {
      if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) return false;
      try {
        child.stdin.write(`${JSON.stringify(message)}\n`);
        return true;
      } catch {
        return false;
      }
    };
    onChildReady?.({ child, sendControl });

    let stdoutBuffer = '';
    let stderrText = '';
    let finalPayload;
    let observedRunId = '';
    let observedThreadId = item.threadId || '';

    const handleLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      try {
        const parsed = JSON.parse(line);
        if (parsed && typeof parsed === 'object' && parsed.type === 'runtime_event') {
          if (typeof parsed.runId === 'string' && parsed.runId) observedRunId = parsed.runId;
          if (typeof parsed.payload?.threadId === 'string' && parsed.payload.threadId) {
            observedThreadId = parsed.payload.threadId;
          }
          onEvent?.(parsed, { sendControl });
          return;
        }
        if (parsed && typeof parsed === 'object' && parsed.type === undefined) {
          finalPayload = parsed;
        }
      } catch {
        // ignore non-JSON lines
      }
    };

    child.stdout?.on('data', (chunk) => {
      stdoutBuffer += String(chunk);
      const lines = stdoutBuffer.split(/\r?\n/u);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) handleLine(line);
      if (stdoutBuffer.length > 2 * 1024 * 1024) stdoutBuffer = '';
    });
    child.stderr?.on('data', (chunk) => {
      if (stderrText.length < 256 * 1024) stderrText += String(chunk);
    });
    child.on('error', (error) => {
      resolveRun({
        status: 'FAILED',
        error: error instanceof Error ? error.message : String(error)
      });
    });
    child.on('close', (code) => {
      if (stdoutBuffer.trim()) handleLine(stdoutBuffer);
      const ok = code === 0 && finalPayload?.ok !== false;
      resolveRun({
        status: ok ? 'SUCCEEDED' : 'FAILED',
        runId: typeof finalPayload?.runId === 'string' ? finalPayload.runId : (observedRunId || undefined),
        threadId: typeof finalPayload?.threadId === 'string' ? finalPayload.threadId : (observedThreadId || item.threadId),
        text: typeof finalPayload?.text === 'string' ? finalPayload.text : '',
        error: ok
          ? undefined
          : (typeof finalPayload?.error === 'string' && finalPayload.error
            ? finalPayload.error
            : (stderrText.trim().slice(-300) || `EXIT_${code ?? 'UNKNOWN'}`))
      });
    });
  });
}

const parseJsonArg = (raw, fieldName) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new WechatStoreError('WECHAT_CONFIG_INVALID', `${fieldName} must be valid JSON`);
  }
};

const parseBooleanFlag = (raw) => {
  if (raw === undefined) return undefined;
  const text = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(text)) return true;
  if (['false', '0', 'no', 'off'].includes(text)) return false;
  throw new WechatStoreError('WECHAT_CONFIG_INVALID', `invalid boolean "${raw}"`);
};

const resolveOperation = () => {
  const explicit = argValue('--operation');
  if (explicit) return explicit.trim().toLowerCase();
  const positional = currentArgs().find((token) => !token.startsWith('-'));
  return (positional ?? 'status').trim().toLowerCase();
};

function resolveWechatPaths() {
  const configPath = arg('--wechat-config', '') || defaultWechatConfigPath();
  const envWithOverride = configPath && configPath !== defaultWechatConfigPath()
    ? { ...process.env, DDA_WECHAT_CONFIG: configPath }
    : process.env;
  const secretsPath = defaultWechatSecretsPath(envWithOverride);
  const statePath = defaultWechatStatePath(envWithOverride);
  return { configPath, secretsPath, statePath };
}

function buildConfigPatchFromFlags() {
  const patch = {};
  const jsonPayload = argValue('--config-json');
  if (jsonPayload) {
    const parsed = parseJsonArg(jsonPayload, '--config-json');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new WechatStoreError('WECHAT_CONFIG_INVALID', '--config-json must be an object');
    }
    Object.assign(patch, parsed);
  }
  const baseUrl = argValue('--base-url');
  if (baseUrl !== undefined) patch.baseUrl = baseUrl;
  const workspace = argValue('--workspace');
  if (workspace !== undefined) {
    patch.workspacePath = workspace;
    if (workspace.trim()) patch.unboundProject = false;
  }
  if (hasFlag('--unbound-project')) {
    patch.unboundProject = true;
    patch.workspacePath = '';
  }
  const threadMode = argValue('--thread-mode');
  if (threadMode !== undefined) {
    if (!WECHAT_THREAD_MODES.includes(threadMode)) {
      throw new WechatStoreError('WECHAT_CONFIG_INVALID', `threadMode must be one of ${WECHAT_THREAD_MODES.join(', ')}`);
    }
    patch.threadMode = threadMode;
  }
  const model = argValue('--model');
  if (model !== undefined) patch.model = model;
  const reasoningEffort = argValue('--reasoning-effort');
  if (reasoningEffort !== undefined) {
    if (!WECHAT_REASONING_EFFORTS.includes(reasoningEffort)) {
      throw new WechatStoreError('WECHAT_CONFIG_INVALID', `reasoningEffort must be one of ${WECHAT_REASONING_EFFORTS.join(', ')}`);
    }
    patch.reasoningEffort = reasoningEffort;
  }
  const allowedUsers = argValue('--allowed-users');
  if (allowedUsers !== undefined) patch.allowedUsers = allowedUsers;
  const allowWriteRaw = argValue('--allow-write');
  if (allowWriteRaw !== undefined) patch.allowWrite = parseBooleanFlag(allowWriteRaw);
  const remoteApprovalRaw = argValue('--remote-approval');
  if (remoteApprovalRaw !== undefined) patch.remoteApproval = parseBooleanFlag(remoteApprovalRaw);
  const enabledRaw = argValue('--enabled');
  if (enabledRaw !== undefined) patch.enabled = parseBooleanFlag(enabledRaw);
  return patch;
}

export async function runWechatCommand() {
  const operation = resolveOperation();
  const { configPath, secretsPath, statePath } = resolveWechatPaths();

  try {
    if (operation === 'status') {
      const [config, state, tokenInfo] = await Promise.all([
        loadWechatConfig(configPath),
        loadWechatState(statePath),
        resolveWechatBotToken({ secretsPath })
      ]);
      return {
        ok: true,
        configPath,
        ...toSanitizedWechatView(config, state, tokenInfo)
      };
    }

    if (operation === 'qr-start') {
      const config = await loadWechatConfig(configPath);
      const qr = await fetchWechatBotQrCode({ baseUrl: config.baseUrl || DEFAULT_WECHAT_ILINK_BASE_URL });
      return {
        ok: true,
        qrcode: qr.qrcode,
        qrcodeImgContent: qr.qrcodeImgContent,
        qrSvg: renderQrSvg(qr.qrcodeImgContent),
        qrTerminal: renderQrTerminal(qr.qrcodeImgContent)
      };
    }

    if (operation === 'qr-poll') {
      const qrcode = argValue('--qrcode');
      if (!qrcode) return { ok: false, error: 'WECHAT_QRCODE_REQUIRED' };
      const config = await loadWechatConfig(configPath);
      const polled = await pollWechatBotQrStatus({
        baseUrl: config.baseUrl || DEFAULT_WECHAT_ILINK_BASE_URL,
        qrcode,
        timeoutMs: Number(argValue('--timeout-ms')) || 8_000
      });
      if (polled.status === 'confirmed' && polled.botToken) {
        await saveWechatBotSecret(polled.botToken, secretsPath);
        const nextConfig = await updateWechatConfig({
          enabled: true,
          ...(polled.baseUrl ? { baseUrl: polled.baseUrl } : {}),
          ...(polled.botId ? { botId: polled.botId } : {}),
          ...(polled.ownerUserId ? { ownerUserId: polled.ownerUserId } : {})
        }, configPath);
        const state = await loadWechatState(statePath);
        state.tokenExpired = false;
        state.lastError = '';
        await saveWechatState(state, statePath);
        const tokenInfo = await resolveWechatBotToken({ secretsPath });
        return {
          ok: true,
          status: 'confirmed',
          ...toSanitizedWechatView(nextConfig, state, tokenInfo)
        };
      }
      return {
        ok: true,
        status: polled.status
      };
    }

    if (operation === 'login') {
      const config = await loadWechatConfig(configPath);
      const qr = await fetchWechatBotQrCode({ baseUrl: config.baseUrl || DEFAULT_WECHAT_ILINK_BASE_URL });
      process.stderr.write('\n请使用手机微信扫描下方二维码绑定 DDA 助手：\n\n');
      process.stderr.write(`${renderQrTerminal(qr.qrcodeImgContent)}\n\n`);
      process.stderr.write(`若终端显示变形，也可在浏览器打开或生成二维码：${qr.qrcodeImgContent}\n`);
      const deadline = Date.now() + (Number(argValue('--timeout-ms')) || 180_000);
      while (Date.now() < deadline) {
        const polled = await pollWechatBotQrStatus({
          baseUrl: config.baseUrl || DEFAULT_WECHAT_ILINK_BASE_URL,
          qrcode: qr.qrcode,
          timeoutMs: 35_000
        });
        if (polled.status === 'scaned') {
          process.stderr.write('已扫码，请在手机微信上点击确认…\n');
        } else if (polled.status === 'expired') {
          return { ok: false, error: 'WECHAT_QR_EXPIRED' };
        } else if (polled.status === 'confirmed' && polled.botToken) {
          await saveWechatBotSecret(polled.botToken, secretsPath);
          const nextConfig = await updateWechatConfig({
            enabled: true,
            ...(polled.baseUrl ? { baseUrl: polled.baseUrl } : {}),
            ...(polled.botId ? { botId: polled.botId } : {}),
            ...(polled.ownerUserId ? { ownerUserId: polled.ownerUserId } : {})
          }, configPath);
          const state = await loadWechatState(statePath);
          state.tokenExpired = false;
          state.lastError = '';
          await saveWechatState(state, statePath);
          const tokenInfo = await resolveWechatBotToken({ secretsPath });
          return {
            ok: true,
            status: 'confirmed',
            configPath,
            ...toSanitizedWechatView(nextConfig, state, tokenInfo)
          };
        }
      }
      return { ok: false, error: 'WECHAT_QR_TIMEOUT' };
    }

    if (operation === 'update' || operation === 'config') {
      const patch = buildConfigPatchFromFlags();
      const nextConfig = await updateWechatConfig(patch, configPath);
      const [state, tokenInfo] = await Promise.all([
        loadWechatState(statePath),
        resolveWechatBotToken({ secretsPath })
      ]);
      return {
        ok: true,
        configPath,
        ...toSanitizedWechatView(nextConfig, state, tokenInfo)
      };
    }

    if (operation === 'enable' || operation === 'disable') {
      const nextConfig = await updateWechatConfig({ enabled: operation === 'enable' }, configPath);
      const [state, tokenInfo] = await Promise.all([
        loadWechatState(statePath),
        resolveWechatBotToken({ secretsPath })
      ]);
      return {
        ok: true,
        configPath,
        ...toSanitizedWechatView(nextConfig, state, tokenInfo)
      };
    }

    if (operation === 'logout') {
      await clearWechatBotSecret(secretsPath);
      const nextConfig = await updateWechatConfig({
        enabled: false,
        botId: '',
        ownerUserId: ''
      }, configPath);
      const state = await loadWechatState(statePath);
      state.getUpdatesBuf = '';
      state.userSessions = {};
      state.tokenExpired = false;
      state.lastError = '';
      state.activePoller = null;
      await saveWechatState(state, statePath);
      return {
        ok: true,
        configPath,
        loggedOut: true,
        ...toSanitizedWechatView(nextConfig, state, { token: '', source: 'none' })
      };
    }

    if (operation === 'poll-once') {
      const pollerOwner = argValue('--poller-owner') || 'desktop';
      const timeoutMs = Number(argValue('--timeout-ms')) || 8_000;
      return pollWechatOnce({
        configPath,
        secretsPath,
        statePath,
        pollerOwner,
        timeoutMs
      });
    }

    if (operation === 'reply' || operation === 'send') {
      const toUserId = argValue('--to-user-id');
      const contextToken = argValue('--context-token');
      const text = argValue('--text') ?? argValue('--prompt') ?? '';
      const imagePath = argValue('--image') ?? argValue('--image-path') ?? '';
      const workspaceRoot = argValue('--workspace') ?? '';
      const status = argValue('--status') || 'SUCCEEDED';
      const errorMsg = argValue('--error');
      const threadId = argValue('--thread-id');
      const runId = argValue('--run-id');
      const isProactiveSend = operation === 'send';
      return completeWechatReply({
        configPath,
        secretsPath,
        statePath,
        toUserId,
        contextToken,
        text,
        imagePath: imagePath || undefined,
        workspaceRoot: workspaceRoot || undefined,
        status,
        error: errorMsg,
        threadId,
        runId,
        bindThread: !isProactiveSend,
        keepTyping: isProactiveSend
      });
    }

    if (operation === 'daemon') {
      let stopping = false;
      const stop = () => { stopping = true; };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      process.stdout.write(`${JSON.stringify({ type: 'wechat_daemon', event: 'ready', atMs: Date.now() })}\n`);
      const remoteCoordinator = createWechatRemoteCoordinator();
      const activeTasks = new Map(); // taskId -> { userId, latestContextToken, title, promise }
      const latestContextByUser = new Map();
      let taskSeq = 0;

      const sendInterim = (userId, text, contextToken = '') => completeWechatReply({
        configPath,
        secretsPath,
        statePath,
        toUserId: userId,
        contextToken: contextToken || latestContextByUser.get(userId) || '',
        text,
        status: 'SUCCEEDED',
        bindThread: false,
        keepTyping: true
      }).catch(() => undefined);

      const startTask = (item) => {
        taskSeq += 1;
        const taskId = `wx-task-${taskSeq}`;
        const userId = item.fromUserId;
        const taskTitle = String(item.prompt ?? '').replace(/\s+/gu, ' ').trim().slice(0, 48);
        if (item.contextToken) latestContextByUser.set(userId, item.contextToken);
        const taskCtx = { userId, latestContextToken: item.contextToken || '', title: taskTitle, promise: null };
        activeTasks.set(taskId, taskCtx);
        process.stdout.write(`${JSON.stringify({ type: 'wechat_daemon', event: 'task_started', fromUserId: userId, taskId, atMs: Date.now() })}\n`);

        const taskPromise = spawnWechatTaskSubprocess(item, {
          onEvent: (event, { sendControl }) => {
            const payload = event?.payload ?? {};
            if (event?.kind === 'clarification.requested') {
              const entry = remoteCoordinator.registerPrompt('clarification', payload, {
                targetUserId: userId,
                taskTitle,
                runId: event.runId,
                taskId,
                contextToken: taskCtx.latestContextToken,
                respond: (decision) => sendControl({
                  type: 'clarification_response',
                  requestId: decision.requestId,
                  answer: decision.answer,
                  ...(decision.selectedOptionId ? { selectedOptionId: decision.selectedOptionId } : {})
                })
              });
              if (entry) {
                void loadWechatConfig(configPath).then((cfg) => {
                  if (cfg.remoteApproval === false) return;
                  process.stdout.write(`${JSON.stringify({ type: 'wechat_daemon', event: 'clarification_pushed', requestId: entry.prompt.requestId, shortCode: entry.prompt.shortCode, atMs: Date.now() })}\n`);
                  return sendInterim(userId, formatWechatClarificationPrompt(entry.prompt), taskCtx.latestContextToken);
                }).catch(() => undefined);
              }
              return;
            }
            if (event?.kind === 'clarification.resolved') {
              remoteCoordinator.resolveRequest(payload.requestId);
              return;
            }
            if (event?.kind === 'approval.requested') {
              const entry = remoteCoordinator.registerPrompt('approval', payload, {
                targetUserId: userId,
                taskTitle,
                runId: event.runId,
                taskId,
                contextToken: taskCtx.latestContextToken,
                respond: (decision) => sendControl({
                  type: 'approval_response',
                  requestId: decision.requestId,
                  approved: decision.approved === true,
                  alwaysAllow: decision.alwaysAllow === true,
                  allowForTask: decision.allowForTask === true,
                  displayedDigest: entry?.prompt?.requestDigest || payload.requestDigest || ''
                })
              });
              if (entry) {
                void loadWechatConfig(configPath).then((cfg) => {
                  if (cfg.remoteApproval === false) return;
                  process.stdout.write(`${JSON.stringify({ type: 'wechat_daemon', event: 'approval_pushed', requestId: entry.prompt.requestId, shortCode: entry.prompt.shortCode, atMs: Date.now() })}\n`);
                  return sendInterim(userId, formatWechatApprovalPrompt(entry.prompt), taskCtx.latestContextToken);
                }).catch(() => undefined);
              }
              return;
            }
            if (event?.kind === 'approval.resolved' || event?.kind === 'approval.expired') {
              remoteCoordinator.resolveRequest(payload.requestId);
            }
          }
        }).then(async (outcome) => {
          remoteCoordinator.clearForTask(taskId);
          activeTasks.delete(taskId);
          const finalContext = latestContextByUser.get(userId) || taskCtx.latestContextToken || item.contextToken;
          await completeWechatReply({
            configPath,
            secretsPath,
            statePath,
            toUserId: userId,
            contextToken: finalContext,
            text: outcome.text,
            status: outcome.status,
            error: outcome.error,
            threadId: outcome.threadId,
            runId: outcome.runId
          }).catch(() => undefined);
          process.stdout.write(`${JSON.stringify({
            type: 'wechat_daemon',
            event: 'task_finished',
            taskId,
            status: outcome.status,
            threadId: outcome.threadId,
            runId: outcome.runId,
            atMs: Date.now()
          })}\n`);
        });
        taskCtx.promise = taskPromise;
      };

      let backoffMs = 1_000;
      let cycles = 0;
      try {
        while (!stopping) {
          cycles += 1;
          const busy = activeTasks.size > 0 || remoteCoordinator.pendingCount() > 0;
          const polled = await pollWechatOnce({
            configPath,
            secretsPath,
            statePath,
            pollerOwner: 'cli-daemon',
            timeoutMs: busy ? 6_000 : 38_000
          });
          if (polled.error === 'WECHAT_TOKEN_EXPIRED' || polled.error === 'WECHAT_NOT_BOUND') {
            process.stdout.write(`${JSON.stringify({ type: 'wechat_daemon', event: 'stopped', reason: polled.error, atMs: Date.now() })}\n`);
            return { ok: false, error: polled.error, cycles };
          }
          if (!polled.ok) {
            process.stdout.write(`${JSON.stringify({ type: 'wechat_daemon', event: 'error', error: polled.error, atMs: Date.now() })}\n`);
            await new Promise((r) => setTimeout(r, backoffMs));
            backoffMs = Math.min(30_000, backoffMs * 2);
            continue;
          }
          backoffMs = 1_000;
          if (polled.skipped === 'DISABLED' || polled.skipped === 'POLLER_BUSY') {
            await new Promise((r) => setTimeout(r, 5_000));
            continue;
          }
          const remoteAuthEnabled = polled.config?.remoteApproval !== false;
          for (const item of polled.inbound ?? []) {
            if (item.contextToken) {
              latestContextByUser.set(item.fromUserId, item.contextToken);
              for (const taskCtx of activeTasks.values()) {
                if (taskCtx.userId === item.fromUserId) taskCtx.latestContextToken = item.contextToken;
              }
            }
            if (remoteAuthEnabled) {
              const { decision, entry } = remoteCoordinator.handleInbound(item.fromUserId, item.prompt);
              if (decision.consumed) {
                if (entry?.respond && (decision.action === 'APPROVE' || decision.action === 'DENY' || (decision.action === 'CLARIFY' && (decision.answer || decision.selectedOptionId)))) {
                  const sent = entry.respond(decision);
                  if (sent) {
                    remoteCoordinator.resolveRequest(decision.requestId);
                    await sendInterim(item.fromUserId, decision.feedbackText, item.contextToken);
                  } else {
                    await sendInterim(item.fromUserId, `请求 #${decision.shortCode} 当前任务已结束或无法写入响应。`, item.contextToken);
                    remoteCoordinator.resolveRequest(decision.requestId);
                  }
                } else if (decision.feedbackText) {
                  await sendInterim(item.fromUserId, decision.feedbackText, item.contextToken);
                }
                continue;
              }
            }
            if (polled.config?.threadMode === 'superagent' || item.threadMode === 'superagent') {
              const { ingestWechatInboundToSuperagent } = await import('./superagent-channels.mjs');
              const { drainSuperagentEffects } = await import('./superagent-engine.mjs');
              const routed = await ingestWechatInboundToSuperagent(item, {
                wechatConfigPath: configPath,
                wechatSecretsPath: secretsPath,
                wechatStatePath: statePath
              });
              process.stdout.write(`${JSON.stringify({
                type: 'wechat_daemon',
                event: 'superagent_routed',
                route: routed.route,
                ticketId: routed.ticket?.ticketId ?? '',
                atMs: Date.now()
              })}\n`);
              void drainSuperagentEffects().catch(() => {});
              continue;
            }
            startTask(item);
          }
        }
        await Promise.allSettled([...activeTasks.values()].map((t) => t.promise).filter(Boolean));
      } finally {
        await releaseWechatPollerLease({ statePath, owner: 'cli-daemon', pid: process.pid }).catch(() => {});
      }
      return { ok: true, state: 'STOPPED', cycles };
    }

    return { ok: false, error: `WECHAT_OPERATION_UNSUPPORTED:${operation}` };
  } catch (error) {
    if (error instanceof WechatStoreError) {
      return { ok: false, error: error.message };
    }
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
  }
}
