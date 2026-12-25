import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadArkTS } from './sdk-host.mjs';

async function createTempWorkspace(t) {
  const root = await fs.mkdtemp(join(tmpdir(), 'dda-sync-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const workspace = new LocalWorkspace({ filesDir: root });
  await workspace.initialize();
  return { root, workspace };
}

function sseText(content) {
  return 'data: ' + JSON.stringify({
    choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }]
  }) + '\n\ndata: [DONE]\n\n';
}

function sseToolCall(id, name, argsString) {
  return 'data: ' + JSON.stringify({
    choices: [{
      index: 0,
      delta: {
        tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: argsString } }]
      },
      finish_reason: 'tool_calls'
    }]
  }) + '\n\ndata: [DONE]\n\n';
}

test('WorkbenchStore persists and validates reasoningEffort, modelReasoningEfforts, visionModel and task fields', async t => {
  const { root } = await createTempWorkspace(t);
  const { WorkbenchStore } = loadArkTS('services/WorkbenchStore');
  const store = new WorkbenchStore({ filesDir: root });
  const state = {
    current: {
      threadId: 'thread-1',
      title: 'Sync Test',
      messages: [
        {
          id: 'm1',
          role: 'assistant',
          text: 'Done',
          durationMs: 420,
          networkTarget: 'GET https://example.com',
          modelLabel: 'deepseek-v4'
        }
      ],
      draft: '',
      composerReasoningEffort: 'high',
      composerReasoningEfforts: { 'deepseek-v4': 'high' }
    },
    tasks: [],
    instructions: '',
    memories: [],
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-v4',
    visionModel: 'gpt-4o',
    reasoningEffort: 'high',
    modelReasoningEfforts: { 'deepseek-v4': 'high', 'gpt-4o': 'low' },
    profiles: [
      {
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-v4',
        visionModel: 'gpt-4o',
        reasoningEffort: 'high',
        hasSavedKey: true
      }
    ]
  };
  await store.save(state);
  const loaded = await store.load();
  assert.equal(loaded.reasoningEffort, 'high');
  assert.deepEqual(loaded.modelReasoningEfforts, { 'deepseek-v4': 'high', 'gpt-4o': 'low' });
  assert.equal(loaded.visionModel, 'gpt-4o');
  assert.equal(loaded.current.composerReasoningEffort, 'high');
  assert.deepEqual(loaded.current.composerReasoningEfforts, { 'deepseek-v4': 'high' });
  assert.equal(loaded.current.messages[0].modelLabel, 'deepseek-v4');
  assert.equal(loaded.profiles[0].visionModel, 'gpt-4o');
  assert.equal(loaded.profiles[0].reasoningEffort, 'high');
});

test('compact model effective compaction cap & visionModelHintText work as expected', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  assert.equal(shared.isCompactPromptModel('gemini-2.5-flash'), true);
  assert.equal(shared.isCompactPromptModel('gpt-4o-mini'), true);
  assert.equal(shared.isCompactPromptModel('deepseek-v4'), false);
  assert.equal(shared.effectiveCompactionTokens(1048576, 'gemini-2.5-flash'), 40960);
  assert.equal(shared.effectiveCompactionTokens(1048576, 'deepseek-v4'), 1048576);
  assert(shared.compactionTriggerTokens(1048576, 'gemini-2.5-flash') < 40960);
  assert(shared.compactionTriggerTokens(1048576, 'deepseek-v4') > 500000);

  const warnHint = shared.visionModelHintText('', 'deepseek-chat', false);
  assert(warnHint.includes('不支持图片'));
  const configuredHint = shared.visionModelHintText('gpt-4o', 'deepseek-chat', false);
  assert(configuredHint.includes('gpt-4o'));
});

