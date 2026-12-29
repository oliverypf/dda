import type {
  TaskDiagnosticPreview,
  TaskDiagnosticRsiSuggestion,
  ThreadDiagnosticErrorSummary,
  ThreadReadModel
} from './models';
import { catalogModelLabel, type CatalogModelEntry } from './provider-catalog-session';
import { normalizeDisplayTaskTitle } from './task-session';
import { deduplicateWorkspaceRoots, isEphemeralWorkspaceRoot, mainCheckoutForTaskWorktree } from './workspace';

export type TaskDiagnosisFilter = 'all' | 'errors' | 'attention' | 'error_code' | 'current_project' | 'rsi_cohort';
export type TaskDiagnosisDepth = 'standard' | 'deep';

export interface DiagnosisErrorCodeCount {
  code: string;
  taskCount: number;
}

export interface DiagnosisModelOption {
  id: string;
  label: string;
}

export const resolveDiagnosisModelOptions = (options: {
  catalogModels?: readonly CatalogModelEntry[];
  configuredModels?: readonly string[];
  defaultModelId?: string;
  selectedModelId?: string;
}): DiagnosisModelOption[] => {
  const seen = new Set<string>();
  const result: DiagnosisModelOption[] = [];
  const catalogById = new Map<string, CatalogModelEntry>();
  for (const entry of options.catalogModels ?? []) {
    const id = entry.id?.trim();
    if (id && !catalogById.has(id)) catalogById.set(id, entry);
  }
  const pushId = (rawId: string | undefined): void => {
    const id = rawId?.trim() ?? '';
    if (!id || seen.has(id)) return;
    seen.add(id);
    const catalogEntry = catalogById.get(id);
    const display = catalogEntry ? catalogModelLabel(catalogEntry) : id;
    const label = display !== id ? `${display} (${id})` : id;
    result.push({ id, label });
  };
  pushId(options.selectedModelId);
  pushId(options.defaultModelId);
  for (const entry of options.catalogModels ?? []) {
    pushId(entry.id);
  }
  for (const configured of options.configuredModels ?? []) {
    pushId(configured);
  }
  return result;
};

export interface DiagnosisThreadBadge {
  label: string;
  tone: 'failed' | 'pending' | 'active' | 'neutral';
}

export interface DiagnosisThreadErrorBadge {
  label: string;
  title: string;
  tone?: 'failed' | 'self_healed';
}

export const hasThreadErrors = (
  thread: ThreadReadModel,
  errorSummary?: ThreadDiagnosticErrorSummary
): boolean => {
  const state = String(thread.state ?? '').toUpperCase();
  return state === 'FAILED'
    || Boolean(thread.recoveryBlock)
    || errorSummary?.hasErrors === true
    || (errorSummary?.errorCount ?? 0) > 0;
};

export const isAttentionThread = (
  thread: ThreadReadModel,
  errorSummary?: ThreadDiagnosticErrorSummary
): boolean => {
  const state = String(thread.state ?? '').toUpperCase();
  return hasThreadErrors(thread, errorSummary)
    || state === 'PAUSED'
    || state === 'RUNNING';
};

export const diagnosisThreadStateBadge = (thread: ThreadReadModel): DiagnosisThreadBadge => {
  const state = String(thread.state ?? '').toUpperCase();
  if (state === 'FAILED') return { label: '失败', tone: 'failed' };
  if (thread.recoveryBlock) return { label: '中断待恢复', tone: 'failed' };
  if (state === 'PAUSED') return { label: '已暂停', tone: 'pending' };
  if (state === 'RUNNING') return { label: '进行中', tone: 'pending' };
  if (state === 'COMPLETED' || state === 'SUCCEEDED') return { label: '已完成', tone: 'active' };
  return { label: '已保存', tone: 'neutral' };
};

export const threadDiagnosticErrorCodes = (
  thread: Pick<ThreadReadModel, 'recoveryBlock'>,
  errorSummary?: ThreadDiagnosticErrorSummary
): string[] => {
  const seen = new Set<string>();
  const add = (value: string | undefined): void => {
    if (typeof value !== 'string') return;
    const clean = value.trim();
    if (clean) seen.add(clean);
  };
  for (const code of errorSummary?.errorCodes ?? []) {
    add(code);
  }
  add(errorSummary?.latestErrorCode);
  add(thread.recoveryBlock?.reasonCode);
  return [...seen];
};

