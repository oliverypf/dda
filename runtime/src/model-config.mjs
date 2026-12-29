import { readFile } from 'node:fs/promises';
import { normalizeCustomInstructions } from './custom-instructions.mjs';
import { normalizeContinuousVerifierConfig } from './continuous-verifier.mjs';
import { roleWorkflowRefs } from './role-workflows.mjs';
import { createPlatformPaths } from './platform/paths.mjs';
import { catalogModelsForProviderEntry, validateProviderModelCatalogs } from './provider-model-catalog.mjs';
import {
  formatQualifiedModelId,
  normalizeContextModelId,
  parseQualifiedModelRef,
  PROVIDER_ID_PATTERN,
  validateModelContextLimits
} from './model-context-limits.mjs';

export { PROVIDER_ID_PATTERN };

// The continuous-verifier budget and criteria are operator configuration, not
// constants. They are validated by the same normaliser the verifier itself
// uses, so a config that reaches the runtime cannot disagree with what the
// verifier accepts.
const validateVerifierConfig = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:verifier');
  }
  for (const key of Object.keys(input)) {
    if (!VERIFIER_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:verifier.${key}`);
  }
  try {
    return normalizeContinuousVerifierConfig(input);
  } catch {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:verifier');
  }
};

export const MODEL_PROVIDERS = Object.freeze([
  'openai',
  'openai-responses',
  'openai-chat',
  'compatible',
  'anthropic',
  'deepseek'
]);

export const MODEL_PROTOCOLS = Object.freeze(['responses', 'chat-completions', 'anthropic-messages', 'deepseek-harness']);

export const PROVIDER_PRESETS = Object.freeze([
  Object.freeze({ id: 'opencode-go', name: 'OpenCode Go', provider: 'openai-chat', protocol: 'chat-completions', baseURL: 'https://opencode.ai/zen/go/v1', defaultModel: 'mimo-v2.5-pro', apiKeyEnv: 'OPENCODE_GO_API_KEY', sessionHeader: 'x-opencode-session' }),
  Object.freeze({ id: 'openai', name: 'OpenAI', provider: 'openai', protocol: 'responses', baseURL: 'https://api.openai.com/v1', defaultModel: 'gpt-4.1', apiKeyEnv: 'OPENAI_API_KEY' }),
  Object.freeze({ id: 'anthropic', name: 'Anthropic Claude', provider: 'anthropic', protocol: 'anthropic-messages', baseURL: 'https://api.anthropic.com/v1', defaultModel: 'claude-sonnet-4-20250514', apiKeyEnv: 'ANTHROPIC_API_KEY' }),
  Object.freeze({ id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', protocol: 'deepseek-harness', baseURL: 'https://api.deepseek.com', defaultModel: 'deepseek-chat', apiKeyEnv: 'DEEPSEEK_API_KEY' }),
  Object.freeze({ id: 'gemini', name: 'Google Gemini (OpenAI 兼容)', provider: 'openai-chat', protocol: 'chat-completions', baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai', defaultModel: 'gemini-2.5-pro', apiKeyEnv: 'GEMINI_API_KEY' }),
  Object.freeze({ id: 'siliconflow', name: '硅基流动 SiliconFlow', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://api.siliconflow.cn/v1', defaultModel: 'deepseek-ai/DeepSeek-V3', apiKeyEnv: 'SILICONFLOW_API_KEY' }),
  Object.freeze({ id: 'volcengine-ark', name: '火山方舟（豆包）', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://ark.cn-beijing.volces.com/api/v3', defaultModel: 'doubao-1-5-pro-32k-250115', apiKeyEnv: 'ARK_API_KEY' }),
  Object.freeze({ id: 'aliyun-bailian', name: '阿里百炼（通义千问）', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus', apiKeyEnv: 'DASHSCOPE_API_KEY' }),
  Object.freeze({ id: 'moonshot', name: '月之暗面 Kimi', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-auto', apiKeyEnv: 'MOONSHOT_API_KEY' }),
  Object.freeze({ id: 'zhipu', name: '智谱 GLM', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://open.bigmodel.cn/api/paas/v4', defaultModel: 'glm-4-plus', apiKeyEnv: 'ZHIPU_API_KEY' }),
  Object.freeze({ id: 'openrouter', name: 'OpenRouter', provider: 'compatible', protocol: 'chat-completions', baseURL: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-4o', apiKeyEnv: 'OPENROUTER_API_KEY' }),
  Object.freeze({ id: 'ollama', name: 'Ollama（本地）', provider: 'compatible', protocol: 'chat-completions', baseURL: 'http://127.0.0.1:11434/v1', defaultModel: 'qwen3:8b', apiKeyEnv: 'OLLAMA_API_KEY' })
]);

export const REASONING_EFFORTS = Object.freeze(['auto', 'off', 'low', 'medium', 'high', 'max']);

export const normalizeReasoningEffort = (value) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === 'none') return 'off';
  return REASONING_EFFORTS.includes(normalized) ? normalized : null;
};

export const resolveModelReasoningEffort = ({ modelId, efforts, defaultEffort } = {}) => {
  if (efforts && typeof efforts === 'object' && !Array.isArray(efforts)) {
    const direct = typeof modelId === 'string' ? normalizeReasoningEffort(efforts[modelId]) : undefined;
    if (direct) return { effort: direct, source: 'configured' };
    const wanted = normalizeContextModelId(modelId);
    if (wanted) {
      for (const [key, value] of Object.entries(efforts)) {
        if (normalizeContextModelId(key) !== wanted) continue;
        const parsed = normalizeReasoningEffort(value);
        if (parsed) return { effort: parsed, source: 'configured' };
      }
    }
  }
  const fallback = normalizeReasoningEffort(defaultEffort);
  if (fallback) return { effort: fallback, source: 'default' };
  return { effort: 'auto', source: 'default' };
};

// A provider's default wire protocol is intrinsic to the provider, not to the
// global default route.  `--provider openai` must keep using Responses even
// when the shipped default model is an OpenAI-compatible Chat Completions
// gateway such as OpenCode Go.
const defaultProtocolFor = (provider) => {
  if (provider === 'deepseek') return 'deepseek-harness';
  if (provider === 'anthropic') return 'anthropic-messages';
  if (provider === 'openai-chat' || provider === 'compatible') return 'chat-completions';
  return 'responses';
};

const defaultApiKeyEnvForProvider = ({ provider, baseURL, endpoint } = {}) => {
  if (provider === 'deepseek') return 'DEEPSEEK_API_KEY';
  if (provider === 'anthropic') return 'ANTHROPIC_API_KEY';
  if (provider === 'openai' || provider === 'openai-responses') return 'OPENAI_API_KEY';
  if (normalizeOpenCodeRoute(baseURL) || normalizeOpenCodeRoute(endpoint)) return 'OPENCODE_GO_API_KEY';
  return undefined;
};

export const DEFAULT_MODEL_CONFIG = Object.freeze({
  schemaVersion: '1.0',
  provider: 'openai-chat',
  protocol: 'chat-completions',
  model: 'mimo-v2.5-pro',
  baseURL: 'https://opencode.ai/zen/go/v1',
  apiKeyEnv: 'OPENCODE_GO_API_KEY',
  sessionHeader: 'x-opencode-session'
});

// OpenCode Go removed the short `mimo-v2.6` alias while retaining the
// explicitly versioned variants. Keep old dda installations usable by
// normalising that alias only on the OpenCode Go route; other providers and
// user-selected model ids remain untouched.
const normalizeOpenCodeRoute = (value) => {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value.trim());
    const path = url.pathname.replace(/\/+$/u, '').replace(/\/chat\/completions$/u, '');
    return url.origin === 'https://opencode.ai' && path === '/zen/go/v1';
  } catch {
    return false;
  }
};

export const normalizeLegacyModelAlias = ({ provider, model, baseURL, endpoint } = {}) => {
  if (provider !== 'openai-chat' || model !== 'mimo-v2.6') return model;
  if (normalizeOpenCodeRoute(baseURL) || normalizeOpenCodeRoute(endpoint)) return 'mimo-v2.6-pro';
  return model;
};

export const defaultModelConfigPath = (env = process.env) => createPlatformPaths(env).modelConfigPath();

const MAX_CONFIG_CHARS = 32 * 1024;
const ALLOWED_KEYS = new Set([
  'schemaVersion',
  'provider',
  'protocol',
  'model',
  'visionModel',
  'baseURL',
  'endpoint',
  'apiKeyEnv',
  'headers',
  'sessionHeader',
  'reasoningEffort',
  'customInstructions',
  'models',
  'roleBindings',
  'verifier',
  'decision',
  'imageGeneration',
  'providerModelCatalogs',
  'modelContextLimits',
  'modelReasoningEfforts',
  'activeProviderId',
  'providers'
]);
const API_KEY_ENV_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/;
const PROVIDER_ENTRY_KEYS = new Set(['id', 'name', 'enabled', 'provider', 'protocol', 'model', 'visionModel', 'baseURL', 'endpoint', 'apiKeyEnv', 'headers', 'sessionHeader', 'reasoningEffort']);
const MAX_PROVIDERS = 64;
const ROLE_BINDING_KEYS = new Set(['skill', 'agentProfile', 'executorId', 'selector', 'modelId', 'allowList', 'requiredCapabilities', 'requireEligible', 'candidateBindings', 'fanout', 'selectionPolicyRef', 'fanoutBudget']);
const CANDIDATE_BINDING_KEYS = new Set(['bindingId', 'modelId', 'expectedCost', 'expectedLatencyMs', 'expectedTokens']);
const FANOUT_BUDGET_KEYS = new Set(['maxCandidates', 'maxConcurrency', 'maxCost', 'maxTokens']);
const VERIFIER_KEYS = new Set(['criteria', 'repetitions', 'maxComparisons', 'pivots', 'seed', 'maxPromptChars', 'passThreshold', 'failThreshold']);
const DECISION_KEYS = new Set(['enabled', 'enforce', 'endpoint', 'apiKeyEnv', 'model', 'timeoutMs', 'verificationTimeoutMs', 'maxStateChars', 'fallback', 'classificationEnabled', 'routeSelectionEnabled', 'topologyEnabled', 'planReviewEnabled', 'diagnosisEnabled', 'recoveryDirectionEnabled', 'contextPackEnabled', 'readonlyFastPathEnabled', 'planTierEnabled', 'roleSetEnabled', 'executionProfileEnabled', 'controlJudgmentsEnabled', 'singleAgentPlanEnabled']);
const DECISION_FALLBACK_KEYS = new Set(['enabled', 'endpoint', 'apiKeyEnv', 'model', 'timeoutMs', 'verificationTimeoutMs']);
const IMAGE_GENERATION_KEYS = new Set(['enabled', 'baseURL', 'endpoint', 'apiKeyEnv', 'model', 'refMode']);
const IMAGE_REF_MODES = new Set(['auto', 'openai-edits', 'reference-body', 'prompt-only']);
const MODEL_ENTRY_KEYS = new Set(['id', 'modelId', 'provider', 'protocol', 'model', 'baseURL', 'endpoint', 'apiKeyEnv', 'headers', 'sessionHeader', 'reasoningEffort', 'capabilities', 'roles', 'costPer1kTokens', 'latencyMs', 'state', 'version']);

const clone = (value) => structuredClone(value);

const optionalString = (value, field, maxLength = 500) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  }
  return value.trim();
};

const validateUrl = (value, field) => {
  if (value === undefined) return undefined;
  const text = optionalString(value, field, 2000);
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  }
  return text;
};

const validateNonNegativeNumber = (value, field) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  return value;
};

const validateBoundedInteger = (value, field, min, max) => {
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  return value;
};

const validateStringList = (value, field, max = 32) => {
  if (!Array.isArray(value) || value.length > max || value.some((item) => typeof item !== 'string' || !item.trim() || item.length > 160)) {
    throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  }
  return [...new Set(value.map((item) => item.trim()))];
};

const HEADER_NAME_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,120}$/;
const RESERVED_HEADER_NAMES = new Set(['accept', 'authorization', 'content-length', 'content-type', 'host']);

const validateHeaderName = (value, field) => {
  if (typeof value !== 'string' || !HEADER_NAME_PATTERN.test(value) || RESERVED_HEADER_NAMES.has(value.toLowerCase())) {
    throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  }
  return value;
};

const validateHeaders = (value, field) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  const entries = Object.entries(value);
  if (entries.length > 32) throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  const headers = {};
  for (const [name, headerValue] of entries) {
    const key = validateHeaderName(name, `${field}.${name}`);
    if (typeof headerValue !== 'string' || headerValue.length > 2000 || /[\r\n]/u.test(headerValue)) {
      throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}.${name}`);
    }
    headers[key] = headerValue;
  }
  return headers;
};

