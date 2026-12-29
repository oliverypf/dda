import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { main, providerKeyNames } from '../src/main.mjs';

const runCli = async (argv, env = {}) => {
  let stdout = '';
  let stderr = '';
  const code = await main(argv, {
    env: { ...process.env, ...env },
    isTTY: false,
    stdoutIsTTY: false,
    approvalTTY: false,
    disableSignals: true,
    stdout: { write: (chunk) => { stdout += chunk; } },
    stderr: { write: (chunk) => { stderr += chunk; } }
  });
  return { code, stdout, stderr };
};

test('providerKeyNames forwards apiKeyEnv from all enabled providers and imageGeneration', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-cli-keys-'));
  const configPath = join(dir, 'model-config.json');
  await writeFile(configPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'mimo-v2.5-pro',
    baseURL: 'https://opencode.ai/zen/go/v1',
    apiKeyEnv: 'OPENCODE_GO_API_KEY',
    activeProviderId: 'opencode-go',
    providers: [
      { id: 'opencode-go', enabled: true, provider: 'openai-chat', model: 'mimo-v2.5-pro', baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' },
      { id: 'claude', enabled: true, provider: 'anthropic', model: 'claude-sonnet-4-20250514', baseURL: 'https://api.anthropic.com/v1', apiKeyEnv: 'ANTHROPIC_API_KEY' },
      { id: 'ds', enabled: true, provider: 'deepseek', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com' },
      { id: 'off', enabled: false, provider: 'compatible', model: 'm', baseURL: 'https://off.example/v1', apiKeyEnv: 'SHOULD_NOT_FORWARD' }
    ],
    imageGeneration: { enabled: true, apiKeyEnv: 'SILICONFLOW_API_KEY' }
  }));

  const keys = await providerKeyNames(configPath, {});
  assert.ok(keys.includes('OPENCODE_GO_API_KEY'));
  assert.ok(keys.includes('ANTHROPIC_API_KEY'));
  assert.ok(keys.includes('DEEPSEEK_API_KEY'));
  assert.ok(keys.includes('SILICONFLOW_API_KEY'));
  assert.ok(!keys.includes('SHOULD_NOT_FORWARD'));
});

test('dda provider CLI manages multiple providers end-to-end', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-cli-prov-'));
  const configPath = join(dir, 'model-config.json');
  const dataDir = join(dir, 'data');

  const presets = await runCli(['provider', 'presets', '--format', 'jsonl', '--config', configPath, '--data-dir', dataDir]);
  assert.equal(presets.code, 0);
  const presetsJson = JSON.parse(presets.stdout.trim());
  assert.equal(presetsJson.ok, true);
  assert.ok(presetsJson.presets.some((p) => p.id === 'anthropic'));

  const add1 = await runCli(['provider', 'add', '--preset', 'openai', '--format', 'jsonl', '--config', configPath, '--data-dir', dataDir]);
  assert.equal(add1.code, 0, add1.stderr || add1.stdout);

  const add2 = await runCli(['provider', 'add', '--preset', 'anthropic', '--set-active', '--format', 'jsonl', '--config', configPath, '--data-dir', dataDir]);
  assert.equal(add2.code, 0, add2.stderr || add2.stdout);
  const add2Json = JSON.parse(add2.stdout.trim());
  assert.equal(add2Json.activeProviderId, 'anthropic');

  const list = await runCli(['provider', 'list', '--format', 'jsonl', '--config', configPath, '--data-dir', dataDir]);
  assert.equal(list.code, 0);
  const listJson = JSON.parse(list.stdout.trim());
  assert.equal(listJson.providers.length, 2);

  const use = await runCli(['provider', 'use', '--provider-id', 'openai', '--format', 'jsonl', '--config', configPath, '--data-dir', dataDir]);
  assert.equal(use.code, 0);
  assert.equal(JSON.parse(use.stdout.trim()).activeProviderId, 'openai');

  const dis = await runCli(['provider', 'disable', '--provider-id', 'anthropic', '--format', 'jsonl', '--config', configPath, '--data-dir', dataDir]);
  assert.equal(dis.code, 0);
  assert.equal(JSON.parse(dis.stdout.trim()).provider.enabled, false);

  const rem = await runCli(['provider', 'remove', '--provider-id', 'anthropic', '--format', 'jsonl', '--config', configPath, '--data-dir', dataDir]);
  assert.equal(rem.code, 0);
  assert.equal(JSON.parse(rem.stdout.trim()).providers.length, 1);
});
