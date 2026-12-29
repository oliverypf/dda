import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import {
  collectGitCommitScopeContext,
  detectGitCommitScopeIntent,
  extractSessionWrittenPaths,
  formatGitCommitScopeSummary,
  gitPushEvidenceGap,
  inspectGitDeliveryShellCommand,
  isBuildProfileSigningOnlyDiff,
  isGitCommitOrPushRequest,
  isPureGitDeliveryRequest,
  requestsGitPush,
  summarizeGitPorcelainStatus
} from '../src/git-commit-scope.mjs';
import { settleStepVerification } from '../src/verdict-policy.mjs';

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
    assert.match(context, /trackedChanged=1/);
    assert.match(context, /stagedAndModified\(MM\)=1/);
    assert.match(context, /Index\/worktree split: YES/);
    assert.match(context, /Cookies\.devin\.copy/);
    assert.match(context, /target-cache\//);
    assert.match(context, /\.workbuddy-ai\//);

    const explicitAllContext = await collectGitCommitScopeContext(dir, {
      prompt: '把全部源码改动提交并推送'
    });
    assert.match(explicitAllContext, /Explicit user scope intent: ALL_SOURCE/);
    assert.match(explicitAllContext, /Do NOT call user\.clarify for the index\/worktree split/);

    const sessionContext = await collectGitCommitScopeContext(dir, {
      prompt: '提交并推送代码',
      sessionWrittenPaths: ['app.mjs']
    });
    assert.match(sessionContext, /Session-written changed paths \(1, all committable source edits belong to this session\): app\.mjs/);
    assert.match(sessionContext, /Do NOT call user\.clarify for the index\/worktree split/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('detectGitCommitScopeIntent distinguishes explicit all, staged-only, session-only, and generic prompts', () => {
  assert.equal(detectGitCommitScopeIntent('提交并推送代码'), null);
  assert.equal(detectGitCommitScopeIntent('Please commit and push my changes'), null);
  assert.equal(detectGitCommitScopeIntent('把全部源码改动提交并推送'), 'ALL_SOURCE');
  assert.equal(detectGitCommitScopeIntent('把暂存和未暂存一起提交并推送'), 'ALL_SOURCE');
  assert.equal(detectGitCommitScopeIntent('Commit and push all source changes'), 'ALL_SOURCE');
  assert.equal(detectGitCommitScopeIntent('仅提交已暂存的文件并推送'), 'STAGED_ONLY');
  assert.equal(detectGitCommitScopeIntent('把暂存区的代码提交'), 'STAGED_ONLY');
  assert.equal(detectGitCommitScopeIntent('Commit staged changes only'), 'STAGED_ONLY');
  assert.equal(detectGitCommitScopeIntent('把刚才改的代码提交并推送'), 'SESSION_ONLY');
  assert.equal(detectGitCommitScopeIntent('Commit what we just changed'), 'SESSION_ONLY');
  // Conflicting signals without clear union stay null so the host asks safely.
  assert.equal(detectGitCommitScopeIntent('仅提交已暂存，或者把全部改动提交'), null);
});

test('extractSessionWrittenPaths extracts safe relative paths from trajectory events and resumed writes', () => {
  const events = [
    { kind: 'TaskFileWritten', payload: { name: 'file.write', path: 'runtime\\src\\git-commit-scope.mjs' } },
    { kind: 'TaskFileWritten', payload: { payload: { name: 'file.patch', path: './desktop/src/main.ts' } } },
    { kind: 'TaskFileWritten', payload: { name: 'file.write', path: '../escape.txt' } },
    { kind: 'TaskFileWritten', payload: { name: 'shell.execute', path: 'ignored.txt' } }
  ];
  const resumedWrites = [
    { path: 'runtime/test/git-commit-scope.test.mjs' },
    { path: 'runtime/src/git-commit-scope.mjs' }
  ];
  assert.deepEqual(extractSessionWrittenPaths(events, resumedWrites), [
    'desktop/src/main.ts',
    'runtime/src/git-commit-scope.mjs',
    'runtime/test/git-commit-scope.test.mjs'
  ]);
});

test('explicit prompt intents and full session attribution bypass unnecessary index/worktree split clarification while preserving safety gates', () => {
  const splitPorcelain = [
    '## fix/scope...origin/fix/scope [ahead 1]',
    'M  runtime/src/a.mjs',
    'MM runtime/src/b.mjs',
    ' M runtime/src/c.mjs',
    '?? runtime/test/new.test.mjs',
    '?? Cookies.devin.copy',
    '?? .workbuddy-ai/'
  ].join('\n');

  // Generic prompt without session attribution still asks.
  const generic = summarizeGitPorcelainStatus(splitPorcelain, { prompt: '提交并推送代码' });
  assert.equal(generic.trackedChanged, 3);
  assert.equal(generic.effectiveScope, 'DEFAULT');
  assert.equal(generic.needsClarification, true);

  // Explicit ALL_SOURCE bypasses split clarification while keeping auto-exclude rules.
  const allSource = summarizeGitPorcelainStatus(splitPorcelain, { prompt: '把全部改动提交并推送' });
  assert.equal(allSource.explicitIntent, 'ALL_SOURCE');
  assert.equal(allSource.effectiveScope, 'ALL_SOURCE');
  assert.equal(allSource.needsClarification, false);
  const allFormatted = formatGitCommitScopeSummary(allSource);
  assert.match(allFormatted, /Do NOT call user\.clarify for the index\/worktree split/);
  assert.match(allFormatted, /Cookies\.devin\.copy/);

  // Explicit STAGED_ONLY bypasses split and even grey-area untracked dirs.
  const withGreyDir = `${splitPorcelain}\n?? .github/`;
  const stagedOnly = summarizeGitPorcelainStatus(withGreyDir, { prompt: '仅提交已暂存的改动并推送' });
  assert.equal(stagedOnly.effectiveScope, 'STAGED_ONLY');
  assert.equal(stagedOnly.needsClarification, false);
  assert.match(formatGitCommitScopeSummary(stagedOnly), /do NOT stage unstaged or untracked files/);

  // Explicit ALL_SOURCE still clarifies when grey-area dirs exist.
  const allWithGrey = summarizeGitPorcelainStatus(withGreyDir, { prompt: '把全部改动提交并推送' });
  assert.equal(allWithGrey.needsClarification, true);

  // Explicit STAGED_ONLY when index is empty asks instead of silently staging worktree edits.
  const unstagedOnlyPorcelain = ['## main', ' M runtime/src/a.mjs'].join('\n');
  const stagedEmpty = summarizeGitPorcelainStatus(unstagedOnlyPorcelain, { prompt: '仅提交已暂存的文件' });
  assert.equal(stagedEmpty.effectiveScope, 'STAGED_EMPTY');
  assert.equal(stagedEmpty.needsClarification, true);
  assert.match(formatGitCommitScopeSummary(stagedEmpty), /staged index is currently empty/);

  // Full session attribution bypasses index/worktree split even with a generic prompt.
  const fullSession = summarizeGitPorcelainStatus(splitPorcelain, {
    prompt: '提交并推送代码',
    sessionWrittenPaths: ['runtime/src/a.mjs', 'runtime/src/b.mjs', 'runtime/src/c.mjs', 'runtime/test/new.test.mjs']
  });
  assert.equal(fullSession.sessionAttribution.allCommittableInSession, true);
  assert.equal(fullSession.effectiveScope, 'SESSION_ALL');
  assert.equal(fullSession.needsClarification, false);

  // Partial session attribution keeps clarification for generic prompt (with session hint),
  // but proceeds directly when the user asks to commit what this session changed.
  const partialGeneric = summarizeGitPorcelainStatus(splitPorcelain, {
    prompt: '提交并推送代码',
    sessionWrittenPaths: ['runtime/src/c.mjs', 'runtime/test/new.test.mjs']
  });
  assert.equal(partialGeneric.sessionAttribution.allCommittableInSession, false);
  assert.equal(partialGeneric.sessionAttribution.outsideSessionCount, 2);
  assert.equal(partialGeneric.needsClarification, true);
  assert.match(formatGitCommitScopeSummary(partialGeneric), /Include committing only this session's 2 changed file\(s\)/);

  const partialSessionOnly = summarizeGitPorcelainStatus(splitPorcelain, {
    prompt: '把刚才改的提交并推送',
    sessionWrittenPaths: ['runtime/src/c.mjs', 'runtime/test/new.test.mjs']
  });
  assert.equal(partialSessionOnly.effectiveScope, 'SESSION_ONLY');
  assert.equal(partialSessionOnly.needsClarification, false);
  assert.match(formatGitCommitScopeSummary(partialSessionOnly), /stage only the session-written changed paths explicitly/);

  // Conflicts always force clarification regardless of explicit intent or session attribution.
  const conflictedPorcelain = ['## main', 'UU runtime/src/a.mjs'].join('\n');
  const conflicted = summarizeGitPorcelainStatus(conflictedPorcelain, {
    prompt: '全部提交并推送',
    sessionWrittenPaths: ['runtime/src/a.mjs']
  });
  assert.equal(conflicted.effectiveScope, 'CONFLICTED');
  assert.equal(conflicted.needsClarification, true);
});

test('isPureGitDeliveryRequest, requestsGitPush, inspectGitDeliveryShellCommand, and lock-file auto-exclusion work accurately', () => {
  assert.equal(isPureGitDeliveryRequest('提交并推送代码'), true);
  assert.equal(requestsGitPush('提交并推送代码'), true);
  assert.equal(isPureGitDeliveryRequest('把全部源码改动提交并推送'), true);
  assert.equal(isPureGitDeliveryRequest('仅提交已暂存的文件'), true);
  assert.equal(requestsGitPush('仅提交已暂存的文件'), false);
  assert.equal(requestsGitPush('只提交代码不要推送'), false);
  assert.equal(isPureGitDeliveryRequest('Please commit and push my changes'), true);
  assert.equal(requestsGitPush('Please commit and push my changes'), true);
  assert.equal(requestsGitPush('Commit staged changes without pushing'), false);

  // Composite / multi-commit / test / build tasks must NOT be treated as pure single-snapshot git delivery.
  assert.equal(isPureGitDeliveryRequest('修复登录超时并提交推送'), false);
  assert.equal(isPureGitDeliveryRequest('先跑单元测试，通过后提交并推送代码'), false);
  assert.equal(isPureGitDeliveryRequest('按模块拆成多个提交并推送'), false);
  assert.equal(isPureGitDeliveryRequest('Fix the failing test and commit and push'), false);
  assert.equal(isPureGitDeliveryRequest('Build the installer then commit and push'), false);

  // Git command inspection handles global flags and ignores dry-run / help / read-only subcommands.
  assert.equal(inspectGitDeliveryShellCommand('git', ['commit', '-m', 'feat: x']), 'commit');
  assert.equal(inspectGitDeliveryShellCommand('C:\\Program Files\\Git\\cmd\\git.exe', ['-C', 'repo', '--no-optional-locks', 'push', 'origin', 'main']), 'push');
  assert.equal(inspectGitDeliveryShellCommand('git', ['-c', 'core.autocrlf=false', 'commit', '--amend', '--no-edit']), 'commit');
  assert.equal(inspectGitDeliveryShellCommand('git', ['push', '--dry-run', 'origin', 'main']), null);
  assert.equal(inspectGitDeliveryShellCommand('git', ['commit', '-n', '-m', 'x']), null);
  assert.equal(inspectGitDeliveryShellCommand('git', ['status', '--short']), null);
  assert.equal(inspectGitDeliveryShellCommand('node', ['--test', 'test/a.test.mjs']), null);

  // Office/LibreOffice lock files are auto-excluded as buildOrTemp rather than sourceOrDocs.
  const lockPorcelain = [
    '## main',
    ' M runtime/src/index.mjs',
    '?? .~lock.workbuddy-behavior-security-insight-huawei.pptx#',
    '?? docs/.~lock.dda-architecture-briefing.pptx#'
  ].join('\n');
  const lockSummary = summarizeGitPorcelainStatus(lockPorcelain, { prompt: '提交并推送代码' });
  assert.equal(lockSummary.untrackedCounts.buildOrTemp, 2);
  assert.equal(lockSummary.untrackedCounts.sourceOrDocs, 0);
  const formatted = formatGitCommitScopeSummary(lockSummary);
  assert.match(formatted, /one commit\/push cycle and stop immediately/);
  assert.ok(formatted.length <= 2400);
});

const gitRunnerWorkspace = {
  granted: true,
  rootLabel: 'fixture',
  snapshotDigest: 'sha256:snapshot',
  entries: [],
  sections: []
};

async function runGitDeliveryFixture(t, { prompt, turns, commandResults = {} }) {
  const registry = new ToolRegistry({ allowSideEffects: true });
  registry.register({
    name: 'shell.execute',
    description: 'Run a shell command.',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } }
      },
      required: ['command']
    },
    handler: ({ command, args = [] }) => {
      const key = `${command} ${args.join(' ')}`.trim();
      const custom = commandResults[key];
      if (custom) return custom;
      return { ok: true, cwd: '.', exitCode: 0, stdout: `ok:${key}`, stderr: '' };
    }
  });
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  const seenToolCounts = [];
  const seenToolChoices = [];
  const events = [];
  let req = 0;
  await root.plugin(cordisPlugin(ctx => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture',
    async *stream({ messages, tools, toolChoice }) {
      seenToolCounts.push(tools.length);
      seenToolChoices.push(toolChoice);
      const turn = turns[req++];
      assert.ok(turn, `unexpected model turn #${req}`);
      const response = typeof turn === 'function' ? turn({ messages, tools, toolChoice, turnIndex: req }) : turn;
      if (typeof response === 'string') {
        yield { type: 'text-delta', text: response };
        yield { type: 'finish', reason: { kind: 'stop' } };
      } else {
        const [name, args] = response;
        yield { type: 'tool-call', id: `call-${req}`, name, arguments: JSON.stringify(args) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }
    }
  }), 'git-delivery-fixture'));
  await root.plugin(taskRunnerPlugin);
  const result = await root.taskRunner.run({
    prompt,
    originalGoal: prompt,
    workspace: gitRunnerWorkspace,
    taskClass: 'execution',
    onEvent: (event) => { events.push(event); }
  });
  return { result, seenToolCounts, seenToolChoices, events, requests: req };
}

