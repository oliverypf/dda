import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { createTrajectoryStore } from '../src/trajectory-store.mjs';
import { createThreadStore } from '../src/thread-store.mjs';
import { createToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { createSubagentCoordinator, evaluateSubagentCommandGuard } from '../src/subagent-runtime.mjs';
import {
  EXECUTION_PROFILE_LOOKUP,
  EXECUTION_PROFILE_READONLY,
  EXECUTION_PROFILE_RESEARCH,
  executionToolAllowed
} from '../src/decision/bounded-judgments.mjs';
import {
  isReadonlyTaskDiagnosticsPrompt,
  isSkillManagementPrompt,
  isTaskDiagnosticsPrompt,
  parseStructuredTaskDiagnosisCall,
  resolveRoleWorkflows,
  taskDiagnosticsPluginManifest
} from '../src/role-workflows.mjs';
import { requestedBuildTestItems } from '../src/decision/build-test-verification.mjs';
import { createDiagnosisSubagentCoordinator, DIAGNOSTICS_TOOL_NAMES, registerDiagnosisTools } from '../src/diagnosis-subagent.mjs';
import { withModelUsage } from '../src/model-usage.mjs';
import { withCustomInstructions } from '../src/custom-instructions.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { Context } from '@deepseek-ai/cordis';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import {
  buildActionOutcomeFields,
  resolveWorkspaceClaimPolicy
} from '../src/host/task-workspace-wiring.mjs';

const setupStore = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-diag-subagent-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });

  const eventStore = createHarnessEventStore({ storagePath: dbPath });
  const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
  const threads = createThreadStore({ storagePath: threadPath, eventStore });

  const thread = await threads.create({ title: '权限审批失败任务', cwd: 'C:\\Work\\demo', state: 'FAILED' });
  const runId = 'run-subagent-diag-01';
  await threads.attachRun(thread.id, { runId, sessionId: 'sess-sub-1' });
  await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });
  await trajectory.append({
    runId,
    kind: 'TaskRunFailed',
    payload: { code: 'SCOPE_VIOLATION', message: 'Out of scope path detected', phase: 'EXECUTE' }
  });

  return {
    dir,
    stores: { harnessPath: dbPath, threadPath, trajectoryPath, logDir },
    thread,
    runId
  };
};

