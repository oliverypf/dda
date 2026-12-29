import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encodeQrMatrix, renderQrSvg, renderQrTerminal } from '../src/wechat-qrcode.mjs';
import {
  claimWechatPollerLease,
  loadWechatConfig,
  loadWechatState,
  releaseWechatPollerLease,
  saveWechatBotSecret,
  saveWechatConfig,
  saveWechatState
} from '../src/wechat-store.mjs';
import {
  decryptWechatMediaAes128Ecb,
  fetchWechatBotQrCode,
  generateWechatUinHeader,
  pollWechatBotQrStatus,
  sendWechatImage,
  sendWechatText,
  splitWechatReplyChunks
} from '../src/wechat-ilink.mjs';
import { resolveGovernedWechatImage } from '../src/wechat-image.mjs';
import { completeWechatReply, pollWechatOnce, spawnWechatTaskSubprocess } from '../src/wechat-tools.mjs';
import { createWechatRemoteCoordinator } from '../src/wechat-remote-auth.mjs';
import { writeFile } from 'node:fs/promises';
import { loadAndCreateConnectorHost } from '../src/connector-host.mjs';
import { ToolRegistry } from '../src/tool-registry.mjs';
import { dispatchHostCommand } from '../src/host/command-dispatcher.mjs';

async function createTempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dda-wechat-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function startMockIlinkServer(t, handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body
    });
    const out = await handler(req, body, requests);
    res.writeHead(out.status ?? 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out.body ?? {}));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    requests
  };
}

test('wechat-qrcode encodes matrix, terminal half-blocks, and compact inline SVG', () => {
  const url = 'https://ilinkai.weixin.qq.com/ilink/bot/qrcode?token=abcdef1234567890';
  const matrix = encodeQrMatrix(url);
  assert.ok(matrix.length >= 25 && (matrix.length - 17) % 4 === 0);
  // Check top-left finder pattern dark/light/dark ring.
  assert.equal(matrix[0][0], true);
  assert.equal(matrix[1][1], false);
  assert.equal(matrix[3][3], true);
  assert.equal(matrix[matrix.length - 8][8], true); // dark module

  const svg = renderQrSvg(url, { size: 200, margin: 2 });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /<path d="M/);

  const term = renderQrTerminal(url, { margin: 2 });
  assert.ok(term.includes('\n'));
  assert.ok(term.includes('█') || term.includes('▀') || term.includes('▄'));
});

test('wechat-store isolates botToken, rejects inline secrets, and enforces poller lease exclusivity', async (t) => {
  const dir = await createTempDir(t);
  const configPath = join(dir, 'wechat.json');
  const secretsPath = join(dir, 'wechat-secrets.json');
  const statePath = join(dir, 'wechat-state.json');

  await assert.rejects(
    () => saveWechatConfig({ botToken: 'secret-inline' }, configPath, { allowPrivateHostsForTest: true }),
    /WECHAT_SECRET_INLINE_FORBIDDEN/
  );

  await saveWechatBotSecret('wx-secret-token-9999', secretsPath);
  await saveWechatConfig({
    enabled: true,
    baseUrl: 'https://ilinkai.weixin.qq.com',
    ownerUserId: 'owner@im.wechat'
  }, configPath);

  const cfgText = await readFile(configPath, 'utf8');
  assert.ok(!cfgText.includes('wx-secret-token-9999'));
  if (process.platform !== 'win32') {
    const info = await stat(secretsPath);
    assert.equal(info.mode & 0o777, 0o600);
  }

  // First poller acquires lease; competing pid cannot steal it.
  const first = await claimWechatPollerLease({ statePath, owner: 'cli-daemon', pid: process.pid, ttlMs: 30_000 });
  assert.equal(first.acquired, true);
  const competing = await claimWechatPollerLease({ statePath, owner: 'desktop', pid: process.pid + 1, ttlMs: 30_000 });
  // Only blocked when pid is alive; use current pid with different owner to simulate live conflict.
  const conflict = await claimWechatPollerLease({ statePath, owner: 'desktop', pid: process.pid, ttlMs: 30_000 });
  assert.equal(conflict.acquired, false);
  assert.equal(conflict.holder.owner, 'cli-daemon');
  assert.equal(typeof competing.acquired, 'boolean');

  const released = await releaseWechatPollerLease({ statePath, owner: 'cli-daemon', pid: process.pid });
  assert.equal(released.released, true);
  const after = await claimWechatPollerLease({ statePath, owner: 'desktop', pid: process.pid, ttlMs: 30_000 });
  assert.equal(after.acquired, true);
});

