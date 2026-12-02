import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  collectGitCommitScopeContext,
  formatGitCommitScopeSummary,
  isGitCommitOrPushRequest,
  summarizeGitPorcelainStatus
} from '../src/git-commit-scope.mjs';

test('isGitCommitOrPushRequest matches commit/push intents in Chinese and English without broad false positives', () => {
  assert.equal(isGitCommitOrPushRequest('提交并推送代码'), true);
  assert.equal(isGitCommitOrPushRequest('把当前改动提交到 git 分支'), true);
  assert.equal(isGitCommitOrPushRequest('Please commit and push my changes'), true);
  assert.equal(isGitCommitOrPushRequest('git commit the current work'), true);
  assert.equal(isGitCommitOrPushRequest('帮我排查一下登录超时原因'), false);
  assert.equal(isGitCommitOrPushRequest('Run unit tests and summarize failures'), false);
});

test('summarizeGitPorcelainStatus categorizes index split, auto-excluded categories, and project grey-area dirs', () => {
  const artifactDirs = Array.from({ length: 12 }, (_, idx) => `?? docs/artifacts/repair-case-${idx + 1}/`);
  const porcelain = [
    '## fix/multi-session...origin/fix/multi-session [ahead 1]',
    'M  runtime/src/index.mjs',
    'MM runtime/src/controlled-tools.mjs',
    'MD runtime/src/agent-council.mjs',
    ' M desktop/src/main.ts',
    ' D desktop/src/domain/role-activity.ts',
    '?? Cookies.devin.copy',
    '?? .env.local',
    '?? debug-verifier.json',
    '?? desktop/src-tauri/target-b199/',
    '?? runtime/.binding-test-FaKW2V/',
    '?? .workbuddy-ai/',
    '?? .github/',
    ...artifactDirs,
    '?? runtime/src/host/',
    '?? desktop/src/domain/history-replay.ts'
  ].join('\n');

  const summary = summarizeGitPorcelainStatus(porcelain);
  assert.equal(summary.branch, 'fix/multi-session...origin/fix/multi-session [ahead 1]');
  assert.equal(summary.counts.stagedOnly, 1);
  assert.equal(summary.counts.stagedAndModified, 1);
  assert.equal(summary.counts.stagedThenDeleted, 1);
  assert.equal(summary.counts.unstagedModified, 1);
  assert.equal(summary.counts.unstagedDeleted, 1);
  assert.equal(summary.indexWorktreeSplit, true);
  assert.equal(summary.hasAutoExcluded, true);
  assert.equal(summary.hasCommittableCandidate, true);
  assert.equal(summary.needsClarification, true);
  assert.deepEqual(summary.groupedUntracked.sensitive, ['.env.local', 'Cookies.devin.copy']);
  assert.deepEqual(summary.groupedUntracked.buildOrTemp, [
    'debug-verifier.json',
    'desktop/src-tauri/target-b199/',
    'runtime/.binding-test-FaKW2V/'
  ]);
  assert.deepEqual(summary.groupedUntracked.localToolState, ['.workbuddy-ai/']);
  assert.equal(summary.untrackedCounts.bulkArtifacts, 12);
  assert.ok(summary.groupedUntracked.bulkArtifacts.some((entry) => entry.startsWith('docs/artifacts/ (12 untracked dirs')));
  assert.equal(summary.untrackedCounts.greyAreaDirs, 1);
  assert.deepEqual(summary.groupedUntracked.greyAreaDirs, ['.github/']);

  const formatted = formatGitCommitScopeSummary(summary);
  assert.match(formatted, /HOST_GIT_COMMIT_SCOPE/);
  assert.match(formatted, /Cookies\.devin\.copy/);
  assert.match(formatted, /local IDE\/agent tool dirs.*AUTO-EXCLUDE.*\.workbuddy-ai\//);
  assert.match(formatted, /bulk generated artifact dirs.*AUTO-EXCLUDE.*docs\/artifacts\/ \(12 untracked dirs/);
  assert.match(formatted, /never pad options or offer a quick button that commits sensitive files/);
  assert.ok(formatted.length <= 2400);
});

test('summarizeGitPorcelainStatus auto-excludes junk/secrets/tool-dirs/bulk-artifacts without forcing clarification when tracked edits are unambiguous', () => {
  const repairDirs = Array.from({ length: 10 }, (_, idx) => `?? docs/artifacts/repair-run-${idx + 1}/`);
  const porcelain = [
    '## main...origin/main [ahead 1]',
    ' M desktop/src/main.ts',
    ' M runtime/src/host/task-orchestrator.mjs',
    '?? Cookies.devin.copy',
    '?? debug-verifier.json',
    '?? diagnose-devin-evidence-6.json',
    '?? desktop/src-tauri/target-b199/',
    '?? runtime/.binding-test-FaKW2V/',
    '?? .workbuddy-ai/',
    ...repairDirs
  ].join('\n');

  const summary = summarizeGitPorcelainStatus(porcelain);
  assert.equal(summary.indexWorktreeSplit, false);
  assert.equal(summary.hasAutoExcluded, true);
  assert.equal(summary.hasCommittableCandidate, true);
  assert.equal(summary.needsClarification, false);
  assert.equal(summary.untrackedCounts.greyAreaDirs, 0);
  assert.equal(summary.untrackedCounts.localToolState, 1);
  assert.equal(summary.untrackedCounts.bulkArtifacts, 10);

  const formatted = formatGitCommitScopeSummary(summary);
  assert.match(formatted, /Do NOT call user\.clarify for auto-excluded entries/);
  assert.match(formatted, /never `git add -A` or `git add \.`/);
});

test('summarizeGitPorcelainStatus keeps small curated artifact dirs in greyAreaDirs and handles excluded-only workspaces safely', () => {
  const smallArtifactPorcelain = [
    '## main',
    ' M runtime/src/index.mjs',
    '?? docs/artifacts/release-audit-2026-12-02/'
  ].join('\n');
  const smallSummary = summarizeGitPorcelainStatus(smallArtifactPorcelain);
  assert.equal(smallSummary.untrackedCounts.greyAreaDirs, 1);
  assert.equal(smallSummary.untrackedCounts.bulkArtifacts, 0);
  assert.equal(smallSummary.needsClarification, true);

  const excludedOnlyPorcelain = [
    '## main',
    '?? Cookies.devin.copy',
    '?? debug-verifier.json',
    '?? .workbuddy-ai/'
  ].join('\n');
  const excludedOnly = summarizeGitPorcelainStatus(excludedOnlyPorcelain);
  assert.equal(excludedOnly.hasCommittableCandidate, false);
  assert.equal(excludedOnly.needsClarification, false);
  assert.match(formatGitCommitScopeSummary(excludedOnly), /no tracked edits or committable source\/docs changes exist/);
});

test('collectGitCommitScopeContext inspects a real git repository quickly without expanding build caches', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-git-scope-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    await writeFile(join(dir, 'app.mjs'), 'export const v = 1;\n');
    execFileSync('git', ['add', 'app.mjs'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });

    await writeFile(join(dir, 'app.mjs'), 'export const v = 2;\n');
    execFileSync('git', ['add', 'app.mjs'], { cwd: dir });
    await writeFile(join(dir, 'app.mjs'), 'export const v = 3;\n');
    await writeFile(join(dir, 'Cookies.devin.copy'), 'secret-cookie');
    await mkdir(join(dir, 'target-cache'), { recursive: true });
    await writeFile(join(dir, 'target-cache', 'big.bin'), 'cache');
    await mkdir(join(dir, '.workbuddy-ai'), { recursive: true });
    await writeFile(join(dir, '.workbuddy-ai', 'state.json'), '{}');

    const context = await collectGitCommitScopeContext(dir);
    assert.match(context, /stagedAndModified\(MM\)=1/);
    assert.match(context, /Index\/worktree split: YES/);
    assert.match(context, /Cookies\.devin\.copy/);
    assert.match(context, /target-cache\//);
    assert.match(context, /\.workbuddy-ai\//);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
