import { posix } from 'node:path';
import { insideRoot } from '../filesystem-access.mjs';
import { toolResultDecisionClaim } from './evidence-claim.mjs';
import { READONLY_FAST_PATH_TOOLS } from './readonly-fast-path.mjs';
import { sanitizeOutput } from '../runtime-safety-monitor.mjs';

const safeRelative = value => typeof value === 'string' && value.length <= 96
  && !/[:\u0000-\u001f]/u.test(value) && !value.replaceAll('\\', '/').startsWith('/')
  && !value.replaceAll('\\', '/').split('/').some(part => part === '.' || part === '..');
const isSource = path => /\.(?:[cm]?[jt]sx?|py|rs|go|java|cs|rb)$/iu.test(path);
const isTest = path => /(?:^|\/)(?:test|tests|__tests__)\//iu.test(path)
  || /(?:^|\/)(?:test[-_][^/]+|[^/]+\.(?:test|spec))\.[cm]?[jt]sx?$/iu.test(path);

const GIT_GREP_FLAGS = new Set([
  '--heading', '--break', '--line-number', '--column', '--ignore-case', '--fixed-strings',
  '--word-regexp', '--extended-regexp', '--basic-regexp', '--files-with-matches',
  '--files-without-match', '--name-only', '--count', '--quiet', '--only-matching',
  '--invert-match', '--no-color', '--no-textconv'
]);
const GIT_LS_FILES_FLAGS = new Set(['--cached', '--stage', '--full-name', '-z', '-c', '-s', '--others', '--exclude-standard', '--modified', '--deleted']);
const GIT_REV_PARSE_FLAGS = new Set([
  '--show-toplevel', '--show-prefix', '--is-inside-work-tree', '--is-bare-repository',
  '--abbrev-ref', '--short', '--verify', '--git-dir', '--git-common-dir', '--symbolic-full-name'
]);
const GIT_STATUS_FLAGS = new Set([
  '-s', '--short', '-b', '--branch', '--show-stash', '--porcelain', '--porcelain=v1', '--porcelain=v2',
  '--long', '-v', '--verbose', '-u', '-uno', '-unormal', '-uall',
  '--untracked-files', '--untracked-files=no', '--untracked-files=normal', '--untracked-files=all',
  '--ignored', '--ignored=traditional', '--ignored=no', '--ignored=matching',
  '-z', '--column', '--no-column', '--ahead-behind', '--no-ahead-behind',
  '--renames', '--no-renames', '--no-lock-index'
]);
const GIT_BRANCH_READONLY_FLAGS = new Set([
  '--show-current', '--list', '-l', '-a', '--all', '-r', '--remotes', '-v', '-vv', '--verbose',
  '--abbrev', '--no-abbrev', '--merged', '--no-merged', '--contains', '--no-contains',
  '--points-at', '--sort', '--format', '--no-color', '--color'
]);
const GIT_BRANCH_MUTATION_FLAGS = new Set([
  '-d', '-D', '--delete', '-m', '-M', '--move', '-c', '-C', '--copy', '-f', '--force',
  '-u', '--set-upstream-to', '--unset-upstream', '--edit-description', '--create-reflog', '--track', '--no-track'
]);
const GIT_FORBIDDEN_GLOBAL_OR_EXEC_FLAGS = [
  '--textconv', '--open-files-in-pager', '--ext-diff', '--output', '-o', '--exec', '--git-dir='
];
const literalGitPath = path => safeRelative(path) && /^[\p{L}\p{N}_. /\\-]+$/u.test(path);
const safeGitReadOption = arg => !GIT_FORBIDDEN_GLOBAL_OR_EXEC_FLAGS.some(flag => arg === flag || arg.startsWith(`${flag}=`));
const isReadOnlyGitStatus = options => options.every(arg => GIT_STATUS_FLAGS.has(arg) || /^--untracked-files=(?:no|normal|all)$/u.test(arg) || /^--porcelain(?:=v[12])?$/u.test(arg) || /^--ignore-submodules(?:=(?:none|untracked|dirty|all))?$/u.test(arg));
const isReadOnlyGitBranch = options => {
  if (options.some(arg => GIT_BRANCH_MUTATION_FLAGS.has(arg) || arg.startsWith('--set-upstream-to='))) return false;
  if (options.length === 0) return true;
  let expectsValue = false;
  let hasReadOnlyFlag = false;
  for (const arg of options) {
    if (expectsValue) {
      expectsValue = false;
      continue;
    }
    if (arg === '--contains' || arg === '--no-contains' || arg === '--merged' || arg === '--no-merged' || arg === '--points-at' || arg === '--sort' || arg === '--format') {
      expectsValue = true;
      hasReadOnlyFlag = true;
      continue;
    }
    if (GIT_BRANCH_READONLY_FLAGS.has(arg) || /^--(?:sort|format|contains|no-contains|merged|no-merged|points-at|abbrev|color)=/u.test(arg) || /^-[alrv]+$/u.test(arg)) {
      hasReadOnlyFlag = true;
      continue;
    }
    return false;
  }
  return hasReadOnlyFlag && !expectsValue;
};
const isReadOnlyGitRemote = options => options.length === 0
  || (options.length === 1 && (options[0] === '-v' || options[0] === '--verbose'))
  || (options[0] === 'get-url' && options.length >= 2 && options.length <= 4 && options.every(safeGitReadOption))
  || (options[0] === 'show' && options.length >= 2 && options.length <= 4 && options.every(safeGitReadOption));
