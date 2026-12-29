import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { listenOnFetchablePort } from '../../runtime/test/helpers/listen-loopback.mjs';
import { main } from '../src/main.mjs';
import { parseCli } from '../src/parse-args.mjs';
import { isSilentHumanEvent } from '../src/render.mjs';
import { replCompleter, tokenizeReplArgs } from '../src/repl.mjs';

const BIN = fileURLToPath(new URL('../bin/dda.mjs', import.meta.url));
const SHELL_ARGS = ['-e', 'process.stdout.write("repl-approved-run")'];

const sse = (chunks) => [...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}`), 'data: [DONE]'].join('\n\n') + '\n\n';
const sink = () => ({ text: '', write(chunk) { this.text += String(chunk); return true; } });
const parseJsonl = (text) => text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));

async function createReplFixture(t, customHandler) {
  const root = await mkdtemp(join(tmpdir(), 'dda-repl-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'workspace');
  const workspace2 = join(root, 'workspace-2');
  await mkdir(workspace, { recursive: true });
  await mkdir(workspace2, { recursive: true });
  await writeFile(join(workspace, 'README.md'), '# repl workspace 1\n');
  await writeFile(join(workspace2, 'README.md'), '# repl workspace 2\n');

  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (req.url?.endsWith('/jev')) {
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
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ answers }));
      return;
    }
    requests.push(body);
    if (customHandler) {
      await customHandler({ req, res, body, requests, index: requests.length - 1 });
      return;
    }
    const allUserText = (body.messages ?? [])
      .filter((m) => m.role === 'user')
      .map((m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
      .join('\n');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(sse([
      { choices: [{ index: 0, delta: { content: `reply#${requests.length}:${allUserText.includes('ALPHA_TOKEN') ? 'HAS_ALPHA' : 'NO_ALPHA'}` }, finish_reason: null }] },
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
  const dataDir = join(root, 'dda-data');
  const env = {
    PATH: process.env.PATH,
    HOME: join(root, 'home'),
    LANG: 'C',
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_STATE_HOME: join(root, 'state'),
    XDG_CACHE_HOME: join(root, 'cache'),
    DDA_PLATFORM: 'linux-cli',
    DDA_TEST_MODEL_KEY: 'repl-fixture-key',
    DDA_MODEL_API_KEY_ENV: 'DDA_TEST_MODEL_KEY',
    DDA_MODEL_ENDPOINT: `http://127.0.0.1:${port}/chat/completions`,
    DDA_MODEL_CONFIG: modelConfigPath,
    DDA_JEV_ENABLED: '1',
    DDA_JEV_ENFORCE: '1',
    DDA_JEV_ENDPOINT: `http://127.0.0.1:${port}/jev`,
    DDA_JEV_API_KEY_ENV: 'DDA_TEST_JEV_KEY',
    DDA_TEST_JEV_KEY: 'repl-jev-fixture-key',
    DDA_LEASE_CAPABILITIES: 'shell.execute',
    DDA_LEASE_COMMANDS: 'node'
  };
  await mkdir(env.HOME, { recursive: true });
  return { root, workspace, workspace2, dataDir, env, requests, modelConfigPath };
}

