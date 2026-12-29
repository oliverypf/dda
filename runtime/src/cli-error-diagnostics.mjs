const NETWORK_PROXY_TLS_RE = /(?:schannel:\s*server closed abruptly|missing close_notify|recv failure:\s*connection was reset|failed to connect to\s+\S+:\d+|could not connect to server|could not resolve host|unable to access ['"]https?:\/\/|econnreset|econnrefused|etimedout|enotfound|ehostunreach|socket hang up|tls handshake|ssl_error|proxy connect aborted|connection timed out)/iu;
const CLI_ARG_SYNTAX_RE = /(?:bad option|unknown switch|unknown option|unrecognized option|invalid option|unrecognized arguments?|unexpected argument|unknown flag|flag provided but not defined)/iu;
const POWERSHELL_ONLY_FLAG_RE = /^-(?:NoProfile|NonInteractive|ExecutionPolicy|NoLogo|Command|EncodedCommand|WindowStyle)$/iu;
const AUTH_PERMISSION_RE = /(?:authentication failed|permission denied|permissionerror|\[winerror\s+5\]|\bwinerror\s+5\b|拒绝访问|权限不够|没有权限|\b(?:eacces|eperm)\s*:|publickey|could not read username|no anonymous write access|http(?:s)?\s+(?:401|403)\b|unauthorized|forbidden|access is denied)/iu;
const SCRIPT_RETRY_GUARD_RE = /\[(?:FATAL_NO_RETRY|RETRY_GUARD_BLOCKED|NON_RETRYABLE)\]/iu;
const FS_SHARING_LOCK_RE = /(?:\[winerror\s+3[23]\]|\bwinerror\s+3[23]\b|另一个程序正在使用此文件|进程无法访问文件|the process cannot access the file because it is being used by another process|\bebusy\s*:)/iu;
const FS_CROSS_DEVICE_RENAME_RE = /(?:\[winerror\s+17\]|\bwinerror\s+17\b|系统无法将文件移到不同的磁盘驱动器|\bexdev\s*:|invalid cross-device link|cross-device link not permitted)/iu;
const FS_RENAME_CONTEXT_RE = /(?:\b(?:os\.rename|os\.replace|shutil\.move|fs\.rename|fs\.renameSync|MoveFileEx\w*|Move-Item|Rename-Item)\b|\.(?:rename|replace)\s*\(|,\s*rename\s+['"][^'"]+['"]\s*->\s*['"][^'"]+['"]|(?:permissionerror|oserror|\[winerror\s+5\]|\bwinerror\s+5\b|拒绝访问|access is denied)[^\r\n]{0,160}['"][^'\r\n]+['"]\s*->\s*['"][^'\r\n]+['"])/iu;
const WIN_OR_POSIX_PERM_RE = /(?:\[winerror\s+5\]|\bwinerror\s+5\b|permissionerror|拒绝访问|access is denied|permission denied|\b(?:eperm|eacces)\s*:)/iu;
const GIT_CONFLICT_LOCK_RE = /(?:non-fast-forward|updates were rejected|failed to push some refs|automatic merge failed|merge conflict|index\.lock|another git process seems to be running)/iu;
const MISSING_DEP_RE = /(?:is not recognized as an internal or external command|command not found|cannot find module|err_module_not_found|modulenotfounderror|no such file or directory)/iu;
const DEVECO_LICENSE_RE = /(?:devecocli\s+emulator\s+license\s+accept|HarmonyOS_Software_Service_Agreement|license\s+agreement\s+must\s+be\s+accepted|please\s+accept\s+the\s+.*license)/iu;
const DEVECO_SIGN_INCONSISTENT_RE = /install\s+sign\s+info\s+inconsistent/iu;
const DEVECO_DEVICE_SELECTION_RE = /(?:no\s+active\s+devices|multiple\s+devices\s+connected|specify\s+a\s+target\s+device)/iu;

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path'
]);

const GIT_COMMIT_MESSAGE_FLAGS = new Set(['-m', '--message']);
const GIT_COMMIT_VALUE_FLAGS = new Set([
  '-F', '--file',
  '-C', '--reuse-message',
  '-c', '--reedit-message',
  '--fixup', '--squash',
  '-t', '--template',
  '--author', '--date',
  '--cleanup', '--trailer',
  '--pathspec-from-file'
]);
const DASH_BULLET_ARG_RE = /^-[ \t]+\S/u;
const OTHER_BULLET_ARG_RE = /^(?:\*[ \t]+\S|[•·▪▸‣◦][ \t]*\S)/u;
const NUMBERED_LIST_ARG_RE = /^(?:\(\d+\)|\d+[)）、])[ \t]*\S/u;
const DOT_NUMBERED_LIST_ARG_RE = /^\d+\.[ \t]+\S/u;
const DOT_NUMBERED_LIST_PREFIX_RE = /^\d+\.[ \t]+/u;
const PATHSPEC_PREFIX_RE = /^(?:\.\.?[/\\]|[/\\]|[A-Za-z]:[/\\]|:\()/u;
const SIMPLE_FILE_EXT_RE = /\.[A-Za-z0-9]{1,8}$/u;
const PROSE_PUNCTUATION_RE = /(?:[。；：]|(?:^|[^\s])[;:][ \t]+\S|[A-Za-z\u4e00-\u9fff]\.[ \t]+[A-Z\u4e00-\u9fff])/u;

const isCommitMessageFlagToken = (token) => (
  GIT_COMMIT_MESSAGE_FLAGS.has(token)
  || token.startsWith('--message=')
  || (token.startsWith('-m') && token.length > 2)
);

const classifyStrayCommitMessageArg = (token, { prevMessage = '', hasFollowingMessageFlag = false } = {}) => {
  if (DASH_BULLET_ARG_RE.test(token) || OTHER_BULLET_ARG_RE.test(token)) {
    return 'bullet';
  }
  if (!token || token.startsWith('-') || PATHSPEC_PREFIX_RE.test(token)) {
    return null;
  }
  if (/[\r\n]/u.test(token)) {
    return 'paragraph';
  }
  if (NUMBERED_LIST_ARG_RE.test(token)) {
    return 'paragraph';
  }
  if (DOT_NUMBERED_LIST_ARG_RE.test(token)) {
    const prevIsDotNumbered = /^\s*\d+\.[ \t]+\S/mu.test(prevMessage);
    const body = token.replace(DOT_NUMBERED_LIST_PREFIX_RE, '');
    if (hasFollowingMessageFlag || prevIsDotNumbered || PROSE_PUNCTUATION_RE.test(body) || !SIMPLE_FILE_EXT_RE.test(token)) {
      return 'paragraph';
    }
    return null;
  }
  if (PROSE_PUNCTUATION_RE.test(token) && (!SIMPLE_FILE_EXT_RE.test(token) || /\s/u.test(token))) {
    return 'paragraph';
  }
  if (hasFollowingMessageFlag && /\s/u.test(token) && !SIMPLE_FILE_EXT_RE.test(token)) {
    return 'paragraph';
  }
  return null;
};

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

const GIT_REV_PARSE_VALUE_FLAGS = new Set([
  '--default', '--prefix', '--exclude', '--git-path', '--resolve-git-dir'
]);
const GIT_REV_PARSE_SHORT_FLAG_RE = /^--short(?:=\d+)?$/u;

const normalizeGitRevParseArgs = (args, subIndex) => {
  const shortIndices = new Set();
  let revisionCount = 0;

  for (let i = subIndex + 1; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--') break;
    if (token === '--verify' || token === '--parseopt' || token === '--sq-quote') {
      return { args, normalized: [] };
    }
    if (GIT_REV_PARSE_VALUE_FLAGS.has(token) && i + 1 < args.length) {
      i += 1;
      continue;
    }
    if (GIT_REV_PARSE_SHORT_FLAG_RE.test(token)) {
      shortIndices.add(i);
      continue;
    }
    if (!token || token.startsWith('-')) continue;
    revisionCount += 1;
  }

  if (shortIndices.size === 0 || revisionCount < 2) {
    return { args, normalized: [] };
  }

  const nextArgs = args.filter((_, index) => !shortIndices.has(index));
  return {
    args: nextArgs,
    normalized: ['git-rev-parse-drop-short-multi-rev']
  };
};

/**
 * Repair unambiguous Git argv mistakes emitted by models before execution:
 * 1. `git rev-parse --short <rev1> <rev2> ...`: in Git, `--short` implies
 *    `--verify` and fails with exit 128 (`fatal: Needed a single revision`)
 *    when given multiple revisions. Dropping `--short` when `--verify` was not
 *    explicitly requested lets Git resolve every requested revision cleanly.
 * 2. `git commit -m` argv mistakes where a model emits extra
 *    bullet lines (`"- item"`, `"* item"`, `"• item"`), numbered list items
 *    (`"2) ..."`, `"2. ..."`), or stray prose paragraphs as standalone positional
 *    argv entries after `-m <msg>` instead of joining them with `\n` or prefixing
 *    each with `-m`.
 *
 * Without normalization, Git aborts with exit code 129 (`unknown switch ' '`)
 * for dash bullets or exit code 1 (`error: pathspec '...' did not match any
 * file(s) known to git`) for numbered/prose paragraphs. Folding such tokens
 * into the preceding `-m` message preserves user intent safely without touching
 * valid flags, flag values (`--author`, `--trailer`, `-F`, etc.), `--`
 * pathspecs, or ordinary file pathspecs.
 */
export const normalizeShellCommandArgs = (command, args) => {
  if (!Array.isArray(args) || args.length < 4 || !args.every((item) => typeof item === 'string')) {
    return { args, normalized: [] };
  }
  const parsed = parseGitCommandArgv(command, args);
  if (!parsed) {
    return { args, normalized: [] };
  }
  if (parsed.subcommand === 'rev-parse') {
    return normalizeGitRevParseArgs(args, parsed.subIndex);
  }
  if (parsed.subcommand !== 'commit') {
    return { args, normalized: [] };
  }

  let lastMessageFlagIndex = -1;
  for (let i = parsed.subIndex + 1; i < args.length; i += 1) {
    const tok = args[i];
    if (tok === '--') break;
    if (GIT_COMMIT_MESSAGE_FLAGS.has(tok) && i + 1 < args.length) {
      lastMessageFlagIndex = i;
      i += 1;
      continue;
    }
    if (GIT_COMMIT_VALUE_FLAGS.has(tok) && i + 1 < args.length) {
      i += 1;
      continue;
    }
    if (isCommitMessageFlagToken(tok)) {
      lastMessageFlagIndex = i;
    }
  }

  const nextArgs = [];
  let lastMessageValueIndex = -1;
  let lastMessageInlinePrefix = '';
  let mergedBullets = 0;
  let mergedParagraphs = 0;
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
    if (GIT_COMMIT_VALUE_FLAGS.has(token) && i + 1 < args.length) {
      nextArgs.push(token);
      i += 1;
      nextArgs.push(args[i]);
      continue;
    }
    if (lastMessageValueIndex >= 0) {
      const prevRaw = nextArgs[lastMessageValueIndex];
      const prevMessage = lastMessageInlinePrefix ? prevRaw.slice(lastMessageInlinePrefix.length) : prevRaw;
      const strayKind = classifyStrayCommitMessageArg(token, {
        prevMessage,
        hasFollowingMessageFlag: i < lastMessageFlagIndex
      });
      if (strayKind) {
        if (lastMessageInlinePrefix) {
          nextArgs[lastMessageValueIndex] = `${lastMessageInlinePrefix}${prevMessage}\n${token}`;
        } else {
          nextArgs[lastMessageValueIndex] = `${prevRaw}\n${token}`;
        }
        if (strayKind === 'bullet') {
          mergedBullets += 1;
        } else {
          mergedParagraphs += 1;
        }
        continue;
      }
    }
    nextArgs.push(token);
  }

  if (mergedBullets === 0 && mergedParagraphs === 0) {
    return { args, normalized: [] };
  }
  const normalized = [];
  if (mergedBullets > 0) normalized.push(`git-commit-merge-bullets:${mergedBullets}`);
  if (mergedParagraphs > 0) normalized.push(`git-commit-merge-paragraphs:${mergedParagraphs}`);
  return {
    args: nextArgs,
    normalized
  };
};

