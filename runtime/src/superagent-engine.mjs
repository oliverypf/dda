// Core orchestration engine for DDA's DeepSeek SuperAgent architecture:
// - Fast Path deterministic noise/allowlist/slash filter (zero token)
// - Thread Pass-through subscriptions (bypasses Router on subscribed threads)
// - Slow Path lightweight tool-free Router with deterministic heuristic fallback
// - Pre-authorized Scoped Mandate Sandbox + isolated Git worktree Workers
// - Independent Watchdog monitoring orphan, heartbeat, duration, loop, and scope drift

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  allocateSubagentWorktree,
  discardSubagentWorktree,
  finalizeSubagentWorktree,
  inspectSubagentWorktree,
  integrateSubagentWorktree
} from './subagent-worktree.mjs';
import { resolveStoreFile } from './platform/paths.mjs';
import { isControlledRelease, resolveReleaseChannel } from './release-channel.mjs';
import { readThreadHistory } from './thread-history-reader.mjs';
import { sameThreadWorkspace } from './thread-workspace.mjs';
import {
  MAX_SUPERAGENT_ROUTER_NOTE_CHARS,
  MAX_SUPERAGENT_TITLE_CHARS,
  SUBSCRIBABLE_TICKET_STATUSES,
  SUPERAGENT_POLICY_VERSION,
  SUPERAGENT_SCHEMA_VERSION,
  SuperagentStoreError,
  claimDueEffects,
  completeAssignment,
  completeEffect,
  countRunningAssignments,
  createAssignment,
  defaultSuperagentConfigPath,
  defaultSuperagentDbPath,
  enqueueSuperagentEffect,
  findActiveSubscriptionForThread,
  getAssignment,
  getEffectsBySeqs,
  getSuperagentTicket,
  intersectMandatePaths,
  isPathAllowedByMandate,
  listOpenSuperagentTickets,
  listRunningAssignments,
  loadSuperagentConfig,
  querySuperagentSnapshot,
  reassignClaimedEffectsOwner,
  reconcileStaleClaimedEffects,
  recordTriggerAndRouteTx,
  recordWatchdogInterventionTx,
  settleWorkerAssignmentTx,
  updateAssignmentHeartbeat,
  updateTicketLifecycle
} from './superagent-store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME_ENTRY_PATH = join(HERE, 'index.mjs');

const sanitizeThreadSegment = (value, fallback) => {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return fallback;
  let out = '';
  for (let i = 0; i < trimmed.length && out.length < 64; i += 1) {
    const ch = trimmed.charAt(i);
    out += /[A-Za-z0-9._-]/u.test(ch) ? ch : '-';
  }
  while (out.startsWith('-')) out = out.slice(1);
  while (out.endsWith('-')) out = out.slice(0, -1);
  return out || fallback;
};

export const buildSuperagentThreadKey = (channel = 'local', conversationId = 'default', rootId = '') => {
  const cleanRoot = rootId || `t-${randomUUID().slice(0, 8)}`;
  return `${sanitizeThreadSegment(channel, 'local')}:${sanitizeThreadSegment(conversationId, 'default')}:${sanitizeThreadSegment(cleanRoot, 'root')}`;
};

export const truncateRouterNote = (text) => {
  const cleaned = String(text ?? '').replace(/\s+/gu, ' ').trim();
  if (cleaned.length <= MAX_SUPERAGENT_ROUTER_NOTE_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_SUPERAGENT_ROUTER_NOTE_CHARS - 1)}…`;
};

const normalizeTitle = (text) => {
  const cleaned = String(text ?? '').replace(/\s+/gu, ' ').trim();
  if (!cleaned) return 'SuperAgent 任务';
  if (cleaned.length <= MAX_SUPERAGENT_TITLE_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_SUPERAGENT_TITLE_CHARS - 1)}…`;
};

export function parseSuperagentSlashCommand(rawText) {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed.startsWith('/')) {
    return { matched: false, kind: '', targetTicketId: '', remainderPrompt: trimmed };
  }
  const spaceIdx = trimmed.search(/\s/u);
  const head = (spaceIdx >= 0 ? trimmed.slice(0, spaceIdx) : trimmed).toLowerCase();
  const rest = spaceIdx >= 0 ? trimmed.slice(spaceIdx).trim() : '';

  if (head === '/help' || head === '/?') return { matched: true, kind: 'help', targetTicketId: '', remainderPrompt: '' };
  if (head === '/status') return { matched: true, kind: 'status', targetTicketId: '', remainderPrompt: '' };
  if (head === '/tickets') return { matched: true, kind: 'tickets', targetTicketId: '', remainderPrompt: '' };
  if (head === '/new' || head === '/reset') return { matched: true, kind: 'new', targetTicketId: '', remainderPrompt: rest };
  if (head === '/stop') return { matched: true, kind: 'stop', targetTicketId: rest, remainderPrompt: '' };
  if (head === '/adopt' || head === '/merge') return { matched: true, kind: 'adopt', targetTicketId: rest, remainderPrompt: '' };
  if (head === '/discard' || head === '/drop') return { matched: true, kind: 'discard', targetTicketId: rest, remainderPrompt: '' };
  return { matched: false, kind: '', targetTicketId: '', remainderPrompt: trimmed };
}

const isNoiseOnlyMessage = (text) => {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (['ping', 'pong', 'ok', 'ack', '收到', '好的', '嗯', '哦'].includes(lower)) return true;
  return !/[A-Za-z0-9\u4e00-\u9fff]/u.test(trimmed);
};

export function evaluateSuperagentFastPath({
  text = '',
  actorId = 'local-user',
  allowedActors = [],
  blockedKeywords = [],
  activeTicketId = '',
  activeTicketStatus = ''
} = {}) {
  const trimmed = String(text ?? '').trim();
  const cleanActor = String(actorId ?? '').trim();

  if (Array.isArray(allowedActors) && allowedActors.length > 0) {
    const allowed = allowedActors.some((entry) => {
      const clean = String(entry ?? '').trim();
      return clean === '*' || (clean && clean === cleanActor);
    });
    if (!allowed) {
      return { route: 'IGNORE', reasonCode: 'ACTOR_NOT_ALLOWED', slashKind: '', targetTicketId: '', promptText: trimmed };
    }
  }

  const slash = parseSuperagentSlashCommand(trimmed);
  if (slash.matched) {
    if (slash.kind === 'new') {
      if (!slash.remainderPrompt) {
        return { route: 'IGNORE', reasonCode: 'EMPTY_NEW_PROMPT', slashKind: 'new', targetTicketId: '', promptText: '' };
      }
      return { route: 'SLOW_ROUTER', reasonCode: 'EXPLICIT_NEW_THREAD', slashKind: 'new', targetTicketId: '', promptText: slash.remainderPrompt };
    }
    return {
      route: 'SLASH_COMMAND',
      reasonCode: `SLASH_${slash.kind.toUpperCase()}`,
      slashKind: slash.kind,
      targetTicketId: slash.targetTicketId,
      promptText: trimmed
    };
  }

  if (isNoiseOnlyMessage(trimmed)) {
    return { route: 'IGNORE', reasonCode: 'NOISE_FILTERED', slashKind: '', targetTicketId: '', promptText: trimmed };
  }

  if (Array.isArray(blockedKeywords) && blockedKeywords.length > 0) {
    const lowerText = trimmed.toLowerCase();
    for (const rawKw of blockedKeywords) {
      const kw = String(rawKw ?? '').trim().toLowerCase();
      if (kw && lowerText.includes(kw)) {
        return { route: 'IGNORE', reasonCode: 'KEYWORD_BLOCKED', slashKind: '', targetTicketId: '', promptText: trimmed };
      }
    }
  }

  if (activeTicketId && SUBSCRIBABLE_TICKET_STATUSES.has(String(activeTicketStatus ?? '').toUpperCase())) {
    return {
      route: 'THREAD_PASSTHROUGH',
      reasonCode: 'ACTIVE_SUBSCRIPTION_MATCH',
      slashKind: '',
      targetTicketId: activeTicketId,
      promptText: trimmed
    };
  }

  return { route: 'SLOW_ROUTER', reasonCode: 'UNSUBSCRIBED_THREAD', slashKind: '', targetTicketId: '', promptText: trimmed };
}

export function heuristicRouterDecision(prompt, openTickets = []) {
  const text = String(prompt ?? '').trim();
  const lower = text.toLowerCase();
  if (!text) {
    return {
      action: 'IGNORE',
      targetTicketId: '',
      title: '',
      routerNote: '空输入，已忽略。',
      reasonCode: 'EMPTY_PROMPT'
    };
  }

  const stopMatch = text.match(/(?:停止|取消|终止|stop|cancel|abort)\s*(sa-[a-z0-9_-]+)/iu);
  if (stopMatch?.[1]) {
    return {
      action: 'STOP_TICKET',
      targetTicketId: stopMatch[1],
      title: '',
      routerNote: truncateRouterNote(`请求停止工单 ${stopMatch[1]}`),
      reasonCode: 'HEURISTIC_STOP_EXPLICIT_ID'
    };
  }

  const mergeMatch = text.match(/(?:合并到|追加到|补充到|继续|merge into|follow up)\s*(sa-[a-z0-9_-]+)/iu);
  if (mergeMatch?.[1]) {
    const targetId = mergeMatch[1];
    const exists = openTickets.some((t) => t.ticketId === targetId && SUBSCRIBABLE_TICKET_STATUSES.has(t.status));
    if (exists) {
      return {
        action: 'MERGE_INTO_TICKET',
        targetTicketId: targetId,
        title: '',
        routerNote: truncateRouterNote(`追加到既有工单 ${targetId} 继续处理`),
        reasonCode: 'HEURISTIC_MERGE_EXPLICIT_ID'
      };
    }
  }

  if (/^(hi|hello|hey|你好|您好|在吗|谢谢|thanks|thank you)[!！。.\s]*$/iu.test(text)) {
    return {
      action: 'REPLY_DIRECT',
      targetTicketId: '',
      title: '',
      routerNote: '轻量问候，由 Router 直接回复，不占用 Worker。',
      reasonCode: 'HEURISTIC_GREETING'
    };
  }

  if (/(当前状态|有多少个任务|哪些工单|ticket.*status|list.*tickets)/iu.test(lower) && text.length < 48) {
    return {
      action: 'REPLY_DIRECT',
      targetTicketId: '',
      title: '',
      routerNote: truncateRouterNote(`当前共有 ${openTickets.length} 个活跃工单。可使用 /tickets 查看详情。`),
      reasonCode: 'HEURISTIC_STATUS_QUERY'
    };
  }

  const title = normalizeTitle(text);
  return {
    action: 'ACCEPT_NEW_TICKET',
    targetTicketId: '',
    title,
    routerNote: truncateRouterNote(`已受理，等待分配隔离 Worker：${title}`),
    reasonCode: 'HEURISTIC_ACCEPT_WORK'
  };
}

