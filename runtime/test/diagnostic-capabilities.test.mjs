import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { boundOutput, createHeadTailBuffer } from '../src/runtime-safety-monitor.mjs';
import { buildTestProcessReceipt, extractTestFailures } from '../src/decision/build-test-verification.mjs';
import { formatProcessFailureSummary } from '../src/process-output-tail.mjs';
import { isSearchCommandNoMatch } from '../src/tool-outcome.mjs';
import {
  deleteRunResponse,
  readProcessOutputLogs,
  saveProcessOutputLog,
  saveRunResponse
} from '../src/run-response-store.mjs';
import { createHarnessEventStore } from '../src/harness-event-store.mjs';
import { diagnoseThreadHistory } from '../src/thread-history-reader.mjs';
import { runHistoryCommand } from '../src/history-cli.mjs';

test('createHeadTailBuffer preserves head, rolling tail, and test summary lines across overflow', () => {
  const buf = createHeadTailBuffer(512);
  buf.append('HEADER_LINE_1\n');
  buf.append('noise-a '.repeat(80) + '\n');
  buf.append('ℹ tests 1281\nℹ pass 1190\nℹ fail 89\nℹ skipped 2\n');
  buf.append('✖ failing tests:\n');
  buf.append('stack-frame '.repeat(120) + '\n');
  buf.append('FINAL_TAIL_MARKER\n');

  assert.equal(buf.truncated, true);
  const text = buf.toString();
  assert.match(text, /HEADER_LINE_1/);
  assert.match(text, /ℹ tests 1281/);
  assert.match(text, /ℹ fail 89/);
  assert.match(text, /FINAL_TAIL_MARKER/);
});

test('boundOutput head-tail preserves test summary lines from omitted middle while respecting byte/char limits', () => {
  const big = [
    'START_MARKER',
    'x'.repeat(2000),
    'ℹ tests 42',
    'ℹ pass 39',
    'ℹ fail 3',
    'y'.repeat(2500),
    'END_FAILURE_MARKER'
  ].join('\n');

  const bounded = boundOutput(big, { maxOutputBytes: 600, maxOutputChars: 600, strategy: 'head-tail' });
  assert.equal(bounded.truncated, true);
  assert.ok(bounded.text.length <= 600);
  assert.ok(Buffer.byteLength(bounded.text, 'utf8') <= 600);
  assert.match(bounded.text, /START_MARKER/);
  assert.match(bounded.text, /ℹ tests 42/);
  assert.match(bounded.text, /ℹ fail 3/);
  assert.match(bounded.text, /END_FAILURE_MARKER/);

  // Default head strategy stays unchanged for callers that rely on it.
  const headOnly = boundOutput(big, { maxOutputBytes: 100, maxOutputChars: 100 });
  assert.equal(headOnly.truncated, true);
  assert.ok(headOnly.text.startsWith('START_MARKER'));
  assert.ok(!headOnly.text.includes('END_FAILURE_MARKER'));
});

test('extractTestFailures and formatProcessFailureSummary capture structured test failure details', () => {
  const sampleOutput = [
    "Error [ERR_MODULE_NOT_FOUND]: Cannot find module 'C:\\repo\\runtime\\src\\kernel\\cell-approval.mjs' imported from C:\\repo\\runtime\\test\\cell-approval-session.test.mjs",
    'ℹ tests 12',
    'ℹ pass 10',
    'ℹ fail 2',
    '✖ failing tests:',
    'test at runtime\\test\\mid-task-approval.test.mjs:41:1',
    '✖ the danger check leaves pre-approved actions unflagged (2.1ms)',
    "  AssertionError [ERR_ASSERTION]: true !== false {",
    "    code: 'ERR_ASSERTION'",
    '  }'
  ].join('\n');

  const { failures, countsByCode } = extractTestFailures(sampleOutput);
  assert.equal(countsByCode.ERR_MODULE_NOT_FOUND, 1);
  assert.equal(countsByCode.ERR_ASSERTION, 1);
  assert.equal(failures.length, 2);

  const receipt = buildTestProcessReceipt({
    tool: 'shell.execute',
    request: { command: 'npm', args: ['test'], cwd: 'runtime' },
    output: { ok: false, exitCode: 1, stdout: sampleOutput, stderr: '', truncated: false },
    startedAtMs: 1000,
    endedAtMs: 2000,
    outputDigest: 'sha256:' + 'a'.repeat(64)
  });
  assert.deepEqual(receipt.testCounts, { tests: 12, pass: 10, fail: 2 });
  assert.equal(receipt.testFailures.length, 2);
  assert.equal(receipt.failureCountsByCode.ERR_MODULE_NOT_FOUND, 1);

  const summary = formatProcessFailureSummary({ stdout: sampleOutput, stderr: '' }, receipt);
  assert.match(summary, /测试 12 项（通过 10，失败 2）/);
  assert.match(summary, /ERR_MODULE_NOT_FOUND×1/);
  assert.match(summary, /首个失败：/);
});