const SHELL_WRAPPER_BASES = new Set(['powershell', 'pwsh', 'cmd', 'bash', 'sh']);
const SHELL_COMMAND_FLAGS = new Set(['-c', '-command', '-lc', '-ic', '/c', '/k']);
const PYTHON_INTERPRETERS = new Set(['python', 'python3', 'py']);
const NODE_INTERPRETERS = new Set(['node', 'tsx', 'bun']);
const INTERPRETER_VALUE_FLAGS = new Set([
  '-W', '-X', '--check-hash-based-pycs',
  '-r', '--require', '--import', '--loader', '--experimental-loader',
  '-C', '--conditions', '--input-type'
]);
const DIRECT_SCRIPT_EXT_RE = /\.(?:py|mjs|cjs|js|ts|ps1|sh)$/iu;
const SUBCOMMAND_TOKEN_RE = /^[a-z][a-z0-9_-]{0,23}$/iu;
const POWERSHELL_CMDLET_RE = /^[a-z]+-[a-z][a-z0-9]*$/iu;

const isSubcommandToken = (tok) => typeof tok === 'string' && SUBCOMMAND_TOKEN_RE.test(tok);

const tokenizeShellSegment = (script) => {
  const raw = String(script ?? '').trim();
  if (!raw) return [];
  const tokens = [];
  let current = '';
  let quote = '';
  let hasToken = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = '';
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/u.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
};

