import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';
import { encodeToolName } from '../src/plugins/model-openai.mjs';
import {
  INTERRUPTED_CONTINUATION_MARKER,
  buildInterruptedHandoffSummary,
  fallbackHandoffFromTrajectory,
  isContinuationControlPrompt,
  renderInterruptedContinuationPrompt,
  sanitizeMessagesForContinuation
} from '../src/interrupted-continuation.mjs';
import {
  deleteRunResponse,
  readRunContinuationState,
  saveRunContinuationState
} from '../src/run-response-store.mjs';

const runCli = (args, env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['src/index.mjs', ...args], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      DDA_MODEL_STREAM_RETRIES: '0',
      DDA_MODEL_TRANSPORT_RETRIES: '0',
      LOCALAPPDATA: dirname(env.DDA_THREAD_STORE ?? env.DDA_TRAJECTORY_STORE),
      APPDATA: dirname(env.DDA_THREAD_STORE ?? env.DDA_TRAJECTORY_STORE),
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

const sseToolCall = (id, name, args, reasoning = '') => [
  ...(reasoning ? [`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: reasoning }, finish_reason: null }] })}\n\n`] : []),
  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
  'data: [DONE]\n\n'
].join('');

const sseText = (content) => [
  `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
  'data: [DONE]\n\n'
].join('');

test('isContinuationControlPrompt matches Chinese and English continuation phrases without matching substantive prompts', () => {
  for (const phrase of ['继续', '重试', '接着做', '继续完成', '继续刚才的任务', 'continue', 'retry', 'keep going', 'go on', '继续吧。']) {
    assert.equal(isContinuationControlPrompt(phrase), true, `expected control prompt: ${phrase}`);
  }
  for (const substantive of ['继续，但是先跳过测试', '帮我修复 auth.ts', 'continue and refactor utils.mjs']) {
    assert.equal(isContinuationControlPrompt(substantive), false, `expected substantive prompt: ${substantive}`);
  }
});

test('sanitizeMessagesForContinuation balances incomplete trailing tool calls, strips images/reasoning, and compacts oversized histories', () => {
  const raw = [
    createUserMessage({
      content: [
        { type: 'text', text: 'Fix bug in src/app.js' },
        { type: 'input-image', mediaType: 'image/png', dataUrl: 'data:image/png;base64,AAAA' }
      ],
      source: { kind: 'user' }
    }),
    createAssistantMessage({
      content: [
        { type: 'reasoning', text: 'Step 1: read src/app.js' },
        { type: 'text', text: 'Checking src/app.js' },
        { type: 'tool-call', id: 'tc-1', name: 'workspace.read', arguments: JSON.stringify({ path: 'src/app.js' }) }
      ],
      source: { provider: 'deepseek', model: 'deepseek-chat' }
    }),
    createToolResultMessage({
      callId: 'tc-1',
      content: [{ type: 'text', text: JSON.stringify({ ok: true, path: 'src/app.js', content: 'export const x = 1;' }) }]
    }),
    // Unmatched trailing assistant tool-call (interrupted mid-execution)
    createAssistantMessage({
      content: [
        { type: 'tool-call', id: 'tc-2', name: 'file.patch', arguments: JSON.stringify({ path: 'src/app.js' }) }
      ],
      source: { provider: 'deepseek', model: 'deepseek-chat' }
    })
  ];

  const sanitized = sanitizeMessagesForContinuation(raw, { stripReasoning: true });
  assert.equal(sanitized.messages.length, 3);
  assert.deepEqual(sanitized.interruptedToolCalls, ['file.patch(src/app.js)']);
  // Image block stripped to text placeholder
  assert.equal(sanitized.messages[0].content.some((b) => b.type === 'input-image'), false);
  // Reasoning stripped when stripReasoning=true
  assert.equal(sanitized.messages[1].content.some((b) => b.type === 'reasoning'), false);
  assert.equal(sanitized.messages[1].content.some((b) => b.type === 'tool-call'), true);

  // Oversized history (> maxMessages) gets compacted cleanly while staying protocol-balanced
  const longHistory = [
    createUserMessage({ content: [{ type: 'text', text: 'Inspect many files' }], source: { kind: 'user' } })
  ];
  for (let i = 0; i < 25; i += 1) {
    const id = `call-${i}`;
    longHistory.push(createAssistantMessage({
      content: [{ type: 'tool-call', id, name: 'workspace.read', arguments: JSON.stringify({ path: `src/f${i}.js` }) }],
      source: { provider: 'deepseek', model: 'deepseek-chat' }
    }));
    longHistory.push(createToolResultMessage({
      callId: id,
      content: [{ type: 'text', text: JSON.stringify({ ok: true, path: `src/f${i}.js`, content: 'x'.repeat(2000) }) }]
    }));
  }
  const compacted = sanitizeMessagesForContinuation(longHistory, { maxMessages: 20, maxChars: 24_000 });
  assert.equal(compacted.compacted, true);
  assert.ok(compacted.messages.length > 0 && compacted.messages.length <= 20);
});

test('buildInterruptedHandoffSummary extracts progress and carries forward prior handoff on zero-progress retry failure', () => {
  const messages = [
    createUserMessage({ content: [{ type: 'text', text: '修复 parser.mjs 并跑通测试' }], source: { kind: 'user' } }),
    createAssistantMessage({
      content: [
        { type: 'reasoning', text: '已经定位到 parser.mjs 第 12 行缺少空值判断，修改完还需要补充单测。' },
        { type: 'text', text: '准备修改 src/parser.mjs' },
        { type: 'tool-call', id: 'c1', name: 'file.patch', arguments: JSON.stringify({ path: 'src/parser.mjs' }) }
      ],
      source: { provider: 'deepseek', model: 'deepseek-chat' }
    }),
    createToolResultMessage({
      callId: 'c1',
      content: [{ type: 'text', text: JSON.stringify({ ok: true, path: 'src/parser.mjs', afterDigest: 'sha256:abc' }) }]
    })
  ];

  const firstHandoff = buildInterruptedHandoffSummary({
    originalGoal: '修复 parser.mjs 并跑通测试',
    failureCode: 'MODEL_TRANSPORT',
    failureDetail: 'HTTP 429 rate limited',
    failurePhase: 'EXECUTING',
    failedRound: 2,
    toolRounds: 1,
    toolCallCount: 1,
    messages
  });
  assert.equal(firstHandoff.writes.length, 1);
  assert.equal(firstHandoff.writes[0].path, 'src/parser.mjs');
  assert.match(firstHandoff.lastReasoning, /修改完还需要补充单测/);

  // Second run fails immediately on round 1 (0 tool rounds) — must carry forward firstHandoff!
  const secondHandoff = buildInterruptedHandoffSummary({
    originalGoal: '修复 parser.mjs 并跑通测试',
    failureCode: 'MODEL_TRANSPORT',
    failureDetail: 'HTTP 503',
    failurePhase: 'EXECUTING',
    failedRound: 1,
    toolRounds: 0,
    toolCallCount: 0,
    messages: [],
    priorHandoff: firstHandoff
  });
  assert.equal(secondHandoff.writes.length, 1);
  assert.equal(secondHandoff.writes[0].path, 'src/parser.mjs');
  assert.equal(secondHandoff.failure.priorFailureCode, 'MODEL_TRANSPORT');
  assert.match(secondHandoff.lastReasoning, /修改完还需要补充单测/);

  const rendered = renderInterruptedContinuationPrompt({
    handoff: secondHandoff,
    isControlPrompt: true,
    hasDirectTranscript: false
  });
  assert.match(rendered, new RegExp(INTERRUPTED_CONTINUATION_MARKER));
  assert.match(rendered, /src\/parser\.mjs/);
  assert.match(rendered, /修改完还需要补充单测/);
});

test('fallbackHandoffFromTrajectory reconstructs progress from trajectory events and thinking text', () => {
  const handoff = fallbackHandoffFromTrajectory({
    events: [
      { sequence: 1, kind: 'ToolCallRequested', payload: { id: 't1', round: 1, name: 'workspace.read', path: 'docs/plan.md' } },
      { sequence: 2, kind: 'TaskFileWritten', payload: { name: 'file.write', path: 'src/new.mjs', contentDigest: 'sha256:123' } },
      { sequence: 3, kind: 'TaskRunFailed', payload: { code: 'MODEL_TRANSPORT' } }
    ],
    promptText: '根据 plan.md 实现 new.mjs 并运行测试',
    thinkingText: '已完成 new.mjs 写入，下一步执行 npm test 验证。',
    checkpoint: { phase: 'EXECUTING', blockers: ['MODEL_TRANSPORT'] }
  });
  assert.ok(handoff);
  assert.equal(handoff.originalGoal, '根据 plan.md 实现 new.mjs 并运行测试');
  assert.equal(handoff.writes[0].path, 'src/new.mjs');
  assert.equal(handoff.inspections[0].path, 'docs/plan.md');
  assert.match(handoff.lastReasoning, /下一步执行 npm test/);
});

test('saveRunContinuationState redacts secrets, enforces integrity digest, and cleans up via deleteRunResponse', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-continuation-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const storagePath = join(dir, 'hmcodex.db');

  const digest = await saveRunContinuationState(storagePath, 'run-err-1', {
    originalGoal: 'Check config with Bearer secret_token_abcdefghijklmnop123456',
    model: 'deepseek-chat',
    provider: 'deepseek',
    executionProfileId: 'full-executor',
    filesystemAccess: 'WORKSPACE',
    workspaceDeferred: false,
    workspaceRoot: dir,
    snapshotDigest: 'sha256:aaa',
    activeToolNames: ['workspace.read', 'file.patch'],
    failureCode: 'MODEL_TRANSPORT',
    failureDetail: 'upstream failed',
    failurePhase: 'EXECUTING',
    failedRound: 2,
    toolRounds: 1,
    toolCallCount: 1,
    handoffSummary: {
      originalGoal: 'Use sk-live-1234567890abcdefghijklmnop',
      failure: { code: 'MODEL_TRANSPORT', phase: 'EXECUTING', round: 2, toolRounds: 1, toolCallCount: 1 }
    },
    messages: [
      createUserMessage({ content: [{ type: 'text', text: 'api_key=super_secret_value_123456' }], source: { kind: 'user' } })
    ]
  });
  assert.ok(digest);

  const loaded = await readRunContinuationState(storagePath, 'run-err-1');
  assert.ok(loaded);
  assert.equal(JSON.stringify(loaded).includes('secret_token_abcdefghijklmnop123456'), false);
  assert.equal(JSON.stringify(loaded).includes('sk-live-1234567890abcdefghijklmnop'), false);
  assert.equal(JSON.stringify(loaded).includes('super_secret_value_123456'), false);
  assert.equal(loaded.activeToolNames.includes('file.patch'), true);

  // Tamper check
  const filePath = join(`${storagePath}.continuations`, `${createHash('sha256').update('run-err-1').digest('hex')}.json`);
  const parsed = JSON.parse(await readFile(filePath, 'utf8'));
  parsed.state.failureCode = 'TAMPERED';
  await writeFile(filePath, JSON.stringify(parsed), 'utf8');
  assert.equal(await readRunContinuationState(storagePath, 'run-err-1'), undefined);

  await deleteRunResponse(storagePath, 'run-err-1');
  await assert.rejects(() => readFile(filePath, 'utf8'), /ENOENT/);
});

test('E2E: resuming after mid-task model error restores exact transcript, reasoning, and goal (including consecutive failures & model switch)', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-model-err-resume-ws-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, 'notes'), { recursive: true });
  await writeFile(join(workspace, 'notes', 'alpha.txt'), 'ALPHA_FACT=42\n', 'utf8');
  await writeFile(join(workspace, 'notes', 'beta.txt'), 'BETA_FACT=99\n', 'utf8');

  const storeDir = await mkdtemp(join(tmpdir(), 'dda-model-err-resume-store-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const threadStore = join(storeDir, 'threads.json');
  const trajectoryStore = join(storeDir, 'trajectory.jsonl');

  const modelRequests = [];
  let callIndex = 0;

  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const parsed = JSON.parse(body);
      modelRequests.push(parsed);
      callIndex += 1;

      if (callIndex === 1) {
        // Run 1, Round 1: read notes/alpha.txt and record plan in reasoning
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        response.end(sseToolCall(
          'call_alpha',
          encodeToolName('workspace.read'),
          { path: 'notes/alpha.txt' },
          '先读取 notes/alpha.txt，下一步再读取 notes/beta.txt 并汇总两个数字。'
        ));
      } else if (callIndex === 2) {
        // Run 1, Round 2: simulate mid-task model error (HTTP 500)
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'upstream model overloaded' } }));
      } else if (callIndex === 3) {
        // Run 2 (first resume): simulate consecutive model error right on Round 1 (HTTP 429)
        response.writeHead(429, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'rate limited' } }));
      } else if (callIndex === 4) {
        // Run 3 (second resume, after switching model): continue directly by reading notes/beta.txt!
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        response.end(sseToolCall('call_beta', encodeToolName('workspace.read'), { path: 'notes/beta.txt' }));
      } else {
        // Run 3, Round 2: finish with both facts
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        response.end(sseText('已从中断处继续完成汇总：ALPHA_FACT=42，BETA_FACT=99。'));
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
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`,
    DDA_PLATFORM: 'windows-desktop'
  };

  // Run 1: reads alpha.txt, then crashes with HTTP 500 on Round 2
  const run1 = await runCli([
    'task', '--provider', 'deepseek', '--model', 'deepseek-chat',
    '--prompt', '读取 notes/alpha.txt 和 notes/beta.txt 并汇总里面的两个数值',
    '--workspace', workspace
  ], env);
  assert.equal(run1.code, 1, `expected run1 failure:\n${run1.stderr}\n${run1.stdout}`);

  // Discover threadId from threads list
  const listed = await runCli(['thread', 'list'], env);
  assert.equal(listed.code, 0, `${listed.stderr}\n${listed.stdout}`);
  const threadsList = JSON.parse(listed.stdout.trim()).threads;
  assert.equal(threadsList.length, 1);
  const threadId = threadsList[0].id;

  // Run 2: resume, immediately fails on Round 1 with HTTP 429 (must carry forward Run 1's transcript!)
  const run2 = await runCli([
    'task', '--provider', 'deepseek', '--model', 'deepseek-chat',
    '--prompt', '继续', '--workspace', workspace,
    '--thread-id', threadId, '--resume'
  ], env);
  assert.equal(run2.code, 1, `expected run2 failure:\n${run2.stderr}\n${run2.stdout}`);

  // Run 3: resume with a DIFFERENT model — must STILL have Run 1's alpha.txt read & continuation context!
  const run3 = await runCli([
    'task', '--provider', 'deepseek', '--model', 'deepseek-v3-alt',
    '--prompt', '继续', '--workspace', workspace,
    '--thread-id', threadId, '--resume'
  ], env);
  assert.equal(run3.code, 0, `expected run3 success:\n${run3.stderr}\n${run3.stdout}`);
  const run3Payload = JSON.parse(run3.stdout.trim());
  assert.equal(run3Payload.ok, true);
  assert.match(run3Payload.text, /ALPHA_FACT=42/);
  assert.match(run3Payload.text, /BETA_FACT=99/);

  // Inspect Run 3's first model request (modelRequests[3])
  const run3FirstReq = modelRequests[3];
  const run3FirstText = JSON.stringify(run3FirstReq.messages);
  assert.match(run3FirstText, /ALPHA_FACT=42/, 'Run 3 must see Run 1 tool output for alpha.txt');
  assert.match(run3FirstText, new RegExp(INTERRUPTED_CONTINUATION_MARKER), 'Run 3 must receive explicit continuation marker');
  assert.match(run3FirstText, /读取 notes\/alpha\.txt 和 notes\/beta\.txt/, 'Run 3 must know the original goal');
  assert.match(run3FirstText, /下一步再读取 notes\/beta\.txt/, 'Run 3 must receive prior reasoning plan on model switch');
  assert.match(run3FirstText, /switched models/i, 'Run 3 must note the model switch');
  // Verify Run 2's consecutive failure did NOT stack duplicate continuation messages
  const markerMatches = run3FirstText.match(new RegExp(INTERRUPTED_CONTINUATION_MARKER, 'g')) ?? [];
  assert.equal(markerMatches.length, 1, 'Consecutive model errors must not stack duplicate continuation messages');
});

