import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { __clearPublishedNotifications, __getPublishedNotifications, loadArkTS } from './sdk-host.mjs';

test('LocalScheduleStore CRUD, cron/daily/weekly/interval calculation, and catch-up policy', async t => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-sched-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const shared = loadArkTS('@dda/workbench-shared');
  const { LocalScheduleStore } = loadArkTS('services/LocalSchedules');

  const store = new LocalScheduleStore({ filesDir });
  const now = new Date('2026-12-24T08:00:00Z').getTime();

  const created = await store.create({
    name: '每日巡检',
    description: 'check git status',
    prompt: '检查项目状态',
    enabled: true,
    schedule: { kind: 'interval', intervalMinutes: 10, timezone: 'UTC' },
    projectId: 'default',
    threadMode: 'reuse_thread',
    catchUpPolicy: 'run_once'
  }, now);

  assert.equal(created.name, '每日巡检');
  assert.equal(created.nextRunAtMs, now + 10 * 60000);

  const dueBefore = await store.pollDueSchedules(now + 5 * 60000);
  assert.equal(dueBefore.length, 0);

  const dueNow = await store.pollDueSchedules(now + 11 * 60000);
  assert.equal(dueNow.length, 1);
  assert.equal(dueNow[0].id, created.id);

  // Skip missed policy skips overdue > 5 min
  const skipped = await store.create({
    name: '可跳过任务',
    description: '',
    prompt: 'ping',
    enabled: true,
    schedule: { kind: 'interval', intervalMinutes: 5, timezone: 'UTC' },
    projectId: 'default',
    threadMode: 'new_thread',
    catchUpPolicy: 'skip_missed'
  }, now);
  const dueSkip = await store.pollDueSchedules(now + 20 * 60000);
  assert.equal(dueSkip.some(s => s.id === skipped.id), false);
  const reloadedSkipped = await store.get(skipped.id);
  assert.equal(reloadedSkipped.lastStatus, 'SKIPPED');

  const cronNext = shared.computeNextScheduleRunAtMs({ kind: 'cron', cron: '30 9 * * 1-5', timezone: 'UTC' }, now);
  assert.ok(cronNext > now);
});

test('LocalModelTransport executes two distinct threads concurrently without blocking or cross-talk', async t => {
  const filesDir = await mkdtemp(join(tmpdir(), 'dda-multi-'));
  t.after(() => rm(filesDir, { recursive: true, force: true }));
  const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
  const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');
  const { SessionEventKind } = loadArkTS('models/CodexTypes');

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) { raw += chunk; }
    const body = JSON.parse(raw);
    const promptText = body.messages[body.messages.length - 1].content;
    const delay = promptText.includes('slow') ? 120 : 20;
    await new Promise(r => setTimeout(r, delay));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: 'REPLY:' + promptText }, finish_reason: 'stop' }] }) + '\n\n');
    res.write('data: [DONE]\n\n');
    res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());

  const workspace = new LocalWorkspace({ filesDir });
  await workspace.initialize();
  const transport = new LocalModelTransport(workspace);
  const eventsByThread = new Map();
  await transport.connect(ev => {
    if (!ev.threadId) { return; }
    const arr = eventsByThread.get(ev.threadId) ?? [];
    arr.push(ev);
    eventsByThread.set(ev.threadId, arr);
  });
  transport.configure({ baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'mock-m', apiKey: 'sk-test-secret-key' });

  transport.prepareTurnForThread('thread-A', { history: [], instructions: '' });
  transport.prepareTurnForThread('thread-B', { history: [], instructions: '' });

  const [runA, runB] = await Promise.all([
    transport.sendTurn('thread-A', 'slow-task'),
    transport.sendTurn('thread-B', 'fast-task')
  ]);
  assert.ok(runA && runB && runA !== runB);
  const aText = (eventsByThread.get('thread-A') ?? []).filter(e => e.kind === SessionEventKind.AssistantDelta).map(e => e.text).join('');
  const bText = (eventsByThread.get('thread-B') ?? []).filter(e => e.kind === SessionEventKind.AssistantDelta).map(e => e.text).join('');
  assert.equal(aText, 'REPLY:slow-task');
  assert.equal(bText, 'REPLY:fast-task');
  assert.equal(transport.isThreadRunning('thread-A'), false);
  assert.equal(transport.isThreadRunning('thread-B'), false);
});

test('LocalNotifications publishes deduplicated system notifications via NotificationKit', async () => {
  __clearPublishedNotifications();
  const { deliverWorkbenchNotice } = loadArkTS('services/LocalNotifications');
  const first = await deliverWorkbenchNotice({
    kind: 'approval_required',
    title: '等待审批',
    body: '后台任务请求写入文件',
    dedupeKey: 'apr-1'
  }, true);
  const dup = await deliverWorkbenchNotice({
    kind: 'approval_required',
    title: '等待审批',
    body: '后台任务请求写入文件',
    dedupeKey: 'apr-1'
  }, true);
  assert.equal(first, true);
  assert.equal(dup, false);
  assert.equal(__getPublishedNotifications().length, 1);
});
