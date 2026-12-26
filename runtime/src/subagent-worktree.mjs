import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { access, lstat, mkdir, readdir, rm, stat, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const MAX_GIT_OUTPUT_BYTES = 8 * 1024 * 1024;
const DEFAULT_GIT_TIMEOUT_MS = 60_000;
const SNAPSHOT_CACHE_TTL_MS = 5_000;
const SNAPSHOT_CACHE_MAX_ENTRIES = 16;
const inflightSnapshots = new Map();
const recentSnapshots = new Map();

const codedError = (code, message) => {
  const error = new Error(`${code}:${message}`);
  error.code = code;
  return error;
};

export const sanitizeWorktreeSegment = (value, fallback = 'sub') => {
  let safe = String(value ?? '')
    .split('')
    .map((ch) => (/[A-Za-z0-9-]/u.test(ch) ? ch : '-'))
    .join('')
    .slice(0, 48);
  while (safe.startsWith('-')) safe = safe.slice(1);
  while (safe.endsWith('-') || safe.endsWith('.')) safe = safe.slice(0, -1);
  return safe || fallback;
};

const unquoteGitPath = (value) => {
  const trimmed = String(value ?? '').trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replaceAll('\\\\', '\\');
  }
  return trimmed;
};

const pathExists = async (targetPath) => {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
};

const isDirectory = async (targetPath) => {
  try {
    return (await stat(targetPath)).isDirectory();
  } catch {
    return false;
  }
};

const SENSITIVE_ENV_KEY_RE = /(?:_API_KEY$|_SECRET|_TOKEN$)/iu;
const sanitizeGitEnv = (extra = {}) => {
  const sanitized = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_KEY_RE.test(key)) continue;
    sanitized[key] = value;
  }
  sanitized.GIT_TERMINAL_PROMPT = '0';
  return { ...sanitized, ...extra };
};

