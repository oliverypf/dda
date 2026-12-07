const NETWORK_PROXY_TLS_RE = /(?:schannel:\s*server closed abruptly|missing close_notify|recv failure:\s*connection was reset|failed to connect to\s+\S+:\d+|could not connect to server|could not resolve host|unable to access ['"]https?:\/\/|econnreset|econnrefused|etimedout|enotfound|ehostunreach|socket hang up|tls handshake|ssl_error|proxy connect aborted|connection timed out)/iu;
const CLI_ARG_SYNTAX_RE = /(?:unknown switch|unknown option|unrecognized option|invalid option|unrecognized arguments?|unexpected argument|unknown flag|flag provided but not defined)/iu;
const AUTH_PERMISSION_RE = /(?:authentication failed|permission denied|publickey|could not read username|no anonymous write access|http(?:s)?\s+(?:401|403)\b|unauthorized|forbidden|access is denied)/iu;
const GIT_CONFLICT_LOCK_RE = /(?:non-fast-forward|updates were rejected|failed to push some refs|automatic merge failed|merge conflict|index\.lock|another git process seems to be running)/iu;
const MISSING_DEP_RE = /(?:is not recognized as an internal or external command|command not found|cannot find module|err_module_not_found|modulenotfounderror|no such file or directory)/iu;
const DEVECO_LICENSE_RE = /(?:devecocli\s+emulator\s+license\s+accept|HarmonyOS_Software_Service_Agreement|license\s+agreement\s+must\s+be\s+accepted|please\s+accept\s+the\s+.*license)/iu;
const DEVECO_SIGN_INCONSISTENT_RE = /install\s+sign\s+info\s+inconsistent/iu;
const DEVECO_DEVICE_SELECTION_RE = /(?:no\s+active\s+devices|multiple\s+devices\s+connected|specify\s+a\s+target\s+device)/iu;

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path'
]);

const GIT_COMMIT_MESSAGE_FLAGS = new Set(['-m', '--message']);
const STRAY_BULLET_ARG_RE = /^-[ \t]+\S/u;

const parseGitCommandArgv = (command, args = []) => {
  const base = String(command ?? '').trim().replaceAll('\\', '/').split('/').pop()?.replace(/\.(?:exe|cmd|bat)$/iu, '').toLowerCase() || '';
  if (base !== 'git' || !Array.isArray(args)) return null;
  for (let i = 0; i < args.length; i += 1) {
    const tok = String(args[i] ?? '').trim();
    if (!tok) continue;
    if (GIT_GLOBAL_VALUE_FLAGS.has(tok)) {
      i += 1;
      continue;
    }
    if (tok.startsWith('-')) continue;
    return { subcommand: tok.toLowerCase(), subIndex: i };
  }
  return { subcommand: '', subIndex: -1 };
};

/**
 * Repair an unambiguous `git commit -m` argv mistake where a model emits
 * markdown bullet lines (`"- item"`) as standalone argv entries after `-m <msg>`
 * instead of joining them with `\n` or prefixing each with `-m`.
 *
 * Before `--`, a token starting with `"- "` (dash + whitespace) is NEVER a valid
 * Git flag or pathspec — Git unconditionally aborts with exit code 129
 * (`error: unknown switch ' '`). Folding such bullet tokens into the preceding
 * `-m` message preserves user intent safely without touching valid flags,
 * `--` pathspecs, or non-dash positional pathspecs.
 */