test('parseCli, helpers, and startup validation enforce REPL contracts', async (t) => {
  assert.equal(parseCli(['repl', '--stream']).command, 'repl');
  assert.equal(parseCli(['repl', '--stream']).options.stream, true);
  assert.equal(parseCli(['chat']).command, 'chat');
  assert.equal(parseCli(['--repl']).options.repl, true);
  assert.equal(parseCli(['--interactive']).options.interactive, true);

  assert.equal(isSilentHumanEvent({ kind: 'model.text_delta' }), true);
  assert.equal(isSilentHumanEvent({ kind: 'model.reasoning_delta' }), true);
  assert.equal(isSilentHumanEvent({ kind: 'tool.call_delta' }), true);
  assert.equal(isSilentHumanEvent({ kind: 'model.request_started' }), true);
  assert.equal(isSilentHumanEvent({ kind: 'runtime.heartbeat' }), true);
  assert.equal(isSilentHumanEvent({ kind: 'tool.call_requested' }), false);

  assert.deepEqual(tokenizeReplArgs('create --name "hello world" \'a b\' c\\ d'), ['create', '--name', 'hello world', 'a b', 'c d']);
  assert.ok(replCompleter('/thr')[0].includes('/threads'));
  assert.ok(replCompleter('/provider u')[0].includes('use'));
  assert.deepEqual(replCompleter('plain text')[0], []);

  const f = await createReplFixture(t);
  const runStartup = async (argv, extra = {}) => {
    const stdout = sink();
    const stderr = sink();
    const stdin = new PassThrough();
    stdin.end();
    const code = await main([...argv, '--data-dir', f.dataDir], {
      stdout,
      stderr,
      stdin,
      env: f.env,
      isTTY: false,
      approvalTTY: false,
      disableSignals: true,
      ...extra
    });
    return { code, stdout: stdout.text, stderr: stderr.text };
  };

  const missingWs = await runStartup(['repl', '--workspace', join(f.root, 'nope'), '--format', 'jsonl']);
  assert.equal(missingWs.code, 4);
  assert.equal(JSON.parse(missingWs.stdout).error.code, 'WORKSPACE_NOT_FOUND');

  const blockedWs = await runStartup(['repl', '--workspace', '/proc', '--format', 'jsonl']);
  assert.equal(blockedWs.code, 4);
  assert.equal(JSON.parse(blockedWs.stdout).error.code, 'WORKSPACE_PATH_FORBIDDEN');

  const conflictWs = await runStartup(['repl', '--workspace', f.workspace, '--unbound-project', '--format', 'jsonl']);
  assert.equal(conflictWs.code, 2);
  assert.equal(JSON.parse(conflictWs.stdout).error.code, 'ARGUMENT_INVALID');

  const badApprovalJsonl = await runStartup(['repl', '--workspace', f.workspace, '--approval-mode', 'jsonl', '--format', 'jsonl']);
  assert.equal(badApprovalJsonl.code, 2);
  assert.equal(JSON.parse(badApprovalJsonl.stdout).error.code, 'APPROVAL_MODE_INVALID');

  const promptNoTty = await runStartup(['repl', '--workspace', f.workspace, '--approval-mode', 'prompt', '--format', 'jsonl']);
  assert.equal(promptNoTty.code, 5);
  assert.equal(JSON.parse(promptNoTty.stdout).error.code, 'APPROVAL_UNAVAILABLE');

  const badSubcmd = await runStartup(['repl', 'extra', '--workspace', f.workspace, '--format', 'jsonl']);
  assert.equal(badSubcmd.code, 2);

  const conflictPrompt = await runStartup(['repl', '--workspace', f.workspace, '--prompt', 'a', '--prompt-file', 'b', '--format', 'jsonl']);
  assert.equal(conflictPrompt.code, 2);
  assert.equal(JSON.parse(conflictPrompt.stdout).error.code, 'ARGUMENT_INVALID');

  // Alias entrypoints `--repl` and `chat` exit cleanly on immediate EOF.
  const chatRes = await runStartup(['chat', '--workspace', f.workspace]);
  assert.equal(chatRes.code, 0, chatRes.stderr);
  const flagRes = await runStartup(['--repl', '--workspace', f.workspace]);
  assert.equal(flagRes.code, 0, flagRes.stderr);
});