const firstCommandSegment = (script) => {
  let text = String(script ?? '').trim();
  if (!text) return '';
  // Strip optional leading `cd <dir> &&` / `cd /d <dir> &&` / `Set-Location <dir>;`
  // while leaving quoted paths intact and preserving backslashes.
  for (let i = 0; i < 4; i += 1) {
    const stripped = text.replace(
      /^(?:cd|chdir|pushd|set-location|sl)\s+(?:\/d\s+|-[a-z]+\s+)*(?:"[^"]*"|'[^']*'|[^;&|]+?)\s*(?:&&|;)\s*/iu,
      ''
    );
    if (stripped === text) break;
    text = stripped.trim();
  }
  // Cut at the first unquoted command separator (`|`, `;`, `&&`, `||`).
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '|' || ch === ';') {
      return text.slice(0, i).trim();
    }
    if (ch === '&' && text[i + 1] === '&') {
      return text.slice(0, i).trim();
    }
  }
  return text.trim();
};

const extractCommandBasename = (command) => String(command ?? '')
  .trim()
  .replace(/^["']+|["']+$/gu, '')
  .replaceAll('\\', '/')
  .split('/')
  .pop()
  ?.replace(/\.(?:exe|cmd|bat)$/iu, '')
  .toLowerCase() || 'command';

export const normalizeCommandKey = (command, args = [], depth = 0) => {
  const trimmedCommand = String(command ?? '').trim();
  const base = extractCommandBasename(trimmedCommand);
  const argList = Array.isArray(args) ? args.map(String) : [];

  if (depth === 0) {
    if (argList.length === 0 && /\s/u.test(trimmedCommand)) {
      const segTokens = tokenizeShellSegment(firstCommandSegment(trimmedCommand));
      if (segTokens.length > 0) {
        return normalizeCommandKey(segTokens[0], segTokens.slice(1), 1);
      }
    }
    if (SHELL_WRAPPER_BASES.has(base)) {
      for (let i = 0; i < argList.length; i += 1) {
        const flag = argList[i].trim().toLowerCase();
        if (SHELL_COMMAND_FLAGS.has(flag) && i + 1 < argList.length) {
          const scriptStr = argList.slice(i + 1).join(' ');
          const segTokens = tokenizeShellSegment(firstCommandSegment(scriptStr));
          if (segTokens.length > 0) {
            const innerBase = extractCommandBasename(segTokens[0]);
            if ((base === 'powershell' || base === 'pwsh') && POWERSHELL_CMDLET_RE.test(innerBase)) {
              return `${base}:${innerBase}`;
            }
            return normalizeCommandKey(segTokens[0], segTokens.slice(1), 1);
          }
          break;
        }
      }
    }
  }

  if (base === 'git') {
    const parsed = parseGitCommandArgv(command, argList);
    return parsed?.subcommand ? `git:${parsed.subcommand}` : 'git';
  }

  if (PYTHON_INTERPRETERS.has(base) || NODE_INTERPRETERS.has(base)) {
    const isPython = PYTHON_INTERPRETERS.has(base);
    for (let i = 0; i < argList.length; i += 1) {
      const rawTok = argList[i].trim();
      if (!rawTok) continue;
      if (isPython && rawTok === '-c') {
        return `${base}:-c`;
      }
      if (!isPython && (rawTok === '-e' || rawTok === '--eval' || rawTok === '-p' || rawTok === '--print')) {
        return `${base}:-e`;
      }
      if (isPython && rawTok === '-m' && i + 1 < argList.length) {
        const mod = argList[i + 1].trim().toLowerCase().slice(0, 48);
        const subTok = argList[i + 2]?.trim();
        if (mod && isSubcommandToken(subTok)) {
          return `${base}:-m:${mod}:${subTok.toLowerCase()}`;
        }
        return mod ? `${base}:-m:${mod}` : `${base}:-m`;
      }
      if (INTERPRETER_VALUE_FLAGS.has(rawTok) && i + 1 < argList.length) {
        i += 1;
        continue;
      }
      let scriptIdx = i;
      if (rawTok === '--') {
        scriptIdx = i + 1;
        if (scriptIdx >= argList.length) break;
      } else if (rawTok.startsWith('-')) {
        continue;
      }
      const scriptTok = argList[scriptIdx].trim().replace(/^["']+|["']+$/gu, '');
      const scriptBase = scriptTok.replaceAll('\\', '/').split('/').pop()?.toLowerCase() || '';
      if (scriptBase && scriptBase.length <= 48) {
        const subTok = argList[scriptIdx + 1]?.trim();
        if (isSubcommandToken(subTok)) {
          return `${base}:${scriptBase}:${subTok.toLowerCase()}`;
        }
        return `${base}:${scriptBase}`;
      }
      return base;
    }
    return base;
  }

  if (DIRECT_SCRIPT_EXT_RE.test(base)) {
    const firstNonFlag = argList.find((tok) => tok && !tok.startsWith('-'))?.trim() ?? '';
    return isSubcommandToken(firstNonFlag) ? `${base}:${firstNonFlag.toLowerCase()}` : base;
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
  const hasScriptRetryGuard = SCRIPT_RETRY_GUARD_RE.test(combined);
  if (FS_SHARING_LOCK_RE.test(combined)) {
    return {
      category: 'FS_RENAME_OR_LOCK',
      commandKey,
      circuitBreakable: true,
      ...(hasScriptRetryGuard ? { circuitBreakThreshold: 2 } : {}),
      hint: 'Target file is locked by another process (WinError 32/EBUSY, e.g. PowerPoint/WPS/antivirus). Do NOT blindly retry the same command; write to a new output filename or ask the user to close the open file.'
    };
  }
  if (FS_CROSS_DEVICE_RENAME_RE.test(combined) || (FS_RENAME_CONTEXT_RE.test(combined) && WIN_OR_POSIX_PERM_RE.test(combined))) {
    return {
      category: 'FS_RENAME_OR_LOCK',
      commandKey,
      circuitBreakable: true,
      ...(hasScriptRetryGuard ? { circuitBreakThreshold: 2 } : {}),
      hint: 'Windows file move/rename failed (WinError 5/17: cross-temp-dir rename, directory target, or handle lock). Do NOT blindly retry; create temp files in the target directory or use copy + same-dir os.replace / shutil.move.'
    };
  }
  if (AUTH_PERMISSION_RE.test(combined)) {
    return {
      category: 'AUTH_OR_PERMISSION',
      commandKey,
      circuitBreakable: true,
      ...(hasScriptRetryGuard ? { circuitBreakThreshold: 2 } : {}),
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
  if (commandKey === 'git:rev-parse' && /fatal:\s*needed a single revision/iu.test(combined)) {
    return {
      category: 'CLI_ARGUMENT_SYNTAX',
      commandKey,
      circuitBreakable: false,
      hint: '`git rev-parse --short` implies `--verify` and only accepts a single revision. Drop `--short`/`--verify` when resolving multiple revisions in one command, or query one revision per call and verify the ref exists.'
    };
  }
  const baseCommand = String(command ?? '').trim().replaceAll('\\', '/').split('/').pop()?.replace(/\.(?:exe|cmd|bat)$/iu, '').toLowerCase() || '';
  const isPowerShellHost = baseCommand === 'powershell' || baseCommand === 'pwsh';
  if (baseCommand && !isPowerShellHost && Array.isArray(args)) {
    const mismatchedFlag = args.find((tok) => typeof tok === 'string' && POWERSHELL_ONLY_FLAG_RE.test(tok.trim()))?.trim();
    if (mismatchedFlag) {
      return {
        category: 'CLI_ARGUMENT_SYNTAX',
        commandKey,
        circuitBreakable: false,
        hint: `PowerShell-only flag "${mismatchedFlag}" was passed directly to "${baseCommand}". Because shell.execute runs executables directly with shell: false, do not mix PowerShell flags (such as -NoProfile or -Command) with ${baseCommand}; use native ${baseCommand} flags instead (e.g. \`node -e "..."\`), or invoke \`command: "powershell"\` for PowerShell cmdlets.`
      };
    }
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
  if (hasScriptRetryGuard) {
    return {
      category: 'SCRIPT_NON_RETRYABLE',
      commandKey,
      circuitBreakable: true,
      circuitBreakThreshold: 2,
      hint: 'Script reported a non-retryable fatal/guardrail error. Do NOT blindly re-run with identical arguments; inspect the error, change inputs/paths or fix the script, or report the blocker to the user.'
    };
  }
  return null;
};

const UNAMBIGUOUS_POWERSHELL_HOST_FLAG_RE = /^-(?:NoProfile|NonInteractive|ExecutionPolicy|EncodedCommand|NoLogo|WindowStyle)$/iu;
const KNOWN_NON_POWERSHELL_BINARIES = new Set(['node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'python', 'python3', 'py', 'git', 'cargo', 'rustc', 'cmd', 'bash', 'sh']);

export const detectShellWrapperFlagMismatch = (command, args = []) => {
  const baseCommand = extractCommandBasename(command);
  if (!baseCommand || baseCommand === 'powershell' || baseCommand === 'pwsh' || !Array.isArray(args) || args.length === 0) {
    return null;
  }
  let mismatchedFlag;
  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i];
    if (typeof raw !== 'string') continue;
    const tok = raw.trim();
    if (!tok) continue;
    if (tok === '--') break;
    if (!tok.startsWith('-')) break;
    if (UNAMBIGUOUS_POWERSHELL_HOST_FLAG_RE.test(tok)) {
      mismatchedFlag = tok;
      break;
    }
    if (i === 0 && KNOWN_NON_POWERSHELL_BINARIES.has(baseCommand) && /^-Command$/iu.test(tok)) {
      mismatchedFlag = tok;
      break;
    }
  }
  if (!mismatchedFlag) return null;
  const nativeExample = baseCommand === 'node'
    ? '{"command":"node","args":["-e","console.log(1)"]}'
    : `{"command":"${baseCommand}","args":["--version"]}`;
  return {
    mismatchedFlag,
    baseCommand,
    causeCode: 'SHELL_WRAPPER_FLAG_MISMATCH',
    message: `PowerShell wrapper flag "${mismatchedFlag}" cannot be passed to "${baseCommand}" because shell.execute spawns executables directly (shell: false). Minimal valid examples: ${nativeExample} or {"command":"powershell","args":["-NoProfile","-Command","..."]}.`
  };
};

const normalizeInvocationCwd = (cwd) => {
  const cleaned = String(cwd ?? '.').trim().replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '') || '.';
  return process.platform === 'win32' ? cleaned.toLowerCase() : cleaned;
};

const buildInvocationSignature = ({ command, args = [], cwd = '.' } = {}) => {
  const base = extractCommandBasename(command);
  const argList = Array.isArray(args) ? args.map((item) => String(item)) : [];
  return `${base}|${normalizeInvocationCwd(cwd)}|${JSON.stringify(argList)}`;
};

export const createCliFailureTracker = ({ circuitBreakThreshold = 3 } = {}) => {
  const streaks = new Map();
  const identicalStreaks = new Map();
  const threshold = Number.isInteger(circuitBreakThreshold) && circuitBreakThreshold >= 2 ? circuitBreakThreshold : 3;

  return {
    notifyMutation() {
      identicalStreaks.clear();
    },
    observeSuccess({ command, args, cwd } = {}) {
      const commandKey = normalizeCommandKey(command, args);
      for (const key of streaks.keys()) {
        if (key.startsWith(`${commandKey}|`)) streaks.delete(key);
      }
      if (cwd !== undefined) {
        const sigPrefix = `${buildInvocationSignature({ command, args, cwd })}|`;
        for (const key of identicalStreaks.keys()) {
          if (key.startsWith(sigPrefix)) identicalStreaks.delete(key);
        }
      } else {
        const basePrefix = `${extractCommandBasename(command)}|`;
        for (const key of identicalStreaks.keys()) {
          if (key.startsWith(basePrefix)) identicalStreaks.delete(key);
        }
      }
    },
    observeFailure(details = {}) {
      const invocationSig = buildInvocationSignature(details);
      const exitTag = details.timedOut === true ? 'timeout' : String(details.exitCode ?? 'null');
      const hasTrackableFailure = details.timedOut === true || (Number.isInteger(details.exitCode) && details.exitCode !== 0);
      let identicalCount = 0;
      if (hasTrackableFailure) {
        const identicalKey = `${invocationSig}|exit=${exitTag}`;
        identicalCount = (identicalStreaks.get(identicalKey) ?? 0) + 1;
        identicalStreaks.set(identicalKey, identicalCount);
      }
      const classified = classifyCliFailure(details);
      if (!classified || (!classified.circuitBreakable && classified.category !== 'CLI_ARGUMENT_SYNTAX' && hasTrackableFailure && identicalCount >= 2)) {
        if (!hasTrackableFailure || identicalCount < 2) return classified ? { ...classified, streak: 1, circuitBroken: false } : null;
        const commandKey = classified?.commandKey ?? normalizeCommandKey(details.command, details.args);
        const effectiveThreshold = Math.max(3, threshold);
        const circuitBroken = identicalCount >= effectiveThreshold;
        const cwdLabel = String(details.cwd ?? '.').trim() || '.';
        const exitLabel = details.timedOut === true ? 'timeout' : String(details.exitCode ?? 'unknown');
        return {
          category: classified?.category ?? 'IDENTICAL_COMMAND_REPEATED_FAILURE',
          commandKey,
          streak: identicalCount,
          circuitBreakable: true,
          circuitBroken,
          nextAction: circuitBroken ? 'STOP_REPEATED_CLI_FAILURE' : 'INSPECT_CONFIG_OR_CHANGE_APPROACH_BEFORE_RETRY',
          hint: circuitBroken
            ? `The exact same command and arguments in cwd="${cwdLabel}" failed ${identicalCount} times in a row (exitCode=${exitLabel}) with no intervening workspace edits; stop retrying verbatim and inspect configuration, change arguments, or report the concrete blocker.`
            : `The exact same command and arguments in cwd="${cwdLabel}" already failed ${identicalCount} times in a row (exitCode=${exitLabel}) with no intervening workspace edits. Do NOT re-run the identical command verbatim; inspect the error output/configuration, change arguments or fix the underlying files first.`
        };
      }
      const streakKey = `${classified.commandKey}|${classified.category}`;
      const streak = (streaks.get(streakKey) ?? 0) + 1;
      streaks.set(streakKey, streak);
      const effectiveThreshold = Number.isInteger(classified.circuitBreakThreshold) && classified.circuitBreakThreshold >= 2
        ? Math.min(threshold, classified.circuitBreakThreshold)
        : threshold;
      const circuitBroken = classified.circuitBreakable && streak >= effectiveThreshold;
      const hint = circuitBroken
        ? `${classified.hint} Repeated ${classified.category} failures (${streak}x on ${classified.commandKey}); stop retrying and report the concrete blocker and next step to the user.`
        : streak >= 2 && classified.circuitBreakable
          ? `${classified.hint} (${streak}/${effectiveThreshold} consecutive ${classified.category} failures on ${classified.commandKey}).`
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
