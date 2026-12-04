import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { createReadonlyToolRegistry } from '../src/tool-registry.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import {
  EXECUTION_PROFILE_READONLY,
  READONLY_WORKSPACE_TOOLS,
  executionToolAllowed
} from '../src/decision/bounded-judgments.mjs';
import { READONLY_FAST_PATH_TOOLS } from '../src/decision/readonly-fast-path.mjs';

async function withTempWorkspace(run) {
  const dir = await mkdtemp(join(tmpdir(), 'dda-search-lines-'));
  try {
    await mkdir(join(dir, 'desktop', 'src'), { recursive: true });
    await mkdir(join(dir, '.codex-tmp', 'cache'), { recursive: true });
    await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(join(dir, 'desktop', 'src', 'styles.css'), [
      '.task-item { font-size: 13px; color: #666; }',
      '.task-item.is-running { font-size: 15px; font-weight: 600; }',
      '.task-item.is-active { background: #eef; }',
      '.other-rule { margin: 0; }'
    ].join('\n'));
    await writeFile(join(dir, 'desktop', 'src', 'main.ts'), [
      'export function renderTask(item: { running: boolean }) {',
      '  const cls = item.running ? "task-item is-running" : "task-item";',
      '  return cls;',
      '}',
      'export const VERSION = 1;'
    ].join('\n'));
    await writeFile(join(dir, '.env'), 'SECRET_KEY=should-never-appear\n');
    await writeFile(join(dir, '.codex-tmp', 'cache', 'temp.ts'), 'export const NOISE = "is-running";\n');
    await writeFile(join(dir, 'node_modules', 'pkg', 'index.js'), 'const NOISE2 = "is-running";\n');
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('ReadonlyWorkspace.grep searches directory and single file, skips noise and secrets, and supports regex and contextLines', async () => {
  await withTempWorkspace(async (dir) => {
    const ws = new ReadonlyWorkspace(dir);

    const allHits = await ws.grep({ query: 'is-running', contextLines: 1 });
    assert.equal(allHits.granted, true);
    assert.equal(allHits.matchCount, 2);
    assert.deepEqual(allHits.matches.map((m) => [m.path, m.line]), [
      ['desktop/src/main.ts', 2],
      ['desktop/src/styles.css', 2]
    ]);
    const cssHit = allHits.matches.find((m) => m.path === 'desktop/src/styles.css');
    assert.deepEqual(cssHit.before, ['.task-item { font-size: 13px; color: #666; }']);
    assert.deepEqual(cssHit.after, ['.task-item.is-active { background: #eef; }']);

    const cssOnly = await ws.grep({ query: 'font-size:\\s*1[0-9]px', isRegex: true, glob: '*.css' });
    assert.equal(cssOnly.matchCount, 2);
    assert.ok(cssOnly.matches.every((m) => m.path === 'desktop/src/styles.css'));

    const singleFile = await ws.grep({ query: 'VERSION', path: 'desktop/src/main.ts', caseSensitive: true });
    assert.equal(singleFile.matchCount, 1);
    assert.equal(singleFile.matches[0].line, 5);

    const secretScan = await ws.grep({ query: 'SECRET_KEY' });
    assert.equal(secretScan.matchCount, 0);

    const wideContext = await ws.grep({ query: 'VERSION', path: 'desktop/src/main.ts', contextLines: 6 });
    assert.equal(wideContext.matchCount, 1);
    assert.equal(wideContext.matches[0].before.length, 4);

    const maxContext = await ws.grep({ query: 'VERSION', path: 'desktop/src/main.ts', contextLines: 20 });
    assert.equal(maxContext.matchCount, 1);

    await assert.rejects(() => ws.grep({ query: 'VERSION', contextLines: 21 }), /WORKSPACE_INVALID_QUERY/);
    await assert.rejects(() => ws.grep({ query: 'VERSION', contextLines: -1 }), /WORKSPACE_INVALID_QUERY/);
    await assert.rejects(() => ws.grep({ query: '[invalid', isRegex: true }), /WORKSPACE_INVALID_REGEX/);
    await assert.rejects(() => ws.grep({ query: 'x', path: '../escape' }), /WORKSPACE_INVALID_PATH/);
  });
});

test('ReadonlyWorkspace.find locates files by glob or substring and skips .codex-tmp/node_modules/.env', async () => {
  await withTempWorkspace(async (dir) => {
    const ws = new ReadonlyWorkspace(dir);

    const css = await ws.find({ pattern: '*.css' });
    assert.equal(css.count, 1);
    assert.equal(css.entries[0].path, 'desktop/src/styles.css');

    const bySub = await ws.find({ pattern: 'main' });
    assert.deepEqual(bySub.entries.map((e) => e.path), ['desktop/src/main.ts']);

    const all = await ws.find({});
    assert.ok(!all.entries.some((e) => e.path.includes('.codex-tmp') || e.path.includes('node_modules') || e.path === '.env'));

    const snap = await ws.snapshot();
    assert.ok(!snap.entries.some((e) => e.path.startsWith('.codex-tmp/')));
    assert.ok(snap.omittedDirectories.includes('.codex-tmp'));
  });
});

test('ReadonlyWorkspace.readLines and ToolRegistry workspace.read startLine/endLine return 1-based numbered lines', async () => {
  await withTempWorkspace(async (dir) => {
    const ws = new ReadonlyWorkspace(dir);
    const registry = createReadonlyToolRegistry(ws);

    const slice = await registry.call('workspace.read', {
      path: 'desktop/src/styles.css',
      startLine: 2,
      endLine: 3
    });
    assert.equal(slice.path, 'desktop/src/styles.css');
    assert.equal(slice.totalLines, 4);
    assert.equal(slice.startLine, 2);
    assert.equal(slice.endLine, 3);
    assert.equal(slice.truncated, true);
    assert.equal(slice.content, [
      '2: .task-item.is-running { font-size: 15px; font-weight: 600; }',
      '3: .task-item.is-active { background: #eef; }'
    ].join('\n'));

    // Raw read without startLine/endLine preserves unnumbered raw text
    const raw = await registry.call('workspace.read', { path: 'desktop/src/styles.css' });
    assert.equal(raw.startLine, undefined);
    assert.ok(raw.content.startsWith('.task-item {'));

    const grepRes = await registry.call('workspace.grep', { query: 'is-active' });
    assert.equal(grepRes.matchCount, 1);
    const findRes = await registry.call('workspace.find', { pattern: 'styles.css' });
    assert.equal(findRes.count, 1);

    await assert.rejects(() => ws.readLines('desktop/src/styles.css', 4, 2), /WORKSPACE_INVALID_READ_RANGE/);
  });
});

test('READONLY_WORKSPACE_TOOLS and READONLY_FAST_PATH_TOOLS allow workspace.grep and workspace.find', () => {
  for (const name of ['workspace.grep', 'workspace.find', 'kernel.workspace_grep', 'kernel.workspace_find']) {
    assert.equal(READONLY_WORKSPACE_TOOLS.includes(name), true);
    assert.equal(READONLY_FAST_PATH_TOOLS.has(name), true);
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_READONLY, name, { readOnly: true }), true);
  }
});

