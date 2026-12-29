import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_TEAM_ROOM_ID,
  addBotMemoryNote,
  createBothubRoom,
  getBothubBot,
  getBothubRoom,
  listBothubBots,
  listSpaceArtifacts,
  queryBothubSnapshot,
  updateBothubRoom,
  upsertBothubBot
} from '../src/bothub-store.mjs';
import {
  callConfiguredModelForBot,
  canBotExecuteWorkspaceTasks,
  evaluateBotHandoffGuard,
  isBuildOrVerifyTaskPrompt,
  isExplicitExecutionRequest,
  parseBotTurnDirectives,
  resolveBothubCheckin,
  runBotCoordinationPact,
  runBotRoutine,
  sendBothubRoomMessage,
  teachBotRoutine
} from '../src/bothub-engine.mjs';
import { drainSuperagentEffects } from '../src/superagent-engine.mjs';
import { getSuperagentTicket, querySuperagentSnapshot } from '../src/superagent-store.mjs';
import { ingestExternalGroupEvent } from '../src/bothub-channels.mjs';
import { handleQueryWorkerRequest } from '../src/host/query-worker.mjs';

const tempEnv = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-bothub-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    dbPath: join(dir, 'bothub.sqlite'),
    configPath: join(dir, 'bothub.json')
  };
};

test('BotHub seeds 4 builtin bots and default group room idempotently and supports custom bots', async (t) => {
  const { dbPath } = await tempEnv(t);
  const bots = listBothubBots(dbPath);
  assert.equal(bots.length, 4);
  assert.deepEqual(bots.map((b) => b.handle).sort(), ['dot', 'grok-ops', 'muse', 'reviewer']);

  const custom = upsertBothubBot(dbPath, {
    handle: '@Sales_Bot',
    name: '销售跟进官',
    specialtyKeywords: ['客户', '报价']
  });
  assert.equal(custom.handle, 'sales_bot');
  const snap = queryBothubSnapshot(dbPath);
  assert.equal(snap.bots.length, 5);
  assert.equal(snap.rooms.some((r) => r.roomId === DEFAULT_TEAM_ROOM_ID), true);
  assert.equal(snap.spaces.length, 1);
});

