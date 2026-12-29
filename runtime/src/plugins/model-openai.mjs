import { randomUUID } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import {
  stableToolDefinitions,
  cacheSessionId,
  shouldUseExplicitCacheControl,
  applyChatCacheControlBreakpoints
} from '../prompt-cache.mjs';
import { providerTokenUsage } from '../model-usage.mjs';
import { acquireModelSlot, noteModelRateLimit } from '../model-concurrency-gate.mjs';
import { redactPromptRequest } from '../prompt-secret-redactor.mjs';
import { readEnvWithWindowsFallback } from '../platform/windows-env.mjs';
import { cordisPlugin } from './cordis-plugin.mjs';
import {
  ToolCallNormalizationError,
  normalizeChatCompletionsToolCalls,
  normalizeResponsesToolCalls
} from '../model-tool-calls.mjs';

const PROTOCOLS = Object.freeze(['responses', 'chat-completions']);
const DEFAULT_RESPONSES_MODEL = 'gpt-4.1-mini';
const DEFAULT_BASE_URL = 'https://api.openai.com/v1';

const RETRYABLE_HTTP = new Set([406, 408, 429, 500, 502, 503, 504]);
const TRANSIENT_FETCH_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET'
]);
const isRetryableFetchError = (error) => {
  if (!error) return false;
  if (error instanceof TypeError) return true;
  if (error.name === 'TimeoutError') return true;
  if (TRANSIENT_FETCH_CODES.has(error.code) || TRANSIENT_FETCH_CODES.has(error.cause?.code)) return true;
  return false;
};
const PROVIDER_REJECTED_HTTP = new Set([401, 402, 403, 404]);

export const tagTransport = (error, phase, extra = {}) => {
  if (error && typeof error === 'object') {
    error.transportPhase = phase;
    for (const [key, value] of Object.entries(extra)) {
      if (value !== undefined) error[key] = value;
    }
  }
  return error;
};

// With automatic family selection disabled, prefer IPv4 on Windows so an
// unreachable IPv6 address does not consume the model's connection timeout.
export const preferStableConnect = () => {
  if (process.platform !== 'win32') return;
  dns.setDefaultResultOrder('ipv4first');
  if (typeof net.setDefaultAutoSelectFamily === 'function') {
    net.setDefaultAutoSelectFamily(false);
  }
};

const PROXY_ENV_KEYS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];

export const isProxyBypassedByNoProxy = (endpoint, env = process.env) => {
  if (!endpoint || !env || typeof env !== 'object') return false;
  const hasProxy = PROXY_ENV_KEYS.some((key) => typeof env[key] === 'string' && env[key].trim().length > 0);
  if (!hasProxy) return false;
  const rawNoProxy = String(env.NO_PROXY ?? env.no_proxy ?? '').trim();
  if (!rawNoProxy) return false;
  let parsed;
  try {
    parsed = new URL(endpoint);
  } catch {
    return false;
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname) return false;
  const effectivePort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  for (const rawEntry of rawNoProxy.split(/[,;\s]+/)) {
    const entry = rawEntry.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    let ruleHost = entry;
    let rulePort = '';
    if (entry.startsWith('[')) {
      const closeIdx = entry.indexOf(']');
      if (closeIdx > 1) {
        ruleHost = entry.slice(1, closeIdx);
        const rest = entry.slice(closeIdx + 1);
        if (rest.startsWith(':')) rulePort = rest.slice(1);
      }
    } else {
      const lastColon = entry.lastIndexOf(':');
      if (lastColon > 0 && /^\d+$/.test(entry.slice(lastColon + 1))) {
        ruleHost = entry.slice(0, lastColon);
        rulePort = entry.slice(lastColon + 1);
      }
    }
    if (rulePort && rulePort !== effectivePort) continue;
    ruleHost = ruleHost.replace(/^\*\./, '').replace(/^\./, '');
    if (!ruleHost) continue;
    if (hostname === ruleHost || hostname.endsWith(`.${ruleHost}`)) return true;
  }
  return false;
};

const NO_PROXY_BYPASS_SUFFIX = ' [NO_PROXY bypassed proxy]';

const connectFailureText = (error, endpoint, env = process.env) => {
  const cause = error?.cause;
  const code = typeof cause?.code === 'string' ? cause.code : '';
  const message = String(cause?.message ?? error?.message ?? error);
  const base = code ? `${code}: ${message}` : message;
  if (endpoint && isProxyBypassedByNoProxy(endpoint, env)) {
    return `${base.slice(0, 160 - NO_PROXY_BYPASS_SUFFIX.length)}${NO_PROXY_BYPASS_SUFFIX}`;
  }
  return base.slice(0, 160);
};

/** Map a settled HTTP status to the freeze §2.4 surface code (message string). */
export const classifyModelHttpStatus = (status) => {
  const code = Number(status);
  if (PROVIDER_REJECTED_HTTP.has(code)) return `MODEL_PROVIDER_REJECTED:${code}`;
  if (code === 408 || code === 429 || (code >= 500 && code <= 599)) return 'MODEL_TRANSPORT';
  if (code >= 400 && code < 500) return `MODEL_REQUEST_REJECTED:${code}`;
  return 'MODEL_TRANSPORT';
};

const RATE_LIMIT_MAX_RETRY_AFTER_MS = 60_000;
const RATE_LIMIT_MIN_BACKOFF_MS = 2_000;
const RATE_LIMIT_MAX_BACKOFF_MS = 20_000;
const RATE_LIMIT_MIN_RETRIES = 4;

const parseDurationMs = (raw) => {
  const value = String(raw ?? '').trim();
  if (!value) return 0;
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.max(0, Math.round(Number(value) * 1000));
  let totalMs = 0;
  let matched = false;
  for (const match of value.matchAll(/(\d+(?:\.\d+)?)\s*(ms|s|m|h)/gi)) {
    matched = true;
    const amount = Number(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === 'ms') totalMs += amount;
    else if (unit === 's') totalMs += amount * 1000;
    else if (unit === 'm') totalMs += amount * 60_000;
    else if (unit === 'h') totalMs += amount * 3_600_000;
  }
  return matched ? Math.max(0, Math.round(totalMs)) : 0;
};

