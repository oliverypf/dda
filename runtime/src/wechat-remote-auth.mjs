// Node runtime helpers for WeChat remote approval & clarification prompts.
// Mirrors packages/workbench-shared/src/main/ets/wechat-domain.ts so CLI daemon
// and desktop/HarmonyOS share identical short-code, danger-confirm, preview-block,
// and clarification/approval isolation semantics.

const SHORT_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const DEFAULT_RECENT_TTL_MS = 3 * 60 * 1000;

const REASON_LABELS = {
  DANGEROUS_INLINE_INTERPRETER: '命令包含内联或编码脚本，无法仅凭工作目录确认其作用范围。',
  DANGEROUS_SECRET_ENV_INHERITANCE: '命令请求读取宿主敏感环境变量，需要人工确认后才传给子进程。',
  DANGEROUS_RECURSIVE_DELETE: '递归或强制删除可能造成批量数据丢失。',
  DANGEROUS_DELETE_TARGET: '删除目标位于工作区外、工作区根目录，或无法明确解析。',
  DANGEROUS_PRIVILEGE_ESCALATION: '命令尝试提升权限。',
  EXTREME_DISK_OPERATION: '命令可能格式化磁盘或破坏卷数据。',
  DANGEROUS_PIPE_TO_SHELL: '命令下载内容后交给解释器执行。',
  DANGEROUS_SECRET_FILE_PATH: '目标涉及敏感文件。',
  DANGEROUS_WRITE_OUTSIDE_WORKSPACE: '未启用完全访问，目标超出工作区。',
  SAFETY_ASSESSMENT_UNAVAILABLE: '无法完成本次风险核对，需要人工复核。',
  MANDATORY_SAFETY_REVIEW: '安全策略要求本次单独确认，完全访问不能覆盖此限制。',
  SAFETY_PROFILE_REQUIRE_APPROVAL: '执行器的安全评估要求人工复核。',
  SAFETY_BELOW_THRESHOLD: '历史安全评分低于自动放行阈值。',
  FAILURE_OBSERVED: '安全评估记录过执行失败；这不等于本次操作已被发现有危险。',
  SAFETY_STATE_REQUIRE_APPROVAL: '当前安全状态要求人工确认。',
  VERIFIER_UNCERTAIN: '上一步的执行结果尚未核实，后续修改需要确认。',
  VERIFIER_STALLED: '上一步未取得可验证的进展，后续修改需要确认。',
  KERNEL_EFFECT_REVIEW_REQUIRED: '宿主要求核对这次操作的作用范围。',
  HOST_SAFETY_REVIEW_REQUIRED: '本次操作需要人工复核。',
  JEV_ACTION_GATE_REQUIRE_APPROVAL: '本次操作的安全评估要求人工确认。',
  DANGEROUS_RECURSIVE_REMOVE: '递归或强制删除可能造成批量数据丢失。',
  COMMAND_OUTSIDE_SESSION_LEASE: 'Jev 没有放行这个会话名单外的命令，需要你授权后才会执行这一次。',
  COMMAND_INVALID: '命令语法无法解析，需要人工复核。',
  CONNECTOR_SIDE_EFFECT_APPROVAL_REQUIRED: '连接器外部写入操作涉及外部系统变更，需要人工确认后才执行。'
};

