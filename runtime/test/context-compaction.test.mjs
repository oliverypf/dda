import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import {
  COMPACTION_MARKER,
  createContextCompactor,
  estimateMessagesChars,
  isCompactionSummaryMessage
} from '../src/context-compaction.mjs';
import { ToolRegistry, toolRegistryPlugin, registerReadonlyWorkspaceTools } from '../src/tool-registry.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { createOpenAICompatiblePlugin } from '../src/plugins/model-openai.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

const makeRound = (n, payloadSize = 2000) => {
  const callId = `call_${n}`;
  const assistant = createAssistantMessage({
    content: [
      { type: 'text', text: `Inspecting target ${n}` },
      { type: 'tool-call', id: callId, name: 'workspace.read', arguments: JSON.stringify({ path: `src/mod-${n}.js` }) }
    ],
    source: { provider: 'fixture', model: 'fixture' }
  });
  const toolResult = createToolResultMessage({
    callId,
    isError: false,
    content: [{
      type: 'text',
      text: JSON.stringify({
        path: `src/mod-${n}.js`,
        digest: `sha256:${String(n).padStart(64, '0')}`,
        content: 'x'.repeat(payloadSize)
      })
    }]
  });
  return [assistant, toolResult];
};

test('leaves messages untouched below high watermark and compacts older rounds into one cumulative summary above watermark', () => {
  const head0 = createUserMessage({ content: [{ type: 'text', text: 'Read-only workspace context' }], source: { kind: 'user' } });
  const head1 = createUserMessage({ content: [{ type: 'text', text: 'User goal: fix issue' }], source: { kind: 'user' } });
  const messages = [head0, head1, ...makeRound(1, 500), ...makeRound(2, 500)];

  const compactor = createContextCompactor({ maxChars: 12_000, keepRecentRounds: 2 });
  const untouched = compactor.compact(messages);
  assert.equal(untouched.compacted, false);
  assert.equal(messages.length, 6);

  // Push 4 more large rounds so total exceeds 12,000 chars.
  for (let i = 3; i <= 6; i += 1) {
    messages.push(...makeRound(i, 3500));
  }
  const writeCallId = 'call_write_4';
  messages.splice(6, 0,
    createAssistantMessage({
      content: [{ type: 'tool-call', id: writeCallId, name: 'file.patch', arguments: JSON.stringify({ path: 'src/fixed.ts' }) }],
      source: { provider: 'fixture', model: 'fixture' }
    }),
    createToolResultMessage({
      callId: writeCallId,
      isError: false,
      content: [{ type: 'text', text: JSON.stringify({ ok: true, path: 'src/fixed.ts', afterDigest: `sha256:${'a'.repeat(64)}` }) }]
    })
  );

  const first = compactor.compact(messages);
  assert.equal(first.compacted, true);
  assert.ok(first.savedChars > 8_000);
  // Head messages preserve object identity for prefix prompt caching.
  assert.equal(messages[0], head0);
  assert.equal(messages[1], head1);
  assert.equal(isCompactionSummaryMessage(messages[2]), true);
  const summaryText = messages[2].content[0].text;
  assert.ok(summaryText.startsWith(COMPACTION_MARKER));
  assert.ok(summaryText.includes('src/fixed.ts'));
  assert.ok(summaryText.includes(`sha256:${'a'.repeat(64)}`));
  assert.ok(summaryText.includes('src/mod-1.js'));

  // Kept tail rounds retain exact assistant -> tool-result pairing.
  const tail = messages.slice(3);
  assert.equal(tail.length, 4); // 2 kept rounds * 2 messages
  assert.equal(tail[0].role, 'assistant');
  assert.equal(tail[1].content[0].toolCallId, tail[0].content.find((b) => b.type === 'tool-call').id);

  // A second compaction merges into a single summary message (never stacks multiple summaries).
  for (let i = 7; i <= 10; i += 1) {
    messages.push(...makeRound(i, 3500));
  }
  const second = compactor.compact(messages);
  assert.equal(second.compacted, true);
  assert.equal(messages.filter(isCompactionSummaryMessage).length, 1);
  assert.ok(estimateMessagesChars(messages) < 16_000);
});

test('per-call maxChars replaces the default character ceiling', () => {
  const head = () => createUserMessage({ content: [{ type: 'text', text: 'goal' }], source: { kind: 'user' } });
  const transcript = (payload) => [head(), ...makeRound(1, payload), ...makeRound(2, payload), ...makeRound(3, payload)];
  const aboveDefaultCeiling = transcript(120_000);
  assert.equal(createContextCompactor({ keepRecentRounds: 1 }).compact(aboveDefaultCeiling).compacted, true);

  const sameSizeForLargeWindow = transcript(120_000);
  assert.equal(createContextCompactor({ keepRecentRounds: 1 }).compact(sameSizeForLargeWindow, { maxChars: 2_000_000 }).compacted, false);
  assert.equal(sameSizeForLargeWindow.length, 7);

  const overSmallCeiling = transcript(20_000);
  const compacted = createContextCompactor({ keepRecentRounds: 1 }).compact(overSmallCeiling, { maxChars: 8_000 });
  assert.equal(compacted.compacted, true);
  assert.ok(compacted.afterChars < compacted.beforeChars);
  assert.equal(overSmallCeiling.filter(isCompactionSummaryMessage).length, 1);
});

