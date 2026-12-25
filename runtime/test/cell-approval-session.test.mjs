import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { CAPABILITIES, EXECUTION_MODES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { createExplicitLeaseProvider, registerExecutorTools } from '../src/controlled-tools.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { createExecutionStateStore, executionDigest } from '../src/execution-state-store.mjs';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { createExecutionScopeSnapshot } from '../src/execution-scope-snapshot.mjs';
import { createTaskRunCoordinator } from '../src/task-run-coordinator.mjs';
import { createApprovalSession } from '../src/kernel/approval-session.mjs';

const DIGEST = `sha256:${'ab'.repeat(32)}`;

const waitFor = async (predicate, attempts = 50) => {
  for (let i = 0; i < attempts; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('timed out waiting for condition');
};

const harness = ({ live = true, ttlMs = 120_000, hooks, coordinatorInject, now, eventStore, workspaceRoot, commandApprovalDirectory } = {}) => {
  const events = [];
  const store = createExecutionStateStore({ eventStore });
  const real = createTaskRunCoordinator({ runId: 'run-cell-approval' });
  real.transition('PLANNING');
  real.transition('EXECUTING');
  const coordinator = {
    get state() { return real.state; },
    transition: (next, options) => real.transition(next, options),
    async transitionAndFlush(next, options) {
      const result = real.transition(next, options);
      if (coordinatorInject) await coordinatorInject(next, real);
      await real.flush();
      return result;
    },
    flush: () => real.flush()
  };
  const approvalContexts = new Map();
  const cellOpSinks = new Map();
  const marks = [];
  const session = createApprovalSession({
    approvalContexts,
    runId: 'run-cell-approval',
    logger: { error() {} },
    emitEvent: (kind, payload) => events.push({ kind, payload }),
    approvalTtlMs: ttlMs,
    ...(now ? { now } : {}),
    cellOpSinks,
    hooks,
    workspaceRoot,
    commandApprovalDirectory,
    hasLiveApprover: () => live,
    executionState: () => store,
    coordinator: () => coordinator,
    activeSnapshotDigest: () => DIGEST,
    kernelExecBadge: () => ({ warning: 'WINDOWS_NO_OS_SANDBOX', sandbox: 'none' }),
    releaseChannel: () => 'WINDOWS_PHASE1_5_CONTROLLED',
    executorIdentity: () => 'test-executor',
    bindingSnapshot: () => [],
    capabilitySnapshot: () => ({ releaseChannel: 'WINDOWS_PHASE1_5_CONTROLLED', capabilities: [], commands: [] }),
    buildScope: (input) => createExecutionScopeSnapshot({
      runId: 'run-cell-approval',
      operationId: input.operationId,
      allowedCapabilities: [input.capability],
      executionMode: 'CONTROLLED',
      releaseChannel: 'WINDOWS_PHASE1_5_CONTROLLED',
      policyVersion: 'runtime-safety-1',
      bindingSnapshotDigest: input.bindingSnapshotDigest,
      createdAtMs: 1
    }),
    appendGitAuditCheckpoint: async () => ({ ok: true }),
    appendActionEvent: async () => ({ ok: true })
  });
  const track = (toolCallId) => {
    cellOpSinks.set(toolCallId, {
      markTerminal(state) { marks.push({ toolCallId, state, context: approvalContexts.has([...approvalContexts.keys()].at(-1) ?? '') }); },
      onApprovalRequested(id) { marks.push({ toolCallId, event: 'requested', id }); },
      onApprovalSettled(state) { marks.push({ toolCallId, event: 'settled', state, hasContext: false }); }
    });
  };
  return { events, store, real, coordinator, approvalContexts, cellOpSinks, marks, session, track };
};

const cellContext = (cellId, cellOpIndex, extra = {}) => ({
  cellId,
  toolCallId: `${cellId}::hr-${cellOpIndex}`,
  fromCell: true,
  cellApproval: {
    code: 'return 1',
    cellOpIndex,
    hostRequest: { kind: 'fs.write', payload: { path: `f-${cellOpIndex}.txt` } }
  },
  ...extra
});

const requested = (events) => events.filter((event) => event.kind === 'approval.requested');

test('always allow persists the reviewed command across sessions and preserves mandatory checks', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'saved-command-approval-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspaceRoot = join(directory, 'workspace');
  const anotherWorkspace = join(directory, 'another-workspace');
  const commandApprovalDirectory = join(directory, 'config', 'command-approvals');
  await Promise.all([workspaceRoot, anotherWorkspace].map(root => mkdir(join(root, 'desktop'), { recursive: true })));
  const command = { command: 'npm', args: ['run', 'build:windows:full-local'], cwd: 'desktop' };
  const launch = (request = command, { root = workspaceRoot, mandatory = false, capability = CAPABILITIES.SHELL } = {}) => {
    const { session, events } = harness({ workspaceRoot: root, commandApprovalDirectory });
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
    const lease = createExplicitLeaseProvider({
      monitor,
      commands: ['git'],
      capabilities: [capability],
      requestApproval: session.requestApproval,
      gateDecisionFor: () => ({ mandatoryApproval: mandatory })
    })({ capability, request });
    return { session, events, lease };
  };
  const review = async ({ session, events }) => {
    await waitFor(() => requested(events).length === 1);
    const { requestId, requestDigest, canAlwaysAllow } = requested(events)[0].payload;
    const reply = (fields = {}) => session.handleLine(JSON.stringify({
      type: 'approval_response', requestId, displayedDigest: requestDigest, approved: true, ...fields
    }));
    return { reply, canAlwaysAllow };
  };

  const initial = launch(command, { mandatory: true });
  const first = await review(initial);
  assert.equal(first.canAlwaysAllow, true);
  first.reply({ alwaysAllow: true, displayedDigest: DIGEST });
  assert.equal(initial.session.pendingApprovals.size, 1);
  first.reply({ alwaysAllow: true });
  assert.deepEqual((await initial.lease).commands, ['npm']);
  assert.ok(initial.events.some(event => event.kind === 'approval.resolved' && event.payload.alwaysAllowSaved === true));

  const repeat = launch();
  assert.deepEqual((await repeat.lease).commands, ['npm']);
  assert.equal(requested(repeat.events).length, 0);
  assert.ok(repeat.events.some(event => event.kind === 'approval.auto_approved' && event.payload.mode === 'ALWAYS_ALLOW'));

  const stillNeedsReview = [
    launch({ ...command, args: ['run', 'test'] }),
    launch({ ...command, cwd: '.' }),
    launch(command, { root: anotherWorkspace }),
    launch(command, { mandatory: true }),
    launch(command, { capability: CAPABILITIES.TEST })
  ];
  await Promise.all(stillNeedsReview.map(async (run) => {
    const { reply } = await review(run);
    reply();
    assert.ok(await run.lease);
    assert.equal(run.events.find(event => event.kind === 'approval.resolved').payload.alwaysAllowSaved, undefined);
  }));

  const dangerous = launch({ command: 'git', args: ['reset', '--hard'], cwd: '.' });
  const dangerReview = await review(dangerous);
  assert.equal(dangerReview.canAlwaysAllow, undefined);
  dangerReview.reply({ alwaysAllow: true });
  assert.equal(dangerous.session.pendingApprovals.size, 1);
  dangerReview.reply();
  assert.ok(await dangerous.lease);
});

test('an unavailable command approval store falls back to one approval and reports the save failure', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'saved-command-approval-failure-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const commandApprovalDirectory = join(directory, 'command-approvals');
  await writeFile(commandApprovalDirectory, 'invalid store');
  const { session, events } = harness({ workspaceRoot: directory, commandApprovalDirectory });
  const approval = session.requestApproval({ capability: CAPABILITIES.SHELL, request: { command: 'npm', args: ['run', 'build'] }, requireApproval: true });
  await waitFor(() => requested(events).length === 1);
  const { requestId, requestDigest, canAlwaysAllow } = requested(events)[0].payload;
  assert.equal(canAlwaysAllow, true);
  session.handleLine(JSON.stringify({ type: 'approval_response', requestId, displayedDigest: requestDigest, approved: true, alwaysAllow: true }));
  assert.equal(await approval, true);
  assert.equal(events.find(event => event.kind === 'approval.resolved').payload.alwaysAllowSaved, false);
});

