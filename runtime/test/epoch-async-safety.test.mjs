import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';

import {
  ASYNC_SAFETY_ERROR_CODES,
  HARNESS_ASYNC_EVENT_KINDS,
  LEGACY_EPOCH_TUPLE,
  TOOL_INTERRUPTED_ERROR_CODE,
  TOOL_INTERRUPTED_OUTCOME_CLASS,
  normalizeEpochTuple
} from '../../packages/harness-model/src/index.mjs';
import {
  assertStrictToolCallPairing,
  createControlKernel
} from '../../packages/harness-core/src/control-kernel.mjs';
import { createApprovalSession } from '../src/kernel/approval-session.mjs';
import { createExecutionStateStore } from '../src/execution-state-store.mjs';
import { createTaskRunCoordinator } from '../src/task-run-coordinator.mjs';
import {
  ACTIONS,
  CAPABILITIES,
  RuntimeSafetyMonitor,
  SAFETY_ERROR_CODES
} from '../src/runtime-safety-monitor.mjs';
import { RestrictedWindowsExecutor } from '../src/restricted-windows-executor.mjs';
import { RestrictedNetworkAdapter } from '../src/restricted-network-adapter.mjs';
import { createExplicitLeaseProvider, registerExecutorTools } from '../src/controlled-tools.mjs';
import { createSubagentCoordinator } from '../src/subagent-runtime.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { Context } from '@deepseek-ai/cordis';
import {
  fallbackHandoffFromTrajectory,
  sanitizeMessagesForContinuation
} from '../src/interrupted-continuation.mjs';
import { createConnectorHost } from '../src/connector-host.mjs';
import { createDynamicPluginLoader } from '../src/plugin-loader.mjs';
import { createPluginGovernance, pluginGovernanceDigest } from '../src/plugin-governance.mjs';
import { PluginRegistry } from '../src/plugins/registry.mjs';

test('T1 (D1): approval settled after epoch advance is dropped and never advances coordinator to EXECUTING', async () => {
  const dropped = [];
  const events = [];
  const runId = 'run-t1-approval';
  const controlKernel = createControlKernel({
    runId,
    onStaleCallback: (evt) => dropped.push(evt)
  });
  const executionState = createExecutionStateStore();
  const coordinator = createTaskRunCoordinator({ runId });
  await coordinator.transitionAndFlush('PRECHECKING');
  await coordinator.transitionAndFlush('EXECUTING');
  const approvalContexts = new Map();

  const session = createApprovalSession({
    approvalContexts,
    runId,
    logger: { error() {}, warn() {}, info() {} },
    emitEvent: (kind, payload) => events.push({ kind, payload }),
    hasLiveApprover: () => true,
    executionState: () => executionState,
    coordinator: () => coordinator,
    controlKernel: () => controlKernel,
    activeSnapshotDigest: () => 'sha256:' + '0'.repeat(64),
    releaseChannel: () => 'WINDOWS_PHASE1_5_CONTROLLED',
    executorIdentity: () => 'windows-test',
    bindingSnapshot: () => [],
    capabilitySnapshot: () => ({ capabilities: [CAPABILITIES.WRITE_FILE], commands: [] }),
    buildScope: async ({ capability, operationId }) => ({
      runId,
      operationId,
      allowedCapabilities: [capability],
      allowedPathRoots: [],
      snapshotDigest: 'sha256:' + '1'.repeat(64)
    }),
    appendGitAuditCheckpoint: async () => ({}),
    appendActionEvent: async () => ({})
  });

  const promise = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'demo.txt', content: 'hello' },
    requireApproval: true,
    mandatoryApproval: true,
    context: { cellId: 'cell-1' }
  });

  // Wait until pending approval is inserted
  for (let i = 0; i < 40 && session.pendingApprovals.size === 0; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(session.pendingApprovals.size, 1);
  const [requestId, pending] = [...session.pendingApprovals.entries()][0];

  // Advance attempt epoch before user clicks approve
  controlKernel.advanceAttemptEpoch('USER_STEERING');

  session.handleLine(JSON.stringify({
    type: 'approval_response',
    requestId,
    displayedDigest: pending.requestDigest,
    approved: true
  }));

  const approved = await promise;
  assert.equal(approved, false);
  assert.ok(dropped.some((d) => d.reasonCode === 'APPROVAL_SETTLED_AFTER_EPOCH_CHANGE'));
  assert.equal(events.some((e) => e.kind === 'approval.resolved' && e.payload.state === 'CANCELLED'), true);
  assert.equal(coordinator.state, 'EXECUTING');
});