const parseRateLimitResetMs = (headers) => {
  const retryAfterMsHeader = headers?.get?.('retry-after-ms');
  if (retryAfterMsHeader && String(retryAfterMsHeader).trim() !== '') {
    const parsedMs = Number(retryAfterMsHeader);
    if (Number.isFinite(parsedMs) && parsedMs > 0) return Math.round(parsedMs);
  }
  const retryAfter = headers?.get?.('retry-after');
  if (retryAfter && String(retryAfter).trim() !== '') {
    const numeric = Number(retryAfter);
    if (Number.isFinite(numeric)) return Math.max(0, Math.round(numeric * 1000));
    const parsedDate = Date.parse(retryAfter);
    if (Number.isFinite(parsedDate)) return Math.max(0, parsedDate - Date.now());
  }
  const resetReq = parseDurationMs(headers?.get?.('x-ratelimit-reset-requests'));
  const resetTok = parseDurationMs(headers?.get?.('x-ratelimit-reset-tokens'));
  return Math.max(resetReq, resetTok, 0);
};

export const httpFailureCauseText = (raw, parsed, retryAfterMs) => {
  const candidate = parsed?.error?.message ?? parsed?.message ?? parsed?.error ?? raw;
  const text = (typeof candidate === 'string' ? candidate : '').replace(/\s+/g, ' ').trim();
  const retryHint = Number.isFinite(retryAfterMs) && retryAfterMs > 0
    ? `retryAfter=${Math.ceil(retryAfterMs / 1000)}s`
    : '';
  const combined = [text, retryHint].filter(Boolean).join(' · ');
  return combined ? combined.slice(0, 160) : '';
};

// Retry only before receiving a successful stream. Replaying a partial stream
// could duplicate tool calls or output, so streaming errors still propagate.
// transportBudget.remaining is decremented only at this fetch() call site (NIT-2).
export const fetchModelStream = async (endpoint, init, { retries, retryDelayMs, transportBudget } = {}) => {
  preferStableConnect();
  for (let attempt = 0; ; attempt += 1) {
    init.signal?.throwIfAborted();
    if (transportBudget) {
      if (transportBudget.remaining <= 0) {
        throw tagTransport(new Error('MODEL_TRANSPORT'), attempt === 0 ? 'CONNECT' : 'HTTP', {
          transportAttempts: attempt
        });
      }
      transportBudget.remaining -= 1;
    }
    let response;
    try {
      response = await fetch(endpoint, init);
    } catch (error) {
      if (init.signal?.aborted || error?.name === 'AbortError') throw error;
      const canRetry = attempt < retries && isRetryableFetchError(error)
        && (!transportBudget || transportBudget.remaining > 0);
      if (!canRetry) {
        throw tagTransport(new Error('MODEL_TRANSPORT'), 'CONNECT', {
          transportCause: connectFailureText(error, endpoint),
          transportAttempts: attempt + 1
        });
      }
    }
    if (response) {
      const isRateLimit = response.status === 429;
      const retryAfterMs = parseRateLimitResetMs(response.headers);
      const retryAfterLong = RETRYABLE_HTTP.has(response.status) && retryAfterMs > RATE_LIMIT_MAX_RETRY_AFTER_MS;
      const effectiveRetries = isRateLimit && retries > 0 ? Math.max(retries, RATE_LIMIT_MIN_RETRIES) : retries;
      // A long quota wait belongs to the caller; do not ignore its Retry-After.
      const giveUp = !RETRYABLE_HTTP.has(response.status) || attempt >= effectiveRetries
        || retryAfterLong
        || (transportBudget && transportBudget.remaining <= 0 && RETRYABLE_HTTP.has(response.status));
      if (giveUp) {
        response._transportAttempts = attempt + 1;
        if (retryAfterMs > 0) response._retryAfterMs = retryAfterMs;
        if (retryAfterLong) response._retryAfterLong = true;
        return response;
      }
      await response.body?.cancel().catch(() => {});
      const baseDelay = isRateLimit && retryDelayMs >= 50
        ? Math.min(RATE_LIMIT_MAX_BACKOFF_MS, Math.max(retryDelayMs, RATE_LIMIT_MIN_BACKOFF_MS) * (2 ** attempt))
        : retryDelayMs * (2 ** attempt);
      const maxJitter = isRateLimit ? 1000 : 500;
      const jitter = retryDelayMs >= 50 ? Math.floor(Math.random() * Math.min(maxJitter, baseDelay)) : 0;
      const waitMs = Math.max(baseDelay + jitter, Number.isFinite(retryAfterMs) ? retryAfterMs : 0);
      if (isRateLimit && waitMs > 0) {
        await noteModelRateLimit(endpoint, waitMs);
      }
      await delay(waitMs, undefined, { signal: init.signal });
      continue;
    }
    const baseDelay = retryDelayMs * (2 ** attempt);
    const jitter = retryDelayMs >= 50 ? Math.floor(Math.random() * Math.min(500, baseDelay)) : 0;
    await delay(baseDelay + jitter, undefined, { signal: init.signal });
  }
};

export const trimBaseUrl = (value) => String(value).replace(/\/+$/, '');

/* OpenAI-compatible APIs restrict function names to ASCII letters, digits,
 * underscores and hyphens.  Cordis tool ids are provider-neutral and use dots
 * (for example `workspace.read`).  Use readable double-underscore encoding
 * (`workspace__read`) for ordinary dotted names so weaker models stay in-distribution
 * between prompt mentions and wire schemas, falling back to lossless `hmc_*_xHEX_`
 * only when a name already contains `__`, starts with `hmc_`, or uses non-dot
 * punctuation.  Both formats decode reversibly. */
const SIMPLE_WIRE_TOOL_RE = /^[a-zA-Z0-9_-]+$/;
const DOTTED_WIRE_TOOL_RE = /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+$/;
const DOUBLE_UNDERSCORE_TOOL_RE = /^[a-zA-Z0-9_-]+(?:__[a-zA-Z0-9_-]+)+$/;

export const encodeToolName = (name) => {
  const value = String(name ?? '');
  if (SIMPLE_WIRE_TOOL_RE.test(value) && !value.includes('__') && !value.startsWith('hmc_')) {
    return value;
  }
  if (DOTTED_WIRE_TOOL_RE.test(value) && !value.includes('__') && !value.startsWith('hmc_')) {
    return value.replaceAll('.', '__');
  }
  return `hmc_${[...value].map((character) => /^[a-zA-Z0-9_-]$/.test(character)
    ? character
    : `_x${character.codePointAt(0).toString(16)}_`).join('')}`;
};

