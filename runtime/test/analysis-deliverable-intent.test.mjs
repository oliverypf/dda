import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyTaskDeliverableIntent,
  isAnalysisPrompt,
  isFreshCreationPrompt,
  prepareDeliverableVerification,
  requestedDeliverables
} from '../src/deliverable-verifier.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

test('analysis prompts mentioning generation/export/write/files/artifacts are not misclassified as deliverables', () => {
  const analysisPrompts = [
    '分析一下这个项目的架构',
    '帮我分析一下 runtime/src/deliverable-verifier.mjs 的门禁逻辑',
    '分析一下为什么生成 report.pptx 失败了',
    '分析一下 runtime/src/presentation-builder.mjs 生成 pptx 的流程',
    '排查一下脚本导出 csv 文件乱码的原因',
    '分析一下为什么没有写入 config.json',
    '检查一下 build.mjs 为什么生成 dist/app.exe 失败',
    '分析一下这个项目制作短剧和渲染视频的链路',
    '帮我分析一下为什么生成的网页打不开',
    '评估一下之前产出的短剧视频质量',
    '审查一下生成 pdf 报告的模块',
    '对比分析一下导出的 a.csv 和 b.csv 有什么差异',
    '帮我分析一下这个仓库的架构，输出一份架构分析报告',
    '分析一下 workbuddy 的行为安全，产出一份安全洞察报告',
    '对这个项目做一次安全审计，生成一份安全审计报告',
    '帮我写一份关于 runtime/src/deliverable-verifier.mjs 的分析报告',
    '请输出一份针对 docs/architecture.md 的审查意见',
    '帮我出一份 desktop/src/main.ts 的问题分析',
    '帮我写一份关于这个网页的性能分析',
    '请输出一份针对小游戏模块的架构分析',
    '请输出一份关于 pptx 生成机制的分析',
    '分析一下最近的日志报错，输出一份根因诊断报告',
    '结合工作区代码，分析一下为什么 deliverable_unverified 门禁会误判',
    '对比分析一下 v1.pptx 和 v2.pptx 的内容差异，输出分析结论',
    '帮我分析下 docs/report.md，给出一份改进建议',
    '请分析一下为什么写入 state.json 后没有生效',
    '帮我评估一下当前设计，给出一份评估报告',
    '分析一下代码并输出 runtime/src/verdict-policy.mjs 的执行流程',
    'Analyze why generating report.pdf fails',
    'Analyze how this repo exports CSV files',
    'Review the pipeline that writes output.json and summarize its error handling',
    'Write an analysis report of runtime/src/verdict-policy.mjs',
    'Write a performance analysis of this webpage',
    'Analyze this codebase and produce an architecture audit report'
  ];

  for (const prompt of analysisPrompts) {
    assert.deepEqual(requestedDeliverables(prompt), [], `requestedDeliverables(${prompt})`);
    assert.equal(isFreshCreationPrompt(prompt), false, `isFreshCreationPrompt(${prompt})`);
    assert.equal(isAnalysisPrompt(prompt), true, `isAnalysisPrompt(${prompt})`);
    const classified = classifyTaskDeliverableIntent(prompt);
    assert.equal(classified.intent, 'analysis', `intent(${prompt}) -> ${JSON.stringify(classified)}`);
    assert.equal(classified.skipDeliverableCheck, true, `skipDeliverableCheck(${prompt})`);
    assert.equal(classified.checkStaleReuse, false, `checkStaleReuse(${prompt})`);
  }
});

