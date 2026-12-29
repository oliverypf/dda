import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createDecipheriv } from 'node:crypto';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadArkTS } from './sdk-host.mjs';

test('wechat-domain pure helpers behave consistently and fail closed', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  assert.equal(shared.isWechatSenderAllowed('owner@im.wechat', 'owner@im.wechat', []), true);
  assert.equal(shared.isWechatSenderAllowed('stranger@im.wechat', 'owner@im.wechat', []), false);
  assert.equal(shared.isWechatSenderAllowed('friend@im.wechat', 'owner@im.wechat', ['friend@im.wechat']), true);
  assert.equal(shared.isWechatSenderAllowed('anyone@im.wechat', '', []), false);

  assert.equal(
    shared.extractWechatInboundText([{ type: 1, text_item: { text: ' hello ' } }, { voice_item: { text: 'world' } }]),
    'hello\nworld'
  );
  assert.deepEqual(shared.parseWechatSlashCommand('/new 写个脚本'), { kind: 'new', remainderPrompt: '写个脚本' });
  assert.deepEqual(shared.parseWechatSlashCommand('/status'), { kind: 'status', remainderPrompt: '' });
  assert.deepEqual(shared.parseWechatSlashCommand('/help'), { kind: 'help', remainderPrompt: '' });
  assert.equal(shared.parseWechatSlashCommand('普通任务'), undefined);

  const chunks = shared.splitWechatReplyChunks('你好。'.repeat(80), 80, 3);
  assert.equal(chunks.length >= 2 && chunks.length <= 3, true);
  assert.ok(chunks.at(-1).includes('DDA 客户端'));

  const shortCode = shared.computeWechatShortCode('clarify-123', []);
  assert.equal(shortCode.length, 4);
  const clarifyText = shared.formatWechatClarificationPrompt({
    kind: 'clarification',
    requestId: 'clarify-123',
    shortCode,
    targetUserId: 'hm-owner@im.wechat',
    taskTitle: '测试任务',
    toolLabel: '补充说明',
    questionOrSummary: '是否继续？',
    reasons: [],
    options: [
      { optionId: 'option-1', label: '继续' },
      { optionId: 'option-2', label: '取消' }
    ],
    danger: false,
    canAllowForTask: false,
    canAlwaysAllow: false,
    reviewBlockedReason: '',
    requestDigest: '',
    createdAtMs: 1
  });
  assert.ok(clarifyText.includes('#' + shortCode));
  assert.ok(clarifyText.includes('不会批准任何操作'));

  const cReply = shared.resolveWechatRemoteReply('1', [{
    kind: 'clarification',
    requestId: 'clarify-123',
    shortCode,
    targetUserId: 'hm-owner@im.wechat',
    taskTitle: '测试任务',
    toolLabel: '补充说明',
    questionOrSummary: '是否继续？',
    reasons: [],
    options: [
      { optionId: 'option-1', label: '继续' },
      { optionId: 'option-2', label: '取消' }
    ],
    danger: false,
    canAllowForTask: false,
    canAlwaysAllow: false,
    reviewBlockedReason: '',
    requestDigest: '',
    createdAtMs: 1
  }], []);
  assert.equal(cReply.action, 'CLARIFY');
  assert.equal(cReply.selectedOptionId, 'option-1');
  assert.equal(cReply.answer, '继续');

  const dangerPrompt = {
    kind: 'approval',
    requestId: 'appr-1',
    shortCode: 'ABCD',
    targetUserId: 'hm-owner@im.wechat',
    taskTitle: '危险任务',
    toolLabel: 'shell',
    questionOrSummary: 'rm -rf tmp',
    reasons: ['高风险'],
    options: [],
    danger: true,
    canAllowForTask: false,
    canAlwaysAllow: false,
    reviewBlockedReason: '',
    requestDigest: 'd1',
    createdAtMs: 2
  };
  assert.equal(shared.resolveWechatRemoteReply('批准', [dangerPrompt], []).action, 'NEED_DANGER_CONFIRM');
  assert.equal(shared.resolveWechatRemoteReply('确认批准 ABCD', [dangerPrompt], []).action, 'APPROVE');

  // Cross-check ArkTS AES-128-ECB encryption against Node crypto across block boundaries.
  const key = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
  for (const len of [1, 15, 16, 47]) {
    const plain = Buffer.alloc(len);
    for (let i = 0; i < len; i += 1) plain[i] = (i * 37 + 13) & 0xff;
    const encrypted = shared.wechatAes128EcbEncrypt(new Uint8Array(plain), new Uint8Array(key));
    const decipher = createDecipheriv('aes-128-ecb', key, null);
    decipher.setAutoPadding(true);
    const decrypted = Buffer.concat([decipher.update(Buffer.from(encrypted)), decipher.final()]);
    assert.deepEqual(decrypted, plain, `AES-128-ECB mismatch for len=${len}`);
  }
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  assert.equal(shared.detectWechatRasterImageFormat(new Uint8Array(tinyPng)), 'png');
  assert.equal(shared.detectWechatRasterImageFormat(Buffer.from('not an image')), '');
});

