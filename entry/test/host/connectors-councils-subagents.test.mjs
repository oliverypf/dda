import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadArkTS } from './sdk-host.mjs';

test('LocalConnectorStore isolates secrets in AssetStore, calls REST/MCP, and enforces allowWrite', async t => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-conn-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const { LocalConnectorStore } = loadArkTS('services/LocalConnectors');

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) { raw += chunk; }
    if (req.url === '/mcp' && req.method === 'POST') {
      const rpc = JSON.parse(raw);
      assert.equal(req.headers.authorization, 'Bearer mcp-secret-123');
      if (rpc.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'list_issues' }] } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { ok: true, tool: rpc.params.name } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, auth: req.headers.authorization }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const targets = [{ host: '127.0.0.1', port: server.address().port, scheme: 'http', methods: ['GET', 'POST'] }];

  const store = new LocalConnectorStore({ filesDir });
  await store.upsertConnector({
    id: 'local-mcp',
    name: 'Local MCP',
    description: 'test mcp',
    type: 'mcp-http',
    enabled: true,
    allowWrite: false,
    baseUrl: baseUrl + '/mcp',
    authType: 'bearer',
    secretValue: 'mcp-secret-123',
    readOnlyTools: ['list_issues']
  });

  const probe = await store.testConnector('local-mcp', targets);
  assert.equal(probe.ok, true);
  assert.deepEqual(probe.toolNames, ['list_issues']);

  const readCall = await store.callConnector('local-mcp', 'POST', '', 'list_issues', '{}', targets);
  assert.equal(readCall.ok, true);
  assert.equal(readCall.readOnly, true);

  const blockedWrite = await store.callConnector('local-mcp', 'POST', '', 'delete_repo', '{}', targets);
  assert.equal(blockedWrite.ok, false);
  assert.equal(blockedWrite.errorCode, 'CONNECTOR_WRITE_DISABLED');
});

test('LocalCouncilStore CRUD, $id matching, and 2-round council synthesis with transcript persistence', async t => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-council-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const shared = loadArkTS('@dda/workbench-shared');
  const { LocalCouncilStore } = loadArkTS('services/LocalCouncils');

  const store = new LocalCouncilStore({ filesDir });
  const custom = await store.createCouncil({
    id: 'harmony-review',
    name: '鸿蒙专项委员会',
    description: 'review ArkTS',
    source: 'user',
    enabled: true,
    matches: ['鸿蒙评审'],
    rounds: 2,
    experts: [
      { id: 'e1', name: 'ArkTS 专家', role: 'Lang', lens: 'strict typing' },
      { id: 'e2', name: '体验专家', role: 'UX', lens: 'usability' }
    ]
  });

  const all = await store.listAllCouncils();
  assert.ok(all.length >= 5);
  assert.equal(shared.matchTriggeredCouncil('请启动 $harmony-review 分析', all).id, custom.id);
  assert.equal(shared.matchTriggeredCouncil('来做一次鸿蒙评审', all).id, custom.id);

  let calls = 0;
  const tr = await store.conveneCouncil(custom, '设计定时任务面板', '', async (sys) => {
    calls++;
    return sys.includes('Chair') ? 'RECOMMEND_WITH_CAVEATS: 建议分步实施' : ('意见 #' + calls);
  });
  assert.equal(calls, 5); // 2 proposals + 2 critiques + 1 chair verdict
  assert.equal(tr.outcome, 'RECOMMEND_WITH_CAVEATS');
  const loaded = await store.readTranscript(tr.id);
  assert.equal(loaded.verdict, tr.verdict);
});

test('LocalSubagentManager runs in parallel and enforces allowedPathRoots isolation', async () => {
  const { LocalSubagentManager, normalizeAllowedPathRoots, isPathAllowedByRoots } = loadArkTS('services/LocalSubagents');
  const roots = normalizeAllowedPathRoots(['/src/app/index.ts']);
  assert.equal(isPathAllowedByRoots('/src/app/helper.ts', roots), true);
  assert.equal(isPathAllowedByRoots('/etc/secret.txt', roots), false);

  const mgr = new LocalSubagentManager();
  const res = await mgr.runParallel([
    { label: 'Reader-1', prompt: 'scan src', readOnly: true },
    { label: 'Reader-2', prompt: 'scan docs', readOnly: true }
  ], async (rec) => 'DONE:' + rec.label);
  assert.equal(res.length, 2);
  assert.ok(res.every(r => r.status === 'SUCCEEDED'));
  assert.match(mgr.integrate([]), /DONE:Reader-1/);
  assert.match(mgr.integrate([]), /DONE:Reader-2/);
});

