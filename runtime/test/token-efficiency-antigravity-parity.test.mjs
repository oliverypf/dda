import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ToolRegistry, createToolRegistry, registerReadonlyWorkspaceTools, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { registerDiagramTools } from '../src/diagram-tools.mjs';
import { registerDramaTools } from '../src/drama-tools.mjs';
import { registerSubagentTools } from '../src/subagent-runtime.mjs';
import { registerExecutorTools } from '../src/controlled-tools.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { createOpenAICompatiblePlugin } from '../src/plugins/model-openai.mjs';
import {
  classifyDeepThinkingTask,
  selectDeferredToolGroups,
  slimModelFacingToolOutput,
  taskRunnerPlugin
} from '../src/plugins/task-runner.mjs';
import {
  applyChatCacheControlBreakpoints,
  shouldUseExplicitCacheControl
} from '../src/prompt-cache.mjs';
import {
  FULL_ACCESS_SYSTEM_INSTRUCTION,
  READONLY_WORKSPACE_SYSTEM_INSTRUCTION,
  executorSystemInstruction,
  extractMissingPromptGuidanceClauses
} from '../src/access-mode-instructions.mjs';
import { areCompatibleCacheProfiles } from '../src/host/task-orchestrator.mjs';

const restoreEnv = (name, value) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

test('heavy tools expose slim promptSchema while keeping strict inputSchema validation', async () => {
  const registry = createToolRegistry({ allowSideEffects: true });
  registerDiagramTools(registry, { monitor: {}, leaseProvider: () => undefined });
  registerDramaTools(registry, { monitor: {}, leaseProvider: { canLease: () => true } });
  registerSubagentTools(registry, {
    runParallel: async () => ({ ok: true }),
    wait: async () => ({ ok: true }),
    followup: async () => ({ ok: true }),
    interrupt: async () => ({ ok: true }),
    integrate: async () => ({ ok: true }),
    defineRole: () => ({ ok: true }),
    getStatus: () => ({ ok: true })
  });

  const defs = new Map(registry.list().map((t) => [t.name, t]));

  for (const name of ['diagram.build', 'diagram.patch', 'drama.build', 'drama.patch']) {
    const fullDef = defs.get(name);
    assert.ok(fullDef?.promptSchema, `${name} must expose promptSchema`);
    const fullLen = JSON.stringify(fullDef.inputSchema).length;
    const slimLen = JSON.stringify(fullDef.promptSchema).length;
    assert.ok(fullLen > 15_000, `${name} full schema expected >15KB, got ${fullLen}`);
    assert.ok(slimLen < 4_000, `${name} promptSchema expected <4KB, got ${slimLen}`);
  }

  const subFullLen = JSON.stringify(defs.get('subagent.run_parallel').inputSchema).length;
  const subSlimLen = JSON.stringify(defs.get('subagent.run_parallel').promptSchema).length;
  assert.ok(subSlimLen < 2_200, `subagent.run_parallel promptSchema expected <2.2KB, got ${subSlimLen}`);
  assert.ok(subSlimLen < subFullLen, 'subagent.run_parallel promptSchema must be smaller than inputSchema');

  // Strict runtime inputSchema validation still rejects unknown keys.
  await assert.rejects(
    () => registry.invoke('diagram.build', { spec: { title: 'x', bogusField: 1 } }),
    /TOOL_INVALID_INPUT|additional/i
  );
  await assert.rejects(
    () => registry.invoke('drama.build', { path: 'a.mp4', spec: { title: 'x', bogusSpecKey: 1, scenes: [] } }),
    /TOOL_INVALID_INPUT|additional/i
  );
});

test('workspace and executor tool descriptions eliminate repeated boilerplate while keeping test.execute lease list', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-desc-slim-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const registry = createToolRegistry({ allowSideEffects: true });
  registerReadonlyWorkspaceTools(registry, new ReadonlyWorkspace(dir));
  const leaseProvider = () => undefined;
  Object.defineProperty(leaseProvider, 'approvedCommands', { value: Object.freeze(['node']) });
  registerExecutorTools(registry, { shell: async () => ({}), writeFile: async () => ({}), test: async () => ({}) }, { leaseProvider });

  for (const tool of registry.list().filter((entry) => entry.name.startsWith('workspace.'))) {
    assert.equal(tool.description.includes('When the user has enabled full access'), false, `${tool.name} should not repeat FULL_ACCESS_PATH_GUIDANCE`);
  }
  const shellTool = registry.list().find((entry) => entry.name === 'shell.execute');
  const testTool = registry.list().find((entry) => entry.name === 'test.execute');
  assert.match(testTool.description, /Lease-approved executables: \["node"\]/u);
  assert.ok(testTool.description.length + 1000 < shellTool.description.length, 'test.execute description should avoid duplicating full shell guidance');
});

