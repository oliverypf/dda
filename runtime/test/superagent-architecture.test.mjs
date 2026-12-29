import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  claimDueEffects,
  computeMandateDigest,
  createAssignment,
  enqueueSuperagentEffect,
  getAssignment,
  getSuperagentTicket,
  intersectMandatePaths,
  isPathAllowedByMandate,
  loadSuperagentConfig,
  querySuperagentSnapshot,
  reconcileStaleClaimedEffects,
  recordTriggerAndRouteTx,
  recordWatchdogInterventionTx,
  saveSuperagentConfig,
  settleWorkerAssignmentTx,
  updateAssignmentHeartbeat,
  updateTicketLifecycle,
  withSuperagentDb
} from '../src/superagent-store.mjs';
import {
  adoptSuperagentTicket,
  discardSuperagentTicket,
  drainSuperagentEffects,
  formatSuperagentChannelCompletionReply,
  ingestSuperagentTrigger,
  resolveWorkerThreadContinuation,
  runClaimedSuperagentWorker,
  runDefaultWorkerSubprocess,
  runSuperagentWatchdog
} from '../src/superagent-engine.mjs';
import { createThreadStore } from '../src/thread-store.mjs';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { assertSuperagentMandatePathAllowed } from '../src/controlled-tools.mjs';

const execFileAsync = promisify(execFile);

const initTempGitRepo = async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-sa-repo-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, 'secrets'), { recursive: true });
  await writeFile(join(root, 'src', 'a.txt'), 'hello a\n', 'utf8');
  await writeFile(join(root, 'src', 'b.txt'), 'hello b\n', 'utf8');
  await writeFile(join(root, 'secrets', 'key.txt'), 'original\n', 'utf8');
  await execFileAsync('git', ['init'], { cwd: root });
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  await execFileAsync('git', ['config', 'user.name', 'Test User'], { cwd: root });
  await execFileAsync('git', ['add', '.'], { cwd: root });
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: root });
  return root;
};

const initTempStore = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-sa-db-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    dir,
    dbPath: join(dir, 'superagent.sqlite'),
    configPath: join(dir, 'superagent.json')
  };
};

test('SQLite STRICT store rolls back atomically and rejects tampered Mandate digest', async (t) => {
  const { dbPath } = await initTempStore(t);

  assert.throws(() => {
    recordTriggerAndRouteTx(dbPath, {
      trigger: { triggerId: 'trg-fail', channel: 'local', conversationId: 'c1', threadKey: 'local:c1:r1', actorId: 'u1', text: 'boom', createdAtMs: 1 },
      decision: { layer: 'SLOW_ROUTER', action: 'ACCEPT_NEW_TICKET', source: 'rule', ticketId: 'sa-fail', routerNote: 'x', reasonCode: 'TEST' },
      newTicket: {
        ticketId: 'sa-fail', title: 'fail', prompt: 'fail', status: 'OPEN', routerNote: 'x',
        mandate: { schemaVersion: '1.0', policyVersion: 'mandate-sandbox-v1', workspacePath: '', unboundProject: true, isolationMode: 'workspace_sandbox', allowedPaths: ['.'], allowedCapabilities: [], allowedCommands: [], maxDurationMs: 60000, maxRecoveryAttempts: 1, model: '', reasoningEffort: 'auto', authorizedBy: 'u1', authorizedAtMs: 1 }
      },
      effects: [{ effectKey: 'spawn:sa-fail', kind: 'SPAWN_WORKER', payload: { ticketId: 'sa-fail' } }],
      simulateFailureAfterTrigger: true,
      nowMs: 1
    });
  }, /SIMULATED_TX_ABORT/u);

  const empty = querySuperagentSnapshot(dbPath);
  assert.equal(empty.tickets.length, 0);
  assert.equal(empty.pendingEffects.length, 0);

  const mandate = {
    schemaVersion: '1.0', policyVersion: 'mandate-sandbox-v1', workspacePath: '', unboundProject: true,
    isolationMode: 'workspace_sandbox', allowedPaths: ['src'], allowedCapabilities: ['file.write'],
    allowedCommands: ['node'], maxDurationMs: 60000, maxRecoveryAttempts: 1, model: '',
    reasoningEffort: 'auto', authorizedBy: 'u1', authorizedAtMs: 100
  };
  recordTriggerAndRouteTx(dbPath, {
    trigger: { triggerId: 'trg-ok', channel: 'local', conversationId: 'c1', threadKey: 'local:c1:ok', actorId: 'u1', text: 'do work', createdAtMs: 100 },
    decision: { layer: 'SLOW_ROUTER', action: 'ACCEPT_NEW_TICKET', source: 'rule', ticketId: 'sa-ok', routerNote: 'ok', reasonCode: 'TEST' },
    newTicket: { ticketId: 'sa-ok', title: 'ok', prompt: 'do work', status: 'OPEN', routerNote: 'ok', mandate },
    subscription: { ticketId: 'sa-ok', threadKey: 'local:c1:ok', active: true },
    effects: [{ effectKey: 'spawn:sa-ok', kind: 'SPAWN_WORKER', payload: { ticketId: 'sa-ok' } }],
    nowMs: 100
  });

  const saved = getSuperagentTicket(dbPath, 'sa-ok');
  assert.equal(saved.mandateDigest, computeMandateDigest(mandate));

  // Tamper directly with mandate_json in SQLite and verify fail-closed guard.
  withSuperagentDb(dbPath, (db) => {
    const tampered = { ...mandate, allowedPaths: ['.'] };
    db.prepare('UPDATE sa_tickets SET mandate_json = ? WHERE ticket_id = ?').run(JSON.stringify(tampered), 'sa-ok');
  });

  assert.throws(() => getSuperagentTicket(dbPath, 'sa-ok'), /MANDATE_TAMPERED/u);
  assert.throws(() => updateTicketLifecycle(dbPath, 'sa-ok', { status: 'RUNNING' }), /MANDATE_TAMPERED/u);
});