test('LocalSubagentManager supports 6-way concurrency, DAG dependsOn, SKIPPED on upstream failure, blackboard, and multi-turn followup history', async () => {
  const { LocalSubagentManager } = loadArkTS('services/LocalSubagents');
  const mgr = new LocalSubagentManager();

  // 1) 6-way concurrency across 8 tasks
  let active = 0;
  let peak = 0;
  const wave = await mgr.runParallel(
    Array.from({ length: 8 }, (_, idx) => ({ id: 'w-' + (idx + 1), label: 'Worker-' + (idx + 1), role: 'researcher', prompt: 'scan ' + idx })),
    async (rec) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 35));
      active -= 1;
      return 'OK:' + rec.id;
    }
  );
  assert.equal(wave.length, 8);
  assert.ok(peak >= 5, `expected concurrency >= 5 on HarmonyOS LocalSubagentManager, got ${peak}`);

  // 2) DAG dependsOn + SKIPPED propagation
  let sawUpstream = false;
  const dag = await mgr.runParallel([
    { id: 'dep-ok', label: 'Scout OK', prompt: 'scout a' },
    { id: 'dep-fail', label: 'Scout Fail', prompt: 'scout b' },
    { id: 'child-ok', label: 'Synth', dependsOn: ['dep-ok'], prompt: 'synthesize' },
    { id: 'child-skip', label: 'Skip', dependsOn: ['dep-fail'], prompt: 'never run' }
  ], async (rec) => {
    if (rec.id === 'dep-fail') { throw new Error('UPSTREAM_BOOM'); }
    if (rec.id === 'dep-ok') {
      mgr.shareFinding(rec.id, rec.label, 'api', 'v2-contract');
      return 'SCOUT_FACT_OK';
    }
    if (rec.id === 'child-ok') {
      sawUpstream = rec.prompt.includes('SCOUT_FACT_OK') && rec.prompt.includes('<upstream_subagent_results>');
      return 'SYNTH_OK';
    }
    return 'UNEXPECTED';
  });
  const byId = new Map(dag.map(r => [r.id, r]));
  assert.equal(byId.get('child-ok').status, 'SUCCEEDED');
  assert.equal(sawUpstream, true);
  assert.equal(byId.get('child-skip').status, 'SKIPPED');
  assert.match(mgr.formatFindingsContext(), /v2-contract/);

  // 3) Multi-turn followup preserves structured messages[]
  const fu = await mgr.followup('child-ok', 'Refine summary', async (rec) => {
    assert.ok(rec.messages.length >= 3, 'followup must retain prior user+assistant messages');
    return 'REFINED_OK';
  });
  assert.equal(fu.status, 'SUCCEEDED');
  assert.equal(fu.output, 'REFINED_OK');
});

test('HarmonyOS LocalModelTransport subagents execute real scoped read/write tools and enforce allowedPathRoots', async t => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-hm-subtool-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');
  const workspace = new LocalWorkspace({ filesDir });
  await workspace.initialize();
  await workspace.createFile('/src/a.txt', 'ALPHA_CONTENT_99');
  await workspace.createFile('/secret/b.txt', 'SECRET_CONTENT');

  const sseText = (content) => 'data: ' + JSON.stringify({
    choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }]
  }) + '\n\ndata: [DONE]\n\n';
  const sseTool = (id, name, argsStr) => 'data: ' + JSON.stringify({
    choices: [{
      index: 0,
      delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: argsStr } }] },
      finish_reason: 'tool_calls'
    }]
  }) + '\n\ndata: [DONE]\n\n';

  let parentStep = 0;
  let subSawAlpha = false;
  let subWriteBlocked = false;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) { raw += chunk; }
    const body = JSON.parse(raw);
    const sys = body.messages[0]?.content ?? '';
    const toolMsgs = body.messages.filter(m => m.role === 'tool');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });

    if (sys.includes('scoped tool-enabled HarmonyOS subagent')) {
      // Verify recursion tools are stripped from subagent tool schema!
      const toolNames = (body.tools ?? []).map(tl => tl.function?.name);
      assert.ok(!toolNames.includes('subagent_run_parallel'));
      assert.ok(toolNames.includes('read_file'));
      if (sys.includes('ReaderSub')) {
        if (toolMsgs.length === 0) {
          res.end(sseTool('sr1', 'read_file', JSON.stringify({ path: '/src/a.txt' })));
          return;
        }
        subSawAlpha = toolMsgs.some(m => (m.content ?? '').includes('ALPHA_CONTENT_99'));
        res.end(sseText('READER_DONE'));
        return;
      }
      if (sys.includes('WriterSub')) {
        if (toolMsgs.length === 0) {
          res.end(sseTool('sw1', 'create_file', JSON.stringify({ path: '/secret/b.txt', content: 'HACK' })));
          return;
        }
        subWriteBlocked = toolMsgs.some(m => (m.content ?? '').includes('SUBAGENT_PATH_OUT_OF_SCOPE'));
        res.end(sseText('WRITER_BLOCKED_DONE'));
        return;
      }
    }

    parentStep += 1;
    if (parentStep === 1) {
      res.end(sseTool('p1', 'subagent_run_parallel', JSON.stringify({
        tasks: [
          { id: 'r1', label: 'ReaderSub', prompt: 'Read /src/a.txt', readOnly: true },
          { id: 'w1', label: 'WriterSub', prompt: 'Try write /secret/b.txt', readOnly: false, targetPaths: ['/src/a.txt'] }
        ]
      })));
      return;
    }
    res.end(sseText('PARENT_COMPLETE'));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    model: 'gpt-4o',
    apiKey: '',
    accessMode: 'FULL_ACCESS',
    maxHttpRetries: 0
  });
  await transport.connect(() => {});
  const thread = await transport.startThread();
  transport.prepareTurn([], '', []);
  await transport.sendTurn(thread, 'run parallel subagents');

  assert.equal(subSawAlpha, true, 'HarmonyOS subagent must execute real read_file tool');
  assert.equal(subWriteBlocked, true, 'HarmonyOS write subagent must enforce allowedPathRoots');
  assert.equal(await workspace.read('/secret/b.txt'), 'SECRET_CONTENT');
});
