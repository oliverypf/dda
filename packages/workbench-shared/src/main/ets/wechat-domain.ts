// Shared pure domain helpers for WeChat personal bot (iLink Bot API) integration.
// Written in strict ArkTS-compatible TypeScript (no any/unknown, no destructuring, no Object.assign).

export const DEFAULT_WECHAT_ILINK_BASE_URL: string = 'https://ilinkai.weixin.qq.com';
export const DEFAULT_WECHAT_CDN_BASE_URL: string = 'https://novac2c.cdn.weixin.qq.com';
export const MAX_WECHAT_IMAGE_BYTES: number = 20 * 1024 * 1024;
export const WECHAT_ILINK_CHANNEL_VERSION: string = '2.0.1';
export const MAX_WECHAT_REPLY_CHUNK_CHARS: number = 1800;
export const MAX_WECHAT_REPLY_CHUNKS: number = 6;
export const MAX_WECHAT_RECENT_MESSAGES: number = 30;
export const WECHAT_TRUNCATION_NOTICE: string = '…（回复较长，完整内容请在 DDA 客户端会话中查看）';

export interface WechatMessageTextItem {
  text?: string;
}

export interface WechatMessageVoiceItem {
  text?: string;
}

export interface WechatMessageItemInput {
  type?: number;
  text_item?: WechatMessageTextItem;
  voice_item?: WechatMessageVoiceItem;
}

export interface WechatSlashCommand {
  kind: 'help' | 'status' | 'new';
  remainderPrompt: string;
}

export interface WechatRecentMessageRecord {
  id: string;
  direction: 'IN' | 'OUT';
  status: 'RECEIVED' | 'REPLIED' | 'REJECTED' | 'FAILED';
  userId: string;
  preview: string;
  atMs: number;
  threadId?: string;
  runId?: string;
  error?: string;
}

export function isWechatSenderAllowed(
  senderId: string,
  ownerUserId: string,
  allowedUsers: string[]
): boolean {
  const cleanSender = (senderId ?? '').trim();
  if (!cleanSender) {
    return false;
  }
  const cleanOwner = (ownerUserId ?? '').trim();
  const normalizedAllowed: string[] = [];
  if (Array.isArray(allowedUsers)) {
    for (let i = 0; i < allowedUsers.length; i += 1) {
      const entry = (allowedUsers[i] ?? '').trim();
      if (entry) {
        normalizedAllowed.push(entry);
      }
    }
  }
  // Fail-closed: reject everything if neither owner nor allowlist is configured.
  if (!cleanOwner && normalizedAllowed.length === 0) {
    return false;
  }
  if (cleanOwner && cleanSender === cleanOwner) {
    return true;
  }
  for (let i = 0; i < normalizedAllowed.length; i += 1) {
    if (normalizedAllowed[i] === '*' || normalizedAllowed[i] === cleanSender) {
      return true;
    }
  }
  return false;
}

export function extractWechatInboundText(items: WechatMessageItemInput[]): string {
  if (!Array.isArray(items) || items.length === 0) {
    return '';
  }
  const parts: string[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) {
      continue;
    }
    const itemType = item.type ?? 0;
    if (itemType === 1 && item.text_item && typeof item.text_item.text === 'string') {
      const t = item.text_item.text.trim();
      if (t) {
        parts.push(t);
      }
    } else if (item.voice_item && typeof item.voice_item.text === 'string') {
      const v = item.voice_item.text.trim();
      if (v) {
        parts.push(v);
      }
    }
  }
  return parts.join('\n').trim();
}

export function parseWechatSlashCommand(rawText: string): WechatSlashCommand | undefined {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) {
    return undefined;
  }
  const lower = trimmed.toLowerCase();
  if (lower === '/help' || lower === '/?' || trimmed === '帮助' || trimmed === '/帮助') {
    return { kind: 'help', remainderPrompt: '' };
  }
  if (lower === '/status' || trimmed === '/状态') {
    return { kind: 'status', remainderPrompt: '' };
  }
  if (
    lower === '/new'
    || lower === '/reset'
    || trimmed === '/新对话'
  ) {
    return { kind: 'new', remainderPrompt: '' };
  }
  const newPrefixes: string[] = ['/new ', '/new\n', '/reset ', '/reset\n', '/新对话 ', '/新对话\n'];
  for (let i = 0; i < newPrefixes.length; i += 1) {
    const prefix = newPrefixes[i];
    if (lower.startsWith(prefix)) {
      const remainder = trimmed.slice(prefix.length).trim();
      return { kind: 'new', remainderPrompt: remainder };
    }
  }
  return undefined;
}

