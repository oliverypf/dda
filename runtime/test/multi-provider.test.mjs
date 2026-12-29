import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  loadModelConfig,
  resolveModelConfig,
  validateModelConfig
} from '../src/model-config.mjs';
import {
  normalizeContextModelId,
  parseQualifiedModelRef,
  formatQualifiedModelId
} from '../src/model-context-limits.mjs';
import {
  anthropicMessagesPayload,
  createAnthropicStreamParser,
  resolveAnthropicEndpoint
} from '../src/plugins/model-anthropic.mjs';
import { providerTokenUsage } from '../src/model-usage.mjs';
import {
  fetchProviderModels,
  resolveCatalogTarget,
  saveProviderModelCatalog,
  showProviderCatalog
} from '../src/provider-model-catalog.mjs';
import { runProviderCommand } from '../src/provider-tools.mjs';
import { runWithCliContext } from '../src/host/cli-args-and-commands.mjs';
import { selectVisionModelEntry } from '../src/vision-model.mjs';
import { selectSubagentModelEntry } from '../src/subagent-runtime.mjs';
import { createModelRegistry } from '../src/model-registry.mjs';

test('qualified model refs parse, format, and normalize context model ids', () => {
  assert.deepEqual(parseQualifiedModelRef('siliconflow::deepseek-ai/DeepSeek-V3'), {
    providerId: 'siliconflow',
    modelId: 'deepseek-ai/DeepSeek-V3'
  });
  assert.deepEqual(parseQualifiedModelRef('ollama::qwen3:8b'), {
    providerId: 'ollama',
    modelId: 'qwen3:8b'
  });
  assert.deepEqual(parseQualifiedModelRef('gpt-4.1'), {
    providerId: undefined,
    modelId: 'gpt-4.1'
  });
  assert.equal(formatQualifiedModelId('anthropic', 'claude-sonnet-4-20250514'), 'anthropic::claude-sonnet-4-20250514');
  assert.equal(normalizeContextModelId('siliconflow::deepseek-ai/DeepSeek-V3'), 'deepseek-v3');
  assert.equal(normalizeContextModelId('anthropic::claude-sonnet-4-20250514'), 'claude-sonnet-4-20250514');
});

