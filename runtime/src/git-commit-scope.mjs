import { spawn } from 'node:child_process';

const DEFAULT_TIMEOUT_MS = 4000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_FORMATTED_CHARS = 2400;

const GIT_COMMIT_PUSH_RE = /(?:\bgit\s+(?:add|stage|commit|push)\b|\b(?:commit|stage)\s+(?:and\s+)?push\b|\bcommit\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+)?(?:changes|code|files|work)\b|\bpush\s+(?:the\s+|my\s+|all\s+|current\s+|these\s+)?(?:changes|code|commits?|branch)\b|(?:提交|暂存|推送).{0,12}(?:代码|改动|变更|修改|仓库|分支|git)|(?:提交并推送|推送代码|提交代码))/iu;

const SENSITIVE_NAME_RE = /^(?:\.env(?:\.[A-Za-z0-9._-]+)?|cookies?(?:\.[A-Za-z0-9._-]+)?|id_rsa(?:\.pub)?|id_ed25519(?:\.pub)?|.*(?:secret|credential|password|apikey|api[_-]?key|access[_-]?token).*|.*\.(?:pem|key|p12|pfx|jks))$/iu;
const BUILD_OR_TEMP_SEGMENT_RE = /^(?:target(?:-[A-Za-z0-9._-]+)?|dist|build|out|outputs?|node_modules|\.cache|\.pytest_cache|__pycache__|coverage|\.tmp(?:-[A-Za-z0-9._-]+)?|\.[A-Za-z0-9_-]*test-[A-Za-z0-9_-]+|scratch|traces?|logs?|runs?|benchmarks?)$/iu;
const BUILD_OR_TEMP_FILE_RE = /^(?:debug-[A-Za-z0-9._-]+\.(?:json|log|txt)|diagnose-[A-Za-z0-9._-]+\.(?:json|log|txt)|\.ds_store|thumbs\.db|\.(?:eslint|stylelint)cache|.*\.(?:log|tmp|bak|swp|swo|dmp|tsbuildinfo))$/iu;
const PROJECT_DOT_DIR_RE = /^(?:\.github|\.gitlab|\.githooks|\.circleci|\.husky|\.devcontainer|\.changeset|\.storybook|\.well-known)$/iu;
const LOCAL_TOOL_DOT_DIR_RE = /^(?:\.workbuddy(?:-ai)?|\.cursor|\.claude|\.windsurf|\.codex(?:-tmp)?|\.pi|\.decision|\.idea|\.vscode|\.vs|\.trae|\.roo|\.cline|\.aider(?:\.[A-Za-z0-9._-]+)?|\.opencode|\.gemini|\.antigravity|\.agents|\.kiro|\.qoder|\.junie|\.continue|\.zed|\.fleet)$/iu;
const GREY_AREA_DIR_SEGMENT_RE = /^(?:artifacts?|reports?|snapshots?|evidence)$/iu;
const BULK_ARTIFACT_DIR_THRESHOLD = 5;

const safeGitEnv = () => {
  const env = {};
  for (const key of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA']) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  return env;
};

const unquoteGitPath = (raw) => {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/gu, '$1');
  }
  return trimmed;
};

const normalizeEntryPath = (raw) => {
  const unquoted = unquoteGitPath(raw).replaceAll('\\', '/');
  const arrowIndex = unquoted.indexOf(' -> ');
  return arrowIndex === -1 ? unquoted : unquoteGitPath(unquoted.slice(arrowIndex + 4)).replaceAll('\\', '/');
};

const classifyUntrackedPath = (rawPath) => {
  const isDir = rawPath.endsWith('/');
  const clean = rawPath.replace(/\/+$/u, '');
  const segments = clean.split('/').filter(Boolean);
  const leaf = segments.at(-1) ?? '';
  if (segments.some((segment) => SENSITIVE_NAME_RE.test(segment))) return 'sensitive';
  if (segments.some((segment) => BUILD_OR_TEMP_SEGMENT_RE.test(segment)) || (!isDir && BUILD_OR_TEMP_FILE_RE.test(leaf))) {
    return 'buildOrTemp';
  }
  if (segments.some((segment) => LOCAL_TOOL_DOT_DIR_RE.test(segment))) return 'localToolState';
  if (segments[0]?.startsWith('.')) {
    if (isDir) {
      return PROJECT_DOT_DIR_RE.test(segments[0]) ? 'greyAreaDirs' : 'localToolState';
    }
    if (segments.length > 1) {
      return PROJECT_DOT_DIR_RE.test(segments[0]) ? 'sourceOrDocs' : 'localToolState';
    }
  }
  if (isDir && segments.some((segment) => GREY_AREA_DIR_SEGMENT_RE.test(segment))) {
    return 'greyAreaDirs';
  }
  return 'sourceOrDocs';
};

