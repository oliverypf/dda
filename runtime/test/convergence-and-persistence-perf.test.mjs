import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { AgentDecisionTrace } from '../src/decision-trace.mjs';
import { createGitAuditStore } from '../src/git-audit-store.mjs';
import { createExecutionStateStore } from '../src/execution-state-store.mjs';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { ReadonlyWorkspace, readonlyWorkspacePlugin } from '../src/plugins/workspace-readonly.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { createReadonlyToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { FULL_ACCESS_SYSTEM_INSTRUCTION, WORKSPACE_SYSTEM_INSTRUCTION } from '../src/access-mode-instructions.mjs';

const decisionInput = (overrides = {}) => ({
  runId: 'run-perf-1',
  stepId: 'step-1',
  agentInstanceId: 'agent-1',
  role: 'executor',
  roleContextId: 'role-context-1',
  bindingSnapshotId: 'binding-1',
  decisionType: 'SELECT_NEXT_STEP',
  objectiveRef: 'objective-1',
  constraintSnapshotId: 'constraints-1',
  featureSnapshotId: 'features-1',
  evidenceRefs: [{ evidenceId: 'event-1', eventId: 'event-1', evidenceType: 'verifier', stance: 'SUPPORTS', freshnessAtMs: 10 }],
  assumptions: [],
  options: [
    { optionId: 'option-read', actionKind: 'WORKSPACE_READ', summary: 'Read data', evidenceRefs: ['event-1'], requiredCapabilityIds: ['workspace.read'], riskCodes: [], rejectionReasonCodes: [] }
  ],
  selectedOptionId: 'option-read',
  decisionSummary: 'Read candidate data source.',
  selectionCriteria: ['evidence-coverage'],
  reasonCodes: ['NEXT_STEP_REQUIRED'],
  uncertaintyCodes: [],
  expectedOutcome: { successCriteriaRefs: ['criterion-1'], predictedOutcomeCode: 'EVIDENCE_AVAILABLE', predictedProgress: 0.2, predictedRiskCodes: [] },
  outputRefs: ['step-1'],
  sensitivity: 'INTERNAL',
  ...overrides
});

