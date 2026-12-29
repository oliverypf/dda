import { splitInlineThinking } from './routing-and-metrics';
import { toolActionLabel } from './policy-and-safety';

export const TOOL_OUTCOME_OK: string = 'OK';
export const TOOL_OUTCOME_EXPECTED_MISS: string = 'EXPECTED_MISS';
export const TOOL_OUTCOME_BLOCKED: string = 'BLOCKED';
export const TOOL_OUTCOME_HARD_FAILURE: string = 'HARD_FAILURE';

export interface HarmonyTimelineMessageInput {
  id: string;
  sourceMessageId?: string;
  role: string;
  text: string;
  title?: string;
  status?: string;
  thinkingText?: string;
  thinkingDurationMs?: number;
  toolName?: string;
  createdAtMs?: number;
  runId?: string;
  durationMs?: number;
  outcomeClass?: string;
  errorCode?: string;
  subagentLabel?: string;
  networkTarget?: string;
}

export interface HarmonyTimelineGroupOptions {
  liveTaskActive?: boolean;
  activeToolIds?: string[];
  activeThinkingId?: string;
  awaitingApprovalToolId?: string;
  expandedGroupKeys?: string[];
  collapsedGroupKeys?: string[];
  expandedThinkingIds?: string[];
  collapsedThinkingIds?: string[];
  expandedSingleToolIds?: string[];
  collapsedSingleToolIds?: string[];
}

export interface HarmonyTimelineGroupEntry {
  id: string;
  isGroup: boolean;
  groupKey?: string;
  groupExpanded?: boolean;
  groupAutoOpen?: boolean;
  groupActive?: boolean;
  awaitingApproval?: boolean;
  groupStatus?: string;
  groupSummary?: string;
  stepProgressLabel?: string;
  failedCount?: number;
  expectedMissCount?: number;
  blockedCount?: number;
  completedCount?: number;
  thinkingCount?: number;
  thinkingDurationMs?: number;
  groupItems?: HarmonyTimelineMessageInput[];
  messageId?: string;
  hideThinking?: boolean;
}

interface LabelCountEntry {
  label: string;
  count: number;
}

interface ProcessSubSlice {
  items: HarmonyTimelineMessageInput[];
  liveTail: boolean;
}

