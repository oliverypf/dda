import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';
import { resolveModelConfig, validateModelConfig } from '../src/model-config.mjs';
import {
  isVisionUnsupportedError,
  selectVisionModelEntry,
  supportsVisionModel
} from '../src/vision-model.mjs';
import { createModelVisionReviewer } from '../src/presentation-visual-review.mjs';
import { registerPresentationTools } from '../src/presentation-tools.mjs';
import { MAX_BOUNDED_OUTPUT, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { createToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { createTaskRunnerEventHook } from '../src/host/task-runner-hooks.mjs';

const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const SAMPLE_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

const makeWorkspace = () => ({
  granted: true,
  root: 'C:/repo',
  rootLabel: 'repo',
  snapshotDigest: 'sha256:test',
  entries: []
});

test('model-config validates and resolves visionModel from file, env, and CLI overrides', () => {
  const validated = validateModelConfig({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    visionModel: 'gemini-2.5-pro'
  });
  assert.equal(validated.visionModel, 'gemini-2.5-pro');

  assert.throws(
    () => validateModelConfig({ schemaVersion: '1.0', visionModel: 'bad model id with spaces' }),
    /MODEL_CONFIG_INVALID_FIELD:visionModel/
  );

  const fromEnv = resolveModelConfig({
    fileConfig: { provider: 'openai-chat', protocol: 'chat-completions', model: 'deepseek-v4.1-flash' },
    env: { DDA_VISION_MODEL: 'gpt-4o' }
  });
  assert.equal(fromEnv.visionModel, 'gpt-4o');

  const fromFile = resolveModelConfig({
    fileConfig: { provider: 'openai-chat', protocol: 'chat-completions', model: 'deepseek-v4.1-flash', visionModel: 'qwen2.5-vl-72b' },
    env: { DDA_VISION_MODEL: 'gpt-4o' }
  });
  assert.equal(fromFile.visionModel, 'qwen2.5-vl-72b');

  const fromOverride = resolveModelConfig({
    fileConfig: { provider: 'openai-chat', protocol: 'chat-completions', model: 'deepseek-v4.1-flash', visionModel: 'qwen2.5-vl-72b' },
    overrides: { visionModel: 'gemini-2.5-pro' }
  });
  assert.equal(fromOverride.visionModel, 'gemini-2.5-pro');

  // Switching provider family via CLI drops previous provider's visionModel
  const providerSwitch = resolveModelConfig({
    fileConfig: { provider: 'openai-chat', protocol: 'chat-completions', model: 'deepseek-v4.1-flash', visionModel: 'gemini-2.5-pro' },
    overrides: { provider: 'deepseek' }
  });
  assert.equal(providerSwitch.visionModel, undefined);
});

test('selectVisionModelEntry stays on vision-capable main model and switches when main model is text-only', () => {
  assert.equal(supportsVisionModel({ provider: 'openai-chat', protocol: 'chat-completions', model: 'deepseek-v4.1-flash' }, { env: {} }), false);
  assert.equal(supportsVisionModel({ provider: 'openai-chat', protocol: 'chat-completions', model: 'mimo-v2.5-pro' }, { env: {} }), false);
  assert.equal(supportsVisionModel({ provider: 'openai-chat', protocol: 'chat-completions', model: 'gpt-4o' }, { env: {} }), true);
  assert.equal(supportsVisionModel({ provider: 'openai-chat', protocol: 'chat-completions', model: 'gemini-2.5-pro' }, { env: {} }), true);
  assert.equal(isVisionUnsupportedError(new Error('MODEL_REQUEST_REJECTED:400 image_url is not supported by this model')), true);

  // 1. Main model is text-only -> switch to configured visionModel using active route
  const textOnlyActive = { provider: 'openai-chat', protocol: 'chat-completions', model: 'deepseek-v4.1-flash', stream: async function* () {} };
  const cfg = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    visionModel: 'gemini-2.5-pro',
    baseURL: 'https://opencode.ai/zen/go/v1',
    apiKeyEnv: 'OPENCODE_GO_API_KEY',
    sessionHeader: 'x-opencode-session',
    modelReasoningEfforts: { 'gemini-2.5-pro': 'low' }
  };
  const selected = selectVisionModelEntry(cfg, textOnlyActive, { env: {} });
  assert.equal(selected.available, true);
  assert.equal(selected.source, 'vision-model');
  assert.equal(selected.useActive, undefined);
  assert.equal(selected.entry.model, 'gemini-2.5-pro');
  assert.equal(selected.entry.baseURL, 'https://opencode.ai/zen/go/v1');
  assert.equal(selected.entry.apiKeyEnv, 'OPENCODE_GO_API_KEY');
  assert.equal(selected.entry.reasoningEffort, 'low');

  // 2. Main model already supports vision -> keep main model (no switch)
  const visionActive = { provider: 'openai-chat', protocol: 'chat-completions', model: 'gpt-4o', stream: async function* () {} };
  const stayMain = selectVisionModelEntry({ ...cfg, model: 'gpt-4o' }, visionActive, { env: {} });
  assert.equal(stayMain.available, true);
  assert.equal(stayMain.source, 'active-provider');
  assert.equal(stayMain.useActive, true);
  assert.equal(stayMain.model, 'gpt-4o');

  // 3. Forced fallback (reactive on runtime error) -> switches to visionModel even if active matched heuristic
  const forced = selectVisionModelEntry({ ...cfg, model: 'gpt-4o' }, visionActive, { env: {}, ignoreActive: true });
  assert.equal(forced.available, true);
  assert.equal(forced.source, 'vision-model');
  assert.equal(forced.entry.model, 'gemini-2.5-pro');

  // 4. Cross-provider: main is deepseek-harness, visionModel references entry in models[]
  const deepseekActive = { provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat', stream: async function* () {} };
  const crossProvider = selectVisionModelEntry({
    provider: 'deepseek',
    protocol: 'deepseek-harness',
    model: 'deepseek-chat',
    visionModel: 'vlm-gateway',
    models: [
      { modelId: 'vlm-gateway', provider: 'openai-chat', protocol: 'chat-completions', model: 'qwen2.5-vl-72b', baseURL: 'https://vlm.example.com/v1', apiKeyEnv: 'VLM_API_KEY', state: 'ACTIVE' }
    ]
  }, deepseekActive, { env: {} });
  assert.equal(crossProvider.available, true);
  assert.equal(crossProvider.source, 'vision-model');
  assert.equal(crossProvider.entry.model, 'qwen2.5-vl-72b');
  assert.equal(crossProvider.entry.provider, 'openai-chat');
});

test('taskRunner switches to vision model when main model is text-only and switches back to main model after visual analysis', async () => {
  const callOrder = [];
  let mainReceivedImages = false;
  let mainPromptText = '';
  let visionReceivedImages = 0;
  let visionToolsLength = -1;

  const mainProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    async *stream(req) {
      callOrder.push(`main:${this.model}`);
      for (const msg of req.messages) {
        if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (block?.type === 'input-image') mainReceivedImages = true;
            if (block?.type === 'text') mainPromptText += `\n${block.text}`;
          }
        }
      }
      yield { type: 'text-delta', text: '已根据视觉模型提取的 OpenDesk 设置截图完成分析：需要增加“默认视觉模型”配置项。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const visionProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gemini-2.5-pro',
    async *stream(req) {
      callOrder.push(`vision:${this.model}`);
      visionToolsLength = Array.isArray(req.tools) ? req.tools.length : -1;
      for (const msg of req.messages) {
        if (Array.isArray(msg.content)) {
          visionReceivedImages += msg.content.filter((b) => b?.type === 'input-image').length;
        }
      }
      yield { type: 'text-delta', text: '截图显示 OpenDesk 模型设置页，包含默认对话模型、快速对话模型、向量嵌入模型和默认视觉模型四个下拉框。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const ctx = new Context();
  const registry = createToolRegistry();
  await ctx.plugin(toolRegistryPlugin(registry));
  ctx.provide('modelProvider', mainProvider);
  await ctx.plugin(taskRunnerPlugin);

  const events = [];
  const res = await ctx.taskRunner.run({
    prompt: '参考这张截图，说明需要增加什么配置项',
    images: [{ name: 'opendesk.png', mediaType: 'image/png', dataUrl: SAMPLE_DATA_URL }],
    workspace: makeWorkspace(),
    modelProvider: mainProvider,
    resolveVisionProvider: async () => visionProvider,
    modelConfig: { provider: 'openai-chat', protocol: 'chat-completions', model: 'deepseek-v4.1-flash', visionModel: 'gemini-2.5-pro' },
    onEvent: async (ev) => { events.push(ev); }
  });

  assert.deepEqual(callOrder, ['vision:gemini-2.5-pro', 'main:deepseek-v4.1-flash']);
  assert.equal(visionReceivedImages, 1);
  assert.equal(visionToolsLength, -1);
  assert.equal(mainReceivedImages, false, 'text-only main model must NOT receive raw input-image blocks');
  assert.match(mainPromptText, /HOST_VISION_MODEL_OBSERVATION/);
  assert.match(mainPromptText, /默认视觉模型/);
  assert.match(res.text, /默认视觉模型/);

  const switchedEv = events.find((e) => e.kind === 'model.vision_switched');
  const restoredEv = events.find((e) => e.kind === 'model.vision_restored');
  assert.ok(switchedEv, 'expected model.vision_switched event');
  assert.equal(switchedEv.fromModel, 'deepseek-v4.1-flash');
  assert.equal(switchedEv.toModel, 'gemini-2.5-pro');
  assert.equal(switchedEv.imageCount, 1);
  assert.ok(restoredEv, 'expected model.vision_restored event');
  assert.equal(restoredEv.fromModel, 'gemini-2.5-pro');
  assert.equal(restoredEv.toModel, 'deepseek-v4.1-flash');
  assert.equal(restoredEv.ok, true);
});

test('isVisionUnsupportedError matches HTTP 406 and Chinese multimodal rejection messages, and reactive fallback recovers from 406', async () => {
  assert.equal(isVisionUnsupportedError(Object.assign(new Error('MODEL_REQUEST_REJECTED:406'), { httpStatus: 406 })), true);
  assert.equal(isVisionUnsupportedError(Object.assign(new Error('MODEL_REQUEST_REJECTED:400'), { transportCause: '当前模型不支持多模态输入' })), true);
  assert.equal(isVisionUnsupportedError(new Error('模型服务返回 HTTP 406')), true);

  const callOrder = [];
  let mainAttempts = 0;
  const mainProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gpt-5.2-codex',
    endpoint: 'https://gateway.example.test/v1/chat/completions',
    async *stream(req) {
      mainAttempts += 1;
      callOrder.push(`main#${mainAttempts}`);
      const hasImages = req.messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).some((b) => b?.type === 'input-image');
      if (hasImages) {
        throw Object.assign(new Error('MODEL_REQUEST_REJECTED:406'), {
          httpStatus: 406,
          transportPhase: 'HTTP',
          transportCause: '模型不支持多模态'
        });
      }
      yield { type: 'text-delta', text: '406 后自动切到视觉模型并切回主模型完成。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  const visionProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'qwen2.5-vl-72b',
    async *stream(req) {
      callOrder.push('vision:qwen2.5-vl-72b');
      assert.equal(req.tools, undefined, 'vision analysis request should omit tools');
      yield { type: 'text-delta', text: '图片展示了一个设置界面截图。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const ctx = new Context();
  await ctx.plugin(toolRegistryPlugin(createToolRegistry()));
  ctx.provide('modelProvider', mainProvider);
  await ctx.plugin(taskRunnerPlugin);

  const events = [];
  const res = await ctx.taskRunner.run({
    prompt: '看看图',
    images: [{ name: 'shot.png', mediaType: 'image/png', dataUrl: SAMPLE_DATA_URL }],
    workspace: makeWorkspace(),
    modelProvider: mainProvider,
    resolveVisionProvider: async ({ forceSwitch }) => (forceSwitch ? visionProvider : undefined),
    onEvent: async (ev) => { events.push(ev); }
  });

  assert.deepEqual(callOrder, ['main#1', 'vision:qwen2.5-vl-72b', 'main#2']);
  assert.match(res.text, /406 后自动切到视觉模型/);
  assert.equal(supportsVisionModel(mainProvider, { env: {} }), false, 'runtime 406 should mark main model as non-vision');
  assert.equal(events.some((e) => e.kind === 'model.vision_switched' && e.toModel === 'qwen2.5-vl-72b'), true);
  assert.equal(events.some((e) => e.kind === 'model.vision_restored' && e.toModel === 'gpt-5.2-codex' && e.ok === true), true);
});

test('taskRunner keeps vision-capable main model without switching', async () => {
  const callOrder = [];
  let visionResolverCalled = false;

  const mainProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gpt-4o',
    async *stream(req) {
      callOrder.push(`main:${this.model}`);
      const imgCount = req.messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).filter((b) => b?.type === 'input-image').length;
      assert.equal(imgCount, 1);
      yield { type: 'text-delta', text: '主模型直接看懂了图片。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const ctx = new Context();
  await ctx.plugin(toolRegistryPlugin(createToolRegistry()));
  ctx.provide('modelProvider', mainProvider);
  await ctx.plugin(taskRunnerPlugin);

  const events = [];
  await ctx.taskRunner.run({
    prompt: '描述图片',
    images: [{ name: 'test.png', mediaType: 'image/png', dataUrl: SAMPLE_DATA_URL }],
    workspace: makeWorkspace(),
    modelProvider: mainProvider,
    resolveVisionProvider: async () => {
      visionResolverCalled = true;
      return { provider: 'openai-chat', model: 'gemini-2.5-pro', async *stream() {} };
    },
    onEvent: async (ev) => { events.push(ev); }
  });

  assert.deepEqual(callOrder, ['main:gpt-4o']);
  assert.equal(visionResolverCalled, false);
  assert.equal(events.some((e) => e.kind === 'model.vision_switched'), false);
});

test('taskRunner performs reactive vision fallback if main model rejects image_url at runtime and restores main model', async () => {
  const callOrder = [];
  let mainAttempts = 0;

  const mainProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gpt-4o-text-proxy',
    async *stream(req) {
      mainAttempts += 1;
      callOrder.push(`main#${mainAttempts}`);
      const hasImages = req.messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).some((b) => b?.type === 'input-image');
      if (hasImages) {
        throw Object.assign(new Error('MODEL_REQUEST_REJECTED:400'), {
          transportPhase: 'HTTP',
          transportCause: 'Model does not support image_url inputs'
        });
      }
      yield { type: 'text-delta', text: '降级视觉分析后主模型顺利回答。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const visionProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gemini-2.5-pro',
    async *stream() {
      callOrder.push('vision:gemini-2.5-pro');
      yield { type: 'text-delta', text: '图片包含一个红色错误弹窗。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const ctx = new Context();
  await ctx.plugin(toolRegistryPlugin(createToolRegistry()));
  ctx.provide('modelProvider', mainProvider);
  await ctx.plugin(taskRunnerPlugin);

  const events = [];
  const res = await ctx.taskRunner.run({
    prompt: '看看报错',
    images: [{ name: 'err.png', mediaType: 'image/png', dataUrl: SAMPLE_DATA_URL }],
    workspace: makeWorkspace(),
    modelProvider: mainProvider,
    resolveVisionProvider: async ({ forceSwitch }) => (forceSwitch ? visionProvider : undefined),
    onEvent: async (ev) => { events.push(ev); }
  });

  assert.deepEqual(callOrder, ['main#1', 'vision:gemini-2.5-pro', 'main#2']);
  assert.match(res.text, /顺利回答/);
  const switched = events.find((e) => e.kind === 'model.vision_switched');
  const restored = events.find((e) => e.kind === 'model.vision_restored');
  assert.equal(switched?.reason, 'runtime-vision-fallback');
  assert.equal(restored?.ok, true);
  assert.equal(restored?.toModel, 'gpt-4o-text-proxy');
});

test('taskRunner always emits model.vision_restored even when vision model call fails', async () => {
  const mainProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    async *stream() {
      yield { type: 'text-delta', text: 'unreachable' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  const failingVisionProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'broken-vlm',
    async *stream() {
      throw new Error('VISION_UPSTREAM_500');
    }
  };

  const ctx = new Context();
  await ctx.plugin(toolRegistryPlugin(createToolRegistry()));
  ctx.provide('modelProvider', mainProvider);
  await ctx.plugin(taskRunnerPlugin);

  const events = [];
  await assert.rejects(
    () => ctx.taskRunner.run({
      prompt: '看看图',
      images: [{ name: 'a.png', mediaType: 'image/png', dataUrl: SAMPLE_DATA_URL }],
      workspace: makeWorkspace(),
      modelProvider: mainProvider,
      resolveVisionProvider: async () => failingVisionProvider,
      onEvent: async (ev) => { events.push(ev); }
    }),
    /VISION_UPSTREAM_500/
  );
  const restored = events.find((e) => e.kind === 'model.vision_restored');
  assert.ok(restored, 'must always restore main model in finally');
  assert.equal(restored.ok, false);
  assert.equal(restored.toModel, 'deepseek-v4.1-flash');
  assert.match(restored.error, /VISION_UPSTREAM_500/);
});

test('when configured vision model itself rejects images with 406, error clearly identifies the vision model and still restores main model', async () => {
  const mainProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    async *stream() {
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  const nonVisionConfigured = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'step-5',
    async *stream() {
      throw Object.assign(new Error('MODEL_REQUEST_REJECTED:406'), {
        httpStatus: 406,
        transportPhase: 'HTTP',
        transportCause: '模型不支持多模态'
      });
    }
  };

  const ctx = new Context();
  await ctx.plugin(toolRegistryPlugin(createToolRegistry()));
  ctx.provide('modelProvider', mainProvider);
  await ctx.plugin(taskRunnerPlugin);

  const events = [];
  await assert.rejects(
    () => ctx.taskRunner.run({
      prompt: '看看图',
      images: [{ name: 'a.png', mediaType: 'image/png', dataUrl: SAMPLE_DATA_URL }],
      workspace: makeWorkspace(),
      modelProvider: mainProvider,
      resolveVisionProvider: async () => nonVisionConfigured,
      onEvent: async (ev) => { events.push(ev); }
    }),
    /VISION_MODEL_UNSUPPORTED:step-5/
  );
  const restored = events.find((e) => e.kind === 'model.vision_restored');
  assert.equal(restored?.ok, false);
  assert.equal(restored?.fromModel, 'step-5');
  assert.equal(restored?.toModel, 'deepseek-v4.1-flash');
});

test('createModelVisionReviewer uses modelConfig.visionModel and emits switch/restore hooks', async () => {
  const hookLog = [];
  const mainProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    stream: async function* () {}
  };
  const visionProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gemini-2.5-pro',
    async *stream() {
      yield { type: 'text-delta', text: '{"status":"PASS","score":95,"summary":"Crisp layout.","findings":[]}' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  const reviewer = createModelVisionReviewer({
    getActiveProvider: () => mainProvider,
    resolveModelEntryProvider: async (entry) => (entry.model === 'gemini-2.5-pro' ? visionProvider : undefined),
    modelConfig: {
      provider: 'openai-chat',
      protocol: 'chat-completions',
      model: 'deepseek-v4.1-flash',
      visionModel: 'gemini-2.5-pro'
    },
    onVisionSwitch: async (d) => { hookLog.push({ kind: 'switch', ...d }); },
    onVisionRestore: async (d) => { hookLog.push({ kind: 'restore', ...d }); },
    env: {}
  });
  const out = await reviewer({
    system: 'Review slides.',
    deckTitle: 'Demo',
    slides: [{ slide: 1, title: 'Cover', layout: 'cover', mimeType: 'image/png', dataBase64: SAMPLE_PNG_BASE64 }]
  });
  assert.equal(out.reviewerModel, 'gemini-2.5-pro');
  assert.equal(out.reviewerSource, 'vision-model');
  assert.equal(hookLog.length, 2);
  assert.equal(hookLog[0].kind, 'switch');
  assert.equal(hookLog[0].fromModel, 'deepseek-v4.1-flash');
  assert.equal(hookLog[0].toModel, 'gemini-2.5-pro');
  assert.equal(hookLog[1].kind, 'restore');
  assert.equal(hookLog[1].toModel, 'deepseek-v4.1-flash');
  assert.equal(hookLog[1].ok, true);
});

test('createTaskRunnerEventHook forwards model.vision_switched and model.vision_restored payload fields', async () => {
  const emitted = [];
  const hook = createTaskRunnerEventHook({
    runId: 'run-1',
    stepId: 'step-1',
    attempt: 1,
    verificationActions: [],
    recordedToolCallRequestIds: new Set(),
    trajectory: { append: async () => {} },
    emitEvent: (kind, payload) => emitted.push({ kind, payload }),
    progressSnapshot: () => ({}),
    appendResponseText: () => {},
    discardResponseText: () => {},
    appendReasoningText: () => {},
    discardReasoningText: () => {}
  });
  await hook({
    kind: 'model.vision_switched',
    round: 0,
    reason: 'user-images',
    fromModel: 'deepseek-v4.1-flash',
    fromProvider: 'openai-chat',
    toModel: 'gemini-2.5-pro',
    toProvider: 'openai-chat',
    imageCount: 2
  });
  await hook({
    kind: 'model.vision_restored',
    round: 0,
    reason: 'user-images',
    fromModel: 'gemini-2.5-pro',
    fromProvider: 'openai-chat',
    toModel: 'deepseek-v4.1-flash',
    toProvider: 'openai-chat',
    imageCount: 2,
    ok: true
  });
  assert.equal(emitted.length, 2);
  assert.equal(emitted[0].payload.fromModel, 'deepseek-v4.1-flash');
  assert.equal(emitted[0].payload.toModel, 'gemini-2.5-pro');
  assert.equal(emitted[0].payload.imageCount, 2);
  assert.equal(emitted[1].payload.toModel, 'deepseek-v4.1-flash');
  assert.equal(emitted[1].payload.ok, true);
});

const RUNTIME_ENTRY = fileURLToPath(new URL('../src/index.mjs', import.meta.url));
const runRuntimeCli = (args, extraEnv = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [RUNTIME_ENTRY, ...args], {
    env: { ...process.env, DDA_EVENTS: 'stdout', ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += String(chunk); });
  child.stderr.on('data', (chunk) => { stderr += String(chunk); });
  child.on('close', (code) => resolve({ code, stdout, stderr }));
});

test('E2E runtime CLI switches from text-only main model to configured visionModel on image input and restores main model', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'hmcodex-vision-e2e-'));
  const dataDir = join(workspace, 'dda-data');
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await writeFile(join(workspace, 'README.md'), '# Vision E2E\n');
  const pngPath = join(workspace, 'opendesk.png');
  await writeFile(pngPath, Buffer.from(SAMPLE_PNG_BASE64, 'base64'));

  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    const reply = body.model === 'gemini-2.5-pro'
      ? '截图为 OpenDesk 模型设置页，包含默认视觉模型下拉选项。'
      : '已基于视觉模型分析结果回答：OpenDesk 设置页提供了默认视觉模型选择框。';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const port = server.address().port;

  const configPath = join(workspace, 'model-config.json');
  await writeFile(configPath, JSON.stringify({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    visionModel: 'gemini-2.5-pro',
    endpoint: `http://127.0.0.1:${port}/chat/completions`,
    apiKeyEnv: 'TEST_VISION_E2E_KEY'
  }, null, 2));

  const result = await runRuntimeCli([
    'task',
    '--config', configPath,
    '--workspace', workspace,
    '--prompt', '这张图里有什么设置项？',
    '--image', pngPath
  ], {
    TEST_VISION_E2E_KEY: 'vision-test-key',
    DDA_DATA_DIR: dataDir,
    DDA_TRAJECTORY_STORE: join(dataDir, 'hmcodex.db'),
    DDA_JEV_ENABLED: '0',
    DDA_PLATFORM: ''
  });

  assert.equal(result.code, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(requests.length, 2, `expected 2 model calls (vision then main), got ${requests.length}`);
  assert.equal(requests[0].model, 'gemini-2.5-pro');
  assert.equal(
    requests[0].messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')),
    true,
    'vision model request must include image_url'
  );
  assert.equal(requests[1].model, 'deepseek-v4.1-flash');
  assert.equal(
    requests[1].messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')),
    false,
    'restored text-only main model must not receive image_url'
  );
  assert.equal(
    requests[1].messages.some((m) => typeof m.content === 'string' && m.content.includes('HOST_VISION_MODEL_OBSERVATION')),
    true,
    'main model must receive vision model observation'
  );

  const runtimeEvents = result.stdout
    .split(/\r?\n/u)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter((ev) => ev?.type === 'runtime_event');
  const switched = runtimeEvents.find((e) => e.kind === 'model.vision_switched');
  const restored = runtimeEvents.find((e) => e.kind === 'model.vision_restored');
  assert.ok(switched, 'expected model.vision_switched runtime event');
  assert.equal(switched.payload.fromModel, 'deepseek-v4.1-flash');
  assert.equal(switched.payload.toModel, 'gemini-2.5-pro');
  assert.ok(restored, 'expected model.vision_restored runtime event');
  assert.equal(restored.payload.fromModel, 'gemini-2.5-pro');
  assert.equal(restored.payload.toModel, 'deepseek-v4.1-flash');
  assert.equal(restored.payload.ok, true);
});

test('createModelVisionReviewer falls back on HTTP 406 and marks rejected vision models unsupported without looping', async () => {
  const hookLog = [];
  const active406 = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gpt-5.2-codex-vis-406-test',
    endpoint: 'https://v406.example.test/v1/chat/completions',
    async *stream() {
      throw Object.assign(new Error('MODEL_REQUEST_REJECTED:406'), {
        httpStatus: 406,
        transportPhase: 'HTTP',
        transportCause: '当前模型不支持多模态输入'
      });
    }
  };
  const fallbackVision = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'qwen2.5-vl-72b',
    endpoint: 'https://v406.example.test/v1/chat/completions',
    async *stream() {
      yield { type: 'text-delta', text: '{"status":"PASS","score":93,"summary":"Fallback VLM reviewed cleanly.","findings":[]}' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  const cfg = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'gpt-5.2-codex-vis-406-test',
    visionModel: 'qwen2.5-vl-72b',
    endpoint: 'https://v406.example.test/v1/chat/completions'
  };
  const reviewer = createModelVisionReviewer({
    getActiveProvider: () => active406,
    resolveModelEntryProvider: async (entry) => (entry.model === 'qwen2.5-vl-72b' ? fallbackVision : undefined),
    modelConfig: cfg,
    onVisionSwitch: async (d) => { hookLog.push({ kind: 'switch', ...d }); },
    onVisionRestore: async (d) => { hookLog.push({ kind: 'restore', ...d }); },
    env: {}
  });

  const out = await reviewer({
    system: 'Review slides.',
    deckTitle: 'Demo',
    slides: [{ slide: 1, title: 'Cover', layout: 'cover', mimeType: 'image/png', dataBase64: SAMPLE_PNG_BASE64 }]
  });
  assert.equal(out.reviewerModel, 'qwen2.5-vl-72b');
  assert.equal(out.reviewerSource, 'vision-model');
  assert.equal(supportsVisionModel(active406, { env: {} }), false, 'active model must be marked unsupported after 406');
  assert.equal(hookLog.length, 2);
  assert.equal(hookLog[0].kind, 'switch');
  assert.equal(hookLog[0].toModel, 'qwen2.5-vl-72b');
  assert.equal(hookLog[1].kind, 'restore');
  assert.equal(hookLog[1].ok, true);

  // Case 2: configured visionModel itself rejects with 406 and no other fallback exists
  const hookLog2 = [];
  const textMain = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    endpoint: 'https://v406-only.example.test/v1/chat/completions',
    stream: async function* () {}
  };
  const brokenVision = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'broken-vlm-406-only',
    endpoint: 'https://v406-only.example.test/v1/chat/completions',
    async *stream() {
      throw Object.assign(new Error('MODEL_REQUEST_REJECTED:406'), {
        httpStatus: 406,
        transportPhase: 'HTTP',
        transportCause: '模型不支持图片输入'
      });
    }
  };
  const cfgOnly = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    visionModel: 'broken-vlm-406-only',
    endpoint: 'https://v406-only.example.test/v1/chat/completions'
  };
  const reviewer2 = createModelVisionReviewer({
    getActiveProvider: () => textMain,
    resolveModelEntryProvider: async (entry) => (entry.model === 'broken-vlm-406-only' ? brokenVision : undefined),
    modelConfig: cfgOnly,
    onVisionSwitch: async (d) => { hookLog2.push({ kind: 'switch', ...d }); },
    onVisionRestore: async (d) => { hookLog2.push({ kind: 'restore', ...d }); },
    env: {}
  });
  const out2 = await reviewer2({
    system: 'Review slides.',
    deckTitle: 'Demo',
    slides: [{ slide: 1, title: 'Cover', layout: 'cover', mimeType: 'image/png', dataBase64: SAMPLE_PNG_BASE64 }]
  });
  assert.equal(out2.unavailable, true);
  assert.equal(out2.visionUnsupported, true);
  assert.equal(out2.httpStatus, 406);
  assert.deepEqual(out2.rejectedModels, ['broken-vlm-406-only']);
  assert.match(out2.reason, /模型不支持图片输入/);
  assert.equal(hookLog2.length, 2);
  assert.equal(hookLog2[1].kind, 'restore');
  assert.equal(hookLog2[1].ok, false);
  // Subsequent availability check skips the 406-rejected visionModel cleanly
  const nextAvail = selectVisionModelEntry(cfgOnly, textMain, { env: {} });
  assert.equal(nextAvail.available, false);
  assert.equal(nextAvail.visionUnsupported, true);
});

test('presentation.visual_review stays within MAX_BOUNDED_OUTPUT after VLM 406 fallback and on multi-slide success (never TOOL_OUTPUT_TOO_LARGE)', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-visrev-406-budget-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const leaseProvider = ({ capability }) => monitor.issueLease({ capabilities: [capability] });

  const richDeck = {
    title: '企业级智能体安全治理方案',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '企业级智能体安全治理方案', subtitle: '全链路零信任架构与可审计执行闭环' },
      {
        layout: 'architecture',
        title: '三层安全控制面架构与最小权限隔离',
        layers: [
          { id: 'l1', title: '接入层', nodes: [{ id: 'n1', label: '终端代理' }, { id: 'n2', label: '统一网关' }] },
          { id: 'l2', title: '编排层', nodes: [{ id: 'n3', label: '策略引擎' }, { id: 'n4', label: '审批中心' }] },
          { id: 'l3', title: '执行层', nodes: [{ id: 'n5', label: '受控沙箱' }, { id: 'n6', label: '审计账本' }] }
        ],
        edges: [
          { from: 'n1', to: 'n2', label: '鉴权' },
          { from: 'n2', to: 'n3', label: '路由' },
          { from: 'n3', to: 'n4', label: '高危审批' },
          { from: 'n4', to: 'n5', label: '单次租约' },
          { from: 'n5', to: 'n6', label: '不可篡改日志' }
        ]
      },
      {
        layout: 'chart',
        title: '高危越权事件在上线零信任租约后下降 88%',
        chart: {
          type: 'bar',
          categories: ['Q1', 'Q2', 'Q3', 'Q4'],
          series: [
            { name: '治理前', values: [42, 38, 35, 31] },
            { name: '治理后', values: [12, 8, 5, 4] }
          ]
        }
      },
      {
        layout: 'cards',
        title: '四大核心护栏保障端到端执行可控',
        cards: [
          { title: '身份委托链', body: '绑定用户、会话与单次租约，阻断越权复用' },
          { title: '路径白名单', body: '写操作与外部网络访问严格受限于授权范围' },
          { title: '实时熔断', body: '异常调用频次与越界输出即时拦截并回滚' },
          { title: '全量回放', body: '每次工具入参与哈希摘要落盘可审计' }
        ]
      },
      {
        layout: 'table',
        title: '分阶段治理指标与验收门槛',
        columns: ['阶段', '覆盖范围', '拦截率', '误报率', '审计延迟'],
        rows: [
          ['Phase 1', '研发工具链', '>= 95%', '< 1.5%', '< 200ms'],
          ['Phase 2', '办公与数据域', '>= 98%', '< 1.0%', '< 150ms'],
          ['Phase 3', '全集团生产域', '>= 99.5%', '< 0.5%', '< 100ms']
        ]
      },
      {
        layout: 'bullets',
        title: '治理结论：以单次租约替代静态授权是唯一可扩展路径',
        bullets: [
          '**零信任边界**：每次写入与外联均需显式作用域与有效期',
          '**可观测闭环**：静态规则 + 运行时检查双重验证',
          '**平滑演进**：兼容存量工作流，三季度完成全量切换'
        ]
      }
    ]
  };

  // 1. VLM 406 rejection must degrade cleanly to CAPTURED_ONLY without raw base64 bloat or TOOL_OUTPUT_TOO_LARGE
  const registry406 = createToolRegistry({ allowSideEffects: true, maxOutputBytes: MAX_BOUNDED_OUTPUT, maxOutputChars: MAX_BOUNDED_OUTPUT });
  registerPresentationTools(registry406, {
    monitor,
    leaseProvider,
    visionReviewer: async () => {
      throw Object.assign(new Error('MODEL_REQUEST_REJECTED:406'), {
        httpStatus: 406,
        transportPhase: 'HTTP',
        transportCause: '当前模型不支持多模态输入'
      });
    }
  });
  const built = await registry406.invoke('presentation.build', {
    path: 'budget-test.pptx',
    checkLayout: false,
    deck: richDeck
  });
  assert.equal(built.ok, true);

  const review406 = await registry406.invoke('presentation.visual_review', {
    path: built.path,
    maxSlides: 6
  });
  assert.equal(review406.ok, true);
  if (review406.status !== 'UNAVAILABLE') {
    assert.equal(review406.status, 'CAPTURED_ONLY');
    assert.equal(review406.visionUnsupported, true);
    assert.equal(review406.visionHttpStatus, 406);
    assert.equal(review406.fallbackReason, 'VISION_MODEL_UNSUPPORTED');
    assert.equal(review406._visualAttachments, undefined, '406 fallback must omit _visualAttachments');
    assert.match(review406.note, /406|多模态/);
    assert.ok(Buffer.byteLength(JSON.stringify(review406), 'utf8') < MAX_BOUNDED_OUTPUT);
  }

  // 2. Even when VLM succeeds on 6 rich slides, output must stay strictly under MAX_BOUNDED_OUTPUT
  const registryPass = createToolRegistry({ allowSideEffects: true, maxOutputBytes: MAX_BOUNDED_OUTPUT, maxOutputChars: MAX_BOUNDED_OUTPUT });
  registerPresentationTools(registryPass, {
    monitor,
    leaseProvider,
    visionReviewer: async () => ({
      rawText: JSON.stringify({ status: 'PASS', score: 94, summary: 'Clean 16:9 layout.', findings: [] }),
      reviewerModel: 'mock-vlm',
      reviewerSource: 'vision-model'
    })
  });
  const reviewPass = await registryPass.invoke('presentation.visual_review', {
    path: built.path,
    maxSlides: 6
  });
  assert.equal(reviewPass.ok, true);
  assert.ok(Buffer.byteLength(JSON.stringify(reviewPass), 'utf8') <= MAX_BOUNDED_OUTPUT);
});

test('taskRunner does not trigger duplicate VLM tool-visual-observation pass after presentation.visual_review on text-only main model', async () => {
  let visionResolverCalls = 0;
  let turn = 0;
  const registry = createToolRegistry();
  registry.register({
    name: 'presentation.visual_review',
    description: 'mock visual_review',
    inputSchema: { type: 'object', required: ['path'], properties: { path: { type: 'string' } }, additionalProperties: false },
    readOnly: true,
    metadata: { actionClass: 'OBSERVE' },
    handler: async () => ({
      ok: true,
      path: 'demo.pptx',
      status: 'PASS',
      score: 95,
      summary: 'All slides look crisp.',
      findings: [],
      _visualAttachments: [{
        slide: 1,
        mimeType: 'image/png',
        dataBase64: SAMPLE_PNG_BASE64,
        caption: 'Slide 1 (cover): Demo'
      }]
    })
  });

  const mainProvider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    async *stream(req) {
      turn += 1;
      if (turn === 1) {
        yield { type: 'tool-call', id: 'vr-1', name: 'presentation.visual_review', arguments: '{"path":"demo.pptx"}' };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      // Verify _visualAttachments was stripped from tool JSON and no duplicate observation was injected
      const serialized = JSON.stringify(req.messages);
      assert.equal(serialized.includes(SAMPLE_PNG_BASE64), false);
      assert.equal(serialized.includes('HOST_TOOL_VISUAL_OBSERVATION'), false);
      yield { type: 'text-delta', text: 'Visual review complete.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const ctx = new Context();
  await ctx.plugin(toolRegistryPlugin(registry));
  ctx.provide('modelProvider', mainProvider);
  await ctx.plugin(taskRunnerPlugin);

  const res = await ctx.taskRunner.run({
    prompt: '审查 demo.pptx 视觉效果',
    workspace: makeWorkspace(),
    modelProvider: mainProvider,
    resolveVisionProvider: async () => {
      visionResolverCalls += 1;
      return { provider: 'openai-chat', model: 'gemini-2.5-pro', async *stream() {} };
    }
  });
  assert.equal(res.text, 'Visual review complete.');
  assert.equal(visionResolverCalls, 0, 'taskRunner must not call vision model a second time after presentation.visual_review');
});

test('global visionModel stays decoupled from providers across active switch, overrides, legacy recovery, and bare cross-provider lookup', () => {
  const multiFileConfig = {
    schemaVersion: '1.0',
    activeProviderId: 'deepseek',
    visionModel: 'openai::gpt-4o',
    providers: [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        enabled: true,
        provider: 'deepseek',
        protocol: 'deepseek-harness',
        model: 'deepseek-chat',
        apiKeyEnv: 'DEEPSEEK_API_KEY'
      },
      {
        id: 'openai',
        name: 'OpenAI',
        enabled: true,
        provider: 'openai',
        protocol: 'responses',
        model: 'gpt-4.1',
        baseURL: 'https://api.openai.com/v1',
        apiKeyEnv: 'OPENAI_API_KEY'
      },
      {
        id: 'gemini',
        name: 'Gemini',
        enabled: true,
        provider: 'openai-chat',
        protocol: 'chat-completions',
        model: 'gemini-2.5-flash',
        baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
        apiKeyEnv: 'GEMINI_API_KEY'
      }
    ]
  };

  // Top-level qualified visionModel is preserved and synthesized into models[] even before catalog fetch
  const resolvedDefault = resolveModelConfig({ fileConfig: multiFileConfig });
  assert.equal(resolvedDefault.visionModel, 'openai::gpt-4o');
  assert.ok(resolvedDefault.models.some((m) => m.modelId === 'openai::gpt-4o' && m.provider === 'openai'));

  // Per-task model switch or provider override does not drop global visionModel
  const switchedTask = resolveModelConfig({
    fileConfig: multiFileConfig,
    overrides: { provider: 'deepseek', model: 'deepseek::deepseek-chat' }
  });
  assert.equal(switchedTask.visionModel, 'openai::gpt-4o');

  // selectVisionModelEntry routes cross-provider qualified visionModel cleanly with bare model name
  const deepseekActive = { provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat', stream: async function* () {} };
  const selectedQualified = selectVisionModelEntry(resolvedDefault, deepseekActive, { env: {} });
  assert.equal(selectedQualified.available, true);
  assert.equal(selectedQualified.source, 'vision-model');
  assert.equal(selectedQualified.entry.provider, 'openai');
  assert.equal(selectedQualified.entry.protocol, 'responses');
  assert.equal(selectedQualified.entry.baseURL, 'https://api.openai.com/v1');
  assert.equal(selectedQualified.entry.apiKeyEnv, 'OPENAI_API_KEY');
  assert.equal(selectedQualified.entry.model, 'gpt-4o');

  // Bare visionModel ID with vendor-family match resolves to matching enabled provider when main is deepseek-harness
  const bareGeminiCfg = resolveModelConfig({
    fileConfig: { ...multiFileConfig, visionModel: 'gemini-2.5-pro' }
  });
  assert.equal(bareGeminiCfg.visionModel, 'gemini-2.5-pro');
  const selectedBareGemini = selectVisionModelEntry(bareGeminiCfg, deepseekActive, { env: {} });
  assert.equal(selectedBareGemini.available, true);
  assert.equal(selectedBareGemini.entry.provider, 'openai-chat');
  assert.equal(selectedBareGemini.entry.baseURL, 'https://generativelanguage.googleapis.com/v1beta/openai');
  assert.equal(selectedBareGemini.entry.apiKeyEnv, 'GEMINI_API_KEY');
  assert.equal(selectedBareGemini.entry.model, 'gemini-2.5-pro');

  // Legacy per-provider visionModel is recovered as providerId::modelId when top-level visionModel is absent
  const legacyRecovered = resolveModelConfig({
    fileConfig: {
      schemaVersion: '1.0',
      activeProviderId: 'deepseek',
      providers: [
        { id: 'deepseek', enabled: true, provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat' },
        { id: 'openai', enabled: true, provider: 'openai', protocol: 'responses', model: 'gpt-4.1', visionModel: 'gpt-4o', baseURL: 'https://api.openai.com/v1' }
      ]
    }
  });
  assert.equal(legacyRecovered.visionModel, 'openai::gpt-4o');

  // Disabled provider referenced by qualified visionModel must NOT leak to another provider
  const disabledRef = selectVisionModelEntry({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    visionModel: 'disabled-vlm::gpt-4o',
    providers: [
      { id: 'disabled-vlm', enabled: false, provider: 'openai', protocol: 'responses', model: 'gpt-4o', baseURL: 'https://api.openai.com/v1' },
      { id: 'other', enabled: true, provider: 'openai-chat', protocol: 'chat-completions', model: 'deepseek-v4.1-flash', baseURL: 'https://other.example/v1' }
    ]
  }, { provider: 'openai-chat', protocol: 'chat-completions', model: 'deepseek-v4.1-flash', stream: async function* () {} }, { env: {} });
  assert.equal(disabledRef.available, false);

  // supportsVisionModel checks providerId for qualified visionModel references
  assert.equal(supportsVisionModel({ modelId: 'other::gpt-4o', provider: 'openai-chat', model: 'gpt-4o' }, { env: {}, modelConfig: resolvedDefault }), true); // heuristic gpt-4o
  assert.equal(supportsVisionModel({ modelId: 'other::custom-mm', provider: 'openai-chat', model: 'custom-mm' }, {
    env: {},
    modelConfig: { ...resolvedDefault, visionModel: 'openai::custom-mm' }
  }), false);
  assert.equal(supportsVisionModel({ modelId: 'openai::custom-mm', provider: 'openai', model: 'custom-mm' }, {
    env: {},
    modelConfig: { ...resolvedDefault, visionModel: 'openai::custom-mm' }
  }), true);
});
