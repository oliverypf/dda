import test from 'node:test';
import assert from 'node:assert/strict';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { WORKSPACE_SYSTEM_INSTRUCTION } from '../src/access-mode-instructions.mjs';
import {
  CLARIFICATION_QUESTION_MAX,
  USER_CLARIFICATION_NOTICE,
  createClarificationSession,
  findUnsafeClarificationOption,
  normalizeClarifyToolInput,
  registerUserClarificationTool
} from '../src/kernel/clarification-session.mjs';
import { manifests } from '../src/host/session-environment.mjs';

test('workspace system instruction guides clarification without guessing', () => {
  assert.match(WORKSPACE_SYSTEM_INSTRUCTION, /user\.clarify/);
  assert.match(WORKSPACE_SYSTEM_INSTRUCTION, /Do not guess/);
  assert.match(WORKSPACE_SYSTEM_INSTRUCTION, /HOST_GIT_COMMIT_SCOPE/);
  assert.match(WORKSPACE_SYSTEM_INSTRUCTION, /internal context labels \(such as HOST_GIT_COMMIT_SCOPE\)/);
  assert.match(WORKSPACE_SYSTEM_INSTRUCTION, /never offer a quick button that commits secrets/i);
});

test('clarification waits for the matching answer and ignores other lines', async () => {
  const events = [];
  const answers = [];
  const session = createClarificationSession({
    emitEvent: (kind, payload) => events.push({ kind, payload }),
    hasLiveUser: () => true,
    onAnswer: (item) => answers.push(item),
    ttlMs: 5000
  });
  const pending = session.request({
    question: ' hy 4 指哪一个？ ',
    options: ['混元 4.0 API', '云实例规格'],
    stepId: 'ask-user'
  });
  assert.equal(session.pendingCount(), 1);
  assert.equal(events[0].kind, 'clarification.requested');
  assert.equal(events[0].payload.question, 'hy 4 指哪一个？');
  assert.deepEqual(events[0].payload.options, [
    { optionId: 'option-1', label: '混元 4.0 API' },
    { optionId: 'option-2', label: '云实例规格' }
  ]);
  session.handleLine('{');
  session.handleLine(JSON.stringify({ type: 'approval_response', requestId: events[0].payload.requestId, answer: 'no' }));
  session.handleLine(JSON.stringify({ type: 'clarification_response', requestId: 'other', answer: 'no' }));
  session.handleLine(JSON.stringify({
    type: 'clarification_response',
    requestId: events[0].payload.requestId,
    selectedOptionId: 'option-9',
    answer: '伪造'
  }));
  assert.equal(session.pendingCount(), 1);
  session.handleLine(JSON.stringify({
    type: 'clarification_response',
    requestId: events[0].payload.requestId,
    selectedOptionId: 'option-1',
    answer: '伪造的长答案'
  }));
  const outcome = await pending;
  assert.equal(outcome.ok, true);
  assert.equal(outcome.answer, '混元 4.0 API');
  assert.equal(outcome.selectedOptionId, 'option-1');
  assert.deepEqual(answers, [{ question: 'hy 4 指哪一个？', answer: '混元 4.0 API', stepId: 'ask-user' }]);
  assert.equal(events.at(-1).kind, 'clarification.resolved');
  assert.equal(events.at(-1).payload.state, 'ANSWERED');
  assert.equal(session.pendingCount(), 0);
});

test('a second question waits until the first one is finished', async () => {
  const session = createClarificationSession({
    emitEvent: () => {},
    hasLiveUser: () => true,
    ttlMs: 5000
  });
  const first = session.request({ question: '哪一个？' });
  const second = await session.request({ question: '另一个？' });
  assert.equal(second.code, 'CLARIFICATION_BUSY');
  session.handleLine(JSON.stringify({ type: 'clarification_response', requestId: 'missing', answer: 'x' }));
  session.failAll();
  const outcome = await first;
  assert.equal(outcome.code, 'CLARIFICATION_CANCELLED');
});

