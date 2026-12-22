import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { executorSystemInstruction } from '../src/access-mode-instructions.mjs';
import { EXECUTION_PROFILE_LOOKUP } from '../src/decision/bounded-judgments.mjs';

test('compact and full executor prompts include clickable source links, assumption tables, and follow-up guidance', () => {
  const full = executorSystemInstruction('WORKSPACE', { profile: 'query' });
  const compact = executorSystemInstruction('WORKSPACE', { profile: 'query', modelId: 'deepseek-v4.1-flash' });
  for (const prompt of [full, compact]) {
    assert.match(prompt, /clickable Markdown links/u);
    assert.match(prompt, /assumption table/u);
    assert.match(prompt, /follow-up/u);
  }
});

test('web-lookup convergence nudges early, hard-concludes at budget, and emits bounded webSources metadata', async () => {
  const prevNudge = process.env.DDA_WEB_LOOKUP_NUDGE_ROUND;
  const prevMax = process.env.DDA_WEB_LOOKUP_MAX_ROUNDS;
  process.env.DDA_WEB_LOOKUP_NUDGE_ROUND = '2';
  process.env.DDA_WEB_LOOKUP_MAX_ROUNDS = '4';

  const registry = new ToolRegistry();
  registry.register({
    name: 'web.search',
    description: 'Search fixture.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string' } },
      required: ['query'],
      additionalProperties: false
    },
    handler: ({ query }) => ({
      ok: true,
      status: 200,
      engine: 'exa',
      results: [
        { title: 'WorkBuddy Pricing', url: `https://workbuddy.ai/pricing?q=${encodeURIComponent(query)}`, snippet: 'Pro $10/mo' }
      ]
    })
  });
  registry.register({
    name: 'web.fetch',
    description: 'Fetch fixture.',
    readOnly: true,
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
      additionalProperties: false
    },
    handler: ({ url }) => ({
      ok: true,
      status: 200,
      url,
      title: 'WorkBuddy International Pricing',
      text: 'Pro $10/mo 2,000 credits. Exact token rate is not published.'
    })
  });

  let round = 0;
  const seenHints = [];
  const events = [];
  const root = new Context();
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => {
    ctx.provide('modelProvider', {
      provider: 'fixture',
      protocol: 'fixture',
      model: 'deepseek-v4.1-flash',
      async *stream({ messages, tools, toolChoice }) {
        round += 1;
        for (const msg of messages ?? []) {
          for (const part of msg.content ?? []) {
            if (part?.type === 'text' && /HOST_WEB_LOOKUP_CONVERGENCE_HINT|HOST_TASK_CONCLUSION/u.test(part.text)) {
              seenHints.push(part.text);
            }
          }
        }
        if (toolChoice === 'none' || !tools || tools.length === 0) {
          yield { type: 'text-delta', text: '结论：官方未公开精确换算比例，详见 [WorkBuddy International Pricing](https://workbuddy.ai/pricing)。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        if (round === 1) {
          yield { type: 'tool-call', id: `ws-${round}`, name: 'web.search', arguments: JSON.stringify({ query: `workbuddy pricing ${round}` }) };
        } else {
          yield { type: 'tool-call', id: `wf-${round}`, name: 'web.fetch', arguments: JSON.stringify({ url: `https://workbuddy.ai/pricing?r=${round}` }) };
        }
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }
    });
  }, 'web-lookup-convergence-provider'));
  await root.plugin(taskRunnerPlugin);

  try {
    const result = await root.taskRunner.run({
      prompt: 'workbuddy包月每月能调gpt-6.3-astra多少额度',
      executionProfileId: EXECUTION_PROFILE_LOOKUP,
      workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
      onEvent: (event) => events.push(event)
    });
    assert.match(result.text, /WorkBuddy International Pricing/u);
    assert.ok(events.some((e) => e.kind === 'harness.web_lookup_convergence_nudge' && e.webLookupRounds === 2));
    assert.ok(events.some((e) => e.kind === 'harness.web_lookup_convergence_conclude' && e.webLookupRounds === 4));
    assert.ok(seenHints.some((text) => text.includes('HOST_WEB_LOOKUP_CONVERGENCE_HINT')));
    assert.ok(seenHints.some((text) => text.includes('HOST_TASK_CONCLUSION')));
    assert.ok(round <= 5, `expected loop to conclude at 4+1 rounds, got ${round}`);

    const searchResultEvent = events.find((e) => e.kind === 'tool.result' && e.name === 'web.search' && e.ok === true);
    assert.equal(searchResultEvent?.resultCount, 1);
    assert.equal(searchResultEvent?.webSources?.[0]?.title, 'WorkBuddy Pricing');

    const fetchResultEvent = events.find((e) => e.kind === 'tool.result' && e.name === 'web.fetch' && e.ok === true);
    assert.equal(fetchResultEvent?.pageTitle, 'WorkBuddy International Pricing');
    assert.equal(fetchResultEvent?.webSources?.[0]?.title, 'WorkBuddy International Pricing');
  } finally {
    if (prevNudge === undefined) delete process.env.DDA_WEB_LOOKUP_NUDGE_ROUND;
    else process.env.DDA_WEB_LOOKUP_NUDGE_ROUND = prevNudge;
    if (prevMax === undefined) delete process.env.DDA_WEB_LOOKUP_MAX_ROUNDS;
    else process.env.DDA_WEB_LOOKUP_MAX_ROUNDS = prevMax;
    await root.fiber.dispose();
  }
});
