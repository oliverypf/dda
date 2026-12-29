import { randomUUID, createHash } from 'node:crypto';
import { lstat, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { DEFAULT_RELEASE_CHANNEL } from './release-channel.mjs';
import { preferMappedPath } from './platform/workspace-path.mjs';
import { resolveAuthorizedPath } from './filesystem-access.mjs';
import { MAX_PROCESS_TIMEOUT_MS, PROCESS_LEASE_MARGIN_MS } from './process-limits.mjs';

/**
 * The safety monitor is the policy boundary for every operation that can
 * change state or start a process.  It is intentionally independent from the
 * model and from Cordis: callers must present a normalized action and an
 * optional one-shot lease before an executor can do anything.
 */
export const EXECUTION_MODES = Object.freeze({ CONTROLLED: 'CONTROLLED' });
export const ACTIONS = Object.freeze({ SHELL: 'shell', WRITE_FILE: 'write_file', TEST: 'test', NETWORK: 'network_request' });
export const CAPABILITIES = Object.freeze({
  SHELL: 'shell.execute',
  WRITE_FILE: 'file.write',
  TEST: 'test.execute',
  NETWORK: 'network.request'
});
export const SAFETY_POLICY_VERSION = 'runtime-safety-1';

/** One ceiling for captured command output and network response bodies. */
export const MAX_BOUNDED_OUTPUT = 256 * 1024;

export const SAFETY_ERROR_CODES = Object.freeze({
  INVALID_OPTIONS: 'SAFETY_INVALID_OPTIONS',
  INVALID_ACTION: 'SAFETY_INVALID_ACTION',
  LEASE_REQUIRED: 'SAFETY_LEASE_REQUIRED',
  LEASE_INVALID: 'SAFETY_LEASE_INVALID',
  LEASE_EXPIRED: 'SAFETY_LEASE_EXPIRED',
  LEASE_USED: 'SAFETY_LEASE_USED',
  STALE_EPOCH: 'SAFETY_STALE_EPOCH',
  LEASE_DIGEST_MISMATCH: 'SAFETY_LEASE_DIGEST_MISMATCH',
  LEASE_ABORTED: 'SAFETY_LEASE_ABORTED',
  CAPABILITY_DENIED: 'SAFETY_CAPABILITY_DENIED',
  COMMAND_REQUIRED: 'SAFETY_COMMAND_REQUIRED',
  COMMAND_INVALID: 'SAFETY_COMMAND_INVALID',
  COMMAND_NOT_ALLOWED: 'SAFETY_COMMAND_NOT_ALLOWED',
  PATH_REQUIRED: 'SAFETY_PATH_REQUIRED',
  PATH_INVALID: 'SAFETY_PATH_INVALID',
  WORKSPACE_REQUIRED: 'SAFETY_WORKSPACE_REQUIRED',
  WORKSPACE_NOT_FOUND: 'SAFETY_WORKSPACE_NOT_FOUND',
  WORKSPACE_PATH_FORBIDDEN: 'SAFETY_WORKSPACE_PATH_FORBIDDEN',
  WORKSPACE_SENSITIVE_PATH: 'SAFETY_WORKSPACE_SENSITIVE_PATH',
  WORKSPACE_GIT_METADATA: 'SAFETY_WORKSPACE_GIT_METADATA',
  WORKSPACE_LINK_FORBIDDEN: 'SAFETY_WORKSPACE_LINK_FORBIDDEN',
  WORKSPACE_PARENT_NOT_FOUND: 'SAFETY_WORKSPACE_PARENT_NOT_FOUND',
  CONTENT_INVALID: 'SAFETY_CONTENT_INVALID',
  CONTENT_TOO_LARGE: 'SAFETY_CONTENT_TOO_LARGE',
  RELEASE_CHANNEL_MISMATCH: 'SAFETY_RELEASE_CHANNEL_MISMATCH',
  NETWORK_REQUIRED: 'SAFETY_NETWORK_REQUIRED',
  NETWORK_INVALID: 'SAFETY_NETWORK_INVALID',
  NETWORK_NOT_ALLOWED: 'SAFETY_NETWORK_NOT_ALLOWED',
  NETWORK_TARGET_FORBIDDEN: 'SAFETY_NETWORK_TARGET_FORBIDDEN',
  NETWORK_RESOLVED_FORBIDDEN: 'SAFETY_NETWORK_RESOLVED_FORBIDDEN',
  NETWORK_REDIRECT_FORBIDDEN: 'SAFETY_NETWORK_REDIRECT_FORBIDDEN',
  NETWORK_BODY_TOO_LARGE: 'SAFETY_NETWORK_BODY_TOO_LARGE',
  NETWORK_CONCURRENCY_LIMIT: 'SAFETY_NETWORK_CONCURRENCY_LIMIT',
  NETWORK_SECRET_REJECTED: 'SAFETY_NETWORK_SECRET_REJECTED'
});

const DEFAULT_COMMANDS = Object.freeze([
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'deno',
  'cargo', 'rustc', 'rustup',
  'git', 'gh',
  'python', 'python3', 'py', 'pip', 'uv',
  'go', 'dotnet', 'msbuild',
  'cmake', 'make', 'ninja', 'gcc', 'g++', 'clang',
  'java', 'javac', 'mvn', 'gradle',
  'rg', 'fd', 'where', 'which',
  'tsc', 'vitest', 'jest', 'pytest', 'eslint', 'prettier',
  'tar', 'curl',
  'pwsh', 'powershell', 'cmd', 'bash', 'sh'
]);
const SENSITIVE_PATH = /(^|[\\/])(?:\.env(?:\.[^\\/]+)?|credentials?(?:\.[^\\/]+)?|secrets?(?:\.[^\\/]+)?|tokens?(?:\.[^\\/]+)?|passwords?(?:\.[^\\/]+)?|private(?:\.[^\\/]+)?|id_rsa(?:\.[^\\/]+)?)(?:[\\/]|$)/i;
const SECRET_OUTPUT = [
  /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|password|passwd|authorization|bearer)[ \t]*[=:][ \t]*)([^\s,;]+)/gi,
  /(bearer[ \t]+)([^\s]+)/gi,
  /(-----BEGIN [^-]*PRIVATE KEY-----)[\s\S]*?(-----END [^-]*PRIVATE KEY-----)/gi
];
const LEASE_CLAIM = Symbol('hmcodex.policyLeaseClaim');
const LEASE_FACTORY = Symbol('hmcodex.policyLeaseFactory');
const LEASE_OWNER = Symbol('hmcodex.policyLeaseOwner');

