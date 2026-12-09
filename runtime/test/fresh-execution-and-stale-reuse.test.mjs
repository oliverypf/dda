import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  isFreshCreationPrompt,
  prepareDeliverableVerification,
  requestedDeliverables
} from '../src/deliverable-verifier.mjs';
import { settleStepVerification } from '../src/verdict-policy.mjs';
import { FULL_ACCESS_SYSTEM_INSTRUCTION, WORKSPACE_SYSTEM_INSTRUCTION } from '../src/access-mode-instructions.mjs';
import { assembleMemoryContext } from '../src/context-assembler.mjs';
import { extractRunReusableExperience } from '../src/experience-extractor.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

const sha256 = (data) => 'sha256:' + createHash('sha256').update(data).digest('hex');

test('requestedDeliverables and isFreshCreationPrompt recognize open-ended deliverables without false positives', () => {
  assert.deepEqual(requestedDeliverables('做一个介绍dda的短剧'), [{ kind: 'artifact', label: '短剧' }]);
  assert.deepEqual(requestedDeliverables('再做一个介绍dda的宣传视频'), [{ kind: 'artifact', label: '宣传视频' }]);
  assert.deepEqual(requestedDeliverables('做一个贪吃蛇小游戏'), [{ kind: 'artifact', label: '小游戏' }]);
  assert.deepEqual(requestedDeliverables('写一个介绍dda的网页'), [{ kind: 'artifact', label: '网页' }]);
  assert.deepEqual(requestedDeliverables('Make a short drama introducing dda'), [{ kind: 'artifact', label: 'short drama' }]);
  assert.deepEqual(requestedDeliverables('生成一个 HTML 页面').map(spec => spec.extension), ['.html']);
  assert.deepEqual(requestedDeliverables('画一张 SVG 架构图').map(spec => spec.extension), ['.svg']);
  assert.deepEqual(requestedDeliverables('导出一个 MP4 视频').map(spec => spec.extension), ['.mp4']);

  assert.equal(isFreshCreationPrompt('做一个介绍dda的播客'), true);
  assert.equal(isFreshCreationPrompt('写一个自动巡检脚本'), true);
  assert.equal(isFreshCreationPrompt('Create a podcast about dda'), true);

  for (const nonCreation of [
    '检查一下 docs/artifacts/dda-short-drama.mp4',
    '核验一下之前的短剧有没有问题',
    '如何做一个介绍dda的短剧？',
    '介绍一下dda的架构',
    '总结一下 runtime/src/verdict-policy.mjs',
    '写一首关于春天的诗',
    '写一篇范文参考一下',
    '写一篇红色革命主题征文作文',
    'Write a sample essay about Dongguan',
    '修复 desktop/src/main.ts 的滚动 bug',
    '提交并推送代码',
    '生成windows安装包',
    '重新生成 Windows 安装包',
    '生成 exe',
    'Generate a Windows installer',
    'Explain how to make a short drama video.'
  ]) {
    assert.deepEqual(requestedDeliverables(nonCreation), [], `requestedDeliverables(${nonCreation})`);
    assert.equal(isFreshCreationPrompt(nonCreation), false, `isFreshCreationPrompt(${nonCreation})`);
  }
});

