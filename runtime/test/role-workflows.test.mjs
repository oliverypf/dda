import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  annualReviewPlanningWorkflow,
  expertCouncilWorkflow,
  isAnnualReviewPlanningPrompt,
  isStrategicPlanningPrompt,
  matchesWorkflowPrompt,
  presentationPluginManifest,
  presentationWorkflow,
  resolveRoleWorkflows,
  roleWorkflowRefs,
  strategicPlanningWorkflow,
  validateWorkflow
} from '../src/role-workflows.mjs';
import { classifyDeepThinkingTask } from '../src/plugins/task-runner.mjs';
import { listBuiltinSkills } from '../src/skill-tools.mjs';
import { validateModelConfig } from '../src/model-config.mjs';
import { validatePluginManifest } from '../src/plugin-loader.mjs';
import { manifests } from '../src/host/session-environment.mjs';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { createTrajectoryStore } from '../src/trajectory-store.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

const run = (args, env = {}) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['src/index.mjs', ...args], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', (code) => resolve({ code, stdout, stderr }));
});

test('validateWorkflow accepts valid skill/agent/executor definitions and rejects malformed ones', () => {
  assert.doesNotThrow(() => validateWorkflow(presentationWorkflow));
  assert.doesNotThrow(() => validateWorkflow({
    id: 'custom-executor',
    type: 'executor',
    workflow: {
      roles: ['executor'],
      instructions: 'Run only bounded workspace tools.',
      tools: ['workspace.read', 'file.write']
    }
  }));

  // Executor without tools or bound to non-executor role is rejected
  assert.throws(() => validateWorkflow({
    id: 'bad-exec',
    type: 'executor',
    workflow: { roles: ['executor'], instructions: 'No tools declared.' }
  }), /PLUGIN_ROLE_WORKFLOW_INVALID:bad-exec/);

  assert.throws(() => validateWorkflow({
    id: 'bad-exec-role',
    type: 'executor',
    workflow: { roles: ['planner'], instructions: 'Wrong role.', tools: ['workspace.read'] }
  }), /PLUGIN_ROLE_WORKFLOW_INVALID:bad-exec-role/);

  // Non-workflow contribution type (e.g. verifier) cannot attach workflow
  assert.throws(() => validateWorkflow({
    id: 'bad-verifier',
    type: 'verifier',
    workflow: { roles: ['executor'], instructions: 'Not allowed on verifier.' }
  }), /PLUGIN_ROLE_WORKFLOW_INVALID:bad-verifier/);

  // validatePluginManifest validates contribution workflows fail-closed
  assert.throws(() => validatePluginManifest({
    schemaVersion: '1.0',
    id: 'com.example.bad-skill',
    name: 'Bad Skill',
    version: '1.0.0',
    contributions: [{
      id: 'broken-skill',
      type: 'skill',
      capabilities: [],
      permissions: [],
      workflow: { roles: ['executor'], instructions: '' }
    }]
  }), /PLUGIN_ROLE_WORKFLOW_INVALID:broken-skill/);
});

test('roleWorkflowRefs and validateModelConfig validate workflow-only and combined roleBindings', () => {
  const workflowOnly = validateModelConfig({
    provider: 'deepseek',
    model: 'deepseek-chat',
    roleBindings: {
      executor: { skill: 'presentation-workflows:presentation-authoring' }
    }
  });
  assert.deepEqual(workflowOnly.roleBindings.executor, {
    skill: 'presentation-workflows:presentation-authoring'
  });

  const combined = validateModelConfig({
    provider: 'deepseek',
    model: 'deepseek-chat',
    roleBindings: {
      executor: {
        modelId: 'fast-model',
        skill: 'presentation-workflows:presentation-authoring',
        agentProfile: 'task-runner'
      }
    }
  });
  assert.equal(combined.roleBindings.executor.skill, 'presentation-workflows:presentation-authoring');
  assert.equal(combined.roleBindings.executor.agentProfile, 'task-runner');
  assert.equal(combined.roleBindings.executor.modelId, 'fast-model');
  assert.equal(combined.roleBindings.executor.selector, 'PINNED');

  // executorId is only permitted on executor role
  assert.throws(() => roleWorkflowRefs({ executorId: 'windows-restricted-executor' }, 'planner'),
    /ROLE_WORKFLOW_BINDING_INVALID:planner\.executorId/);
});