test('diagnosis subagent coordinator returns target list when target is omitted', async () => {
  const fx = await setupStore();
  try {
    const coordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-1',
      stores: fx.stores
    });
    const res = await coordinator.diagnoseTask({});
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'DIAGNOSIS_TARGET_REQUIRED');
    assert.equal(res.recentTasks.length, 1);
    assert.equal(res.recentTasks[0].threadId, fx.thread.id);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('diagnosis subagent dispatches readonly subagent in standard & deep modes and redacts output', async () => {
  const fx = await setupStore();
  try {
    const calls = [];
    const mockSubagentCoordinator = {
      async runParallel(input) {
        calls.push(input);
        return {
          ok: true,
          results: input.tasks.map((task) => ({
            id: task.id,
            name: task.name,
            ok: true,
            state: 'SUCCEEDED',
            model: 'deepseek-reasoner',
            summary: task.id.startsWith('diag_rc_')
              ? '# DDA 任务问题根因定位报告\n\n根因：触发 SCOPE_VIOLATION，不应泄漏 sk-live-secret999999999999999'
              : '交叉核验：确认与并发写文件无关。'
          }))
        };
      }
    };

    const emitted = [];
    const coordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-2',
      subagentCoordinator: mockSubagentCoordinator,
      stores: fx.stores,
      emitEvent: (kind, payload) => emitted.push({ kind, payload })
    });

    const standard = await coordinator.diagnoseTask({
      threadId: fx.thread.id,
      symptom: '界面弹出越界报错'
    });
    assert.equal(standard.ok, true);
    assert.equal(standard.fallbackUsed, false);
    assert.equal(standard.depth, 'standard');
    assert.equal(calls[0].tasks.length, 1);
    assert.equal(calls[0].tasks[0].mode, 'readonly');
    assert.equal(calls[0].tasks[0].skipWorkspaceClaim, true);
    assert.equal(calls[0].tasks[0].modelTier, 'reasoning');
    assert.match(calls[0].tasks[0].goal, /可修复性判定/);
    assert.match(calls[0].tasks[0].goal, /RSI 改进建议（递归自我改进 \/ 防复发演进）/);
    assert.match(calls[0].tasks[0].goal, /单点修复 vs\. RSI 演进边界/);
    assert.match(calls[0].tasks[0].goal, /最终结论（手打速记版）/);
    assert.match(calls[0].tasks[0].goal, /< 50 字/);
    assert.match(calls[0].tasks[0].goal, /手打 RSI 改进/);
    assert.match(calls[0].tasks[0].goal, /≤ 50 字/);
    assert.match(calls[0].tasks[0].goal, /不可代码修复/);
    assert.ok(Array.isArray(standard.rsiSuggestions) && standard.rsiSuggestions.length > 0);
    assert.ok(typeof standard.rsiShortNote === 'string' && standard.rsiShortNote.length > 0 && standard.rsiShortNote.length <= 50);
    assert.match(standard.handoffMarkdown, /SCOPE_VIOLATION/);
    assert.doesNotMatch(standard.handoffMarkdown, /sk-live-secret999999999999999/);
    assert.ok(emitted.some((e) => e.kind === 'diagnosis.started'));
    assert.ok(emitted.some((e) => e.kind === 'diagnosis.completed'));

    const deep = await coordinator.diagnoseTask({
      threadId: fx.thread.id,
      depth: 'deep',
      modelId: 'claude-opus-4'
    });
    assert.equal(deep.ok, true);
    assert.equal(deep.depth, 'deep');
    assert.equal(calls[1].tasks.length, 2);
    assert.equal(calls[1].tasks[0].mode, 'readonly');
    assert.equal(calls[1].tasks[1].mode, 'readonly');
    assert.equal(calls[1].tasks[0].modelId, 'claude-opus-4');
    assert.equal(calls[1].tasks[1].modelId, 'claude-opus-4');
    assert.match(calls[1].tasks[1].goal, /可代码修复/);
    assert.match(calls[1].tasks[1].goal, /RSI（递归自我改进）演进建议/);
    assert.match(calls[1].tasks[1].goal, /< 50 字/);
    assert.match(calls[1].tasks[1].goal, /手打 RSI 改进/);
    assert.match(calls[1].tasks[1].goal, /≤ 50 字/);
    assert.ok(emitted.some((e) => e.kind === 'diagnosis.started' && e.payload.requestedModelId === 'claude-opus-4'));
    assert.ok(emitted.some((e) => e.kind === 'diagnosis.completed' && e.payload.requestedModelId === 'claude-opus-4'));
    assert.match(deep.handoffMarkdown, /交叉核验与替代假设补充/);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('diagnosis subagent falls back to offline redacted report when subagent fails', async () => {
  const fx = await setupStore();
  try {
    const coordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-3',
      subagentCoordinator: {
        async runParallel() {
          throw new Error('MODEL_UNAVAILABLE');
        }
      },
      stores: fx.stores
    });
    const res = await coordinator.diagnoseTask({ threadId: fx.thread.id });
    assert.equal(res.ok, true);
    assert.equal(res.fallbackUsed, true);
    assert.ok(Array.isArray(res.rsiSuggestions) && res.rsiSuggestions.length > 0);
    assert.match(res.handoffMarkdown, /SCOPE_VIOLATION/);
    assert.match(res.handoffMarkdown, /## 6\. RSI 改进建议（递归自我改进，离线初筛）/);
    assert.match(res.handoffMarkdown, /## 最终结论（手打速记版）/);
    assert.match(res.handoffMarkdown, /可代码修复/);
    const shortMatch = res.handoffMarkdown.match(/- \*\*手打定位结论\*\*：([^\r\n]+)/);
    assert.ok(shortMatch, 'expected hand-typeable summary line');
    assert.ok(shortMatch[1].length < 50, `expected hand-typeable summary < 50 chars, got ${shortMatch[1].length}: ${shortMatch[1]}`);
    const rsiShortMatch = res.handoffMarkdown.match(/- \*\*手打 RSI 改进\*\*：([^\r\n]+)/);
    assert.ok(rsiShortMatch, 'expected hand-typeable RSI improvement line');
    assert.ok(rsiShortMatch[1].length > 0 && rsiShortMatch[1].length <= 50, `expected hand-typeable RSI line <= 50 chars, got ${rsiShortMatch[1].length}: ${rsiShortMatch[1]}`);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('deep synthesis keeps 最终结论（手打速记版） at the very bottom after correlator section', async () => {
  const fx = await setupStore();
  try {
    const coordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-deep-order',
      subagentCoordinator: {
        async runParallel(input) {
          return {
            ok: true,
            results: input.tasks.map((task) => ({
              id: task.id,
              name: task.name,
              ok: true,
              state: 'SUCCEEDED',
              summary: task.id.startsWith('diag_rc_')
                ? [
                    '# DDA 任务问题根因定位报告（已脱敏）',
                    '',
                    '## 3. 根因定位结论',
                    '- **可修复性判定**：可代码修复（DDA 缺陷）',
                    '',
                    '## 最终结论（手打速记版）',
                    '- **问题性质**：可代码修复（DDA Runtime 缺陷）',
                    '- **手打定位结论**：lease 校验误报 SCOPE_VIOLATION，路径大小写归一化不一致。',
                    '- **手打 RSI 改进**：权限租约层统一路径大小写归一化，区分越界与误报并补边界单测。'
                  ].join('\n')
                : '交叉核验：已确认大小写路径归一化问题。'
            }))
          };
        }
      },
      stores: fx.stores
    });
    const res = await coordinator.diagnoseTask({ threadId: fx.thread.id, depth: 'deep' });
    assert.equal(res.ok, true);
    const corrIndex = res.handoffMarkdown.indexOf('## 7. 交叉核验与替代假设补充');
    const finalIndex = res.handoffMarkdown.indexOf('## 最终结论（手打速记版）');
    assert.ok(corrIndex >= 0, 'expected correlator section');
    assert.ok(finalIndex > corrIndex, 'expected 最终结论 to stay after correlator section');
    assert.match(res.handoffMarkdown.slice(finalIndex), /手打 RSI 改进/);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('registerDiagnosisTools registers strictly read-only tools and recursion guard blocks nested diagnose_task', () => {
  const registry = createToolRegistry({ allowSideEffects: false });
  const coordinator = createDiagnosisSubagentCoordinator();
  registerDiagnosisTools(registry, coordinator);

  const tools = registry.list();
  for (const name of DIAGNOSTICS_TOOL_NAMES) {
    const def = tools.find((item) => item.name === name);
    assert.ok(def, `expected ${name} to be registered`);
    assert.equal(def.readOnly, true, `expected ${name} to be readOnly`);
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_READONLY, name, def), true);
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, name, def), true);
    assert.equal(executionToolAllowed(EXECUTION_PROFILE_LOOKUP, name, def), true);
  }

  const guard = evaluateSubagentCommandGuard({ toolName: 'diagnostics.diagnose_task' });
  assert.equal(guard.allow, false);
  assert.equal(guard.errorCode, 'SUBAGENT_RECURSION_FORBIDDEN');

  assert.equal(isTaskDiagnosticsPrompt('帮我用问题定位子Agent排查一下上一个失败的任务'), true);
  const workflows = resolveRoleWorkflows({
    manifests: [taskDiagnosticsPluginManifest()],
    prompt: '请定位任务报错根因',
    toolNames: new Set(DIAGNOSTICS_TOOL_NAMES)
  });
  assert.ok(workflows.executor?.refs?.includes('diagnostics-workflows:task-diagnostics'));
});

test('diagnostics.inspect_task and diagnostics.diagnose_task pass strict ToolRegistry JSON validation with real SubagentCoordinator', async () => {
  const fx = await setupStore();
  try {
    const eventStore = createHarnessEventStore({ storagePath: fx.stores.harnessPath });
    const trajectory = createTrajectoryStore(fx.stores.trajectoryPath, { harnessEventStore: eventStore });
    await trajectory.append({
      runId: fx.runId,
      kind: 'BuildTestProcessObserved',
      payload: {
        receipt: {
          kind: 'build',
          command: 'npm run build',
          exitCode: 1,
          timedOut: false
        }
      }
    });

    const parentRegistry = createToolRegistry({ allowSideEffects: false });
    // Register a metadata-less read-only tool that buildReadonlyToolRegistry forwards
    // to ensure missing optional metadata/outputSchema never throws TOOL_INVALID_DEFINITION.
    parentRegistry.register({
      name: 'web.search',
      description: 'Mock search tool without metadata',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } }, additionalProperties: false },
      readOnly: true,
      handler: async () => ({ ok: true, items: [] })
    });

    let capturedSubToolNames = [];
    const longReportBody = `# DDA 任务问题根因定位报告（已脱敏）\n\n## 1. 任务与环境信息\n- Thread: ${fx.thread.id}\n\n## 3. 根因定位结论\n- 核心根因：触发 SCOPE_VIOLATION，构建退出码 1。\n\n${'证据补充行。'.repeat(120)}`;
    const stubTaskRunner = {
      async run({ toolRegistry: subToolRegistry }) {
        capturedSubToolNames = subToolRegistry.list().map((t) => t.name);
        return {
          text: longReportBody,
          toolRounds: 1,
          messages: []
        };
      }
    };
    const stubModelProvider = {
      model: 'mock-reasoner',
      stream: async function* () {}
    };

    const subagentCoordinator = createSubagentCoordinator({
      runId: 'run-parent-e2e',
      taskRunner: stubTaskRunner,
      modelProvider: stubModelProvider,
      parentToolRegistry: parentRegistry,
      inlineSummaryMaxChars: 300
    });

    const diagnosisCoordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-e2e',
      subagentCoordinator,
      stores: fx.stores
    });
    registerDiagnosisTools(parentRegistry, diagnosisCoordinator);

    const inspected = await parentRegistry.invoke('diagnostics.inspect_task', {
      threadId: fx.thread.id
    });
    assert.equal(inspected.ok, true);
    assert.equal(inspected.threadId, fx.thread.id);
    const buildHighlight = inspected.runs[0].timelineHighlights.find((h) => h.kind === 'BuildTestProcessObserved');
    assert.ok(buildHighlight, 'expected BuildTestProcessObserved highlight');
    assert.equal('timedOut' in buildHighlight.detail, false);

    const diagnosed = await parentRegistry.invoke('diagnostics.diagnose_task', {
      threadId: fx.thread.id,
      depth: 'standard'
    });
    assert.equal(diagnosed.ok, true);
    assert.equal(diagnosed.fallbackUsed, false);
    assert.equal(diagnosed.subagents.length, 1);
    assert.equal(diagnosed.subagents[0].ok, true);
    assert.equal(diagnosed.subagents[0].state, 'SUCCEEDED');
    assert.ok(capturedSubToolNames.includes('diagnostics.inspect_task'));
    assert.ok(capturedSubToolNames.includes('web.search'));
    assert.match(diagnosed.handoffMarkdown, /核心根因：触发 SCOPE_VIOLATION/);
    assert.doesNotMatch(diagnosed.handoffMarkdown, /Full report spilled/);
    assert.doesNotMatch(diagnosed.handoffMarkdown, /^# Subagent Report:/);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('read-only diagnosis prompts referencing build/installer target task titles do not trigger build-test verification gate', () => {
  const exeDiagPrompt = [
    '请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。',
    '',
    '- 目标任务标题：编译exe',
    '- 目标 threadId：thread-9b3dba7b-6dc7-45d8-9995-93a61fdd960b',
    '- 定位深度：standard（标准问题定位子Agent）',
    '',
    '要求：直接调用 `diagnostics.diagnose_task`（传入上述 `threadId` 与 `depth: "standard"`），无需修改任何工作区文件，最终直接输出脱敏后的完整中文 Markdown 根因定位报告，方便我一键复制发给开发者解决。'
  ].join('\n');
  assert.equal(isReadonlyTaskDiagnosticsPrompt(exeDiagPrompt), true);
  assert.deepEqual(requestedBuildTestItems(exeDiagPrompt), {
    build: false,
    test: false,
    artifact: false,
    installer: false
  });

  const installerDiagPrompt = '请使用问题定位子Agent排查失败任务：\n- 目标任务标题：生成windows安装包\n无需修改任何工作区文件。';
  assert.equal(isReadonlyTaskDiagnosticsPrompt(installerDiagPrompt), true);
  assert.deepEqual(requestedBuildTestItems(installerDiagPrompt), {
    build: false,
    test: false,
    artifact: false,
    installer: false
  });

  const diagAndFixPrompt = '帮我排查上一个失败的任务并修复后重新编译exe';
  assert.equal(isTaskDiagnosticsPrompt(diagAndFixPrompt), true);
  assert.equal(isReadonlyTaskDiagnosticsPrompt(diagAndFixPrompt), false);
  assert.equal(requestedBuildTestItems(diagAndFixPrompt).build, true);

  const normalBuildPrompt = '编译exe';
  assert.equal(isReadonlyTaskDiagnosticsPrompt(normalBuildPrompt), false);
  assert.equal(requestedBuildTestItems(normalBuildPrompt).build, true);
  assert.equal(requestedBuildTestItems(normalBuildPrompt).artifact, true);
});