test('LocalWechatStore QR bind, AssetStore secret isolation, pollInboundOnce allowlist/slash, and reply', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dda-hm-wechat-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const sentPayloads = [];
  let pollStep = 0;
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url.startsWith('/ilink/bot/get_bot_qrcode')) {
      res.end(JSON.stringify({ qrcode: 'hm-qr-1', qrcode_img_content: 'https://ilinkai.weixin.qq.com/qr/hm-1' }));
      return;
    }
    if (req.url.startsWith('/ilink/bot/get_qrcode_status')) {
      res.end(JSON.stringify({
        status: 'confirmed',
        bot_token: 'hm-wx-secret-token-8888',
        ilink_bot_id: 'hm-bot@im.bot',
        ilink_user_id: 'hm-owner@im.wechat'
      }));
      return;
    }
    if (req.url === '/ilink/bot/getupdates') {
      pollStep += 1;
      if (pollStep === 1) {
        res.end(JSON.stringify({
          ret: 0,
          get_updates_buf: 'buf-1',
          msgs: [
            { message_id: 'u1', from_user_id: 'hacker@im.wechat', context_token: 'ctx-h', item_list: [{ type: 1, text_item: { text: 'bad' } }] },
            { message_id: 'u2', from_user_id: 'hm-owner@im.wechat', context_token: 'ctx-1', item_list: [{ type: 1, text_item: { text: '/help' } }] },
            { message_id: 'u3', from_user_id: 'hm-owner@im.wechat', context_token: 'ctx-2', item_list: [{ type: 1, text_item: { text: '分析仓库结构' } }] }
          ]
        }));
        return;
      }
      res.end(JSON.stringify({ errcode: -14, errmsg: 'expired' }));
      return;
    }
    if (req.url === '/ilink/bot/sendmessage') {
      sentPayloads.push({ headers: req.headers, body });
      res.end(JSON.stringify({ ret: 0 }));
      return;
    }
    res.end(JSON.stringify({ ret: 0 }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  const loopbackBase = `http://127.0.0.1:${port}`;
  const allowLoopback = [{ host: '127.0.0.1', scheme: 'http', port, methods: ['GET', 'POST'] }];

  const { LocalWechatStore } = loadArkTS('services/LocalWechat');
  const store = new LocalWechatStore({ filesDir: root });
  await store.updateConfig({ baseUrl: loopbackBase });

  const qr = await store.startQrLogin(allowLoopback);
  assert.equal(qr.ok, true);
  assert.equal(qr.qrcode, 'hm-qr-1');

  const bound = await store.pollQrStatus(qr.qrcode, allowLoopback);
  assert.equal(bound.ok, true);
  assert.equal(bound.status, 'confirmed');
  assert.equal(bound.state.hasToken, true);
  assert.equal(bound.state.ownerUserId, 'hm-owner@im.wechat');

  // Verify token is NOT persisted in plaintext wechat.json.
  const fileText = await fs.readFile(join(root, 'wechat.json'), 'utf8');
  assert.ok(!fileText.includes('hm-wx-secret-token-8888'));

  const poll1 = await store.pollInboundOnce(allowLoopback);
  assert.equal(poll1.ok, true);
  assert.equal(poll1.inbound.length, 1);
  assert.equal(poll1.inbound[0].prompt, '分析仓库结构');
  assert.ok(poll1.state.recentMessages.some((m) => m.status === 'REJECTED' && m.userId === 'hacker@im.wechat'));

  const replyOk = await store.sendReply(
    'hm-owner@im.wechat',
    'ctx-2',
    '分析完成，token=hm-wx-secret-token-8888',
    'wx-thread-1',
    'wx-run-1',
    false,
    allowLoopback
  );
  assert.equal(replyOk, true);
  assert.ok(sentPayloads.length >= 2);
  const lastMsg = sentPayloads.at(-1);
  assert.equal(lastMsg.headers.authorizationtype, 'ilink_bot_token');
  assert.ok(lastMsg.headers['x-wechat-uin']);
  assert.ok(!lastMsg.body.msg.item_list[0].text_item.text.includes('hm-wx-secret-token-8888'));

  const poll2 = await store.pollInboundOnce(allowLoopback);
  assert.equal(poll2.ok, false);
  assert.equal(poll2.error, 'WECHAT_TOKEN_EXPIRED');
  assert.equal(poll2.state.tokenExpired, true);
});