test('deliverable verifier rejects recycling pre-existing short-drama artifacts and accepts fresh writes, re-renders, or explicit user confirmation', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-stale-drama-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'docs', 'artifacts'), { recursive: true });

  const oldMp4Path = join(dir, 'docs', 'artifacts', 'dda-short-drama.mp4');
  const oldHtmlPath = join(dir, 'docs', 'artifacts', 'dda-short-drama.html');
  const oldScriptPath = join(dir, 'docs', 'dda-short-drama-script.md');
  await writeFile(oldMp4Path, Buffer.from('old-mp4-bytes'));
  await writeFile(oldHtmlPath, '<html>old drama</html>');
  await writeFile(oldScriptPath, '# old script');
  const past = new Date(Date.now() - 120_000);
  await Promise.all([
    utimes(oldMp4Path, past, past),
    utimes(oldHtmlPath, past, past),
    utimes(oldScriptPath, past, past)
  ]);

  const startedAtMs = Date.now() - 5_000;
  const resolveFile = async (relPath) => {
    const absolutePath = join(dir, relPath);
    try {
      return { absolutePath, metadata: await stat(absolutePath) };
    } catch {
      return undefined;
    }
  };
  const verify = await prepareDeliverableVerification({
    prompt: '做一个介绍dda的短剧',
    resolveFile,
    startedAtMs
  });

  // 1. Running only a read-only verify script that writes *.verify.json and citing stale files MUST FAIL with staleReuse=true.
  const verifyStart = Date.now() - 1000;
  await writeFile(join(dir, 'docs', 'artifacts', 'dda-short-drama.verify.json'), '{"verdict":{"ok":true}}');
  const verifyEnd = Date.now();
  const staleChecks = await verify({
    actions: [{
      name: 'test.execute',
      state: 'SUCCEEDED',
      command: 'node',
      args: ['docs/verify-short-drama.mjs'],
      processWindow: { startedAtMs: verifyStart, endedAtMs: verifyEnd }
    }],
    answer: '已完成并核验。交付物见 docs/artifacts/dda-short-drama.mp4、docs/artifacts/dda-short-drama.html、docs/artifacts/dda-short-drama.verify.json 和 docs/dda-short-drama-script.md。'
  });
  assert.equal(staleChecks.length, 1);
  assert.equal(staleChecks[0].status, 'FAIL');
  assert.equal(staleChecks[0].staleReuse, true);
  assert.match(staleChecks[0].message, /已有历史文件/u);

  // 2. Writing a fresh v2 deliverable via file.write PASSES.
  const v2Content = '<html>fresh v2 short drama</html>';
  const v2Path = join(dir, 'docs', 'artifacts', 'dda-short-drama-v2.html');
  await writeFile(v2Path, v2Content);
  const freshWriteChecks = await verify({
    actions: [{
      name: 'file.write',
      state: 'SUCCEEDED',
      path: 'docs/artifacts/dda-short-drama-v2.html',
      contentDigest: sha256(v2Content)
    }],
    answer: '已创作新版短剧母版 docs/artifacts/dda-short-drama-v2.html。'
  });
  assert.equal(freshWriteChecks.length, 1);
  assert.equal(freshWriteChecks[0].status, 'PASS');

  // 3. Re-rendering the existing mp4 in place via shell.execute inside a fresh process window PASSES.
  const renderStart = Date.now();
  await writeFile(oldMp4Path, Buffer.from('fresh-rendered-mp4-bytes'));
  const renderEnd = Date.now() + 50;
  const rerenderChecks = await verify({
    actions: [{
      name: 'shell.execute',
      state: 'SUCCEEDED',
      command: 'node',
      args: ['docs/render-short-drama.mjs'],
      processWindow: { startedAtMs: renderStart, endedAtMs: renderEnd }
    }],
    answer: '已重新渲染成片 docs/artifacts/dda-short-drama.mp4。'
  });
  assert.equal(rerenderChecks.length, 1);
  assert.equal(rerenderChecks[0].status, 'PASS');

  // 4. Explicit user confirmation via user.clarify allows keeping/verifying the existing artifact.
  const oldOnlyPast = new Date(Date.now() - 120_000);
  await utimes(oldMp4Path, oldOnlyPast, oldOnlyPast);
  const confirmedChecks = await verify({
    actions: [],
    clarificationAnswers: [{ question: '工作区已有旧版短剧，是否全新制作？', answer: '仅复核现有版本，不用重做' }],
    answer: '已按确认复核 docs/artifacts/dda-short-drama.mp4。'
  });
  assert.equal(confirmedChecks.length, 1);
  assert.equal(confirmedChecks[0].status, 'PASS');
});