export const decodeToolName = (name) => {
  const value = String(name ?? '');
  if (value.startsWith('hmc_')) {
    return value.slice(4).replace(/_x([0-9a-f]+)_/gi, (_match, code) => {
      try {
        return String.fromCodePoint(Number.parseInt(code, 16));
      } catch {
        return _match;
      }
    });
  }
  if (DOUBLE_UNDERSCORE_TOOL_RE.test(value)) {
    return value.replaceAll('__', '.');
  }
  return value;
};

export const textFromContent = (content) => (Array.isArray(content) ? content : [content])
  .map((block) => {
    if (typeof block === 'string') return block;
    if (block && typeof block.text === 'string') return block.text;
    return '';
  })
  .join('');

export const imageBlocksFromContent = (blocks) => blocks.filter(
  (block) => block?.type === 'input-image'
    && typeof block.dataUrl === 'string'
    && block.dataUrl.startsWith('data:image/')
);

/* Translate provider-neutral history, including the assistant/tool pair that
 * precedes a follow-up tool round. Responses uses typed input items while
 * Chat Completions uses assistant tool_calls and standalone tool messages. */
const responseInput = (messages) => messages.flatMap((message) => {
  const blocks = Array.isArray(message.content) ? message.content : [{ type: 'text', text: textFromContent(message.content) }];
  const textBlocks = blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string');
  const imageBlocks = message.role === 'assistant' ? [] : imageBlocksFromContent(blocks);
  const toolCalls = blocks.filter((block) => block?.type === 'tool-call');
  const toolResults = blocks.filter((block) => block?.type === 'tool-result');
  const items = [];
  if (textBlocks.length || imageBlocks.length) {
    items.push({
      role: message.role === 'assistant' ? 'assistant' : 'user',
      content: [
        ...textBlocks.map((block) => ({
          type: message.role === 'assistant' ? 'output_text' : 'input_text',
          text: block.text
        })),
        ...imageBlocks.map((img) => ({
          type: 'input_image',
          image_url: img.dataUrl
        }))
      ]
    });
  }
  if (message.role === 'assistant') {
    for (const call of toolCalls) {
      items.push({ type: 'function_call', call_id: call.id, name: encodeToolName(call.name), arguments: call.arguments });
    }
  }
  for (const result of toolResults) {
    items.push({
      type: 'function_call_output',
      call_id: result.toolCallId,
      output: textFromContent(result.content)
    });
  }
  return items;
});

const chatMessages = (messages, { includeReasoningContent = true } = {}) => messages.flatMap((message) => {
  const blocks = Array.isArray(message.content) ? message.content : [{ type: 'text', text: textFromContent(message.content) }];
  const text = blocks.filter((block) => block?.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('');
  const reasoning = includeReasoningContent
    ? blocks.filter((block) => block?.type === 'reasoning' && typeof block.text === 'string').map((block) => block.text).join('')
    : '';
  const imageBlocks = message.role === 'assistant' ? [] : imageBlocksFromContent(blocks);
  const toolCalls = blocks.filter((block) => block?.type === 'tool-call');
  const toolResults = blocks.filter((block) => block?.type === 'tool-result');
  const wire = [];
  if (message.role === 'assistant') {
    if (text || reasoning || toolCalls.length) {
      wire.push({
        role: 'assistant',
        content: text || (toolCalls.length ? null : ''),
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(toolCalls.length ? {
          tool_calls: toolCalls.map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: encodeToolName(call.name), arguments: call.arguments }
          }))
        } : {})
      });
    }
  } else if (imageBlocks.length) {
    wire.push({
      role: message.role === 'tool' ? 'user' : message.role,
      content: [
        ...(text ? [{ type: 'text', text }] : []),
        ...imageBlocks.map((img) => ({
          type: 'image_url',
          image_url: { url: img.dataUrl }
        }))
      ]
    });
  } else if (text) {
    wire.push({ role: message.role === 'tool' ? 'user' : message.role, content: text });
  }
  for (const result of toolResults) {
    wire.push({ role: 'tool', tool_call_id: result.toolCallId, content: textFromContent(result.content) });
  }
  return wire;
});

/*
 * GenerateOptions uses dsh-llm's `parameters` spelling while the local tool
 * registry exposes the same schema as `inputSchema`. Accept both at this
 * boundary so callers can pass either provider-neutral representation.
 */
const toolDefinition = (tool) => {
  const value = tool && typeof tool === 'object' ? tool : {};
  return {
    name: encodeToolName(value.name ?? value.id),
    description: typeof value.description === 'string' ? value.description : '',
    parameters: value.parameters ?? value.inputSchema ?? value.input_schema ?? {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  };
};

const responsesTools = (tools) => Array.isArray(tools) && tools.length > 0
  ? tools.map((tool) => ({ type: 'function', ...toolDefinition(tool) }))
  : undefined;

const chatCompletionsTools = (tools, { cacheControl = false, lastTier0Index = -1 } = {}) => {
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  const serialized = tools.map((tool) => ({ type: 'function', function: toolDefinition(tool) }));
  if (cacheControl) {
    const targetIdx = lastTier0Index >= 0 && lastTier0Index < serialized.length
      ? lastTier0Index
      : serialized.length - 1;
    serialized[targetIdx] = { ...serialized[targetIdx], cache_control: { type: 'ephemeral' } };
  }
  return serialized;
};

export const parseJson = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

export const isHttpContextLengthOverflow = (status, rawText, parsed) => {
  if (status === 413) return true;
  if (status !== 400 && status !== 422) return false;
  const code = String(parsed?.error?.code ?? parsed?.code ?? '').toLowerCase();
  if (code === 'context_length_exceeded' || code === 'string_above_max_length') return true;
  const msg = String(parsed?.error?.message ?? parsed?.message ?? rawText ?? '').toLowerCase();
  return /maximum context length|context_length_exceeded|context window|prompt is too long|too many tokens|input is too long|exceeds the maximum|token limit/i.test(msg);
};

const finishKind = (reason) => {
  if (reason === 'stop') return 'stop';
  if (reason === 'tool_calls' || reason === 'function_call' || reason === 'tool-calls') return 'tool-calls';
  if (reason === 'length' || reason === 'max_tokens' || reason === 'max-tokens') return 'max-tokens';
  return reason;
};

export const asToolCallChunk = (call) => ({ type: 'tool-call', ...call });

const trimHeaderToken = (value) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : value);

