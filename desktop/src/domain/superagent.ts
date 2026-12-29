import type {
  RuntimeSuperagentConfig,
  RuntimeSuperagentDecision,
  RuntimeSuperagentTicket
} from './models';

export interface SuperagentConfigDraft {
  enabled: boolean;
  routerModel: string;
  workerModel: string;
  maxConcurrentWorkers: string;
  isolationMode: 'git_worktree' | 'workspace_sandbox';
  allowedPathsText: string;
  allowedCapabilitiesText: string;
  allowedCommandsText: string;
  heartbeatTimeoutSec: string;
  maxWorkerDurationMin: string;
  offlineRouterFallback: boolean;
  wechatAutoReply: boolean;
  githubEnabled: boolean;
  githubConnectorId: string;
  githubReposText: string;
  githubTriggerMention: string;
  githubAutoComment: boolean;
}

export const createSuperagentConfigDraft = (config?: RuntimeSuperagentConfig): SuperagentConfigDraft => ({
  enabled: config?.enabled !== false,
  routerModel: config?.routerModel ?? '',
  workerModel: config?.workerModel ?? '',
  maxConcurrentWorkers: String(config?.maxConcurrentWorkers ?? 3),
  isolationMode: config?.isolationMode === 'workspace_sandbox' ? 'workspace_sandbox' : 'git_worktree',
  allowedPathsText: (config?.allowedPaths ?? ['.']).join(', '),
  allowedCapabilitiesText: (config?.allowedCapabilities ?? ['file.write', 'file.patch', 'shell.execute', 'test.execute']).join(', '),
  allowedCommandsText: (config?.allowedCommands ?? ['node', 'npm', 'git', 'cargo', 'pytest', 'python']).join(', '),
  heartbeatTimeoutSec: String(Math.round((config?.heartbeatTimeoutMs ?? 90_000) / 1000)),
  maxWorkerDurationMin: String(Math.round((config?.maxWorkerDurationMs ?? 1_800_000) / 60_000)),
  offlineRouterFallback: config?.offlineRouterFallback !== false,
  wechatAutoReply: config?.wechatBridge?.autoReply !== false,
  githubEnabled: config?.githubBridge?.enabled === true,
  githubConnectorId: config?.githubBridge?.connectorId || 'github',
  githubReposText: (config?.githubBridge?.repos ?? []).join(', '),
  githubTriggerMention: config?.githubBridge?.triggerMention ?? '@dda',
  githubAutoComment: config?.githubBridge?.autoComment !== false
});

const splitCsv = (raw: string): string[] => raw
  .split(/[,，\n]/u)
  .map((item) => item.trim())
  .filter(Boolean);

export const buildSuperagentConfigPayload = (draft: SuperagentConfigDraft): Record<string, unknown> => ({
  enabled: draft.enabled,
  routerModel: draft.routerModel.trim(),
  workerModel: draft.workerModel.trim(),
  maxConcurrentWorkers: Math.max(1, Math.min(8, Math.floor(Number(draft.maxConcurrentWorkers) || 3))),
  isolationMode: draft.isolationMode,
  allowedPaths: splitCsv(draft.allowedPathsText).length > 0 ? splitCsv(draft.allowedPathsText) : ['.'],
  allowedCapabilities: splitCsv(draft.allowedCapabilitiesText),
  allowedCommands: splitCsv(draft.allowedCommandsText),
  heartbeatTimeoutMs: Math.max(5_000, Math.min(600_000, Math.floor((Number(draft.heartbeatTimeoutSec) || 90) * 1000))),
  maxWorkerDurationMs: Math.max(10_000, Math.min(7_200_000, Math.floor((Number(draft.maxWorkerDurationMin) || 30) * 60_000))),
  offlineRouterFallback: draft.offlineRouterFallback,
  wechatBridge: {
    enabled: true,
    autoReply: draft.wechatAutoReply
  },
  githubBridge: {
    enabled: draft.githubEnabled,
    connectorId: draft.githubConnectorId.trim() || 'github',
    repos: splitCsv(draft.githubReposText),
    triggerMention: draft.githubTriggerMention.trim(),
    pollIssues: true,
    pollComments: true,
    autoComment: draft.githubAutoComment
  }
});

