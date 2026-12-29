import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname as dirnamePath, isAbsolute, resolve as resolvePath, relative as relativePath, sep as pathSep } from 'node:path';
import { CAPABILITIES, EXECUTION_MODES, MAX_BOUNDED_OUTPUT, SAFETY_ERROR_CODES, SafetyError, boundOutput, commandMatches, parseCommand } from './runtime-safety-monitor.mjs';
import { currentAccessMode } from './filesystem-access.mjs';
import { FULL_ACCESS_PATH_GUIDANCE, BUILD_EXECUTION_GUIDANCE } from './access-mode-instructions.mjs';
import { BINARY_INSPECTION_GUIDANCE } from './binary-inspection-contract.mjs';
import { DEFAULT_PROCESS_TIMEOUT_MS, MAX_PROCESS_TIMEOUT_MS, LEGACY_PROCESS_TIMEOUT_MS, PROCESS_LEASE_MARGIN_MS } from './process-limits.mjs';
import {
  SEARCH_FALLBACK_ORDER,
  WEB_FETCH,
  normalizeWebLookupCacheKey,
  resolvePublicRedirectUrl,
  webLookupCircuitOpenOutcome,
  webLookupTools,
  webLookupRequest,
  webLookupResult
} from './web-lookup.mjs';
import { applyTextPatch, MAX_PATCH_TEXT, MAX_PATCH_FILE_BYTES, TextPatchError, textDigest, unifiedTextDiff } from './text-patch.mjs';
import { checkEditedFileSyntax } from './code-syntax-check.mjs';
import { RestrictedWindowsExecutor } from './restricted-windows-executor.mjs';
import { executionDigest } from './execution-state-store.mjs';
import { canonicalJson } from './model-tool-calls.mjs';
import { detectShellWrapperFlagMismatch } from './cli-error-diagnostics.mjs';
import { isPathAllowedByMandate } from './superagent-store.mjs';

export function assertSuperagentMandatePathAllowed(targetPath, workspaceRoot, env = process.env) {
  if (env?.DDA_SUPERAGENT_WORKER !== '1') return;
  const rawPaths = env?.DDA_SUPERAGENT_MANDATE_PATHS;
  if (!rawPaths) return;
  let allowedPaths;
  try {
    allowedPaths = JSON.parse(rawPaths);
  } catch {
    throw new SafetyError(SAFETY_ERROR_CODES.WORKSPACE_PATH_FORBIDDEN, 'MANDATE_SCOPE_EXCEEDED:Invalid mandate allowedPaths');
  }
  if (!Array.isArray(allowedPaths) || allowedPaths.length === 0) {
    throw new SafetyError(SAFETY_ERROR_CODES.WORKSPACE_PATH_FORBIDDEN, 'MANDATE_SCOPE_EXCEEDED:Empty mandate allowedPaths');
  }
  const rawTarget = String(targetPath ?? '').trim();
  if (!rawTarget) {
    throw new SafetyError(SAFETY_ERROR_CODES.PATH_REQUIRED, 'MANDATE_SCOPE_EXCEEDED:Target path required');
  }
  let rel = rawTarget;
  if (workspaceRoot && isAbsolute(rawTarget)) {
    rel = relativePath(resolvePath(workspaceRoot), resolvePath(rawTarget));
  }
  const normalizedRel = rel.replaceAll('\\', '/').replace(/^\.\//u, '');
  if (!isPathAllowedByMandate(normalizedRel, allowedPaths)) {
    throw new SafetyError(
      SAFETY_ERROR_CODES.WORKSPACE_PATH_FORBIDDEN,
      `MANDATE_SCOPE_EXCEEDED:Path "${normalizedRel}" is outside authorized mandate [${allowedPaths.join(', ')}]`
    );
  }
}

const MAX_COMMAND_LENGTH = 4096;
const MAX_ARGUMENTS = 128;
const MAX_ARGUMENT_LENGTH = 4096;
const MAX_PATH_LENGTH = 512;

const MAX_FILE_CHARS = 1024 * 1024;
const SELF_TERMINATION_GUIDANCE = ' If the user explicitly asks DDA to terminate itself, the only accepted form is taskkill /PID <current runtime PID or Windows desktop parent PID> with an optional /F. Any other taskkill target or flag is rejected.';

/** Keep only top-level keys declared in schema.properties (Fix 1a). */
export const pickDeclared = (value, schema) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const properties = schema?.properties;
  if (!properties || typeof properties !== 'object') return value;
  const picked = {};
  for (const key of Object.keys(properties)) {
    if (Object.prototype.hasOwnProperty.call(value, key)) picked[key] = value[key];
  }
  return picked;
};

/** Ensure serialized process output (including JSON escaping and envelope) fits ToolRegistry limits. */
export const fitProcessOutputToRegistryBudget = (output, { maxBytes = MAX_BOUNDED_OUTPUT, maxChars = MAX_BOUNDED_OUTPUT } = {}) => {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return output;
  const initial = JSON.stringify(output);
  if (Buffer.byteLength(initial, 'utf8') <= maxBytes && initial.length <= maxChars) return output;
  const rawStdout = typeof output.stdout === 'string' ? output.stdout : '';
  const rawStderr = typeof output.stderr === 'string' ? output.stderr : '';
  const envelopeBase = { ...output, stdout: '', stderr: '', truncated: true };
  const envelopeSerialized = JSON.stringify(envelopeBase);
  const envBytes = Buffer.byteLength(envelopeSerialized, 'utf8');
  const envChars = envelopeSerialized.length;
  if (envBytes >= maxBytes || envChars >= maxChars) {
    return envelopeBase;
  }
  const availBytes = Math.max(0, maxBytes - envBytes - Math.min(512, Math.floor((maxBytes - envBytes) / 4)));
  const availChars = Math.max(0, maxChars - envChars - Math.min(512, Math.floor((maxChars - envChars) / 4)));
  if (availBytes <= 0 || availChars <= 0) {
    return envelopeBase;
  }
  const stdoutBytes = Buffer.byteLength(rawStdout, 'utf8');
  const stderrBytes = Buffer.byteLength(rawStderr, 'utf8');
  const totalRawBytes = stdoutBytes + stderrBytes;
  const share = (len, budget) => {
    if (len === 0 || totalRawBytes === 0) return 0;
    const proportional = Math.floor((budget * len) / totalRawBytes);
    const minFloor = Math.min(128, budget);
    return Math.min(budget, Math.max(proportional, totalRawBytes === len ? budget : minFloor));
  };
  let outByteCap = share(stdoutBytes, availBytes);
  let errByteCap = rawStderr ? Math.max(0, availBytes - outByteCap) : 0;
  if (rawStderr && errByteCap === 0 && availBytes >= 2) {
    errByteCap = Math.min(128, Math.floor(availBytes / 2));
    outByteCap = availBytes - errByteCap;
  }
  let outCharCap = share(stdoutBytes, availChars);
  let errCharCap = rawStderr ? Math.max(0, availChars - outCharCap) : 0;
  if (rawStderr && errCharCap === 0 && availChars >= 2) {
    errCharCap = Math.min(128, Math.floor(availChars / 2));
    outCharCap = availChars - errCharCap;
  }
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const bOut = outByteCap > 0 && outCharCap > 0
      ? boundOutput(rawStdout, { maxOutputBytes: outByteCap, maxOutputChars: outCharCap, strategy: 'head-tail' })
      : { text: '' };
    const bErr = errByteCap > 0 && errCharCap > 0
      ? boundOutput(rawStderr, { maxOutputBytes: errByteCap, maxOutputChars: errCharCap, strategy: 'head-tail' })
      : { text: '' };
    const candidate = { ...output, stdout: bOut.text, stderr: bErr.text, truncated: true };
    const serialized = JSON.stringify(candidate);
    const actualBytes = Buffer.byteLength(serialized, 'utf8');
    const actualChars = serialized.length;
    if (actualBytes <= maxBytes && actualChars <= maxChars) return candidate;
    const ratio = Math.min(0.9, Math.min(maxBytes / actualBytes, maxChars / actualChars) * 0.95);
    outByteCap = Math.floor(outByteCap * ratio);
    errByteCap = Math.floor(errByteCap * ratio);
    outCharCap = Math.floor(outCharCap * ratio);
    errCharCap = Math.floor(errCharCap * ratio);
  }
  return envelopeBase;
};

const APPLIED_WRITES_LIMIT = 64;
const ledgerDigest = (value) => `sha256:${createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')}`;
const normalizeReplacements = (replacements) => (Array.isArray(replacements) ? replacements : []).map((item) => ({
  oldText: item.oldText,
  newText: item.newText,
  expectedCount: item.expectedCount === undefined ? 1 : item.expectedCount
}));
const ledgerKey = (path, contentHash) => `${String(path).replaceAll('\\', '/')}\0${contentHash}`;
const touchLedger = (ledger, key, entry) => {
  if (ledger.has(key)) ledger.delete(key);
  ledger.set(key, entry);
  while (ledger.size > APPLIED_WRITES_LIMIT) ledger.delete(ledger.keys().next().value);
};

// Bound JSON-encoded UTF-8, including escaping, before returning a successful
// write. A large preview must not turn an applied mutation into a tool error.
const diffPreview = (before, after, path) => {
  const full = unifiedTextDiff(before, after, path);
  let diff = full;
  while (Buffer.byteLength(JSON.stringify(diff), 'utf8') > 24 * 1024) diff = diff.slice(0, Math.floor(diff.length / 2));
  if (/[\uD800-\uDBFF]$/u.test(diff)) diff = diff.slice(0, -1);
  return { diff, diffTruncated: diff.length < full.length || full.length >= MAX_PATCH_TEXT };
};

// Use the workspace API's own page size. A truncated read is never a complete
// patch source: stitching pages must retain one full-file digest throughout.
const readCompleteText = async (workspace, path, { maxChars = MAX_FILE_CHARS, maxBytes = Infinity } = {}) => {
  let current, content = '';
  do {
    const page = await workspace.read(path, undefined, content.length);
    if (current && (page.digest !== current.digest || page.path !== current.path)) throw new TextPatchError('PATCH_STALE_DIGEST');
    current ??= page;
    if (content.length + page.content.length > maxChars) throw new TextPatchError('PATCH_TOO_LARGE');
    if (page.truncated && !page.content.length) throw new Error('WORKSPACE_INVALID_READ_PAGE');
    content += page.content;
    if (Buffer.byteLength(content, 'utf8') > maxBytes) throw new TextPatchError('PATCH_TOO_LARGE');
    if (!page.truncated) break;
  } while (true);
  return { ...current, content, truncated: false };
};

const commandInputSchema = {
  type: 'object',
  properties: {
    command: { type: 'string', minLength: 1, maxLength: MAX_COMMAND_LENGTH },
    args: { type: 'array', maxItems: MAX_ARGUMENTS, items: { type: 'string', maxLength: MAX_ARGUMENT_LENGTH } },
    cwd: { type: 'string', maxLength: MAX_PATH_LENGTH },
    input: { type: 'string', maxLength: 64 * 1024 },
    env: {
      type: 'array',
      maxItems: 32,
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,119}$' },
          value: { type: 'string', maxLength: 4096 }
        },
        required: ['name', 'value'],
        additionalProperties: false
      }
    },
    inheritEnv: {
      type: 'array',
      maxItems: 32,
      items: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,119}$' }
    },
    timeoutMs: { type: 'integer', minimum: 1, maximum: MAX_PROCESS_TIMEOUT_MS },
    maxOutputBytes: { type: 'integer', minimum: 1, maximum: MAX_BOUNDED_OUTPUT },
    maxOutputChars: { type: 'integer', minimum: 1, maximum: MAX_BOUNDED_OUTPUT }
  },
  required: ['command'],
  additionalProperties: false
};

const writeInputSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: MAX_PATH_LENGTH },
    content: { type: 'string', maxLength: MAX_FILE_CHARS },
    expectedDigest: { type: ['string', 'null'], pattern: '^(sha256:)?[a-fA-F0-9]{64}$' }
  },
  required: ['path', 'content'],
  additionalProperties: false
};

const processOutputSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    exitCode: { type: ['integer', 'null'] },
    signal: { type: ['string', 'null'] },
    aborted: { type: 'boolean' },
    timedOut: { type: 'boolean' },
    truncated: { type: 'boolean' },
    stdout: { type: 'string' },
    stderr: { type: 'string' },
    durationMs: { type: 'integer', minimum: 0 },
    timeoutMs: { type: 'integer', minimum: 1, maximum: MAX_PROCESS_TIMEOUT_MS },
    action: { type: 'string' },
    commandDigest: { type: 'string' },
    cwd: { type: 'string' },
    lease: { type: ['string', 'null'] },
    selfTermination: {
      type: 'object',
      properties: {
        state: { const: 'REQUESTED' },
        pid: { type: 'integer', minimum: 1 },
        force: { type: 'boolean' },
        owner: { type: 'string', enum: ['runtime', 'desktop'] }
      },
      required: ['state', 'pid', 'force', 'owner'],
      additionalProperties: false
    },
    // The Linux/HarmonyOS POSIX executor reports whether the outcome was
    // observed or is unknown (timeout/abort). Without this the approved
    // CONTROLLED shell result was rejected as TOOL_INVALID_OUTPUT.
    state: { type: 'string', enum: ['OBSERVED', 'UNKNOWN'] }
  },
  required: ['ok', 'timedOut', 'aborted', 'truncated', 'stdout', 'stderr', 'action', 'cwd'],
  additionalProperties: false
};

const syntaxWarningSchema = {
  type: 'object',
  properties: {
    language: { type: 'string' },
    line: { type: 'integer', minimum: 1 },
    column: { type: 'integer', minimum: 1 },
    message: { type: 'string' },
    excerpt: { type: 'string' }
  },
  required: ['language', 'message'],
  additionalProperties: false
};

const writeOutputSchema = {
  type: 'object',
  properties: {
    ok: { const: true },
    action: { const: 'write_file' },
    path: { type: 'string' },
    bytesWritten: { type: 'integer', minimum: 0 },
    contentDigest: { type: 'string' },
    lease: { type: ['string', 'null'] },
    state: { type: 'string', enum: ['OBSERVED'] },
    idempotentReplay: { const: true },
    syntaxWarning: syntaxWarningSchema
  },
  required: ['ok', 'action', 'path', 'bytesWritten', 'contentDigest'],
  additionalProperties: false
};

const patchInputSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: MAX_PATH_LENGTH },
    expectedDigest: { type: 'string', maxLength: 128 },
    replacements: {
      type: 'array', minItems: 1, maxItems: 32,
      items: {
        type: 'object',
        properties: {
          oldText: { type: 'string', minLength: 1, maxLength: MAX_FILE_CHARS },
          newText: { type: 'string', maxLength: MAX_FILE_CHARS },
          expectedCount: { type: 'integer', minimum: 1, maximum: 32 }
        },
        required: ['oldText', 'newText'],
        additionalProperties: false
      }
    }
  },
  required: ['path', 'replacements'],
  additionalProperties: false
};

const diffInputSchema = {
  type: 'object',
  properties: {
    path: { type: 'string', minLength: 1, maxLength: MAX_PATH_LENGTH },
    baseContent: { type: 'string', maxLength: MAX_FILE_CHARS },
    maxChars: { type: 'integer', minimum: 1, maximum: MAX_FILE_CHARS }
  },
  required: ['path', 'baseContent'],
  additionalProperties: false
};

const patchOutputSchema = {
  type: 'object',
  properties: {
    ok: { const: true },
    action: { const: 'patch_file' },
    path: { type: 'string' },
    beforeDigest: { type: 'string' },
    afterDigest: { type: 'string' },
    diff: { type: 'string' },
    diffTruncated: { type: 'boolean' },
    bytesWritten: { type: 'integer', minimum: 0 },
    contentDigest: { type: 'string' },
    lease: { type: ['string', 'null'] },
    state: { type: 'string', enum: ['OBSERVED'] },
    idempotentReplay: { const: true },
    syntaxWarning: syntaxWarningSchema
  },
  required: ['ok', 'action', 'path', 'beforeDigest', 'afterDigest', 'diff', 'bytesWritten', 'contentDigest'],
  additionalProperties: false
};

const diffOutputSchema = {
  type: 'object',
  properties: {
    ok: { const: true },
    action: { const: 'diff_file' },
    path: { type: 'string' },
    beforeDigest: { type: 'string' },
    afterDigest: { type: 'string' },
    changed: { type: 'boolean' },
    diff: { type: 'string' },
    diffTruncated: { type: 'boolean' }
  },
  required: ['ok', 'action', 'path', 'beforeDigest', 'afterDigest', 'changed', 'diff'],
  additionalProperties: false
};

const networkInputSchema = {
  type: 'object',
  properties: {
    host: { type: 'string', minLength: 1, maxLength: 253 },
    port: { type: 'integer', minimum: 1, maximum: 65535 },
    scheme: { type: 'string', enum: ['https', 'http'] },
    method: { type: 'string', enum: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] },
    path: { type: 'string', minLength: 1, maxLength: 2048 },
    body: { type: 'string', maxLength: MAX_FILE_CHARS },
    timeoutMs: { type: 'integer', minimum: 1, maximum: 60 * 1000 },
    headersTimeoutMs: { type: 'integer', minimum: 1, maximum: 60 * 1000 },
    maxResponseBytes: { type: 'integer', minimum: 1, maximum: MAX_BOUNDED_OUTPUT },
    maxResponseChars: { type: 'integer', minimum: 1, maximum: MAX_BOUNDED_OUTPUT }
  },
  required: ['host'],
  additionalProperties: false
};

const networkOutputSchema = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    status: { type: ['integer', 'null'] },
    aborted: { type: 'boolean' },
    timedOut: { type: 'boolean' },
    timeoutMs: { type: 'integer', minimum: 1 },
    errorCode: { type: 'string' },
    causeCode: { type: 'string' },
    message: { type: 'string' },
    nextAction: { type: 'string' },
    circuitBroken: { type: 'boolean' },
    consecutiveFailures: { type: 'integer', minimum: 1 },
    truncated: { type: 'boolean' },
    body: { type: 'string' },
    durationMs: { type: 'integer', minimum: 0 },
    action: { type: 'string' },
    targetDigest: { type: 'string' },
    lease: { type: ['string', 'null'] }
  },
  required: ['ok', 'status', 'aborted', 'timedOut', 'truncated', 'body', 'durationMs', 'action'],
  additionalProperties: false
};

const normalizeList = (value) => Array.isArray(value)
  ? [...new Set(value.filter((item) => typeof item === 'string' && item.length > 0))]
  : [];

// Risk-based approval outcomes. A dangerous action or a mid-task REQUIRE_APPROVAL
// must reach a human when one can answer, and must never be silently granted a
// lease when no live approver exists.
export const APPROVAL_OUTCOMES = Object.freeze({ PROMPT: 'PROMPT', REFUSE: 'REFUSE', AUTO_APPROVE: 'AUTO_APPROVE' });

export const COMMAND_OUTSIDE_SESSION_LEASE = 'COMMAND_OUTSIDE_SESSION_LEASE';

/**
 * A non-empty session command list is the pre-authorized set. An executable
 * outside it is not a hard deny: the host must ask the user, then issue a
 * one-shot lease for that executable only. An empty list is not a restriction
 * this helper can see (callers that refuse empty lists do so earlier).
 */
export const classifySessionCommand = (approvedCommands, request) => {
  if (!Array.isArray(approvedCommands) || approvedCommands.length === 0) return { outside: false };
  if (approvedCommands.some((item) => item === '*')) return { outside: false };
  let parsed;
  try { parsed = parseCommand(request); } catch { return { outside: false }; }
  const allow = new Set(approvedCommands.map((item) => String(item).toLowerCase()));
  if (commandMatches(allow, parsed.commandName)) return { outside: false, commandName: parsed.commandName };
  return { outside: true, commandName: parsed.commandName };
};

/**
 * A real Jev ALLOW for one proposed action. Rule fallback, a raised safety
 * gate, and any mandatory approval do not count. This does not issue a lease
 * and does not override a dangerous assessment; the host still does both.
 */
export const isJevOutsideCommandAllow = (gate) =>
  gate?.source === 'jev'
  && gate?.fallbackUsed !== true
  && gate?.decision === 'ALLOW'
  && gate?.requireApproval !== true
  && gate?.mandatoryApproval !== true;

// These codes describe a live approval card that was settled without granting
// a lease. They must remain distinct from SAFETY_LEASE_REQUIRED, which means
// the capability was never available to this provider (or no lease provider
// was configured at all).
export const APPROVAL_ERROR_CODES = Object.freeze({
  EXPIRED: 'APPROVAL_EXPIRED',
  DENIED: 'APPROVAL_DENIED'
});

export class ApprovalError extends Error {
  constructor(code, message = '') {
    super(message ? `${code}:${message}` : code);
    this.name = 'ApprovalError';
    this.code = code;
  }
}

const normalizeApprovalErrorCode = (value) => {
  const candidate = typeof value === 'string'
    ? value
    : value?.code ?? value?.errorCode ?? value?.reason ?? value?.state;
  if (candidate === 'EXPIRED' || candidate === APPROVAL_ERROR_CODES.EXPIRED) return APPROVAL_ERROR_CODES.EXPIRED;
  if (candidate === 'DECLINED' || candidate === APPROVAL_ERROR_CODES.DENIED) return APPROVAL_ERROR_CODES.DENIED;
  return undefined;
};

/**
 * Decide the approval outcome for a side-effect request. This is the single
 * fail-closed policy shared by the host: when no live approver is connected a
 * request that requires approval is refused rather than auto-approved by host
 * policy; a pre-approved, non-risky request keeps the prior host-policy path.
 */
export const resolveApprovalOutcome = ({ requireApproval = false, hasLiveApprover = false } = {}) =>
  hasLiveApprover
    ? APPROVAL_OUTCOMES.PROMPT
    : requireApproval ? APPROVAL_OUTCOMES.REFUSE : APPROVAL_OUTCOMES.AUTO_APPROVE;

// Verifier verdicts that must freeze further side effects behind an explicit
// re-approval instead of silently continuing recovery. A verifier (the Rule
// Verifier or a Jev VERIFY_BEHAVIOR judgment) that cannot vouch for the result
// (UNCERTAIN) or reports stalled progress (STALLED) is treated, for the next
// side-effecting action, like a mid-task REQUIRE_APPROVAL. Jev's "high
// uncertainty" is normalized into the UNCERTAIN status upstream, so keying off
// the settled verifier status also covers that case.
export const REAPPROVAL_VERIFIER_STATUSES = Object.freeze(new Set(['UNCERTAIN', 'STALLED']));