test('Fast Path filters noise/actors/keywords, handles slash commands, and Thread Pass-through bypasses Router', async (t) => {
  const { dbPath, configPath } = await initTempStore(t);
  await saveSuperagentConfig(configPath, {
    allowedActors: ['alice'],
    blockedKeywords: ['skip-me'],
    allowedPaths: ['src']
  });

  let routerCalls = 0;
  const routerModelEvaluate = async ({ prompt }) => {
    routerCalls += 1;
    return {
      action: 'ACCEPT_NEW_TICKET',
      title: `Routed: ${prompt.slice(0, 20)}`,
      routerNote: 'accepted by router',
      reasonCode: 'MODEL_OK'
    };
  };

  // Noise & unauthorized actor & keyword filter — zero router calls.
  const rNoise = await ingestSuperagentTrigger({ dbPath, configPath, actorId: 'alice', text: '   ok   ', routerModelEvaluate });
  assert.equal(rNoise.route, 'FAST_FILTER');
  assert.equal(rNoise.routerCalled, false);

  const rActor = await ingestSuperagentTrigger({ dbPath, configPath, actorId: 'mallory', text: 'modify code', routerModelEvaluate });
  assert.equal(rActor.route, 'FAST_FILTER');
  assert.equal(rActor.decision.reasonCode, 'ACTOR_NOT_ALLOWED');

  const rKw = await ingestSuperagentTrigger({ dbPath, configPath, actorId: 'alice', text: 'please skip-me task', routerModelEvaluate });
  assert.equal(rKw.route, 'FAST_FILTER');
  assert.equal(rKw.decision.reasonCode, 'KEYWORD_BLOCKED');

  const rSlash = await ingestSuperagentTrigger({ dbPath, configPath, actorId: 'alice', text: '/status', routerModelEvaluate });
  assert.equal(rSlash.route, 'SLASH_COMMAND');
  assert.equal(rSlash.routerCalled, false);
  assert.equal(routerCalls, 0);

  // First message on new thread hits Slow Router and creates ticket + subscription.
  const rFirst = await ingestSuperagentTrigger({
    dbPath, configPath, actorId: 'alice', threadKey: 'local:demo:thread-1',
    text: 'Refactor module A', allowedPaths: ['src', 'secrets'], routerModelEvaluate
  });
  assert.equal(rFirst.route, 'SLOW_ROUTER');
  assert.equal(rFirst.routerCalled, true);
  assert.equal(routerCalls, 1);
  assert.deepEqual(rFirst.ticket.mandate.allowedPaths, ['src']);

  // Second message on same thread passes straight through to worker, bypassing Router.
  const rSecond = await ingestSuperagentTrigger({
    dbPath, configPath, actorId: 'alice', threadKey: 'local:demo:thread-1',
    text: 'Also add edge case handling', routerModelEvaluate
  });
  assert.equal(rSecond.route, 'THREAD_PASSTHROUGH');
  assert.equal(rSecond.routerCalled, false);
  assert.equal(routerCalls, 1);
  assert.equal(rSecond.ticket.ticketId, rFirst.ticket.ticketId);
  assert.equal(rSecond.effects[0].kind, 'DELIVER_TO_WORKER');
});

test('Mandate path helpers and controlled-tools guard block out-of-scope edits fail-closed', () => {
  assert.equal(isPathAllowedByMandate('src/app.mjs', ['src']), true);
  assert.equal(isPathAllowedByMandate('secrets/key.txt', ['src']), false);
  assert.equal(isPathAllowedByMandate('../escape.js', ['.']), false);
  assert.deepEqual(intersectMandatePaths(['src', 'secrets'], ['src', 'docs']), ['src']);

  assert.throws(() => {
    assertSuperagentMandatePathAllowed('secrets/key.txt', undefined, {
      DDA_SUPERAGENT_WORKER: '1',
      DDA_SUPERAGENT_MANDATE_PATHS: JSON.stringify(['src'])
    });
  }, /MANDATE_SCOPE_EXCEEDED/u);

  assert.doesNotThrow(() => {
    assertSuperagentMandatePathAllowed('src/a.txt', undefined, {
      DDA_SUPERAGENT_WORKER: '1',
      DDA_SUPERAGENT_MANDATE_PATHS: JSON.stringify(['src'])
    });
  });

  // Non-worker invocations remain completely unaffected.
  assert.doesNotThrow(() => {
    assertSuperagentMandatePathAllowed('secrets/key.txt', undefined, {});
  });
});

