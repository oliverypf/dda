import { ExecutionRecord } from './policy-and-safety';
import { RoutingDecisionRecord, SessionMetrics } from './routing-and-metrics';

export type TaskFailureCategory =
  | 'POLICY_OR_APPROVAL_DENIED'
  | 'LEASE_OR_SANDBOX_BLOCKED'
  | 'WEB_NETWORK_FAILURE'
  | 'SHELL_COMMAND_FAILURE'
  | 'TOOL_SCHEMA_OR_ARG_ERROR'
  | 'TOOL_RUNTIME_EXCEPTION'
  | 'MODEL_TRANSPORT';

export interface DiagnosableMessageInput {
  id: string;
  role: string;
  text: string;
  title?: string;
  status?: string;
  toolName?: string;
  createdAtMs?: number;
  durationMs?: number;
  networkTarget?: string;
}

export interface DiagnosableTaskInput {
  threadId: string;
  title: string;
  projectId?: string;
  projectName?: string;
  updatedAtMs?: number;
  createdAtMs?: number;
  incomplete?: boolean;
  attentionState?: string;
  composerModel?: string;
  messages: DiagnosableMessageInput[];
  metrics?: SessionMetrics;
  executionRecords?: ExecutionRecord[];
  routingDecisions?: RoutingDecisionRecord[];
}

export interface RsiSuggestion {
  dimension: string; // 'Harness' | 'Prompt' | 'Tool' | 'Verifier' | 'Skill'
  title: string;
  action: string;
}

export interface StoredTaskDiagnosticReport {
  threadId: string;
  title: string;
  totalMessages: number;
  toolCalls: number;
  toolFailures: number;
  systemErrors: number;
  errorCodes: string[];
  categories: TaskFailureCategory[];
  preliminarySignals: string[];
  timelineHighlights: string[];
  rsiSuggestions: RsiSuggestion[];
  rsiShortNote: string;
  offlineHandoffMarkdown: string;
}

export interface ErrorCodeCount {
  code: string;
  count: number;
}

export interface DiagnosisReportShortcuts {
  conclusion: string;
  rsiImprovement: string;
  isCodeFixable: boolean;
  targetFiles: string[];
}

