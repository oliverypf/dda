import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { resolveWorkspaceImportPath, classifySymbolOccurrencesInContent } from '../src/code-structure.mjs';
import { applyTextPatch, unifiedTextDiff } from '../src/text-patch.mjs';
import { checkEditedFileSyntax } from '../src/code-syntax-check.mjs';
import { applyCodingPlanUpdate, buildCodingPlanToolSchema, formatCodingPlanForContext } from '../src/coding-plan-tool.mjs';
import { createContextCompactor } from '../src/context-compaction.mjs';
import { executorSystemInstruction } from '../src/access-mode-instructions.mjs';
import { isSoftwareEngineeringPrompt, resolveRoleWorkflows, softwareEngineeringPluginManifest } from '../src/role-workflows.mjs';
import { classifyDeepThinkingTask, shouldTriggerStrongEscalation, taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { createToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';

test('workspace.impact resolves JS/TS/Python reverse dependencies, symbol refs, and relatedTests', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-impact-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, 'src/pkg'), { recursive: true });
  await mkdir(join(root, 'test'), { recursive: true });

  await writeFile(join(root, 'src/core.ts'), [
    'export function computeTotal(items) {',
    '  return items.reduce((a, b) => a + b, 0);',
    '}',
    'export const TAX_RATE = 0.1;',
    ''
  ].join('\n'), 'utf8');
  await writeFile(join(root, 'src/service.ts'), [
    "import { computeTotal } from './core.js';",
    '// computeTotal comment should be ignored',
    'export function checkout(items) {',
    '  return computeTotal(items);',
    '}',
    ''
  ].join('\n'), 'utf8');
  await writeFile(join(root, 'test/core.test.ts'), [
    "import { computeTotal } from '../src/core.js';",
    'const value = computeTotal([1, 2]);',
    'void value;',
    ''
  ].join('\n'), 'utf8');
  await writeFile(join(root, 'src/pkg/__init__.py'), '', 'utf8');
  await writeFile(join(root, 'src/pkg/helpers.py'), 'def calc():\n    return 1\n', 'utf8');
  await writeFile(join(root, 'src/pkg/main.py'), 'from .helpers import calc\n', 'utf8');

  const candidates = new Set(['src/core.ts', 'src/service.ts', 'test/core.test.ts', 'src/pkg/__init__.py', 'src/pkg/helpers.py', 'src/pkg/main.py']);
  assert.equal(resolveWorkspaceImportPath('src/service.ts', './core.js', candidates), 'src/core.ts');
  assert.equal(resolveWorkspaceImportPath('src/pkg/main.py', '.helpers', candidates), 'src/pkg/helpers.py');
  assert.equal(resolveWorkspaceImportPath('src/service.ts', '../../etc/passwd', candidates), undefined);

  const hits = classifySymbolOccurrencesInContent(
    "import { computeTotal } from './core.js';\n// computeTotal\nexport function run() { return computeTotal(); }\n",
    'computeTotal',
    'src/service.ts'
  );
  assert.deepEqual(hits.map((h) => h.kind), ['import', 'call_or_ref']);

  const workspace = new ReadonlyWorkspace(root);
  const impact = await workspace.impact({ path: 'src/core.ts', symbol: 'computeTotal' });
  assert.deepEqual(impact.exportedSymbols.map((s) => s.name), ['computeTotal', 'TAX_RATE']);
  const importerPaths = impact.importers.map((item) => item.path);
  assert.ok(importerPaths.includes('src/service.ts'));
  assert.ok(importerPaths.includes('test/core.test.ts'));
  assert.ok(impact.references.length >= 2);
  assert.ok(impact.references.every((ref) => !('isTest' in ref)));
  assert.equal(impact.relatedTests[0].path, 'test/core.test.ts');
  assert.equal(impact.relatedTests[0].reason, 'imports_target');

  await assert.rejects(() => workspace.impact({ path: '../outside.ts' }));
  await assert.rejects(() => workspace.impact({ path: 'src/missing.ts' }));
});

