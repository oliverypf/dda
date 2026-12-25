import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { RuntimeSafetyMonitor, RestrictedWindowsExecutor, CAPABILITIES, EXECUTION_MODES } from '../src/safety-executor.mjs';
import { LinuxPosixExecutor } from '../src/platform/executor.mjs';
import { ToolRegistry, TOOL_ERROR_CODES, ToolRegistryError, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { createExplicitLeaseProvider, registerExecutorTools, pickDeclared, fitProcessOutputToRegistryBudget } from '../src/controlled-tools.mjs';
import { MAX_BOUNDED_OUTPUT } from '../src/runtime-safety-monitor.mjs';
import { textDigest } from '../src/text-patch.mjs';
import { createTaskProgress } from '../src/task-harness.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { isValidWrittenFileEvidence, resumeWrittenFiles } from '../src/task-file-harness.mjs';
import { createToolResultHook } from '../src/host/task-runner-hooks.mjs';
import { argValue, hasFlag, runWithCliContext } from '../src/host/cli-args-and-commands.mjs';

const setupPatch = async (t, content, { Executor = RestrictedWindowsExecutor, corruptBytesWritten = false } = {}) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-fix1-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'source.txt'), content);
  const monitor = new RuntimeSafetyMonitor({ mode: EXECUTION_MODES.CONTROLLED, workspaceRoot: root });
  const workspace = new ReadonlyWorkspace(root);
  const registry = new ToolRegistry({ allowSideEffects: true });
  let leases = 0;
  const executor = new Executor({ monitor });
  if (corruptBytesWritten) {
    let first = true;
    const original = executor.writeFile.bind(executor);
    executor.writeFile = async (...args) => {
      const result = await original(...args);
      if (first) { first = false; return { ...result, bytesWritten: 1.5 }; }
      return result;
    };
  }
  const leaseProvider = async (request) => {
    leases++;
    return createExplicitLeaseProvider({
      monitor,
      capabilities: [CAPABILITIES.WRITE_FILE, CAPABILITIES.SHELL, CAPABILITIES.TEST]
    })(request);
  };
  // Wrap to count while still issuing real leases.
  const countedProvider = createExplicitLeaseProvider({
    monitor,
    capabilities: [CAPABILITIES.WRITE_FILE, CAPABILITIES.SHELL, CAPABILITIES.TEST]
  });
  const trackingProvider = async (...args) => { leases++; return countedProvider(...args); };
  trackingProvider.canLease = countedProvider.canLease;
  Object.defineProperty(trackingProvider, 'approvedCommands', { value: countedProvider.approvedCommands });
  registerExecutorTools(registry, executor, { workspace, leaseProvider: trackingProvider });
  return { root, registry, workspace, leases: () => leases, executor, monitor };
};

test('T1 pickDeclared strips undeclared fields from side-effect tool outputs', async (t) => {
  const fake = {
    async shell() { return { ok: true, timedOut: false, aborted: false, truncated: false, stdout: '', stderr: '', action: 'shell', cwd: '.', exitCode: 0, state: 'OBSERVED', extra: 1 }; },
    async writeFile() { return { ok: true, action: 'write_file', path: 'a.txt', bytesWritten: 1, contentDigest: 'sha256:' + 'a'.repeat(64), lease: null, state: 'OBSERVED', extra: true }; },
    async test() { return { ok: true, timedOut: false, aborted: false, truncated: false, stdout: '', stderr: '', action: 'test', cwd: '.', state: 'OBSERVED', noise: 'x' }; }
  };
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerExecutorTools(registry, fake, {
    leaseProvider: async () => ({ id: 'L' }),
    networkAdapter: { async request() { return { ok: true, status: 200, aborted: false, timedOut: false, truncated: false, body: '', durationMs: 1, action: 'network_request', leaked: 1 }; } }
  });
  for (const name of ['shell.execute', 'file.write', 'test.execute', 'network.request']) {
    const input = name === 'file.write' ? { path: 'a.txt', content: 'x' }
      : name === 'network.request' ? { host: 'example.com' }
        : { command: 'node' };
    const out = await registry.invoke(name, input);
    assert.equal(out.ok, true);
    assert.equal('extra' in out, false);
    assert.equal('noise' in out, false);
    assert.equal('leaked' in out, false);
  }
  assert.deepEqual(pickDeclared({ a: 1, b: 2 }, { properties: { a: {} } }), { a: 1 });
});

test('T2 LinuxPosixExecutor file.patch succeeds without TOOL_INVALID_OUTPUT', async (t) => {
  const { root, registry } = await setupPatch(t, 'before\n', { Executor: LinuxPosixExecutor });
  const result = await registry.invoke('file.patch', {
    path: 'source.txt',
    expectedDigest: textDigest('before\n'),
    replacements: [{ oldText: 'before', newText: 'after' }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.action, 'patch_file');
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'after\n');
  assert.equal(result.afterDigest, textDigest('after\n'));
});

test('T3 identical patch resend is idempotentReplay without a second lease', async (t) => {
  const { root, registry, leases } = await setupPatch(t, 'before\n', { Executor: LinuxPosixExecutor });
  const req = { path: 'source.txt', replacements: [{ oldText: 'before', newText: 'after' }] };
  const first = await registry.invoke('file.patch', req);
  assert.equal(first.ok, true);
  assert.notEqual(first.idempotentReplay, true);
  const beforeLeases = leases();
  const second = await registry.invoke('file.patch', req);
  assert.equal(second.idempotentReplay, true);
  assert.equal(second.bytesWritten, 0);
  assert.equal(second.lease, null);
  assert.equal(leases(), beforeLeases);
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'after\n');
});