export function buildSuperagentHelpText() {
  return [
    'SuperAgent 确定性快捷指令（Fast Path，零 Token）：',
    '- 直接输入任务：由 Router 评估并创建 Ticket + 不可变 Mandate，派发隔离 Worker 执行',
    '- 在同一 Thread 继续输入：命中订阅后直通既有 Worker，不重复触发 Router',
    '- /new 任务内容：忽略当前 Thread 订阅，强制开启新话题与新 Ticket',
    '- /status：查看 Router/Worker/订阅/Watchdog 实时概览',
    '- /tickets：查看当前工单列表与 Mandate 摘要',
    '- /stop <ticketId>：终止指定工单的活跃 Worker',
    '- /adopt <ticketId>：将隔离分支成果校验并合并回主工作区',
    '- /discard <ticketId>：丢弃隔离分支改动并清理临时工作树',
    '- /help：显示本说明'
  ].join('\n');
}

const isProcessAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
};

const terminatePid = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    if (process.platform === 'win32') {
      const killer = spawn('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true
      });
      killer.unref?.();
    } else {
      process.kill(pid, 'SIGTERM');
    }
    return true;
  } catch {
    return false;
  }
};

export function evaluateWatchdogAnomaly({
  assignment,
  mandate,
  changedFiles = [],
  nowMs = Date.now(),
  heartbeatTimeoutMs = 90_000,
  maxStrikes = 2,
  processAlive = true,
  existingStrikes = 0
}) {
  if (!assignment || assignment.status !== 'RUNNING') {
    return {
      anomaly: 'NONE',
      shouldIntervene: false,
      shouldRecover: false,
      nextTicketStatus: 'RUNNING',
      actionTaken: 'OK',
      detail: '健康'
    };
  }

  if (Array.isArray(changedFiles) && changedFiles.length > 0) {
    const outOfScope = changedFiles.filter((filePath) => !isPathAllowedByMandate(filePath, mandate?.allowedPaths ?? []));
    if (outOfScope.length > 0) {
      return {
        anomaly: 'MANDATE_SCOPE_DRIFT',
        shouldIntervene: true,
        shouldRecover: false,
        nextTicketStatus: 'BLOCKED',
        actionTaken: 'TERMINATED_AND_BLOCKED',
        detail: `检测到超出 Mandate 授权范围的文件改动：${outOfScope.slice(0, 5).join(', ')}`
      };
    }
  }

  const maxDuration = Number(mandate?.maxDurationMs) > 0 ? Number(mandate.maxDurationMs) : 1_800_000;
  const elapsed = nowMs - Number(assignment.startedAtMs || 0);
  if (assignment.startedAtMs > 0 && elapsed > maxDuration) {
    return {
      anomaly: 'DURATION_EXCEEDED',
      shouldIntervene: true,
      shouldRecover: false,
      nextTicketStatus: 'FAILED',
      actionTaken: 'TERMINATED_TIMEOUT',
      detail: `Worker 执行时长已超过 Mandate 上限（${Math.round(elapsed / 1000)}s > ${Math.round(maxDuration / 1000)}s）`
    };
  }

  if (Number(assignment.repeatedErrorCount || 0) >= 5) {
    return {
      anomaly: 'REPEATED_LOOP_STALL',
      shouldIntervene: true,
      shouldRecover: false,
      nextTicketStatus: 'BLOCKED',
      actionTaken: 'TERMINATED_LOOP_GUARD',
      detail: `检测到连续重复错误停滞（${assignment.repeatedErrorCount} 次），已熔断等待人工介入`
    };
  }

  if (assignment.pid > 0 && !processAlive) {
    const canRecover = existingStrikes < maxStrikes;
    return {
      anomaly: 'ORPHAN_PROCESS',
      shouldIntervene: true,
      shouldRecover: canRecover,
      nextTicketStatus: canRecover ? 'OPEN' : 'FAILED',
      actionTaken: canRecover ? 'REQUEUED_AFTER_ORPHAN' : 'MARKED_FAILED_MAX_STRIKES',
      detail: `Worker 进程 PID ${assignment.pid} 已退出但仍处于 RUNNING 状态`
    };
  }

  const hbTimeout = Math.max(5_000, Number(heartbeatTimeoutMs) || 90_000);
  const hbAge = nowMs - Number(assignment.heartbeatAtMs || 0);
  if (assignment.heartbeatAtMs > 0 && hbAge > hbTimeout) {
    const canRecover = existingStrikes < maxStrikes;
    return {
      anomaly: 'HEARTBEAT_STALE',
      shouldIntervene: true,
      shouldRecover: canRecover,
      nextTicketStatus: canRecover ? 'OPEN' : 'FAILED',
      actionTaken: canRecover ? 'TERMINATED_AND_REQUEUED' : 'TERMINATED_MAX_STRIKES',
      detail: `Worker 心跳超时（${Math.round(hbAge / 1000)}s > ${Math.round(hbTimeout / 1000)}s）`
    };
  }

  return {
    anomaly: 'NONE',
    shouldIntervene: false,
    shouldRecover: false,
    nextTicketStatus: 'RUNNING',
    actionTaken: 'OK',
    detail: '健康'
  };
}

function buildMandate({ config, workspacePath, allowedPaths, allowedCapabilities, allowedCommands, isolationMode, maxDurationMs, model, reasoningEffort, actorId, nowMs }) {
  const effectiveWorkspace = workspacePath ? resolve(workspacePath) : (config.defaultWorkspacePath ? resolve(config.defaultWorkspacePath) : '');
  const safePaths = intersectMandatePaths(allowedPaths, config.allowedPaths);
  const effectivePaths = safePaths.length > 0 ? safePaths : (allowedPaths?.length ? [] : [...config.allowedPaths]);
  if (effectivePaths.length === 0) {
    throw new SuperagentStoreError('MANDATE_SCOPE_EMPTY', 'Requested allowedPaths do not intersect configured policy allowedPaths');
  }
  const policyCaps = new Set(config.allowedCapabilities ?? []);
  const reqCaps = Array.isArray(allowedCapabilities) && allowedCapabilities.length > 0
    ? allowedCapabilities.filter((cap) => policyCaps.has(cap))
    : [...(config.allowedCapabilities ?? [])];
  const policyCmds = new Set(config.allowedCommands ?? []);
  const reqCmds = Array.isArray(allowedCommands) && allowedCommands.length > 0
    ? allowedCommands.filter((cmd) => policyCmds.has(cmd))
    : [...(config.allowedCommands ?? [])];
  const requestedIsolation = isolationMode === 'workspace_sandbox' || isolationMode === 'git_worktree'
    ? isolationMode
    : config.isolationMode;

  return {
    schemaVersion: SUPERAGENT_SCHEMA_VERSION,
    policyVersion: SUPERAGENT_POLICY_VERSION,
    workspacePath: effectiveWorkspace,
    unboundProject: !effectiveWorkspace,
    isolationMode: effectiveWorkspace && requestedIsolation === 'git_worktree' ? 'git_worktree' : 'workspace_sandbox',
    allowedPaths: effectivePaths,
    allowedCapabilities: reqCaps,
    allowedCommands: reqCmds,
    maxDurationMs: Number.isFinite(Number(maxDurationMs)) && Number(maxDurationMs) > 0
      ? Math.min(config.maxWorkerDurationMs, Math.max(10_000, Math.floor(Number(maxDurationMs))))
      : config.maxWorkerDurationMs,
    maxRecoveryAttempts: config.maxRecoveryAttempts,
    model: String(model || config.workerModel || '').trim(),
    reasoningEffort: String(reasoningEffort || config.workerReasoningEffort || 'auto').trim(),
    authorizedBy: String(actorId || 'local-user').trim(),
    authorizedAtMs: nowMs
  };
}