test('applySmartEdit aligns CRLF automatically and returns nearestMatches on drift', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  const crlfSource = 'line1\r\nconst alpha = 1;\r\nline3\r\n';
  const aligned = shared.applySmartEdit(crlfSource, 'line1\nconst alpha = 1;\n', 'line1\nconst alpha = 2;\n');
  assert.equal(aligned.ok, true);
  assert.equal(aligned.eolAligned, true);
  assert.equal(aligned.content, 'line1\r\nconst alpha = 2;\r\nline3\r\n');

  const drifted = shared.applySmartEdit(crlfSource, 'const alpha = 999;', 'const alpha = 2;');
  assert.equal(drifted.ok, false);
  assert.equal(drifted.matchCount, 0);
  assert(drifted.nearestMatches.length >= 1);
  assert(drifted.nearestMatches[0].excerpt.includes('2| const alpha = 1;'));
});

test('LocalModelTransport handles selective 400 reasoning fallback, DeepSeek medium->high, and cross-provider vision handoff', async t => {
  const { workspace } = await createTempWorkspace(t);
  const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');

  const primaryRequests = [];
  const visionRequests = [];
  const primaryServer = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) { raw += chunk; }
    const body = JSON.parse(raw);
    primaryRequests.push(body);
    if (body.model === 'reject-reasoning' && body.reasoning_effort) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unknown parameter: reasoning_effort' } }));
      return;
    }
    if (body.model === 'context-overflow') {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'context_length_exceeded: too many tokens' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(sseText('Primary answer OK'));
  });
  const visionServer = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) { raw += chunk; }
    visionRequests.push({ auth: req.headers.authorization, body: JSON.parse(raw) });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(sseText('1) Verbatim text: ERR_BUILD_42\n2) Layout: modal\n3) Values: 99%'));
  });
  await new Promise(resolve => primaryServer.listen(0, '127.0.0.1', resolve));
  await new Promise(resolve => visionServer.listen(0, '127.0.0.1', resolve));
  t.after(() => Promise.all([
    new Promise(resolve => primaryServer.close(resolve)),
    new Promise(resolve => visionServer.close(resolve))
  ]));

  const primaryUrl = 'http://127.0.0.1:' + primaryServer.address().port + '/v1';
  const visionUrl = 'http://127.0.0.1:' + visionServer.address().port + '/v1';

  // 1) Selective HTTP 400 reasoning fallback retries when reasoning_effort is rejected
  const t1 = new LocalModelTransport(workspace);
  t1.configure({ baseUrl: primaryUrl, model: 'reject-reasoning', apiKey: 'k1', reasoningEffort: 'high', maxHttpRetries: 0 });
  await t1.connect(() => {});
  const th1 = await t1.startThread();
  t1.prepareTurn([], '', []);
  await t1.sendTurn(th1, 'hello');
  assert.equal(primaryRequests.length, 2);
  assert.equal(primaryRequests[0].reasoning_effort, 'high');
  assert.equal(primaryRequests[1].reasoning_effort, undefined);

  // 2) Non-reasoning HTTP 400 (context_length_exceeded) does NOT double-send
  primaryRequests.length = 0;
  const t2 = new LocalModelTransport(workspace);
  t2.configure({ baseUrl: primaryUrl, model: 'context-overflow', apiKey: 'k1', reasoningEffort: 'high', maxHttpRetries: 0 });
  await t2.connect(() => {});
  const th2 = await t2.startThread();
  t2.prepareTurn([], '', []);
  await assert.rejects(t2.sendTurn(th2, 'hello'), /context_length_exceeded/);
  assert.equal(primaryRequests.length, 1);

  // 3) DeepSeek medium -> high + cross-provider vision handoff with separate endpoint & apiKey + filenames
  primaryRequests.length = 0;
  const t3 = new LocalModelTransport(workspace);
  t3.configure({
    baseUrl: primaryUrl,
    provider: 'deepseek',
    protocol: 'deepseek-harness',
    model: 'deepseek-v4',
    apiKey: 'primary-secret',
    reasoningEffort: 'medium',
    visionModel: 'gpt-4o',
    visionEndpoint: visionUrl,
    visionApiKey: 'vision-secret',
    maxHttpRetries: 0
  });
  await t3.connect(() => {});
  const th3 = await t3.startThread();
  const tinyImg = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jgBUAAAAASUVORK5CYII=';
  t3.prepareTurn([], '', [tinyImg], ['error-shot.png']);
  await t3.sendTurn(th3, '看下截图报错');
  assert.equal(visionRequests.length, 1);
  assert.equal(visionRequests[0].auth, 'Bearer vision-secret');
  assert.equal(visionRequests[0].body.model, 'gpt-4o');
  assert.equal(primaryRequests.length, 1);
  assert.equal(primaryRequests[0].reasoning_effort, 'high');
  const lastPrimaryUser = primaryRequests[0].messages.at(-1).content;
  assert(lastPrimaryUser.includes('HOST_VISION_MODEL_OBSERVATION'));
  assert(lastPrimaryUser.includes('files=error-shot.png'));
  assert(lastPrimaryUser.includes('ERR_BUILD_42'));
});