const runGit = (cwd, args, { env = {}, input, timeoutMs = DEFAULT_GIT_TIMEOUT_MS, signal, allowNonZero = false, rawStdout = false } = {}) => new Promise((resolvePromise, rejectPromise) => {
  if (signal?.aborted) {
    rejectPromise(codedError('SUBAGENT_ABORTED', 'Git operation aborted before start.'));
    return;
  }
  const child = spawn('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    env: sanitizeGitEnv(env),
    stdio: [input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  const stdoutChunks = [];
  const stderrChunks = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let settled = false;

  const finish = (err, value) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
    if (err) rejectPromise(err);
    else resolvePromise(value);
  };

  const onAbort = () => {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    finish(codedError('SUBAGENT_ABORTED', `git ${args[0] ?? ''} aborted`));
  };

  const timer = setTimeout(() => {
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
    finish(codedError('SUBAGENT_GIT_TIMEOUT', `git ${args[0] ?? ''} timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  timer.unref?.();

  if (signal) signal.addEventListener('abort', onAbort, { once: true });

  child.stdout?.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (stdoutBytes + buf.length <= MAX_GIT_OUTPUT_BYTES) {
      stdoutChunks.push(buf);
      stdoutBytes += buf.length;
    } else if (stdoutBytes < MAX_GIT_OUTPUT_BYTES) {
      stdoutChunks.push(buf.subarray(0, MAX_GIT_OUTPUT_BYTES - stdoutBytes));
      stdoutBytes = MAX_GIT_OUTPUT_BYTES;
    }
  });

  child.stderr?.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (stderrBytes + buf.length <= 256 * 1024) {
      stderrChunks.push(buf);
      stderrBytes += buf.length;
    }
  });

  child.on('error', (error) => {
    finish(codedError('SUBAGENT_GIT_ERROR', `Failed to run git: ${error?.message ?? error}`));
  });

  child.on('close', (exitCode) => {
    const stdoutBuf = Buffer.concat(stdoutChunks);
    const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
    const stdout = rawStdout ? stdoutBuf : stdoutBuf.toString('utf8').trim();
    if (exitCode === 0 || allowNonZero) {
      finish(null, { exitCode: exitCode ?? 1, stdout, stderr });
      return;
    }
    const detail = (stderr || (typeof stdout === 'string' ? stdout : '')).slice(0, 500) || `git exited with code ${exitCode}`;
    finish(codedError('SUBAGENT_GIT_FAILED', detail));
  });

  if (input !== undefined && child.stdin) {
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  }
});

const primaryWorktreePath = async (repoPath, signal) => {
  const { stdout } = await runGit(repoPath, ['worktree', 'list', '--porcelain'], { signal });
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.startsWith('worktree ')) {
      const candidate = unquoteGitPath(line.slice('worktree '.length));
      if (candidate) return candidate;
    }
  }
  throw codedError('SUBAGENT_WORKTREE_UNAVAILABLE', 'Unable to locate primary git worktree.');
};

const allocateUniqueBranch = async (primary, runId, subagentId, signal) => {
  const runPart = sanitizeWorktreeSegment(runId, 'run').slice(-16);
  const subPart = sanitizeWorktreeSegment(subagentId, 'sub').slice(0, 24);
  const base = `dda/sub-${runPart}-${subPart}`;
  let candidate = base;
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const check = await runGit(primary, ['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`], {
      signal,
      allowNonZero: true
    });
    if (check.exitCode !== 0) return candidate;
    candidate = `${base}-${Date.now().toString(36)}-${attempt}`;
  }
  throw codedError('SUBAGENT_WORKTREE_UNAVAILABLE', 'Unable to allocate a unique worktree branch name.');
};

const allocateUniqueDestination = async (checkout, runId, subagentId) => {
  const repoName = basename(checkout) || 'workspace';
  const parent = dirname(checkout) || checkout;
  const root = join(parent, `${repoName}.worktrees`);
  const runPart = sanitizeWorktreeSegment(runId, 'run').slice(-16);
  const subPart = sanitizeWorktreeSegment(subagentId, 'sub').slice(0, 24);
  const baseName = `sub-${runPart}-${subPart}`;
  let dest = join(root, baseName);
  if (await pathExists(dest)) {
    dest = join(root, `${baseName}-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`);
  }
  await mkdir(root, { recursive: true });
  return dest;
};

/**
 * Capture current uncommitted working-tree state into a temporary dangling commit
 * using a throwaway GIT_INDEX_FILE so the primary checkout, .git/index, HEAD,
 * and stash stack are never mutated.
 */
const createWorkingTreeSnapshotCommit = async ({ checkout, baseCommit, signal }) => {
  const tempIndex = join(tmpdir(), `dda-subagent-idx-${randomUUID()}`);
  const gitEnv = {
    GIT_INDEX_FILE: tempIndex,
    GIT_WORK_TREE: checkout,
    GIT_AUTHOR_NAME: 'dda-subagent',
    GIT_AUTHOR_EMAIL: 'dda-subagent@local',
    GIT_COMMITTER_NAME: 'dda-subagent',
    GIT_COMMITTER_EMAIL: 'dda-subagent@local'
  };
  try {
    await runGit(checkout, ['read-tree', baseCommit], { env: gitEnv, signal });
    const addAll = await runGit(checkout, ['add', '-A'], { env: gitEnv, signal, allowNonZero: true });
    if (addAll.exitCode !== 0) {
      // Fall back to tracked modified files if an untracked file is locked on Windows.
      const addTracked = await runGit(checkout, ['add', '-u'], { env: gitEnv, signal, allowNonZero: true });
      if (addTracked.exitCode !== 0) {
        return { snapshotCommit: null, fallbackReason: addAll.stderr || 'SNAPSHOT_ADD_FAILED' };
      }
    }
    const { stdout: treeSha } = await runGit(checkout, ['write-tree'], { env: gitEnv, signal });
    const { stdout: headTreeSha } = await runGit(checkout, ['rev-parse', `${baseCommit}^{tree}`], { signal });
    if (!treeSha || treeSha === headTreeSha) {
      return { snapshotCommit: null };
    }
    const { stdout: commitSha } = await runGit(
      checkout,
      ['commit-tree', treeSha, '-p', baseCommit, '-m', 'dda subagent working-tree snapshot'],
      { env: gitEnv, signal }
    );
    return { snapshotCommit: commitSha || null };
  } catch (error) {
    return { snapshotCommit: null, fallbackReason: error?.message ?? String(error) };
  } finally {
    await rm(tempIndex, { force: true }).catch(() => {});
  }
};

const getOrCreateWorkingTreeSnapshotCommit = async ({ checkout, baseCommit, statusKey, signal }) => {
  const key = `${checkout}::${baseCommit}::${statusKey}`;
  const now = Date.now();
  for (const [k, entry] of recentSnapshots.entries()) {
    if (now - entry.createdAtMs > SNAPSHOT_CACHE_TTL_MS) {
      recentSnapshots.delete(k);
    }
  }
  const cached = recentSnapshots.get(key);
  if (cached) return cached.result;
  const inflight = inflightSnapshots.get(key);
  if (inflight) return inflight;
  const promise = createWorkingTreeSnapshotCommit({ checkout, baseCommit, signal })
    .then((result) => {
      if (recentSnapshots.size >= SNAPSHOT_CACHE_MAX_ENTRIES) {
        const oldestKey = recentSnapshots.keys().next().value;
        if (oldestKey !== undefined) recentSnapshots.delete(oldestKey);
      }
      recentSnapshots.set(key, { result, createdAtMs: Date.now() });
      return result;
    })
    .finally(() => {
      inflightSnapshots.delete(key);
    });
  inflightSnapshots.set(key, promise);
  return promise;
};

const isSymbolicLinkPath = async (targetPath) => {
  try {
    return (await lstat(targetPath)).isSymbolicLink();
  } catch {
    return false;
  }
};

const linkNodeModulesJunctions = async (checkout, worktreePath) => {
  const linked = [];
  const candidates = [''];
  try {
    const topEntries = await readdir(checkout, { withFileTypes: true });
    for (const entry of topEntries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'target') continue;
      candidates.push(entry.name);
    }
  } catch {
    // Best-effort scan of immediate workspace subdirs.
  }
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  for (const relDir of candidates) {
    const srcNm = relDir ? join(checkout, relDir, 'node_modules') : join(checkout, 'node_modules');
    const destParent = relDir ? join(worktreePath, relDir) : worktreePath;
    const destNm = join(destParent, 'node_modules');
    if (!(await isDirectory(srcNm))) continue;
    if (relDir && !(await isDirectory(destParent))) continue;
    if (await pathExists(destNm) || await isSymbolicLinkPath(destNm)) continue;
    try {
      await symlink(srcNm, destNm, linkType);
      linked.push(relDir ? `${relDir}/node_modules` : 'node_modules');
    } catch {
      // Best-effort: never fail worktree creation if junctions are disallowed.
    }
  }
  return linked;
};

export const unlinkWorktreeJunctions = async (worktree) => {
  if (!worktree?.path || !Array.isArray(worktree.linkedJunctions) || worktree.linkedJunctions.length === 0) {
    return;
  }
  for (const relPath of worktree.linkedJunctions) {
    const dest = join(worktree.path, relPath);
    if (await isSymbolicLinkPath(dest)) {
      await unlink(dest).catch(() => {});
    }
  }
};

/**
 * Allocate an isolated linked git worktree for a write-capable subagent.
 */
export async function allocateSubagentWorktree({
  workspaceRoot,
  runId = 'run',
  subagentId = 'sub-1',
  baseMode = 'WORKING_TREE_SNAPSHOT',
  signal
} = {}) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim()) {
    throw codedError('SUBAGENT_WORKTREE_UNAVAILABLE', 'Workspace root is required to allocate a subagent worktree.');
  }
  const inside = await runGit(workspaceRoot, ['rev-parse', '--is-inside-work-tree'], {
    signal,
    allowNonZero: true
  });
  if (inside.exitCode !== 0 || inside.stdout !== 'true') {
    throw codedError('SUBAGENT_WORKTREE_UNAVAILABLE', 'Workspace is not a git repository; cannot create an isolated worktree.');
  }
  const headResult = await runGit(workspaceRoot, ['rev-parse', 'HEAD'], {
    signal,
    allowNonZero: true
  });
  const baseCommit = headResult.exitCode === 0 ? headResult.stdout : '';
  if (!baseCommit) {
    throw codedError('SUBAGENT_WORKTREE_UNAVAILABLE', 'Git repository has no commits yet; cannot create an isolated worktree.');
  }

  const primary = await primaryWorktreePath(workspaceRoot, signal);
  const { stdout: checkout } = await runGit(workspaceRoot, ['rev-parse', '--show-toplevel'], { signal });
  const { stdout: prefixRaw } = await runGit(workspaceRoot, ['rev-parse', '--show-prefix'], { signal });
  const prefix = prefixRaw.replace(/^\/+|\/+$/gu, '');
  const statusOut = await runGit(checkout, ['status', '--porcelain'], { signal, allowNonZero: true });
  const primaryDirtyCount = statusOut.exitCode === 0
    ? statusOut.stdout.split(/\r?\n/u).filter((line) => line.trim().length > 0).length
    : 0;

  let startCommit = baseCommit;
  let snapshotCommit = null;
  let snapshotFallbackReason;
  if (baseMode === 'WORKING_TREE_SNAPSHOT' && primaryDirtyCount > 0) {
    const snap = await getOrCreateWorkingTreeSnapshotCommit({
      checkout,
      baseCommit,
      statusKey: statusOut.exitCode === 0 ? statusOut.stdout : String(primaryDirtyCount),
      signal
    });
    if (snap.snapshotCommit) {
      snapshotCommit = snap.snapshotCommit;
      startCommit = snap.snapshotCommit;
    } else if (snap.fallbackReason) {
      snapshotFallbackReason = snap.fallbackReason;
    }
  }

  const branch = await allocateUniqueBranch(primary, runId, subagentId, signal);
  const path = await allocateUniqueDestination(checkout, runId, subagentId);
  await runGit(primary, ['worktree', 'add', '-b', branch, path, startCommit], { signal });
  const linkedJunctions = await linkNodeModulesJunctions(checkout, path);

  const workspace = prefix ? join(path, prefix) : path;
  const worktree = {
    subagentId,
    path,
    workspace,
    primary,
    checkout,
    prefix,
    branch,
    baseCommit,
    startCommit,
    snapshotCommit,
    baseMode,
    primaryDirtyCount,
    linkedJunctions,
    ...(snapshotFallbackReason ? { snapshotFallbackReason } : {}),
    createdAtMs: Date.now()
  };

  if (!(await isDirectory(workspace))) {
    await discardSubagentWorktree(worktree, { force: true }).catch(() => {});
    throw codedError('SUBAGENT_WORKTREE_UNAVAILABLE', `Selected subdirectory "${prefix}" does not exist at commit ${startCommit.slice(0, 7)}.`);
  }

  return worktree;
}