export async function adoptSuperagentTicket({
  dbPath = defaultSuperagentDbPath(),
  ticketId,
  dryRun = false,
  nowMs = Date.now()
} = {}) {
  const ticket = getSuperagentTicket(dbPath, ticketId);
  if (!ticket) return { ok: false, error: `TICKET_NOT_FOUND:${ticketId}` };
  if (!ticket.worktree?.path || !ticket.worktree?.branch) {
    return { ok: false, error: `TICKET_NO_WORKTREE:${ticketId}` };
  }
  const targetDir = ticket.mandate?.workspacePath;
  if (!targetDir) return { ok: false, error: `TICKET_NO_WORKSPACE:${ticketId}` };

  const changedFiles = Array.isArray(ticket.worktree.changedFiles) ? ticket.worktree.changedFiles : [];
  const outOfScope = changedFiles.filter((filePath) => !isPathAllowedByMandate(filePath, ticket.mandate.allowedPaths));
  if (outOfScope.length > 0) {
    updateTicketLifecycle(dbPath, ticketId, {
      status: 'BLOCKED',
      lastError: `MANDATE_SCOPE_DRIFT:${outOfScope.join(',')}`,
      routerNote: truncateRouterNote(`拒绝采纳：存在越界文件 ${outOfScope.slice(0, 3).join(', ')}`),
      nowMs
    });
    return { ok: false, error: 'MANDATE_SCOPE_DRIFT', outOfScope };
  }

  const mergeRes = await integrateSubagentWorktree(ticket.worktree, {
    targetDir,
    dryRun,
    deleteWorktreeOnSuccess: !dryRun
  });
  if (!mergeRes.ok) {
    return { ok: false, error: mergeRes.errorCode || 'ADOPT_FAILED', detail: mergeRes };
  }

  let updated = ticket;
  if (!dryRun) {
    updated = updateTicketLifecycle(dbPath, ticketId, {
      status: 'COMPLETED',
      lastError: '',
      resultSummary: ticket.resultSummary || `已合并 ${mergeRes.mergedFiles?.length ?? 0} 个文件到主工作区`,
      routerNote: truncateRouterNote(`成果已采纳合并（${mergeRes.mergedFiles?.length ?? 0} 个文件）`),
      deactivateSubscription: true,
      clearActiveAssignment: true,
      nowMs
    });
  }
  return { ok: true, dryRun, merge: mergeRes, ticket: updated };
}

export async function discardSuperagentTicket({
  dbPath = defaultSuperagentDbPath(),
  ticketId,
  nowMs = Date.now()
} = {}) {
  const ticket = getSuperagentTicket(dbPath, ticketId);
  if (!ticket) return { ok: false, error: `TICKET_NOT_FOUND:${ticketId}` };

  let worktreeRemoved = false;
  if (ticket.worktree?.primary || ticket.worktree?.path) {
    const disc = await discardSubagentWorktree(ticket.worktree, { force: true }).catch(() => ({ removed: false }));
    worktreeRemoved = disc.removed === true;
  }

  const updated = updateTicketLifecycle(dbPath, ticketId, {
    status: 'STOPPED',
    worktree: null,
    routerNote: truncateRouterNote('已丢弃隔离分支改动并关闭工单'),
    deactivateSubscription: true,
    clearActiveAssignment: true,
    nowMs
  });
  return { ok: true, worktreeRemoved, ticket: updated };
}

export async function stopSuperagentTicket({
  dbPath = defaultSuperagentDbPath(),
  ticketId,
  reason = '用户手动停止',
  nowMs = Date.now()
} = {}) {
  const ticket = getSuperagentTicket(dbPath, ticketId);
  if (!ticket) return { ok: false, error: `TICKET_NOT_FOUND:${ticketId}` };

  const running = listRunningAssignments(dbPath).filter((item) => item.ticketId === ticketId);
  for (const asgn of running) {
    if (asgn.pid > 0) terminatePid(asgn.pid);
    completeAssignment(dbPath, {
      assignmentId: asgn.assignmentId,
      status: 'STOPPED',
      lastError: reason,
      lastProgressSummary: `已停止：${reason}`,
      nowMs
    });
  }

  const updated = updateTicketLifecycle(dbPath, ticketId, {
    status: 'STOPPED',
    lastError: reason,
    routerNote: truncateRouterNote(`已停止工单：${reason}`),
    deactivateSubscription: true,
    clearActiveAssignment: true,
    nowMs
  });
  return { ok: true, terminatedAssignments: running.length, ticket: updated };
}

export function formatSuperagentChannelCompletionReply(ticket) {
  if (!ticket) return '';
  const statusLabels = {
    OPEN: '待派发',
    RUNNING: '执行中',
    READY_FOR_REVIEW: '待审合并',
    BLOCKED: '阻塞待决',
    COMPLETED: '已完成',
    STOPPED: '已停止',
    FAILED: '已失败'
  };
  const label = statusLabels[ticket.status] || ticket.status;
  const lines = [`[SuperAgent · ${label}] ${ticket.title} (${ticket.ticketId})`];
  const errPrefix = String(ticket.lastError ?? '').slice(0, 48);
  const redundantFailureNote = (ticket.status === 'FAILED' || ticket.status === 'BLOCKED')
    && Boolean(errPrefix)
    && String(ticket.routerNote ?? '').includes(errPrefix);
  if (ticket.resultSummary) lines.push(ticket.resultSummary);
  else if (ticket.routerNote && !redundantFailureNote) lines.push(ticket.routerNote);
  if (ticket.status === 'READY_FOR_REVIEW' && ticket.worktree) {
    const fileCount = Array.isArray(ticket.worktree.changedFiles) ? ticket.worktree.changedFiles.length : 0;
    lines.push(`隔离分支：${ticket.worktree.branch}（变更 ${fileCount} 个文件）`);
    lines.push(`回复 /adopt ${ticket.ticketId} 采纳合并，或 /discard ${ticket.ticketId} 丢弃改动。`);
  } else if (ticket.status === 'BLOCKED' && ticket.lastError) {
    lines.push(`阻塞原因：${ticket.lastError}`);
    lines.push(`可在此话题直接补充说明继续处理，或回复 /stop ${ticket.ticketId} 终止。`);
  } else if (ticket.status === 'FAILED' && ticket.lastError) {
    lines.push(`失败原因：${ticket.lastError}`);
  }
  return lines.join('\n');
}

const enqueueChannelReplyIfNeeded = (dbPath, ticket, nowMs = Date.now()) => {
  const channel = ticket?.channelMeta?.channel;
  if (channel !== 'wechat' && channel !== 'github' && channel !== 'bothub') return;
  const replyText = formatSuperagentChannelCompletionReply(ticket);
  if (!replyText) return;
  enqueueSuperagentEffect(dbPath, {
    effectKey: `channel-reply:${ticket.ticketId}:${ticket.status}:${nowMs}`,
    kind: 'EMIT_CHANNEL_REPLY',
    payload: {
      ticketId: ticket.ticketId,
      threadKey: ticket.threadKey,
      status: ticket.status,
      channelMeta: ticket.channelMeta,
      replyText
    },
    dueAtMs: nowMs,
    nowMs
  });
};

