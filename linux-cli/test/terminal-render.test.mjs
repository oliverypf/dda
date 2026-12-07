import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatHumanCommandResult,
  humanEventLine,
  renderTerminalMarkdown,
  terminalDisplayWidth
} from '../src/render.mjs';

test('terminalDisplayWidth counts CJK characters as width 2 and ignores ANSI escapes', () => {
  assert.equal(terminalDisplayWidth('abc'), 3);
  assert.equal(terminalDisplayWidth('中文'), 4);
  assert.equal(terminalDisplayWidth('\x1b[1m中文a\x1b[0m'), 5);
});

test('renderTerminalMarkdown formats headings, tables, code blocks, diffs, callouts, and lists', () => {
  const md = [
    '# 改造结论',
    '',
    '已完成 `render.mjs` 升级。',
    '',
    '## 文件清单',
    '',
    '| 文件 | 状态 |',
    '| --- | ---: |',
    '| `render.mjs` | 已完成 |',
    '',
    '```diff',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    '```',
    '',
    '> [!WARNING]',
    '> 仅在 TTY 下启用 ANSI 配色。',
    '',
    '- [x] 表格对齐',
    '- [ ] 后续优化'
  ].join('\n');

  const colored = renderTerminalMarkdown(md, { color: true, width: 72 });
  const plain = colored.replace(/\x1b\[[0-9;]*m/gu, '');
  assert.match(plain, /改造结论/u);
  assert.match(plain, /▸ 文件清单/u);
  assert.match(plain, /┌─+┬─+┐/u);
  assert.match(plain, /╭─ diff ─+/u);
  assert.match(colored, /\x1b\[32m\+new\x1b\[0m/u);
  assert.match(colored, /\x1b\[31m-old\x1b\[0m/u);
  assert.match(plain, /┃ 注意/u);
  assert.doesNotMatch(plain, /\[!WARNING\]/u);
  assert.match(plain, /☑ 表格对齐/u);
  assert.match(plain, /☐ 后续优化/u);

  // Box table borders must have identical display widths across header/separator/rows
  const tableLines = colored.split('\n').filter((line) => {
    const clean = line.replace(/\x1b\[[0-9;]*m/gu, '');
    return /^[┌├└│].*[┐┤┘│]$/u.test(clean);
  });
  assert.equal(tableLines.length, 5);
  const widths = new Set(tableLines.map((line) => terminalDisplayWidth(line)));
  assert.equal(widths.size, 1, `Expected equal table line widths, got ${[...widths].join(', ')}`);
});

test('formatHumanCommandResult preserves plain output without color and renders Markdown with color for task', () => {
  const raw = '## 结论\n\n- **通过**';
  assert.equal(formatHumanCommandResult('task', undefined, { text: raw }), `${raw}\n`);

  const styled = formatHumanCommandResult('task', undefined, { text: raw }, { color: true, width: 64 });
  const plainStyled = styled.replace(/\x1b\[[0-9;]*m/gu, '');
  assert.match(styled, /\x1b\[/u);
  assert.match(plainStyled, /▸ 结论/u);
  assert.match(plainStyled, /• 通过/u);

  const plainEvent = humanEventLine({ kind: 'run.completed', payload: {} });
  assert.equal(plainEvent, '完成  SUCCEEDED');
  const coloredEvent = humanEventLine({ kind: 'run.completed', payload: {} }, { color: true });
  assert.match(coloredEvent, /✓ 完成  SUCCEEDED/u);
  assert.match(coloredEvent, /\x1b\[32m/u);
});
