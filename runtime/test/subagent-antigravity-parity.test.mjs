import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { CAPABILITIES, EXECUTION_MODES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { ReadonlyWorkspace, readonlyWorkspacePlugin } from '../src/plugins/workspace-readonly.mjs';
import { createToolRegistry, registerReadonlyWorkspaceTools, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import {
  createSubagentCoordinator,
  evaluateSubagentCommandGuard,
  registerSubagentTools,
  subagentsPlugin
} from '../src/subagent-runtime.mjs';
import {
  allocateSubagentWorktree,
  discardSubagentWorktree,
  finalizeSubagentWorktree
} from '../src/subagent-worktree.mjs';
import { selectDeferredToolGroups } from '../src/plugins/task-runner.mjs';
import { resolveModelMaxConcurrency } from '../src/model-concurrency-gate.mjs';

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
  await writeFile(join(dir, '.gitignore'), 'node_modules/\n', 'utf8');
  await writeFile(join(dir, 'mod-a.js'), 'export const a = 1;\n', 'utf8');
  await writeFile(join(dir, 'mod-b.js'), 'export const b = 2;\n', 'utf8');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);
  return dir;
};

const makeProvider = (modelName, handler) => ({
  provider: 'test',
  model: modelName,
  async *stream(input) {
    yield* handler(input);
  }
});

const textOfMessages = (messages) => messages
  .map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : ''))
  .join('\n');

test('default concurrency raised to 8 and 1-task batch never shrinks active coordinator semaphore', async () => {
  const prevEnv = process.env.DDA_MODEL_MAX_CONCURRENCY;
  delete process.env.DDA_MODEL_MAX_CONCURRENCY;
  try {
    assert.equal(resolveModelMaxConcurrency(), 8);
  } finally {
    if (prevEnv !== undefined) process.env.DDA_MODEL_MAX_CONCURRENCY = prevEnv;
  }

  const repo = await makeTempGitRepo('dda-sub-sem-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    let inFlight = 0;
    let peak = 0;
    const provider = makeProvider('test-model', async function* ({ messages, signal }) {
      const text = textOfMessages(messages);
      if (text.includes('SHARD_')) {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        try {
          await delay(90, undefined, { signal });
        } finally {
          inFlight -= 1;
        }
      }
      yield { type: 'text-delta', text: 'OK' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(provider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-sem-1',
      taskRunner: root.taskRunner,
      modelProvider: provider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry
    });
    registerSubagentTools(toolRegistry, coordinator);

    // Sharded fan-out of 10 tasks with maxConcurrency=6 running in background.
    const bg = await toolRegistry.invoke('subagent.run_parallel', {
      waitMode: 'none',
      maxConcurrency: 6,
      template: {
        idPrefix: 's',
        role: 'researcher',
        goalTemplate: 'Audit SHARD_{{target}} (#{{index}})'
      },
      shards: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10']
    });
    assert.equal(bg.ok, true);
    assert.equal(bg.startedIds.length, 10);
    assert.equal(bg.concurrency, 6);

    // Launching a 1-task batch concurrently MUST NOT shrink coordinator semaphore to 1!
    const single = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [{ id: 'tiny', mode: 'readonly', goal: 'QUICK' }]
    });
    assert.equal(single.ok, true);

    const waited = await toolRegistry.invoke('subagent.wait', { subagentIds: bg.startedIds });
    assert.equal(waited.ok, true);
    assert.equal(waited.results.length, 10);
    assert.equal(waited.results.every((r) => r.status === 'SUCCEEDED'), true);
    assert.ok(peak >= 5, `expected peak concurrency >= 5 with 6 slots, got ${peak}`);
    await coordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
  }
});