export const superagentChannelBadgeLabel = (ticket: RuntimeSuperagentTicket): string => {
  const ch = ticket.channelMeta?.channel || (ticket.threadKey.startsWith('wechat:') ? 'wechat' : (ticket.threadKey.startsWith('github:') ? 'github' : 'local'));
  if (ch === 'wechat') return '微信 iLink';
  if (ch === 'github') {
    const num = ticket.channelMeta?.githubIssueNumber;
    return num ? `GitHub #${num}` : 'GitHub';
  }
  return '本地';
};

export const superagentStatusLabel = (status: string): string => {
  switch (String(status ?? '').toUpperCase()) {
    case 'OPEN': return '待派发';
    case 'RUNNING': return '执行中';
    case 'READY_FOR_REVIEW': return '待审合并';
    case 'BLOCKED': return '阻塞待决';
    case 'COMPLETED': return '已完成';
    case 'STOPPED': return '已停止';
    case 'FAILED': return '已失败';
    default: return status || '未知';
  }
};

export const superagentStatusTone = (status: string): string => {
  switch (String(status ?? '').toUpperCase()) {
    case 'RUNNING': return 'running';
    case 'READY_FOR_REVIEW': return 'review';
    case 'COMPLETED': return 'ok';
    case 'BLOCKED': return 'warn';
    case 'FAILED': return 'error';
    case 'STOPPED': return 'muted';
    default: return 'idle';
  }
};

export const superagentRouteLayerLabel = (layer: string): string => {
  switch (String(layer ?? '').toUpperCase()) {
    case 'FAST_FILTER': return 'Fast Path 规则门禁';
    case 'SLASH_COMMAND': return 'Fast Path 斜杠指令';
    case 'THREAD_PASSTHROUGH': return 'Thread 订阅直通';
    case 'SLOW_ROUTER': return 'Router 慢路径调度';
    default: return layer || '未知';
  }
};

export const countSuperagentAttentionTickets = (tickets: RuntimeSuperagentTicket[]): number =>
  tickets.filter((item) => item.status === 'RUNNING' || item.status === 'READY_FOR_REVIEW' || item.status === 'BLOCKED').length;

export const summarizeDecision = (decision: RuntimeSuperagentDecision): string =>
  `${superagentRouteLayerLabel(decision.layer)} · ${decision.action} (${decision.source})`;

export const SUPERAGENT_DEFAULT_MODE_STORAGE_KEY = 'hmcodex.superagentDefaultMode';
export const SUPERAGENT_COMPLETED_COLLAPSED_STORAGE_KEY = 'hmcodex.superagentCompletedCollapsed';
export const SUPERAGENT_COMPOSER_PILL_LABEL = '超级智能体';
export const SUPERAGENT_COMPOSER_PLACEHOLDER = '超级智能体并发模式：输入任务直接投递 Router 并发建单（支持 /help /status /tickets /new）';
export const SUPERAGENT_COMPOSER_PASSTHROUGH_PLACEHOLDER = (threadKey: string): string =>
  `超级智能体直通追问（${threadKey}）：输入补充要求直通该 Worker，或输入 /new 新开独立工单`;
export const SUPERAGENT_COMPOSER_NOTE = '已开启超级智能体默认派单 · 发送将自动创建隔离工单（无需等待上一条结束）';

