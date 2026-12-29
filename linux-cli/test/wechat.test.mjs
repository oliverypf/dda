import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { main } from '../src/main.mjs';
import { formatHumanCommandResult } from '../src/render.mjs';

function makeStreams() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let outText = '';
  let errText = '';
  stdout.on('data', (c) => { outText += String(c); });
  stderr.on('data', (c) => { errText += String(c); });
  return { stdout, stderr, out: () => outText, err: () => errText };
}

test('linux-cli wechat command suite (status, config, enable, disable, logout)', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dda-cli-wechat-'));
  const wechatConfig = join(dataDir, 'wechat.json');
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const env = { ...process.env, DDA_DATA_DIR: dataDir, DDA_PLATFORM: 'linux-cli' };

  const s1 = makeStreams();
  const code1 = await main(['wechat', 'status', '--format', 'jsonl', '--wechat-config', wechatConfig], {
    stdout: s1.stdout,
    stderr: s1.stderr,
    env,
    isTTY: false,
    disableSignals: true
  });
  assert.equal(code1, 0, s1.err());
  const statusJson = JSON.parse(s1.out().trim());
  assert.equal(statusJson.ok, true);
  assert.equal(statusJson.state.bound, false);

  const s2 = makeStreams();
  const code2 = await main([
    'wechat', 'config', '--format', 'jsonl',
    '--wechat-config', wechatConfig,
    '--thread-mode', 'new_thread',
    '--remote-approval', 'false',
    '--allowed-users', 'alice@im.wechat,bob@im.wechat'
  ], {
    stdout: s2.stdout,
    stderr: s2.stderr,
    env,
    isTTY: false,
    disableSignals: true
  });
  assert.equal(code2, 0, s2.err());
  const cfgJson = JSON.parse(s2.out().trim());
  assert.equal(cfgJson.config.threadMode, 'new_thread');
  assert.equal(cfgJson.config.remoteApproval, false);
  assert.deepEqual(cfgJson.config.allowedUsers, ['alice@im.wechat', 'bob@im.wechat']);

  const s3 = makeStreams();
  const code3 = await main(['wechat', 'enable', '--format', 'jsonl', '--wechat-config', wechatConfig], {
    stdout: s3.stdout, stderr: s3.stderr, env, isTTY: false, disableSignals: true
  });
  assert.equal(code3, 0, s3.err());
  assert.equal(JSON.parse(s3.out().trim()).config.enabled, true);

  const s4 = makeStreams();
  const code4 = await main(['wechat', 'disable', '--format', 'jsonl', '--wechat-config', wechatConfig], {
    stdout: s4.stdout, stderr: s4.stderr, env, isTTY: false, disableSignals: true
  });
  assert.equal(code4, 0, s4.err());
  assert.equal(JSON.parse(s4.out().trim()).config.enabled, false);

  const s5 = makeStreams();
  const code5 = await main(['wechat', 'logout', '--format', 'jsonl', '--wechat-config', wechatConfig], {
    stdout: s5.stdout, stderr: s5.stderr, env, isTTY: false, disableSignals: true
  });
  assert.equal(code5, 0, s5.err());
  assert.equal(JSON.parse(s5.out().trim()).loggedOut, true);

  // Verify --image flag parses cleanly and forwards through linux-cli.
  const sImg = makeStreams();
  const codeImg = await main(['wechat', 'send', '--format', 'jsonl', '--wechat-config', wechatConfig, '--image', 'nonexistent.png', '--text', 'caption'], {
    stdout: sImg.stdout, stderr: sImg.stderr, env, isTTY: false, disableSignals: true
  });
  assert.equal(codeImg, 1);
  assert.equal(JSON.parse(sImg.out().trim()).error.code, 'WECHAT_NOT_BOUND');
});

test('linux-cli render formats wechat QR and status cleanly for humans', () => {
  const qrOut = formatHumanCommandResult('wechat', 'qr-start', {
    ok: true,
    qrTerminal: '██▀▄',
    qrcodeImgContent: 'https://ilinkai.weixin.qq.com/qr/1'
  });
  assert.match(qrOut, /扫码绑定/);
  assert.match(qrOut, /██▀▄/);

  const statusOut = formatHumanCommandResult('wechat', 'status', {
    ok: true,
    config: { enabled: true, ownerUserId: 'me@im.wechat', botId: 'bot@im.bot', unboundProject: true, threadMode: 'reuse_thread' },
    state: { bound: true, tokenExpired: false, recentMessages: [{ direction: 'IN', status: 'RECEIVED', userId: 'me@im.wechat', preview: 'hello' }] }
  });
  assert.match(statusOut, /已绑定/);
  assert.match(statusOut, /me@im.wechat/);
  assert.match(statusOut, /hello/);
});