test('a failed retest summarizes a large old prefix while retaining complete recent evidence', () => {
  const user = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
  const goal = user('Fix the failed comparison');
  const source = makeRound(6, 9_000);
  const observed = (id, name, output) => [
    createAssistantMessage({ source: { provider: 'fixture', model: 'fixture' },
      content: [{ type: 'tool-call', id, name, arguments: '{"command":"node"}' }] }),
    createToolResultMessage({ callId: id, isError: false,
      content: [{ type: 'text', text: JSON.stringify(output) }] })
  ];
  const probe = observed('probe', 'shell.execute', { stdout: `${'x'.repeat(8_000)}\nactual-input=42` });
  const red = observed('red', 'test.execute', { exitCode: 1, stdout: 'AssertionError: expected 7' });
  const repair = user('HOST_REPAIR_RETEST: {"assertionSource":"assert.equal(value, 7)","editAtTest":{"diff":"@@ old patch"}}');
  const tail = [...source, ...probe, ...red, repair];
  const messages = [goal, ...makeRound(1, 32_000), ...makeRound(2, 16_000), ...tail];
  const compactor = createContextCompactor({ maxChars: 1_000_000 });
  assert.equal(compactor.compact(messages).compacted, false);
  const result = compactor.compact(messages, { failedRetest: true });
  assert.equal(result.reason, 'FAILED_RETEST_HISTORY');
  assert.equal(result.evictedRounds, 2);
  assert.ok(result.savedChars > 46_000);
  assert.equal(messages[0], goal);
  const summary = messages[1];
  assert.ok(isCompactionSummaryMessage(summary));
  assert.match(summary.content[0].text, /src\/mod-1\.js/);
  assert.match(summary.content[0].text, /src\/mod-2\.js/);
  assert.equal(messages.length, tail.length + 2);
  tail.forEach((message, i) => assert.equal(messages[i + 2], message));
  assert.equal(compactor.compact(messages, { failedRetest: true }).compacted, false);
  assert.equal(messages[1], summary);
  messages.push(...makeRound(7, 900));
  assert.equal(compactor.compact(messages, { failedRetest: true }).compacted, false);
  assert.equal(messages[1], summary);
});

test('taskRunner recovers automatically from HTTP 400 context_length_exceeded by emergency compacting and retrying', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'hmcodex-compact-overflow-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'big.js'), `const payload = "${'z'.repeat(24_000)}";\n`, 'utf8');

  let requestNum = 0;
  const observedCharLengths = [];
  const server = createServer(async (req, res) => {
    requestNum += 1;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    observedCharLengths.push(bodyText.length);

    if (requestNum === 1) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'hmc_workspace_x2e_read', arguments: JSON.stringify({ path: 'big.js' }) } }] }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    if (requestNum === 2) {
      // Simulate gateway rejecting uncompacted 24KB round on a small-window model.
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        error: {
          code: 'context_length_exceeded',
          message: "This model's maximum context length is 8192 tokens."
        }
      }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '压缩恢复后顺利完成分析。' }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  t.after(() => server.close());
  await listenOnFetchablePort(server);
  const port = server.address().port;

  process.env.TEST_COMPACT_KEY = 'compact-key';
  t.after(() => { delete process.env.TEST_COMPACT_KEY; });

  const root = new Context();
  t.after(() => root.fiber.dispose());
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerReadonlyWorkspaceTools(registry, new ReadonlyWorkspace(dir));
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(createOpenAICompatiblePlugin({
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'small-window-model',
    endpoint: `http://127.0.0.1:${port}/chat/completions`,
    apiKeyEnv: 'TEST_COMPACT_KEY'
  }));
  await root.plugin(taskRunnerPlugin);

  const events = [];
  const result = await root.taskRunner.run({
    prompt: 'inspect big.js',
    mode: 'CONTROLLED',
    workspace: { granted: true, root: dir, rootLabel: 'proj', snapshotDigest: `sha256:${'b'.repeat(64)}`, entries: [], sections: [] },
    onEvent: (ev) => events.push(ev)
  });

  assert.equal(result.text, '压缩恢复后顺利完成分析。');
  assert.equal(requestNum, 3, 'retried automatically after emergency compaction');
  assert.ok(observedCharLengths[2] < observedCharLengths[1], 'retried request payload is smaller after compaction');
  const compactEvent = events.find((ev) => ev.kind === 'harness.context_compacted');
  assert.ok(compactEvent, 'emits harness.context_compacted event');
  assert.equal(compactEvent.reason, 'CONTEXT_LENGTH_EXCEEDED');
});

