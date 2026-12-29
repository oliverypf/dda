import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadArkTS } from './sdk-host.mjs';

test('Shared ArkTS bothub-domain enforces group privacy, @mention selection, and handoff guardrails', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  const bots = shared.createBuiltinBotProfiles(1000);
  const room = {
    roomId: 'r1',
    kind: 'GROUP',
    title: '协作群',
    description: '',
    humanMembers: [],
    botIds: ['bot-dot', 'bot-grok-ops', 'bot-muse', 'bot-reviewer'],
    handoffPolicy: 'auto',
    maxHandoffDepth: 2,
    inviteCode: 'INV-1',
    workspacePath: '',
    externalBindings: [],
    lastMessagePreview: '',
    messageCount: 0,
    createdAtMs: 1000,
    updatedAtMs: 1000
  };

  const selMention = shared.selectGroupRespondingBots(room, bots, '@muse 帮我做日程清单', '', false, false);
  assert.deepEqual(selMention.selectedHandles, ['muse']);

  const selAll = shared.selectGroupRespondingBots(room, bots, '@all 对齐一下', '', false, false);
  assert.equal(selAll.selectedHandles.length, 4);

  const guardBlocked = shared.evaluateBotHandoffGuard(room, 'bot-dot', ['reviewer'], bots, 2, ['bot-dot']);
  assert.equal(guardBlocked.action, 'BLOCKED');
  assert.equal(guardBlocked.reasonCode, 'MAX_HANDOFF_DEPTH_REACHED');

  const memories = [
    { memoryId: '1', botId: 'bot-dot', scope: 'PRIVATE_1ON1', fieldTag: 'private_note', content: 'SECRET_NOTE', sourceRoomId: '', createdBy: 'u', createdAtMs: 1 },
    { memoryId: '2', botId: 'bot-dot', scope: 'SHARED_PUBLIC', fieldTag: 'public_summary', content: 'PUBLIC_NOTE', sourceRoomId: '', createdBy: 'u', createdAtMs: 2 }
  ];
  const groupFiltered = shared.filterBotMemoryForContext(memories, 'GROUP', shared.createDefaultBotPrivacyPolicy(), false);
  assert.equal(groupFiltered.length, 1);
  assert.equal(groupFiltered[0].content, 'PUBLIC_NOTE');
});

test('HarmonyOS LocalBothubStore supports group handoffs, privacy isolation, Teach-a-Task approval, and Muse Spaces', async (t) => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-bh-hm-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const { LocalBothubStore } = loadArkTS('services/LocalBothub');
  const store = new LocalBothubStore({ filesDir });
  const seeded = await store.load();
  assert.equal(seeded.bots.length, 4);

  await store.addMemoryNote({
    botId: 'bot-dot',
    scope: 'PRIVATE_1ON1',
    content: 'PRIVATE_KEY_DO_NOT_LEAK'
  });
  await store.addMemoryNote({
    botId: 'bot-dot',
    scope: 'SHARED_PUBLIC',
    content: '公开开发里程碑'
  });

  const direct = await store.createRoom({ kind: 'DIRECT', title: 'Dot 私聊', botIds: ['dot'] });
  const dRes = await store.sendMessage(direct.roomId, '回忆我的备忘');
  assert.equal(dRes.visibleMemoriesSnapshot.some((s) => s.includes('PRIVATE_KEY_DO_NOT_LEAK')), true);

  const group = await store.createRoom({ kind: 'GROUP', title: '团队群', botIds: ['dot', 'grok-ops', 'muse'] });
  const gRes = await store.sendMessage(group.roomId, '@dot 拆解任务', Date.now(), 'reviewer'.replace('reviewer', 'muse'));
  assert.equal(gRes.visibleMemoriesSnapshot.some((s) => s.includes('PRIVATE_KEY_DO_NOT_LEAK')), false);
  assert.equal(gRes.generatedMessages.length, 2);
  assert.equal(gRes.generatedMessages[1].senderHandle, 'muse');

  const rt = await store.teachRoutine('grok-ops', '周报', '整理 -> 更新看板 -> [审批] 发送邮件');
  const chk = await store.runRoutine(group.roomId, rt.routineId);
  assert.ok(chk);
  assert.equal(chk.status, 'PENDING');
  const doneChk = await store.resolveCheckin(chk.checkinId, true);
  assert.equal(doneChk.status, 'APPROVED');

  const pact = await store.runCoordinationPact(group.roomId, '下周发版对齐');
  assert.equal(pact.status, 'COMPLETED');
  assert.equal(pact.outcomeSummary.includes('PRIVATE_KEY_DO_NOT_LEAK'), false);
});