test('HarmonyOS LocalModelTransport exposes wechat in connector_list and sends proactive message via connector_call', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'dda-hm-wx-tool-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const sentToWechat = [];
  const uploadedCipher = [];
  let wxPort = 0;
  const wxServer = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBuf = Buffer.concat(chunks);
    const body = rawBuf.length > 0 && !req.url.startsWith('/c2c/upload') ? JSON.parse(rawBuf.toString('utf8')) : undefined;
    if (req.url.startsWith('/ilink/bot/get_qrcode_status')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'confirmed',
        bot_token: 'hm-tool-tok-1234',
        ilink_bot_id: 'hm-bot@im.bot',
        ilink_user_id: 'hm-owner@im.wechat'
      }));
      return;
    }
    if (req.url === '/ilink/bot/getupdates') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ret: 0,
        get_updates_buf: 'buf-tool-1',
        msgs: [
          { message_id: 'seed-1', from_user_id: 'hm-owner@im.wechat', context_token: 'ctx-seed-1', item_list: [{ type: 1, text_item: { text: '激活上下文' } }] }
        ]
      }));
      return;
    }
    if (req.url === '/ilink/bot/getuploadurl') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ret: 0,
        upload_full_url: `http://127.0.0.1:${wxPort}/c2c/upload?fk=${body.filekey}`
      }));
      return;
    }
    if (req.url.startsWith('/c2c/upload')) {
      uploadedCipher.push(rawBuf);
      res.writeHead(200, { 'x-encrypted-param': 'hm-enc-param-1' });
      res.end('');
      return;
    }
    if (req.url === '/ilink/bot/sendmessage') {
      sentToWechat.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ret: 0 }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ret: 0 }));
  });
  await new Promise((resolve) => wxServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => wxServer.close(resolve)));

  wxPort = wxServer.address().port;
  const allowTargets = [{ host: '127.0.0.1', scheme: 'http', port: wxPort, methods: ['GET', 'POST'] }];
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const { LocalWechatStore } = loadArkTS('services/LocalWechat');
  const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');

  const workspace = new LocalWorkspace({ filesDir: root });
  await workspace.initialize();
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await workspace.writeBinaryFile('/poster.png', new Uint8Array(tinyPng), true);
  const wxStore = new LocalWechatStore({ filesDir: root });
  await wxStore.updateConfig({ baseUrl: `http://127.0.0.1:${wxPort}`, allowWrite: true });
  await wxStore.pollQrStatus('qr-seed', allowTargets);
  await wxStore.pollInboundOnce(allowTargets);

  const seenToolOutputs = [];
  let step = 0;
  const modelServer = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const toolMsgs = body.messages.filter((m) => m.role === 'tool');
    if (toolMsgs.length > seenToolOutputs.length) {
      seenToolOutputs.push(toolMsgs.at(-1).content);
    }
    step += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (step === 1) {
      res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'connector_list', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
    } else if (step === 2) {
      res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c2', type: 'function', function: { name: 'connector_call', arguments: JSON.stringify({ connectorId: 'wechat', mcpToolName: 'send_message', bodyJson: JSON.stringify({ text: '来自鸿蒙端 DDA 的主动通知' }) }) } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
    } else if (step === 3) {
      res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c3', type: 'function', function: { name: 'connector_call', arguments: JSON.stringify({ connectorId: 'wechat', mcpToolName: 'send_image', bodyJson: JSON.stringify({ imagePath: '/poster.png', caption: '海报图片' }) }) } }] }, finish_reason: 'tool_calls' }] }) + '\n\ndata: [DONE]\n\n');
    } else {
      res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '已通过微信连接器发送通知与图片。' }, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    }
  });
  await new Promise((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => modelServer.close(resolve)));

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: `http://127.0.0.1:${modelServer.address().port}/v1`,
    model: 'gpt-4o',
    apiKey: '',
    accessMode: 'REQUIRE_APPROVAL',
    networkTargets: allowTargets,
    maxHttpRetries: 0,
    wechatStore: wxStore
  });
  let approvalCalled = 0;
  await transport.connect((event) => {
    if (event.kind === 'approvalRequired') {
      approvalCalled += 1;
      transport.resolveApproval(event.requestId ?? event.id, true);
    }
  });
  const thread = await transport.startThread();
  transport.prepareTurn([], '', []);
  await transport.sendTurn(thread, '帮我查连接器并给我微信发条通知和图片');

  assert.equal(seenToolOutputs.length, 3);
  const listOut = JSON.parse(seenToolOutputs[0]);
  assert.equal(listOut.ok, true);
  assert.ok(listOut.connectors.some((c) => c.id === 'wechat' && c.type === 'wechat'));

  const callOut = JSON.parse(seenToolOutputs[1]);
  assert.equal(callOut.ok, true);
  const imgOut = JSON.parse(seenToolOutputs[2]);
  assert.equal(imgOut.ok, true);
  assert.equal(approvalCalled, 2);
  assert.equal(uploadedCipher.length, 1);
  assert.equal(sentToWechat.length, 3);
  assert.equal(sentToWechat[0].msg.context_token, 'ctx-seed-1');
  assert.equal(sentToWechat[0].msg.item_list[0].text_item.text, '来自鸿蒙端 DDA 的主动通知');
  assert.equal(sentToWechat[1].msg.item_list[0].type, 2);
  assert.equal(sentToWechat[1].msg.item_list[0].image_item.media.encrypt_query_param, 'hm-enc-param-1');
  assert.equal(sentToWechat[2].msg.item_list[0].text_item.text, '海报图片');
});