test('wechat-ilink QR flow, X-WECHAT-UIN header, chunking, and secret redaction', async (t) => {
  const uin = generateWechatUinHeader();
  const decoded = Buffer.from(uin, 'base64').toString('utf8');
  assert.match(decoded, /^\d+$/);

  const mock = await startMockIlinkServer(t, async (req) => {
    if (req.url.startsWith('/ilink/bot/get_bot_qrcode')) {
      return { body: { qrcode: 'qr-abc', qrcode_img_content: 'https://ilinkai.weixin.qq.com/qr/abc' } };
    }
    if (req.url.startsWith('/ilink/bot/get_qrcode_status')) {
      return {
        body: {
          status: 'confirmed',
          bot_token: 'tok-live-secret-1234',
          ilink_bot_id: 'bot-1@im.bot',
          ilink_user_id: 'owner@im.wechat'
        }
      };
    }
    if (req.url === '/ilink/bot/sendmessage') {
      return { body: { ret: 0 } };
    }
    return { status: 404, body: {} };
  });

  const qr = await fetchWechatBotQrCode({ baseUrl: mock.baseUrl, allowPrivateHostsForTest: true });
  assert.equal(qr.qrcode, 'qr-abc');
  assert.equal(mock.requests[0].headers['ilink-app-clientversion'], '1');

  const status = await pollWechatBotQrStatus({ baseUrl: mock.baseUrl, qrcode: 'qr-abc', allowPrivateHostsForTest: true });
  assert.equal(status.status, 'confirmed');
  assert.equal(status.botToken, 'tok-live-secret-1234');

  const longText = `${'段落内容。'.repeat(20)}\n\n${'第二段内容。'.repeat(20)}`;
  const chunks = splitWechatReplyChunks(longText, 90, 3);
  assert.ok(chunks.length >= 2 && chunks.length <= 3);

  const sendRes = await sendWechatText({
    baseUrl: mock.baseUrl,
    botToken: 'tok-live-secret-1234',
    toUserId: 'owner@im.wechat',
    contextToken: 'ctx-001',
    text: '泄露测试 tok-live-secret-1234 完成',
    allowPrivateHostsForTest: true
  });
  assert.equal(sendRes.ok, true);
  assert.equal(sendRes.sentChunks, 1);

  const sendReq = mock.requests.find((r) => r.url === '/ilink/bot/sendmessage');
  assert.equal(sendReq.headers.authorizationtype, 'ilink_bot_token');
  assert.equal(sendReq.headers.authorization, 'Bearer tok-live-secret-1234');
  assert.ok(sendReq.headers['x-wechat-uin']);
  assert.equal(sendReq.body.msg.context_token, 'ctx-001');
  assert.ok(!sendReq.body.msg.item_list[0].text_item.text.includes('tok-live-secret-1234'));
  assert.ok(sendReq.body.msg.item_list[0].text_item.text.includes('[REDACTED]'));
});