test('allowForTask grants ordinary actions for the same run while still prompting high-risk, verifier-uncertain, and mandatory reviews', async (t) => {
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'task-scoped-approval-'));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const { session, events } = harness({ workspaceRoot });

  const firstWrite = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'a.txt', content: 'alpha' }
  });
  await waitFor(() => requested(events).length === 1);
  const req1 = requested(events)[0].payload;
  assert.equal(req1.canAllowForTask, true);

  session.handleLine(JSON.stringify({
    type: 'approval_response',
    requestId: req1.requestId,
    displayedDigest: req1.requestDigest,
    approved: true,
    allowForTask: true
  }));
  assert.equal(await firstWrite, true);
  assert.equal(events.find((event) => event.kind === 'approval.resolved' && event.payload.requestId === req1.requestId)?.payload.taskAllowGranted, true);

  // Subsequent ordinary write and safe shell command auto-approve with ALLOW_FOR_TASK.
  assert.equal(await session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'b.txt', content: 'beta' }
  }), true);
  assert.equal(await session.requestApproval({
    capability: CAPABILITIES.SHELL,
    request: { command: 'echo', args: ['ok'], cwd: '.' }
  }), true);
  assert.equal(requested(events).length, 1);
  const autoApproved = events.filter((event) => event.kind === 'approval.auto_approved' && event.payload.mode === 'ALLOW_FOR_TASK' && event.payload.scope === 'TASK_RUN');
  assert.equal(autoApproved.length, 2);

  // High-risk inline interpreter still prompts and ignores forged allowForTask=true.
  const dangerRun = session.requestApproval({
    capability: CAPABILITIES.SHELL,
    request: { command: 'node', args: ['-e', 'console.log(1)'], cwd: '.' }
  });
  await waitFor(() => requested(events).length === 2);
  const reqDanger = requested(events)[1].payload;
  assert.equal(reqDanger.canAllowForTask, undefined);
  session.handleLine(JSON.stringify({
    type: 'approval_response',
    requestId: reqDanger.requestId,
    displayedDigest: reqDanger.requestDigest,
    approved: true,
    allowForTask: true
  }));
  assert.equal(session.pendingApprovals.size, 1);
  session.handleLine(JSON.stringify({
    type: 'approval_response',
    requestId: reqDanger.requestId,
    displayedDigest: reqDanger.requestDigest,
    approved: true
  }));
  assert.equal(await dangerRun, true);

  // VERIFIER_UNCERTAIN and MANDATORY_SAFETY_REVIEW also stay on the human path without canAllowForTask.
  const uncertainRun = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'c.txt', content: 'gamma' },
    policyReasonCodes: ['VERIFIER_UNCERTAIN']
  });
  await waitFor(() => requested(events).length === 3);
  const reqUncertain = requested(events)[2].payload;
  assert.equal(reqUncertain.canAllowForTask, undefined);
  session.handleLine(JSON.stringify({
    type: 'approval_response',
    requestId: reqUncertain.requestId,
    displayedDigest: reqUncertain.requestDigest,
    approved: true
  }));
  assert.equal(await uncertainRun, true);

  const mandatoryRun = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'd.txt', content: 'delta' },
    mandatoryApproval: true
  });
  await waitFor(() => requested(events).length === 4);
  const reqMandatory = requested(events)[3].payload;
  assert.equal(reqMandatory.canAllowForTask, undefined);
  session.handleLine(JSON.stringify({
    type: 'approval_response',
    requestId: reqMandatory.requestId,
    displayedDigest: reqMandatory.requestDigest,
    approved: true
  }));
  assert.equal(await mandatoryRun, true);
});

