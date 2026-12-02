// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';

describe('renderMarkdown', () => {
  it('renders GFM headings, emphasis, lists, task checkboxes, code blocks and scrollable tables', () => {
    const md = [
      '# Title',
      '',
      '**bold** and *italic*',
      '',
      '- [x] done',
      '- [ ] pending',
      '',
      '```ts',
      'const x = 1;',
      '```',
      '',
      '| ColA | ColB |',
      '| --- | --- |',
      '| 1 | 2 |'
    ].join('\n');

    const html = renderMarkdown(md);
    const root = document.createElement('div');
    root.innerHTML = html;

    expect(root.querySelector('h1')?.textContent).toBe('Title');
    expect(root.querySelector('strong')?.textContent).toBe('bold');
    expect(root.querySelector('em')?.textContent).toBe('italic');

    const checkboxes = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every((box) => box.disabled)).toBe(true);
    expect(checkboxes[0]?.checked).toBe(true);
    expect(checkboxes[1]?.checked).toBe(false);

    const pre = root.querySelector('pre');
    expect(pre?.tabIndex).toBe(0);

    const tableWrap = root.querySelector('.markdown-table-scroll');
    expect(tableWrap?.getAttribute('role')).toBe('region');
    expect(tableWrap?.getAttribute('aria-label')).toBe('表格（可横向滚动）');
    expect((tableWrap as HTMLElement | null)?.tabIndex).toBe(0);
    expect(tableWrap?.querySelector('table')).not.toBeNull();
  });

  it('escapes raw HTML and markdown images without rendering active elements', () => {
    const html = renderMarkdown([
      '<script>alert(1)</script>',
      '',
      '<img src="x" onerror="alert(1)">',
      '',
      '![alt-pic](https://evil.example/a.png)'
    ].join('\n'));
    const root = document.createElement('div');
    root.innerHTML = html;

    expect(root.querySelector('script')).toBeNull();
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toContain('<script>alert(1)</script>');
    expect(root.textContent).toContain('<img src="x" onerror="alert(1)">');
    expect(root.textContent).toContain('alt-pic');
  });

  it('strips unsafe link protocols and hardens external http/mailto links', () => {
    const html = renderMarkdown([
      '[bad-js](javascript:alert(1))',
      '[bad-data](data:text/html,hi)',
      '[good-https](https://example.com)',
      '[good-mail](mailto:user@example.com)'
    ].join('\n'));
    const root = document.createElement('div');
    root.innerHTML = html;
    const links = [...root.querySelectorAll('a')];

    expect(links).toHaveLength(4);
    expect(links[0]?.hasAttribute('href')).toBe(false);
    expect(links[1]?.hasAttribute('href')).toBe(false);
    expect(links[2]?.getAttribute('href')).toBe('https://example.com');
    expect(links[2]?.getAttribute('target')).toBe('_blank');
    expect(links[2]?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(links[3]?.getAttribute('href')).toBe('mailto:user@example.com');
    expect(links[3]?.getAttribute('target')).toBe('_blank');
    expect(links[3]?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('returns identical output on repeated cached inputs', () => {
    const first = renderMarkdown('Cached **reply** text');
    const second = renderMarkdown('Cached **reply** text');
    expect(second).toBe(first);
  });
});