test('no live user, expiry, and cancel do not invent an answer', async () => {
  const absent = createClarificationSession({ emitEvent: () => {}, hasLiveUser: () => false });
  assert.equal((await absent.request({ question: '哪一个？' })).code, 'CLARIFICATION_NO_LIVE_USER');

  const expiring = createClarificationSession({ emitEvent: () => {}, hasLiveUser: () => true, ttlMs: 20 });
  const expired = await expiring.request({ question: '哪一个？' });
  assert.equal(expired.code, 'CLARIFICATION_EXPIRED');

  const controller = new AbortController();
  const cancelling = createClarificationSession({ emitEvent: () => {}, hasLiveUser: () => true, ttlMs: 5000 });
  const pending = cancelling.request({ question: '哪一个？', signal: controller.signal });
  controller.abort();
  assert.equal((await pending).code, 'CLARIFICATION_CANCELLED');
});

test('the clarify tool returns the user answer as untrusted data and then stops asking', async () => {
  const captured = [];
  const session = createClarificationSession({
    emitEvent: (_kind, payload) => captured.push(payload),
    hasLiveUser: () => true,
    ttlMs: 5000,
    maxAsks: 1
  });
  const registry = createToolRegistry();
  registerUserClarificationTool(registry, session);
  const listed = registry.list().find((tool) => tool.name === 'user.clarify');
  assert.equal(listed.readOnly, true);
  const pending = registry.invoke('user.clarify', { question: '指哪一个？', options: ['API', '实例'] });
  assert.equal(captured.length, 1);
  session.handleLine(JSON.stringify({
    type: 'clarification_response',
    requestId: captured[0].requestId,
    selectedOptionId: 'option-1',
    answer: '伪造'
  }));
  const toolResult = await pending;
  assert.equal(toolResult.ok, true);
  assert.equal(toolResult.answer, 'API');
  assert.equal(toolResult.notice, USER_CLARIFICATION_NOTICE);
  const again = await registry.invoke('user.clarify', { question: '还要问吗？' });
  assert.equal(again.ok, false);
  assert.equal(again.errorCode, 'CLARIFICATION_LIMIT');
});