test('dynamic connector/mcp deferral and cross-turn Tier-0 tool.load_group digest invariance', () => {
  const allTools = [
    ...Array.from({ length: 10 }, (_, idx) => ({ name: `workspace.core_${idx}`, parameters: { type: 'object', properties: {} } })),
    { name: 'diagram.build', parameters: { type: 'object', properties: {} } },
    { name: 'presentation.build', parameters: { type: 'object', properties: {} } },
    { name: 'connector.github.create_pr', parameters: { type: 'object', properties: {} } },
    { name: 'mcp.linear.list_issues', parameters: { type: 'object', properties: {} } }
  ];

  const turn1 = selectDeferredToolGroups({
    allTools,
    prompt: 'Fix null check in src/app.mjs',
    compact: false
  });
  assert.ok(turn1.deferredGroups.has('connector'));
  assert.ok(turn1.deferredGroups.has('mcp'));
  assert.ok(!turn1.activeTools.some((t) => t.name === 'connector.github.create_pr'));
  assert.ok(!turn1.activeTools.some((t) => t.name === 'mcp.linear.list_issues'));
  const lg1 = turn1.activeTools.find((t) => t.name === 'tool.load_group');
  assert.ok(lg1.parameters.properties.group.enum.includes('connector'));
  assert.ok(lg1.parameters.properties.group.enum.includes('mcp'));

  // Turn 2 unlocks diagram + connector; Tier-0 tool.load_group schema stays byte-identical.
  const turn2 = selectDeferredToolGroups({
    allTools,
    prompt: '画一个架构图并创建 github PR',
    priorActiveToolNames: turn1.activeTools.map((t) => t.name),
    compact: false
  });
  assert.equal(turn2.deferredGroups.has('diagram'), false);
  assert.equal(turn2.deferredGroups.has('connector'), false);
  assert.ok(turn2.activeTools.some((t) => t.name === 'diagram.build'));
  assert.ok(turn2.activeTools.some((t) => t.name === 'connector.github.create_pr'));
  const lg2 = turn2.activeTools.find((t) => t.name === 'tool.load_group');
  assert.deepEqual(lg2, lg1);
});

test('explicit cache_control supports tool-loop rolling checkpoints, Gemini 2.5/3, Tier-0 tools, and HTTP 400 fallback', async (t) => {
  assert.equal(shouldUseExplicitCacheControl({
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'google/gemini-2.5-pro',
    protocol: 'chat-completions'
  }), true);
  assert.equal(shouldUseExplicitCacheControl({
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'google/gemini-3-flash',
    protocol: 'chat-completions'
  }), true);
  assert.equal(shouldUseExplicitCacheControl({
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    model: 'gemini-2.5-pro',
    protocol: 'chat-completions'
  }), false);

  const wire = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'anchor' },
    { role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: '1', content: 'tool result 1' },
    { role: 'assistant', content: null, tool_calls: [{ id: '2', type: 'function', function: { name: 'read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: '2', content: 'tool result 2' }
  ];
  const marked = applyChatCacheControlBreakpoints(wire);
  assert.equal(marked[0].content[0].cache_control?.type, 'ephemeral');
  assert.equal(marked[1].content[0].cache_control?.type, 'ephemeral');
  assert.equal(marked[3].content[0].cache_control?.type, 'ephemeral');
  const markedCount = marked.filter((m) => Array.isArray(m.content) && m.content.some((p) => p.cache_control?.type === 'ephemeral')).length;
  assert.equal(markedCount, 3);

  const prevFetch = globalThis.fetch;
  const prevKey = process.env.DDA_TEST_CACHE_TOOL_KEY;
  const seenBodies = [];
  globalThis.fetch = async (_url, init) => {
    const parsed = JSON.parse(init.body);
    seenBodies.push(parsed);
    if (seenBodies.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'cache_control is not supported' } }), { status: 400 });
    }
    return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  process.env.DDA_TEST_CACHE_TOOL_KEY = 'k';
  t.after(() => {
    globalThis.fetch = prevFetch;
    restoreEnv('DDA_TEST_CACHE_TOOL_KEY', prevKey);
  });

  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    model: 'anthropic/claude-sonnet-4',
    apiKeyEnv: 'DDA_TEST_CACHE_TOOL_KEY'
  }));
  const tools = [
    { name: 'alpha', description: 'a', inputSchema: { type: 'object', properties: {} }, _cacheTier: 0 },
    { name: 'beta', description: 'b', inputSchema: { type: 'object', properties: {} }, _cacheTier: 0 },
    { name: 'gamma', description: 'g', inputSchema: { type: 'object', properties: {} }, _cacheTier: 1 }
  ];
  for await (const _ of root.modelProvider.stream({
    system: 'sys',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }],
    tools
  })) { /* drain */ }

  assert.equal(seenBodies.length, 2);
  assert.equal(seenBodies[0].tools[1].cache_control?.type, 'ephemeral', 'last Tier-0 tool must carry cache_control');
  assert.equal(seenBodies[0].tools[2].cache_control, undefined, 'Tier-1 tool must not carry cache_control');
  assert.equal(seenBodies[1].tools.some((entry) => Boolean(entry.cache_control)), false, 'HTTP 400 fallback must strip tool cache_control');
});