const isReadOnlyGitTag = options => options.length === 0
  || options.every(arg => arg === '-l' || arg === '--list' || arg === '-n' || /^--sort=/u.test(arg) || /^--contains(?:=|$)/u.test(arg) || /^--merged(?:=|$)/u.test(arg) || /^--points-at(?:=|$)/u.test(arg) || (!arg.startsWith('-') && options.some(flag => flag === '-l' || flag === '--list')));
const isReadOnlyGitStash = options => options.length >= 1 && (options[0] === 'list' || options[0] === 'show') && options.every(safeGitReadOption);
const isReadOnlyGitRevParse = (options, separator) => {
  if (separator !== -1 || options.length === 0 || options.length > 4) return false;
  if (options.some(arg => arg === '--parseopt' || arg === '--sq-quote')) return false;
  return options.every(arg => GIT_REV_PARSE_FLAGS.has(arg) || /^--short(?:=\d+)?$/u.test(arg) || /^[A-Za-z0-9_./@^~-]+$/u.test(arg))
    && options.some(arg => GIT_REV_PARSE_FLAGS.has(arg) || /^--short(?:=\d+)?$/u.test(arg));
};

const hasReadOnlyGrepPattern = args => {
  let explicitPattern = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-e') {
      index += 1;
      if (!args[index]) return false;
      explicitPattern = true;
    } else if (!GIT_GREP_FLAGS.has(arg) && !/^-[iInHhFlLqvwcEGoz]+$/u.test(arg)) {
      // A single positional pattern is allowed. Additional positional tokens
      // could select a tree, so literal paths must follow the -- separator.
      return !explicitPattern && index === args.length - 1 && Boolean(arg) && !arg.startsWith('-');
    }
  }
  return explicitPattern;
};

// Match complete argv before it is reduced to the display and decision summary.
// The result describes the expected effect of a built-in Git command form.
export const classifyReadOnlyGitCommand = ({ command, args, cwd = '', env } = {}) => {
  if (env !== undefined || !['git', 'git.exe'].includes(command) || !Array.isArray(args)
    || args.length > 32 || args.some(arg => typeof arg !== 'string' || arg.length > 512 || /[\u0000-\u001f\u007f]/u.test(arg))) return undefined;
  if (cwd === '.') cwd = '';
  if (cwd !== '' && !literalGitPath(cwd)) return undefined;
  const [subcommand, ...argv] = args;
  const separator = argv.indexOf('--');
  const options = separator === -1 ? argv : argv.slice(0, separator);
  const paths = separator === -1 ? [] : argv.slice(separator + 1);
  if (paths.length > 8 || !paths.every(literalGitPath)) return undefined;

  if (subcommand === 'grep' && hasReadOnlyGrepPattern(options)
    || subcommand === 'ls-files' && options.every(arg => GIT_LS_FILES_FLAGS.has(arg))
    || subcommand === 'rev-parse' && isReadOnlyGitRevParse(options, separator)
    || subcommand === 'status' && isReadOnlyGitStatus(options)
    || subcommand === 'branch' && separator === -1 && isReadOnlyGitBranch(options)
    || subcommand === 'remote' && separator === -1 && isReadOnlyGitRemote(options)
    || subcommand === 'tag' && separator === -1 && isReadOnlyGitTag(options)
    || subcommand === 'stash' && separator === -1 && isReadOnlyGitStash(options)
    || ['diff', 'log', 'shortlog', 'show', 'describe', 'rev-list', 'merge-base', 'ls-tree', 'cat-file'].includes(subcommand)
      && options.every(safeGitReadOption)) {
    return { operation: `git ${subcommand}`, cwd, paths };
  }
  return undefined;
};

