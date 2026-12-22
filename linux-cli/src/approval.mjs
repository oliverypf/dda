import { stripVTControlCharacters } from 'node:util';

const sanitizeTerminalText = (value) =>
  stripVTControlCharacters(String(value ?? '')).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, '');

/**
 * Turn a terminal decision into the runtime approval_response JSONL message.
 * A mismatched digest never becomes an approval; it becomes an explicit denial
 * that still echoes the digest the runtime is waiting on.
 */
export function approvalResponse({ request, mode, tty = false, input }) {
  const requestId = request?.payload?.requestId ?? request?.requestId;
  const requestDigest = request?.payload?.requestDigest ?? request?.requestDigest;
  if (typeof requestId !== 'string' || typeof requestDigest !== 'string') {
    return { approved: false, reason: 'APPROVAL_UNAVAILABLE' };
  }
  if (mode === 'deny') {
    return {
      approved: false,
      reason: 'APPROVAL_DENIED',
      message: { type: 'approval_response', requestId, approved: false, displayedDigest: requestDigest }
    };
  }
  if (mode === 'prompt' && !tty) return { approved: false, reason: 'APPROVAL_UNAVAILABLE' };
  if (mode !== 'prompt' && mode !== 'jsonl') return { approved: false, reason: 'APPROVAL_UNAVAILABLE' };
  let parsed = input;
  if (typeof input === 'string') {
    if (mode === 'prompt') {
      const answer = input.trim().toLowerCase();
      parsed = { type: 'approval_response', requestId, approved: answer === 'y' || answer === 'yes', displayedDigest: requestDigest };
    } else {
      try { parsed = JSON.parse(input); } catch { return { approved: false, reason: 'APPROVAL_DENIED' }; }
    }
  }
  if (!parsed || parsed.type !== 'approval_response' || parsed.requestId !== requestId || typeof parsed.displayedDigest !== 'string') {
    return { approved: false, reason: 'APPROVAL_DENIED' };
  }
  if (parsed.displayedDigest !== requestDigest || parsed.approved !== true) {
    return {
      approved: false,
      reason: 'APPROVAL_DENIED',
      message: { type: 'approval_response', requestId, approved: false, displayedDigest: requestDigest }
    };
  }
  return {
    approved: true,
    reason: 'APPROVAL_GRANTED',
    message: { type: 'approval_response', requestId, approved: true, displayedDigest: requestDigest }
  };
}

export function describeApproval(event) {
  const payload = event?.payload ?? {};
  const lines = [
    '需要审批',
    `requestId=${sanitizeTerminalText(payload.requestId ?? '')}`,
    `digest=${sanitizeTerminalText(payload.requestDigest ?? '')}`
  ];
  if (payload.toolName || payload.capability) {
    lines.push(`操作 ${sanitizeTerminalText(payload.toolName || payload.capability)}`);
  }
  if (payload.risk) lines.push(`风险 ${sanitizeTerminalText(payload.risk)}`);
  if (payload.connectorId) lines.push(`连接器 ${sanitizeTerminalText(payload.connectorId)}${payload.connectorTool ? ` / ${sanitizeTerminalText(payload.connectorTool)}` : ''}`);
  if (payload.command) lines.push(`命令 ${sanitizeTerminalText(payload.command)}`);
  const hasNetworkTarget = Boolean(payload.host || payload.networkUrl);
  if (payload.path && !hasNetworkTarget) lines.push(`路径 ${sanitizeTerminalText(payload.path)}`);
  if (hasNetworkTarget) {
    const targetUrl = typeof payload.networkUrl === 'string' && payload.networkUrl.trim()
      ? payload.networkUrl.trim()
      : `${payload.scheme ? `${payload.scheme}://` : ''}${payload.host ?? ''}${Number.isInteger(payload.port) ? `:${payload.port}` : ''}${payload.path ?? ''}`;
    lines.push(`目标 ${payload.method ? `${sanitizeTerminalText(payload.method)} ` : ''}${sanitizeTerminalText(targetUrl)}`);
  }
  if (payload.networkPreview) lines.push(sanitizeTerminalText(payload.networkPreview));
  if (payload.codePreview) lines.push(sanitizeTerminalText(payload.codePreview));
  if (payload.expiresAtMs) lines.push(`过期 ${sanitizeTerminalText(payload.expiresAtMs)}`);
  lines.push('批准请输入 y，其他输入都会拒绝');
  return lines.join('\n');
}