function hashWechatString(input) {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function encodeShortCodeFromHash(hashVal) {
  let value = hashVal >>> 0;
  let code = '';
  const base = SHORT_CODE_ALPHABET.length;
  for (let i = 0; i < 4; i += 1) {
    code += SHORT_CODE_ALPHABET.charAt(value % base);
    value = Math.floor(value / base);
  }
  return code;
}

export function computeWechatShortCode(requestId, usedCodes = []) {
  const cleanId = String(requestId ?? '').trim() || 'req';
  const used = new Set(
    (Array.isArray(usedCodes) ? usedCodes : [])
      .map((item) => String(item ?? '').trim().toUpperCase())
      .filter(Boolean)
  );
  for (let salt = 0; salt < 64; salt += 1) {
    const seed = salt === 0 ? cleanId : `${cleanId}:${salt}`;
    const candidate = encodeShortCodeFromHash(hashWechatString(seed));
    if (!used.has(candidate)) return candidate;
  }
  return encodeShortCodeFromHash(hashWechatString(`${cleanId}:${Date.now()}`));
}

function sanitizeNoticeText(raw, maxChars) {
  const cleaned = String(raw ?? '')
    .replace(/\r/gu, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(10, maxChars - 1))}…`;
}

function formatApprovalReasonLabel(code) {
  if (typeof code !== 'string') return '本次操作需要额外安全核对。';
  if (code.startsWith('SAFETY_PROFILE:')) return `关联安全评估记录：${code.slice('SAFETY_PROFILE:'.length)}`;
  if (code.startsWith('DANGEROUS_GIT_')) return '命令可能破坏或发布仓库历史及数据。';
  return REASON_LABELS[code] ?? '本次操作需要额外安全核对。';
}

function isConnectorReview(payload) {
  return Boolean(payload?.connectorId);
}

function formatNetworkUrl(payload) {
  if (typeof payload?.networkUrl === 'string' && payload.networkUrl.trim()) return payload.networkUrl.trim();
  const host = typeof payload?.host === 'string' ? payload.host.trim() : '';
  if (!host) return '';
  const scheme = typeof payload?.scheme === 'string' && payload.scheme.trim() ? payload.scheme.trim() : 'https';
  const port = Number.isInteger(payload?.port) && payload.port >= 1 && payload.port <= 65535 ? `:${payload.port}` : '';
  const rawPath = typeof payload?.path === 'string' && payload.path.trim() ? payload.path.trim() : '';
  const normalizedPath = rawPath ? (rawPath.startsWith('/') ? rawPath : `/${rawPath}`) : '';
  return `${scheme}://${host}${port}${normalizedPath}`;
}

function isNetworkReview(payload) {
  return !isConnectorReview(payload) && (
    payload?.capability === 'network.request'
    || payload?.capability === 'web.fetch'
    || payload?.capability === 'web.search'
    || Boolean(payload?.host || payload?.networkUrl || payload?.networkPreview)
  );
}

function isFileReview(payload) {
  return !isConnectorReview(payload)
    && !isNetworkReview(payload)
    && (payload?.capability === 'file.write' || payload?.capability === 'file.patch' || Boolean(payload?.path));
}

function isCommandReview(payload) {
  return !isConnectorReview(payload)
    && !isNetworkReview(payload)
    && (payload?.capability === 'shell.execute' || payload?.capability === 'test.execute' || Boolean(payload?.command || payload?.commandPreview));
}

export function getApprovalReviewBlockReason(payload) {
  const truncated = '预览已截断，无法批准。请拒绝并让任务缩小本次操作的范围。';
  if (isFileReview(payload)) {
    if (!payload?.path?.trim() || typeof payload?.filePreview !== 'string') {
      return '缺少文件路径或修改内容，无法批准。请拒绝并让任务重新提交可核对的文件修改。';
    }
    if (payload.filePreviewTruncated === true) return truncated;
  } else if (isCommandReview(payload)) {
    if (!payload?.commandPreview?.trim()) {
      return '缺少完整的命令和参数，无法批准。请拒绝并让任务重新提交命令。';
    }
    if (payload.commandPreviewTruncated === true) return truncated;
  } else if (isNetworkReview(payload)) {
    if (!payload?.networkPreview?.trim() && !payload?.networkUrl?.trim() && !payload?.host?.trim()) {
      return '缺少网络请求目标地址，无法批准。请拒绝并让任务重新提交可核对的网络请求。';
    }
    if (payload.networkPreviewTruncated === true) return truncated;
  }
  return '';
}

function hasDetectedRisk(payload) {
  return payload?.reviewKind === 'DANGER'
    || (Array.isArray(payload?.reasonCodes) && payload.reasonCodes.some((code) => /^(DANGEROUS_|EXTREME_)/u.test(String(code))));
}

