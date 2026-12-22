import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import {
  arg,
  argValue,
  argValuesAll,
  currentArgs,
  currentCommand,
  currentEventOutput,
  hasFlag,
  isInProcessCliContext,
  positionalOperation,
  runWithCliContext,
  writeStdout
} from '../src/host/cli-args-and-commands.mjs';
import { dispatchHostCommand, IN_PROCESS_SAFE_COMMANDS, isInProcessSafeCommand } from '../src/host/command-dispatcher.mjs';
import { buildHostProtectedPaths } from '../src/host/task-workspace-wiring.mjs';
import { createTaskGitAudit } from '../src/host/task-git-audit.mjs';
import { createTaskDecisionRecorder } from '../src/host/task-decision-recorder.mjs';
import { createRecoveryTelemetryHooks, createTaskRunnerEventHook } from '../src/host/task-runner-hooks.mjs';

test('runWithCliContext isolates argv, flags, positional args, and stdout without mutating process.argv', async () => {
  const originalArgv = [...process.argv];
  assert.equal(isInProcessCliContext(), false);

  const captured = [];
  const res = await runWithCliContext({
    command: 'thread',
    args: ['get', '--thread-id', 'thr-42', '--resume', '--image=a.png', '--image', 'b.png', '--events', 'stdout'],
    onStdout: (chunk) => captured.push(chunk)
  }, async () => {
    assert.equal(isInProcessCliContext(), true);
    assert.equal(currentCommand(), 'thread');
    assert.equal(positionalOperation('list'), 'get');
    assert.equal(argValue('--thread-id'), 'thr-42');
    assert.equal(arg('--missing', 'fallback'), 'fallback');
    assert.equal(hasFlag('--resume'), true);
    assert.equal(hasFlag('--defer-workspace'), false);
    assert.deepEqual(argValuesAll('--image'), ['a.png', 'b.png']);
    assert.equal(currentEventOutput(), 'stdout');
    assert.equal(currentArgs()[0], 'get');
    writeStdout('hello\n');
    return 'ok';
  });

  assert.equal(res, 'ok');
  assert.deepEqual(captured, ['hello\n']);
  assert.deepEqual(process.argv, originalArgv);
  assert.equal(isInProcessCliContext(), false);
});

test('dispatchHostCommand runs read-only commands in-process and keeps task/supervise outside safe set', async () => {
  assert.equal(isInProcessSafeCommand('health'), true);
  assert.equal(isInProcessSafeCommand('support-info'), true);
  assert.equal(isInProcessSafeCommand('task'), false);
  assert.equal(isInProcessSafeCommand('supervise'), false);
  assert.ok(IN_PROCESS_SAFE_COMMANDS.has('dashboard'));

  const info = await dispatchHostCommand('support-info', { args: [] });
  assert.equal(info.ok, true);
  assert.equal(info.schemaVersion, '1.0');

  const health = await dispatchHostCommand('health', { args: [] });
  assert.equal(health.ok, true);
  assert.equal(health.runtime.platform, process.platform);
});

test('buildHostProtectedPaths protects host config files, runtime stores, and WAL/SHM locks', () => {
  const storePath = resolve('/tmp/demo/hmcodex.db');
  const { hostReadProtectedPaths, hostProtectedPaths } = buildHostProtectedPaths({
    requestedWorkspace: resolve('/tmp/project'),
    runtimeStorePaths: [storePath],
    env: { LOCALAPPDATA: resolve('/tmp/localappdata') }
  });
  assert.ok(hostReadProtectedPaths.includes(storePath));
  assert.ok(hostReadProtectedPaths.includes(`${storePath}-wal`));
  assert.ok(hostReadProtectedPaths.includes(`${storePath}-shm`));
  assert.ok(hostReadProtectedPaths.includes(`${storePath}.lock`));
  assert.ok(hostProtectedPaths.some((p) => p.endsWith(join('dda', 'desktop-builds'))));
});

test('createTaskGitAudit skips checkpoint when workspace is deferred and unbound', async () => {
  const appended = [];
  const audit = createTaskGitAudit({
    runId: 'run-1',
    getWorkspaceRoot: () => '',
    isDeferredWorkspace: () => true,
    gitAudit: { load: async () => {}, append: async () => ({}) },
    trajectory: { append: async (ev) => { appended.push(ev); return { eventId: 'ev-1', sequence: 1, recordDigest: 'sha256:' + '0'.repeat(64) }; } }
  });
  const skipped = await audit.appendGitAuditCheckpoint('RUN_STARTED');
  assert.deepEqual(skipped, {});
  assert.equal(appended.length, 0);

  await audit.appendActionEvent('ActionAuthorized', { capability: 'file.write' });
  assert.equal(appended.length, 1);
  assert.equal(appended[0].kind, 'ActionAuthorized');
});

