import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { checkEditedFileSyntax } from '../src/code-syntax-check.mjs';
import { registerExecutorTools } from '../src/controlled-tools.mjs';
import { createToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { applyTextPatch, TextPatchError, textDigest } from '../src/text-patch.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { createReadonlyToolRegistry } from '../src/tool-registry.mjs';
import { RepairRetest } from '../src/repair-retest.mjs';
import { renderTaskContext } from '../src/task-context.mjs';
import { COMPACTION_MARKER, createContextCompactor } from '../src/context-compaction.mjs';
import {
  classifyDeepThinkingTask,
  normalizeModelToolArguments,
  resolveRoundReasoningEffort,
  taskRunnerPlugin
} from '../src/plugins/task-runner.mjs';
import { resolveRoleWorkflows, softwareEngineeringPluginManifest } from '../src/role-workflows.mjs';
import { listBuiltinSkills } from '../src/skill-tools.mjs';
import { readonlyFastPathDecision } from '../src/decision/readonly-fast-path.mjs';
import { proposedToolDecisionClaim } from '../src/decision/evidence-claim.mjs';

test('Step 1: checkEditedFileSyntax detects JS/MJS/JSON syntax errors and skips valid or JSX .js', () => {
  const badMjs = checkEditedFileSyntax('src/app.mjs', 'export const a = 1;\nexport const b = (\n');
  assert.equal(badMjs?.language, 'javascript');
  assert.ok(badMjs?.line >= 2);
  assert.ok(Number.isInteger(badMjs?.column) && badMjs.column >= 1);
  assert.ok(badMjs?.message?.length > 0);

  const badJson = checkEditedFileSyntax('config.json', '{\n  "ok": true,\n  "bad": \n}');
  assert.equal(badJson?.language, 'json');
  assert.ok(badJson?.line >= 3);
  assert.ok(badJson?.message?.length > 0);

  assert.equal(checkEditedFileSyntax('src/valid.mjs', 'export const add = (a, b) => a + b;\n'), undefined);
  assert.equal(checkEditedFileSyntax('src/valid.cjs', 'module.exports = { ok: true };\n'), undefined);
  assert.equal(checkEditedFileSyntax('src/valid.json', JSON.stringify({ ok: true }, null, 2)), undefined);
  assert.equal(checkEditedFileSyntax('src/view.js', 'export const View = () => <div className="x">hi</div>;\n'), undefined);
  assert.equal(checkEditedFileSyntax('README.md', '# not js {{{'), undefined);
});

test('Step 1: file.write and file.patch attach optional syntaxWarning on invalid JS/JSON output', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-syntax-warn-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = new Map();
  const makeWorkspace = () => ({
    root,
    async read(path) {
      if (!files.has(path)) throw new Error(`WORKSPACE_NOT_FOUND:${path}`);
      const content = files.get(path);
      return { path, content, digest: textDigest(content), sizeBytes: Buffer.byteLength(content, 'utf8'), truncated: false };
    }
  });
  const executor = {
    async shell() {
      return { ok: true, timedOut: false, aborted: false, truncated: false, stdout: '', stderr: '', action: 'shell', cwd: root, exitCode: 0 };
    },
    async test() {
      return { ok: true, timedOut: false, aborted: false, truncated: false, stdout: '', stderr: '', action: 'test', cwd: root, exitCode: 0 };
    },
    async writeFile({ path, content }) {
      files.set(path, content);
      return { ok: true, action: 'write_file', path, bytesWritten: Buffer.byteLength(content, 'utf8'), contentDigest: textDigest(content), lease: null };
    }
  };
  const registry = createToolRegistry({ allowSideEffects: true });
  registerExecutorTools(registry, executor, {
    workspace: makeWorkspace(),
    leaseProvider: async () => ({ id: 'lease-1' })
  });

  const badWrite = await registry.invoke('file.write', {
    path: 'broken.mjs',
    content: 'export function f() {\n  return 1;\n',
    expectedDigest: null
  });
  assert.equal(badWrite.ok, true);
  assert.equal(badWrite.syntaxWarning?.language, 'javascript');
  assert.ok(badWrite.syntaxWarning?.line >= 1);

  const goodWrite = await registry.invoke('file.write', {
    path: 'ok.mjs',
    content: 'export const x = 1;\n',
    expectedDigest: null
  });
  assert.equal(goodWrite.ok, true);
  assert.equal(goodWrite.syntaxWarning, undefined);

  const badPatch = await registry.invoke('file.patch', {
    path: 'ok.mjs',
    replacements: [{ oldText: 'export const x = 1;', newText: 'export const x = {' }]
  });
  assert.equal(badPatch.ok, true);
  assert.equal(badPatch.syntaxWarning?.language, 'javascript');
  assert.ok(badPatch.syntaxWarning?.line >= 1);
});