test('LocalModelTransport repairs fenced/trailing-comma tool JSON, returns schema hints, and runs ocr_extract_text & diagnose_task', async t => {
  const { workspace } = await createTempWorkspace(t);
  const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');
  const { setLocalOcrTestHandler } = loadArkTS('services/LocalOcr');
  await workspace.createFile('/demo.txt', 'alpha\r\nbeta\r\n');
  await workspace.createFile('/shot.png', 'png-placeholder');

  setLocalOcrTestHandler(async (_ws, vpath) => ({
    ok: true,
    path: vpath,
    text: 'OCR_EXTRACTED_CODE_123',
    truncated: false,
    engine: 'mock-ocr'
  }));
  t.after(() => setLocalOcrTestHandler(undefined));

  const seenToolOutputs = [];
  let step = 0;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) { raw += chunk; }
    const body = JSON.parse(raw);
    const toolMsgs = body.messages.filter(m => m.role === 'tool');
    if (toolMsgs.length > seenToolOutputs.length) {
      seenToolOutputs.push(toolMsgs.at(-1).content);
    }
    step += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (step === 1) {
      // Malformed JSON -> schema example hint
      res.end(sseToolCall('c1', 'edit_file', '{broken json'));
    } else if (step === 2) {
      // Fenced JSON with trailing comma -> repaired & smart CRLF edit succeeds
      res.end(sseToolCall('c2', 'edit_file', '```json\n{"path":"/demo.txt","oldText":"alpha\\nbeta\\n","newText":"alpha\\ngamma\\n",}\n```'));
    } else if (step === 3) {
      // Offline OCR tool
      res.end(sseToolCall('c3', 'ocr_extract_text', '{"path":"/shot.png"}'));
    } else if (step === 4) {
      // Read-only diagnose_task tool
      res.end(sseToolCall('c4', 'diagnose_task', '{"threadId":"bad-thread"}'));
    } else {
      res.end(sseText('All tools completed.'));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    model: 'gpt-4o',
    apiKey: '',
    accessMode: 'FULL_ACCESS',
    maxHttpRetries: 0,
    diagnosticTasksProvider: () => [{
      threadId: 'bad-thread',
      title: 'Broken Task',
      messages: [
        { id: 'u1', role: 'user', text: 'fix build' },
        { id: 't1', role: 'tool', toolName: 'web_fetch', status: 'failed', text: 'WEB_SOURCE_CHALLENGE Bearer secret1234567890' }
      ]
    }]
  });
  await transport.connect(() => {});
  const thread = await transport.startThread();
  transport.prepareTurn([], '', []);
  await transport.sendTurn(thread, 'test tools');

  assert.equal(seenToolOutputs.length, 4);
  const invalidJsonOut = JSON.parse(seenToolOutputs[0]);
  assert.equal(invalidJsonOut.errorCode, 'TOOL_CALL_ARGUMENTS_INVALID_JSON');
  assert(invalidJsonOut.example.includes('oldText'));

  assert(seenToolOutputs[1].includes('EOL aligned'));
  assert.equal(await workspace.read('/demo.txt'), 'alpha\r\ngamma\r\n');

  const ocrOut = JSON.parse(seenToolOutputs[2]);
  assert.equal(ocrOut.ok, true);
  assert.equal(ocrOut.text, 'OCR_EXTRACTED_CODE_123');

  const diagOut = JSON.parse(seenToolOutputs[3]);
  assert.equal(diagOut.ok, true);
  assert.equal(diagOut.report.toolFailures, 1);
  assert(!diagOut.report.offlineHandoffMarkdown.includes('secret1234567890'));
});