test('diagnosis subagent exposes get_event_detail, bounds rounds, injects source index, and applies Evidence Gate on subagent output', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-diag-gate-sub-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });

    const thread = await threads.create({ title: '缺原文证据门禁测试', cwd: 'C:\\Work\\demo' });
    const runId = 'run-gate-sub-01';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-gate-1' });
    await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });
    await trajectory.append({ runId, kind: 'ActionFailed', payload: { capability: 'web.fetch' } });
    await trajectory.append({ runId, kind: 'TaskRunCompleted', payload: { outcomeStatus: 'SUCCEEDED' } });

    const stores = { harnessPath: dbPath, threadPath, trajectoryPath, logDir };
    const capturedCalls = [];
    const coordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-gate',
      subagentCoordinator: {
        async runParallel(input) {
          capturedCalls.push(input);
          return {
            ok: true,
            results: input.tasks.map((task) => ({
              id: task.id,
              name: task.name,
              ok: true,
              state: 'SUCCEEDED',
              summary: task.id.startsWith('diag_rc_')
                ? [
                    '# DDA 任务问题根因定位报告（已脱敏）',
                    '',
                    '## 1. 任务与环境信息',
                    '- 概况',
                    '',
                    '## 3. 根因定位结论',
                    '- **可修复性判定**：可代码修复（DDA 缺陷）',
                    '',
                    '## 最终结论（手打速记版）',
                    '- **问题性质**：可代码修复',
                    '- **手打定位结论**：web.fetch 失败',
                    '- **手打 RSI 改进**：补齐错误码'
                  ].join('\n')
                : '交叉核验：待补采原始失败事件。'
            }))
          };
        }
      },
      stores
    });

    const registry = createToolRegistry({ allowSideEffects: false });
    registerDiagnosisTools(registry, coordinator);
    assert.ok(DIAGNOSTICS_TOOL_NAMES.includes('diagnostics.get_event_detail'));

    const drill = await registry.invoke('diagnostics.get_event_detail', { runId, sequence: 2 });
    assert.equal(drill.ok, true);
    assert.equal(drill.event.kind, 'ActionFailed');
    assert.equal(drill.event.payload.capability, 'web.fetch');

    const res = await coordinator.diagnoseTask({ threadId: thread.id, depth: 'deep' });
    assert.equal(res.ok, true);
    assert.equal(res.evidenceAssessment?.level, 'INSUFFICIENT');
    assert.equal(res.evidenceGateApplied, true);
    assert.ok(res.reportValidationWarnings?.includes('EVIDENCE_GATE_DOWNGRADED_FIXABLE_VERDICT'));
    assert.match(res.handoffMarkdown, /证据门禁提示/);
    assert.match(res.handoffMarkdown, /- \*\*问题性质\*\*：证据不足/);

    // Verify bounded rounds (6) and sourceIndex/4-node verification instructions
    assert.equal(capturedCalls[0].tasks[0].maxToolRounds, 6);
    assert.equal(capturedCalls[0].tasks[1].maxToolRounds, 6);
    assert.match(capturedCalls[0].tasks[0].goal, /toolSourceIndex/);
    assert.match(capturedCalls[0].tasks[0].goal, /diagnostics\.get_event_detail/);
    assert.match(capturedCalls[0].tasks[0].goal, /4 节点错误传播链/);
    assert.match(capturedCalls[0].tasks[0].goal, /纯 `WEB_NETWORK_FAILURE`/);
    assert.match(capturedCalls[0].tasks[0].goal, /严禁据此断言“当前工作区不含相关源码”/);
    assert.match(capturedCalls[0].tasks[1].goal, /runtime\/src\/web-lookup\.mjs/);
    assert.match(capturedCalls[0].tasks[1].goal, /严禁据此断言“工作区不含源码”/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('diagnosis subagent prepares deferred readonly workspace before spawning and hides workspace tools when unbound', async () => {
  const fx = await setupStore();
  const repoDir = await mkdtemp(join(tmpdir(), 'dda-diag-ws-'));
  try {
    await mkdir(join(repoDir, 'runtime', 'src'), { recursive: true });
    await writeFile(
      join(repoDir, 'runtime', 'src', 'web-lookup.mjs'),
      'export const WEB_FETCH = "web.fetch";\nexport const lookupFailure = () => ({ ok: false, errorCode: "WEB_REQUEST_TIMEOUT" });\n',
      'utf8'
    );

    // 1) Deferred workspace that becomes authorized via ensureReadonlyWorkspace
    const deferredWorkspace = new ReadonlyWorkspace('');
    const deferredSnapshot = { granted: false, deferred: true, entries: [], sections: [] };
    const parentRegistry = createToolRegistry({ allowSideEffects: false });
    let readResult;
    const subagentCoordinator = createSubagentCoordinator({
      runId: 'run-parent-ws-bound',
      taskRunner: {
        async run({ toolRegistry: subRegistry }) {
          readResult = await subRegistry.invoke('workspace.read', {
            path: 'runtime/src/web-lookup.mjs',
            startLine: 1,
            endLine: 5
          });
          return { text: '# 报告\n已读取源码。', toolRounds: 1, messages: [] };
        }
      },
      modelProvider: { model: 'mock-reasoner', stream: async function* () {} },
      parentWorkspace: deferredWorkspace,
      parentWorkspaceSnapshot: deferredSnapshot,
      getWorkspaceRoot: () => deferredWorkspace.root,
      parentToolRegistry: parentRegistry
    });

    let prepCalled = 0;
    const boundCoordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-ws-bound',
      subagentCoordinator,
      stores: fx.stores,
      ensureReadonlyWorkspace: async () => {
        prepCalled += 1;
        deferredWorkspace.bindWorkspace(repoDir);
        Object.assign(deferredSnapshot, await deferredWorkspace.snapshot({ includeFileContents: false }), { deferred: false });
      }
    });
    const boundRes = await boundCoordinator.diagnoseTask({ threadId: fx.thread.id, depth: 'standard' });
    assert.equal(boundRes.ok, true);
    assert.equal(prepCalled, 1);
    assert.equal(readResult?.path, 'runtime/src/web-lookup.mjs');
    assert.match(readResult?.content ?? '', /WEB_REQUEST_TIMEOUT/);

    // 2) Unbound workspace (root === ''): workspace.* tools are omitted and prep errors do not abort diagnosis
    const unboundWorkspace = new ReadonlyWorkspace('');
    let unboundToolNames = [];
    const unboundSubCoordinator = createSubagentCoordinator({
      runId: 'run-parent-ws-unbound',
      taskRunner: {
        async run({ toolRegistry: subRegistry }) {
          unboundToolNames = subRegistry.list().map((t) => t.name);
          return { text: '# 报告\n无工作区也正常完成。', toolRounds: 1, messages: [] };
        }
      },
      modelProvider: { model: 'mock-reasoner', stream: async function* () {} },
      parentWorkspace: unboundWorkspace,
      parentWorkspaceSnapshot: { granted: false, deferred: true, entries: [] },
      getWorkspaceRoot: () => '',
      parentToolRegistry: parentRegistry
    });

    const unboundCoordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-ws-unbound',
      subagentCoordinator: unboundSubCoordinator,
      stores: fx.stores,
      ensureReadonlyWorkspace: async () => {
        throw new Error('WORKSPACE_HOST_UNAVAILABLE');
      },
      logger: { warn: () => {} }
    });
    const unboundRes = await unboundCoordinator.diagnoseTask({ threadId: fx.thread.id, depth: 'standard' });
    assert.equal(unboundRes.ok, true);
    assert.equal(unboundToolNames.some((name) => name.startsWith('workspace.')), false);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true });
  }
});

test('resolveWorkspaceClaimPolicy keeps readonly diagnosis prompts on primary read-only even when mentioning 修复', async () => {
  const diagPrompt = '请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。';
  const policy = await resolveWorkspaceClaimPolicy({
    prompt: diagPrompt,
    requestedWorkspace: 'C:\\Users\\User\\hmCodex-local'
  });
  assert.equal(policy.readOnly, true);
  assert.equal(policy.preferPrimary, true);
  assert.equal(policy.reasonCode, 'READONLY_PRIMARY');
});