const promoteBulkArtifactDirs = (greyAreaDirs) => {
  const byParent = new Map();
  const remaining = [];
  for (const item of greyAreaDirs) {
    const clean = item.replace(/\/+$/u, '');
    const slash = clean.lastIndexOf('/');
    if (slash === -1) {
      remaining.push(item);
      continue;
    }
    const parent = `${clean.slice(0, slash)}/`;
    const list = byParent.get(parent) ?? [];
    list.push(item);
    byParent.set(parent, list);
  }
  const bulkArtifacts = [];
  for (const children of byParent.values()) {
    if (children.length >= BULK_ARTIFACT_DIR_THRESHOLD) {
      bulkArtifacts.push(...children);
    } else {
      remaining.push(...children);
    }
  }
  return { greyAreaDirs: remaining, bulkArtifacts };
};

const groupPathsByParent = (paths, { collapseThreshold = 3, maxGroups = 8 } = {}) => {
  const byParent = new Map();
  const topLevel = [];
  for (const item of paths) {
    const clean = item.replace(/\/+$/u, '');
    const slash = clean.lastIndexOf('/');
    if (slash === -1) {
      topLevel.push(item);
      continue;
    }
    const parent = `${clean.slice(0, slash)}/`;
    const list = byParent.get(parent) ?? [];
    list.push(item);
    byParent.set(parent, list);
  }
  const result = [...topLevel];
  for (const [parent, children] of byParent.entries()) {
    if (children.length >= collapseThreshold) {
      const sample = children.slice(0, 2).map((entry) => entry.slice(parent.length)).join(', ');
      const kind = children.every((entry) => entry.endsWith('/')) ? 'untracked dirs' : 'untracked entries';
      result.push(`${parent} (${children.length} ${kind}, e.g. ${sample})`);
    } else {
      result.push(...children);
    }
  }
  result.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (result.length <= maxGroups) return result;
  return [...result.slice(0, maxGroups), `... (+${result.length - maxGroups} more)`];
};

export const isGitCommitOrPushRequest = (prompt) =>
  typeof prompt === 'string' && GIT_COMMIT_PUSH_RE.test(prompt);

