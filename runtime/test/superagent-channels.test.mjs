import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getSuperagentTicket,
  saveSuperagentConfig
} from '../src/superagent-store.mjs';
import {
  drainSuperagentEffects
} from '../src/superagent-engine.mjs';
import {
  buildGithubIssueThreadKey,
  deliverSuperagentChannelReply,
  isSuperagentSelfComment,
  matchesExternalTriggerMention,
  pollGithubSuperagentTriggersOnce,
  pollSuperagentChannelsOnce
} from '../src/superagent-channels.mjs';
import {
  saveWechatBotSecret,
  updateWechatConfig
} from '../src/wechat-store.mjs';
import {
  saveConnectorsConfig,
  setConnectorSecret
} from '../src/connector-store.mjs';

const startMockServers = async (t) => {
  const wechatSent = [];
  let wechatUpdatesQueue = [];
  const wechatServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    if (req.url?.includes('getupdates')) {
      const msgs = wechatUpdatesQueue;
      wechatUpdatesQueue = [];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ret: 0, msgs, get_updates_buf: 'buf-1' }));
      return;
    }
    if (req.url?.includes('sendmessage')) {
      wechatSent.push(body.msg);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ret: 0 }));
      return;
    }
    if (req.url?.includes('getconfig')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ typing_ticket: 'tk-1' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ret: 0 }));
  });
  await new Promise((r) => wechatServer.listen(0, '127.0.0.1', r));
  t.after(() => wechatServer.close());

  const githubCommentsPosted = [];
  let githubIssues = [];
  let githubComments = [];
  const githubServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    if (req.method === 'POST' && /\/issues\/\d+\/comments$/u.test(req.url ?? '')) {
      githubCommentsPosted.push({ url: req.url, body: body.body });
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ id: 9999 + githubCommentsPosted.length, body: body.body }));
      return;
    }
    if (req.method === 'GET' && req.url?.includes('/issues/comments')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(githubComments));
      return;
    }
    if (req.method === 'GET' && req.url?.includes('/issues')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(githubIssues));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  await new Promise((r) => githubServer.listen(0, '127.0.0.1', r));
  t.after(() => githubServer.close());

  return {
    wechatUrl: `http://127.0.0.1:${wechatServer.address().port}`,
    githubUrl: `http://127.0.0.1:${githubServer.address().port}`,
    wechatSent,
    pushWechatMsgs: (msgs) => { wechatUpdatesQueue.push(...msgs); },
    githubCommentsPosted,
    setGithubIssues: (list) => { githubIssues = list; },
    setGithubComments: (list) => { githubComments = list; }
  };
};