test('buildActionOutcomeFields populates httpStatus, errorCode, and network host on ActionFailed without leaking paths', () => {
  const httpFail = buildActionOutcomeFields({
    capability: 'network.request',
    request: { host: 'codingplan.fyi', path: '/models/gpt-6.3-astra/?token=secret123' },
    result: { ok: false, status: 403, timedOut: false, aborted: false }
  }, false);
  assert.equal(httpFail.host, 'codingplan.fyi');
  assert.equal(httpFail.httpStatus, 403);
  assert.equal(httpFail.errorCode, 'HTTP_403');
  assert.equal('path' in httpFail, false);
  assert.equal('url' in httpFail, false);

  const timeoutFail = buildActionOutcomeFields({
    capability: 'network.request',
    request: { host: 'raw.githubusercontent.com' },
    result: { ok: false, status: null, timedOut: true, aborted: false }
  }, false);
  assert.equal(timeoutFail.host, 'raw.githubusercontent.com');
  assert.equal(timeoutFail.timedOut, true);
  assert.equal(timeoutFail.errorCode, 'EXECUTION_TIMED_OUT');
  assert.equal(timeoutFail.httpStatus, undefined);

  const explicitCodeFail = buildActionOutcomeFields({
    capability: 'network.request',
    context: { toolName: 'web.fetch', toolCallId: 'call-fetch-9', searchEngine: 'exa', redirectHops: 2 },
    request: { host: 'linux.do' },
    result: { ok: false, status: 429, errorCode: 'WEB_SOURCE_CHALLENGE', causeCode: 'ECONNRESET', circuitBroken: true, timeoutMs: 12000, httpDurationMs: 740, reason: 'rate_limited' }
  }, false);
  assert.equal(explicitCodeFail.toolName, 'web.fetch');
  assert.equal(explicitCodeFail.toolCallId, 'call-fetch-9');
  assert.equal(explicitCodeFail.searchEngine, 'exa');
  assert.equal(explicitCodeFail.httpDurationMs, 740);
  assert.equal(explicitCodeFail.redirectHops, 2);
  assert.equal(explicitCodeFail.httpStatus, 429);
  assert.equal(explicitCodeFail.errorCode, 'WEB_SOURCE_CHALLENGE');
  assert.equal(explicitCodeFail.causeCode, 'ECONNRESET');
  assert.equal(explicitCodeFail.circuitBroken, true);
  assert.equal(explicitCodeFail.timeoutMs, 12000);
  assert.equal(explicitCodeFail.reason, 'rate_limited');
  assert.equal('url' in explicitCodeFail, false);

  const okOutcome = buildActionOutcomeFields({
    capability: 'network.request',
    request: { host: 'example.com' },
    result: { ok: true, status: 200 }
  }, true);
  assert.equal(okOutcome.host, 'example.com');
  assert.equal(okOutcome.httpStatus, 200);
  assert.equal(okOutcome.errorCode, undefined);
});