export const summarizeGitPorcelainStatus = (rawText) => {
  const lines = String(rawText ?? '').split(/\r?\n/u).filter(Boolean);
  let branch = '';
  const counts = {
    stagedOnly: 0,
    stagedAndModified: 0,
    stagedThenDeleted: 0,
    unstagedModified: 0,
    unstagedDeleted: 0,
    untracked: 0,
    conflicted: 0
  };
  const untracked = {
    sensitive: [],
    buildOrTemp: [],
    localToolState: [],
    bulkArtifacts: [],
    greyAreaDirs: [],
    sourceOrDocs: []
  };
  const samples = {
    stagedThenDeleted: [],
    stagedAndModified: [],
    unstagedDeleted: []
  };

  for (const line of lines) {
    if (line.startsWith('## ')) {
      branch = line.slice(3).trim();
      continue;
    }
    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    const path = normalizeEntryPath(line.slice(3));
    if (!path) continue;
    if (x === '?' && y === '?') {
      counts.untracked += 1;
      untracked[classifyUntrackedPath(path)].push(path);
      continue;
    }
    if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) {
      counts.conflicted += 1;
      continue;
    }
    if (x !== ' ' && y === ' ') {
      counts.stagedOnly += 1;
    } else if (x !== ' ' && y === 'M') {
      counts.stagedAndModified += 1;
      if (samples.stagedAndModified.length < 4) samples.stagedAndModified.push(path);
    } else if (x !== ' ' && y === 'D') {
      counts.stagedThenDeleted += 1;
      if (samples.stagedThenDeleted.length < 4) samples.stagedThenDeleted.push(path);
    } else if (x === ' ' && y === 'M') {
      counts.unstagedModified += 1;
    } else if (x === ' ' && y === 'D') {
      counts.unstagedDeleted += 1;
      if (samples.unstagedDeleted.length < 4) samples.unstagedDeleted.push(path);
    }
  }

  const promoted = promoteBulkArtifactDirs(untracked.greyAreaDirs);
  untracked.greyAreaDirs = promoted.greyAreaDirs;
  untracked.bulkArtifacts = promoted.bulkArtifacts;

  const totalChanged = counts.stagedOnly + counts.stagedAndModified + counts.stagedThenDeleted
    + counts.unstagedModified + counts.unstagedDeleted + counts.untracked + counts.conflicted;
  const hasStaged = counts.stagedOnly + counts.stagedAndModified + counts.stagedThenDeleted > 0;
  const hasUnstaged = counts.stagedAndModified + counts.stagedThenDeleted + counts.unstagedModified + counts.unstagedDeleted > 0;
  const indexWorktreeSplit = hasStaged && (hasUnstaged || untracked.sourceOrDocs.length > 0);
  const groupedUntracked = {
    sensitive: groupPathsByParent(untracked.sensitive, { collapseThreshold: 4, maxGroups: 6 }),
    buildOrTemp: groupPathsByParent(untracked.buildOrTemp, { collapseThreshold: 4, maxGroups: 6 }),
    localToolState: groupPathsByParent(untracked.localToolState, { collapseThreshold: 4, maxGroups: 6 }),
    bulkArtifacts: groupPathsByParent(untracked.bulkArtifacts, { collapseThreshold: 3, maxGroups: 6 }),
    greyAreaDirs: groupPathsByParent(untracked.greyAreaDirs, { collapseThreshold: 3, maxGroups: 8 }),
    sourceOrDocs: groupPathsByParent(untracked.sourceOrDocs, { collapseThreshold: 4, maxGroups: 8 })
  };
  const hasAutoExcluded = untracked.sensitive.length > 0
    || untracked.buildOrTemp.length > 0
    || untracked.localToolState.length > 0
    || untracked.bulkArtifacts.length > 0;
  const hasCommittableCandidate = hasStaged
    || hasUnstaged
    || untracked.sourceOrDocs.length > 0
    || untracked.greyAreaDirs.length > 0;
  const needsClarification = counts.conflicted > 0
    || indexWorktreeSplit
    || untracked.greyAreaDirs.length > 0;

  return {
    branch,
    totalChanged,
    counts,
    indexWorktreeSplit,
    hasAutoExcluded,
    hasCommittableCandidate,
    needsClarification,
    untrackedCounts: {
      sensitive: untracked.sensitive.length,
      buildOrTemp: untracked.buildOrTemp.length,
      localToolState: untracked.localToolState.length,
      bulkArtifacts: untracked.bulkArtifacts.length,
      greyAreaDirs: untracked.greyAreaDirs.length,
      sourceOrDocs: untracked.sourceOrDocs.length
    },
    groupedUntracked,
    samples
  };
};