test('T2 (D2): lease binds requestDigest/epochTuple and fails closed on pre-effect epoch change, abort, or arg tamper', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-adr0027-t2-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const runId = 'run-t2-lease';
  const controlKernel = createControlKernel({ runId });
  const monitor = new RuntimeSafetyMonitor({
    workspaceRoot: workspace,
    commandAllowlist: ['node'],
    networkTargets: [{ host: 'example.com', scheme: 'https', port: 443, methods: ['GET'] }]
  });
  const executor = new RestrictedWindowsExecutor({ monitor });
  const leaseProvider = createExplicitLeaseProvider({
    monitor,
    capabilities: [CAPABILITIES.WRITE_FILE, CAPABILITIES.SHELL, CAPABILITIES.NETWORK],
    commands: ['node'],
    networkTargets: [{ host: 'example.com', scheme: 'https', port: 443, methods: ['GET'] }],
    controlKernel,
    runId
  });

  // 2a: Argument tampering between lease issue and authorize fails closed with SAFETY_LEASE_DIGEST_MISMATCH
  const writeReq = { path: 'safe.txt', content: 'original' };
  const tamperLease = await leaseProvider({ capability: CAPABILITIES.WRITE_FILE, request: writeReq });
  assert.ok(tamperLease.requestDigest);
  assert.equal(tamperLease.runId, runId);
  await assert.rejects(
    executor.writeFile({ path: 'safe.txt', content: 'tampered' }, { lease: tamperLease }),
    { code: SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH }
  );
  await assert.rejects(readFile(join(workspace, 'safe.txt')), { code: 'ENOENT' });

  // 2b: Attempt epoch advance after lease issue but before executor write produces zero disk effect
  const staleLease = await leaseProvider({ capability: CAPABILITIES.WRITE_FILE, request: { path: 'stale.txt', content: 'nope' } });
  controlKernel.advanceAttemptEpoch('VERIFIER_RETRY_2');
  await assert.rejects(
    executor.writeFile({ path: 'stale.txt', content: 'nope' }, { lease: staleLease }),
    { code: SAFETY_ERROR_CODES.STALE_EPOCH }
  );
  await assert.rejects(readFile(join(workspace, 'stale.txt')), { code: 'ENOENT' });

  // 2c: Abort between authorize and fetch blocks network side effect
  let fetchCalled = false;
  const networkAdapter = new RestrictedNetworkAdapter({
    monitor,
    lookup: async () => [{ address: '93.184.216.34' }],
    fetch: async () => {
      fetchCalled = true;
      return new Response('ok', { status: 200 });
    }
  });
  const abortController = new AbortController();
  const netReq = { host: 'example.com', scheme: 'https', port: 443, method: 'GET', path: '/test' };
  const netLease = await leaseProvider({
    capability: CAPABILITIES.NETWORK,
    request: netReq,
    context: { signal: abortController.signal }
  });
  abortController.abort(new Error('CANCELLED'));
  await assert.rejects(
    networkAdapter.request(netReq, { lease: netLease, signal: abortController.signal }),
    { code: SAFETY_ERROR_CODES.LEASE_ABORTED }
  );
  assert.equal(fetchCalled, false);

  // 2d: Shell lease narrows command scope to single executable
  const shellLease = await leaseProvider({
    capability: CAPABILITIES.SHELL,
    request: { command: process.execPath, args: ['--version'] }
  });
  assert.ok(shellLease);
  assert.equal(shellLease.commands.length, 1);
  assert.ok(['node', 'node.exe'].includes(shellLease.commands[0]));
});

test('T3 (D3): parallel tool round preserves completed siblings, synthesizes UNCONFIRMED result, and restores cancel marker', () => {
  const raw = [
    createUserMessage({ content: [{ type: 'text', text: 'batch' }], source: { kind: 'user' } }),
    createAssistantMessage({
      content: [
        { type: 'tool-call', id: 'p1', name: 'workspace.read', arguments: JSON.stringify({ path: 'a.txt' }) },
        { type: 'tool-call', id: 'p2', name: 'file.write', arguments: JSON.stringify({ path: 'b.txt', content: 'done' }) },
        { type: 'tool-call', id: 'p3', name: 'shell.execute', arguments: JSON.stringify({ command: 'npm', args: ['test'] }) }
      ],
      source: { provider: 'deepseek', model: 'deepseek-chat' }
    }),
    createToolResultMessage({
      callId: 'p1',
      content: [{ type: 'text', text: JSON.stringify({ ok: true, path: 'a.txt', content: 'ALPHA' }) }]
    }),
    createToolResultMessage({
      callId: 'p2',
      content: [{ type: 'text', text: JSON.stringify({ ok: true, path: 'b.txt', afterDigest: 'sha256:bbb' }) }]
    })
  ];

  const sanitized = sanitizeMessagesForContinuation(raw);
  assert.deepEqual(assertStrictToolCallPairing(sanitized.messages), { ok: true });
  assert.deepEqual(sanitized.synthesizedCallIds, ['p3']);
  assert.deepEqual(sanitized.interruptedToolCalls, ['shell.execute(npm test)']);

  const text = JSON.stringify(sanitized.messages);
  assert.match(text, /ALPHA/);
  assert.match(text, /sha256:bbb/);
  assert.match(text, new RegExp(TOOL_INTERRUPTED_ERROR_CODE));
  assert.match(text, new RegExp(TOOL_INTERRUPTED_OUTCOME_CLASS));

  const handoff = fallbackHandoffFromTrajectory({
    events: [
      { sequence: 1, kind: 'ToolCallRequested', payload: { id: 'p3', round: 1, name: 'shell.execute', command: 'npm', args: ['test'] } },
      { sequence: 2, kind: HARNESS_ASYNC_EVENT_KINDS.TOOL_CALL_CANCEL_MARKED, payload: { interruptedToolCalls: ['shell.execute(npm test)'], outcome: 'UNCONFIRMED' } },
      { sequence: 3, kind: 'TaskRunFailed', payload: { code: 'TASK_CANCELLED' } }
    ],
    promptText: 'run tests'
  });
  assert.deepEqual(handoff.interruptedToolCalls, ['shell.execute(npm test)']);
});

