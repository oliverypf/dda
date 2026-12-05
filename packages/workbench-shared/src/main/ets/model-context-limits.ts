export const MIN_CONTEXT_LIMIT_TOKENS: number = 8192;
export const MAX_CONTEXT_LIMIT_TOKENS: number = 2000000;
export const DEFAULT_CONTEXT_LIMIT_TOKENS: number = 128000;
export const DEFAULT_CHARS_PER_TOKEN: number = 2;

export interface ProviderOption {
  id: string;
  label: string;
  defaultProtocol: string;
}

export interface ProtocolOption {
  id: string;
  label: string;
}

export interface BuiltinContextRule {
  prefix: string;
  tokens: number;
}

export interface ResolvedContextLimit {
  tokens: number;
  source: string;
}

export interface ResolveContextLimitInput {
  modelId?: string;
  limits?: Record<string, number>;
}

export const PROVIDER_OPTIONS: ProviderOption[] = [
  { id: 'openai', label: 'OpenAI Responses', defaultProtocol: 'responses' },
  { id: 'openai-responses', label: 'OpenAI Responses（显式）', defaultProtocol: 'responses' },
  { id: 'openai-chat', label: 'OpenAI Chat Completions', defaultProtocol: 'chat-completions' },
  { id: 'compatible', label: 'OpenAI 兼容接口', defaultProtocol: 'chat-completions' },
  { id: 'deepseek', label: 'DeepSeek Harness', defaultProtocol: 'deepseek-harness' }
];

export const PROTOCOL_OPTIONS: ProtocolOption[] = [
  { id: 'responses', label: 'Responses API' },
  { id: 'chat-completions', label: 'Chat Completions' },
  { id: 'deepseek-harness', label: 'DeepSeek Harness' }
];

const BUILTIN_CONTEXT_LIMITS: BuiltinContextRule[] = [
  { prefix: 'deepseek-v4', tokens: 1048576 },
  { prefix: 'deepseek-reasoner', tokens: 128000 },
  { prefix: 'deepseek-chat', tokens: 128000 },
  { prefix: 'gpt-4.1', tokens: 1047576 },
  { prefix: 'gpt-4o', tokens: 128000 },
  { prefix: 'o4-mini', tokens: 200000 },
  { prefix: 'o3', tokens: 200000 },
  { prefix: 'o1', tokens: 200000 },
  { prefix: 'claude-opus-4', tokens: 200000 },
  { prefix: 'claude-sonnet-4', tokens: 200000 },
  { prefix: 'claude-3-7', tokens: 200000 },
  { prefix: 'claude-3-5', tokens: 200000 },
  { prefix: 'claude-3', tokens: 200000 },
  { prefix: 'gemini-2.5', tokens: 1048576 },
  { prefix: 'gemini-2.0', tokens: 1048576 },
  { prefix: 'gemini-1.5', tokens: 1048576 },
  { prefix: 'qwen3', tokens: 262144 },
  { prefix: 'qwen2.5', tokens: 131072 }
];

export function defaultProtocolForProvider(provider: string): string {
  for (const item of PROVIDER_OPTIONS) {
    if (item.id === provider) {
      return item.defaultProtocol;
    }
  }
  return 'chat-completions';
}

export function providerLabel(provider: string): string {
  for (const item of PROVIDER_OPTIONS) {
    if (item.id === provider) {
      return item.label;
    }
  }
  return 'OpenAI Chat Completions';
}

export function protocolLabel(protocol: string): string {
  for (const item of PROTOCOL_OPTIONS) {
    if (item.id === protocol) {
      return item.label;
    }
  }
  return 'Chat Completions';
}

export function deriveProviderKey(provider: string, baseUrl: string): string {
  const cleanUrl = baseUrl.trim().replace(/\/+(?:chat\/completions|responses)?$/, '');
  const match = /^https?:\/\/([^/?#]+)/i.exec(cleanUrl);
  const host = match ? match[1].toLowerCase() : 'local';
  const normalizedProvider = provider.trim() || 'openai-chat';
  return normalizedProvider + '@' + host;
}

export function normalizeContextModelId(modelId: string): string {
  const text = modelId.trim().toLowerCase();
  if (!text) { return ''; }
  const slash = text.lastIndexOf('/');
  return slash >= 0 ? text.slice(slash + 1) : text;
}

export function parseContextLimitTokens(value: string | number | undefined): number | undefined {
  if (value === undefined) { return undefined; }
  const num = typeof value === 'number' ? value : (value.trim() ? Number(value.trim()) : Number.NaN);
  if (!Number.isInteger(num) || num < MIN_CONTEXT_LIMIT_TOKENS || num > MAX_CONTEXT_LIMIT_TOKENS) {
    return undefined;
  }
  return num;
}

export function knownContextLimitTokens(modelId: string): number | undefined {
  const id = normalizeContextModelId(modelId);
  if (!id) { return undefined; }
  let bestPrefixLen = -1;
  let bestTokens: number | undefined = undefined;
  for (const rule of BUILTIN_CONTEXT_LIMITS) {
    const matched = id === rule.prefix || id.startsWith(rule.prefix + '-') || id.startsWith(rule.prefix + '.');
    if (!matched) { continue; }
    if (rule.prefix.length > bestPrefixLen) {
      bestPrefixLen = rule.prefix.length;
      bestTokens = rule.tokens;
    }
  }
  return bestTokens;
}

export function resolveContextLimitTokens(input?: ResolveContextLimitInput): ResolvedContextLimit {
  const modelId = input?.modelId ?? '';
  const limits = input?.limits;
  if (limits && modelId) {
    const direct = parseContextLimitTokens(limits[modelId]);
    if (direct !== undefined) {
      return { tokens: direct, source: 'configured' };
    }
    const wanted = normalizeContextModelId(modelId);
    if (wanted) {
      const keys = Object.keys(limits);
      for (const key of keys) {
        if (normalizeContextModelId(key) === wanted) {
          const parsed = parseContextLimitTokens(limits[key]);
          if (parsed !== undefined) {
            return { tokens: parsed, source: 'configured' };
          }
        }
      }
    }
  }
  const known = knownContextLimitTokens(modelId);
  if (known !== undefined) {
    return { tokens: known, source: 'builtin' };
  }
  return { tokens: DEFAULT_CONTEXT_LIMIT_TOKENS, source: 'default' };
}

export function reservedOutputTokens(limitTokens: number): number {
  const limit = parseContextLimitTokens(limitTokens) ?? DEFAULT_CONTEXT_LIMIT_TOKENS;
  if (limit >= 1000000) { return 131072; }
  return Math.min(32768, Math.max(1024, Math.floor(limit * 0.2)));
}

export function compactionTriggerTokens(limitTokens: number): number {
  const limit = parseContextLimitTokens(limitTokens) ?? DEFAULT_CONTEXT_LIMIT_TOKENS;
  const reserved = Math.min(Math.max(0, limit - 4096), reservedOutputTokens(limit));
  const usable = Math.max(4096, limit - reserved);
  return Math.max(4096, Math.floor(usable * 0.9));
}

export function contextCompactionBudget(limitTokens: number, overheadChars: number = 0): number {
  const total = Math.floor(compactionTriggerTokens(limitTokens) * DEFAULT_CHARS_PER_TOKEN);
  return Math.max(8000, Math.min(360000, total - Math.max(0, Math.trunc(overheadChars))));
}