/**
 * Commit any uncommitted subagent edits inside its isolated branch, collect diff
 * metadata, or auto-remove the worktree if no changes were made.
 */
export async function finalizeSubagentWorktree(worktree, { autoCommitMessage, signal } = {}) {
  if (!worktree?.path || !worktree?.branch) {
    throw codedError('SUBAGENT_WORKTREE_INVALID', 'Invalid subagent worktree descriptor.');
  }
  await unlinkWorktreeJunctions(worktree);
  const statusRes = await runGit(
    worktree.path,
    ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'],
    { signal }
  );
  const hasDirty = statusRes.stdout.trim().length > 0;
  let autoCommitted = false;
  if (hasDirty) {
    await runGit(worktree.path, ['add', '-A'], { signal });
    const message = String(autoCommitMessage || `dda subagent(${worktree.subagentId}): worktree changes`).slice(0, 200);
    await runGit(
      worktree.path,
      ['commit', '--no-verify', '-m', message],
      {
        signal,
        env: {
          GIT_AUTHOR_NAME: 'dda-subagent',
          GIT_AUTHOR_EMAIL: 'dda-subagent@local',
          GIT_COMMITTER_NAME: 'dda-subagent',
          GIT_COMMITTER_EMAIL: 'dda-subagent@local'
        }
      }
    );
    autoCommitted = true;
  }

  const { stdout: headCommit } = await runGit(worktree.path, ['rev-parse', 'HEAD'], { signal });
  if (headCommit === worktree.startCommit) {
    const removed = await discardSubagentWorktree(worktree, { force: false, signal });
    return {
      hasChanges: false,
      autoCommitted: false,
      disposition: removed.removed ? 'REMOVED_CLEAN' : 'KEPT_CLEAN_REMOVE_FAILED',
      headCommit,
      changedFiles: [],
      diffStat: '',
      commitCount: 0,
      ...(removed.reason ? { reason: removed.reason } : {})
    };
  }

  const range = `${worktree.startCommit}..${headCommit}`;
  const [filesRes, statRes, countRes] = await Promise.all([
    runGit(worktree.path, ['diff', '--name-only', range], { signal }),
    runGit(worktree.path, ['diff', '--stat', range], { signal }),
    runGit(worktree.path, ['rev-list', '--count', range], { signal })
  ]);
  const changedFiles = filesRes.stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const commitCount = Number.parseInt(countRes.stdout, 10) || 1;
  if (worktree.checkout && worktree.path) {
    worktree.linkedJunctions = await linkNodeModulesJunctions(worktree.checkout, worktree.path);
  }
  return {
    hasChanges: changedFiles.length > 0 || commitCount > 0,
    autoCommitted,
    disposition: 'KEPT_WITH_CHANGES',
    headCommit,
    changedFiles,
    diffStat: statRes.stdout,
    commitCount
  };
}