test('matchesWorkflowPrompt matches Chinese and English PPT prompts without false positives', () => {
  const terms = presentationWorkflow.workflow.matches;
  for (const positive of [
    '写一个介绍dda的ppt',
    '写一个介绍dda的胶片，要有图',
    '帮我做一个 10 页 PPT',
    '修改 docs/dda-project-intro.pptx 的第 3 页',
    'Create a PowerPoint slide deck for Q4 review',
    '把 README 整理成演示文稿',
    '优化这份幻灯片的排版'
  ]) {
    assert.equal(matchesWorkflowPrompt(positive, terms), true, `Expected match for: ${positive}`);
  }

  for (const negative of [
    '修复 git commit scope 的 bug',
    'Check my appt tomorrow afternoon',
    'Refactor presentation layer CSS styles',
    '检查 README.md 的标题'
  ]) {
    assert.equal(matchesWorkflowPrompt(negative, terms), false, `Unexpected match for: ${negative}`);
  }
});

test('resolveRoleWorkflows auto-matches built-in PPT skill even without explicit roleBindings and honors explicit refs', () => {
  const builtinManifests = manifests();
  assert.ok(builtinManifests.some((m) => m.id === 'presentation-workflows'));

  const toolNames = new Set([
    'workspace.list', 'workspace.read', 'workspace.focus', 'workspace.inspect_binary',
    'shell.execute', 'file.write', 'file.patch', 'file.diff', 'test.execute'
  ]);

  // Auto-match with empty bindings (default user configuration)
  const autoPpt = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '写一个介绍dda的ppt',
    toolNames
  });
  assert.deepEqual(autoPpt.executor?.refs, ['presentation-workflows:presentation-authoring']);
  assert.match(autoPpt.executor.instructions, /\[presentation-workflows:presentation-authoring\]/);
  assert.match(autoPpt.executor.instructions, /Never overwrite or replace an existing \.pptx file by default/);
  assert.match(autoPpt.executor.instructions, /Do not scan the workspace for unrelated \.pptx files or mention them/);
  assert.doesNotMatch(autoPpt.executor.instructions, /build-project-pptx\.mjs/);
  assert.match(autoPpt.executor.instructions, /Never silently re-run a hardcoded legacy build script/);
  assert.match(autoPpt.executor.instructions, /presentation\.inspect_style/);
  assert.match(autoPpt.executor.instructions, /referenceStylePath/);
  assert.match(autoPpt.executor.instructions, /huawei-exec/);
  assert.match(autoPpt.executor.instructions, /Action Titles/);
  assert.match(autoPpt.executor.instructions, /70\/20\/8/);
  assert.match(autoPpt.executor.instructions, /CHART_VANITY_COUNT/);
  assert.match(autoPpt.executor.instructions, /CHART_EXTREME_SKEW/);
  assert.match(autoPpt.executor.instructions, /REDUNDANT_PREFIX/);
  assert.match(autoPpt.executor.instructions, /DOUBLE_BOTTOM_BANNER/);
  assert.match(autoPpt.executor.instructions, /PROMISE_DELIVERY_GAP/);
  assert.match(autoPpt.executor.instructions, /SEQUENCE_LABEL_TOO_LONG/);
  assert.match(autoPpt.executor.instructions, /SECTION_NUMBERING_CONFLICT/);
  assert.match(autoPpt.executor.instructions, /DIAGRAM_SVG_LEGIBILITY/);
  assert.match(autoPpt.executor.instructions, /NEVER plot raw directory\/file\/module counts/);
  assert.match(autoPpt.executor.instructions, /General vs\. Repo-specific/);
  assert.match(autoPpt.executor.instructions, /ONLY for repo-specific decks/);
  assert.match(autoPpt.executor.instructions, /updates this run's file in place/);

  // 胶片 wording auto-matches presentation-authoring with default Huawei style instructions
  const jiaopianPpt = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '写一个介绍dda的胶片，要有图',
    toolNames
  });
  assert.deepEqual(jiaopianPpt.executor?.refs, ['presentation-workflows:presentation-authoring']);
  assert.match(jiaopianPpt.executor.instructions, /huawei-exec/);

  // Auto-match still works when roleBindings.executor is a string model shorthand
  const stringBindingPpt = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: { executor: 'deepseek-v4.1-flash' },
    prompt: '生成一份项目介绍PPT',
    toolNames
  });
  assert.deepEqual(stringBindingPpt.executor?.refs, ['presentation-workflows:presentation-authoring']);

  // Huawei-style PPT prompt auto-matches BOTH presentation-authoring and huawei-presentation-style
  const huaweiPpt = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '按华为风格写一个介绍dda的ppt',
    toolNames
  });
  assert.deepEqual(huaweiPpt.executor?.refs, [
    'presentation-workflows:huawei-presentation-style',
    'presentation-workflows:presentation-authoring'
  ]);
  assert.match(huaweiPpt.executor.instructions, /huawei-exec/);
  assert.match(huaweiPpt.executor.instructions, /huawei-keynote/);
  assert.match(huaweiPpt.executor.instructions, /Action Titles/);
  assert.match(huaweiPpt.executor.instructions, /70\/20\/8/);
  assert.match(huaweiPpt.executor.instructions, /Anti-Void/);
  assert.match(huaweiPpt.executor.instructions, /direction="LR"/);
  assert.match(huaweiPpt.executor.instructions, /highlight\.bullets/);
  assert.match(huaweiPpt.executor.instructions, /不含实施计划/);
  assert.match(huaweiPpt.executor.instructions, /No Implementation Plan/);
  assert.doesNotMatch(huaweiPpt.executor.instructions, /visualize quarterly\/phased execution with `roadmap`/);

  // Meta-improvement prompt targeting Huawei PPT style routes to engineering, NOT PPT authoring
  const huaweiStyleFix = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: 'dda的华为风格ppt不太符合华为风格，改进它',
    toolNames
  });
  assert.deepEqual(huaweiStyleFix.executor?.refs, ['coding-workflows:software-engineering']);

  // Non-PPT prompt selects nothing by default
  const nonPpt = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '检查 README.md 是否有拼写错误',
    toolNames
  });
  assert.deepEqual(nonPpt, {});

  // Explicit executorId + skill binding surfaces tools allowlist and both instructions
  const customExecutorManifest = {
    id: 'custom-slides-exec',
    contributions: [{
      id: 'slides-runner',
      type: 'executor',
      workflow: {
        roles: ['executor'],
        instructions: 'Use only workspace.read and file.write for slides.',
        tools: ['workspace.read', 'file.write']
      }
    }]
  };
  const explicit = resolveRoleWorkflows({
    manifests: [presentationPluginManifest(), customExecutorManifest],
    bindings: {
      executor: {
        skill: 'presentation-workflows:presentation-authoring',
        executorId: 'custom-slides-exec:slides-runner'
      }
    },
    prompt: '任意无关提示词',
    toolNames
  });
  assert.deepEqual(explicit.executor.refs, [
    'presentation-workflows:presentation-authoring',
    'custom-slides-exec:slides-runner'
  ]);
  assert.deepEqual(explicit.executor.tools, ['workspace.read', 'file.write']);

  // Unknown explicit skill ref fails closed
  assert.throws(() => resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: { executor: { skill: 'missing:skill' } },
    prompt: 'test',
    toolNames
  }), /ROLE_WORKFLOW_UNAVAILABLE:executor\.skill:missing:skill/);
});