test('applyTextPatch validates multi-hunk patches atomically and unifiedTextDiff emits multiple hunks', () => {
  const before = Array.from({ length: 24 }, (_, idx) => `line ${idx + 1}`).join('\n') + '\n';

  // Both failing hunks are reported together without mutating the file
  assert.throws(
    () => applyTextPatch(before, [
      { oldText: 'missing alpha', newText: 'beta' },
      { oldText: 'missing gamma', newText: 'delta' }
    ]),
    (err) => {
      assert.equal(err.code, 'PATCH_MATCH_COUNT');
      assert.ok(Array.isArray(err.details?.failedReplacements));
      assert.equal(err.details.failedReplacements.length, 2);
      assert.equal(err.details.failedReplacements[0].replacementIndex, 0);
      assert.equal(err.details.failedReplacements[1].replacementIndex, 1);
      return true;
    }
  );

  // Overlapping replacements are rejected cleanly
  assert.throws(
    () => applyTextPatch(before, [
      { oldText: 'line 3\nline 4', newText: 'A' },
      { oldText: 'line 4\nline 5', newText: 'B' }
    ]),
    (err) => err.code === 'PATCH_OVERLAPPING_REPLACEMENTS'
  );

  const after = applyTextPatch(before, [
    { oldText: 'line 2\n', newText: 'line TWO\n' },
    { oldText: 'line 22\n', newText: 'line TWENTY-TWO\n' }
  ]);
  const diff = unifiedTextDiff(before, after, 'demo.txt');
  const hunkHeaders = diff.split('\n').filter((line) => line.startsWith('@@ '));
  assert.equal(hunkHeaders.length, 2);
  assert.match(diff, /-line 2\n\+line TWO/u);
  assert.match(diff, /-line 22\n\+line TWENTY-TWO/u);
});

test('checkEditedFileSyntax validates TS/TSX/ArkTS, JSON5, Rust, Go, Python, and conflict markers', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-syntax-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const cases = [
    ['ok.ts', 'export const fn = (a: number) => `val=${ { x: a / 2 } }`;\nexport const re = /a{1,2}\\/b/g;\n', false],
    ['bad.ts', 'export const fn = (a: number) => {\n  return [1, 2;\n};\n', true],
    ['ok.tsx', 'export function View() { return <Box attr="1" />; }\n', false],
    ['ok.ets', '@Entry\n@Component\nstruct Index { build() { Text(`hi ${1 + 2}`) } }\n', false],
    ['ok.json5', '{\n  // comment\n  unquotedKey: \'ok\',\n  trailing: [1, 2,],\n}\n', false],
    ['bad.jsonc', '{\n  "a": [1, 2, }\n', true],
    ['ok.rs', '/* outer /* nested */ end */\nfn greet<\'a>(s: &\'a str) -> &\'a str { let _r = r#"{"#; let _c = \'}\'; s }\n', false],
    ['bad.rs', 'fn broken() { let v = vec![1, 2; }\n', true],
    ['ok.go', 'package main\nfunc main() { s := `{unclosed`; r := \'}\'; _ = s; _ = r }\n', false],
    ['bad.go', 'package main\nfunc main() { x := []int{1, 2) }\n', true],
    ['ok.py', 'def f():\n    s = """{unclosed"""\n    # } comment\n    return [1, 2]\n', false],
    ['bad.py', 'def f():\n    return (1 + 2]\n', true],
    ['conflict.ts', '<<<<<<< HEAD\nexport const x = 1;\n=======\nexport const x = 2;\n>>>>>>> main\n', true],
    ['notes.md', '<<<<<<< HEAD\nexample conflict in markdown\n=======\nother\n>>>>>>> main\n', false]
  ];

  for (const [name, content, expectWarning] of cases) {
    const filePath = join(root, name);
    await writeFile(filePath, content, 'utf8');
    const warning = await checkEditedFileSyntax(filePath, content);
    if (expectWarning) {
      assert.ok(warning && typeof warning === 'object' && typeof warning.message === 'string' && warning.message.length > 0, `expected warning for ${name}`);
    } else {
      assert.equal(warning, undefined, `unexpected warning for ${name}: ${JSON.stringify(warning)}`);
    }
  }
});