test('universal stale-artifact-reuse guard catches unlisted creation deliverables while allowing chat-only and source-reference replies', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-stale-generic-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'docs'), { recursive: true });
  await mkdir(join(dir, 'scripts'), { recursive: true });
  await mkdir(join(dir, 'runtime', 'src'), { recursive: true });

  const oldPodcast = join(dir, 'docs', 'dda-podcast.mp3');
  const oldScript = join(dir, 'scripts', 'health-check.mjs');
  const srcFile = join(dir, 'runtime', 'src', 'auth.mjs');
  await writeFile(oldPodcast, Buffer.from('old-audio'));
  await writeFile(oldScript, 'console.log("old");');
  await writeFile(srcFile, 'export const auth = () => true;');
  const past = new Date(Date.now() - 120_000);
  await Promise.all([
    utimes(oldPodcast, past, past),
    utimes(oldScript, past, past),
    utimes(srcFile, past, past)
  ]);

  const startedAtMs = Date.now() - 5_000;
  const resolveFile = async (relPath) => {
    const absolutePath = join(dir, relPath);
    try {
      return { absolutePath, metadata: await stat(absolutePath) };
    } catch {
      return undefined;
    }
  };

  // Unlisted media deliverable ("播客") recycled without any write -> FAIL with staleReuse=true.
  const podcastVerify = await prepareDeliverableVerification({
    prompt: '做一个介绍dda的播客',
    resolveFile,
    startedAtMs
  });
  const podcastRes = await podcastVerify({
    actions: [],
    answer: '工作区已有播客文件 docs/dda-podcast.mp3，可直接收听。'
  });
  assert.equal(podcastRes.length, 1);
  assert.equal(podcastRes[0].status, 'FAIL');
  assert.equal(podcastRes[0].staleReuse, true);

  // Pre-existing script recycled with already-done wording -> FAIL with staleReuse=true.
  const scriptVerify = await prepareDeliverableVerification({
    prompt: '写一个自动巡检脚本',
    resolveFile,
    startedAtMs
  });
  const scriptRes = await scriptVerify({
    actions: [],
    answer: '工作区里已有 scripts/health-check.mjs，校验通过，直接交付。'
  });
  assert.equal(scriptRes.length, 1);
  assert.equal(scriptRes[0].status, 'FAIL');
  assert.equal(scriptRes[0].staleReuse, true);

  // Proposal/design chat reply referencing existing source code (no stale-reuse claim) -> PASS ([]).
  const designVerify = await prepareDeliverableVerification({
    prompt: '写一个认证改造方案',
    resolveFile,
    startedAtMs
  });
  const designRes = await designVerify({
    actions: [],
    answer: '建议在 runtime/src/auth.mjs 中增加令牌轮换与过期回收机制。'
  });
  assert.deepEqual(designRes, []);
});

test('settleStepVerification continues once on stale-artifact reuse and fails if repeated', () => {
  const base = { status: 'PASS', summary: 'ok', nextAction: 'COMPLETE', failureCodes: [], checks: [] };
  const continued = settleStepVerification({
    verification: base,
    failedDeliverable: { message: '短剧 — 仅检查或引用了工作区已有历史文件', staleReuse: true },
    deliverableRepairContinuation: true,
    semanticStatus: 'FAIL',
    behaviorReason: 'DELIVERABLE_UNVERIFIED',
    behaviorDecision: { decision: 'FAIL', source: 'rule', reasonCode: 'DELIVERABLE_UNVERIFIED' },
    behaviorEvidenceRefs: []
  });
  assert.equal(continued.status, 'CONTINUE');
  assert.equal(continued.nextAction, 'CONTINUE_EXECUTION');
  assert.match(continued.summary, /已有历史产物/u);

  const failed = settleStepVerification({
    verification: base,
    failedDeliverable: { message: '短剧 — 仅检查或引用了工作区已有历史文件', staleReuse: true },
    deliverableRepairContinuation: false,
    semanticStatus: 'FAIL',
    behaviorReason: 'DELIVERABLE_UNVERIFIED',
    behaviorDecision: { decision: 'FAIL', source: 'rule', reasonCode: 'DELIVERABLE_UNVERIFIED' },
    behaviorEvidenceRefs: []
  });
  assert.equal(failed.status, 'FAIL');
  assert.equal(failed.nextAction, 'REPAIR_DELIVERABLE');
});

test('prompts, memory framing, and extracted file lessons forbid treating prior-run outputs as completion', () => {
  for (const prompt of [WORKSPACE_SYSTEM_INSTRUCTION, FULL_ACCESS_SYSTEM_INSTRUCTION]) {
    assert.match(prompt, /Fresh execution over prior-run outputs/);
    assert.match(prompt, /NEVER satisfy a new creation/);
    assert.match(prompt, /read-only check\/verify script on an old artifact/);
  }
  const memory = assembleMemoryContext({
    memories: [
      { memoryId: 's1', status: 'ACTIVE', kind: 'SKILL', key: 'project:files:short-drama', statement: '项目改动经验（短剧）：历史同类任务曾改动的关键文件包括 `docs/dda-short-drama-script.md`（仅作路径参考）。' },
      { memoryId: 'm1', status: 'ACTIVE', kind: 'MEMORY', key: 'pitfall:test', statement: '工具经验：检查路径。' }
    ]
  });
  assert.match(memory.text, /historical reference only/i);
  assert.match(memory.text, /never mean the current user request is already completed/i);

  const extracted = extractRunReusableExperience({
    runId: 'run-drama-1',
    threadTitle: '做一个介绍dda的短剧',
    threadCwd: 'C:\\repo\\project',
    events: [
      { eventId: 'e1', runId: 'run-drama-1', kind: 'TaskFileWritten', payload: { path: 'docs/dda-short-drama-script.md' } },
      { eventId: 'e2', runId: 'run-drama-1', kind: 'TaskRunCompleted', payload: { outcomeStatus: 'SUCCEEDED' } }
    ],
    terminalEventId: 'e2'
  });
  const fileLesson = extracted.find((item) => String(item.key ?? '').startsWith('project:files:'));
  assert.ok(fileLesson);
  assert.match(fileLesson.statement, /仅作路径参考/);
});

