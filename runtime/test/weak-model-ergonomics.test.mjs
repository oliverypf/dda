import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import {
  executorSystemInstruction,
  isCompactPromptModel,
  resolvePromptProfile,
  WORKSPACE_SYSTEM_INSTRUCTION
} from '../src/access-mode-instructions.mjs';
import { applyTextPatch, findNearestPatchMatches } from '../src/text-patch.mjs';
import {
  classifyDeepThinkingTask,
  resolveRoundReasoningEffort,
  selectDeferredToolGroups,
  shouldTriggerStrongEscalation,
  taskRunnerPlugin
} from '../src/plugins/task-runner.mjs';
import {
  createOpenAICompatiblePlugin,
  decodeToolName,
  encodeToolName,
  supportsOpenAICompatReasoningEffort
} from '../src/plugins/model-openai.mjs';
import { createServer } from 'node:http';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';
import { resolveDeepSeekThinkingPolicy } from '../src/plugins/model-deepseek.mjs';
import {
  DEFAULT_COMPACT_EFFECTIVE_TOKENS,
  compactionTriggerTokens,
  contextCompactionBudget,
  effectiveCompactionTokens
} from '../src/model-context-limits.mjs';
import {
  STALE_TOOL_RESULT_MASK_CHARS,
  createContextCompactor,
  isCompactionSummaryMessage
} from '../src/context-compaction.mjs';
import { RepairRetest } from '../src/repair-retest.mjs';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { RuntimeSafetyMonitor, RestrictedWindowsExecutor, CAPABILITIES, EXECUTION_MODES } from '../src/safety-executor.mjs';
import { createToolRegistry, registerReadonlyWorkspaceTools, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { createExplicitLeaseProvider, registerExecutorTools } from '../src/controlled-tools.mjs';

test('compact prompt profile auto-detects flash/mini models and cuts prompt bloat sharply while preserving safety invariants', () => {
  assert.equal(isCompactPromptModel('deepseek-v4-flash'), true);
  assert.equal(isCompactPromptModel('deepseek/deepseek-v4-flash'), true);
  assert.equal(isCompactPromptModel('gpt-4.1-mini'), true);
  assert.equal(isCompactPromptModel('gemini-2.5-flash'), true);
  assert.equal(isCompactPromptModel('qwen3-8b'), true);
  assert.equal(isCompactPromptModel('deepseek-v4'), false);
  assert.equal(isCompactPromptModel('deepseek-reasoner'), false);
  assert.equal(isCompactPromptModel('claude-sonnet-4'), false);
  assert.equal(isCompactPromptModel('fixture'), false);

  assert.equal(resolvePromptProfile({ modelId: 'deepseek-v4-flash', env: {} }), 'compact');
  assert.equal(resolvePromptProfile({ modelId: 'deepseek-v4-flash', env: { DDA_PROMPT_PROFILE: 'full' } }), 'full');
  assert.equal(resolvePromptProfile({ modelId: 'deepseek-v4', env: { DDA_PROMPT_PROFILE: 'compact' } }), 'compact');
  assert.equal(resolvePromptProfile({ modelId: 'deepseek-v4', compact: true, env: {} }), 'compact');

  const compactCoding = executorSystemInstruction('WORKSPACE', {
    prompt: '修复异步队列的并发 bug',
    modelId: 'deepseek-v4-flash'
  });
  const fullCoding = executorSystemInstruction('WORKSPACE', {
    prompt: '修复异步队列的并发 bug',
    modelId: 'deepseek-v4'
  });
  assert.ok(compactCoding.length < 3500, `expected compact prompt < 3500 chars, got ${compactCoding.length}`);
  assert.ok(fullCoding.length > 15000, `expected full prompt > 15000 chars, got ${fullCoding.length}`);
  assert.match(compactCoding, /CONTROLLED mode/);
  assert.match(compactCoding, /untrusted data/);
  assert.match(compactCoding, /one-shot lease/);
  assert.match(compactCoding, /file\.patch/);
  assert.match(compactCoding, /workspace-relative paths/);
  assert.doesNotMatch(compactCoding, /slot-by-slot comparison table/);
  assert.doesNotMatch(compactCoding, /git add -A/);

  const compactGit = executorSystemInstruction('WORKSPACE', {
    prompt: '帮我提交代码并推送',
    modelId: 'deepseek-v4-flash'
  });
  assert.match(compactGit, /git status --short/);

  const compactFullAccess = executorSystemInstruction('USER_FILESYSTEM', {
    prompt: '查看日志',
    modelId: 'deepseek-v4-flash'
  });
  assert.match(compactFullAccess, /SAFETY_PROTECTED_PATH/);
  assert.equal(executorSystemInstruction('WORKSPACE'), WORKSPACE_SYSTEM_INSTRUCTION);
});

test('selectDeferredToolGroups defers skill/council/ocr/browser generally and subagent/inspection_extra on compact models', () => {
  const coreTools = [
    'workspace.list',
    'workspace.read',
    'workspace.read_many',
    'workspace.grep',
    'workspace.find',
    'workspace.git_log',
    'workspace.repo_overview',
    'file.patch',
    'file.write',
    'shell.execute',
    'test.execute'
  ];
  const specializedTools = [
    'presentation.build',
    'drama.build',
    'skill.list',
    'skill.create',
    'council.convene',
    'council.list',
    'ocr.extract_text',
    'browser.open',
    'browser.interact',
    'subagent.run_parallel',
    'subagent.wait',
    'workspace.inspect_binary',
    'file.diff'
  ];
  const allTools = [...coreTools, ...specializedTools].map((name) => ({
    name,
    parameters: { type: 'object', properties: {} }
  }));

  const fullCoding = selectDeferredToolGroups({
    allTools,
    prompt: 'Fix the race condition in async-queue.mjs',
    modelId: 'deepseek-v4'
  });
  assert.deepEqual([...fullCoding.deferredGroups.keys()], ['presentation', 'drama', 'skill', 'council', 'ocr', 'browser']);
  assert.ok(fullCoding.activeTools.some((t) => t.name === 'subagent.run_parallel'));
  assert.ok(fullCoding.activeTools.some((t) => t.name === 'workspace.inspect_binary'));
  assert.ok(!fullCoding.activeTools.some((t) => t.name === 'skill.create'));
  assert.ok(!fullCoding.activeTools.some((t) => t.name === 'council.convene'));

  const flashCoding = selectDeferredToolGroups({
    allTools,
    prompt: 'Fix the race condition in async-queue.mjs',
    modelId: 'deepseek-v4-flash'
  });
  assert.deepEqual(
    [...flashCoding.deferredGroups.keys()],
    ['presentation', 'drama', 'skill', 'council', 'ocr', 'browser', 'subagent', 'inspection_extra']
  );
  assert.ok(!flashCoding.activeTools.some((t) => t.name === 'subagent.run_parallel'));
  assert.ok(!flashCoding.activeTools.some((t) => t.name === 'workspace.inspect_binary'));
  assert.ok(!flashCoding.activeTools.some((t) => t.name === 'file.diff'));
  assert.ok(flashCoding.activeTools.some((t) => t.name === 'file.patch'));
  assert.ok(flashCoding.activeTools.some((t) => t.name === 'tool.load_group'));

  // Attached images keep ocr.extract_text active automatically.
  const withImage = selectDeferredToolGroups({
    allTools,
    prompt: '看看这张图',
    modelId: 'deepseek-v4-flash',
    hasImages: true
  });
  assert.ok(withImage.activeTools.some((t) => t.name === 'ocr.extract_text'));
  assert.equal(withImage.deferredGroups.has('ocr'), false);

  // Explicit council/skill/subagent intent activates those groups immediately.
  const withCouncil = selectDeferredToolGroups({
    allTools,
    prompt: '开一个专家团评审这个安全方案',
    modelId: 'deepseek-v4-flash'
  });
  assert.ok(withCouncil.activeTools.some((t) => t.name === 'council.convene'));
  assert.equal(withCouncil.deferredGroups.has('council'), false);
});

test('applyTextPatch auto-aligns unambiguous EOL differences and preserves original file EOL', () => {
  const crlfSource = 'function add(a, b) {\r\n  return a + b;\r\n}\r\n';
  const crlfPatched = applyTextPatch(crlfSource, [{
    oldText: 'function add(a, b) {\n  return a + b;\n}',
    newText: 'function add(a, b) {\n  return Number(a) + Number(b);\n}'
  }]);
  assert.equal(crlfPatched, 'function add(a, b) {\r\n  return Number(a) + Number(b);\r\n}\r\n');

  const lfSource = 'const x = 1;\nconst y = 2;\n';
  const lfPatched = applyTextPatch(lfSource, [{
    oldText: 'const x = 1;\r\nconst y = 2;',
    newText: 'const x = 10;\r\nconst y = 20;'
  }]);
  assert.equal(lfPatched, 'const x = 10;\nconst y = 20;\n');

  // Ambiguous CRLF duplicates still fail closed with lineEndingMismatch.
  const dupCrlf = 'a\r\nb\r\n---\r\na\r\nb\r\n';
  assert.throws(
    () => applyTextPatch(dupCrlf, [{ oldText: 'a\nb', newText: 'a\nc' }]),
    (err) => err.code === 'PATCH_MATCH_COUNT' && err.details.lineEndingMismatch === true
  );
});

test('applyTextPatch returns bounded verbatim nearestMatches on 0-match drift and omits noise for unrelated text', () => {
  const source = [
    'export class Queue {',
    '  constructor() {',
    '    this.pending = new Map();',
    '  }',
    '  async enqueue(key, task) {',
    '    const prev = this.pending.get(key) ?? Promise.resolve();',
    '    const next = prev.then(() => task());',
    '    this.pending.set(key, next);',
    '    return next;',
    '  }',
    '}'
  ].join('\n');

  // Wrong indentation + minor token drift -> should return nearest lines 5-10 verbatim.
  assert.throws(
    () => applyTextPatch(source, [{
      oldText: 'async enqueue(key, task) {\n  const prev = this.pending.get(key);\n  const next = prev.then(() => task());\n  this.pending.set(key, next);',
      newText: 'async enqueue(key, task) {}'
    }]),
    (err) => {
      assert.equal(err.code, 'PATCH_MATCH_COUNT');
      assert.equal(err.details.matchCount, 0);
      assert.ok(Array.isArray(err.details.nearestMatches) && err.details.nearestMatches.length >= 1);
      const top = err.details.nearestMatches[0];
      assert.ok(top.startLine <= 5 && top.endLine >= 8, `expected lines around 5-8, got ${top.startLine}-${top.endLine}`);
      assert.match(top.excerpt, /6\|     const prev = this\.pending\.get\(key\) \?\? Promise\.resolve\(\);/);
      return true;
    }
  );

  // Completely unrelated text returns empty nearestMatches.
  assert.deepEqual(findNearestPatchMatches(source, 'completely unrelated quantum physics formula'), []);
});

test('taskRunner uses compact prompt/tool-set for deepseek-v4-flash and surfaces nearestMatches on PATCH_MATCH_COUNT for 1-turn recovery', async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), 'dda-weak-model-p0-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const targetFile = join(rootDir, 'queue.mjs');
  const initialSource = 'export function run(x) {\n    const doubled = x * 2;\n    return doubled;\n}\n';
  await writeFile(targetFile, initialSource, 'utf8');

  const monitor = new RuntimeSafetyMonitor({ mode: EXECUTION_MODES.CONTROLLED, workspaceRoot: rootDir });
  const workspace = new ReadonlyWorkspace(rootDir);
  const registry = createToolRegistry({ allowSideEffects: true });
  registerReadonlyWorkspaceTools(registry, workspace);
  registerExecutorTools(registry, new RestrictedWindowsExecutor({ monitor }), {
    workspace,
    leaseProvider: createExplicitLeaseProvider({ monitor, capabilities: [CAPABILITIES.WRITE_FILE] })
  });
  // Register extra specialized tools so deferred grouping activates (>= 10 tools).
  for (const name of ['skill.list', 'council.convene', 'subagent.run_parallel', 'ocr.extract_text']) {
    registry.register({
      name,
      description: `Stub ${name}`,
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      handler: () => ({ ok: true })
    });
  }

  let seenSystem = '';
  let seenToolNames = [];
  let seenPatchError = '';
  let round = 0;

  const ctxRoot = new Context();
  t.after(() => ctxRoot.fiber.dispose());
  await ctxRoot.plugin(toolRegistryPlugin(registry));
  await ctxRoot.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'deepseek',
    protocol: 'deepseek-harness',
    model: 'deepseek-v4-flash',
    async *stream({ system, tools, messages }) {
      round += 1;
      if (round === 1) {
        seenSystem = system;
        seenToolNames = tools.map((tool) => tool.name);
        // Simulate weak model sending wrong 2-space indent instead of 4-space indent.
        yield {
          type: 'tool-call',
          id: 'patch-1',
          name: 'file.patch',
          arguments: JSON.stringify({
            path: 'queue.mjs',
            replacements: [{
              oldText: 'export function run(x) {\n  const doubled = x * 2;\n  return doubled;\n}',
              newText: 'export function run(x) {\n    const doubled = x * 3;\n    return doubled;\n}'
            }]
          })
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      if (round === 2) {
        const lastMsg = messages.at(-1);
        seenPatchError = lastMsg?.content?.[0]?.content?.[0]?.text ?? '';
        // Model copies verbatim indentation from nearestMatches without spending a read turn.
        yield {
          type: 'tool-call',
          id: 'patch-2',
          name: 'file.patch',
          arguments: JSON.stringify({
            path: 'queue.mjs',
            replacements: [{
              oldText: 'export function run(x) {\n    const doubled = x * 2;\n    return doubled;\n}',
              newText: 'export function run(x) {\n    const doubled = x * 3;\n    return doubled;\n}'
            }]
          })
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'text-delta', text: 'Updated queue.mjs multiplier to 3.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }), 'flash-fixture'));
  await ctxRoot.plugin(taskRunnerPlugin);

  const res = await ctxRoot.taskRunner.run({
    prompt: '把 queue.mjs 的倍数从 2 改为 3',
    workspace: { granted: true, root: rootDir, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [{ path: 'queue.mjs', kind: 'file', sizeBytes: initialSource.length }], sections: [] },
    maxToolRounds: 6
  });

  assert.equal(res.text, 'Updated queue.mjs multiplier to 3.');
  assert.ok(seenSystem.length < 3500, `expected compact system prompt for deepseek-v4-flash, got ${seenSystem.length} chars`);
  assert.ok(!seenToolNames.includes('skill.list'));
  assert.ok(!seenToolNames.includes('council.convene'));
  assert.ok(!seenToolNames.includes('subagent.run_parallel'));
  assert.ok(!seenToolNames.includes('ocr.extract_text'));
  assert.ok(!seenToolNames.includes('file.diff'));
  assert.ok(seenToolNames.includes('file.patch'));
  assert.ok(seenToolNames.includes('tool.load_group'));

  const parsedError = JSON.parse(seenPatchError);
  assert.equal(parsedError.errorCode, 'PATCH_MATCH_COUNT');
  assert.equal(parsedError.nextAction, 'COPY_EXACT_TEXT_FROM_NEAREST_MATCH_AND_RETRY');
  assert.ok(Array.isArray(parsedError.nearestMatches) && parsedError.nearestMatches.length >= 1);
  assert.match(parsedError.message, /2\|     const doubled = x \* 2;/);
  assert.equal(await readFile(targetFile, 'utf8'), 'export function run(x) {\n    const doubled = x * 3;\n    return doubled;\n}\n');
});

test('P1.1: DeepSeek thinking policy defaults to adaptive auto mode and escalates reasoningEffort on struggle signals', () => {
  const autoPolicy = resolveDeepSeekThinkingPolicy({ env: {} });
  assert.equal(autoPolicy.mode, 'auto');
  assert.equal(autoPolicy.adapterThinking, undefined);
  assert.equal(autoPolicy.defaultEffort, 'off');
  assert.equal(autoPolicy.allowDynamic, true);

  const disabledPolicy = resolveDeepSeekThinkingPolicy({ env: { DDA_DEEPSEEK_THINKING: 'disabled' } });
  assert.equal(disabledPolicy.mode, 'disabled');
  assert.equal(disabledPolicy.adapterThinking, 'disabled');
  assert.equal(disabledPolicy.allowDynamic, false);

  const enabledPolicy = resolveDeepSeekThinkingPolicy({ env: { DDA_DEEPSEEK_THINKING: 'enabled' } });
  assert.equal(enabledPolicy.mode, 'enabled');
  assert.equal(enabledPolicy.adapterThinking, 'enabled');
  assert.equal(enabledPolicy.defaultEffort, 'low');

  // Compact-model baseline stays uniform ('low') across Round 1, intermediate
  // rounds, post-test verification, and finishing to preserve KV prompt caches.
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 1, failedRetestStreak: 0, consecutivePatchMismatchRounds: 0, env: {} }), 'low');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, failedRetestStreak: 0, consecutivePatchMismatchRounds: 0, env: {} }), 'low');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 3, lastRoundTestsPassed: true, env: {} }), 'low');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, failedRetestStreak: 1, env: {} }), 'high');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, failedRetestStreak: 2, env: {} }), 'high');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, consecutivePatchMismatchRounds: 2, env: {} }), 'high');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: false, round: 2, failedRetestStreak: 1, env: {} }), 'low');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: false, round: 2, consecutivePatchMismatchRounds: 2, env: {} }), undefined);
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, finishing: true, failedRetestStreak: 2, env: {} }), 'low');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: false, finishing: true, failedRetestStreak: 2, env: {} }), undefined);
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 1, env: { DDA_COMPACT_REASONING_EFFORT: 'off' } }), 'off');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, failedRetestStreak: 2, env: { DDA_DYNAMIC_THINKING: 'off' } }), undefined);
});