test('multi-stage DAG dependsOn chains upstream results and marks downstream SKIPPED on failure', async () => {
  const repo = await makeTempGitRepo('dda-sub-dag-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    let downstreamSawUpstream = false;
    const provider = makeProvider('test-model', async function* ({ messages }) {
      const text = textOfMessages(messages);
      if (text.includes('GOAL_SCOUT_A')) {
        await delay(30);
        yield { type: 'text-delta', text: 'SCOUT_A_FACT: api=v2' };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }
      if (text.includes('GOAL_SCOUT_FAIL')) {
        throw new Error('BOOM_UPSTREAM');
      }
      if (text.includes('GOAL_DOWNSTREAM_OK')) {
        downstreamSawUpstream = text.includes('SCOUT_A_FACT: api=v2') && text.includes('<upstream_subagent_results>');
        yield { type: 'text-delta', text: 'SYNTH_DONE' };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }
      yield { type: 'text-delta', text: 'SHOULD_NOT_RUN' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(provider));
    await root.plugin(taskRunnerPlugin);

    const emitted = [];
    const coordinator = createSubagentCoordinator({
      runId: 'run-dag-1',
      taskRunner: root.taskRunner,
      modelProvider: provider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry,
      emitEvent: (kind, payload) => emitted.push({ kind, payload })
    });
    registerSubagentTools(toolRegistry, coordinator);

    const batch = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [
        { id: 'scout-a', role: 'researcher', goal: 'GOAL_SCOUT_A' },
        { id: 'scout-fail', role: 'researcher', goal: 'GOAL_SCOUT_FAIL' },
        { id: 'stage-ok', role: 'architect', dependsOn: ['scout-a'], goal: 'GOAL_DOWNSTREAM_OK' },
        { id: 'stage-skip', role: 'verifier', dependsOn: ['scout-fail'], goal: 'GOAL_DOWNSTREAM_SKIP' }
      ]
    });

    const byId = new Map(batch.results.map((r) => [r.id, r]));
    assert.equal(byId.get('scout-a').status, 'SUCCEEDED');
    assert.equal(byId.get('scout-fail').status, 'FAILED');
    assert.equal(byId.get('stage-ok').status, 'SUCCEEDED');
    assert.equal(downstreamSawUpstream, true);
    assert.equal(byId.get('stage-skip').status, 'SKIPPED');
    assert.equal(byId.get('stage-skip').errorCode, 'SUBAGENT_DEPENDENCY_FAILED');
    assert.ok(emitted.some((e) => e.kind === 'subagent.started' && e.payload.agentId === 'stage-ok' && e.payload.state === 'WAITING'));

    // Cycle check fails closed.
    const cycleRes = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [
        { id: 'cyc-a', dependsOn: ['cyc-b'], goal: 'A' },
        { id: 'cyc-b', dependsOn: ['cyc-a'], goal: 'B' }
      ]
    });
    assert.equal(cycleRes.ok, false);
    assert.equal(cycleRes.errorCode, 'SUBAGENT_DEPENDENCY_CYCLE');

    await coordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
  }
});

