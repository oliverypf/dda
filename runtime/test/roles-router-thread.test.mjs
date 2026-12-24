import test from 'node:test';
import assert from 'node:assert/strict';
import { TaskSafetyPrecheck } from '../src/task-safety-precheck.mjs';
import { argValue, hasFlag, runWithCliContext } from '../src/host/cli-args-and-commands.mjs';
import { ThreadStore } from '../src/thread-store.mjs';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

test('thread checkpoints commit a redacted recovery event to the Harness Store', async () => {
  const eventStore = createHarnessEventStore();
  const threads = new ThreadStore({ eventStore });
  const thread = await threads.create({ cwd: 'C:\workspace', title: 'private title' });
  const checkpoint = await threads.setCheckpoint(thread.id, { runId: 'run-thread', phase: 'PLANNING', state: 'RUNNING', planDigest: 'sha256:' + 'a'.repeat(64) });
  const events = await eventStore.list({ runId: 'run-thread' });
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'ThreadCheckpointCommitted');
  assert.equal(events[0].payload.checkpointDigest, checkpoint.checkpointDigest);
  assert.doesNotMatch(JSON.stringify(events), /private title|workspace/);
});

test('thread title cache survives event-store reconstruction without entering durable events', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'thread-title-cache-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const storagePath = join(directory, 'threads.json');
  const eventStore = createHarnessEventStore({ storagePath: join(directory, 'events.db') });
  const writer = new ThreadStore({ storagePath, eventStore });
  const created = await writer.create({ cwd: directory, title: '重启后仍显示的任务名' });
  const local = JSON.parse(await readFile(storagePath, 'utf8'));
  local.threads[0].state = 'FAILED';
  local.threads.push({ id: 'thread-local-only', title: '不得注入', cwd: directory, turns: [],
    state: 'IDLE', createdAtMs: 1, updatedAtMs: 1 });
  await writeFile(storagePath, JSON.stringify(local), 'utf8');

  const reader = new ThreadStore({ storagePath, eventStore: createHarnessEventStore({ storagePath: join(directory, 'events.db') }) });
  const restored = await reader.get(created.id);
  assert.equal(restored.title, '重启后仍显示的任务名');
  assert.equal(restored.state, 'IDLE');
  assert.equal(await reader.get('thread-local-only'), undefined);
  assert.equal(JSON.stringify(await eventStore.list()).includes('重启后仍显示的任务名'), false);
});

test('task safety precheck requires a bounded prompt and workspace-scoped controlled execution', () => {
  const precheck = new TaskSafetyPrecheck();
  assert.equal(precheck.evaluate({ prompt: '', taskClass: 'unknown' }).status, 'BLOCKED');
  assert.equal(precheck.evaluate({ prompt: '修改文件', taskClass: 'modify', mode: 'CONTROLLED' }).reason, 'CONTROLLED_WORKSPACE_REQUIRED');
  const allowed = precheck.evaluate({ prompt: '修改文件', taskClass: 'modify', mode: 'CONTROLLED', workspaceRoot: 'C:\\project' });
  assert.equal(allowed.status, 'ALLOWED');
  assert.equal(allowed.constraints.sideEffectsRequireApproval, true);
  assert.equal(allowed.constraints.networkAllowed, false);

  const buildBlocked = precheck.evaluate({ prompt: '编译exe', taskClass: 'desktop_build', mode: 'CONTROLLED', workspaceDeferred: true, unboundProject: true });
  assert.equal(buildBlocked.status, 'BLOCKED');
  assert.equal(buildBlocked.reason, 'PROJECT_BINDING_REQUIRED');

  const gitBlocked = precheck.evaluate({ prompt: '提交代码', taskClass: 'git_delivery', mode: 'CONTROLLED', workspaceDeferred: true, unboundProject: true });
  assert.equal(gitBlocked.status, 'BLOCKED');
  assert.equal(gitBlocked.reason, 'PROJECT_BINDING_REQUIRED');

  for (const taskClass of ['deliverable', 'unknown', 'query']) {
    const generalAllowed = precheck.evaluate({ prompt: '帮我处理', taskClass, mode: 'CONTROLLED', workspaceDeferred: true, unboundProject: true });
    assert.equal(generalAllowed.status, 'ALLOWED', `unboundProject should allow ${taskClass}`);
  }
});