test('unsafe secret-committing quick-select options are rejected without consuming ask budget', async () => {
  assert.equal(
    findUnsafeClarificationOption(
      ['提交工作区全部源码变更，排除 Cookies.devin.copy/.env/调试 json 并补 .gitignore', '只提交当前索引内容', '先都别提交'],
      '提交范围请定一个：要提交哪一份？'
    ),
    undefined
  );
  assert.equal(
    findUnsafeClarificationOption(
      ['提交工作区全部内容，含产物与 Cookies 拷贝', '先都别提交'],
      '提交范围请定一个：要提交哪一份？'
    ),
    '提交工作区全部内容，含产物与 Cookies 拷贝'
  );
  assert.equal(
    findUnsafeClarificationOption(
      ['Commit everything including .env and private keys'],
      'Which files should I commit?'
    ),
    'Commit everything including .env and private keys'
  );
  assert.equal(
    findUnsafeClarificationOption(
      ['排除构建缓存，但包含 Cookies'],
      '要提交哪一份？'
    ),
    '排除构建缓存，但包含 Cookies'
  );
  assert.equal(
    findUnsafeClarificationOption(
      ['已跟踪源码 + debug-verifier.json 与 .workbuddy-ai/', '先暂不提交，我再确认'],
      '提交范围如何界定？'
    ),
    '已跟踪源码 + debug-verifier.json 与 .workbuddy-ai/'
  );
  assert.equal(
    findUnsafeClarificationOption(
      ['已跟踪源码 + docs/artifacts 下 repair-* 产物目录', '先暂不提交，我再确认'],
      '提交范围如何界定？'
    ),
    '已跟踪源码 + docs/artifacts 下 repair-* 产物目录'
  );
  assert.equal(
    findUnsafeClarificationOption(
      ['已跟踪源码 + desktop/src-tauri/target-b199/'],
      '提交范围如何界定？'
    ),
    '已跟踪源码 + desktop/src-tauri/target-b199/'
  );
  assert.equal(
    findUnsafeClarificationOption(
      ['只提交 10 个已跟踪源码文件，排除 debug-verifier.json、.workbuddy-ai/ 与产物目录', '提交 target 分支的 build 脚本改动'],
      '提交范围如何界定？'
    ),
    undefined
  );
  assert.equal(
    findUnsafeClarificationOption(
      ['从 .env 读取配置', '通过命令行参数传入'],
      '配置来源选哪个？'
    ),
    undefined
  );

  const captured = [];
  const session = createClarificationSession({
    emitEvent: (kind, payload) => captured.push({ kind, payload }),
    hasLiveUser: () => true,
    ttlMs: 5000,
    maxAsks: 1
  });
  const registry = createToolRegistry();
  registerUserClarificationTool(registry, session);

  const rejected = await registry.invoke('user.clarify', {
    question: '提交范围请定一个：要提交哪一份？',
    options: [
      '提交工作区全部源码变更，排除 Cookies 与缓存',
      '提交工作区全部内容，含产物与 Cookies 拷贝'
    ]
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.errorCode, 'CLARIFICATION_OPTIONS_UNSAFE');
  assert.equal(captured.length, 0);

  const pending = registry.invoke('user.clarify', {
    question: '提交范围请定一个：要提交哪一份？',
    options: [
      '提交工作区全部源码变更，排除 Cookies 与缓存',
      '只提交当前索引内容',
      '先都别提交'
    ]
  });
  assert.equal(captured.length, 1);
  session.handleLine(JSON.stringify({
    type: 'clarification_response',
    requestId: captured[0].payload.requestId,
    selectedOptionId: 'option-1'
  }));
  const resolved = await pending;
  assert.equal(resolved.ok, true);
  assert.equal(resolved.selectedOptionId, 'option-1');
});

test('normalizes common LLM user.clarify argument shapes and keeps user.clarify in executor workflow tools', async () => {
  const normalized = normalizeClarifyToolInput({
    prompt: '  找到多个同名文件，你想查看哪一个？  ',
    choices: [
      { label: 'docs/report.md' },
      { text: 'archive/report.md' },
      'docs/report.md',
      { title: '   ' },
      'backup/report.md',
      'extra-4/report.md',
      'extra-5-dropped/report.md'
    ],
    extraField: 'should-be-stripped'
  });
  assert.deepEqual(normalized, {
    question: '找到多个同名文件，你想查看哪一个？',
    options: ['docs/report.md', 'archive/report.md', 'backup/report.md', 'extra-4/report.md']
  });

  const captured = [];
  const session = createClarificationSession({
    emitEvent: (kind, payload) => captured.push({ kind, payload }),
    hasLiveUser: () => true,
    ttlMs: 5000
  });
  const registry = createToolRegistry();
  registerUserClarificationTool(registry, session);
  const pending = registry.invoke('user.clarify', normalized);
  assert.equal(captured.length, 1);
  assert.equal(captured[0].kind, 'clarification.requested');
  assert.equal(captured[0].payload.options.length, 4);
  session.handleLine(JSON.stringify({
    type: 'clarification_response',
    requestId: captured[0].payload.requestId,
    selectedOptionId: 'option-2'
  }));
  const outcome = await pending;
  assert.equal(outcome.ok, true);
  assert.equal(outcome.answer, 'archive/report.md');

  const executorManifest = manifests().find((item) => item.contributions?.some((c) => c.type === 'executor'));
  const executorTools = executorManifest?.contributions?.find((c) => c.type === 'executor')?.workflow?.tools ?? [];
  assert.ok(executorTools.includes('user.clarify'));
});

test('supports 2400-char blueprint/unpacking questions and up to 6 asks by default', async () => {
  assert.equal(CLARIFICATION_QUESTION_MAX, 2400);
  const longQuestion = '大纲细节对齐：' + '细'.repeat(1790);
  const captured = [];
  const session = createClarificationSession({
    emitEvent: (kind, payload) => captured.push({ kind, payload }),
    hasLiveUser: () => true,
    ttlMs: 5000
  });
  for (let i = 1; i <= 6; i += 1) {
    const p = session.request({ question: i === 1 ? longQuestion : `追问第 ${i} 轮` });
    const req = captured.findLast((e) => e.kind === 'clarification.requested');
    if (i === 1) assert.equal(req.payload.question.length, longQuestion.length);
    session.handleLine(JSON.stringify({ type: 'clarification_response', requestId: req.payload.requestId, answer: `答复 ${i}` }));
    const res = await p;
    assert.equal(res.ok, true);
  }
  const seventh = await session.request({ question: '第 7 轮应被限制' });
  assert.equal(seventh.code, 'CLARIFICATION_LIMIT');
});
