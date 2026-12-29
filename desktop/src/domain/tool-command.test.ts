import { describe, expect, it } from 'vitest';
import type { TimelineItem } from './models';
import {
  commandLineForToolEvent,
  diagnosticHintForToolEvent,
  exitCodeLabelForToolEvent,
  extractDeliverableArtifacts,
  failureSummaryForToolEvent,
  formatPatchMatchCountReason,
  formatToolStepDuration,
  groupConversationTimelineEntries,
  isRedundantProcessFailureMessage,
  isSearchCommandNoMatchEvent,
  networkTargetForToolEvent,
  outputTailForToolEvent,
  pathBadgeText,
  pathForToolEvent,
  processOutputDisclosure,
  sameTimelineRenderEntry,
  toolActionLabel,
  toolOutcomeClassForEvent,
  toolStepOutputMeta,
  toolStepTargetBadge,
  WORKSPACE_REASON_LABELS
} from './tool-command';

describe('commandLineForToolEvent', () => {
  it('joins command and args for shell.execute and test.execute', () => {
    expect(commandLineForToolEvent('shell.execute', { command: 'npm', args: ['run', 'build'] }))
      .toEqual({ commandLine: 'npm run build', display: 'npm run build' });
    expect(commandLineForToolEvent('test.execute', { command: 'npx', args: ['vitest', '--run'], cwd: 'C:/app' }).commandLine)
      .toBe('npx vitest --run');
  });

  it('quotes arguments containing whitespace or empty strings for readable previews', () => {
    expect(commandLineForToolEvent('shell.execute', {
      command: 'git',
      args: ['grep', '-n', '-E', "from '@/dev/null'"]
    }).commandLine).toBe(`git grep -n -E "from '@/dev/null'"`);
    expect(commandLineForToolEvent('shell.execute', {
      command: 'rg',
      args: ['foo "bar"', '']
    }).commandLine).toBe(`rg 'foo "bar"' ""`);
  });

  it('keeps the full commandLine while truncating display at the limit', () => {
    const command = `node ${'x'.repeat(300)}`;
    const { commandLine, display } = commandLineForToolEvent('shell.execute', { command });
    expect(commandLine).toBe(command);
    expect(display.length).toBe(201);
    expect(display.endsWith('…')).toBe(true);
  });

  it('returns empty for other tools and missing command', () => {
    expect(commandLineForToolEvent('workspace.read', { command: 'rm', args: [] })).toEqual({ commandLine: '', display: '' });
    expect(commandLineForToolEvent('shell.execute', { args: ['x'] })).toEqual({ commandLine: '', display: '' });
    expect(commandLineForToolEvent('shell.execute', {})).toEqual({ commandLine: '', display: '' });
  });
});

describe('outputTailForToolEvent', () => {
  it('returns bounded outputTail or empty', () => {
    expect(outputTailForToolEvent({ outputTail: 'error tail' })).toBe('error tail');
    expect(outputTailForToolEvent({ outputTail: 'x'.repeat(1000) }).length).toBe(800);
    expect(outputTailForToolEvent({})).toBe('');
    expect(outputTailForToolEvent({ outputTail: 42 })).toBe('');
  });
});

describe('processOutputDisclosure', () => {
  it('folds output whenever a structured failure summary is present', () => {
    expect(processOutputDisclosure('line 1', { hasSummary: true, grouped: true })).toEqual({
      collapse: true,
      summaryLabel: '查看原始输出尾部',
      lineCount: 1
    });
  });

  it('folds multi-line or long output inside tool groups while keeping short errors inline', () => {
    expect(processOutputDisclosure('err 1\nerr 2\nerr 3', { grouped: true })).toEqual({
      collapse: false,
      summaryLabel: '',
      lineCount: 3
    });
    const jsonOutput = '{\n  "verdict": false,\n  "passed": 15,\n  "total": 17,\n  "failed": ["a"]\n}';
    expect(processOutputDisclosure(jsonOutput, { grouped: true })).toEqual({
      collapse: true,
      summaryLabel: '查看输出详情（6 行）',
      lineCount: 6
    });
    expect(processOutputDisclosure('x'.repeat(240), { grouped: true })).toEqual({
      collapse: true,
      summaryLabel: '查看输出详情',
      lineCount: 1
    });
  });

  it('allows slightly taller inline output on standalone rows and folds very long output', () => {
    const sixLines = '1\n2\n3\n4\n5\n6';
    expect(processOutputDisclosure(sixLines, { grouped: false }).collapse).toBe(false);
    const tenLines = '1\n2\n3\n4\n5\n6\n7\n8\n9\n10';
    expect(processOutputDisclosure(tenLines, { grouped: false })).toEqual({
      collapse: true,
      summaryLabel: '查看输出详情（10 行）',
      lineCount: 10
    });
    expect(processOutputDisclosure('', { grouped: true })).toEqual({
      collapse: false,
      summaryLabel: '',
      lineCount: 0
    });
  });
});