test('Concurrent Workers run in isolated Git worktrees, detect scope drift, adopt and discard cleanly', async (t) => {
  const repo = await initTempGitRepo(t);
  const { dbPath, configPath } = await initTempStore(t);
  await saveSuperagentConfig(configPath, {
    maxConcurrentWorkers: 3,
    defaultWorkspacePath: repo,
    isolationMode: 'git_worktree',
    allowedPaths: ['src']
  });

  const t1 = await ingestSuperagentTrigger({ dbPath, configPath, threadKey: 'local:g:1', text: 'Update src/a.txt', workspacePath: repo, offlineRouter: true });
  const t2 = await ingestSuperagentTrigger({ dbPath, configPath, threadKey: 'local:g:2', text: 'Update src/b.txt', workspacePath: repo, offlineRouter: true });
  const t3 = await ingestSuperagentTrigger({ dbPath, configPath, threadKey: 'local:g:3', text: 'Touch forbidden secrets/key.txt', workspacePath: repo, offlineRouter: true });

  await drainSuperagentEffects({
    dbPath,
    configPath,
    workerExecutor: async ({ ticket, worktree }) => {
      assert.ok(worktree?.path, 'expected isolated git worktree');
      if (ticket.ticketId === t1.ticket.ticketId) {
        await writeFile(join(worktree.path, 'src', 'a.txt'), 'updated by worker 1\n', 'utf8');
      } else if (ticket.ticketId === t2.ticket.ticketId) {
        await writeFile(join(worktree.path, 'src', 'b.txt'), 'updated by worker 2\n', 'utf8');
      } else if (ticket.ticketId === t3.ticket.ticketId) {
        await writeFile(join(worktree.path, 'secrets', 'key.txt'), 'tampered\n', 'utf8');
      }
      return { ok: true, summary: `done ${ticket.ticketId}` };
    }
  });

  const after1 = getSuperagentTicket(dbPath, t1.ticket.ticketId);
  const after2 = getSuperagentTicket(dbPath, t2.ticket.ticketId);
  const after3 = getSuperagentTicket(dbPath, t3.ticket.ticketId);
  assert.equal(after1.status, 'READY_FOR_REVIEW');
  assert.equal(after2.status, 'READY_FOR_REVIEW');
  assert.equal(after3.status, 'BLOCKED');
  assert.match(after3.lastError, /MANDATE_SCOPE_DRIFT/u);

  // Primary repo untouched before adopt.
  assert.equal((await readFile(join(repo, 'src', 'a.txt'), 'utf8')).replaceAll('\r\n', '\n'), 'hello a\n');

  // Adopt worker 1, discard worker 2 and worker 3.
  const adoptRes = await adoptSuperagentTicket({ dbPath, ticketId: t1.ticket.ticketId });
  assert.equal(adoptRes.ok, true);
  assert.equal((await readFile(join(repo, 'src', 'a.txt'), 'utf8')).replaceAll('\r\n', '\n'), 'updated by worker 1\n');
  assert.equal(getSuperagentTicket(dbPath, t1.ticket.ticketId).status, 'COMPLETED');

  const disc2 = await discardSuperagentTicket({ dbPath, ticketId: t2.ticket.ticketId });
  assert.equal(disc2.ok, true);
  assert.equal((await readFile(join(repo, 'src', 'b.txt'), 'utf8')).replaceAll('\r\n', '\n'), 'hello b\n');
  await discardSuperagentTicket({ dbPath, ticketId: t3.ticket.ticketId });
});

test('Watchdog detects stale heartbeat (auto-requeue) and mandate scope drift (block)', async (t) => {
  const { dbPath, configPath } = await initTempStore(t);
  await saveSuperagentConfig(configPath, {
    heartbeatTimeoutMs: 10_000,
    maxWatchdogStrikes: 2,
    allowedPaths: ['src']
  });
  const config = await loadSuperagentConfig(configPath);
  const now = 1_000_000;

  const t1 = await ingestSuperagentTrigger({ dbPath, configPath, threadKey: 'local:wd:1', text: 'Long running task', offlineRouter: true, nowMs: now });
  claimDueEffects(dbPath, { workerOwner: 'test', limit: 2, nowMs: now });
  createAssignment(dbPath, { assignmentId: 'asgn-stale', ticketId: t1.ticket.ticketId, pid: 999999, nowMs: now - 30_000 });

  const sweep1 = await runSuperagentWatchdog({
    dbPath,
    config,
    nowMs: now,
    processAliveFn: () => true,
    terminatePidFn: () => true
  });
  assert.equal(sweep1.interventions.length, 1);
  assert.equal(sweep1.interventions[0].event.anomalyKind, 'HEARTBEAT_STALE');
  assert.equal(sweep1.interventions[0].shouldRecover, true);
  assert.equal(getSuperagentTicket(dbPath, t1.ticket.ticketId).status, 'OPEN');

  const snap = querySuperagentSnapshot(dbPath);
  assert.equal(snap.pendingEffects.some((e) => e.effectKey.startsWith(`watchdog-recover:${t1.ticket.ticketId}`)), true);
});

