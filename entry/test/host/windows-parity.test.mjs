import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadArkTS } from './sdk-host.mjs';

test('@dda/workbench-shared domain rules work identically through ArkTS host loader', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  assert.equal(shared.defaultProtocolForProvider('deepseek'), 'deepseek-harness');
  assert.equal(shared.defaultProtocolForProvider('openai'), 'responses');
  assert.equal(shared.defaultProtocolForProvider('compatible'), 'chat-completions');
  assert.equal(shared.deriveProviderKey('openai-chat', 'https://api.example.com/v1/chat/completions'), 'openai-chat@api.example.com');

  const resolvedDeepSeek = shared.resolveContextLimitTokens({ modelId: 'deepseek-v4-preview' });
  assert.equal(resolvedDeepSeek.tokens, 1048576);
  assert.equal(resolvedDeepSeek.source, 'builtin');

  const resolvedOverride = shared.resolveContextLimitTokens({
    modelId: 'my-model',
    limits: { 'my-model': 65536 }
  });
  assert.equal(resolvedOverride.tokens, 65536);
  assert.equal(resolvedOverride.source, 'configured');

  const parsedNet = shared.parseNetworkTargetsText('[{"host":"API.Example.com","port":8443,"scheme":"https","methods":["GET"]}]');
  assert.equal(parsedNet.error, '');
  assert.deepEqual(parsedNet.targets, [{ host: 'api.example.com', port: 8443, scheme: 'https', methods: ['GET'] }]);
  assert.equal(shared.networkAccessSummary('', [], '').open, true);
  assert.equal(shared.networkAccessSummary('[]', [], '').open, false);

  const safeOpts = shared.sanitizeClarificationOptions([
    '提交全部源码变更，排除 .env 和 Cookies',
    '提交工作区全部内容，含 Cookies 拷贝',
    '先不提交'
  ], '要提交哪些文件？');
  assert.deepEqual(safeOpts.map(o => o.label), [
    '提交全部源码变更，排除 .env 和 Cookies',
    '先不提交'
  ]);

  const thinkParsed = shared.splitInlineThinking('<think>先分析代码</think>\n最终答案');
  assert.equal(thinkParsed.thinking, '先分析代码');
  assert.equal(thinkParsed.visible, '最终答案');
  assert.equal(thinkParsed.inThinking, false);

  const blocks = shared.parseMarkdownBlocks('# 标题\n\n##### 五级标题\n\n> [!WARNING]\n> 注意风险\n\n- 条目一\n\n```ts\nconst x = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |');
  assert.deepEqual(blocks.map(b => b.kind), ['heading', 'heading', 'quote', 'list', 'code', 'table']);
  assert.equal(blocks[1].level, 5);
  assert.equal(blocks[2].text, '【注意】\n注意风险');
  assert.equal(shared.computeCacheHitRate(1000, 750), '75%');
  assert.equal(shared.formatTokenCount(128000), '128k');
});

test('LocalRoleOrchestrator falls back to configured Google/OpenCode Go channel when primary Jev fails', async () => {
  const { LocalRoleOrchestrator } = loadArkTS('services/LocalRoleOrchestrator');
  let fallbackHits = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/primary') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end('{"error":"unavailable"}');
      return;
    }
    if (req.url === '/fallback') {
      fallbackHits++;
      assert.equal(req.headers.authorization, 'Bearer fb-secret');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ answers: { candidate: 'full-roles' } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const orchestrator = new LocalRoleOrchestrator({
      endpoint: `http://127.0.0.1:${port}/primary`,
      model: 'jev-latest',
      apiKey: 'primary-secret',
      timeoutMs: 1200,
      fallbackEnabled: true,
      fallbackEndpoint: `http://127.0.0.1:${port}/fallback`,
      fallbackModel: 'gemini-decision-1',
      fallbackApiKey: 'fb-secret'
    });
    const role = await orchestrator.selectRoles('task-1', '重构并校验所有模块');
    assert.equal(role, 'full-roles');
    assert.equal(fallbackHits, 1);
    assert.equal(orchestrator.lastDecision.usedFallback, true);
    assert.equal(orchestrator.lastDecision.chosenId, 'full-roles');
  } finally {
    server.close();
  }
});

