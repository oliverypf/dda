import { randomUUID } from 'node:crypto';
import {
  stableToolDefinitions,
  cacheSessionId
} from '../prompt-cache.mjs';
import { providerTokenUsage } from '../model-usage.mjs';
import { acquireModelSlot } from '../model-concurrency-gate.mjs';
import { redactPromptRequest } from '../prompt-secret-redactor.mjs';
import { readEnvWithWindowsFallback } from '../platform/windows-env.mjs';
import { cordisPlugin } from './cordis-plugin.mjs';
import {
  canonicalJson,
  ToolCallNormalizationError
} from '../model-tool-calls.mjs';
import {
  asToolCallChunk,
  classifyModelHttpStatus,
  decodeToolName,
  encodeToolName,
  fetchModelStream,
  httpFailureCauseText,
  imageBlocksFromContent,
  isHttpContextLengthOverflow,
  parseJson,
  sseEvents,
  tagTransport,
  textFromContent,
  trimBaseUrl
} from './model-openai.mjs';

const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-4-20250514';
const DEFAULT_ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 8192;

const THINKING_BUDGETS = Object.freeze({
  low: 2048,
  medium: 4096,
  high: 8192,
  max: 16000
});

const unsupportedThinkingEndpoints = new Set();

const resolveEnvInt = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  return Number(raw);
};

export const resolveAnthropicEndpoint = ({ baseURL, endpoint } = {}) => {
  if (typeof endpoint === 'string' && endpoint.trim()) return endpoint.trim();
  const base = trimBaseUrl(baseURL || DEFAULT_ANTHROPIC_BASE_URL);
  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    return `${base}/messages`;
  }
  const path = parsed.pathname.replace(/\/+$/u, '');
  if (path.endsWith('/messages')) return `${parsed.origin}${path}`;
  if (path === '/v1' || path.endsWith('/v1')) return `${parsed.origin}${path}/messages`;
  return `${parsed.origin}${path}/v1/messages`;
};

const parseDataUrlImage = (dataUrl) => {
  if (typeof dataUrl !== 'string') return undefined;
  const match = /^data:(image\/[A-Za-z0-9.+-]+);base64,(.+)$/su.exec(dataUrl.trim());
  if (!match) return undefined;
  return {
    type: 'image',
    source: {
      type: 'base64',
      media_type: match[1].toLowerCase(),
      data: match[2].replace(/\s+/gu, '')
    }
  };
};

const toAnthropicImageBlock = (block) => {
  const rawUrl = typeof block?.dataUrl === 'string'
    ? block.dataUrl
    : typeof block?.image_url?.url === 'string'
      ? block.image_url.url
      : typeof block?.url === 'string'
        ? block.url
        : '';
  if (!rawUrl) return undefined;
  if (rawUrl.startsWith('data:image/')) return parseDataUrlImage(rawUrl);
  if (/^https:\/\//iu.test(rawUrl)) {
    return {
      type: 'image',
      source: { type: 'url', url: rawUrl }
    };
  }
  return undefined;
};

const pushTurn = (turns, role, blocks) => {
  if (!Array.isArray(blocks) || blocks.length === 0) return;
  const prev = turns[turns.length - 1];
  if (prev && prev.role === role) {
    prev.content.push(...blocks);
  } else {
    turns.push({ role, content: [...blocks] });
  }
};

const parseToolInputObject = (rawArgs) => {
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) return rawArgs;
  if (typeof rawArgs === 'string' && rawArgs.trim()) {
    const parsed = parseJson(rawArgs);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  }
  return {};
};

