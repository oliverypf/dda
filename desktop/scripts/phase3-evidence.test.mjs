import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, 'phase3-evidence.mjs');

test('phase3 evidence check passes and writes artifact', () => {
  const result = spawnSync(process.execPath, [script], { cwd: resolve(here, '..'), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr ?? 'phase3 evidence failed');
  assert.match(result.stdout, /"total": 19/);
  assert.match(result.stdout, /WINDOWS_PHASE3_EVIDENCE\.json/);
  const jsonText = result.stdout.trim().replace(/\r?\nartifact=[^\r\n]*$/u, '');
  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.total, 19);
  assert.deepEqual(parsed.missing, []);
});

test('phase3 evidence check fails closed and lists missing items when markers are absent', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-phase3-neg-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dummyMain = join(dir, 'main.ts');
  const dummyCss = join(dir, 'styles.css');
  await writeFile(dummyMain, 'export const empty = true;\n', 'utf8');
  await writeFile(dummyCss, 'body { color: #000; }\n', 'utf8');
  const result = spawnSync(
    process.execPath,
    [script, '--main', dummyMain, '--styles', dummyCss, '--no-write'],
    { cwd: resolve(here, '..'), encoding: 'utf8' }
  );
  assert.equal(result.status, 1, result.stdout);
  const parsed = JSON.parse(result.stdout);
  assert.ok(parsed.missing.includes('S3-06-runs-page'));
  assert.ok(parsed.missing.includes('S3-09-a11y'));
});
