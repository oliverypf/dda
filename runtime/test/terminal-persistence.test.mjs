import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { createThreadStore } from '../src/thread-store.mjs';
import { createTaskRunCoordinator } from '../src/task-run-coordinator.mjs';
import { reconcileInterruptedThreads } from '../src/thread-reconciliation.mjs';
import {
  readRunContinuationState,
  readRunGoal,
  readRunResponse,
  readRunThinking
} from '../src/run-response-store.mjs';
import { readThreadHistory } from '../src/thread-history-reader.mjs';
import { collectTaskDiagnosticBundle } from '../src/task-diagnostics.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

const spawnRuntimeTask = ({ configPath, prompt, workspace, dataDir, jevPort }) => new Promise((resolve, reject) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('DDA_')));
  const jevEnv = jevPort
    ? {
        DDA_JEV_ENABLED: '1',
        DDA_JEV_ENFORCE: '1',
        DDA_JEV_ENDPOINT: `http://127.0.0.1:${jevPort}/jev`,
        DDA_JEV_API_KEY_ENV: 'DDA_TEST_JEV_KEY',
        DDA_TEST_JEV_KEY: 'terminal-jev-key'
      }
    : {};
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL('../src/index.mjs', import.meta.url)), 'task', '--config', configPath, '--prompt', prompt, '--workspace', workspace],
    {
      env: { ...env, FIXTURE_KEY: 'fixture', DDA_DATA_DIR: dataDir, DDA_RELEASE_CHANNEL: 'WINDOWS_FULL_LOCAL', ...jevEnv },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.on('error', reject);
  child.on('close', (code) => resolve({ code, stdout, stderr }));
});

const startFixtureModelServer = async (t, { text, reasoning, fail }) => {
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url?.endsWith('/jev')) {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const preferred = {
          actionGate: 'ALLOW',
          evidence: 'SUFFICIENT',
          failureType: 'NONE',
          test: 'NONE',
          escalation: 'LOCAL_CONTINUE',
          verification: 'PASS',
          stop: 'STOP_SUCCESS'
        };
        const answers = Object.fromEntries(Object.entries(body.questions ?? {}).map(([name, question]) => {
          const criteria = question?.criteria ?? {};
          const choice = preferred[name] ?? Object.keys(criteria)[0];
          return [name, choice === undefined ? null : { choice }];
        }));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ answers }));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (reasoning) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: reasoning }, finish_reason: null }] })}\n\n`);
      }
      if (text) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`);
      }
      if (fail) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'bad-call', type: 'function', function: { name: 'workspace.read', arguments: '{broken' } }] }, finish_reason: null }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: fail ? 'tool_calls' : 'stop' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  t.after(() => {
    server.closeAllConnections?.();
    return new Promise((done) => server.close(done));
  });
  await listenOnFetchablePort(server);
  return server;
};

