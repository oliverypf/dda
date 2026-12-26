import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { ToolRegistry, registerReadonlyWorkspaceTools } from '../src/tool-registry.mjs';
import { READONLY_WORKSPACE_TOOLS } from '../src/decision/bounded-judgments.mjs';
import { READONLY_FAST_PATH_TOOLS, readonlyFastPathDecision } from '../src/decision/readonly-fast-path.mjs';
import {
  isProblemAnalysisPrompt,
  problemAnalysisWorkflow,
  resolveRoleWorkflows
} from '../src/role-workflows.mjs';
import { listBuiltinSkills } from '../src/skill-tools.mjs';
import { manifests } from '../src/host/session-environment.mjs';
import {
  classifyDeepThinkingTask,
  resolveRoundReasoningEffort,
  shouldTriggerStrongEscalation
} from '../src/plugins/task-runner.mjs';
import { supportsOpenAICompatReasoningEffort } from '../src/plugins/model-openai.mjs';
import { executorSystemInstruction } from '../src/access-mode-instructions.mjs';
import { createContextCompactor } from '../src/context-compaction.mjs';

const git = (cwd, args) => execFileSync('git', args, {
  cwd,
  encoding: 'utf8',
  env: {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
  }
});

test('workspace.git_diff supports uncommitted, staged, commit ref, root-commit fallback, .env exclusion, -flag rejection, and readonly fast-path', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-git-diff-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  git(root, ['init']);
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src/app.mjs'), 'export const value = 1;\n', 'utf8');
  git(root, ['add', 'src/app.mjs']);
  git(root, ['commit', '-m', 'root commit']);
  const rootSha = git(root, ['rev-parse', '--short', 'HEAD']).trim();

  await writeFile(join(root, 'src/app.mjs'), 'export const value = 2;\nexport const extra = 3;\n', 'utf8');
  git(root, ['add', 'src/app.mjs']);
  git(root, ['commit', '-m', 'second commit']);
  const secondSha = git(root, ['rev-parse', '--short', 'HEAD']).trim();

  // Root commit fallback (no ~1 parent)
  const rootDiff = await new ReadonlyWorkspace(root).gitDiff({ ref: rootSha });
  assert.equal(rootDiff.granted, true);
  assert.equal(rootDiff.changedFileCount, 1);
  assert.match(rootDiff.diff, /\+export const value = 1;/u);

  // Single commit ref
  const commitDiff = await new ReadonlyWorkspace(root).gitDiff({ ref: secondSha });
  assert.equal(commitDiff.changedFileCount, 1);
  assert.match(commitDiff.diff, /-export const value = 1;/u);
  assert.match(commitDiff.diff, /\+export const value = 2;/u);

  // Staged diff + .env exclusion
  await writeFile(join(root, 'src/app.mjs'), 'export const value = 20;\nexport const extra = 3;\n', 'utf8');
  await writeFile(join(root, '.env'), 'SECRET_KEY=supersecret\n', 'utf8');
  git(root, ['add', 'src/app.mjs']);
  git(root, ['add', '-f', '.env']);
  const stagedDiff = await new ReadonlyWorkspace(root).gitDiff({ staged: true });
  assert.equal(stagedDiff.staged, true);
  assert.equal(stagedDiff.changedFileCount, 1);
  assert.equal(stagedDiff.omittedPathsCount, 1);
  assert.doesNotMatch(stagedDiff.diff, /supersecret/u);
  assert.match(stagedDiff.diff, /\+export const value = 20;/u);

  // Uncommitted working-tree diff
  await writeFile(join(root, 'src/app.mjs'), 'export const value = 20;\nexport const extra = 30;\n', 'utf8');
  const wtDiff = await new ReadonlyWorkspace(root).gitDiff({});
  assert.equal(wtDiff.staged, false);
  assert.equal(wtDiff.changedFileCount, 1);
  assert.match(wtDiff.diff, /\+export const extra = 30;/u);

  // Reject flag-like ref injection
  await assert.rejects(
    () => new ReadonlyWorkspace(root).gitDiff({ ref: '--output=/tmp/evil' }),
    /WORKSPACE_INVALID_GIT_REF/u
  );

  // Allowlist & fast-path checks (workspace.outline, workspace.symbols, and workspace.impact all coexist)
  assert.equal(READONLY_WORKSPACE_TOOLS.includes('workspace.git_diff'), true);
  assert.equal(READONLY_WORKSPACE_TOOLS.includes('file.diff'), true);
  assert.equal(READONLY_WORKSPACE_TOOLS.includes('workspace.outline'), true);
  assert.equal(READONLY_WORKSPACE_TOOLS.includes('workspace.symbols'), true);
  assert.equal(READONLY_WORKSPACE_TOOLS.includes('workspace.impact'), true);
  assert.equal(READONLY_FAST_PATH_TOOLS.has('workspace.git_diff'), true);
  assert.equal(READONLY_FAST_PATH_TOOLS.has('workspace.outline'), true);
  assert.equal(READONLY_FAST_PATH_TOOLS.has('workspace.symbols'), true);
  assert.equal(READONLY_FAST_PATH_TOOLS.has('workspace.impact'), true);

  const allowed = readonlyFastPathDecision({
    enabled: true,
    name: 'workspace.git_diff',
    registered: true,
    toolReadOnly: true,
    request: { ref: 'HEAD', path: 'src/app.mjs' },
    proposedInputClaim: { untrustedProposedInput: { path: 'src/app.mjs' } }
  });
  assert.equal(allowed?.decision, 'ALLOW');

  const blockedFlag = readonlyFastPathDecision({
    enabled: true,
    name: 'workspace.git_diff',
    registered: true,
    toolReadOnly: true,
    request: { ref: '--exec=evil' },
    proposedInputClaim: { untrustedProposedInput: {} }
  });
  assert.equal(blockedFlag, undefined);
});

