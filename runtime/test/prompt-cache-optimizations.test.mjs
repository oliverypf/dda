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
import { providerTokenUsage, normalizeTokenUsage, promptCharBuckets } from '../src/model-usage.mjs';
import { cacheDigest, stableToolDefinitions } from '../src/prompt-cache.mjs';
import { createOpenAICompatiblePlugin } from '../src/plugins/model-openai.mjs';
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

test('deferred workspace opened mid-run locks Turn 1 system, puts new domain guidance in trailing user delta, and tiers newly unlocked tools', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-defer-ws-cache-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storagePath = join(dir, 'hmcodex.db');

  const registry = createToolRegistry({ allowSideEffects: true });
  for (let i = 0; i < 10; i += 1) {
    registry.register({
      name: `workspace.stub${i}`,
      description: `Stub tool ${i}`,
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      handler: () => ({ ok: true })
    });
  }
  registry.register({
    name: 'browser.open',
    description: 'Open browser URL',
    readOnly: false,
    inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
    handler: () => ({ ok: true })
  });
  registry.register({
    name: 'drama.build',
    description: 'Build drama script',
    readOnly: false,
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    handler: () => ({ ok: true })
  });

  const captured = [];
  const workspaceObj = { granted: false, deferred: true, entries: [], sections: [] };
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'openai-chat',
    model: 'deepseek-v4.1-flash',
    async *stream(req) {
      captured.push({
        system: req.system,
        tools: structuredClone(req.tools ?? []),
        messages: structuredClone(req.messages)
      });
      if (captured.length === 1) {
        workspaceObj.granted = true;
        workspaceObj.deferred = false;
        workspaceObj.entries = [{ path: 'README.md', kind: 'FILE' }];
        yield { type: 'tool-call', id: 'c1', name: 'workspace.stub0', arguments: '{}' };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'text-delta', text: captured.length === 2 ? 'Turn 1 complete.' : 'Turn 2 complete.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }), 'defer-ws-prefix-fixture'));
  await root.plugin(taskRunnerPlugin);

  const turn1 = await root.taskRunner.run({
    prompt: '先了解一下当前问题',
    originalGoal: '先了解一下当前问题',
    workspace: workspaceObj,
    maxToolRounds: 4
  });
  assert.equal(turn1.initialWorkspaceDeferred, true);
  assert.equal(workspaceObj.deferred, false);
  assert.ok(typeof turn1.system === 'string' && turn1.system.length > 0);

  const savedDigest = await saveRunPrefixState(storagePath, 'run-defer-1', {
    model: 'deepseek-v4.1-flash',
    executionProfileId: 'full-executor',
    filesystemAccess: 'WORKSPACE',
    workspaceDeferred: turn1.initialWorkspaceDeferred,
    workspaceRoot: '',
    snapshotDigest: '',
    system: turn1.system,
    systemDigest: turn1.systemDigest,
    activeToolNames: turn1.activeToolNames,
    messages: turn1.messages
  });
  assert.ok(savedDigest);
  const restored = await readRunPrefixState(storagePath, 'run-defer-1');
  assert.equal(restored.workspaceDeferred, true);
  assert.equal(restored.system, turn1.system);

  const turn1FinalRequest = captured[1];
  await root.taskRunner.run({
    prompt: '请打开浏览器验证网页并跑全量测试',
    originalGoal: '请打开浏览器验证网页并跑全量测试',
    priorMessages: restored.messages,
    priorSystem: restored.system,
    priorActiveToolNames: restored.activeToolNames,
    workspace: { granted: true, deferred: false, entries: [{ path: 'README.md', kind: 'FILE' }], sections: [] },
    maxToolRounds: 2
  });

  const turn2Request = captured[2];
  assert.equal(turn2Request.system, turn1FinalRequest.system);
  assert.deepEqual(
    turn2Request.messages.slice(0, turn1FinalRequest.messages.length),
    turn1FinalRequest.messages
  );
  const trailingUserText = turn2Request.messages.at(-1).content.map((p) => p.text ?? '').join('\n');
  assert.match(trailingUserText, /Additional task guidance:/);

  const turn1ToolNames = stableToolDefinitions(turn1FinalRequest.tools).map((tool) => tool.name);
  const turn2StableTools = stableToolDefinitions(turn2Request.tools);
  const turn2ToolNames = turn2StableTools.map((tool) => tool.name);
  assert.ok(turn2ToolNames.includes('browser.open'));
  assert.equal(turn1ToolNames.includes('browser.open'), false);
  assert.deepEqual(turn2ToolNames.slice(0, turn1ToolNames.length), turn1ToolNames);
  assert.ok(turn2StableTools.every((tool) => !Object.hasOwn(tool, '_cacheTier')));
});

test('model-openai preserves reasoning_content, applies Claude cache_control, keeps session id stable across tool growth, and falls back on HTTP 400', async (t) => {
  const previousFetch = globalThis.fetch;
  const previousKey = process.env.DDA_TEST_CACHE_OPT_KEY;
  const previousCache = process.env.DDA_PROMPT_CACHE;
  process.env.DDA_TEST_CACHE_OPT_KEY = 'test-key';
  delete process.env.DDA_PROMPT_CACHE;
  t.after(() => {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.DDA_TEST_CACHE_OPT_KEY;
    else process.env.DDA_TEST_CACHE_OPT_KEY = previousKey;
    if (previousCache === undefined) delete process.env.DDA_PROMPT_CACHE;
    else process.env.DDA_PROMPT_CACHE = previousCache;
  });

  const drain = async (provider, req) => {
    for await (const _chunk of provider.stream(req)) { /* consume */ }
  };

  // 1. reasoning_content preserved + tool-invariant session header + HTTP 400 strip/remember fallback
  const rcRequests = [];
  let rcMode = 'ok';
  globalThis.fetch = async (_url, init) => {
    rcRequests.push({ headers: init.headers, body: JSON.parse(init.body) });
    if (rcMode === 'reject' && rcRequests.length === 3) {
      return new Response(JSON.stringify({ error: { message: 'Unknown field: reasoning_content' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const rcRoot = new Context();
  t.after(() => rcRoot.fiber.dispose());
  await rcRoot.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: 'https://compat-rc.example.test/v1/chat/completions',
    model: 'deepseek-v4.1-flash',
    apiKeyEnv: 'DDA_TEST_CACHE_OPT_KEY',
    sessionHeader: 'x-opencode-session'
  }));
  const baseTools = [{ name: 'a_tool', description: 'a', inputSchema: { type: 'object', properties: {} } }];
  const expandedTools = [...baseTools, { name: 'b_tool', description: 'b', inputSchema: { type: 'object', properties: {} } }];
  const reasoningMessages = [
    { role: 'user', content: [{ type: 'text', text: 'check repo' }] },
    { role: 'assistant', content: [
      { type: 'reasoning', text: 'need to read file first' },
      { type: 'tool-call', id: 'c1', name: 'a_tool', arguments: '{}' }
    ] },
    { role: 'tool', content: [{ type: 'tool-result', callId: 'c1', content: [{ type: 'text', text: 'ok' }] }] }
  ];
  await drain(rcRoot.modelProvider, { system: 'sys', messages: reasoningMessages, tools: baseTools, cacheScope: 'ws-1', cacheRole: 'executor' });
  await drain(rcRoot.modelProvider, { system: 'sys', messages: reasoningMessages, tools: expandedTools, cacheScope: 'ws-1', cacheRole: 'executor' });
  assert.equal(rcRequests[0].headers['x-opencode-session'], rcRequests[1].headers['x-opencode-session']);
  const assistantWire = rcRequests[0].body.messages.find((m) => m.role === 'assistant');
  assert.equal(assistantWire.reasoning_content, 'need to read file first');

  rcMode = 'reject';
  await drain(rcRoot.modelProvider, { system: 'sys', messages: reasoningMessages, tools: baseTools, cacheScope: 'ws-1', cacheRole: 'executor' });
  assert.equal(rcRequests.length, 4);
  assert.equal(Object.hasOwn(rcRequests[3].body.messages.find((m) => m.role === 'assistant'), 'reasoning_content'), false);
  // Subsequent call remembers the rejection and omits reasoning_content upfront.
  await drain(rcRoot.modelProvider, { system: 'sys', messages: reasoningMessages, tools: baseTools, cacheScope: 'ws-1', cacheRole: 'executor' });
  assert.equal(rcRequests.length, 5);
  assert.equal(Object.hasOwn(rcRequests[4].body.messages.find((m) => m.role === 'assistant'), 'reasoning_content'), false);

  // 2. Claude cache_control breakpoints (<= 3, never on tool role) + HTTP 400 fallback
  const claudeRequests = [];
  globalThis.fetch = async (_url, init) => {
    claudeRequests.push(JSON.parse(init.body));
    if (claudeRequests.length === 1) {
      return new Response(JSON.stringify({ error: { message: 'cache_control is not supported' } }), {
        status: 400,
        headers: { 'content-type': 'application/json' }
      });
    }
    return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const claudeRoot = new Context();
  t.after(() => claudeRoot.fiber.dispose());
  await claudeRoot.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: 'https://openrouter.example.test/api/v1/chat/completions',
    model: 'anthropic/claude-sonnet-4.5',
    apiKeyEnv: 'DDA_TEST_CACHE_OPT_KEY'
  }));
  const claudeMsgs = [
    { role: 'user', content: [{ type: 'text', text: 'first anchor' }] },
    { role: 'assistant', content: [{ type: 'tool-call', id: 't1', name: 'a_tool', arguments: '{}' }] },
    { role: 'tool', content: [{ type: 'tool-result', callId: 't1', content: [{ type: 'text', text: 'tool output' }] }] },
    { role: 'assistant', content: [{ type: 'text', text: 'rolling checkpoint' }] },
    { role: 'user', content: [{ type: 'text', text: 'latest question' }] }
  ];
  await drain(claudeRoot.modelProvider, { system: 'claude system', messages: claudeMsgs, tools: baseTools, cacheScope: 'ws-c', cacheRole: 'executor' });
  assert.equal(claudeRequests.length, 2);
  const countBreakpoints = (msgs) => msgs.reduce((total, m) => (
    total + (Array.isArray(m.content) ? m.content.filter((p) => p?.cache_control?.type === 'ephemeral').length : 0)
  ), 0);
  assert.equal(countBreakpoints(claudeRequests[0].messages), 3);
  assert.equal(claudeRequests[0].messages[0].content[0].cache_control?.type, 'ephemeral');
  assert.equal(claudeRequests[0].messages[1].content[0].cache_control?.type, 'ephemeral');
  assert.equal(claudeRequests[0].messages.find((m) => m.role === 'tool')?.content?.[0]?.cache_control, undefined);
  // Retried request strips cache_control cleanly.
  assert.equal(countBreakpoints(claudeRequests[1].messages), 0);
});

test('intra-run invariants: static tool.load_group + alreadyLoaded, append-only RepairRetest, dormant maskStale, and throttled taskContextMessage', async (t) => {
  // Part A: static tool.load_group schema + alreadyLoaded + tiered tool tail + dormant maskStale + throttled taskContextMessage
  const registry = createToolRegistry({ allowSideEffects: true });
  let reads = 0;
  for (let i = 0; i < 10; i += 1) {
    registry.register({
      name: `workspace.read_${i}`,
      description: `Read stub ${i}`,
      readOnly: true,
      inputSchema: { type: 'object', properties: { p: { type: 'string' } }, required: [], additionalProperties: false },
      handler: () => {
        reads += 1;
        return { ok: true, content: `R${reads}:${'x'.repeat(4500)}` };
      }
    });
  }
  registry.register({
    name: 'browser.open',
    description: 'Open browser',
    readOnly: false,
    inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
    handler: () => ({ ok: true })
  });

  const roundSnapshots = [];
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'openai-chat',
    model: 'deepseek-v4.1-flash',
    async *stream(req) {
      roundSnapshots.push({
        tools: structuredClone(req.tools ?? []),
        messages: structuredClone(req.messages)
      });
      const step = roundSnapshots.length;
      if (step === 1) {
        yield { type: 'tool-call', id: 'lg1', name: 'tool.load_group', arguments: JSON.stringify({ group: 'browser' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (step === 2) {
        yield { type: 'tool-call', id: 'lg2', name: 'tool.load_group', arguments: JSON.stringify({ group: 'browser' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (step <= 5) {
        yield { type: 'tool-call', id: `rd-${step}`, name: 'workspace.read_0', arguments: JSON.stringify({ p: `f${step}.txt` }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: 'Done.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'intra-run-invariants-fixture'));
  await root.plugin(taskRunnerPlugin);

  await root.taskRunner.run({
    prompt: 'inspect files sequentially',
    originalGoal: 'inspect files sequentially',
    workspace: { granted: true, deferred: false, entries: [{ path: 'f1.txt', kind: 'FILE' }], sections: [] },
    maxToolRounds: 8
  });

  const loadGroupSchemaBefore = roundSnapshots[0].tools.find((tool) => tool.name === 'tool.load_group');
  const loadGroupSchemaAfter = roundSnapshots[1].tools.find((tool) => tool.name === 'tool.load_group');
  assert.deepEqual(loadGroupSchemaAfter, loadGroupSchemaBefore);

  const beforeNames = stableToolDefinitions(roundSnapshots[0].tools).map((tool) => tool.name);
  const afterNames = stableToolDefinitions(roundSnapshots[1].tools).map((tool) => tool.name);
  assert.equal(beforeNames.includes('browser.open'), false);
  assert.equal(afterNames.includes('browser.open'), true);
  assert.deepEqual(afterNames.slice(0, beforeNames.length), beforeNames);

  const secondLoadMsg = roundSnapshots[2].messages.find((m) => m.source?.kind === 'tool' && m.content?.[0]?.toolCallId === 'lg2');
  const secondLoadPayload = JSON.parse(secondLoadMsg.content[0].content[0].text);
  assert.equal(secondLoadPayload.ok, true);
  assert.equal(secondLoadPayload.alreadyLoaded, true);

  // maskStale stays dormant well below high watermark across multiple >3KB reads.
  const round6FirstRead = roundSnapshots[5].messages.find((m) => m.source?.kind === 'tool' && m.content?.[0]?.toolCallId === 'rd-3');
  const round6FirstReadText = round6FirstRead.content[0].content[0].text;
  assert.ok(round6FirstReadText.length >= 4500, `expected untruncated tool output >= 4500 chars, got ${round6FirstReadText.length}`);

  // taskContextMessage does not inject repeated HOST_TASK_CONTEXT reminders on ordinary rounds 2 & 3.
  const countFactsMsgs = (msgs) => msgs.filter((m) => m.role === 'user' && Array.isArray(m.content) && m.content.some((p) => String(p?.text ?? '').includes('HOST_TASK_CONTEXT:'))).length;
  assert.equal(countFactsMsgs(roundSnapshots[2].messages), countFactsMsgs(roundSnapshots[1].messages));

  // Part B: append-only RepairRetest never splices earlier HOST_REPAIR_RETEST out of the middle.
  let impl = 'return 1;';
  const repairRegistry = createToolRegistry({ allowSideEffects: true });
  repairRegistry.register({
    name: 'file.patch',
    description: 'Patch impl',
    readOnly: false,
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, oldText: { type: 'string' }, newText: { type: 'string' } }, required: ['path', 'oldText', 'newText'] },
    handler: ({ oldText, newText }) => { impl = newText; return { ok: true, action: 'patch_file', path: 'src/n.mjs', diff: `-${oldText}\n+${newText}\n` }; }
  });
  repairRegistry.register({
    name: 'shell.execute',
    description: 'Run test',
    readOnly: false,
    inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    handler: () => ({
      ok: impl === 'return 2;', cwd: '.', exitCode: impl === 'return 2;' ? 0 : 1, stderr: '',
      stdout: impl === 'return 2;' ? 'ok 1\n1..1\n# pass 1\n# fail 0' : "TAP version 13\nnot ok 1\n  ---\n  error: 'expected 2'\n  code: ERR_ASSERTION\n  expected: 2\n  actual: 1\n  ...\n1..1\n# pass 0\n# fail 1"
    })
  });
  const repairSnapshots = [];
  const repairRoot = new Context();
  t.after(() => repairRoot.fiber.dispose());
  await repairRoot.plugin(toolRegistryPlugin(repairRegistry));
  await repairRoot.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture',
    async *stream(req) {
      repairSnapshots.push(structuredClone(req.messages));
      const step = repairSnapshots.length;
      if (step === 1) {
        yield { type: 'tool-call', id: 'e1', name: 'file.patch', arguments: JSON.stringify({ path: 'src/n.mjs', oldText: 'return 1;', newText: 'return 1; // try1' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (step === 2) {
        yield { type: 'tool-call', id: 't1', name: 'shell.execute', arguments: JSON.stringify({ command: 'node --test test/n.test.mjs' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (step === 3) {
        yield { type: 'tool-call', id: 'e2', name: 'file.patch', arguments: JSON.stringify({ path: 'src/n.mjs', oldText: 'return 1; // try1', newText: 'return 1; // try2' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (step === 4) {
        yield { type: 'tool-call', id: 't2', name: 'shell.execute', arguments: JSON.stringify({ command: 'node --test test/n.test.mjs' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: 'Stopped after observing both failures.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'repair-append-only-fixture'));
  await repairRoot.plugin(taskRunnerPlugin);
  const repairDir = await mkdtemp(join(tmpdir(), 'dda-repair-append-'));
  t.after(() => rm(repairDir, { recursive: true, force: true }));
  await repairRoot.taskRunner.run({
    prompt: 'Fix src/n.mjs and run tests',
    originalGoal: 'Fix src/n.mjs and run tests',
    workspace: { granted: true, deferred: false, root: repairDir, entries: [{ path: 'src/n.mjs', kind: 'FILE' }], sections: [] },
    requiresWorkspaceMutation: true,
    taskClass: 'test',
    maxToolRounds: 8
  });
  const firstRepairIdx = repairSnapshots[2].findIndex((m) => m.role === 'user' && String(m.content?.[0]?.text ?? '').includes('HOST_REPAIR_RETEST:'));
  assert.ok(firstRepairIdx >= 0, 'expected first HOST_REPAIR_RETEST message on round 3');
  assert.deepEqual(repairSnapshots[3][firstRepairIdx], repairSnapshots[2][firstRepairIdx]);
  assert.deepEqual(repairSnapshots[4][firstRepairIdx], repairSnapshots[2][firstRepairIdx]);
});

test('saveRunPrefixState persists >48 messages and compacts >320 messages; providerTokenUsage handles Anthropic and OpenRouter cache fields', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-prefix-cap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storagePath = join(dir, 'hmcodex.db');

  const makeTranscript = (pairs) => {
    const msgs = [];
    for (let i = 0; i < pairs; i += 1) {
      msgs.push({ role: 'user', content: [{ type: 'text', text: `question ${i}: ${'a'.repeat(120)}` }] });
      msgs.push({ role: 'assistant', content: [{ type: 'text', text: `answer ${i}: ${'b'.repeat(120)}` }] });
    }
    return msgs;
  };

  const seventy = makeTranscript(35);
  assert.equal(seventy.length, 70);
  const digest70 = await saveRunPrefixState(storagePath, 'run-70', {
    model: 'deepseek-v4.1-flash',
    executionProfileId: 'full-executor',
    filesystemAccess: 'WORKSPACE',
    workspaceDeferred: false,
    workspaceRoot: '',
    snapshotDigest: '',
    system: 'sys',
    systemDigest: cacheDigest('sys'),
    activeToolNames: [],
    messages: seventy
  });
  assert.ok(digest70);
  const restored70 = await readRunPrefixState(storagePath, 'run-70');
  assert.ok(restored70);
  assert.equal(restored70.messages.length, 70);
  assert.equal(restored70.system, 'sys');

  const over320 = makeTranscript(170);
  assert.equal(over320.length, 340);
  const digest340 = await saveRunPrefixState(storagePath, 'run-340', {
    model: 'deepseek-v4.1-flash',
    executionProfileId: 'full-executor',
    filesystemAccess: 'WORKSPACE',
    workspaceDeferred: false,
    workspaceRoot: '',
    snapshotDigest: '',
    system: 'sys',
    systemDigest: cacheDigest('sys'),
    activeToolNames: [],
    messages: over320
  });
  assert.ok(digest340, 'expected >320 message transcript to compact and persist instead of dropping');
  const restored340 = await readRunPrefixState(storagePath, 'run-340');
  assert.ok(restored340);
  assert.ok(restored340.messages.length > 0 && restored340.messages.length <= 320);
  assert.equal(restored340.messages.at(-1).role, 'assistant');

  const anthropicRaw = providerTokenUsage({
    input_tokens: 200,
    cache_read_input_tokens: 1800,
    cache_creation_input_tokens: 100,
    completion_tokens: 50
  }, 'chat-completions');
  assert.deepEqual(anthropicRaw, { inputTokens: 300, outputTokens: 50, cacheReadTokens: 1800 });
  const anthropicNorm = normalizeTokenUsage(anthropicRaw);
  assert.equal(anthropicNorm.inputTokens, 2100);
  assert.equal(anthropicNorm.cachedInputTokens, 1800);

  const openRouterRaw = providerTokenUsage({
    prompt_tokens: 1000,
    completion_tokens: 40,
    prompt_tokens_details: { cache_read_tokens: 750 }
  }, 'chat-completions');
  assert.deepEqual(openRouterRaw, { inputTokens: 250, outputTokens: 40, cacheReadTokens: 750 });
  const openRouterNorm = normalizeTokenUsage(openRouterRaw);
  assert.equal(openRouterNorm.inputTokens, 1000);
  assert.equal(openRouterNorm.cachedInputTokens, 750);
});
