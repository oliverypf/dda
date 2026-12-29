import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import {
  analyzeUserIntent,
  isFollowupImplementationConfirmation,
  renderIntentBrief,
  requestsImprovementOrCodeChange
} from '../src/intent-understanding.mjs';
import { extractPromptReferences, groundPromptAgainstWorkspace } from '../src/prompt-grounding.mjs';
import { assembleThreadConversationContext } from '../src/context-assembler.mjs';
import { createContextCompactor } from '../src/context-compaction.mjs';
import {
  problemAnalysisPluginManifest,
  resolveRoleWorkflows,
  softwareEngineeringPluginManifest
} from '../src/role-workflows.mjs';
import {
  classifyDeepThinkingTask,
  selectDeferredToolGroups,
  taskRunnerPlugin
} from '../src/plugins/task-runner.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { createToolRegistry, registerReadonlyWorkspaceTools, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';

test('analyzeUserIntent and requestsImprovementOrCodeChange handle comparative capability upgrades accurately', () => {
  const prompt = 'dda对用户意图的理解不如antigravity，提高它';
  assert.equal(requestsImprovementOrCodeChange(prompt), true);

  const intent = analyzeUserIntent({ prompt });
  assert.equal(intent.actionMode, 'implement_or_improve');
  assert.deepEqual(intent.comparativeBenchmark, { subject: 'dda', benchmark: 'antigravity' });
  assert.ok(intent.featureKeywords.includes('antigravity'));
  assert.equal(intent.clarificationGuidance, 'ground_first_then_execute');

  const brief = renderIntentBrief(intent);
  assert.match(brief, /HOST_INTENT_BRIEF/);
  assert.match(brief, /implement_or_improve/);
  assert.match(brief, /antigravity/);

  const deep = classifyDeepThinkingTask({ prompt });
  assert.equal(deep.deepThinking, true);
  assert.equal(deep.reason, 'DEEP_SOFTWARE_ENGINEERING');

  const matched = resolveRoleWorkflows({
    prompt,
    manifests: [problemAnalysisPluginManifest(), softwareEngineeringPluginManifest()],
    toolNames: new Set(['workspace.grep', 'workspace.read_many', 'file.patch', 'test.execute'])
  });
  assert.ok(matched.executor?.refs?.includes('analysis-workflows:problem-analysis'));
  assert.ok(matched.executor?.refs?.includes('coding-workflows:software-engineering'));

  const typoCheck = resolveRoleWorkflows({
    prompt: '检查 README.md 是否有拼写错误',
    manifests: [softwareEngineeringPluginManifest()],
    toolNames: new Set(['workspace.read', 'file.patch'])
  });
  assert.equal(typoCheck.executor, undefined);
});

test('feasibility and explanation questions are not misclassified as code-change requests', () => {
  for (const prompt of [
    'dda能不能支持导出PDF？',
    '为什么会出现 DELIVERABLE_UNVERIFIED？',
    '是否支持自定义MCP工具？',
    'Can it support streaming SSE?',
    '请只读分析一下 runtime/src/prompt-grounding.mjs，不要修改任何文件'
  ]) {
    assert.equal(requestsImprovementOrCodeChange(prompt), false, `expected false for: ${prompt}`);
  }
  const feas = analyzeUserIntent({ prompt: 'dda能不能支持导出PDF？' });
  assert.equal(feas.actionMode, 'feasibility_check');
  assert.equal(feas.clarificationGuidance, 'answer_feasibility_before_large_mutation');
  assert.match(renderIntentBrief(feas), /feasibility_check/);
});