test('workspace.grep supports multi-term queries, source-first ranking over docs/html, and regex metacharacter hint', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-grep-upgrade-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  await mkdir(join(root, 'docs'), { recursive: true });
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'docs/notes.md'), Array.from({ length: 10 }, (_, i) => `needleAlpha doc line ${i}`).join('\n'), 'utf8');
  await writeFile(join(root, 'index.html'), '<p>needleAlpha html line</p>\n', 'utf8');
  await writeFile(join(root, 'src/core.mjs'), 'export const a = "needleAlpha";\nexport const b = "needleBeta";\n', 'utf8');

  const workspace = new ReadonlyWorkspace(root);
  const multi = await workspace.grep({ queries: ['needleAlpha', 'needleBeta'], maxMatches: 2 });
  assert.equal(multi.matchCount, 2);
  assert.deepEqual(multi.queries, ['needleAlpha', 'needleBeta']);
  assert.equal(multi.queryCounts.needleAlpha, 1);
  assert.equal(multi.queryCounts.needleBeta, 1);
  assert.ok(multi.matches.every((m) => m.path === 'src/core.mjs'));

  const regexHint = await workspace.grep({ query: 'needle.*Alpha' });
  assert.equal(regexHint.matchCount, 0);
  assert.match(regexHint.hint ?? '', /isRegex:\s*true/u);
});

test('workspace.focus findText returns accurate 1-based startLine/endLine and coexists with symbol mode and workspace.outline', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-focus-lines-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  await mkdir(join(root, 'src'), { recursive: true });
  const lines = [
    'export function firstHelper() {',
    '  return 1;',
    '}',
    '',
    'export function targetLogic(x) {',
    '  const uniqueMarker = "DEEP_LINE_MARKER";',
    '  return x + uniqueMarker.length;',
    '}',
    ''
  ];
  await writeFile(join(root, 'src/sample.mjs'), lines.join('\n'), 'utf8');

  const workspace = new ReadonlyWorkspace(root);
  const registry = new ToolRegistry();
  registerReadonlyWorkspaceTools(registry, workspace);
  const registeredNames = new Set(registry.list().map((tool) => tool.name));

  assert.equal(registeredNames.has('workspace.outline'), true);
  assert.equal(registeredNames.has('workspace.focus'), true);
  assert.equal(registeredNames.has('workspace.git_diff'), true);
  assert.equal(registeredNames.has('workspace.symbols'), true);
  assert.equal(registeredNames.has('workspace.impact'), true);

  const outline = await registry.invoke('workspace.outline', { path: 'src/sample.mjs' });
  assert.equal(outline.symbolCount, 2);

  const byText = await registry.invoke('workspace.focus', {
    path: 'src/sample.mjs',
    findText: 'uniqueMarker = "DEEP_LINE_MARKER"'
  });
  assert.equal(byText.found, true);
  assert.equal(byText.startLine, 6);
  assert.equal(byText.endLine, 8);

  const bySymbol = await registry.invoke('workspace.focus', {
    path: 'src/sample.mjs',
    symbol: 'targetLogic'
  });
  assert.equal(bySymbol.found, true);
  assert.match(bySymbol.content, /targetLogic/u);
});