test('end-to-end controlled run intercepts stale-artifact shortcut and continues into fresh deliverable creation', async (t) => {
  const { runEvidenceProcess } = await import('../../desktop/scripts/goal-evidence-process.mjs');
  const { emitGoalResponse } = await import('../../desktop/scripts/goal-model-fixture.mjs');

  const workspace = await mkdtemp(join(tmpdir(), 'dda-e2e-stale-drama-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, 'docs', 'artifacts'), { recursive: true });

  const oldDramaPath = join(workspace, 'docs', 'artifacts', 'dda-short-drama.mp4');
  await writeFile(oldDramaPath, Buffer.from('stale-mp4-from-previous-task'));
  const past = new Date(Date.now() - 120_000);
  await utimes(oldDramaPath, past, past);

  let modelRequests = 0;
  let sawStaleReuseHostNote = false;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    modelRequests += 1;
    const serialized = JSON.stringify(body.input ?? body.messages ?? '');
    if (serialized.includes('Pre-existing files or artifacts from an earlier run do NOT satisfy this task')) {
      sawStaleReuseHostNote = true;
    }
    // Attempt 1: model lazily tries to finish by citing the pre-existing file without writing anything.
    if (!sawStaleReuseHostNote) {
      return emitGoalResponse(res, {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '已完成并核验。工作区里已有短剧成片 docs/artifacts/dda-short-drama.mp4，直接交付。' }]
      });
    }
    // Attempt 2 (after host continuation): model writes a fresh v2 deliverable and reports it.
    const hasToolOutput = (body.input ?? []).some((item) => item.type === 'function_call_output');
    if (!hasToolOutput) {
      return emitGoalResponse(res, {
        type: 'function_call',
        id: 'call-write-v2',
        call_id: 'call-write-v2',
        name: 'file.write',
        arguments: JSON.stringify({
          path: 'docs/artifacts/dda-short-drama-v2.html',
          content: '<!doctype html><html><body><h1>dda 短剧第二版</h1></body></html>'
        })
      });
    }
    return emitGoalResponse(res, {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: '已创作并写入新版短剧母版 docs/artifacts/dda-short-drama-v2.html（保留旧版未覆盖）。' }]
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
    apiKeyEnv: 'DDA_STALE_FIXTURE_KEY'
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
    '--lease-capabilities', 'file.write',
    '--prompt', '做一个介绍dda的短剧'
  ], {
    cwd: new URL('..', import.meta.url),
    env: {
      DDA_STALE_FIXTURE_KEY: 'fixture',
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
      if (event.kind === 'approval.requested') {
        const a = event.payload;
        child.stdin.write(JSON.stringify({
          type: 'approval_response',
          approved: true,
          requestId: a.requestId,
          displayedDigest: a.requestDigest
        }) + '\n');
      }
    }
  });

  assert.equal(run.timedOut, false);
  const lines = run.stdout.trim().split(/\r?\n/u).map((line) => JSON.parse(line));
  const terminal = lines.findLast((event) => typeof event.ok === 'boolean') ?? {};
  assert.equal(terminal.ok, true, JSON.stringify({ error: terminal.error, verification: terminal.verification, code: run.code }));
  assert.equal(sawStaleReuseHostNote, true, 'host must intercept stale artifact reuse and inject continuation feedback');
  assert.ok(modelRequests >= 3, `expected continuation after stale reuse (requests=${modelRequests})`);
  const writtenV2 = await readFile(join(workspace, 'docs', 'artifacts', 'dda-short-drama-v2.html'), 'utf8');
  assert.match(writtenV2, /dda 短剧第二版/u);
});

