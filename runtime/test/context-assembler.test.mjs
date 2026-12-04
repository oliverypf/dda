import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assembleCheckpointContext,
  assembleMemoryContext,
  assembleThreadConversationContext,
  assembleTrajectoryContext,
  extractPriorRunToolObservations
} from '../src/context-assembler.mjs';

const event = (runId, sequence, kind, payload, emittedAtMs) => ({
  runId,
  sequence,
  kind,
  payload,
  emittedAtMs
});

test('assembles bounded redacted state from prior runs', () => {
  const events = [
    event('run-old', 1, 'TaskRunCreated', { promptDigest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, 10),
    event('run-old', 2, 'ModelRouteResolved', { provider: 'openai', protocol: 'responses', model: 'gpt-4.1-mini' }, 11),
    event('run-old', 3, 'WorkspaceSnapshotCreated', { snapshotDigest: 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', entryCount: 4 }, 12),
    event('run-old', 4, 'TaskRunCompleted', { outputDigest: 'sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc' }, 13),
    event('run-current', 1, 'TaskRunCreated', { promptDigest: 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd' }, 20)
  ];
  const result = assembleTrajectoryContext({ events, currentRunId: 'run-current' });
  assert.equal(result.runCount, 1);
  assert.match(result.text, /Previous dda run summaries/);
  assert.match(result.text, /state=SUCCEEDED/);
  assert.match(result.text, /openai\/responses\/gpt-4\.1-mini/);
  assert.match(result.text, /entries=4/);
  assert.equal(result.text.includes('run-current'), false);
  assert.equal(result.text.includes('private prompt'), false);
});

test('keeps only the newest runs and never includes raw output text', () => {
  const events = [];
  for (let index = 0; index < 5; index += 1) {
    const runId = `run-${index}`;
    events.push(event(runId, 1, 'TaskRunCreated', { promptDigest: `not-a-digest-${index}` }, index));
    events.push(event(runId, 2, 'TaskRunFailed', { code: 'MODEL_HTTP_ERROR', messageDigest: `sha256:${'a'.repeat(64)}`, messageLength: 20 }, index + 1));
  }
  const result = assembleTrajectoryContext({ events, maxRuns: 2, maxChars: 500 });
  assert.equal(result.runCount, 2);
  assert.match(result.text, /run-4/);
  assert.match(result.text, /run-3/);
  assert.equal(result.text.includes('run-2'), false);
  assert.equal(result.text.includes('MODEL_HTTP_ERROR'), true);
  assert.equal(result.text.length <= 500, true);
});

test('returns an empty context when there are no prior runs', () => {
  assert.deepEqual(assembleTrajectoryContext({ events: [], currentRunId: 'run-current' }), {
    text: '',
    runCount: 0,
    chars: 0
  });
});

test('restores only active bounded memory as advisory context', () => {
  const result = assembleMemoryContext({ memories: [
    { memoryId: 'inactive', status: 'RETRACTED', statement: 'do not restore' },
    { memoryId: 'proposed', status: 'PROPOSED', key: 'pitfall:excerpt-ambiguous', scope: 'workspace', statement: '工具定位经验：定位文字不唯一时改用更长原文。' },
    { memoryId: 'active', status: 'ACTIVE', scope: 'project', confidence: 0.875, statement: 'Use the checked build command\nwhen validating changes.' },
    { memoryId: 'scratch', status: 'ACTIVE', key: 'workflow:cmd:tmp', statement: '项目命令经验：执行 `node .codex-tmp/digest.mjs`。' },
    { memoryId: 'skill', status: 'ACTIVE', kind: 'SKILL', key: 'workflow:cmd:desktop:npm run build', scope: 'workspace', workspacePath: 'C:/Work/hmCodex-local', confidence: 0.9, statement: '项目命令经验（编译exe）：在工作区 `desktop` 目录执行 `npm run build`。' }
  ] });
  assert.equal(result.memoryCount, 3);
  assert.match(result.text, /定位文字不唯一/);
  assert.match(result.text, /Project skills/);
  assert.match(result.text, /npm run build/);
  assert.match(result.text, /project=C:\/Work\/hmCodex-local/);
  assert.match(result.text, /Run lessons/);
  assert.equal(result.text.includes('.codex-tmp'), false);
  assert.match(result.text, /confidence=0\.88/);
  assert.match(result.text, /Use the checked build command when validating changes/);
  assert.equal(result.text.includes('do not restore'), false);
  assert.match(result.text, /follow the matching lesson/);
  assert.match(result.text, /apply the matching lesson/);
});

test('restores only bounded checkpoint summaries and never raw prompt fields', () => {
  const result = assembleCheckpointContext({ checkpoint: {
    runId: 'run-1',
    phase: 'RECOVERING',
    plan: [{ id: 'probe', status: 'PENDING', actionDigest: 'sha256:abc' }],
    blockers: ['TESTS_FAILED'],
    pendingActions: ['run bounded probe'],
    prompt: 'must not be present'
  } });
  assert.equal(result.present, true);
  assert.match(result.text, /phase=RECOVERING/);
  assert.match(result.text, /TESTS_FAILED/);
  assert.equal(result.text.includes('must not be present'), false);
});

test('extracts inspected directories and paths from prior run tool events while excluding blocked calls', () => {
  const obs = extractPriorRunToolObservations([
    event('run-1', 1, 'ToolCallRequested', { id: 'c1', name: 'workspace.list', path: 'D:\\work\\reports\\' }, 10),
    event('run-1', 2, 'ToolCallRequested', { id: 'c2', name: 'workspace.read_many', paths: ['docs/guide/intro.md', 'docs/guide/api.md'] }, 11),
    event('run-1', 3, 'ToolCallRequested', { id: 'c3', name: 'workspace.read', path: 'C:\\secret\\blocked.txt' }, 12),
    event('run-1', 4, 'ToolActionNotExecuted', { id: 'c3', name: 'workspace.read', gateDecision: 'BLOCK' }, 13),
    event('run-1', 5, 'TaskFileWritten', { name: 'file.write', path: 'runtime/src/new-file.mjs' }, 14)
  ]);
  assert.deepEqual(obs.directories, ['D:/work/reports', 'docs/guide', 'runtime/src']);
  assert.ok(obs.tools.includes('workspace.list(D:/work/reports)'));
  assert.ok(obs.tools.includes('workspace.read_many(docs/guide/intro.md)'));
  assert.ok(obs.tools.includes('file.write(runtime/src/new-file.mjs)'));
  assert.equal(obs.tools.some((item) => item.includes('blocked.txt')), false);
});

test('assembles bounded multi-turn thread conversation prioritizing the most recent directory listing', () => {
  const result = assembleThreadConversationContext({
    turns: [
      {
        runId: 'run-1',
        state: 'SUCCEEDED',
        promptText: '先随便聊聊',
        responseText: 'A'.repeat(2000),
        tools: [],
        directories: [],
        paths: []
      },
      {
        runId: 'run-2',
        state: 'SUCCEEDED',
        promptText: '看看 D:\\work\\reports 这个目录',
        responseText: '目录 D:/work/reports 下有：\n- report-2026.md\n- notes.txt',
        tools: ['workspace.list(D:/work/reports)'],
        directories: ['D:/work/reports'],
        paths: [{ tool: 'workspace.list', path: 'D:/work/reports' }]
      }
    ],
    maxTurns: 6,
    maxChars: 2400
  });
  assert.equal(result.turnCount >= 1, true);
  assert.deepEqual(result.recentDirectories, ['D:/work/reports']);
  assert.match(result.text, /Recent thread conversation/);
  assert.match(result.text, /Recent directories inspected in this thread \(newest first\): D:\/work\/reports/);
  assert.match(result.text, /report-2026\.md/);
  assert.match(result.text, /workspace\.list\(D:\/work\/reports\)/);
  assert.match(result.recentCompactSummary, /D:\/work\/reports/);
  assert.equal(result.text.length <= 2400, true);
});

test('excludes superseded failed runs and prevents failed attempts from hijacking recent directory hints', () => {
  const result = assembleThreadConversationContext({
    turns: [
      {
        runId: 'run-ok',
        state: 'SUCCEEDED',
        promptText: '分析一下 workbuddy 的安全设计',
        responseText: 'WorkBuddy 是腾讯云出品的 AI 办公桌面工作台，与当前仓库无关。',
        tools: ['web.fetch(/document/product/1831/134401)'],
        directories: [],
        paths: []
      },
      {
        runId: 'run-failed-superseded',
        state: 'FAILED',
        superseded: true,
        promptText: '输出一份 workbuddy 行为安全洞察 ppt',
        responseText: '这次我会新增独立脚本，不改动现有 dda-project-intro 方案。',
        tools: ['workspace.list(docs)', 'workspace.read(docs/build-project-pptx.mjs)'],
        directories: ['docs'],
        paths: [{ tool: 'workspace.list', path: 'docs' }]
      },
      {
        runId: 'run-paused-superseded',
        state: 'PAUSED',
        superseded: true,
        promptText: '确认输出路径',
        responseText: '请确认要输出的文件路径。',
        tools: [],
        directories: [],
        paths: []
      },
      {
        runId: 'run-failed-latest',
        state: 'FAILED',
        promptText: '再试一次',
        responseText: `中间跑偏发言：${'X'.repeat(800)}`,
        tools: ['workspace.list(unrelated-dir)'],
        directories: ['unrelated-dir'],
        paths: [{ tool: 'workspace.list', path: 'unrelated-dir' }]
      }
    ],
    maxTurns: 6,
    maxChars: 5000
  });
  assert.equal(result.text.includes('dda-project-intro'), false);
  assert.equal(result.text.includes('build-project-pptx.mjs'), false);
  assert.equal(result.text.includes('请确认要输出的文件路径'), true);
  assert.deepEqual(result.recentDirectories, []);
  assert.equal(result.text.includes('Recent directories inspected'), false);
  assert.equal(result.text.includes('Recent tool paths'), false);
  assert.equal(result.recentCompactSummary.includes('unrelated-dir'), false);
  assert.equal(result.text.includes('X'.repeat(500)), false);
});
