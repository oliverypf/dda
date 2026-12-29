import LlmRuntime from '@deepseek-ai/dsh-llm';
import { DeepSeekAdapter, resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek';
import { cordisPlugin } from './cordis-plugin.mjs';
import { createOpenAICompatiblePlugin, encodeToolName, decodeToolName } from './model-openai.mjs';
import { createAnthropicPlugin } from './model-anthropic.mjs';
import { resolveModelConfig } from '../model-config.mjs';
import { redactPromptRequest } from '../prompt-secret-redactor.mjs';
import { readEnvWithWindowsFallback } from '../platform/windows-env.mjs';
import { stableToolDefinitions } from '../prompt-cache.mjs';


/** True for undici/fetch stream drops that round-level canRetry treats as STREAM. */
export const isDeepseekStreamTransportError = (error) => {
  if (!error || error.name === 'AbortError' || error.code === 'ABORT_ERR') return false;
  const msg = String(error.message ?? error);
  const code = String(error.code ?? '');
  if (/terminated|fetch failed|ECONN|UND_ERR/i.test(msg) || /ECONN|UND_ERR/i.test(code)) return true;
  // undici often surfaces mid-stream drops as TypeError('terminated')
  if (error instanceof TypeError) return true;
  return false;
};

/** Tag (or wrap) a deepseek stream transport error with transportPhase=STREAM. Abort unchanged. */
export const tagDeepseekStreamTransportError = (error, { aborted = false } = {}) => {
  if (aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') return error;
  if (!isDeepseekStreamTransportError(error)) return error;
  const cause = String(error?.message ?? error).slice(0, 80);
  let out = error;
  if (!(error instanceof Error)) {
    out = new Error(cause);
  } else if (typeof error.message === 'string' && error.message.length > 80) {
    // Prefer keeping identity; truncate only when we can safely reassign.
    try {
      out.message = cause;
    } catch {
      out = new Error(cause);
      out.cause = error;
    }
  }
  out.transportPhase = 'STREAM';
  return out;
};

const provider = 'deepseek-official';

export const encodeDeepSeekMessages = (messages) => {
  if (!Array.isArray(messages)) return messages;
  return messages.map((message) => {
    if (!message || typeof message !== 'object' || !Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((block) => {
      if (block?.type === 'tool-call' && typeof block.name === 'string') {
        const encoded = encodeToolName(block.name);
        if (encoded !== block.name) {
          changed = true;
          return { ...block, name: encoded };
        }
      }
      return block;
    });
    return changed ? { ...message, content } : message;
  });
};

export const deepSeekToolDefinitions = (tools) => {
  if (!Array.isArray(tools)) return undefined;
  const ordered = process.env.DDA_PROMPT_CACHE === 'off' ? tools : stableToolDefinitions(tools);
  return ordered.map((tool) => ({
    name: encodeToolName(tool.name ?? tool.id),
    description: typeof tool.description === 'string' ? tool.description : '',
    parameters: tool.parameters ?? tool.inputSchema ?? {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  }));
};
const VALID_REASONING_EFFORTS = new Set(['off', 'low', 'high', 'max']);

export const normalizeDeepSeekReasoningEffort = (value) => {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === 'auto') return undefined;
  if (normalized === 'none' || normalized === 'off') return 'off';
  if (normalized === 'minimal' || normalized === 'low') return 'low';
  // DeepSeek harness exposes off | low | high | max; map medium onto its
  // standard high reasoning tier so explicit user selection never throws.
  if (normalized === 'medium' || normalized === 'high') return 'high';
  if (normalized === 'max') return 'max';
  return undefined;
};

export const resolveDeepSeekThinkingPolicy = ({ thinking, reasoningEffort, env = process.env } = {}) => {
  const rawMode = String(thinking ?? env?.DDA_DEEPSEEK_THINKING ?? 'auto').trim().toLowerCase();
  const explicitEffort = normalizeDeepSeekReasoningEffort(reasoningEffort ?? env?.DDA_DEEPSEEK_REASONING_EFFORT);
  if (rawMode === 'disabled' || rawMode === 'off' || rawMode === '0' || rawMode === 'false') {
    return {
      mode: 'disabled',
      adapterThinking: 'disabled',
      defaultEffort: 'off',
      allowDynamic: false
    };
  }
  if (rawMode === 'enabled' || rawMode === 'on' || rawMode === '1' || rawMode === 'true') {
    return {
      mode: 'enabled',
      adapterThinking: 'enabled',
      defaultEffort: explicitEffort && explicitEffort !== 'off' ? explicitEffort : 'low',
      allowDynamic: true
    };
  }
  // Auto mode: keep default rounds fast (`reasoningEffort: 'off'`), while
  // leaving adapter `thinking` unset so escalated rounds can dynamically opt in
  // via per-request `reasoningEffort` ('low' | 'high' | 'max').
  return {
    mode: 'auto',
    adapterThinking: undefined,
    defaultEffort: explicitEffort ?? 'off',
    allowDynamic: true
  };
};

const modelPlugin = (options) => cordisPlugin((ctx) => {
  const thinkingPolicy = resolveDeepSeekThinkingPolicy({
    thinking: options.thinking,
    reasoningEffort: options.reasoningEffort
  });
  const config = resolveAdapterOptions({
    apiKeyEnv: options.apiKeyEnv ?? 'DEEPSEEK_API_KEY',
    baseURL: options.baseURL,
    ...(thinkingPolicy.adapterThinking ? { thinking: thinkingPolicy.adapterThinking } : {}),
    reasoningEffort: thinkingPolicy.defaultEffort,
    maxTokens: options.maxTokens ?? 8192,
    models: [{ id: options.model }]
  });
  const adapter = new DeepSeekAdapter({
    options: () => config,
    resolveApiKey: async () => {
      const envName = options.apiKeyEnv ?? 'DEEPSEEK_API_KEY';
      let key = process.env[envName]?.trim();
      if (!key && process.platform === 'win32') {
        key = await readEnvWithWindowsFallback(envName, process.env).catch(() => undefined);
      }
      if (!key) throw new Error(`MISSING_CREDENTIAL:${envName}`);
      return key;
    },
    resolveUserId: () => 'hmcodex-local'
  });
  ctx.llm.registerAdapter([provider], adapter);
  ctx.provide('modelProvider', {
    provider,
    protocol: 'deepseek-harness',
    model: options.model,
    async *stream(rawRequest) {
      const { request } = redactPromptRequest(rawRequest);
      const requestedEffort = normalizeDeepSeekReasoningEffort(request.reasoningEffort);
      const perRequestEffort = thinkingPolicy.allowDynamic && requestedEffort !== undefined && VALID_REASONING_EFFORTS.has(requestedEffort)
        ? requestedEffort
        : undefined;
      const requestedMaxTokens = Number.isInteger(request.maxTokens) && request.maxTokens > 0
        ? request.maxTokens
        : undefined;
      const requestedTemperature = typeof request.temperature === 'number'
        && Number.isFinite(request.temperature) && request.temperature >= 0 && request.temperature <= 2
        ? request.temperature
        : undefined;
      try {
        for await (const chunk of ctx.llm.stream({
          provider,
          model: options.model,
          system: request.system,
          messages: encodeDeepSeekMessages(request.messages),
          ...(Array.isArray(request.tools) ? { tools: deepSeekToolDefinitions(request.tools) } : {}),
          ...(perRequestEffort !== undefined ? { reasoningEffort: perRequestEffort } : {}),
          ...(requestedMaxTokens !== undefined ? { maxTokens: requestedMaxTokens } : {}),
          ...(requestedTemperature !== undefined ? { temperature: requestedTemperature } : {}),
          ...(request.signal ? { signal: request.signal } : {})
        })) {
          if (chunk && typeof chunk === 'object') {
            if (typeof chunk.name === 'string') {
              yield { ...chunk, name: decodeToolName(chunk.name) };
            } else if (chunk.block && typeof chunk.block === 'object' && typeof chunk.block.name === 'string') {
              yield { ...chunk, block: { ...chunk.block, name: decodeToolName(chunk.block.name) } };
            } else {
              yield chunk;
            }
          } else {
            yield chunk;
          }
        }
      } catch (error) {
        // Abort stays untouched (no retry). Network/terminated → STREAM for round canRetry.
        throw tagDeepseekStreamTransportError(error, {
          aborted: Boolean(request.signal?.aborted)
        });
      }
    }
  });
}, 'model-deepseek', ['llm']);

export const createDeepSeekModelPlugins = (options) => [
  LlmRuntime,
  modelPlugin({
    model: options.model,
    baseURL: options.baseURL,
    apiKeyEnv: options.apiKeyEnv,
    maxTokens: options.maxTokens,
    thinking: options.thinking,
    reasoningEffort: options.reasoningEffort
  })
];

/**
 * Resolve the model route explicitly. DeepSeek remains available, but is no
 * longer selected when the caller omits provider configuration.
 */
export const createModelPlugins = (options = {}) => {
  const config = (options.protocol === 'deepseek-harness' || options.protocol === 'anthropic-messages')
    ? options
    : resolveModelConfig({ overrides: options });
  const provider = config.provider;
  if (provider === 'deepseek') {
    return createDeepSeekModelPlugins(config);
  }
  if (provider === 'anthropic' || config.protocol === 'anthropic-messages') {
    return [createAnthropicPlugin({
      ...config,
      provider: provider ?? 'anthropic',
      protocol: 'anthropic-messages',
      model: config.model,
      baseURL: config.baseURL,
      endpoint: config.endpoint,
      apiKeyEnv: config.apiKeyEnv
    })];
  }
  if (provider === 'openai' || provider === 'openai-responses' || provider === 'openai-chat' || provider === 'compatible') {
    return [createOpenAICompatiblePlugin({
      ...config,
      provider,
      protocol: config.protocol,
      model: config.model,
      baseURL: config.baseURL,
      endpoint: config.endpoint,
      apiKeyEnv: config.apiKeyEnv
    })];
  }
  throw new Error(`UNKNOWN_MODEL_PROVIDER:${provider}`);
};