function quoteDisplayArg(arg) {
  return arg === '' || /[\s"'`$&|;<>()\\]/u.test(arg) ? JSON.stringify(arg) : arg;
}

function formatCommandSummary(commandPreview) {
  const raw = String(commandPreview ?? '').trim();
  if (!raw.startsWith('{')) return raw;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.command !== 'string' || !parsed.command.trim()) {
      return raw;
    }
    const args = Array.isArray(parsed.args) ? parsed.args.filter((item) => typeof item === 'string') : [];
    const cmdLine = [quoteDisplayArg(parsed.command.trim()), ...args.map(quoteDisplayArg)].join(' ');
    const cwd = typeof parsed.cwd === 'string' && parsed.cwd.trim() && parsed.cwd.trim() !== '.' ? parsed.cwd.trim() : '';
    return cwd ? `[目录: ${cwd}] $ ${cmdLine}` : `$ ${cmdLine}`;
  } catch {
    return raw;
  }
}

function buildApprovalSummary(payload) {
  if (isConnectorReview(payload)) {
    if (typeof payload?.codePreview === 'string' && payload.codePreview.trim()) return payload.codePreview.trim();
    const target = `${String(payload?.method ?? 'POST').toUpperCase()} ${payload?.host ?? ''}${payload?.path ?? ''}`.trim();
    return [`连接器：${payload.connectorId}`, ...(payload.connectorTool ? [`工具：${payload.connectorTool}`] : []), target].filter(Boolean).join('\n');
  }
  if (isFileReview(payload)) {
    const target = `写入文件：${payload?.path || '未提供路径'}`;
    const size = typeof payload?.contentBytes === 'number' ? `\n大小：${payload.contentBytes} 字节` : '';
    const preview = typeof payload?.filePreview === 'string' ? `\n${payload.filePreview}` : '';
    return `${target}${size}${preview}`;
  }
  if (isNetworkReview(payload)) {
    if (typeof payload?.networkPreview === 'string' && payload.networkPreview.trim()) return payload.networkPreview.trim();
    const url = formatNetworkUrl(payload);
    return url ? `请求：${String(payload?.method ?? 'GET').toUpperCase()} ${url}` : '未提供网络请求目标地址。';
  }
  if (typeof payload?.commandPreview === 'string' && payload.commandPreview.trim()) {
    return formatCommandSummary(payload.commandPreview);
  }
  if (payload?.command) return String(payload.command);
  if (payload?.codePreview) return String(payload.codePreview);
  return '此请求未提供具体参数摘要。';
}

export function formatWechatClarificationPrompt(prompt) {
  const lines = [`💬【DDA 需要你补充说明】#${prompt.shortCode}`];
  if (prompt.taskTitle) lines.push(`任务：${sanitizeNoticeText(prompt.taskTitle, 60)}`);
  lines.push(sanitizeNoticeText(prompt.questionOrSummary, 900));
  if (Array.isArray(prompt.options) && prompt.options.length > 0) {
    lines.push('', '快捷选项：');
    prompt.options.forEach((opt, idx) => {
      lines.push(`${idx + 1}. ${sanitizeNoticeText(opt.label, 120)}`);
    });
    lines.push('', '回复数字（如 1）选择，或直接发文字补充说明。');
  } else {
    lines.push('', '直接回复文字即可继续任务。');
  }
  lines.push(`（多条待办时可在开头加 #${prompt.shortCode}；仅补充任务说明，不会批准任何操作）`);
  return lines.join('\n');
}