test('multi-provider config validates, resolves across providers without leaking routes, and synthesizes models[]', () => {
  const fileConfig = validateModelConfig({
    schemaVersion: '1.0',
    activeProviderId: 'opencode',
    providers: [
      {
        id: 'opencode',
        name: 'OpenCode Go',
        enabled: true,
        provider: 'openai-chat',
        protocol: 'chat-completions',
        model: 'mimo-v2.5-pro',
        baseURL: 'https://opencode.ai/zen/go/v1',
        apiKeyEnv: 'OPENCODE_GO_API_KEY',
        sessionHeader: 'x-opencode-session',
        headers: { 'x-vendor': 'opencode' }
      },
      {
        id: 'claude',
        name: 'Anthropic Claude',
        enabled: true,
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        baseURL: 'https://api.anthropic.com/v1',
        apiKeyEnv: 'ANTHROPIC_API_KEY'
      },
      {
        id: 'sf',
        name: 'SiliconFlow',
        enabled: true,
        provider: 'compatible',
        protocol: 'chat-completions',
        model: 'deepseek-ai/DeepSeek-V3',
        baseURL: 'https://api.siliconflow.cn/v1',
        apiKeyEnv: 'SILICONFLOW_API_KEY'
      },
      {
        id: 'disabled-one',
        name: 'Disabled',
        enabled: false,
        provider: 'compatible',
        protocol: 'chat-completions',
        model: 'disabled-model',
        baseURL: 'https://disabled.example/v1'
      }
    ],
    providerModelCatalogs: [
      { providerKey: 'sf', models: [{ id: 'Qwen/Qwen3-235B', displayName: 'Qwen3 235B' }] }
    ]
  });

  // Default resolves to activeProviderId (`opencode`)
  const defaultResolved = resolveModelConfig({ fileConfig, env: {} });
  assert.equal(defaultResolved.activeProviderId, 'opencode');
  assert.equal(defaultResolved.provider, 'openai-chat');
  assert.equal(defaultResolved.model, 'mimo-v2.5-pro');
  assert.equal(defaultResolved.sessionHeader, 'x-opencode-session');
  assert.equal(defaultResolved.models.some((m) => m.modelId === 'claude::claude-sonnet-4-20250514'), true);
  assert.equal(defaultResolved.models.some((m) => m.modelId === 'sf::Qwen/Qwen3-235B'), true);
  assert.equal(defaultResolved.models.some((m) => m.modelId.startsWith('disabled-one::')), false);

  // Explicit --provider-id switches route with zero header/sessionHeader leakage
  const byId = resolveModelConfig({ fileConfig, overrides: { providerId: 'claude' }, env: {} });
  assert.equal(byId.activeProviderId, 'claude');
  assert.equal(byId.provider, 'anthropic');
  assert.equal(byId.protocol, 'anthropic-messages');
  assert.equal(byId.model, 'claude-sonnet-4-20250514');
  assert.equal(byId.baseURL, 'https://api.anthropic.com/v1');
  assert.equal(byId.apiKeyEnv, 'ANTHROPIC_API_KEY');
  assert.equal(byId.sessionHeader, undefined);
  assert.equal(byId.headers, undefined);

  // Qualified model ref (`providerId::modelId`) routes directly
  const byQualified = resolveModelConfig({ fileConfig, overrides: { model: 'sf::Qwen/Qwen3-235B' }, env: {} });
  assert.equal(byQualified.activeProviderId, 'sf');
  assert.equal(byQualified.provider, 'compatible');
  assert.equal(byQualified.model, 'Qwen/Qwen3-235B');
  assert.equal(byQualified.baseURL, 'https://api.siliconflow.cn/v1');
  assert.equal(byQualified.apiKeyEnv, 'SILICONFLOW_API_KEY');
  assert.equal(byQualified.sessionHeader, undefined);

  // Bare model ref present in another enabled provider's catalog routes there
  const byBare = resolveModelConfig({ fileConfig, overrides: { model: 'deepseek-ai/DeepSeek-V3' }, env: {} });
  assert.equal(byBare.activeProviderId, 'sf');
  assert.equal(byBare.model, 'deepseek-ai/DeepSeek-V3');

  // Disabled and unknown provider IDs fail closed
  assert.throws(() => resolveModelConfig({ fileConfig, overrides: { providerId: 'disabled-one' }, env: {} }), /MODEL_CONFIG_PROVIDER_DISABLED:disabled-one/);
  assert.throws(() => resolveModelConfig({ fileConfig, overrides: { providerId: 'missing' }, env: {} }), /MODEL_CONFIG_UNKNOWN_PROVIDER_ID:missing/);

  // Protocol mismatch rejected
  assert.throws(() => validateModelConfig({ provider: 'anthropic', protocol: 'chat-completions', model: 'claude-sonnet-4-20250514' }), /MODEL_CONFIG_INVALID_FIELD|UNKNOWN/);
});

