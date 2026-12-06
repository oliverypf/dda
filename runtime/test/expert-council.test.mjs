import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { ReadonlyWorkspace, readonlyWorkspacePlugin } from '../src/plugins/workspace-readonly.mjs';
import { createToolRegistry, registerReadonlyWorkspaceTools, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { createSubagentCoordinator, evaluateSubagentCommandGuard } from '../src/subagent-runtime.mjs';
import {
  COUNCIL_PRESETS,
  COUNCIL_PRESET_NAMES,
  councilPlugin,
  createExpertCouncilCoordinator,
  parseChairDecisionPacket,
  registerCouncilTools,
  resolveCouncilExperts,
  selectCouncilModelAssignments
} from '../src/expert-council.mjs';
import {
  EXECUTION_PROFILE_FULL,
  EXECUTION_PROFILE_LOOKUP,
  EXECUTION_PROFILE_READONLY,
  EXECUTION_PROFILE_RESEARCH,
  executionToolAllowed
} from '../src/decision/bounded-judgments.mjs';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { rebuildReadModel } from '../src/read-model-rebuilder.mjs';

const modelProviderPlugin = (provider) => cordisPlugin((ctx) => {
  ctx.provide('modelProvider', provider);
}, 'test-model-provider');

const makeScriptedProvider = (modelName, handler) => ({
  provider: 'test',
  model: modelName,
  async *stream(input) {
    yield* handler(input);
  }
});

test('evaluateSubagentCommandGuard blocks nested council.* calls inside subagents', () => {
  const conveneGuard = evaluateSubagentCommandGuard({ toolName: 'council.convene' });
  assert.equal(conveneGuard.allow, false);
  assert.equal(conveneGuard.errorCode, 'SUBAGENT_RECURSION_FORBIDDEN');
  const transcriptGuard = evaluateSubagentCommandGuard({ toolName: 'council.read_transcript' });
  assert.equal(transcriptGuard.allow, false);
  assert.equal(transcriptGuard.errorCode, 'SUBAGENT_RECURSION_FORBIDDEN');
});

test('executionToolAllowed permits council tools across all execution profiles', () => {
  for (const profile of [
    EXECUTION_PROFILE_LOOKUP,
    EXECUTION_PROFILE_READONLY,
    EXECUTION_PROFILE_RESEARCH,
    EXECUTION_PROFILE_FULL
  ]) {
    assert.equal(executionToolAllowed(profile, 'council.convene', { readOnly: true }), true, `expected council.convene allowed in ${profile}`);
    assert.equal(executionToolAllowed(profile, 'council.read_transcript', { readOnly: true }), true, `expected council.read_transcript allowed in ${profile}`);
  }
});

test('resolveCouncilExperts supports built-in presets and custom experts with deduplicated IDs', () => {
  for (const presetName of COUNCIL_PRESET_NAMES) {
    const resolved = resolveCouncilExperts({ preset: presetName });
    assert.equal(resolved.presetId, presetName);
    assert.equal(resolved.experts.length >= 3, true);
    assert.equal(resolved.presetLabel, COUNCIL_PRESETS[presetName].label);
  }

  const custom = resolveCouncilExperts({
    experts: [
      { id: 'sec', name: '安全专家', lens: 'Check security' },
      { id: 'sec', name: '合规专家', lens: 'Check compliance' },
      { name: '性能专家', lens: 'Check latency' }
    ]
  });
  assert.equal(custom.presetId, 'custom');
  assert.deepEqual(custom.experts.map((e) => e.id), ['sec', 'sec_2', 'expert_3']);
});

test('selectCouncilModelAssignments supports explicit bindings, modelIds pool, prefer_distinct, and single-model fallback', () => {
  const experts = resolveCouncilExperts({ preset: 'architecture' }).experts;
  const modelConfig = {
    models: [
      { id: 'model-a', model: 'deepseek-reasoner', apiKeyEnv: 'KEY_A', state: 'ACTIVE' },
      { id: 'model-b', model: 'mimo-v2.5-pro', apiKeyEnv: 'KEY_B', state: 'ACTIVE' },
      { id: 'model-disabled', model: 'disabled-model', state: 'DISABLED' },
      { id: 'model-nokey', model: 'missing-key-model', apiKeyEnv: 'MISSING_KEY', state: 'ACTIVE' }
    ]
  };

  const distinct = selectCouncilModelAssignments(experts, {
    modelConfig,
    modelDiversity: 'prefer_distinct',
    env: { KEY_A: 'sk-a', KEY_B: 'sk-b' }
  });
  assert.deepEqual(distinct.map((e) => e.modelId), ['model-a', 'model-b', 'model-a']);

  const explicitPool = selectCouncilModelAssignments(
    [
      { ...experts[0], modelId: 'pinned-x' },
      experts[1],
      experts[2]
    ],
    { modelIds: ['pool-1', 'pool-2'] }
  );
  assert.deepEqual(explicitPool.map((e) => e.modelId), ['pinned-x', 'pool-1', 'pool-2']);

  // Single eligible model gracefully keeps undefined (falls back to default active provider)
  const fallback = selectCouncilModelAssignments(experts, {
    modelConfig,
    modelDiversity: 'prefer_distinct',
    env: { KEY_A: 'sk-a' }
  });
  assert.deepEqual(fallback.map((e) => e.modelId), [undefined, undefined, undefined]);
});

test('parseChairDecisionPacket parses fenced JSON, degrades on prose, and prevents single-expert false consensus', () => {
  const valid = parseChairDecisionPacket(
    '```json\n{"outcome":"CONSENSUS","confidence":"HIGH","verdict":"采用方案 A","consensusPoints":["边界清晰"],"disagreements":[],"risksAndBlindSpots":["迁移成本"],"recommendedActions":["先灰度"],"verificationProbes":["运行契约测试"]}\n```',
    { topic: '架构选型', experts: [{ status: 'SUCCEEDED' }, { status: 'SUCCEEDED' }], succeededCount: 2 }
  );
  assert.equal(valid.degradedChair, false);
  assert.equal(valid.outcome, 'CONSENSUS');
  assert.equal(valid.confidence, 'HIGH');
  assert.equal(valid.verdict, '采用方案 A');
  assert.deepEqual(valid.verificationProbes, ['运行契约测试']);

  // Single surviving expert cannot claim CONSENSUS
  const singleSurviving = parseChairDecisionPacket(
    JSON.stringify({ outcome: 'CONSENSUS', confidence: 'HIGH', verdict: '仅一位专家完成' }),
    { topic: '架构选型', experts: [{ status: 'SUCCEEDED' }, { status: 'FAILED' }], succeededCount: 1 }
  );
  assert.equal(singleSurviving.outcome, 'RECOMMEND_WITH_CAVEATS');
  assert.equal(singleSurviving.confidence, 'MEDIUM');

  // Non-JSON chair text falls back cleanly
  const degraded = parseChairDecisionPacket('纯文本主席总结，没有输出 JSON。', {
    topic: '架构选型',
    experts: [{ status: 'SUCCEEDED' }, { status: 'SUCCEEDED' }],
    succeededCount: 2
  });
  assert.equal(degraded.degradedChair, true);
  assert.equal(degraded.outcome, 'RECOMMEND_WITH_CAVEATS');
  assert.match(degraded.verdict, /纯文本主席总结/u);
});

test('council.convene executes anti-anchored Round 0 -> cross-critique Round 1 -> Chair synthesis, emits events, projects read model, and paginates transcript', async () => {
  const workspaceDir = await mkdtemp(join(tmpdir(), 'dda-council-'));
  const root = new Context();
  try {
    await writeFile(join(workspaceDir, 'design.md'), '# Design\nUse strict schemas.\n', 'utf8');
    const workspace = new ReadonlyWorkspace(workspaceDir);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    let inFlightRound0 = 0;
    let peakRound0 = 0;
    const round0Prompts = [];
    const round1Prompts = [];
    const chairRequests = [];

    const makeExpertProvider = (modelLabel) => makeScriptedProvider(modelLabel, async function* ({ cacheRole, messages, tools, signal }) {
      const fullText = messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : '')).join('\n');
      if (cacheRole === 'council') {
        chairRequests.push({ toolsCount: (tools ?? []).length, prompt: fullText });
        yield {
          type: 'text-delta',
          text: JSON.stringify({
            outcome: 'RECOMMEND_WITH_CAVEATS',
            confidence: 'HIGH',
            verdict: '建议采用分层受控架构，优先补齐安全隔离与最小验证探针。',
            consensusPoints: ['所有专家认同必须保持只读审议与确定性安全门禁分离。'],
            disagreements: [
              {
                topic: '默认开启轮数',
                positions: ['系统架构师建议默认 2 轮交叉质疑', '工程交付专家担忧延迟偏高建议默认 1 轮'],
                resolution: '高风险/显式专家团场景默认 2 轮，快速会诊支持显式传入 rounds=1。'
              }
            ],
            risksAndBlindSpots: ['单模型多角色不能伪装为多模型独立证据。'],
            recommendedActions: ['复用 subagent-runtime 只读沙箱', '将专家团裁决接入桌面端面板'],
            verificationProbes: ['运行 node --test test/expert-council.test.mjs 验证防锚定与递归拦截']
          })
        };
        yield { type: 'usage', inputTokens: 400, outputTokens: 200 };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }

      const isRound1 = fullText.includes('<untrusted_peer_proposals>');
      if (!isRound1) {
        round0Prompts.push(fullText);
        inFlightRound0 += 1;
        peakRound0 = Math.max(peakRound0, inFlightRound0);
        try {
          await delay(60, undefined, { signal });
        } finally {
          inFlightRound0 -= 1;
        }
        const roleTag = fullText.includes('系统架构师') ? 'ARCH'
          : fullText.includes('安全与风控专家') ? 'SEC'
            : 'PRAG';
        yield {
          type: 'text-delta',
          text: `Round0-${roleTag}-Proposal: 独立分析结论来自 ${roleTag} (${modelLabel})。`
        };
        yield { type: 'usage', inputTokens: 150, outputTokens: 80 };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }

      round1Prompts.push(fullText);
      const roleTag = fullText.includes('Cross-Critique for "系统架构师"') ? 'ARCH'
        : fullText.includes('Cross-Critique for "安全与风控专家"') ? 'SEC'
          : 'PRAG';
      yield {
        type: 'text-delta',
        text: `Round1-${roleTag}-Critique: 已审阅同行提案并补充反例与验证探针。`
      };
      yield { type: 'usage', inputTokens: 220, outputTokens: 90 };
      yield { type: 'finish', finishReason: 'stop' };
    });

    const providerA = makeExpertProvider('model-alpha');
    const providerB = makeExpertProvider('model-beta');
    const chairProvider = makeExpertProvider('model-chair');

    const resolveModelProvider = async ({ modelId } = {}) => {
      if (modelId === 'model-alpha') return providerA;
      if (modelId === 'model-beta') return providerB;
      if (modelId === 'model-chair') return chairProvider;
      return providerA;
    };

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(providerA));
    await root.plugin(taskRunnerPlugin);

    const emitted = [];
    const eventStore = createHarnessEventStore({ storagePath: join(workspaceDir, 'events.db') });
    await eventStore.load();
    const trajectory = {
      append: async (entry) => eventStore.append({
        runId: entry.runId ?? 'run-council-1',
        aggregateType: entry.aggregateType ?? 'TaskRun',
        aggregateId: entry.aggregateId ?? 'run-council-1',
        kind: entry.kind,
        payload: entry.payload ?? {},
        sensitivity: entry.sensitivity ?? 'INTERNAL'
      })
    };

    const subagentCoordinator = createSubagentCoordinator({
      runId: 'run-council-1',
      taskRunner: root.taskRunner,
      modelProvider: providerA,
      resolveModelProvider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => workspaceDir,
      parentToolRegistry: toolRegistry,
      trajectory,
      emitEvent: (kind, payload) => emitted.push({ kind, payload })
    });

    const councilCoordinator = createExpertCouncilCoordinator({
      runId: 'run-council-1',
      subagentCoordinator,
      modelProvider: providerA,
      resolveModelProvider,
      trajectory,
      emitEvent: (kind, payload) => emitted.push({ kind, payload })
    });

    await root.plugin(councilPlugin(councilCoordinator));
    registerCouncilTools(toolRegistry, councilCoordinator);

    const result = await toolRegistry.invoke('council.convene', {
      topic: '评估 DDA 专家团架构方案与默认轮数策略',
      preset: 'architecture',
      rounds: 2,
      maxConcurrency: 3,
      modelIds: ['model-alpha', 'model-beta'],
      chairModelId: 'model-chair',
      questions: ['默认 1 轮还是 2 轮？', '如何防止递归与权限绕过？']
    });

    assert.equal(result.ok, true);
    assert.equal(result.preset, 'architecture');
    assert.equal(result.roundsCompleted, 2);
    assert.equal(result.outcome, 'RECOMMEND_WITH_CAVEATS');
    assert.equal(result.confidence, 'HIGH');
    assert.equal(result.chairModel, 'model-chair');
    assert.equal(result.diversity.isMultiModel, true);
    assert.deepEqual(result.diversity.distinctModels.sort(), ['model-alpha', 'model-beta']);
    assert.equal(result.experts.length, 3);
    assert.equal(result.experts.every((e) => e.status === 'SUCCEEDED' && e.roundsParticipated === 2), true);
    assert.equal(peakRound0 >= 2, true, `expected parallel Round 0 execution (peak=${peakRound0})`);

    // Anti-anchoring check: Round 0 prompts never contain other experts' proposals
    assert.equal(round0Prompts.length, 3);
    for (const p of round0Prompts) {
      assert.equal(p.includes('<untrusted_peer_proposals>'), false);
      assert.equal(p.includes('Round0-ARCH-Proposal'), false);
      assert.equal(p.includes('Round0-SEC-Proposal'), false);
      assert.equal(p.includes('Round0-PRAG-Proposal'), false);
    }

    // Round 1 cross-critique check: each expert sees peers wrapped as untrusted data
    assert.equal(round1Prompts.length, 3);
    for (const p of round1Prompts) {
      assert.equal(p.includes('<untrusted_peer_proposals>'), true);
    }

    // Chair received zero tools
    assert.equal(chairRequests.length, 1);
    assert.equal(chairRequests[0].toolsCount, 0);

    // Events emitted in order
    assert.equal(emitted.filter((e) => e.kind === 'council.started').length, 1);
    assert.deepEqual(
      emitted.filter((e) => e.kind === 'council.phase').map((e) => e.payload.phase),
      ['PROPOSALS', 'CRITIQUE', 'SYNTHESIS']
    );
    assert.equal(emitted.filter((e) => e.kind === 'council.completed').length, 1);

    // Transcript pagination works for both full and per-expert views
    const fullPage = await toolRegistry.invoke('council.read_transcript', {
      councilId: result.councilId,
      offsetChars: 0,
      maxChars: 2000
    });
    assert.equal(fullPage.ok, true);
    assert.match(fullPage.content, /Expert Council Transcript/u);
    assert.match(fullPage.content, /Round0-ARCH-Proposal/u);

    const expertRound2 = await toolRegistry.invoke('council.read_transcript', {
      councilId: result.councilId,
      expertId: 'security',
      round: 2
    });
    assert.equal(expertRound2.ok, true);
    assert.match(expertRound2.content, /Round1-SEC-Critique/u);

    // Read-model rebuilder projects CouncilStarted & CouncilCompleted cleanly
    const rebuilt = await rebuildReadModel({ eventStore });
    assert.equal(rebuilt.councils.length, 1);
    assert.equal(rebuilt.councils[0].councilId, result.councilId);
    assert.equal(rebuilt.councils[0].state, 'COMPLETED');
    assert.equal(rebuilt.councils[0].outcome, 'RECOMMEND_WITH_CAVEATS');
    assert.equal(rebuilt.councils[0].isMultiModel, true);
    assert.equal(rebuilt.councils[0].experts.length, 3);

    await subagentCoordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(workspaceDir, { recursive: true, force: true });
  }
});