describe('exitCodeLabelForToolEvent', () => {
  it('prints an integer exit code and a missing code', () => {
    expect(exitCodeLabelForToolEvent({ exitCode: 1 })).toBe('退出码 1');
    expect(exitCodeLabelForToolEvent({ exitCode: 0 })).toBe('退出码 0');
    expect(exitCodeLabelForToolEvent({ exitCode: null })).toBe('退出码未知');
    expect(exitCodeLabelForToolEvent({})).toBe('');
    expect(exitCodeLabelForToolEvent({ exitCode: 1.5 })).toBe('');
    expect(exitCodeLabelForToolEvent({ exitCode: '1' })).toBe('');
  });
});

describe('pathForToolEvent', () => {
  it('returns the bounded structured path or empty', () => {
    expect(pathForToolEvent({ path: 'desktop/src/main.ts' })).toBe('desktop/src/main.ts');
    expect(pathForToolEvent({ path: 'x'.repeat(600) }).length).toBe(512);
    expect(pathForToolEvent({})).toBe('');
    expect(pathForToolEvent({ path: 42 })).toBe('');
  });
});

describe('pathBadgeText', () => {
  it('truncates long paths for the badge chip', () => {
    expect(pathBadgeText('a/b/c.ts')).toBe('a/b/c.ts');
    expect(pathBadgeText('x'.repeat(80)).endsWith('...')).toBe(true);
    expect(pathBadgeText('x'.repeat(80)).length).toBe(63);
  });
});

describe('WORKSPACE_REASON_LABELS', () => {
  it('localizes the path failure codes', () => {
    expect(WORKSPACE_REASON_LABELS.WORKSPACE_CLAIM_FAILED).toContain('工作区准备失败');
    expect(WORKSPACE_REASON_LABELS.PROJECT_BINDING_REQUIRED).toContain('未绑定项目');
    expect(WORKSPACE_REASON_LABELS.WORKSPACE_CLAIM_TIMEOUT).toContain('超时');
    expect(WORKSPACE_REASON_LABELS.WORKSPACE_HOST_UNAVAILABLE).toContain('工作区宿主');
    expect(WORKSPACE_REASON_LABELS.WORKSPACE_NOT_FOUND).toBe('工作区中未找到该路径，请先查看目录并使用实际相对路径。');
    expect(WORKSPACE_REASON_LABELS.SAFETY_WORKSPACE_NOT_FOUND).toBe('工作区中未找到该路径，请先查看目录并使用实际相对路径。');
    expect(WORKSPACE_REASON_LABELS.SAFETY_WORKSPACE_PARENT_NOT_FOUND).toContain('上级目录不存在');
    expect(WORKSPACE_REASON_LABELS.SAFETY_PROTECTED_PATH).toContain('受保护');
    expect(WORKSPACE_REASON_LABELS.WORKSPACE_PATH_FORBIDDEN).toContain('相对路径');
    expect(WORKSPACE_REASON_LABELS.WORKSPACE_INVALID_PATH).toContain('..');
    expect(WORKSPACE_REASON_LABELS.WORKSPACE_EXCLUDED_PATH).toContain('排除');
  });

  it('provides localized labels for newer workspace and presentation tools', () => {
    expect(toolActionLabel('workspace.read_many')).toBe('批量读取工作区文件');
    expect(toolActionLabel('workspace.grep')).toBe('搜索工作区内容');
    expect(toolActionLabel('workspace.find')).toBe('查找工作区文件');
    expect(toolActionLabel('workspace.git_log')).toBe('查看 Git 历史');
    expect(toolActionLabel('workspace.repo_overview')).toBe('查看仓库结构概览');
    expect(toolActionLabel('workspace.impact')).toBe('分析代码引用与影响面');
    expect(toolActionLabel('task.plan')).toBe('更新开发计划');
    expect(toolActionLabel('presentation.build')).toBe('生成演示文稿');
    expect(toolActionLabel('presentation.inspect_style')).toBe('提取演示文稿样式');
    expect(toolActionLabel('presentation.inspect_sketch')).toBe('解析草图结构');
    expect(toolActionLabel('diagram.build')).toBe('生成方案图');
    expect(toolActionLabel('diagram.patch')).toBe('局部微调方案图');
    expect(toolActionLabel('diagram.inspect')).toBe('查看方案图结构');
    expect(toolActionLabel('diagram.visual_review')).toBe('视觉审校方案图');
    expect(toolActionLabel('drama.build')).toBe('生成短剧视频');
    expect(toolActionLabel('drama.inspect')).toBe('查看短剧分镜结构');
    expect(toolActionLabel('drama.character_bible')).toBe('查阅短剧角色档案');
    expect(toolActionLabel('drama.visual_review')).toBe('视觉审校人物一致性');
    expect(toolActionLabel('skill.list')).toBe('查看技能列表');
    expect(toolActionLabel('skill.get')).toBe('读取技能详情');
    expect(toolActionLabel('skill.create')).toBe('创建技能');
    expect(toolActionLabel('skill.update')).toBe('更新技能');
    expect(toolActionLabel('skill.delete')).toBe('删除技能');
    expect(toolActionLabel('council.convene')).toBe('召集专家团会诊');
    expect(toolActionLabel('council.read_transcript')).toBe('查阅专家团记录');
    expect(toolActionLabel('council.list')).toBe('查看专家团列表');
    expect(toolActionLabel('council.get')).toBe('读取专家团详情');
    expect(toolActionLabel('council.create')).toBe('创建专家团');
    expect(toolActionLabel('council.update')).toBe('更新专家团');
    expect(toolActionLabel('council.delete')).toBe('删除专家团');
    expect(toolActionLabel('schedule.list')).toBe('查看定时任务');
    expect(toolActionLabel('schedule.get')).toBe('读取定时任务详情');
    expect(toolActionLabel('schedule.create')).toBe('创建定时任务');
    expect(toolActionLabel('schedule.update')).toBe('更新定时任务');
    expect(toolActionLabel('schedule.delete')).toBe('删除定时任务');
    expect(toolActionLabel('subagent.run_parallel')).toBe('并行子代理');
    expect(toolActionLabel('subagent.status')).toBe('查看子代理状态');
    expect(toolActionLabel('subagent.define_role')).toBe('定义子代理角色');
  });
});

