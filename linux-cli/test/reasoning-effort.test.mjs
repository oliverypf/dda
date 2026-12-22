import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenOnFetchablePort } from '../../runtime/test/helpers/listen-loopback.mjs';
import { parseCli } from '../src/parse-args.mjs';
import { main } from '../src/main.mjs';

const sink = () => ({ text: '', write(chunk) { this.text += chunk; return true; } });

test('parseCli validates --reasoning-effort values and normalizes none to off', () => {
  for (const effort of ['auto', 'off', 'low', 'medium', 'high', 'max']) {
    const parsed = parseCli(['task', '--workspace', '.', '--prompt', 'hi', '--reasoning-effort', effort]);
    assert.equal(parsed.options.reasoningEffort, effort);
  }
  const normalized = parseCli(['task', '--workspace', '.', '--prompt', 'hi', '--reasoning-effort=NONE']);
  assert.equal(normalized.options.reasoningEffort, 'off');

  assert.throws(
    () => parseCli(['task', '--workspace', '.', '--prompt', 'hi', '--reasoning-effort', 'extreme']),
    (err) => err?.code === 'ARGUMENT_INVALID'
  );
});

test('CLI task command forwards --reasoning-effort to the runtime model request', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-cli-effort-'));
  const workspace = join(root, 'repo');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'README.md'), 'hello\n');

  const seenBodies = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    seenBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'done' }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);

  const configPath = join(root, 'model-config.json');
  await writeFile(configPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'compatible',
    protocol: 'chat-completions',
    model: 'test-model',
    endpoint: `http://127.0.0.1:${server.address().port}/chat/completions`,
    apiKeyEnv: 'TEST_CLI_EFFORT_KEY'
  }));

  const env = {
    PATH: process.env.PATH,
    HOME: join(root, 'home'),
    LOCALAPPDATA: join(root, 'localappdata'),
    LANG: 'C',
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
    DDA_PLATFORM: 'linux-cli',
    TEST_CLI_EFFORT_KEY: 'secret-token'
  };
  await mkdir(env.HOME, { recursive: true });
  await mkdir(env.LOCALAPPDATA, { recursive: true });

  const stdout = sink();
  const stderr = sink();
  const code = await main([
    'task',
    '--format', 'jsonl',
    '--approval-mode', 'deny',
    '--config', configPath,
    '--workspace', workspace,
    '--reasoning-effort', 'high',
    '--prompt', 'Reply with done.'
  ], { stdout, stderr, env, isTTY: false, stdoutIsTTY: false, approvalTTY: false });

  assert.equal(code, 0, stderr.text || stdout.text);
  assert.ok(seenBodies.length >= 1, 'expected at least one model request');
  assert.equal(seenBodies[0].reasoning_effort, 'high');
});
