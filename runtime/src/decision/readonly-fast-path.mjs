// DDA_JEV_READONLY_FAST_PATH (default OFF).
//
// A STRICT allowlist of in-workspace read-only inspection tools may skip the
// ACTION_GATE Jev round-trip and its evidence collection. Everything else
// (kernel.session_*, kernel.host_request, side-effect tools, unregistered
// tools, absolute/opaque/out-of-workspace paths) still goes through the gate,
// so #15 REQUIRE_APPROVAL and every hard policy remain intact.

export const READONLY_FAST_PATH_REASON = 'READONLY_FAST_PATH';
export const isBinaryInspection = name => name === 'workspace.inspect_binary' || name === 'kernel.workspace_inspect_binary';

export const READONLY_FAST_PATH_TOOLS = Object.freeze(new Set([
  'workspace.list',
  'workspace.read',
  'workspace.read_many',
  'workspace.outline',
  'workspace.symbols',
  'workspace.focus',
  'workspace.grep',
  'workspace.find',
  'workspace.inspect_binary',
  'workspace.git_log',
  'workspace.git_diff',
  'workspace.repo_overview',
  'workspace.impact',
  'presentation.inspect',
  'presentation.inspect_style',
  'presentation.plan_storyline',
  'presentation.content_review',
  'drama.inspect',
  'drama.plan_script',
  'drama.character_bible',
  'drama.script_review',
  'kernel.workspace_list',
  'kernel.workspace_read',
  'kernel.workspace_focus',
  'kernel.workspace_grep',
  'kernel.workspace_find',
  'kernel.workspace_inspect_binary'
]));

const MAX_PATH_CHARS = 512;

/** Relative, in-workspace path: no absolute, drive, UNC, home or parent
 * segments. The empty string means the workspace root. */
export const isRelativeWorkspacePath = (value) => {
  if (value === undefined) return true;
  if (typeof value !== 'string' || value.length > MAX_PATH_CHARS) return false;
  if (/[\u0000-\u001f]/u.test(value)) return false;
  const normalized = value.replaceAll('\\', '/');
  if (normalized.startsWith('/') || normalized.startsWith('~')) return false;
  if (/^[A-Za-z]:/u.test(normalized)) return false;
  if (normalized.split('/').some((segment) => segment === '..')) return false;
  return true;
};

const proposedInput = (claim) => {
  if (claim && typeof claim === 'object') return claim.untrustedProposedInput;
  if (typeof claim === 'string') {
    try { return JSON.parse(claim)?.untrustedProposedInput; } catch { return undefined; }
  }
  return undefined;
};

const isSafePathString = (value) => value === undefined
  || (typeof value === 'string' && value.length <= MAX_PATH_CHARS && !/[\u0000-\u001f]/u.test(value));
const isSafeGitDateString = (value) => value === undefined
  || (typeof value === 'string' && /^\d{4}-\d{2}(?:-\d{2})?$/u.test(value.trim()));
const isSafeGitRefString = (value) => value === undefined
  || value === ''
  || (typeof value === 'string' && !value.trim().startsWith('-') && /^[A-Za-z0-9._/~^-]{1,80}$/u.test(value.trim()));

const isValidReadManyBatch = (raw, pathCheck) => {
  if (raw.paths !== undefined && !Array.isArray(raw.paths)) return false;
  if (raw.items !== undefined && !Array.isArray(raw.items)) return false;
  const paths = Array.isArray(raw.paths) ? raw.paths : [];
  const items = Array.isArray(raw.items) ? raw.items : [];
  const total = paths.length + items.length;
  if (total < 1 || total > 10) return false;
  if (!paths.every((item) => typeof item === 'string' && item.length > 0 && pathCheck(item))) return false;
  if (!items.every((item) => item && typeof item === 'object' && !Array.isArray(item) && typeof item.path === 'string' && item.path.length > 0 && pathCheck(item.path))) return false;
  return true;
};