describe('tool outcome classification', () => {
  it('distinguishes expected workspace misses and blocked actions from hard failures', () => {
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'WORKSPACE_NOT_FOUND' })).toBe('EXPECTED_MISS');
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'SAFETY_WORKSPACE_NOT_FOUND' })).toBe('EXPECTED_MISS');
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'SAFETY_WORKSPACE_PARENT_NOT_FOUND' })).toBe('EXPECTED_MISS');
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'SAFETY_PROTECTED_PATH' })).toBe('BLOCKED');
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'SAFETY_WORKSPACE_PATH_FORBIDDEN' })).toBe('BLOCKED');
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'PATCH_MATCH_COUNT' })).toBe('EXPECTED_MISS');
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'SEARCH_NO_MATCH' })).toBe('EXPECTED_MISS');
    expect(toolOutcomeClassForEvent({
      name: 'shell.execute',
      ok: false,
      command: 'git',
      args: ['grep', '-n', '-E', "from '@/dev/null'"],
      exitCode: 1
    })).toBe('EXPECTED_MISS');
    expect(toolOutcomeClassForEvent({
      name: 'shell.execute',
      ok: false,
      command: 'git',
      args: ['grep', '-n', '-E', "from '@/dev/null'"],
      exitCode: 1,
      outputTail: 'fatal: bad pattern'
    })).toBe('HARD_FAILURE');
    expect(toolOutcomeClassForEvent({
      name: 'shell.execute',
      ok: false,
      command: 'git',
      args: ['diff', '--quiet'],
      exitCode: 1
    })).toBe('HARD_FAILURE');
    expect(toolOutcomeClassForEvent({
      name: 'shell.execute',
      ok: false,
      command: 'git',
      args: ['ls-files', '--error-unmatch', 'Cookies.devin.copy'],
      exitCode: 1,
      outputTail: "error: pathspec 'Cookies.devin.copy' did not match any file(s) known to git\nDid you forget to 'git add'?"
    })).toBe('EXPECTED_MISS');
    expect(failureSummaryForToolEvent({ failureSummary: '  测试 3 项（通过 0，失败 3）  ' })).toBe('测试 3 项（通过 0，失败 3）');
    expect(failureSummaryForToolEvent({ failureSummary: 'x'.repeat(400) }).length).toBe(280);
    expect(failureSummaryForToolEvent({})).toBe('');
    expect(diagnosticHintForToolEvent({ diagnosticHint: '  Pass -m before every message  ' })).toBe('Pass -m before every message');
    expect(diagnosticHintForToolEvent({ diagnosticHint: 'y'.repeat(400) }).length).toBe(280);
    expect(diagnosticHintForToolEvent({})).toBe('');
    expect(isRedundantProcessFailureMessage('The process returned an unsuccessful result (exit code 129).', 129)).toBe(true);
    expect(isRedundantProcessFailureMessage('The process returned an unsuccessful result (exit code unknown).', null)).toBe(true);
    expect(isRedundantProcessFailureMessage('The process returned an unsuccessful result (exit code 129).', undefined)).toBe(false);
    expect(isRedundantProcessFailureMessage('Permission denied', 1)).toBe(false);
    expect(isSearchCommandNoMatchEvent({ command: 'rg', args: ['needle'], exitCode: 1 }, 'shell.execute')).toBe(true);
    expect(isSearchCommandNoMatchEvent({ command: 'rg', args: ['needle'], exitCode: 1 }, 'test.execute')).toBe(false);
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'TOOL_ACTION_BLOCKED_BY_POLICY', invocationAttempted: false })).toBe('BLOCKED');
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'TOOL_ACTION_REQUIRES_EVIDENCE', outcomeClass: 'BLOCKED', invocationAttempted: false })).toBe('BLOCKED');
    expect(toolOutcomeClassForEvent({ ok: false, errorCode: 'EXECUTOR_RESULT_FAILED' })).toBe('HARD_FAILURE');
    expect(toolOutcomeClassForEvent({ ok: true })).toBeUndefined();
  });
});

