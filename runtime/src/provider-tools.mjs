// Host `dda provider` command handler for managing multiple model providers
// in `model-config.json` while keeping top-level route fields synced to the
// active provider for full backward compatibility.

import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { arg, argValue, currentArgs, hasFlag } from './host/cli-args-and-commands.mjs';
import {
  DEFAULT_MODEL_CONFIG,
  defaultModelConfigPath,
  PROVIDER_ID_PATTERN,
  PROVIDER_PRESETS,
  validateModelConfig
} from './model-config.mjs';
import {
  readModelConfigDocument,
  resolveCatalogTarget,
  writeCatalogDocument
} from './provider-model-catalog.mjs';

const TOP_LEVEL_ROUTE_KEYS = [
  'provider',
  'protocol',
  'model',
  'visionModel',
  'baseURL',
  'endpoint',
  'apiKeyEnv',
  'headers',
  'sessionHeader',
  'reasoningEffort'
];

const parseJsonArg = (raw, fieldName) => {
  if (raw === undefined || raw === null || raw === '') return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`PROVIDER_CONFIG_INVALID:${fieldName} must be valid JSON`);
  }
};

const parseBooleanFlag = (raw) => {
  if (raw === undefined) return undefined;
  const text = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(text)) return true;
  if (['false', '0', 'no', 'off'].includes(text)) return false;
  throw new Error(`PROVIDER_CONFIG_INVALID:invalid boolean "${raw}"`);
};

const resolveOperation = () => {
  const explicit = argValue('--operation');
  if (explicit) return explicit.trim().toLowerCase();
  const positional = currentArgs().find((token) => !token.startsWith('-'));
  return (positional ?? 'list').trim().toLowerCase();
};

const resolveConfigPath = () => arg('--config', '') || process.env.DDA_MODEL_CONFIG?.trim() || defaultModelConfigPath();

const deriveLegacyProviderId = (doc) => {
  try {
    const target = resolveCatalogTarget({
      provider: doc.provider ?? DEFAULT_MODEL_CONFIG.provider,
      baseURL: doc.baseURL,
      endpoint: doc.endpoint,
      apiKeyEnv: doc.apiKeyEnv
    });
    if (PROVIDER_ID_PATTERN.test(target.providerKey)) return target.providerKey;
  } catch {
    // Fallback below
  }
  const fallback = String(doc.provider ?? 'default').trim().toLowerCase().replace(/[^a-z0-9._-]+/gu, '-');
  return PROVIDER_ID_PATTERN.test(fallback) ? fallback : 'default';
};

const ensureProvidersSeeded = (doc) => {
  const next = doc && typeof doc === 'object' && !Array.isArray(doc)
    ? structuredClone(doc)
    : { schemaVersion: '1.0' };
  if (!next.schemaVersion) next.schemaVersion = '1.0';
  if (Array.isArray(next.providers) && next.providers.length > 0) {
    if (!next.activeProviderId || !next.providers.some((p) => p.id === next.activeProviderId)) {
      const firstEnabled = next.providers.find((p) => p.enabled !== false) ?? next.providers[0];
      next.activeProviderId = firstEnabled.id;
    }
    return next;
  }
  const hasTopLevelRoute = Boolean(next.provider || next.model || next.baseURL || next.endpoint);
  if (hasTopLevelRoute) {
    const seedId = deriveLegacyProviderId(next);
    const seed = {
      id: seedId,
      name: seedId === 'opencode-go' ? 'OpenCode Go' : seedId,
      enabled: true,
      provider: next.provider ?? DEFAULT_MODEL_CONFIG.provider,
      ...(next.protocol ? { protocol: next.protocol } : {}),
      model: next.model ?? DEFAULT_MODEL_CONFIG.model,
      ...(next.visionModel ? { visionModel: next.visionModel } : {}),
      ...(next.baseURL ? { baseURL: next.baseURL } : {}),
      ...(next.endpoint ? { endpoint: next.endpoint } : {}),
      ...(next.apiKeyEnv ? { apiKeyEnv: next.apiKeyEnv } : {}),
      ...(next.headers ? { headers: structuredClone(next.headers) } : {}),
      ...(next.sessionHeader ? { sessionHeader: next.sessionHeader } : {}),
      ...(next.reasoningEffort ? { reasoningEffort: next.reasoningEffort } : {})
    };
    next.providers = [seed];
    next.activeProviderId = seedId;
  } else {
    next.providers = [];
  }
  return next;
};

