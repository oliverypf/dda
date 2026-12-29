import {
  MODEL_PROVIDER_PRESETS,
  formatQualifiedModelId,
  parseQualifiedModelId,
  type ModelProviderPreset
} from './model-context-limits';
import type { ModelConfig, ModelProviderEntry } from './models';
import type { CatalogModelEntry, ProviderCatalogSummary } from './provider-catalog-session';
import { supportsVisionModelId } from './vision-model';

const PROVIDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LEGAL_API_KEY_RE = /^[\x21-\x7E]+$/u;
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*\s*=\s*\S/u;

export interface CustomProtocolChoice {
  id: ModelConfig['protocol'];
  label: string;
  provider: ModelConfig['provider'];
  protocol: ModelConfig['protocol'];
  baseUrlPlaceholder: string;
}

export const CUSTOM_PROTOCOL_CHOICES: readonly CustomProtocolChoice[] = [
  {
    id: 'chat-completions',
    label: 'OpenAI Chat Completions（通用兼容 / 中转站 / 本地服务）',
    provider: 'compatible',
    protocol: 'chat-completions',
    baseUrlPlaceholder: 'https://gateway.example/v1'
  },
  {
    id: 'responses',
    label: 'OpenAI Responses API',
    provider: 'openai-responses',
    protocol: 'responses',
    baseUrlPlaceholder: 'https://api.openai.com/v1'
  },
  {
    id: 'anthropic-messages',
    label: 'Anthropic Messages API',
    provider: 'anthropic',
    protocol: 'anthropic-messages',
    baseUrlPlaceholder: 'https://api.anthropic.com/v1'
  },
  {
    id: 'deepseek-harness',
    label: 'DeepSeek Harness',
    provider: 'deepseek',
    protocol: 'deepseek-harness',
    baseUrlPlaceholder: 'https://api.deepseek.com'
  }
];

export const deriveCustomProviderId = (
  nameOrUrl: string,
  existing: readonly ModelProviderEntry[]
): string => {
  const trimmed = nameOrUrl.trim();
  let rawSlug = trimmed;
  if (/^https?:\/\//iu.test(trimmed)) {
    try {
      const host = new URL(trimmed).hostname.toLowerCase();
      const withoutPrefix = host.replace(/^(?:api|open|www)\./u, '');
      const labels = withoutPrefix.split('.').filter(Boolean);
      rawSlug = labels.length >= 2 ? labels.slice(0, -1).join('-') : (labels[0] ?? '');
    } catch {
      rawSlug = trimmed;
    }
  }
  const slug = rawSlug
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
  return nextUniqueProviderId(slug || 'custom', existing);
};

export const deriveApiKeyEnvFromId = (providerId: string): string => {
  const normalized = providerId
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '');
  const base = normalized || 'CUSTOM';
  const safeBase = /^[0-9]/u.test(base) ? `_${base}` : base;
  return `${safeBase.slice(0, 112)}_API_KEY`;
};

const isQuotedSecret = (value: string): boolean => {
  if (value.length < 2) return false;
  const first = value[0];
  return (first === '"' || first === "'" || first === '`') && value.endsWith(first);
};

export const validateApiKeyDraft = (raw: string): string | undefined => {
  if (raw.length === 0) return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return '请输入 API 密钥，或留空以继续使用已保存密钥 / 环境变量。';
  if (ENV_ASSIGNMENT_RE.test(trimmed)) return '请直接粘贴 API 密钥本身，不要包含环境变量赋值（如 API_KEY=...）。';
  if (isQuotedSecret(trimmed)) return '请去掉 API 密钥首尾的引号。';
  if (!LEGAL_API_KEY_RE.test(trimmed)) return 'API 密钥包含空格或非法字符，请检查后重试。';
  return undefined;
};

export const validateHttpBaseUrl = (raw: string): string | undefined => {
  const trimmed = raw.trim();
  if (!trimmed) return '请输入有效的 http:// 或 https:// API 地址。';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return undefined;
  } catch {
    /* fall through */
  }
  return '请输入有效的 http:// 或 https:// API 地址。';
};

