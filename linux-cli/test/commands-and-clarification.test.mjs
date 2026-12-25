import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { listenOnFetchablePort } from '../../runtime/test/helpers/listen-loopback.mjs';
import { clarificationResponse, describeClarification } from '../src/clarification.mjs';
import { createStdioApprovalIO } from '../src/terminal-approval.mjs';
import { formatHumanCommandResult, humanEventLine } from '../src/render.mjs';
import { main } from '../src/main.mjs';

const sse = (chunks) => [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}`), 'data: [DONE]'].join('\n\n') + '\n\n';

const sink = () => ({ text: '', write(chunk) { this.text += chunk; return true; } });

const isolatedEnv = async (root) => {
  const env = {
    PATH: process.env.PATH,
    HOME: join(root, 'home'),
    LOCALAPPDATA: join(root, 'localappdata'),
    LANG: 'C',
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
    DDA_PLATFORM: 'linux-cli'
  };
  await mkdir(env.HOME, { recursive: true });
  await mkdir(env.LOCALAPPDATA, { recursive: true });
  return env;
};

test('clarificationResponse supports prompt option index, prompt free text, and jsonl validation', () => {
  const request = {
    type: 'runtime_event',
    kind: 'clarification.requested',
    payload: {
      requestId: 'clarify-1',
      question: 'Choose target format?',
      options: [
        { optionId: 'option-1', label: 'Markdown' },
        { optionId: 'option-2', label: 'JSON' }
      ]
    }
  };
  const description = describeClarification(request);
  assert.match(description, /Choose target format\?/u);
  assert.match(description, /1\. Markdown/u);
  assert.match(description, /2\. JSON/u);

  const byIndex = clarificationResponse({ request, mode: 'prompt', tty: true, input: '2' });
  assert.equal(byIndex.answered, true);
  assert.deepEqual(byIndex.message, {
    type: 'clarification_response',
    requestId: 'clarify-1',
    selectedOptionId: 'option-2'
  });

  const freeText = clarificationResponse({ request, mode: 'prompt', tty: true, input: 'YAML please' });
  assert.equal(freeText.answered, true);
  assert.deepEqual(freeText.message, {
    type: 'clarification_response',
    requestId: 'clarify-1',
    answer: 'YAML please'
  });

  assert.equal(clarificationResponse({ request, mode: 'prompt', tty: false, input: '1' }).answered, false);
  assert.equal(clarificationResponse({ request, mode: 'prompt', tty: true, input: '   ' }).answered, false);

  const jsonlOption = clarificationResponse({
    request,
    mode: 'jsonl',
    input: JSON.stringify({ type: 'clarification_response', requestId: 'clarify-1', selectedOptionId: 'option-1' })
  });
  assert.equal(jsonlOption.answered, true);
  assert.equal(jsonlOption.message.selectedOptionId, 'option-1');

  const badOption = clarificationResponse({
    request,
    mode: 'jsonl',
    input: JSON.stringify({ type: 'clarification_response', requestId: 'clarify-1', selectedOptionId: 'option-99' })
  });
  assert.equal(badOption.answered, false);
});

test('createStdioApprovalIO queues approval and clarification lines in order', async () => {
  const stdin = new PassThrough();
  const stderr = sink();
  const io = createStdioApprovalIO({ stdin, stderr });
  try {
    const p1 = io.readApprovalLine();
    const p2 = io.readClarificationLine({ payload: { options: [{ optionId: 'option-1', label: 'A' }] } });
    stdin.write('y\n1\n');
    assert.equal(await p1, 'y');
    assert.equal(await p2, '1');
  } finally {
    io.close();
  }
});

test('humanEventLine and formatHumanCommandResult format new event kinds and query responses', () => {
  assert.match(humanEventLine({ kind: 'clarification.requested', payload: { question: 'Which dir?' } }), /等待补充说明.*Which dir\?/u);
  assert.match(humanEventLine({ kind: 'clarification.resolved', payload: { state: 'ANSWERED', answerPreview: 'src/' } }), /补充说明结果.*ANSWERED.*src\//u);
  assert.match(humanEventLine({ kind: 'verification.completed', payload: { status: 'PASS', summary: 'ok' } }), /验收完成.*PASS/u);
  assert.match(humanEventLine({ kind: 'model.stream_retry', payload: { streamAttempt: 2, discardedTextChars: 14 } }), /流式重试.*attempt=2.*discarded=14/u);

  assert.match(formatHumanCommandResult('thread', 'list', { threads: [{ id: 't1', title: 'Fix bug', status: 'IDLE' }] }), /t1.*\[IDLE\].*Fix bug/u);
  assert.match(formatHumanCommandResult('tools', undefined, { tools: [{ name: 'workspace.read', readOnly: true, description: 'Read file' }] }), /workspace\.read.*\[read-only\]/u);
  assert.match(formatHumanCommandResult('cancel', 'request', { runId: 'run-9' }), /runId=run-9/u);
  assert.match(formatHumanCommandResult('memory', 'list', { memories: [] }), /暂无记忆记录/u);
});

test('new CLI operational and query commands validate args and run end-to-end', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-cli-cmds-'));
  const env = await isolatedEnv(root);
  const dataDir = join(root, 'data-root');

  const run = async (argv, format = 'jsonl') => {
    const stdout = sink();
    const stderr = sink();
    const code = await main([...argv, '--data-dir', dataDir, '--format', format], {
      stdout,
      stderr,
      env,
      isTTY: format === 'human',
      disableSignals: true
    });
    const parsed = format === 'jsonl'
      ? stdout.text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).at(-1)
      : undefined;
    return { code, stdout: stdout.text, stderr: stderr.text, parsed };
  };

  // Argument validation fails closed.
  const badCancel = await run(['cancel']);
  assert.equal(badCancel.code, 2);
  assert.equal(badCancel.parsed.error.code, 'ARGUMENT_INVALID');

  const badDiagnose = await run(['diagnose']);
  assert.equal(badDiagnose.code, 2);
  assert.equal(badDiagnose.parsed.error.code, 'ARGUMENT_INVALID');

  const badSubcmd = await run(['memory', 'bogus']);
  assert.equal(badSubcmd.code, 2);
  assert.equal(badSubcmd.parsed.error.code, 'UNKNOWN_COMMAND');

  // Cancel request + list round-trip.
  const cancelReq = await run(['cancel', '--run-id', 'run-demo-1', '--reason', 'CLI_TEST']);
  assert.equal(cancelReq.code, 0, cancelReq.stdout + cancelReq.stderr);
  assert.equal(cancelReq.parsed.ok, true);
  assert.equal(cancelReq.parsed.runId, 'run-demo-1');

  const cancelList = await run(['cancel', 'list']);
  assert.equal(cancelList.code, 0, cancelList.stdout + cancelList.stderr);
  assert.equal(cancelList.parsed.ok, true);
  assert.ok(cancelList.parsed.requests.some((r) => r.runId === 'run-demo-1'));

  const cancelListHuman = await run(['cancel', 'list'], 'human');
  assert.equal(cancelListHuman.code, 0);
  assert.match(cancelListHuman.stdout, /run-demo-1/u);

  // Query commands on fresh data root.
  for (const argv of [
    ['memory', 'list'],
    ['git-audit', 'list'],
    ['execution-state', 'list'],
    ['harness-events', 'summary'],
    ['model-profile', 'list'],
    ['plugin', 'list']
  ]) {
    const res = await run(argv);
    assert.equal(res.code, 0, `${argv.join(' ')}: ${res.stdout}${res.stderr}`);
    assert.equal(res.parsed.ok, true, argv.join(' '));
  }
});

test('interactive user.clarify works end-to-end in both jsonl and prompt modes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-cli-clarify-'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'README.md'), '# hello\n');

  let requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (requests.length === 1) {
      const args = JSON.stringify({
        question: 'Which output style do you prefer?',
        options: ['Brief summary', 'Detailed table']
      });
      res.end(sse([
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_clarify', type: 'function', function: { name: 'user.clarify', arguments: args } }] }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }
      ]));
      return;
    }
    const toolMsg = (body.messages ?? []).find((m) => m.role === 'tool');
    res.end(sse([
      { choices: [{ index: 0, delta: { content: `Confirmed choice: ${toolMsg?.content ?? ''}` }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
    ]));
  });
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  }));
  const port = await listenOnFetchablePort(server);

  const modelConfigPath = join(root, 'model-config.json');
  await writeFile(modelConfigPath, `${JSON.stringify({
    provider: 'openai-chat',
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_MODEL_KEY'
  })}\n`);
  const env = {
    ...(await isolatedEnv(root)),
    DDA_TEST_MODEL_KEY: 'clarify-fixture-key',
    DDA_MODEL_API_KEY_ENV: 'DDA_TEST_MODEL_KEY',
    DDA_MODEL_ENDPOINT: `http://127.0.0.1:${port}/chat/completions`,
    DDA_MODEL_CONFIG: modelConfigPath,
    DDA_JEV_ENABLED: '0'
  };

  // 1) JSONL mode: answer clarification.requested via approvalInput stream.
  requests = [];
  const approvalInput = new PassThrough();
  const stderrJsonl = sink();
  const stdoutJsonl = {
    text: '',
    write(chunk) {
      this.text += chunk;
      for (const line of String(chunk).split('\n')) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line);
          if (event.type === 'runtime_event' && event.kind === 'clarification.requested') {
            approvalInput.write(`${JSON.stringify({
              type: 'clarification_response',
              requestId: event.payload.requestId,
              selectedOptionId: event.payload.options[1].optionId
            })}\n`);
          }
        } catch {
          // ignore
        }
      }
      return true;
    }
  };
  const codeJsonl = await main([
    'task', '--workspace', workspace, '--prompt', 'summarize project',
    '--format', 'jsonl', '--approval-mode', 'jsonl',
    '--data-dir', join(root, 'data-jsonl'), '--timeout-ms', '45000'
  ], { stdout: stdoutJsonl, stderr: stderrJsonl, env, approvalInput, isTTY: false, disableSignals: true });
  approvalInput.end();
  assert.equal(codeJsonl, 0, stdoutJsonl.text + stderrJsonl.text);
  const jsonlLines = stdoutJsonl.text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.ok(jsonlLines.some((e) => e.kind === 'clarification.requested'));
  assert.ok(jsonlLines.some((e) => e.kind === 'clarification.resolved' && e.payload?.state === 'ANSWERED'));
  const finalJsonl = jsonlLines.at(-1);
  assert.equal(finalJsonl.ok, true);
  assert.match(finalJsonl.text, /Detailed table/u);

  // 2) Prompt (interactive TTY) mode: pick option "1" via readClarificationLine.
  requests = [];
  const stdoutPrompt = sink();
  const stderrPrompt = sink();
  const codePrompt = await main([
    'task', '--workspace', workspace, '--prompt', 'summarize project',
    '--format', 'human', '--approval-mode', 'prompt',
    '--data-dir', join(root, 'data-prompt'), '--timeout-ms', '45000'
  ], {
    stdout: stdoutPrompt,
    stderr: stderrPrompt,
    env,
    isTTY: true,
    approvalTTY: true,
    readApprovalLine: async () => 'n',
    readClarificationLine: async () => '1',
    disableSignals: true
  });
  assert.equal(codePrompt, 0, stdoutPrompt.text + stderrPrompt.text);
  assert.match(stderrPrompt.text, /需要补充说明/u);
  assert.match(stderrPrompt.text, /1\. Brief summary/u);
  assert.match(stdoutPrompt.text, /Brief summary/u);
});

