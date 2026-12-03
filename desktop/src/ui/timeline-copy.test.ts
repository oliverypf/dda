// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Check from 'lucide/dist/esm/icons/check.mjs';
import CircleAlert from 'lucide/dist/esm/icons/circle-alert.mjs';
import Copy from 'lucide/dist/esm/icons/copy.mjs';
import replaceElement from 'lucide/dist/esm/replaceElement.mjs';
import rawMainSource from '../main.ts?raw';
import { copyTimelineText, createTimelineCopyController } from './timeline-copy';

const escapeHtml = (value: string): string => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const renderTestIcons = (root: ParentNode): void => {
  root.querySelectorAll<HTMLElement>('[data-lucide]:not(svg)').forEach((element) => {
    replaceElement(element, {
      nameAttr: 'data-lucide',
      icons: { Check, CircleAlert, Copy },
      attrs: {}
    });
  });
};

describe('timeline copy feedback', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  it('switches the button icon to a check mark on copy and restores the original user/agent label after delay', async () => {
    const copiedTexts: string[] = [];
    const controller = createTimelineCopyController({
      copyText: async (text) => { copiedTexts.push(text); },
      renderIcons: renderTestIcons,
      resetDelayMs: 1500
    });

    const userItem = { itemId: 'u-1', kind: 'USER', body: '提交并推送代码' };
    document.body.innerHTML = controller.buttonHtml(userItem, escapeHtml);
    renderTestIcons(document.body);

    const button = document.querySelector<HTMLButtonElement>('button[data-action="copy-timeline-item"]')!;
    expect(button.title).toBe('复制用户输入');
    expect(button.querySelector('svg')?.classList.contains('lucide-copy')).toBe(true);

    await controller.copyItem(userItem, button);

    expect(copiedTexts).toEqual(['提交并推送代码']);
    expect(button.dataset.copyState).toBe('copied');
    expect(button.title).toBe('已复制');
    expect(button.getAttribute('aria-label')).toBe('已复制');
    expect(button.querySelector('.sr-only')?.textContent).toBe('已复制');
    expect(button.querySelector('svg')?.classList.contains('lucide-check')).toBe(true);
    expect(button.hasAttribute('aria-busy')).toBe(false);

    // Re-rendering while feedback is active preserves the check icon and copied state.
    const rerendered = controller.buttonHtml(userItem, escapeHtml);
    expect(rerendered).toContain('data-copy-state="copied"');
    expect(rerendered).toContain('data-lucide="check"');

    vi.advanceTimersByTime(1500);

    expect(button.dataset.copyState).toBeUndefined();
    expect(button.title).toBe('复制用户输入');
    expect(button.getAttribute('aria-label')).toBe('复制用户输入');
    expect(button.querySelector('.sr-only')?.textContent).toBe('复制');
    expect(button.querySelector('svg')?.classList.contains('lucide-copy')).toBe(true);

    controller.dispose();
  });

  it('extends the check feedback timer when clicked again before reset', async () => {
    const controller = createTimelineCopyController({
      copyText: async () => {},
      renderIcons: renderTestIcons,
      resetDelayMs: 1500
    });
    const item = { itemId: 'a-1', kind: 'AGENT', body: '模型回复' };
    document.body.innerHTML = controller.buttonHtml(item, escapeHtml);
    renderTestIcons(document.body);
    const button = document.querySelector<HTMLButtonElement>('button')!;

    await controller.copyItem(item, button);
    vi.advanceTimersByTime(1000);
    await controller.copyItem(item, button);
    vi.advanceTimersByTime(1000);

    // Still showing check because the second click extended the timer by 1500ms.
    expect(button.dataset.copyState).toBe('copied');
    expect(button.querySelector('svg')?.classList.contains('lucide-check')).toBe(true);

    vi.advanceTimersByTime(500);
    expect(button.dataset.copyState).toBeUndefined();
    expect(button.title).toBe('复制模型回复');
    expect(button.querySelector('svg')?.classList.contains('lucide-copy')).toBe(true);

    controller.dispose();
  });

  it('shows an error state when copying fails and then resets', async () => {
    const controller = createTimelineCopyController({
      copyText: async () => { throw new Error('denied'); },
      renderIcons: renderTestIcons,
      resetDelayMs: 1200
    });
    const item = { itemId: 'a-err', kind: 'AGENT', body: '回复正文' };
    document.body.innerHTML = controller.buttonHtml(item, escapeHtml);
    renderTestIcons(document.body);
    const button = document.querySelector<HTMLButtonElement>('button')!;

    await controller.copyItem(item, button);

    expect(button.dataset.copyState).toBe('error');
    expect(button.title).toBe('复制失败');
    expect(button.querySelector('svg')?.classList.contains('lucide-circle-alert')).toBe(true);

    vi.advanceTimersByTime(1200);

    expect(button.dataset.copyState).toBeUndefined();
    expect(button.title).toBe('复制模型回复');
    expect(button.querySelector('svg')?.classList.contains('lucide-copy')).toBe(true);

    controller.dispose();
  });

  it('falls back to document.execCommand when navigator.clipboard.writeText rejects', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('not allowed'));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    });
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand
    });

    await expect(copyTimelineText('fallback text')).resolves.toBeUndefined();
    expect(writeText).toHaveBeenCalledWith('fallback text');
    expect(execCommand).toHaveBeenCalledWith('copy');
  });

  it('registers Check and Copy in both icon registries in main.ts', () => {
    const mainSource = rawMainSource.replace(/\r\n/g, '\n');
    const historyStart = mainSource.indexOf('const historyIcons = (root: ParentNode): void => createIcons({ icons: {');
    const historyBlock = mainSource.slice(historyStart, mainSource.indexOf('} }, root);', historyStart));
    expect(historyBlock).toContain('Check,');
    expect(historyBlock).toContain('Copy,');

    const mainMapStart = mainSource.indexOf('  createIcons({\n    icons: {');
    const mainMapBlock = mainSource.slice(mainMapStart, mainSource.indexOf('\n  });', mainMapStart));
    expect(mainMapBlock).toMatch(/\bCheck\b/);
    expect(mainMapBlock).toMatch(/\bCopy\b/);
  });
});
