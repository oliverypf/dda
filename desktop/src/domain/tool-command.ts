import type { TimelineItem, ToolOutcomeClass } from './models';

const PROCESS_COMMAND_TOOLS = new Set(['shell.execute', 'test.execute']);

const EXPECTED_MISS_CODES = new Set([
  'WORKSPACE_NOT_FOUND',
  'WORKSPACE_NOT_DIRECTORY',
  'WORKSPACE_PATH_NOT_FOUND',
  'WORKSPACE_PATH_INVALID',
  'WORKSPACE_INVALID_PATH',
  'WORKSPACE_PATH_FORBIDDEN',
  'WORKSPACE_EXCLUDED_PATH',
  'WORKSPACE_BINARY_FILE',
  'WORKSPACE_FILE_TOO_LARGE',
  'WORKSPACE_READ_LIMIT',
  'EXCERPT_NOT_FOUND',
  'EXCERPT_AMBIGUOUS',
  'EXCERPT_INVALID_LOCATOR',
  'PATCH_MATCH_COUNT',
  'SEARCH_NO_MATCH',
  'TOOL_DUPLICATE_REQUEST',
  'TOOL_ACTION_REQUIRES_EVIDENCE'
]);

const DIRECT_SEARCH_COMMANDS = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'ripgrep',
  'ag',
  'ack',
  'findstr'
]);

const GIT_GLOBAL_FLAGS_WITH_VALUE = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--exec-path'
]);

const GIT_GLOBAL_BARE_FLAGS = new Set([
  '-p',
  '--paginate',
  '--no-pager',
  '--bare',
  '--no-replace-objects',
  '--literal-pathspecs',
  '--glob-pathspecs',
  '--noglob-pathspecs',
  '--icase-pathspecs',
  '--no-optional-locks',
  '--no-lazy-fetch'
]);

const normalizeCommandBasename = (rawCommand: string): string => {
  const trimmed = rawCommand.trim().replace(/^['"]+|['"]+$/gu, '');
  if (!trimmed) return '';
  const base = trimmed.split(/[\\/]/u).pop() ?? '';
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|com)$/u, '');
};

const GIT_LS_FILES_UNMATCH_LINE = /^(?:error:\s+pathspec\s+.+\s+did not match any file\(s\) known to git\.?|Did you forget to 'git add'\?)$/iu;

const isOnlyGitLsFilesUnmatchText = (text: string): boolean => {
  const lines = text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  return lines.length > 0
    && lines.some((line) => /^error:\s+pathspec\s+.+\s+did not match any file\(s\) known to git\.?$/iu.test(line))
    && lines.every((line) => GIT_LS_FILES_UNMATCH_LINE.test(line));
};

const parseGitSubcommand = (args: readonly string[]): { subcommand: string; rest: string[] } => {
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i].trim();
    if (!token) continue;
    if (GIT_GLOBAL_FLAGS_WITH_VALUE.has(token)) {
      i += 1;
      continue;
    }
    if (GIT_GLOBAL_BARE_FLAGS.has(token) || (token.startsWith('--') && token.includes('='))) {
      continue;
    }
    return { subcommand: token.toLowerCase(), rest: args.slice(i + 1).map((part) => part.trim()) };
  }
  return { subcommand: '', rest: [] };
};

/**
 * Search CLIs (`git grep`, `grep`, `rg`, `findstr`, etc.) and `git ls-files --error-unmatch`
 * exit with code 1 to report zero matches rather than an execution failure.
 */
