import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createGitObserver } from '../src/git-observer.mjs';
import { compareGitObservations, createExecutionScopeSnapshot, sha256Digest } from '../src/execution-scope-snapshot.mjs';
import { createConcurrentGitLedger } from '../src/concurrent-git-ledger.mjs';

const runGit = (cwd, args) => new Promise((resolve, reject) => {
  const child = spawn(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', (code) => {
    if (code !== 0) reject(new Error(`git failed: ${args.join(' ')}: ${stderr}`));
    else resolve(stdout);
  });
});

const initRepository = async () => {
  const root = await mkdtemp(join(tmpdir(), 'hmcodex-concurrent-git-'));
  await runGit(root, ['init', '-q']);
  await runGit(root, ['config', 'user.email', 'audit@example.invalid']);
  await runGit(root, ['config', 'user.name', 'Audit Fixture']);
  await writeFile(join(root, 'README.md'), '# fixture\n', 'utf8');
  await writeFile(join(root, 'app.txt'), 'v1\n', 'utf8');
  await runGit(root, ['add', 'README.md', 'app.txt']);
  await runGit(root, ['commit', '-qm', 'initial']);
  return root;
};

test('concurrent authorized WORKSPACE_GIT git add + git commit in another run is attributed across persisted ledgers', async () => {
  const root = await initRepository();
  const storeDir = await mkdtemp(join(tmpdir(), 'hmcodex-ledger-'));
  const ledgerPath = join(storeDir, 'git-audit.json.concurrent-git.json');
  try {
    const observer = createGitObserver({ workspaceRoot: root });
    // Separate ledger instances simulate two independent OS task processes.
    const buildLedger = createConcurrentGitLedger({ storagePath: ledgerPath });
    const gitLedger = createConcurrentGitLedger({ storagePath: ledgerPath });

    // 1. Build run starts (`WORKSPACE` scope, not `WORKSPACE_GIT`).
    const buildStartMs = Date.now();
    const buildBefore = await observer.snapshot({ reason: 'ACTION_STARTED', now: buildStartMs });
    await writeFile(join(root, 'README.md'), '# edited before build\n', 'utf8');

    // 2. Concurrent commit run stages files (`git add`).
    const addStartMs = Date.now();
    const addBefore = await observer.snapshot({ reason: 'ACTION_STARTED', now: addStartMs });
    await gitLedger.recordStarted({
      leaseId: 'lease-git-add',
      runId: 'run-commit-push',
      operationId: 'op-add',
      beforeObservation: addBefore,
      startedAtMs: addStartMs
    });
    await runGit(root, ['add', 'README.md']);
    const addAfter = await observer.snapshot({ reason: 'ACTION_COMPLETED', now: Date.now() });
    await gitLedger.recordCompleted({
      leaseId: 'lease-git-add',
      runId: 'run-commit-push',
      operationId: 'op-add',
      beforeObservation: addBefore,
      afterObservation: addAfter,
      startedAtMs: addStartMs,
      completedAtMs: Date.now()
    });

    // 3. Build run finishes right after `git add` (exact reproduction of build vs commit-push race).
    const buildAfterAdd = await observer.snapshot({ reason: 'ACTION_COMPLETED', now: Date.now() });
    const buildScope = createExecutionScopeSnapshot({ runId: 'run-build-exe', allowedPathScope: 'WORKSPACE' });

    // Without concurrent attribution, `git add` triggers SCOPE_VIOLATION.
    const unattributed = compareGitObservations(buildBefore, buildAfterAdd, buildScope);
    assert.equal(unattributed.ok, false);
    assert.equal(unattributed.metadataChanged, true);

    // With persisted concurrent ledger lookup, exact indexDigest match is attributed cleanly.
    const windowEndAfterAdd = Date.now();
    const attributedAfterAdd = await buildLedger.resolveAttribution({
      repositoryRootDigest: buildBefore.repositoryRootDigest,
      excludeRunId: 'run-build-exe',
      windowStartMs: buildStartMs,
      windowEndMs: windowEndAfterAdd,
      evaluate: (concurrentGitMutations) => compareGitObservations(buildBefore, buildAfterAdd, buildScope, {
        concurrentGitMutations,
        windowStartMs: buildStartMs,
        windowEndMs: windowEndAfterAdd
      })
    });
    assert.equal(attributedAfterAdd.ok, true);
    assert.equal(attributedAfterAdd.concurrentGitMutationAttributed, true);
    assert.deepEqual(attributedAfterAdd.attributedLeaseIds, ['lease-git-add']);

    // 4. Concurrent commit run now commits (`HEAD` advances and staged index clears).
    const commitStartMs = Date.now();
    const commitBefore = await observer.snapshot({ reason: 'ACTION_STARTED', now: commitStartMs });
    await gitLedger.recordStarted({
      leaseId: 'lease-git-commit',
      runId: 'run-commit-push',
      operationId: 'op-commit',
      beforeObservation: commitBefore,
      startedAtMs: commitStartMs
    });
    await runGit(root, ['commit', '-qm', 'concurrent commit']);
    const commitAfter = await observer.snapshot({ reason: 'ACTION_COMPLETED', now: Date.now() });
    await gitLedger.recordCompleted({
      leaseId: 'lease-git-commit',
      runId: 'run-commit-push',
      operationId: 'op-commit',
      beforeObservation: commitBefore,
      afterObservation: commitAfter,
      startedAtMs: commitStartMs,
      completedAtMs: Date.now()
    });

    const buildAfterCommit = await observer.snapshot({ reason: 'ACTION_COMPLETED', now: Date.now() });
    const windowEndAfterCommit = Date.now();
    const attributedAfterCommit = await buildLedger.resolveAttribution({
      repositoryRootDigest: buildBefore.repositoryRootDigest,
      excludeRunId: 'run-build-exe',
      windowStartMs: buildStartMs,
      windowEndMs: windowEndAfterCommit,
      evaluate: (concurrentGitMutations) => compareGitObservations(buildBefore, buildAfterCommit, buildScope, {
        concurrentGitMutations,
        windowStartMs: buildStartMs,
        windowEndMs: windowEndAfterCommit
      })
    });
    assert.equal(attributedAfterCommit.ok, true);
    assert.equal(attributedAfterCommit.concurrentGitMutationAttributed, true);
    assert.deepEqual(attributedAfterCommit.attributedLeaseIds, ['lease-git-commit']);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(storeDir, { recursive: true, force: true });
  }
});

