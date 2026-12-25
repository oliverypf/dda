import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractCodeStructure, findSymbolDefinitions } from '../src/code-structure.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { createReadonlyToolRegistry } from '../src/tool-registry.mjs';
import { READONLY_FAST_PATH_TOOLS } from '../src/decision/readonly-fast-path.mjs';
import { READONLY_WORKSPACE_TOOLS } from '../src/decision/bounded-judgments.mjs';

test('extractCodeStructure parses JS via acorn plus TS, ArkTS, Python, and Rust', () => {
  const js = extractCodeStructure([
    "import { helper } from './helper.mjs';",
    'export class Engine {',
    '  run(x) {',
    '    return helper(x);',
    '  }',
    '}',
    'export const compute = (a, b) => a + b;',
    'function localHelper() { return 1; }'
  ].join('\n'), 'src/engine.mjs');
  assert.equal(js.language, 'javascript');
  assert.equal(js.imports[0].specifier, './helper.mjs');
  assert.ok(js.symbols.some((s) => s.name === 'Engine' && s.kind === 'class' && s.exported));
  assert.ok(js.symbols.some((s) => s.name === 'run' && s.kind === 'method' && s.container === 'Engine'));
  assert.ok(js.symbols.some((s) => s.name === 'compute' && s.kind === 'function' && s.exported));
  assert.equal(findSymbolDefinitions(js, 'localHelper')[0]?.line, 8);

  const ets = extractCodeStructure([
    "import { Store } from './Store';",
    '@Entry',
    '@Component',
    'export struct MainPage {',
    '  build() {',
    '    return null;',
    '  }',
    '}'
  ].join('\n'), 'entry/MainPage.ets');
  assert.equal(ets.language, 'arkts');
  assert.ok(ets.symbols.some((s) => s.name === 'MainPage' && s.kind === 'struct'));

  const py = extractCodeStructure([
    'from pathlib import Path',
    'class Worker:',
    '    async def run(self):',
    '        return True',
    'def main():',
    '    pass'
  ].join('\n'), 'worker.py');
  assert.equal(py.language, 'python');
  assert.equal(py.imports[0].specifier, 'pathlib');
  assert.ok(py.symbols.some((s) => s.name === 'Worker' && s.kind === 'class'));
  assert.ok(py.symbols.some((s) => s.name === 'run' && s.kind === 'method'));
  assert.ok(py.symbols.some((s) => s.name === 'main' && s.kind === 'function'));

  const rs = extractCodeStructure([
    'use std::fs;',
    'pub struct Config {',
    '    name: String,',
    '}',
    'pub fn load_config() -> Config {',
    '    Config { name: String::new() }',
    '}'
  ].join('\n'), 'lib.rs');
  assert.equal(rs.language, 'rust');
  assert.ok(rs.symbols.some((s) => s.name === 'Config' && s.kind === 'struct' && s.exported));
  assert.ok(rs.symbols.some((s) => s.name === 'load_config' && s.kind === 'function' && s.exported));
});