export const isSearchCommandNoMatchEvent = (
  payload: Record<string, unknown>,
  explicitToolName?: string
): boolean => {
  const toolName = explicitToolName
    ?? (typeof payload.toolName === 'string' ? payload.toolName : typeof payload.name === 'string' ? payload.name : undefined);
  if (toolName !== undefined && toolName !== 'shell.execute') return false;
  if (payload.exitCode !== 1 || payload.timedOut === true || payload.aborted === true) return false;
  const rawCommand = typeof payload.command === 'string' ? payload.command.trim() : '';
  if (!rawCommand) return false;
  const argList = Array.isArray(payload.args)
    ? payload.args.filter((part): part is string => typeof part === 'string')
    : [];
  let exeToken = rawCommand;
  let effectiveArgs = argList;
  if (argList.length === 0 && /\s/u.test(rawCommand)) {
    const parts = rawCommand.split(/\s+/u).filter(Boolean);
    exeToken = parts[0] ?? '';
    effectiveArgs = parts.slice(1);
  }
  const base = normalizeCommandBasename(exeToken);
  if (!base) return false;
  const stderrTrim = typeof payload.stderr === 'string' ? payload.stderr.trim() : '';
  const tailTrim = typeof payload.outputTail === 'string' ? payload.outputTail.trim() : '';
  if (base === 'git') {
    const { subcommand, rest } = parseGitSubcommand(effectiveArgs);
    if (subcommand === 'ls-files' && rest.includes('--error-unmatch')) {
      const errorText = stderrTrim || tailTrim;
      return !errorText || isOnlyGitLsFilesUnmatchText(errorText);
    }
    if (subcommand === 'grep') {
      return !stderrTrim && !tailTrim;
    }
    return false;
  }
  if (stderrTrim.length > 0 || tailTrim.length > 0) return false;
  return DIRECT_SEARCH_COMMANDS.has(base);
};

const BLOCKED_CODES = new Set([
  'WORKSPACE_SENSITIVE_PATH',
  'SAFETY_PROTECTED_PATH',
  'SAFETY_WORKSPACE_PATH_FORBIDDEN',
  'APPROVAL_DENIED',
  'APPROVAL_EXPIRED',
  'TOOL_NOT_ALLOWED_IN_MODE',
  'TOOL_ACTION_BLOCKED_BY_POLICY',
  'TOOL_ACTION_BLOCKED_BY_JEV'
]);

export const formatPatchMatchCountReason = (
  payload: Record<string, unknown>,
  rawMessage = ''
): string => {
  const trimmed = rawMessage.trim();
  const payloadMatchCount = typeof payload.matchCount === 'number' && Number.isInteger(payload.matchCount) && payload.matchCount >= 0
    ? payload.matchCount
    : undefined;
  const parsedMatchCount = payloadMatchCount
    ?? (/^\d+$/u.test(trimmed) ? Number(trimmed) : undefined)
    ?? (() => {
      const m = trimmed.match(/(?:found|matched)\s+(\d+)/iu);
      return m ? Number(m[1]) : undefined;
    })();
  const payloadExpectedCount = typeof payload.expectedCount === 'number' && Number.isInteger(payload.expectedCount) && payload.expectedCount >= 1
    ? payload.expectedCount
    : undefined;
  const expectedCount = payloadExpectedCount
    ?? (() => {
      const m = trimmed.match(/expected\s+(\d+)/iu);
      return m ? Number(m[1]) : 1;
    })();
  const payloadLines = Array.isArray(payload.matchLines)
    ? payload.matchLines.filter((line): line is number => typeof line === 'number' && Number.isInteger(line) && line > 0)
    : [];
  const parsedLines = payloadLines.length > 0
    ? payloadLines
    : (() => {
        const m = trimmed.match(/(?:Matched lines:|lines)\s+([\d,\s]+)/iu);
        if (!m) return [];
        return m[1].split(',').map((part) => Number(part.trim())).filter((n) => Number.isInteger(n) && n > 0);
      })();
  const lineSuffix = parsedLines.length > 0 ? `（第 ${parsedLines.slice(0, 6).join('、')} 行）` : '';
  const lineEndingMismatch = payload.lineEndingMismatch === true || /line ending/iu.test(trimmed);
  if (parsedMatchCount === 0) {
    return lineEndingMismatch
      ? '当前文件中未找到待替换片段（可能是换行符 CRLF/LF 不一致）'
      : '当前文件中未找到待替换片段';
  }
  if (parsedMatchCount !== undefined && parsedMatchCount > expectedCount) {
    return `待替换片段在文件中匹配到 ${parsedMatchCount} 处${lineSuffix}，无法唯一定位（期望 ${expectedCount} 处）`;
  }
  if (parsedMatchCount !== undefined && parsedMatchCount !== expectedCount) {
    return `待替换片段实际匹配 ${parsedMatchCount} 处${lineSuffix}（期望 ${expectedCount} 处）`;
  }
  return '补丁没有对上当前文件内容';
};