test('pollWechatOnce handles allowlist, dedup, slash commands, cursor advance, reply, and errcode -14 expiry', async (t) => {
  const dir = await createTempDir(t);
  const configPath = join(dir, 'wechat.json');
  const secretsPath = join(dir, 'wechat-secrets.json');
  const statePath = join(dir, 'wechat-state.json');

  let pollCount = 0;
  const mock = await startMockIlinkServer(t, async (req, body) => {
    if (req.url === '/ilink/bot/getupdates') {
      pollCount += 1;
      if (pollCount === 1) {
        return {
          body: {
            ret: 0,
            get_updates_buf: 'cursor-1',
            msgs: [
              // Stranger -> rejected
              { message_id: 'm0', from_user_id: 'stranger@im.wechat', context_token: 'ctx-s', item_list: [{ type: 1, text_item: { text: 'steal files' } }] },
              // Owner /help -> immediate reply
              { message_id: 'm1', from_user_id: 'owner@im.wechat', context_token: 'ctx-1', item_list: [{ type: 1, text_item: { text: '/help' } }] },
              // Owner task -> returned in inbound
              { message_id: 'm2', from_user_id: 'owner@im.wechat', context_token: 'ctx-2', item_list: [{ type: 1, text_item: { text: '检查构建状态' } }] },
              // Duplicate message id -> ignored
              { message_id: 'm2', from_user_id: 'owner@im.wechat', context_token: 'ctx-2', item_list: [{ type: 1, text_item: { text: '检查构建状态' } }] }
            ]
          }
        };
      }
      if (pollCount === 2) {
        assert.equal(body.get_updates_buf, 'cursor-1');
        return {
          body: {
            ret: 0,
            get_updates_buf: 'cursor-2',
            msgs: [
              { message_id: 'm3', from_user_id: 'owner@im.wechat', context_token: 'ctx-3', item_list: [{ type: 1, text_item: { text: '/new 分析新需求' } }] }
            ]
          }
        };
      }
      return { body: { errcode: -14, errmsg: 'token expired' } };
    }
    if (req.url === '/ilink/bot/getconfig') return { body: { ret: 0, typing_ticket: 'ticket-abc' } };
    if (req.url === '/ilink/bot/sendtyping') return { body: { ret: 0 } };
    if (req.url === '/ilink/bot/sendmessage') return { body: { ret: 0 } };
    return { status: 404, body: {} };
  });

  await saveWechatBotSecret('tok-owner-secret', secretsPath);
  await saveWechatConfig({
    enabled: true,
    baseUrl: mock.baseUrl,
    botId: 'bot@im.bot',
    ownerUserId: 'owner@im.wechat',
    threadMode: 'reuse_thread',
    workspacePath: '/repo/demo',
    unboundProject: false
  }, configPath, { allowPrivateHostsForTest: true });

  const p1 = await pollWechatOnce({
    configPath,
    secretsPath,
    statePath,
    pollerOwner: 'desktop',
    allowPrivateHostsForTest: true
  });
  assert.equal(p1.ok, true);
  assert.equal(p1.inbound.length, 1);
  assert.equal(p1.inbound[0].prompt, '检查构建状态');
  assert.equal(p1.inbound[0].workspacePath, '/repo/demo');

  const helpSend = mock.requests.find((r) => r.url === '/ilink/bot/sendmessage');
  assert.match(helpSend.body.msg.item_list[0].text_item.text, /DDA 微信助手指令说明/);

  const stateAfterP1 = await loadWechatState(statePath);
  assert.equal(stateAfterP1.getUpdatesBuf, 'cursor-1');
  assert.ok(stateAfterP1.recentMessages.some((m) => m.status === 'REJECTED' && m.userId === 'stranger@im.wechat'));

  const rep = await completeWechatReply({
    configPath,
    secretsPath,
    statePath,
    toUserId: 'owner@im.wechat',
    contextToken: 'ctx-2',
    text: '构建已通过！',
    threadId: 'thread-alpha',
    runId: 'run-alpha',
    allowPrivateHostsForTest: true
  });
  assert.equal(rep.ok, true);
  assert.equal(rep.state.userSessions['owner@im.wechat'].threadId, 'thread-alpha');

  // `/new 分析新需求` resets threadId before queueing task.
  const p2 = await pollWechatOnce({
    configPath,
    secretsPath,
    statePath,
    pollerOwner: 'desktop',
    allowPrivateHostsForTest: true
  });
  assert.equal(p2.ok, true);
  assert.equal(p2.inbound.length, 1);
  assert.equal(p2.inbound[0].prompt, '分析新需求');
  assert.equal(p2.inbound[0].threadId, undefined);

  // errcode -14 marks tokenExpired and stops tight polling.
  const p3 = await pollWechatOnce({
    configPath,
    secretsPath,
    statePath,
    pollerOwner: 'desktop',
    allowPrivateHostsForTest: true
  });
  assert.equal(p3.ok, false);
  assert.equal(p3.error, 'WECHAT_TOKEN_EXPIRED');
  assert.equal(p3.state.tokenExpired, true);

  // In-process host command dispatch rejects loopback baseUrl (SSRF guard) and succeeds on public baseUrl.
  const cfgCheck = await loadWechatConfig(configPath, { allowPrivateHostsForTest: true });
  assert.equal(cfgCheck.ownerUserId, 'owner@im.wechat');
  const blockedOut = await dispatchHostCommand('wechat', { args: ['status', '--wechat-config', configPath] });
  assert.equal(blockedOut.ok, false);
  assert.match(blockedOut.error, /WECHAT_URL_FORBIDDEN/);

  const pubDir = await createTempDir(t);
  const pubConfigPath = join(pubDir, 'wechat.json');
  const pubSecretsPath = join(pubDir, 'wechat-secrets.json');
  await saveWechatBotSecret('tok-pub-secret', pubSecretsPath);
  await saveWechatConfig({
    enabled: true,
    baseUrl: 'https://ilinkai.weixin.qq.com',
    botId: 'bot@im.bot',
    ownerUserId: 'owner@im.wechat'
  }, pubConfigPath);
  const statusOut = await dispatchHostCommand('wechat', { args: ['status', '--wechat-config', pubConfigPath] });
  assert.equal(statusOut.ok, true);
  assert.equal(statusOut.config.ownerUserId, 'owner@im.wechat');
  assert.equal(statusOut.state.bound, true);
  // Confirm state file persists cleanly across load/save.
  await saveWechatState(stateAfterP1, statePath);
});