for (const fromCell of [false, true]) {
  test(`expired approval rejects the action, preserves audit evidence, and permits reapproval (cell=${fromCell})`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'approval-expiry-audit-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const storagePath = join(directory, 'audit.json');
    const eventStore = createHarnessEventStore({ storagePath });
    const { session, events, store, real, approvalContexts, marks, track } = harness({ ttlMs: 80, eventStore });
    const context = fromCell ? cellContext('expiry-cell', 1) : { toolCallId: 'expiry-tool' };
    track(context.toolCallId);
    const failures = [];
    const input = {
      capability: CAPABILITIES.WRITE_FILE,
      request: { path: 'expired.txt' },
      context,
      requireApproval: true,
      onApprovalFailure: (failure) => failures.push(failure)
    };
    const keepalive = setInterval(() => {}, 20);
    t.after(() => clearInterval(keepalive));
    const first = session.requestApproval(input);
    await waitFor(() => requested(events).length === 1);
    const expired = requested(events)[0].payload;
    assert.equal(await first, false, 'expiry never authorizes the effect');
    assert.equal(real.state, 'EXECUTING', 'expiry must not terminate the task');
    assert.equal(session.pendingApprovals.size, 0);
    assert.equal(approvalContexts.size, 0);
    assert.equal(session.holds.n, 0);
    assert.deepEqual(failures, [{ code: 'APPROVAL_EXPIRED', requestId: expired.requestId, state: 'EXPIRED' }]);
    assert.equal(store.get(expired.approvalId).state, 'EXPIRED');
    assert.equal(store.get(expired.intentId).state, 'REJECTED');
    assert.deepEqual(events.filter((event) => event.kind === 'approval.expired'), [
      { kind: 'approval.expired', payload: { requestId: expired.requestId } }
    ]);
    assert.ok(real.history.some((entry) => entry.from === 'WAITING_APPROVAL'
      && entry.to === 'EXECUTING' && entry.reason === 'APPROVAL_EXPIRED'));
    assert.ok(marks.some((mark) => mark.toolCallId === context.toolCallId && mark.state === 'EXPIRED'));

    const second = session.requestApproval(input);
    await waitFor(() => requested(events).length === 2);
    const retry = requested(events)[1].payload;
    assert.notEqual(retry.requestId, expired.requestId);
    assert.equal(real.state, 'WAITING_APPROVAL');
    session.handleLine(JSON.stringify({ type: 'approval_response', requestId: expired.requestId,
      approved: true, displayedDigest: expired.requestDigest }));
    assert.equal(session.pendingApprovals.size, 1, 'a late response cannot approve the retry');
    assert.equal(store.get(expired.approvalId).state, 'EXPIRED');
    session.handleLine(JSON.stringify({ type: 'approval_response', requestId: retry.requestId,
      approved: true, displayedDigest: retry.requestDigest }));
    assert.equal(await second, true);
    assert.equal(real.state, 'EXECUTING');
    assert.equal(store.get(retry.approvalId).state, 'APPROVED');
    assert.equal(failures.length, 1);
    const audit = await createHarnessEventStore({ storagePath }).list({ runId: 'run-cell-approval' });
    assert.equal(audit.filter((event) => event.kind === 'ExecutionStateChanged'
      && event.payload.recordId === expired.approvalId && event.payload.state === 'EXPIRED').length, 1);
    assert.ok(audit.some((event) => event.kind === 'ExecutionStateChanged'
      && event.payload.recordId === expired.intentId && event.payload.state === 'REJECTED'));
  });
}

