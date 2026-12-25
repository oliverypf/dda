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