// Argument-level normalization failures are recoverable by task-runner, which
// returns a structured tool-result error so the model can fix malformed JSON
// or shrink truncated payloads instead of blindly retrying as MODEL_TRANSPORT.
const RECOVERABLE_ARGUMENT_ERROR_CODES = new Set([
  'TOOL_CALL_ARGUMENTS_INVALID_JSON',
  'TOOL_CALL_ARGUMENTS_NOT_OBJECT',
  'TOOL_CALL_INVALID_ARGUMENTS_TYPE'
]);

/*
 * Responses streams identify a function call with both an output-item id and
 * a call_id. Argument deltas are keyed by output item, so retain aliases for
 * both ids and output_index while the stream is in flight.
 */
const createResponsesToolState = () => {
  const states = [];
  const byItemId = new Map();
  const byIndex = new Map();
  const emitted = new Set();
  const emittedIds = new Set();

  const stateFor = (payload = {}, item = undefined) => {
    const itemId = item?.id ?? payload.item_id;
    const outputIndex = item?.output_index ?? payload.output_index;
    let state = (itemId !== undefined ? byItemId.get(String(itemId)) : undefined)
      ?? (outputIndex !== undefined ? byIndex.get(String(outputIndex)) : undefined);
    if (!state) {
      state = {
        itemId: itemId === undefined ? undefined : String(itemId),
        outputIndex,
        id: item?.call_id ?? payload.call_id,
        name: item?.name,
        arguments: ''
      };
      states.push(state);
    }
    if (itemId !== undefined) {
      state.itemId = String(itemId);
      byItemId.set(String(itemId), state);
    }
    if (outputIndex !== undefined) {
      state.outputIndex = outputIndex;
      byIndex.set(String(outputIndex), state);
    }
    if (item?.call_id !== undefined) state.id = item.call_id;
    else if (payload.call_id !== undefined) state.id = payload.call_id;
    if (item?.name !== undefined) state.name = item.name;
    return state;
  };

  const updateItem = (payload = {}, item = undefined) => {
    if (!item || item.type !== 'function_call') return undefined;
    const state = stateFor(payload, item);
    // An output-item event can arrive after argument deltas on a few
    // gateways. Its initial empty `arguments` value must not erase fragments
    // already collected for the same item.
    if (typeof item.arguments === 'string' && (item.arguments.length > 0 || state.arguments.length === 0)) {
      state.arguments = item.arguments;
    }
    return state;
  };

  const complete = (state, { truncated = false } = {}) => {
    if (!state || emitted.has(state)) return undefined;
    const effectiveArgs = !truncated && typeof state.arguments === 'string' && state.arguments.trim() === ''
      ? '{}'
      : state.arguments;
    const item = {
      type: 'function_call',
      id: trimHeaderToken(state.itemId ?? state.id),
      ...(state.id === undefined ? {} : { call_id: trimHeaderToken(state.id) }),
      name: trimHeaderToken(state.name),
      arguments: effectiveArgs
    };
    let normalizedCall;
    try {
      [normalizedCall] = normalizeResponsesToolCalls(item);
    } catch (error) {
      if (!(error instanceof ToolCallNormalizationError) || !RECOVERABLE_ARGUMENT_ERROR_CODES.has(error.code)) {
        throw error;
      }
      const [header] = normalizeResponsesToolCalls({ ...item, arguments: '{}' });
      normalizedCall = {
        id: header.id,
        name: header.name,
        arguments: typeof state.arguments === 'string' ? state.arguments : '',
        ...(truncated ? { truncated: true } : {})
      };
    }
    const call = { ...normalizedCall, name: decodeToolName(normalizedCall.name) };
    if (emittedIds.has(call.id)) {
      throw new ToolCallNormalizationError('TOOL_CALL_DUPLICATE_ID', '', call.id);
    }
    emitted.add(state);
    emittedIds.add(call.id);
    return asToolCallChunk(call);
  };

  const consume = (event, payload) => {
    // Prefer the SSE event name when present: compatible gateways sometimes
    // put the output item itself in `data` (whose `type` is `function_call`)
    // instead of wrapping it under an `item` field.
    const type = typeof event === 'string' && event.startsWith('response.')
      ? event
      : payload?.type ?? event;
    if (type === 'function_call') {
      updateItem(payload, payload);
      return [];
    }
    if (type === 'response.output_item.added') {
      updateItem(payload, payload?.item ?? payload?.output_item
        ?? (payload?.type === 'function_call' ? payload : undefined));
      return [];
    }
    if (type === 'response.function_call_arguments.delta') {
      const state = stateFor(payload);
      if (typeof payload?.delta === 'string') state.arguments += payload.delta;
      return [];
    }
    if (type === 'response.function_call_arguments.done') {
      const state = stateFor(payload);
      if (typeof payload?.arguments === 'string' && (payload.arguments.length > 0 || state.arguments.length === 0)) {
        state.arguments = payload.arguments;
      }
      const call = complete(state);
      return call ? [call] : [];
    }
    if (type === 'response.output_item.done') {
      const state = updateItem(payload, payload?.item ?? payload?.output_item
        ?? (payload?.type === 'function_call' ? payload : undefined));
      const call = complete(state);
      return call ? [call] : [];
    }
    if (type === 'response.completed' || type === 'response.done') {
      // Some gateways omit output_item events and put the completed output on
      // the response event itself. Seed those items before finalizing.
      const output = payload?.response?.output ?? payload?.output;
      if (Array.isArray(output)) {
        output.forEach((item, index) => updateItem({ output_index: index }, item));
      }
      return states.map(complete).filter(Boolean);
    }
    return [];
  };

  return {
    consume,
    flush: (options) => states.map((state) => complete(state, options)).filter(Boolean),
    get size() { return emitted.size; }
  };
};