test('Group chat routing handles @mention, @all, specialty auto-selection, autonomous handoff, and anti-runaway guardrails', async (t) => {
  const { dbPath, configPath } = await tempEnv(t);
  const room = createBothubRoom(dbPath, {
    kind: 'GROUP',
    title: '协作测试群',
    botIds: ['dot', 'grok-ops', 'muse', 'reviewer'],
    handoffPolicy: 'auto',
    maxHandoffDepth: 2
  });

  // 1. @mention targets only named bot.
  const rMention = await sendBothubRoomMessage({
    dbPath, configPath, roomId: room.roomId, text: '@muse 整理旅行日程', offlineMode: true
  });
  assert.equal(rMention.route, 'MENTION_MATCHED');
  assert.equal(rMention.generatedMessages.length, 1);
  assert.equal(rMention.generatedMessages[0].senderHandle, 'muse');
  // Muse offline reply emits [SPACE_UPDATE] and updates room Space.
  assert.equal(rMention.updatedSpaces.length, 1);

  // 2. @all broadcasts to all mounted bots.
  const rAll = await sendBothubRoomMessage({
    dbPath, configPath, roomId: room.roomId, text: '@all 请同步状态', offlineMode: true
  });
  assert.equal(rAll.route, 'MENTION_ALL');
  assert.equal(rAll.generatedMessages.length, 4);

  // 3. No mention auto-selects best single specialist (not chaotic pile-on).
  const rAuto = await sendBothubRoomMessage({
    dbPath, configPath, roomId: room.roomId, text: '帮我修复登录 bug 代码', offlineMode: true
  });
  assert.equal(rAuto.route, 'SPECIALTY_AUTO_SELECTED');
  assert.equal(rAuto.generatedMessages.length, 1);
  assert.equal(rAuto.generatedMessages[0].senderHandle, 'dot');

  // 4. Autonomous handoff chain respects maxHandoffDepth and blocks runaway loops.
  const rHandoff = await sendBothubRoomMessage({
    dbPath,
    configPath,
    roomId: room.roomId,
    text: '@dot 开始审查并接力',
    botResponder: async ({ bot }) => {
      if (bot.handle === 'dot') return '已拆解完成 [HANDOFF: @reviewer]';
      if (bot.handle === 'reviewer') return '安全检查完成 [HANDOFF: @grok-ops]';
      if (bot.handle === 'grok-ops') return '试图无限接力 [HANDOFF: @muse]';
      return 'should not run';
    }
  });
  const handles = rHandoff.generatedMessages.filter((m) => m.senderKind === 'BOT').map((m) => m.senderHandle);
  assert.deepEqual(handles, ['dot', 'reviewer', 'grok-ops']);
  assert.ok(rHandoff.generatedMessages.some((m) => m.senderHandle === 'guard' && m.text.includes('最大跨 Bot 接力深度')));

  // 5. mention_only blocks unmentioned messages and ask_before_handoff creates check-in.
  updateBothubRoom(dbPath, room.roomId, { handoffPolicy: 'mention_only' });
  const rMuted = await sendBothubRoomMessage({ dbPath, configPath, roomId: room.roomId, text: '随便聊聊', offlineMode: true });
  assert.equal(rMuted.route, 'MENTION_ONLY_POLICY');
  assert.equal(rMuted.generatedMessages.length, 0);

  updateBothubRoom(dbPath, room.roomId, { handoffPolicy: 'ask_before_handoff' });
  const rAsk = await sendBothubRoomMessage({
    dbPath,
    configPath,
    roomId: room.roomId,
    text: '@dot 请转交审核',
    botResponder: async ({ bot }) => (bot.handle === 'dot' ? '草拟完毕 [HANDOFF: @reviewer]' : 'reviewer executed')
  });
  assert.equal(rAsk.generatedCheckins.length, 1);
  assert.equal(rAsk.generatedCheckins[0].kind, 'BOT_HANDOFF');
  const guardCheck = evaluateBotHandoffGuard(
    { handoffPolicy: 'auto', maxHandoffDepth: 2 },
    'bot-dot', ['dot'], [{ botId: 'bot-dot', handle: 'dot', enabled: true, status: 'IDLE' }], 0, ['bot-dot']
  );
  assert.equal(guardCheck.action, 'BLOCKED');
});

