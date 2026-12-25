import test from 'node:test';
import assert from 'node:assert/strict';
import { loadArkTS } from './sdk-host.mjs';

test('groupHarmonyTimelineEntries merges multi-round intermediate thinking and tool calls into one group', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  const messages = [
    { id: 'u1', role: 'user', text: '编译', runId: 'r1' },
    { id: 'a1', role: 'assistant', text: '我来编译项目。先看下项目结构。', thinkingText: '先分析目录', thinkingDurationMs: 1200, runId: 'r1' },
    { id: 't1', role: 'tool', toolName: 'list_directory', text: '已读取 12 项', status: 'ok', runId: 'r1' },
    { id: 't2', role: 'tool', toolName: 'find_files', text: '已找到 40 个文件', status: 'ok', runId: 'r1' },
    { id: 'a2', role: 'assistant', text: '', thinkingText: '检查配置文件', thinkingDurationMs: 1500, runId: 'r1' },
    { id: 't3', role: 'tool', toolName: 'read_file', text: '已读取文本', status: 'ok', runId: 'r1' },
    { id: 't4', role: 'tool', toolName: 'run_command', text: '退出码 1\ngrep pattern src/', status: 'failed', runId: 'r1' },
    { id: 'a3', role: 'assistant', text: '', thinkingText: '修复构建问题', thinkingDurationMs: 2000, runId: 'r1' },
    { id: 't5', role: 'tool', toolName: 'edit_file', text: '用户已拒绝', status: 'declined', runId: 'r1' },
    { id: 'a4', role: 'assistant', text: '已完成检查并汇报结论。', runId: 'r1' }
  ];

  const grouped = shared.groupHarmonyTimelineEntries(messages, { liveTaskActive: false });
  // user(1) + visible preamble assistant(1) + SINGLE merged process group(1) + final assistant(1) = 4
  assert.equal(grouped.length, 4);
  assert.equal(grouped[0].isGroup, false);
  assert.equal(grouped[1].isGroup, false);
  assert.equal(grouped[2].isGroup, true);
  assert.equal(grouped[3].isGroup, false);
  assert.equal(grouped[2].groupItems.length, 7); // t1, t2, a2, t3, t4, a3, t5
  assert.equal(grouped[2].thinkingCount, 2);
  assert.equal(grouped[2].expectedMissCount, 1); // grep exit 1 -> EXPECTED_MISS
  assert.equal(grouped[2].blockedCount, 1); // declined -> BLOCKED
  assert.equal(grouped[2].failedCount, 0);
  assert.match(grouped[2].groupSummary, /1 项未命中/);
  assert.match(grouped[2].groupSummary, /1 项已拦截/);
  assert.match(grouped[2].groupSummary, /思考 2 次/);
});

test('classifyHarmonyToolOutcome distinguishes EXPECTED_MISS, BLOCKED, HARD_FAILURE and resolves tool aliases', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  assert.equal(shared.resolveCanonicalHarmonyToolName('workspace_x2e_list'), 'list_directory');
  assert.equal(shared.resolveCanonicalHarmonyToolName('schedule.create'), 'schedule_create');
  assert.equal(shared.resolveCanonicalHarmonyToolName('presentationBuild'), 'presentation_build');

  assert.equal(shared.classifyHarmonyToolOutcome('search_files', 'ok', '0 处匹配（扫描 10 个文件）'), 'EXPECTED_MISS');
  assert.equal(shared.classifyHarmonyToolOutcome('run_command', 'failed', '退出码 1\nrg foo bar'), 'EXPECTED_MISS');
  assert.equal(shared.classifyHarmonyToolOutcome('edit_file', 'declined', '用户已拒绝'), 'BLOCKED');
  assert.equal(shared.classifyHarmonyToolOutcome('web_fetch', 'failed', '不在允许的网络访问范围', 'NETWORK_TARGET_NOT_ALLOWED'), 'BLOCKED');
  assert.equal(shared.classifyHarmonyToolOutcome('run_command', 'failed', '退出码 2\nSyntaxError: unexpected'), 'HARD_FAILURE');
});