test('Anthropic adapter resolves endpoints, builds coalesced payloads, parses SSE + thinking + tools + usage', () => {
  assert.equal(resolveAnthropicEndpoint({ baseURL: 'https://api.anthropic.com/v1' }), 'https://api.anthropic.com/v1/messages');
  assert.equal(resolveAnthropicEndpoint({ baseURL: 'https://proxy.example' }), 'https://proxy.example/v1/messages');
  assert.equal(resolveAnthropicEndpoint({ baseURL: 'https://proxy.example/v1/messages' }), 'https://proxy.example/v1/messages');

  const payload = anthropicMessagesPayload({
    model: 'claude-sonnet-4-20250514',
    options: { reasoningEffort: 'high' },
    request: {
      system: 'Be concise.',
      temperature: 0.2,
      tools: [{ name: 'workspace.read', description: 'Read file', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Inspect this' }, { type: 'input-image', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Calling tools' }, { type: 'tool-call', id: 'tu_1', name: 'workspace.read', arguments: '{"path":"a.txt"}' }, { type: 'tool-call', id: 'tu_2', name: 'workspace.read', arguments: '{"path":"b.txt"}' }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'tu_1', content: 'A' }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'tu_2', content: 'B' }] }
      ]
    }
  });
  assert.equal(payload.system, 'Be concise.');
  assert.equal(payload.temperature, undefined);
  assert.deepEqual(payload.thinking, { type: 'enabled', budget_tokens: 8192 });
  assert.ok(payload.max_tokens >= 10240);
  // Consecutive tool results must be coalesced into ONE user turn
  assert.equal(payload.messages.length, 3);
  assert.equal(payload.messages[0].content[1].type, 'image');
  assert.equal(payload.messages[2].role, 'user');
  assert.equal(payload.messages[2].content.length, 2);
  assert.equal(payload.messages[2].content[0].type, 'tool_result');
  assert.equal(payload.messages[2].content[1].type, 'tool_result');
  assert.equal(payload.tools[0].name, 'workspace__read');

  const parser = createAnthropicStreamParser();
  const emitted = [
    ...parser.consume('message_start', { type: 'message_start', message: { usage: { input_tokens: 100, cache_read_input_tokens: 50, cache_creation_input_tokens: 20, output_tokens: 0 } } }),
    ...parser.consume('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    ...parser.consume('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } }),
    ...parser.consume('content_block_stop', { type: 'content_block_stop', index: 0 }),
    ...parser.consume('content_block_start', { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } }),
    ...parser.consume('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Done' } }),
    ...parser.consume('content_block_stop', { type: 'content_block_stop', index: 1 }),
    ...parser.consume('content_block_start', { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu_9', name: 'workspace__read', input: {} } }),
    ...parser.consume('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"path":"' } }),
    ...parser.consume('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: 'x.js"}' } }),
    ...parser.consume('content_block_stop', { type: 'content_block_stop', index: 2 }),
    ...parser.consume('message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 30 } }),
    ...parser.consume('message_stop', { type: 'message_stop' })
  ];
  assert.deepEqual(emitted[0], { type: 'reasoning-delta', text: 'hmm' });
  assert.deepEqual(emitted[1], { type: 'text-delta', text: 'Done' });
  assert.deepEqual(emitted[2], { type: 'tool-call', id: 'tu_9', name: 'workspace.read', arguments: '{"path":"x.js"}' });
  assert.deepEqual(emitted[3], { type: 'usage', usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 50 } });
  assert.deepEqual(emitted[4], { type: 'finish', reason: { kind: 'tool-calls' } });

  assert.deepEqual(providerTokenUsage({ input_tokens: 40, output_tokens: 10 }, 'anthropic-messages'), {
    inputTokens: 40,
    outputTokens: 10
  });
});