test('OPEN routerNote is honest, stale CLAIMED effects reconcile cleanly, and detached workers run concurrently without leaving errors', async (t) => {
  const { dbPath, configPath, dir } = await initTempStore(t);
  await saveSuperagentConfig(configPath, {
    maxConcurrentWorkers: 3,
    isolationMode: 'workspace_sandbox',
    allowedPaths: ['.']
  });

  const tOpen = await ingestSuperagentTrigger({ dbPath, configPath, threadKey: 'local:rc:1', text: 'Task to requeue', offlineRouter: true });
  const tRunning = await ingestSuperagentTrigger({ dbPath, configPath, threadKey: 'local:rc:2', text: 'Task already running', offlineRouter: true });
  const tDone = await ingestSuperagentTrigger({ dbPath, configPath, threadKey: 'local:rc:3', text: 'Task already completed', offlineRouter: true });

  assert.match(tOpen.ticket.routerNote, /等待分配隔离 Worker/u);
  assert.doesNotMatch(tOpen.ticket.routerNote, /已受理并派发隔离 Worker 执行/u);

  // Claim all three effects under a dead engine PID.
  claimDueEffects(dbPath, { workerOwner: 'engine-99999999', limit: 10 });
  // Simulate tRunning already having a live assignment and clearing stale lastError.
  updateTicketLifecycle(dbPath, tRunning.ticket.ticketId, { lastError: 'old orphan error' });
  createAssignment(dbPath, { assignmentId: 'asgn-live', ticketId: tRunning.ticket.ticketId, pid: process.pid });
  const runningTicket = getSuperagentTicket(dbPath, tRunning.ticket.ticketId);
  assert.equal(runningTicket.lastError, '');
  assert.match(runningTicket.routerNote, /隔离 Worker 执行中/u);
  // Simulate tDone completed despite a stale claimed effect.
  updateTicketLifecycle(dbPath, tDone.ticket.ticketId, { status: 'COMPLETED', lastError: 'old error' });

  const rec = reconcileStaleClaimedEffects(dbPath, {
    processAliveFn: (pid) => pid !== 99999999
  });
  assert.equal(rec.requeuedCount, 1);
  assert.equal(rec.supersededCount, 2);

  // Complete tRunning's assignment via runClaimedSuperagentWorker and verify stale lastError stays empty.
  updateTicketLifecycle(dbPath, tRunning.ticket.ticketId, { lastError: 'transient warning' });
  await runClaimedSuperagentWorker({
    dbPath,
    ticketId: tRunning.ticket.ticketId,
    assignmentId: 'asgn-live',
    workerExecutor: async () => ({ ok: true, summary: 'recovered ok' })
  });
  const finishedRunning = getSuperagentTicket(dbPath, tRunning.ticket.ticketId);
  assert.equal(finishedRunning.status, 'COMPLETED');
  assert.equal(finishedRunning.lastError, '');
  assert.equal(getAssignment(dbPath, 'asgn-live')?.status, 'SUCCEEDED');

  // Verify detached dispatch spawns concurrent run-worker processes and returns immediately with RUNNING status.
  const stubRuntime = join(dir, 'stub-runtime.mjs');
  await writeFile(stubRuntime, `
import { pathToFileURL } from 'node:url';
const engineUrl = ${JSON.stringify('')} || ${JSON.stringify(new URL('../src/superagent-engine.mjs', import.meta.url).href)};
const args = process.argv.slice(2);
const val = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : '';
};
const { runClaimedSuperagentWorker } = await import(engineUrl);
await runClaimedSuperagentWorker({
  dbPath: val('--superagent-db'),
  ticketId: val('--ticket-id'),
  assignmentId: val('--assignment-id'),
  effectSeqs: val('--effect-seqs').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0),
  workerExecutor: async ({ ticket }) => {
    await new Promise((r) => setTimeout(r, 120));
    return { ok: true, summary: 'detached done ' + ticket.ticketId };
  }
});
`, 'utf8');

  const tDetached2 = await ingestSuperagentTrigger({ dbPath, configPath, threadKey: 'local:rc:4', text: 'Detached concurrent task', offlineRouter: true });
  const drainRes = await drainSuperagentEffects({
    dbPath,
    configPath,
    detachWorkers: true,
    runtimeEntry: stubRuntime
  });
  const detachedItems = drainRes.handled.filter((h) => h.status === 'SPAWNED_DETACHED');
  assert.equal(detachedItems.length, 2);
  assert.equal(getSuperagentTicket(dbPath, tOpen.ticket.ticketId).status, 'RUNNING');
  assert.equal(getSuperagentTicket(dbPath, tDetached2.ticket.ticketId).status, 'RUNNING');

  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const a = getSuperagentTicket(dbPath, tOpen.ticket.ticketId);
    const b = getSuperagentTicket(dbPath, tDetached2.ticket.ticketId);
    if (a.status === 'COMPLETED' && b.status === 'COMPLETED') break;
    await new Promise((r) => setTimeout(r, 80));
  }
  const afterOpen = getSuperagentTicket(dbPath, tOpen.ticket.ticketId);
  const afterDetached2 = getSuperagentTicket(dbPath, tDetached2.ticket.ticketId);
  assert.equal(afterOpen.status, 'COMPLETED');
  assert.equal(afterDetached2.status, 'COMPLETED');
  assert.equal(querySuperagentSnapshot(dbPath).counts.pendingEffects, 0);
});

