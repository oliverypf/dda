import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  createHarnessEventStore,
  HARNESS_MAX_EVENT_BYTES,
  harnessUtf8ByteLength
} from '../src/harness-event-store.mjs';
import { createTrajectoryStore } from '../src/trajectory-store.mjs';
import { CreditBlameLedger } from '../src/credit-blame-ledger.mjs';
import { ThreadStore } from '../src/thread-store.mjs';
import { createTaskRunCoordinator } from '../src/task-run-coordinator.mjs';
import { createExecutionStateStore } from '../src/execution-state-store.mjs';
import {
  saveVerificationContext,
  readVerificationContext,
  deleteRunResponse
} from '../src/run-response-store.mjs';

const sha = (text) => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;

test('CreditBlameLedger chunks oversized allocation batches across multiple events and replays identically', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-credit-chunk-'));
  const store = createHarnessEventStore({ storagePath: join(dir, 'events.db') });
  await store.load();
  const ledger = new CreditBlameLedger({ eventStore: store });
  const decisions = Array.from({ length: 400 }, (_, i) => ({
    decisionId: `decision-${i + 1}-${'x'.repeat(32)}`,
    runId: 'run-many-decisions',
    role: 'executor',
    status: 'COMMITTED'
  }));
  const outcome = {
    outcomeId: 'task-outcome-run-many-decisions',
    runId: 'run-many-decisions',
    status: 'SUCCEEDED',
    executionEventIds: ['event-1', 'event-2']
  };

  const first = await ledger.recordDurably({ decisions, outcome });
  assert.equal(first.length, 400);

  const events = await store.list({ aggregateType: 'CreditBlame' });
  assert.equal(events.length > 1, true);
  for (const event of events) {
    assert.equal(event.kind, 'CreditBlameRecorded');
    assert.equal(harnessUtf8ByteLength(event) <= HARNESS_MAX_EVENT_BYTES, true);
  }
  assert.equal((await store.verify()).ok, true);

  // Idempotent repeat must not add extra events or duplicate records.
  const second = await ledger.recordDurably({ decisions, outcome });
  assert.equal(second.length, 400);
  assert.equal((await store.list({ aggregateType: 'CreditBlame' })).length, events.length);

  // Fresh ledger restores all 400 allocations with matching digests.
  const reloaded = new CreditBlameLedger({ eventStore: store });
  await reloaded.load();
  const restored = reloaded.list('run-many-decisions');
  assert.equal(restored.length, 400);
  assert.deepEqual(
    restored.map((item) => [item.allocationId, item.allocationDigest]).sort(),
    first.map((item) => [item.allocationId, item.allocationDigest]).sort()
  );
});