test('task.plan supports focus/verification/replanIf/files and survives context compaction alongside workspace.impact', () => {
  const schema = buildCodingPlanToolSchema();
  assert.ok(schema.parameters.properties.focus);
  assert.ok(schema.parameters.properties.verification);
  assert.ok(schema.parameters.properties.replanIf);
  assert.ok(schema.parameters.properties.steps.items.properties.files);

  const plan = applyCodingPlanUpdate({
    currentFocus: 'Refactoring parser',
    verify: 'node --test parser.test.mjs',
    replan_if: 'AST contract changes',
    steps: [
      { title: 'Map callers', status: 'done', files: ['src/parser.ts'] },
      { title: 'Apply patch', status: 'in_progress', files: ['src/parser.ts', 'test/parser.test.mjs'] }
    ]
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.focus, 'Refactoring parser');
  assert.equal(plan.verification, 'node --test parser.test.mjs');
  assert.equal(plan.replanIf, 'AST contract changes');
  assert.deepEqual(plan.steps[0].files, ['src/parser.ts']);
  assert.match(plan.summary, /focus: Refactoring parser/u);

  const ctxLine = formatCodingPlanForContext(plan);
  assert.match(ctxLine, /focus: Refactoring parser/u);
  assert.match(ctxLine, /verify: node --test parser\.test\.mjs/u);
  assert.match(ctxLine, /replanIf: AST contract changes/u);

  const compactor = createContextCompactor();
  const messages = [
    createUserMessage({ content: [{ type: 'text', text: 'System' }], source: { kind: 'user' } }),
    createUserMessage({ content: [{ type: 'text', text: 'Refactor parser safely' }], source: { kind: 'user' } }),
    createAssistantMessage({
      content: [
        { type: 'tool-call', id: 'c1', name: 'workspace.impact', arguments: JSON.stringify({ path: 'src/parser.ts', symbol: 'parse' }) },
        { type: 'tool-call', id: 'c2', name: 'task.plan', arguments: JSON.stringify({ focus: 'Refactoring parser', verification: 'npm test', steps: plan.steps }) }
      ],
      source: { provider: 'mock', model: 'mock' }
    }),
    createToolResultMessage({
      callId: 'c1',
      isError: false,
      content: [{
        type: 'text',
        text: JSON.stringify({
          path: 'src/parser.ts',
          symbol: 'parse',
          importerCount: 2,
          referenceCount: 1,
          importers: ['src/index.ts', 'test/parser.test.ts'],
          references: [{ path: 'src/index.ts', line: 3, kind: 'call_or_ref', excerpt: 'parse()' }],
          relatedTests: [{ path: 'test/parser.test.ts', score: 16, reasons: ['imports_target', 'name_match'] }]
        })
      }]
    }),
    createToolResultMessage({
      callId: 'c2',
      isError: false,
      content: [{ type: 'text', text: JSON.stringify(plan) }]
    }),
    ...Array.from({ length: 12 }, (_, idx) => createAssistantMessage({
      content: [{ type: 'text', text: `padding ${idx} ${'x'.repeat(200)}` }],
      source: { provider: 'mock', model: 'mock' }
    }))
  ];
  const compacted = compactor.compact(messages, { emergency: true });
  assert.equal(compacted.compacted, true);
  const summaryText = messages.map((m) => m.content?.map((b) => b.text ?? '').join('') ?? '').join('\n');
  assert.match(summaryText, /impact src\/parser\.ts symbol=parse: 2 importers, 1 refs, tests=\[test\/parser\.test\.ts\]/u);
  assert.match(summaryText, /focus: Refactoring parser/u);
});

test('task-runner triggers HOST_SYNTAX_VERIFICATION_REQUIRED and HOST_POST_EDIT_VERIFICATION_REQUIRED once', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-verify-gates-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/syntax.ts'), 'export const a = 1;\n', 'utf8');

  const registry = createToolRegistry({ allowSideEffects: true });
  let patchCount = 0;
  let testRuns = 0;
  registry.register({
    name: 'file.patch',
    description: 'mock patch',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        replacements: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              oldText: { type: 'string' },
              newText: { type: 'string' }
            },
            required: ['oldText', 'newText'],
            additionalProperties: false
          }
        }
      },
      required: ['path', 'replacements'],
      additionalProperties: false
    },
    readOnly: false,
    handler: async ({ path }) => {
      patchCount += 1;
      if (path === 'src/syntax.ts' && patchCount === 1) {
        return {
          ok: true,
          path,
          syntaxWarning: { language: 'typescript', line: 1, column: 1, message: 'Unclosed "{"' }
        };
      }
      return { ok: true, path };
    }
  });
  registry.register({
    name: 'test.execute',
    description: 'mock test',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } }
      },
      required: ['command', 'args'],
      additionalProperties: false
    },
    readOnly: true,
    handler: async () => {
      testRuns += 1;
      return { ok: true, exitCode: 0, stdout: 'pass 1\nfail 0\n' };
    }
  });

  const events = [];
  const seenPrompts = [];
  let turn = 0;
  const mockProvider = {
    provider: 'mock',
    protocol: 'deepseek-harness',
    model: 'deepseek-v4',
    async *stream({ messages }) {
      turn += 1;
      seenPrompts.push(messages.map((m) => m.content?.map((b) => b.text ?? '').join('') ?? '').join('\n'));
      if (turn === 1) {
        yield { type: 'tool-call', index: 0, id: 't1', name: 'task.plan', arguments: JSON.stringify({ verification: 'node --test src/syntax.test.mjs', steps: [{ title: 'Patch', status: 'in_progress' }] }) };
        yield { type: 'tool-call', index: 1, id: 't2', name: 'file.patch', arguments: JSON.stringify({ path: 'src/syntax.ts', replacements: [{ oldText: 'a', newText: 'b' }] }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      if (turn === 2) {
        yield { type: 'text-delta', text: 'Attempt premature finish with syntaxWarning.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      if (turn === 3) {
        yield { type: 'tool-call', index: 0, id: 't3', name: 'file.patch', arguments: JSON.stringify({ path: 'src/syntax.ts', replacements: [{ oldText: 'b', newText: 'c' }] }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      if (turn === 4) {
        yield { type: 'text-delta', text: 'Attempt premature finish before test.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      if (turn === 5) {
        yield { type: 'tool-call', index: 0, id: 't4', name: 'test.execute', arguments: JSON.stringify({ command: 'node', args: ['--test'] }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'text-delta', text: 'All fixed and verified.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(toolRegistryPlugin(registry));
  await ctx.plugin(cordisPlugin((c) => c.provide('modelProvider', mockProvider), 'verify-gates-fixture'));
  await ctx.plugin(taskRunnerPlugin);

  const result = await ctx.taskRunner.run({
    workspace: {
      granted: true,
      root,
      rootLabel: 'fixture',
      snapshotDigest: 'sha256:snap',
      entries: [{ path: 'src/syntax.ts', kind: 'file', sizeBytes: 20 }],
      sections: []
    },
    prompt: 'Fix src/syntax.ts and verify',
    mode: 'CONTROLLED',
    onToolCall: async () => ({ allow: true }),
    onEvent: async (ev) => { events.push(ev.kind); },
    maxToolRounds: 8
  });

  assert.equal(result.text, 'All fixed and verified.');
  assert.equal(testRuns, 1);
  assert.ok(seenPrompts[2].includes('HOST_SYNTAX_VERIFICATION_REQUIRED'));
  assert.ok(seenPrompts[4].includes('HOST_POST_EDIT_VERIFICATION_REQUIRED'));
  assert.ok(seenPrompts[4].includes('node --test src/syntax.test.mjs'));
  assert.ok(events.includes('harness.syntax_verification_continued'));
  assert.ok(events.includes('harness.post_edit_verification_continued'));
});

test('full-profile instructions, advisor escalation gating, and software-engineering routing align', () => {
  assert.equal(
    shouldTriggerStrongEscalation({ compactProfile: false, hasResolver: true, failedRetestStreak: 3, env: {} }),
    null
  );
  assert.equal(
    shouldTriggerStrongEscalation({
      compactProfile: false,
      hasDistinctReasoningAdvisor: true,
      hasResolver: true,
      failedRetestStreak: 3,
      env: {}
    }),
    'FAILED_RETEST_STREAK'
  );
  assert.equal(
    shouldTriggerStrongEscalation({
      compactProfile: false,
      hasDistinctReasoningAdvisor: true,
      hasResolver: true,
      consecutivePatchMismatchRounds: 4,
      env: {}
    }),
    'REPEATED_PATCH_MISMATCH'
  );

  const fullPrompt = executorSystemInstruction('WORKSPACE', { profile: 'full', prompt: '实现一个工具并补齐单测' });
  assert.match(fullPrompt, /workspace\.impact/u);
  assert.match(fullPrompt, /task\.plan/u);
  assert.match(fullPrompt, /syntaxWarning/u);
  assert.match(fullPrompt, /workspace\.git_diff/u);

  const readonlyPrompt = executorSystemInstruction('WORKSPACE', { profile: 'readonly', prompt: '分析架构' });
  assert.doesNotMatch(readonlyPrompt, /Software engineering execution discipline:/u);

  const queryPrompt = executorSystemInstruction('WORKSPACE', { profile: 'query', prompt: 'hello' });
  assert.doesNotMatch(queryPrompt, /Software engineering execution discipline:/u);

  const compactFull = executorSystemInstruction('WORKSPACE', { profile: 'full', compact: true, prompt: '实现工具' });
  assert.match(compactFull, /workspace\.impact/u);

  assert.equal(isSoftwareEngineeringPrompt('dda的工程能力不如antigravity，提升它'), true);
  assert.equal(isSoftwareEngineeringPrompt('实现一个新的 API 工具并补齐测试'), true);
  assert.equal(isSoftwareEngineeringPrompt('检查 README.md 是否有拼写错误'), false);
  assert.equal(isSoftwareEngineeringPrompt('只读查看 src/app.ts'), false);
  assert.equal(isSoftwareEngineeringPrompt('提交并推送代码'), false);

  const deep = classifyDeepThinkingTask({ prompt: 'dda的工程能力不如antigravity，提升它' });
  assert.equal(deep.deepThinking, true);

  const resolved = resolveRoleWorkflows({
    prompt: 'dda的工程能力不如antigravity，提升它',
    manifests: [softwareEngineeringPluginManifest()]
  });
  assert.ok(resolved.executor?.refs?.includes('coding-workflows:software-engineering'));
  assert.match(resolved.executor?.instructions ?? '', /workspace\.impact/u);
});
