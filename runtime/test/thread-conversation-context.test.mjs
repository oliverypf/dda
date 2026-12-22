import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';
import { encodeToolName } from '../src/plugins/model-openai.mjs';

const fixtureDecision = (request, response, body, jevRequests) => {
  if (request.url !== '/jev') return false;
  const parsed = JSON.parse(body);
  jevRequests.push(parsed);
  const answers = {};
  const defaults = {
    verification: 'PASS',
    failureType: 'NONE',
    evidence: 'SUFFICIENT',
    test: 'NONE',
    stop: 'STOP_SUCCESS',
    escalation: 'LOCAL_CONTINUE',
    actionGate: 'ALLOW'
  };
  for (const [id, question] of Object.entries(parsed.questions ?? {})) {
    const choices = Object.keys(question.criteria ?? {});
    if (parsed.state?.action?.kind === 'SELECT_EXECUTION_PROFILE' && choices.includes('workspace-readonly')) {
      answers[id] = { choice: 'workspace-readonly', confidence: 0.99 };
    } else {
      answers[id] = { choice: choices.includes(defaults[id]) ? defaults[id] : choices[0], confidence: 0.99 };
    }
  }
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ answers }));
  return true;
};

const run = (args, env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['src/index.mjs', ...args], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      LOCALAPPDATA: dirname(env.DDA_THREAD_STORE ?? env.DDA_HARNESS_EVENT_STORE),
      APPDATA: dirname(env.DDA_THREAD_STORE ?? env.DDA_HARNESS_EVENT_STORE),
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', (code) => resolve({ code, stdout, stderr }));
});

const sseToolCall = (id, name, args) => [
  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
  'data: [DONE]\n\n'
].join('');