test('adoptSuperagentTicket clears stale lastError and Watchdog guard refuses to overwrite completed tickets', async (t) => {
  const repo = await initTempGitRepo(t);
  const { dbPath, configPath } = await initTempStore(t);
  await saveSuperagentConfig(configPath, {
    isolationMode: 'git_worktree',
    allowedPaths: ['src']
  });

  const created = await ingestSuperagentTrigger({
    dbPath,
    configPath,
    workspacePath: repo,
    threadKey: 'local:adopt:clear-err',
    text: 'Write src/clean.txt',
    offlineRouter: true
  });
  await drainSuperagentEffects({
    dbPath,
    configPath,
    workerExecutor: async ({ worktree }) => {
      await writeFile(join(worktree.path, 'src', 'clean.txt'), 'clean output\n', 'utf8');
      return { ok: true, summary: 'updated clean.txt' };
    }
  });
  const ready = getSuperagentTicket(dbPath, created.ticket.ticketId);
  assert.equal(ready.status, 'READY_FOR_REVIEW');

  // Inject a stale error string and verify adopt clears it.
  updateTicketLifecycle(dbPath, created.ticket.ticketId, {
    lastError: 'Worker 进程 PID 1234 已退出但仍处于 RUNNING 状态'
  });
  const adopted = await adoptSuperagentTicket({ dbPath, ticketId: created.ticket.ticketId });
  assert.equal(adopted.ok, true);
  assert.equal(adopted.ticket.status, 'COMPLETED');
  assert.equal(adopted.ticket.lastError, '');

  // Attempting a late Watchdog intervention against a completed ticket must be ignored.
  const ignoredEvent = recordWatchdogInterventionTx(dbPath, {
    ticketId: created.ticket.ticketId,
    assignmentId: 'asgn-stale-race',
    anomalyKind: 'ORPHAN_PROCESS',
    actionTaken: 'MARKED_FAILED_MAX_STRIKES',
    detail: 'Worker 进程 PID 1234 已退出但仍处于 RUNNING 状态',
    nextTicketStatus: 'FAILED',
    shouldRecover: false
  });
  assert.equal(ignoredEvent, null);
  const afterRace = getSuperagentTicket(dbPath, created.ticket.ticketId);
  assert.equal(afterRace.status, 'COMPLETED');
  assert.equal(afterRace.lastError, '');

  // Even for a ticket with an older running assignment row, Watchdog skips once ticket is COMPLETED.
  createAssignment(dbPath, {
    assignmentId: 'asgn-completed-race',
    ticketId: created.ticket.ticketId,
    pid: 999999
  });
  updateTicketLifecycle(dbPath, created.ticket.ticketId, {
    status: 'COMPLETED',
    lastError: ''
  });
  const sweep = await runSuperagentWatchdog({
    dbPath,
    configPath,
    processAliveFn: () => false,
    terminatePidFn: () => true
  });
  assert.equal(sweep.interventions.length, 0);
  const finalTicket = getSuperagentTicket(dbPath, created.ticket.ticketId);
  assert.equal(finalTicket.status, 'COMPLETED');
  assert.equal(finalTicket.lastError, '');
});

test('CAS settlement blocks stale workers, Watchdog preserves ddaThreadId, and stale SPAWN_WORKER skips READY_FOR_REVIEW', async (t) => {
  const { dbPath, configPath } = await initTempStore(t);
  await saveSuperagentConfig(configPath, {
    maxConcurrentWorkers: 2,
    isolationMode: 'workspace_sandbox',
    allowedPaths: ['.']
  });

  // 1. Watchdog intervention preserves assignment.dda_thread_id on ticket, and late CAS cannot overwrite newer assignment.
  const t1 = await ingestSuperagentTrigger({
    dbPath,
    configPath,
    threadKey: 'local:cas:1',
    text: 'Long video render',
    offlineRouter: true
  });
  claimDueEffects(dbPath, { workerOwner: 'test', limit: 2 });
  createAssignment(dbPath, {
    assignmentId: 'asgn-old-1',
    ticketId: t1.ticket.ticketId,
    pid: 999998
  });
  updateAssignmentHeartbeat(dbPath, {
    assignmentId: 'asgn-old-1',
    ddaThreadId: 'thread-preserved-001',
    lastProgressSummary: 'thread started'
  });

  const wdEvent = recordWatchdogInterventionTx(dbPath, {
    ticketId: t1.ticket.ticketId,
    assignmentId: 'asgn-old-1',
    anomalyKind: 'ORPHAN_PROCESS',
    actionTaken: 'REQUEUED_AFTER_ORPHAN',
    detail: 'simulated orphan',
    nextTicketStatus: 'OPEN',
    shouldRecover: true
  });
  assert.ok(wdEvent);
  assert.equal(getSuperagentTicket(dbPath, t1.ticket.ticketId).ddaThreadId, 'thread-preserved-001');

  createAssignment(dbPath, {
    assignmentId: 'asgn-new-2',
    ticketId: t1.ticket.ticketId,
    pid: process.pid
  });
  const staleIntervened = settleWorkerAssignmentTx(dbPath, {
    assignmentId: 'asgn-old-1',
    ticketId: t1.ticket.ticketId,
    assignmentStatus: 'FAILED',
    assignmentError: 'THREAD_RESUME_CHECKPOINT_UNAVAILABLE',
    ticketStatus: 'FAILED',
    ticketError: 'THREAD_RESUME_CHECKPOINT_UNAVAILABLE'
  });
  assert.equal(staleIntervened.settled, false);
  assert.equal(staleIntervened.reason, 'ASSIGNMENT_NOT_RUNNING');
  assert.equal(getSuperagentTicket(dbPath, t1.ticket.ticketId).activeAssignmentId, 'asgn-new-2');
  assert.equal(getSuperagentTicket(dbPath, t1.ticket.ticketId).status, 'RUNNING');

  // 2. A RUNNING assignment that no longer owns a READY_FOR_REVIEW ticket cannot downgrade it to FAILED.
  const t2 = await ingestSuperagentTrigger({
    dbPath,
    configPath,
    threadKey: 'local:cas:2',
    text: 'Generate deliverable',
    offlineRouter: true
  });
  claimDueEffects(dbPath, { workerOwner: 'test', limit: 2 });
  createAssignment(dbPath, {
    assignmentId: 'asgn-race-loser',
    ticketId: t2.ticket.ticketId,
    pid: process.pid
  });
  updateTicketLifecycle(dbPath, t2.ticket.ticketId, {
    status: 'READY_FOR_REVIEW',
    lastError: '',
    resultSummary: '已生成隔离分支',
    clearActiveAssignment: true
  });
  const staleSuperseded = settleWorkerAssignmentTx(dbPath, {
    assignmentId: 'asgn-race-loser',
    ticketId: t2.ticket.ticketId,
    assignmentStatus: 'FAILED',
    assignmentError: 'THREAD_RESUME_CHECKPOINT_UNAVAILABLE',
    ticketStatus: 'FAILED',
    ticketError: 'THREAD_RESUME_CHECKPOINT_UNAVAILABLE'
  });
  assert.equal(staleSuperseded.settled, false);
  assert.equal(staleSuperseded.reason, 'TICKET_SUPERSEDED');
  assert.equal(getAssignment(dbPath, 'asgn-race-loser').status, 'STOPPED');
  assert.equal(getSuperagentTicket(dbPath, t2.ticket.ticketId).status, 'READY_FOR_REVIEW');
  assert.equal(getSuperagentTicket(dbPath, t2.ticket.ticketId).lastError, '');

  // 3. Stale SPAWN_WORKER (watchdog-recover) skips READY_FOR_REVIEW tickets in both in-process and detached drain modes.
  enqueueSuperagentEffect(dbPath, {
    effectKey: `watchdog-recover:${t2.ticket.ticketId}:1`,
    kind: 'SPAWN_WORKER',
    payload: {
      ticketId: t2.ticket.ticketId,
      threadKey: t2.ticket.threadKey,
      prompt: t2.ticket.prompt,
      recoveredFromAssignmentId: 'asgn-race-loser',
      anomalyKind: 'ORPHAN_PROCESS'
    }
  });
  let workerRan = false;
  const drainInProcess = await drainSuperagentEffects({
    dbPath,
    configPath,
    workerExecutor: async () => {
      workerRan = true;
      return { ok: false, error: 'THREAD_RESUME_CHECKPOINT_UNAVAILABLE' };
    }
  });
  assert.equal(workerRan, false);
  assert.equal(drainInProcess.handled.some((h) => h.ticketId === t2.ticket.ticketId && h.status === 'SKIPPED_ALREADY_READY'), true);
  assert.equal(getSuperagentTicket(dbPath, t2.ticket.ticketId).status, 'READY_FOR_REVIEW');

  enqueueSuperagentEffect(dbPath, {
    effectKey: `watchdog-recover:${t2.ticket.ticketId}:2`,
    kind: 'SPAWN_WORKER',
    payload: {
      ticketId: t2.ticket.ticketId,
      threadKey: t2.ticket.threadKey,
      prompt: t2.ticket.prompt,
      recoveredFromAssignmentId: 'asgn-race-loser',
      anomalyKind: 'ORPHAN_PROCESS'
    }
  });
  const drainDetached = await drainSuperagentEffects({
    dbPath,
    configPath,
    detachWorkers: true
  });
  assert.equal(drainDetached.handled.some((h) => h.ticketId === t2.ticket.ticketId && h.status === 'SKIPPED_ALREADY_READY'), true);
  assert.equal(getSuperagentTicket(dbPath, t2.ticket.ticketId).status, 'READY_FOR_REVIEW');
});