describe('limit/failure reason labels', () => {
  it('localizes SAFETY_COMMAND_INVALID, SEARCH_NO_MATCH, TEST_CHECK_FAILED and EXECUTOR_RESULT_FAILED', () => {
    expect(WORKSPACE_REASON_LABELS.SAFETY_COMMAND_INVALID).toBe('执行参数超出允许范围，请检查超时或输出大小限制。');
    expect(WORKSPACE_REASON_LABELS.SEARCH_NO_MATCH).toBe('未找到匹配内容。');
    expect(WORKSPACE_REASON_LABELS.TEST_CHECK_FAILED).toBe('测试未通过，请查看输出中的失败项目。');
    expect(WORKSPACE_REASON_LABELS.EXECUTOR_RESULT_FAILED).toBe('命令未成功完成。');
    expect(WORKSPACE_REASON_LABELS.NETWORK_HTTP_STATUS).toBe('网站返回了失败的 HTTP 状态。');
  });

  it('formats PATCH_MATCH_COUNT for both legacy bare counts and structured diagnostics', () => {
    expect(formatPatchMatchCountReason({}, '2')).toBe('待替换片段在文件中匹配到 2 处，无法唯一定位（期望 1 处）');
    expect(formatPatchMatchCountReason({ matchCount: 2, expectedCount: 1, matchLines: [1035, 1055] }, 'oldText matched 2 locations'))
      .toBe('待替换片段在文件中匹配到 2 处（第 1035、1055 行），无法唯一定位（期望 1 处）');
    expect(formatPatchMatchCountReason({ matchCount: 0, expectedCount: 1, lineEndingMismatch: true }, ''))
      .toBe('当前文件中未找到待替换片段（可能是换行符 CRLF/LF 不一致）');
    expect(formatPatchMatchCountReason({}, '0')).toBe('当前文件中未找到待替换片段');
  });
});

const toolItem = (patch: Partial<TimelineItem> & Pick<TimelineItem, 'itemId' | 'toolName'>): TimelineItem => ({
  kind: 'STATUS',
  title: '工具执行完成',
  body: '已完成：查看工作区目录 · 输出 2,047 字符',
  status: 'COMPLETE',
  createdAtMs: 1_000,
  runId: 'run-1',
  ...patch
});