const fail = (code, message = '') => {
  throw new SafetyError(code, message);
};

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const digest = (value) => `sha256:${createHash('sha256').update(String(value), 'utf8').digest('hex')}`;
const contractPath = (value) => value.split(sep).join('/');
const inside = (root, candidate) => {
  const rel = relative(root, candidate);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../'));
};
const mappedRealpath = async (value) => preferMappedPath(await realpath(value));
const isGitMetadataPath = (value) => value === '.git' || value.startsWith('.git/') || value.startsWith(`.git${sep}`);
const rejectGitMetadata = (value) => {
  if (isGitMetadataPath(value)) fail(SAFETY_ERROR_CODES.WORKSPACE_GIT_METADATA);
};
const rejectLinkChain = async (candidate, root) => {
  let current = candidate;
  while (inside(root, current)) {
    const metadata = await lstat(current).catch(() => null);
    if (metadata?.isSymbolicLink()) fail(SAFETY_ERROR_CODES.WORKSPACE_LINK_FORBIDDEN);
    if (current === root) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
};

export class SafetyError extends Error {
  constructor(code, message = '') {
    super(message ? `${code}:${message}` : code);
    this.name = 'SafetyError';
    this.code = code;
  }
}

const normalizeAction = (action) => {
  if (action === ACTIONS.SHELL || action === 'shell.execute') return ACTIONS.SHELL;
  if (action === ACTIONS.WRITE_FILE || action === 'file.write' || action === 'write-file') return ACTIONS.WRITE_FILE;
  if (action === ACTIONS.TEST || action === 'test.execute' || action === 'test.execute.run') return ACTIONS.TEST;
  if (action === ACTIONS.NETWORK || action === 'network.request') return ACTIONS.NETWORK;
  fail(SAFETY_ERROR_CODES.INVALID_ACTION);
};

const capabilityFor = (action) => action === ACTIONS.SHELL ? CAPABILITIES.SHELL
  : action === ACTIONS.WRITE_FILE ? CAPABILITIES.WRITE_FILE
    : action === ACTIONS.TEST ? CAPABILITIES.TEST : CAPABILITIES.NETWORK;

const normalizeCapability = (value) => value === ACTIONS.SHELL ? CAPABILITIES.SHELL
  : value === ACTIONS.WRITE_FILE ? CAPABILITIES.WRITE_FILE
    : value === ACTIONS.TEST ? CAPABILITIES.TEST
      : value === ACTIONS.NETWORK || value === 'network' ? CAPABILITIES.NETWORK : value;

const normalizeStringList = (value, name, { allowWildcard = false } = {}) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 256 || value.some((item) => typeof item !== 'string' || item.length < 1 || item.length > 256 || /[\u0000-\u001f\u007f]/u.test(item))) {
    fail(SAFETY_ERROR_CODES.INVALID_OPTIONS, `${name} must be a list of short strings`);
  }
  if (!allowWildcard && value.some((item) => item === '*')) fail(SAFETY_ERROR_CODES.INVALID_OPTIONS, `${name} cannot contain wildcard`);
  return [...new Set(value.map((item) => item.toLowerCase()))];
};

const normalizeRelativePath = (value, { allowEmpty = false } = {}) => {
  if (allowEmpty && ['', '.', './', '.\\'].includes(value)) return '';
  if (typeof value !== 'string' || value.length < 1 || value.length > 512 || value.includes('\0') || isAbsolute(value)) {
    fail(value === '' ? SAFETY_ERROR_CODES.PATH_REQUIRED : SAFETY_ERROR_CODES.PATH_INVALID);
  }
  const normalized = value.replace(/[\\/]+/g, sep);
  const parts = normalized.split(sep).filter(Boolean);
  if (!parts.length || parts.some((part) => part === '.' || part === '..' || part.includes(':'))) fail(SAFETY_ERROR_CODES.PATH_INVALID);
  return parts.join(sep);
};

const NODE_BARE_NAMES = new Set(['node', 'node.exe']);

const pathsEqual = (left, right) => {
  try {
    const normalize = (value) => {
      const resolved = resolve(value);
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    return normalize(left) === normalize(right);
  } catch {
    return false;
  }
};

// The running runtime, even when its filename is not `node`/`node.exe`.
const isProcessExecPath = (command) => {
  if (typeof command !== 'string' || !command || command === 'node' || command.toLowerCase() === 'node.exe') return false;
  if (command === process.execPath) return true;
  if (!isAbsolute(command)) return false;
  return pathsEqual(command, process.execPath);
};

const commandBase = (command) => {
  const base = basename(command).toLowerCase();
  // Absolute execPath is the node binary for allowlist purposes. Keep an
  // existing `node`/`node.exe` basename so current command matching is unchanged.
  if (isProcessExecPath(command) && !NODE_BARE_NAMES.has(base)) return 'node';
  return base;
};

const commandMatches = (set, name) => {
  if (set.has(name)) return true;
  if ((name === process.execPath.toLowerCase() || isProcessExecPath(name)) && (set.has('node') || set.has('node.exe'))) return true;
  const stem = name.replace(/\.(?:exe|cmd)$/i, '');
  return set.has(stem) || set.has(`${stem}.exe`) || set.has(`${stem}.cmd`);
};

// Bare `node` follows PATH and can be an older binary than this process.
// Spawn process.execPath with an args array and shell:false; shell:true
// splits paths that contain spaces (typical on Windows).
export const nodeSpawnCommand = (command) => {
  if (typeof command !== 'string' || !command) return command;
  const base = basename(command).toLowerCase();
  const bare = !command.includes('/') && !command.includes('\\');
  if ((bare && NODE_BARE_NAMES.has(base)) || isProcessExecPath(command)) return process.execPath;
  return command;
};

const parseCommand = (request) => {
  if (!isObject(request)) fail(SAFETY_ERROR_CODES.COMMAND_REQUIRED);
  let command = request.command;
  let args = request.args;
  if (typeof command !== 'string' || !command.trim() || command.length > 4096) fail(SAFETY_ERROR_CODES.COMMAND_REQUIRED);
  // Accept a small quoted command-line grammar, but execute with shell:false.
  if (args === undefined) {
    const tokens = command.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s]+/g) ?? [];
    if (!tokens.length) fail(SAFETY_ERROR_CODES.COMMAND_REQUIRED);
    const unquote = (token) => (token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))
      ? token.slice(1, -1) : token;
    command = unquote(tokens.shift());
    args = tokens.map(unquote);
  }
  if (typeof command !== 'string' || !command || command.includes('\0') || /[\u0000-\u001f\u007f]/u.test(command)) fail(SAFETY_ERROR_CODES.COMMAND_INVALID);
  if (!Array.isArray(args) || args.length > 128 || args.some((arg) => typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0'))) {
    fail(SAFETY_ERROR_CODES.COMMAND_INVALID);
  }
  return { command, args: [...args], commandName: commandBase(command) };
};