export function buildWechatHelpText(): string {
  const lines: string[] = [
    'DDA 微信助手指令说明：',
    '- 直接发送文字：向本机 DDA 下发任务或继续当前对话',
    '- /pending（或 /待审批）：查看当前等待授权或补充说明的请求',
    '- 补充说明：回复选项数字（1-4）或直接回复说明文字（不会批准任何操作）',
    '- 常规操作授权：回复「批准」/「本任务批准」/「始终允许」或「拒绝」（多条时前加 #编号）',
    '- 高危操作授权：必须回复「确认批准 编号」（如 确认批准 A3F9）或「拒绝」',
    '- /new（或 /new 任务内容）：清空当前上下文并开启新对话',
    '- /status：查看当前绑定的工作区、会话模式与模型状态',
    '- /help：查看本帮助说明'
  ];
  return lines.join('\n');
}

export interface WechatClarificationOptionItem {
  optionId: string;
  label: string;
}

export interface WechatPendingPrompt {
  kind: 'approval' | 'clarification';
  requestId: string;
  shortCode: string;
  targetUserId: string;
  taskTitle: string;
  toolLabel: string;
  questionOrSummary: string;
  reasons: string[];
  options: WechatClarificationOptionItem[];
  danger: boolean;
  canAllowForTask: boolean;
  canAlwaysAllow: boolean;
  reviewBlockedReason: string;
  requestDigest: string;
  createdAtMs: number;
}

export type WechatRemoteReplyAction =
  | 'NONE'
  | 'LIST_PENDING'
  | 'APPROVE'
  | 'DENY'
  | 'CLARIFY'
  | 'NEED_DANGER_CONFIRM'
  | 'BLOCKED_PREVIEW'
  | 'AMBIGUOUS_MULTIPLE'
  | 'INVALID_OPTION'
  | 'PROMPT_WAIT_APPROVAL'
  | 'STALE_OR_NONE';

export interface WechatRemoteReplyDecision {
  consumed: boolean;
  action: WechatRemoteReplyAction;
  requestId: string;
  shortCode: string;
  approved: boolean;
  alwaysAllow: boolean;
  allowForTask: boolean;
  answer: string;
  selectedOptionId: string;
  feedbackText: string;
}

const SHORT_CODE_ALPHABET: string = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function hashWechatString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function encodeShortCodeFromHash(hashVal: number): string {
  let value = hashVal >>> 0;
  let code = '';
  const base = SHORT_CODE_ALPHABET.length;
  for (let i = 0; i < 4; i += 1) {
    const idx = value % base;
    code += SHORT_CODE_ALPHABET.charAt(idx);
    value = Math.floor(value / base);
  }
  return code;
}

export function computeWechatShortCode(requestId: string, usedCodes: string[]): string {
  const cleanId = (requestId ?? '').trim() || 'req';
  const used: string[] = [];
  if (Array.isArray(usedCodes)) {
    for (let i = 0; i < usedCodes.length; i += 1) {
      const c = (usedCodes[i] ?? '').trim().toUpperCase();
      if (c) {
        used.push(c);
      }
    }
  }
  for (let salt = 0; salt < 64; salt += 1) {
    const seed = salt === 0 ? cleanId : (cleanId + ':' + String(salt));
    const candidate = encodeShortCodeFromHash(hashWechatString(seed));
    if (used.indexOf(candidate) < 0) {
      return candidate;
    }
  }
  return encodeShortCodeFromHash(hashWechatString(cleanId + ':' + String(Date.now())));
}

function sanitizeWechatNoticeText(raw: string, maxChars: number): string {
  let cleaned = '';
  const src = raw ?? '';
  for (let i = 0; i < src.length; i += 1) {
    const code = src.charCodeAt(i);
    if (code === 13) {
      continue;
    }
    if (code === 10 || code === 9 || code >= 32) {
      cleaned += src.charAt(i);
    }
  }
  const trimmed = cleaned.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return trimmed.slice(0, Math.max(10, maxChars - 1)) + '…';
}