const syncTopLevelFromActive = (doc) => {
  const providers = Array.isArray(doc.providers) ? doc.providers : [];
  if (providers.length === 0) return doc;
  const active = providers.find((entry) => entry.id === doc.activeProviderId && entry.enabled !== false)
    ?? providers.find((entry) => entry.enabled !== false)
    ?? providers[0];
  if (!active) return doc;
  doc.activeProviderId = active.id;
  for (const key of TOP_LEVEL_ROUTE_KEYS) {
    delete doc[key];
  }
  doc.provider = active.provider;
  if (active.protocol) doc.protocol = active.protocol;
  doc.model = active.model;
  if (active.visionModel) doc.visionModel = active.visionModel;
  if (active.baseURL) doc.baseURL = active.baseURL;
  if (active.endpoint) doc.endpoint = active.endpoint;
  if (active.apiKeyEnv) doc.apiKeyEnv = active.apiKeyEnv;
  if (active.headers) doc.headers = structuredClone(active.headers);
  if (active.sessionHeader) doc.sessionHeader = active.sessionHeader;
  if (active.reasoningEffort) doc.reasoningEffort = active.reasoningEffort;
  return doc;
};

const findPreset = (presetId) => {
  if (!presetId) return undefined;
  const clean = presetId.trim().toLowerCase();
  return PROVIDER_PRESETS.find((item) => item.id.toLowerCase() === clean);
};

const buildDraftFromFlags = (base = {}, preset = undefined) => {
  const draft = structuredClone(base);
  if (preset) {
    if (draft.id === undefined) draft.id = preset.id;
    if (draft.name === undefined) draft.name = preset.name;
    if (draft.provider === undefined) draft.provider = preset.provider;
    if (draft.protocol === undefined) draft.protocol = preset.protocol;
    if (draft.baseURL === undefined) draft.baseURL = preset.baseURL;
    if (draft.model === undefined) draft.model = preset.defaultModel;
    if (draft.apiKeyEnv === undefined) draft.apiKeyEnv = preset.apiKeyEnv;
    if (draft.sessionHeader === undefined && preset.sessionHeader) draft.sessionHeader = preset.sessionHeader;
  }
  const jsonPayload = argValue('--config-json');
  if (jsonPayload) {
    const parsed = parseJsonArg(jsonPayload, '--config-json');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('PROVIDER_CONFIG_INVALID:--config-json must be an object');
    }
    Object.assign(draft, parsed);
  }
  const providerId = argValue('--provider-id');
  if (providerId !== undefined) draft.id = providerId.trim();
  const name = argValue('--name');
  if (name !== undefined) draft.name = name.trim();
  const provider = argValue('--provider');
  if (provider !== undefined) draft.provider = provider.trim();
  const protocol = argValue('--protocol');
  if (protocol !== undefined) draft.protocol = protocol.trim();
  const model = argValue('--model');
  if (model !== undefined) draft.model = model.trim();
  const visionModel = argValue('--vision-model');
  if (visionModel !== undefined) {
    if (visionModel.trim()) draft.visionModel = visionModel.trim();
    else delete draft.visionModel;
  }
  const baseURL = argValue('--base-url');
  if (baseURL !== undefined) {
    if (baseURL.trim()) draft.baseURL = baseURL.trim();
    else delete draft.baseURL;
  }
  const endpoint = argValue('--endpoint');
  if (endpoint !== undefined) {
    if (endpoint.trim()) draft.endpoint = endpoint.trim();
    else delete draft.endpoint;
  }
  const apiKeyEnv = argValue('--api-key-env');
  if (apiKeyEnv !== undefined) {
    if (apiKeyEnv.trim()) draft.apiKeyEnv = apiKeyEnv.trim();
    else delete draft.apiKeyEnv;
  }
  const sessionHeader = argValue('--session-header');
  if (sessionHeader !== undefined) {
    if (sessionHeader.trim()) draft.sessionHeader = sessionHeader.trim();
    else delete draft.sessionHeader;
  }
  const headersRaw = argValue('--headers');
  if (headersRaw !== undefined) {
    const parsedHeaders = parseJsonArg(headersRaw, '--headers');
    if (!parsedHeaders || typeof parsedHeaders !== 'object' || Array.isArray(parsedHeaders)) {
      throw new Error('PROVIDER_CONFIG_INVALID:--headers must be a JSON object');
    }
    draft.headers = parsedHeaders;
  }
  const reasoningEffort = argValue('--reasoning-effort');
  if (reasoningEffort !== undefined) {
    if (reasoningEffort.trim()) draft.reasoningEffort = reasoningEffort.trim();
    else delete draft.reasoningEffort;
  }
  const enabledRaw = argValue('--enabled');
  if (enabledRaw !== undefined) draft.enabled = parseBooleanFlag(enabledRaw);
  else if (hasFlag('--disabled')) draft.enabled = false;
  else if (draft.enabled === undefined) draft.enabled = true;
  return draft;
};