test('runTask injects matched PPT skill instructions and emits RoleWorkflowsSelected only for matching prompts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hmcodex-role-workflows-'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'README.md'), '# dda demo\n', 'utf8');

  const capturedModelRequests = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url?.endsWith('/jev')) {
      const preferred = {
        actionGate: 'ALLOW',
        evidence: 'SUFFICIENT',
        failureType: 'NONE',
        test: 'NONE',
        escalation: 'LOCAL_CONTINUE',
        verification: 'PASS',
        stop: 'STOP_SUCCESS'
      };
      const answers = Object.fromEntries(Object.entries(body.questions ?? {}).map(([name, question]) => {
        const criteria = question?.criteria ?? {};
        const choice = preferred[name] ?? Object.keys(criteria)[0];
        return [name, choice === undefined ? null : { choice }];
      }));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ answers }));
      return;
    }
    capturedModelRequests.push(body);
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    response.write('data: {"choices":[{"delta":{"content":"workflow check complete"},"finish_reason":null}]}\n\n');
    response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
    response.end('data: [DONE]\n\n');
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const baseEnv = {
    LOCALAPPDATA: root,
    APPDATA: root,
    XDG_CONFIG_HOME: root,
    XDG_DATA_HOME: root,
    DDA_DATA_DIR: root,
    DEEPSEEK_API_KEY: 'test-key',
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`,
    DDA_JEV_ENABLED: '1',
    DDA_JEV_ENFORCE: '1',
    DDA_JEV_ENDPOINT: `http://127.0.0.1:${address.port}/jev`,
    DDA_JEV_API_KEY_ENV: 'DDA_TEST_JEV_KEY',
    DDA_TEST_JEV_KEY: 'workflow-jev-key'
  };

  const parseNdjson = (output) => output.trim().split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line));

  // 1. PPT prompt should auto-select presentation-workflows:presentation-authoring
  const pptTrajectory = join(root, 'ppt-trajectory.jsonl');
  const pptDb = join(root, 'ppt-state.db');
  const pptRun = await run([
    'task', '--provider', 'deepseek', '--events', 'stdout',
    '--harness-event-store', pptDb,
    '--prompt', '帮我梳理一份介绍 dda 的 PPT 大纲（只输出文字方案，暂不生成文件）',
    '--workspace', workspace
  ], {
    ...baseEnv,
    DDA_TRAJECTORY_STORE: pptTrajectory,
    DDA_HARNESS_EVENT_STORE: pptDb,
    DDA_DECISION_TRACE_STORE: join(root, 'ppt-decision-trace.json')
  });
  assert.equal(pptRun.code, 0, `${pptRun.stderr}\n${pptRun.stdout}`);
  const pptStream = parseNdjson(pptRun.stdout);
  const pptPayload = pptStream.findLast((item) => typeof item.ok === 'boolean');
  assert.equal(pptPayload?.ok, true);
  assert.deepEqual(pptPayload.roleWorkflows, {
    executor: ['presentation-workflows:presentation-authoring']
  });
  const workflowEvent = pptStream.find((item) => item.kind === 'role.workflows_selected');
  assert.deepEqual(workflowEvent?.payload?.roles, {
    executor: ['presentation-workflows:presentation-authoring']
  });

  const pptPromptText = JSON.stringify(capturedModelRequests.at(-1)?.messages ?? []);
  assert.match(pptPromptText, /Bound role workflow/);
  assert.match(pptPromptText, /presentation-workflows:presentation-authoring/);

  const eventStore = createHarnessEventStore({ storagePath: pptDb });
  await eventStore.load();
  const trajectory = createTrajectoryStore(pptTrajectory, { harnessEventStore: eventStore });
  const pptEvents = await trajectory.list();
  const selectedEvent = pptEvents.find((event) => event.kind === 'RoleWorkflowsSelected');
  assert.ok(selectedEvent, 'expected RoleWorkflowsSelected in durable trajectory store');
  assert.deepEqual(selectedEvent.payload?.roles, {
    executor: ['presentation-workflows:presentation-authoring']
  });

  // 2. Non-PPT prompt should NOT inject PPT skill
  const beforeCount = capturedModelRequests.length;
  const plainTrajectory = join(root, 'plain-trajectory.jsonl');
  const plainDb = join(root, 'plain-state.db');
  const plainRun = await run([
    'task', '--provider', 'deepseek', '--events', 'stdout',
    '--harness-event-store', plainDb,
    '--prompt', '检查 README.md 的内容',
    '--workspace', workspace
  ], {
    ...baseEnv,
    DDA_TRAJECTORY_STORE: plainTrajectory,
    DDA_HARNESS_EVENT_STORE: plainDb,
    DDA_DECISION_TRACE_STORE: join(root, 'plain-decision-trace.json')
  });
  assert.equal(plainRun.code, 0, `${plainRun.stderr}\n${plainRun.stdout}`);
  const plainStream = parseNdjson(plainRun.stdout);
  const plainPayload = plainStream.findLast((item) => typeof item.ok === 'boolean');
  assert.equal(plainPayload?.ok, true);
  assert.equal(plainPayload.roleWorkflows, undefined);
  assert.equal(plainStream.some((item) => item.kind === 'role.workflows_selected'), false);
  assert.ok(capturedModelRequests.length > beforeCount);
  const plainPromptText = JSON.stringify(capturedModelRequests.at(-1)?.messages ?? []);
  assert.doesNotMatch(plainPromptText, /presentation-workflows:presentation-authoring/);

  // 3. Explicit roleBindings.executor.skill in config binds the skill even on a generic prompt
  const boundConfigPath = join(root, 'bound-config.json');
  await writeFile(boundConfigPath, JSON.stringify({
    provider: 'deepseek',
    model: 'deepseek-chat',
    baseURL: `http://127.0.0.1:${address.port}`,
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    roleBindings: {
      executor: { skill: 'presentation-workflows:presentation-authoring' }
    }
  }), 'utf8');
  const boundDb = join(root, 'bound-state.db');
  const boundRun = await run([
    'task', '--config', boundConfigPath, '--events', 'stdout',
    '--harness-event-store', boundDb,
    '--prompt', '检查 README.md 的内容',
    '--workspace', workspace
  ], {
    ...baseEnv,
    DDA_TRAJECTORY_STORE: join(root, 'bound-trajectory.jsonl'),
    DDA_HARNESS_EVENT_STORE: boundDb,
    DDA_DECISION_TRACE_STORE: join(root, 'bound-decision-trace.json')
  });
  assert.equal(boundRun.code, 0, `${boundRun.stderr}\n${boundRun.stdout}`);
  const boundStream = parseNdjson(boundRun.stdout);
  const boundPayload = boundStream.findLast((item) => typeof item.ok === 'boolean');
  assert.equal(boundPayload?.ok, true);
  assert.deepEqual(boundPayload.roleWorkflows, {
    executor: ['presentation-workflows:presentation-authoring']
  });
  const boundPromptText = JSON.stringify(capturedModelRequests.at(-1)?.messages ?? []);
  assert.match(boundPromptText, /presentation-workflows:presentation-authoring/);
});