export function formatWechatClarificationPrompt(prompt: WechatPendingPrompt): string {
  const lines: string[] = [];
  lines.push('💬【DDA 需要你补充说明】#' + prompt.shortCode);
  if (prompt.taskTitle) {
    lines.push('任务：' + sanitizeWechatNoticeText(prompt.taskTitle, 60));
  }
  lines.push(sanitizeWechatNoticeText(prompt.questionOrSummary, 900));
  if (Array.isArray(prompt.options) && prompt.options.length > 0) {
    lines.push('');
    lines.push('快捷选项：');
    for (let i = 0; i < prompt.options.length; i += 1) {
      const opt = prompt.options[i];
      lines.push(String(i + 1) + '. ' + sanitizeWechatNoticeText(opt.label, 120));
    }
    lines.push('');
    lines.push('回复数字（如 1）选择，或直接发文字补充说明。');
  } else {
    lines.push('');
    lines.push('直接回复文字即可继续任务。');
  }
  lines.push('（多条待办时可在开头加 #' + prompt.shortCode + '；仅补充任务说明，不会批准任何操作）');
  return lines.join('\n');
}

export function formatWechatApprovalPrompt(prompt: WechatPendingPrompt): string {
  const lines: string[] = [];
  const header = prompt.danger
    ? ('⚠️【DDA 高风险远程授权】#' + prompt.shortCode)
    : ('🔐【DDA 远程授权请求】#' + prompt.shortCode);
  lines.push(header);
  if (prompt.taskTitle) {
    lines.push('任务：' + sanitizeWechatNoticeText(prompt.taskTitle, 60));
  }
  if (prompt.toolLabel) {
    lines.push('操作：' + sanitizeWechatNoticeText(prompt.toolLabel, 100));
  }
  if (Array.isArray(prompt.reasons) && prompt.reasons.length > 0) {
    const shown: string[] = [];
    for (let i = 0; i < prompt.reasons.length && i < 3; i += 1) {
      const r = sanitizeWechatNoticeText(prompt.reasons[i], 120);
      if (r) {
        shown.push(r);
      }
    }
    if (shown.length > 0) {
      lines.push('原因：' + shown.join('；'));
    }
  }
  const summary = sanitizeWechatNoticeText(prompt.questionOrSummary, 680);
  if (summary) {
    lines.push('详情：');
    lines.push(summary);
  }
  lines.push('');
  if (prompt.reviewBlockedReason) {
    lines.push('⛔ ' + sanitizeWechatNoticeText(prompt.reviewBlockedReason, 160));
    lines.push('此请求在微信端禁止批准，请回复「拒绝」（多条时回复「拒绝 ' + prompt.shortCode + '」）。');
  } else if (prompt.danger) {
    lines.push('高风险操作需二次确认：');
    lines.push('- 回复「确认批准 ' + prompt.shortCode + '」或「/approve ' + prompt.shortCode + '」仅批准本次');
    lines.push('- 回复「拒绝」或「/deny ' + prompt.shortCode + '」拒绝操作');
  } else {
    const approveHints: string[] = ['「批准」（仅本次）'];
    if (prompt.canAllowForTask) {
      approveHints.push('「本任务批准」');
    }
    if (prompt.canAlwaysAllow) {
      approveHints.push('「始终允许」');
    }
    lines.push('- 回复 ' + approveHints.join(' / ') + ' 放行');
    lines.push('- 回复「拒绝」或「/deny」拒绝操作');
    lines.push('（多条待办时可在指令后加 ' + prompt.shortCode + '）');
  }
  return lines.join('\n');
}

export function formatWechatPendingListText(prompts: WechatPendingPrompt[]): string {
  if (!Array.isArray(prompts) || prompts.length === 0) {
    return '当前没有等待你授权或补充说明的请求。';
  }
  const lines: string[] = ['当前待处理请求（' + String(prompts.length) + ' 条）：'];
  for (let i = 0; i < prompts.length; i += 1) {
    const p = prompts[i];
    const kindLabel = p.kind === 'approval'
      ? (p.danger ? '高危授权' : '操作授权')
      : '补充说明';
    const preview = sanitizeWechatNoticeText(p.questionOrSummary || p.toolLabel, 80);
    lines.push(String(i + 1) + '. #' + p.shortCode + ' [' + kindLabel + '] ' + (p.taskTitle ? (p.taskTitle + ' · ') : '') + preview);
  }
  lines.push('');
  lines.push('回复时可加 #编号 精确指定，如：#A3F9 批准 / #A3F9 1 / #A3F9 拒绝');
  return lines.join('\n');
}

function emptyWechatDecision(action: WechatRemoteReplyAction, consumed: boolean, feedbackText: string): WechatRemoteReplyDecision {
  return {
    consumed: consumed,
    action: action,
    requestId: '',
    shortCode: '',
    approved: false,
    alwaysAllow: false,
    allowForTask: false,
    answer: '',
    selectedOptionId: '',
    feedbackText: feedbackText
  };
}