const validateSessionHeader = (value) => {
  if (value === undefined) return undefined;
  return validateHeaderName(optionalString(value, 'sessionHeader', 120), 'sessionHeader');
};

const validateReasoningEffort = (value, field) => {
  if (value === undefined) return undefined;
  const normalized = normalizeReasoningEffort(value);
  if (!normalized) throw new Error(`MODEL_CONFIG_INVALID_FIELD:${field}`);
  return normalized;
};

const validateProviderEntry = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:providers');
  }
  for (const key of Object.keys(input)) {
    if (!PROVIDER_ENTRY_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:providers.${key}`);
  }
  const id = optionalString(input.id, 'providers.id', 64);
  if (!id || !PROVIDER_ID_PATTERN.test(id)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:providers.id');
  }
  const name = optionalString(input.name, 'providers.name', 120);
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:providers.enabled');
  }
  const enabled = input.enabled ?? true;
  const provider = optionalString(input.provider, 'providers.provider', 80);
  if (!provider || !MODEL_PROVIDERS.includes(provider)) {
    throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER:${provider}`);
  }
  const rawProtocol = optionalString(input.protocol, 'providers.protocol', 40);
  const protocol = rawProtocol ?? defaultProtocolFor(provider);
  if (!MODEL_PROTOCOLS.includes(protocol)) {
    throw new Error(`MODEL_CONFIG_UNKNOWN_PROTOCOL:${protocol}`);
  }
  if (provider === 'deepseek' && protocol !== 'deepseek-harness') {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:providers.protocol');
  }
  if (provider === 'anthropic' && protocol !== 'anthropic-messages') {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:providers.protocol');
  }
  const model = optionalString(input.model, 'providers.model', 200);
  if (!model) throw new Error('MODEL_CONFIG_INVALID_FIELD:providers.model');
  const visionModel = optionalString(input.visionModel, 'providers.visionModel', 200);
  if (visionModel !== undefined && !MODEL_ID_PATTERN.test(visionModel)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:providers.visionModel');
  }
  const baseURL = validateUrl(input.baseURL, 'providers.baseURL');
  const endpoint = validateUrl(input.endpoint, 'providers.endpoint');
  const rawApiKeyEnv = optionalString(input.apiKeyEnv, 'providers.apiKeyEnv', 120);
  if (rawApiKeyEnv !== undefined && !API_KEY_ENV_PATTERN.test(rawApiKeyEnv)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:providers.apiKeyEnv');
  }
  const apiKeyEnv = rawApiKeyEnv ?? defaultApiKeyEnvForProvider({ provider, baseURL, endpoint });
  const headers = input.headers === undefined ? undefined : validateHeaders(input.headers, 'providers.headers');
  const sessionHeader = input.sessionHeader === undefined ? undefined : validateHeaderName(optionalString(input.sessionHeader, 'providers.sessionHeader', 120), 'providers.sessionHeader');
  const reasoningEffort = validateReasoningEffort(input.reasoningEffort, 'providers.reasoningEffort');
  return {
    id,
    ...(name ? { name } : {}),
    enabled,
    provider,
    protocol,
    model,
    ...(visionModel ? { visionModel } : {}),
    ...(baseURL ? { baseURL } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(headers ? { headers } : {}),
    ...(sessionHeader ? { sessionHeader } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {})
  };
};