/**
 * Inspect the unified diff and commit list produced by a subagent worktree.
 */
export async function inspectSubagentWorktree(worktree, { maxDiffChars = 48_000, signal } = {}) {
  const { stdout: headCommit } = await runGit(worktree.primary, ['rev-parse', worktree.branch], { signal });
  const range = `${worktree.startCommit}..${headCommit}`;
  const [filesRes, statRes, logRes, diffRes] = await Promise.all([
    runGit(worktree.primary, ['diff', '--name-only', range], { signal }),
    runGit(worktree.primary, ['diff', '--stat', range], { signal }),
    runGit(worktree.primary, ['log', '--oneline', range], { signal }),
    runGit(worktree.primary, ['diff', range], { signal })
  ]);
  const fullDiff = diffRes.stdout;
  const diffTruncated = fullDiff.length > maxDiffChars;
  return {
    branch: worktree.branch,
    baseCommit: worktree.baseCommit,
    startCommit: worktree.startCommit,
    headCommit,
    changedFiles: filesRes.stdout.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean),
    diffStat: statRes.stdout,
    commits: logRes.stdout.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean),
    diff: diffTruncated ? `${fullDiff.slice(0, maxDiffChars)}\n…[truncated]` : fullDiff,
    diffTruncated
  };
}

