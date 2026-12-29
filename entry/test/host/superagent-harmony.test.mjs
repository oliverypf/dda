import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadArkTS } from './sdk-host.mjs';

test('Shared ArkTS superagent-domain helpers enforce Mandate bounds and Fast/Slow routing', () => {
  const shared = loadArkTS('@dda/workbench-shared');

  assert.equal(shared.isPathAllowedByMandate('src/index.ts', ['src']), true);
  assert.equal(shared.isPathAllowedByMandate('secrets/token.txt', ['src']), false);
  assert.equal(shared.isPathAllowedByMandate('../escape', ['.']), false);
  assert.deepEqual(shared.intersectMandatePaths(['src', 'secrets'], ['src', 'docs']), ['src']);

  const noise = shared.evaluateSuperagentFastPath({
    text: 'ok',
    actorId: 'u1',
    allowedActors: [],
    blockedKeywords: [],
    activeTicketId: '',
    activeTicketStatus: ''
  });
  assert.equal(noise.route, 'IGNORE');

  const slash = shared.evaluateSuperagentFastPath({
    text: '/stop sa-1234',
    actorId: 'u1',
    allowedActors: [],
    blockedKeywords: [],
    activeTicketId: '',
    activeTicketStatus: ''
  });
  assert.equal(slash.route, 'SLASH_COMMAND');
  assert.equal(slash.slashKind, 'stop');
  assert.equal(slash.targetTicketId, 'sa-1234');

  const pass = shared.evaluateSuperagentFastPath({
    text: '继续补测试',
    actorId: 'u1',
    allowedActors: [],
    blockedKeywords: [],
    activeTicketId: 'sa-1234',
    activeTicketStatus: 'RUNNING'
  });
  assert.equal(pass.route, 'THREAD_PASSTHROUGH');
  assert.equal(pass.targetTicketId, 'sa-1234');
});

test('HarmonyOS LocalSuperagentStore persists tickets, verifies mandate digest, routes pass-through, and runs watchdog', async (t) => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-sa-hm-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const { LocalSuperagentStore } = loadArkTS('services/LocalSuperagent');
  const store = new LocalSuperagentStore({ filesDir });

  await store.updateConfig({
    maxConcurrentWorkers: 2,
    allowedPaths: ['entry/src'],
    heartbeatTimeoutMs: 10000
  });

  const first = await store.submitTrigger({
    text: '优化鸿蒙 SuperAgent 卡片布局',
    threadKey: 'harmony:default:t1',
    allowedPaths: ['entry/src', 'secrets'],
    nowMs: 1000
  });
  assert.equal(first.route, 'SLOW_ROUTER');
  assert.ok(first.ticket);
  assert.deepEqual(first.ticket.mandate.allowedPaths, ['entry/src']);

  const second = await store.submitTrigger({
    text: '同时调整暗色模式边框',
    threadKey: 'harmony:default:t1',
    nowMs: 2000
  });
  assert.equal(second.route, 'THREAD_PASSTHROUGH');
  assert.equal(second.routerCalled, false);
  assert.equal(second.ticket.ticketId, first.ticket.ticketId);

  const claimed = await store.claimPendingEffects(2, 3000);
  assert.equal(claimed.length, 2);

  await store.markWorkerStarted(first.ticket.ticketId, 'sa-thread-1', claimed[0].seq, 3000);
  const interventions = await store.runWatchdogSweep(25000);
  assert.equal(interventions.length, 1);
  assert.equal(interventions[0].anomalyKind, 'HEARTBEAT_STALE');
});

test('HarmonyOS SuperAgent channel helpers filter @dda mention, anti-loop comments, and store WeChat channelMeta', async (t) => {
  const shared = loadArkTS('@dda/workbench-shared');
  assert.equal(shared.matchesExternalTriggerMention('chat only', '@dda', false), false);
  assert.equal(shared.matchesExternalTriggerMention('@dda please patch', '@dda', false), true);
  assert.equal(shared.matchesExternalTriggerMention('follow up', '@dda', true), true);
  assert.equal(shared.isSuperagentSelfComment('<!-- dda-superagent -->\ndone'), true);
  assert.equal(shared.buildGithubIssueThreadKey('Acme', 'Demo', 7), 'github:acme/demo:issue-7');

  const filesDir = await mkdtemp(join(tmpdir(), 'dda-sa-hm-ch-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const { LocalSuperagentStore } = loadArkTS('services/LocalSuperagent');
  const store = new LocalSuperagentStore({ filesDir });
  const res = await store.submitTrigger({
    text: '修复首页卡片溢出',
    channel: 'wechat',
    conversationId: 'alice@im.wechat',
    threadKey: 'wechat:alice@im.wechat:topic-1',
    channelMeta: {
      channel: 'wechat',
      wechatToUserId: 'alice@im.wechat',
      wechatContextToken: 'ctx-99',
      githubConnectorId: '',
      githubOwner: '',
      githubRepo: '',
      githubIssueNumber: 0
    }
  });
  assert.equal(res.ticket.channelMeta.wechatContextToken, 'ctx-99');
  const reply = store.buildCompletionReplyText(res.ticket);
  assert.ok(reply.includes('<!-- dda-superagent -->'));

  const dupReply = shared.formatSuperagentChannelCompletionReply({
    ticketId: 'sa-dup-hm',
    title: '编译exe',
    status: 'FAILED',
    resultSummary: '',
    routerNote: 'Worker 失败：TASK_VERIFICATION_FAILED:UNCERTAIN',
    lastError: 'TASK_VERIFICATION_FAILED:UNCERTAIN'
  });
  assert.equal(dupReply.includes('Worker 失败：'), false);
  assert.equal(dupReply.includes('失败原因：TASK_VERIFICATION_FAILED:UNCERTAIN'), true);
});