test('different findText misses on the same file do not prematurely trigger REPEATED_SAME_CONTENT_LIMIT conclusion', async () => {
  const calls = [
    { name: 'workspace.read', arguments: { path: 'desktop/src/styles.css', findText: 'miss-1' } },
    { name: 'workspace.read', arguments: { path: 'desktop/src/styles.css', findText: 'miss-2' } },
    { name: 'workspace.read', arguments: { path: 'desktop/src/styles.css', findText: 'miss-3' } },
    { name: 'workspace.read', arguments: { path: 'desktop/src/styles.css', findText: 'hit-4' } }
  ];
  let round = 0;
  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace.read',
    description: 'Read fixture.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, findText: { type: 'string' } },
      required: ['path'],
      additionalProperties: false
    },
    handler: ({ path, findText }) => findText === 'hit-4'
      ? { path, digest: 'sha256:abc', content: 'found hit-4', found: true, offsetChars: 10, truncated: false }
      : { path, digest: 'sha256:abc', content: '', found: false, offsetChars: 500, truncated: false }
  });
  const root = new Context();
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => {
    ctx.provide('modelProvider', {
      provider: 'fixture',
      protocol: 'fixture',
      model: 'fixture-model',
      async *stream() {
        const call = calls[round];
        round += 1;
        if (!call) {
          yield { type: 'text-delta', text: 'verified hit-4' };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        yield { type: 'tool-call', id: `call-${round}`, name: call.name, arguments: JSON.stringify(call.arguments) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }
    });
  }, 'fixture-provider'));
  await root.plugin(taskRunnerPlugin);

  try {
    const result = await root.taskRunner.run({
      prompt: 'find hit-4 in styles.css',
      workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] }
    });
    assert.equal(result.toolCallCount, 4);
    assert.equal(result.text, 'verified hit-4');
  } finally {
    await root.fiber.dispose();
  }
});