test('SUCCEEDED terminal persistence writes TaskRunCompleted, response/thinking, thread state, and clears live signal', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-term-ok-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const text = '终态成功输出正文';
  const reasoning = '终态成功思考摘要';
  const server = await startFixtureModelServer(t, { text, reasoning, fail: false });
  const configPath = join(dir, 'model.json');
  await writeFile(configPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'fixture-ok',
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    apiKeyEnv: 'FIXTURE_KEY'
  }), 'utf8');

  const res = await spawnRuntimeTask({
    configPath,
    prompt: 'inspect terminal ok',
    workspace: dir,
    dataDir: dir,
    jevPort: server.address().port
  });
  assert.equal(res.code, 0, res.stderr + res.stdout);

  const dbPath = join(dir, 'hmCodex', 'hmcodex.db');
  const threadPath = join(dir, 'hmCodex', 'threads.json');
  const listed = await readThreadHistory({ harnessPath: dbPath, threadPath, listOnly: true });
  assert.equal(listed.threads.length, 1);
  const threadId = listed.threads[0].id;
  assert.equal(listed.threads[0].state, 'COMPLETED');

  const history = await readThreadHistory({ harnessPath: dbPath, threadPath, threadId });
  const completedEvt = history.events.find((e) => e.payload.persistedKind === 'TaskRunCompleted');
  assert.ok(completedEvt, 'TaskRunCompleted should be persisted');
  assert.equal(completedEvt.payload.responseText, text);

  const runId = completedEvt.runId;
  const eventStore = createHarnessEventStore({ storagePath: dbPath });
  await eventStore.load();
  const coordinator = createTaskRunCoordinator({ runId, eventStore });
  await coordinator.load();
  assert.equal(coordinator.state, 'SUCCEEDED');
  assert.equal(coordinator.terminal, true);

  const rawEvents = await eventStore.list({ runId });
  assert.ok(rawEvents.some((e) => e.kind === 'RunStateChanged' && e.payload?.to === 'SUCCEEDED'));
  const created = rawEvents.find((e) => e.kind === 'TaskRunCreated');
  assert.equal(await readRunGoal(dbPath, runId, created?.payload?.promptDigest), 'inspect terminal ok');
  assert.equal(await readRunResponse(dbPath, runId, completedEvt.payload.outputDigest), text);
  if (completedEvt.payload.reasoningDigest) {
    assert.equal(await readRunThinking(dbPath, runId, completedEvt.payload.reasoningDigest), reasoning);
  }

  const bundle = await collectTaskDiagnosticBundle({
    harnessPath: dbPath,
    threadPath,
    threadId,
    logDir: join(dir, 'no-logs')
  });
  assert.equal(bundle.runs[0].state, 'SUCCEEDED');
  assert.equal(bundle.runs[0].isLive, false);
  assert.equal(bundle.preliminarySignals.some((s) => s.code === 'RUN_STILL_LIVE_OR_CRASHED'), false);
});

test('FAILED terminal persistence saves TaskRunFailed code, partial response/thinking, and continuation snapshot', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-term-fail-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const text = '中断前的部分回复内容';
  const reasoning = '中断前的推理过程';
  const server = await startFixtureModelServer(t, { text, reasoning, fail: true });
  const configPath = join(dir, 'model.json');
  await writeFile(configPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'fixture-fail',
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    apiKeyEnv: 'FIXTURE_KEY'
  }), 'utf8');

  const res = await spawnRuntimeTask({ configPath, prompt: 'inspect terminal fail', workspace: dir, dataDir: dir });
  assert.notEqual(res.code, 0, res.stderr + res.stdout);

  const dbPath = join(dir, 'hmCodex', 'hmcodex.db');
  const threadPath = join(dir, 'hmCodex', 'threads.json');
  const listed = await readThreadHistory({ harnessPath: dbPath, threadPath, listOnly: true });
  assert.equal(listed.threads.length, 1);
  const threadId = listed.threads[0].id;
  assert.equal(listed.threads[0].state, 'FAILED');

  const history = await readThreadHistory({ harnessPath: dbPath, threadPath, threadId });
  const failedEvt = history.events.find((e) => e.payload.persistedKind === 'TaskRunFailed');
  assert.ok(failedEvt, 'TaskRunFailed should be persisted');
  assert.ok(typeof failedEvt.payload.code === 'string' && failedEvt.payload.code.length > 0);
  assert.ok(failedEvt.payload.responseText?.includes(text));

  const runId = failedEvt.runId;
  const eventStore = createHarnessEventStore({ storagePath: dbPath });
  await eventStore.load();
  const coordinator = createTaskRunCoordinator({ runId, eventStore });
  await coordinator.load();
  assert.equal(coordinator.state, 'FAILED');
  assert.equal(coordinator.terminal, true);

  assert.ok((await readRunResponse(dbPath, runId, failedEvt.payload.outputDigest))?.includes(text));
  if (failedEvt.payload.reasoningDigest) {
    assert.ok((await readRunThinking(dbPath, runId, failedEvt.payload.reasoningDigest))?.includes(reasoning));
  }
  const continuation = await readRunContinuationState(dbPath, runId);
  assert.ok(continuation, 'continuation snapshot should be saved on failure');
  assert.equal(continuation.failureCode, failedEvt.payload.code);
  assert.ok(typeof continuation.failurePhase === 'string' && continuation.failurePhase.length > 0);
  assert.ok(continuation.handoffSummary && typeof continuation.handoffSummary === 'object');

  const bundle = await collectTaskDiagnosticBundle({
    harnessPath: dbPath,
    threadPath,
    threadId,
    logDir: join(dir, 'no-logs')
  });
  assert.equal(bundle.runs[0].state, 'FAILED');
  assert.equal(bundle.runs[0].isLive, false);
  assert.equal(bundle.runs[0].taskFailed?.code, failedEvt.payload.code);
});

