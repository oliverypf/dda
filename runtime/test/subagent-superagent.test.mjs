import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
  registerSubagentTools,
  selectSubagentModelEntry,
  subagentsPlugin
} from '../src/subagent-runtime.mjs';
import { executorSystemInstruction, PROACTIVE_SUBAGENT_INSTRUCTION } from '../src/access-mode-instructions.mjs';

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

test('selectSubagentModelEntry routes readonly to fast tier and reasoning to reasoning tier', () => {
  const cfg = {
    models: [
      { id: 'main', provider: 'deepseek', model: 'deepseek-chat' },
      { id: 'fast', provider: 'deepseek', model: 'deepseek-v4-flash' },
      { id: 'deep', provider: 'deepseek', model: 'deepseek-reasoner' }
    ]
  };
  assert.equal(selectSubagentModelEntry(cfg, { mode: 'readonly' })?.id, 'fast');
  assert.equal(selectSubagentModelEntry(cfg, { tier: 'fast', mode: 'workspace_write' })?.id, 'fast');
  assert.equal(selectSubagentModelEntry(cfg, { tier: 'reasoning', mode: 'workspace_write' })?.id, 'deep');
  assert.equal(selectSubagentModelEntry(cfg, { modelId: 'main' })?.id, 'main');
  assert.equal(selectSubagentModelEntry(cfg, { tier: 'default', mode: 'workspace_write' }), undefined);

  // Explicit modelId from active model or provider catalog is honored even when
  // reasoning tier would otherwise pick a different entry in modelConfig.models.
  const catalogCfg = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gpt-4.1',
    baseURL: 'https://example.test/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    modelReasoningEfforts: { 'claude-sonnet-4': 'high' },
    providerModelCatalogs: [
      { providerKey: 'gateway', models: [{ id: 'gpt-4.1' }, { id: 'claude-sonnet-4' }] }
    ],
    models: [
      { modelId: 'deep', provider: 'deepseek', model: 'deepseek-reasoner', state: 'ACTIVE' }
    ]
  };
  assert.equal(selectSubagentModelEntry(catalogCfg, { tier: 'reasoning', modelId: 'deep', mode: 'readonly' })?.model, 'deepseek-reasoner');
  assert.equal(selectSubagentModelEntry(catalogCfg, { tier: 'reasoning', modelId: 'gpt-4.1', mode: 'readonly' })?.model, 'gpt-4.1');
  const catalogMatch = selectSubagentModelEntry(catalogCfg, { tier: 'reasoning', modelId: 'claude-sonnet-4', mode: 'readonly' });
  assert.equal(catalogMatch?.model, 'claude-sonnet-4');
  assert.equal(catalogMatch?.provider, 'openai-chat');
  assert.equal(catalogMatch?.reasoningEffort, 'high');

  // Proactive subagent policy is injected only when allowSubagents=true and profile!='query'.
  assert.equal(executorSystemInstruction('WORKSPACE', { allowSubagents: true }).includes(PROACTIVE_SUBAGENT_INSTRUCTION), true);
  assert.equal(executorSystemInstruction('WORKSPACE', { profile: 'readonly', allowSubagents: true }).includes(PROACTIVE_SUBAGENT_INSTRUCTION), true);
  assert.equal(executorSystemInstruction('WORKSPACE', { profile: 'query', allowSubagents: true }).includes(PROACTIVE_SUBAGENT_INSTRUCTION), false);
  assert.equal(executorSystemInstruction('WORKSPACE', { allowSubagents: false }).includes(PROACTIVE_SUBAGENT_INSTRUCTION), false);
});