test('T3c AFTER_EFFECT then resend yields idempotentReplay; file bytes unchanged', async (t) => {
  const { root, registry, leases } = await setupPatch(t, 'before\n', { Executor: LinuxPosixExecutor, corruptBytesWritten: true });
  const req = { path: 'source.txt', replacements: [{ oldText: 'before', newText: 'after' }] };
  await assert.rejects(() => registry.invoke('file.patch', req), (error) => {
    assert.equal(error.code, TOOL_ERROR_CODES.OUTPUT_AFTER_EFFECT);
    assert.equal(error.details?.cause, TOOL_ERROR_CODES.INVALID_OUTPUT);
    return true;
  });
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'after\n');
  const afterFirst = leases();
  assert.ok(afterFirst >= 1);
  const replay = await registry.invoke('file.patch', req);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.ok, true);
  assert.equal(leases(), afterFirst);
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'after\n');
});

test('T3b ledger eviction then resend with expectedDigest stays PATCH_STALE_DIGEST (no double write)', async (t) => {
  const { root, registry } = await setupPatch(t, 'v0\n', { Executor: LinuxPosixExecutor });
  // Fill ledger with 64 other paths so the first entry is evicted.
  for (let i = 0; i < 64; i++) {
    await writeFile(join(root, `f${i}.txt`), 'a');
    await registry.invoke('file.patch', {
      path: `f${i}.txt`,
      replacements: [{ oldText: 'a', newText: 'b' }]
    });
  }
  // Original source.txt was never patched in this registry; patch it once, then
  // evict by filling again is heavy — instead patch source, then flood 64, then
  // try to re-apply the same patch against already-patched content with stale digest.
  await writeFile(join(root, 'source.txt'), 'before\n');
  await registry.invoke('file.patch', {
    path: 'source.txt',
    replacements: [{ oldText: 'before', newText: 'after' }]
  });
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'after\n');
  for (let i = 0; i < 64; i++) {
    await writeFile(join(root, `g${i}.txt`), 'x');
    await registry.invoke('file.patch', {
      path: `g${i}.txt`,
      replacements: [{ oldText: 'x', newText: 'y' }]
    });
  }
  const before = await readFile(join(root, 'source.txt'), 'utf8');
  await assert.rejects(() => registry.invoke('file.patch', {
    path: 'source.txt',
    expectedDigest: textDigest('before\n'),
    replacements: [{ oldText: 'before', newText: 'after' }]
  }), /PATCH_STALE_DIGEST/);
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), before);
});

test('T4 changed file after successful patch rejects resend as PATCH_STALE_DIGEST', async (t) => {
  const { root, registry } = await setupPatch(t, 'before\n', { Executor: LinuxPosixExecutor });
  await registry.invoke('file.patch', { path: 'source.txt', replacements: [{ oldText: 'before', newText: 'after' }] });
  await writeFile(join(root, 'source.txt'), 'other\n');
  await assert.rejects(() => registry.invoke('file.patch', {
    path: 'source.txt', replacements: [{ oldText: 'before', newText: 'after' }]
  }), /PATCH_STALE_DIGEST/);
});

test('T5 restoring beforeDigest allows a normal re-apply', async (t) => {
  const { root, registry, leases } = await setupPatch(t, 'before\n', { Executor: LinuxPosixExecutor });
  await registry.invoke('file.patch', { path: 'source.txt', replacements: [{ oldText: 'before', newText: 'after' }] });
  await writeFile(join(root, 'source.txt'), 'before\n');
  const beforeLeases = leases();
  const again = await registry.invoke('file.patch', { path: 'source.txt', replacements: [{ oldText: 'before', newText: 'after' }] });
  assert.equal(again.ok, true);
  assert.notEqual(again.idempotentReplay, true);
  assert.ok(leases() > beforeLeases);
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'after\n');
});

test('T6 resend without digest where newText contains oldText does not double-apply', async (t) => {
  const { root, registry } = await setupPatch(t, 'ab\n', { Executor: LinuxPosixExecutor });
  const req = { path: 'source.txt', replacements: [{ oldText: 'ab', newText: 'abab' }] };
  await registry.invoke('file.patch', req);
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'abab\n');
  const replay = await registry.invoke('file.patch', req);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'abab\n');
});

test('T7 file.write idempotent replay', async (t) => {
  const { root, registry, leases } = await setupPatch(t, 'old', { Executor: LinuxPosixExecutor });
  const first = await registry.invoke('file.write', { path: 'source.txt', content: 'new' });
  assert.equal(first.ok, true);
  const n = leases();
  const second = await registry.invoke('file.write', { path: 'source.txt', content: 'new' });
  assert.equal(second.idempotentReplay, true);
  assert.equal(leases(), n);
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'new');
});

test('T8 executor return keys are a subset of output schema properties', async (t) => {
  const { registry } = await setupPatch(t, 'x', { Executor: LinuxPosixExecutor });
  const write = await registry.invoke('file.write', { path: 'source.txt', content: 'y' });
  const writeSchema = registry.list().find((tool) => tool.name === 'file.write').outputSchema;
  for (const key of Object.keys(write)) assert.ok(key in writeSchema.properties, key);
  await writeFile(join((await setupPatch(t, 'before\n', { Executor: LinuxPosixExecutor })).root, 'noop'), ''); // keep t hooks
});