test('concurrent branch switch changes .git/HEAD metadataDigest safely, while .git/config and .git/hooks tampering still fail closed', async () => {
  const root = await initRepository();
  try {
    const observer = createGitObserver({ workspaceRoot: root });
    const ledger = createConcurrentGitLedger();
    const buildScope = createExecutionScopeSnapshot({ runId: 'run-build', allowedPathScope: 'WORKSPACE' });

    const t0 = Date.now();
    const buildBefore = await observer.snapshot({ reason: 'ACTION_STARTED', now: t0 });

    // Concurrent `git checkout -b` changes .git/HEAD (metadataDigest), NOT config/hooks (securityMetadataDigest).
    const checkoutStart = Date.now();
    const checkoutBefore = await observer.snapshot({ reason: 'ACTION_STARTED', now: checkoutStart });
    await runGit(root, ['checkout', '-qb', 'feature/concurrent-test']);
    const checkoutAfter = await observer.snapshot({ reason: 'ACTION_COMPLETED', now: Date.now() });
    assert.notEqual(checkoutBefore.metadataDigest, checkoutAfter.metadataDigest);
    assert.equal(checkoutBefore.securityMetadataDigest, checkoutAfter.securityMetadataDigest);
    await ledger.recordCompleted({
      leaseId: 'lease-checkout',
      runId: 'run-git',
      beforeObservation: checkoutBefore,
      afterObservation: checkoutAfter,
      startedAtMs: checkoutStart,
      completedAtMs: Date.now()
    });

    const buildAfterCheckout = await observer.snapshot({ reason: 'ACTION_COMPLETED', now: Date.now() });
    const endCheckout = Date.now();
    const checkoutResult = await ledger.resolveAttribution({
      repositoryRootDigest: buildBefore.repositoryRootDigest,
      excludeRunId: 'run-build',
      windowStartMs: t0,
      windowEndMs: endCheckout,
      evaluate: (concurrentGitMutations) => compareGitObservations(buildBefore, buildAfterCheckout, buildScope, {
        concurrentGitMutations,
        windowStartMs: t0,
        windowEndMs: endCheckout
      })
    });
    assert.equal(checkoutResult.ok, true);
    assert.equal(checkoutResult.concurrentGitMutationAttributed, true);

    // Now tamper with `.git/config`: MUST fail closed even with the concurrent lease recorded.
    await runGit(root, ['config', 'core.autocrlf', 'false']);
    const buildAfterConfigTamper = await observer.snapshot({ reason: 'ACTION_COMPLETED', now: Date.now() });
    assert.notEqual(buildBefore.securityMetadataDigest, buildAfterConfigTamper.securityMetadataDigest);
    const endConfig = Date.now();
    const configTamperResult = await ledger.resolveAttribution({
      repositoryRootDigest: buildBefore.repositoryRootDigest,
      excludeRunId: 'run-build',
      windowStartMs: t0,
      windowEndMs: endConfig,
      evaluate: (concurrentGitMutations) => compareGitObservations(buildBefore, buildAfterConfigTamper, buildScope, {
        concurrentGitMutations,
        windowStartMs: t0,
        windowEndMs: endConfig
      })
    });
    assert.equal(configTamperResult.ok, false);
    assert.equal(configTamperResult.securityMetadataChanged, true);
    assert.equal(configTamperResult.concurrentGitMutationAttributed, false);

    // Tamper with `.git/hooks/pre-commit` from a clean baseline: MUST fail closed.
    const hookBaseline = await observer.snapshot({ reason: 'ACTION_STARTED', now: Date.now() });
    await writeFile(join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 0\n', 'utf8');
    const hookAfter = await observer.snapshot({ reason: 'ACTION_COMPLETED', now: Date.now() });
    assert.notEqual(hookBaseline.securityMetadataDigest, hookAfter.securityMetadataDigest);
    const hookResult = compareGitObservations(hookBaseline, hookAfter, buildScope, {
      concurrentGitMutations: [{
        leaseId: 'lease-forged',
        runId: 'run-other',
        repositoryRootDigest: hookBaseline.repositoryRootDigest,
        allowedPathScope: 'WORKSPACE_GIT',
        status: 'COMPLETED',
        startedAtMs: hookBaseline.observedAtMs,
        completedAtMs: hookAfter.observedAtMs,
        beforeMetadataDigest: hookBaseline.metadataDigest,
        afterMetadataDigest: hookAfter.metadataDigest,
        securityMetadataChanged: false,
        criticalGitDrift: false
      }]
    });
    assert.equal(hookResult.ok, false);
    assert.equal(hookResult.securityMetadataChanged, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('attribution rejects unattributed extra mutations, same-run self-attribution, no-op git leases, symlink drift, and out-of-window entries', () => {
  const repoDigest = sha256Digest('repo-main');
  const headA = sha256Digest('head-a');
  const idxA = sha256Digest('idx-a');
  const idxB = sha256Digest('idx-b');
  const idxEvil = sha256Digest('idx-evil');
  const metaA = sha256Digest('meta-a');
  const secA = sha256Digest('sec-a');

  const before = {
    available: true,
    repositoryRootDigest: repoDigest,
    headDigest: headA,
    indexDigest: idxA,
    metadataDigest: metaA,
    securityMetadataDigest: secA,
    metadataLinkDetected: false,
    observedAtMs: 1000,
    status: { pathDigests: [] }
  };
  const afterLegit = { ...before, indexDigest: idxB, observedAtMs: 2000 };
  const afterSneaky = { ...before, indexDigest: idxEvil, observedAtMs: 2000 };
  const buildScope = createExecutionScopeSnapshot({ runId: 'run-build', allowedPathScope: 'WORKSPACE' });

  const validConcurrentEntry = {
    leaseId: 'lease-other-git',
    runId: 'run-other',
    repositoryRootDigest: repoDigest,
    allowedPathScope: 'WORKSPACE_GIT',
    status: 'COMPLETED',
    startedAtMs: 1200,
    completedAtMs: 1500,
    beforeHeadDigest: headA,
    afterHeadDigest: headA,
    beforeIndexDigest: idxA,
    afterIndexDigest: idxB,
    beforeMetadataDigest: metaA,
    afterMetadataDigest: metaA,
    securityMetadataChanged: false,
    criticalGitDrift: false
  };

  // Baseline valid attribution succeeds.
  assert.equal(compareGitObservations(before, afterLegit, buildScope, { concurrentGitMutations: [validConcurrentEntry] }).ok, true);

  // Sneaky extra `git add` by build task produces a different indexDigest -> blocked.
  assert.equal(compareGitObservations(before, afterSneaky, buildScope, { concurrentGitMutations: [validConcurrentEntry] }).ok, false);

  // Same-run self-attribution -> blocked.
  assert.equal(compareGitObservations(before, afterLegit, buildScope, {
    concurrentGitMutations: [{ ...validConcurrentEntry, runId: 'run-build' }]
  }).ok, false);

  // No-op concurrent git entry (`beforeIndexDigest === afterIndexDigest`) cannot excuse mutation -> blocked.
  assert.equal(compareGitObservations(before, afterSneaky, buildScope, {
    concurrentGitMutations: [{ ...validConcurrentEntry, beforeIndexDigest: idxEvil, afterIndexDigest: idxEvil }]
  }).ok, false);

  // Symlink attack (`metadataLinkDetected`) -> blocked even if indexDigest matches.
  assert.equal(compareGitObservations(before, { ...afterLegit, metadataLinkDetected: true }, buildScope, {
    concurrentGitMutations: [validConcurrentEntry]
  }).ok, false);

  // Out-of-window entry (completed before build started) -> blocked.
  assert.equal(compareGitObservations(before, afterLegit, buildScope, {
    concurrentGitMutations: [{ ...validConcurrentEntry, startedAtMs: 500, completedAtMs: 900 }]
  }).ok, false);

  // Missing runId on scope -> fail closed.
  const anonymousScope = createExecutionScopeSnapshot({ allowedPathScope: 'WORKSPACE' });
  assert.equal(compareGitObservations(before, afterLegit, anonymousScope, {
    concurrentGitMutations: [validConcurrentEntry]
  }).ok, false);
});

test('resolveAttribution waits briefly for an in-flight ACTIVE concurrent WORKSPACE_GIT lease and fails closed if it fails', async () => {
  const storeDir = await mkdtemp(join(tmpdir(), 'hmcodex-ledger-wait-'));
  const ledgerPath = join(storeDir, 'concurrent-git.json');
  try {
    const repoDigest = sha256Digest('repo-race');
    const headA = sha256Digest('head-a');
    const headB = sha256Digest('head-b');
    const idxA = sha256Digest('idx-a');
    const metaA = sha256Digest('meta-a');
    const secA = sha256Digest('sec-a');

    const now = Date.now();
    const before = {
      available: true,
      repositoryRootDigest: repoDigest,
      headDigest: headA,
      indexDigest: idxA,
      metadataDigest: metaA,
      securityMetadataDigest: secA,
      metadataLinkDetected: false,
      observedAtMs: now - 500,
      status: { pathDigests: [] }
    };
    const after = { ...before, headDigest: headB, observedAtMs: now };
    const buildScope = createExecutionScopeSnapshot({ runId: 'run-build', allowedPathScope: 'WORKSPACE' });

    const gitLedger = createConcurrentGitLedger({ storagePath: ledgerPath });
    const buildLedger = createConcurrentGitLedger({ storagePath: ledgerPath });

    // Start an in-flight concurrent git commit lease.
    await gitLedger.recordStarted({
      leaseId: 'lease-inflight-commit',
      runId: 'run-git',
      beforeObservation: before,
      startedAtMs: now - 100
    });

    // Complete it 80ms later (simulating git commit finishing its post-snapshot slightly after build finished).
    setTimeout(() => {
      void gitLedger.recordCompleted({
        leaseId: 'lease-inflight-commit',
        runId: 'run-git',
        beforeObservation: before,
        afterObservation: after,
        startedAtMs: now - 100,
        completedAtMs: Date.now()
      });
    }, 80);

    const resolved = await buildLedger.resolveAttribution({
      repositoryRootDigest: repoDigest,
      excludeRunId: 'run-build',
      windowStartMs: now - 500,
      windowEndMs: now + 50,
      waitMs: 1500,
      pollIntervalMs: 25,
      evaluate: (concurrentGitMutations) => compareGitObservations(before, after, buildScope, {
        concurrentGitMutations,
        windowStartMs: now - 500,
        windowEndMs: now + 50
      })
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.concurrentGitMutationAttributed, true);
    assert.deepEqual(resolved.attributedLeaseIds, ['lease-inflight-commit']);

    // If an in-flight lease transitions to FAILED, waiter stops and fails closed.
    const headC = sha256Digest('head-c');
    const afterFailed = { ...before, headDigest: headC, observedAtMs: Date.now() };
    await gitLedger.recordStarted({
      leaseId: 'lease-failed-commit',
      runId: 'run-git',
      beforeObservation: before,
      startedAtMs: Date.now() - 50
    });
    setTimeout(() => {
      void gitLedger.recordFailed({
        leaseId: 'lease-failed-commit',
        runId: 'run-git',
        beforeObservation: before,
        completedAtMs: Date.now()
      });
    }, 50);

    const failedResult = await buildLedger.resolveAttribution({
      repositoryRootDigest: repoDigest,
      excludeRunId: 'run-build',
      windowStartMs: now - 500,
      windowEndMs: Date.now() + 50,
      waitMs: 1500,
      pollIntervalMs: 25,
      evaluate: (concurrentGitMutations) => compareGitObservations(before, afterFailed, buildScope, {
        concurrentGitMutations,
        windowStartMs: now - 500,
        windowEndMs: Date.now() + 50
      })
    });
    assert.equal(failedResult.ok, false);
    assert.equal(failedResult.concurrentGitMutationAttributed, false);
  } finally {
    await rm(storeDir, { recursive: true, force: true });
  }
});
