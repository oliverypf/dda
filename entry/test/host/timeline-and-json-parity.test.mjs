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
