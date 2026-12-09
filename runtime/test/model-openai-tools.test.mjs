import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Context } from '@deepseek-ai/cordis';
import { createOpenAICompatiblePlugin } from '../src/plugins/model-openai.mjs';
import { ToolCallNormalizationError } from '../src/model-tool-calls.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

const tool = {
  name: 'workspace.read',
  description: 'Read a text file.',
  inputSchema: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false
  }
};

const readChunks = async (provider, request) => {
  const chunks = [];
  for await (const chunk of provider.stream(request)) chunks.push(chunk);
  return chunks;
};

test('passes Responses function definitions and assembles argument deltas', async (t) => {
  const server = createServer(async (request, response) => {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const payload = JSON.parse(Buffer.concat(body).toString('utf8'));
    assert.deepEqual(payload.tools, [{
      type: 'function',
      name: 'hmc_workspace_x2e_read',
      description: tool.description,
      parameters: tool.inputSchema
    }]);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"workspace.read","arguments":""}}\n\n');
    response.write(`event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: '{"path":"READ' })}\n\n`);
    response.write(`event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 0, delta: 'ME.md"}' })}\n\n`);
    response.write(`event: response.function_call_arguments.done\ndata: ${JSON.stringify({ type: 'response.function_call_arguments.done', item_id: 'fc_1', output_index: 0, arguments: '{"path":"README.md"}' })}\n\n`);
    response.write('event: response.completed\ndata: {"type":"response.completed"}\n\n');
    response.end();
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'responses',
    endpoint: `http://127.0.0.1:${address.port}/responses`,
    apiKeyEnv: 'DDA_TEST_OPENAI_TOOL_KEY'
  }));
  t.after(() => root.fiber.dispose());
  process.env.DDA_TEST_OPENAI_TOOL_KEY = 'key';
  const chunks = await readChunks(root.modelProvider, {
    system: 'Use tools.',
    messages: [{ role: 'user', content: 'read README' }],
    tools: [tool]
  });
  delete process.env.DDA_TEST_OPENAI_TOOL_KEY;
  assert.deepEqual(chunks, [
    { type: 'tool-call', id: 'call_1', name: 'workspace.read', arguments: '{"path":"README.md"}' },
    { type: 'finish', reason: { kind: 'tool-calls' } }
  ]);
});

test('passes Chat Completions function definitions and assembles tool-call deltas', async (t) => {
  const server = createServer(async (request, response) => {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const payload = JSON.parse(Buffer.concat(body).toString('utf8'));
    assert.deepEqual(payload.tools, [{
      type: 'function',
      function: {
          name: 'hmc_workspace_x2e_read',
        description: tool.description,
        parameters: tool.inputSchema
      }
    }]);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_2', type: 'function', function: { name: 'workspace.read', arguments: '{"path":"REA' } }] }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: 'DME.md"}' } }] }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_OPENAI_CHAT_TOOL_KEY'
  }));
  t.after(() => root.fiber.dispose());
  process.env.DDA_TEST_OPENAI_CHAT_TOOL_KEY = 'key';
  const chunks = await readChunks(root.modelProvider, {
    messages: [{ role: 'user', content: 'read README' }],
    tools: [tool]
  });
  delete process.env.DDA_TEST_OPENAI_CHAT_TOOL_KEY;
  assert.deepEqual(chunks, [
    { type: 'tool-call', id: 'call_2', name: 'workspace.read', arguments: '{"path":"README.md"}' },
    { type: 'finish', reason: { kind: 'tool-calls' } }
  ]);
});

test('keeps a valid tool-call id and name when later deltas send null fields', async (t) => {
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain */ }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    // OpenCode Go sends the id/name once, then repeats the tool call with
    // `id: null` and `function.name: null` on the argument fragment.
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_null', type: 'function', function: { name: 'workspace.read', arguments: '' } }] }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: null, type: 'function', function: { name: null, arguments: '{"path":"README.md"}' } }] }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_OPENCODE_NULL_KEY'
  }));
  t.after(() => root.fiber.dispose());
  process.env.DDA_TEST_OPENCODE_NULL_KEY = 'key';
  const chunks = await readChunks(root.modelProvider, {
    messages: [{ role: 'user', content: 'read README' }],
    tools: [tool]
  });
  delete process.env.DDA_TEST_OPENCODE_NULL_KEY;
  assert.deepEqual(chunks, [
    { type: 'tool-call', id: 'call_null', name: 'workspace.read', arguments: '{"path":"README.md"}' },
    { type: 'finish', reason: { kind: 'tool-calls' } }
  ]);
});