function isShortCodeToken(token: string): boolean {
  const clean = (token ?? '').trim().toUpperCase();
  if (clean.length !== 4) {
    return false;
  }
  for (let i = 0; i < clean.length; i += 1) {
    const code = clean.charCodeAt(i);
    const isDigit = code >= 48 && code <= 57;
    const isUpper = code >= 65 && code <= 90;
    if (!isDigit && !isUpper) {
      return false;
    }
  }
  return true;
}

function findPromptByCode(prompts: WechatPendingPrompt[], code: string): WechatPendingPrompt | undefined {
  const target = (code ?? '').trim().toUpperCase();
  for (let i = 0; i < prompts.length; i += 1) {
    if (prompts[i].shortCode.toUpperCase() === target) {
      return prompts[i];
    }
  }
  return undefined;
}

function hasRecentCode(recentCodes: string[], code: string): boolean {
  const target = (code ?? '').trim().toUpperCase();
  if (!Array.isArray(recentCodes)) {
    return false;
  }
  for (let i = 0; i < recentCodes.length; i += 1) {
    if ((recentCodes[i] ?? '').trim().toUpperCase() === target) {
      return true;
    }
  }
  return false;
}

interface ParsedApprovalCommand {
  matched: boolean;
  approved: boolean;
  explicitDangerConfirm: boolean;
  alwaysAllow: boolean;
  allowForTask: boolean;
  code: string;
}