test('REPL preserves multi-turn thread context and supports /new, /threads, /thread, and /fork', async (t) => {
  const f = await createReplFixture(t);
  const stdin = new PassThrough();
  const stdout = sink();
  const stderr = sink();

  const waitForLine = (predicate) => new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const lines = stdout.text.trim().split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (predicate(parsed)) {
            clearInterval(timer);
            resolve(parsed);
            return;
          }
        } catch {
          // ignore
        }
      }
      if (Date.now() - started > 30000) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for line. stdout=${stdout.text}\nstderr=${stderr.text}`));
      }
    }, 40);
  });

  const replPromise = main([
    'repl', '--workspace', f.workspace, '--data-dir', f.dataDir,
    '--format', 'jsonl', '--approval-mode', 'deny', '--timeout-ms', '45000'
  ], {
    stdout,
    stderr,
    stdin,
    env: f.env,
    isTTY: false,
    approvalTTY: false,
    disableSignals: true
  });

  // Turn 1: establishes thread1 with ALPHA_TOKEN.
  stdin.write('remember ALPHA_TOKEN\n');
  const turn1 = await waitForLine((obj) => obj.ok === true && typeof obj.threadId === 'string' && typeof obj.text === 'string' && obj.text.includes('reply#1:'));
  const thread1 = turn1.threadId;
  assert.match(turn1.text, /reply#1:HAS_ALPHA/u);

  // Turn 2: reuses thread1; prior history must be forwarded to the model.
  stdin.write('what did I ask?\n');
  const turn2 = await waitForLine((obj) => obj.ok === true && typeof obj.text === 'string' && obj.text.includes('reply#2:'));
  assert.equal(turn2.threadId, thread1);
  const req2Text = JSON.stringify(f.requests[1].messages ?? []);
  assert.ok(req2Text.includes('ALPHA_TOKEN'), `expected prior turn history in request 2: ${req2Text}`);

  // /new resets thread; Turn 3 creates thread2 without ALPHA_TOKEN history.
  stdin.write('/new\n');
  await waitForLine((obj) => obj.ok === true && obj.threadId === null);
  stdin.write('fresh topic\n');
  const turn3 = await waitForLine((obj) => obj.ok === true && typeof obj.text === 'string' && obj.text.includes('reply#3:'));
  const thread2 = turn3.threadId;
  assert.notEqual(thread2, thread1);
  assert.match(turn3.text, /reply#3:NO_ALPHA/u);

  // /threads lists both threads.
  stdin.write('/threads\n');
  const listRes = await waitForLine((obj) => obj.ok === true && Array.isArray(obj.threads) && obj.threads.length >= 2);
  const listedIds = listRes.threads.map((item) => item.id);
  assert.ok(listedIds.includes(thread1));
  assert.ok(listedIds.includes(thread2));

  // /thread <thread1> switches back.
  stdin.write(`/thread ${thread1}\n`);
  await waitForLine((obj) => obj.ok === true && obj.thread?.id === thread1);

  // /fork creates a new thread branched from thread1.
  stdin.write('/fork forked-branch\n');
  const forkRes = await waitForLine((obj) => obj.ok === true && obj.thread?.id && obj.thread.id !== thread1 && obj.thread.id !== thread2 && obj.thread.title === 'forked-branch');
  assert.ok(forkRes.thread.id);

  stdin.write('/exit\n');
  const exitCode = await replPromise;
  assert.equal(exitCode, 0, stderr.text);
});

test('REPL handles interactive approval (y/n), non-TTY deny, and user.clarify via a single stdin stream', async (t) => {
  const f = await createReplFixture(t, async ({ res, body, index }) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const msgs = body.messages ?? [];
    const lastUserText = [...msgs].reverse().filter((m) => m.role === 'user').slice(0, 1)
      .map((m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n');
    const turnKey = lastUserText.includes('run shell 2') ? 'shell_2'
      : lastUserText.includes('run shell non-tty') ? 'shell_nontty'
        : 'shell_1';
    const expectedToolCallId = `call_${turnKey}`;
    const hasCurrentTurnToolOutput = msgs.some((m) => m.role === 'tool' && m.tool_call_id === expectedToolCallId);
    if (!hasCurrentTurnToolOutput && index < 10) {
      const args = JSON.stringify({ command: process.execPath, args: SHELL_ARGS });
      res.end(sse([
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: expectedToolCallId, type: 'function', function: { name: 'shell.execute', arguments: args } }] }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }
      ]));
      return;
    }
    res.end(sse([
      { choices: [{ index: 0, delta: { content: hasCurrentTurnToolOutput ? 'SHELL_FINISHED' : 'NORMAL_REPLY' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
    ]));
  });

  // 1) In-process REPL with prompt approval: first approve (y), then decline (n), then keep session alive!
  const stdin = new PassThrough();
  stdin.isTTY = true;
  const stderrStream = new PassThrough();
  stderrStream.isTTY = true;
  let stderrText = '';
  stderrStream.on('data', (chunk) => {
    stderrText += String(chunk);
  });
  const stdout = sink();

  const waitForStderr = (pattern, minCount = 1) => new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      const matches = stderrText.match(new RegExp(pattern.source, 'gu')) ?? [];
      if (matches.length >= minCount) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - started > 30000) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for ${pattern}. stderr=${stderrText}\nstdout=${stdout.text}`));
      }
    }, 30);
  });

  const replPromise = main([
    'repl', '--workspace', f.workspace, '--data-dir', f.dataDir,
    '--approval-mode', 'prompt', '--timeout-ms', '45000'
  ], {
    stdout,
    stderr: stderrStream,
    stdin,
    env: f.env,
    isTTY: true,
    approvalTTY: true,
    disableSignals: true
  });

  try {
    // First turn: approve shell.execute
    stdin.write('run shell 1\n');
    await waitForStderr(/批准这次操作？\[y\/N\] /u, 1);
    stdin.write('y\n');
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (/SHELL_FINISHED/u.test(stdout.text)) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 30000) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for SHELL_FINISHED. stdout=${stdout.text}\nstderr=${stderrText}`));
        }
      }, 30);
    });
    assert.match(stdout.text, /SHELL_FINISHED/u);

    // Second turn: decline shell.execute, session must stay alive
    stdin.write('run shell 2\n');
    await waitForStderr(/批准这次操作？\[y\/N\] /u, 2);
    stdin.write('n\n');
    await waitForStderr(/APPROVAL_DENIED/u, 1);

    // Verify slash command still works after declined turn and exit cleanly.
    stdin.write('/status\n');
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (/approvalMode|审批模式/u.test(stdout.text)) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 10000) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for /status output. stdout=${stdout.text}\nstderr=${stderrText}`));
        }
      }, 30);
    });
    stdin.write('/exit\n');
    assert.equal(await replPromise, 0, stderrText);
  } finally {
    stdin.end();
    await replPromise.catch(() => {});
  }

  // 2) Real child process bin/dda.mjs non-TTY piped REPL: defaults to deny and never approves from piped `y`.
  const child = spawn(process.execPath, [
    BIN, 'repl', '--workspace', f.workspace, '--data-dir', join(f.root, 'data-nontty'),
    '--format', 'jsonl', '--timeout-ms', '45000'
  ], { env: f.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let childStdout = '';
  let childStderr = '';
  child.stdout.on('data', (chunk) => { childStdout += String(chunk); });
  child.stderr.on('data', (chunk) => { childStderr += String(chunk); });
  child.stdin.write('run shell non-tty\ny\n/exit\n');
  child.stdin.end();
  const childCode = await new Promise((resolve) => child.once('close', resolve));
  assert.equal(childCode, 0, childStdout + childStderr);
  const childLines = parseJsonl(childStdout);
  assert.ok(childLines.some((e) => e.kind === 'approval.resolved' && e.payload?.state === 'DECLINED'), childStdout);
  assert.ok(!childLines.some((e) => e.kind === 'approval.resolved' && e.payload?.state === 'APPROVED'), childStdout);

  // 3) Interactive user.clarify through single stdin stream inside REPL.
  const clarifyFixture = await createReplFixture(t, async ({ res, body }) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const toolMsg = (body.messages ?? []).find((m) => m.role === 'tool');
    if (!toolMsg) {
      const args = JSON.stringify({
        question: 'Pick output style?',
        options: ['Compact', 'Detailed']
      });
      res.end(sse([
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_clarify', type: 'function', function: { name: 'user.clarify', arguments: args } }] }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }
      ]));
      return;
    }
    res.end(sse([
      { choices: [{ index: 0, delta: { content: `STYLE=${toolMsg.content}` }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
    ]));
  });

  const cIn = new PassThrough();
  cIn.isTTY = true;
  const cErr = new PassThrough();
  cErr.isTTY = true;
  let cErrText = '';
  cErr.on('data', (chunk) => { cErrText += String(chunk); });
  const cOut = sink();
  const cPromise = main([
    'repl', '--workspace', clarifyFixture.workspace, '--data-dir', clarifyFixture.dataDir,
    '--approval-mode', 'prompt', '--timeout-ms', '45000'
  ], {
    stdout: cOut,
    stderr: cErr,
    stdin: cIn,
    env: clarifyFixture.env,
    isTTY: true,
    approvalTTY: true,
    disableSignals: true
  });
  try {
    cIn.write('summarize\n');
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (cErrText.includes('请输入选项编号或自定义回答')) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 30000) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for clarification prompt. stderr=${cErrText}`));
        }
      }, 30);
    });
    cIn.write('2\n');
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (cOut.text.includes('Detailed')) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 30000) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for clarification output. stdout=${cOut.text} stderr=${cErrText}`));
        }
      }, 30);
    });
    cIn.write('/exit\n');
    assert.equal(await cPromise, 0, cErrText);
  } finally {
    cIn.end();
    await cPromise.catch(() => {});
  }
});