test('createTaskDecisionRecorder links events and records decisions cleanly', async () => {
  const committed = [];
  const recorder = createTaskDecisionRecorder({
    runId: 'run-dec-1',
    decisionTrace: {
      propose: async (payload) => ({ decisionId: `dec-${payload.stepId}` }),
      commit: async (id) => { committed.push(id); }
    },
    trajectory: { list: async () => [{ eventId: 'e1', sequence: 1, kind: 'ToolInvocationCompleted', atMs: 100 }] },
    modelEgressLedger: { hasDurableSink: false, record: (entries) => entries },
    getModelRegistry: () => undefined,
    getModelConfig: () => ({ baseURL: 'https://api.example.com/v1' }),
    getFinalVerificationDecision: () => undefined,
    logger: { error() {} }
  });

  recorder.setDecisionSnapshot('feature', { a: 1 });
  const ev = await recorder.collectDecisionEvidence({ kinds: ['ToolInvocationCompleted'] });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].eventId, 'e1');

  const dec = await recorder.recordDecision({
    stepId: 'step-1',
    role: 'host',
    roleContextId: 'ctx-1',
    decisionType: 'TEST',
    summary: 'test decision',
    actionKind: 'TEST'
  });
  assert.equal(dec.decisionId, 'dec-step-1');
  assert.deepEqual(committed, ['dec-step-1']);
  assert.deepEqual(recorder.decisionIds, ['dec-step-1']);

  recorder.linkDecisionEvent(dec, { eventId: 'e1' });
  assert.deepEqual(recorder.decisionProducedEvents.get('dec-step-1'), ['e1']);
});

test('createRecoveryTelemetryHooks and createTaskRunnerEventHook project events cleanly', async () => {
  const emitted = [];
  const trajectoryEvents = [];
  const { agentMiss, preflight } = createRecoveryTelemetryHooks({
    harnessProgress: { snapshot: () => ({ writesApplied: 2, successfulWrites: 1, toolResults: 3 }) },
    emitEvent: (kind, payload) => emitted.push({ kind, payload }),
    canWriteInStep: true,
    stepRequiresMutation: true,
    requiresWorkspaceMutation: true
  });
  assert.deepEqual(agentMiss.getWriteCounts(), { writesApplied: 2, successfulWrites: 1 });
  assert.equal(preflight.getRequiresWorkspaceMutation(), true);
  preflight.onIntercept({ writesApplied: 0, interceptOrdinal: 1, toolCount: 3 });
  assert.equal(emitted[0].kind, 'harness.preflight_require_write');

  let text = '';
  let reasoning = '';
  const actions = [{ id: 'c1', name: 'workspace.read' }];
  const onEvent = createTaskRunnerEventHook({
    runId: 'run-ev',
    stepId: 'execute',
    attempt: 1,
    verificationActions: actions,
    recordedToolCallRequestIds: new Set(),
    trajectory: { append: async (ev) => trajectoryEvents.push(ev) },
    emitEvent: (kind, payload) => emitted.push({ kind, payload }),
    progressSnapshot: () => ({ toolResults: 1 }),
    appendResponseText: (t) => { text += t; },
    discardResponseText: (n) => { text = text.slice(0, Math.max(0, text.length - n)); },
    appendReasoningText: (t) => { reasoning += t; },
    discardReasoningText: (n) => { reasoning = reasoning.slice(0, Math.max(0, reasoning.length - n)); }
  });

  await onEvent({ kind: 'model.text_delta', round: 1, text: 'hello world' });
  await onEvent({ kind: 'model.reasoning_delta', round: 1, text: 'think' });
  assert.equal(text, 'hello world');
  assert.equal(reasoning, 'think');

  await onEvent({ kind: 'model.stream_retry', round: 1, discardedTextChars: 6, discardedReasoningChars: 5 });
  assert.equal(text, 'hello');
  assert.equal(reasoning, '');

  await onEvent({ kind: 'tool.result', round: 1, id: 'c1', name: 'workspace.read', ok: true, outputDigest: 'sha256:abc' });
  assert.equal(actions[0].state, 'SUCCEEDED');
  assert.equal(actions[0].outputDigest, 'sha256:abc');
  assert.ok(emitted.some((e) => e.kind === 'harness.progress'));
});