test('continuable subagent.followup preserves prior conversation and reuses the same isolated worktree', async () => {
  const repo = await makeTempGitRepo('dda-sub-followup-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: repo, mode: EXECUTION_MODES.CONTROLLED });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    let sawPriorAssistantOnFollowup = false;
    const provider = makeProvider('test-writer', async function* ({ messages }) {
      const texts = messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : ''));
      const joined = texts.join('\n');
      const toolResults = messages.filter((m) => m?.source?.kind === 'tool');

      // Turn 2 (followup)
      if (joined.includes('NOW_ADD_GAMMA')) {
        sawPriorAssistantOnFollowup = joined.includes('Turn 1 finished alpha.txt');
        if (toolResults.length < 2) {
          yield {
            type: 'tool-call-delta',
            index: 0,
            id: 'write-gamma',
            name: 'file.write',
            argumentsDelta: JSON.stringify({ path: 'gamma.txt', content: 'gamma-from-followup\n' })
          };
          yield { type: 'finish', finishReason: 'tool-calls' };
          return;
        }
        yield { type: 'usage', usage: { inputTokens: 200, outputTokens: 50 } };
        yield { type: 'text-delta', text: 'Turn 2 added gamma.txt' };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }

      // Turn 1
      if (toolResults.length === 0) {
        yield {
          type: 'tool-call-delta',
          index: 0,
          id: 'write-alpha',
          name: 'file.write',
          argumentsDelta: JSON.stringify({ path: 'alpha.txt', content: 'alpha-from-turn1\n' })
        };
        yield { type: 'finish', finishReason: 'tool-calls' };
        return;
      }
      yield { type: 'usage', usage: { inputTokens: 150, outputTokens: 40 } };
      yield { type: 'text-delta', text: 'Turn 1 finished alpha.txt' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(provider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-followup-1',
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
    await root.plugin(subagentsPlugin(coordinator));
    registerSubagentTools(toolRegistry, coordinator);

    // Verify Cordis service seam ctx.subagents is mounted.
    assert.equal(root.subagents, coordinator);

    const turn1 = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [{ id: 'worker-1', name: 'Worker 1', mode: 'workspace_write', goal: 'Update alpha.txt' }]
    });
    assert.equal(turn1.ok, true);
    assert.equal(turn1.results[0].turn, 1);
    assert.deepEqual(turn1.results[0].worktree.changedFiles, ['alpha.txt']);
    const branch1 = turn1.results[0].worktree.branch;

    const turn2 = await toolRegistry.invoke('subagent.followup', {
      subagentId: 'worker-1',
      message: 'NOW_ADD_GAMMA please create gamma.txt as well'
    });
    assert.equal(turn2.ok, true);
    assert.equal(turn2.turn, 2);
    assert.equal(sawPriorAssistantOnFollowup, true, 'followup turn must receive prior assistant message history');
    assert.equal(turn2.worktree.branch, branch1, 'followup must reuse the same worktree branch');
    assert.deepEqual(turn2.worktree.changedFiles.sort(), ['alpha.txt', 'gamma.txt']);
    assert.equal(turn2.usage.inputTokens, 350);
    assert.equal(turn2.usage.outputTokens, 90);
    assert.equal(turn2.usage.totalTokens, 440);

    const merged = await toolRegistry.invoke('subagent.integrate', { action: 'merge', subagentId: 'worker-1' });
    assert.equal(merged.ok, true);
    assert.equal(await readFile(join(repo, 'alpha.txt'), 'utf8'), 'alpha-from-turn1\n');
    assert.equal(await readFile(join(repo, 'gamma.txt'), 'utf8'), 'gamma-from-followup\n');
    await coordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
    await rm(`${repo}.worktrees`, { recursive: true, force: true });
  }
});

test('waitMode=any returns first completed subagent immediately and subagent.interrupt stops straggler cleanly', async () => {
  const repo = await makeTempGitRepo('dda-sub-any-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    const provider = makeProvider('test-model', async function* ({ messages, signal }) {
      const text = messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : '')).join('\n');
      if (text.includes('SLOW_TASK')) {
        await delay(5000, undefined, { signal });
        yield { type: 'text-delta', text: 'slow done' };
      } else {
        await delay(40, undefined, { signal });
        yield { type: 'text-delta', text: 'fast done' };
      }
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(provider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-any-1',
      taskRunner: root.taskRunner,
      modelProvider: provider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry
    });
    registerSubagentTools(toolRegistry, coordinator);

    const started = Date.now();
    const firstBatch = await toolRegistry.invoke('subagent.run_parallel', {
      waitMode: 'any',
      maxConcurrency: 2,
      tasks: [
        { id: 'fast-sub', mode: 'readonly', goal: 'FAST_TASK' },
        { id: 'slow-sub', mode: 'readonly', goal: 'SLOW_TASK' }
      ]
    });
    const elapsed = Date.now() - started;
    assert.equal(elapsed < 1500, true, `waitMode=any must not block on slow subagent (took ${elapsed}ms)`);
    assert.equal(firstBatch.results.length, 1);
    assert.equal(firstBatch.results[0].id, 'fast-sub');
    assert.equal(firstBatch.results[0].summary, 'fast done');
    assert.deepEqual(firstBatch.pendingIds, ['slow-sub']);

    const interrupted = await toolRegistry.invoke('subagent.interrupt', {
      subagentId: 'slow-sub',
      reason: 'fast-sub already answered'
    });
    assert.equal(interrupted.ok, true);
    assert.equal(interrupted.state, 'CANCELLED');
    await coordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
  }
});