test('provider model catalog supports Anthropic x-api-key and per-providerId show/save', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-multi-cat-'));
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
      { id: 'opencode-go', name: 'OpenCode Go', enabled: true, provider: 'openai-chat', protocol: 'chat-completions', model: 'mimo-v2.5-pro', baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY' },
      { id: 'claude', name: 'Claude', enabled: true, provider: 'anthropic', protocol: 'anthropic-messages', model: 'claude-sonnet-4-20250514', baseURL: 'https://api.anthropic.com/v1', apiKeyEnv: 'ANTHROPIC_API_KEY' }
    ],
    providerModelCatalogs: [
      { providerKey: 'opencode-go', models: [{ id: 'mimo-v2.5-pro', displayName: 'MiMo' }] }
    ]
  }, null, 2));

  let captured;
  const fetched = await fetchProviderModels({
    route: { providerId: 'claude', provider: 'anthropic', baseURL: 'https://api.anthropic.com/v1', apiKeyEnv: 'ANTHROPIC_API_KEY' },
    env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return { ok: true, json: async () => ({ data: [{ id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4' }] }) };
    }
  });
  assert.equal(fetched.ok, true);
  assert.equal(fetched.providerKey, 'claude');
  assert.equal(captured.url, 'https://api.anthropic.com/v1/models');
  assert.equal(captured.init.headers['x-api-key'], 'sk-ant-test');
  assert.equal(captured.init.headers['anthropic-version'], '2023-06-01');
  assert.equal(captured.init.headers.authorization, undefined);

  const saved = await saveProviderModelCatalog({
    configPath,
    providerId: 'claude',
    providerKey: 'claude',
    checkedIds: ['claude-sonnet-4-20250514'],
    remote: [{ id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4' }]
  });
  assert.equal(saved.ok, true);

  const shown = await showProviderCatalog(configPath, { providerId: 'claude' });
  assert.equal(shown.ok, true);
  assert.equal(shown.providerKey, 'claude');
  assert.equal(shown.allProviders.length, 2);
  assert.equal(shown.models[0].id, 'claude-sonnet-4-20250514');
});

test('provider-tools seeds legacy top-level route and supports add/list/use/disable/remove', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-prov-tools-'));
  const configPath = join(dir, 'model-config.json');
  await writeFile(configPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'mimo-v2.5-pro',
    baseURL: 'https://opencode.ai/zen/go/v1',
    apiKeyEnv: 'OPENCODE_GO_API_KEY',
    sessionHeader: 'x-opencode-session'
  }, null, 2));

  const call = (args) => runWithCliContext({ command: 'provider', args: [...args, '--config', configPath] }, () => runProviderCommand());

  const presets = await call(['presets']);
  assert.ok(presets.presets.length >= 12);

  const added = await call(['add', '--preset', 'anthropic']);
  assert.equal(added.ok, true);
  assert.equal(added.provider.id, 'anthropic');

  const listed = await call(['list']);
  assert.equal(listed.providers.length, 2);
  assert.equal(listed.activeProviderId, 'opencode-go');

  const switched = await call(['use', '--provider-id', 'anthropic']);
  assert.equal(switched.activeProviderId, 'anthropic');
  const onDisk = await loadModelConfig(configPath);
  assert.equal(onDisk.provider, 'anthropic');
  assert.equal(onDisk.protocol, 'anthropic-messages');
  assert.equal(onDisk.sessionHeader, undefined);

  const disabled = await call(['disable', '--provider-id', 'anthropic']);
  assert.equal(disabled.activeProviderId, 'opencode-go');

  const removed = await call(['remove', '--provider-id', 'anthropic']);
  assert.equal(removed.providers.length, 1);
  assert.equal(removed.activeProviderId, 'opencode-go');
});

test('cross-provider vision, subagent selection, and model registry accept anthropic and qualified refs', () => {
  const modelConfig = {
    provider: 'deepseek',
    protocol: 'deepseek-harness',
    model: 'deepseek-chat',
    visionModel: 'claude::claude-sonnet-4-20250514',
    activeProviderId: 'deepseek',
    providers: [
      { id: 'deepseek', name: 'DeepSeek', enabled: true, provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat', baseURL: 'https://api.deepseek.com', apiKeyEnv: 'DEEPSEEK_API_KEY' },
      { id: 'claude', name: 'Claude', enabled: true, provider: 'anthropic', protocol: 'anthropic-messages', model: 'claude-sonnet-4-20250514', baseURL: 'https://api.anthropic.com/v1', apiKeyEnv: 'ANTHROPIC_API_KEY' }
    ]
  };
  const vision = selectVisionModelEntry(modelConfig, { provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat', stream: async function* () {} });
  assert.equal(vision.available, true);
  assert.equal(vision.entry.provider, 'anthropic');
  assert.equal(vision.entry.protocol, 'anthropic-messages');
  assert.equal(vision.entry.model, 'claude-sonnet-4-20250514');
  assert.equal(vision.entry.apiKeyEnv, 'ANTHROPIC_API_KEY');

  const sub = selectSubagentModelEntry(modelConfig, { modelId: 'claude::claude-sonnet-4-20250514' });
  assert.equal(sub.provider, 'anthropic');
  assert.equal(sub.model, 'claude-sonnet-4-20250514');

  const registry = createModelRegistry();
  const reg = registry.register({
    modelId: 'claude::claude-sonnet-4-20250514',
    provider: 'anthropic',
    protocol: 'anthropic-messages',
    model: 'claude-sonnet-4-20250514',
    apiKeyEnv: 'ANTHROPIC_API_KEY'
  });
  assert.equal(reg.provider, 'anthropic');
  assert.equal(reg.protocol, 'anthropic-messages');
});