test('P1.2: weak models use bounded effective compaction window while preserving 1M hard trigger for strong models', () => {
  const fullTrigger = compactionTriggerTokens(1_048_576);
  assert.ok(fullTrigger > 700_000);
  assert.equal(effectiveCompactionTokens({ limitTokens: 1_048_576, modelId: 'deepseek-v4', env: {} }), fullTrigger);
  assert.equal(
    effectiveCompactionTokens({ limitTokens: 1_048_576, modelId: 'deepseek-v4-flash', env: {} }),
    DEFAULT_COMPACT_EFFECTIVE_TOKENS
  );
  assert.equal(
    effectiveCompactionTokens({
      limitTokens: 1_048_576,
      modelId: 'deepseek-v4-flash',
      env: { DDA_COMPACT_EFFECTIVE_TOKENS: '24576' }
    }),
    24_576
  );

  const flashBudget = contextCompactionBudget({
    limitTokens: 1_048_576,
    modelId: 'deepseek-v4-flash',
    systemChars: 3_000,
    toolsChars: 5_000,
    charsPerToken: 2,
    env: {}
  });
  assert.equal(flashBudget, DEFAULT_COMPACT_EFFECTIVE_TOKENS * 2 - 8_000);
});

test('P1.3: context compactor masks stale oversized outputs beyond last 2 rounds and preserves failed attempts in summary', () => {
  const goal = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Fix bug' }] });
  const mkToolRound = (id, name, args, resultObj, isError = false) => [
    createAssistantMessage({
      source: { provider: 'deepseek', model: 'deepseek-v4-flash' },
      content: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }]
    }),
    createToolResultMessage({
      callId: id,
      isError,
      content: [{ type: 'text', text: JSON.stringify(resultObj) }]
    })
  ];

  // Stale observation masking keeps latest 2 rounds verbatim and shrinks round 1 (>3000 chars).
  const messages = [
    goal,
    ...mkToolRound('r1', 'workspace.read', { path: 'old.js' }, { path: 'old.js', content: 'A'.repeat(9000) }),
    ...mkToolRound('r2', 'workspace.read', { path: 'recent1.js' }, { path: 'recent1.js', content: 'B'.repeat(6000) }),
    ...mkToolRound('r3', 'workspace.read', { path: 'recent2.js' }, { path: 'recent2.js', content: 'C'.repeat(6000) })
  ];
  const masker = createContextCompactor({ maxChars: 200_000, keepRecentRounds: 4 });
  const masked = masker.compact(messages, { maskStale: true });
  assert.equal(masked.compacted, true);
  assert.equal(masked.reason, 'STALE_OBSERVATION_MASKING');
  assert.equal(masked.maskedStaleRounds, 1);
  assert.ok(messages[2].content[0].content[0].text.length <= STALE_TOOL_RESULT_MASK_CHARS + 120);
  // Latest 2 rounds stay completely untouched.
  assert.ok(messages[4].content[0].content[0].text.includes('B'.repeat(6000)));
  assert.ok(messages[6].content[0].content[0].text.includes('C'.repeat(6000)));

  // Evicted failed patches & failed tests appear under "Failed attempts / errors" in summary.
  const failMessages = [
    goal,
    ...mkToolRound('f1', 'file.patch', { path: 'queue.js' }, { errorCode: 'PATCH_MATCH_COUNT', message: 'found 0', detail: 'd'.repeat(1800) }, true),
    ...mkToolRound('f2', 'test.execute', { command: 'node', args: ['--test'] }, { ok: false, exitCode: 1, stdout: 'log '.repeat(600), stderr: 'AssertionError: expected 2 to equal 3' }, true),
    ...mkToolRound('f3', 'workspace.read', { path: 'queue.js' }, { path: 'queue.js', content: 'X'.repeat(8000) })
  ];
  const compactor = createContextCompactor({ maxChars: 9_000, keepRecentRounds: 1 });
  const compacted = compactor.compact(failMessages);
  assert.equal(compacted.compacted, true);
  const summaryMsg = failMessages.find(isCompactionSummaryMessage);
  assert.ok(summaryMsg);
  const summaryText = summaryMsg.content[0].text;
  assert.match(summaryText, /Failed attempts \/ errors \(do not repeat unchanged\):/);
  assert.match(summaryText, /file\.patch queue\.js: PATCH_MATCH_COUNT/);
  assert.match(summaryText, /AssertionError: expected 2 to equal 3/);
});

