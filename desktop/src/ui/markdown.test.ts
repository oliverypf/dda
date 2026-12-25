// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { highlightCodeHtml, renderMarkdown } from './markdown';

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

    const codeBlock = root.querySelector('.markdown-code-block');
    expect(codeBlock?.getAttribute('data-language')).toBe('ts');
    expect(codeBlock?.querySelector('.markdown-code-lang')?.textContent).toBe('TypeScript');
    const copyBtn = codeBlock?.querySelector<HTMLButtonElement>('.markdown-code-copy');
    expect(copyBtn?.getAttribute('data-action')).toBe('copy-code-block');
    expect(copyBtn?.getAttribute('aria-label')).toBe('复制代码');

    const pre = root.querySelector('pre');
    expect(pre?.tabIndex).toBe(0);
    expect(pre?.querySelector('.tok-kw')?.textContent).toBe('const');
    expect(pre?.querySelector('.tok-num')?.textContent).toBe('1');
    expect(pre?.textContent).toContain('const x = 1;');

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

  it('turns safe workspace-relative links into preview buttons while rejecting traversal and file:// URLs', () => {
    const html = renderMarkdown([
      '[markdown.ts](desktop/src/ui/markdown.ts#L10-L20)',
      '[escape](../secret.env)',
      '[file-url](file:///C:/Windows/win.ini)'
    ].join('\n'));
    const root = document.createElement('div');
    root.innerHTML = html;

    const btn = root.querySelector<HTMLButtonElement>('button.markdown-file-link');
    expect(btn?.textContent).toBe('markdown.ts');
    expect(btn?.getAttribute('data-open-workspace-file')).toBe('desktop/src/ui/markdown.ts');

    const unsafeLinks = [...root.querySelectorAll('a')];
    expect(unsafeLinks).toHaveLength(2);
    expect(unsafeLinks.every((a) => !a.hasAttribute('href'))).toBe(true);
  });

  it('renders GitHub-style callout blockquotes with localized titles', () => {
    const html = renderMarkdown([
      '> [!WARNING]',
      '> 未运行端到端测试，请在合并前补跑。',
      '',
      '> [!TIP] 可以直接点击文件名在右侧预览。'
    ].join('\n'));
    const root = document.createElement('div');
    root.innerHTML = html;

    const callouts = [...root.querySelectorAll('blockquote.markdown-callout')];
    expect(callouts).toHaveLength(2);
    expect(callouts[0]?.classList.contains('markdown-callout-warning')).toBe(true);
    expect(callouts[0]?.querySelector('.markdown-callout-title')?.textContent).toBe('注意');
    expect(callouts[0]?.textContent).not.toContain('[!WARNING]');
    expect(callouts[0]?.textContent).toContain('未运行端到端测试');

    expect(callouts[1]?.classList.contains('markdown-callout-tip')).toBe(true);
    expect(callouts[1]?.querySelector('.markdown-callout-title')?.textContent).toBe('提示');
    expect(callouts[1]?.textContent).toContain('可以直接点击文件名');
  });

  it('highlights diff blocks and escapes HTML inside syntax-highlighted code', () => {
    const html = renderMarkdown([
      '```diff',
      '@@ -1,2 +1,2 @@',
      '-const old = "<script>";',
      '+const next = "safe";',
      '```'
    ].join('\n'));
    const root = document.createElement('div');
    root.innerHTML = html;

    expect(root.querySelector('script')).toBeNull();
    expect(root.querySelector('.tok-diff-hunk')?.textContent).toBe('@@ -1,2 +1,2 @@');
    expect(root.querySelector('.tok-diff-del')?.textContent).toBe('-const old = "<script>";');
    expect(root.querySelector('.tok-diff-add')?.textContent).toBe('+const next = "safe";');
    expect(highlightCodeHtml('const x = "<img onerror=1>";', 'ts')).not.toContain('<img');
  });

  it('returns identical output on repeated cached inputs', () => {
    const first = renderMarkdown('Cached **reply** text');
    const second = renderMarkdown('Cached **reply** text');
    expect(second).toBe(first);
  });

  it('renders fenced mermaid diagrams inline offline with toggle and intact copy-code-block', () => {
    const md = [
      '```mermaid',
      'flowchart LR',
      '  subgraph A[接入域]',
      '    gw{{安全网关}}',
      '  end',
      '  subgraph B[执行域]',
      '    eng[执行引擎] --> db[(审计库)]',
      '  end',
      '  gw -->|鉴权| eng',
      '```'
    ].join('\n');
    const html = renderMarkdown(md);
    const root = document.createElement('div');
    root.innerHTML = html;

    const block = root.querySelector('.markdown-code-block.markdown-diagram-block');
    expect(block).not.toBeNull();
    expect(block?.getAttribute('data-language')).toBe('mermaid');
    expect(block?.querySelector('.markdown-code-lang')?.textContent).toBe('Mermaid');
    expect(block?.querySelector('.markdown-diagram-stage svg.inline-diagram-svg')).not.toBeNull();
    expect(block?.querySelector('.markdown-diagram-stage svg')?.textContent).toContain('安全网关');
    expect(block?.querySelector('.markdown-diagram-stage svg')?.textContent).toContain('审计库');

    const toggle = block?.querySelector<HTMLButtonElement>('[data-action="toggle-diagram-view"]');
    expect(toggle?.textContent).toBe('源码');
    const copyBtn = block?.querySelector<HTMLButtonElement>('[data-action="copy-code-block"]');
    expect(copyBtn).not.toBeNull();
    const pre = block?.querySelector('pre');
    expect(pre?.hidden).toBe(true);
    expect(pre?.querySelector('code')?.textContent).toContain('flowchart LR');
  });

  it('renders fenced sequenceDiagram mermaid with phase bands and rejects unsafe inline svg', () => {
    const md = [
      '```mermaid',
      'sequenceDiagram',
      '  participant C as 客户端',
      '  participant G as 网关',
      '  loop 鉴权阶段',
      '    C->>G: 发起请求',
      '    G-->>C: 返回令牌',
      '  end',
      '```',
      '',
      '```svg',
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" fill="#fff"/><text x="10" y="25">Safe</text></svg>',
      '```',
      '',
      '```svg',
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script><rect width="10" height="10"/></svg>',
      '```',
      '',
      '```svg',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml">hi</div></foreignObject></svg>',
      '```',
      '',
      '```svg',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/a.png"/></svg>',
      '```',
      '',
      '<div>raw html stays text</div>'
    ].join('\n');
    const html = renderMarkdown(md);
    const root = document.createElement('div');
    root.innerHTML = html;

    const diagramBlocks = [...root.querySelectorAll('.markdown-diagram-block')];
    expect(diagramBlocks).toHaveLength(2);
    expect(diagramBlocks[0]?.querySelector('svg')?.textContent).toContain('鉴权阶段');
    expect(diagramBlocks[1]?.querySelector('svg')?.textContent).toContain('Safe');

    // All three unsafe SVG fences must stay in plain code view, never promoted to .markdown-diagram-stage
    const svgBlocks = [...root.querySelectorAll('.markdown-code-block[data-language="svg"]')];
    expect(svgBlocks).toHaveLength(4);
    expect(svgBlocks.filter((b) => b.classList.contains('markdown-diagram-block'))).toHaveLength(1);
    expect(root.querySelector('script')).toBeNull();
    expect(root.querySelector('foreignObject')).toBeNull();
    expect(root.querySelector('image')).toBeNull();
    // Unfenced raw HTML stays escaped text
    expect(root.textContent).toContain('<div>raw html stays text</div>');
  });
});