test('subagent skips duplicate model.usage & isolates cacheScope when host provider is already metered, and avoids duplicate ToolInvocationCompleted', async () => {
  const fx = await setupStore();
  try {
    const eventStore = createHarnessEventStore({ storagePath: fx.stores.harnessPath });
    const trajectory = createTrajectoryStore(fx.stores.trajectoryPath, { harnessEventStore: eventStore });

    const observedCacheScopes = [];
    const rawProvider = {
      provider: 'openai-chat',
      protocol: 'chat-completions',
      model: 'mock-flash',
      async *stream(request) {
        observedCacheScopes.push(request.cacheScope);
        yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 40 } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    };

    const emittedUsageEvents = [];
    const hostMetered = withCustomInstructions(
      withModelUsage(rawProvider, {
        scope: 'parent-scope',
        onUsage: async (sample) => {
          emittedUsageEvents.push(sample);
        }
      }),
      'Be concise.'
    );

    const parentInvocations = [];
    const parentRegistry = createToolRegistry({
      allowSideEffects: false,
      onInvocation: (summary) => {
        parentInvocations.push(summary);
        return trajectory.append({
          runId: 'run-dedup-test',
          kind: 'ToolInvocationCompleted',
          payload: summary,
          sensitivity: 'SECURITY_AUDIT'
        });
      }
    });
    const diagCoordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-dedup-test',
      stores: fx.stores
    });
    registerDiagnosisTools(parentRegistry, diagCoordinator);

    const subagentCoordinator = createSubagentCoordinator({
      runId: 'run-dedup-test',
      trajectory,
      emitEvent: (kind, payload) => {
        if (kind === 'model.usage') emittedUsageEvents.push({ ...payload, fromSubagentEmit: true });
      },
      taskRunner: {
        async run({ modelProvider, toolRegistry: subRegistry }) {
          for await (const _chunk of modelProvider.stream({ system: 'sys', messages: [] })) {
            // drain stream
          }
          await subRegistry.invoke('diagnostics.get_event_detail', { runId: fx.runId, sequence: 1 });
          return { text: 'done', toolRounds: 1, messages: [] };
        }
      },
      modelProvider: hostMetered,
      parentToolRegistry: parentRegistry
    });

    const batch = await subagentCoordinator.runParallel({
      tasks: [
        { id: 'diag_rc_1', name: '取证', mode: 'readonly', skipWorkspaceClaim: true, goal: 'a' },
        { id: 'diag_corr_1', name: '核验', mode: 'readonly', skipWorkspaceClaim: true, goal: 'b' }
      ],
      maxConcurrency: 2,
      waitMode: 'all'
    });
    assert.equal(batch.ok, true);
    // Exactly 2 usage samples total (1 per subagent, NOT 4 double-counted)
    assert.equal(emittedUsageEvents.length, 2);
    assert.equal(emittedUsageEvents.some((e) => e.fromSubagentEmit), false);
    assert.equal(new Set(observedCacheScopes).size, 2);
    // Parent registry onInvocation was suppressed; trajectory has exactly 2 ToolInvocationCompleted (1 per subagent, with subagentId)
    assert.equal(parentInvocations.length, 0);
    const allEvents = await trajectory.list();
    const diagToolEvents = allEvents.filter((e) => e.runId === 'run-dedup-test' && e.kind === 'ToolInvocationCompleted');
    assert.equal(diagToolEvents.length, 2);
    assert.ok(diagToolEvents.every((e) => typeof e.payload?.subagentId === 'string' && e.payload.subagentId.startsWith('diag_')));
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('taskRunner returns validated diagnosis handoffMarkdown directly in 1 model round for read-only diagnosis prompts', async (t) => {
  const registry = createToolRegistry({ allowSideEffects: false });
  const expectedReport = [
    '# DDA 任务问题根因定位报告（已脱敏）',
    '',
    '## 1. 任务与环境信息',
    '- Thread: `thread-demo-1`',
    '',
    '## 最终结论（手打速记版）',
    '- **问题性质**：不可代码修复（上游 429 限流）',
    '- **手打定位结论**：无需改代码：上游模型返回 HTTP 429 限流，请稍后重试。',
    '- **手打 RSI 改进**：传输层增强 429 冷却退避与备选路由提示，补单测回归。'
  ].join('\n');
  registry.register({
    name: 'diagnostics.diagnose_task',
    description: 'Diagnose a task',
    inputSchema: {
      type: 'object',
      properties: { threadId: { type: 'string' } },
      additionalProperties: false
    },
    readOnly: true,
    handler: async () => ({
      ok: true,
      fallbackUsed: false,
      handoffMarkdown: expectedReport
    })
  });

  let modelCalls = 0;
  const provider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'mock-flash',
    async *stream() {
      modelCalls += 1;
      yield {
        type: 'tool-call',
        id: 'call-diag-1',
        name: 'diagnostics.diagnose_task',
        arguments: JSON.stringify({ threadId: 'thread-demo-1' })
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
  };

  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(toolRegistryPlugin(registry));
  await ctx.plugin(cordisPlugin((inner) => inner.provide('modelProvider', provider)));
  await ctx.plugin(taskRunnerPlugin);

  const result = await ctx.taskRunner.run({
    prompt: '问题定位：「测试任务」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，无需修改任何工作区文件。',
    originalGoal: '问题定位：「测试任务」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，无需修改任何工作区文件。',
    toolRegistry: registry,
    modelProvider: provider,
    readOnlyStep: true,
    workspace: { granted: false, entries: [] }
  });

  assert.equal(modelCalls, 1);
  assert.equal(result.hostDirectDiagnosisHandoff, true);
  assert.equal(result.text, expectedReport);
});

test('structured diagnosis prompt does not trigger skill-authoring workflow and runs in 0 outer LLM rounds', async (t) => {
  const structuredPrompt = [
    '问题定位：「workbuddy包月每月能调gpt-6.3-astra多少额度」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。',
    '',
    '- 目标任务标题：workbuddy包月每月能调gpt-6.3-astra多少额度',
    '- 目标 threadId：thread-42536dbf-c8c3-411c-b02f-f8ea044ec08d',
    '- 定位深度：standard（标准问题定位子Agent）',
    '- 指定定位模型：deepseek-v4.1-flash',
    '',
    '要求：直接调用 `diagnostics.diagnose_task`，无需修改任何工作区文件，覆盖 Skill/Memory 沉淀与 offloop 候选方向。'
  ].join('\n');

  assert.equal(isReadonlyTaskDiagnosticsPrompt(structuredPrompt), true);
  assert.equal(isSkillManagementPrompt(structuredPrompt), false);
  assert.deepEqual(parseStructuredTaskDiagnosisCall(structuredPrompt), {
    threadId: 'thread-42536dbf-c8c3-411c-b02f-f8ea044ec08d',
    depth: 'standard',
    modelId: 'deepseek-v4.1-flash'
  });
  assert.equal(parseStructuredTaskDiagnosisCall(structuredPrompt, { hasImages: true }), undefined);

  const registry = createToolRegistry({ allowSideEffects: false });
  const capturedInputs = [];
  const expectedReport = '# DDA 任务问题根因定位报告（已脱敏）\n\n## 1. 任务与环境信息\n- OK\n\n## 最终结论（手打速记版）\n- **问题性质**：不可代码修复（外部网络）\n- **手打定位结论**：无需改代码：外部站点超时，已降级检索完成。\n- **手打 RSI 改进**：联网护栏：优化多站超时提示与代理指引。';
  registry.register({
    name: 'diagnostics.diagnose_task',
    description: 'Diagnose a task',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
        depth: { type: 'string' },
        modelId: { type: 'string' }
      },
      additionalProperties: false
    },
    readOnly: true,
    handler: async (input) => {
      capturedInputs.push(input);
      return { ok: true, fallbackUsed: false, handoffMarkdown: expectedReport };
    }
  });

  let modelCalls = 0;
  const provider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'mock-flash',
    async *stream() {
      modelCalls += 1;
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(toolRegistryPlugin(registry));
  await ctx.plugin(cordisPlugin((inner) => inner.provide('modelProvider', provider)));
  await ctx.plugin(taskRunnerPlugin);

  const result = await ctx.taskRunner.run({
    prompt: structuredPrompt,
    originalGoal: structuredPrompt,
    toolRegistry: registry,
    modelProvider: provider,
    readOnlyStep: true,
    workspace: { granted: false, entries: [] }
  });

  assert.equal(modelCalls, 0);
  assert.equal(capturedInputs.length, 1);
  assert.deepEqual(capturedInputs[0], {
    threadId: 'thread-42536dbf-c8c3-411c-b02f-f8ea044ec08d',
    depth: 'standard',
    modelId: 'deepseek-v4.1-flash'
  });
  assert.equal(result.hostDirectDiagnosisHandoff, true);
  assert.equal(result.text, expectedReport);
});

test('all diagnosis coordinator branches pass ToolRegistry JSON validation, trip per-target circuit breaker, and deduplicate deep correlator synthesis', async () => {
  const fx = await setupStore();
  try {
    // 1. All fallback & early-return paths pass ToolRegistry.invoke without TOOL_INVALID_OUTPUT
    const fallbackRegistry = createToolRegistry({ allowSideEffects: false });
    const fallbackCoordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-json-safe-1',
      subagentCoordinator: {
        async runParallel() {
          throw new Error('SUBAGENT_DOWN');
        }
      },
      stores: fx.stores
    });
    registerDiagnosisTools(fallbackRegistry, fallbackCoordinator);

    const noTargetInspect = await fallbackRegistry.invoke('diagnostics.inspect_task', {});
    assert.equal(noTargetInspect.ok, false);
    assert.equal(noTargetInspect.errorCode, 'DIAGNOSIS_TARGET_REQUIRED');

    const noTargetDiagnose = await fallbackRegistry.invoke('diagnostics.diagnose_task', {});
    assert.equal(noTargetDiagnose.ok, false);
    assert.equal(noTargetDiagnose.errorCode, 'DIAGNOSIS_TARGET_REQUIRED');

    const catchFallback = await fallbackRegistry.invoke('diagnostics.diagnose_task', { threadId: fx.thread.id });
    assert.equal(catchFallback.ok, true);
    assert.equal(catchFallback.fallbackUsed, true);

    const noSubagentRegistry = createToolRegistry({ allowSideEffects: false });
    registerDiagnosisTools(noSubagentRegistry, createDiagnosisSubagentCoordinator({
      runId: 'run-json-safe-2',
      stores: fx.stores
    }));
    const noCoordFallback = await noSubagentRegistry.invoke('diagnostics.diagnose_task', { threadId: fx.thread.id });
    assert.equal(noCoordFallback.ok, true);
    assert.equal(noCoordFallback.fallbackUsed, true);

    // 2. Per-target circuit breaker trips on 3rd identical failing target call without blocking other targets
    const breakerCoordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-breaker-1',
      stores: fx.stores
    });
    const missingId = 'thread-nonexistent-00000001';
    await assert.rejects(() => breakerCoordinator.inspectTask({ threadId: missingId }));
    await assert.rejects(() => breakerCoordinator.inspectTask({ threadId: missingId }));
    const tripped = await breakerCoordinator.inspectTask({ threadId: missingId });
    assert.equal(tripped.ok, false);
    assert.equal(tripped.errorCode, 'DIAGNOSIS_TARGET_CIRCUIT_OPEN');
    assert.equal(tripped.circuitBroken, true);
    const otherTarget = await breakerCoordinator.inspectTask({ threadId: fx.thread.id });
    assert.equal(otherTarget.ok, true);

    // 3. Deep synthesis strips duplicate ## 交叉核验 heading & draft 手打短句 lines, and depth:'auto' resolves to 'standard' for CONFIRMED single-signal tasks
    const capturedCalls = [];
    const dedupCoordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-dedup-synthesis-1',
      subagentCoordinator: {
        async runParallel(input) {
          capturedCalls.push(input);
          return {
            ok: true,
            results: input.tasks.map((task) => ({
              id: task.id,
              name: task.name,
              ok: true,
              state: 'SUCCEEDED',
              summary: task.id.startsWith('diag_rc_')
                ? [
                    '# DDA 任务问题根因定位报告（已脱敏）',
                    '',
                    '## 1. 任务与环境信息',
                    '- OK',
                    '',
                    '## 最终结论（手打速记版）',
                    '- **问题性质**：可代码修复（DDA Runtime 缺陷）',
                    '- **手打定位结论**：主结论定位短句',
                    '- **手打 RSI 改进**：主结论RSI短句'
                  ].join('\n')
                : [
                    '## 交叉核验',
                    '- **增量核验**：确认仅剩降级分支未净化。',
                    '- **手打定位短句（脱敏）**：`重复的定位短句不应保留`',
                    '- **手打 RSI 短句（脱敏）**：`重复的RSI短句不应保留`'
                  ].join('\n')
            }))
          };
        }
      },
      stores: fx.stores
    });

    const deepRes = await dedupCoordinator.diagnoseTask({ threadId: fx.thread.id, depth: 'deep' });
    assert.equal(deepRes.ok, true);
    assert.match(deepRes.handoffMarkdown, /## 7\. 交叉核验与替代假设补充/);
    assert.doesNotMatch(deepRes.handoffMarkdown, /^## 交叉核验$/m);
    assert.doesNotMatch(deepRes.handoffMarkdown, /重复的定位短句不应保留/);
    assert.doesNotMatch(deepRes.handoffMarkdown, /重复的RSI短句不应保留/);
    assert.match(deepRes.handoffMarkdown, /主结论定位短句/);
    assert.match(deepRes.handoffMarkdown, /主结论RSI短句/);

    const autoRes = await dedupCoordinator.diagnoseTask({ threadId: fx.thread.id, depth: 'auto' });
    assert.equal(autoRes.ok, true);
    assert.equal(autoRes.depth, 'standard');
    assert.equal(capturedCalls.at(-1)?.tasks?.length, 1);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('end-to-end readonly task diagnostics runTask completes without observedActions ReferenceError and skips GitStateObserved checkpoints', async (t) => {
  const { runEvidenceProcess } = await import('../../desktop/scripts/goal-evidence-process.mjs');
  const { emitGoalResponse } = await import('../../desktop/scripts/goal-model-fixture.mjs');

  const fx = await setupStore();
  t.after(() => rm(fx.dir, { recursive: true, force: true }));
  const workspace = join(fx.dir, 'workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'README.md'), '# Fixture workspace\n', 'utf8');

  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain */ }
    return emitGoalResponse(res, {
      type: 'message',
      role: 'assistant',
      content: [{
        type: 'output_text',
        text: [
          '# DDA 任务问题根因定位报告（已脱敏）',
          '',
          '## 1. 任务与环境信息',
          `- 目标线程：${fx.thread.id}`,
          '',
          '## 最终结论（手打速记版）',
          '- **问题性质**：可代码修复（DDA Runtime 缺陷）',
          '- **手打定位结论**：构建失败源于测试夹具模拟的 SCOPE_VIOLATION。',
          '- **手打 RSI 改进**：补齐只读诊断收尾回归测试。'
        ].join('\n')
      }]
    });
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = await listenOnFetchablePort(server);

  const configPath = join(fx.dir, 'fixture-config.json');
  await writeFile(configPath, JSON.stringify({
    provider: 'openai',
    protocol: 'responses',
    model: 'fixture',
    endpoint: `http://127.0.0.1:${port}/model`,
    apiKeyEnv: 'DDA_DIAG_E2E_FIXTURE_KEY'
  }), 'utf8');

  const structuredDiagPrompt = [
    '问题定位（深度定位 · fixture）：「编译exe」',
    '',
    '请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。',
    '',
    '- 目标任务标题：编译exe',
    `- 目标 threadId：${fx.thread.id}`,
    '- 定位深度：standard（标准问题定位子Agent）',
    '',
    '要求：直接调用 `diagnostics.diagnose_task`（传入上述 `threadId` 与 `depth: "standard"`），无需修改任何工作区文件，最终直接输出脱敏后的完整中文 Markdown 根因定位报告。'
  ].join('\n');
  assert.equal(isReadonlyTaskDiagnosticsPrompt(structuredDiagPrompt), true);

  const run = await runEvidenceProcess(process.execPath, [
    'src/index.mjs', 'task',
    '--workspace', workspace,
    '--defer-workspace',
    '--config', configPath,
    '--trajectory-store', fx.stores.trajectoryPath,
    '--thread-store', fx.stores.threadPath,
    '--harness-event-store', fx.stores.harnessPath,
    '--execution-mode', 'CONTROLLED',
    '--events', 'stdout',
    '--prompt', structuredDiagPrompt
  ], {
    cwd: new URL('..', import.meta.url),
    env: {
      DDA_DIAG_E2E_FIXTURE_KEY: 'fixture',
      DDA_DATA_DIR: fx.dir,
      DDA_HARNESS_EVENT_STORE: fx.stores.harnessPath,
      DDA_CONTEXT_PROVIDER: 'journal',
      DDA_RELEASE_CHANNEL: 'WINDOWS_FULL_LOCAL',
      DDA_FAST_EXECUTION: '1'
    },
    timeoutMs: 60000,
    onStdoutLine(line, child) {
      try {
        const event = JSON.parse(line);
        if (event.kind === 'workspace.claim_requested' && event.payload?.requestId) {
          child.stdin.write(`${JSON.stringify({
            type: 'workspace.claim_result',
            requestId: event.payload.requestId,
            path: workspace
          })}\n`);
        }
        if (event.runId && typeof event.ok === 'boolean') child.stdin.end();
      } catch { /* ignore non-JSON lines */ }
    }
  });

  assert.equal(run.timedOut, false, `timed out | stdout=${run.stdout.slice(-1000)} | stderr=${run.stderr.slice(-500)}`);
  const lines = run.stdout.trim().split(/\r?\n/u).map((line) => JSON.parse(line));
  const claimEvent = lines.find((event) => event.kind === 'workspace.claim_requested');
  assert.equal(claimEvent?.payload?.readOnly, true);
  assert.equal(claimEvent?.payload?.preferPrimary, true);
  const terminal = lines.findLast((event) => typeof event.ok === 'boolean') ?? {};
  assert.equal(terminal.ok, true, JSON.stringify({ error: terminal.error, verification: terminal.verification, code: run.code, stderr: run.stderr }));
  assert.match(String(terminal.text ?? ''), /DDA 任务问题根因定位报告/);

  const profileEvents = lines.filter((event) => event.kind === 'execution_profile.selected');
  assert.equal(
    profileEvents.some((event) => event.payload?.reasonCode === 'TASK_DIAGNOSTICS_READONLY'),
    true,
    JSON.stringify(profileEvents)
  );

  const verifyStore = createHarnessEventStore({ storagePath: fx.stores.harnessPath });
  const diagRunEvents = (await verifyStore.list({ runId: terminal.runId }))
    .filter((event) => event.kind === 'GitStateObserved');
  assert.equal(diagRunEvents.length, 0, `expected 0 GitStateObserved events for readonly diagnostics run, got ${JSON.stringify(diagRunEvents)}`);
});

test('parseStructuredTaskDiagnosisCall extracts the outer target block and depth=deep even when an embedded title contains old standard bullets', () => {
  const nestedPrompt = [
    '问题定位：「请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。',
    '',
    '- 目标任务标题：编译exe',
    '- 目标 threadId：thread-9b3dba7b-6dc7-45d8-9995-93a61fdd960b',
    '- 定位深度：standard（标准问题定位子Agent）',
    '',
    '要求：直接调用 `diagnostics.diagnose_task`（传入上述 `threadI」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。',
    '',
    '- 目标任务标题：请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。',
    '',
    '- 目标任务标题：编译exe',
    '- 目标 threadId：thread-9b3dba7b-6dc7-45d8-9995-93a61fdd960b',
    '- 定位深度：standard（标准问题定位子Agent）',
    '',
    '要求：直接调用 `diagnostics.diagnose_task`（传入上述 `threadI',
    '- 目标 threadId：thread-6dc9b217-3646-46e9-98a6-6bcff6d6a8a3',
    '- 定位深度：deep（多子Agent深度交叉排查）',
    '- 指定定位模型：deepseek-v4.1-flash',
    '',
    '要求：直接调用 `diagnostics.diagnose_task`（传入上述 `threadId`、`depth: "deep"` 与 `modelId: "deepseek-v4.1-flash"`），无需修改任何工作区文件。'
  ].join('\n');

  assert.deepEqual(parseStructuredTaskDiagnosisCall(nestedPrompt), {
    threadId: 'thread-6dc9b217-3646-46e9-98a6-6bcff6d6a8a3',
    depth: 'deep',
    modelId: 'deepseek-v4.1-flash'
  });

  // Back-to-back nested bullets without blank lines must not leak inner threadId/modelId into an outer runId-only block.
  const backToBackPrompt = [
    '问题定位：「旧定位」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位。',
    '- 目标任务标题：旧任务',
    '- 目标 threadId：thread-old-1',
    '- 定位深度：standard（标准问题定位子Agent）',
    '- 指定定位模型：old-model',
    '- 指定 runId：run-new-target-9',
    '- 定位深度：deep（多子Agent深度交叉排查）',
    '',
    '要求：直接调用 `diagnostics.diagnose_task`（传入上述 `runId` 与 `depth: "deep"`），无需修改任何工作区文件。'
  ].join('\n');

  assert.deepEqual(parseStructuredTaskDiagnosisCall(backToBackPrompt), {
    runId: 'run-new-target-9',
    depth: 'deep'
  });
});

test('taskRunner enforces structured depth=deep, threadId, modelId and merges symptom when images are attached', async (t) => {
  const structuredPrompt = [
    '问题定位：「编译exe」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。',
    '',
    '- 目标任务标题：编译exe',
    '- 目标 threadId：thread-target-deep-1',
    '- 定位深度：deep（多子Agent深度交叉排查）',
    '- 指定定位模型：deepseek-v4.1-flash',
    '- 用户补充现场现象：窗口卡住',
    '- 附带截图说明：已随本消息附上报错/异常截图，请结合截图中的关键报错信息一并传入 diagnostics.diagnose_task 的 symptom 参数进行交叉定位。',
    '',
    '要求：直接调用 `diagnostics.diagnose_task`（传入上述 `threadId`、`depth: "deep"` 与 `modelId: "deepseek-v4.1-flash"`），无需修改任何工作区文件。'
  ].join('\n');

  const registry = createToolRegistry({ allowSideEffects: false });
  const capturedInputs = [];
  const expectedReport = '# DDA 任务问题根因定位报告（已脱敏）\n\n## 1. 任务与环境信息\n- OK\n\n## 最终结论（手打速记版）\n- **问题性质**：不可代码修复（外部网络）\n- **手打定位结论**：无需改代码：连接超时。\n- **手打 RSI 改进**：联网护栏：优化超时提示。';
  registry.register({
    name: 'diagnostics.diagnose_task',
    description: 'Diagnose a task',
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
        depth: { type: 'string' },
        modelId: { type: 'string' },
        symptom: { type: 'string' }
      },
      additionalProperties: false
    },
    readOnly: true,
    handler: async (input) => {
      capturedInputs.push(input);
      return { ok: true, fallbackUsed: false, handoffMarkdown: expectedReport };
    }
  });

  let modelCalls = 0;
  const provider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'mock-vision',
    supportsVision: true,
    async *stream() {
      modelCalls += 1;
      if (modelCalls === 1) {
        yield {
          type: 'tool-call',
          index: 0,
          id: 'call-diag-with-img-1',
          name: 'diagnostics.diagnose_task',
          arguments: JSON.stringify({
            threadId: 'thread-wrong-from-model',
            symptom: '截图显示连接超时'
          })
        };
        yield { type: 'finish', reason: { kind: 'tool_calls' } };
        return;
      }
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };

  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(toolRegistryPlugin(registry));
  await ctx.plugin(cordisPlugin((inner) => inner.provide('modelProvider', provider)));
  await ctx.plugin(taskRunnerPlugin);

  const result = await ctx.taskRunner.run({
    prompt: structuredPrompt,
    originalGoal: structuredPrompt,
    images: [{ name: 'err.png', mediaType: 'image/png', dataBase64: 'iVBORw0KGgo=' }],
    toolRegistry: registry,
    modelProvider: provider,
    readOnlyStep: true,
    workspace: { granted: false, entries: [] }
  });

  assert.equal(modelCalls, 1);
  assert.equal(capturedInputs.length, 1);
  assert.deepEqual(capturedInputs[0], {
    threadId: 'thread-target-deep-1',
    depth: 'deep',
    modelId: 'deepseek-v4.1-flash',
    symptom: '窗口卡住 | 截图显示连接超时'
  });
  assert.equal(result.hostDirectDiagnosisHandoff, true);
  assert.equal(result.text, expectedReport);
});