test('serializes Responses assistant tool calls and function outputs for a follow-up turn', async (t) => {
  const server = createServer(async (request, response) => {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const payload = JSON.parse(Buffer.concat(body).toString('utf8'));
    assert.deepEqual(payload.input, [
      { role: 'user', content: [{ type: 'input_text', text: 'read README' }] },
      { type: 'function_call', call_id: 'call_3', name: 'hmc_workspace_x2e_read', arguments: '{"path":"README.md"}' },
      { type: 'function_call_output', call_id: 'call_3', output: '{"path":"README.md","content":"ok"}' }
    ]);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"done"}\n\nevent: response.completed\ndata: {"type":"response.completed"}\n\n');
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'responses',
    endpoint: `http://127.0.0.1:${address.port}/responses`,
    apiKeyEnv: 'DDA_TEST_OPENAI_HISTORY_KEY'
  }));
  t.after(() => root.fiber.dispose());
  process.env.DDA_TEST_OPENAI_HISTORY_KEY = 'key';
  const chunks = await readChunks(root.modelProvider, {
    messages: [
      { role: 'user', content: 'read README' },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'call_3', name: 'workspace.read', arguments: '{"path":"README.md"}' }] },
      { role: 'user', content: [{ type: 'tool-result', toolCallId: 'call_3', content: [{ type: 'text', text: '{"path":"README.md","content":"ok"}' }] }] }
    ]
  });
  delete process.env.DDA_TEST_OPENAI_HISTORY_KEY;
  assert.deepEqual(chunks, [
    { type: 'text-delta', text: 'done' },
    { type: 'finish', reason: { kind: 'stop' } }
  ]);
});

test('serializes Chat Completions assistant tool calls and tool messages for a follow-up turn', async (t) => {
  const server = createServer(async (request, response) => {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    const payload = JSON.parse(Buffer.concat(body).toString('utf8'));
    assert.deepEqual(payload.messages, [
      { role: 'user', content: 'read README' },
      { role: 'assistant', content: null, tool_calls: [{
        id: 'call_4', type: 'function', function: { name: 'hmc_workspace_x2e_read', arguments: '{"path":"README.md"}' }
      }] },
      { role: 'tool', tool_call_id: 'call_4', content: '{"path":"README.md","content":"ok"}' }
    ]);
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'done' }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_OPENAI_HISTORY_CHAT_KEY'
  }));
  t.after(() => root.fiber.dispose());
  process.env.DDA_TEST_OPENAI_HISTORY_CHAT_KEY = 'key';
  const chunks = await readChunks(root.modelProvider, {
    messages: [
      { role: 'user', content: 'read README' },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'call_4', name: 'workspace.read', arguments: '{"path":"README.md"}' }] },
      { role: 'user', content: [{ type: 'tool-result', toolCallId: 'call_4', content: [{ type: 'text', text: '{"path":"README.md","content":"ok"}' }] }] }
    ]
  });
  delete process.env.DDA_TEST_OPENAI_HISTORY_CHAT_KEY;
  assert.deepEqual(chunks, [
    { type: 'text-delta', text: 'done' },
    { type: 'finish', reason: { kind: 'stop' } }
  ]);
});

test('passes malformed or max-tokens truncated Chat Completions tool-call arguments downstream instead of throwing STREAM transport error', async (t) => {
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain */ }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_trunc', type: 'function', function: { name: 'hmc_workspace_x2e_read', arguments: '{"path":"README.md' } }] }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })}\n\ndata: [DONE]\n\n`);
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_OPENAI_TRUNC_KEY'
  }));
  t.after(() => root.fiber.dispose());
  process.env.DDA_TEST_OPENAI_TRUNC_KEY = 'key';
  t.after(() => { delete process.env.DDA_TEST_OPENAI_TRUNC_KEY; });
  const chunks = await readChunks(root.modelProvider, {
    messages: [{ role: 'user', content: 'read README' }],
    tools: [tool]
  });
  assert.deepEqual(chunks, [
    { type: 'tool-call', id: 'call_trunc', name: 'workspace.read', arguments: '{"path":"README.md', truncated: true },
    { type: 'finish', reason: { kind: 'max-tokens' } }
  ]);
});

