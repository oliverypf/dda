import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

import { HarnessFacade } from '../src/harness-facade.mjs';
import { EXIT_CODES } from '../../harness-model/src/index.mjs';

// End-to-end: drive the real runtime through the facade in both in-process
// (default auto mode for read-only/query commands) and subprocess modes.
test('facade drives the real runtime health command in-process by default', async () => {
  const facade = new HarnessFacade();
  if (!existsSync(facade.runtimeEntry)) {
    // Runtime not checked out alongside the packages; skip rather than fail.
    return;
  }
  const outcome = await facade.health({ timeoutMs: 60_000 });
  assert.ok(outcome.result, `expected a parsed result, stderr: ${outcome.stderr}`);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.transport, 'in-process');
  assert.equal(outcome.exitCode, EXIT_CODES.SUCCESS);
  assert.ok(outcome.result.runtime, 'health result should include runtime info');
  assert.equal(outcome.result.runtime.platform, process.platform);

  const info = await facade.supportInfo({ timeoutMs: 15_000 });
  assert.equal(info.ok, true);
  assert.equal(info.transport, 'in-process');
  assert.equal(info.result?.schemaVersion, '1.0');
});

test('facade still drives the real runtime health command over subprocess when requested', async () => {
  const facade = new HarnessFacade({ mode: 'subprocess' });
  if (!existsSync(facade.runtimeEntry)) return;
  const outcome = await facade.health({ timeoutMs: 60_000 });
  assert.ok(outcome.result, `expected a parsed result, stderr: ${outcome.stderr}`);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.transport, 'subprocess');
  assert.equal(outcome.exitCode, EXIT_CODES.SUCCESS);
  assert.equal(outcome.result.runtime.platform, process.platform);
});