test('taskRunner converges immediately after git push succeeds for pure commit-and-push requests', async (t) => {
  const { result, seenToolCounts, seenToolChoices, events, requests } = await runGitDeliveryFixture(t, {
    prompt: '提交并推送代码',
    turns: [
      ['shell.execute', { command: 'git', args: ['commit', '-m', 'feat: initial'] }],
      ({ tools, toolChoice }) => {
        // After commit, push is still required so tools must remain enabled.
        assert.ok(tools.length > 0);
        assert.equal(toolChoice, undefined);
        return ['shell.execute', { command: 'git', args: ['push', 'origin', 'main'] }];
      },
      ({ messages, tools, toolChoice }) => {
        // After push succeeds, host keeps tools intact (KV cache prefix) and disables calls via toolChoice='none'.
        assert.ok(tools.length > 0);
        assert.equal(toolChoice, 'none');
        const recentText = messages.slice(-2).flatMap((m) => m.content.map((p) => p.text ?? '')).join('\n');
        assert.match(recentText, /HOST_TASK_CONCLUSION: The requested git delivery command succeeded/);
        return '已提交并推送完成。';
      }
    ]
  });
  assert.equal(requests, 3);
  assert.deepEqual(seenToolCounts, [1, 1, 1]);
  assert.deepEqual(seenToolChoices, [undefined, undefined, 'none']);
  assert.equal(result.text, '已提交并推送完成。');
  assert.ok(events.some((e) => e.kind === 'harness.git_delivery_converged' && e.action === 'push' && e.round === 2));
});