export function redactDiagnosticText(text: string): string {
  if (!text) {
    return '';
  }
  let output = text;
  output = output.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');
  output = output.replace(/(Authorization\s*:\s*Bearer\s+)[^\s"'`]+/gi, '$1[REDACTED_TOKEN]');
  output = output.replace(/(Bearer\s+)[A-Za-z0-9._-]{12,}/gi, '$1[REDACTED_TOKEN]');
  output = output.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, 'sk-[REDACTED]');
  output = output.replace(/([?&](?:api_?key|token|access_token|secret|key|auth)=)[^&\s"'`]+/gi, '$1[REDACTED]');
  return output;
}

export function classifyTaskFailure(text: string, toolName?: string): TaskFailureCategory {
  const lower = (text ?? '').toLowerCase();
  const tool = (toolName ?? '').toLowerCase();
  if (lower.indexOf('denied') >= 0 || lower.indexOf('拒绝') >= 0 || lower.indexOf('approval') >= 0 || lower.indexOf('未授权') >= 0) {
    return 'POLICY_OR_APPROVAL_DENIED';
  }
  if (lower.indexOf('sandbox') >= 0 || lower.indexOf('沙箱') >= 0 || lower.indexOf('workspace') >= 0 && lower.indexOf('outside') >= 0 || lower.indexOf('lease') >= 0) {
    return 'LEASE_OR_SANDBOX_BLOCKED';
  }
  if (
    tool === 'web_search' || tool === 'web_fetch' ||
    lower.indexOf('web_url_circuit_open') >= 0 ||
    lower.indexOf('web_source_challenge') >= 0 ||
    lower.indexOf('web_redirect_blocked') >= 0 ||
    lower.indexOf('etimedout') >= 0 || lower.indexOf('econnrefused') >= 0 ||
    lower.indexOf('network') >= 0 || lower.indexOf('网络') >= 0
  ) {
    return 'WEB_NETWORK_FAILURE';
  }
  if (tool === 'run_command' || lower.indexOf('exit code') >= 0 || lower.indexOf('退出码') >= 0) {
    return 'SHELL_COMMAND_FAILURE';
  }
  if (
    lower.indexOf('invalid_json') >= 0 ||
    lower.indexOf('invalid json') >= 0 ||
    lower.indexOf('patch_match_count') >= 0 ||
    lower.indexOf('schema') >= 0 ||
    lower.indexOf('missing required') >= 0
  ) {
    return 'TOOL_SCHEMA_OR_ARG_ERROR';
  }
  if (
    lower.indexOf('http 4') >= 0 || lower.indexOf('http 5') >= 0 ||
    lower.indexOf('429') >= 0 || lower.indexOf('503') >= 0 ||
    lower.indexOf('context_length') >= 0 || lower.indexOf('rate limit') >= 0 ||
    lower.indexOf('vision') >= 0 || lower.indexOf('多模态') >= 0
  ) {
    return 'MODEL_TRANSPORT';
  }
  return 'TOOL_RUNTIME_EXCEPTION';
}

function extractErrorCodesFromText(text: string): string[] {
  const codes: string[] = [];
  const seen: Record<string, boolean> = {};
  const matches = (text ?? '').match(/\b(?:WEB_[A-Z_]+|PATCH_[A-Z_]+|TOOL_[A-Z_]+|MODEL_[A-Z_]+|HTTP[_\s]?(?:4\d\d|5\d\d))\b/g);
  if (matches) {
    for (let i = 0; i < matches.length; i += 1) {
      const normalized = matches[i].replace(/\s+/g, '_');
      if (!seen[normalized]) {
        seen[normalized] = true;
        codes.push(normalized);
      }
    }
  }
  return codes;
}

function buildRsiSuggestions(categories: TaskFailureCategory[]): RsiSuggestion[] {
  const suggestions: RsiSuggestion[] = [];
  const has = (cat: TaskFailureCategory): boolean => categories.indexOf(cat) >= 0;

  if (has('WEB_NETWORK_FAILURE')) {
    suggestions.push({
      dimension: 'Tool',
      title: '联网失败降级与早停',
      action: '对受阻域名触发熔断并改用替代公开数据源，避免重复抓取失败页面。'
    });
  }
  if (has('TOOL_SCHEMA_OR_ARG_ERROR')) {
    suggestions.push({
      dimension: 'Harness',
      title: '工具参数容错与行号引导',
      action: '对 edit_file 失配返回邻近行号上下文，对非法 JSON 返回参数示例。'
    });
  }
  if (has('SHELL_COMMAND_FAILURE')) {
    suggestions.push({
      dimension: 'Verifier',
      title: '命令退出码与环境前置检查',
      action: '在执行编译或测试前先校验工具链路径与超时预算，减少无效重试。'
    });
  }
  if (has('MODEL_TRANSPORT')) {
    suggestions.push({
      dimension: 'Harness',
      title: '模型请求降级与上下文压缩',
      action: '对 429/503 启用退避重试，对视觉或推理参数不兼容请求自动回退。'
    });
  }
  if (has('POLICY_OR_APPROVAL_DENIED') || has('LEASE_OR_SANDBOX_BLOCKED')) {
    suggestions.push({
      dimension: 'Prompt',
      title: '审批边界与工作区约束说明',
      action: '在调用高风险工具前先明确展示目标路径/URL 并遵守工作区边界。'
    });
  }
  if (suggestions.length === 0) {
    suggestions.push({
      dimension: 'Skill',
      title: '补充任务复盘与验证清单',
      action: '将该类任务的关键检查步骤沉淀为本地 Skill，提升一次通过率。'
    });
  }
  return suggestions;
}

export function inspectStoredTaskDiagnostics(task: DiagnosableTaskInput): StoredTaskDiagnosticReport {
  let toolCalls = 0;
  let toolFailures = 0;
  let systemErrors = 0;
  const codeSet: Record<string, boolean> = {};
  const errorCodes: string[] = [];
  const catSet: Record<string, boolean> = {};
  const categories: TaskFailureCategory[] = [];
  const timelineHighlights: string[] = [];

  const addCode = (code: string): void => {
    if (code && !codeSet[code]) {
      codeSet[code] = true;
      errorCodes.push(code);
    }
  };
  const addCategory = (cat: TaskFailureCategory): void => {
    if (!catSet[cat]) {
      catSet[cat] = true;
      categories.push(cat);
    }
  };

  for (let i = 0; i < task.messages.length; i += 1) {
    const msg = task.messages[i];
    const safeText = redactDiagnosticText(msg.text ?? '');
    const status = (msg.status ?? '').toLowerCase();
    if (msg.role === 'tool') {
      toolCalls += 1;
      if (status === 'error' || status === 'failed' || status === 'denied') {
        toolFailures += 1;
        const cat = classifyTaskFailure(safeText, msg.toolName);
        addCategory(cat);
        addCode(cat);
        const extracted = extractErrorCodesFromText(safeText);
        for (let j = 0; j < extracted.length; j += 1) {
          addCode(extracted[j]);
        }
        const snippet = safeText.replace(/\s+/g, ' ').trim().slice(0, 140);
        timelineHighlights.push('[工具失败:' + (msg.toolName || msg.title || 'tool') + '] ' + snippet);
      }
    } else if (msg.role === 'system' && (status === 'error' || safeText.indexOf('失败') >= 0 || safeText.indexOf('错误') >= 0 || safeText.indexOf('HTTP') >= 0)) {
      systemErrors += 1;
      const cat = classifyTaskFailure(safeText);
      addCategory(cat);
      addCode(cat);
      const extracted = extractErrorCodesFromText(safeText);
      for (let j = 0; j < extracted.length; j += 1) {
        addCode(extracted[j]);
      }
      const snippet = safeText.replace(/\s+/g, ' ').trim().slice(0, 140);
      timelineHighlights.push('[系统异常] ' + snippet);
    }
  }

  const preliminarySignals: string[] = [];
  if (toolFailures > 0) {
    preliminarySignals.push('检测到 ' + String(toolFailures) + ' 次工具执行失败（总调用 ' + String(toolCalls) + ' 次）。');
  }
  if (systemErrors > 0) {
    preliminarySignals.push('检测到 ' + String(systemErrors) + ' 条系统/传输层错误日志。');
  }
  if (task.incomplete) {
    preliminarySignals.push('该任务处于未完成或中断状态，可检查续跑上下文与最后失败步骤。');
  }
  if (preliminarySignals.length === 0) {
    preliminarySignals.push('未发现显式工具/系统报错，建议重点检查模型输出质量与提示词约束。');
  }

  const rsiSuggestions = buildRsiSuggestions(categories);
  const firstRsi = rsiSuggestions[0];
  let rsiShortNote = firstRsi.dimension + '：' + firstRsi.title;
  if (rsiShortNote.length > 50) {
    rsiShortNote = rsiShortNote.slice(0, 50);
  }

  const mdLines: string[] = [
    '# DDA 任务原始脱敏诊断摘要',
    '',
    '- 任务标题：' + redactDiagnosticText(task.title || '未命名任务'),
    '- 线程 ID：' + task.threadId,
    '- 消息总数：' + String(task.messages.length) + ' | 工具调用：' + String(toolCalls) + ' | 工具失败：' + String(toolFailures) + ' | 系统错误：' + String(systemErrors),
    '- 错误分类：' + (errorCodes.length > 0 ? errorCodes.join(', ') : '无显式错误码'),
    '',
    '## 初步信号'
  ];
  for (let i = 0; i < preliminarySignals.length; i += 1) {
    mdLines.push('- ' + preliminarySignals[i]);
  }
  mdLines.push('');
  mdLines.push('## 失败时间线摘录（已脱敏）');
  if (timelineHighlights.length === 0) {
    mdLines.push('- 无失败时间线记录');
  } else {
    const slice = timelineHighlights.slice(-12);
    for (let i = 0; i < slice.length; i += 1) {
      mdLines.push('- ' + slice[i]);
    }
  }
  mdLines.push('');
  mdLines.push('## RSI 递归自我改进建议');
  for (let i = 0; i < rsiSuggestions.length; i += 1) {
    mdLines.push('- [' + rsiSuggestions[i].dimension + '] ' + rsiSuggestions[i].title + '：' + rsiSuggestions[i].action);
  }
  mdLines.push('');
  mdLines.push('- 手打 RSI 改进：' + rsiShortNote);

  return {
    threadId: task.threadId,
    title: task.title,
    totalMessages: task.messages.length,
    toolCalls,
    toolFailures,
    systemErrors,
    errorCodes,
    categories,
    preliminarySignals,
    timelineHighlights: timelineHighlights.slice(-12),
    rsiSuggestions,
    rsiShortNote,
    offlineHandoffMarkdown: mdLines.join('\n')
  };
}

export function filterDiagnosableTasks(
  tasks: DiagnosableTaskInput[],
  mode: string,
  searchQuery: string,
  currentProjectId: string,
  selectedErrorCode: string
): DiagnosableTaskInput[] {
  const query = (searchQuery ?? '').trim().toLowerCase();
  const wantedCode = (selectedErrorCode ?? '').trim();
  const result: DiagnosableTaskInput[] = [];

  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i];
    const report = inspectStoredTaskDiagnostics(task);
    const hasErrors = report.toolFailures > 0 || report.systemErrors > 0;
    const needsAttention = hasErrors || !!task.incomplete || task.attentionState === 'approval';

    if (mode === 'errors' && !hasErrors) {
      continue;
    }
    if (mode === 'attention' && !needsAttention) {
      continue;
    }
    if (mode === 'project' && currentProjectId && (task.projectId ?? '') !== currentProjectId) {
      continue;
    }
    if (wantedCode && report.errorCodes.indexOf(wantedCode) < 0) {
      continue;
    }
    if (query) {
      const haystack = (
        (task.title ?? '') + ' ' +
        (task.projectName ?? '') + ' ' +
        report.errorCodes.join(' ')
      ).toLowerCase();
      if (haystack.indexOf(query) < 0) {
        continue;
      }
    }
    result.push(task);
  }
  return result;
}

export function summarizeDiagnosisErrorCodes(tasks: DiagnosableTaskInput[]): ErrorCodeCount[] {
  const counts: Record<string, number> = {};
  const order: string[] = [];
  for (let i = 0; i < tasks.length; i += 1) {
    const report = inspectStoredTaskDiagnostics(tasks[i]);
    for (let j = 0; j < report.errorCodes.length; j += 1) {
      const code = report.errorCodes[j];
      if (counts[code] === undefined) {
        counts[code] = 0;
        order.push(code);
      }
      counts[code] += 1;
    }
  }
  const items: ErrorCodeCount[] = [];
  for (let i = 0; i < order.length; i += 1) {
    items.push({ code: order[i], count: counts[order[i]] });
  }
  items.sort((a: ErrorCodeCount, b: ErrorCodeCount) => b.count - a.count);
  return items.slice(0, 10);
}

export function buildTaskDiagnosisDisplayPrompt(targetTitle: string, depth: string): string {
  const suffix = depth === 'deep' ? '（深度定位）' : '（标准定位）';
  return '问题定位：' + (targetTitle.trim() || '当前任务') + suffix;
}

export function buildHarmonyTaskDiagnosisPrompt(
  report: StoredTaskDiagnosticReport,
  userSymptom: string,
  depth: string
): string {
  const lines: string[] = [
    '[DDA_DIAGNOSE_TASK]',
    '请作为 DDA 问题定位与递归自我改进（RSI）专家，对目标任务执行根因定位。',
    '可优先调用只读工具 `diagnose_task`（传入 thread_id="' + report.threadId + '"）核对本地脱敏诊断数据，必要时只读检查相关源码。',
    '定位模式：' + (depth === 'deep' ? '深度定位（包含源码级根因定位与修复方案）' : '标准定位（聚焦关键失败点与可落地改进）'),
    userSymptom.trim() ? ('用户补充现象：' + redactDiagnosticText(userSymptom.trim())) : '用户补充现象：未额外补充，请基于日志与时间线定位。',
    '',
    '请严格输出以下 6 个章节的 Markdown 报告：',
    '# DDA 任务问题根因定位报告（已脱敏）',
    '## 1. 任务与现象摘要',
    '## 2. 失败时间线与关键证据',
    '## 3. 根因分析',
    '## 4. 可落地的修复方案（若涉及代码修改请列出目标文件路径）',
    '## 5. RSI 递归自我改进建议（Harness / Prompt / Tool / Verifier / Skill）',
    '## 6. 一句话总结',
    '- 手打定位结论：<50字以内高度概括根因>',
    '- 手打 RSI 改进：<50字以内高度概括系统级改进>',
    '',
    '以下为离线脱敏预检摘要：',
    report.offlineHandoffMarkdown
  ];
  return lines.join('\n');
}

export function extractDiagnosisReportShortcuts(markdown: string): DiagnosisReportShortcuts | undefined {
  const text = (markdown ?? '').trim();
  if (!text || text.indexOf('# DDA 任务问题根因定位报告') < 0) {
    return undefined;
  }
  const conclusionMatch = /手打定位结论[：:]\s*([^\n]+)/.exec(text);
  const rsiMatch = /手打\s*RSI\s*改进[：:]\s*([^\n]+)/.exec(text);
  const conclusion = conclusionMatch ? conclusionMatch[1].trim() : '';
  const rsiImprovement = rsiMatch ? rsiMatch[1].trim() : '';

  const targetFiles: string[] = [];
  const seen: Record<string, boolean> = {};
  const fileRe = /`((?:entry|packages|desktop|runtime|gateway|linux-cli)\/[A-Za-z0-9_./-]+\.(?:ets|ts|mjs|js|json5?))`/g;
  let match: RegExpExecArray | null = fileRe.exec(text);
  while (match !== null) {
    if (!seen[match[1]]) {
      seen[match[1]] = true;
      targetFiles.push(match[1]);
    }
    match = fileRe.exec(text);
  }

  const isCodeFixable = targetFiles.length > 0 ||
    text.indexOf('代码修改') >= 0 ||
    text.indexOf('修复方案') >= 0;

  return {
    conclusion,
    rsiImprovement,
    isCodeFixable,
    targetFiles
  };
}

export function buildDiagnosisFixTaskPrompt(reportMarkdown: string, targetTaskTitle?: string): string {
  const shortcuts = extractDiagnosisReportShortcuts(reportMarkdown);
  const lines: string[] = [
    '请根据以下 DDA 问题定位报告执行代码修复与回归验证：',
    targetTaskTitle ? ('关联问题任务：' + targetTaskTitle) : ''
  ];
  if (shortcuts && shortcuts.conclusion) {
    lines.push('定位结论：' + shortcuts.conclusion);
  }
  if (shortcuts && shortcuts.targetFiles.length > 0) {
    lines.push('重点关注文件：' + shortcuts.targetFiles.join(', '));
  }
  lines.push('');
  lines.push(reportMarkdown.slice(0, 3600));
  return lines.filter((line: string) => line !== undefined).join('\n');
}