const sanitizeOutput = (value) => {
  let output = String(value ?? '');
  for (const pattern of SECRET_OUTPUT) {
    output = output.replace(pattern, (_match, prefix, secret) => `${prefix}[REDACTED]`);
  }
  return output;
};

const SUMMARY_LINE_PATTERN = /^\s*(?:(?:#|ℹ|info)\s+(?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+\d+\s*$|DDA_TEST_RESULT\s+\{|DDA_BUILD_ARTIFACT\s+\{|test result:\s|Tests:\s*\d|Test Files\s+\d|✖\s+failing tests:\s*$)/iu;

const extractPreservedSummaryBlock = (middleText, maxChars = 1024, maxLines = 16) => {
  if (!middleText || maxChars < 64) return '';
  const picked = [];
  let used = 0;
  for (const rawLine of middleText.split(/\r?\n/u)) {
    const line = rawLine.trimEnd();
    if (!line || !SUMMARY_LINE_PATTERN.test(line)) continue;
    const clipped = line.length > 240 ? line.slice(0, 240) : line;
    const cost = clipped.length + 1;
    if (picked.length >= maxLines || used + cost > maxChars) break;
    picked.push(clipped);
    used += cost;
  }
  return picked.join('\n');
};

const clipUtf8End = (text, maxBytes) => {
  if (maxBytes <= 0 || !text) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  let cut = lo;
  if (cut > 0 && /[\uD800-\uDBFF]/u.test(text[cut - 1])) cut -= 1;
  return text.slice(0, cut);
};

const clipUtf8Start = (text, maxBytes) => {
  if (maxBytes <= 0 || !text) return '';
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Buffer.byteLength(text.slice(mid), 'utf8') <= maxBytes) hi = mid;
    else lo = mid + 1;
  }
  let cut = hi;
  if (cut < text.length && /[\uDC00-\uDFFF]/u.test(text[cut])) cut += 1;
  return text.slice(cut);
};

/**
 * Bounded O(1)-memory stream accumulator that preserves the head (~20%),
 * rolling tail (~80%), and up to 32 test/build summary lines even when a
 * process emits megabytes of output.
 */
export const createHeadTailBuffer = (limitBytes) => {
  const limit = Math.max(256, Math.trunc(limitBytes));
  const headLimit = Math.floor(limit * 0.2);
  const tailLimit = Math.max(128, limit - headLimit);
  let raw = Buffer.alloc(0);
  let head = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  let totalBytes = 0;
  let overflowed = false;
  let lineCarry = '';
  const summaryLines = [];
  const MAX_SUMMARY_LINES = 32;

  const scanSummaryLines = (buf) => {
    const text = lineCarry + buf.toString('utf8');
    const lines = text.split(/\r?\n/u);
    lineCarry = lines.pop() ?? '';
    if (lineCarry.length > 512) lineCarry = lineCarry.slice(-512);
    for (const rawLine of lines) {
      const line = rawLine.trimEnd();
      if (!line || !SUMMARY_LINE_PATTERN.test(line)) continue;
      if (summaryLines.length >= MAX_SUMMARY_LINES) summaryLines.shift();
      summaryLines.push(line.length > 240 ? line.slice(0, 240) : line);
    }
  };

  return {
    append(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.byteLength === 0) return;
      totalBytes += buf.byteLength;
      if (!overflowed) {
        if (raw.byteLength + buf.byteLength <= limit) {
          raw = Buffer.concat([raw, buf]);
          return;
        }
        const combined = Buffer.concat([raw, buf]);
        overflowed = true;
        head = Buffer.from(combined.subarray(0, headLimit));
        tail = Buffer.from(combined.subarray(Math.max(headLimit, combined.byteLength - tailLimit)));
        scanSummaryLines(combined.subarray(headLimit));
        raw = Buffer.alloc(0);
        return;
      }
      scanSummaryLines(buf);
      if (buf.byteLength >= tailLimit) {
        tail = Buffer.from(buf.subarray(buf.byteLength - tailLimit));
      } else {
        const merged = Buffer.concat([tail, buf]);
        tail = merged.byteLength > tailLimit
          ? Buffer.from(merged.subarray(merged.byteLength - tailLimit))
          : merged;
      }
    },
    get truncated() {
      return overflowed;
    },
    get totalBytes() {
      return totalBytes;
    },
    toString() {
      if (!overflowed) return raw.toString('utf8');
      if (lineCarry && SUMMARY_LINE_PATTERN.test(lineCarry.trimEnd())) {
        const line = lineCarry.trimEnd();
        if (summaryLines.length >= MAX_SUMMARY_LINES) summaryLines.shift();
        summaryLines.push(line.length > 240 ? line.slice(0, 240) : line);
        lineCarry = '';
      }
      const headText = head.toString('utf8');
      const tailText = tail.toString('utf8');
      const omitted = Math.max(0, totalBytes - head.byteLength - tail.byteLength);
      const uniqueSummary = summaryLines.filter((line) => !headText.includes(line) && !tailText.includes(line));
      const marker = uniqueSummary.length
        ? `\n...[truncated ${omitted} bytes; preserved summary lines]...\n${uniqueSummary.join('\n')}\n...[end preserved summary]...\n`
        : `\n...[truncated ${omitted} bytes]...\n`;
      return `${headText}${marker}${tailText}`;
    }
  };
};

