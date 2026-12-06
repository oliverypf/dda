import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { loadOrCatchUpReadModel, rebuildReadModel } from '../src/read-model-rebuilder.mjs';
import { readModelUsage } from '../src/model-usage.mjs';
import { classifyCliFailure, createCliFailureTracker } from '../src/cli-error-diagnostics.mjs';
import { evaluateDeliveryContracts } from '../src/delivery-contracts.mjs';
import { registerPlaywrightTools } from '../src/playwright-host.mjs';
import { isNetworkUrlReviewTool } from '../src/network-policy.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';

test('loadOrCatchUpReadModel incrementally catches up only newly appended runs with exact parity to full rebuild', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-catchup-'));
  const dbPath = join(dir, 'hmcodex.db');
  const projectionPath = join(dir, 'hmcodex.db.read-model.json');
  const store = createHarnessEventStore({ storagePath: dbPath });
  await store.load();

  await store.append({
    runId: 'run-alpha',
    aggregateType: 'TaskRun',
    aggregateId: 'run-alpha',
    kind: 'TaskRunCreated',
    payload: { promptDigest: 'sha256:' + 'a'.repeat(64) }
  });
  await store.append({
    runId: 'run-alpha',
    aggregateType: 'TaskRun',
    aggregateId: 'run-alpha',
    kind: 'TaskRunCompleted',
    payload: { outcomeId: 'out-alpha', outcomeStatus: 'SUCCEEDED' }
  });

  // Initial build persists projection.
  const initial = await loadOrCatchUpReadModel({ eventStore: store, storagePath: projectionPath, now: () => 1000 });
  assert.equal(initial.runCount, 1);
  assert.equal(initial.sourceEventCount, 2);

  // Append a new run and track which iterate() queries are executed.
  await store.append({
    runId: 'run-beta',
    aggregateType: 'TaskRun',
    aggregateId: 'run-beta',
    kind: 'TaskRunCreated',
    payload: { promptDigest: 'sha256:' + 'b'.repeat(64) }
  });
  await store.append({
    runId: 'run-beta',
    aggregateType: 'TaskRun',
    aggregateId: 'run-beta',
    kind: 'ModelUsageRecorded',
    payload: { provider: 'openai', protocol: 'chat-completions', model: 'deepseek', inputTokens: 1000, cachedInputTokens: 800, uncachedInputTokens: 200, outputTokens: 100, cacheReported: true }
  });

  const observedQueries = [];
  const originalIterate = store.iterate.bind(store);
  store.iterate = async function* (opts = {}) {
    observedQueries.push(opts);
    yield* originalIterate(opts);
  };

  const caughtUp = await loadOrCatchUpReadModel({ eventStore: store, storagePath: projectionPath, now: () => 2000 });
  assert.deepEqual(observedQueries.map((q) => ({ runId: q.runId, minSequence: q.minSequence })), [
    { runId: 'run-beta', minSequence: 0 }
  ]);

  // Exact parity against a clean full rebuild.
  store.iterate = originalIterate;
  const full = await rebuildReadModel({ eventStore: store, now: () => 2000 });
  assert.deepEqual(caughtUp, full);

  // Corrupt cache falls back cleanly to full rebuild.
  await writeFile(projectionPath, '{"corrupt":true}', 'utf8');
  const recovered = await loadOrCatchUpReadModel({ eventStore: store, storagePath: projectionPath, now: () => 2000 });
  assert.deepEqual(recovered, full);

  // readModelUsage queries SQLite with kind filtering only.
  const usageQueries = [];
  store.iterate = async function* (opts = {}) {
    usageQueries.push(opts);
    yield* originalIterate(opts);
  };
  const usage = await readModelUsage(store);
  assert.equal(usage.calls, 1);
  assert.equal(usage.cachedInputTokens, 800);
  assert.deepEqual(usageQueries[0]?.kinds, ['ModelUsageRecorded', 'ModelEgressRecorded']);
});