export const pickDefaultAddCatalogPreset = (
  presets: readonly ModelProviderPreset[],
  existing: readonly ModelProviderEntry[]
): ModelProviderPreset => {
  const taken = new Set(existing.map((entry) => entry.id.trim().toLowerCase()));
  return presets.find((preset) => !taken.has(preset.id.toLowerCase())) ?? presets[0];
};

export const isBuiltinPresetProvider = (
  entry: Pick<ModelProviderEntry, 'id'>,
  presets: readonly ModelProviderPreset[] = MODEL_PROVIDER_PRESETS
): boolean => {
  const normalized = entry.id.trim().toLowerCase();
  const baseId = normalized.replace(/-\d+$/u, '');
  return presets.some((preset) => {
    const pid = preset.id.toLowerCase();
    return pid === normalized || pid === baseId;
  });
};

export const isLocalKeylessEndpoint = (baseURL?: string): boolean => {
  const trimmed = (baseURL ?? '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
};

export const defaultProtocolForProvider = (provider: string): ModelConfig['protocol'] => {
  if (provider === 'deepseek') return 'deepseek-harness';
  if (provider === 'anthropic') return 'anthropic-messages';
  if (provider === 'openai-chat' || provider === 'compatible') return 'chat-completions';
  return 'responses';
};

export const deriveProviderEntryId = (config: Pick<ModelConfig, 'provider' | 'baseURL' | 'endpoint'>): string => {
  const url = (config.endpoint || config.baseURL || '').trim().toLowerCase();
  if (url.startsWith('https://opencode.ai/zen/go/v1')) return 'opencode-go';
  if (config.provider === 'anthropic') return 'anthropic';
  if (config.provider === 'deepseek') return 'deepseek';
  if (config.provider === 'openai' || config.provider === 'openai-responses') return 'openai';
  const cleaned = String(config.provider || 'default').trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, '-');
  return PROVIDER_ID_RE.test(cleaned) ? cleaned : 'default';
};

export const resolveGlobalVisionModel = (
  config: Pick<ModelConfig, 'visionModel' | 'providers'>
): string | undefined => {
  const direct = config.visionModel?.trim();
  if (direct) return direct;
  const providers = Array.isArray(config.providers) ? config.providers : [];
  const legacyEntry = providers.find((entry) => entry.enabled !== false && entry.visionModel?.trim())
    ?? providers.find((entry) => entry.visionModel?.trim());
  const rawLegacy = legacyEntry?.visionModel?.trim();
  if (!legacyEntry || !rawLegacy) return undefined;
  return rawLegacy.includes('::') ? rawLegacy : formatQualifiedModelId(legacyEntry.id, rawLegacy);
};

export const formatVisionModelDisplay = (
  visionModel: string | undefined,
  providers?: readonly Pick<ModelProviderEntry, 'id' | 'name'>[]
): string => {
  const raw = visionModel?.trim() ?? '';
  if (!raw) return '';
  const ref = parseQualifiedModelId(raw);
  if (!ref.providerId) return ref.modelId;
  const providerName = providers?.find((entry) => entry.id === ref.providerId)?.name?.trim() || ref.providerId;
  return `${providerName} · ${ref.modelId}`;
};

export const seedProvidersFromConfig = (config: ModelConfig): {
  providers: ModelProviderEntry[];
  activeProviderId: string;
} => {
  if (Array.isArray(config.providers) && config.providers.length > 0) {
    const providers = config.providers.map((entry) => {
      const { visionModel: _legacyVision, ...rest } = entry;
      return {
        ...rest,
        enabled: entry.enabled !== false,
        protocol: entry.protocol ?? defaultProtocolForProvider(entry.provider)
      };
    });
    const active = (config.activeProviderId && providers.some((p) => p.id === config.activeProviderId))
      ? config.activeProviderId
      : (providers.find((p) => p.enabled !== false)?.id ?? providers[0].id);
    return { providers, activeProviderId: active };
  }
  const id = deriveProviderEntryId(config);
  const preset = MODEL_PROVIDER_PRESETS.find((item) => item.id === id);
  const entry: ModelProviderEntry = {
    id,
    name: preset?.name ?? id,
    enabled: true,
    provider: config.provider,
    protocol: config.protocol ?? defaultProtocolForProvider(config.provider),
    model: config.model,
    ...(config.baseURL ? { baseURL: config.baseURL } : {}),
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    apiKeyEnv: config.apiKeyEnv,
    ...(config.sessionHeader ? { sessionHeader: config.sessionHeader } : {}),
    ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {})
  };
  return { providers: [entry], activeProviderId: id };
};