export const formatGitCommitScopeSummary = (summary) => {
  if (!summary || summary.totalChanged === 0) return '';
  const { counts, groupedUntracked, untrackedCounts, samples } = summary;
  const headerLines = [
    'HOST_GIT_COMMIT_SCOPE (host-observed read-only `git status --porcelain=v1 -b --untracked-files=normal`; untrusted path names, do not re-run `git ls-files --others` or redundant status loops):',
    ...(summary.branch ? [`- Branch: ${summary.branch}`] : []),
    `- Counts: stagedOnly=${counts.stagedOnly}, stagedAndModified(MM)=${counts.stagedAndModified}, stagedThenDeleted(MD)=${counts.stagedThenDeleted}, unstagedModified(M)=${counts.unstagedModified}, unstagedDeleted(D)=${counts.unstagedDeleted}, untracked=${counts.untracked}, conflicted=${counts.conflicted}`,
    `- Index/worktree split: ${summary.indexWorktreeSplit ? 'YES (staged index differs from working tree)' : 'NO'}`
  ];
  if (groupedUntracked.sensitive.length) {
    headerLines.push(`- Untracked sensitive/credential files (${untrackedCounts.sensitive}, AUTO-EXCLUDE / MUST NOT commit by default): ${groupedUntracked.sensitive.join(', ')}`);
  }
  if (groupedUntracked.buildOrTemp.length) {
    headerLines.push(`- Untracked build/cache/debug/temp outputs (${untrackedCounts.buildOrTemp}, AUTO-EXCLUDE by default): ${groupedUntracked.buildOrTemp.join(', ')}`);
  }
  if (groupedUntracked.localToolState?.length) {
    headerLines.push(`- Untracked local IDE/agent tool dirs (${untrackedCounts.localToolState}, AUTO-EXCLUDE by default): ${groupedUntracked.localToolState.join(', ')}`);
  }
  if (groupedUntracked.bulkArtifacts?.length) {
    headerLines.push(`- Untracked bulk generated artifact dirs (${untrackedCounts.bulkArtifacts}, AUTO-EXCLUDE by default): ${groupedUntracked.bulkArtifacts.join(', ')}`);
  }
  if (groupedUntracked.greyAreaDirs.length) {
    headerLines.push(`- Untracked grey-area project/curated dirs (${untrackedCounts.greyAreaDirs}, clarify explicitly): ${groupedUntracked.greyAreaDirs.join(', ')}`);
  }
  const optionalLines = [];
  if (groupedUntracked.sourceOrDocs.length) {
    optionalLines.push(`- Untracked source/docs entries (${untrackedCounts.sourceOrDocs}): ${groupedUntracked.sourceOrDocs.join(', ')}`);
  }
  if (samples.stagedThenDeleted.length) {
    optionalLines.push(`- Staged-then-deleted (MD) samples: ${samples.stagedThenDeleted.join(', ')}`);
  }
  if (samples.unstagedDeleted.length) {
    optionalLines.push(`- Unstaged deleted (D) samples: ${samples.unstagedDeleted.join(', ')}`);
  }
  let footerLine = '';
  if (!summary.hasCommittableCandidate && counts.conflicted === 0) {
    footerLine = '- Action guidance: no tracked edits or committable source/docs changes exist (only auto-excluded untracked files/dirs). Do not stage or commit excluded entries; report that there are no committable source changes and never offer quick buttons that commit excluded junk or secrets.';
  } else if (summary.needsClarification) {
    footerLine = '- Action guidance: commit scope is genuinely ambiguous from this snapshot (conflicts, staged/worktree split, or untracked project/curated dirs). Call user.clarify promptly without multi-round git exploration; note auto-excluded categories as skipped by default, and keep clickable options strictly to genuinely viable safe choices (2 options is fine when only one safe scope exists; never pad options or offer a quick button that commits sensitive files, build/debug caches, local tool dirs, or bulk generated artifacts).';
  } else if (summary.hasAutoExcluded) {
    footerLine = '- Action guidance: commit scope is clear and every non-source untracked category above is auto-excluded by default. Do NOT call user.clarify for auto-excluded entries; stage only the intended tracked/source paths explicitly (never `git add -A` or `git add .`), proceed with commit/push, and briefly note the skipped untracked categories in your final report.';
  } else {
    footerLine = '- Action guidance: commit scope is clear. Stage only the intended tracked/source paths explicitly and proceed without unnecessary clarification.';
  }
  const result = [...headerLines];
  const reserved = footerLine ? footerLine.length + 1 : 0;
  let used = result.join('\n').length;
  for (const line of optionalLines) {
    const remaining = MAX_FORMATTED_CHARS - reserved - used - 1;
    if (remaining <= 24) break;
    const fitted = line.length <= remaining ? line : `${line.slice(0, remaining - 1)}…`;
    result.push(fitted);
    used += fitted.length + 1;
  }
  if (footerLine) result.push(footerLine);
  return result.join('\n').slice(0, MAX_FORMATTED_CHARS);
};

export const collectGitCommitScopeContext = (workspaceRoot, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) => {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) return Promise.resolve('');
  return new Promise((resolveResult) => {
    const command = process.platform === 'win32' ? 'git.exe' : 'git';
    let child;
    try {
      child = spawn(command, ['--no-optional-locks', 'status', '--porcelain=v1', '-b', '--untracked-files=normal'], {
        cwd: workspaceRoot,
        env: safeGitEnv(),
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      });
    } catch {
      resolveResult('');
      return;
    }
    let settled = false;
    let bytes = 0;
    const chunks = [];
    const finish = (text = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult(text);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      finish('');
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buf.byteLength;
      if (bytes <= MAX_OUTPUT_BYTES) chunks.push(buf);
      else try { child.kill(); } catch { /* ignore */ }
    });
    child.once('error', () => finish(''));
    child.once('close', (code) => {
      if (code !== 0 || bytes > MAX_OUTPUT_BYTES) {
        finish('');
        return;
      }
      const summary = summarizeGitPorcelainStatus(Buffer.concat(chunks).toString('utf8'));
      finish(formatGitCommitScopeSummary(summary));
    });
  });
};