test('taskRunner does not converge prematurely on failed push and converges on commit for commit-only prompts', async (t) => {
  const failedPushRun = await runGitDeliveryFixture(t, {
    prompt: '提交并推送代码',
    commandResults: {
      'git push origin main': { ok: false, cwd: '.', exitCode: 1, stdout: '', stderr: 'rejected non-fast-forward' }
    },
    turns: [
      ['shell.execute', { command: 'git', args: ['push', 'origin', 'main'] }],
      ({ tools, toolChoice }) => {
        // Failed push must keep tools enabled so the agent can inspect/handle it.
        assert.ok(tools.length > 0);
        assert.equal(toolChoice, undefined);
        return '推送被远端拒绝（non-fast-forward）。';
      }
    ]
  });
  assert.equal(failedPushRun.events.some((e) => e.kind === 'harness.git_delivery_converged'), false);

  const commitOnlyRun = await runGitDeliveryFixture(t, {
    prompt: '仅提交已暂存的文件',
    turns: [
      ['shell.execute', { command: 'git', args: ['commit', '-m', 'chore: staged only'] }],
      ({ tools, toolChoice }) => {
        assert.ok(tools.length > 0);
        assert.equal(toolChoice, 'none');
        return '已完成本地提交（未推送）。';
      }
    ]
  });
  assert.ok(commitOnlyRun.events.some((e) => e.kind === 'harness.git_delivery_converged' && e.action === 'commit' && e.round === 1));

  // Composite tasks (fix/test + commit/push) must keep tools available after a git push.
  const compositeRun = await runGitDeliveryFixture(t, {
    prompt: '修复 bug、跑测试，然后提交并推送代码',
    turns: [
      ['shell.execute', { command: 'git', args: ['push', 'origin', 'main'] }],
      ({ tools, toolChoice }) => {
        assert.ok(tools.length > 0);
        assert.equal(toolChoice, undefined);
        return '复合任务已完成。';
      }
    ]
  });
  assert.equal(compositeRun.events.some((e) => e.kind === 'harness.git_delivery_converged'), false);
});