test('WeChat iLink superagent mode routes new topics, passes follow-ups through, supports /new, and pushes Outbox replies', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-sa-ch-wx-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mock = await startMockServers(t);

  const dbPath = join(dir, 'superagent.sqlite');
  const saCfgPath = join(dir, 'superagent.json');
  const wxCfgPath = join(dir, 'wechat.json');
  const wxSecPath = join(dir, 'wechat-secrets.json');
  const wxStatePath = join(dir, 'wechat-state.json');

  await saveSuperagentConfig(saCfgPath, {
    maxConcurrentWorkers: 3,
    wechatBridge: { enabled: true, autoReply: true }
  });
  await updateWechatConfig({
    enabled: true,
    baseUrl: mock.wechatUrl,
    botId: 'bot@im.bot',
    ownerUserId: 'alice@im.wechat',
    threadMode: 'superagent',
    unboundProject: true
  }, wxCfgPath, { allowPrivateHostsForTest: true });
  await saveWechatBotSecret('wx-test-token', wxSecPath);

  // 1st message -> creates ticket and sends immediate receipt.
  mock.pushWechatMsgs([{
    message_id: 'm-1',
    from_user_id: 'alice@im.wechat',
    context_token: 'ctx-1',
    item_list: [{ type: 1, text_item: { text: '修复登录页样式' } }]
  }]);
  const p1 = await pollSuperagentChannelsOnce({
    dbPath, configPath: saCfgPath,
    wechatConfigPath: wxCfgPath, wechatSecretsPath: wxSecPath, wechatStatePath: wxStatePath,
    allowPrivateHostsForTest: true, offlineRouter: true
  });
  assert.equal(p1.wechat.routed.length, 1);
  assert.equal(p1.wechat.routed[0].route, 'SLOW_ROUTER');
  const ticketId1 = p1.wechat.routed[0].ticketId;
  assert.ok(ticketId1);
  assert.equal(mock.wechatSent.length, 1);
  assert.match(mock.wechatSent[0].item_list[0].text_item.text, /已受理并创建工单/u);

  // 2nd message in same topic -> Thread Pass-through (no Router call).
  mock.pushWechatMsgs([{
    message_id: 'm-2',
    from_user_id: 'alice@im.wechat',
    context_token: 'ctx-2',
    item_list: [{ type: 1, text_item: { text: '顺便调整移动端边距' } }]
  }]);
  const p2 = await pollSuperagentChannelsOnce({
    dbPath, configPath: saCfgPath,
    wechatConfigPath: wxCfgPath, wechatSecretsPath: wxSecPath, wechatStatePath: wxStatePath,
    allowPrivateHostsForTest: true, offlineRouter: true
  });
  assert.equal(p2.wechat.routed[0].route, 'THREAD_PASSTHROUGH');
  assert.equal(p2.wechat.routed[0].ticketId, ticketId1);

  // Updated context token persisted onto ticket channelMeta.
  assert.equal(getSuperagentTicket(dbPath, ticketId1).channelMeta.wechatContextToken, 'ctx-2');

  // /new message -> creates second independent ticket!
  mock.pushWechatMsgs([{
    message_id: 'm-3',
    from_user_id: 'alice@im.wechat',
    context_token: 'ctx-3',
    item_list: [{ type: 1, text_item: { text: '/new 重构缓存层' } }]
  }]);
  const p3 = await pollSuperagentChannelsOnce({
    dbPath, configPath: saCfgPath,
    wechatConfigPath: wxCfgPath, wechatSecretsPath: wxSecPath, wechatStatePath: wxStatePath,
    allowPrivateHostsForTest: true, offlineRouter: true
  });
  assert.equal(p3.wechat.routed[0].route, 'SLOW_ROUTER');
  assert.notEqual(p3.wechat.routed[0].ticketId, ticketId1);

  // Drain workers -> completion enqueues EMIT_CHANNEL_REPLY -> next drain delivers to WeChat!
  await drainSuperagentEffects({
    dbPath, configPath: saCfgPath,
    workerExecutor: async ({ ticket }) => ({ ok: true, summary: `完成 ${ticket.ticketId}` }),
    channelReplyDeliverer: (payload) => deliverSuperagentChannelReply(payload, {
      configPath: saCfgPath,
      wechatConfigPath: wxCfgPath, wechatSecretsPath: wxSecPath, wechatStatePath: wxStatePath,
      allowPrivateHostsForTest: true
    })
  });
  await drainSuperagentEffects({
    dbPath, configPath: saCfgPath,
    channelReplyDeliverer: (payload) => deliverSuperagentChannelReply(payload, {
      configPath: saCfgPath,
      wechatConfigPath: wxCfgPath, wechatSecretsPath: wxSecPath, wechatStatePath: wxStatePath,
      allowPrivateHostsForTest: true
    })
  });

  const texts = mock.wechatSent.map((m) => m.item_list[0].text_item.text);
  assert.ok(texts.some((txt) => txt.includes(`完成 ${ticketId1}`)), `expected completion push in: ${texts.join(' | ')}`);
});