test('PAUSED remains non-terminal with resumable checkpoint while CANCELLED persists terminal state durably', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-term-pause-cancel-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const eventStore = createHarnessEventStore({ storagePath: dbPath });
  await eventStore.load();
  const threads = createThreadStore({ storagePath: threadPath, eventStore });

  // 1. CANCELLED durable transition
  const cancelThread = await threads.create({ title: '待取消任务', cwd: dir });
  const cancelRunId = 'run-durable-cancel';
  await threads.attachRun(cancelThread.id, { runId: cancelRunId });
  await threads.setState(cancelThread.id, 'RUNNING', { runId: cancelRunId });
  await eventStore.append({ runId: cancelRunId, kind: 'TaskRunCreated', payload: { threadId: cancelThread.id } });
  const cancelCoord = createTaskRunCoordinator({ runId: cancelRunId, eventStore });
  await cancelCoord.load();
  await cancelCoord.transitionAndFlush('PRECHECKING');
  await cancelCoord.transitionAndFlush('CANCELLING', { reason: 'USER_CANCELLED' });
  await cancelCoord.transitionAndFlush('CANCELLED', { reason: 'USER_CANCELLED' });
  await eventStore.append({ runId: cancelRunId, kind: 'TaskRunCancelled', payload: { code: 'USER_CANCELLED' } });

  const reloadedCancelCoord = createTaskRunCoordinator({ runId: cancelRunId, eventStore });
  await reloadedCancelCoord.load();
  assert.equal(reloadedCancelCoord.state, 'CANCELLED');
  assert.equal(reloadedCancelCoord.terminal, true);
  assert.throws(() => reloadedCancelCoord.transition('EXECUTING'), /RUN_INVALID_TRANSITION:CANCELLED->EXECUTING/);

  // 2. PAUSED remains non-terminal and keeps resumable checkpoint
  const pauseThread = await threads.create({ title: '待恢复暂停任务', cwd: dir });
  const pauseRunId = 'run-durable-pause';
  await threads.attachRun(pauseThread.id, { runId: pauseRunId });
  await threads.setState(pauseThread.id, 'PAUSED', { runId: pauseRunId, reason: 'RESTORE_VERIFICATION_SERVICE' });
  await eventStore.append({ runId: pauseRunId, kind: 'TaskRunCreated', payload: { threadId: pauseThread.id } });
  const pauseCoord = createTaskRunCoordinator({ runId: pauseRunId, eventStore });
  await pauseCoord.load();
  await pauseCoord.transitionAndFlush('PRECHECKING');
  await pauseCoord.transitionAndFlush('EXECUTING');
  await pauseCoord.transitionAndFlush('PAUSED', { reason: 'RESTORE_VERIFICATION_SERVICE' });
  await eventStore.append({ runId: pauseRunId, kind: 'TaskRunPaused', payload: { code: 'VERIFICATION_PENDING' } });
  await threads.setCheckpoint(pauseThread.id, {
    runId: pauseRunId,
    phase: 'VERIFYING',
    state: 'PAUSED',
    pendingActions: ['resume verification']
  });

  const reloadedPauseCoord = createTaskRunCoordinator({ runId: pauseRunId, eventStore });
  await reloadedPauseCoord.load();
  assert.equal(reloadedPauseCoord.state, 'PAUSED');
  assert.equal(reloadedPauseCoord.terminal, false);
  const reloadedPauseThread = await createThreadStore({ storagePath: threadPath, eventStore }).get(pauseThread.id);
  assert.equal(reloadedPauseThread.state, 'PAUSED');
  assert.deepEqual(reloadedPauseThread.checkpoint?.pendingActions, ['resume verification']);
});