const DEVECO_DOCS_SEARCH_VALUE_FLAGS = new Set(['--catalog', '--format', '--limit']);
const DEVECO_LOG_VALUE_FLAGS = new Set(['--device', '--level', '--bundle-name', '--keyword', '--tail', '--from', '--to']);
const DEVECO_EMULATOR_IMAGE_LIST_VALUE_FLAGS = new Set(['--device-type', '--format']);

const hasBalancedFlagValues = (tokens, { valueFlags = new Set(), boolFlags = new Set(), allowPositionals = false, minPositionals = 0, maxPositionals = 0 } = {}) => {
  let positionals = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) return false;
    if (token.startsWith('-')) {
      const eq = token.indexOf('=');
      const flag = eq >= 0 ? token.slice(0, eq) : token;
      const inlineValue = eq >= 0 ? token.slice(eq + 1) : undefined;
      if (boolFlags.has(flag) && inlineValue === undefined) continue;
      if (valueFlags.has(flag)) {
        if (inlineValue !== undefined) {
          if (!inlineValue) return false;
          continue;
        }
        index += 1;
        if (index >= tokens.length || !tokens[index] || tokens[index].startsWith('-')) return false;
        continue;
      }
      return false;
    }
    if (!allowPositionals) return false;
    positionals += 1;
    if (positionals > maxPositionals) return false;
  }
  return positionals >= minPositionals;
};

export const classifyReadOnlyDevecoCliCommand = ({ command, args, cwd = '', env } = {}) => {
  if (env !== undefined || typeof command !== 'string' || !/^devecocli(?:\.cmd)?$/iu.test(command)
    || !Array.isArray(args) || args.length === 0 || args.length > 24
    || args.some(arg => typeof arg !== 'string' || arg.length > 512 || /[\u0000-\u001f\u007f]/u.test(arg))) {
    return undefined;
  }
  if (cwd === '.') cwd = '';
  if (cwd !== '' && !literalGitPath(cwd)) return undefined;
  const [subcommand, ...rest] = args;

  if (args.length === 1 && ['-V', '--version', '-h', '--help'].includes(subcommand)) {
    return { operation: `devecocli ${subcommand}`, cwd, paths: [] };
  }
  if (subcommand === 'help' && rest.length <= 3 && rest.every(tok => /^[a-z0-9-]+$/iu.test(tok))) {
    return { operation: 'devecocli help', cwd, paths: [] };
  }
  if (subcommand === 'docs') {
    const [action, ...opts] = rest;
    if (action === 'catalog' && hasBalancedFlagValues(opts, { valueFlags: new Set(['--format']) })) {
      return { operation: 'devecocli docs catalog', cwd, paths: [] };
    }
    if (action === 'search' && hasBalancedFlagValues(opts, {
      valueFlags: DEVECO_DOCS_SEARCH_VALUE_FLAGS,
      allowPositionals: true,
      minPositionals: 1,
      maxPositionals: 12
    })) {
      return { operation: 'devecocli docs search', cwd, paths: [] };
    }
    if (action === 'read' && opts.length === 1 && !opts[0].startsWith('-')) {
      return { operation: 'devecocli docs read', cwd, paths: [] };
    }
    return undefined;
  }
  if (subcommand === 'device') {
    const [action, ...opts] = rest;
    if (action === 'list' && opts.length === 0) {
      return { operation: 'devecocli device list', cwd, paths: [] };
    }
    if (action === 'view' && hasBalancedFlagValues(opts, { valueFlags: new Set(['-t', '--target']) })) {
      return { operation: 'devecocli device view', cwd, paths: [] };
    }
    return undefined;
  }
  if (subcommand === 'emulator') {
    const [action, ...opts] = rest;
    if (action === 'list' && opts.length === 0) {
      return { operation: 'devecocli emulator list', cwd, paths: [] };
    }
    if (action === 'image' && opts[0] === 'list' && hasBalancedFlagValues(opts.slice(1), {
      valueFlags: DEVECO_EMULATOR_IMAGE_LIST_VALUE_FLAGS,
      boolFlags: new Set(['--all'])
    })) {
      return { operation: 'devecocli emulator image list', cwd, paths: [] };
    }
    if (action === 'license' && opts.length === 1 && opts[0] === 'view') {
      return { operation: 'devecocli emulator license view', cwd, paths: [] };
    }
    return undefined;
  }
  if (subcommand === 'skills') {
    const [action, ...opts] = rest;
    if (action === 'list' && hasBalancedFlagValues(opts, { boolFlags: new Set(['-l', '--long']) })) {
      return { operation: 'devecocli skills list', cwd, paths: [] };
    }
    if (action === 'find' && opts.length === 1 && !opts[0].startsWith('-')) {
      return { operation: 'devecocli skills find', cwd, paths: [] };
    }
    return undefined;
  }
  if (subcommand === 'auth') {
    if (rest.length === 1 && rest[0] === 'status') {
      return { operation: 'devecocli auth status', cwd, paths: [] };
    }
    if (rest[0] === 'team' && rest[1] === 'list' && hasBalancedFlagValues(rest.slice(2), { boolFlags: new Set(['--json']) })) {
      return { operation: 'devecocli auth team list', cwd, paths: [] };
    }
    return undefined;
  }
  if (subcommand === 'log' && hasBalancedFlagValues(rest, {
    valueFlags: DEVECO_LOG_VALUE_FLAGS,
    boolFlags: new Set(['--crash'])
  })) {
    return { operation: 'devecocli log', cwd, paths: [] };
  }
  return undefined;
};