test('PRIVACY INVARIANT: PRIVATE_1ON1 memory is visible in DIRECT chats but strictly stripped in GROUP chats and coordination pacts', async (t) => {
  const { dbPath, configPath } = await tempEnv(t);
  const bots = listBothubBots(dbPath);
  const dot = bots.find((b) => b.handle === 'dot');

  addBotMemoryNote(dbPath, {
    botId: dot.botId,
    scope: 'PRIVATE_1ON1',
    fieldTag: 'private_note',
    content: 'PRIVATE_SECRET: sk-1234567890abcdef_my_private_salary'
  });
  addBotMemoryNote(dbPath, {
    botId: dot.botId,
    scope: 'SHARED_PUBLIC',
    fieldTag: 'public_summary',
    content: '周三下午可参加架构评审会议'
  });

  // 1:1 DIRECT chat CAN see PRIVATE_1ON1 memory.
  const directRoom = createBothubRoom(dbPath, { kind: 'DIRECT', title: 'Dot 私聊', botIds: ['dot'] });
  const directSeen = [];
  await sendBothubRoomMessage({
    dbPath, configPath, roomId: directRoom.roomId, text: '回顾记忆',
    botResponder: async ({ memories }) => {
      directSeen.push(...memories.map((m) => m.content));
      return 'ok';
    }
  });
  assert.ok(directSeen.some((c) => c.includes('my_private_salary')));

  // GROUP room MUST strip PRIVATE_1ON1 memory and redact leaked tokens.
  const groupRoom = createBothubRoom(dbPath, { kind: 'GROUP', title: '公开协作群', botIds: ['dot', 'muse'] });
  const groupSeen = [];
  const gRes = await sendBothubRoomMessage({
    dbPath, configPath, roomId: groupRoom.roomId, text: '@dot 总结当前状态',
    botResponder: async ({ memories }) => {
      groupSeen.push(...memories.map((m) => m.content));
      return '公开回复 + accidental sk-1234567890abcdef12345';
    }
  });
  assert.equal(groupSeen.some((c) => c.includes('my_private_salary')), false);
  assert.ok(groupSeen.some((c) => c.includes('架构评审会议')));
  assert.equal(gRes.generatedMessages[0].redacted, true);
  assert.equal(gRes.generatedMessages[0].text.includes('sk-1234567890abcdef12345'), false);

  // Muse Network coordination pact MUST also strip PRIVATE_1ON1 memory.
  const pactSeen = [];
  const pactRes = await runBotCoordinationPact({
    dbPath, configPath, roomId: groupRoom.roomId, topic: '会议时间对齐',
    botResponder: async ({ bot, memories }) => {
      if (bot.handle === 'dot') pactSeen.push(...memories.map((m) => m.content));
      return `建议周三对齐`;
    }
  });
  assert.equal(pactRes.ok, true);
  assert.equal(pactSeen.some((c) => c.includes('my_private_salary')), false);
  assert.ok(pactSeen.some((c) => c.includes('架构评审会议')));
  assert.ok(listSpaceArtifacts(dbPath, groupRoom.roomId).some((s) => s.spaceId === pactRes.space.spaceId));
});

test('Teach-a-Task Routine pauses on SIDE_EFFECT step for Human-in-the-Loop approval and resumes cleanly', async (t) => {
  const { dbPath, configPath } = await tempEnv(t);
  const taught = await teachBotRoutine({
    dbPath,
    botIdOrHandle: 'grok-ops',
    title: '版本发布简报',
    demonstrationText: '整理变更 -> 更新共享 Space 看板 -> [审批] 发送群公告'
  });
  assert.equal(taught.routine.steps.length, 3);
  assert.equal(taught.routine.steps[1].kind, 'UPDATE_SPACE');
  assert.equal(taught.routine.steps[2].kind, 'SIDE_EFFECT');
  assert.equal(taught.routine.steps[2].requiresApproval, true);

  const run1 = await runBotRoutine({
    dbPath, roomId: DEFAULT_TEAM_ROOM_ID, routineId: taught.routine.routineId, inputPrompt: 'v2.0'
  });
  assert.equal(run1.pausedForApproval, true);
  assert.equal(run1.checkin.status, 'PENDING');

  const resolved = await resolveBothubCheckin({
    dbPath, configPath, checkinId: run1.checkin.checkinId, approved: true, reviewerId: 'owner'
  });
  assert.equal(resolved.checkin.status, 'APPROVED');
  assert.equal(resolved.followUp.pausedForApproval, false);
  assert.match(resolved.followUp.message.text, /已完成全部 3 步/u);
});