test('cross-turn profile compatibility preserves workspace KV prefix and restores missing guidance', () => {
  assert.equal(areCompatibleCacheProfiles('workspace-readonly', 'full-executor'), true);
  assert.equal(areCompatibleCacheProfiles('mixed-source-readonly', 'full-executor'), true);
  assert.equal(areCompatibleCacheProfiles('external-lookup', 'full-executor'), false);

  const missing = extractMissingPromptGuidanceClauses(READONLY_WORKSPACE_SYSTEM_INSTRUCTION, FULL_ACCESS_SYSTEM_INSTRUCTION);
  assert.ok(missing.some((clause) => clause.includes('Software engineering execution discipline:')));
});

test('slimModelFacingToolOutput trims redundant tool telemetry and oversized passing outputs while preserving errors', () => {
  const bigDiff = 'diff --git a/a.js b/a.js\n' + '+line\n'.repeat(600);
  const slimPatch = slimModelFacingToolOutput('file.patch', {
    ok: true,
    action: 'patch_file',
    state: 'OBSERVED',
    lease: 'lease-1',
    path: 'a.js',
    afterDigest: 'sha256:abc',
    contentDigest: 'sha256:abc',
    diff: bigDiff
  });
  assert.equal(Object.hasOwn(slimPatch, 'lease'), false);
  assert.equal(Object.hasOwn(slimPatch, 'action'), false);
  assert.equal(Object.hasOwn(slimPatch, 'state'), false);
  assert.equal(Object.hasOwn(slimPatch, 'afterDigest'), false);
  assert.equal(slimPatch.diffTruncated, true);
  assert.ok(slimPatch.diff.length <= 1250);

  const bigStdout = 'PASS line\n'.repeat(2000);
  const slimOkShell = slimModelFacingToolOutput('shell.execute', {
    ok: true, action: 'shell', state: 'OBSERVED', lease: 'l1', commandDigest: 'sha256:cmd', stdout: bigStdout, stderr: ''
  }, {});
  assert.equal(slimOkShell.stdoutTruncated, true);
  assert.ok(slimOkShell.stdout.length < 12_500);
  assert.equal(Object.hasOwn(slimOkShell, 'commandDigest'), false);

  const failingShell = slimModelFacingToolOutput('shell.execute', {
    ok: false, stdout: bigStdout, stderr: ''
  }, {});
  assert.equal(failingShell.stdout.length, bigStdout.length);

  const slimFocus = slimModelFacingToolOutput('workspace.focus', {
    found: true, symbol: 'foo', snippet: 'function foo() {}', symbols: Array.from({ length: 20 }, (_, i) => ({ name: `s${i}` }))
  });
  assert.equal(Object.hasOwn(slimFocus, 'symbols'), false);
  assert.equal(slimFocus.totalSymbols, 20);

  const slimLog = slimModelFacingToolOutput('workspace.git_log', {
    commits: [{ hash: 'a'.repeat(40), shortHash: 'aaaaaaa', subject: 'test' }]
  });
  assert.equal(Object.hasOwn(slimLog.commits[0], 'hash'), false);
  assert.equal(slimLog.commits[0].shortHash, 'aaaaaaa');
});