test('unpersisted crash triggers RUN_STILL_LIVE_OR_CRASHED and reconcileInterruptedThreads heals it into observable FAILED terminal state', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-term-crash-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const eventStore = createHarnessEventStore({ storagePath: dbPath });
  await eventStore.load();
  const threads = createThreadStore({ storagePath: threadPath, eventStore });
  const thread = await threads.create({ title: '崩溃未落盘终态任务', cwd: dir });
  const runId = 'run-unpersisted-crash';
  await threads.attachRun(thread.id, { runId });
  await threads.setState(thread.id, 'RUNNING', { runId });
  await eventStore.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });
  const coord = createTaskRunCoordinator({ runId, eventStore });
  await coord.load();
  await coord.transitionAndFlush('PRECHECKING');
  await coord.transitionAndFlush('EXECUTING');
  await threads.setCheckpoint(thread.id, {
    runId,
    phase: 'EXECUTING',
    state: 'RUNNING',
    ownerPid: 999998
  });

  // Before reconciliation: run is live / missing terminal event.
  const beforeBundle = await collectTaskDiagnosticBundle({
    harnessPath: dbPath,
    threadPath,
    threadId: thread.id,
    logDir: join(dir, 'no-logs')
  });
  assert.equal(beforeBundle.runs[0].isLive, true);
  assert.equal(beforeBundle.preliminarySignals.some((s) => s.code === 'RUN_STILL_LIVE_OR_CRASHED'), true);

  // Reconcile dead owner -> idempotent self-healing to FAILED.
  assert.equal(await reconcileInterruptedThreads({ threadPath, eventStore, ownerAlive: () => false }), 1);
  assert.equal(await reconcileInterruptedThreads({ threadPath, eventStore, ownerAlive: () => false }), 0);

  const persistedThreadStore = JSON.parse(await readFile(threadPath, 'utf8'));
  const persistedThread = persistedThreadStore.threads.find((item) => item.id === thread.id);
  assert.equal(persistedThread.state, 'FAILED');

  const reloadedCoord = createTaskRunCoordinator({ runId, eventStore });
  await reloadedCoord.load();
  assert.equal(reloadedCoord.state, 'FAILED');
  assert.equal(reloadedCoord.terminal, true);

  // After reconciliation: no longer live and surfaces OWNER_PROCESS_LOST via taskFailed + TASK_RUN_FAILED.
  const afterBundle = await collectTaskDiagnosticBundle({
    harnessPath: dbPath,
    threadPath,
    threadId: thread.id,
    logDir: join(dir, 'no-logs')
  });
  assert.equal(afterBundle.runs[0].state, 'FAILED');
  assert.equal(afterBundle.runs[0].isLive, false);
  assert.equal(afterBundle.runs[0].taskFailed?.code, 'OWNER_PROCESS_LOST');
  assert.equal(afterBundle.runs[0].taskFailed?.reconciledTerminal, true);
  assert.equal(afterBundle.preliminarySignals.some((s) => s.code === 'RUN_STILL_LIVE_OR_CRASHED'), false);
  assert.equal(afterBundle.preliminarySignals.some((s) => s.code === 'TASK_RUN_FAILED'), true);
});