test('Step 2: applyTextPatch strips copied gutters and matches unique trailing spaces while preserving indentation drift error', () => {
  const src = 'function demo() {\n  const alpha = 1;  \n  return alpha;\n}\n';

  // Pipe gutter (even single line)
  const pipePatched = applyTextPatch(src, [{
    oldText: '3|   return alpha;',
    newText: '3|   return alpha + 1;'
  }]);
  assert.match(pipePatched, /return alpha \+ 1;/);

  // Colon gutter (2+ consecutive integers)
  const colonPatched = applyTextPatch(src, [{
    oldText: '2:   const alpha = 1;  \n3:   return alpha;',
    newText: '2:   const alpha = 2;\n3:   return alpha;'
  }]);
  assert.match(colonPatched, /const alpha = 2;/);

  // Single-line colon prefix is NOT stripped as a gutter
  const objSrc = 'const label = "one";\n';
  assert.throws(
    () => applyTextPatch(objSrc, [{ oldText: '1: const label = "one";', newText: 'const label = "two";' }]),
    (err) => err instanceof TextPatchError && err.code === 'PATCH_MATCH_COUNT'
  );

  // Trailing whitespace tolerance when strictly unique
  const trailPatched = applyTextPatch(src, [{
    oldText: '  const alpha = 1;\n  return alpha;',
    newText: '  const alpha = 9;\n  return alpha;'
  }]);
  assert.match(trailPatched, /const alpha = 9;/);

  // Ambiguous trailing whitespace must fail closed
  const dupSrc = 'const a = 1;  \nconst a = 1; \n';
  assert.throws(
    () => applyTextPatch(dupSrc, [{ oldText: 'const a = 1;', newText: 'const a = 2;' }]),
    (err) => err instanceof TextPatchError && err.code === 'PATCH_MATCH_COUNT'
  );

  // 2-space vs 4-space leading indentation drift MUST still throw with nearestMatches
  const indentSrc = 'function test() {\n  const x = 1;\n  return x;\n}\n';
  assert.throws(
    () => applyTextPatch(indentSrc, [{ oldText: '    const x = 1;\n    return x;', newText: '    const x = 2;\n    return x;' }]),
    (err) => err instanceof TextPatchError && err.code === 'PATCH_MATCH_COUNT' && Array.isArray(err.details?.nearestMatches) && err.details.nearestMatches.length > 0
  );
});

test('Step 2: normalizeModelToolArguments normalizes file.patch, file.write, workspace.symbols, and workspace.read_many aliases', () => {
  const hoisted = normalizeModelToolArguments('file.patch', {
    file_path: 'src/a.mjs',
    digest: 'sha256:' + 'a'.repeat(64),
    old_string: 'old()',
    new_string: 'new()',
    expected_count: 2
  });
  assert.deepEqual(hoisted.args, {
    path: 'src/a.mjs',
    expectedDigest: 'sha256:' + 'a'.repeat(64),
    replacements: [{ oldText: 'old()', newText: 'new()', expectedCount: 2 }]
  });

  const editsMapped = normalizeModelToolArguments('file.patch', {
    targetFile: 'src/b.mjs',
    edits: [{ search: 'foo', replacement: 'bar' }]
  });
  assert.deepEqual(editsMapped.args, {
    path: 'src/b.mjs',
    replacements: [{ oldText: 'foo', newText: 'bar' }]
  });

  const writeMapped = normalizeModelToolArguments('file.write', {
    filePath: 'src/c.mjs',
    contents: 'export const c = 1;\n',
    expected_digest: null
  });
  assert.deepEqual(writeMapped.args, {
    path: 'src/c.mjs',
    content: 'export const c = 1;\n',
    expectedDigest: null
  });

  const symMapped = normalizeModelToolArguments('workspace.symbols', {
    symbol: 'computeTotal',
    limit: 20
  });
  assert.deepEqual(symMapped.args, { query: 'computeTotal', maxSymbols: 20 });

  const readManyMapped = normalizeModelToolArguments('workspace.read_many', {
    ranges: [{ file_path: 'src/a.mjs', start_line: 2, end_line: 5, max_chars: 500 }]
  });
  assert.deepEqual(readManyMapped.args, {
    items: [{ path: 'src/a.mjs', startLine: 2, endLine: 5, maxChars: 500 }]
  });
});