test('ConnectorHost exposes connector.wechat.status and lease-gated connector.wechat.send_message', async (t) => {
  const dir = await createTempDir(t);
  const connectorsPath = join(dir, 'connectors.json');
  const connectorSecretsPath = join(dir, 'connector-secrets.json');
  const wechatConfigPath = join(dir, 'wechat.json');
  const wechatSecretsPath = join(dir, 'wechat-secrets.json');
  const wechatStatePath = join(dir, 'wechat-state.json');

  const sent = [];
  const mock = await startMockIlinkServer(t, async (req, body) => {
    if (req.url === '/ilink/bot/sendmessage') {
      sent.push(body);
      return { body: { ret: 0 } };
    }
    return { status: 404, body: {} };
  });

  await saveWechatBotSecret('tok-conn-secret', wechatSecretsPath);
  await saveWechatConfig({
    enabled: true,
    allowWrite: true,
    baseUrl: mock.baseUrl,
    botId: 'bot@im.bot',
    ownerUserId: 'owner@im.wechat',
    allowedUsers: ['friend@im.wechat']
  }, wechatConfigPath, { allowPrivateHostsForTest: true });
  await saveWechatState({
    schemaVersion: '1.0',
    getUpdatesBuf: '',
    seenMessageKeys: [],
    userSessions: {
      'owner@im.wechat': { lastContextToken: 'ctx-owner-1', updatedAtMs: Date.now() }
    },
    tokenExpired: false,
    lastPollAtMs: null,
    lastError: '',
    activePoller: null,
    recentMessages: []
  }, wechatStatePath);

  // 1) Read-only status works without lease; send_message requires lease & allowlist.
  const host = await loadAndCreateConnectorHost({
    configPath: connectorsPath,
    secretsPath: connectorSecretsPath,
    wechatConfigPath,
    wechatSecretsPath,
    wechatStatePath,
    allowPrivateHostsForTest: true
  });
  const registry = new ToolRegistry({ allowSideEffects: true });
  const leaseRequests = [];
  const connected = await host.connectAndRegister(registry, {
    leaseProvider: async ({ request }) => {
      leaseRequests.push(request);
      return { leaseId: 'lease-wx-1' };
    }
  });
  assert.equal(connected.statuses.length, 1);
  assert.equal(connected.statuses[0].id, 'wechat');
  assert.equal(connected.statuses[0].type, 'wechat');
  assert.equal(connected.statuses[0].state, 'READY', connected.statuses[0].error);
  assert.equal(registry.has('connector.list'), true);
  assert.equal(registry.has('connector.wechat.status'), true);
  assert.equal(registry.has('connector.wechat.send_message'), true);

  const statusRes = await registry.invoke('connector.wechat.status', {});
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.hasActiveContext, true);
  assert.equal(leaseRequests.length, 0);

  // Unauthorized recipient is blocked BEFORE lease request.
  const blocked = await registry.invoke('connector.wechat.send_message', { toUserId: 'stranger@im.wechat', text: 'secret' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errorCode, 'WECHAT_RECIPIENT_FORBIDDEN');
  assert.equal(leaseRequests.length, 0);

  // Authorized owner recipient obtains lease and sends message.
  const sentRes = await registry.invoke('connector.wechat.send_message', { text: '定时任务报告：一切正常' });
  assert.equal(sentRes.ok, true);
  assert.equal(sentRes.toUserId, 'owner@im.wechat');
  assert.equal(leaseRequests.length, 1);
  assert.equal(leaseRequests[0].connectorId, 'wechat');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].msg.context_token, 'ctx-owner-1');

  // 2) Without lease provider, write fails closed with LEASE_REQUIRED.
  const noLeaseRegistry = new ToolRegistry({ allowSideEffects: true });
  const hostNoLease = await loadAndCreateConnectorHost({
    configPath: connectorsPath,
    secretsPath: connectorSecretsPath,
    wechatConfigPath,
    wechatSecretsPath,
    wechatStatePath,
    allowPrivateHostsForTest: true
  });
  await hostNoLease.connectAndRegister(noLeaseRegistry, {});
  await assert.rejects(
    () => noLeaseRegistry.invoke('connector.wechat.send_message', { text: 'should fail' }),
    /LEASE_REQUIRED/
  );

  // 3) When allowWrite is false, send_message is hidden.
  await saveWechatConfig({
    enabled: true,
    allowWrite: false,
    baseUrl: mock.baseUrl,
    botId: 'bot@im.bot',
    ownerUserId: 'owner@im.wechat'
  }, wechatConfigPath, { allowPrivateHostsForTest: true });
  const roRegistry = new ToolRegistry();
  const roHost = await loadAndCreateConnectorHost({
    configPath: connectorsPath,
    secretsPath: connectorSecretsPath,
    wechatConfigPath,
    wechatSecretsPath,
    wechatStatePath,
    allowPrivateHostsForTest: true
  });
  await roHost.connectAndRegister(roRegistry, {});
  assert.equal(roRegistry.has('connector.wechat.status'), true);
  assert.equal(roRegistry.has('connector.wechat.send_message'), false);
});