export const toolOutcomeClassForEvent = (payload: Record<string, unknown>): ToolOutcomeClass | undefined => {
  const explicit = typeof payload.outcomeClass === 'string' ? payload.outcomeClass.toUpperCase() : '';
  if (explicit === 'EXPECTED_MISS' || explicit === 'BLOCKED' || explicit === 'HARD_FAILURE') return explicit;
  const failed = payload.ok === false || String(payload.status ?? '').toUpperCase() === 'FAILED';
  if (!failed) return undefined;
  const code = typeof payload.errorCode === 'string' ? payload.errorCode.toUpperCase() : '';
  if (payload.effectApplied === true) return 'HARD_FAILURE';
  if (payload.invocationAttempted === false || BLOCKED_CODES.has(code) || code.startsWith('SAFETY_') || code.startsWith('APPROVAL_')) {
    return 'BLOCKED';
  }
  if (EXPECTED_MISS_CODES.has(code) || code.startsWith('EXCERPT_')) return 'EXPECTED_MISS';
  if ((!code || code === 'EXECUTOR_RESULT_FAILED') && isSearchCommandNoMatchEvent(payload)) {
    return 'EXPECTED_MISS';
  }
  return 'HARD_FAILURE';
};

const toolOutcomeClassForItem = (item: TimelineItem): ToolOutcomeClass | undefined => {
  if (item.failureClass) return item.failureClass;
  if (item.status !== 'ERROR') return undefined;
  return toolOutcomeClassForEvent({
    ok: false,
    errorCode: item.failureReasonCode,
    invocationAttempted: item.failureReasonCode !== 'TOOL_ACTION_REQUIRES_EVIDENCE'
  });
};

export const normalizeToolDisplayKey = (value: unknown): string => {
  const raw = typeof value === 'string' ? value.toLowerCase() : '';
  return raw.startsWith('kernel.') ? raw.slice('kernel.'.length).replaceAll('_', '.') : raw;
};

export const TOOL_ACTION_LABELS: Record<string, string> = {
  'workspace.list': '查看工作区目录',
  'workspace.read': '读取工作区文件',
  'workspace.read_many': '批量读取工作区文件',
  'workspace.grep': '搜索工作区内容',
  'workspace.find': '查找工作区文件',
  'workspace.focus': '定位源码片段',
  'workspace.inspect_binary': '检查二进制文件',
  'workspace.git_log': '查看 Git 历史',
  'workspace.repo_overview': '查看仓库结构概览',
  'workspace.snapshot': '记录工作区快照',
  'shell.execute': '执行命令',
  'file.read': '读取文件',
  'file.write': '写入文件',
  'file.patch': '修改文件',
  'file.diff': '查看文件差异',
  'test.execute': '运行测试',
  'network.request': '发送网络请求',
  'web.search': '搜索网页',
  'web.fetch': '读取网页',
  'browser.open': '打开网页',
  'browser.interact': '交互操作网页',
  'memory.search': '搜索记忆',
  'memory.write': '保存记忆',
  'presentation.build': '生成演示文稿',
  'presentation.patch': '局部微调演示文稿',
  'presentation.visual_review': '视觉审校演示文稿',
  'presentation.inspect_style': '提取演示文稿样式',
  'drama.build': '生成短剧视频',
  'drama.patch': '局部微调短剧',
  'skill.list': '查看技能列表',
  'skill.get': '读取技能详情',
  'skill.create': '创建技能',
  'skill.update': '更新技能',
  'skill.delete': '删除技能',
  'subagent.run_parallel': '并行子代理',
  'subagent.wait': '等待子代理',
  'subagent.followup': '追问子代理',
  'subagent.interrupt': '中断子代理',
  'subagent.integrate': '合并子代理结果',
  'council.convene': '召集专家团会诊',
  'council.read_transcript': '查阅专家团记录',
  'council.list': '查看专家团列表',
  'council.get': '读取专家团详情',
  'council.create': '创建专家团',
  'council.update': '更新专家团',
  'council.delete': '删除专家团',
  'kernel.exec': '代码 cell',
  'user.clarify': '询问你'
};