test('T4 (D4): hierarchical quota propagates from child to root and cascades freeze', () => {
  const kernel = createControlKernel({ runId: 'run-t4-quota', maxTokens: 500, maxTurns: 10 });
  kernel.registerTaskQuota('subagent:s1', { parentTaskId: 'root', scopeId: 's1', maxTokens: 400 });
  kernel.registerTaskQuota('subagent:s2', { parentTaskId: 'root', scopeId: 's2', maxTokens: 400 });

  kernel.consumeQuota('subagent:s1', { tokens: 300, turns: 2 });
  assert.equal(kernel.quotaSnapshot('root').used.tokens, 300);

  assert.throws(() => kernel.consumeQuota('subagent:s2', { tokens: 250 }), {
    code: ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED
  });
  assert.equal(kernel.quotaSnapshot('root').frozen, true);
  assert.equal(kernel.quotaSnapshot('subagent:s1').frozen, true);
  assert.equal(kernel.quotaSnapshot('subagent:s2').frozen, true);
});

test('T5 (D5): ConnectorHost and DynamicPluginLoader revoke active ExtensionDomains on close/unload', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-adr0027-t5-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const kernel = createControlKernel({ runId: 'run-t5-ext' });

  // Connector domain revoked mid-call
  let releaseFetch;
  const fetchPromise = new Promise((resolve) => { releaseFetch = resolve; });
  const connectorHost = createConnectorHost({
    config: {
      schemaVersion: '1.0',
      connectors: [{
        id: 'api1',
        name: 'API One',
        type: 'http',
        baseUrl: 'https://example.com',
        enabled: true,
        allowWrite: false,
        allowedTools: ['get']
      }]
    },
    allowPrivateHostsForTest: true,
    controlKernel: kernel,
    fetchImpl: async () => {
      await fetchPromise;
      return new Response('late-payload', { status: 200 });
    }
  });
  const registry = new Map();
  await connectorHost.connectAndRegister({
    has: (name) => registry.has(name),
    register: (spec) => registry.set(spec.name, spec)
  }, { controlKernel: kernel });

  const inFlight = registry.get('connector.api1.get').handler({ path: '/hello' }, {});
  await connectorHost.close();
  releaseFetch();
  await assert.rejects(inFlight, { code: ASYNC_SAFETY_ERROR_CODES.DOMAIN_REVOKED });
  assert.equal(kernel.domainSnapshot('connector:api1').state, 'REVOKED');

  // DynamicPluginLoader domain unload runs cleanup and marks REVOKED
  const pluginFile = join(dir, 'hello.mjs');
  await writeFile(pluginFile, 'export const createPlugin = () => () => {};\n', 'utf8');
  const governance = createPluginGovernance();
  const pluginRegistry = new PluginRegistry();
  const loader = createDynamicPluginLoader({
    rootDir: dir,
    governance,
    registry: pluginRegistry,
    controlKernel: kernel
  });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString().trim();
  const prevTrustKey = process.env.DDA_PLUGIN_TRUST_KEY;
  process.env.DDA_PLUGIN_TRUST_KEY = publicKeyPem;
  try {
    const manifest = {
      id: 'demo.plugin',
      version: '1.0.0',
      contributions: [{ id: 'demo.contrib', type: 'skill', entrypoint: 'hello.mjs' }]
    };
    const manifestDigest = pluginGovernanceDigest(manifest);
    const sig = sign(null, Buffer.from(JSON.stringify(manifest), 'utf8'), privateKey).toString('base64');
    const signature = {
      algorithm: 'ed25519',
      publicKey: publicKeyPem,
      signature: sig,
      manifestDigest
    };
    const discovered = await loader.discover({ manifest, entryPath: 'hello.mjs', signature });
    governance.transition(discovered.pluginId, 'VALIDATING', { reason: 'TEST' });
    governance.transition(discovered.pluginId, 'INSTALLED', { reason: 'TEST' });
    governance.transition(discovered.pluginId, 'ENABLED', { reason: 'TEST' });
    governance.transition(discovered.pluginId, 'ACTIVE', { reason: 'TEST' });
    await loader.load(discovered.pluginId);
    let cleaned = false;
    kernel.registerDomainCleanup('plugin:demo.plugin', () => { cleaned = true; });
    const unloaded = await loader.unload('demo.plugin', 'TEST_UNLOAD');
    assert.equal(unloaded.unloaded, true);
    assert.equal(cleaned, true);
    assert.equal(kernel.domainSnapshot('plugin:demo.plugin').state, 'REVOKED');
  } finally {
    if (prevTrustKey === undefined) delete process.env.DDA_PLUGIN_TRUST_KEY;
    else process.env.DDA_PLUGIN_TRUST_KEY = prevTrustKey;
  }
});

