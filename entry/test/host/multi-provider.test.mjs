import assert from 'node:assert/strict';
import test from 'node:test';
import { loadArkTS } from './sdk-host.mjs';

test('shared multi-provider presets and qualified model ref helpers work under strict ArkTS loader', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  assert.ok(shared.PROVIDER_OPTIONS.some((item) => item.id === 'anthropic' && item.defaultProtocol === 'anthropic-messages'));
  assert.ok(shared.PROTOCOL_OPTIONS.some((item) => item.id === 'anthropic-messages'));
  assert.ok(shared.MODEL_PROVIDER_PRESETS.length >= 12);
  assert.deepEqual(shared.parseQualifiedModelId('claude::claude-sonnet-4-20250514'), {
    providerId: 'claude',
    modelId: 'claude-sonnet-4-20250514'
  });
  assert.deepEqual(shared.parseQualifiedModelId('gpt-4.1'), {
    providerId: '',
    modelId: 'gpt-4.1'
  });
  assert.equal(shared.formatQualifiedModelId('sf', 'deepseek-ai/DeepSeek-V3'), 'sf::deepseek-ai/DeepSeek-V3');
  assert.equal(shared.normalizeContextModelId('sf::deepseek-ai/DeepSeek-V3'), 'deepseek-v3');
  assert.equal(shared.supportsVisionModelId('claude::claude-sonnet-4-20250514', 'anthropic', 'anthropic-messages'), true);
});

test('AnthropicStream parses text, thinking, tool_use, and cache token usage', () => {
  const { AnthropicStream } = loadArkTS('services/AnthropicStream');
  let seenText = '';
  let seenThinking = '';
  let toolDeltaCount = 0;
  const stream = new AnthropicStream(
    (t) => { seenText += t; },
    (th) => { seenThinking += th; },
    () => { toolDeltaCount += 1; }
  );
  const sse = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100,"cache_read_input_tokens":40,"cache_creation_input_tokens":10,"output_tokens":0}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"step 1"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Answer"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tu_1","name":"read_file","input":{}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a.ts\\"}"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":25}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n'
  ].join('');
  stream.push(sse);
  const msg = stream.finish();
  assert.equal(seenThinking, 'step 1');
  assert.equal(seenText, 'Answer');
  assert.ok(toolDeltaCount >= 2);
  assert.equal(msg.content, 'Answer');
  assert.equal(msg.reasoning_content, 'step 1');
  assert.equal(msg.tool_calls.length, 1);
  assert.equal(msg.tool_calls[0].id, 'tu_1');
  assert.equal(msg.tool_calls[0].function.name, 'read_file');
  assert.equal(msg.tool_calls[0].function.arguments, '{"path":"a.ts"}');
  assert.equal(msg.usage.inputTokens, 150);
  assert.equal(msg.usage.outputTokens, 25);
  assert.equal(msg.usage.cachedTokens, 40);
  assert.equal(msg.usage.cacheReported, true);
});