const CANONICAL_TOOL_NAMES: Record<string, string> = {
  'list_directory': 'list_directory',
  'workspace.list': 'list_directory',
  'workspace_list': 'list_directory',
  'read_file': 'read_file',
  'file.read': 'read_file',
  'workspace.read': 'read_file',
  'workspace_read': 'read_file',
  'create_file': 'create_file',
  'file.write': 'create_file',
  'file_write': 'create_file',
  'edit_file': 'edit_file',
  'file.patch': 'edit_file',
  'file_patch': 'edit_file',
  'delete_file': 'delete_file',
  'rename_file': 'rename_file',
  'search_files': 'search_files',
  'workspace.grep': 'search_files',
  'workspace_grep': 'search_files',
  'find_files': 'find_files',
  'workspace.find': 'find_files',
  'workspace_find': 'find_files',
  'run_command': 'run_command',
  'shell.execute': 'run_command',
  'shell_execute': 'run_command',
  'test.execute': 'run_command',
  'ask_user': 'ask_user',
  'user.clarify': 'ask_user',
  'user_clarify': 'ask_user',
  'ocr_extract_text': 'ocr_extract_text',
  'diagnose_task': 'diagnose_task',
  'web_search': 'web_search',
  'web.search': 'web_search',
  'web_fetch': 'web_fetch',
  'web.fetch': 'web_fetch',
  'sync_repo': 'sync_repo',
  'schedule_list': 'schedule_list',
  'schedule.list': 'schedule_list',
  'schedule_get': 'schedule_get',
  'schedule.get': 'schedule_get',
  'schedule_create': 'schedule_create',
  'schedule.create': 'schedule_create',
  'schedule_update': 'schedule_update',
  'schedule.update': 'schedule_update',
  'schedule_delete': 'schedule_delete',
  'schedule.delete': 'schedule_delete',
  'connector_list': 'connector_list',
  'connector.list': 'connector_list',
  'connector_call': 'connector_call',
  'connector.call': 'connector_call',
  'council_list': 'council_list',
  'council.list': 'council_list',
  'council_get': 'council_get',
  'council.get': 'council_get',
  'council_create': 'council_create',
  'council.create': 'council_create',
  'council_update': 'council_update',
  'council.update': 'council_update',
  'council_delete': 'council_delete',
  'council.delete': 'council_delete',
  'council_convene': 'council_convene',
  'council.convene': 'council_convene',
  'council_read_transcript': 'council_read_transcript',
  'council.read_transcript': 'council_read_transcript',
  'subagent_run_parallel': 'subagent_run_parallel',
  'subagent.run_parallel': 'subagent_run_parallel',
  'subagent_wait': 'subagent_wait',
  'subagent.wait': 'subagent_wait',
  'subagent_followup': 'subagent_followup',
  'subagent.followup': 'subagent_followup',
  'subagent_interrupt': 'subagent_interrupt',
  'subagent.interrupt': 'subagent_interrupt',
  'subagent_integrate': 'subagent_integrate',
  'subagent.integrate': 'subagent_integrate',
  'skill_list': 'skill_list',
  'skill.list': 'skill_list',
  'skill_get': 'skill_get',
  'skill.get': 'skill_get',
  'skill_create': 'skill_create',
  'skill.create': 'skill_create',
  'skill_update': 'skill_update',
  'skill.update': 'skill_update',
  'skill_delete': 'skill_delete',
  'skill.delete': 'skill_delete',
  'memory_search': 'memory_search',
  'memory.search': 'memory_search',
  'memory_write': 'memory_write',
  'memory.write': 'memory_write',
  'read_many_files': 'read_many_files',
  'workspace.read_many': 'read_many_files',
  'workspace_read_many': 'read_many_files',
  'focus_file': 'focus_file',
  'workspace.focus': 'focus_file',
  'workspace_focus': 'focus_file',
  'file_diff': 'file_diff',
  'file.diff': 'file_diff',
  'repo_overview': 'repo_overview',
  'workspace.repo_overview': 'repo_overview',
  'workspace_repo_overview': 'repo_overview',
  'workspace_impact': 'workspace_impact',
  'workspace.impact': 'workspace_impact',
  'task_plan': 'task_plan',
  'task.plan': 'task_plan',
  'inspect_binary': 'inspect_binary',
  'workspace.inspect_binary': 'inspect_binary',
  'workspace_inspect_binary': 'inspect_binary',
  'kernel_exec': 'kernel_exec',
  'kernel.exec': 'kernel_exec',
  'browser_open': 'browser_open',
  'browser.open': 'browser_open',
  'browser_interact': 'browser_interact',
  'browser.interact': 'browser_interact',
  'presentation_plan_storyline': 'presentation_plan_storyline',
  'presentation.plan_storyline': 'presentation_plan_storyline',
  'presentation_build': 'presentation_build',
  'presentation.build': 'presentation_build',
  'presentation_patch': 'presentation_patch',
  'presentation.patch': 'presentation_patch',
  'presentation_inspect': 'presentation_inspect',
  'presentation.inspect': 'presentation_inspect',
  'presentation_inspect_sketch': 'presentation_inspect_sketch',
  'presentation.inspect_sketch': 'presentation_inspect_sketch',
  'presentation_content_review': 'presentation_content_review',
  'presentation.content_review': 'presentation_content_review',
  'presentation_visual_review': 'presentation_visual_review',
  'presentation.visual_review': 'presentation_visual_review',
  'diagram_build': 'diagram_build',
  'diagram.build': 'diagram_build',
  'diagram_patch': 'diagram_patch',
  'diagram.patch': 'diagram_patch',
  'diagram_inspect': 'diagram_inspect',
  'diagram.inspect': 'diagram_inspect',
  'diagram_visual_review': 'diagram_visual_review',
  'diagram.visual_review': 'diagram_visual_review',
  'drama_inspect': 'drama_inspect',
  'drama.inspect': 'drama_inspect',
  'drama_plan_script': 'drama_plan_script',
  'drama.plan_script': 'drama_plan_script',
  'drama_character_bible': 'drama_character_bible',
  'drama.character_bible': 'drama_character_bible',
  'drama_build': 'drama_build',
  'drama.build': 'drama_build',
  'drama_patch': 'drama_patch',
  'drama.patch': 'drama_patch',
  'drama_script_review': 'drama_script_review',
  'drama.script_review': 'drama_script_review',
  'drama_visual_review': 'drama_visual_review',
  'drama.visual_review': 'drama_visual_review'
};

