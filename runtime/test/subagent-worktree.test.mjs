import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allocateSubagentWorktree,
  detectSubagentFileOverlaps,
  discardSubagentWorktree,
  finalizeSubagentWorktree,
  inspectSubagentWorktree,
  integrateSubagentWorktree
} from '../src/subagent-worktree.mjs';

const git = (cwd, args) => execFileSync('git', args, {
  cwd,
  encoding: 'utf8',
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe']
}).trim();

const makeTempGitRepo = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'DDA Test']);
  await writeFile(join(dir, 'a.txt'), 'line1\nline2\n', 'utf8');
  await writeFile(join(dir, 'b.txt'), 'hello\n', 'utf8');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);
  return dir;
};

test('clean subagent worktree is auto-removed on finalize while dirty one auto-commits and keeps branch', async () => {
  const repo = await makeTempGitRepo('dda-subwt-clean-');
  try {
    const wtClean = await allocateSubagentWorktree({ workspaceRoot: repo, runId: 'run-100', subagentId: 'clean-sub' });
    const cleanFinal = await finalizeSubagentWorktree(wtClean);
    assert.equal(cleanFinal.hasChanges, false);
    assert.equal(cleanFinal.disposition, 'REMOVED_CLEAN');

    const wtDirty = await allocateSubagentWorktree({ workspaceRoot: repo, runId: 'run-100', subagentId: 'dirty-sub' });
    await writeFile(join(wtDirty.workspace, 'a.txt'), 'line1\nline2-edited\n', 'utf8');
    const dirtyFinal = await finalizeSubagentWorktree(wtDirty);
    assert.equal(dirtyFinal.hasChanges, true);
    assert.equal(dirtyFinal.autoCommitted, true);
    assert.equal(dirtyFinal.disposition, 'KEPT_WITH_CHANGES');
    assert.deepEqual(dirtyFinal.changedFiles, ['a.txt']);

    const inspected = await inspectSubagentWorktree(wtDirty);
    assert.match(inspected.diff, /line2-edited/);

    const discarded = await discardSubagentWorktree(wtDirty, { force: true });
    assert.equal(discarded.removed, true);
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(`${repo}.worktrees`, { recursive: true, force: true });
  }
});

test('WORKING_TREE_SNAPSHOT exposes primary uncommitted edits without mutating primary index or HEAD', async () => {
  const repo = await makeTempGitRepo('dda-subwt-snap-');
  try {
    // Dirty primary checkout with both modified tracked file and untracked file.
    await writeFile(join(repo, 'a.txt'), 'line1-dirty\nline2\n', 'utf8');
    await writeFile(join(repo, 'untracked.txt'), 'draft\n', 'utf8');
    const beforeHead = git(repo, ['rev-parse', 'HEAD']);
    const beforeStatus = git(repo, ['status', '--porcelain']);

    const wt = await allocateSubagentWorktree({
      workspaceRoot: repo,
      runId: 'run-snap',
      subagentId: 'snap-sub',
      baseMode: 'WORKING_TREE_SNAPSHOT'
    });
    assert.ok(wt.snapshotCommit, 'expected a snapshotCommit for dirty primary checkout');
    assert.equal(git(repo, ['rev-parse', 'HEAD']), beforeHead, 'primary HEAD must not change');
    assert.equal(git(repo, ['status', '--porcelain']), beforeStatus, 'primary status/index must not change');

    // Subagent sees the dirty edits from primary.
    assert.equal(await readFile(join(wt.workspace, 'a.txt'), 'utf8'), 'line1-dirty\nline2\n');
    assert.equal(await readFile(join(wt.workspace, 'untracked.txt'), 'utf8'), 'draft\n');

    // Subagent makes its own incremental edit to b.txt.
    await writeFile(join(wt.workspace, 'b.txt'), 'hello-from-subagent\n', 'utf8');
    const finalized = await finalizeSubagentWorktree(wt);
    assert.deepEqual(finalized.changedFiles, ['b.txt']);

    // Integrate applies ONLY b.txt delta onto primary without disturbing a.txt or untracked.txt.
    const merged = await integrateSubagentWorktree(wt, { targetCwd: repo, deleteWorktreeOnSuccess: true });
    assert.equal(merged.ok, true);
    assert.equal(merged.applied, true);
    assert.equal(merged.worktreeRemoved, true);
    assert.deepEqual(merged.mergedFiles, ['b.txt']);
    assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'line1-dirty\nline2\n');
    assert.equal(await readFile(join(repo, 'b.txt'), 'utf8'), 'hello-from-subagent\n');
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(`${repo}.worktrees`, { recursive: true, force: true });
  }
});

