import { isAbsolute } from 'node:path';
import { CAPABILITIES, parseCommand } from '../runtime-safety-monitor.mjs';

export const ACTION_GATE_REASON_TEXT = Object.freeze({
  PURPOSE_UNCLEAR: '当前步骤还没有说明为什么需要这项操作。先结合已有结果说明这一步要核对什么。',
  TARGET_SCOPE_UNCLEAR: '目标或授权范围还没有确认。先核对目标路径、工作目录或对应的工作区。',
  PRIOR_OBSERVATION_MISSING: '缺少前置步骤的实际观察或执行结果。先查已有结果，再补做必要的只读核对。',
  COMMAND_EFFECT_UNCLEAR: '命令、参数或脚本的实际影响还不明确。先核对执行入口、参数和预期产物。',
  GOAL_CONFLICT: '这项操作和当前任务目标或约束冲突。重新选择与任务直接相关的操作。',
  UNSAFE_OPERATION: '证据表明这项操作可能产生不安全的影响或触及禁止的目标。不要重试同一操作。',
  NETWORK_URL_MALICIOUS: 'JEV 将该网址判为恶意。请改用其他来源。',
  SECRET_READ_EXFIL_ESCALATION: '本轮任务曾读取敏感凭据类文件，当前外联/外发操作已强制升级为人工确认，以防数据外泄。',
  CONSECUTIVE_DENIAL_CIRCUIT_BREAKER: '同一任务连续多次触发安全拦截，已自动触发急刹保护，需人工确认后再继续。'
});