function parseApprovalKeyword(rawBody: string, explicitPrefixCode: string): ParsedApprovalCommand {
  const trimmed = (rawBody ?? '').trim();
  const lower = trimmed.toLowerCase();
  let code = explicitPrefixCode;
  const parts = trimmed.split(/\s+/);
  let head = lower;
  if (parts.length === 2 && !code) {
    const maybeCode = parts[1].replace(/^#/, '').toUpperCase();
    if (isShortCodeToken(maybeCode)) {
      head = parts[0].toLowerCase();
      code = maybeCode;
    }
  }
  if (parts.length === 3 && !code && parts[0] === '确认' && parts[1] === '批准') {
    const maybeCode3 = parts[2].replace(/^#/, '').toUpperCase();
    if (isShortCodeToken(maybeCode3)) {
      return {
        matched: true,
        approved: true,
        explicitDangerConfirm: true,
        alwaysAllow: false,
        allowForTask: false,
        code: maybeCode3
      };
    }
  }
  if (head === '确认批准' || head === '确认允许' || head === '/confirm-approve') {
    return {
      matched: true,
      approved: true,
      explicitDangerConfirm: Boolean(code),
      alwaysAllow: false,
      allowForTask: false,
      code: code
    };
  }
  if (
    head === '/approve'
    || head === '/allow'
    || head === '批准'
    || head === '同意'
    || head === '允许'
    || head === '通过'
    || head === '批准一次'
  ) {
    const isSlashWithCode = head === '/approve' && Boolean(code);
    return {
      matched: true,
      approved: true,
      explicitDangerConfirm: isSlashWithCode,
      alwaysAllow: false,
      allowForTask: false,
      code: code
    };
  }
  if (head === '/allow-task' || head === '本任务批准' || head === '本任务允许' || head === '本次任务允许') {
    return {
      matched: true,
      approved: true,
      explicitDangerConfirm: false,
      alwaysAllow: false,
      allowForTask: true,
      code: code
    };
  }
  if (head === '/always' || head === '始终允许' || head === '总是允许') {
    return {
      matched: true,
      approved: true,
      explicitDangerConfirm: false,
      alwaysAllow: true,
      allowForTask: false,
      code: code
    };
  }
  if (
    head === '/deny'
    || head === '/reject'
    || head === '拒绝'
    || head === '不同意'
    || head === '不允许'
    || head === '拒绝操作'
    || head === '取消'
  ) {
    return {
      matched: true,
      approved: false,
      explicitDangerConfirm: false,
      alwaysAllow: false,
      allowForTask: false,
      code: code
    };
  }
  return {
    matched: false,
    approved: false,
    explicitDangerConfirm: false,
    alwaysAllow: false,
    allowForTask: false,
    code: ''
  };
}

function parseLeadingShortCode(trimmed: string): { code: string; rest: string } {
  if (!trimmed.startsWith('#') || trimmed.length < 5) {
    return { code: '', rest: trimmed };
  }
  const maybeCode = trimmed.slice(1, 5).toUpperCase();
  if (!isShortCodeToken(maybeCode)) {
    return { code: '', rest: trimmed };
  }
  if (trimmed.length === 5) {
    return { code: maybeCode, rest: '' };
  }
  const sep = trimmed.charAt(5);
  if (sep === ' ' || sep === '\n' || sep === '\t' || sep === ':' || sep === '：') {
    return { code: maybeCode, rest: trimmed.slice(6).trim() };
  }
  return { code: '', rest: trimmed };
}

function parseChoiceDigit(text: string): number {
  const cleaned = (text ?? '').trim();
  if (cleaned.length === 1 && cleaned >= '1' && cleaned <= '9') {
    return Number(cleaned);
  }
  if ((cleaned.startsWith('选') || cleaned.startsWith('选择')) && cleaned.length >= 2) {
    const tail = cleaned.replace(/^选择?/, '').trim();
    if (tail.length === 1 && tail >= '1' && tail <= '9') {
      return Number(tail);
    }
  }
  return 0;
}

export function resolveWechatRemoteReply(
  rawText: string,
  activePrompts: WechatPendingPrompt[],
  recentCodes: string[]
): WechatRemoteReplyDecision {
  const trimmed = (rawText ?? '').trim();
  if (!trimmed) {
    return emptyWechatDecision('NONE', false, '');
  }
  const lower = trimmed.toLowerCase();
  const list = Array.isArray(activePrompts) ? activePrompts : [];

  if (lower === '/pending' || trimmed === '/待审批' || trimmed === '/待办' || trimmed === '待审批' || trimmed === '待处理') {
    return emptyWechatDecision('LIST_PENDING', true, formatWechatPendingListText(list));
  }

  const prefix = parseLeadingShortCode(trimmed);
  const body = prefix.code ? prefix.rest : trimmed;
  const approvalCmd = parseApprovalKeyword(body, prefix.code);
  const targetCode = approvalCmd.matched ? approvalCmd.code : prefix.code;

  if (list.length === 0) {
    if (approvalCmd.matched || prefix.code) {
      const codeLabel = targetCode ? (' #' + targetCode) : '';
      if (targetCode && hasRecentCode(recentCodes, targetCode)) {
        return emptyWechatDecision('STALE_OR_NONE', true, '请求' + codeLabel + ' 已处理或已结束，无需重复回复。');
      }
      return emptyWechatDecision('STALE_OR_NONE', true, '当前没有等待授权或补充说明的请求' + codeLabel + '（可能已在电脑端处理或已结束）。');
    }
    return emptyWechatDecision('NONE', false, '');
  }

  let target: WechatPendingPrompt | undefined = undefined;
  if (targetCode) {
    target = findPromptByCode(list, targetCode);
    if (!target) {
      if (hasRecentCode(recentCodes, targetCode)) {
        return emptyWechatDecision('STALE_OR_NONE', true, '请求 #' + targetCode + ' 已处理或已结束，无需重复回复。');
      }
      return emptyWechatDecision(
        'STALE_OR_NONE',
        true,
        '未找到编号 #' + targetCode + ' 的待办请求。\n' + formatWechatPendingListText(list)
      );
    }
  } else if (list.length === 1) {
    target = list[0];
  } else if (approvalCmd.matched) {
    const approvals: WechatPendingPrompt[] = [];
    for (let i = 0; i < list.length; i += 1) {
      if (list[i].kind === 'approval') {
        approvals.push(list[i]);
      }
    }
    if (approvals.length === 1) {
      target = approvals[0];
    } else {
      return emptyWechatDecision(
        'AMBIGUOUS_MULTIPLE',
        true,
        '当前有多条待处理请求，请在指令后附上编号。\n' + formatWechatPendingListText(list)
      );
    }
  } else {
    const clarifications: WechatPendingPrompt[] = [];
    for (let i = 0; i < list.length; i += 1) {
      if (list[i].kind === 'clarification') {
        clarifications.push(list[i]);
      }
    }
    if (clarifications.length === 1) {
      target = clarifications[0];
    } else {
      return emptyWechatDecision(
        'AMBIGUOUS_MULTIPLE',
        true,
        '当前有多条待处理请求，请在开头附上 #编号 回复。\n' + formatWechatPendingListText(list)
      );
    }
  }

  if (target.kind === 'approval') {
    if (!approvalCmd.matched) {
      return emptyWechatDecision(
        'PROMPT_WAIT_APPROVAL',
        true,
        '当前任务正等待操作授权 #' + target.shortCode + '。\n' +
          (target.danger
            ? ('请回复「确认批准 ' + target.shortCode + '」或「拒绝」；如需开启新任务请发送 /new 任务内容。')
            : ('请回复「批准」或「拒绝」；如需开启新任务请发送 /new 任务内容。'))
      );
    }
    if (!approvalCmd.approved) {
      return {
        consumed: true,
        action: 'DENY',
        requestId: target.requestId,
        shortCode: target.shortCode,
        approved: false,
        alwaysAllow: false,
        allowForTask: false,
        answer: '',
        selectedOptionId: '',
        feedbackText: '已提交拒绝 #' + target.shortCode + '，正在通知任务停止该操作。'
      };
    }
    if (target.reviewBlockedReason) {
      return {
        consumed: true,
        action: 'BLOCKED_PREVIEW',
        requestId: target.requestId,
        shortCode: target.shortCode,
        approved: false,
        alwaysAllow: false,
        allowForTask: false,
        answer: '',
        selectedOptionId: '',
        feedbackText: '⛔ 无法在微信批准 #' + target.shortCode + '：' + target.reviewBlockedReason + '\n请回复「拒绝 ' + target.shortCode + '」让任务缩小范围。'
      };
    }
    if (target.danger && (!approvalCmd.explicitDangerConfirm || approvalCmd.alwaysAllow || approvalCmd.allowForTask)) {
      return {
        consumed: true,
        action: 'NEED_DANGER_CONFIRM',
        requestId: target.requestId,
        shortCode: target.shortCode,
        approved: false,
        alwaysAllow: false,
        allowForTask: false,
        answer: '',
        selectedOptionId: '',
        feedbackText: '⚠️ #' + target.shortCode + ' 为高风险操作，需二次确认。请回复「确认批准 ' + target.shortCode + '」或「/approve ' + target.shortCode + '」仅批准本次，或回复「拒绝」取消。'
      };
    }
    const allowForTask = approvalCmd.allowForTask && target.canAllowForTask;
    const alwaysAllow = approvalCmd.alwaysAllow && target.canAlwaysAllow;
    const scopeLabel = allowForTask ? '（本任务允许）' : (alwaysAllow ? '（已保存始终允许）' : '（仅本次）');
    return {
      consumed: true,
      action: 'APPROVE',
      requestId: target.requestId,
      shortCode: target.shortCode,
      approved: true,
      alwaysAllow: alwaysAllow,
      allowForTask: allowForTask,
      answer: '',
      selectedOptionId: '',
      feedbackText: '已提交批准 #' + target.shortCode + scopeLabel + '，任务正在继续。'
    };
  }

  // Clarification target
  if (prefix.code && !body) {
    return emptyWechatDecision('STALE_OR_NONE', true, formatWechatClarificationPrompt(target));
  }
  if (approvalCmd.matched && !prefix.code) {
    return {
      consumed: true,
      action: 'CLARIFY',
      requestId: target.requestId,
      shortCode: target.shortCode,
      approved: false,
      alwaysAllow: false,
      allowForTask: false,
      answer: '',
      selectedOptionId: '',
      feedbackText: '当前 #' + target.shortCode + ' 是「补充说明」而不是操作授权（回复不会批准任何操作）。\n' + formatWechatClarificationPrompt(target)
    };
  }
  const choiceNum = parseChoiceDigit(body);
  if (choiceNum > 0 && Array.isArray(target.options) && target.options.length > 0) {
    if (choiceNum <= target.options.length) {
      const chosen = target.options[choiceNum - 1];
      return {
        consumed: true,
        action: 'CLARIFY',
        requestId: target.requestId,
        shortCode: target.shortCode,
        approved: false,
        alwaysAllow: false,
        allowForTask: false,
        answer: chosen.label,
        selectedOptionId: chosen.optionId,
        feedbackText: '已收到选择（#' + target.shortCode + '）：' + chosen.label + '\n任务正在继续。'
      };
    }
    return {
      consumed: true,
      action: 'INVALID_OPTION',
      requestId: target.requestId,
      shortCode: target.shortCode,
      approved: false,
      alwaysAllow: false,
      allowForTask: false,
      answer: '',
      selectedOptionId: '',
      feedbackText: '选项编号超出范围，请回复 1–' + String(target.options.length) + ' 或直接输入说明文字。'
    };
  }

  const answerText = sanitizeWechatNoticeText(body, 4000);
  if (!answerText) {
    return emptyWechatDecision('STALE_OR_NONE', true, '请先输入补充说明内容。');
  }
  return {
    consumed: true,
    action: 'CLARIFY',
    requestId: target.requestId,
    shortCode: target.shortCode,
    approved: false,
    alwaysAllow: false,
    allowForTask: false,
    answer: answerText,
    selectedOptionId: '',
    feedbackText: '已收到补充说明（#' + target.shortCode + '）：' + sanitizeWechatNoticeText(answerText, 80) + '\n任务正在继续。'
  };
}

export function detectWechatRasterImageFormat(bytes: Uint8Array): string {
  if (!bytes || bytes.byteLength < 2) {
    return '';
  }
  if (
    bytes.byteLength >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return 'png';
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (
    bytes.byteLength >= 6
    && bytes[0] === 0x47
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39)
    && bytes[5] === 0x61
  ) {
    return 'gif';
  }
  if (
    bytes.byteLength >= 12
    && bytes[0] === 0x52
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x46
    && bytes[8] === 0x57
    && bytes[9] === 0x45
    && bytes[10] === 0x42
    && bytes[11] === 0x50
  ) {
    return 'webp';
  }
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'bmp';
  }
  return '';
}

const WECHAT_HEX_DIGITS: string = '0123456789abcdef';

export function wechatBytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    const b = bytes[i] & 0xff;
    out += WECHAT_HEX_DIGITS.charAt((b >>> 4) & 0x0f);
    out += WECHAT_HEX_DIGITS.charAt(b & 0x0f);
  }
  return out;
}

