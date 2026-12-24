import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCli } from '../src/parse-args.mjs';
import { humanEventLine } from '../src/render.mjs';

test('CLI parses --vision-model flag and renders vision switch/restore events', () => {
  const parsed = parseCli(['task', '--workspace', '.', '--prompt', 'hi', '--model', 'deepseek-v4.1-flash', '--vision-model', 'gemini-2.5-pro']);
  assert.equal(parsed.options.model, 'deepseek-v4.1-flash');
  assert.equal(parsed.options.visionModel, 'gemini-2.5-pro');

  const routeLine = humanEventLine({
    kind: 'model.route_resolved',
    payload: { provider: 'openai-chat', model: 'deepseek-v4.1-flash', visionModel: 'gemini-2.5-pro' }
  });
  assert.match(routeLine, /vision=gemini-2\.5-pro/);

  const switchLine = humanEventLine({
    kind: 'model.vision_switched',
    payload: { fromModel: 'deepseek-v4.1-flash', toModel: 'gemini-2.5-pro', imageCount: 1 }
  });
  assert.match(switchLine, /切换视觉模型/);
  assert.match(switchLine, /deepseek-v4\.1-flash -> gemini-2\.5-pro/);

  const restoreLine = humanEventLine({
    kind: 'model.vision_restored',
    payload: { fromModel: 'gemini-2.5-pro', toModel: 'deepseek-v4.1-flash', ok: true }
  });
  assert.match(restoreLine, /切回主模型/);
  assert.match(restoreLine, /gemini-2\.5-pro -> deepseek-v4\.1-flash/);
});