/* Chat Completions sends argument fragments keyed by tool-call index. */
const createChatToolState = () => {
  const states = new Map();
  const activeBySlot = new Map();
  const bySlotAndId = new Map();
  const emitted = new Set();
  const emittedIds = new Set();

  const stateFor = (choice, item, fallbackIndex) => {
    const choiceIndex = choice?.index ?? 0;
    const toolIndex = item?.index ?? fallbackIndex;
    const slotKey = `${choiceIndex}:${toolIndex}`;
    const itemId = typeof item?.id === 'string' && item.id ? item.id : undefined;
    let state;
    if (itemId) {
      state = bySlotAndId.get(`${slotKey}:${itemId}`);
      if (!state) {
        const active = activeBySlot.get(slotKey);
        if (active && !active.id) {
          state = active;
          bySlotAndId.set(`${slotKey}:${itemId}`, state);
        }
      }
    } else {
      state = activeBySlot.get(slotKey);
    }
    if (!state) {
      const key = `${slotKey}#${states.size}`;
      state = { id: undefined, name: undefined, type: undefined, arguments: '' };
      states.set(key, state);
      activeBySlot.set(slotKey, state);
      if (itemId) bySlotAndId.set(`${slotKey}:${itemId}`, state);
    }
    // OpenAI-compatible gateways send the id/name only on the first tool-call
    // delta and `null` on later argument fragments. Treat null the same as
    // absent so a valid id/name is never overwritten.
    if (itemId) state.id = itemId;
    if (typeof item?.type === 'string' && item.type) state.type = item.type;
    const fn = item?.function;
    if (fn && typeof fn === 'object') {
      if (typeof fn.name === 'string' && fn.name) {
        if (item.__replaceArguments || !state.name || fn.name.startsWith(state.name)) {
          state.name = fn.name;
        } else {
          state.name += fn.name;
        }
      }
      if (typeof fn.arguments === 'string') {
        if (item.__replaceArguments) {
          state.arguments = fn.arguments;
        } else if (state.arguments === '{}' && fn.arguments.trimStart().startsWith('{')) {
          // Some OpenAI-compatible gateways send a placeholder `{}` in the first
          // tool_calls delta before streaming the real JSON argument chunks.
          state.arguments = fn.arguments;
        } else if (state.arguments.length >= 2 && fn.arguments === state.arguments && parseJson(state.arguments) !== undefined) {
          // Some gateways replay the complete arguments string in a final delta.
        } else {
          state.arguments += fn.arguments;
        }
      }
    }
    return state;
  };

  const consumeChoice = (choice) => {
    const delta = choice?.delta;
    if (Array.isArray(delta?.tool_calls)) {
      delta.tool_calls.forEach((item, index) => stateFor(choice, item, index));
    }
    // Older Chat Completions gateways use the singular `function_call` field
    // and do not provide a provider call id. Keep that route usable with a
    // deterministic per-choice fallback id.
    if (delta?.function_call && typeof delta.function_call === 'object') {
      stateFor(choice, {
        index: 0,
        id: choice?.id ?? `call-${choice?.index ?? 0}`,
        type: 'function',
        function: delta.function_call
      }, 0);
    }
    // A few compatible gateways send a completed message in the final chunk.
    if (Array.isArray(choice?.message?.tool_calls)) {
      choice.message.tool_calls.forEach((item, index) => stateFor(choice, { ...item, __replaceArguments: true }, index));
    }
    if (choice?.message?.function_call && typeof choice.message.function_call === 'object') {
      stateFor(choice, {
        index: 0,
        id: choice?.id ?? `call-${choice?.index ?? 0}`,
        type: 'function',
        function: choice.message.function_call,
        __replaceArguments: true
      }, 0);
    }
  };

  const complete = (state, { truncated = false } = {}) => {
    if (!state || emitted.has(state)) return undefined;
    const effectiveArgs = !truncated && typeof state.arguments === 'string' && state.arguments.trim() === ''
      ? '{}'
      : state.arguments;
    const rawCall = {
      id: trimHeaderToken(state.id),
      ...(state.type === undefined ? {} : { type: state.type }),
      function: { name: trimHeaderToken(state.name), arguments: effectiveArgs }
    };
    let normalizedCall;
    try {
      [normalizedCall] = normalizeChatCompletionsToolCalls({
        choices: [{ message: { tool_calls: [rawCall] } }]
      });
    } catch (error) {
      if (!(error instanceof ToolCallNormalizationError) || !RECOVERABLE_ARGUMENT_ERROR_CODES.has(error.code)) {
        throw error;
      }
      const [header] = normalizeChatCompletionsToolCalls({
        choices: [{ message: { tool_calls: [{ ...rawCall, function: { ...rawCall.function, arguments: '{}' } }] } }]
      });
      normalizedCall = {
        id: header.id,
        name: header.name,
        arguments: typeof state.arguments === 'string' ? state.arguments : '',
        ...(truncated ? { truncated: true } : {})
      };
    }
    const call = { ...normalizedCall, name: decodeToolName(normalizedCall.name) };
    if (emittedIds.has(call.id)) {
      throw new ToolCallNormalizationError('TOOL_CALL_DUPLICATE_ID', '', call.id);
    }
    emitted.add(state);
    emittedIds.add(call.id);
    return asToolCallChunk(call);
  };

  const consume = (payload) => {
    const choices = Array.isArray(payload?.choices) ? payload.choices : [];
    choices.slice(0, 1).forEach(consumeChoice);
    const reason = choices[0]?.finish_reason;
    if (reason === 'tool_calls' || reason === 'function_call') {
      return [...states.values()].map((state) => complete(state)).filter(Boolean);
    }
    return [];
  };

  return {
    consume,
    flush: (options) => [...states.values()].map((state) => complete(state, options)).filter(Boolean),
    get size() { return emitted.size; }
  };
};

export async function* sseEvents(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = '';
  let dataLines = [];
  const flush = function* () {
    if (!dataLines.length) {
      eventName = '';
      return;
    }
    const data = dataLines.join('\n');
    dataLines = [];
    const currentEvent = eventName;
    eventName = '';
    yield { event: currentEvent, data, parsed: parseJson(data) };
  };
  const consume = function* (text) {
    buffer += text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    while (true) {
      const separator = buffer.indexOf('\n\n');
      if (separator < 0) break;
      const block = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
      }
      yield* flush();
    }
  };

  for await (const chunk of body) yield* consume(decoder.decode(chunk, { stream: true }));
  yield* consume(decoder.decode());
  if (buffer.trim()) {
    const normalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    for (const line of normalized.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    yield* flush();
  }
}

