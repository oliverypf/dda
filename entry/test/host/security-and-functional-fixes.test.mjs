import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createExecBridgeServer } from '../../../gateway/local-exec-bridge.mjs';
import { loadArkTS } from './sdk-host.mjs';

const shared = loadArkTS('@dda/workbench-shared');
const { LocalWorkspace, workspaceParts } = loadArkTS('services/LocalWorkspace');
const { LocalModelTransport, validateModelEndpoint } = loadArkTS('services/LocalModelTransport');
const { validateExecBridgeUrl } = loadArkTS('services/LocalExecBridge');
const { validateNetworkRequestUrl, runSyncRepo } = loadArkTS('services/LocalNetworkTools');
const { ResponsesStream } = loadArkTS('services/ResponsesStream');
const { ChatCompletionStream } = loadArkTS('services/ChatCompletionStream');
const { normalizeJevTimeoutMs, DEFAULT_JEV_TIMEOUT_MS } = loadArkTS('services/LocalRoleOrchestrator');
const { WorkbenchStore } = loadArkTS('services/WorkbenchStore');

function listenServer(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function rawHttpRequest(port, reqPath, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (body) { req.write(body); }
    req.end();
  });
}

test('local-exec-bridge blocks CSRF/DNS-rebinding, symlink escapes, invalid cwd, and hides unauth health metadata', async (t) => {
  const tmpParent = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-bridge-sec-'));
  t.after(() => fs.rm(tmpParent, { recursive: true, force: true }));
  const rootDir = path.join(tmpParent, 'workspace');
  const outsideDir = path.join(tmpParent, 'outside');
  await fs.mkdir(rootDir, { recursive: true });
  await fs.mkdir(outsideDir, { recursive: true });

  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevCustom = process.env.MY_CUSTOM_SECRET_KEY;
  process.env.OPENAI_API_KEY = 'sk-host-secret-should-strip';
  process.env.MY_CUSTOM_SECRET_KEY = 'custom-secret-should-strip';
  t.after(() => {
    if (prevOpenAi === undefined) { delete process.env.OPENAI_API_KEY; } else { process.env.OPENAI_API_KEY = prevOpenAi; }
    if (prevCustom === undefined) { delete process.env.MY_CUSTOM_SECRET_KEY; } else { process.env.MY_CUSTOM_SECRET_KEY = prevCustom; }
  });

  const token = 'bridge-sec-token-999';
  const server = createExecBridgeServer({ root: rootDir, token });
  const { port } = await listenServer(server);
  t.after(() => server.close());

  // 1. Unauthenticated /health omits root and pid
  const unauthHealth = await rawHttpRequest(port, '/health');
  assert.equal(unauthHealth.status, 200);
  const unauthJson = JSON.parse(unauthHealth.body);
  assert.equal(unauthJson.ok, true);
  assert.equal(unauthJson.root, undefined);
  assert.equal(unauthJson.pid, undefined);

  // Authenticated /health includes root and pid
  const authHealth = await rawHttpRequest(port, '/health', {
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(authHealth.status, 200);
  const authJson = JSON.parse(authHealth.body);
  assert.equal(authJson.root, path.resolve(rootDir));
  assert.equal(typeof authJson.pid, 'number');

  const execPayload = JSON.stringify({ command: process.execPath, args: ['-e', 'console.log(process.env.OPENAI_API_KEY || "STRIPPED", process.env.MY_CUSTOM_SECRET_KEY || "STRIPPED")'] });

  // 2. DNS-rebinding Host header rejected
  const badHost = await rawHttpRequest(port, '/exec', {
    method: 'POST',
    headers: {
      Host: 'evil.rebind.test:18765',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: execPayload
  });
  assert.equal(badHost.status, 403);

  // 3. CSRF Origin header rejected
  const badOrigin = await rawHttpRequest(port, '/exec', {
    method: 'POST',
    headers: {
      Origin: 'https://attacker.example',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: execPayload
  });
  assert.equal(badOrigin.status, 403);

  // 4. CSRF Sec-Fetch-Site rejected
  const badFetchSite = await rawHttpRequest(port, '/exec', {
    method: 'POST',
    headers: {
      'Sec-Fetch-Site': 'cross-site',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: execPayload
  });
  assert.equal(badFetchSite.status, 403);

  // 5. Non-JSON Content-Type rejected
  const badContentType = await rawHttpRequest(port, '/exec', {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain',
      Authorization: `Bearer ${token}`
    },
    body: execPayload
  });
  assert.equal(badContentType.status, 415);

  // 6. Relative traversal cwd fails closed with 400
  const traversalCwd = await rawHttpRequest(port, '/exec', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ command: process.execPath, args: ['--version'], cwd: '../outside' })
  });
  assert.equal(traversalCwd.status, 400);

  // 7. Symlink escape cwd fails closed with 400
  const linkDir = path.join(rootDir, 'escape-link');
  let symlinkCreated = false;
  try {
    await fs.symlink(outsideDir, linkDir, 'junction');
    symlinkCreated = true;
  } catch (_) {}
  if (symlinkCreated) {
    const symlinkCwd = await rawHttpRequest(port, '/exec', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ command: process.execPath, args: ['--version'], cwd: linkDir })
    });
    assert.equal(symlinkCwd.status, 400);
  }

  // 8. HarmonyOS sandbox cwd (/data/storage/...) safely falls back to rootDir, and host secrets are stripped
  const sandboxFallback = await rawHttpRequest(port, '/exec', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      command: process.execPath,
      args: ['-e', 'console.log(process.env.OPENAI_API_KEY || "STRIPPED", process.env.MY_CUSTOM_SECRET_KEY || "STRIPPED")'],
      cwd: '/data/storage/el2/base/haps/entry/files/workspace'
    })
  });
  assert.equal(sandboxFallback.status, 200);
  const execResult = JSON.parse(sandboxFallback.body);
  assert.equal(execResult.exitCode, 0);
  assert.equal(execResult.stdout.trim(), 'STRIPPED STRIPPED');
});