test('taskRunner deduplicates unchanged file reads, throttles HOST_TASK_CONTEXT, and keeps tools on loopLimitSynthesis', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-read-dedup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let fileContent = 'export const line = "hello world";\n'.repeat(45);
  await writeFile(join(dir, 'big.mjs'), fileContent, 'utf8');

  const ws = new ReadonlyWorkspace(dir);
  const registry = createToolRegistry({ allowSideEffects: true });
  registerReadonlyWorkspaceTools(registry, ws);
  registry.register({
    name: 'file.patch',
    description: 'Patch file',
    readOnly: false,
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' } }, required: ['path', 'text'] },
    handler: async ({ path, text }) => {
      fileContent = text;
      await writeFile(join(dir, path), text, 'utf8');
      return { ok: true, action: 'patch_file', state: 'OBSERVED', lease: 'l', path, contentDigest: 'sha256:new', afterDigest: 'sha256:new', diff: '+x\n'.repeat(900) };
    }
  });

  const seenRequests = [];
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'deepseek-v4',
    async *stream(req) {
      seenRequests.push({
        tools: structuredClone(req.tools ?? []),
        toolChoice: req.toolChoice,
        cacheScope: req.cacheScope,
        messages: structuredClone(req.messages)
      });
      const step = seenRequests.length;
      if (step === 1 || step === 2 || step === 4 || step === 5) {
        yield { type: 'tool-call', id: `r${step}`, name: 'workspace.read', arguments: JSON.stringify({ path: 'big.mjs' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (step === 3) {
        yield { type: 'tool-call', id: 'p3', name: 'file.patch', arguments: JSON.stringify({ path: 'big.mjs', text: 'export const updated = true;\n'.repeat(45) }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (step === 6) {
        yield { type: 'tool-call', id: 'p6', name: 'task.plan', arguments: JSON.stringify({ steps: [{ title: 'Done', status: 'in_progress' }] }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: 'Loop limit synthesized cleanly.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'dedup-fixture'));
  await root.plugin(taskRunnerPlugin);

  const result = await root.taskRunner.run({
    prompt: 'Inspect big.mjs repeatedly',
    originalGoal: 'Inspect big.mjs repeatedly',
    workspace: { granted: true, root: dir, rootLabel: 'fixture', snapshotDigest: 'sha256:s', entries: [{ path: 'big.mjs', kind: 'FILE', sizeBytes: fileContent.length }], sections: [] },
    maxToolRounds: 6
  });

  // Fallback cacheScope populated when provider is not wrapped withModelUsage.
  assert.ok(seenRequests[0].cacheScope);

  // Round 2 unchanged re-read is deduplicated in model-facing tool message.
  const toolText = (reqIdx, callId) => seenRequests[reqIdx].messages
    .find((m) => m.source?.kind === 'tool' && m.content?.[0]?.toolCallId === callId)?.content?.[0]?.content?.[0]?.text ?? '';
  const r2 = JSON.parse(toolText(2, 'r2'));
  assert.equal(r2.unchangedInActiveContext, true);
  assert.equal(r2.previousReadRound, 1);

  // Round 3 patch output is slimmed.
  const p3 = JSON.parse(toolText(3, 'p3'));
  assert.equal(p3.diffTruncated, true);
  assert.equal(Object.hasOwn(p3, 'lease'), false);

  // Round 4 after patch returns fresh content in full; Round 5 deduplicates again.
  const r4 = JSON.parse(toolText(4, 'r4'));
  assert.equal(r4.unchangedInActiveContext, undefined);
  assert.ok(r4.content.includes('updated = true'));
  const r5 = JSON.parse(toolText(5, 'r5'));
  assert.equal(r5.unchangedInActiveContext, true);

  // Uncompacted round 5 does not inject redundant HOST_TASK_CONTEXT spam.
  const factsCount = (req) => req.messages.filter((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => String(p?.text ?? '').includes('HOST_TASK_CONTEXT:'))).length;
  assert.equal(factsCount(seenRequests[4]), 0);

  // Synthesis round preserves tool prefix with toolChoice: 'none'.
  const synthReq = seenRequests[seenRequests.length - 1];
  assert.equal(synthReq.toolChoice, 'none');
  assert.ok(synthReq.tools.length > 0);
  assert.equal(result.loopLimitConverged, true);
});

test('reasoning effort calibration and domain-scoped system instructions save prompt and thinking tokens', () => {
  const routine = classifyDeepThinkingTask({
    prompt: 'Fix off-by-one bug in utils.js and run unit test',
    workflowInstructions: '[coding-workflows:software-engineering] Write clean code.'
  });
  assert.equal(routine.deepThinking, false);

  const comparativeToken = classifyDeepThinkingTask({ prompt: 'dda的token效率不如antigravity，提高它' });
  const comparativeEng = classifyDeepThinkingTask({ prompt: 'dda的工程能力不如antigravity，提升它' });
  assert.equal(comparativeToken.deepThinking, true);
  assert.equal(comparativeEng.deepThinking, true);

  const scoped = executorSystemInstruction('USER_FILESYSTEM', { prompt: 'Fix off-by-one bug in src/index.js' });
  assert.ok(FULL_ACCESS_SYSTEM_INSTRUCTION.length - scoped.length > 3_000,
    `expected >3000 chars saved by domain scoping, got ${FULL_ACCESS_SYSTEM_INSTRUCTION.length - scoped.length}`);
  const diagFull = executorSystemInstruction('USER_FILESYSTEM', { prompt: '诊断本地历史任务 thread-abcd1234 的崩溃日志' });
  const restored = extractMissingPromptGuidanceClauses(scoped, diagFull);
  assert.ok(restored.some((clause) => clause.includes('diagnostics.list_tasks')));
});