const validateProviders = (input) => {
  if (!Array.isArray(input) || input.length > MAX_PROVIDERS) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:providers');
  }
  const seen = new Set();
  return input.map((entry) => {
    const validated = validateProviderEntry(entry);
    if (seen.has(validated.id)) throw new Error('MODEL_CONFIG_INVALID_FIELD:providers.id');
    seen.add(validated.id);
    return validated;
  });
};

const validateModelReasoningEffortsEntry = (input) => {
  if (input === undefined) return undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:modelReasoningEfforts');
  }
  const entries = Object.entries(input);
  if (entries.length > 256) throw new Error('MODEL_CONFIG_INVALID_FIELD:modelReasoningEfforts');
  const efforts = {};
  const seen = new Set();
  for (const [modelId, value] of entries) {
    if (typeof modelId !== 'string' || modelId !== modelId.trim() || !MODEL_ID_PATTERN.test(modelId)) {
      throw new Error('MODEL_CONFIG_INVALID_FIELD:modelReasoningEfforts');
    }
    const ref = parseQualifiedModelRef(modelId);
    const dedupeKey = `${ref.providerId ? ref.providerId.toLowerCase() : ''}::${normalizeContextModelId(modelId)}`;
    if (seen.has(dedupeKey)) throw new Error('MODEL_CONFIG_INVALID_FIELD:modelReasoningEfforts');
    seen.add(dedupeKey);
    const effort = normalizeReasoningEffort(value);
    if (!effort) throw new Error('MODEL_CONFIG_INVALID_FIELD:modelReasoningEfforts');
    efforts[modelId] = effort;
  }
  return Object.keys(efforts).length > 0 ? efforts : undefined;
};

export const validateModelReasoningEfforts = validateModelReasoningEffortsEntry;

const validateModelContextLimitsQualified = (input) => {
  if (input === undefined) return undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:modelContextLimits');
  }
  const entries = Object.entries(input);
  if (entries.length > 256) throw new Error('MODEL_CONFIG_INVALID_FIELD:modelContextLimits');
  const seen = new Set();
  const bareOnly = {};
  const hasQualified = entries.some(([modelId]) => Boolean(parseQualifiedModelRef(modelId).providerId));
  if (!hasQualified) return validateModelContextLimits(input);
  const limits = {};
  for (const [modelId, value] of entries) {
    if (typeof modelId !== 'string' || modelId !== modelId.trim() || !MODEL_ID_PATTERN.test(modelId)) {
      throw new Error('MODEL_CONFIG_INVALID_FIELD:modelContextLimits');
    }
    const ref = parseQualifiedModelRef(modelId);
    const dedupeKey = `${ref.providerId ? ref.providerId.toLowerCase() : ''}::${normalizeContextModelId(modelId)}`;
    if (seen.has(dedupeKey)) throw new Error('MODEL_CONFIG_INVALID_FIELD:modelContextLimits');
    seen.add(dedupeKey);
    const checked = validateModelContextLimits({ [modelId]: value });
    if (!checked || checked[modelId] === undefined) throw new Error('MODEL_CONFIG_INVALID_FIELD:modelContextLimits');
    limits[modelId] = checked[modelId];
    bareOnly[modelId] = checked[modelId];
  }
  return Object.keys(limits).length > 0 ? limits : undefined;
};

const validateModelEntry = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('MODEL_CONFIG_INVALID_FIELD:models');
  for (const key of Object.keys(input)) if (!MODEL_ENTRY_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:models.${key}`);
  const modelId = optionalString(input.modelId ?? input.id, 'models.modelId', 240);
  if (!modelId || !MODEL_ID_PATTERN.test(modelId)) throw new Error('MODEL_CONFIG_INVALID_FIELD:models.modelId');
  const provider = optionalString(input.provider, 'models.provider', 80);
  if (!provider || !MODEL_PROVIDERS.includes(provider)) throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER:${provider}`);
  const protocol = optionalString(input.protocol, 'models.protocol', 40);
  if (!protocol || !MODEL_PROTOCOLS.includes(protocol)) throw new Error(`MODEL_CONFIG_UNKNOWN_PROTOCOL:${protocol}`);
  const model = optionalString(input.model, 'models.model', 200);
  if (!model) throw new Error('MODEL_CONFIG_INVALID_FIELD:models.model');
  const apiKeyEnv = optionalString(input.apiKeyEnv, 'models.apiKeyEnv', 120);
  if (apiKeyEnv !== undefined && !API_KEY_ENV_PATTERN.test(apiKeyEnv)) throw new Error('MODEL_CONFIG_INVALID_FIELD:models.apiKeyEnv');
  const state = input.state ?? 'ACTIVE';
  if (!['ACTIVE', 'DEGRADED', 'DISABLED', 'QUARANTINED'].includes(state)) throw new Error('MODEL_CONFIG_INVALID_FIELD:models.state');
  const costPer1kTokens = input.costPer1kTokens === undefined ? undefined : Number(input.costPer1kTokens);
  const latencyMs = input.latencyMs === undefined ? undefined : Number(input.latencyMs);
  if (costPer1kTokens !== undefined && (!Number.isFinite(costPer1kTokens) || costPer1kTokens < 0)) throw new Error('MODEL_CONFIG_INVALID_FIELD:models.costPer1kTokens');
  if (latencyMs !== undefined && (!Number.isFinite(latencyMs) || latencyMs < 0)) throw new Error('MODEL_CONFIG_INVALID_FIELD:models.latencyMs');
  return {
    modelId,
    provider,
    protocol,
    model,
    ...(input.baseURL === undefined ? {} : { baseURL: validateUrl(input.baseURL, 'models.baseURL') }),
    ...(input.endpoint === undefined ? {} : { endpoint: validateUrl(input.endpoint, 'models.endpoint') }),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(input.headers === undefined ? {} : { headers: validateHeaders(input.headers, 'models.headers') }),
    ...(input.sessionHeader === undefined ? {} : { sessionHeader: validateSessionHeader(input.sessionHeader) }),
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: validateReasoningEffort(input.reasoningEffort, 'models.reasoningEffort') }),
    ...(input.capabilities === undefined ? {} : { capabilities: validateStringList(input.capabilities, 'models.capabilities') }),
    ...(input.roles === undefined ? {} : { roles: validateStringList(input.roles, 'models.roles') }),
    ...(costPer1kTokens === undefined ? {} : { costPer1kTokens }),
    ...(latencyMs === undefined ? {} : { latencyMs }),
    state,
    ...(input.version === undefined ? {} : { version: optionalString(input.version, 'models.version', 64) })
  };
};

