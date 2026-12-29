import type { TimelineItem, ToolOutcomeClass } from './models';

const PROCESS_COMMAND_TOOLS = new Set(['shell.execute', 'test.execute']);
const NETWORK_REQUEST_TOOLS = new Set(['network.request', 'web.fetch', 'web.search', 'browser.open', 'browser.interact']);

export const isNetworkToolName = (value: unknown): boolean => {
  const key = normalizeToolDisplayKey(value);
  return NETWORK_REQUEST_TOOLS.has(key) || key.startsWith('mcp.') || key.startsWith('connector.');
};

const EXPECTED_MISS_CODES = new Set([
  'WORKSPACE_NOT_FOUND',
  'WORKSPACE_NOT_DIRECTORY',
  'WORKSPACE_PATH_NOT_FOUND',
  'SAFETY_WORKSPACE_NOT_FOUND',
  'SAFETY_WORKSPACE_PARENT_NOT_FOUND',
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
  'TOOL_ACTION_REQUIRES_EVIDENCE',
  'PRESENTATION_ZONE_NOT_FOUND',
  'PRESENTATION_PATCH_INVALID',
  'PRESENTATION_SPEC_INVALID',
  'DIAGRAM_PATCH_INVALID',
  'DIAGRAM_SPEC_INVALID',
  'DRAMA_PATCH_INVALID',
  'DRAMA_SPEC_INVALID'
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
  if (payload.invocationAttempted === false || BLOCKED_CODES.has(code) || code.startsWith('APPROVAL_')) {
    return 'BLOCKED';
  }
  if (EXPECTED_MISS_CODES.has(code) || code.startsWith('EXCERPT_')) return 'EXPECTED_MISS';
  if (code.startsWith('SAFETY_')) return 'BLOCKED';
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
  'workspace.outline': '提取代码结构大纲',
  'workspace.symbols': '检索代码符号',
  'workspace.focus': '定位源码片段',
  'workspace.inspect_binary': '检查二进制文件',
  'workspace.git_log': '查看 Git 历史',
  'workspace.git_diff': '查看 Git 代码差异',
  'workspace.repo_overview': '查看仓库结构概览',
  'workspace.impact': '分析代码引用与影响面',
  'workspace.snapshot': '记录工作区快照',
  'task.plan': '更新开发计划',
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
  'memory.list': '查看记忆列表',
  'memory.get': '读取知识条目',
  'memory.write': '保存记忆',
  'memory.update': '更新记忆',
  'memory.retract': '停用记忆',
  'presentation.plan_storyline': '推演方案大纲',
  'presentation.build': '生成演示文稿',
  'presentation.patch': '局部微调演示文稿',
  'presentation.inspect': '查看演示文稿细节',
  'presentation.content_review': '内容红军评审演示文稿',
  'presentation.visual_review': '视觉审校演示文稿',
  'presentation.inspect_style': '提取演示文稿样式',
  'presentation.inspect_sketch': '解析草图结构',
  'diagram.build': '生成方案图',
  'diagram.patch': '局部微调方案图',
  'diagram.inspect': '查看方案图结构',
  'diagram.visual_review': '视觉审校方案图',
  'drama.inspect': '查看短剧分镜结构',
  'drama.plan_script': '推演短剧分幕剧本',
  'drama.character_bible': '查阅短剧角色档案',
  'drama.build': '生成短剧视频',
  'drama.patch': '局部微调短剧',
  'drama.script_review': '主编审校短剧台词',
  'drama.visual_review': '视觉审校人物一致性',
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
  'subagent.status': '查看子代理状态',
  'subagent.define_role': '定义子代理角色',
  'council.convene': '召集专家团会诊',
  'council.read_transcript': '查阅专家团记录',
  'council.list': '查看专家团列表',
  'council.get': '读取专家团详情',
  'council.create': '创建专家团',
  'council.update': '更新专家团',
  'council.delete': '删除专家团',
  'schedule.list': '查看定时任务',
  'schedule.get': '读取定时任务详情',
  'schedule.create': '创建定时任务',
  'schedule.update': '更新定时任务',
  'schedule.delete': '删除定时任务',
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

const networkUrlFromPayload = (payload: Record<string, unknown>, limit = 2048): string => {
  if (typeof payload.url === 'string' && payload.url.trim()) return payload.url.trim().slice(0, limit);
  const host = typeof payload.host === 'string' ? payload.host.trim() : '';
  if (!host) return '';
  const scheme = typeof payload.scheme === 'string' && payload.scheme.trim() ? payload.scheme.trim() : 'https';
  const port = typeof payload.port === 'number' && Number.isInteger(payload.port) && payload.port >= 1 && payload.port <= 65535
    ? `:${payload.port}`
    : '';
  const rawPath = typeof payload.path === 'string' && payload.path.trim() ? payload.path.trim() : '';
  const normalizedPath = rawPath ? (rawPath.startsWith('/') ? rawPath : `/${rawPath}`) : '';
  return `${scheme}://${host}${port}${normalizedPath}`.slice(0, limit);
};

/**
 * Display target for network/web/browser tools, e.g. `GET https://example.com/api`,
 * search query text for `web.search`, URL for `web.fetch`/`browser.open`, or action for `browser.interact`.
 */
export const networkTargetForToolEvent = (
  name: string,
  payload: Record<string, unknown>,
  displayLimit = 200
): { target: string; display: string } => {
  const key = normalizeToolDisplayKey(name);
  if (!NETWORK_REQUEST_TOOLS.has(key)) return { target: '', display: '' };
  let target = '';
  if (key === 'web.search') {
    const query = typeof payload.query === 'string' ? payload.query.trim() : '';
    const engine = typeof payload.engine === 'string' ? payload.engine.trim() : '';
    if (query) {
      target = engine ? `${query} [${engine}]` : query;
    } else {
      target = networkUrlFromPayload(payload);
    }
  } else if (key === 'browser.interact') {
    const action = typeof payload.browserAction === 'string' ? payload.browserAction.trim() : '';
    target = action || networkUrlFromPayload(payload);
  } else if (key === 'web.fetch' || key === 'browser.open') {
    target = networkUrlFromPayload(payload);
  } else if (key === 'network.request') {
    const url = networkUrlFromPayload(payload);
    if (url) {
      const method = typeof payload.method === 'string' && payload.method.trim()
        ? payload.method.trim().toUpperCase()
        : 'GET';
      target = `${method} ${url}`;
    }
  }
  if (!target) return { target: '', display: '' };
  const display = target.length > displayLimit ? `${target.slice(0, displayLimit)}…` : target;
  return { target, display };
};

/** Truncated badge text for a structured path (middle-truncated like the command chip). */
export const pathBadgeText = (path: string, limit = 60): string =>
  path.length > limit ? `${path.slice(0, limit)}...` : path;

/**
 * Localized reasons for workspace path failures. Kept in the domain so the
 * copy is testable without importing the main entrypoint.
 */
export const WORKSPACE_REASON_LABELS: Record<string, string> = {
  WORKSPACE_CLAIM_FAILED: '工作区准备失败（目录不可访问、被并发任务占用或 worktree 创建失败）。',
  PROJECT_BINDING_REQUIRED: '当前会话未绑定项目，无法直接执行项目编译或 Git 提交。请先选择或打开目标项目后再发起任务。',
  WORKSPACE_OCCUPIED: '工作区正被其他并发任务占用。',
  WORKSPACE_CLAIM_TIMEOUT: '工作区准备超时，请稍后重试。',
  WORKSPACE_HOST_UNAVAILABLE: '桌面工作区宿主连接已关闭，请重新发起任务。',
  WORKSPACE_NOT_FOUND: '工作区中未找到该路径，请先查看目录并使用实际相对路径。',
  SAFETY_WORKSPACE_NOT_FOUND: '工作区中未找到该路径，请先查看目录并使用实际相对路径。',
  SAFETY_WORKSPACE_PARENT_NOT_FOUND: '目标文件的上级目录不存在，请先确认目录路径。',
  WORKSPACE_PATH_FORBIDDEN: '该路径不在已授权的工作区内，请使用工作区中的相对路径。',
  SAFETY_WORKSPACE_PATH_FORBIDDEN: '该路径不在已授权的工作区内，已禁止访问。',
  SAFETY_PROTECTED_PATH: '该路径属于受保护的系统或运行时目录，已禁止访问。',
  SAFETY_WORKSPACE_SENSITIVE_PATH: '该路径属于敏感凭证文件，已禁止访问。',
  SAFETY_WORKSPACE_GIT_METADATA: '不允许直接访问 .git 元数据目录。',
  SAFETY_WORKSPACE_LINK_FORBIDDEN: '不允许跨越符号链接访问该路径。',
  SAFETY_PATH_INVALID: '路径格式无效。',
  SAFETY_PATH_REQUIRED: '缺少目标路径参数。',
  WORKSPACE_INVALID_PATH: '路径无效，请使用不含 .. 或绝对地址的工作区相对路径。',
  WORKSPACE_EXCLUDED_PATH: '该路径已被工作区配置排除，请选择其他路径。',
  SAFETY_COMMAND_INVALID: '执行参数超出允许范围，请检查超时或输出大小限制。',
  SEARCH_NO_MATCH: '未找到匹配内容。',
  TEST_CHECK_FAILED: '测试未通过，请查看输出中的失败项目。',
  EXECUTOR_RESULT_FAILED: '命令未成功完成。',
  NETWORK_HTTP_STATUS: '网站返回了失败的 HTTP 状态。',
  TOOL_INVALID_INPUT: '工具参数无效',
  TOOL_INVALID_INPUT_JSON: '工具参数不是合法 JSON',
  PRESENTATION_ZONE_NOT_FOUND: '复合版式分区（zoneId）不存在，请先检查页面可用分区列表。',
  PRESENTATION_PATCH_INVALID: '演示文稿局部修改参数无效，请核对页面索引、节点/边标识与补丁字段。',
  PRESENTATION_SPEC_INVALID: '演示文稿规格校验未通过，请补齐必填字段并检查版式参数。',
  DIAGRAM_PATCH_INVALID: '方案图局部修改参数无效，请核对操作类型与补丁字段。',
  DIAGRAM_SPEC_INVALID: '方案图规格校验未通过，请核对图类型与必填字段。',
  DRAMA_PATCH_INVALID: '短剧局部修改参数无效，请核对场景/节拍/角色标识与补丁字段。',
  DRAMA_SPEC_INVALID: '短剧规格校验未通过，请补齐必填字段并检查脚本结构。',
  SCHEDULE_TIMEZONE_INVALID: '定时任务时区无效，请使用合法的 IANA 时区名称（如 Asia/Shanghai 或 UTC）。'
};

/** Compact target chip text for a tool step (command line, network target, or workspace path). */
export const toolStepTargetBadge = (
  item: Pick<TimelineItem, 'toolName' | 'commandText' | 'networkTarget' | 'targetPath'>,
  limit = 60
): string => {
  if (item.commandText) {
    const cmd = item.commandText.split('\n')[0].trim();
    return cmd.length > limit ? `${cmd.slice(0, limit)}...` : cmd;
  }
  if (item.networkTarget) return pathBadgeText(item.networkTarget, limit);
  if (item.targetPath) return pathBadgeText(item.targetPath, limit);
  if (normalizeToolDisplayKey(item.toolName) === 'workspace.list') return '.';
  return '';
};

/** Format a tool duration in milliseconds into a compact label (e.g. `2.2s`, `1m 12s`). */
export const formatToolStepDuration = (durationMs?: number): string => {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return '';
  if (durationMs < 100) return `${Math.round(durationMs)}ms`;
  if (durationMs < 60_000) return `${(durationMs / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
};

/** Extract compact duration and output size hint (e.g. `2.2s · 2,047 字符`) from a completed tool item. */
export const toolStepOutputMeta = (
  item: Pick<TimelineItem, 'status' | 'body' | 'truncated' | 'durationMs'>
): string => {
  if (item.status !== 'COMPLETE') return '';
  const durationText = formatToolStepDuration(item.durationMs);
  const charsMatch = /输出\s*([\d,]+)\s*字符/u.exec(item.body ?? '');
  const parts: string[] = [];
  if (durationText) parts.push(durationText);
  if (charsMatch) parts.push(`${charsMatch[1]} 字符`);
  if (item.truncated) parts.push('已截断');
  return parts.join(' · ');
};

export interface DeliverableArtifactLink {
  label: string;
  path: string;
  resolvedPath: string;
  fileName: string;
}

const DELIVERABLE_LABELS = '可直接运行目录产物|安装包|可执行文件|构建产物|产物路径|成片|短剧视频|视频产物|交互母带|互动母版|交互式预览|交互预览|交互方案图|矢量方案图|矢量图|高清方案图|高清配图|方案图|架构图|拓扑图|流程图|时序图|演示文稿|字幕|字幕文件';
const DELIVERABLE_EXTS = 'exe|msi|zip|pptx|mp4|webm|html|htm|svg|png|srt|pdf|docx|xlsx';
const DELIVERABLE_LINE_RE = new RegExp(
  `^(?:\\s*[-*•]\\s*)?(?:\\*\\*)?(${DELIVERABLE_LABELS})(?:\\*\\*)?\\s*[:：]\\s*\`?([^\`\\r\\n]+?\\.(?:${DELIVERABLE_EXTS}))\`?\\s*$`,
  'iu'
);
const DELIVERABLE_TABLE_LABEL_RE = new RegExp(`^(?:\\*\\*)?(${DELIVERABLE_LABELS})(?:\\*\\*)?$`, 'iu');
const DELIVERABLE_TABLE_PATH_RE = new RegExp(`^\`?([^\`\\r\\n|]+?\\.(?:${DELIVERABLE_EXTS}))\`?$`, 'iu');

const resolveDeliverablePath = (rawPath: string, workspaceRoot?: string): string => {
  const trimmed = rawPath.trim();
  if (!trimmed || !workspaceRoot?.trim()) return trimmed;
  if (/^(?:[a-z]:[\\/]|\\\\|\/)/iu.test(trimmed)) return trimmed;
  const root = workspaceRoot.trim().replace(/[\\/]+$/u, '');
  const useBackslash = root.includes('\\');
  const cleanRel = trimmed.replace(/^\.[\\/]/u, '').replace(/[\\/]+/gu, useBackslash ? '\\' : '/');
  return `${root}${useBackslash ? '\\' : '/'}${cleanRel}`;
};

const artifactFileName = (value: string): string => {
  const parts = value.split(/[\\/]/u).filter(Boolean);
  return parts[parts.length - 1] ?? value;
};

/** Extract labeled build/deliverable artifact paths from an assistant reply (bullets, Markdown tables, and optional completed build tool steps). */
export const extractDeliverableArtifacts = (
  body: string,
  workspaceRoot?: string,
  runToolItems?: ReadonlyArray<Pick<TimelineItem, 'toolName' | 'targetPath' | 'status'>>
): DeliverableArtifactLink[] => {
  const found: DeliverableArtifactLink[] = [];
  const seen = new Set<string>();
  const pushArtifact = (label: string, rawPath: string): void => {
    const cleanPath = rawPath.trim();
    if (!cleanPath || cleanPath.length > 512) return;
    const resolvedPath = resolveDeliverablePath(cleanPath, workspaceRoot);
    const dedupeKey = resolvedPath.replaceAll('\\', '/').toLowerCase();
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    found.push({
      label: label.trim(),
      path: cleanPath,
      resolvedPath,
      fileName: artifactFileName(resolvedPath)
    });
  };

  if (body && typeof body === 'string') {
    for (const line of body.split(/\r?\n/u)) {
      const match = DELIVERABLE_LINE_RE.exec(line);
      if (match) {
        pushArtifact(match[1], match[2]);
        continue;
      }
      // Support Markdown GFM table rows such as: | 成片 | `docs/artifacts/demo.mp4` | 1280×720 |
      const trimmed = line.trim();
      if (trimmed.startsWith('|') && trimmed.includes('|')) {
        const cells = trimmed.replace(/^\|/u, '').replace(/\|$/u, '').split('|').map((c) => c.trim());
        if (cells.length >= 2) {
          const labelMatch = DELIVERABLE_TABLE_LABEL_RE.exec(cells[0]);
          const pathMatch = DELIVERABLE_TABLE_PATH_RE.exec(cells[1]);
          if (labelMatch && pathMatch) {
            pushArtifact(labelMatch[1], pathMatch[1]);
          }
        }
      }
    }
  }

  // Fallback to structured completed deliverable tool receipts in the same run
  if (Array.isArray(runToolItems) && found.length < 3) {
    for (const step of runToolItems) {
      if (step.status !== 'COMPLETE' || !step.targetPath) continue;
      const key = normalizeToolDisplayKey(step.toolName);
      if (key === 'drama.build' || key === 'drama.patch') {
        const lower = step.targetPath.toLowerCase();
        pushArtifact(lower.endsWith('.html') ? '交互母带' : '成片', step.targetPath);
        if (lower.endsWith('.mp4') || lower.endsWith('.webm')) {
          pushArtifact('交互母带', step.targetPath.replace(/\.(?:mp4|webm)$/iu, '.html'));
        }
      } else if (key === 'presentation.build' || key === 'presentation.patch') {
        pushArtifact('演示文稿', step.targetPath);
      } else if (key === 'diagram.build' || key === 'diagram.patch') {
        const lower = step.targetPath.toLowerCase();
        if (lower.endsWith('.html') || lower.endsWith('.htm')) {
          pushArtifact('交互式预览', step.targetPath);
        } else if (lower.endsWith('.png')) {
          pushArtifact('高清方案图', step.targetPath);
        } else {
          pushArtifact('矢量方案图', step.targetPath);
          if (lower.endsWith('.svg')) {
            pushArtifact('交互式预览', step.targetPath.replace(/\.svg$/iu, '.html'));
          }
        }
      }
    }
  }

  found.sort((a, b) => {
    const rank = (label: string): number => (
      label === '可直接运行目录产物' ? 0
        : label === '安装包' ? 1
        : label === '可执行文件' ? 2
        : (label === '成片' || label === '短剧视频' || label === '视频产物' || label === '演示文稿' || label === '矢量方案图' || label === '方案图' || label === '架构图' || label === '拓扑图' || label === '流程图' || label === '时序图' || label === '矢量图') ? 3
        : (label === '交互母带' || label === '互动母版' || label === '交互式预览' || label === '交互预览' || label === '交互方案图') ? 4
        : 5
    );
    return rank(a.label) - rank(b.label);
  });
  return found.slice(0, 4);
};

/** Consecutive non-cell tool steps participate in Codex-style collapsible groups. */
export const isCollapsibleToolStep = (
  item: Pick<TimelineItem, 'thinking' | 'toolName'>
): boolean => !item.thinking && Boolean(item.toolName) && item.toolName !== 'kernel.exec';

/** Process steps (model thinking + non-cell tool steps) share collapsible run groups. */
export const isCollapsibleProcessStep = (
  item: Pick<TimelineItem, 'thinking' | 'toolName'>
): boolean => Boolean(item.thinking) || isCollapsibleToolStep(item);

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
    if (
      left.autoOpen !== right.autoOpen
      || left.status !== right.status
      || left.summaryLabel !== right.summaryLabel
      || left.stepProgressLabel !== right.stepProgressLabel
      || left.items.length !== right.items.length
    ) {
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
  const highSignalLabels = new Set([
    '生成短剧视频',
    '局部微调短剧',
    '生成演示文稿',
    '局部微调演示文稿',
    '创建技能',
    '更新技能'
  ]);
  const visible = entries.slice(0, 3);
  if (entries.length > 3 && !visible.some(([label]) => highSignalLabels.has(label))) {
    const promoted = entries.slice(3).find(([label]) => highSignalLabels.has(label));
    if (promoted) {
      visible[2] = promoted;
    }
  }
  const head = visible.map(([label, count]) => (count > 1 ? `${label} ×${count}` : label));
  return entries.length > 3 ? `${head.join('、')} 等` : head.join('、');
};

const isProcessItemActive = (step: Pick<TimelineItem, 'status'>): boolean =>
  step.status === 'STREAMING' || step.status === 'PENDING';

const partitionProcessSlice = (
  rawSlice: TimelineItem[],
  liveTaskActive: boolean,
  isRawTrailing: boolean
): Array<{ slice: TimelineItem[]; liveTail: boolean }> => {
  if (rawSlice.length === 0) return [];
  const activeThinkingIdx = rawSlice.findIndex((step) => Boolean(step.thinking) && isProcessItemActive(step));
  if (activeThinkingIdx >= 0) {
    const result: Array<{ slice: TimelineItem[]; liveTail: boolean }> = [];
    if (activeThinkingIdx > 0) {
      result.push(...partitionProcessSlice(rawSlice.slice(0, activeThinkingIdx), false, false));
    }
    result.push({ slice: [rawSlice[activeThinkingIdx]], liveTail: true });
    if (activeThinkingIdx + 1 < rawSlice.length) {
      result.push(...partitionProcessSlice(rawSlice.slice(activeThinkingIdx + 1), liveTaskActive, isRawTrailing));
    }
    return result;
  }

  let toolBatchStart = rawSlice.length;
  while (toolBatchStart > 0 && isCollapsibleToolStep(rawSlice[toolBatchStart - 1])) {
    toolBatchStart -= 1;
  }
  const firstActiveIdx = rawSlice.findIndex(isProcessItemActive);
  const trailingToolsActive = toolBatchStart < rawSlice.length
    && ((firstActiveIdx !== -1 && firstActiveIdx >= toolBatchStart)
      || (firstActiveIdx === -1 && liveTaskActive && isRawTrailing));

  if (trailingToolsActive && toolBatchStart > 0) {
    return [
      { slice: rawSlice.slice(0, toolBatchStart), liveTail: false },
      { slice: rawSlice.slice(toolBatchStart), liveTail: true }
    ];
  }

  return [{
    slice: rawSlice,
    liveTail: firstActiveIdx !== -1 || (liveTaskActive && isRawTrailing && toolBatchStart === 0 && rawSlice.length > 0)
  }];
};

/**
 * Group consecutive process timeline items (thinking + tool steps) into Codex-style execution runs:
 * - A single isolated process step renders directly as a compact row (`kind: 'item'`).
 * - Multiple completed thinking/tool steps in the same run merge into a single collapsed
 *   `tool-group` using the first step's `itemId` as a stable DOM key, while any active
 *   streaming thinking block or active trailing tool batch stays visible at the live tail.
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
    if (!isCollapsibleProcessStep(current)) {
      entries.push({ kind: 'item', key: current.itemId, item: current });
      index += 1;
      continue;
    }
    let end = index + 1;
    while (
      end < items.length
      && isCollapsibleProcessStep(items[end])
      && (items[end].runId ?? '') === (current.runId ?? '')
    ) {
      end += 1;
    }
    const rawSlice = items.slice(index, end);
    const isRawTrailing = end === items.length;
    const subSlices = partitionProcessSlice(rawSlice, Boolean(options.liveTaskActive), isRawTrailing);

    for (const { slice, liveTail } of subSlices) {
      if (slice.length === 1) {
        entries.push({ kind: 'item', key: slice[0].itemId, item: slice[0] });
        continue;
      }
      const toolItems = slice.filter((step) => !step.thinking);
      const thinkingItems = slice.filter((step) => Boolean(step.thinking));
      let activeToolIndex = -1;
      for (let i = toolItems.length - 1; i >= 0; i -= 1) {
        if (isProcessItemActive(toolItems[i])) {
          activeToolIndex = i;
          break;
        }
      }
      const activeItem = activeToolIndex >= 0 ? toolItems[activeToolIndex] : undefined;
      const waitingItem = toolItems.find(
        (step) => isProcessItemActive(step) && Boolean(step.awaitingApproval)
      );
      const awaitingApproval = Boolean(waitingItem);
      const failedCount = toolItems.filter((step) => toolOutcomeClassForItem(step) === 'HARD_FAILURE').length;
      const expectedMissCount = toolItems.filter((step) => toolOutcomeClassForItem(step) === 'EXPECTED_MISS').length;
      const blockedCount = toolItems.filter((step) => toolOutcomeClassForItem(step) === 'BLOCKED').length;
      const completedCount = toolItems.length > 0
        ? toolItems.filter((step) => step.status === 'COMPLETE').length
        : thinkingItems.filter((step) => step.status === 'COMPLETE').length;
      const anyActive = slice.some(isProcessItemActive);
      const status: TimelineItem['status'] = awaitingApproval
        ? 'PENDING'
        : anyActive
          ? 'STREAMING'
          : failedCount > 0
            ? 'ERROR'
            : 'COMPLETE';
      const autoOpen = anyActive || liveTail;
      let thinkingSeconds = 0;
      for (const step of thinkingItems) {
        if (
          typeof step.createdAtMs === 'number' && Number.isFinite(step.createdAtMs) && step.createdAtMs > 0
          && typeof step.thinkingCompletedAtMs === 'number' && Number.isFinite(step.thinkingCompletedAtMs)
          && step.thinkingCompletedAtMs >= step.createdAtMs
        ) {
          thinkingSeconds += Math.max(1, Math.round((step.thinkingCompletedAtMs - step.createdAtMs) / 1000));
        }
      }
      let summaryLabel: string;
      let stepProgressLabel: string | undefined;
      if (waitingItem) {
        const label = resolveLabel(waitingItem.toolName ?? 'tool');
        const target = toolStepTargetBadge(waitingItem, 42);
        summaryLabel = `等待批准 · ${label}${target ? ` ${target}` : ''}`;
        stepProgressLabel = `${completedCount}/${toolItems.length}`;
      } else if (activeItem) {
        const label = resolveLabel(activeItem.toolName ?? 'tool');
        const target = toolStepTargetBadge(activeItem, 42);
        const runningLabel = label.startsWith('正在') ? label : `正在${label}`;
        summaryLabel = `${runningLabel}${target ? ` ${target}` : ''}`;
        stepProgressLabel = `${activeToolIndex + 1}/${toolItems.length}`;
      } else if (thinkingItems.length === 0) {
        const breakdown = summarizeCompletedBreakdown(toolItems, resolveLabel);
        const outcomeNotes = [
          failedCount > 0 ? `${failedCount} 项失败` : '',
          expectedMissCount > 0 ? `${expectedMissCount} 项未命中` : '',
          blockedCount > 0 ? `${blockedCount} 项已拦截` : ''
        ].filter(Boolean).join('、');
        summaryLabel = outcomeNotes
          ? `已执行 ${toolItems.length} 项操作（${outcomeNotes}）${breakdown ? ` · ${breakdown}` : ''}`
          : `已完成 ${toolItems.length} 项操作${breakdown ? ` · ${breakdown}` : ''}`;
      } else if (toolItems.length === 0) {
        summaryLabel = `已思考 ${thinkingItems.length} 次${thinkingSeconds > 0 ? `（${thinkingSeconds} 秒）` : ''}`;
      } else {
        const breakdown = summarizeCompletedBreakdown(toolItems, resolveLabel);
        const outcomeNotes = [
          failedCount > 0 ? `${failedCount} 项失败` : '',
          expectedMissCount > 0 ? `${expectedMissCount} 项未命中` : '',
          blockedCount > 0 ? `${blockedCount} 项已拦截` : ''
        ].filter(Boolean).join('、');
        const thinkingPart = thinkingItems.length === 1
          ? (thinkingSeconds > 0 ? `思考 ${thinkingSeconds} 秒` : '思考 1 次')
          : `思考 ${thinkingItems.length} 次${thinkingSeconds > 0 ? `（${thinkingSeconds} 秒）` : ''}`;
        const actionLead = outcomeNotes
          ? `已执行 ${toolItems.length} 项操作（${outcomeNotes}）`
          : `已完成 ${toolItems.length} 项操作`;
        summaryLabel = `${actionLead} · ${thinkingPart}${breakdown ? ` · ${breakdown}` : ''}`;
      }
      const lastItem = slice[slice.length - 1];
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
        latestAtMs: lastItem.thinkingCompletedAtMs ?? lastItem.createdAtMs
      });
    }
    index = end;
  }
  return entries;
};
