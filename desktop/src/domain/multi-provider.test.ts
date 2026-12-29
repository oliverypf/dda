import { describe, expect, it } from 'vitest';
import {
  applyPresetToProviderEntry,
  buildComposerModelGroups,
  composerModelButtonLabel,
  createProviderEntryFromPreset,
  deriveApiKeyEnvFromId,
  deriveCustomProviderId,
  isBuiltinPresetProvider,
  isLocalKeylessEndpoint,
  pickDefaultAddCatalogPreset,
  seedProvidersFromConfig,
  syncConfigTopLevelFromActiveProvider,
  validateApiKeyDraft,
  validateHttpBaseUrl
} from './multi-provider';
import { MODEL_PROVIDER_PRESETS, parseQualifiedModelId } from './model-context-limits';
import { normalizeReasoningModelId } from './reasoning-effort';
import { supportsVisionModelId } from './vision-model';
import type { ModelConfig } from './models';

const baseConfig: ModelConfig = {
  schemaVersion: '1.0',
  provider: 'openai-chat',
  protocol: 'chat-completions',
  model: 'mimo-v2.5-pro',
  baseURL: 'https://opencode.ai/zen/go/v1',
  apiKeyEnv: 'OPENCODE_GO_API_KEY',
  sessionHeader: 'x-opencode-session'
};

describe('desktop multi-provider helpers', () => {
  it('seeds a legacy single-provider config and adds preset providers with unique ids', () => {
    const seeded = seedProvidersFromConfig(baseConfig);
    expect(seeded.activeProviderId).toBe('opencode-go');
    expect(seeded.providers).toHaveLength(1);
    const anthropicPreset = MODEL_PROVIDER_PRESETS.find((item) => item.id === 'anthropic')!;
    const added = createProviderEntryFromPreset(anthropicPreset, seeded.providers);
    expect(added.id).toBe('anthropic');
    expect(added.protocol).toBe('anthropic-messages');
    const duplicate = createProviderEntryFromPreset(anthropicPreset, [...seeded.providers, added]);
    expect(duplicate.id).toBe('anthropic-2');
    const applied = applyPresetToProviderEntry(added, MODEL_PROVIDER_PRESETS.find((item) => item.id === 'deepseek')!);
    expect(applied.provider).toBe('deepseek');
    expect(applied.sessionHeader).toBeUndefined();
  });

  it('syncs top-level route fields cleanly from the active provider without leaking sessionHeader', () => {
    const anthropicPreset = MODEL_PROVIDER_PRESETS.find((item) => item.id === 'anthropic')!;
    const seeded = seedProvidersFromConfig(baseConfig);
    const claude = createProviderEntryFromPreset(anthropicPreset, seeded.providers);
    const synced = syncConfigTopLevelFromActiveProvider(baseConfig, [...seeded.providers, claude], 'anthropic');
    expect(synced.activeProviderId).toBe('anthropic');
    expect(synced.provider).toBe('anthropic');
    expect(synced.protocol).toBe('anthropic-messages');
    expect(synced.apiKeyEnv).toBe('ANTHROPIC_API_KEY');
    expect(synced.sessionHeader).toBeUndefined();
    expect(synced.providers).toHaveLength(2);
  });

  it('groups composer models across enabled providers and formats button labels', () => {
    const groups = buildComposerModelGroups({
      activeProviderId: 'opencode-go',
      allProviders: [
        { providerId: 'opencode-go', name: 'OpenCode Go', enabled: true, provider: 'openai-chat', protocol: 'chat-completions', defaultModel: 'mimo-v2.5-pro', providerKey: 'opencode-go', models: [{ id: 'qwen3' }] },
        { providerId: 'claude', name: 'Claude', enabled: true, provider: 'anthropic', protocol: 'anthropic-messages', defaultModel: 'claude-sonnet-4-20250514', providerKey: 'claude', models: [] },
        { providerId: 'off', name: 'Off', enabled: false, provider: 'compatible', protocol: 'chat-completions', defaultModel: 'x', providerKey: 'off', models: [] }
      ]
    });
    expect(groups).toHaveLength(2);
    expect(groups[0].options[0].value).toBe('mimo-v2.5-pro');
    expect(groups[1].options[0].value).toBe('claude::claude-sonnet-4-20250514');
    expect(composerModelButtonLabel('claude::claude-sonnet-4-20250514', groups)).toBe('Claude · claude-sonnet-4-20250514');
    expect(parseQualifiedModelId('claude::claude-sonnet-4-20250514')).toEqual({ providerId: 'claude', modelId: 'claude-sonnet-4-20250514' });
    expect(normalizeReasoningModelId('claude::anthropic/claude-sonnet-4')).toBe('claude-sonnet-4');
    expect(supportsVisionModelId('claude::claude-sonnet-4-20250514', 'anthropic', 'anthropic-messages')).toBe(true);
  });

  it('derives custom provider ids and env names, validates keys and URLs, and classifies presets', () => {
    const existing = seedProvidersFromConfig(baseConfig).providers;
    expect(deriveCustomProviderId('Acme Gateway', existing)).toBe('acme-gateway');
    expect(deriveCustomProviderId('https://api.relay.example.com/v1', existing)).toBe('relay-example');
    expect(deriveCustomProviderId('硅基中转', existing)).toBe('custom');
    expect(deriveCustomProviderId('OpenCode Go', existing)).toBe('opencode-go-2');

    expect(deriveApiKeyEnvFromId('acme-gateway')).toBe('ACME_GATEWAY_API_KEY');
    expect(deriveApiKeyEnvFromId('123relay')).toBe('_123RELAY_API_KEY');
    expect(deriveApiKeyEnvFromId('   ')).toBe('CUSTOM_API_KEY');

    expect(validateApiKeyDraft('')).toBeUndefined();
    expect(validateApiKeyDraft('sk-valid_123456')).toBeUndefined();
    expect(validateApiKeyDraft('   ')).toBeTruthy();
    expect(validateApiKeyDraft('OPENAI_API_KEY=sk-123')).toBeTruthy();
    expect(validateApiKeyDraft('"sk-123"')).toBeTruthy();
    expect(validateApiKeyDraft('sk-123 456')).toBeTruthy();

    expect(validateHttpBaseUrl('https://api.example.com/v1')).toBeUndefined();
    expect(validateHttpBaseUrl('http://127.0.0.1:11434/v1')).toBeUndefined();
    expect(validateHttpBaseUrl('ftp://api.example.com')).toBeTruthy();
    expect(validateHttpBaseUrl('')).toBeTruthy();

    const firstPreset = pickDefaultAddCatalogPreset(MODEL_PROVIDER_PRESETS, existing);
    expect(firstPreset.id).not.toBe('opencode-go');
    expect(isBuiltinPresetProvider({ id: 'opencode-go' })).toBe(true);
    expect(isBuiltinPresetProvider({ id: 'anthropic-2' })).toBe(true);
    expect(isBuiltinPresetProvider({ id: 'acme-gateway' })).toBe(false);

    expect(isLocalKeylessEndpoint('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLocalKeylessEndpoint('http://localhost:8000/v1')).toBe(true);
    expect(isLocalKeylessEndpoint('http://[::1]:11434/v1')).toBe(true);
    expect(isLocalKeylessEndpoint('https://api.openai.com/v1')).toBe(false);
  });
});