const validateRoleBindings = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('MODEL_CONFIG_INVALID_FIELD:roleBindings');
  const result = {};
  for (const [role, raw] of Object.entries(input)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(role)) throw new Error('MODEL_CONFIG_INVALID_FIELD:roleBindings');
    if (typeof raw === 'string') {
      result[role] = raw.trim();
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`MODEL_CONFIG_INVALID_FIELD:roleBindings.${role}`);
    for (const key of Object.keys(raw)) if (!ROLE_BINDING_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:roleBindings.${role}.${key}`);
    const workflowRefs = roleWorkflowRefs(raw, role);
    if (Object.keys(workflowRefs).length && Object.keys(raw).every(key => key in workflowRefs)) {
      result[role] = workflowRefs;
      continue;
    }
    const selector = raw.selector ?? (raw.modelId ? 'PINNED' : (raw.candidateBindings ? 'CANDIDATE_SET' : 'ALLOW_LIST'));
    if (!['PINNED', 'ALLOW_LIST', 'BEST_AVAILABLE', 'CANDIDATE_SET'].includes(selector)) throw new Error(`MODEL_CONFIG_INVALID_FIELD:roleBindings.${role}.selector`);
    if (selector === 'CANDIDATE_SET') {
      // Candidate-set shape is validated here so a malformed fanout fails at
      // config load, not in the middle of a task.
      if (!Array.isArray(raw.candidateBindings) || raw.candidateBindings.length < 1 || raw.candidateBindings.length > 16) {
        throw new Error(`MODEL_CONFIG_INVALID_FIELD:roleBindings.${role}.candidateBindings`);
      }
      const candidateBindings = raw.candidateBindings.map((binding, index) => {
        if (!binding || typeof binding !== 'object' || Array.isArray(binding)) throw new Error(`MODEL_CONFIG_INVALID_FIELD:roleBindings.${role}.candidateBindings[${index}]`);
        for (const key of Object.keys(binding)) {
          if (!CANDIDATE_BINDING_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:roleBindings.${role}.candidateBindings[${index}].${key}`);
        }
        const modelId = optionalString(binding.modelId, `roleBindings.${role}.candidateBindings[${index}].modelId`, 240);
        if (!modelId || !MODEL_ID_PATTERN.test(modelId)) throw new Error(`MODEL_CONFIG_INVALID_FIELD:roleBindings.${role}.candidateBindings[${index}].modelId`);
        const bindingId = binding.bindingId === undefined ? undefined : optionalString(binding.bindingId, `roleBindings.${role}.candidateBindings[${index}].bindingId`, 240);
        return {
          modelId,
          ...(bindingId ? { bindingId } : {}),
          ...(binding.expectedCost === undefined ? {} : { expectedCost: validateNonNegativeNumber(binding.expectedCost, `roleBindings.${role}.candidateBindings[${index}].expectedCost`) }),
          ...(binding.expectedLatencyMs === undefined ? {} : { expectedLatencyMs: validateNonNegativeNumber(binding.expectedLatencyMs, `roleBindings.${role}.candidateBindings[${index}].expectedLatencyMs`) }),
          ...(binding.expectedTokens === undefined ? {} : { expectedTokens: validateNonNegativeNumber(binding.expectedTokens, `roleBindings.${role}.candidateBindings[${index}].expectedTokens`) })
        };
      });
      if (raw.fanout !== undefined && (!Number.isInteger(raw.fanout) || raw.fanout < 1 || raw.fanout > candidateBindings.length)) {
        throw new Error(`MODEL_CONFIG_INVALID_FIELD:roleBindings.${role}.fanout`);
      }
      let fanoutBudget;
      if (raw.fanoutBudget !== undefined) {
        if (!raw.fanoutBudget || typeof raw.fanoutBudget !== 'object' || Array.isArray(raw.fanoutBudget)) {
          throw new Error(`MODEL_CONFIG_INVALID_FIELD:roleBindings.${role}.fanoutBudget`);
        }
        for (const key of Object.keys(raw.fanoutBudget)) {
          if (!FANOUT_BUDGET_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:roleBindings.${role}.fanoutBudget.${key}`);
        }
        fanoutBudget = {
          ...(raw.fanoutBudget.maxCandidates === undefined ? {} : { maxCandidates: validateBoundedInteger(raw.fanoutBudget.maxCandidates, `roleBindings.${role}.fanoutBudget.maxCandidates`, 1, 16) }),
          ...(raw.fanoutBudget.maxConcurrency === undefined ? {} : { maxConcurrency: validateBoundedInteger(raw.fanoutBudget.maxConcurrency, `roleBindings.${role}.fanoutBudget.maxConcurrency`, 1, 8) }),
          ...(raw.fanoutBudget.maxCost === undefined ? {} : { maxCost: validateNonNegativeNumber(raw.fanoutBudget.maxCost, `roleBindings.${role}.fanoutBudget.maxCost`) }),
          ...(raw.fanoutBudget.maxTokens === undefined ? {} : { maxTokens: validateNonNegativeNumber(raw.fanoutBudget.maxTokens, `roleBindings.${role}.fanoutBudget.maxTokens`) })
        };
      }
      result[role] = {
        ...workflowRefs, selector,
        candidateBindings,
        ...(raw.fanout === undefined ? {} : { fanout: raw.fanout }),
        ...(raw.selectionPolicyRef === undefined ? {} : { selectionPolicyRef: optionalString(raw.selectionPolicyRef, `roleBindings.${role}.selectionPolicyRef`, 120) }),
        ...(fanoutBudget === undefined ? {} : { fanoutBudget })
      };
      continue;
    }
    result[role] = {
      ...workflowRefs, selector,
      ...(raw.modelId === undefined ? {} : { modelId: optionalString(raw.modelId, `roleBindings.${role}.modelId`, 240) }),
      ...(raw.allowList === undefined ? {} : { allowList: validateStringList(raw.allowList, `roleBindings.${role}.allowList`, 256) }),
      ...(raw.requiredCapabilities === undefined ? {} : { requiredCapabilities: validateStringList(raw.requiredCapabilities, `roleBindings.${role}.requiredCapabilities`) }),
      ...(raw.requireEligible === undefined ? {} : { requireEligible: raw.requireEligible === true })
    };
  }
  return result;
};

const validateDecisionConfig = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:decision');
  }
  for (const key of Object.keys(input)) {
    if (!DECISION_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:decision.${key}`);
  }
  for (const key of ['enabled', 'enforce', 'classificationEnabled', 'routeSelectionEnabled', 'topologyEnabled', 'planReviewEnabled', 'diagnosisEnabled', 'recoveryDirectionEnabled', 'contextPackEnabled', 'readonlyFastPathEnabled', 'planTierEnabled', 'roleSetEnabled', 'executionProfileEnabled', 'controlJudgmentsEnabled', 'singleAgentPlanEnabled']) {
    if (input[key] !== undefined && typeof input[key] !== 'boolean') {
      throw new Error(`MODEL_CONFIG_INVALID_FIELD:decision.${key}`);
    }
  }
  const endpoint = validateUrl(input.endpoint, 'decision.endpoint');
  const apiKeyEnv = optionalString(input.apiKeyEnv, 'decision.apiKeyEnv', 120);
  if (apiKeyEnv !== undefined && !API_KEY_ENV_PATTERN.test(apiKeyEnv)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:decision.apiKeyEnv');
  }
  const model = optionalString(input.model, 'decision.model', 200);
  const timeoutMs = input.timeoutMs === undefined
    ? undefined
    : validateBoundedInteger(input.timeoutMs, 'decision.timeoutMs', 100, 10000);
  const maxStateChars = input.maxStateChars === undefined
    ? undefined
    : validateBoundedInteger(input.maxStateChars, 'decision.maxStateChars', 1000, 32000);
  const verificationTimeoutMs = input.verificationTimeoutMs === undefined
    ? undefined : validateBoundedInteger(input.verificationTimeoutMs, 'decision.verificationTimeoutMs', 100, 60000);
  const fallback = input.fallback === undefined ? undefined : validateDecisionFallbackConfig(input.fallback);
  return {
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(input.enforce === undefined ? {} : { enforce: input.enforce }),
    ...(endpoint ? { endpoint } : {}),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(model ? { model } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(verificationTimeoutMs === undefined ? {} : { verificationTimeoutMs }),
    ...(maxStateChars === undefined ? {} : { maxStateChars }),
    ...(fallback === undefined ? {} : { fallback }),
    ...(input.classificationEnabled === undefined ? {} : { classificationEnabled: input.classificationEnabled }),
    ...(input.routeSelectionEnabled === undefined ? {} : { routeSelectionEnabled: input.routeSelectionEnabled }),
    ...(input.topologyEnabled === undefined ? {} : { topologyEnabled: input.topologyEnabled }),
    ...(input.planReviewEnabled === undefined ? {} : { planReviewEnabled: input.planReviewEnabled }),
    ...(input.diagnosisEnabled === undefined ? {} : { diagnosisEnabled: input.diagnosisEnabled })
    ,...(input.recoveryDirectionEnabled === undefined ? {} : { recoveryDirectionEnabled: input.recoveryDirectionEnabled })
    ,...(input.contextPackEnabled === undefined ? {} : { contextPackEnabled: input.contextPackEnabled })
    ,...(input.readonlyFastPathEnabled === undefined ? {} : { readonlyFastPathEnabled: input.readonlyFastPathEnabled })
    ,...(input.planTierEnabled === undefined ? {} : { planTierEnabled: input.planTierEnabled })
    ,...(input.roleSetEnabled === undefined ? {} : { roleSetEnabled: input.roleSetEnabled })
    ,...(input.executionProfileEnabled === undefined ? {} : { executionProfileEnabled: input.executionProfileEnabled })
    ,...(input.controlJudgmentsEnabled === undefined ? {} : { controlJudgmentsEnabled: input.controlJudgmentsEnabled })
    ,...(input.singleAgentPlanEnabled === undefined ? {} : { singleAgentPlanEnabled: input.singleAgentPlanEnabled })
  };
};

const validateDecisionFallbackConfig = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:decision.fallback');
  }
  for (const key of Object.keys(input)) {
    if (!DECISION_FALLBACK_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:decision.fallback.${key}`);
  }
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:decision.fallback.enabled');
  }
  const endpoint = validateUrl(input.endpoint, 'decision.fallback.endpoint');
  const apiKeyEnv = optionalString(input.apiKeyEnv, 'decision.fallback.apiKeyEnv', 120);
  if (apiKeyEnv !== undefined && !API_KEY_ENV_PATTERN.test(apiKeyEnv)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:decision.fallback.apiKeyEnv');
  }
  const model = optionalString(input.model, 'decision.fallback.model', 200);
  const timeoutMs = input.timeoutMs === undefined
    ? undefined : validateBoundedInteger(input.timeoutMs, 'decision.fallback.timeoutMs', 100, 10000);
  const verificationTimeoutMs = input.verificationTimeoutMs === undefined
    ? undefined : validateBoundedInteger(input.verificationTimeoutMs, 'decision.fallback.verificationTimeoutMs', 100, 60000);
  return {
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(endpoint ? { endpoint } : {}),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(model ? { model } : {}),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(verificationTimeoutMs === undefined ? {} : { verificationTimeoutMs })
  };
};

const validateImageGenerationConfig = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:imageGeneration');
  }
  for (const key of Object.keys(input)) {
    if (!IMAGE_GENERATION_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:imageGeneration.${key}`);
  }
  if (input.enabled !== undefined && typeof input.enabled !== 'boolean') {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:imageGeneration.enabled');
  }
  const baseURL = validateUrl(input.baseURL, 'imageGeneration.baseURL');
  const endpoint = validateUrl(input.endpoint, 'imageGeneration.endpoint');
  const apiKeyEnv = optionalString(input.apiKeyEnv, 'imageGeneration.apiKeyEnv', 120);
  if (apiKeyEnv !== undefined && !API_KEY_ENV_PATTERN.test(apiKeyEnv)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:imageGeneration.apiKeyEnv');
  }
  const model = optionalString(input.model, 'imageGeneration.model', 200);
  if (model !== undefined && /[\u0000-\u001F\u007F]/u.test(model)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:imageGeneration.model');
  }
  const refMode = optionalString(input.refMode, 'imageGeneration.refMode', 40);
  if (refMode !== undefined && !IMAGE_REF_MODES.has(refMode)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:imageGeneration.refMode');
  }
  return {
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    ...(baseURL ? { baseURL } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(model ? { model } : {}),
    ...(refMode ? { refMode } : {})
  };
};