test('--unbound-project is parsed as a boolean CLI flag without swallowing the next argument', () => {
  runWithCliContext({ command: 'task', args: ['--unbound-project', '--model', 'test-model'] }, () => {
    assert.equal(hasFlag('--unbound-project'), true);
    assert.equal(argValue('--model'), 'test-model');
  });
});

test('thread store supports list, append and fork', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hmcodex-thread-'));
  const store = new ThreadStore({ storagePath: join(directory, 'threads.json') });
  const thread = await store.create({ title: 'main' });
  await store.appendTurn(thread.id, { summary: 'done' });
  const fork = await store.fork(thread.id);
  assert.equal((await store.list()).length, 2);
  assert.equal((await store.get(fork.id)).turns.length, 1);
});

test('thread store readers wait for an in-flight cross-process replacement', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hmcodex-thread-reader-'));
  const storagePath = join(directory, 'threads.json');
  const markerPath = join(directory, 'writer-in-lock');
  const writerModule = pathToFileURL(fileURLToPath(new URL('../src/persistent-json-store.mjs', import.meta.url))).href;
  const writerCode = `
    import { writeFile } from 'node:fs/promises';
    import { persistJsonFile } from ${JSON.stringify(writerModule)};
    const [file, marker] = process.argv.slice(1);
    await persistJsonFile(file, {
      schemaVersion: '1.0',
      threads: [{ id: 'thread-after-replacement', title: 'after', turns: [], state: 'IDLE', createdAtMs: 2, updatedAtMs: 2 }]
    }, {
      merge: async (_existing, incoming) => {
        await writeFile(marker, 'locked', 'utf8');
        await new Promise((resolve) => setTimeout(resolve, 300));
        return incoming;
      }
    });
  `;

  // Seed a complete snapshot so a racy reader can be distinguished from the
  // replacement that is intentionally held under the persistence lock.
  await import('node:fs/promises').then(({ writeFile }) => writeFile(storagePath, JSON.stringify({
    schemaVersion: '1.0',
    threads: [{ id: 'thread-before-replacement', title: 'before', turns: [], state: 'IDLE', createdAtMs: 1, updatedAtMs: 1 }]
  }), 'utf8'));
  const writer = spawn(process.execPath, ['--input-type=module', '-e', writerCode, storagePath, markerPath], {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = '';
  writer.stderr.on('data', (chunk) => { stderr += chunk; });
  const writerExit = new Promise((resolve, reject) => {
    writer.once('error', reject);
    writer.once('close', (code) => code === 0 ? resolve() : reject(new Error(`writer exited ${code}: ${stderr}`)));
  });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await access(markerPath);
      break;
    } catch {
      if (attempt === 99) throw new Error('writer did not acquire persistence lock');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  const reader = new ThreadStore({ storagePath });
  await reader.load();
  await writerExit;
  assert.ok(await reader.get('thread-after-replacement'));
  assert.equal(await reader.get('thread-before-replacement'), undefined);
});

test('persists a redacted task checkpoint and rejects tampering or forbidden fields', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hmcodex-thread-checkpoint-'));
  const storagePath = join(directory, 'threads.json');
  const store = new ThreadStore({ storagePath });
  const thread = await store.create({ title: 'checkpoint' });
  const checkpoint = await store.setCheckpoint(thread.id, {
    runId: 'run-1',
    phase: 'RECOVERING',
    plan: [{ id: 'probe', status: 'PENDING', actionDigest: 'sha256:abc' }],
    assumptions: ['workspace is canonical'],
    blockers: ['TESTS_FAILED'],
    pendingActions: ['run bounded probe'],
    roleContexts: [{ role: 'executor', modelId: 'openai/gpt-test' }]
  });
  assert.match(checkpoint.checkpointDigest, /^sha256:/);
  const restored = new ThreadStore({ storagePath });
  await restored.load();
  assert.equal((await restored.get(thread.id)).checkpoint.phase, 'RECOVERING');
  await assert.rejects(() => store.setCheckpoint(thread.id, { runId: 'run-2', phase: 'EXECUTING', prompt: 'secret' }), /THREAD_CHECKPOINT_FORBIDDEN_FIELD/);
  const disk = JSON.parse(await import('node:fs/promises').then(({ readFile }) => readFile(storagePath, 'utf8')));
  disk.threads[0].checkpoint.phase = 'EXECUTING';
  await import('node:fs/promises').then(({ writeFile }) => writeFile(storagePath, JSON.stringify(disk)));
  await assert.rejects(() => new ThreadStore({ storagePath }).load(), /THREAD_STORE_INVALID/);
});