export async function ingestSuperagentTrigger({
  dbPath = defaultSuperagentDbPath(),
  configPath = defaultSuperagentConfigPath(),
  config: configOverride,
  text,
  channel = 'local',
  conversationId = 'default',
  threadKey,
  rootId,
  actorId = 'local-user',
  workspacePath,
  allowedPaths,
  allowedCapabilities,
  allowedCommands,
  isolationMode,
  workerModel,
  maxDurationMs,
  channelMeta,
  routerModelEvaluate,
  offlineRouter = false,
  nowMs = Date.now()
} = {}) {
  const config = configOverride ?? await loadSuperagentConfig(configPath);
  const cleanChannel = String(channel || 'local').trim();
  const cleanConv = String(conversationId || 'default').trim();
  const effectiveThreadKey = String(threadKey || '').trim() || buildSuperagentThreadKey(cleanChannel, cleanConv, rootId);
  const triggerId = `trg-${randomUUID().slice(0, 12)}`;
  const rawText = String(text ?? '');

  const trigger = {
    triggerId,
    channel: cleanChannel,
    conversationId: cleanConv,
    threadKey: effectiveThreadKey,
    actorId: String(actorId || 'local-user').trim(),
    text: rawText,
    createdAtMs: nowMs
  };

  const subscribedTicket = findActiveSubscriptionForThread(dbPath, effectiveThreadKey);
  const fastOutcome = evaluateSuperagentFastPath({
    text: rawText,
    actorId: trigger.actorId,
    allowedActors: config.allowedActors,
    blockedKeywords: config.blockedKeywords,
    activeTicketId: subscribedTicket?.ticketId ?? '',
    activeTicketStatus: subscribedTicket?.status ?? ''
  });

  // 1. Fast Path IGNORE (noise / actor denied / keyword blocked) — zero token
  if (fastOutcome.route === 'IGNORE') {
    const note = fastOutcome.reasonCode === 'ACTOR_NOT_ALLOWED'
      ? '发送者不在允许白名单内，已拦截。'
      : fastOutcome.reasonCode === 'KEYWORD_BLOCKED'
        ? '命中拦截关键词规则，已忽略。'
        : '噪音或空消息，已由 Fast Path 过滤。';
    const tx = recordTriggerAndRouteTx(dbPath, {
      trigger,
      decision: {
        layer: 'FAST_FILTER',
        action: 'IGNORE',
        source: 'rule',
        ticketId: '',
        routerNote: note,
        reasonCode: fastOutcome.reasonCode
      },
      nowMs
    });
    return {
      ok: true,
      route: 'FAST_FILTER',
      routerCalled: false,
      directReply: note,
      ...tx
    };
  }

  // 2. Fast Path SLASH COMMAND — zero token
  if (fastOutcome.route === 'SLASH_COMMAND') {
    let directReply = '';
    let actionTicketId = fastOutcome.targetTicketId || '';
    let actionPayload;

    if (fastOutcome.slashKind === 'help') {
      directReply = buildSuperagentHelpText();
    } else if (fastOutcome.slashKind === 'status') {
      const snap = querySuperagentSnapshot(dbPath, { limit: 10 });
      const c = snap.counts;
      directReply = [
        'SuperAgent 实时状态：',
        `- 运行中 Worker：${c.runningWorkers} / ${config.maxConcurrentWorkers}`,
        `- 工单统计：待派发 ${c.openTickets} | 执行中 ${c.runningTickets} | 待审合并 ${c.readyForReviewTickets} | 阻塞 ${c.blockedTickets} | 已完成 ${c.completedTickets}`,
        `- 活跃 Thread 订阅：${c.activeSubscriptions} | 待处理 Effects：${c.pendingEffects} | Watchdog 事件：${c.watchdogEvents}`
      ].join('\n');
      actionPayload = snap.counts;
    } else if (fastOutcome.slashKind === 'tickets') {
      const open = listOpenSuperagentTickets(dbPath, 20);
      directReply = open.length === 0
        ? '当前没有活跃工单。'
        : open.map((t) => `- [${t.status}] ${t.ticketId}: ${t.title}`).join('\n');
      actionPayload = open;
    } else if (fastOutcome.slashKind === 'stop') {
      if (!actionTicketId) directReply = '请指定工单 ID，例如：/stop sa-xxxx';
      else {
        const res = await stopSuperagentTicket({ dbPath, ticketId: actionTicketId, nowMs });
        directReply = res.ok ? `已停止工单 ${actionTicketId}` : `停止失败：${res.error}`;
        actionPayload = res;
      }
    } else if (fastOutcome.slashKind === 'adopt') {
      if (!actionTicketId) directReply = '请指定工单 ID，例如：/adopt sa-xxxx';
      else {
        const res = await adoptSuperagentTicket({ dbPath, ticketId: actionTicketId, nowMs });
        directReply = res.ok ? `已采纳并合并工单 ${actionTicketId}` : `采纳失败：${res.error}`;
        actionPayload = res;
      }
    } else if (fastOutcome.slashKind === 'discard') {
      if (!actionTicketId) directReply = '请指定工单 ID，例如：/discard sa-xxxx';
      else {
        const res = await discardSuperagentTicket({ dbPath, ticketId: actionTicketId, nowMs });
        directReply = res.ok ? `已丢弃工单 ${actionTicketId} 的隔离改动` : `丢弃失败：${res.error}`;
        actionPayload = res;
      }
    }

    const tx = recordTriggerAndRouteTx(dbPath, {
      trigger,
      decision: {
        layer: 'SLASH_COMMAND',
        action: 'SLASH_EXECUTED',
        source: 'rule',
        ticketId: actionTicketId,
        routerNote: truncateRouterNote(directReply),
        reasonCode: fastOutcome.reasonCode
      },
      nowMs
    });
    return {
      ok: true,
      route: 'SLASH_COMMAND',
      routerCalled: false,
      directReply,
      actionPayload,
      ...tx
    };
  }

  // 3. Thread Pass-through — bypass Router directly to subscribed Worker
  if (fastOutcome.route === 'THREAD_PASSTHROUGH' && subscribedTicket) {
    const tx = recordTriggerAndRouteTx(dbPath, {
      trigger,
      subscription: {
        ticketId: subscribedTicket.ticketId,
        threadKey: effectiveThreadKey,
        active: true,
        ...(channelMeta ? { channelMeta } : {})
      },
      decision: {
        layer: 'THREAD_PASSTHROUGH',
        action: 'PASSTHROUGH_TO_WORKER',
        source: 'subscription',
        ticketId: subscribedTicket.ticketId,
        routerNote: truncateRouterNote(`命中活跃订阅，已直通工单 ${subscribedTicket.ticketId} 的 Worker`),
        reasonCode: fastOutcome.reasonCode
      },
      effects: [
        {
          effectKey: `deliver:${triggerId}:${subscribedTicket.ticketId}`,
          kind: 'DELIVER_TO_WORKER',
          payload: {
            ticketId: subscribedTicket.ticketId,
            threadKey: effectiveThreadKey,
            triggerId,
            prompt: fastOutcome.promptText
          },
          dueAtMs: nowMs
        }
      ],
      nowMs
    });
    return {
      ok: true,
      route: 'THREAD_PASSTHROUGH',
      routerCalled: false,
      directReply: `已通过 Thread 订阅直通工单 ${subscribedTicket.ticketId}（绕过 Router 重复推理）`,
      ...tx,
      ticket: subscribedTicket
    };
  }

  // 4. Slow Path Router (lightweight, tool-free)
  const openTickets = listOpenSuperagentTickets(dbPath, 16);
  let routerSource = 'heuristic';
  let routerDecision = null;
  let routerCalled = false;

  if (!offlineRouter && typeof routerModelEvaluate === 'function') {
    routerCalled = true;
    try {
      const candidate = await routerModelEvaluate({
        prompt: fastOutcome.promptText,
        threadKey: effectiveThreadKey,
        openTickets: openTickets.map((t) => ({ ticketId: t.ticketId, status: t.status, title: t.title })),
        config: {
          routerModel: config.routerModel,
          routerReasoningEffort: config.routerReasoningEffort
        }
      });
      if (candidate && typeof candidate === 'object'
        && ['ACCEPT_NEW_TICKET', 'MERGE_INTO_TICKET', 'STOP_TICKET', 'REPLY_DIRECT', 'IGNORE'].includes(candidate.action)) {
        routerSource = 'model';
        routerDecision = {
          action: candidate.action,
          targetTicketId: String(candidate.targetTicketId ?? '').trim(),
          title: normalizeTitle(candidate.title || fastOutcome.promptText),
          routerNote: truncateRouterNote(candidate.routerNote || ''),
          reasonCode: String(candidate.reasonCode || 'MODEL_ROUTER_DECISION')
        };
      }
    } catch {
      if (!config.offlineRouterFallback) {
        throw new SuperagentStoreError('ROUTER_MODEL_UNAVAILABLE', 'Router model failed and offlineRouterFallback is disabled');
      }
    }
  }

  if (!routerDecision) {
    routerSource = 'heuristic';
    routerDecision = heuristicRouterDecision(fastOutcome.promptText, openTickets);
  }

  if (routerDecision.action === 'STOP_TICKET' && routerDecision.targetTicketId) {
    const stopRes = await stopSuperagentTicket({ dbPath, ticketId: routerDecision.targetTicketId, nowMs });
    const tx = recordTriggerAndRouteTx(dbPath, {
      trigger,
      decision: {
        layer: 'SLOW_ROUTER',
        action: 'STOP_TICKET',
        source: routerSource,
        ticketId: routerDecision.targetTicketId,
        routerNote: routerDecision.routerNote,
        reasonCode: routerDecision.reasonCode
      },
      nowMs
    });
    return {
      ok: true,
      route: 'SLOW_ROUTER',
      routerCalled,
      routerSource,
      directReply: stopRes.ok ? `已停止工单 ${routerDecision.targetTicketId}` : `未找到工单 ${routerDecision.targetTicketId}`,
      ...tx
    };
  }

  if (routerDecision.action === 'MERGE_INTO_TICKET' && routerDecision.targetTicketId) {
    const target = getSuperagentTicket(dbPath, routerDecision.targetTicketId);
    if (target && SUBSCRIBABLE_TICKET_STATUSES.has(target.status)) {
      const tx = recordTriggerAndRouteTx(dbPath, {
        trigger,
        subscription: {
          ticketId: target.ticketId,
          threadKey: effectiveThreadKey,
          active: true,
          ...(channelMeta ? { channelMeta } : {})
        },
        decision: {
          layer: 'SLOW_ROUTER',
          action: 'MERGE_INTO_TICKET',
          source: routerSource,
          ticketId: target.ticketId,
          routerNote: routerDecision.routerNote,
          reasonCode: routerDecision.reasonCode
        },
        effects: [
          {
            effectKey: `merge:${triggerId}:${target.ticketId}`,
            kind: 'DELIVER_TO_WORKER',
            payload: {
              ticketId: target.ticketId,
              threadKey: effectiveThreadKey,
              triggerId,
              prompt: fastOutcome.promptText
            },
            dueAtMs: nowMs
          }
        ],
        nowMs
      });
      return {
        ok: true,
        route: 'SLOW_ROUTER',
        routerCalled,
        routerSource,
        directReply: `已将追问合并到工单 ${target.ticketId} 并建立 Thread 订阅`,
        ...tx,
        ticket: target
      };
    }
  }

  if (routerDecision.action === 'REPLY_DIRECT' || routerDecision.action === 'IGNORE') {
    const tx = recordTriggerAndRouteTx(dbPath, {
      trigger,
      decision: {
        layer: 'SLOW_ROUTER',
        action: routerDecision.action,
        source: routerSource,
        ticketId: '',
        routerNote: routerDecision.routerNote,
        reasonCode: routerDecision.reasonCode
      },
      nowMs
    });
    return {
      ok: true,
      route: 'SLOW_ROUTER',
      routerCalled,
      routerSource,
      directReply: routerDecision.routerNote,
      ...tx
    };
  }

  // Default: ACCEPT_NEW_TICKET with immutable pre-authorized Mandate
  const ticketId = `sa-${randomUUID().slice(0, 8)}`;
  const mandate = buildMandate({
    config,
    workspacePath,
    allowedPaths,
    allowedCapabilities,
    allowedCommands,
    isolationMode,
    maxDurationMs,
    model: workerModel,
    actorId: trigger.actorId,
    nowMs
  });
  const title = normalizeTitle(routerDecision.title || fastOutcome.promptText);
  const routerNote = truncateRouterNote(routerDecision.routerNote || `已创建工单 ${ticketId}，等待分配隔离 Worker：${title}`);

  const tx = recordTriggerAndRouteTx(dbPath, {
    trigger,
    thread: { title },
    newTicket: {
      ticketId,
      title,
      prompt: fastOutcome.promptText,
      status: 'OPEN',
      routerNote,
      mandate,
      ...(channelMeta ? { channelMeta } : {})
    },
    subscription: { ticketId, threadKey: effectiveThreadKey, active: true },
    decision: {
      layer: 'SLOW_ROUTER',
      action: 'ACCEPT_NEW_TICKET',
      source: routerSource,
      ticketId,
      routerNote,
      reasonCode: routerDecision.reasonCode
    },
    effects: [
      {
        effectKey: `spawn:${ticketId}:1`,
        kind: 'SPAWN_WORKER',
        payload: {
          ticketId,
          threadKey: effectiveThreadKey,
          prompt: fastOutcome.promptText
        },
        dueAtMs: nowMs
      }
    ],
    nowMs
  });

  return {
    ok: true,
    route: 'SLOW_ROUTER',
    routerCalled,
    routerSource,
    directReply: `已受理并创建工单 ${ticketId}（${mandate.isolationMode}，授权路径：${mandate.allowedPaths.join(', ')}）`,
    ...tx
  };
}