test('anaphoric follow-ups, option selections, constraints, and directExecuteRequested are parsed cleanly', () => {
  const priorTurns = [
    {
      runId: 'run-1',
      state: 'SUCCEEDED',
      promptText: '分析一下路由逻辑，但不要新建文件',
      responseText: '提供两个方案：\n1. 方案一：扩展 intent-understanding.mjs\n2. 方案二：在 task-orchestrator.mjs 加锁'
    }
  ];
  const prompt = '好，按第2个方案改，但不要动 entry 目录';
  assert.equal(isFollowupImplementationConfirmation(prompt, { priorAssistantText: priorTurns[0].responseText }), true);
  assert.equal(requestsImprovementOrCodeChange(prompt, { priorAssistantText: priorTurns[0].responseText }), true);

  const intent = analyzeUserIntent({
    prompt,
    priorTurns,
    priorAssistantText: priorTurns[0].responseText,
    recentModifiedPaths: ['runtime/src/host/task-orchestrator.mjs'],
    recentPaths: ['runtime/src/intent-understanding.mjs']
  });
  assert.equal(intent.actionMode, 'followup_confirmation');
  assert.equal(intent.isAnaphoricFollowup, true);
  assert.ok(intent.selectedOptions.some((o) => o.includes('2')));
  assert.deepEqual(intent.carryOverTargets, ['runtime/src/host/task-orchestrator.mjs', 'runtime/src/intent-understanding.mjs']);
  assert.ok(intent.constraints.some((c) => c.includes('不要动 entry 目录')));
  assert.ok(intent.constraints.some((c) => c.includes('不要新建文件')));
  assert.match(intent.priorProposalExcerpt, /方案二/);

  const multiSelect = analyzeUserIntent({ prompt: '只做 1 和 3', priorTurns, priorAssistantText: priorTurns[0].responseText });
  assert.ok(multiSelect.selectedOptions.includes('option 1'));
  assert.ok(multiSelect.selectedOptions.includes('option 3'));

  const direct = analyzeUserIntent({ prompt: '不用问了，直接按推荐方案改' });
  assert.equal(direct.directExecuteRequested, true);
  assert.equal(direct.clarificationGuidance, 'direct_execute');
  assert.match(renderIntentBrief(direct), /direct_execute/);
});

test('extractPromptReferences and groundPromptAgainstWorkspace handle dirs, symbols, anaphoric targets, and keyword stems', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-intent-ground-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'runtime', 'src', 'decision'), { recursive: true });
  await mkdir(join(root, 'runtime', 'test'), { recursive: true });
  await writeFile(join(root, 'runtime', 'src', 'decision', 'router.mjs'), 'export function selectIntentRoute(prompt) {\n  return prompt;\n}\n', 'utf8');
  await writeFile(join(root, 'runtime', 'test', 'antigravity-parity.test.mjs'), 'export const PARITY = true;\n', 'utf8');

  // Existing fileRefs compatibility
  const compatRefs = extractPromptReferences('Check @src/a/index.mjs:10-15 and uniqueWorker.mjs, ignore https://example.com/foo.js and .env');
  assert.deepEqual(compatRefs.fileRefs.map((r) => r.path), ['src/a/index.mjs', 'uniqueWorker.mjs']);

  // Directory + symbol references
  const richRefs = extractPromptReferences('看看 runtime/src/decision 目录下的 `selectIntentRoute` 实现');
  assert.ok(richRefs.dirRefs.includes('runtime/src/decision'));
  assert.ok(richRefs.symbolRefs.includes('selectIntentRoute'));

  const workspace = new ReadonlyWorkspace(root);
  const snapshot = await workspace.snapshot({ includeFileContents: false });

  const dirAndSym = await groundPromptAgainstWorkspace({
    prompt: '看看 runtime/src/decision 目录下的 `selectIntentRoute`',
    workspace,
    snapshot
  });
  assert.match(dirAndSym.text, /Pre-grounded directory: runtime\/src\/decision/);
  assert.match(dirAndSym.text, /Pre-grounded symbol definitions/);
  assert.match(dirAndSym.text, /selectIntentRoute -> runtime\/src\/decision\/router\.mjs:L1/);
  assert.ok(dirAndSym.resolvedPaths.includes('runtime/src/decision/router.mjs'));

  // Anaphoric follow-up pre-grounds recentModifiedPaths outline
  const anaphoric = await groundPromptAgainstWorkspace({
    prompt: '给它加个边界条件检查',
    workspace,
    snapshot,
    recentModifiedPaths: ['runtime/src/decision/router.mjs'],
    isAnaphoricFollowup: true
  });
  assert.match(anaphoric.text, /Follow-up thread target files/);
  assert.match(anaphoric.text, /runtime\/src\/decision\/router\.mjs/);
  assert.match(anaphoric.text, /Pre-grounded outline: runtime\/src\/decision\/router\.mjs/);

  // Keyword stem discovery for comparative benchmark
  const stems = await groundPromptAgainstWorkspace({
    prompt: 'dda对用户意图的理解不如antigravity，提高它',
    workspace,
    snapshot
  });
  assert.match(stems.text, /Related workspace files matching "antigravity"/);
  assert.match(stems.text, /antigravity-parity\.test\.mjs/);
});