test('T8b Windows executor keys ⊆ schema (no state on write is fine)', async (t) => {
  const { registry, root } = await setupPatch(t, 'before\n');
  const patched = await registry.invoke('file.patch', {
    path: 'source.txt', replacements: [{ oldText: 'before', newText: 'after' }]
  });
  const schema = registry.list().find((tool) => tool.name === 'file.patch').outputSchema;
  for (const key of Object.keys(patched)) assert.ok(key in schema.properties, key);
  assert.equal(await readFile(join(root, 'source.txt'), 'utf8'), 'after\n');
});

test('T9 side-effect invalid output becomes TOOL_OUTPUT_AFTER_EFFECT', async () => {
  const registry = new ToolRegistry({ allowSideEffects: true });
  registry.register({
    name: 'file.write',
    readOnly: false,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: { ok: { const: true }, state: { type: 'string', enum: ['OBSERVED'] } },
      required: ['ok'],
      additionalProperties: false
    },
    handler: () => ({ ok: true, state: 'UNKNOWN' })
  });
  await assert.rejects(() => registry.invoke('file.write', {}), (error) => {
    assert.ok(error instanceof ToolRegistryError);
    assert.equal(error.code, TOOL_ERROR_CODES.OUTPUT_AFTER_EFFECT);
    assert.equal(error.details.cause, TOOL_ERROR_CODES.INVALID_OUTPUT);
    return true;
  });
});

test('T10 read-only invalid output stays TOOL_INVALID_OUTPUT', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace.read',
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: { ok: { const: true } },
      required: ['ok'],
      additionalProperties: false
    },
    handler: () => ({ wrong: true })
  });
  await assert.rejects(() => registry.invoke('workspace.read', {}), /TOOL_INVALID_OUTPUT/);
});

test('T11 side-effect oversized output becomes TOOL_OUTPUT_AFTER_EFFECT with TOO_LARGE cause', async () => {
  const registry = new ToolRegistry({ allowSideEffects: true, maxOutputBytes: 32, maxOutputChars: 32 });
  registry.register({
    name: 'file.write',
    readOnly: false,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: { ok: { const: true }, body: { type: 'string' } },
      required: ['ok', 'body'],
      additionalProperties: false
    },
    handler: () => ({ ok: true, body: 'x'.repeat(80) })
  });
  await assert.rejects(() => registry.invoke('file.write', {}), (error) => {
    assert.equal(error.code, TOOL_ERROR_CODES.OUTPUT_AFTER_EFFECT);
    assert.equal(error.details.cause, TOOL_ERROR_CODES.OUTPUT_TOO_LARGE);
    return true;
  });
});

test('T12 task-runner surfaces effectApplied for TOOL_OUTPUT_AFTER_EFFECT', async () => {
  const registry = new ToolRegistry({ allowSideEffects: true });
  registry.register({
    name: 'file.patch',
    readOnly: false,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    outputSchema: {
      type: 'object',
      properties: { ok: { const: true }, state: { type: 'string', enum: ['OBSERVED'] } },
      required: ['ok'],
      additionalProperties: false
    },
    handler: () => ({ ok: true, state: 'UNKNOWN' })
  });
  const events = [];
  const requests = [];
  const root = new Context();
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture', protocol: 'fixture', model: 'after-effect',
    async *stream(request) {
      requests.push(request);
      if (requests.length === 1) yield { type: 'tool-call', id: 'c1', name: 'file.patch', arguments: '{}' };
      else yield { type: 'text-delta', text: 'done' };
      yield { type: 'finish', reason: { kind: requests.length === 1 ? 'tool-calls' : 'stop' } };
    }
  }), 'after-effect'));
  await root.plugin(taskRunnerPlugin);
  try {
    await root.taskRunner.run({
      prompt: 'patch once',
      workspace: { granted: true, rootLabel: 'f', snapshotDigest: 'sha256:x', entries: [], sections: [] },
      mode: 'CONTROLLED',
      onEvent: (event) => events.push(event)
    });
    const result = events.find((event) => event.kind === 'tool.result');
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'TOOL_OUTPUT_AFTER_EFFECT');
    assert.equal(result.effectApplied, true);
    assert.equal(result.nextAction, 'READ_CURRENT_FILE_DO_NOT_RESEND');
    const toolMsg = requests[1].messages.find((message) => message.source?.kind === 'tool');
    const body = JSON.parse(toolMsg.content[0].content[0].text);
    assert.equal(body.effectApplied, true);
    assert.equal(body.nextAction, 'READ_CURRENT_FILE_DO_NOT_RESEND');
  } finally {
    await root.fiber.dispose();
  }
});

test('T13 harness counters for writesApplied / unverified / idempotent', () => {
  const progress = createTaskProgress();
  progress.observe({ kind: 'lease.consumed', payload: { capability: 'file.write', ok: true } });
  progress.observe({ kind: 'tool.result', payload: { name: 'file.patch', ok: false, errorCode: 'TOOL_OUTPUT_AFTER_EFFECT', effectApplied: true } });
  progress.observe({ kind: 'tool.result', payload: { name: 'file.patch', ok: true, idempotentReplay: true } });
  progress.observe({ kind: 'tool.result', payload: { name: 'file.write', ok: true } });
  const snap = progress.snapshot();
  assert.equal(snap.writesApplied, 1);
  assert.equal(snap.writesAppliedUnverified, 1);
  assert.equal(snap.idempotentReplays, 1);
  assert.equal(snap.successfulWrites, 1);
});