test('AgentDecisionTrace defers JSON mirror writes when eventStore is authoritative and flushes compact JSON once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-trace-defer-'));
  try {
    const dbPath = join(dir, 'hmcodex.db');
    const jsonPath = join(dir, 'decision-trace.json');
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trace = new AgentDecisionTrace({ storagePath: jsonPath, eventStore, runId: 'run-perf-1' });

    const d = await trace.propose(decisionInput());
    await trace.commit(d.decisionId);
    await trace.linkOutcome(d.decisionId, { status: 'SUCCEEDED', sourceType: 'coordinator', sourceId: 'coord-1' });

    // SQLite already has all 3 durable events immediately.
    const durable = await eventStore.list({ runId: 'run-perf-1' });
    assert.equal(durable.length, 3);
    // Legacy JSON mirror has not been written yet during the run.
    await assert.rejects(() => stat(jsonPath), { code: 'ENOENT' });

    await trace.flush();
    const raw = await readFile(jsonPath, 'utf8');
    // Compact single-line JSON (no 2-space pretty indentation).
    assert.equal(raw.trim().includes('\n'), false);
    const parsed = JSON.parse(raw);
    assert.equal(parsed.decisions.length, 1);
    assert.equal(parsed.outcomes.length, 1);
    assert.equal(parsed.events.length, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('GitAuditStore defers JSON persistence until flush and bounds live checkpoints while retaining current run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-git-audit-defer-'));
  try {
    const auditPath = join(dir, 'git-audit.json');
    const store = createGitAuditStore({
      storagePath: auditPath,
      deferPersist: true,
      currentRunId: 'run-current',
      maxLiveCheckpoints: 3
    });

    for (let i = 0; i < 4; i += 1) {
      await store.append({ runId: 'run-old', checkpointKind: 'OBSERVATION', observation: { observedAtMs: i } });
    }
    await store.append({ runId: 'run-current', checkpointKind: 'ACTION_EXECUTED', observation: { observedAtMs: 100 } });
    await store.append({ runId: 'run-current', checkpointKind: 'RUN_COMPLETED', observation: { observedAtMs: 101 } });

    // Not written before flush when deferPersist is enabled.
    await assert.rejects(() => stat(auditPath), { code: 'ENOENT' });

    await store.flush();
    const raw = await readFile(auditPath, 'utf8');
    assert.equal(raw.trim().includes('\n'), false);
    const parsed = JSON.parse(raw);
    assert.equal(parsed.checkpoints.length, 3);
    assert.equal(parsed.checkpoints.filter((c) => c.runId === 'run-current').length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ExecutionStateStore coalesces intermediate JSON mirror writes when eventStore is active and flushes cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-exec-defer-'));
  try {
    const dbPath = join(dir, 'hmcodex.db');
    const jsonPath = join(dir, 'execution.json');
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const store = createExecutionStateStore({ storagePath: jsonPath, eventStore });

    const intent = await store.createIntent({ runId: 'run-exec', capability: 'shell.execute', request: { command: 'node' } });
    await store.transition(intent.recordId, 'SAFETY_EVALUATING');

    // SQLite durably recorded both transitions.
    assert.equal((await eventStore.list({ runId: 'run-exec' })).length, 2);
    // Intermediate PROPOSED / SAFETY_EVALUATING did not touch JSON mirror yet.
    await assert.rejects(() => stat(jsonPath), { code: 'ENOENT' });

    // Boundary state WAITING_APPROVAL persists immediately in compact JSON.
    await store.transition(intent.recordId, 'WAITING_APPROVAL');
    const raw = await readFile(jsonPath, 'utf8');
    assert.equal(raw.trim().includes('\n'), false);
    assert.equal(JSON.parse(raw).records[0].state, 'WAITING_APPROVAL');

    const approval = await store.createApproval({
      runId: 'run-exec',
      intentId: intent.recordId,
      capability: 'shell.execute',
      requestDigest: intent.requestDigest,
      displayedDigest: intent.requestDigest
    });
    await store.transition(approval.recordId, 'PRESENTED');
    await store.transition(approval.recordId, 'APPROVED');
    await store.transition(intent.recordId, 'APPROVED');
    await store.transition(intent.recordId, 'EXECUTING');
    const lease = await store.createLease({
      runId: 'run-exec',
      intentId: intent.recordId,
      approvalId: approval.recordId,
      capability: 'shell.execute',
      requestDigest: intent.requestDigest,
      commands: ['node'],
      expiresAt: Date.now() + 30_000
    });
    const mtimeBeforeActive = (await stat(jsonPath)).mtimeMs;
    await store.transition(lease.recordId, 'ACTIVE');
    // Transient ACTIVE does not trigger an immediate JSON rewrite when SQLite is durable.
    assert.equal((await stat(jsonPath)).mtimeMs, mtimeBeforeActive);
    assert.equal(JSON.parse(await readFile(jsonPath, 'utf8')).records.some((r) => r.recordId === lease.recordId), false);

    // Crash-recovery boundary CONSUMING writes immediately so hard-kill recovery sees the live lease.
    await store.claimLease(lease.recordId, { requestDigest: intent.requestDigest, operationId: intent.operationId });
    const afterClaim = JSON.parse(await readFile(jsonPath, 'utf8'));
    assert.equal(afterClaim.records.find((r) => r.recordId === lease.recordId)?.state, 'CONSUMING');

    // Transient CONSUMED defers until COMPLETED (or flush) immediately afterward.
    await store.completeLease(lease.recordId, { ok: true });
    assert.equal(JSON.parse(await readFile(jsonPath, 'utf8')).records.find((r) => r.recordId === lease.recordId)?.state, 'CONSUMING');

    await store.transition(intent.recordId, 'COMPLETED');
    const afterComplete = JSON.parse(await readFile(jsonPath, 'utf8'));
    assert.equal(afterComplete.records.find((r) => r.recordId === lease.recordId)?.state, 'CONSUMED');
    assert.equal(afterComplete.records.find((r) => r.recordId === intent.recordId)?.state, 'COMPLETED');

    await store.flush();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ReadonlyWorkspace.grep reports explicit skip diagnostics for oversized and binary/control files without leaking secrets', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-grep-skip-'));
  try {
    await writeFile(join(dir, 'big.log'), 'a'.repeat(2 * 1024 * 1024 + 128), 'utf8');
    await writeFile(join(dir, 'ctrl.log'), Buffer.from([0x61, 0x00, 0x62, 0x0a]));
    await writeFile(join(dir, '.env'), 'API_KEY=secret\n', 'utf8');
    await writeFile(join(dir, 'ok.txt'), 'hello world\n', 'utf8');

    const ws = new ReadonlyWorkspace(dir);

    const bigRes = await ws.grep({ query: 'a', path: 'big.log' });
    assert.equal(bigRes.filesScanned, 0);
    assert.equal(bigRes.skippedCounts.tooLarge, 1);
    assert.equal(bigRes.skippedFiles[0].reason, 'FILE_TOO_LARGE');
    assert.match(bigRes.hint, /skipped by workspace\.grep/);

    const ctrlRes = await ws.grep({ query: 'a', path: 'ctrl.log' });
    assert.equal(ctrlRes.filesScanned, 0);
    assert.equal(ctrlRes.skippedCounts.binaryOrControl, 1);
    assert.equal(ctrlRes.skippedFiles[0].reason, 'BINARY_OR_CONTROL_CHARS');
    assert.match(ctrlRes.hint, /skipped by workspace\.grep/);

    // Directory scan still hides sensitive files completely (no entry in skippedFiles).
    const dirScan = await ws.grep({ query: 'API_KEY' });
    assert.equal(dirScan.matchCount, 0);
    assert.equal(dirScan.skippedFiles.some((f) => f.path.includes('.env')), false);

    // Clean hit returns no extra skip noise.
    const okRes = await ws.grep({ query: 'hello', path: 'ok.txt' });
    assert.equal(okRes.matchCount, 1);
    assert.equal(okRes.skippedFiles, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('taskRunner injects cache-stable Runtime environment header and convergence instructions', async () => {
  for (const text of [FULL_ACCESS_SYSTEM_INSTRUCTION, WORKSPACE_SYSTEM_INSTRUCTION]) {
    assert.match(text, /Runtime environment header/);
    assert.match(text, /single concise read-only node -e script/);
    assert.match(text, /authoritative primary data source/);
  }

  const dir = await mkdtemp(join(tmpdir(), 'dda-runner-env-'));
  try {
    await writeFile(join(dir, 'README.md'), '# hello\n', 'utf8');
    const ws = new ReadonlyWorkspace(dir);
    const registry = createReadonlyToolRegistry(ws);
    const snapshot = await ws.snapshot();
    const requests = [];
    const modelProvider = {
      provider: 'fixture',
      model: 'fixture-model',
      async *stream(req) {
        requests.push(req);
        yield { type: 'text-delta', text: 'done' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    };
    const root = new Context();
    await root.plugin(readonlyWorkspacePlugin(ws));
    await root.plugin(toolRegistryPlugin(registry));
    await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', modelProvider)));
    await root.plugin(taskRunnerPlugin);
    try {
      await root.taskRunner.run({
        prompt: 'Check today stats',
        workspace: snapshot,
        modelProvider,
        filesystemAccess: 'USER_FILESYSTEM'
      });
    } finally {
      await root.fiber.dispose();
    }
    assert.equal(requests.length, 1);
    const joinedMessages = requests[0].messages
      .flatMap((m) => (m.content ?? []).map((b) => b.text ?? ''))
      .join('\n');
    assert.match(joinedMessages, /Runtime environment: localDate=\d{4}-\d{2}-\d{2} timezone=.+ platform=.+ node=v\d+/);
    assert.match(joinedMessages, /nodeSqlite=(yes|no)/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