test('REPL slash commands, workspace switching, unbound mode, multi-line input, and streaming work', async (t) => {
  const f = await createReplFixture(t, async ({ res, body }) => {
    const userText = (body.messages ?? [])
      .filter((m) => m.role === 'user')
      .map((m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
      .join('\n');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    // Check later turns first because prior turns appear in thread history.
    if (userText.includes('/literal')) {
      res.end(sse([
        { choices: [{ index: 0, delta: { content: 'ECHO:LITERAL_OK' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
      ]));
      return;
    }
    if (userText.includes('FENCE_BODY')) {
      res.end(sse([
        { choices: [{ index: 0, delta: { content: 'ECHO:FENCE_OK' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
      ]));
      return;
    }
    if (userText.includes('LINE_1') && userText.includes('LINE_2')) {
      res.end(sse([
        { choices: [{ index: 0, delta: { content: 'ECHO:MULTILINE_OK' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
      ]));
      return;
    }
    if (userText.includes('STREAM_ME')) {
      res.end(sse([
        { choices: [{ index: 0, delta: { content: 'HELLO_' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { content: 'STREAM' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
      ]));
      return;
    }
    res.end(sse([
      { choices: [{ index: 0, delta: { content: 'ECHO:OK' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
    ]));
  });

  const stdin = new PassThrough();
  const stdout = sink();
  const stderr = sink();
  const codePromise = main([
    'repl', '--workspace', f.workspace, '--data-dir', f.dataDir,
    '--stream', '--approval-mode', 'deny', '--timeout-ms', '45000'
  ], {
    stdout,
    stderr,
    stdin,
    env: f.env,
    isTTY: false,
    approvalTTY: false,
    disableSignals: true
  });

  stdin.write('/help\n');
  stdin.write('/model custom-m\n');
  stdin.write('/vision custom-v\n');
  stdin.write('/effort high\n');
  stdin.write('/access REQUIRE_APPROVAL\n');
  stdin.write('/status\n');
  stdin.write('/bogus\n');
  stdin.write('/provider presets\n');
  stdin.write('/health\n');
  stdin.write('STREAM_ME\n');
  stdin.write('LINE_1\\\nLINE_2\n');
  stdin.write('```js\nconst x = "FENCE_BODY";\n```\n');
  stdin.write('/say /literal prompt\n');
  stdin.write(`/workspace ${f.workspace2}\n`);
  stdin.write('/unbound\n');
  stdin.write('general question\n');
  stdin.write('/exit\n');
  stdin.end();

  const code = await codePromise;
  assert.equal(code, 0, stdout.text + stderr.text);
  assert.match(stdout.text, /REPL 交互指令/u);
  assert.match(stdout.text, /model=custom-m/u);
  assert.match(stdout.text, /visionModel=custom-v/u);
  assert.match(stdout.text, /reasoningEffort=high/u);
  assert.match(stdout.text, /accessMode=REQUIRE_APPROVAL/u);
  assert.match(stderr.text, /未知 REPL 指令 \/bogus/u);
  assert.match(stdout.text, /anthropic/u);
  assert.match(stdout.text, /健康检查通过/u);
  // Streamed output must appear exactly once (not duplicated by final result.text).
  assert.equal((stdout.text.match(/HELLO_STREAM/gu) ?? []).length, 1, stdout.text);
  assert.match(stdout.text, /ECHO:MULTILINE_OK/u);
  assert.match(stdout.text, /ECHO:FENCE_OK/u);
  assert.match(stdout.text, /ECHO:LITERAL_OK/u);
  assert.match(stderr.text, /工作区已切换至/u);
  assert.match(stderr.text, /已切换到通用对话模式/u);
  assert.match(stdout.text, /ECHO:OK/u);
  assert.equal(f.requests[0].model, 'custom-m');
});

test('REPL cancels an in-flight turn on SIGINT without exiting the session', async (t) => {
  let markHangRequestSeen;
  const hangRequestSeen = new Promise((resolve) => { markHangRequestSeen = resolve; });
  const f = await createReplFixture(t, async ({ req, res, body }) => {
    const userText = (body.messages ?? [])
      .filter((m) => m.role === 'user')
      .map((m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
      .join('\n');
    if (userText.includes('hang first turn') && !userText.includes('second turn')) {
      markHangRequestSeen?.();
      markHangRequestSeen = undefined;
      // Keep the first request hanging until aborted/cancelled.
      req.once('close', () => { try { res.end(); } catch { /* ignore */ } });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(sse([
      { choices: [{ index: 0, delta: { content: 'AFTER_CANCEL_OK' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }
    ]));
  });

  const stdin = new PassThrough();
  const stdout = sink();
  const stderr = sink();

  const replPromise = main([
    'repl', '--workspace', f.workspace, '--data-dir', f.dataDir,
    '--approval-mode', 'deny', '--timeout-ms', '45000'
  ], {
    stdout,
    stderr,
    stdin,
    env: f.env,
    isTTY: false,
    approvalTTY: false,
    disableSignals: false
  });

  try {
    stdin.write('hang first turn\n');
    await hangRequestSeen;
    process.emit('SIGINT');
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (stderr.text.includes('任务已取消')) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 20000) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for cancellation. stderr=${stderr.text}\nstdout=${stdout.text}`));
        }
      }, 50);
    });

    // Next turn must still work inside the same REPL session.
    stdin.write('second turn\n');
    await new Promise((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (stdout.text.includes('AFTER_CANCEL_OK')) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 30000) {
          clearInterval(timer);
          reject(new Error(`Timed out waiting for turn after cancel. stdout=${stdout.text}\nstderr=${stderr.text}`));
        }
      }, 50);
    });

    stdin.write('/exit\n');
    const code = await replPromise;
    assert.equal(code, 0, stderr.text);
    assert.match(stdout.text, /AFTER_CANCEL_OK/u);
  } finally {
    stdin.end();
    await replPromise.catch(() => {});
  }
});

test('bare dda defaults to REPL in interactive TTYs, handles short flags, and falls back to unbound on root/blocked cwd', async (t) => {
  assert.equal(parseCli(['-h']).options.help, true);
  assert.equal(parseCli(['-v']).options.version, true);
  assert.equal(parseCli(['-V']).options.version, true);
  assert.equal(parseCli(['-i']).options.interactive, true);
  assert.equal(parseCli(['-x']).command, '-x');

  const f = await createReplFixture(t);
  const waitForOutput = (getText, pattern, timeoutMs = 20000) => new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (pattern.test(getText())) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for ${pattern}. output=${getText()}`));
      }
    }, 30);
  });

  // 1) Bare `dda` in interactive TTY enters REPL directly, supports /status and a chat turn.
  {
    const stdin = new PassThrough();
    stdin.isTTY = true;
    const stderr = new PassThrough();
    stderr.isTTY = true;
    let stderrText = '';
    stderr.on('data', (chunk) => { stderrText += String(chunk); });
    const stdout = sink();
    const replPromise = main(['--data-dir', f.dataDir], {
      stdout,
      stderr,
      stdin,
      env: f.env,
      isTTY: true,
      approvalTTY: true,
      disableSignals: true,
      cwd: f.workspace
    });
    await waitForOutput(() => stderrText, /dda REPL/u);
    stdin.write('/status\n');
    await waitForOutput(() => stdout.text, /平台\s+linux-cli/u);
    stdin.write('bare tty chat ALPHA_TOKEN\n');
    await waitForOutput(() => `${stdout.text}\n---STDERR---\n${stderrText}`, /reply#1:HAS_ALPHA/u);
    stdin.write('/exit\n');
    assert.equal(await replPromise, 0, stderrText);
  }

  // 2) Bare `dda` with REPL flags (`--stream --unbound-project`) in TTY inherits both options.
  {
    const stdin = new PassThrough();
    stdin.isTTY = true;
    const stderr = new PassThrough();
    stderr.isTTY = true;
    let stderrText = '';
    stderr.on('data', (chunk) => { stderrText += String(chunk); });
    const stdout = sink();
    const replPromise = main(['--stream', '--unbound-project', '--data-dir', f.dataDir], {
      stdout,
      stderr,
      stdin,
      env: f.env,
      isTTY: true,
      approvalTTY: true,
      disableSignals: true,
      cwd: f.workspace
    });
    await waitForOutput(() => stderrText, /通用对话 \(--unbound-project\)/u);
    stdin.write('/status\n');
    await waitForOutput(() => stdout.text, /stream=on/u);
    stdin.write('/exit\n');
    assert.equal(await replPromise, 0, stderrText);
  }

  // 3) Bare `dda` in non-TTY prints HELP and exits 0 immediately.
  {
    const stdout = sink();
    const stderr = sink();
    const stdin = new PassThrough();
    const code = await main([], {
      stdout,
      stderr,
      stdin,
      env: f.env,
      isTTY: false,
      approvalTTY: false,
      disableSignals: true
    });
    assert.equal(code, 0, stderr.text);
    assert.match(stdout.text, /dda \[command\] \[subcommand\] \[options\]/u);
    assert.match(stdout.text, /repl/u);
  }

  // 4) -h, --help, -v, --version in interactive TTY print help/version instead of entering REPL.
  for (const [flag, pattern] of [
    ['-h', /dda \[command\] \[subcommand\] \[options\]/u],
    ['--help', /dda \[command\] \[subcommand\] \[options\]/u],
    ['-v', /dda 0\.1\.0/u],
    ['--version', /dda 0\.1\.0/u]
  ]) {
    const stdout = sink();
    const stderr = sink();
    const stdin = new PassThrough();
    stdin.isTTY = true;
    const code = await main([flag], {
      stdout,
      stderr,
      stdin,
      env: f.env,
      isTTY: true,
      approvalTTY: true,
      disableSignals: true
    });
    assert.equal(code, 0, `${flag}: ${stderr.text}`);
    assert.match(stdout.text, pattern);
  }

  // 5) `-i` enters REPL even when non-TTY.
  {
    const stdout = sink();
    const stderr = sink();
    const stdin = new PassThrough();
    stdin.write('/exit\n');
    stdin.end();
    const code = await main(['-i', '--workspace', f.workspace, '--data-dir', f.dataDir], {
      stdout,
      stderr,
      stdin,
      env: f.env,
      isTTY: false,
      approvalTTY: false,
      disableSignals: true
    });
    assert.equal(code, 0, stderr.text);
    assert.match(stderr.text, /dda REPL/u);
  }

  // 6) Implicit cwd set to /proc or / falls back to unbound mode; explicit --workspace /proc still exits 4.
  for (const implicitCwd of ['/proc', '/']) {
    const stdout = sink();
    const stderr = sink();
    const stdin = new PassThrough();
    stdin.write('/status\n/exit\n');
    stdin.end();
    const code = await main(['repl', '--data-dir', f.dataDir, '--format', 'jsonl'], {
      stdout,
      stderr,
      stdin,
      env: f.env,
      isTTY: false,
      approvalTTY: false,
      disableSignals: true,
      cwd: implicitCwd
    });
    assert.equal(code, 0, `cwd=${implicitCwd}: ${stderr.text}`);
    const statusObj = parseJsonl(stdout.text).find((item) => item.unboundProject !== undefined);
    assert.equal(statusObj?.unboundProject, true, stdout.text);
  }
  {
    const stdout = sink();
    const stderr = sink();
    const stdin = new PassThrough();
    stdin.end();
    const code = await main(['repl', '--workspace', '/proc', '--data-dir', f.dataDir, '--format', 'jsonl'], {
      stdout,
      stderr,
      stdin,
      env: f.env,
      isTTY: false,
      approvalTTY: false,
      disableSignals: true
    });
    assert.equal(code, 4, stderr.text);
    assert.equal(JSON.parse(stdout.text).error.code, 'WORKSPACE_PATH_FORBIDDEN');
  }
});