test('custom define_role and shared blackboard tools allow sibling communication and readonly tool forwarding', async () => {
  const repo = await makeTempGitRepo('dda-sub-bb-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);
    // Register custom read-only parent tools to prove full readOnly forwarding (memory + mcp).
    toolRegistry.register({
      name: 'memory.search',
      description: 'Mock memory search',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false },
      readOnly: true,
      handler: ({ query }) => ({ ok: true, hits: [`mem:${query}`] })
    });
    toolRegistry.register({
      name: 'mcp.docs.search',
      description: 'Mock MCP docs search',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false },
      readOnly: true,
      handler: ({ query }) => ({ ok: true, hits: [`mcp:${query}`] })
    });

    assert.equal(evaluateSubagentCommandGuard({ toolName: 'subagent.share_finding' }).allow, true);
    assert.equal(evaluateSubagentCommandGuard({ toolName: 'subagent.read_findings' }).allow, true);
    assert.equal(evaluateSubagentCommandGuard({ toolName: 'subagent.define_role' }).allow, false);

    let sawMemoryTool = false;
    let sawMcpTool = false;
    let sawRolePrompt = false;
    let readerSawFinding = false;

    const provider = makeProvider('test-model', async function* ({ messages, tools }) {
      const text = textOfMessages(messages);
      const toolResults = messages.filter((m) => m?.source?.kind === 'tool');
      if (text.includes('ROLE_WRITER')) {
        sawRolePrompt = text.includes('CUSTOM_CONTRACT_GUARD');
        sawMemoryTool = (tools ?? []).some((t) => t.name === 'memory.search');
        sawMcpTool = (tools ?? []).some((t) => t.name === 'mcp.docs.search');
        if (toolResults.length === 0) {
          yield {
            type: 'tool-call-delta',
            index: 0,
            id: 'share-1',
            name: 'subagent.share_finding',
            argumentsDelta: JSON.stringify({ topic: 'schema', summary: 'export interface Foo { id: string }', paths: ['mod-a.js'] })
          };
          yield { type: 'finish', finishReason: 'tool-calls' };
          return;
        }
        yield { type: 'text-delta', text: 'SHARED_OK' };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }
      if (toolResults.length === 0) {
        yield {
          type: 'tool-call-delta',
          index: 0,
          id: 'read-1',
          name: 'subagent.read_findings',
          argumentsDelta: JSON.stringify({ topic: 'schema' })
        };
        yield { type: 'finish', finishReason: 'tool-calls' };
        return;
      }
      readerSawFinding = text.includes('export interface Foo { id: string }') || JSON.stringify(toolResults).includes('export interface Foo');
      yield { type: 'text-delta', text: 'READ_OK' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(provider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-bb-1',
      taskRunner: root.taskRunner,
      modelProvider: provider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry
    });
    registerSubagentTools(toolRegistry, coordinator);

    const roleRes = await toolRegistry.invoke('subagent.define_role', {
      name: 'contract_auditor',
      systemPrompt: 'CUSTOM_CONTRACT_GUARD: check exported interfaces.',
      defaultMode: 'readonly',
      defaultModelTier: 'fast'
    });
    assert.equal(roleRes.ok, true);

    const batch = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [
        { id: 'pub', role: 'contract_auditor', goal: 'ROLE_WRITER 检索长期记忆 memory.search' },
        { id: 'sub', role: 'researcher', dependsOn: ['pub'], goal: 'ROLE_READER' }
      ]
    });
    assert.equal(batch.ok, true);
    assert.equal(sawRolePrompt, true);
    assert.equal(sawMemoryTool, true);
    assert.equal(sawMcpTool, true);
    assert.equal(readerSawFinding, true);

    const status = await toolRegistry.invoke('subagent.status', {});
    assert.equal(status.ok, true);
    assert.equal(status.sharedFindingsCount, 1);
    assert.deepEqual(status.customRoles, ['contract_auditor']);
    await coordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
  }
});

