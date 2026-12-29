import { describe, expect, it } from 'vitest';
import mainSource from '../main.ts?raw';
import type { ModelConfig, ModelProviderEntry } from './models';
import {
  buildVisionModelGroups,
  formatVisionModelDisplay,
  resolveGlobalVisionModel,
  seedProvidersFromConfig,
  syncConfigTopLevelFromActiveProvider
} from './multi-provider';
import {
  formatVisionRestoreEventText,
  formatVisionSwitchEventText,
  supportsVisionModelId,
  visionModelHintText
} from './vision-model';

describe('vision-model domain helpers', () => {
  it('detects text-only vs vision-capable model ids accurately', () => {
    expect(supportsVisionModelId('deepseek-v4.1-flash', 'openai-chat', 'chat-completions')).toBe(false);
    expect(supportsVisionModelId('mimo-v2.5-pro', 'openai-chat', 'chat-completions')).toBe(false);
    expect(supportsVisionModelId('deepseek-chat', 'deepseek', 'deepseek-harness')).toBe(false);
    expect(supportsVisionModelId('gpt-4o', 'deepseek', 'deepseek-harness')).toBe(false);
    expect(supportsVisionModelId('gpt-4o', 'openai-chat', 'chat-completions')).toBe(true);
    expect(supportsVisionModelId('gemini-2.5-pro', 'openai-chat', 'chat-completions')).toBe(true);
    expect(supportsVisionModelId('qwen2.5-vl-72b', 'compatible', 'chat-completions')).toBe(true);
    expect(supportsVisionModelId('claude-sonnet-4', 'compatible', 'chat-completions')).toBe(true);
  });

  it('produces clear contextual hints for Settings UI', () => {
    const textMainNoVision = visionModelHintText({
      mainModel: 'deepseek-v4.1-flash',
      visionModel: '',
      provider: 'openai-chat',
      protocol: 'chat-completions'
    });
    expect(textMainNoVision).toContain('不支持视觉');

    const textMainWithVision = visionModelHintText({
      mainModel: 'deepseek-v4.1-flash',
      visionModel: 'gemini-2.5-pro',
      provider: 'openai-chat',
      protocol: 'chat-completions'
    });
    expect(textMainWithVision).toContain('gemini-2.5-pro');
    expect(textMainWithVision).toContain('切回主模型');

    const sameModel = visionModelHintText({
      mainModel: 'gpt-4o',
      visionModel: 'gpt-4o',
      provider: 'openai-chat',
      protocol: 'chat-completions'
    });
    expect(sameModel).toContain('与主模型一致');

    const crossProviderSameBare = visionModelHintText({
      mainModel: 'gpt-4o',
      visionModel: 'relay::gpt-4o',
      activeProviderId: 'openai',
      visionDisplayLabel: 'Relay · gpt-4o',
      provider: 'openai',
      protocol: 'responses'
    });
    expect(crossProviderSameBare).not.toContain('与主模型一致');
    expect(crossProviderSameBare).toContain('Relay · gpt-4o');
  });

  it('formats vision switch and restore timeline copy', () => {
    const sw = formatVisionSwitchEventText({
      fromModel: 'deepseek-v4.1-flash',
      toModel: 'gemini-2.5-pro',
      imageCount: 2,
      reason: 'user-images'
    });
    expect(sw.title).toBe('切换视觉模型');
    expect(sw.body).toContain('deepseek-v4.1-flash');
    expect(sw.body).toContain('gemini-2.5-pro');
    expect(sw.body).toContain('2 张图片');

    const okRestore = formatVisionRestoreEventText({
      fromModel: 'gemini-2.5-pro',
      toModel: 'deepseek-v4.1-flash',
      ok: true
    });
    expect(okRestore.title).toBe('切回主模型');
    expect(okRestore.isError).toBe(false);
    expect(okRestore.body).toContain('deepseek-v4.1-flash');

    const errRestore = formatVisionRestoreEventText({
      fromModel: 'gemini-2.5-pro',
      toModel: 'deepseek-v4.1-flash',
      ok: false,
      error: 'timeout'
    });
    expect(errRestore.isError).toBe(true);
    expect(errRestore.body).toContain('timeout');
  });

  it('keeps visionModel global across provider switches and aggregates cross-provider vision options', () => {
    const providers: ModelProviderEntry[] = [
      { id: 'deepseek', name: 'DeepSeek', enabled: true, provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat', visionModel: 'legacy-ignored' },
      { id: 'openai', name: 'OpenAI', enabled: true, provider: 'openai', protocol: 'responses', model: 'gpt-4o', baseURL: 'https://api.openai.com/v1' },
      { id: 'disabled', name: 'Disabled', enabled: false, provider: 'compatible', protocol: 'chat-completions', model: 'qwen2.5-vl-72b' }
    ];
    const base: ModelConfig = {
      schemaVersion: '1.0',
      provider: 'openai',
      protocol: 'responses',
      model: 'gpt-4o',
      visionModel: 'openai::gpt-4o',
      apiKeyEnv: 'OPENAI_API_KEY',
      activeProviderId: 'openai',
      providers
    };

    const seeded = seedProvidersFromConfig(base);
    expect(seeded.providers.every((entry) => entry.visionModel === undefined)).toBe(true);

    const synced = syncConfigTopLevelFromActiveProvider(base, seeded.providers, 'deepseek');
    expect(synced.activeProviderId).toBe('deepseek');
    expect(synced.visionModel).toBe('openai::gpt-4o');
    expect(synced.providers?.every((entry) => entry.visionModel === undefined)).toBe(true);

    expect(resolveGlobalVisionModel({
      providers: [
        { id: 'ds', enabled: true, provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat' },
        { id: 'oa', enabled: true, provider: 'openai', protocol: 'responses', model: 'gpt-4.1', visionModel: 'gpt-4o' }
      ]
    })).toBe('oa::gpt-4o');

    const groups = buildVisionModelGroups({
      providers: seeded.providers,
      activeProviderId: 'deepseek',
      allProviders: [
        {
          providerId: 'openai',
          name: 'OpenAI',
          enabled: true,
          provider: 'openai',
          protocol: 'responses',
          defaultModel: 'gpt-4o',
          providerKey: 'openai',
          models: [
            { id: 'gpt-4o', displayName: 'GPT-4o' },
            { id: 'gpt-4.1', displayName: 'GPT-4.1' }
          ]
        }
      ]
    });
    expect(groups).toHaveLength(1);
    expect(groups[0].providerId).toBe('openai');
    expect(groups[0].options.map((item) => item.value)).toEqual(['openai::gpt-4o', 'openai::gpt-4.1']);
    expect(groups[0].options[0].isVision).toBe(true);

    expect(formatVisionModelDisplay('openai::gpt-4o', providers)).toBe('OpenAI · gpt-4o');
    expect(formatVisionModelDisplay('gemini-2.5-pro', providers)).toBe('gemini-2.5-pro');
  });

  it('renders global vision settings outside provider cards in desktop main.ts', () => {
    const rolesField = mainSource.slice(
      mainSource.indexOf('function renderRolesModelField'),
      mainSource.indexOf('function renderProviderCatalogPanel')
    );
    expect(rolesField).not.toContain('renderVisionModelField');
    expect(rolesField).not.toContain('name="visionModel"');
    expect(mainSource).toContain('renderGlobalVisionSettingsPanel(rawConfig!)');
    expect(mainSource).toContain('id="settings-panel-vision"');
  });
});