export const normalizeShellCommandArgs = (command, args) => {
  if (!Array.isArray(args) || args.length < 4 || !args.every((item) => typeof item === 'string')) {
    return { args, normalized: [] };
  }
  const parsed = parseGitCommandArgv(command, args);
  if (!parsed || parsed.subcommand !== 'commit') {
    return { args, normalized: [] };
  }

  const nextArgs = [];
  let lastMessageValueIndex = -1;
  let lastMessageInlinePrefix = '';
  let mergedBullets = 0;
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (i <= parsed.subIndex) {
      nextArgs.push(token);
      continue;
    }
    if (afterDoubleDash) {
      nextArgs.push(token);
      continue;
    }
    if (token === '--') {
      afterDoubleDash = true;
      nextArgs.push(token);
      continue;
    }
    if (GIT_COMMIT_MESSAGE_FLAGS.has(token) && i + 1 < args.length) {
      nextArgs.push(token);
      i += 1;
      nextArgs.push(args[i]);
      lastMessageValueIndex = nextArgs.length - 1;
      lastMessageInlinePrefix = '';
      continue;
    }
    if (token.startsWith('--message=')) {
      nextArgs.push(token);
      lastMessageValueIndex = nextArgs.length - 1;
      lastMessageInlinePrefix = '--message=';
      continue;
    }
    if (token.startsWith('-m') && token.length > 2) {
      nextArgs.push(token);
      lastMessageValueIndex = nextArgs.length - 1;
      lastMessageInlinePrefix = '-m';
      continue;
    }
    if (lastMessageValueIndex >= 0 && STRAY_BULLET_ARG_RE.test(token)) {
      const prev = nextArgs[lastMessageValueIndex];
      if (lastMessageInlinePrefix) {
        const body = prev.slice(lastMessageInlinePrefix.length);
        nextArgs[lastMessageValueIndex] = `${lastMessageInlinePrefix}${body}\n${token}`;
      } else {
        nextArgs[lastMessageValueIndex] = `${prev}\n${token}`;
      }
      mergedBullets += 1;
      continue;
    }
    nextArgs.push(token);
  }

  if (mergedBullets === 0) {
    return { args, normalized: [] };
  }
  return {
    args: nextArgs,
    normalized: [`git-commit-merge-bullets:${mergedBullets}`]
  };
};

const normalizeCommandKey = (command, args = []) => {
  const base = String(command ?? '').trim().replaceAll('\\', '/').split('/').pop()?.replace(/\.(?:exe|cmd|bat)$/iu, '').toLowerCase() || 'command';
  const argList = Array.isArray(args) ? args.map(String) : [];
  if (base === 'git') {
    const parsed = parseGitCommandArgv(command, argList);
    return parsed?.subcommand ? `git:${parsed.subcommand}` : 'git';
  }
  const firstPositional = argList.find((tok) => tok && !tok.startsWith('-'))?.toLowerCase() ?? '';
  return firstPositional && firstPositional.length <= 32 ? `${base}:${firstPositional}` : base;
};