test('LocalNetworkTools follows safe redirects, blocks disallowed redirects, extracts SPA JSON-LD, and detects challenges', async t => {
  const { runWebFetch } = loadArkTS('services/LocalNetworkTools');
  const server = createServer((req, res) => {
    if (req.url === '/redir-ok') {
      res.writeHead(302, { Location: '/final-spa' });
      res.end();
      return;
    }
    if (req.url === '/final-spa') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>SPA Doc</title><script type="application/ld+json">{"headline":"HarmonyOS Sync","articleBody":"Detailed JSON-LD body text."}</script></head><body>Loading...</body></html>');
      return;
    }
    if (req.url === '/redir-ssrf') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    if (req.url === '/challenge') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Just a moment...</title></head><body>Verify you are human</body></html>');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const port = server.address().port;
  const allowLoopback = [{ host: '127.0.0.1', scheme: 'http', port, methods: ['GET'] }];

  const okRes = await runWebFetch('http://127.0.0.1:' + port + '/redir-ok', allowLoopback);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.redirectCount, 1);
  assert(okRes.text.includes('Detailed JSON-LD body text.'));

  const blockedRes = await runWebFetch('http://127.0.0.1:' + port + '/redir-ssrf', allowLoopback);
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.errorCode, 'WEB_REDIRECT_BLOCKED');

  const challengeRes = await runWebFetch('http://127.0.0.1:' + port + '/challenge', allowLoopback);
  assert.equal(challengeRes.ok, false);
  assert.equal(challengeRes.errorCode, 'WEB_SOURCE_CHALLENGE');
});

test('interrupted-continuation, task-diagnosis shortcuts, and web-sources helpers work end-to-end', () => {
  const shared = loadArkTS('@dda/workbench-shared');

  assert.equal(shared.isContinuationControlPrompt('继续'), true);
  assert.equal(shared.isContinuationControlPrompt('try again'), true);
  assert.equal(shared.isContinuationControlPrompt('请帮我写一个排序算法'), false);

  const handoff = shared.buildHarmonyInterruptedContinuationPrompt({
    messages: [
      { role: 'user', text: '实现 HarmonyOS 同步' },
      { role: 'tool', toolName: 'edit_file', status: 'failed', text: 'PATCH_MATCH_COUNT' }
    ],
    userFollowUp: '继续',
    previousModel: 'deepseek-chat',
    currentModel: 'deepseek-v4'
  });
  assert(handoff.includes(shared.INTERRUPTED_CONTINUATION_MARKER));
  assert(handoff.includes('deepseek-chat -> deepseek-v4'));
  assert(handoff.includes('DO NOT repeat'));

  const sampleReport = [
    '# DDA 任务问题根因定位报告（已脱敏）',
    '## 4. 可落地的修复方案',
    '修改 `entry/src/main/ets/services/WorkbenchStore.ets` 补全持久化字段。',
    '## 6. 一句话总结',
    '- 手打定位结论：WorkbenchStore.save 漏写 reasoningEffort 字段',
    '- 手打 RSI 改进：为所有新增状态字段增加持久化往返单测'
  ].join('\n');
  const shortcuts = shared.extractDiagnosisReportShortcuts(sampleReport);
  assert(shortcuts);
  assert(shortcuts.conclusion.includes('WorkbenchStore.save'));
  assert(shortcuts.rsiImprovement.includes('持久化往返单测'));
  assert.equal(shortcuts.isCodeFixable, true);
  assert.deepEqual(shortcuts.targetFiles, ['entry/src/main/ets/services/WorkbenchStore.ets']);
  assert(shared.buildDiagnosisFixTaskPrompt(sampleReport, '测试任务').includes('WorkbenchStore.ets'));
  assert(shared.buildDiagnosisRsiEvolutionPrompt(sampleReport, '测试任务').includes('持久化往返单测'));

  const patchReport = shared.inspectStoredTaskDiagnostics({
    threadId: 't-patch',
    title: '补丁失败任务',
    messages: Array.from({ length: 12 }, (_, idx) => ({
      id: `m-${idx}`,
      role: 'tool',
      toolName: 'edit_file',
      status: idx < 2 ? 'failed' : 'ok',
      text: idx < 2 ? 'PATCH_CONTEXT_MISMATCH' : 'ok'
    }))
  });
  assert(patchReport.categories.includes('PATCH_MISMATCH_LOOP'));
  assert(patchReport.categories.includes('PATH_ANOMALY_HIGH_TURNS'));
  const cohort = shared.aggregateStoredTasksRsi([
    {
      threadId: 't-p1',
      title: '任务1',
      messages: [{ id: '1', role: 'tool', toolName: 'edit_file', status: 'failed', text: 'PATCH_CONTEXT_MISMATCH' }]
    },
    {
      threadId: 't-p2',
      title: '任务2',
      messages: [{ id: '2', role: 'tool', toolName: 'edit_file', status: 'failed', text: 'OLD_TEXT_NOT_UNIQUE' }]
    }
  ]);
  assert.equal(cohort.scannedTaskCount, 2);
  assert.equal(cohort.errorTaskCount, 2);
  assert.equal(cohort.rsiBacklog[0].id, 'rsi-patch-context-grounding');
  assert.equal(cohort.rsiBacklog[0].affectedTaskCount, 2);
  assert.match(cohort.summaryMarkdown, /跨任务 RSI 聚合复盘摘要/);

  const sources = shared.collectTurnWebSources(
    'See [OpenHarmony Docs](https://docs.openharmony.cn/guide) for details.',
    [{ toolName: 'web_fetch', networkTarget: 'GET https://docs.openharmony.cn/guide', webSources: [{ url: 'https://example.org/a', title: 'Example A' }] }]
  );
  assert.equal(sources.length, 2);
  assert.equal(sources[0].kind, 'cited');

  const deliverables = shared.extractDeliverableArtifacts('已生成 `reports/summary.md` 和 `out/slides.pptx`。', ['/reports/summary.md']);
  assert.equal(deliverables.length, 2);
  assert.equal(shared.formatToolStepDuration(1250), '1.3s');
  assert.equal(shared.formatRelativeThreadTime(Date.now() - 120000), '2 分钟前');
  assert.equal(shared.normalizeDisplayTaskTitle('[DDA_DIAGNOSE_TASK] 构建失败'), '问题定位：构建失败');
});

