const EXPECTED_MISS_CODES = new Set([
  'WORKSPACE_NOT_FOUND',
  'WORKSPACE_NOT_DIRECTORY',
  'WORKSPACE_PATH_NOT_FOUND',
  'SAFETY_WORKSPACE_NOT_FOUND',
  'SAFETY_WORKSPACE_PARENT_NOT_FOUND',
  'WORKSPACE_PATH_INVALID',
  'WORKSPACE_INVALID_PATH',
  'WORKSPACE_PATH_FORBIDDEN',
  'WORKSPACE_EXCLUDED_PATH',
  'WORKSPACE_BINARY_FILE',
  'WORKSPACE_FILE_TOO_LARGE',
  'WORKSPACE_READ_LIMIT',
  'EXCERPT_NOT_FOUND',
  'EXCERPT_AMBIGUOUS',
  'EXCERPT_INVALID_LOCATOR',
  'PATCH_MATCH_COUNT',
  'SEARCH_NO_MATCH',
  'TOOL_DUPLICATE_REQUEST',
  'TOOL_ACTION_REQUIRES_EVIDENCE',
  'PRESENTATION_ZONE_NOT_FOUND',
  'PRESENTATION_PATCH_INVALID',
  'PRESENTATION_SPEC_INVALID',
  'DIAGRAM_PATCH_INVALID',
  'DIAGRAM_SPEC_INVALID',
  'DRAMA_PATCH_INVALID',
  'DRAMA_SPEC_INVALID'
]);

const DIRECT_SEARCH_COMMANDS = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ripgrep',
  'ag',
  'ack',
  'findstr'
]);

const GIT_GLOBAL_FLAGS_WITH_VALUE = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--exec-path'
]);

const GIT_GLOBAL_BARE_FLAGS = new Set([
  '-p',
  '--paginate',
  '--no-pager',
  '--bare',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--no-optional-locks',
  '--no-lazy-fetch'
]);