test('no live approver still yields SAFETY_LEASE_REQUIRED without a lease or effect', async (t) => {
  const { session, events, store, real } = harness({ live: false });
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'approval-no-live-'));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const monitor = new RuntimeSafetyMonitor({ mode: EXECUTION_MODES.CONTROLLED, workspaceRoot });
  const registry = new ToolRegistry({ allowSideEffects: true });
  const effects = [];
  let leases = 0;
  registerExecutorTools(registry, {
    async shell() { effects.push('shell'); },
    async writeFile() { effects.push('write'); },
    async test() { effects.push('test'); }
  }, {
    leaseProvider: createExplicitLeaseProvider({
      monitor, capabilities: [CAPABILITIES.WRITE_FILE],
      requestApproval: (input) => session.requestApproval(input),
      onLeaseIssued: () => { leases += 1; }
    })
  });
  await assert.rejects(registry.invoke('file.write', { path: '.env', content: 'SECRET=test' }),
    (error) => error.code === 'SAFETY_LEASE_REQUIRED');
  assert.deepEqual(effects, []);
  assert.equal(leases, 0);
  assert.equal(real.state, 'EXECUTING');
  assert.equal(requested(events).length, 0);
  assert.equal(events.some((event) => event.kind === 'approval.expired'), false);
  assert.ok(events.some((event) => event.kind === 'approval.refused' && event.payload.reason === 'NO_LIVE_APPROVER'));
  assert.equal(store.list().find((record) => record.recordType === 'intent').state, 'REJECTED');
});

test('an approval without a host TTL waits for the user instead of expiring', async () => {
  let clock = 1_000_000;
  const { session, events, store, real } = harness({ ttlMs: 0, now: () => clock });
  const failures = [];
  const pending = session.requestApproval({ capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'later.txt' }, requireApproval: true,
    onApprovalFailure: (failure) => failures.push(failure) });
  await waitFor(() => requested(events).length === 1);
  const card = requested(events)[0].payload;
  assert.equal(card.approvalExpiresAt, undefined);
  assert.equal(store.get(card.approvalId).expiresAt, undefined);
  assert.equal(real.state, 'WAITING_APPROVAL');
  // A day later the request is still pending and can be approved.
  clock += 24 * 60 * 60 * 1000;
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(real.state, 'WAITING_APPROVAL');
  session.handleLine(JSON.stringify({ type: 'approval_response', requestId: card.requestId,
    approved: true, displayedDigest: card.requestDigest }));
  assert.equal(await pending, true);
  assert.equal(store.get(card.approvalId).state, 'APPROVED');
  assert.deepEqual(failures, []);
  assert.equal(events.some((event) => event.kind === 'approval.expired'), false);
});

test('declined approval still fails the task and reports APPROVAL_DENIED', async () => {
  const { session, events, store, real } = harness();
  const failures = [];
  const pending = session.requestApproval({ capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'denied.txt' }, requireApproval: true,
    onApprovalFailure: (failure) => failures.push(failure) });
  await waitFor(() => requested(events).length === 1);
  const card = requested(events)[0].payload;
  session.handleLine(JSON.stringify({ type: 'approval_response', requestId: card.requestId,
    approved: false, displayedDigest: card.requestDigest }));
  assert.equal(await pending, false);
  assert.equal(real.state, 'FAILED');
  assert.deepEqual(failures, [{ code: 'APPROVAL_DENIED', requestId: card.requestId, state: 'DECLINED' }]);
  assert.equal(store.get(card.approvalId).state, 'DECLINED');
  assert.equal(store.get(card.approvalId).transition.metadata.reason, 'USER_DECLINED');
  assert.equal(store.get(card.intentId).state, 'REJECTED');
  assert.equal(store.get(card.intentId).transition.metadata.reason, 'USER_DECLINED');
  assert.ok(events.some((event) => event.kind === 'approval.resolved' && event.payload.state === 'DECLINED'));
  assert.equal(events.some((event) => event.kind === 'approval.expired'), false);
});

