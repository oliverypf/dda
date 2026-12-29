import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { createTrajectoryStore } from '../src/trajectory-store.mjs';
import { createThreadStore } from '../src/thread-store.mjs';
import {
  saveProcessOutputLog,
  saveRunContinuationState,
  saveRunGoal,
  saveRunResponse
} from '../src/run-response-store.mjs';
import { runHistoryCommand } from '../src/history-cli.mjs';
import {
  aggregateCrossTaskRsi,
  analyzePatchAndSchemaFailures,
  analyzePathAnomaliesAndLoops,
  analyzeShellEnvironmentFailures,
  assessDiagnosticEvidence,
  classifyFailureTaxonomy,
  collectTaskDiagnosticBundle,
  deriveRsiSuggestions,
  discoverDynamicSourceTargets,
  FAILURE_TAXONOMY,
  listDiagnosableTasks,
  scoreDiagnosisReportRubric,
  verifyDiagnosisReportGrounding,
  readTaskDiagnosticEventDetail,
  readTaskDiagnosticHostLogs,
  readTaskDiagnosticProcessLog,
  redactDiagnosticText,
  validateAndNormalizeDiagnosisReport
} from '../src/task-diagnostics.mjs';
import { createToolRegistry } from '../src/tool-registry.mjs';

const createFixtureStore = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });

  const eventStore = createHarnessEventStore({ storagePath: dbPath });
  const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
  const threads = createThreadStore({ storagePath: threadPath, eventStore });

  const threadFailed = await threads.create({
    title: '构建 Windows 安装包失败',
    cwd: 'C:\\Projects\\sample-app'
  });
  await threads.setState(threadFailed.id, 'FAILED', { reason: 'MODEL_HTTP_429' });
  const threadOk = await threads.create({
    title: '总结仓库文档结构',
    cwd: 'C:\\Projects\\other-app'
  });
  await threads.setState(threadOk.id, 'COMPLETED');

  const run1 = 'run-diag-predecessor-001';
  const run2 = 'run-diag-failed-002';
  await threads.attachRun(threadFailed.id, { runId: run2, sessionId: 'sess-diag-1' });

  const goalDigest1 = await saveRunGoal(dbPath, run1, '打包安装程序，API Key 是 sk-secret1234567890abcdef');
  await trajectory.append({
    runId: run1,
    kind: 'TaskRunCreated',
    payload: { threadId: threadFailed.id, promptDigest: goalDigest1 }
  });
  await trajectory.append({
    runId: run1,
    kind: 'RunStateChanged',
    payload: { from: 'CREATED', to: 'EXECUTING' }
  });

  const goalDigest2 = await saveRunGoal(dbPath, run2, '继续排查打包报错并验证 Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig');
  await trajectory.append({
    runId: run2,
    kind: 'TaskRunCreated',
    payload: { threadId: threadFailed.id, sourceRunId: run1, promptDigest: goalDigest2 }
  });
  await trajectory.append({
    runId: run2,
    kind: 'ModelRouteResolved',
    payload: { provider: 'openai-chat', model: 'deepseek-reasoner', protocol: 'chat-completions' }
  });
  await trajectory.append({
    runId: run2,
    kind: 'ActionFailed',
    payload: { capability: 'shell.execute', exitCode: 1, errorCode: 'EXECUTOR_RESULT_FAILED' }
  });
  const procDigest = 'sha256:proc-log-digest-001';
  await trajectory.append({
    runId: run2,
    kind: 'ToolInvocationCompleted',
    payload: {
      name: 'shell.execute',
      ok: false,
      status: 'FAILED',
      command: 'npm',
      args: ['run', 'build:installer'],
      exitCode: 1,
      errorCode: 'EXECUTOR_RESULT_FAILED',
      failureSummary: 'NSIS makensis exited with code 1',
      outputDigest: procDigest
    }
  });
  await saveProcessOutputLog(dbPath, run2, procDigest, {
    command: 'npm',
    args: ['run', 'build:installer', '--secret-value', 'top-secret-token'],
    cwd: 'C:\\Projects\\sample-app',
    exitCode: 1,
    failureSummary: 'makensis not found',
    stderr: 'Error: makensis.exe missing\nAuthorization: Bearer supersecretbearertoken1234567890\nFatal: build aborted\n',
    stdout: 'Building frontend bundle...\nDone in 2.1s\n'
  });
  await saveRunContinuationState(dbPath, run2, {
    originalGoal: '打包安装程序',
    model: 'deepseek-reasoner',
    provider: 'openai-chat',
    failureCode: 'MODEL_HTTP_429',
    failureDetail: 'rate limited with api_key=sk-testsecretkey998877665544',
    failurePhase: 'MODEL_STREAM',
    failedRound: 3,
    toolRounds: 3,
    toolCallCount: 4,
    taskContextFacts: [{ key: 'build', value: 'makensis missing' }]
  });
  const responseText = '打包阶段遇到错误，请检查 makensis 与限流状态。';
  await saveRunResponse(dbPath, run2, responseText);
  await trajectory.append({
    runId: run2,
    kind: 'TaskRunFailed',
    payload: {
      code: 'MODEL_HTTP_429',
      message: 'Rate limit exceeded when calling upstream model with sk-proj-abcdefghijklmnop1234',
      phase: 'MODEL_STREAM',
      httpStatus: 429,
      transportPhase: 'headers',
      transportCause: 'TOO_MANY_REQUESTS',
      runtimeBuildId: 'build-x86_64-pc-windows-msvc-test123'
    }
  });

  const nowIso = new Date().toISOString();
  await writeFile(
    join(logDir, 'desktop-20261215.log'),
    [
      `[${nowIso}] [INFO] runtime query start command=dashboard`,
      `[${nowIso}] [ERROR] task failed runId=${run2} threadId=${threadFailed.id} Authorization: Bearer leakedtokenvalue12345678901234`,
      `[${nowIso}] [WARN] unrelated warning line`
    ].join('\n') + '\n',
    'utf8'
  );
  await writeFile(
    join(logDir, 'runtime-20261215.log'),
    `[${nowIso}] [ERROR] model stream aborted runId=${run2} api_key=sk-live-secretvalue1234567890\n`,
    'utf8'
  );

  return { dir, dbPath, threadPath, trajectoryPath, logDir, threadFailed, threadOk, run1, run2, procDigest };
};

test('redactDiagnosticText removes API keys, Bearer tokens, and Authorization headers', () => {
  const raw = 'Error calling API sk-proj-1234567890abcdefghij Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def Cookie: sessionid=xyz123456789';
  const redacted = redactDiagnosticText(raw);
  assert.doesNotMatch(redacted, /sk-proj-1234567890/);
  assert.doesNotMatch(redacted, /eyJhbGciOiJIUzI1Ni/);
  assert.doesNotMatch(redacted, /sessionid=xyz123456789/);
});