describe('Codex-style consecutive tool-step grouping', () => {
  it('keeps a single isolated tool step ungrouped with the same stable key', () => {
    const first = toolItem({ itemId: 'tool-1', toolName: 'workspace.list', status: 'STREAMING', body: '正在工作区目录' });
    const entries = groupConversationTimelineEntries([first], { liveTaskActive: true });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ kind: 'item', key: 'tool-1', item: first });
    expect(toolStepTargetBadge(first)).toBe('.');
  });

  it('streams multiple steps open during live execution and keeps the first itemId as group key', () => {
    const s1 = toolItem({ itemId: 'tool-1', toolName: 'workspace.list', status: 'COMPLETE', createdAtMs: 1000 });
    const s2 = toolItem({ itemId: 'tool-2', toolName: 'workspace.read', targetPath: 'README.md', status: 'STREAMING', createdAtMs: 1200 });
    const entries = groupConversationTimelineEntries([s1, s2], { liveTaskActive: true });
    expect(entries).toHaveLength(1);
    expect(entries[0].kind).toBe('tool-group');
    if (entries[0].kind !== 'tool-group') throw new Error('expected tool-group');
    expect(entries[0].key).toBe('tool-1');
    expect(entries[0].autoOpen).toBe(true);
    expect(entries[0].status).toBe('STREAMING');
    expect(entries[0].summaryLabel).toBe('正在读取工作区文件 README.md');
    expect(entries[0].stepProgressLabel).toBe('2/2');

    // Between tool rounds (all completed so far, still at live tail before reply starts): stays open without flicker
    const s2Done = { ...s2, status: 'COMPLETE' as const };
    const betweenRounds = groupConversationTimelineEntries([s1, s2Done], { liveTaskActive: true });
    expect(betweenRounds[0].kind === 'tool-group' && betweenRounds[0].autoOpen).toBe(true);
  });

  it('auto-collapses multiple completed tool steps once the assistant reply starts or the run ends', () => {
    const steps: TimelineItem[] = [
      toolItem({ itemId: 't1', toolName: 'workspace.list' }),
      toolItem({ itemId: 't2', toolName: 'workspace.list', targetPath: 'docs' }),
      toolItem({ itemId: 't3', toolName: 'workspace.read', targetPath: 'README.md' }),
      toolItem({ itemId: 't4', toolName: 'workspace.read', targetPath: 'oh-package.json5' }),
      toolItem({ itemId: 't5', toolName: 'workspace.list', targetPath: 'desktop' }),
      toolItem({ itemId: 't6', toolName: 'workspace.list', targetPath: 'packages' }),
      toolItem({ itemId: 't7', toolName: 'workspace.read', targetPath: 'desktop/README.md', createdAtMs: 5000 })
    ];
    const reply: TimelineItem = {
      itemId: 'agent-1',
      runId: 'run-1',
      kind: 'AGENT',
      title: 'dda',
      body: '项目结构如下…',
      status: 'STREAMING',
      createdAtMs: 5100
    };
    const duringReply = groupConversationTimelineEntries([...steps, reply], { liveTaskActive: true });
    expect(duringReply).toHaveLength(2);
    expect(duringReply[0].kind).toBe('tool-group');
    if (duringReply[0].kind !== 'tool-group') throw new Error('expected tool-group');
    expect(duringReply[0].autoOpen).toBe(false);
    expect(duringReply[0].status).toBe('COMPLETE');
    expect(duringReply[0].summaryLabel).toBe('已完成 7 项操作 · 查看工作区目录 ×4、读取工作区文件 ×3');
    expect(duringReply[0].latestAtMs).toBe(5000);

    const endedRun = groupConversationTimelineEntries(steps, { liveTaskActive: false });
    expect(endedRun[0].kind === 'tool-group' && endedRun[0].autoOpen).toBe(false);
  });

  it('merges multi-round completed thinking and tool steps into one collapsed bar while keeping active thinking open', () => {
    const thinkingItem = (id: string, startMs: number, endMs?: number, status: TimelineItem['status'] = 'COMPLETE'): TimelineItem => ({
      itemId: id,
      runId: 'run-1',
      kind: 'AGENT',
      title: '思考过程',
      body: `reasoning ${id}`,
      status,
      createdAtMs: startMs,
      thinking: true,
      thinkingLabel: '思考过程',
      ...(endMs !== undefined ? { thinkingCompletedAtMs: endMs } : {})
    });

    const items: TimelineItem[] = [
      thinkingItem('think-r1', 1_000, 5_000),
      toolItem({ itemId: 's1', toolName: 'workspace.list', createdAtMs: 5_100 }),
      toolItem({ itemId: 's2', toolName: 'workspace.list', targetPath: 'docs', createdAtMs: 5_200 }),
      thinkingItem('think-r2', 6_000, 8_000),
      toolItem({ itemId: 's3', toolName: 'workspace.read', targetPath: 'README.md', createdAtMs: 8_100 }),
      toolItem({ itemId: 's4', toolName: 'workspace.read', targetPath: 'package.json', createdAtMs: 8_200 }),
      toolItem({ itemId: 's5', toolName: 'workspace.find', targetPath: 'src', createdAtMs: 8_300 }),
      thinkingItem('think-r3', 9_000, 11_000),
      toolItem({ itemId: 's6', toolName: 'workspace.read', targetPath: 'desktop/package.json', createdAtMs: 11_100 }),
      toolItem({ itemId: 's7', toolName: 'workspace.find', targetPath: 'desktop', createdAtMs: 11_200 }),
      toolItem({ itemId: 's8', toolName: 'workspace.search', targetPath: 'dda', createdAtMs: 11_300 }),
      thinkingItem('think-r4', 12_000, undefined, 'STREAMING')
    ];

    const entries = groupConversationTimelineEntries(items, { liveTaskActive: true });
    expect(entries).toHaveLength(2);
    expect(entries[0].kind).toBe('tool-group');
    if (entries[0].kind !== 'tool-group') throw new Error('expected tool-group');
    expect(entries[0].key).toBe('think-r1');
    expect(entries[0].autoOpen).toBe(false);
    expect(entries[0].status).toBe('COMPLETE');
    expect(entries[0].items).toHaveLength(11);
    expect(entries[0].summaryLabel).toBe('已完成 8 项操作 · 思考 3 次（8 秒） · 查看工作区目录 ×2、读取工作区文件 ×3、查找工作区文件 ×2 等');
    expect(entries[0].summaryLabel).not.toContain('tool');
    expect(entries[1]).toEqual({ kind: 'item', key: 'think-r4', item: items[11] });
  });

  it('keeps active trailing tool batch separate from earlier completed rounds and preserves single-round standalone items', () => {
    const t1: TimelineItem = {
      itemId: 't1', runId: 'run-1', kind: 'AGENT', title: '思考过程', body: 'r1',
      status: 'COMPLETE', createdAtMs: 1_000, thinking: true, thinkingCompletedAtMs: 5_000
    };
    const s1 = toolItem({ itemId: 's1', toolName: 'workspace.read', status: 'STREAMING', createdAtMs: 5_100 });
    const singleRound = groupConversationTimelineEntries([t1, s1], { liveTaskActive: true });
    expect(singleRound.map((e) => `${e.kind}:${e.key}`)).toEqual(['item:t1', 'item:s1']);

    const t2: TimelineItem = {
      itemId: 't2', runId: 'run-1', kind: 'AGENT', title: '思考过程', body: 'r2',
      status: 'COMPLETE', createdAtMs: 6_000, thinking: true, thinkingCompletedAtMs: 8_000
    };
    const multiRound = groupConversationTimelineEntries([
      t1,
      toolItem({ itemId: 's1', toolName: 'workspace.list', createdAtMs: 5_100 }),
      toolItem({ itemId: 's2', toolName: 'workspace.read', createdAtMs: 5_200 }),
      t2,
      toolItem({ itemId: 's3', toolName: 'workspace.read', createdAtMs: 8_100 }),
      toolItem({ itemId: 's4', toolName: 'workspace.search', status: 'STREAMING', createdAtMs: 8_200 })
    ], { liveTaskActive: true });
    expect(multiRound.map((e) => `${e.kind}:${e.key}`)).toEqual(['tool-group:t1', 'tool-group:s3']);
    if (multiRound[0].kind === 'tool-group' && multiRound[1].kind === 'tool-group') {
      expect(multiRound[0].autoOpen).toBe(false);
      expect(multiRound[0].summaryLabel).toBe('已完成 2 项操作 · 思考 2 次（6 秒） · 查看工作区目录、读取工作区文件');
      expect(multiRound[1].autoOpen).toBe(true);
      expect(multiRound[1].stepProgressLabel).toBe('2/2');
    }

    const reply: TimelineItem = {
      itemId: 'agent-1', runId: 'run-1', kind: 'AGENT', title: 'dda', body: '完成。',
      status: 'STREAMING', createdAtMs: 9_000
    };
    const afterReply = groupConversationTimelineEntries([
      t1,
      toolItem({ itemId: 's1', toolName: 'workspace.list', createdAtMs: 5_100 }),
      t2,
      toolItem({ itemId: 's2', toolName: 'workspace.read', createdAtMs: 8_100 }),
      reply
    ], { liveTaskActive: true });
    expect(afterReply.map((e) => `${e.kind}:${e.key}`)).toEqual(['tool-group:t1', 'item:agent-1']);
    if (afterReply[0].kind === 'tool-group') {
      expect(afterReply[0].autoOpen).toBe(false);
      expect(afterReply[0].items).toHaveLength(4);
    }

    const pureThinking = groupConversationTimelineEntries([t1, t2], { liveTaskActive: false });
    expect(pureThinking).toHaveLength(1);
    expect(pureThinking[0].kind === 'tool-group' && pureThinking[0].summaryLabel).toBe('已思考 2 次（6 秒）');
    expect(pureThinking[0].kind === 'tool-group' && pureThinking[0].autoOpen).toBe(false);
  });

  it('surfaces awaiting-approval and error counts without merging across different runIds or kernel.exec', () => {
    const s1 = toolItem({ itemId: 't1', toolName: 'workspace.read', targetPath: 'package.json', runId: 'run-a' });
    const s2 = toolItem({ itemId: 't2', toolName: 'shell.execute', commandText: 'npm test', status: 'PENDING', awaitingApproval: true, runId: 'run-a' });
    const cell = toolItem({ itemId: 'cell-1', toolName: 'kernel.exec', runId: 'run-a' });
    const nextRun1 = toolItem({ itemId: 't3', toolName: 'shell.execute', commandText: 'npm run lint', status: 'ERROR', kind: 'ERROR', runId: 'run-b' });
    const nextRun2 = toolItem({ itemId: 't4', toolName: 'workspace.read', targetPath: 'tsconfig.json', runId: 'run-b' });
    const entries = groupConversationTimelineEntries([s1, s2, cell, nextRun1, nextRun2], { liveTaskActive: false });
    expect(entries.map((e) => `${e.kind}:${e.key}`)).toEqual(['tool-group:t1', 'item:cell-1', 'tool-group:t3']);
    if (entries[0].kind === 'tool-group') {
      expect(entries[0].awaitingApproval).toBe(true);
      expect(entries[0].autoOpen).toBe(true);
      expect(entries[0].status).toBe('PENDING');
      expect(entries[0].summaryLabel).toBe('等待批准 · 执行命令 npm test');
    }
    if (entries[2].kind === 'tool-group') {
      expect(entries[2].failedCount).toBe(1);
      expect(entries[2].status).toBe('ERROR');
      expect(entries[2].summaryLabel).toContain('1 项失败');
    }
    expect(sameTimelineRenderEntry(entries[0], entries[0])).toBe(true);
    expect(sameTimelineRenderEntry(entries[0], entries[2])).toBe(false);
    expect(toolStepOutputMeta(s1)).toBe('2,047 字符');
  });

  it('keeps expected workspace misses out of the failure total', () => {
    const entries = groupConversationTimelineEntries([
      toolItem({ itemId: 't1', toolName: 'workspace.read', status: 'ERROR', failureReasonCode: 'WORKSPACE_NOT_FOUND', failureClass: 'EXPECTED_MISS' }),
      toolItem({ itemId: 't2', toolName: 'workspace.list', status: 'COMPLETE' })
    ]);
    expect(entries).toHaveLength(1);
    if (entries[0].kind !== 'tool-group') throw new Error('expected tool-group');
    expect(entries[0].failedCount).toBe(0);
    expect(entries[0].expectedMissCount).toBe(1);
    expect(entries[0].status).toBe('COMPLETE');
    expect(entries[0].summaryLabel).toContain('1 项未命中');
    expect(entries[0].summaryLabel).not.toContain('1 项失败');
  });

  it('keeps TOOL_ACTION_REQUIRES_EVIDENCE out of failure totals even when grouped', () => {
    const entries = groupConversationTimelineEntries([
      toolItem({ itemId: 't1', toolName: 'shell.execute', status: 'ERROR', failureReasonCode: 'TOOL_ACTION_REQUIRES_EVIDENCE' }),
      toolItem({ itemId: 't2', toolName: 'workspace.read', status: 'COMPLETE' })
    ]);
    expect(entries).toHaveLength(1);
    if (entries[0].kind !== 'tool-group') throw new Error('expected tool-group');
    expect(entries[0].failedCount).toBe(0);
    expect(entries[0].blockedCount).toBe(1);
    expect(entries[0].status).toBe('COMPLETE');
    expect(entries[0].summaryLabel).not.toContain('1 项失败');
  });

  it('localizes TOOL_INVALID_INPUT and TOOL_INVALID_INPUT_JSON labels cleanly', () => {
    expect(WORKSPACE_REASON_LABELS.TOOL_INVALID_INPUT).toBe('工具参数无效');
    expect(WORKSPACE_REASON_LABELS.TOOL_INVALID_INPUT_JSON).toBe('工具参数不是合法 JSON');
  });

  it('extracts and surfaces network request targets in timeline badges and group summaries', () => {
    expect(networkTargetForToolEvent('network.request', {
      scheme: 'https',
      host: 'api.example.com',
      port: 8443,
      method: 'POST',
      path: '/v1/items?limit=10'
    })).toEqual({
      target: 'POST https://api.example.com:8443/v1/items?limit=10',
      display: 'POST https://api.example.com:8443/v1/items?limit=10'
    });
    expect(networkTargetForToolEvent('web.fetch', { url: 'https://docs.example.com/start' }).target)
      .toBe('https://docs.example.com/start');
    expect(networkTargetForToolEvent('web.search', { query: 'HarmonyOS ArkTS', engine: 'bing' }).target)
      .toBe('HarmonyOS ArkTS [bing]');
    expect(networkTargetForToolEvent('browser.interact', { browserAction: 'click e3' }).target)
      .toBe('click e3');

    const netStep = toolItem({
      itemId: 't-net',
      toolName: 'network.request',
      status: 'STREAMING',
      awaitingApproval: true,
      networkTarget: 'GET https://api.example.com/status'
    });
    expect(toolStepTargetBadge(netStep)).toBe('GET https://api.example.com/status');
    const grouped = groupConversationTimelineEntries([
      toolItem({ itemId: 't-prev', toolName: 'workspace.list' }),
      netStep
    ], { liveTaskActive: true });
    expect(grouped[0].kind).toBe('tool-group');
    if (grouped[0].kind === 'tool-group') {
      expect(grouped[0].summaryLabel).toBe('等待批准 · 发送网络请求 GET https://api.example.com/status');
    }
  });

  it('formats tool step duration alongside output character count', () => {
    expect(formatToolStepDuration(undefined)).toBe('');
    expect(formatToolStepDuration(42)).toBe('42ms');
    expect(formatToolStepDuration(2210)).toBe('2.2s');
    expect(formatToolStepDuration(125000)).toBe('2m 5s');
    expect(toolStepOutputMeta(toolItem({
      itemId: 't-dur',
      toolName: 'shell.execute',
      status: 'COMPLETE',
      body: '已完成：执行命令 · 输出 2,788 字符',
      durationMs: 2210
    }))).toBe('2.2s · 2,788 字符');
  });

  it('extracts deliverable artifact links prioritizing runnable staged output and resolving relative paths', () => {
    const body = [
      '- 命令：`npm run build:windows:full-local`（工作目录：`desktop`）',
      '- 可执行文件：`desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe`',
      '- 可直接运行目录产物：`C:\\Users\\User\\AppData\\Local\\dda\\desktop-builds\\build-1\\dda-desktop.exe`'
    ].join('\n');
    const artifacts = extractDeliverableArtifacts(body, 'C:\\Users\\User\\hmCodex-local');
    expect(artifacts).toEqual([
      {
        label: '可直接运行目录产物',
        path: 'C:\\Users\\User\\AppData\\Local\\dda\\desktop-builds\\build-1\\dda-desktop.exe',
        resolvedPath: 'C:\\Users\\User\\AppData\\Local\\dda\\desktop-builds\\build-1\\dda-desktop.exe',
        fileName: 'dda-desktop.exe'
      },
      {
        label: '可执行文件',
        path: 'desktop/src-tauri/target/x86_64-pc-windows-msvc/release/dda-desktop.exe',
        resolvedPath: 'C:\\Users\\User\\hmCodex-local\\desktop\\src-tauri\\target\\x86_64-pc-windows-msvc\\release\\dda-desktop.exe',
        fileName: 'dda-desktop.exe'
      }
    ]);
  });

  it('extracts drama deliverable artifacts from Markdown tables and promotes drama.build in collapsed summary', () => {
    const tableBody = [
      '| 产物 | 路径 | 说明 |',
      '| --- | --- | --- |',
      '| 成片 | `docs/artifacts/dda-short-drama-intro.mp4` | 1280×720, 16:9 |',
      '| 交互母带 | `docs/artifacts/dda-short-drama-intro.html` | 离线可播放 |',
      '| 字幕 | `docs/artifacts/dda-short-drama-intro.srt` | 同步时间轴 |'
    ].join('\n');
    const artifacts = extractDeliverableArtifacts(tableBody, 'C:\\Users\\User\\hmCodex-local');
    expect(artifacts.map((a) => `${a.label}:${a.fileName}`)).toEqual([
      '成片:dda-short-drama-intro.mp4',
      '交互母带:dda-short-drama-intro.html',
      '字幕:dda-short-drama-intro.srt'
    ]);

    const items: TimelineItem[] = [
      toolItem({ itemId: 's1', toolName: 'workspace.repo_overview', createdAtMs: 100 }),
      toolItem({ itemId: 's2', toolName: 'workspace.find', createdAtMs: 200 }),
      toolItem({ itemId: 's3', toolName: 'workspace.read_many', createdAtMs: 300 }),
      toolItem({ itemId: 's4', toolName: 'workspace.read', createdAtMs: 400 }),
      toolItem({ itemId: 's5', toolName: 'drama.build', targetPath: 'docs/artifacts/dda-short-drama-intro.mp4', createdAtMs: 500 })
    ];
    const grouped = groupConversationTimelineEntries(items, { liveTaskActive: false });
    expect(grouped).toHaveLength(1);
    expect(grouped[0].kind).toBe('tool-group');
    if (grouped[0].kind !== 'tool-group') throw new Error('expected tool-group');
    expect(grouped[0].summaryLabel).toContain('生成短剧视频');
  });

  it('extracts standalone solution diagram artifacts from Markdown tables and diagram.build receipts', () => {
    const tableBody = [
      '| 产物 | 路径 | 说明 |',
      '| --- | --- | --- |',
      '| 矢量方案图 | `docs/diagrams/arch.svg` | 离线纯矢量 |',
      '| 交互式预览 | `docs/diagrams/arch.html` | 可缩放高亮 |',
      '| 高清方案图 | `docs/diagrams/arch.png` | 2x Retina |'
    ].join('\n');
    const artifacts = extractDeliverableArtifacts(tableBody, 'C:\\Users\\User\\hmCodex-local');
    expect(artifacts.map((a) => `${a.label}:${a.fileName}`)).toEqual([
      '矢量方案图:arch.svg',
      '交互式预览:arch.html',
      '高清方案图:arch.png'
    ]);

    const fallbackArtifacts = extractDeliverableArtifacts(
      '已完成方案图绘制。',
      'C:\\Users\\User\\hmCodex-local',
      [{ toolName: 'diagram.build', targetPath: 'docs/diagrams/topology.svg', status: 'COMPLETE' }]
    );
    expect(fallbackArtifacts.map((a) => `${a.label}:${a.fileName}`)).toEqual([
      '矢量方案图:topology.svg',
      '交互式预览:topology.html'
    ]);
  });
});