test('isSearchCommandNoMatch classifies git ls-files --error-unmatch pathspec misses only', () => {
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'git',
    args: ['ls-files', '--error-unmatch', 'Cookies.devin.copy'],
    exitCode: 1,
    stderr: "error: pathspec 'Cookies.devin.copy' did not match any file(s) known to git\nDid you forget to 'git add'?\n"
  }), true);

  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'git',
    args: ['ls-files', '--error-unmatch', 'a.txt'],
    exitCode: 1,
    stderr: 'fatal: not a git repository'
  }), false);

  // git diff --quiet stays false (it signals diffs exist, not a missing match).
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'git',
    args: ['diff', '--quiet'],
    exitCode: 1,
    stderr: ''
  }), false);
});

test('diagnoseThreadHistory resolves sourceRunId lineage, live vs superseded states, probe misses, and saved process logs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-diagnose-'));
  try {
    const dbPath = join(dir, 'hmcodex.db');
    const threadPath = join(dir, 'threads.json');
    const store = createHarnessEventStore({ storagePath: dbPath });
    const threadId = 'thread-diag-1';
    const run1 = 'run-diag-1';
    const run2 = 'run-diag-2';
    const outDigest = 'sha256:' + 'b'.repeat(64);
    const respDigest = await (async () => {
      await saveRunResponse(dbPath, run2, 'Final review summary text.');
      const { createHash } = await import('node:crypto');
      return `sha256:${createHash('sha256').update('Final review summary text.', 'utf8').digest('hex')}`;
    })();
    await saveProcessOutputLog(dbPath, run2, outDigest, {
      command: 'npm',
      args: ['test'],
      cwd: 'runtime',
      exitCode: 1,
      failureSummary: '测试 3 项（通过 0，失败 3）· ERR_MODULE_NOT_FOUND×3',
      stdout: 'full saved stdout'
    });

    await store.append({
      runId: run1,
      kind: 'TaskRunCreated',
      payload: { threadId, requestedMode: 'CONTROLLED' }
    });
    await store.append({
      runId: run1,
      kind: 'RunStateChanged',
      payload: { from: 'CREATED', to: 'EXECUTING' }
    });
    await store.append({
      runId: run1,
      kind: 'ActionFailed',
      payload: { capability: 'shell.execute', ok: false, exitCode: 1 }
    });
    await store.append({
      runId: run1,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'shell.execute',
        ok: false,
        command: 'git',
        args: ['ls-files', '--error-unmatch', 'missing.txt'],
        exitCode: 1,
        outputTail: "error: pathspec 'missing.txt' did not match any file(s) known to git"
      }
    });

    // Resumed successor run
    await store.append({
      runId: run2,
      kind: 'TaskRunCreated',
      payload: { threadId, requestedMode: 'CONTROLLED' }
    });
    await store.append({
      runId: run2,
      kind: 'RunStateChanged',
      payload: { from: 'CREATED', to: 'RECOVERING', reason: 'EXPLICIT_RESUME', metadata: { sourceRunId: run1 } }
    });
    await store.append({
      runId: run2,
      kind: 'ActionFailed',
      payload: { capability: 'shell.execute', ok: false, exitCode: 1 }
    });
    await store.append({
      runId: run2,
      kind: 'ToolInvocationCompleted',
      payload: {
        name: 'shell.execute',
        ok: false,
        command: 'npm',
        args: ['test'],
        cwd: 'runtime',
        exitCode: 1,
        outputDigest: outDigest,
        outputTail: 'tail text'
      }
    });
    await store.append({
      runId: run2,
      kind: 'TaskRunCompleted',
      payload: { outcomeStatus: 'SUCCEEDED', outputDigest: respDigest }
    });

    const report = await diagnoseThreadHistory({ harnessPath: dbPath, threadPath, runId: run2 });
    assert.equal(report.ok, true);
    assert.equal(report.runCount, 2);
    assert.equal(report.totalActionFailed, 2);
    assert.equal(report.totalHardFailures, 1);
    assert.ok(report.warnings.some((w) => w.startsWith('MULTI_RUN_THREAD:')));
    assert.ok(!report.warnings.some((w) => w.startsWith('RUN_STILL_IN_PROGRESS:')));

    const r1 = report.runs.find((r) => r.runId === run1);
    const r2 = report.runs.find((r) => r.runId === run2);
    assert.equal(r1.state, 'SUPERSEDED');
    assert.equal(r1.supersededBy, run2);
    assert.equal(r1.actionFailures[0].expectedMiss, true);
    assert.equal(r1.actionFailures[0].errorCode, 'SEARCH_NO_MATCH');

    assert.equal(r2.state, 'SUCCEEDED');
    assert.equal(r2.sourceRunId, run1);
    assert.equal(r2.actionFailures[0].expectedMiss, false);
    assert.equal(r2.actionFailures[0].hasSavedProcessLog, true);
    assert.match(r2.actionFailures[0].failureSummary, /测试 3 项/);
    assert.equal(r2.responseAvailable, true);
    assert.match(r2.responsePreview, /Final review summary text/);

    const cliResult = await runHistoryCommand('diagnose', ['--harness-event-store', dbPath, '--thread-store', threadPath, '--run-id', run2]);
    assert.equal(cliResult.ok, true);
    assert.equal(cliResult.runCount, 2);

    const savedLogs = await readProcessOutputLogs(dbPath, run2);
    assert.equal(savedLogs[outDigest].stdout, 'full saved stdout');
    await deleteRunResponse(dbPath, run2);
    assert.deepEqual(await readProcessOutputLogs(dbPath, run2), {});
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