export const readSuperagentCompletedCollapsed = (storage?: Pick<Storage, 'getItem'> | null): boolean => {
  try {
    return storage?.getItem(SUPERAGENT_COMPLETED_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
};

export const writeSuperagentCompletedCollapsed = (collapsed: boolean, storage?: Pick<Storage, 'setItem'> | null): void => {
  try {
    storage?.setItem(SUPERAGENT_COMPLETED_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
  } catch {
    // storage may be unavailable
  }
};

export interface SuperagentTicketPartitions {
  activeTickets: RuntimeSuperagentTicket[];
  completedTickets: RuntimeSuperagentTicket[];
  terminatedTickets: RuntimeSuperagentTicket[];
}

const sortTicketsByUpdatedDesc = (items: RuntimeSuperagentTicket[]): RuntimeSuperagentTicket[] =>
  items.slice().sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));

export const partitionSuperagentTickets = (tickets: RuntimeSuperagentTicket[]): SuperagentTicketPartitions => {
  const activeTickets: RuntimeSuperagentTicket[] = [];
  const completedTickets: RuntimeSuperagentTicket[] = [];
  const terminatedTickets: RuntimeSuperagentTicket[] = [];
  for (const ticket of tickets) {
    const status = String(ticket.status ?? '').toUpperCase();
    if (status === 'COMPLETED') {
      completedTickets.push(ticket);
    } else if (status === 'FAILED' || status === 'STOPPED') {
      terminatedTickets.push(ticket);
    } else {
      activeTickets.push(ticket);
    }
  }
  return {
    activeTickets: sortTicketsByUpdatedDesc(activeTickets),
    completedTickets: sortTicketsByUpdatedDesc(completedTickets),
    terminatedTickets: sortTicketsByUpdatedDesc(terminatedTickets)
  };
};

const pad2 = (value: number): string => String(value).padStart(2, '0');

export const formatSuperagentCompletedRailMeta = (ticket: RuntimeSuperagentTicket, nowMs = Date.now()): string => {
  const parts: string[] = [];
  const channelLabel = superagentChannelBadgeLabel(ticket);
  if (channelLabel && channelLabel !== '本地') {
    parts.push(channelLabel);
  }
  const changedCount = ticket.worktree?.changedFiles?.length ?? 0;
  parts.push(changedCount > 0 ? `合并 ${changedCount} 个文件` : '已完成');
  const updatedMs = Number(ticket.updatedAtMs);
  if (Number.isFinite(updatedMs) && updatedMs > 0) {
    const updatedDate = new Date(updatedMs);
    const nowDate = new Date(nowMs);
    const timeText = `${pad2(updatedDate.getHours())}:${pad2(updatedDate.getMinutes())}`;
    const sameDay = updatedDate.getFullYear() === nowDate.getFullYear()
      && updatedDate.getMonth() === nowDate.getMonth()
      && updatedDate.getDate() === nowDate.getDate();
    parts.push(sameDay
      ? timeText
      : `${pad2(updatedDate.getMonth() + 1)}-${pad2(updatedDate.getDate())} ${timeText}`);
  }
  return parts.join(' · ');
};

export const readSuperagentDefaultMode = (storage?: Pick<Storage, 'getItem'> | null): boolean => {
  try {
    return storage?.getItem(SUPERAGENT_DEFAULT_MODE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
};

export const writeSuperagentDefaultMode = (enabled: boolean, storage?: Pick<Storage, 'setItem'> | null): void => {
  try {
    storage?.setItem(SUPERAGENT_DEFAULT_MODE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // storage may be unavailable
  }
};

export const shouldRouteBottomComposerToSuperagent = (opts: {
  superagentDefaultMode: boolean;
  hasActiveClarification: boolean;
}): boolean => Boolean(opts.superagentDefaultMode && !opts.hasActiveClarification);

export const resolveBottomComposerSuperagentThreadKey = (opts: {
  activePage: string;
  selectedThreadKey: string;
}): string | undefined => {
  if (opts.activePage !== 'superagent') return undefined;
  const trimmed = opts.selectedThreadKey.trim();
  return trimmed ? trimmed : undefined;
};