export const boundOutput = (
  value,
  { maxOutputBytes = MAX_BOUNDED_OUTPUT, maxOutputChars = MAX_BOUNDED_OUTPUT, strategy = 'head' } = {}
) => {
  const sanitized = sanitizeOutput(value);
  const totalBytes = Buffer.byteLength(sanitized, 'utf8');
  if (totalBytes <= maxOutputBytes && sanitized.length <= maxOutputChars) {
    return { text: sanitized, truncated: false };
  }
  if (strategy === 'head-tail' && maxOutputChars >= 120 && maxOutputBytes >= 120) {
    const headChars = Math.max(24, Math.floor(maxOutputChars * 0.2));
    const provisionalHead = sanitized.slice(0, headChars);
    const provisionalTail = sanitized.slice(-Math.max(48, maxOutputChars - headChars));
    const middleStart = provisionalHead.length;
    const middleEnd = Math.max(middleStart, sanitized.length - provisionalTail.length);
    const middleText = sanitized.slice(middleStart, middleEnd);
    const summaryBlock = extractPreservedSummaryBlock(
      middleText,
      Math.min(1024, Math.floor(maxOutputChars * 0.25))
    );
    const omittedChars = Math.max(0, middleEnd - middleStart);
    const marker = summaryBlock
      ? `\n...[truncated ${omittedChars} chars; preserved summary]...\n${summaryBlock}\n...[end summary]...\n`
      : `\n...[truncated ${omittedChars} chars]...\n`;
    const charBudget = Math.max(0, maxOutputChars - marker.length);
    const byteBudget = Math.max(0, maxOutputBytes - Buffer.byteLength(marker, 'utf8'));
    if (charBudget >= 40 && byteBudget >= 40) {
      const hChars = Math.floor(charBudget * 0.2);
      const tChars = charBudget - hChars;
      const hBytes = Math.floor(byteBudget * 0.2);
      const tBytes = byteBudget - hBytes;
      const headPart = clipUtf8End(sanitized.slice(0, hChars), hBytes);
      const tailPart = clipUtf8Start(sanitized.slice(sanitized.length - tChars), tBytes);
      return { text: `${headPart}${marker}${tailPart}`, truncated: true };
    }
  }
  const byChars = sanitized.slice(0, maxOutputChars);
  const text = clipUtf8End(byChars, maxOutputBytes);
  return { text, truncated: true };
};

const isPrivateIpv4 = (ipv4) => {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(ipv4)) return null;
  const octets = ipv4.split('.').map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return null;
  const [first, second, third] = octets;
  return first === 0 || first === 10 || first === 127
    || (first === 100 && second >= 64 && second <= 127)
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 0 && (third === 0 || third === 2))
    || (first === 192 && second === 168)
    || (first === 198 && (second === 18 || second === 19))
    || first >= 224;
};

const parseIpv6Groups = (address) => {
  if (!address.includes(':')) return null;
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side, allowIpv4Tail) => {
    if (!side) return [];
    const tokens = side.split(':');
    const groups = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (!token) return null;
      if (token.includes('.')) {
        if (!allowIpv4Tail || index !== tokens.length - 1) return null;
        if (!/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(token)) return null;
        const octets = token.split('.').map(Number);
        if (octets.some((n) => n < 0 || n > 255)) return null;
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/u.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };
  const left = parseSide(halves[0], halves.length === 1);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(halves[1], true);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
};