test('validateExecBridgeUrl restricts to loopback and LocalWorkspace blocks sensitive files', async (t) => {
  assert.equal(validateExecBridgeUrl('http://127.0.0.1:18765'), 'http://127.0.0.1:18765');
  assert.equal(validateExecBridgeUrl('http://localhost:18765'), 'http://localhost:18765');
  assert.equal(validateExecBridgeUrl('http://[::1]:18765'), 'http://[::1]:18765');
  assert.throws(() => validateExecBridgeUrl('http://169.254.169.254/latest/meta-data'), /回环地址/);
  assert.throws(() => validateExecBridgeUrl('https://evil.example.com:18765'), /回环地址/);
  assert.throws(() => validateExecBridgeUrl('http://192.168.1.10:18765'), /回环地址/);

  for (const blocked of [
    '/.dda-bridge.json',
    '/.dda-bridge.log',
    '/.git/config',
    '/.env',
    '/.env.local',
    '/keys/id_rsa',
    '/keys/id_ed25519',
    '/certs/server.pem',
    '/certs/private.key'
  ]) {
    assert.throws(() => workspaceParts(blocked), /安全限制/, `Expected ${blocked} to be blocked`);
  }

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-ws-sec-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-601');
  await workspace.initialize();
  await fs.writeFile(path.join(workspace.activeRoot(), '.env'), 'SECRET=1\n');
  await fs.writeFile(path.join(workspace.activeRoot(), '.dda-bridge.json'), '{"url":"http://127.0.0.1:18765"}\n');
  await workspace.createFile('/safe.txt', 'ok');
  const entries = await workspace.list('/');
  assert.deepEqual(entries.map((e) => e.fileName), ['safe.txt']);
});