const parseApplyConflictFiles = (stderr, fallbackFiles = []) => {
  const files = new Set();
  for (const line of String(stderr ?? '').split(/\r?\n/u)) {
    const match = line.match(/^error:\s+(?:patch failed:\s+)?([^:\n]+?)(?::\d+|:)/u);
    if (match?.[1]) {
      const candidate = match[1].trim();
      if (candidate && !candidate.includes(' ')) files.add(candidate);
    }
  }
  return files.size > 0 ? [...files] : fallbackFiles;
};

/**
 * Deterministically integrate a subagent's delta (`startCommit..headCommit`) into
 * the parent checkout using a zero-side-effect precheck (`git apply --check`)
 * before applying to the working tree.
 */
export async function integrateSubagentWorktree(worktree, {
  targetCwd,
  deleteWorktreeOnSuccess = true,
  dryRun = false,
  signal
} = {}) {
  const applyDir = targetCwd || worktree.checkout || worktree.primary;
  const { stdout: headCommit } = await runGit(worktree.primary, ['rev-parse', worktree.branch], { signal });
  if (headCommit === worktree.startCommit) {
    let worktreeRemoved = false;
    if (!dryRun && deleteWorktreeOnSuccess) {
      const disc = await discardSubagentWorktree(worktree, { force: true, signal }).catch(() => ({ removed: false }));
      worktreeRemoved = disc.removed === true;
    }
    return {
      ok: true,
      applied: false,
      dryRun,
      reason: 'NO_CHANGES',
      mergedFiles: [],
      diffStat: '',
      worktreeRemoved
    };
  }

  const range = `${worktree.startCommit}..${headCommit}`;
  const [filesRes, statRes, patchRes] = await Promise.all([
    runGit(worktree.primary, ['diff', '--name-only', range], { signal }),
    runGit(worktree.primary, ['diff', '--stat', range], { signal }),
    runGit(worktree.primary, ['diff', '--binary', range], { signal, rawStdout: true })
  ]);
  const changedFiles = filesRes.stdout.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
  const patchBuffer = patchRes.stdout;
  if (!patchBuffer || patchBuffer.length === 0) {
    return {
      ok: true,
      applied: false,
      dryRun,
      reason: 'EMPTY_PATCH',
      mergedFiles: [],
      diffStat: statRes.stdout,
      worktreeRemoved: false
    };
  }

  if (/(?:^|\n)(?:new file mode|new mode|old mode) 120000(?:\r?\n|$)/u.test(patchBuffer.toString('latin1'))) {
    return {
      ok: false,
      applied: false,
      dryRun,
      errorCode: 'SUBAGENT_SYMLINK_FORBIDDEN',
      message: `Patch from subagent branch ${worktree.branch} contains symlink entries (mode 120000) and was not applied.`,
      changedFiles,
      worktreeRemoved: false
    };
  }

  // Pre-check with zero working-tree mutation.
  const check = await runGit(applyDir, ['apply', '--check', '--whitespace=nowarn'], {
    input: patchBuffer,
    signal,
    allowNonZero: true
  });
  if (check.exitCode !== 0) {
    return {
      ok: false,
      applied: false,
      dryRun,
      errorCode: 'SUBAGENT_MERGE_CONFLICT',
      message: `Patch from subagent branch ${worktree.branch} conflicts with the current workspace and was not applied. Inspect the diff and resolve manually.`,
      conflictFiles: parseApplyConflictFiles(check.stderr, changedFiles),
      detail: check.stderr.slice(0, 1200),
      changedFiles,
      worktreeRemoved: false
    };
  }

  if (dryRun) {
    return {
      ok: true,
      applied: false,
      dryRun: true,
      mergedFiles: changedFiles,
      diffStat: statRes.stdout,
      worktreeRemoved: false
    };
  }

  await runGit(applyDir, ['apply', '--whitespace=nowarn'], {
    input: patchBuffer,
    signal
  });

  let worktreeRemoved = false;
  if (deleteWorktreeOnSuccess) {
    const disc = await discardSubagentWorktree(worktree, { force: true, signal }).catch(() => ({ removed: false }));
    worktreeRemoved = disc.removed === true;
  }
  return {
    ok: true,
    applied: true,
    dryRun: false,
    mergedFiles: changedFiles,
    diffStat: statRes.stdout,
    branch: worktree.branch,
    headCommit,
    worktreeRemoved
  };
}

