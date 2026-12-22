import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { createMemoryJournal } from '../src/memory-journal.mjs';
import { createJournalContextPort } from '../src/journal-context-port.mjs';
import { createToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { registerPresentationTools } from '../src/presentation-tools.mjs';
import { promptCharBuckets } from '../src/model-usage.mjs';
import { cacheDigest, stableToolDefinitions } from '../src/prompt-cache.mjs';
import {
  saveRunPrefixState,
  readRunPrefixState,
  deleteRunResponse
} from '../src/run-response-store.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import {
  resolveRoundReasoningEffort,
  selectDeferredToolGroups,
  taskRunnerPlugin
} from '../src/plugins/task-runner.mjs';

test('JournalContextPort filters Chinese/English stopwords and prevents noisy PPT/video/exe recall', async () => {
  const journal = createMemoryJournal({ now: () => 5000 });
  const workspacePath = 'C:\\Users\\User\\hmCodex-local';
  const records = [
    journal.propose({
      runId: 'run-ppt',
      statement: '项目改动经验（写一个介绍这个项目的ppt）：完成该类需求并通过规则核验时，关键修改文件包括 docs/build-project-pptx.mjs。',
      sourceEventIds: ['e1'],
      workspacePath,
      scope: 'workspace',
      kind: 'SKILL',
      key: 'project:files:ppt'
    }),
    journal.propose({
      runId: 'run-video',
      statement: '项目改动经验（写一个介绍这个项目的视频）：完成该类需求并通过规则核验时，关键修改文件包括 docs/verify-project-intro-video.mjs。',
      sourceEventIds: ['e2'],
      workspacePath,
      scope: 'workspace',
      kind: 'SKILL',
      key: 'project:files:video'
    }),
    journal.propose({
      runId: 'run-exe',
      statement: '项目命令经验（卸载这个应用）：在工作区根目录执行 Uninstall Orca.exe /S 已核验可成功完成。',
      sourceEventIds: ['e3'],
      workspacePath,
      scope: 'workspace',
      kind: 'SKILL',
      key: 'workflow:cmd:orca'
    })
  ];
  for (const r of records) {
    journal.verify(r.memoryId, { accepted: true });
    journal.activate(r.memoryId);
  }
  const port = createJournalContextPort({ journal });

  // Unrelated question sharing only the stopword bigram "这个" must recall nothing.
  const noisy = await port.recall({
    query: 'deepseek-v4.1-flash 也就是调这个模型就是走1214模型吗',
    workspacePath,
    scope: 'workspace'
  });
  assert.deepEqual(noisy.items, []);

  // Genuine PPT request still recalls the PPT memory.
  const genuine = await port.recall({
    query: '帮我更新介绍项目的ppt脚本',
    workspacePath,
    scope: 'workspace'
  });
  assert.ok(genuine.items.some((item) => item.key === 'project:files:ppt'));
});

test('taskRunner does not unlock deferred heavy tools from historyContext memories or assistant URLs', async (t) => {
  const registry = createToolRegistry({ allowSideEffects: true });
  for (let i = 0; i < 10; i += 1) {
    registry.register({
      name: `workspace.stub${i}`,
      description: 'Stub tool',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      handler: () => ({ ok: true })
    });
  }
  for (const heavy of ['presentation.build', 'presentation.patch', 'drama.build', 'browser.open']) {
    registry.register({
      name: heavy,
      description: `Heavy ${heavy}`,
      readOnly: false,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      handler: () => ({ ok: true })
    });
  }

  const seenTools = [];
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'openai-chat',
    model: 'deepseek-v4.1-flash',
    async *stream({ tools }) {
      seenTools.push(tools.map((tool) => tool.name));
      yield { type: 'text-delta', text: '是的，调用该 id 会走 1214。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }), 'deferred-isolation-fixture'));
  await root.plugin(taskRunnerPlugin);

  await root.taskRunner.run({
    prompt: 'deepseek-v4.1-flash 也就是调这个模型就是走1214模型吗',
    originalGoal: 'deepseek-v4.1-flash 也就是调这个模型就是走1214模型吗',
    historyContext: 'Prior assistant reply mentioned https://opencode.ai/inference/go/v1/models and recalled ppt/视频/Uninstall.exe.',
    priorUserPrompts: ['opencode go订阅套餐里有deepseek v4.1 flash 1214了吗'],
    workspace: { granted: false, deferred: true, entries: [], sections: [] },
    maxToolRounds: 2
  });

  assert.equal(seenTools.length, 1);
  assert.equal(seenTools[0].includes('presentation.build'), false);
  assert.equal(seenTools[0].includes('drama.build'), false);
  assert.equal(seenTools[0].includes('browser.open'), false);
  assert.equal(seenTools[0].includes('tool.load_group'), true);

  // Monotonic preservation: if prior turn already activated presentation, keep it active.
  const monotonic = selectDeferredToolGroups({
    allTools: registry.list().map((tool) => ({ name: tool.name, parameters: tool.inputSchema })),
    prompt: '把第3页标题改短一点',
    priorActiveToolNames: ['presentation.build'],
    compact: true
  });
  assert.equal(monotonic.activeTools.some((tool) => tool.name === 'presentation.build'), true);
  assert.equal(monotonic.activeTools.some((tool) => tool.name === 'drama.build'), false);
});

test('presentation.build and presentation.patch expose slim promptSchema while keeping strict inputSchema validation', async () => {
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    leaseProvider: { canLease: () => true },
    monitor: {}
  });
  const buildDef = registry.list().find((t) => t.name === 'presentation.build');
  const patchDef = registry.list().find((t) => t.name === 'presentation.patch');
  assert.ok(buildDef?.promptSchema, 'presentation.build must define promptSchema');
  assert.ok(patchDef?.promptSchema, 'presentation.patch must define promptSchema');

  const fullBytes = JSON.stringify(buildDef.inputSchema).length + JSON.stringify(patchDef.inputSchema).length;
  const slimBytes = JSON.stringify(buildDef.promptSchema).length + JSON.stringify(patchDef.promptSchema).length;
  assert.ok(fullBytes > 100_000, `expected full schema > 100KB, got ${fullBytes}`);
  assert.ok(slimBytes < 8_000, `expected slim promptSchema < 8KB, got ${slimBytes}`);

  // Strict runtime validation against inputSchema still rejects malformed calls.
  await assert.rejects(
    () => registry.invoke('presentation.build', { path: 'a.pptx', deck: { title: 'x', slides: [{ title: 's', bogusField: 1 }] } }),
    /TOOL_INVALID_INPUT|additional/i
  );

  // promptCharBuckets accurately measures deeply nested schemas past depth 8.
  let deep = { leaf: 'x'.repeat(500) };
  for (let i = 0; i < 12; i += 1) deep = { nested: deep };
  const buckets = promptCharBuckets({ tools: [{ name: 'deep.tool', parameters: deep }] });
  assert.ok(buckets.toolsChars > 600, `expected serialized toolsChars > 600, got ${buckets.toolsChars}`);
});