test('an APPROVAL_EXPIRED tool failure stops the run; a fresh approval needs a new explicit request', async (t) => {
  const { session, events, real } = harness({ ttlMs: 80 });
  const workspaceRoot = await mkdtemp(join(tmpdir(), 'approval-expiry-continue-'));
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));
  const monitor = new RuntimeSafetyMonitor({ mode: EXECUTION_MODES.CONTROLLED, workspaceRoot });
  const registry = new ToolRegistry({ allowSideEffects: true });
  const effects = [];
  let leases = 0;
  registerExecutorTools(registry, {
    async shell() { assert.fail('unexpected shell effect'); },
    async test() { assert.fail('unexpected test effect'); },
    async writeFile() {
      effects.push('write');
      return { ok: true, action: 'write_file', path: 'retry.txt', bytesWritten: 2, contentDigest: DIGEST };
    }
  }, {
    leaseProvider: createExplicitLeaseProvider({
      monitor, capabilities: [CAPABILITIES.WRITE_FILE],
      requestApproval: (input) => session.requestApproval(input),
      onLeaseIssued: () => { leases += 1; }
    })
  });
  const root = new Context();
  t.after(() => root.fiber.dispose());
  const keepalive = setInterval(() => {}, 20);
  t.after(() => clearInterval(keepalive));
  await root.plugin(toolRegistryPlugin(registry));
  let rounds = 0;
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture', protocol: 'fixture', model: 'approval-expiry',
    async *stream(request) {
      rounds += 1;
      if (rounds === 1) {
        yield { type: 'tool-call', id: 'write-1', name: 'file.write',
          arguments: JSON.stringify({ path: 'retry.txt', content: 'ok' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        // A terminal approval outcome must never reach another model turn.
        yield { type: 'tool-call', id: `write-${rounds}`, name: 'file.write',
          arguments: JSON.stringify({ path: 'retry.txt', content: 'ok' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }
    }
  }), 'approval-expiry-fixture'));
  await root.plugin(taskRunnerPlugin);
  const observations = [];
  const failure = await root.taskRunner.run({ prompt: 'Write the requested file.', mode: 'CONTROLLED',
    workspace: { granted: true, rootLabel: workspaceRoot, snapshotDigest: DIGEST, entries: [], sections: [] },
    onEvent: (event) => observations.push(event) }).then(() => undefined, (error) => error);
  assert.equal(failure?.code, 'APPROVAL_EXPIRED');
  assert.equal(rounds, 1, 'the runner stops instead of re-planning around the expired approval');
  assert.deepEqual(effects, []);
  assert.equal(leases, 0);
  assert.equal(requested(events).length, 1, 'no second approval request is issued');
  assert.equal(real.state, 'EXECUTING');
  assert.ok(observations.some((event) => event.kind === 'tool.result'
    && event.id === 'write-1' && event.ok === false
    && event.errorCode === 'APPROVAL_EXPIRED'
    && event.nextAction === 'WAIT_FOR_USER_APPROVAL'));
});

test('cell and non-cell digests, and both paths stamp cellId on the pending entry', async () => {
  const { session, store, events } = harness();
  const cell = cellContext('cell::id', 1);
  const pendingCell = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'notes.txt' },
    context: cell,
    requireApproval: true
  });
  await waitFor(() => requested(events).length === 1);
  const entry = [...session.pendingApprovals.values()][0];
  assert.equal(entry.cellId, 'cell::id');
  assert.equal(entry.toolCallId, 'cell::id::hr-1');
  const cellDigest = executionDigest({ capability: CAPABILITIES.WRITE_FILE, request: { path: 'notes.txt' } });
  const intent = store.list().find((record) => record.recordType === 'intent');
  assert.equal(intent.requestDigest, cellDigest);
  const approval = store.list().find((record) => record.recordType === 'approval');
  assert.equal(approval.requestDigest, cellDigest);

  const plainPromise = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'plain.txt' },
    context: { toolCallId: 'call-plain' },
    requireApproval: true
  });
  await waitFor(() => requested(events).length === 2);
  const plain = [...session.pendingApprovals.values()].find((item) => item.cellId === null);
  assert.equal(plain.toolCallId, 'call-plain');
  const plainIntent = store.list().filter((record) => record.recordType === 'intent')
    .find((record) => record.requestDigest === executionDigest({ capability: CAPABILITIES.WRITE_FILE, request: { path: 'plain.txt' } }));
  assert.ok(plainIntent);
  session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: requested(events)[0].payload.requestId,
    approved: true, displayedDigest: requested(events)[0].payload.requestDigest
  }));
  session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: requested(events)[1].payload.requestId,
    approved: false, displayedDigest: requested(events)[1].payload.requestDigest
  }));
  assert.equal(await pendingCell, true);
  assert.equal(await plainPromise, false);
});