test('assembleThreadConversationContext preserves sticky constraints and compaction keeps HOST_INTENT_BRIEF constraints', () => {
  const ctx = assembleThreadConversationContext({
    turns: [
      {
        runId: 'run-1',
        state: 'SUCCEEDED',
        promptText: '分析架构，只改鸿蒙端，不要动 runtime 目录',
        responseText: '分析完成。建议：\n1. 生成一份华为风格 PPT\n2. 只更新提示词'
      },
      {
        runId: 'run-2',
        state: 'SUCCEEDED',
        promptText: '继续检查细节',
        responseText: '已检查完毕。'
      }
    ]
  });
  assert.ok(ctx.stickyConstraints.some((c) => c.includes('只改鸿蒙端')));
  assert.ok(ctx.stickyConstraints.some((c) => c.includes('不要动 runtime 目录')));
  assert.match(ctx.text, /Active user constraints in this thread/);
  assert.equal(ctx.priorAssistantText, '已检查完毕。');

  const compactor = createContextCompactor({ maxChars: 4000, keepRecentRounds: 1 });
  const msgs = [
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Initial task' }] }),
    createAssistantMessage({ content: [{ type: 'text', text: 'Note 1 '.repeat(700) }] }),
    createUserMessage({
      source: { kind: 'user' },
      content: [{
        type: 'text',
        text: 'HOST_INTENT_BRIEF (signals):\n- Active user constraints (strictly honor): 不要修改 desktop 目录'
      }]
    }),
    createAssistantMessage({ content: [{ type: 'text', text: 'Latest turn' }] })
  ];
  const res = compactor.compact(msgs);
  assert.equal(res.compacted, true);
  const serialized = JSON.stringify(msgs);
  assert.match(serialized, /不要修改 desktop 目录/);
});

test('selectDeferredToolGroups unlocks tools from prior assistant proposal on follow-up confirmation', () => {
  const allTools = [
    ...Array.from({ length: 10 }, (_, i) => ({ name: `workspace.t${i}`, parameters: { type: 'object', properties: {} } })),
    { name: 'presentation.build', parameters: { type: 'object', properties: {} } },
    { name: 'drama.build', parameters: { type: 'object', properties: {} } },
    { name: 'skill.create', parameters: { type: 'object', properties: {} } }
  ];

  // Standalone coding prompt keeps heavy groups deferred
  const standalone = selectDeferredToolGroups({
    allTools,
    prompt: 'Fix the race condition in async-queue.mjs',
    priorAssistantContext: '我可以帮你生成一份华为风格 PPT 来汇报这个问题'
  });
  assert.ok(!standalone.activeTools.some((t) => t.name === 'presentation.build'));

  // Follow-up confirmation unlocks proposed tool group
  const confirmed = selectDeferredToolGroups({
    allTools,
    prompt: '好，按你说的做第一版',
    priorAssistantContext: '我可以帮你生成一份华为风格 PPT 来汇报这个问题'
  });
  assert.ok(confirmed.activeTools.some((t) => t.name === 'presentation.build'));
  assert.ok(!confirmed.activeTools.some((t) => t.name === 'drama.build'));
});