export const validateModelConfig = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('MODEL_CONFIG_INVALID');
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_KEYS.has(key)) throw new Error(`MODEL_CONFIG_UNKNOWN_FIELD:${key}`);
  }
  if (input.schemaVersion !== undefined && input.schemaVersion !== '1.0') {
    throw new Error('MODEL_CONFIG_UNSUPPORTED_SCHEMA');
  }
  const provider = optionalString(input.provider, 'provider', 80);
  if (provider !== undefined && !MODEL_PROVIDERS.includes(provider)) {
    throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER:${provider}`);
  }
  const protocol = optionalString(input.protocol, 'protocol', 40);
  if (protocol !== undefined && !MODEL_PROTOCOLS.includes(protocol)) {
    throw new Error(`MODEL_CONFIG_UNKNOWN_PROTOCOL:${protocol}`);
  }
  if (provider === 'anthropic' && protocol !== undefined && protocol !== 'anthropic-messages') {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:protocol');
  }
  const model = optionalString(input.model, 'model', 200);
  const visionModel = optionalString(input.visionModel, 'visionModel', 200);
  if (visionModel !== undefined && !MODEL_ID_PATTERN.test(visionModel)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:visionModel');
  }
  const apiKeyEnv = optionalString(input.apiKeyEnv, 'apiKeyEnv', 120);
  if (apiKeyEnv !== undefined && !API_KEY_ENV_PATTERN.test(apiKeyEnv)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:apiKeyEnv');
  }
  const baseURL = validateUrl(input.baseURL, 'baseURL');
  const endpoint = validateUrl(input.endpoint, 'endpoint');
  const reasoningEffort = validateReasoningEffort(input.reasoningEffort, 'reasoningEffort');
  const customInstructions = normalizeCustomInstructions(input.customInstructions);
  const modelContextLimits = input.modelContextLimits === undefined
    ? undefined
    : validateModelContextLimitsQualified(input.modelContextLimits);
  const modelReasoningEfforts = input.modelReasoningEfforts === undefined
    ? undefined
    : validateModelReasoningEfforts(input.modelReasoningEfforts);
  const providers = input.providers === undefined ? undefined : validateProviders(input.providers);
  const activeProviderId = optionalString(input.activeProviderId, 'activeProviderId', 64);
  if (activeProviderId !== undefined && !PROVIDER_ID_PATTERN.test(activeProviderId)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:activeProviderId');
  }
  if (activeProviderId !== undefined && providers && providers.length > 0
    && !providers.some((entry) => entry.id === activeProviderId)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:activeProviderId');
  }
  return {
    schemaVersion: '1.0',
    ...(provider ? { provider } : {}),
    ...(protocol ? { protocol } : {}),
    ...(model ? { model } : {}),
    ...(visionModel ? { visionModel } : {}),
    ...(baseURL ? { baseURL } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(input.headers === undefined ? {} : { headers: validateHeaders(input.headers, 'headers') }),
    ...(input.sessionHeader === undefined ? {} : { sessionHeader: validateSessionHeader(input.sessionHeader) }),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(customInstructions ? { customInstructions } : {}),
    ...(input.models === undefined ? {} : {
      models: Array.isArray(input.models) && input.models.length <= 256 ? input.models.map(validateModelEntry) : (() => { throw new Error('MODEL_CONFIG_INVALID_FIELD:models'); })()
    }),
    ...(input.roleBindings === undefined ? {} : { roleBindings: validateRoleBindings(input.roleBindings) }),
    ...(input.verifier === undefined ? {} : { verifier: validateVerifierConfig(input.verifier) }),
    ...(input.decision === undefined ? {} : { decision: validateDecisionConfig(input.decision) }),
    ...(input.imageGeneration === undefined ? {} : { imageGeneration: validateImageGenerationConfig(input.imageGeneration) }),
    ...(input.providerModelCatalogs === undefined ? {} : { providerModelCatalogs: validateProviderModelCatalogs(input.providerModelCatalogs) }),
    ...(modelContextLimits ? { modelContextLimits } : {}),
    ...(modelReasoningEfforts ? { modelReasoningEfforts } : {}),
    ...(activeProviderId ? { activeProviderId } : {}),
    ...(providers ? { providers } : {})
  };
};

export const loadModelConfig = async (configPath, { required = false } = {}) => {
  if (!configPath) {
    if (required) throw new Error('MODEL_CONFIG_PATH_REQUIRED');
    return {};
  }
  let raw;
  try {
    raw = await readFile(configPath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT' && !required) return {};
    if (error?.code === 'ENOENT') throw new Error(`MODEL_CONFIG_NOT_FOUND:${configPath}`);
    throw new Error(`MODEL_CONFIG_READ:${error instanceof Error ? error.message : String(error)}`);
  }
  if (raw.length > MAX_CONFIG_CHARS) throw new Error('MODEL_CONFIG_TOO_LARGE');
  let parsed;
  try {
    parsed = JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw);
  } catch {
    throw new Error('MODEL_CONFIG_INVALID_JSON');
  }
  return validateModelConfig(parsed);
};

const synthesizeModelsFromProviders = (fileConfig) => {
  const providers = Array.isArray(fileConfig?.providers) ? fileConfig.providers : [];
  const explicit = Array.isArray(fileConfig?.models) ? fileConfig.models.map(clone) : [];
  const seen = new Set(explicit.map((entry) => entry.modelId ?? entry.id).filter(Boolean));
  const synthesized = [...explicit];
  const topVisionRef = parseQualifiedModelRef(fileConfig?.visionModel);
  for (const entry of providers) {
    if (!entry || entry.enabled === false) continue;
    const protocol = entry.protocol ?? defaultProtocolFor(entry.provider);
    const catalogIds = catalogModelsForProviderEntry(fileConfig, entry).map((m) => m.id);
    const rawVision = typeof entry.visionModel === 'string' && entry.visionModel.trim() && !entry.visionModel.includes('::')
      ? entry.visionModel.trim()
      : undefined;
    const topVisionForEntry = topVisionRef.providerId && topVisionRef.providerId === entry.id
      ? topVisionRef.modelId
      : undefined;
    const modelIds = [...new Set([entry.model, ...(rawVision ? [rawVision] : []), ...(topVisionForEntry ? [topVisionForEntry] : []), ...catalogIds].filter((id) => typeof id === 'string' && id.trim()))];
    for (const rawModelId of modelIds) {
      const modelId = formatQualifiedModelId(entry.id, rawModelId);
      if (!modelId || seen.has(modelId) || !MODEL_ID_PATTERN.test(modelId)) continue;
      if (synthesized.length >= 256) break;
      const effortMatch = resolveModelReasoningEffort({
        modelId,
        efforts: fileConfig?.modelReasoningEfforts
      });
      const bareEffortMatch = effortMatch.source === 'configured'
        ? effortMatch
        : resolveModelReasoningEffort({
            modelId: rawModelId,
            efforts: fileConfig?.modelReasoningEfforts
          });
      const reasoningEffort = bareEffortMatch.source === 'configured'
        ? bareEffortMatch.effort
        : (rawModelId === entry.model ? entry.reasoningEffort : undefined);
      const record = {
        modelId,
        provider: entry.provider,
        protocol,
        model: rawModelId,
        ...(entry.baseURL ? { baseURL: entry.baseURL } : {}),
        ...(entry.endpoint ? { endpoint: entry.endpoint } : {}),
        ...(entry.apiKeyEnv ? { apiKeyEnv: entry.apiKeyEnv } : {}),
        ...(entry.headers ? { headers: clone(entry.headers) } : {}),
        ...(entry.sessionHeader ? { sessionHeader: entry.sessionHeader } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        state: 'ACTIVE'
      };
      seen.add(modelId);
      synthesized.push(record);
    }
  }
  return synthesized;
};

const selectConfiguredProvider = ({ fileConfig, overrides }) => {
  const providers = fileConfig.providers;
  const enabledProviders = providers.filter((entry) => entry && entry.enabled !== false);
  const overrideRef = parseQualifiedModelRef(overrides.model);
  const explicitProviderId = typeof overrides.providerId === 'string' && overrides.providerId.trim()
    ? overrides.providerId.trim()
    : undefined;
  if (explicitProviderId) {
    const found = providers.find((entry) => entry.id === explicitProviderId);
    if (!found) throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER_ID:${explicitProviderId}`);
    if (found.enabled === false) throw new Error(`MODEL_CONFIG_PROVIDER_DISABLED:${explicitProviderId}`);
    return { selected: found, overrideModel: overrideRef.providerId ? overrideRef.modelId : overrides.model };
  }
  if (overrideRef.providerId) {
    const found = providers.find((entry) => entry.id === overrideRef.providerId);
    if (!found) throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER_ID:${overrideRef.providerId}`);
    if (found.enabled === false) throw new Error(`MODEL_CONFIG_PROVIDER_DISABLED:${overrideRef.providerId}`);
    return { selected: found, overrideModel: overrideRef.modelId };
  }
  const activeEntry = (fileConfig.activeProviderId
    ? enabledProviders.find((entry) => entry.id === fileConfig.activeProviderId)
    : undefined) ?? enabledProviders[0];
  if (overrideRef.modelId && overrides.provider === undefined && activeEntry) {
    const activeCatalog = catalogModelsForProviderEntry(fileConfig, activeEntry);
    const inActive = activeEntry.model === overrideRef.modelId
      || activeCatalog.some((item) => item.id === overrideRef.modelId);
    if (!inActive) {
      const matched = enabledProviders.find((entry) => entry.id !== activeEntry.id && (
        entry.model === overrideRef.modelId
        || catalogModelsForProviderEntry(fileConfig, entry).some((item) => item.id === overrideRef.modelId)
      ));
      if (matched) return { selected: matched, overrideModel: overrideRef.modelId };
    }
  }
  return { selected: activeEntry, overrideModel: overrides.model };
};

export const resolveModelConfig = ({ fileConfig = {}, overrides = {}, env = process.env } = {}) => {
  const envValue = (name) => {
    const value = env?.[name];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const pick = (...values) => values.find((value) => value !== undefined);
  const hasProviders = Array.isArray(fileConfig?.providers) && fileConfig.providers.length > 0;
  let effectiveFileConfig = fileConfig;
  let effectiveOverrides = overrides;
  let selectedProviderId;
  let synthesizedModels;
  if (hasProviders) {
    const { selected, overrideModel } = selectConfiguredProvider({ fileConfig, overrides });
    if (selected) {
      selectedProviderId = selected.id;
      const fileRef = parseQualifiedModelRef(fileConfig.model);
      const topVision = typeof fileConfig.visionModel === 'string' && fileConfig.visionModel.trim()
        ? fileConfig.visionModel.trim()
        : undefined;
      let recoveredLegacyVision;
      if (!topVision) {
        const legacyProvider = fileConfig.providers.find(
          (entry) => entry && entry.enabled !== false && typeof entry.visionModel === 'string' && entry.visionModel.trim()
        );
        if (legacyProvider) {
          const rawLegacy = legacyProvider.visionModel.trim();
          recoveredLegacyVision = rawLegacy.includes('::')
            ? rawLegacy
            : formatQualifiedModelId(legacyProvider.id, rawLegacy);
        }
      }
      const resolvedFileVisionModel = topVision ?? recoveredLegacyVision;
      effectiveFileConfig = {
        ...fileConfig,
        provider: selected.provider,
        protocol: selected.protocol ?? defaultProtocolFor(selected.provider),
        model: selected.model || (fileRef.modelId || undefined),
        visionModel: resolvedFileVisionModel,
        baseURL: selected.baseURL,
        endpoint: selected.endpoint,
        apiKeyEnv: selected.apiKeyEnv ?? defaultApiKeyEnvForProvider(selected),
        headers: selected.headers,
        sessionHeader: selected.sessionHeader,
        reasoningEffort: selected.reasoningEffort ?? fileConfig.reasoningEffort
      };
      if (overrideModel !== overrides.model || overrides.providerId !== undefined) {
        const copy = { ...overrides };
        delete copy.providerId;
        if (overrideModel !== undefined) copy.model = overrideModel;
        effectiveOverrides = copy;
      }
      synthesizedModels = synthesizeModelsFromProviders(fileConfig);
    }
  }
  const provider = pick(effectiveOverrides.provider, effectiveFileConfig.provider, envValue('DDA_MODEL_PROVIDER'), DEFAULT_MODEL_CONFIG.provider);
  const isDeepSeek = provider === 'deepseek';
  const isAnthropic = provider === 'anthropic';
  // A provider switch is an explicit route change.  Do not silently carry
  // provider-specific model/endpoint/credential settings from a config file
  // belonging to the previous provider (for example `--provider deepseek`
  // while the user config points at OpenAI).  Explicit CLI fields still win;
  // otherwise resolve from the selected provider's environment/defaults.
  const providerFamily = (value) => value === 'deepseek' ? 'deepseek' : (value === 'anthropic' ? 'anthropic' : 'openai-compatible');
  const providerChangedByOverride = effectiveOverrides.provider !== undefined
    && effectiveFileConfig.provider !== undefined
    && providerFamily(effectiveOverrides.provider) !== providerFamily(effectiveFileConfig.provider);
  const providerIdentityChangedByOverride = effectiveOverrides.provider !== undefined
    && effectiveFileConfig.provider !== undefined
    && effectiveOverrides.provider !== effectiveFileConfig.provider;
  const fileProviderValue = (value) => providerChangedByOverride ? undefined : value;
  const fileProtocolValue = (value) => providerIdentityChangedByOverride ? undefined : value;
  const requestedProtocol = pick(effectiveOverrides.protocol, fileProtocolValue(effectiveFileConfig.protocol), envValue('DDA_MODEL_PROTOCOL'));
  if (requestedProtocol !== undefined && !MODEL_PROTOCOLS.includes(requestedProtocol)) {
    throw new Error(`MODEL_CONFIG_UNKNOWN_PROTOCOL:${requestedProtocol}`);
  }
  const protocol = isDeepSeek
    ? undefined
    : isAnthropic
      ? 'anthropic-messages'
      : pick(
          effectiveOverrides.protocol,
          fileProtocolValue(effectiveFileConfig.protocol),
          envValue('DDA_MODEL_PROTOCOL'),
          defaultProtocolFor(provider)
        );
  const model = pick(
    effectiveOverrides.model,
    fileProviderValue(effectiveFileConfig.model),
    envValue('DDA_MODEL'),
    envValue(isDeepSeek ? 'DEEPSEEK_MODEL' : (isAnthropic ? 'ANTHROPIC_MODEL' : 'OPENAI_MODEL')),
    isDeepSeek ? 'deepseek-chat' : (isAnthropic ? 'claude-sonnet-4-20250514' : DEFAULT_MODEL_CONFIG.model)
  );
  const baseURL = pick(
    effectiveOverrides.baseURL,
    fileProviderValue(effectiveFileConfig.baseURL),
    envValue('DDA_MODEL_BASE_URL'),
    envValue(isDeepSeek ? 'DEEPSEEK_BASE_URL' : (isAnthropic ? 'ANTHROPIC_BASE_URL' : 'OPENAI_BASE_URL')),
    isDeepSeek ? undefined : (isAnthropic ? 'https://api.anthropic.com/v1' : DEFAULT_MODEL_CONFIG.baseURL)
  );
  // An endpoint is protocol-specific (`/responses` vs `/chat/completions`).
  // Do not carry a file endpoint across an explicit protocol/provider route
  // change unless the caller supplied a new endpoint on the command line.
  const fileEndpoint = fileProviderValue(effectiveFileConfig.endpoint);
  const endpointProtocolCompatible = fileEndpoint !== undefined
    && (effectiveFileConfig.protocol === undefined || effectiveFileConfig.protocol === protocol);
  const endpoint = pick(
    effectiveOverrides.endpoint,
    endpointProtocolCompatible ? fileEndpoint : undefined,
    envValue('DDA_MODEL_ENDPOINT')
  );
  const apiKeyEnv = pick(
    effectiveOverrides.apiKeyEnv,
    fileProviderValue(effectiveFileConfig.apiKeyEnv),
    envValue('DDA_MODEL_API_KEY_ENV'),
    isDeepSeek ? 'DEEPSEEK_API_KEY' : (isAnthropic ? 'ANTHROPIC_API_KEY' : DEFAULT_MODEL_CONFIG.apiKeyEnv)
  );
  // Extra request headers are provider-specific.  Drop file-supplied headers
  // when an explicit provider switch would otherwise leak them to another
  // gateway, and only apply the default session header on the exact default
  // route so a custom base URL never receives vendor-specific headers.
  const usesDefaultRoute = provider === DEFAULT_MODEL_CONFIG.provider
    && baseURL === DEFAULT_MODEL_CONFIG.baseURL
    && endpoint === undefined;
  // Endpoint-specific headers follow the same rule as the endpoint itself:
  // an explicit provider switch must not send a previous gateway's routing
  // headers (for example `x-opencode-session`) to the new provider.
  const fileHeaderValue = (value) => providerIdentityChangedByOverride ? undefined : value;
  const headers = pick(
    effectiveOverrides.headers,
    fileHeaderValue(effectiveFileConfig.headers)
  );
  const sessionHeader = pick(
    effectiveOverrides.sessionHeader,
    fileHeaderValue(effectiveFileConfig.sessionHeader),
    envValue('DDA_MODEL_SESSION_HEADER'),
    usesDefaultRoute ? DEFAULT_MODEL_CONFIG.sessionHeader : undefined
  );
  const normalizedModel = normalizeLegacyModelAlias({ provider, model, baseURL, endpoint });
  const rawFileVision = effectiveFileConfig.visionModel;
  const fileVisionRef = parseQualifiedModelRef(rawFileVision);
  const fileVisionInCatalog = Boolean(
    rawFileVision
    && Array.isArray(fileConfig?.models)
    && fileConfig.models.some((m) => m && (m.modelId === rawFileVision || m.id === rawFileVision || m.model === rawFileVision))
  );
  const keepFileVisionAcrossProviderOverride = hasProviders || Boolean(fileVisionRef.providerId) || fileVisionInCatalog;
  const visionModel = pick(
    effectiveOverrides.visionModel,
    keepFileVisionAcrossProviderOverride ? rawFileVision : fileProviderValue(rawFileVision),
    envValue('DDA_VISION_MODEL')
  );
  const normalizedVisionModel = (() => {
    if (!visionModel) return undefined;
    const ref = parseQualifiedModelRef(visionModel);
    if (ref.providerId) {
      const targetProvider = hasProviders
        ? fileConfig.providers.find((entry) => entry && entry.id === ref.providerId)
        : undefined;
      if (targetProvider) {
        const normalizedTarget = normalizeLegacyModelAlias({
          provider: targetProvider.provider,
          model: ref.modelId,
          baseURL: targetProvider.baseURL,
          endpoint: targetProvider.endpoint
        });
        return formatQualifiedModelId(ref.providerId, normalizedTarget);
      }
      return visionModel;
    }
    return normalizeLegacyModelAlias({ provider, model: visionModel, baseURL, endpoint });
  })();
  const perModelEffortMatch = resolveModelReasoningEffort({
    modelId: selectedProviderId ? formatQualifiedModelId(selectedProviderId, normalizedModel) : normalizedModel,
    efforts: effectiveFileConfig.modelReasoningEfforts
  });
  const perModelReasoningEffort = perModelEffortMatch.source === 'configured'
    ? perModelEffortMatch.effort
    : undefined;
  const fileDefaultEffort = (!effectiveFileConfig.model || normalizeContextModelId(normalizedModel) === normalizeContextModelId(effectiveFileConfig.model) || !effectiveFileConfig.modelReasoningEfforts)
    ? effectiveFileConfig.reasoningEffort
    : undefined;
  const reasoningEffort = pick(
    effectiveOverrides.reasoningEffort,
    perModelReasoningEffort,
    fileDefaultEffort,
    envValue('DDA_REASONING_EFFORT'),
    envValue('DDA_MODEL_REASONING_EFFORT')
  );
  const resolvedModels = synthesizedModels !== undefined
    ? synthesizedModels
    : (Array.isArray(fileConfig.models) ? clone(fileConfig.models) : undefined);
  const candidate = {
    schemaVersion: '1.0',
    provider,
    ...(protocol ? { protocol } : {}),
    model: normalizedModel,
    ...(normalizedVisionModel ? { visionModel: normalizedVisionModel } : {}),
    ...(baseURL ? { baseURL } : {}),
    ...(endpoint ? { endpoint } : {}),
    apiKeyEnv,
    ...(headers ? { headers: clone(headers) } : {}),
    ...(sessionHeader ? { sessionHeader } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(fileConfig.customInstructions === undefined ? {} : { customInstructions: fileConfig.customInstructions }),
    ...(Array.isArray(resolvedModels) ? { models: resolvedModels } : {}),
    ...(fileConfig.roleBindings ? { roleBindings: clone(fileConfig.roleBindings) } : {}),
    ...(fileConfig.verifier ? { verifier: clone(fileConfig.verifier) } : {}),
    ...(fileConfig.decision ? { decision: clone(fileConfig.decision) } : {}),
    ...((effectiveOverrides.imageGeneration ?? fileConfig.imageGeneration) ? { imageGeneration: clone(effectiveOverrides.imageGeneration ?? fileConfig.imageGeneration) } : {}),
    ...(Array.isArray(fileConfig.providerModelCatalogs) ? { providerModelCatalogs: clone(fileConfig.providerModelCatalogs) } : {}),
    ...(fileConfig.modelContextLimits ? { modelContextLimits: clone(fileConfig.modelContextLimits) } : {}),
    ...(fileConfig.modelReasoningEfforts ? { modelReasoningEfforts: clone(fileConfig.modelReasoningEfforts) } : {}),
    ...(hasProviders ? { providers: clone(fileConfig.providers) } : {}),
    ...(hasProviders && (selectedProviderId ?? fileConfig.activeProviderId) ? { activeProviderId: selectedProviderId ?? fileConfig.activeProviderId } : {})
  };
  const resolved = validateModelConfig(candidate);
  if (isDeepSeek) resolved.protocol = 'deepseek-harness';
  return clone(resolved);
};

const parseBoolean = (value) => {
  if (value === undefined) return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return undefined;
};

/**
 * Jev is an explicit opt-in per deployment and defaults to disabled. The
 * decision plane counts as configured when the model config file has a
 * `decision` block or the environment sets any DDA_JEV_* variable, and only
 * runs when `enabled` is explicitly set to true (`DDA_JEV_ENABLED=1` or
 * `decision.enabled: true`) and the named credential variable is set;
 * otherwise the engine records a rule fallback and stays conservative.
 */
export const isDecisionPlaneConfigured = ({ fileConfig = {}, env = process.env } = {}) => {
  const decision = fileConfig?.decision;
  if (decision && typeof decision === 'object' && !Array.isArray(decision)) return true;
  return Object.entries(env ?? {}).some(([name, value]) => name.startsWith('DDA_JEV_')
    && typeof value === 'string' && value.trim() !== '');
};

/** Resolve the optional Jev decision plane without changing the model route. */
export const resolveDecisionConfig = ({ fileConfig = {}, env = process.env } = {}) => {
  const configured = fileConfig?.decision ?? {};
  const envValue = (name) => {
    const value = env?.[name];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  // `enabled` defaults to false so the Jev decision plane stays disabled
  // unless explicitly opted in via `DDA_JEV_ENABLED=1` / `decision.enabled: true`.
  // Without explicit enablement and a credential, the engine fails closed to
  // its bounded conservative fallbacks; it never revives the removed LLM verifier path.
  const enabled = parseBoolean(envValue('DDA_JEV_ENABLED')) ?? configured.enabled ?? false;
  const enforce = parseBoolean(envValue('DDA_JEV_ENFORCE')) ?? configured.enforce ?? enabled;
  const endpoint = configured.endpoint ?? envValue('DDA_JEV_ENDPOINT') ?? 'https://api.typesafe.ai/v1/systemone';
  const apiKeyEnv = configured.apiKeyEnv ?? envValue('DDA_JEV_API_KEY_ENV') ?? 'JEV_API_KEY';
  const model = configured.model ?? envValue('DDA_JEV_MODEL') ?? 'jev-latest';
  const timeoutMs = configured.timeoutMs ?? Number(envValue('DDA_JEV_TIMEOUT_MS') ?? 1200);
  const verificationTimeoutMs = configured.verificationTimeoutMs ?? Number(envValue('DDA_JEV_VERIFICATION_TIMEOUT_MS') ?? 15000);
  const maxStateChars = configured.maxStateChars ?? Number(envValue('DDA_JEV_MAX_STATE_CHARS') ?? 16000);
  const featureFlag = (envName, configName) => parseBoolean(envValue(envName)) ?? configured[configName];
  // Role set, execution profile, control judgments, and the single-agent plan
  // are on unless the operator turns them off. They still no-op until the
  // decision plane itself is configured and has a credential.
  const defaultOnFlag = (envName, configName) => parseBoolean(envValue(envName)) ?? configured[configName] ?? true;
  return validateDecisionConfig({
    enabled, enforce, endpoint, apiKeyEnv, model, timeoutMs, verificationTimeoutMs, maxStateChars,
    ...(configured.fallback === undefined ? {} : { fallback: configured.fallback }),
    ...(configured.classificationEnabled === undefined ? {} : { classificationEnabled: configured.classificationEnabled }),
    routeSelectionEnabled: featureFlag('DDA_JEV_ROUTE_ENABLED', 'routeSelectionEnabled'),
    topologyEnabled: featureFlag('DDA_JEV_TOPOLOGY_ENABLED', 'topologyEnabled'),
    planReviewEnabled: featureFlag('DDA_JEV_PLAN_REVIEW_ENABLED', 'planReviewEnabled'),
    diagnosisEnabled: featureFlag('DDA_JEV_DIAGNOSIS_ENABLED', 'diagnosisEnabled'),
    recoveryDirectionEnabled: featureFlag('DDA_JEV_RECOVERY_DIRECTION_ENABLED', 'recoveryDirectionEnabled'),
    contextPackEnabled: featureFlag('DDA_JEV_CONTEXT_PACK_ENABLED', 'contextPackEnabled'),
    // Speed MVP (default OFF). See docs/JEV_SPEED_MVP.md.
    readonlyFastPathEnabled: featureFlag('DDA_JEV_READONLY_FAST_PATH', 'readonlyFastPathEnabled'),
    planTierEnabled: featureFlag('DDA_JEV_PLAN_TIER_ENABLED', 'planTierEnabled'),
    roleSetEnabled: defaultOnFlag('DDA_JEV_ROLE_SET_ENABLED', 'roleSetEnabled'),
    executionProfileEnabled: defaultOnFlag('DDA_JEV_EXECUTION_PROFILE_ENABLED', 'executionProfileEnabled'),
    controlJudgmentsEnabled: defaultOnFlag('DDA_JEV_CONTROL_JUDGMENTS_ENABLED', 'controlJudgmentsEnabled'),
    singleAgentPlanEnabled: defaultOnFlag('DDA_JEV_SINGLE_AGENT_PLAN_ENABLED', 'singleAgentPlanEnabled')
  });
};