test('repairMalformedToolJson handles two-pass repairs and fails closed on broken JSON', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  const fenced = shared.repairMalformedToolJson('```json\n{}{"path":"/a.ts",}\n```');
  assert.equal(fenced.ok, true);
  assert.equal(fenced.repaired, true);
  assert.deepEqual(JSON.parse(fenced.jsonText), { path: '/a.ts' });

  const dup = shared.repairMalformedToolJson('{"a":1}{"a":1}');
  assert.equal(dup.ok, true);
  assert.deepEqual(JSON.parse(dup.jsonText), { a: 1 });

  const innerSvg = shared.repairMalformedToolJson('{"html":"<svg><rect width="100" height="40"/></svg>"}');
  assert.equal(innerSvg.ok, true);
  assert.equal(innerSvg.repaired, true);
  assert.equal(JSON.parse(innerSvg.jsonText).html, '<svg><rect width="100" height="40"/></svg>');

  const extraBrace = shared.repairMalformedToolJson('{"path":"/x.txt"}}');
  assert.equal(extraBrace.ok, true);
  assert.deepEqual(JSON.parse(extraBrace.jsonText), { path: '/x.txt' });

  const broken = shared.repairMalformedToolJson('{"a": [1, 2, invalid');
  assert.equal(broken.ok, false);
  assert.ok(broken.receivedChars > 0);
  assert.ok(broken.errorExcerpt.length > 0);
});

test('groupHarmonyTimelineEntries keeps earlier rounds collapsed during live multi-round execution', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  const liveFiveRounds = [
    { id: 'u1', role: 'user', text: '同步代码', runId: 'r1' },
    { id: 'a1', role: 'assistant', text: '', thinkingText: 'r1 think', thinkingDurationMs: 1000, runId: 'r1' },
    { id: 't1', role: 'tool', toolName: 'run_command', text: 'ok 1', status: 'ok', runId: 'r1' },
    { id: 't2', role: 'tool', toolName: 'run_command', text: 'ok 2', status: 'ok', runId: 'r1' },
    { id: 'a2', role: 'assistant', text: '', thinkingText: 'r2 think', thinkingDurationMs: 1000, runId: 'r1' },
    { id: 't3', role: 'tool', toolName: 'run_command', text: 'ok 3', status: 'ok', runId: 'r1' },
    { id: 't4', role: 'tool', toolName: 'read_file', text: 'ok 4', status: 'ok', runId: 'r1' },
    { id: 'a3', role: 'assistant', text: '', thinkingText: 'r3 think', thinkingDurationMs: 1000, runId: 'r1' },
    { id: 't5', role: 'tool', toolName: 'run_command', text: 'ok 5', status: 'ok', runId: 'r1' },
    { id: 't6', role: 'tool', toolName: 'read_file', text: 'ok 6', status: 'ok', runId: 'r1' },
    { id: 'a4', role: 'assistant', text: '', thinkingText: 'r4 think', thinkingDurationMs: 1000, runId: 'r1' },
    { id: 't7', role: 'tool', toolName: 'run_command', text: 'ok 7', status: 'ok', runId: 'r1' },
    { id: 't8', role: 'tool', toolName: 'run_command', text: 'ok 8', status: 'ok', runId: 'r1' },
    { id: 'a5', role: 'assistant', text: '', thinkingText: 'r5 think', thinkingDurationMs: 1000, runId: 'r1' },
    { id: 't9', role: 'tool', toolName: 'run_command', text: 'ok 9', status: 'ok', runId: 'r1' },
    { id: 't10', role: 'tool', toolName: 'run_command', text: 'running 10', status: '', runId: 'r1' }
  ];

  // Round 5 second tool active
  const duringTool = shared.groupHarmonyTimelineEntries(liveFiveRounds, {
    liveTaskActive: true,
    activeToolIds: ['t10']
  });
  assert.equal(duringTool.length, 3);
  assert.equal(duringTool[0].isGroup, false);
  assert.equal(duringTool[1].isGroup, true);
  assert.equal(duringTool[1].groupExpanded, false);
  assert.equal(duringTool[1].groupAutoOpen, false);
  assert.equal(duringTool[1].groupItems.length, 13); // a1..a5
  assert.equal(duringTool[2].isGroup, true);
  assert.equal(duringTool[2].groupExpanded, true);
  assert.equal(duringTool[2].groupAutoOpen, true);
  assert.equal(duringTool[2].stepProgressLabel, '2/2');
  assert.deepEqual(duringTool[2].groupItems.map(item => item.id), ['t9', 't10']);

  // Between rounds (activeToolIds empty, task still live)
  const betweenRounds = shared.groupHarmonyTimelineEntries(liveFiveRounds, {
    liveTaskActive: true,
    activeToolIds: []
  });
  assert.equal(betweenRounds.length, 3);
  assert.equal(betweenRounds[1].groupExpanded, false);
  assert.equal(betweenRounds[1].groupAutoOpen, false);
  assert.equal(betweenRounds[2].groupExpanded, true);
  assert.equal(betweenRounds[2].groupAutoOpen, true);

  // Round 6 thinking streaming
  const withLiveThinking = liveFiveRounds.concat([
    { id: 'a6', role: 'assistant', text: '', thinkingText: 'r6 streaming', runId: 'r1' }
  ]);
  const duringThinking = shared.groupHarmonyTimelineEntries(withLiveThinking, {
    liveTaskActive: true,
    activeThinkingId: 'a6'
  });
  assert.equal(duringThinking.length, 3);
  assert.equal(duringThinking[1].isGroup, true);
  assert.equal(duringThinking[1].groupExpanded, false);
  assert.equal(duringThinking[1].groupAutoOpen, false);
  assert.equal(duringThinking[1].groupItems.length, 15); // a1..t10
  assert.equal(duringThinking[2].isGroup, false);
  assert.equal(duringThinking[2].messageId, 'a6');
});