test('Step 3: workspace.symbols searches across repo with ranking and excludes .env; workspace.read_many supports line-ranged items', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-symbols-readmany-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, 'test'), { recursive: true });
  await writeFile(join(root, '.env'), 'export function calcScore() { return 999; }\n', 'utf8');
  await writeFile(join(root, 'src', 'core.mjs'), [
    'export function calcScore(x) {',
    '  return x * 2;',
    '}',
    'export function calcScoreExtended(x) {',
    '  return calcScore(x) + 1;',
    '}'
  ].join('\n'), 'utf8');
  await writeFile(join(root, 'test', 'core.test.mjs'), [
    'function calcScore() { return 0; }'
  ].join('\n'), 'utf8');

  const workspace = new ReadonlyWorkspace(root);
  const registry = createReadonlyToolRegistry(workspace);

  const searchRes = await registry.invoke('workspace.symbols', { query: 'calcScore' });
  assert.equal(searchRes.granted, true);
  assert.equal(searchRes.mode, 'workspace_search');
  assert.equal(searchRes.symbols[0].path, 'src/core.mjs');
  assert.equal(searchRes.symbols[0].name, 'calcScore');
  assert.equal(searchRes.symbols[0].exported, true);
  assert.ok(!searchRes.symbols.some((s) => s.path === '.env'));

  const fileRes = await registry.invoke('workspace.symbols', { path: 'src/core.mjs', kind: 'function', query: 'Extended' });
  assert.equal(fileRes.mode, 'file');
  assert.equal(fileRes.symbolCount, 1);
  assert.equal(fileRes.symbols[0].name, 'calcScoreExtended');

  const readItems = await registry.invoke('workspace.read_many', {
    items: [
      { path: 'src/core.mjs', startLine: 1, endLine: 3 },
      { path: 'test/core.test.mjs', startLine: 1, endLine: 1 }
    ]
  });
  assert.equal(readItems.ok, true);
  assert.equal(readItems.succeededCount, 2);
  assert.equal(readItems.files[0].startLine, 1);
  assert.equal(readItems.files[0].endLine, 3);
  assert.match(readItems.files[0].content, /^1: export function calcScore/m);

  // Fast path admits workspace.symbols and workspace.read_many with items
  const symGate = readonlyFastPathDecision({
    enabled: true,
    name: 'workspace.symbols',
    registered: true,
    toolReadOnly: true,
    request: { query: 'calcScore' },
    proposedInputClaim: proposedToolDecisionClaim('workspace.symbols', { query: 'calcScore' })
  });
  assert.equal(symGate?.decision, 'ALLOW');

  const batchGate = readonlyFastPathDecision({
    enabled: true,
    name: 'workspace.read_many',
    registered: true,
    toolReadOnly: true,
    request: { items: [{ path: 'src/core.mjs', startLine: 1, endLine: 3 }] },
    proposedInputClaim: proposedToolDecisionClaim('workspace.read_many', { items: [{ path: 'src/core.mjs', startLine: 1, endLine: 3 }] })
  });
  assert.equal(batchGate?.decision, 'ALLOW');
});