test('E2E: continuing in same thread WITHOUT --resume after model error still recovers goal and interrupted progress', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-noresume-cont-ws-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await writeFile(join(workspace, 'data.txt'), 'SECRET_CODE=777\n', 'utf8');

  const storeDir = await mkdtemp(join(tmpdir(), 'dda-noresume-cont-store-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const threadStore = join(storeDir, 'threads.json');
  const trajectoryStore = join(storeDir, 'trajectory.jsonl');

  const modelRequests = [];
  let callIndex = 0;

  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const parsed = JSON.parse(body);
      modelRequests.push(parsed);
      callIndex += 1;

      if (callIndex === 1) {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        response.end(sseToolCall('call_data', encodeToolName('workspace.read'), { path: 'data.txt' }));
      } else if (callIndex === 2) {
        response.writeHead(502, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'bad gateway' } }));
      } else {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        response.end(sseText('已继续完成：data.txt 中的数值是 SECRET_CODE=777。'));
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
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`,
    DDA_PLATFORM: 'windows-desktop'
  };

  const run1 = await runCli([
    'task', '--provider', 'deepseek', '--model', 'deepseek-chat',
    '--prompt', '读取 data.txt 并告诉我里面的 SECRET_CODE 是多少',
    '--workspace', workspace
  ], env);
  assert.equal(run1.code, 1);

  const listed = await runCli(['thread', 'list'], env);
  const threadId = JSON.parse(listed.stdout.trim()).threads[0].id;

  // User types "继续" in the same thread WITHOUT --resume!
  const run2 = await runCli([
    'task', '--provider', 'deepseek', '--model', 'deepseek-chat',
    '--prompt', '继续', '--workspace', workspace,
    '--thread-id', threadId
  ], env);
  assert.equal(run2.code, 0, `expected run2 success:\n${run2.stderr}\n${run2.stdout}`);
  const run2Payload = JSON.parse(run2.stdout.trim());
  assert.equal(run2Payload.ok, true);
  assert.match(run2Payload.text, /SECRET_CODE=777/);

  const run2ReqText = JSON.stringify(modelRequests[2].messages);
  assert.match(run2ReqText, /SECRET_CODE=777/, 'Non---resume continuation must still see data.txt tool result from Run 1');
  assert.match(run2ReqText, new RegExp(INTERRUPTED_CONTINUATION_MARKER));
  assert.match(run2ReqText, /读取 data\.txt 并告诉我里面的 SECRET_CODE 是多少/);
});

test('E2E: resuming after file write + model error preserves transcript, notes workspace change, and honors additional user guidance', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-write-err-resume-ws-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await writeFile(join(workspace, 'part1.txt'), 'init\n', 'utf8');

  const storeDir = await mkdtemp(join(tmpdir(), 'dda-write-err-resume-store-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const threadStore = join(storeDir, 'threads.json');
  const trajectoryStore = join(storeDir, 'trajectory.jsonl');

  const modelRequests = [];
  let callIndex = 0;

  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => {
      const parsed = JSON.parse(body);
      modelRequests.push(parsed);
      callIndex += 1;

      if (callIndex === 1) {
        // Run 1, Round 1: write part1.txt (changes workspace snapshot!)
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        response.end(sseToolCall(
          'call_write_1',
          encodeToolName('file.write'),
          { path: 'part1.txt', content: 'PART1_DONE\n' },
          '先写入 part1.txt，下一步再写入 part2.txt。'
        ));
      } else if (callIndex === 2) {
        // Run 1, Round 2: model fails before writing part2.txt
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: 'service unavailable' } }));
      } else if (callIndex === 3) {
        // Run 2, Round 1: pick up directly and write part2.txt (does NOT rewrite part1.txt!)
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        response.end(sseToolCall(
          'call_write_2',
          encodeToolName('file.write'),
          { path: 'part2.txt', content: 'PART2_DONE_WITH_NOTE\n' }
        ));
      } else {
        response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        response.end(sseText('已从 part1.txt 之后继续写入 part2.txt 并完成任务。'));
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
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`,
    DDA_PLATFORM: 'windows-desktop'
  };

  const run1 = await runCli([
    'task', '--provider', 'deepseek', '--model', 'deepseek-chat',
    '--lease-capabilities', 'file.write',
    '--prompt', '依次写入 part1.txt 和 part2.txt 两个文件',
    '--workspace', workspace
  ], env);
  assert.equal(run1.code, 1);
  assert.equal(await readFile(join(workspace, 'part1.txt'), 'utf8'), 'PART1_DONE\n');

  const listed = await runCli(['thread', 'list'], env);
  const threadId = JSON.parse(listed.stdout.trim()).threads[0].id;

  // Resume with extra user guidance while workspace snapshot has changed due to part1.txt write!
  const run2 = await runCli([
    'task', '--provider', 'deepseek', '--model', 'deepseek-chat',
    '--lease-capabilities', 'file.write',
    '--prompt', '继续，part2.txt 里加上 WITH_NOTE 标记',
    '--workspace', workspace,
    '--thread-id', threadId, '--resume'
  ], env);
  assert.equal(run2.code, 0, `expected run2 success:\n${run2.stderr}\n${run2.stdout}`);
  assert.equal(await readFile(join(workspace, 'part2.txt'), 'utf8'), 'PART2_DONE_WITH_NOTE\n');

  const run2FirstText = JSON.stringify(modelRequests[2].messages);
  assert.match(run2FirstText, /PART1_DONE/, 'Run 2 must still see Run 1 file.write transcript even after workspace snapshot changed');
  assert.match(run2FirstText, /Workspace notice:/, 'Run 2 must include workspace changed notice');
  assert.match(run2FirstText, /依次写入 part1\.txt 和 part2\.txt/, 'Run 2 must preserve original goal');
  assert.match(run2FirstText, /WITH_NOTE/, 'Run 2 must include additional user guidance');
});