export const anthropicMessagesPayload = ({
  model,
  request = {},
  options = {},
  allowThinking = true,
  cacheEnabled = true
} = {}) => {
  const rawMessages = Array.isArray(request.messages) ? request.messages : [];
  const turns = [];
  const systemParts = [];
  if (typeof request.system === 'string' && request.system.trim()) {
    systemParts.push(request.system);
  }

  for (const message of rawMessages) {
    if (!message || typeof message !== 'object') continue;
    const role = message.role;
    const blocks = Array.isArray(message.content)
      ? message.content
      : (message.content !== undefined && message.content !== null
          ? [{ type: 'text', text: textFromContent(message.content) }]
          : []);

    if (role === 'system') {
      const sysText = textFromContent(blocks).trim();
      if (sysText) systemParts.push(sysText);
      continue;
    }

    if (role === 'assistant') {
      const outBlocks = [];
      const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
      if (text) outBlocks.push({ type: 'text', text });
      const toolCalls = blocks.filter((b) => b?.type === 'tool-call');
      for (const call of toolCalls) {
        outBlocks.push({
          type: 'tool_use',
          id: String(call.id ?? `call-${randomUUID()}`),
          name: encodeToolName(call.name),
          input: parseToolInputObject(call.arguments)
        });
      }
      if (Array.isArray(message.tool_calls)) {
        for (const call of message.tool_calls) {
          outBlocks.push({
            type: 'tool_use',
            id: String(call.id ?? `call-${randomUUID()}`),
            name: encodeToolName(call.function?.name ?? call.name),
            input: parseToolInputObject(call.function?.arguments ?? call.arguments)
          });
        }
      }
      pushTurn(turns, 'assistant', outBlocks);
      continue;
    }

    const toolResults = blocks.filter((b) => b?.type === 'tool-result');
    const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
    const imageBlocks = imageBlocksFromContent(blocks);
    const outBlocks = [];

    for (const result of toolResults) {
      const contentText = textFromContent(result.content);
      outBlocks.push({
        type: 'tool_result',
        tool_use_id: String(result.toolCallId ?? result.tool_use_id ?? ''),
        content: contentText,
        ...(result.isError === true || result.is_error === true ? { is_error: true } : {})
      });
    }
    if (role === 'tool' && toolResults.length === 0 && (message.tool_call_id || message.toolCallId)) {
      outBlocks.push({
        type: 'tool_result',
        tool_use_id: String(message.tool_call_id ?? message.toolCallId),
        content: text,
        ...(message.isError === true || message.is_error === true ? { is_error: true } : {})
      });
    } else {
      if (text) outBlocks.push({ type: 'text', text });
      for (const img of imageBlocks) {
        const converted = toAnthropicImageBlock(img);
        if (converted) outBlocks.push(converted);
      }
    }
    pushTurn(turns, 'user', outBlocks);
  }

  const rawTools = cacheEnabled && Array.isArray(request.tools)
    ? stableToolDefinitions(request.tools)
    : request.tools;
  const tools = Array.isArray(rawTools) && rawTools.length > 0
    ? rawTools.map((tool) => ({
        name: encodeToolName(tool.name ?? tool.id),
        description: typeof tool.description === 'string' ? tool.description : '',
        input_schema: tool.parameters ?? tool.inputSchema ?? tool.input_schema ?? {
          type: 'object',
          properties: {}
        }
      }))
    : undefined;

  const rawConfiguredEffort = typeof options.reasoningEffort === 'string'
    ? options.reasoningEffort.trim().toLowerCase()
    : '';
  const configuredEffort = rawConfiguredEffort && rawConfiguredEffort !== 'auto' ? rawConfiguredEffort : '';
  const requestedEffortRaw = typeof request.reasoningEffort === 'string'
    ? request.reasoningEffort.trim().toLowerCase()
    : '';
  const effectiveEffort = requestedEffortRaw && requestedEffortRaw !== 'auto'
    ? requestedEffortRaw
    : configuredEffort;

  const budgetTokens = allowThinking ? THINKING_BUDGETS[effectiveEffort] : undefined;
  let maxTokens = Number.isInteger(request.maxTokens) && request.maxTokens > 0
    ? request.maxTokens
    : (Number.isInteger(options.maxTokens) && options.maxTokens > 0 ? options.maxTokens : DEFAULT_MAX_TOKENS);
  if (budgetTokens !== undefined && maxTokens < budgetTokens + 2048) {
    maxTokens = budgetTokens + 2048;
  }

  const requestedTemperature = typeof request.temperature === 'number'
    && Number.isFinite(request.temperature) && request.temperature >= 0 && request.temperature <= 2
    ? request.temperature
    : undefined;

  const systemText = systemParts.join('\n\n');
  return {
    model,
    ...(systemText ? { system: systemText } : {}),
    messages: turns,
    ...(tools ? { tools } : {}),
    max_tokens: maxTokens,
    ...(budgetTokens !== undefined
      ? { thinking: { type: 'enabled', budget_tokens: budgetTokens } }
      : (requestedTemperature !== undefined ? { temperature: Math.min(1, requestedTemperature) } : {})),
    stream: true
  };
};

