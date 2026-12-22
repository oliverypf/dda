import { describe, expect, it } from 'vitest';
import mainSource from '../main.ts?raw';
import {
  REASONING_EFFORT_OPTIONS,
  normalizeReasoningEffort,
  normalizeReasoningModelId,
  readTaskComposerReasoningEfforts,
  reasoningEffortLabel,
  reasoningEffortShortLabel,
  resolveModelReasoningEffort,
  resolveTaskComposerReasoningEffort,
  taskComposerReasoningStorageKey
} from './reasoning-effort';

describe('reasoning effort domain helpers', () => {
  it('exposes all six reasoning effort tiers and normalizes aliases', () => {
    expect(REASONING_EFFORT_OPTIONS.map((item) => item.id)).toEqual([
      'auto', 'off', 'low', 'medium', 'high', 'max'
    ]);
    expect(normalizeReasoningEffort('HIGH')).toBe('high');
    expect(normalizeReasoningEffort('none')).toBe('off');
    expect(normalizeReasoningEffort('  medium  ')).toBe('medium');
    expect(normalizeReasoningEffort('unknown')).toBeUndefined();
    expect(normalizeReasoningEffort(null)).toBeUndefined();
    expect(reasoningEffortLabel('high')).toBe('高');
    expect(reasoningEffortShortLabel('off')).toBe('关闭');
    expect(reasoningEffortShortLabel(undefined)).toBe('自动');
  });

  it('drops invalid thread reasoning entries when parsing persisted storage', () => {
    const parsed = readTaskComposerReasoningEfforts(JSON.stringify({
      'thread-1::deepseek-v4.1-flash': 'high',
      'thread-2::step-5': 'none',
      'thread-3': 'turbo',
      '': 'low'
    }));
    expect(parsed).toEqual({
      'thread-1::deepseek-v4.1-flash': 'high',
      'thread-2::step-5': 'off'
    });
    expect(readTaskComposerReasoningEfforts('not-json')).toEqual({});
    expect(taskComposerReasoningStorageKey('t1', 'Vendor/Step-5')).toBe('t1::step-5');
    expect(normalizeReasoningModelId('Vendor/DeepSeek-V4.1-Flash')).toBe('deepseek-v4.1-flash');
  });

  it('binds saved reasoning efforts to each model and switches cleanly across models', () => {
    const saved = {
      'deepseek-v4.1-flash': 'high' as const,
      'step-5': 'off' as const
    };
    expect(resolveModelReasoningEffort({
      modelId: 'deepseek-v4.1-flash',
      efforts: saved,
      defaultEffort: 'high',
      defaultModelId: 'deepseek-v4.1-flash'
    })).toEqual({ effort: 'high', source: 'configured' });

    expect(resolveModelReasoningEffort({
      modelId: 'step-5',
      efforts: saved,
      defaultEffort: 'high',
      defaultModelId: 'deepseek-v4.1-flash'
    })).toEqual({ effort: 'off', source: 'configured' });

    // Unconfigured model does not inherit another model's saved default
    expect(resolveModelReasoningEffort({
      modelId: 'new-model',
      efforts: saved,
      defaultEffort: 'high',
      defaultModelId: 'deepseek-v4.1-flash'
    })).toEqual({ effort: 'auto', source: 'default' });

    // Composer session override for model A does not bleed into model B
    const sessionEffortsByModel = { 'deepseek-v4.1-flash': 'low' as const };
    expect(resolveTaskComposerReasoningEffort({
      modelId: 'deepseek-v4.1-flash',
      sessionEffortsByModel,
      modelReasoningEfforts: saved,
      defaultEffort: 'high',
      defaultModelId: 'deepseek-v4.1-flash'
    })).toBe('low');

    expect(resolveTaskComposerReasoningEffort({
      modelId: 'step-5',
      sessionEffortsByModel,
      modelReasoningEfforts: saved,
      defaultEffort: 'high',
      defaultModelId: 'deepseek-v4.1-flash'
    })).toBe('off');

    // History view of a different thread does not borrow the underlying session's effort
    expect(resolveTaskComposerReasoningEffort({
      modelId: 'deepseek-v4.1-flash',
      sessionEffortsByModel: { 'deepseek-v4.1-flash': 'max' },
      sessionThreadId: 'thread-a',
      historyThreadId: 'thread-b',
      rememberedEffort: 'medium',
      modelReasoningEfforts: saved
    })).toBe('medium');
  });

  it('wires per-model reasoning picker and settings persistence in desktop main.ts', () => {
    expect(mainSource).toContain('data-action="toggle-composer-reasoning"');
    expect(mainSource).toContain('data-action="pick-composer-reasoning"');
    expect(mainSource).toContain('name="reasoningEffort"');
    expect(mainSource).toContain('syncActiveReasoningEffort(');
    expect(mainSource).toContain('data-model-reasoning-effort');
    expect(mainSource).toContain('config.modelReasoningEfforts = modelReasoningEfforts');
    expect(mainSource).toContain('reasoningEffort: effectiveLaunchReasoningEffort');
  });
});
