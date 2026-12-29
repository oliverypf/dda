import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleQueryWorkerRequest, isHistoryReadArgs } from '../src/host/query-worker.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const QUERY_WORKER_ENTRY = resolve(HERE, '../src/host/query-worker.mjs');

test('isHistoryReadArgs matches lightweight history queries only', () => {
  assert.equal(isHistoryReadArgs(['thread-events', '--thread-id', 't1']), true);
  assert.equal(isHistoryReadArgs(['diagnose', '--run-id', 'r1']), true);
  assert.equal(isHistoryReadArgs(['dashboard', '--summary', 'true']), true);
  assert.equal(isHistoryReadArgs(['thread', '--operation', 'list', '--summary', 'true']), true);
  assert.equal(isHistoryReadArgs(['thread', '--operation', 'get', '--summary', 'true']), true);
  assert.equal(isHistoryReadArgs(['thread', '--operation', 'create', '--summary', 'true']), false);
  assert.equal(isHistoryReadArgs(['health']), false);
  assert.equal(isHistoryReadArgs(['dashboard', '--timeline-limit', '0']), false);
  assert.equal(isHistoryReadArgs(['task', '--prompt', 'hi']), false);
});

test('handleQueryWorkerRequest serves in-process commands and rejects task/supervise', async () => {
  const info = await handleQueryWorkerRequest({ id: 1, args: ['support-info'] });
  assert.equal(info.id, 1);
  assert.equal(info.ok, true);
  assert.equal(info.result.schemaVersion, '1.0');

  const health = await handleQueryWorkerRequest({ id: 2, args: ['health'] });
  assert.equal(health.id, 2);
  assert.equal(health.ok, true);
  assert.equal(health.result.runtime.platform, process.platform);

  const rejectedTask = await handleQueryWorkerRequest({ id: 3, args: ['task', '--prompt', 'x'] });
  assert.equal(rejectedTask.id, 3);
  assert.equal(rejectedTask.ok, false);
  assert.equal(rejectedTask.error, 'TASK_ISOLATED_PROCESS_REQUIRED');

  const rejectedSupervise = await handleQueryWorkerRequest({ id: 4, args: ['supervise'] });
  assert.equal(rejectedSupervise.id, 4);
  assert.equal(rejectedSupervise.ok, false);
  assert.equal(rejectedSupervise.error, 'TASK_ISOLATED_PROCESS_REQUIRED');

  const saConfig = await handleQueryWorkerRequest({ id: 5, args: ['superagent', '--operation', 'config'] });
  assert.equal(saConfig.id, 5);
  assert.equal(saConfig.ok, true);
  assert.ok(saConfig.result.config);

  for (const [id, args] of [
    [6, ['superagent', '--operation', 'tick']],
    [7, ['superagent', '--operation', 'adopt', '--ticket-id', 'sa-1']],
    [8, ['superagent', '--operation', 'submit', '--spawn-now']]
  ]) {
    const res = await handleQueryWorkerRequest({ id, args });
    assert.equal(res.id, id);
    assert.equal(res.ok, false);
    assert.equal(res.error, 'SUPERAGENT_ISOLATED_PROCESS_REQUIRED');
  }

  const bothubStatus = await handleQueryWorkerRequest({ id: 9, args: ['bothub', '--operation', 'status'] });
  assert.equal(bothubStatus.id, 9);
  assert.equal(bothubStatus.ok, true);
  assert.ok(Array.isArray(bothubStatus.result.bots));

  const bothubSend = await handleQueryWorkerRequest({ id: 10, args: ['bothub', '--operation', 'send', '--room-id', 'room-team-hub', '--text', 'hi'] });
  assert.equal(bothubSend.id, 10);
  assert.equal(bothubSend.ok, false);
  assert.equal(bothubSend.error, 'BOTHUB_ISOLATED_PROCESS_REQUIRED');

  const wechatDaemon = await handleQueryWorkerRequest({ id: 11, args: ['wechat', '--operation', 'daemon'] });
  assert.equal(wechatDaemon.id, 11);
  assert.equal(wechatDaemon.ok, false);
  assert.equal(wechatDaemon.error, 'WECHAT_ISOLATED_PROCESS_REQUIRED');
});

test('query-worker child process serves multiple sequential history and runtime queries over stdio', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dda-query-worker-'));
  const trajectory = join(dir, 'trajectory.jsonl');
  const child = spawn(process.execPath, [QUERY_WORKER_ENTRY], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, DDA_DATA_DIR: dir }
  });
  const rl = createInterface({ input: child.stdout });
  const nextResponse = () => new Promise((resolveLine, rejectLine) => {
    const onLine = (line) => {
      cleanup();
      resolveLine(JSON.parse(line));
    };
    const onClose = () => {
      cleanup();
      rejectLine(new Error('worker closed before replying'));
    };
    const cleanup = () => {
      rl.off('line', onLine);
      child.off('close', onClose);
    };
    rl.once('line', onLine);
    child.once('close', onClose);
  });

  try {
    child.stdin.write(`${JSON.stringify({ id: 1, args: ['dashboard', '--summary', 'true', '--trajectory-store', trajectory] })}\n`);
    const r1 = await nextResponse();
    assert.equal(r1.id, 1);
    assert.equal(r1.ok, true);
    assert.equal(r1.result.summaryOnly, true);

    child.stdin.write(`${JSON.stringify({ id: 2, args: ['support-info'] })}\n`);
    const r2 = await nextResponse();
    assert.equal(r2.id, 2);
    assert.equal(r2.ok, true);
    assert.equal(r2.result.schemaVersion, '1.0');

    child.stdin.write(`${JSON.stringify({ id: 3, args: ['health'] })}\n`);
    const r3 = await nextResponse();
    assert.equal(r3.id, 3);
    assert.equal(r3.ok, true);
    assert.equal(r3.result.runtime.platform, process.platform);

    child.stdin.write(`${JSON.stringify({ id: 4, args: ['task', '--prompt', 'blocked'] })}\n`);
    const r4 = await nextResponse();
    assert.equal(r4.id, 4);
    assert.equal(r4.ok, false);
    assert.equal(r4.error, 'TASK_ISOLATED_PROCESS_REQUIRED');

    child.stdin.end();
    await new Promise((resolveExit) => child.once('close', resolveExit));
  } finally {
    rl.close();
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