test('isolation=shared_scoped enforces disjoint scopes and rejects overlap and out-of-scope writes', async () => {
  const repo = await makeTempGitRepo('dda-sub-scoped-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: repo, mode: EXECUTION_MODES.CONTROLLED });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    const provider = makeProvider('test-model', async function* ({ messages }) {
      const text = textOfMessages(messages);
      const toolResults = messages.filter((m) => m?.source?.kind === 'tool');
      if (text.includes('TRY_ESCAPE')) {
        if (toolResults.length === 0) {
          yield {
            type: 'tool-call-delta',
            index: 0,
            id: 'esc-1',
            name: 'file.write',
            argumentsDelta: JSON.stringify({ path: 'mod-b.js', content: 'HACKED' })
          };
          yield { type: 'finish', finishReason: 'tool-calls' };
          return;
        }
        const errPayload = JSON.stringify(toolResults);
        yield { type: 'text-delta', text: errPayload.includes('SUBAGENT_PATH_OUT_OF_SCOPE') ? 'BLOCKED_OK' : 'UNEXPECTED' };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }
      const target = text.includes('WRITE_A') ? 'mod-a.js' : 'mod-b.js';
      if (toolResults.length === 0) {
        yield {
          type: 'tool-call-delta',
          index: 0,
          id: `w-${target}`,
          name: 'file.write',
          argumentsDelta: JSON.stringify({ path: target, content: `// scoped ${target}\n` })
        };
        yield { type: 'finish', finishReason: 'tool-calls' };
        return;
      }
      yield { type: 'text-delta', text: `SCOPED_WROTE:${target}` };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(provider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-scoped-1',
      taskRunner: root.taskRunner,
      modelProvider: provider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry,
      parentMonitor: monitor,
      getAccessMode: () => 'FULL_ACCESS',
      approvedCapabilities: [CAPABILITIES.WRITE_FILE, CAPABILITIES.SHELL],
      approvedCommands: ['node'],
      requestApproval: async () => true
    });
    registerSubagentTools(toolRegistry, coordinator);

    // Overlapping scopes are rejected upfront.
    const overlapRes = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [
        { id: 'ov-1', mode: 'workspace_write', isolation: 'shared_scoped', allowedWritePaths: ['mod-a.js'], goal: 'A' },
        { id: 'ov-2', mode: 'workspace_write', isolation: 'shared_scoped', allowedWritePaths: ['mod-a.js'], goal: 'B' }
      ]
    });
    assert.equal(overlapRes.ok, false);
    assert.equal(overlapRes.errorCode, 'SUBAGENT_WRITE_SCOPE_OVERLAP');

    // Disjoint writes run in-place without creating git worktrees.
    const batch = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [
        { id: 'sc-a', mode: 'workspace_write', isolation: 'shared_scoped', allowedWritePaths: ['mod-a.js'], goal: 'WRITE_A' },
        { id: 'sc-b', mode: 'workspace_write', isolation: 'shared_scoped', allowedWritePaths: ['mod-b.js'], goal: 'WRITE_B' }
      ]
    });
    assert.equal(batch.ok, true);
    assert.equal(await readFile(join(repo, 'mod-a.js'), 'utf8'), '// scoped mod-a.js\n');
    assert.equal(await readFile(join(repo, 'mod-b.js'), 'utf8'), '// scoped mod-b.js\n');
    assert.equal(coordinator.listWorktrees().length, 0);

    // Out-of-scope write is deterministically denied.
    const escapeBatch = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [
        { id: 'sc-esc', mode: 'workspace_write', isolation: 'shared_scoped', allowedWritePaths: ['mod-a.js'], goal: 'TRY_ESCAPE' }
      ]
    });
    assert.equal(escapeBatch.results[0].summary, 'BLOCKED_OK');
    assert.equal(await readFile(join(repo, 'mod-b.js'), 'utf8'), '// scoped mod-b.js\n');
    await coordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
  }
});

test('worktree auto-links node_modules junctions, never commits them, and deduplicates dirty snapshots', async () => {
  const repo = await makeTempGitRepo('dda-sub-nm-');
  try {
    // Add an untracked node_modules fixture and a dirty tracked edit.
    await mkdir(join(repo, 'node_modules', 'fake-pkg'), { recursive: true });
    await writeFile(join(repo, 'node_modules', 'fake-pkg', 'index.js'), 'export const val = 42;\n', 'utf8');
    await writeFile(join(repo, 'mod-a.js'), 'export const a = 999;\n', 'utf8');

    const [wt1, wt2] = await Promise.all([
      allocateSubagentWorktree({ workspaceRoot: repo, runId: 'run-nm', subagentId: 's1', baseMode: 'WORKING_TREE_SNAPSHOT' }),
      allocateSubagentWorktree({ workspaceRoot: repo, runId: 'run-nm', subagentId: 's2', baseMode: 'WORKING_TREE_SNAPSHOT' })
    ]);

    assert.ok(wt1.snapshotCommit, 'expected snapshot commit');
    assert.equal(wt1.snapshotCommit, wt2.snapshotCommit, 'concurrent allocations must share deduplicated snapshot commit');

    // node_modules junction must be readable in the isolated worktree.
    const nmStat = await lstat(join(wt1.path, 'node_modules'));
    assert.equal(nmStat.isSymbolicLink(), true);
    assert.equal(await readFile(join(wt1.path, 'node_modules', 'fake-pkg', 'index.js'), 'utf8'), 'export const val = 42;\n');

    await writeFile(join(wt1.workspace, 'mod-a.js'), 'export const a = 1000;\n', 'utf8');
    const fin = await finalizeSubagentWorktree(wt1);
    assert.equal(fin.hasChanges, true);
    assert.deepEqual(fin.changedFiles, ['mod-a.js'], 'node_modules must never be staged or committed');

    await discardSubagentWorktree(wt1, { force: true });
    await discardSubagentWorktree(wt2, { force: true });
    // Original node_modules must still exist untouched!
    assert.equal(await readFile(join(repo, 'node_modules', 'fake-pkg', 'index.js'), 'utf8'), 'export const val = 42;\n');
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(`${repo}.worktrees`, { recursive: true, force: true });
  }
});