test('task-runner delivers offline diagnostics handoffMarkdown when subagent hits MODEL_TRANSPORT without crashing in round 2', async (t) => {
  const structuredPrompt = [
    '问题定位（深度定位 · deepseek-v4.1-flash）：「请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。',
    '',
    '- 目标任务标题：编译exe',
    '- 目标 threadId：thread-offline-fallback-1',
    '- 定位深度：standard（标准问题定位子Agent）',
    '',
    '要求：直接调用 `diagnostics.diagnose_task`（传入上述 `threadId` 与 `depth: "standard"`），无需修改任何工作区文件，最终直接输出脱敏后的完整中文 Markdown 根因定位报告。'
  ].join('\n');
  const offlineReport = [
    '# DDA 任务问题根因定位报告（已脱敏）',
    '',
    '## 1. 任务与环境信息',
    '- 目标 threadId：thread-offline-fallback-1',
    '## 2. 问题现象与直接报错',
    '- 离线证据：SAFETY_WORKSPACE_NOT_FOUND'
  ].join('\n');

  const registry = createToolRegistry({ allowSideEffects: false });
  registry.register({
    name: 'diagnostics.diagnose_task',
    description: 'Diagnose task',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: {
        threadId: { type: 'string' },
        depth: { type: 'string' },
        modelId: { type: 'string' },
        symptom: { type: 'string' }
      },
      additionalProperties: false
    },
    handler: async () => ({
      ok: true,
      fallbackUsed: true,
      subagents: [{ id: 'diag_rc_1', name: '问题定位子Agent', ok: false, state: 'FAILED', errorCode: 'MODEL_TRANSPORT' }],
      handoffMarkdown: offlineReport
    })
  });

  let modelCalls = 0;
  const provider = {
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    async *stream() {
      modelCalls += 1;
      const err = new Error('MODEL_TRANSPORT');
      err.transportPhase = 'CONNECT';
      throw err;
    }
  };

  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(toolRegistryPlugin(registry));
  await ctx.plugin(cordisPlugin((inner) => inner.provide('modelProvider', provider)));
  await ctx.plugin(taskRunnerPlugin);

  const result = await ctx.taskRunner.run({
    prompt: structuredPrompt,
    originalGoal: structuredPrompt,
    toolRegistry: registry,
    modelProvider: provider,
    readOnlyStep: true,
    workspace: { granted: false, entries: [] }
  });

  assert.equal(modelCalls, 0);
  assert.equal(result.hostDirectDiagnosisHandoff, true);
  assert.equal(result.hostOfflineDiagnosisFallback, true);
  assert.match(result.text, /模型连接暂不可用/);
  assert.match(result.text, /SAFETY_WORKSPACE_NOT_FOUND/);
});