test('T6 (D6): legacy records without epoch normalize to LEGACY_EPOCH_TUPLE and rollback flag disables kernel cleanly', async () => {
  assert.equal(normalizeEpochTuple(undefined), LEGACY_EPOCH_TUPLE);
  assert.equal(normalizeEpochTuple(null), LEGACY_EPOCH_TUPLE);

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: tmpdir() });
  const baselineProvider = createExplicitLeaseProvider({
    monitor,
    capabilities: [CAPABILITIES.WRITE_FILE]
    // controlKernel intentionally omitted to simulate DDA_DISABLE_EPOCH_KERNEL=1 rollback
  });
  const lease = await baselineProvider({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'x.txt', content: 'abc' }
  });
  assert.equal(lease.epochTuple, undefined);
  assert.ok(lease.requestDigest);
});

test('subagent followup gets its own per-turn quota node while rolling tokens up to parent session', async (t) => {
  const root = new Context();
  t.after(() => root.fiber.dispose());
  const registry = new ToolRegistry({ allowSideEffects: false });
  let probeCalls = 0;
  registry.register({
    name: 'workspace.list',
    description: 'stub list',
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async () => {
      probeCalls += 1;
      return { ok: true, entries: [{ path: `f-${probeCalls}.txt` }] };
    }
  });
  let streamCall = 0;
  const provider = {
    provider: 'fixture',
    model: 'fixture-followup',
    async *stream() {
      streamCall += 1;
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
      // Turn 1 uses 4 tool rounds (maxToolRounds=6) before stopping.
      if (streamCall <= 4) {
        yield { type: 'tool-call', id: `p-${streamCall}`, name: 'workspace.list', arguments: '{}' };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      if (streamCall === 5) {
        yield { type: 'text-delta', text: 'TURN1_OK' };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      // Turn 2 followup uses 1 tool round (maxToolRounds=2) and completes cleanly.
      if (streamCall === 6) {
        yield { type: 'tool-call', id: 'f-1', name: 'workspace.list', arguments: '{}' };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'text-delta', text: 'TURN2_OK' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', provider), 'followup-quota-fixture'));
  await root.plugin(taskRunnerPlugin);

  const kernel = createControlKernel({ runId: 'run-followup-quota', maxTokens: 10_000, maxTurns: 20 });
  const coordinator = createSubagentCoordinator({
    runId: 'run-followup-quota',
    taskRunner: root.taskRunner,
    modelProvider: provider,
    parentToolRegistry: registry,
    controlKernel: kernel,
    getAccessMode: () => 'READ_ONLY'
  });

  const first = await coordinator.runParallel({
    tasks: [{ id: 'diag_rc_1', mode: 'readonly', skipWorkspaceClaim: true, maxToolRounds: 6, goal: 'TURN1' }],
    maxConcurrency: 1,
    waitMode: 'all'
  });
  assert.equal(first.results[0].status, 'SUCCEEDED', JSON.stringify(first.results[0]));

  const second = await coordinator.followup({
    subagentId: 'diag_rc_1',
    maxToolRounds: 2,
    message: 'TURN2'
  });
  assert.equal(second.status, 'SUCCEEDED', JSON.stringify(second));
  assert.notEqual(second.errorCode, 'SUBAGENT_TOKEN_BUDGET_EXCEEDED');
  assert.equal(kernel.quotaSnapshot('subagent:diag_rc_1').used.tokens, 105);
  assert.equal(kernel.quotaSnapshot('subagent:diag_rc_1:t2').used.turns, 1);
  await coordinator.cleanupOnRunExit();
});