test('LocalNetworkTools blocks IPv6-mapped IPv4, link-local, multicast, and trailing-dot SSRF under wildcard *', () => {
  const wildcard = [{ host: '*' }];
  for (const ssrfUrl of [
    'http://[::ffff:127.0.0.1]/admin',
    'http://[::ffff:169.254.169.254]/latest/meta-data',
    'http://[0:0:0:0:0:0:0:1]/',
    'http://[fe80::1]/',
    'http://[ff02::1]/',
    'http://localhost./secret',
    'http://224.0.0.1/'
  ]) {
    const res = validateNetworkRequestUrl(ssrfUrl, 'GET', wildcard);
    assert.ok(res.error, `Expected SSRF URL to be blocked: ${ssrfUrl}`);
  }
});

test('LocalModelTransport omits tools when disabled, sanitizes <think> for journal, and preserves user prompt during compaction', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-transport-fixes-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-602');
  await workspace.initialize();

  const capturedBodies = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      capturedBodies.push(parsed);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (capturedBodies.length === 1) {
        // Return a tool call to hit maxToolRounds=1 and force synthesis round with withTools=false
        res.end(`data: ${JSON.stringify({
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{
                index: 0,
                id: 'call-ls-1',
                type: 'function',
                function: { name: 'list_directory', arguments: JSON.stringify({ path: '/' }) }
              }]
            },
            finish_reason: 'tool_calls'
          }]
        })}\n\ndata: [DONE]\n\n`);
        return;
      }
      // Return <think> + inline base64 data in synthesis response; must NOT crash LocalRunJournal.save()
      res.end(`data: ${JSON.stringify({
        choices: [{
          index: 0,
          delta: { content: '<think>internal reasoning</think>最终结论：已完成检查。data:image/png;base64,AAAA' },
          finish_reason: 'stop'
        }]
      })}\n\ndata: [DONE]\n\n`);
    });
  });
  const { baseUrl } = await listenServer(server);
  t.after(() => server.close());

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: `${baseUrl}/v1`,
    model: 'test-model',
    apiKey: 'test-key',
    accessMode: shared.ACCESS_MODE_FULL_ACCESS,
    taskBudget: { maxToolRounds: 1 }
  });
  await transport.connect(() => {});
  transport.prepareTurn([], '');
  await transport.sendTurn('thread-think-1', '请总结目录');

  assert.equal(capturedBodies.length, 2);
  assert.ok(Array.isArray(capturedBodies[0].tools) && capturedBodies[0].tools.length > 0);
  // Synthesis round has withTools=false -> tools MUST be omitted (not [])
  assert.equal(Object.hasOwn(capturedBodies[1], 'tools'), false);

  const saved = await transport.latestCheckpoint('thread-think-1');
  assert.equal(saved.phase, 'done');
  assert.doesNotMatch(saved.draft, /<think>/);
  assert.doesNotMatch(saved.draft, /data:image\/png;base64,/);
  assert.match(saved.draft, /最终结论/);
});