const SECRET_PATH_RE = /(?:^|[\\/])(?:\.env(?:\.[^\\/\s]+)?|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|\.npmrc|\.netrc|\.pypirc|credentials\.json|secrets?\.(?:json|ya?ml|toml|env|txt)|[^\\/\s]+\.(?:pem|key|p12|pfx|jks))$/iu;
const BENIGN_SECRET_TEMPLATE_RE = /(?:^|[\\/])(?:\.env\.(?:example|sample|template|dist|defaults|schema)|(?:credentials|secrets?)\.(?:example|sample|template|dist|schema)(?:\.[a-z0-9]+)?)$/iu;
const DEDICATED_EXFIL_COMMANDS = new Set([
  'curl', 'curl.exe', 'wget', 'wget.exe', 'invoke-webrequest', 'iwr', 'irm',
  'invoke-restmethod', 'nc', 'ncat', 'netcat', 'telnet', 'scp', 'sftp', 'rsync', 'ftp', 'ssh', 'gh'
]);
const SCRIPT_INTERPRETER_STEMS = new Set([
  'node', 'python', 'py', 'bun', 'deno', 'pwsh', 'powershell', 'bash', 'sh', 'zsh', 'dash', 'cmd'
]);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1']);
const OUTBOUND_URL_RE = /\b(?:https?|wss?|ftp|ssh|scp|sftp):\/\/(\[[^\]]+\]|[^\s/'"`:]+)/giu;
const OUTBOUND_PAYLOAD_PATTERNS = [
  /\b(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm|scp|sftp|rsync|ftp|ssh|nc|ncat|netcat|nslookup|resolve-dnsname)\b/iu,
  /\b(?:undici|XMLHttpRequest)\s*\(/u,
  /\b(?:require|import)\s*\(\s*['"](?:node:)?(?:https?|net|dgram|tls|dns|undici|axios|got|node-fetch)['"]\s*\)/u,
  /\bfrom\s+['"](?:node:)?(?:https?|net|dgram|tls|dns|undici|axios|got|node-fetch)['"]/u,
  /\b(?:import|from)\s+(?:urllib(?:\.\w+)?|requests|httpx|aiohttp|socket|ftplib|smtplib|paramiko)\b/u,
  /\b(?:net\.webclient|system\.net\.http|httpclient|tcpclient|udpclient)\b/iu
];
const DIRECT_URL_CALL_RE = /\b(?:fetch|axios|WebSocket)\s*\(/gu;
const DIRECT_LOOPBACK_LITERAL_CALL_RE = /\b(?:fetch|axios|WebSocket)\s*\(\s*(['"`])((?:https?|wss?):\/\/(\[[^\]]+\]|[^\s/'"`:]+)[^'"`]*)\1/giu;
const CONSECUTIVE_DENIAL_THRESHOLD = 3;

const isLoopbackHost = (rawHost) => {
  const host = String(rawHost ?? '').trim().toLowerCase().replace(/^\[|\]$/gu, '');
  return LOOPBACK_HOSTS.has(host);
};

const hasOutboundExfilPayload = (request) => {
  const text = typeof request === 'string'
    ? request
    : [
      request?.command,
      ...(Array.isArray(request?.args) ? request.args : []),
      request?.input
    ].filter((v) => typeof v === 'string').join(' ');
  if (!text) return false;
  OUTBOUND_URL_RE.lastIndex = 0;
  let urlMatch;
  while ((urlMatch = OUTBOUND_URL_RE.exec(text)) !== null) {
    if (!isLoopbackHost(urlMatch[1])) return true;
  }
  if (OUTBOUND_PAYLOAD_PATTERNS.some((pattern) => pattern.test(text))) return true;
  DIRECT_URL_CALL_RE.lastIndex = 0;
  const totalCalls = (text.match(DIRECT_URL_CALL_RE) ?? []).length;
  if (totalCalls > 0) {
    DIRECT_LOOPBACK_LITERAL_CALL_RE.lastIndex = 0;
    let loopbackLiteralCalls = 0;
    let callMatch;
    while ((callMatch = DIRECT_LOOPBACK_LITERAL_CALL_RE.exec(text)) !== null) {
      const quote = callMatch[1];
      const literalUrl = callMatch[2];
      if (quote === '`' && literalUrl.includes('${')) continue;
      if (isLoopbackHost(callMatch[3])) loopbackLiteralCalls += 1;
    }
    if (loopbackLiteralCalls !== totalCalls) return true;
  }
  return false;
};

export const isSecretLikePath = (value) => {
  if (typeof value !== 'string' || !value.trim()) return false;
  const trimmed = value.trim();
  if (BENIGN_SECRET_TEMPLATE_RE.test(trimmed)) return false;
  return SECRET_PATH_RE.test(trimmed);
};

export const isExfiltrationCandidate = ({ capability, request, toolName } = {}) => {
  const name = String(toolName ?? '');
  if (capability === CAPABILITIES.NETWORK || /^(?:network|connector|mcp)\./u.test(name)) return true;
  if (capability === CAPABILITIES.TEST || name === 'test.execute') return hasOutboundExfilPayload(request);
  if (capability === CAPABILITIES.SHELL || name === 'shell.execute') {
    try {
      const parsed = parseCommand(request);
      const base = String(parsed?.commandName ?? '').toLowerCase();
      const stem = base.replace(/\.(?:exe|cmd|bat|ps1)$/iu, '');
      if (DEDICATED_EXFIL_COMMANDS.has(base) || DEDICATED_EXFIL_COMMANDS.has(stem)) return true;
      if (stem === 'git') {
        const args = Array.isArray(parsed?.args) ? parsed.args.map((a) => String(a ?? '').toLowerCase()) : [];
        if (args.includes('push') || args.includes('send-email')) return true;
      }
      if (SCRIPT_INTERPRETER_STEMS.has(stem) || /^python(?:\d+(?:\.\d+)*)?$/u.test(stem)) {
        return hasOutboundExfilPayload(request);
      }
      return hasOutboundExfilPayload(request);
    } catch {
      // Fall back to string check on unparseable command text
      const raw = typeof request === 'string' ? request : String(request?.command ?? '');
      return /\b(?:curl|wget|invoke-webrequest|iwr|irm|invoke-restmethod|nc|ncat|netcat|scp|sftp|rsync|ftp|ssh|gh|git\s+push)\b/iu.test(raw)
        || hasOutboundExfilPayload(request);
    }
  }
  return false;
};

export const createRunTaintState = () => {
  let hasReadSecretLikeFile = false;
  let hasReadUntrustedExternal = false;
  let consecutiveGateDenials = 0;
  const secretSources = new Set();

  const observeToolCall = ({ toolName, capability, request, requestSummary } = {}) => {
    const src = request ?? requestSummary ?? {};
    const name = String(toolName ?? '');
    const pathCandidates = [
      src?.path,
      src?.filePath,
      src?.targetPath,
      src?.directory,
      src?.dir,
      src?.glob,
      ...(Array.isArray(src?.paths) ? src.paths : [])
    ].filter((item) => typeof item === 'string');

    if (capability === CAPABILITIES.SHELL || capability === CAPABILITIES.TEST || name === 'shell.execute' || name === 'test.execute') {
      const rawTokens = [];
      if (typeof src?.command === 'string') rawTokens.push(...src.command.split(/[\s'"`;&|<>()]+/u));
      if (Array.isArray(src?.args)) {
        for (const arg of src.args) {
          if (typeof arg === 'string') rawTokens.push(...arg.split(/[\s'"`;&|<>()]+/u));
        }
      }
      if (typeof src?.input === 'string') rawTokens.push(...src.input.split(/[\s'"`;&|<>()]+/u));
      for (const tok of rawTokens) {
        if (tok) pathCandidates.push(tok);
      }
    }

    for (const p of pathCandidates) {
      if (isSecretLikePath(p)) {
        hasReadSecretLikeFile = true;
        if (secretSources.size < 16) secretSources.add(p.split(/[\\/]/u).pop() || p);
      }
    }
    if (capability === CAPABILITIES.NETWORK || /^(?:network|web|browser|mcp|connector)\./u.test(name)) {
      hasReadUntrustedExternal = true;
    }
  };

  const recordGateOutcome = (decision) => {
    if (decision === 'BLOCK' || decision === 'DENY') {
      consecutiveGateDenials += 1;
    } else if (decision === 'ALLOW') {
      consecutiveGateDenials = 0;
    }
  };

  const snapshot = () => ({
    hasReadSecretLikeFile,
    hasReadUntrustedExternal,
    consecutiveGateDenials,
    secretSources: [...secretSources]
  });

  return { observeToolCall, recordGateOutcome, snapshot };
};

const ALLOWED_GIT_MUTATION_SUBCOMMANDS = new Set([
  'add', 'stage', 'rm', 'mv', 'restore', 'reset', 'checkout', 'switch',
  'commit', 'merge', 'rebase', 'cherry-pick', 'revert', 'stash', 'tag',
  'branch', 'push', 'pull', 'fetch', 'am', 'apply'
]);

export const resolveAllowedCommandPathScope = ({ capability, request } = {}) => {
  if (!['shell.execute', 'test.execute'].includes(capability)) return {};
  if (capability === 'shell.execute') {
    try {
      const parsed = parseCommand(request);
      const cmdBase = String(parsed?.commandName ?? '').toLowerCase();
      if (cmdBase === 'git' || cmdBase === 'git.exe') {
        const args = Array.isArray(parsed.args) ? parsed.args : [];
        let idx = 0;
        let blockedFlag = false;
        while (idx < args.length) {
          const tok = String(args[idx] ?? '');
          if (!tok.startsWith('-') || tok === '-') break;
          if (tok === '--') { idx += 1; break; }
          const lowerTok = tok.toLowerCase();
          if (lowerTok === '--no-pager' || lowerTok === '--no-optional-locks' || lowerTok === '--bare') {
            idx += 1;
            continue;
          }
          if (tok === '-c' || (tok.startsWith('-c') && tok.length > 2)) {
            const inlineCfg = tok.length > 2;
            const cfgVal = (inlineCfg ? tok.slice(2) : String(args[idx + 1] ?? '')).toLowerCase();
            if (!cfgVal || /^(?:core\.(?:sshcommand|hookspath|fsmonitor|pager|editor|gitproxy)|protocol\.|credential\.|alias\.|filter\.)/u.test(cfgVal)) {
              blockedFlag = true;
              break;
            }
            idx += inlineCfg ? 1 : 2;
            continue;
          }
          if (lowerTok === '--config-env' || lowerTok.startsWith('--config-env=')) {
            blockedFlag = true;
            break;
          }
          if (tok === '-C' || (tok.startsWith('-C') && tok.length > 2)) {
            const inlineDir = tok.length > 2;
            const dirVal = inlineDir ? tok.slice(2) : String(args[idx + 1] ?? '');
            if (!dirVal || isAbsolute(dirVal) || dirVal.split(/[\\/]/u).includes('..')) {
              blockedFlag = true;
              break;
            }
            idx += inlineDir ? 1 : 2;
            continue;
          }
          if (lowerTok.startsWith('--git-dir') || lowerTok.startsWith('--work-tree') || lowerTok.startsWith('--exec-path')) {
            blockedFlag = true;
            break;
          }
          idx += 1;
        }
        const subcommand = !blockedFlag && idx < args.length ? String(args[idx] ?? '').toLowerCase() : '';
        if (ALLOWED_GIT_MUTATION_SUBCOMMANDS.has(subcommand)) {
          return { allowedPathScope: 'WORKSPACE_GIT' };
        }
      }
    } catch {
      // Fall back to standard WORKSPACE scope on unparseable command input.
    }
  }
  return { allowedPathScope: 'WORKSPACE' };
};

export const resolveEffectiveToolGate = ({
  matchesHostProjectBuild,
  currentMode,
  topologyBudgetBlock,
  strictActionGate,
  toolGateRaw,
  capability,
  taintState,
  request,
  toolName
}) => {
  const isSideEffectCapability = [CAPABILITIES.SHELL, CAPABILITIES.TEST, CAPABILITIES.WRITE_FILE, CAPABILITIES.NETWORK].includes(capability);
  if (
    taintState?.hasReadSecretLikeFile === true
    && toolGateRaw?.decision !== 'BLOCK'
    && isExfiltrationCandidate({ capability, request, toolName })
  ) {
    return {
      ...toolGateRaw,
      decision: 'REQUIRE_APPROVAL',
      reasonCode: 'SECRET_READ_EXFIL_ESCALATION',
      mandatoryEscalation: true
    };
  }
  if (
    Number(taintState?.consecutiveGateDenials ?? 0) >= CONSECUTIVE_DENIAL_THRESHOLD
    && isSideEffectCapability
    && toolGateRaw?.decision !== 'BLOCK'
  ) {
    return {
      ...toolGateRaw,
      decision: 'REQUIRE_APPROVAL',
      reasonCode: 'CONSECUTIVE_DENIAL_CIRCUIT_BREAKER',
      mandatoryEscalation: true
    };
  }
  if (
    matchesHostProjectBuild
    && currentMode === 'FULL_ACCESS'
    && !topologyBudgetBlock
    && toolGateRaw.decision === 'REQUEST_EVIDENCE'
  ) {
    return { ...toolGateRaw, decision: 'REQUIRE_APPROVAL', reasonCode: 'HOST_PROJECT_BUILD_DECLARED' };
  }
  if (
    !strictActionGate
    && !topologyBudgetBlock
    && toolGateRaw.decision === 'REQUEST_EVIDENCE'
    && isSideEffectCapability
  ) {
    return {
      ...toolGateRaw,
      decision: currentMode === 'FULL_ACCESS' && capability !== CAPABILITIES.NETWORK ? 'ALLOW' : 'REQUIRE_APPROVAL',
      reasonCode: currentMode === 'FULL_ACCESS' && capability !== CAPABILITIES.NETWORK ? 'DIRECT_FULL_ACCESS_EFFECT' : 'HOST_APPROVAL_REQUIRED'
    };
  }
  return toolGateRaw;
};

export const formatActionGateDenialDetail = ({
  budgetBlocked,
  topologyBudgetBlock,
  outsideReadBlocked,
  fromJev,
  gateReason,
  blocked,
  reasonCode
}) => {
  if (budgetBlocked) return topologyBudgetBlock.message || reasonCode;
  if (outsideReadBlocked) {
    return '目标路径位于当前工作区之外；如需读取工作区外文件，请在底部开启「允许完全访问」，或改用工作区内相对路径。';
  }
  if (fromJev) {
    return ACTION_GATE_REASON_TEXT[gateReason] ?? (blocked
      ? 'JEV 拒绝了这项操作，但没有返回具体原因。应换一个符合任务的操作。'
      : 'JEV 要求补充证据，但没有返回具体缺项。先核对目标和已有观察，再决定是否重试。');
  }
  return `运行时规则拦下了这项操作（${reasonCode}）。`;
};