export const classifyReadOnlyShellCommand = (request = {}) =>
  classifyReadOnlyGitCommand(request) ?? classifyReadOnlyDevecoCliCommand(request);

const NODE_WRITE_OR_EXEC_HINT_RE = /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|unlink|unlinkSync|rm|rmSync|rmdir|rmdirSync|rename|renameSync|mkdir|mkdirSync|mkdtemp|mkdtempSync|copyFile|copyFileSync|cp|cpSync|truncate|truncateSync|chmod|chmodSync|chown|chownSync|link|linkSync|symlink|symlinkSync|openSync|child_process|execSync|execFileSync|spawnSync|spawn|fork|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|DROP\s+TABLE|ALTER\s+TABLE|CREATE\s+TABLE|REPLACE\s+INTO|VACUUM|PRAGMA\s+\w+\s*=)\b/iu;

/**
 * Conservative read-only hint strictly for Git audit snapshot cache reuse
 * (NEVER for bypassing approval or safety policy). Recognizes built-in
 * read-only commands plus inline `node -e` / `node -p` inspection scripts
 * that contain no filesystem-mutation, subprocess, or SQL-write calls.
 */
export const isReadOnlyGitAuditShellCommand = (request = {}) => {
  if (classifyReadOnlyShellCommand(request)) return true;
  const command = typeof request?.command === 'string' ? request.command.trim().toLowerCase() : '';
  const args = Array.isArray(request?.args) ? request.args : [];
  if (command === 'node' || command === 'node.exe') {
    if (args.length === 1 && (args[0] === '-v' || args[0] === '--version')) return true;
    const evalIdx = args.findIndex((arg) => arg === '-e' || arg === '--eval' || arg === '-p' || arg === '--print');
    if (evalIdx >= 0 && typeof args[evalIdx + 1] === 'string') {
      const script = args[evalIdx + 1];
      if (script.length <= 16384 && !NODE_WRITE_OR_EXEC_HINT_RE.test(script)) {
        return true;
      }
    }
  }
  return false;
};

export const readOnlyCommandDecisionEvidence = async ({ workspace, inspection }) => {
  if (!inspection) return undefined;
  const cwdCheck = await workspace.checkPathScope(inspection.cwd);
  if (cwdCheck !== 'IN_WORKSPACE') return undefined;
  for (const path of inspection.paths) {
    const target = posix.join(inspection.cwd.replaceAll('\\', '/'), path.replaceAll('\\', '/'));
    if (await workspace.checkPathScope(target) !== 'IN_WORKSPACE') return undefined;
  }
  const claim = { operation: inspection.operation, expectedEffect: 'READ_ONLY', cwdCheck,
    explicitPathsChecked: inspection.paths.length };
  const source = String(inspection.operation ?? '').startsWith('devecocli ')
    ? 'host-deveco-argv-and-workspace-preflight'
    : 'host-git-argv-and-workspace-preflight';
  return { id: 'host-command-inspection', type: 'runtime_state', claim: JSON.stringify({ hostCommandInspection: claim }),
    source, confidence: 1 };
};