const saveValidatedConfig = async (configPath, doc) => {
  const validated = validateModelConfig(doc);
  await mkdir(dirname(configPath), { recursive: true });
  await writeCatalogDocument(configPath, validated);
  return validated;
};

export async function runProviderCommand() {
  const operation = resolveOperation();
  if (operation === 'presets' || operation === 'templates') {
    return { ok: true, presets: PROVIDER_PRESETS.map((item) => ({ ...item })) };
  }
  const configPath = resolveConfigPath();
  const loaded = await readModelConfigDocument(configPath);
  if (!loaded.ok) throw new Error(`MODEL_CONFIG_READ:${loaded.error}`);
  const doc = ensureProvidersSeeded(loaded.existed ? loaded.document : null);

  if (operation === 'list') {
    return {
      ok: true,
      configPath,
      activeProviderId: doc.activeProviderId ?? null,
      providers: doc.providers.map((entry) => ({
        ...entry,
        active: entry.id === doc.activeProviderId
      }))
    };
  }

  const targetId = argValue('--provider-id')?.trim();
  if (operation === 'get') {
    if (!targetId) throw new Error('ARGUMENT_INVALID:missing --provider-id');
    const found = doc.providers.find((entry) => entry.id === targetId);
    if (!found) throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER_ID:${targetId}`);
    return {
      ok: true,
      configPath,
      provider: { ...found, active: found.id === doc.activeProviderId }
    };
  }

  if (operation === 'add' || operation === 'create') {
    const presetName = argValue('--preset') ?? argValue('--template');
    const preset = findPreset(presetName);
    if (presetName && !preset) throw new Error(`PROVIDER_UNKNOWN_PRESET:${presetName}`);
    const draft = buildDraftFromFlags({}, preset);
    if (!draft.id) throw new Error('ARGUMENT_INVALID:missing --provider-id or --preset');
    if (doc.providers.some((entry) => entry.id === draft.id)) {
      throw new Error(`MODEL_CONFIG_DUPLICATE_PROVIDER_ID:${draft.id}`);
    }
    doc.providers.push(draft);
    if (hasFlag('--set-active') || hasFlag('--use') || doc.providers.length === 1) {
      if (draft.enabled === false) throw new Error(`MODEL_CONFIG_PROVIDER_DISABLED:${draft.id}`);
      doc.activeProviderId = draft.id;
    }
    syncTopLevelFromActive(doc);
    const saved = await saveValidatedConfig(configPath, doc);
    const added = saved.providers.find((entry) => entry.id === draft.id);
    return {
      ok: true,
      configPath,
      activeProviderId: saved.activeProviderId,
      provider: { ...added, active: added.id === saved.activeProviderId }
    };
  }

  if (operation === 'update') {
    if (!targetId) throw new Error('ARGUMENT_INVALID:missing --provider-id');
    const index = doc.providers.findIndex((entry) => entry.id === targetId);
    if (index < 0) throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER_ID:${targetId}`);
    const presetName = argValue('--preset') ?? argValue('--template');
    const preset = findPreset(presetName);
    if (presetName && !preset) throw new Error(`PROVIDER_UNKNOWN_PRESET:${presetName}`);
    const updatedDraft = buildDraftFromFlags(doc.providers[index], preset);
    updatedDraft.id = targetId;
    doc.providers[index] = updatedDraft;
    if (hasFlag('--set-active') || hasFlag('--use')) {
      if (updatedDraft.enabled === false) throw new Error(`MODEL_CONFIG_PROVIDER_DISABLED:${targetId}`);
      doc.activeProviderId = targetId;
    }
    syncTopLevelFromActive(doc);
    const saved = await saveValidatedConfig(configPath, doc);
    const entry = saved.providers.find((item) => item.id === targetId);
    return {
      ok: true,
      configPath,
      activeProviderId: saved.activeProviderId,
      provider: { ...entry, active: entry.id === saved.activeProviderId }
    };
  }

  if (operation === 'use' || operation === 'activate') {
    if (!targetId) throw new Error('ARGUMENT_INVALID:missing --provider-id');
    const found = doc.providers.find((entry) => entry.id === targetId);
    if (!found) throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER_ID:${targetId}`);
    if (found.enabled === false) throw new Error(`MODEL_CONFIG_PROVIDER_DISABLED:${targetId}`);
    doc.activeProviderId = targetId;
    syncTopLevelFromActive(doc);
    const saved = await saveValidatedConfig(configPath, doc);
    const entry = saved.providers.find((item) => item.id === targetId);
    return {
      ok: true,
      configPath,
      activeProviderId: saved.activeProviderId,
      provider: { ...entry, active: true }
    };
  }

  if (operation === 'enable' || operation === 'disable') {
    if (!targetId) throw new Error('ARGUMENT_INVALID:missing --provider-id');
    const index = doc.providers.findIndex((entry) => entry.id === targetId);
    if (index < 0) throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER_ID:${targetId}`);
    const enable = operation === 'enable';
    if (!enable && doc.providers.filter((entry) => entry.enabled !== false).length <= 1 && doc.providers[index].enabled !== false) {
      throw new Error('MODEL_CONFIG_CANNOT_DISABLE_LAST_PROVIDER');
    }
    doc.providers[index] = { ...doc.providers[index], enabled: enable };
    if (!enable && doc.activeProviderId === targetId) {
      const nextActive = doc.providers.find((entry) => entry.enabled !== false);
      if (nextActive) doc.activeProviderId = nextActive.id;
    }
    syncTopLevelFromActive(doc);
    const saved = await saveValidatedConfig(configPath, doc);
    const entry = saved.providers.find((item) => item.id === targetId);
    return {
      ok: true,
      configPath,
      activeProviderId: saved.activeProviderId,
      provider: { ...entry, active: entry.id === saved.activeProviderId }
    };
  }

  if (operation === 'remove' || operation === 'delete') {
    if (!targetId) throw new Error('ARGUMENT_INVALID:missing --provider-id');
    const index = doc.providers.findIndex((entry) => entry.id === targetId);
    if (index < 0) throw new Error(`MODEL_CONFIG_UNKNOWN_PROVIDER_ID:${targetId}`);
    if (doc.providers.length <= 1) {
      throw new Error('MODEL_CONFIG_CANNOT_REMOVE_LAST_PROVIDER');
    }
    const [removed] = doc.providers.splice(index, 1);
    if (doc.activeProviderId === targetId) {
      const nextActive = doc.providers.find((entry) => entry.enabled !== false) ?? doc.providers[0];
      doc.activeProviderId = nextActive.id;
    }
    syncTopLevelFromActive(doc);
    const saved = await saveValidatedConfig(configPath, doc);
    return {
      ok: true,
      configPath,
      activeProviderId: saved.activeProviderId,
      removed: removed.id,
      providers: saved.providers.map((entry) => ({
        ...entry,
        active: entry.id === saved.activeProviderId
      }))
    };
  }

  throw new Error(`UNKNOWN_PROVIDER_OPERATION:${operation}`);
}