test('deep synthesis calibrates final 手打 RSI 改进 when correlator flags contradiction or provides 建议手打 RSI 校准', async () => {
  const fx = await setupStore();
  try {
    const coordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-deep-calibrate',
      subagentCoordinator: {
        async runParallel(input) {
          return {
            ok: true,
            results: input.tasks.map((task) => ({
              id: task.id,
              name: task.name,
              ok: true,
              state: 'SUCCEEDED',
              summary: task.id.startsWith('diag_rc_')
                ? [
                    '# DDA 任务问题根因定位报告（已脱敏）',
                    '',
                    '## 3. 根因定位结论',
                    '- **可修复性判定**：不可代码修复（外部站点反爬）',
                    '',
                    '## 最终结论（手打速记版）',
                    '- **问题性质**：不可代码修复（外部站点反爬）',
                    '- **手打定位结论**：无需改代码：两站 403 反爬验证页已换源成功。',
                    '- **手打 RSI 改进**：web.fetch 403 反爬记负缓存并提示改走 web.search，补回归单测。'
                  ].join('\n')
                : [
                    '- **手打结论核查**：手打 RSI 改进与源码有矛盾（URL 级负缓存已实现），建议改写为「为同域同错误类扩展人机校验冷却与预算并校准提示」。',
                    '- **建议手打 RSI 校准**：联网护栏：扩展403反爬同域跨URL冷却并补单测。'
                  ].join('\n')
            }))
          };
        }
      },
      stores: fx.stores
    });
    const res = await coordinator.diagnoseTask({ threadId: fx.thread.id, depth: 'deep' });
    assert.equal(res.ok, true);
    assert.match(res.handoffMarkdown, /- \*\*手打 RSI 改进\*\*：联网护栏：扩展403反爬同域跨URL冷却并补单测。/);
    assert.doesNotMatch(res.handoffMarkdown, /建议手打 RSI 校准/);
    assert.doesNotMatch(res.handoffMarkdown, /手打 RSI 改进与源码有矛盾/);
    assert.match(res.handoffMarkdown, /已按源码契约校准末尾手打 RSI 改进/);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('diagnostics.aggregate_rsi is registered as read-only and passes strict ToolRegistry JSON validation', async () => {
  const fx = await setupStore();
  try {
    const coordinator = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-agg-rsi',
      stores: fx.stores
    });
    const registry = createToolRegistry({ allowSideEffects: false });
    registerDiagnosisTools(registry, coordinator);

    const def = registry.list().find((tool) => tool.name === 'diagnostics.aggregate_rsi');
    assert.ok(def, 'expected diagnostics.aggregate_rsi to be registered');
    assert.equal(def.readOnly, true);

    const result = await registry.invoke('diagnostics.aggregate_rsi', { limit: 10 });
    assert.equal(result.ok, true);
    assert.equal(result.schemaVersion, 'dda.rsi_cohort_summary.v1');
    assert.ok(Array.isArray(result.rsiBacklog));
    assert.equal(result.redactionApplied, true);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('diagnosis subagent calibrates fixability/root-cause/RSI, runs adaptive round budgets, and triggers bounded Stage-2 followup repair on grounding failure', async () => {
  const fx = await setupStore();
  const wsDir = await mkdtemp(join(tmpdir(), 'dda-diag-followup-'));
  try {
    await mkdir(join(wsDir, 'runtime', 'src'), { recursive: true });
    await writeFile(
      join(wsDir, 'runtime', 'src', 'real-target.mjs'),
      'export function realCheck() {\n  return true;\n}\n',
      'utf8'
    );

    // 1. Multi-field calibration unifies Section 3 + Final Conclusion
    const calibratedCoord = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-multicalib',
      subagentCoordinator: {
        async runParallel(input) {
          return {
            ok: true,
            results: input.tasks.map((task) => ({
              id: task.id,
              name: task.name,
              ok: true,
              state: 'SUCCEEDED',
              summary: task.id.startsWith('diag_rc_')
                ? [
                    '# DDA 任务问题根因定位报告（已脱敏）',
                    '## 1. 任务与环境信息',
                    '- OK',
                    '## 2. 问题现象与直接报错',
                    '- SCOPE_VIOLATION',
                    '## 3. 根因定位结论',
                    '- **可修复性判定**：可代码修复（DDA 缺陷）',
                    '- **已排除的替代假设**：已排除外部网络异常。',
                    '## 4. 关键证据链（已脱敏）',
                    '- SCOPE_VIOLATION',
                    '## 5. 最小复现线索与修复建议',
                    '- sanitizedArgs={}',
                    '## 6. RSI 改进建议（递归自我改进 / 防复发演进）',
                    '- **[MEDIUM][护栏] 统一归一化**：目标改造面｜最小验证探针',
                    '## 最终结论（手打速记版）',
                    '- **问题性质**：可代码修复（DDA Runtime 缺陷）',
                    '- **手打定位结论**：错误的主结论。',
                    '- **手打 RSI 改进**：错误的RSI结论。'
                  ].join('\n')
                : [
                    '- **核验说明**：当前源码已修复，属历史旧版运行问题。',
                    '- **建议可修复性校准**：不可代码修复（历史旧版缺陷，当前源码已修复）',
                    '- **建议手打定位校准**：无需改代码：旧版路径归一化误报，当前源码已修复。',
                    '- **建议手打 RSI 校准**：回归护栏：补充跨平台路径大小写归一化回归单测。'
                  ].join('\n')
            }))
          };
        }
      },
      stores: { ...fx.stores, workspaceRoot: wsDir }
    });
    const calibrated = await calibratedCoord.diagnoseTask({ threadId: fx.thread.id, depth: 'deep' });
    assert.equal(calibrated.ok, true);
    assert.match(calibrated.handoffMarkdown, /## 3\.[\s\S]*不可代码修复（历史旧版缺陷，当前源码已修复）/);
    assert.match(calibrated.handoffMarkdown, /- \*\*问题性质\*\*：不可代码修复（历史旧版缺陷，当前源码已修复）/);
    assert.match(calibrated.handoffMarkdown, /- \*\*手打定位结论\*\*：无需改代码：旧版路径归一化误报，当前源码已修复。/);
    assert.match(calibrated.handoffMarkdown, /- \*\*手打 RSI 改进\*\*：回归护栏：补充跨平台路径大小写归一化回归单测。/);
    assert.doesNotMatch(calibrated.handoffMarkdown, /建议可修复性校准|建议手打定位校准/);
    assert.equal(calibrated.diagnosisQuality?.groundingOk, true);
    assert.ok(calibrated.diagnosisQuality?.score >= 90, JSON.stringify(calibrated.diagnosisQuality));

    // 2. Stage-2 followup repair fixes an unverified file citation and raises quality score
    const followupMessages = [];
    const repairCoord = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-followup-repair',
      subagentCoordinator: {
        async runParallel(input) {
          return {
            ok: true,
            results: input.tasks.map((task) => ({
              id: task.id,
              name: task.name,
              ok: true,
              state: 'SUCCEEDED',
              summary: [
                '# DDA 任务问题根因定位报告（已脱敏）',
                '## 1. 任务与环境信息',
                '- OK',
                '## 2. 问题现象与直接报错',
                '- SCOPE_VIOLATION',
                '## 3. 根因定位结论',
                '- **可修复性判定**：可代码修复（DDA 缺陷）',
                '- 引用了幻觉文件 `runtime/src/does-not-exist.mjs:12`',
                '- **已排除的替代假设**：已排除外部网络。',
                '## 4. 关键证据链（已脱敏）',
                '- seq=1 SCOPE_VIOLATION',
                '## 5. 最小复现线索与修复建议',
                '- sanitizedArgs={}',
                '## 6. RSI 改进建议（递归自我改进 / 防复发演进）',
                '- **[HIGH][护栏] 修复校验**：目标改造面｜最小验证探针',
                '## 最终结论（手打速记版）',
                '- **问题性质**：可代码修复（DDA 缺陷）',
                '- **手打定位结论**：real-target 越界误报需修复。',
                '- **手打 RSI 改进**：租约护栏：补充路径归一化校验单测。'
              ].join('\n')
            }))
          };
        },
        async followup(input) {
          followupMessages.push(input.message);
          return {
            id: input.subagentId,
            ok: true,
            status: 'SUCCEEDED',
            summary: [
              '# DDA 任务问题根因定位报告（已脱敏）',
              '## 1. 任务与环境信息',
              '- OK',
              '## 2. 问题现象与直接报错',
              '- SCOPE_VIOLATION',
              '## 3. 根因定位结论',
              '- **可修复性判定**：可代码修复（DDA 缺陷）',
              '- 已核实源码：`runtime/src/real-target.mjs:1-3` 的 `realCheck()`，当前源码仍存在未覆盖分支。',
              '- **已排除的替代假设**：已排除外部网络异常。',
              '## 4. 关键证据链（已脱敏）',
              '- seq=1 SCOPE_VIOLATION',
              '## 5. 最小复现线索与修复建议',
              '- 脱敏最小复现样本：sanitizedArgs={}',
              '## 6. RSI 改进建议（递归自我改进 / 防复发演进）',
              '- **[HIGH][护栏] 修复校验**：目标改造面 `runtime/src/real-target.mjs`｜最小验证探针：补充单测。',
              '## 最终结论（手打速记版）',
              '- **问题性质**：可代码修复（DDA 缺陷）',
              '- **手打定位结论**：real-target 越界误报需修复。',
              '- **手打 RSI 改进**：租约护栏：补充路径归一化校验单测。'
            ].join('\n')
          };
        }
      },
      stores: { ...fx.stores, workspaceRoot: wsDir }
    });
    const repaired = await repairCoord.diagnoseTask({ threadId: fx.thread.id, depth: 'standard' });
    assert.equal(repaired.ok, true);
    assert.equal(followupMessages.length, 1);
    assert.match(followupMessages[0], /does-not-exist\.mjs/);
    assert.equal(repaired.diagnosisQuality?.repairFollowupUsed, true);
    assert.equal(repaired.diagnosisQuality?.groundingOk, true);
    assert.ok(repaired.diagnosisQuality?.score >= 95, JSON.stringify(repaired.diagnosisQuality));
    assert.match(repaired.handoffMarkdown, /runtime\/src\/real-target\.mjs:1-3/);
    assert.doesNotMatch(repaired.handoffMarkdown, /does-not-exist\.mjs/);

    // 3. Correlator truncated calibration must not overwrite a complete <50-char primary root-cause line
    const noTruncOverwriteCoord = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-no-trunc-overwrite',
      subagentCoordinator: {
        async runParallel(input) {
          return {
            ok: true,
            results: input.tasks.map((task) => ({
              id: task.id,
              name: task.name,
              ok: true,
              state: 'SUCCEEDED',
              summary: task.id.startsWith('diag_rc_')
                ? [
                    '# DDA 任务问题根因定位报告（已脱敏）',
                    '## 1. 任务与环境信息',
                    '- OK',
                    '## 2. 问题现象与直接报错',
                    '- SCOPE_VIOLATION',
                    '## 3. 根因定位结论',
                    '- **可修复性判定**：不可代码修复（历史旧版缺陷，当前源码已修复）',
                    '- **已排除的替代假设**：已排除外部网络异常。',
                    '## 4. 关键证据链（已脱敏）',
                    '- seq=1 SCOPE_VIOLATION',
                    '## 5. 最小复现线索与修复建议',
                    '- sanitizedArgs={}',
                    '## 6. RSI 改进建议（递归自我改进 / 防复发演进）',
                    '- **[MEDIUM][护栏] 统一归一化**：目标改造面｜最小验证探针',
                    '## 最终结论（手打速记版）',
                    '- **问题性质**：不可代码修复（历史旧版缺陷，当前源码已修复）',
                    '- **手打定位结论**：无需改代码：旧版残留退役侧车致打包缺文件。',
                    '- **手打 RSI 改进**：构建前增加退役侧车探针与同目标失败熔断。'
                  ].join('\n')
                : [
                    '- **核验结论**：主因一致，属历史旧版缺陷。',
                    '- **建议手打定位校准**：旧版 v0.1.14 残留已退役 openviking-server 侧车致 Tauri 打包缺少可执行文件且未触发编译导致退出码 1'
                  ].join('\n')
            }))
          };
        }
      },
      stores: { ...fx.stores, workspaceRoot: wsDir }
    });
    const kept = await noTruncOverwriteCoord.diagnoseTask({ threadId: fx.thread.id, depth: 'deep' });
    assert.equal(kept.ok, true);
    assert.match(kept.handoffMarkdown, /- \*\*手打定位结论\*\*：无需改代码：旧版残留退役侧车致打包缺文件。/);
    assert.doesNotMatch(kept.handoffMarkdown, /…/);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
    await rm(wsDir, { recursive: true, force: true });
  }
});