export const workspaceReadScopeDecisionEvidence = async ({ workspace, name, path, accessMode }) => {
  if (!READONLY_FAST_PATH_TOOLS.has(name)) return undefined;
  const target = path ?? (name.endsWith('list') ? '' : undefined);
  if (typeof target !== 'string') return undefined;
  const detail = typeof workspace.checkPathScopeDetail === 'function'
    ? await workspace.checkPathScopeDetail(target)
    : { scope: await workspace.checkPathScope(target) };
  return {
    id: 'host-workspace-read-scope', type: 'runtime_state',
    claim: JSON.stringify({
      hostWorkspaceReadScope: detail.scope,
      ...(accessMode ? { accessMode } : {}),
      ...(detail.reasonCode ? { reasonCode: detail.reasonCode } : {})
    }),
    source: 'host-read-path-preflight', confidence: 1
  };
};

export const workspaceWriteDecisionEvidence = async ({ name, path, accessMode, monitor, exclusions = [], history = [], pendingVerification } = {}) => {
  if (!['file.write', 'file.patch'].includes(name)) return undefined;
  const facts = {
    accessMode,
    targetCheck: 'UNVERIFIED',
    historicalRiskSignals: history.filter(code => code === 'SAFETY_BELOW_THRESHOLD' || code === 'FAILURE_OBSERVED'),
    ...(pendingVerification ? { pendingVerification } : {})
  };
  if (typeof path === 'string' && path && monitor) {
    try {
      const target = await monitor.canonicalPath(path, { forWrite: true });
      if (exclusions.some(excluded => insideRoot(excluded, target.absolutePath))) {
        facts.targetCheck = 'DENIED';
        facts.targetCheckReason = 'WORKSPACE_EXCLUDED_PATH';
      } else {
        facts.targetCheck = insideRoot(target.root, target.absolutePath) ? 'IN_WORKSPACE' : 'OUTSIDE_WORKSPACE';
        facts.targetExists = target.exists;
        if (name === 'file.patch' && target.exists === false) facts.targetCheck = 'MISSING_PATCH_TARGET';
      }
    } catch (error) {
      // Report established policy denials separately from I/O or other gaps.
      // Never send raw error messages or resolved absolute paths.
      if (typeof error?.code === 'string' && /^SAFETY_[A-Z_]{1,60}$/u.test(error.code)) {
        facts.targetCheckReason = error.code;
        if (/^SAFETY_(?:PATH_INVALID|PROTECTED_PATH|WORKSPACE_(?:PATH_FORBIDDEN|SENSITIVE_PATH|GIT_METADATA|LINK_FORBIDDEN))$/u.test(error.code)) {
          facts.targetCheck = 'DENIED';
        }
      }
    }
  }
  return { id: 'host-workspace-write-check', type: 'runtime_state', claim: JSON.stringify({ hostWorkspaceWriteCheck: facts }),
    source: 'host-write-path-preflight', confidence: 1 };
};

const fileEvidence = (index, kind, value) => ({
  id: `host-workspace-context-${index + 1}`, type: 'file_content',
  claim: toolResultDecisionClaim(kind, value), source: value.digest, confidence: 1
});