export const toolActionLabel = (value: unknown): string | undefined =>
  TOOL_ACTION_LABELS[normalizeToolDisplayKey(value)];

const formatCommandArgForDisplay = (arg: string): string => {
  if (arg === '') return '""';
  if (!/\s/u.test(arg)) return arg;
  if (!arg.includes('"')) return `"${arg}"`;
  if (!arg.includes("'")) return `'${arg}'`;
  return `"${arg.replace(/([\\"])/gu, '\\$1')}"`;
};

/**
 * Display command line for process tools, e.g. `npm run build -- --watch`.
 * `commandLine` keeps the full bounded text for tooltips/details;
 * `display` is truncated for inline timeline copy.
 */
export const commandLineForToolEvent = (
  name: string,
  payload: Record<string, unknown>,
  displayLimit = 200
): { commandLine: string; display: string } => {
  if (!PROCESS_COMMAND_TOOLS.has(name)) return { commandLine: '', display: '' };
  const command = typeof payload.command === 'string' ? payload.command.trim() : '';
  if (!command) return { commandLine: '', display: '' };
  const args = Array.isArray(payload.args)
    ? payload.args.filter((part): part is string => typeof part === 'string')
    : [];
  const commandLine = [command, ...args.map(formatCommandArgForDisplay)].join(' ').trim();
  const display = commandLine.length > displayLimit
    ? `${commandLine.slice(0, displayLimit)}…`
    : commandLine;
  return { commandLine, display };
};

/** Concise process failure summary (test counts / error codes / first error line). */
export const failureSummaryForToolEvent = (
  payload: Record<string, unknown>,
  limit = 280
): string => (typeof payload.failureSummary === 'string' ? payload.failureSummary.trim().slice(0, limit) : '');

/** Actionable CLI diagnostic hint attached to a failed process tool event. */
export const diagnosticHintForToolEvent = (
  payload: Record<string, unknown>,
  limit = 280
): string => (typeof payload.diagnosticHint === 'string' ? payload.diagnosticHint.trim().slice(0, limit) : '');

/**
 * Suppress generic English executor boilerplate when the UI already displays
 * the localized error label (`命令未成功完成。`) and structured exit code (`退出码 N`).
 */
export const isRedundantProcessFailureMessage = (
  message: string,
  exitCode?: number | null
): boolean => exitCode !== undefined && /^The process returned an unsuccessful result \(exit code (?:\d+|unknown)\)\.?$/iu.test(message.trim());

/** Bounded process output tail shown under the failure message. */
export const outputTailForToolEvent = (
  payload: Record<string, unknown>,
  limit = 800
): string => (typeof payload.outputTail === 'string' ? payload.outputTail.slice(0, limit) : '');