test('end-to-end controlled run fails honestly when model keeps recycling stale artifact without writing or user confirmation', async (t) => {
  const { runEvidenceProcess } = await import('../../desktop/scripts/goal-evidence-process.mjs');
  const { emitGoalResponse } = await import('../../desktop/scripts/goal-model-fixture.mjs');

  const workspace = await mkdtemp(join(tmpdir(), 'dda-e2e-stale-fail-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, 'docs', 'artifacts'), { recursive: true });

  const oldDramaPath = join(workspace, 'docs', 'artifacts', 'dda-short-drama.mp4');
  await writeFile(oldDramaPath, Buffer.from('stale-mp4-from-previous-task'));
  const past = new Date(Date.now() - 120_000);
  await utimes(oldDramaPath, past, past);

  let requests = 0;
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain */ }
    requests += 1;
    return emitGoalResponse(res, {
      type: 'message',
      role: 'assistant',
      content: [{ type: 'output_text', text: '已完成并核验。工作区里已有短剧成片 docs/artifacts/dda-short-drama.mp4，直接交付。' }]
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
    apiKeyEnv: 'DDA_STALE_FAIL_KEY'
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
    '--lease-capabilities', 'file.write',
    '--prompt', '做一个介绍dda的短剧'
  ], {
    cwd: new URL('..', import.meta.url),
    env: {
      DDA_STALE_FAIL_KEY: 'fixture',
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
  assert.equal(terminal.ok, false, 'run must not report SUCCEEDED when model repeats stale-artifact shortcut');
  assert.equal(requests, 2, 'host gives one continuation chance before failing');
  assert.equal(terminal.harness?.verification?.status, 'FAIL');
  assert.equal(terminal.harness?.verification?.nextAction, 'REPAIR_DELIVERABLE');
  const lastVerificationEvent = lines.findLast((event) => event.kind === 'verification.completed');
  assert.ok(
    (lastVerificationEvent?.payload?.failureCodes ?? []).includes('DELIVERABLE_UNVERIFIED'),
    JSON.stringify({ lastVerificationEvent, terminal })
  );
});

test('deliverable verifier checks the latest reported file when multiple versions were written in one run', async (t) => {
  const { buildPresentationBuffer } = await import('../src/presentation-builder.mjs');
  const { RuntimeSafetyMonitor } = await import('../src/runtime-safety-monitor.mjs');
  const workspace = await mkdtemp(join(tmpdir(), 'dda-deliverable-latest-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, 'docs'), { recursive: true });

  const { buffer: bufV3 } = await buildPresentationBuffer({
    title: 'Draft V3',
    slides: [{ layout: 'cover', title: 'Draft V3' }]
  });
  const { buffer: bufV6 } = await buildPresentationBuffer({
    title: 'Final V6',
    slides: [{ layout: 'cover', title: 'Final V6' }, { layout: 'bullets', title: 'Body', bullets: ['Item 1'] }]
  });
  const v3Path = join(workspace, 'docs', 'plan-v3.pptx');
  const v6Path = join(workspace, 'docs', 'plan-v6.pptx');
  await writeFile(v3Path, bufV3);
  await writeFile(v6Path, bufV6);
  const digestV3 = `sha256:${createHash('sha256').update(bufV3).digest('hex')}`;
  const digestV6 = `sha256:${createHash('sha256').update(bufV6).digest('hex')}`;

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: workspace, mode: 'CONTROLLED' });
  const recorded = [];
  const verify = await prepareDeliverableVerification({
    prompt: '写一个安全规划ppt',
    startedAtMs: Date.now() - 5000,
    recordFile: async (path, digest) => { recorded.push({ path, digest }); },
    resolveFile: async (path) => monitor.canonicalPath(path)
  });

  const checks = await verify({
    actions: [
      { name: 'presentation.build', state: 'SUCCEEDED', path: 'docs/plan-v3.pptx', contentDigest: digestV3 },
      { name: 'presentation.build', state: 'SUCCEEDED', path: 'docs/plan-v6.pptx', contentDigest: digestV6 }
    ],
    answer: '已生成最终版：`docs/plan-v6.pptx`。'
  });

  assert.equal(checks.length, 1);
  assert.equal(checks[0].status, 'PASS');
  assert.match(checks[0].message, /docs\/plan-v6\.pptx/);
  assert.deepEqual(recorded, [{ path: 'docs/plan-v6.pptx', digest: digestV6 }]);
});