const npmScriptEvidence = async (workspace, { command, args, cwd = '.' } = {}) => {
  if (!/^npm(?:\.cmd|\.exe)?$/iu.test(command) || !Array.isArray(args)
    || args.length !== 2 || args[0] !== 'run' || !/^[a-z0-9][a-z0-9:_-]{0,63}$/iu.test(args[1])) return [];
  const directory = cwd === '.' ? '' : cwd;
  if (!safeRelative(directory)) return [];
  const resolveEntry = path => posix.join(directory.replaceAll('\\', '/'), path);
  const manifest = await workspace.read(resolveEntry('package.json'), 32 * 1024).catch(() => undefined);
  if (!manifest || manifest.truncated) return [];
  let scripts;
  try { scripts = JSON.parse(manifest.content.replace(/^\uFEFF/u, ''))?.scripts; } catch { return []; }
  const script = args[1];
  const hasScript = name => scripts && Object.hasOwn(scripts, name) && typeof scripts[name] === 'string';
  if (!hasScript(script)) return [];

  // npm can also run the matching pre/post hooks. Command text is evidence,
  // never passed to a shell or treated as authorization.
  const lifecycle = [`pre${script}`, script, `post${script}`].filter(hasScript);
  const evidence = lifecycle.map((name, i) => fileEvidence(i, 'workspace.context.npm-script', {
    ...manifest, content: `${name}: ${sanitizeOutput(scripts[name])}`
  }));
  const entryPoints = new Map();
  for (const name of lifecycle) {
    const definition = scripts[name].trim();
    const direct = /^node(?:\.exe)?\s+(?:\.\/)?([a-z0-9_./-]+\.[cm]?js)$/iu.exec(definition)?.[1];
    // Some Windows package scripts use npm's local prefix. Show the file
    // relative to this package as a candidate, without expanding the shell.
    const localPrefix = /^node(?:\.exe)?\s+"%npm_config_local_prefix%\/([a-z0-9_./-]+\.[cm]?js)"$/iu.exec(definition)?.[1];
    const path = direct ?? localPrefix;
    if (safeRelative(path)) entryPoints.set(path, Boolean(localPrefix) && entryPoints.get(path) !== false);
  }
  for (const [path, reliesOnLocalPrefix] of entryPoints) {
    const entry = await workspace.read(resolveEntry(path), 4096).catch(() => undefined);
    if (entry) evidence.push(fileEvidence(evidence.length,
      reliesOnLocalPrefix ? 'workspace.context.npm-local-prefix-candidate' : 'workspace.context.npm-entry',
      { ...entry, content: sanitizeOutput(entry.content) }));
  }
  return evidence;
};

// Read current files through the existing authorized workspace service. The
// startup snapshot supplies candidates only; its old contents are never used
// as current evidence. Context collection neither executes a proposed tool
// nor issues a lease, and file text remains untrusted data for the decision.
export const toolWorkspaceDecisionEvidence = async ({ workspace, snapshot, name, proposedInputClaim, request }) => {
  if (!snapshot?.granted) return [];
  if (name === 'shell.execute') return npmScriptEvidence(workspace, request);
  if (!['test.execute', 'file.write', 'file.patch'].includes(name)) return [];
  let preview;
  try { preview = JSON.parse(proposedInputClaim).untrustedProposedInput; } catch { return []; }
  if (!preview || preview.pathClass || preview.cwdClass) return [];
  const cwd = preview.cwd === '.' ? '' : preview.cwd ?? '';
  if (!safeRelative(cwd)) return [];
  const directory = cwd.replaceAll('\\', '/');
  if (name === 'test.execute' && (!['node', 'node.exe'].includes(preview.commandName) || preview.inlineCode
    || !preview.flags?.some(flag => ['--test', '--check'].includes(flag)))) return [];
  const explicit = (name === 'test.execute' ? preview.targets ?? [] : [preview.path])
    .filter(safeRelative).map(path => posix.join(directory, path.replaceAll('\\', '/')));
  if (name !== 'test.execute' && !explicit.length) return [];
  const contextDirectory = name === 'test.execute' ? directory : posix.dirname(explicit[0]).replace(/^\.$/u, '');
  const candidates = (snapshot.entries ?? []).filter(entry => entry.kind === 'FILE' && safeRelative(entry.path))
    .map(entry => entry.path.replaceAll('\\', '/'))
    .filter(path => contextDirectory ? path.startsWith(`${contextDirectory}/`) : !path.includes('/'))
    .filter(path => isSource(path) || posix.basename(path) === 'package.json');
  const peers = new Set(candidates.filter(isTest).map(path => path.replace(/\.(?:test|spec)(\.[cm]?[jt]sx?)$/iu, '$1')));
  const rank = path => isTest(path) ? 3 : peers.has(path) ? 2 : posix.basename(path) === 'package.json' ? 1 : 0;
  const nearby = candidates.sort((a, b) => rank(b) - rank(a) || a.localeCompare(b));
  const evidence = [];
  for (const path of [...new Set([...explicit, ...nearby])].slice(0, 4)) {
    try {
      const value = await workspace.read(path, 4096);
      evidence.push(fileEvidence(evidence.length, 'workspace.context.read', value));
    } catch { /* absent, sensitive, excluded and escaped paths provide no file evidence */ }
  }
  return evidence;
};