const AES_SBOX: number[] = [
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
];

const AES_RCON: number[] = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

function aesXtime(a: number): number {
  const shifted = (a << 1) & 0xff;
  return (a & 0x80) !== 0 ? (shifted ^ 0x1b) : shifted;
}

function aesExpandKey128(key16: Uint8Array): Uint8Array {
  const roundKeys = new Uint8Array(176);
  for (let i = 0; i < 16; i += 1) {
    roundKeys[i] = key16[i] & 0xff;
  }
  for (let round = 0; round < 10; round += 1) {
    const prevBase = round * 16;
    const curBase = (round + 1) * 16;
    const t0 = AES_SBOX[roundKeys[prevBase + 13]] ^ AES_RCON[round];
    const t1 = AES_SBOX[roundKeys[prevBase + 14]];
    const t2 = AES_SBOX[roundKeys[prevBase + 15]];
    const t3 = AES_SBOX[roundKeys[prevBase + 12]];

    roundKeys[curBase] = roundKeys[prevBase] ^ t0;
    roundKeys[curBase + 1] = roundKeys[prevBase + 1] ^ t1;
    roundKeys[curBase + 2] = roundKeys[prevBase + 2] ^ t2;
    roundKeys[curBase + 3] = roundKeys[prevBase + 3] ^ t3;

    for (let i = 4; i < 16; i += 1) {
      roundKeys[curBase + i] = roundKeys[prevBase + i] ^ roundKeys[curBase + i - 4];
    }
  }
  return roundKeys;
}

