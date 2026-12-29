import {
  computeWechatShortCode,
  formatWechatApprovalPrompt,
  formatWechatClarificationPrompt,
  formatWechatPendingListText,
  resolveWechatRemoteReply,
  type WechatPendingPrompt,
  type WechatRemoteReplyDecision
} from '../../../packages/workbench-shared/src/main/ets/wechat-domain';
import {
  approvalPreviewText,
  approvalReasonLabels,
  approvalRequiresSecondConfirmation,
  approvalReviewBlock,
  formatApprovalCommandDisplay,
  isNetworkReview
} from './approval-review';
import type { ClarificationView } from './clarification';
import type { ApprovalReadModel } from './models';

export {
  formatWechatApprovalPrompt,
  formatWechatClarificationPrompt,
  formatWechatPendingListText
};

export interface DesktopWechatPendingEntry {
  prompt: WechatPendingPrompt;
  sessionId: string;
  runId: string;
  contextToken: string;
}

const DEFAULT_RECENT_TTL_MS = 3 * 60 * 1000;

const buildDesktopApprovalSummary = (approval: ApprovalReadModel): string => {
  if (approval.connectorId) {
    if (approval.codePreview?.trim()) return approval.codePreview.trim();
    const target = `${(approval.method ?? 'POST').toUpperCase()} ${approval.host ?? ''}${approval.path ?? ''}`.trim();
    return [
      `连接器：${approval.connectorId}`,
      ...(approval.connectorTool ? [`工具：${approval.connectorTool}`] : []),
      target
    ].filter(Boolean).join('\n');
  }
  const preview = approvalPreviewText(approval);
  if (!isNetworkReview(approval) && typeof approval.commandPreview === 'string' && approval.commandPreview.trim() === preview.text.trim()) {
    const formatted = formatApprovalCommandDisplay(approval.commandPreview);
    if (formatted.commandLine) {
      return formatted.cwd
        ? `[目录: ${formatted.cwd}] $ ${formatted.commandLine}`
        : `$ ${formatted.commandLine}`;
    }
  }
  return preview.text;
};

export const createDesktopWechatRemoteCoordinator = ({
  recentTtlMs = DEFAULT_RECENT_TTL_MS,
  now = () => Date.now()
}: { recentTtlMs?: number; now?: () => number } = {}) => {
  const pendingById = new Map<string, DesktopWechatPendingEntry>();
  const recentResolved = new Map<string, number>();

  const pruneRecent = (): void => {
    const cutoff = now() - recentTtlMs;
    for (const [code, ts] of recentResolved.entries()) {
      if (ts < cutoff) recentResolved.delete(code);
    }
  };

  const usedCodes = (): string[] => [...pendingById.values()].map((item) => item.prompt.shortCode);

  const registerApproval = (
    approval: ApprovalReadModel,
    meta: { sessionId: string; runId: string; targetUserId: string; taskTitle: string; toolLabel: string; contextToken?: string }
  ): DesktopWechatPendingEntry => {
    const existing = pendingById.get(approval.requestId);
    if (existing) return existing;
    const shortCode = computeWechatShortCode(approval.requestId, usedCodes());
    const prompt: WechatPendingPrompt = {
      kind: 'approval',
      requestId: approval.requestId,
      shortCode,
      targetUserId: meta.targetUserId,
      taskTitle: meta.taskTitle,
      toolLabel: meta.toolLabel,
      questionOrSummary: buildDesktopApprovalSummary(approval),
      reasons: approvalReasonLabels(approval.reasonCodes),
      options: [],
      danger: approvalRequiresSecondConfirmation(approval),
      canAllowForTask: approval.canAllowForTask === true,
      canAlwaysAllow: approval.canAlwaysAllow === true,
      reviewBlockedReason: approvalReviewBlock(approval),
      requestDigest: approval.requestDigest,
      createdAtMs: now()
    };
    const entry: DesktopWechatPendingEntry = {
      prompt,
      sessionId: meta.sessionId,
      runId: meta.runId,
      contextToken: meta.contextToken ?? ''
    };
    pendingById.set(approval.requestId, entry);
    return entry;
  };

  const registerClarification = (
    clarification: ClarificationView,
    meta: { sessionId: string; runId: string; targetUserId: string; taskTitle: string; contextToken?: string }
  ): DesktopWechatPendingEntry => {
    const existing = pendingById.get(clarification.requestId);
    if (existing) return existing;
    const shortCode = computeWechatShortCode(clarification.requestId, usedCodes());
    const prompt: WechatPendingPrompt = {
      kind: 'clarification',
      requestId: clarification.requestId,
      shortCode,
      targetUserId: meta.targetUserId,
      taskTitle: meta.taskTitle,
      toolLabel: '补充说明',
      questionOrSummary: clarification.question,
      reasons: [],
      options: clarification.options.map((item) => ({ optionId: item.optionId, label: item.label })),
      danger: false,
      canAllowForTask: false,
      canAlwaysAllow: false,
      reviewBlockedReason: '',
      requestDigest: '',
      createdAtMs: now()
    };
    const entry: DesktopWechatPendingEntry = {
      prompt,
      sessionId: meta.sessionId,
      runId: meta.runId,
      contextToken: meta.contextToken ?? ''
    };
    pendingById.set(clarification.requestId, entry);
    return entry;
  };

  const resolveRequest = (requestId: string): boolean => {
    const entry = pendingById.get(requestId);
    if (!entry) return false;
    pendingById.delete(requestId);
    recentResolved.set(entry.prompt.shortCode.toUpperCase(), now());
    return true;
  };

  const clearForRun = (runId: string): void => {
    if (!runId) return;
    for (const [reqId, entry] of [...pendingById.entries()]) {
      if (entry.runId === runId) {
        pendingById.delete(reqId);
        recentResolved.set(entry.prompt.shortCode.toUpperCase(), now());
      }
    }
  };

  const clearForSession = (sessionId: string): void => {
    if (!sessionId) return;
    for (const [reqId, entry] of [...pendingById.entries()]) {
      if (entry.sessionId === sessionId) {
        pendingById.delete(reqId);
        recentResolved.set(entry.prompt.shortCode.toUpperCase(), now());
      }
    }
  };

  const activePromptsForUser = (userId: string): WechatPendingPrompt[] => {
    const cleanUser = userId.trim();
    return [...pendingById.values()]
      .filter((entry) => !entry.prompt.targetUserId || entry.prompt.targetUserId === cleanUser)
      .sort((a, b) => a.prompt.createdAtMs - b.prompt.createdAtMs)
      .map((entry) => entry.prompt);
  };

  const handleInbound = (
    fromUserId: string,
    text: string
  ): { decision: WechatRemoteReplyDecision; entry: DesktopWechatPendingEntry | undefined } => {
    pruneRecent();
    const prompts = activePromptsForUser(fromUserId);
    const decision = resolveWechatRemoteReply(text, prompts, [...recentResolved.keys()]);
    if (!decision.consumed) return { decision, entry: undefined };
    const entry = decision.requestId ? pendingById.get(decision.requestId) : undefined;
    return { decision, entry };
  };

  return {
    registerApproval,
    registerClarification,
    resolveRequest,
    clearForRun,
    clearForSession,
    pendingCount: () => pendingById.size,
    codeForRequest: (requestId: string) => pendingById.get(requestId)?.prompt.shortCode ?? '',
    handleInbound
  };
};