export async function resolveWorkerThreadContinuation({
  ddaThreadId,
  effectiveWorkspace,
  worktree,
  isWatchdogRecovery = false,
  env = process.env
} = {}) {
  const cleanThreadId = String(ddaThreadId ?? '').trim();
  if (!cleanThreadId) {
    return { threadId: '', resume: false, reason: 'NO_THREAD_ID' };
  }
  const scopedTrajectory = Boolean(env.DDA_TRAJECTORY_STORE?.trim());
  const trajectoryPath = env.DDA_TRAJECTORY_STORE?.trim() || resolveStoreFile('trajectory.jsonl', env);
  const harnessPath = env.DDA_HARNESS_EVENT_STORE?.trim()
    || (!scopedTrajectory
      ? resolveStoreFile('hmcodex.db', env)
      : (isControlledRelease(resolveReleaseChannel(env)) && trajectoryPath ? `${trajectoryPath}.db` : undefined));
  const explicitThreadStore = Boolean(env.DDA_THREAD_STORE?.trim());
  const threadPath = env.DDA_THREAD_STORE?.trim()
    || (scopedTrajectory && trajectoryPath ? `${trajectoryPath}.threads.json` : resolveStoreFile('threads.json', env));
  try {
    const summary = await readThreadHistory({
      harnessPath,
      threadPath,
      trajectoryPath,
      explicitThreadStore,
      threadId: cleanThreadId,
      summariesOnly: true
    });
    if (summary?.thread?.cwd && effectiveWorkspace && !sameThreadWorkspace(summary.thread.cwd, effectiveWorkspace, worktree)) {
      return { threadId: '', resume: false, reason: 'WORKSPACE_MISMATCH' };
    }
    const shouldResume = Boolean(isWatchdogRecovery && summary?.thread?.resumable === true);
    return {
      threadId: cleanThreadId,
      resume: shouldResume,
      reason: shouldResume ? 'CHECKPOINT_RESUME' : 'TURN_CONTINUATION'
    };
  } catch {
    return { threadId: '', resume: false, reason: 'THREAD_UNAVAILABLE' };
  }
}

const RESUME_UNAVAILABLE_ERROR_RE = /\b(?:THREAD_RESUME_CHECKPOINT_UNAVAILABLE|THREAD_RESUME_PLAN_INVALID|THREAD_RESUME_GOAL_REQUIRED|RECOVERY_LINEAGE_INVALID|RECOVERY_FILE_EVIDENCE_INVALID)\b/u;
const THREAD_UNUSABLE_ERROR_RE = /\b(?:THREAD_NOT_FOUND|THREAD_WORKSPACE_MISMATCH)\b/u;

export async function runDefaultWorkerSubprocess({
  ticket,
  assignmentId,
  prompt,
  worktree,
  dbPath,
  runtimeEntry = RUNTIME_ENTRY_PATH,
  ownerPid = 0,
  isWatchdogRecovery = false
}) {
  const mandate = ticket.mandate;
  const effectiveWorkspace = worktree?.path || mandate.workspacePath;
  const continuation = await resolveWorkerThreadContinuation({
    ddaThreadId: ticket.ddaThreadId,
    effectiveWorkspace,
    worktree,
    isWatchdogRecovery
  });

  const spawnOnce = ({ threadId, resume }) => {
    const args = [
      runtimeEntry,
      'task',
      '--execution-mode', 'CONTROLLED',
      '--approval-mode', 'deny',
      '--events', 'stdout',
      `--prompt=${prompt}`
    ];
    if (effectiveWorkspace) {
      args.push('--workspace', effectiveWorkspace);
    } else {
      args.push('--unbound-project');
    }
    if (threadId) {
      args.push('--thread-id', threadId);
      if (resume) args.push('--resume');
    }
    if (mandate.model) {
      args.push('--model', mandate.model);
    }
    if (mandate.reasoningEffort && mandate.reasoningEffort !== 'auto') {
      args.push('--reasoning-effort', mandate.reasoningEffort);
    }
    if (Array.isArray(mandate.allowedCapabilities) && mandate.allowedCapabilities.length > 0) {
      args.push('--lease-capabilities', mandate.allowedCapabilities.join(','));
    }
    if (Array.isArray(mandate.allowedCommands) && mandate.allowedCommands.length > 0) {
      args.push('--lease-commands', mandate.allowedCommands.join(','));
    }

    return new Promise((resolvePromise) => {
      const childEnv = {
        ...process.env,
        DDA_SUPERAGENT_WORKER: '1',
        DDA_SUPERAGENT_TICKET_ID: ticket.ticketId,
        DDA_SUPERAGENT_MANDATE_PATHS: JSON.stringify(mandate.allowedPaths)
      };
      const child = spawn(process.execPath, args, {
        env: childEnv,
        cwd: effectiveWorkspace || process.cwd(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });

      const effectiveRunningPid = ownerPid > 0 ? ownerPid : (child.pid ?? 0);
      const effectiveClosingPid = ownerPid > 0 ? ownerPid : 0;

      let cleanedUp = false;
      const forwardSignal = () => {
        if (child.pid) terminatePid(child.pid);
      };
      const cleanupSignals = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        if (ownerPid > 0) {
          process.removeListener('SIGTERM', forwardSignal);
          process.removeListener('SIGINT', forwardSignal);
        }
      };
      if (ownerPid > 0) {
        process.once('SIGTERM', forwardSignal);
        process.once('SIGINT', forwardSignal);
      }

      updateAssignmentHeartbeat(dbPath, {
        assignmentId,
        pid: effectiveRunningPid,
        lastProgressSummary: `Worker 子进程已启动 (PID ${child.pid ?? 0})`
      });

      let stdoutBuffer = '';
      let stderrText = '';
      let finalPayload;
      let toolCalls = 0;
      let writes = 0;
      let repeatedErrors = 0;
      let observedThreadId = threadId || '';
      let observedRunId = '';

      const handleLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const parsed = JSON.parse(trimmed);
          if (parsed?.type === 'runtime_event') {
            if (parsed.runId) observedRunId = String(parsed.runId);
            if (parsed.payload?.threadId) observedThreadId = String(parsed.payload.threadId);
            if (parsed.kind === 'tool.result') {
              toolCalls += 1;
              if (parsed.payload?.ok === false) repeatedErrors += 1;
              else if (parsed.payload?.ok === true) repeatedErrors = 0;
            }
            if (parsed.kind === 'tool.started' || parsed.kind === 'tool.completed') {
              toolCalls += 1;
              if (parsed.kind === 'tool.completed') repeatedErrors = 0;
            }
            if (parsed.kind === 'tool.failed') repeatedErrors += 1;
            if (parsed.kind === 'harness.progress') {
              if (Number.isFinite(parsed.payload?.toolResults)) {
                toolCalls = Math.max(toolCalls, Number(parsed.payload.toolResults));
              }
              if (Number.isFinite(parsed.payload?.writes)) {
                writes = Number(parsed.payload.writes);
              } else if (Number.isFinite(parsed.payload?.successfulWrites)) {
                writes = Number(parsed.payload.successfulWrites);
              } else if (Number.isFinite(parsed.payload?.writesApplied)) {
                writes = Number(parsed.payload.writesApplied);
              }
            }
            if (['thread.created', 'thread.resumed', 'runtime.heartbeat', 'harness.progress', 'tool.call_requested', 'tool.result', 'tool.started', 'tool.completed', 'tool.failed'].includes(parsed.kind)) {
              updateAssignmentHeartbeat(dbPath, {
                assignmentId,
                ddaRunId: observedRunId,
                ddaThreadId: observedThreadId,
                toolCallCount: toolCalls,
                writeCount: writes,
                repeatedErrorCount: repeatedErrors,
                lastProgressSummary: parsed.kind === 'runtime.heartbeat'
                  ? 'Worker 存活心跳正常'
                  : `${parsed.kind} (tools=${toolCalls}, writes=${writes})`
              });
            }
            return;
          }
          if (parsed && typeof parsed === 'object' && parsed.type === undefined) {
            finalPayload = parsed;
          }
        } catch {
          // Ignore non-JSON lines.
        }
      };

      child.stdout?.on('data', (chunk) => {
        stdoutBuffer += chunk.toString('utf8');
        const lines = stdoutBuffer.split(/\r?\n/u);
        stdoutBuffer = lines.pop() ?? '';
        for (const line of lines) handleLine(line);
      });
      child.stderr?.on('data', (chunk) => {
        stderrText = `${stderrText}${chunk.toString('utf8')}`.slice(-4000);
      });
      child.on('error', (error) => {
        cleanupSignals();
        updateAssignmentHeartbeat(dbPath, {
          assignmentId,
          pid: effectiveClosingPid,
          ddaRunId: observedRunId,
          ddaThreadId: observedThreadId,
          lastProgressSummary: 'Worker 子进程启动失败'
        });
        resolvePromise({
          ok: false,
          ddaThreadId: observedThreadId,
          ddaRunId: observedRunId,
          error: error instanceof Error ? error.message : String(error)
        });
      });
      child.on('close', (code) => {
        cleanupSignals();
        if (stdoutBuffer.trim()) handleLine(stdoutBuffer);
        if (finalPayload?.threadId) observedThreadId = String(finalPayload.threadId);
        if (finalPayload?.runId) observedRunId = String(finalPayload.runId);
        updateAssignmentHeartbeat(dbPath, {
          assignmentId,
          pid: effectiveClosingPid,
          ddaRunId: observedRunId,
          ddaThreadId: observedThreadId,
          lastProgressSummary: 'Worker 子进程已退出，正在校验并收尾工作树…'
        });
        const ok = code === 0 && finalPayload?.ok !== false;
        const summary = String(finalPayload?.summary ?? finalPayload?.text ?? finalPayload?.output ?? finalPayload?.answer ?? '').slice(0, 1200);
        const rawError = typeof finalPayload?.error === 'string'
          ? finalPayload.error
          : (stderrText.trim().slice(-400) || `EXIT_${code ?? 'UNKNOWN'}`);
        const verifCodes = Array.isArray(finalPayload?.verification?.failureCodes)
          ? finalPayload.verification.failureCodes.filter(Boolean).join(', ')
          : '';
        const verifSummary = typeof finalPayload?.verification?.summary === 'string'
          ? finalPayload.verification.summary.trim()
          : '';
        const verifDetail = [verifCodes, verifSummary].filter(Boolean).join(': ');
        const errorText = ok
          ? ''
          : (verifDetail && !rawError.includes(verifDetail)
            ? `${rawError} (${verifDetail})`.slice(0, 500)
            : rawError);
        resolvePromise({
          ok,
          ddaThreadId: String(finalPayload?.threadId || observedThreadId || ''),
          ddaRunId: String(finalPayload?.runId || observedRunId || ''),
          summary,
          error: errorText
        });
      });
    });
  };

  let activeThreadId = continuation.threadId;
  let outcome = await spawnOnce({ threadId: activeThreadId, resume: continuation.resume });
  if (!outcome.ok && activeThreadId && continuation.resume && RESUME_UNAVAILABLE_ERROR_RE.test(String(outcome.error || ''))) {
    outcome = await spawnOnce({ threadId: activeThreadId, resume: false });
  }
  if (!outcome.ok && activeThreadId && THREAD_UNUSABLE_ERROR_RE.test(String(outcome.error || ''))) {
    activeThreadId = '';
    outcome = await spawnOnce({ threadId: '', resume: false });
  }
  return outcome;
}