test('ThreadStore.setCheckpoint enforces byte budget for 32 CJK steps with large inline verificationContext', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-checkpoint-budget-'));
  const store = createHarnessEventStore({ storagePath: join(dir, 'events.db') });
  await store.load();
  const threads = new ThreadStore({ storagePath: join(dir, 'threads.json'), eventStore: store });
  const thread = await threads.create({ cwd: dir, title: '长任务设计审查' });

  const steps = Array.from({ length: 32 }, (_, i) => ({
    stepId: `step-${i + 1}`,
    summary: `检查模块实现细节与状态一致性问题记录说明_${'中文描述测试文本'.repeat(40)}`,
    actionKind: 'READ',
    dependencies: [],
    status: 'SUCCEEDED',
    verificationPending: true,
    dependencyGate: 'READ_ONLY',
    verificationContext: {
      text: '待核验输出正文'.repeat(400),
      conclusionText: '待核验结论正文'.repeat(400),
      actions: []
    }
  }));

  const checkpoint = await threads.setCheckpoint(thread.id, {
    runId: 'run-cjk-32',
    phase: 'EXECUTING',
    state: 'RUNNING',
    plan: {
      planId: 'plan-cjk-32',
      planDigest: sha('plan-cjk-32'),
      steps
    }
  });
  assert.equal(checkpoint.plan.steps.length, 32);
  assert.equal((await store.verify()).ok, true);

  const events = await store.list({ runId: 'run-cjk-32', kinds: ['ThreadCheckpointCommitted'] });
  assert.equal(events.length, 1);
  assert.equal(harnessUtf8ByteLength(events[0]) <= HARNESS_MAX_EVENT_BYTES, true);

  // Fresh ThreadStore restores the checkpoint with matching checkpointDigest.
  const reloaded = new ThreadStore({ storagePath: join(dir, 'threads.json'), eventStore: store });
  const restoredThread = await reloaded.get(thread.id);
  assert.equal(restoredThread.checkpoint.checkpointDigest, checkpoint.checkpointDigest);
  assert.equal(restoredThread.checkpoint.plan.steps.length, 32);

  // Offloaded verificationContextRef also stays within depth and size bounds.
  const refCheckpoint = await threads.setCheckpoint(thread.id, {
    runId: 'run-cjk-ref',
    phase: 'EXECUTING',
    state: 'RUNNING',
    plan: {
      planId: 'plan-cjk-ref',
      planDigest: sha('plan-cjk-ref'),
      steps: Array.from({ length: 32 }, (_, i) => ({
        stepId: `ref-step-${i + 1}`,
        summary: `检查模块_${'中文描述'.repeat(20)}`,
        actionKind: 'READ',
        dependencies: [],
        status: 'SUCCEEDED',
        verificationPending: true,
        dependencyGate: 'READ_ONLY',
        verificationContextRef: {
          runId: 'run-cjk-ref',
          stepId: `ref-step-${i + 1}`,
          contextDigest: sha(`ctx-${i + 1}`)
        }
      }))
    }
  });
  const refEvents = await store.list({ runId: 'run-cjk-ref', kinds: ['ThreadCheckpointCommitted'] });
  assert.equal(refEvents.length, 1);
  assert.equal(harnessUtf8ByteLength(refEvents[0]) <= HARNESS_MAX_EVENT_BYTES, true);
  assert.equal(refEvents[0].payload.checkpoint.checkpointDigest, refCheckpoint.checkpointDigest);
});

test('ThreadStore.fork with 150 large turns emits bounded events and restores all turns', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-thread-fork-budget-'));
  const store = createHarnessEventStore({ storagePath: join(dir, 'events.json') });
  await store.load();
  const threads = new ThreadStore({ storagePath: join(dir, 'threads.json'), eventStore: store });
  const thread = await threads.create({ cwd: dir, title: 'long-history' });

  for (let i = 0; i < 150; i += 1) {
    await threads.appendTurn(thread.id, {
      id: `turn-${i + 1}`,
      runId: `run-${i + 1}`,
      summary: `turn-${i + 1}: ` + 'x'.repeat(1500),
      state: 'SUCCEEDED'
    });
  }

  const forked = await threads.fork(thread.id);
  assert.equal(forked.turns.length, 150);
  assert.equal((await store.verify()).ok, true);

  const forkEvents = await store.list({ aggregateType: 'Thread', aggregateId: forked.id });
  for (const event of forkEvents) {
    assert.equal(harnessUtf8ByteLength(event) <= HARNESS_MAX_EVENT_BYTES, true);
  }

  const reloaded = new ThreadStore({ storagePath: join(dir, 'threads.json'), eventStore: store });
  const restoredFork = await reloaded.get(forked.id);
  assert.equal(restoredFork.turns.length, 150);
  assert.equal(restoredFork.turns[0].id, 'turn-1');
  assert.equal(restoredFork.turns[149].id, 'turn-150');
});

test('TaskRunCoordinator.setPlanStateAndFlush stays within 128 KiB for 32 CJK steps with verificationContext', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-planstate-budget-'));
  const store = createHarnessEventStore({ storagePath: join(dir, 'events.db') });
  await store.load();
  const coordinator = createTaskRunCoordinator({ runId: 'run-plan-budget', eventStore: store });
  await coordinator.load();

  const steps = Array.from({ length: 32 }, (_, i) => ({
    stepId: `step-${i + 1}`,
    summary: `步骤说明_${'中文步骤摘要内容'.repeat(40)}`,
    actionKind: 'EXECUTE',
    dependencies: [],
    status: 'SUCCEEDED',
    verificationPending: true,
    dependencyGate: 'READ_ONLY',
    verificationContext: {
      text: '验证上下文正文'.repeat(400),
      conclusionText: '验证结论摘要'.repeat(400),
      actions: Array.from({ length: 8 }, (__, j) => ({
        id: `act-${i}-${j}`,
        name: 'workspace.read',
        state: 'SUCCEEDED',
        path: `runtime/src/file-${i}-${j}.mjs`
      }))
    }
  }));

  await coordinator.setPlanStateAndFlush({
    planId: 'plan-budget',
    planDigest: sha('plan-budget'),
    steps
  });

  const events = await store.list({ runId: 'run-plan-budget', kinds: ['PlanStateChanged'] });
  assert.equal(events.length, 1);
  assert.equal(harnessUtf8ByteLength(events[0]) <= HARNESS_MAX_EVENT_BYTES, true);
  assert.equal((await store.verify()).ok, true);
});