test('createTaskGitAudit deduplicates unchanged observation payloads and reuses snapshots for network.request', async (t) => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const workspace = await mkdtemp(join(tmpdir(), 'dda-git-audit-dedup-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const appendedEvents = [];
  const appendedCheckpoints = [];
  let seq = 0;
  const audit = createTaskGitAudit({
    runId: 'run-dedup-1',
    getWorkspaceRoot: () => workspace,
    isDeferredWorkspace: () => false,
    gitAudit: {
      load: async () => {},
      append: async (cp) => { appendedCheckpoints.push(cp); return cp; }
    },
    trajectory: {
      append: async (ev) => {
        seq += 1;
        const stored = { ...ev, eventId: `ev-${seq}`, sequence: seq, recordDigest: `sha256:${String(seq).padStart(64, '0')}` };
        appendedEvents.push(stored);
        return stored;
      }
    }
  });

  const first = await audit.appendGitAuditCheckpoint('RUN_STARTED', { threadId: 'thr-1' });
  assert.ok(first.observation?.observationDigest);
  assert.ok(appendedEvents[0].payload.observation, 'first checkpoint persists full observation');
  assert.ok(appendedCheckpoints[0].observation, 'first audit record persists full observation');

  const req = await audit.appendGitAuditCheckpoint('ACTION_REQUESTED', { operationId: 'op-net-1' }, { capability: 'network.request' });
  const auth = await audit.appendGitAuditCheckpoint('ACTION_AUTHORIZED', { operationId: 'op-net-1' }, { capability: 'network.request' });
  const leased = await audit.appendGitAuditCheckpoint('ACTION_LEASED', { operationId: 'op-net-1' }, { capability: 'network.request' });
  const exec = await audit.appendGitAuditCheckpoint('ACTION_EXECUTED', { operationId: 'op-net-1' }, { capability: 'network.request', ok: true });

  for (const res of [req, auth, leased, exec]) {
    assert.equal(res.observation?.observationDigest, first.observation.observationDigest, 'callers still receive full in-memory observation');
  }
  for (let i = 1; i < appendedEvents.length; i += 1) {
    assert.equal(appendedEvents[i].payload.observation, undefined, `checkpoint #${i} omits duplicate observation blob`);
    assert.equal(appendedEvents[i].payload.observationDigest, first.observation.observationDigest);
    assert.equal(appendedEvents[i].payload.reusedFromEventId, 'ev-1');
    assert.equal(appendedCheckpoints[i].observation, undefined);
    assert.equal(appendedCheckpoints[i].observationDigest, first.observation.observationDigest);
  }
});

test('createTaskGitAudit reuses post-action snapshot for immediate ACTION_OBSERVATION_DEGRADED and clean RUN_COMPLETED', async (t) => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const workspace = await mkdtemp(join(tmpdir(), 'dda-git-audit-post-reuse-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  execFileSync('git', ['init'], { cwd: workspace, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: workspace, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: workspace, stdio: 'ignore' });
  await writeFile(join(workspace, 'a.txt'), 'v1\n', 'utf8');
  execFileSync('git', ['add', 'a.txt'], { cwd: workspace, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: workspace, stdio: 'ignore' });

  const appendedEvents = [];
  let seq = 0;
  const audit = createTaskGitAudit({
    runId: 'run-post-reuse-1',
    getWorkspaceRoot: () => workspace,
    isDeferredWorkspace: () => false,
    gitAudit: {
      load: async () => {},
      append: async (cp) => cp
    },
    trajectory: {
      append: async (ev) => {
        seq += 1;
        const stored = { ...ev, eventId: `ev-${seq}`, sequence: seq, recordDigest: `sha256:${String(seq).padStart(64, '0')}` };
        appendedEvents.push(stored);
        return stored;
      }
    }
  });

  const started = await audit.appendGitAuditCheckpoint('RUN_STARTED', { threadId: 'thr-1' });
  await audit.appendGitAuditCheckpoint('ACTION_REQUESTED', { operationId: 'op-shell-1' }, { capability: 'shell.execute' });
  await audit.appendGitAuditCheckpoint('ACTION_LEASED', { operationId: 'op-shell-1' }, { capability: 'shell.execute' });

  // Mutate workspace during action execution so ACTION_EXECUTED must capture a new snapshot.
  await writeFile(join(workspace, 'a.txt'), 'v2\n', 'utf8');
  const executed = await audit.appendGitAuditCheckpoint('ACTION_EXECUTED', { operationId: 'op-shell-1' }, { capability: 'shell.execute', ok: true });
  assert.notEqual(executed.observation.observationDigest, started.observation.observationDigest);

  // Immediate ACTION_OBSERVATION_DEGRADED for the same operationId and clean RUN_COMPLETED reuse the post-action observation.
  const degraded = await audit.appendGitAuditCheckpoint('ACTION_OBSERVATION_DEGRADED', { operationId: 'op-shell-1' }, { capability: 'shell.execute', auditStatus: 'AUDIT_DEGRADED' });
  const completed = await audit.appendGitAuditCheckpoint('RUN_COMPLETED', { threadId: 'thr-1' });
  assert.equal(degraded.observation.observationDigest, executed.observation.observationDigest);
  assert.equal(completed.observation.observationDigest, executed.observation.observationDigest);
  assert.equal(degraded.observation.observedAtMs, executed.observation.observedAtMs);
  assert.equal(completed.observation.observedAtMs, executed.observation.observedAtMs);
});