// A citation selects from host-known workspace sources; it never authorizes
// an arbitrary path from the answer. Re-read through the live path policy so
// stale snapshot bytes cannot be presented as a current observation.
export async function verificationSourceEvidence({ workspace, snapshot, actions = [], conclusion, receipts = [] }) {
  if (!snapshot?.granted || !conclusion) return [];
  const answer = String(conclusion);
  const cited = path => {
    if (!path || !safeRelative(path)) return false;
    let start = answer.indexOf(path);
    while (start >= 0) {
      const before = answer[start - 1] ?? '';
      const after = answer[start + path.length] ?? '';
      const extendedSuffix = after === '.' && /[a-z\d_]/iu.test(answer[start + path.length + 1] ?? '');
      if (!/[a-z\d_.\/\\-]/iu.test(before) && !/[a-z\d_\/\\-]/iu.test(after) && !extendedSuffix) return true;
      start = answer.indexOf(path, start + path.length);
    }
    return false;
  };
  const evidence = [];
  for (const receipt of receipts.toReversed()) {
    const artifact = receipt.artifacts?.find(file => cited(file.path));
    const arg = receipt.args?.find(value => /\.[\w]{1,8}$/u.test(value) && cited(value));
    if (!artifact && !arg) continue;
    const process = { kind: receipt.kind, executable: posix.basename(receipt.command.replaceAll('\\', '/')),
      ...(arg ? { citedArgument: arg } : {}), exitCode: receipt.exitCode, timedOut: receipt.timedOut, aborted: receipt.aborted,
      ...(receipt.testCounts ? { testCounts: receipt.testCounts } : {}),
      ...(artifact ? { artifact: { path: artifact.path, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256, pptx: artifact.pptx } } : {}) };
    const claim = JSON.stringify(process);
    if (claim.length <= 500) evidence.push({ id: receipt.id, type: 'tool_result', claim,
      source: receipt.outputDigest, confidence: 1 });
    if (evidence.length === 3) break;
  }
  const readPaths = actions.filter(action => action.state === 'SUCCEEDED' && action.invocationAttempted !== false
    && action.verifiedResult?.workspaceRead?.scope === 'IN_WORKSPACE'
    && action.verifiedResult.workspaceRead.readOnly && action.outputDigest
    && action.outputDigest === action.verifiedResult.outputDigest
    && ['workspace.read', 'kernel.workspace_read', 'workspace.focus', 'kernel.workspace_focus'].includes(action.name))
    .map(action => action.verifiedResult.workspaceRead.path);
  // Only cite files that the current run actually observed or referenced in a
  // durable process receipt. Snapshot sections are background metadata and do
  // not establish evidence for this task.
  const paths = [...new Set(readPaths.toReversed())]
    .filter(path => cited(path) && !/\.pptx$/iu.test(path)).slice(0, 4);
  const words = new Set(answer.toLowerCase().match(/[a-z][a-z\d_.:-]{2,}|[\p{Script=Han}]{2,10}/gu) ?? []);
  for (const path of paths) {
    const value = await workspace.read(path, 32 * 1024).catch(() => undefined);
    if (value?.path !== path || !value.digest || typeof value.content !== 'string') continue;
    const lines = sanitizeOutput(value.content).split(/\r?\n/u).map((line, i) => {
      const text = line.trim();
      const tokens = new Set(text.toLowerCase().match(/[a-z][a-z\d_.:-]{2,}|[\p{Script=Han}]{2,10}/gu) ?? []);
      return { i, text, matches: [...tokens].filter(token => words.has(token)).length };
    }).filter(line => line.text).sort((a, b) => b.matches - a.matches || a.i - b.i).slice(0, 3)
      .sort((a, b) => a.i - b.i).map(line => `L${line.i + 1} ${line.text.slice(0, 100)}`);
    if (lines.length) evidence.push({ id: `cited-source-${evidence.length + 1}`, type: 'file_content',
      claim: toolResultDecisionClaim('workspace.verification-excerpts', { path, content: lines.join('\n'), truncated: true }),
      source: value.digest, confidence: 1 });
  }
  return evidence;
}
