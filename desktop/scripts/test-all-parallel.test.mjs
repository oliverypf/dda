import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(here, 'test-all-parallel.mjs');

test('test-all-parallel runs direct cargo test --lib and covers harness packages without retired sidecar script', () => {
  const source = readFileSync(scriptPath, 'utf8');
  assert.equal(source.includes('build-openviking-sidecar.mjs'), false);
  assert.match(source, /name:\s*'tauri-rust'[\s\S]*command:\s*'cargo'[\s\S]*args:\s*\['test',\s*'--lib'\]/);
  assert.match(source, /name:\s*'harness-model'/);
  assert.match(source, /name:\s*'harness-core'/);
  assert.match(source, /name:\s*'harmonyos-host'/);
  assert.match(source, /--include-linux-cli/);
  assert.match(source, /DDA_TEST_SUMMARY_PATH/);
});
