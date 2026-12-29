export const MIN_CONTEXT_LIMIT_TOKENS: number = 8192;
export const MAX_CONTEXT_LIMIT_TOKENS: number = 2000000;
export const DEFAULT_CONTEXT_LIMIT_TOKENS: number = 128000;
export const DEFAULT_COMPACT_EFFECTIVE_TOKENS: number = 40960;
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

export interface ReasoningEffortOption {
  id: string;
  label: string;
  shortLabel: string;
  description: string;
}

export interface ResolvedReasoningEffort {
  effort: string;
  source: string;
}

export interface ResolveReasoningEffortInput {
  modelId?: string;
  efforts?: Record<string, string>;
  defaultEffort?: string;
  defaultModelId?: string;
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

export interface ModelProviderPreset {
  id: string;
  name: string;
  provider: string;
  protocol: string;
  baseURL: string;
  defaultModel: string;
  apiKeyEnv: string;
  sessionHeader?: string;
}

export interface QualifiedModelRef {
  providerId: string;
  modelId: string;
}

export const PROVIDER_OPTIONS: ProviderOption[] = [
  { id: 'openai', label: 'OpenAI Responses', defaultProtocol: 'responses' },
  { id: 'openai-responses', label: 'OpenAI Responses（显式）', defaultProtocol: 'responses' },
  { id: 'openai-chat', label: 'OpenAI Chat Completions', defaultProtocol: 'chat-completions' },
  { id: 'compatible', label: 'OpenAI 兼容接口', defaultProtocol: 'chat-completions' },
  { id: 'anthropic', label: 'Anthropic Messages', defaultProtocol: 'anthropic-messages' },
  { id: 'deepseek', label: 'DeepSeek Harness', defaultProtocol: 'deepseek-harness' }
];

export const PROTOCOL_OPTIONS: ProtocolOption[] = [
  { id: 'responses', label: 'Responses API' },
  { id: 'chat-completions', label: 'Chat Completions' },
  { id: 'anthropic-messages', label: 'Anthropic Messages API' },
  { id: 'deepseek-harness', label: 'DeepSeek Harness' }
];

export const MODEL_PROVIDER_PRESETS: ModelProviderPreset[] = [
  { id: 'opencode-go', name: 'OpenCode Go', provider: 'openai-chat', protocol: 'chat-completions', baseURL: 'https://opencode.ai/zen/go/v1', defaultModel: 'mimo-v2.5-pro', apiKeyEnv: 'OPENCODE_GO_API_KEY', sessionHeader: 'x-opencode-session' },
  { id: 'openai', name: 'OpenAI', provider: 'openai', protocol: 'responses', baseURL: 'https://api.openai.com/v1', defaultModel: 'gpt-4.1', apiKeyEnv: 'OPENAI_API_KEY' },
  { id: 'anthropic', name: 'Anthropic Claude', provider: 'anthropic', protocol: 'anthropic-messages', baseURL: 'https://api.anthropic.com/v1', defaultModel: 'claude-sonnet-4-20250514', apiKeyEnv: 'ANTHROPIC_API_KEY' },
  { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', protocol: 'deepseek-harness', baseURL: 'https://api.deepseek.com', defaultModel: 'deepseek-chat', apiKeyEnv: 'DEEPSEEK_API_KEY' },
  { id: 'gemini', name: 'Google Gemini (OpenAI 兼容)', provider: 'openai-chat', protocol: 'chat-completions', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-2.5-pro', apiKeyEnv: 'GEMINI_API_KEY' },
  { id: 'siliconflow', name: '硅基流动 SiliconFlow', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://api.siliconflow.cn/v1', defaultModel: 'deepseek-ai/DeepSeek-V3', apiKeyEnv: 'SILICONFLOW_API_KEY' },
  { id: 'volcengine-ark', name: '火山方舟（豆包）', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://ark.cn-beijing.volces.com/api/v3', defaultModel: 'doubao-1-5-pro-32k-250115', apiKeyEnv: 'ARK_API_KEY' },
  { id: 'aliyun-bailian', name: '阿里百炼（通义千问）', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus', apiKeyEnv: 'DASHSCOPE_API_KEY' },
  { id: 'moonshot', name: '月之暗面 Kimi', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-auto', apiKeyEnv: 'MOONSHOT_API_KEY' },
  { id: 'zhipu', name: '智谱 GLM', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4-plus', apiKeyEnv: 'ZHIPU_API_KEY' },
  { id: 'openrouter', name: 'OpenRouter', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-4o', apiKeyEnv: 'OPENROUTER_API_KEY' },
  { id: 'ollama', name: 'Ollama（本地）', provider: 'compatible', protocol: 'chat-completions', baseURL: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen3:8b', apiKeyEnv: 'OLLAMA_API_KEY' }
];

export const REASONING_EFFORT_OPTIONS: ReasoningEffortOption[] = [
  { id: 'auto', label: '自动（默认）', shortLabel: '自动', description: '按任务复杂度自动调节思考强度' },
  { id: 'off', label: '关闭思考', shortLabel: '关闭', description: '不启用深度思考，响应最快' },
  { id: 'low', label: '低', shortLabel: '低', description: '轻量思考，兼顾速度与准确度' },
  { id: 'medium', label: '中', shortLabel: '中', description: '均衡思考，适合常规开发与分析' },
  { id: 'high', label: '高', shortLabel: '高', description: '深度思考，适合复杂架构与排错' },
  { id: 'max', label: '极高', shortLabel: '极高', description: '最大思考预算，适合最难推理任务' }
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

export function normalizeReasoningEffort(value?: string): string {
  if (!value) {
    return 'auto';
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'none') {
    return 'off';
  }
  for (const item of REASONING_EFFORT_OPTIONS) {
    if (item.id === normalized) {
      return item.id;
    }
  }
  return 'auto';
}

export function reasoningEffortLabel(effort?: string): string {
  const normalized = normalizeReasoningEffort(effort);
  for (const item of REASONING_EFFORT_OPTIONS) {
    if (item.id === normalized) {
      return item.label;
    }
  }
  return '自动（默认）';
}

export function reasoningEffortShortLabel(effort?: string): string {
  const normalized = normalizeReasoningEffort(effort);
  for (const item of REASONING_EFFORT_OPTIONS) {
    if (item.id === normalized) {
      return item.shortLabel;
    }
  }
  return '自动';
}

export function resolveModelReasoningEffort(input?: ResolveReasoningEffortInput): ResolvedReasoningEffort {
  const modelId = input?.modelId ? input.modelId.trim() : '';
  const efforts = input?.efforts;
  if (efforts && modelId) {
    const directRaw = efforts[modelId];
    if (directRaw) {
      return { effort: normalizeReasoningEffort(directRaw), source: 'configured' };
    }
    const wanted = normalizeContextModelId(modelId);
    if (wanted) {
      const keys = Object.keys(efforts);
      for (const key of keys) {
        if (normalizeContextModelId(key) === wanted && efforts[key]) {
          return { effort: normalizeReasoningEffort(efforts[key]), source: 'configured' };
        }
      }
    }
  }
  const hasPerModel = Boolean(efforts && Object.keys(efforts).length > 0);
  const defaultModelId = input?.defaultModelId ? input.defaultModelId.trim() : '';
  const matchesDefault = !modelId || !defaultModelId ||
    normalizeContextModelId(modelId) === normalizeContextModelId(defaultModelId);
  if ((!hasPerModel || matchesDefault) && input?.defaultEffort) {
    return { effort: normalizeReasoningEffort(input.defaultEffort), source: 'default' };
  }
  return { effort: 'auto', source: 'default' };
}

export function deriveProviderKey(provider: string, baseUrl: string): string {
  const cleanUrl = baseUrl.trim().replace(/\/+(?:chat\/completions|responses)?$/, '');
  const match = /^https?:\/\/([^/?#]+)/i.exec(cleanUrl);
  const host = match ? match[1].toLowerCase() : 'local';
  const normalizedProvider = provider.trim() || 'openai-chat';
  return normalizedProvider + '@' + host;
}

const QUALIFIED_PROVIDER_ID_RE: RegExp = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function parseQualifiedModelId(raw: string): QualifiedModelRef {
  const trimmed = raw ? raw.trim() : '';
  if (!trimmed) {
    return { providerId: '', modelId: '' };
  }
  const sep = trimmed.indexOf('::');
  if (sep > 0 && sep + 2 < trimmed.length) {
    const providerId = trimmed.slice(0, sep);
    const modelId = trimmed.slice(sep + 2);
    if (QUALIFIED_PROVIDER_ID_RE.test(providerId) && modelId.length > 0) {
      return { providerId: providerId, modelId: modelId };
    }
  }
  return { providerId: '', modelId: trimmed };
}

export function formatQualifiedModelId(providerId: string, modelId: string): string {
  const pid = providerId ? providerId.trim() : '';
  const mid = modelId ? modelId.trim() : '';
  if (!mid) {
    return '';
  }
  return pid ? pid + '::' + mid : mid;
}

export function normalizeContextModelId(modelId: string): string {
  const text = modelId.trim().toLowerCase();
  if (!text) { return ''; }
  const sep = text.indexOf('::');
  const bare = sep > 0 && sep + 2 < text.length ? text.slice(sep + 2) : text;
  const slash = bare.lastIndexOf('/');
  return slash >= 0 ? bare.slice(slash + 1) : bare;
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

const COMPACT_PROMPT_MODEL_RE: RegExp = /(?:^|[-_/:.])(flash|mini|nano|lite|haiku|small|tiny|fast|instant|air|7b|8b|9b|14b)(?:$|[-_/:.\d])/i;

export function isCompactPromptModel(modelId?: string): boolean {
  const id = normalizeContextModelId(modelId ?? '');
  return id.length > 0 && COMPACT_PROMPT_MODEL_RE.test(id);
}

export function effectiveCompactionTokens(limitTokens: number, modelId?: string): number {
  const limit = parseContextLimitTokens(limitTokens) ?? DEFAULT_CONTEXT_LIMIT_TOKENS;
  if (isCompactPromptModel(modelId) && limit > DEFAULT_COMPACT_EFFECTIVE_TOKENS) {
    return DEFAULT_COMPACT_EFFECTIVE_TOKENS;
  }
  return limit;
}

export function reservedOutputTokens(limitTokens: number): number {
  const limit = parseContextLimitTokens(limitTokens) ?? DEFAULT_CONTEXT_LIMIT_TOKENS;
  if (limit >= 1000000) { return 131072; }
  return Math.min(32768, Math.max(1024, Math.floor(limit * 0.2)));
}

export function compactionTriggerTokens(limitTokens: number, modelId?: string): number {
  const limit = effectiveCompactionTokens(limitTokens, modelId);
  const reserved = Math.min(Math.max(0, limit - 4096), reservedOutputTokens(limit));
  const usable = Math.max(4096, limit - reserved);
  return Math.max(4096, Math.floor(usable * 0.9));
}

export function contextCompactionBudget(limitTokens: number, overheadChars: number = 0, modelId?: string): number {
  const total = Math.floor(compactionTriggerTokens(limitTokens, modelId) * DEFAULT_CHARS_PER_TOKEN);
  return Math.max(8000, Math.min(360000, total - Math.max(0, Math.trunc(overheadChars))));
}

export function visionModelHintText(
  visionModel: string,
  primaryModel: string,
  primarySupportsVision: boolean
): string {
  const configured = (visionModel ?? '').trim();
  const primary = (primaryModel ?? '').trim();
  if (configured) {
    return '已配置默认视觉模型 ' + configured + '：当主模型不支持图片或发送多模态请求被拒时，将自动用其识别图片并交接给主模型。';
  }
  if (primary && !primarySupportsVision) {
    return '当前主模型 ' + primary + ' 不支持图片输入。建议配置支持视觉的模型（如 gpt-4o / gemini-2.5-flash / qwen2.5-vl），否则带图任务将无法直接识图。';
  }
  return '留空表示跟随当前主模型处理图片；若主模型为纯文本模型，可在此指定专用视觉模型。';
}

const SHARED_KNOWN_TEXT_ONLY_MODEL_RE: RegExp = /(?:^|[/:_-])(?:deepseek-(?:chat|reasoner|r1|v3|v4)(?:$|[-.])|o[13]-mini|qwen[0-9.]*-coder(?!.*vl)|codestral|embedding|rerank|whisper|tts)/i;
const SHARED_KNOWN_VISION_MODEL_RE: RegExp = /(?:gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|chatgpt-4o|\bo[134](?:[-.]|$)|gemini|claude-(?:3|4|sonnet|opus|haiku)|qwen[0-9.]*-?(?:vl|omni)|qvq|pixtral|llava|glm-[0-9.]+v|kimi.*vl|doubao.*vision|step-1v|minicpm-v|internvl|mimo.*(?:vl|omni)|grok-2-vision|grok-4|llama-4|vision|multimodal|\bvl\b|\bvlm\b)/i;
const SHARED_VISION_UNSUPPORTED_ERROR_RE: RegExp = /(?:image_url|input_image|multimodal|vision|image\s+inputs?|images?\s+(?:are|is)\s+not\s+supported|does\s+not\s+support\s+(?:image|images|vision|multimodal)|unsupported\s+(?:content|message|part)\s+type.*image|cannot\s+(?:process|read|accept)\s+image|only\s+supports?\s+text|unknown\s+variant\s+`?image_url`?|不支持多模态|不支持视觉|不支持图片|不支持图像|非多模态|仅支持(?:纯)?文本|不接受(?:图片|图像)|无法(?:处理|识别|读取)(?:图片|图像)|模型不支持.*(?:多模态|视觉|图片|图像)|\bMODEL_REQUEST_REJECTED:406\b|\bHTTP\s*406\b)/i;

export function supportsVisionModelId(modelId: string, provider?: string, protocol?: string): boolean {
  const normalizedProvider = (provider ?? '').trim().toLowerCase();
  const normalizedProtocol = (protocol ?? '').trim().toLowerCase();
  if (normalizedProvider === 'deepseek' || normalizedProtocol === 'deepseek-harness') {
    return false;
  }
  const parsed = parseQualifiedModelId(modelId ?? '');
  const trimmed = parsed.modelId;
  if (!trimmed || SHARED_KNOWN_TEXT_ONLY_MODEL_RE.test(trimmed)) {
    return false;
  }
  return SHARED_KNOWN_VISION_MODEL_RE.test(trimmed);
}

export function isVisionUnsupportedErrorMessage(message: string): boolean {
  const text = (message ?? '').trim();
  if (!text) {
    return false;
  }
  return SHARED_VISION_UNSUPPORTED_ERROR_RE.test(text);
}