test('recovers end-to-end when Chat Completions streams invalid/truncated tool-call JSON without MODEL_TRANSPORT retries', async (t) => {
  const requestBodies = [];
  const server = createServer(async (request, response) => {
    const body = [];
    for await (const chunk of request) body.push(chunk);
    requestBodies.push(JSON.parse(Buffer.concat(body).toString('utf8')));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    if (requestBodies.length === 1) {
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '开始处理。' }, finish_reason: null }] })}\n\n`);
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_bad_json', type: 'function', function: { name: 'hmc_workspace_x2e_read', arguments: '{"path":"README.md"' } }] }, finish_reason: null }] })}\n\n`);
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    if (requestBodies.length === 2) {
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_good_json', type: 'function', function: { name: 'hmc_workspace_x2e_read', arguments: '{"path":"README.md"}' } }] }, finish_reason: null }] })}\n\n`);
      response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
      return;
    }
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '已修复 JSON 并完成读取。' }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const registry = new ToolRegistry();
  let invoked = 0;
  registry.register({
    ...tool,
    readOnly: true,
    handler: ({ path }) => {
      invoked += 1;
      return { path, content: 'README ok' };
    }
  });
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_OPENAI_RECOVERY_KEY'
  }));
  await root.plugin(taskRunnerPlugin);
  process.env.DDA_TEST_OPENAI_RECOVERY_KEY = 'key';
  t.after(() => { delete process.env.DDA_TEST_OPENAI_RECOVERY_KEY; });
  const events = [];
  const result = await root.taskRunner.run({
    prompt: '读取 README.md',
    workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snapshot', entries: [], sections: [] },
    maxToolRounds: 5,
    onEvent: (event) => events.push(event)
  });
  assert.equal(invoked, 1);
  assert.equal(requestBodies.length, 3);
  assert.equal(events.some((event) => event.kind === 'model.stream_retry'), false);
  assert.equal(
    events.some((event) => event.kind === 'tool.result' && event.errorCode === 'TOOL_CALL_ARGUMENTS_INVALID_JSON' && event.invocationAttempted === false),
    true
  );
  const round2ToolMsg = requestBodies[1].messages.find((msg) => msg.role === 'tool' && msg.tool_call_id === 'call_bad_json');
  assert.ok(round2ToolMsg);
  const round2Error = JSON.parse(round2ToolMsg.content);
  assert.equal(round2Error.errorCode, 'TOOL_CALL_ARGUMENTS_INVALID_JSON');
  assert.equal(round2Error.nextAction, 'SPLIT_OR_SHRINK_ARGUMENTS');
  assert.match(result.text, /已修复 JSON 并完成读取/);
});

test('passes malformed Responses function_call arguments downstream and handles response.incomplete max_output_tokens', async (t) => {
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain */ }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","id":"fc_bad","call_id":"call_bad","name":"hmc_workspace_x2e_read","arguments":""}}\n\n');
    response.write(`event: response.function_call_arguments.delta\ndata: ${JSON.stringify({ type: 'response.function_call_arguments.delta', item_id: 'fc_bad', output_index: 0, delta: '{"path":"README' })}\n\n`);
    response.end('event: response.incomplete\ndata: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}\n\n');
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'responses',
    endpoint: `http://127.0.0.1:${address.port}/responses`,
    apiKeyEnv: 'DDA_TEST_OPENAI_RESP_TRUNC_KEY'
  }));
  t.after(() => root.fiber.dispose());
  process.env.DDA_TEST_OPENAI_RESP_TRUNC_KEY = 'key';
  t.after(() => { delete process.env.DDA_TEST_OPENAI_RESP_TRUNC_KEY; });
  const chunks = await readChunks(root.modelProvider, {
    messages: [{ role: 'user', content: 'read README' }],
    tools: [tool]
  });
  assert.deepEqual(chunks, [
    { type: 'tool-call', id: 'call_bad', name: 'workspace.read', arguments: '{"path":"README', truncated: true },
    { type: 'finish', reason: { kind: 'max-tokens' } }
  ]);
});