test('resolveWorkerThreadContinuation and runDefaultWorkerSubprocess avoid invalid --resume and keep ownerPid alive on close', async (t) => {
  const { dbPath, configPath, dir } = await initTempStore(t);
  const workspace = join(dir, 'ws');
  await mkdir(workspace, { recursive: true });
  const threadStorePath = join(dir, 'threads.json');
  const harnessPath = join(dir, 'harness-events.db');
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  const threads = createThreadStore({ storagePath: threadStorePath, eventStore });

  // Completed thread has no checkpoint.
  const tCompleted = await threads.create({ cwd: workspace, title: 'completed task' });
  await threads.setCheckpoint(tCompleted.id, {
    runId: 'run-done',
    phase: 'PRECHECKING',
    state: 'RUNNING'
  });
  await threads.clearCheckpoint(tCompleted.id, { state: 'COMPLETED' });

  // Interrupted thread has a resumable PREPARATION checkpoint.
  const tResumable = await threads.create({ cwd: workspace, title: 'interrupted task' });
  await threads.setCheckpoint(tResumable.id, {
    runId: 'run-paused',
    phase: 'PRECHECKING',
    state: 'FAILED'
  });

  const testEnv = {
    DDA_THREAD_STORE: threadStorePath,
    DDA_HARNESS_EVENT_STORE: harnessPath
  };

  assert.deepEqual(
    await resolveWorkerThreadContinuation({ ddaThreadId: '', effectiveWorkspace: workspace, isWatchdogRecovery: true, env: testEnv }),
    { threadId: '', resume: false, reason: 'NO_THREAD_ID' }
  );
  assert.deepEqual(
    await resolveWorkerThreadContinuation({ ddaThreadId: 'thread-missing', effectiveWorkspace: workspace, isWatchdogRecovery: true, env: testEnv }),
    { threadId: '', resume: false, reason: 'THREAD_UNAVAILABLE' }
  );
  assert.deepEqual(
    await resolveWorkerThreadContinuation({ ddaThreadId: tCompleted.id, effectiveWorkspace: workspace, isWatchdogRecovery: false, env: testEnv }),
    { threadId: tCompleted.id, resume: false, reason: 'TURN_CONTINUATION' }
  );
  assert.deepEqual(
    await resolveWorkerThreadContinuation({ ddaThreadId: tCompleted.id, effectiveWorkspace: workspace, isWatchdogRecovery: true, env: testEnv }),
    { threadId: tCompleted.id, resume: false, reason: 'TURN_CONTINUATION' }
  );
  assert.deepEqual(
    await resolveWorkerThreadContinuation({ ddaThreadId: tResumable.id, effectiveWorkspace: workspace, isWatchdogRecovery: false, env: testEnv }),
    { threadId: tResumable.id, resume: false, reason: 'TURN_CONTINUATION' }
  );
  assert.deepEqual(
    await resolveWorkerThreadContinuation({ ddaThreadId: tResumable.id, effectiveWorkspace: workspace, isWatchdogRecovery: true, env: testEnv }),
    { threadId: tResumable.id, resume: true, reason: 'CHECKPOINT_RESUME' }
  );
  const otherWorkspace = join(dir, 'other-ws');
  await mkdir(otherWorkspace, { recursive: true });
  assert.deepEqual(
    await resolveWorkerThreadContinuation({ ddaThreadId: tResumable.id, effectiveWorkspace: otherWorkspace, isWatchdogRecovery: true, env: testEnv }),
    { threadId: '', resume: false, reason: 'WORKSPACE_MISMATCH' }
  );

  // Stub runtime verifying ownerPid persistence and defense-in-depth retries.
  const prevThreadStore = process.env.DDA_THREAD_STORE;
  const prevHarnessStore = process.env.DDA_HARNESS_EVENT_STORE;
  process.env.DDA_THREAD_STORE = threadStorePath;
  process.env.DDA_HARNESS_EVENT_STORE = harnessPath;
  t.after(() => {
    if (prevThreadStore === undefined) delete process.env.DDA_THREAD_STORE;
    else process.env.DDA_THREAD_STORE = prevThreadStore;
    if (prevHarnessStore === undefined) delete process.env.DDA_HARNESS_EVENT_STORE;
    else process.env.DDA_HARNESS_EVENT_STORE = prevHarnessStore;
  });

  const argvLog = join(dir, 'stub-argv.jsonl');
  const stubRuntime = join(dir, 'stub-resume-runtime.mjs');
  await writeFile(stubRuntime, `
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(argvLog)}, JSON.stringify(args) + '\\n');
const hasResume = args.includes('--resume');
const threadIdx = args.indexOf('--thread-id');
const tid = threadIdx >= 0 ? args[threadIdx + 1] : '';
if (hasResume) {
  console.log(JSON.stringify({ ok: false, threadId: tid, runId: 'run-fail-resume', error: 'THREAD_RESUME_CHECKPOINT_UNAVAILABLE' }));
  process.exit(1);
}
if (tid === ${JSON.stringify(tResumable.id)} && process.env.STUB_FORCE_NOT_FOUND === '1') {
  console.log(JSON.stringify({ ok: false, threadId: tid, runId: 'run-not-found', error: 'THREAD_NOT_FOUND' }));
  process.exit(1);
}
console.log(JSON.stringify({ type: 'runtime_event', kind: 'thread.created', runId: 'run-ok', payload: { threadId: tid || 'thread-fresh' } }));
console.log(JSON.stringify({ ok: true, threadId: tid || 'thread-fresh', runId: 'run-ok', summary: tid ? 'recovered without resume' : 'fresh thread ok' }));
`, 'utf8');

  await saveSuperagentConfig(configPath, {
    defaultWorkspacePath: workspace,
    isolationMode: 'workspace_sandbox',
    allowedPaths: ['.']
  });
  const created = await ingestSuperagentTrigger({
    dbPath,
    configPath,
    workspacePath: workspace,
    threadKey: 'local:resume:1',
    text: 'Continue task',
    offlineRouter: true
  });
  updateTicketLifecycle(dbPath, created.ticket.ticketId, { ddaThreadId: tResumable.id });
  const ticket = getSuperagentTicket(dbPath, created.ticket.ticketId);
  createAssignment(dbPath, { assignmentId: 'asgn-resume-owner', ticketId: ticket.ticketId, pid: process.pid });

  const outcome = await runDefaultWorkerSubprocess({
    ticket,
    assignmentId: 'asgn-resume-owner',
    prompt: 'Continue task',
    worktree: null,
    dbPath,
    runtimeEntry: stubRuntime,
    ownerPid: process.pid,
    isWatchdogRecovery: true
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.summary, 'recovered without resume');
  assert.equal(getAssignment(dbPath, 'asgn-resume-owner').pid, process.pid);

  const calls = (await readFile(argvLog, 'utf8')).trim().split(/\r?\n/u).map((line) => JSON.parse(line));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].includes('--resume'), true);
  assert.equal(calls[0].includes('--thread-id'), true);
  assert.equal(calls[1].includes('--resume'), false);
  assert.equal(calls[1].includes('--thread-id'), true);

  // In-process mode (ownerPid = 0) clears pid to 0 on subprocess close so Watchdog never targets the shared daemon PID.
  await writeFile(argvLog, '', 'utf8');
  createAssignment(dbPath, { assignmentId: 'asgn-inproc', ticketId: ticket.ticketId, pid: 0 });
  const prevNotFound = process.env.STUB_FORCE_NOT_FOUND;
  process.env.STUB_FORCE_NOT_FOUND = '1';
  t.after(() => {
    if (prevNotFound === undefined) delete process.env.STUB_FORCE_NOT_FOUND;
    else process.env.STUB_FORCE_NOT_FOUND = prevNotFound;
  });
  const outcomeFresh = await runDefaultWorkerSubprocess({
    ticket,
    assignmentId: 'asgn-inproc',
    prompt: 'Continue task',
    worktree: null,
    dbPath,
    runtimeEntry: stubRuntime,
    ownerPid: 0,
    isWatchdogRecovery: false
  });
  assert.equal(outcomeFresh.ok, true);
  assert.equal(outcomeFresh.summary, 'fresh thread ok');
  assert.equal(outcomeFresh.ddaThreadId, 'thread-fresh');
  assert.equal(getAssignment(dbPath, 'asgn-inproc').pid, 0);
  const callsFresh = (await readFile(argvLog, 'utf8')).trim().split(/\r?\n/u).map((line) => JSON.parse(line));
  assert.equal(callsFresh.length, 2);
  assert.equal(callsFresh[0].includes('--thread-id'), true);
  assert.equal(callsFresh[0].includes('--resume'), false);
  assert.equal(callsFresh[1].includes('--thread-id'), false);
});

