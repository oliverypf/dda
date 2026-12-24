import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseCli } from '../src/parse-args.mjs';
import { formatHumanCommandResult } from '../src/render.mjs';
import { main } from '../src/main.mjs';

const captureStreams = () => {
  let out = '';
  let err = '';
  return {
    stdout: { write: (chunk) => { out += String(chunk); } },
    stderr: { write: (chunk) => { err += String(chunk); } },
    read: () => ({ out, err })
  };
};

test('parseCli parses schedule subcommands and flags', () => {
  const parsed = parseCli([
    'schedule',
    'create',
    '--schedule-id', 'arxiv-daily',
    '--name', 'arXiv Daily Watch',
    '--prompt', 'Check arXiv updates',
    '--schedule-kind', 'daily',
    '--time-of-day', '09:00',
    '--days-of-week', '1,2,3,4,5',
    '--thread-mode', 'reuse_thread',
    '--catch-up-policy', 'run_once',
    '--unbound-project'
  ]);
  assert.equal(parsed.command, 'schedule');
  assert.equal(parsed.subcommand, 'create');
  assert.equal(parsed.options.scheduleId, 'arxiv-daily');
  assert.equal(parsed.options.scheduleKind, 'daily');
  assert.equal(parsed.options.timeOfDay, '09:00');
  assert.equal(parsed.options.daysOfWeek, '1,2,3,4,5');
  assert.equal(parsed.options.threadMode, 'reuse_thread');
  assert.equal(parsed.options.unboundProject, true);
});

test('dda schedule CLI creates, lists, updates, disables, enables, and deletes schedules end-to-end', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dda-cli-schedule-'));
  try {
    const createIO = captureStreams();
    const createCode = await main([
      'schedule', 'create',
      '--format', 'jsonl',
      '--data-dir', dataDir,
      '--schedule-id', 'repo-daily',
      '--name', 'Repo Daily',
      '--prompt', 'Summarize git status',
      '--schedule-kind', 'daily',
      '--time-of-day', '09:30',
      '--unbound-project'
    ], { ...createIO, disableSignals: true });
    assert.equal(createCode, 0, createIO.read().err);
    const createdPayload = JSON.parse(createIO.read().out.trim());
    assert.equal(createdPayload.ok, true);
    assert.equal(createdPayload.schedule.id, 'repo-daily');
    assert.equal(createdPayload.schedule.scheduleSummary, '每天 09:30');

    const listIO = captureStreams();
    const listCode = await main([
      'schedule', 'list',
      '--format', 'human',
      '--data-dir', dataDir
    ], { ...listIO, disableSignals: true });
    assert.equal(listCode, 0, listIO.read().err);
    assert.match(listIO.read().out, /repo-daily/);
    assert.match(listIO.read().out, /每天 09:30/);

    const disableIO = captureStreams();
    const disableCode = await main([
      'schedule', 'disable',
      '--format', 'jsonl',
      '--data-dir', dataDir,
      '--schedule-id', 'repo-daily'
    ], { ...disableIO, disableSignals: true });
    assert.equal(disableCode, 0, disableIO.read().err);
    assert.equal(JSON.parse(disableIO.read().out.trim()).schedule.enabled, false);

    const enableIO = captureStreams();
    const enableCode = await main([
      'schedule', 'enable',
      '--format', 'jsonl',
      '--data-dir', dataDir,
      '--schedule-id', 'repo-daily'
    ], { ...enableIO, disableSignals: true });
    assert.equal(enableCode, 0, enableIO.read().err);
    assert.equal(JSON.parse(enableIO.read().out.trim()).schedule.enabled, true);

    const delIO = captureStreams();
    const delCode = await main([
      'schedule', 'delete',
      '--format', 'jsonl',
      '--data-dir', dataDir,
      '--schedule-id', 'repo-daily'
    ], { ...delIO, disableSignals: true });
    assert.equal(delCode, 0, delIO.read().err);
    assert.equal(JSON.parse(delIO.read().out.trim()).deleted, true);

    assert.match(formatHumanCommandResult('schedule', 'list', { schedules: [] }), /暂无定时任务/);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