test('groupHarmonyTimelineEntries handles missing runId safely without merging distinct runs', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  const mixedMissing = [
    { id: 'a1', role: 'assistant', text: '', thinkingText: 'legacy think 1' },
    { id: 't1', role: 'tool', toolName: 'read_file', text: 'ok', status: 'ok', runId: 'r1' },
    { id: 't2', role: 'tool', toolName: 'list_directory', text: 'ok', status: 'ok', runId: 'r1' },
    { id: 'a2', role: 'assistant', text: '', thinkingText: 'legacy think 2' },
    { id: 't3', role: 'tool', toolName: 'run_command', text: 'ok', status: 'ok', runId: 'r1' }
  ];
  const merged = shared.groupHarmonyTimelineEntries(mixedMissing, { liveTaskActive: false });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].isGroup, true);
  assert.equal(merged[0].groupItems.length, 5);

  const distinctRuns = [
    { id: 't1', role: 'tool', toolName: 'read_file', text: 'ok', status: 'ok', runId: 'run-a' },
    { id: 't2', role: 'tool', toolName: 'list_directory', text: 'ok', status: 'ok', runId: 'run-a' },
    { id: 't3', role: 'tool', toolName: 'read_file', text: 'ok', status: 'ok', runId: 'run-b' },
    { id: 't4', role: 'tool', toolName: 'run_command', text: 'ok', status: 'ok', runId: 'run-b' }
  ];
  const split = shared.groupHarmonyTimelineEntries(distinctRuns, { liveTaskActive: false });
  assert.equal(split.length, 2);
  assert.equal(split[0].isGroup, true);
  assert.equal(split[1].isGroup, true);
  assert.deepEqual(split[0].groupItems.map(item => item.id), ['t1', 't2']);
  assert.deepEqual(split[1].groupItems.map(item => item.id), ['t3', 't4']);
});