test('one pending approval per cell; the second card waits for approve, decline, and TTL', async () => {
  for (const mode of ['approve', 'decline', 'ttl']) {
    const { session, events } = harness({ ttlMs: mode === 'ttl' ? 80 : 120_000 });
    const first = session.requestApproval({
      capability: CAPABILITIES.WRITE_FILE,
      request: { path: 'a.txt' },
      context: cellContext('cell-1', 1),
      requireApproval: true
    });
    await waitFor(() => requested(events).length === 1);
    const second = session.requestApproval({
      capability: CAPABILITIES.WRITE_FILE,
      request: { path: 'b.txt' },
      context: cellContext('cell-1', 2),
      requireApproval: true
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(requested(events).length, 1);
    assert.equal(session.pendingApprovals.size, 1);
    if (mode === 'approve') {
      const card = requested(events)[0].payload;
      session.handleLine(JSON.stringify({
        type: 'approval_response', requestId: card.requestId, approved: true, displayedDigest: card.requestDigest
      }));
    } else if (mode === 'decline') {
      const card = requested(events)[0].payload;
      session.handleLine(JSON.stringify({
        type: 'approval_response', requestId: card.requestId, approved: false, displayedDigest: card.requestDigest
      }));
    }
    const keepalive = setInterval(() => {}, 20);
    try {
      await first;
    } finally {
      clearInterval(keepalive);
    }
    await waitFor(() => requested(events).length === 2);
    const card = requested(events)[1].payload;
    session.handleLine(JSON.stringify({
      type: 'approval_response', requestId: card.requestId, approved: true, displayedDigest: card.requestDigest
    }));
    assert.equal(await second, true);
  }
});

test('queued cell approval TTL starts when the gate admits, not when the waiter enqueues', async () => {
  let clock = 1_000_000;
  const ttlMs = 120_000;
  const { session, events, store } = harness({ ttlMs, now: () => clock });
  const first = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'a.txt' },
    context: cellContext('cell-1', 1),
    requireApproval: true
  });
  await waitFor(() => requested(events).length === 1);
  const firstCard = requested(events)[0].payload;
  assert.equal(firstCard.approvalExpiresAt, clock + ttlMs);

  const second = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'b.txt' },
    context: cellContext('cell-1', 2),
    requireApproval: true
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(requested(events).length, 1);
  const enqueuedAt = clock;
  clock += ttlMs + 50_000;

  session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: firstCard.requestId, approved: true, displayedDigest: firstCard.requestDigest
  }));
  assert.equal(await first, true);
  await waitFor(() => requested(events).length === 2);
  const secondCard = requested(events)[1].payload;
  assert.equal(secondCard.approvalExpiresAt, clock + ttlMs);
  assert.ok(secondCard.approvalExpiresAt > clock);
  assert.notEqual(secondCard.approvalExpiresAt, enqueuedAt + ttlMs);
  const secondApproval = store.list().filter((record) => record.recordType === 'approval')
    .find((record) => record.expiresAt === secondCard.approvalExpiresAt);
  assert.ok(secondApproval);
  assert.equal(secondApproval.expiresAt, clock + ttlMs);

  session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: secondCard.requestId, approved: true, displayedDigest: secondCard.requestDigest
  }));
  assert.equal(await second, true);
});

test('batchGranted items skip the gate and non-cell approvals do not wait', async () => {
  const { session, events } = harness();
  const holder = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'hold.txt' },
    context: cellContext('cell-1', 1),
    requireApproval: true
  });
  await waitFor(() => requested(events).length === 1);
  const granted = await Promise.race([
    session.requestApproval({
      capability: CAPABILITIES.WRITE_FILE,
      request: { path: 'item.txt', content: 'x' },
      requireApproval: false,
      context: cellContext('cell-1', 9, {
        kernelEffect: { batchGrant: { consume: () => true } }
      })
    }),
    new Promise((resolve) => setTimeout(() => resolve('deadlock'), 200))
  ]);
  assert.equal(granted, true);
  assert.equal(requested(events).length, 1);
  const other = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'other.txt' },
    context: { toolCallId: 'not-a-cell' },
    requireApproval: true
  });
  await waitFor(() => requested(events).length === 2);
  for (const card of requested(events)) {
    session.handleLine(JSON.stringify({
      type: 'approval_response', requestId: card.payload.requestId, approved: true, displayedDigest: card.payload.requestDigest
    }));
  }
  assert.equal(await holder, true);
  assert.equal(await other, true);
});

test('gate releases on no-live, closed, and throw paths', async () => {
  const closed = harness({ live: false });
  closed.session.gate.cancel('cell-1');
  const closedResult = await closed.session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'x.txt' },
    context: cellContext('cell-1', 1),
    requireApproval: true
  });
  assert.equal(closedResult, false);
  closed.session.reopenCell('cell-1');
  const refused = await closed.session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'y.txt' },
    context: cellContext('cell-1', 2),
    requireApproval: true
  });
  assert.equal(refused, false);
  assert.equal(closed.events.some((event) => event.kind === 'approval.refused'), true);

  const thrown = harness();
  const realCreate = thrown.store.createIntent.bind(thrown.store);
  let calls = 0;
  thrown.store.createIntent = async (...args) => {
    calls += 1;
    if (calls === 1) throw new Error('boom');
    return realCreate(...args);
  };
  const first = await thrown.session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'a.txt' },
    context: cellContext('cell-2', 1),
    requireApproval: true
  });
  assert.equal(first, false);
  const second = thrown.session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'b.txt' },
    context: cellContext('cell-2', 2),
    requireApproval: true
  });
  await waitFor(() => requested(thrown.events).length === 1);
  const card = requested(thrown.events)[0].payload;
  thrown.session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: card.requestId, approved: true, displayedDigest: card.requestDigest
  }));
  assert.equal(await second, true);
});