const mapStopReason = (reason, hasToolUse) => {
  if (reason === 'tool_use') return 'tool-calls';
  if (reason === 'max_tokens') return 'max-tokens';
  if (reason === 'end_turn' || reason === 'stop_sequence') return hasToolUse ? 'tool-calls' : 'stop';
  return hasToolUse ? 'tool-calls' : (reason || 'stop');
};

export const createAnthropicStreamParser = () => {
  const blocks = new Map();
  const usageRaw = {};
  let hasToolUse = false;
  let stopReason;
  let finished = false;

  const finalizeToolBlock = (block) => {
    const rawJson = block.jsonParts.join('').trim();
    const id = typeof block.id === 'string' && block.id.trim() ? block.id.trim() : `call-${randomUUID()}`;
    const name = decodeToolName(block.name || '');
    if (!name) {
      throw new ToolCallNormalizationError('TOOL_CALL_INVALID_NAME', 'missing tool name', id);
    }
    let normalizedArgs = '{}';
    let truncated = false;
    if (rawJson) {
      const parsed = parseJson(rawJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        normalizedArgs = canonicalJson(parsed);
      } else {
        normalizedArgs = rawJson;
        if (stopReason === 'max_tokens') truncated = true;
      }
    }
    hasToolUse = true;
    return asToolCallChunk({
      id,
      name,
      arguments: normalizedArgs,
      ...(truncated ? { truncated: true } : {})
    });
  };

  const mergeUsage = (next) => {
    if (!next || typeof next !== 'object') return;
    if (Number.isSafeInteger(next.input_tokens) && next.input_tokens >= 0) usageRaw.input_tokens = next.input_tokens;
    if (Number.isSafeInteger(next.output_tokens) && next.output_tokens >= 0) usageRaw.output_tokens = next.output_tokens;
    if (Number.isSafeInteger(next.cache_read_input_tokens) && next.cache_read_input_tokens >= 0) {
      usageRaw.cache_read_input_tokens = next.cache_read_input_tokens;
    }
    if (Number.isSafeInteger(next.cache_creation_input_tokens) && next.cache_creation_input_tokens >= 0) {
      usageRaw.cache_creation_input_tokens = next.cache_creation_input_tokens;
    }
  };

  const consume = (event, payload) => {
    const type = payload?.type ?? event;
    if (type === 'error' || payload?.error) {
      const error = payload?.error ?? payload ?? {};
      finished = true;
      return [{
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: error.type ?? error.code ?? 'MODEL_ERROR',
            message: error.message ?? 'Anthropic request failed'
          }
        }
      }];
    }
    if (type === 'message_start') {
      mergeUsage(payload?.message?.usage);
      return [];
    }
    if (type === 'content_block_start') {
      const index = Number.isInteger(payload?.index) ? payload.index : blocks.size;
      const block = payload?.content_block;
      if (block?.type === 'tool_use') {
        blocks.set(index, {
          type: 'tool_use',
          id: block.id,
          name: block.name,
          jsonParts: block.input && typeof block.input === 'object' && Object.keys(block.input).length > 0
            ? [JSON.stringify(block.input)]
            : []
        });
      } else {
        blocks.set(index, { type: block?.type ?? 'text' });
      }
      return [];
    }
    if (type === 'content_block_delta') {
      const index = Number.isInteger(payload?.index) ? payload.index : 0;
      const delta = payload?.delta;
      if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
        return [{ type: 'text-delta', text: delta.text }];
      }
      if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
        return [{ type: 'reasoning-delta', text: delta.thinking }];
      }
      if (delta?.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const active = blocks.get(index);
        if (active && active.type === 'tool_use') {
          active.jsonParts.push(delta.partial_json);
        }
      }
      return [];
    }
    if (type === 'content_block_stop') {
      const index = Number.isInteger(payload?.index) ? payload.index : -1;
      const active = blocks.get(index);
      if (active && active.type === 'tool_use' && !active.emitted) {
        active.emitted = true;
        return [finalizeToolBlock(active)];
      }
      return [];
    }
    if (type === 'message_delta') {
      mergeUsage(payload?.usage);
      if (typeof payload?.delta?.stop_reason === 'string') {
        stopReason = payload.delta.stop_reason;
      }
      return [];
    }
    if (type === 'message_stop') {
      return flush();
    }
    return [];
  };

  const flush = () => {
    if (finished) return [];
    finished = true;
    const out = [];
    for (const active of blocks.values()) {
      if (active.type === 'tool_use' && !active.emitted) {
        active.emitted = true;
        out.push(finalizeToolBlock(active));
      }
    }
    const usage = providerTokenUsage(usageRaw, 'anthropic-messages');
    if (usage) out.push({ type: 'usage', usage });
    out.push({ type: 'finish', reason: { kind: mapStopReason(stopReason, hasToolUse) } });
    return out;
  };

  return { consume, flush };
};