test('diagnosis subagent playbooks enforce restricted-windows-executor routing, task-runner schema guidance awareness, and multi-taxonomy primary-first short summaries', async () => {
  const fx = await setupStore();
  try {
    const eventStore = createHarnessEventStore({ storagePath: fx.stores.harnessPath });
    const trajectory = createTrajectoryStore(fx.stores.trajectoryPath, { harnessEventStore: eventStore });
    await trajectory.append({
      runId: fx.runId,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'presentation.patch',
        ok: false,
        errorCode: 'TOOL_INVALID_INPUT',
        message: 'input.ops[0].slide.stages[0].name is not allowed'
      }
    });
    await trajectory.append({
      runId: fx.runId,
      kind: 'ActionFailed',
      payload: {
        capability: 'shell.execute',
        command: 'python',
        args: ['-c', 'print("•")'],
        exitCode: 1,
        errorCode: 'EXECUTOR_RESULT_FAILED',
        message: "UnicodeEncodeError: 'gbk' codec can't encode character '\\u2022'"
      }
    });

    const captured = [];
    const coord = createDiagnosisSubagentCoordinator({
      runId: 'run-parent-playbook-check',
      subagentCoordinator: {
        async runParallel(input) {
          captured.push(input);
          return {
            ok: true,
            results: input.tasks.map((task) => ({
              id: task.id,
              name: task.name,
              ok: true,
              state: 'SUCCEEDED',
              summary: task.id.startsWith('diag_rc_')
                ? '# DDA 任务问题根因定位报告（已脱敏）\n## 1. 任务与环境信息\n- OK\n## 最终结论（手打速记版）\n- **问题性质**：可代码修复（DDA 缺陷）\n- **手打定位结论**：presentation参数越界×4+pythonGBK×1\n- **手打 RSI 改进**：对齐promptSchema别名并注入win32 UTF-8。'
                : '- 核验一致。'
            }))
          };
        }
      },
      stores: fx.stores
    });

    const res = await coord.diagnoseTask({ threadId: fx.thread.id, depth: 'deep' });
    assert.equal(res.ok, true);
    const forensicsGoal = captured[0].tasks[0].goal;
    const correlatorGoal = captured[0].tasks[1].goal;
    assert.match(forensicsGoal, /restricted-windows-executor\.mjs/);
    assert.match(forensicsGoal, /buildToolInputSchemaGuidance/);
    assert.match(forensicsGoal, /promptSchema/);
    assert.match(forensicsGoal, /主因×N\+次因×M/);
    assert.match(correlatorGoal, /restricted-windows-executor\.mjs/);
    assert.match(correlatorGoal, /task-runner\.mjs/);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});