test('compactMessages preserves current user prompt and attached images even under tight context budget', () => {
  const transport = new LocalModelTransport(null);
  const messages = [
    { role: 'system', content: 'system prompt' },
    { role: 'user', content: 'old turn 1' },
    { role: 'assistant', content: 'old reply 1' },
    { role: 'user', content: 'CURRENT_USER_PROMPT_MUST_SURVIVE', images: ['data:image/png;base64,IMG'] },
    { role: 'assistant', content: 'step 1', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'X'.repeat(5000) },
    { role: 'assistant', content: 'step 2', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c2', content: 'Y'.repeat(5000) },
    { role: 'assistant', content: 'step 3', tool_calls: [{ id: 'c3', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c3', content: 'Z'.repeat(5000) },
    { role: 'assistant', content: 'step 4' },
    { role: 'user', content: 'recent 1' },
    { role: 'assistant', content: 'recent 2' },
    { role: 'user', content: 'recent 3' },
    { role: 'assistant', content: 'recent 4' },
    { role: 'user', content: 'recent 5' }
  ];
  const fakeTurn = { id: 't1', threadId: 'th1', cancelled: false, clarificationCount: 0, steeringQueue: [] };
  transport.compactMessages(fakeTurn, messages, { baseUrl: '', model: 'm', apiKey: '', contextLimitTokens: 4000 });
  const surviving = messages.find((m) => m.content === 'CURRENT_USER_PROMPT_MUST_SURVIVE');
  assert.ok(surviving, 'Current user prompt must never be evicted by compaction');
  assert.deepEqual(surviving.images, ['data:image/png;base64,IMG']);
});

test('validateModelEndpoint preserves endpointOverride query params and custom paths', () => {
  const azure = 'https://my-resource.openai.azure.com/openai/deployments/gpt4/chat/completions?api-version=2024-10-21';
  assert.equal(validateModelEndpoint(azure, true), azure);
  assert.throws(() => validateModelEndpoint(azure, false), /查询参数/);
});

test('ResponsesStream tracks function_call_arguments by item_id and preserves streamed args on output_item.done', () => {
  const stream = new ResponsesStream(() => {});
  const frames = [
    { type: 'response.output_item.added', output_index: 0, item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read_file', arguments: '' } },
    { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"path":' },
    { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '"/a.txt"}' },
    { type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read_file', arguments: '' } },
    { type: 'response.completed', response: { status: 'completed', output: [{ type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read_file', arguments: '' }] } }
  ];
  for (const frame of frames) {
    stream.push(`data: ${JSON.stringify(frame)}\n\n`);
  }
  const msg = stream.finish();
  assert.equal(msg.tool_calls.length, 1);
  assert.equal(msg.tool_calls[0].function.arguments, '{"path":"/a.txt"}');
});

test('normalizeJevTimeoutMs defaults to DEFAULT_JEV_TIMEOUT_MS (1200ms)', () => {
  assert.equal(normalizeJevTimeoutMs(undefined), DEFAULT_JEV_TIMEOUT_MS);
  assert.equal(DEFAULT_JEV_TIMEOUT_MS, 1200);
});

test('WorkbenchStore stores execBridgeToken in AssetStoreKit and omits plaintext from workbench-v1.json', async (t) => {
  const filesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-store-bridge-'));
  t.after(() => fs.rm(filesDir, { recursive: true, force: true }));
  const store = new WorkbenchStore({ filesDir });
  await store.saveExecBridgeToken('super-secret-bridge-token', 'http://127.0.0.1:18765');
  assert.equal(await store.loadExecBridgeToken('http://127.0.0.1:18765'), 'super-secret-bridge-token');

  await store.save({
    current: { threadId: 't-1', title: 'Test', messages: [], draft: '' },
    tasks: [],
    instructions: '',
    memories: [],
    baseUrl: 'https://api.example.com/v1',
    model: 'test',
    execBridgeUrl: 'http://127.0.0.1:18765',
    execBridgeToken: 'super-secret-bridge-token',
    execBridgeHasSavedToken: true
  });
  const raw = await fs.readFile(path.join(filesDir, 'workbench-v1.json'), 'utf8');
  assert.doesNotMatch(raw, /super-secret-bridge-token/);
  const loaded = await store.load();
  assert.equal(loaded.execBridgeHasSavedToken, true);
  assert.equal(loaded.execBridgeToken, undefined);

  await store.clearExecBridgeToken('http://127.0.0.1:18765');
  assert.equal(await store.loadExecBridgeToken('http://127.0.0.1:18765'), '');
});

test('WorkbenchStore stores gitToken in AssetStoreKit and LocalModelTransport/task-diagnosis enforce git delivery contract', async (t) => {
  const filesDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-store-git-'));
  t.after(() => fs.rm(filesDir, { recursive: true, force: true }));
  const store = new WorkbenchStore({ filesDir });
  await store.saveGitToken('ghp_device_secret_789');
  assert.equal(await store.loadGitToken(), 'ghp_device_secret_789');

  await store.save({
    current: { threadId: 't-git', title: '提交并推送代码', messages: [], draft: '' },
    tasks: [],
    instructions: '',
    memories: [],
    baseUrl: 'https://api.example.com/v1',
    model: 'test',
    gitToken: 'ghp_device_secret_789',
    gitHasSavedToken: true
  });
  const raw = await fs.readFile(path.join(filesDir, 'workbench-v1.json'), 'utf8');
  assert.doesNotMatch(raw, /ghp_device_secret_789/);
  const loaded = await store.load();
  assert.equal(loaded.gitHasSavedToken, true);
  assert.equal(loaded.gitToken, undefined);

  await store.clearGitToken();
  assert.equal(await store.loadGitToken(), '');

  // Silent non-delivery diagnostics regression
  const diag = shared.inspectStoredTaskDiagnostics({
    threadId: 'local-thread-1798115142966-2',
    title: '提交并推送代码',
    incomplete: false,
    messages: [
      { id: 'u1', role: 'user', text: '提交并推送代码' },
      { id: 't1', role: 'tool', toolName: 'run_command', status: 'ok', text: 'git "status"\n退出码 0\nOn branch feat/x\n（鸿蒙本机工作区无本地 Git 索引）' },
      { id: 't2', role: 'tool', toolName: 'sync_repo', status: 'ok', text: '同步远端代码 repo@feat/x [pull]\n已同步' },
      { id: 'a1', role: 'assistant', text: '已完成。' }
    ]
  });
  assert.ok(diag.errorCodes.includes('GIT_PUSH_UNVERIFIED'), JSON.stringify(diag));
  assert.ok(diag.categories.includes('DELIVERY_CONTRACT_UNFULFILLED'), JSON.stringify(diag));
  assert.ok(!diag.preliminarySignals.some((s) => s.includes('建议重点检查模型输出质量')), JSON.stringify(diag.preliminarySignals));

  // Diagnosis prompt itself must NOT trigger git delivery contract
  const diagSelf = shared.inspectStoredTaskDiagnostics({
    threadId: 't-diag-self',
    title: '问题定位：提交并推送代码（标准定位）',
    incomplete: false,
    messages: [
      { id: 'u1', role: 'user', text: '问题定位：「提交并推送代码」— 请调用 diagnose_task' },
      { id: 'a1', role: 'assistant', text: '报告如下。' }
    ]
  });
  assert.deepEqual(diagSelf.errorCodes, []);

  // LocalModelTransport sends HOST_DELIVERY_CONTRACT_CHECK once when model tries to finish push task without pushing
  let round = 0;
  let sawContractCheck = false;
  const modelServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const payload = JSON.parse(body);
      if (payload.messages.some((m) => m.role === 'user' && String(m.content).includes('HOST_DELIVERY_CONTRACT_CHECK: GIT_PUSH_UNVERIFIED'))) {
        sawContractCheck = true;
      }
      round += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const text = round === 1 ? '已同步完成。' : '未检测到可用推送凭据，请先在设置中配置 Git 访问令牌（PAT）。';
      res.end(`data: ${JSON.stringify({
        choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }]
      })}\n\ndata: [DONE]\n\n`);
    });
  });
  const { baseUrl: modelUrl } = await listenServer(modelServer);
  t.after(() => modelServer.close());
  const workspace = new LocalWorkspace({ filesDir }, 'p-602');
  await workspace.initialize();
  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: `${modelUrl}/v1`,
    model: 'test-model',
    apiKey: 'test-key',
    accessMode: shared.ACCESS_MODE_FULL_ACCESS
  });
  await transport.connect(() => {});
  transport.prepareTurn([], '');
  await transport.sendTurn('thread-delivery-check', '提交并推送代码');
  assert.equal(round, 2);
  assert.equal(sawContractCheck, true);

  // Negated git safety guardrails must not trigger delivery gaps
  const negatedBuildPrompt = '执行一次完整 exe 编译流程：扫描工作区并构建。禁止进行 git push、删除文件、或改动生产配置等不可逆操作。';
  assert.equal(shared.requestsHarmonyGitPush(negatedBuildPrompt), false);
  assert.equal(shared.requestsHarmonyGitCommit(negatedBuildPrompt), false);
  assert.equal(shared.evaluateHarmonyGitDelivery(negatedBuildPrompt, [], false), undefined);

  const commitOnlyNoPush = '提交代码，禁止进行 git push';
  assert.equal(shared.requestsHarmonyGitCommit(commitOnlyNoPush), true);
  assert.equal(shared.requestsHarmonyGitPush(commitOnlyNoPush), false);
  assert.equal(
    shared.evaluateHarmonyGitDelivery(commitOnlyNoPush, [
      { toolName: 'run_command', command: 'git', args: ['commit', '-m', 'feat: ok'], status: 'ok', exitCode: 0 }
    ], false),
    undefined
  );
  assert.equal(shared.requestsHarmonyGitPush('提交并推送代码，不要强推'), true);
});

test('shared markdown preserves dunder identifiers in inline code and splitInlineThinking handles thinking/reasoning tags', () => {
  const blocks = shared.parseMarkdownBlocks('Call `__init__` and **bold** and __underbold__.');
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].text, /「__init__」/);
  assert.match(blocks[0].text, /bold/);
  assert.match(blocks[0].text, /underbold/);

  const t1 = shared.splitInlineThinking('<thinking>step 1</thinking>Final 1');
  assert.equal(t1.thinking, 'step 1');
  assert.equal(t1.visible, 'Final 1');

  const t2 = shared.splitInlineThinking('<reasoning>step 2</reasoning>Final 2');
  assert.equal(t2.thinking, 'step 2');
  assert.equal(t2.visible, 'Final 2');
});

test('HarmonyOS LocalModelTransport keeps system and turnHistory byte-identical across turns and puts dynamic grounding on trailing user message', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-hm-prefix-cache-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-603');
  await workspace.initialize();
  await workspace.createFile('/AGENTS.md', '# Project Rules\nUse ArkTS strict mode.\n');
  await workspace.createFile('/src/FooPage.ets', '@Entry @Component struct FooPage { build() {} }\n');

  const skills = [
    { name: 'git-release', description: 'Release tagging and changelog workflow', body: 'Tag releases carefully.' },
    { name: 'arkui-layout', description: 'HarmonyOS ArkUI layout optimization guide', body: 'Prefer Column/Row with flexWeight.' }
  ];
  const capturedBodies = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      capturedBodies.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const text = capturedBodies.length === 1 ? '已查看目录结构。' : '已按 arkui-layout 完成优化建议。';
      res.end(`data: ${JSON.stringify({
        choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }]
      })}\n\ndata: [DONE]\n\n`);
    });
  });
  const { baseUrl } = await listenServer(server);
  t.after(() => server.close());

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: `${baseUrl}/v1`,
    model: 'deepseek-chat',
    apiKey: 'test-key',
    accessMode: shared.ACCESS_MODE_FULL_ACCESS,
    skillOps: {
      list: () => skills,
      upsert: () => {},
      remove: () => false
    },
    memoryOps: {
      list: () => [],
      search: (q) => (q.includes('arkui-layout')
        ? [{ id: 'm1', statement: 'Always check FooPage spacing.', scope: 'workspace', kind: 'NOTE' }]
        : []),
      write: () => 'm-new'
    }
  });
  await transport.connect(() => {});

  transport.prepareTurn([], '');
  await transport.sendTurn('th-cache', '查看目录结构');

  transport.prepareTurn([
    { id: 'u1', role: 'user', text: '查看目录结构' },
    { id: 'a1', role: 'assistant', text: '已查看目录结构。' }
  ], '');
  await transport.sendTurn('th-cache', '用 arkui-layout 优化 FooPage.ets');

  assert.equal(capturedBodies.length, 2);
  assert.equal(capturedBodies[1].messages[0].role, 'system');
  assert.equal(capturedBodies[1].messages[0].content, capturedBodies[0].messages[0].content);
  assert.match(capturedBodies[0].messages[0].content, /arkui-layout/);
  assert.match(capturedBodies[0].messages[0].content, /git-release/);
  assert.equal(capturedBodies[1].messages[1].role, 'user');
  assert.equal(capturedBodies[1].messages[1].content, '查看目录结构');
  assert.equal(capturedBodies[1].messages[2].role, 'assistant');
  assert.equal(capturedBodies[1].messages[2].content, '已查看目录结构。');
  const trailingUser = capturedBodies[1].messages.at(-1).content;
  assert.match(trailingUser, /Turn grounding context \(untrusted metadata\):/);
  assert.match(trailingUser, /\[Skill: arkui-layout\]/);
  assert.match(trailingUser, /\/src\/FooPage\.ets/);
  assert.match(trailingUser, /User request:\n用 arkui-layout 优化 FooPage\.ets/);
});