export const summarizeDiagnosisErrorCodes = (
  threads: readonly ThreadReadModel[],
  errorSummaries?: Readonly<Record<string, ThreadDiagnosticErrorSummary>>
): DiagnosisErrorCodeCount[] => {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    const codes = threadDiagnosticErrorCodes(thread, errorSummaries?.[thread.id]);
    for (const code of codes) {
      counts.set(code, (counts.get(code) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([code, taskCount]) => ({ code, taskCount }))
    .sort((left, right) => right.taskCount - left.taskCount || left.code.localeCompare(right.code));
};

export const diagnosisThreadErrorBadge = (
  errorSummary?: ThreadDiagnosticErrorSummary
): DiagnosisThreadErrorBadge | undefined => {
  if (!errorSummary || !errorSummary.hasErrors) return undefined;
  const count = Number.isInteger(errorSummary.errorCount) ? errorSummary.errorCount : 0;
  if (count <= 0) return undefined;
  const details: string[] = [];
  if (errorSummary.hardFailureCount > 0) details.push(`工具/命令硬失败 ${errorSummary.hardFailureCount} 次`);
  if (errorSummary.failedRunCount > 0) details.push(`运行失败 ${errorSummary.failedRunCount} 次`);
  if (errorSummary.subagentFailureCount > 0) details.push(`子Agent失败 ${errorSummary.subagentFailureCount} 次`);
  if (errorSummary.leaseFailureCount > 0) details.push(`租约/权限异常 ${errorSummary.leaseFailureCount} 次`);
  if (errorSummary.verificationFailureCount > 0) details.push(`验证未通过 ${errorSummary.verificationFailureCount} 次`);
  if (errorSummary.latestErrorCode) details.push(`最近错误码：${errorSummary.latestErrorCode}`);
  const allCodes = threadDiagnosticErrorCodes({}, errorSummary);
  if (allCodes.length > 1) details.push(`全部错误码：${allCodes.join('、')}`);
  if (errorSummary.selfHealedTransientOnly === true) {
    return {
      label: `已自愈 (${count}次拦截)`,
      tone: 'self_healed',
      title: details.length > 0
        ? `任务已换源/降级自愈完成 · ${details.join(' · ')}`
        : `任务已换源/降级自愈完成（${count} 次外部源拦截）`
    };
  }
  return {
    label: `含 ${count} 处错误`,
    tone: 'failed',
    title: details.length > 0 ? details.join(' · ') : `检测到 ${count} 处错误`
  };
};

export const mergeDiagnosticPreviewErrorSummary = (
  existing: ThreadDiagnosticErrorSummary | undefined,
  preview: TaskDiagnosticPreview | undefined
): ThreadDiagnosticErrorSummary | undefined => {
  if (!preview) return existing;
  const hardFailureCount = Math.max(existing?.hardFailureCount ?? 0, preview.totalHardFailures ?? 0);
  const failedRuns = (preview.runs ?? []).filter((run) => Boolean(run.taskFailed) || String(run.state ?? '').toUpperCase() === 'FAILED').length;
  const failedRunCount = Math.max(existing?.failedRunCount ?? 0, failedRuns);
  const leaseFailureCount = existing?.leaseFailureCount ?? 0;
  const subagentFailureCount = existing?.subagentFailureCount ?? 0;
  const verificationFailureCount = existing?.verificationFailureCount ?? 0;
  const computedCount = hardFailureCount + failedRunCount + leaseFailureCount + subagentFailureCount + verificationFailureCount;
  const errorCount = Math.max(existing?.errorCount ?? 0, computedCount);
  const hasHighSignal = (preview.preliminarySignals ?? []).some((sig) =>
    sig.code !== 'RUN_STILL_LIVE_OR_CRASHED'
  );
  const hasErrors = Boolean(existing?.hasErrors) || errorCount > 0 || hasHighSignal;
  if (!hasErrors) return existing;
  const latestRunCode = [...(preview.runs ?? [])].reverse().find((run) => run.taskFailed?.code)?.taskFailed?.code;
  const latestErrorCode = latestRunCode || existing?.latestErrorCode;
  const codeSet = new Set<string>(threadDiagnosticErrorCodes({}, existing));
  for (const run of preview.runs ?? []) {
    const code = run.taskFailed?.code?.trim();
    if (code) codeSet.add(code);
  }
  if (latestErrorCode?.trim()) codeSet.add(latestErrorCode.trim());
  const errorCodes = [...codeSet];
  const hasNonWebFailureSignal = (preview.preliminarySignals ?? []).some((sig) =>
    ['SHELL_COMMAND_FAILURE', 'SCOPE_VIOLATION', 'LEASE_REVOKED', 'VERIFICATION_FAILED', 'SUBAGENT_FAILURE', 'POLICY_OR_APPROVAL_DENIED', 'MODEL_OR_TRANSPORT_FAILURE', 'TASK_RUN_FAILED', 'HOST_LOG_ERRORS', 'RUN_STILL_LIVE_OR_CRASHED'].includes(sig.code)
  );
  const allPreviewRunsSucceeded = (preview.runs ?? []).length > 0
    && (preview.runs ?? []).every((run) => ['SUCCEEDED', 'COMPLETED'].includes(String(run.state ?? '').toUpperCase()) && !run.taskFailed);
  const previewIsSelfHealed = allPreviewRunsSucceeded
    && (preview.preliminarySignals ?? []).some((sig) => sig.code === 'WEB_NETWORK_FAILURE')
    && !hasNonWebFailureSignal;
  const selfHealedTransientOnly = failedRunCount === 0
    && leaseFailureCount === 0
    && subagentFailureCount === 0
    && verificationFailureCount === 0
    && hardFailureCount > 0
    && (existing?.selfHealedTransientOnly ?? previewIsSelfHealed) === true;
  return {
    hasErrors: true,
    errorCount,
    hardFailureCount,
    failedRunCount,
    leaseFailureCount,
    subagentFailureCount,
    verificationFailureCount,
    ...(selfHealedTransientOnly ? { selfHealedTransientOnly: true } : {}),
    ...(latestErrorCode ? { latestErrorCode } : {}),
    ...(errorCodes.length > 0 ? { errorCodes } : {})
  };
};

export const filterDiagnosableThreads = (
  threads: readonly ThreadReadModel[],
  options: {
    filter: TaskDiagnosisFilter;
    errorCode?: string;
    query?: string;
    currentProjectCwd?: string;
    sameCwd?: (left: string, right: string) => boolean;
    errorSummaries?: Readonly<Record<string, ThreadDiagnosticErrorSummary>>;
  }
): ThreadReadModel[] => {
  const needle = (options.query ?? '').trim().toLowerCase();
  const selectedErrorCode = (options.errorCode ?? '').trim();
  const currentCwd = (options.currentProjectCwd ?? '').trim();
  const sameCwd = options.sameCwd ?? ((a, b) => a.trim().toLowerCase() === b.trim().toLowerCase());
  const errorSummaries = options.errorSummaries;

  const filtered = threads.filter((thread) => {
    const summary = errorSummaries?.[thread.id];
    const codes = threadDiagnosticErrorCodes(thread, summary);
    if (options.filter === 'errors' && !hasThreadErrors(thread, summary)) return false;
    if (options.filter === 'attention' && !isAttentionThread(thread, summary)) return false;
    if (options.filter === 'error_code' && !selectedErrorCode && codes.length === 0) return false;
    if (selectedErrorCode && !codes.includes(selectedErrorCode)) return false;
    if (options.filter === 'current_project') {
      if (!currentCwd || !thread.cwd || !sameCwd(thread.cwd, currentCwd)) return false;
    }
    if (!needle) return true;
    const title = String(thread.title ?? '').toLowerCase();
    const id = String(thread.id ?? '').toLowerCase();
    const cwd = String(thread.cwd ?? '').toLowerCase();
    const matchesErrorCode = codes.some((code) => code.toLowerCase().includes(needle));
    return title.includes(needle) || id.includes(needle) || cwd.includes(needle) || matchesErrorCode;
  });

  return filtered.slice().sort((left, right) => {
    if (options.filter === 'attention') {
      const leftSummary = errorSummaries?.[left.id];
      const rightSummary = errorSummaries?.[right.id];
      const leftPriority = left.state === 'FAILED' ? 0
        : left.recoveryBlock ? 1
          : hasThreadErrors(left, leftSummary)
            ? (leftSummary?.selfHealedTransientOnly === true ? 3 : 2)
            : 4;
      const rightPriority = right.state === 'FAILED' ? 0
        : right.recoveryBlock ? 1
          : hasThreadErrors(right, rightSummary)
            ? (rightSummary?.selfHealedTransientOnly === true ? 3 : 2)
            : 4;
      if (leftPriority !== rightPriority) return leftPriority - rightPriority;
    }
    return (right.updatedAtMs ?? 0) - (left.updatedAtMs ?? 0);
  });
};

export const formatDiagnosisTargetTitle = (
  thread: Pick<ThreadReadModel, 'id' | 'title'>
): string => normalizeDisplayTaskTitle(thread.title, `Thread ${thread.id.slice(-8)}`);

const sanitizeStructuredDiagnosisValue = (raw: string | undefined): string =>
  String(raw ?? '')
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' | ');

export const buildTaskDiagnosisPrompt = (options: {
  thread: Pick<ThreadReadModel, 'id' | 'title' | 'state' | 'cwd'>;
  runId?: string;
  depth: TaskDiagnosisDepth;
  modelId?: string;
  symptom?: string;
  hasImages?: boolean;
}): string => {
  const title = sanitizeStructuredDiagnosisValue(formatDiagnosisTargetTitle(options.thread));
  const symptom = sanitizeStructuredDiagnosisValue(options.symptom);
  const modelId = (options.modelId ?? '').trim();
  const lines = [
    `问题定位：「${title}」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位，并输出可直接复制发给外部开发/AI 修复的脱敏根因定位报告。`,
    '',
    `- 目标任务标题：${title}`,
    `- 目标 threadId：${options.thread.id}`,
    ...(options.runId ? [`- 指定 runId：${options.runId}`] : []),
    `- 定位深度：${options.depth === 'deep' ? 'deep（多子Agent深度交叉排查）' : 'standard（标准问题定位子Agent）'}`,
    ...(modelId ? [`- 指定定位模型：${modelId}`] : [])
  ];
  if (symptom) {
    lines.push(`- 用户补充现场现象：${symptom}`);
  }
  if (options.hasImages) {
    lines.push('- 附带截图说明：已随本消息附上报错/异常截图，请结合截图中的关键报错信息一并传入 diagnostics.diagnose_task 的 symptom 参数进行交叉定位。');
  }
  const requiredArgs = [
    '上述 `threadId`',
    ...(options.runId ? ['`runId`'] : []),
    `\`depth: "${options.depth}"\``,
    ...(modelId ? [`\`modelId: "${modelId}"\``] : [])
  ];
  const argsText = requiredArgs.length <= 2
    ? requiredArgs.join(' 与 ')
    : `${requiredArgs.slice(0, -1).join('、')} 与 ${requiredArgs[requiredArgs.length - 1]}`;
  lines.push('');
  lines.push(`要求：直接调用 \`diagnostics.diagnose_task\`（传入${argsText}），无需修改任何工作区文件，最终直接输出脱敏后的完整中文 Markdown 根因定位报告；报告除根因与修复建议外，还必须包含独立的「RSI 改进建议（递归自我改进 / 防复发演进）」章节，区分单次 Bug 修复与 DDA 系统性自改进（覆盖 Harness 护栏/容错、Prompt/Workflow、工具契约、验证门禁/回归用例、Skill/Memory 沉淀与 offloop 候选方向，只读建议、不自动改写策略）；报告末尾的结论必须明确判定该问题是「可代码修复」还是「网络/上游限流/环境等不可修复的外部问题」，并分别给出两段不含路径/长 ID/时间戳的单句电报体速记：① 严格小于 50 字的「手打定位结论」，方便我直接手打发给开发/AI 定位；② 严格不超过 50 字的「手打 RSI 改进」（写明目标模块/层面+系统性改法+验证点），方便我直接手打发给开发/AI 落地改进。`);
  return lines.join('\n');
};

export const buildTaskDiagnosisDisplayPrompt = (options: {
  thread: Pick<ThreadReadModel, 'id' | 'title'>;
  depth: TaskDiagnosisDepth;
  modelId?: string;
  symptom?: string;
}): string => {
  const title = sanitizeStructuredDiagnosisValue(formatDiagnosisTargetTitle(options.thread));
  const depthLabel = options.depth === 'deep' ? '深度定位' : '标准定位';
  const modelId = (options.modelId ?? '').trim();
  const modeLabel = modelId ? `${depthLabel} · ${modelId}` : depthLabel;
  const symptom = (options.symptom ?? '').trim();
  return symptom
    ? `问题定位（${modeLabel}）：「${title}」\n补充现象：${symptom}`
    : `问题定位（${modeLabel}）：「${title}」`;
};

const RSI_SHORT_NOTE_MAX_CHARS = 50;

const compactRsiShortNote = (raw: string | undefined, maxChars = RSI_SHORT_NOTE_MAX_CHARS): string => {
  const clean = String(raw ?? '')
    .replace(/\b(?:thread|run|sess|diag|subagent)-[a-z0-9-]{8,}\b/giu, '')
    .replace(/\s+/gu, ' ')
    .replace(/\s*([，。；：、（）])\s*/gu, '$1')
    .trim();
  if (!clean) return '';
  return clean.length <= maxChars ? clean : `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
};

export const summarizeDiagnosticPreview = (preview: TaskDiagnosticPreview | undefined): {
  headline: string;
  statsLine: string;
  hasOfflineReport: boolean;
  rsiSuggestions: TaskDiagnosticRsiSuggestion[];
  rsiShortNote: string;
} => {
  if (!preview) {
    return {
      headline: '选择左侧任务查看本机初筛证据',
      statsLine: '',
      hasOfflineReport: false,
      rsiSuggestions: [],
      rsiShortNote: ''
    };
  }
  const latestRun = preview.runs?.[preview.runs.length - 1];
  const latestCode = latestRun?.taskFailed?.code;
  const hostLogCount = preview.hostLogs?.matchedCount ?? 0;
  const processLogCount = (preview.runs ?? []).reduce((sum, run) => sum + (run.processLogs?.length ?? 0), 0);
  const rsiSuggestions = Array.isArray(preview.rsiSuggestions)
    ? preview.rsiSuggestions.filter((item) => Boolean(item?.title && item?.suggestion))
    : [];
  const topRsi = rsiSuggestions[0];
  const rsiShortNote = compactRsiShortNote(
    preview.rsiShortNote
      || topRsi?.shortNote
      || (topRsi ? `${topRsi.dimensionLabel || topRsi.dimension}：${topRsi.title}，${topRsi.suggestion}` : '')
  );
  const allPreviewRunsSucceeded = (preview.runs ?? []).length > 0
    && (preview.runs ?? []).every((run) => ['SUCCEEDED', 'COMPLETED'].includes(String(run.state ?? '').toUpperCase()) && !run.taskFailed);
  const previewHasOnlyWebSignals = (preview.preliminarySignals ?? []).some((sig) => sig.code === 'WEB_NETWORK_FAILURE')
    && !(preview.preliminarySignals ?? []).some((sig) =>
      ['SHELL_COMMAND_FAILURE', 'VERIFICATION_FAILED', 'SCOPE_VIOLATION', 'LEASE_REVOKED', 'SUBAGENT_FAILURE'].includes(sig.code)
    );
  const headline = latestCode
    ? `最近失败码：${latestCode}`
    : preview.totalHardFailures > 0
      ? (allPreviewRunsSucceeded && previewHasOnlyWebSignals
          ? `检测到 ${preview.totalHardFailures} 次外部联网拦截/失败（任务已自愈完成）`
          : `检测到 ${preview.totalHardFailures} 次工具/命令硬失败`)
      : preview.preliminarySignals?.length
        ? preview.preliminarySignals[0].summary
        : `共 ${preview.runCount} 次运行，未见显式失败码（可继续启动子Agent排查）`;
  const statsLine = `共 ${preview.runCount} 次运行 · 硬失败 ${preview.totalHardFailures} 次 · 进程日志 ${processLogCount} 份 · 宿主日志命中 ${hostLogCount} 条${rsiSuggestions.length > 0 ? ` · RSI 建议 ${rsiSuggestions.length} 条` : ''}`;
  return {
    headline,
    statsLine,
    hasOfflineReport: Boolean(preview.offlineHandoffMarkdown?.trim()),
    rsiSuggestions,
    rsiShortNote
  };
};

export const formatDiagnosticFirstFailureLine = (
  preview: TaskDiagnosticPreview | undefined
): string => {
  const anchor = preview?.firstFailureAnchor;
  if (!anchor?.summary) return '';
  const seqPart = Number.isInteger(anchor.sequence) ? `seq=${anchor.sequence} ` : '';
  const toolPart = anchor.tool || anchor.kind || 'event';
  const codePart = anchor.errorCode ? `${anchor.errorCode} · ` : '';
  return `首因锚点：${seqPart}${toolPart} · ${codePart}${anchor.summary}`;
};

export interface DiagnosisReportShortcuts {
  isDiagnosisReport: boolean;
  isCodeFixable?: boolean;
  hasActionableRsi?: boolean;
  shortRootCause?: string;
  shortRsi?: string;
  rsiSectionExcerpt?: string;
  targetFiles?: string[];
}

const cleanDiagnosisShortcutValue = (raw: string | undefined): string | undefined => {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^`+(.+?)`+$/u, '$1')
    .trim();
  return cleaned || undefined;
};

const DIAGNOSIS_SOURCE_FILE_RE = /`((?:runtime|desktop|packages|entry|linux-cli|offloop|contracts)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+)(?::\d+(?:-\d+)?)?`/gu;

/**
 * Detect a completed DDA task diagnosis handoff report and extract its
 * hand-typeable summary snippets for one-click copy and fix-task actions in the UI.
 */
export const extractDiagnosisReportShortcuts = (markdown: string | undefined): DiagnosisReportShortcuts => {
  const text = String(markdown ?? '').trim();
  if (!text || !/^#\s+DDA\s*任务(?:问题根因定位报告|原始脱敏诊断摘要)/mu.test(text)) {
    return { isDiagnosisReport: false };
  }
  const rootMatch = /^-\s*\*\*手打定位结论\*\*(?:（[^）]*）)?[：:]\s*(.+)$/mu.exec(text);
  const rsiMatch = /^-\s*\*\*手打\s*RSI\s*改进\*\*(?:（[^）]*）)?[：:]\s*(.+)$/mu.exec(text);
  const verdictMatch = /^-\s*\*\*(?:问题性质|可修复性判定)\*\*[：:]\s*(.+)$/mu.exec(text);
  const verdictLine = verdictMatch?.[1] ?? '';
  const isCodeFixable = /可代码修复/u.test(verdictLine) && !/不可代码修复/u.test(verdictLine);
  const shortRootCause = cleanDiagnosisShortcutValue(rootMatch?.[1]);
  const shortRsi = cleanDiagnosisShortcutValue(rsiMatch?.[1]);
  const sec6 = extractMarkdownSection(text, '6.');
  const hasActionableRsi = Boolean(
    shortRsi && !/^无需\s*RSI\s*改造/u.test(shortRsi)
  );
  const targetFiles: string[] = [];
  const seenFiles = new Set<string>();
  let fileMatch: RegExpExecArray | null;
  DIAGNOSIS_SOURCE_FILE_RE.lastIndex = 0;
  while ((fileMatch = DIAGNOSIS_SOURCE_FILE_RE.exec(text)) !== null) {
    const filePath = fileMatch[1];
    if (!seenFiles.has(filePath)) {
      seenFiles.add(filePath);
      targetFiles.push(filePath);
      if (targetFiles.length >= 6) break;
    }
  }
  return {
    isDiagnosisReport: true,
    ...(isCodeFixable ? { isCodeFixable: true } : {}),
    ...(hasActionableRsi ? { hasActionableRsi: true } : {}),
    ...(shortRootCause ? { shortRootCause } : {}),
    ...(shortRsi ? { shortRsi } : {}),
    ...(sec6 ? { rsiSectionExcerpt: sec6.slice(0, 2000) } : {}),
    ...(targetFiles.length > 0 ? { targetFiles } : {})
  };
};

const extractMarkdownSection = (markdown: string, headingPrefix: string): string => {
  const escaped = headingPrefix.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const re = new RegExp(`(^##\\s+${escaped}[^\\r\\n]*[\\s\\S]*?)(?=\\r?\\n##\\s+|(?![\\s\\S]))`, 'mu');
  return re.exec(markdown)?.[1]?.trim() ?? '';
};

/**
 * Build a concise, actionable fix-task prompt pre-filled from a code-fixable
 * diagnosis report so the user can jump straight from diagnosis to repair.
 */
export const buildDiagnosisFixTaskPrompt = (
  markdown: string,
  shortcuts: DiagnosisReportShortcuts = extractDiagnosisReportShortcuts(markdown)
): string => {
  const lines: string[] = [
    '请根据以下 DDA 本机问题定位结论修复对应代码，并补充或运行定向回归测试验证：',
    ''
  ];
  if (shortcuts.shortRootCause) {
    lines.push(`- 定位结论：${shortcuts.shortRootCause}`);
  }
  if (shortcuts.shortRsi) {
    lines.push(`- RSI 防复发改进：${shortcuts.shortRsi}`);
  }
  if (shortcuts.targetFiles && shortcuts.targetFiles.length > 0) {
    lines.push(`- 重点排查源码文件：${shortcuts.targetFiles.map((file) => `\`${file}\``).join('、')}`);
  }
  const sec3 = extractMarkdownSection(markdown, '3.');
  const sec5 = extractMarkdownSection(markdown, '5.');
  const excerptParts = [sec3, sec5].filter(Boolean);
  const excerpt = excerptParts.length > 0
    ? excerptParts.join('\n\n')
    : markdown.trim();
  if (excerpt) {
    const bounded = excerpt.length > 2500 ? `${excerpt.slice(0, 2500)}\n…[已截断]` : excerpt;
    lines.push('', '参考定位详情：', bounded);
  }
  return lines.join('\n');
};

const RSI_SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/u;

const slugifyRsiSkillId = (raw: string | undefined): string => {
  const cleaned = String(raw ?? 'rsi-guard')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^[-_]+|[-_]+$/gu, '')
    .replace(/-{2,}/gu, '-')
    .slice(0, 64);
  if (RSI_SKILL_ID_PATTERN.test(cleaned)) return cleaned;
  let hash = 0;
  const seed = String(raw ?? 'rsi-guard');
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return `rsi-${Math.abs(hash).toString(36).slice(0, 10) || 'guard'}`;
};

export interface RsiSkillDraftPayload {
  skillId: string;
  name: string;
  description: string;
  matches: string[];
  roles: string[];
  instructions: string;
  enabled: false;
  overwrite: true;
}

export interface RsiMemoryProposalPayload {
  statement: string;
  scope: 'workspace';
  confidence: number;
  sensitivity: 'INTERNAL';
}

/**
 * Build a systemic RSI evolution task prompt distinct from a one-off bug fix.
 */
export const buildDiagnosisRsiTaskPrompt = (
  markdownOrSuggestion: string | TaskDiagnosticRsiSuggestion,
  shortcuts?: DiagnosisReportShortcuts
): string => {
  if (typeof markdownOrSuggestion !== 'string') {
    const suggestion = markdownOrSuggestion;
    if (suggestion.landingDraft?.evolutionTaskPrompt?.trim()) {
      return suggestion.landingDraft.evolutionTaskPrompt.trim();
    }
    const dimLabel = suggestion.dimensionLabel || suggestion.dimension;
    const lines: string[] = [
      '请执行以下 DDA RSI（递归自我改进）系统性演进改造，并补充定向回归测试验证：',
      '',
      `- 演进维度：${dimLabel}（优先级：${suggestion.priority}）`,
      ...(suggestion.signatureKey ? [`- 问题签名：\`${suggestion.signatureKey}\``] : []),
      `- 演进标题：${suggestion.title}`,
      ...(suggestion.targetSurface ? [`- 目标改造面：${suggestion.targetSurface}`] : []),
      `- 具体系统性改法：${suggestion.suggestion}`,
      ...(suggestion.verificationProbe ? [`- 最小验证探针：${suggestion.verificationProbe}`] : []),
      '',
      '要求：区分单点 Bug 修复与防复发机制演进，先只读核对当前源码避免重复建设已有护栏，改动保持最小闭环并运行对应定向测试。'
    ];
    return lines.join('\n');
  }
  const resolved = shortcuts ?? extractDiagnosisReportShortcuts(markdownOrSuggestion);
  const lines: string[] = [
    '请基于以下 DDA 诊断报告执行系统性 RSI（递归自我改进）防复发演进改造，并补充定向回归测试：',
    ''
  ];
  if (resolved.shortRsi) {
    lines.push(`- RSI 演进目标：${resolved.shortRsi}`);
  }
  if (resolved.shortRootCause) {
    lines.push(`- 关联定位背景：${resolved.shortRootCause}`);
  }
  if (resolved.targetFiles && resolved.targetFiles.length > 0) {
    lines.push(`- 重点排查源码面：${resolved.targetFiles.map((file) => `\`${file}\``).join('、')}`);
  }
  const excerpt = resolved.rsiSectionExcerpt || extractMarkdownSection(markdownOrSuggestion, '6.') || markdownOrSuggestion.trim();
  if (excerpt) {
    const bounded = excerpt.length > 2400 ? `${excerpt.slice(0, 2400)}\n…[已截断]` : excerpt;
    lines.push('', '参考 RSI 演进详情：', bounded);
  }
  lines.push('', '要求：聚焦 Harness 护栏/工具契约/验证探针/回归单测，先核对当前源码避免重复建设已有机制，改动后运行对应定向测试。');
  return lines.join('\n');
};

export const buildRsiSkillDraftFromSuggestion = (
  suggestion: TaskDiagnosticRsiSuggestion,
  context?: { affectedThreadCount?: number }
): RsiSkillDraftPayload => {
  const prebuilt = suggestion.landingDraft?.skillDraft;
  const skillId = slugifyRsiSkillId(prebuilt?.skillId || suggestion.id || suggestion.signatureKey);
  const dimLabel = suggestion.dimensionLabel || suggestion.dimension;
  const cleanMatches = (prebuilt?.matches && prebuilt.matches.length > 0
    ? prebuilt.matches
    : [suggestion.sourceSignalCode, suggestion.signatureKey, dimLabel, suggestion.title]
  )
    .map((term) => String(term ?? '').replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ').trim().slice(0, 80))
    .filter((term) => term.length >= 2)
    .slice(0, 8);
  const affectedNote = context?.affectedThreadCount && context.affectedThreadCount > 1
    ? `（跨 ${context.affectedThreadCount} 个任务复发）`
    : '';
  const instructions = (prebuilt?.instructions?.trim() || [
    `1. 触发症状：${suggestion.sourceSignalCode ? `当出现 \`${suggestion.sourceSignalCode}\` 或 ` : ''}${suggestion.title}${affectedNote}。`,
    `2. 根因约束：核查目标改造面「${suggestion.targetSurface || 'Harness / 工作流策略'}」，区分外部波动与系统缺陷。`,
    `3. 标准动作：${suggestion.suggestion}${suggestion.verificationProbe ? `；最小验证探针：${suggestion.verificationProbe}` : ''}`,
    '4. 反模式规避：严禁绕过审批/硬闸或无变化重复重试同一失败动作；人工审核确认后再启用本 Skill。'
  ].join('\n')).slice(0, 4000);
  return {
    skillId,
    name: (prebuilt?.name || `[RSI] ${suggestion.title}`).slice(0, 120),
    description: (prebuilt?.description || `${dimLabel}防复发演进草稿：${suggestion.suggestion}`).slice(0, 500),
    matches: cleanMatches.length > 0 ? cleanMatches : ['rsi-guard'],
    roles: ['planner', 'executor', 'critic'],
    instructions,
    enabled: false,
    overwrite: true
  };
};

const hashRsiSeed = (seed: string): string => {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(hash).toString(36).slice(0, 6) || 'guard';
};

const buildReportRsiSkillId = (shortRsi: string): string => {
  const baseSlug = slugifyRsiSkillId(`rsi-report-${shortRsi.slice(0, 24)}`);
  const suffix = baseSlug.startsWith('rsi-report-')
    ? baseSlug.slice('rsi-report-'.length)
    : (baseSlug === 'rsi-report' ? '' : baseSlug);
  if (suffix.length >= 6) return baseSlug;
  const hash6 = hashRsiSeed(shortRsi.trim());
  return slugifyRsiSkillId(suffix ? `rsi-report-${suffix}-${hash6}` : `rsi-report-${hash6}`);
};

export const buildRsiSkillDraftFromReport = (
  markdown: string,
  shortcuts: DiagnosisReportShortcuts = extractDiagnosisReportShortcuts(markdown)
): RsiSkillDraftPayload => {
  const shortRsi = shortcuts.shortRsi || '系统性防复发核验清单';
  const excerpt = shortcuts.rsiSectionExcerpt || extractMarkdownSection(markdown, '6.') || shortRsi;
  const targetSurface = shortcuts.targetFiles?.slice(0, 3).join(', ') || 'Harness / Workflow';
  const matches = [
    ...(shortcuts.targetFiles?.slice(0, 3).map((file) => file.split('/').pop() || file) ?? []),
    'rsi-guard'
  ]
    .map((item) => item.replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ').trim().slice(0, 80))
    .filter((item) => item.length >= 2)
    .slice(0, 8);
  return {
    skillId: buildReportRsiSkillId(shortRsi),
    name: `[RSI] ${shortRsi}`.slice(0, 120),
    description: `来自诊断报告的待审防复发 Skill 草稿：${shortRsi}`.slice(0, 500),
    matches: matches.length > 0 ? matches : ['rsi-guard'],
    roles: ['planner', 'executor', 'critic'],
    instructions: [
      `1. 触发症状：${shortcuts.shortRootCause || '出现与本诊断报告同类的任务异常或低效信号'}。`,
      `2. 根因约束：重点核查 ${targetSurface}，先核对当前源码避免重复建设已有护栏。`,
      `3. 标准动作：${shortRsi}\n${excerpt.slice(0, 2800)}`,
      '4. 反模式规避：严禁绕过审批/租约/硬闸；本 Skill 默认停用，需人工审核后手动启用。'
    ].join('\n').slice(0, 4000),
    enabled: false,
    overwrite: true
  };
};

export const buildRsiMemoryProposalFromSuggestion = (
  suggestion: TaskDiagnosticRsiSuggestion
): RsiMemoryProposalPayload => {
  const prebuilt = suggestion.landingDraft?.memoryProposal;
  const dimLabel = suggestion.dimensionLabel || suggestion.dimension;
  const statement = (prebuilt?.statement?.trim()
    || `${dimLabel}防复发约束（${suggestion.title}）：${suggestion.suggestion}`
  )
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 220);
  return {
    statement,
    scope: 'workspace',
    confidence: typeof prebuilt?.confidence === 'number' && prebuilt.confidence >= 0 && prebuilt.confidence <= 1
      ? prebuilt.confidence
      : 0.75,
    sensitivity: 'INTERNAL'
  };
};

export const buildRsiMemoryProposalFromReport = (
  markdown: string,
  shortcuts: DiagnosisReportShortcuts = extractDiagnosisReportShortcuts(markdown)
): RsiMemoryProposalPayload => {
  const base = shortcuts.shortRsi
    ? `RSI 防复发约束：${shortcuts.shortRsi}${shortcuts.shortRootCause ? `（背景：${shortcuts.shortRootCause}）` : ''}`
    : `RSI 防复发约束：${(shortcuts.rsiSectionExcerpt || markdown).replace(/\s+/gu, ' ').trim().slice(0, 180)}`;
  return {
    statement: base.replace(/\s+/gu, ' ').trim().slice(0, 220),
    scope: 'workspace',
    confidence: 0.75,
    sensitivity: 'INTERNAL'
  };
};

export const formatRsiOffloopCandidateCard = (
  suggestion: TaskDiagnosticRsiSuggestion,
  context?: { affectedThreadCount?: number; impactScore?: number }
): string => {
  const prebuilt = suggestion.landingDraft?.offloopCandidate;
  const kind = prebuilt?.kind || (suggestion.dimension === 'OFFLOOP_CANDIDATE' ? 'CANDIDATE_DIRECTION' : 'EXPERIENCE');
  const slug = prebuilt?.slug || suggestion.id;
  const sig = prebuilt?.signatureKey || suggestion.signatureKey || suggestion.id;
  const payload = {
    schemaVersion: 'dda.offloop_rsi_candidate.v1',
    status: 'REVIEW_REQUIRED_NOT_AUTO_APPLIED',
    kind,
    slug,
    signatureKey: sig,
    dimension: suggestion.dimension,
    priority: suggestion.priority,
    title: suggestion.title,
    summary: prebuilt?.summary || suggestion.suggestion,
    targetSurface: suggestion.targetSurface || 'Harness / Workflow',
    verificationProbe: prebuilt?.verificationProbe || suggestion.verificationProbe || '',
    ...(context?.affectedThreadCount ? { affectedThreadCount: context.affectedThreadCount } : {}),
    ...(context?.impactScore ? { impactScore: context.impactScore } : {})
  };
  return [
    `### Offloop RSI ${kind === 'CANDIDATE_DIRECTION' ? 'CANDIDATE' : 'EXPERIENCE'} 候选（人工 PR 闸）`,
    '```json',
    JSON.stringify(payload, null, 2),
    '```'
  ].join('\n');
};

