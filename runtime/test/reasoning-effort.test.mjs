import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Context } from '@deepseek-ai/cordis';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';
import { resolveModelConfig, resolveModelReasoningEffort, validateModelConfig, REASONING_EFFORTS } from '../src/model-config.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { createOpenAICompatiblePlugin, supportsOpenAICompatReasoningEffort } from '../src/plugins/model-openai.mjs';
import { normalizeDeepSeekReasoningEffort, resolveDeepSeekThinkingPolicy } from '../src/plugins/model-deepseek.mjs';
import { resolveRoundReasoningEffort, taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { createToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';

test('model-config validates, normalizes, and resolves reasoningEffort across CLI > file > env', () => {
  assert.deepEqual(REASONING_EFFORTS, ['auto', 'off', 'low', 'medium', 'high', 'max']);

  const validated = validateModelConfig({
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gpt-5',
    reasoningEffort: 'NONE',
    models: [
      {
        modelId: 'fast',
        provider: 'openai-chat',
        protocol: 'chat-completions',
        model: 'gpt-5-mini',
        reasoningEffort: 'low'
      }
    ]
  });
  assert.equal(validated.reasoningEffort, 'off');
  assert.equal(validated.models[0].reasoningEffort, 'low');

  assert.throws(() => validateModelConfig({ reasoningEffort: 'turbo' }), /MODEL_CONFIG_INVALID_FIELD:reasoningEffort/);
  assert.throws(
    () => validateModelConfig({
      models: [{
        modelId: 'bad',
        provider: 'openai-chat',
        protocol: 'chat-completions',
        model: 'm1',
        reasoningEffort: 'invalid'
      }]
    }),
    /MODEL_CONFIG_INVALID_FIELD:models\.reasoningEffort/
  );

  // Precedence: CLI override > fileConfig > DDA_REASONING_EFFORT env
  const fromEnv = resolveModelConfig({
    fileConfig: {},
    overrides: {},
    env: { DDA_REASONING_EFFORT: 'medium' }
  });
  assert.equal(fromEnv.reasoningEffort, 'medium');

  const fromFile = resolveModelConfig({
    fileConfig: { reasoningEffort: 'high' },
    overrides: {},
    env: { DDA_REASONING_EFFORT: 'low' }
  });
  assert.equal(fromFile.reasoningEffort, 'high');

  const fromCliAuto = resolveModelConfig({
    fileConfig: { reasoningEffort: 'high' },
    overrides: { reasoningEffort: 'auto' },
    env: { DDA_REASONING_EFFORT: 'max' }
  });
  assert.equal(fromCliAuto.reasoningEffort, 'auto');

  // Per-model reasoning efforts bind to each model and follow --model switches
  const validatedMap = validateModelConfig({
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    reasoningEffort: 'high',
    modelReasoningEfforts: {
      'deepseek-v4.1-flash': 'HIGH',
      'step-5': 'none',
      'gpt-5': 'low'
    }
  });
  assert.deepEqual(validatedMap.modelReasoningEfforts, {
    'deepseek-v4.1-flash': 'high',
    'step-5': 'off',
    'gpt-5': 'low'
  });
  assert.throws(
    () => validateModelConfig({ modelReasoningEfforts: { 'step-5': 'turbo' } }),
    /MODEL_CONFIG_INVALID_FIELD:modelReasoningEfforts/
  );
  assert.throws(
    () => validateModelConfig({ modelReasoningEfforts: { 'Step-5': 'low', 'step-5': 'high' } }),
    /MODEL_CONFIG_INVALID_FIELD:modelReasoningEfforts/
  );
  assert.deepEqual(
    resolveModelReasoningEffort({ modelId: 'vendor/step-5', efforts: validatedMap.modelReasoningEfforts }),
    { effort: 'off', source: 'configured' }
  );

  const switchedToStep5 = resolveModelConfig({
    fileConfig: validatedMap,
    overrides: { model: 'step-5' },
    env: {}
  });
  assert.equal(switchedToStep5.reasoningEffort, 'off');

  const switchedToUnconfigured = resolveModelConfig({
    fileConfig: validatedMap,
    overrides: { model: 'other-model' },
    env: {}
  });
  assert.equal(switchedToUnconfigured.reasoningEffort, undefined);

  const switchedWithCliOverride = resolveModelConfig({
    fileConfig: validatedMap,
    overrides: { model: 'step-5', reasoningEffort: 'max' },
    env: {}
  });
  assert.equal(switchedWithCliOverride.reasoningEffort, 'max');
});

test('resolveRoundReasoningEffort honors explicit user effort and keeps auto dynamic', () => {
  assert.equal(resolveRoundReasoningEffort({ reasoningEffort: 'off', deepThinkingTask: true, failedRetestStreak: 3, env: {} }), 'off');
  assert.equal(resolveRoundReasoningEffort({ reasoningEffort: 'low', compactProfile: true, env: { DDA_DYNAMIC_THINKING: 'off' } }), 'low');
  assert.equal(resolveRoundReasoningEffort({ reasoningEffort: 'medium', finishing: true, env: {} }), 'medium');
  assert.equal(resolveRoundReasoningEffort({ reasoningEffort: 'max', queryTask: true, env: {} }), 'max');

  // 'auto' falls back to existing dynamic behavior
  assert.equal(resolveRoundReasoningEffort({ reasoningEffort: 'auto', deepThinkingTask: true, env: {} }), 'high');
  assert.equal(resolveRoundReasoningEffort({ reasoningEffort: 'auto', compactProfile: false, env: {} }), undefined);
});

test('taskRunner pins explicit reasoningEffort without emitting auto escalation events', async (t) => {
  const registry = createToolRegistry({ allowSideEffects: false });
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));

  const seenCalls = [];
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'openai-chat',
    model: 'custom-model',
    async *stream({ reasoningEffort, reasoningEffortExplicit }) {
      seenCalls.push({ reasoningEffort, reasoningEffortExplicit });
      yield { type: 'text-delta', text: '完成分析。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  })));
  await root.plugin(taskRunnerPlugin);

  const events = [];
  await root.taskRunner.run({
    prompt: '帮我写一份 2027 架构演进规划 PPT',
    reasoningEffort: 'low',
    workspace: { granted: false, entries: [], snapshotDigest: 'sha256:0' },
    onEvent: (event) => { events.push(event); }
  });
  assert.deepEqual(seenCalls, [{ reasoningEffort: 'low', reasoningEffortExplicit: true }]);
  assert.equal(events.some((e) => e.kind === 'harness.reasoning_escalated'), false);
});

test('OpenAI-compatible plugin sends explicit reasoning effort on custom hosts for chat and responses protocols', async (t) => {
  assert.equal(supportsOpenAICompatReasoningEffort({ endpoint: 'http://127.0.0.1:9999/chat/completions', model: 'mimo-v2.5-pro', explicit: false, env: {} }), false);
  assert.equal(supportsOpenAICompatReasoningEffort({ endpoint: 'http://127.0.0.1:9999/chat/completions', model: 'mimo-v2.5-pro', explicit: true, env: {} }), true);
  assert.equal(supportsOpenAICompatReasoningEffort({ endpoint: 'http://127.0.0.1:9999/chat/completions', model: 'mimo-v2.5-pro', explicit: true, env: { DDA_OPENAI_COMPAT_THINKING: 'off' } }), false);

  const seenBodies = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seenBodies.push({ url: req.url, body });
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (req.url === '/responses') {
      res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'ok' })}\n\n`);
      res.write(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed' })}\n\n`);
      res.end();
      return;
    }
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  process.env.TEST_EXPLICIT_EFFORT_KEY = 'k';
  t.after(() => { delete process.env.TEST_EXPLICIT_EFFORT_KEY; });

  const base = `http://127.0.0.1:${server.address().port}`;

  // 1. Chat Completions with explicit 'max' on custom host/model
  const chatRoot = new Context();
  t.after(() => chatRoot.fiber.dispose());
  await chatRoot.plugin(createOpenAICompatiblePlugin({
    provider: 'compatible',
    protocol: 'chat-completions',
    model: 'custom-qwen3',
    reasoningEffort: 'max',
    endpoint: `${base}/chat/completions`,
    apiKeyEnv: 'TEST_EXPLICIT_EFFORT_KEY'
  }));
  for await (const _chunk of chatRoot.modelProvider.stream({
    system: 'hi',
    messages: [{ role: 'user', content: 'hello' }]
  })) { /* consume */ }

  // 2. Responses API with explicit 'max' -> maps to 'high', and 'off' -> maps to 'none'
  const respRoot = new Context();
  t.after(() => respRoot.fiber.dispose());
  await respRoot.plugin(createOpenAICompatiblePlugin({
    provider: 'openai',
    protocol: 'responses',
    model: 'custom-responses-model',
    reasoningEffort: 'max',
    endpoint: `${base}/responses`,
    apiKeyEnv: 'TEST_EXPLICIT_EFFORT_KEY'
  }));
  for await (const _chunk of respRoot.modelProvider.stream({
    system: 'hi',
    messages: [{ role: 'user', content: 'hello' }]
  })) { /* consume */ }
  for await (const _chunk of respRoot.modelProvider.stream({
    system: 'hi',
    messages: [{ role: 'user', content: 'hello' }],
    reasoningEffort: 'off',
    reasoningEffortExplicit: true
  })) { /* consume */ }

  assert.equal(seenBodies[0].url, '/chat/completions');
  assert.equal(seenBodies[0].body.reasoning_effort, 'max');
  assert.equal(seenBodies[1].url, '/responses');
  assert.deepEqual(seenBodies[1].body.reasoning, { effort: 'high' });
  assert.equal(seenBodies[2].url, '/responses');
  assert.deepEqual(seenBodies[2].body.reasoning, { effort: 'none' });
});

test('DeepSeek thinking policy maps canonical reasoning efforts safely', () => {
  assert.equal(normalizeDeepSeekReasoningEffort('auto'), undefined);
  assert.equal(normalizeDeepSeekReasoningEffort('none'), 'off');
  assert.equal(normalizeDeepSeekReasoningEffort('off'), 'off');
  assert.equal(normalizeDeepSeekReasoningEffort('low'), 'low');
  assert.equal(normalizeDeepSeekReasoningEffort('medium'), 'high');
  assert.equal(normalizeDeepSeekReasoningEffort('high'), 'high');
  assert.equal(normalizeDeepSeekReasoningEffort('max'), 'max');

  const mediumPolicy = resolveDeepSeekThinkingPolicy({ reasoningEffort: 'medium', env: {} });
  assert.equal(mediumPolicy.mode, 'auto');
  assert.equal(mediumPolicy.defaultEffort, 'high');
  assert.equal(mediumPolicy.allowDynamic, true);

  const offPolicy = resolveDeepSeekThinkingPolicy({ reasoningEffort: 'off', env: {} });
  assert.equal(offPolicy.defaultEffort, 'off');
});