test('taskRunner reactively wakes on background waitMode=none subagents instead of aborting them', async () => {
  const repo = await makeTempGitRepo('dda-sub-react-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    let parentRound = 0;
    let sawNotification = false;
    const provider = makeProvider('test-model', async function* ({ messages }) {
      const text = textOfMessages(messages);
      if (text.includes('BG_JOB')) {
        await delay(120);
        yield { type: 'text-delta', text: 'BG_RESULT_TOKEN_777' };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }
      parentRound += 1;
      if (parentRound === 1) {
        yield {
          type: 'tool-call-delta',
          index: 0,
          id: 'launch-bg',
          name: 'subagent.run_parallel',
          argumentsDelta: JSON.stringify({
            waitMode: 'none',
            tasks: [{ id: 'bg-1', mode: 'readonly', goal: 'BG_JOB' }]
          })
        };
        yield { type: 'finish', finishReason: 'tool-calls' };
        return;
      }
      if (parentRound === 2) {
        // Parent attempts to finish while bg-1 is still running; taskRunner must await & wake parent!
        yield { type: 'text-delta', text: 'Preliminary draft.' };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }
      sawNotification = text.includes('HOST_SUBAGENT_NOTIFICATION') && text.includes('BG_RESULT_TOKEN_777');
      yield { type: 'text-delta', text: sawNotification ? 'FINAL_WITH_BG_RESULT' : 'MISSING_BG' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(provider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-react-1',
      taskRunner: root.taskRunner,
      modelProvider: provider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry
    });
    await root.plugin(subagentsPlugin(coordinator));
    registerSubagentTools(toolRegistry, coordinator);

    const res = await root.taskRunner.run({
      prompt: 'Launch background check and wait automatically',
      workspace: snapshot,
      maxToolRounds: 6
    });
    assert.equal(sawNotification, true);
    assert.equal(res.text, 'FINAL_WITH_BG_RESULT');
    await coordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
  }
});

test('taskRunner executes distinct subagent.followup calls in parallel and merge_batch merges multiple worktrees', async () => {
  const repo = await makeTempGitRepo('dda-sub-batch-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: repo, mode: EXECUTION_MODES.CONTROLLED });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    let followupInFlight = 0;
    let followupPeak = 0;
    let releaseBarrier;
    const bothArrived = new Promise((resolveBarrier) => {
      releaseBarrier = resolveBarrier;
    });
    const provider = makeProvider('test-model', async function* ({ messages }) {
      const text = textOfMessages(messages);
      const toolResults = messages.filter((m) => m?.source?.kind === 'tool');
      if (text.includes('FOLLOW_WAIT')) {
        followupInFlight += 1;
        followupPeak = Math.max(followupPeak, followupInFlight);
        if (followupInFlight >= 2) releaseBarrier();
        let fallbackTimer;
        try {
          await Promise.race([
            bothArrived,
            new Promise((resolveTimeout) => {
              fallbackTimer = setTimeout(resolveTimeout, 1500);
              fallbackTimer.unref?.();
            })
          ]);
        } finally {
          clearTimeout(fallbackTimer);
          followupInFlight -= 1;
        }
        yield { type: 'text-delta', text: 'FOLLOW_DONE' };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }
      if (text.includes('INIT_A') || text.includes('INIT_B')) {
        const target = text.includes('INIT_A') ? 'mod-a.js' : 'mod-b.js';
        if (toolResults.length === 0) {
          yield {
            type: 'tool-call-delta',
            index: 0,
            id: `init-${target}`,
            name: 'file.write',
            argumentsDelta: JSON.stringify({ path: target, content: `// merged ${target}\n` })
          };
          yield { type: 'finish', finishReason: 'tool-calls' };
          return;
        }
        yield { type: 'text-delta', text: `INIT_DONE:${target}` };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }
      // Parent driver turn: emit two concurrent subagent.followup calls in one round.
      if (toolResults.length === 0) {
        yield {
          type: 'tool-call-delta',
          index: 0,
          id: 'fu-a',
          name: 'subagent.followup',
          argumentsDelta: JSON.stringify({ subagentId: 'wa', message: 'FOLLOW_WAIT A' })
        };
        yield {
          type: 'tool-call-delta',
          index: 1,
          id: 'fu-b',
          name: 'subagent.followup',
          argumentsDelta: JSON.stringify({ subagentId: 'wb', message: 'FOLLOW_WAIT B' })
        };
        yield { type: 'finish', finishReason: 'tool-calls' };
        return;
      }
      yield { type: 'text-delta', text: 'PARENT_DONE' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(provider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-batch-1',
      taskRunner: root.taskRunner,
      modelProvider: provider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry,
      parentMonitor: monitor,
      getAccessMode: () => 'FULL_ACCESS',
      approvedCapabilities: [CAPABILITIES.WRITE_FILE],
      requestApproval: async () => true
    });
    registerSubagentTools(toolRegistry, coordinator);

    const init = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [
        { id: 'wa', mode: 'workspace_write', goal: 'INIT_A' },
        { id: 'wb', mode: 'workspace_write', goal: 'INIT_B' }
      ]
    });
    assert.equal(init.ok, true);

    await root.taskRunner.run({
      prompt: 'Follow up both workers concurrently',
      workspace: snapshot,
      maxToolRounds: 4
    });
    assert.equal(followupPeak >= 2, true, `expected parallel followup execution, peak=${followupPeak}`);

    const batchMerge = await toolRegistry.invoke('subagent.integrate', { action: 'merge_batch' });
    assert.equal(batchMerge.ok, true);
    assert.equal(batchMerge.merged.length, 2);
    assert.equal(batchMerge.conflicts.length, 0);
    assert.equal(await readFile(join(repo, 'mod-a.js'), 'utf8'), '// merged mod-a.js\n');
    assert.equal(await readFile(join(repo, 'mod-b.js'), 'utf8'), '// merged mod-b.js\n');

    await coordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
    await rm(`${repo}.worktrees`, { recursive: true, force: true });
  }
});

test('selectDeferredToolGroups activates subagent on multi-module intents for compact models', () => {
  const allTools = [
    'workspace.list', 'workspace.read', 'workspace.read_many', 'workspace.grep', 'workspace.find',
    'file.patch', 'file.write', 'shell.execute', 'test.execute',
    'subagent.run_parallel', 'subagent.wait', 'subagent.status', 'subagent.define_role'
  ].map((name) => ({ name, parameters: { type: 'object', properties: {} } }));

  const multiModule = selectDeferredToolGroups({
    allTools,
    prompt: '请做跨模块架构审计并检查各子系统状态',
    modelId: 'deepseek-v4-flash'
  });
  assert.ok(multiModule.activeTools.some((t) => t.name === 'subagent.run_parallel'));
  assert.equal(multiModule.deferredGroups.has('subagent'), false);

  const microEdit = selectDeferredToolGroups({
    allTools,
    prompt: 'Fix the race condition in async-queue.mjs',
    modelId: 'deepseek-v4-flash'
  });
  assert.equal(microEdit.deferredGroups.has('subagent'), true);
});
