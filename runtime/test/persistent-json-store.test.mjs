import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cleanupStaleTempFiles, persistJsonFile } from '../src/persistent-json-store.mjs';

const directoryFor = (prefix) => mkdtemp(join(tmpdir(), prefix));

test('reclaims an abandoned lock and replaces the JSON snapshot', async () => {
  const directory = await directoryFor('hmcodex-persistence-lock-');
  const storagePath = join(directory, 'state.json');
  const lockPath = `${storagePath}.lock`;
  await writeFile(lockPath, '{"token":"abandoned","pid":1}\n', 'utf8');
  const old = new Date(Date.now() - 60_000);
  await utimes(lockPath, old, old);

  await persistJsonFile(storagePath, { schemaVersion: 'test', value: 1 }, { staleLockMs: 100, lockTimeoutMs: 2_000 });
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')), { schemaVersion: 'test', value: 1 });
  await assert.rejects(() => readFile(lockPath), { code: 'ENOENT' });
});

test('backs off and reports a live lock instead of overwriting it', async () => {
  const directory = await directoryFor('hmcodex-persistence-timeout-');
  const storagePath = join(directory, 'state.json');
  const lockPath = `${storagePath}.lock`;
  await writeFile(lockPath, '{"token":"live","pid":1}\n', 'utf8');
  await assert.rejects(
    () => persistJsonFile(storagePath, { schemaVersion: 'test' }, { lockTimeoutMs: 40, staleLockMs: 60_000, retryDelayMs: 2, maxRetryDelayMs: 4 }),
    (error) => error?.code === 'PERSISTENCE_LOCK_TIMEOUT'
  );
});

test('serializes independent Node processes without EPERM or corrupt JSON', async () => {
  const directory = await directoryFor('hmcodex-persistence-concurrent-');
  const storagePath = join(directory, 'state.json');
  const helperUrl = pathToFileURL(fileURLToPath(new URL('../src/persistent-json-store.mjs', import.meta.url))).href;
  const childCode = `
    import { mergeRecordsById, persistJsonFile } from ${JSON.stringify(helperUrl)};
    const file = process.argv[1];
    const worker = process.argv[2];
    for (let iteration = 0; iteration < 12; iteration += 1) {
      await persistJsonFile(file, { schemaVersion: 'test', records: [{ id: worker, worker, iteration, updatedAtMs: Date.now() }] }, {
        lockTimeoutMs: 15_000,
        merge: (existing, incoming) => mergeRecordsById(existing, incoming, { collection: 'records' })
      });
    }
  `;
  const runWorker = (worker) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', childCode, storagePath, String(worker)], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(`worker ${worker} exited ${code}: ${stderr}`)));
  });

  await Promise.all(Array.from({ length: 6 }, (_, worker) => runWorker(worker)));
  const final = JSON.parse(await readFile(storagePath, 'utf8'));
  assert.equal(final.schemaVersion, 'test');
  assert.equal(final.records.length, 6);
  assert.deepEqual(new Set(final.records.map((record) => record.worker)), new Set(['0', '1', '2', '3', '4', '5']));
});

test('retries cleanly without stealing a live lock when a prior lock vanishes before stat', async () => {
  const directory = await directoryFor('hmcodex-persistence-no-steal-');
  const storagePath = join(directory, 'state.json');
  const lockPath = `${storagePath}.lock`;
  const { acquirePersistentLock } = await import('../src/persistent-json-store.mjs');
  const releaseFirst = await acquirePersistentLock(storagePath, { staleLockMs: 60_000, lockTimeoutMs: 2_000 });
  const pendingSecond = persistJsonFile(storagePath, { schemaVersion: 'test', value: 2 }, {
    staleLockMs: 60_000,
    lockTimeoutMs: 2_000,
    retryDelayMs: 5,
    maxRetryDelayMs: 10
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await releaseFirst();
  const releaseMiddle = await acquirePersistentLock(storagePath, { staleLockMs: 60_000, lockTimeoutMs: 2_000 });
  await new Promise((resolve) => setTimeout(resolve, 40));
  // Middle lock must remain intact until explicitly released.
  const contents = await readFile(lockPath, 'utf8');
  assert.match(contents, /"token"/);
  await releaseMiddle();
  await pendingSecond;
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')), { schemaVersion: 'test', value: 2 });
});

test('reclaims orphaned stale temporary files while preserving fresh temp files', async () => {
  const directory = await directoryFor('hmcodex-persistence-tmp-');
  const storagePath = join(directory, 'state.json');
  const staleTmp = `${storagePath}.999.deadbeef.tmp`;
  const freshTmp = `${storagePath}.999.livecafe.tmp`;
  await writeFile(staleTmp, '{"partial":true}', 'utf8');
  await writeFile(freshTmp, '{"inflight":true}', 'utf8');
  const old = new Date(Date.now() - 60_000);
  await utimes(staleTmp, old, old);

  const removed = await cleanupStaleTempFiles(storagePath, 1_000);
  assert.equal(removed, 1);
  const afterCleanup = await readdir(directory);
  assert.ok(!afterCleanup.includes('state.json.999.deadbeef.tmp'));
  assert.ok(afterCleanup.includes('state.json.999.livecafe.tmp'));

  // persistJsonFile also sweeps stale tmp files automatically under the lock
  const secondStale = `${storagePath}.888.orphan.tmp`;
  await writeFile(secondStale, '{"partial":2}', 'utf8');
  await utimes(secondStale, old, old);
  await persistJsonFile(storagePath, { schemaVersion: 'test', ok: true }, { staleLockMs: 1_000 });
  const afterPersist = await readdir(directory);
  assert.ok(!afterPersist.includes('state.json.888.orphan.tmp'));
  assert.deepEqual(JSON.parse(await readFile(storagePath, 'utf8')), { schemaVersion: 'test', ok: true });
});