test('Step 4: RepairRetest handles runtime/compiler diagnostics and post-edit BUILD/CHECK receipts', () => {
  const cases = [
    {
      name: 'Node TypeError',
      kind: 'TEST',
      stderr: 'TypeError: Cannot read properties of undefined (reading \'id\')\n    at handle (/repo/src/handler.mjs:42:9)\n',
      expectedFile: '/repo/src/handler.mjs',
      expectedLine: 42
    },
    {
      name: 'Node SyntaxError with header above',
      kind: 'CHECK',
      stderr: 'file:///repo/src/bad.mjs:14\nexport const x = (\n                  ^\nSyntaxError: Unexpected end of input\n',
      expectedFile: 'file:///repo/src/bad.mjs',
      expectedLine: 14
    },
    {
      name: 'TypeScript TS2345',
      kind: 'CHECK',
      stdout: 'src/app.ts(18,5): error TS2345: Argument of type \'string\' is not assignable to parameter of type \'number\'.\n',
      expectedFile: 'src/app.ts',
      expectedLine: 18
    },
    {
      name: 'Rust error[E0308]',
      kind: 'BUILD',
      stderr: 'error[E0308]: mismatched types\n  --> src/lib.rs:27:12\n   |\n27 |     return "x";\n',
      expectedFile: 'src/lib.rs',
      expectedLine: 27
    },
    {
      name: 'Python TypeError',
      kind: 'TEST',
      stderr: 'Traceback (most recent call last):\n  File "pkg/calc.py", line 11, in run\n    return a + b\nTypeError: unsupported operand type(s)\n',
      expectedFile: 'pkg/calc.py',
      expectedLine: 11
    },
    {
      name: 'ArkTS Hvigor error',
      kind: 'BUILD',
      stderr: 'ERROR File: entry/src/main/ets/pages/Index.ets:88:12\n Property \'foo\' does not exist.\n',
      expectedFile: 'entry/src/main/ets/pages/Index.ets',
      expectedLine: 88
    }
  ];

  for (const tc of cases) {
    const repair = new RepairRetest({ root: '/repo' });
    // Pre-edit BUILD/CHECK must not arm RepairRetest
    if (tc.kind !== 'TEST') {
      const pre = repair.observeTest(
        { kind: tc.kind, invocationKey: 'k1', command: 'tsc', args: [], cwd: '.', exitCode: 1 },
        { ok: false, stdout: tc.stdout ?? '', stderr: tc.stderr ?? '' }
      );
      assert.equal(pre, undefined, `${tc.name} pre-edit should be ignored`);
    }
    repair.observeEdit('file.patch', { path: 'src/a.ts', beforeDigest: 'sha256:1', afterDigest: 'sha256:2', diff: '-a\n+b' });
    const state = repair.observeTest(
      { kind: tc.kind, invocationKey: 'k1', command: 'cmd', args: [], cwd: '.', exitCode: 1 },
      { ok: false, stdout: tc.stdout ?? '', stderr: tc.stderr ?? '' }
    );
    assert.equal(state, 'failed_after_edit', tc.name);
    const pending = repair.pending.get('k1');
    assert.equal(pending?.frame?.file, tc.expectedFile, tc.name);
    assert.equal(pending?.frame?.line, tc.expectedLine, tc.name);
    assert.equal(repair.continueAfterDraft(), true, tc.name);
    const cleared = repair.observeTest(
      { kind: tc.kind, invocationKey: 'k1', command: 'cmd', args: [], cwd: '.', exitCode: 0 },
      { ok: true, stdout: '', stderr: '' }
    );
    assert.equal(cleared, 'target_passed', tc.name);
    assert.equal(repair.pending.size, 0, tc.name);
  }
});