test('T14 resumeWrittenFiles ignores TaskWriteEffectUnverified', async () => {
  const files = await resumeWrittenFiles({
    events: [{
      runId: 'r1', eventId: 'e1', kind: 'TaskWriteEffectUnverified',
      payload: { payload: { name: 'file.patch', errorCode: 'TOOL_OUTPUT_AFTER_EFFECT' } }
    }],
    sourceRunId: 'r1',
    checkpointDigest: 'sha256:' + 'a'.repeat(64),
    threadId: 't',
    promptDigest: 'sha256:' + 'b'.repeat(64),
    workspace: { read: async () => assert.fail('should not read') },
    mode: 'CONTROLLED'
  }).catch((error) => error);
  // Lineage invalid without TaskRunCreated — ensure Unverified alone cannot invent writes.
  assert.ok(files instanceof Error || Array.isArray(files));
  if (Array.isArray(files)) assert.equal(files.length, 0);
});

const kdsPrompts = ['编译exe', '继续', '继续', '继续'];
const resumeLineage = (prompts = ['Create the first file', 'Add another file', '继续']) => {
  const events = prompts.flatMap((prompt, index) => {
    const runId = `r${index}`;
    return [
      { runId, kind: 'TaskRunCreated', payload: {
        requestedMode: 'CONTROLLED', promptDigest: textDigest(prompt),
        ...(index > 0 ? { sourceRunId: `r${index - 1}`, sourceCheckpointDigest: textDigest(`checkpoint-${index - 1}`) } : {})
      } },
      { runId, eventId: `write-${index}`, kind: 'TaskFileWritten', payload: {
        name: 'file.write', path: `${runId}.txt`, contentDigest: textDigest(`content-${index}`),
        outputDigest: textDigest(`output-${index}`)
      } },
      { runId, kind: 'ThreadCheckpointCommitted', payload: {
        threadId: 'thread', checkpointDigest: textDigest(`checkpoint-${index}`), checkpoint: { runId }
      } }
    ];
  });
  return {
    events, sourceRunId: `r${prompts.length - 1}`, checkpointDigest: textDigest(`checkpoint-${prompts.length - 1}`),
    threadId: 'thread', promptDigest: textDigest(prompts.at(-1)), mode: 'CONTROLLED',
    workspace: { read: async () => assert.fail('invalid lineage must not read the workspace') }
  };
};

const assertRestoredLineage = async (facts) => {
  const reads = [];
  facts.workspace.read = async (path, limit) => {
    reads.push([path, limit]);
    const write = facts.events.find(event => event.kind === 'TaskFileWritten' && event.payload.path === path);
    assert.ok(write, `unexpected workspace read: ${path}`);
    return { digest: write.payload.contentDigest };
  };
  const indices = facts.events.filter(event => event.kind === 'TaskRunCreated').map((_, index) => index);
  assert.deepEqual(await resumeWrittenFiles(facts), indices.map(index => ({
    id: `write-${index}`, name: 'file.write', path: `r${index}.txt`,
    contentDigest: textDigest(`content-${index}`), outputDigest: textDigest(`output-${index}`),
    state: 'SUCCEEDED', sourceEventId: `write-${index}`
  })));
  assert.deepEqual(reads, indices.map(index => [`r${index}.txt`, 1]));
};

test('T15 resumeWrittenFiles restores multi-turn lineage with differing ancestor prompt digests', async () => {
  await assertRestoredLineage(resumeLineage());
});

test('T16 resumeWrittenFiles rejects an invalid selected source prompt digest', async () => {
  const facts = resumeLineage();
  facts.events.find(event => event.runId === facts.sourceRunId && event.kind === 'TaskRunCreated')
    .payload.promptDigest = 'sha256:bad';
  await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_LINEAGE_INVALID' });
});

test('T17 resumeWrittenFiles rejects cross-thread checkpoints in the source or ancestors', async () => {
  for (const runId of ['r3', 'r2', 'r1', 'r0']) {
    const facts = resumeLineage(kdsPrompts);
    facts.events.find(event => event.runId === runId && event.kind === 'ThreadCheckpointCommitted')
      .payload.threadId = 'another-thread';
    await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_LINEAGE_INVALID' });
  }
});

test('T18 resumeWrittenFiles rejects invalid ancestor prompt digests', async () => {
  for (const runId of ['r2', 'r1', 'r0']) {
    for (const promptDigest of [undefined, null, 42, '', 'sha256:bad', `sha256:${'g'.repeat(64)}`, 'a'.repeat(64)]) {
      const facts = resumeLineage(kdsPrompts);
      facts.events.find(event => event.runId === runId && event.kind === 'TaskRunCreated')
        .payload.promptDigest = promptDigest;
      await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_LINEAGE_INVALID' });
    }
  }
});

test('T19 resumeWrittenFiles rejects a tampered middle ancestor in same-thread multi-turn lineage', async () => {
  for (const [scenario, tampered] of [
    ['checkpoint digest does not match the child sourceCheckpointDigest', { checkpointDigest: textDigest('checkpoint-0') }],
    ['checkpoint runId differs from the middle ancestor', { checkpoint: { runId: 'r0' } }]
  ]) {
    const facts = resumeLineage(kdsPrompts);
    const middle = facts.events.find(event => event.runId === 'r1' && event.kind === 'ThreadCheckpointCommitted');
    Object.assign(middle.payload, tampered);
    await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_LINEAGE_INVALID' }, scenario);
  }
});