export interface DiagnosisTargetWorkspace {
  unboundProject: boolean;
  /** Ordered workspace paths to bind: exact original task cwd first, then main checkout / saved project fallbacks. */
  candidatePaths: string[];
  /** Canonical project root used for project grouping and archive checks. */
  projectRootPath: string;
}

/**
 * Resolve the project and working directory a diagnosis task must bind to so it
 * stays in the exact same project and working directory as the original task.
 */
export const resolveDiagnosisTargetWorkspace = (options: {
  threadId?: string;
  cwd?: string | null;
  unboundThreadIds?: ReadonlySet<string>;
  savedProjectPath?: string;
  isEphemeral?: (path: string) => boolean;
  mainCheckout?: (path: string) => string | undefined;
}): DiagnosisTargetWorkspace => {
  const threadId = (options.threadId ?? '').trim();
  const rawCwd = (options.cwd ?? '').trim();
  const savedProjectPath = (options.savedProjectPath ?? '').trim();
  const isEphemeral = options.isEphemeral ?? isEphemeralWorkspaceRoot;
  const mainCheckout = options.mainCheckout ?? mainCheckoutForTaskWorktree;

  if ((threadId && options.unboundThreadIds?.has(threadId)) || !rawCwd) {
    return { unboundProject: true, candidatePaths: [], projectRootPath: '' };
  }

  const main = mainCheckout(rawCwd)?.trim() || '';
  if (isEphemeral(rawCwd)) {
    if (main && !isEphemeral(main)) {
      const safeSaved = savedProjectPath && !isEphemeral(savedProjectPath) ? savedProjectPath : '';
      return {
        unboundProject: false,
        candidatePaths: deduplicateWorkspaceRoots([rawCwd, main, ...(safeSaved ? [safeSaved] : [])]),
        projectRootPath: safeSaved || main
      };
    }
    return { unboundProject: true, candidatePaths: [], projectRootPath: '' };
  }

  const safeSaved = savedProjectPath && !isEphemeral(savedProjectPath) ? savedProjectPath : '';
  return {
    unboundProject: false,
    candidatePaths: deduplicateWorkspaceRoots([rawCwd, ...(safeSaved ? [safeSaved] : [])]),
    projectRootPath: safeSaved || rawCwd
  };
};