test('Step 5: task.plan executes in taskRunner, renders in HOST_TASK_CONTEXT, and survives compaction', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-task-plan-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'a.mjs'), 'export const a = 1;\n', 'utf8');

  const registry = createToolRegistry({ allowSideEffects: true });
  registry.register({
    name: 'file.patch',
    description: 'Patch file',
    readOnly: false,
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, replacements: { type: 'array', items: { type: 'object', properties: { oldText: { type: 'string' }, newText: { type: 'string' } }, required: ['oldText', 'newText'], additionalProperties: false } } }, required: ['path', 'replacements'], additionalProperties: false },
    handler: async () => ({ ok: true, path: 'a.mjs', beforeDigest: 'sha256:1', afterDigest: 'sha256:2', diff: '-1\n+2', bytesWritten: 19, contentDigest: 'sha256:2' })
  });

  const events = [];
  let seenPlanTool = false;
  let callCount = 0;

  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(toolRegistryPlugin(registry));
  await ctx.plugin(cordisPlugin((c) => c.provide('modelProvider', {
    provider: 'test',
    protocol: 'deepseek-harness',
    model: 'deepseek-v4',
    async *stream({ tools }) {
      callCount += 1;
      if (callCount === 1) {
        seenPlanTool = tools.some((tool) => tool.name === 'task.plan');
        yield {
          type: 'tool-call',
          id: 'call-plan-1',
          name: 'task.plan',
          arguments: JSON.stringify({
            steps: [
              { title: 'Inspect module', status: 'completed' },
              { title: 'Patch module', status: 'active' },
              { title: 'Run tests', status: 'todo' }
            ]
          })
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'text-delta', text: 'Plan tracked and finished.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }), 'plan-fixture'));
  await ctx.plugin(taskRunnerPlugin);

  const result = await ctx.taskRunner.run({
    prompt: 'Refactor module a.mjs cleanly',
    workspace: {
      granted: true,
      root,
      rootLabel: 'fixture',
      snapshotDigest: 'sha256:snap',
      entries: [{ path: 'a.mjs', kind: 'file', sizeBytes: 19 }],
      sections: []
    },
    mode: 'CONTROLLED',
    onEvent: async (ev) => { events.push(ev); },
    maxToolRounds: 4
  });

  assert.equal(seenPlanTool, true);
  assert.equal(result.text, 'Plan tracked and finished.');
  const planEvent = events.find((ev) => ev.kind === 'tool.result' && ev.name === 'task.plan');
  assert.equal(planEvent?.ok, true);
  assert.deepEqual(planEvent?.steps, [
    { title: 'Inspect module', status: 'done' },
    { title: 'Patch module', status: 'in_progress' },
    { title: 'Run tests', status: 'pending' }
  ]);

  const contextText = renderTaskContext([{
    key: 'plan:active',
    tool: 'task.plan',
    planSummary: 'Active coding plan (1/3): [x] Inspect module | [>] Patch module | [ ] Run tests'
  }]);
  assert.match(contextText, /HOST_TASK_CONTEXT:/);
  assert.match(contextText, /Active coding plan \(1\/3\)/);

  const compactor = createContextCompactor({ maxChars: 4000, keepRecentRounds: 1 });
  const msgs = [
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Multi-file refactor task' }] }),
    createAssistantMessage({
      content: [
        {
          type: 'tool-call',
          id: 'tc-plan',
          name: 'task.plan',
          arguments: JSON.stringify({ steps: [{ title: 'Edit A', status: 'done' }, { title: 'Test A', status: 'in_progress' }] })
        },
        {
          type: 'tool-call',
          id: 'tc-read',
          name: 'workspace.read',
          arguments: JSON.stringify({ path: 'a.mjs' })
        }
      ]
    }),
    createToolResultMessage({
      callId: 'tc-plan',
      content: [{
        type: 'text',
        text: JSON.stringify({
          ok: true,
          completedSteps: 1,
          steps: [{ title: 'Edit A', status: 'done' }, { title: 'Test A', status: 'in_progress' }]
        })
      }]
    }),
    createToolResultMessage({
      callId: 'tc-read',
      content: [{
        type: 'text',
        text: JSON.stringify({ ok: true, path: 'a.mjs', content: 'export const a = 1;\n'.repeat(260) })
      }]
    }),
    createAssistantMessage({ content: [{ type: 'text', text: 'Round 2 complete.' }] })
  ];
  const compacted = compactor.compact(msgs);
  assert.equal(compacted.compacted, true);
  const summaryText = msgs
    .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
    .map((b) => b.text ?? '')
    .find((txt) => txt.includes(COMPACTION_MARKER));
  assert.match(summaryText ?? '', /Coding plan state:/);
  assert.match(summaryText ?? '', /Active coding plan \(1\/2\): \[x\] Edit A \| \[>\] Test A/);
});

test('Step 5: deep software engineering reasoning elevation and coding-workflows:software-engineering', () => {
  const deep = classifyDeepThinkingTask({ prompt: '请做一次跨模块架构重构并补齐测试' });
  assert.equal(deep.deepThinking, true);
  assert.equal(deep.reason, 'DEEP_SOFTWARE_ENGINEERING');
  assert.equal(deep.isSoftwareEngineering, true);

  const workflowDeep = classifyDeepThinkingTask({
    prompt: '按步骤推进',
    workflowInstructions: '[coding-workflows:software-engineering] ...'
  });
  assert.equal(workflowDeep.deepThinking, true);
  assert.equal(workflowDeep.reason, 'DEEP_SOFTWARE_ENGINEERING');

  // Non-compact elevates at >= 3 consecutive patch mismatch rounds (while 2 remains undefined)
  assert.equal(resolveRoundReasoningEffort({ compactProfile: false, round: 2, consecutivePatchMismatchRounds: 2, env: {} }), undefined);
  assert.equal(resolveRoundReasoningEffort({ compactProfile: false, round: 3, consecutivePatchMismatchRounds: 3, env: {} }), 'high');

  const manifest = softwareEngineeringPluginManifest();
  const toolNames = new Set(['file.patch', 'workspace.symbols', 'test.execute']);
  const matched = resolveRoleWorkflows({
    prompt: '请进行多文件重构并运行测试',
    manifests: [manifest],
    toolNames
  });
  assert.ok(matched.executor?.refs?.includes('coding-workflows:software-engineering'));

  const generic = resolveRoleWorkflows({
    prompt: '检查 README.md 是否有拼写错误',
    manifests: [manifest],
    toolNames
  });
  assert.equal(generic.executor, undefined);

  const builtins = listBuiltinSkills();
  assert.ok(builtins.some((skill) => skill.ref === 'coding-workflows:software-engineering'));
});