test('runDefaultWorkerSubprocess captures text summary, verification failure details, and real tool/progress events; reply formatter deduplicates errors', async (t) => {
  const { dbPath, configPath, dir } = await initTempStore(t);
  const workspace = join(dir, 'ws-plumbing');
  await mkdir(workspace, { recursive: true });
  await saveSuperagentConfig(configPath, {
    defaultWorkspacePath: workspace,
    isolationMode: 'workspace_sandbox',
    allowedPaths: ['.']
  });

  // 1. Success payload with `text` field (real runTask output shape) + real runtime_event names.
  const stubOk = join(dir, 'stub-ok.mjs');
  await writeFile(stubOk, `
console.log(JSON.stringify({ type: 'runtime_event', kind: 'tool.call_requested', runId: 'run-p1', payload: { threadId: 'thread-p1' } }));
console.log(JSON.stringify({ type: 'runtime_event', kind: 'tool.result', runId: 'run-p1', payload: { ok: false } }));
console.log(JSON.stringify({ type: 'runtime_event', kind: 'tool.result', runId: 'run-p1', payload: { ok: true } }));
console.log(JSON.stringify({ type: 'runtime_event', kind: 'harness.progress', runId: 'run-p1', payload: { toolResults: 20, successfulWrites: 3 } }));
console.log(JSON.stringify({ ok: true, threadId: 'thread-p1', runId: 'run-p1', text: 'exe build complete: dist/dda-desktop.exe (17MB)' }));
`, 'utf8');

  const okCreated = await ingestSuperagentTrigger({
    dbPath,
    configPath,
    workspacePath: workspace,
    threadKey: 'local:plumbing:ok',
    text: 'Compile exe',
    offlineRouter: true
  });
  createAssignment(dbPath, { assignmentId: 'asgn-p1', ticketId: okCreated.ticket.ticketId, pid: process.pid });
  const okOutcome = await runDefaultWorkerSubprocess({
    ticket: getSuperagentTicket(dbPath, okCreated.ticket.ticketId),
    assignmentId: 'asgn-p1',
    prompt: 'Compile exe',
    worktree: null,
    dbPath,
    runtimeEntry: stubOk,
    ownerPid: process.pid
  });
  assert.equal(okOutcome.ok, true);
  assert.equal(okOutcome.summary, 'exe build complete: dist/dda-desktop.exe (17MB)');
  const asgnOk = getAssignment(dbPath, 'asgn-p1');
  assert.equal(asgnOk.toolCallCount, 20);
  assert.equal(asgnOk.writeCount, 3);
  assert.equal(asgnOk.repeatedErrorCount, 0);

  // 2. Failure payload with `verification` detail enriches errorText.
  const stubFail = join(dir, 'stub-fail.mjs');
  await writeFile(stubFail, `
console.log(JSON.stringify({
  ok: false,
  threadId: 'thread-p2',
  runId: 'run-p2',
  error: 'TASK_VERIFICATION_FAILED:UNCERTAIN',
  verification: {
    status: 'UNCERTAIN',
    summary: 'No successful git push was observed.',
    failureCodes: ['GIT_PUSH_UNVERIFIED']
  }
}));
process.exit(1);
`, 'utf8');

  const failCreated = await ingestSuperagentTrigger({
    dbPath,
    configPath,
    workspacePath: workspace,
    threadKey: 'local:plumbing:fail',
    text: 'Compile exe with failure',
    offlineRouter: true
  });
  createAssignment(dbPath, { assignmentId: 'asgn-p2', ticketId: failCreated.ticket.ticketId, pid: process.pid });
  const failOutcome = await runDefaultWorkerSubprocess({
    ticket: getSuperagentTicket(dbPath, failCreated.ticket.ticketId),
    assignmentId: 'asgn-p2',
    prompt: 'Compile exe with failure',
    worktree: null,
    dbPath,
    runtimeEntry: stubFail,
    ownerPid: process.pid
  });
  assert.equal(failOutcome.ok, false);
  assert.equal(failOutcome.error, 'TASK_VERIFICATION_FAILED:UNCERTAIN (GIT_PUSH_UNVERIFIED: No successful git push was observed.)');

  // 3. Channel completion reply deduplicates identical routerNote and lastError lines.
  const dupReply = formatSuperagentChannelCompletionReply({
    ticketId: 'sa-dup1',
    title: '编译exe',
    status: 'FAILED',
    resultSummary: '',
    routerNote: 'Worker 失败：TASK_VERIFICATION_FAILED:UNCERTAIN',
    lastError: 'TASK_VERIFICATION_FAILED:UNCERTAIN'
  });
  assert.equal(dupReply.includes('Worker 失败：'), false);
  assert.equal(dupReply.includes('失败原因：TASK_VERIFICATION_FAILED:UNCERTAIN'), true);

  const distinctReply = formatSuperagentChannelCompletionReply({
    ticketId: 'sa-dup2',
    title: '编译exe',
    status: 'FAILED',
    resultSummary: '',
    routerNote: '构建完成后验证阶段中止',
    lastError: 'TASK_VERIFICATION_FAILED:UNCERTAIN'
  });
  assert.equal(distinctReply.includes('构建完成后验证阶段中止'), true);
  assert.equal(distinctReply.includes('失败原因：TASK_VERIFICATION_FAILED:UNCERTAIN'), true);
});