test('council.convene supports 1-round fast mode and gracefully tolerates partial expert failure', async () => {
  const workspaceDir = await mkdtemp(join(tmpdir(), 'dda-council-partial-'));
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(workspaceDir);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    const provider = makeScriptedProvider('single-model', async function* ({ cacheRole, messages }) {
      const text = messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : '')).join('\n');
      if (cacheRole === 'council') {
        yield {
          type: 'text-delta',
          text: JSON.stringify({
            outcome: 'CONSENSUS',
            confidence: 'MEDIUM',
            verdict: '两位存活专家达成一致建议。',
            consensusPoints: ['使用确定性单测兜底'],
            disagreements: [],
            risksAndBlindSpots: ['一位专家执行失败'],
            recommendedActions: ['补充重试监控'],
            verificationProbes: ['运行单元测试']
          })
        };
        yield { type: 'finish', finishReason: 'stop' };
        return;
      }
      if (text.includes('红队攻击专家')) {
        throw new Error('MODEL_TRANSIENT_FAILURE');
      }
      yield { type: 'text-delta', text: '专家独立评审意见。' };
      yield { type: 'finish', finishReason: 'stop' };
    });

    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin(provider));
    await root.plugin(taskRunnerPlugin);

    const emitted = [];
    const subagentCoordinator = createSubagentCoordinator({
      runId: 'run-council-2',
      taskRunner: root.taskRunner,
      modelProvider: provider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => workspaceDir,
      parentToolRegistry: toolRegistry,
      emitEvent: (kind, payload) => emitted.push({ kind, payload })
    });
    const councilCoordinator = createExpertCouncilCoordinator({
      runId: 'run-council-2',
      subagentCoordinator,
      modelProvider: provider,
      emitEvent: (kind, payload) => emitted.push({ kind, payload })
    });
    registerCouncilTools(toolRegistry, councilCoordinator);

    const result = await toolRegistry.invoke('council.convene', {
      topic: '快速安全评审',
      preset: 'security',
      rounds: 1
    });

    assert.equal(result.ok, true);
    assert.equal(result.roundsCompleted, 1);
    assert.equal(result.diversity.succeededCount, 2);
    assert.equal(result.diversity.failedCount, 1);
    assert.equal(result.diversity.isMultiModel, false);
    assert.deepEqual(
      emitted.filter((e) => e.kind === 'council.phase').map((e) => e.payload.phase),
      ['PROPOSALS', 'SYNTHESIS']
    );
    await subagentCoordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(workspaceDir, { recursive: true, force: true });
  }
});