test('taskRunner includes intentBriefText and preserves stableCache message layout', async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), 'dda-intent-runner-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  await writeFile(join(rootDir, 'demo.mjs'), 'export const demo = 1;\n', 'utf8');

  const ws = new ReadonlyWorkspace(rootDir);
  const snapshot = await ws.snapshot({ includeFileContents: false });
  const registry = createToolRegistry({ allowSideEffects: false });
  registerReadonlyWorkspaceTools(registry, ws);

  const requests = [];
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(toolRegistryPlugin(registry));
  await ctx.plugin(cordisPlugin((c) => c.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture-model',
    async *stream(req) {
      requests.push(req);
      yield { type: 'text-delta', text: 'Done.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }), 'intent-runner-fixture'));
  await ctx.plugin(taskRunnerPlugin);

  await ctx.taskRunner.run({
    prompt: 'dda对用户意图的理解不如antigravity，提高它',
    intentBriefText: 'HOST_INTENT_BRIEF\n- Action mode: implement_or_improve',
    promptGroundingText: 'HOST_PROMPT_GROUNDING\nRelated workspace files matching "antigravity": demo.mjs',
    workspace: snapshot,
    mode: 'CONTROLLED'
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].messages.length, 2);
  const msg0 = requests[0].messages[0].content.map((b) => b.text ?? '').join('\n');
  const msg1 = requests[0].messages[1].content.map((b) => b.text ?? '').join('\n');
  assert.match(msg0, /Read-only workspace context/);
  assert.doesNotMatch(msg0, /HOST_INTENT_BRIEF/);
  assert.match(msg1, /HOST_INTENT_BRIEF/);
  assert.match(msg1, /HOST_PROMPT_GROUNDING/);
  assert.match(requests[0].system, /Pragmatic user intent understanding and clarification calibration/);
});

test('short confirmations, multi-option 1+2+3 selection, long proposal tail excerpt, and read-only target carry-over work cleanly', () => {
  const longDiagnosisReply = [
    '## 结论\n\n「一会有一会无」是熔断 + 6 并发 + 6s 超时叠加造成的。',
    '排查细节：' + '代码证据与日志分析内容。'.repeat(160),
    '## 建议的修法\n1. 加并发闸门\n2. 超时拉到 15-20 秒\n3. 熔断细化\n4. 响应约束\n5. 启动自检\n\n想让我按 1+2+3 直接改并回归测试吗？'
  ].join('\n\n');

  const priorTurns = [
    {
      runId: 'run-old',
      state: 'SUCCEEDED',
      promptText: '早期修改 README',
      responseText: '已改 README。',
      modifiedPaths: ['README.md']
    },
    {
      runId: 'run-diag',
      state: 'SUCCEEDED',
      promptText: 'llm太不稳定了是什么原因，一会有一会无',
      responseText: longDiagnosisReply,
      paths: [
        { tool: 'workspace.read', path: 'server/ai/llm.mjs' },
        { tool: 'workspace.read', path: 'server/room.mjs' }
      ],
      modifiedPaths: []
    }
  ];

  for (const shortConfirm of ['改', '改吧', '好', '按 1+2+3 直接改']) {
    assert.equal(isFollowupImplementationConfirmation(shortConfirm, { priorAssistantText: longDiagnosisReply }), true, shortConfirm);
    assert.equal(requestsImprovementOrCodeChange(shortConfirm, { priorAssistantText: longDiagnosisReply }), true, shortConfirm);
  }
  assert.equal(isFollowupImplementationConfirmation('改', {}), false);

  const bareIntent = analyzeUserIntent({
    prompt: '改',
    priorTurns,
    priorAssistantText: longDiagnosisReply,
    recentModifiedPaths: ['README.md'],
    recentPaths: ['README.md', 'server/ai/llm.mjs']
  });
  assert.equal(bareIntent.actionMode, 'followup_confirmation');
  assert.match(bareIntent.priorProposalExcerpt, /1\. 加并发闸门/);
  assert.match(bareIntent.priorProposalExcerpt, /1\+2\+3/);
  assert.deepEqual(bareIntent.carryOverTargets.slice(0, 2), ['server/room.mjs', 'server/ai/llm.mjs']);

  const comboIntent = analyzeUserIntent({
    prompt: '按 1+2+3 直接改',
    priorTurns,
    priorAssistantText: longDiagnosisReply
  });
  assert.equal(comboIntent.actionMode, 'followup_confirmation');
  assert.deepEqual(comboIntent.selectedOptions, ['option 1', 'option 2', 'option 3']);
});