test('resolveRoundReasoningEffort keeps compact-model baseline uniform across rounds to preserve KV cache', () => {
  const env = {};
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 1, env }), 'low');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, env }), 'low');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 3, lastRoundTestsPassed: true, env }), 'low');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 4, finishing: true, env }), 'low');

  // Escalations still bump to high when needed.
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, failedRetestStreak: 1, env }), 'high');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, consecutivePatchMismatchRounds: 2, env }), 'high');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 1, deepThinkingTask: true, env }), 'high');

  // Explicit env overrides remain respected.
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 1, env: { DDA_COMPACT_REASONING_EFFORT: 'off' } }), 'off');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, env: { DDA_COMPACT_REASONING_EFFORT: 'off' } }), 'off');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, env: { DDA_DYNAMIC_THINKING: 'off' } }), undefined);
});

test('cross-turn prefix state persists redacted messages and preserves identical KV prefix on Turn 2', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-prefix-cache-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storagePath = join(dir, 'hmcodex.db');

  const registry = createToolRegistry({ allowSideEffects: true });
  for (let i = 0; i < 10; i += 1) {
    registry.register({
      name: `workspace.t${i}`,
      description: 'Stub tool',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      handler: () => ({ ok: true })
    });
  }

  const capturedRequests = [];
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'openai-chat',
    model: 'deepseek-v4.1-flash',
    async *stream(req) {
      capturedRequests.push({
        system: req.system,
        toolsDigest: cacheDigest(stableToolDefinitions(req.tools ?? [])),
        messages: structuredClone(req.messages),
        reasoningEffort: req.reasoningEffort
      });
      yield { type: 'text-delta', text: capturedRequests.length === 1 ? '第一轮结论：已切换为 1214。' : '第二轮结论：是的，调该 id 就是走 1214。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }), 'cross-turn-prefix-fixture'));
  await root.plugin(taskRunnerPlugin);

  const turn1 = await root.taskRunner.run({
    prompt: 'opencode go 里有 1214 吗',
    originalGoal: 'opencode go 里有 1214 吗',
    workspace: { granted: false, deferred: true, entries: [], sections: [] },
    maxToolRounds: 2
  });

  const savedDigest = await saveRunPrefixState(storagePath, 'run-turn-1', {
    model: 'deepseek-v4.1-flash',
    executionProfileId: 'full-executor',
    filesystemAccess: 'WORKSPACE',
    workspaceDeferred: true,
    workspaceRoot: '',
    snapshotDigest: '',
    systemDigest: turn1.systemDigest,
    activeToolNames: turn1.activeToolNames,
    messages: turn1.messages
  });
  assert.ok(savedDigest);

  const restored = await readRunPrefixState(storagePath, 'run-turn-1');
  assert.ok(restored);
  assert.equal(restored.messages.length, turn1.messages.length);

  await root.taskRunner.run({
    prompt: '那调这个 id 就是走 1214 吗',
    originalGoal: '那调这个 id 就是走 1214 吗',
    priorMessages: restored.messages,
    priorActiveToolNames: restored.activeToolNames,
    priorUserPrompts: ['opencode go 里有 1214 吗'],
    workspace: { granted: false, deferred: true, entries: [], sections: [] },
    maxToolRounds: 2
  });

  assert.equal(capturedRequests.length, 2);
  // Exact KV prefix match: system, tools, reasoningEffort, and all Turn 1 messages!
  assert.equal(capturedRequests[1].system, capturedRequests[0].system);
  assert.equal(capturedRequests[1].toolsDigest, capturedRequests[0].toolsDigest);
  assert.equal(capturedRequests[1].reasoningEffort, capturedRequests[0].reasoningEffort);
  assert.deepEqual(
    capturedRequests[1].messages.slice(0, capturedRequests[0].messages.length),
    capturedRequests[0].messages
  );

  // Integrity check: tampered prefix file is rejected, and deleteRunResponse cleans it up.
  const prefixFile = join(`${storagePath}.turn-prefixes`, `${(await import('node:crypto')).createHash('sha256').update('run-turn-1').digest('hex')}.json`);
  const parsed = JSON.parse(await readFile(prefixFile, 'utf8'));
  parsed.state.model = 'tampered';
  await writeFile(prefixFile, JSON.stringify(parsed), 'utf8');
  assert.equal(await readRunPrefixState(storagePath, 'run-turn-1'), undefined);
  await deleteRunResponse(storagePath, 'run-turn-1');
});