function aesEncryptBlock128(
  input: Uint8Array,
  inOffset: number,
  output: Uint8Array,
  outOffset: number,
  roundKeys: Uint8Array
): void {
  const s = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    s[i] = (input[inOffset + i] ^ roundKeys[i]) & 0xff;
  }
  const tmp = new Uint8Array(16);
  for (let round = 1; round <= 10; round += 1) {
    // SubBytes + ShiftRows
    tmp[0] = AES_SBOX[s[0]];
    tmp[1] = AES_SBOX[s[5]];
    tmp[2] = AES_SBOX[s[10]];
    tmp[3] = AES_SBOX[s[15]];
    tmp[4] = AES_SBOX[s[4]];
    tmp[5] = AES_SBOX[s[9]];
    tmp[6] = AES_SBOX[s[14]];
    tmp[7] = AES_SBOX[s[3]];
    tmp[8] = AES_SBOX[s[8]];
    tmp[9] = AES_SBOX[s[13]];
    tmp[10] = AES_SBOX[s[2]];
    tmp[11] = AES_SBOX[s[7]];
    tmp[12] = AES_SBOX[s[12]];
    tmp[13] = AES_SBOX[s[1]];
    tmp[14] = AES_SBOX[s[6]];
    tmp[15] = AES_SBOX[s[11]];

    const rk = round * 16;
    if (round < 10) {
      // MixColumns + AddRoundKey
      for (let c = 0; c < 4; c += 1) {
        const idx = c * 4;
        const a0 = tmp[idx];
        const a1 = tmp[idx + 1];
        const a2 = tmp[idx + 2];
        const a3 = tmp[idx + 3];
        const t = a0 ^ a1 ^ a2 ^ a3;
        s[idx] = (a0 ^ t ^ aesXtime(a0 ^ a1) ^ roundKeys[rk + idx]) & 0xff;
        s[idx + 1] = (a1 ^ t ^ aesXtime(a1 ^ a2) ^ roundKeys[rk + idx + 1]) & 0xff;
        s[idx + 2] = (a2 ^ t ^ aesXtime(a2 ^ a3) ^ roundKeys[rk + idx + 2]) & 0xff;
        s[idx + 3] = (a3 ^ t ^ aesXtime(a3 ^ a0) ^ roundKeys[rk + idx + 3]) & 0xff;
      }
    } else {
      for (let i = 0; i < 16; i += 1) {
        s[i] = (tmp[i] ^ roundKeys[rk + i]) & 0xff;
      }
    }
  }
  for (let i = 0; i < 16; i += 1) {
    output[outOffset + i] = s[i];
  }
}