test('taskRunner does not enforce a default 16-round cap on pure git delivery tasks', async (t) => {
  const priorEnv = process.env.DDA_MAX_TOOL_ROUNDS;
  delete process.env.DDA_MAX_TOOL_ROUNDS;
  t.after(() => {
    if (priorEnv !== undefined) process.env.DDA_MAX_TOOL_ROUNDS = priorEnv;
    else delete process.env.DDA_MAX_TOOL_ROUNDS;
  });
  const turns = [
    ...Array.from({ length: 18 }, () => ['shell.execute', { command: 'git', args: ['status', '--short'] }]),
    ({ tools }) => {
      assert.ok(tools.length > 0);
      return '完成全部检查并结束。';
    }
  ];
  const { result, events, requests } = await runGitDeliveryFixture(t, {
    prompt: '提交并推送代码',
    turns
  });
  assert.equal(requests, 19);
  assert.equal(result.toolRounds, 18);
  assert.equal(result.loopLimitConverged, undefined);
  assert.equal(events.some((e) => e.kind === 'harness.loop_limit_converged'), false);
});

test('summarizeGitPorcelainStatus auto-excludes media deliverables and bulk loose artifact files while highlighting untracked new code', () => {
  const porcelain = [
    '## fix/scope...origin/fix/scope',
    ' M runtime/src/git-commit-scope.mjs',
    '?? dda-short-drama-final.mp4',
    '?? dda-short-drama-final.srt',
    '?? deck.pptx',
    '?? docs/artifacts/run-1.html',
    '?? docs/artifacts/run-2.html',
    '?? docs/artifacts/run-3.html',
    '?? docs/artifacts/run-4.html',
    '?? docs/artifacts/run-5.html',
    '?? runtime/src/new-feature.mjs'
  ].join('\n');

  const summary = summarizeGitPorcelainStatus(porcelain, { prompt: '提交并推送代码' });
  assert.equal(summary.untrackedCounts.generatedMedia, 3);
  assert.equal(summary.untrackedCounts.bulkArtifacts, 5);
  assert.equal(summary.untrackedCounts.greyAreaDirs, 0);
  assert.equal(summary.untrackedCounts.sourceOrDocs, 1);
  assert.equal(summary.untrackedCounts.sourceCode, 1);
  assert.deepEqual(summary.untrackedCodePaths, ['runtime/src/new-feature.mjs']);
  assert.equal(summary.needsClarification, false);

  const formatted = formatGitCommitScopeSummary(summary);
  assert.match(formatted, /Untracked media\/binary deliverables \(3, AUTO-EXCLUDE by default\)/);
  assert.match(formatted, /Untracked bulk generated artifact dirs \(5, AUTO-EXCLUDE by default\)/);
  assert.match(formatted, /Untracked new code\/config files \(1, do not silently drop with `git add -u` if intended\): runtime\/src\/new-feature\.mjs/);
  assert.match(formatted, /skip redundant `git diff --cached --stat` after staging/);
});