test('strategic-planning workflow validates and auto-composes with Huawei PPT skills without false positives', () => {
  assert.doesNotThrow(() => validateWorkflow(strategicPlanningWorkflow));
  const builtinManifests = manifests();
  for (const manifest of builtinManifests) {
    for (const contribution of manifest.contributions) {
      if (contribution.workflow) assert.doesNotThrow(() => validateWorkflow(contribution));
    }
  }
  assert.ok(builtinManifests.some((m) => m.id === 'planning-workflows'));

  const toolNames = new Set(['workspace.read', 'web.search', 'presentation.build', 'user.clarify']);
  const executivePpt = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '写一个agent身份、数据和权限的安全规划ppt，按华为风格写，要有深度，要给领导讲明年要做什么',
    toolNames
  });
  assert.deepEqual(executivePpt.executor?.refs, [
    'planning-workflows:strategic-planning',
    'presentation-workflows:huawei-presentation-style',
    'presentation-workflows:presentation-authoring'
  ]);
  assert.match(executivePpt.executor.instructions, /SP\/BP/);
  assert.match(executivePpt.executor.instructions, /NEVER hijack/);
  assert.match(executivePpt.executor.instructions, /RACI/);
  assert.match(executivePpt.executor.instructions, /presentation\.patch/);
  assert.match(executivePpt.executor.instructions, /COVER_TITLE_ORPHAN_WRAP/);
  assert.match(executivePpt.executor.instructions, /SEQUENCE_UNCLOSED_HANDOFF/);
  assert.match(executivePpt.executor.instructions, /SP_BP_MISSING_NON_GOALS/);
  assert.match(executivePpt.executor.instructions, /leftMark="●"/);
  assert.match(executivePpt.executor.instructions, /consumer C-end UX/);
  assert.match(executivePpt.executor.instructions, /3-year SP capability ladder/);
  assert.match(executivePpt.executor.instructions, /itemized budget breakdown/);
  assert.match(executivePpt.executor.instructions, /SP_BP_MISSING_BUDGET_BREAKDOWN/);
  assert.match(executivePpt.executor.instructions, /TIER_LABEL_COLLISION/);
  assert.match(executivePpt.executor.instructions, /slide\.notes/);

  const xiaoyiPlan = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '结合华为小艺做一个2027安全路线图，给领导汇报',
    toolNames
  });
  assert.deepEqual(xiaoyiPlan.executor?.refs, ['planning-workflows:strategic-planning']);

  const nonPlan = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '修复 runtime-safety-monitor.mjs 的 lease bug',
    toolNames
  });
  assert.deepEqual(nonPlan, {});

  // Broader planning PPT prompts (R&D/platform/year/approval plans) also activate strategic-planning + deep thinking guidance
  for (const planningPrompt of [
    '写一份2027研发规划ppt',
    '帮我做个AI平台规划胶片',
    '写一个立项汇报PPT',
    '做一份三年演进规划给管理层看'
  ]) {
    assert.equal(isStrategicPlanningPrompt(planningPrompt), true, `Expected strategic planning match for: ${planningPrompt}`);
  }
  const rdPlanPpt = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '写一份2027研发规划ppt',
    toolNames
  });
  assert.deepEqual(rdPlanPpt.executor?.refs, [
    'planning-workflows:strategic-planning',
    'presentation-workflows:presentation-authoring'
  ]);
  assert.match(rdPlanPpt.executor.instructions, /Deep Thinking First/);
  assert.match(rdPlanPpt.executor.instructions, /Storyline Blueprint/);
  assert.match(rdPlanPpt.executor.instructions, /`composite`/);
  assert.match(rdPlanPpt.executor.instructions, /never pad filler/i);
  assert.match(rdPlanPpt.executor.instructions, /presentation\.visual_review/);
  assert.match(rdPlanPpt.executor.instructions, /council\.convene/);
  assert.match(rdPlanPpt.executor.instructions, /SP_BP_MISSING_STRATEGIC_CHOICE/);
  assert.match(rdPlanPpt.executor.instructions, /SP_BP_MISSING_RISK_MITIGATION/);
  assert.match(rdPlanPpt.executor.instructions, /SP_BP_MISSING_QUANTIFIED_METRICS/);
  assert.match(rdPlanPpt.executor.instructions, /触发阈值/);
  assert.match(rdPlanPpt.executor.instructions, /领导最可能追问什么/);

  // Non-planning intro decks and code-debug planning prompts must NOT false-trigger strategic-planning
  assert.equal(isStrategicPlanningPrompt('写一个介绍dda的ppt'), false);
  assert.equal(isStrategicPlanningPrompt('帮我规划一下修复 auth.ts bug 的步骤'), false);
});