test('wechat-remote-auth handles clarification, approval, danger confirmation, preview block, and interactive daemon subprocess roundtrip', async (t) => {
  const dir = await createTempDir(t);
  const coord = createWechatRemoteCoordinator({ now: () => 10_000 });

  // Clarification -> pick option 1.
  const cEntry = coord.registerPrompt('clarification', {
    requestId: 'clarify-rt-1',
    question: '是否改用文字发送版式？',
    options: [
      { optionId: 'option-1', label: '用文字发送（推荐）' },
      { optionId: 'option-2', label: '暂不发送' }
    ]
  }, { targetUserId: 'owner@im.wechat', taskTitle: '手抄报' });
  const cRes = coord.handleInbound('owner@im.wechat', '1');
  assert.equal(cRes.decision.action, 'CLARIFY');
  assert.equal(cRes.decision.selectedOptionId, 'option-1');
  assert.equal(cRes.entry?.prompt.requestId, cEntry.prompt.requestId);
  coord.resolveRequest('clarify-rt-1');

  // Danger approval requires explicit confirmation with short code.
  const dEntry = coord.registerPrompt('approval', {
    requestId: 'approval-rt-danger',
    capability: 'shell.execute',
    command: 'rm -rf dist',
    commandPreview: JSON.stringify({ command: 'rm', args: ['-rf', 'dist'], cwd: '.' }),
    reviewKind: 'DANGER',
    reasonCodes: ['DANGEROUS_RECURSIVE_DELETE'],
    requestDigest: 'sha256:danger-1'
  }, { targetUserId: 'owner@im.wechat', taskTitle: '清理' });
  assert.equal(coord.handleInbound('owner@im.wechat', '批准').decision.action, 'NEED_DANGER_CONFIRM');
  const confirmed = coord.handleInbound('owner@im.wechat', `确认批准 ${dEntry.prompt.shortCode}`);
  assert.equal(confirmed.decision.action, 'APPROVE');
  assert.equal(confirmed.decision.approved, true);
  coord.resolveRequest('approval-rt-danger');

  // Preview truncation blocks approval.
  coord.registerPrompt('approval', {
    requestId: 'approval-rt-trunc',
    capability: 'file.write',
    path: 'big.md',
    filePreview: 'cut...',
    filePreviewTruncated: true,
    requestDigest: 'sha256:trunc-1'
  }, { targetUserId: 'owner@im.wechat', taskTitle: '写文件' });
  assert.equal(coord.handleInbound('owner@im.wechat', '批准').decision.action, 'BLOCKED_PREVIEW');
  coord.resolveRequest('approval-rt-trunc');

  // Complete interactive subprocess roundtrip: clarification -> approval -> success.
  const fakeRuntime = join(dir, 'fake-runtime.mjs');
  await writeFile(fakeRuntime, `
    import { createInterface } from 'node:readline';
    const rl = createInterface({ input: process.stdin });
    const emit = (kind, payload) => {
      process.stdout.write(JSON.stringify({ type: 'runtime_event', schemaVersion: '1.0', runId: 'run-e2e', sequence: 1, emittedAtMs: Date.now(), kind, payload }) + '\\n');
    };
    emit('clarification.requested', { requestId: 'c-e2e', question: '发文字要点吗？', options: [{ optionId: 'option-1', label: '发文字要点' }] });
    rl.on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.type === 'clarification_response' && msg.selectedOptionId === 'option-1') {
        emit('clarification.resolved', { requestId: 'c-e2e', state: 'ANSWERED' });
        emit('approval.requested', { requestId: 'a-e2e', capability: 'network.request', connectorId: 'wechat', connectorTool: 'send_message', method: 'POST', host: 'ilinkai.weixin.qq.com', path: '/ilink/bot/sendmessage', requestDigest: 'sha256:e2e-ok', reasonCodes: ['CONNECTOR_SIDE_EFFECT_APPROVAL_REQUIRED'] });
      } else if (msg.type === 'approval_response' && msg.approved === true && msg.displayedDigest === 'sha256:e2e-ok') {
        emit('approval.resolved', { requestId: 'a-e2e', state: 'APPROVED' });
        process.stdout.write(JSON.stringify({ ok: true, runId: 'run-e2e', threadId: 't-e2e', text: '已按你的选择发到微信。' }) + '\\n');
        rl.close();
        process.exit(0);
      }
    });
  `, 'utf8');

  const liveCoord = createWechatRemoteCoordinator();
  const seenEvents = [];
  const outcome = await spawnWechatTaskSubprocess(
    { prompt: '把图片发到微信', unboundProject: true },
    {
      runtimeEntry: fakeRuntime,
      onEvent: (event, { sendControl }) => {
        seenEvents.push(event.kind);
        if (event.kind === 'clarification.requested') {
          liveCoord.registerPrompt('clarification', event.payload, { targetUserId: 'owner@im.wechat' });
          const r = liveCoord.handleInbound('owner@im.wechat', '1');
          assert.equal(r.decision.action, 'CLARIFY');
          sendControl({ type: 'clarification_response', requestId: r.decision.requestId, answer: r.decision.answer, selectedOptionId: r.decision.selectedOptionId });
          liveCoord.resolveRequest(r.decision.requestId);
        } else if (event.kind === 'approval.requested') {
          const entry = liveCoord.registerPrompt('approval', event.payload, { targetUserId: 'owner@im.wechat' });
          const r = liveCoord.handleInbound('owner@im.wechat', '批准');
          assert.equal(r.decision.action, 'APPROVE');
          sendControl({ type: 'approval_response', requestId: r.decision.requestId, approved: true, displayedDigest: entry.prompt.requestDigest });
          liveCoord.resolveRequest(r.decision.requestId);
        }
      }
    }
  );
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(outcome.text, '已按你的选择发到微信。');
  assert.deepEqual(seenEvents, ['clarification.requested', 'clarification.resolved', 'approval.requested', 'approval.resolved']);
});