test('CLI diagnostics classify git syntax/network failures and circuit-break repeated push loops in taskRunner', async (t) => {
  const syntax = classifyCliFailure({
    command: 'git',
    args: ['commit', '-m', 'feat: x', '- runtime: broken'],
    exitCode: 129,
    stderr: "error: unknown switch ` '\nusage: git commit ..."
  });
  assert.equal(syntax?.category, 'CLI_ARGUMENT_SYNTAX');
  assert.equal(syntax?.circuitBreakable, false);

  const tracker = createCliFailureTracker({ circuitBreakThreshold: 3 });
  for (let i = 1; i <= 3; i += 1) {
    const diag = tracker.observeFailure({
      command: 'git',
      args: ['push', 'origin', 'feat/x'],
      exitCode: 128,
      stderr: "fatal: unable to access 'https://github.com/org/repo.git/': schannel: server closed abruptly (missing close_notify)"
    });
    assert.equal(diag.category, 'NETWORK_PROXY_TLS');
    assert.equal(diag.circuitBroken, i === 3);
  }

  // End-to-end inside taskRunner: 3 consecutive network push failures force conclusion on turn 4 (no tools).
  const registry = new ToolRegistry({ allowSideEffects: true });
  let pushAttempts = 0;
  registry.register({
    name: 'shell.execute',
    description: 'Run shell command',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } },
      required: ['command']
    },
    handler: () => {
      pushAttempts += 1;
      return {
        ok: false,
        exitCode: 128,
        cwd: '.',
        stdout: '',
        stderr: "fatal: unable to access 'https://github.com/oliverypf/dda.git/': Failed to connect to github.com:443 after 21000 ms: Could not connect to server"
      };
    }
  });

  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  let req = 0;
  const seenToolChoices = [];
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture',
    async *stream({ toolChoice }) {
      seenToolChoices.push(toolChoice);
      req += 1;
      if (req <= 3) {
        yield { type: 'tool-call', id: `call-${req}`, name: 'shell.execute', arguments: JSON.stringify({ command: 'git', args: ['push', 'origin', 'main'] }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: '推送因网络连接失败中止。' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'cli-circuit-fixture'));
  await root.plugin(taskRunnerPlugin);

  const result = await root.taskRunner.run({
    prompt: '提交并推送代码',
    originalGoal: '提交并推送代码',
    workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    taskClass: 'execution'
  });
  assert.equal(pushAttempts, 3);
  assert.equal(seenToolChoices[3], 'none', '4th model turn should enforce toolChoice=none after circuit breaker trips');
  assert.match(result.text, /推送因网络连接失败中止/);
});

test('evaluateDeliveryContracts enforces both git commit and git push completion contracts', () => {
  const failedCommit = evaluateDeliveryContracts({
    prompt: '提交代码',
    actions: [{ name: 'shell.execute', command: 'git', args: ['commit', '-m', 'x'], state: 'FAILED' }]
  });
  assert.equal(failedCommit?.reasonCode, 'GIT_COMMIT_FAILED');
  assert.equal(failedCommit?.status, 'FAIL');

  const failedPush = evaluateDeliveryContracts({
    prompt: '提交并推送代码',
    actions: [
      { name: 'shell.execute', command: 'git', args: ['commit', '-m', 'x'], state: 'SUCCEEDED' },
      { name: 'shell.execute', command: 'git', args: ['push', 'origin', 'main'], state: 'FAILED' }
    ]
  });
  assert.equal(failedPush?.reasonCode, 'GIT_PUSH_FAILED');
  assert.equal(failedPush?.nextAction, 'RETRY_GIT_PUSH');

  const ok = evaluateDeliveryContracts({
    prompt: '提交并推送代码',
    actions: [
      { name: 'shell.execute', command: 'git', args: ['commit', '-m', 'x'], state: 'SUCCEEDED' },
      { name: 'shell.execute', command: 'git', args: ['push', 'origin', 'main'], state: 'SUCCEEDED' }
    ]
  });
  assert.equal(ok, undefined);
});

test('interactive browser tools enforce session lifecycle, persistent profile validation, and SSRF allowlists', async () => {
  assert.equal(isNetworkUrlReviewTool('browser.interact'), true);
  const calls = [];
  const worker = {
    async open(payload) {
      calls.push({ op: 'open', payload });
      return { ok: true, url: payload.url, title: 'Inbox', text: 'Welcome', sessionOpen: Boolean(payload.keepSession), interactive: [{ index: 1, tag: 'button', text: 'Next' }] };
    },
    async interact(payload) {
      calls.push({ op: 'interact', payload });
      return { ok: true, url: 'https://mail.example.test/inbox', title: 'Inbox', text: 'Updated', interactive: [] };
    }
  };
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerPlaywrightTools(registry, worker, {
    runId: 'run-browser-1',
    targets: [{ host: 'mail.example.test' }]
  });

  // Rejects interact before any open(keepSession: true).
  await assert.rejects(registry.invoke('browser.interact', { action: 'snapshot' }), /BROWSER_SESSION_NOT_OPEN/);

  // Rejects unsafe persistentProfile traversal.
  await assert.rejects(
    registry.invoke('browser.open', { url: 'https://mail.example.test/', persistentProfile: '../escape' }),
    /BROWSER_PROFILE_INVALID/
  );

  // Rejects loopback SSRF.
  await assert.rejects(
    registry.invoke('browser.open', { url: 'http://127.0.0.1:8080/', keepSession: true }),
    /BROWSER_TARGET_FORBIDDEN/
  );

  // Open with keepSession + persistentProfile, then interact cleanly.
  const opened = await registry.invoke('browser.open', {
    url: 'https://mail.example.test/home',
    keepSession: true,
    persistentProfile: 'work-mail',
    includeInteractive: true
  });
  assert.equal(opened.sessionOpen, true);
  assert.equal(calls[0].payload.persistentProfile, 'work-mail');

  const interacted = await registry.invoke('browser.interact', { action: 'click', text: 'Next' });
  assert.equal(interacted.text, 'Updated');
  assert.equal(calls[1].payload.action, 'click');
});