export const RSI_PERSISTED_LEDGER_STORAGE_KEY = 'hmcodex.rsiPersistedState.v1';
const RSI_PERSISTED_LEDGER_LIMIT = 300;
const LIVE_MEMORY_STATUSES = new Set(['PROPOSED', 'VERIFIED', 'ACTIVE']);
const INACTIVE_MEMORY_STATUSES = new Set(['REJECTED', 'RETRACTED', 'PRUNED', 'EXPIRED']);

export interface PersistedRsiSkillEntry {
  skillId: string;
  name: string;
  savedAtMs: number;
}

export interface PersistedRsiMemoryEntry {
  statementKey: string;
  memoryId?: string;
  proposedAtMs: number;
}

export interface RsiPersistedLedger {
  skills: PersistedRsiSkillEntry[];
  memories: PersistedRsiMemoryEntry[];
}

export const normalizeRsiTextKey = (value: string | undefined): string =>
  String(value ?? '').replace(/\s+/gu, ' ').trim();

export const normalizeRsiMemoryStatementKey = (statement: string | undefined): string =>
  normalizeRsiTextKey(statement);

export const matchesRsiSkillTarget = (
  entry: { id?: string; skillId?: string; name?: string },
  target: { skillId?: string; name?: string }
): boolean => {
  const entryId = (entry.id ?? entry.skillId ?? '').trim();
  const entryName = normalizeRsiTextKey(entry.name);
  const targetId = (target.skillId ?? '').trim();
  const targetName = normalizeRsiTextKey(target.name);
  return (targetName.length > 0 && entryName === targetName)
    || (targetId.length > 0 && targetId !== 'rsi-report' && entryId === targetId);
};