export const isPrivateNetworkAddress = (value) => {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return false;
  const unbracketed = raw.startsWith('[') && raw.endsWith(']') ? raw.slice(1, -1) : raw;
  const zoneIndex = unbracketed.indexOf('%');
  const address = zoneIndex === -1 ? unbracketed : unbracketed.slice(0, zoneIndex);
  if (!address) return false;
  const ipv4Result = isPrivateIpv4(address);
  if (ipv4Result !== null) return ipv4Result;
  const groups = parseIpv6Groups(address);
  if (!groups) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const allZeroPrefix6 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  // Unspecified (::) or loopback (::1)
  if (allZeroPrefix6 && g6 === 0 && (g7 === 0 || g7 === 1)) return true;
  // ULA (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xffc0) === 0xfe80) return true;
  if ((g0 & 0xff00) === 0xff00) return true;
  // IPv4-mapped (::ffff:a.b.c.d / ::ffff:g6:g7) or IPv4-compatible (::a.b.c.d)
  const isIpv4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
  const isIpv4Compatible = allZeroPrefix6 && (g6 !== 0 || g7 > 1);
  if (isIpv4Mapped || isIpv4Compatible) {
    const embedded = `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
    return isPrivateIpv4(embedded) === true;
  }
  return false;
};

const NETWORK_HOSTNAME = /^[a-z0-9._-]+$/u;
const NETWORK_IPV6_LITERAL = /^[0-9a-f:.]+$/u;
const NETWORK_METHODS = Object.freeze(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const NETWORK_FORBIDDEN_HEADERS = /^(?:host|content-length|connection|authorization|cookie|proxy-authorization|transfer-encoding|upgrade)$/iu;

const containsSecret = (value) => SECRET_OUTPUT.some((pattern) => {
  pattern.lastIndex = 0;
  return pattern.test(value);
});

const failNetwork = (code, message = '') => fail(code, message);

const normalizeNetworkHost = (value) => {
  if (typeof value !== 'string' || value.length < 1 || value.length > 253 || value.includes('\0') || /[\s/\\@?#]/u.test(value)) {
    failNetwork(SAFETY_ERROR_CODES.NETWORK_REQUIRED, 'host');
  }
  const host = value.toLowerCase();
  if (!NETWORK_HOSTNAME.test(host) && !NETWORK_IPV6_LITERAL.test(host)) {
    failNetwork(SAFETY_ERROR_CODES.NETWORK_INVALID, 'host');
  }
  return host;
};

const normalizeNetworkPort = (value, scheme) => {
  if (value === undefined) return scheme === 'http' ? 80 : 443;
  if (!Number.isInteger(value) || value < 1 || value > 65535) failNetwork(SAFETY_ERROR_CODES.NETWORK_INVALID, 'port');
  return value;
};

const normalizeNetworkScheme = (value) => {
  if (value === undefined) return 'https';
  if (value !== 'https' && value !== 'http') failNetwork(SAFETY_ERROR_CODES.NETWORK_INVALID, 'scheme');
  return value;
};

const normalizeNetworkMethod = (value) => {
  if (value === undefined) return 'GET';
  if (typeof value !== 'string' || !NETWORK_METHODS.includes(value.toUpperCase())) {
    failNetwork(SAFETY_ERROR_CODES.NETWORK_INVALID, 'method');
  }
  return value.toUpperCase();
};

const normalizeNetworkPath = (value) => {
  if (value === undefined || value === '') return '/';
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 2048
    || /[\s\u0000-\u001f\u007f]/u.test(value)) failNetwork(SAFETY_ERROR_CODES.NETWORK_INVALID, 'path');
  return value;
};

const normalizeTargetMethods = (methods, fallback) => (
  methods === undefined
    ? [...fallback]
    : (Array.isArray(methods) && methods.length && methods.length <= NETWORK_METHODS.length
      ? [...new Set(methods.map(normalizeNetworkMethod))]
      : failNetwork(SAFETY_ERROR_CODES.INVALID_OPTIONS, 'networkTargets.methods'))
);

const normalizeNetworkTargets = (value) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 32) failNetwork(SAFETY_ERROR_CODES.INVALID_OPTIONS, 'networkTargets');
  return value.map((target) => {
    if (!isObject(target)) failNetwork(SAFETY_ERROR_CODES.INVALID_OPTIONS, 'networkTargets');
    // "*" is public internet. The model chooses the URL. Private addresses are
    // rejected in parseNetworkRequest before this list is consulted.
    if (typeof target.host === 'string' && target.host.trim() === '*') {
      const scheme = target.scheme === undefined ? undefined : normalizeNetworkScheme(target.scheme);
      const port = target.port === undefined ? undefined : normalizeNetworkPort(target.port, scheme ?? 'https');
      return {
        host: '*',
        methods: normalizeTargetMethods(target.methods, NETWORK_METHODS),
        ...(port !== undefined ? { port } : {}),
        ...(scheme !== undefined ? { scheme } : {})
      };
    }
    const host = normalizeNetworkHost(target.host);
    const scheme = normalizeNetworkScheme(target.scheme);
    const port = normalizeNetworkPort(target.port, scheme);
    const methods = normalizeTargetMethods(target.methods, ['GET', 'HEAD']);
    return { host, port, scheme, methods };
  });
};

const networkTargetAllows = (targets, request) => targets.some((target) => (target.host === '*' || target.host === request.host)
  && (target.port === undefined || target.port === request.port)
  && (target.scheme === undefined || target.scheme === request.scheme)
  && target.methods.includes(request.method));

const parseNetworkRequest = (request, { maxBodyBytes }) => {
  if (!isObject(request)) failNetwork(SAFETY_ERROR_CODES.NETWORK_REQUIRED);
  const host = normalizeNetworkHost(request.host);
  const scheme = normalizeNetworkScheme(request.scheme);
  const port = normalizeNetworkPort(request.port, scheme);
  const method = normalizeNetworkMethod(request.method);
  const path = normalizeNetworkPath(request.path);
  if (isPrivateNetworkAddress(host)) failNetwork(SAFETY_ERROR_CODES.NETWORK_TARGET_FORBIDDEN, host);
  const headers = request.headers === undefined ? undefined : (() => {
    if (!isObject(request.headers) || Object.keys(request.headers).length > 16) {
      failNetwork(SAFETY_ERROR_CODES.NETWORK_INVALID, 'headers');
    }
    return Object.fromEntries(Object.entries(request.headers).map(([key, value]) => {
      if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/iu.test(key) || NETWORK_FORBIDDEN_HEADERS.test(key)
        || typeof value !== 'string' || value.length > 4096 || /[\r\n\u0000-\u001f\u007f]/u.test(value)) {
        failNetwork(SAFETY_ERROR_CODES.NETWORK_INVALID, 'headers');
      }
      return [key, value];
    }));
  })();
  if (request.body === undefined) return { host, port, scheme, method, path, headers };
  if (typeof request.body !== 'string' || request.body.includes('\0')
    || Buffer.byteLength(request.body, 'utf8') > maxBodyBytes) {
    failNetwork(SAFETY_ERROR_CODES.NETWORK_BODY_TOO_LARGE);
  }
  if (containsSecret(request.body)) failNetwork(SAFETY_ERROR_CODES.NETWORK_SECRET_REJECTED);
  return { host, port, scheme, method, path, headers, body: request.body };
};

const normalizeBindingPath = (value) => String(value ?? '')
  .trim()
  .replaceAll('\\', '/')
  .replace(/^\.\//u, '');

const normalizeBindingCwd = (value) => normalizeBindingPath(value).replace(/\/+$/u, '');

const buildLeaseActionBinding = (capability, request) => {
  if (!isObject(request)) return undefined;
  if (capability === CAPABILITIES.SHELL || capability === CAPABILITIES.TEST) {
    try {
      const parsed = parseCommand(request);
      return Object.freeze({
        capability,
        commandName: parsed.commandName,
        args: Object.freeze([...parsed.args]),
        cwd: normalizeBindingCwd(request.cwd)
      });
    } catch {
      return undefined;
    }
  }
  if (capability === CAPABILITIES.NETWORK) {
    if (typeof request.host !== 'string' || !request.host.trim()) return undefined;
    const scheme = request.scheme === undefined ? 'https' : String(request.scheme).trim().toLowerCase();
    const port = Number.isInteger(request.port) ? request.port : (scheme === 'http' ? 80 : 443);
    const method = request.method === undefined ? 'GET' : String(request.method).trim().toUpperCase();
    const path = request.path === undefined || request.path === '' ? '/' : String(request.path);
    const bodyDigest = typeof request.body === 'string' ? digest(request.body) : null;
    return Object.freeze({
      capability,
      host: request.host.trim().toLowerCase(),
      port,
      scheme,
      method,
      path,
      bodyDigest
    });
  }
  if (capability === CAPABILITIES.WRITE_FILE) {
    if (typeof request.path !== 'string' || !request.path.trim()) return undefined;
    return Object.freeze({
      capability,
      path: normalizeBindingPath(request.path),
      ...(typeof request.content === 'string' ? { contentDigest: digest(request.content) } : {})
    });
  }
  return undefined;
};

const leaseActionBindingMatches = (binding, request) => {
  if (!binding) return true;
  if (!isObject(request)) return false;
  if (binding.capability === CAPABILITIES.SHELL || binding.capability === CAPABILITIES.TEST) {
    let parsed;
    try { parsed = parseCommand(request); } catch { return false; }
    if (parsed.commandName !== binding.commandName) return false;
    if (parsed.args.length !== binding.args.length) return false;
    for (let i = 0; i < binding.args.length; i += 1) {
      if (parsed.args[i] !== binding.args[i]) return false;
    }
    return normalizeBindingCwd(request.cwd) === binding.cwd;
  }
  if (binding.capability === CAPABILITIES.NETWORK) {
    const scheme = request.scheme === undefined ? 'https' : String(request.scheme).trim().toLowerCase();
    const port = Number.isInteger(request.port) ? request.port : (scheme === 'http' ? 80 : 443);
    const method = request.method === undefined ? 'GET' : String(request.method).trim().toUpperCase();
    const path = request.path === undefined || request.path === '' ? '/' : String(request.path);
    const host = typeof request.host === 'string' ? request.host.trim().toLowerCase() : '';
    const bodyDigest = typeof request.body === 'string' ? digest(request.body) : null;
    return host === binding.host
      && port === binding.port
      && scheme === binding.scheme
      && method === binding.method
      && path === binding.path
      && bodyDigest === binding.bodyDigest;
  }
  if (binding.capability === CAPABILITIES.WRITE_FILE) {
    if (normalizeBindingPath(request.path) !== binding.path) return false;
    if (binding.contentDigest !== undefined) {
      if (typeof request.content !== 'string') return false;
      if (digest(request.content) !== binding.contentDigest) return false;
    }
    return true;
  }
  return true;
};

export class PolicyLease {
  #id;
  #capabilities;
  #commands;
  #expiresAt;
  #releaseChannel;
  #used = false;
  #revoked = false;
  #revokeCode = undefined;
  #networkTargets = [];
  #runId;
  #leaseRecordId;
  #operationId;
  #requestDigest;
  #epochTuple;
  #actionBinding;
  #actionCap;
  #controlKernel;
  #signal;

  constructor({
    capabilities, commands, networkTargets, expiresAt, monitorId, releaseChannel,
    runId, leaseRecordId, operationId, requestDigest, epochTuple, actionBinding,
    actionCap, controlKernel, signal, [LEASE_FACTORY]: factory
  } = {}) {
    if (factory !== LEASE_FACTORY) fail(SAFETY_ERROR_CODES.LEASE_INVALID);
    this.#id = `lease-${randomUUID()}`;
    this.#capabilities = new Set(capabilities);
    this.#commands = new Set(commands);
    this.#networkTargets = normalizeNetworkTargets(networkTargets);
    this.#expiresAt = expiresAt;
    this.#monitorId = monitorId;
    this.#releaseChannel = typeof releaseChannel === 'string' && releaseChannel.trim()
      ? releaseChannel.trim().slice(0, 80)
      : DEFAULT_RELEASE_CHANNEL;
    this.#runId = typeof runId === 'string' && runId.trim() ? runId.trim().slice(0, 200) : undefined;
    this.#leaseRecordId = typeof leaseRecordId === 'string' && leaseRecordId.trim() ? leaseRecordId.trim().slice(0, 200) : undefined;
    this.#operationId = typeof operationId === 'string' && operationId.trim() ? operationId.trim().slice(0, 200) : undefined;
    this.#requestDigest = typeof requestDigest === 'string' && requestDigest.trim() ? requestDigest.trim().slice(0, 128) : undefined;
    this.#epochTuple = epochTuple && typeof epochTuple === 'object' ? Object.freeze({ ...epochTuple }) : undefined;
    this.#actionBinding = actionBinding;
    this.#actionCap = actionCap;
    this.#controlKernel = controlKernel;
    this.#signal = signal;
  }

  #monitorId;

  get id() { return this.#id; }
  get expiresAt() { return this.#expiresAt; }
  get consumed() { return this.#used; }
  get revoked() { return this.#revoked; }
  get capabilities() { return [...this.#capabilities]; }
  get commands() { return [...this.#commands]; }
  get networkTargets() { return clone(this.#networkTargets); }
  get releaseChannel() { return this.#releaseChannel; }
  get runId() { return this.#runId; }
  get leaseRecordId() { return this.#leaseRecordId; }
  get operationId() { return this.#operationId; }
  get requestDigest() { return this.#requestDigest; }
  get epochTuple() { return this.#epochTuple; }

  bindLeaseRecordId(recordId) {
    if (!this.#leaseRecordId && typeof recordId === 'string' && recordId.trim()) {
      this.#leaseRecordId = recordId.trim().slice(0, 200);
    }
  }

  allows(capability, commandName = undefined) {
    if (!this.#capabilities.has(capability)) return false;
    if (commandName === undefined) return true;
    return this.#commands.size === 0 || this.#commands.has('*') || commandMatches(this.#commands, commandName.toLowerCase());
  }

  allowsNetworkTarget(request) {
    return networkTargetAllows(this.#networkTargets, request);
  }

  /**
   * Synchronous last-microsecond gate invoked immediately before an OS effect
   * (`spawn`, `writeFile`/`rename`, or `fetch`).
   */
  assertLiveBeforeEffect({ signal } = {}) {
    if (this.#revoked) fail(this.#revokeCode ?? SAFETY_ERROR_CODES.STALE_EPOCH);
    if (signal?.aborted || this.#signal?.aborted) {
      this.#revoked = true;
      this.#revokeCode = SAFETY_ERROR_CODES.LEASE_ABORTED;
      if (this.#controlKernel && this.#actionCap) {
        this.#controlKernel.revokeActionCap?.(this.#actionCap, SAFETY_ERROR_CODES.LEASE_ABORTED);
      }
      fail(SAFETY_ERROR_CODES.LEASE_ABORTED);
    }
    if (this.#controlKernel && this.#actionCap) {
      try {
        this.#controlKernel.assertCapStillLive(this.#actionCap, { aborted: false });
      } catch (error) {
        const code = typeof error?.code === 'string' && error.code ? error.code : SAFETY_ERROR_CODES.STALE_EPOCH;
        this.#revoked = true;
        this.#revokeCode = code;
        fail(code);
      }
    }
    return true;
  }

  [LEASE_OWNER](monitorId) {
    return this.#monitorId === monitorId;
  }

  [LEASE_CLAIM](capability, commandName = undefined, claimContext = {}) {
    if (this.#revoked) fail(this.#revokeCode ?? SAFETY_ERROR_CODES.LEASE_USED);
    if (this.#used) fail(SAFETY_ERROR_CODES.LEASE_USED);
    if (Date.now() >= this.#expiresAt) fail(SAFETY_ERROR_CODES.LEASE_EXPIRED);
    const aborted = Boolean(claimContext?.signal?.aborted || this.#signal?.aborted);
    if (aborted) {
      this.#revoked = true;
      this.#revokeCode = SAFETY_ERROR_CODES.LEASE_ABORTED;
      if (this.#controlKernel && this.#actionCap) {
        this.#controlKernel.revokeActionCap?.(this.#actionCap, SAFETY_ERROR_CODES.LEASE_ABORTED);
      }
      fail(SAFETY_ERROR_CODES.LEASE_ABORTED);
    }
    if (!this.allows(capability, commandName)) fail(SAFETY_ERROR_CODES.CAPABILITY_DENIED);
    if (this.#requestDigest && claimContext?.requestDigest && this.#requestDigest !== claimContext.requestDigest) {
      this.#revoked = true;
      this.#revokeCode = SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH;
      if (this.#controlKernel && this.#actionCap) {
        this.#controlKernel.revokeActionCap?.(this.#actionCap, SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH);
      }
      fail(SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH);
    }
    if (this.#actionBinding && isObject(claimContext?.request) && !leaseActionBindingMatches(this.#actionBinding, claimContext.request)) {
      this.#revoked = true;
      this.#revokeCode = SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH;
      if (this.#controlKernel && this.#actionCap) {
        this.#controlKernel.revokeActionCap?.(this.#actionCap, SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH);
      }
      fail(SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH);
    }
    if (this.#controlKernel && this.#actionCap) {
      try {
        this.#controlKernel.redeemActionCap(this.#actionCap, {
          requestDigest: claimContext?.requestDigest ?? this.#requestDigest,
          aborted
        });
      } catch (error) {
        const code = typeof error?.code === 'string' && error.code ? error.code : SAFETY_ERROR_CODES.STALE_EPOCH;
        this.#revoked = true;
        this.#revokeCode = code;
        fail(code);
      }
    }
    this.#used = true;
    return {
      id: this.#id,
      expiresAt: this.#expiresAt,
      releaseChannel: this.#releaseChannel,
      ...(this.#runId ? { runId: this.#runId } : {}),
      ...(this.#leaseRecordId ? { leaseRecordId: this.#leaseRecordId } : {}),
      ...(this.#operationId ? { operationId: this.#operationId } : {}),
      ...(this.#requestDigest ? { requestDigest: this.#requestDigest } : {}),
      ...(this.#epochTuple ? { epochTuple: this.#epochTuple } : {})
    };
  }

  toJSON() {
    return {
      id: this.#id,
      expiresAt: this.#expiresAt,
      consumed: this.#used,
      capabilities: this.capabilities,
      ...(this.#runId ? { runId: this.#runId } : {}),
      ...(this.#operationId ? { operationId: this.#operationId } : {}),
      ...(this.#requestDigest ? { requestDigest: this.#requestDigest } : {}),
      ...(this.#epochTuple ? { epochTuple: this.#epochTuple } : {})
    };
  }
}

export class RuntimeSafetyMonitor {
  #id = `monitor-${randomUUID()}`;
  #mode;
  #workspaceRoot;
  #getAccessMode;
  #protectedPaths;
  #allowedCommands;
  #maxFileBytes;
  #maxOutputBytes;
  #maxOutputChars;
  #maxLeaseMs;
  #releaseChannel;
  #networkTargets;

  constructor(options = {}) {
    if (!isObject(options)) fail(SAFETY_ERROR_CODES.INVALID_OPTIONS);
    this.#mode = options.mode === undefined ? EXECUTION_MODES.CONTROLLED : options.mode;
    if (!Object.values(EXECUTION_MODES).includes(this.#mode)) fail(SAFETY_ERROR_CODES.INVALID_OPTIONS, 'mode');
    this.#workspaceRoot = options.workspaceRoot ? resolve(String(options.workspaceRoot)) : undefined;
    this.#getAccessMode = typeof options.getAccessMode === 'function' ? options.getAccessMode : undefined;
    this.#protectedPaths = Array.isArray(options.protectedPaths)
      ? options.protectedPaths.filter((value) => typeof value === 'string' && value.trim())
      : [];
    this.#releaseChannel = typeof options.releaseChannel === 'string' && options.releaseChannel.trim()
      ? options.releaseChannel.trim().slice(0, 80)
      : DEFAULT_RELEASE_CHANNEL;
    const allowlist = options.commandAllowlist ?? options.allowedCommands ?? DEFAULT_COMMANDS;
    if (Array.isArray(allowlist)) {
      const commands = normalizeStringList(allowlist, 'commandAllowlist');
      this.#allowedCommands = { shell: new Set(commands), test: new Set(commands) };
    } else if (isObject(allowlist)) {
      this.#allowedCommands = {
        shell: new Set(normalizeStringList(allowlist.shell ?? allowlist['shell.execute'], 'shell commands')),
        test: new Set(normalizeStringList(allowlist.test ?? allowlist['test.execute'], 'test commands'))
      };
    } else {
      fail(SAFETY_ERROR_CODES.INVALID_OPTIONS, 'commandAllowlist');
    }
    this.#networkTargets = normalizeNetworkTargets(options.networkTargets);
    this.#maxFileBytes = Number.isInteger(options.maxFileBytes) ? options.maxFileBytes : 1024 * 1024;
    this.#maxOutputBytes = Number.isInteger(options.maxOutputBytes) ? options.maxOutputBytes : MAX_BOUNDED_OUTPUT;
    this.#maxOutputChars = Number.isInteger(options.maxOutputChars) ? options.maxOutputChars : MAX_BOUNDED_OUTPUT;
    this.#maxLeaseMs = Number.isInteger(options.maxLeaseMs) ? options.maxLeaseMs
      : Math.max(5 * 60 * 1000, MAX_PROCESS_TIMEOUT_MS + PROCESS_LEASE_MARGIN_MS);
    if (this.#maxFileBytes < 1 || this.#maxOutputBytes < 1 || this.#maxOutputChars < 1 || this.#maxLeaseMs < 1) fail(SAFETY_ERROR_CODES.INVALID_OPTIONS, 'limits');
  }

  get mode() { return this.#mode; }
  get workspaceRoot() { return this.#workspaceRoot; }

  async resolveAccessMode() {
    try {
      return (await this.#getAccessMode?.()) === 'FULL_ACCESS' ? 'FULL_ACCESS' : 'REQUIRE_APPROVAL';
    } catch {
      return 'REQUIRE_APPROVAL';
    }
  }

  bindWorkspace(rootPath) {
    if (this.#workspaceRoot || !isAbsolute(rootPath)) throw new Error('WORKSPACE_BINDING_INVALID');
    this.#workspaceRoot = resolve(rootPath);
  }
  get policyVersion() { return SAFETY_POLICY_VERSION; }
  get releaseChannel() { return this.#releaseChannel; }
  get maxLeaseMs() { return this.#maxLeaseMs; }
  get limits() { return Object.freeze({ maxFileBytes: this.#maxFileBytes, maxOutputBytes: this.#maxOutputBytes, maxOutputChars: this.#maxOutputChars }); }
  get networkTargets() { return clone(this.#networkTargets); }

  issueLease(options = {}) {
    if (!isObject(options)) fail(SAFETY_ERROR_CODES.INVALID_OPTIONS);
    const capabilities = normalizeStringList(options.capabilities ?? options.actions, 'capabilities').map(normalizeCapability);
    if (!capabilities.length || capabilities.some((capability) => !Object.values(CAPABILITIES).includes(capability))) fail(SAFETY_ERROR_CODES.INVALID_OPTIONS, 'capabilities');
    const commands = normalizeStringList(options.commands ?? options.commandAllowlist, 'commands', { allowWildcard: true });
    const networkTargets = normalizeNetworkTargets(options.networkTargets);
    const ttl = options.ttlMs ?? options.expiresInMs ?? 60 * 1000;
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > this.#maxLeaseMs) fail(SAFETY_ERROR_CODES.INVALID_OPTIONS, 'ttlMs');
    const expiresAt = Date.now() + ttl;
    const actionBinding = options.bindRequest ? buildLeaseActionBinding(capabilities[0], options.bindRequest) : undefined;
    return new PolicyLease({
      capabilities,
      commands,
      networkTargets,
      expiresAt,
      monitorId: this.#id,
      releaseChannel: this.#releaseChannel,
      runId: options.runId,
      leaseRecordId: options.leaseRecordId,
      operationId: options.operationId,
      requestDigest: options.requestDigest,
      epochTuple: options.epochTuple,
      actionBinding,
      actionCap: options.actionCap,
      controlKernel: options.controlKernel,
      signal: options.signal,
      [LEASE_FACTORY]: LEASE_FACTORY
    });
  }

  async canonicalPath(value, { allowEmpty = false, forWrite = false } = {}) {
    if (!this.#workspaceRoot) fail(SAFETY_ERROR_CODES.WORKSPACE_REQUIRED);
    const accessMode = await (async () => {
      try { return await this.#getAccessMode?.(); } catch { return undefined; }
    })();
    if (accessMode === 'FULL_ACCESS') {
      try {
        return await resolveAuthorizedPath(value, {
          workspaceRoot: this.#workspaceRoot,
          getAccessMode: this.#getAccessMode,
          protectedPaths: this.#protectedPaths,
          forWrite,
          allowEmpty
        });
      } catch (error) {
        if (error?.code && typeof error.code === 'string') fail(error.code);
        throw error;
      }
    }
    const root = await mappedRealpath(this.#workspaceRoot).catch(() => { throw new SafetyError(SAFETY_ERROR_CODES.WORKSPACE_NOT_FOUND); });
    const rootMetadata = await stat(root).catch(() => null);
    if (!rootMetadata?.isDirectory()) fail(SAFETY_ERROR_CODES.WORKSPACE_NOT_FOUND);
    const normalized = normalizeRelativePath(value, { allowEmpty });
    const candidate = resolve(root, normalized || '.');
    if (!inside(root, candidate)) fail(SAFETY_ERROR_CODES.WORKSPACE_PATH_FORBIDDEN);
    const relativeCandidate = contractPath(relative(root, candidate));
    rejectGitMetadata(relativeCandidate);
    if (SENSITIVE_PATH.test(relativeCandidate)) fail(SAFETY_ERROR_CODES.WORKSPACE_SENSITIVE_PATH);
    await rejectLinkChain(candidate, root);
    const existing = await mappedRealpath(candidate).catch(() => null);
    if (existing) {
      if (!inside(root, existing)) fail(SAFETY_ERROR_CODES.WORKSPACE_PATH_FORBIDDEN);
      const metadata = await stat(existing).catch(() => null);
      if (!metadata) fail(SAFETY_ERROR_CODES.WORKSPACE_PATH_FORBIDDEN);
      const existingPath = contractPath(relative(root, existing));
      rejectGitMetadata(existingPath);
      if (SENSITIVE_PATH.test(existingPath)) fail(SAFETY_ERROR_CODES.WORKSPACE_SENSITIVE_PATH);
      return { root, path: existingPath, absolutePath: existing, exists: true, metadata };
    }
    if (!forWrite) fail(SAFETY_ERROR_CODES.WORKSPACE_PATH_FORBIDDEN);
    // A dangling link has no realpath, but writeFile would still follow it.
    // Reject links at the lexical target before allowing creation.
    const linkMetadata = await lstat(candidate).catch(() => null);
    if (linkMetadata?.isSymbolicLink()) fail(SAFETY_ERROR_CODES.WORKSPACE_LINK_FORBIDDEN);
    const parent = await mappedRealpath(dirname(candidate)).catch(() => null);
    if (!parent || !inside(root, parent)) fail(SAFETY_ERROR_CODES.WORKSPACE_PARENT_NOT_FOUND);
    return { root, path: relativeCandidate, absolutePath: candidate, exists: false, parent };
  }

  async authorize(action, request = {}, lease = undefined, options = {}) {
    const normalizedAction = normalizeAction(action);
    const claimContext = {
      request,
      requestDigest: options?.requestDigest,
      signal: options?.signal
    };
    // The sole execution mode grants no authority by itself. Every
    // state-changing or process-starting operation still needs a
    // one-shot lease so the caller can audit exactly what was approved.
    if (!(lease instanceof PolicyLease) || !lease[LEASE_OWNER](this.#id)) fail(SAFETY_ERROR_CODES.LEASE_REQUIRED);
    if (lease.releaseChannel !== this.#releaseChannel) fail(SAFETY_ERROR_CODES.RELEASE_CHANNEL_MISMATCH);
    if (normalizedAction === ACTIONS.WRITE_FILE) {
      const path = await this.canonicalPath(request.path, { forWrite: true });
      if (typeof request.content !== 'string') fail(SAFETY_ERROR_CODES.CONTENT_INVALID);
      if (Buffer.byteLength(request.content, 'utf8') > this.#maxFileBytes) fail(SAFETY_ERROR_CODES.CONTENT_TOO_LARGE);
      const claim = lease[LEASE_CLAIM](CAPABILITIES.WRITE_FILE, undefined, claimContext);
      return { action: normalizedAction, capability: CAPABILITIES.WRITE_FILE, path, lease: claim };
    }
    if (normalizedAction === ACTIONS.NETWORK) {
      const target = parseNetworkRequest(request, { maxBodyBytes: this.#maxFileBytes });
      if (!networkTargetAllows(this.#networkTargets, target) || !lease.allowsNetworkTarget(target)) {
        fail(SAFETY_ERROR_CODES.NETWORK_NOT_ALLOWED);
      }
      const claim = lease[LEASE_CLAIM](CAPABILITIES.NETWORK, undefined, claimContext);
      return { action: normalizedAction, capability: CAPABILITIES.NETWORK, target, lease: claim };
    }
    const command = parseCommand(request);
    const allowed = commandMatches(this.#allowedCommands[normalizedAction], command.commandName);
    let claim;
    if (!allowed && !lease.allows(capabilityFor(normalizedAction), command.commandName)) {
      fail(SAFETY_ERROR_CODES.COMMAND_NOT_ALLOWED);
    }
    // A supplied lease always has one-shot semantics, including allowlisted
    // commands. A lease with an empty command list is an explicit wildcard.
    claim = lease[LEASE_CLAIM](capabilityFor(normalizedAction), command.commandName, claimContext);
    const cwd = request.cwd === undefined ? await this.canonicalPath('', { allowEmpty: true }) : await this.canonicalPath(request.cwd, { allowEmpty: true });
    return { action: normalizedAction, capability: capabilityFor(normalizedAction), command, cwd, lease: claim };
  }
}

export { commandBase, commandMatches, parseCommand, sanitizeOutput, digest };