test('workspace.outline resolves local imports, workspace.focus supports symbol definitions, and EXCERPT_AMBIGUOUS surfaces symbolDefinitions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-outline-focus-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'helper.mjs'), 'export function helper(v) {\n  return v * 2;\n}\n', 'utf8');
  await writeFile(join(root, 'src', 'app.mjs'), [
    "import { helper } from './helper';",
    '',
    'export function calculate(x) {',
    '  const base = helper(x);',
    '  return base + 1;',
    '}',
    '',
    'export function runAll() {',
    '  return calculate(5);',
    '}',
    '// pad',
    ...Array.from({ length: 40 }, (_, i) => `export function extraFn${i}() { return ${i}; }`)
  ].join('\n'), 'utf8');
  await writeFile(join(root, '.env'), 'SECRET=1', 'utf8');

  const workspace = new ReadonlyWorkspace(root);
  const registry = createReadonlyToolRegistry(workspace);
  assert.equal(READONLY_FAST_PATH_TOOLS.has('workspace.outline'), true);
  assert.equal(READONLY_WORKSPACE_TOOLS.includes('workspace.outline'), true);

  const outline = await registry.invoke('workspace.outline', { path: 'src/app.mjs' });
  assert.equal(outline.granted, true);
  assert.equal(outline.language, 'javascript');
  assert.equal(outline.imports[0].resolvedPath, 'src/helper.mjs');
  assert.ok(outline.symbols.some((s) => s.name === 'calculate' && s.line === 3));

  const focused = await registry.invoke('workspace.focus', { path: 'src/app.mjs', symbol: 'calculate', maxChars: 2000 });
  assert.equal(focused.found, true);
  assert.equal(focused.symbol, 'calculate');
  assert.equal(focused.line, 3);
  assert.match(focused.content, /3: export function calculate\(x\)/);
  assert.match(focused.content, /return base \+ 1;/);

  const missingSym = await registry.invoke('workspace.focus', { path: 'src/app.mjs', symbol: 'doesNotExist' });
  assert.equal(missingSym.found, false);
  assert.equal(missingSym.errorCode, 'EXCERPT_NOT_FOUND');
  assert.ok(missingSym.symbols.length > 0);

  const ambiguous = await registry.invoke('workspace.focus', { path: 'src/app.mjs', findText: 'calculate' });
  assert.equal(ambiguous.found, false);
  assert.equal(ambiguous.errorCode, 'EXCERPT_AMBIGUOUS');
  assert.ok(Array.isArray(ambiguous.symbolDefinitions));
  assert.equal(ambiguous.symbolDefinitions[0].name, 'calculate');
  assert.equal(ambiguous.symbolDefinitions[0].line, 3);

  const readMany = await registry.invoke('workspace.read_many', { paths: ['src/app.mjs'], maxCharsPerFile: 220 });
  assert.equal(readMany.ok, true);
  assert.equal(readMany.files[0].truncated, true);
  assert.ok(readMany.files[0].totalLines >= 50);
  assert.ok(Array.isArray(readMany.files[0].remainingSymbols));
  assert.ok(readMany.files[0].remainingSymbols.some((s) => s.name.startsWith('extraFn')));

  await assert.rejects(registry.invoke('workspace.outline', { path: '.env' }), /WORKSPACE_SENSITIVE_PATH/);
});

test('fair-queue BFS snapshot keeps nested source directories visible when docs has 150+ files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-fair-bfs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'docs'), { recursive: true });
  await mkdir(join(root, 'runtime', 'src'), { recursive: true });
  await mkdir(join(root, 'entry', 'src'), { recursive: true });
  await writeFile(join(root, 'AGENTS.md'), '# Repo rules\n', 'utf8');
  await writeFile(join(root, 'CLAUDE.md'), '# Claude rules\n', 'utf8');
  for (let i = 0; i < 180; i += 1) {
    await writeFile(join(root, 'docs', `artifact-${String(i).padStart(3, '0')}.html`), '<p>doc</p>', 'utf8');
  }
  await writeFile(join(root, 'runtime', 'src', 'engine.mjs'), 'export const ok = true;\n', 'utf8');
  await writeFile(join(root, 'entry', 'src', 'App.ets'), 'export struct App {}\n', 'utf8');

  const workspace = new ReadonlyWorkspace(root);
  const snapshot = await workspace.snapshot({ includeFileContents: false });
  const paths = snapshot.entries.map((entry) => entry.path);
  assert.ok(snapshot.entries.length <= 200);
  assert.ok(paths.includes('AGENTS.md'));
  assert.ok(paths.includes('CLAUDE.md'));
  assert.ok(paths.includes('runtime/src/engine.mjs'), `expected runtime/src/engine.mjs in ${paths.slice(0, 40).join(', ')}`);
  assert.ok(paths.includes('entry/src/App.ets'));
});