test('keeps sequential Chat Completions tool calls separate when gateway omits tool_calls[].index', async (t) => {
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain */ }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'workspace.read', arguments: '{"path":' } }] }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ id: null, type: 'function', function: { name: null, arguments: '"A.md"}' } }] }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ id: 'call_b', type: 'function', function: { name: 'workspace.read', arguments: '{"path":' } }] }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ id: null, type: 'function', function: { name: null, arguments: '"B.md"}' } }] }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_OPENAI_NOINDEX_KEY'
  }));
  t.after(() => root.fiber.dispose());
  process.env.DDA_TEST_OPENAI_NOINDEX_KEY = 'key';
  t.after(() => { delete process.env.DDA_TEST_OPENAI_NOINDEX_KEY; });
  const chunks = await readChunks(root.modelProvider, {
    messages: [{ role: 'user', content: 'read A and B' }],
    tools: [tool]
  });
  assert.deepEqual(chunks, [
    { type: 'tool-call', id: 'call_a', name: 'workspace.read', arguments: '{"path":"A.md"}' },
    { type: 'tool-call', id: 'call_b', name: 'workspace.read', arguments: '{"path":"B.md"}' },
    { type: 'finish', reason: { kind: 'tool-calls' } }
  ]);
});

test('does not wrap structural ToolCallNormalizationError as STREAM transport error or retry it in task-runner', async (t) => {
  let requests = 0;
  const server = createServer(async (request, response) => {
    requests += 1;
    for await (const _chunk of request) { /* drain */ }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [
      { index: 0, id: 'dup_id', type: 'function', function: { name: 'workspace.read', arguments: '{"path":"A.md"}' } },
      { index: 1, id: 'dup_id', type: 'function', function: { name: 'workspace.read', arguments: '{"path":"B.md"}' } }
    ] }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(new ToolRegistry()));
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_OPENAI_DUP_KEY'
  }));
  await root.plugin(taskRunnerPlugin);
  process.env.DDA_TEST_OPENAI_DUP_KEY = 'key';
  t.after(() => { delete process.env.DDA_TEST_OPENAI_DUP_KEY; });
  await assert.rejects(
    root.taskRunner.run({
      prompt: 'trigger duplicate id',
      workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snapshot', entries: [], sections: [] }
    }),
    (error) => {
      assert.equal(error instanceof ToolCallNormalizationError, true);
      assert.equal(error.code, 'TOOL_CALL_DUPLICATE_ID');
      assert.equal(error.transportPhase, undefined);
      return true;
    }
  );
  assert.equal(requests, 1);
});

test('forwards maxTokens and deduplicates placeholder/replayed Chat Completions tool argument deltas', async (t) => {
  const seenBodies = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    seenBodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    // Gateway sends placeholder `{}` first, then real arguments, then replays full arguments in a final delta.
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_patch_1', type: 'function', function: { name: 'hmc_presentation_x2e_patch', arguments: '{}' } }] }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":"docs/demo.pptx","ops":[]}' } }] }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":"docs/demo.pptx","ops":[]}' } }] }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_OPENAI_MAXTOK_KEY'
  }));
  process.env.DDA_TEST_OPENAI_MAXTOK_KEY = 'key';
  t.after(() => { delete process.env.DDA_TEST_OPENAI_MAXTOK_KEY; });
  const chunks = [];
  for await (const chunk of root.modelProvider.stream({
    system: 'test',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'patch' }] }],
    maxTokens: 16384
  })) {
    chunks.push(chunk);
  }
  assert.equal(seenBodies[0].max_tokens, 16384);
  const toolChunk = chunks.find((chunk) => chunk.type === 'tool-call');
  assert.ok(toolChunk);
  assert.equal(toolChunk.name, 'presentation.patch');
  assert.equal(toolChunk.arguments, '{"ops":[],"path":"docs/demo.pptx"}');
});

test('reassembles chunked Chat Completions tool-call function.name deltas without duplicating repeated names', async (t) => {
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) { /* drain */ }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_split_1', type: 'function', function: { name: 'hmc_workspace', arguments: '' } }] }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: '_x2e_list', arguments: '{}' } }] }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: 'hmc_workspace_x2e_list', arguments: '' } }] }, finish_reason: null }] })}\n\n`);
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const address = server.address();
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${address.port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_OPENAI_SPLIT_NAME_KEY'
  }));
  process.env.DDA_TEST_OPENAI_SPLIT_NAME_KEY = 'key';
  t.after(() => { delete process.env.DDA_TEST_OPENAI_SPLIT_NAME_KEY; });
  const chunks = await readChunks(root.modelProvider, {
    messages: [{ role: 'user', content: 'list workspace' }]
  });
  const toolChunk = chunks.find((chunk) => chunk.type === 'tool-call');
  assert.ok(toolChunk);
  assert.equal(toolChunk.name, 'workspace.list');
  assert.equal(toolChunk.arguments, '{}');
});