for (const [scenario, prompts, continuation] of [
  ['KDS root plus three resumed rounds', kdsPrompts, '继续'],
  ['KDS lineage with new continuation text', kdsPrompts, '帮我再看看'],
  ['first continuation from the root', ['编译exe'], '继续'],
  ['eight-run lineage', ['编译exe', ...Array(7).fill('继续')], '帮我再看看'],
  ['sixty-four-run lineage', ['编译exe', ...Array(63).fill('继续')], '帮我再看看']
]) {
  test(`resumeWrittenFiles restores all writes: ${scenario}`, async () => {
    const facts = resumeLineage(prompts);
    facts.promptDigest = textDigest(continuation);
    await assertRestoredLineage(facts);
  });
}

test('resumeWrittenFiles keeps a continue going when a previously written file has changed or disappeared', async () => {
  const facts = resumeLineage(['继续']);
  facts.workspace.read = async (path) => {
    if (path === 'missing.txt') throw new Error('WORKSPACE_NOT_FOUND:missing.txt');
    return { digest: 'sha256:' + 'c'.repeat(64) };
  };
  assert.deepEqual(await resumeWrittenFiles(facts), []);

  const matching = resumeLineage(['Create the first file', '继续']);
  matching.workspace.read = async (path) => {
    const write = matching.events.find((event) => event.kind === 'TaskFileWritten' && event.payload.path === path);
    if (path === 'r0.txt') return { digest: 'sha256:' + 'd'.repeat(64) };
    return { digest: write.payload.contentDigest };
  };
  const restored = await resumeWrittenFiles(matching);
  assert.deepEqual(restored.map((file) => file.path), ['r1.txt']);
});

test('resumeWrittenFiles rejects invalid current continuation prompt digests', async () => {
  for (const promptDigest of [undefined, null, 42, '', 'sha256:bad', `sha256:${'g'.repeat(64)}`, 'a'.repeat(64)]) {
    const facts = resumeLineage(kdsPrompts);
    facts.promptDigest = promptDigest;
    await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_LINEAGE_INVALID' });
  }
});

test('resumeWrittenFiles validates creation count, mode and parent checkpoint digest at every round', async () => {
  for (const runId of ['r3', 'r2', 'r1', 'r0']) {
    for (const scenario of ['missing creation', 'duplicate creation', 'wrong mode', 'invalid parent digest']) {
      const facts = resumeLineage(kdsPrompts);
      const created = facts.events.find(event => event.runId === runId && event.kind === 'TaskRunCreated');
      if (scenario === 'missing creation') facts.events = facts.events.filter(event => event !== created);
      if (scenario === 'duplicate creation') facts.events.push(structuredClone(created));
      if (scenario === 'wrong mode') created.payload.requestedMode = 'READ_ONLY';
      if (scenario === 'invalid parent digest') {
        if (runId === 'r0') continue;
        created.payload.sourceCheckpointDigest = 'sha256:bad';
      }
      await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_LINEAGE_INVALID' }, `${runId}: ${scenario}`);
    }
  }
});

test('resumeWrittenFiles rejects cycles and lineages deeper than sixty-four runs', async () => {
  const cycle = resumeLineage(kdsPrompts);
  Object.assign(cycle.events[0].payload, { sourceRunId: cycle.sourceRunId, sourceCheckpointDigest: cycle.checkpointDigest });
  for (const facts of [cycle, resumeLineage(['编译exe', ...Array(64).fill('继续')])]) {
    await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_LINEAGE_INVALID' });
  }
});

test('resumeWrittenFiles accepts presentation and drama build/patch writes and inspects pptx digests', async () => {
  const facts = resumeLineage(['制作PPT和短剧', '继续']);
  const pptxDigest = textDigest('pptx-bytes');
  const previewDigest = textDigest('preview-html');
  const mp4Digest = textDigest('mp4-bytes');
  const srtDigest = textDigest('srt-text');
  facts.events = [
    facts.events[0],
    {
      runId: 'r0', eventId: 'write-pptx', kind: 'TaskFileWritten',
      payload: { name: 'presentation.build', path: 'docs/deck.pptx', contentDigest: pptxDigest, outputDigest: textDigest('out-pptx') }
    },
    {
      runId: 'r0', eventId: 'write-preview', kind: 'TaskFileWritten',
      payload: { name: 'presentation.patch', path: 'docs/deck-preview.html', contentDigest: previewDigest, outputDigest: textDigest('out-preview') }
    },
    facts.events[2],
    facts.events[3],
    {
      runId: 'r1', eventId: 'write-mp4', kind: 'TaskFileWritten',
      payload: { name: 'drama.build', path: 'docs/short.mp4', contentDigest: mp4Digest, outputDigest: textDigest('out-mp4') }
    },
    {
      runId: 'r1', eventId: 'write-srt', kind: 'TaskFileWritten',
      payload: { name: 'drama.patch', path: 'docs/short.srt', contentDigest: srtDigest, outputDigest: textDigest('out-srt') }
    },
    facts.events[5]
  ];
  facts.workspace = {
    read: async (path) => {
      if (path === 'docs/deck.pptx' || path === 'docs/short.mp4') throw new Error(`WORKSPACE_BINARY_FILE:${path}`);
      if (path === 'docs/deck-preview.html') return { digest: previewDigest };
      if (path === 'docs/short.srt') return { digest: srtDigest };
      throw new Error(`WORKSPACE_NOT_FOUND:${path}`);
    },
    readForInspection: async (path) => {
      if (path === 'docs/deck.pptx') return { digest: pptxDigest };
      throw new Error(`WORKSPACE_BINARY_FILE:${path}`);
    }
  };

  const restored = await resumeWrittenFiles(facts);
  assert.deepEqual(
    restored.map((item) => [item.name, item.path]),
    [
      ['presentation.build', 'docs/deck.pptx'],
      ['presentation.patch', 'docs/deck-preview.html'],
      ['drama.patch', 'docs/short.srt']
    ]
  );
});