async function executeSuperagentWorkerBatch({
  dbPath,
  ticketId,
  assignmentId,
  allEffects = [],
  precreatedAssignment = false,
  dedicatedProcess = false,
  workerExecutor,
  runtimeEntry = RUNTIME_ENTRY_PATH,
  nowMs = Date.now()
}) {
  const ownerPid = dedicatedProcess ? process.pid : 0;
  const primary = allEffects[0] ?? null;
  const extraEffects = allEffects.slice(1);
  const hasDeliverEffect = allEffects.some((item) => item?.kind === 'DELIVER_TO_WORKER');
  const isWatchdogRecovery = !hasDeliverEffect && allEffects.some((item) => Boolean(item?.payload?.recoveredFromAssignmentId));
  const completeBatch = (effectsBatch, status, opts = {}) => {
    for (const item of effectsBatch) {
      if (item && Number.isInteger(item.seq)) {
        completeEffect(dbPath, { seq: item.seq, status, ...opts });
      }
    }
  };

  const ticket = ticketId ? getSuperagentTicket(dbPath, ticketId) : null;
  const shouldSkipTicket = !ticket
    || ['COMPLETED', 'STOPPED', 'FAILED'].includes(ticket.status)
    || (!hasDeliverEffect && ticket.status === 'READY_FOR_REVIEW');
  if (shouldSkipTicket) {
    if (precreatedAssignment && assignmentId) {
      const existingAsgn = getAssignment(dbPath, assignmentId);
      if (existingAsgn && existingAsgn.status === 'RUNNING') {
        completeAssignment(dbPath, {
          assignmentId,
          status: 'STOPPED',
          lastProgressSummary: ticket?.status === 'READY_FOR_REVIEW' ? '工单已就绪待审，跳过重复恢复启动' : '工单已处于终态，取消启动',
          nowMs
        });
      }
    }
    completeBatch(allEffects, 'DONE', { nowMs });
    return {
      seq: primary?.seq,
      kind: primary?.kind,
      ticketId,
      status: ticket?.status === 'READY_FOR_REVIEW' ? 'SKIPPED_ALREADY_READY' : 'SKIPPED_TERMINAL'
    };
  }

  if (!precreatedAssignment && listRunningAssignments(dbPath).some((item) => item.ticketId === ticket.ticketId)) {
    completeBatch(allEffects, 'RETRY', { error: 'TICKET_ALREADY_RUNNING', retryDelayMs: 3_000, nowMs });
    return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: 'RETRY' };
  }

  let worktree = ticket.worktree?.path ? ticket.worktree : null;
  let allocatedNewWorktree = false;

  try {
    if (!worktree && ticket.mandate.isolationMode === 'git_worktree' && ticket.mandate.workspacePath) {
      try {
        worktree = await allocateSubagentWorktree({
          workspaceRoot: ticket.mandate.workspacePath,
          runId: ticket.ticketId,
          subagentId: assignmentId
        });
        allocatedNewWorktree = true;
      } catch {
        // Non-git workspace cleanly falls back to workspace_sandbox while retaining Mandate path guards.
        worktree = null;
      }
    }

    const latestTicket = getSuperagentTicket(dbPath, ticket.ticketId);
    const latestAsgn = precreatedAssignment ? getAssignment(dbPath, assignmentId) : null;
    if (!latestTicket
      || ['COMPLETED', 'STOPPED', 'FAILED'].includes(latestTicket.status)
      || (!hasDeliverEffect && latestTicket.status === 'READY_FOR_REVIEW')
      || (latestAsgn && latestAsgn.status !== 'RUNNING')) {
      if (allocatedNewWorktree && worktree) {
        await discardSubagentWorktree(worktree, { force: true }).catch(() => undefined);
      }
      completeBatch(allEffects, 'DONE', { nowMs: Date.now() });
      return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: 'SKIPPED_STOPPED' };
    }

    if (!precreatedAssignment) {
      if (listRunningAssignments(dbPath).some((item) => item.ticketId === ticket.ticketId)) {
        if (allocatedNewWorktree && worktree) {
          await discardSubagentWorktree(worktree, { force: true }).catch(() => undefined);
        }
        completeBatch(allEffects, 'RETRY', { error: 'TICKET_ALREADY_RUNNING', retryDelayMs: 3_000, nowMs: Date.now() });
        return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: 'RETRY' };
      }
      createAssignment(dbPath, {
        assignmentId,
        ticketId: ticket.ticketId,
        ddaThreadId: ticket.ddaThreadId,
        worktreePath: worktree?.path || '',
        worktreeBranch: worktree?.branch || '',
        nowMs
      });
    } else {
      updateAssignmentHeartbeat(dbPath, {
        assignmentId,
        ...(ownerPid > 0 ? { pid: ownerPid } : {}),
        worktreePath: worktree?.path || '',
        worktreeBranch: worktree?.branch || '',
        lastProgressSummary: worktree?.branch ? `隔离分支 ${worktree.branch} 已就绪` : 'Worker 准备启动'
      });
    }

    const promptParts = [];
    const primaryPrompt = String(primary?.payload?.prompt || ticket.prompt).trim();
    if (primaryPrompt) promptParts.push(primaryPrompt);
    for (const extra of extraEffects) {
      const extraPrompt = String(extra?.payload?.prompt || '').trim();
      if (extraPrompt && !promptParts.includes(extraPrompt)) promptParts.push(extraPrompt);
    }
    const promptToRun = promptParts.filter(Boolean).join('\n\n[补充追问]\n') || String(ticket.prompt || '').trim();
    const execFn = typeof workerExecutor === 'function' ? workerExecutor : runDefaultWorkerSubprocess;
    const result = await execFn({
      ticket: latestTicket,
      assignmentId,
      prompt: promptToRun,
      worktree,
      dbPath,
      runtimeEntry,
      ownerPid,
      isWatchdogRecovery
    });

    const postAsgn = getAssignment(dbPath, assignmentId);
    const postTicket = getSuperagentTicket(dbPath, ticket.ticketId);
    if ((postAsgn && postAsgn.status !== 'RUNNING')
      || !postTicket
      || ['COMPLETED', 'STOPPED'].includes(postTicket.status)
      || (!hasDeliverEffect && postTicket.status === 'READY_FOR_REVIEW')) {
      if (allocatedNewWorktree && worktree && (!postTicket || postTicket.status === 'STOPPED' || postTicket.activeAssignmentId !== assignmentId)) {
        await discardSubagentWorktree(worktree, { force: true }).catch(() => undefined);
      }
      completeBatch(allEffects, 'DONE', { nowMs: Date.now() });
      return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: 'SUPERSEDED_OR_STOPPED' };
    }

    let worktreeSummary = null;
    if (worktree?.path && worktree?.branch) {
      await finalizeSubagentWorktree(worktree, {
        message: `superagent(${ticket.ticketId}): ${ticket.title.slice(0, 50)}`
      }).catch(() => undefined);
      const inspected = await inspectSubagentWorktree(worktree).catch(() => null);
      const changedFiles = Array.isArray(inspected?.changedFiles) ? inspected.changedFiles : [];
      if (changedFiles.length > 0) {
        const outOfScope = changedFiles.filter((filePath) => !isPathAllowedByMandate(filePath, ticket.mandate.allowedPaths));
        worktreeSummary = {
          primary: worktree.primary,
          path: worktree.path,
          branch: worktree.branch,
          startCommit: worktree.startCommit,
          headCommit: inspected?.headCommit || worktree.startCommit,
          changedFiles,
          diffStat: String(inspected?.diffStat || '').slice(0, 1200)
        };
        if (outOfScope.length > 0) {
          const settle = settleWorkerAssignmentTx(dbPath, {
            assignmentId,
            ticketId: ticket.ticketId,
            assignmentStatus: 'FAILED',
            assignmentError: `MANDATE_SCOPE_DRIFT:${outOfScope.join(',')}`,
            assignmentProgressSummary: `检测到越界文件改动：${outOfScope.slice(0, 3).join(', ')}`,
            ddaThreadId: result?.ddaThreadId,
            ddaRunId: result?.ddaRunId,
            ticketStatus: 'BLOCKED',
            worktree: worktreeSummary,
            ticketError: `MANDATE_SCOPE_DRIFT:${outOfScope.join(',')}`,
            routerNote: truncateRouterNote(`已拦截：改动超出 Mandate 授权路径 (${outOfScope.slice(0, 3).join(', ')})`),
            nowMs: Date.now()
          });
          if (!settle.settled) {
            if (allocatedNewWorktree && worktree) {
              await discardSubagentWorktree(worktree, { force: true }).catch(() => undefined);
            }
            completeBatch(allEffects, 'DONE', { nowMs: Date.now() });
            return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: 'SUPERSEDED_OR_STOPPED', reason: settle.reason };
          }
          enqueueChannelReplyIfNeeded(dbPath, settle.ticket, Date.now());
          completeBatch(allEffects, 'DONE', { nowMs: Date.now() });
          return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: 'BLOCKED_SCOPE_DRIFT', outOfScope };
        }
      } else if (allocatedNewWorktree) {
        await discardSubagentWorktree(worktree, { force: true }).catch(() => undefined);
      }
    }

    if (result?.ok) {
      const nextStatus = worktreeSummary ? 'READY_FOR_REVIEW' : 'COMPLETED';
      const settle = settleWorkerAssignmentTx(dbPath, {
        assignmentId,
        ticketId: ticket.ticketId,
        assignmentStatus: 'SUCCEEDED',
        assignmentProgressSummary: worktreeSummary
          ? `完成并产生 ${worktreeSummary.changedFiles.length} 个变更文件，待审合并`
          : '执行完成',
        ddaThreadId: result.ddaThreadId,
        ddaRunId: result.ddaRunId,
        ticketStatus: nextStatus,
        worktree: worktreeSummary,
        ticketError: '',
        resultSummary: result.summary || (worktreeSummary ? `已生成隔离分支 ${worktreeSummary.branch}（${worktreeSummary.changedFiles.length} 个文件）` : '任务执行完成'),
        routerNote: truncateRouterNote(
          worktreeSummary
            ? `隔离分支就绪（${worktreeSummary.changedFiles.length} 个文件），请审阅并采纳或丢弃`
            : (result.summary || '任务已完成')
        ),
        nowMs: Date.now()
      });
      if (!settle.settled) {
        if (allocatedNewWorktree && worktree) {
          await discardSubagentWorktree(worktree, { force: true }).catch(() => undefined);
        }
        completeBatch(allEffects, 'DONE', { nowMs: Date.now() });
        return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: 'SUPERSEDED_OR_STOPPED', reason: settle.reason };
      }
      enqueueChannelReplyIfNeeded(dbPath, settle.ticket, Date.now());
      completeBatch(allEffects, 'DONE', { nowMs: Date.now() });
      return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: nextStatus, worktree: worktreeSummary };
    }

    const errorText = String(result?.error || 'WORKER_FAILED');
    const isMandateBlock = /MANDATE_SCOPE_EXCEEDED|SCOPE_VIOLATION|APPROVAL_REQUIRED/iu.test(errorText);
    const failStatus = isMandateBlock ? 'BLOCKED' : 'FAILED';
    const settle = settleWorkerAssignmentTx(dbPath, {
      assignmentId,
      ticketId: ticket.ticketId,
      assignmentStatus: 'FAILED',
      assignmentError: errorText,
      assignmentProgressSummary: `执行${isMandateBlock ? '被边界阻断' : '失败'}：${errorText.slice(0, 120)}`,
      ddaThreadId: result?.ddaThreadId,
      ddaRunId: result?.ddaRunId,
      ticketStatus: failStatus,
      worktree: worktreeSummary ?? undefined,
      ticketError: errorText,
      routerNote: truncateRouterNote(isMandateBlock ? `触及 Mandate 边界，等待人工决策：${errorText}` : `Worker 失败：${errorText}`),
      nowMs: Date.now()
    });
    if (!settle.settled) {
      if (allocatedNewWorktree && worktree) {
        await discardSubagentWorktree(worktree, { force: true }).catch(() => undefined);
      }
      completeBatch(allEffects, 'DONE', { nowMs: Date.now() });
      return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: 'SUPERSEDED_OR_STOPPED', reason: settle.reason };
    }
    enqueueChannelReplyIfNeeded(dbPath, settle.ticket, Date.now());
    completeBatch(allEffects, 'DONE', { nowMs: Date.now() });
    return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: failStatus, error: errorText };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const settle = settleWorkerAssignmentTx(dbPath, {
      assignmentId,
      ticketId: ticket.ticketId,
      assignmentStatus: 'FAILED',
      assignmentError: msg,
      assignmentProgressSummary: `异常终止：${msg.slice(0, 120)}`,
      ticketStatus: 'FAILED',
      ticketError: msg,
      routerNote: truncateRouterNote(`Worker 异常：${msg}`),
      nowMs: Date.now()
    });
    if (settle.settled) {
      completeBatch(allEffects, 'FAILED', { error: msg, nowMs: Date.now() });
    } else {
      if (allocatedNewWorktree && worktree) {
        await discardSubagentWorktree(worktree, { force: true }).catch(() => undefined);
      }
      completeBatch(allEffects, 'DONE', { nowMs: Date.now() });
    }
    return { seq: primary?.seq, kind: primary?.kind, ticketId: ticket.ticketId, status: settle.settled ? 'FAILED' : 'SUPERSEDED_OR_STOPPED', error: msg };
  }
}