test('External group bridge enforces mention gate & echo marker, and query-worker gates heavy ops', async (t) => {
  const { dbPath, configPath } = await tempEnv(t);
  const echoRes = await ingestExternalGroupEvent({
    dbPath, configPath, channel: 'wechat', externalRoomId: 'wx-g1',
    text: '<!-- dda-bothub -->\n@dot: self echo', offlineMode: true
  });
  assert.equal(echoRes.ignored, true);
  assert.equal(echoRes.reason, 'SELF_ECHO_IGNORED');

  const noisyRes = await ingestExternalGroupEvent({
    dbPath, configPath, channel: 'wechat', externalRoomId: 'wx-g1',
    text: '群里随便聊天', requireMention: true, offlineMode: true
  });
  assert.equal(noisyRes.ignored, true);
  assert.equal(noisyRes.route, 'EXTERNAL_MENTION_REQUIRED');

  const wakeRes = await ingestExternalGroupEvent({
    dbPath, configPath, channel: 'wechat', externalRoomId: 'wx-g1',
    text: '@dot 帮我看下这个报错', requireMention: true, offlineMode: true
  });
  assert.equal(wakeRes.ignored, false);
  assert.match(wakeRes.replyText, /<!-- dda-bothub -->/u);

  const light = await handleQueryWorkerRequest({ id: 1, args: ['bothub', '--operation', 'status', '--bothub-db', dbPath, '--bothub-config', configPath] });
  assert.equal(light.ok, true);
  const heavy = await handleQueryWorkerRequest({ id: 2, args: ['bothub', '--operation', 'send', '--room-id', DEFAULT_TEAM_ROOM_ID, '--text', 'hi'] });
  assert.equal(heavy.ok, false);
  assert.equal(heavy.error, 'BOTHUB_ISOLATED_PROCESS_REQUIRED');
});

test('/remember and /rule save PRIVATE_1ON1 in DIRECT rooms (isolated from GROUP) and SHARED_PUBLIC in GROUP rooms', async (t) => {
  const { dbPath, configPath } = await tempEnv(t);
  const direct = createBothubRoom(dbPath, {
    kind: 'DIRECT',
    title: 'Dot 私聊',
    botIds: ['dot']
  });

  const dmRule = await sendBothubRoomMessage({
    dbPath,
    configPath,
    roomId: direct.roomId,
    text: '/remember 不要未经确认直接提交代码',
    offlineMode: true
  });
  assert.equal(dmRule.route, 'SLASH_REMEMBER');
  assert.match(dmRule.generatedMessages[0].text, /1:1 私密持久规则/u);

  const grpRule = await sendBothubRoomMessage({
    dbPath,
    configPath,
    roomId: DEFAULT_TEAM_ROOM_ID,
    text: '/rule @muse 每周五汇总发布清单',
    offlineMode: true
  });
  assert.equal(grpRule.route, 'SLASH_REMEMBER');
  assert.match(grpRule.generatedMessages[0].text, /群聊共享规则/u);

  const snap = queryBothubSnapshot(dbPath, { roomId: DEFAULT_TEAM_ROOM_ID });
  assert.equal(snap.memories.some((m) => m.scope === 'PRIVATE_1ON1' && m.content.includes('不要未经确认直接提交代码')), true);
  assert.equal(snap.memories.some((m) => m.scope === 'SHARED_PUBLIC' && m.content.includes('每周五汇总发布清单')), true);

  let seenGroupMemories = [];
  await sendBothubRoomMessage({
    dbPath,
    configPath,
    roomId: DEFAULT_TEAM_ROOM_ID,
    text: '@dot 同步一下规则',
    botResponder: async ({ memories }) => {
      seenGroupMemories = memories;
      return 'ok';
    }
  });
  assert.equal(seenGroupMemories.some((m) => m.content.includes('不要未经确认直接提交代码')), false);
});

