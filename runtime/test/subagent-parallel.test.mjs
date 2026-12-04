import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { CAPABILITIES, EXECUTION_MODES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { ReadonlyWorkspace, readonlyWorkspacePlugin } from '../src/plugins/workspace-readonly.mjs';
import { createToolRegistry, registerReadonlyWorkspaceTools, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { createSubagentCoordinator, evaluateSubagentCommandGuard, registerSubagentTools } from '../src/subagent-runtime.mjs';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { rebuildReadModel } from '../src/read-model-rebuilder.mjs';

const modelProviderPlugin = (provider) => cordisPlugin((ctx) => {
  ctx.provide('modelProvider', provider);
}, 'test-model-provider');

const git = (cwd, args) => execFileSync('git', args, {
  cwd,
  encoding: 'utf8',
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe']
}).trim();

const makeTempGitRepo = async (prefix) => {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  git(dir, ['init', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'DDA Test']);
  await writeFile(join(dir, 'alpha.txt'), 'alpha-v1\n', 'utf8');
  await writeFile(join(dir, 'beta.txt'), 'beta-v1\n', 'utf8');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);
  return dir;
};

const makeScriptedProvider = (handler) => ({
  provider: 'test',
  model: 'test-model',
  async *stream(input) {
    yield* handler(input);
  }
});

test('evaluateSubagentCommandGuard enforces recursion and git safety redlines', () => {
  assert.equal(evaluateSubagentCommandGuard({ toolName: 'subagent.run_parallel' }).allow, false);
  assert.equal(evaluateSubagentCommandGuard({ toolName: 'subagent.run_parallel' }).errorCode, 'SUBAGENT_RECURSION_FORBIDDEN');
  assert.equal(evaluateSubagentCommandGuard({ capability: CAPABILITIES.SHELL, request: { command: 'git', args: ['push', 'origin', 'main'] } }).allow, false);
  assert.equal(evaluateSubagentCommandGuard({ capability: CAPABILITIES.SHELL, request: { command: 'git', args: ['remote', 'add', 'x', 'y'] } }).allow, false);
  assert.equal(evaluateSubagentCommandGuard({ capability: CAPABILITIES.SHELL, request: { command: 'git', args: ['-C', '..', 'status'] } }).allow, false);
  assert.equal(evaluateSubagentCommandGuard({ capability: CAPABILITIES.SHELL, request: { command: 'git', args: ['clean', '-fdx'] } }).allow, false);
  assert.equal(evaluateSubagentCommandGuard({ capability: CAPABILITIES.SHELL, request: { command: 'git', args: ['status', '--short'] } }).allow, true);
  assert.equal(evaluateSubagentCommandGuard({ capability: CAPABILITIES.TEST, request: { command: 'node', args: ['--test'] } }).allow, true);
});

test('readonly subagents execute truly in parallel, emit lifecycle events, and never expose subagent tools', async () => {
  const repo = await makeTempGitRepo('dda-sub-ro-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    let inFlight = 0;
    let peakConcurrency = 0;
    const exposedToolsPerSubagent = [];
    const modelProvider = makeScriptedProvider(async function* ({ messages, tools, signal }) {
      exposedToolsPerSubagent.push((tools ?? []).map((t) => t.name));
      inFlight += 1;
      peakConcurrency = Math.max(peakConcurrency, inFlight);
      try {
        await delay(80, undefined, { signal });
      } finally {
        inFlight -= 1;
      }
      const promptText = messages.map((m) => m.content.map((b) => b.text ?? '').join('')).join('\n');
      const match = promptText.match(/TARGET:(\w+)/u);
      const label = match?.[1] ?? 'unknown';
      yield { type: 'text-delta', text: `Summary for ${label}` };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(modelProvider));
    await root.plugin(taskRunnerPlugin);

    const emitted = [];
    const coordinator = createSubagentCoordinator({
      runId: 'run-ro-1',
      taskRunner: root.taskRunner,
      modelProvider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry,
      emitEvent: (kind, payload) => emitted.push({ kind, payload })
    });
    registerSubagentTools(toolRegistry, coordinator);

    const result = await toolRegistry.invoke('subagent.run_parallel', {
      maxConcurrency: 3,
      tasks: [
        { id: 'ro-1', name: 'Reader 1', mode: 'readonly', goal: 'Inspect TARGET:alpha' },
        { id: 'ro-2', name: 'Reader 2', mode: 'readonly', goal: 'Inspect TARGET:beta' },
        { id: 'ro-3', name: 'Reader 3', mode: 'readonly', goal: 'Inspect TARGET:gamma' }
      ]
    });

    assert.equal(result.ok, true);
    assert.equal(peakConcurrency >= 2, true, `expected parallel execution (peak=${peakConcurrency})`);
    assert.deepEqual(result.results.map((r) => r.summary), [
      'Summary for alpha',
      'Summary for beta',
      'Summary for gamma'
    ]);
    for (const toolList of exposedToolsPerSubagent) {
      assert.equal(toolList.includes('subagent.run_parallel'), false, 'subagent must never see subagent.run_parallel');
      assert.equal(toolList.includes('file.write'), false, 'readonly subagent must never see file.write');
    }
    assert.equal(emitted.filter((e) => e.kind === 'subagent.started').length, 3);
    assert.equal(emitted.filter((e) => e.kind === 'subagent.completed').length, 3);
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
    await rm(`${repo}.worktrees`, { recursive: true, force: true });
  }
});

test('workspace_write subagents edit in isolated worktrees concurrently and integrate cleanly into primary', async () => {
  const repo = await makeTempGitRepo('dda-sub-rw-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: repo, mode: EXECUTION_MODES.CONTROLLED });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    // Mock model: round 1 writes a file, round 2 summarizes.
    const modelProvider = makeScriptedProvider(async function* ({ messages }) {
      const hasToolResult = messages.some((m) => m?.source?.kind === 'tool');
      const allText = messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : '')).join('\n');
      const target = allText.includes('EDIT_ALPHA') ? 'alpha.txt' : 'beta.txt';
      if (!hasToolResult) {
        yield {
          type: 'tool-call-delta',
          index: 0,
          id: `call-${target}`,
          name: 'file.write',
          argumentsDelta: JSON.stringify({ path: target, content: `updated-${target}\n` })
        };
        yield { type: 'finish', finishReason: 'tool-calls' };
        return;
      }
      yield { type: 'text-delta', text: `Updated ${target} successfully.` };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(modelProvider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-rw-1',
      taskRunner: root.taskRunner,
      modelProvider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry,
      parentMonitor: monitor,
      getAccessMode: () => 'FULL_ACCESS',
      approvedCapabilities: [CAPABILITIES.WRITE_FILE, CAPABILITIES.SHELL, CAPABILITIES.TEST],
      approvedCommands: ['node', 'git'],
      requestApproval: async () => true
    });
    registerSubagentTools(toolRegistry, coordinator);

    const batch = await toolRegistry.invoke('subagent.run_parallel', {
      maxConcurrency: 2,
      tasks: [
        { id: 'edit-a', name: 'Edit Alpha', mode: 'workspace_write', goal: 'EDIT_ALPHA' },
        { id: 'edit-b', name: 'Edit Beta', mode: 'workspace_write', goal: 'EDIT_BETA' }
      ]
    });

    assert.equal(batch.ok, true);
    assert.deepEqual(batch.fileOverlaps, []);
    assert.equal(batch.results[0].status, 'SUCCEEDED');
    assert.equal(batch.results[1].status, 'SUCCEEDED');
    assert.deepEqual(batch.results[0].worktree.changedFiles, ['alpha.txt']);
    assert.deepEqual(batch.results[1].worktree.changedFiles, ['beta.txt']);

    // Primary checkout is still untouched before integrate!
    assert.equal(await readFile(join(repo, 'alpha.txt'), 'utf8'), 'alpha-v1\n');
    assert.equal(await readFile(join(repo, 'beta.txt'), 'utf8'), 'beta-v1\n');

    const mergeA = await toolRegistry.invoke('subagent.integrate', { action: 'merge', subagentId: 'edit-a' });
    const mergeB = await toolRegistry.invoke('subagent.integrate', { action: 'merge', subagentId: 'edit-b' });
    assert.equal(mergeA.ok, true);
    assert.equal(mergeB.ok, true);
    assert.equal(mergeA.worktreeRemoved, true);
    assert.equal(mergeB.worktreeRemoved, true);

    assert.equal(await readFile(join(repo, 'alpha.txt'), 'utf8'), 'updated-alpha.txt\n');
    assert.equal(await readFile(join(repo, 'beta.txt'), 'utf8'), 'updated-beta.txt\n');
    await coordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
    await rm(`${repo}.worktrees`, { recursive: true, force: true });
  }
});

test('parent AbortSignal cancels running subagents immediately', async () => {
  const repo = await makeTempGitRepo('dda-sub-abort-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    const parentController = new AbortController();
    const modelProvider = makeScriptedProvider(async function* ({ signal }) {
      await delay(5000, undefined, { signal });
      yield { type: 'text-delta', text: 'never' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(modelProvider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-abort-1',
      taskRunner: root.taskRunner,
      modelProvider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry,
      parentSignal: parentController.signal
    });

    setTimeout(() => parentController.abort(new Error('USER_CANCELLED')), 60);
    const started = Date.now();
    const batch = await coordinator.runParallel({
      tasks: [
        { id: 'c1', mode: 'readonly', goal: 'Long task 1' },
        { id: 'c2', mode: 'readonly', goal: 'Long task 2' }
      ]
    });
    const elapsed = Date.now() - started;
    assert.equal(elapsed < 2000, true, `expected fast abort, took ${elapsed}ms`);
    assert.deepEqual(batch.results.map((r) => r.status), ['CANCELLED', 'CANCELLED']);
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
  }
});

test('task-runner executes contiguous read-only tools in one round concurrently while preserving message order', async () => {
  const root = new Context();
  try {
    const toolRegistry = createToolRegistry({ allowSideEffects: false });
    let inFlight = 0;
    let peak = 0;
    toolRegistry.register({
      name: 'probe.slow_read',
      description: 'Slow read-only probe',
      inputSchema: {
        type: 'object',
        required: ['label', 'ms'],
        properties: {
          label: { type: 'string' },
          ms: { type: 'integer', minimum: 1 }
        },
        additionalProperties: false
      },
      readOnly: true,
      handler: async ({ label, ms }) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        try {
          await delay(ms);
          return { ok: true, label };
        } finally {
          inFlight -= 1;
        }
      }
    });

    let capturedToolResultOrder = [];
    let callTurn = 0;
    const modelProvider = makeScriptedProvider(async function* ({ messages }) {
      callTurn += 1;
      if (callTurn === 1) {
        // Return 3 independent read-only calls where call 1 takes longest so
        // completion order differs from call order.
        yield { type: 'tool-call-delta', index: 0, id: 'c1', name: 'probe.slow_read', argumentsDelta: JSON.stringify({ label: 'first', ms: 90 }) };
        yield { type: 'tool-call-delta', index: 1, id: 'c2', name: 'probe.slow_read', argumentsDelta: JSON.stringify({ label: 'second', ms: 30 }) };
        yield { type: 'tool-call-delta', index: 2, id: 'c3', name: 'probe.slow_read', argumentsDelta: JSON.stringify({ label: 'third', ms: 50 }) };
        yield { type: 'finish', finishReason: 'tool-calls' };
        return;
      }
      capturedToolResultOrder = messages
        .filter((m) => m?.source?.kind === 'tool')
        .map((m) => m.source.callId);
      yield { type: 'text-delta', text: 'All three reads done.' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(modelProvider));
    await root.plugin(taskRunnerPlugin);

    const result = await root.taskRunner.run({
      prompt: 'Run three probes',
      modelProvider,
      workspace: { granted: false, entries: [], snapshotDigest: 'sha256:' + '0'.repeat(64) }
    });

    assert.equal(result.text, 'All three reads done.');
    assert.equal(peak >= 2, true, `expected concurrent read-only tool execution (peak=${peak})`);
    assert.deepEqual(capturedToolResultOrder, ['c1', 'c2', 'c3'], 'tool result messages must stay in original call order');
  } finally {
    await root.fiber.dispose();
  }
});

test('read-model-rebuilder projects SubagentStarted and SubagentCompleted into subAgents', async () => {
  const store = createHarnessEventStore({ now: () => 1000 });
  await store.append({ runId: 'run-sub-proj', kind: 'TaskRunCreated', payload: { title: 'Parallel task' } });
  await store.append({
    runId: 'run-sub-proj',
    kind: 'SubagentStarted',
    payload: {
      agentId: 'fix-a',
      name: 'Fix A',
      task: 'Fix module A',
      mode: 'workspace_write',
      worktreeBranch: 'dda/sub-run-fix-a',
      startedAtMs: 1100
    }
  });
  await store.append({
    runId: 'run-sub-proj',
    kind: 'SubagentCompleted',
    payload: {
      agentId: 'fix-a',
      name: 'Fix A',
      task: 'Fix module A',
      mode: 'workspace_write',
      state: 'SUCCEEDED',
      worktreeBranch: 'dda/sub-run-fix-a',
      changedFilesCount: 2,
      toolCallsCount: 5,
      startedAtMs: 1100,
      updatedAtMs: 2200
    }
  });
  const projection = await rebuildReadModel({ eventStore: store });

  assert.equal(projection.subAgents.length, 1);
  assert.equal(projection.subAgents[0].agentId, 'fix-a');
  assert.equal(projection.subAgents[0].state, 'SUCCEEDED');
  assert.equal(projection.subAgents[0].mode, 'workspace_write');
  assert.equal(projection.subAgents[0].changedFilesCount, 2);
  assert.equal(projection.subAgents[0].toolCallsCount, 5);
  assert.deepEqual(projection.unknownEventKinds, []);
});