const TINY_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

test('sendWechatImage encrypts with AES-128-ECB, uploads to CDN, and sends image_item with caption', async (t) => {
  let capturedUploadMeta;
  let capturedCipherBytes;
  let capturedSendMessages = [];

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBuf = Buffer.concat(chunks);

    if (req.url === '/ilink/bot/getuploadurl') {
      capturedUploadMeta = JSON.parse(rawBuf.toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ret: 0,
        upload_full_url: `http://127.0.0.1:${server.address().port}/c2c/upload?filekey=${capturedUploadMeta.filekey}`
      }));
      return;
    }
    if (req.url.startsWith('/c2c/upload')) {
      capturedCipherBytes = rawBuf;
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'x-encrypted-param': 'enc-param-xyz-123'
      });
      res.end('');
      return;
    }
    if (req.url === '/ilink/bot/sendmessage') {
      capturedSendMessages.push(JSON.parse(rawBuf.toString('utf8')));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ret: 0 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const res = await sendWechatImage({
    baseUrl,
    cdnBaseUrl: baseUrl,
    botToken: 'tok-img-secret',
    toUserId: 'owner@im.wechat',
    contextToken: 'ctx-img-1',
    imageBytes: TINY_PNG_BYTES,
    caption: '手抄报示意图',
    allowPrivateHostsForTest: true
  });

  assert.equal(res.ok, true);
  assert.equal(res.format, 'png');
  assert.equal(res.sentImages, 1);
  assert.equal(res.sentChunks, 1);
  assert.equal(capturedUploadMeta.media_type, 1);
  assert.equal(capturedUploadMeta.rawsize, TINY_PNG_BYTES.length);
  assert.equal(capturedUploadMeta.no_need_thumb, true);
  assert.equal(capturedUploadMeta.filesize, capturedCipherBytes.length);

  // Decrypt uploaded bytes and verify exact byte-for-byte equality.
  const keyBuf = Buffer.from(capturedUploadMeta.aeskey, 'hex');
  const decrypted = decryptWechatMediaAes128Ecb(capturedCipherBytes, keyBuf);
  assert.deepEqual(decrypted, TINY_PNG_BYTES);

  // First sendmessage is type 2 image_item with base64(ascii hex key); second is caption text.
  assert.equal(capturedSendMessages.length, 2);
  const imgItem = capturedSendMessages[0].msg.item_list[0];
  assert.equal(imgItem.type, 2);
  assert.equal(imgItem.image_item.media.encrypt_query_param, 'enc-param-xyz-123');
  assert.equal(imgItem.image_item.media.encrypt_type, 1);
  assert.equal(imgItem.image_item.media.aes_key, Buffer.from(capturedUploadMeta.aeskey, 'utf8').toString('base64'));
  assert.equal(imgItem.image_item.mid_size, capturedCipherBytes.length);
  assert.equal(capturedSendMessages[1].msg.item_list[0].type, 1);
  assert.equal(capturedSendMessages[1].msg.item_list[0].text_item.text, '手抄报示意图');
});