test('callConfiguredModelForBot attaches sessionHeader, custom headers, supports responses/anthropic protocols, and reports explicit failure warnings', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-bothub-model-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { dbPath, configPath } = await tempEnv(t);
  const dot = getBothubBot(dbPath, 'dot');
  const room = getBothubRoom(dbPath, DEFAULT_TEAM_ROOM_ID);

  // 1. chat-completions with sessionHeader + custom headers
  const chatCfgPath = join(dir, 'chat-model.json');
  await writeFile(chatCfgPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    baseURL: 'https://opencode.ai/zen/go/v1',
    model: 'deepseek-v4.1-flash',
    apiKeyEnv: 'TEST_BOTH_KEY',
    sessionHeader: 'x-opencode-session',
    headers: { 'x-custom-client': 'dda-test' }
  }), 'utf8');

  let captured = null;
  const okChat = await callConfiguredModelForBot({
    bot: dot,
    room,
    prompt: '你好',
    modelConfigPath: chatCfgPath,
    env: { TEST_BOTH_KEY: 'sk-test-1234567890' },
    fetchImpl: async (url, init) => {
      captured = { url, headers: init.headers, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({
        choices: [{ message: { content: [{ type: 'text', text: '在线回复成功' }] } }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
  });
  assert.equal(okChat.ok, true);
  assert.equal(okChat.text, '在线回复成功');
  assert.equal(captured.url, 'https://opencode.ai/zen/go/v1/chat/completions');
  assert.ok(captured.headers['x-opencode-session']);
  assert.equal(captured.headers['x-custom-client'], 'dda-test');
  assert.equal(captured.headers.Authorization, 'Bearer sk-test-1234567890');

  // 2. responses protocol
  const respCfgPath = join(dir, 'responses-model.json');
  await writeFile(respCfgPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'openai',
    protocol: 'responses',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4.1',
    apiKeyEnv: 'TEST_OPENAI_KEY'
  }), 'utf8');
  let respCapture = null;
  const okResp = await callConfiguredModelForBot({
    bot: dot,
    room,
    prompt: '状态',
    modelConfigPath: respCfgPath,
    env: { TEST_OPENAI_KEY: 'sk-openai-123456' },
    fetchImpl: async (url, init) => {
      respCapture = { url, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ output_text: 'Responses 正常' }), { status: 200 });
    }
  });
  assert.equal(okResp.ok, true);
  assert.equal(okResp.text, 'Responses 正常');
  assert.equal(respCapture.url, 'https://api.openai.com/v1/responses');
  assert.equal(respCapture.body.input, '状态');

  // 3. anthropic-messages protocol
  const antCfgPath = join(dir, 'anthropic-model.json');
  await writeFile(antCfgPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'anthropic',
    protocol: 'anthropic-messages',
    baseURL: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-20250514',
    apiKeyEnv: 'TEST_ANT_KEY'
  }), 'utf8');
  let antCapture = null;
  const okAnt = await callConfiguredModelForBot({
    bot: dot,
    room,
    prompt: '审校',
    modelConfigPath: antCfgPath,
    env: { TEST_ANT_KEY: 'sk-ant-1234567890' },
    fetchImpl: async (url, init) => {
      antCapture = { url, headers: init.headers };
      return new Response(JSON.stringify({ content: [{ text: 'Anthropic 正常' }] }), { status: 200 });
    }
  });
  assert.equal(okAnt.ok, true);
  assert.equal(okAnt.text, 'Anthropic 正常');
  assert.equal(antCapture.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(antCapture.headers['x-api-key'], 'sk-ant-1234567890');

  // 4. HTTP 400 failure surfaces explicit warning message instead of misleading offline template
  const failRes = await sendBothubRoomMessage({
    dbPath,
    configPath,
    roomId: DEFAULT_TEAM_ROOM_ID,
    text: '@dot 编译exe',
    modelConfigPath: chatCfgPath,
    env: { TEST_BOTH_KEY: 'sk-test-1234567890' },
    disableTaskDispatch: true,
    fetchImpl: async () => new Response('{"error":"MissingSessionID"}', { status: 400 })
  });
  assert.equal(failRes.generatedMessages.length, 1);
  assert.match(failRes.generatedMessages[0].text, /⚠️ @dot 模型调用未成功/u);
  assert.match(failRes.generatedMessages[0].text, /HTTP 400/u);
  assert.equal(failRes.generatedMessages[0].text.includes('将按工程优先级推进'), false);
  assert.equal(getBothubBot(dbPath, 'dot').status, 'IDLE');
});