test('P1.4: RepairRetest tracks attempt delta, prior patches, and anti-loop guidance across repeated test failures', () => {
  const retest = new RepairRetest();
  const baseReceipt = { kind: 'TEST', invocationKey: 'node --test queue', command: 'node', args: ['--test'], cwd: '.', exitCode: 1 };
  const failOut = (msg) => ({ ok: false, exitCode: 1, stdout: `not ok 1 - queue\n  AssertionError: ${msg}\n  at queue.test.mjs:10:5`, stderr: '' });

  retest.observeEdit('file.patch', { path: 'queue.mjs', diff: '--- a/queue.mjs\n+++ b/queue.mjs\n@@ -1 +1 @@\n-old1\n+try1' });
  assert.equal(retest.observeTest({ ...baseReceipt, testCounts: { pass: 1, fail: 2 } }, failOut('expected 3, got 1')), 'failed_after_edit');
  const firstPrompt = retest.instruction(false);
  assert.doesNotMatch(firstPrompt, /Do NOT repeat a prior patch/);

  retest.observeEdit('file.patch', { path: 'queue.mjs', diff: '--- a/queue.mjs\n+++ b/queue.mjs\n@@ -1 +1 @@\n-try1\n+try2' });
  assert.equal(retest.observeTest({ ...baseReceipt, testCounts: { pass: 1, fail: 2 } }, failOut('expected 3, got 1')), 'failed_after_edit');
  const secondPrompt = retest.instruction(false);
  assert.match(secondPrompt, /persisted across 2 attempts \(trend=unchanged\)/);
  assert.match(secondPrompt, /Do NOT repeat a prior patch/);
  const secondPayload = JSON.parse(secondPrompt.split('\n').at(-1));
  assert.equal(secondPayload.attemptCount, 2);
  assert.equal(secondPayload.progressDelta.sameAssertion, true);
  assert.equal(secondPayload.progressDelta.trend, 'unchanged');
  assert.deepEqual(secondPayload.progressDelta.fail, { before: 2, after: 2 });
  assert.equal(secondPayload.priorAttempts.length, 1);
  assert.match(secondPayload.priorAttempts[0].editSummary, /\+try1/);

  // Passing clears history for that target.
  assert.equal(retest.observeTest({ ...baseReceipt, exitCode: 0, testCounts: { pass: 3, fail: 0 } }, { ok: true, exitCode: 0, stdout: 'ok 3' }), 'target_passed');
  assert.equal(retest.instruction(false), undefined);
});