test('gitPushEvidenceGap and settleStepVerification reject false-positive success when requested git push fails', () => {
  const failedPushActions = [
    { name: 'shell.execute', command: 'git', args: ['commit', '-m', 'feat: x'], state: 'SUCCEEDED' },
    { name: 'shell.execute', command: 'git', args: ['push', 'origin', 'main'], state: 'FAILED' },
    { name: 'shell.execute', command: 'git', args: ['-c', 'http.version=HTTP/1.1', 'push', 'origin', 'main'], state: 'FAILED' }
  ];
  const gap = gitPushEvidenceGap('提交并推送代码', failedPushActions);
  assert.deepEqual(gap, {
    status: 'FAIL',
    reasonCode: 'GIT_PUSH_FAILED',
    message: 'Requested git push failed and no subsequent git push succeeded.'
  });

  const settled = settleStepVerification({
    verification: { status: 'PASS', failureCodes: [], checks: [] },
    gitPushGap: gap,
    semanticStatus: 'FAIL',
    behaviorReason: gap.reasonCode,
    behaviorDecision: { decision: 'FAIL', source: 'rule', reasonCode: gap.reasonCode },
    behaviorEvidenceRefs: []
  });
  assert.equal(settled.status, 'FAIL');
  assert.equal(settled.stopRecovery, true);
  assert.deepEqual(settled.failureCodes, ['GIT_PUSH_FAILED']);
  assert.equal(settled.nextAction, 'RETRY_GIT_PUSH');

  // Subsequent successful push clears the gap.
  assert.equal(gitPushEvidenceGap('提交并推送代码', [
    ...failedPushActions,
    { name: 'shell.execute', command: 'git', args: ['push', 'origin', 'main'], state: 'SUCCEEDED' }
  ]), undefined);

  // Dry-run push does not satisfy real push requirement.
  const dryRunGap = gitPushEvidenceGap('提交并推送代码', [
    { name: 'shell.execute', command: 'git', args: ['push', '--dry-run', 'origin', 'main'], state: 'SUCCEEDED' }
  ]);
  assert.equal(dryRunGap?.reasonCode, 'GIT_PUSH_UNVERIFIED');
  assert.equal(dryRunGap?.status, 'UNCERTAIN');

  // Commit-only or negated push prompts do not require push.
  assert.equal(gitPushEvidenceGap('只提交代码不要推送', [
    { name: 'shell.execute', command: 'git', args: ['commit', '-m', 'feat: x'], state: 'SUCCEEDED' }
  ]), undefined);
  assert.equal(gitPushEvidenceGap('如何推送代码？', []), undefined);

  // Credential failures map to GIT_PUSH_AUTH_REQUIRED and sync_repo(mode="push") counts as valid delivery evidence.
  const authGap = gitPushEvidenceGap('提交并推送代码', [
    {
      name: 'shell.execute',
      command: 'git',
      args: ['push', 'origin', 'feat/x'],
      state: 'FAILED',
      stderr: "fatal: could not read Username for 'https://github.com': No such device or address"
    }
  ]);
  assert.equal(authGap?.reasonCode, 'GIT_PUSH_AUTH_REQUIRED');
  assert.equal(authGap?.status, 'FAIL');
  assert.equal(gitPushEvidenceGap('提交并推送代码', [
    { name: 'sync_repo', mode: 'push', state: 'SUCCEEDED' }
  ]), undefined);
});

