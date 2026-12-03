import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { createAgentDecisionTrace } from '../src/decision-trace.mjs';
import { createTaskRunCoordinator } from '../src/task-run-coordinator.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { RestrictedNetworkAdapter } from '../src/restricted-network-adapter.mjs';
import { CAPABILITIES, EXECUTION_MODES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { logsDir } from '../src/logger.mjs';
import { Context } from '@deepseek-ai/cordis';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { createReadonlyToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { createThreadStore } from '../src/thread-store.mjs';
import { reconcileInterruptedThreads } from '../src/thread-reconciliation.mjs';
import { readonlyFastPathDecision } from '../src/decision/readonly-fast-path.mjs';

const makeTempDir = async (t, prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test('SQLite harness event store enables WAL mode and handles concurrent writers without database-is-locked', async (t) => {
  const dir = await makeTempDir(t, 'hmcodex-wal-');
  const dbPath = join(dir, 'hmcodex.db');
  const storeA = createHarnessEventStore({ storagePath: dbPath });
  const storeB = createHarnessEventStore({ storagePath: dbPath });
  await Promise.all([storeA.load(), storeB.load()]);

  const probe = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const mode = String(probe.prepare('PRAGMA journal_mode').get()?.journal_mode ?? '').toLowerCase();
    assert.equal(mode, 'wal');
  } finally {
    probe.close();
  }

  // Interleave concurrent appends across two separate store instances (including validate: true path).
  const writes = [];
  for (let i = 0; i < 12; i += 1) {
    writes.push(storeA.append({
      runId: 'run-concurrent-a',
      kind: 'TaskHeartbeat',
      payload: { idx: i, side: 'a' },
      validate: i % 3 === 0
    }));
    writes.push(storeB.append({
      runId: 'run-concurrent-b',
      kind: 'TaskHeartbeat',
      payload: { idx: i, side: 'b' },
      validate: i % 3 === 0
    }));
  }
  const results = await Promise.all(writes);
  assert.equal(results.length, 24);
  assert.equal((await storeA.list({ runId: 'run-concurrent-a' })).length, 12);
  assert.equal((await storeB.list({ runId: 'run-concurrent-b' })).length, 12);
});

test('AgentDecisionTrace compacts oversized durable snapshots instead of failing with HARNESS_EVENT_TOO_LARGE', async (t) => {
  const dir = await makeTempDir(t, 'hmcodex-decision-bound-');
  const eventStore = createHarnessEventStore({ storagePath: join(dir, 'hmcodex.db') });
  await eventStore.load();
  const trace = createAgentDecisionTrace({
    storagePath: join(dir, 'decision-trace.json'),
    eventStore,
    runId: 'run-oversized-decision'
  });
  await trace.load();

  const evidenceRefs = Array.from({ length: 64 }, (_, i) => ({
    evidenceId: `ev-${i}-${'x'.repeat(180)}`,
    evidenceType: 'tool_result',
    stance: 'SUPPORTS',
    freshnessAtMs: Date.now(),
    eventId: `evt-${i}-${'e'.repeat(180)}`,
    artifactDigest: `sha256:${String(i).padStart(64, '0')}`,
    scopeRef: `scope-${i}-${'s'.repeat(180)}`
  }));
  const options = Array.from({ length: 8 }, (_, i) => ({
    optionId: `opt-${i}`,
    actionKind: 'EXECUTE',
    summary: `option summary ${i}`,
    requiredCapabilityIds: Array.from({ length: 16 }, (_, j) => `cap.${i}.${j}`),
    evidenceRefs: evidenceRefs.map((e) => e.evidenceId),
    riskCodes: Array.from({ length: 16 }, (_, j) => `RISK_${i}_${j}`),
    rejectionReasonCodes: Array.from({ length: 16 }, (_, j) => `REJ_${i}_${j}`)
  }));

  const proposed = await trace.propose({
    runId: 'run-oversized-decision',
    stepId: 'step-1',
    parentDecisionIds: [],
    agentInstanceId: 'agent-1',
    role: 'executor',
    roleContextId: 'ctx-1',
    bindingSnapshotId: 'bind-1',
    decisionType: 'SELECT_TOOL_ACTION',
    objectiveRef: 'objective-1',
    constraintSnapshotId: 'constraints-1',
    featureSnapshotId: 'features-1',
    decisionSummary: 'oversized decision test',
    options,
    evidenceRefs,
    reasonCodes: Array.from({ length: 32 }, (_, i) => `REASON_CODE_${i}`),
    selectionCriteria: Array.from({ length: 32 }, (_, i) => `criterion-${i}-${'c'.repeat(180)}`),
    outputRefs: Array.from({ length: 64 }, (_, i) => `out-${i}-${'o'.repeat(180)}`),
    expectedOutcome: {
      successCriteriaRefs: ['ok'],
      predictedOutcomeCode: 'PASS',
      predictedRiskCodes: ['LOW']
    }
  });
  assert.ok(proposed.decisionId);
  await trace.flush();
  const reloaded = createAgentDecisionTrace({
    storagePath: join(dir, 'decision-trace.json'),
    eventStore,
    runId: 'run-oversized-decision'
  });
  await reloaded.load();
  assert.equal(reloaded.list().length, 1);
});

test('TaskRunCoordinator bounds oversized runtime event payloads before committing to HarnessEventStore', async (t) => {
  const dir = await makeTempDir(t, 'hmcodex-coord-bound-');
  const eventStore = createHarnessEventStore({ storagePath: join(dir, 'hmcodex.db') });
  await eventStore.load();
  const coordinator = createTaskRunCoordinator({
    runId: 'run-oversized-coord',
    eventStore
  });
  await coordinator.load();
  await coordinator.transitionAndFlush('PRECHECKING');
  await coordinator.transitionAndFlush('EXECUTING');

  const hugeChecks = Array.from({ length: 500 }, (_, i) => ({
    id: `check-${i}`,
    status: 'PASS',
    message: `Detailed verification message ${i} ${'m'.repeat(280)}`,
    evidence: [`ev-${i}`]
  }));
  await coordinator.recordEventAndFlush('VerificationCompleted', {
    stepId: 'execute',
    status: 'PASS',
    checks: hugeChecks
  });
  const stored = await eventStore.list({ runId: 'run-oversized-coord', kinds: ['VerificationCompleted'] });
  assert.equal(stored.length, 1);
  assert.equal(stored[0].kind, 'VerificationCompleted');
  assert.equal(stored[0].payload.payload.payloadTruncated, true);
});

test('ReadonlyWorkspace gives actionable WORKSPACE_INVALID_READ_RANGE details and 1-based line numbers on EXCERPT_AMBIGUOUS', async (t) => {
  const dir = await makeTempDir(t, 'hmcodex-ws-diag-');
  await writeFile(join(dir, 'sample.txt'), [
    'line one',
    'target token here',
    'line three',
    'line four',
    'target token again'
  ].join('\n'), 'utf8');
  const ws = new ReadonlyWorkspace(dir);

  await assert.rejects(
    () => ws.readLines('sample.txt', 0, 2),
    /WORKSPACE_INVALID_READ_RANGE.*startLine.*>= 1/u
  );
  await assert.rejects(
    () => ws.readLines('sample.txt', 4, 2),
    /WORKSPACE_INVALID_READ_RANGE.*endLine.*startLine/u
  );

  const ambiguous = await ws.readMatching('sample.txt', 'target token', 4096, 0, true);
  assert.equal(ambiguous.errorCode, 'EXCERPT_AMBIGUOUS');
  assert.equal(ambiguous.matches.length, 2);
  assert.equal(ambiguous.matches[0].line, 2);
  assert.equal(ambiguous.matches[1].line, 5);
});

test('RestrictedNetworkAdapter retries twice on transient DNS failures while failing closed on private IPs', async (t) => {
  const dir = await makeTempDir(t, 'hmcodex-dns-retry-');
  const target = { host: 'api.example.com', scheme: 'https', methods: ['GET'] };
  const monitor = new RuntimeSafetyMonitor({
    workspaceRoot: dir,
    mode: EXECUTION_MODES.CONTROLLED,
    networkTargets: [target]
  });

  let attempts = 0;
  const adapter = new RestrictedNetworkAdapter({
    monitor,
    fetch: async () => ({ status: 200, ok: true, text: async () => 'ok' }),
    lookup: async () => {
      attempts += 1;
      if (attempts <= 2) {
        const err = new Error('transient dns');
        err.code = 'EAI_AGAIN';
        throw err;
      }
      return [{ address: '93.184.216.34' }];
    }
  });
  const lease = monitor.issueLease({ capabilities: [CAPABILITIES.NETWORK], networkTargets: [target] });
  const res = await adapter.request({ host: 'api.example.com', method: 'GET' }, { lease });
  assert.equal(res.ok, true);
  assert.equal(attempts, 4); // 2 failures + 1 pre-fetch success + 1 post-fetch DNS rebinding check
});

test('logsDir skips default AppData file logging under NODE_TEST_CONTEXT unless explicitly configured', () => {
  assert.equal(logsDir({
    NODE_TEST_CONTEXT: 'child-v8',
    LOCALAPPDATA: 'C:\\Users\\Example\\AppData\\Local'
  }), null);
  const isolated = logsDir({
    NODE_TEST_CONTEXT: 'child-v8',
    DDA_DATA_DIR: 'C:\\Temp\\dda-test-data'
  });
  assert.ok(typeof isolated === 'string' && isolated.includes('dda-test-data'));
});

test('taskRunner isolates failure-lessons from tests and scopes lessons per workspace', async (t) => {
  const dirA = await makeTempDir(t, 'hmcodex-lesson-a-');
  const dirB = await makeTempDir(t, 'hmcodex-lesson-b-');
  const fakeAppData = await makeTempDir(t, 'hmcodex-fake-appdata-');
  const explicitStore = join(fakeAppData, 'scoped-lessons.json');
  await writeFile(join(dirA, 'a.txt'), 'hello A', 'utf8');
  await writeFile(join(dirB, 'b.txt'), 'hello B', 'utf8');

  const prevLocalAppData = process.env.LOCALAPPDATA;
  const prevStore = process.env.DDA_FAILURE_LESSON_STORE;
  const prevDataDir = process.env.DDA_DATA_DIR;
  t.after(() => {
    if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = prevLocalAppData;
    if (prevStore === undefined) delete process.env.DDA_FAILURE_LESSON_STORE; else process.env.DDA_FAILURE_LESSON_STORE = prevStore;
    if (prevDataDir === undefined) delete process.env.DDA_DATA_DIR; else process.env.DDA_DATA_DIR = prevDataDir;
  });

  // 1. Without explicit store env under NODE_TEST_CONTEXT, LOCALAPPDATA must remain untouched.
  process.env.LOCALAPPDATA = fakeAppData;
  delete process.env.DDA_FAILURE_LESSON_STORE;
  delete process.env.DDA_DATA_DIR;

  const runMissingRead = async (workspaceDir) => {
    const ws = new ReadonlyWorkspace(workspaceDir);
    const registry = createReadonlyToolRegistry(ws);
    const seenPrompts = [];
    let turn = 0;
    const provider = {
      provider: 'test',
      protocol: 'chat-completions',
      model: 'test-model',
      async *stream({ messages }) {
        seenPrompts.push(JSON.stringify(messages));
        turn += 1;
        if (turn === 1) {
          yield {
            type: 'tool-call',
            id: 'call_1',
            name: 'workspace.read',
            arguments: JSON.stringify({ path: 'missing-in-workspace.txt' })
          };
          yield { type: 'finish', reason: { kind: 'tool-calls' } };
          return;
        }
        yield { type: 'text-delta', text: 'File missing.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    };
    const ctx = new Context();
    ctx.plugin(cordisPlugin((c) => c.provide('modelProvider', provider), 'test-model'));
    ctx.plugin(toolRegistryPlugin(registry));
    await ctx.plugin(taskRunnerPlugin);
    await ctx.taskRunner.run({
      prompt: 'Read missing-in-workspace.txt',
      workspace: await ws.snapshot(),
      maxToolRounds: 3
    });
    return seenPrompts[0] ?? '';
  };

  await runMissingRead(dirA);
  await assert.rejects(() => readFile(join(fakeAppData, 'hmCodex', 'failure-lessons.json'), 'utf8'), { code: 'ENOENT' });

  // 2. With explicit store, lessons recorded in dirA must NOT leak into dirB's prompt.
  process.env.DDA_FAILURE_LESSON_STORE = explicitStore;
  await runMissingRead(dirA);
  const storedRaw = await readFile(explicitStore, 'utf8');
  assert.match(storedRaw, /missing-in-workspace\.txt/);
  const promptInDirB = await runMissingRead(dirB);
  assert.doesNotMatch(promptInDirB, /Known workspace path lessons/u);
});

test('ReadonlyWorkspace and readonlyFastPathDecision deterministically handle sensitive/protected/missing paths', async (t) => {
  const dir = await makeTempDir(t, 'hmcodex-fastpath-scope-');
  const protectedDir = await makeTempDir(t, 'hmcodex-protected-');
  await mkdir(join(dir, '.git', 'hooks'), { recursive: true });
  await writeFile(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n', 'utf8');
  await writeFile(join(protectedDir, 'model-config.json'), '{}', 'utf8');

  const ws = new ReadonlyWorkspace(dir, {
    getAccessMode: async () => 'FULL_ACCESS',
    protectedPaths: [protectedDir]
  });

  // Protected path under FULL_ACCESS returns DENIED with SAFETY_PROTECTED_PATH
  const protectedDetail = await ws.checkPathScopeDetail(protectedDir);
  assert.deepEqual(protectedDetail, { scope: 'DENIED', reasonCode: 'SAFETY_PROTECTED_PATH' });
  await assert.rejects(() => ws.list(protectedDir), /SAFETY_PROTECTED_PATH/);

  // Missing path returns UNVERIFIED in scope detail and WORKSPACE_NOT_FOUND in live list/read
  const missingDetail = await ws.checkPathScopeDetail('does/not/exist');
  assert.deepEqual(missingDetail, { scope: 'UNVERIFIED' });
  await assert.rejects(() => ws.list('does/not/exist'), /WORKSPACE_NOT_FOUND/);

  // readonlyFastPathDecision admits both allowlisted calls so ReadonlyWorkspace enforces deterministic errors directly
  assert.equal(readonlyFastPathDecision({
    enabled: true,
    name: 'workspace.list',
    registered: true,
    toolReadOnly: true,
    request: { path: protectedDir },
    proposedInputClaim: { untrustedProposedInput: { path: protectedDir } },
    allowOutsidePaths: true
  })?.reasonCode, 'READONLY_FAST_PATH');
  assert.equal(readonlyFastPathDecision({
    enabled: true,
    name: 'workspace.list',
    registered: true,
    toolReadOnly: true,
    request: { path: 'does/not/exist' },
    proposedInputClaim: { untrustedProposedInput: { path: 'does/not/exist' } },
    allowOutsidePaths: false
  })?.reasonCode, 'READONLY_FAST_PATH');
});

test('reconcileInterruptedThreads transitions orphaned WAITING_APPROVAL runs from dead owners to FAILED', async (t) => {
  const dir = await makeTempDir(t, 'hmcodex-orphan-approval-');
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const eventStore = createHarnessEventStore({ storagePath: dbPath });
  await eventStore.load();
  const threads = createThreadStore({ storagePath: threadPath, eventStore });
  const thread = await threads.create({ title: '提交并推送代码', cwd: dir });
  const runId = 'run-orphan-waiting-approval';
  await threads.attachRun(thread.id, { runId });
  await threads.setState(thread.id, 'RUNNING', { runId });
  await eventStore.append({
    runId,
    kind: 'TaskRunCreated',
    payload: { threadId: thread.id }
  });
  const coordinator = createTaskRunCoordinator({ runId, eventStore });
  await coordinator.load();
  await coordinator.transitionAndFlush('PRECHECKING');
  await coordinator.transitionAndFlush('EXECUTING');
  await coordinator.transitionAndFlush('WAITING_APPROVAL', { reason: 'APPROVAL_REQUIRED' });
  await threads.setCheckpoint(thread.id, {
    runId,
    phase: 'EXECUTING',
    state: 'RUNNING',
    ownerPid: 999999
  });

  const recovered = await reconcileInterruptedThreads({
    threadPath,
    eventStore,
    ownerAlive: () => false
  });
  assert.equal(recovered, 1);

  const reloadedCoordinator = createTaskRunCoordinator({ runId, eventStore });
  await reloadedCoordinator.load();
  assert.equal(reloadedCoordinator.state, 'FAILED');
  const reloadedThreads = createThreadStore({ storagePath: threadPath, eventStore });
  const reloadedThread = await reloadedThreads.get(thread.id);
  assert.equal(reloadedThread.state, 'FAILED');
});