test('expert-council workflow validates, registers in manifests & builtin skills, and auto-matches council prompts', () => {
  assert.doesNotThrow(() => validateWorkflow(expertCouncilWorkflow));
  const builtinManifests = manifests();
  assert.ok(builtinManifests.some((m) => m.id === 'council-workflows'));
  assert.ok(listBuiltinSkills().some((skill) => skill.id === 'expert-council' && skill.ref === 'council-workflows:expert-council'));

  const toolNames = new Set(['workspace.read', 'council.convene', 'council.read_transcript']);
  const zhCouncil = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '请召集专家团会诊这个多租户鉴权方案的安全边界',
    toolNames
  });
  assert.deepEqual(zhCouncil.executor?.refs, ['council-workflows:expert-council']);
  assert.match(zhCouncil.executor.instructions, /council\.convene/u);

  const enCouncil = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: 'Please run an expert council panel review on our caching architecture',
    toolNames
  });
  assert.deepEqual(enCouncil.executor?.refs, ['council-workflows:expert-council']);

  const ordinaryPrompt = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '读取 package.json 的版本号',
    toolNames
  });
  assert.deepEqual(ordinaryPrompt, {});
});

test('annual-review-planning workflow validates, registers, auto-composes with PPT & strategic skills, and enables deep thinking', () => {
  assert.doesNotThrow(() => validateWorkflow(annualReviewPlanningWorkflow));
  const builtinManifests = manifests();
  assert.ok(listBuiltinSkills().some((skill) => skill.id === 'annual-review-planning' && skill.ref === 'planning-workflows:annual-review-planning'));

  for (const positive of [
    '基于项目里的文件写一份今年总结和明年规划的胶片',
    '帮我做一份2026年度总结与2027工作计划PPT',
    '总结今年做了哪些、哪些还没完成明年要继续，并结合行业趋势写胶片',
    '做一份年终复盘与明年路线图汇报',
    'Create an annual review and next-year planning slide deck for this repo'
  ]) {
    assert.equal(isAnnualReviewPlanningPrompt(positive), true, `Expected annual review match for: ${positive}`);
  }

  for (const negative of [
    '写一个介绍dda的ppt',
    '写一份2027研发规划ppt',
    '修复 runtime-safety-monitor.mjs 的 lease bug',
    '帮我规划一下修复 auth.ts bug 的步骤'
  ]) {
    assert.equal(isAnnualReviewPlanningPrompt(negative), false, `Unexpected annual review match for: ${negative}`);
  }

  const toolNames = new Set([
    'workspace.read', 'workspace.read_many', 'workspace.git_log', 'workspace.repo_overview',
    'web.search', 'presentation.build', 'user.clarify'
  ]);
  // Composes cleanly with strategic-planning, Huawei style, architecture-grounding, and presentation-authoring without evicting presentation-authoring
  const fullAnnualDeck = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '按华为风格基于当前项目架构和项目里的文件，写一份今年总结和明年规划的胶片，讲清楚今年做了哪些、哪些没完成明年要继续以及行业趋势',
    toolNames
  });
  assert.deepEqual(fullAnnualDeck.executor?.refs, [
    'architecture-workflows:architecture-grounding',
    'planning-workflows:annual-review-planning',
    'planning-workflows:strategic-planning',
    'presentation-workflows:huawei-presentation-style',
    'presentation-workflows:presentation-authoring'
  ]);
  assert.match(fullAnnualDeck.executor.instructions, /includeSummary:\s*true/);
  assert.match(fullAnnualDeck.executor.instructions, /planningDocs/);
  assert.match(fullAnnualDeck.executor.instructions, /已闭环交付/);
  assert.match(fullAnnualDeck.executor.instructions, /未完成与根因复盘/);
  assert.match(fullAnnualDeck.executor.instructions, /行业趋势/);
  assert.match(fullAnnualDeck.executor.instructions, /ANNUAL_MISSING_UNFINISHED_CARRYOVER/);
  assert.match(fullAnnualDeck.executor.instructions, /ANNUAL_MISSING_INDUSTRY_TRENDS/);

  const deep = classifyDeepThinkingTask({
    prompt: '基于项目文件写一份今年总结和明年计划的胶片',
    workflowInstructions: fullAnnualDeck.executor.instructions
  });
  assert.equal(deep.deepThinking, true);
  assert.equal(deep.reason, 'DEEP_STRATEGIC_PLANNING');
  assert.equal(deep.isStrategicPlanning, true);
  assert.equal(deep.isPresentation, true);
});