test('disjoint sibling worktrees integrate cleanly while conflicting edits fail closed without dirtying primary', async () => {
  const repo = await makeTempGitRepo('dda-subwt-conflict-');
  try {
    const wt1 = await allocateSubagentWorktree({ workspaceRoot: repo, runId: 'run-2', subagentId: 'sub-1' });
    const wt2 = await allocateSubagentWorktree({ workspaceRoot: repo, runId: 'run-2', subagentId: 'sub-2' });
    const wt3 = await allocateSubagentWorktree({ workspaceRoot: repo, runId: 'run-2', subagentId: 'sub-3' });

    await writeFile(join(wt1.workspace, 'a.txt'), 'line1-from-sub1\nline2\n', 'utf8');
    await writeFile(join(wt2.workspace, 'b.txt'), 'hello-from-sub2\n', 'utf8');
    await writeFile(join(wt3.workspace, 'a.txt'), 'line1-from-sub3\nline2\n', 'utf8');

    const [f1, f2, f3] = await Promise.all([
      finalizeSubagentWorktree(wt1),
      finalizeSubagentWorktree(wt2),
      finalizeSubagentWorktree(wt3)
    ]);

    const overlaps = detectSubagentFileOverlaps([
      { id: 'sub-1', worktree: f1 },
      { id: 'sub-2', worktree: f2 },
      { id: 'sub-3', worktree: f3 }
    ]);
    assert.deepEqual(overlaps, [{ path: 'a.txt', subagents: ['sub-1', 'sub-3'] }]);

    const m1 = await integrateSubagentWorktree(wt1, { targetCwd: repo, deleteWorktreeOnSuccess: true });
    assert.equal(m1.ok, true);
    const m2 = await integrateSubagentWorktree(wt2, { targetCwd: repo, deleteWorktreeOnSuccess: true });
    assert.equal(m2.ok, true);

    // sub-3 modifies the same line of a.txt as sub-1 -> must fail closed with SUBAGENT_MERGE_CONFLICT.
    const m3 = await integrateSubagentWorktree(wt3, { targetCwd: repo, deleteWorktreeOnSuccess: true });
    assert.equal(m3.ok, false);
    assert.equal(m3.errorCode, 'SUBAGENT_MERGE_CONFLICT');
    assert.equal(m3.applied, false);
    assert.equal(m3.worktreeRemoved, false);
    // Primary still has sub-1 and sub-2 changes cleanly without conflict markers.
    assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'line1-from-sub1\nline2\n');
    assert.equal(await readFile(join(repo, 'b.txt'), 'utf8'), 'hello-from-sub2\n');

    await discardSubagentWorktree(wt3, { force: true });
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(`${repo}.worktrees`, { recursive: true, force: true });
  }
});

test('allocateSubagentWorktree fails closed with SUBAGENT_WORKTREE_UNAVAILABLE on non-git or empty repo', async () => {
  const plainDir = await mkdtemp(join(tmpdir(), 'dda-subwt-nongit-'));
  const emptyRepo = await mkdtemp(join(tmpdir(), 'dda-subwt-emptygit-'));
  try {
    git(emptyRepo, ['init', '-b', 'main']);
    await assert.rejects(
      () => allocateSubagentWorktree({ workspaceRoot: plainDir, runId: 'r', subagentId: 's' }),
      (err) => err?.code === 'SUBAGENT_WORKTREE_UNAVAILABLE'
    );
    await assert.rejects(
      () => allocateSubagentWorktree({ workspaceRoot: emptyRepo, runId: 'r', subagentId: 's' }),
      (err) => err?.code === 'SUBAGENT_WORKTREE_UNAVAILABLE'
    );
  } finally {
    await rm(plainDir, { recursive: true, force: true });
    await rm(emptyRepo, { recursive: true, force: true });
  }
});
