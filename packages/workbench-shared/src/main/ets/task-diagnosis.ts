import { ExecutionRecord } from './policy-and-safety';
import { RoutingDecisionRecord, SessionMetrics } from './routing-and-metrics';
import {
  evaluateStoredTaskGitDelivery,
  HarmonyGitDeliveryGap,
  HarmonyGitStoredMessage
} from './git-delivery-contract';

export type TaskFailureCategory =
  | 'POLICY_OR_APPROVAL_DENIED'
  | 'LEASE_OR_SANDBOX_BLOCKED'
  | 'WEB_NETWORK_FAILURE'
  | 'SHELL_COMMAND_FAILURE'
  | 'TOOL_SCHEMA_OR_ARG_ERROR'
  | 'TOOL_RUNTIME_EXCEPTION'
  | 'MODEL_TRANSPORT'
  | 'DELIVERY_CONTRACT_UNFULFILLED'
  | 'PATCH_MISMATCH_LOOP'
  | 'PATH_ANOMALY_HIGH_TURNS';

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
  id?: string;
  priority?: string;
  shortNote?: string;
  targetSurface?: string;
  verificationProbe?: string;
}

export interface StoredRsiCohortItem {
  id: string;
  dimension: string;
  priority: string;
  title: string;
  action: string;
  shortNote: string;
  targetSurface: string;
  verificationProbe: string;
  affectedTaskCount: number;
  impactScore: number;
  sampleTitles: string[];
}