const normalizeCommandBasename = (rawCommand) => {
  const trimmed = String(rawCommand ?? '').trim().replace(/^['"]+|['"]+$/gu, '');
  if (!trimmed) return '';
  const base = trimmed.split(/[\\/]/u).pop() ?? '';
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/u, '');
};

const GIT_LS_FILES_UNMATCH_LINE = /^(?:error:\s+pathspec\s+.+\s+did not match any file\(s\) known to git\.?|Did you forget to 'git add'\?)$/iu;

const isOnlyGitLsFilesUnmatchText = (text) => {
  const lines = String(text ?? '').split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
  return lines.length > 0
    && lines.some((line) => /^error:\s+pathspec\s+.+\s+did not match any file\(s\) known to git\.?$/iu.test(line))
    && lines.every((line) => GIT_LS_FILES_UNMATCH_LINE.test(line));
};

const parseGitSubcommand = (args) => {
  for (let i = 0; i < args.length; i += 1) {
    const token = String(args[i] ?? '').trim();
    if (!token) continue;
    if (GIT_GLOBAL_FLAGS_WITH_VALUE.has(token)) {
      i += 1;
      continue;
    }
    if (GIT_GLOBAL_BARE_FLAGS.has(token) || (token.startsWith('--') && token.includes('='))) {
      continue;
    }
    return { subcommand: token.toLowerCase(), rest: args.slice(i + 1).map((part) => String(part ?? '').trim()) };
  }
  return { subcommand: '', rest: [] };
};

/**
 * Search CLIs (`git grep`, `grep`, `rg`, `findstr`, etc.) and `git ls-files --error-unmatch`
 * exit with code 1 to report zero matches rather than an execution error. Only classify
 * exit 1 as a no-match miss when there was no timeout, abort, or unexpected error output.
 */
export const isSearchCommandNoMatch = ({
  toolName,
  command,
  args,
  exitCode,
  timedOut,
  aborted,
  stderr,
  outputTail
} = {}) => {
  if (toolName !== undefined && toolName !== 'shell.execute') return false;
  if (exitCode !== 1 || timedOut === true || aborted === true) return false;
  const rawCommand = typeof command === 'string' ? command.trim() : '';
  if (!rawCommand) return false;
  const argList = Array.isArray(args) ? args.map((part) => String(part)) : [];
  let exeToken = rawCommand;
  let effectiveArgs = argList;
  if (argList.length === 0 && /\s/u.test(rawCommand)) {
    const parts = rawCommand.split(/\s+/u).filter(Boolean);
    exeToken = parts[0] ?? '';
    effectiveArgs = parts.slice(1);
  }
  const base = normalizeCommandBasename(exeToken);
  if (!base) return false;
  const stderrTrim = typeof stderr === 'string' ? stderr.trim() : '';
  const tailTrim = typeof outputTail === 'string' ? outputTail.trim() : '';
  if (base === 'git') {
    const { subcommand, rest } = parseGitSubcommand(effectiveArgs);
    if (subcommand === 'ls-files' && rest.includes('--error-unmatch')) {
      const errorText = stderrTrim || tailTrim;
      return !errorText || isOnlyGitLsFilesUnmatchText(errorText);
    }
    if (subcommand === 'grep') {
      return !stderrTrim && !tailTrim;
    }
    return false;
  }
  if (base === 'where') {
    const errorText = stderrTrim || tailTrim;
    return !errorText || /^INFO:\s*Could not find files for the given pattern\(s\)\.?$/iu.test(errorText);
  }
  if (base === 'which') {
    return !stderrTrim && !tailTrim;
  }
  if ((base === 'powershell' || base === 'pwsh') && !stderrTrim && !tailTrim) {
    const cmdFlagIdx = effectiveArgs.findIndex((tok) => {
      const lower = String(tok ?? '').trim().toLowerCase();
      return lower === '-command' || lower === '-c';
    });
    if (cmdFlagIdx >= 0 && cmdFlagIdx + 1 < effectiveArgs.length) {
      const script = effectiveArgs.slice(cmdFlagIdx + 1).join(' ');
      const isGetProcessProbe = /\bGet-Process\b/iu.test(script)
        && /-(?:ErrorAction|ea)\s+SilentlyContinue\b/iu.test(script);
      const hasMutatingCmdlet = /\b(?:Stop-Process|Start-Process|Remove-Item|Set-|New-|Invoke-|taskkill|Restart-|Clear-|Move-Item|Copy-Item|Out-File|Add-Content|Set-Content)\b/iu.test(script);
      if (isGetProcessProbe && !hasMutatingCmdlet) return true;
    }
  }
  if (stderrTrim.length > 0 || tailTrim.length > 0) return false;
  return DIRECT_SEARCH_COMMANDS.has(base);
};

const BLOCKED_CODES = new Set([
  'WORKSPACE_SENSITIVE_PATH',
  'SAFETY_PROTECTED_PATH',
  'SAFETY_WORKSPACE_PATH_FORBIDDEN',
  'APPROVAL_DENIED',
  'APPROVAL_EXPIRED',
  'TOOL_NOT_ALLOWED_IN_MODE',
  'TOOL_ACTION_BLOCKED_BY_POLICY',
  'TOOL_ACTION_BLOCKED_BY_JEV'
]);

export const TOOL_OUTCOME_CLASSES = Object.freeze({
  EXPECTED_MISS: 'EXPECTED_MISS',
  BLOCKED: 'BLOCKED',
  HARD_FAILURE: 'HARD_FAILURE'
});

export const classifyToolFailure = ({ errorCode, invocationAttempted = true, effectApplied = false } = {}) => {
  const code = typeof errorCode === 'string' ? errorCode.toUpperCase() : '';
  if (effectApplied) return TOOL_OUTCOME_CLASSES.HARD_FAILURE;
  if (invocationAttempted === false || BLOCKED_CODES.has(code) || code.startsWith('APPROVAL_')) {
    return TOOL_OUTCOME_CLASSES.BLOCKED;
  }
  if (EXPECTED_MISS_CODES.has(code) || code.startsWith('EXCERPT_')) return TOOL_OUTCOME_CLASSES.EXPECTED_MISS;
  if (code.startsWith('SAFETY_')) return TOOL_OUTCOME_CLASSES.BLOCKED;
  return TOOL_OUTCOME_CLASSES.HARD_FAILURE;
};