test('cell end settles the pending approval and rejects queued waiters with no card', async () => {
  const { session, events, store, marks, cellOpSinks } = harness();
  const sink = (id) => ({
    markTerminal(state) { marks.push({ id, state }); },
    onApprovalRequested() {},
    onApprovalSettled(state) { marks.push({ id, settled: state }); }
  });
  cellOpSinks.set('cell-1::hr-1', sink('1'));
  cellOpSinks.set('cell-1::hr-2', sink('2'));
  const first = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'a.txt' },
    context: cellContext('cell-1', 1),
    requireApproval: true
  });
  await waitFor(() => requested(events).length === 1);
  const intentsAtQueue = store.list().filter((record) => record.recordType === 'intent').length;
  const second = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'b.txt' },
    context: cellContext('cell-1', 2),
    requireApproval: true
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await session.cancelCell('cell-1');
  assert.equal(await first, false);
  assert.equal(await second, false);
  assert.equal(store.list().filter((record) => record.recordType === 'intent').length, intentsAtQueue);
  assert.equal(requested(events).length, 1);
  assert.equal(events.some((event) => event.kind === 'approval.resolved' && event.payload.state === 'CANCELLED'), true);
  assert.equal(events.some((event) => event.kind === 'approval.expired'), false);
  assert.equal(events.some((event) => event.kind === 'approval.refused'), false);
  assert.equal(marks.some((mark) => mark.id === '2' && mark.state === 'CANCELLED'), true);
  const approval = store.list().find((record) => record.recordType === 'approval');
  assert.equal(approval.state, 'CANCELLED');
  assert.equal(approval.transition.metadata.reason, 'CELL_ENDED_BEFORE_DECISION');
  const intent = store.list().find((record) => record.recordType === 'intent');
  assert.equal(intent.state, 'REJECTED');
  assert.equal(intent.transition.metadata.reason, 'CELL_ENDED_BEFORE_DECISION');
});

test('settlement race: one winner, mismatched digest does not settle, catch keeps the promise', async () => {
  const { session, events, store, approvalContexts } = harness();
  let resolveOrder = [];
  const pendingPromise = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'a.txt' },
    context: cellContext('cell-1', 1),
    requireApproval: true,
  });
  await waitFor(() => requested(events).length === 1);
  const card = requested(events)[0].payload;
  const pending = session.pendingApprovals.get(card.requestId);
  const original = pending.resolve;
  pending.resolve = (value) => {
    resolveOrder.push(approvalContexts.has(pending.requestDigest) ? 'present' : 'gone');
    return original(value);
  };
  session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: card.requestId, approved: true, displayedDigest: 'sha256:nope'
  }));
  assert.equal(session.pendingApprovals.has(card.requestId), true);
  assert.equal(pending.settled, false);
  await session.cancelCell('cell-1');
  session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: card.requestId, approved: true, displayedDigest: card.requestDigest
  }));
  assert.equal(await pendingPromise, false);
  assert.deepEqual(resolveOrder, ['gone']);
  assert.equal(approvalContexts.size, 0);
  assert.equal(store.get(store.list().find((record) => record.recordType === 'approval').recordId).state, 'CANCELLED');
  assert.equal(events.filter((event) => event.kind === 'approval.resolved').length, 1);

  const raced = harness();
  const again = raced.session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'b.txt' },
    context: cellContext('cell-9', 1),
    requireApproval: true
  });
  await waitFor(() => requested(raced.events).length === 1);
  const card2 = requested(raced.events)[0].payload;
  raced.session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: card2.requestId, approved: false, displayedDigest: card2.requestDigest
  }));
  await raced.session.cancelCell('cell-9');
  assert.equal(await again, false);
  assert.equal(raced.events.filter((event) => event.kind === 'approval.resolved' && event.payload.state === 'DECLINED').length, 1);
  assert.equal(raced.events.some((event) => event.payload?.state === 'CANCELLED'), false);
});

test('catch with settled returns the existing promise', async () => {
  const { session } = harness({
    hooks: {
      afterClaimableInsert({ pending }) {
        pending.settled = true;
        throw new Error('after insert');
      }
    }
  });
  const pending = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'a.txt' },
    context: cellContext('cell-1', 1),
    requireApproval: true
  });
  const winner = await Promise.race([
    pending.then(() => 'resolved'),
    new Promise((resolve) => setTimeout(() => resolve('pending'), 40))
  ]);
  assert.equal(winner, 'pending');
});

test('setup close rolls back this call and emits no approval.requested, refused, or expired', async () => {
  for (const label of ['createIntent', 'coordinator', 'audit', 'noLiveDeclined', 'noLiveRejected', 'beforeRefused']) {
    const live = !label.startsWith('noLive') && label !== 'beforeRefused';
    const { session, events, store, marks, cellOpSinks } = harness({
      live,
      hooks: {
        afterAwait(name) {
          if (name === label) session.gate.cancel('cell-1');
        }
      }
    });
    cellOpSinks.set('cell-1::hr-1', {
      markTerminal(state) { marks.push(state); },
      onApprovalRequested() {},
      onApprovalSettled() {}
    });
    const result = await session.requestApproval({
      capability: CAPABILITIES.WRITE_FILE,
      request: { path: 'a.txt' },
      context: cellContext('cell-1', 1),
      requireApproval: true
    });
    assert.equal(result, false, label);
    assert.equal(events.some((event) => event.kind === 'approval.requested'), false, label);
    assert.equal(events.some((event) => event.kind === 'approval.refused'), false, label);
    assert.equal(events.some((event) => event.kind === 'approval.expired'), false, label);
    assert.equal(marks.includes('CANCELLED'), true, label);
    for (const record of store.list()) {
      if (record.recordType === 'intent') {
        assert.ok(['REJECTED', 'DECLINED'].includes(record.state) || record.state === 'REJECTED', `${label} ${record.state}`);
        assert.equal(record.state, 'REJECTED', label);
      }
      if (record.recordType === 'approval' && label !== 'noLiveDeclined' && label !== 'noLiveRejected' && label !== 'beforeRefused') {
        assert.equal(record.state, 'CANCELLED', label);
      }
      if (record.recordType === 'approval' && (label === 'noLiveDeclined' || label === 'noLiveRejected' || label === 'beforeRefused')) {
        assert.equal(record.state, 'DECLINED', label);
      }
    }
  }
});