test('heterogeneous modelTier routing, contextMode=fork_facts, and Inline & Spill pagination work end-to-end', async () => {
  const repo = await makeTempGitRepo('dda-sub-spill-');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(repo);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    const seenByModel = { fast: [], reasoning: [] };
    const longReport = `HEADER_MARKER ${'Detail line for deep audit.\n'.repeat(120)}TAIL_MARKER`;

    const fastProvider = makeProvider('deepseek-v4-flash', async function* ({ messages }) {
      const joined = messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : '')).join('\n');
      seenByModel.fast.push(joined);
      yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 220 } };
      yield { type: 'text-delta', text: longReport };
      yield { type: 'finish', finishReason: 'stop' };
    });
    const reasoningProvider = makeProvider('deepseek-reasoner', async function* ({ messages }) {
      const joined = messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : '')).join('\n');
      seenByModel.reasoning.push(joined);
      yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 30 } };
      yield { type: 'text-delta', text: 'Reasoner short conclusion' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(reasoningProvider));
    await root.plugin(taskRunnerPlugin);

    const coordinator = createSubagentCoordinator({
      runId: 'run-spill-1',
      taskRunner: root.taskRunner,
      modelProvider: reasoningProvider,
      tierProviders: {
        fast: fastProvider,
        reasoning: reasoningProvider
      },
      getParentFacts: () => [
        { key: 'path:alpha.txt', tool: 'workspace.read', path: 'alpha.txt', digest: 'sha256:abc123' }
      ],
      inlineSummaryMaxChars: 400,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => repo,
      parentToolRegistry: toolRegistry
    });
    registerSubagentTools(toolRegistry, coordinator);

    const batch = await toolRegistry.invoke('subagent.run_parallel', {
      tasks: [
        { id: 'audit-fast', mode: 'readonly', contextMode: 'fork_facts', goal: 'Deep audit' },
        { id: 'plan-deep', mode: 'readonly', modelTier: 'reasoning', contextMode: 'fresh', goal: 'Fresh reasoning' }
      ]
    });

    assert.equal(batch.ok, true);
    const fastRes = batch.results.find((r) => r.id === 'audit-fast');
    const deepRes = batch.results.find((r) => r.id === 'plan-deep');
    assert.equal(fastRes.model, 'deepseek-v4-flash');
    assert.equal(deepRes.model, 'deepseek-reasoner');
    assert.equal(batch.totalUsage.totalTokens, 450);

    // fork_facts inherited parent verified fact; fresh did not.
    assert.match(seenByModel.fast[0], /HOST_TASK_CONTEXT/);
    assert.match(seenByModel.fast[0], /sha256:abc123/);
    assert.doesNotMatch(seenByModel.reasoning[0], /sha256:abc123/);

    // Inline & Spill truncated inline summary and spilled full report.
    assert.equal(fastRes.summary.length <= 420, true);
    assert.equal(fastRes.spill?.truncated, true);
    const spillPath = fastRes.spill.path;

    // Paginate full spilled report cleanly via subagent.integrate(read_report).
    const page1 = await toolRegistry.invoke('subagent.integrate', {
      action: 'read_report',
      subagentId: 'audit-fast',
      offsetChars: 0,
      maxChars: 1500
    });
    assert.equal(page1.ok, true);
    assert.equal(page1.truncated, true);
    assert.match(page1.content, /HEADER_MARKER/);

    let fullRead = page1.content;
    let nextOffset = page1.nextOffsetChars;
    while (nextOffset !== undefined) {
      const nextPage = await toolRegistry.invoke('subagent.integrate', {
        action: 'read_report',
        subagentId: 'audit-fast',
        offsetChars: nextOffset,
        maxChars: 1500
      });
      fullRead += nextPage.content;
      nextOffset = nextPage.nextOffsetChars;
    }
    assert.match(fullRead, /TAIL_MARKER/);

    // Teardown cleans temporary spill files.
    await coordinator.cleanupOnRunExit();
    await assert.rejects(() => access(spillPath));
  } finally {
    await root.fiber.dispose();
    await rm(repo, { recursive: true, force: true });
  }
});
