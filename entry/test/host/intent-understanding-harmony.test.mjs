import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadArkTS } from './sdk-host.mjs';

const { LocalWorkspace } = loadArkTS('services/LocalWorkspace');
const { LocalModelTransport } = loadArkTS('services/LocalModelTransport');
const { MessageRole } = loadArkTS('models/CodexTypes');
const {
  analyzeWorkbenchUserIntent,
  isWorkbenchFollowupConfirmation,
  renderWorkbenchIntentBrief
} = loadArkTS('@dda/workbench-shared');

async function freshWorkspace(t) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'hm-intent-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const workspace = new LocalWorkspace({ filesDir: dir }, 'default');
  await workspace.initialize();
  return { dir, workspace };
}

function sse(chunks) {
  return [...chunks.map((c) => `data: ${JSON.stringify(c)}`), 'data: [DONE]'].join('\n\n') + '\n\n';
}

test('workbench-shared intent analyzer compiles under sdk-host and classifies comparative/follow-up turns', () => {
  const comp = analyzeWorkbenchUserIntent('dda对用户意图的理解不如antigravity，提高它', [], []);
  assert.equal(comp.actionMode, 'implement_or_improve');
  assert.deepEqual(comp.comparativeBenchmark, { subject: 'dda', benchmark: 'antigravity' });
  assert.ok(comp.featureKeywords.includes('antigravity'));
  assert.match(renderWorkbenchIntentBrief(comp), /HOST_INTENT_BRIEF/);

  const feas = analyzeWorkbenchUserIntent('能不能支持导出 PDF？', [], []);
  assert.equal(feas.actionMode, 'feasibility_check');
  assert.equal(feas.clarificationGuidance, 'answer_feasibility_before_large_mutation');

  const history = [
    { role: 'user', text: '分析一下方案，不要动 runtime 目录' },
    { role: 'assistant', text: '建议：\n1. 生成一份华为风格 PPT\n2. 补齐单测' }
  ];
  assert.equal(isWorkbenchFollowupConfirmation('好，按第1个方案生成', true), true);
  const followup = analyzeWorkbenchUserIntent('好，按第1个方案生成', history, ['/entry/demo.ets']);
  assert.equal(followup.actionMode, 'followup_confirmation');
  assert.equal(followup.isAnaphoricFollowup, true);
  assert.ok(followup.constraints.some((c) => c.includes('不要动 runtime 目录')));
  assert.deepEqual(followup.carryOverTargets, ['/entry/demo.ets']);

  const proposalHistory = [
    { role: 'user', text: 'llm太不稳定了是什么原因' },
    { role: 'assistant', text: '## 建议的修法\n1. 加并发闸门\n2. 超时拉到 15 秒\n3. 熔断细化\n想让我按 1+2+3 直接改并回归测试吗？' }
  ];
  assert.equal(isWorkbenchFollowupConfirmation('改', true), true);
  assert.equal(isWorkbenchFollowupConfirmation('改', false), false);
  assert.equal(isWorkbenchFollowupConfirmation('好', true, proposalHistory[1].text), true);
  assert.equal(isWorkbenchFollowupConfirmation('按 1+2+3 改', true, proposalHistory[1].text), true);
  const combo = analyzeWorkbenchUserIntent('按 1+2+3 改', proposalHistory, ['/server/ai/llm.mjs']);
  assert.equal(combo.actionMode, 'followup_confirmation');
  assert.deepEqual(combo.selectedOptions, ['option 1', 'option 2', 'option 3']);
  assert.match(combo.priorProposalExcerpt, /1\. 加并发闸门/);
});

test('LocalModelTransport injects HOST_INTENT_BRIEF and unlocks deferred presentation tools on follow-up confirmation', async (t) => {
  const { workspace } = await freshWorkspace(t);
  await workspace.createFile('/src/antigravity-parity.ts', 'export const ok = true;\n');

  const receivedBodies = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      receivedBodies.push(JSON.parse(raw));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(sse([
        { choices: [{ delta: { content: '已完成。' }, finish_reason: null }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] }
      ]));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const port = server.address().port;

  const transport = new LocalModelTransport(workspace);
  transport.configure({
    baseUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
    model: 'test-model',
    apiKey: 'test-key'
  });
  await transport.connect(() => {});

  const threadId = await transport.startThread();
  transport.prepareTurn(
    [
      { id: 'u1', role: MessageRole.User, text: '梳理安全架构，不要修改 build-profile.json5' },
      { id: 'a1', role: MessageRole.Assistant, text: '建议：\n1. 生成一份华为风格 PPT\n2. 只输出文字摘要' }
    ],
    ''
  );
  await transport.sendTurn(threadId, '好，按第1个方案生成');

  assert.equal(receivedBodies.length, 1);
  const body = receivedBodies[0];
  const systemText = body.messages.find((m) => m.role === 'system')?.content ?? '';
  assert.match(systemText, /HOST_INTENT_BRIEF/);
  const followup = body.messages.at(-1);
  assert.equal(followup.role, 'user');
  assert.match(followup.content, /HOST_INTENT_BRIEF/);
  assert.match(followup.content, /followup_confirmation/);
  assert.match(followup.content, /不要修改 build-profile\.json5/);
  assert.match(followup.content, /User request:\n好，按第1个方案生成$/);
  assert.doesNotMatch(systemText, /不要修改 build-profile\.json5/);
  assert.match(systemText, /Pragmatic intent understanding & ask_user calibration/);

  const toolNames = (body.tools ?? []).map((t) => t.function?.name);
  assert.ok(toolNames.includes('presentation_build'), `expected presentation_build in ${JSON.stringify(toolNames)}`);
  assert.ok(!toolNames.includes('drama_build'), `expected drama_build to stay deferred`);

  // Second turn: comparative keyword stem pre-resolution
  transport.prepareTurn([], '');
  await transport.sendTurn(threadId, 'dda对用户意图的理解不如antigravity，提高它');
  assert.equal(receivedBodies.length, 2);
  const sys2 = receivedBodies[1].messages.find((m) => m.role === 'system')?.content ?? '';
  assert.match(sys2, /HOST_INTENT_BRIEF/);
  assert.doesNotMatch(sys2, /antigravity-parity\.ts/);
  const comparison = receivedBodies[1].messages.at(-1);
  assert.equal(comparison.role, 'user');
  assert.match(comparison.content, /HOST_INTENT_BRIEF/);
  assert.match(comparison.content, /antigravity-parity\.ts/);

  // High-level presentation brief triggers unpack_high_level_deliverable
  const vagueDeck = analyzeWorkbenchUserIntent('帮我写一份明年的安全架构规划胶片给领导汇报', [], []);
  assert.equal(vagueDeck.clarificationGuidance, 'unpack_high_level_deliverable');
  assert.ok((vagueDeck.highLevelDeliverableGaps ?? []).length >= 3);
  assert.match(renderWorkbenchIntentBrief(vagueDeck), /presentation_plan_storyline/);
  assert.match(renderWorkbenchIntentBrief(vagueDeck), /ask_user/);
});