/**
 * Decide whether a failed process step's raw `outputTail` should be folded into
 * a `<details>` block instead of expanding inline:
 * - Always fold when a structured `failureSummary` is already shown.
 * - Inside a `tool-group` list, fold multi-line (> 4 lines) or long (> 220 chars)
 *   output so a single failed command cannot overflow the group's scroll viewport
 *   and clip surrounding steps.
 * - On standalone rows, fold very long output (> 8 lines or > 400 chars).
 */
export const processOutputDisclosure = (
  outputTail: string | undefined,
  options: { hasSummary?: boolean; grouped?: boolean } = {}
): { collapse: boolean; summaryLabel: string; lineCount: number } => {
  const text = typeof outputTail === 'string' ? outputTail : '';
  if (!text) return { collapse: false, summaryLabel: '', lineCount: 0 };
  const lineCount = text.replace(/\r\n/gu, '\n').split('\n').length;
  if (options.hasSummary) {
    return { collapse: true, summaryLabel: '查看原始输出尾部', lineCount };
  }
  const shouldFold = options.grouped
    ? (lineCount > 4 || text.length > 220)
    : (lineCount > 8 || text.length > 400);
  if (!shouldFold) {
    return { collapse: false, summaryLabel: '', lineCount };
  }
  return {
    collapse: true,
    summaryLabel: lineCount > 1 ? `查看输出详情（${lineCount} 行）` : '查看输出详情',
    lineCount
  };
};

/** Exit code carried on a process tool event, or null when the process ended without one. */
export const exitCodeForToolEvent = (payload: Record<string, unknown>): number | null | undefined => {
  if (Number.isInteger(payload.exitCode)) return payload.exitCode as number;
  if (payload.exitCode === null) return null;
  return undefined;
};

/** Chinese exit-code line for a failed process. Empty when the event has no exit code field. */
export const exitCodeLabelForToolEvent = (payload: Record<string, unknown>): string => {
  const code = exitCodeForToolEvent(payload);
  if (code === undefined) return '';
  return code === null ? '退出码未知' : `退出码 ${code}`;
};

/** Structured workspace path from a tool payload (used for the card target badge). */
export const pathForToolEvent = (
  payload: Record<string, unknown>,
  limit = 512
): string => (typeof payload.path === 'string' ? payload.path.slice(0, limit) : '');

/** Truncated badge text for a structured path (middle-truncated like the command chip). */
export const pathBadgeText = (path: string, limit = 60): string =>
  path.length > limit ? `${path.slice(0, limit)}...` : path;

/**
 * Localized reasons for workspace path failures. Kept in the domain so the
 * copy is testable without importing the main entrypoint.
 */
export const WORKSPACE_REASON_LABELS: Record<string, string> = {
  WORKSPACE_NOT_FOUND: '工作区中未找到该路径，请先查看目录并使用实际相对路径。',
  WORKSPACE_PATH_FORBIDDEN: '该路径不在已授权的工作区内，请使用工作区中的相对路径。',
  WORKSPACE_INVALID_PATH: '路径无效，请使用不含 .. 或绝对地址的工作区相对路径。',
  WORKSPACE_EXCLUDED_PATH: '该路径已被工作区配置排除，请选择其他路径。',
  SAFETY_COMMAND_INVALID: '执行参数超出允许范围，请检查超时或输出大小限制。',
  SEARCH_NO_MATCH: '未找到匹配内容。',
  TEST_CHECK_FAILED: '测试未通过，请查看输出中的失败项目。',
  EXECUTOR_RESULT_FAILED: '命令未成功完成。',
  NETWORK_HTTP_STATUS: '网站返回了失败的 HTTP 状态。',
  TOOL_INVALID_INPUT: '工具参数无效',
  TOOL_INVALID_INPUT_JSON: '工具参数不是合法 JSON'
};