test('hybrid analysis prompts that explicitly request a file or artifact deliverable still enforce deliverable verification', () => {
  const hybridDeliverables = [
    ['分析一下这个项目并生成一份汇报 PPT', ['.pptx']],
    ['分析这个项目，生成一份汇报 PPT', ['.pptx']],
    ['分析一下这个项目，把分析报告保存为 docs/analysis.md', ['docs/analysis.md']],
    ['分析 data.csv 并导出为 summary.xlsx', ['summary.xlsx']],
    ['先分析 README.md，再生成一份 5 页的 overview.pptx', ['overview.pptx']],
    ['Analyze this repo and save the report to docs/report.md', ['docs/report.md']],
    ['Analyze the logs and export a CSV report', ['.csv']],
    ['输出一份workbuddy行为安全洞察ppt', ['.pptx']],
    ['按华为的ppt风格写一版workbuddy的行为安全洞察', ['.pptx']],
    ['Read input.json and create report.json from it.', ['report.json']]
  ];

  for (const [prompt, expected] of hybridDeliverables) {
    const classified = classifyTaskDeliverableIntent(prompt);
    assert.equal(classified.intent, 'deliverable', `intent(${prompt})`);
    assert.equal(classified.skipDeliverableCheck, false, `skipDeliverableCheck(${prompt})`);
    assert.deepEqual(
      classified.specs.map((spec) => spec.path ?? spec.extension ?? spec.label),
      expected,
      `specs(${prompt})`
    );
  }
});

test('prepareDeliverableVerification skips checks by intent or read-only execution profile with zero writes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-analysis-intent-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'docs'), { recursive: true });
  const existingDoc = join(dir, 'docs', 'design.md');
  await writeFile(existingDoc, '# Design\n', 'utf8');
  const past = new Date(Date.now() - 120_000);
  await utimes(existingDoc, past, past);

  const resolveFile = async (relPath) => {
    const absolutePath = join(dir, relPath);
    try {
      return { absolutePath, metadata: await stat(absolutePath) };
    } catch {
      return undefined;
    }
  };
  const startedAtMs = Date.now() - 5_000;

  // 1. Prompt-level analysis intent skips deliverable verification even when citing existing docs without writes.
  for (const prompt of [
    '帮我分析一下 runtime/src/presentation-builder.mjs 生成 pptx 的流程，并输出一份分析报告',
    '帮我写一份关于 docs/design.md 的分析报告',
    '对这个项目做一次安全审计，生成一份安全审计报告'
  ]) {
    const verify = await prepareDeliverableVerification({ prompt, resolveFile, startedAtMs });
    const checks = await verify({
      actions: [],
      answer: '已阅读 docs/design.md，分析结论如下：未修改工作区文件。'
    });
    assert.deepEqual(checks, [], `expected skipped checks for analysis prompt: ${prompt}`);
  }

  // 2. Explicit taskIntent or read-only executionProfile skips deliverable verification.
  const verifyByIntent = await prepareDeliverableVerification({
    prompt: '生成 report.pptx',
    taskIntent: 'analysis',
    resolveFile,
    startedAtMs
  });
  assert.deepEqual(await verifyByIntent({ actions: [] }), []);

  for (const executionProfile of ['workspace-readonly', 'external-lookup', 'mixed-source-readonly']) {
    const verifyByProfile = await prepareDeliverableVerification({
      prompt: '生成 report.pptx',
      executionProfile,
      resolveFile,
      startedAtMs
    });
    assert.deepEqual(await verifyByProfile({ actions: [] }), [], `profile=${executionProfile}`);
  }

  // 3. Explicit skipDeliverableCheck skips verification.
  const verifyByFlag = await prepareDeliverableVerification({
    prompt: '生成 report.pptx',
    skipDeliverableCheck: true,
    resolveFile,
    startedAtMs
  });
  assert.deepEqual(await verifyByFlag({ actions: [] }), []);
});