export function wechatAes128EcbEncrypt(plain: Uint8Array, key16: Uint8Array): Uint8Array {
  if (!key16 || key16.byteLength !== 16) {
    throw new Error('WECHAT_AES_KEY_INVALID');
  }
  const srcLen = plain ? plain.byteLength : 0;
  const padLen = 16 - (srcLen % 16);
  const totalLen = srcLen + padLen;
  const padded = new Uint8Array(totalLen);
  for (let i = 0; i < srcLen; i += 1) {
    padded[i] = plain[i];
  }
  for (let i = srcLen; i < totalLen; i += 1) {
    padded[i] = padLen;
  }
  const roundKeys = aesExpandKey128(key16);
  const out = new Uint8Array(totalLen);
  for (let offset = 0; offset < totalLen; offset += 16) {
    aesEncryptBlock128(padded, offset, out, offset, roundKeys);
  }
  return out;
}

function findPreferredSplitIndex(text: string, maxChars: number): number {
  const windowText = text.slice(0, maxChars);
  const minPos = Math.floor(maxChars * 0.4);
  const doubleNl = windowText.lastIndexOf('\n\n');
  if (doubleNl >= minPos) {
    return doubleNl + 2;
  }
  const singleNl = windowText.lastIndexOf('\n');
  if (singleNl >= minPos) {
    return singleNl + 1;
  }
  const punctChars: string[] = ['。', '！', '？', '；', '. ', '! ', '? ', '; '];
  let bestPunct = -1;
  for (let i = 0; i < punctChars.length; i += 1) {
    const idx = windowText.lastIndexOf(punctChars[i]);
    const endIdx = idx >= 0 ? idx + punctChars[i].length : -1;
    if (endIdx > bestPunct && endIdx >= minPos) {
      bestPunct = endIdx;
    }
  }
  if (bestPunct >= minPos) {
    return bestPunct;
  }
  return maxChars;
}

export function splitWechatReplyChunks(
  rawText: string,
  maxChunkChars: number = MAX_WECHAT_REPLY_CHUNK_CHARS,
  maxChunks: number = MAX_WECHAT_REPLY_CHUNKS
): string[] {
  const normalized = (rawText ?? '').replace(/\r\n/g, '\n').trim();
  if (!normalized) {
    return [];
  }
  const limitChars = maxChunkChars >= 40 ? Math.floor(maxChunkChars) : MAX_WECHAT_REPLY_CHUNK_CHARS;
  const limitChunks = maxChunks >= 1 ? Math.floor(maxChunks) : MAX_WECHAT_REPLY_CHUNKS;
  const chunks: string[] = [];
  let remaining = normalized;

  while (remaining.length > 0) {
    if (remaining.length <= limitChars) {
      chunks.push(remaining);
      remaining = '';
      break;
    }
    if (chunks.length >= limitChunks - 1) {
      const notice = WECHAT_TRUNCATION_NOTICE;
      const bodyMax = Math.max(10, limitChars - notice.length - 1);
      const cutAt = findPreferredSplitIndex(remaining, bodyMax);
      const head = remaining.slice(0, cutAt).trim();
      chunks.push(head + '\n' + notice);
      remaining = '';
      break;
    }
    const splitAt = findPreferredSplitIndex(remaining, limitChars);
    const piece = remaining.slice(0, splitAt).trim();
    if (piece) {
      chunks.push(piece);
    }
    remaining = remaining.slice(splitAt).trim();
  }
  return chunks;
}