export const readRsiPersistedLedger = (
  storage?: Pick<Storage, 'getItem'> | null
): RsiPersistedLedger => {
  try {
    const raw = storage?.getItem(RSI_PERSISTED_LEDGER_STORAGE_KEY);
    if (!raw) return { skills: [], memories: [] };
    const parsed = JSON.parse(raw) as Partial<{ skills: unknown; memories: unknown }>;
    const skills: PersistedRsiSkillEntry[] = [];
    if (Array.isArray(parsed.skills)) {
      for (const item of parsed.skills) {
        if (!item || typeof item !== 'object') continue;
        const candidate = item as Record<string, unknown>;
        const skillId = typeof candidate.skillId === 'string' ? candidate.skillId.trim() : '';
        const name = typeof candidate.name === 'string' ? normalizeRsiTextKey(candidate.name) : '';
        if (!skillId && !name) continue;
        const savedAtMs = typeof candidate.savedAtMs === 'number' && Number.isFinite(candidate.savedAtMs)
          ? candidate.savedAtMs
          : 0;
        skills.push({ skillId, name, savedAtMs });
        if (skills.length >= RSI_PERSISTED_LEDGER_LIMIT) break;
      }
    }
    const memories: PersistedRsiMemoryEntry[] = [];
    if (Array.isArray(parsed.memories)) {
      for (const item of parsed.memories) {
        if (!item || typeof item !== 'object') continue;
        const candidate = item as Record<string, unknown>;
        const statementKey = typeof candidate.statementKey === 'string'
          ? normalizeRsiMemoryStatementKey(candidate.statementKey)
          : '';
        if (!statementKey) continue;
        const memoryId = typeof candidate.memoryId === 'string' && candidate.memoryId.trim()
          ? candidate.memoryId.trim()
          : undefined;
        const proposedAtMs = typeof candidate.proposedAtMs === 'number' && Number.isFinite(candidate.proposedAtMs)
          ? candidate.proposedAtMs
          : 0;
        memories.push({ statementKey, ...(memoryId ? { memoryId } : {}), proposedAtMs });
        if (memories.length >= RSI_PERSISTED_LEDGER_LIMIT) break;
      }
    }
    return { skills, memories };
  } catch {
    return { skills: [], memories: [] };
  }
};