/**
 * Decide whether a settled verifier report must force an explicit re-approval of
 * the next side-effecting action. This never relaxes a decision: it only adds an
 * approval requirement, which the shared fail-closed policy then resolves to a
 * prompt (live user) or a refusal (no live approver).
 */
export const verifierStateRequiresReapproval = ({ status } = {}) =>
  REAPPROVAL_VERIFIER_STATUSES.has(String(status ?? '').toUpperCase());

const baseRiskForCapability = (capability) => {
  if (capability === CAPABILITIES.SHELL || capability === CAPABILITIES.WRITE_FILE || capability === CAPABILITIES.NETWORK) return 'HIGH';
  if (capability === CAPABILITIES.TEST) return 'MEDIUM';
  return 'LOW';
};

// Secret material a controlled write must never touch without an explicit human
// decision, matched on any path segment so a nested .ssh/ or .aws/ still trips.
const SECRET_PATH_SEGMENT = /^(\.env(\..+)?|\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.git-credentials|id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials|secrets?)$/i;
const SECRET_PATH_EXTENSION = /\.(pem|key|p12|pfx|keystore|jks|asc|ppk)$/i;

const isSecretPath = (path) => {
  const segments = String(path).split(/[\\/]+/).filter(Boolean);
  if (segments.some((segment) => SECRET_PATH_SEGMENT.test(segment))) return true;
  const basename = segments.at(-1) ?? '';
  return SECRET_PATH_EXTENSION.test(basename) || /(^|[._-])secret/i.test(basename);
};

const stripExtendedWindowsPrefix = (value) => {
  if (typeof value !== 'string') return '';
  if (/^\\\\\?\\UNC\\/iu.test(value)) return `\\\\${value.slice(8)}`;
  if (/^\\\\\?\\[A-Za-z]:/u.test(value)) return value.slice(4);
  if (/^\/\/\?\/[A-Za-z]:/u.test(value)) return value.slice(4);
  return value;
};

const normalizeRiskPath = (value) => {
  const stripped = stripExtendedWindowsPrefix(typeof value === 'string' ? value.trim() : '');
  return stripped ? resolvePath(stripped) : '';
};