const EXPECTED_MISS_CODES: string[] = [
  'WORKSPACE_PATH_NOT_FOUND',
  'WORKSPACE_NOT_FOUND',
  'WORKSPACE_NOT_DIRECTORY',
  'WORKSPACE_BINARY_FILE',
  'WORKSPACE_FILE_TOO_LARGE',
  'SEARCH_NO_MATCH',
  'PATCH_MATCH_COUNT',
  'EXCERPT_NOT_FOUND',
  'EXCERPT_AMBIGUOUS',
  'TOOL_DUPLICATE_REQUEST',
  'TOOL_ACTION_REQUIRES_EVIDENCE',
  'DIAGNOSE_TASK_NOT_FOUND'
];

const BLOCKED_CODES: string[] = [
  'WORKSPACE_SENSITIVE_PATH',
  'SAFETY_PROTECTED_PATH',
  'APPROVAL_DENIED',
  'APPROVAL_EXPIRED',
  'TOOL_NOT_ALLOWED_IN_MODE',
  'TOOL_ACTION_BLOCKED_BY_POLICY',
  'CONNECTOR_WRITE_DISABLED',
  'SUBAGENT_PATH_OUT_OF_SCOPE',
  'NETWORK_TARGET_NOT_ALLOWED',
  'READ_ONLY_MODE_BLOCKED'
];

const HIGH_SIGNAL_LABELS: string[] = [
  '生成短剧视频',
  '局部微调短剧',
  '生成演示文稿',
  '局部微调演示文稿',
  '生成方案图',
  '局部微调方案图',
  '创建技能',
  '更新技能',
  '召集专家团会诊',
  '并行子代理',
  '创建定时任务'
];

const DIRECT_SEARCH_CMD_RE: RegExp = /(?:^|[\s\/\\])(?:grep|egrep|fgrep|rg|ripgrep|ag|ack|findstr|git\s+grep|git\s+ls-files[^\n]*--error-unmatch)(?:\s|$)/i;

export function resolveCanonicalHarmonyToolName(rawName: string): string {
  const trimmed = (rawName ?? '').trim();
  if (!trimmed) { return ''; }
  // Normalize gateway _x2e_ escapes and camelCase separators
  let normalized = trimmed.replace(/_x2e_/gi, '.');
  if (normalized.startsWith('kernel.')) {
    normalized = normalized.slice('kernel.'.length);
  }
  const lower = normalized.toLowerCase();
  if (CANONICAL_TOOL_NAMES[lower]) {
    return CANONICAL_TOOL_NAMES[lower];
  }
  const dotToUnder = lower.replace(/\./g, '_');
  if (CANONICAL_TOOL_NAMES[dotToUnder]) {
    return CANONICAL_TOOL_NAMES[dotToUnder];
  }
  const snake = normalized.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/\./g, '_').toLowerCase();
  if (CANONICAL_TOOL_NAMES[snake]) {
    return CANONICAL_TOOL_NAMES[snake];
  }
  // Handle token jitter such as workspace_wo_list -> workspace_list
  const collapsed = snake.replace(/^workspace_[a-z]{1,2}_/, 'workspace_');
  if (CANONICAL_TOOL_NAMES[collapsed]) {
    return CANONICAL_TOOL_NAMES[collapsed];
  }
  return dotToUnder;
}