test('LocalCommandExecutor resolves git worktree commondir & packed-refs and LocalExecBridge supports custom timeoutMs', async t => {
  const { workspace } = await createTempWorkspace(t);
  const { runProjectCommand } = loadArkTS('services/LocalCommandExecutor');
  const { runBridgeCommand } = loadArkTS('services/LocalExecBridge');

  // Worktree git metadata fallback via workspace.readSourceGitFile mock
  const gitFiles = {
    HEAD: 'ref: refs/heads/feature/sync\n',
    'packed-refs': '# pack-refs with: peeled\n0123456789abcdef0123456789abcdef01234567 refs/heads/feature/sync\n',
    config: '[remote "origin"]\n\turl = https://github.com/example/repo.git\n'
  };
  workspace.readWorkspaceGitMetadata = async () => undefined;
  workspace.readSourceGitFile = async name => gitFiles[name];
  const rev = await runProjectCommand(workspace, 'git', ['rev-parse', 'HEAD']);
  assert.equal(rev.exitCode, 0);
  assert.equal(rev.stdout.trim(), '0123456789abcdef0123456789abcdef01234567');

  // LocalExecBridge forwards custom timeoutMs (clamped up to 600000)
  let receivedTimeout = 0;
  const bridgeServer = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) { raw += chunk; }
    const payload = JSON.parse(raw);
    receivedTimeout = payload.timeoutMs;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, exitCode: 0, stdout: 'bridge ok', stderr: '', truncated: false }));
  });
  await new Promise(resolve => bridgeServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => bridgeServer.close(resolve)));

  const bridgeRes = await runBridgeCommand(
    'http://127.0.0.1:' + bridgeServer.address().port,
    '',
    'node',
    ['-v'],
    '/',
    480000
  );
  assert.equal(bridgeRes.exitCode, 0);
  assert.equal(receivedTimeout, 480000);
});