export function formatWechatApprovalPrompt(prompt) {
  const header = prompt.danger
    ? `⚠️【DDA 高风险远程授权】#${prompt.shortCode}`
    : `🔐【DDA 远程授权请求】#${prompt.shortCode}`;
  const lines = [header];
  if (prompt.taskTitle) lines.push(`任务：${sanitizeNoticeText(prompt.taskTitle, 60)}`);
  if (prompt.toolLabel) lines.push(`操作：${sanitizeNoticeText(prompt.toolLabel, 100)}`);
  if (Array.isArray(prompt.reasons) && prompt.reasons.length > 0) {
    const shown = prompt.reasons.slice(0, 3).map((r) => sanitizeNoticeText(r, 120)).filter(Boolean);
    if (shown.length > 0) lines.push(`原因：${shown.join('；')}`);
  }
  const summary = sanitizeNoticeText(prompt.questionOrSummary, 680);
  if (summary) {
    lines.push('详情：', summary);
  }
  lines.push('');
  if (prompt.reviewBlockedReason) {
    lines.push(`⛔ ${sanitizeNoticeText(prompt.reviewBlockedReason, 160)}`);
    lines.push(`此请求在微信端禁止批准，请回复「拒绝」（多条时回复「拒绝 ${prompt.shortCode}」）。`);
  } else if (prompt.danger) {
    lines.push('高风险操作需二次确认：');
    lines.push(`- 回复「确认批准 ${prompt.shortCode}」或「/approve ${prompt.shortCode}」仅批准本次`);
    lines.push(`- 回复「拒绝」或「/deny ${prompt.shortCode}」拒绝操作`);
  } else {
    const approveHints = ['「批准」（仅本次）'];
    if (prompt.canAllowForTask) approveHints.push('「本任务批准」');
    if (prompt.canAlwaysAllow) approveHints.push('「始终允许」');
    lines.push(`- 回复 ${approveHints.join(' / ')} 放行`);
    lines.push('- 回复「拒绝」或「/deny」拒绝操作');
    lines.push(`（多条待办时可在指令后加 ${prompt.shortCode}）`);
  }
  return lines.join('\n');
}

export function formatWechatPendingListText(prompts) {
  if (!Array.isArray(prompts) || prompts.length === 0) {
    return '当前没有等待你授权或补充说明的请求。';
  }
  const lines = [`当前待处理请求（${prompts.length} 条）：`];
  prompts.forEach((p, idx) => {
    const kindLabel = p.kind === 'approval' ? (p.danger ? '高危授权' : '操作授权') : '补充说明';
    const preview = sanitizeNoticeText(p.questionOrSummary || p.toolLabel, 80);
    lines.push(`${idx + 1}. #${p.shortCode} [${kindLabel}] ${p.taskTitle ? `${p.taskTitle} · ` : ''}${preview}`);
  });
  lines.push('', '回复时可加 #编号 精确指定，如：#A3F9 批准 / #A3F9 1 / #A3F9 拒绝');
  return lines.join('\n');
}

function emptyDecision(action, consumed, feedbackText = '') {
  return {
    consumed,
    action,
    requestId: '',
    shortCode: '',
    approved: false,
    alwaysAllow: false,
    allowForTask: false,
    answer: '',
    selectedOptionId: '',
    feedbackText
  };
}

function isShortCodeToken(token) {
  return /^[0-9A-Z]{4}$/u.test(String(token ?? '').trim().toUpperCase());
}

function parseLeadingShortCode(trimmed) {
  if (!trimmed.startsWith('#') || trimmed.length < 5) return { code: '', rest: trimmed };
  const maybeCode = trimmed.slice(1, 5).toUpperCase();
  if (!isShortCodeToken(maybeCode)) return { code: '', rest: trimmed };
  if (trimmed.length === 5) return { code: maybeCode, rest: '' };
  const sep = trimmed.charAt(5);
  if (sep === ' ' || sep === '\n' || sep === '\t' || sep === ':' || sep === '：') {
    return { code: maybeCode, rest: trimmed.slice(6).trim() };
  }
  return { code: '', rest: trimmed };
}