export function classifyHarmonyToolOutcome(toolName: string, status: string, text: string, errorCode?: string): string {
  const normStatus = (status ?? '').trim().toLowerCase();
  const normCode = (errorCode ?? '').trim().toUpperCase();
  const content = text ?? '';
  if (normStatus === 'declined' || normStatus === 'denied' || normStatus === 'blocked') {
    return TOOL_OUTCOME_BLOCKED;
  }
  if (normCode) {
    if (BLOCKED_CODES.indexOf(normCode) >= 0 || normCode.indexOf('APPROVAL_') === 0 ||
      normCode.indexOf('SAFETY_') === 0 || normCode.indexOf('POLICY_') === 0) {
      return TOOL_OUTCOME_BLOCKED;
    }
    if (EXPECTED_MISS_CODES.indexOf(normCode) >= 0 || normCode.indexOf('EXCERPT_') === 0) {
      return TOOL_OUTCOME_EXPECTED_MISS;
    }
  }
  if (content.indexOf('用户已拒绝') >= 0 || content.indexOf('策略拦截') >= 0 ||
    content.indexOf('不在允许的网络访问范围') >= 0 || content.indexOf('只读诊断模式') >= 0 ||
    content.indexOf('SUBAGENT_PATH_OUT_OF_SCOPE') >= 0) {
    return TOOL_OUTCOME_BLOCKED;
  }
  const canonical = resolveCanonicalHarmonyToolName(toolName);
  if ((canonical === 'search_files' || canonical === 'find_files') &&
    (/(?:^|[^\d])0\s*(?:处匹配|个文件)/.test(content) ||
      content.indexOf('未找到匹配') >= 0 || content.indexOf('无匹配') >= 0)) {
    return TOOL_OUTCOME_EXPECTED_MISS;
  }
  if (canonical === 'run_command' && content.indexOf('退出码 1') >= 0 && DIRECT_SEARCH_CMD_RE.test(content)) {
    if (content.indexOf('SyntaxError') < 0 && content.indexOf('Permission denied') < 0 &&
      content.indexOf('fatal:') < 0 && content.indexOf('超时') < 0) {
      return TOOL_OUTCOME_EXPECTED_MISS;
    }
  }
  if (normStatus === 'ok' || normStatus === 'complete' || normStatus === 'completed' || normStatus === 'succeeded') {
    return TOOL_OUTCOME_OK;
  }
  if (normStatus === 'expected_miss' || normStatus === 'miss') {
    return TOOL_OUTCOME_EXPECTED_MISS;
  }
  if (normStatus === 'failed' || normStatus === 'error') {
    return TOOL_OUTCOME_HARD_FAILURE;
  }
  if (content.indexOf('失败') >= 0 || content.indexOf('熔断') >= 0 || content.indexOf('错误码') >= 0) {
    return TOOL_OUTCOME_HARD_FAILURE;
  }
  if (content.indexOf('未匹配') >= 0) {
    return TOOL_OUTCOME_EXPECTED_MISS;
  }
  return TOOL_OUTCOME_OK;
}

function extractThinkingText(msg: HarmonyTimelineMessageInput): string {
  const parts: string[] = [];
  const field = (msg.thinkingText ?? '').trim();
  if (field.length > 0) {
    parts.push(field);
  }
  const inline = splitInlineThinking(msg.text ?? '').thinking.trim();
  if (inline.length > 0) {
    parts.push(inline);
  }
  return parts.join('\n\n');
}

function hasInlineOrFieldThinking(msg: HarmonyTimelineMessageInput): boolean {
  return extractThinkingText(msg).length > 0;
}

function hasVisibleAssistantText(msg: HarmonyTimelineMessageInput): boolean {
  return splitInlineThinking(msg.text ?? '').visible.trim().length > 0;
}

export function isCollapsibleProcessMessage(msg: HarmonyTimelineMessageInput): boolean {
  if (msg.role === 'tool') {
    return resolveCanonicalHarmonyToolName(msg.toolName ?? '') !== 'kernel_exec';
  }
  if (msg.role === 'assistant') {
    return hasInlineOrFieldThinking(msg) && !hasVisibleAssistantText(msg);
  }
  return false;
}