test('compaction preserves steering directives, clarify answers, grep hits, outline symbols, and shrinks JSON outputs validly', () => {
  const head = createUserMessage({ content: [{ type: 'text', text: 'Initial goal' }], source: { kind: 'user' } });
  const r1Assistant = createAssistantMessage({
    content: [
      { type: 'tool-call', id: 'g1', name: 'workspace.grep', arguments: JSON.stringify({ query: 'targetSym' }) },
      { type: 'tool-call', id: 'q1', name: 'user.clarify', arguments: JSON.stringify({ question: 'Which target?' }) },
      { type: 'tool-call', id: 'o1', name: 'workspace.outline', arguments: JSON.stringify({ path: 'src/big.mjs' }) }
    ],
    source: { provider: 'fixture', model: 'fixture' }
  });
  const r1Grep = createToolResultMessage({
    callId: 'g1',
    isError: false,
    content: [{
      type: 'text',
      text: JSON.stringify({
        query: 'targetSym',
        matchCount: 2,
        matches: [
          { path: 'src/big.mjs', line: 12, text: 'export function targetSym() {}' },
          { path: 'src/use.mjs', line: 7, text: 'targetSym();' }
        ]
      })
    }]
  });
  const r1Clarify = createToolResultMessage({
    callId: 'q1',
    isError: false,
    content: [{ type: 'text', text: JSON.stringify({ ok: true, question: 'Which target?', answer: 'Use Option B' }) }]
  });
  const r1Outline = createToolResultMessage({
    callId: 'o1',
    isError: false,
    content: [{
      type: 'text',
      text: JSON.stringify({
        ok: true,
        path: 'src/big.mjs',
        totalLines: 120,
        symbolCount: 1,
        symbols: [{ name: 'targetSym', kind: 'function', line: 12 }]
      })
    }]
  });
  const steering = createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'HOST_USER_STEERING: Keep backward compatibility with v1 API.' }]
  });
  const r2LargeRead = [
    createAssistantMessage({
      content: [{ type: 'tool-call', id: 'rd1', name: 'workspace.read', arguments: JSON.stringify({ path: 'src/large.mjs' }) }],
      source: { provider: 'fixture', model: 'fixture' }
    }),
    createToolResultMessage({
      callId: 'rd1',
      isError: false,
      content: [{
        type: 'text',
        text: JSON.stringify({
          path: 'src/large.mjs',
          digest: `sha256:${'d'.repeat(64)}`,
          startLine: 1,
          endLine: 400,
          totalLines: 400,
          content: 'const row = 1;\n'.repeat(600)
        })
      }]
    })
  ];
  const messages = [
    head,
    r1Assistant, r1Grep, r1Clarify, r1Outline, steering,
    ...r2LargeRead,
    ...makeRound(3, 1600),
    ...makeRound(4, 1600),
    ...makeRound(5, 1600)
  ];
  const compactor = createContextCompactor({ maxChars: 1_000_000, keepRecentRounds: 4 });
  const masked = compactor.compact(messages, { maskStale: true, staleResultMaxChars: 1500, staleKeepRecentRounds: 2 });
  assert.equal(masked.compacted, true);
  assert.equal(masked.reason, 'STALE_OBSERVATION_MASKING');
  const maskedReadText = messages.find((m) => Array.isArray(m.content) && m.content.some((b) => b?.type === 'tool-result' && b.toolCallId === 'rd1')).content[0].content[0].text;
  const maskedReadJson = JSON.parse(maskedReadText);
  assert.equal(maskedReadJson.path, 'src/large.mjs');
  assert.equal(maskedReadJson.digest, `sha256:${'d'.repeat(64)}`);
  assert.equal(maskedReadJson.compacted, true);

  const evicted = compactor.compact(messages, { maxChars: 4_000, keepRecentRounds: 1 });
  assert.equal(evicted.compacted, true);
  const summary = messages.find(isCompactionSummaryMessage).content[0].text;
  assert.match(summary, /Keep backward compatibility with v1 API/);
  assert.match(summary, /clarify: "Which target\?" -> "Use Option B"/);
  assert.match(summary, /grep "targetSym" \(2 hits\): src\/big\.mjs:12, src\/use\.mjs:7/);
  assert.match(summary, /outline src\/big\.mjs \(120L\): targetSym@L12/);
});