export const writeRsiPersistedLedger = (
  ledger: RsiPersistedLedger,
  storage?: Pick<Storage, 'setItem'> | null
): void => {
  try {
    storage?.setItem(
      RSI_PERSISTED_LEDGER_STORAGE_KEY,
      JSON.stringify({
        skills: ledger.skills.slice(0, RSI_PERSISTED_LEDGER_LIMIT),
        memories: ledger.memories.slice(0, RSI_PERSISTED_LEDGER_LIMIT)
      })
    );
  } catch {
    // Storage may be unavailable or full.
  }
};

export const recordRsiSkillInLedger = (
  ledger: RsiPersistedLedger,
  skill: { skillId: string; name: string },
  nowMs = Date.now()
): RsiPersistedLedger => {
  const skillId = skill.skillId.trim();
  const name = normalizeRsiTextKey(skill.name);
  if (!skillId && !name) return ledger;
  const remaining = ledger.skills.filter((entry) => !matchesRsiSkillTarget(entry, { skillId, name }));
  return {
    ...ledger,
    skills: [{ skillId, name, savedAtMs: nowMs }, ...remaining].slice(0, RSI_PERSISTED_LEDGER_LIMIT)
  };
};

export const removeRsiSkillFromLedger = (
  ledger: RsiPersistedLedger,
  skill: { skillId?: string; name?: string }
): RsiPersistedLedger => {
  const nextSkills = ledger.skills.filter((entry) => !matchesRsiSkillTarget(entry, skill));
  return nextSkills.length === ledger.skills.length ? ledger : { ...ledger, skills: nextSkills };
};

