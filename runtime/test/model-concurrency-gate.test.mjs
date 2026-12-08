import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireModelSlot, isLoopbackHost, noteModelRateLimit } from '../src/model-concurrency-gate.mjs';

test('enforces maxConcurrency across concurrent acquisitions', async t => {
  const slotDir = await mkdtemp(join(tmpdir(), 'dda-model-gate-'));
  t.after(() => rm(slotDir, { recursive: true, force: true }));

  let active = 0;
  let maxActive = 0;
  let completed = 0;

  await Promise.all(Array.from({ length: 4 }, async () => {
    const release = await acquireModelSlot('https://api.example.com/v1/responses', {
      slotDir,
      maxConcurrency: 2,
      pollMinMs: 10,
      pollMaxMs: 20
    });
    try {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(35);
      completed += 1;
    } finally {
      active -= 1;
      await release();
    }
  }));

  assert.equal(completed, 4);
  assert.equal(maxActive, 2);
});

test('reclaims stale lock files from dead pids or expired mtime', async t => {
  const slotDir = await mkdtemp(join(tmpdir(), 'dda-model-stale-'));
  t.after(() => rm(slotDir, { recursive: true, force: true }));

  const endpoint = 'https://api.example.com/v1/responses';
  const digest = createHash('sha256').update('api.example.com:443').digest('hex').slice(0, 12);
  const hostDir = join(slotDir, `api.example.com-${digest}`);
  await mkdir(hostDir, { recursive: true });

  const deadLock = join(hostDir, 'slot-0.lock');
  await writeFile(deadLock, JSON.stringify({ token: 'dead', pid: 99999999, acquiredAtMs: Date.now(), host: 'api.example.com:443' }));

  const expiredLock = join(hostDir, 'slot-1.lock');
  await writeFile(expiredLock, JSON.stringify({ token: 'old', pid: process.pid, acquiredAtMs: Date.now() - 10_000, host: 'api.example.com:443' }));
  const past = new Date(Date.now() - 5000);
  await utimes(expiredLock, past, past);

  const r0 = await acquireModelSlot(endpoint, { slotDir, maxConcurrency: 2, staleMs: 1000, pollMinMs: 10, pollMaxMs: 20 });
  const r1 = await acquireModelSlot(endpoint, { slotDir, maxConcurrency: 2, staleMs: 1000, pollMinMs: 10, pollMaxMs: 20 });
  await r0();
  await r1();
});

test('aborts a queued waiter via AbortSignal without leaking slots', async t => {
  const slotDir = await mkdtemp(join(tmpdir(), 'dda-model-abort-'));
  t.after(() => rm(slotDir, { recursive: true, force: true }));

  const endpoint = 'https://api.example.com/v1/responses';
  const holder = await acquireModelSlot(endpoint, { slotDir, maxConcurrency: 1, pollMinMs: 10, pollMaxMs: 20 });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30);
  t.after(() => clearTimeout(timer));

  await assert.rejects(
    acquireModelSlot(endpoint, { slotDir, maxConcurrency: 1, pollMinMs: 10, pollMaxMs: 20, signal: controller.signal }),
    (error) => error?.name === 'AbortError'
  );
  await holder();

  const next = await acquireModelSlot(endpoint, { slotDir, maxConcurrency: 1, pollMinMs: 10, pollMaxMs: 20 });
  await next();
});

test('bypasses loopback hosts unless forceLoopback is enabled', async t => {
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('api.openai.com'), false);

  const prev = process.env.DDA_MODEL_SLOT_DIR;
  delete process.env.DDA_MODEL_SLOT_DIR;
  t.after(() => {
    if (prev !== undefined) process.env.DDA_MODEL_SLOT_DIR = prev;
  });

  const releases = await Promise.all([
    acquireModelSlot('http://127.0.0.1:4321/responses', { maxConcurrency: 1 }),
    acquireModelSlot('http://localhost:4321/responses', { maxConcurrency: 1 })
  ]);
  for (const release of releases) await release();
});

test('noteModelRateLimit pauses subsequent acquisitions for the same host', async t => {
  const slotDir = await mkdtemp(join(tmpdir(), 'dda-model-cooldown-'));
  t.after(() => rm(slotDir, { recursive: true, force: true }));

  const endpoint = 'https://api.example.com/v1/chat/completions';
  await noteModelRateLimit(endpoint, 80, { slotDir });

  const startedAt = Date.now();
  const release = await acquireModelSlot(endpoint, { slotDir, maxConcurrency: 2, pollMinMs: 10, pollMaxMs: 20 });
  const elapsedMs = Date.now() - startedAt;
  await release();

  assert.ok(elapsedMs >= 50, `expected cooldown wait >= 50ms, got ${elapsedMs}ms`);
});