export const createAnthropicPlugin = (options = {}) => cordisPlugin((ctx) => {
  const retries = options.transportRetries ?? resolveEnvInt('DDA_MODEL_TRANSPORT_RETRIES', 2);
  const retryDelayMs = options.transportRetryDelayMs ?? resolveEnvInt('DDA_MODEL_TRANSPORT_RETRY_DELAY_MS', 500);
  if (!Number.isInteger(retries) || retries < 0 || retries > 5
    || !Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5000) {
    throw new Error('MODEL_RETRY_CONFIG_INVALID');
  }
  const apiKeyEnv = options.apiKeyEnv ?? 'ANTHROPIC_API_KEY';
  const endpoint = resolveAnthropicEndpoint({ baseURL: options.baseURL, endpoint: options.endpoint });
  const model = options.model ?? DEFAULT_ANTHROPIC_MODEL;
  const extraHeaders = options.headers && typeof options.headers === 'object' && !Array.isArray(options.headers)
    ? Object.fromEntries(Object.entries(options.headers).filter(([name, value]) => typeof name === 'string' && name && typeof value === 'string'))
    : {};
  const sessionHeader = typeof options.sessionHeader === 'string' && options.sessionHeader ? options.sessionHeader : undefined;
  const sessionId = sessionHeader ? randomUUID() : undefined;

  ctx.provide('modelProvider', {
    provider: options.provider ?? 'anthropic',
    protocol: 'anthropic-messages',
    model,
    async *stream(rawRequest) {
      const { request } = redactPromptRequest(rawRequest);
      let apiKey = process.env[apiKeyEnv]?.trim();
      if (!apiKey && process.platform === 'win32') {
        apiKey = await readEnvWithWindowsFallback(apiKeyEnv, process.env).catch(() => undefined);
      }
      if (!apiKey) throw new Error(`MISSING_CREDENTIAL:${apiKeyEnv}`);
      const cacheEnabled = process.env.DDA_PROMPT_CACHE !== 'off';
      const endpointModelKey = `${endpoint}::${model}`;
      const scopedSession = cacheEnabled && request.cacheScope ? cacheSessionId({
        scope: request.cacheScope, endpoint, model, role: request.cacheRole ?? 'executor',
        system: request.system ?? ''
      }) : sessionId;
      const allowThinking = !unsupportedThinkingEndpoints.has(endpointModelKey)
        && !unsupportedThinkingEndpoints.has(endpoint);

      const releaseSlot = await acquireModelSlot(endpoint, { signal: request.signal });
      try {
        const sendStream = (payloadBody) => fetchModelStream(endpoint, {
          method: 'POST',
          headers: {
            ...extraHeaders,
            ...(sessionHeader && scopedSession ? { [sessionHeader]: scopedSession } : {}),
            'x-api-key': apiKey,
            'anthropic-version': DEFAULT_ANTHROPIC_VERSION,
            accept: 'text/event-stream',
            'content-type': 'application/json'
          },
          body: JSON.stringify(payloadBody),
          signal: request.signal
        }, { retries, retryDelayMs, transportBudget: request.transportBudget });

        let activeBody = anthropicMessagesPayload({
          model,
          request,
          options,
          allowThinking,
          cacheEnabled
        });
        let response = await sendStream(activeBody);
        if (!response.ok && response.status === 400 && activeBody.thinking) {
          const raw400 = await response.text().catch(() => '');
          if (/thinking|budget_tokens/iu.test(raw400)) {
            unsupportedThinkingEndpoints.add(endpointModelKey);
            activeBody = anthropicMessagesPayload({
              model,
              request,
              options,
              allowThinking: false,
              cacheEnabled
            });
            response = await sendStream(activeBody);
          } else {
            const parsed = parseJson(raw400);
            const transportCause = httpFailureCauseText(raw400, parsed, response._retryAfterMs);
            throw tagTransport(new Error(classifyModelHttpStatus(400)), 'HTTP', {
              httpStatus: 400,
              ...(transportCause ? { transportCause } : {}),
              ...(response._transportAttempts !== undefined ? { transportAttempts: response._transportAttempts } : {}),
              ...(isHttpContextLengthOverflow(400, raw400, parsed) ? { contextLengthExceeded: true } : {})
            });
          }
        }
        if (!response.ok || !response.body) {
          const raw = await response.text().catch(() => '');
          const status = response.status;
          const parsed = parseJson(raw);
          const transportCause = httpFailureCauseText(raw, parsed, response._retryAfterMs);
          throw tagTransport(new Error(classifyModelHttpStatus(status)), 'HTTP', {
            httpStatus: status,
            ...(transportCause ? { transportCause } : {}),
            ...(response._transportAttempts !== undefined ? { transportAttempts: response._transportAttempts } : {}),
            ...(response._retryAfterLong ? { retryAfterLong: true } : {}),
            ...(response._retryAfterMs ? { retryAfterMs: response._retryAfterMs } : {}),
            ...(isHttpContextLengthOverflow(status, raw, parsed) ? { contextLengthExceeded: true } : {})
          });
        }
        const parser = createAnthropicStreamParser();
        let streamIter;
        try {
          streamIter = sseEvents(response.body);
        } catch (error) {
          if (request.signal?.aborted || error?.name === 'AbortError') throw error;
          throw tagTransport(error instanceof Error ? error : new Error(String(error)), 'STREAM');
        }
        try {
          for await (const event of streamIter) {
            if (event.data === '[DONE]') break;
            for (const chunk of parser.consume(event.event, event.parsed)) {
              yield chunk;
            }
          }
          for (const chunk of parser.flush()) {
            yield chunk;
          }
        } catch (error) {
          if (request.signal?.aborted || error?.name === 'AbortError') throw error;
          if (error instanceof ToolCallNormalizationError) throw error;
          if (error?.transportPhase) throw error;
          throw tagTransport(error instanceof Error ? error : new Error(String(error)), 'STREAM');
        }
      } finally {
        await releaseSlot();
      }
    }
  });
}, 'model-anthropic');