test('problemAnalysisWorkflow activates on diagnostic prompts without false-triggering plain bugfix/read prompts', () => {
  const targetPrompt = 'dda分析问题的能力没有Antigravity、codex强，这个是什么原因，提升它';
  assert.equal(isProblemAnalysisPrompt(targetPrompt), true);
  assert.match(problemAnalysisWorkflow.workflow.instructions, /workspace\.outline/u);
  assert.match(problemAnalysisWorkflow.workflow.instructions, /workspace\.git_diff/u);
  assert.doesNotMatch(problemAnalysisWorkflow.workflow.instructions, /workspace\.symbols/u);

  const allManifests = manifests();
  assert.ok(allManifests.some((m) => m.id === 'analysis-workflows'));
  const nativeExecutor = allManifests.find((m) => m.contributions?.some((c) => c.type === 'executor'));
  const executorTools = nativeExecutor.contributions[0].workflow.tools;
  assert.equal(executorTools.includes('workspace.outline'), true);
  assert.equal(executorTools.includes('workspace.git_diff'), true);
  assert.equal(executorTools.includes('workspace.symbols'), true);
  assert.equal(executorTools.includes('workspace.impact'), true);

  assert.ok(listBuiltinSkills().some((s) => s.id === 'problem-analysis'));

  const resolved = resolveRoleWorkflows({ prompt: targetPrompt, manifests: allManifests });
  assert.match(resolved.executor?.instructions ?? '', /analysis-workflows:problem-analysis|Systematic engineering problem-analysis/u);

  for (const plain of [
    'Fix the race condition in async-queue.mjs',
    '修复异步队列的并发 bug',
    '修复 runtime-safety-monitor.mjs 的 lease bug',
    '读取 package.json 的版本号',
    '帮我规划一下修复 auth.ts bug 的步骤'
  ]) {
    assert.equal(isProblemAnalysisPrompt(plain), false, `should not match: ${plain}`);
    const deep = classifyDeepThinkingTask({ prompt: plain });
    assert.equal(deep.deepThinking, false, `should not trigger deepThinking: ${plain}`);
    assert.equal(deep.isProblemAnalysis, false, `should not mark isProblemAnalysis: ${plain}`);
  }
});

test('deep thinking, stuck-investigation escalation, diagnostic instructions, and OpenAI-compat reasoning effort upgrade work', async () => {
  const targetPrompt = 'dda分析问题的能力没有Antigravity、codex强，这个是什么原因，提升它';
  const deep = classifyDeepThinkingTask({ prompt: targetPrompt });
  assert.equal(deep.deepThinking, true);
  assert.equal(deep.reason, 'DEEP_PROBLEM_ANALYSIS');
  assert.equal(deep.isProblemAnalysis, true);

  assert.equal(resolveRoundReasoningEffort({ deepThinkingTask: true, env: {} }), 'high');

  assert.equal(
    shouldTriggerStrongEscalation({
      compactProfile: true,
      hasResolver: true,
      stuckInvestigationEscapes: 2,
      env: {}
    }),
    'STUCK_INVESTIGATION_LOOP'
  );
  assert.equal(
    shouldTriggerStrongEscalation({
      compactProfile: false,
      hasResolver: true,
      failedRetestStreak: 3,
      env: {}
    }),
    null
  );

  assert.equal(
    supportsOpenAICompatReasoningEffort({ endpoint: 'https://opencode.ai/zen/v1/chat/completions', model: 'mimo-v2.5-pro', env: {} }),
    true
  );

  const readonlyPrompt = executorSystemInstruction('WORKSPACE', { profile: 'readonly', prompt: targetPrompt });
  assert.match(readonlyPrompt, /workspace\.outline/u);
  assert.match(readonlyPrompt, /workspace\.git_diff/u);
  assert.match(readonlyPrompt, /falsify competing hypotheses/u);

  const compactAnalysis = executorSystemInstruction('WORKSPACE', {
    profile: 'full',
    compact: true,
    prompt: targetPrompt
  });
  assert.match(compactAnalysis, /Problem analysis:/u);
  assert.ok(compactAnalysis.length < 3500, `compact analysis prompt too long: ${compactAnalysis.length}`);

  const compactPlain = executorSystemInstruction('WORKSPACE', {
    profile: 'full',
    compact: true,
    prompt: '修复异步队列的并发 bug'
  });
  assert.doesNotMatch(compactPlain, /Problem analysis:/u);

  const taskRunnerSrc = await readFile(new URL('../src/plugins/task-runner.mjs', import.meta.url), 'utf8');
  assert.match(taskRunnerSrc, /deepThinking\.isProblemAnalysis\s*\?\s*10\s*:/u);
  assert.match(taskRunnerSrc, /const secondExploreNudge = deepThinking\.isProblemAnalysis \? 14 : \(firstExploreNudge \+ 4\);/u);
});

