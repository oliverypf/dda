import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/main.mjs';

const capture = () => ({ text: '', write(chunk) { this.text += chunk; return true; } });

const isolatedEnv = async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hmcodex-sa-cli-'));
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
  return { root, env };
};

const run = async (args, env) => {
  const stdout = capture();
  const stderr = capture();
  const code = await main(args, { stdout, stderr, env, isTTY: false, disableSignals: true });
  return { code, stdout: stdout.text, stderr: stderr.text };
};

test('dda superagent CLI supports config, submit, Thread pass-through, tickets, status, stop, and watchdog', async (t) => {
  const { root, env } = await isolatedEnv(t);
  const dbPath = join(root, 'sa.sqlite');
  const cfgPath = join(root, 'sa.json');

  const cfgRes = await run([
    'superagent', 'update-config',
    '--superagent-db', dbPath,
    '--superagent-config', cfgPath,
    '--max-workers', '4',
    '--allowed-paths', 'src,docs',
    '--format', 'jsonl'
  ], env);
  assert.equal(cfgRes.code, 0, cfgRes.stderr);
  const cfgObj = JSON.parse(cfgRes.stdout.trim().split('\n').pop());
  assert.equal(cfgObj.ok, true);
  assert.equal(cfgObj.config.maxConcurrentWorkers, 4);

  const sub1 = await run([
    'superagent', 'submit',
    '--superagent-db', dbPath,
    '--superagent-config', cfgPath,
    '--thread-key', 'local:cli:t1',
    '--text', 'Build feature X',
    '--offline-router',
    '--format', 'jsonl'
  ], env);
  assert.equal(sub1.code, 0, sub1.stderr);
  const obj1 = JSON.parse(sub1.stdout.trim().split('\n').pop());
  assert.equal(obj1.route, 'SLOW_ROUTER');
  assert.equal(obj1.routerCalled, false);
  assert.ok(obj1.ticket?.ticketId);
  const ticketId = obj1.ticket.ticketId;

  // Second message on same thread passes straight through.
  const sub2 = await run([
    'superagent', 'submit',
    '--superagent-db', dbPath,
    '--superagent-config', cfgPath,
    '--thread-key', 'local:cli:t1',
    '--text', 'Add unit tests too',
    '--offline-router',
    '--format', 'human'
  ], env);
  assert.equal(sub2.code, 0, sub2.stderr);
  assert.match(sub2.stdout, /Thread 直通/u);

  const statusRes = await run([
    'superagent', 'status',
    '--superagent-db', dbPath,
    '--superagent-config', cfgPath,
    '--format', 'human'
  ], env);
  assert.equal(statusRes.code, 0, statusRes.stderr);
  assert.match(statusRes.stdout, /SuperAgent 状态/u);
  assert.match(statusRes.stdout, new RegExp(ticketId));

  const wdRes = await run([
    'superagent', 'watchdog',
    '--superagent-db', dbPath,
    '--superagent-config', cfgPath,
    '--format', 'jsonl'
  ], env);
  assert.equal(wdRes.code, 0, wdRes.stderr);
  const wdObj = JSON.parse(wdRes.stdout.trim().split('\n').pop());
  assert.equal(wdObj.ok, true);

  const stopRes = await run([
    'superagent', 'stop',
    '--superagent-db', dbPath,
    '--superagent-config', cfgPath,
    '--ticket-id', ticketId,
    '--format', 'jsonl'
  ], env);
  assert.equal(stopRes.code, 0, stopRes.stderr);
  const stopObj = JSON.parse(stopRes.stdout.trim().split('\n').pop());
  assert.equal(stopObj.ticket.status, 'STOPPED');

  const chCfg = await run([
    'superagent', 'update-config',
    '--superagent-db', dbPath,
    '--superagent-config', cfgPath,
    '--github-repos', 'acme/demo',
    '--github-mention', '@dda',
    '--github-bridge', 'false',
    '--format', 'jsonl'
  ], env);
  assert.equal(chCfg.code, 0, chCfg.stderr);
  const chCfgObj = JSON.parse(chCfg.stdout.trim().split('\n').pop());
  assert.deepEqual(chCfgObj.config.githubBridge.repos, ['acme/demo']);
  assert.equal(chCfgObj.config.githubBridge.triggerMention, '@dda');

  const pollRes = await run([
    'superagent', 'poll-channels',
    '--superagent-db', dbPath,
    '--superagent-config', cfgPath,
    '--format', 'human'
  ], env);
  assert.equal(pollRes.code, 0, pollRes.stderr);
  assert.match(pollRes.stdout, /外部渠道轮询完成/u);
});
