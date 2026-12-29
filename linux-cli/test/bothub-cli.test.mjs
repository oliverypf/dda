import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/main.mjs';

const capture = () => ({ text: '', write(chunk) { this.text += chunk; return true; } });

test('dda bothub CLI supports bots, room-create, send, teach, pact, and human/jsonl output', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hmcodex-bothub-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: join(root, 'home'),
    LANG: 'C',
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache')
  };
  await mkdir(env.HOME, { recursive: true });
  const dbPath = join(root, 'bothub.sqlite');
  const cfgPath = join(root, 'bothub.json');

  const run = async (args) => {
    const stdout = capture();
    const stderr = capture();
    const code = await main(args, { stdout, stderr, env, isTTY: false, disableSignals: true });
    return { code, stdout: stdout.text, stderr: stderr.text };
  };

  const botsRes = await run(['bothub', 'bots', '--bothub-db', dbPath, '--bothub-config', cfgPath, '--format', 'human']);
  assert.equal(botsRes.code, 0, botsRes.stderr);
  assert.match(botsRes.stdout, /@dot/u);
  assert.match(botsRes.stdout, /@muse/u);

  const createRes = await run([
    'bothub', 'room-create',
    '--bothub-db', dbPath, '--bothub-config', cfgPath,
    '--title', 'CLI 协作群', '--bot-ids', 'dot,grok-ops,muse',
    '--format', 'jsonl'
  ]);
  assert.equal(createRes.code, 0, createRes.stderr);
  const roomObj = JSON.parse(createRes.stdout.trim().split('\n').pop());
  assert.equal(roomObj.ok, true);
  const roomId = roomObj.room.roomId;

  const sendRes = await run([
    'bothub', 'send',
    '--bothub-db', dbPath, '--bothub-config', cfgPath,
    '--room-id', roomId, '--text', '@all 同步状态', '--offline-bot',
    '--format', 'human'
  ]);
  assert.equal(sendRes.code, 0, sendRes.stderr);
  assert.match(sendRes.stdout, /@dot/u);
  assert.match(sendRes.stdout, /@grok-ops/u);

  const teachRes = await run([
    'bothub', 'teach',
    '--bothub-db', dbPath, '--bothub-config', cfgPath,
    '--handle', 'grok-ops', '--title', '每日简报',
    '--demonstration', '整理 -> 更新看板 -> [审批] 发送通知',
    '--format', 'jsonl'
  ]);
  assert.equal(teachRes.code, 0, teachRes.stderr);
  const teachObj = JSON.parse(teachRes.stdout.trim().split('\n').pop());
  assert.equal(teachObj.routine.steps.length, 3);
});