export const classifyCliFailure = ({ command, args = [], exitCode, stdout = '', stderr = '', timedOut = false } = {}) => {
  const combined = `${stderr}\n${stdout}`.trim();
  const commandKey = normalizeCommandKey(command, args);

  if (commandKey.startsWith('devecocli')) {
    if (DEVECO_LICENSE_RE.test(combined)) {
      return {
        category: 'DEVECO_LICENSE_REQUIRED',
        commandKey,
        circuitBreakable: true,
        hint: 'DevEco emulator/SDK license agreement requires interactive TTY confirmation. Do NOT retry; instruct the user to run `devecocli emulator license accept` in their terminal first.'
      };
    }
    if (DEVECO_SIGN_INCONSISTENT_RE.test(combined)) {
      return {
        category: 'DEVECO_SIGN_INCONSISTENT',
        commandKey,
        circuitBreakable: false,
        hint: 'Existing app on the device has a different signing key (`install sign info inconsistent`). Re-run with `devecocli run --uninstall`.'
      };
    }
    if (DEVECO_DEVICE_SELECTION_RE.test(combined)) {
      return {
        category: 'DEVECO_DEVICE_SELECTION',
        commandKey,
        circuitBreakable: true,
        hint: 'Target HarmonyOS device is missing or ambiguous. Run `devecocli device list` / `devecocli emulator list`, ensure an emulator or USB device is active, and pass `--device <name|serial>` (or `-t <serial>` for `device view`).'
      };
    }
  }
  if (AUTH_PERMISSION_RE.test(combined)) {
    return {
      category: 'AUTH_OR_PERMISSION',
      commandKey,
      circuitBreakable: true,
      hint: 'Authentication or permission failed. Do not blindly retry the same command; report the exact permission/credential blocker to the user.'
    };
  }
  if (NETWORK_PROXY_TLS_RE.test(combined) || (timedOut && /^(?:git:(?:push|pull|fetch|clone|ls-remote)|curl|npm|pnpm|yarn|cargo|pip|uv)/u.test(commandKey))) {
    return {
      category: 'NETWORK_PROXY_TLS',
      commandKey,
      circuitBreakable: true,
      hint: 'Network/TLS/proxy transport failure detected. Avoid blindly retrying the same remote command with arbitrary TLS flags; verify proxy/network reachability or report the exact transport failure.'
    };
  }
  if (commandKey === 'git:commit'
    && Array.isArray(args)
    && args.some((tok) => tok === '-m' || tok === '--message' || String(tok).startsWith('--message=') || (String(tok).startsWith('-m') && String(tok).length > 2))
    && /error:\s*pathspec\s+['"].+['"]\s+did not match any file\(s\) known to git/iu.test(combined)) {
    return {
      category: 'CLI_ARGUMENT_SYNTAX',
      commandKey,
      circuitBreakable: false,
      hint: 'Git treated an extra positional argument after `-m` as a file pathspec. Pass `-m` before every message paragraph or combine the full message into a single `-m` string with `\\n` line breaks.'
    };
  }
  if (CLI_ARG_SYNTAX_RE.test(combined) || (commandKey.startsWith('git:') && exitCode === 129 && /\busage:/iu.test(combined))) {
    const isGitCommit = commandKey === 'git:commit';
    return {
      category: 'CLI_ARGUMENT_SYNTAX',
      commandKey,
      circuitBreakable: false,
      hint: isGitCommit
        ? 'Git commit flag/argument syntax error (e.g. a bullet line starting with `- ` was passed as a separate argv item without `-m`). Combine multi-line messages into a single `-m` string using `\\n`, or pass `-m` before every message item.'
        : 'CLI argument or flag syntax error. Fix the argv array (verify flag names, values, and `--` option terminator) before retrying.'
    };
  }
  if (commandKey.startsWith('git:') && GIT_CONFLICT_LOCK_RE.test(combined)) {
    return {
      category: 'GIT_CONFLICT_OR_LOCK',
      commandKey,
      circuitBreakable: true,
      hint: 'Git remote divergence, merge conflict, or lock file detected. Inspect git status / remote refs rather than repeating the same mutating git command.'
    };
  }
  if (MISSING_DEP_RE.test(combined)) {
    return {
      category: 'COMMAND_OR_DEPENDENCY_MISSING',
      commandKey,
      circuitBreakable: false,
      hint: 'Executable or module dependency was not found. Verify the binary path, working directory, or installed package before retrying.'
    };
  }
  return null;
};

export const createCliFailureTracker = ({ circuitBreakThreshold = 3 } = {}) => {
  const streaks = new Map();
  const threshold = Number.isInteger(circuitBreakThreshold) && circuitBreakThreshold >= 2 ? circuitBreakThreshold : 3;

  return {
    observeSuccess({ command, args } = {}) {
      const commandKey = normalizeCommandKey(command, args);
      for (const key of streaks.keys()) {
        if (key.startsWith(`${commandKey}|`)) streaks.delete(key);
      }
    },
    observeFailure(details = {}) {
      const classified = classifyCliFailure(details);
      if (!classified) return null;
      const streakKey = `${classified.commandKey}|${classified.category}`;
      const streak = (streaks.get(streakKey) ?? 0) + 1;
      streaks.set(streakKey, streak);
      const circuitBroken = classified.circuitBreakable && streak >= threshold;
      const hint = circuitBroken
        ? `${classified.hint} Repeated ${classified.category} failures (${streak}x on ${classified.commandKey}); stop retrying and report the concrete blocker and next step to the user.`
        : streak >= 2 && classified.circuitBreakable
          ? `${classified.hint} (${streak}/${threshold} consecutive ${classified.category} failures on ${classified.commandKey}).`
          : classified.hint;
      return {
        ...classified,
        streak,
        circuitBroken,
        hint
      };
    }
  };
};