export async function runClaimedSuperagentWorker({
  dbPath = defaultSuperagentDbPath(),
  ticketId,
  assignmentId,
  effectSeqs = [],
  dedicatedProcess = false,
  workerExecutor,
  runtimeEntry = RUNTIME_ENTRY_PATH,
  nowMs = Date.now()
} = {}) {
  const allEffects = getEffectsBySeqs(dbPath, effectSeqs);
  const precreated = Boolean(assignmentId && getAssignment(dbPath, assignmentId));
  return executeSuperagentWorkerBatch({
    dbPath,
    ticketId,
    assignmentId: assignmentId || `asgn-${randomUUID().slice(0, 12)}`,
    allEffects,
    precreatedAssignment: precreated,
    dedicatedProcess,
    workerExecutor,
    runtimeEntry,
    nowMs
  });
}

async function processNonWorkerEffects({
  dbPath,
  configPath,
  config,
  workerOwner,
  channelReplyDeliverer,
  limit = 12,
  kinds = ['STOP_WORKER', 'EMIT_ROUTER_NOTICE', 'EMIT_CHANNEL_REPLY'],
  nowMs = Date.now()
}) {
  const claimed = claimDueEffects(dbPath, {
    workerOwner,
    limit,
    kinds,
    nowMs
  });
  const handled = [];
  for (const eff of claimed) {
    if (eff.kind === 'STOP_WORKER' && eff.payload?.ticketId) {
      await stopSuperagentTicket({ dbPath, ticketId: eff.payload.ticketId, reason: eff.payload.reason || 'Effect STOP_WORKER', nowMs });
      completeEffect(dbPath, { seq: eff.seq, status: 'DONE', nowMs });
      handled.push({ seq: eff.seq, kind: eff.kind, status: 'DONE' });
    } else if (eff.kind === 'EMIT_CHANNEL_REPLY') {
      try {
        const deliverFn = typeof channelReplyDeliverer === 'function'
          ? channelReplyDeliverer
          : async (payload) => {
              const { deliverSuperagentChannelReply } = await import('./superagent-channels.mjs');
              return deliverSuperagentChannelReply(payload, { dbPath, configPath, config });
            };
        const res = await deliverFn(eff.payload);
        if (res && res.ok === false) {
          completeEffect(dbPath, { seq: eff.seq, status: 'RETRY', error: String(res.error || 'CHANNEL_REPLY_FAILED'), retryDelayMs: 5_000, nowMs });
          handled.push({ seq: eff.seq, kind: eff.kind, status: 'RETRY', error: res.error });
        } else {
          completeEffect(dbPath, { seq: eff.seq, status: 'DONE', nowMs });
          handled.push({ seq: eff.seq, kind: eff.kind, status: 'DONE', ...(res?.skipped ? { skipped: res.skipped } : {}) });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        completeEffect(dbPath, { seq: eff.seq, status: 'RETRY', error: msg, retryDelayMs: 5_000, nowMs });
        handled.push({ seq: eff.seq, kind: eff.kind, status: 'RETRY', error: msg });
      }
    } else {
      completeEffect(dbPath, { seq: eff.seq, status: 'DONE', nowMs });
      handled.push({ seq: eff.seq, kind: eff.kind, status: 'DONE' });
    }
  }
  return { claimedCount: claimed.length, handled };
}

export async function flushSuperagentChannelReplies({
  dbPath = defaultSuperagentDbPath(),
  configPath = defaultSuperagentConfigPath(),
  config: configOverride,
  workerOwner = `reply-flush-${process.pid}`,
  channelReplyDeliverer,
  nowMs = Date.now()
} = {}) {
  const config = configOverride ?? await loadSuperagentConfig(configPath);
  const res = await processNonWorkerEffects({
    dbPath,
    configPath,
    config,
    workerOwner,
    channelReplyDeliverer,
    limit: 12,
    kinds: ['EMIT_ROUTER_NOTICE', 'EMIT_CHANNEL_REPLY'],
    nowMs
  });
  return { ok: true, claimed: res.claimedCount, handled: res.handled };
}

export async function drainSuperagentEffects({
  dbPath = defaultSuperagentDbPath(),
  configPath = defaultSuperagentConfigPath(),
  config: configOverride,
  workerOwner = `engine-${process.pid}`,
  maxEffects,
  workerExecutor,
  channelReplyDeliverer,
  runtimeEntry = RUNTIME_ENTRY_PATH,
  detachWorkers = false,
  nowMs = Date.now()
} = {}) {
  reconcileStaleClaimedEffects(dbPath, { processAliveFn: isProcessAlive, nowMs });
  const config = configOverride ?? await loadSuperagentConfig(configPath);
  const runningCount = countRunningAssignments(dbPath);
  const capacity = Math.max(0, config.maxConcurrentWorkers - runningCount);
  const limit = maxEffects !== undefined ? Math.min(Math.max(1, maxEffects), Math.max(1, capacity)) : capacity;

  const nonWorker = await processNonWorkerEffects({
    dbPath,
    configPath,
    config,
    workerOwner,
    channelReplyDeliverer,
    limit: 12,
    kinds: ['STOP_WORKER', 'EMIT_ROUTER_NOTICE', 'EMIT_CHANNEL_REPLY'],
    nowMs
  });
  const stopAndNoticeCount = nonWorker.claimedCount;
  const handled = [...nonWorker.handled];

  if (capacity <= 0) {
    return { ok: true, claimed: stopAndNoticeCount, skippedCapacity: true, runningCount, handled };
  }

  const workerEffects = claimDueEffects(dbPath, {
    workerOwner,
    limit,
    kinds: ['SPAWN_WORKER', 'DELIVER_TO_WORKER'],
    nowMs
  });

  // Coalesce multiple pending effects targeting the same ticketId in one tick
  // so two workers never race on the same worktree/branch or emit duplicate replies.
  const runningTicketIds = new Set(listRunningAssignments(dbPath).map((item) => item.ticketId));
  const batchedByTicket = new Map();
  for (const eff of workerEffects) {
    const tid = String(eff.payload?.ticketId || '');
    if (!tid) {
      completeEffect(dbPath, { seq: eff.seq, status: 'DONE', nowMs });
      continue;
    }
    if (runningTicketIds.has(tid)) {
      completeEffect(dbPath, { seq: eff.seq, status: 'RETRY', error: 'TICKET_ALREADY_RUNNING', retryDelayMs: 3_000, nowMs });
      handled.push({ seq: eff.seq, kind: eff.kind, ticketId: tid, status: 'RETRY' });
      continue;
    }
    const existing = batchedByTicket.get(tid);
    if (existing) {
      existing.extraEffects.push(eff);
    } else {
      batchedByTicket.set(tid, { primary: eff, extraEffects: [] });
    }
  }

  const completeBatch = (effectsBatch, status, opts = {}) => {
    for (const item of effectsBatch) {
      completeEffect(dbPath, { seq: item.seq, status, ...opts });
    }
  };

  if (detachWorkers && typeof workerExecutor !== 'function') {
    for (const { primary: eff, extraEffects } of batchedByTicket.values()) {
      const allEffects = [eff, ...extraEffects];
      const ticketId = eff.payload?.ticketId;
      const ticket = ticketId ? getSuperagentTicket(dbPath, ticketId) : null;
      const hasDeliverEffect = allEffects.some((item) => item?.kind === 'DELIVER_TO_WORKER');
      if (!ticket || ['COMPLETED', 'STOPPED', 'FAILED'].includes(ticket.status) || (!hasDeliverEffect && ticket.status === 'READY_FOR_REVIEW')) {
        completeBatch(allEffects, 'DONE', { nowMs });
        handled.push({ seq: eff.seq, kind: eff.kind, ticketId, status: ticket?.status === 'READY_FOR_REVIEW' ? 'SKIPPED_ALREADY_READY' : 'SKIPPED_TERMINAL' });
        continue;
      }
      const assignmentId = `asgn-${randomUUID().slice(0, 12)}`;
      const child = spawn(process.execPath, [
        runtimeEntry,
        'superagent',
        '--operation', 'run-worker',
        '--superagent-db', dbPath,
        '--ticket-id', ticket.ticketId,
        '--assignment-id', assignmentId,
        '--effect-seqs', allEffects.map((item) => String(item.seq)).join(',')
      ], {
        env: process.env,
        cwd: ticket.mandate.workspacePath || process.cwd(),
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      child.unref?.();
      if (!child.pid) {
        completeBatch(allEffects, 'RETRY', { error: 'DETACHED_SPAWN_FAILED', retryDelayMs: 2_000, nowMs });
        handled.push({ seq: eff.seq, kind: eff.kind, ticketId: ticket.ticketId, status: 'RETRY' });
      } else {
        createAssignment(dbPath, {
          assignmentId,
          ticketId: ticket.ticketId,
          pid: child.pid,
          ddaThreadId: ticket.ddaThreadId,
          nowMs
        });
        reassignClaimedEffectsOwner(dbPath, {
          seqs: allEffects.map((item) => item.seq),
          workerOwner: `engine-${child.pid}`,
          nowMs
        });
        handled.push({ seq: eff.seq, kind: eff.kind, ticketId: ticket.ticketId, assignmentId, pid: child.pid, status: 'SPAWNED_DETACHED' });
      }
    }
    return {
      ok: true,
      claimed: stopAndNoticeCount + workerEffects.length,
      runningBefore: runningCount,
      handled
    };
  }

  // Run claimed workers concurrently up to capacity (serialized per ticketId)!
  const workerResults = await Promise.all([...batchedByTicket.values()].map(({ primary, extraEffects }) => (
    executeSuperagentWorkerBatch({
      dbPath,
      ticketId: primary.payload?.ticketId,
      assignmentId: `asgn-${randomUUID().slice(0, 12)}`,
      allEffects: [primary, ...extraEffects],
      precreatedAssignment: false,
      workerExecutor,
      runtimeEntry,
      nowMs
    })
  )));
  handled.push(...workerResults);
  return {
    ok: true,
    claimed: stopAndNoticeCount + workerEffects.length,
    runningBefore: runningCount,
    handled
  };
}

export async function runSuperagentWatchdog({
  dbPath = defaultSuperagentDbPath(),
  configPath = defaultSuperagentConfigPath(),
  config: configOverride,
  nowMs = Date.now(),
  processAliveFn = isProcessAlive,
  terminatePidFn = terminatePid,
  inspectWorktreeFn = inspectSubagentWorktree
} = {}) {
  const reconciledEffects = reconcileStaleClaimedEffects(dbPath, { processAliveFn, nowMs });
  const config = configOverride ?? await loadSuperagentConfig(configPath);
  const running = listRunningAssignments(dbPath);
  const interventions = [];

  for (const asgn of running) {
    const ticket = getSuperagentTicket(dbPath, asgn.ticketId);
    if (!ticket) continue;

    let changedFiles = [];
    if (asgn.worktreePath && asgn.worktreeBranch && ticket.worktree) {
      const inspected = await inspectWorktreeFn(ticket.worktree).catch(() => null);
      if (Array.isArray(inspected?.changedFiles)) changedFiles = inspected.changedFiles;
    }

    const alive = asgn.pid > 0 ? Boolean(processAliveFn(asgn.pid)) : true;
    const verdict = evaluateWatchdogAnomaly({
      assignment: asgn,
      mandate: ticket.mandate,
      changedFiles,
      nowMs,
      heartbeatTimeoutMs: config.heartbeatTimeoutMs,
      maxStrikes: config.maxWatchdogStrikes,
      processAlive: alive,
      existingStrikes: ticket.watchdogStrikes
    });

    if (!verdict.shouldIntervene) continue;
    if (asgn.pid > 0 && alive) terminatePidFn(asgn.pid);

    const event = recordWatchdogInterventionTx(dbPath, {
      ticketId: ticket.ticketId,
      assignmentId: asgn.assignmentId,
      anomalyKind: verdict.anomaly,
      actionTaken: verdict.actionTaken,
      detail: verdict.detail,
      nextTicketStatus: verdict.nextTicketStatus,
      shouldRecover: verdict.shouldRecover,
      nowMs
    });
    if (!event) continue;
    if (!verdict.shouldRecover) {
      const updatedTicket = getSuperagentTicket(dbPath, ticket.ticketId);
      enqueueChannelReplyIfNeeded(dbPath, updatedTicket, nowMs);
    }
    interventions.push({
      event,
      shouldRecover: verdict.shouldRecover,
      nextTicketStatus: verdict.nextTicketStatus
    });
  }

  return {
    ok: true,
    checked: running.length,
    interventions,
    reconciledEffects
  };
}