test('multi-turn prefix compaction protects active turn transition first and preserves prior proposal + active prompt when compacted', () => {
  const head0 = createUserMessage({ content: [{ type: 'text', text: 'Read-only workspace context' }], source: { kind: 'user' } });
  const head1 = createUserMessage({
    content: [{
      type: 'text',
      text: [
        'Runtime environment: localDate=2026-12-26 platform=win32',
        'Recent thread conversation (prior turns):\n[Turn 1 | state=SUCCEEDED]\nUser: 写个web版moba',
        'HOST_INTENT_BRIEF (signals):\n- Action mode: deliverable_or_general',
        '系统的环境变量里有'
      ].join('\n\n')
    }],
    source: { kind: 'user' }
  });

  const turn3Reply = createAssistantMessage({
    content: [{ type: 'text', text: '已确认 OPENCODE_GO_API_KEY 在用户注册表里。' }],
    source: { provider: 'fixture', model: 'fixture' }
  });
  const turn9User = createUserMessage({
    source: { kind: 'user' },
    content: [{
      type: 'text',
      text: [
        'Additional task guidance:\nProblem analysis: start in parallel with workspace.repo_overview, workspace.git_log, workspace.grep, and workspace.outline; ' + 'trace entry -> config -> loop -> verifier '.repeat(12),
        'HOST_INTENT_BRIEF (signals):\n- Action mode: question_or_explain',
        'llm太不稳定了是什么原因，一会有一会无'
      ].join('\n\n')
    }]
  });
  const turn9HostNudge = createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: 'HOST_DIAGNOSTIC_CONVERGENCE_HINT: You have spent 12 rounds investigating without concluding.' }]
  });
  const turn9DiagnosisText = [
    '## 结论\n\n「一会有一会无」是熔断 + 6 个 Bot 齐发 + 6 秒超时三者叠加造成的。',
    '细节分析：' + '排查过程与代码证据说明。'.repeat(160),
    '## 建议的修法\n1. 加并发闸门\n2. 超时拉到 15-20 秒\n3. 熔断细化\n想让我按 1+2+3 直接改并回归测试吗？'
  ].join('\n\n');
  const turn9Proposal = createAssistantMessage({
    content: [{ type: 'text', text: turn9DiagnosisText }],
    source: { provider: 'fixture', model: 'fixture' }
  });
  const turn10Start = createUserMessage({
    source: { kind: 'user', turnStart: true },
    content: [{
      type: 'text',
      text: [
        'HOST_INTENT_BRIEF (signals):\n- Action mode: followup_confirmation\n- Follow-up target binding: carryOverTargets=[server/ai/llm.mjs]',
        'Current user request:\n改'
      ].join('\n\n')
    }]
  });

  // 1. When older turns satisfy the budget, the Turn 9 -> Turn 10 transition round stays verbatim.
  const messages = [
    head0, head1,
    ...makeRound(1, 5000),
    ...makeRound(2, 5000),
    turn3Reply,
    turn9User,
    ...makeRound(3, 4000),
    createAssistantMessage({ content: [{ type: 'text', text: '中期分析' }], source: { provider: 'fixture', model: 'fixture' } }),
    turn9HostNudge,
    turn9Proposal,
    turn10Start,
    ...makeRound(10, 1200),
    ...makeRound(11, 1200),
    ...makeRound(12, 1200),
    ...makeRound(13, 1200)
  ];

  const compactor = createContextCompactor({ maxChars: 20_000, keepRecentRounds: 4 });
  const first = compactor.compact(messages);
  assert.equal(first.compacted, true);
  assert.equal(messages[0], head0);
  assert.equal(messages[1], head1);
  assert.equal(messages.includes(turn9Proposal), true, 'Turn 9 proposal stays verbatim when older turns fit budget');
  assert.equal(messages.includes(turn10Start), true, 'Turn 10 user prompt stays verbatim when older turns fit budget');

  // 2. Once Turn 10 grows large enough that Turn 9 -> Turn 10 IS evicted, the summary preserves both Turn 9's tail proposal and Turn 10's "改".
  messages.push(...makeRound(14, 5000), ...makeRound(15, 5000));
  const second = compactor.compact(messages, { maxChars: 14_000, keepRecentRounds: 1 });
  assert.equal(second.compacted, true);
  assert.equal(messages[0], head0);
  assert.equal(messages[1], head1);
  assert.equal(messages.filter(isCompactionSummaryMessage).length, 1);

  const summary = messages[2].content[0].text;
  assert.match(summary, /Multi-turn thread state:/);
  assert.match(summary, /Immediately preceding turn/);
  assert.match(summary, /llm太不稳定了是什么原因，一会有一会无/);
  assert.match(summary, /1\+2\+3/);
  assert.match(summary, /Current active turn user request/);
  assert.match(summary, /- User request: 改/);
  assert.doesNotMatch(summary, /HOST_DIAGNOSTIC_CONVERGENCE_HINT/);
  assert.doesNotMatch(summary, /Additional task guidance:/);
});