test('coordinator hold, cell-end injection, and VERIFYING after release', async () => {
  const seen = [];
  const { session, real, events } = harness({
    coordinatorInject: async (next) => {
      seen.push({ next, holds: session.holds.n, state: real.state, pending: session.pendingApprovals.size });
      if (next === 'WAITING_APPROVAL') {
        session.gate.cancel('cell-hold');
        await session.settleCellEnd('cell-hold');
        assert.equal(real.state, 'WAITING_APPROVAL');
      }
    }
  });
  const result = await session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'a.txt' },
    context: cellContext('cell-hold', 1),
    requireApproval: true
  });
  assert.equal(result, false);
  assert.equal(seen[0].holds >= 1, true);
  assert.equal(seen[0].pending, 0);
  assert.equal(real.state, 'EXECUTING');
  assert.equal(session.holds.n, 0);
  assert.equal(events.some((event) => event.kind === 'approval.requested'), false);
  real.transition('VERIFYING');
  assert.equal(real.state, 'VERIFYING');
});

test('cell-end between flush and insert does not release, and a non-cell pending approval stays WAITING_APPROVAL', async () => {
  const { session, real, events } = harness({
    hooks: {
      async afterAwait(label) {
        if (label !== 'audit') return;
        assert.equal(real.state, 'WAITING_APPROVAL');
        assert.equal(session.pendingApprovals.size, 0);
        session.gate.cancel('cell-1');
        await session.settleCellEnd('cell-1');
        assert.equal(real.state, 'WAITING_APPROVAL');
      }
    }
  });
  const result = await session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'a.txt' },
    context: cellContext('cell-1', 1),
    requireApproval: true
  });
  assert.equal(result, false);
  assert.equal(real.state, 'EXECUTING');
  assert.equal(session.holds.n, 0);
  real.transition('VERIFYING');

  const shared = harness();
  const nonCell = shared.session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'plain.txt' },
    context: { toolCallId: 'plain' },
    requireApproval: true
  });
  await waitFor(() => requested(shared.events).length === 1);
  const cell = shared.session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'cell.txt' },
    context: cellContext('cell-2', 1),
    requireApproval: true
  });
  await waitFor(() => requested(shared.events).length === 2);
  assert.equal(shared.real.state, 'WAITING_APPROVAL');
  await shared.session.cancelCell('cell-2');
  assert.equal(await cell, false);
  assert.equal(shared.real.state, 'WAITING_APPROVAL');
  assert.equal(shared.session.holds.n, 0);
  const card = requested(shared.events)[0].payload;
  shared.session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: card.requestId, approved: true, displayedDigest: card.requestDigest
  }));
  assert.equal(await nonCell, true);
  assert.equal(shared.session.holds.n, 0);
});

test('already EXECUTING is not transitioned, and a throwing release still finishes cell-end', async () => {
  let throwRelease = false;
  const calls = [];
  const { session, real, events, store, approvalContexts } = harness({
    coordinatorInject: async (next) => {
      calls.push(next);
      if (throwRelease && next === 'EXECUTING') throw new Error('flush failed');
    }
  });
  const pending = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'a.txt' },
    context: cellContext('cell-1', 1),
    requireApproval: true
  });
  await waitFor(() => requested(events).length === 1);
  throwRelease = true;
  await session.cancelCell('cell-1');
  assert.equal(await pending, false);
  assert.equal(calls.includes('EXECUTING'), true);
  assert.equal(real.state, 'EXECUTING');
  assert.equal(session.holds.n, 0);
  assert.equal(events.some((event) => event.kind === 'approval.resolved' && event.payload.state === 'CANCELLED'), true);
  assert.equal(approvalContexts.size, 0);
  real.transition('VERIFYING');
  assert.equal(store.list().find((record) => record.recordType === 'approval').state, 'CANCELLED');

  const later = [];
  const idle = harness({
    coordinatorInject: async (next) => { later.push(next); }
  });
  const waiting = idle.session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'b.txt' },
    context: cellContext('cell-3', 1),
    requireApproval: true
  });
  await waitFor(() => requested(idle.events).length === 1);
  const card = requested(idle.events)[0].payload;
  idle.session.handleLine(JSON.stringify({
    type: 'approval_response', requestId: card.requestId, approved: true, displayedDigest: card.requestDigest
  }));
  assert.equal(await waiting, true);
  assert.equal(idle.real.state, 'EXECUTING');
  later.length = 0;
  await idle.session.cancelCell('cell-3');
  assert.equal(later.includes('EXECUTING'), false);
  assert.equal(idle.real.state, 'EXECUTING');
  idle.real.transition('VERIFYING');
});