test('ConnectorHost connector.wechat.send_image validates magic bytes, falls back to sibling PNG for SVG, and respects lease', async (t) => {
  const dir = await createTempDir(t);
  const connectorsPath = join(dir, 'connectors.json');
  const connectorSecretsPath = join(dir, 'connector-secrets.json');
  const wechatConfigPath = join(dir, 'wechat.json');
  const wechatSecretsPath = join(dir, 'wechat-secrets.json');
  const wechatStatePath = join(dir, 'wechat-state.json');

  const pngPath = join(dir, 'layout.png');
  const fakePngPath = join(dir, 'fake.png');
  const svgPath = join(dir, 'diagram.svg');
  const siblingPngPath = join(dir, 'diagram.png');
  await writeFile(pngPath, TINY_PNG_BYTES);
  await writeFile(fakePngPath, 'not a real png secret=123');
  await writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100"/></svg>');
  await writeFile(siblingPngPath, TINY_PNG_BYTES);

  // Verify SVG fallback helper when rasterizer returns null.
  const svgResolved = await resolveGovernedWechatImage({
    imagePath: svgPath,
    workspaceRoot: dir,
    rasterizeImpl: async () => null
  });
  assert.equal(svgResolved.format, 'png');
  assert.equal(svgResolved.rasterizedFromSvg, true);
  assert.deepEqual(svgResolved.bytes, TINY_PNG_BYTES);

  const sentMsgs = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBuf = Buffer.concat(chunks);
    if (req.url === '/ilink/bot/getuploadurl') {
      const body = JSON.parse(rawBuf.toString('utf8'));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ret: 0, upload_full_url: `http://127.0.0.1:${server.address().port}/c2c/upload?fk=${body.filekey}` }));
      return;
    }
    if (req.url.startsWith('/c2c/upload')) {
      res.writeHead(200, { 'x-encrypted-param': 'enc-conn-1' });
      res.end('');
      return;
    }
    if (req.url === '/ilink/bot/sendmessage') {
      sentMsgs.push(JSON.parse(rawBuf.toString('utf8')));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ret: 0 }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  await saveWechatBotSecret('tok-conn-img', wechatSecretsPath);
  await saveWechatConfig({
    enabled: true,
    allowWrite: true,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    botId: 'bot@im.bot',
    ownerUserId: 'owner@im.wechat'
  }, wechatConfigPath, { allowPrivateHostsForTest: true });
  await saveWechatState({
    schemaVersion: '1.0',
    getUpdatesBuf: '',
    seenMessageKeys: [],
    userSessions: { 'owner@im.wechat': { lastContextToken: 'ctx-img-owner', updatedAtMs: Date.now() } },
    tokenExpired: false,
    lastPollAtMs: null,
    lastError: '',
    activePoller: null,
    recentMessages: []
  }, wechatStatePath);

  const host = await loadAndCreateConnectorHost({
    configPath: connectorsPath,
    secretsPath: connectorSecretsPath,
    wechatConfigPath,
    wechatSecretsPath,
    wechatStatePath,
    allowPrivateHostsForTest: true
  });
  const registry = new ToolRegistry({ allowSideEffects: true });
  const leaseRequests = [];
  await host.connectAndRegister(registry, {
    leaseProvider: async ({ request }) => {
      leaseRequests.push(request);
      return { leaseId: `lease-${leaseRequests.length}` };
    }
  });
  assert.equal(registry.has('connector.wechat.send_image'), true);

  // Disguised non-image file is rejected BEFORE asking for approval lease.
  const bad = await registry.invoke('connector.wechat.send_image', { imagePath: fakePngPath });
  assert.equal(bad.ok, false);
  assert.equal(bad.errorCode, 'WECHAT_IMAGE_FORMAT_UNSUPPORTED');
  assert.equal(leaseRequests.length, 0);

  // Valid PNG goes through approval lease and uploads/sends image_item.
  const okPng = await registry.invoke('connector.wechat.send_image', { imagePath: pngPath, caption: '布局图' });
  assert.equal(okPng.ok, true);
  assert.equal(okPng.sentImages, 1);
  assert.equal(leaseRequests.length, 1);
  assert.equal(leaseRequests[0].connectorTool, 'send_image');
  assert.equal(sentMsgs[0].msg.item_list[0].type, 2);

  // SVG via send_message imagePath also works seamlessly.
  const okSvg = await registry.invoke('connector.wechat.send_message', { imagePath: svgPath, text: '矢量方案' });
  assert.equal(okSvg.ok, true);
  assert.equal(okSvg.rasterizedFromSvg, true);
  assert.equal(leaseRequests.length, 2);
});