test('context-compaction retains multi-query grep and git_diff findings across compaction', () => {
  const head0 = createUserMessage({ content: [{ type: 'text', text: 'System' }], source: { kind: 'user' } });
  const head1 = createUserMessage({ content: [{ type: 'text', text: 'Analyze root cause' }], source: { kind: 'user' } });

  const messages = [
    head0,
    head1,
    createAssistantMessage({
      content: [
        { type: 'tool-call', id: 'c1', name: 'workspace.grep', arguments: JSON.stringify({ queries: ['alpha', 'beta'] }) },
        { type: 'tool-call', id: 'c2', name: 'workspace.git_diff', arguments: JSON.stringify({ staged: true }) }
      ],
      source: { provider: 'fixture', model: 'fixture' }
    }),
    createToolResultMessage({
      callId: 'c1',
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ ok: true, matchCount: 3, matches: [{ path: 'src/a.mjs', line: 12 }], padding: 'x'.repeat(5000) }) }]
    }),
    createToolResultMessage({
      callId: 'c2',
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ ok: true, changedFileCount: 4, diff: 'y'.repeat(5000) }) }]
    }),
    createAssistantMessage({
      content: [{ type: 'tool-call', id: 'c3', name: 'workspace.read', arguments: JSON.stringify({ path: 'src/b.mjs' }) }],
      source: { provider: 'fixture', model: 'fixture' }
    }),
    createToolResultMessage({
      callId: 'c3',
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ ok: true, path: 'src/b.mjs', content: 'z'.repeat(4000) }) }]
    }),
    createAssistantMessage({
      content: [{ type: 'tool-call', id: 'c4', name: 'workspace.read', arguments: JSON.stringify({ path: 'src/c.mjs' }) }],
      source: { provider: 'fixture', model: 'fixture' }
    }),
    createToolResultMessage({
      callId: 'c4',
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ ok: true, path: 'src/c.mjs', content: 'w'.repeat(4000) }) }]
    })
  ];

  const compactor = createContextCompactor({ maxChars: 10_000, keepRecentRounds: 1 });
  const result = compactor.compact(messages);
  assert.equal(result.compacted, true);
  const summary = messages[2].content[0].text;
  assert.match(summary, /grep "alpha\|beta" \(3 hits\): src\/a\.mjs:12/u);
  assert.match(summary, /git_diff staged: 4 changed files/u);
  assert.match(summary, /changedFiles=4/u);
});

test('HarmonyOS local workbench preserves LocalModelConfig stores in resolveRoundConfig and guides problem analysis', async () => {
  const transportSrc = await readFile(new URL('../../entry/src/main/ets/services/LocalModelTransport.ets', import.meta.url), 'utf8');
  const orchestratorSrc = await readFile(new URL('../../entry/src/main/ets/services/LocalRoleOrchestrator.ets', import.meta.url), 'utf8');

  const resolveMatch = /private resolveRoundConfig[\s\S]*?\n  \}/u.exec(transportSrc);
  assert.ok(resolveMatch, 'resolveRoundConfig method not found');
  for (const field of ['scheduleStore', 'connectorStore', 'councilStore', 'skillOps', 'memoryOps', 'onSchedulesChanged', 'gitToken']) {
    assert.match(resolveMatch[0], new RegExp(`${field}:\\s*config\\.${field}`, 'u'), `missing ${field} in resolveRoundConfig`);
  }
  assert.match(transportSrc, /REASONING_AUTO_MODEL_RE.*mimo-v2/u);
  assert.match(transportSrc, /DEEP_THINKING_PROMPT_RE.*什么原因/u);
  assert.match(orchestratorSrc, /falsifiable/u);
  assert.match(orchestratorSrc, /You have no tools/u);
});