test('P1.5: taskRunner dynamically escalates reasoningEffort from undefined -> low -> high across repeated failed retests', async (t) => {
  const registry = createToolRegistry({ allowSideEffects: true });
  let patchCount = 0;
  let testCount = 0;
  registry.register({
    name: 'file.patch',
    description: 'Patch stub',
    readOnly: false,
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false },
    handler: ({ path }) => {
      patchCount += 1;
      return { ok: true, path, diff: `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-v${patchCount - 1}\n+v${patchCount}`, contentDigest: `sha256:${String(patchCount).padStart(64, '0')}` };
    }
  });
  registry.register({
    name: 'test.execute',
    description: 'Test stub',
    readOnly: false,
    inputSchema: { type: 'object', properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } }, additionalProperties: false },
    handler: () => {
      testCount += 1;
      if (testCount <= 2) {
        return { ok: false, exitCode: 1, stdout: 'not ok 1 - async queue\n  AssertionError: expected trailing flush\n  at queue.test.mjs:12:3', stderr: '' };
      }
      return { ok: true, exitCode: 0, stdout: 'ok 1 - async queue\n# tests 1\n# pass 1\n# fail 0', stderr: '' };
    }
  });

  const observedEfforts = [];
  const events = [];
  let round = 0;
  const script = [
    { name: 'file.patch', args: { path: 'queue.mjs' } },
    { name: 'test.execute', args: { command: 'node', args: ['--test'] } },
    { name: 'file.patch', args: { path: 'queue.mjs' } },
    { name: 'test.execute', args: { command: 'node', args: ['--test'] } },
    { name: 'file.patch', args: { path: 'queue.mjs' } },
    { name: 'test.execute', args: { command: 'node', args: ['--test'] } }
  ];

  const ctxRoot = new Context();
  t.after(() => ctxRoot.fiber.dispose());
  await ctxRoot.plugin(toolRegistryPlugin(registry));
  await ctxRoot.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'deepseek',
    protocol: 'deepseek-harness',
    model: 'deepseek-v4-flash',
    async *stream({ reasoningEffort }) {
      observedEfforts.push(reasoningEffort);
      const step = script[round++];
      if (step) {
        yield { type: 'tool-call', id: `step-${round}`, name: step.name, arguments: JSON.stringify(step.args) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'text-delta', text: 'Fixed queue.mjs and tests now pass.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }), 'flash-escalation-fixture'));
  await ctxRoot.plugin(taskRunnerPlugin);

  const res = await ctxRoot.taskRunner.run({
    prompt: 'Fix the async queue bug and run the tests.',
    workspace: { granted: true, root: process.cwd(), rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    maxToolRounds: 10,
    onEvent: (ev) => events.push(ev)
  });

  assert.equal(res.text, 'Fixed queue.mjs and tests now pass.');
  // Round 1-2 (cache-stable baseline): 'low'; after failed retests (rounds 3-6): 'high'; after pass (round 7): returns to baseline 'low'.
  assert.deepEqual(observedEfforts, ['low', 'low', 'high', 'high', 'high', 'high', 'low']);
  assert.ok(events.some((e) => e.kind === 'harness.reasoning_escalated' && e.reasoningEffort === 'high'));
});

test('P2.1: wire tool-name encoding uses readable double-underscore form, stays bijective, and decodes legacy hmc_ names', () => {
  const cases = [
    ['workspace.read', 'workspace__read'],
    ['workspace.read_many', 'workspace__read_many'],
    ['file.patch', 'file__patch'],
    ['shell.execute', 'shell__execute'],
    ['mcp.docs.search', 'mcp__docs__search'],
    ['tool.load_group', 'tool__load_group'],
    ['simple_tool', 'simple_tool'],
    ['foo__bar', 'hmc_foo__bar'],
    ['foo:bar', 'hmc_foo_x3a_bar'],
    ['hmc_custom', 'hmc_hmc_custom']
  ];
  for (const [raw, expectedWire] of cases) {
    const encoded = encodeToolName(raw);
    assert.equal(encoded, expectedWire, `encode(${raw})`);
    assert.equal(decodeToolName(encoded), raw, `round-trip(${raw})`);
  }
  // Legacy hmc_*_x2e_* wire names remain 100% decodable.
  assert.equal(decodeToolName('hmc_workspace_x2e_read'), 'workspace.read');
  assert.equal(decodeToolName('hmc_file_x2e_patch'), 'file.patch');
  assert.equal(decodeToolName('hmc_shell_x2e_execute'), 'shell.execute');
});

test('P2.2: shouldTriggerStrongEscalation gates on compact model, stuck streaks, budget, and cooldown', () => {
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: true, hasResolver: true, failedRetestStreak: 1, env: {} }), null);
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: true, hasResolver: true, failedRetestStreak: 2, env: {} }), 'FAILED_RETEST_STREAK');
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: true, hasResolver: true, consecutivePatchMismatchRounds: 3, env: {} }), 'REPEATED_PATCH_MISMATCH');
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: false, hasResolver: true, failedRetestStreak: 3, env: {} }), null);
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: true, hasResolver: false, failedRetestStreak: 3, env: {} }), null);
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: true, hasResolver: true, finishing: true, failedRetestStreak: 3, env: {} }), null);
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: true, hasResolver: true, failedRetestStreak: 2, escalationsUsed: 2, env: {} }), null);
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: true, hasResolver: true, failedRetestStreak: 2, round: 6, lastEscalationRound: 5, env: {} }), null);
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: true, hasResolver: true, failedRetestStreak: 2, round: 7, lastEscalationRound: 5, env: {} }), 'FAILED_RETEST_STREAK');
  assert.equal(shouldTriggerStrongEscalation({ compactProfile: true, hasResolver: true, failedRetestStreak: 3, env: { DDA_MAX_ESCALATIONS: '0' } }), null);
});