test('listDiagnosableTasks lists and filters tasks by state and search query', async () => {
  const fx = await createFixtureStore();
  try {
    const all = await listDiagnosableTasks({
      harnessPath: fx.dbPath,
      threadPath: fx.threadPath,
      trajectoryPath: fx.trajectoryPath
    });
    assert.equal(all.ok, true);
    assert.equal(all.total, 2);

    const attention = await listDiagnosableTasks({
      harnessPath: fx.dbPath,
      threadPath: fx.threadPath,
      trajectoryPath: fx.trajectoryPath,
      stateFilter: 'ATTENTION'
    });
    assert.equal(attention.total, 1);
    assert.equal(attention.tasks[0].threadId, fx.threadFailed.id);
    assert.equal(attention.tasks[0].needsAttention, true);
    assert.equal(attention.tasks[0].workspaceLabel, 'sample-app');

    const queried = await listDiagnosableTasks({
      harnessPath: fx.dbPath,
      threadPath: fx.threadPath,
      trajectoryPath: fx.trajectoryPath,
      query: '安装包'
    });
    assert.equal(queried.total, 1);
    assert.equal(queried.tasks[0].threadId, fx.threadFailed.id);
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('collectTaskDiagnosticBundle aggregates lineage, failures, process logs, continuation, host logs, and redacts secrets', async () => {
  const fx = await createFixtureStore();
  try {
    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: fx.dbPath,
      threadPath: fx.threadPath,
      trajectoryPath: fx.trajectoryPath,
      logDir: fx.logDir,
      threadId: fx.threadFailed.id
    });

    assert.equal(bundle.ok, true);
    assert.equal(bundle.redactionApplied, true);
    assert.equal(bundle.threadId, fx.threadFailed.id);
    assert.equal(bundle.runCount, 2);
    assert.equal(bundle.runs[0].runId, fx.run1);
    assert.equal(bundle.runs[0].supersededBy, fx.run2);

    const failedRun = bundle.runs[1];
    assert.equal(failedRun.runId, fx.run2);
    assert.equal(failedRun.taskFailed?.code, 'MODEL_HTTP_429');
    assert.equal(failedRun.taskFailed?.httpStatus, 429);
    assert.equal(failedRun.continuation?.failureCode, 'MODEL_HTTP_429');
    assert.equal(failedRun.modelRoute?.model, 'deepseek-reasoner');
    assert.equal(failedRun.processLogs?.length, 1);
    assert.match(failedRun.processLogs[0].stderrTail, /makensis\.exe missing/);

    // Host logs correlated across desktop & runtime
    assert.equal(bundle.hostLogs.logDirAvailable, true);
    assert.ok(bundle.hostLogs.matchedCount >= 2);

    // Preliminary signals detected
    const signalCodes = bundle.preliminarySignals.map((s) => s.code);
    assert.ok(signalCodes.includes('MODEL_OR_TRANSPORT_FAILURE'));
    assert.ok(signalCodes.includes('TOOL_OR_COMMAND_HARD_FAILURE'));
    assert.ok(signalCodes.includes('HOST_LOG_ERRORS'));

    // Structured RSI suggestions and <=50-char hand-typeable RSI note are derived from failure signals
    assert.ok(Array.isArray(bundle.rsiSuggestions) && bundle.rsiSuggestions.length >= 2);
    assert.ok(bundle.rsiSuggestions.some((item) => item.dimension === 'HARNESS_GUARD'));
    assert.ok(bundle.rsiSuggestions.some((item) => item.dimension === 'TOOL_CONTRACT'));
    assert.equal(typeof bundle.rsiShortNote, 'string');
    assert.ok(bundle.rsiShortNote.length > 0 && bundle.rsiShortNote.length <= 50, `expected bundle.rsiShortNote <= 50 chars, got ${bundle.rsiShortNote.length}: ${bundle.rsiShortNote}`);

    // Offline handoff report is generated, includes RSI suggestions + fixability verdict + hand-typeable summary, and is free of raw secrets
    assert.equal(typeof bundle.offlineHandoffMarkdown, 'string');
    assert.match(bundle.offlineHandoffMarkdown, /MODEL_HTTP_429/);
    assert.match(bundle.offlineHandoffMarkdown, /makensis\.exe missing/);
    assert.match(bundle.offlineHandoffMarkdown, /## 6\. RSI 改进建议（递归自我改进，离线初筛）/);
    assert.match(bundle.offlineHandoffMarkdown, /最小验证探针/);
    assert.match(bundle.offlineHandoffMarkdown, /## 最终结论（手打速记版）/);
    assert.ok(
      bundle.offlineHandoffMarkdown.indexOf('## 6. RSI 改进建议') < bundle.offlineHandoffMarkdown.indexOf('## 最终结论（手打速记版）'),
      'expected RSI section before final hand-typeable summary'
    );
    assert.match(bundle.offlineHandoffMarkdown, /不可代码修复（外部\/网络\/上游模型服务问题）/);
    assert.match(bundle.offlineHandoffMarkdown, /手打定位结论.*无需改代码/);
    const offlineShortMatch = bundle.offlineHandoffMarkdown.match(/- \*\*手打定位结论\*\*：([^\r\n]+)/);
    assert.ok(offlineShortMatch, 'expected offline hand-typeable summary line');
    assert.ok(offlineShortMatch[1].length < 50, `expected offline hand-typeable summary < 50 chars, got ${offlineShortMatch[1].length}: ${offlineShortMatch[1]}`);
    const offlineRsiShortMatch = bundle.offlineHandoffMarkdown.match(/- \*\*手打 RSI 改进\*\*：([^\r\n]+)/);
    assert.ok(offlineRsiShortMatch, 'expected offline hand-typeable RSI improvement line');
    assert.ok(offlineRsiShortMatch[1].length > 0 && offlineRsiShortMatch[1].length <= 50, `expected offline hand-typeable RSI line <= 50 chars, got ${offlineRsiShortMatch[1].length}: ${offlineRsiShortMatch[1]}`);

    const serialized = JSON.stringify(bundle);
    assert.doesNotMatch(serialized, /sk-secret1234567890abcdef/);
    assert.doesNotMatch(serialized, /sk-proj-abcdefghijklmnop1234/);
    assert.doesNotMatch(serialized, /sk-live-secretvalue1234567890/);
    assert.doesNotMatch(serialized, /sk-testsecretkey998877665544/);
    assert.doesNotMatch(serialized, /supersecretbearertoken1234567890/);
    assert.doesNotMatch(serialized, /leakedtokenvalue12345678901234/);
    assert.doesNotMatch(serialized, /top-secret-token/);

    // Paginated process log reader
    const procPage = await readTaskDiagnosticProcessLog({
      harnessPath: fx.dbPath,
      runId: fx.run2,
      outputDigest: fx.procDigest,
      stream: 'stderr'
    });
    assert.equal(procPage.ok, true);
    assert.match(procPage.content, /makensis\.exe missing/);
    assert.doesNotMatch(procPage.content, /supersecretbearertoken/);

    // Host log filter tool
    const logRes = await readTaskDiagnosticHostLogs({
      logDir: fx.logDir,
      runIds: [fx.run2],
      level: 'ERROR'
    });
    assert.equal(logRes.ok, true);
    assert.ok(logRes.entries.length >= 2);
    assert.doesNotMatch(JSON.stringify(logRes), /sk-live-secretvalue/);

    // history-cli diagnose --full true
    const cliFull = await runHistoryCommand('diagnose', [
      '--harness-event-store', fx.dbPath,
      '--thread-store', fx.threadPath,
      '--thread-id', fx.threadFailed.id,
      '--full', 'true'
    ]);
    assert.equal(cliFull.ok, true);
    assert.equal(cliFull.schemaVersion, 'dda.task_diagnostics.v1');
    assert.equal(typeof cliFull.offlineHandoffMarkdown, 'string');
  } finally {
    await rm(fx.dir, { recursive: true, force: true });
  }
});

test('scanThreadDiagnosticErrors and HAS_ERRORS filter surface completed tasks with internal errors while ignoring expected misses', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-errors-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });

    // 1. COMPLETED thread with internal tool hard failure + subagent failure
    const threadCompletedWithErrors = await threads.create({
      title: '编译exe并修复依赖',
      cwd: 'C:\\Projects\\sample-app'
    });
    await threads.setState(threadCompletedWithErrors.id, 'COMPLETED');
    const runErr = 'run-completed-with-internal-err';
    await threads.attachRun(threadCompletedWithErrors.id, { runId: runErr, sessionId: 'sess-err-1' });
    await trajectory.append({
      runId: runErr,
      kind: 'TaskRunCreated',
      payload: { threadId: threadCompletedWithErrors.id }
    });
    await trajectory.append({
      runId: runErr,
      kind: 'ActionFailed',
      payload: { capability: 'shell.execute', exitCode: 1, errorCode: 'EXECUTOR_RESULT_FAILED' }
    });
    await trajectory.append({
      runId: runErr,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'shell.execute',
        ok: false,
        status: 'FAILED',
        command: 'cargo',
        args: ['build'],
        exitCode: 1,
        errorCode: 'EXECUTOR_RESULT_FAILED'
      }
    });
    await trajectory.append({
      runId: runErr,
      kind: 'SubagentCompleted',
      payload: {
        agentId: 'sub-1',
        state: 'FAILED',
        ok: false,
        errorCode: 'SUBAGENT_TIMEOUT'
      }
    });
    await trajectory.append({
      runId: runErr,
      kind: 'TaskRunCompleted',
      payload: { outcomeStatus: 'SUCCEEDED' }
    });

    // 2. COMPLETED thread whose predecessor run failed via sourceRunId + verification/lease failures
    const threadPredecessorFail = await threads.create({
      title: '重试后完成的发布任务',
      cwd: 'C:\\Projects\\sample-app'
    });
    await threads.setState(threadPredecessorFail.id, 'COMPLETED');
    const runPred = 'run-pred-failed-001';
    const runRetry = 'run-retry-ok-002';
    await threads.attachRun(threadPredecessorFail.id, { runId: runRetry, sessionId: 'sess-retry-1' });
    await trajectory.append({
      runId: runPred,
      kind: 'TaskRunCreated',
      payload: {}
    });
    await trajectory.append({
      runId: runPred,
      kind: 'LeaseFailed',
      payload: { capability: 'file.write', errorCode: 'SCOPE_VIOLATION' }
    });
    await trajectory.append({
      runId: runPred,
      kind: 'VerificationCompleted',
      payload: { status: 'FAILED', failureCodes: ['TEST_FAILED'] }
    });
    await trajectory.append({
      runId: runPred,
      kind: 'TaskRunFailed',
      payload: { code: 'VERIFICATION_GATE_FAILED' }
    });
    await trajectory.append({
      runId: runRetry,
      kind: 'TaskRunCreated',
      payload: { threadId: threadPredecessorFail.id, sourceRunId: runPred }
    });
    await trajectory.append({
      runId: runRetry,
      kind: 'TaskRunCompleted',
      payload: { outcomeStatus: 'SUCCEEDED' }
    });

    // 3. Clean COMPLETED thread with only an EXPECTED_MISS (git grep no match)
    const threadClean = await threads.create({
      title: '正常的只读搜索任务',
      cwd: 'C:\\Projects\\sample-app'
    });
    await threads.setState(threadClean.id, 'COMPLETED');
    const runClean = 'run-clean-expected-miss';
    await threads.attachRun(threadClean.id, { runId: runClean, sessionId: 'sess-clean-1' });
    await trajectory.append({
      runId: runClean,
      kind: 'TaskRunCreated',
      payload: { threadId: threadClean.id }
    });
    await trajectory.append({
      runId: runClean,
      kind: 'ActionFailed',
      payload: { capability: 'shell.execute', exitCode: 1 }
    });
    await trajectory.append({
      runId: runClean,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'shell.execute',
        ok: false,
        status: 'FAILED',
        command: 'git',
        args: ['grep', 'nonexistent_symbol_xyz'],
        exitCode: 1,
        stderr: '',
        outputTail: ''
      }
    });
    await trajectory.append({
      runId: runClean,
      kind: 'TaskRunCompleted',
      payload: { outcomeStatus: 'SUCCEEDED' }
    });

    // 4. PAUSED thread with zero internal errors
    const threadPausedNoErr = await threads.create({
      title: '等待确认的暂停任务',
      cwd: 'C:\\Projects\\sample-app'
    });
    await threads.setState(threadPausedNoErr.id, 'PAUSED');

    // history-cli diagnose --list-errors true
    const cliErrors = await runHistoryCommand('diagnose', [
      '--harness-event-store', dbPath,
      '--thread-store', threadPath,
      '--list-errors', 'true'
    ]);
    assert.equal(cliErrors.ok, true);
    assert.equal(cliErrors.threads[threadCompletedWithErrors.id]?.hasErrors, true);
    assert.equal(cliErrors.threads[threadCompletedWithErrors.id]?.hardFailureCount, 1);
    assert.equal(cliErrors.threads[threadCompletedWithErrors.id]?.subagentFailureCount, 1);
    assert.equal(cliErrors.threads[threadCompletedWithErrors.id]?.errorCount, 2);
    assert.deepEqual(
      new Set(cliErrors.threads[threadCompletedWithErrors.id]?.errorCodes ?? []),
      new Set(['EXECUTOR_RESULT_FAILED', 'SUBAGENT_TIMEOUT'])
    );

    assert.equal(cliErrors.threads[threadPredecessorFail.id]?.hasErrors, true);
    assert.equal(cliErrors.threads[threadPredecessorFail.id]?.failedRunCount, 1);
    assert.equal(cliErrors.threads[threadPredecessorFail.id]?.leaseFailureCount, 1);
    assert.equal(cliErrors.threads[threadPredecessorFail.id]?.verificationFailureCount, 1);
    assert.equal(cliErrors.threads[threadPredecessorFail.id]?.errorCount, 3);
    assert.deepEqual(
      new Set(cliErrors.threads[threadPredecessorFail.id]?.errorCodes ?? []),
      new Set(['SCOPE_VIOLATION', 'TEST_FAILED', 'VERIFICATION_GATE_FAILED'])
    );

    assert.equal(cliErrors.threads[threadClean.id], undefined);
    assert.equal(cliErrors.threads[threadPausedNoErr.id], undefined);

    // listDiagnosableTasks stateFilter=HAS_ERRORS
    const hasErrorsList = await listDiagnosableTasks({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      stateFilter: 'HAS_ERRORS'
    });
    assert.equal(hasErrorsList.ok, true);
    assert.deepEqual(
      new Set(hasErrorsList.tasks.map((t) => t.threadId)),
      new Set([threadCompletedWithErrors.id, threadPredecessorFail.id])
    );

    // listDiagnosableTasks query matches non-latest errorCodes as well
    const byNonLatestCode = await listDiagnosableTasks({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      query: 'SCOPE_VIOLATION'
    });
    assert.deepEqual(
      byNonLatestCode.tasks.map((t) => t.threadId),
      [threadPredecessorFail.id]
    );
    assert.ok(byNonLatestCode.tasks[0].errorCodes?.includes('SCOPE_VIOLATION'));

    // listDiagnosableTasks stateFilter=ATTENTION includes both internal-error completed tasks AND paused thread
    const attentionList = await listDiagnosableTasks({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      stateFilter: 'ATTENTION'
    });
    assert.deepEqual(
      new Set(attentionList.tasks.map((t) => t.threadId)),
      new Set([threadCompletedWithErrors.id, threadPredecessorFail.id, threadPausedNoErr.id])
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('deriveRsiSuggestions covers clean path-anomaly fallback and multi-dimension failure signals', () => {
  const cleanSuggestions = deriveRsiSuggestions({
    runs: [{ runId: 'run-clean-long', eventCount: 55, modelUsage: { calls: 10 } }],
    preliminarySignals: []
  });
  assert.ok(cleanSuggestions.length >= 2);
  assert.ok(cleanSuggestions.some((item) => item.dimension === 'OFFLOOP_CANDIDATE' && /path-anomaly/.test(item.title)));
  assert.ok(cleanSuggestions.some((item) => item.dimension === 'MEMORY_SKILL'));

  const scopeAndVerify = deriveRsiSuggestions({
    runs: [{ runId: 'run-sv', taskFailed: { code: 'VERIFICATION_GATE_FAILED', failureCodes: ['TEST_FAILED'] } }],
    preliminarySignals: [
      { code: 'SCOPE_VIOLATION', severity: 'HIGH', summary: '越界' },
      { code: 'VERIFICATION_FAILED', severity: 'HIGH', summary: '验收失败' }
    ]
  });
  assert.ok(scopeAndVerify.some((item) => item.dimension === 'HARNESS_GUARD'));
  assert.ok(scopeAndVerify.some((item) => item.dimension === 'VERIFIER_EVAL'));
  assert.ok(scopeAndVerify.every((item) => item.title && item.suggestion && item.verificationProbe && item.shortNote && item.shortNote.length <= 50));
  assert.ok(cleanSuggestions.every((item) => item.shortNote && item.shortNote.length <= 50));
});

test('non-throwing web.fetch failures persist structured error details, classify as WEB_NETWORK_FAILURE without shell RSI noise, support event drill-down, and render continuous 1..6 offline sections', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-web-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });

    const thread = await threads.create({
      title: 'workbuddy包月每月能调gpt-6.3-astra多少额度',
      cwd: 'C:\\Projects\\hmCodex-local'
    });
    await threads.setState(thread.id, 'COMPLETED');
    const runId = 'run-web-fetch-4x';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-web-1' });
    await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });

    const registry = createToolRegistry({
      allowSideEffects: false,
      onInvocation: (summary) => trajectory.append({
        runId,
        kind: 'ToolInvocationCompleted',
        payload: summary,
        sensitivity: 'SECURITY_AUDIT'
      })
    });
    registry.register({
      name: 'web.search',
      description: 'mock web search',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
      readOnly: true,
      handler: async () => ({ ok: true, status: 200, engine: 'exa', results: [] })
    });
    registry.register({
      name: 'web.fetch',
      description: 'mock web fetch',
      inputSchema: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false },
      readOnly: true,
      handler: async ({ url }) => ({
        ok: false,
        status: 403,
        url,
        errorCode: 'WEB_SOURCE_UNAVAILABLE',
        message: 'The source returned HTTP 403. Switch to another source.',
        nextAction: 'TRY_ANOTHER_WEB_SOURCE'
      })
    });

    for (let i = 1; i <= 4; i += 1) {
      await registry.invoke('web.search', { query: `workbuddy quota ${i}` });
      await registry.invoke('web.fetch', { url: `https://example.com/pricing/${i}?token=secret_query_token_999` });
    }
    await registry.invoke('web.search', { query: 'workbuddy quota final' });
    await trajectory.append({ runId, kind: 'TaskRunCompleted', payload: { outcomeStatus: 'SUCCEEDED' } });

    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logDir,
      threadId: thread.id
    });

    assert.equal(bundle.ok, true);
    assert.equal(bundle.failureEvents?.length, 4);
    for (const evt of bundle.failureEvents) {
      assert.equal(evt.tool, 'web.fetch');
      assert.equal(evt.taxonomy, FAILURE_TAXONOMY.WEB_NETWORK_FAILURE);
      assert.equal(evt.errorCode, 'WEB_SOURCE_UNAVAILABLE');
      assert.equal(evt.httpStatus, 403);
      assert.match(evt.errorMessage, /HTTP 403/);
      assert.match(evt.sanitizedArgs?.url ?? '', /\[REDACTED\]/);
      assert.doesNotMatch(evt.sanitizedArgs?.url ?? '', /secret_query_token_999/);
      assert.equal(evt.neighborSummary?.prev, 'ToolInvocationCompleted:web.search:OK');
      assert.equal(evt.neighborSummary?.next, 'ToolInvocationCompleted:web.search:OK');
    }

    assert.equal(bundle.evidenceAssessment?.level, 'CONFIRMED');
    assert.equal(bundle.evidenceAssessment?.canAssertCodeFixable, true);
    assert.equal(bundle.failureStats?.byTaxonomy?.[FAILURE_TAXONOMY.WEB_NETWORK_FAILURE], 4);
    assert.ok(bundle.toolSourceIndex?.['web.fetch']?.includes('runtime/src/web-lookup.mjs'));

    const signalCodes = bundle.preliminarySignals.map((s) => s.code);
    assert.ok(signalCodes.includes(FAILURE_TAXONOMY.WEB_NETWORK_FAILURE));
    assert.equal(signalCodes.includes(FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE), false);

    // RSI routing must NOT emit shell command pre-probe suggestions when zero shell commands failed
    assert.equal(bundle.rsiSuggestions.some((s) => s.id === 'rsi-command-budget-memory'), false);
    assert.ok(bundle.rsiSuggestions.some((s) => s.id === 'rsi-web-lookup-resilience'));

    // Continuous 1..6 headings even when hostLogs is empty
    const report = bundle.offlineHandoffMarkdown;
    for (const num of [1, 2, 3, 4, 5, 6]) {
      assert.match(report, new RegExp(`^## ${num}\\. `, 'm'), `expected section ## ${num}.`);
    }
    assert.match(report, /脱敏最小复现样本/);
    assert.doesNotMatch(report, /secret_query_token_999/);

    // Event drill-down returns exact event + prev/next neighbors redacted
    const targetEvt = bundle.failureEvents[0];
    const detail = await readTaskDiagnosticEventDetail({
      harnessPath: dbPath,
      runId,
      sequence: targetEvt.sequence
    });
    assert.equal(detail.ok, true);
    assert.equal(detail.event.sequence, targetEvt.sequence);
    assert.equal(detail.event.payload.errorCode, 'WEB_SOURCE_UNAVAILABLE');
    assert.equal(detail.event.payload.httpStatus, 403);
    assert.doesNotMatch(JSON.stringify(detail), /secret_query_token_999/);
    assert.equal(detail.prevEvent?.payload?.name, 'web.search');
    assert.equal(detail.nextEvent?.payload?.name, 'web.search');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('evidence gate blocks premature code-fixable verdicts when failure events lack error details and validator normalizes report hygiene', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-gate-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });

    const thread = await threads.create({ title: '缺失报错原文的任务', cwd: 'C:\\Projects\\demo' });
    await threads.setState(thread.id, 'COMPLETED');
    const runId = 'run-insufficient-evidence';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-insuff-1' });
    await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });
    await trajectory.append({ runId, kind: 'ActionFailed', payload: { capability: 'web.fetch' } });
    await trajectory.append({ runId, kind: 'TaskRunCompleted', payload: { outcomeStatus: 'SUCCEEDED' } });

    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logDir,
      threadId: thread.id
    });

    assert.equal(bundle.evidenceAssessment?.level, 'INSUFFICIENT');
    assert.equal(bundle.evidenceAssessment?.canAssertCodeFixable, false);
    assert.ok((bundle.evidenceAssessment?.recommendedDrillDownCalls?.length ?? 0) >= 1);
    assert.match(bundle.offlineHandoffMarkdown, /证据不足（待补采/);

    // Test validator against a draft that violates the Evidence Gate, skips section 5, makes unverified consecutive claim, and leaks footnotes
    const badDraft = [
      '# DDA 任务问题根因定位报告',
      '',
      '## 1. 概况',
      '连续 4 次硬失败。',
      '',
      '## 4. 修复建议',
      '- **可修复性判定**：可代码修复（DDA 缺陷）',
      '',
      '## 6. RSI 改进建议',
      '（本次诊断的子Agent初筛另给出“命令前置探测经验”一条 MEDIUM，归入处理。）',
      '',
      '## 最终结论（手打速记版）',
      '- **问题性质**：可代码修复',
      '- **手打定位结论**：web.fetch 失败',
      '- **手打 RSI 改进**：加熔断',
      '（字数核对：定位结论 33 个字符）'
    ].join('\n');

    const validated = validateAndNormalizeDiagnosisReport(badDraft, bundle);
    assert.equal(validated.gateApplied, true);
    assert.ok(validated.warnings.includes('EVIDENCE_GATE_DOWNGRADED_FIXABLE_VERDICT'));
    assert.ok(validated.warnings.includes('SECTION_NUMBER_GAP:2,3,5'));
    assert.ok(validated.warnings.includes('STRIPPED_INTERNAL_META_FOOTNOTE'));
    assert.ok(validated.warnings.includes('UNVERIFIED_CONSECUTIVE_CLAIM'));
    assert.match(validated.markdown, /证据门禁提示/);
    assert.match(validated.markdown, /累计 4 次硬失败/);
    assert.match(validated.markdown, /- \*\*问题性质\*\*：证据不足/);
    assert.doesNotMatch(validated.markdown, /字数核对/);
    assert.doesNotMatch(validated.markdown, /本次诊断的子Agent初筛另给出/);

    // Verify taxonomy classification for policy denial
    const policyTax = classifyFailureTaxonomy({ tool: 'web.fetch', decisionReason: 'NETWORK_URL_NOT_REVIEWED' });
    assert.equal(policyTax.taxonomy, FAILURE_TAXONOMY.POLICY_OR_APPROVAL_DENIED);
    assert.equal(policyTax.isPolicyBlock, true);
    assert.equal(assessDiagnosticEvidence({ runs: [], failureEvents: [], preliminarySignals: [] }).level, 'NONE');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ActionFailed(network.request) pairs with web.fetch without double counting and surfaces multi-host, repeated-target, and observability-gap signals', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-web-pair-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });

    const thread = await threads.create({
      title: '多站点联网超时排查任务',
      cwd: 'C:\\Projects\\hmCodex-local'
    });
    await threads.setState(thread.id, 'COMPLETED');
    const runId = 'run-web-pair-multi-host';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-web-pair' });
    await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });

    // Failure 1 & 2: repeated URL on codingplan.fyi with legacy ActionFailed(network.request) + ToolInvocationCompleted(web.fetch)
    for (let i = 0; i < 2; i += 1) {
      await trajectory.append({
        runId,
        kind: 'ActionFailed',
        payload: { capability: 'network.request', host: 'codingplan.fyi', errorCode: 'EXECUTION_TIMED_OUT', timedOut: true }
      });
      await trajectory.append({
        runId,
        kind: 'ToolInvocationCompleted',
        payload: {
          name: 'web.fetch',
          ok: false,
          url: 'https://codingplan.fyi/pricing',
          errorCode: 'WEB_REQUEST_TIMEOUT',
          timedOut: true,
          timeoutMs: 12000,
          message: '网页读取超时（12000ms），未取得完整响应。'
        }
      });
    }

    // Failure 3: second distinct host with explicit toolName + generic errorCode lacking underlying cause/timeout
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      payload: { capability: 'network.request', toolName: 'web.fetch', host: 'docs.other-site.example', errorCode: 'EXECUTOR_RESULT_FAILED' }
    });
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'web.fetch',
        ok: false,
        url: 'https://docs.other-site.example/limits',
        errorCode: 'EXECUTOR_RESULT_FAILED',
        message: 'request failed'
      }
    });

    await trajectory.append({ runId, kind: 'TaskRunCompleted', payload: { outcomeStatus: 'SUCCEEDED' } });

    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logDir,
      threadId: thread.id
    });

    // Must be 3 paired failures, NOT 6 double-counted failures!
    assert.equal(bundle.totalHardFailures, 3);
    assert.equal(bundle.failureStats?.hardFailureCount, 3);
    assert.equal(bundle.failureStats?.actionFailedCount, 3);
    assert.equal(bundle.failureStats?.unmatchedToolFailureCount, 0);
    assert.equal(bundle.failureEvents?.length, 3);
    assert.equal(bundle.failureEvents[0].tool, 'web.fetch');
    assert.equal(bundle.failureEvents[0].timeoutMs, 12000);

    // Source index includes restricted-network-adapter & task-workspace-wiring
    assert.ok(bundle.toolSourceIndex?.['web.fetch']?.includes('runtime/src/restricted-network-adapter.mjs'));
    assert.ok(bundle.toolSourceIndex?.['web.fetch']?.includes('runtime/src/host/task-workspace-wiring.mjs'));

    // Web diagnostics highlight multi-host, repeated target, and observability gap
    const webDiag = bundle.evidenceAssessment?.webNetworkDiagnostics;
    assert.equal(webDiag?.totalWebFailures, 3);
    assert.equal(webDiag?.distinctHostCount, 2);
    assert.equal(webDiag?.timedOutCount, 2);
    assert.equal(webDiag?.missingUnderlyingCauseCount, 1);
    assert.equal(webDiag?.multiHostFailureSuspected, true);
    assert.equal(webDiag?.observabilityGapSuspected, true);
    assert.equal(webDiag?.repeatedTargets?.[0]?.target, 'https://codingplan.fyi/pricing');
    assert.equal(webDiag?.repeatedTargets?.[0]?.count, 2);

    const signalCodes = bundle.preliminarySignals.map((s) => s.code);
    assert.ok(signalCodes.includes('WEB_MULTI_HOST_FAILURE_PATTERN'));
    assert.ok(signalCodes.includes('WEB_FAILURE_OBSERVABILITY_GAP'));
    assert.ok(signalCodes.includes('WEB_REPEATED_TARGET_RETRY'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('web.search internal degraded fallback is excluded from hardFailureCount and historical digest-only rows skip pointless drilldown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-degraded-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });

    const thread = await threads.create({
      title: '联网主引擎超时自动降级与历史摘要事件测试',
      cwd: 'C:\\Projects\\hmCodex-local'
    });
    await threads.setState(thread.id, 'COMPLETED');
    const runId = 'run-web-degraded-digest';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-web-degraded' });
    await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });

    // Orphan ActionFailed(network.request, timedOut: true) immediately recovered by web.search OK
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      payload: { capability: 'network.request', ok: false, timedOut: true, outcomeDigest: 'sha256:aaa' }
    });
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: { name: 'web.search', ok: true, query: 'workbuddy quota', durationMs: 3200 }
    });

    // Historical digest-only web.fetch failure (no errorCode/httpStatus/message in SQLite row)
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      payload: { capability: 'network.request', ok: false, outcomeDigest: 'sha256:bbb' }
    });
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'web.fetch',
        ok: false,
        inputDigest: 'sha256:in1',
        outputDigest: 'sha256:out1',
        url: 'https://codingplan.fyi/models/gpt-6.3-astra/',
        durationMs: 7751
      }
    });
    await trajectory.append({ runId, kind: 'TaskRunCompleted', payload: { outcomeStatus: 'SUCCEEDED' } });

    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logDir,
      threadId: thread.id
    });

    // Only the real web.fetch failure counts as hardFailure; web.search primary-engine timeout is degradedFallback
    assert.equal(bundle.totalHardFailures, 1);
    assert.equal(bundle.failureStats?.hardFailureCount, 1);
    assert.equal(bundle.failureStats?.degradedFallbackCount, 1);
    assert.equal(bundle.failureEvents?.length, 1);
    assert.equal(bundle.failureEvents[0].tool, 'web.fetch');
    assert.equal(bundle.failureEvents[0].digestOnlyUnrecoverable, true);
    assert.equal(bundle.evidenceAssessment?.historicalDigestOnlyCount, 1);
    assert.equal(bundle.evidenceAssessment?.recommendedDrillDownCalls, undefined);
    assert.match(bundle.evidenceAssessment?.historicalSchemaNote ?? '', /tool-registry\.mjs/);
    assert.ok(bundle.toolSourceIndex?.['web.fetch']?.includes('runtime/src/tool-registry.mjs'));
    assert.ok(typeof bundle.toolSourceHints?.['runtime/src/tool-registry.mjs'] === 'string');

    // listDiagnosableTasks (via scanThreadDiagnosticErrors) agrees on hardFailureCount = 1
    const listed = await listDiagnosableTasks({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath
    });
    assert.equal(listed.tasks[0].hardFailureCount, 1);

    // Validator strips misleading retroactive drill-down advice for unrecoverable digest-only rows
    const validated = validateAndNormalizeDiagnosisReport(
      '# 报告\n\n## 最终结论（手打速记版）\n- **问题性质**：证据不足\n\n**待补采证据（唯一不确定项）**：建议补采 seq 5 原文。',
      bundle
    );
    assert.ok(validated.warnings.includes('STRIPPED_UNRECOVERABLE_DRILLDOWN_SUGGESTION'));
    assert.doesNotMatch(validated.markdown, /建议补采 seq 5/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('multi-hop WINDOWS_FULL_LOCAL degraded fallback (+20/+40 seq gap) is excluded from hardFailureCount and legacy SHA-256 web.fetch digests recover exact status/errorCode', async () => {
  const { createHash } = await import('node:crypto');
  const canonicalJson = (v) => Array.isArray(v) ? `[${v.map(canonicalJson).join(',')}]`
    : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`
      : JSON.stringify(v) ?? 'null';
  const sha = (obj) => `sha256:${createHash('sha256').update(canonicalJson(obj)).digest('hex')}`;

  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-20seq-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });

    const thread = await threads.create({
      title: 'WINDOWS_FULL_LOCAL 20序号降级配对与历史摘要还原回归',
      cwd: 'C:\\Projects\\hmCodex-local'
    });
    await threads.setState(thread.id, 'COMPLETED');
    const runId = 'run-win-full-local-fallback-20';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-win-20' });
    await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });

    // 1. 1-hop web.search fallback separated by 20 events (like WINDOWS_FULL_LOCAL Intent/Approval/Lease)
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      payload: { capability: 'network.request', ok: false, timedOut: true, outcomeDigest: 'sha256:c213c74126c65e2a072933b446d4284df7c61c0432a23684dac0c527c9c28b76' }
    });
    for (let i = 0; i < 19; i += 1) {
      await trajectory.append({ runId, kind: 'ExecutionStateChanged', payload: { state: 'ACTIVE', step: i } });
    }
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: { name: 'web.search', ok: true, query: 'workbuddy quota', durationMs: 19169 }
    });

    // 2. 2-hop web.search fallback (Exa fails -> +18 events -> Bing fails -> +18 events -> DuckDuckGo succeeds)
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      payload: { capability: 'network.request', ok: false, timedOut: true, outcomeDigest: 'sha256:c213c74126c65e2a072933b446d4284df7c61c0432a23684dac0c527c9c28b76' }
    });
    for (let i = 0; i < 18; i += 1) {
      await trajectory.append({ runId, kind: 'ExecutionStateChanged', payload: { state: 'ACTIVE', hop: 1, step: i } });
    }
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      payload: { capability: 'network.request', ok: false, timedOut: true, outcomeDigest: 'sha256:c213c74126c65e2a072933b446d4284df7c61c0432a23684dac0c527c9c28b76' }
    });
    for (let i = 0; i < 18; i += 1) {
      await trajectory.append({ runId, kind: 'ExecutionStateChanged', payload: { state: 'ACTIVE', hop: 2, step: i } });
    }
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: { name: 'web.search', ok: true, query: 'workbuddy international', durationMs: 26400 }
    });

    // 3. Three legacy digest-only web.fetch failures (timeout, HTTP 404, HTTP 403 challenge)
    const legacyTimeout = {
      ok: false, status: null, url: 'https://raw.githubusercontent.com/wmpeng/codingplan/main/README.md',
      errorCode: 'WEB_REQUEST_TIMEOUT', message: '网页读取超时，未取得完整响应。', nextAction: 'TRY_ANOTHER_WEB_SOURCE', timedOut: true
    };
    const legacy404 = {
      ok: false, status: 404, url: 'https://codingplan.fyi/models/gpt-6.3-astra/',
      errorCode: 'WEB_SOURCE_UNAVAILABLE', message: 'The source returned HTTP 404. Switch to another source.', nextAction: 'TRY_ANOTHER_WEB_SOURCE'
    };
    const legacy403 = {
      ok: false, status: 403, url: 'https://linux.do/t/topic/3375947',
      errorCode: 'WEB_SOURCE_CHALLENGE', message: 'The source returned a verification page. Switch to another source.', nextAction: 'TRY_ANOTHER_WEB_SOURCE'
    };

    for (const [item, timedOut, durationMs] of [[legacyTimeout, true, 12777], [legacy404, false, 7751], [legacy403, false, 3247]]) {
      await trajectory.append({
        runId,
        kind: 'ActionFailed',
        payload: { capability: 'network.request', ok: false, ...(timedOut ? { timedOut: true } : {}), outcomeDigest: 'sha256:0000000000000000000000000000000000000000000000000000000000000000' }
      });
      await trajectory.append({
        runId,
        kind: 'ToolInvocationCompleted',
        payload: {
          name: 'web.fetch',
          ok: false,
          url: item.url,
          outputDigest: sha(item),
          ...(timedOut ? { timedOut: true } : {}),
          durationMs
        }
      });
    }
    await trajectory.append({ runId, kind: 'TaskRunCompleted', payload: { outcomeStatus: 'SUCCEEDED' } });

    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logDir,
      threadId: thread.id
    });

    assert.equal(bundle.failureStats?.actionFailedCount, 6);
    assert.equal(bundle.failureStats?.degradedFallbackCount, 3);
    assert.equal(bundle.failureStats?.hardFailureCount, 3);
    assert.equal(bundle.evidenceAssessment?.level, 'CONFIRMED');
    assert.equal(bundle.evidenceAssessment?.webNetworkDiagnostics?.missingUnderlyingCauseCount, 0);
    assert.equal(bundle.evidenceAssessment?.webNetworkDiagnostics?.timedOutCount, 1);

    const byUrl = new Map(bundle.failureEvents.map((e) => [e.sanitizedArgs?.url, e]));
    assert.equal(byUrl.get(legacyTimeout.url)?.errorCode, 'WEB_REQUEST_TIMEOUT');
    assert.equal(byUrl.get(legacy404.url)?.errorCode, 'WEB_SOURCE_UNAVAILABLE');
    assert.equal(byUrl.get(legacy404.url)?.httpStatus, 404);
    assert.equal(byUrl.get(legacy403.url)?.errorCode, 'WEB_SOURCE_CHALLENGE');
    assert.equal(byUrl.get(legacy403.url)?.httpStatus, 403);

    const listed = await listDiagnosableTasks({ harnessPath: dbPath, threadPath, trajectoryPath });
    assert.equal(listed.tasks[0].hardFailureCount, 3);

    // Validator flags contradiction when body verifies current source has error fields/circuit breaker but final block claims otherwise
    const contradicted = validateAndNormalizeDiagnosisReport(
      [
        '# DDA 任务问题根因定位报告',
        '## 3. 根因定位结论',
        '当前源码均已具备字段透出与同 URL 熔断。',
        '## 最终结论（手打速记版）',
        '- **手打定位结论**：web.fetch 12s 超时且缺 errorCode，多站失败无熔断降级'
      ].join('\n'),
      bundle
    );
    assert.ok(contradicted.warnings.includes('FINAL_SUMMARY_CONTRADICTS_SOURCE_VERIFICATION'));
    // Multi-host distinct single failures route to multihost timeout probe rather than repeated-URL circuit breaker
    assert.ok(bundle.rsiSuggestions.some((s) => s.id === 'rsi-web-multihost-timeout-probe'));
    assert.equal(bundle.rsiSuggestions.some((s) => s.id === 'rsi-web-lookup-resilience'), false);
    assert.ok(bundle.failureEvents.every((evt) => evt.noExtraDetailInStore === true));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('collectTaskDiagnosticBundle pre-slices governed workspace toolSourceSnippets and detects post-run source drift', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-drift-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  const workspaceDir = join(dir, 'repo');
  await mkdir(logDir, { recursive: true });
  await mkdir(join(workspaceDir, 'runtime', 'src'), { recursive: true });
  try {
    await writeFile(
      join(workspaceDir, 'runtime', 'src', 'tool-registry.mjs'),
      [
        '// synthetic runtime tool-registry',
        'export const findFirstInvalidJsonIssue = (value) => value === undefined ? { path: "$" } : null;',
        'const failAfterEffect = (code, msg) => ({ code, msg });'
      ].join('\n'),
      'utf8'
    );

    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });

    const thread = await threads.create({
      title: '旧版诊断工具输出非JSON测试',
      cwd: workspaceDir
    });
    await threads.setState(thread.id, 'FAILED');
    const runId = 'run-diag-drift-001';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-drift-1' });
    // Timestamp clearly in the past so the newly written workspace file has mtime > lastEventAtMs
    const oldTs = Date.now() - 120_000;
    await trajectory.append({ runId, kind: 'TaskRunCreated', emittedAtMs: oldTs, appVersion: '0.1.0', payload: { threadId: thread.id } });
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      emittedAtMs: oldTs + 500,
      appVersion: '0.1.0',
      payload: {
        name: 'diagnostics.diagnose_task',
        ok: false,
        errorCode: 'TOOL_INVALID_OUTPUT',
        message: 'output must be JSON data'
      }
    });

    const { utimesSync } = await import('node:fs');
    const futureSec = Math.floor((Date.now() + 10_000) / 1000);
    utimesSync(join(workspaceDir, 'runtime', 'src', 'tool-registry.mjs'), futureSec, futureSec);

    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logDir,
      threadId: thread.id
    });

    assert.equal(bundle.environment?.sourceDriftDetected, true);
    assert.ok(bundle.environment?.modifiedSinceRunFiles?.includes('runtime/src/tool-registry.mjs'));
    assert.match(bundle.environment?.sourceDriftWarning ?? '', /版本或源码漂移/);
    assert.ok(Array.isArray(bundle.toolSourceSnippets?.['runtime/src/tool-registry.mjs']));
    assert.match(bundle.toolSourceSnippets['runtime/src/tool-registry.mjs'][0].excerpt, /findFirstInvalidJsonIssue/);
    assert.match(bundle.offlineHandoffMarkdown ?? '', /版本\/源码漂移提示/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('multi-host WEB_SOURCE_CHALLENGE uses exact toolCallId pairing, surfaces httpDurationMs/redirectHops/degradedFallbacks, cleans neighborSummary, pre-slices thresholds & negative cache, routes domain cooldown RSI, reconciles contradictions, and marks selfHealedTransientOnly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-jepa-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });
    const repoRoot = join(new URL('../..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1'));

    const threadChallenge = await threads.create({
      title: 'JEPA是什么，为什么这么多人关注',
      cwd: repoRoot
    });
    await threads.setState(threadChallenge.id, 'COMPLETED');
    const runId = 'run-jepa-challenge-001';
    await threads.attachRun(threadChallenge.id, { runId, sessionId: 'sess-jepa-1' });
    await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: threadChallenge.id } });

    // 1. web.search internal degraded fallback: Exa fails -> Bing succeeds (same toolCallId)
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      payload: {
        capability: 'network.request',
        toolName: 'web.search',
        toolCallId: 'call-search-1',
        searchEngine: 'exa',
        host: 'mcp.exa.ai',
        errorCode: 'EXECUTOR_NETWORK_TIMEOUT',
        timedOut: true,
        httpDurationMs: 12000
      }
    });
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'web.search',
        toolCallId: 'call-search-1',
        ok: true,
        engine: 'bing',
        query: 'JEPA world models',
        httpDurationMs: 920,
        durationMs: 13010
      }
    });

    // 2. First web.fetch HTTP 403 challenge with redirectHops=1 and outer durationMs > 12000 while httpDurationMs is fast
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      payload: {
        capability: 'network.request',
        toolName: 'web.fetch',
        toolCallId: 'call-fetch-1',
        host: 'www.turingpost.com',
        httpStatus: 403,
        errorCode: 'WEB_SOURCE_CHALLENGE',
        httpDurationMs: 850,
        redirectHops: 1
      }
    });
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'web.fetch',
        toolCallId: 'call-fetch-1',
        ok: false,
        url: 'https://www.turingpost.com/p/jepa-world-models-2026',
        httpStatus: 403,
        errorCode: 'WEB_SOURCE_CHALLENGE',
        message: 'The source returned a verification page. Switch to another source.',
        nextAction: 'TRY_ANOTHER_WEB_SOURCE',
        consecutiveFailures: 1,
        httpDurationMs: 850,
        redirectHops: 1,
        durationMs: 12438
      }
    });

    // 3. Second distinct-host web.fetch HTTP 403 challenge followed by successful third source
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      payload: {
        capability: 'network.request',
        toolName: 'web.fetch',
        toolCallId: 'call-fetch-2',
        host: 'techcrunch.com',
        httpStatus: 403,
        errorCode: 'WEB_SOURCE_CHALLENGE',
        httpDurationMs: 420
      }
    });
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'web.fetch',
        toolCallId: 'call-fetch-2',
        ok: false,
        url: 'https://techcrunch.com/2026/03/09/yann-lecuns-ami-labs-raises-1-03-billion-to-build-world-models/',
        httpStatus: 403,
        errorCode: 'WEB_SOURCE_CHALLENGE',
        message: 'The source returned a verification page. Switch to another source.',
        nextAction: 'TRY_ANOTHER_WEB_SOURCE',
        consecutiveFailures: 1,
        httpDurationMs: 420,
        durationMs: 2331
      }
    });
    await trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'web.fetch',
        toolCallId: 'call-fetch-3',
        ok: true,
        url: 'https://ai.meta.com/research/jepa/',
        durationMs: 640
      }
    });
    await trajectory.append({ runId, kind: 'TaskRunCompleted', payload: { outcomeStatus: 'SUCCEEDED' } });

    // Contrast thread with shell failure must NOT be flagged selfHealedTransientOnly
    const threadShell = await threads.create({
      title: '构建失败任务',
      cwd: repoRoot
    });
    await threads.setState(threadShell.id, 'COMPLETED');
    const runShell = 'run-shell-not-self-healed';
    await threads.attachRun(threadShell.id, { runId: runShell, sessionId: 'sess-shell-1' });
    await trajectory.append({ runId: runShell, kind: 'TaskRunCreated', payload: { threadId: threadShell.id } });
    await trajectory.append({
      runId: runShell,
      kind: 'ToolInvocationCompleted',
      payload: { name: 'shell.execute', ok: false, exitCode: 1, errorCode: 'EXECUTOR_RESULT_FAILED' }
    });
    await trajectory.append({ runId: runShell, kind: 'TaskRunCompleted', payload: { outcomeStatus: 'SUCCEEDED' } });

    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logDir,
      threadId: threadChallenge.id
    });

    assert.equal(bundle.failureStats?.actionFailedCount, 3);
    assert.equal(bundle.failureStats?.hardFailureCount, 2);
    assert.equal(bundle.failureStats?.degradedFallbackCount, 1);
    assert.equal(bundle.failureStats?.degradedFallbacks?.length, 1);
    assert.equal(bundle.failureStats?.degradedFallbacks?.[0]?.failedEngine, 'exa');
    assert.equal(bundle.failureStats?.degradedFallbacks?.[0]?.recoveredEngine, 'bing');
    assert.equal(bundle.failureStats?.degradedFallbacks?.[0]?.tool, 'web.search');

    assert.equal(bundle.failureEvents?.length, 2);
    assert.equal(bundle.failureEvents[0].toolCallId, 'call-fetch-1');
    assert.equal(bundle.failureEvents[0].httpDurationMs, 850);
    assert.equal(bundle.failureEvents[0].redirectHops, 1);
    assert.equal(bundle.failureEvents[0].neighborSummary?.prev, 'ToolInvocationCompleted:web.search:OK');
    assert.equal(bundle.failureEvents[0].neighborSummary?.next, 'ToolInvocationCompleted:web.fetch:FAILED');
    assert.doesNotMatch(bundle.failureEvents[0].neighborSummary?.prev ?? '', /ActionFailed:network\.request/);
    assert.doesNotMatch(bundle.failureEvents[0].neighborSummary?.next ?? '', /ActionFailed:network\.request/);
    assert.equal(bundle.failureEvents[1].neighborSummary?.next, 'ToolInvocationCompleted:web.fetch:OK');

    // Pre-sliced snippets include thresholds/negative-cache in controlled-tools.mjs and definition of readLookupResponse in web-lookup.mjs
    const controlledSnippets = bundle.toolSourceSnippets?.['runtime/src/controlled-tools.mjs'] ?? [];
    assert.ok(controlledSnippets.some((s) => s.excerpt.includes('perUrlFailureThreshold')));
    assert.ok(controlledSnippets.some((s) => s.excerpt.includes('cacheableLookupResult') && s.excerpt.includes('WEB_SOURCE_CHALLENGE')));
    const webLookupSnippets = bundle.toolSourceSnippets?.['runtime/src/web-lookup.mjs'] ?? [];
    assert.ok(webLookupSnippets.some((s) => s.excerpt.includes('const pageChallenge =')));
    assert.ok(webLookupSnippets.some((s) => s.excerpt.includes('const readLookupResponse =')));

    // Evidence-aware RSI routing skips duplicate errorCode-exposure suggestion and emits domain cooldown
    assert.equal(bundle.evidenceAssessment?.webNetworkDiagnostics?.allChallengeFailures, true);
    assert.equal(bundle.rsiSuggestions.some((s) => s.id === 'rsi-tool-contract-ergonomics'), false);
    assert.ok(bundle.rsiSuggestions.some((s) => s.id === 'rsi-web-challenge-domain-cooldown'));
    assert.match(bundle.offlineHandoffMarkdown ?? '', /外部站点 HTTP 403 反爬验证页/);
    assert.match(bundle.offlineHandoffMarkdown ?? '', /无需改代码：外部站点返回403反爬验证页/);

    // Validator reconciles correlator-flagged RSI contradiction and duplicate URL negative-cache summaries
    const reconciledByCorrelator = validateAndNormalizeDiagnosisReport([
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 7. 交叉核验与替代假设补充（代码/机制子Agent）',
      '- **手打结论核查**：手打 RSI 改进与源码有矛盾，建议改写为「为同域同错误类扩展人机校验冷却与预算并校准提示」。',
      '## 最终结论（手打速记版）',
      '- **问题性质**：不可代码修复（外部站点反爬）',
      '- **手打定位结论**：无需改代码：两站 403 反爬验证页已换源成功。',
      '- **手打 RSI 改进**：web.fetch 403 反爬记负缓存并提示改走 web.search，补回归单测。'
    ].join('\n'), bundle);
    assert.ok(reconciledByCorrelator.warnings.includes('RECONCILED_CORRELATOR_RSI_CONTRADICTION'));
    assert.match(reconciledByCorrelator.markdown, /- \*\*手打 RSI 改进\*\*：为同域同错误类扩展人机校验冷却与预算并校准提示/);

    const calibratedDup = validateAndNormalizeDiagnosisReport([
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 最终结论（手打速记版）',
      '- **问题性质**：不可代码修复（外部站点反爬）',
      '- **手打定位结论**：无需改代码：两站 403 反爬验证页已换源成功。',
      '- **手打 RSI 改进**：web.fetch 403 反爬记负缓存并提示改走 web.search。'
    ].join('\n'), bundle);
    assert.ok(calibratedDup.warnings.includes('CALIBRATED_DUPLICATE_CAPABILITY_RSI_SUMMARY'));
    assert.match(calibratedDup.markdown, /同域跨URL冷却/);

    // listDiagnosableTasks surfaces selfHealedTransientOnly for challenge-only succeeded thread only
    const listed = await listDiagnosableTasks({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath
    });
    const jepaTask = listed.tasks.find((t) => t.threadId === threadChallenge.id);
    const shellTask = listed.tasks.find((t) => t.threadId === threadShell.id);
    assert.equal(jepaTask?.selfHealedTransientOnly, true);
    assert.equal(shellTask?.selfHealedTransientOnly, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('collectTaskDiagnosticBundle surfaces GIT_PUSH_UNVERIFIED on 0-hard-failure UNCERTAIN verification runs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-git-push-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });
    const thread = await threads.create({ title: '提交并推送代码', cwd: dir });
    await threads.setState(thread.id, 'COMPLETED');
    const runId = 'run-git-push-unverified-001';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-git-push-1' });
    await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });
    await trajectory.append({
      runId,
      kind: 'SemanticVerificationCompleted',
      payload: {
        status: 'UNCERTAIN',
        summary: 'No successful git push was observed.',
        failureCodes: ['GIT_PUSH_UNVERIFIED'],
        nextAction: 'NEED_PUSH_CREDENTIALS'
      }
    });
    await trajectory.append({ runId, kind: 'TaskRunCompleted', payload: { state: 'COMPLETED' } });

    const bundle = await collectTaskDiagnosticBundle({
      threadId: thread.id,
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logsDir: logDir
    });
    const signalCodes = bundle.preliminarySignals.map((s) => s.code);
    assert.ok(signalCodes.includes('VERIFICATION_FAILED'), JSON.stringify(signalCodes));
    assert.ok(signalCodes.includes('GIT_PUSH_UNVERIFIED'), JSON.stringify(signalCodes));
    assert.match(bundle.offlineHandoffMarkdown ?? '', /GIT_PUSH_UNVERIFIED/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('deriveRsiSuggestions emits fine-grained patch, schema, identical-loop, git-delivery, context/vision rules, disabled skill drafts, and deduplicates existing skills', () => {
  const failureEvents = [
    { tool: 'file.patch', taxonomy: FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION, errorCode: 'PATCH_CONTEXT_MISMATCH', sanitizedArgs: { path: 'src/a.mjs' } },
    { tool: 'file.patch', taxonomy: FAILURE_TAXONOMY.TOOL_RUNTIME_EXCEPTION, errorCode: 'PATCH_CONTEXT_MISMATCH', sanitizedArgs: { path: 'src/a.mjs' } },
    { tool: 'shell.execute', taxonomy: FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR, errorCode: 'INVALID_JSON', sanitizedArgs: { command: 'npm test' } },
    { tool: 'shell.execute', taxonomy: FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE, errorCode: 'EXIT_1', sanitizedArgs: { command: 'npm', args: ['run', 'build'] }, errorMessage: 'maximum context length exceeded' }
  ];
  const patchDiag = analyzePatchAndSchemaFailures(failureEvents, []);
  assert.equal(patchDiag.patchFailureCount, 2);
  assert.deepEqual(patchDiag.repeatedPatchFiles, [{ file: 'src/a.mjs', count: 2 }]);
  assert.equal(patchDiag.schemaArgFailureCount, 1);

  const loopDiag = analyzePathAnomaliesAndLoops([{ runId: 'r1', eventCount: 45, modelUsage: { calls: 9 } }], failureEvents);
  assert.equal(loopDiag.repeatedIdenticalFailures.length, 1);
  assert.equal(loopDiag.highTurnRuns.length, 1);
  assert.equal(loopDiag.contextOverflowDetected, true);

  const suggestions = deriveRsiSuggestions({
    runs: [{ runId: 'r1', eventCount: 45, modelUsage: { calls: 9 }, taskFailed: { code: 'GIT_PUSH_AUTH_REQUIRED', message: 'vision model unsupported' } }],
    preliminarySignals: [
      { code: 'GIT_PUSH_UNVERIFIED', severity: 'MEDIUM', summary: 'unverified' },
      { code: 'GIT_PUSH_AUTH_REQUIRED', severity: 'HIGH', summary: 'auth' }
    ],
    failureEvents
  });
  const ids = suggestions.map((item) => item.id);
  assert.ok(ids.includes('rsi-patch-context-grounding'), JSON.stringify(ids));
  assert.ok(ids.includes('rsi-tool-schema-json-repair'), JSON.stringify(ids));
  assert.ok(ids.includes('rsi-identical-failure-circuit-breaker'), JSON.stringify(ids));
  assert.ok(ids.includes('rsi-delivery-git-evidence-gate'), JSON.stringify(ids));
  assert.ok(ids.includes('rsi-context-vision-routing-guard'), JSON.stringify(ids));

  for (const item of suggestions) {
    assert.ok(item.landingDraft?.skillDraft, `expected skillDraft for ${item.id}`);
    assert.match(item.landingDraft.skillDraft.skillId, /^[a-z0-9][a-z0-9_-]{1,63}$/u);
    assert.equal(item.landingDraft.skillDraft.enabled, false);
    assert.equal(item.landingDraft.memoryProposal?.scope, 'workspace');
    assert.ok(item.landingDraft.evolutionTaskPrompt?.includes('RSI'));
    assert.ok(item.shortNote && item.shortNote.length <= 50, `shortNote > 50 chars: ${item.shortNote}`);
  }

  // Existing enabled skill covering patch mismatch marks alreadyCoveredBySkill and ranks uncovered items first
  const deduped = deriveRsiSuggestions({
    runs: [{ runId: 'r1', eventCount: 45, modelUsage: { calls: 9 } }],
    preliminarySignals: [],
    failureEvents,
    existingSkills: [
      { id: 'rsi-patch-context-grounding', name: '补丁行号核验技能', enabled: true, source: 'user', matches: ['PATCH_CONTEXT_MISMATCH'] }
    ]
  });
  const patchItem = deduped.find((item) => item.id === 'rsi-patch-context-grounding');
  assert.ok(patchItem, 'expected covered patch item to remain visible');
  assert.equal(patchItem.alreadyCoveredBySkill?.enabled, true);
  assert.equal(patchItem.alreadyCoveredBySkill?.id, 'rsi-patch-context-grounding');
  assert.match(patchItem.suggestion, /已有启用技能/);
  const firstUncoveredIdx = deduped.findIndex((item) => !item.alreadyCoveredBySkill?.enabled);
  const coveredIdx = deduped.findIndex((item) => item.alreadyCoveredBySkill?.enabled);
  assert.ok(firstUncoveredIdx >= 0 && firstUncoveredIdx < coveredIdx);
});

test('aggregateCrossTaskRsi clusters recurring failures across threads, promotes priority, redacts secrets, and works via history-cli --rsi-summary', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-rsi-cohort-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  await mkdir(logDir, { recursive: true });
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });

    for (const [idx, title] of [[1, '修复构建 A'], [2, '修复构建 B']]) {
      const thread = await threads.create({ title, cwd: dir });
      await threads.setState(thread.id, 'COMPLETED');
      const runId = `run-cohort-${idx}`;
      await threads.attachRun(thread.id, { runId, sessionId: `sess-cohort-${idx}` });
      await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });
      await trajectory.append({
        runId,
        kind: 'ToolInvocationCompleted',
        payload: {
          name: 'file.patch',
          ok: false,
          status: 'FAILED',
          errorCode: 'PATCH_CONTEXT_MISMATCH',
          message: `patch failed bearer=sk-cohort-secret-token-${idx}0000000000`,
          path: 'src/app.mjs'
        }
      });
      await trajectory.append({ runId, kind: 'TaskRunCompleted', payload: { state: 'COMPLETED' } });
    }

    const summary = await aggregateCrossTaskRsi({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logsDir: logDir,
      existingSkills: [],
      limit: 20
    });
    assert.equal(summary.ok, true);
    assert.equal(summary.schemaVersion, 'dda.rsi_cohort_summary.v1');
    assert.equal(summary.scannedThreadCount, 2);
    assert.equal(summary.analyzedThreadCount, 2);
    assert.equal(summary.errorThreadCount, 2);
    const patchBacklog = summary.rsiBacklog.find((item) => item.signatureKey === 'patch:context-grounding');
    assert.ok(patchBacklog, JSON.stringify(summary.rsiBacklog.map((i) => i.signatureKey)));
    assert.equal(patchBacklog.affectedThreadCount, 2);
    assert.equal(patchBacklog.priority, 'HIGH');
    assert.ok(patchBacklog.impactScore >= 25);
    assert.doesNotMatch(JSON.stringify(summary), /sk-cohort-secret-token/);
    assert.match(summary.summaryMarkdown, /DDA 跨任务 RSI 递归自我改进聚合报告/);
    assert.equal(summary.rsiBacklog[0].landingDraft?.skillDraft?.enabled, false);

    const cliSummary = await runHistoryCommand('diagnose', [
      '--rsi-summary', 'true',
      '--harness-event-store', dbPath,
      '--thread-store', threadPath,
      '--trajectory-store', trajectoryPath,
      '--limit', '10'
    ]);
    assert.equal(cliSummary.ok, true);
    assert.equal(cliSummary.scannedThreadCount, 2);
    assert.ok(cliSummary.rsiBacklog.length > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('classifyFailureTaxonomy separates TOOL_OUTPUT_AFTER_EFFECT and output contract errors from SHELL_COMMAND_FAILURE and TOOL_SCHEMA_OR_ARG_ERROR', () => {
  assert.deepEqual(
    classifyFailureTaxonomy({ tool: 'shell.execute', errorCode: 'TOOL_OUTPUT_AFTER_EFFECT' }),
    { taxonomy: FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR, isPolicyBlock: false }
  );
  assert.deepEqual(
    classifyFailureTaxonomy({ tool: 'shell.execute', errorCode: 'TOOL_OUTPUT_TOO_LARGE' }),
    { taxonomy: FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR, isPolicyBlock: false }
  );
  assert.deepEqual(
    classifyFailureTaxonomy({ tool: 'shell.execute', errorCode: 'TOOL_INVALID_INPUT' }),
    { taxonomy: FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR, isPolicyBlock: false }
  );
  assert.deepEqual(
    classifyFailureTaxonomy({ tool: 'shell.execute', errorCode: 'EXECUTOR_RESULT_FAILED' }),
    { taxonomy: FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE, isPolicyBlock: false }
  );

  const suggestions = deriveRsiSuggestions({
    preliminarySignals: [
      { code: 'TOOL_OR_COMMAND_HARD_FAILURE', severity: 'HIGH', summary: 'hard failures' },
      { code: 'SHELL_COMMAND_FAILURE', severity: 'HIGH', summary: 'shell failure' },
      { code: 'TOOL_OUTPUT_CONTRACT_ERROR', severity: 'MEDIUM', summary: 'output oversized' }
    ],
    failureEvents: [
      {
        tool: 'shell.execute',
        taxonomy: FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE,
        errorCode: 'EXECUTOR_RESULT_FAILED',
        sanitizedArgs: { command: 'npm', args: ['run', 'build:windows:installer'], cwd: 'desktop' }
      },
      {
        tool: 'shell.execute',
        taxonomy: FAILURE_TAXONOMY.TOOL_OUTPUT_CONTRACT_ERROR,
        errorCode: 'TOOL_OUTPUT_AFTER_EFFECT',
        sanitizedArgs: { command: 'powershell', args: ['-NoProfile', '-Command', 'Get-ChildItem -Recurse'] },
        errorMessage: 'output exceeds configured limit'
      }
    ]
  });
  assert.ok(suggestions.some((s) => s.id === 'rsi-tool-output-budget-convergence'), JSON.stringify(suggestions.map((s) => s.id)));
  assert.ok(!suggestions.some((s) => s.id === 'rsi-tool-schema-json-repair'), JSON.stringify(suggestions.map((s) => s.id)));
  const contractSuggestion = suggestions.find((s) => s.id === 'rsi-tool-contract-ergonomics');
  assert.match(contractSuggestion?.title ?? '', /npm/);
});

test('firstFailureAnchor preserves Patient Zero across >20 failures and discoverDynamicSourceTargets builds snippets & outlines', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-diag-patient-zero-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  const wsDir = join(dir, 'repo');
  await mkdir(logDir, { recursive: true });
  await mkdir(join(wsDir, 'runtime', 'src'), { recursive: true });
  await writeFile(
    join(wsDir, 'runtime', 'src', 'custom-worker.mjs'),
    [
      'export function runCustomStep(input) {',
      '  if (!input) {',
      '    throw new Error("CUSTOM_STEP_EMPTY");',
      '  }',
      '  return input.trim();',
      '}',
      'export const helperFlag = true;'
    ].join('\n'),
    'utf8'
  );
  try {
    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });
    const thread = await threads.create({ title: '长链路雪崩定位', cwd: wsDir, state: 'FAILED' });
    const runId = 'run-patient-zero-01';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-pz-1' });
    await trajectory.append({ runId, kind: 'TaskRunCreated', payload: { threadId: thread.id } });
    for (let i = 0; i < 24; i += 1) {
      await trajectory.append({
        runId,
        kind: 'ToolInvocationCompleted',
        payload: {
          name: 'custom.worker',
          ok: false,
          errorCode: i === 0 ? 'PATIENT_ZERO_ROOT' : `CASCADE_ERR_${i}`,
          message: i === 0
            ? 'Error: boom at runCustomStep (runtime/src/custom-worker.mjs:3)'
            : 'Secondary cascade failure'
        }
      });
    }

    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logDir,
      threadId: thread.id
    });
    assert.equal(bundle.firstFailureAnchor?.errorCode, 'PATIENT_ZERO_ROOT');
    assert.match(bundle.firstFailureAnchor?.summary ?? '', /custom-worker\.mjs:3/);
    assert.match(bundle.offlineHandoffMarkdown ?? '', /首因锚点（Patient Zero）/);
    assert.ok(bundle.toolSourceIndex?.['discovered.stack_or_target']?.includes('runtime/src/custom-worker.mjs'));
    assert.ok(Array.isArray(bundle.toolSourceSnippets?.['runtime/src/custom-worker.mjs']));
    assert.match(bundle.toolSourceSnippets['runtime/src/custom-worker.mjs'][0].excerpt, /CUSTOM_STEP_EMPTY/);
    assert.ok(bundle.toolSourceOutlines?.['runtime/src/custom-worker.mjs']?.some((s) => s.name === 'runCustomStep'));

    const dyn = discoverDynamicSourceTargets({
      workspaceCwd: wsDir,
      failureEvents: [{ errorMessage: 'at runCustomStep (runtime/src/custom-worker.mjs:3)' }]
    });
    assert.deepEqual(dyn.files, ['runtime/src/custom-worker.mjs']);
    assert.deepEqual(dyn.targetsByFile['runtime/src/custom-worker.mjs'].lineHints, [3]);
    assert.ok(dyn.targetsByFile['runtime/src/custom-worker.mjs'].symbolHints.includes('runCustomStep'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('verifyDiagnosisReportGrounding and scoreDiagnosisReportRubric catch hallucinations, duplicate proposals, and verdict contradictions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-diag-grounding-'));
  const wsDir = join(dir, 'repo');
  await mkdir(join(wsDir, 'runtime', 'src'), { recursive: true });
  await writeFile(
    join(wsDir, 'runtime', 'src', 'controlled-tools.mjs'),
    [
      'const perUrlFailureThreshold = 2;',
      'const cacheableLookupResult = (r) => Boolean(r);',
      'export function runFetch() { return true; }'
    ].join('\n'),
    'utf8'
  );
  await writeFile(
    join(wsDir, 'runtime', 'src', 'host-wiring.mjs'),
    'export function realHelper() { return 1; }\n',
    'utf8'
  );
  try {
    const bundle = {
      totalHardFailures: 1,
      failureStats: { hardFailureCount: 1 },
      evidenceAssessment: { level: 'CONFIRMED' }
    };

    const badReport = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 1. 任务与环境信息',
      '- 摘要',
      '## 2. 问题现象与直接报错',
      '- 报错 `WEB_SOURCE_CHALLENGE`',
      '## 3. 根因定位结论',
      '- **可修复性判定**：可代码修复（DDA 缺陷）',
      '- 根因定位在 `runtime/src/ghost-file.mjs:10`',
      '- 在 `runtime/src/host-wiring.mjs:99` 的 `nonExistentFn()` 抛错',
      '## 4. 关键证据链（已脱敏）',
      '- seq=2',
      '## 5. 最小复现线索与修复建议',
      '- sanitizedArgs: {}',
      '## 6. RSI 改进建议（递归自我改进 / 防复发演进）',
      '- **[HIGH][工具] 负缓存**：建议为 403 新增单 URL 负缓存并增加 web.fetch 同 URL 熔断。',
      '## 最终结论（手打速记版）',
      '- **问题性质**：不可代码修复（外部站点反爬）',
      '- **手打定位结论**：无需改代码：外部403反爬拦截。',
      '- **手打 RSI 改进**：新增 URL 级负缓存防重复抓取。'
    ].join('\n');

    const badGrounding = verifyDiagnosisReportGrounding(badReport, { workspaceCwd: wsDir, bundle });
    assert.equal(badGrounding.checked, true);
    assert.equal(badGrounding.needsRepair, true);
    assert.equal(badGrounding.sectionVerdictMismatch, true);
    assert.deepEqual(badGrounding.unverifiedFiles, ['runtime/src/ghost-file.mjs']);
    assert.equal(badGrounding.outOfRangeCitations[0].file, 'runtime/src/host-wiring.mjs');
    assert.equal(badGrounding.unverifiedSymbols[0].symbol, 'nonExistentFn');
    assert.ok(badGrounding.duplicateCapabilities.length >= 2);
    const badScore = scoreDiagnosisReportRubric(badReport, bundle, badGrounding);
    assert.ok(badScore.score < 70, `expected bad score < 70, got ${badScore.score}`);

    const goodReport = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 1. 任务与环境信息',
      '- 摘要',
      '## 2. 问题现象与直接报错',
      '- seq=2 `WEB_SOURCE_CHALLENGE`',
      '## 3. 根因定位结论',
      '- **可修复性判定**：不可代码修复（外部站点反爬）',
      '- 在 `runtime/src/controlled-tools.mjs:1-3` 已具备 `runFetch()` 与单 URL 负缓存。',
      '- **已排除的替代假设**：已排除 DNS/TLS 与本地源码缺失。',
      '## 4. 关键证据链（已脱敏）',
      '- seq=2 `WEB_SOURCE_CHALLENGE`',
      '## 5. 最小复现线索与修复建议',
      '- 脱敏最小复现样本：sanitizedArgs={}',
      '## 6. RSI 改进建议（递归自我改进 / 防复发演进）',
      '- **[MEDIUM][Harness 护栏] 同域名冷却**：扩展同域名跨 URL 共享冷却｜目标改造面：`runtime/src/controlled-tools.mjs`｜最小验证探针：注入同域不同路径 403 单测。',
      '## 最终结论（手打速记版）',
      '- **问题性质**：不可代码修复（外部站点反爬）',
      '- **手打定位结论**：无需改代码：外部站点403反爬拦截。',
      '- **手打 RSI 改进**：联网护栏：扩展同域跨URL冷却并补单测回归。'
    ].join('\n');

    const goodGrounding = verifyDiagnosisReportGrounding(goodReport, { workspaceCwd: wsDir, bundle });
    assert.equal(goodGrounding.needsRepair, false, JSON.stringify(goodGrounding.issues));
    const goodScore = scoreDiagnosisReportRubric(goodReport, bundle, goodGrounding);
    assert.ok(goodScore.score >= 95, `expected good score >= 95, got ${goodScore.score}: ${JSON.stringify(goodScore.deductions)}`);
    assert.equal(goodScore.grade, 'EXCELLENT');

    // Historical deleted file citations must not be flagged as unverified files.
    const deletedRefReport = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 3. 根因定位结论',
      '- 提交 `95c6349` 删除了 `desktop/src-tauri/src/bin/openviking-server.rs` 并新增回归守卫。',
      '- 运行时目录当时残留已退役的 `desktop/src-tauri/src/bin/openviking-server.rs`（当前已返回 ENOENT）。'
    ].join('\n');
    const deletedGrounding = verifyDiagnosisReportGrounding(deletedRefReport, { workspaceCwd: wsDir, bundle });
    assert.deepEqual(deletedGrounding.unverifiedFiles, []);
    assert.equal(deletedGrounding.needsRepair, false, JSON.stringify(deletedGrounding.issues));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('win32 multi-cause presentation schema + Python GBK run indexes active Windows executor, pre-slices schema/task-runner/executor sources, emits exact forensics & dual-cause verdict', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-task-diag-win-schema-'));
  const dbPath = join(dir, 'hmcodex.db');
  const threadPath = join(dir, 'threads.json');
  const trajectoryPath = join(dir, 'trajectory.jsonl');
  const logDir = join(dir, 'logs');
  const wsDir = join(dir, 'repo');
  await mkdir(logDir, { recursive: true });
  await mkdir(join(wsDir, 'runtime', 'src', 'plugins'), { recursive: true });
  await mkdir(join(wsDir, 'runtime', 'src', 'platform'), { recursive: true });
  try {
    await writeFile(
      join(wsDir, 'runtime', 'src', 'tool-registry.mjs'),
      [
        'const validateValue = (value, schema, path = "input") => {',
        '  if (schema.additionalProperties === false) {',
        '    return `${path}.x is not allowed`;',
        '  }',
        '  return null;',
        '};',
        'const describeSchemaFailureDetails = (rootSchema, errorPath) => ({});',
        'fail(TOOL_ERROR_CODES.INVALID_INPUT, inputError, {});'
      ].join('\n'),
      'utf8'
    );
    await writeFile(
      join(wsDir, 'runtime', 'src', 'plugins', 'task-runner.mjs'),
      [
        'const expose = (tool) => ({',
        '  parameters: tool.promptSchema ?? tool.inputSchema',
        '});',
        'export const buildToolInputSchemaGuidance = (toolName) => ({ hint: toolName });',
        'const wrapError = () => ({',
        "  nextAction: 'FIX_ARGS',",
        '  allowedKeys: ["title"]',
        '});'
      ].join('\n'),
      'utf8'
    );
    await writeFile(
      join(wsDir, 'runtime', 'src', 'restricted-windows-executor.mjs'),
      [
        'export const safeEnvironment = (provided) => ({ ...process.env, ...(provided || {}) });',
        'export class RestrictedWindowsExecutor {}'
      ].join('\n'),
      'utf8'
    );
    await writeFile(
      join(wsDir, 'runtime', 'src', 'controlled-tools.mjs'),
      [
        "registry.register({ name: 'shell.execute', handler: async () => ({}) });"
      ].join('\n'),
      'utf8'
    );
    await writeFile(
      join(wsDir, 'runtime', 'src', 'presentation-tools.mjs'),
      [
        'const slideSchema = { properties: { title: {} } };',
        'export const topoStageSchema = { properties: { title: {}, nodes: {} } };',
        'const topoNodeItemSchema = { properties: { label: {} } };',
        'const slidePatchFieldsSchema = { properties: { ...slideSchema.properties } };',
        'const buildPromptSchema = {',
        '  properties: {',
        '    appendix: { type: "boolean" }',
        '  }',
        '};',
        'const patchPromptSchema = { properties: { ops: {} } };',
        "registry.register({",
        "  name: 'presentation.patch',",
        '  promptSchema: patchPromptSchema,',
        '  handler: async () => ({})',
        '});',
        "registry.register({",
        "  name: 'presentation.plan_storyline',",
        '  handler: async () => ({})',
        '});'
      ].join('\n'),
      'utf8'
    );
    await writeFile(
      join(wsDir, 'runtime', 'src', 'presentation-builder.mjs'),
      [
        'const nodeLabel = cleanText(node.label ?? node.title ?? node.name, 72);',
        'const stTitle = cleanText(st.title ?? st.name ?? st.label, 64);',
        'const rawNodes = Array.isArray(st.nodes) ? st.nodes : (Array.isArray(st.items) ? st.items : []);'
      ].join('\n'),
      'utf8'
    );

    const eventStore = createHarnessEventStore({ storagePath: dbPath });
    const trajectory = createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const threads = createThreadStore({ storagePath: threadPath, eventStore });
    const thread = await threads.create({ title: '写介绍dda的胶片', cwd: wsDir });
    await threads.setState(thread.id, 'COMPLETED');
    const runId = 'run-win-schema-gbk-001';
    await threads.attachRun(thread.id, { runId, sessionId: 'sess-win-schema-1' });
    const baseTs = Date.now() - 10_000;
    await trajectory.append({ runId, kind: 'TaskRunCreated', emittedAtMs: baseTs, payload: { threadId: thread.id } });
    const schemaErrors = [
      ['presentation.plan_storyline', 'input.slides[12].appendix is not allowed'],
      ['presentation.patch', 'input.ops[0].slide.layers[0].items is not allowed'],
      ['presentation.patch', 'input.ops[0].slide.stages[0].name is not allowed'],
      ['presentation.patch', 'input.ops[0].slide.stages[0].nodes[0] does not satisfy anyOf (input.ops[0].slide.stages[0].nodes[0].title is not allowed)']
    ];
    for (let i = 0; i < schemaErrors.length; i += 1) {
      const [name, message] = schemaErrors[i];
      await trajectory.append({
        runId,
        kind: 'ToolInvocationCompleted',
        emittedAtMs: baseTs + 100 * (i + 1),
        payload: { name, ok: false, errorCode: 'TOOL_INVALID_INPUT', message }
      });
    }
    const outDigest = 'sha256:' + 'c'.repeat(64);
    await saveProcessOutputLog(dbPath, runId, outDigest, {
      command: 'python',
      args: ['-c', 'print("•")'],
      cwd: '.',
      exitCode: 1,
      stderr: "UnicodeEncodeError: 'gbk' codec can't encode character '\\u2022' in position 0: illegal multibyte sequence"
    });
    await trajectory.append({
      runId,
      kind: 'ActionFailed',
      emittedAtMs: baseTs + 900,
      payload: {
        capability: 'shell.execute',
        command: 'python',
        args: ['-c', 'print("•")'],
        exitCode: 1,
        errorCode: 'EXECUTOR_RESULT_FAILED',
        outputDigest: outDigest,
        message: "UnicodeEncodeError: 'gbk' codec can't encode character '\\u2022'"
      }
    });
    await trajectory.append({ runId, kind: 'TaskRunCompleted', emittedAtMs: baseTs + 1000, payload: { outcomeStatus: 'SUCCEEDED' } });

    const bundle = await collectTaskDiagnosticBundle({
      harnessPath: dbPath,
      threadPath,
      trajectoryPath,
      logDir,
      threadId: thread.id,
      workspaceRoot: wsDir,
      platform: 'win32',
      releaseChannel: 'WINDOWS_FULL_LOCAL',
      skipSkillLookup: true
    });

    assert.ok(bundle.toolSourceIndex?.['presentation.patch']?.includes('runtime/src/presentation-tools.mjs'));
    assert.ok(bundle.toolSourceIndex?.['presentation.patch']?.includes('runtime/src/presentation-builder.mjs'));
    assert.ok(bundle.toolSourceIndex?.['presentation.patch']?.includes('runtime/src/plugins/task-runner.mjs'));
    assert.ok(bundle.toolSourceIndex?.['shell.execute']?.includes('runtime/src/restricted-windows-executor.mjs'));
    assert.ok(!bundle.toolSourceIndex?.['shell.execute']?.includes('runtime/src/platform/executor.mjs'));

    assert.ok(bundle.toolSourceSnippets?.['runtime/src/presentation-tools.mjs']?.length > 0);
    assert.ok(bundle.toolSourceSnippets?.['runtime/src/restricted-windows-executor.mjs']?.length > 0);
    assert.ok(bundle.toolSourceSnippets?.['runtime/src/plugins/task-runner.mjs']?.length > 0);
    assert.ok(bundle.toolSourceSnippets?.['runtime/src/tool-registry.mjs']?.length > 0);

    const scd = bundle.evidenceAssessment?.schemaContractDiagnostics;
    assert.equal(scd?.schemaContractFailureCount, 4);
    assert.equal(scd?.jsonParseFailureCount, 0);
    assert.equal(scd?.modelFacingGuidanceAlreadyInTaskRunner, true);
    assert.equal(scd?.promptSchemaExposureActive, true);
    assert.ok(scd?.toolsWithCondensedPromptSchema?.includes('presentation.patch'));
    assert.equal(scd?.sharedBuildAndPatchSlideSchema, true);
    assert.ok(scd?.schemaBuilderAliasDrifts?.some((d) => d.rejectedKey === 'name'));
    assert.ok(scd?.schemaBuilderAliasDrifts?.some((d) => d.rejectedKey === 'title'));
    assert.ok(scd?.schemaBuilderAliasDrifts?.some((d) => d.rejectedKey === 'items'));
    assert.ok(scd?.promptSchemaCrossToolConflicts?.some((c) => c.tool === 'presentation.plan_storyline' && c.rejectedKey === 'appendix'));

    const sed = bundle.evidenceAssessment?.shellEnvironmentDiagnostics;
    assert.equal(sed?.windowsPythonEncodingFailureCount, 1);
    assert.equal(sed?.activeExecutorModule, 'runtime/src/restricted-windows-executor.mjs');
    assert.equal(sed?.activeEnvFunction, 'safeEnvironment');
    assert.equal(analyzeShellEnvironmentFailures(bundle.failureEvents, bundle.runs, { platform: 'win32' })?.activeEnvFunction, 'safeEnvironment');

    const rsiIds = bundle.rsiSuggestions.map((s) => s.id);
    assert.ok(rsiIds.includes('rsi-tool-schema-contract-alignment'), JSON.stringify(rsiIds));
    assert.ok(rsiIds.includes('rsi-windows-python-utf8-env'), JSON.stringify(rsiIds));
    assert.ok(!rsiIds.includes('rsi-tool-schema-json-repair'), JSON.stringify(rsiIds));
    for (const s of bundle.rsiSuggestions) {
      assert.ok(s.shortNote && s.shortNote.length <= 50, `shortNote too long: ${s.shortNote}`);
    }

    const rootLine = /^-\s*\*\*手打定位结论\*\*：(.+)$/mu.exec(bundle.offlineHandoffMarkdown ?? '')?.[1] ?? '';
    assert.ok(rootLine.length > 0 && rootLine.length < 50, `rootLine invalid: ${rootLine}`);
    assert.match(rootLine, /presentation.*×4/);
    assert.match(rootLine, /pythonGBK/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('grounding, rubric, and validator catch win32 wrong-executor attribution, duplicate validateValue allowedKeys proposal, and omitted primary taxonomy in short summary', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-diag-guards-abc-'));
  const wsDir = join(dir, 'repo');
  await mkdir(join(wsDir, 'runtime', 'src', 'plugins'), { recursive: true });
  await mkdir(join(wsDir, 'runtime', 'src', 'platform'), { recursive: true });
  try {
    await writeFile(join(wsDir, 'runtime', 'src', 'restricted-windows-executor.mjs'), 'export const safeEnvironment = () => ({});\n', 'utf8');
    await writeFile(join(wsDir, 'runtime', 'src', 'platform', 'executor.mjs'), 'const executionEnv = () => ({});\n', 'utf8');
    await writeFile(join(wsDir, 'runtime', 'src', 'tool-registry.mjs'), 'const validateValue = () => null;\n', 'utf8');
    await writeFile(join(wsDir, 'runtime', 'src', 'plugins', 'task-runner.mjs'), 'export const buildToolInputSchemaGuidance = () => ({});\n', 'utf8');

    const bundle = {
      environment: { platform: 'win32', releaseChannel: 'WINDOWS_FULL_LOCAL' },
      totalHardFailures: 5,
      failureStats: {
        hardFailureCount: 5,
        byTaxonomy: {
          TOOL_SCHEMA_OR_ARG_ERROR: 4,
          SHELL_COMMAND_FAILURE: 1
        }
      },
      failureEvents: [
        { runId: 'r1', sequence: 1, tool: 'presentation.patch', taxonomy: FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR, errorCode: 'TOOL_INVALID_INPUT', errorMessage: 'input.ops[0].slide.stages[0].name is not allowed' },
        { runId: 'r1', sequence: 2, tool: 'presentation.patch', taxonomy: FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR, errorCode: 'TOOL_INVALID_INPUT', errorMessage: 'input.ops[0].slide.layers[0].items is not allowed' },
        { runId: 'r1', sequence: 3, tool: 'presentation.patch', taxonomy: FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR, errorCode: 'TOOL_INVALID_INPUT', errorMessage: 'input.ops[0].slide.stages[0].nodes[0].title is not allowed' },
        { runId: 'r1', sequence: 4, tool: 'presentation.plan_storyline', taxonomy: FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR, errorCode: 'TOOL_INVALID_INPUT', errorMessage: 'input.slides[12].appendix is not allowed' },
        { runId: 'r1', sequence: 5, tool: 'shell.execute', taxonomy: FAILURE_TAXONOMY.SHELL_COMMAND_FAILURE, errorCode: 'EXECUTOR_RESULT_FAILED', exitCode: 1, errorMessage: "UnicodeEncodeError: 'gbk' codec can't encode character '\\u2022'" }
      ],
      evidenceAssessment: {
        level: 'CONFIRMED',
        shellEnvironmentDiagnostics: { windowsPythonEncodingFailureCount: 1 }
      }
    };

    const flawedReport = [
      '# DDA 任务问题根因定位报告（已脱敏）',
      '## 1. 任务与环境信息',
      '- `WINDOWS_FULL_LOCAL`',
      '## 2. 问题现象与直接报错',
      '- seq=1 `TOOL_INVALID_INPUT`、seq=5 `EXECUTOR_RESULT_FAILED`',
      '## 3. 根因定位结论',
      '- **可修复性判定**：可代码修复（DDA 侧可改进）',
      '- 执行器 `runtime/src/platform/executor.mjs:1` 的 `executionEnv` 未注入 UTF-8。',
      '- **已排除的替代假设**：已排除审批拦截与网络错误。',
      '## 4. 关键证据链（已脱敏）',
      '- seq=1 `TOOL_INVALID_INPUT`',
      '## 5. 最小复现线索与修复建议',
      '- 脱敏最小复现样本：sanitizedArgs={}',
      '## 6. RSI 改进建议（递归自我改进 / 防复发演进）',
      '- **[HIGH][工具契约] 内联提示**：在 `tool-registry.mjs` 的 `validateValue` 报错字符串中内联 `(allowed: a, b)` 提示｜目标改造面：`runtime/src/tool-registry.mjs`｜最小验证探针：断言 message 含 allowed。',
      '## 最终结论（手打速记版）',
      '- **问题性质**：可代码修复（DDA 侧可改进）',
      '- **手打定位结论**：python GBK 编码崩溃致 exit=1',
      '- **手打 RSI 改进**：shell 默认注入 PYTHONUTF8；presentation 示例须给合法字段'
    ].join('\n');

    const grounding = verifyDiagnosisReportGrounding(flawedReport, { workspaceCwd: wsDir, bundle });
    assert.equal(grounding.needsRepair, true);
    assert.equal(grounding.platformMismatches.length, 1);
    assert.match(grounding.platformMismatches[0], /restricted-windows-executor\.mjs/);
    assert.ok(grounding.duplicateCapabilities.some((msg) => msg.includes('buildToolInputSchemaGuidance')));

    const score = scoreDiagnosisReportRubric(flawedReport, bundle, grounding);
    assert.ok(score.score <= 70, `expected <= 70, got ${score.score}: ${JSON.stringify(score.deductions)}`);
    assert.ok(score.deductions.some((d) => d.code === 'WRONG_PLATFORM_EXECUTOR'));
    assert.ok(score.deductions.some((d) => d.code === 'DUPLICATE_CAPABILITY_PROPOSAL'));
    assert.ok(score.deductions.some((d) => d.code === 'PRIMARY_CAUSE_OMITTED_IN_SUMMARY'));

    const normalized = validateAndNormalizeDiagnosisReport(flawedReport, bundle, { grounding });
    assert.ok(normalized.warnings.includes('PRIMARY_TAXONOMY_OMITTED_IN_SHORT_ROOT_CAUSE'));
    assert.ok(normalized.warnings.includes('GROUNDING_PLATFORM_MISMATCH'));
    assert.ok(normalized.warnings.includes('GROUNDING_DUPLICATE_CAPABILITY'));
    const fixedRootLine = /^-\s*\*\*手打定位结论\*\*：(.+)$/mu.exec(normalized.markdown)?.[1] ?? '';
    assert.match(fixedRootLine, /presentation参数越界×4\+/);
    assert.ok(fixedRootLine.length < 50, `fixedRootLine >= 50: ${fixedRootLine}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