test('end-to-end controlled run completes analysis task without writes and without DELIVERABLE_UNVERIFIED failure', async (t) => {
  const { runEvidenceProcess } = await import('../../desktop/scripts/goal-evidence-process.mjs');
  const { emitGoalResponse } = await import('../../desktop/scripts/goal-model-fixture.mjs');

  const workspace = await mkdtemp(join(tmpdir(), 'dda-e2e-analysis-skip-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, 'docs'), { recursive: true });
  await writeFile(join(workspace, 'docs', 'design.md'), '# PPTX Export Pipeline\nStep 1: validate\nStep 2: render\n', 'utf8');

  let modelRequests = 0;
  let sawDeliverableUnverifiedNote = false;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    modelRequests += 1;
    const serialized = JSON.stringify(body.input ?? body.messages ?? '');
    if (serialized.includes('HOST_DELIVERABLE_UNVERIFIED')) {
      sawDeliverableUnverifiedNote = true;
    }
    const hasToolOutput = (body.input ?? []).some((item) => item.type === 'function_call_output');
    if (!hasToolOutput) {
      return emitGoalResponse(res, {
        type: 'function_call',
        id: 'call-read-design',
        call_id: 'call-read-design',
        name: 'workspace.read',
        arguments: JSON.stringify({ path: 'docs/design.md' })
      });
    }
    return emitGoalResponse(res, {
      type: 'message',
      role: 'assistant',
      content: [{
        type: 'output_text',
        text: '分析结论：docs/design.md 记录了 PPTX 导出流水线分为两步（validate -> render），本次为纯分析任务，无需写入文件。'
      }]
    });
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const port = await listenOnFetchablePort(server);

  const configPath = join(workspace, 'fixture-config.json');
  const dbPath = join(workspace, 'state.db');
  await writeFile(configPath, JSON.stringify({
    provider: 'openai',
    protocol: 'responses',
    model: 'fixture',
    endpoint: `http://127.0.0.1:${port}/model`,
    apiKeyEnv: 'DDA_ANALYSIS_FIXTURE_KEY'
  }));

  const run = await runEvidenceProcess(process.execPath, [
    'src/index.mjs', 'task',
    '--workspace', workspace,
    '--config', configPath,
    '--trajectory-store', join(workspace, 'trajectory.jsonl'),
    '--thread-store', join(workspace, 'threads.json'),
    '--harness-event-store', dbPath,
    '--execution-mode', 'CONTROLLED',
    '--events', 'stdout',
    '--prompt', '帮我分析一下 docs/design.md 中生成 pptx 的流程，并输出一份分析报告'
  ], {
    cwd: new URL('..', import.meta.url),
    env: {
      DDA_ANALYSIS_FIXTURE_KEY: 'fixture',
      DDA_DATA_DIR: workspace,
      DDA_HARNESS_EVENT_STORE: dbPath,
      DDA_CONTEXT_PROVIDER: 'journal',
      DDA_RELEASE_CHANNEL: 'WINDOWS_FULL_LOCAL',
      DDA_FAST_EXECUTION: '1'
    },
    timeoutMs: 90000,
    onStdoutLine(line, child) {
      const event = JSON.parse(line);
      if (event.runId && typeof event.ok === 'boolean') child.stdin.end();
    }
  });

  assert.equal(run.timedOut, false);
  const lines = run.stdout.trim().split(/\r?\n/u).map((line) => JSON.parse(line));
  const terminal = lines.findLast((event) => typeof event.ok === 'boolean') ?? {};
  assert.equal(terminal.ok, true, JSON.stringify({ error: terminal.error, verification: terminal.verification, code: run.code }));
  assert.equal(sawDeliverableUnverifiedNote, false, 'analysis task must not trigger HOST_DELIVERABLE_UNVERIFIED continuation');
  assert.equal(modelRequests, 2, 'analysis task should finish in one read + one answer without deliverable retry');
  const profileEvents = lines.filter((event) => event.kind === 'execution_profile.selected');
  assert.equal(
    profileEvents.some((event) => event.payload?.reasonCode === 'DELIVERABLE_CREATION_REQUIRED'),
    false,
    JSON.stringify(profileEvents)
  );
  const verificationEvents = lines.filter((event) => event.kind === 'verification.completed');
  assert.equal(
    verificationEvents.some((event) => (event.payload?.failureCodes ?? []).includes('DELIVERABLE_UNVERIFIED')),
    false,
    JSON.stringify(verificationEvents)
  );
});