test('resumeWrittenFiles accepts FULL_ACCESS absolute paths and drops them if no longer readable', async () => {
  const winPath = 'C:\\Users\\User\\Desktop\\outside-report.md';
  const posixPath = '/tmp/outside-report.md';
  const winDigest = textDigest('win-outside');
  const posixDigest = textDigest('posix-outside');
  const facts = resumeLineage(['写桌面报告', '继续']);
  facts.events = [
    facts.events[0],
    {
      runId: 'r0', eventId: 'write-win', kind: 'TaskFileWritten',
      payload: { name: 'file.write', path: winPath, contentDigest: winDigest, outputDigest: textDigest('out-win') }
    },
    facts.events[2],
    facts.events[3],
    {
      runId: 'r1', eventId: 'write-posix', kind: 'TaskFileWritten',
      payload: { name: 'file.patch', path: posixPath, contentDigest: posixDigest, outputDigest: textDigest('out-posix') }
    },
    facts.events[5]
  ];

  // Readable under FULL_ACCESS -> both restored
  facts.workspace = {
    read: async (path) => {
      if (path === winPath) return { digest: winDigest };
      if (path === posixPath) return { digest: posixDigest };
      throw new Error(`WORKSPACE_NOT_FOUND:${path}`);
    }
  };
  const restored = await resumeWrittenFiles(facts);
  assert.deepEqual(restored.map((item) => item.path), [winPath, posixPath]);

  // Denied after switching back to REQUIRE_APPROVAL -> gracefully dropped without throwing
  facts.workspace = {
    read: async () => { throw new Error('WORKSPACE_PATH_FORBIDDEN'); }
  };
  assert.deepEqual(await resumeWrittenFiles(facts), []);
});

test('resumeWrittenFiles still rejects invalid tools, unsafe paths, and malformed digests with RECOVERY_FILE_EVIDENCE_INVALID', async () => {
  for (const badTool of ['shell.execute', 'workspace.read', 'unknown.tool', undefined]) {
    const facts = resumeLineage(['继续']);
    facts.events[1].payload.name = badTool;
    await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_FILE_EVIDENCE_INVALID' }, `tool=${badTool}`);
  }
  for (const badPath of [
    '', '../escape.txt', './dot.txt', 'a/../b.txt', 'a/./b.txt',
    '\\\\?\\C:\\foo.txt', '\\\\.\\pipe\\foo', '\\\\server\\share\\foo.txt', '//server/share/foo.txt',
    'C:\\', 'C:\\\\foo.txt', 'C:\\foo:ads', 'C:\\..\\Windows\\win.ini', 'C:\\.\\foo.txt',
    '/', '/..', '/../etc/passwd', '/tmp/a\\b', 'file:///etc/passwd', 'bad\npath.txt'
  ]) {
    const facts = resumeLineage(['继续']);
    facts.events[1].payload.path = badPath;
    await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_FILE_EVIDENCE_INVALID' }, `path=${JSON.stringify(badPath)}`);
  }
  for (const field of ['contentDigest', 'outputDigest']) {
    const facts = resumeLineage(['继续']);
    facts.events[1].payload[field] = 'sha256:not-valid';
    await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_FILE_EVIDENCE_INVALID' }, field);
  }
  // Failed / EBUSY evidence in TaskFileWritten is rejected under strict defaults too.
  {
    const facts = resumeLineage(['继续']);
    facts.events[1].payload.errorCode = 'EBUSY';
    await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_FILE_EVIDENCE_INVALID' }, 'errorCode=EBUSY');
  }
  {
    const facts = resumeLineage(['继续']);
    facts.events[1].payload.ok = false;
    await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_FILE_EVIDENCE_INVALID' }, 'ok=false');
  }
});

test('resumeWrittenFiles degrades gracefully on EBUSY/invalid prior write evidence instead of deadlocking the thread', async () => {
  const facts = resumeLineage(['Create two files', 'Update locked file', '继续']);
  // r0 wrote r0.txt validly; r1 recorded failed/EBUSY write evidence for r0.txt AND a malformed write; r2 wrote r2.txt validly.
  const r0Write = facts.events.find(e => e.runId === 'r0' && e.kind === 'TaskFileWritten');
  const r1Write = facts.events.find(e => e.runId === 'r1' && e.kind === 'TaskFileWritten');
  const r2Write = facts.events.find(e => e.runId === 'r2' && e.kind === 'TaskFileWritten');
  r1Write.payload = {
    name: 'file.write',
    path: 'r0.txt',
    errorCode: 'EBUSY',
    contentDigest: undefined,
    outputDigest: undefined
  };
  facts.events.splice(facts.events.indexOf(r1Write) + 1, 0, {
    runId: 'r1',
    eventId: 'write-1-bad-tool',
    kind: 'TaskFileWritten',
    payload: { name: 'shell.execute', path: '../escape.txt', contentDigest: 'bad', outputDigest: 'bad' }
  });
  facts.workspace = {
    read: async (path) => {
      if (path === 'r0.txt') return { digest: r0Write.payload.contentDigest };
      if (path === 'r2.txt') return { digest: r2Write.payload.contentDigest };
      const err = new Error(`EBUSY: resource busy or locked, open '${path}'`);
      err.code = 'EBUSY';
      throw err;
    }
  };

  // Strict default still rejects.
  await assert.rejects(resumeWrittenFiles(facts), { message: 'RECOVERY_FILE_EVIDENCE_INVALID' });

  // Degraded mode skips invalid/EBUSY records, invalidates r0.txt's stale claim, preserves valid r2.txt, and reports telemetry.
  const degradedReports = [];
  const restored = await resumeWrittenFiles({
    ...facts,
    degradeOnInvalidEvidence: true,
    onDegraded: (details) => degradedReports.push(details)
  });
  assert.deepEqual(restored.map((item) => item.path), ['r2.txt']);
  assert.equal(degradedReports.length, 1);
  assert.equal(degradedReports[0].code, 'RECOVERY_FILE_EVIDENCE_INVALID');
  assert.equal(degradedReports[0].degraded, true);
  assert.equal(degradedReports[0].forced, false);
  assert.equal(degradedReports[0].skippedInvalidCount, 2);
  assert.equal(degradedReports[0].restoredCount, 1);
  assert.equal(degradedReports[0].skippedEvents[0].errorCode, 'EBUSY');
  assert.equal(degradedReports[0].skippedEvents[0].reason, 'FAILED_WRITE_EVIDENCE');
  assert.equal(degradedReports[0].skippedEvents[1].reason, 'INVALID_TOOL');
});