function isMessageActive(msg: HarmonyTimelineMessageInput, activeToolIds: string[], activeThinkingId: string,
  awaitingApprovalToolId: string, liveTaskActive: boolean): boolean {
  if (msg.role === 'tool') {
    return (liveTaskActive && activeToolIds.indexOf(msg.id) >= 0) ||
      (awaitingApprovalToolId.length > 0 && msg.id === awaitingApprovalToolId);
  }
  if (msg.role === 'assistant') {
    return liveTaskActive && (msg.id === activeThinkingId || splitInlineThinking(msg.text ?? '').inThinking);
  }
  return false;
}

function partitionProcessSlice(rawSlice: HarmonyTimelineMessageInput[], activeToolIds: string[],
  activeThinkingId: string, awaitingApprovalToolId: string, liveTaskActive: boolean,
  isRawTrailing: boolean): ProcessSubSlice[] {
  if (rawSlice.length === 0) { return []; }
  let activeThinkingIdx = -1;
  for (let i = 0; i < rawSlice.length; i += 1) {
    const step = rawSlice[i];
    if (step.role === 'assistant' &&
      isMessageActive(step, activeToolIds, activeThinkingId, awaitingApprovalToolId, liveTaskActive)) {
      activeThinkingIdx = i;
      break;
    }
  }
  if (activeThinkingIdx >= 0) {
    const result: ProcessSubSlice[] = [];
    if (activeThinkingIdx > 0) {
      const head = partitionProcessSlice(rawSlice.slice(0, activeThinkingIdx), activeToolIds, activeThinkingId,
        awaitingApprovalToolId, false, false);
      for (let h = 0; h < head.length; h += 1) { result.push(head[h]); }
    }
    result.push({ items: [rawSlice[activeThinkingIdx]], liveTail: true });
    if (activeThinkingIdx + 1 < rawSlice.length) {
      const tail = partitionProcessSlice(rawSlice.slice(activeThinkingIdx + 1), activeToolIds, activeThinkingId,
        awaitingApprovalToolId, liveTaskActive, isRawTrailing);
      for (let t = 0; t < tail.length; t += 1) { result.push(tail[t]); }
    }
    return result;
  }
  let toolBatchStart = rawSlice.length;
  while (toolBatchStart > 0 && rawSlice[toolBatchStart - 1].role === 'tool') {
    toolBatchStart -= 1;
  }
  let firstActiveIdx = -1;
  for (let i = 0; i < rawSlice.length; i += 1) {
    if (isMessageActive(rawSlice[i], activeToolIds, activeThinkingId, awaitingApprovalToolId, liveTaskActive)) {
      firstActiveIdx = i;
      break;
    }
  }
  const trailingToolsActive = toolBatchStart < rawSlice.length &&
    ((firstActiveIdx !== -1 && firstActiveIdx >= toolBatchStart) ||
      (firstActiveIdx === -1 && liveTaskActive && isRawTrailing));
  if (trailingToolsActive && toolBatchStart > 0) {
    return [
      { items: rawSlice.slice(0, toolBatchStart), liveTail: false },
      { items: rawSlice.slice(toolBatchStart), liveTail: true }
    ];
  }
  return [{
    items: rawSlice,
    liveTail: firstActiveIdx !== -1 || (liveTaskActive && isRawTrailing && toolBatchStart === 0 && rawSlice.length > 0)
  }];
}