export interface StoredRsiCohortSummary {
  scannedTaskCount: number;
  errorTaskCount: number;
  highTurnTaskCount: number;
  totalToolFailures: number;
  topErrorCodes: ErrorCodeCount[];
  rsiBacklog: StoredRsiCohortItem[];
  topRsiShortNote: string;
  summaryMarkdown: string;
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
  if (
    lower.indexOf('tool_output_after_effect') >= 0 ||
    lower.indexOf('tool_output_too_large') >= 0 ||
    lower.indexOf('output exceeds configured limit') >= 0
  ) {
    return 'TOOL_SCHEMA_OR_ARG_ERROR';
  }
  if (tool === 'run_command' || lower.indexOf('exit code') >= 0 || lower.indexOf('退出码') >= 0) {
    return 'SHELL_COMMAND_FAILURE';
  }
  if (
    tool === 'edit_file' || tool === 'file.patch' ||
    lower.indexOf('patch_context_mismatch') >= 0 ||
    lower.indexOf('patch_target_not_found') >= 0 ||
    lower.indexOf('old_text_not_unique') >= 0 ||
    lower.indexOf('excerpt_not_found') >= 0 ||
    lower.indexOf('patch_match_count') >= 0 ||
    lower.indexOf('patch mismatch') >= 0
  ) {
    return 'PATCH_MISMATCH_LOOP';
  }
  if (
    lower.indexOf('invalid_json') >= 0 ||
    lower.indexOf('invalid json') >= 0 ||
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
  const matches = (text ?? '').match(/\b(?:WEB_[A-Z_]+|PATCH_[A-Z_]+|OLD_TEXT_NOT_UNIQUE|EXCERPT_[A-Z_]+|TOOL_[A-Z_]+|MODEL_[A-Z_]+|GIT_[A-Z_]+|HTTP[_\s]?(?:4\d\d|5\d\d))\b/g);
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
      id: 'rsi-web-lookup-resilience',
      priority: 'HIGH',
      dimension: 'Tool',
      title: '联网失败降级与早停',
      action: '对受阻域名触发熔断并改用替代公开数据源，避免重复抓取失败页面。',
      shortNote: '联网护栏：同域受阻触发熔断冷却并降级检索，补单测回归。',
      targetSurface: 'LocalNetworkTools / web-lookup',
      verificationProbe: '构造同域连续失败桩，验证熔断与降级路径生效。'
    });
  }
  if (has('PATCH_MISMATCH_LOOP')) {
    suggestions.push({
      id: 'rsi-patch-context-grounding',
      priority: 'HIGH',
      dimension: 'Harness',
      title: '补丁失配行号引导与分段精读',
      action: '对 edit_file / file.patch 失配返回邻近行号上下文与匹配计数，重试前强制分段读取目标行。',
      shortNote: '补丁护栏：失配返回邻近行号上下文，重试前分段精读并补单测。',
      targetSurface: 'text-patch / edit_file 工具反馈',
      verificationProbe: '构造行偏移或 CRLF 失配用例，验证返回 nearestMatches。'
    });
  }
  if (has('TOOL_SCHEMA_OR_ARG_ERROR')) {
    suggestions.push({
      id: 'rsi-tool-schema-json-repair',
      priority: 'HIGH',
      dimension: 'Harness',
      title: '工具参数容错与最小示例引导',
      action: '对非法 JSON 执行围栏与尾逗号容错修复，对 schema 校验失败返回最小合法参数示例。',
      shortNote: '工具契约：强化 JSON 容错与最小合法参数示例反馈并补单测。',
      targetSurface: 'tool-json-repair / 工具校验层',
      verificationProbe: '构造非法 JSON 与缺字段入参用例，确认返回合法示例。'
    });
  }
  if (has('SHELL_COMMAND_FAILURE')) {
    suggestions.push({
      id: 'rsi-command-budget-memory',
      priority: 'MEDIUM',
      dimension: 'Verifier',
      title: '命令退出码与环境前置检查',
      action: '在执行编译或测试前先校验工具链路径与超时预算，减少无效重试。',
      shortNote: '验收门禁：编译测试前校验工具链路径与超时预算，减少重试。',
      targetSurface: '命令执行桥 / 项目构建 Skill',
      verificationProbe: '在缺失依赖场景复跑，确认首轮返回清晰环境提示。'
    });
  }
  if (has('MODEL_TRANSPORT')) {
    suggestions.push({
      id: 'rsi-transport-resilience',
      priority: 'HIGH',
      dimension: 'Harness',
      title: '模型请求降级与上下文压缩',
      action: '对 429/503 启用退避重试，对视觉或推理参数不兼容请求自动回退。',
      shortNote: '传输容错：强化 429 退避冷却、上下文压缩与视觉模型自动回退。',
      targetSurface: 'LocalModelTransport / 路由降级层',
      verificationProbe: '模拟 429 与非视觉模型含图请求，验证退避与回退生效。'
    });
  }
  if (has('POLICY_OR_APPROVAL_DENIED') || has('LEASE_OR_SANDBOX_BLOCKED')) {
    suggestions.push({
      id: 'rsi-policy-visibility-contract',
      priority: 'MEDIUM',
      dimension: 'Prompt',
      title: '审批边界与工作区约束说明',
      action: '在调用高风险工具前先明确展示目标路径/URL 并遵守工作区边界。',
      shortNote: '审批规划：高风险动作前先明确目标路径/URL与回滚范围。',
      targetSurface: '审批说明文案 / 角色工作流',
      verificationProbe: '回放越界或未授权请求，确认返回清晰策略拒因。'
    });
  }
  if (has('DELIVERY_CONTRACT_UNFULFILLED')) {
    suggestions.push({
      id: 'rsi-delivery-git-evidence-gate',
      priority: 'HIGH',
      dimension: 'Verifier',
      title: '硬性交付契约与推送证据核验',
      action: '提交/推送类任务结束前必须校验真实的 git commit/push 或 sync_repo(mode="push") 成功证据，禁止静默收尾。',
      shortNote: '交付门禁：收尾前强校验 git 提交与推送回执，阻断未验证收尾。',
      targetSurface: 'git-delivery-contract / 交付验证器',
      verificationProbe: '构造缺失推送回执的提交任务，验证拦截并报原因码。'
    });
    suggestions.push({
      id: 'rsi-git-auth-channel-guidance',
      priority: 'MEDIUM',
      dimension: 'Tool',
      title: '补齐 Git PAT 凭据或 sync_repo push 通道',
      action: '遇到缺失推送凭据时直接指引在设置中配置 Git 访问令牌（PAT）或改用 sync_repo(mode="push")，避免盲目重试。',
      shortNote: '推送契约：缺失凭据直接指引 PAT 或受控同步，避免盲目重试。',
      targetSurface: 'git 工具反馈 / 凭据设置指引',
      verificationProbe: '模拟缺凭据 push 失败，验证直接返回配置指引。'
    });
  }
  if (has('PATH_ANOMALY_HIGH_TURNS')) {
    suggestions.push({
      id: 'rsi-exploration-budget-convergence',
      priority: 'MEDIUM',
      dimension: 'Prompt',
      title: '收敛高轮次探索预算与批量取证',
      action: '任务工具调用或消息轮次偏高，建议优先批量读取关键文件与符号索引，避免碎片化循环探索。',
      shortNote: '探索预算：优先批量读取与符号检索，收敛高轮次碎片化循环。',
      targetSurface: '提示词工作流 / 上下文压缩策略',
      verificationProbe: '对比优化前后工具调用轮次与首轮定位准确率。'
    });
  }
  if (suggestions.length === 0) {
    suggestions.push({
      id: 'rsi-baseline-skill-distill',
      priority: 'LOW',
      dimension: 'Skill',
      title: '补充任务复盘与验证清单',
      action: '将该类任务的关键检查步骤沉淀为本地 Skill，提升一次通过率。',
      shortNote: '基线沉淀：将关键检查步骤整理为本地待审 Skill 提升通过率。',
      targetSurface: '本地 Skill / 验收回归基线',
      verificationProbe: '在同类任务复测确认一次通过且无权限扩张。'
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

  const toolFailureCounts: Record<string, number> = {};
  let repeatedFailureTool = '';
  for (let i = 0; i < task.messages.length; i += 1) {
    const msg = task.messages[i];
    const safeText = redactDiagnosticText(msg.text ?? '');
    const status = (msg.status ?? '').toLowerCase();
    if (msg.role === 'tool') {
      toolCalls += 1;
      if (status === 'error' || status === 'failed' || status === 'denied') {
        toolFailures += 1;
        const tKey = (msg.toolName || msg.title || 'tool').trim();
        const nextCount = (toolFailureCounts[tKey] ?? 0) + 1;
        toolFailureCounts[tKey] = nextCount;
        if (nextCount >= 2 && !repeatedFailureTool) {
          repeatedFailureTool = tKey;
        }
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

  const storedMessages: HarmonyGitStoredMessage[] = [];
  for (let i = 0; i < task.messages.length; i += 1) {
    const m = task.messages[i];
    storedMessages.push({
      role: m.role,
      text: m.text,
      status: m.status,
      toolName: m.toolName
    });
  }
  const deliveryGap: HarmonyGitDeliveryGap | undefined = evaluateStoredTaskGitDelivery(
    task.title ?? '',
    task.incomplete === true,
    storedMessages
  );
  if (deliveryGap) {
    addCategory('DELIVERY_CONTRACT_UNFULFILLED');
    addCode(deliveryGap.reasonCode);
    timelineHighlights.push('[交付契约未满足:' + deliveryGap.reasonCode + '] ' + deliveryGap.message);
  }

  const isHighTurns = toolCalls >= 12 || task.messages.length >= 30;
  if (isHighTurns) {
    addCategory('PATH_ANOMALY_HIGH_TURNS');
  }

  const preliminarySignals: string[] = [];
  if (deliveryGap) {
    preliminarySignals.push('检测到硬性交付契约未满足（' + deliveryGap.reasonCode + '）：' + deliveryGap.message);
  }
  if (repeatedFailureTool) {
    preliminarySignals.push('检测到工具「' + repeatedFailureTool + '」在同一任务中重复失败，建议排查循环重试与早停策略。');
  }
  if (isHighTurns) {
    preliminarySignals.push('检测到高轮次路径异常（消息 ' + String(task.messages.length) + ' 条，工具调用 ' + String(toolCalls) + ' 次）。');
  }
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
  let rsiShortNote = firstRsi.shortNote ? firstRsi.shortNote : (firstRsi.dimension + '：' + firstRsi.title);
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
    const hasErrors = report.toolFailures > 0 || report.systemErrors > 0 || report.errorCodes.length > 0;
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

export function buildDiagnosisRsiEvolutionPrompt(reportMarkdown: string, targetTaskTitle?: string): string {
  const shortcuts = extractDiagnosisReportShortcuts(reportMarkdown);
  const lines: string[] = [
    '请基于以下 DDA 诊断报告执行系统性 RSI（递归自我改进）防复发演进，并补充定向回归测试：'
  ];
  if (targetTaskTitle) {
    lines.push('关联任务：' + redactDiagnosticText(targetTaskTitle));
  }
  if (shortcuts && shortcuts.rsiImprovement) {
    lines.push('RSI 演进目标：' + redactDiagnosticText(shortcuts.rsiImprovement));
  }
  if (shortcuts && shortcuts.targetFiles.length > 0) {
    lines.push('重点改造面：' + shortcuts.targetFiles.join(', '));
  }
  lines.push('要求：区分单点 Bug 修复与系统性防复发护栏，改动保持最小闭环并通过定向测试验证。');
  lines.push('');
  lines.push(redactDiagnosticText((reportMarkdown ?? '').slice(0, 3200)));
  return lines.join('\n');
}

function rsiPriorityWeight(priority: string): number {
  if (priority === 'HIGH') {
    return 5;
  }
  if (priority === 'MEDIUM') {
    return 2;
  }
  return 0;
}

export function aggregateStoredTasksRsi(tasks: DiagnosableTaskInput[]): StoredRsiCohortSummary {
  const safeTasks: DiagnosableTaskInput[] = Array.isArray(tasks) ? tasks : [];
  let errorTaskCount = 0;
  let highTurnTaskCount = 0;
  let totalToolFailures = 0;

  const codeCounts: Record<string, number> = {};
  const codeOrder: string[] = [];

  const rsiBuckets: Record<string, StoredRsiCohortItem> = {};
  const rsiOrder: string[] = [];

  for (let i = 0; i < safeTasks.length; i += 1) {
    const task = safeTasks[i];
    const report = inspectStoredTaskDiagnostics(task);
    totalToolFailures += report.toolFailures;
    const hasErr = report.toolFailures > 0 || report.systemErrors > 0 || report.categories.indexOf('DELIVERY_CONTRACT_UNFULFILLED') >= 0;
    if (hasErr) {
      errorTaskCount += 1;
    }
    if (report.categories.indexOf('PATH_ANOMALY_HIGH_TURNS') >= 0) {
      highTurnTaskCount += 1;
    }
    for (let j = 0; j < report.errorCodes.length; j += 1) {
      const code = report.errorCodes[j];
      if (codeCounts[code] === undefined) {
        codeCounts[code] = 0;
        codeOrder.push(code);
      }
      codeCounts[code] += 1;
    }
    const safeTitle = redactDiagnosticText(task.title || task.threadId).slice(0, 50);
    for (let k = 0; k < report.rsiSuggestions.length; k += 1) {
      const sug = report.rsiSuggestions[k];
      const key = sug.id || (sug.dimension + ':' + sug.title);
      if (rsiBuckets[key] === undefined) {
        const prio = sug.priority || 'MEDIUM';
        const noteRaw = sug.shortNote || (sug.dimension + '：' + sug.title);
        rsiBuckets[key] = {
          id: key,
          dimension: sug.dimension,
          priority: prio,
          title: sug.title,
          action: sug.action,
          shortNote: noteRaw.length > 50 ? noteRaw.slice(0, 50) : noteRaw,
          targetSurface: sug.targetSurface || 'Harness / Workflow',
          verificationProbe: sug.verificationProbe || '补充对应回归单测验证防复发效果。',
          affectedTaskCount: 0,
          impactScore: 0,
          sampleTitles: []
        };
        rsiOrder.push(key);
      }
      const bucket = rsiBuckets[key];
      bucket.affectedTaskCount += 1;
      if (bucket.affectedTaskCount >= 2 && bucket.priority === 'MEDIUM') {
        bucket.priority = 'HIGH';
      }
      if (bucket.sampleTitles.length < 3 && bucket.sampleTitles.indexOf(safeTitle) < 0) {
        bucket.sampleTitles.push(safeTitle);
      }
      bucket.impactScore = bucket.affectedTaskCount * 10 + rsiPriorityWeight(bucket.priority);
    }
  }

  const topErrorCodes: ErrorCodeCount[] = [];
  for (let i = 0; i < codeOrder.length; i += 1) {
    const code = codeOrder[i];
    topErrorCodes.push({ code, count: codeCounts[code] });
  }
  topErrorCodes.sort((a: ErrorCodeCount, b: ErrorCodeCount) => b.count - a.count);

  const rsiBacklog: StoredRsiCohortItem[] = [];
  for (let i = 0; i < rsiOrder.length; i += 1) {
    rsiBacklog.push(rsiBuckets[rsiOrder[i]]);
  }
  rsiBacklog.sort((a: StoredRsiCohortItem, b: StoredRsiCohortItem) => b.impactScore - a.impactScore);

  const boundedBacklog = rsiBacklog.slice(0, 10);
  const topRsiShortNote = boundedBacklog.length > 0
    ? boundedBacklog[0].shortNote
    : '无需 RSI 改造：未见重复系统性故障。';

  const mdLines: string[] = [
    '# DDA 跨任务 RSI 聚合复盘摘要（已脱敏）',
    '',
    '- 扫描任务：' + String(safeTasks.length) + ' | 含错误任务：' + String(errorTaskCount) + ' | 高轮次任务：' + String(highTurnTaskCount) + ' | 工具失败总计：' + String(totalToolFailures),
    '',
    '## RSI 改进清单'
  ];
  if (boundedBacklog.length === 0) {
    mdLines.push('- 暂无可聚类的 RSI 演进项。');
  } else {
    for (let i = 0; i < boundedBacklog.length; i += 1) {
      const item = boundedBacklog[i];
      mdLines.push('- [' + item.priority + '][' + item.dimension + '] ' + item.title + '（影响 ' + String(item.affectedTaskCount) + ' 任务 · 收益分 ' + String(item.impactScore) + '）：' + item.action);
    }
  }
  mdLines.push('');
  mdLines.push('- 手打 RSI 改进：' + topRsiShortNote);

  return {
    scannedTaskCount: safeTasks.length,
    errorTaskCount,
    highTurnTaskCount,
    totalToolFailures,
    topErrorCodes: topErrorCodes.slice(0, 10),
    rsiBacklog: boundedBacklog,
    topRsiShortNote,
    summaryMarkdown: mdLines.join('\n')
  };
}
