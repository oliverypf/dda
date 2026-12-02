import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { createThreadStore } from '../src/thread-store.mjs';

test('lightweight history CLI matches the main entry point and stays read-only', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'history-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const harnessPath = join(directory, 'history.db');
  const events = createHarnessEventStore({ storagePath: harnessPath });
  const threads = createThreadStore({ eventStore: events });
  const thread = await threads.create({ cwd: directory });
  await threads.appendTurn(thread.id, { runId: 'run', summary: 'private-summary'.repeat(100) });
  for (let offset = 0; offset < 230; offset += 128) {
    await events.appendBatch(Array.from({ length: Math.min(128, 230 - offset) }, (_, n) => ({
      runId: 'run', kind: 'TaskRunCompleted', payload: { n: offset + n }
    })));
  }
  const env = { ...process.env, DDA_DATA_DIR: directory, DDA_HARNESS_EVENT_STORE: harnessPath,
    DDA_RELEASE_CHANNEL: 'WINDOWS_PHASE1_5_CONTROLLED' };
  delete env.DDA_BAKED_RELEASE_CHANNEL;
  delete env.DDA_THREAD_STORE;
  delete env.DDA_TRAJECTORY_STORE;
  const call = async (entry, args) => {
    const start = performance.now();
    const { stdout } = await promisify(execFile)(process.execPath,
      [fileURLToPath(new URL(`../src/${entry}.mjs`, import.meta.url)), ...args], { env, windowsHide: true });
    return { data: JSON.parse(stdout.trim().split('\n').at(-1)), ms: performance.now() - start };
  };
  const before = await stat(harnessPath);
  const args = ['thread-events', '--thread-id', thread.id];
  const main = await call('index', args);
  const lean = await call('history-cli', args);
  assert.deepEqual(lean.data, main.data);
  assert.equal(lean.data.events.length, 100);
  assert.equal(lean.data.thread.turns, undefined);
  const previous = await call('history-cli', [...args, '--limit', '50', '--before', lean.data.nextCursor]);
  assert.equal(previous.data.events.length, 50);
  assert.ok(previous.data.events.at(-1).sequence < lean.data.events[0].sequence);
  for (const args of [ ['dashboard', '--summary', 'true'], ['thread', '--operation', 'list', '--summary', 'true'],
    ['thread', '--operation', 'get', '--thread-id', thread.id, '--summary', 'true'] ]) {
    assert.deepEqual((await call('history-cli', args)).data, (await call('index', args)).data);
  }
  const after = await stat(harnessPath);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.equal(after.size, before.size);
  for (const args of [['dashboard'], ['recovery'], ['thread', '--operation', 'fork', '--summary', 'true']]) {
    await assert.rejects(call('history-cli', args), (error) => /HISTORY_READ_COMMAND_REQUIRED/.test(error.stdout));
  }
  t.diagnostic(JSON.stringify({ mainColdMs: Math.round(main.ms), historyColdMs: Math.round(lean.ms), events: lean.data.events.length }));
});

test('persistent history worker serves repeated read-only queries and survives app errors', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'history-worker-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const harnessPath = join(directory, 'history.db');
  const events = createHarnessEventStore({ storagePath: harnessPath });
  const threads = createThreadStore({ eventStore: events });
  const thread = await threads.create({ title: 'worker-history', cwd: directory });
  await threads.appendTurn(thread.id, { runId: 'run-w', summary: 'ok', state: 'SUCCEEDED' });
  await events.append({ runId: 'run-w', kind: 'TaskRunCompleted', payload: { n: 1 } });

  const env = {
    ...process.env,
    DDA_DATA_DIR: directory,
    DDA_HARNESS_EVENT_STORE: harnessPath,
    DDA_RELEASE_CHANNEL: 'WINDOWS_PHASE1_5_CONTROLLED'
  };
  delete env.DDA_BAKED_RELEASE_CHANNEL;
  delete env.DDA_THREAD_STORE;
  delete env.DDA_TRAJECTORY_STORE;

  const worker = spawn(
    process.execPath,
    [fileURLToPath(new URL('../src/history-cli.mjs', import.meta.url)), '--worker'],
    { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
  );
  t.after(() => { if (!worker.killed) worker.kill(); });
  const rl = createInterface({ input: worker.stdout, crlfDelay: Infinity });
  const lines = rl[Symbol.asyncIterator]();
  const query = async (id, args) => {
    worker.stdin.write(`${JSON.stringify({ id, args })}\n`);
    const next = await lines.next();
    assert.equal(next.done, false);
    return JSON.parse(next.value);
  };

  const dash = await query(1, ['dashboard', '--summary', 'true']);
  assert.equal(dash.id, 1);
  assert.equal(dash.ok, true);
  assert.equal(dash.result.threads.length, 1);

  const missing = await query(2, ['thread-events', '--thread-id', 'missing-thread', '--limit', '10']);
  assert.equal(missing.id, 2);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /THREAD_NOT_FOUND/);

  const page = await query(3, ['thread-events', '--thread-id', thread.id, '--limit', '10']);
  assert.equal(page.id, 3);
  assert.equal(page.ok, true);
  assert.equal(page.result.events.length, 1);

  const rejected = await query(4, ['recovery']);
  assert.equal(rejected.id, 4);
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /HISTORY_READ_COMMAND_REQUIRED/);

  worker.stdin.end();
  const exitCode = await new Promise((resolveExit) => worker.once('exit', resolveExit));
  assert.equal(exitCode, 0);
});