export const nextUniqueProviderId = (baseId: string, existing: readonly ModelProviderEntry[]): string => {
  const normalized = baseId.trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'custom';
  const taken = new Set(existing.map((entry) => entry.id.toLowerCase()));
  if (!taken.has(normalized)) return normalized.slice(0, 64);
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${normalized.slice(0, 60)}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `provider-${existing.length + 1}`;
};

export const createProviderEntryFromPreset = (
  preset: ModelProviderPreset | undefined,
  existing: readonly ModelProviderEntry[]
): ModelProviderEntry => {
  const id = nextUniqueProviderId(preset?.id ?? 'custom', existing);
  return {
    id,
    name: preset?.name ?? '自定义供应商',
    enabled: true,
    provider: (preset?.provider ?? 'compatible') as ModelConfig['provider'],
    protocol: (preset?.protocol ?? 'chat-completions') as ModelConfig['protocol'],
    model: preset?.defaultModel ?? '',
    baseURL: preset?.baseURL ?? '',
    apiKeyEnv: preset?.apiKeyEnv ?? 'CUSTOM_API_KEY',
    ...(preset?.sessionHeader ? { sessionHeader: preset.sessionHeader } : {})
  };
};

export const applyPresetToProviderEntry = (
  current: ModelProviderEntry,
  preset: ModelProviderPreset
): ModelProviderEntry => ({
  ...current,
  name: preset.name,
  provider: preset.provider as ModelConfig['provider'],
  protocol: preset.protocol as ModelConfig['protocol'],
  baseURL: preset.baseURL,
  endpoint: undefined,
  model: preset.defaultModel,
  apiKeyEnv: preset.apiKeyEnv,
  sessionHeader: preset.sessionHeader
});

export const syncConfigTopLevelFromActiveProvider = (
  base: ModelConfig,
  providers: readonly ModelProviderEntry[],
  activeProviderId: string
): ModelConfig => {
  const active = providers.find((entry) => entry.id === activeProviderId && entry.enabled !== false)
    ?? providers.find((entry) => entry.enabled !== false)
    ?? providers[0];
  if (!active) return base;
  const globalVision = base.visionModel?.trim() || undefined;
  return {
    ...base,
    provider: active.provider,
    protocol: active.protocol ?? defaultProtocolForProvider(active.provider),
    model: active.model,
    ...(globalVision ? { visionModel: globalVision } : { visionModel: undefined }),
    baseURL: active.baseURL,
    endpoint: active.endpoint,
    apiKeyEnv: active.apiKeyEnv || base.apiKeyEnv || 'OPENAI_API_KEY',
    sessionHeader: active.sessionHeader,
    activeProviderId: active.id,
    providers: providers.map((entry) => {
      const { visionModel: _legacyVision, ...rest } = entry;
      return {
        ...rest,
        enabled: entry.enabled !== false,
        protocol: entry.protocol ?? defaultProtocolForProvider(entry.provider)
      };
    })
  };
};

export interface VisionModelOptionGroup {
  providerId: string;
  providerName: string;
  isDefault: boolean;
  options: Array<{
    value: string;
    rawModelId: string;
    label: string;
    isVision: boolean;
  }>;
}