/** Compact target chip text for a tool step (command line or workspace path). */
export const toolStepTargetBadge = (
  item: Pick<TimelineItem, 'toolName' | 'commandText' | 'targetPath'>,
  limit = 60
): string => {
  if (item.commandText) {
    const cmd = item.commandText.split('\n')[0].trim();
    return cmd.length > limit ? `${cmd.slice(0, limit)}...` : cmd;
  }
  if (item.targetPath) return pathBadgeText(item.targetPath, limit);
  if (normalizeToolDisplayKey(item.toolName) === 'workspace.list') return '.';
  return '';
};

/** Extract compact output size hint (e.g. `2,047 字符`) from a completed tool body. */
export const toolStepOutputMeta = (item: Pick<TimelineItem, 'status' | 'body' | 'truncated'>): string => {
  if (item.status !== 'COMPLETE') return '';
  const charsMatch = /输出\s*([\d,]+)\s*字符/u.exec(item.body ?? '');
  const parts: string[] = [];
  if (charsMatch) parts.push(`${charsMatch[1]} 字符`);
  if (item.truncated) parts.push('已截断');
  return parts.join(' · ');
};

/** Consecutive non-cell tool steps participate in Codex-style collapsible groups. */
export const isCollapsibleToolStep = (
  item: Pick<TimelineItem, 'thinking' | 'toolName'>
): boolean => !item.thinking && Boolean(item.toolName) && item.toolName !== 'kernel.exec';

export type TimelineRenderEntry =
  | { kind: 'item'; key: string; item: TimelineItem }
  | {
      kind: 'tool-group';
      key: string;
      items: TimelineItem[];
      status: TimelineItem['status'];
      autoOpen: boolean;
      summaryLabel: string;
      stepProgressLabel?: string;
      failedCount: number;
      expectedMissCount: number;
      blockedCount: number;
      completedCount: number;
      awaitingApproval: boolean;
      latestAtMs: number;
    };

export const sameTimelineRenderEntry = (
  left: TimelineRenderEntry | undefined,
  right: TimelineRenderEntry | undefined
): boolean => {
  if (!left || !right || left.kind !== right.kind || left.key !== right.key) return false;
  if (left.kind === 'item' && right.kind === 'item') return left.item === right.item;
  if (left.kind === 'tool-group' && right.kind === 'tool-group') {
    if (left.autoOpen !== right.autoOpen || left.status !== right.status || left.items.length !== right.items.length) {
      return false;
    }
    for (let index = 0; index < left.items.length; index += 1) {
      if (left.items[index] !== right.items[index]) return false;
    }
    return true;
  }
  return false;
};