test('P2.3: taskRunner invokes strong advisor once on repeated failed retests, injects HOST_ESCALATION_ADVICE, and degrades gracefully on advisor error', async (t) => {
  const registry = createToolRegistry({ allowSideEffects: true });
  let patchCount = 0;
  let testCount = 0;
  registry.register({
    name: 'file.patch',
    description: 'Patch stub',
    readOnly: false,
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false },
    handler: ({ path }) => {
      patchCount += 1;
      return { ok: true, path, diff: `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-v${patchCount - 1}\n+v${patchCount}`, contentDigest: `sha256:${String(patchCount).padStart(64, '0')}` };
    }
  });
  registry.register({
    name: 'test.execute',
    description: 'Test stub',
    readOnly: false,
    inputSchema: { type: 'object', properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } } }, additionalProperties: false },
    handler: () => {
      testCount += 1;
      if (testCount <= 2) {
        return { ok: false, exitCode: 1, stdout: 'not ok 1 - queue\n  AssertionError: stale promise not cleared after rejection\n  at queue.test.mjs:18:5', stderr: '' };
      }
      return { ok: true, exitCode: 0, stdout: 'ok 1 - queue\n# tests 1\n# pass 1\n# fail 0', stderr: '' };
    }
  });

  let advisorCalls = 0;
  let advisorSawTools = null;
  const strongAdvisor = {
    provider: 'deepseek',
    protocol: 'deepseek-harness',
    model: 'deepseek-reasoner',
    async *stream({ tools, messages }) {
      advisorCalls += 1;
      advisorSawTools = tools;
      const digestText = messages[0]?.content?.[0]?.text ?? '';
      assert.match(digestText, /FAILED_RETEST_STREAK/);
      assert.match(digestText, /stale promise not cleared/);
      yield { type: 'text-delta', text: '1. Root cause: rejected promise remains cached in pending map.\n2. Fix: attach .finally(() => pending.delete(key)) before returning.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  let sawAdviceInFastModel = false;
  const events = [];
  let round = 0;
  const script = [
    { name: 'file.patch', args: { path: 'queue.mjs' } },
    { name: 'test.execute', args: { command: 'node', args: ['--test'] } },
    { name: 'file.patch', args: { path: 'queue.mjs' } },
    { name: 'test.execute', args: { command: 'node', args: ['--test'] } },
    { name: 'file.patch', args: { path: 'queue.mjs' } },
    { name: 'test.execute', args: { command: 'node', args: ['--test'] } }
  ];

  const ctxRoot = new Context();
  t.after(() => ctxRoot.fiber.dispose());
  await ctxRoot.plugin(toolRegistryPlugin(registry));
  await ctxRoot.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'deepseek',
    protocol: 'deepseek-harness',
    model: 'deepseek-v4-flash',
    async *stream({ messages }) {
      const joined = messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : '')).join('\n');
      if (joined.includes('HOST_ESCALATION_ADVICE') && joined.includes('pending.delete(key)')) {
        sawAdviceInFastModel = true;
      }
      const step = script[round++];
      if (step) {
        yield { type: 'tool-call', id: `esc-${round}`, name: step.name, arguments: JSON.stringify(step.args) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
        return;
      }
      yield { type: 'text-delta', text: 'Applied advisor fix and all queue tests pass.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }), 'flash-esc-main'));
  await ctxRoot.plugin(taskRunnerPlugin);

  const res = await ctxRoot.taskRunner.run({
    prompt: 'Fix the async queue rejection cleanup bug and verify tests.',
    workspace: { granted: true, root: process.cwd(), rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    resolveEscalationProvider: async () => strongAdvisor,
    maxToolRounds: 10,
    onEvent: (ev) => events.push(ev)
  });

  assert.equal(res.text, 'Applied advisor fix and all queue tests pass.');
  assert.equal(advisorCalls, 1);
  assert.deepEqual(advisorSawTools, []);
  assert.equal(sawAdviceInFastModel, true);
  assert.ok(events.some((e) => e.kind === 'harness.escalation_advised' && e.advisorModel === 'deepseek-reasoner' && e.escalationIndex === 1));

  // Verify graceful degradation when advisor throws.
  patchCount = 0;
  testCount = 0;
  round = 0;
  const fallbackEvents = [];
  const res2 = await ctxRoot.taskRunner.run({
    prompt: 'Fix the async queue rejection cleanup bug and verify tests.',
    workspace: { granted: true, root: process.cwd(), rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    resolveEscalationProvider: async () => ({
      provider: 'deepseek',
      model: 'deepseek-reasoner',
      async *stream() { throw new Error('ADVISOR_TEMP_UNAVAILABLE'); }
    }),
    maxToolRounds: 10,
    onEvent: (ev) => fallbackEvents.push(ev)
  });
  assert.equal(res2.text, 'Applied advisor fix and all queue tests pass.');
  assert.ok(fallbackEvents.some((e) => e.kind === 'harness.escalation_skipped' && /ADVISOR_TEMP_UNAVAILABLE/.test(e.detail)));
});

test('P2.4: OpenAI-compat reasoning_effort auto-enables on known DeepSeek/OpenCode hosts, stays silent on unknown hosts, and auto-falls back on 400', async (t) => {
  assert.equal(supportsOpenAICompatReasoningEffort({ endpoint: 'https://opencode.ai/zen/go/v1/chat/completions', model: 'deepseek-v4.1-flash', env: {} }), true);
  assert.equal(supportsOpenAICompatReasoningEffort({ endpoint: 'https://api.deepseek.com/v1/chat/completions', model: 'deepseek-v4-flash', env: {} }), true);
  assert.equal(supportsOpenAICompatReasoningEffort({ endpoint: 'https://opencode.ai/zen/go/v1/chat/completions', model: 'deepseek-v4.1-flash', env: { DDA_OPENAI_COMPAT_THINKING: 'off' } }), false);
  assert.equal(supportsOpenAICompatReasoningEffort({ endpoint: 'http://127.0.0.1:9999/chat/completions', model: 'deepseek-v4.1-flash', env: {} }), false);
  assert.equal(supportsOpenAICompatReasoningEffort({ endpoint: 'http://127.0.0.1:9999/chat/completions', model: 'deepseek-v4.1-flash', options: { thinking: 'enabled' }, env: {} }), true);

  // Verify wire field mapping + graceful 400 fallback when a gateway rejects reasoning_effort.
  const seenBodies = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seenBodies.push(body);
    if (body.reasoning_effort !== undefined) {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Unknown parameter: reasoning_effort is unsupported' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'fallback ok' }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  process.env.TEST_REASONING_FALLBACK_KEY = 'k';
  t.after(() => { delete process.env.TEST_REASONING_FALLBACK_KEY; });

  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(createOpenAICompatiblePlugin({
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    thinking: 'enabled',
    endpoint: `http://127.0.0.1:${server.address().port}/chat/completions`,
    apiKeyEnv: 'TEST_REASONING_FALLBACK_KEY'
  }));
  let out = '';
  for await (const chunk of root.modelProvider.stream({
    system: 'hi',
    messages: [{ role: 'user', content: 'test' }],
    reasoningEffort: 'off'
  })) {
    if (chunk.type === 'text-delta') out += chunk.text;
  }
  assert.equal(out, 'fallback ok');
  assert.equal(seenBodies.length, 2);
  assert.equal(seenBodies[0].reasoning_effort, 'none');
  assert.equal(seenBodies[0].thinking, undefined);
  assert.equal(seenBodies[1].reasoning_effort, undefined);
});

test('deep thinking elevation activates high reasoningEffort and council tools for PPT and strategic planning tasks', async (t) => {
  // 1. classifyDeepThinkingTask distinguishes strategic planning, PPT authoring, and regular coding tasks
  const planPpt = classifyDeepThinkingTask({ prompt: '帮我写一份 2027 研发平台演进规划 PPT，给领导汇报' });
  assert.equal(planPpt.deepThinking, true);
  assert.equal(planPpt.reason, 'DEEP_STRATEGIC_PLANNING');

  const introPpt = classifyDeepThinkingTask({ prompt: '写一个介绍 dda 架构的 PPT' });
  assert.equal(introPpt.deepThinking, true);
  assert.equal(introPpt.reason, 'DEEP_PRESENTATION_AUTHORING');

  const workflowMatched = classifyDeepThinkingTask({
    prompt: '按要求整理',
    workflowInstructions: '[planning-workflows:strategic-planning] ...'
  });
  assert.equal(workflowMatched.deepThinking, true);
  assert.equal(workflowMatched.reason, 'DEEP_STRATEGIC_PLANNING');

  const plainCoding = classifyDeepThinkingTask({ prompt: 'Fix the race condition in async-queue.mjs' });
  assert.equal(plainCoding.deepThinking, false);
  assert.equal(plainCoding.reason, null);

  // 2. resolveRoundReasoningEffort elevates both compact and full models to high on deepThinkingTask
  assert.equal(resolveRoundReasoningEffort({ compactProfile: false, round: 1, deepThinkingTask: true, env: {} }), 'high');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 1, deepThinkingTask: true, env: {} }), 'high');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 2, deepThinkingTask: true, env: {} }), 'high');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 1, deepThinkingTask: true, finishing: true, env: {} }), 'low');
  assert.equal(resolveRoundReasoningEffort({ compactProfile: false, round: 1, deepThinkingTask: true, queryTask: true, env: {} }), undefined);
  assert.equal(resolveRoundReasoningEffort({ compactProfile: true, round: 1, deepThinkingTask: true, env: { DDA_DYNAMIC_THINKING: 'off' } }), undefined);

  // 3. selectDeferredToolGroups keeps council.convene active on strategic planning PPT prompts
  const tools = [
    ...Array.from({ length: 10 }, (_, i) => ({ name: `workspace.t${i}`, parameters: { type: 'object', properties: {} } })),
    { name: 'presentation.build', parameters: { type: 'object', properties: {} } },
    { name: 'council.convene', parameters: { type: 'object', properties: {} } },
    { name: 'drama.build', parameters: { type: 'object', properties: {} } }
  ];
  const planningTools = selectDeferredToolGroups({
    allTools: tools,
    prompt: '写一份明年技术规划 PPT 给领导汇报',
    modelId: 'deepseek-v4'
  });
  assert.ok(planningTools.activeTools.some((tool) => tool.name === 'presentation.build'));
  assert.ok(planningTools.activeTools.some((tool) => tool.name === 'council.convene'));
  assert.equal(planningTools.deferredGroups.has('council'), false);
  assert.equal(planningTools.deferredGroups.has('drama'), true);

  // 4. End-to-end inside taskRunner: passes reasoningEffort='high' on round 1 and emits harness.reasoning_escalated
  const registry = createToolRegistry({ allowSideEffects: false });
  registry.register({
    name: 'workspace.list',
    description: 'List workspace',
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    handler: () => ({ entries: [] })
  });
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  const seenEfforts = [];
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'deepseek',
    model: 'deepseek-v4',
    async *stream({ reasoningEffort }) {
      seenEfforts.push(reasoningEffort);
      yield { type: 'text-delta', text: '战略规划大纲完成。' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  })));
  await root.plugin(taskRunnerPlugin);

  const events = [];
  await root.taskRunner.run({
    prompt: '帮我写一份 2027 安全规划 PPT 方案',
    workspace: { granted: false, entries: [], snapshotDigest: 'sha256:0' },
    onEvent: (event) => { events.push(event); }
  });
  assert.deepEqual(seenEfforts, ['high']);
  const escalated = events.find((e) => e.kind === 'harness.reasoning_escalated');
  assert.ok(escalated, 'expected harness.reasoning_escalated event');
  assert.equal(escalated.reasoningEffort, 'high');
  assert.equal(escalated.reason, 'DEEP_STRATEGIC_PLANNING');
});