const sseText = (content) => [
  `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
  'data: [DONE]\n\n'
].join('');

test('restores prior directory listing context across turns in the same thread and hints bare filenames on miss', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'hmcodex-thread-convo-workspace-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const nestedDir = join(workspace, 'reports', '2026', 'q4');
  await mkdir(nestedDir, { recursive: true });
  await writeFile(join(nestedDir, 'summary-note.md'), '# Q4 Summary\nRevenue grew 42%.\n', 'utf8');

  const storeDir = await mkdtemp(join(tmpdir(), 'hmcodex-thread-convo-store-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const threadStore = join(storeDir, 'threads.json');
  const trajectoryStore = join(storeDir, 'trajectory.jsonl');

  const modelRequests = [];
  const jevRequests = [];
  const toolMessagesSeen = [];
  let modelCallIndex = 0;

  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      try {
        if (fixtureDecision(request, response, body, jevRequests)) return;
        const parsed = JSON.parse(body);
        modelRequests.push(parsed);
        modelCallIndex += 1;
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });

        if (modelCallIndex === 1) {
          // Turn 1, Round 1: list the nested directory
          response.end(sseToolCall('call_list_1', encodeToolName('workspace.list'), { path: 'reports/2026/q4' }));
        } else if (modelCallIndex === 2) {
          // Turn 1, Round 2: answer with the listed filename
          response.end(sseText('目录 reports/2026/q4 下有以下文件：\n- summary-note.md'));
        } else if (modelCallIndex === 3) {
          // Turn 2, Round 1: simulate a model that first tries bare filename
          response.end(sseToolCall('call_read_bare', encodeToolName('workspace.read'), { path: 'summary-note.md' }));
        } else if (modelCallIndex === 4) {
          // Turn 2, Round 2: record tool error result, then read the resolved path
          const lastToolMsg = [...(parsed.messages ?? [])].reverse().find((msg) => msg.role === 'tool');
          toolMessagesSeen.push(String(lastToolMsg?.content ?? ''));
          response.end(sseToolCall('call_read_full', encodeToolName('workspace.read'), { path: 'reports/2026/q4/summary-note.md' }));
        } else if (modelCallIndex === 5) {
          // Turn 2, Round 3: record file content read and return final answer
          const lastToolMsg = [...(parsed.messages ?? [])].reverse().find((msg) => msg.role === 'tool');
          toolMessagesSeen.push(String(lastToolMsg?.content ?? ''));
          response.end(sseText('文件 reports/2026/q4/summary-note.md 的内容是：Q4 Summary，Revenue grew 42%。'));
        } else {
          // Turn 3 (separate thread): direct reply
          response.end(sseText('separate thread reply'));
        }
      } catch (err) {
        response.writeHead(500);
        response.end(String(err));
      }
    });
  });
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  await listenOnFetchablePort(server);
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const env = {
    DDA_THREAD_STORE: threadStore,
    DDA_TRAJECTORY_STORE: trajectoryStore,
    DEEPSEEK_API_KEY: 'test-key',
    DDA_JEV_ENABLED: '1',
    DDA_JEV_API_KEY_ENV: 'DEEPSEEK_API_KEY',
    DDA_JEV_ENDPOINT: `http://127.0.0.1:${address.port}/jev`,
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`
  };

  // Turn 1: list directory
  const turn1 = await run([
    'task', '--provider', 'deepseek', '--prompt', '帮我看看 reports/2026/q4 这个目录', '--workspace', workspace
  ], env);
  assert.equal(turn1.code, 0, `${turn1.stderr}\n${turn1.stdout}`);
  const turn1Payload = JSON.parse(turn1.stdout.trim());
  assert.equal(turn1Payload.ok, true);

  // Turn 2 (same thread): send bare filename and ask to inspect it
  const turn2 = await run([
    'task', '--provider', 'deepseek', '--prompt', 'summary-note.md 看看这个文件', '--workspace', workspace,
    '--thread-id', turn1Payload.threadId
  ], env);
  assert.equal(turn2.code, 0, `${turn2.stderr}\n${turn2.stdout}`);
  const turn2Payload = JSON.parse(turn2.stdout.trim());
  assert.equal(turn2Payload.ok, true);
  assert.match(turn2Payload.text, /Revenue grew 42%/);
  assert.equal(toolMessagesSeen.length, 2);
  assert.match(toolMessagesSeen[0], /reports\/2026\/q4\/summary-note\.md/);
  assert.match(toolMessagesSeen[1], /Revenue grew 42%/);

  // Verify Turn 2 model prompt received full verified prior conversation & listed directory
  // (either via append-only prior message prefix for KV cache reuse or fallback summary).
  const turn2FirstRequestText = JSON.stringify(modelRequests[2]);
  assert.match(turn2FirstRequestText, /Recent directories inspected in this thread \(newest first\): reports\/2026\/q4/);
  assert.match(turn2FirstRequestText, /帮我看看 reports\/2026\/q4 这个目录/);
  assert.match(turn2FirstRequestText, /(?:workspace\.list\(reports\/2026\/q4\)|workspace__list[\s\S]*reports\/2026\/q4)/);
  assert.match(turn2FirstRequestText, /summary-note\.md/);
  // Verify append-only KV prefix reuse: Turn 1's messages stay intact at the head of Turn 2's messages.
  assert.deepEqual(
    modelRequests[2].messages.slice(0, modelRequests[1].messages.length),
    modelRequests[1].messages
  );

  // Verify SELECT_EXECUTION_PROFILE in Turn 2 received prior thread context in observation.summary
  const profileRequests = jevRequests.filter((req) => req.state?.action?.kind === 'SELECT_EXECUTION_PROFILE');
  assert.ok(profileRequests.length >= 2);
  assert.match(String(profileRequests[1].state?.observation?.summary ?? ''), /reports\/2026\/q4/);

  // Turn 3 (NEW thread, no --thread-id): must NOT leak Turn 1/2 conversation content
  const separate = await run([
    'task', '--provider', 'deepseek', '--prompt', '新话题测试', '--workspace', workspace
  ], env);
  assert.equal(separate.code, 0, `${separate.stderr}\n${separate.stdout}`);
  const separateUserText = JSON.stringify((modelRequests[5]?.messages ?? []).filter((msg) => msg.role !== 'system'));
  assert.equal(separateUserText.includes('Recent thread conversation'), false);
  assert.equal(separateUserText.includes('帮我看看 reports/2026/q4 这个目录'), false);
  assert.equal(separateUserText.includes('Revenue grew 42%'), false);
});