export const recordRsiMemoryInLedger = (
  ledger: RsiPersistedLedger,
  statement: string,
  memoryId?: string,
  nowMs = Date.now()
): RsiPersistedLedger => {
  const statementKey = normalizeRsiMemoryStatementKey(statement);
  if (!statementKey) return ledger;
  const cleanId = memoryId?.trim() || undefined;
  const remaining = ledger.memories.filter((entry) =>
    entry.statementKey !== statementKey && (!cleanId || entry.memoryId !== cleanId)
  );
  return {
    ...ledger,
    memories: [{ statementKey, ...(cleanId ? { memoryId: cleanId } : {}), proposedAtMs: nowMs }, ...remaining]
      .slice(0, RSI_PERSISTED_LEDGER_LIMIT)
  };
};

export const removeRsiMemoryFromLedger = (
  ledger: RsiPersistedLedger,
  target: { statement?: string; memoryId?: string }
): RsiPersistedLedger => {
  const statementKey = normalizeRsiMemoryStatementKey(target.statement);
  const cleanId = target.memoryId?.trim() || '';
  if (!statementKey && !cleanId) return ledger;
  const nextMemories = ledger.memories.filter((entry) =>
    !(statementKey && entry.statementKey === statementKey)
    && !(cleanId && entry.memoryId === cleanId)
  );
  return nextMemories.length === ledger.memories.length ? ledger : { ...ledger, memories: nextMemories };
};