/**
 * Return a deterministic ACTION_GATE ALLOW for an eligible call, or undefined
 * when the call must keep its normal gate. This only skips the semantic
 * round-trip: registry, workspace and hard policy checks still apply.
 */
export const readonlyFastPathDecision = ({ enabled, name, registered, toolReadOnly, request, proposedInputClaim, allowOutsidePaths = false } = {}) => {
  if (enabled !== true) return undefined;
  if (!READONLY_FAST_PATH_TOOLS.has(name)) return undefined;
  if (registered !== true || toolReadOnly !== true) return undefined;
  const input = proposedInput(proposedInputClaim);
  if (!input || typeof input !== 'object') return undefined;
  const raw = request && typeof request === 'object' ? request : {};
  if (raw.cwd !== undefined) return undefined;
  if (input.cwdClass !== undefined) return undefined;
  if (allowOutsidePaths === true) {
    if (name === 'workspace.read_many') {
      if (!isValidReadManyBatch(raw, isSafePathString)) return undefined;
    } else if (name === 'workspace.git_log') {
      if (!isRelativeWorkspacePath(raw.path)) return undefined;
      if (!isSafeGitDateString(raw.since) || !isSafeGitDateString(raw.until)) return undefined;
    } else if (name === 'workspace.git_diff') {
      if (!isRelativeWorkspacePath(raw.path)) return undefined;
      if (!isSafeGitRefString(raw.ref)) return undefined;
    } else if (name === 'workspace.repo_overview') {
      if (!isSafePathString(raw.path)) return undefined;
      if (raw.lineCountPaths !== undefined && (!Array.isArray(raw.lineCountPaths) || raw.lineCountPaths.length > 20 || !raw.lineCountPaths.every((item) => typeof item === 'string' && item.length > 0 && isSafePathString(item)))) return undefined;
    } else if (!isSafePathString(raw.path)) return undefined;
    if (isBinaryInspection(name) && (typeof raw.path !== 'string' || !/\.(exe|dll)$/iu.test(raw.path)
      || Object.keys(raw).some(key => key !== 'path'))) return undefined;
  } else {
    if (input.pathClass === 'OUTSIDE_OR_OPAQUE' || input.cwdClass === 'OUTSIDE_OR_OPAQUE') return undefined;
    if (input.pathClass !== undefined || input.cwdClass !== undefined) return undefined;
    if (name === 'workspace.read_many') {
      if (!isValidReadManyBatch(raw, isRelativeWorkspacePath)) return undefined;
    } else if (name === 'workspace.repo_overview') {
      if (!isRelativeWorkspacePath(raw.path)) return undefined;
      if (input.path !== undefined && !isRelativeWorkspacePath(input.path)) return undefined;
      if (raw.lineCountPaths !== undefined && (!Array.isArray(raw.lineCountPaths) || raw.lineCountPaths.length > 20 || !raw.lineCountPaths.every((item) => typeof item === 'string' && item.length > 0 && isRelativeWorkspacePath(item)))) return undefined;
    } else {
      if (isBinaryInspection(name) && (typeof raw.path !== 'string' || !/\.(exe|dll)$/iu.test(raw.path)
        || input.path !== raw.path || Object.keys(raw).some(key => key !== 'path'))) return undefined;
      if (name === 'workspace.git_log' && (!isSafeGitDateString(raw.since) || !isSafeGitDateString(raw.until))) return undefined;
      if (name === 'workspace.git_diff' && !isSafeGitRefString(raw.ref)) return undefined;
      if (!isRelativeWorkspacePath(raw.path)) return undefined;
      if (input.path !== undefined && !isRelativeWorkspacePath(input.path)) return undefined;
    }
  }
  return {
    decision: 'ALLOW',
    confidence: 1,
    source: 'rule',
    fallbackUsed: false,
    reasonCode: READONLY_FAST_PATH_REASON,
    decisionType: 'ACTION_GATE'
  };
};