function parseApprovalKeyword(rawBody, explicitPrefixCode) {
  const trimmed = String(rawBody ?? '').trim();
  const lower = trimmed.toLowerCase();
  let code = explicitPrefixCode;
  const parts = trimmed.split(/\s+/u);
  let head = lower;
  if (parts.length === 2 && !code) {
    const maybeCode = parts[1].replace(/^#/u, '').toUpperCase();
    if (isShortCodeToken(maybeCode)) {
      head = parts[0].toLowerCase();
      code = maybeCode;
    }
  }
  if (parts.length === 3 && !code && parts[0] === '确认' && parts[1] === '批准') {
    const maybeCode3 = parts[2].replace(/^#/u, '').toUpperCase();
    if (isShortCodeToken(maybeCode3)) {
      return { matched: true, approved: true, explicitDangerConfirm: true, alwaysAllow: false, allowForTask: false, code: maybeCode3 };
    }
  }
  if (head === '确认批准' || head === '确认允许' || head === '/confirm-approve') {
    return { matched: true, approved: true, explicitDangerConfirm: Boolean(code), alwaysAllow: false, allowForTask: false, code };
  }
  if (['/approve', '/allow', '批准', '同意', '允许', '通过', '批准一次'].includes(head)) {
    return { matched: true, approved: true, explicitDangerConfirm: head === '/approve' && Boolean(code), alwaysAllow: false, allowForTask: false, code };
  }
  if (['/allow-task', '本任务批准', '本任务允许', '本次任务允许'].includes(head)) {
    return { matched: true, approved: true, explicitDangerConfirm: false, alwaysAllow: false, allowForTask: true, code };
  }
  if (['/always', '始终允许', '总是允许'].includes(head)) {
    return { matched: true, approved: true, explicitDangerConfirm: false, alwaysAllow: true, allowForTask: false, code };
  }
  if (['/deny', '/reject', '拒绝', '不同意', '不允许', '拒绝操作', '取消'].includes(head)) {
    return { matched: true, approved: false, explicitDangerConfirm: false, alwaysAllow: false, allowForTask: false, code };
  }
  return { matched: false, approved: false, explicitDangerConfirm: false, alwaysAllow: false, allowForTask: false, code: '' };
}

function parseChoiceDigit(text) {
  const cleaned = String(text ?? '').trim();
  if (/^[1-9]$/u.test(cleaned)) return Number(cleaned);
  const match = /^选择?([1-9])$/u.exec(cleaned);
  return match ? Number(match[1]) : 0;
}

export function resolveWechatRemoteReply(rawText, activePrompts = [], recentCodes = []) {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) return emptyDecision('NONE', false);
  const lower = trimmed.toLowerCase();
  const list = Array.isArray(activePrompts) ? activePrompts : [];
  const recentSet = new Set((Array.isArray(recentCodes) ? recentCodes : []).map((c) => String(c ?? '').trim().toUpperCase()));

  if (lower === '/pending' || trimmed === '/待审批' || trimmed === '/待办' || trimmed === '待审批' || trimmed === '待处理') {
    return emptyDecision('LIST_PENDING', true, formatWechatPendingListText(list));
  }

  const prefix = parseLeadingShortCode(trimmed);
  const body = prefix.code ? prefix.rest : trimmed;
  const approvalCmd = parseApprovalKeyword(body, prefix.code);
  const targetCode = approvalCmd.matched ? approvalCmd.code : prefix.code;

  if (list.length === 0) {
    if (approvalCmd.matched || prefix.code) {
      const codeLabel = targetCode ? ` #${targetCode}` : '';
      if (targetCode && recentSet.has(targetCode)) {
        return emptyDecision('STALE_OR_NONE', true, `请求${codeLabel} 已处理或已结束，无需重复回复。`);
      }
      return emptyDecision('STALE_OR_NONE', true, `当前没有等待授权或补充说明的请求${codeLabel}（可能已在电脑端处理或已结束）。`);
    }
    return emptyDecision('NONE', false);
  }

  let target;
  if (targetCode) {
    target = list.find((item) => item.shortCode.toUpperCase() === targetCode);
    if (!target) {
      if (recentSet.has(targetCode)) {
        return emptyDecision('STALE_OR_NONE', true, `请求 #${targetCode} 已处理或已结束，无需重复回复。`);
      }
      return emptyDecision('STALE_OR_NONE', true, `未找到编号 #${targetCode} 的待办请求。\n${formatWechatPendingListText(list)}`);
    }
  } else if (list.length === 1) {
    target = list[0];
  } else if (approvalCmd.matched) {
    const approvals = list.filter((item) => item.kind === 'approval');
    if (approvals.length === 1) target = approvals[0];
    else {
      return emptyDecision('AMBIGUOUS_MULTIPLE', true, `当前有多条待处理请求，请在指令后附上编号。\n${formatWechatPendingListText(list)}`);
    }
  } else {
    const clarifications = list.filter((item) => item.kind === 'clarification');
    if (clarifications.length === 1) target = clarifications[0];
    else {
      return emptyDecision('AMBIGUOUS_MULTIPLE', true, `当前有多条待处理请求，请在开头附上 #编号 回复。\n${formatWechatPendingListText(list)}`);
    }
  }

  if (target.kind === 'approval') {
    if (!approvalCmd.matched) {
      return emptyDecision(
        'PROMPT_WAIT_APPROVAL',
        true,
        `当前任务正等待操作授权 #${target.shortCode}。\n${target.danger
          ? `请回复「确认批准 ${target.shortCode}」或「拒绝」；如需开启新任务请发送 /new 任务内容。`
          : '请回复「批准」或「拒绝」；如需开启新任务请发送 /new 任务内容。'}`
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
        feedbackText: `已提交拒绝 #${target.shortCode}，正在通知任务停止该操作。`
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
        feedbackText: `⛔ 无法在微信批准 #${target.shortCode}：${target.reviewBlockedReason}\n请回复「拒绝 ${target.shortCode}」让任务缩小范围。`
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
        feedbackText: `⚠️ #${target.shortCode} 为高风险操作，需二次确认。请回复「确认批准 ${target.shortCode}」或「/approve ${target.shortCode}」仅批准本次，或回复「拒绝」取消。`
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
      alwaysAllow,
      allowForTask,
      answer: '',
      selectedOptionId: '',
      feedbackText: `已提交批准 #${target.shortCode}${scopeLabel}，任务正在继续。`
    };
  }

  // Clarification target
  if (prefix.code && !body) {
    return emptyDecision('STALE_OR_NONE', true, formatWechatClarificationPrompt(target));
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
      feedbackText: `当前 #${target.shortCode} 是「补充说明」而不是操作授权（回复不会批准任何操作）。\n${formatWechatClarificationPrompt(target)}`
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
        feedbackText: `已收到选择（#${target.shortCode}）：${chosen.label}\n任务正在继续。`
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
      feedbackText: `选项编号超出范围，请回复 1–${target.options.length} 或直接输入说明文字。`
    };
  }

  const answerText = sanitizeNoticeText(body, 4000);
  if (!answerText) {
    return emptyDecision('STALE_OR_NONE', true, '请先输入补充说明内容。');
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
    feedbackText: `已收到补充说明（#${target.shortCode}）：${sanitizeNoticeText(answerText, 80)}\n任务正在继续。`
  };
}

export function buildApprovalPromptFromEvent(payload = {}, { shortCode, targetUserId, taskTitle = '', nowMs = Date.now() } = {}) {
  const reasons = [...new Set(
    (Array.isArray(payload.reasonCodes) ? payload.reasonCodes : [])
      .filter((code) => typeof code === 'string' && code.trim())
      .map(formatApprovalReasonLabel)
  )];
  const toolLabel = String(payload.toolName || payload.connectorTool || payload.capability || '受控操作');
  return {
    kind: 'approval',
    requestId: String(payload.requestId || ''),
    shortCode: String(shortCode || ''),
    targetUserId: String(targetUserId || ''),
    taskTitle: sanitizeNoticeText(taskTitle, 60),
    toolLabel,
    questionOrSummary: buildApprovalSummary(payload),
    reasons,
    options: [],
    danger: hasDetectedRisk(payload),
    canAllowForTask: payload.canAllowForTask === true,
    canAlwaysAllow: payload.canAlwaysAllow === true,
    reviewBlockedReason: getApprovalReviewBlockReason(payload),
    requestDigest: String(payload.requestDigest || ''),
    createdAtMs: nowMs
  };
}

export function buildClarificationPromptFromEvent(payload = {}, { shortCode, targetUserId, taskTitle = '', nowMs = Date.now() } = {}) {
  const options = Array.isArray(payload.options)
    ? payload.options
        .slice(0, 4)
        .filter((item) => item && typeof item.optionId === 'string' && typeof item.label === 'string' && item.label.trim())
        .map((item) => ({ optionId: item.optionId, label: sanitizeNoticeText(item.label, 120) }))
    : [];
  return {
    kind: 'clarification',
    requestId: String(payload.requestId || ''),
    shortCode: String(shortCode || ''),
    targetUserId: String(targetUserId || ''),
    taskTitle: sanitizeNoticeText(taskTitle, 60),
    toolLabel: '补充说明',
    questionOrSummary: sanitizeNoticeText(payload.question || '', 1200),
    reasons: [],
    options,
    danger: false,
    canAllowForTask: false,
    canAlwaysAllow: false,
    reviewBlockedReason: '',
    requestDigest: '',
    createdAtMs: nowMs
  };
}

export function createWechatRemoteCoordinator({ recentTtlMs = DEFAULT_RECENT_TTL_MS, now = () => Date.now() } = {}) {
  const pendingById = new Map();
  const recentResolved = new Map(); // shortCode -> resolvedAtMs

  const pruneRecent = () => {
    const cutoff = now() - recentTtlMs;
    for (const [code, ts] of recentResolved.entries()) {
      if (ts < cutoff) recentResolved.delete(code);
    }
  };

  const usedCodes = () => [...pendingById.values()].map((item) => item.prompt.shortCode);

  const registerPrompt = (kind, payload, meta = {}) => {
    const requestId = String(payload?.requestId ?? '').trim();
    if (!requestId) return null;
    const existing = pendingById.get(requestId);
    if (existing) return existing;
    const shortCode = computeWechatShortCode(requestId, usedCodes());
    const prompt = kind === 'approval'
      ? buildApprovalPromptFromEvent(payload, {
          shortCode,
          targetUserId: meta.targetUserId,
          taskTitle: meta.taskTitle,
          nowMs: now()
        })
      : buildClarificationPromptFromEvent(payload, {
          shortCode,
          targetUserId: meta.targetUserId,
          taskTitle: meta.taskTitle,
          nowMs: now()
        });
    const entry = {
      prompt,
      runId: String(meta.runId ?? ''),
      taskId: String(meta.taskId ?? ''),
      contextToken: String(meta.contextToken ?? ''),
      respond: typeof meta.respond === 'function' ? meta.respond : undefined
    };
    pendingById.set(requestId, entry);
    return entry;
  };

  const resolveRequest = (requestId) => {
    const entry = pendingById.get(String(requestId ?? ''));
    if (!entry) return false;
    pendingById.delete(String(requestId));
    recentResolved.set(entry.prompt.shortCode.toUpperCase(), now());
    return true;
  };

  const clearForTask = (taskId) => {
    const clean = String(taskId ?? '');
    if (!clean) return;
    for (const [reqId, entry] of [...pendingById.entries()]) {
      if (entry.taskId === clean) {
        pendingById.delete(reqId);
        recentResolved.set(entry.prompt.shortCode.toUpperCase(), now());
      }
    }
  };

  const activePromptsForUser = (userId) => {
    const cleanUser = String(userId ?? '').trim();
    return [...pendingById.values()]
      .filter((entry) => !entry.prompt.targetUserId || entry.prompt.targetUserId === cleanUser)
      .sort((a, b) => a.prompt.createdAtMs - b.prompt.createdAtMs)
      .map((entry) => entry.prompt);
  };

  const handleInbound = (fromUserId, text) => {
    pruneRecent();
    const prompts = activePromptsForUser(fromUserId);
    const decision = resolveWechatRemoteReply(text, prompts, [...recentResolved.keys()]);
    if (!decision.consumed) return { decision, entry: null };
    const entry = decision.requestId ? (pendingById.get(decision.requestId) ?? null) : null;
    return { decision, entry };
  };

  return {
    registerPrompt,
    resolveRequest,
    clearForTask,
    activePromptsForUser,
    pendingCount: () => pendingById.size,
    getEntry: (requestId) => pendingById.get(String(requestId ?? '')) ?? null,
    codeForRequest: (requestId) => pendingById.get(String(requestId ?? ''))?.prompt.shortCode ?? '',
    handleInbound
  };
}