test('diagnose --rsi-summary works in jsonl and human formats on an empty data root', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hmcodex-cli-rsi-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = join(root, 'data');
  const env = { ...process.env, DDA_DATA_DIR: dataDir };

  const jsonlOut = sink();
  const jsonlErr = sink();
  const codeJsonl = await main(['diagnose', '--rsi-summary', '--format', 'jsonl', '--data-dir', dataDir], {
    stdout: jsonlOut,
    stderr: jsonlErr,
    env,
    isTTY: false,
    disableSignals: true
  });
  assert.equal(codeJsonl, 0, jsonlOut.text + jsonlErr.text);
  const parsed = JSON.parse(jsonlOut.text.trim());
  assert.equal(parsed.ok, true);
  assert.equal(parsed.schemaVersion, 'dda.rsi_cohort_summary.v1');
  assert.ok(Array.isArray(parsed.rsiBacklog));

  const humanOut = sink();
  const humanErr = sink();
  const codeHuman = await main(['diagnose', '--rsi-summary', '--format', 'human', '--data-dir', dataDir], {
    stdout: humanOut,
    stderr: humanErr,
    env,
    isTTY: false,
    disableSignals: true
  });
  assert.equal(codeHuman, 0, humanOut.text + humanErr.text);
  assert.match(humanOut.text, /跨任务 RSI 聚合完成/u);
  assert.match(humanOut.text, /手打 RSI 改进/u);
});