test('GitHub Issues/PR comments enforce mention gate, thread pass-through without mention, and anti-loop comment marker', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-sa-ch-gh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mock = await startMockServers(t);

  assert.equal(matchesExternalTriggerMention('just chatting', '@dda', false), false);
  assert.equal(matchesExternalTriggerMention('please @dda fix this', '@dda', false), true);
  assert.equal(matchesExternalTriggerMention('follow up without mention', '@dda', true), true);
  assert.equal(isSuperagentSelfComment('<!-- dda-superagent -->\nreply'), true);

  const dbPath = join(dir, 'superagent.sqlite');
  const saCfgPath = join(dir, 'superagent.json');
  const connCfgPath = join(dir, 'connectors.json');
  const connSecPath = join(dir, 'connector-secrets.json');

  await saveSuperagentConfig(saCfgPath, {
    githubBridge: {
      enabled: true,
      connectorId: 'gh-test',
      repos: ['acme/demo'],
      triggerMention: '@dda',
      pollIssues: true,
      pollComments: true,
      autoComment: true
    }
  });
  await writeFile(connCfgPath, JSON.stringify({
    schemaVersion: '1.0',
    connectors: [{
      id: 'gh-test',
      name: 'GitHub Test',
      description: 'mock',
      type: 'github',
      enabled: true,
      allowWrite: true,
      baseUrl: mock.githubUrl,
      auth: { type: 'bearer', secretRef: 'store:gh-token' },
      defaultOwner: 'acme',
      defaultRepo: 'demo'
    }]
  }), 'utf8');
  await setConnectorSecret('gh-token', 'ghp_mock_secret_123', connSecPath);

  // Issue #10 without mention -> ignored; Issue #11 with @dda -> accepted!
  mock.setGithubIssues([
    { number: 10, title: 'General discussion', body: 'no mention here', updated_at: '2026-12-26T10:00:00Z', user: { login: 'bob' } },
    { number: 11, title: 'Bug report', body: '@dda please fix null crash', updated_at: '2026-12-26T10:01:00Z', user: { login: 'alice' } }
  ]);
  const r1 = await pollGithubSuperagentTriggersOnce({
    dbPath, configPath: saCfgPath,
    connectorsConfigPath: connCfgPath, connectorSecretsPath: connSecPath,
    allowPrivateHostsForTest: true, offlineRouter: true
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.ignored, 1);
  assert.equal(r1.ingested.length, 1);
  assert.equal(r1.ingested[0].issueNumber, 11);
  const ticketId = r1.ingested[0].ticketId;
  assert.equal(getSuperagentTicket(dbPath, ticketId).threadKey, buildGithubIssueThreadKey('acme', 'demo', 11));

  // Follow-up comment on Issue #11 WITHOUT @dda -> passes straight through!
  // Plus a self-comment carrying <!-- dda-superagent --> -> skipped completely!
  mock.setGithubComments([
    { id: 201, issue_url: `${mock.githubUrl}/repos/acme/demo/issues/11`, body: 'Please also cover empty arrays', updated_at: '2026-12-26T10:02:00Z', user: { login: 'alice' } },
    { id: 202, issue_url: `${mock.githubUrl}/repos/acme/demo/issues/11`, body: '<!-- dda-superagent -->\n[SuperAgent · 已完成] self echo', updated_at: '2026-12-26T10:03:00Z', user: { login: 'bot' } }
  ]);
  const r2 = await pollGithubSuperagentTriggersOnce({
    dbPath, configPath: saCfgPath,
    connectorsConfigPath: connCfgPath, connectorSecretsPath: connSecPath,
    allowPrivateHostsForTest: true, offlineRouter: true
  });
  assert.equal(r2.ingested.length, 1);
  assert.equal(r2.ingested[0].route, 'THREAD_PASSTHROUGH');
  assert.equal(r2.ingested[0].commentId, 201);

  // Execute worker and deliver GitHub comment reply.
  await drainSuperagentEffects({
    dbPath, configPath: saCfgPath,
    workerExecutor: async () => ({ ok: true, summary: 'Fixed null crash & added empty array check.' })
  });
  await drainSuperagentEffects({
    dbPath, configPath: saCfgPath,
    channelReplyDeliverer: (payload) => deliverSuperagentChannelReply(payload, {
      configPath: saCfgPath,
      connectorsConfigPath: connCfgPath, connectorSecretsPath: connSecPath,
      allowPrivateHostsForTest: true
    })
  });
  assert.equal(mock.githubCommentsPosted.length, 1);
  assert.match(mock.githubCommentsPosted[0].url, /\/issues\/11\/comments$/u);
  assert.match(mock.githubCommentsPosted[0].body, /<!-- dda-superagent -->/u);
  assert.match(mock.githubCommentsPosted[0].body, /Fixed null crash/u);
});