export const reconcileRsiLedgerWithSkills = (
  ledger: RsiPersistedLedger,
  skills: ReadonlyArray<{ id: string; name: string; source?: string }>
): RsiPersistedLedger => {
  const hasBuiltins = skills.some((skill) => skill.source === 'builtin');
  let nextSkills = hasBuiltins
    ? ledger.skills.filter((entry) => skills.some((skill) => matchesRsiSkillTarget(skill, entry)))
    : [...ledger.skills];
  let nextLedger: RsiPersistedLedger = { ...ledger, skills: nextSkills };
  for (const skill of skills) {
    if (skill.source !== 'user') continue;
    const isRsiSkill = skill.id.startsWith('rsi-') || skill.name.trim().startsWith('[RSI]');
    if (!isRsiSkill) continue;
    nextLedger = recordRsiSkillInLedger(nextLedger, { skillId: skill.id, name: skill.name });
  }
  return nextLedger;
};

export const reconcileRsiLedgerWithMemories = (
  ledger: RsiPersistedLedger,
  memories: ReadonlyArray<{ memoryId: string; statement: string; status: string }>
): RsiPersistedLedger => {
  const grouped = new Map<string, Array<{ memoryId: string; statement: string; status: string }>>();
  for (const memory of memories) {
    const key = normalizeRsiMemoryStatementKey(memory.statement);
    if (!key) continue;
    const list = grouped.get(key) ?? [];
    list.push(memory);
    grouped.set(key, list);
  }
  let nextMemories = [...ledger.memories];
  const pruneIds = new Set<string>();
  const pruneKeys = new Set<string>();
  for (const [statementKey, records] of grouped.entries()) {
    const live = records.find((record) => LIVE_MEMORY_STATUSES.has(record.status));
    if (live) continue;
    const hasInactive = records.some((record) => INACTIVE_MEMORY_STATUSES.has(record.status));
    if (!hasInactive) continue;
    pruneKeys.add(statementKey);
    for (const record of records) {
      if (record.memoryId) pruneIds.add(record.memoryId);
    }
  }
  nextMemories = nextMemories.filter((entry) =>
    !pruneKeys.has(entry.statementKey) && (!entry.memoryId || !pruneIds.has(entry.memoryId))
  );
  let nextLedger: RsiPersistedLedger = { ...ledger, memories: nextMemories };
  for (const [statementKey, records] of grouped.entries()) {
    const live = records.find((record) => LIVE_MEMORY_STATUSES.has(record.status));
    if (!live) continue;
    const isRsiMemory = statementKey.startsWith('RSI ')
      || statementKey.includes('防复发约束')
      || nextLedger.memories.some((entry) => entry.statementKey === statementKey || (live.memoryId && entry.memoryId === live.memoryId));
    if (!isRsiMemory) continue;
    nextLedger = recordRsiMemoryInLedger(nextLedger, statementKey, live.memoryId);
  }
  return nextLedger;
};

export const isRsiSkillDraftSaved = (
  target: { skillId?: string; name?: string } | undefined,
  options: {
    ledger: RsiPersistedLedger;
    runtimeSkills?: ReadonlyArray<{ id: string; name: string }>;
    alreadyCoveredSkillId?: string;
  }
): boolean => {
  if (!target || (!target.skillId && !target.name)) return false;
  if (
    options.alreadyCoveredSkillId
    && target.skillId
    && target.skillId !== 'rsi-report'
    && options.alreadyCoveredSkillId === target.skillId
  ) {
    return true;
  }
  if (options.runtimeSkills?.some((skill) => matchesRsiSkillTarget(skill, target))) {
    return true;
  }
  return options.ledger.skills.some((entry) => matchesRsiSkillTarget(entry, target));
};

export const isRsiMemoryStatementProposed = (
  statementOrKey: string | undefined,
  options: {
    ledger: RsiPersistedLedger;
    runtimeMemories?: ReadonlyArray<{ memoryId?: string; statement: string; status: string }>;
  }
): boolean => {
  const key = normalizeRsiMemoryStatementKey(statementOrKey);
  if (!key) return false;
  const matching = (options.runtimeMemories ?? []).filter(
    (memory) => normalizeRsiMemoryStatementKey(memory.statement) === key
  );
  if (matching.some((memory) => LIVE_MEMORY_STATUSES.has(memory.status))) return true;
  if (matching.length > 0) return false;
  return options.ledger.memories.some((entry) => entry.statementKey === key);
};