function summarizeToolBreakdown(toolItems: HarmonyTimelineMessageInput[]): string {
  const counts: Map<string, number> = new Map<string, number>();
  for (let i = 0; i < toolItems.length; i += 1) {
    const item = toolItems[i];
    const label = item.toolName ? toolActionLabel(item.toolName) : (item.title ?? '工具调用');
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const entries: LabelCountEntry[] = [];
  counts.forEach((count: number, label: string) => {
    entries.push({ label: label, count: count });
  });
  const visible: LabelCountEntry[] = entries.slice(0, 3);
  if (entries.length > 3) {
    let hasHigh = false;
    for (let v = 0; v < visible.length; v += 1) {
      if (HIGH_SIGNAL_LABELS.indexOf(visible[v].label) >= 0) { hasHigh = true; break; }
    }
    if (!hasHigh) {
      for (let e = 3; e < entries.length; e += 1) {
        if (HIGH_SIGNAL_LABELS.indexOf(entries[e].label) >= 0) {
          visible[2] = entries[e];
          break;
        }
      }
    }
  }
  const parts: string[] = [];
  for (let i = 0; i < visible.length; i += 1) {
    const entry = visible[i];
    parts.push(entry.count > 1 ? entry.label + ' ×' + entry.count : entry.label);
  }
  return entries.length > 3 ? parts.join('、') + ' 等' : parts.join('、');
}

function resolveOutcome(item: HarmonyTimelineMessageInput): string {
  if (item.outcomeClass && item.outcomeClass.length > 0) {
    return item.outcomeClass;
  }
  return classifyHarmonyToolOutcome(item.toolName ?? '', item.status ?? '', item.text ?? '', item.errorCode);
}

export function groupHarmonyTimelineEntries(messages: HarmonyTimelineMessageInput[],
  options: HarmonyTimelineGroupOptions = {}): HarmonyTimelineGroupEntry[] {
  const liveTaskActive = options.liveTaskActive === true;
  const activeToolIds = options.activeToolIds ?? [];
  const activeThinkingId = options.activeThinkingId ?? '';
  const awaitingApprovalToolId = options.awaitingApprovalToolId ?? '';
  const expandedGroupKeys = options.expandedGroupKeys ?? [];
  const collapsedGroupKeys = options.collapsedGroupKeys ?? [];
  const expandedThinkingIds = options.expandedThinkingIds ?? [];
  const collapsedThinkingIds = options.collapsedThinkingIds ?? [];
  const expandedSingleToolIds = options.expandedSingleToolIds ?? [];
  const collapsedSingleToolIds = options.collapsedSingleToolIds ?? [];

  const entries: HarmonyTimelineGroupEntry[] = [];
  const suppressedThinkingIds: string[] = [];
  let index = 0;
  while (index < messages.length) {
    const current = messages[index];
    if (!isCollapsibleProcessMessage(current)) {
      const hideThink = suppressedThinkingIds.indexOf(current.id) >= 0;
      const thinkExp = current.role === 'assistant' ? (
        isMessageActive(current, activeToolIds, activeThinkingId, awaitingApprovalToolId, liveTaskActive)
          ? collapsedThinkingIds.indexOf(current.id) < 0
          : expandedThinkingIds.indexOf(current.id) >= 0
      ) : false;
      const singleExp = current.role === 'tool' ? (
        isMessageActive(current, activeToolIds, activeThinkingId, awaitingApprovalToolId, liveTaskActive)
          ? collapsedSingleToolIds.indexOf(current.id) < 0
          : expandedSingleToolIds.indexOf(current.id) >= 0
      ) : false;
      entries.push({
        id: current.id + ':' + (current.text?.length ?? 0) + ':' + (current.thinkingText?.length ?? 0) +
          ':' + (thinkExp ? '1' : '0') + ':' + (singleExp ? '1' : '0') + ':' + (current.status ?? '') +
          ':' + (hideThink ? 'H' : 'V'),
        isGroup: false,
        messageId: current.id,
        hideThinking: hideThink
      });
      index += 1;
      continue;
    }

    let sliceRunId = (current.runId ?? '').trim();
    let end = index + 1;
    while (end < messages.length && isCollapsibleProcessMessage(messages[end])) {
      const nextRunId = (messages[end].runId ?? '').trim();
      if (sliceRunId.length > 0 && nextRunId.length > 0 && sliceRunId !== nextRunId) {
        break;
      }
      if (sliceRunId.length === 0 && nextRunId.length > 0) {
        sliceRunId = nextRunId;
      }
      end += 1;
    }
    const rawSlice: HarmonyTimelineMessageInput[] = messages.slice(index, end);
    if (end < messages.length &&
      messages[end].role === 'assistant' &&
      hasInlineOrFieldThinking(messages[end]) &&
      hasVisibleAssistantText(messages[end]) &&
      !isMessageActive(messages[end], activeToolIds, activeThinkingId, awaitingApprovalToolId, liveTaskActive)) {
      const tailRunId = (messages[end].runId ?? '').trim();
      if (!(sliceRunId.length > 0 && tailRunId.length > 0 && sliceRunId !== tailRunId)) {
        rawSlice.push({
          id: messages[end].id + ':thinking',
          sourceMessageId: messages[end].id,
          role: 'assistant',
          text: '',
          title: messages[end].title,
          thinkingText: extractThinkingText(messages[end]),
          thinkingDurationMs: messages[end].thinkingDurationMs,
          createdAtMs: messages[end].createdAtMs,
          runId: messages[end].runId
        });
        suppressedThinkingIds.push(messages[end].id);
      }
    }
    const isRawTrailing = end === messages.length;
    const subSlices = partitionProcessSlice(rawSlice, activeToolIds, activeThinkingId, awaitingApprovalToolId,
      liveTaskActive, isRawTrailing);

    for (let s = 0; s < subSlices.length; s += 1) {
      const slice = subSlices[s].items;
      const liveTail = subSlices[s].liveTail;
      if (slice.length === 1) {
        const only = slice[0];
        const isActive = isMessageActive(only, activeToolIds, activeThinkingId, awaitingApprovalToolId, liveTaskActive);
        const expanded = only.role === 'assistant'
          ? (isActive ? collapsedThinkingIds.indexOf(only.id) < 0 : expandedThinkingIds.indexOf(only.id) >= 0)
          : (isActive ? collapsedSingleToolIds.indexOf(only.id) < 0 : expandedSingleToolIds.indexOf(only.id) >= 0);
        entries.push({
          id: only.id + ':' + (only.text?.length ?? 0) + ':' + (only.thinkingText?.length ?? 0) +
            ':' + (expanded ? '1' : '0') + ':' + (isActive ? '1' : '0') + ':' + (only.status ?? ''),
          isGroup: false,
          messageId: only.sourceMessageId ?? only.id
        });
        continue;
      }

      const toolItems: HarmonyTimelineMessageInput[] = [];
      const thinkingItems: HarmonyTimelineMessageInput[] = [];
      let totalChars = 0;
      let totalThinkingMs = 0;
      let activeToolIdx = -1;
      let waitingItem: HarmonyTimelineMessageInput | undefined = undefined;
      let failedCount = 0;
      let expectedMissCount = 0;
      let blockedCount = 0;
      let completedTools = 0;
      let anyActive = false;

      for (let i = 0; i < slice.length; i += 1) {
        const item = slice[i];
        totalChars += (item.text?.length ?? 0) + (item.thinkingText?.length ?? 0);
        const itemActive = isMessageActive(item, activeToolIds, activeThinkingId, awaitingApprovalToolId, liveTaskActive);
        if (itemActive) { anyActive = true; }
        if (item.role === 'assistant') {
          thinkingItems.push(item);
          if (item.thinkingDurationMs && item.thinkingDurationMs > 0) {
            totalThinkingMs += item.thinkingDurationMs;
          }
        } else {
          const toolIdx = toolItems.length;
          toolItems.push(item);
          if (awaitingApprovalToolId && item.id === awaitingApprovalToolId) {
            waitingItem = item;
            anyActive = true;
          }
          if (itemActive) {
            activeToolIdx = toolIdx;
          } else {
            const outcome = resolveOutcome(item);
            if (outcome === TOOL_OUTCOME_HARD_FAILURE) { failedCount += 1; }
            else if (outcome === TOOL_OUTCOME_EXPECTED_MISS) { expectedMissCount += 1; }
            else if (outcome === TOOL_OUTCOME_BLOCKED) { blockedCount += 1; }
            else { completedTools += 1; }
          }
        }
      }

      const thinkingSeconds = totalThinkingMs >= 1000 ? Math.round(totalThinkingMs / 1000) : 0;
      const stableGroupKey = 'grp-' + slice[0].id;
      const autoOpen = anyActive || liveTail;
      const groupExpanded = autoOpen
        ? collapsedGroupKeys.indexOf(stableGroupKey) < 0
        : expandedGroupKeys.indexOf(stableGroupKey) >= 0;

      let summaryLabel = '';
      let stepProgressLabel: string | undefined = undefined;
      if (waitingItem) {
        const waitLabel = waitingItem.toolName ? toolActionLabel(waitingItem.toolName) : (waitingItem.title ?? '操作');
        summaryLabel = '等待批准 · ' + waitLabel + ' (' + completedTools + '/' + toolItems.length + ')';
        stepProgressLabel = completedTools + '/' + toolItems.length;
      } else if (activeToolIdx >= 0) {
        const runningItem = toolItems[activeToolIdx];
        const label = runningItem.toolName ? toolActionLabel(runningItem.toolName) : (runningItem.title ?? '执行操作');
        const runningLabel = label.indexOf('正在') === 0 ? label : '正在' + label;
        stepProgressLabel = (activeToolIdx + 1) + '/' + toolItems.length;
        summaryLabel = runningLabel + ' (' + stepProgressLabel + ') · 共 ' + toolItems.length + ' 项操作';
      } else if (toolItems.length === 0) {
        summaryLabel = '已思考 ' + thinkingItems.length + ' 次' + (thinkingSeconds > 0 ? '（' + thinkingSeconds + ' 秒）' : '');
      } else {
        const breakdown = summarizeToolBreakdown(toolItems);
        const notes: string[] = [];
        if (failedCount > 0) { notes.push(failedCount + ' 项失败'); }
        if (expectedMissCount > 0) { notes.push(expectedMissCount + ' 项未命中'); }
        if (blockedCount > 0) { notes.push(blockedCount + ' 项已拦截'); }
        const actionLead = notes.length > 0
          ? '已执行 ' + toolItems.length + ' 项操作（' + notes.join('、') + '）'
          : '已完成 ' + toolItems.length + ' 项操作';
        let thinkingPart = '';
        if (thinkingItems.length === 1) {
          thinkingPart = thinkingSeconds > 0 ? '思考 ' + thinkingSeconds + ' 秒' : '思考 1 次';
        } else if (thinkingItems.length > 1) {
          thinkingPart = '思考 ' + thinkingItems.length + ' 次' + (thinkingSeconds > 0 ? '（' + thinkingSeconds + ' 秒）' : '');
        }
        const parts: string[] = [actionLead];
        if (thinkingPart) { parts.push(thinkingPart); }
        if (breakdown) { parts.push(breakdown); }
        summaryLabel = parts.join(' · ');
      }

      const groupStatus = waitingItem
        ? 'PENDING'
        : anyActive
          ? 'STREAMING'
          : failedCount > 0
            ? 'ERROR'
            : 'COMPLETE';

      entries.push({
        id: stableGroupKey + '-' + slice.length + '-' + totalChars + ':' +
          (groupExpanded ? '1' : '0') + ':' + (autoOpen ? 'A' : 'C') + ':' +
          (anyActive ? '1' : '0') + ':' +
          failedCount + ':' + expectedMissCount + ':' + blockedCount + ':' +
          (waitingItem ? 'W' : 'N'),
        isGroup: true,
        groupKey: stableGroupKey,
        groupExpanded: groupExpanded,
        groupAutoOpen: autoOpen,
        groupActive: anyActive,
        awaitingApproval: !!waitingItem,
        groupStatus: groupStatus,
        groupSummary: summaryLabel,
        stepProgressLabel: stepProgressLabel,
        failedCount: failedCount,
        expectedMissCount: expectedMissCount,
        blockedCount: blockedCount,
        completedCount: completedTools,
        thinkingCount: thinkingItems.length,
        thinkingDurationMs: totalThinkingMs,
        groupItems: slice
      });
    }
    index = end;
  }
  return entries;
}