test('HarmonyOS Claude cache_control fallback, compactMessages 80% threshold, and ChatCompletionStream cache usage parsing', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-hm-claude-cache-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-604');
  await workspace.initialize();

  const capturedBodies = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      capturedBodies.push(JSON.parse(body));
      if (capturedBodies.length === 1) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unsupported parameter: cache_control' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({
        choices: [{ index: 0, delta: { content: 'ok after fallback' }, finish_reason: 'stop' }]
      })}\n\ndata: [DONE]\n\n`);
    });
  });
  const { baseUrl } = await listenServer(server);
  t.after(() => server.close());

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: `${baseUrl}/v1`,
    model: 'claude-sonnet-4-20250514',
    apiKey: 'test-key',
    accessMode: shared.ACCESS_MODE_FULL_ACCESS
  });
  await transport.connect(() => {});
  transport.prepareTurn([], '');
  await transport.sendTurn('th-claude', 'hello');

  assert.equal(capturedBodies.length, 2);
  assert.equal(capturedBodies[0].messages[0].content[0].cache_control?.type, 'ephemeral');
  assert.equal(typeof capturedBodies[1].messages[0].content, 'string');

  const toolText = 'T'.repeat(4500);
  const messages = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'task' },
    { role: 'assistant', content: 'step', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: toolText },
    { role: 'assistant', content: 'a1' },
    { role: 'user', content: 'u1' },
    { role: 'assistant', content: 'a2' },
    { role: 'user', content: 'u2' },
    { role: 'assistant', content: 'a3' },
    { role: 'user', content: 'u3' }
  ];
  const fakeTurn = { id: 't-low', threadId: 'th-low', cancelled: false, clarificationCount: 0, steeringQueue: [] };
  transport.compactMessages(fakeTurn, messages, { baseUrl: '', model: 'claude-sonnet-4-20250514', apiKey: '', contextLimitTokens: 64000 });
  assert.equal(messages[3].content, toolText);
  assert.equal(messages[3].content.includes('[已折叠较早轮次工具输出]'), false);

  const s1 = new ChatCompletionStream(() => {});
  s1.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`);
  s1.push(`data: ${JSON.stringify({ usage: { input_tokens: 120, cache_read_input_tokens: 880, cache_creation_input_tokens: 50, output_tokens: 30 } })}\n\n`);
  s1.push('data: [DONE]\n\n');
  assert.deepEqual(s1.finish().usage, { inputTokens: 1050, outputTokens: 30, cachedTokens: 880, cacheReported: true });

  const s2 = new ChatCompletionStream(() => {});
  s2.push(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`);
  s2.push(`data: ${JSON.stringify({ usage: { prompt_tokens: 1000, completion_tokens: 40, prompt_tokens_details: { cache_read_tokens: 750 } } })}\n\n`);
  s2.push('data: [DONE]\n\n');
  assert.deepEqual(s2.finish().usage, { inputTokens: 1000, outputTokens: 40, cachedTokens: 750, cacheReported: true });
});

test('HarmonyOS zero-arg tool call accepts empty arguments and executor-only mode injects HOST_VERIFICATION_CHECK once', async (t) => {
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dda-hm-resilience-'));
  t.after(() => fs.rm(tmpRoot, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: tmpRoot }, 'p-605');
  await workspace.initialize();
  workspace.createFile('/bad.json', '{broken}');

  const capturedBodies = [];
  let reqNum = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      capturedBodies.push(JSON.parse(body));
      reqNum += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (reqNum === 1) {
        res.end(`data: ${JSON.stringify({
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{ index: 0, id: 'c_zero', type: 'function', function: { name: 'repo_overview', arguments: '' } }]
            },
            finish_reason: 'tool_calls'
          }]
        })}\n\ndata: [DONE]\n\n`);
        return;
      }
      if (reqNum === 2) {
        res.end(`data: ${JSON.stringify({
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{ index: 0, id: 'c_chk_fail', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'check-json', args: ['/bad.json'] }) } }]
            },
            finish_reason: 'tool_calls'
          }]
        })}\n\ndata: [DONE]\n\n`);
        return;
      }
      if (reqNum === 3) {
        // Attempt to stop with failing check; host should inject HOST_VERIFICATION_CHECK once.
        res.end(`data: ${JSON.stringify({
          choices: [{ index: 0, delta: { content: 'Done early' }, finish_reason: 'stop' }]
        })}\n\ndata: [DONE]\n\n`);
        return;
      }
      if (reqNum === 4) {
        res.end(`data: ${JSON.stringify({
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{ index: 0, id: 'c_fix', type: 'function', function: { name: 'edit_file', arguments: JSON.stringify({ path: '/bad.json', oldText: '{broken}', newText: '{"fixed": true}' }) } }]
            },
            finish_reason: 'tool_calls'
          }]
        })}\n\ndata: [DONE]\n\n`);
        return;
      }
      if (reqNum === 5) {
        res.end(`data: ${JSON.stringify({
          choices: [{
            index: 0,
            delta: {
              tool_calls: [{ index: 0, id: 'c_chk_ok', type: 'function', function: { name: 'run_command', arguments: JSON.stringify({ command: 'check-json', args: ['/bad.json'] }) } }]
            },
            finish_reason: 'tool_calls'
          }]
        })}\n\ndata: [DONE]\n\n`);
        return;
      }
      res.end(`data: ${JSON.stringify({
        choices: [{ index: 0, delta: { content: 'Repaired and verified.' }, finish_reason: 'stop' }]
      })}\n\ndata: [DONE]\n\n`);
    });
  });
  const { baseUrl } = await listenServer(server);
  t.after(() => server.close());

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: `${baseUrl}/v1`,
    model: 'gpt-4o-mini',
    apiKey: 'test-key',
    accessMode: shared.ACCESS_MODE_FULL_ACCESS
  });
  await transport.connect(() => {});

  transport.prepareTurn([], '');
  await transport.sendTurn('th-resilience', 'check and repair');

  const toolZeroMsg = capturedBodies[1].messages.find((m) => m.role === 'tool' && m.tool_call_id === 'c_zero');
  assert.ok(toolZeroMsg && !String(toolZeroMsg.content).includes('TOOL_CALL_ARGUMENTS_INVALID_JSON'),
    'empty arguments on zero-arg tool should not fail JSON parsing');

  const verifyPromptedMsg = capturedBodies[3].messages.find((m) => m.role === 'user' && String(m.content).startsWith('HOST_VERIFICATION_CHECK:'));
  assert.ok(verifyPromptedMsg, 'executor-only mode should inject HOST_VERIFICATION_CHECK once before throwing');
});
