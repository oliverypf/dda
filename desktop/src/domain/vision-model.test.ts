import { describe, expect, it } from 'vitest';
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
});