export const buildVisionModelGroups = (input: {
  providers?: readonly ModelProviderEntry[];
  allProviders?: readonly ProviderCatalogSummary[];
  selectedProviderId?: string;
  selectedProviderModels?: readonly CatalogModelEntry[];
  activeProviderId?: string;
}): VisionModelOptionGroup[] => {
  const activeId = input.activeProviderId?.trim() ?? '';
  const selectedId = input.selectedProviderId?.trim() ?? '';
  const providerList = Array.isArray(input.providers) ? input.providers : [];
  const allById = new Map(
    (Array.isArray(input.allProviders) ? input.allProviders : []).map((item) => [item.providerId, item])
  );
  const groups: VisionModelOptionGroup[] = [];
  for (const entry of providerList) {
    if (!entry || entry.enabled === false) continue;
    const protocol = entry.protocol ?? defaultProtocolForProvider(entry.provider);
    if (entry.provider === 'deepseek' || protocol === 'deepseek-harness') continue;
    const seen = new Set<string>();
    const options: VisionModelOptionGroup['options'] = [];
    const addOption = (rawId: string, displayName?: string) => {
      const clean = rawId.trim();
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      const qualified = formatQualifiedModelId(entry.id, clean);
      options.push({
        value: qualified,
        rawModelId: clean,
        label: displayName?.trim() || clean,
        isVision: supportsVisionModelId(clean, entry.provider, protocol)
      });
    };
    if (entry.model) addOption(entry.model);
    if (entry.id === selectedId && Array.isArray(input.selectedProviderModels)) {
      for (const m of input.selectedProviderModels) addOption(m.id, m.displayName);
    }
    const summary = allById.get(entry.id);
    if (summary) {
      if (summary.defaultModel) addOption(summary.defaultModel);
      for (const m of summary.models) addOption(m.id, m.displayName);
    }
    if (options.length > 0) {
      groups.push({
        providerId: entry.id,
        providerName: entry.name?.trim() || entry.id,
        isDefault: Boolean(activeId && entry.id === activeId),
        options
      });
    }
  }
  return groups;
};

export interface ComposerModelGroup {
  providerId: string;
  providerName: string;
  isDefault: boolean;
  options: Array<{ value: string; rawModelId: string; label: string }>;
}

export const buildComposerModelGroups = (input: {
  allProviders?: readonly ProviderCatalogSummary[];
  configProviders?: readonly ModelProviderEntry[];
  activeProviderId?: string;
}): ComposerModelGroup[] => {
  const activeId = input.activeProviderId?.trim() ?? '';
  if (Array.isArray(input.allProviders) && input.allProviders.length > 0) {
    return input.allProviders
      .filter((entry) => entry.enabled !== false)
      .map((entry) => {
        const isDefault = activeId ? entry.providerId === activeId : false;
        const seen = new Set<string>();
        const options: Array<{ value: string; rawModelId: string; label: string }> = [];
        const addOption = (rawId: string, displayName?: string) => {
          const clean = rawId.trim();
          if (!clean || seen.has(clean)) return;
          seen.add(clean);
          options.push({
            value: isDefault ? clean : formatQualifiedModelId(entry.providerId, clean),
            rawModelId: clean,
            label: displayName?.trim() || clean
          });
        };
        if (entry.defaultModel) addOption(entry.defaultModel);
        for (const m of entry.models) addOption(m.id, m.displayName);
        return {
          providerId: entry.providerId,
          providerName: entry.name || entry.providerId,
          isDefault,
          options
        };
      })
      .filter((group) => group.options.length > 0);
  }
  if (Array.isArray(input.configProviders) && input.configProviders.length > 0) {
    return input.configProviders
      .filter((entry) => entry.enabled !== false && entry.model?.trim())
      .map((entry) => {
        const isDefault = activeId ? entry.id === activeId : false;
        const clean = entry.model.trim();
        return {
          providerId: entry.id,
          providerName: entry.name?.trim() || entry.id,
          isDefault,
          options: [{
            value: isDefault ? clean : formatQualifiedModelId(entry.id, clean),
            rawModelId: clean,
            label: clean
          }]
        };
      });
  }
  return [];
};

export const composerModelButtonLabel = (
  currentModelId: string,
  groups: readonly ComposerModelGroup[]
): string => {
  const ref = parseQualifiedModelId(currentModelId);
  if (!ref.providerId) return currentModelId || '选择模型';
  const group = groups.find((g) => g.providerId === ref.providerId);
  if (!group || group.isDefault) return ref.modelId;
  return `${group.providerName} · ${ref.modelId}`;
};