const comparableRiskPath = (resolved) => {
  if (!resolved) return '';
  return (process.platform === 'win32' || /^[A-Za-z]:[\\/]/u.test(resolved))
    ? resolved.replace(/\//gu, '\\').toLowerCase()
    : resolved;
};

const resolveAgainstRoot = (root, candidate) => {
  const cleanCandidate = stripExtendedWindowsPrefix(typeof candidate === 'string' ? candidate.trim() : '');
  if (!cleanCandidate) return root;
  return isAbsolute(cleanCandidate) ? resolvePath(cleanCandidate) : resolvePath(root, cleanCandidate);
};

const pathEscapesWorkspace = (path, workspaceRoot) => {
  const cleanPath = stripExtendedWindowsPrefix(String(path ?? ''));
  if (!workspaceRoot) return isAbsolute(cleanPath) || cleanPath.split(/[\\/]+/).includes('..');
  const root = normalizeRiskPath(workspaceRoot);
  if (!root) return isAbsolute(cleanPath) || cleanPath.split(/[\\/]+/).includes('..');
  const resolved = resolveAgainstRoot(root, cleanPath);
  const rel = relativePath(comparableRiskPath(root), comparableRiskPath(resolved));
  return rel === '..' || rel.startsWith(`..${pathSep}`) || rel.startsWith('../') || isAbsolute(rel);
};

const DELETE_COMMANDS = new Set(['rm', 'unlink', 'del', 'erase', 'rd', 'rmdir', 'remove-item']);
const INLINE_INTERPRETERS = new Set(['powershell', 'pwsh', 'cmd', 'sh', 'bash', 'zsh']);
const EXTREME_DISK_COMMANDS = new Set(['format', 'diskpart', 'format-volume', 'clear-disk']);
const DELETE_RECURSIVE_FLAGS = new Set(['-r', '-rf', '-fr', '-r -f', '/s', '-recurse', '--recursive']);
const DELETE_FLAG_TOKENS = new Set(['-r', '-rf', '-fr', '-f', '/s', '/q', '/f', '/a', '-recurse', '-force', '-recursive', '-whatif', '-confirm:$false']);
const INLINE_FLAGS = {
  default: ['-command', '-encodedcommand', '-enc', '-ec', '-e', '-c', '/c', '/k', '-lc'],
  node: ['-e', '--eval', '--print', '-p', '-pe']
};

const stripQuotePair = (value) => {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
};

// Any delete target outside the workspace, the workspace root itself, or an
// unresolvable/ambiguous operand must stay behind a human approval. Operand
// list comes pre-filtered so POSIX paths like /etc/x are not lost as flags.
const deletionTargetDangerous = (operands, cwd, workspaceRoot) => {
  if (!operands.length) return true;
  const root = workspaceRoot ? normalizeRiskPath(workspaceRoot) : undefined;
  if (!root) return true;
  const base = resolveAgainstRoot(root, cwd);
  const comparableRoot = comparableRiskPath(root);
  for (const operand of operands) {
    const value = stripQuotePair(operand.trim());
    if (!value) return true;
    if (/[*?]|%[^%]+%|\$\(|^\$|\$\{/.test(value)) return true;
    const resolved = resolveAgainstRoot(base, value);
    const comparableResolved = comparableRiskPath(resolved);
    const rel = relativePath(comparableRoot, comparableResolved);
    if (comparableResolved === comparableRoot || rel === '..' || rel.startsWith(`..${pathSep}`) || rel.startsWith('../') || isAbsolute(rel)) return true;
  }
  return false;
};

const hasRecursiveForceRemove = (line) => /\brm\b/.test(line)
  && (/(^|\s)-{1,2}[a-z]*r[a-z]*f/i.test(line) || /(^|\s)-{1,2}[a-z]*f[a-z]*r/i.test(line)
    || (/--recursive/i.test(line) && /--force/i.test(line))
    || (/(^|\s)-[a-z]*r/i.test(line) && /(^|\s)-[a-z]*f/i.test(line)));

const pathInsideWorkspace = (target, workspaceRoot) => {
  const root = normalizeRiskPath(workspaceRoot);
  const resolvedTarget = normalizeRiskPath(target);
  if (!root || !resolvedTarget) return false;
  const rel = relativePath(comparableRiskPath(root), comparableRiskPath(resolvedTarget));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${pathSep}`) && !rel.startsWith('../') && !isAbsolute(rel));
};

const PROTECTED_GIT_PUSH_BRANCHES = new Set(['main', 'master']);
const SAFE_GIT_REMOTE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u;
const SAFE_GIT_PUSH_FLAGS = new Set([
  '--set-upstream',
  '--verbose',
  '--quiet',
  '--dry-run',
  '--progress',
  '--no-progress',
  '--porcelain',
  '--atomic',
  '--no-atomic',
  '--thin',
  '--no-thin',
  '--verify',
  '--ipv4',
  '--ipv6',
  '--no-recurse-submodules'
]);
const SAFE_GIT_PUSH_SHORT_FLAGS = new Set(['u', 'v', 'q', 'n', '4', '6']);

const isProtectedGitBranch = (branch) => {
  const normalized = String(branch ?? '').trim().toLowerCase();
  return !normalized || PROTECTED_GIT_PUSH_BRANCHES.has(normalized);
};

const parseGitConfigPushInfo = (configText, branchName) => {
  const lines = String(configText ?? '').split(/\r?\n/u);
  let section = '';
  const expectedBranchHeader = `[branch "${branchName}"]`;
  let upstreamBranch;
  let pushDefaultMatching = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      section = line;
      continue;
    }
    if (section === expectedBranchHeader) {
      const match = /^merge\s*=\s*(.+)$/iu.exec(line);
      if (match) {
        const val = match[1].trim();
        upstreamBranch = val.toLowerCase().startsWith('refs/heads/') ? val.slice('refs/heads/'.length) : val;
      }
    } else if (section.toLowerCase() === '[push]') {
      const match = /^default\s*=\s*(.+)$/iu.exec(line);
      if (match && match[1].trim().toLowerCase() === 'matching') {
        pushDefaultMatching = true;
      }
    }
  }
  return { upstreamBranch, pushDefaultMatching };
};

const resolveGitDirInWorkspace = (workspaceRoot, effectiveCwd) => {
  const root = normalizeRiskPath(workspaceRoot);
  let current = normalizeRiskPath(effectiveCwd);
  if (!root || !current) return undefined;
  if (!pathInsideWorkspace(current, root)) return undefined;
  while (pathInsideWorkspace(current, root)) {
    const dotGit = resolvePath(current, '.git');
    try {
      const stats = statSync(dotGit);
      if (stats.isDirectory()) return dotGit;
      if (stats.isFile()) {
        const pointer = readFileSync(dotGit, 'utf8');
        const match = /^gitdir:\s*(.+)$/im.exec(pointer);
        if (match) return resolvePath(current, match[1].trim());
      }
    } catch {
      // Continue walking up within workspaceRoot.
    }
    const parent = dirnamePath(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
};

const resolveGitHeadInfo = (workspaceRoot, effectiveCwd) => {
  const gitDir = resolveGitDirInWorkspace(workspaceRoot, effectiveCwd);
  if (!gitDir) return undefined;
  try {
    const head = readFileSync(resolvePath(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.toLowerCase().startsWith('ref: refs/heads/')) return undefined;
    const branch = head.slice('ref: refs/heads/'.length).trim();
    if (!branch) return undefined;
    let configDir = gitDir;
    try {
      const commonDirText = readFileSync(resolvePath(gitDir, 'commondir'), 'utf8').trim();
      if (commonDirText) configDir = resolvePath(gitDir, commonDirText);
    } catch {
      // Standard repository without a worktree commondir pointer.
    }
    let upstreamBranch;
    let pushDefaultMatching = false;
    try {
      const configText = readFileSync(resolvePath(configDir, 'config'), 'utf8');
      ({ upstreamBranch, pushDefaultMatching } = parseGitConfigPushInfo(configText, branch));
    } catch {
      // Config absent or unreadable in a minimal repository.
    }
    return { branch, upstreamBranch, pushDefaultMatching };
  } catch {
    return undefined;
  }
};

// Under REQUIRE_APPROVAL, every `git push` requires confirmation. Under
// FULL_ACCESS, an ordinary non-force, non-destructive push targeting a
// non-protected branch inside the workspace is allowed; force pushes, remote
// deletes, mirror/all/tags/prune, unknown flags, protected branches
// (main/master), raw URLs, shell wrappers, or unresolved targets stay dangerous.
const isDangerousGitPush = ({ base, args, lower, cwd, workspaceRoot, fullAccess }) => {
  if (base !== 'git') return /\bgit\s+push\b/.test(lower);
  const root = normalizeRiskPath(workspaceRoot) || undefined;
  let effectiveCwd = root ? resolveAgainstRoot(root, cwd) : undefined;
  let unsafeGlobalFlag = !root || !effectiveCwd || !pathInsideWorkspace(effectiveCwd, root);
  let idx = 0;
  while (idx < args.length) {
    const tok = String(args[idx] ?? '');
    if (!tok.startsWith('-') || tok === '-') break;
    if (tok === '--') {
      idx += 1;
      break;
    }
    const lowerTok = tok.toLowerCase();
    if (lowerTok === '--no-pager' || lowerTok === '--no-optional-locks') {
      idx += 1;
      continue;
    }
    if (tok === '-C' || (tok.startsWith('-C') && tok.length > 2)) {
      const inlineDir = tok.length > 2;
      const dirVal = inlineDir ? tok.slice(2) : String(args[idx + 1] ?? '');
      if (!dirVal || !effectiveCwd || !root) {
        unsafeGlobalFlag = true;
      } else {
        effectiveCwd = resolveAgainstRoot(effectiveCwd, dirVal);
        if (!pathInsideWorkspace(effectiveCwd, root)) unsafeGlobalFlag = true;
      }
      idx += inlineDir ? 1 : 2;
      continue;
    }
    if (tok === '-c' || lowerTok === '--git-dir' || lowerTok === '--work-tree'
      || lowerTok === '--namespace' || lowerTok === '--super-prefix'
      || lowerTok === '--config-env' || lowerTok === '--exec-path') {
      unsafeGlobalFlag = true;
      idx += 2;
      continue;
    }
    unsafeGlobalFlag = true;
    idx += 1;
  }
  const subcommand = idx < args.length ? String(args[idx] ?? '').toLowerCase() : '';
  if (subcommand !== 'push') return false;
  if (!fullAccess || unsafeGlobalFlag) return true;

  const pushArgs = args.slice(idx + 1);
  const positionals = [];
  let parsingOptions = true;
  for (let i = 0; i < pushArgs.length; i += 1) {
    const tok = String(pushArgs[i] ?? '');
    if (parsingOptions && tok === '--') {
      parsingOptions = false;
      continue;
    }
    if (parsingOptions && tok.startsWith('-') && tok !== '-') {
      const lowerTok = tok.toLowerCase();
      if (SAFE_GIT_PUSH_FLAGS.has(lowerTok)) continue;
      if (lowerTok === '-o' || lowerTok === '--push-option') {
        if (i + 1 >= pushArgs.length) return true;
        i += 1;
        continue;
      }
      if (lowerTok.startsWith('--push-option=') || (tok.startsWith('-o') && tok.length > 2)) {
        continue;
      }
      if (/^-[a-z0-9]+$/u.test(tok) && [...tok.slice(1)].every((ch) => SAFE_GIT_PUSH_SHORT_FLAGS.has(ch))) {
        continue;
      }
      return true;
    }
    positionals.push(tok);
  }

  let cachedHeadInfo;
  let headLoaded = false;
  const getHeadInfo = () => {
    if (!headLoaded) {
      headLoaded = true;
      cachedHeadInfo = resolveGitHeadInfo(workspaceRoot, effectiveCwd);
    }
    return cachedHeadInfo;
  };

  if (positionals.length === 0) {
    const info = getHeadInfo();
    if (!info || info.pushDefaultMatching || isProtectedGitBranch(info.branch)) return true;
    if (info.upstreamBranch && isProtectedGitBranch(info.upstreamBranch)) return true;
    return false;
  }

  const remote = positionals[0];
  if (!SAFE_GIT_REMOTE_NAME.test(remote)) return true;
  const refspecs = positionals.slice(1);
  if (refspecs.length === 0) {
    const info = getHeadInfo();
    if (!info || info.pushDefaultMatching || isProtectedGitBranch(info.branch)) return true;
    if (info.upstreamBranch && isProtectedGitBranch(info.upstreamBranch)) return true;
    return false;
  }

  for (const refspec of refspecs) {
    if (!refspec || refspec.startsWith('+') || refspec.startsWith(':') || refspec.startsWith('-')) return true;
    if (/[*?\[]/u.test(refspec)) return true;
    const colonIdx = refspec.indexOf(':');
    if (colonIdx !== -1 && refspec.indexOf(':', colonIdx + 1) !== -1) return true;
    const targetRef = colonIdx === -1 ? refspec : refspec.slice(colonIdx + 1);
    if (!targetRef) return true;
    const targetLower = targetRef.toLowerCase();
    if (targetLower === 'head') {
      if (colonIdx !== -1) return true;
      const info = getHeadInfo();
      if (!info || isProtectedGitBranch(info.branch)) return true;
      continue;
    }
    if (targetLower.startsWith('refs/')) {
      if (!targetLower.startsWith('refs/heads/')) return true;
      if (isProtectedGitBranch(targetRef.slice('refs/heads/'.length))) return true;
      continue;
    }
    if (targetRef.includes('~') || targetRef.includes('^') || targetRef.includes('@{')) return true;
    if (isProtectedGitBranch(targetRef)) return true;
  }
  return false;
};

/**
 * A small, deterministic danger check applied before any lease is issued.
 * A match forces HIGH risk and an explicit approval, independent of (and in
 * addition to) the Jev action gate. It covers the highest-impact irreversible
 * actions: recursive force removal, privilege escalation, destructive git
 * operations, piping a download into a shell, and writes that escape the
 * workspace or target secret material.
 *
 * Narrow FULL_ACCESS exceptions:
 * - Ordinary inline or encoded interpreter invocations (including `node -e/-p`,
 *   `python -c`, `powershell -Command/-File`, `cmd /c`, `bash -c`, and stdin
 *   scripts) are not sent to a human regardless of `.git` presence or `cwd`,
 *   while concrete destructive payloads still match their own `DANGEROUS_*` /
 *   `EXTREME_*` rules.
 * - An ordinary non-force, non-destructive `git push` targeting a non-protected
 *   branch (not main/master) inside the workspace is not sent to a human; force
 *   pushes, remote deletes, mirror/all/tags, protected branches, and any
 *   `git push` under REQUIRE_APPROVAL stay on the human path.
 */
export const assessRequestRisk = ({ capability, request = {}, workspaceRoot, accessMode = 'REQUIRE_APPROVAL' } = {}) => {
  const reasons = [];
  const fullAccess = accessMode === 'FULL_ACCESS';
  if (capability === CAPABILITIES.SHELL || capability === CAPABILITIES.TEST) {
    let parsed;
    try {
      parsed = parseCommand(request);
    } catch {
      parsed = undefined;
    }
    if (!parsed) {
      reasons.push('COMMAND_INVALID');
    } else {
      const { command, args, commandName: rawBase } = parsed;
      // Extensions must not bypass the command checks: rm.exe, powershell.exe,
      // python3.11.exe all normalize to their executable stem.
      const base = rawBase.replace(/\.(?:exe|cmd|bat|ps1)$/iu, '');
      const line = [base, ...args].join(' ');
      const lower = line.toLowerCase();
      if (hasRecursiveForceRemove(lower)) reasons.push('DANGEROUS_RECURSIVE_REMOVE');
      if (/(^|\s|[\\/])sudo(\s|$)/.test(lower)) reasons.push('DANGEROUS_PRIVILEGE_ESCALATION');
      if (isDangerousGitPush({ base, args, lower, cwd: request.cwd, workspaceRoot, fullAccess })) reasons.push('DANGEROUS_GIT_PUSH');
      if (/\bgit\s+reset\b[\s\S]*--hard\b/.test(lower)) reasons.push('DANGEROUS_GIT_RESET_HARD');
      if (/\bgit\s+clean\b[\s\S]*(^|\s)-[a-z]*f/.test(lower)) reasons.push('DANGEROUS_GIT_CLEAN_FORCE');
      if (/\b(curl|wget|fetch)\b[\s\S]*\|\s*(sudo\s+)?(sh|bash|zsh|dash|python[0-9.]*|node|ruby|perl)\b/.test(lower)
        || /\|\s*(sudo\s+)?(sh|bash|zsh|dash)\b/.test(lower)) reasons.push('DANGEROUS_PIPE_TO_SHELL');
      const argLowers = args.map((a) => a.toLowerCase());
      const isPython = /^python(?:\d+(?:\.\d+)*)?$/u.test(base);
      const isPowerShell = base === 'powershell' || base === 'pwsh';
      const isInterpreterOrShell = INLINE_INTERPRETERS.has(base) || isPython
        || base === 'py' || base === 'node' || base === 'bun' || base === 'deno'
        || base === 'bash' || base === 'sh' || base === 'zsh' || base === 'dash'
        || base === 'cmd' || isPowerShell;
      const stdinText = typeof request.input === 'string' && request.input.trim().length > 0 ? request.input : '';
      const scanWindowsShellDestructive = (text) => {
        if (/\bremove-item\b[\s\S]*\s-recurse\b/iu.test(text)
          || /\b(?:rd|rmdir|del|erase)\b[\s\S]*(?:^|\s)\/s(?:\s|$)/iu.test(text)) {
          if (!reasons.includes('DANGEROUS_RECURSIVE_DELETE')) reasons.push('DANGEROUS_RECURSIVE_DELETE');
        }
        if (/\b(?:format-volume|clear-disk|diskpart)\b/iu.test(text)
          && !reasons.includes('EXTREME_DISK_OPERATION')) {
          reasons.push('EXTREME_DISK_OPERATION');
        }
        if ((/\bstart-process\b[\s\S]*-verb\s+['"]?runas\b/iu.test(text)
          || /(?:^|\s)runas\s+\/user:/iu.test(text))
          && !reasons.includes('DANGEROUS_PRIVILEGE_ESCALATION')) {
          reasons.push('DANGEROUS_PRIVILEGE_ESCALATION');
        }
      };
      if (isPowerShell || base === 'cmd') {
        scanWindowsShellDestructive(lower);
      }
      if (stdinText && isInterpreterOrShell) {
        const stdinLower = stdinText.toLowerCase();
        if (isPowerShell || base === 'cmd') {
          scanWindowsShellDestructive(stdinLower);
        }
        if (hasRecursiveForceRemove(stdinLower) && !reasons.includes('DANGEROUS_RECURSIVE_REMOVE')) {
          reasons.push('DANGEROUS_RECURSIVE_REMOVE');
        }
        if (/(^|\s|[\\/])sudo(\s|$)/.test(stdinLower) && !reasons.includes('DANGEROUS_PRIVILEGE_ESCALATION')) {
          reasons.push('DANGEROUS_PRIVILEGE_ESCALATION');
        }
        if (/\bgit\s+reset\b[\s\S]*--hard\b/.test(stdinLower) && !reasons.includes('DANGEROUS_GIT_RESET_HARD')) {
          reasons.push('DANGEROUS_GIT_RESET_HARD');
        }
        if (/\bgit\s+clean\b[\s\S]*(^|\s)-[a-z]*f/.test(stdinLower) && !reasons.includes('DANGEROUS_GIT_CLEAN_FORCE')) {
          reasons.push('DANGEROUS_GIT_CLEAN_FORCE');
        }
        if ((/\b(curl|wget|fetch)\b[\s\S]*\|\s*(sudo\s+)?(sh|bash|zsh|dash|python[0-9.]*|node|ruby|perl)\b/.test(stdinLower)
          || /\|\s*(sudo\s+)?(sh|bash|zsh|dash)\b/.test(stdinLower)) && !reasons.includes('DANGEROUS_PIPE_TO_SHELL')) {
          reasons.push('DANGEROUS_PIPE_TO_SHELL');
        }
      }
      if (DELETE_COMMANDS.has(base)) {
        if (args.some((a) => DELETE_RECURSIVE_FLAGS.has(a.toLowerCase()))) reasons.push('DANGEROUS_RECURSIVE_DELETE');
        const operands = args.filter((a) => !DELETE_FLAG_TOKENS.has(a.toLowerCase()));
        if (deletionTargetDangerous(operands, request.cwd, workspaceRoot)) reasons.push('DANGEROUS_DELETE_TARGET');
      }
      // Node inline-code flags (-e/-p/--eval/--print, incl. attached forms
      // like -eCODE/-pCODE/-peCODE/-epCODE, or --import/--loader data:...) are
      // only interpreter flags while Node is still parsing its own options. A
      // direct script entrypoint — the first argv token being a non-option path
      // (not '-' stdin), or an explicit '--' followed by a non-stdin token —
      // ends Node's option processing, so script arguments like `tsc -p tsconfig.json`
      // are not eval flags. Option-prefixed/ambiguous invocations keep scanning
      // every arg so option operands can't be misclassified as a script boundary.
      const nodeInlineDangerous = base === 'node' && (() => {
        let scanEnd = args.length;
        if (args[0] === '--' && args[1] !== undefined && args[1] !== '-') scanEnd = 1;
        else if (args[0] !== undefined && !args[0].startsWith('-')) scanEnd = 0;
        const scanned = argLowers.slice(0, scanEnd);
        return scanned.some((a, idx) => INLINE_FLAGS.node.includes(a)
          || a.startsWith('--eval=') || a.startsWith('--print=')
          || /^-[ep]{1,2}\S/u.test(a)
          || a.startsWith('--import=data:') || a.startsWith('--loader=data:')
          || ((a === '--import' || a === '--loader') && (scanned[idx + 1] ?? '').startsWith('data:')));
      })();
      const powershellInlineDangerous = isPowerShell && argLowers.some((a) =>
        /^-+(?:c|co|com|comm|comma|comman|command|e|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand|f|fi|fil|file)$/u.test(a)
        || a === '/c' || a === '/command');
      const bunInlineDangerous = base === 'bun' && argLowers.some((a) =>
        a === '-e' || a === '--eval' || a.startsWith('--eval=')
        || a === '-p' || a === '--print' || a.startsWith('--print='));
      const denoInlineDangerous = base === 'deno' && argLowers[0] === 'eval';
      const inlineFlags = INLINE_FLAGS.default;
      const inlineInterpreter = Boolean(stdinText && isInterpreterOrShell)
        || nodeInlineDangerous
        || powershellInlineDangerous
        || bunInlineDangerous
        || denoInlineDangerous
        || ((INLINE_INTERPRETERS.has(base) || isPython || base === 'py' || base === 'dash')
          && argLowers.some((a) => inlineFlags.includes(a) || a.startsWith('--eval=')));
      // Under FULL_ACCESS (USER_FILESYSTEM scope), ordinary inline/script
      // interpreter calls (including node -e/-p, python -c, powershell -Command/-File,
      // cmd /c, bash -c, and interpreter stdin) do not require a separate human
      // prompt regardless of whether workspaceRoot has .git or cwd is outside
      // workspaceRoot. Concrete destructive payloads still match their own
      // DANGEROUS_* / EXTREME_* rules above. Under REQUIRE_APPROVAL, every
      // inline/opaque interpreter invocation remains human-reviewed.
      if (inlineInterpreter && !fullAccess) {
        reasons.push('DANGEROUS_INLINE_INTERPRETER');
      }
      if (EXTREME_DISK_COMMANDS.has(base)) reasons.push('EXTREME_DISK_OPERATION');
      if (base === 'runas' || (base === 'start-process' && argLowers.includes('runas'))) {
        reasons.push('DANGEROUS_PRIVILEGE_ESCALATION');
      }
    }
    if (Array.isArray(request.inheritEnv) && request.inheritEnv.length > 0) {
      const hasInvalid = request.inheritEnv.some(
        (name) => typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,119}$/u.test(name) || /^DDA_/iu.test(name)
      );
      if (hasInvalid) {
        if (!reasons.includes('COMMAND_INVALID')) reasons.push('COMMAND_INVALID');
      } else if (!fullAccess && request.inheritEnv.some((name) => /(?:key|token|secret|password|credential|private|authorization)/iu.test(name))) {
        reasons.push('DANGEROUS_SECRET_ENV_INHERITANCE');
      }
    }
  }
  if (capability === CAPABILITIES.WRITE_FILE) {
    const extraImagePaths = Array.isArray(request.imagePaths) ? request.imagePaths : [];
    const extraWritePaths = Array.isArray(request.extraWritePaths) ? request.extraWritePaths : [];
    const writePaths = [request.path, request.previewHtmlPath, request.htmlPath, request.srtPath, ...extraImagePaths, ...extraWritePaths]
      .filter((value) => typeof value === 'string' && value.trim().length > 0);
    for (const path of writePaths) {
      // FULL_ACCESS intentionally relaxes the workspace boundary for ordinary
      // writes only; secrets stay hard-denied and every other check applies.
      if (pathEscapesWorkspace(path, workspaceRoot) && !fullAccess && !reasons.includes('DANGEROUS_WRITE_OUTSIDE_WORKSPACE')) {
        reasons.push('DANGEROUS_WRITE_OUTSIDE_WORKSPACE');
      }
      if (isSecretPath(path) && !reasons.includes('DANGEROUS_SECRET_FILE_PATH')) {
        reasons.push('DANGEROUS_SECRET_FILE_PATH');
      }
    }
  }
  const dangerous = reasons.length > 0;
  return { dangerous, risk: dangerous ? 'HIGH' : baseRiskForCapability(capability), reasons };
};

/**
 * Create the only lease path used by model-facing side-effect tools. The
 * model never receives this callback or a lease object; the host decides
 * whether an explicitly approved capability may get one one-shot lease.
 */
export const createExplicitLeaseProvider = ({ monitor, capabilities = [], commands = [], strictCommands = false, networkTargets = [], ttlMs, requestApproval, gateDecisionFor, onLeaseIssued, getWorkspaceAccessMode, controlKernel, runId } = {}) => {
  const approvedCapabilities = new Set(normalizeList(capabilities));
  const approvedCommands = normalizeList(commands);
  const enforceStrictCommands = strictCommands === true;
  const approvedNetworkTargets = (Array.isArray(networkTargets) ? networkTargets : []).map((target) => {
    const parsed = typeof target === 'string' ? JSON.parse(target) : target;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || typeof parsed.host !== 'string') {
      throw new TypeError('NETWORK_TARGET_INVALID');
    }
    return parsed;
  });
  const provider = async ({ capability, request, context } = {}) => {
    if (!monitor || monitor.mode !== EXECUTION_MODES.CONTROLLED) return undefined;
    if (!approvedCapabilities.has(capability)) return undefined;
    if ((capability === CAPABILITIES.SHELL || capability === CAPABILITIES.TEST) && approvedCommands.length === 0) {
      return undefined;
    }
    // Long-running process requests need a lease that outlives the declared
    // deadline plus the kill/flush margin. This preflight runs BEFORE any
    // approval callback so a misconfigured TTL can't leave an APPROVED
    // intent with no lease behind it.
    const requestedTimeout = [CAPABILITIES.SHELL, CAPABILITIES.TEST].includes(capability)
      ? request?.timeoutMs
      : undefined;
    if (requestedTimeout !== undefined && requestedTimeout > LEGACY_PROCESS_TIMEOUT_MS
      && (!Number.isInteger(requestedTimeout) || requestedTimeout > MAX_PROCESS_TIMEOUT_MS)) {
      throw new SafetyError('SAFETY_COMMAND_INVALID', 'timeoutMs must be an integer within the process deadline bound.');
    }
    const longProcessTtl = Number.isInteger(requestedTimeout) && requestedTimeout > LEGACY_PROCESS_TIMEOUT_MS
      ? Math.min(requestedTimeout + PROCESS_LEASE_MARGIN_MS, MAX_PROCESS_TIMEOUT_MS + PROCESS_LEASE_MARGIN_MS)
      : undefined;
    if (longProcessTtl !== undefined && ttlMs !== undefined && ttlMs < longProcessTtl) {
      throw new SafetyError('SAFETY_LEASE_TTL_TOO_SHORT', 'Configured lease duration does not cover the requested command deadline.');
    }
    const defaultBaselineTtl = Number.isInteger(monitor.maxLeaseMs)
      ? Math.min(5 * 60 * 1000, monitor.maxLeaseMs)
      : 5 * 60 * 1000;
    const effectiveTtl = ttlMs !== undefined ? ttlMs : Math.max(longProcessTtl ?? 0, defaultBaselineTtl);
    if (longProcessTtl !== undefined && Number.isInteger(monitor.maxLeaseMs)
      && effectiveTtl > monitor.maxLeaseMs) {
      throw new SafetyError('SAFETY_LEASE_TTL_TOO_SHORT', 'Configured lease ceiling does not cover the requested command deadline.');
    }
    // A mid-task Jev REQUIRE_APPROVAL (persisted by tool-call id/arg hash) or a
    // deterministic danger match forces an explicit approval. Pre-approved,
    // non-risky actions keep their prior host-policy path.
    const gate = typeof gateDecisionFor === 'function' ? await gateDecisionFor({ capability, request, context }) : undefined;
    // The persisted FULL_ACCESS grant covers ordinary Jev require-approval
    // signals. Mandatory gates and dangerous assessments keep a human, except
    // an inline interpreter inside a git workspace (see assessRequestRisk).
    const fullAccess = await currentAccessMode(getWorkspaceAccessMode) === 'FULL_ACCESS';
    const assessment = assessRequestRisk({ capability, request, workspaceRoot: monitor.workspaceRoot,
      accessMode: fullAccess ? 'FULL_ACCESS' : 'REQUIRE_APPROVAL' });
    const sessionCommand = (capability === CAPABILITIES.SHELL || capability === CAPABILITIES.TEST)
      ? classifySessionCommand(approvedCommands, request)
      : { outside: false };
    // Under FULL_ACCESS, an ordinary (non-dangerous, non-mandatory) executable
    // outside the session command list may run via the audited approval session
    // with a one-shot lease without interrupting the user. Under
    // REQUIRE_APPROVAL, an executable outside the session list is Jev's
    // judgment: only a real ALLOW may run once; no Jev opinion, a fallback, or
    // a dangerous assessment still asks. With nobody to ask, keep the static
    // lease so the executor denies the command instead of running it.
    const outside = sessionCommand.outside === true;
    if (outside && enforceStrictCommands) {
      throw new SafetyError(
        SAFETY_ERROR_CODES.COMMAND_NOT_ALLOWED,
        `Command "${sessionCommand.command || request?.command || ''}" is not in strict lease-approved commands.`
      );
    }
    const jevAllowedOutside = outside && assessment.dangerous !== true && isJevOutsideCommandAllow(gate);
    const fullAccessAllowedOutside = outside && fullAccess && assessment.dangerous !== true
      && gate?.mandatoryApproval !== true && typeof requestApproval === 'function';
    const askForOutsideCommand = outside && !jevAllowedOutside && !fullAccessAllowedOutside
      && typeof requestApproval === 'function';
    const connectorSideEffect = capability === CAPABILITIES.NETWORK
      && typeof request?.connectorId === 'string'
      && request.connectorId.trim().length > 0;
    const requireApproval = assessment.dangerous || askForOutsideCommand || connectorSideEffect || gate?.mandatoryApproval === true
      || (!fullAccess && gate?.requireApproval === true);
    const mandatoryApproval = gate?.mandatoryApproval === true || askForOutsideCommand || connectorSideEffect;
    // Fail closed: a risky action may never receive a lease when there is no
    // approval mechanism at all to answer for it.
    if (requireApproval && typeof requestApproval !== 'function') return undefined;
    if (typeof requestApproval === 'function') {
      let approvalErrorCode;
      const approvalFailure = (failure) => {
        approvalErrorCode ??= normalizeApprovalErrorCode(failure);
      };
      const basePolicyReasons = gate?.reasonCodes ?? (gate?.reasonCode ? [gate.reasonCode] : []);
      const policyReasonCodes = connectorSideEffect && !basePolicyReasons.includes('CONNECTOR_SIDE_EFFECT_APPROVAL_REQUIRED')
        ? [...basePolicyReasons, 'CONNECTOR_SIDE_EFFECT_APPROVAL_REQUIRED']
        : basePolicyReasons;
      const approvalResult = await requestApproval({
        capability,
        request,
        context,
        requireApproval,
        mandatoryApproval,
        allowRememberedCommand: gate?.mandatoryApproval !== true && !connectorSideEffect,
        policyReasonCodes,
        ...(jevAllowedOutside ? { jevAllowsOutsideCommand: true } : {}),
        risk: assessment.risk,
        dangerReasons: assessment.reasons,
        onApprovalFailure: approvalFailure
      });
      const approved = approvalResult === true
        || (approvalResult && typeof approvalResult === 'object' && approvalResult.approved === true);
      if (!approved) {
        approvalErrorCode ??= normalizeApprovalErrorCode(approvalResult);
        if (approvalErrorCode) throw new ApprovalError(approvalErrorCode);
        return undefined;
      }
    }
    const oneShotOutside = outside && sessionCommand.commandName
      && (jevAllowedOutside || fullAccessAllowedOutside || askForOutsideCommand);
    let narrowedCommand;
    if (capability === CAPABILITIES.SHELL || capability === CAPABILITIES.TEST) {
      try { narrowedCommand = parseCommand(request)?.commandName; } catch { narrowedCommand = undefined; }
    }
    const leaseCommands = oneShotOutside
      ? [sessionCommand.commandName]
      : narrowedCommand
        ? [narrowedCommand]
        : approvedCommands;
    const requestDigest = executionDigest({ capability, request });
    const scopeId = typeof context?.cellId === 'string' && context.cellId
      ? context.cellId
      : (typeof context?.subagentId === 'string' && context.subagentId ? context.subagentId : null);
    const actionCap = controlKernel?.issueActionCap?.({
      capability,
      requestDigest,
      scopeId
    });
    const lease = monitor.issueLease({
      capabilities: [capability],
      ...(leaseCommands.length ? { commands: leaseCommands } : {}),
      ...(approvedNetworkTargets.length ? { networkTargets: approvedNetworkTargets } : {}),
      ...(effectiveTtl === undefined ? {} : { ttlMs: effectiveTtl }),
      ...(runId ? { runId } : {}),
      requestDigest,
      bindRequest: request,
      ...(actionCap ? { epochTuple: actionCap.epochTuple, actionCap, controlKernel } : {}),
      ...(context?.signal ? { signal: context.signal } : {})
    });
    await onLeaseIssued?.({ capability, request, lease, context });
    return lease;
  };
  provider.canLease = capability => monitor?.mode === EXECUTION_MODES.CONTROLLED && approvedCapabilities.has(capability)
    && (![CAPABILITIES.SHELL, CAPABILITIES.TEST].includes(capability) || approvedCommands.length > 0);
  // Model-facing guidance is a snapshot, never an authorization mechanism.
  Object.defineProperty(provider, 'approvedCommands', { value: Object.freeze([...approvedCommands]) });
  Object.defineProperty(provider, 'strictCommands', { value: enforceStrictCommands });
  return provider;
};

const requireMethod = (executor, name) => {
  if (!executor || typeof executor[name] !== 'function') throw new TypeError(`EXECUTOR_${name.toUpperCase()}_MISSING`);
};

/** Register the controlled executor behind strict, provider-neutral tools. */
export const registerExecutorTools = (registry, executor, {
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  networkAdapter,
  workspace,
  includeReadOnlyPatchTools = true,
  webLookupCache,
  browserFallback,
  webFetchFailureThreshold = 2,
  maxWebFetchFailures = 8
} = {}) => {
  requireMethod(executor, 'shell');
  requireMethod(executor, 'writeFile');
  requireMethod(executor, 'test');
  // Per-registry in-memory applied-write ledger (Fix 1c): path+content hash → digests.
  const appliedWrites = new Map();
  const getLease = typeof leaseProvider === 'function' ? leaseProvider : () => undefined;
  const effectMetadata = capability => ({ actionClass: 'SIDE_EFFECT', capability,
    ...(typeof leaseProvider?.canLease === 'function' ? { available: leaseProvider.canLease(capability) } : {}) });
  const commandMetadata = capability => ({ ...effectMetadata(capability),
    ...(Array.isArray(leaseProvider?.approvedCommands) ? { approvedCommands: leaseProvider.approvedCommands } : {}) });
  const leaseGuidance = Array.isArray(leaseProvider?.approvedCommands)
    ? (leaseProvider?.strictCommands
      ? ` Lease-approved executables (STRICT): ${JSON.stringify(leaseProvider.approvedCommands)}. Any executable outside this allowlist is strictly blocked by host policy and will fail with SAFETY_COMMAND_NOT_ALLOWED. Do not wrap commands in cmd, powershell, or another shell. Pass the executable in command and each argument separately in args, with a workspace-relative cwd.`
      : ` Lease-approved executables: ${JSON.stringify(leaseProvider.approvedCommands)}. An executable outside this list is not pre-authorized. Jev decides whether that command can run once or must ask the user. A clear inspection such as --version may proceed when Jev allows it. Installing software or an opaque program still asks the user once, does not gain administrator rights, and does not join the automatic allow list. Do not conclude the machine cannot install software before that question. Do not wrap the command in cmd, powershell, or another shell. Executor restrictions still apply. Pass the executable in command and each argument separately in args, with a workspace-relative cwd.`)
    : '';
  const envGuidance = ' Non-secret OS/registry environment variables are inherited automatically; under FULL_ACCESS OS credential env vars are inherited automatically, while under REQUIRE_APPROVAL pass inheritEnv to request specific credential vars (user approval required). Use env for non-secret per-command overrides.';
  const commandGuidance = `${leaseGuidance}${envGuidance} ${SELF_TERMINATION_GUIDANCE} ${BUILD_EXECUTION_GUIDANCE} ${BINARY_INSPECTION_GUIDANCE}`;
  const testCommandGuidance = `${leaseGuidance}${envGuidance} Use timeoutMs (default 15000 ms, max 1800000 ms) matching suite duration and follow shell.execute rules for builds/timeouts/live verification.`;
  const executeWithLease = async (capability, input, operation, context) => {
    let lease;
    let effectStarted = false;
    try {
      lease = await getLease({ capability, request: input, context });
      if (typeof leaseProvider === 'function' && !lease) throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED);
      await onLeaseStarted?.({ capability, request: input, lease, context });
      effectStarted = true;
      const result = await operation(lease);
      await onLeaseConsumed?.({ capability, request: input, lease, result, context });
      return result;
    } catch (error) {
      // Include provider and approval failures: a provider may have issued or
      // persisted a lease before a later callback failed.
      try {
        await onLeaseFailed?.({ capability, request: input, lease, error, context });
      } catch {
        // Cleanup/reporting failures must not replace the original error. The next runtime reconciliation can still revoke the lease.
      }
      // Plain preparation errors are internal callback failures, not public
      // domain codes inferred from their messages. Cleanup receives the original
      // error above; structured safety/approval errors and executor errors pass through.
      if (!effectStarted && !error?.code) throw new Error('Lease preparation failed', { cause: error });
      throw error;
    }
  };

  const assertValidShellCommandArgs = (toolName, input) => {
    const mismatch = detectShellWrapperFlagMismatch(input?.command, input?.args);
    if (!mismatch) return;
    const error = new Error(`TOOL_INVALID_INPUT: ${mismatch.message}`);
    error.code = 'TOOL_INVALID_INPUT';
    error.causeCode = mismatch.causeCode;
    error.details = { name: toolName, path: 'input.args', causeCode: mismatch.causeCode };
    throw error;
  };

  const normalizeCommandInput = (raw) => {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)
      && raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
      return {
        ...raw,
        env: Object.entries(raw.env).map(([name, value]) => ({ name, value }))
      };
    }
    return raw;
  };
  const toExecutorCommandRequest = (input) => {
    if (!Array.isArray(input?.env)) return input;
    const envObj = {};
    for (const item of input.env) {
      envObj[item.name] = item.value;
    }
    return { ...input, env: envObj };
  };

  registry.register({
    name: 'shell.execute',
    description: 'Run one explicitly approved executable in the authorized workspace.' + commandGuidance,
    inputSchema: commandInputSchema,
    outputSchema: processOutputSchema,
    readOnly: false,
    metadata: commandMetadata(CAPABILITIES.SHELL),
    normalizeInput: normalizeCommandInput,
    handler: async (input, context) => {
      assertValidShellCommandArgs('shell.execute', input);
      const request = toExecutorCommandRequest(input);
      return fitProcessOutputToRegistryBudget(pickDeclared(
        await executeWithLease(CAPABILITIES.SHELL, request, (lease) => executor.shell(request, { lease, signal: context?.signal }), context),
        processOutputSchema
      ));
    }
  });
  registry.register({
    name: 'file.write',
    description: 'Write UTF-8 text to one explicitly approved file in the workspace. Supply expectedDigest from the latest workspace read (null for a new file). The host checks the source version before and after approval; a conflict requires a fresh read.',
    inputSchema: writeInputSchema,
    outputSchema: writeOutputSchema,
    readOnly: false,
    metadata: effectMetadata(CAPABILITIES.WRITE_FILE),
    normalizeInput: (raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
      if (typeof raw.expectedDigest === 'string') {
        const cleaned = raw.expectedDigest.trim().toLowerCase();
        if (cleaned === '' || cleaned === 'null' || cleaned === 'none') {
          return { ...raw, expectedDigest: null };
        }
      }
      return raw;
    },
    handler: async (input, context) => {
      let request = input;
      let hostFileReview;
      let currentDigest = null;
      let resolvedPath = typeof input.path === 'string' ? input.path : '';
      assertSuperagentMandatePathAllowed(resolvedPath, typeof workspace?.root === 'string' ? workspace.root : undefined);
      if (workspace && typeof workspace.read === 'function') {
        let current;
        try { current = await workspace.read(input.path, 1); }
        catch (error) {
          if (!String(error.message).startsWith('WORKSPACE_NOT_FOUND:')) throw error;
          current = null;
        }
        currentDigest = current?.digest ?? null;
        resolvedPath = current?.path ?? input.path;
        const expected = typeof input.expectedDigest === 'string' ? input.expectedDigest.toLowerCase().replace(/^(?!sha256:)/, 'sha256:') : input.expectedDigest;
        if (expected !== undefined && expected !== currentDigest) throw new TextPatchError('WRITE_STALE_DIGEST');
        request = { ...input, expectedDigest: currentDigest };
        // Build review data from the host's read, never from model-supplied
        // preview fields. Large/unreadable sources fall back to new-content preview.
        try {
          const before = current ? await readCompleteText(workspace, input.path, { maxBytes: MAX_PATCH_FILE_BYTES }) : null;
          if (before && before.digest !== currentDigest) throw new TextPatchError('WRITE_STALE_DIGEST');
          hostFileReview = { ...diffPreview(before?.content ?? '', input.content, resolvedPath),
            path: request.path, contentDigest: textDigest(input.content) };
        } catch (error) {
          if (error?.code === 'WRITE_STALE_DIGEST') throw error;
          // Preview availability must not change write authorization semantics.
        }
      }
      const writeKey = ledgerKey(resolvedPath, ledgerDigest(String(input.content ?? '')));
      const prior = appliedWrites.get(writeKey);
      if (prior) {
        touchLedger(appliedWrites, writeKey, prior);
        if (currentDigest === prior.afterDigest) {
          return pickDeclared({
            ok: true,
            action: 'write_file',
            path: resolvedPath,
            bytesWritten: 0,
            contentDigest: prior.afterDigest,
            lease: null,
            state: 'OBSERVED',
            idempotentReplay: true
          }, writeOutputSchema);
        }
        if (currentDigest !== null && currentDigest !== prior.beforeDigest) {
          throw new TextPatchError('WRITE_STALE_DIGEST');
        }
      }
      const writeResult = await executeWithLease(CAPABILITIES.WRITE_FILE, request, (lease) => executor.writeFile(request, { lease, signal: context?.signal }),
        { ...context, hostFileReview });
      // Ledger write after lease consumed, before registry output validation (Fix 1c / B4).
      touchLedger(appliedWrites, writeKey, {
        beforeDigest: currentDigest,
        afterDigest: writeResult.contentDigest
      });
      const syntaxWarning = checkEditedFileSyntax(resolvedPath || request.path, request.content);
      return pickDeclared(
        syntaxWarning ? { ...writeResult, syntaxWarning } : writeResult,
        writeOutputSchema
      );
    }
  });
  if (workspace && typeof workspace.read === 'function') {
    if (includeReadOnlyPatchTools) {
      registry.register({
        name: 'file.diff',
        description: 'Compare one authorized workspace file with supplied base text and return a bounded unified diff.',
        inputSchema: diffInputSchema,
        outputSchema: diffOutputSchema,
        readOnly: true,
        metadata: { actionClass: 'OBSERVE' },
        handler: async ({ path, baseContent, maxChars = MAX_FILE_CHARS }) => {
          const current = await readCompleteText(workspace, path, { maxChars });
          const preview = diffPreview(baseContent, current.content, current.path);
          return {
            ok: true,
            action: 'diff_file',
            path: current.path,
            beforeDigest: textDigest(baseContent),
            afterDigest: current.digest,
            changed: baseContent !== current.content,
            ...preview
          };
        }
      });
    }
    registry.register({
      name: 'file.patch',
      description: 'Apply small exact replacements to a complete authorized workspace file (source and result up to 1 MiB UTF-8; each replacement up to 256 KiB). Prefer small separate patches within tool-call argument limits. Each oldText must match expectedCount (default 1) exact occurrences: in files with repeated sections or logs, include enough unique surrounding lines in oldText so it matches once (or set expectedCount when replacing all identical occurrences). Optional expectedDigest accepts sha256:hex or the same 64 hex digits and rejects stale content.',
      inputSchema: patchInputSchema,
      outputSchema: patchOutputSchema,
      readOnly: false,
      metadata: effectMetadata(CAPABILITIES.WRITE_FILE),
      handler: async ({ path, expectedDigest, replacements }, context) => {
        assertSuperagentMandatePathAllowed(path, typeof workspace?.root === 'string' ? workspace.root : undefined);
        const current = await readCompleteText(workspace, path, { maxBytes: MAX_PATCH_FILE_BYTES });
        const normalized = normalizeReplacements(replacements);
        const patchKey = ledgerKey(current.path, ledgerDigest(normalized));
        const prior = appliedWrites.get(patchKey);
        if (prior) {
          touchLedger(appliedWrites, patchKey, prior);
          if (current.digest === prior.afterDigest) {
            return pickDeclared({
              ok: true,
              action: 'patch_file',
              path: current.path,
              beforeDigest: prior.beforeDigest,
              afterDigest: prior.afterDigest,
              diff: typeof prior.diff === 'string' ? prior.diff : '',
              ...(prior.diffTruncated !== undefined ? { diffTruncated: prior.diffTruncated } : {}),
              bytesWritten: 0,
              contentDigest: prior.afterDigest,
              lease: null,
              state: 'OBSERVED',
              idempotentReplay: true
            }, patchOutputSchema);
          }
          if (current.digest !== prior.beforeDigest) throw new TextPatchError('PATCH_STALE_DIGEST');
          // digest === beforeDigest: fall through and re-apply via the normal path.
        }
        const content = applyTextPatch(current.content, replacements, expectedDigest);
        const afterDigest = textDigest(content);
        const preview = diffPreview(current.content, content, current.path);
        const writeResult = await executeWithLease(CAPABILITIES.WRITE_FILE, { path: current.path, content }, async (lease) => {
          const latest = await workspace.read(current.path);
          if (latest.digest !== current.digest) throw new TextPatchError('PATCH_STALE_DIGEST');
          return executor.writeFile({ path: current.path, content, expectedDigest: current.digest }, { lease, signal: context?.signal });
        }, { ...context, hostFileReview: { ...preview, path: current.path, contentDigest: afterDigest } });
        // Ledger must be written even if registry later rejects the output (AFTER_EFFECT path).
        touchLedger(appliedWrites, patchKey, {
          beforeDigest: current.digest,
          afterDigest,
          diff: preview.diff,
          diffTruncated: preview.diffTruncated
        });
        const syntaxWarning = checkEditedFileSyntax(current.path, content);
        return pickDeclared({
          ok: true,
          action: 'patch_file',
          path: current.path,
          beforeDigest: current.digest,
          afterDigest,
          ...preview,
          bytesWritten: writeResult.bytesWritten,
          contentDigest: writeResult.contentDigest ?? afterDigest,
          lease: writeResult.lease ?? null,
          ...(writeResult.state === 'OBSERVED' ? { state: 'OBSERVED' } : {}),
          ...(syntaxWarning ? { syntaxWarning } : {})
        }, patchOutputSchema);
      }
    });
  }
  registry.register({
    name: 'test.execute',
    description: 'Run one explicitly approved test command in the authorized workspace.' + testCommandGuidance,
    inputSchema: commandInputSchema,
    outputSchema: processOutputSchema,
    readOnly: false,
    metadata: { ...commandMetadata(CAPABILITIES.TEST),
      ...(executor instanceof RestrictedWindowsExecutor ? { processObservationPolicy: 'RESTRICTED_WINDOWS_NO_PRELOAD' } : {}) },
    normalizeInput: normalizeCommandInput,
    handler: async (input, context) => {
      assertValidShellCommandArgs('test.execute', input);
      const request = toExecutorCommandRequest(input);
      return fitProcessOutputToRegistryBudget(pickDeclared(
        await executeWithLease(CAPABILITIES.TEST, request, (lease) => executor.test(request, { lease, signal: context?.signal }), context),
        processOutputSchema
      ));
    }
  });
  if (networkAdapter) {
    if (typeof networkAdapter.request !== 'function') throw new TypeError('EXECUTOR_NETWORK_ADAPTER_INVALID');
    const MAX_WEB_FETCH_REDIRECTS = 3;
    const MAX_WEB_CACHE_ENTRIES = 64;
    const perUrlFailureThreshold = Number.isInteger(webFetchFailureThreshold) && webFetchFailureThreshold >= 1
      ? webFetchFailureThreshold
      : 2;
    const runFailureBudget = Number.isInteger(maxWebFetchFailures) && maxWebFetchFailures >= 1
      ? maxWebFetchFailures
      : 8;
    const webFetchFailureState = new Map();
    let totalWebFetchFailures = 0;
    let lastWebFetchFailureMeta = {};
    const recordWebFetchFailure = (keys, meta = {}) => {
      const uniqueKeys = [...new Set(keys.filter((k) => typeof k === 'string' && k))];
      let maxConsecutive = 0;
      for (const key of uniqueKeys) {
        const prev = webFetchFailureState.get(key);
        const nextCount = (prev?.consecutiveFailures ?? 0) + 1;
        const entry = {
          consecutiveFailures: nextCount,
          lastErrorCode: meta.errorCode ?? prev?.lastErrorCode,
          lastTimedOut: meta.timedOut === true,
          lastCauseCode: meta.causeCode ?? prev?.lastCauseCode
        };
        webFetchFailureState.set(key, entry);
        if (nextCount > maxConsecutive) maxConsecutive = nextCount;
      }
      totalWebFetchFailures += 1;
      lastWebFetchFailureMeta = {
        lastErrorCode: meta.errorCode,
        lastTimedOut: meta.timedOut === true,
        lastCauseCode: meta.causeCode
      };
      return maxConsecutive;
    };
    const resetWebFetchFailure = (keys) => {
      for (const key of keys) {
        if (typeof key === 'string' && key) webFetchFailureState.delete(key);
      }
    };
    const isOperationalNetworkError = (error) => {
      const code = error?.code;
      if (code === 'EXECUTOR_NETWORK_FAILED' || code === 'EXECUTOR_NETWORK_TIMEOUT') return true;
      if (code === SAFETY_ERROR_CODES.NETWORK_RESOLVED_FORBIDDEN && error?.causeCode !== 'PRIVATE_IP_BLOCKED') {
        return true;
      }
      return false;
    };
    const cacheableLookupResult = (outcome) => Boolean(outcome) && (
      outcome.ok === true
      || outcome.errorCode === 'WEB_SOURCE_CHALLENGE'
      || outcome.errorCode === 'WEB_PAGE_EMPTY'
      || [403, 404, 410].includes(outcome.status)
    );
    const cacheSet = (key, outcome) => {
      if (!webLookupCache || !key || !cacheableLookupResult(outcome)) return;
      if (webLookupCache.size >= MAX_WEB_CACHE_ENTRIES && !webLookupCache.has(key)) {
        const oldestKey = webLookupCache.keys().next().value;
        if (oldestKey !== undefined) webLookupCache.delete(oldestKey);
      }
      webLookupCache.set(key, structuredClone(outcome));
    };
    const cachedLookupResult = (key) => {
      const hit = key ? webLookupCache?.get(key) : undefined;
      if (!hit) return undefined;
      const cloned = structuredClone(hit);
      if (cloned.ok === false && typeof cloned.message === 'string') {
        cloned.message = `${cloned.message} (cached from earlier in this run; choose a different source)`;
      }
      return cloned;
    };
    for (const tool of webLookupTools) registry.register({
      ...tool,
      readOnly: false,
      metadata: effectMetadata(CAPABILITIES.NETWORK),
      handler: async (input, context) => {
        const request = webLookupRequest(tool.name, input);
        if (!request) throw new SafetyError(SAFETY_ERROR_CODES.NETWORK_INVALID, 'web lookup request');
        const cacheKey = normalizeWebLookupCacheKey(tool.name, input);
        if (tool.name !== WEB_FETCH) {
          const engines = input.engine ? [input.engine] : SEARCH_FALLBACK_ORDER;
          let firstFailure;
          for (const engine of engines) {
            const attemptInput = { ...input, engine };
            const attemptRequest = webLookupRequest(tool.name, attemptInput);
            if (!attemptRequest) continue;
            const attemptCacheKey = normalizeWebLookupCacheKey(tool.name, attemptInput);
            let outcome;
            try {
              outcome = await executeWithLease(CAPABILITIES.NETWORK, attemptRequest, async (lease) => {
                const cached = cachedLookupResult(attemptCacheKey);
                if (cached) return cached;
                const rawResponse = await networkAdapter.request(attemptRequest, { lease, signal: context?.signal });
                const fresh = webLookupResult(tool.name, attemptInput, rawResponse);
                if (Number.isInteger(rawResponse?.durationMs) && rawResponse.durationMs >= 0) {
                  fresh.httpDurationMs = rawResponse.durationMs;
                }
                cacheSet(attemptCacheKey, fresh);
                return fresh;
              }, { ...context, toolName: tool.name, searchQuery: input.query, searchEngine: engine });
            } catch (error) {
              if (input.engine || engine === engines[engines.length - 1]) {
                if (firstFailure) return firstFailure;
                throw error;
              }
              continue;
            }
            if (outcome?.ok === true) return outcome;
            firstFailure ??= outcome;
          }
          return firstFailure;
        }
        let currentUrl = new URL(input.url).href;
        let currentRequest = request;
        const initialCached = cachedLookupResult(cacheKey);
        if (initialCached?.ok !== true) {
          const priorFailure = cacheKey ? webFetchFailureState.get(cacheKey) : undefined;
          if (priorFailure && priorFailure.consecutiveFailures >= perUrlFailureThreshold) {
            return webLookupCircuitOpenOutcome(currentUrl, {
              consecutiveFailures: priorFailure.consecutiveFailures,
              lastErrorCode: priorFailure.lastErrorCode,
              lastTimedOut: priorFailure.lastTimedOut,
              lastCauseCode: priorFailure.lastCauseCode
            });
          }
          if (totalWebFetchFailures >= runFailureBudget) {
            return webLookupCircuitOpenOutcome(currentUrl, {
              consecutiveFailures: priorFailure?.consecutiveFailures ?? 1,
              lastErrorCode: lastWebFetchFailureMeta.lastErrorCode,
              lastTimedOut: lastWebFetchFailureMeta.lastTimedOut,
              lastCauseCode: lastWebFetchFailureMeta.lastCauseCode,
              budgetExceeded: true,
              totalFailures: totalWebFetchFailures,
              maxTotalFailures: runFailureBudget
            });
          }
        }
        const visited = new Set([currentUrl]);
        for (let hops = 0; ; hops += 1) {
          const hopCacheKey = normalizeWebLookupCacheKey(WEB_FETCH, { url: currentUrl });
          if (hops > 0) {
            const hopFailure = hopCacheKey ? webFetchFailureState.get(hopCacheKey) : undefined;
            if (hopFailure && hopFailure.consecutiveFailures >= perUrlFailureThreshold) {
              return webLookupCircuitOpenOutcome(currentUrl, {
                consecutiveFailures: hopFailure.consecutiveFailures,
                lastErrorCode: hopFailure.lastErrorCode,
                lastTimedOut: hopFailure.lastTimedOut,
                lastCauseCode: hopFailure.lastCauseCode
              });
            }
          }
          const failureKeys = hops === 0 && cacheKey && cacheKey !== hopCacheKey
            ? [hopCacheKey, cacheKey]
            : [hopCacheKey];
          try {
            const outcome = await executeWithLease(CAPABILITIES.NETWORK, currentRequest, async (lease) => {
              const cached = cachedLookupResult(hopCacheKey) ?? (hops === 0 ? cachedLookupResult(cacheKey) : undefined);
              if (cached) {
                if (cached.ok === false) {
                  const count = recordWebFetchFailure(failureKeys, {
                    errorCode: cached.errorCode,
                    timedOut: cached.timedOut === true,
                    causeCode: cached.causeCode
                  });
                  cached.consecutiveFailures = count;
                }
                return cached;
              }
              const rawResponse = await networkAdapter.request(currentRequest, { lease, signal: context?.signal });
              let fresh = webLookupResult(WEB_FETCH, { ...input, url: currentUrl }, rawResponse);
              if (Number.isInteger(rawResponse?.durationMs) && rawResponse.durationMs >= 0) {
                fresh.httpDurationMs = rawResponse.durationMs;
              }
              if (hops > 0) {
                fresh.redirectHops = hops;
              }
              if (fresh?.ok === false && fresh.errorCode === 'WEB_PAGE_EMPTY' && typeof browserFallback === 'function') {
                try {
                  const rendered = await browserFallback({ url: currentUrl, timeoutMs: 20_000, maxChars: 16_000 });
                  const renderedText = typeof rendered?.text === 'string' ? rendered.text.trim() : '';
                  if (renderedText && !/^(?:verify (?:that )?you are (?:a )?human|checking your browser|just a moment|loading[.…]*|加载中[.…]*)$/iu.test(renderedText)) {
                    fresh = {
                      ok: true,
                      status: Number.isInteger(rendered?.status) ? rendered.status : 200,
                      url: typeof rendered?.url === 'string' && rendered.url.trim() ? rendered.url.trim() : currentUrl,
                      ...(typeof rendered?.title === 'string' && rendered.title.trim() ? { title: rendered.title.trim().slice(0, 240) } : {}),
                      text: renderedText.slice(0, 16_000),
                      truncated: rendered?.truncated === true || renderedText.length > 16_000
                    };
                  }
                } catch {
                  // Keep original WEB_PAGE_EMPTY outcome if headless browser fallback fails.
                }
              }
              if (fresh?.ok === true) {
                resetWebFetchFailure(failureKeys);
              } else if (fresh?.ok === false) {
                const count = recordWebFetchFailure(failureKeys, {
                  errorCode: fresh.errorCode,
                  timedOut: fresh.timedOut === true,
                  causeCode: fresh.causeCode
                });
                fresh.consecutiveFailures = count;
                if (count >= perUrlFailureThreshold && typeof fresh.message === 'string') {
                  fresh.message = `${fresh.message} (同 URL 已连续失败 ${count} 次，后续请求将熔断降级，请换其他来源或使用 web.search)`;
                }
              }
              cacheSet(hopCacheKey, fresh);
              if (hops === 0 && cacheKey && cacheKey !== hopCacheKey) cacheSet(cacheKey, fresh);
              return fresh;
            }, { ...context, toolName: WEB_FETCH, ...(hops > 0 ? { redirectHops: hops } : {}) });
            return outcome;
          } catch (error) {
            if (error instanceof SafetyError && error.code === SAFETY_ERROR_CODES.NETWORK_REDIRECT_FORBIDDEN
              && error.redirectLocation && hops < MAX_WEB_FETCH_REDIRECTS) {
              const nextUrl = resolvePublicRedirectUrl(currentUrl, error.redirectLocation);
              const nextRequest = nextUrl ? webLookupRequest(WEB_FETCH, { url: nextUrl }) : undefined;
              if (nextUrl && nextRequest && !visited.has(nextUrl)) {
                visited.add(nextUrl);
                currentUrl = nextUrl;
                currentRequest = nextRequest;
                continue;
              }
            }
            if (isOperationalNetworkError(error)) {
              recordWebFetchFailure(failureKeys, {
                errorCode: error.code,
                timedOut: error.timedOut === true,
                causeCode: error.causeCode
              });
            }
            throw error;
          }
        }
      }
    });
    const resolveNetworkRequestTarget = (input = {}) => {
      const scheme = input?.scheme === 'http' ? 'http' : 'https';
      const rawHost = typeof input?.host === 'string' ? input.host.trim() : '';
      const hostPart = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
      const defaultPort = scheme === 'http' ? 80 : 443;
      const portPart = Number.isInteger(input?.port) && input.port !== defaultPort ? `:${input.port}` : '';
      const rawPath = typeof input?.path === 'string' && input.path.trim() ? input.path.trim() : '/';
      const pathPart = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
      const url = `${scheme}://${hostPart}${portPart}${pathPart}`;
      const method = typeof input?.method === 'string' ? input.method.toUpperCase() : 'GET';
      const lookupKey = (method === 'GET' || method === 'HEAD')
        ? normalizeWebLookupCacheKey(WEB_FETCH, { url })
        : undefined;
      const key = lookupKey ?? `network.request:${method}:${url.toLowerCase()}`;
      return { url, key };
    };
    const networkRequestCircuitOpenOutcome = (url, options = {}) => {
      const base = webLookupCircuitOpenOutcome(url, options);
      return {
        ok: false,
        status: null,
        aborted: false,
        timedOut: base.timedOut === true,
        truncated: false,
        body: '',
        durationMs: 0,
        action: CAPABILITIES.NETWORK,
        errorCode: base.errorCode,
        ...(base.causeCode ? { causeCode: base.causeCode } : {}),
        message: base.message,
        nextAction: base.nextAction,
        circuitBroken: true,
        consecutiveFailures: base.consecutiveFailures ?? 2,
        lease: null
      };
    };
    registry.register({
      name: 'network.request',
      description: 'Fetch one public http(s) URL. You choose the host and path, and you decide whether that URL is appropriate and safe for this task. Skip unrelated sites, credential endpoints, and anything you would not open yourself. Private, local, and metadata addresses are rejected. Redirects are not followed; request the final URL instead.',
      inputSchema: networkInputSchema,
      outputSchema: networkOutputSchema,
      readOnly: false,
      metadata: effectMetadata(CAPABILITIES.NETWORK),
      handler: async (input, context) => {
        const { url: targetUrl, key: failureKey } = resolveNetworkRequestTarget(input);
        const priorFailure = failureKey ? webFetchFailureState.get(failureKey) : undefined;
        if (priorFailure && priorFailure.consecutiveFailures >= perUrlFailureThreshold) {
          return pickDeclared(
            networkRequestCircuitOpenOutcome(targetUrl, {
              consecutiveFailures: priorFailure.consecutiveFailures,
              lastErrorCode: priorFailure.lastErrorCode,
              lastTimedOut: priorFailure.lastTimedOut,
              lastCauseCode: priorFailure.lastCauseCode
            }),
            networkOutputSchema
          );
        }
        if (totalWebFetchFailures >= runFailureBudget) {
          return pickDeclared(
            networkRequestCircuitOpenOutcome(targetUrl, {
              consecutiveFailures: priorFailure?.consecutiveFailures ?? 1,
              lastErrorCode: lastWebFetchFailureMeta.lastErrorCode,
              lastTimedOut: lastWebFetchFailureMeta.lastTimedOut,
              lastCauseCode: lastWebFetchFailureMeta.lastCauseCode,
              budgetExceeded: true,
              totalFailures: totalWebFetchFailures,
              maxTotalFailures: runFailureBudget
            }),
            networkOutputSchema
          );
        }
        try {
          const raw = await executeWithLease(
            CAPABILITIES.NETWORK,
            input,
            async (lease) => {
              const res = await networkAdapter.request(input, { lease, signal: context?.signal });
              if (res?.ok === true) {
                resetWebFetchFailure([failureKey]);
                return res;
              }
              if (res?.ok === false) {
                const count = recordWebFetchFailure([failureKey], {
                  errorCode: res.errorCode ?? (Number.isInteger(res.status) ? `HTTP_${res.status}` : undefined),
                  timedOut: res.timedOut === true,
                  causeCode: res.causeCode
                });
                const enriched = { ...res, consecutiveFailures: count };
                if (count >= perUrlFailureThreshold) {
                  const hint = `(同目标已连续失败 ${count} 次，后续请求将熔断降级，请换其他来源或使用 web.search)`;
                  enriched.message = typeof enriched.message === 'string' && enriched.message.trim()
                    ? `${enriched.message} ${hint}`
                    : hint;
                }
                return enriched;
              }
              return res;
            },
            { ...context, toolName: 'network.request' }
          );
          return pickDeclared(raw, networkOutputSchema);
        } catch (error) {
          if (isOperationalNetworkError(error)) {
            recordWebFetchFailure([failureKey], {
              errorCode: error.code,
              timedOut: error.timedOut === true,
              causeCode: error.causeCode
            });
          }
          throw error;
        }
      }
    });
  }
  return registry;
};