test('BotHub bridges [TASK_DISPATCH], explicit build requests, and /task /tickets /stop /adopt /discard to SuperAgent with room writeback', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-bothub-sa-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'bothub.sqlite');
  const configPath = join(dir, 'bothub.json');
  const superagentDbPath = join(dir, 'superagent.sqlite');
  const superagentConfigPath = join(dir, 'superagent.json');
  const modelConfigPath = join(dir, 'model.json');
  await writeFile(modelConfigPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    baseURL: 'https://opencode.ai/zen/go/v1',
    model: 'deepseek-v4.1-flash',
    apiKeyEnv: 'TEST_BOTH_KEY',
    sessionHeader: 'x-opencode-session'
  }), 'utf8');

  assert.equal(canBotExecuteWorkspaceTasks(getBothubBot(dbPath, 'dot')), true);
  assert.equal(isExplicitExecutionRequest('编译exe'), true);
  assert.equal(isExplicitExecutionRequest('@dot 编译exe'), true);
  assert.equal(isExplicitExecutionRequest('为什么编译exe没有反应？'), false);
  assert.equal(isBuildOrVerifyTaskPrompt('编译exe'), true);
  const parsedDir = parseBotTurnDirectives('好的我马上启动 [TASK_DISPATCH: 编译桌面端 exe]');
  assert.deepEqual(parsedDir.taskDispatches, ['编译桌面端 exe']);
  assert.equal(parsedDir.cleanText, '好的我马上启动');

  // 1. Model emits [TASK_DISPATCH] -> creates ticket with workspace_sandbox for build prompt, sets bot WORKING, writes back on drain completion.
  const dispatchRes = await sendBothubRoomMessage({
    dbPath,
    configPath,
    roomId: DEFAULT_TEAM_ROOM_ID,
    text: '编译exe',
    workspacePath: dir,
    superagentDbPath,
    superagentConfigPath,
    spawnTaskNow: false,
    botResponder: async () => '收到，立即安排后台编译 [TASK_DISPATCH: 编译桌面端 exe]'
  });
  assert.equal(dispatchRes.route, 'SPECIALTY_AUTO_SELECTED');
  assert.equal(dispatchRes.generatedMessages[0].senderHandle, 'dot');
  assert.equal(dispatchRes.dispatchedTickets.length, 1);
  const ticketId = dispatchRes.dispatchedTickets[0].ticketId;
  assert.equal(dispatchRes.dispatchedTickets[0].isolationMode, 'workspace_sandbox');
  assert.match(dispatchRes.generatedMessages[0].text, /已派发后台执行任务/u);
  assert.equal(getBothubBot(dbPath, 'dot').status, 'WORKING');

  // Verify room persisted workspacePath automatically
  assert.equal(getBothubRoom(dbPath, DEFAULT_TEAM_ROOM_ID).workspacePath, dir);

  // /tickets lists the open ticket
  const listRes = await sendBothubRoomMessage({
    dbPath, configPath, roomId: DEFAULT_TEAM_ROOM_ID, text: '/tickets',
    superagentDbPath, superagentConfigPath, offlineMode: true
  });
  assert.match(listRes.generatedMessages[0].text, new RegExp(ticketId));

  // Drain worker + flush reply writeback -> bot returns to IDLE and room receives completion message
  await drainSuperagentEffects({
    dbPath: superagentDbPath,
    configPath: superagentConfigPath,
    workerExecutor: async () => ({ ok: true, summary: '已生成 dda-desktop.exe（模拟）' })
  });
  await drainSuperagentEffects({ dbPath: superagentDbPath, configPath: superagentConfigPath });
  assert.equal(getBothubBot(dbPath, 'dot').status, 'IDLE');
  const snap = queryBothubSnapshot(dbPath, { roomId: DEFAULT_TEAM_ROOM_ID, limit: 50 });
  assert.ok(snap.messages.some((m) => m.senderHandle === 'dot' && m.text.includes('已生成 dda-desktop.exe（模拟）')));

  // 2. Auto-dispatch on explicit execution request when live model responds without explicit [TASK_DISPATCH]
  const autoRes = await sendBothubRoomMessage({
    dbPath,
    configPath,
    roomId: DEFAULT_TEAM_ROOM_ID,
    text: '@dot 编译exe',
    workspacePath: dir,
    superagentDbPath,
    superagentConfigPath,
    spawnTaskNow: false,
    modelConfigPath,
    env: { TEST_BOTH_KEY: 'sk-test-1234567890' },
    fetchImpl: async () => new Response(JSON.stringify({
      choices: [{ message: { content: '我来为你启动构建。' } }]
    }), { status: 200 })
  });
  assert.equal(autoRes.dispatchedTickets.length, 1);
  const autoTicketId = autoRes.dispatchedTickets[0].ticketId;
  assert.equal(getBothubBot(dbPath, 'dot').status, 'WORKING');

  // /stop terminates the ticket and restores bot status to IDLE
  const stopRes = await sendBothubRoomMessage({
    dbPath, configPath, roomId: DEFAULT_TEAM_ROOM_ID, text: `/stop ${autoTicketId}`,
    superagentDbPath, superagentConfigPath, offlineMode: true
  });
  assert.match(stopRes.generatedMessages[0].text, /已停止工单/u);
  assert.equal(getSuperagentTicket(superagentDbPath, autoTicketId).status, 'STOPPED');
  assert.equal(getBothubBot(dbPath, 'dot').status, 'IDLE');

  // 3. /task command creates a ticket directly, and /adopt & /discard handle missing worktree cleanly
  const slashTask = await sendBothubRoomMessage({
    dbPath, configPath, roomId: DEFAULT_TEAM_ROOM_ID, text: '/task @dot 运行单元测试',
    workspacePath: dir, superagentDbPath, superagentConfigPath, spawnTaskNow: false, offlineMode: true
  });
  assert.equal(slashTask.route, 'SLASH_TASK');
  assert.equal(slashTask.dispatchedTickets.length, 1);
  const taskTicketId = slashTask.dispatchedTickets[0].ticketId;

  const adoptRes = await sendBothubRoomMessage({
    dbPath, configPath, roomId: DEFAULT_TEAM_ROOM_ID, text: `/adopt ${taskTicketId}`,
    superagentDbPath, superagentConfigPath, offlineMode: true
  });
  assert.match(adoptRes.generatedMessages[0].text, /采纳失败/u);

  const discardRes = await sendBothubRoomMessage({
    dbPath, configPath, roomId: DEFAULT_TEAM_ROOM_ID, text: `/discard ${taskTicketId}`,
    superagentDbPath, superagentConfigPath, offlineMode: true
  });
  assert.match(discardRes.generatedMessages[0].text, /已丢弃工单/u);
  assert.equal(querySuperagentSnapshot(superagentDbPath).tickets.find((x) => x.ticketId === taskTicketId).status, 'STOPPED');
});

test('queryBothubSnapshot resolves botId to its 1:1 DIRECT room in a single call', async (t) => {
  const { dbPath } = await tempEnv(t);
  const noDirect = queryBothubSnapshot(dbPath, { botId: 'bot-dot' });
  assert.equal(noDirect.selectedRoomId, '');
  assert.deepEqual(noDirect.messages, []);

  const dm = createBothubRoom(dbPath, { kind: 'DIRECT', title: 'Dot 私聊', botIds: ['dot'] });
  await sendBothubRoomMessage({
    dbPath, roomId: dm.roomId, text: '你好 Dot', offlineMode: true
  });

  const byBotId = queryBothubSnapshot(dbPath, { botId: 'bot-dot' });
  assert.equal(byBotId.selectedRoomId, dm.roomId);
  assert.ok(byBotId.messages.length >= 2);
  assert.ok(byBotId.messages.every((m) => m.roomId === dm.roomId));

  const byHandle = queryBothubSnapshot(dbPath, { botId: '@dot' });
  assert.equal(byHandle.selectedRoomId, dm.roomId);
  assert.equal(byHandle.messages.length, byBotId.messages.length);
});