test('resumeWrittenFiles forceResume degrades past RECOVERY_LINEAGE_INVALID and RECOVERY_FILE_LIMIT safely', async () => {
  // 1) Corrupted lineage degrades to [] with forced telemetry instead of throwing.
  const brokenLineage = resumeLineage(kdsPrompts);
  brokenLineage.events.find(e => e.runId === 'r1' && e.kind === 'ThreadCheckpointCommitted').payload.threadId = 'other-thread';
  const lineageReports = [];
  const lineageRestored = await resumeWrittenFiles({
    ...brokenLineage,
    forceResume: true,
    onDegraded: (details) => lineageReports.push(details)
  });
  assert.deepEqual(lineageRestored, []);
  assert.equal(lineageReports.length, 1);
  assert.equal(lineageReports[0].code, 'RECOVERY_LINEAGE_INVALID');
  assert.equal(lineageReports[0].forced, true);

  // 2) >128 unique written files truncates to the latest 128 under forceResume instead of throwing RECOVERY_FILE_LIMIT.
  const overLimit = resumeLineage(['Write many files']);
  const created = overLimit.events[0];
  const committed = overLimit.events[2];
  const writes = Array.from({ length: 135 }, (_, idx) => ({
    runId: 'r0',
    eventId: `w-${idx}`,
    kind: 'TaskFileWritten',
    payload: {
      name: 'file.write',
      path: `dir/file-${idx}.txt`,
      contentDigest: textDigest(`body-${idx}`),
      outputDigest: textDigest(`out-${idx}`)
    }
  }));
  overLimit.events = [created, ...writes, committed];
  overLimit.workspace = {
    read: async (path) => {
      const match = writes.find((w) => w.payload.path === path);
      return { digest: match.payload.contentDigest };
    }
  };
  await assert.rejects(resumeWrittenFiles(overLimit), { message: 'RECOVERY_FILE_LIMIT' });
  const limitReports = [];
  const limitedRestored = await resumeWrittenFiles({
    ...overLimit,
    forceResume: true,
    onDegraded: (details) => limitReports.push(details)
  });
  assert.equal(limitedRestored.length, 128);
  assert.equal(limitedRestored[0].path, 'dir/file-7.txt');
  assert.equal(limitedRestored.at(-1).path, 'dir/file-134.txt');
  assert.equal(limitReports.length, 1);
  assert.equal(limitReports[0].code, 'RECOVERY_FILE_LIMIT');
  assert.equal(limitReports[0].truncatedFileCount, 7);
  assert.equal(limitReports[0].forced, true);
});

test('createToolResultHook does not persist malformed or failed TaskFileWritten evidence', async () => {
  const appended = [];
  const actions = [
    { id: 'call-bad', state: 'SUCCEEDED' },
    { id: 'call-good', state: 'SUCCEEDED' }
  ];
  const hook = createToolResultHook({
    runId: 'run-hook-test',
    stepId: 'execute',
    attempt: 1,
    verificationActions: actions,
    nextBuildTestReceiptId: () => 'r-1',
    buildTestReceipts: [],
    observeBuildArtifact: async () => undefined,
    monitor: { canonicalPath: async () => undefined },
    getWorkspaceRoot: () => process.cwd(),
    authorizedOutsidePaths: new Set(),
    trajectory: { append: async (ev) => { appended.push(ev); } },
    verifyDeliverables: async () => {},
    logStoragePath: undefined
  });

  // Malformed write (missing contentDigest, unsafe path) must not emit TaskFileWritten.
  await hook({
    id: 'call-bad',
    name: 'file.write',
    outputDigest: textDigest('out-bad'),
    writtenFile: { path: '../outside.txt', contentDigest: undefined },
    companionWrittenFiles: [{ path: 'ok.html', contentDigest: 'not-a-sha256' }]
  });
  assert.equal(appended.filter((e) => e.kind === 'TaskFileWritten').length, 0);

  // Valid write + valid companion emit cleanly.
  assert.equal(isValidWrittenFileEvidence({
    name: 'file.write',
    path: 'src/valid.txt',
    contentDigest: textDigest('valid-body'),
    outputDigest: textDigest('out-good')
  }), true);
  await hook({
    id: 'call-good',
    name: 'file.write',
    outputDigest: textDigest('out-good'),
    writtenFile: { path: 'src/valid.txt', contentDigest: textDigest('valid-body') },
    companionWrittenFiles: [{ path: 'src/valid.html', contentDigest: textDigest('valid-html') }]
  });
  assert.deepEqual(
    appended.filter((e) => e.kind === 'TaskFileWritten').map((e) => e.payload.path),
    ['src/valid.txt', 'src/valid.html']
  );
});