test('summarizeGitPorcelainStatus decodes UTF-8 octal paths, auto-excludes preview/companion HTML deliverables, and preserves full diffStat', () => {
  const porcelain = [
    '## fix/scope...origin/fix/scope',
    ...Array.from({ length: 33 }, (_, idx) => ` M runtime/src/mod-${String(idx + 1).padStart(2, '0')}.mjs`),
    '?? "\\347\\272\\242\\350\\211\\262\\345\\276\\201\\346\\226\\207\\350\\214\\203\\346\\226\\207-\\347\\272\\270\\344\\270\\212\\344\\270\\234\\346\\261\\237.md"',
    '?? docs/dda-harness-intro-preview.html',
    '?? docs/dda-harness-intro.pptx',
    '?? dda-short-drama-v3.mp4',
    '?? dda-short-drama-v3.html',
    '?? docs/dda-architecture-briefing-huawei.pptx',
    '?? docs/dda-architecture-briefing-huawei.html',
    '?? runtime/test/new-unit.test.mjs'
  ].join('\n');

  const summary = summarizeGitPorcelainStatus(porcelain, { prompt: '提交并推送代码' });
  // Preview HTML and companion HTML matching .pptx/.mp4 stems are auto-excluded as generatedMedia.
  assert.equal(summary.untrackedCounts.generatedMedia, 6);
  assert.equal(summary.untrackedCounts.sourceOrDocs, 2);
  assert.equal(summary.untrackedCounts.sourceCode, 1);
  assert.deepEqual(summary.groupedUntracked.sourceOrDocs, [
    'runtime/test/new-unit.test.mjs',
    '红色征文范文-纸上东江.md'
  ]);
  assert.equal(summary.groupedUntracked.sourceOrDocs.some((p) => p.includes('/347/')), false);

  // Even with 33 modified files in diffStat, formatGitCommitScopeSummary preserves all 33 entries and recentCommits.
  summary.diffStat = [
    ...Array.from({ length: 33 }, (_, idx) => ` runtime/src/mod-${String(idx + 1).padStart(2, '0')}.mjs | 10 +++`),
    ' 33 files changed, 330 insertions(+)'
  ].join('\n');
  summary.recentCommits = ['6e2ef67 feat: example commit'];
  const formatted = formatGitCommitScopeSummary(summary);
  assert.match(formatted, /runtime\/src\/mod-33\.mjs/);
  assert.match(formatted, /33 files changed, 330 insertions\(\+\)/);
  assert.match(formatted, /Recent commits \(style reference\): 6e2ef67/);
  assert.match(formatted, /红色征文范文-纸上东江\.md/);
});