test('LocalModelTransport supports FULL_ACCESS, rename_file, sessionHeader, ThinkingDelta, and unsafe clarification filtering', async () => {
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');
  const { SessionEventKind } = loadArkTS('models/CodexTypes');
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-parity-'));
  let round = 0;
  let seenSessionHeader = '';
  const server = http.createServer((req, res) => {
    seenSessionHeader = req.headers['x-opencode-session'] || '';
    round++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (round === 1) {
      res.write('data: ' + JSON.stringify({
        choices: [{
          index: 0,
          delta: {
            reasoning_content: '准备重命名文件',
            tool_calls: [{
              index: 0,
              id: 'call_rename',
              function: { name: 'rename_file', arguments: JSON.stringify({ path: '/old.txt', newPath: '/renamed.txt' }) }
            }]
          }
        }]
      }) + '\n\n');
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.write('data: ' + JSON.stringify({
      choices: [{ index: 0, delta: { content: '已完成重命名。' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 200, completion_tokens: 40, prompt_tokens_details: { cached_tokens: 100 } }
    }) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const workspace = new LocalWorkspace({ filesDir });
    await workspace.initialize();
    await workspace.createFile('/old.txt', 'hello harmony');
    const transport = new LocalModelTransport(workspace);
    const events = [];
    await transport.connect(ev => events.push(ev));
    const threadId = await transport.startThread();
    transport.configure({
      baseUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
      model: 'deepseek-reasoner',
      apiKey: 'sk-test',
      sessionHeader: 'x-opencode-session',
      accessMode: 'FULL_ACCESS',
      contextLimitTokens: 128000
    });
    transport.prepareTurn([], '', []);
    await transport.sendTurn(threadId, '把 /old.txt 重命名为 /renamed.txt');
    assert.equal(seenSessionHeader, threadId);
    assert.equal(await workspace.read('/renamed.txt'), 'hello harmony');
    assert.equal(events.some(e => e.kind === SessionEventKind.ThinkingDelta && e.text.includes('准备重命名')), true);
    assert.equal(events.some(e => e.kind === SessionEventKind.ApprovalRequired), false);
  } finally {
    server.close();
    await rm(filesDir, { recursive: true, force: true });
  }
});

test('WorkbenchStore persists all Windows-aligned settings and isolates fallback Jev keys', async () => {
  const { WorkbenchStore } = loadArkTS('services/WorkbenchStore');
  const { calculateWorkbenchStorage, cleanupOrphanImages } = loadArkTS('services/LocalStorageMaintenance');
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-store-'));
  try {
    const store = new WorkbenchStore({ filesDir });
    await store.saveKey('https://api.example.com/v1', 'main-key', false);
    await store.saveKey('https://api.example.com/v1', 'jev-key', true);
    await store.saveFallbackJevKey('https://api.example.com/v1', 'fb-jev-key');
    assert.equal(await store.loadKey('https://api.example.com/v1', false), 'main-key');
    assert.equal(await store.loadKey('https://api.example.com/v1', true), 'jev-key');
    assert.equal(await store.loadFallbackJevKey('https://api.example.com/v1'), 'fb-jev-key');

    await store.save({
      current: { threadId: 't1', title: '测试', messages: [], draft: '', projectId: '__projectless__', composerModel: 'gpt-4.1' },
      tasks: [],
      projects: [
        { id: 'default', name: '本机工作区' },
        { id: 'p-100', name: '示例目录项目', sourcePath: '/storage/Users/currentUser/Documents/demo-repo', sourceUri: 'file://docs/storage/Users/currentUser/Documents/demo-repo' }
      ],
      instructions: '始终用中文回复',
      memories: [],
      baseUrl: 'https://api.example.com/v1/chat/completions',
      model: 'gpt-4o',
      provider: 'openai-chat',
      protocol: 'chat-completions',
      sessionHeader: 'x-opencode-session',
      modelContextLimits: { 'gpt-4o': 128000 },
      providerCatalogs: { 'openai-chat@api.example.com': ['gpt-4o', 'gpt-4.1'] },
      jevEnabled: true,
      jevTimeoutMs: 1500,
      jevFallbackEnabled: true,
      jevFallbackEndpoint: 'https://opencode.ai/zen/go/v1/systemone',
      jevFallbackModel: 'gemini-decision-1',
      accessMode: 'REQUIRE_APPROVAL',
      networkTargetsText: '[{"host":"api.example.com"}]',
      archivedProjects: [{ id: 'p-1', name: '旧项目', archivedAtMs: 1700000000000 }],
      archivedTasks: [],
      taskBudget: { maxTokens: 200000, maxToolRounds: 16 }
    });
    const reloaded = await store.load();
    assert.equal(reloaded.provider, 'openai-chat');
    assert.equal(reloaded.sessionHeader, 'x-opencode-session');
    assert.equal(reloaded.jevTimeoutMs, 1500);
    assert.equal(reloaded.jevFallbackModel, 'gemini-decision-1');
    assert.equal(reloaded.current.projectId, '__projectless__');
    assert.equal(reloaded.current.composerModel, 'gpt-4.1');
    assert.equal(reloaded.projects.length, 2);
    assert.equal(reloaded.projects[1].sourcePath, '/storage/Users/currentUser/Documents/demo-repo');
    assert.equal(reloaded.projects[1].sourceUri, 'file://docs/storage/Users/currentUser/Documents/demo-repo');
    assert.equal(reloaded.archivedProjects.length, 1);

    await mkdir(join(filesDir, 'chat-images'));
    await writeFile(join(filesDir, 'chat-images', 'keep.png'), '12345');
    await writeFile(join(filesDir, 'chat-images', 'orphan.png'), '1234567890');
    const storage = await calculateWorkbenchStorage(filesDir);
    assert.ok(storage.usedBytes > 0);
    const cleaned = await cleanupOrphanImages(filesDir, new Set(['keep.png']));
    assert.equal(cleaned.removedOrphanImages, 1);
    assert.equal(cleaned.freedBytes, 10);
  } finally {
    await rm(filesDir, { recursive: true, force: true });
  }
});

test('LocalWorkspace.importFolder imports UTF-8 text tree and skips ignored directories', async () => {
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-import-ws-'));
  const srcDir = await mkdtemp(join(tmpdir(), 'dda-import-src-'));
  try {
    await mkdir(join(srcDir, 'src'));
    await mkdir(join(srcDir, '.git'));
    await mkdir(join(srcDir, 'node_modules'));
    await writeFile(join(srcDir, 'README.md'), '# Demo Project\n');
    await writeFile(join(srcDir, 'src', 'app.ts'), 'export const ok = true;\n');
    await writeFile(join(srcDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    await writeFile(join(srcDir, 'node_modules', 'pkg.js'), 'module.exports = 1;\n');
    const workspace = new LocalWorkspace({ filesDir }, 'p-200');
    await workspace.initialize();
    const res = await workspace.importFolder(srcDir);
    assert.equal(res.imported, 2);
    assert.ok(res.skipped >= 2);
    assert.equal(await workspace.read('/README.md'), '# Demo Project\n');
    assert.equal(await workspace.read('/src/app.ts'), 'export const ok = true;\n');
  } finally {
    await rm(filesDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test('LocalWorkspace binds directly to accessible sourcePath, skips ignored dirs in findFiles, and falls back when missing', async () => {
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-ext-ws-'));
  const srcDir = await mkdtemp(join(tmpdir(), 'dda-ext-src-'));
  try {
    await mkdir(join(srcDir, 'entry', 'src', 'main', 'ets'), { recursive: true });
    await mkdir(join(srcDir, 'packages', 'workbench-shared'), { recursive: true });
    await mkdir(join(srcDir, 'node_modules', 'dep'), { recursive: true });
    await mkdir(join(srcDir, '.git', 'objects'), { recursive: true });
    await writeFile(join(srcDir, 'build-profile.json5'), '{ "app": {} }\n');
    await writeFile(join(srcDir, 'entry', 'src', 'main', 'ets', 'Index.ets'), 'export struct Index {}\n');
    await writeFile(join(srcDir, 'packages', 'workbench-shared', 'Index.ets'), 'export const v = 1;\n');
    await writeFile(join(srcDir, 'node_modules', 'dep', 'index.js'), 'module.exports = 1;\n');
    await writeFile(join(srcDir, '.git', 'objects', 'x'), 'git-obj\n');

    const liveWs = new LocalWorkspace({ filesDir }, 'p-300', srcDir);
    await liveWs.initialize();
    assert.equal(liveWs.isExternalRoot(), true);
    assert.equal(await liveWs.read('/entry/src/main/ets/Index.ets'), 'export struct Index {}\n');
    assert.equal(await liveWs.read('/packages/workbench-shared/Index.ets'), 'export const v = 1;\n');

    const found = await liveWs.findFiles('/', '', 100);
    assert.ok(found.includes('/entry/src/main/ets/Index.ets'));
    assert.ok(found.includes('/packages/workbench-shared/Index.ets'));
    assert.ok(!found.some(f => f.startsWith('/node_modules/') || f.startsWith('/.git/')));

    // Checkpoint stays in filesDir, outside external sourcePath.
    await liveWs.writeCheckpoint('thread-1', '{"ok":true}');
    assert.equal(await liveWs.readCheckpoint('thread-1'), '{"ok":true}');
    assert.ok(!(await liveWs.list('/')).some(e => e.fileName.startsWith('checkpoint.')));

    // Missing sourcePath falls back cleanly to sandbox directory.
    const fallbackWs = new LocalWorkspace({ filesDir }, 'p-301', join(srcDir, 'does-not-exist'));
    await fallbackWs.initialize();
    assert.equal(fallbackWs.isExternalRoot(), false);
    await fallbackWs.createFile('/sandbox.txt', 'ok');
    assert.equal(await fallbackWs.read('/sandbox.txt'), 'ok');
  } finally {
    await rm(filesDir, { recursive: true, force: true });
    await rm(srcDir, { recursive: true, force: true });
  }
});

test('LocalModelTransport retries cleanly on split spaced DSML parameter leak without emitting markup', async () => {
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');
  const { SessionEventKind } = loadArkTS('models/CodexTypes');
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-dsml-'));
  let round = 0;
  const server = http.createServer((req, res) => {
    round++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (round === 1) {
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '</ | DS' } }] }) + '\n\n');
      res.write('data: ' + JSON.stringify({
        choices: [{
          index: 0,
          delta: { content: 'ML | parameter name="nonGoals">["x"]</ | DSML | parameter>' },
          finish_reason: 'stop'
        }]
      }) + '\n\n');
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    res.write('data: ' + JSON.stringify({
      choices: [{ index: 0, delta: { content: '干净的重试结果。' }, finish_reason: 'stop' }]
    }) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const workspace = new LocalWorkspace({ filesDir });
    await workspace.initialize();
    const transport = new LocalModelTransport(workspace);
    const events = [];
    await transport.connect(ev => events.push(ev));
    const threadId = await transport.startThread();
    transport.configure({
      baseUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
      model: 'deepseek-v4.1-flash',
      apiKey: 'sk-test',
      accessMode: 'FULL_ACCESS',
      contextLimitTokens: 128000
    });
    transport.prepareTurn([], '', []);
    await transport.sendTurn(threadId, '生成胶片大纲');
    assert.equal(round, 2);
    const emittedText = events
      .filter(e => e.kind === SessionEventKind.AssistantDelta)
      .map(e => e.text)
      .join('');
    assert.equal(emittedText, '干净的重试结果。');
    assert.equal(emittedText.includes('DSML'), false);
  } finally {
    server.close();
    await rm(filesDir, { recursive: true, force: true });
  }
});