test('groupHarmonyTimelineEntries absorbs final assistant thinking after process steps only', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  const afterTools = [
    { id: 'u1', role: 'user', text: '检查', runId: 'r1' },
    { id: 'a1', role: 'assistant', text: '', thinkingText: '先看文件', thinkingDurationMs: 1200, runId: 'r1' },
    { id: 't1', role: 'tool', toolName: 'read_file', text: 'ok', status: 'ok', runId: 'r1' },
    { id: 't2', role: 'tool', toolName: 'run_command', text: 'ok', status: 'ok', runId: 'r1' },
    { id: 'a2', role: 'assistant', text: '已完成检查。', thinkingText: '汇总结果', thinkingDurationMs: 1800, runId: 'r1' }
  ];
  const grouped = shared.groupHarmonyTimelineEntries(afterTools, { liveTaskActive: false });
  assert.equal(grouped.length, 3);
  assert.equal(grouped[1].isGroup, true);
  assert.equal(grouped[1].thinkingCount, 2);
  assert.equal(grouped[1].groupItems.length, 4);
  assert.equal(grouped[2].isGroup, false);
  assert.equal(grouped[2].messageId, 'a2');
  assert.equal(grouped[2].hideThinking, true);

  const directReply = [
    { id: 'u1', role: 'user', text: '你好', runId: 'r1' },
    { id: 'a1', role: 'assistant', text: '你好！有什么可以帮你的？', thinkingText: '简单问候', runId: 'r1' }
  ];
  const ungrouped = shared.groupHarmonyTimelineEntries(directReply, { liveTaskActive: false });
  assert.equal(ungrouped.length, 2);
  assert.equal(ungrouped[1].isGroup, false);
  assert.equal(ungrouped[1].messageId, 'a1');
  assert.equal(ungrouped[1].hideThinking, false);
});

test('groupHarmonyTimelineEntries honors collapsedGroupKeys for auto-open groups and expandedGroupKeys for completed groups', () => {
  const shared = loadArkTS('@dda/workbench-shared');
  const twoRound = [
    { id: 'a1', role: 'assistant', text: '', thinkingText: 'r1 think', runId: 'r1' },
    { id: 't1', role: 'tool', toolName: 'read_file', text: 'ok', status: 'ok', runId: 'r1' },
    { id: 'a2', role: 'assistant', text: '', thinkingText: 'r2 think', runId: 'r1' },
    { id: 't2', role: 'tool', toolName: 'run_command', text: 'ok', status: 'ok', runId: 'r1' },
    { id: 't3', role: 'tool', toolName: 'run_command', text: 'running', status: '', runId: 'r1' }
  ];
  const defaultState = shared.groupHarmonyTimelineEntries(twoRound, {
    liveTaskActive: true,
    activeToolIds: ['t3']
  });
  assert.equal(defaultState.length, 2);
  assert.equal(defaultState[0].groupKey, 'grp-a1');
  assert.equal(defaultState[0].groupAutoOpen, false);
  assert.equal(defaultState[0].groupExpanded, false);
  assert.equal(defaultState[1].groupKey, 'grp-t2');
  assert.equal(defaultState[1].groupAutoOpen, true);
  assert.equal(defaultState[1].groupExpanded, true);

  const toggled = shared.groupHarmonyTimelineEntries(twoRound, {
    liveTaskActive: true,
    activeToolIds: ['t3'],
    expandedGroupKeys: ['grp-a1'],
    collapsedGroupKeys: ['grp-t2']
  });
  assert.equal(toggled.length, 2);
  assert.equal(toggled[0].groupKey, 'grp-a1');
  assert.equal(toggled[0].groupAutoOpen, false);
  assert.equal(toggled[0].groupExpanded, true);
  assert.equal(toggled[1].groupKey, 'grp-t2');
  assert.equal(toggled[1].groupAutoOpen, true);
  assert.equal(toggled[1].groupExpanded, false);
});