test('isBuildProfileSigningOnlyDiff and collectGitCommitScopeContext auto-exclude local signingConfigs-only build-profile.json5 diffs', async () => {
  const headProfile = JSON.stringify({
    app: {
      signingConfigs: [],
      products: [{ name: 'default', targetSdkVersion: '6.1.1(24)' }]
    },
    modules: [{ name: 'entry', srcPath: './entry' }]
  }, null, 2) + '\n';
  const signedProfile = JSON.stringify({
    app: {
      signingConfigs: [{
        name: 'default',
        material: {
          certpath: '/storage/Users/currentUser/.ohos/auto_debug.cer',
          storePassword: 'ENC_PASSWORD'
        }
      }],
      products: [{ name: 'default', targetSdkVersion: '6.1.1(24)' }]
    },
    modules: [{ name: 'entry', srcPath: './entry' }]
  }, null, 2) + '\n';
  const reformattedJson5Signed = `{
    // DevEco generated comment
    app: {
      signingConfigs: [{ name: 'default', material: { storePassword: 'ENC_PASSWORD' } }],
      products: [{ name: 'default', targetSdkVersion: '6.1.1(24)', }],
    },
    modules: [{ name: 'entry', srcPath: './entry' }],
  }`;
  const moduleChangedSigned = JSON.stringify({
    app: {
      signingConfigs: [{ name: 'default', material: { storePassword: 'ENC_PASSWORD' } }],
      products: [{ name: 'default', targetSdkVersion: '6.1.1(24)' }]
    },
    modules: [{ name: 'entry', srcPath: './entry' }, { name: 'extra', srcPath: './extra' }]
  }, null, 2) + '\n';

  assert.equal(isBuildProfileSigningOnlyDiff(headProfile, signedProfile), true);
  assert.equal(isBuildProfileSigningOnlyDiff(headProfile, reformattedJson5Signed), true);
  assert.equal(isBuildProfileSigningOnlyDiff(headProfile, moduleChangedSigned), false);
  assert.equal(isBuildProfileSigningOnlyDiff(headProfile, headProfile), false);

  const dir = await mkdtemp(join(tmpdir(), 'dda-signing-scope-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    await mkdir(join(dir, 'entry/src'), { recursive: true });
    await writeFile(join(dir, 'build-profile.json5'), headProfile);
    await writeFile(join(dir, 'entry/src/Index.ets'), 'export const v = 1;\n');
    execFileSync('git', ['add', 'build-profile.json5', 'entry/src/Index.ets'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });

    // Stage Index.ets while leaving signingConfigs-only build-profile.json5 modified in worktree.
    await writeFile(join(dir, 'entry/src/Index.ets'), 'export const v = 2;\n');
    execFileSync('git', ['add', 'entry/src/Index.ets'], { cwd: dir });
    await writeFile(join(dir, 'build-profile.json5'), signedProfile);

    const ctx = await collectGitCommitScopeContext(dir, {
      prompt: '提交并推送代码',
      sessionWrittenPaths: ['entry/src/Index.ets']
    });
    assert.match(ctx, /trackedChanged=1/);
    assert.match(ctx, /Index\/worktree split: NO/);
    assert.match(ctx, /all committable source edits belong to this session/);
    assert.match(ctx, /Local DevEco signing config modified \(1, AUTO-EXCLUDE/);
    assert.match(ctx, /do NOT stage, commit, checkout\/revert, or call user\.clarify/);
    assert.doesNotMatch(ctx, /build-profile\.json5\s+\|/);

    // If build-profile.json5 ALSO changes modules, it must NOT be auto-excluded.
    await writeFile(join(dir, 'build-profile.json5'), moduleChangedSigned);
    const realChangeCtx = await collectGitCommitScopeContext(dir, {
      prompt: '提交并推送代码',
      sessionWrittenPaths: ['entry/src/Index.ets']
    });
    assert.match(realChangeCtx, /trackedChanged=2/);
    assert.match(realChangeCtx, /Index\/worktree split: YES/);
    assert.doesNotMatch(realChangeCtx, /Local DevEco signing config modified/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('negated git safety guardrails do not trigger git_delivery or GIT_PUSH_UNVERIFIED', () => {
  const negatedBuildPrompts = [
    '在 C:\\Users\\User\\hmCodex-local 执行一次完整 exe 编译流程：1) 扫描工作区识别项目类型与入口。2) 确认依赖是否齐全。3) 执行构建。4) 回报结果。禁止进行 git push、删除文件、或改动生产配置等不可逆操作。',
    '编译打包，禁止删除文件、git push 或改动生产配置',
    '修复 bug，不要进行 git commit 和 git push',
    '严禁 git push',
    '不要 git push',
    'Build the project; do not commit or push',
    'Run build without git push',
    'Prohibit git commit and git push'
  ];
  for (const prompt of negatedBuildPrompts) {
    assert.equal(isGitCommitOrPushRequest(prompt), false, `expected false for isGitCommitOrPushRequest: ${prompt}`);
    assert.equal(requestsGitPush(prompt), false, `expected false for requestsGitPush: ${prompt}`);
    assert.equal(gitPushEvidenceGap(prompt, []), undefined, `expected no gitPushEvidenceGap: ${prompt}`);
  }

  for (const commitOnly of [
    '提交代码，禁止进行 git push',
    'Please commit my changes, do not git push'
  ]) {
    assert.equal(isGitCommitOrPushRequest(commitOnly), true, `expected true for commit-only: ${commitOnly}`);
    assert.equal(requestsGitPush(commitOnly), false, `expected false for push in commit-only: ${commitOnly}`);
    assert.equal(gitPushEvidenceGap(commitOnly, [
      { name: 'shell.execute', command: 'git', args: ['commit', '-m', 'feat: x'], state: 'SUCCEEDED' }
    ]), undefined, `expected no push gap for commit-only: ${commitOnly}`);
  }

  for (const affirmativePush of [
    '禁止删除文件，完成后提交并推送代码',
    '提交并推送代码，不要强推',
    'Commit and push my changes, do not force push'
  ]) {
    assert.equal(isGitCommitOrPushRequest(affirmativePush), true, `expected true for affirmative: ${affirmativePush}`);
    assert.equal(requestsGitPush(affirmativePush), true, `expected true for requestsGitPush: ${affirmativePush}`);
    assert.equal(gitPushEvidenceGap(affirmativePush, [])?.reasonCode, 'GIT_PUSH_UNVERIFIED', `expected GIT_PUSH_UNVERIFIED for affirmative: ${affirmativePush}`);
  }
});