const responseDelta = (event, payload) => {
  const type = payload?.type ?? event;
  if (type === 'response.output_text.delta') return { type: 'text-delta', text: payload.delta ?? '' };
  if (type === 'response.reasoning_text.delta'
    || type === 'response.reasoning_summary_text.delta'
    || type === 'response.reasoning.delta') {
    return { type: 'reasoning-delta', text: payload.delta ?? '' };
  }
  if (type === 'response.failed' || type === 'error') {
    const error = payload.error ?? payload;
    return {
      type: 'finish',
      reason: { kind: 'error', failure: { code: error.code ?? 'MODEL_ERROR', message: error.message ?? 'Model request failed' } }
    };
  }
  if (type === 'response.incomplete') {
    const reason = payload?.response?.incomplete_details?.reason ?? payload?.incomplete_details?.reason;
    if (reason === 'max_output_tokens') {
      return { type: 'finish', reason: { kind: 'max-tokens' } };
    }
  }
  if (type === 'response.completed' || type === 'response.done') {
    return { type: 'finish', reason: { kind: 'stop' } };
  }
  return undefined;
};

const chatChunks = (event, payload) => {
  if (event === 'error' || payload?.error) {
    const error = payload.error ?? payload;
    return [{
      type: 'finish',
      reason: { kind: 'error', failure: { code: error.code ?? 'MODEL_ERROR', message: error.message ?? 'Model request failed' } }
    }];
  }
  const choice = payload?.choices?.[0];
  const chunks = [];
  const reasoning = typeof choice?.delta?.reasoning_content === 'string' && choice.delta.reasoning_content
    ? choice.delta.reasoning_content
    : typeof choice?.delta?.reasoning === 'string' && choice.delta.reasoning
      ? choice.delta.reasoning
      : '';
  if (reasoning) chunks.push({ type: 'reasoning-delta', text: reasoning });
  if (choice?.delta?.content) chunks.push({ type: 'text-delta', text: choice.delta.content });
  if (choice?.finish_reason) chunks.push({ type: 'finish', reason: { kind: finishKind(choice.finish_reason) } });
  return chunks;
};

const resolveEnvInt = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  return Number(raw);
};

const REASONING_EFFORT_HOSTS = new Set(['opencode.ai', 'api.deepseek.com', 'api.openai.com']);
const REASONING_EFFORT_MODEL_RE = /(?:^|\/)(?:deepseek-v4|deepseek-reasoner|deepseek-r1|mimo-v2|o1\b|o3\b|o4\b|o4-mini|gpt-5|qwen3|qwq|glm-(?:4\.5|4\.6|4\.7|5|z1)|kimi-k2|claude-(?:3-7|sonnet-4|opus-4)|gemini-(?:2\.5|3))/iu;
const unsupportedReasoningEffortEndpoints = new Set();
const unsupportedReasoningContentEndpoints = new Set();
const unsupportedCacheControlEndpoints = new Set();

export const supportsOpenAICompatReasoningEffort = ({ endpoint = '', model = '', options = {}, explicit = false, env = process.env } = {}) => {
  const envMode = String(env?.DDA_OPENAI_COMPAT_THINKING ?? '').trim().toLowerCase();
  if (envMode === 'off' || envMode === '0' || envMode === 'false' || options?.thinking === 'disabled') return false;
  if (envMode === 'on' || envMode === '1' || envMode === 'true' || options?.thinking === 'enabled') return true;
  if (explicit) return true;
  if (!REASONING_EFFORT_MODEL_RE.test(String(model ?? '').trim())) return false;
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    return REASONING_EFFORT_HOSTS.has(host) || [...REASONING_EFFORT_HOSTS].some((known) => host.endsWith(`.${known}`));
  } catch {
    return false;
  }
};

const wireChatReasoningEffort = (effort) => {
  if (effort === 'off' || effort === 'none') return 'none';
  if (effort === 'minimal' || effort === 'low' || effort === 'medium' || effort === 'high' || effort === 'max') return effort;
  return undefined;
};

const wireResponsesReasoningEffort = (effort) => {
  if (effort === 'off' || effort === 'none') return 'none';
  if (effort === 'minimal' || effort === 'low' || effort === 'medium' || effort === 'high') return effort;
  if (effort === 'max') return 'high';
  return undefined;
};