const summarizeCompletedBreakdown = (
  items: readonly TimelineItem[],
  resolveLabel: (toolName: string) => string
): string => {
  const counts = new Map<string, number>();
  for (const item of items) {
    const label = resolveLabel(item.toolName ?? 'tool');
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const entries = [...counts.entries()];
  const head = entries.slice(0, 3).map(([label, count]) => (count > 1 ? `${label} ×${count}` : label));
  return entries.length > 3 ? `${head.join('、')} 等` : head.join('、');
};

/**
 * Group consecutive tool/command timeline items into Codex-style execution runs:
 * - A single isolated tool step renders directly as a compact row (`kind: 'item'`).
 * - Two or more consecutive tool steps in the same run merge into a `tool-group`
 *   using the first step's `itemId` as a stable DOM key:
 *   - While any step is running/pending or the group sits at the tail of an active
 *     live run, `autoOpen` stays `true` so steps stream in one by one without flicker.
 *   - Once subsequent conversation content arrives or the run ends (and in history),
 *     `autoOpen` turns `false` so multiple steps fold into one compact summary bar.
 */
export const groupConversationTimelineEntries = (
  items: readonly TimelineItem[],
  options: { liveTaskActive?: boolean; labelForTool?: (toolName: string) => string } = {}
): TimelineRenderEntry[] => {
  const resolveLabel = (toolName: string): string =>
    options.labelForTool?.(toolName) ?? toolActionLabel(toolName) ?? toolName;
  const entries: TimelineRenderEntry[] = [];
  let index = 0;
  while (index < items.length) {
    const current = items[index];
    if (!isCollapsibleToolStep(current)) {
      entries.push({ kind: 'item', key: current.itemId, item: current });
      index += 1;
      continue;
    }
    let end = index + 1;
    while (
      end < items.length
      && isCollapsibleToolStep(items[end])
      && (items[end].runId ?? '') === (current.runId ?? '')
    ) {
      end += 1;
    }
    const slice = items.slice(index, end);
    if (slice.length === 1) {
      entries.push({ kind: 'item', key: current.itemId, item: current });
      index = end;
      continue;
    }
    const isTrailing = end === items.length;
    let activeIndex = -1;
    for (let i = slice.length - 1; i >= 0; i -= 1) {
      if (slice[i].status === 'STREAMING' || slice[i].status === 'PENDING') {
        activeIndex = i;
        break;
      }
    }
    const activeItem = activeIndex >= 0 ? slice[activeIndex] : undefined;
    const waitingItem = slice.find(
      (step) => (step.status === 'STREAMING' || step.status === 'PENDING') && Boolean(step.awaitingApproval)
    );
    const awaitingApproval = Boolean(waitingItem);
    const failedCount = slice.filter((step) => toolOutcomeClassForItem(step) === 'HARD_FAILURE').length;
    const expectedMissCount = slice.filter((step) => toolOutcomeClassForItem(step) === 'EXPECTED_MISS').length;
    const blockedCount = slice.filter((step) => toolOutcomeClassForItem(step) === 'BLOCKED').length;
    const completedCount = slice.filter((step) => step.status === 'COMPLETE').length;
    const status: TimelineItem['status'] = awaitingApproval
      ? 'PENDING'
      : activeItem
        ? 'STREAMING'
        : failedCount > 0
          ? 'ERROR'
          : 'COMPLETE';
    const autoOpen = Boolean(activeItem) || Boolean(options.liveTaskActive && isTrailing);
    let summaryLabel: string;
    let stepProgressLabel: string | undefined;
    if (waitingItem) {
      const label = resolveLabel(waitingItem.toolName ?? 'tool');
      const target = toolStepTargetBadge(waitingItem, 42);
      summaryLabel = `等待批准 · ${label}${target ? ` ${target}` : ''}`;
      stepProgressLabel = `${completedCount}/${slice.length}`;
    } else if (activeItem) {
      const label = resolveLabel(activeItem.toolName ?? 'tool');
      const target = toolStepTargetBadge(activeItem, 42);
      const runningLabel = label.startsWith('正在') ? label : `正在${label}`;
      summaryLabel = `${runningLabel}${target ? ` ${target}` : ''}`;
      stepProgressLabel = `${activeIndex + 1}/${slice.length}`;
    } else {
      const breakdown = summarizeCompletedBreakdown(slice, resolveLabel);
      const outcomeNotes = [
        failedCount > 0 ? `${failedCount} 项失败` : '',
        expectedMissCount > 0 ? `${expectedMissCount} 项未命中` : '',
        blockedCount > 0 ? `${blockedCount} 项已拦截` : ''
      ].filter(Boolean).join('、');
      summaryLabel = outcomeNotes
        ? `已执行 ${slice.length} 项操作（${outcomeNotes}）${breakdown ? ` · ${breakdown}` : ''}`
        : `已完成 ${slice.length} 项操作${breakdown ? ` · ${breakdown}` : ''}`;
    }
    entries.push({
      kind: 'tool-group',
      key: slice[0].itemId,
      items: slice,
      status,
      autoOpen,
      summaryLabel,
      ...(stepProgressLabel ? { stepProgressLabel } : {}),
      failedCount,
      expectedMissCount,
      blockedCount,
      completedCount,
      awaitingApproval,
      latestAtMs: slice[slice.length - 1].createdAtMs
    });
    index = end;
  }
  return entries;
};