/**
 * Remove a subagent's worktree directory and temporary branch safely.
 */
export async function discardSubagentWorktree(worktree, { force = true, signal } = {}) {
  if (!worktree?.primary) return { removed: false, reason: 'MISSING_PRIMARY' };
  await unlinkWorktreeJunctions(worktree);
  const branchRef = `refs/heads/${worktree.branch}`;
  let removeError;
  if (worktree.path && await pathExists(worktree.path)) {
    const args = force ? ['worktree', 'remove', '--force', worktree.path] : ['worktree', 'remove', worktree.path];
    const res = await runGit(worktree.primary, args, { signal, allowNonZero: true });
    if (res.exitCode !== 0) {
      removeError = res.stderr || `git worktree remove exited ${res.exitCode}`;
      if (force) {
        await rm(worktree.path, { recursive: true, force: true }).catch(() => {});
        await runGit(worktree.primary, ['worktree', 'prune'], { signal, allowNonZero: true }).catch(() => {});
      }
    }
  } else {
    await runGit(worktree.primary, ['worktree', 'prune'], { signal, allowNonZero: true }).catch(() => {});
  }

  let branchRemoved = true;
  if (worktree.branch) {
    const exists = await runGit(worktree.primary, ['show-ref', '--verify', '--quiet', branchRef], {
      signal,
      allowNonZero: true
    });
    if (exists.exitCode === 0) {
      const delArgs = force
        ? ['branch', '-D', worktree.branch]
        : ['update-ref', '-d', branchRef, worktree.startCommit];
      const delRes = await runGit(worktree.primary, delArgs, { signal, allowNonZero: true });
      if (delRes.exitCode !== 0) {
        branchRemoved = false;
        removeError = removeError || delRes.stderr || 'BRANCH_DELETE_FAILED';
      }
    }
  }

  const stillOnDisk = worktree.path ? await pathExists(worktree.path) : false;
  return {
    removed: !stillOnDisk && branchRemoved,
    ...(removeError && (stillOnDisk || !branchRemoved) ? { reason: removeError } : {})
  };
}

/**
 * Detect files modified by 2 or more sibling subagents so the parent can anticipate
 * merge conflicts before integrating.
 */
export function detectSubagentFileOverlaps(results = []) {
  const byPath = new Map();
  for (const item of results) {
    const files = Array.isArray(item?.worktree?.changedFiles)
      ? item.worktree.changedFiles
      : (Array.isArray(item?.changedFiles) ? item.changedFiles : null);
    if (!files) continue;
    for (const filePath of files) {
      const key = process.platform === 'win32' ? filePath.replaceAll('\\', '/').toLowerCase() : filePath.replaceAll('\\', '/');
      let entry = byPath.get(key);
      if (!entry) {
        entry = { path: filePath.replaceAll('\\', '/'), subagents: [] };
        byPath.set(key, entry);
      }
      if (!entry.subagents.includes(item.id)) entry.subagents.push(item.id);
    }
  }
  return [...byPath.values()]
    .filter((entry) => entry.subagents.length > 1)
    .sort((a, b) => a.path.localeCompare(b.path));
}