const createOpenAICompatiblePlugin = (options = {}) => cordisPlugin((ctx) => {
  const retries = options.transportRetries ?? resolveEnvInt('DDA_MODEL_TRANSPORT_RETRIES', 2);
  const retryDelayMs = options.transportRetryDelayMs ?? resolveEnvInt('DDA_MODEL_TRANSPORT_RETRY_DELAY_MS', 500);
  if (!Number.isInteger(retries) || retries < 0 || retries > 5
    || !Number.isInteger(retryDelayMs) || retryDelayMs < 0 || retryDelayMs > 5000) throw new Error('MODEL_RETRY_CONFIG_INVALID');
  const protocol = options.protocol ?? 'responses';
  if (!PROTOCOLS.includes(protocol)) throw new Error(`UNKNOWN_MODEL_PROTOCOL:${protocol}`);
  const apiKeyEnv = options.apiKeyEnv ?? 'OPENAI_API_KEY';
  const baseUrl = trimBaseUrl(options.baseURL ?? DEFAULT_BASE_URL);
  const endpoint = options.endpoint ?? `${baseUrl}/${protocol === 'responses' ? 'responses' : 'chat/completions'}`;
  const model = options.model ?? DEFAULT_RESPONSES_MODEL;
  // Extra headers let a gateway require routing metadata (for example
  // OpenCode Go's `x-opencode-session`).  The session id is generated once per
  // provider instance so requests stay on one backend for prompt caching.
  const extraHeaders = options.headers && typeof options.headers === 'object' && !Array.isArray(options.headers)
    ? Object.fromEntries(Object.entries(options.headers).filter(([name, value]) => typeof name === 'string' && name && typeof value === 'string'))
    : {};
  const sessionHeader = typeof options.sessionHeader === 'string' && options.sessionHeader ? options.sessionHeader : undefined;
  const sessionId = sessionHeader ? randomUUID() : undefined;
  const rawConfiguredEffort = typeof options.reasoningEffort === 'string'
    ? options.reasoningEffort.trim().toLowerCase()
    : '';
  const configuredEffort = rawConfiguredEffort && rawConfiguredEffort !== 'auto'
    ? rawConfiguredEffort
    : '';

  ctx.provide('modelProvider', {
    provider: options.provider ?? 'openai',
    protocol,
    model,
    async *stream(rawRequest) {
      const { request } = redactPromptRequest(rawRequest);
      let apiKey = process.env[apiKeyEnv]?.trim();
      if (!apiKey && process.platform === 'win32') {
        apiKey = await readEnvWithWindowsFallback(apiKeyEnv, process.env).catch(() => undefined);
      }
      if (!apiKey) throw new Error(`MISSING_CREDENTIAL:${apiKeyEnv}`);
      const cacheEnabled = process.env.DDA_PROMPT_CACHE !== 'off';
      let hostname = '';
      try { hostname = new URL(endpoint).hostname.toLowerCase(); } catch { hostname = ''; }
      const endpointModelKey = `${endpoint}::${model}`;
      const scopedSession = cacheEnabled && request.cacheScope ? cacheSessionId({
        scope: request.cacheScope, endpoint, model, role: request.cacheRole ?? 'executor',
        system: request.system ?? ''
      }) : sessionId;
      const requestTools = cacheEnabled ? stableToolDefinitions(request.tools) : request.tools;
      const lastTier0ToolIndex = cacheEnabled && Array.isArray(request.tools)
        ? request.tools.filter((tool) => (Number.isInteger(tool?._cacheTier) ? tool._cacheTier : 0) <= 0).length - 1
        : -1;
      const allowReasoningContent = cacheEnabled
        && protocol === 'chat-completions'
        && hostname !== 'api.openai.com'
        && !unsupportedReasoningContentEndpoints.has(endpointModelKey)
        && !unsupportedReasoningContentEndpoints.has(endpoint);
      const requestedMaxTokens = Number.isInteger(request.maxTokens) && request.maxTokens > 0
        ? request.maxTokens
        : undefined;
      const requestedTemperature = typeof request.temperature === 'number'
        && Number.isFinite(request.temperature) && request.temperature >= 0 && request.temperature <= 2
        ? request.temperature
        : undefined;
      const requestedEffortRaw = typeof request.reasoningEffort === 'string'
        ? request.reasoningEffort.trim().toLowerCase()
        : '';
      const requestedEffort = requestedEffortRaw && requestedEffortRaw !== 'auto'
        ? requestedEffortRaw
        : configuredEffort;
      const explicitEffort = request.reasoningEffortExplicit === true
        || (Boolean(configuredEffort) && (!requestedEffortRaw || requestedEffortRaw === configuredEffort));
      const reasoningCacheKey = `${endpoint}::${model}::${requestedEffort}`;
      const allowCompatReasoningEffort = !unsupportedReasoningEffortEndpoints.has(reasoningCacheKey)
        && !unsupportedReasoningEffortEndpoints.has(`${endpoint}::${model}`)
        && !unsupportedReasoningEffortEndpoints.has(endpoint)
        && supportsOpenAICompatReasoningEffort({ endpoint, model, options, explicit: explicitEffort });
      const chatReasoningEffort = allowCompatReasoningEffort ? wireChatReasoningEffort(requestedEffort) : undefined;
      const responsesReasoningEffort = allowCompatReasoningEffort ? wireResponsesReasoningEffort(requestedEffort) : undefined;
      let plainChatWireMessages;
      const body = protocol === 'responses'
        ? (() => {
            const tools = responsesTools(requestTools);
            return {
              model,
              instructions: request.system,
              input: responseInput(request.messages),
              ...(requestedMaxTokens !== undefined ? { max_output_tokens: requestedMaxTokens } : {}),
              ...(requestedTemperature !== undefined ? { temperature: requestedTemperature } : {}),
              ...(responsesReasoningEffort !== undefined ? { reasoning: { effort: responsesReasoningEffort } } : {}),
              ...(request.logprobs === true ? { include: ['message.output_text.logprobs'], top_logprobs: 20 } : {}),
              ...(tools === undefined ? {} : { tools }),
              ...(tools !== undefined && request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
              stream: true
            };
          })()
        : (() => {
            const useCacheControl = cacheEnabled
              && !unsupportedCacheControlEndpoints.has(endpointModelKey)
              && !unsupportedCacheControlEndpoints.has(endpoint)
              && shouldUseExplicitCacheControl({ endpoint, model, protocol });
            const tools = chatCompletionsTools(requestTools, { cacheControl: useCacheControl, lastTier0Index: lastTier0ToolIndex });
            const historyMessages = chatMessages(request.messages, { includeReasoningContent: allowReasoningContent });
            plainChatWireMessages = request.system
              ? [{ role: 'system', content: request.system }, ...historyMessages]
              : historyMessages;
            const messages = useCacheControl
              ? applyChatCacheControlBreakpoints(plainChatWireMessages)
              : plainChatWireMessages;
            return {
              model,
              messages,
              ...(requestedMaxTokens !== undefined ? { max_tokens: requestedMaxTokens } : {}),
              ...(requestedTemperature !== undefined ? { temperature: requestedTemperature } : {}),
              ...(chatReasoningEffort !== undefined ? { reasoning_effort: chatReasoningEffort } : {}),
              ...(tools === undefined ? {} : { tools }),
              ...(tools !== undefined && request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
              stream: true
            };
          })();
      if (protocol === 'chat-completions' && process.env.DDA_STREAM_USAGE !== 'off') body.stream_options = { include_usage: true };
      // Only the official OpenAI host (or explicit DDA_PROMPT_CACHE_KEY=on) is
      // sent prompt_cache_key. Compatible gateways still benefit from identical
      // prefixes and their configured session header.
      if (cacheEnabled && request.cacheScope && (hostname === 'api.openai.com' || process.env.DDA_PROMPT_CACHE_KEY === 'on')) {
        body.prompt_cache_key = cacheSessionId({ scope: request.cacheScope, endpoint, model,
          role: request.cacheRole ?? 'executor', system: request.system ?? '' });
      }
      if (request.logprobs === true && protocol === 'chat-completions') {
        body.logprobs = true;
        body.top_logprobs = 20;
      }
      const releaseSlot = await acquireModelSlot(endpoint, { signal: request.signal });
      try {
      const sendStreamRequest = (payloadBody) => fetchModelStream(endpoint, {
        method: 'POST',
        headers: {
          ...extraHeaders,
          ...(sessionHeader ? { [sessionHeader]: scopedSession } : {}),
          accept: 'text/event-stream',
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify(payloadBody),
        signal: request.signal
      }, { retries, retryDelayMs, transportBudget: request.transportBudget });

      let sentReasoningContent = protocol === 'chat-completions'
        && Array.isArray(body.messages)
        && body.messages.some((msg) => typeof msg?.reasoning_content === 'string' && msg.reasoning_content.length > 0);
      let sentCacheControl = protocol === 'chat-completions' && body.messages !== plainChatWireMessages;
      let activeBody = body;
      let response = await sendStreamRequest(activeBody);
      for (let fallbackAttempt = 0; fallbackAttempt < 2 && !response.ok && response.status === 400; fallbackAttempt += 1) {
        const raw400 = await response.text().catch(() => '');
        let nextBody;
        let stripped = false;
        const cloneBody = () => {
          if (!nextBody) nextBody = { ...activeBody };
          return nextBody;
        };
        if ((activeBody.reasoning_effort !== undefined || activeBody.reasoning !== undefined)
          && /reasoning_effort|reasoning(?:\.effort)?\b.*(?:unsupported|unknown|invalid|unrecognized|not\s+supported|not\s+allowed)|(?:unsupported|unknown|invalid|unrecognized|not\s+supported|not\s+allowed).*(?:reasoning_effort|reasoning(?:\.effort)?)/iu.test(raw400)) {
          unsupportedReasoningEffortEndpoints.add(reasoningCacheKey);
          const target = cloneBody();
          delete target.reasoning_effort;
          delete target.reasoning;
          stripped = true;
        }
        if (sentCacheControl
          && /cache_control|ephemeral|content.*(?:must be a string|expected string)/iu.test(raw400)) {
          unsupportedCacheControlEndpoints.add(endpointModelKey);
          const target = cloneBody();
          target.messages = sentReasoningContent
            ? plainChatWireMessages
            : plainChatWireMessages.map((msg) => {
                if (!msg || typeof msg !== 'object' || !Object.hasOwn(msg, 'reasoning_content')) return msg;
                const copy = { ...msg };
                delete copy.reasoning_content;
                return copy;
              });
          if (Array.isArray(target.tools)) {
            target.tools = target.tools.map((entry) => {
              if (!entry || typeof entry !== 'object' || !Object.hasOwn(entry, 'cache_control')) return entry;
              const copy = { ...entry };
              delete copy.cache_control;
              return copy;
            });
          }
          sentCacheControl = false;
          stripped = true;
        }
        if (sentReasoningContent && /reasoning_content/iu.test(raw400)) {
          unsupportedReasoningContentEndpoints.add(endpointModelKey);
          const target = cloneBody();
          target.messages = (target.messages ?? activeBody.messages).map((msg) => {
            if (!msg || typeof msg !== 'object' || !Object.hasOwn(msg, 'reasoning_content')) return msg;
            const copy = { ...msg };
            delete copy.reasoning_content;
            return copy;
          });
          sentReasoningContent = false;
          stripped = true;
        }
        if (!stripped) {
          const parsed = parseJson(raw400);
          const transportCause = httpFailureCauseText(raw400, parsed, response._retryAfterMs);
          throw tagTransport(new Error(classifyModelHttpStatus(400)), 'HTTP', {
            httpStatus: 400,
            ...(transportCause ? { transportCause } : {}),
            ...(response._transportAttempts !== undefined ? { transportAttempts: response._transportAttempts } : {}),
            ...(isHttpContextLengthOverflow(400, raw400, parsed) ? { contextLengthExceeded: true } : {})
          });
        }
        activeBody = nextBody;
        response = await sendStreamRequest(activeBody);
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
      let finished = false;
      let usage;
      let pendingFinish;
      const toolState = protocol === 'responses' ? createResponsesToolState() : createChatToolState();
      let streamIter;
      try {
        streamIter = sseEvents(response.body);
      } catch (error) {
        if (request.signal?.aborted || error?.name === 'AbortError') throw error;
        throw tagTransport(error instanceof Error ? error : new Error(String(error)), 'STREAM');
      }
      const flushPendingToolCalls = (finishReasonKind) => {
        if (finishReasonKind === 'error' || finishReasonKind === 'aborted') return [];
        return toolState.flush({ truncated: finishReasonKind === 'max-tokens' });
      };
      try {
      for await (const event of streamIter) {
        if (event.data === '[DONE]') {
          if (!finished) {
            for (const toolCall of flushPendingToolCalls(pendingFinish?.reason?.kind)) yield toolCall;
            if (usage) yield { type: 'usage', usage };
            yield pendingFinish ?? { type: 'finish', reason: { kind: toolState.size > 0 ? 'tool-calls' : 'stop' } };
          }
          finished = true;
          continue;
        }
        // Usage may arrive after finish_reason with choices=[], or on the
        // final Responses envelope. Keep the latest cumulative snapshot once.
        const rawUsage = protocol === 'responses' ? event.parsed?.response?.usage ?? event.parsed?.usage : event.parsed?.usage;
        const reportedUsage = providerTokenUsage(rawUsage, protocol);
        if (reportedUsage) usage = reportedUsage;
        const toolCalls = protocol === 'responses'
          ? toolState.consume(event.event, event.parsed)
          : toolState.consume(event.parsed);
        if (request.logprobs === true) {
          const positions = protocol === 'responses'
            ? (event.parsed?.type === 'response.output_text.delta' || event.event === 'response.output_text.delta' ? event.parsed?.logprobs : undefined)
            : event.parsed?.choices?.[0]?.logprobs?.content;
          if (Array.isArray(positions) && positions.length) yield { type: 'score-logprobs', positions };
        }
        for (const toolCall of toolCalls) yield toolCall;
        const emittedChunks = protocol === 'responses'
          ? [responseDelta(event.event, event.parsed)].filter(Boolean)
          : chatChunks(event.event, event.parsed);
        for (const chunk of emittedChunks) {
          if (chunk.type === 'finish' && !['error', 'aborted'].includes(chunk.reason.kind)) {
            // A gateway may report `stop` or `max-tokens` even when it streamed
            // function-call fragments. Complete pending calls before publishing
            // the terminal reason so consumers never observe a call after finish.
            for (const toolCall of flushPendingToolCalls(chunk.reason.kind)) yield toolCall;
          }
          if (chunk.type === 'finish' && chunk.reason.kind === 'stop' && toolState.size > 0) {
            chunk.reason = { kind: 'tool-calls' };
          }
          if (chunk.type === 'finish') {
            pendingFinish = chunk;
            continue;
          }
          yield chunk;
        }
      }
      if (!finished) {
        for (const toolCall of flushPendingToolCalls(pendingFinish?.reason?.kind)) yield toolCall;
        if (usage) yield { type: 'usage', usage };
        yield pendingFinish ?? { type: 'finish', reason: { kind: toolState.size > 0 ? 'tool-calls' : 'stop' } };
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
}, 'model-openai-compatible');

export { createOpenAICompatiblePlugin };
