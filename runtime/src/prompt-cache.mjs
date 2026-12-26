import { createHash } from 'node:crypto';

// Provider prompt caching reuses an identical prefix, never an execution result.
// Keep all arrays except the unordered tool catalogue in their original order.
const canonicalValue = (value) => {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalValue(value[key])]));
  return value;
};
export const cacheDigest = (value) => createHash('sha256').update(JSON.stringify(canonicalValue(value)) ?? 'null').digest('hex');
export const stableToolDefinitions = (tools) => Array.isArray(tools)
  ? tools.map((tool, index) => {
      const tier = Number.isInteger(tool?._cacheTier) ? tool._cacheTier : 0;
      const cleaned = tool && typeof tool === 'object' && Object.hasOwn(tool, '_cacheTier')
        ? Object.fromEntries(Object.entries(tool).filter(([key]) => key !== '_cacheTier'))
        : tool;
      const canonical = canonicalValue(cleaned);
      return { tier, index, serialized: JSON.stringify(canonical), canonical };
    }).sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return a.serialized < b.serialized ? -1 : a.serialized > b.serialized ? 1 : a.index - b.index;
    }).map((entry) => entry.canonical)
  : tools;

// A hashed scope partitions provider routing, and never carries a path, prompt,
// credential or thread id in a request header. It grants no permission.
// Omit `tools` from the routing key so deferred tool-group activations keep
// requests pinned to the same warm backend replica.
export const cacheSessionId = ({ scope, endpoint, model, role, system }) => {
  const hash = cacheDigest({ version: 1, scope, endpoint, model, role, system });
  return hash.slice(0, 8) + '-' + hash.slice(8, 12) + '-' + hash.slice(12, 16) + '-' + hash.slice(16, 20) + '-' + hash.slice(20, 32);
};

const EXPLICIT_CACHE_MODEL_RE = /(?:^|[/:_-])claude-(?:3|4|sonnet|opus|haiku)|^anthropic\/|(?:^|[/:_-])gemini-(?:2\.5|3)(?:[./:_-]|$)/iu;
const NON_CACHE_CONTROL_HOSTS = new Set(['api.openai.com', 'api.deepseek.com', 'generativelanguage.googleapis.com']);

export const shouldUseExplicitCacheControl = ({ endpoint = '', model = '', protocol = '', env = process.env } = {}) => {
  if (env?.DDA_PROMPT_CACHE === 'off') return false;
  const override = String(env?.DDA_CACHE_CONTROL ?? '').trim().toLowerCase();
  if (override === 'off' || protocol !== 'chat-completions') return false;
  if (override === 'ephemeral') return true;
  if (!EXPLICIT_CACHE_MODEL_RE.test(String(model ?? '').trim())) return false;
  try {
    const host = new URL(endpoint).hostname.toLowerCase();
    if (NON_CACHE_CONTROL_HOSTS.has(host)) return false;
  } catch {
    // Allow model-based matching when endpoint is non-URL in unit tests.
  }
  return true;
};

const hasCacheableText = (message) => {
  if (!message || typeof message !== 'object') return false;
  if (typeof message.content === 'string') return message.content.length > 0;
  if (Array.isArray(message.content)) {
    return message.content.some((part) => part?.type === 'text' && typeof part.text === 'string' && part.text.length > 0);
  }
  return false;
};

const markMessageCacheBreakpoint = (message) => {
  if (!message || typeof message !== 'object') return message;
  if (typeof message.content === 'string' && message.content.length > 0) {
    return {
      ...message,
      content: [{ type: 'text', text: message.content, cache_control: { type: 'ephemeral' } }]
    };
  }
  if (Array.isArray(message.content)) {
    let lastTextIdx = -1;
    for (let i = message.content.length - 1; i >= 0; i -= 1) {
      const part = message.content[i];
      if (part?.type === 'text' && typeof part.text === 'string' && part.text.length > 0) {
        lastTextIdx = i;
        break;
      }
    }
    if (lastTextIdx >= 0) {
      const content = message.content.map((part, idx) => idx === lastTextIdx
        ? { ...part, cache_control: { type: 'ephemeral' } }
        : part);
      return { ...message, content };
    }
  }
  return message;
};

// Place up to 3 explicit ephemeral breakpoints (safely under Anthropic's 4-block
// limit): system prompt, initial user anchor, and rolling conversation checkpoint.
export const applyChatCacheControlBreakpoints = (wireMessages, { maxBreakpoints = 3 } = {}) => {
  if (!Array.isArray(wireMessages) || wireMessages.length === 0) return wireMessages;
  const limit = Math.min(3, Number.isInteger(maxBreakpoints) ? maxBreakpoints : 3);
  if (limit <= 0) return wireMessages;
  const selectedIndices = [];
  const addIndex = (idx) => {
    if (selectedIndices.length >= limit || idx < 0 || idx >= wireMessages.length || selectedIndices.includes(idx)) return false;
    selectedIndices.push(idx);
    return true;
  };
  // Breakpoint 1: system message at index 0.
  if (wireMessages[0]?.role === 'system' && hasCacheableText(wireMessages[0])) {
    addIndex(0);
  }
  // Breakpoint 2: first user message (workspace snapshot / initial prompt anchor).
  let anchorIdx = -1;
  if (wireMessages.length >= 3) {
    for (let i = 1; i < wireMessages.length; i += 1) {
      if (wireMessages[i]?.role === 'user' && hasCacheableText(wireMessages[i])) {
        anchorIdx = i;
        addIndex(i);
        break;
      }
    }
  }
  // Breakpoint 3: rolling conversation checkpoint prior to trailing message.
  // Include role:"tool" so multi-round agentic tool-call transcripts still
  // cache incrementally on Anthropic/Gemini/OpenRouter gateways.
  for (let i = wireMessages.length - 2; i >= 2; i -= 1) {
    if (i === anchorIdx) continue;
    const msg = wireMessages[i];
    if ((msg?.role === 'user' || msg?.role === 'assistant' || msg?.role === 'tool') && hasCacheableText(msg)) {
      addIndex(i);
      break;
    }
  }
  if (selectedIndices.length === 0) return wireMessages;
  const chosen = new Set(selectedIndices);
  return wireMessages.map((msg, idx) => (chosen.has(idx) ? markMessageCacheBreakpoint(msg) : msg));
};
export const prefixShape = (request) => ({
  systemDigest: cacheDigest(request.system ?? ''),
  toolsDigest: cacheDigest(stableToolDefinitions(request.tools ?? [])),
  // Only provider-visible first-message content, not local source/turn IDs.
  firstMessageDigest: cacheDigest(request.messages?.[0]?.content ?? [])
});
export const comparePrefixShapes = (previous, current) => previous
  ? Object.keys(current).filter((key) => previous[key] !== current[key])
  : [];