test('verificationContext sidecar round-trips by digest and cleans up on deleteRunResponse', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-vc-sidecar-'));
  const baseStore = join(dir, 'events.db');
  const context = {
    text: 'a'.repeat(5000),
    conclusionText: 'b'.repeat(5000),
    actions: [{ id: 'a1', name: 'workspace.read', state: 'SUCCEEDED', path: 'src/app.ts' }]
  };
  const contextDigest = await saveVerificationContext(baseStore, 'run-vc', 'step-1', context);
  assert.match(contextDigest, /^sha256:[0-9a-f]{64}$/);

  const loaded = await readVerificationContext(baseStore, { runId: 'run-vc', stepId: 'step-1', contextDigest });
  assert.deepEqual(loaded, context);

  const wrongDigest = await readVerificationContext(baseStore, { runId: 'run-vc', stepId: 'step-1', contextDigest: sha('wrong') });
  assert.equal(wrongDigest, undefined);

  await deleteRunResponse(baseStore, 'run-vc');
  const afterDelete = await readVerificationContext(baseStore, { runId: 'run-vc', stepId: 'step-1', contextDigest });
  assert.equal(afterDelete, undefined);
});

test('ExecutionStateStore bounds ExecutionStateChanged payload across many transitions while preserving recordDigest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-exec-event-budget-'));
  const store = createHarnessEventStore({ storagePath: join(dir, 'events.db') });
  await store.load();
  const executionState = createExecutionStateStore({
    storagePath: join(dir, 'execution.json'),
    eventStore: store
  });
  await executionState.load();

  const intent = await executionState.createIntent({
    runId: 'run-exec-budget',
    capability: 'shell.execute',
    request: { command: 'node ' + 'x'.repeat(4000), args: ['--test'], cwd: dir }
  });
  await executionState.transition(intent.recordId, 'SAFETY_EVALUATING', { command: 'y'.repeat(4000) });
  await executionState.transition(intent.recordId, 'APPROVED', { command: 'z'.repeat(4000) });
  await executionState.transition(intent.recordId, 'EXECUTING', { command: 'w'.repeat(4000) });
  const completed = await executionState.transition(intent.recordId, 'COMPLETED', { command: 'k'.repeat(4000) });

  assert.equal(completed.transitionHistory.length, 4);
  const events = await store.list({ runId: 'run-exec-budget', kinds: ['ExecutionStateChanged'] });
  assert.equal(events.length, 5);
  for (const event of events) {
    assert.equal(harnessUtf8ByteLength(event) <= HARNESS_MAX_EVENT_BYTES, true);
  }
  assert.equal((await store.verify()).ok, true);
});

test('createTrajectoryStore bounds oversized payloads deterministically before committing to HarnessEventStore', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-trajectory-budget-'));
  const store = createHarnessEventStore({ storagePath: join(dir, 'events.db') });
  await store.load();
  const trajectory = createTrajectoryStore(undefined, { harnessEventStore: store });
  const hugePayload = {
    summary: 'large report',
    items: Array.from({ length: 120 }, (_, i) => ({
      index: i,
      text: `chunk-${i}-` + 'x'.repeat(2000)
    }))
  };
  assert.ok(harnessUtf8ByteLength(hugePayload) > 160 * 1024);
  const canonical = (value) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  };
  const expectedDigest = sha(canonical(hugePayload));

  const committed = await trajectory.append({
    runId: 'run-trajectory-oversized',
    kind: 'TaskHarnessProgress',
    payload: hugePayload,
    sensitivity: 'INTERNAL'
  });

  assert.equal(committed.payload.payloadTruncated, true);
  assert.equal(committed.payload.originalPayloadDigest, expectedDigest);
  assert.equal(harnessUtf8ByteLength(committed) <= HARNESS_MAX_EVENT_BYTES, true);
  assert.equal((await store.verify()).ok, true);
});