test('cli-args-and-commands parses --force-resume and --strict-recovery as boolean flags', () => {
  runWithCliContext({
    command: 'task',
    args: ['--thread-id', 't-123', '--resume', '--force-resume', '--prompt', '继续']
  }, () => {
    assert.equal(hasFlag('--resume'), true);
    assert.equal(hasFlag('--force-resume'), true);
    assert.equal(hasFlag('--strict-recovery'), false);
    assert.equal(argValue('--thread-id'), 't-123');
    assert.equal(argValue('--prompt'), '继续');
  });
});

test('shell.execute fits JSON-escaped oversized stdout/stderr within ToolRegistry budget instead of throwing TOOL_OUTPUT_AFTER_EFFECT', async () => {
  const winLine = 'C:\\Users\\User\\hmCodex-local\\desktop\\src-tauri\\target\\x86_64-pc-windows-msvc\\release\\bundle\\nsis\\file.exe\r\n';
  const rawStdout = winLine.repeat(Math.ceil(MAX_BOUNDED_OUTPUT / winLine.length)).slice(0, MAX_BOUNDED_OUTPUT);
  const rawStderr = 'warning: sample stderr line\r\n'.repeat(20);
  const rawOutput = {
    ok: true,
    exitCode: 0,
    signal: null,
    aborted: false,
    timedOut: false,
    truncated: false,
    stdout: rawStdout,
    stderr: rawStderr,
    durationMs: 123,
    action: 'shell',
    commandDigest: 'sha256:' + '0'.repeat(64),
    cwd: 'desktop',
    timeoutMs: 60000,
    lease: null
  };
  const preSerialized = JSON.stringify(rawOutput);
  assert.ok(Buffer.byteLength(preSerialized, 'utf8') > MAX_BOUNDED_OUTPUT, 'fixture must exceed registry byte limit after JSON escaping');

  const fitted = fitProcessOutputToRegistryBudget(rawOutput);
  assert.equal(fitted.truncated, true);
  assert.ok(fitted.stderr.length > 0, 'stderr should retain budget');
  assert.ok(Buffer.byteLength(JSON.stringify(fitted), 'utf8') <= MAX_BOUNDED_OUTPUT);
  assert.ok(JSON.stringify(fitted).length <= MAX_BOUNDED_OUTPUT);

  const registry = new ToolRegistry({ allowSideEffects: true, maxOutputBytes: MAX_BOUNDED_OUTPUT, maxOutputChars: MAX_BOUNDED_OUTPUT });
  registerExecutorTools(registry, {
    shell: async () => rawOutput,
    writeFile: async () => ({ ok: true }),
    test: async () => rawOutput
  });
  const invoked = await registry.invoke('shell.execute', { command: 'powershell', args: ['-Command', 'Get-ChildItem'] });
  assert.equal(invoked.ok, true);
  assert.equal(invoked.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(invoked), 'utf8') <= MAX_BOUNDED_OUTPUT);
});

test('task-runner returns process-specific guidance for shell.execute TOOL_OUTPUT_AFTER_EFFECT caused by TOOL_OUTPUT_TOO_LARGE', async () => {
  const registry = new ToolRegistry({ allowSideEffects: true, maxOutputBytes: 64, maxOutputChars: 64 });
  registry.register({
    name: 'shell.execute',
    readOnly: false,
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
      additionalProperties: false
    },
    outputSchema: {
      type: 'object',
      properties: { ok: { const: true }, stdout: { type: 'string' } },
      required: ['ok', 'stdout'],
      additionalProperties: false
    },
    handler: () => ({ ok: true, stdout: 'x'.repeat(200) })
  });
  const events = [];
  const requests = [];
  const root = new Context();
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture', protocol: 'fixture', model: 'shell-after-effect',
    async *stream(request) {
      requests.push(request);
      if (requests.length === 1) yield { type: 'tool-call', id: 'c1', name: 'shell.execute', arguments: JSON.stringify({ command: 'echo' }) };
      else yield { type: 'text-delta', text: 'done' };
      yield { type: 'finish', reason: { kind: requests.length === 1 ? 'tool-calls' : 'stop' } };
    }
  }), 'shell-after-effect'));
  await root.plugin(taskRunnerPlugin);
  try {
    await root.taskRunner.run({
      prompt: 'run command once',
      workspace: { granted: true, rootLabel: 'f', snapshotDigest: 'sha256:x', entries: [], sections: [] },
      mode: 'CONTROLLED',
      onEvent: (event) => events.push(event)
    });
    const result = events.find((event) => event.kind === 'tool.result');
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'TOOL_OUTPUT_AFTER_EFFECT');
    assert.equal(result.effectApplied, true);
    assert.equal(result.nextAction, 'NARROW_COMMAND_OUTPUT_DO_NOT_BLINDLY_RERUN');
    const toolMsg = requests[1].messages.find((message) => message.source?.kind === 'tool');
    const body = JSON.parse(toolMsg.content[0].content[0].text);
    assert.equal(body.cause, 'TOOL_OUTPUT_TOO_LARGE');
    assert.equal(body.nextAction, 'NARROW_COMMAND_OUTPUT_DO_NOT_BLINDLY_RERUN');
    assert.match(body.message, /Select-Object -First N/);
  } finally {
    await root.fiber.dispose();
  }
});
