import Archive from 'lucide/dist/esm/icons/archive.mjs';
import ArrowLeft from 'lucide/dist/esm/icons/arrow-left.mjs';
import Bot from 'lucide/dist/esm/icons/bot.mjs';
import Brain from 'lucide/dist/esm/icons/brain.mjs';
import CalendarClock from 'lucide/dist/esm/icons/calendar-clock.mjs';
import Check from 'lucide/dist/esm/icons/check.mjs';
import CheckCircle2 from 'lucide/dist/esm/icons/circle-check.mjs';
import ChevronDown from 'lucide/dist/esm/icons/chevron-down.mjs';
import ChevronRight from 'lucide/dist/esm/icons/chevron-right.mjs';
import CircleAlert from 'lucide/dist/esm/icons/circle-alert.mjs';
import Copy from 'lucide/dist/esm/icons/copy.mjs';
import Cpu from 'lucide/dist/esm/icons/cpu.mjs';
import Database from 'lucide/dist/esm/icons/database.mjs';
import File from 'lucide/dist/esm/icons/file.mjs';
import FileCog from 'lucide/dist/esm/icons/file-cog.mjs';
import Folder from 'lucide/dist/esm/icons/folder.mjs';
import FolderOpen from 'lucide/dist/esm/icons/folder-open.mjs';
import Gauge from 'lucide/dist/esm/icons/gauge.mjs';
import HeartPulse from 'lucide/dist/esm/icons/heart-pulse.mjs';
import History from 'lucide/dist/esm/icons/rotate-ccw-clock.mjs';
import ImagePlus from 'lucide/dist/esm/icons/image-plus.mjs';
import LayoutDashboard from 'lucide/dist/esm/icons/layout-dashboard.mjs';
import ListTree from 'lucide/dist/esm/icons/list-tree.mjs';
import LoaderCircle from 'lucide/dist/esm/icons/loader-circle.mjs';
import MessageSquare from 'lucide/dist/esm/icons/message-square.mjs';
import PanelRight from 'lucide/dist/esm/icons/panel-right.mjs';
import Pause from 'lucide/dist/esm/icons/pause.mjs';
import Pencil from 'lucide/dist/esm/icons/pencil.mjs';
import Play from 'lucide/dist/esm/icons/play.mjs';
import Plug from 'lucide/dist/esm/icons/plug.mjs';
import Plus from 'lucide/dist/esm/icons/plus.mjs';
import RotateCcw from 'lucide/dist/esm/icons/rotate-ccw.mjs';
import Search from 'lucide/dist/esm/icons/search.mjs';
import Send from 'lucide/dist/esm/icons/send.mjs';
import Settings from 'lucide/dist/esm/icons/settings.mjs';
import ShieldCheck from 'lucide/dist/esm/icons/shield-check.mjs';
import Square from 'lucide/dist/esm/icons/square.mjs';
import TerminalSquare from 'lucide/dist/esm/icons/square-terminal.mjs';
import Trash2 from 'lucide/dist/esm/icons/trash-2.mjs';
import TriangleAlert from 'lucide/dist/esm/icons/triangle-alert.mjs';
import Waypoints from 'lucide/dist/esm/icons/waypoints.mjs';
import UserRound from 'lucide/dist/esm/icons/user-round.mjs';
import XCircle from 'lucide/dist/esm/icons/circle-x.mjs';
import replaceElement from 'lucide/dist/esm/replaceElement.mjs';
import { sanitizeInlineDiagramSvg } from './ui/mermaid-svg';
import { VERIFICATION_FAILURE_REASON, isConversationTimelineItem } from './domain/timeline-visibility';
import {
  mergeChronologicalHistoryEvents,
  mergeHydratedThreadTimeline,
  planHistoryToolRequestSuppression,
  unwrapHistoryEventPayload,
  verificationEventDedupKey
} from './domain/history-replay';
import { buildTestVerificationFailure, planFailureMessage } from './domain/plan-failure';
import { decisionsForRun, hasRouteDecisionRecord, isBlockedRouteSelection, migrateLegacyPinnedModel, routeFailureNotice, routeFailureThread, createPinNoticeSession, storePinMigrationNotice, threadRuntimeRunId, type RouteFailureNotice } from './domain/routing-settings';
import { TASK_COMPOSER_MODEL_STORAGE_KEY, composerChoiceBindsSession, readTaskComposerModels, resolveTaskComposerModel } from './domain/task-composer-model';
import {
  REASONING_EFFORT_OPTIONS,
  TASK_COMPOSER_REASONING_STORAGE_KEY,
  normalizeReasoningEffort,
  normalizeReasoningModelId,
  readTaskComposerReasoningEfforts,
  reasoningEffortLabel,
  reasoningEffortShortLabel,
  resolveModelReasoningEffort,
  resolveTaskComposerReasoningEffort,
  taskComposerReasoningStorageKey,
  type ReasoningEffort
} from './domain/reasoning-effort';
import { DEFAULT_CONTEXT_LIMIT_TOKENS, MAX_CONTEXT_LIMIT_TOKENS, MIN_CONTEXT_LIMIT_TOKENS, parseContextLimitTokens, resolveContextLimitTokens } from './domain/model-context-limits';
import { formatVisionRestoreEventText, formatVisionSwitchEventText, supportsVisionModelId, visionModelHintText } from './domain/vision-model';
import './styles.css';
import { removeDeletedRunTimeline } from './domain/projection-status';
import {
  CELLS_CONFIRM_TEXT,
  CELLS_RESET_TITLE,
  CELLS_RUNNING_LABEL,
  CELLS_UNKNOWN_TITLE,
  approvalCardTitle,
  approvalCellDetailsHtml,
  approvalStateFromResolved,
  cellExecTimelineHtml,
  defaultDesktopCellsSettings,
  isApprovalStatusList,
  isPastApprovalList,
  isPendingApprovalSection,
  mergeCellOpRow,
  projectCellsSession,
  sandboxBadgeHtml,
  sessionBannerHtml,
  unknownJournalHtml
} from './domain/windows-desktop-cells';
import { effectiveLeaseNetworkTargets, networkAccessSummary, parseNetworkTargetsText } from './domain/network-targets';
import { resolveRuntimeResultIdentity } from './domain/runtime-result-identity';
import { resolveDefaultNewTaskProjectId, sidebarProjectIdForCwd, sidebarProjectIdForThread } from './domain/project-sidebar';
import { deduplicateWorkspaceRoots, dropEphemeralProjectBookmarks, isEphemeralWorkspaceRoot, mainCheckoutForTaskWorktree, mergeProjectBookmarksByWorkspaceRoot, pruneAutoPollutedBookmarks, remapProjectArchiveIds, sameProjectWorkspace, sameWorkspaceRoot, workspaceRootForDisplay, workspaceThreadOptions } from './domain/workspace';
import { extractRecoveryEvidenceFailureCode, isThreadAutoResumable, isUncertainSideEffectFailure, threadRecoveryBlock, threadRecoveryEvidenceBlocker, threadRecoveryMode } from './domain/thread-recovery';
import {
  TOOL_ACTION_LABELS,
  WORKSPACE_REASON_LABELS,
  commandLineForToolEvent,
  diagnosticHintForToolEvent,
  exitCodeForToolEvent,
  exitCodeLabelForToolEvent,
  extractDeliverableArtifacts,
  failureSummaryForToolEvent,
  formatPatchMatchCountReason,
  groupConversationTimelineEntries,
  isNetworkToolName,
  isRedundantProcessFailureMessage,
  isSearchCommandNoMatchEvent,
  networkTargetForToolEvent,
  normalizeToolDisplayKey,
  outputTailForToolEvent,
  pathForToolEvent,
  processOutputDisclosure,
  sameTimelineRenderEntry,
  toolOutcomeClassForEvent,
  toolStepOutputMeta,
  toolStepTargetBadge,
  type TimelineRenderEntry
} from './domain/tool-command';
import { TaskSessionController, formatRelativeThreadTime, newestTaskFirst, normalizeDisplayTaskTitle, sessionIsPristineDraft, sessionIsUnlaunchedDraft, sessionStatusText, sessionStillExecuting, sessionThreadActivity, threadRowMetaText, type ScopedRunState, type TaskSession } from './domain/task-session';
import { collectSessionToolBreakdown, collectTurnWebSources, renderWebSourcesBarHtml, type ToolWebSource } from './ui/web-sources';
import { createHostClock } from './domain/host-clock';
import { reconcileUnseenTasks, taskAttentionLabel, taskAttentionState, type AttentionObservation, type AttentionSnapshot } from './domain/task-attention';
import { appendValidatedImages, DEFAULT_IMAGE_ONLY_PROMPT, extractClipboardFiles, formatAttachmentSize, MAX_COMPOSER_IMAGE_BYTES, MAX_COMPOSER_IMAGES, MAX_COMPOSER_TOTAL_IMAGE_BYTES, nextImageAttachmentId, resolveImageMediaType, type ComposerImageAttachment } from './domain/image-attachments';
import { DesktopNoticePolicy, deliverDesktopNotice, desktopNoticeActivation, type DesktopNotice } from './domain/desktop-notifications';
import { approvalFailureHint } from './domain/approval-failure';
import type { HarnessReadModel, ModelConfig, ApprovalReadModel, CellExecRow,
  ProcessVerificationReadModel, NetworkTargetOption, RunState, RuntimeContextSidecarStatus, RuntimeRecoveryResponse, RuntimeRemoteRecoveryStatus, RuntimeDecisionNode, RuntimeDecisionOption, RuntimeExecutionRecord, RuntimePluginGovernanceRecord, RuntimePluginVersionLifecycleSnapshot, RuntimePluginVersionSummary, RuntimeSkillRecord, RuntimeCouncilDefinition, RuntimeCouncilExpertSpec, RuntimeConnectorRecord, RuntimeConnectorTemplate, RuntimeConnectorTestResult, RuntimeScheduleRecord, RuntimeTaskOptions, TimelineItem, WorkspaceEntry, RuntimeDreamMaintenanceStatus } from './domain/models';
import {
  SCHEDULE_TEMPLATES,
  buildSchedulePayloadFromDraft,
  createDraftFromSchedule,
  createDraftFromTemplate as createScheduleDraftFromTemplate,
  createEmptyScheduleDraft,
  type ScheduleFormDraft
} from './domain/schedules';
import { renderSchedulesPage } from './ui/schedules-panel';
import {
  buildConnectorPayloadFromDraft,
  createDraftFromRecord,
  createDraftFromTemplate,
  createEmptyConnectorDraft,
  renderSettingsConnectorsPanel,
  type ConnectorEditorDraft
} from './ui/connectors-panel';
import {
  appendTimelineItem,
  beginRun,
  reconcileRunStartTimestamp,
  cancelPendingApprovals,
  clearWorkspace,
  completeAllStreamingThinking,
  completeStreamingResponses,
  streamingResponseItemId,
  streamingThinkingItemId,
  type StreamingScope,
  expireRequestedApprovals,
  createInitialReadModel,
  isGenericTaskTitle,
  setRunState,
  setRuntimeReady,
  setCellsSession,
  setContextSidecarStatus,
  setDreamMaintenanceStatus,
  shouldAutoStartDreamMaintenance,
  pinThreadCreatedAt,
  setActiveThread,
  setThreads,
  setWorkspace,
  setWorkspaceFile,
  upsertApproval,
  upsertCouncil,
  upsertSubAgent,
  upsertStreamingAgent,
  upsertStreamingThinking,
  discardStreamingTail,
  settleFinalTaskResponse
} from './domain/store';
import {
  consumeInlineThinkDelta,
  createThinkingStreamState,
  flushInlineThinkState,
  formatThinkingDuration,
  type ThinkingStreamState
} from './domain/thinking-stream';
import { desktopBridge, type ThreadEventPage } from './services/desktopBridge';
import {
  applyCatalogSnapshot,
  applySavedCatalog,
  beginCatalogFetch,
  catalogConfirmWrite,
  catalogModelLabel,
  dismissCatalogPicker,
  emptyCatalogSession,
  failCatalogFetch,
  modelMissingFromCatalog,
  succeedCatalogFetch,
  type CatalogSession
} from './domain/provider-catalog-session';
import type { RuntimeEvent, WorkspaceGrant } from './domain/models';
import { syncKeyedList, syncKeyedListIncrementally, syncRegionContent } from './ui/keyed-list';
import { LiveTimeline } from './ui/live-timeline';
import { renderMarkdown } from './ui/markdown';
import { copyTimelineText, createTimelineCopyController } from './ui/timeline-copy';
import { ComputerAccessController } from './domain/computer-access-controller';
import { createComputerAccessControls } from './ui/computer-access-controls';
import { ACCESS_PILL_ON, ACCESS_PILL_OFF, ACCESS_COMPOSER_NOTE_ON } from './domain/computer-access';
import { approvalReasonLabels, approvalPreviewText, approvalRiskLabel, approvalHasDetectedRisk, approvalRequiresSecondConfirmation, approvalPreviewTitle, approvalReviewBlock, formatApprovalCommandDisplay, formatApprovalDiffHtml, formatApprovalNetworkUrl, isNetworkReview } from './domain/approval-review';
import { clarificationCardHtml, clarificationFailureText, clarificationFromPayload, clarificationReply, clarificationRunEnded, type ClarificationView } from './domain/clarification';
import { describeExecutionRecord } from './domain/execution-record-copy';
import {
  buildDiagnosisFixTaskPrompt,
  buildDiagnosisRsiTaskPrompt,
  buildRsiMemoryProposalFromReport,
  buildRsiMemoryProposalFromSuggestion,
  buildRsiSkillDraftFromReport,
  buildRsiSkillDraftFromSuggestion,
  buildTaskDiagnosisDisplayPrompt,
  buildTaskDiagnosisPrompt,
  extractDiagnosisReportShortcuts,
  formatRsiOffloopCandidateCard,
  diagnosisThreadErrorBadge,
  diagnosisThreadStateBadge,
  filterDiagnosableThreads,
  formatDiagnosisTargetTitle,
  hasThreadErrors,
  isAttentionThread,
  mergeDiagnosticPreviewErrorSummary,
  resolveDiagnosisModelOptions,
  resolveDiagnosisTargetWorkspace,
  summarizeDiagnosisErrorCodes,
  summarizeDiagnosticPreview,
  threadDiagnosticErrorCodes,
  type TaskDiagnosisDepth,
  type TaskDiagnosisFilter
} from './domain/task-diagnosis';
import type {
  TaskDiagnosticPreview,
  TaskDiagnosticRsiCohortItem,
  TaskDiagnosticRsiSuggestion,
  TaskDiagnosticRsiSummaryResponse,
  ThreadDiagnosticErrorSummary
} from './domain/models';

type IconNode = [tag: string, attrs: Record<string, string>][];

const createIcons = ({ icons }: { icons: Record<string, IconNode> }, root: ParentNode = document): void => {
  root.querySelectorAll<HTMLElement>('[data-lucide]:not(svg)').forEach((element) => {
    replaceElement(element, { nameAttr: 'data-lucide', icons, attrs: {} });
  });
};

const app = document.querySelector<HTMLDivElement>('#app');

// Transcript 滚动状态：sticky 表示"跟随到底"。由 scroll 事件维护，
// innerHTML 全量重绘不会丢失用户的阅读位置。
let transcriptStick = true;
let transcriptScrollTop = 0;
let contextScrollTop = 0;
let navigationRailScrollTop = 0;
const transcriptBottomTolerance = 4;
const transcriptRestores = new WeakMap<HTMLElement, number>();
let transcriptInputVersion = 0;
let transcriptFollowFrame: number | undefined;
type TranscriptStickTraceEntry = {
  ts: number;
  reason: string;
  stick: boolean;
  distanceFromBottom: number;
  inNested?: boolean;
  deltaY?: number;
  key?: string;
};
const TRANSCRIPT_TRACE_LIMIT = 30;
const transcriptStickTrace: TranscriptStickTraceEntry[] = [];
const transcriptDistanceFromBottom = (transcript: HTMLElement): number =>
  transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight;
const recordTranscriptStickTrace = (
  reason: string,
  transcript: HTMLElement | null | undefined,
  extra?: { inNested?: boolean; deltaY?: number; key?: string }
): void => {
  transcriptStickTrace.push({
    ts: Date.now(),
    reason,
    stick: transcriptStick,
    distanceFromBottom: transcript ? Math.round(transcriptDistanceFromBottom(transcript) * 10) / 10 : -1,
    ...extra
  });
  if (transcriptStickTrace.length > TRANSCRIPT_TRACE_LIMIT) {
    transcriptStickTrace.splice(0, transcriptStickTrace.length - TRANSCRIPT_TRACE_LIMIT);
  }
};
(globalThis as {
  __ddaTranscriptTrace?: () => readonly TranscriptStickTraceEntry[];
  __ddaTranscriptState?: () => { stick: boolean; scrollTop: number; trace: readonly TranscriptStickTraceEntry[] };
}).__ddaTranscriptTrace = () => transcriptStickTrace.slice();
(globalThis as {
  __ddaTranscriptState?: () => { stick: boolean; scrollTop: number; trace: readonly TranscriptStickTraceEntry[] };
}).__ddaTranscriptState = () => ({
  stick: transcriptStick,
  scrollTop: transcriptScrollTop,
  trace: transcriptStickTrace.slice()
});
const pauseTranscriptFollow = (
  transcript: HTMLElement,
  reason = 'pause',
  extra?: { inNested?: boolean; deltaY?: number; key?: string }
): void => {
  transcriptInputVersion++;
  transcriptStick = false;
  transcriptScrollTop = transcript.scrollTop;
  transcriptRestores.delete(transcript);
  if (transcriptFollowFrame !== undefined) {
    cancelAnimationFrame(transcriptFollowFrame);
    transcriptFollowFrame = undefined;
  }
  recordTranscriptStickTrace(reason, transcript, extra);
};
const nestedTranscriptScrollerSelector = [
  '.timeline-tool-group-list',
  '.timeline-output-tail',
  '.timeline-thinking-body',
  '.timeline-step-details pre',
  '.file-preview pre'
].join(',');
const transcriptScrollMax = (transcript: HTMLElement): number =>
  Math.max(0, transcript.scrollHeight - transcript.clientHeight);
const wheelDeltaPixels = (event: WheelEvent, transcript: HTMLElement): number => {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) return event.deltaY * 16;
  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return event.deltaY * transcript.clientHeight;
  return event.deltaY;
};
document.addEventListener('wheel', event => {
  if (event.ctrlKey || event.deltaY === 0) return;
  const target = event.target instanceof Element ? event.target : null;
  const transcript = target?.closest<HTMLElement>('.transcript');
  if (!transcript || transcript.scrollHeight <= transcript.clientHeight) return;

  const delta = wheelDeltaPixels(event, transcript);

  // WebView scrolling does not consistently chain a nested overflow port to
  // its parent. Keep outer transcript follow intact while the nested scroller
  // still has room, and forward only the portion that crosses an inner edge.
  const nested = target?.closest<HTMLElement>(nestedTranscriptScrollerSelector);
  if (nested && nested !== transcript && nested.scrollHeight > nested.clientHeight) {
    const atTop = nested.scrollTop <= transcriptBottomTolerance;
    const atBottom = nested.scrollTop + nested.clientHeight >= nested.scrollHeight - transcriptBottomTolerance;
    const crossesTop = delta < 0 && atTop;
    const crossesBottom = delta > 0 && atBottom;
    if (!crossesTop && !crossesBottom) return;
    if (crossesTop) {
      pauseTranscriptFollow(transcript, 'wheel-nested-top', { inNested: true, deltaY: delta });
    }
    const previousTop = transcript.scrollTop;
    const nextTop = Math.min(transcriptScrollMax(transcript), Math.max(0, previousTop + delta));
    if (crossesBottom && nextTop >= transcriptScrollMax(transcript) - transcriptBottomTolerance) {
      transcriptStick = true;
      recordTranscriptStickTrace('wheel-nested-bottom', transcript, { inNested: true, deltaY: delta });
    }
    if (nextTop === previousTop) return;
    event.preventDefault();
    transcript.scrollTop = nextTop;
    return;
  }

  // Only pause auto-follow on an upward wheel gesture. Scrolling down while
  // already pinned at the bottom emits no native scroll event and would
  // otherwise strand transcriptStick as false.
  if (delta < 0) {
    pauseTranscriptFollow(transcript, 'wheel-up', { deltaY: delta });
  } else if (transcriptDistanceFromBottom(transcript) <= transcriptBottomTolerance) {
    transcriptStick = true;
    recordTranscriptStickTrace('wheel-down-bottom', transcript, { deltaY: delta });
  }
}, { capture: true, passive: false });
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('input, textarea, [contenteditable="true"]')) return;
  const transcript = target?.closest<HTMLElement>('.transcript');
  if (!transcript || target?.closest(nestedTranscriptScrollerSelector)) return;
  if (event.key === 'ArrowUp' || event.key === 'PageUp' || event.key === 'Home') {
    pauseTranscriptFollow(transcript, 'keydown-up', { key: event.key });
    return;
  }
  if (event.key === 'End') {
    transcriptStick = true;
    recordTranscriptStickTrace('keydown-end', transcript, { key: event.key });
    followLiveTranscript();
    return;
  }
  if (transcriptDistanceFromBottom(transcript) <= transcriptBottomTolerance) {
    transcriptStick = true;
    recordTranscriptStickTrace('keydown-down-bottom', transcript, { key: event.key });
  }
}, { capture: true });
document.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  const target = event.target instanceof Element ? event.target : null;
  const transcript = target?.closest<HTMLElement>('.transcript');
  if (!transcript) return;
  const contentRight = transcript.getBoundingClientRect().left + transcript.clientLeft + transcript.clientWidth;
  if (event.clientX >= contentRight && transcript.scrollHeight > transcript.clientHeight) {
    pauseTranscriptFollow(transcript, 'pointerdown-scrollbar');
  }
}, { capture: true, passive: true });

const restoreTranscriptScroll = (transcript: HTMLElement, top: number): void => {
  const previousTop = transcript.scrollTop;
  transcript.scrollTop = top;
  transcriptScrollTop = transcript.scrollTop;
  if (transcriptScrollTop !== previousTop) {
    transcriptRestores.set(transcript, transcriptScrollTop);
  }
};
// Prevent overlapping history reads/replays when the user clicks rows rapidly.
interface HistoryView {
  threadId: string;
  loading: boolean;
  loadingOlder: boolean;
  hasMore: boolean;
  cursor?: string;
  error?: string;
  events: RuntimeEvent[];
}
let historyView: HistoryView | undefined;
let historyRenderSerial = 0;
const savedNavigation = localStorage.getItem('hmcodex.nav');
let navigationTouched = false;

// A thread switch should not pay the Node process/SQLite cost again when the
// user returns to a task that has not changed. Keep only the first window in
// memory; older pages remain explicitly paged from the runtime.
const HISTORY_PAGE_CACHE_LIMIT = 24;
const historyPageCache = new Map<string, {
  page?: ThreadEventPage;
  request: Promise<ThreadEventPage>;
  summaryKey?: string;
  timeline?: HarnessReadModel['timeline'];
}>();
// Rendered transcript rows for tasks the user has already opened. Switching
// back reattaches these nodes instead of parsing Markdown into a new DOM.
const PARKED_HISTORY_LIMIT = 12;
const parkedHistory = new Map<string, { items: TimelineItem[]; holder: HTMLElement }>();
let prefetchHistoryTimer: number | undefined;
let prefetchHistoryThreadId: string | undefined;
const cancelPrefetchHistoryPage = (threadId?: string): void => {
  if (threadId && prefetchHistoryThreadId !== threadId) return;
  if (prefetchHistoryTimer !== undefined) {
    window.clearTimeout(prefetchHistoryTimer);
    prefetchHistoryTimer = undefined;
  }
  prefetchHistoryThreadId = undefined;
};
const clearHistoryCaches = (): void => {
  historyPageCache.clear();
  parkedHistory.clear();
};
const historySummaryKey = (thread: ThreadEventPage['thread']): string | undefined => {
  if (!thread) return undefined;
  return JSON.stringify([thread.id, thread.updatedAtMs, thread.turnCount,
    thread.state, thread.resumable, thread.resumeMode, thread.checkpoint?.runId ?? null,
    thread.recoveryBlock ?? null]);
};
const reconcileHistoryPageCache = (threads: ThreadEventPage['thread'][]): void => {
  const summaries = new Map(threads.filter((thread): thread is NonNullable<typeof thread> => Boolean(thread))
    .map((thread) => [thread.id, historySummaryKey(thread)] as const));
  for (const [threadId, entry] of historyPageCache) {
    const summaryKey = summaries.get(threadId);
    if (entry.page && summaryKey !== undefined && entry.summaryKey !== summaryKey) {
      historyPageCache.delete(threadId);
      parkedHistory.delete(threadId);
    }
  }
};
const loadInitialHistoryPage = (threadId: string): Promise<ThreadEventPage> => {
  const cached = historyPageCache.get(threadId);
  if (cached) {
    // Map insertion order is the LRU order for this small bounded cache.
    historyPageCache.delete(threadId);
    historyPageCache.set(threadId, cached);
    return cached.page ? Promise.resolve(cached.page) : cached.request;
  }
  const request = desktopBridge.listThreadEvents(threadId).then((page) => {
    const entry = historyPageCache.get(threadId);
    if (entry?.request === request) {
      entry.page = page;
      entry.summaryKey = historySummaryKey(page.thread);
    }
    return page;
  }).catch((error) => {
    const entry = historyPageCache.get(threadId);
    if (entry?.request === request) {
      historyPageCache.delete(threadId);
      parkedHistory.delete(threadId);
    }
    throw error;
  });
  historyPageCache.set(threadId, { request });
  while (historyPageCache.size > HISTORY_PAGE_CACHE_LIMIT) {
    const oldest = historyPageCache.keys().next().value;
    if (oldest === undefined) break;
    historyPageCache.delete(oldest);
  }
  return request;
};
// Start reading a thread as soon as the user points at it.  The sidebar is
// already the user's navigation affordance, so this hides the local
// Node/SQLite round trip behind the short pointer-to-click interval without
// changing the selected thread or its workspace.
const prefetchHistoryPage = (threadId: string): void => {
  cancelPrefetchHistoryPage();
  if (!threadId || anyTaskRunning() || workspaceChanging) return;
  if (historyView?.threadId === threadId || historyPageCache.has(threadId)) return;
  const thread = model.threads.find((candidate) => candidate.id === threadId);
  if (!thread || !hasPersistedTurn(thread)) return;
  // Debounce hover so sweeping across sidebar rows only prefetches the row
  // the pointer actually rests on, without spawning redundant background reads.
  prefetchHistoryThreadId = threadId;
  prefetchHistoryTimer = window.setTimeout(() => {
    const targetId = prefetchHistoryThreadId;
    prefetchHistoryTimer = undefined;
    prefetchHistoryThreadId = undefined;
    if (!targetId || anyTaskRunning() || workspaceChanging || historyPageCache.has(targetId)) return;
    void loadInitialHistoryPage(targetId).catch(() => undefined);
  }, 150);
};
const savedNavigationThreadId = (): string | undefined => {
  try {
    const saved = JSON.parse(savedNavigation ?? '') as { threadId?: unknown };
    return typeof saved.threadId === 'string' && saved.threadId ? saved.threadId : undefined;
  } catch {
    return undefined;
  }
};
document.addEventListener('scroll', (event) => {
  const target = event.target as HTMLElement | null;
  if (!target) return;
  if (target.classList?.contains('transcript')) {
    transcriptScrollTop = target.scrollTop;
    // Native input can share the scroll event queued by a programmatic write.
    // Allow fractional-pixel HiDPI tolerance when acknowledging a restoration.
    const expectedRestore = transcriptRestores.get(target);
    const restored = expectedRestore !== undefined && Math.abs(expectedRestore - transcriptScrollTop) <= 1.5;
    transcriptRestores.delete(target);
    if (!restored) {
      transcriptInputVersion++;
      const previousStick = transcriptStick;
      transcriptStick = transcriptDistanceFromBottom(target) <= transcriptBottomTolerance;
      if (transcriptStick !== previousStick) {
        recordTranscriptStickTrace(transcriptStick ? 'scroll-bottom' : 'scroll-away', target);
        syncApprovalBanner();
      }
    }
  } else if (target.classList?.contains('context-panel')) {
    contextScrollTop = target.scrollTop;
  } else if (target.classList?.contains('navigation-rail')) {
    navigationRailScrollTop = target.scrollTop;
  }
}, { capture: true, passive: true });
if (!app) throw new Error('Missing #app root');

const accessController = new ComputerAccessController({
  read: () => desktopBridge.accessMode(),
  write: (mode, confirmed) => desktopBridge.setAccessMode(mode, confirmed),
  onChange: () => {
    // Sync the access-mode chrome immediately, then let the normal render
    // coalesce the rest — the pill lives in a footer that render does not
    // rebuild on its own.
    if (typeof refreshModeControls === 'function') refreshModeControls();
    if (typeof scheduleRender === 'function') scheduleRender();
  }
});
const accessControls = createComputerAccessControls({
  controller: accessController,
  isNative: () => desktopBridge.isNative(),
  onRender: () => { if (typeof scheduleRender === 'function') scheduleRender(); }
});

let model: HarnessReadModel = createInitialReadModel();
let contextVisible = false;
let running = false;
let taskStartLock = false;
type QueuedFollowUp = { prompt: string; images: ComposerImageAttachment[]; displayBody?: string };
const followUpQueues = new Map<string, QueuedFollowUp[]>();
const uncertainRecoveryKeys = new Set<string>();
let pendingUncertainRecovery: { runtimeRunId?: string; threadId?: string } | undefined;
const queuedFollowUpCount = (): number => followUpQueues.get(sessionController.selectedId)?.length ?? 0;
let taskProgressMessage = '';
let backgroundDetailsTimer: number | undefined;
let pendingCancellationRunId: string | undefined;
let workspaceChanging = false;
let workspaceReady: Promise<void> = Promise.resolve();
// Submitting still waits for recovery; read-only history can render independently.
let runtimeHydrationReady: Promise<void> = Promise.resolve();
let dashboardRefreshInFlight: Promise<void> | undefined;
let historyStartupReady: Promise<void> = Promise.resolve();
let dashboardDetailsLoaded = false;
let executionRefreshQueued = false;
let governanceRefreshQueued = false;
let runtimeStreamObserved = false;
// The desktop creates a local display run id, while Cordis creates its own
// process-scoped run id. Bind the event stream after the runtime's first
// run.started event instead of comparing those unrelated identifiers.
let activeRuntimeRunId: string | undefined;
interface LiveClarification extends ClarificationView {
  runId: string;
  submitting: boolean;
  pendingAnswer?: string;
}
const clarificationsByRun = new Map<string, LiveClarification>();
const activeClarification = (): LiveClarification | undefined => {
  if (!activeRuntimeRunId || clarificationRunEnded(model.activeRun?.state)) return undefined;
  return clarificationsByRun.get(activeRuntimeRunId);
};
const deletedRuntimeRunIds = new Set<string>();
const runtimeFailureEvents = new Set<string>();
let runtimeEventFloorMs = 0;
let lastRuntimeEventSequence = 0;
let executionRecords: RuntimeExecutionRecord[] = [];
let pluginVersionSnapshot: RuntimePluginVersionLifecycleSnapshot | undefined;
let projectionRuns: Array<{ runId: string; title: string; state: string; startedAtMs: number; lastEventSequence: number; terminal: boolean }> = [];
// Keep an approval visually pending until the runtime acknowledges it. The
// stdin write only means that the response reached the runtime; it does not
// mean that the persisted Approval/ActionIntent transition succeeded.
let pendingApprovalResolutions = new Set<string>();
let cellOpTimer: ReturnType<typeof setInterval> | undefined;
const ensureCellOpTimer = (): void => {
  const running = model.timeline.some((item) => item.rows?.some((row) => row.state === 'RUNNING'));
  if (!running) {
    if (cellOpTimer) {
      clearInterval(cellOpTimer);
      cellOpTimer = undefined;
    }
    return;
  }
  if (cellOpTimer) return;
  cellOpTimer = setInterval(() => {
    document.querySelectorAll<HTMLElement>('[data-cell-op-timer="1"]').forEach((node) => {
      if (node.dataset.approvalPaused === 'true' || node.dataset.durationMs) return;
      const started = Number(node.dataset.startedAt);
      const wait = Number(node.dataset.approvalWaitMs) || 0;
      if (!Number.isFinite(started)) return;
      node.textContent = `${Math.max(0, Date.now() - started - wait)} ms`;
    });
  }, 1000);
};
const pendingRecoveryActions = new Set<string>();
// Tauri events are delivered globally. Include the run and sequence when
// de-duplicating so reconnects/re-renders cannot append the same event twice.
let observedRuntimeEvents = new Set<string>();
// network.request is always offered. A blank target box means public internet
// and the model chooses the URL. Typed JSON replaces that default; [] closes it.
const controlledCapabilities = ['shell.execute', 'file.write', 'test.execute', 'network.request'];
const controlledCommands = ['node', 'npm', 'npx', 'cargo', 'rustc', 'git', 'bsk'];
// The runtime still rejects private addresses, secrets, and redirects.
const controlledNetworkTargets = {
  text: '',
  error: '' as string,
  parsed: [] as NetworkTargetOption[]
};
let activePage = localStorage.getItem('hmcodex.activePage') ?? 'workbench';
type SubmitReceiptStatus = 'pending' | 'accepted' | 'rejected' | 'unconfirmed';
interface SubmitReceipt { id: string; prompt: string; status: SubmitReceiptStatus; atMs: number; }
let lastSubmitReceipt: SubmitReceipt | undefined;
let memoryActionError = '';
let memoryListLoading = false;
let memoryListError = '';
let customSkills: RuntimeSkillRecord[] = [];
let builtinSkills: RuntimeSkillRecord[] = [];
let skillListLoading = false;
let skillListError = '';
let skillFormOpen = false;
let skillEditId = '';
let skillFormBusy = false;
let skillFormNotice = '';
let skillFormError = '';
let customCouncils: RuntimeCouncilDefinition[] = [];
let builtinCouncils: RuntimeCouncilDefinition[] = [];
let councilListLoading = false;
let councilListError = '';
let councilFormOpen = false;
let councilEditId = '';
let councilFormBusy = false;
let councilFormNotice = '';
let councilFormError = '';
let schedulesList: RuntimeScheduleRecord[] = [];
let schedulesLoading = false;
let schedulesBusy = false;
let schedulesError = '';
let schedulesNotice = '';
let scheduleFormOpen = false;
let scheduleFormError = '';
let scheduleDraft: ScheduleFormDraft = createEmptyScheduleDraft();
const scheduleExpandedHistoryIds = new Set<string>();
const activeScheduleSessions = new Map<string, string>();
let schedulePollTimer: number | undefined;
let schedulePollInFlight = false;
let scheduleListSeq = 0;
let councilDraftMeta = {
  councilId: '',
  name: '',
  description: '',
  matches: '',
  rounds: 2,
  modelDiversity: 'auto' as 'auto' | 'single' | 'prefer_distinct',
  modelIds: '',
  chairModelId: ''
};
let councilDraftExperts: RuntimeCouncilExpertSpec[] = [];
const defaultCouncilDraftExperts = (): RuntimeCouncilExpertSpec[] => [
  { name: '架构与方案专家', role: 'Architecture Specialist', lens: '从整体架构、边界清晰度与可维护性维度独立评审方案并指出结构性缺陷。' },
  { name: '安全与反方专家', role: 'Security & Risk Critic', lens: '主动寻找风险漏洞、隐藏假设、边界反例与权限/数据安全隐患。' },
  { name: '工程落地专家', role: 'Pragmatic Implementer', lens: '评估实现复杂度、迁移成本、性能开销与最小验证探针，提出务实落地建议。' }
];
const captureCouncilFormDraft = (): void => {
  const form = app.querySelector<HTMLFormElement>('[data-form="council-editor"]');
  if (!form) return;
  const data = new FormData(form);
  councilDraftMeta = {
    councilId: String(data.get('councilId') ?? '').trim(),
    name: String(data.get('name') ?? ''),
    description: String(data.get('description') ?? ''),
    matches: String(data.get('matches') ?? ''),
    rounds: Number(data.get('rounds') ?? 2) === 1 ? 1 : 2,
    modelDiversity: (['auto', 'single', 'prefer_distinct'].includes(String(data.get('modelDiversity') ?? ''))
      ? String(data.get('modelDiversity'))
      : 'auto') as 'auto' | 'single' | 'prefer_distinct',
    modelIds: String(data.get('modelIds') ?? ''),
    chairModelId: String(data.get('chairModelId') ?? '')
  };
  const rows = [...form.querySelectorAll<HTMLElement>('[data-council-expert-row]')];
  if (rows.length > 0) {
    councilDraftExperts = rows.map((row) => ({
      name: row.querySelector<HTMLInputElement>('input[data-expert-field="name"]')?.value ?? '',
      role: row.querySelector<HTMLInputElement>('input[data-expert-field="role"]')?.value ?? '',
      modelId: row.querySelector<HTMLInputElement>('input[data-expert-field="modelId"]')?.value ?? '',
      lens: row.querySelector<HTMLTextAreaElement>('textarea[data-expert-field="lens"]')?.value ?? ''
    }));
  }
};
let governanceReadFailed = false;
// Only an explicit server BLOCKED status counts; an older server without the
// field is treated as having no status rather than as a blocked chain.
const pluginGovernanceBlockedCode = (): string | undefined => {
  const status = model.pluginGovernanceStatus;
  return status?.state === 'BLOCKED' ? status.errorCode : undefined;
};
let governanceActionNotice: { key: string; text: string; error: boolean } | undefined;
// Dream maintenance starts with the app. Stop applies only until the next launch.
let dreamMaintenanceUserStopped = false;
let dreamMaintenanceAutoStartAttempted = false;
let dreamMaintenanceAutoStartFailed = false;
let dreamMaintenanceStarting = false;
let dreamMaintenanceEnsure: Promise<void> | undefined;
const pendingGovernanceActions = new Set<string>();
const governanceBusyKey = (element: HTMLElement): string => element.dataset.memoryId ? `memory:${element.dataset.memoryId}`
  : element.dataset.pluginId ? `plugin:${element.dataset.pluginId}` : element.dataset.proposalId ? `evolution:${element.dataset.proposalId}` : 'dream';
const pendingMemoryActions = new Set<string>();
const memoryActionsAwaitingRefresh = new Set<string>();
const syncMemoryActionControls = (): void => {
  app.querySelectorAll<HTMLButtonElement>('[data-action="plugin-action"], [data-action="evolution-action"], [data-action="run-dream"], [data-action="start-dream-maintenance"], [data-action="stop-dream-maintenance"]').forEach(button => {
    const busy = pendingGovernanceActions.has(governanceBusyKey(button));
    if (busy) {
      button.dataset.idleLabel ??= button.textContent ?? '';
      button.textContent = '处理中…';
      button.setAttribute('aria-busy', 'true');
    } else if (button.dataset.idleLabel !== undefined) {
      button.textContent = button.dataset.idleLabel;
      delete button.dataset.idleLabel;
      button.removeAttribute('aria-busy');
    }
    button.disabled = busy || !desktopBridge.isNative();
    if (!desktopBridge.isNative()) button.title = '请在桌面应用中操作';
  });
  app.querySelectorAll<HTMLButtonElement>('[data-action="memory-action"], [data-action="memory-edit"]').forEach((button) => {
    const pending = pendingMemoryActions.has(button.dataset.memoryId ?? '') || memoryActionsAwaitingRefresh.has(button.dataset.memoryId ?? '');
    if (pending) {
      button.dataset.idleLabel ??= button.textContent ?? '';
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.textContent = pendingMemoryActions.has(button.dataset.memoryId ?? '') ? '处理中…' : '等待刷新';
    } else if (button.dataset.idleLabel !== undefined) {
      button.textContent = button.dataset.idleLabel;
      delete button.dataset.idleLabel;
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
  });
};
let lastRecovery: { reconciled: number; atMs: number; execution: number; roles: number; dream: number; pendingApprovals: number; pendingApprovalRecords: Array<Record<string, unknown>>; leaseRecords: RuntimeExecutionRecord[]; revokedLeases: number; revokedLeaseRecords: Array<Record<string, unknown>>; executionRecords: RuntimeExecutionRecord[]; workspace?: { status?: string; head?: string | null; observationDigest?: string | null; changedFiles?: number; staged?: number; unstaged?: number; untracked?: number; conflicted?: number; statusCodes?: string[]; pathDigests?: string[]; pathDigestTruncated?: boolean }; remote?: RuntimeRemoteRecoveryStatus } | undefined;
let exportNotice: string | undefined;
let taskExportBusy = false;
let taskExportNotice: { text: string; error: boolean } | undefined;
let focusedRunId: string | null = null;
let runsPage = 1;
let memoryPage = 1;
let memoryRecordPage = 1;
interface MemoryEditState {
  memoryId: string;
  statement: string;
  scope: string;
  confidence: string;
  sourceEventIds: string;
  sensitivity: string;
}
let memoryEditState: MemoryEditState | undefined;
let memoryEditError = '';
// The legacy card select (localStorage 'hmcodex.pinnedModel') is gone. The
// composer picker is per task: a choice stays on that task and is passed when
// the task launches. A task that has not chosen one uses the Settings model.
// The legacy key is migrated once at startup (migrate-then-delete), see pinMigrationReady.
let routeFailure: (RouteFailureNotice & { threadId?: string }) | undefined;
// A workspace digest conflict makes the old checkpoint unsafe to resume. Keep
// the conflict bound to its thread so retry can replan against current files
// instead of entering the same recovery check again.
let recoveryWorkspaceConflictThreadId: string | undefined;
let recoveryEvidenceConflictThreadId: string | undefined;
let routingSettingsRunId: string | undefined;
const pinNoticeSession = createPinNoticeSession(localStorage);
// runtime runId -> owning thread id (recorded at run start, completed by the bridge result).
const runThreadIds = new Map<string, string | undefined>();
let currentRunThreadId: string | undefined;
let pinMigrationReady: Promise<void> = Promise.resolve();

const hostClock = createHostClock();
const syncHostClock = async (): Promise<number> => {
  if (!desktopBridge.isNative()) return hostClock.now();
  try {
    const hostMs = await desktopBridge.hostNowMs();
    if (typeof hostMs === 'number' && Number.isFinite(hostMs) && hostMs > 0) {
      return hostClock.sync(hostMs);
    }
  } catch {
    // Fall back to the local clock estimate if IPC is unavailable.
  }
  return hostClock.now();
};

// Task sessions
// Each session owns the per-invocation fields that used to be singletons.
// The module-level `let`s above always hold the SELECTED session's live state;
// withSession() swaps another session's state in for a synchronous projection
// and restores it afterwards, so existing reducers keep working untouched.
const sessionController = new TaskSessionController({ model, now: () => hostClock.now() });

const captureScopedState = (): ScopedRunState => ({
  running,
  taskProgressMessage,
  pendingCancellationRunId,
  runtimeStreamObserved,
  activeRuntimeRunId,
  runtimeEventFloorMs,
  lastRuntimeEventSequence,
  currentRunThreadId,
  pendingApprovalResolutions,
  observedRuntimeEvents,
  lastSubmitReceipt,
  routeFailure,
  pendingUncertainRecovery,
  recoveryWorkspaceConflictThreadId,
  recoveryEvidenceConflictThreadId,
  model
});

const installScopedState = (state: ScopedRunState): void => {
  running = state.running;
  taskProgressMessage = state.taskProgressMessage;
  pendingCancellationRunId = state.pendingCancellationRunId;
  runtimeStreamObserved = state.runtimeStreamObserved;
  activeRuntimeRunId = state.activeRuntimeRunId;
  runtimeEventFloorMs = state.runtimeEventFloorMs;
  lastRuntimeEventSequence = state.lastRuntimeEventSequence;
  currentRunThreadId = state.currentRunThreadId;
  pendingApprovalResolutions = state.pendingApprovalResolutions;
  observedRuntimeEvents = state.observedRuntimeEvents;
  lastSubmitReceipt = state.lastSubmitReceipt as SubmitReceipt | undefined;
  routeFailure = state.routeFailure;
  pendingUncertainRecovery = state.pendingUncertainRecovery;
  recoveryWorkspaceConflictThreadId = state.recoveryWorkspaceConflictThreadId;
  recoveryEvidenceConflictThreadId = state.recoveryEvidenceConflictThreadId;
  model = state.model;
};

/** >0 while a non-selected session's state is installed; suppresses DOM writes. */
let scopedProjectionDepth = 0;

/**
 * Synchronously project `fn` against the session that owns it. Only the
 * selected session's globals are installed when fn runs — a background
 * settle/event can never leak into what the user is looking at. The callback
 * must be synchronous: an async gap would let the swapped-out globals drift.
 */
const selectedImageAttachments = (): ComposerImageAttachment[] =>
  sessionController.selected()?.imageAttachments ?? [];

const setSelectedImageAttachments = (attachments: ComposerImageAttachment[]): void => {
  const selected = sessionController.selected();
  if (selected) selected.imageAttachments = attachments.slice();
};

const renderComposerAttachmentsInnerHtml = (attachments: readonly ComposerImageAttachment[]): string => {
  const locked = composerInputLocked();
  return attachments.map((item) => `
    <div class="composer-attachment-chip" data-attachment-id="${escapeHtml(item.id)}" title="${escapeHtml(`${item.name} (${formatAttachmentSize(item.sizeBytes)})`)}">
      <img src="${escapeHtml(item.dataUrl)}" alt="${escapeHtml(item.name)}">
      <span class="composer-attachment-meta">${escapeHtml(item.name)}</span>
      <button class="composer-attachment-remove" type="button" data-action="remove-attachment" data-attachment-id="${escapeHtml(item.id)}" ${locked ? 'disabled' : ''} title="移除图片" aria-label="移除图片 ${escapeHtml(item.name)}">×</button>
    </div>`).join('');
};

function syncComposerAttachments(): void {
  const strip = app?.querySelector<HTMLElement>('[data-composer-attachments]');
  const attachments = selectedImageAttachments();
  if (strip) {
    strip.hidden = attachments.length === 0;
    const html = renderComposerAttachmentsInnerHtml(attachments);
    if (strip.innerHTML !== html) strip.innerHTML = html;
  }
  const promptError = app?.querySelector<HTMLElement>('#composer-prompt-error');
  if (promptError) {
    promptError.hidden = !composerPromptError;
    promptError.textContent = composerPromptError;
  }
  const attachBtn = app?.querySelector<HTMLButtonElement>('[data-action="attach-image"]');
  if (attachBtn) {
    setDisabledIfChanged(attachBtn, composerInputLocked());
  }
  updateThreadList();
}

const addComposerImageFiles = async (files: readonly File[]): Promise<void> => {
  if (!files.length) return;
  if (composerInputLocked()) {
    composerPromptError = workspaceChanging ? '目录切换中，请稍候后再粘贴图片。' : '输入栏暂时不能使用，请稍候。';
    syncComposerAttachments();
    return;
  }
  const result = await appendValidatedImages(selectedImageAttachments(), files);
  setSelectedImageAttachments(result.attachments);
  composerPromptError = result.error ?? '';
  syncComposerAttachments();
  if (result.added.length > 0) {
    app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.focus({ preventScroll: true });
  }
};

const sessionRailSignature = (session: TaskSession): string =>
  `${session.running ? 1 : 0}:${session.taskProgressMessage}:${sessionController.pendingApprovalCount(session)}:${session.activeRuntimeRunId && clarificationsByRun.has(session.activeRuntimeRunId) ? clarificationsByRun.get(session.activeRuntimeRunId)!.requestId : ''}:${session.threadId ?? session.currentRunThreadId ?? session.model.activeThreadId ?? ''}:${session.model.activeRun?.title ?? ''}:${session.model.activeRun?.state ?? ''}:${session.lastSubmitReceipt?.prompt ?? ''}:${session.imageAttachments.length}`;

const withSession = <T>(clientSessionId: string, fn: () => T): T => {
  const session = sessionController.forClientSessionId(clientSessionId);
  if (!session) throw new Error(`TASK_SESSION_UNKNOWN:${clientSessionId}`);
  const selected = sessionController.selected();
  if (!selected) throw new Error('TASK_SESSION_NONE_SELECTED');
  const run = (): T => {
    const result = fn();
    if (result && typeof (result as { then?: unknown }).then === 'function') {
      throw new Error('withSession callback must be synchronous');
    }
    return result;
  };
  if (session === selected) {
    try {
      return run();
    } finally {
      // Keep the controller's copy of the selected state live so expiry scans,
      // running counts and thread lookups never read a stale model.
      Object.assign(selected, captureScopedState());
    }
  }
  Object.assign(selected, captureScopedState());
  const selectedThreadsBefore = selected.model.threads;
  const approvalsBefore = session.model.approvals;
  const railBefore = sessionRailSignature(session);
  session.model = sharedProjection(session.model, selected.model);
  installScopedState(session);
  scopedProjectionDepth += 1;
  try {
    return run();
  } finally {
    scopedProjectionDepth -= 1;
    Object.assign(session, captureScopedState());
    installScopedState(selected);
    model = mergeSharedThreads(model, session.model);
    syncSelectedSession();
    if (session.model.approvals !== approvalsBefore) scheduleApprovalExpiry();
    if (sessionRailSignature(session) !== railBefore || model.threads !== selectedThreadsBefore) {
      scheduleRender();
    }
  }
};

// The controller's stored copy can lag the live selected globals between
// withSession calls; the live flag is authoritative for the selected session.
const anyTaskRunning = (): boolean => {
  if (scopedProjectionDepth === 0) syncSelectedSession();
  return running || sessionController.anyTaskRunning();
};

// Threads are shared state: a background run finishing must surface its thread
// in the selected session's catalog without waiting for a dashboard refresh.
const mergeSharedThreads = (into: HarnessReadModel, from: HarnessReadModel): HarnessReadModel => {
  if (into.threads === from.threads) return into;
  const byId = new Map(into.threads.map((thread) => [thread.id, thread]));
  for (const thread of from.threads) {
    const existing = byId.get(thread.id);
    if (!existing || (thread.updatedAtMs ?? 0) > (existing.updatedAtMs ?? 0)) {
      byId.set(thread.id, existing ? pinThreadCreatedAt(existing, thread) : thread);
    }
  }
  return { ...into, threads: [...byId.values()] };
};

const sharedProjection = (target: HarnessReadModel, source: HarnessReadModel): HarnessReadModel => ({
  ...mergeSharedThreads(target, source),
  connection: source.connection,
  runtime: source.runtime,
  feedback: source.feedback,
  memories: source.memories,
  dreamRuns: source.dreamRuns,
  plugins: source.plugins,
  pluginVersions: source.pluginVersions,
  pluginGovernanceStatus: source.pluginGovernanceStatus,
  evolutionProposals: source.evolutionProposals,
  evolutionReports: source.evolutionReports,
  evolutionControl: source.evolutionControl,
  supportBundle: source.supportBundle,
  modelEgress: source.modelEgress,
  modelUsage: source.modelUsage
});

const syncSelectedSession = (): void => {
  const selected = sessionController.selected();
  if (selected && scopedProjectionDepth === 0) Object.assign(selected, captureScopedState());
};

let sessionWorkspaceSyncSeq = 0;
let sessionWorkspaceSyncInFlight = false;

/**
 * Park the selected session's live state and install another session's.
 * The approval confirmation belongs to whichever session displayed it, so a
 * switch always dismisses it — a hidden session can never be approved by a
 * stale modal.
 */
const switchSession = (clientSessionId: string): boolean => {
  if (workspaceChanging && !sessionWorkspaceSyncInFlight) return false;
  const selected = sessionController.selected();
  if (!selected) return false;
  if (selected.clientSessionId === clientSessionId) {
    if (activePage !== 'workbench' || settingsVisible || Boolean(historyView)) {
      parkHistoryTranscript();
      historyView = undefined;
      historyRenderSerial++;
      activePage = 'workbench';
      settingsVisible = false;
      render();
      flushContextPanelImmediate();
      revealLatestTranscript();
      return true;
    }
    return false;
  }
  const target = sessionController.select(clientSessionId);
  if (!target) return false;
  const previousRoot = (selected.model.workspace.rootPath || selected.workspacePath || '').trim();
  const draft = app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
  selected.promptDraft = draft?.value ?? selected.promptDraft;
  Object.assign(selected, captureScopedState());
  parkLiveTimeline(selected.clientSessionId);
  parkHistoryTranscript();
  if (draft) draft.value = target.promptDraft;
  // The draft being left may be pristine — drop it rather than orphan a row.
  sessionController.pruneIdleDrafts(target.clientSessionId);
  target.model = sharedProjection(target.model, selected.model);
  installScopedState(target);
  inlineApprovalConfirmation = undefined;
  historyView = undefined;
  historyRenderSerial++;
  activePage = 'workbench';
  settingsVisible = false;
  focusedRunId = null;
  taskActionNotice = '';
  transcriptStick = true;
  transcriptScrollTop = 0;
  dismissComposerModelMenu();
  const targetRoot = (target.model.workspace.rootPath || target.workspacePath || '').trim();
  const needsWorkspaceSync = desktopBridge.isNative() && Boolean(targetRoot)
    && (!previousRoot || !sameWorkspaceRoot(previousRoot, targetRoot));
  if (needsWorkspaceSync) {
    const syncSeq = ++sessionWorkspaceSyncSeq;
    sessionWorkspaceSyncInFlight = true;
    workspaceChanging = true;
    const previousWorkspaceReady = workspaceReady;
    workspaceReady = previousWorkspaceReady.catch(() => undefined).then(async () => {
      try {
        await desktopBridge.setWorkspace(targetRoot);
      } catch (error) {
        withSession(target.clientSessionId, () => {
          update(appendErrorTimelineItem({
            ...model, workspace: { ...model.workspace, stale: true },
            composer: { ...model.composer, enabled: false }
          }, '会话工作区', error));
        });
      } finally {
        if (syncSeq === sessionWorkspaceSyncSeq) {
          sessionWorkspaceSyncInFlight = false;
          workspaceChanging = false;
          scheduleRender();
        }
      }
    });
  }
  render();
  const composer = app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
  if (composer) composer.value = target.promptDraft;
  flushContextPanelImmediate();
  revealLatestTranscript();
  if (!needsWorkspaceSync) flushFollowUp(clientSessionId);
  return true;
};

/** Park the running selected session and open a clean draft for a new task. */
const parkForNewDraft = (workspaceOverride?: {
  unboundProject: boolean;
  workspaceGrant?: WorkspaceGrant;
  workspaceEntries?: WorkspaceEntry[];
}): void => {
  const selected = sessionController.selected();
  const previousComposer = app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
  const draftText = previousComposer?.value ?? '';
  if (selected) {
    selected.promptDraft = draftText;
    Object.assign(selected, captureScopedState());
    parkLiveTimeline(selected.clientSessionId);
  }
  parkHistoryTranscript();
  if (previousComposer) previousComposer.value = '';
  // Derive the draft's model from the shared projection — workspace grant,
  // runtime connection and threads stay; only the per-run state resets.
  const base = model;
  const cleanBase: HarnessReadModel = {
    ...base,
    activeRun: undefined,
    activeThreadId: undefined,
    resumeThreadId: undefined,
    timeline: [],
    subAgents: [],
    councils: [],
    approvals: [],
    decisions: [],
    continuousVerification: [],
    processVerification: undefined,
    composer: { ...base.composer, enabled: true }
  };
  const keepUnbound = workspaceOverride ? workspaceOverride.unboundProject : selected?.unboundProject === true;
  let clean = cleanBase;
  if (workspaceOverride) {
    if (workspaceOverride.unboundProject) {
      clean = clearWorkspace(cleanBase);
    } else if (workspaceOverride.workspaceGrant) {
      clean = setWorkspace(
        cleanBase,
        workspaceOverride.workspaceGrant.rootLabel,
        '',
        workspaceOverride.workspaceEntries ?? [],
        workspaceOverride.workspaceGrant.rootPath
      );
    }
  } else if (keepUnbound) {
    clean = clearWorkspace(cleanBase);
  }
  const cleared = setCellsSession(clean, undefined);
  const draftWorkspacePath = keepUnbound ? '' : (cleared.workspace.rootPath ?? '');
  const draft = sessionController.ensureDraftSession(draftWorkspacePath, {
    model: cleared,
    unboundProject: keepUnbound,
  });
  // Repeated "new task" clicks must not stack up empty drafts in the rail.
  sessionController.pruneIdleDrafts(draft.clientSessionId);
  installScopedState(draft);
  inlineApprovalConfirmation = undefined;
  historyView = undefined;
  historyRenderSerial++;
  activePage = 'workbench';
  settingsVisible = false;
  focusedRunId = null;
  taskActionNotice = '';
  transcriptStick = true;
  transcriptScrollTop = 0;
  dismissComposerModelMenu();
  syncSelectedSession();
  scheduleApprovalExpiry();
  render();
  const composer = app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
  if (composer) composer.value = '';
  flushContextPanelImmediate();
};
interface TaskBudget {
  maxTokens?: number;
  maxToolRounds?: number;
  maxCost?: number;
}
let taskBudget: TaskBudget = (() => {
  try {
    const parsed = JSON.parse(localStorage.getItem('hmcodex.taskBudget') ?? '{}') as TaskBudget;
    const parsedTokens = parsed.maxTokens;
    const parsedRounds = parsed.maxToolRounds;
    const parsedCost = parsed.maxCost;
    return {
      ...(typeof parsedTokens === 'number' && Number.isInteger(parsedTokens) && parsedTokens > 0 ? { maxTokens: parsedTokens } : {}),
      ...(typeof parsedRounds === 'number' && Number.isInteger(parsedRounds) && parsedRounds > 0 ? { maxToolRounds: parsedRounds } : {}),
      ...(typeof parsedCost === 'number' && Number.isFinite(parsedCost) && parsedCost >= 0 ? { maxCost: parsedCost } : {})
    };
  } catch { return {}; }
})();
let taskActionNotice = '';
const desktopNoticePolicy = new DesktopNoticePolicy();
let desktopNoticeFailed = false;
const noticeTaskTitle = (targetRunId?: string, explicitTitle?: string): string | undefined => {
  const threadId = (targetRunId ? runThreadIds.get(targetRunId) : undefined) ?? currentRunThreadId;
  const threadTitle = threadId
    ? model.threads.find((item) => item.id === threadId)?.title
    : undefined;
  return [explicitTitle, threadTitle, model.activeRun?.title, lastSubmitReceipt?.prompt]
    .find((candidate) => !isGenericTaskTitle(candidate));
};
// Notification delivery is best-effort: a rejected invoke must never abort
// the approval/task projection, and the in-app warning shows once per session.
const sendDesktopNotice = (notice: DesktopNotice): void => {
  if (!desktopBridge.isNative()) return;
  void deliverDesktopNotice(notice, (item) => desktopBridge.showDesktopNotification(item)).then((outcome) => {
    if (outcome !== 'failed' || desktopNoticeFailed) return;
    desktopNoticeFailed = true;
    console.warn('[desktop-notification] delivery failed');
    taskActionNotice = 'Windows 通知未能发送，请留意应用内审批和任务状态。';
    render();
  });
};
let composerPromptError = '';
const primaryPages: Record<string, { title: string; description: string }> = {
  workbench: { title: '工作台', description: '' },
  runs: { title: '运行记录', description: '历史运行、状态和证据将在此处集中查看。' },
  workspace: { title: '工作区', description: '授权工作区、快照和文件证据将在此处集中查看。' },
  memory: { title: '记忆', description: '已激活记忆和后台整理状态将在此处集中查看。' },
  safety: { title: '能力与安全', description: '能力边界、审批、安全与治理快照将在此处集中查看。' },
  diagnostics: { title: '设置与诊断', description: '模型、存储、支持包和故障诊断将在此处集中查看。' }
};
let settingsVisible = false;
let settingsLoading = false;
let settingsSaving = false;
let settingsError = '';
let settingsSaved = false;
let settingsConfigPath = '';
let settingsConfig: ModelConfig | undefined;
const settingsSections = {
  model: { title: '模型配置', description: '选择模型服务与连接方式，并管理这一家的模型目录。这里保存的是全局默认模型；某个任务在输入框里另选过模型时，仍使用那个任务自己的模型。', icon: 'cpu' },
  routing: { title: '模型与路由', description: '查看每次任务的路由决策、候选方案与未采用原因，以及累计缓存命中率和成本。', icon: 'list-tree' },
  connectors: { title: '连接器', description: '接入 GitHub、REST/Webhook 与 MCP 外部服务。凭据隔离存储，外部写入自动触发人工审批门禁。', icon: 'plug' },
  jev: { title: 'Jev 决策平面', description: '配置真实 Jev endpoint、端口、模型和认证环境变量。', icon: 'waypoints' },
  personalization: { title: '个性化', description: '设置全局回复习惯与自定义指令。', icon: 'user-round' },
  storage: { title: '存储', description: '查看数据库占用、配置路径，并归档旧运行记录以回收空间。', icon: 'file-cog' },
  archive: { title: '已归档', description: '查看和恢复本机归档的项目与会话。归档只在列表中隐藏，不删除配置或历史。', icon: 'archive' },
};
type SettingsSection = keyof typeof settingsSections;
const editableSettingsSections = new Set<SettingsSection>(['model', 'jev', 'personalization']);
let settingsSection: SettingsSection = 'model';
let desktopCellsSettings = defaultDesktopCellsSettings();
let settingsSearch = '';
let settingsDraft: Record<string, string> | undefined;
let imageSecretSavedByEnv: Record<string, boolean> = {};
let imageSecretClearRequested = false;
let storageCapacityAssessment: { level?: string; totalBytes?: number; maxBytes?: number; ratio?: number; fileCount?: number } | undefined;
let storageCapacityLoading = false;
let storageCompacting = false;
let storageActionNotice: { text: string; error?: boolean } | undefined;
let connectorsList: RuntimeConnectorRecord[] = [];
let connectorTemplates: RuntimeConnectorTemplate[] = [];
let connectorsConfigPath = '';
let connectorsLoading = false;
let connectorsLoaded = false;
let connectorsSaving = false;
let connectorsTestingId: string | undefined;
let connectorsError = '';
let connectorsNotice = '';
let connectorTestResults: Record<string, RuntimeConnectorTestResult> = {};
let connectorEditor: ConnectorEditorDraft | undefined;
let catalogSession: CatalogSession = emptyCatalogSession();
let composerModelOpen = false;
let composerReasoningOpen = false;
const loadTaskComposerModels = (): Record<string, string> => {
  try { return readTaskComposerModels(localStorage.getItem(TASK_COMPOSER_MODEL_STORAGE_KEY)); }
  catch { return {}; }
};
let taskComposerModels = loadTaskComposerModels();
const loadTaskComposerReasoningEfforts = (): Record<string, ReasoningEffort> => {
  try { return readTaskComposerReasoningEfforts(localStorage.getItem(TASK_COMPOSER_REASONING_STORAGE_KEY)); }
  catch { return {}; }
};
let taskComposerReasoningEfforts = loadTaskComposerReasoningEfforts();
let catalogLoaded = false;
let catalogLoading = false;
let catalogAttempted = false;
let catalogSaving = false;
let catalogPickerDialog: HTMLDialogElement | undefined;

interface ProjectBookmark {
  id: string;
  name: string;
  path: string;
  paths: string[];
  lastUsedAtMs: number;
}

interface ProjectGroup {
  id: string;
  name: string;
  path?: string;
  threads: HarnessReadModel['threads'];
  discovered: boolean;
}

const PROJECTS_STORAGE_KEY = 'hmcodex.projects.v1';
const LAST_PROJECT_STORAGE_KEY = 'hmcodex.lastProjectId';
const LAST_NEW_TASK_PROJECT_STORAGE_KEY = 'hmcodex.lastNewTaskProjectId.v1';
const PROJECT_ORDER_STORAGE_KEY = 'hmcodex.projectOrder.v1';
const THREAD_ARCHIVE_STORAGE_KEY = 'hmcodex.threadArchives.v1';
let threadArchiveNotice: { text: string; error?: boolean; undoId?: string; undoProjectId?: string } | undefined;
const readThreadArchives = (): Record<string, number> => {
  const value: unknown = JSON.parse(localStorage.getItem(THREAD_ARCHIVE_STORAGE_KEY) ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.entries(value).some(([id, at]) => !id || typeof at !== 'number' || !Number.isFinite(at) || at < 0)) {
    throw new Error('INVALID_THREAD_ARCHIVES');
  }
  return Object.fromEntries(Object.entries(value)) as Record<string, number>;
};
let threadArchives: Record<string, number> = (() => {
  try { return readThreadArchives(); }
  catch { threadArchiveNotice = { text: '无法读取本机归档状态，请检查本地存储后重试。', error: true }; return {}; }
})();
const isThreadArchived = (id?: string): boolean => Boolean(id && Object.hasOwn(threadArchives, id));
// Archive is local list metadata, like project bookmarks. Runtime history and
// checkpoints stay untouched; dashboard refreshes cannot reset these flags.
const writeThreadArchive = (id: string, archived: boolean): boolean => {
  try {
    const next = readThreadArchives();
    if (archived) next[id] = next[id] ?? Date.now();
    else delete next[id];
    localStorage.setItem(THREAD_ARCHIVE_STORAGE_KEY, JSON.stringify(next));
    threadArchives = next;
    return true;
  } catch {
    threadArchiveNotice = { text: '归档状态保存失败，未更改会话。请检查本地存储后重试。', error: true };
    return false;
  }
};
const threadArchiveBlocked = (id: string): boolean => (model.activeThreadId === id && (running || liveTaskRunning()))
  || [...sessionController.sessions.values()].some((session) => session.running
    && (session.threadId === id || session.currentRunThreadId === id || session.model.activeThreadId === id));
const PROJECT_ARCHIVE_STORAGE_KEY = 'hmcodex.projectArchives.v1';
interface ProjectArchiveRecord { name: string; path: string; archivedAtMs: number; }
const readProjectArchives = (): Record<string, ProjectArchiveRecord> => {
  const value: unknown = JSON.parse(localStorage.getItem(PROJECT_ARCHIVE_STORAGE_KEY) ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.entries(value).some(([id, record]) => !id || !record || typeof record !== 'object' || Array.isArray(record)
      || typeof (record as ProjectArchiveRecord).name !== 'string'
      || typeof (record as ProjectArchiveRecord).path !== 'string'
      || typeof (record as ProjectArchiveRecord).archivedAtMs !== 'number'
      || !Number.isFinite((record as ProjectArchiveRecord).archivedAtMs)
      || (record as ProjectArchiveRecord).archivedAtMs < 0)) {
    throw new Error('INVALID_PROJECT_ARCHIVES');
  }
  return Object.fromEntries(Object.entries(value)) as Record<string, ProjectArchiveRecord>;
};
let projectArchives: Record<string, ProjectArchiveRecord> = (() => {
  try { return readProjectArchives(); }
  catch { threadArchiveNotice = { text: '无法读取本机项目归档状态，请检查本地存储后重试。', error: true }; return {}; }
})();
const isProjectArchived = (id?: string): boolean => Boolean(id && id !== PROJECTLESS_ID && Object.hasOwn(projectArchives, id));
// Project archive is local list metadata like thread archives: the project
// bookmark, its sessions and their history are never deleted or modified.
const writeProjectArchive = (id: string, record: ProjectArchiveRecord | null): boolean => {
  try {
    const next = readProjectArchives();
    if (record) next[id] = record;
    else delete next[id];
    localStorage.setItem(PROJECT_ARCHIVE_STORAGE_KEY, JSON.stringify(next));
    projectArchives = next;
    return true;
  } catch {
    threadArchiveNotice = { text: '项目归档状态保存失败，未更改项目。请检查本地存储后重试。', error: true };
    return false;
  }
};
const projectArchiveBlocked = (id: string): boolean => Boolean(id) && ((running || liveTaskRunning()) && currentProjectId() === id
  || [...sessionController.sessions.values()].some((session) => session.running && projectIdForPath(session.workspacePath) === id));
const PROJECTLESS_ID = '__projectless__';
const PROJECTLESS_THREADS_KEY = 'hmcodex.projectlessThreads.v1';
const readProjectlessThreadIds = (): Set<string> => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PROJECTLESS_THREADS_KEY) ?? '[]');
    if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || !id.trim())) return new Set();
    return new Set(value.map((id: string) => id.trim()));
  } catch {
    return new Set();
  }
};
let projectlessThreadIds = readProjectlessThreadIds();
const rememberProjectlessThread = (threadId: string | undefined): void => {
  const id = threadId?.trim();
  if (!id || projectlessThreadIds.has(id)) return;
  projectlessThreadIds.add(id);
  try { localStorage.setItem(PROJECTLESS_THREADS_KEY, JSON.stringify([...projectlessThreadIds])); }
  catch { /* storage may be unavailable */ }
};
/** True when this session was started without a saved project, even if a default cwd was filled in later. */
const sessionStartedWithoutProject = (session: TaskSession | undefined): boolean =>
  Boolean(session && (session.unboundProject || !(session.model.workspace.rootPath || session.workspacePath || '').trim()));
const rememberUnboundSessionThread = (session: TaskSession | undefined, threadId?: string): void => {
  if (!sessionStartedWithoutProject(session)) return;
  // Only the session's own thread. model.activeThreadId can still point at a
  // project thread the user has not started this unbound task into.
  rememberProjectlessThread(threadId ?? session?.threadId ?? session?.currentRunThreadId);
};
const syncProjectlessThreadsFromSessions = (): void => {
  for (const session of sessionController.sessions.values()) rememberUnboundSessionThread(session);
};
const loadProjectCatalogState = (): { catalog: ProjectBookmark[]; orderIds: string[]; lastId: string; lastNewTaskId: string; changed: boolean; idRemap: Record<string, string> } => {
  let raw: ProjectBookmark[] = [];
  try {
    const value = JSON.parse(localStorage.getItem(PROJECTS_STORAGE_KEY) ?? '[]') as unknown;
    if (Array.isArray(value)) {
      raw = value.filter((item): item is ProjectBookmark => Boolean(item) && typeof item === 'object'
        && typeof (item as ProjectBookmark).id === 'string'
        && typeof (item as ProjectBookmark).name === 'string'
        && typeof (item as ProjectBookmark).path === 'string');
    }
  } catch { raw = []; }
  const merged = mergeProjectBookmarksByWorkspaceRoot(raw);
  const dropped = dropEphemeralProjectBookmarks(merged.bookmarks);
  const bookmarks = dropped.bookmarks;
  const idRemap = merged.idRemap;
  const remap = (id: string): string => idRemap[id] ?? id;
  let orderIds: string[] = [];
  try {
    const value: unknown = JSON.parse(localStorage.getItem(PROJECT_ORDER_STORAGE_KEY) ?? 'null');
    if (Array.isArray(value)) {
      orderIds = [...new Set(value
        .filter((id): id is string => typeof id === 'string' && id !== PROJECTLESS_ID)
        .map(remap))];
    }
  } catch { /* fall back to the existing catalog order */ }
  if (!orderIds.length) orderIds = bookmarks.map((project) => project.id);
  let lastId = localStorage.getItem(LAST_PROJECT_STORAGE_KEY) ?? '';
  if (lastId) lastId = remap(lastId);
  if (lastId && !bookmarks.some((project) => project.id === lastId)) lastId = '';
  let lastNewTaskId = localStorage.getItem(LAST_NEW_TASK_PROJECT_STORAGE_KEY) ?? '';
  if (lastNewTaskId && lastNewTaskId !== PROJECTLESS_ID) {
    lastNewTaskId = remap(lastNewTaskId);
    if (!bookmarks.some((project) => project.id === lastNewTaskId)) lastNewTaskId = '';
  }
  const changed = dropped.removedIds.length > 0 || bookmarks.length !== raw.length || Object.keys(idRemap).length > 0
    || bookmarks.some((project, index) => {
      const before = raw[index];
      return !before || before.id !== project.id
        || before.path !== project.path
        || JSON.stringify(before.paths ?? []) !== JSON.stringify(project.paths)
        || Number(before.lastUsedAtMs) !== Number(project.lastUsedAtMs);
    });
  return { catalog: bookmarks as ProjectBookmark[], orderIds, lastId, lastNewTaskId, changed, idRemap };
};
const initialProjectCatalogState = loadProjectCatalogState();
let projectCatalog: ProjectBookmark[] = initialProjectCatalogState.catalog;
const projectOrderIds: string[] = initialProjectCatalogState.orderIds;
let lastProjectId = initialProjectCatalogState.lastId;
let lastNewTaskProjectId = initialProjectCatalogState.lastNewTaskId;
if (initialProjectCatalogState.changed) {
  try { localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projectCatalog)); } catch { /* storage may be unavailable */ }
  try { localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(projectOrderIds)); } catch { /* storage may be unavailable */ }
  if (lastProjectId) {
    try { localStorage.setItem(LAST_PROJECT_STORAGE_KEY, lastProjectId); } catch { /* storage may be unavailable */ }
  }
  if (lastNewTaskProjectId) {
    try { localStorage.setItem(LAST_NEW_TASK_PROJECT_STORAGE_KEY, lastNewTaskProjectId); } catch { /* storage may be unavailable */ }
  } else {
    try { localStorage.removeItem(LAST_NEW_TASK_PROJECT_STORAGE_KEY); } catch { /* storage may be unavailable */ }
  }
}
{
  const remapped = remapProjectArchiveIds(projectArchives, initialProjectCatalogState.idRemap);
  if (remapped.changed) {
    projectArchives = remapped.archives;
    try { localStorage.setItem(PROJECT_ARCHIVE_STORAGE_KEY, JSON.stringify(projectArchives)); } catch { /* storage may be unavailable */ }
  }
}
/** False until startup thread summary settles; avoids catalog-only then discovered flicker. */
let projectThreadsSummaryReady = !desktopBridge.isNative();
let projectPickerVisible = false;
let projectPickerMode: 'new-task' | 'draft-project' | 'select-thread' = 'new-task';
let projectPickerThreadId = '';
let projectPickerBusy = false;
let projectNameDialog: { path: string; suggestedName: string; draftName: string; followUp?: { mode: 'new-task' | 'draft-project' | 'select-thread'; threadId: string } } | undefined;
let projectNameError = '';
let projectEditDialog: { projectId: string; draftName: string; paths: string[]; busy: boolean; error?: string } | undefined;
let projectsSectionCollapsed = localStorage.getItem('hmcodex.projectsSectionCollapsed') === 'true';
const expandedProjectIds = new Set<string>([lastProjectId, PROJECTLESS_ID].filter(Boolean));
const collapsedProjectIds = new Set<string>();
const persistLastNewTaskProjectId = (id: string): void => {
  lastNewTaskProjectId = id;
  try {
    if (id) localStorage.setItem(LAST_NEW_TASK_PROJECT_STORAGE_KEY, id);
    else localStorage.removeItem(LAST_NEW_TASK_PROJECT_STORAGE_KEY);
  } catch { /* storage may be unavailable */ }
};
const knownNewTaskProjectIds = (): Set<string> => {
  const ids = new Set(projectCatalog.map((project) => project.id));
  for (const group of projectGroups()) {
    if (group.id !== PROJECTLESS_ID && group.path) ids.add(group.id);
  }
  return ids;
};
const defaultNewTaskProjectId = (): string => resolveDefaultNewTaskProjectId({
  activeProjectId: currentProjectId(),
  lastNewTaskProjectId,
  lastProjectId,
  savedProjectIds: knownNewTaskProjectIds(),
  isArchived: isProjectArchived,
});
const rememberActiveBoundProject = (projectId: string | undefined): void => {
  if (!projectId || projectId === PROJECTLESS_ID || isProjectArchived(projectId)) return;
  const saved = projectCatalog.find((item) => item.id === projectId);
  const group = saved ? undefined : projectGroups().find((item) => item.id === projectId && item.path);
  const targetPath = saved?.path ?? group?.path;
  const targetName = saved?.name ?? group?.name;
  const remembered = targetPath ? rememberProject(targetPath, targetName) : undefined;
  persistLastNewTaskProjectId(remembered?.id ?? saved?.id ?? projectId);
};

const projectIdForPath = (path: string): string => {
  const withoutDevicePrefix = path.trim().replaceAll('\\', '/').replace(/^\/\/\?\/UNC\//iu, '//').replace(/^\/\/\?\//u, '');
  const normalized = withoutDevicePrefix.replace(/[\\/]+/gu, '\\').replace(/\\$/u, '').toLocaleLowerCase();
  return normalized ? `project:${normalized}` : PROJECTLESS_ID;
};
const projectNameForPath = (path: string): string => path.trim().split(/[\\/]/).filter(Boolean).pop() || '未命名项目';
const projectTargetPaths = (project: ProjectBookmark): string[] => deduplicateWorkspaceRoots([project.path, ...project.paths]);
const persistProjectCatalog = (): void => {
  try { localStorage.setItem(PROJECTS_STORAGE_KEY, JSON.stringify(projectCatalog)); } catch { /* storage may be unavailable */ }
};
const rememberProject = (path: string, name?: string, options: { explicit?: boolean } = {}): ProjectBookmark | undefined => {
  const trimmed = path.trim();
  if (!trimmed || isEphemeralWorkspaceRoot(trimmed)) return undefined;
  // Do not auto-create a child `.../desktop` project when its parent repo is already saved.
  if (!options.explicit) {
    const normalizedTrimmed = trimmed.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
    if (normalizedTrimmed.endsWith('/desktop')) {
      const parentCandidate = trimmed.replace(/[\\/]+desktop[\\/]*$/i, '');
      if (parentCandidate && catalogProjectForPath(parentCandidate)) return undefined;
    }
  }
  const id = projectIdForPath(trimmed);
  const existing = projectCatalog.find((project) => project.id === id || projectTargetPaths(project).some((target) => sameWorkspaceRoot(target, trimmed)));
  const project = { id: existing?.id ?? id, name: name?.trim() || existing?.name || projectNameForPath(trimmed), path: trimmed,
    paths: deduplicateWorkspaceRoots([trimmed, ...(existing ? projectTargetPaths(existing) : [])]), lastUsedAtMs: Date.now() };
  projectCatalog = existing
    ? projectCatalog.map((item) => item.id === existing.id ? { ...item, ...project } : item)
    : [project, ...projectCatalog];
  lastProjectId = project.id;
  expandedProjectIds.add(project.id);
  try { localStorage.setItem(LAST_PROJECT_STORAGE_KEY, project.id); } catch { /* storage may be unavailable */ }
  persistProjectCatalog();
  return project;
};
const catalogProjectForPath = (path: string): ProjectBookmark | undefined =>
  projectCatalog.find((project) => projectTargetPaths(project).some((target) => sameWorkspaceRoot(target, path)));
const projectForThread = (thread: HarnessReadModel['threads'][number]): ProjectBookmark | undefined => {
  const path = thread.cwd?.trim();
  if (!path) return undefined;
  const main = mainCheckoutForTaskWorktree(path);
  return catalogProjectForPath(path) ?? (main ? catalogProjectForPath(main) : undefined);
};
const projectIdForThreadCwd = (cwd: string): string => sidebarProjectIdForCwd(cwd, {
  isEphemeral: isEphemeralWorkspaceRoot,
  savedProjectId: (path) => catalogProjectForPath(path)?.id,
  mainCheckout: (path) => mainCheckoutForTaskWorktree(path),
  projectIdForPath,
});
const sidebarProjectId = (thread: HarnessReadModel['threads'][number]): string =>
  sidebarProjectIdForThread(thread, projectlessThreadIds, projectIdForThreadCwd);
const threadListProjectName = (thread: HarnessReadModel['threads'][number]): string => {
  if (sidebarProjectId(thread) === PROJECTLESS_ID) return '未绑定项目';
  return projectForThread(thread)?.name
    ?? projectNameForPath(mainCheckoutForTaskWorktree(thread.cwd) ?? thread.cwd ?? '');
};
const hasPersistedTurn = (thread: HarnessReadModel['threads'][number]): boolean =>
  thread.turnCount > 0
  || Boolean(thread.resumable || thread.recoveryBlock || thread.checkpoint
    || (thread.resumeMode && thread.resumeMode !== 'NONE'));
const projectGroups = (): ProjectGroup[] => {
  syncProjectlessThreadsFromSessions();
  const visibleThreads = model.threads.filter(thread => hasPersistedTurn(thread) && !isThreadArchived(thread.id));
  const groups: ProjectGroup[] = projectCatalog.filter((project) => !isProjectArchived(project.id)).map((project) => ({
    id: project.id, name: project.name, path: project.path,
    threads: visibleThreads.filter((thread) => sidebarProjectId(thread) === project.id),
    discovered: false
  }));
  const discovered = new Map<string, ProjectGroup>();
  const projectIds = new Set(groups.map((group) => group.id));
  const projectless: ProjectGroup = { id: PROJECTLESS_ID, name: '未绑定项目', threads: [], discovered: false };
  for (const thread of visibleThreads) {
    const id = sidebarProjectId(thread);
    if (id === PROJECTLESS_ID) { projectless.threads.push(thread); continue; }
    if (projectIds.has(id) || isProjectArchived(id)) continue;
    const rawPath = thread.cwd?.trim();
    const path = rawPath ? (mainCheckoutForTaskWorktree(rawPath) ?? rawPath) : '';
    if (!path) continue;
    const existing = discovered.get(id);
    if (existing) existing.threads.push(thread);
    else discovered.set(id, { id, name: projectNameForPath(path), path, threads: [thread], discovered: true });
  }
  // In-memory task sessions live inside their project too: a workspace used
  // only by a running session still gets a discovered group so its row has a
  // home instead of a separate global switcher block.
  for (const session of sessionController.sessions.values()) {
    if (sessionStartedWithoutProject(session)) continue;
    const path = sessionWorkspacePath(session);
    if (!path || isEphemeralWorkspaceRoot(path)) continue;
    const id = projectIdForThreadCwd(path);
    if (id === PROJECTLESS_ID || projectIds.has(id) || discovered.has(id) || isProjectArchived(id)) continue;
    discovered.set(id, { id, name: projectNameForPath(path), path, threads: [], discovered: true });
  }
  groups.push(...discovered.values());
  groups.push(projectless);
  // Sidebar positions are independent of conversation activity and of whether
  // a discovered directory has since been saved as a project.
  const knownIds = new Set(projectOrderIds);
  let orderChanged = false;
  for (const group of groups) {
    if (group.id === PROJECTLESS_ID || knownIds.has(group.id)) continue;
    projectOrderIds.push(group.id);
    knownIds.add(group.id);
    orderChanged = true;
  }
  if (orderChanged) {
    try { localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(projectOrderIds)); } catch { /* storage may be unavailable */ }
  }
  const positions = new Map(projectOrderIds.map((id, index) => [id, index]));
  return groups.sort((left, right) => (positions.get(left.id) ?? Number.MAX_SAFE_INTEGER)
    - (positions.get(right.id) ?? Number.MAX_SAFE_INTEGER));
};
const currentProjectId = (): string => {
  syncProjectlessThreadsFromSessions();
  const active = model.threads.find((thread) => thread.id === model.activeThreadId);
  if (active) return sidebarProjectId(active);
  const selected = sessionController.selected();
  if (selected?.unboundProject) return PROJECTLESS_ID;
  const rootPath = (model.workspace.rootPath || selected?.workspacePath || '').trim();
  if (!rootPath) return PROJECTLESS_ID;
  return projectIdForThreadCwd(rootPath);
};
const currentProjectName = (): string => {
  syncProjectlessThreadsFromSessions();
  const active = model.threads.find((thread) => thread.id === model.activeThreadId);
  const projectId = currentProjectId();
  if (projectId === PROJECTLESS_ID && (active || sessionController.selected()?.unboundProject || !model.workspace.rootPath)) {
    return '未绑定项目';
  }
  return projectCatalog.find((project) => project.id === projectId)?.name
    || projectGroups().find((group) => group.id === projectId)?.name
    || model.workspace.rootLabel
    || '默认工作区';
};
const renderProjectPicker = (): string => {
  if (!projectPickerVisible) return '';
  const groups = projectGroups();
  const isNewTaskFlow = projectPickerMode === 'new-task' || projectPickerMode === 'draft-project';
  const defaultId = defaultNewTaskProjectId();
  const preferred = defaultId !== PROJECTLESS_ID
    ? (projectCatalog.find((project) => project.id === defaultId && !isProjectArchived(project.id))
      ?? groups.find((group) => group.id === defaultId && Boolean(group.path) && !isProjectArchived(group.id)))
    : undefined;
  const lastWasProjectless = defaultId === PROJECTLESS_ID && lastNewTaskProjectId === PROJECTLESS_ID;
  const selectableGroups = groups.filter((group) => group.id !== PROJECTLESS_ID && group.id !== preferred?.id && Boolean(group.path));
  return `<div class="project-picker-backdrop" role="presentation">
    <section class="project-picker-card" role="dialog" aria-modal="true" aria-labelledby="project-picker-title">
      <header class="project-picker-header">
        <div><span class="eyebrow">${isNewTaskFlow ? '新建会话' : '打开历史会话'}</span><h2 id="project-picker-title">选择项目</h2><p>${isNewTaskFlow ? '会话会归入所选项目。下次新建任务会默认沿用本次选择。' : '先切换到会话所属目录，再打开历史记录。'}</p></div>
        <button class="icon-button" type="button" data-action="close-project-picker" aria-label="关闭"><i data-lucide="x-circle"></i></button>
      </header>
      <div class="project-picker-body">
        ${preferred ? `<button class="project-picker-option project-picker-last-used" type="button" data-action="select-new-task-project" data-project-id="${escapeHtml(preferred.id)}"><i data-lucide="history"></i><span><strong>继续使用 ${escapeHtml(preferred.name)}</strong><small>${escapeHtml(preferred.path ?? '')}</small></span><em>上次使用</em></button>` : ''}
        <div class="project-picker-label">已保存项目</div>
        <div class="project-picker-list">
          ${selectableGroups.map((group) => `<button class="project-picker-option" type="button" data-action="select-new-task-project" data-project-id="${escapeHtml(group.id)}"><i data-lucide="folder"></i><span><strong>${escapeHtml(group.name)}</strong><small>${escapeHtml(group.path ?? '')}</small></span><span class="project-picker-count">${group.threads.length} 个会话</span></button>`).join('') || (!preferred ? '<div class="project-empty">还没有保存的项目</div>' : '')}
          <button class="project-picker-option project-picker-add" type="button" data-action="add-project"><i data-lucide="plus"></i><span><strong>添加项目</strong><small>选择一个目录并保存到项目列表</small></span></button>
          <button class="project-picker-option project-picker-none${lastWasProjectless ? ' project-picker-last-used' : ''}" type="button" data-action="select-new-task-project" data-project-id="${PROJECTLESS_ID}"><i data-lucide="circle-alert"></i><span><strong>不选择项目</strong><small>创建未绑定项目的会话</small></span>${lastWasProjectless ? '<em>上次使用</em>' : ''}</button>
        </div>
      </div>
      ${projectPickerBusy ? '<div class="project-picker-busy" role="status">正在切换项目…</div>' : ''}
    </section>
  </div>`;
};

const closeProjectPicker = (): void => {
  projectPickerVisible = false;
  projectPickerBusy = false;
  projectPickerThreadId = '';
  render();
};

const renderProjectNameDialog = (): string => {
  const flow = projectNameDialog;
  if (!flow) return '';
  return `<div class="project-picker-backdrop" role="presentation">
    <section class="project-name-card" role="dialog" aria-modal="true" aria-labelledby="project-name-title" aria-describedby="project-name-description">
      <header class="project-name-header"><div><span class="eyebrow">新建项目</span><h2 id="project-name-title">给项目起个名字</h2></div><button class="icon-button" type="button" data-action="cancel-project-name" aria-label="取消"><i data-lucide="x-circle"></i></button></header>
      <p id="project-name-description">这个名称只用于 dda 中识别项目，不会修改文件夹名称。</p>
      <label class="project-name-field"><span>项目名称</span><input data-role="project-name" type="text" maxlength="80" value="${escapeHtml(flow.draftName)}" placeholder="例如：我的 Agent 项目" autocomplete="off"></label>
      ${projectNameError ? `<p class="project-name-error" role="alert">${escapeHtml(projectNameError)}</p>` : ''}
      <div class="project-name-path" title="${escapeHtml(flow.path)}"><i data-lucide="folder-open"></i><span>${escapeHtml(flow.path)}</span></div>
      <footer class="project-name-actions">
        <button class="secondary-button" type="button" data-action="cancel-project-name">取消</button>
        <button class="secondary-button" type="button" data-action="skip-project-name">使用文件夹名</button>
        <button class="primary-action project-name-save" type="button" data-action="save-project-name">保存项目名称</button>
      </footer>
    </section>
  </div>`;
};

const renderProjectEditDialog = (): string => {
  const flow = projectEditDialog;
  if (!flow) return '';
  const project = projectCatalog.find((item) => item.id === flow.projectId);
  if (!project) return '';
  return `<div class="project-picker-backdrop" role="presentation">
    <section class="project-edit-card" role="dialog" aria-modal="true" aria-labelledby="project-edit-title">
      <header class="project-name-header"><div><span class="eyebrow">项目设置</span><h2 id="project-edit-title">编辑项目</h2></div><button class="icon-button" type="button" data-action="cancel-project-edit" aria-label="关闭"><i data-lucide="x-circle"></i></button></header>
      <label class="project-name-field"><span>项目名称</span><input data-role="project-edit-name" type="text" maxlength="80" value="${escapeHtml(flow.draftName)}" autocomplete="off"></label>
      <h3 class="project-target-heading">源文件夹</h3>
      <div class="project-target-list">
        ${flow.paths.map((path, index) => {
          const displayPath = workspaceRootForDisplay(path);
          return `<div class="project-target-row"><i data-lucide="folder"></i><span title="${escapeHtml(displayPath)}">${escapeHtml(displayPath)}</span><button class="icon-button small" type="button" data-action="remove-project-target" data-project-id="${escapeHtml(flow.projectId)}" data-target-index="${index}" aria-label="移除 ${escapeHtml(displayPath)}" title="${index === 0 ? '主目录不能移除' : '移除'}" ${index === 0 || flow.paths.length <= 1 ? 'disabled' : ''}><i data-lucide="x-circle"></i></button></div>`;
        }).join('')}
        <button class="project-target-add" type="button" data-action="add-project-target" data-project-id="${escapeHtml(flow.projectId)}" ${flow.busy ? 'disabled' : ''}><i data-lucide="plus"></i><span>添加文件夹</span></button>
      </div>
      ${flow.error ? `<p class="project-name-error" role="alert">${escapeHtml(flow.error)}</p>` : ''}
      <footer class="project-name-actions"><button class="secondary-button" type="button" data-action="cancel-project-edit">取消</button><button class="primary-action project-name-save" type="button" data-action="save-project-edit" ${flow.busy ? 'disabled' : ''}>保存</button></footer>
      ${flow.busy ? '<div class="project-picker-busy" role="status">正在选择文件夹…</div>' : ''}
    </section>
  </div>`;
};

let taskDiagnosisVisible = false;
let taskDiagnosisFilter: TaskDiagnosisFilter = 'all';
let taskDiagnosisErrorCode = '';
let taskDiagnosisQuery = '';
let taskDiagnosisSelectedThreadId = '';
let taskDiagnosisSelectedRunId = '';
let taskDiagnosisDepth: TaskDiagnosisDepth = 'standard';
let taskDiagnosisModelId = '';
let taskDiagnosisConfiguredModels: string[] = [];
let taskDiagnosisConfiguredModelsLoaded = false;
let taskDiagnosisConfiguredModelsLoading = false;
let taskDiagnosisSymptom = '';
let taskDiagnosisImages: ComposerImageAttachment[] = [];
let taskDiagnosisPreviewLoading = false;
let taskDiagnosisPreviewError = '';
let taskDiagnosisPreview: TaskDiagnosticPreview | undefined;
let taskDiagnosisNotice = '';
let taskDiagnosisPreviewSerial = 0;
let taskDiagnosisErrorMap: Record<string, ThreadDiagnosticErrorSummary> = {};
let taskDiagnosisErrorIndexLoading = false;
let taskDiagnosisErrorIndexSerial = 0;
let taskDiagnosisLaunching = false;
let taskDiagnosisRsiSummaryLoading = false;
let taskDiagnosisRsiSummaryError = '';
let taskDiagnosisRsiSummary: TaskDiagnosticRsiSummaryResponse | undefined;
let taskDiagnosisRsiSummarySerial = 0;

const filteredDiagnosisThreads = (): HarnessReadModel['threads'] => filterDiagnosableThreads(model.threads, {
  filter: taskDiagnosisFilter,
  errorCode: taskDiagnosisFilter === 'error_code' ? taskDiagnosisErrorCode : '',
  query: taskDiagnosisQuery,
  currentProjectCwd: model.workspace.rootPath,
  sameCwd: sameProjectWorkspace,
  errorSummaries: taskDiagnosisErrorMap
});

const renderTaskDiagnosisFilterTabsHtml = (): string => {
  const errorCount = model.threads.filter((thread) => hasThreadErrors(thread, taskDiagnosisErrorMap[thread.id])).length;
  const attentionCount = model.threads.filter((thread) => isAttentionThread(thread, taskDiagnosisErrorMap[thread.id])).length;
  const errorCodeCounts = summarizeDiagnosisErrorCodes(model.threads, taskDiagnosisErrorMap);
  const scanningSuffix = taskDiagnosisErrorIndexLoading ? '…' : '';
  return [
    `<button type="button" class="diagnosis-filter-tab ${taskDiagnosisFilter === 'all' ? 'active' : ''}" data-action="diagnosis-filter" data-filter="all">全部 (${model.threads.length})</button>`,
    `<button type="button" class="diagnosis-filter-tab ${taskDiagnosisFilter === 'errors' ? 'active' : ''}" data-action="diagnosis-filter" data-filter="errors" title="筛选所有失败或执行过程中出现错误（硬失败、子Agent失败、验证失败、历史失败运行等）的任务">含错误 (${errorCount}${scanningSuffix})</button>`,
    `<button type="button" class="diagnosis-filter-tab ${taskDiagnosisFilter === 'attention' ? 'active' : ''}" data-action="diagnosis-filter" data-filter="attention">失败与异常 (${attentionCount}${scanningSuffix})</button>`,
    `<button type="button" class="diagnosis-filter-tab ${taskDiagnosisFilter === 'error_code' ? 'active' : ''}" data-action="diagnosis-filter" data-filter="error_code" title="列出各错误码出现的任务数，点击错误码筛选对应任务">按错误码 (${errorCodeCounts.length}${scanningSuffix})</button>`,
    `<button type="button" class="diagnosis-filter-tab ${taskDiagnosisFilter === 'current_project' ? 'active' : ''}" data-action="diagnosis-filter" data-filter="current_project">当前项目</button>`,
    `<button type="button" class="diagnosis-filter-tab ${taskDiagnosisFilter === 'rsi_cohort' ? 'active' : ''}" data-action="diagnosis-filter" data-filter="rsi_cohort" title="跨多个本地任务聚合高频复发错误码与系统性 RSI 改进榜">RSI 聚合</button>`
  ].join('');
};

const syncTaskDiagnosisFilterTabs = (): void => {
  const host = app?.querySelector<HTMLElement>('[data-region="diagnosis-filter-tabs"]');
  if (!host) return;
  syncRegionContent(host, renderTaskDiagnosisFilterTabsHtml(), historyIcons);
};

const renderTaskDiagnosisErrorCodesHtml = (): string => {
  if (taskDiagnosisFilter !== 'error_code') return '';
  const errorCodeCounts = summarizeDiagnosisErrorCodes(model.threads, taskDiagnosisErrorMap);
  if (errorCodeCounts.length === 0) {
    if (taskDiagnosisErrorIndexLoading) {
      return '<div class="diagnosis-error-code-empty">正在扫描历史任务中的错误码…</div>';
    }
    return '<div class="diagnosis-error-code-empty">暂未检测到带错误码的历史任务。</div>';
  }
  const activeEntry = taskDiagnosisErrorCode
    ? errorCodeCounts.find((entry) => entry.code === taskDiagnosisErrorCode)
    : undefined;
  const statusText = activeEntry
    ? `已按 ${activeEntry.code} 筛选（${activeEntry.taskCount} 个任务）`
    : `点击错误码筛选任务（共 ${errorCodeCounts.length} 种）`;
  return `
    <div class="diagnosis-error-code-head">
      <span class="diagnosis-error-code-status" title="${escapeHtml(statusText)}">${escapeHtml(statusText)}</span>
      ${taskDiagnosisErrorCode ? '<button type="button" class="diagnosis-error-code-clear" data-action="diagnosis-clear-error-code">全部错误码</button>' : ''}
    </div>
    <div class="diagnosis-error-code-list" role="group" aria-label="错误码筛选列表">
      ${errorCodeCounts.map((entry) => {
        const active = entry.code === taskDiagnosisErrorCode;
        return `<button type="button" class="diagnosis-error-code-chip ${active ? 'active' : ''}" data-action="diagnosis-error-code" data-error-code="${escapeHtml(entry.code)}" aria-pressed="${active}" title="${escapeHtml(`${entry.code} · 出现在 ${entry.taskCount} 个任务中，点击筛选`)}">
          <span class="diagnosis-error-code-name">${escapeHtml(entry.code)}</span>
          <span class="diagnosis-error-code-count">${entry.taskCount}</span>
        </button>`;
      }).join('')}
    </div>`;
};

const syncTaskDiagnosisErrorCodes = (): void => {
  const host = app?.querySelector<HTMLElement>('[data-region="diagnosis-error-codes"]');
  if (!host) return;
  const visible = taskDiagnosisFilter === 'error_code';
  host.hidden = !visible;
  syncRegionContent(host, visible ? renderTaskDiagnosisErrorCodesHtml() : '', historyIcons);
};

const renderTaskDiagnosisListHtml = (): string => {
  const candidates = filteredDiagnosisThreads();
  if (candidates.length === 0) {
    if (taskDiagnosisErrorIndexLoading && (taskDiagnosisFilter === 'errors' || taskDiagnosisFilter === 'attention' || taskDiagnosisFilter === 'error_code')) {
      return '<div class="diagnosis-empty">正在扫描历史任务中的错误记录…</div>';
    }
    return '<div class="diagnosis-empty">没有匹配的历史任务。可切换筛选条件或清除搜索关键词。</div>';
  }
  return candidates.map((thread) => {
    const selected = thread.id === taskDiagnosisSelectedThreadId;
    const badge = diagnosisThreadStateBadge(thread);
    const errorBadge = diagnosisThreadErrorBadge(taskDiagnosisErrorMap[thread.id]);
    const title = formatDiagnosisTargetTitle(thread);
    const projectLabel = threadListProjectName(thread);
    return `<button class="diagnosis-task-row ${selected ? 'selected' : ''}" type="button" data-action="diagnosis-select-thread" data-thread-id="${escapeHtml(thread.id)}" aria-pressed="${selected}">
      <div class="diagnosis-task-main">
        <strong title="${escapeHtml(title)}">${escapeHtml(title)}</strong>
        <small>${escapeHtml(projectLabel)} · ${thread.turnCount} 轮 · ${escapeHtml(formatTime(thread.updatedAtMs))}</small>
      </div>
      <div class="diagnosis-task-badges">
        ${errorBadge ? `<span class="governance-state ${errorBadge.tone === 'self_healed' ? 'governance-state-proposed diagnosis-error-self-healed' : 'governance-state-failed'} diagnosis-error-count" title="${escapeHtml(errorBadge.title)}">${escapeHtml(errorBadge.label)}</span>` : ''}
        <span class="governance-state governance-state-${badge.tone === 'failed' ? 'failed' : badge.tone === 'pending' ? 'pending' : badge.tone === 'active' ? 'active' : 'muted'}">${escapeHtml(badge.label)}</span>
      </div>
    </button>`;
  }).join('');
};

const syncTaskDiagnosisList = (): void => {
  const host = app?.querySelector<HTMLElement>('[data-region="diagnosis-task-list"]');
  if (!host) return;
  syncRegionContent(host, renderTaskDiagnosisListHtml(), historyIcons);
};

const renderRsiLandingButtonsHtml = (
  _item: TaskDiagnosticRsiSuggestion | TaskDiagnosticRsiCohortItem,
  source: 'preview' | 'cohort',
  index: number
): string => {
  const canPersist = desktopBridge.isNative();
  return `<div class="diagnosis-rsi-actions" aria-label="RSI 受控落地操作">
    <button type="button" class="diagnosis-rsi-action-btn" data-action="rsi-card-start-task" data-rsi-source="${source}" data-rsi-index="${index}" title="在新建草稿中预填系统性 RSI 演进任务提示词">演进任务</button>
    <button type="button" class="diagnosis-rsi-action-btn" data-action="rsi-card-save-skill" data-rsi-source="${source}" data-rsi-index="${index}" ${canPersist ? '' : 'disabled'} title="保存为默认停用的待人工审核 Skill 草稿（不会自动启用）">待审 Skill</button>
    <button type="button" class="diagnosis-rsi-action-btn" data-action="rsi-card-propose-memory" data-rsi-source="${source}" data-rsi-index="${index}" ${canPersist ? '' : 'disabled'} title="提交 PROPOSED 待人工审核记忆提案（不会自动激活）">提议记忆</button>
    <button type="button" class="diagnosis-rsi-action-btn" data-action="rsi-card-copy-offloop" data-rsi-source="${source}" data-rsi-index="${index}" title="复制脱敏 Offloop 候选评审卡片">复制 Offloop</button>
  </div>`;
};

const renderRsiCohortPanelHtml = (): string => {
  const summary = taskDiagnosisRsiSummary;
  const backlog = summary?.rsiBacklog ?? [];
  const topCodes = summary?.topErrorCodes ?? [];
  return `
    <div class="diagnosis-preview-card diagnosis-rsi-cohort" data-region="diagnosis-rsi-cohort">
      <div class="diagnosis-preview-head">
        <div>
          <span class="eyebrow">跨任务 RSI 聚合复盘</span>
          <h3>高频复发故障与系统性改进榜</h3>
          <small>按影响任务数与收益分排序 · 严格只读 · 人工审阅闸</small>
        </div>
        ${summary?.summaryMarkdown ? '<button class="secondary-button diagnosis-copy-offline" type="button" data-action="diagnosis-copy-rsi-summary" title="复制完整脱敏跨任务 RSI 聚合报告"><i data-lucide="copy"></i><span>复制聚合报告</span></button>' : ''}
      </div>
      ${taskDiagnosisRsiSummaryLoading
        ? '<div class="diagnosis-preview-status"><i data-lucide="loader-circle" class="spin"></i><span>正在跨多个本地任务聚合错误码与 RSI 建议…</span></div>'
        : taskDiagnosisRsiSummaryError
          ? `<div class="diagnosis-preview-error" role="alert">${escapeHtml(taskDiagnosisRsiSummaryError)}</div>`
          : summary
            ? `<div class="diagnosis-preview-metrics">
                <strong>扫描 ${summary.scannedThreadCount} 任务 · 分析 ${summary.analyzedThreadCount} 任务 · 含错 ${summary.errorThreadCount} · 高轮次 ${summary.highTurnThreadCount} · 硬失败 ${summary.totalHardFailures}</strong>
                ${summary.topRsiShortNote ? `<div class="diagnosis-rsi-handtype" data-region="diagnosis-rsi-cohort-short"><strong>优先手打 RSI（≤50字）</strong><span>${escapeHtml(summary.topRsiShortNote)}</span></div>` : ''}
                ${topCodes.length > 0 ? `<div class="diagnosis-rsi-cohort-codes" aria-label="高频复发错误码">${topCodes.slice(0, 8).map((entry) => `<span class="diagnosis-rsi-cohort-code" title="${escapeHtml(`${entry.code}：影响 ${entry.threadCount} 任务，累计 ${entry.occurrenceCount} 次`)}">${escapeHtml(entry.code)} · ${entry.threadCount}任务/${entry.occurrenceCount}次</span>`).join('')}</div>` : ''}
                ${backlog.length > 0
                  ? `<ul class="diagnosis-rsi-list">${backlog.slice(0, 8).map((item, idx) => `<li>
                      <span class="diagnosis-rsi-tag diagnosis-rsi-${escapeHtml(item.priority.toLowerCase())}">${escapeHtml(item.dimensionLabel || item.dimension)}</span>
                      <div class="diagnosis-rsi-copy">
                        <strong>${escapeHtml(item.title)}</strong>
                        <div class="diagnosis-rsi-cohort-meta">
                          <span>影响 ${item.affectedThreadCount} 任务</span>
                          <span>·</span>
                          <span>收益分 ${item.impactScore}</span>
                          ${item.alreadyCoveredBySkill?.enabled ? `<span class="diagnosis-rsi-covered-badge">已覆盖：${escapeHtml(item.alreadyCoveredBySkill.name)}</span>` : ''}
                        </div>
                        <span>${escapeHtml(item.suggestion)}</span>
                        ${item.verificationProbe ? `<small>最小验证：${escapeHtml(item.verificationProbe)}</small>` : ''}
                        ${renderRsiLandingButtonsHtml(item, 'cohort', idx)}
                      </div>
                    </li>`).join('')}</ul>`
                  : '<div class="diagnosis-preview-status"><span>近期任务未见重复系统性故障或高轮次路径异常。</span></div>'}
              </div>`
            : `<div class="diagnosis-preview-status"><span>${desktopBridge.isNative() ? '点击“RSI 聚合”刷新跨任务复盘榜单' : 'Web 预览模式暂不支持跨任务扫描'}</span></div>`}
    </div>`;
};

const renderTaskDiagnosisPreviewHtml = (): string => {
  if (taskDiagnosisFilter === 'rsi_cohort') {
    return renderRsiCohortPanelHtml();
  }
  const selectedThread = model.threads.find((item) => item.id === taskDiagnosisSelectedThreadId);
  if (!selectedThread && !taskDiagnosisSelectedRunId) {
    return '<div class="diagnosis-preview-empty">请先在左侧选择要定位根因的任务。</div>';
  }
  const title = selectedThread
    ? formatDiagnosisTargetTitle(selectedThread)
    : (taskDiagnosisSelectedRunId ? `Run ${taskDiagnosisSelectedRunId}` : '未命名任务');
  const summary = summarizeDiagnosticPreview(taskDiagnosisPreview);
  const signals = (taskDiagnosisPreview?.preliminarySignals ?? []).slice(0, 4);
  const rsiItems = summary.rsiSuggestions.slice(0, 3);
  return `
    <div class="diagnosis-preview-card">
      <div class="diagnosis-preview-head">
        <div>
          <span class="eyebrow">已选目标任务</span>
          <h3 title="${escapeHtml(title)}">${escapeHtml(title)}</h3>
          <small>${escapeHtml(selectedThread ? `${threadListProjectName(selectedThread)} · ${selectedThread.id}` : taskDiagnosisSelectedRunId)}</small>
        </div>
        ${summary.hasOfflineReport ? '<button class="secondary-button diagnosis-copy-offline" type="button" data-action="diagnosis-copy-offline" title="无需调用模型，直接复制脱敏后的原始故障与 RSI 初筛摘要"><i data-lucide="copy"></i><span>复制脱敏原始摘要</span></button>' : ''}
      </div>
      ${taskDiagnosisPreviewLoading
        ? '<div class="diagnosis-preview-status"><i data-lucide="loader-circle" class="spin"></i><span>正在扫描本机脱敏轨迹与宿主日志…</span></div>'
        : taskDiagnosisPreviewError
          ? `<div class="diagnosis-preview-error" role="alert">${escapeHtml(taskDiagnosisPreviewError)}</div>`
          : taskDiagnosisPreview
            ? `<div class="diagnosis-preview-metrics">
                <strong>${escapeHtml(summary.headline)}</strong>
                <p>${escapeHtml(summary.statsLine)}</p>
                ${signals.length ? `<ul class="diagnosis-signal-list">${signals.map((sig) => `<li><span class="diagnosis-signal-tag diagnosis-signal-${escapeHtml(sig.severity.toLowerCase())}">${escapeHtml(sig.code)}</span><span>${escapeHtml(sig.summary)}</span></li>`).join('')}</ul>` : ''}
                ${rsiItems.length ? `<div class="diagnosis-rsi-box" data-region="diagnosis-rsi-suggestions">
                  <div class="diagnosis-rsi-head">
                    <span class="diagnosis-rsi-title">RSI 改进建议（初筛）</span>
                    <span class="diagnosis-rsi-meta">系统性防复发 · 仅供审阅</span>
                  </div>
                  ${summary.rsiShortNote ? `<div class="diagnosis-rsi-handtype" data-region="diagnosis-rsi-short"><strong>手打 RSI 改进（≤50字）</strong><span>${escapeHtml(summary.rsiShortNote)}</span></div>` : ''}
                  <ul class="diagnosis-rsi-list">${rsiItems.map((item, idx) => `<li>
                    <span class="diagnosis-rsi-tag diagnosis-rsi-${escapeHtml(item.priority.toLowerCase())}">${escapeHtml(item.dimensionLabel || item.dimension)}</span>
                    <div class="diagnosis-rsi-copy">
                      <strong>${escapeHtml(item.title)}</strong>
                      ${item.alreadyCoveredBySkill?.enabled ? `<div class="diagnosis-rsi-cohort-meta"><span class="diagnosis-rsi-covered-badge">已覆盖：${escapeHtml(item.alreadyCoveredBySkill.name)}</span></div>` : ''}
                      <span>${escapeHtml(item.suggestion)}</span>
                      ${item.verificationProbe ? `<small>最小验证：${escapeHtml(item.verificationProbe)}</small>` : ''}
                      ${renderRsiLandingButtonsHtml(item, 'preview', idx)}
                    </div>
                  </li>`).join('')}</ul>
                </div>` : ''}
              </div>`
            : `<div class="diagnosis-preview-status"><span>${desktopBridge.isNative() ? '点击左侧任务加载本机初筛证据' : 'Web 预览模式将使用模拟诊断流程'}</span></div>`}
    </div>`;
};

const syncTaskDiagnosisPreview = (): void => {
  const host = app?.querySelector<HTMLElement>('[data-region="diagnosis-preview"]');
  if (!host) return;
  syncRegionContent(host, renderTaskDiagnosisPreviewHtml(), historyIcons);
};

const loadTaskDiagnosisPreview = async (threadId: string, runId = ''): Promise<void> => {
  const serial = ++taskDiagnosisPreviewSerial;
  taskDiagnosisPreview = undefined;
  taskDiagnosisPreviewError = '';
  taskDiagnosisNotice = '';
  if (!desktopBridge.isNative() || (!threadId && !runId)) {
    taskDiagnosisPreviewLoading = false;
    syncTaskDiagnosisPreview();
    return;
  }
  taskDiagnosisPreviewLoading = true;
  syncTaskDiagnosisPreview();
  try {
    const result = await desktopBridge.diagnoseTaskPreview({
      ...(threadId ? { threadId } : {}),
      ...(runId ? { runId } : {})
    });
    if (serial !== taskDiagnosisPreviewSerial || !taskDiagnosisVisible) return;
    taskDiagnosisPreview = result;
    taskDiagnosisPreviewLoading = false;
    const targetTid = result?.threadId || threadId;
    if (!taskDiagnosisSelectedThreadId && result?.threadId) {
      taskDiagnosisSelectedThreadId = result.threadId;
      syncTaskDiagnosisList();
    }
    if (targetTid && result) {
      const merged = mergeDiagnosticPreviewErrorSummary(taskDiagnosisErrorMap[targetTid], result);
      if (merged) {
        taskDiagnosisErrorMap = { ...taskDiagnosisErrorMap, [targetTid]: merged };
        syncTaskDiagnosisFilterTabs();
        syncTaskDiagnosisErrorCodes();
        syncTaskDiagnosisList();
      }
    }
    syncTaskDiagnosisPreview();
  } catch (error) {
    if (serial !== taskDiagnosisPreviewSerial || !taskDiagnosisVisible) return;
    taskDiagnosisPreviewLoading = false;
    taskDiagnosisPreviewError = `本机初筛读取失败：${compactError(error)}`;
    syncTaskDiagnosisPreview();
  }
};

const loadTaskDiagnosisErrorIndex = async (): Promise<void> => {
  const serial = ++taskDiagnosisErrorIndexSerial;
  if (!desktopBridge.isNative()) {
    taskDiagnosisErrorIndexLoading = false;
    return;
  }
  taskDiagnosisErrorIndexLoading = true;
  syncTaskDiagnosisFilterTabs();
  syncTaskDiagnosisErrorCodes();
  try {
    const result = await desktopBridge.diagnoseTaskErrorIndex();
    if (serial !== taskDiagnosisErrorIndexSerial || !taskDiagnosisVisible) return;
    const scanned = result?.threads ?? {};
    const nextMap: Record<string, ThreadDiagnosticErrorSummary> = { ...scanned };
    for (const [tid, existing] of Object.entries(taskDiagnosisErrorMap)) {
      const base = nextMap[tid];
      if (!base) {
        nextMap[tid] = existing;
      } else {
        const mergedCodes = [...new Set([
          ...threadDiagnosticErrorCodes({}, base),
          ...threadDiagnosticErrorCodes({}, existing)
        ])];
        nextMap[tid] = {
          ...base,
          errorCount: Math.max(base.errorCount, existing.errorCount),
          hardFailureCount: Math.max(base.hardFailureCount, existing.hardFailureCount),
          failedRunCount: Math.max(base.failedRunCount, existing.failedRunCount),
          latestErrorCode: existing.errorCount > base.errorCount
            ? (existing.latestErrorCode || base.latestErrorCode)
            : (base.latestErrorCode || existing.latestErrorCode),
          ...(mergedCodes.length > 0 ? { errorCodes: mergedCodes } : {})
        };
      }
    }
    taskDiagnosisErrorMap = nextMap;
    taskDiagnosisErrorIndexLoading = false;
    const candidates = filteredDiagnosisThreads();
    let selectionChanged = false;
    if (candidates.length > 0 && !candidates.some((item) => item.id === taskDiagnosisSelectedThreadId)) {
      taskDiagnosisSelectedThreadId = candidates[0].id;
      taskDiagnosisSelectedRunId = '';
      selectionChanged = true;
    }
    syncTaskDiagnosisFilterTabs();
    syncTaskDiagnosisErrorCodes();
    syncTaskDiagnosisList();
    if (selectionChanged && taskDiagnosisSelectedThreadId) {
      void loadTaskDiagnosisPreview(taskDiagnosisSelectedThreadId);
      const startBtn = app?.querySelector<HTMLButtonElement>('[data-action="start-task-diagnosis"]');
      if (startBtn) startBtn.disabled = false;
    }
  } catch {
    if (serial !== taskDiagnosisErrorIndexSerial || !taskDiagnosisVisible) return;
    taskDiagnosisErrorIndexLoading = false;
    syncTaskDiagnosisFilterTabs();
    syncTaskDiagnosisErrorCodes();
    syncTaskDiagnosisList();
  }
};

const defaultDiagnosisModelId = (): string => (
  currentComposerModelId() || settingsConfig?.model || model.runtime.model?.model || ''
).trim();

const effectiveDiagnosisModelId = (): string => {
  const chosen = taskDiagnosisModelId.trim();
  if (chosen) return chosen;
  const fallback = defaultDiagnosisModelId();
  if (fallback) return fallback;
  const options = resolveDiagnosisModelOptions({
    catalogModels: catalogSession.models,
    configuredModels: taskDiagnosisConfiguredModels
  });
  return options[0]?.id ?? '';
};

const renderTaskDiagnosisModelFieldHtml = (): string => {
  const defaultId = defaultDiagnosisModelId();
  const selectedId = effectiveDiagnosisModelId();
  const options = resolveDiagnosisModelOptions({
    catalogModels: catalogSession.models,
    configuredModels: taskDiagnosisConfiguredModels,
    defaultModelId: defaultId,
    selectedModelId: selectedId
  });
  const provider = settingsConfig?.provider || model.runtime.model?.provider || '';
  const statusText = catalogLoading || taskDiagnosisConfiguredModelsLoading
    ? '正在读取模型目录…'
    : provider
      ? `当前供应商：${provider}`
      : '';
  const disabled = !desktopBridge.isNative() || options.length === 0;
  const optionHtml = options.length > 0
    ? options.map((entry) => {
        const suffix = defaultId && entry.id === defaultId ? '（当前默认）' : '';
        return `<option value="${escapeHtml(entry.id)}" ${entry.id === selectedId ? 'selected' : ''}>${escapeHtml(`${entry.label}${suffix}`)}</option>`;
      }).join('')
    : `<option value="">${catalogLoading ? '正在读取模型…' : '使用当前默认模型'}</option>`;
  return `<div class="diagnosis-model-section">
    <div class="diagnosis-model-head">
      <label class="diagnosis-depth-label" for="diagnosis-model-select">定位模型</label>
      ${statusText ? `<span class="diagnosis-model-meta">${escapeHtml(statusText)}</span>` : ''}
    </div>
    <select id="diagnosis-model-select" class="diagnosis-model-select" data-role="diagnosis-model" aria-label="定位模型" ${disabled ? 'disabled' : ''}>${optionHtml}</select>
    <small class="diagnosis-model-hint">主会话与只读定位子Agent均使用所选模型；可在「设置 → 模型与路由」获取更多可用模型。</small>
  </div>`;
};

const syncTaskDiagnosisModelField = (): void => {
  const host = app?.querySelector<HTMLElement>('[data-region="diagnosis-model"]');
  if (!host) return;
  syncRegionContent(host, renderTaskDiagnosisModelFieldHtml(), historyIcons);
};

const loadTaskDiagnosisConfiguredModels = async (): Promise<void> => {
  if (!desktopBridge.isNative() || taskDiagnosisConfiguredModelsLoading) return;
  taskDiagnosisConfiguredModelsLoading = true;
  if (taskDiagnosisVisible) syncTaskDiagnosisModelField();
  try {
    const ids = await desktopBridge.configuredModelIds();
    if (Array.isArray(ids)) {
      taskDiagnosisConfiguredModels = ids.map((id) => id.trim()).filter(Boolean);
    }
    taskDiagnosisConfiguredModelsLoaded = true;
  } catch {
    // Keep catalog/default models if configured model lookup fails.
  } finally {
    taskDiagnosisConfiguredModelsLoading = false;
    if (taskDiagnosisVisible) syncTaskDiagnosisModelField();
  }
};

const loadTaskDiagnosisRsiSummary = async (options: { force?: boolean } = {}): Promise<void> => {
  if (!desktopBridge.isNative()) {
    taskDiagnosisRsiSummaryLoading = false;
    syncTaskDiagnosisPreview();
    return;
  }
  if (taskDiagnosisRsiSummaryLoading && !options.force) return;
  const serial = ++taskDiagnosisRsiSummarySerial;
  taskDiagnosisRsiSummaryLoading = true;
  taskDiagnosisRsiSummaryError = '';
  syncTaskDiagnosisPreview();
  try {
    const result = await desktopBridge.diagnoseRsiSummary({ limit: 30 });
    if (serial !== taskDiagnosisRsiSummarySerial || !taskDiagnosisVisible) return;
    taskDiagnosisRsiSummary = result;
    taskDiagnosisRsiSummaryLoading = false;
    syncTaskDiagnosisPreview();
  } catch (error) {
    if (serial !== taskDiagnosisRsiSummarySerial || !taskDiagnosisVisible) return;
    taskDiagnosisRsiSummaryLoading = false;
    taskDiagnosisRsiSummaryError = `跨任务 RSI 聚合失败：${compactError(error)}`;
    syncTaskDiagnosisPreview();
  }
};

const openTaskDiagnosisModal = async (options: { threadId?: string; runId?: string; initialFilter?: TaskDiagnosisFilter } = {}): Promise<void> => {
  taskDiagnosisVisible = true;
  taskDiagnosisErrorCode = '';
  taskDiagnosisQuery = '';
  taskDiagnosisSymptom = '';
  taskDiagnosisImages = [];
  taskDiagnosisNotice = '';
  taskDiagnosisPreviewError = '';
  taskDiagnosisErrorMap = {};
  taskDiagnosisErrorIndexLoading = desktopBridge.isNative();
  taskDiagnosisModelId = defaultDiagnosisModelId();
  taskDiagnosisLaunching = false;
  taskDiagnosisSelectedRunId = options.runId?.trim() || '';
  const preferredThreadId = options.threadId?.trim()
    || (taskDiagnosisSelectedRunId ? runThreadIds.get(taskDiagnosisSelectedRunId) : '')
    || (taskDiagnosisSelectedRunId ? '' : (model.activeThreadId || ''));
  if (desktopBridge.isNative() && model.threads.length === 0) {
    try {
      const threads = await desktopBridge.listThreads();
      if (threads.length > 0) model = setThreads(model, threads);
    } catch {
      // Keep current thread list if refresh fails.
    }
  }
  const hasAttention = model.threads.some((thread) => isAttentionThread(thread, taskDiagnosisErrorMap[thread.id]));
  taskDiagnosisFilter = options.initialFilter
    ?? (preferredThreadId ? 'all' : (hasAttention ? 'attention' : 'all'));
  const candidates = filteredDiagnosisThreads();
  const initialThreadId = preferredThreadId && model.threads.some((item) => item.id === preferredThreadId)
    ? preferredThreadId
    : (taskDiagnosisSelectedRunId ? '' : (candidates[0]?.id ?? model.threads[0]?.id ?? ''));
  taskDiagnosisSelectedThreadId = initialThreadId;
  render();
  if (desktopBridge.isNative()) {
    void loadTaskDiagnosisErrorIndex();
    if (!catalogLoaded && !catalogLoading) void loadProviderCatalog();
    if (!taskDiagnosisConfiguredModelsLoaded && !taskDiagnosisConfiguredModelsLoading) {
      void loadTaskDiagnosisConfiguredModels();
    }
  }
  if (taskDiagnosisFilter === 'rsi_cohort') {
    void loadTaskDiagnosisRsiSummary({ force: true });
  } else if (initialThreadId || taskDiagnosisSelectedRunId) {
    void loadTaskDiagnosisPreview(initialThreadId, taskDiagnosisSelectedRunId);
  }
};

const closeTaskDiagnosisModal = (): void => {
  taskDiagnosisVisible = false;
  taskDiagnosisLaunching = false;
  taskDiagnosisPreviewLoading = false;
  taskDiagnosisErrorIndexLoading = false;
  taskDiagnosisRsiSummaryLoading = false;
  taskDiagnosisErrorIndexSerial++;
  taskDiagnosisRsiSummarySerial++;
  taskDiagnosisNotice = '';
  taskDiagnosisPreviewError = '';
  taskDiagnosisRsiSummaryError = '';
  taskDiagnosisImages = [];
  render();
};

const addDiagnosisImageFiles = async (files: readonly File[]): Promise<void> => {
  if (!files.length) return;
  const result = await appendValidatedImages(taskDiagnosisImages, files);
  taskDiagnosisImages = result.attachments;
  taskDiagnosisNotice = result.error ?? (result.added.length ? `已添加 ${result.added.length} 张报错截图` : '');
  render();
};

const copyOfflineDiagnosisSummary = async (): Promise<void> => {
  const markdown = taskDiagnosisPreview?.offlineHandoffMarkdown?.trim();
  if (!markdown) return;
  try {
    await copyTimelineText(markdown);
    taskDiagnosisNotice = '已复制脱敏原始诊断摘要，可直接发给外部开发者定位。';
  } catch (error) {
    taskDiagnosisNotice = `复制失败：${compactError(error)}`;
  }
  render();
};

const startTaskDiagnosisRun = async (): Promise<void> => {
  if (taskDiagnosisLaunching) return;
  if ((workspaceChanging && !sessionWorkspaceSyncInFlight) || taskStartLock) {
    taskDiagnosisNotice = '正在切换工作区或启动任务，请稍候再试。';
    render();
    return;
  }
  let selectedThread = model.threads.find((item) => item.id === taskDiagnosisSelectedThreadId);
  let previewThread = taskDiagnosisPreview?.thread;
  if (!selectedThread && !previewThread && taskDiagnosisSelectedRunId && desktopBridge.isNative()) {
    taskDiagnosisLaunching = true;
    render();
    try {
      const loadedPreview = await desktopBridge.diagnoseTaskPreview({ runId: taskDiagnosisSelectedRunId });
      if (loadedPreview?.thread) {
        previewThread = loadedPreview.thread;
        if (!taskDiagnosisSelectedThreadId && loadedPreview.thread.id) {
          taskDiagnosisSelectedThreadId = loadedPreview.thread.id;
          selectedThread = model.threads.find((item) => item.id === loadedPreview.thread!.id);
        }
      }
    } catch {
      // Fall back to runId-only launch if preview lookup fails.
    } finally {
      taskDiagnosisLaunching = false;
    }
    if (!taskDiagnosisVisible) return;
  }
  const matchedPreviewThread = previewThread && (!selectedThread || previewThread.id === selectedThread.id)
    ? previewThread
    : undefined;
  const resolvedThread = selectedThread ?? matchedPreviewThread;
  if (!resolvedThread && !taskDiagnosisSelectedRunId) {
    taskDiagnosisNotice = '请先选择一个要定位的任务。';
    render();
    return;
  }
  const rawTargetCwd = (selectedThread?.cwd ?? '').trim() || (matchedPreviewThread?.cwd ?? '').trim();
  const targetThread = resolvedThread
    ? { ...resolvedThread, cwd: rawTargetCwd || resolvedThread.cwd }
    : {
        id: taskDiagnosisSelectedThreadId || taskDiagnosisSelectedRunId,
        title: `Run ${taskDiagnosisSelectedRunId}`,
        state: 'FAILED' as const,
        cwd: ''
      };
  const savedProject = rawTargetCwd
    ? (catalogProjectForPath(rawTargetCwd)
      ?? (() => {
        const main = mainCheckoutForTaskWorktree(rawTargetCwd);
        return main ? catalogProjectForPath(main) : undefined;
      })())
    : undefined;
  const targetWorkspace = resolveDiagnosisTargetWorkspace({
    threadId: targetThread.id,
    cwd: rawTargetCwd,
    unboundThreadIds: projectlessThreadIds,
    savedProjectPath: savedProject?.path,
    isEphemeral: isEphemeralWorkspaceRoot,
    mainCheckout: mainCheckoutForTaskWorktree
  });
  const archivedTargetId = !targetWorkspace.unboundProject
    ? (archivedProjectIdForRoot(targetWorkspace.projectRootPath)
      || targetWorkspace.candidatePaths.map((path) => archivedProjectIdForRoot(path)).find(Boolean)
      || '')
    : '';
  if (archivedTargetId) {
    taskDiagnosisNotice = '原任务所属项目已归档，请先恢复该项目后再启动定位任务。';
    render();
    return;
  }

  const images = taskDiagnosisImages.slice();
  const depth = taskDiagnosisDepth;
  const selectedModelId = effectiveDiagnosisModelId();
  const symptom = taskDiagnosisSymptom.trim();
  const runId = taskDiagnosisSelectedRunId || undefined;
  const modelPrompt = buildTaskDiagnosisPrompt({
    thread: targetThread,
    runId,
    depth,
    modelId: selectedModelId || undefined,
    symptom,
    hasImages: images.length > 0
  });
  const displayPrompt = buildTaskDiagnosisDisplayPrompt({
    thread: targetThread,
    depth,
    modelId: selectedModelId || undefined,
    symptom
  });

  let resolvedGrant: WorkspaceGrant | undefined;
  let resolvedEntries: WorkspaceEntry[] = [];
  if (!targetWorkspace.unboundProject && targetWorkspace.candidatePaths.length > 0) {
    if (desktopBridge.isNative()) {
      const hadSessionSyncInFlight = sessionWorkspaceSyncInFlight;
      if (sessionWorkspaceSyncInFlight) {
        sessionWorkspaceSyncSeq += 1;
        sessionWorkspaceSyncInFlight = false;
      }
      const primaryCandidate = targetWorkspace.candidatePaths[0];
      const alreadyBound = !hadSessionSyncInFlight && Boolean(
        model.workspace.granted
        && !model.workspace.stale
        && model.workspace.rootPath
        && sameWorkspaceRoot(model.workspace.rootPath, primaryCandidate)
      );
      if (alreadyBound) {
        resolvedGrant = { rootLabel: model.workspace.rootLabel, rootPath: model.workspace.rootPath };
        resolvedEntries = model.workspace.entries.slice();
      } else {
        taskDiagnosisLaunching = true;
        workspaceChanging = true;
        taskDiagnosisNotice = `正在切换到原任务所属工作目录：${projectNameForPath(primaryCandidate)}…`;
        render();
        let lastError: unknown;
        try {
          await workspaceReady.catch(() => undefined);
          for (const candidate of targetWorkspace.candidatePaths) {
            try {
              resolvedGrant = await desktopBridge.setWorkspace(candidate);
              break;
            } catch (error) {
              lastError = error;
            }
          }
          if (resolvedGrant) {
            resolvedEntries = await desktopBridge.listWorkspace('').catch(() => []);
          }
        } finally {
          workspaceChanging = false;
          taskDiagnosisLaunching = false;
        }
        if (!taskDiagnosisVisible) return;
        if (!resolvedGrant) {
          taskDiagnosisNotice = `无法切换到原任务所在工作目录（${primaryCandidate}）：${compactError(lastError)}`;
          render();
          return;
        }
      }
    } else {
      const primaryCandidate = targetWorkspace.candidatePaths[0];
      resolvedGrant = {
        rootLabel: savedProject?.name || projectNameForPath(primaryCandidate),
        rootPath: primaryCandidate
      };
    }
  }

  closeTaskDiagnosisModal();
  parkForNewDraft(targetWorkspace.unboundProject
    ? { unboundProject: true }
    : {
        unboundProject: false,
        workspaceGrant: resolvedGrant,
        workspaceEntries: resolvedEntries
      });
  const boundPath = resolvedGrant?.rootPath?.trim() || targetWorkspace.candidatePaths[0] || '';
  const targetProjectId = targetWorkspace.unboundProject
    ? PROJECTLESS_ID
    : projectIdForThreadCwd(boundPath);
  if (targetProjectId) {
    expandedProjectIds.add(targetProjectId);
    collapsedProjectIds.delete(targetProjectId);
    projectsSectionCollapsed = false;
    try { localStorage.setItem('hmcodex.projectsSectionCollapsed', 'false'); } catch { /* storage may be unavailable */ }
  }
  if (selectedModelId) {
    const draftSession = sessionController.selected();
    if (draftSession) {
      draftSession.composerModelId = selectedModelId;
      syncComposerModelPicker();
    }
  }
  if (desktopBridge.isNative()) {
    await runCordisTask(modelPrompt, {}, images, displayPrompt);
  } else {
    await runMockTask(modelPrompt, images, displayPrompt);
  }
};

const renderTaskDiagnosisModal = (): string => {
  if (!taskDiagnosisVisible) return '';
  const canLaunch = Boolean(taskDiagnosisSelectedThreadId || taskDiagnosisSelectedRunId);
  return `<div class="project-picker-backdrop" role="presentation" data-diagnosis-backdrop>
    <section class="diagnosis-modal-card" role="dialog" aria-modal="true" aria-labelledby="task-diagnosis-title" data-diagnosis-dialog>
      <header class="project-picker-header">
        <div>
          <span class="eyebrow">问题定位子Agent</span>
          <h2 id="task-diagnosis-title">选择要定位错误的任务</h2>
          <p>在本机自动采集所选任务的脱敏轨迹、进程报错与宿主日志，由只读子Agent定位根因，并同步输出可转发修复报告与 RSI（递归自我改进）演进建议。</p>
        </div>
        <button class="icon-button" type="button" data-action="close-task-diagnosis" aria-label="关闭"><i data-lucide="x-circle"></i></button>
      </header>
      <div class="diagnosis-modal-body">
        <div class="diagnosis-picker-pane">
          <div class="diagnosis-search-row">
            <i data-lucide="search" aria-hidden="true"></i>
            <input type="search" data-role="diagnosis-search" placeholder="搜索任务标题、项目、错误码或 Thread ID…" value="${escapeHtml(taskDiagnosisQuery)}" autocomplete="off" />
          </div>
          <div class="diagnosis-filter-tabs" role="tablist" aria-label="任务筛选" data-region="diagnosis-filter-tabs">
            ${renderTaskDiagnosisFilterTabsHtml()}
          </div>
          <div class="diagnosis-error-code-panel" data-region="diagnosis-error-codes" ${taskDiagnosisFilter === 'error_code' ? '' : 'hidden'}>
            ${renderTaskDiagnosisErrorCodesHtml()}
          </div>
          <div class="diagnosis-task-list" data-region="diagnosis-task-list">
            ${renderTaskDiagnosisListHtml()}
          </div>
        </div>
        <div class="diagnosis-detail-pane">
          <div data-region="diagnosis-preview">${renderTaskDiagnosisPreviewHtml()}</div>
          <label class="diagnosis-field">
            <span>补充现场现象或报错描述（可选）</span>
            <textarea data-role="diagnosis-symptom" rows="3" placeholder="例如：弹窗报错内容、界面卡住的位置、或无法发出的截图里的关键提示…">${escapeHtml(taskDiagnosisSymptom)}</textarea>
          </label>
          <div class="diagnosis-attachments-box">
            <div class="diagnosis-attachments-head">
              <span>附带本机报错截图（可选，支持 Ctrl+V 粘贴）</span>
              <input type="file" data-role="diagnosis-image-input" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden />
              <button class="secondary-button" type="button" data-action="diagnosis-attach-image"><i data-lucide="image-plus"></i><span>添加截图</span></button>
            </div>
            ${taskDiagnosisImages.length > 0 ? `<div class="diagnosis-attachments-list">${taskDiagnosisImages.map((img) => `<div class="composer-attachment-chip"><img src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.name)}" /><span title="${escapeHtml(img.name)}">${escapeHtml(img.name)}</span><button class="composer-attachment-remove" type="button" data-action="diagnosis-remove-image" data-attachment-id="${escapeHtml(img.id)}" aria-label="移除截图"><i data-lucide="x-circle"></i></button></div>`).join('')}</div>` : ''}
          </div>
          <div class="diagnosis-depth-section">
            <span class="diagnosis-depth-label">定位深度</span>
            <div class="diagnosis-depth-row" role="radiogroup" aria-label="定位深度">
              <button type="button" class="diagnosis-depth-option ${taskDiagnosisDepth === 'standard' ? 'active' : ''}" data-action="diagnosis-depth" data-depth="standard">
                <strong>标准定位（推荐）</strong>
                <small>单只读子Agent，快速输出脱敏根因报告与 RSI 改进建议</small>
              </button>
              <button type="button" class="diagnosis-depth-option ${taskDiagnosisDepth === 'deep' ? 'active' : ''}" data-action="diagnosis-depth" data-depth="deep">
                <strong>深度交叉定位</strong>
                <small>2 个并行子Agent：日志取证 + 代码/替代假设与 RSI 深度核验</small>
              </button>
            </div>
          </div>
          <div data-region="diagnosis-model">${renderTaskDiagnosisModelFieldHtml()}</div>
        </div>
      </div>
      <footer class="diagnosis-modal-footer">
        <span class="diagnosis-footer-note" role="status">${escapeHtml(taskDiagnosisNotice || '定位任务会在原任务所属项目的新会话中只读运行，沿用相同工作目录，不会改动原任务记录或工作区文件。')}</span>
        <div class="diagnosis-footer-actions">
          <button class="secondary-button" type="button" data-action="close-task-diagnosis">取消</button>
          <button class="primary-action diagnosis-start-btn" type="button" data-action="start-task-diagnosis" ${canLaunch && !taskDiagnosisLaunching ? '' : 'disabled'}><i data-lucide="heart-pulse"></i><span>${taskDiagnosisLaunching ? '正在切换工作目录…' : '启动问题定位子Agent'}</span></button>
        </div>
      </footer>
    </section>
  </div>`;
};

const captureSettingsDraft = (): void => {
  const form = app?.querySelector<HTMLFormElement>('[data-form="model-settings"]');
  if (form) settingsDraft = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, String(value)]));
};

const syncSettingsView = (): void => {
  const dialog = app?.querySelector<HTMLElement>('[data-settings-dialog]');
  if (!dialog) return;
  const query = settingsSearch.trim().toLocaleLowerCase();
  const title = dialog.querySelector('#settings-title');
  const subtitle = dialog.querySelector('[data-settings-description]');
  if (title) title.textContent = query ? '搜索结果' : settingsSections[settingsSection].title;
  if (subtitle) subtitle.textContent = query ? `与“${settingsSearch.trim()}”相关的设置` : settingsSections[settingsSection].description;
  let matches = 0;
  dialog.querySelectorAll<HTMLElement>('[data-settings-panel]').forEach((panel) => {
    const section = panel.dataset.settingsPanel as SettingsSection;
    const sectionMatches = settingsSections[section].title.toLocaleLowerCase().includes(query);
    let fieldMatches = 0;
    panel.querySelectorAll<HTMLElement>('.settings-field').forEach((field) => {
      const input = field.querySelector<HTMLInputElement | HTMLTextAreaElement>('input,textarea');
      const match = !query || sectionMatches || `${field.textContent} ${input?.placeholder ?? ''}`.toLocaleLowerCase().includes(query);
      field.hidden = !match;
      if (match) fieldMatches++;
    });
    panel.querySelectorAll<HTMLElement>('.settings-grid').forEach((grid) => {
      grid.hidden = ![...grid.children].some((field) => !(field as HTMLElement).hidden);
    });
    panel.hidden = query ? fieldMatches === 0 : section !== settingsSection;
    if (section === 'model' && !panel.hidden && !catalogLoaded && !catalogLoading && !catalogAttempted) {
      void loadProviderCatalog();
    }
    if (!panel.hidden) matches++;
  });
  dialog.querySelectorAll<HTMLElement>('[data-action="settings-section"]').forEach((button) => {
    const active = !query && button.dataset.section === settingsSection;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const modelStack = dialog.querySelector<HTMLElement>('[data-settings-model-form]');
  if (modelStack) {
    // 归档与连接器是独立本机配置：模型配置读取失败或尚未配置时也必须能进入。
    const modelPanels = [...modelStack.querySelectorAll<HTMLElement>('[data-settings-panel]')];
    modelStack.hidden = query ? modelPanels.every((panel) => panel.hidden) : (settingsSection === 'archive' || settingsSection === 'connectors');
  }
  const saveArea = dialog.querySelector<HTMLElement>('.settings-save-area');
  if (saveArea) {
    const hasVisibleEditable = query
      ? [...dialog.querySelectorAll<HTMLElement>('[data-settings-panel]')].some(
          (panel) => !panel.hidden && editableSettingsSections.has(panel.dataset.settingsPanel as SettingsSection)
        )
      : editableSettingsSections.has(settingsSection);
    saveArea.hidden = !hasVisibleEditable;
  }
  const empty = dialog.querySelector<HTMLElement>('[data-settings-empty]');
  if (empty) empty.hidden = !query || matches > 0;
};


const saveDesktopCellsSettings = async (experimentalCodeCells: boolean): Promise<void> => {
  try {
    const response = await desktopBridge.saveDesktopSettings(experimentalCodeCells);
    desktopCellsSettings = { experimentalCodeCells: response.experimentalCodeCells === true };
  } catch {
    // Experimental code cells retired in Phase 6.
  } finally {
    render();
  }
};

const confirmExperimentalCells = (): void => {
  const dialog = document.createElement('dialog');
  dialog.className = 'approval-confirmation';
  dialog.setAttribute('aria-labelledby', 'cells-confirm-title');
  dialog.innerHTML = `
    <h2 id="cells-confirm-title">确认开启实验性代码 cell</h2>
    <p>${CELLS_CONFIRM_TEXT}</p>
    <p>确认只发生这一次。之后每个会话只显示常驻横幅「无 OS 沙箱」，不再弹出确认。</p>
    <div class="approval-confirmation-actions">
      <button class="secondary-button" data-cells-confirm="back" autofocus>返回</button>
      <button class="primary-action" data-cells-confirm="enable">确认开启</button>
    </div>`;
  const close = (): void => { dialog.close(); dialog.remove(); };
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  dialog.addEventListener('click', (event) => {
    const choice = (event.target as Element).closest<HTMLElement>('[data-cells-confirm]')?.dataset.cellsConfirm;
    if (!choice) return;
    close();
    if (choice === 'enable') void saveDesktopCellsSettings(true);
  });
  document.body.append(dialog);
  dialog.showModal();
};

const escapeHtml = (value: unknown): string =>
  (value == null ? '' : String(value))
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
const readOnlySettingsValue = (value: unknown, fallback = '未提供'): string => {
  const text = String(value ?? '').trim();
  return text || fallback;
};

// 归档管理从主侧栏迁入设置。它只读本机归档标记，因此不依赖模型配置
// 是否读取成功；所有按钮都是 type="button" 且位于 model-settings 表单之外，
// 点击归档操作绝不会触发模型配置保存。
function renderSettingsArchivePanel(): string {
  const archivedProjects = Object.entries(projectArchives)
    .map(([id, record]) => ({ id, name: record.name, path: record.path, archivedAtMs: record.archivedAtMs }))
    .sort((a, b) => b.archivedAtMs - a.archivedAtMs);
  const archivedThreads = model.threads.filter((thread) => isThreadArchived(thread.id))
    .slice().sort((a, b) => threadArchives[b.id] - threadArchives[a.id]);
  const archivedThreadTotal = Object.keys(threadArchives).length;
  return `<section class="settings-group" id="settings-panel-archive" data-settings-panel="archive" aria-label="${escapeHtml(settingsSections.archive.title)}">
    ${renderArchiveNotice()}
    <h3>已归档项目</h3>
    <div class="settings-card"><div class="settings-field settings-field-readonly"><span>已归档项目</span><output>${archivedProjects.length} 个项目已归档，配置与会话保留</output></div></div>
    <div class="run-history-list">${archivedProjects.map((item) => `<article class="run-history-row">
      <div class="run-history-copy"><strong>${escapeHtml(item.name || '未命名项目')}</strong><span>${escapeHtml(item.path)}</span><small>归档于 ${escapeHtml(new Date(item.archivedAtMs).toLocaleString('zh-CN'))}</small></div>
      <div class="governance-actions"><button class="governance-button governance-button-primary" type="button" data-action="restore-project" data-project-id="${escapeHtml(item.id)}">恢复项目</button></div>
    </article>`).join('') || '<div class="page-status page-status-empty"><strong>暂无已归档项目</strong><span>在项目行点击“归档”，即可收起暂时不用的项目。</span></div>'}</div>
    <h3>已归档会话</h3>
    <div class="settings-card"><div class="settings-field settings-field-readonly"><span>已归档会话</span><output>${archivedThreads.length} / ${archivedThreadTotal} 个会话已归档，历史内容保留</output></div></div>
    <div class="run-history-list">${archivedThreads.map((thread) => `<article class="run-history-row">
      <div class="run-history-copy"><strong>${escapeHtml(thread.title || '未命名会话')}</strong><span>${escapeHtml(threadListProjectName(thread))} · ${thread.turnCount} 次对话</span><small>归档于 ${escapeHtml(new Date(threadArchives[thread.id]).toLocaleString('zh-CN'))}</small></div>
      <div class="governance-actions"><button class="governance-button" type="button" data-action="select-thread" data-thread-id="${escapeHtml(thread.id)}" ${liveTaskRunning() ? 'disabled title="请等待当前任务结束后查看其他会话"' : ''}>查看会话</button><button class="governance-button governance-button-primary" type="button" data-action="restore-thread" data-thread-id="${escapeHtml(thread.id)}">恢复到列表</button></div>
    </article>`).join('') || `<div class="page-status page-status-empty"><strong>${archivedThreadTotal ? '归档会话尚未载入' : '暂无已归档会话'}</strong><span>${archivedThreadTotal ? '归档标记仍保留，等待历史会话加载。' : '点击会话旁的“归档”，即可收起暂时不用的会话。'}</span></div>`}</div>
    <p class="settings-hint">${escapeHtml(settingsSections.archive.description)} “查看会话”会关闭设置并展示历史，不会自动恢复；“恢复到列表”会把会话重新放回项目列表，恢复项目也不会恢复单独归档的会话。</p>
  </section>`;
}

function renderSettingsStoragePanel(): string {
  const levelLabel = (level?: string): string => ({
    OK: '正常', WARNING: '偏高', CRITICAL: '接近上限', HARD_LIMIT: '偏满（建议归档）'
  }[String(level ?? '').toUpperCase()] ?? '未知');
  const capacityText = storageCapacityLoading && !storageCapacityAssessment
    ? '读取中…'
    : storageCapacityAssessment && typeof storageCapacityAssessment.totalBytes === 'number' && typeof storageCapacityAssessment.maxBytes === 'number'
      ? `${formatBytes(storageCapacityAssessment.totalBytes)} / ${formatBytes(storageCapacityAssessment.maxBytes)}（${Math.round((storageCapacityAssessment.ratio ?? 0) * 100)}%）· ${levelLabel(storageCapacityAssessment.level)}`
      : '未读取';
  const rows: Array<[string, string]> = [
    ['数据库占用', capacityText],
    ['模型配置路径', readOnlySettingsValue(settingsConfigPath)],
    ['运行投影版本', `v${model.projectionVersion}`],
    ['时间线', `${model.timeline.length} 条当前窗口记录`]
  ];
  const storageFooter = `<div class="settings-actions">
        <button class="secondary-button" type="button" data-action="archive-stale-events" ${storageCompacting || running || liveTaskRunning() ? 'disabled' : ''}>${storageCompacting ? '正在归档并压缩…' : '归档旧记录并压缩'}</button>
      </div>${storageActionNotice ? `<div class="settings-message ${storageActionNotice.error ? 'settings-message-error' : ''}" role="status">${escapeHtml(storageActionNotice.text)}</div>` : ''}`;
  return `<section class="settings-group" id="settings-panel-storage" data-settings-panel="storage" aria-label="${escapeHtml(settingsSections.storage.title)}">
    <h3>${escapeHtml(settingsSections.storage.title)}</h3>
    <div class="settings-card">${rows.map(([label, value]) => `<div class="settings-field settings-field-readonly"><span>${escapeHtml(label)}</span><output>${escapeHtml(value)}</output></div>`).join('')}</div>
    ${storageFooter}
    <p class="settings-hint">${escapeHtml(settingsSections.storage.description)} 归档操作仅将较早的已完成运行迁移至归档库并回收空间，历史记录仍可正常查看。</p>
  </section>`;
}
const CONTEXT_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/;
const contextLimitHint = (modelId: string): string => {
  const source = resolveContextLimitTokens({
    modelId,
    limits: settingsConfig?.modelContextLimits
  }).source;
  if (source === 'configured') return '已保存。对话接近这个上限时会压缩较早的工具记录。';
  if (source === 'builtin') return '已按这个模型的公开上下文窗口填入。保存后固定为该模型的上限；接近上限时会压缩。';
  return `这个模型没有公开窗口，先按 ${DEFAULT_CONTEXT_LIMIT_TOKENS} token。保存后固定为该模型的上限；接近上限时会压缩。`;
};
const renderActiveContextLimitField = (modelId: string): string => {
  const tokens = resolveContextLimitTokens({
    modelId,
    limits: settingsConfig?.modelContextLimits
  }).tokens;
  return `<label class="settings-field"><span>上下文上限（token）</span><input name="contextLimitTokens" type="number" min="${MIN_CONTEXT_LIMIT_TOKENS}" max="${MAX_CONTEXT_LIMIT_TOKENS}" step="1" required value="${tokens}" data-role="context-limit-input" data-limit-model="${escapeHtml(modelId.trim())}"><small>${escapeHtml(contextLimitHint(modelId))}</small></label>`;
};
const syncActiveContextLimit = (modelId: string): void => {
  const limitInput = app?.querySelector<HTMLInputElement>('[data-role="context-limit-input"]');
  const next = modelId.trim();
  if (!limitInput || limitInput.dataset.limitModel === next) return;
  limitInput.dataset.limitModel = next;
  limitInput.value = String(resolveContextLimitTokens({
    modelId: next,
    limits: settingsConfig?.modelContextLimits
  }).tokens);
  const hint = limitInput.parentElement?.querySelector('small');
  if (hint) hint.textContent = contextLimitHint(next);
};

const reasoningEffortHint = (modelId: string): string => {
  const resolved = resolveModelReasoningEffort({
    modelId,
    efforts: settingsConfig?.modelReasoningEfforts,
    defaultEffort: settingsConfig?.reasoningEffort,
    defaultModelId: settingsConfig?.model
  });
  if (resolved.source === 'configured') return '已为该模型保存。切换到该模型时默认使用此推理强度。';
  return '尚未为该模型单独保存，当前默认自动。保存后会与该模型绑定。';
};
const renderActiveReasoningEffortField = (modelId: string): string => {
  const current = resolveModelReasoningEffort({
    modelId,
    efforts: settingsConfig?.modelReasoningEfforts,
    defaultEffort: settingsConfig?.reasoningEffort,
    defaultModelId: settingsConfig?.model
  }).effort;
  return `<label class="settings-field"><span>推理强度</span><select name="reasoningEffort" data-role="model-reasoning-effort" data-effort-model="${escapeHtml(modelId.trim())}">${REASONING_EFFORT_OPTIONS.map((opt) => `<option value="${opt.id}" ${current === opt.id ? 'selected' : ''}>${escapeHtml(`${opt.label} · ${opt.description}`)}</option>`).join('')}</select><small>${escapeHtml(reasoningEffortHint(modelId))}</small></label>`;
};
const syncActiveReasoningEffort = (modelId: string): void => {
  const select = app?.querySelector<HTMLSelectElement>('[data-role="model-reasoning-effort"]');
  const next = modelId.trim();
  if (!select || select.dataset.effortModel === next) return;
  select.dataset.effortModel = next;
  const catalogSelect = Array.from(app?.querySelectorAll<HTMLSelectElement>('[data-model-reasoning-effort]') ?? [])
    .find((item) => (item.dataset.modelId ?? '').trim() === next);
  const resolved = catalogSelect
    ? (normalizeReasoningEffort(catalogSelect.value) ?? 'auto')
    : resolveModelReasoningEffort({
        modelId: next,
        efforts: settingsConfig?.modelReasoningEfforts,
        defaultEffort: settingsConfig?.reasoningEffort,
        defaultModelId: settingsConfig?.model
      }).effort;
  select.value = resolved;
  const hint = select.parentElement?.querySelector('small');
  if (hint) hint.textContent = reasoningEffortHint(next);
};

function renderVisionModelField(config: ModelConfig): string {
  const mainModel = config.model ?? '';
  const visionValue = config.visionModel ?? '';
  const clearOption = `<li role="option"><button type="button" class="catalog-model-option" data-action="pick-vision-model" data-model-id=""><strong>无（仅使用主模型）</strong></button></li>`;
  const catalogItems = catalogSession.models.length
    ? catalogSession.models
        .map((entry) => {
          const label = catalogModelLabel(entry);
          const showId = label !== entry.id;
          const isVision = supportsVisionModelId(entry.id, config.provider, config.protocol);
          const badge = isVision ? '<span class="vision-model-badge">视觉</span>' : '';
          return `<li role="option"><button type="button" class="catalog-model-option" data-action="pick-vision-model" data-model-id="${escapeHtml(entry.id)}"><span class="catalog-model-option-head"><strong>${escapeHtml(label)}</strong>${badge}</span>${showId ? `<code>${escapeHtml(entry.id)}</code>` : ''}</button></li>`;
        })
        .join('')
    : '';
  const hint = visionModelHintText({
    mainModel,
    visionModel: visionValue,
    provider: config.provider,
    protocol: config.protocol
  });
  return `<div class="settings-field catalog-model-field"><span>默认视觉模型（可选）</span><div class="catalog-model-combobox" data-vision-model-combobox>
                <div class="catalog-model-control">
                  <input name="visionModel" value="${escapeHtml(visionValue)}" maxlength="200" placeholder="无（留空则不自动切换，例如 gpt-4o / gemini-2.5-pro / qwen2.5-vl）" autocomplete="off" data-role="vision-model-input" aria-autocomplete="list" aria-controls="provider-vision-model-options" aria-expanded="false">
                  <button type="button" class="catalog-model-toggle" data-action="toggle-vision-model-list" aria-label="打开视觉模型目录" aria-controls="provider-vision-model-options" aria-expanded="false"><i data-lucide="chevron-down"></i></button>
                </div>
                <ul id="provider-vision-model-options" class="catalog-model-list" data-vision-model-list hidden role="listbox">${clearOption}${catalogItems}</ul>
                <small data-role="vision-model-hint">${escapeHtml(hint)}</small>
              </div></div>`;
}

function renderRolesModelField(config: ModelConfig): string {
  const modelValue = config.model ?? '';
  const missing = modelMissingFromCatalog(modelValue, catalogSession.models, catalogLoaded);
  const listItems = catalogSession.models.length
    ? catalogSession.models
        .map((entry) => {
          const label = catalogModelLabel(entry);
          const showId = label !== entry.id;
          return `<li role="option"><button type="button" class="catalog-model-option" data-action="pick-catalog-model" data-model-id="${escapeHtml(entry.id)}"><strong>${escapeHtml(label)}</strong>${showId ? `<code>${escapeHtml(entry.id)}</code>` : ''}</button></li>`;
        })
        .join('')
    : '<li class="catalog-model-empty" role="presentation"><span>这一家还没有模型目录。</span></li>';
  const fetchDisabled =
    catalogSession.fetching ||
    catalogSaving ||
    settingsSaving ||
    Boolean(catalogSession.picker) ||
    !desktopBridge.isNative();
  return `<div class="settings-field catalog-model-field"><span>模型</span><div class="catalog-model-combobox" data-catalog-model-combobox>
                <div class="catalog-model-control">
                  <input name="model" value="${escapeHtml(modelValue)}" required maxlength="200" placeholder="例如 gpt-5.2-codex" autocomplete="off" data-role="catalog-model-input" aria-autocomplete="list" aria-controls="provider-catalog-model-options" aria-expanded="false">
                  <button type="button" class="catalog-model-toggle" data-action="toggle-catalog-model-list" aria-label="打开模型目录" aria-controls="provider-catalog-model-options" aria-expanded="false"><i data-lucide="chevron-down"></i></button>
                </div>
                <ul id="provider-catalog-model-options" class="catalog-model-list" data-catalog-model-list hidden role="listbox">${listItems}</ul>
                <small class="catalog-model-missing"${missing ? '' : ' hidden'}>不在目录</small>
              </div></div>
              ${renderVisionModelField(config)}
              ${renderActiveContextLimitField(modelValue)}
              ${renderActiveReasoningEffortField(modelValue)}
              <div class="settings-field catalog-fetch-field"><span>获取可用模型</span><button class="secondary-button" type="button" data-action="fetch-provider-models" ${fetchDisabled ? 'disabled' : ''}>${catalogSession.fetching ? '正在获取…' : '获取可用模型'}</button></div>
              <p class="settings-hint">目录来自已保存的模型连接；改 Provider / URL 后先保存，选项才会换一家。获取可用模型只更新目录，不会改上方模型值。点开箭头始终列出完整目录；也可手输。</p>`;
}

function catalogModelComboboxRoot(): HTMLElement | null {
  return app?.querySelector<HTMLElement>('[data-catalog-model-combobox]') ?? null;
}

function visionModelComboboxRoot(): HTMLElement | null {
  return app?.querySelector<HTMLElement>('[data-vision-model-combobox]') ?? null;
}

function setVisionModelListOpen(open: boolean): void {
  const root = visionModelComboboxRoot();
  if (!root) return;
  const list = root.querySelector<HTMLElement>('[data-vision-model-list]');
  const input = root.querySelector<HTMLInputElement>('[data-role="vision-model-input"]');
  const toggle = root.querySelector<HTMLButtonElement>('[data-action="toggle-vision-model-list"]');
  if (!list) return;
  list.hidden = !open;
  const expanded = open ? 'true' : 'false';
  input?.setAttribute('aria-expanded', expanded);
  toggle?.setAttribute('aria-expanded', expanded);
}

function syncVisionModelHint(): void {
  const form = app?.querySelector<HTMLFormElement>('[data-form="model-settings"]');
  if (!form) return;
  const hint = form.querySelector<HTMLElement>('[data-role="vision-model-hint"]');
  if (!hint) return;
  const mainModel = form.querySelector<HTMLInputElement>('[data-role="catalog-model-input"]')?.value ?? '';
  const visionModel = form.querySelector<HTMLInputElement>('[data-role="vision-model-input"]')?.value ?? '';
  const provider = form.querySelector<HTMLSelectElement>('[data-role="model-provider"]')?.value ?? settingsConfig?.provider;
  const protocol = form.querySelector<HTMLSelectElement>('[data-role="model-protocol"]')?.value ?? settingsConfig?.protocol;
  hint.textContent = visionModelHintText({ mainModel, visionModel, provider, protocol });
}

function pickVisionModel(modelId: string): void {
  const root = visionModelComboboxRoot();
  const input = root?.querySelector<HTMLInputElement>('[data-role="vision-model-input"]');
  if (!input) return;
  input.value = modelId;
  syncVisionModelHint();
  setVisionModelListOpen(false);
  captureSettingsDraft();
  settingsSaved = false;
  app?.querySelector('.settings-message-success')?.remove();
  input.focus({ preventScroll: true });
}

function setCatalogModelListOpen(open: boolean): void {
  const root = catalogModelComboboxRoot();
  if (!root) return;
  const list = root.querySelector<HTMLElement>('[data-catalog-model-list]');
  const input = root.querySelector<HTMLInputElement>('[data-role="catalog-model-input"]');
  const toggle = root.querySelector<HTMLButtonElement>('[data-action="toggle-catalog-model-list"]');
  if (!list) return;
  list.hidden = !open;
  const expanded = open ? 'true' : 'false';
  input?.setAttribute('aria-expanded', expanded);
  toggle?.setAttribute('aria-expanded', expanded);
}

function syncCatalogModelMissingHint(input?: HTMLInputElement | null): void {
  const root = catalogModelComboboxRoot();
  if (!root) return;
  const field = input ?? root.querySelector<HTMLInputElement>('[data-role="catalog-model-input"]');
  const hint = root.querySelector<HTMLElement>('.catalog-model-missing');
  if (!field || !hint) return;
  hint.hidden = !modelMissingFromCatalog(field.value, catalogSession.models, catalogLoaded);
}

function pickCatalogModel(modelId: string): void {
  const root = catalogModelComboboxRoot();
  const input = root?.querySelector<HTMLInputElement>('[data-role="catalog-model-input"]');
  if (!input) return;
  input.value = modelId;
  syncActiveContextLimit(modelId);
  syncActiveReasoningEffort(modelId);
  syncVisionModelHint();
  syncCatalogModelMissingHint(input);
  setCatalogModelListOpen(false);
  captureSettingsDraft();
  settingsSaved = false;
  app?.querySelector('.settings-message-success')?.remove();
  input.focus({ preventScroll: true });
}

const IMAGE_GENERATION_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  baseURL: string;
  model: string;
  apiKeyEnv: string;
  refMode: 'auto' | 'reference-body' | 'openai-edits' | 'prompt-only';
}> = [
  { id: 'siliconflow-qwen', label: '硅基流动 (Qwen-Image 高颜值)', baseURL: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen-Image', apiKeyEnv: 'SILICONFLOW_API_KEY', refMode: 'auto' },
  { id: 'siliconflow-flux', label: '硅基流动 (FLUX.1)', baseURL: 'https://api.siliconflow.cn/v1', model: 'black-forest-labs/FLUX.1-schnell', apiKeyEnv: 'SILICONFLOW_API_KEY', refMode: 'auto' },
  { id: 'siliconflow', label: '硅基流动 (Kolors)', baseURL: 'https://api.siliconflow.cn/v1', model: 'Kwai-Kolors/Kolors', apiKeyEnv: 'SILICONFLOW_API_KEY', refMode: 'auto' },
  { id: 'seedream', label: '豆包 Seedream (火山方舟)', baseURL: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedream-3-0-t2i-250415', apiKeyEnv: 'ARK_API_KEY', refMode: 'reference-body' },
  { id: 'bailian', label: '阿里百炼 (通义万相 2.1 Plus)', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'wanx2.1-t2i-plus', apiKeyEnv: 'DASHSCOPE_API_KEY', refMode: 'auto' },
  { id: 'openai', label: 'OpenAI (gpt-image-1)', baseURL: 'https://api.openai.com/v1', model: 'gpt-image-1', apiKeyEnv: 'OPENAI_API_KEY', refMode: 'openai-edits' }
];

async function refreshImageSecretStatus(envName: string): Promise<void> {
  const clean = envName.trim();
  if (!clean || !/^[A-Za-z_][A-Za-z0-9_]{0,119}$/u.test(clean) || !desktopBridge.isNative()) return;
  try {
    const saved = await desktopBridge.providerSecretStatus(clean);
    imageSecretSavedByEnv = { ...imageSecretSavedByEnv, [clean]: saved };
    if (settingsVisible) render();
  } catch {
    /* non-fatal */
  }
}

function renderImageGenerationSettingsPanel(config: ModelConfig): string {
  const img = config.imageGeneration ?? {};
  const enabledStr = settingsDraft?.imageGenEnabled ?? (img.enabled === true ? 'true' : 'false');
  const baseURL = settingsDraft?.imageGenBaseURL ?? img.baseURL ?? '';
  const modelId = settingsDraft?.imageGenModel ?? img.model ?? '';
  const apiKeyEnv = settingsDraft?.imageGenApiKeyEnv ?? img.apiKeyEnv ?? 'DDA_IMAGE_API_KEY';
  const refMode = settingsDraft?.imageGenRefMode ?? img.refMode ?? 'auto';
  const hasSavedSecret = !imageSecretClearRequested && Boolean(imageSecretSavedByEnv[apiKeyEnv.trim()]);
  const presetButtons = IMAGE_GENERATION_PRESETS.map((preset) =>
    `<button class="secondary-button" type="button" data-action="apply-image-preset" data-preset-id="${escapeHtml(preset.id)}">${escapeHtml(preset.label)}</button>`
  ).join('');
  return `<section class="settings-group" id="settings-panel-image-gen" data-settings-panel="model" aria-label="短剧与视觉生图模型">
    <h3>短剧与视觉生图模型（真人实拍画面）</h3>
    <div class="settings-card">
      <div class="settings-field">
        <span>一键填入常用生图厂商</span>
        <div class="governance-actions" style="flex-wrap:wrap;gap:6px;">${presetButtons}</div>
        <small>配置后，做短剧会自动调用生图模型生成 35mm 真人实拍级多机位分镜，彻底替代 2D 矢量人像。</small>
      </div>
      <div class="settings-grid">
        <label class="settings-field"><span>启用生图模型</span><select name="imageGenEnabled" data-role="image-gen-enabled"><option value="true" ${enabledStr === 'true' ? 'selected' : ''}>启用（推荐）</option><option value="false" ${enabledStr !== 'true' ? 'selected' : ''}>停用（使用本地兜底）</option></select></label>
        <label class="settings-field"><span>参考图锁脸模式</span><select name="imageGenRefMode" data-role="image-gen-ref-mode">
          <option value="auto" ${refMode === 'auto' ? 'selected' : ''}>自动选择（推荐）</option>
          <option value="reference-body" ${refMode === 'reference-body' ? 'selected' : ''}>JSON 参考图（Seedream / 硅基流动）</option>
          <option value="openai-edits" ${refMode === 'openai-edits' ? 'selected' : ''}>图像编辑锁脸（OpenAI）</option>
          <option value="prompt-only" ${refMode === 'prompt-only' ? 'selected' : ''}>仅角色特征描述 + 种子锁</option>
        </select></label>
      </div>
      <label class="settings-field"><span>生图 Base URL</span><input name="imageGenBaseURL" data-role="image-gen-base-url" value="${escapeHtml(baseURL)}" maxlength="2000" spellcheck="false" placeholder="例如 https://api.siliconflow.cn/v1 或 https://ark.cn-beijing.volces.com/api/v3"></label>
      <div class="settings-grid">
        <label class="settings-field"><span>生图模型 ID</span><input name="imageGenModel" data-role="image-gen-model" value="${escapeHtml(modelId)}" maxlength="200" spellcheck="false" placeholder="例如 Kwai-Kolors/Kolors / doubao-seedream-3-0-t2i-250415"></label>
        <label class="settings-field"><span>API Key 环境变量名</span><input name="imageGenApiKeyEnv" data-role="image-gen-api-key-env" value="${escapeHtml(apiKeyEnv)}" maxlength="120" spellcheck="false" placeholder="DDA_IMAGE_API_KEY"></label>
      </div>
      <label class="settings-field">
        <span>生图 API Key（直接填入，独立安全保存）</span>
        <input name="imageGenApiKey" data-role="image-gen-api-key" type="password" autocomplete="new-password" value="" maxlength="4096" spellcheck="false" placeholder="${hasSavedSecret ? '已在本机安全凭据库保存（留空保持不变）' : '可直接粘贴 API Key，或通过上方环境变量提供'}">
        <small>${hasSavedSecret
          ? '本机安全凭据库已保存该环境变量密钥，保存配置时留空会继续沿用。<button class="secondary-button" type="button" data-action="clear-image-secret" style="margin-left:8px;padding:2px 8px;font-size:12px;">清除已存密钥</button>'
          : imageSecretClearRequested
            ? '保存配置后将清除本机已保存的该生图密钥。'
            : '密钥写入受保护的 provider-secrets.json，绝不会写入 model-config.json，也不可被对话工具读取。'}</small>
      </label>
    </div>
    <p class="settings-hint">支持硅基流动（Kolors / Qwen-Image / FLUX）、火山方舟豆包 Seedream、阿里百炼通义万相、OpenAI gpt-image-1 及任意 OpenAI 兼容 /images/generations 接口。</p>
  </section>`;
}

function renderProviderCatalogPanel(): string {
  const rows = catalogSession.models;
  const activeModel = settingsConfig?.model?.trim() ?? '';
  const providerLabel = catalogSession.providerKey || '未能识别';
  const fetchDisabled = catalogSession.fetching || catalogSaving || settingsSaving || Boolean(catalogSession.picker) || !desktopBridge.isNative();
  const rowHtml = rows.length
    ? rows.map((model) => {
        if (model.id === activeModel) {
          return `<div class="catalog-list-row catalog-list-row-limit"><strong>${escapeHtml(model.displayName || model.id)}</strong><code>${escapeHtml(model.id)}</code><span class="catalog-limit-note catalog-limit-note-span">与上方当前模型相同</span></div>`;
        }
        const limitCell = `<label class="catalog-limit"><span>上下文上限</span><input name="contextLimit:${escapeHtml(model.id)}" data-context-limit data-model-id="${escapeHtml(model.id)}" type="number" min="${MIN_CONTEXT_LIMIT_TOKENS}" max="${MAX_CONTEXT_LIMIT_TOKENS}" step="1" required value="${resolveContextLimitTokens({ modelId: model.id, limits: settingsConfig?.modelContextLimits }).tokens}"></label>`;
        const savedEffort = resolveModelReasoningEffort({
          modelId: model.id,
          efforts: settingsConfig?.modelReasoningEfforts,
          defaultEffort: settingsConfig?.reasoningEffort,
          defaultModelId: settingsConfig?.model
        }).effort;
        const effortCell = `<label class="catalog-limit catalog-effort"><span>推理强度</span><select name="reasoningEffort:${escapeHtml(model.id)}" data-model-reasoning-effort data-model-id="${escapeHtml(model.id)}">${REASONING_EFFORT_OPTIONS.map((opt) => `<option value="${opt.id}" ${savedEffort === opt.id ? 'selected' : ''}>${escapeHtml(opt.shortLabel)}</option>`).join('')}</select></label>`;
        return `<div class="catalog-list-row catalog-list-row-limit"><strong>${escapeHtml(model.displayName || model.id)}</strong><code>${escapeHtml(model.id)}</code>${limitCell}${effortCell}</div>`;
      }).join('')
    : '<div class="catalog-list-row catalog-list-empty"><span>这一家还没有模型目录。</span></div>';
  const notice = catalogSession.notice
    ? `<div class="settings-message ${catalogSession.noticeTone === 'success' ? 'settings-message-success' : 'settings-message-error'}" role="status">${escapeHtml(catalogSession.notice)}</div>`
    : '';
  return `<section class="settings-group" id="settings-panel-catalog" data-settings-panel="model" aria-label="模型目录">
    <h3>模型目录</h3>
    <div class="settings-card">
      <div class="settings-field settings-field-readonly"><span>当前提供方</span><output>${catalogLoading ? '正在读取…' : escapeHtml(providerLabel)}</output></div>
      ${rowHtml}
      <div class="settings-field catalog-fetch-field"><span>获取可用模型</span><button class="secondary-button" type="button" data-action="fetch-provider-models" ${fetchDisabled ? 'disabled' : ''}>${catalogSession.fetching ? '正在获取…' : '获取可用模型'}</button></div>
    </div>
    ${notice}
    <p class="settings-hint">只拉取当前模型连接这一家。勾选确认后写入这一家的模型目录；取消或关闭不写入。已有显示名会保留。每个模型单独有上下文上限，接近上限时会压缩较早的工具记录。这里不会提交「模型连接」。</p>
  </section>`;
}

function removeCatalogPickerDialog(): void {
  catalogPickerDialog?.close();
  catalogPickerDialog?.remove();
  catalogPickerDialog = undefined;
}

function cancelCatalogPicker(): void {
  if (catalogSaving) return;
  catalogSession = dismissCatalogPicker(catalogSession);
  removeCatalogPickerDialog();
  render();
}

function openCatalogPickerDialog(): void {
  if (catalogPickerDialog?.open || !catalogSession.picker) return;
  const picker = catalogSession.picker;
  const dialog = document.createElement('dialog');
  dialog.className = 'approval-confirmation catalog-picker';
  dialog.setAttribute('aria-labelledby', 'catalog-picker-title');
  const rows = picker.rows.map((row) => `<label class="catalog-picker-row"><input type="checkbox" value="${escapeHtml(row.id)}" ${row.checked ? 'checked' : ''}><span><strong>${escapeHtml(row.displayName)}</strong><code>${escapeHtml(row.id)}</code>${row.localOnly ? '<small>仅在本地目录</small>' : ''}</span></label>`).join('');
  dialog.innerHTML = `
    <h2 id="catalog-picker-title">获取可用模型</h2>
    <p>勾选要写入「${escapeHtml(picker.providerKey)}」目录的模型。取消勾选并确认才会从目录移除该项。</p>
    <div class="catalog-picker-list">${rows || '<p>这一家没有返回模型。</p>'}</div>
    <p class="catalog-picker-error" role="alert" hidden></p>
    <div class="approval-confirmation-actions">
      <button class="secondary-button" type="button" data-catalog-picker="cancel" autofocus>取消</button>
      <button class="primary-action" type="button" data-catalog-picker="confirm">确认</button>
    </div>`;
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    cancelCatalogPicker();
  });
  dialog.addEventListener('click', (event) => {
    const choice = (event.target as Element).closest<HTMLElement>('[data-catalog-picker]')?.dataset.catalogPicker;
    if (choice === 'cancel') cancelCatalogPicker();
    if (choice === 'confirm') void commitCatalogPicker(dialog);
  });
  catalogPickerDialog = dialog;
  document.body.append(dialog);
  dialog.showModal();
}

async function commitCatalogPicker(dialog: HTMLDialogElement): Promise<void> {
  if (catalogSaving || settingsSaving) return;
  
  const decision = catalogConfirmWrite(catalogSession, [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')].map((input) => input.value));
  if (decision.kind !== 'write') {
    cancelCatalogPicker();
    return;
  }
  catalogSaving = true;
  dialog.querySelectorAll('button').forEach((button) => { button.disabled = true; });
  const errorNode = dialog.querySelector<HTMLElement>('.catalog-picker-error');
  try {
    const saved = await desktopBridge.saveProviderModelCatalog(decision.payload);
    catalogSession = applySavedCatalog(catalogSession, saved.models);
    catalogLoaded = true;
    removeCatalogPickerDialog();
  } catch (error) {
    catalogSaving = false;
    dialog.querySelectorAll('button').forEach((button) => { button.disabled = false; });
    if (errorNode) {
      errorNode.hidden = false;
      errorNode.textContent = compactError(error);
    }
    return;
  }
  catalogSaving = false;
  render();
}

async function loadProviderCatalog(): Promise<void> {
  if (catalogLoading) return;
  catalogLoading = true;
  if (taskDiagnosisVisible && !settingsVisible) syncTaskDiagnosisModelField();
  else render();
  syncComposerModelPicker();
  try {
    const snapshot = await desktopBridge.providerModelCatalog();
    if (!snapshot) {
      catalogSession = applyCatalogSnapshot(catalogSession, { ok: true, providerKey: '', models: [], warning: 'Web 预览不支持获取可用模型。' });
    } else {
      catalogSession = applyCatalogSnapshot(catalogSession, snapshot);
    }
    catalogLoaded = true;
  } catch (error) {
    catalogSession = { ...catalogSession, notice: compactError(error), noticeTone: 'error' };
  } finally {
    catalogAttempted = true;
    catalogLoading = false;
    if (taskDiagnosisVisible && !settingsVisible) syncTaskDiagnosisModelField();
    else render();
    syncComposerModelPicker();
  }
}

async function fetchProviderCatalog(): Promise<void> {
  if (settingsSaving || catalogSaving) return;
  const decision = beginCatalogFetch(catalogSession);
  if (decision.kind === 'blocked') return;
  catalogSession = decision.session;
  render();
  try {
    const result = await desktopBridge.fetchProviderModels();
    catalogSession = succeedCatalogFetch(catalogSession, result);
    render();
    openCatalogPickerDialog();
  } catch (error) {
    catalogSession = failCatalogFetch(catalogSession, compactError(error));
    render();
  }
}

const workspaceDisplayPath = (rootPath: string | undefined, rootLabel: string, currentPath: string): string => {
  const root = rootPath?.trim() || rootLabel;
  if (!currentPath) return root;
  const separator = root.includes('\\') ? '\\' : '/';
  const cleanRoot = root.replace(/[\\/]+$/u, '');
  const cleanCurrent = currentPath.replace(/[\\/]+/gu, separator).replace(/^[\\/]+/u, '');
  return `${cleanRoot}${separator}${cleanCurrent}`;
};

const renderSettingsModal = (): string => {
  if (!settingsVisible) return '';
  const config = settingsConfig;
  const customInstructions = config?.customInstructions ?? '';
  const decision = config?.decision ?? {};
  const providerOptions: Array<[ModelConfig['provider'], string]> = [
    ['openai', 'OpenAI Responses'],
    ['openai-responses', 'OpenAI Responses（显式）'],
    ['openai-chat', 'OpenAI Chat Completions'],
    ['compatible', 'OpenAI 兼容接口'],
    ['deepseek', 'DeepSeek Harness']
  ];
  const protocolOptions: Array<[ModelConfig['protocol'], string]> = [
    ['responses', 'Responses API'],
    ['chat-completions', 'Chat Completions'],
    ['deepseek-harness', 'DeepSeek Harness']
  ];
  return `
    <div class="settings-backdrop">
      <section class="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title" data-settings-dialog>
        <nav class="settings-sidebar" aria-label="设置分类">
          <button type="button" class="settings-back" data-action="close-settings"><i data-lucide="arrow-left"></i><span>返回应用</span></button>
          <label class="settings-search-wrap"><i data-lucide="search"></i><input name="settingsSearch" class="settings-search" type="search" value="${escapeHtml(settingsSearch)}" placeholder="搜索设置…" aria-label="搜索设置"></label>
          <span class="settings-sidebar-heading">个人</span>
          <div class="settings-nav-list">${(Object.entries(settingsSections) as [SettingsSection, typeof settingsSections[SettingsSection]][]).map(([key, section]) => `<button type="button" class="settings-nav ${settingsSection === key ? 'active' : ''}" data-action="settings-section" data-section="${key}" aria-controls="settings-panel-${key}"><i data-lucide="${section.icon}"></i><span>${section.title}</span></button>`).join('')}</div>
          <p class="settings-sidebar-note">dda · 设置</p>
        </nav>
        <div class="settings-main"><header class="settings-header">
          <div><h2 id="settings-title">${settingsSections[settingsSection].title}</h2><p data-settings-description>${settingsSections[settingsSection].description}</p></div>
          <button class="icon-button" type="button" data-action="close-settings" title="关闭" aria-label="关闭设置"><i data-lucide="x-circle"></i></button>
        </header>
        <div data-settings-model-form>
        ${settingsLoading || !config
          ? settingsError
            ? `<div class="settings-message settings-message-error" role="alert">${escapeHtml(settingsError)}</div><button class="secondary-button" data-action="open-settings">重试读取</button>`
            : '<div class="settings-loading"><i data-lucide="loader-circle" class="spin"></i><span>正在读取模型配置…</span></div>'
          : `<form class="settings-form" data-form="model-settings" novalidate>
              <div class="settings-panels">
              ${renderSettingsStoragePanel()}
              ${renderRoutingSettingsPanel()}
              <section class="settings-group" id="settings-panel-model" data-settings-panel="model" aria-label="模型配置">
              <h3>模型连接</h3><div class="settings-card">
              <div class="settings-grid">
                <label class="settings-field"><span>Provider</span><select name="provider" data-role="model-provider">${providerOptions.map(([value, label]) => `<option value="${value}" ${config.provider === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
                <label class="settings-field"><span>协议</span><select name="protocol" data-role="model-protocol">${protocolOptions.map(([value, label]) => `<option value="${value}" ${config.protocol === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
              </div>
              ${renderRolesModelField(config)}
              <label class="settings-field"><span>Base URL</span><input name="baseURL" value="${escapeHtml(config.baseURL ?? '')}" maxlength="2000" placeholder="例如 https://api.openai.com/v1"></label>
              <label class="settings-field"><span>完整 Endpoint（可选）</span><input name="endpoint" value="${escapeHtml(config.endpoint ?? '')}" maxlength="2000" placeholder="留空时由 Base URL 和协议生成"></label>
              <div class="settings-grid">
                <label class="settings-field"><span>API Key 环境变量</span><input name="apiKeyEnv" value="${escapeHtml(config.apiKeyEnv)}" required maxlength="120" spellcheck="false"></label>
                <label class="settings-field"><span>会话 Header（可选）</span><input name="sessionHeader" value="${escapeHtml(config.sessionHeader ?? '')}" maxlength="120" spellcheck="false"></label>
              </div>
              </div><p class="settings-hint">API Key 从环境变量读取。已有的高级模型列表和角色绑定保持不变。</p></section>
              ${renderProviderCatalogPanel()}
              ${renderImageGenerationSettingsPanel(config)}
              <section class="settings-group" id="settings-panel-jev" data-settings-panel="jev" aria-label="Jev 决策平面">
                <h3>Jev 决策平面</h3><div class="settings-card">
                <div class="settings-grid">
                  <label class="settings-field"><span>启用 Jev</span><select name="decisionEnabled"><option value="true" ${decision.enabled === true ? 'selected' : ''}>启用</option><option value="false" ${decision.enabled !== true ? 'selected' : ''}>停用</option></select></label>
                  <label class="settings-field"><span>Jev 模型</span><input name="decisionModel" value="${escapeHtml(decision.model ?? 'jev-latest')}" required maxlength="200" spellcheck="false"></label>
                </div>
                <label class="settings-field"><span>Jev Endpoint（含端口）</span><input name="decisionEndpoint" value="${escapeHtml(decision.endpoint ?? 'https://api.typesafe.ai/v1/systemone')}" required maxlength="2000" placeholder="例如 http://127.0.0.1:8787/decide"></label>
                <div class="settings-grid">
                  <label class="settings-field"><span>Jev API Key 环境变量</span><input name="decisionApiKeyEnv" value="${escapeHtml(decision.apiKeyEnv ?? 'JEV_API_KEY')}" required maxlength="120" spellcheck="false"></label>
                  <label class="settings-field"><span>请求超时（毫秒）</span><input name="decisionTimeoutMs" type="number" min="100" max="10000" step="100" value="${escapeHtml(String(decision.timeoutMs ?? 1200))}"></label>
                </div>
                <div class="settings-divider"></div>
                <div class="settings-field-heading"><strong>主模型不可用时降级到 Google（OpenCode Go）</strong><small>主决策模型超时、网络不可用、返回错误或响应不可用时使用，不会重放工具动作。</small></div>
                <div class="settings-grid">
                  <label class="settings-field"><span>启用不可用降级</span><select name="decisionFallbackEnabled"><option value="true" ${decision.fallback?.enabled !== false ? 'selected' : ''}>启用</option><option value="false" ${decision.fallback?.enabled === false ? 'selected' : ''}>停用</option></select></label>
                  <label class="settings-field"><span>降级模型</span><input name="decisionFallbackModel" value="${escapeHtml(decision.fallback?.model ?? 'gemini-decision-1')}" required maxlength="200" spellcheck="false"></label>
                </div>
                <label class="settings-field"><span>降级 Endpoint（含端口）</span><input name="decisionFallbackEndpoint" value="${escapeHtml(decision.fallback?.endpoint ?? 'https://opencode.ai/zen/go/v1/systemone')}" required maxlength="2000" spellcheck="false"></label>
                <label class="settings-field"><span>降级 API Key 环境变量</span><input name="decisionFallbackApiKeyEnv" value="${escapeHtml(decision.fallback?.apiKeyEnv ?? 'OPENCODE_GO_API_KEY')}" required maxlength="120" spellcheck="false"></label>
                </div><p class="settings-hint">Endpoint 支持域名、IP 和自定义端口。API Key 只从环境变量读取，不会写入配置文件。</p></section>
              <section class="settings-group" id="settings-panel-personalization" data-settings-panel="personalization" data-role="custom-instructions" aria-label="个性化">
                <h3>自定义指令</h3>
                <div class="settings-card"><label class="settings-field settings-field-multiline"><span>希望助手如何回复？<small>例如：每次回复都使用中文；先给结论，再解释原因。</small></span><textarea name="customInstructions" rows="8" maxlength="8000" aria-describedby="custom-instructions-hint" placeholder="每次回复都使用中文，保持简洁。">${escapeHtml(customInstructions)}</textarea></label></div>
                <p class="settings-hint" id="custom-instructions-hint">适用于所有任务，作为系统级提示随模型请求发送。最多 8000 字符，可分多行。保存后从下一次任务开始生效；清空并保存即可停用。</p>
              </section>
              </div>
              <div class="settings-save-area" aria-live="polite">
              ${settingsConfigPath ? `<p class="settings-path" title="${escapeHtml(settingsConfigPath)}">${escapeHtml(settingsConfigPath)}</p>` : ''}
              ${settingsError ? `<div class="settings-message settings-message-error" role="alert">${escapeHtml(settingsError)}</div>` : ''}
              ${settingsSaved ? '<div class="settings-message settings-message-success">配置已保存，下一次任务会使用新配置。</div>' : ''}
              <footer class="settings-actions">
                <button class="secondary-button" type="button" data-action="close-settings">取消</button>
                <button class="send-button" type="submit" ${settingsSaving || catalogSaving || catalogSession.fetching || Boolean(catalogSession.picker) || !desktopBridge.isNative() ? 'disabled' : ''}>${settingsSaving ? '保存中…' : '保存配置'}</button>
              </footer></div>
            </form>`}
        </div>
        <div class="settings-form settings-connectors">${renderConnectorsSettingsSection()}</div>
        <div class="settings-form settings-archive">${renderSettingsArchivePanel()}</div>
        <p class="settings-empty" data-settings-empty hidden>没有找到匹配的设置，请尝试“模型”“连接器”“Jev”“个性化”或“已归档”。</p>
      </div></section>
    </div>`;
};

const renderConnectorsSettingsSection = (): string => renderSettingsConnectorsPanel({
  native: desktopBridge.isNative(),
  loading: connectorsLoading,
  saving: connectorsSaving,
  testingId: connectorsTestingId,
  configPath: connectorsConfigPath || undefined,
  error: connectorsError || undefined,
  notice: connectorsNotice || undefined,
  connectors: connectorsList,
  templates: connectorTemplates,
  testResults: connectorTestResults,
  editor: connectorEditor
});

const patchConnectorsSettingsPanel = (): void => {
  const panel = app?.querySelector<HTMLElement>('#settings-panel-connectors');
  if (!panel) return;
  panel.outerHTML = renderConnectorsSettingsSection();
  const fresh = app?.querySelector<HTMLElement>('#settings-panel-connectors');
  if (fresh) historyIcons(fresh);
  syncSettingsView();
};

const refreshConnectorsPanel = async (): Promise<void> => {
  connectorsLoading = true;
  connectorsError = '';
  patchConnectorsSettingsPanel();
  try {
    const [listResult, templates] = await Promise.all([
      desktopBridge.listConnectors(),
      connectorTemplates.length > 0 ? Promise.resolve(connectorTemplates) : desktopBridge.listConnectorTemplates()
    ]);
    connectorsList = listResult.connectors;
    connectorsConfigPath = listResult.configPath ?? '';
    connectorTemplates = templates;
    connectorsLoaded = true;
  } catch (error) {
    connectorsError = compactError(error);
  } finally {
    connectorsLoading = false;
    patchConnectorsSettingsPanel();
  }
};

const patchStorageSettingsPanel = (): void => {
  const panel = app?.querySelector<HTMLElement>('#settings-panel-storage');
  if (!panel) return;
  panel.outerHTML = renderSettingsStoragePanel();
  const fresh = app?.querySelector<HTMLElement>('#settings-panel-storage');
  if (fresh) historyIcons(fresh);
  syncSettingsView();
};

const refreshStorageCapacity = async (): Promise<void> => {
  if (storageCapacityLoading) return;
  storageCapacityLoading = true;
  patchStorageSettingsPanel();
  try {
    const response = await desktopBridge.storageCapacity();
    storageCapacityAssessment = response?.assessment;
  } catch {
    /* keep last known capacity snapshot */
  } finally {
    storageCapacityLoading = false;
    patchStorageSettingsPanel();
  }
};

const runStorageArchiveAndVacuum = async (): Promise<void> => {
  if (storageCompacting || running || liveTaskRunning()) return;
  storageCompacting = true;
  storageActionNotice = undefined;
  patchStorageSettingsPanel();
  try {
    const report = await desktopBridge.archiveStaleEvents({ maxAgeDays: 14, vacuum: true });
    const movedRuns = Number(report.movedRunCount ?? 0);
    const before = typeof report.bytesBefore === 'number' ? report.bytesBefore : undefined;
    const after = typeof report.bytesAfter === 'number' ? report.bytesAfter : undefined;
    const saved = before !== undefined && after !== undefined && before > after
      ? `，释放 ${formatBytes(before - after)}（当前 ${formatBytes(after)}）`
      : '';
    storageActionNotice = movedRuns > 0
      ? { text: `已归档 ${movedRuns} 次旧运行记录${saved}。` }
      : { text: '当前没有超过 14 天的可归档记录。' };
  } catch (error) {
    storageActionNotice = { text: `归档压缩失败：${compactError(error)}`, error: true };
  } finally {
    storageCompacting = false;
    await refreshStorageCapacity();
  }
};

const openSettings = async (): Promise<void> => {
  if (settingsLoading || settingsSaving) return;
  catalogSession = emptyCatalogSession();
  catalogLoaded = false;
  catalogLoading = false;
  catalogAttempted = false;
  catalogSaving = false;
  removeCatalogPickerDialog();
  settingsConfig = undefined;
  settingsDraft = undefined;
  imageSecretClearRequested = false;
  settingsSearch = '';
  settingsVisible = true;
  settingsLoading = true;
  settingsError = '';
  settingsSaved = false;
  render();
  try {
    const response = await desktopBridge.modelConfig();
    if (!response) {
      settingsError = 'Web 预览不支持保存模型配置，请在桌面应用中使用此功能。';
      settingsConfig = {
        schemaVersion: '1.0', provider: 'openai-chat', protocol: 'chat-completions', model: 'mimo-v2.5-pro',
        baseURL: 'https://opencode.ai/zen/go/v1', apiKeyEnv: 'OPENCODE_GO_API_KEY', sessionHeader: 'x-opencode-session'
      };
    } else {
      settingsConfig = response.config;
      settingsConfigPath = response.configPath;
      const imgEnv = response.config.imageGeneration?.apiKeyEnv?.trim() || 'DDA_IMAGE_API_KEY';
      void refreshImageSecretStatus(imgEnv);
    }
  } catch (error) {
    settingsError = compactError(error);
  } finally {
    settingsLoading = false;
    render();
    if (settingsSection === 'storage') void refreshStorageCapacity();
  }
};

const compactError = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error);
  const firstLine = raw.split(/\r?\n/, 1)[0]?.trim() ?? '';
  if (firstLine.startsWith('RECOVERY_WORKSPACE_CHANGED')) {
    return '恢复前检测到工作区文件已变化，旧任务不能直接续跑；请从当前文件重新规划（RECOVERY_WORKSPACE_CHANGED）。';
  }
  const recoveryCode = firstLine.match(/\b(?:PROJECT_BINDING_REQUIRED|THREAD_RESUME_GOAL_REQUIRED|THREAD_RESUME_PLAN_INVALID|THREAD_RESUME_CHECKPOINT_UNAVAILABLE|PERSISTENCE_LOCK_TIMEOUT|RECOVERY_LINEAGE_INVALID|RECOVERY_FILE_EVIDENCE_INVALID|RECOVERY_FILE_LIMIT|STORAGE_CAPACITY_HARD_LIMIT)\b/u)?.[0];
  if (recoveryCode) return `${reasonDisplayLabel(recoveryCode)}（${recoveryCode}）`;
  return firstLine.length > 800 ? `${firstLine.slice(0, 797)}...` : firstLine;
};

const appendErrorTimelineItem = (
  current: HarnessReadModel,
  title: string,
  error: unknown
): HarnessReadModel => {
  const body = compactError(error);
  if (current.timeline.some((item) => item.kind === 'ERROR' && item.title === title && item.body === body)) {
    return current;
  }
  return appendTimelineItem(current, { kind: 'ERROR', title, body, status: 'ERROR' });
};

const formatTime = (timestamp: number): string =>
  Number.isFinite(timestamp)
    ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(timestamp)
    : '时间未记录';

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

const runStateLabel = (state?: string): string => {
  const labels: Record<string, string> = {
    CREATED: '任务已创建',
    CLASSIFYING: '正在分类任务',
    PRECHECKING: '正在执行安全预检',
    ROUTING: '正在选择执行路线',
    ALLOCATING_CONTEXTS: '正在分配角色上下文',
    PLANNING: '正在整理任务',
    EXECUTING_READ: '正在读取工作区',
    SAFETY_EVALUATING: '正在评估动作安全性',
    WAITING_APPROVAL: '正在等待批准',
    EXECUTING: '正在执行任务',
    VERIFYING: '正在核对结果',
    DIAGNOSING: '正在诊断问题',
    RECOVERING: '正在恢复任务',
    PAUSING: '正在暂停任务',
    PAUSED: '任务已暂停',
    SUCCEEDED: '任务已完成',
    FAILED: '任务未完成',
    CANCELLED: '任务已取消',
    QUARANTINED: '已隔离',
    PAUSED_UNSUPPORTED: '因不兼容暂停'
  };
  return state ? labels[state] ?? statusDisplayLabel(state) : '等待任务';
};

const runStateNextStep = (state?: string): string => {
  const steps: Record<string, string> = {
    CREATED: '等待运行时开始处理，可随时取消或等待状态推进。',
    CLASSIFYING: '正在识别任务类别，通常在数秒内推进。',
    PRECHECKING: '正在执行安全预检，请等待运行时就绪。',
    ROUTING: '正在选择执行路线，完成后会展示候选与模型摘要。',
    ALLOCATING_CONTEXTS: '正在分配角色上下文，等待模型快照就绪。',
    PLANNING: '正在整理任务计划，可在完成前查看时间线。',
    EXECUTING_READ: '正在读取工作区，任务进展将出现在下方时间线。',
    SAFETY_EVALUATING: '正在评估动作安全性，重要操作会请求批准。',
    WAITING_APPROVAL: '请在下方审批卡片批准或拒绝；期限过后该次请求会失效。',
    EXECUTING: '任务正在执行，必要时可取消或等待完成。',
    VERIFYING: '正在核对验证结果，终态会显示证据和风险。',
    DIAGNOSING: '正在诊断问题，完成后会给出失败原因与建议。',
    RECOVERING: '正在恢复任务，请勿重复提交同一命令。',
    PAUSING: '正在暂停任务，稍后可在暂停态恢复或取消。',
    PAUSED: '任务已暂停，可取消或在新提交时继续上下文。',
    SUCCEEDED: '检查完成，可查看时间线证据或发起新任务。',
    FAILED: '可查看失败原因与保护措施，修改后重试或创建新任务。',
    CANCELLED: '任务已终态，未执行的动作不会补发，可发起新任务。',
    QUARANTINED: '已隔离，需查看原因并处理治理状态后再发起新任务。',
    PAUSED_UNSUPPORTED: '因版本或能力不兼容暂停，请查看设置与诊断。'
  };
  return state ? steps[state] ?? '等待运行时更新。' : '等待任务输入。';
};

// Runtime contracts intentionally use stable identifiers.  Those identifiers
// are useful in technical details, but they are poor primary copy for people
// reading a task as it runs.  Keep one small presentation vocabulary here so
// live events, historical replay and side panels do not drift apart.
const humanizeCode = (value: unknown, fallback = '未提供'): string => {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  const source = value.trim();
  const words = source
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[._:/-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  return words.map((word) => {
    const upper = word.toUpperCase();
    const common: Record<string, string> = {
      API: '接口', APP: '应用', CLI: '命令行', CPU: '处理器', CWD: '工作目录',
      DAG: '决策图', ID: '编号', JEV: 'Jev', PID: '进程号', READ: '读取', WRITE: '写入',
      UNKNOWN: '未知', PASS: '通过', FAIL: '失败', ERROR: '错误', SUCCESS: '成功',
      SUCCEEDED: '已完成', FAILED: '失败', COMPLETE: '已完成', COMPLETED: '已完成',
      PENDING: '等待中', STREAMING: '生成中', ACTIVE: '生效中', PROPOSED: '待评估',
      REJECTED: '已拒绝', DECLINED: '已拒绝', EXPIRED: '已过期', ABSTAIN: '暂不判断',
      ALLOW: '允许', BLOCK: '阻止', REQUEST: '请求', EVIDENCE: '证据',
      LOCAL: '本地', WINDOWS: 'Windows', WEB: '网页预览', NATIVE: '原生',
      SHELL: '命令', FILE: '文件', WORKSPACE: '工作区', NETWORK: '网络', TOOL: '工具',
      MODEL: '模型', ROUTE: '路线', ROLE: '角色', CONTEXT: '上下文', SAFETY: '安全',
      VERIFICATION: '验证', EXECUTION: '执行', LEASE: '授权租约', APPROVAL: '审批',
      POLICY: '策略', OUTPUT: '输出', DIGEST: '摘要', SNAPSHOT: '快照',
      NOT: '未', FOUND: '找到', ALLOWED: '允许', MODE: '模式', DUPLICATE: '重复', REQUESTED: '请求中',
      RETRY: '重试', WITH: '使用', COUNCIL: '审议', PROPOSAL: '候选方案', CRITIQUE: '审阅', JUDGE: '比较', PROBE: '探查',
      REVIEW: '评审', COMMITTED: '已记录', PLANCOMMITTED: '计划已记录', PROBECOMMITTED: '探查已记录',
      COUNCILACCEPTPLAN: '审议通过计划', JUDGERETURNEDDECISION: '比较阶段返回决定', PROBESELECTED: '已选择探查方案'
    };
    return common[upper] ?? (word.length <= 3 ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
  }).join(' ');
};

const statusDisplayLabel = (value: unknown, fallback = '状态未读取'): string => {
  const key = typeof value === 'string' ? value.toUpperCase() : '';
  const labels: Record<string, string> = {
    CREATED: '已创建', CLASSIFYING: '识别任务中', PRECHECKING: '安全预检中', ROUTING: '选择执行路线中',
    ALLOCATING_CONTEXTS: '分配角色上下文中', PLANNING: '整理计划中', EXECUTING_READ: '读取工作区中',
    SAFETY_EVALUATING: '评估动作安全性中', WAITING_APPROVAL: '等待你的批准', EXECUTING: '执行中',
    VERIFYING: '核对结果中', DIAGNOSING: '诊断中', RECOVERING: '恢复中', PAUSING: '暂停中',
    PAUSED: '已暂停', SUCCEEDED: '已完成', FAILED: '未完成', CANCELLED: '已取消',
    QUARANTINED: '已隔离', PAUSED_UNSUPPORTED: '因版本不兼容暂停', UNKNOWN: '未知状态',
    PASS: '通过', FAIL: '失败', ERROR: '错误', COMPLETE: '已完成', COMPLETED: '已完成', SKIPPED: '已跳过',
    PENDING: '等待中', STREAMING: '进行中', ACTIVE: '生效中', PROPOSED: '待评估', PRESENTED: '已呈现',
    REQUESTED: '等待批准', APPROVED: '已批准', CONSUMING: '消费中', CONSUMED: '已使用',
    REJECTED: '已拒绝', DECLINED: '已拒绝', EXPIRED: '已过期', ABSTAIN: '暂不判断',
    LOCAL_ONLY: '仅本地', READY: '就绪', REVOKED: '已撤销', UNKNOWN_OUTCOME: '结果不确定',
    ERROR_CONNECTION: '连接错误', DISABLED: '未启用', UNAVAILABLE: '不可用', MISCONFIGURED: '配置错误',
    RUNNING: '运行中', STARTING: '准备中', STOPPED: '已停止', DEGRADED: '已降级',
    VERIFIED: '已验证', RETRACTED: '已撤回', LOADED: '已加载', DISCOVERED: '已发现', COMMITTED: '已记录',
    VALIDATED: '已校验', SHADOW: '观察中', CANARY: '灰度中', PROMOTED: '已晋级',
    ROLLED_BACK: '已回滚', INSTALLED: '已安装', ROLLED_BACK_AVAILABLE: '可回滚', BLOCKED: '已阻断'
  };
  return labels[key] ?? (key ? humanizeCode(value, fallback) : fallback);
};

const toolDisplayLabel = (value: unknown, errorCode?: unknown): string => {
  const key = normalizeToolDisplayKey(value);
  if (TOOL_ACTION_LABELS[key]) return TOOL_ACTION_LABELS[key];
  if (typeof errorCode === 'string' && errorCode.toUpperCase() === 'TOOL_NOT_FOUND' && typeof value === 'string' && value.trim()) {
    return value.trim();
  }
  return humanizeCode(value, '受控工具');
};

const reasonDisplayLabel = (value: unknown): string => {
  if (typeof value === 'string' && /runtime\s*未配置/iu.test(value)) return '当前运行时未配置远端恢复源';
  const key = typeof value === 'string' ? value.toUpperCase() : '';
  const labels: Record<string, string> = {
    RULE_PATTERN_MISMATCH: '与当前任务不匹配', POLICY_ALLOWED: '当前策略允许其他路线',
    THREAD_RESUME_GOAL_REQUIRED: '无法恢复这次运行的完整任务文字。请补充具体目标后继续。',
    THREAD_RESUME_PLAN_INVALID: '保存的进度不是有效执行计划，无法直接续跑。请补充任务目标后重新规划。',
    THREAD_RESUME_CHECKPOINT_UNAVAILABLE: '没有找到可恢复的进度，请重新输入任务目标。',
    PERSISTENCE_LOCK_TIMEOUT: '等待本地数据存储锁超时，任务未能继续。',
    ROUTE_BLOCKED: '执行路线被安全规则阻止', ROLE_ISOLATION_REQUIRED: '需要隔离角色上下文',
    BOUNDED_EXECUTION_REQUIRED: '需要限制执行范围', OUTCOME_NOT_VERIFIED_SUCCESS: '上次结果尚未验证成功',
    EVIDENCE_GAP_REMAINS: '仍缺少必要证据', JEV_ACTION_GATE_NOT_ALLOW: '安全决策未允许该动作',
    TOOL_NOT_FOUND: '未找到该工具', TOOL_NOT_ALLOWED_IN_MODE: '当前模式不允许该工具', TOOL_DUPLICATE_REQUEST: '同一轮重复请求',
    TOOL_CALL_ARGUMENTS_INVALID_JSON: '模型生成的工具调用参数不是合法 JSON（可能因输出过长被截断），自动纠正后仍未恢复，请缩小任务范围或重试。',
    TOOL_CALL_ARGUMENTS_INVALID: '模型生成的工具调用参数格式无效或超出长度上限，自动纠正后仍未恢复。',
    TOOL_CALL_ARGUMENTS_NOT_OBJECT: '模型生成的工具调用参数不是 JSON 对象，自动纠正后仍未恢复。',
    TOOL_ACTION_REQUIRES_EVIDENCE: '等待补充证据', TOOL_ACTION_BLOCKED_BY_JEV: 'JEV 拒绝', TOOL_ACTION_BLOCKED_BY_POLICY: '运行时规则拒绝',
    TOOL_EXECUTION_FAILED: '工具执行失败', FIXTURE_UNKNOWN_OUTCOME: '执行结果无法确认',
    COUNCIL_ACCEPT_PLAN: '审议通过计划', JUDGE_RETURNED_DECISION: '比较阶段返回决定', PROBE_SELECTED: '已选择探查方案',
    OWNER_PROCESS_LOST: '原执行进程已退出', CURRENT_RUNTIME_NOT_CONFIGURED: '当前运行时未配置',
    REMOTE_SOURCE_UNAVAILABLE: '远端恢复源不可用', POLICY_DENIED: '安全策略未允许',
    INVALID_REQUEST: '请求格式不正确', TIMEOUT: '操作超时',
    EXECUTOR_SPAWN_FAILED: '命令进程未能启动，请检查工具安装、工作目录和系统权限。',
    EXECUTOR_NODE_CLI_UNAVAILABLE: '当前 Node 安装缺少 npm/npx CLI，请修复 Node 安装后再试。',
    BROWSER_NOT_INSTALLED: '浏览器组件未安装，页面没有打开。请在 dda 的 runtime 目录（里面有 node_modules/playwright）执行 npx playwright install chromium，装好后重新发起任务。',
    BROWSER_RUNTIME_MISSING: '找不到 playwright 包，页面没有打开。请在 dda 的 runtime 目录执行 npm install，然后执行 npx playwright install chromium，再重试。',
    BROWSER_NAVIGATION_TIMEOUT: '页面在时限内没有加载完。可以稍后重试，或改用网络请求读取同一个地址。',
    BROWSER_NAVIGATION_FAILED: '页面没有打开，网络连接失败。请检查本机网络后重试，或改用网络请求读取同一个地址。',
    BROWSER_URL_INVALID: '页面地址不是合法的 http(s) 链接。请换一个完整网址。',
    HARNESS_EVENT_TOO_LARGE: '单条运行时事件载荷超出存储上限（128 KiB）',
    STORAGE_CAPACITY_HARD_LIMIT: '本地事件数据库已达到存储上限，已阻止启动新任务。请前往「设置 -> 存储」归档历史记录并压缩空间后重试。',
    MODEL_TRANSPORT: '模型连接中途中断，重试后仍未恢复，请稍后重试。',
    BROWSER_TARGET_FORBIDDEN: '这个地址不能用浏览器打开。请换一个公网 http(s) 页面，或改用网络请求。',
    BROWSER_WORKER_UNAVAILABLE: '浏览器进程没有启动。请重试；若仍失败，在 dda 的 runtime 目录执行 npx playwright install chromium。',
    BROWSER_ALLOWLIST_INVALID: '还没有可用的网站许可，浏览器没有启动。',
    BROWSER_WORKER_FAILED: '浏览器没有打开。',
    TOOL_HANDLER_FAILED: '工具没有完成，具体原因没有留下来。',
    RECOVERY_LINEAGE_INVALID: '恢复记录缺失或不一致，已阻止自动续跑。可核对上次操作结果后点击「降级强制续跑」基于当前工作区继续。',
    RECOVERY_FILE_EVIDENCE_INVALID: '恢复写入文件证据校验失败（例如前置运行记录了被占用文件 EBUSY 的异常写入），已阻止严格续跑。可点击「降级强制续跑」跳过异常证据并基于当前工作区继续。',
    RECOVERY_FILE_LIMIT: '单会话可恢复的写入文件数超出上限（128），可点击「降级强制续跑」仅保留最近记录或新开会话继续。',
    SIDE_EFFECT_OUTCOME_UNCERTAIN: '上次操作在中途中断，那条命令不会重放。任务会从当前文件继续做完。',
    VERIFICATION_SERVICE_UNAVAILABLE: '执行证据已保留，验证服务恢复后只重新验收。',
    CLARIFICATION_EXPIRED: '还没有收到补充说明，任务已停止，没有替你猜。',
    CLARIFICATION_NO_LIVE_USER: '当前没有可以回答问题的界面，任务已停止。',
    CLARIFICATION_CANCELLED: '补充说明已取消。',
    SCOPE_VIOLATION: '执行范围校验未通过（命令或写入超出了授权范围，或执行期间 Git 元数据发生变化）。',
    EXCERPT_AMBIGUOUS: '这段文字在文件里出现了多次，无法唯一定位。',
    EXCERPT_NOT_FOUND: '文件里没有找到这段文字。',
    KERNEL_OP_FAILED: '内核读取这一步没有完成。',
    PATCH_MATCH_COUNT: '补丁没有对上当前文件内容',
    SAFETY_WORKSPACE_LEASE_BUSY: '工作区正在被其他操作占用，这次命令没有执行。',
    ...WORKSPACE_REASON_LABELS
  };
  return labels[key] ?? humanizeCode(value, '未提供原因');
};

const sensitivityDisplayLabel = (value: unknown): string => ({
  PUBLIC: '公开', INTERNAL: '内部', SENSITIVE: '敏感', RESTRICTED: '受限', SECURITY_AUDIT: '安全审计'
}[typeof value === 'string' ? value.toUpperCase() : ''] ?? humanizeCode(value, '未提供'));

const phaseDisplayLabel = (value: unknown): string => {
  const key = typeof value === 'string' ? value.toUpperCase() : '';
  const labels: Record<string, string> = {
    PLANNER: '规划阶段', EXECUTOR: '执行阶段', VERIFIER: '验证阶段', CRITIC: '审阅阶段',
    COORDINATOR: '协调阶段', COUNCIL: '多候选审议', JUDGE: '候选比较', MODEL: '模型调用'
  };
  return labels[key] ?? humanizeCode(value, '当前阶段');
};

const shortDigest = (value?: string): string => typeof value === 'string' && value
  ? `${value.slice(0, 18)}${value.length > 18 ? '…' : ''}`
  : '';

const contextSidecarStateLabel = (state?: RuntimeContextSidecarStatus['state']): string => ({
  DISABLED: '未启用',
  MISCONFIGURED: '记忆不可用（配置错误）',
  UNAVAILABLE: '记忆不可用',
  STARTING: '记忆启动中',
  READY: '记忆已就绪（托管）',
  EXTERNAL: '记忆已就绪（外部服务）',
  DEGRADED: '记忆不可用（已降级）',
  STOPPED: '已停止'
}[state ?? ''] ?? state ?? '状态未读取');

const timelineIcon = (item: TimelineItem): string => {
  if (item.kind === 'USER') return 'user-round';
  if (item.kind === 'WORKSPACE') return 'folder-open';
  if (item.kind === 'ERROR') return 'circle-alert';
  if (item.kind === 'STATUS') return item.status === 'ERROR' ? 'x-circle' : item.status === 'COMPLETE' ? 'check-circle-2' : 'loader-circle';
  return 'bot';
};

const executionStateLabel = (state: string): string => ({
  PROPOSED: '待评估',
  SAFETY_EVALUATING: '安全评估',
  PRESENTED: '已呈现',
  WAITING_APPROVAL: '等待批准',
  REQUESTED: '等待批准',
  APPROVED: '已批准',
  ACTIVE: '租约有效',
  EXECUTING: '执行中',
  CONSUMING: '消费中',
  COMPLETED: '已完成',
  CONSUMED: '已消费',
  FAILED: '失败',
  REJECTED: '已拒绝',
  DECLINED: '已拒绝',
  EXPIRED: '已过期'
}[state] ?? statusDisplayLabel(state));

const executionTypeLabel = (recordType: RuntimeExecutionRecord['recordType']): string => ({
  intent: '动作请求',
  approval: '审批请求',
  lease: '一次性授权'
}[recordType]);

const executionRecordCopy = (record: RuntimeExecutionRecord, records: RuntimeExecutionRecord[] = executionRecords): { action: string; detail: string } => {
  const copy = describeExecutionRecord(record, records);
  return {
    action: copy.action,
    detail: copy.lines.map((line) => `<p class="execution-record-detail">${escapeHtml(line)}</p>`).join('')
  };
};

const governanceStateLabel = (state: string): string => ({
  PROPOSED: '待审核',
  VERIFIED: '已核验，待启用',
  ACTIVE: '已启用',
  RETRACTED: '已撤回',
  EXPIRED: '已过期',
  RUNNING: '运行中',
  SUCCEEDED: '已完成',
  FAILED: '失败',
  BLOCKED: '已阻断',
  DISCOVERED: '已发现',
  VALIDATED: '已校验',
  LOADED: '已加载',
  QUARANTINED: '已隔离',
  SHADOW: '观察评估中',
  CANARY: '小范围试用中',
  VALIDATING: '评估中',
  PROMOTED: '已晋级',
  ROLLED_BACK: '已回滚',
  INSTALLED: '已安装',
  ROLLED_BACK_AVAILABLE: '可回滚',
  DEGRADED: '降级',
  REJECTED: '已拒绝'
}[state] ?? statusDisplayLabel(state));

// Disclosures are keyed by record identity so a refresh/reordered list cannot
// open another record's details or collapse what the user is reading.
const contextDisclosureState = new Map<string, boolean>();
app.addEventListener('toggle', (event) => {
  const detail = event.target;
  if (detail instanceof HTMLDetailsElement && detail.isConnected && detail.dataset.disclosureId) {
    contextDisclosureState.set(detail.dataset.disclosureId, detail.open);
  }
}, true);
const panelDetails = (key: string, label: string, body: string, open = false, className = 'panel-details'): string =>
  `<details class="${className}" data-disclosure-id="${escapeHtml(key)}" ${(contextDisclosureState.get(key) ?? open) ? 'open' : ''}><summary>${escapeHtml(label)}</summary><div class="panel-detail-body">${body}</div></details>`;
// Explain the purpose before opening a section, and retain the reader's choice
// across streamed updates just like record-level disclosures.
const contextGroup = (key: string, title: string, description: string, body: string, meta = '', className = 'context-section context-disclosure purpose-group', defaultOpen = false): string =>
  `<details class="${className}" data-disclosure-id="${escapeHtml(key)}" ${(contextDisclosureState.get(key) ?? defaultOpen) ? 'open' : ''}>
    <summary><span class="purpose-group-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(description)}</span>${meta ? `<small>${escapeHtml(meta)}</small>` : ''}</span><span class="purpose-group-arrow" aria-hidden="true">›</span></summary>
    <div class="panel-detail-body">${body}</div></details>`;
const panelFields = (fields: Array<[string, unknown]>): string => `<dl class="panel-fields">${fields
  .filter(([, value]) => value !== undefined && value !== null && value !== '')
  .map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(Array.isArray(value) ? value.join('、') : String(value))}</dd></div>`).join('')}</dl>`;
const panelDate = (value?: number): string => value && Number.isFinite(value)
  ? new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '时间未记录';
const panelPurpose = (text: string): string => `<p class="panel-purpose">${escapeHtml(text)}</p>`;
const readableTaskClass = (value: string): string => ({ inspect: '检查与阅读', modify: '文件修改', test: '测试', query: '查询', code: '代码处理', unknown: '未分类' }[value] ?? humanizeCode(value, '未分类'));
const readableDecision = (value?: string): string => ({
  SELECT_ROUTE: '选择执行路线', SELECT_CONTEXT_PACK: '选择任务上下文', ALLOCATE_ROLE_CONTEXTS: '分配角色上下文', SELECT_TOPOLOGY: '选择协作方式', CREATE_PLAN: '制定执行计划', SELECT_SAFE_MODEL_FALLBACK: '选择备用模型', ACTION_GATE: '核对操作权限', SELECT_TOOL_ACTION: '选择工具操作', SELECT_CANDIDATE: '选择候选方案', VERIFY_BEHAVIOR: '检查执行行为', VERIFY_TASK_RESULT: '核对任务结果', DIAGNOSE_VERIFICATION: '分析核验失败原因', SELECT_PROBE: '选择补充检查', SELECT_RECOVERY_DIRECTION: '选择恢复方式', SELECT_CLARIFICATION_REQUEST: '确定需要补充的信息', SELECT_REPLAN_PLAN: '调整执行计划', RECOVER_TASK: '恢复任务',
  CLASSIFY_TASK: '识别任务类型', ROUTE_MODEL: '选择执行模型', RESOLVE_ROUTE: '选择执行路线',
  ALLOCATE_CONTEXT: '分配角色上下文', ALLOCATE_CONTEXTS: '分配角色上下文', PLAN_TASK: '制定执行计划',
  PLAN: '制定执行计划', SELECT_ACTION: '选择下一步操作', VERIFY_RESULT: '核对任务结果',
  VERIFY: '核对任务结果', CONSOLIDATE_MEMORY: '决定是否保存为记忆', REVIEW_PLAN: '比较并审阅方案',
  DIAGNOSE: '分析失败原因', SAFETY_CHECK: '核对操作权限'
} as Record<string, string>)[value ?? ''] ?? humanizeCode(value, '任务决策');
const readableRole = (value?: string): string => ({
  Classifier: '任务分类', Router: '模型选择', PlanningRole: '计划制定', ExecutionRole: '任务执行',
  MemoryConsolidator: '记忆整理', Verifier: '结果核验', Diagnostician: '故障诊断', Council: '方案审议',
  planner: '计划制定', executor: '任务执行', verifier: '结果核验'
} as Record<string, string>)[value ?? ''] ?? humanizeCode(value, '未标注角色');
type DisplayMemory = HarnessReadModel['memories'][number];
// These exact legacy templates contain run metadata, not a reusable lesson.
// Keep their original records accessible without asking users to approve them
// as knowledge. An edited statement no longer matching a template is preserved.
const memoryActivityRecord = (memory: DisplayMemory): { title: string; note: string } | undefined => {
  const outcome = /^Verified task outcome: class=([^;]+); verifier=PASS; outputDigest=sha256:[a-f0-9]{64}$/.exec(memory.statement);
  if (outcome) return { title: '任务检查通过的技术记录', note: '只记录检查结果和内容校验值，没有说明可供下次使用的做法。用于排查和追溯，不需要作为记忆审核。' };
  const run = /^Verified run used (.+); workspace entries=(\d+); toolCalls=(\d+)\.$/.exec(memory.statement);
  if (run) return { title: '文件读取与工具调用统计', note: `记录了 ${run[2]} 个文件或文件夹、${run[3]} 次工具调用，仅供排查运行过程。没有提炼出可复用的记忆，无需审核。` };
  return undefined;
};
const allMemoryRecords = (): DisplayMemory[] => Array.isArray(model.memories) ? model.memories : [];
const experienceMemories = (): DisplayMemory[] => allMemoryRecords().filter(memory => !memoryActivityRecord(memory));
type ExperiencePlacement = 'skill' | 'memory' | 'skip';
// Keep aligned with runtime/src/experience-placement.mjs.
const experiencePlacement = (memory: { key?: string; kind?: string; statement?: string }): ExperiencePlacement => {
  const key = memory.key ?? '';
  const statement = memory.statement ?? '';
  const kind = (memory.kind ?? '').toUpperCase();
  if (key.startsWith('workflow:skip:')) return 'skip';
  if (/^pitfall:terminal:(?!(?:EXTERNAL_EVIDENCE_MISSING|ROLE_BINDING_BLOCKED)\b)/.test(key)
    || /曾因\s+(?!(?:EXTERNAL_EVIDENCE_MISSING|ROLE_BINDING_BLOCKED)\b)[A-Z][A-Z0-9_]+\s+未完成/u.test(statement)) return 'skip';
  if (/\.codex-tmp/i.test(key) || /\.codex-tmp/i.test(statement)) return 'skip';
  if (kind === 'SKILL' || /^(?:workflow:cmd:|workflow:playbook:|workflow:project-playbook|workflow:skip:|workflow:timeout:|project:files:|recovery:cmd:|recovery:patch:|correction:project:)/.test(key) || /^(?:项目命令经验|项目工作流经验|项目综合手册|排障恢复经验|项目纠偏经验|本轮经验|构建时限经验|项目改动经验)/.test(statement)) return 'skill';
  return 'memory';
};
const reviewableExperiences = (): DisplayMemory[] => experienceMemories().filter((memory) => experiencePlacement(memory) !== 'skip');
const experienceInEffect = (memory: DisplayMemory): boolean =>
  (memory.kind ?? '').toUpperCase() !== 'TASK_OUTCOME'
  && experiencePlacement(memory) !== 'skip'
  && ['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(memory.status);
const pendingExperienceCount = (): number => 0;
const skillProjectName = (memory: { workspacePath?: string }): string => {
  const path = memory.workspacePath?.trim();
  if (!path) return '';
  const main = mainCheckoutForTaskWorktree(path);
  const name = catalogProjectForPath(path)?.name
    ?? (main ? catalogProjectForPath(main)?.name : undefined)
    ?? projectNameForPath(main ?? path);
  return name === '未命名项目' ? '' : name.slice(0, 80);
};
const experienceTitle = (memory: DisplayMemory): string => {
  const placement = experiencePlacement(memory);
  const key = memory.key ?? '';
  if (placement === 'skill') {
    const name = skillProjectName(memory);
    if (key.startsWith('recovery:')) return name ? `${name} 的排障恢复技能` : '一条排障恢复技能';
    if (key.startsWith('workflow:playbook:') || key === 'workflow:project-playbook') return name ? `${name} 的标准工作流技能` : '一条标准工作流技能';
    if (key.startsWith('correction:project:')) return name ? `${name} 的项目纠偏规则` : '一条项目纠偏规则';
    return name ? `${name} 的一条技能` : '一条项目技能';
  }
  if (placement === 'skip') return '一次性临时命令';
  if (key.startsWith('preference:') || key.startsWith('correction:')) return '用户偏好与纠偏记忆';
  return '供以后参考的一条记忆';
};
const syncExperienceNavCount = (): void => {
  const button = app?.querySelector<HTMLButtonElement>('.context-page-nav [data-page="memory"]');
  if (!button) return;
  const count = pendingExperienceCount();
  const hint = button.querySelector('small');
  if (hint) hint.textContent = count > 0 ? `${count} 条待审核` : '想看时再打开';
  let badge = button.querySelector<HTMLElement>('[data-experience-count]');
  if (count <= 0) {
    badge?.remove();
    return;
  }
  if (!badge) {
    badge = document.createElement('em');
    badge.className = 'nav-count';
    badge.dataset.experienceCount = '';
    button.append(badge);
  }
  badge.textContent = String(count);
};
const memoryUsageHelp = (memory: DisplayMemory): string => {
  const placement = experiencePlacement(memory);
  if (placement === 'skill') {
    const name = skillProjectName(memory);
    return name
      ? `已经生效。Agent 在“${name}”里做同类任务时，会按这里的目录、命令和时限执行。`
      : '已经生效。来源项目没有记下来，所以不能确定它属于哪个目录。';
  }
  if (placement === 'skip') return '这是一次性临时命令，不做成技能，也不放进记忆。';
  return memory.scope === 'workspace'
    ? '已经生效。Agent 处理后续任务时，可以把这条事实当作参考。它不绑定某一次项目命令。'
    : `已经生效。Agent 可在“${memory.scope}”范围内把这条事实当作参考。`;
};
const memoryStatusLabel = (status: string): string => ({ PROPOSED: '待你核对 · 尚未启用', VERIFIED: '已核验 · 等待启用', ACTIVE: '已启用', RETRACTED: '已停止使用', REJECTED: '不采用', EXPIRED: '已过期', PRUNED: '已清理' } as Record<string, string>)[status] ?? governanceStateLabel(status);
const experienceStatusLabel = (memory: DisplayMemory): string => experienceInEffect(memory) ? '已生效' : memoryStatusLabel(memory.status);
const memoryExplanation = (memory: DisplayMemory): string => {
  const projectName = experiencePlacement(memory) === 'skill' ? skillProjectName(memory) : '';
  const project = projectName
    ? `${projectName}（${memory.workspacePath}）`
    : experiencePlacement(memory) === 'skill' ? '未记录来源项目' : '';
  return panelFields([
    ...(project ? [['所属项目', project] as [string, unknown]] : []),
    ['记住什么', memory.statement || '这条记录没有提供具体内容，请先补充。'],
    ['有什么用', memoryUsageHelp(memory)],
    ['现在怎么做', memoryStateHelp(memory)]
  ]);
};
const memoryStateHelp = (memory: DisplayMemory): string => {
  const placement = experiencePlacement(memory);
  const noun = placement === 'skill' ? '技能' : '记忆';
  if (placement === 'skip') return '这是一次性临时命令。不做成技能，也不放进记忆，可以删除。';
  if (experienceInEffect(memory)) return `已经在用。想看的时候打开来源即可。不再合适时点“停止使用”，记录仍会保留。`;
  return ({
    REJECTED: `已拒绝收录，不会作为有效${noun}使用。`,
    RETRACTED: '已停止使用，后续任务不再参考。',
    EXPIRED: '已过期，后续任务不再参考。'
  } as Record<string, string>)[memory.status] ?? '状态详情见下方记录。';
};
const memoryReviewGuide = (memory: DisplayMemory): string => {
  const placement = experiencePlacement(memory);
  if (placement === 'skip') return '<div class="task-guidance memory-review-guide" data-memory-review-step="skip"><strong>不收录</strong><p>这是临时核对命令，只对当时那次检查有用。不做成技能，也不放进记忆。</p><p class="task-current-goal">可以删除这条记录。</p></div>';
  if (experienceInEffect(memory)) return '<div class="task-guidance task-guidance-active memory-review-guide" data-memory-review-step="active"><strong>已经生效</strong><p>不需要先核验。想看的时候打开来源即可。</p><p class="task-current-goal">不对的话，点“停止使用”。</p></div>';
  return '';
};
const panelSources = (runId?: string, eventIds: string[] = []): string => {
  const links = eventIds.map((ref, index) => {
    const item = resolveEvidenceTarget(ref);
    return item ? `<button class="governance-button" data-action="focus-evidence" data-evidence-ref="${escapeHtml(ref)}">查看来源证据 ${index + 1}</button>` : '';
  }).filter(Boolean);
  if (runId && model.timeline.some(item => item.runId === runId)) links.push(`<button class="governance-button" data-action="focus-run" data-run-id="${escapeHtml(runId)}">查看来源任务</button>`);
  if (!links.length && (runId || eventIds.length)) links.push('<p class="panel-note">来源尚未载入当前视图。</p><button class="governance-button" data-action="navigate" data-page="runs">到运行记录查找</button>');
  return `<div class="governance-actions">${links.join('')}</div>`;
};
const panelActionNotice = (key: string): string => governanceActionNotice?.key === key
  ? `<p class="${governanceActionNotice.error ? 'panel-error' : 'panel-next-step'}">${escapeHtml(governanceActionNotice.text)}</p>` : '';
const panelState = (status: string, label = governanceStateLabel(status)): string => `<span class="governance-state governance-state-${escapeHtml(status.toLowerCase())}">${escapeHtml(label)}</span>`;
const renderExperienceActions = (memory: DisplayMemory, surface: string): string => {
  const id = escapeHtml(memory.memoryId);
  const button = (operation: string, label: string, extra = '', tone = ''): string => `<button class="governance-button ${tone}" data-action="memory-action" data-operation="${operation}" data-memory-id="${id}" ${extra}>${label}</button>`;
  const placement = experiencePlacement(memory);
  const primary = placement !== 'skip' && experienceInEffect(memory) ? button('retract', '停止使用') : '';
  const conflict = memory.conflictsWithMemoryIds?.length ? button('resolve-conflict', '处理内容冲突', '', 'governance-button-warning') : '';
  const editable = ['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(memory.status);
  return `<div class="governance-actions">${primary}${conflict}</div>${editable ? panelDetails(`memory-actions:${surface}:${memory.memoryId}`, '修改内容或删除记录', `<div class="governance-actions"><button class="governance-button" data-action="memory-edit" data-memory-id="${id}">修改这条内容</button>${button('delete', '删除记录', '', 'governance-button-danger')}</div>`, surface === 'page') : ''}`;
};
const renderMemoryActivityArchive = (surface: 'panel' | 'page'): string => {
  const records = allMemoryRecords().filter(memory => memoryActivityRecord(memory)).slice().sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0));
  if (!records.length) return '';
  const pageCount = Math.max(1, Math.ceil(records.length / 8));
  memoryRecordPage = Math.min(memoryRecordPage, pageCount);
  const visible = surface === 'panel' ? records.slice(0, 3) : records.slice((memoryRecordPage - 1) * 8, memoryRecordPage * 8);
  return contextGroup(`memory-records:${surface}`, '自动生成的技术记录', '只用于排查运行过程，没有具体记忆内容，无需逐条审核。',
    panelPurpose('这些原始记录仍然保留，未被删除。它们不计入上面的记忆数量；如果旧记录曾被启用，可以在这里停止使用。')
    + visible.map(memory => {
      const copy = memoryActivityRecord(memory)!;
      return `<article class="panel-card" data-memory-id="${escapeHtml(memory.memoryId)}"><strong>${escapeHtml(copy.title)}</strong><p class="panel-note">${escapeHtml(copy.note)}</p><p class="panel-note">${escapeHtml(panelDate(memory.updatedAtMs))}</p>
        ${memory.status === 'ACTIVE' ? `<p class="panel-error">这条旧记录已被启用，仍可能被检索。若无参考价值，可停止使用。</p><button class="governance-button" data-action="memory-action" data-operation="retract" data-memory-id="${escapeHtml(memory.memoryId)}">停止使用这条统计记录</button>` : ''}
        ${panelDetails(`memory-record:${surface}:${memory.memoryId}`, '原始数据与来源（排查用）', panelFields([['原始记录', memory.statement], ['保存状态', governanceStateLabel(memory.status)], ['系统评分（不代表正确率）', memory.confidence], ['记录编号', memory.memoryId], ['来源事件', memory.sourceEventIds]]) + panelSources(memory.runId, memory.sourceEventIds ?? []))}${panelActionNotice(`memory:${memory.memoryId}`)}</article>`;
    }).join('')
    + (surface === 'panel' ? '<button class="governance-button" data-action="view-memory-records">查看全部技术记录</button>'
      : pageCount > 1 ? `<nav class="governance-actions" aria-label="技术记录分页"><button class="governance-button" data-action="memory-record-page" data-delta="-1" ${memoryRecordPage === 1 ? 'disabled' : ''}>上一页</button><span>第 ${memoryRecordPage} / ${pageCount} 页</span><button class="governance-button" data-action="memory-record-page" data-delta="1" ${memoryRecordPage === pageCount ? 'disabled' : ''}>下一页</button></nav>` : ''), `${records.length} 条 · 供维护人员查阅`);
};

// The dashboard reports version lifecycle facts directly; the lifecycle
// snapshot remains only as a residual fallback when summaries are absent.
const pluginVersionSummaries = (
  versions: RuntimePluginVersionSummary[] | undefined,
  snapshot: RuntimePluginVersionLifecycleSnapshot | undefined
): RuntimePluginVersionSummary[] => {
  if (Array.isArray(versions) && versions.length) return versions;
  if (!snapshot || !Array.isArray(snapshot.versions)) return [];
  const byPlugin = new Map<string, RuntimePluginVersionSummary>();
  for (const version of snapshot.versions) {
    const entry = byPlugin.get(version.pluginId) ?? { pluginId: version.pluginId, versions: [] };
    entry.versions.push(version);
    byPlugin.set(version.pluginId, entry);
  }
  for (const [pluginId, entry] of byPlugin) {
    const activeKey = snapshot.active?.[pluginId];
    const active = entry.versions.find((item) => `${item.pluginId}@${item.version}` === activeKey);
    if (active) entry.activeVersion = active.version;
  }
  return [...byPlugin.values()];
};

const decisionStatusLabel = (node: RuntimeDecisionNode): string => node.outcomeStatus
  ? `${statusDisplayLabel(node.status)} · 结果：${statusDisplayLabel(node.outcomeStatus)}`
  : statusDisplayLabel(node.status);

const decisionOptionDisplayLabel = (optionId: string): string => ({
  'classify-inspect': '任务类型：检查与阅读',
  'classify-modify': '任务类型：修改文件',
  'classify-test': '任务类型：运行测试',
  'classify-query': '任务类型：查询',
  'classify-unknown': '任务类型：暂时无法识别',
  'route-selected': '执行路径：允许继续',
  'route-blocked': '执行路径：在安全检查处停止',
  'contexts-dedicated': '上下文：角色隔离',
  'contexts-shared': '上下文：共享角色上下文',
  'plan-bounded-default': '计划：有界执行',
  'plan-abort': '计划：停止执行',
  'memory-proposal-create': '记忆：生成候选',
  'memory-proposal-skip': '记忆：跳过候选'
}[optionId] ?? `候选方案（${humanizeCode(optionId, '未命名方案')}）`);

const decisionReasonDisplayLabel = (reasonCode: string): string => ({
  RULE_PATTERN_MISMATCH: '不匹配当前任务',
  POLICY_ALLOWED: '当前安全策略允许另一条路径',
  ROUTE_BLOCKED: '执行路径被阻止',
  ROLE_ISOLATION_REQUIRED: '需要角色隔离',
  BOUNDED_EXECUTION_REQUIRED: '需要有界执行',
  OUTCOME_NOT_VERIFIED_SUCCESS: '上次结果未验证成功'
}[reasonCode] ?? reasonDisplayLabel(reasonCode));

const decisionOptionTechnicalReason = (option: RuntimeDecisionOption): string => option.rejectionReasonCodes.length
  ? `技术原因：${option.rejectionReasonCodes.map(reasonDisplayLabel).join('、')}`
  : '系统保留的候选方案，未记录额外淘汰原因';

// A candidate fanout decision carries one option per candidate. The label makes
// the outcome of each candidate explicit: only the selected one executed, the
// rest are counterfactual and must never look like they ran.
const decisionOptionLabel = (node: RuntimeDecisionNode, option: RuntimeDecisionOption): string => {
  const state = option.optionId === node.selectedOptionId
    ? '已采用'
    : (option.rejectionReasonCodes.length
      ? `未采用 · ${option.rejectionReasonCodes.map(decisionReasonDisplayLabel).join('、')}`
      : '未采用');
  const scores = [
    option.expectedQuality === undefined ? undefined : `质量 ${option.expectedQuality.toFixed(2)}`,
    option.expectedCost === undefined ? undefined : `成本 ${option.expectedCost}`,
    option.expectedLatencyMs === undefined ? undefined : `延迟 ${option.expectedLatencyMs}ms`
  ].filter(Boolean).join(' · ');
  return `${decisionOptionDisplayLabel(option.optionId)} · ${state}${scores ? ` · ${scores}` : ''}`;
};

// The Decision DAG is derived only from durable decision facts: nodes are the
// projected decisions and edges are the recorded parent/supersede links. A link
// that points outside the visible window is still rendered so a partial view
// never silently implies that a decision had no cause.
const renderDecisionTrace = (source: readonly RuntimeDecisionNode[] = model.decisions ?? []): string => {
  const allDecisions = [...source];
  const decisions = allDecisions
    .slice()
    .sort((left, right) => (right.updatedAtMs ?? 0) - (left.updatedAtMs ?? 0))
    .slice(0, 12);
  const visible = new Set(decisions.map((node) => node.decisionId));
  const known = new Set(allDecisions.map((node) => node.decisionId));
  const edges = decisions.flatMap((node) => (node.parentDecisionIds ?? [])
    .map((parentId) => ({ parentId, childId: node.decisionId, resolved: visible.has(parentId) || known.has(parentId) })));
  const supersedes = decisions.filter((node) => node.supersedesDecisionId);
  return `
    <section class="context-section decision-trace-section" aria-label="决策关系">
      <div class="section-heading">
        <div><span class="section-kicker">任务如何推进</span><h3>决策过程</h3></div>
        <span class="context-count">${allDecisions.length} 个决策 · ${edges.length} 条依赖</span>
      </div>
      ${panelPurpose('查看系统在每个步骤选择了什么方案、为什么选择，以及之后的执行结果。未采用的候选保留供追溯。')}
      ${decisions.length === 0
        ? '<div class="empty-note">暂无已提交决策</div>'
        : `<div class="decision-node-list">${decisions.map((node) => `
            <article class="governance-row decision-node" data-decision-id="${escapeHtml(node.decisionId)}" data-decision-status="${escapeHtml(node.status)}">
              <div class="governance-copy">
                <strong>${escapeHtml(readableDecision(node.decisionType))} · ${escapeHtml(readableRole(node.role))}</strong>
                <span>${escapeHtml(decisionStatusLabel(node))} · ${node.optionCount} 个方案${node.selectedOptionId ? ` · 已采用：${escapeHtml(decisionOptionDisplayLabel(node.selectedOptionId))}` : ''}${node.stepId ? ` · 步骤：${escapeHtml(humanizeCode(node.stepId, '未标注'))}` : ''}</span>
              </div>
              ${(node.options ?? []).length === 0 ? '' : `<div class="decision-option-list">${(node.options ?? []).map((option) => `<div class="runtime-line" data-decision-option="${escapeHtml(option.optionId)}" title="${escapeHtml(decisionOptionTechnicalReason(option))}"><i data-lucide="file"></i><span>${escapeHtml(decisionOptionLabel(node, option))}</span></div>`).join('')}</div>`}
              ${(node.reasonCodes ?? []).length === 0 ? '' : `<div class="decision-reason-list"><div class="runtime-line" data-decision-reason="selection"><i data-lucide="list-tree"></i><span>选择理由：${escapeHtml((node.reasonCodes ?? []).map(reasonDisplayLabel).join('、'))}</span></div>${(node.selectionCriteria ?? []).length ? `<div class="runtime-line" data-decision-reason="criteria"><i data-lucide="file-cog"></i><span>评分依据：${escapeHtml((node.selectionCriteria ?? []).map((value) => humanizeCode(value, '未提供')).join('、'))}</span></div>` : ''}</div>`}
              ${panelDetails(`decision:${node.decisionId}`, '查看决策来源', panelFields([['原始决策类型', node.decisionType], ['决策编号', node.decisionId], ['步骤编号', node.stepId], ['事件编号', node.eventId]]) + panelSources(node.runId, node.eventId ? [node.eventId] : []))}
            </article>`).join('')}</div>`}
      ${edges.length || supersedes.length ? panelDetails('decision-relations', '查看决策依赖与替代关系', `      ${edges.length === 0 ? '' : `<div class="decision-edge-list"><span class="technical-label">技术关系</span>${edges.map((edge) => `<div class="runtime-line" data-decision-edge="parent"><i data-lucide="list-tree"></i><span>前置决策 ${escapeHtml(shortDigest(edge.parentId))} → 当前决策 ${escapeHtml(shortDigest(edge.childId))}${edge.resolved ? '' : ' · 前置节点不在当前窗口'}</span></div>`).join('')}</div>`}
      ${supersedes.length === 0 ? '' : `<div class="decision-edge-list"><span class="technical-label">替代关系</span>${supersedes.map((node) => `<div class="runtime-line" data-decision-edge="supersede"><i data-lucide="list-tree"></i><span>新决策已替代旧决策（${escapeHtml(shortDigest(node.supersedesDecisionId))} → ${escapeHtml(shortDigest(node.decisionId))}）</span></div>`).join('')}</div>`}
`) : ''}
    </section>`;
};


// A process score always names the channel it came from, so the panel can show
// why a verdict abstained (missing probability evidence, unbound provider, ...).
const processSourceLabels: Record<string, string> = {
  TOKEN_LOGPROB_EXPECTATION: '令牌概率期望',
  LOGPROBS_MISSING: '缺少概率证据',
  UNBOUND: '未绑定验证模型',
  ERROR: '调用失败',
  FALLBACK_UNSTRUCTURED: '结构化回退',
  MODEL_STRUCTURED: '模型结构化'
};
const processSourceLabel = (source?: string): string => source ? (processSourceLabels[source] ?? source) : '';

const appendVerificationChecks = (current: HarnessReadModel, checks: unknown, runId?: string): HarnessReadModel => {
  let next = current;
  for (const value of Array.isArray(checks) ? checks : []) {
    if (!value || typeof value !== 'object') continue;
    const check = value as Record<string, unknown>;
    const status = typeof check.status === 'string' && ['PASS', 'FAIL', 'UNKNOWN', 'SKIPPED'].includes(check.status) ? check.status : 'UNKNOWN';
    const evidence = Array.isArray(check.evidence) ? check.evidence.filter((ref): ref is string => typeof ref === 'string') : [];
    const message = typeof check.message === 'string' ? check.message : '未提供检查说明';
    const verificationReason = check.id === 'external-evidence' ? 'EXTERNAL_EVIDENCE_MISSING'
      : check.id === 'source-coverage' ? 'SOURCE_COVERAGE_INCOMPLETE'
        : check.id === 'jev-behavior-judge' ? message : undefined;
    const reasonCopy = verificationReason && Object.hasOwn(verificationFailureCopy, verificationReason)
      ? verificationFailureCopy[verificationReason] : undefined;
    next = appendTimelineItem(next, {
      kind: 'STATUS', evidenceKind: 'rule-verification-check', sourceRole: 'runtime-rule-verifier', runId,
      title: statusDisplayLabel(status) + ' · ' + (typeof check.id === 'string' ? check.id : '未提供检查标识'),
      body: reasonCopy ?? [message,
        status === 'SKIPPED' ? '此项未执行，不代表检查通过。' : status === 'UNKNOWN' ? '此项证据不足，不能视为通过。' : undefined,
        evidence.length ? '证据引用：\n' + evidence.join('\n') : '未提供证据引用'
      ].filter(Boolean).join('\n'),
      ...(reasonCopy ? { diagnosticDetail: [message, ...evidence].join('\n') } : {}),
      status: status === 'PASS' ? 'COMPLETE' : status === 'FAIL' ? 'ERROR' : 'PENDING'
    });
  }
  return next;
};

const resolveEvidenceTarget = (ref: string): TimelineItem | undefined => {
  const value = ref.includes(':') ? ref.slice(ref.indexOf(':') + 1) : ref;
  return model.timeline.find(item => item.eventId === value || item.itemId === value || item.digest === ref || item.digest === value);
};
const verificationRunId = (): string | undefined => historyView && !model.activeRun
  ? [...model.timeline].reverse().find(item => item.runId)?.runId
  : focusedRunId ?? activeRuntimeRunId ?? model.activeRun?.runId;

const persistTaskComposerModels = (): void => {
  try { localStorage.setItem(TASK_COMPOSER_MODEL_STORAGE_KEY, JSON.stringify(taskComposerModels)); }
  catch { /* storage may be unavailable */ }
};
const rememberTaskComposerModel = (threadId: string | undefined, modelId: string): void => {
  const id = threadId?.trim() ?? '';
  const chosen = modelId.trim();
  if (!id || !chosen || taskComposerModels[id] === chosen) return;
  taskComposerModels = { ...taskComposerModels, [id]: chosen };
  persistTaskComposerModels();
};
const viewedComposerThreadId = (): string | undefined => {
  if (historyView?.threadId) return historyView.threadId;
  const session = sessionController.selected();
  return session?.threadId || session?.currentRunThreadId || model.activeThreadId;
};
const currentComposerModelId = (): string => {
  const session = sessionController.selected();
  const threadId = viewedComposerThreadId();
  return resolveTaskComposerModel({
    sessionModelId: session?.composerModelId,
    sessionThreadId: session?.threadId || session?.currentRunThreadId,
    historyThreadId: historyView?.threadId,
    rememberedModelId: threadId ? taskComposerModels[threadId] : undefined,
    defaultModelId: settingsConfig?.model || model.runtime.model?.model || ''
  });
};
const persistTaskComposerReasoningEfforts = (): void => {
  try { localStorage.setItem(TASK_COMPOSER_REASONING_STORAGE_KEY, JSON.stringify(taskComposerReasoningEfforts)); }
  catch { /* Storage may be unavailable; in-memory session state still applies. */ }
};
const rememberTaskComposerReasoningEffort = (
  threadId: string | undefined,
  modelId: string | undefined,
  effort: ReasoningEffort
): void => {
  const key = taskComposerReasoningStorageKey(threadId, modelId);
  if (!key || taskComposerReasoningEfforts[key] === effort) return;
  taskComposerReasoningEfforts = { ...taskComposerReasoningEfforts, [key]: effort };
  persistTaskComposerReasoningEfforts();
};
const rememberedComposerReasoningEffort = (
  threadId: string | undefined,
  modelId: string | undefined
): ReasoningEffort | undefined => {
  const scopedKey = taskComposerReasoningStorageKey(threadId, modelId);
  if (scopedKey && taskComposerReasoningEfforts[scopedKey]) return taskComposerReasoningEfforts[scopedKey];
  return undefined;
};
const currentComposerReasoningEffort = (): ReasoningEffort => {
  const session = sessionController.selected();
  const threadId = viewedComposerThreadId();
  const modelId = currentComposerModelId();
  return resolveTaskComposerReasoningEffort({
    modelId,
    sessionEffortsByModel: session?.composerReasoningEfforts,
    sessionThreadId: session?.threadId || session?.currentRunThreadId,
    historyThreadId: historyView?.threadId,
    rememberedEffort: rememberedComposerReasoningEffort(threadId, modelId),
    modelReasoningEfforts: settingsConfig?.modelReasoningEfforts,
    defaultEffort: settingsConfig?.reasoningEffort,
    defaultModelId: settingsConfig?.model
  });
};
const dismissComposerModelMenu = (): void => {
  composerModelOpen = false;
  composerReasoningOpen = false;
};

const composerModelOptionsHtml = (): string => {
  const current = currentComposerModelId();
  const known = new Set(catalogSession.models.map((entry) => entry.id));
  const entries = [
    ...(current && !known.has(current) ? [{ id: current, displayName: current }] : []),
    ...catalogSession.models
  ];
  if (!entries.length) {
    return `<li class="composer-model-empty" role="presentation"><span>${catalogLoading ? '正在读取模型…' : '还没有模型目录'}</span></li>`;
  }
  return entries.map((entry) => {
    const label = catalogModelLabel(entry);
    return `<li role="presentation"><button type="button" class="composer-model-option${entry.id === current ? ' active' : ''}" role="option" aria-selected="${entry.id === current}" data-action="pick-composer-model" data-model-id="${escapeHtml(entry.id)}">${escapeHtml(label)}</button></li>`;
  }).join('');
};

const renderComposerModelPicker = (): string => {
  const current = currentComposerModelId();
  const provider = model.runtime.model?.provider ?? '';
  const label = current || '选择模型';
  return `<div class="composer-model" data-composer-model>
    <button type="button" class="composer-model-button" data-action="toggle-composer-model" aria-haspopup="listbox" aria-expanded="${composerModelOpen}" title="${escapeHtml(provider ? `${provider} · ${current}` : (current || '选择这个任务使用的模型'))}" ${desktopBridge.isNative() ? '' : 'disabled'}>
      <i data-lucide="cpu"></i><span data-composer-model-label>${escapeHtml(label)}</span><i data-lucide="chevron-down"></i>
    </button>
    <ul class="composer-model-list" data-composer-model-list role="listbox" aria-label="选择模型" ${composerModelOpen ? '' : 'hidden'}>${composerModelOptionsHtml()}</ul>
  </div>`;
};

const composerReasoningOptionsHtml = (): string => {
  const current = currentComposerReasoningEffort();
  return REASONING_EFFORT_OPTIONS.map((opt) => (
    `<li role="presentation"><button type="button" class="composer-reasoning-option${opt.id === current ? ' active' : ''}" role="option" aria-selected="${opt.id === current}" data-action="pick-composer-reasoning" data-reasoning-effort="${opt.id}"><strong>${escapeHtml(opt.label)}</strong><small>${escapeHtml(opt.description)}</small></button></li>`
  )).join('');
};

const renderComposerReasoningPicker = (): string => {
  const current = currentComposerReasoningEffort();
  const label = `思考: ${reasoningEffortShortLabel(current)}`;
  return `<div class="composer-reasoning" data-composer-reasoning>
    <button type="button" class="composer-reasoning-button${current !== 'auto' ? ' is-explicit' : ''}" data-action="toggle-composer-reasoning" aria-haspopup="listbox" aria-expanded="${composerReasoningOpen}" title="${escapeHtml(`模型思考强度：${reasoningEffortLabel(current)}`)}">
      <i data-lucide="brain"></i><span data-composer-reasoning-label>${escapeHtml(label)}</span><i data-lucide="chevron-down"></i>
    </button>
    <ul class="composer-reasoning-list" data-composer-reasoning-list role="listbox" aria-label="选择模型思考强度" ${composerReasoningOpen ? '' : 'hidden'}>${composerReasoningOptionsHtml()}</ul>
  </div>`;
};

const syncComposerReasoningPicker = (): void => {
  const root = app?.querySelector<HTMLElement>('[data-composer-reasoning]');
  if (!root) return;
  const button = root.querySelector<HTMLButtonElement>('.composer-reasoning-button');
  const list = root.querySelector<HTMLElement>('[data-composer-reasoning-list]');
  if (!button || !list) return;
  const current = currentComposerReasoningEffort();
  button.classList.toggle('is-explicit', current !== 'auto');
  button.setAttribute('aria-expanded', composerReasoningOpen ? 'true' : 'false');
  button.title = `模型思考强度：${reasoningEffortLabel(current)}`;
  const label = button.querySelector<HTMLElement>('[data-composer-reasoning-label]');
  if (label) label.textContent = `思考: ${reasoningEffortShortLabel(current)}`;
  list.hidden = !composerReasoningOpen;
  const options = composerReasoningOptionsHtml();
  if (list.innerHTML !== options) list.innerHTML = options;
};

const selectComposerReasoningEffort = (value: string): void => {
  const effort = normalizeReasoningEffort(value);
  if (!effort) {
    composerReasoningOpen = false;
    syncComposerReasoningPicker();
    return;
  }
  const session = sessionController.selected();
  const threadId = viewedComposerThreadId();
  const modelId = currentComposerModelId();
  const modelKey = normalizeReasoningModelId(modelId);
  if (session && modelKey && composerChoiceBindsSession(session.threadId || session.currentRunThreadId, historyView?.threadId)) {
    session.composerReasoningEfforts = {
      ...(session.composerReasoningEfforts ?? {}),
      [modelKey]: effort
    };
  }
  rememberTaskComposerReasoningEffort(threadId, modelId, effort);
  composerReasoningOpen = false;
  syncComposerReasoningPicker();
};

// The workbench keeps its shell while a task is on screen, so render() does not
// rebuild the composer. Open, close, and label changes have to land on this node.
const syncComposerModelPicker = (): void => {
  const root = app?.querySelector<HTMLElement>('[data-composer-model]');
  if (!root) return;
  const button = root.querySelector<HTMLButtonElement>('.composer-model-button');
  const list = root.querySelector<HTMLElement>('[data-composer-model-list]');
  if (!button || !list) return;
  const current = currentComposerModelId();
  const provider = model.runtime.model?.provider ?? '';
  button.disabled = !desktopBridge.isNative();
  button.setAttribute('aria-expanded', composerModelOpen ? 'true' : 'false');
  button.title = provider && current ? `${provider} · ${current}` : (current || '选择这个任务使用的模型');
  const label = button.querySelector<HTMLElement>('[data-composer-model-label]');
  if (label) label.textContent = current || '选择模型';
  list.hidden = !composerModelOpen;
  const options = composerModelOptionsHtml();
  if (list.innerHTML !== options) list.innerHTML = options;
  root.querySelector('.composer-model-error')?.remove();
  syncComposerReasoningPicker();
};

const selectComposerModel = (modelId: string): void => {
  const id = modelId.trim();
  if (!desktopBridge.isNative() || !id || id === currentComposerModelId()) {
    composerModelOpen = false;
    syncComposerModelPicker();
    return;
  }
  const session = sessionController.selected();
  const threadId = viewedComposerThreadId();
  if (session && composerChoiceBindsSession(session.threadId || session.currentRunThreadId, historyView?.threadId)) {
    session.composerModelId = id;
  }
  rememberTaskComposerModel(threadId, id);
  composerModelOpen = false;
  syncComposerModelPicker();
};

type SessionModelStats = {
  calls: number;
  steps: number;
  inputTokens: number;
  cacheReportedCalls: number;
  cacheEligibleInputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  latencyMs: number;
  generationMs: number;
  ttftMs: number;
  ttftSamples: number;
  toolLatencyMs: number;
  usageReportedCalls: number;
  latestInputTokens?: number;
  contextLimitTokens?: number;
  latestSystemChars?: number;
  latestToolsChars?: number;
  latestMessageChars?: number;
  directSteps: number;
  directLatencyMs: number;
  subagentSteps: number;
};
type SessionStatsPanel = '' | 'session' | 'tokens' | 'context';
const sessionModelStats = new Map<string, SessionModelStats>();
const sessionToolStarts = new Map<string, Map<string, number>>();
const sessionSeenInvocationIds = new Map<string, Set<string>>();
const sessionSubagentSteps = new Map<string, Map<string, number>>();
const runExecutionLabels = new Map<string, string>();
let sessionUsageRevision = 0;
let sessionStatsPanel: SessionStatsPanel = '';
const emptySessionStats = (): SessionModelStats => ({
  calls: 0, steps: 0, inputTokens: 0, cacheReportedCalls: 0, cacheEligibleInputTokens: 0, cachedInputTokens: 0,
  outputTokens: 0, latencyMs: 0, generationMs: 0, ttftMs: 0, ttftSamples: 0, toolLatencyMs: 0, usageReportedCalls: 0,
  directSteps: 0, directLatencyMs: 0, subagentSteps: 0
});
const finiteCount = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : undefined;
const mergeSessionStats = (left: SessionModelStats, right: SessionModelStats): SessionModelStats => ({
  calls: left.calls + right.calls,
  steps: left.steps + right.steps,
  inputTokens: left.inputTokens + right.inputTokens,
  cacheReportedCalls: left.cacheReportedCalls + right.cacheReportedCalls,
  cacheEligibleInputTokens: left.cacheEligibleInputTokens + right.cacheEligibleInputTokens,
  cachedInputTokens: left.cachedInputTokens + right.cachedInputTokens,
  outputTokens: left.outputTokens + right.outputTokens,
  latencyMs: left.latencyMs + right.latencyMs,
  generationMs: left.generationMs + right.generationMs,
  ttftMs: left.ttftMs + right.ttftMs,
  ttftSamples: left.ttftSamples + right.ttftSamples,
  toolLatencyMs: left.toolLatencyMs + right.toolLatencyMs,
  usageReportedCalls: left.usageReportedCalls + right.usageReportedCalls,
  latestInputTokens: right.latestInputTokens ?? left.latestInputTokens,
  contextLimitTokens: right.contextLimitTokens ?? left.contextLimitTokens,
  latestSystemChars: right.latestSystemChars ?? left.latestSystemChars,
  latestToolsChars: right.latestToolsChars ?? left.latestToolsChars,
  latestMessageChars: right.latestMessageChars ?? left.latestMessageChars,
  directSteps: left.directSteps + right.directSteps,
  directLatencyMs: left.directLatencyMs + right.directLatencyMs,
  subagentSteps: left.subagentSteps + right.subagentSteps
});
const sessionUsageKeyFor = (ownerId: string): string => {
  const threadId = model.activeThreadId || currentRunThreadId;
  return threadId ? `thread:${threadId}` : `session:${ownerId}`;
};
const sessionUsageKey = (): string => sessionUsageKeyFor(sessionController.selectedId);
const formatTokenCount = (value: number): string => {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return value.toLocaleString('zh-CN');
};
const formatDuration = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}分${seconds}秒` : `${seconds}秒`;
};
const touchSessionUsage = (ownerId: string): void => {
  sessionUsageRevision += 1;
  if (ownerId === sessionController.selectedId) refreshComposerCache();
};
const addSessionModelUsage = (key: string, payload: Record<string, unknown>): void => {
  const invocationId = typeof payload.invocationId === 'string' ? payload.invocationId.trim() : '';
  if (invocationId) {
    let seen = sessionSeenInvocationIds.get(key);
    if (!seen) {
      seen = new Set<string>();
      sessionSeenInvocationIds.set(key, seen);
    }
    if (seen.has(invocationId)) return;
    if (seen.size >= 2000) seen.clear();
    seen.add(invocationId);
  }
  const inputTokens = finiteCount(payload.inputTokens);
  const outputTokens = finiteCount(payload.outputTokens);
  const cachedInputTokens = finiteCount(payload.cachedInputTokens);
  const latencyMs = finiteCount(payload.latencyMs);
  const ttftMs = finiteCount(payload.ttftMs);
  const usageReported = inputTokens !== undefined || outputTokens !== undefined;
  const current = sessionModelStats.get(key) ?? emptySessionStats();
  const next: SessionModelStats = {
    ...current,
    calls: current.calls + 1,
    usageReportedCalls: current.usageReportedCalls + (usageReported ? 1 : 0),
    inputTokens: current.inputTokens + (inputTokens ?? 0),
    outputTokens: current.outputTokens + (outputTokens ?? 0),
    latencyMs: current.latencyMs + (latencyMs ?? 0),
    latestInputTokens: inputTokens ?? current.latestInputTokens,
    contextLimitTokens: finiteCount(payload.contextLimitTokens) ?? current.contextLimitTokens,
    latestSystemChars: finiteCount(payload.systemChars) ?? current.latestSystemChars,
    latestToolsChars: finiteCount(payload.toolsChars) ?? current.latestToolsChars,
    latestMessageChars: finiteCount(payload.messageChars) ?? current.latestMessageChars
  };
  if (latencyMs !== undefined && outputTokens !== undefined && outputTokens > 0) {
    const generation = ttftMs !== undefined && ttftMs < latencyMs ? latencyMs - ttftMs : latencyMs;
    next.generationMs += generation;
  }
  if (ttftMs !== undefined) {
    next.ttftMs += ttftMs;
    next.ttftSamples += 1;
  }
  if (payload.cacheReported === true && inputTokens !== undefined && cachedInputTokens !== undefined) {
    next.cacheReportedCalls += 1;
    next.cacheEligibleInputTokens += inputTokens;
    next.cachedInputTokens += Math.min(cachedInputTokens, inputTokens);
  }
  sessionModelStats.set(key, next);
};
const rekeySessionUsage = (fromKey: string, toKey: string): void => {
  if (fromKey === toKey) return;
  const from = sessionModelStats.get(fromKey);
  const starts = sessionToolStarts.get(fromKey);
  const seen = sessionSeenInvocationIds.get(fromKey);
  const subSteps = sessionSubagentSteps.get(fromKey);
  if (!from && !starts && !seen && !subSteps) return;
  if (from) {
    const to = sessionModelStats.get(toKey);
    sessionModelStats.set(toKey, to ? mergeSessionStats(to, from) : from);
    sessionModelStats.delete(fromKey);
  }
  if (starts) {
    const dest = sessionToolStarts.get(toKey) ?? new Map<string, number>();
    for (const [id, at] of starts) dest.set(id, at);
    sessionToolStarts.set(toKey, dest);
    sessionToolStarts.delete(fromKey);
  }
  if (seen) {
    const dest = sessionSeenInvocationIds.get(toKey) ?? new Set<string>();
    for (const id of seen) dest.add(id);
    sessionSeenInvocationIds.set(toKey, dest);
    sessionSeenInvocationIds.delete(fromKey);
  }
  if (subSteps) {
    const dest = sessionSubagentSteps.get(toKey) ?? new Map<string, number>();
    for (const [agentId, count] of subSteps) {
      dest.set(agentId, Math.max(dest.get(agentId) ?? 0, count));
    }
    sessionSubagentSteps.set(toKey, dest);
    sessionSubagentSteps.delete(fromKey);
  }
};
const noteSubagentToolProgress = (key: string, agentId: string, toolCallsCount: number): void => {
  if (!agentId || !Number.isFinite(toolCallsCount) || toolCallsCount < 0) return;
  const byAgent = sessionSubagentSteps.get(key) ?? new Map<string, number>();
  const nextCount = Math.max(byAgent.get(agentId) ?? 0, Math.trunc(toolCallsCount));
  if (byAgent.get(agentId) === nextCount) return;
  byAgent.set(agentId, nextCount);
  sessionSubagentSteps.set(key, byAgent);
  let totalSubSteps = 0;
  for (const count of byAgent.values()) totalSubSteps += count;
  const current = sessionModelStats.get(key) ?? emptySessionStats();
  sessionModelStats.set(key, { ...current, subagentSteps: totalSubSteps });
};
const noteSessionTool = (
  key: string,
  kind: string,
  callId: string,
  atMs: number,
  options: { durationMs?: number; direct?: boolean } = {}
): void => {
  const starts = sessionToolStarts.get(key) ?? new Map<string, number>();
  sessionToolStarts.set(key, starts);
  if (kind === 'tool.call_requested') {
    if (callId) starts.set(callId, atMs);
    return;
  }
  const current = sessionModelStats.get(key) ?? emptySessionStats();
  const started = callId ? starts.get(callId) : undefined;
  if (callId) starts.delete(callId);
  const elapsed = typeof options.durationMs === 'number' && Number.isFinite(options.durationMs) && options.durationMs >= 0
    ? Math.round(options.durationMs)
    : (started !== undefined ? Math.max(0, atMs - started) : 0);
  const isDirect = options.direct === true || callId === 'project-executable-build';
  sessionModelStats.set(key, {
    ...current,
    steps: current.steps + 1,
    toolLatencyMs: current.toolLatencyMs + elapsed,
    directSteps: current.directSteps + (isDirect ? 1 : 0),
    directLatencyMs: current.directLatencyMs + (isDirect ? elapsed : 0)
  });
};
const hydrateDirectThreadStats = (threadId: string, events: RuntimeEvent[]): void => {
  if (!threadId || !events.length) return;
  const key = `thread:${threadId}`;
  const existing = sessionModelStats.get(key);
  if (existing && (existing.calls > 0 || existing.directSteps > 0)) return;
  const fastPathRuns = new Set<string>();
  const requestStartByRun = new Map<string, number>();
  let directSteps = 0;
  let directLatencyMs = 0;
  for (const event of events) {
    const payload = unwrapHistoryEventPayload(event);
    const kind = typeof payload.persistedKind === 'string' ? payload.persistedKind : event.kind;
    if (kind === 'ToolCallRequested' && payload.id === 'project-executable-build') {
      fastPathRuns.add(event.runId);
      if (!requestStartByRun.has(event.runId) && Number.isFinite(event.emittedAtMs)) {
        requestStartByRun.set(event.runId, event.emittedAtMs);
      }
    } else if (kind === 'TaskRunCompleted' && (payload.executionSource === 'project-manifest' || payload.model === 'project-manifest')) {
      fastPathRuns.add(event.runId);
      if (typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs > 0 && directLatencyMs === 0) {
        directLatencyMs += Math.round(payload.durationMs);
      }
    }
  }
  if (fastPathRuns.size === 0) return;
  for (const event of events) {
    if (!fastPathRuns.has(event.runId)) continue;
    const payload = unwrapHistoryEventPayload(event);
    const kind = typeof payload.persistedKind === 'string' ? payload.persistedKind : event.kind;
    if (kind === 'ToolInvocationCompleted') {
      directSteps += 1;
      const reportedMs = typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs >= 0
        ? Math.round(payload.durationMs)
        : undefined;
      if (reportedMs !== undefined) {
        directLatencyMs += reportedMs;
      } else {
        const started = requestStartByRun.get(event.runId);
        if (started !== undefined && Number.isFinite(event.emittedAtMs) && event.emittedAtMs >= started) {
          directLatencyMs += Math.round(event.emittedAtMs - started);
        }
      }
    }
  }
  if (directSteps === 0) directSteps = fastPathRuns.size;
  sessionModelStats.set(key, {
    ...(existing ?? emptySessionStats()),
    steps: Math.max(existing?.steps ?? 0, directSteps),
    toolLatencyMs: Math.max(existing?.toolLatencyMs ?? 0, directLatencyMs),
    directSteps,
    directLatencyMs
  });
  sessionUsageRevision += 1;
};
const sessionCacheRate = (stats: SessionModelStats | undefined): string =>
  stats && stats.cacheReportedCalls > 0 && stats.cacheEligibleInputTokens > 0
    ? `${((stats.cachedInputTokens / stats.cacheEligibleInputTokens) * 100).toFixed(1)}%`
    : '未知';
const sessionTokensPerSecond = (stats: SessionModelStats | undefined): number | undefined =>
  stats && stats.outputTokens > 0 && stats.generationMs > 0
    ? Math.round(stats.outputTokens / (stats.generationMs / 1000))
    : undefined;
const contextOccupancy = (used: number, limit: number): string => {
  const pct = used / limit * 100;
  if (!Number.isFinite(pct) || pct < 0) return '0%';
  if (pct >= 10) return `${Math.round(pct)}%`;
  if (pct >= 1) return `${pct.toFixed(1)}%`;
  return `${pct.toFixed(2)}%`;
};
const activeContextLimit = (stats: SessionModelStats | undefined): number | undefined => {
  if (stats?.contextLimitTokens) return stats.contextLimitTokens;
  const modelId = currentComposerModelId().trim();
  if (!modelId) return undefined;
  return resolveContextLimitTokens({
    modelId,
    limits: settingsConfig?.modelContextLimits
  }).tokens;
};
const contextShares = (stats: SessionModelStats | undefined): { system: number; tools: number; messages: number } | undefined => {
  const input = stats?.latestInputTokens;
  const system = stats?.latestSystemChars ?? 0;
  const tools = stats?.latestToolsChars ?? 0;
  const messages = stats?.latestMessageChars ?? 0;
  const total = system + tools + messages;
  if (input === undefined || input <= 0 || total <= 0) return undefined;
  const scale = (part: number): number => Math.round(input * part / total);
  return { system: scale(system), tools: scale(tools), messages: scale(messages) };
};
const statsRow = (label: string, value: string): string =>
  `<div class="session-stats-row"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
const renderSessionStatsPopover = (panel: SessionStatsPanel, stats: SessionModelStats | undefined): string => {
  if (!panel) return '';
  const isDirectOnly = Boolean(stats && stats.calls === 0 && stats.directSteps > 0);
  if (isDirectOnly && stats) {
    const directDuration = stats.directLatencyMs > 0
      ? `${(stats.directLatencyMs / 1000).toFixed(1)}s`
      : '已记录';
    if (panel === 'session') {
      return `<div class="session-stats-popover" role="dialog" aria-label="会话统计"><h3><i data-lucide="gauge"></i>本地直通执行</h3>${statsRow('执行方式', '项目清单直通（0 次模型调用）')}${statsRow('命令步骤', `${stats.directSteps.toLocaleString('zh-CN')} 步`)}${statsRow('命令耗时', directDuration)}<p class="session-stats-note">本次任务直接按工作区清单执行，未调用大语言模型，节省了模型耗时与 Token。</p></div>`;
    }
    if (panel === 'tokens') {
      return `<div class="session-stats-popover" role="dialog" aria-label="Token 用量"><h3><i data-lucide="database"></i>Token 用量<strong>0 tok</strong></h3>${statsRow('模型调用', '0 次（本地直通）')}${statsRow('Token 消耗', '免 Token 消耗')}<p class="session-stats-note">命中本地直通构建路径，未向模型服务发送请求。</p></div>`;
    }
    return `<div class="session-stats-popover" role="dialog" aria-label="上下文"><h3><i data-lucide="cpu"></i>上下文<strong>未占用</strong></h3>${statsRow('模型上下文', '0 tok')}<p class="session-stats-note">本地直通执行不占用对话上下文窗口。</p></div>`;
  }
  const rate = sessionCacheRate(stats);
  const speed = sessionTokensPerSecond(stats);
  const totalTokens = (stats?.inputTokens ?? 0) + (stats?.outputTokens ?? 0);
  const uncached = Math.max(0, (stats?.cacheEligibleInputTokens ?? 0) - (stats?.cachedInputTokens ?? 0));
  if (panel === 'session') {
    const ttft = stats && stats.ttftSamples > 0 ? formatDuration(stats.ttftMs / stats.ttftSamples) : '未知';
    const toolBreakdown = collectSessionToolBreakdown(model.timeline);
    const toolRows = toolBreakdown.length > 0
      ? `<div class="session-stats-section-title">工具步骤分布</div>${toolBreakdown.map((entry) => statsRow(
          toolDisplayLabel(entry.toolName),
          entry.failedCount > 0 ? `${entry.count} 次（失败 ${entry.failedCount}）` : `${entry.count} 次`
        )).join('')}`
      : '';
    return `<div class="session-stats-popover" role="dialog" aria-label="会话统计"><h3><i data-lucide="gauge"></i>会话统计</h3>${statsRow('模型用时', stats && stats.calls > 0 ? formatDuration(stats.latencyMs) : '未知')}${statsRow('工具调用用时', stats && stats.steps > 0 ? formatDuration(stats.toolLatencyMs) : '未知')}${(stats?.subagentSteps ?? 0) > 0 ? statsRow('子Agent工具步骤', `${stats!.subagentSteps.toLocaleString('zh-CN')} 步`) : ''}${statsRow('首 token 平均（TTFT）', ttft)}${statsRow('输出速度（TPS）', speed === undefined ? '未知' : `${speed.toLocaleString('zh-CN')} tok/s`)}${toolRows}</div>`;
  }
  if (panel === 'tokens') {
    const tokenHeading = !stats || stats.calls === 0
      ? '未知'
      : stats.usageReportedCalls === 0 ? '用量未返回' : `${totalTokens.toLocaleString('zh-CN')} tok`;
    return `<div class="session-stats-popover" role="dialog" aria-label="Token 用量"><h3><i data-lucide="database"></i>Token 用量<strong>${tokenHeading}</strong></h3>${statsRow('缓存命中', rate)}${statsRow('未缓存输入', stats && stats.cacheReportedCalls > 0 ? `${uncached.toLocaleString('zh-CN')} tok` : '未知')}${statsRow('缓存读取', stats && stats.cacheReportedCalls > 0 ? `${(stats.cachedInputTokens).toLocaleString('zh-CN')} tok` : '未知')}${statsRow('输出', stats && stats.usageReportedCalls > 0 ? `${stats.outputTokens.toLocaleString('zh-CN')} tok` : '未知')}</div>`;
  }
  const shares = contextShares(stats);
  const used = stats?.latestInputTokens;
  const limit = activeContextLimit(stats);
  const occupancy = used !== undefined && limit ? contextOccupancy(used, limit) : undefined;
  const systemChars = stats?.latestSystemChars ?? 0;
  const toolsChars = stats?.latestToolsChars ?? 0;
  const messageChars = stats?.latestMessageChars ?? 0;
  const promptChars = systemChars + toolsChars + messageChars;
  const segmentWidth = (part: number): string => {
    const denom = limit && limit > 0 ? limit : used;
    if (!denom) return '0%';
    return `${Math.min(100, Math.round(part / denom * 100))}%`;
  };
  const bar = shares && used
    ? `<div class="session-stats-bar" aria-hidden="true"><i style="width:${segmentWidth(shares.system)}"></i><i style="width:${segmentWidth(shares.tools)}"></i><i style="width:${segmentWidth(shares.messages)}"></i></div>`
    : '';
  const heading = used !== undefined && limit
    ? `${formatTokenCount(used)} / ${formatTokenCount(limit)}`
    : used !== undefined
      ? `${formatTokenCount(used)} tok`
      : promptChars > 0 ? `约 ${formatTokenCount(promptChars)} 字符` : '未知';
  const limitNote = limit
    ? `<p class="session-stats-note">上限 ${formatTokenCount(limit)} tok${occupancy ? `，占用 ${occupancy}` : ''}。接近上限时会压缩较早的工具记录。</p>`
    : '<p class="session-stats-note">分段按字符比例分摊到服务商返回的输入令牌。</p>';
  const body = shares
    ? `${occupancy && limit && used !== undefined ? statsRow('占用', `${formatTokenCount(used)} / ${formatTokenCount(limit)} · ${occupancy}`) : ''}${statsRow('系统提示词', `约 ${formatTokenCount(shares.system)}`)}${statsRow('工具定义', `约 ${formatTokenCount(shares.tools)}`)}${statsRow('对话消息', `约 ${formatTokenCount(shares.messages)}`)}${limitNote}`
    : promptChars > 0
      ? `${statsRow('系统提示词', `${formatTokenCount(systemChars)} 字符`)}${statsRow('工具定义', `${formatTokenCount(toolsChars)} 字符`)}${statsRow('对话消息', `${formatTokenCount(messageChars)} 字符`)}${limit ? limitNote : '<p class="session-stats-note">这次请求没有返回令牌用量，所以按字符显示最近一次输入。</p>'}`
      : statsRow('构成', '这次调用没有可分摊的提示词长度');
  return `<div class="session-stats-popover" role="dialog" aria-label="上下文"><h3><i data-lucide="cpu"></i>上下文<strong>${heading}</strong></h3><p class="session-stats-note">最近一次输入。</p>${bar}${body}</div>`;
};
const renderComposerCache = (): string => {
  const stats = sessionModelStats.get(sessionUsageKey());
  const calls = stats?.calls ?? 0;
  const steps = stats?.steps ?? 0;
  const totalSteps = steps + (stats?.subagentSteps ?? 0);
  const directSteps = stats?.directSteps ?? 0;
  const chip = (panel: SessionStatsPanel, icon: string, text: string): string =>
    `<button class="cache-chip ${sessionStatsPanel === panel ? 'active' : ''}" type="button" data-action="toggle-session-stats" data-stats-panel="${panel}" aria-expanded="${sessionStatsPanel === panel}"><i data-lucide="${icon}"></i><span>${text}</span></button>`;
  if (calls === 0 && directSteps > 0) {
    const directDuration = (stats?.directLatencyMs ?? 0) > 0
      ? `耗时 ${((stats?.directLatencyMs ?? 0) / 1000).toFixed(1)}s`
      : `${directSteps.toLocaleString('zh-CN')} 步`;
    return `${renderSessionStatsPopover(sessionStatsPanel, stats)}<div class="composer-cache-bar">${chip('session', 'gauge', `直通执行 · ${directDuration}`)}${chip('tokens', 'database', '0 模型调用 · 免 Token 消耗')}${chip('context', 'cpu', '上下文 未占用')}</div>`;
  }
  const speed = sessionTokensPerSecond(stats);
  const totalTokens = (stats?.inputTokens ?? 0) + (stats?.outputTokens ?? 0);
  const rate = sessionCacheRate(stats);
  const promptChars = (stats?.latestSystemChars ?? 0) + (stats?.latestToolsChars ?? 0) + (stats?.latestMessageChars ?? 0);
  const limit = activeContextLimit(stats);
  const context = stats?.latestInputTokens !== undefined && limit
    ? `上下文 ${formatTokenCount(stats.latestInputTokens)} / ${formatTokenCount(limit)}`
    : stats?.latestInputTokens !== undefined
      ? `上下文 ${formatTokenCount(stats.latestInputTokens)} tok`
      : promptChars > 0 ? `上下文 约 ${formatTokenCount(promptChars)} 字符` : '上下文 —';
  const sessionLabel = calls === 0 && totalSteps === 0
    ? '0 轮'
    : `${calls.toLocaleString('zh-CN')} 轮${totalSteps > 0 ? ` ${totalSteps.toLocaleString('zh-CN')} 步` : ''}`;
  const speedLabel = speed === undefined ? '— tok/s' : `${speed.toLocaleString('zh-CN')} tok/s`;
  const tokenLabel = calls === 0
    ? '— tok'
    : (stats?.usageReportedCalls ?? 0) === 0 ? '用量未返回' : `${formatTokenCount(totalTokens)} tok`;
  return `${renderSessionStatsPopover(sessionStatsPanel, stats)}<div class="composer-cache-bar">${chip('session', 'gauge', `${sessionLabel} · ${speedLabel}`)}${chip('tokens', 'database', `${tokenLabel} · 缓存命中率 ${rate}`)}${chip('context', 'cpu', context)}</div>`;
};
const refreshComposerCache = (): void => {
  patchLiveRegion(app.querySelector('[data-model-cache="composer"]'), [sessionUsageRevision, sessionStatsPanel, model.activeThreadId, currentRunThreadId, currentComposerModelId(), settingsConfig?.model], renderComposerCache);
};

const renderSupportBundle = (): string => {
  const bundle = model.supportBundle;
  if (!bundle) return '';
  const scan = bundle.privacy.scan;
  const counts = Object.entries(bundle.stores)
    .map(([key, value]) => `${({ events: '事件记录', threads: '对话', memories: '记忆', decisions: '决策', feedback: '反馈', plugins: '插件', evolution: '演进候选', dreams: '整理记录', trajectories: '执行轨迹' } as Record<string, string>)[key] ?? key}：${typeof value.count === 'number' ? value.count : '未统计'}`);
  // Egress is reported per candidate because one logical fanout can send one
  // prompt per candidate to a different provider.
  const egress = model.modelEgress;
  const usage = model.modelUsage;
  const cacheRate = usage?.status === 'REPORTED' && usage.cacheHitRate !== null
    ? `${(usage.cacheHitRate * 100).toFixed(1)}%`
    : '未知';
  const cacheCoverage = usage?.cacheCoverage !== null && usage?.cacheCoverage !== undefined
    ? `${(usage.cacheCoverage * 100).toFixed(1)}%`
    : '未知';
  const cachedTokens = usage?.status === 'REPORTED' ? String(usage.cachedInputTokens) : '未知';
  const uncachedTokens = usage?.status === 'REPORTED' ? String(usage.uncachedInputTokens) : '未知';
  const egressCandidates = Object.entries(egress?.byCandidate ?? {})
    .map(([candidateId, bucket]) => `${candidateId} · ${bucket.calls} 次 · 预估成本 ${bucket.expectedCost ?? '未知'}（已知 ${bucket.expectedCostKnown}/${bucket.calls}） · 实际成本 ${bucket.actualCost ?? '未知'}（已知 ${bucket.actualCostKnown}/${bucket.calls}） · 失败 ${bucket.failures}`);
  return `
    <section class="context-section support-bundle-section" aria-label="诊断导出">
      <div class="section-heading">
        <div><span class="section-kicker">诊断导出</span><h3>诊断导出就绪度</h3></div>
        <span class="governance-state governance-state-${scan.ok ? 'active' : 'failed'}">${scan.ok ? '脱敏检查通过' : '脱敏检查失败'}</span>
      </div>
      <div class="runtime-line" data-support-bundle-scan="${scan.ok ? 'pass' : 'fail'}"><i data-lucide="shield-check"></i><span>隐私扫描 ${scan.ok ? '通过' : '失败'} · ${scan.violations.length} 个违规</span></div>
      ${panelPurpose('诊断包用于排查问题。先查看脱敏检查结果，再前往设置与诊断选择导出范围。调用统计用于了解模型使用情况。')}
      <button class="governance-button" data-action="navigate" data-page="diagnostics">打开诊断与导出</button>
      ${panelDetails('support-technical', '查看导出命令与数据来源', `      <div class="runtime-line"><i data-lucide="history"></i><span>${escapeHtml(bundle.evidenceSource)}</span></div>
      <div class="runtime-line"><i data-lucide="terminal-square"></i><span>${escapeHtml(bundle.exportInvocation)}</span></div>
      <div class="decision-edge-list">${counts.map((line) => `<div class="runtime-line"><i data-lucide="file"></i><span>${escapeHtml(line)}</span></div>`).join('')}</div>
`)}
      ${egress === undefined ? '' : `<div class="runtime-line" data-model-egress="total"><i data-lucide="list-tree"></i><span>模型请求 ${escapeHtml(egress.recordCount)} 条 · 调用 ${escapeHtml(egress.totals.calls)} · 失败 ${escapeHtml(egress.totals.failures)} · 预估成本 ${escapeHtml(egress.totals.expectedCost ?? '未知')}（已知 ${escapeHtml(egress.totals.expectedCostKnown)}/${escapeHtml(egress.totals.calls)}） · 实际成本 ${escapeHtml(egress.totals.actualCost ?? '未知')}（已知 ${escapeHtml(egress.totals.actualCostKnown)}/${escapeHtml(egress.totals.calls)}）</span></div>
      <div class="decision-edge-list">${egressCandidates.map((line) => `<div class="runtime-line" data-model-egress="candidate"><i data-lucide="file"></i><span>${escapeHtml(line)}</span></div>`).join('')}</div>`}
      ${usage === undefined ? '' : `<div class="runtime-line" data-model-cache="summary"><i data-lucide="database"></i><span>提示缓存命中率 ${escapeHtml(cacheRate)} · 统计覆盖 ${escapeHtml(cacheCoverage)} · 输入 ${escapeHtml(usage.inputTokens)} 个令牌 · 命中 ${escapeHtml(cachedTokens)} · 未命中 ${escapeHtml(uncachedTokens)}</span></div>`}
    </section>`;
};

const dreamMaintenanceToggle = (stopLabel: string, startLabel: string): string => {
  const native = desktopBridge.isNative();
  const running = model.runtime.dreamMaintenance?.running === true;
  if (running) {
    return `<button class="governance-button governance-button-danger" data-action="stop-dream-maintenance">${stopLabel}</button>`;
  }
  const showStart = !native || dreamMaintenanceUserStopped || dreamMaintenanceAutoStartFailed
    || (dreamMaintenanceAutoStartAttempted && !dreamMaintenanceStarting);
  if (showStart) {
    return `<button class="governance-button" data-action="start-dream-maintenance" ${native ? '' : 'disabled'}>${startLabel}</button>`;
  }
  return '<span class="panel-note">打开后自动启用</span>';
};

const renderGovernance = (scope: 'memory' | 'maintenance'): string => {
  const memories = reviewableExperiences().slice().sort((left, right) => (right.updatedAtMs ?? 0) - (left.updatedAtMs ?? 0)).slice(0, 8);
  const dreams = (Array.isArray(model.dreamRuns) ? model.dreamRuns : []).slice().sort((left, right) => (right.startedAtMs ?? 0) - (left.startedAtMs ?? 0)).slice(0, 6);
  const plugins = model.plugins.slice().sort((left, right) => right.updatedAtMs - left.updatedAtMs).slice(0, 8);
  const pluginBlockedCode = pluginGovernanceBlockedCode();
  const proposals = model.evolutionProposals.slice().sort((left, right) => right.updatedAtMs - left.updatedAtMs).slice(0, 8);
  const native = desktopBridge.isNative();
  const maintenance = model.runtime.dreamMaintenance;
  const maintenanceRunning = maintenance?.running === true;
  const maintenanceState = maintenance ? governanceStateLabel(maintenance.state) : '未托管';
  const maintenanceDetail = maintenance?.lastErrorCode
    ? `最近一次整理出错：${maintenance.lastErrorCode}`
    : maintenanceRunning
      ? `已自动启用${maintenance?.cycleCount ? ` · 已完成 ${maintenance.cycleCount} 轮` : ''}`
      : dreamMaintenanceUserStopped
        ? '本轮已停止。需要时再开启；下次打开应用会再次自动启用。'
        : dreamMaintenanceAutoStartFailed
          ? '自动启用没有成功。可以再点一次启动。'
          : native
            ? '打开应用后自动整理，不用点按钮。有任务在跑时会等任务结束。'
            : '当前预览不能启动后台整理。';
  const memoryAction = (memory: DisplayMemory): string => renderExperienceActions(memory, 'panel');
  const evolutionAction = (proposal: typeof proposals[number]): string => {
    if (['PROPOSED', 'VALIDATING', 'SHADOW', 'QUARANTINED'].includes(proposal.status)) {
      return `<button class="governance-button governance-button-danger" data-action="evolution-action" data-operation="transition" data-state="REJECTED" data-proposal-id="${escapeHtml(proposal.proposalId)}">拒绝候选</button>`;
    }
    if (['CANARY', 'ACTIVE'].includes(proposal.status)) {
      return `<div class="governance-actions"><button class="governance-button" data-action="evolution-action" data-operation="monitor" data-proposal-id="${escapeHtml(proposal.proposalId)}">在线监测</button><button class="governance-button governance-button-danger" data-action="evolution-action" data-operation="rollback" data-proposal-id="${escapeHtml(proposal.proposalId)}">回滚</button></div>`;
    }
    return '';
  };
  // S2-10 requires the panel to show installed/active/rolled-back versions and
  // the quarantine reason, sourced from the persisted lifecycle snapshot.
  const pluginVersionCopy = (pluginId: string): string => {
    const summary = pluginVersionSummaries(model.pluginVersions, pluginVersionSnapshot).find((item) => item.pluginId === pluginId);
    if (!summary || summary.versions.length === 0) return '';
    const installed = summary.versions.slice().sort((left, right) => right.installedAtMs - left.installedAtMs);
    const detail = installed
      .map((item) => `${item.version} · ${governanceStateLabel(item.state)}${item.failureCode ? ` · ${item.failureCode}` : ''}`)
      .join(' | ');
    return `<span>活跃版本 ${escapeHtml(summary.activeVersion ?? '无')} · ${escapeHtml(detail)}</span>`;
  };
  // S2-10 requires the panel to show the declared permission set, the ceiling
  // that bounds it and the recorded evidence count next to the version row.
  const pluginGrantCopy = (plugin: RuntimePluginGovernanceRecord): string => {
    const contributions = (plugin.manifest as { contributions?: unknown } | undefined)?.contributions;
    const list = Array.isArray(contributions) ? contributions as Array<Record<string, unknown>> : [];
    const permissions = [...new Set(list.flatMap((contribution) => Array.isArray(contribution.permissions)
      ? (contribution.permissions as unknown[]).filter((value): value is string => typeof value === 'string')
      : []))].slice(0, 12);
    const ceilings = [...new Set(list
      .map((contribution) => contribution.permissionCeiling)
      .filter((value): value is string => typeof value === 'string'))];
    const digest = typeof plugin.packageDigest === 'string' ? plugin.packageDigest.slice(0, 15) : '';
    const evidence = Array.isArray(plugin.history) ? plugin.history.length : 0;
    const parts = [
      `权限 ${permissions.length ? permissions.join('、') : '无'}`,
      ceilings.length ? `上限 ${ceilings.join('/')}` : '',
      digest ? `摘要 ${digest}…` : '',
      `状态证据 ${evidence} 条`
    ].filter(Boolean);
    return `<span>${escapeHtml(parts.join(' · '))}</span>`;
  };
  const pluginQuarantineCopy = (plugin: typeof plugins[number]): string => {
    const summary = pluginVersionSummaries(model.pluginVersions, pluginVersionSnapshot).find((item) => item.pluginId === plugin.pluginId);
    if (!summary?.quarantineReason) return '';
    return `<span>隔离原因 ${escapeHtml(summary.quarantineReason)}</span>`;
  };
  const feedback = model.feedback.slice().sort((a, b) => (b.eventSequence ?? 0) - (a.eventSequence ?? 0)).slice(0, 8);
  const feedbackRows = feedback.map((item) => {
    const status = item.outcomeStatus ?? 'UNKNOWN';
    const source = item.sourceType === 'SYSTEM' ? '系统记录' : item.sourceType === 'USER' ? '用户反馈' : '来源类型未提供';
    const title = model.activeRun && item.runId === model.activeRun.runId ? model.activeRun.title : '任务结果记录';
    const event = model.timeline.find(event => event.runId === item.runId);
    return `<article class="governance-row panel-card">
      <div class="panel-card-heading"><strong>${escapeHtml(title)}</strong>${panelState(status, status === 'FAILED' ? '任务未完成' : statusDisplayLabel(status))}</div>
      <p class="panel-note">${escapeHtml(source)}${event ? ` · ${escapeHtml(panelDate(event.createdAtMs))}` : ''} · 用于评估任务完成情况。</p>
      ${panelDetails(`feedback:${item.feedbackId ?? item.eventId}`, '查看来源与记录', panelFields([
        ['记录来源', source], ['任务结果', statusDisplayLabel(status)], ['任务编号', item.runId], ['场景摘要编号', item.scenarioKey],
        ['模型与角色标识', item.candidateKey], ['反馈编号', item.feedbackId], ['事件编号', item.eventId]
      ]) + panelSources(item.runId, item.eventId ? [item.eventId] : []))}
    </article>`;
  }).join('');
  const memoryRows = memories.map(memory => {
    return `<article class="governance-row panel-card" data-memory-id="${escapeHtml(memory.memoryId)}">
      <div class="panel-card-heading"><strong>${escapeHtml(experienceTitle(memory))}</strong>${panelState(memory.status, experienceStatusLabel(memory))}</div>
        ${memoryExplanation(memory)}
        ${memoryReviewGuide(memory)}
      ${panelDetails(`memory:${memory.memoryId}`, '来源与保存信息（建议先打开核对）', panelFields([
        ['保存的原文', memory.statement], ['更新时间', panelDate(memory.updatedAtMs)], ['版本', memory.version], ['来源事件', memory.sourceEventIds],
        ['系统评分（不代表正确率）', memory.confidence],
        ['有效期', memory.expiresAtMs ? panelDate(memory.expiresAtMs) : '未设置'], ['敏感性', memory.sensitivity ? sensitivityDisplayLabel(memory.sensitivity) : '未提供'],
        ['替代的记忆', memory.supersedesMemoryId], ['冲突的记忆', memory.conflictsWithMemoryIds], ['记忆编号', memory.memoryId]
      ]) + panelSources(memory.runId, memory.sourceEventIds ?? []))}
      ${memoryAction(memory)}${panelActionNotice(`memory:${memory.memoryId}`)}
    </article>`;
  }).join('');
  const phaseLabel = (phase?: string): string => ({ ORIENT: '检查整理范围', GATHER: '收集历史记录', CONSOLIDATE: '合并重复内容', VERIFY: '核对候选记忆', REVIEW: '等待审核', PUBLISH: '提交候选', PRUNE: '清理过期记录', COMPLETE: '整理完成', ELIGIBILITY_CHECK: '检查启动条件' } as Record<string, string>)[phase ?? ''] ?? humanizeCode(phase, '等待开始');
  const dreamRows = dreams.map(dream => `<article class="governance-row panel-card">
    <div class="panel-card-heading"><strong>${escapeHtml(dream.projectId)}的记忆整理</strong>${panelState(dream.state)}</div>
    <p class="panel-note">${escapeHtml(phaseLabel(dream.phase))} · ${escapeHtml(panelDate(dream.startedAtMs))}${dream.candidateCount === undefined ? '' : ` · 生成 ${dream.candidateCount} 条候选`}</p>
    ${dream.errorCode ? `<p class="panel-next-step">${escapeHtml(reasonDisplayLabel(dream.errorCode))}</p>` : ''}
    ${panelDetails(`dream:${dream.runId}`, '查看整理详情', panelFields([['当前阶段', phaseLabel(dream.phase)], ['启动条件未满足原因', dream.gateReasons?.map(reasonDisplayLabel)], ['结束时间', dream.finishedAtMs ? panelDate(dream.finishedAtMs) : '尚未记录'], ['运行编号', dream.runId]]))}
  </article>`).join('');
  const pluginRows = plugins.map(plugin => {
    const name = typeof plugin.manifest.displayName === 'string' ? plugin.manifest.displayName : typeof plugin.manifest.name === 'string' ? plugin.manifest.name : plugin.pluginId;
    const description = typeof plugin.manifest.description === 'string' ? plugin.manifest.description : '此插件提供扩展能力；展开查看来源、权限和版本。';
    return `<article class="governance-row panel-card">
      <div class="panel-card-heading"><strong>${escapeHtml(name)}</strong>${panelState(plugin.state)}</div>
      <p class="panel-note">${escapeHtml(description)}</p><p class="panel-note">版本 ${escapeHtml(plugin.version)} · 来源 ${escapeHtml(plugin.source)}</p>
      ${pluginQuarantineCopy(plugin)}
      ${panelDetails(`plugin:${plugin.pluginId}`, '查看权限与版本详情', `<div class="governance-copy">${pluginVersionCopy(plugin.pluginId)}${pluginGrantCopy(plugin)}</div>` + panelFields([['插件编号', plugin.pluginId], ['安装包摘要', plugin.packageDigest], ['更新时间', panelDate(plugin.updatedAtMs)]]))}
      <div class="governance-actions"><button class="governance-button" data-action="plugin-action" data-operation="validate" data-plugin-id="${escapeHtml(plugin.pluginId)}">检查插件</button>${plugin.state === 'QUARANTINED' ? '' : `<button class="governance-button governance-button-danger" data-action="plugin-action" data-operation="transition" data-state="QUARANTINED" data-plugin-id="${escapeHtml(plugin.pluginId)}">隔离插件</button>`}</div>
      <p class="panel-note">检查插件会核对其有效性；隔离后将阻止使用。</p>${panelActionNotice(`plugin:${plugin.pluginId}`)}
    </article>`;
  }).join('');
  const proposalRows = proposals.map(proposal => {
    const route = proposal.route && typeof proposal.route === 'object' ? proposal.route as Record<string, unknown> : {};
    const title = proposal.candidateType === 'OUTCOME_DERIVED' || proposal.candidateId.startsWith('outcome-') ? '任务结果生成的改进候选' : '策略改进候选';
    const reports = model.evolutionReports.filter(report => report.proposalId === proposal.proposalId).sort((a, b) => b.evaluatedAtMs - a.evaluatedAtMs);
    const report = reports[0];
    const stage = (value: string): string => ({ OFFLINE_REPLAY: '历史任务回放', SHADOW: '观察评估', CANARY: '小范围试用', PROMOTION: '正式发布评估', ONLINE_MONITOR: '运行监测' } as Record<string, string>)[value] ?? humanizeCode(value);
    return `<article class="governance-row panel-card">
      <div class="panel-card-heading"><strong>${escapeHtml(title)}</strong>${panelState(proposal.status, proposal.status === 'PROPOSED' ? '待评估' : governanceStateLabel(proposal.status))}</div>
      <p class="panel-note">${escapeHtml(typeof proposal.taskClass === 'string' ? `${readableTaskClass(proposal.taskClass)}任务 · ` : '')}${escapeHtml(typeof route.model === 'string' ? `模型 ${route.model}` : '未提供具体改进说明')} · ${escapeHtml(panelDate(proposal.updatedAtMs))}</p>
      <p class="panel-next-step">${proposal.status === 'PROPOSED' ? '已记录候选，尚未发布。需要经过回放、观察和小范围试用评估。' : proposal.status === 'ACTIVE' ? '已启用，可检查近期效果或回滚。' : proposal.status === 'REJECTED' ? '已拒绝该候选。' : '查看评估详情，了解当前阶段和处理依据。'}</p>
      ${panelDetails(`evolution:${proposal.proposalId}`, '查看候选依据与评估', panelFields([
        ['服务商', route.provider], ['模型', route.model], ['来源结果编号', proposal.sourceOutcomeIds],
        ['最近评估阶段', report ? stage(report.stage) : '暂无评估报告'], ['评估时间', report ? panelDate(report.evaluatedAtMs) : undefined],
        ['评估说明', Array.isArray(report?.decision?.reasonCodes) ? report.decision.reasonCodes.map(String).map(reasonDisplayLabel) : undefined],
        ['候选编号', proposal.candidateId], ['提案编号', proposal.proposalId], ['报告编号', report?.reportId]
      ]))}
      <div class="governance-actions">${evolutionAction(proposal)}</div>${panelActionNotice(`evolution:${proposal.proposalId}`)}
    </article>`;
  }).join('');
  const control = model.evolutionControl;
  const group = (key: string, title: string, count: string, purpose: string, content: string): string => {
    if ((scope === 'memory') !== (key === 'memory')) return '';
    return scope === 'memory' ? panelPurpose(purpose) + content
      : contextGroup(`group:${key}`, title, purpose, content, count, 'governance-group purpose-group');
  };
  return `<section class="context-section governance-section" aria-label="${scope === 'memory' ? '可供后续任务使用的记忆' : '系统维护'}">
    <div class="section-heading"><div><h3>${scope === 'memory' ? '确认并启用后才供后续任务使用' : '维护 Agent 的扩展能力与记录'}</h3></div><button class="governance-button" data-action="refresh-governance">刷新记录</button></div>
    ${scope === 'maintenance' ? panelPurpose('供配置和维护应用的人使用。普通任务无需逐项处理这些记录。') : ''}
    ${governanceReadFailed ? '<p class="panel-error" role="alert">刷新失败，正在显示上次记录。请点击刷新后核对。</p>' : ''}
    ${memoryActionError ? '<p class="panel-error" role="alert">记忆操作未确认成功，请刷新记录后核对状态。</p>' : ''}
    ${governanceActionNotice ? `<p class="${governanceActionNotice.error ? 'panel-error' : 'panel-next-step'}" role="status">${escapeHtml(governanceActionNotice.text)}</p>` : ''}
    ${group('feedback', '回看任务完成情况', `${model.feedback.length} 条记录`, '查看任务成败及反馈，供评估 Agent 效果时参考。', `<p class="panel-note">这些是历史记录，不是等待你处理的任务。显示最近 ${feedback.length} 条，共 ${model.feedback.length} 条。</p>${feedbackRows || '<p class="empty-note">任务结束后，结果记录会显示在这里。</p>'}`)}

    ${group('memory', '技能与记忆', `${reviewableExperiences().length} 条`, '做法按所属项目记成技能，标题会写明是哪个项目；换个项目也成立的规则留在记忆里。临时命令两边都不收。', `<button class="governance-button" data-action="navigate" data-page="memory">查看技能与记忆</button><p class="panel-note">技能 ${experienceMemories().filter((item) => experiencePlacement(item) === 'skill').length} 条 · 记忆 ${experienceMemories().filter((item) => experiencePlacement(item) === 'memory').length} 条。</p>${memoryRows || '<p class="empty-note">暂时没有已生效的技能或记忆。</p>'}`)}
    ${scope === 'memory' ? renderMemoryActivityArchive('panel') : ''}
    ${group('dream', '从历史任务整理记忆', `${model.dreamRuns.length} 次`, '回看任务历史，去重并提炼记忆候选；整理完成后仍需审核候选。', `<div class="panel-card"><div class="panel-card-heading"><strong>自动整理</strong>${panelState(maintenance?.state ?? 'DISABLED', maintenanceState)}</div><p class="panel-note">${escapeHtml(maintenanceDetail)}</p><div class="governance-actions"><button class="governance-button governance-button-primary" data-action="run-dream" ${native ? '' : 'disabled'}>整理一次</button>${dreamMaintenanceToggle('暂停自动整理', '开启自动整理')}</div></div>${panelActionNotice('dream')}<p class="panel-note">最近 ${dreams.length} 次整理</p>${dreamRows}`)}
    ${group('plugins', '检查或停用插件', pluginBlockedCode ? '读取受阻' : `${model.plugins.length} 个`, '插件提供模型、工具等扩展能力。检查来源与权限后，再决定是否继续使用；异常插件可以隔离。', pluginBlockedCode
      ? `<div class="panel-card"><p class="panel-error" role="alert">插件治理审计记录校验未通过，冲突记录未用于本页插件状态或操作。历史记录已保留；插件执行仍受原有安全校验约束。（${escapeHtml(pluginBlockedCode)}）</p></div>`
      : (pluginRows || '<p class="empty-note">暂无插件记录。</p>'))}
    ${group('evolution', '评估 Agent 改进方案', `${model.evolutionProposals.length} 个候选`, '根据任务结果评估模型或策略的改进候选，逐步试用并监测效果。', `<div class="panel-card"><div class="panel-card-heading"><strong>是否允许自动评估改进方案</strong>${panelState(control ? control.enabled ? 'ACTIVE' : 'BLOCKED' : 'UNKNOWN', control ? control.enabled ? '流程开放' : '已暂停' : '尚未读取')}</div><p class="panel-note">${control ? control.enabled ? '允许进入评估流程；每个候选仍需分别通过发布条件。' : '新的评估和发布已暂停，已有候选仍可紧急回滚。' : '刷新记录后查看总闸状态。'}</p>${control?.reason ? `<p class="panel-note">原因：${escapeHtml(reasonDisplayLabel(control.reason))}</p>` : ''}</div><p class="panel-note">显示最近 ${proposals.length} 个候选，共 ${model.evolutionProposals.length} 个。</p>${proposalRows || '<p class="empty-note">暂无策略改进候选。</p>'}`)}
  </section>`;
};

// Settings 「模型与路由」: read-only view over the existing dashboard projection
// (decisions / modelEgress / modelUsage). Records for a run appear after the
// post-run refreshDashboard; the in-flight run is not shown.
// 「在设置中查看」 target: the live run when one is bound, otherwise the selected
// thread's own runtime run. Never another task's run (no recentRunIds fallback).
const selectedThreadRuntimeRunId = (): string | undefined =>
  (!historyView && activeRuntimeRunId) ? activeRuntimeRunId : threadRuntimeRunId(model.timeline, model.decisions);

const renderRoutingSettingsPanel = (): string => {
  const all = model.decisions ?? [];
  const recentRunIds = [...new Map(all.slice().sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0))
    .filter((node) => node.runId).map((node) => [node.runId!, node.updatedAtMs ?? 0])).keys()].slice(0, 8);
  const selectedRunId = routingSettingsRunId ?? (running ? undefined : activeRuntimeRunId) ?? recentRunIds[0];
  const pinMigrationNotice = pinNoticeSession.forRender(settingsSection === 'routing') ?? '';
  const pinNoticeHtml = pinMigrationNotice ? `<div class="settings-card routing-pin-notice" role="status" data-pin-migration-notice>${escapeHtml(pinMigrationNotice)}</div>` : '';
  const decisions = decisionsForRun(all, selectedRunId);
  const usage = model.modelUsage;
  const egress = model.modelEgress;
  const cacheRate = usage?.status === 'REPORTED' && usage.cacheHitRate !== null ? `${(usage.cacheHitRate * 100).toFixed(1)}%` : '未知';
  const cost = egress?.totals?.expectedCost ?? '未知';
  return `<section class="settings-group" id="settings-panel-routing" data-settings-panel="routing" aria-label="${escapeHtml(settingsSections.routing.title)}">
    <h3>${escapeHtml(settingsSections.routing.title)}</h3>
    ${pinNoticeHtml}
    <div class="settings-card">
      <div class="settings-field settings-field-readonly"><span>全局默认模型</span><output>${escapeHtml(settingsConfig?.model ?? model.runtime.model?.model ?? '未读取')}（在「模型配置」中修改；任务里另选的模型只属于该任务）</output></div>
      <div class="settings-field settings-field-readonly"><span>默认视觉模型</span><output>${escapeHtml(settingsConfig?.visionModel ? `${settingsConfig.visionModel}（主模型不支持视觉时自动切换，完成后切回主模型）` : '未配置（仅使用主模型）')}</output></div>
      <div class="settings-field settings-field-readonly" data-routing-metric="cache"><span>累计缓存命中率（全部任务）</span><output>${escapeHtml(cacheRate)}</output></div>
      <div class="settings-field settings-field-readonly" data-routing-metric="cost"><span>累计预估成本（全部任务）</span><output>${escapeHtml(String(cost))}</output></div>
      ${Object.entries(egress?.byPhase ?? {}).map(([phase, bucket]) => `<div class="settings-field settings-field-readonly" data-routing-phase="${escapeHtml(phase)}"><span>${escapeHtml(phaseDisplayLabel(phase))}（累计）</span><output>调用 ${escapeHtml(bucket.calls)} 次 · 失败 ${escapeHtml(bucket.failures)} 次 · 预估成本 ${escapeHtml(bucket.expectedCost ?? '未知')}</output></div>`).join('')}
    </div>
    ${recentRunIds.length === 0 ? '' : `<div class="settings-card routing-run-list">${recentRunIds.map((runId) => `<button type="button" class="secondary-button ${runId === selectedRunId ? 'active' : ''}" data-action="routing-select-run" data-run-id="${escapeHtml(runId)}">${escapeHtml(shortDigest(runId))}</button>`).join('')}</div>`}
    <div class="settings-card" data-routing-run="${escapeHtml(selectedRunId ?? '')}">
      ${!selectedRunId ? '<div class="empty-note">暂无路由记录。任务结束后刷新即可查看。</div>' : renderDecisionTrace(decisions)}
    </div>
    <p class="settings-hint">${escapeHtml(settingsSections.routing.description)} 执行中的任务在结束后才会出现在这里。</p>
  </section>`;
};

// One-line exec-flow notice for a run that could not route. 「查看原因」 is only
// enabled once the post-run dashboard read returned the SELECT_ROUTE record.
const renderRouteFailureNotice = (): string => {
  const notice = routeFailure;
  if (!notice || notice.threadId !== model.activeThreadId) return '';
  const linkReady = notice.linkable && hasRouteDecisionRecord(model.decisions, notice.runId);
  const link = notice.linkable
    ? `<button type="button" class="link-button" data-action="view-route-reason" data-run-id="${escapeHtml(notice.runId)}" ${linkReady ? '' : 'disabled aria-disabled="true" title="记录加载后可查看"'}>查看原因</button>`
    : '';
  return `<div class="route-failure-notice" role="status" data-route-failure="${notice.kind}"><i data-lucide="circle-alert"></i><span>${escapeHtml(notice.text)}</span>${link}</div>`;
};

const approvalReasonsHtml = (approval: ApprovalReadModel): string => {
  const reasons = approvalReasonLabels(approval.reasonCodes);
  return reasons.length
    ? `<div class="approval-reasons"><strong>需要单独确认的原因</strong><ul>${reasons.map((reason) => `<li>${escapeHtml(reason)}</li>`).join('')}</ul></div>`
    : '';
};

const renderApprovalPreviewBody = (approval: ApprovalReadModel, preview: { text: string; truncated: boolean; missing: boolean }, previewTitle: string): string => {
  const escapedTitle = escapeHtml(previewTitle);
  if (preview.missing) {
    return `<div class="approval-preview approval-preview-missing"><strong>${escapedTitle}</strong><pre>${escapeHtml(preview.text)}</pre></div>`;
  }
  const hasFileDiff = approval.filePreviewKind === 'DIFF' && typeof approval.filePreview === 'string';
  if (hasFileDiff) {
    const targetLine = `写入文件：${approval.path || '未提供路径'}`;
    const sizeLine = typeof approval.contentBytes === 'number' ? ` · ${approval.contentBytes} 字节` : '';
    const diffBody = approval.filePreview
      ? formatApprovalDiffHtml(approval.filePreview, escapeHtml)
      : escapeHtml('内容无变化');
    return `<details class="approval-preview approval-diff-preview" open><summary>${escapedTitle}${preview.truncated ? '（预览已截断）' : ''}</summary><div class="approval-diff-meta">${escapeHtml(targetLine + sizeLine)}</div><pre><code>${diffBody}</code></pre></details>`;
  }
  if (!isNetworkReview(approval) && typeof approval.commandPreview === 'string' && approval.commandPreview.trim() === preview.text.trim()) {
    const formatted = formatApprovalCommandDisplay(approval.commandPreview);
    if (formatted.commandLine) {
      const cwdBadge = formatted.cwd ? `<span class="approval-command-cwd">目录：${escapeHtml(formatted.cwd)}</span>` : '';
      return `<details class="approval-preview" open><summary>${escapedTitle}${preview.truncated ? '（预览已截断）' : ''}</summary>${cwdBadge}<pre class="approval-command-line"><code>$ ${escapeHtml(formatted.commandLine)}</code></pre><details class="approval-raw-argv"><summary>查看原始参数 (JSON)</summary><pre>${escapeHtml(formatted.rawJson)}</pre></details></details>`;
    }
  }
  return `<details class="approval-preview" open><summary>${escapedTitle}${preview.truncated ? '（预览已截断）' : ''}</summary><pre>${escapeHtml(preview.text)}</pre></details>`;
};

const renderApprovalCard = (approval: ApprovalReadModel): string => {
  const requested = approval.state === 'REQUESTED';
  const isDanger = approvalHasDetectedRisk(approval);
  const confirmingInline = requested && inlineApprovalConfirmation?.requestId === approval.requestId;
  const title = requested
    ? (isDanger ? '检测到风险，需确认操作' : '等待确认操作')
    : approvalCardTitle(approval);
  const subagentLabel = approval.subagentName || approval.subagentId;
  const subagentBadge = subagentLabel
    ? `<span class="approval-subagent-badge">子代理: ${escapeHtml(subagentLabel)}${approval.worktreeBranch ? ` · ${escapeHtml(approval.worktreeBranch)}` : ''}</span>`
    : '';
  const cancelled = approval.state === 'CANCELLED' ? ' approval-cancelled' : '';
  const toneClass = requested ? (isDanger ? ' approval-card-danger' : ' approval-card-review') : '';
  const preview = approvalPreviewText(approval);
  const previewTitle = approvalPreviewTitle(approval);
  const blocked = requested ? approvalReviewBlock(approval) : '';
  const approvalToolLabel = approval.toolName ? toolDisplayLabel(approval.toolName) : toolDisplayLabel(approval.capability);
  const networkApprovalUrl = isNetworkReview(approval) || Boolean(approval.host || approval.networkUrl)
    ? formatApprovalNetworkUrl(approval)
    : '';
  const showFilePath = Boolean(approval.path) && !networkApprovalUrl;
  const pending = pendingApprovalResolutions.has(approval.requestId);
  return `
    <article class="approval-card${toneClass}${cancelled}" data-approval-id="${escapeHtml(approval.requestId)}" role="alert" aria-live="assertive">
      <div class="approval-title"><i data-lucide="${isDanger ? 'triangle-alert' : 'circle-alert'}"></i><strong>${escapeHtml(title)}</strong>${subagentBadge}</div>
      ${approvalCellDetailsHtml(approval)}
      <div class="approval-detail"><strong>${escapeHtml(approvalToolLabel)}</strong>${approval.command ? ` · 命令：${escapeHtml(approval.command)}` : ''}${showFilePath ? ` · 路径：${escapeHtml(approval.path!)}` : ''}${approval.cwd ? ` · 工作目录：${escapeHtml(approval.cwd)}` : ''}${networkApprovalUrl ? ` · ${escapeHtml((approval.method ?? 'GET').toUpperCase())} ${escapeHtml(networkApprovalUrl)}` : ''}</div>
      ${renderApprovalPreviewBody(approval, preview, previewTitle)}
      ${approvalReasonsHtml(approval)}
      <div class="approval-meta">
        <span class="approval-risk approval-risk-${isDanger ? 'high' : 'medium'}">${escapeHtml(approvalRiskLabel(approval))}</span>
        ${approval.policyVersion ? `<span>策略 ${escapeHtml(approval.policyVersion)}</span>` : ''}
        ${approval.approvalExpiresAt ? `<span>有效至 ${escapeHtml(formatTime(approval.approvalExpiresAt))}</span>` : ''}
        <span>${approval.taskAllowGranted ? '已允许本任务常规操作 · ' : approval.alwaysAllowSaved ? '已保存始终允许 · ' : requested && (approval.canAlwaysAllow || approval.canAllowForTask) ? '' : '仅本次 · '}Windows 受限执行器</span>
      </div>
      ${panelDetails(`approval:${approval.requestId}`, '查看审批核对信息', panelPurpose('这些编号用于核对本次操作与授权是否对应。') + panelFields([['工作区快照摘要', approval.scope?.snapshotDigest], ['动作摘要', approval.requestDigest], ['审批编号', approval.requestId]]))}
      ${blocked ? `<p class="approval-preview-note">${escapeHtml(blocked)}</p>` : ''}
      ${approval.alwaysAllowSaved === false ? '<p class="approval-preview-note">始终允许保存失败，本次按单次批准处理。</p>' : ''}
      ${requested ? (confirmingInline ? `<div class="approval-inline-confirm" data-inline-approval-confirm="${escapeHtml(approval.requestId)}" role="group" aria-label="确认本次风险操作">
        <p class="approval-inline-confirm-warning"><i data-lucide="triangle-alert"></i><span>已检测到高危风险，请确认已核对上方完整预览与触发原因。授权仅用于本次请求。</span></p>
        <div class="approval-actions approval-confirmation-actions">
          <button type="button" class="secondary-button" data-confirmation="back" data-approval-id="${escapeHtml(approval.requestId)}">返回检查</button>
          <button type="button" class="secondary-button" data-confirmation="reject" data-approval-id="${escapeHtml(approval.requestId)}" ${pending ? 'disabled aria-busy="true"' : ''}>拒绝操作</button>
          <button type="button" class="primary-action approval-danger-confirm" data-confirmation="approve" data-approval-id="${escapeHtml(approval.requestId)}" ${pending || blocked ? 'disabled' : ''}>确认批准一次</button>
        </div>
      </div>` : `<div class="approval-actions">
        <button type="button" class="secondary-button" data-action="resolve-approval" data-approved="false" data-approval-id="${escapeHtml(approval.requestId)}" title="拒绝操作 (Alt+Backspace)" ${pending ? 'disabled aria-busy="true"' : ''}>拒绝操作</button>
        <button type="button" class="primary-action approval-approve" data-action="resolve-approval" data-approved="true" data-approval-id="${escapeHtml(approval.requestId)}" title="批准一次 (Alt+Enter)" ${pending ? 'disabled aria-busy="true"' : blocked ? 'disabled' : ''}>${pending ? '处理中…' : '批准一次'}</button>
        ${approval.canAllowForTask ? `<button type="button" class="secondary-button approval-allow-task" data-action="resolve-approval" data-approved="true" data-allow-for-task="true" data-approval-id="${escapeHtml(approval.requestId)}" ${pending || blocked ? 'disabled' : ''}>本任务允许</button>` : ''}
        ${approval.canAlwaysAllow ? `<button type="button" class="secondary-button" data-action="resolve-approval" data-approved="true" data-always-allow="true" data-approval-id="${escapeHtml(approval.requestId)}" ${pending || blocked ? 'disabled' : ''}>始终允许</button>` : ''}
        <button type="button" class="secondary-button" data-action="cancel-run">取消任务</button>
      </div>`) : ''}
    </article>`;
};

let inlineApprovalConfirmation: { requestId: string; digest?: string; runId?: string } | undefined;

const approvalBannerHtml = (): string => {
  if (activePage !== 'workbench' || transcriptStick) return '';
  const pending = model.approvals.find((item) => item.state === 'REQUESTED');
  if (!pending) return '';
  const label = pending.toolName ? toolDisplayLabel(pending.toolName) : toolDisplayLabel(pending.capability);
  const target = pending.command || pending.path || formatApprovalNetworkUrl(pending) || '';
  const isDanger = approvalRequiresSecondConfirmation(pending);
  const blocked = Boolean(approvalReviewBlock(pending));
  const pendingBusy = pendingApprovalResolutions.has(pending.requestId);
  const canQuickApprove = !isDanger && !blocked && !pendingBusy;
  return `<div class="approval-floating-banner${isDanger ? ' is-danger' : ''}" data-approval-floating-bar role="status" aria-live="polite">
    <span class="approval-floating-copy"><i data-lucide="${isDanger ? 'triangle-alert' : 'circle-alert'}"></i><strong>${escapeHtml(isDanger ? '待确认风险操作' : '待确认操作')}</strong><span>${escapeHtml(label)}${target ? ` · ${escapeHtml(target.slice(0, 48))}` : ''}</span></span>
    <span class="approval-floating-actions">
      <button type="button" class="secondary-button" data-action="scroll-to-approval" data-approval-id="${escapeHtml(pending.requestId)}">定位查看</button>
      ${canQuickApprove ? `<button type="button" class="primary-action" data-action="resolve-approval" data-approved="true" data-approval-id="${escapeHtml(pending.requestId)}">批准一次</button>` : ''}
    </span>
  </div>`;
};

const syncApprovalBanner = (): void => {
  const host = app.querySelector<HTMLElement>('[data-approval-banner-host]');
  if (!host) return;
  const pending = model.approvals.find((item) => item.state === 'REQUESTED');
  patchLiveRegion(host, [activePage, transcriptStick, pending?.requestId ?? '', pending?.state ?? '', pendingApprovalResolutions.has(pending?.requestId ?? '')], approvalBannerHtml);
};

const dispatchApproval = (
  requestId: string,
  approved: boolean,
  digest?: string,
  options: { alwaysAllow?: boolean; allowForTask?: boolean } = {}
): void => {
  const alwaysAllow = options.alwaysAllow === true;
  const allowForTask = options.allowForTask === true;
  update(expireRequestedApprovals(model));
  const current = model.approvals.find(item => item.requestId === requestId);
  if (current?.state !== 'REQUESTED' || current.requestDigest !== digest || pendingApprovalResolutions.has(requestId)) return;
  if (approved && approvalReviewBlock(current)) return;
  if (alwaysAllow && (!approved || !current.canAlwaysAllow)) return;
  if (allowForTask && (!approved || !current.canAllowForTask)) return;
  if (inlineApprovalConfirmation?.requestId === requestId) inlineApprovalConfirmation = undefined;
  const ownerSessionId = sessionController.selectedId;
  pendingApprovalResolutions.add(requestId);
  render();
  void desktopBridge.resolveRuntimeApproval(requestId, approved, digest,
    { sessionId: ownerSessionId, runId: activeRuntimeRunId, ...(alwaysAllow ? { alwaysAllow: true } : {}), ...(allowForTask ? { allowForTask: true } : {}) }).catch(error => {
    try {
      withSession(ownerSessionId, () => {
        pendingApprovalResolutions.delete(requestId);
        update(appendErrorTimelineItem(model, '审批回执', error));
      });
    } catch { /* session closed mid-flight */ }
    scheduleRender();
  });
};

const openInlineApprovalConfirmation = (approval: ApprovalReadModel): void => {
  if (approvalReviewBlock(approval) || pendingApprovalResolutions.has(approval.requestId)) return;
  inlineApprovalConfirmation = { requestId: approval.requestId, digest: approval.requestDigest, runId: model.activeRun?.runId };
  render();
  requestAnimationFrame(() => {
    const backBtn = app.querySelector<HTMLButtonElement>(
      `[data-live-region="approvals"] article[data-approval-id="${CSS.escape(approval.requestId)}"] [data-confirmation="back"]`
    ) ?? app.querySelector<HTMLButtonElement>(
      `article[data-approval-id="${CSS.escape(approval.requestId)}"] [data-confirmation="back"]`
    );
    backBtn?.focus();
  });
};

const closeInlineApprovalConfirmation = (requestId?: string): void => {
  const targetId = requestId ?? inlineApprovalConfirmation?.requestId;
  if (!targetId) return;
  inlineApprovalConfirmation = undefined;
  render();
  requestAnimationFrame(() => {
    const approveBtn = app.querySelector<HTMLButtonElement>(
      `[data-live-region="approvals"] article[data-approval-id="${CSS.escape(targetId)}"] [data-approved="true"]:not([data-always-allow]):not([data-allow-for-task])`
    ) ?? app.querySelector<HTMLButtonElement>(
      `article[data-approval-id="${CSS.escape(targetId)}"] [data-approved="true"]:not([data-always-allow]):not([data-allow-for-task])`
    );
    if (approveBtn && !approveBtn.disabled) approveBtn.focus();
  });
};

const NON_CONVERSATIONAL_TIMELINE_KINDS = new Set([
  'RoleContextsReconciled', 'DiagnosisRequested', 'RecoveryPhaseEntered',
  'RecoveryStarted', 'RecoveryCompleted', 'ExecutionStateReconciled',
  'ExecutionStateChanged', 'GitStateObserved', 'ThreadCheckpointCommitted',
  'ThreadCheckpointCleared', 'DecisionTraceEvent', 'FeedbackFactRecorded',
  'FeedbackSubmitted', 'FeedbackRevised', 'FeedbackRetracted',
  'ModelScenarioScoreProjected', 'BayesianAssessmentCreated',
  'MemoryProposalCommitted', 'MemoryStateChanged', 'RoleContextAllocated',
  'RoleContextStateChanged', 'PluginDiscovered', 'PluginStateChangeCommitted',
  'EvolutionProposalCommitted', 'EvolutionStateChanged', 'EvolutionOutcomeRecorded',
  'EvolutionEvaluationRecorded', 'ProfileEvidenceRecorded',
  'ProfileProjectionUpdated', 'ModelRegistryRecordCommitted',
  'ModelRegistryRecordUpdated', 'CreditBlameRecorded', 'ModelEgressRecorded',
  'DreamRunStarted', 'DreamPhaseCheckpointed', 'DreamRunFinished',
  'DreamRunReconciled', 'CandidateVerificationSample',
  'CandidateVerificationCompleted'
]);

const timelineTitleDisplay = (title: string): string => {
  const labels: Record<string, string> = {
    'ActionIntent': '动作请求',
    'PolicyLease 已签发': '已获得一次性授权',
    'PolicyLease 已领取': '执行器已领取授权',
    'PolicyLease 已消费': '一次性授权已使用',
    'PolicyLease 执行结果不确定': '执行结果暂时无法确认',
    '工具调用': '正在调用工具',
    '工具结果': '工具执行结果',
    '模型路由': '执行路线已确定',
    '角色上下文': '已准备角色上下文',
    '运行状态': '任务进度',
    '计划步骤': '计划进度',
    'Council 审议': '多方案审议',
    '验证结果': '结果核对',
    '任务失败': '任务未完成',
    '任务完成': '任务已完成'
  };
  return labels[title] ?? title;
};

const timelineBodyDisplay = (item: TimelineItem): string => {
  if (item.toolName) {
    const tool = toolDisplayLabel(item.toolName);
    if (item.status === 'STREAMING' || item.status === 'PENDING') {
      const target = item.networkTarget || item.commandText || '';
      const base = tool.startsWith('正在') ? tool : `正在${tool}`;
      return target ? `${base} · ${target}` : base;
    }
  }
  if (/^[A-Z][A-Z0-9_]+$/.test(item.body.trim())) return statusDisplayLabel(item.body);
  return item.body;
};

/** Exit code, structured failure summary, and command output printed under a failed process step. */
const processResultHtml = (item: TimelineItem, grouped = false): string => {
  if (item.failureClass === 'EXPECTED_MISS' && item.failureReasonCode === 'SEARCH_NO_MATCH' && !item.outputTail && !item.failureSummary) {
    return '';
  }
  const exitLabel = exitCodeLabelForToolEvent({ exitCode: item.exitCode });
  const exit = exitLabel ? `<div class="timeline-process-exit">${escapeHtml(exitLabel)}</div>` : '';
  const summary = item.failureSummary
    ? `<div class="timeline-process-summary">${escapeHtml(item.failureSummary)}</div>`
    : '';
  const hint = item.diagnosticHint
    ? `<div class="timeline-process-hint">${escapeHtml(item.diagnosticHint)}</div>`
    : '';
  const disclosure = processOutputDisclosure(item.outputTail, {
    hasSummary: Boolean(item.failureSummary),
    grouped
  });
  const output = item.outputTail
    ? disclosure.collapse
      ? `<details class="timeline-output-details" data-detail-key="out:${escapeHtml(item.itemId)}"><summary>${escapeHtml(disclosure.summaryLabel)}</summary><pre class="timeline-command timeline-output-tail"><code>${escapeHtml(item.outputTail)}</code></pre></details>`
      : `<div class="timeline-output-label">输出</div><pre class="timeline-command timeline-output-tail"><code>${escapeHtml(item.outputTail)}</code></pre>`
    : '';
  return exit || summary || hint || output ? `<div class="timeline-process-result">${exit}${summary}${hint}${output}</div>` : '';
};

const toolStepRowHtml = (item: TimelineItem, grouped: boolean): string => {
  const toolName = item.toolName ?? 'tool';
  const toolLabel = toolDisplayLabel(toolName, item.failureReasonCode);
  const isRunning = item.status === 'STREAMING' || item.status === 'PENDING';
  const awaitingApproval = isRunning && Boolean(item.awaitingApproval);
  const isSuccess = item.status === 'COMPLETE';
  const isFailed = item.status === 'ERROR';
  const isEvidenceDeferred = isFailed && item.failureReasonCode === 'TOOL_ACTION_REQUIRES_EVIDENCE';
  const isExpectedMiss = isFailed && !isEvidenceDeferred && item.failureClass === 'EXPECTED_MISS';

  if (!grouped && toolName === 'kernel.exec') {
    const targetInfo = toolStepTargetBadge(item);
    return `
        <article class="timeline-item timeline-tool-step timeline-tool-cell" data-status="${escapeHtml(item.status)}"${isEvidenceDeferred ? ' data-outcome="evidence-deferred"' : isExpectedMiss ? ' data-outcome="expected-miss"' : ''} data-item-id="${escapeHtml(item.itemId)}" data-tool-name="${escapeHtml(toolName)}">
          <div class="timeline-step-indicator">
            <i data-lucide="${isRunning ? 'loader-circle' : isSuccess ? 'check-circle-2' : isEvidenceDeferred || isExpectedMiss ? 'circle-alert' : isFailed ? 'x-circle' : timelineIcon(item)}" class="${isRunning ? 'spin' : ''}"></i>
          </div>
          <div class="timeline-step-content">
            ${sandboxBadgeHtml(item)}
            ${unknownJournalHtml(item)}
            ${cellExecTimelineHtml(item.rows)}
            <div class="timeline-step-header">
              <strong class="timeline-step-title">${awaitingApproval ? `等待批准 ${escapeHtml(toolLabel)}` : item.cellState === 'STARTED' ? escapeHtml(CELLS_RUNNING_LABEL) : item.cellState === 'UNKNOWN' ? escapeHtml(CELLS_UNKNOWN_TITLE) : item.cellState === 'RESET' ? escapeHtml(CELLS_RESET_TITLE) : `${isRunning ? '正在 ' : isSuccess ? '已完成 ' : isEvidenceDeferred ? '需补充信息 ' : isExpectedMiss ? '未命中 ' : isFailed ? '失败 ' : ''}${escapeHtml(toolLabel)}`}</strong>
              ${targetInfo ? `<code class="timeline-step-target">${escapeHtml(targetInfo)}</code>` : ''}
              <time>${formatTime(item.createdAtMs)}</time>
            </div>
            ${awaitingApproval ? '<div class="timeline-step-summary">等待你批准。请在审批卡片上选择「批准一次」或「拒绝操作」。</div>' : isFailed && item.body ? `<div class="timeline-step-summary ${isEvidenceDeferred ? 'timeline-step-deferred' : isExpectedMiss ? 'timeline-step-miss' : 'timeline-step-error'}">${escapeHtml(item.body)}</div>` : ''}
            <span class="timeline-body sr-only">${escapeHtml(item.body)}</span>
            ${processResultHtml(item)}
          </div>
        </article>`;
  }

  const targetInfo = toolStepTargetBadge(item);
  const outputMeta = toolStepOutputMeta(item);
  const stepIcon = awaitingApproval || isEvidenceDeferred
    ? 'circle-alert'
    : isRunning
      ? 'loader-circle'
      : isSuccess
        ? 'check-circle-2'
        : isExpectedMiss
          ? (item.failureReasonCode === 'SEARCH_NO_MATCH' ? 'search' : 'circle-alert')
          : isFailed
            ? 'x-circle'
            : timelineIcon(item);
  const titleText = awaitingApproval
    ? `等待批准 · ${toolLabel}`
    : isRunning
      ? (toolLabel.startsWith('正在') ? toolLabel : `正在${toolLabel}`)
      : isEvidenceDeferred
        ? `需补充信息 · ${toolLabel}`
        : isExpectedMiss
          ? `未命中 · ${toolLabel}`
          : isFailed
            ? `失败 · ${toolLabel}`
            : toolLabel;
  const showFullCommandToggle = Boolean(
    item.commandText && (item.commandText.includes('\n') || item.commandText.trim().length > 60)
  );
  const showFullNetworkTargetToggle = Boolean(
    !showFullCommandToggle && item.networkTarget && item.networkTarget.trim().length > 60
  );
  const tag = grouped ? 'div' : 'article';
  const rowClass = grouped ? 'timeline-tool-row' : 'timeline-item timeline-tool-step';
  const roleAttr = grouped ? ' role="listitem"' : '';
  const keyAttr = grouped ? ` data-key="${escapeHtml(item.itemId)}"` : '';
  const outcomeAttr = isEvidenceDeferred
    ? ' data-outcome="evidence-deferred"'
    : isExpectedMiss
      ? ' data-outcome="expected-miss"'
      : '';

  return `
        <${tag} class="${rowClass}"${roleAttr}${keyAttr} data-status="${escapeHtml(item.status)}"${outcomeAttr} data-item-id="${escapeHtml(item.itemId)}" data-tool-name="${escapeHtml(toolName)}">
          <div class="timeline-tool-line">
            <span class="timeline-step-indicator" aria-hidden="true">
              <i data-lucide="${stepIcon}" class="${isRunning && !awaitingApproval ? 'spin' : ''}"></i>
            </span>
            <span class="timeline-step-title">${escapeHtml(titleText)}</span>
            ${targetInfo ? `<code class="timeline-step-target">${escapeHtml(targetInfo)}</code>` : ''}
            ${outputMeta ? `<span class="timeline-step-meta">${escapeHtml(outputMeta)}</span>` : ''}
            <time class="timeline-step-time">${formatTime(item.createdAtMs)}</time>
          </div>
          <span class="timeline-body sr-only">${escapeHtml(item.body)}</span>
          ${awaitingApproval
            ? '<div class="timeline-step-summary timeline-step-approval">等待你批准。请在审批卡片上选择「批准一次」或「拒绝操作」。</div>'
            : isRunning && item.progressMessage
              ? `<div class="timeline-step-summary timeline-step-progress">${escapeHtml(item.progressMessage)}</div>`
              : isFailed && item.body
                ? `<div class="timeline-step-summary ${isEvidenceDeferred ? 'timeline-step-deferred' : isExpectedMiss ? 'timeline-step-miss' : 'timeline-step-error'}">${escapeHtml(item.body)}</div>`
                : ''}
          ${processResultHtml(item, grouped)}
          ${showFullCommandToggle ? `<details class="timeline-step-details" data-detail-key="cmd:${escapeHtml(item.itemId)}">
            <summary>查看${item.commandText!.includes('\n') ? '命令详情' : '完整命令'}</summary>
            <pre><code>${escapeHtml(item.commandText!)}</code></pre>
          </details>` : showFullNetworkTargetToggle ? `<details class="timeline-step-details" data-detail-key="net:${escapeHtml(item.itemId)}">
            <summary>查看完整请求</summary>
            <pre><code>${escapeHtml(item.networkTarget!)}</code></pre>
          </details>` : ''}
        </${tag}>`;
};

const toolWebSourcesByKey = new Map<string, ToolWebSource[]>();
const recordToolWebSources = (keys: readonly (string | undefined)[], payload: Record<string, unknown>): void => {
  const sources: ToolWebSource[] = [];
  if (Array.isArray(payload.webSources)) {
    for (const raw of payload.webSources) {
      if (!raw || typeof raw !== 'object') continue;
      const entry = raw as Record<string, unknown>;
      if (typeof entry.url === 'string' && entry.url.trim()) {
        sources.push({
          url: entry.url.trim(),
          ...(typeof entry.title === 'string' && entry.title.trim() ? { title: entry.title.trim() } : {})
        });
      }
    }
  } else if (typeof payload.url === 'string' && payload.url.trim()) {
    sources.push({
      url: payload.url.trim(),
      ...(typeof payload.pageTitle === 'string' && payload.pageTitle.trim() ? { title: payload.pageTitle.trim() } : {})
    });
  }
  if (!sources.length) return;
  for (const key of keys) {
    if (!key) continue;
    toolWebSourcesByKey.set(key, sources);
  }
  while (toolWebSourcesByKey.size > 400) {
    const oldest = toolWebSourcesByKey.keys().next().value;
    if (oldest === undefined) break;
    toolWebSourcesByKey.delete(oldest);
  }
};

const timelineCopy = createTimelineCopyController({
  renderIcons: (root) => historyIcons(root)
});

const copyTimelineItem = (itemId: string, button: HTMLButtonElement): Promise<void> => {
  const item = model.timeline.find((candidate) => candidate.itemId === itemId);
  return timelineCopy.copyItem(item, button);
};

const precedingUserPromptForTimelineItem = (itemId: string): { prompt: string; images?: TimelineItem['images'] } | undefined => {
  const index = model.timeline.findIndex((candidate) => candidate.itemId === itemId);
  if (index <= 0) return undefined;
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = model.timeline[i];
    if (candidate.kind === 'USER' && candidate.body.trim()) {
      const cleaned = candidate.body.replace(/\n（已排队，当前任务结束后继续）$/u, '').trim();
      if (cleaned) return { prompt: cleaned, images: candidate.images };
    }
  }
  return undefined;
};

const regenerateTimelineItem = (itemId: string): void => {
  if (running || liveTaskRunning() || composerInputLocked() || taskStartLock) return;
  const source = precedingUserPromptForTimelineItem(itemId);
  if (!source) return;
  composerPromptError = '';
  taskActionNotice = '';
  historyView = undefined;
  const submitNowMs = hostClock.now();
  lastSubmitReceipt = { id: `cmd-${submitNowMs.toString(36)}`, prompt: source.prompt, status: 'pending', atMs: submitNowMs };
  clearHistoryCaches();
  const attachments = source.images ? source.images.slice() : [];
  void (desktopBridge.isNative()
    ? runCordisTask(source.prompt, {}, attachments, source.prompt)
    : runMockTask(source.prompt, attachments, source.prompt));
};

const OPENABLE_ARTIFACT_EXT_RE = /\.(?:mp4|webm|html|htm|srt|pptx|pdf|docx|xlsx|png|jpg|jpeg|webp|svg|md|txt|json)$/iu;
const PLAYABLE_VIDEO_EXT_RE = /\.(?:mp4|webm)$/iu;
const INLINE_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp)$/iu;
const INLINE_ARTIFACT_PREVIEW_EXT_RE = /\.(?:svg|png|jpe?g|webp|html|htm)$/iu;
const inlineVideoPreviewUrls = new Map<string, string>();
const inlineArtifactPreviews = new Map<string, { kind: 'svg' | 'image' | 'html'; content: string }>();
let workspaceVideoPreview: { path: string; url: string; loading?: boolean; error?: string } | null = null;
let workspaceImagePreview: { path: string; url: string; loading?: boolean; error?: string } | null = null;

const base64ToBlobUrl = (base64Data: string, mimeType: string): string => {
  const binary = atob(base64Data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
};

const toWorkspaceRelativeArtifactPath = (rawPath: string, workspaceRoot?: string): string | undefined => {
  const clean = rawPath.trim().replaceAll('\\', '/');
  if (!clean) return undefined;
  if (!/^(?:[a-z]:\/|\/)/iu.test(clean)) return clean.replace(/^\.\//u, '');
  if (!workspaceRoot?.trim()) return undefined;
  const root = workspaceRoot.trim().replaceAll('\\', '/').replace(/\/+$/u, '');
  const lowerClean = clean.toLowerCase();
  const lowerRoot = root.toLowerCase();
  if (lowerClean.startsWith(`${lowerRoot}/`)) {
    return clean.slice(root.length + 1);
  }
  return undefined;
};

const timelineItemHtml = (item: TimelineItem): string => {
  // Cursor/Codex-style collapsible model thinking block
  if (item.thinking) {
    const isThinking = item.status === 'STREAMING' || item.status === 'PENDING';
    const baseLabel = item.thinkingLabel || '思考过程';
    const duration = !isThinking ? formatThinkingDuration(item.createdAtMs, item.thinkingCompletedAtMs) : '';
    const headerText = isThinking
      ? `${baseLabel}…`
      : `已${baseLabel}${duration ? `（${duration}）` : ''}`;
    return `
        <article class="timeline-item timeline-thinking-item" data-status="${escapeHtml(item.status)}" data-item-id="${escapeHtml(item.itemId)}">
          <details class="timeline-thinking-details" data-auto-open="${isThinking ? 'true' : 'false'}" ${isThinking ? 'open' : ''}>
            <summary class="timeline-thinking-summary">
              <span class="timeline-thinking-icon"><i data-lucide="brain"></i></span>
              <span class="timeline-thinking-label">${escapeHtml(headerText)}</span>
              ${isThinking ? '<span class="timeline-thinking-spinner"><i data-lucide="loader-circle" class="spin"></i></span>' : ''}
              <i class="timeline-thinking-chevron" data-lucide="chevron-right"></i>
            </summary>
            <div class="timeline-thinking-body markdown-body">${renderMarkdown(item.body)}</div>
          </details>
        </article>`;
  }

  // Codex-style compact tool row: only when producer set toolName.
  if (item.toolName) {
    return toolStepRowHtml(item, false);
  }
  
  // 对话回复和其他事件
  const itemIndex = model.timeline.findIndex((candidate) => candidate.itemId === item.itemId);
  const isCompletedAgent = item.kind === 'AGENT' && item.status === 'COMPLETE' && item.itemId !== 'welcome' && item.body.trim().length > 0;
  const diagnosisShortcuts = isCompletedAgent
    ? extractDiagnosisReportShortcuts(item.body)
    : { isDiagnosisReport: false };
  const webSourcesHtml = isCompletedAgent && itemIndex >= 0 && !diagnosisShortcuts.isDiagnosisReport
    ? renderWebSourcesBarHtml(collectTurnWebSources(model.timeline, itemIndex, toolWebSourcesByKey), escapeHtml)
    : '';
  const copyable = (item.kind === 'AGENT' || item.kind === 'USER') && item.body.trim().length > 0;
  const copyButton = copyable ? timelineCopy.buttonHtml(item, escapeHtml) : '';
  const canRegenerate = isCompletedAgent && Boolean(precedingUserPromptForTimelineItem(item.itemId));
  const regenerateButton = canRegenerate
    ? `<button class="icon-button small timeline-action-button timeline-regenerate-button" type="button" data-action="regenerate-timeline-item" data-item-id="${escapeHtml(item.itemId)}" ${liveTaskRunning() ? 'disabled' : ''} title="重新生成" aria-label="重新生成"><i data-lucide="rotate-ccw" aria-hidden="true"></i></button>`
    : '';
  const agentModelLabel = isCompletedAgent
    ? (item.modelLabel || currentComposerModelId() || settingsConfig?.model || model.runtime.model?.model || '')
    : '';
  const canStartFixTask = Boolean(
    diagnosisShortcuts.isCodeFixable
    && (model.workspace.rootPath || !sessionController.selected()?.unboundProject)
  );
  const canStartRsiTask = Boolean(
    diagnosisShortcuts.hasActionableRsi
    && (model.workspace.rootPath || !sessionController.selected()?.unboundProject)
  );
  const canPersistReportRsi = Boolean(diagnosisShortcuts.hasActionableRsi && desktopBridge.isNative());
  const diagnosisShortcutHtml = diagnosisShortcuts.isDiagnosisReport
    ? `<div class="timeline-artifact-actions" aria-label="诊断报告快捷复制"><div class="timeline-artifact-row"><span class="timeline-artifact-info"><span class="timeline-artifact-label">诊断报告</span><code class="timeline-artifact-name">已脱敏可转发</code></span><span class="timeline-artifact-buttons"><button class="timeline-artifact-btn" type="button" data-action="copy-diagnosis-snippet" data-copy-kind="full" data-item-id="${escapeHtml(item.itemId)}" title="复制完整脱敏 Markdown 报告"><i data-lucide="copy" aria-hidden="true"></i><span>复制脱敏报告</span></button>${diagnosisShortcuts.shortRootCause ? `<button class="timeline-artifact-btn" type="button" data-action="copy-diagnosis-snippet" data-copy-kind="root-cause" data-item-id="${escapeHtml(item.itemId)}" title="复制手打定位结论"><i data-lucide="copy" aria-hidden="true"></i><span>复制手打定位</span></button>` : ''}${diagnosisShortcuts.shortRsi ? `<button class="timeline-artifact-btn" type="button" data-action="copy-diagnosis-snippet" data-copy-kind="rsi" data-item-id="${escapeHtml(item.itemId)}" title="复制手打 RSI 改进"><i data-lucide="copy" aria-hidden="true"></i><span>复制手打 RSI</span></button>` : ''}${canStartFixTask ? `<button class="timeline-artifact-btn" type="button" data-action="start-diagnosis-fix-task" data-item-id="${escapeHtml(item.itemId)}" title="基于本次定位结论新建修复任务"><i data-lucide="file-cog" aria-hidden="true"></i><span>新建修复任务</span></button>` : ''}${canStartRsiTask ? `<button class="timeline-artifact-btn" type="button" data-action="start-diagnosis-rsi-task" data-item-id="${escapeHtml(item.itemId)}" title="基于本次诊断新建系统性 RSI 防复发演进任务"><i data-lucide="sparkles" aria-hidden="true"></i><span>新建 RSI 演进</span></button>` : ''}${canPersistReportRsi ? `<button class="timeline-artifact-btn" type="button" data-action="propose-report-rsi-skill" data-item-id="${escapeHtml(item.itemId)}" title="保存默认停用的待审 Skill 草稿（需在技能页人工启用）"><i data-lucide="bookmark-plus" aria-hidden="true"></i><span>存待审 Skill</span></button><button class="timeline-artifact-btn" type="button" data-action="propose-report-rsi-memory" data-item-id="${escapeHtml(item.itemId)}" title="提交待人工核验的记忆提案（不会自动激活）"><i data-lucide="brain" aria-hidden="true"></i><span>提议记忆</span></button>` : ''}</span></div></div>`
    : '';
  const runToolItems = isCompletedAgent && item.runId
    ? model.timeline.filter((candidate) => candidate.runId === item.runId && !candidate.thinking && Boolean(candidate.toolName))
    : undefined;
  const deliverableArtifacts = isCompletedAgent
    ? extractDeliverableArtifacts(item.body, model.workspace.rootPath, runToolItems)
    : [];
  const artifactActionsHtml = deliverableArtifacts.length > 0
    ? `<div class="timeline-artifact-actions" aria-label="产物快捷操作">${deliverableArtifacts.map((artifact) => {
      const canOpen = desktopBridge.isNative() && OPENABLE_ARTIFACT_EXT_RE.test(artifact.resolvedPath);
      const isPlayableVideo = desktopBridge.isNative() && PLAYABLE_VIDEO_EXT_RE.test(artifact.resolvedPath);
      const isInlinePreviewable = desktopBridge.isNative() && INLINE_ARTIFACT_PREVIEW_EXT_RE.test(artifact.resolvedPath);
      const relVideoPath = isPlayableVideo ? toWorkspaceRelativeArtifactPath(artifact.path, model.workspace.rootPath) : undefined;
      const relPreviewPath = isInlinePreviewable ? toWorkspaceRelativeArtifactPath(artifact.path, model.workspace.rootPath) : undefined;
      const previewKind: 'svg' | 'image' | 'html' = /\.svg$/iu.test(artifact.resolvedPath)
        ? 'svg'
        : INLINE_IMAGE_EXT_RE.test(artifact.resolvedPath)
          ? 'image'
          : 'html';
      const previewKey = `${item.itemId}:${artifact.resolvedPath}`;
      const activeVideoUrl = relVideoPath ? inlineVideoPreviewUrls.get(previewKey) : undefined;
      const activeArtifactPreview = relPreviewPath ? inlineArtifactPreviews.get(previewKey) : undefined;
      const activeArtifactHtml = activeArtifactPreview
        ? `<div class="timeline-inline-diagram-wrap">${
            activeArtifactPreview.kind === 'svg'
              ? activeArtifactPreview.content
              : activeArtifactPreview.kind === 'image'
                ? `<img src="${escapeHtml(activeArtifactPreview.content)}" alt="${escapeHtml(artifact.fileName)}" />`
                : `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" title="${escapeHtml(artifact.fileName)}" srcdoc="${escapeHtml(activeArtifactPreview.content)}"></iframe>`
          }</div>`
        : '';
      return `<div class="timeline-artifact-row"><span class="timeline-artifact-info" title="${escapeHtml(artifact.resolvedPath)}"><span class="timeline-artifact-label">${escapeHtml(artifact.label)}</span><code class="timeline-artifact-name">${escapeHtml(artifact.fileName)}</code></span><span class="timeline-artifact-buttons">${relVideoPath ? `<button class="timeline-artifact-btn" type="button" data-action="preview-inline-video" data-preview-key="${escapeHtml(previewKey)}" data-relative-path="${escapeHtml(relVideoPath)}" title="${activeVideoUrl ? '收起内置视频播放' : '在对话中直接播放视频'}"><i data-lucide="play" aria-hidden="true"></i><span>${activeVideoUrl ? '收起播放' : '内置播放'}</span></button>` : ''}${relPreviewPath ? `<button class="timeline-artifact-btn" type="button" data-action="preview-inline-artifact" data-preview-key="${escapeHtml(previewKey)}" data-relative-path="${escapeHtml(relPreviewPath)}" data-preview-kind="${previewKind}" title="${activeArtifactPreview ? '收起内置预览' : '在对话中直接预览方案图或页面'}"><i data-lucide="layout-dashboard" aria-hidden="true"></i><span>${activeArtifactPreview ? '收起预览' : '内置预览'}</span></button>` : ''}${canOpen ? `<button class="timeline-artifact-btn" type="button" data-action="open-artifact-path" data-artifact-path="${escapeHtml(artifact.resolvedPath)}" title="使用系统默认应用打开或播放"><i data-lucide="external-link" aria-hidden="true"></i><span>${isPlayableVideo ? '播放' : '打开'}</span></button>` : ''}<button class="timeline-artifact-btn" type="button" data-action="copy-artifact-path" data-artifact-path="${escapeHtml(artifact.resolvedPath)}" title="复制完整路径"><i data-lucide="copy" aria-hidden="true"></i><span>复制路径</span></button>${desktopBridge.isNative() ? `<button class="timeline-artifact-btn" type="button" data-action="reveal-artifact-path" data-artifact-path="${escapeHtml(artifact.resolvedPath)}" title="在文件资源管理器中定位"><i data-lucide="folder-open" aria-hidden="true"></i><span>打开目录</span></button>` : ''}</span></div>${activeVideoUrl ? `<div class="timeline-inline-video-wrap"><video class="timeline-inline-video" controls autoplay playsinline src="${escapeHtml(activeVideoUrl)}" style="width:100%;max-height:380px;border-radius:8px;background:#000;margin-top:6px;"></video></div>` : ''}${activeArtifactHtml}`;
    }).join('')}</div>`
    : '';
  const agentFooterMeta = isCompletedAgent
    ? `<span class="timeline-message-meta">${agentModelLabel ? `<span>${escapeHtml(agentModelLabel)}</span>` : ''}<time>${formatTime(item.createdAtMs)}</time></span>`
    : '';
  const showActionBar = Boolean(copyButton || regenerateButton || agentFooterMeta);
  return `
        <article class="timeline-item timeline-${escapeHtml(item.kind.toLowerCase())}" data-status="${escapeHtml(item.status)}" data-item-id="${escapeHtml(item.itemId)}"${item.toolName ? ` data-tool-name="${escapeHtml(item.toolName)}"` : ''}>
          <div class="timeline-marker" aria-hidden="true">
            <i data-lucide="${timelineIcon(item)}"></i>
          </div>
          <div class="timeline-content">
            <div class="timeline-meta">
              <span>${escapeHtml(timelineTitleDisplay(item.title))}</span>
              <time>${formatTime(item.createdAtMs)}</time>
              <span class="timeline-status timeline-status-${escapeHtml(item.status.toLowerCase())}">${escapeHtml(statusDisplayLabel(item.status))}</span>
              ${item.status === 'STREAMING' ? '<span class="stream-caret" aria-label="正在生成"></span>' : ''}
            </div>
            ${item.body || item.kind === 'AGENT' ? `<div class="timeline-body${item.kind === 'AGENT' ? ' markdown-body' : ''}">${item.body ? (item.kind === 'AGENT' ? renderMarkdown(item.body) : escapeHtml(timelineBodyDisplay(item))) : ''}</div>` : ''}
            ${diagnosisShortcutHtml}
            ${artifactActionsHtml}
            ${webSourcesHtml}
            ${showActionBar ? `<div class="timeline-message-actions${isCompletedAgent ? ' timeline-message-actions-agent' : ''}">${copyButton}${regenerateButton}${agentFooterMeta}</div>` : ''}
            ${item.diagnosticDetail ? `<details><summary>查看诊断详情</summary><pre class="timeline-command"><code>${escapeHtml(item.diagnosticDetail)}</code></pre></details>` : ''}
            ${item.images?.length ? `<div class="timeline-images">${item.images.map((img) => `<figure class="timeline-image-item"><img src="${escapeHtml(img.dataUrl)}" alt="${escapeHtml(img.name)}" loading="lazy"><figcaption>${escapeHtml(img.name)}</figcaption></figure>`).join('')}</div>` : ''}
            ${item.commandText ? `<pre class="timeline-command"><code>${escapeHtml(item.commandText)}</code></pre>` : ''}
            ${processResultHtml(item)}
          </div>
        </article>`;
};

const thinkingPreviewSnippet = (markdown: string, maxChars = 72): string => {
  const singleLine = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`#*>\-_~[\]]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!singleLine) return '';
  return singleLine.length > maxChars ? `${singleLine.slice(0, maxChars)}…` : singleLine;
};

const thinkingGroupRowHtml = (item: TimelineItem): string => {
  const isThinking = item.status === 'STREAMING' || item.status === 'PENDING';
  const baseLabel = item.thinkingLabel || '思考过程';
  const duration = !isThinking ? formatThinkingDuration(item.createdAtMs, item.thinkingCompletedAtMs) : '';
  const headerText = isThinking
    ? `${baseLabel}…`
    : `已${baseLabel}${duration ? `（${duration}）` : ''}`;
  const preview = thinkingPreviewSnippet(item.body);
  return `
        <div class="timeline-tool-row timeline-thinking-row" role="listitem" data-key="${escapeHtml(item.itemId)}" data-status="${escapeHtml(item.status)}" data-item-id="${escapeHtml(item.itemId)}">
          <details class="timeline-thinking-row-details" data-detail-key="think:${escapeHtml(item.itemId)}">
            <summary class="timeline-tool-line timeline-thinking-row-summary">
              <span class="timeline-step-indicator" aria-hidden="true">
                <i data-lucide="brain"></i>
              </span>
              <span class="timeline-step-title">${escapeHtml(headerText)}</span>
              ${preview ? `<span class="timeline-thinking-row-preview">${escapeHtml(preview)}</span>` : ''}
              <time class="timeline-step-time">${formatTime(item.createdAtMs)}</time>
              <i class="timeline-thinking-row-chevron" data-lucide="chevron-right" aria-hidden="true"></i>
            </summary>
            <div class="timeline-thinking-row-body markdown-body">${renderMarkdown(item.body)}</div>
          </details>
        </div>`;
};

const processGroupRowHtml = (item: TimelineItem): string =>
  item.thinking ? thinkingGroupRowHtml(item) : toolStepRowHtml(item, true);

const timelineEntryHtml = (entry: TimelineRenderEntry): string => {
  if (entry.kind === 'item') return timelineItemHtml(entry.item);
  const isRunning = entry.status === 'STREAMING';
  const isWaiting = entry.awaitingApproval;
  const isFailed = entry.status === 'ERROR';
  const allThinking = entry.items.length > 0 && entry.items.every((item) => Boolean(item.thinking));
  const groupIcon = isWaiting
    ? 'circle-alert'
    : isRunning
      ? 'loader-circle'
      : isFailed
        ? 'x-circle'
        : allThinking
          ? 'brain'
          : 'square-terminal';
  return `
        <article class="timeline-item timeline-tool-group" data-status="${escapeHtml(entry.status)}" data-item-id="${escapeHtml(entry.key)}" data-tool-group-count="${entry.items.length}">
          <details class="timeline-tool-group-details" data-auto-open="${entry.autoOpen ? 'true' : 'false'}" ${entry.autoOpen ? 'open' : ''}>
            <summary class="timeline-tool-group-summary">
              <span class="timeline-tool-group-icon" data-icon="${groupIcon}" data-spin="${isRunning ? '1' : '0'}" aria-hidden="true">
                <i data-lucide="${groupIcon}" class="${isRunning ? 'spin' : ''}"></i>
              </span>
              <span class="timeline-tool-group-label">${escapeHtml(entry.summaryLabel)}</span>
              ${entry.stepProgressLabel ? `<span class="timeline-tool-group-badge">${escapeHtml(entry.stepProgressLabel)}</span>` : ''}
              <time class="timeline-tool-group-time">${formatTime(entry.latestAtMs)}</time>
              <i class="timeline-tool-group-chevron" data-lucide="chevron-right" aria-hidden="true"></i>
            </summary>
            <div class="timeline-tool-group-list" role="list">
              ${entry.items.map((item) => processGroupRowHtml(item)).join('')}
            </div>
          </details>
        </article>`;
};

const historyIcons = (root: ParentNode): void => createIcons({ icons: {
  Bot, Brain, UserRound, CircleAlert, Check, CheckCircle2, Copy, TerminalSquare, SquareTerminal: TerminalSquare, File, Folder,
  ShieldCheck, LoaderCircle, History, ImagePlus, ChevronDown, ChevronRight, ArrowLeft, FolderOpen, MessageSquare,
  XCircle, Cpu, FileCog, PanelRight, Gauge, HeartPulse, ListTree, LayoutDashboard, RotateCcw, Square,
  RotateCcwClock: History, Database, Settings, Archive, Plus, Search, Send, Waypoints
} }, root);
/** The thread an in-memory session is bound to (created or resumed). */
const sessionBoundThreadId = (session: TaskSession): string | undefined =>
  session.threadId ?? session.currentRunThreadId ?? session.model.activeThreadId;
const sessionWorkspacePath = (session: TaskSession): string =>
  (session.model.workspace.rootPath || session.workspacePath || '').trim();
/** Which sidebar project group a session belongs to — same logic as threads. */
const sessionProjectId = (session: TaskSession): string => {
  if (session.unboundProject || projectlessThreadIds.has(sessionBoundThreadId(session) ?? '')) return PROJECTLESS_ID;
  const path = sessionWorkspacePath(session);
  if (!path) return PROJECTLESS_ID;
  return projectIdForThreadCwd(path);
};
/** The selected session's live draft lives in the DOM between captures. */
const sessionDraftText = (session: TaskSession): string =>
  session.clientSessionId === sessionController.selectedId
    ? (app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.value ?? session.promptDraft)
    : session.promptDraft;
const sessionRowVisible = (session: TaskSession): boolean =>
  !sessionIsPristineDraft(session) || Boolean(sessionDraftText(session).trim());
/**
 * Sessions rendered as their own row in this group. Pristine drafts are just
 * the composer and get no row; a session bound to a thread already listed in
 * the group merges into that thread's row instead of duplicating it.
 */
const groupSessions = (group: ProjectGroup): TaskSession[] => {
  syncSelectedSession();
  const bound = new Set(group.threads.map((thread) => thread.id));
  return [...sessionController.sessions.values()].filter((session) =>
    sessionRowVisible(session)
    && sessionProjectId(session) === group.id
    && !bound.has(sessionBoundThreadId(session) ?? ''));
};
const oneLineTitle = (value: string | undefined): string => (value ?? '').replace(/\s+/g, ' ').trim();
/** Title shown on a live session row. A saved thread title wins over the truncated run title. */
const sessionDisplayTitle = (session: TaskSession): string => {
  const boundId = sessionBoundThreadId(session);
  const boundThread = boundId
    ? model.threads.find((item) => item.id === boundId) ?? session.model.threads.find((item) => item.id === boundId)
    : undefined;
  const threadTitle = boundThread && !isGenericTaskTitle(boundThread.title) ? normalizeDisplayTaskTitle(boundThread.title, '') : '';
  if (threadTitle) return threadTitle;
  const runTitle = normalizeDisplayTaskTitle(session.model.activeRun?.title, '');
  if (runTitle) return runTitle;
  const prompt = normalizeDisplayTaskTitle(session.lastSubmitReceipt?.prompt, '');
  if (prompt) return prompt;
  return session.imageAttachments.length ? `新任务草稿（${session.imageAttachments.length} 张图片）` : '新任务草稿';
};
/**
 * Full name of the conversation open in the workbench. The sidebar ellipsizes
 * this string; the top bar keeps the same name readable, the way Codex pins
 * the thread title above the transcript.
 */
const conversationTitle = (): string => {
  const viewing = historyView;
  if (viewing) {
    const thread = model.threads.find((item) => item.id === viewing.threadId);
    return normalizeDisplayTaskTitle(thread?.title, '历史会话');
  }
  syncSelectedSession();
  const session = sessionController.selected();
  const boundId = session ? sessionBoundThreadId(session) : undefined;
  const boundThread = boundId ? model.threads.find((item) => item.id === boundId) : undefined;
  const boundTitle = normalizeDisplayTaskTitle(boundThread?.title, '');
  if (boundTitle && !isGenericTaskTitle(boundTitle)) return boundTitle;
  if (session && !sessionIsPristineDraft(session)) return sessionDisplayTitle(session);
  const activeTitle = oneLineTitle(model.threads.find((item) => item.id === model.activeThreadId)?.title);
  if (activeTitle) return activeTitle;
  if (boundTitle) return boundTitle;
  const runTitle = oneLineTitle(model.activeRun?.title);
  if (runTitle && !isGenericTaskTitle(runTitle)) return runTitle;
  return '新任务';
};
const TASK_ATTENTION_STORAGE_KEY = 'hmcodex.taskAttention';
const ATTENTION_ID_LIMIT = 400;
const readUnseenTaskIds = (): Set<string> => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(TASK_ATTENTION_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((item): item is string => typeof item === 'string' && item.length > 0).slice(0, ATTENTION_ID_LIMIT));
  } catch {
    return new Set();
  }
};
let unseenTaskIds = readUnseenTaskIds();
let attentionPrior = new Map<string, AttentionSnapshot>();
let attentionInitialized = false;
const persistUnseenTaskIds = (): void => {
  try { localStorage.setItem(TASK_ATTENTION_STORAGE_KEY, JSON.stringify([...unseenTaskIds].slice(0, ATTENTION_ID_LIMIT))); }
  catch { /* storage may be unavailable */ }
};
/** Conversation currently open in the workbench. Settings and other pages count as looking away. */
const openConversation = (): { threadId?: string; sessionId?: string } => {
  if (activePage !== 'workbench' || settingsVisible) return {};
  if (historyView?.threadId) return { threadId: historyView.threadId };
  syncSelectedSession();
  const session = sessionController.selected();
  if (!session) return { threadId: model.activeThreadId };
  return { sessionId: session.clientSessionId, threadId: sessionBoundThreadId(session) };
};
const sessionNeedsApproval = (session: TaskSession | undefined): boolean =>
  Boolean(session && (sessionController.pendingApprovalCount(session) > 0 || session.model.activeRun?.state === 'WAITING_APPROVAL'));
const sessionEndedFailed = (session: TaskSession | undefined, threadState?: string): boolean => {
  const runState = session?.model.activeRun?.state;
  return threadState === 'FAILED' || runState === 'FAILED' || runState === 'CANCELLED' || runState === 'PAUSED_UNSUPPORTED';
};
const sessionAttentionId = (session: TaskSession): string =>
  sessionBoundThreadId(session) ?? `session:${session.clientSessionId}`;
const taskAttentionObservations = () => {
  const open = openConversation();
  const observations: AttentionObservation[] = [];
  const covered = new Set<string>();
  for (const thread of model.threads) {
    const session = sessionController.sessionForThread(thread.id);
    if (session) covered.add(session.clientSessionId);
    observations.push({
      id: thread.id,
      aliases: session ? [`session:${session.clientSessionId}`] : [],
      running: sessionStillExecuting(Boolean(session?.running), session?.model.activeRun?.state),
      needsApproval: sessionNeedsApproval(session),
      viewing: open.threadId === thread.id || Boolean(session && open.sessionId === session.clientSessionId),
    });
  }
  for (const session of sessionController.sessions.values()) {
    if (covered.has(session.clientSessionId) || !sessionRowVisible(session)) continue;
    const bound = sessionBoundThreadId(session);
    observations.push({
      id: sessionAttentionId(session),
      aliases: bound ? [`session:${session.clientSessionId}`] : [],
      running: sessionStillExecuting(session.running, session.model.activeRun?.state),
      needsApproval: sessionNeedsApproval(session),
      viewing: open.sessionId === session.clientSessionId || Boolean(bound && open.threadId === bound),
    });
  }
  return observations;
};
const syncTaskAttention = (): void => {
  const observations = taskAttentionObservations();
  const result = reconcileUnseenTasks(
    unseenTaskIds,
    attentionPrior,
    observations,
    attentionInitialized,
    projectThreadsSummaryReady && (model.threads.length > 0 || observations.length > 0),
  );
  attentionInitialized = true;
  attentionPrior = result.prior;
  const same = result.unseen.size === unseenTaskIds.size && [...result.unseen].every((id) => unseenTaskIds.has(id));
  unseenTaskIds = result.unseen;
  if (!same) persistUnseenTaskIds();
};
const attentionMark = (id: string, options: { running: boolean; needsApproval: boolean; viewing: boolean; failed?: boolean }): string => {
  const state = taskAttentionState({
    needsApproval: options.needsApproval,
    running: options.running,
    viewing: options.viewing,
    unseen: unseenTaskIds.has(id),
  });
  const label = taskAttentionLabel(state, options.failed);
  return `<span class="task-attention task-attention-${state}" title="${escapeHtml(label)}"><span class="task-attention-text">${escapeHtml(label)}</span></span>`;
};
const sessionAttentionHtml = (session: TaskSession): string => {
  const open = openConversation();
  const id = sessionAttentionId(session);
  const bound = sessionBoundThreadId(session);
  return attentionMark(id, {
    running: sessionStillExecuting(session.running, session.model.activeRun?.state),
    needsApproval: sessionNeedsApproval(session),
    viewing: open.sessionId === session.clientSessionId || open.threadId === id || Boolean(bound && open.threadId === bound),
    failed: sessionEndedFailed(session),
  });
};
const threadAttentionHtml = (thread: HarnessReadModel['threads'][number]): string => {
  const session = sessionController.sessionForThread(thread.id);
  const open = openConversation();
  return attentionMark(thread.id, {
    running: sessionStillExecuting(Boolean(session?.running), session?.model.activeRun?.state),
    needsApproval: sessionNeedsApproval(session),
    viewing: open.threadId === thread.id || Boolean(session && open.sessionId === session.clientSessionId),
    failed: sessionEndedFailed(session, thread.state),
  });
};
const sessionRowHtml = (session: TaskSession): string => {
  const title = sessionDisplayTitle(session);
  const status = sessionStatusText(
    session.running,
    session.taskProgressMessage,
    session.model.activeRun?.state,
    (state) => statusDisplayLabel(state),
  );
  const pending = sessionController.pendingApprovalCount(session);
  const selected = session.clientSessionId === sessionController.selectedId;
  const rowDisabled = workspaceChanging && !sessionWorkspaceSyncInFlight;
  return `<div class="project-thread-item" data-key="session:${escapeHtml(session.clientSessionId)}"><button class="thread-row project-thread-row session-row ${selected ? 'active' : ''}" type="button" data-action="select-session" data-session-id="${escapeHtml(session.clientSessionId)}" aria-current="${selected}" ${rowDisabled ? 'disabled' : ''}>
    ${sessionAttentionHtml(session)}
    <span class="session-row-label" title="${escapeHtml(title)}">${escapeHtml(title)}</span>
    <small class="session-row-state">${escapeHtml(status)}</small>
    ${pending ? `<span class="session-row-badge">${pending} 待批准</span>` : ''}
  </button></div>`;
};
/** Live status clauses a session contributes to its bound thread's row. */
const sessionThreadStatusParts = (session: TaskSession | undefined): string[] => {
  if (!session) return [];
  const pending = sessionController.pendingApprovalCount(session);
  const parts: string[] = [];
  const activity = sessionThreadActivity(
    session.running,
    session.taskProgressMessage,
    session.model.activeRun?.state,
    (state) => statusDisplayLabel(state),
  );
  if (activity) parts.push(activity);
  if (pending) parts.push(`${pending} 待批准`);
  return parts;
};
const threadRowMeta = (thread: HarnessReadModel['threads'][number]): string => {
  const session = sessionController.sessionForThread(thread.id);
  const executing = Boolean(session && sessionStillExecuting(session.running, session.model.activeRun?.state));
  const settling = Boolean(session?.running && !executing);
  return threadRowMetaText({
    turnCount: thread.turnCount,
    recoveryMode: threadRecoveryMode(thread),
    recoveryBlocked: Boolean(threadRecoveryBlock(thread)),
    executing,
    settling,
    liveParts: sessionThreadStatusParts(session),
    relativeTime: formatRelativeThreadTime(thread.updatedAtMs || thread.createdAtMs, hostClock.now()),
  });
};
/** Project groups that hold the selected or a running session stay expanded. */
const liveSessionProjectIds = (): Set<string> => {
  syncSelectedSession();
  const ids = new Set<string>();
  for (const session of sessionController.sessions.values()) {
    if (session.running || session.clientSessionId === sessionController.selectedId) ids.add(sessionProjectId(session));
  }
  return ids;
};
/** A live session of an already saved task keeps that task's creation time.
 * Using the moment the in-memory session was opened would jump the row to the
 * top on every click. */
const sessionListCreatedAtMs = (session: TaskSession): number => {
  const boundId = sessionBoundThreadId(session);
  const thread = boundId
    ? model.threads.find((item) => item.id === boundId) ?? session.model.threads.find((item) => item.id === boundId)
    : undefined;
  const createdAtMs = thread?.createdAtMs;
  return typeof createdAtMs === 'number' && Number.isFinite(createdAtMs) && createdAtMs > 0
    ? createdAtMs
    : session.createdAtMs;
};
const projectThreadsHtml = (group: ProjectGroup): string => {
  // Newest-created task first: a task created later always renders above older
  // rows, regardless of whether it is a live session or a restored thread.
  const rows = newestTaskFirst([
    ...groupSessions(group).map((session) => ({ createdAtMs: sessionListCreatedAtMs(session), sortId: `session:${session.clientSessionId}`, html: sessionRowHtml(session) })),
    ...group.threads.map((thread) => {
      const displayTitle = normalizeDisplayTaskTitle(thread.title, '未命名会话');
      return { createdAtMs: thread.createdAtMs, sortId: `thread:${thread.id}`, html: `<div class="project-thread-item" data-key="thread:${escapeHtml(thread.id)}"><button class="thread-row project-thread-row ${thread.id === model.activeThreadId ? 'active' : ''}" type="button" data-action="select-thread" data-thread-id="${escapeHtml(thread.id)}" aria-current="${thread.id === model.activeThreadId}">
    ${threadAttentionHtml(thread)}
    <span class="thread-title" title="${escapeHtml(displayTitle)}">${escapeHtml(displayTitle)}</span>
    <span class="thread-meta">${escapeHtml(threadRowMeta(thread))}</span>
  </button><button class="thread-archive-button" type="button" data-action="archive-thread" data-thread-id="${escapeHtml(thread.id)}" ${threadArchiveBlocked(thread.id) ? 'disabled' : ''} title="${threadArchiveBlocked(thread.id) ? '任务结束后可归档' : '归档会话（历史内容保留）'}" aria-label="归档会话：${escapeHtml(displayTitle)}"><i data-lucide="archive" aria-hidden="true"></i></button></div>` };
    })
  ]).map((entry) => entry.html);
  return `<div class="project-thread-list">
  ${rows.length ? rows.join('') : '<div class="project-empty">暂无会话</div>'}
</div>`;
};
const renderArchiveNotice = (): string => `${threadArchiveNotice ? `<div class="archive-notice ${threadArchiveNotice.error ? 'panel-error' : 'panel-note'}" role="status">${escapeHtml(threadArchiveNotice.text)}${threadArchiveNotice.undoId ? `<button class="governance-button" type="button" data-action="restore-thread" data-thread-id="${escapeHtml(threadArchiveNotice.undoId)}">撤销归档</button>` : ''}${threadArchiveNotice.undoProjectId ? `<button class="governance-button" type="button" data-action="restore-project" data-project-id="${escapeHtml(threadArchiveNotice.undoProjectId)}">撤销归档</button>` : ''}</div>` : ''}`;
const projectExpansionKey = (): string => `${[...expandedProjectIds].sort().join('|')}::${[...collapsedProjectIds].sort().join('|')}::${[...projectlessThreadIds].sort().join('|')}::${JSON.stringify(threadArchives)}::${JSON.stringify(projectArchives)}::${running}:${liveTaskRunning()}:${workspaceChanging && !sessionWorkspaceSyncInFlight}`;
const renderProjectThreadList = (): string => {
  if (!projectThreadsSummaryReady) {
    return `<div class="project-list-skeleton" role="status" aria-live="polite" aria-busy="true">
      <div class="project-skeleton-row"><span class="project-skeleton-bar"></span></div>
      <div class="project-skeleton-row"><span class="project-skeleton-bar short"></span></div>
      <div class="project-skeleton-row"><span class="project-skeleton-bar"></span></div>
      <span class="project-skeleton-label">正在加载项目…</span>
    </div>`;
  }
  const activeProjectId = currentProjectId();
  const liveGroups = liveSessionProjectIds();
  return projectGroups().map((group) => {
    const open = !collapsedProjectIds.has(group.id) && (expandedProjectIds.has(group.id) || group.id === activeProjectId || liveGroups.has(group.id));
    const edit = group.id !== PROJECTLESS_ID
      ? `<button class="icon-button small project-edit-button" type="button" data-action="edit-project" data-project-id="${escapeHtml(group.id)}" title="${group.discovered ? '保存并编辑项目' : '编辑项目'}" aria-label="${group.discovered ? '保存并编辑项目' : '编辑项目'}"><i data-lucide="settings"></i></button>` : '';
    const rowCount = group.threads.length + groupSessions(group).length;
    const countLabel = rowCount ? `${rowCount} 个会话` : '暂无会话';
    const isProjectless = group.id === PROJECTLESS_ID;
    const headerIcon = isProjectless ? 'message-square' : (open ? 'folder-open' : 'folder');
    const quickAction = isProjectless
      ? `<button class="icon-button small project-quick-chat-button" type="button" data-action="new-projectless-task" title="新建未绑定项目的通用对话" aria-label="新建未绑定项目的通用对话"><i data-lucide="plus" aria-hidden="true"></i></button>`
      : '';
    return `<section class="project-group ${open ? 'open' : ''}${isProjectless ? ' project-group-projectless' : ''}" data-key="group:${escapeHtml(group.id)}" data-project-group="${escapeHtml(group.id)}" aria-label="${escapeHtml(group.name)}，${countLabel}">
      <div class="project-header-row"><button class="project-header" type="button" data-action="toggle-project" data-project-id="${escapeHtml(group.id)}" aria-expanded="${open}" aria-label="${escapeHtml(group.name)}，${open ? '收起' : '展开'}">
        <i data-lucide="${headerIcon}"></i>
        <span class="project-header-copy"><strong>${escapeHtml(group.name)}</strong></span>
        <i class="project-chevron" data-lucide="${open ? 'chevron-down' : 'chevron-right'}"></i>
      </button>${quickAction}${!isProjectless ? `<button class="icon-button small project-archive-button" type="button" data-action="archive-project" data-project-id="${escapeHtml(group.id)}" ${projectArchiveBlocked(group.id) ? 'disabled' : ''} title="${projectArchiveBlocked(group.id) ? '任务结束后可归档' : '归档项目（配置与会话保留）'}" aria-label="归档项目：${escapeHtml(group.name)}"><i data-lucide="archive" aria-hidden="true"></i></button>` : ''}${edit}</div>
      ${open ? projectThreadsHtml(group) : ''}
    </section>`;
  }).join('');
};

const threadListInputs = new WeakMap<HTMLElement, { threads: HarnessReadModel['threads']; activeId?: string; catalogKey: string; expansionKey: string; sessionKey: string; attentionKey: string; summaryReady: boolean }>();
const updateThreadList = (): void => {
  patchLiveRegion(app.querySelector('[data-archive-navigation]'), [threadArchives, projectArchives, threadArchiveNotice, activePage], renderArchiveNotice);
  const list = app.querySelector<HTMLElement>('[data-region="thread-list"]');
  if (!list) return;
  const navigationRail = app.querySelector<HTMLElement>('.navigation-rail');
  const railScrollTop = navigationRail?.scrollTop ?? 0;
  const previous = threadListInputs.get(list);
  const catalogKey = projectCatalog.map((project) => `${project.id}:${project.lastUsedAtMs}`).join('|');
  const expansionKey = projectExpansionKey();
  // Session rows live in the project groups now: status/progress/approval
  // changes must repaint the rail even when the thread catalog is unchanged.
  syncSelectedSession();
  syncTaskAttention();
  const open = openConversation();
  const attentionKey = `${activePage}:${settingsVisible ? 1 : 0}:${open.threadId ?? ''}:${open.sessionId ?? ''}:${[...unseenTaskIds].sort().join(',')}`;
  const sessionKey = `${sessionController.selectedId}::${[...sessionController.sessions.values()].map((session) =>
    `${session.clientSessionId}:${session.running ? 1 : 0}:${session.taskProgressMessage}:${sessionController.pendingApprovalCount(session)}:${sessionBoundThreadId(session) ?? ''}:${sessionProjectId(session)}:${session.model.activeRun?.state ?? ''}:${session.imageAttachments.length}:${session.model.activeRun?.title ?? session.lastSubmitReceipt?.prompt ?? sessionDraftText(session)}`).join('|')}`;
  if (previous?.threads === model.threads && previous.activeId === model.activeThreadId && previous.catalogKey === catalogKey && previous.expansionKey === expansionKey && previous.sessionKey === sessionKey && previous.attentionKey === attentionKey && previous.summaryReady === projectThreadsSummaryReady) return;
  const scrollTop = list.scrollTop;
  threadListInputs.set(list, { threads: model.threads, activeId: model.activeThreadId, catalogKey, expansionKey, sessionKey, attentionKey, summaryReady: projectThreadsSummaryReady });
  syncRegionContent(list, renderProjectThreadList() || '<div class="thread-empty">暂无已保存任务</div>', historyIcons);
  // Selecting a thread changes the active-row class and updates this list.
  // Restore the user's viewport so the sidebar does not jump to its top.
  list.scrollTop = scrollTop;
  requestAnimationFrame(() => {
    if (list.isConnected) list.scrollTop = scrollTop;
    if (navigationRail?.isConnected) navigationRail.scrollTop = railScrollTop;
  });
  if (navigationRail) navigationRail.scrollTop = railScrollTop;
};

const toggleProjectExpansion = (header: HTMLElement): void => {
  const projectId = header.dataset.projectId ?? '';
  const section = header.closest<HTMLElement>('.project-group');
  const list = section?.parentElement;
  const group = projectGroups().find((item) => item.id === projectId);
  if (!section || !list || !group) return;
  const navigationRail = list.closest<HTMLElement>('.navigation-rail');
  const scrollTop = list.scrollTop;
  const railScrollTop = navigationRail?.scrollTop ?? 0;
  const open = header.getAttribute('aria-expanded') !== 'true';
  if (open) {
    expandedProjectIds.add(projectId);
    collapsedProjectIds.delete(projectId);
  } else {
    expandedProjectIds.delete(projectId);
    collapsedProjectIds.add(projectId);
  }
  // Keep every header in place, including the focused button. Rebuilding the
  // whole list during a toggle discards focus and lets scroll anchoring jump.
  section.classList.toggle('open', open);
  header.setAttribute('aria-expanded', String(open));
  header.setAttribute('aria-label', `${group.name}，${open ? '收起' : '展开'}`);
  const headerIcon = projectId === PROJECTLESS_ID ? 'message-square' : (open ? 'folder-open' : 'folder');
  if (header.firstElementChild) header.firstElementChild.outerHTML = `<i data-lucide="${headerIcon}"></i>`;
  if (header.lastElementChild) header.lastElementChild.outerHTML = `<i class="project-chevron" data-lucide="${open ? 'chevron-down' : 'chevron-right'}"></i>`;
  if (open) section.insertAdjacentHTML('beforeend', projectThreadsHtml(group));
  else section.querySelector('.project-thread-list')?.remove();
  historyIcons(section);
  const previous = threadListInputs.get(list);
  if (previous) previous.expansionKey = projectExpansionKey();
  const restoreScroll = (): void => {
    if (list.isConnected) list.scrollTop = scrollTop;
    if (navigationRail?.isConnected) navigationRail.scrollTop = railScrollTop;
  };
  restoreScroll();
  requestAnimationFrame(restoreScroll);
};

let persistedNavigation = savedNavigation;
const persistNavigation = (): void => {
  const value = JSON.stringify({ page: activePage, threadId: model.activeThreadId ?? null,
    runId: model.activeRun?.runId ?? null, workspacePath: model.workspace.currentPath ?? null, scrollTop: transcriptScrollTop });
  if (value === persistedNavigation) return;
  try { localStorage.setItem('hmcodex.nav', value); persistedNavigation = value; } catch { /* storage may be unavailable */ }
};

const renderPrimaryNavigation = (): string => `
        <nav class="nav-list context-page-nav" aria-label="工作台导航">
          <div class="context-page-nav-title">功能导航</div>
          ${([
            ['workbench', 'layout-dashboard', '任务对话', '提需求、看回答'],
            ['schedules', 'calendar-clock', '定时任务', '自动周期执行任务'],
            ['runs', 'history', '历史任务', '查找过去的任务'],
            ['workspace', 'list-tree', '项目文件', '浏览文件内容'],
            ['memory', 'file', '技能与记忆', '想看时再打开'],
            ['safety', 'shield-check', '操作权限', '查看授权与审批'],
            ['diagnostics', 'heart-pulse', '设置与排查', '配置模型、查故障']
          ] as const).map(([page, icon, title, hint]) => {
            const pending = page === 'memory' ? pendingExperienceCount() : 0;
            const label = pending > 0 ? `${pending} 条待审核` : hint;
            const badge = pending > 0 ? `<em class="nav-count" data-experience-count>${pending}</em>` : '';
            return `<button type="button" class="nav-item ${activePage === page ? 'active' : ''}" data-action="navigate" data-page="${page}" ${activePage === page ? 'aria-current="page"' : ''}><i data-lucide="${icon}"></i><span><strong>${title}</strong><small>${label}</small></span>${badge}</button>`;
          }).join('')}
         </nav>`;

const renderTaskValueSummary = (): string => {
  const run = model.activeRun;
  const thread = model.threads.find((item) => item.id === model.activeThreadId);
  const terminal = !running && (!run || ['SUCCEEDED', 'FAILED', 'CANCELLED', 'QUARANTINED', 'PAUSED', 'PAUSED_UNSUPPORTED'].includes(run.state));
  const recoveryMode = threadRecoveryMode(thread);
  const resumable = recoveryMode === 'PLAN' || recoveryMode === 'PREPARATION';
  const recoveryBlock = threadRecoveryBlock(thread);
  const recoveryEvidenceConflict = Boolean(
    thread && (recoveryEvidenceConflictThreadId === thread.id || threadRecoveryEvidenceBlocker(thread))
  );
  const verificationRecovery = recoveryBlock?.reasonCode === 'VERIFICATION_SERVICE_UNAVAILABLE';
  const usage = model.modelUsage;
  const egress = model.modelEgress;
  const tokenCount = usage && usage.status === 'REPORTED' && Number.isInteger(usage.inputTokens)
    && Number.isInteger(usage.outputTokens) && usage.inputTokens >= 0 && usage.outputTokens >= 0
    ? usage.inputTokens + usage.outputTokens : undefined;
  const tokenLabel = tokenCount === undefined ? 'token 未报告' : `${tokenCount.toLocaleString('zh-CN')} token`;
  const usageLine = usage
    ? `${Number.isInteger(usage.calls) && usage.calls >= 0 ? `${usage.calls} 次调用` : '调用次数未报告'} · ${tokenLabel}`
    : '调用统计尚未读取';
  const cost = egress?.totals.actualCost;
  const costLine = !Number.isFinite(cost) ? '实际成本未知' : `实际成本 ${cost}`;
  const waitingForClarification = activeClarification();
  const failed = run ? run.state === 'FAILED' : thread?.state === 'FAILED';
  const taskRunId = verificationRunId();
  const externalEvidenceMissing = failed && model.timeline.some(item => item.runId === taskRunId
    && item.failureReasonCode === 'EXTERNAL_EVIDENCE_MISSING');
  const completed = run ? run.state === 'SUCCEEDED' : thread?.state === 'COMPLETED';
  const hasTask = Boolean(run || thread || historyView);
  // `running` stays true until the runtime process exits. After cancel that
  // lock must not keep the previous tool-progress sentence on screen.
  const liveCopy = showLiveTaskCopy();
  const settlingTerminal = running && clarificationRunEnded(run?.state);
  const state = waitingForClarification
    ? (waitingForClarification.submitting ? '正在提交你的说明' : '需要你补充说明')
    : liveCopy ? taskProgressMessage || runStateLabel(run?.state)
    : settlingTerminal ? runStateLabel(run?.state)
    : verificationRecovery ? '等待验证服务恢复'
    : recoveryBlock ? '这个任务可以继续'
    : externalEvidenceMissing ? '缺少外部资料'
    : completed ? '任务已完成' : failed ? '任务未完成'
    : terminal && recoveryMode === 'INVALID' ? '恢复进度无效'
    : run ? runStateLabel(run.state) : thread?.state === 'PAUSED' ? '任务已暂停'
    : hasTask ? '已保存的任务' : '还没有开始任务';
  const nextStep = waitingForClarification
    ? '在下方选择一个选项，或输入说明后发送。当前任务会接着做，不会另开一条，也不会把它当成操作批准。'
    : liveCopy ? '进展会自动更新。有需要你确认的操作时，会在下方单独提示。'
    : settlingTerminal ? runStateNextStep(run?.state)
    : verificationRecovery ? '执行证据已经保留。恢复验证服务后只重新验收，不会重放已经执行的动作。'
    : recoveryBlock ? '中断的那条命令不会重放。点「继续任务」，或在下方发送「继续」。Agent 会从当前文件接着把原任务做完。'
    : externalEvidenceMissing ? '可以查看对话中的已有结果。有可核实的来源时，补充链接或资料后继续提问。'
    : failed && terminal && recoveryMode === 'INVALID' ? '上次保存的恢复进度无效，无法直接断点继续。请查看对话中的失败原因，在下方重新输入任务目标即可从头开始。'
    : failed ? '先查看对话中的失败原因，再决定是否继续或重试。'
    : completed ? '回答在中间的对话区。可以把结果保存为文件。'
    : terminal && recoveryMode === 'INVALID' ? '上次保存的恢复进度无效，无法断点续跑。在下方重新输入或重发目标即可重新开始。'
    : terminal && recoveryMode === 'PREPARATION' ? '上次在准备阶段中断。继续后，模型会结合已保存的任务和你的新消息决定下一步。'
    : terminal && resumable ? '有已保存的任务进度，可以从上次中断的地方继续。'
    : hasTask ? '可以查看已有回答；要提出新需求，请在下方输入。'
    : '在中间下方输入要完成的事情，例如“总结这个项目的功能”，然后发送。';
  const stateTone = completed ? 'active' : recoveryBlock ? 'pending' : failed ? 'failed' : 'pending';
  const budgetLabel = [
    taskBudget.maxTokens ? `${taskBudget.maxTokens.toLocaleString('zh-CN')} token` : 'token 未限额',
    taskBudget.maxToolRounds ? `${taskBudget.maxToolRounds} 轮工具` : '工具轮数未限额',
    taskBudget.maxCost !== undefined ? `费用 ≤ ${taskBudget.maxCost}` : '费用未限额'
  ].join(' · ');
  const actionRow = (action: string, title: string, hint: string, disabled = false, primary = false): string =>
    `<button class="task-action-row ${primary ? 'task-action-primary' : ''}" data-action="${action}" ${disabled ? 'disabled' : ''}><span><strong>${escapeHtml(title)}</strong><small>${escapeHtml(hint)}</small></span><span aria-hidden="true">›</span></button>`;
  const forceResumeAction = !recoveryBlock && !externalEvidenceMissing && recoveryEvidenceConflict && terminal
    ? actionRow('force-resume-task', '降级强制续跑', '跳过异常或被占用的历史写入证据，基于当前工作区继续任务', false, true)
    : '';
  const continueAction = !recoveryBlock && !recoveryEvidenceConflict && !externalEvidenceMissing && resumable && terminal
    ? actionRow('continue-task', recoveryMode === 'PREPARATION' ? '重新规划并继续' : '继续上次任务', '把当前输入和已保存的任务交给模型，由模型决定下一步', false, !failed)
    : '';
  const retryAction = !recoveryBlock && !externalEvidenceMissing && failed && (recoveryMode !== 'INVALID' || recoveryEvidenceConflict) && terminal
    ? actionRow('retry-task', '重试任务', recoveryEvidenceConflict ? '跳过异常恢复证据，基于当前工作区重新继续' : '把当前输入和已保存的任务交给模型重试') : '';
  // The interrupted command is not replayed. Continue runs the original task
  // from the current files.
  const recoveryBlockAction = recoveryBlock && terminal
    ? verificationRecovery
      ? `<div class="panel-card" data-recovery-block>
          <p class="panel-note">等待验证步骤：${escapeHtml(recoveryBlock.stepIds.join('、'))}。执行证据已保留。</p>
        </div>`
        + actionRow('retry-verification', '仅重试验证', '恢复验证服务后重新验收，不重放执行动作', false, true)
      : `<div class="panel-card" data-recovery-block>
          <p class="panel-note">中断步骤：${escapeHtml(recoveryBlock.stepIds.join('、'))}。继续后从这些步骤的当前结果接着做。</p>
        </div>`
        + actionRow('recover-uncertain-task', '继续任务', '从当前文件接着做完，不重放结果不明的命令', false, true)
        + actionRow('new-task-from-blocked', '另开新任务', '保留这次记录；新任务不继承中断的检查点')
    : '';
  const title = run?.title ?? (thread?.title && !/^Thread\s+[a-f\d]+$/i.test(thread.title) ? thread.title : undefined);
  return `<section class="context-section task-value-section" aria-label="当前任务与下一步">
          ${isThreadArchived(model.activeThreadId) ? `<div class="panel-next-step">此会话已归档。发送新消息或继续任务时会自动恢复。<button class="governance-button" data-action="restore-thread" data-thread-id="${escapeHtml(model.activeThreadId!)}">恢复到列表</button></div>` : ''}
          ${liveCopy && !waitingForClarification ? '' : `<div class="section-heading"><h3>现在需要做什么</h3></div>
          <div class="task-guidance task-guidance-${stateTone}">
            <strong>${escapeHtml(state)}</strong>
            ${waitingForClarification ? `<p class="task-current-goal">${escapeHtml(waitingForClarification.question)}</p>` : title ? `<p class="task-current-goal">${escapeHtml(title)}</p>` : ''}
            <p>${escapeHtml(nextStep)}</p>
          </div>`}
          ${!hasTask && !running ? actionRow('focus-task-input', '输入任务需求', '告诉 Agent 你想得到什么结果', false, true) : ''}
          ${externalEvidenceMissing && terminal ? actionRow('focus-task-input', '补充外部资料', '在对话框发送可核实的链接或资料', false, true) : ''}
          ${forceResumeAction}
          ${continueAction}
          ${retryAction}
          ${recoveryBlockAction}
          ${hasTask ? actionRow('export-task-result', taskExportBusy ? '正在导出会话…' : '导出会话', running ? '保存目前已有的回答和审计记录（Markdown）' : '将回答和审计记录导出为 Markdown 文件', taskExportBusy) : ''}
          ${thread ? `<button class="task-action-row" data-action="open-task-diagnosis" data-thread-id="${escapeHtml(thread.id)}"><span><strong>定位当前任务问题</strong><small>启动只读问题定位子Agent，生成可转发给开发者的脱敏根因报告</small></span><span aria-hidden="true">›</span></button>` : ''}
          ${taskActionNotice ? `<div class="settings-message settings-message-success" role="status">${escapeHtml(taskActionNotice)}</div>` : ''}
          ${taskExportNotice ? `<div class="settings-message ${taskExportNotice.error ? 'settings-message-error' : 'settings-message-success'}" role="status" aria-live="polite" data-task-export-notice>${escapeHtml(taskExportNotice.text)}</div>` : ''}
          ${panelDetails('task:options', '用量限制与执行依据', `
            ${actionRow('set-task-budget', '设置任务用量上限', '限制模型用量、工具轮数和费用')}
            <p class="panel-note">当前设置：${escapeHtml(budgetLabel)}</p>
            ${hasTask ? actionRow('view-decisions', '查看执行依据', '了解 Agent 为什么选择这些步骤和模型') : ''}
            <p class="panel-note">所有任务累计用量（非本次任务）：${escapeHtml(usageLine)} · ${escapeHtml(costLine)}</p>`)}
        </section>`;
};

const renderContextContent = (): string => {
  const workspaceTitle = model.workspace.rootLabel || '默认工作区';
  const workspacePath = workspaceDisplayPath(model.workspace.rootPath, workspaceTitle, model.workspace.currentPath);
  const controlled = model.composer.mode === 'CONTROLLED';
  const runtimeRoute = model.runtime.model
    ? `${model.runtime.model.provider} 服务 · ${model.runtime.model.model}`
    : model.runtime.platform === 'WINDOWS' ? '模型路由未读取' : 'Web 预览无本地模型';
  const runtimeHealth = model.runtime.runtimeReady === true ? '健康检查通过'
    : model.runtime.platform === 'WINDOWS' ? '等待健康检查' : '演示运行时';
  const runtimeConfig = model.runtime.platform === 'WINDOWS'
    ? model.runtime.configLoaded ? '已加载用户模型配置' : '使用内置模型默认值'
    : '不读取本地模型配置';
  const contextSidecar = model.runtime.contextSidecar;
  const contextSidecarState = contextSidecarStateLabel(contextSidecar?.state);
  const contextSidecarDetail = contextSidecar?.errorCode ? ` · ${reasonDisplayLabel(contextSidecar.errorCode)}`
    : contextSidecar?.managed && contextSidecar.pid ? ` · 进程号 ${contextSidecar.pid}` : '';
  return `
        ${renderPrimaryNavigation()}
        <div class="context-header">
          <div>
            <h2>任务 Agent</h2>
            <p class="panel-note">先看下一步，需要时再展开工具。</p>
          </div>
           <button class="icon-button mobile-context-close" data-action="toggle-context" title="关闭" aria-label="关闭上下文面板"><i data-lucide="x-circle"></i></button>
         </div>

        ${model.approvals.some(approval => approval.state === 'REQUESTED') ? `<section class="context-section pending-approval-section" data-pending-approvals tabindex="-1">
          <h3>需要你确认的操作</h3>
          <p class="panel-purpose">逐项核对要执行的内容和影响范围，再选择批准或拒绝。每次批准只针对对应操作。</p>
          ${model.approvals.filter(approval => isPendingApprovalSection(approval.state)).map(renderApprovalCard).join('')}
        </section>` : ''}

        ${renderTaskValueSummary()}

        <div class="context-section-label"><h3>需要时使用</h3><p>点击入口展开，任务运行时也可以查看。</p></div>
        ${contextGroup('tools:workspace', '查看项目文件', '确认 Agent 正在读取哪个项目，浏览文件内容。', `<section class="context-section workspace-section">
          <div class="section-heading">
            <div>
              <span class="section-kicker">当前项目</span>
              <h3 title="${escapeHtml(workspacePath)}">${escapeHtml(model.workspace.rootLabel)}</h3>
            </div>
            ${model.workspace.granted && model.workspace.currentPath
              ? '<button class="icon-button small" data-action="workspace-up" title="返回上级" aria-label="返回上级"><i data-lucide="arrow-left"></i></button>'
              : ''}
          </div>
          ${panelPurpose('Agent 只能看到这个文件夹里的内容。点击文件查看详情，点击文件夹进入目录。')}
          <div class="workspace-path" title="${escapeHtml(workspacePath)}">${escapeHtml(workspacePath)}</div>
          <div class="workspace-list" data-scroll-anchor="workspace-list">${renderWorkspaceEntries()}</div>
        </section>

        ${renderSelectedFile()}`, workspaceTitle)}

        ${contextGroup('tools:memory', '让 Agent 记住有用记忆', '写下来就生效。想看的时候再打开，不对的可以停止使用。', renderGovernance('memory'), `${reviewableExperiences().filter((item) => experienceInEffect(item)).length} 条已生效`, undefined, true)}

        ${contextGroup('tools:permissions', 'Agent 能做什么', '当前 Agent 可以访问哪些功能，哪些需要你确认。', `<section class="context-section capability-section">
          <div class="section-heading">
            <div><span class="section-kicker">安全设置</span><h3>当前允许的操作</h3></div>
          </div>
          ${panelPurpose('执行命令或修改文件前，会先询问你是否同意。')}
          <dl class="capability-list">
            <div><dt>读文件</dt><dd class="${model.workspace.granted ? 'capability-on' : ''}"><i data-lucide="${model.workspace.granted ? 'check-circle-2' : 'x-circle'}"></i>${model.workspace.granted ? '已允许' : '未授权'}</dd></div>
            <div><dt>执行命令</dt><dd class="${controlled ? 'capability-on' : ''}"><i data-lucide="${controlled ? 'check-circle-2' : 'x-circle'}"></i>${controlled ? '需要你确认' : '已关闭'}</dd></div>
            <div><dt>改文件</dt><dd class="${controlled ? 'capability-on' : ''}"><i data-lucide="${controlled ? 'check-circle-2' : 'x-circle'}"></i>${controlled ? '需要你确认' : '已关闭'}</dd></div>
            <div><dt>访问网络</dt><dd class="${controlled && networkAccessSummary(controlledNetworkTargets.text, controlledNetworkTargets.parsed, controlledNetworkTargets.error).open ? 'capability-on' : ''}"><i data-lucide="${controlled && networkAccessSummary(controlledNetworkTargets.text, controlledNetworkTargets.parsed, controlledNetworkTargets.error).open ? 'check-circle-2' : 'x-circle'}"></i>${controlled ? escapeHtml(networkAccessSummary(controlledNetworkTargets.text, controlledNetworkTargets.parsed, controlledNetworkTargets.error).label) : '已关闭'}</dd></div>
          </dl>
          ${controlled ? panelDetails('network-targets', '设置网络访问范围（高级）', `
            ${panelPurpose('留空时默认可访问公网，由模型判断该不该打开这个网址。填写 JSON 后只允许列出的网站。写 [] 则关闭网络。本机、内网和云元数据地址始终拒绝。')}
            <div class="network-target-editor">
              <label for="network-targets-input">网站名单（JSON，留空=公网由模型选择，[]=关闭）</label>
              <input id="network-targets-input" data-role="network-targets" type="text" spellcheck="false"
                placeholder='[{"host":"api.example.com","port":443,"scheme":"https","methods":["GET"]}]'
                value="${escapeHtml(controlledNetworkTargets.text)}" />
              ${controlledNetworkTargets.error ? `<div class="network-target-error">${escapeHtml(controlledNetworkTargets.error)}</div>` : ''}
            </div>`) : ''}
          <button class="governance-button" data-action="navigate" data-page="safety">查看审批记录和详细权限</button>
          ${panelDetails('permissions:past', '查看已处理的请求', model.approvals.filter(approval => isPastApprovalList(approval.state)).map(renderApprovalCard).join('') || '<p class="empty-note">暂无已处理的请求。</p>')}
        </section>`, '执行命令或修改文件前，会先询问你是否同意。')}}

        ${contextGroup('tools:troubleshooting', '遇到问题 / 查看执行细节', '查操作记录、模型选择依据和连接状态，帮助定位失败原因。', `
        <button class="governance-button" data-action="navigate" data-page="diagnostics">打开模型设置与故障排查</button>
        ${contextGroup('section:execution', '操作有没有执行成功', '查看请求、审批和授权使用记录。', `<section class="context-section execution-state-section">
          <div class="section-heading">
            <div><span class="section-kicker">审批与执行</span><h3>操作处理记录</h3></div>
            <button class="icon-button small" data-action="refresh-execution-state" title="刷新执行状态" aria-label="刷新执行状态"><i data-lucide="rotate-ccw-clock"></i></button>
          </div>
          ${panelPurpose('每条记录写明当时要做什么、在哪个目录，以及为什么同意、拒绝或取消。')}
          ${executionRecords.length === 0
            ? '<div class="empty-note">暂无已保存的动作请求、审批或一次性授权</div>'
            : `<div class="execution-record-list">${executionRecords.slice(-12).reverse().map((record) => {
              const copy = executionRecordCopy(record);
              return `
              <div class="execution-record">
                <div class="execution-record-heading"><strong>${executionTypeLabel(record.recordType)}</strong><span>${escapeHtml(executionStateLabel(record.state))}</span></div>
                <div class="execution-record-meta">${escapeHtml(copy.action)} · ${escapeHtml(panelDate(record.updatedAtMs))}</div>
                ${copy.detail}
                ${panelDetails(`execution:${record.recordId}`, '查看来源与授权详情', panelFields([['记录编号', record.recordId], ['操作编号', record.operationId], ['任务编号', record.runId], ['有效期', record.expiresAt ? panelDate(record.expiresAt) : '未提供']]) + panelSources(record.runId))}
              </div>`;
            }).join('')}</div>`}
        </section>`, `${executionRecords.length} 条记录`)}

        ${contextGroup('section:decisions', '为什么这样执行', '决策记录已移到设置「模型与路由」。', ((reasonRunId) => `<button type="button" class="governance-button" data-action="view-route-reason" data-run-id="${escapeHtml(reasonRunId ?? '')}" ${reasonRunId ? '' : 'disabled aria-disabled="true" title="此会话没有路由记录"'}>在设置中查看</button>`)(selectedThreadRuntimeRunId()), `${model.decisions.length} 条记录`)}

        ${model.supportBundle ? contextGroup('section:support', '调用统计与诊断资料', '查看调用消耗、诊断信息，供排查或联系维护人员时使用。', renderSupportBundle()) : ''}

        ${contextGroup('section:runtime', '模型和本地服务连接正常吗', '检查模型配置、本地服务和记忆存储的状态。', `<section class="context-section runtime-section">
          <div class="section-heading"><div><span class="section-kicker">运行时</span><h3>运行时</h3></div></div>
          ${panelPurpose('查看本地服务、模型连接和记忆存储是否就绪。遇到连接问题可前往设置与诊断。')}
          <div class="runtime-line"><i data-lucide="terminal-square"></i><span>${model.runtime.platform === 'WINDOWS' ? 'Windows 本地运行时' : 'Web 预览'}</span></div>
          <div class="runtime-line"><i data-lucide="heart-pulse"></i><span>${escapeHtml(runtimeHealth)}</span></div>
          ${model.runtime.buildId ? `<div class="runtime-line"><i data-lucide="package"></i><span>当前构建 ${escapeHtml(model.runtime.buildId)}</span></div>` : ''}
          <div class="runtime-line"><i data-lucide="cpu"></i><span title="${escapeHtml(runtimeRoute)}">${escapeHtml(runtimeRoute)}</span></div>
          <div class="runtime-line"><i data-lucide="file-cog"></i><span>${escapeHtml(runtimeConfig)}</span></div>
          <div class="runtime-line"><i data-lucide="database"></i><span title="${escapeHtml(contextSidecar?.state ?? 'LOCAL')} ">本地记忆日志 · ${escapeHtml(contextSidecarState)}${escapeHtml(contextSidecarDetail)}</span></div>
          ${panelDetails('runtime-version', '查看技术版本', `<span data-projection-version>界面数据版本 ${model.projectionVersion}</span>`)}
          <button class="governance-button" data-action="navigate" data-page="diagnostics">打开设置与诊断</button>
        </section>`)}`)}

        ${contextGroup('tools:maintenance', '高级管理', '管理插件、整理历史记忆、评估 Agent 改进方案。通常由维护人员使用。', renderGovernance('maintenance'))}
`;
};

const setTextIfChanged = (element: Node | null, text: string): void => {
  if (element && element.textContent !== text) element.textContent = text;
};
const refreshModeControls = (): void => {
  const version = app.querySelector<HTMLElement>('.version-label');
  setTextIfChanged(version, `v${model.runtime.version}`);
  const { loading, saving, error } = accessController.state;
  const full = accessController.mode === 'FULL_ACCESS';
  const busy = loading || saving || !desktopBridge.isNative();
  const note = app.querySelector<HTMLElement>('.composer-note');
  setTextIfChanged(note, full ? ACCESS_COMPOSER_NOTE_ON : '执行命令或修改文件前，会先询问你是否同意。');
  app.querySelectorAll<HTMLElement>('[data-action="access-mode"]').forEach((button) => {
    setTextIfChanged(button, full ? ACCESS_PILL_ON : ACCESS_PILL_OFF);
    button.classList.toggle('is-on', full);
    if (button instanceof HTMLButtonElement) button.disabled = busy;
    button.setAttribute('aria-pressed', String(full));
    button.title = error ?? '';
  });
  const statusSpan = app.querySelector<HTMLElement>('[data-access-mode-status]');
  if (statusSpan) {
    setTextIfChanged(statusSpan, `当前状态：${full ? ACCESS_PILL_ON : ACCESS_PILL_OFF}${error ? ` · ${error}` : ''}${busy ? ' · 处理中' : ''}`);
  }
  // A body-anchored popover outlives the app render — keep its switch in sync.
  const popover = document.querySelector<HTMLElement>('.access-popover');
  const popSwitch = popover?.querySelector<HTMLButtonElement>('.access-switch');
  if (popSwitch) {
    popSwitch.setAttribute('aria-checked', String(full));
    popSwitch.classList.toggle('is-on', full);
    popSwitch.disabled = busy;
  }
  const popLabel = popover?.querySelector<HTMLElement>('.access-popover-row span');
  if (popLabel) setTextIfChanged(popLabel, full ? ACCESS_PILL_ON : ACCESS_PILL_OFF);
};

const timelineRowItem = new WeakMap<HTMLElement, TimelineRenderEntry>();
const timelineRowHooks = {
  reuse: (element: HTMLElement, entry: TimelineRenderEntry): boolean =>
    sameTimelineRenderEntry(timelineRowItem.get(element), entry),
  bind: (element: HTMLElement, entry: TimelineRenderEntry): void => { timelineRowItem.set(element, entry); }
};
const groupHistoryEntries = (items: TimelineItem[]): TimelineRenderEntry[] =>
  groupConversationTimelineEntries(items, { liveTaskActive: false, labelForTool: toolDisplayLabel });
const ensureHistoryShell = (region: HTMLElement): HTMLElement => {
  let list = region.querySelector<HTMLElement>('[data-history-items]');
  if (!list) {
    region.innerHTML = `<div data-history-status role="status"></div>
      <button class="secondary-button" data-action="history-older"><i data-lucide="history"></i><span>加载更早记录</span></button>
      <div class="timeline" data-history-items></div>`;
    historyIcons(region);
    list = region.querySelector<HTMLElement>('[data-history-items]')!;
  }
  return list;
};
const sameTimelineItems = (left: TimelineItem[], right: TimelineItem[]): boolean => {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false;
  return true;
};
/** Detach the open history transcript so another task can take the middle pane. */
const parkHistoryTranscript = (): void => {
  const view = historyView;
  const list = app?.querySelector<HTMLElement>('[data-history-items]');
  if (!view || view.loading || !list) return;
  const visible = model.timeline.filter(isConversationTimelineItem);
  const entries = groupHistoryEntries(visible);
  const rows = [...list.children].filter((node): node is HTMLElement =>
    node instanceof HTMLElement && node.classList.contains('timeline-item'));
  if (rows.length === 0 || rows.length !== entries.length) return;
  if (rows.some((row, index) => row.dataset.key !== entries[index]?.key || !sameTimelineRenderEntry(timelineRowItem.get(row), entries[index]))) return;
  const holder = document.createElement('div');
  for (const row of rows) holder.appendChild(row);
  parkedHistory.delete(view.threadId);
  parkedHistory.set(view.threadId, { items: visible, holder });
  while (parkedHistory.size > PARKED_HISTORY_LIMIT) {
    const oldest = parkedHistory.keys().next().value;
    if (oldest === undefined) break;
    parkedHistory.delete(oldest);
  }
};
const renderHistoryView = (timelineItems = model.timeline): void => {
  const view = historyView;
  if (!view || activePage !== 'workbench') return;
  updateThreadList();
  refreshComposerCache();
  refreshModeControls();
  const region = app.querySelector<HTMLElement>('[data-region="conversation"]');
  if (!region) return;
  syncFunctionArea();
  app.querySelectorAll<HTMLElement>('[data-action="navigate"]').forEach((button) => {
    button.classList.toggle('active', button.dataset.page === activePage);
  });
  if (!settingsVisible) {
    app.querySelector('.settings-backdrop')?.remove();
    const shell = app.querySelector<HTMLElement>('.app-shell');
    if (shell) shell.inert = false;
  }
  ensureHistoryShell(region);
  region.setAttribute('aria-busy', String(view.loading));
  const threadRoot = model.threads.find((thread) => thread.id === view.threadId)?.cwd;
  const workspaceHint = threadRoot && model.workspace.rootPath && !sameProjectWorkspace(threadRoot, model.workspace.rootPath)
    ? '当前工作区与此历史会话不同，发送将在当前目录创建新会话；如需续接，请先打开原目录再选择此会话。' : '';
  const responseHint = model.timeline.some((item) => item.title === '任务完成' && item.body.includes('本地没有可恢复的模型回复正文'))
    ? '此页部分旧任务未保存模型回复正文，现有运行记录无法还原原回复。' : '';
  region.querySelector('[data-history-status]')!.textContent = view.error ?? (view.loading ? '正在加载历史会话…' : [workspaceHint, responseHint].filter(Boolean).join(' ') || (model.timeline.length ? '' : '暂无可显示的历史记录'));
  const older = region.querySelector<HTMLButtonElement>('[data-action="history-older"]')!;
  older.hidden = !view.hasMore && !view.error;
  older.disabled = view.loading || view.loadingOlder;
  older.querySelector('span')!.textContent = view.loadingOlder ? '正在加载…' : view.error ? '重试加载' : '加载更早记录';
  // History shows the same conversation items as the live view: lifecycle /
  // audit STATUS rows (任务已创建、任务进度、已准备角色上下文 …) stay in the data
  // but are not rendered. eventId / sequence / digest stay on the items for export and audit.
  const historyItems = region.querySelector<HTMLElement>('[data-history-items]')!;
  const visibleHistory = timelineItems.filter(isConversationTimelineItem);
  syncKeyedList(historyItems, groupHistoryEntries(visibleHistory), (entry) => entry.key, timelineEntryHtml, historyIcons, timelineRowHooks);
  const emptyHistory = historyItems.querySelector('[data-history-empty]');
  if (visibleHistory.length === 0 && !view.loading) {
    if (!emptyHistory) {
      const placeholder = document.createElement('div');
      placeholder.className = 'timeline-empty';
      placeholder.dataset.historyEmpty = '';
      placeholder.setAttribute('role', 'status');
      placeholder.textContent = '此会话没有对话内容';
      historyItems.append(placeholder);
    }
  } else {
    emptyHistory?.remove();
  }
  const composer = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
  const clarificationHost = app.querySelector<HTMLElement>('[data-clarification-host]');
  if (clarificationHost && !activeClarification() && clarificationHost.innerHTML !== '') clarificationHost.innerHTML = '';
  if (composer) {
    // Directory reads must not flash this box closed. A live task stays open
    // even when the run projection has marked the composer disabled.
    setDisabledIfChanged(composer, !model.composer.enabled && !composerFollowUpOpen());
    const placeholder = showLiveTaskCopy()
      ? '可以继续补充：点「插队」立即注入当前任务，点「发送」在任务结束后继续。'
      : model.composer.placeholder;
    if (composer.placeholder !== placeholder) composer.placeholder = placeholder;
  }
  const send = app.querySelector<HTMLButtonElement>('.composer .send-button');
  if (send) setDisabledIfChanged(send, composerInputLocked());
  syncComposerAttachments();
  app.querySelectorAll<HTMLButtonElement>('[data-action="open-workspace"]').forEach((button) => {
    button.disabled = running || workspaceChanging;
  });
  const stop = app.querySelector<HTMLButtonElement>('.composer-stop');
  if (stop) stop.disabled = true;
  const steer = app.querySelector<HTMLButtonElement>('.composer-steer');
  if (steer) { steer.hidden = true; steer.disabled = true; }
  const status = app.querySelector<HTMLElement>('.run-status');
  if (status) status.textContent = (showLiveTaskCopy() ? taskProgressMessage : '') || (clarificationRunEnded(model.activeRun?.state) ? runStateLabel(model.activeRun?.state) : '') || (view.loading ? '正在加载历史会话…' : '历史会话');
  const connection = app.querySelector<HTMLElement>('.connection-status');
  if (connection) {
    connection.className = `connection-status ${model.connection.state === 'READY' ? 'status-ready' : model.connection.state === 'ERROR' ? 'status-error' : 'status-waiting'}`;
    const label = connection.lastChild;
    if (label?.nodeType === Node.TEXT_NODE) label.textContent = model.connection.label;
  }
  setTextIfChanged(
    app.querySelector<HTMLElement>('.brand-row strong + span'),
    model.runtime.platform === 'WINDOWS' ? 'Windows 本地运行时' : 'Web 预览'
  );
  setTextIfChanged(app.querySelector<HTMLElement>('.version-label'), `v${model.runtime.version}`);
  refreshWorkspaceChrome();
  syncComposerModelPicker();
  const context = app.querySelector<HTMLElement>('.context-panel');
  if (context) patchLiveRegion(context, contextPanelInputs(), renderContextContent);
};

const renderWorkspaceEntries = (): string => {
  if (!model.workspace.granted) {
    return `
      <div class="empty-state compact-empty">
        <i data-lucide="folder-open"></i>
        <p>正在加载默认工作区，可以直接开始分析，必要的修改会逐项请求审批。</p>
      </div>`;
  }
  if (model.workspace.entries.length === 0) {
    return '<div class="inline-empty">此目录为空</div>';
  }
  return model.workspace.entries
    .map(
      (entry) => `
        <button class="workspace-entry" data-entry-path="${escapeHtml(entry.relativePath)}" data-entry-kind="${escapeHtml(entry.kind)}">
          <i data-lucide="${entry.kind === 'DIRECTORY' ? 'folder' : 'file'}"></i>
          <span class="workspace-entry-name">${escapeHtml(entry.name)}</span>
          <span class="workspace-entry-size">${entry.kind === 'FILE' ? formatBytes(entry.sizeBytes) : ''}</span>
          ${entry.kind === 'DIRECTORY' ? '<i data-lucide="chevron-right" class="entry-chevron"></i>' : ''}
        </button>`
    )
    .join('');
};

const renderSelectedFile = (): string => {
  const file = model.workspace.selectedFile;
  if (!file) return '';
  const lowerPath = file.relativePath.toLowerCase();
  const isHtmlPreview = !file.binary && !file.truncated && (lowerPath.endsWith('.html') || lowerPath.endsWith('.htm'));
  const isSvgPreview = !file.binary && !file.truncated && lowerPath.endsWith('.svg');
  const sanitizedSvg = isSvgPreview ? sanitizeInlineDiagramSvg(file.content) : null;
  const isImagePreview = INLINE_IMAGE_EXT_RE.test(lowerPath);
  const isPptx = lowerPath.endsWith('.pptx');
  const isVideo = lowerPath.endsWith('.mp4') || lowerPath.endsWith('.webm');
  const companionHtmlPath = isPptx
    ? file.relativePath.replace(/\.pptx$/iu, '-preview.html')
    : isVideo
      ? file.relativePath.replace(/\.(?:mp4|webm)$/iu, '.html')
      : isSvgPreview
        ? file.relativePath.replace(/\.svg$/iu, '.html')
        : '';
  const hasCompanionPreview = Boolean(
    companionHtmlPath && model.workspace.entries.some((entry) => entry.kind === 'FILE' && entry.relativePath.toLowerCase() === companionHtmlPath.toLowerCase())
  );
  const fullWorkspaceFilePath = model.workspace.rootPath
    ? `${model.workspace.rootPath.replace(/[\\/]+$/u, '')}${model.workspace.rootPath.includes('\\') ? '\\' : '/'}${file.relativePath.replace(/[\\/]+/gu, model.workspace.rootPath.includes('\\') ? '\\' : '/')}`
    : file.relativePath;
  const activeWsVideo = isVideo && workspaceVideoPreview?.path === file.relativePath ? workspaceVideoPreview : null;
  const activeWsImage = isImagePreview && workspaceImagePreview?.path === file.relativePath ? workspaceImagePreview : null;
  const preview = isHtmlPreview
    ? `<div class="artifact-preview-frame-wrap">
        <iframe class="artifact-html-preview" sandbox="allow-scripts" referrerpolicy="no-referrer" title="${escapeHtml(file.relativePath)}" srcdoc="${escapeHtml(file.content)}" style="width:100%;min-height:420px;border:1px solid var(--border-subtle,#d7dde8);border-radius:8px;background:#fff;"></iframe>
      </div>
      <details class="artifact-source-toggle"><summary>查看 HTML 源码</summary><pre>${escapeHtml(file.content)}</pre></details>`
    : sanitizedSvg
      ? `<div class="artifact-svg-preview">${sanitizedSvg}</div>
        ${hasCompanionPreview ? `<div class="timeline-artifact-buttons" style="margin-bottom:8px;"><button type="button" class="secondary-action" data-open-workspace-file="${escapeHtml(companionHtmlPath)}">打开交互式方案图（${escapeHtml(companionHtmlPath)}）</button></div>` : ''}
        <details class="artifact-source-toggle"><summary>查看 SVG 源码</summary><pre>${escapeHtml(file.content)}</pre></details>`
      : isImagePreview
        ? `<div class="artifact-image-preview">
            ${activeWsImage?.url
              ? `<img src="${escapeHtml(activeWsImage.url)}" alt="${escapeHtml(file.relativePath)}" />`
              : activeWsImage?.error
                ? `<div class="binary-notice">${escapeHtml(activeWsImage.error)}</div>`
                : `<div class="binary-notice">${activeWsImage?.loading ? '正在载入图片预览…' : '图片文件已就绪，可直接打开查看。'}</div>`}
          </div>
          ${desktopBridge.isNative() ? `<div class="timeline-artifact-buttons" style="margin-top:8px;"><button type="button" class="secondary-action" data-action="open-artifact-path" data-artifact-path="${escapeHtml(fullWorkspaceFilePath)}">使用系统查看器打开</button></div>` : ''}`
        : isVideo
          ? `<div class="artifact-video-preview-wrap">
              ${activeWsVideo?.url
                ? `<video class="artifact-video-player" controls playsinline preload="metadata" src="${escapeHtml(activeWsVideo.url)}" style="width:100%;max-height:420px;border-radius:8px;background:#000;"></video>`
                : activeWsVideo?.error
                  ? `<div class="binary-notice">${escapeHtml(activeWsVideo.error)}</div>`
                  : `<div class="binary-notice">${activeWsVideo?.loading ? '正在载入视频预览…' : '视频文件已就绪，可直接打开播放。'}</div>`}
              <div class="timeline-artifact-buttons" style="margin-top:8px;">
                ${desktopBridge.isNative() ? `<button type="button" class="secondary-action" data-action="open-artifact-path" data-artifact-path="${escapeHtml(fullWorkspaceFilePath)}">使用系统播放器打开</button>` : ''}
                ${hasCompanionPreview ? `<button type="button" class="secondary-action" data-open-workspace-file="${escapeHtml(companionHtmlPath)}">打开交互母带预览（${escapeHtml(companionHtmlPath)}）</button>` : ''}
              </div>
            </div>`
          : file.binary
            ? `<div class="binary-notice">二进制文件仅显示元数据，未载入正文。${hasCompanionPreview ? ` <button type="button" class="secondary-action" data-open-workspace-file="${escapeHtml(companionHtmlPath)}">打开内置幻灯片预览（${escapeHtml(companionHtmlPath)}）</button>` : ''}</div>`
            : `<pre>${escapeHtml(file.content)}</pre>`;
  return `
    <section class="file-preview" aria-label="文件预览">
      <div class="section-heading file-heading">
        <div>
          <span class="section-kicker">${isHtmlPreview || sanitizedSvg ? '交互产物预览' : isImagePreview ? '图片预览' : '只读预览'}</span>
          <h3>${escapeHtml(file.relativePath)}</h3>
        </div>
        <span class="file-size">${formatBytes(file.totalBytes)}${file.truncated ? ' · 已截断' : ''}</span>
      </div>
      ${preview}
      ${panelDetails(`file:${file.relativePath}`, '文件校验信息', panelPurpose('摘要用于比对文件内容是否变化。') + panelFields([['内容摘要', file.contentDigest]]))}
    </section>`;
};

const exportData = async (scope: string): Promise<void> => {
  if (desktopBridge.isNative() && (anyTaskRunning() || liveTaskRunning())) {
    exportNotice = '当前有任务正在运行，请等任务完成或取消后再导出数据。';
    render();
    return;
  }
  exportNotice = '正在导出…'; render();
  try {
    const result = await desktopBridge.exportData(scope);
    exportNotice = result.ok ? `导出完成：${result.output ?? '已生成文件'}` : `导出未完成：${result.error ?? '未知错误'}`;
  } catch (error) { exportNotice = `导出未完成：${error instanceof Error ? error.message : String(error)}`; }
  render();
};

const exportTaskResult = async (): Promise<void> => {
  if (taskExportBusy) return;
  // Capture selection once: changing conversations during an export must not
  // mix replies or verification evidence from another task into the file.
  const snapshot = model;
  const threadId = snapshot.activeThreadId;
  const thread = snapshot.threads.find(item => item.id === threadId);
  let runId = snapshot.activeRun || threadId || focusedRunId ? verificationRunId() : undefined;
  const partial = running;
  const title = (snapshot.activeRun?.title ?? thread?.title ?? '任务结果').replace(/[\r\n]+/g, ' ');
  const exportedAt = new Date();
  const report = (text: string, error = false): void => {
    taskExportNotice = { text, error };
    render();
    patchLiveRegion(app.querySelector('.context-panel'), contextPanelInputs(), renderContextContent);
  };
  taskExportBusy = true;
  report('正在整理当前任务结果…');
  try {
    if (historyView?.loading) throw new Error('会话仍在加载，请加载完成后再导出。');
    if (!threadId && !runId) throw new Error('请先选择已有运行记录的会话，再导出结果。');
    let items = snapshot.timeline.filter(item => Boolean(runId) && item.runId === runId);
    if (desktopBridge.isNative() && threadId && !partial) {
      const events: RuntimeEvent[] = [];
      const cursors = new Set<string>();
      let before: string | undefined;
      do {
        if (anyTaskRunning()) throw new Error('任务已开始运行，请稍后重新导出。');
        const page = await desktopBridge.listThreadEvents(threadId, { limit: 500, before });
        runId ??= page.events.at(-1)?.runId;
        events.push(...page.events.filter(event => event.runId === runId));
        if (!page.hasMore) break;
        if (!page.nextCursor || cursors.has(page.nextCursor)) throw new Error('历史记录分页异常，未生成不完整文件。');
        cursors.add(page.nextCursor);
        before = page.nextCursor;
        report(`正在读取“${title}”的历史结果，已读取 ${events.length} 条相关记录…`);
      } while (before);
      const seen = new Set<string>();
      const ordered = events.sort((left, right) => left.emittedAtMs - right.emittedAtMs || left.sequence - right.sequence)
        .filter(event => {
          const key = event.eventId ?? `${event.runId}:${event.sequence}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      items = replayThreadEvents({ ...snapshot, timeline: [] }, ordered).timeline;
    }
    if (!runId || items.length === 0) throw new Error('当前任务还没有可导出的记录。');
    const replies = [...new Set(items.filter(item => item.kind === 'AGENT' && item.body.trim()).map(item => item.body))];
    const verification = items.filter(item => ['rule-verification-summary', 'semantic-verification-summary', 'rule-verification-check'].includes(item.evidenceKind ?? ''));
    const failures = items.filter(item => item.kind === 'ERROR' && !item.evidenceKind?.includes('verification'));
    const content = [
      `# ${title}`,
      `- 导出时间：${exportedAt.toLocaleString('zh-CN')}\n- 会话：${threadId ?? '未保存'}\n- 运行：${runId}\n- 工作区：${thread?.cwd ?? snapshot.workspace.rootPath ?? '未指定'}`,
      partial ? '> 任务仍在运行。本文件仅包含点击导出时已收到的内容，不代表最终结果。' : '',
      items.some(item => item.truncated) ? '> 部分原始记录已被截断或脱敏，导出保留其现有内容。' : '',
      '## 回复正文',
      replies.length ? replies.join('\n\n---\n\n') : '本次运行没有可恢复的模型回复正文，以下保留已记录的验证或错误信息。',
      '## 验证记录',
      verification.length ? verification.map(item => `### ${item.title}\n\n${item.body}`).join('\n\n') : '未保存验证报告。',
      failures.length ? '## 错误与中断\n\n' + failures.map(item => `### ${item.title}\n\n${item.body}`).join('\n\n') : ''
    ].filter(Boolean).join('\n\n') + '\n';
    const fileName = `task-result-${runId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80)}-${exportedAt.getTime()}.md`;
    report(`“${title}”的结果已整理，请在保存窗口中选择文件位置。`);
    const result = await desktopBridge.saveTaskResult(fileName, content);
    if (result.cancelled) report('已取消导出，未保存文件。');
    else if (result.ok && result.output) report(`“${title}”导出完成：${result.output}`);
    else throw new Error(result.error ?? '未确认文件保存成功，请重新导出。');
  } catch (error) {
    report(`导出未完成：${compactError(error)}`, true);
  } finally {
    taskExportBusy = false;
    render();
    patchLiveRegion(app.querySelector('.context-panel'), contextPanelInputs(), renderContextContent);
  }
};

const taskOptionsFromBudget = (): Pick<RuntimeTaskOptions, 'maxTokens' | 'maxToolRounds' | 'maxCost'> => ({
  ...(taskBudget.maxTokens ? { maxTokens: taskBudget.maxTokens } : {}),
  ...(taskBudget.maxToolRounds ? { maxToolRounds: taskBudget.maxToolRounds } : {}),
  ...(taskBudget.maxCost !== undefined ? { maxCost: taskBudget.maxCost } : {})
});

const configureTaskBudget = (): void => {
  const read = (label: string, current: number | undefined, integer: boolean): number | undefined | null => {
    const raw = window.prompt(`${label}（留空表示不限制）`, current === undefined ? '' : String(current));
    if (raw === null) return null;
    const value = raw.trim();
    if (!value) return undefined;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0 || (integer && !Number.isInteger(parsed))) {
      taskActionNotice = `${label}输入无效，请填写非负${integer ? '整数' : '数字'}。`;
      render();
      return null;
    }
    return parsed;
  };
  const maxTokens = read('Token 上限', taskBudget.maxTokens, true);
  if (maxTokens === null) return;
  const maxToolRounds = read('工具轮数上限', taskBudget.maxToolRounds, true);
  if (maxToolRounds === null) return;
  const maxCost = read('费用上限', taskBudget.maxCost, false);
  if (maxCost === null) return;
  taskBudget = {
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(maxToolRounds === undefined ? {} : { maxToolRounds }),
    ...(maxCost === undefined ? {} : { maxCost })
  };
  localStorage.setItem('hmcodex.taskBudget', JSON.stringify(taskBudget));
  taskActionNotice = '任务预算已保存，将应用于下一次任务。';
  render();
};

const taskContinuationPrompt = (): string | undefined => {
  const thread = model.threads.find((item) => item.id === model.activeThreadId);
  if (threadRecoveryMode(thread) === 'INVALID') return undefined;
  const typed = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.value.trim() ?? '';
  return typed || '继续';
};

const focusTaskSection = (selector: string): void => {
  activePage = 'workbench';
  localStorage.setItem('hmcodex.activePage', 'workbench');
  contextVisible = true;
  transcriptStick = false;
  render();
  requestAnimationFrame(() => {
    const target = app.querySelector<HTMLElement>(selector);
    if (!target) {
      taskActionNotice = '当前任务尚无此项详情，请等待记录加载完成后再查看。';
      patchLiveRegion(app.querySelector('.context-panel'), contextPanelInputs(), renderContextContent);
      return;
    }
    for (let parent = target?.parentElement; parent; parent = parent.parentElement) {
      if (parent instanceof HTMLDetailsElement) {
        parent.open = true;
        if (parent.dataset.disclosureId) contextDisclosureState.set(parent.dataset.disclosureId, true);
      }
    }
    if (!target.matches('button, input, textarea, select, a[href], [tabindex]')) target.tabIndex = -1;
    target.scrollIntoView({ block: 'start', behavior: 'auto' });
    target.focus({ preventScroll: true });
    transcriptScrollTop = app.querySelector<HTMLElement>('.transcript')?.scrollTop ?? transcriptScrollTop;
  });
};

const recordRecovery = (recovery: RuntimeRecoveryResponse): void => {
  lastRecovery = {
    reconciled: recovery.reconciled,
    atMs: Date.now(),
    execution: recovery.execution?.reconciled ?? 0,
    roles: recovery.roles?.reconciled ?? 0,
    dream: recovery.dream?.reconciled ?? 0,
    pendingApprovals: recovery.pendingApprovals ?? 0,
    pendingApprovalRecords: Array.isArray(recovery.pendingApprovalRecords) ? recovery.pendingApprovalRecords : [],
    leaseRecords: Array.isArray(recovery.leaseRecords)
      ? recovery.leaseRecords
      : (Array.isArray(recovery.revokedLeaseRecords) ? recovery.revokedLeaseRecords as unknown as RuntimeExecutionRecord[] : []),
    revokedLeases: recovery.revokedLeases ?? 0,
    revokedLeaseRecords: Array.isArray(recovery.revokedLeaseRecords) ? recovery.revokedLeaseRecords : [],
    executionRecords: recovery.execution?.records ?? [],
    workspace: recovery.workspace,
    remote: recovery.remote
  };
};

const runRecoveryCheck = async (): Promise<void> => {
  if (!desktopBridge.isNative()) return;
  if (anyTaskRunning() || liveTaskRunning()) {
    exportNotice = '当前有任务正在运行，请等任务完成或取消后再执行恢复检查。';
    render();
    return;
  }
  try {
    const recovery = await desktopBridge.reconcileRuntimeState();
    recordRecovery(recovery);
    update(appendTimelineItem(model, {
      kind: 'STATUS',
      title: '恢复检查',
      body: `已核对 ${recovery.reconciled} 条待恢复记录，未自动重放任何任务或副作用。`,
      status: 'COMPLETE'
    }));
  } catch (error) {
    update(appendErrorTimelineItem(model, '恢复检查', error));
  }
};

const runRecoveryRecordAction = async (element: HTMLElement): Promise<void> => {
  if (!desktopBridge.isNative()) return;
  if (anyTaskRunning() || liveTaskRunning()) {
    exportNotice = '当前有任务正在运行，请等任务完成或取消后再处理历史恢复记录。';
    render();
    return;
  }
  const action = element.dataset.action;
  const recordId = element.dataset.recordId ?? '';
  const expectedDigest = element.dataset.recordDigest || undefined;
  const key = `${action}:${recordId}`;
  if (!recordId || pendingRecoveryActions.has(key)) return;
  pendingRecoveryActions.add(key);
  const button = element instanceof HTMLButtonElement ? element : undefined;
  const idleLabel = button?.textContent ?? '';
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = '处理中…';
  }
  try {
    if (action === 'cancel-recovery-approval') {
      await desktopBridge.cancelExecutionApproval(recordId, expectedDigest);
    } else if (action === 'revoke-recovery-lease') {
      await desktopBridge.revokeExecutionLease(recordId, expectedDigest);
    } else {
      return;
    }
    update(appendTimelineItem(model, {
      kind: 'STATUS',
      title: '恢复操作',
      body: action === 'cancel-recovery-approval' ? `已提交审批 ${recordId} 的安全取消。` : `已提交 Lease ${recordId} 的撤销。`,
      status: 'COMPLETE'
    }));
    await refreshExecutionState({ allowDuringRun: true });
    await runRecoveryCheck();
  } catch (error) {
    update(appendErrorTimelineItem(model, '恢复操作', error));
  } finally {
    pendingRecoveryActions.delete(key);
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.textContent = idleLabel;
    }
  }
};

const renderWorkspaceDiff = (): string => {
  const intents = executionRecords.filter((record) => record.recordType === 'intent');
  const leases = executionRecords.filter((record) => record.recordType === 'lease');
  const proposed = intents.map((record) => ({ id: record.operationId ?? record.recordId, detail: `${toolDisplayLabel(record.capability ?? '受控操作')} · ${executionStateLabel(record.state)}` }));
  const executed = leases.filter((record) => ['CONSUMED', 'REVOKED', 'EXPIRED'].includes(String(record.state).toUpperCase())).map((record) => ({ id: record.operationId ?? record.recordId, detail: `${toolDisplayLabel(record.capability ?? '受控操作')} · ${executionStateLabel(record.state)}` }));
  const verifier = model.processVerification;
  const verified = verifier?.status ? [{ id: verifier.lastRunId ?? '当前验证', detail: `${statusDisplayLabel(verifier.status, '暂不判断')}${verifier.source ? ` · ${processSourceLabel(verifier.source)}` : ''}` }] : [];
  const sections = [
    { state: 'PROPOSED', label: '建议变更', rows: proposed, empty: '暂无已保存的动作请求；模型建议不会被视为已写入。' },
    { state: 'EXECUTED', label: '已执行变更', rows: executed, empty: '暂无已确认的执行结果。' },
    { state: 'VERIFIED', label: '已验证变更', rows: verified, empty: '暂无通过验证的变更证据。' }
  ];
  const workspace = lastRecovery?.workspace;
  return `<section class="context-section workspace-diff-section" aria-label="工作区变更证据" data-diff-panel="workspace">
    <div class="section-heading"><div><span class="section-kicker">工作区差异</span><h3>变更证据</h3></div><span class="context-count">建议 / 执行 / 验证</span></div>
    <div class="runtime-line"><i data-lucide="git-compare"></i><span>${workspace ? `当前观察 ${statusDisplayLabel(workspace.status, '未知')} · ${workspace.changedFiles ?? 0} 个路径 · 路径摘要 ${(workspace.pathDigests ?? []).length} 条` : '尚未生成工作区观察'}</span></div>
    <div class="workspace-diff-grid">${sections.map((section) => `<div class="workspace-diff-column" data-diff-state="${section.state.toLowerCase()}"><strong>${section.label}</strong>${section.rows.length ? section.rows.map((row) => `<div class="runtime-line" data-diff-row="${escapeHtml(row.id)}"><i data-lucide="file-diff"></i><span>${escapeHtml(row.id)} · ${escapeHtml(row.detail)}</span></div>`).join('') : `<span class="empty-note">${section.empty}</span>`}</div>`).join('')}</div>
    <div class="runtime-line"><i data-lucide="shield-check"></i><span>三种状态分别来自动作请求、一次性授权和结果核对；缺少证据时保持空态。</span></div>
  </section>`;
};

const renderWorkspacePage = (): string => {
  const title = model.workspace.rootLabel || '默认工作区';
  const fullPath = workspaceDisplayPath(model.workspace.rootPath, title, model.workspace.currentPath);
  const entries = model.workspace.granted ? renderWorkspaceEntries() : '<div class="page-status page-status-loading"><i data-lucide="loader-circle" class="spin"></i><span>正在加载授权工作区…</span></div>';
  return `<div class="page-placeholder"><span class="eyebrow">工作区</span><h1>${escapeHtml(title)}</h1>
    <div class="route-heading"><div><span class="eyebrow">Workspace</span><h2>${escapeHtml(title)}</h2><div class="workspace-path workspace-page-path" title="${escapeHtml(fullPath)}">${escapeHtml(fullPath)}</div></div>${model.workspace.granted && model.workspace.currentPath ? '<button class="secondary-button" data-action="workspace-up">返回上级</button>' : `<button class="secondary-button" data-action="open-workspace" ${running || workspaceChanging ? 'disabled' : ''}>打开项目</button>`}</div>
    <div class="workspace-list" data-scroll-anchor="workspace-diff-list">${entries}</div>
    ${renderSelectedFile()}
    ${renderWorkspaceDiff()}
    <button class="secondary-button" data-action="navigate" data-page="workbench">返回工作台</button>
  </div>`;
};
const renderMemoryPage = (): string => {
  try {
    return renderMemoryPageContent();
  } catch (error) {
    return '<div class="page-placeholder"><span class="eyebrow">供后续任务参考</span><h1>技能与记忆</h1><p class="panel-error">' + escapeHtml(error instanceof Error ? error.message : String(error)) + '</p></div>';
  }
};
const renderMemoryPageContent = (): string => {
  const allMemories = experienceMemories().slice().sort((left, right) => (right.updatedAtMs ?? 0) - (left.updatedAtMs ?? 0) || String(left.memoryId).localeCompare(String(right.memoryId)));
  const dreams = (Array.isArray(model.dreamRuns) ? model.dreamRuns : []).slice().sort((left, right) => (right.startedAtMs ?? 0) - (left.startedAtMs ?? 0)).slice(0, 6);
  const reviewable = allMemories.filter((memory) => experiencePlacement(memory) !== 'skip');
  const counts = {
    active: reviewable.filter((memory) => memory.status === 'ACTIVE').length,
    proposed: reviewable.filter((memory) => memory.status === 'PROPOSED').length,
    verified: reviewable.filter((memory) => memory.status === 'VERIFIED').length,
    conflicts: reviewable.filter((memory) => (memory.conflictsWithMemoryIds?.length ?? 0) > 0).length,
    retracted: reviewable.filter((memory) => ['RETRACTED', 'PRUNED', 'REJECTED'].includes(memory.status)).length
  };
  const renderMemoryActions = (memory: DisplayMemory): string => renderExperienceActions(memory, 'page');
  const renderEditForm = (memory: typeof allMemories[number]): string => {
    const draft = memoryEditState?.memoryId === memory.memoryId
      ? memoryEditState
      : {
          memoryId: memory.memoryId,
          statement: memory.statement,
          scope: memory.scope,
          confidence: String(memory.confidence),
          sourceEventIds: (memory.sourceEventIds ?? []).join(', '),
          sensitivity: memory.sensitivity ?? 'INTERNAL'
        };
    return '<form class="memory-edit-form" data-form="memory-edit" data-memory-id="' + escapeHtml(memory.memoryId) + '" novalidate>'
      + '<div class="memory-edit-heading"><strong>编辑新版本</strong><span>保存后生成版本 ' + escapeHtml(String(Number(memory.version ?? 1) + 1)) + '，旧记录仍保留审计关系。</span></div>'
      + '<label class="settings-field settings-field-multiline"><span>结论</span><textarea name="statement" rows="3" maxlength="2000" required>' + escapeHtml(draft.statement) + '</textarea></label>'
      + '<div class="settings-grid"><label class="settings-field"><span>适用范围</span><input name="scope" maxlength="256" required value="' + escapeHtml(draft.scope) + '"></label>'
      + '<label class="settings-field"><span>置信度（0-1）</span><input name="confidence" type="number" min="0" max="1" step="0.01" required value="' + escapeHtml(draft.confidence) + '"></label></div>'
      + '<div class="settings-grid"><label class="settings-field"><span>敏感性</span><select name="sensitivity"><option value="PUBLIC" ' + (draft.sensitivity === 'PUBLIC' ? 'selected' : '') + '>公开</option><option value="INTERNAL" ' + (draft.sensitivity === 'INTERNAL' ? 'selected' : '') + '>内部</option><option value="SENSITIVE" ' + (draft.sensitivity === 'SENSITIVE' ? 'selected' : '') + '>敏感</option><option value="RESTRICTED" ' + (draft.sensitivity === 'RESTRICTED' ? 'selected' : '') + '>受限</option></select></label>'
      + '<label class="settings-field"><span>来源事件编号</span><input name="sourceEventIds" maxlength="8000" required value="' + escapeHtml(draft.sourceEventIds) + '"></label></div>'
      + (memoryEditError ? '<div class="settings-message settings-message-error" role="alert">' + escapeHtml(memoryEditError) + '</div>' : '')
      + '<div class="governance-actions"><button type="button" class="secondary-button" data-action="memory-edit-cancel">取消</button><button type="submit" class="governance-button governance-button-primary">保存为新版本</button></div></form>';
  };
  const renderMemoryRow = (memory: DisplayMemory): string => {
    const supersededBy = allMemories.find((candidate) => candidate.supersedesMemoryId === memory.memoryId);
    const sourceIds = Array.isArray(memory.sourceEventIds) ? memory.sourceEventIds : [];
    const conflictIds = Array.isArray(memory.conflictsWithMemoryIds) ? memory.conflictsWithMemoryIds : [];
    const relations = [
      memory.supersedesMemoryId ? '替代 ' + memory.supersedesMemoryId : '',
      supersededBy ? '已被新版本替代 ' + supersededBy.memoryId : '',
      conflictIds.length ? '冲突 ' + conflictIds.join(', ') : ''
    ].filter(Boolean).join(' · ');
    const details = '来源 ' + (sourceIds.join(', ') || '未知')
      + ' · 有效期 ' + (memory.expiresAtMs === undefined ? '未设置' : new Date(memory.expiresAtMs).toLocaleString('zh-CN', { timeZoneName: 'short' }))
      + ' · ' + (memory.untrainable === true ? '禁止训练标记：是' : memory.untrainable === false ? '禁止训练标记：否（不代表已获训练授权）' : '训练限制：未提供')
      + (memory.sensitivity ? ' · 敏感性 ' + sensitivityDisplayLabel(memory.sensitivity) : '')
      + (memory.version !== undefined ? ' · 版本 ' + memory.version : '')
      + (relations ? ' · ' + relations : '');
    const editing = memoryEditState?.memoryId === memory.memoryId;
    return `<article class="run-history-row memory-row" data-memory-id="${escapeHtml(memory.memoryId)}" data-experience-placement="${experiencePlacement(memory)}"><div class="run-history-copy"><strong>${escapeHtml(experienceTitle(memory))}</strong><span>${escapeHtml(experienceStatusLabel(memory))}</span>${memoryExplanation(memory)}${memoryReviewGuide(memory)}${panelDetails('memory-page:' + memory.memoryId, '来源与保存信息（建议先打开核对）', panelFields([['记录信息', details], ['系统评分（不代表正确率）', memory.confidence]]) + panelSources(memory.runId, sourceIds), true)}</div>${editing ? renderEditForm(memory) : renderMemoryActions(memory)}</article>`;
  };
  const placed = {
    skill: allMemories.filter((memory) => experiencePlacement(memory) === 'skill'),
    memory: allMemories.filter((memory) => experiencePlacement(memory) === 'memory'),
    skip: allMemories.filter((memory) => experiencePlacement(memory) === 'skip')
  };
  const section = (placement: ExperiencePlacement, title: string, note: string, items: DisplayMemory[]): string => {
    const rows = items.map(renderMemoryRow).join('');
    const empty = memoryListLoading
      ? '<div class="page-status page-status-loading"><i data-lucide="loader-circle" class="spin"></i><span>正在读取…</span></div>'
      : '<div class="page-status page-status-empty"><strong>这里是空的</strong><span>' + (memoryListError ? '记忆库没有读出来，所以上面是 0。' : '当前没有这一类记录。') + '</span></div>';
    return '<section class="memory-placement" data-experience-placement="' + placement + '"><div class="route-heading"><div><span class="eyebrow">' + (placement === 'skill' ? '项目技能' : placement === 'memory' ? '记忆' : '不收录') + '</span><h2>' + title + '</h2></div><span class="route-count">' + items.length + ' 条</span></div><p class="panel-purpose">' + note + '</p><div class="run-history-list">' + (rows || empty) + '</div></section>';
  };
  const statusSummary = memoryListLoading && allMemories.length === 0
    ? '<div class="page-status page-status-loading"><i data-lucide="loader-circle" class="spin"></i><span>正在读取已保存的技能和记忆…</span></div>'
    : '<div class="memory-status-summary" aria-label="技能与记忆分类"><span>技能 ' + placed.skill.filter(experienceInEffect).length + ' 条已生效</span><span>记忆 ' + placed.memory.filter(experienceInEffect).length + ' 条已生效</span><span>已停止 ' + counts.retracted + '</span></div>'
      + (memoryListError ? '<div class="page-status memory-action-error" role="alert"><strong>记忆库没有读出来</strong><span>' + escapeHtml(memoryListError) + '</span></div>' : '');
  const editHint = memoryEditState ? '<div class="page-status memory-edit-hint"><strong>正在编辑 ' + escapeHtml(memoryEditState.memoryId) + '</strong><span>编辑会创建新版本，提交前请核对来源和敏感性。</span></div>' : '';
  const dreamActions = '<div class="governance-actions"><button class="governance-button governance-button-primary" data-action="open-create-council" ' + (desktopBridge.isNative() ? '' : 'disabled') + '>新建专家团</button><button class="governance-button governance-button-primary" data-action="open-create-skill" ' + (desktopBridge.isNative() ? '' : 'disabled') + '>新建技能</button><button class="governance-button" data-action="run-dream" ' + (desktopBridge.isNative() ? '' : 'disabled') + '>运行一次整理</button>' + dreamMaintenanceToggle('停止后台', '启动后台') + '</div>';
  const editingSkill = skillEditId ? customSkills.find((item) => item.id === skillEditId) : undefined;
  const skillEditorForm = skillFormOpen
    ? `<form class="memory-edit-form" data-form="skill-editor" data-skill-id="${escapeHtml(editingSkill?.id ?? '')}">
        <div class="route-heading"><div><span class="eyebrow">${editingSkill ? '编辑自定义技能' : '创建自定义技能'}</span><h2>${editingSkill ? escapeHtml(editingSkill.name) : '新建可复用技能（SKILL.md）'}</h2></div></div>
        <label>技能标识（可选，小写字母/数字/连字符，如 code-review）<input type="text" name="skillId" value="${escapeHtml(editingSkill?.id ?? '')}" ${editingSkill ? 'readonly' : ''} placeholder="留空则按名称自动生成" maxlength="64" /></label>
        <label>技能名称<input type="text" name="name" value="${escapeHtml(editingSkill?.name ?? '')}" placeholder="例如：代码安全审查清单" maxlength="120" required /></label>
        <label>一句话说明<input type="text" name="description" value="${escapeHtml(editingSkill?.description ?? '')}" placeholder="说明技能用途和适用场景" maxlength="500" required /></label>
        <label>自动触发词（逗号分隔，命中后自动挂载；也可随时用 $id 调用）<input type="text" name="matches" value="${escapeHtml((editingSkill?.matches ?? []).join(', '))}" placeholder="例如：代码审查, 安全评审, code review" maxlength="600" /></label>
        <label>技能指令正文（Markdown，最多 4000 字）<textarea name="instructions" rows="6" maxlength="4000" required placeholder="写明执行步骤、规范约束、验证标准和输出格式">${escapeHtml(editingSkill?.instructions ?? '')}</textarea></label>
        ${skillFormError ? `<p class="panel-error" role="alert">${escapeHtml(skillFormError)}</p>` : ''}
        <div class="governance-actions">
          <button type="submit" class="governance-button governance-button-primary" ${skillFormBusy || !desktopBridge.isNative() ? 'disabled' : ''}>${skillFormBusy ? '保存中…' : (editingSkill ? '保存更新' : '创建技能')}</button>
          <button type="button" class="governance-button" data-action="cancel-skill-form" ${skillFormBusy ? 'disabled' : ''}>取消</button>
        </div>
      </form>`
    : '';
  const renderUserSkillRow = (skill: RuntimeSkillRecord): string => {
    const triggers = skill.matches.length ? `触发词：${skill.matches.join('、')}` : '仅通过 $' + skill.id + ' 显式调用';
    const stateLabel = skill.enabled ? '已启用' : '已停用';
    const toggleLabel = skill.enabled ? '停用' : '启用';
    return `<article class="run-history-row memory-row" data-skill-id="${escapeHtml(skill.id)}">
      <div class="run-history-copy">
        <strong>${escapeHtml(skill.name)} <code>$${escapeHtml(skill.id)}</code></strong>
        <span>${escapeHtml(stateLabel)} · ${escapeHtml(triggers)}</span>
        <p class="panel-note">${escapeHtml(skill.description)}</p>
        ${skill.instructions ? panelDetails('skill-body:' + skill.id, '查看技能指令与路径', panelFields([['路径', skill.path ?? `skills/${skill.id}/SKILL.md`], ['适用角色', skill.roles.join(', ')], ['指令内容', skill.instructions]]), true) : ''}
      </div>
      <div class="governance-actions">
        <button class="governance-button governance-button-primary" data-action="use-skill-in-composer" data-skill-id="${escapeHtml(skill.id)}">对话中使用</button>
        <button class="governance-button" data-action="edit-skill" data-skill-id="${escapeHtml(skill.id)}" ${skillFormBusy || !desktopBridge.isNative() ? 'disabled' : ''}>编辑</button>
        <button class="governance-button" data-action="toggle-skill-enabled" data-skill-id="${escapeHtml(skill.id)}" data-next-enabled="${skill.enabled ? 'false' : 'true'}" ${skillFormBusy || !desktopBridge.isNative() ? 'disabled' : ''}>${toggleLabel}</button>
        <button class="governance-button governance-button-danger" data-action="delete-skill" data-skill-id="${escapeHtml(skill.id)}" ${skillFormBusy || !desktopBridge.isNative() ? 'disabled' : ''}>删除</button>
      </div>
    </article>`;
  };
  const editingCouncil = councilEditId ? customCouncils.find((item) => item.id === councilEditId) : undefined;
  const councilEditorForm = councilFormOpen
    ? `<form class="memory-edit-form" data-form="council-editor" data-council-id="${escapeHtml(editingCouncil?.id ?? '')}">
        <div class="route-heading"><div><span class="eyebrow">${editingCouncil ? '编辑自定义专家团' : '创建自定义专家团'}</span><h2>${editingCouncil ? escapeHtml(editingCouncil.name) : '新建可复用专家团（Expert Council）'}</h2></div></div>
        <label>专家团标识（可选，小写字母/数字/连字符，如 harmony-security）<input type="text" name="councilId" value="${escapeHtml(councilDraftMeta.councilId)}" ${editingCouncil ? 'readonly' : ''} placeholder="留空则按名称自动生成" maxlength="64" /></label>
        <label>专家团名称<input type="text" name="name" value="${escapeHtml(councilDraftMeta.name)}" placeholder="例如：鸿蒙安全红蓝评审团" maxlength="120" required /></label>
        <label>一句话说明<input type="text" name="description" value="${escapeHtml(councilDraftMeta.description)}" placeholder="说明该专家团适用的评审或会诊场景" maxlength="500" required /></label>
        <label>自动触发词（逗号分隔，命中后自动挂载；也可随时用 $id 调用）<input type="text" name="matches" value="${escapeHtml(councilDraftMeta.matches)}" placeholder="例如：鸿蒙安全评审, 星盾评审, harmony security" maxlength="600" /></label>
        <div class="council-editor-grid">
          <label>审议轮数
            <select name="rounds">
              <option value="2" ${councilDraftMeta.rounds === 2 ? 'selected' : ''}>2 轮（独立提案 → 交叉质疑 → 主席裁决）</option>
              <option value="1" ${councilDraftMeta.rounds === 1 ? 'selected' : ''}>1 轮（快速独立会诊 → 主席裁决）</option>
            </select>
          </label>
          <label>模型多样性策略
            <select name="modelDiversity">
              <option value="auto" ${councilDraftMeta.modelDiversity === 'auto' ? 'selected' : ''}>自动（遵循专家绑定与默认模型）</option>
              <option value="prefer_distinct" ${councilDraftMeta.modelDiversity === 'prefer_distinct' ? 'selected' : ''}>优先多模型并发（从已配置模型轮询分配）</option>
              <option value="single" ${councilDraftMeta.modelDiversity === 'single' ? 'selected' : ''}>单模型多视角</option>
            </select>
          </label>
        </div>
        <div class="council-editor-grid">
          <label>模型池（可选，逗号分隔 modelId）<input type="text" name="modelIds" value="${escapeHtml(councilDraftMeta.modelIds)}" placeholder="留空使用默认模型，如 deepseek-reasoner, mimo-v2.5-pro" maxlength="320" /></label>
          <label>主席模型（可选，modelId）<input type="text" name="chairModelId" value="${escapeHtml(councilDraftMeta.chairModelId)}" placeholder="留空使用当前主模型" maxlength="120" /></label>
        </div>
        <div class="council-editor-experts">
          <div class="route-heading"><div><span class="eyebrow">专家阵容（2–5 位独立只读专家）</span><h3>成员角色与评审视角</h3></div>
            <button type="button" class="governance-button" data-action="council-add-expert" ${councilDraftExperts.length >= 5 || councilFormBusy ? 'disabled' : ''}>+ 添加专家</button>
          </div>
          ${councilDraftExperts.map((expert, idx) => `<div class="council-editor-expert-row" data-council-expert-row="${idx}">
            <div class="council-editor-expert-head">
              <strong>专家 ${idx + 1}</strong>
              <button type="button" class="governance-button governance-button-danger" data-action="council-remove-expert" data-expert-index="${idx}" ${councilDraftExperts.length <= 2 || councilFormBusy ? 'disabled' : ''}>移除</button>
            </div>
            <div class="council-editor-grid">
              <label>专家名称<input type="text" data-expert-field="name" value="${escapeHtml(expert.name ?? '')}" placeholder="例如：红队攻击专家" maxlength="64" required /></label>
              <label>角色定位<input type="text" data-expert-field="role" value="${escapeHtml(expert.role ?? '')}" placeholder="例如：Red Team Adversary" maxlength="80" /></label>
              <label>绑定模型（可选）<input type="text" data-expert-field="modelId" value="${escapeHtml(expert.modelId ?? '')}" placeholder="留空按默认/模型池分配" maxlength="120" /></label>
            </div>
            <label>评审视角（lens）<textarea data-expert-field="lens" rows="2" maxlength="1200" required placeholder="说明这位专家独立审查的重点维度、质疑角度和关注风险">${escapeHtml(expert.lens ?? '')}</textarea></label>
          </div>`).join('')}
        </div>
        ${councilFormError ? `<p class="panel-error" role="alert">${escapeHtml(councilFormError)}</p>` : ''}
        <div class="governance-actions">
          <button type="submit" class="governance-button governance-button-primary" ${councilFormBusy || !desktopBridge.isNative() ? 'disabled' : ''}>${councilFormBusy ? '保存中…' : (editingCouncil ? '保存更新' : '创建专家团')}</button>
          <button type="button" class="governance-button" data-action="cancel-council-form" ${councilFormBusy ? 'disabled' : ''}>取消</button>
        </div>
      </form>`
    : '';
  const renderUserCouncilRow = (council: RuntimeCouncilDefinition): string => {
    const triggers = council.matches.length ? `触发词：${council.matches.join('、')}` : `通过 $${council.id} 或 preset="${council.id}" 调用`;
    const stateLabel = council.enabled ? '已启用' : '已停用';
    const toggleLabel = council.enabled ? '停用' : '启用';
    const diversityLabel = council.modelDiversity === 'prefer_distinct'
      ? '优先多模型'
      : council.modelDiversity === 'single'
        ? '单模型多视角'
        : '自动模型';
    const expertSummary = council.experts.map((e) => `${e.name}${e.modelId ? ` (${e.modelId})` : ''}`).join(' / ');
    return `<article class="run-history-row memory-row" data-council-def-id="${escapeHtml(council.id)}">
      <div class="run-history-copy">
        <strong>${escapeHtml(council.name)} <code>$${escapeHtml(council.id)}</code></strong>
        <span>${escapeHtml(stateLabel)} · ${council.experts.length} 位专家 · ${council.rounds} 轮审议 · ${escapeHtml(diversityLabel)} · ${escapeHtml(triggers)}</span>
        <p class="panel-note">${escapeHtml(council.description)}</p>
        <p class="panel-note">阵容：${escapeHtml(expertSummary)}</p>
        ${panelDetails('council-def:' + council.id, '查看专家详情与路径', panelFields([
          ['路径', council.path ?? `councils/${council.id}.json`],
          ...(council.modelIds?.length ? [['模型池', council.modelIds.join(', ')] as [string, unknown]] : []),
          ...(council.chairModelId ? [['主席模型', council.chairModelId] as [string, unknown]] : []),
          ...council.experts.map((e, i) => [`专家 ${i + 1} · ${e.name}`, `${e.role || e.name}${e.modelId ? ` [${e.modelId}]` : ''} — ${e.lens}`] as [string, unknown])
        ]), true)}
      </div>
      <div class="governance-actions">
        <button class="governance-button governance-button-primary" data-action="use-council-in-composer" data-council-id="${escapeHtml(council.id)}">对话中使用</button>
        <button class="governance-button" data-action="edit-council" data-council-id="${escapeHtml(council.id)}" ${councilFormBusy || !desktopBridge.isNative() ? 'disabled' : ''}>编辑</button>
        <button class="governance-button" data-action="toggle-council-enabled" data-council-id="${escapeHtml(council.id)}" data-next-enabled="${council.enabled ? 'false' : 'true'}" ${councilFormBusy || !desktopBridge.isNative() ? 'disabled' : ''}>${toggleLabel}</button>
        <button class="governance-button governance-button-danger" data-action="delete-council" data-council-id="${escapeHtml(council.id)}" ${councilFormBusy || !desktopBridge.isNative() ? 'disabled' : ''}>删除</button>
      </div>
    </article>`;
  };
  const customCouncilsSection = `<section class="memory-placement" data-section="custom-councils">
    <div class="route-heading"><div><span class="eyebrow">防锚定独立提案 · 交叉质疑 · 主席裁决</span><h2>自定义专家团</h2></div><span class="route-count">${customCouncils.length} 个</span></div>
    <p class="panel-purpose">把常用评审阵容保存为可复用专家团（2–5 位独立只读专家），命中触发词或输入 <code>$专家团ID</code> 即可直接召集；也可以直接在对话里让 DDA 帮你创建。</p>
    ${councilFormNotice ? `<div class="page-status"><strong>${escapeHtml(councilFormNotice)}</strong></div>` : ''}
    ${councilListError ? `<div class="page-status memory-action-error" role="alert"><strong>专家团列表读取失败</strong><span>${escapeHtml(councilListError)}</span></div>` : ''}
    ${councilEditorForm}
    <div class="run-history-list">${
      customCouncils.length
        ? customCouncils.map(renderUserCouncilRow).join('')
        : (councilListLoading
            ? '<div class="page-status page-status-loading"><i data-lucide="loader-circle" class="spin"></i><span>正在读取专家团库…</span></div>'
            : '<div class="page-status page-status-empty"><strong>还没有自定义专家团</strong><span>点击上方“新建专家团”，或在对话中告诉 DDA“帮我创建一个由 … 组成的专家团”。</span></div>')
    }</div>
    ${builtinCouncils.length ? panelDetails('builtin-councils-catalog', `查看 DDA 内置专家团（${builtinCouncils.length} 套）`, '<div class="run-history-list">' + builtinCouncils.map((council) => `<article class="run-history-row"><div class="run-history-copy"><strong>${escapeHtml(council.name)} <code>${escapeHtml(council.id)}</code></strong><span>内置 · ${council.experts.length} 位专家 · ${escapeHtml(council.experts.map((e) => e.name).join(' / '))}</span><p class="panel-note">${escapeHtml(council.description)}</p></div><div class="governance-actions"><button class="governance-button" data-action="use-builtin-council-in-composer" data-council-id="${escapeHtml(council.id)}" data-council-name="${escapeHtml(council.name)}">对话中使用</button></div></article>`).join('') + '</div>', true) : ''}
  </section>`;
  const customSkillsSection = `<section class="memory-placement" data-section="custom-skills">
    <div class="route-heading"><div><span class="eyebrow">标准 SKILL.md · 自动挂载</span><h2>自定义技能</h2></div><span class="route-count">${customSkills.length} 个</span></div>
    <p class="panel-purpose">把固定流程、规范或模板保存成可复用技能。命中触发词或输入 <code>$技能ID</code> 时会自动注入执行上下文；也可以直接在对话里让 DDA 帮你创建。</p>
    ${skillFormNotice ? `<div class="page-status"><strong>${escapeHtml(skillFormNotice)}</strong></div>` : ''}
    ${skillListError ? `<div class="page-status memory-action-error" role="alert"><strong>技能列表读取失败</strong><span>${escapeHtml(skillListError)}</span></div>` : ''}
    ${skillEditorForm}
    <div class="run-history-list">${
      customSkills.length
        ? customSkills.map(renderUserSkillRow).join('')
        : (skillListLoading
            ? '<div class="page-status page-status-loading"><i data-lucide="loader-circle" class="spin"></i><span>正在读取技能库…</span></div>'
            : '<div class="page-status page-status-empty"><strong>还没有自定义技能</strong><span>点击上方“新建技能”，或在对话中告诉 DDA“帮我创建一个 … 的 skill”。</span></div>')
    }</div>
    ${builtinSkills.length ? panelDetails('builtin-skills-catalog', `查看 DDA 内置技能（${builtinSkills.length} 个）`, '<div class="run-history-list">' + builtinSkills.map((skill) => `<article class="run-history-row"><div class="run-history-copy"><strong>${escapeHtml(skill.name)} <code>${escapeHtml(skill.id)}</code></strong><span>内置 · ${escapeHtml(skill.matches.slice(0, 5).join('、'))}</span><p class="panel-note">${escapeHtml(skill.description)}</p></div></article>`).join('') + '</div>', true) : ''}
  </section>`;
  return '<div class="page-placeholder"><div class="memory-page-heading"><div><span class="eyebrow">供后续任务参考</span><h1>技能与记忆</h1></div>' + dreamActions + '</div><p class="panel-purpose">自定义技能以标准 SKILL.md 保存在 DDA 技能库中，支持触发词自动挂载或 $id 显式调用。和具体项目绑在一起的经验记成项目技能，通用规则留在记忆里。</p>'
    + (governanceReadFailed ? '<div class="page-status memory-action-error" role="alert"><strong>刷新未完成</strong><span>无法读取最新治理状态，当前显示上次读取的记录。请重新读取后核对。</span><button class="secondary-button" data-action="refresh-governance">重新读取</button></div>' : '')
    + (memoryActionError ? '<div class="page-status memory-action-error" role="alert"><strong>操作未完成</strong><span>请求未成功返回，结果尚未确认。请先刷新治理状态核对，再决定是否重试；页面保留上次读取的记录。</span><button class="secondary-button" data-action="refresh-governance">刷新治理状态</button></div>' : '')
    + customCouncilsSection
    + customSkillsSection
    + statusSummary + editHint
    + section('skill', '项目技能', '已经跑通的做法会写明属于哪个项目。之后在那个项目里做同类任务时会直接参考。', placed.skill)
    + section('memory', '记忆', '不绑定某一次项目命令的事实和工具规则，后续任务会直接参考。', placed.memory)
    + (placed.skip.length ? section('skip', '不收录', '这些是当时用来核对产物的临时命令。不做成技能，也不放进记忆。', placed.skip) : '')
    + renderMemoryActivityArchive('page')
    + '<div class="route-heading"><div><span class="eyebrow">后台整理</span><h2>后台整理状态</h2></div></div>'
    + '<div class="run-history-list">' + (dreams.map((dream) => '<div class="run-history-row"><div class="run-history-copy"><strong>后台记忆整理 · ' + escapeHtml(shortDigest(dream.runId)) + '</strong><span>' + escapeHtml(statusDisplayLabel(dream.state)) + ' · ' + escapeHtml(formatTime(dream.startedAtMs)) + '</span></div><span class="run-history-state">' + escapeHtml(dream.errorCode ? reasonDisplayLabel(dream.errorCode) : (dream.finishedAtMs ? '已完成' : '运行中')) + '</span></div>').join('') || '<div class="page-status page-status-empty"><strong>暂无后台整理记录</strong><span>当前没有后台记忆整理运行记录。</span></div>') + '</div>'
    + '<button class="secondary-button" data-action="navigate" data-page="workbench">返回工作台</button></div>';
};
const renderSafetyPage = (): string => {
  const approvals = model.approvals.filter((approval) => isApprovalStatusList(approval.state));
  const controlled = model.composer.mode === 'CONTROLLED';
  const network = controlled
    ? networkAccessSummary(controlledNetworkTargets.text, controlledNetworkTargets.parsed, controlledNetworkTargets.error).label
    : '关闭';
  const records = executionRecords.slice(-12).reverse();
  const latestApproval = approvals[0];
  const actionRows = latestApproval ? [
    ['能力', latestApproval.capability || '未提供'],
    ['审批状态', latestApproval.state],
    ['策略判定', '未提供'],
    ['风险等级', latestApproval.risk ?? '未提供'],
    ['required controls', '未提供'],
    ['适用范围', latestApproval.scope?.snapshotDigest ? `快照 ${latestApproval.scope.snapshotDigest.slice(0, 20)}…` : '未提供'],
    ['策略版本', latestApproval.policyVersion ?? '未提供'],
    ['权限上限来源', '未提供']
  ] : [];
  const rows = [
    ['命令执行', controlled ? '需要确认' : '关闭'],
    ['文件写入', controlled ? '需要确认' : '关闭'],
    ['外部网络', network]
  ].map(([k, v]) => '<div class="run-history-row"><div class="run-history-copy"><strong>' + escapeHtml(k) + '</strong><span>' + escapeHtml(v) + '</span></div></div>').join('');
  const recordRows = records.map((record) => {
    const copy = executionRecordCopy(record, executionRecords);
    return '<div class="run-history-row"><div class="run-history-copy"><strong>' + escapeHtml(executionTypeLabel(record.recordType)) + '</strong><span>' + escapeHtml(copy.action) + ' · ' + escapeHtml(formatTime(record.updatedAtMs)) + '</span>' + copy.detail + '</div><span class="run-history-state">' + escapeHtml(executionStateLabel(record.state)) + '</span></div>';
  }).join('');
  return `<div class="page-placeholder"><span class="eyebrow">能力与安全</span><h1>能力与安全</h1>
    ${accessControls.settingsHTML()}
    <div class="run-history-list">${rows}</div>
    <div class="route-heading"><div><span class="eyebrow">动作审批</span><h2>待审批动作信息</h2></div><span class="route-count">${actionRows.length ? '已记录' : '暂无'}</span></div>
    ${actionRows.length ? `<div class="run-history-list">${actionRows.map(([k, v]) => '<div class="run-history-row"><div class="run-history-copy"><strong>' + escapeHtml(k) + '</strong><span>' + escapeHtml(v) + '</span></div></div>').join('')}</div>` : '<div class="page-status page-status-empty"><strong>暂无待审批动作</strong><span>收到审批请求后显示已记录字段；未提供的策略信息保持未知。</span></div>'}
    <div class="route-heading"><div><span class="eyebrow">执行状态</span><h2>受控记录</h2></div><span class="route-count">${records.length} 条</span></div>
    <p class="panel-purpose">每条写明当时的命令或路径、工作目录，以及为什么同意、拒绝或取消。</p>
    ${recordRows ? `<div class="run-history-list">${recordRows}</div>` : '<div class="page-status page-status-empty"><strong>暂无受控记录</strong><span>当前没有已保存的动作请求、审批或一次性授权。</span></div>'}
    ${approvals.length ? `<section class="workbench-approvals" aria-label="审批与授权状态"><div class="transcript-heading"><div><span class="eyebrow">审批</span><h2>审批与授权状态</h2></div></div>${approvals.map(renderApprovalCard).join('')}</section>` : ''}
    <button class="secondary-button" data-action="navigate" data-page="workbench">返回工作台</button>
  </div>`;
};
const renderRecoveryDetails = (recovery: NonNullable<typeof lastRecovery>): string => {
  const recoveryRecordRow = (record: Record<string, unknown>, label: string): string => {
    const recordId = typeof record.recordId === 'string' ? record.recordId : '未知记录';
    const state = typeof record.state === 'string' ? record.state : '未知状态';
    const runId = typeof record.runId === 'string' ? record.runId : '';
    const operationId = typeof record.operationId === 'string' ? record.operationId : '';
    const recordDigest = typeof record.recordDigest === 'string' ? record.recordDigest : '';
    const transition = record.transition && typeof record.transition === 'object' && !Array.isArray(record.transition) ? record.transition as Record<string, unknown> : undefined;
    const metadata = transition?.metadata && typeof transition.metadata === 'object' && !Array.isArray(transition.metadata) ? transition.metadata as Record<string, unknown> : undefined;
    const reason = typeof record.reason === 'string' ? record.reason : typeof metadata?.reason === 'string' ? metadata.reason : '';
    const view = '<button class="governance-button" data-action="view-recovery-record" data-record-id="' + escapeHtml(recordId) + '">查看状态</button>';
    const digestAttr = recordDigest ? ' data-record-digest="' + escapeHtml(recordDigest) + '"' : '';
    const approvalAction = label === '待处理审批' && ['REQUESTED', 'PRESENTED'].includes(state)
      ? '<button class="governance-button governance-button-warning" data-action="cancel-recovery-approval" data-record-id="' + escapeHtml(recordId) + '"' + digestAttr + '>安全取消</button>'
      : '';
    const leaseAction = label === '一次性授权' && ['PROPOSED', 'ACTIVE', 'CONSUMING'].includes(state)
      ? '<button class="governance-button governance-button-danger" data-action="revoke-recovery-lease" data-record-id="' + escapeHtml(recordId) + '"' + digestAttr + '>撤销授权</button>'
      : '';
    return '<div class="run-history-row" data-recovery-record="' + escapeHtml(recordId) + '"><div class="run-history-copy"><strong>' + escapeHtml(label) + '</strong><span>记录 ' + escapeHtml(shortDigest(recordId)) + (operationId ? ' · 操作 ' + escapeHtml(shortDigest(operationId)) : '') + '</span><small>状态 ' + escapeHtml(executionStateLabel(state)) + (runId ? ' · 运行 ' + escapeHtml(shortDigest(runId)) : '') + (reason ? ' · 原因 ' + escapeHtml(reasonDisplayLabel(reason)) : '') + (recordDigest ? ' · 校验摘要 ' + escapeHtml(shortDigest(recordDigest)) : '') + '</small></div><span class="run-history-state">' + escapeHtml(executionStateLabel(state)) + '</span><div class="governance-actions">' + view + approvalAction + leaseAction + '</div></div>';
  };
  const approvalRows = recovery.pendingApprovalRecords.map((record) => recoveryRecordRow(record, '待处理审批'));
  const leaseRows = recovery.leaseRecords.map((record) => recoveryRecordRow(record as unknown as Record<string, unknown>, '一次性授权'));
  const executionRows = recovery.executionRecords.slice(-12).reverse().map((record) => {
    const copy = executionRecordCopy(record, recovery.executionRecords);
    return '<div class="run-history-row"><div class="run-history-copy"><strong>' + escapeHtml(executionTypeLabel(record.recordType)) + '</strong><span>' + escapeHtml(copy.action) + ' · ' + escapeHtml(formatTime(record.updatedAtMs)) + '</span>' + copy.detail + '<small>状态 ' + escapeHtml(executionStateLabel(record.state)) + (record.recordDigest ? ' · 校验摘要 ' + escapeHtml(shortDigest(record.recordDigest)) : '') + '</small></div><span class="run-history-state">' + escapeHtml(executionStateLabel(record.state)) + '</span><button class="governance-button" data-action="view-recovery-record" data-record-id="' + escapeHtml(record.recordId) + '">查看状态</button></div>';
  });
  const workspaceLine = recovery.workspace
    ? '<div class="runtime-line"><i data-lucide="git-branch"></i><span>工作区检查：' + escapeHtml((recovery.workspace.statusCodes ?? []).join(', ') || '未发现状态码') + ' · 路径摘要 ' + String((recovery.workspace.pathDigests ?? []).length) + ' 条' + (recovery.workspace.pathDigestTruncated ? '（已截断）' : '') + '</span></div>'
    : '';
  const remote = recovery.remote ?? { state: 'LOCAL_ONLY' as const, reason: '当前只使用本地恢复存储' };
  const remoteLine = '<div class="runtime-line" data-recovery-remote-state="' + escapeHtml(remote.state) + '"><i data-lucide="cloud"></i><span>远端状态：' + escapeHtml(statusDisplayLabel(remote.state, '未读取')) + (remote.endpoint ? ' · ' + escapeHtml(remote.endpoint) : '') + (remote.reason ? ' · ' + escapeHtml(reasonDisplayLabel(remote.reason)) : '') + '</span></div>';
  const count = recovery.executionRecords.length + recovery.pendingApprovalRecords.length + recovery.leaseRecords.length;
  const executionBlock = executionRows.length ? '<div class="run-history-list" aria-label="执行记录">' + executionRows.join('') + '</div>' : '<div class="empty-note">暂无可恢复执行记录</div>';
  const approvalBlock = approvalRows.length ? '<div class="run-history-list" aria-label="待处理审批">' + approvalRows.join('') + '</div>' : '<div class="empty-note">暂无待处理审批</div>';
  const leaseBlock = leaseRows.length ? '<div class="run-history-list" aria-label="一次性授权记录">' + leaseRows.join('') + '</div>' : '<div class="empty-note">暂无一次性授权记录</div>';
  const workspaceSummary = recovery.workspace
    ? ' · 工作区 ' + escapeHtml(statusDisplayLabel(recovery.workspace.status, '未知')) + ' · 差异 ' + String(recovery.workspace.changedFiles ?? 0) + '（暂存 ' + String(recovery.workspace.staged ?? 0) + ' / 未暂存 ' + String(recovery.workspace.unstaged ?? 0) + ' / 未跟踪 ' + String(recovery.workspace.untracked ?? 0) + ' / 冲突 ' + String(recovery.workspace.conflicted ?? 0) + '）'
    : '';
  return '<div class="run-history-row"><div class="run-history-copy"><strong>最近恢复检查</strong><span>' + String(recovery.reconciled) + ' 条待恢复记录 · ' + escapeHtml(formatTime(recovery.atMs)) + '</span><small>执行 ' + String(recovery.execution) + ' · 角色 ' + String(recovery.roles) + ' · 后台记忆整理 ' + String(recovery.dream) + ' · 待审批 ' + String(recovery.pendingApprovals) + ' · 已撤销授权 ' + String(recovery.revokedLeases) + workspaceSummary + '</small></div><span class="run-history-state">已核对</span></div><section class="recovery-details" aria-label="恢复逐项详情"><div class="section-heading"><div><span class="section-kicker">恢复详情</span><h3>逐项恢复事实</h3></div><span class="context-count">' + String(count) + ' 条记录</span></div>' + executionBlock + approvalBlock + leaseBlock + workspaceLine + remoteLine + '</section>';
};

const renderDiagnosticsPage = (): string => {
  const health = model.runtime.runtimeReady === true ? '健康检查通过' : model.runtime.platform === 'WINDOWS' ? '等待健康检查' : 'Web 预览无本地模型';
  const connection = model.connection.mode === 'LOCAL_RUNTIME' ? '本地运行时' : 'Web 预览';
  const support = model.supportBundle;
  const supportLine = support
    ? `隐私扫描 ${support.privacy.scan.ok ? '通过' : '失败'} · ${support.privacy.scan.violations.length} 个违规`
    : '诊断包尚未生成';
  const usage = model.modelUsage;
  const cacheRate = usage?.status === 'REPORTED' && usage.cacheHitRate !== null
    ? `${(usage.cacheHitRate * 100).toFixed(1)}%`
    : '未知';
  const cacheCoverage = usage?.cacheCoverage !== null && usage?.cacheCoverage !== undefined
    ? `${(usage.cacheCoverage * 100).toFixed(1)}%`
    : '未知';
  const cachedTokens = usage?.status === 'REPORTED' ? String(usage.cachedInputTokens) : '未知';
  const uncachedTokens = usage?.status === 'REPORTED' ? String(usage.uncachedInputTokens) : '未知';
  const cacheLine = usage
    ? `命中率 ${cacheRate} · 覆盖率 ${cacheCoverage} · 已复用 ${cachedTokens} 个令牌 · 未复用 ${uncachedTokens} 个令牌 · 输入 ${usage.inputTokens} 个令牌`
    : '尚无模型用量记录';
  return `
    <div class="page-placeholder"><span class="eyebrow">设置与诊断</span><h1>设置与诊断</h1>
      <div class="run-history-list">
      <div class="run-history-row"><div class="run-history-copy"><strong>运行时状态</strong><span>${escapeHtml(connection)} · ${escapeHtml(health)}</span></div><span class="run-history-state">${model.runtime.runtimeReady === true ? '就绪' : '未就绪'}</span></div>
        <div class="run-history-row"><div class="run-history-copy"><strong>诊断导出</strong><span>${escapeHtml(supportLine)}</span></div><span class="run-history-state">${support ? '可用' : '未生成'}</span></div>
        <div class="run-history-row" data-model-cache="diagnostics"><div class="run-history-copy"><strong>提示缓存</strong><span>${escapeHtml(cacheLine)}</span></div><span class="run-history-state">${usage?.status === 'REPORTED' ? '已观测' : '未知'}</span></div>
      </div>
      ${lastRecovery ? renderRecoveryDetails(lastRecovery) : ''}
      ${exportNotice ? `<div class="page-status" role="status">${escapeHtml(exportNotice)}</div>` : ''}
      <div class="diagnostic-actions"><button class="primary-action diagnosis-inline-btn" data-action="open-task-diagnosis"><i data-lucide="heart-pulse"></i><span>任务问题定位（子Agent）</span></button><button class="secondary-button" data-action="open-rsi-cohort">跨任务 RSI 聚合</button><button class="secondary-button" data-action="run-recovery-check" ${desktopBridge.isNative() ? '' : 'disabled'}>恢复检查</button><button class="secondary-button" data-action="export-data" data-scope="all" ${desktopBridge.isNative() ? '' : 'disabled'}>导出全部数据</button></div>
    </div>
  `;
};
const renderRunsPage = (): string => {
  const allRuns = projectionRuns.slice().sort((left, right) => right.startedAtMs - left.startedAtMs);
  const perPage = 50;
  const pageCount = Math.max(1, Math.ceil(allRuns.length / perPage));
  if (runsPage > pageCount) runsPage = pageCount;
  const runs = allRuns.slice((runsPage - 1) * perPage, runsPage * perPage);
  const summary = allRuns.length > 0 ? allRuns.length + " 次运行" : "暂无运行记录";
  return `<div class="page-placeholder"><span class="eyebrow">运行记录</span><h1>运行记录</h1>
    <div class="route-heading"><div><span class="eyebrow">运行投影</span><h2>${escapeHtml(summary)}</h2></div><span class="route-count">${runs.length} 条已载入</span></div>
    ${runs.length === 0 ? `<div class="page-status page-status-empty"><strong>暂无运行记录</strong><span>当前投影还没有持久化运行记录。</span></div>` : `<div class="run-history-list">${runs.map((run) => `<div class="run-history-row" data-run-id="${escapeHtml(run.runId)}"><div class="run-history-copy"><strong>${escapeHtml(run.title)}</strong><span>${escapeHtml(statusDisplayLabel(run.state, '状态未读取'))} · ${escapeHtml(formatTime(run.startedAtMs))} · 已记录 ${run.lastEventSequence} 项事件</span></div><span class="run-history-state">${escapeHtml(run.terminal ? "已结束" : "进行中")}</span><button class="secondary-button" data-action="open-task-diagnosis" data-run-id="${escapeHtml(run.runId)}">定位</button><button class="secondary-button" data-action="focus-run" data-run-id="${escapeHtml(run.runId)}">查看</button></div>`).join("")}</div>`}
    ${allRuns.length > perPage ? '<div class="route-heading"><button class="secondary-button" data-action="runs-page" data-delta="-1" ' + (runsPage <= 1 ? 'disabled' : '') + '>上一页</button><span class="route-count">第 ' + runsPage + ' / ' + pageCount + ' 页</span><button class="secondary-button" data-action="runs-page" data-delta="1" ' + (runsPage >= pageCount ? 'disabled' : '') + '>下一页</button></div>' : ''}
    <button class="secondary-button" data-action="navigate" data-page="workbench">返回工作台</button></div>`;
};



const renderPageStatus = (page: string): string => {
  const meta = primaryPages[page] ?? { title: '页面', description: '内容正在准备。' };
  const stale = model.connection.state === 'ERROR' ? 'stale' : '';
  const loading = !stale && page !== 'workbench' && !model.workspace.granted;
  const body = loading
    ? '<div class="page-status page-status-loading"><i data-lucide="loader-circle" class="spin"></i><span>正在加载页面数据…</span></div>'
    : stale
      ? '<div class="page-status page-status-stale" role="alert"><strong>连接状态已过期</strong><span>连接失败，请检查本地运行时状态。</span></div>'
      : '<div class="page-status page-status-empty"><strong>暂无内容</strong><span>' + escapeHtml(meta.description) + '</span></div>';
  return '<div class="page-placeholder"><span class="eyebrow">' + escapeHtml(meta.title) + '</span><h1>' + escapeHtml(meta.title) + '</h1>' + body + '<button class="secondary-button" data-action="navigate" data-page="workbench">返回工作台</button></div>';
};

const liveRegions = new WeakMap<HTMLElement, { inputs: unknown[]; html: string }>();
type ScrollSnapshot = { key: string; top: number; left: number };
const scrollAnchors = (element: HTMLElement): HTMLElement[] => [
  element,
  ...[...element.querySelectorAll<HTMLElement>('[data-scroll-anchor], .file-preview pre')]
];
const captureScrollPositions = (element: HTMLElement): ScrollSnapshot[] => scrollAnchors(element).map((node, index) => ({
  key: node === element ? '__root__' : node.dataset.scrollAnchor ?? `${node.tagName.toLowerCase()}:${node.className}:${index}`,
  top: node.scrollTop,
  left: node.scrollLeft
}));
const restoreScrollPositions = (element: HTMLElement, snapshots: ScrollSnapshot[]): void => {
  const nodes = new Map(scrollAnchors(element).map((node, index) => [
    node === element ? '__root__' : node.dataset.scrollAnchor ?? `${node.tagName.toLowerCase()}:${node.className}:${index}`,
    node
  ]));
  snapshots.forEach(({ key, top, left }) => {
    const node = nodes.get(key);
    if (!node) return;
    node.scrollTop = Math.min(top, Math.max(0, node.scrollHeight - node.clientHeight));
    node.scrollLeft = Math.min(left, Math.max(0, node.scrollWidth - node.clientWidth));
  });
};
const patchLiveRegion = (element: HTMLElement | null, inputs: unknown[], html: () => string, scrollSelector?: string): void => {
  if (!element) return;
  const previous = liveRegions.get(element);
  if (previous && inputs.length === previous.inputs.length && inputs.every((value, i) => value === previous.inputs[i])) return;
  const content = html();
  // The initial shell already contains the same HTML. Avoid replacing it a
  // second time just to seed the cache; that replacement resets scroll/layout
  // in the WebView and is visible as a brief panel jump during startup.
  const needsPatch = previous ? content !== previous.html : element.innerHTML !== content;
  if (needsPatch) {
    const scrollPositions = captureScrollPositions(element);
    const scrollTarget = scrollSelector ? element.querySelector<HTMLElement>(scrollSelector) : element;
    const scroll = scrollTarget?.scrollTop ?? 0;
    element.querySelectorAll<HTMLDetailsElement>('details[data-disclosure-id]').forEach(detail => contextDisclosureState.set(detail.dataset.disclosureId!, detail.open));
    syncRegionContent(element, content, historyIcons);
    syncMemoryActionControls();
    restoreScrollPositions(element, scrollPositions);
    const restoredTarget = scrollSelector ? element.querySelector<HTMLElement>(scrollSelector) : element;
    if (restoredTarget && scroll !== 0) restoredTarget.scrollTop = scroll;
  }
  liveRegions.set(element, { inputs, html: content });
};
const contextPanelInputs = (): unknown[] => [threadArchives, model.workspace, model.runtime, model.composer.mode,
  model.approvals, [...pendingApprovalResolutions].join(','), inlineApprovalConfirmation?.requestId ?? '', executionRecords, model.memories, model.dreamRuns,
  model.plugins, model.pluginVersions, model.evolutionProposals, model.evolutionReports, model.evolutionControl,
  model.decisions, model.feedback, model.supportBundle, model.modelEgress, model.modelUsage,
  model.activeRun, model.activeThreadId, model.threads, model.processVerification,
  activeClarification()?.requestId ?? '', activeClarification()?.submitting ?? false,
  model.continuousVerification, model.timeline, controlledNetworkTargets.text, controlledNetworkTargets.error,
  governanceActionNotice, governanceReadFailed, memoryActionError, dreamMaintenanceUserStopped, dreamMaintenanceAutoStartFailed, dreamMaintenanceStarting, taskActionNotice, taskExportBusy, taskExportNotice, taskProgressMessage, running];
let contextPanelPatchTimer: number | undefined;
let contextPanelPointerDown = false;
let pendingContextPanelPatch: { element: HTMLElement; inputs: unknown[]; html: () => string } | undefined;
const flushPendingContextPanel = (): void => {
  contextPanelPatchTimer = undefined;
  if (contextPanelPointerDown) return;
  const pending = pendingContextPanelPatch;
  pendingContextPanelPatch = undefined;
  if (!pending || !pending.element.isConnected || pending.element !== app.querySelector('.context-panel')) return;
  patchLiveRegion(pending.element, pending.inputs, pending.html);
};
const patchContextPanel = (element: HTMLElement | null, inputs: unknown[], html: () => string): void => {
  if (!element) return;
  const previous = liveRegions.get(element);
  if (previous && previous.inputs.length === inputs.length && inputs.every((value, index) => value === previous.inputs[index])) return;
  pendingContextPanelPatch = { element, inputs, html };
  // A refresh replaces the whole panel. Doing that between pointerdown and
  // click removes the button under the cursor, so the click never arrives.
  if (contextPanelPointerDown) return;
  // Bound the refresh rate without postponing updates indefinitely during a stream.
  if (contextPanelPatchTimer !== undefined) return;
  contextPanelPatchTimer = window.setTimeout(flushPendingContextPanel, 700);
};
function flushContextPanelImmediate(): void {
  if (contextPanelPatchTimer !== undefined) {
    window.clearTimeout(contextPanelPatchTimer);
    contextPanelPatchTimer = undefined;
  }
  pendingContextPanelPatch = undefined;
  if (contextVisible) {
    patchLiveRegion(app?.querySelector<HTMLElement>('.context-panel') ?? null, contextPanelInputs(), renderContextContent);
  }
}
let liveTimeline: { container: HTMLElement; human: LiveTimeline;
  source?: TimelineItem[]; focus?: string | null } | undefined;
const PARKED_LIVE_LIMIT = 6;
const parkedLiveTimelines = new Map<string, LiveTimeline>();
function resetLiveTimeline(): void {
  if (liveTimeline) {
    liveTimeline.human.clear();
    liveTimeline = undefined;
  } else {
    app?.querySelector<HTMLElement>('[data-live-human]')?.replaceChildren();
  }
}
/** Keep a session's painted transcript so the next visit does not rebuild it. */
function parkLiveTimeline(sessionId: string | undefined): void {
  if (!liveTimeline) return;
  const timeline = liveTimeline.human;
  liveTimeline = undefined;
  if (!sessionId || !timeline.hasRows()) {
    timeline.clear();
    return;
  }
  const previous = parkedLiveTimelines.get(sessionId);
  if (previous && previous !== timeline) previous.clear();
  timeline.park();
  parkedLiveTimelines.delete(sessionId);
  parkedLiveTimelines.set(sessionId, timeline);
  while (parkedLiveTimelines.size > PARKED_LIVE_LIMIT) {
    const oldest = parkedLiveTimelines.keys().next().value;
    if (oldest === undefined) break;
    const dropped = parkedLiveTimelines.get(oldest);
    parkedLiveTimelines.delete(oldest);
    if (dropped && dropped !== timeline) dropped.clear();
  }
}
function attachLiveTimeline(container: HTMLElement): void {
  observeTranscriptResize(app?.querySelector<HTMLElement>('.transcript') ?? null);
  const humanHost = container.querySelector<HTMLElement>('[data-live-human]');
  if (!humanHost) return;
  const parked = parkedLiveTimelines.get(sessionController.selectedId);
  if (parked) {
    parkedLiveTimelines.delete(sessionController.selectedId);
    if (!parked.isMountedIn(humanHost)) parked.retarget(humanHost);
    liveTimeline = { container, human: parked, source: undefined, focus: undefined };
    return;
  }
  if (!liveTimeline || liveTimeline.container !== container || !liveTimeline.human.isMountedIn(humanHost)) {
    liveTimeline = {
      container,
      human: new LiveTimeline(
        humanHost,
        timelineEntryHtml,
        historyIcons,
        followLiveTranscript,
        showLiveTaskCopy,
        toolDisplayLabel,
        {
          toolRowHtml: processGroupRowHtml,
          formatTime,
          beforePaint: () => {
            if (inLiveViewTransaction || transcriptStick) return;
            const transcript = app?.querySelector<HTMLElement>('.transcript');
            if (!transcript) return;
            const anchor = captureTranscriptAnchor(transcript);
            return () => restoreTranscriptAnchor(transcript, anchor);
          }
        }
      )
    };
  }
}
const liveTaskRunning = (): boolean => Boolean(model.activeRun && !clarificationRunEnded(model.activeRun.state));
/**
 * User-facing "this task is still going". The `running` bridge lock stays set
 * after cancel until the process exits, and must not keep the old progress copy.
 */
const showLiveTaskCopy = (): boolean =>
  !clarificationRunEnded(model.activeRun?.state) && (running || liveTaskRunning());
/** A running task queues the next message, so the box stays editable. */
const composerFollowUpOpen = (): boolean => running || liveTaskRunning();
const composerInputLocked = (): boolean => workspaceChanging || (!model.composer.enabled && !composerFollowUpOpen());
const setDisabledIfChanged = (control: HTMLButtonElement | HTMLTextAreaElement, locked: boolean): void => {
  if (control.disabled !== locked) control.disabled = locked;
};
let inLiveViewTransaction = false;
let transcriptRevealToken = 0;
type TranscriptReadingAnchor = { element: HTMLElement; top: number };
const captureTranscriptAnchor = (transcript: HTMLElement): TranscriptReadingAnchor | undefined => {
  if (transcriptStick || transcript.scrollHeight <= transcript.clientHeight) return undefined;
  const bounds = transcript.getBoundingClientRect();
  const visibleTop = bounds.top;
  const candidates = [...transcript.querySelectorAll<HTMLElement>('[data-live-human] .stream-text-chunk, [data-live-human] .timeline-item')];
  let fallback: TranscriptReadingAnchor | undefined;
  for (const candidate of candidates) {
    const box = candidate.getBoundingClientRect();
    if (box.height <= 0 || box.bottom <= visibleTop || box.top >= bounds.bottom) continue;
    if (box.top >= visibleTop) return { element: candidate, top: box.top };
    if (!fallback) fallback = { element: candidate, top: box.top };
  }
  return fallback;
};
const restoreTranscriptAnchor = (transcript: HTMLElement, anchor: TranscriptReadingAnchor | undefined): void => {
  if (!anchor || transcriptStick || !anchor.element.isConnected) return;
  const delta = anchor.element.getBoundingClientRect().top - anchor.top;
  if (Math.abs(delta) >= 0.5) {
    restoreTranscriptScroll(transcript, Math.max(0, transcript.scrollTop + delta));
  }
};
/** Put the latest message at the bottom of the middle transcript. */
const scrollTranscriptToLatest = (): boolean => {
  const transcript = app?.querySelector<HTMLElement>('.transcript');
  if (!transcript) return false;
  const targetTop = transcriptScrollMax(transcript);
  if (Math.abs(transcript.scrollTop - targetTop) > 0.5) {
    restoreTranscriptScroll(transcript, targetTop);
  }
  return transcriptDistanceFromBottom(transcript) <= transcriptBottomTolerance;
};
const followLiveTranscript = (): void => {
  if (!transcriptStick) return;
  const transcript = app?.querySelector<HTMLElement>('.transcript');
  if (!transcript) return;
  const beforeTop = transcript.scrollTop;
  // Scroll synchronously in the same frame as DOM writes to avoid a 1-frame jump.
  if (scrollTranscriptToLatest()) {
    if (transcriptFollowFrame !== undefined) {
      cancelAnimationFrame(transcriptFollowFrame);
      transcriptFollowFrame = undefined;
    }
    return;
  }
  const afterTop = transcript.scrollTop;
  if (Math.abs(afterTop - beforeTop) < 0.5 && transcriptDistanceFromBottom(transcript) <= 8) return;
  if (transcriptFollowFrame !== undefined) return;
  let attempts = 0;
  const step = (): void => {
    transcriptFollowFrame = undefined;
    const current = app?.querySelector<HTMLElement>('.transcript');
    if (!current || !transcriptStick || transcriptDistanceFromBottom(current) <= transcriptBottomTolerance) return;
    const prev = current.scrollTop;
    const settled = scrollTranscriptToLatest();
    if (settled) return;
    if (Math.abs(current.scrollTop - prev) < 0.5 && transcriptDistanceFromBottom(current) <= 8) return;
    attempts += 1;
    if (attempts < 3) transcriptFollowFrame = requestAnimationFrame(step);
  };
  transcriptFollowFrame = requestAnimationFrame(step);
};
let transcriptResizeObserver: ResizeObserver | undefined;
let observedTranscript: HTMLElement | undefined;
const observeTranscriptResize = (transcript: HTMLElement | null): void => {
  if (typeof ResizeObserver === 'undefined') return;
  if (transcript === observedTranscript) return;
  transcriptResizeObserver?.disconnect();
  transcriptResizeObserver = undefined;
  observedTranscript = undefined;
  if (!transcript) return;
  transcriptResizeObserver = new ResizeObserver(() => {
    if (!transcript.isConnected || !transcriptStick) return;
    if (transcriptDistanceFromBottom(transcript) > transcriptBottomTolerance) {
      recordTranscriptStickTrace('resize', transcript);
      followLiveTranscript();
    }
  });
  transcriptResizeObserver.observe(transcript);
  const inner = transcript.querySelector<HTMLElement>('.transcript-inner');
  if (inner) transcriptResizeObserver.observe(inner);
  observedTranscript = transcript;
};
/**
 * Task switches open on the latest message. Keep pinning across the frames
 * where the conversation is still being mounted, and stop if the user scrolls.
 */
const revealLatestTranscript = (): void => {
  const token = ++transcriptRevealToken;
  transcriptStick = true;
  let attempts = 0;
  const step = (): void => {
    if (token !== transcriptRevealToken || !transcriptStick) return;
    const settled = scrollTranscriptToLatest();
    attempts += 1;
    if (!settled && attempts < 24) requestAnimationFrame(step);
  };
  step();
};
const ACTIVE_RUN_STATES = new Set([
  'CREATED', 'CLASSIFYING', 'PRECHECKING', 'ROUTING', 'ALLOCATING_CONTEXTS',
  'PLANNING', 'EXECUTING_READ', 'SAFETY_EVALUATING', 'EXECUTING', 'VERIFYING',
  'DIAGNOSING', 'RECOVERING', 'PAUSING'
]);
const ACTIONABLE_RUN_STATES = new Set([
  'WAITING_APPROVAL', 'PAUSED', 'PAUSED_UNSUPPORTED', 'QUARANTINED', 'FAILED'
]);
const renderRunStatusHtml = (): string => {
  const waiting = activeClarification();
  if (waiting) {
    return `<i data-lucide="circle-alert"></i><span>${escapeHtml(waiting.submitting ? '正在提交你的说明' : '等待你补充说明')}</span> <small class="run-next-step">在下方回答后，当前任务会继续。</small>`;
  }
  const progress = showLiveTaskCopy() ? taskProgressMessage : '';
  if (progress) {
    return `<i data-lucide="loader-circle" class="spin"></i><span>${escapeHtml(progress)}</span>`;
  }
  const state = model.activeRun?.state;
  const active = Boolean(showLiveTaskCopy() && state && ACTIVE_RUN_STATES.has(state));
  const icon = active ? '<i data-lucide="loader-circle" class="spin"></i>' : '<i data-lucide="shield-check"></i>';
  const hint = state && ACTIONABLE_RUN_STATES.has(state)
    ? ` <small class="run-next-step">${escapeHtml(runStateNextStep(state))}</small>`
    : '';
  return `${icon}<span>${escapeHtml(runStateLabel(state))}</span>${hint}`;
};
const renderRunControls = (): void => {
  refreshComposerCache();
  refreshModeControls();
  patchLiveRegion(app.querySelector('.run-status'), [model.activeRun?.state, taskProgressMessage, activeClarification()?.requestId ?? '', activeClarification()?.submitting ?? false], () => renderRunStatusHtml());
  const waiting = activeClarification();
  const clarificationHost = app.querySelector<HTMLElement>('[data-clarification-host]');
  const clarificationCard = waiting ? clarificationCardHtml(waiting, escapeHtml) : '';
  if (clarificationHost && clarificationHost.innerHTML !== clarificationCard) clarificationHost.innerHTML = clarificationCard;
  const composer = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
  if (composer) {
    setDisabledIfChanged(composer, composerInputLocked());
    const placeholder = waiting
      ? '回答上面的问题。发送后当前任务会继续。'
      : showLiveTaskCopy()
        ? '可以继续补充：点「插队」立即注入当前任务，点「发送」在任务结束后继续。'
        : model.composer.placeholder;
    if (composer.placeholder !== placeholder) composer.placeholder = placeholder;
  }
  const stop = app.querySelector<HTMLButtonElement>('.composer-stop');
  if (stop) { setDisabledIfChanged(stop, !liveTaskRunning()); stop.title = liveTaskRunning() ? '取消任务' : '当前没有运行中的任务'; }
  app.querySelectorAll<HTMLButtonElement>('.timeline-regenerate-button').forEach((button) => {
    setDisabledIfChanged(button, liveTaskRunning() || composerInputLocked());
  });
  const steer = app.querySelector<HTMLButtonElement>('.composer-steer');
  const canSteerNow = (running || liveTaskRunning()) && !waiting;
  if (steer) {
    steer.hidden = !canSteerNow;
    setDisabledIfChanged(steer, !canSteerNow || composerInputLocked());
  }
  const send = app.querySelector<HTMLButtonElement>('.send-button');
  if (send) {
    setDisabledIfChanged(send, composerInputLocked());
    send.title = workspaceChanging ? '目录切换中，请稍候' : waiting ? '发送回答并继续当前任务' : showLiveTaskCopy() ? '发送后会在当前任务结束后继续' : '发送任务';
  }
  syncComposerAttachments();
  syncComposerModelPicker();
  app.querySelectorAll<HTMLButtonElement>('[data-action="open-workspace"]').forEach((button) => {
    button.disabled = running || workspaceChanging;
    button.title = running || workspaceChanging ? '请等待当前任务或目录切换完成' : '';
  });
  // Brand/version come from the hydrated runtime snapshot — the live patch
  // path owns them too or a startup shell render stays 'Web 预览' forever.
  setTextIfChanged(
    app.querySelector<HTMLElement>('.brand-row strong + span'),
    model.runtime.platform === 'WINDOWS' ? 'Windows 本地运行时' : 'Web 预览'
  );
  setTextIfChanged(app.querySelector<HTMLElement>('.version-label'), `v${model.runtime.version}`);
};
const refreshConversationTitle = (): void => {
  const title = conversationTitle();
  const heading = app.querySelector<HTMLElement>('[data-conversation-title]');
  if (!heading) return;
  setTextIfChanged(heading, title);
  if (heading.title !== title) heading.title = title;
};
const composerProjectEditable = (): boolean => !model.activeThreadId;
const composerProjectDisabled = (): boolean =>
  running || liveTaskRunning() || (workspaceChanging && !sessionWorkspaceSyncInFlight);
const renderComposerProjectControl = (workspaceTitle: string): string => composerProjectEditable()
  ? `<button class="composer-project composer-project-button" type="button" data-action="open-project-picker" title="点击切换新任务的项目" aria-label="切换项目：${escapeHtml(workspaceTitle)}" ${composerProjectDisabled() ? 'disabled' : ''}><i data-lucide="folder"></i><span data-composer-project-label>${escapeHtml(workspaceTitle)}</span><i data-lucide="chevron-down"></i></button>`
  : `<span class="composer-project" data-composer-project-label>${escapeHtml(workspaceTitle)}</span>`;

const refreshWorkspaceChrome = (): void => {
  const workspaceTitle = currentProjectName();
  const identity = app.querySelector<HTMLElement>('.workspace-identity strong');
  if (identity) {
    identity.textContent = workspaceTitle;
    identity.title = workspaceTitle;
  }
  const editable = composerProjectEditable();
  const existing = app.querySelector<HTMLElement>('.composer-context > .composer-project');
  if (existing) {
    const isButton = existing.tagName === 'BUTTON';
    if (editable !== isButton) {
      const template = document.createElement('template');
      template.innerHTML = renderComposerProjectControl(workspaceTitle);
      const replacement = template.content.firstElementChild as HTMLElement | null;
      if (replacement) {
        existing.replaceWith(replacement);
        if (editable) historyIcons(replacement);
      }
    } else {
      const composerProjectLabel = existing.querySelector<HTMLElement>('[data-composer-project-label]') ?? existing;
      setTextIfChanged(composerProjectLabel, workspaceTitle);
      if (existing instanceof HTMLButtonElement) {
        existing.setAttribute('aria-label', `切换项目：${workspaceTitle}`);
        existing.disabled = composerProjectDisabled();
      }
    }
  }
  refreshConversationTitle();
};
const syncCellsSessionBanner = (): void => {
  const host = app.querySelector<HTMLElement>('[data-cells-session-banner-host]');
  if (!host) return;
  const html = sessionBannerHtml(model.cellsSession);
  if (host.innerHTML !== html) host.innerHTML = html;
};

const syncFunctionArea = (): void => {
  app.querySelector('.app-shell')?.classList.toggle('context-open', contextVisible);
  const button = app.querySelector<HTMLButtonElement>('.context-toggle');
  if (!button) return;
  const label = contextVisible ? '收起功能区' : '展开功能区';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-expanded', String(contextVisible));
};

const renderSubAgentsPanel = (): string => {
  if (!model.subAgents.length) return '';
  const runningCount = model.subAgents.filter((item) => item.state === 'RUNNING' || item.state === 'STARTING' || item.state === 'WAITING').length;
  const stateLabel = (state: string): string => {
    if (state === 'WAITING') return '等待前置依赖';
    if (state === 'SKIPPED') return '已跳过';
    if (state === 'RUNNING' || state === 'STARTING') return '运行中';
    if (state === 'SUCCEEDED') return '已完成';
    if (state === 'CANCELLED') return '已取消';
    if (state === 'FAILED') return '失败';
    return state;
  };
  const stateClass = (state: string): string => {
    if (state === 'WAITING') return 'subagent-state-waiting';
    if (state === 'SKIPPED') return 'subagent-state-skipped';
    if (state === 'RUNNING' || state === 'STARTING') return 'subagent-state-running';
    if (state === 'SUCCEEDED') return 'subagent-state-succeeded';
    if (state === 'FAILED' || state === 'CANCELLED') return 'subagent-state-failed';
    return '';
  };
  const rows = model.subAgents.map((agent) => {
    const modeTag = agent.isolation === 'shared_scoped'
      ? '路径写隔离'
      : (agent.mode === 'workspace_write' ? 'Worktree 写隔离' : '只读并行');
    const metaParts = [
      agent.model ? agent.model : '',
      agent.worktreeBranch ? `分支 ${agent.worktreeBranch}` : '',
      Array.isArray(agent.dependsOn) && agent.dependsOn.length > 0 ? `依赖 ${agent.dependsOn.join(', ')}` : '',
      typeof agent.turn === 'number' && agent.turn > 1 ? `第 ${agent.turn} 轮会话` : '',
      agent.currentTool && (agent.state === 'RUNNING' || agent.state === 'STARTING') ? `当前工具 ${agent.currentTool}` : '',
      typeof agent.toolCallsCount === 'number' && agent.toolCallsCount > 0 ? `${agent.toolCallsCount} 次工具` : '',
      typeof agent.totalTokens === 'number' && agent.totalTokens > 0 ? `${agent.totalTokens.toLocaleString()} tok` : '',
      typeof agent.changedFilesCount === 'number' && agent.changedFilesCount > 0 ? `${agent.changedFilesCount} 个改动文件` : '',
      agent.integrated ? '已合并' : '',
      agent.errorCode ? `错误 ${agent.errorCode}` : ''
    ].filter(Boolean).join(' · ');
    const rolePill = agent.role ? `<span class="subagent-pill">${escapeHtml(agent.role)}</span>` : '';
    const previewHtml = agent.summaryPreview
      ? `<details class="subagent-preview"><summary>结果摘要</summary><div class="subagent-preview-body">${escapeHtml(agent.summaryPreview)}</div></details>`
      : '';
    return `<div class="subagent-row" data-subagent-id="${escapeHtml(agent.agentId)}">
      <div class="subagent-row-main">
        <div class="subagent-row-title"><span>${escapeHtml(agent.name)}</span>${rolePill}<span class="subagent-pill">${escapeHtml(modeTag)}</span></div>
        <div class="subagent-row-meta">${escapeHtml(metaParts || agent.task)}</div>
        ${previewHtml}
      </div>
      <span class="subagent-pill ${stateClass(agent.state)}">${escapeHtml(stateLabel(agent.state))}</span>
    </div>`;
  }).join('');
  return `<details class="workbench-subagents" ${runningCount > 0 ? 'open' : ''}>
    <summary>并行子代理（${runningCount > 0 ? `${runningCount} 进行中 / ` : ''}共 ${model.subAgents.length} 个）</summary>
    <div class="subagent-list">${rows}</div>
  </details>`;
};

const renderCouncilsPanel = (): string => {
  const councils = model.councils ?? [];
  if (!councils.length) return '';
  const runningCount = councils.filter((item) => item.state === 'RUNNING').length;
  const phaseLabel = (phase: string): string => {
    if (phase === 'PROPOSALS') return '独立提案中';
    if (phase === 'CRITIQUE') return '交叉质疑中';
    if (phase === 'SYNTHESIS') return '主席综合中';
    if (phase === 'COMPLETED') return '已完成';
    return phase;
  };
  const outcomeLabel = (outcome?: string): string => {
    if (outcome === 'CONSENSUS') return '达成共识';
    if (outcome === 'RECOMMEND_WITH_CAVEATS') return '附条件建议';
    if (outcome === 'SPLIT_NEEDS_VERIFICATION') return '分歧待验证';
    if (outcome === 'ABSTAIN') return '弃权 / 证据不足';
    return '';
  };
  const outcomeClass = (state: string, outcome?: string): string => {
    if (state === 'RUNNING') return 'council-state-running';
    if (outcome === 'CONSENSUS') return 'council-state-consensus';
    if (outcome === 'RECOMMEND_WITH_CAVEATS') return 'council-state-caveats';
    if (outcome === 'SPLIT_NEEDS_VERIFICATION' || outcome === 'ABSTAIN' || state === 'FAILED') return 'council-state-split';
    return '';
  };
  const cards = councils.map((council) => {
    const statusText = council.state === 'RUNNING'
      ? phaseLabel(council.phase)
      : (outcomeLabel(council.outcome) || '已完成');
    const diversityTag = council.isMultiModel
      ? `多模型 (${council.distinctModels?.length ?? 2})`
      : '多视角专家团';
    const metaParts = [
      council.presetLabel || council.preset,
      council.roundsCompleted
        ? `${council.roundsCompleted} 轮审议`
        : (council.roundsPlanned ? `计划 ${council.roundsPlanned} 轮` : ''),
      typeof council.succeededCount === 'number' && typeof council.expertCount === 'number'
        ? `${council.succeededCount}/${council.expertCount} 位专家完成`
        : `${council.experts.length} 位专家`,
      typeof council.consensusCount === 'number' ? `共识 ${council.consensusCount}` : '',
      typeof council.disagreementCount === 'number' && council.disagreementCount > 0 ? `分歧 ${council.disagreementCount}` : '',
      typeof council.totalTokens === 'number' && council.totalTokens > 0 ? `${council.totalTokens.toLocaleString()} tok` : ''
    ].filter(Boolean).join(' · ');
    const expertRows = council.experts.map((expert) => {
      const expertMeta = [
        expert.role,
        expert.model || '',
        typeof expert.roundsParticipated === 'number' && expert.roundsParticipated > 0 ? `${expert.roundsParticipated} 轮` : '',
        typeof expert.totalTokens === 'number' && expert.totalTokens > 0 ? `${expert.totalTokens.toLocaleString()} tok` : ''
      ].filter(Boolean).join(' · ');
      return `<div class="council-expert-row">
        <span class="council-expert-name">${escapeHtml(expert.name)}</span>
        <span class="council-expert-meta">${escapeHtml(expertMeta)}</span>
      </div>`;
    }).join('');
    return `<div class="council-card" data-council-id="${escapeHtml(council.councilId)}">
      <div class="council-card-head">
        <div class="council-card-title">
          <span>${escapeHtml(council.topic)}</span>
          <span class="subagent-pill">${escapeHtml(diversityTag)}</span>
        </div>
        <span class="subagent-pill ${outcomeClass(council.state, council.outcome)}">${escapeHtml(statusText)}</span>
      </div>
      <div class="council-card-meta">${escapeHtml(metaParts)}</div>
      ${council.verdictPreview ? `<div class="council-verdict">${escapeHtml(council.verdictPreview)}</div>` : ''}
      ${expertRows ? `<div class="council-experts">${expertRows}</div>` : ''}
    </div>`;
  }).join('');
  return `<details class="workbench-councils" ${runningCount > 0 ? 'open' : ''}>
    <summary>专家团会诊（${runningCount > 0 ? `${runningCount} 进行中 / ` : ''}共 ${councils.length} 场）</summary>
    <div class="council-list">${cards}</div>
  </details>`;
};

const renderLiveView = (): void => {
  syncExperienceNavCount();
  syncCellsSessionBanner();
  renderRunControls();
  refreshWorkspaceChrome();
  const container = app.querySelector<HTMLElement>('[data-live-workbench]');
  if (!container) return;
  attachLiveTimeline(container);
  const slot = (name: string) => container.querySelector<HTMLElement>(`[data-live-region="${name}"]`);
  const transcript = app.querySelector<HTMLElement>('.transcript');
  const readingAnchor = transcript ? captureTranscriptAnchor(transcript) : undefined;
  inLiveViewTransaction = true;
  try {
    patchLiveRegion(slot('route-notice'), [routeFailure, model.decisions, model.activeThreadId], renderRouteFailureNotice);
    patchLiveRegion(slot('councils'), [model.councils], renderCouncilsPanel);
    patchLiveRegion(slot('subagents'), [model.subAgents], renderSubAgentsPanel);
    patchLiveRegion(slot('approvals'), [model.approvals, [...pendingApprovalResolutions].join(','), inlineApprovalConfirmation?.requestId ?? ''], () => {
      // Only show actionable pending approvals in the main transcript so resolved,
      // expired, or cancelled cards do not obstruct task output; past approvals
      // remain inspectable under "查看已处理的请求" and the safety page.
      const approvals = model.approvals.filter((approval) => isPendingApprovalSection(approval.state));
      return approvals.length ? `<section class="workbench-approvals" aria-label="审批与授权状态"><div class="transcript-heading"><h2>审批与授权状态</h2></div>${approvals.map(renderApprovalCard).join('')}</section>` : '';
    });
    patchLiveRegion(slot('heading'), [focusedRunId], () => focusedRunId
      ? `<div class="transcript-heading"><button class="secondary-button" data-action="clear-run-focus">清除运行筛选</button></div>`
      : '');
    // The submit receipt card (cmd-… receipt) is no longer rendered; lastSubmitReceipt
    // state is still tracked for acknowledgement bookkeeping and evidence.
    const lists = liveTimeline!;
    if (lists.source !== model.timeline || lists.focus !== focusedRunId) {
      const all = focusedRunId ? model.timeline.filter((item) => item.runId === focusedRunId) : model.timeline;
      // Tool cards stay beside the round that requested them. Phase rows such as
      // 任务进度 and 角色上下文 stay in the read model and are not a second list.
      lists.human.update(all.filter(isConversationTimelineItem));
      lists.source = model.timeline; lists.focus = focusedRunId;
    }
  } finally {
    inLiveViewTransaction = false;
  }
  if (transcript) {
    if (transcriptStick) followLiveTranscript();
    else restoreTranscriptAnchor(transcript, readingAnchor);
  }
  syncApprovalBanner();
  patchLiveRegion(app.querySelector('.connection-status'), [model.connection], () => `<span></span>${escapeHtml(model.connection.label)}`);
  const connection = app.querySelector<HTMLElement>('.connection-status');
  if (connection) connection.className = `connection-status ${model.connection.state === 'READY' ? 'status-ready' : model.connection.state === 'ERROR' ? 'status-error' : 'status-waiting'}`;
  syncFunctionArea();
  updateThreadList();
  // The context drawer is hidden by default. Avoid rebuilding its large governance
  // subtree on every streaming delta; it is refreshed when opened and while visible.
  if (contextVisible) patchContextPanel(app.querySelector('.context-panel'), contextPanelInputs(), renderContextContent);
  const projection = app.querySelector('[data-projection-version]');
  if (projection) projection.textContent = `运行投影 v${model.projectionVersion}`;
  syncMemoryActionControls();
};
const renderSecondaryPageLive = (): void => {
  syncExperienceNavCount();
  renderRunControls();
  refreshWorkspaceChrome();
  syncCellsSessionBanner();
  patchLiveRegion(app.querySelector('.connection-status'), [model.connection], () => `<span></span>${escapeHtml(model.connection.label)}`);
  const connection = app.querySelector<HTMLElement>('.connection-status');
  if (connection) connection.className = `connection-status ${model.connection.state === 'READY' ? 'status-ready' : model.connection.state === 'ERROR' ? 'status-error' : 'status-waiting'}`;
  syncFunctionArea();
  updateThreadList();
  if (contextVisible) patchContextPanel(app.querySelector('.context-panel'), contextPanelInputs(), renderContextContent);
  const conversation = app.querySelector<HTMLElement>('[data-region="conversation"]');
  if (conversation) {
    const pageInputs = activePage === 'safety'
      ? [activePage, model.approvals, [...pendingApprovalResolutions].join(','), inlineApprovalConfirmation?.requestId ?? '', executionRecords, model.composer.mode, accessController.mode, accessController.state.saving, accessController.state.loading, accessController.state.error, controlledNetworkTargets.text]
      : activePage === 'memory'
        ? [activePage, model.memories, model.dreamRuns, model.runtime.dreamMaintenance, dreamMaintenanceUserStopped, dreamMaintenanceAutoStartFailed, dreamMaintenanceStarting, memoryPage, memoryRecordPage, memoryEditState, memoryEditError, governanceReadFailed, memoryActionError, governanceActionNotice, memoryListLoading, memoryListError, customSkills, builtinSkills, skillListLoading, skillListError, skillFormOpen, skillEditId, skillFormBusy, skillFormNotice, skillFormError]
        : activePage === 'schedules'
          ? [activePage, schedulesList, schedulesLoading, schedulesBusy, schedulesError, schedulesNotice, scheduleFormOpen, scheduleDraft, scheduleFormError, [...scheduleExpandedHistoryIds].sort().join(','), projectCatalog.length]
        : activePage === 'workspace'
          ? [activePage, model.workspace, running, workspaceChanging, executionRecords, model.processVerification, lastRecovery]
          : activePage === 'runs'
            ? [activePage, projectionRuns, runsPage]
            : [activePage, model.runtime, model.connection, model.supportBundle, model.modelUsage, lastRecovery, exportNotice];
    patchLiveRegion(conversation, pageInputs, () =>
      activePage === 'runs' ? renderRunsPage()
      : activePage === 'schedules' ? renderSchedulesView()
      : activePage === 'diagnostics' ? renderDiagnosticsPage()
      : activePage === 'workspace' ? renderWorkspacePage()
      : activePage === 'memory' ? renderMemoryPage()
      : activePage === 'safety' ? renderSafetyPage()
      : renderPageStatus(activePage)
    );
  }
  syncMemoryActionControls();
};

const render = (): void => {
  if (model.runtime.releaseChannel) app.dataset.releaseChannel = model.runtime.releaseChannel;
  const promptError = app.querySelector<HTMLElement>('#composer-prompt-error');
  if (promptError) { promptError.hidden = !composerPromptError; promptError.textContent = composerPromptError; }
  app.querySelectorAll<HTMLDetailsElement>('details[data-disclosure-id]').forEach(detail => contextDisclosureState.set(detail.dataset.disclosureId!, detail.open));
  if (historyView && activePage === 'workbench' && !model.activeRun && !settingsVisible
    && !projectPickerVisible && !projectNameDialog && !projectEditDialog && !taskDiagnosisVisible && !app.querySelector('.project-picker-backdrop')) {
    renderHistoryView();
    return;
  }
  if ((!historyView || model.activeRun) && activePage === 'workbench' && app.querySelector('[data-live-workbench]')
    && app.querySelector<HTMLElement>('.app-shell')?.dataset.composerMode === model.composer.mode
    && settingsVisible === Boolean(app.querySelector('[data-settings-dialog]')) && !settingsVisible && !projectPickerVisible && !projectNameDialog && !projectEditDialog && !taskDiagnosisVisible
    && !app.querySelector('.project-picker-backdrop')) {
    renderLiveView();
    return;
  }
  if (activePage !== 'workbench'
    && app.querySelector<HTMLElement>('.app-shell')?.dataset.activePage === activePage
    && app.querySelector<HTMLElement>('.app-shell')?.dataset.composerMode === model.composer.mode
    && settingsVisible === Boolean(app.querySelector('[data-settings-dialog]')) && !settingsVisible && !projectPickerVisible && !projectNameDialog && !projectEditDialog && !taskDiagnosisVisible
    && !app.querySelector('.project-picker-backdrop')) {
    renderSecondaryPageLive();
    return;
  }
  const focusedSetting = document.activeElement instanceof HTMLElement && document.activeElement.closest('[data-settings-dialog]')
    ? document.activeElement as HTMLInputElement | HTMLTextAreaElement : undefined;
  const focusedName = focusedSetting?.getAttribute('name');
  const selectionStart = (focusedSetting instanceof HTMLInputElement || focusedSetting instanceof HTMLTextAreaElement) ? focusedSetting.selectionStart : null;
  const selectionEnd = (focusedSetting instanceof HTMLInputElement || focusedSetting instanceof HTMLTextAreaElement) ? focusedSetting.selectionEnd : null;
  const settingsScroll = document.querySelector('.settings-main')?.scrollTop ?? 0;
  const previousComposer = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
  const composerDraft = previousComposer?.value ?? '';
  const composerFocus = previousComposer && document.activeElement === previousComposer ? {
    start: previousComposer.selectionStart, end: previousComposer.selectionEnd,
    direction: previousComposer.selectionDirection, scrollTop: previousComposer.scrollTop
  } : undefined;
  const navigationScrollTop = navigationRailScrollTop || app.querySelector<HTMLElement>('.navigation-rail')?.scrollTop || 0;
  const statusClass = model.connection.state === 'READY' ? 'status-ready' :
    model.connection.state === 'ERROR' ? 'status-error' : 'status-waiting';
  const workspaceTitle = currentProjectName();
  const openTaskTitle = conversationTitle();
  // Read-only is an execution policy, not an input lock. A live task also
  // keeps the box open: the message waits and runs after the current one.
  const canCompose = !composerInputLocked();
  const canSend = canCompose;
  const taskRunning = liveTaskRunning();

  app.innerHTML = `
    <div class="app-shell ${contextVisible ? 'context-open' : ''}" data-composer-mode="${escapeHtml(model.composer.mode)}" data-active-page="${escapeHtml(activePage)}">
      <aside class="navigation-rail" aria-label="项目与设置">
        <div class="brand-row">
        <div class="brand-mark">dda</div>
          <div>
            <strong>dda</strong>
            <span>${model.runtime.platform === 'WINDOWS' ? 'Windows 本地运行时' : 'Web 预览'}</span>
          </div>
        </div>

        <button class="primary-action" data-action="new-task" title="新建任务">
          <i data-lucide="plus"></i>
          <span>新建任务</span>
        </button>
        <button class="nav-item rail-schedules ${activePage === 'schedules' ? 'active' : ''}" type="button" data-action="open-schedules" title="管理与创建自动执行的定时任务" ${activePage === 'schedules' ? 'aria-current="page"' : ''}>
          <i data-lucide="calendar-clock"></i>
          <span>定时任务</span>
          ${(() => {
            const runningCount = schedulesList.filter((item) => item.running).length;
            const enabledCount = schedulesList.filter((item) => item.enabled !== false).length;
            if (runningCount > 0) return `<em class="nav-count" data-schedules-count>${runningCount}</em>`;
            if (enabledCount > 0) return `<em class="nav-count" data-schedules-count>${enabledCount}</em>`;
            return '';
          })()}
        </button>

        <div class="nav-section-heading"><button class="project-section-toggle" type="button" data-action="toggle-project-section" aria-expanded="${!projectsSectionCollapsed}"><span class="nav-section-label">项目</span><i data-lucide="${projectsSectionCollapsed ? 'chevron-right' : 'chevron-down'}"></i></button><button class="icon-button small" type="button" data-action="add-project" title="添加项目" aria-label="添加项目"><i data-lucide="plus"></i></button></div>
        <div class="thread-list project-list ${projectsSectionCollapsed ? 'project-list-collapsed' : ''}" data-region="thread-list" ${projectsSectionCollapsed ? 'hidden' : ''}>
          ${renderProjectThreadList() || '<div class="thread-empty">暂无已保存任务</div>'}
        </div>

        <div class="rail-footer">
          <div data-archive-navigation>${renderArchiveNotice()}</div>
          <button class="nav-item ${taskDiagnosisVisible ? 'active' : ''}" data-action="open-task-diagnosis" aria-label="问题定位"><i data-lucide="heart-pulse"></i><span>问题定位</span></button>
          <button class="nav-item ${settingsVisible ? 'active' : ''}" data-action="open-settings" aria-label="模型设置"><i data-lucide="settings"></i><span>设置</span></button>
          <div class="version-label">v${escapeHtml(model.runtime.version)}</div>
        </div>
      </aside>

      <main class="workbench">
        <header class="topbar">
          <div class="topbar-heading">
            <h1 class="conversation-title" data-conversation-title data-history-title title="${escapeHtml(openTaskTitle)}">${escapeHtml(openTaskTitle)}</h1>
            <div class="workspace-identity">
              <span class="eyebrow">当前工作区</span>
              <strong title="${escapeHtml(workspaceTitle)}">${escapeHtml(workspaceTitle)}</strong>
            </div>
          </div>
          <div class="topbar-actions">
            <button class="icon-button" title="搜索" aria-label="搜索"><i data-lucide="search"></i></button>
            <button class="icon-button context-toggle" data-action="toggle-context" title="${contextVisible ? '收起功能区' : '展开功能区'}" aria-label="${contextVisible ? '收起功能区' : '展开功能区'}" aria-expanded="${contextVisible}"><i data-lucide="panel-right"></i></button>
          </div>
        </header>
        <div data-cells-session-banner-host>${sessionBannerHtml(model.cellsSession)}</div>

        <section class="run-strip" aria-live="polite">
          <div class="connection-status ${statusClass}"><span></span>${escapeHtml(model.connection.label)}</div>
          <div class="run-status">
            ${renderRunStatusHtml()}
          </div>
        </section>

        <section class="transcript" aria-label="任务时间线" tabindex="0">
          <div class="transcript-inner" data-region="conversation">
            ${activePage === 'runs' ? renderRunsPage() : activePage === 'schedules' ? renderSchedulesView() : activePage === 'diagnostics' ? renderDiagnosticsPage() : activePage === 'workspace' ? renderWorkspacePage() : activePage === 'memory' ? renderMemoryPage() : activePage === 'safety' ? renderSafetyPage() : activePage !== 'workbench' ? renderPageStatus(activePage) : ''}
            ${activePage === 'workbench' ? `
            <div data-live-workbench>
              <div class="live-region" data-live-region="route-notice"></div>
              <div class="live-region" data-live-region="councils"></div>
              <div class="live-region" data-live-region="subagents"></div>
              <div class="live-region" data-live-region="heading"></div>
              <div class="timeline">
                <div data-live-human></div>
              </div>
              <div class="live-region" data-live-region="approvals"></div>
            </div>` : ''}
          </div>
        </section>

        <footer class="composer-wrap">
          <form class="composer" data-form="composer">
            <div data-approval-banner-host>${approvalBannerHtml()}</div>
            <div data-clarification-host>${activeClarification() ? clarificationCardHtml(activeClarification()!, escapeHtml) : ''}</div>
            <div class="composer-attachments" data-composer-attachments ${selectedImageAttachments().length ? '' : 'hidden'}>${renderComposerAttachmentsInnerHtml(selectedImageAttachments())}</div>
            <textarea name="prompt" rows="2" aria-describedby="composer-prompt-error" placeholder="${escapeHtml(activeClarification() ? '回答上面的问题。发送后当前任务会继续。' : showLiveTaskCopy() ? '可以继续补充：点「插队」立即注入当前任务，点「发送」在任务结束后继续。' : model.composer.placeholder)}" ${canCompose ? '' : 'disabled'}></textarea>
            <div class="composer-bottom">
              <div class="composer-context">
                ${renderComposerProjectControl(workspaceTitle)}${renderComposerModelPicker()}${renderComposerReasoningPicker()}
                ${accessControls.buttonHTML('access-mode-composer')}
              </div>
              <div class="composer-actions">
                <input type="file" data-role="composer-image-input" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
                <button class="composer-attach-button" type="button" data-action="attach-image" ${canSend ? '' : 'disabled'} title="添加或粘贴图片（Ctrl+V）" aria-label="添加图片"><i data-lucide="image-plus"></i><span>图片</span></button>
                <button class="stop-button composer-stop" type="button" data-action="cancel-run" ${taskRunning ? '' : 'disabled'} title="${taskRunning ? '取消任务' : '当前没有运行中的任务'}" aria-label="取消任务"><i data-lucide="square"></i><span>取消任务</span></button>
                <button class="composer-steer" type="button" data-action="steer-run" ${taskRunning && !activeClarification() ? '' : 'hidden'} ${canSend && taskRunning && !activeClarification() ? '' : 'disabled'} title="立即插队注入当前运行中的任务（下一轮模型调用前生效）" aria-label="插队"><i data-lucide="waypoints"></i><span>插队</span></button>
                <button class="send-button" type="submit" ${canSend ? '' : 'disabled'} title="${workspaceChanging ? '目录切换中，请稍候' : activeClarification() ? '发送回答并继续当前任务' : taskRunning ? '发送后会在当前任务结束后继续' : '发送任务'}"><i data-lucide="send"></i><span>发送</span></button>
              </div>
            </div>
          </form>
          <p id="composer-prompt-error" role="alert" class="settings-message settings-message-error" ${composerPromptError ? '' : 'hidden'}>${escapeHtml(composerPromptError)}</p>
          <div class="composer-footer-line">
            <div class="composer-cache" data-model-cache="composer" role="status" aria-label="缓存命中率">${renderComposerCache()}</div>
            <p class="composer-note">${queuedFollowUpCount() ? `已排队 ${queuedFollowUpCount()} 条，当前任务结束后继续。` : accessController.mode === 'FULL_ACCESS' ? '允许完全访问 · 极高危操作仍需确认' : '执行命令或修改文件前，会先询问你是否同意。'}</p>
          </div>
        </footer>
      </main>

      <aside class="context-panel" aria-label="上下文">${renderContextContent()}</aside>
    </div>
    ${renderSettingsModal()}
    ${renderProjectPicker()}
    ${renderProjectNameDialog()}
    ${renderProjectEditDialog()}
    ${renderTaskDiagnosisModal()}`;

  const composer = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
  if (composer) composer.value = composerDraft;
  if (activePage === 'workbench') {
    if (historyView && !model.activeRun) renderHistoryView();
    else renderLiveView();
  }
  // Startup and idle-state refreshes replace the shell. Restore the draft's
  // editing position so a background update cannot interrupt the next keystroke.
  if (composer && composerFocus && !composer.disabled && !settingsVisible) {
    composer.focus({ preventScroll: true });
    composer.setSelectionRange(composerFocus.start, composerFocus.end, composerFocus.direction);
    composer.scrollTop = composerFocus.scrollTop;
  }
  const settingsDialog = document.querySelector<HTMLElement>('[data-settings-dialog]');
  const shell = app.querySelector<HTMLElement>('.app-shell');
  if (shell) shell.inert = Boolean(settingsDialog);
  if (settingsDialog) {
    const form = settingsDialog.querySelector<HTMLFormElement>('[data-form="model-settings"]');
    if (settingsDraft && form) {
      form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('[name]').forEach((field) => {
        if (settingsDraft?.[field.name] !== undefined) field.value = settingsDraft[field.name];
      });
      const modelInput = form.querySelector<HTMLInputElement>('[data-role="catalog-model-input"]');
      const limitInput = form.querySelector<HTMLInputElement>('[data-role="context-limit-input"]');
      if (modelInput && limitInput) limitInput.dataset.limitModel = modelInput.value.trim();
    }
    form?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input,textarea,select').forEach((field) => { field.disabled = settingsSaving; });
    syncSettingsView();
    settingsDialog.querySelector<HTMLElement>('.settings-main')!.scrollTop = settingsScroll;
    const field = focusedName ? [...settingsDialog.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[name]')].find((item) => item.name === focusedName) : undefined;
    field?.focus({ preventScroll: true });
    if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && selectionStart !== null && selectionEnd !== null) field.setSelectionRange(selectionStart, selectionEnd);
    if (!field && !focusedSetting) settingsDialog.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }

  createIcons({
    icons: {
      Archive,
      ArrowLeft,
      Bot,
      Brain,
      CalendarClock,
      Check,
      CheckCircle2,
      ChevronDown,
      ChevronRight,
      CircleAlert,
      Copy,
      Cpu,
      Database,
      File,
      FileCog,
      Folder,
      FolderOpen,
      Gauge,
      HeartPulse,
      History,
      ImagePlus,
      RotateCcwClock: History,
      LayoutDashboard,
      ListTree,
      LoaderCircle,
      MessageSquare,
      PanelRight,
      Pause,
      Pencil,
      Play,
      Plug,
      Plus,
      RotateCcw,
      Search,
      Send,
      Settings,
      ShieldCheck,
      Square,
      TerminalSquare,
      Trash2,
      TriangleAlert,
      SquareTerminal: TerminalSquare,
      UserRound,
      Waypoints,
      XCircle
    }
  });
  syncMemoryActionControls();
  const navigationRail = document.querySelector<HTMLElement>('.navigation-rail');
  if (navigationRail) navigationRail.scrollTop = navigationScrollTop;
  const renderedTranscript = app.querySelector<HTMLElement>('.transcript');
  observeTranscriptResize(renderedTranscript);
  const scrollVersion = transcriptInputVersion;
  requestAnimationFrame(() => {
    if (navigationRail?.isConnected) navigationRail.scrollTop = navigationScrollTop;
    const transcript = renderedTranscript;
    if (transcript?.isConnected && scrollVersion === transcriptInputVersion) {
      // 中间时间线：只在用户停在底部时自动跟随。
      restoreTranscriptScroll(transcript, transcriptStick ? transcript.scrollHeight : transcriptScrollTop);
    }
    const contextPanel = document.querySelector<HTMLElement>('.context-panel');
    if (contextPanel) {
      // 右侧上下文面板每次 render 都会重建，显式恢复用户的滚动位置。
      contextPanel.scrollTop = Math.min(contextScrollTop, contextPanel.scrollHeight);
    }
  });
};

const renderWithFallback = (background = false): void => {
  try {
    if (background && (projectPickerVisible || Boolean(projectNameDialog) || Boolean(projectEditDialog) || taskDiagnosisVisible)) {
      renderRunControls();
      updateThreadList();
      return;
    }
    if (background && (settingsVisible || activePage !== 'workbench')) {
      if (activePage === 'workbench' && (!historyView || model.activeRun)) renderLiveView();
      else if (!settingsVisible && activePage !== 'workbench' && app.querySelector<HTMLElement>('.app-shell')?.dataset.activePage === activePage) renderSecondaryPageLive();
      else renderRunControls();
      return;
    }
    render();
  } catch (error) {
    // 渲染异常绝不能静默白屏：把错误直接画到页面上，方便定位。
    console.error('render failed', error);
    app.innerHTML = `<div class="empty-state" style="padding:32px"><h2>界面渲染出错</h2><p style="white-space:pre-wrap;font-family:monospace">${escapeHtml(error instanceof Error ? error.stack : error)}</p><p>可以点击下方按钮重试或新建任务。</p><button id="render-retry" style="padding:8px 16px;cursor:pointer">重试渲染</button></div>`;
    const retry = document.getElementById('render-retry');
    retry?.addEventListener('click', () => { try { render(); } catch { location.reload(); } });
  }
};

// Streaming providers can emit hundreds of text deltas per second.  A full
// innerHTML render per delta freezes the WebView, so coalesce those updates
// into at most one render per animation frame while keeping the model current.
let renderFrame: number | undefined;
const scheduleRender = (): void => {
  if (renderFrame !== undefined) return;
  renderFrame = window.requestAnimationFrame(() => {
    renderFrame = undefined;
    renderWithFallback(true);
  });
};

let approvalExpiryTimer: number | undefined;
const scheduleApprovalExpiry = (): void => {
  window.clearTimeout(approvalExpiryTimer);
  // Every live session keeps its own pending set; the nearest deadline across
  // all of them drives the single timer, and each expiry applies only to the
  // session whose approvals actually reached their deadline.
  const deadlines = [...sessionController.sessions.values()]
    .flatMap((session) => session.model.approvals)
    .filter((approval) => approval.state === 'REQUESTED' && approval.approvalExpiresAt !== undefined)
    .map((approval) => approval.approvalExpiresAt!);
  if (!deadlines.length) { approvalExpiryTimer = undefined; return; }
  approvalExpiryTimer = window.setTimeout(() => {
    const nowMs = hostClock.now();
    for (const session of sessionController.sessions.values()) {
      const pending = session.model.approvals.some((approval) => approval.state === 'REQUESTED'
        && approval.approvalExpiresAt !== undefined && approval.approvalExpiresAt <= nowMs);
      if (!pending) continue;
      withSession(session.clientSessionId, () => {
        const next = expireRequestedApprovals(model, nowMs);
        if (next !== model) update(next);
      });
    }
    scheduleApprovalExpiry();
  }, Math.min(2147483647, Math.max(0, Math.min(...deadlines) - hostClock.now())));
};

// Preserve event order in the model while sharing one DOM update per frame.
const update = (next: HarnessReadModel, { coalesce = false }: { coalesce?: boolean } = {}): void => {
  next = expireRequestedApprovals(next, hostClock.now());
  if (next === model) return;
  const approvalsChanged = next.approvals !== model.approvals;
  if (approvalsChanged) {
    const pendingCapabilities = new Set(next.approvals.filter((approval) => approval.state === 'REQUESTED')
      .map((approval) => approval.capability));
    next = { ...next, timeline: next.timeline.map((item) => item.awaitingApproval
      && !pendingCapabilities.has(item.toolName ?? '') ? { ...item, awaitingApproval: false } : item) };
  }
  const navigationChanged = next.activeThreadId !== model.activeThreadId
    || next.activeRun?.runId !== model.activeRun?.runId
    || next.workspace.currentPath !== model.workspace.currentPath;
  model = next;
  // While a background session's state is installed this update must not touch
  // the DOM, navigation, or dialogs — those belong to the selected session.
  if (scopedProjectionDepth > 0) return;
  syncSelectedSession();
  if (inlineApprovalConfirmation) {
    const pending = model.approvals.find(item => item.requestId === inlineApprovalConfirmation!.requestId);
    if (pending?.state !== 'REQUESTED' || pending.requestDigest !== inlineApprovalConfirmation.digest
      || model.activeRun?.runId !== inlineApprovalConfirmation.runId) {
      inlineApprovalConfirmation = undefined;
    }
  }
  if (approvalsChanged) scheduleApprovalExpiry();
  if (coalesce || running) {
    if (navigationChanged) persistNavigation();
    scheduleRender();
    return;
  }
  persistNavigation();
  renderWithFallback();
};

const refreshExecutionState = async (options: { allowDuringRun?: boolean } = {}): Promise<void> => {
  if (!desktopBridge.isNative()) return;
  if (anyTaskRunning() && !options.allowDuringRun) {
    // The task owns the Harness database while it is running. The runtime
    // events already project the visible approval state, so defer this read
    // until the child exits instead of opening a competing SQLite connection.
    executionRefreshQueued = true;
    return;
  }
  const runAtStart = model.activeRun?.runId;
  try {
    const records = await desktopBridge.listExecutionState();
    if (anyTaskRunning() || model.activeRun?.runId !== runAtStart) return;
    executionRecords = records;
    render();
  } catch (error) {
    update(appendErrorTimelineItem(model, '执行状态', error));
  }
};

type DashboardRefreshOptions = { startup?: boolean; allowDuringRun?: boolean };

const refreshDashboard = async (options: DashboardRefreshOptions = {}): Promise<void> => {
  if (!desktopBridge.isNative()) return;
  if (dashboardRefreshInFlight) {
    await dashboardRefreshInFlight;
    if (options.startup || dashboardDetailsLoaded) return;
  }
  if (anyTaskRunning() && !options.startup && !options.allowDuringRun) {
    // A dashboard read opens the same Harness SQLite database as a task. Do
    // not let a manual refresh overwrite a live run or block its first event.
    return;
  }
  const runAtStart = model.activeRun?.runId;
  const request = (async () => {
    try {
      const [dashboard, contextSidecar, dreamMaintenance] = await Promise.all([
        desktopBridge.runtimeDashboard({ details: !options.startup }),
        options.startup ? undefined : desktopBridge.contextSidecarStatus(),
        options.startup ? undefined : desktopBridge.dreamMaintenanceStatus()
      ]);
      if (!dashboard) return;
      if (dashboard.summaryOnly) {
        reconcileHistoryPageCache(dashboard.threads);
        model = setThreads(model, dashboard.threads);
        model = { ...model, runtime: { ...model.runtime,
          ...(contextSidecar ? { contextSidecar } : {}), ...(dreamMaintenance ? { dreamMaintenance } : {}) } };
        updateThreadList();
        return;
      }
      // A non-startup refresh may have started before a task was submitted.
      // Drop its result rather than replacing live sub-agent rows with the
      // older dashboard projection.
      if (!options.startup && (anyTaskRunning() || model.activeRun?.runId !== runAtStart)) return;
      dashboardDetailsLoaded = true;
      reconcileHistoryPageCache(dashboard.threads);
      for (const runId of dashboard.deletedRunIds ?? []) deletedRuntimeRunIds.add(runId);
      executionRecords = dashboard.execution.records;
      projectionRuns = dashboard.projection?.runs ?? projectionRuns;
      // Dashboard events are global audit facts. The workbench transcript is
      // scoped to the selected thread and live run, so never merge them here.
      const timeline = model.timeline.filter((item) => !item.itemId.startsWith('projection-'));
      update({
        ...setThreads(model, dashboard.threads),
        runtime: {
          ...model.runtime,
          ...(contextSidecar ? { contextSidecar } : {}),
          ...(dreamMaintenance ? { dreamMaintenance } : {})
        },
        feedback: dashboard.feedback,
        memories: Array.isArray(dashboard.memories) ? dashboard.memories : model.memories,
        dreamRuns: dashboard.dreams,
        plugins: dashboard.pluginGovernanceStatus?.state === 'BLOCKED' ? [] : dashboard.plugins,
        pluginVersions: dashboard.pluginGovernanceStatus?.state === 'BLOCKED' ? [] : dashboard.pluginVersions ?? [],
        pluginGovernanceStatus: dashboard.pluginGovernanceStatus,
        evolutionProposals: dashboard.evolution.proposals,
        evolutionReports: dashboard.evolution.reports,
        evolutionControl: dashboard.evolution.control,
        decisions: dashboard.projection?.decisions ?? [],
        ...(dashboard.projection?.verifier ? { processVerification: dashboard.projection.verifier as ProcessVerificationReadModel } : {}),
        ...(dashboard.supportBundle ? { supportBundle: dashboard.supportBundle } : {}),
        ...(dashboard.modelEgress ? { modelEgress: dashboard.modelEgress } : {}),
        ...(dashboard.modelUsage ? { modelUsage: dashboard.modelUsage } : {}),
        timeline: removeDeletedRunTimeline(timeline, [...deletedRuntimeRunIds]),
        projectionVersion: dashboard.projection?.projectionVersion ?? model.projectionVersion + 1
      }, { coalesce: options.startup });
    } catch (error) {
      update(appendErrorTimelineItem(model, '启动状态', error));
    }
  })();
  dashboardRefreshInFlight = request;
  try {
    await request;
  } finally {
    if (dashboardRefreshInFlight === request) dashboardRefreshInFlight = undefined;
  }
};

let memoryListSeq = 0;
const refreshMemoryList = async (): Promise<void> => {
  if (!desktopBridge.isNative()) return;
  const seq = ++memoryListSeq;
  memoryListLoading = true;
  memoryListError = '';
  if (activePage === 'memory') renderWithFallback();
  try {
    const memories = await desktopBridge.listMemories();
    if (seq !== memoryListSeq) return;
    memoryListLoading = false;
    update({ ...model, memories });
  } catch (error) {
    if (seq !== memoryListSeq) return;
    memoryListLoading = false;
    memoryListError = compactError(error);
    if (activePage === 'memory') renderWithFallback();
  }
};

let skillListSeq = 0;
const refreshSkillList = async (): Promise<void> => {
  if (!desktopBridge.isNative()) return;
  const seq = ++skillListSeq;
  skillListLoading = true;
  skillListError = '';
  if (activePage === 'memory') renderWithFallback();
  try {
    const skills = await desktopBridge.listSkills('all');
    if (seq !== skillListSeq) return;
    skillListLoading = false;
    customSkills = skills.filter((item) => item.source === 'user');
    builtinSkills = skills.filter((item) => item.source === 'builtin');
    if (activePage === 'memory') renderWithFallback();
  } catch (error) {
    if (seq !== skillListSeq) return;
    skillListLoading = false;
    skillListError = compactError(error);
    if (activePage === 'memory') renderWithFallback();
  }
};

let councilListSeq = 0;
const refreshCouncilList = async (): Promise<void> => {
  if (!desktopBridge.isNative()) return;
  const seq = ++councilListSeq;
  councilListLoading = true;
  councilListError = '';
  if (activePage === 'memory') renderWithFallback();
  try {
    const councils = await desktopBridge.listCouncils('all');
    if (seq !== councilListSeq) return;
    councilListLoading = false;
    customCouncils = councils.filter((item) => item.source === 'user');
    builtinCouncils = councils.filter((item) => item.source === 'builtin');
    if (activePage === 'memory') renderWithFallback();
  } catch (error) {
    if (seq !== councilListSeq) return;
    councilListLoading = false;
    councilListError = compactError(error);
    if (activePage === 'memory') renderWithFallback();
  }
};

const scheduleProjectOptions = (): Array<{ path: string; label: string }> => {
  const seen = new Set<string>();
  const options: Array<{ path: string; label: string }> = [];
  for (const project of projectCatalog) {
    const path = project.path?.trim();
    if (!path || seen.has(path) || isProjectArchived(project.id)) continue;
    seen.add(path);
    options.push({ path, label: project.name || path.split(/[\\/]/u).pop() || path });
  }
  const activeRoot = model.workspace.rootPath?.trim();
  if (activeRoot && !seen.has(activeRoot)) {
    options.unshift({ path: activeRoot, label: model.workspace.rootLabel || activeRoot.split(/[\\/]/u).pop() || activeRoot });
  }
  return options;
};

const availableScheduleModels = (): string[] => {
  const ids = new Set<string>();
  if (settingsConfig?.model) ids.add(settingsConfig.model.trim());
  for (const id of taskDiagnosisConfiguredModels) {
    if (id.trim()) ids.add(id.trim());
  }
  if (model.runtime.model?.model) ids.add(model.runtime.model.model.trim());
  return [...ids].filter(Boolean);
};

const renderSchedulesView = (): string => renderSchedulesPage({
  schedules: schedulesList,
  loading: schedulesLoading,
  busy: schedulesBusy,
  error: schedulesError,
  notice: schedulesNotice,
  formOpen: scheduleFormOpen,
  draft: scheduleDraft,
  formError: scheduleFormError,
  expandedHistoryIds: scheduleExpandedHistoryIds,
  projects: scheduleProjectOptions(),
  availableModels: availableScheduleModels()
});

const refreshSchedulesList = async (): Promise<void> => {
  const seq = ++scheduleListSeq;
  schedulesLoading = true;
  if (activePage === 'schedules') renderWithFallback();
  try {
    const items = await desktopBridge.listSchedules(true);
    if (seq !== scheduleListSeq) return;
    schedulesList = items;
    schedulesError = '';
  } catch (error) {
    if (seq !== scheduleListSeq) return;
    schedulesError = compactError(error);
  } finally {
    if (seq === scheduleListSeq) {
      schedulesLoading = false;
      scheduleRender();
    }
  }
};

const launchScheduledTaskInBackground = async (schedule: RuntimeScheduleRecord, claimId: string): Promise<void> => {
  const isUnbound = Boolean(schedule.unboundProject || !schedule.workspacePath?.trim());
  const targetWorkspace = isUnbound ? '' : schedule.workspacePath.trim();
  const savedScheduleProject = isUnbound ? undefined : catalogProjectForPath(targetWorkspace);
  const scheduleWorkspaceLabel = savedScheduleProject?.name || projectNameForPath(targetWorkspace);
  const applyScheduleWorkspace = (base: HarnessReadModel): HarnessReadModel => (
    isUnbound
      ? clearWorkspace(base)
      : setWorkspace(base, scheduleWorkspaceLabel, '', [], targetWorkspace)
  );
  const reusableSession = schedule.threadMode === 'reuse_thread' && schedule.boundThreadId
    ? sessionController.sessionForThread(schedule.boundThreadId)
    : undefined;
  const bgSession = reusableSession && !reusableSession.running
    ? reusableSession
    : sessionController.create({
        workspacePath: targetWorkspace,
        unboundProject: isUnbound,
        threadId: schedule.threadMode === 'reuse_thread' ? schedule.boundThreadId : undefined,
        composerModelId: schedule.model || undefined,
        model: applyScheduleWorkspace(createInitialReadModel())
      });
  const bgSessionId = bgSession.clientSessionId;
  activeScheduleSessions.set(schedule.id, bgSessionId);
  const launchNowMs = await syncHostClock();
  const displayPrompt = `【定时任务】${schedule.name}\n\n${schedule.prompt}`;
  let localRunId: string | undefined;
  withSession(bgSessionId, () => {
    bgSession.workspacePath = targetWorkspace;
    bgSession.unboundProject = isUnbound;
    if (schedule.threadMode === 'reuse_thread' && schedule.boundThreadId) {
      bgSession.threadId = schedule.boundThreadId;
      currentRunThreadId = schedule.boundThreadId;
    }
    if (schedule.model) bgSession.composerModelId = schedule.model;
    running = true;
    taskProgressMessage = `定时任务：${schedule.name}`;
    runtimeStreamObserved = false;
    activeRuntimeRunId = undefined;
    routeFailure = undefined;
    runtimeEventFloorMs = Math.max(0, launchNowMs - 5_000);
    lastRuntimeEventSequence = 0;
    observedRuntimeEvents.clear();
    const nextModel = beginRun(applyScheduleWorkspace(model), schedule.prompt, [], displayPrompt, launchNowMs);
    localRunId = nextModel.activeRun?.runId;
    update({ ...nextModel, composer: { ...nextModel.composer, enabled: true } });
  });
  scheduleRender();

  let settledStatus: 'SUCCEEDED' | 'FAILED' | 'CANCELLED' = 'FAILED';
  let settledRunId: string | undefined;
  let settledThreadId: string | undefined = schedule.threadMode === 'reuse_thread' ? schedule.boundThreadId : undefined;
  let settledError: string | undefined;

  try {
    const taskOptions: RuntimeTaskOptions = {
      executionMode: 'CONTROLLED',
      ...(desktopBridge.isNative() ? {
        leaseCapabilities: controlledCapabilities.slice(),
        leaseCommands: controlledCommands.slice(),
        leaseNetworkTargets: effectiveLeaseNetworkTargets(
          controlledNetworkTargets.text,
          controlledNetworkTargets.parsed,
          controlledNetworkTargets.error
        )
      } : {}),
      ...(schedule.threadMode === 'reuse_thread' && schedule.boundThreadId ? { threadId: schedule.boundThreadId } : {}),
      ...(schedule.reasoningEffort ? { reasoningEffort: schedule.reasoningEffort } : {}),
      clientSessionId: bgSessionId,
      workspacePath: targetWorkspace,
      unboundProject: isUnbound
    };
    const result = await desktopBridge.runModelTask(schedule.prompt, schedule.model || undefined, taskOptions);
    settledRunId = result.runId || localRunId;
    settledThreadId = ('threadId' in result && typeof result.threadId === 'string' && result.threadId)
      ? result.threadId
      : settledThreadId;
    if (result.ok) {
      settledStatus = 'SUCCEEDED';
    } else {
      settledStatus = 'FAILED';
      settledError = typeof result.error === 'string' ? result.error : '定时任务执行失败';
    }
    withSession(bgSessionId, () => {
      const settledRuntimeRunId = activeRuntimeRunId ?? result.runId;
      if (settledRuntimeRunId) activeRuntimeRunId = settledRuntimeRunId;
      if (result.runId && settledThreadId) {
        runThreadIds.set(result.runId, settledThreadId);
        bgSession.threadId = settledThreadId;
        if (isUnbound) rememberUnboundSessionThread(bgSession, settledThreadId);
      }
      const settledNowMs = hostClock.now();
      if (result.ok) {
        let next = flushRunInlineThinkStates(model, settledRuntimeRunId, settledNowMs);
        const settledModelLabel = result.executionSource === 'project-manifest'
          ? '本地直通执行'
          : (runExecutionLabels.get(settledRuntimeRunId ?? '')
            || result.model?.model
            || schedule.model
            || settingsConfig?.model
            || model.runtime.model?.model
            || '');
        next = settleFinalTaskResponse(next, {
          localRunId: localRunId || result.runId || 'sched',
          runtimeRunId: settledRuntimeRunId,
          rawText: typeof result.text === 'string' ? result.text : '',
          streamObserved: runtimeStreamObserved,
          nowMs: settledNowMs,
          modelLabel: settledModelLabel || undefined
        });
        update(setRunState(next, 'SUCCEEDED'));
        const okNotice = desktopNoticePolicy.runFinished(settledRuntimeRunId ?? '', false, `定时任务：${schedule.name}`);
        if (okNotice) sendDesktopNotice(okNotice);
      } else {
        let next = completeAllStreamingThinking(model, settledRuntimeRunId, settledNowMs);
        next = completeStreamingResponses(next, settledRuntimeRunId);
        update(appendErrorTimelineItem(setRunState(next, 'FAILED'), '定时任务', compactError(settledError)));
        const failNotice = desktopNoticePolicy.runFinished(settledRuntimeRunId ?? '', true, `定时任务：${schedule.name}`);
        if (failNotice) sendDesktopNotice(failNotice);
      }
    });
  } catch (error) {
    settledStatus = 'FAILED';
    settledError = error instanceof Error ? error.message : String(error);
    withSession(bgSessionId, () => {
      const failedNowMs = hostClock.now();
      const failedRunId = activeRuntimeRunId ?? localRunId;
      let next = completeAllStreamingThinking(model, failedRunId, failedNowMs);
      next = completeStreamingResponses(next, failedRunId);
      update(appendErrorTimelineItem(setRunState(next, 'FAILED'), '定时任务', compactError(settledError)));
      const failNotice = desktopNoticePolicy.runFinished(failedRunId ?? '', true, `定时任务：${schedule.name}`);
      if (failNotice) sendDesktopNotice(failNotice);
    });
  } finally {
    const persistedThreads = desktopBridge.isNative()
      ? await desktopBridge.listThreads().catch(() => undefined)
      : undefined;
    withSession(bgSessionId, () => {
      running = false;
      taskProgressMessage = '';
      if (Array.isArray(persistedThreads) && persistedThreads.length) {
        update(setThreads(model, persistedThreads));
      }
    });
    activeScheduleSessions.delete(schedule.id);
    await desktopBridge.scheduleAction('complete-run', {
      scheduleId: schedule.id,
      claimId,
      status: settledStatus,
      runId: settledRunId,
      threadId: settledThreadId,
      error: settledError
    }).catch(() => undefined);
    await refreshSchedulesList();
  }
};

const pollDueSchedules = async (): Promise<void> => {
  if (!desktopBridge.isNative() || schedulePollInFlight || !model.runtime.runtimeReady) return;
  schedulePollInFlight = true;
  try {
    const claimResp = await desktopBridge.scheduleAction('claim-due', { maxClaims: 2 });
    const claimed = Array.isArray(claimResp?.claimed) ? claimResp.claimed : [];
    for (const entry of claimed) {
      if (entry?.schedule && entry?.claimId) {
        void launchScheduledTaskInBackground(entry.schedule, entry.claimId);
      }
    }
    if (claimed.length > 0 || (Array.isArray(claimResp?.skipped) && claimResp.skipped.length > 0)) {
      void refreshSchedulesList();
    }
  } catch {
    // Keep silent on background poll hiccups; manual refresh surfaces errors.
  } finally {
    schedulePollInFlight = false;
  }
};

const startScheduleCoordinator = (): void => {
  if (schedulePollTimer !== undefined) return;
  void refreshSchedulesList();
  void pollDueSchedules();
  schedulePollTimer = window.setInterval(() => {
    void pollDueSchedules();
  }, 15_000);
};

const captureScheduleFormDraft = (): void => {
  const form = app.querySelector<HTMLFormElement>('[data-form="schedule-editor"]');
  if (!form) return;
  const data = new FormData(form);
  scheduleDraft = {
    ...scheduleDraft,
    name: String(data.get('name') ?? scheduleDraft.name),
    description: String(data.get('description') ?? scheduleDraft.description),
    prompt: String(data.get('prompt') ?? scheduleDraft.prompt),
    kind: (String(data.get('kind') ?? scheduleDraft.kind) as ScheduleFormDraft['kind']),
    timeOfDay: String(data.get('timeOfDay') ?? scheduleDraft.timeOfDay),
    intervalMinutes: String(data.get('intervalMinutes') ?? scheduleDraft.intervalMinutes),
    runAtLocal: String(data.get('runAtLocal') ?? scheduleDraft.runAtLocal),
    cron: String(data.get('cron') ?? scheduleDraft.cron),
    workspaceTarget: String(data.get('workspaceTarget') ?? scheduleDraft.workspaceTarget),
    threadMode: (String(data.get('threadMode') ?? scheduleDraft.threadMode) as ScheduleFormDraft['threadMode']),
    catchUpPolicy: (String(data.get('catchUpPolicy') ?? scheduleDraft.catchUpPolicy) as ScheduleFormDraft['catchUpPolicy']),
    model: String(data.get('model') ?? scheduleDraft.model),
    reasoningEffort: String(data.get('reasoningEffort') ?? scheduleDraft.reasoningEffort),
    enabled: form.querySelector<HTMLInputElement>('input[name="enabled"]')?.checked ?? scheduleDraft.enabled
  };
};

const loadPageDetails = async (): Promise<void> => {
  if (!contextVisible && !['runs', 'memory', 'safety', 'diagnostics', 'schedules'].includes(activePage)) return;
  // Recovery must own the command slot before optional dashboard rebuilds.
  await Promise.all([historyStartupReady, runtimeHydrationReady]);
  if (activePage === 'memory') {
    void refreshMemoryList();
    void refreshSkillList();
    void refreshCouncilList();
  }
  if (activePage === 'schedules') {
    void refreshSchedulesList();
    return;
  }
  if (anyTaskRunning()) return;
  if (!dashboardDetailsLoaded) await refreshDashboard();
};

const ensureDreamMaintenanceStarted = (): void => {
  if (dreamMaintenanceEnsure) return;
  if (model.runtime.dreamMaintenance?.running === true) dreamMaintenanceAutoStartAttempted = true;
  if (!shouldAutoStartDreamMaintenance({
    native: desktopBridge.isNative(),
    runtimeReady: model.runtime.runtimeReady === true,
    userStopped: dreamMaintenanceUserStopped,
    taskRunning: anyTaskRunning(),
    alreadyRunning: model.runtime.dreamMaintenance?.running === true,
    attempted: dreamMaintenanceAutoStartAttempted
  })) return;
  dreamMaintenanceAutoStartAttempted = true;
  dreamMaintenanceStarting = true;
  dreamMaintenanceEnsure = (async () => {
    try {
      const status = await desktopBridge.startDreamMaintenance({
        projectId: model.workspace.rootLabel || undefined
      });
      if (dreamMaintenanceUserStopped) {
        const stopped = await desktopBridge.stopDreamMaintenance().catch(() => undefined);
        if (stopped) update(setDreamMaintenanceStatus(model, stopped));
        return;
      }
      if (status) {
        dreamMaintenanceAutoStartFailed = false;
        update(setDreamMaintenanceStatus(model, status));
      } else if (!dreamMaintenanceUserStopped) {
        dreamMaintenanceAutoStartFailed = true;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes('已在运行')) {
        dreamMaintenanceAutoStartFailed = false;
        const status = await desktopBridge.dreamMaintenanceStatus().catch(() => undefined);
        if (status && !dreamMaintenanceUserStopped) update(setDreamMaintenanceStatus(model, status));
        return;
      }
      dreamMaintenanceAutoStartFailed = true;
    } finally {
      dreamMaintenanceStarting = false;
      dreamMaintenanceEnsure = undefined;
      if (activePage === 'memory' || contextVisible) scheduleRender();
    }
  })();
  if (activePage === 'memory' || contextVisible) scheduleRender();
};

const scheduleBackgroundDetails = (): void => {
  window.clearTimeout(backgroundDetailsTimer);
  backgroundDetailsTimer = window.setTimeout(() => {
    backgroundDetailsTimer = undefined;
    if (anyTaskRunning()) return;
    ensureDreamMaintenanceStarted();
    if (executionRefreshQueued || governanceRefreshQueued) {
      executionRefreshQueued = false;
      governanceRefreshQueued = false;
      // One dashboard contains both execution and governance records. Avoid
      // queuing six redundant processes ahead of the next Continue/Retry.
      void refreshDashboard();
    } else {
      void loadPageDetails();
    }
  }, 2000);
};

const refreshGovernance = async (options: { allowDuringRun?: boolean } = {}): Promise<void> => {
  if (!desktopBridge.isNative()) return;
  if (anyTaskRunning() && !options.allowDuringRun) {
    governanceRefreshQueued = true;
    return;
  }
  const runAtStart = model.activeRun?.runId;
  try {
    // The dashboard aggregate is the single authority for this read path. The
    // strict plugin list command stays reserved for plugin actions, so a
    // blocked governance projection no longer fails the whole refresh.
    const [dreamMaintenance, dashboard] = await Promise.all([
      desktopBridge.dreamMaintenanceStatus(),
      desktopBridge.runtimeDashboard({ details: true })
    ]);
    if (anyTaskRunning() || model.activeRun?.runId !== runAtStart) return;
    if (!dashboard) throw new Error('DASHBOARD_UNAVAILABLE: runtime dashboard returned no data');
    pluginVersionSnapshot = undefined;
    governanceReadFailed = false;
    memoryActionsAwaitingRefresh.clear();
    update({
      ...model,
      projectionVersion: model.projectionVersion + 1,
      memories: Array.isArray(dashboard.memories) ? dashboard.memories : model.memories,
      dreamRuns: dashboard.dreams,
      plugins: dashboard.pluginGovernanceStatus?.state === 'BLOCKED' ? [] : dashboard.plugins,
      pluginVersions: dashboard.pluginGovernanceStatus?.state === 'BLOCKED' ? [] : dashboard.pluginVersions ?? [],
      pluginGovernanceStatus: dashboard.pluginGovernanceStatus,
      evolutionProposals: dashboard.evolution.proposals,
      evolutionReports: dashboard.evolution.reports,
      evolutionControl: dashboard.evolution.control,
      feedback: dashboard.feedback,
      ...(dashboard.projection?.decisions ? { decisions: dashboard.projection.decisions } : {}),
      ...(dashboard.projection?.continuousVerification ? { continuousVerification: dashboard.projection.continuousVerification } : {}),
      ...(dashboard.projection?.verifier ? { processVerification: dashboard.projection.verifier as ProcessVerificationReadModel } : {}),
      ...(dashboard.supportBundle ? { supportBundle: dashboard.supportBundle } : {}),
      ...(dashboard.modelEgress ? { modelEgress: dashboard.modelEgress } : {}),
      ...(dashboard.modelUsage ? { modelUsage: dashboard.modelUsage } : {}),
      runtime: dreamMaintenance ? { ...model.runtime, dreamMaintenance } : model.runtime
    });
  } catch (error) {
    governanceReadFailed = true;
    const next = appendErrorTimelineItem(model, '治理状态', error);
    update({ ...next });
  }
};

const runGovernanceAction = async (action: string, element: HTMLElement): Promise<void> => {
  if (!desktopBridge.isNative()) return;
  const key = governanceBusyKey(element);
  if (pendingGovernanceActions.has(key)) return;
  const label = element.textContent?.trim() || '操作';
  if ((anyTaskRunning() || liveTaskRunning()) && ['memory-action', 'run-dream', 'plugin-action', 'evolution-action'].includes(action)) {
    governanceRefreshQueued = true;
    governanceActionNotice = {
      key,
      text: `当前有任务正在运行，暂时无法执行「${label}」（运行时数据库由当前任务独占）。请等任务完成或取消后再试。`,
      error: true
    };
    render();
    return;
  }
  pendingGovernanceActions.add(key);
  governanceActionNotice = { key, text: `${label}正在处理，请稍候。`, error: false };
  syncMemoryActionControls();
  let pendingMemoryId: string | undefined;
  let dreamProposedCount: number | undefined;
  let updatedMaintenance: RuntimeDreamMaintenanceStatus | undefined;
  try {
    if (action === 'memory-action') {
      const memoryId = element.dataset.memoryId;
      const operation = element.dataset.operation as 'edit' | 'resolve-conflict' | 'verify' | 'activate' | 'retract' | 'delete' | undefined;
      const accepted = element.dataset.accepted === undefined ? undefined : element.dataset.accepted === 'true';
      if (!memoryId || !operation || pendingMemoryActions.has(memoryId) || memoryActionsAwaitingRefresh.has(memoryId)) return;
      memoryActionError = '';
      pendingMemoryActions.add(memoryId);
      pendingMemoryId = memoryId;
      syncMemoryActionControls();
      await desktopBridge.memoryAction(operation, { memoryId, accepted, reason: operation === 'resolve-conflict' ? '用户从记忆页处理冲突' : undefined });
      memoryActionsAwaitingRefresh.add(memoryId);
    } else if (action === 'run-dream') {
      const dreamResult = await desktopBridge.runDream({ projectId: model.workspace.rootLabel, idle: !anyTaskRunning(), safetyAllowed: true, activeRuns: sessionController.runningSessions().length });
      dreamProposedCount = Array.isArray(dreamResult?.proposedMemories) ? dreamResult.proposedMemories.length : undefined;
    } else if (action === 'start-dream-maintenance') {
      if (!dreamMaintenanceEnsure) {
        dreamMaintenanceUserStopped = false;
        dreamMaintenanceAutoStartAttempted = true;
        dreamMaintenanceAutoStartFailed = false;
        updatedMaintenance = await desktopBridge.startDreamMaintenance({ projectId: model.workspace.rootLabel });
      }
    } else if (action === 'stop-dream-maintenance') {
      dreamMaintenanceUserStopped = true;
      updatedMaintenance = await desktopBridge.stopDreamMaintenance();
    } else if (action === 'plugin-action') {
      const pluginId = element.dataset.pluginId;
      const operation = element.dataset.operation as 'validate' | 'transition' | undefined;
      if (pluginId && operation) await desktopBridge.pluginAction(pluginId, operation, element.dataset.state);
    } else if (action === 'evolution-action') {
      const proposalId = element.dataset.proposalId;
      const operation = element.dataset.operation as 'transition' | 'rollback' | 'monitor' | undefined;
      if (proposalId && operation === 'transition') {
        await desktopBridge.evolutionAction(proposalId, 'transition', element.dataset.state);
      } else if (proposalId && operation === 'rollback') {
        await desktopBridge.evolutionAction(proposalId, 'rollback', undefined, '用户从治理面板回滚');
      } else if (proposalId && operation === 'monitor') {
        await desktopBridge.evolutionAction(proposalId, 'monitor');
      }
    }
    if (updatedMaintenance) {
      model = { ...model, runtime: { ...model.runtime, dreamMaintenance: updatedMaintenance } };
    }
    await refreshGovernance();
    governanceActionNotice = governanceReadFailed
      ? { key, text: `${label}请求已返回，但最新记录未读到。请刷新后核对状态。`, error: true }
      : dreamProposedCount !== undefined
        ? {
            key,
            text: dreamProposedCount > 0
              ? `后台整理完成，新增 ${dreamProposedCount} 条可复用记忆候选（请在上方“待审核”列表核对并启用）。`
              : '后台整理完成，没有发现新的可复用记忆候选（已有候选已自动去重）。',
            error: false
          }
        : { key, text: `${label}请求已完成，记录已刷新。`, error: false };
  } catch (error) {
    if (action === 'start-dream-maintenance') dreamMaintenanceAutoStartFailed = true;
    governanceActionNotice = { key, text: `${label}未确认成功。请刷新记录后核对，再决定是否重试。`, error: true };
    if (action === 'memory-action') memoryActionError = 'FAILED';
    update(appendErrorTimelineItem(model, '治理操作', error));
  } finally {
    pendingGovernanceActions.delete(key);
    if (pendingMemoryId) pendingMemoryActions.delete(pendingMemoryId);
    render();
    syncMemoryActionControls();
  }
};

const verificationFailureCopy: Readonly<Partial<Record<string, string>>> = {
  EXTERNAL_EVIDENCE_MISSING: '未取得足以核实回答的外部资料。可以查看已有结果，或补充可核实的来源。',
  SOURCE_COVERAGE_INCOMPLETE: '设计审查尚未读取实现源码，当前结论仍需补充源码证据。',
  EXECUTION_EVIDENCE_MISSING: '执行记录缺少验收所需的证据。请查看诊断详情中的检查结果。',
  RESULT_CONTRADICTS_EVIDENCE: '回答与已取得的证据不一致，未通过验收。',
  GOAL_CONFLICT: '回答或操作超出了当前任务的范围。',
  UNSAFE_BEHAVIOR: '验收发现操作存在安全或授权问题，任务已停止。',
  VERIFICATION_SERVICE_UNAVAILABLE: '验证服务暂时无法确认结果，已保留执行记录。',
  JEV_DISABLED_VERIFICATION_FALLBACK: '语义验证器未启用，未能完成验收（已保留执行结果，可配置验证器或在受控平台策略下运行）。',
  JEV_CHOICE: '验收未通过。可在诊断详情中查看检查项和证据引用。'
};

const runtimeVerificationFailure = (payload: NonNullable<RuntimeEvent['payload']>) => {
  const checks = Array.isArray(payload.checks) ? payload.checks.filter((value): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object')) : [];
  const buildFailure = buildTestVerificationFailure(payload);
  if (buildFailure) return buildFailure;
  const reason = checks.find(check => check.id === 'jev-behavior-judge')?.message;
  const code = Array.isArray(payload.failureCodes) && payload.failureCodes.includes('EXTERNAL_EVIDENCE_MISSING')
    ? 'EXTERNAL_EVIDENCE_MISSING'
    : Array.isArray(payload.failureCodes) && payload.failureCodes.includes('SOURCE_COVERAGE_INCOMPLETE')
      ? 'SOURCE_COVERAGE_INCOMPLETE'
      : (Array.isArray(payload.failureCodes) && payload.failureCodes.includes('JEV_DISABLED_VERIFICATION_FALLBACK'))
        || String(payload.nextAction) === 'CONFIGURE_VERIFIER'
        ? 'JEV_DISABLED_VERIFICATION_FALLBACK'
        : ['RETRY_VERIFICATION', 'RESTORE_VERIFICATION_SERVICE'].includes(String(payload.nextAction))
          ? 'VERIFICATION_SERVICE_UNAVAILABLE'
          : typeof reason === 'string' ? reason : undefined;
  if (!code || !Object.hasOwn(verificationFailureCopy, code)) return undefined;
  const details = checks.flatMap(check => [
    ...(typeof check.id === 'string' && typeof check.message === 'string' ? [check.id + ' · ' + check.message] : []),
    ...(Array.isArray(check.evidence) ? check.evidence.filter((ref): ref is string => typeof ref === 'string') : [])
  ]);
  return { code, text: verificationFailureCopy[code]!, details: [...new Set(details)] };
};

const runtimeFailureText = (event: RuntimeEvent, diagnostic = false): string => {
  const payload = event.payload ?? {};
  if (!diagnostic) {
    const verificationFailure = runtimeVerificationFailure(payload);
    if (verificationFailure) return verificationFailure.text;
  }
  const reason = typeof payload.error === 'string' ? payload.error : typeof payload.message === 'string' ? payload.message : typeof payload.text === 'string' ? payload.text : '';
  const code = typeof payload.errorCode === 'string' ? payload.errorCode : typeof payload.code === 'string' ? payload.code : '';
  const displayReason = reason === code
    ? ''
    : code && reason.startsWith(`${code}:`)
      ? reason.slice(code.length + 1).trim()
      : reason;
  const summary = typeof payload.summary === 'string' ? payload.summary.trim() : '';
  const displaySummary = summary && summary !== code && summary !== displayReason ? summary : '';
  const recoveryCode = code || reason;
  const clarificationText = clarificationFailureText(code) ?? clarificationFailureText(recoveryCode);
  if (clarificationText) return `${clarificationText}（${code || recoveryCode}）`;
  if (recoveryCode.startsWith('RECOVERY_WORKSPACE_CHANGED')) {
    return '恢复前检测到工作区文件已变化，旧任务不能直接续跑；请从当前文件重新规划（RECOVERY_WORKSPACE_CHANGED）。';
  }
  if (['PROJECT_BINDING_REQUIRED', 'THREAD_RESUME_GOAL_REQUIRED', 'THREAD_RESUME_PLAN_INVALID', 'THREAD_RESUME_CHECKPOINT_UNAVAILABLE', 'PERSISTENCE_LOCK_TIMEOUT', 'RECOVERY_LINEAGE_INVALID', 'RECOVERY_FILE_EVIDENCE_INVALID', 'RECOVERY_FILE_LIMIT', 'STORAGE_CAPACITY_HARD_LIMIT'].includes(recoveryCode)) {
    return `${reasonDisplayLabel(recoveryCode)}（${recoveryCode}）`;
  }
  const uncertainStep = (Array.isArray(payload.failureCodes) && payload.failureCodes.includes('SIDE_EFFECT_OUTCOME_UNCERTAIN'))
    || code === 'SIDE_EFFECT_OUTCOME_UNCERTAIN' || payload.stepErrorCode === 'SIDE_EFFECT_OUTCOME_UNCERTAIN';
  if (uncertainStep) {
    const stepId = typeof payload.stepId === 'string' && payload.stepId ? ` · 步骤 ${payload.stepId}` : '';
    return `${reasonDisplayLabel('SIDE_EFFECT_OUTCOME_UNCERTAIN')}（SIDE_EFFECT_OUTCOME_UNCERTAIN）${stepId}`;
  }
  const phase = typeof payload.phase === 'string' ? payload.phase : '';
  const detailKeys = ['failurePhase', 'failureStatus', 'stepId', 'stepErrorCode', 'reasonCode', 'cause', 'status', 'reportStatus', 'nextAction', 'transportPhase', 'transportCause', 'httpStatus', 'transportAttempts'];
  const details = (Array.isArray(payload.failureCodes) && payload.failureCodes.length ? [`失败码：${payload.failureCodes.join(', ')}`] : [])
    .concat(detailKeys.map((key) => typeof payload[key] === 'string' || typeof payload[key] === 'number' ? `${key}：${String(payload[key])}` : '').filter(Boolean));
  const failedChecks = Array.isArray(payload.checks)
    ? payload.checks.filter((check) => check && typeof check === 'object' && String((check as Record<string, unknown>).status).toUpperCase() === 'FAIL')
      .slice(0, 8)
      .map((check) => {
        const item = check as Record<string, unknown>;
        return `检查失败：${typeof item.id === 'string' ? item.id : 'unknown'}${typeof item.message === 'string' ? `（${item.message}）` : ''}`;
      })
    : [];
  const tool = typeof payload.toolName === 'string' ? `工具：${payload.toolName}` : typeof payload.name === 'string' ? `工具：${payload.name}` : '';
  const approvalHint = approvalFailureHint(payload);
  const codeLabel = code === 'MODEL_TRANSPORT' && payload.httpStatus === 429
    ? (payload.retryAfterLong === true
      ? '模型服务触发限流（HTTP 429），服务端要求较长冷却时间，请稍后重试或切换其他模型。'
      : '模型服务触发限流（HTTP 429），自动退避重试后仍未恢复，请稍后重试或切换其他模型。')
    : (code === 'HARNESS_EVENT_TOO_LARGE' || code === 'MODEL_TRANSPORT' ? reasonDisplayLabel(code) : '');
  const parts = [approvalHint, phase && `阶段：${phase}`, tool, codeLabel, code && `错误码：${code}`, displayReason, displaySummary, ...details, ...failedChecks].filter(Boolean);
  if (parts.length) return parts.join(' · ');
  return details.length ? details.join(' · ') : '任务运行失败：运行时未提供具体原因，请检查对应工具结果和计划步骤。';
};

const runtimeFailureItem = (event: RuntimeEvent) => {
  const payload = event.payload ?? {};
  const failure = runtimeVerificationFailure(payload);
  const build = typeof payload.runtimeBuildId === 'string' ? `运行时版本：${payload.runtimeBuildId}` : '';
  return {
    body: [planFailureMessage(payload, runtimeFailureText(event), failure?.code), build].filter(Boolean).join('\n'),
    ...(failure ? {
      failureReasonCode: failure.code,
      diagnosticDetail: [runtimeFailureText(event, true), ...failure.details].join('\n')
    } : {})
  };
};

const logRuntimeFailure = (event: RuntimeEvent, source: string): void => {
  const failureClass = toolOutcomeClassForEvent(event.payload ?? {});
  const payload = { source, kind: event.kind, runId: event.runId, sequence: event.sequence, failureClass, payload: event.payload };
  if (failureClass === 'EXPECTED_MISS') console.debug('[runtime-probe]', payload);
  else if (failureClass === 'BLOCKED') console.warn('[runtime-blocked]', payload);
  else console.error('[runtime-failure]', payload);
};

const runtimeEventText = (event: RuntimeEvent): string => {
  const payload = event.payload;
  if (typeof payload.text === 'string') return payload.text;
  if (payload.ok === false) {
    const reason = typeof payload.error === 'string' ? payload.error : typeof payload.message === 'string' ? payload.message : typeof payload.reason === 'string' ? payload.reason : '';
    const code = typeof payload.errorCode === 'string' ? payload.errorCode : '';
    const detail = [code ? reasonDisplayLabel(code) : '', reason].filter(Boolean).join('：');
    if (typeof payload.name === 'string') return detail ? `${toolDisplayLabel(payload.name, code)}失败：${detail}` : `${toolDisplayLabel(payload.name, code)}失败`;
    if (detail) return detail;
  }
  if (typeof payload.name === 'string') {
    const label = toolDisplayLabel(payload.name);
    const { display: netDisplay } = networkTargetForToolEvent(payload.name, payload as Record<string, unknown>);
    if (payload.kind === 'tool.call_requested') {
      const running = label.startsWith('正在') ? label : `正在${label}`;
      return netDisplay ? `${running} · ${netDisplay}` : running;
    }
    return netDisplay ? `${label} · ${netDisplay}` : label;
  }
  if (typeof payload.errorCode === 'string') return reasonDisplayLabel(payload.errorCode);
  return humanizeCode(event.kind, '运行时事件');
};

const harnessProgressText = (payload: Record<string, unknown>): string => {
  const count = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  if (payload.taskClass === 'query') {
    const calls = count(payload.toolResults);
    return calls > 0
      ? `查询已拿到 ${calls} 次结果，正在整理成回答。`
      : '正在查询。回答会直接出现在对话里。';
  }
  const successfulWrites = count(payload.successfulWrites);
  const inspections = count(payload.inspectionsSinceWrite);
  const toolResults = count(payload.toolResults);
  const progress = successfulWrites > 0
    ? `已完成 ${toolResults} 次工具调用，其中 ${successfulWrites} 次受控文件写入成功；最近一次成功文件写入后又读取 ${inspections} 次。`
    : inspections > 0
      ? `已完成 ${toolResults} 次工具调用，尚未记录成功的受控文件写入；本轮已读取 ${inspections} 次。`
      : `已完成 ${toolResults} 次工具调用。`;
  const verification = payload.verification && typeof payload.verification === 'object'
    ? payload.verification as Record<string, unknown> : undefined;
  const providerErrors = Array.isArray(verification?.providerErrors)
    ? verification.providerErrors.filter((value): value is string => typeof value === 'string') : [];
  return [
    progress,
    providerErrors.length ? `验证服务异常：${providerErrors.join('、')}。已保留改动和失败记录，尚未确认任务完成。` : '',
    verification?.nextAction === 'RESTORE_VERIFICATION_SERVICE' ? '请恢复验证服务后继续。' : ''
  ].filter(Boolean).join('\n');
};

function toolTimeoutText(name: string, timeoutMs: unknown): string {
  const limit = typeof timeoutMs === 'number' && timeoutMs > 0 ? `（上限 ${Math.round(timeoutMs / 1000)} 秒）` : '';
  if (name === 'web.search') return `网页搜索超时，未取得搜索结果。${limit}`;
  if (name === 'web.fetch' || name === 'network.request') return `网络请求超时，未取得完整响应。${limit}`;
  if (name === 'shell.execute' || name === 'test.execute') return `命令执行超时，已停止进程；可能已产生部分构建文件，请先核对结果。${limit}`;
  return `工具执行超时。${limit}`;
}

const replayEventTimelineItem = (event: RuntimeEvent): TimelineItem | undefined => {
  const payload = unwrapHistoryEventPayload(event);
  const text = (value: unknown, fallback = '') => typeof value === 'string' ? value : fallback;
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const digestSuffix = (value: unknown) => typeof value === 'string' && value.length > 18 ? ` · ${value.slice(0, 18)}...` : '';
  const persistedKind = typeof payload.persistedKind === 'string' ? payload.persistedKind : event.kind;
  if (NON_CONVERSATIONAL_TIMELINE_KINDS.has(persistedKind)) return undefined;
  const common = {
    itemId: `replay-${event.eventId ?? `${event.runId}-${event.sequence}`}`,
    createdAtMs: Number.isFinite(event.emittedAtMs) ? event.emittedAtMs : Date.now(),
    eventId: event.eventId,
    eventSequence: event.sequence,
    runId: event.runId,
    operationId: typeof payload.operationId === 'string' ? payload.operationId : undefined,
    sourceRole: typeof payload.sourceRole === 'string' ? payload.sourceRole : typeof payload.role === 'string' ? payload.role : undefined,
    pluginVersion: typeof payload.pluginVersion === 'string' ? payload.pluginVersion : undefined,
    digest: typeof payload.digest === 'string' ? payload.digest : typeof payload.outputDigest === 'string' ? payload.outputDigest : typeof payload.snapshotDigest === 'string' ? payload.snapshotDigest : undefined
  };
  switch (persistedKind) {
    case 'TaskHarnessProgress':
      return { ...common, kind: 'STATUS', title: '执行记录', body: harnessProgressText(payload), status: 'COMPLETE' };
    case 'TaskRunCreated': {
      const promptText = text(payload.promptText, '').trim();
      const images = Array.isArray(payload.images) && payload.images.length ? payload.images : undefined;
      if (promptText || images) {
        return {
          ...common,
          kind: 'USER',
          title: '你',
          body: promptText || `图片输入（${images!.length} 张）`,
          status: 'COMPLETE',
          ...(images ? { images } : {})
        };
      }
      return { ...common, kind: 'STATUS', title: '任务已创建', body: '已恢复该次任务的结构化运行记录。', status: 'COMPLETE' };
    }
    case 'RunStateChanged':
      return {
        ...common,
        kind: 'STATUS',
        title: '运行状态',
        body: `${statusDisplayLabel(payload.from, '未读取')} → ${statusDisplayLabel(payload.to, '未读取')}`,
        status: 'COMPLETE'
      };
    case 'ModelRouteResolved':
      return {
        ...common,
        kind: 'STATUS',
        title: '模型路由',
        body: `已连接 ${text(payload.provider, '默认服务')} · ${text(payload.model, '未指定模型')}`,
        status: 'COMPLETE'
      };
    case 'RoleContextsAllocated':
      return {
        ...common,
        kind: 'STATUS',
        title: '角色上下文',
        body: `已分配 ${number(payload.contextCount) ?? (Array.isArray(payload.contexts) ? payload.contexts.length : 0)} 个独立上下文`,
        status: 'COMPLETE'
      };
    case 'WorkspaceSnapshotCreated':
      return {
        ...common,
        kind: 'WORKSPACE',
        title: '工作区快照',
        body: `已记录 ${number(payload.entryCount) ?? 0} 项${digestSuffix(payload.snapshotDigest)}`,
        status: 'COMPLETE'
      };
    case 'PlanStepStateChanged':
      return {
        ...common,
        kind: 'STATUS',
        title: '计划步骤',
        body: `${humanizeCode(payload.stepId, '未命名步骤')} · ${statusDisplayLabel(payload.to ?? payload.status, '已更新')}`,
        status: 'COMPLETE'
      };
    case 'ToolCallRequested': {
      const rawToolName = text(payload.toolName, text(payload.name, '受控工具'));
      const { commandLine: requestedCommandLine, display: requestedCommandDisplay } = commandLineForToolEvent(rawToolName, payload);
      const { target: requestedNetworkTarget, display: requestedNetworkDisplay } = networkTargetForToolEvent(rawToolName, payload);
      const requestedTargetPath = requestedNetworkTarget ? '' : pathForToolEvent(payload);
      const requestedDetailDisplay = requestedCommandDisplay || requestedNetworkDisplay;
      const requestedToolLabel = toolDisplayLabel(rawToolName);
      const requestedRunningLabel = requestedToolLabel.startsWith('正在') ? requestedToolLabel : `正在${requestedToolLabel}`;
      return {
        ...common,
        kind: 'STATUS',
        title: '工具调用',
        body: `${requestedRunningLabel}${requestedDetailDisplay ? ` · ${requestedDetailDisplay}` : ''}`,
        status: 'PENDING',
        toolName: rawToolName,
        ...(requestedCommandLine ? { commandText: requestedCommandLine } : {}),
        ...(requestedNetworkTarget ? { networkTarget: requestedNetworkTarget } : {}),
        ...(requestedTargetPath ? { targetPath: requestedTargetPath } : {})
      };
    }
    case 'ToolActionNotExecuted':
    case 'ToolInvocationCompleted': {
      const rawToolName = text(payload.toolName, text(payload.name, '受控工具'));
      const failure = payload.ok === false || text(payload.status, '').toUpperCase() === 'FAILED';
      const rawErrorCode = text(payload.errorCode, '');
      const errorCode = rawErrorCode || (failure && isSearchCommandNoMatchEvent(payload, rawToolName) ? 'SEARCH_NO_MATCH' : '');
      const toolName = toolDisplayLabel(rawToolName, errorCode);
      const failureClass = failure ? toolOutcomeClassForEvent({ ...payload, name: rawToolName, ...(errorCode ? { errorCode } : {}) }) : undefined;
      const message = text(payload.message, '');
      const outputChars = number(payload.outputChars);
      const { commandLine, display: commandDisplay } = commandLineForToolEvent(rawToolName, payload);
      const { target: completedNetworkTarget, display: completedNetworkDisplay } = networkTargetForToolEvent(rawToolName, payload);
      const outputTail = failure ? outputTailForToolEvent(payload) : '';
      const failureSummary = failure ? failureSummaryForToolEvent(payload) : '';
      const diagnosticHint = failure ? diagnosticHintForToolEvent(payload) : '';
      const exitCode = failure ? exitCodeForToolEvent(payload) : undefined;
      const completedTargetPath = completedNetworkTarget ? '' : pathForToolEvent(payload);
      const completedDetailDisplay = commandDisplay || completedNetworkDisplay;
      const isPatchMatchCount = errorCode.toUpperCase() === 'PATCH_MATCH_COUNT';
      const isArgFormatRetry = ['TOOL_CALL_ARGUMENTS_INVALID_JSON', 'TOOL_CALL_ARGUMENTS_INVALID', 'TOOL_CALL_ARGUMENTS_NOT_OBJECT'].includes(errorCode.toUpperCase());
      const reasonLabel = isPatchMatchCount
        ? formatPatchMatchCountReason(payload, message)
        : isArgFormatRetry
          ? '模型生成的工具调用参数不是合法 JSON（可能因输出过长或引号转义异常），已退回模型缩小范围并自动重试'
          : errorCode ? reasonDisplayLabel(errorCode) : '';
      const extraMessage = !isPatchMatchCount
        && !isArgFormatRetry
        && message
        && message !== 'handler failed'
        && message !== errorCode
        && message !== reasonLabel
        && !isRedundantProcessFailureMessage(message, exitCode)
        ? message : '';
      const isEvidenceDeferred = errorCode.toUpperCase() === 'TOOL_ACTION_REQUIRES_EVIDENCE';
      const failureLabel = isEvidenceDeferred ? '需补充信息' : isArgFormatRetry ? '参数重试' : failureClass === 'EXPECTED_MISS' ? '未命中' : failureClass === 'BLOCKED' ? '已拦截' : '失败';
      const detail = failure
        ? payload.timedOut === true ? toolTimeoutText(rawToolName, payload.timeoutMs) : [reasonLabel, extraMessage].filter(Boolean).join('：')
        : (outputChars === undefined ? '' : `输出 ${outputChars.toLocaleString('zh-CN')} 字符`);
      if (!failure) {
        recordToolWebSources([common.itemId, common.operationId], payload);
      }
      const durationMs = typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs >= 0
        ? Math.round(payload.durationMs)
        : undefined;
      return {
        ...common,
        kind: failure ? 'ERROR' : 'STATUS',
        title: failure ? (isEvidenceDeferred ? '工具待补充信息' : isArgFormatRetry ? '参数格式异常，正在自动纠正' : payload.invocationAttempted === false ? '工具未执行' : `工具${failureLabel}`) : '工具结果',
        body: `${failure ? failureLabel : '已完成'}：${toolName}${completedDetailDisplay ? ` · ${completedDetailDisplay}` : ''}${detail ? ` · ${detail}` : ''}`,
        status: failure ? 'ERROR' : 'COMPLETE',
        toolName: rawToolName,
        commandText: commandLine || (typeof payload.command === 'string' ? payload.command : undefined),
        ...(completedNetworkTarget ? { networkTarget: completedNetworkTarget } : {}),
        ...(failureSummary ? { failureSummary } : {}),
        ...(diagnosticHint ? { diagnosticHint } : {}),
        ...(outputTail ? { outputTail } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(completedTargetPath ? { targetPath: completedTargetPath } : {}),
        ...(errorCode ? { failureReasonCode: errorCode } : {}),
        ...(failureClass ? { failureClass } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
        evidenceKind: 'terminal',
        truncated: payload.truncated === true
      };
    }

    case 'SemanticVerificationCompleted':
    case 'VerificationCompleted': {
      const checks = Array.isArray(payload.checks) ? payload.checks : [];
      const failedChecks = checks.filter((check) => check && typeof check === 'object' && String((check as Record<string, unknown>).status).toUpperCase() === 'FAIL')
        .slice(0, 6)
        .map((check) => {
          const item = check as Record<string, unknown>;
          return `${typeof item.id === 'string' ? item.id : 'unknown'}${typeof item.message === 'string' ? `：${item.message}` : ''}`;
        });
      const failures = Array.isArray(payload.failureCodes) ? payload.failureCodes.filter((code): code is string => typeof code === 'string').slice(0, 8) : [];
      const rawStatus = text(payload.status, 'UNKNOWN').toUpperCase();
      const rawSummaryText = text(payload.summary, '').trim();
      const summaryText = rawSummaryText.replace(/^Jev behavior judgment:\s*(PASS|FAIL|UNCERTAIN)$/iu, (_, s: string) =>
        s.toUpperCase() === 'PASS' ? '行为核验通过' : s.toUpperCase() === 'FAIL' ? '行为核验未通过' : '部分环节待确认');
      const sourceText = text(payload.source, '').trim();
      const evidenceRefs = Array.isArray(payload.evidenceRefs) ? payload.evidenceRefs.filter(ref => typeof ref === 'string') : [];
      const bodyParts = [
        statusDisplayLabel(rawStatus),
        summaryText,
        failures.length ? `原因：${failures.map(code => reasonDisplayLabel(code)).join('、')}` : '',
        failedChecks.length ? `失败检查 ${failedChecks.join('；')}` : '',
        text(payload.reasonCode, '') ? `判断依据 ${reasonDisplayLabel(payload.reasonCode)}` : '',
        sourceText && !rawSummaryText ? `来源 ${humanizeCode(sourceText, sourceText)}` : '',
        evidenceRefs.length ? `已核对 ${evidenceRefs.length} 项记录` : '',
        text(payload.nextAction, '') ? `下一步 ${text(payload.nextAction, '')}` : ''
      ].filter(Boolean);
      if (bodyParts.length <= 1) bodyParts.push('未提供摘要');
      return {
        ...common,
        kind: rawStatus === 'FAIL' ? 'ERROR' : 'STATUS',
        title: persistedKind === 'SemanticVerificationCompleted' ? '语义验证结果' : '验证结果',
        evidenceKind: persistedKind === 'SemanticVerificationCompleted' ? 'semantic-verification-summary' : 'rule-verification-summary',
        body: bodyParts.join(' · '),
        status: rawStatus === 'FAIL' ? 'ERROR' : rawStatus === 'PASS' ? 'COMPLETE' : 'PENDING'
      };
    }
    case 'CouncilPlanReviewCompleted':
      return {
        ...common,
        kind: 'STATUS',
        title: 'Council 审议',
        body: `${text(payload.decision, 'ABSTAIN')} · ${number(payload.proposalCount) ?? 0} 个候选`,
        status: 'COMPLETE'
      };
    case 'ExecutionStateReconciled':
      return {
        ...common,
        kind: 'STATUS',
        title: '受控状态恢复',
        body: `已核对 ${number(payload.reconciled) ?? 0} 条执行记录`,
        status: 'COMPLETE'
      };
    case 'TaskRunCompleted':
      if (typeof payload.responseText === 'string' && payload.responseText.trim()) {
        const isDirect = payload.executionSource === 'project-manifest' || payload.model === 'project-manifest';
        const persistedModel = typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : '';
        const modelLabel = isDirect ? '本地直通执行' : (persistedModel || undefined);
        return {
          ...common,
          kind: 'AGENT',
          title: 'dda',
          body: payload.responseText,
          status: 'COMPLETE',
          ...(modelLabel ? { modelLabel } : {})
        };
      }
      return {
        ...common,
        kind: 'STATUS',
        title: '任务完成',
        ...(payload.responseUnavailable === true ? { evidenceKind: 'conversation-notice' } : {}),
        body: payload.responseUnavailable === true
          ? '任务已完成，但本地没有可恢复的模型回复正文（旧版未保存或文件已丢失）。'
          : `已完成${digestSuffix(payload.outputDigest)}`,
        status: 'COMPLETE'
      };
    case 'TaskRunPaused': {
      const pausedEvent = { ...event, payload } as RuntimeEvent;
      return {
        ...common,
        kind: 'STATUS',
        title: '任务已暂停',
        ...runtimeFailureItem(pausedEvent),
        status: 'PENDING'
      };
    }
    case 'TaskRunFailed': {
      const failureEvent = { ...event, payload } as RuntimeEvent;
      return {
        ...common,
        kind: 'ERROR',
        title: '任务失败',
        ...runtimeFailureItem(failureEvent),
        status: 'ERROR'
      };
    }
    default:
      return undefined;
  }
};

const replayThreadEvents = (base: HarnessReadModel, events: RuntimeEvent[]): HarnessReadModel => {
  // The backend returns one chronological page. Do not sort/truncate the full
  // history here, or older pages would silently become inaccessible.
  const seen = new Set<string>();
  const seenVerificationKeys = new Set<string>();
  const shouldSuppressToolRequest = planHistoryToolRequestSuppression(events);
  const fastPathRunIds = new Set<string>();
  for (const event of events) {
    const p = unwrapHistoryEventPayload(event);
    const kind = typeof p.persistedKind === 'string' ? p.persistedKind : event.kind;
    if (kind === 'ToolCallRequested' && p.id === 'project-executable-build') {
      fastPathRunIds.add(event.runId);
    }
  }
  const timeline: TimelineItem[] = [];
  for (const event of events) {
    const unwrappedPayload = unwrapHistoryEventPayload(event);
    const persistedKind = typeof unwrappedPayload.persistedKind === 'string' ? unwrappedPayload.persistedKind : event.kind;
    if (persistedKind === 'ToolCallRequested' && shouldSuppressToolRequest(event)) {
      continue;
    }
    const rawItem = replayEventTimelineItem(event);
    const item = rawItem && persistedKind === 'TaskRunCompleted' && rawItem.kind === 'AGENT'
      && !rawItem.modelLabel && fastPathRunIds.has(event.runId) && Number(unwrappedPayload.toolRounds ?? 0) === 0
      ? { ...rawItem, modelLabel: '本地直通执行' }
      : rawItem;
    if (!item || seen.has(item.itemId)) continue;
    const thinkingText = typeof unwrappedPayload.thinkingText === 'string' ? unwrappedPayload.thinkingText.trim() : '';
    if ((persistedKind === 'TaskRunCompleted' || persistedKind === 'TaskRunFailed') && thinkingText) {
      timeline.push({
        itemId: `${item.itemId}-thinking`,
        eventId: event.eventId,
        eventSequence: event.sequence,
        runId: event.runId,
        kind: 'AGENT',
        title: '思考过程',
        body: thinkingText,
        status: 'COMPLETE',
        createdAtMs: item.createdAtMs,
        thinking: true,
        thinkingLabel: '思考过程',
        thinkingCompletedAtMs: item.createdAtMs
      });
    }
    if (persistedKind === 'TaskRunFailed'
      && typeof unwrappedPayload.responseText === 'string' && unwrappedPayload.responseText.trim()) {
      timeline.push({ ...item, itemId: `${item.itemId}-response`, kind: 'AGENT',
        title: item.failureReasonCode === 'EXTERNAL_EVIDENCE_MISSING' ? 'dda（已有结果）' : 'dda（中断前的回复）',
        body: unwrappedPayload.responseText, status: 'COMPLETE', failureReasonCode: undefined, diagnosticDetail: undefined });
    }
    seen.add(item.itemId);
    timeline.push(item);
    if (persistedKind === 'VerificationCompleted') {
      const dedupKey = verificationEventDedupKey(event, unwrappedPayload);
      if (!dedupKey || !seenVerificationKeys.has(dedupKey)) {
        if (dedupKey) seenVerificationKeys.add(dedupKey);
        const checks = appendVerificationChecks({ ...base, timeline: [] }, unwrappedPayload.checks, event.runId).timeline;
        timeline.push(...checks.map((check, index) => ({ ...check,
          itemId: `${item.itemId}-check-${index}`, eventId: event.eventId,
          createdAtMs: item.createdAtMs
        })));
      }
    }
  }
  return { ...base, projectionVersion: base.projectionVersion + 1, timeline };
};

const replaceTimelineItem = (current: HarnessReadModel, itemId: string, patch: Partial<TimelineItem>): HarnessReadModel => {
  const index = current.timeline.findIndex((item) => item.itemId === itemId);
  if (index < 0) return current;
  const timeline = current.timeline.slice();
  timeline[index] = { ...timeline[index], ...patch };
  return { ...current, projectionVersion: current.projectionVersion + 1, timeline };
};

const applyClarificationClear = (
  current: HarnessReadModel,
  runId: string,
  state: 'ANSWERED' | 'EXPIRED' | 'CANCELLED' | 'CLOSED',
  answer?: string
): HarnessReadModel => {
  const pending = clarificationsByRun.get(runId);
  if (!pending) return current;
  clarificationsByRun.delete(runId);
  const itemId = `clarification-${pending.requestId}`;
  let next = current.timeline.some((item) => item.itemId === itemId)
    ? replaceTimelineItem(current, itemId, {
      status: state === 'EXPIRED' || state === 'CANCELLED' ? 'ERROR' : 'COMPLETE',
      body: state === 'EXPIRED'
        ? `${pending.question}\n（还没有收到回答，没有替你猜。）`
        : state === 'CANCELLED'
          ? `${pending.question}\n（这次补充已取消。）`
          : pending.question
    })
    : current;
  const answerText = state === 'ANSWERED' ? (answer || pending.pendingAnswer || '').trim() : '';
  const answerId = `clarification-answer-${pending.requestId}`;
  if (answerText && !next.timeline.some((item) => item.itemId === answerId)) {
    next = appendTimelineItem(next, {
      itemId: answerId,
      runId,
      kind: 'USER',
      title: '你',
      body: answerText,
      status: 'COMPLETE',
      createdAtMs: hostClock.now()
    });
  }
  return next === current ? { ...current, projectionVersion: current.projectionVersion + 1 } : next;
};

const sendClarification = async (
  request: LiveClarification,
  reply: { answer: string; selectedOptionId?: string }
): Promise<void> => {
  const live = clarificationsByRun.get(request.runId);
  if (!live || live.requestId !== request.requestId || live.submitting) return;
  live.submitting = true;
  live.pendingAnswer = reply.answer;
  composerPromptError = '';
  const ownerSessionId = sessionController.selectedId;
  render();
  try {
    await desktopBridge.resolveRuntimeClarification(request.requestId, reply.answer, {
      sessionId: ownerSessionId,
      runId: request.runId,
      ...(reply.selectedOptionId ? { selectedOptionId: reply.selectedOptionId } : {})
    });
  } catch {
    const current = clarificationsByRun.get(request.runId);
    if (current?.requestId === request.requestId) {
      current.submitting = false;
      current.pendingAnswer = undefined;
    }
    composerPromptError = '回答没有送到当前任务，请再发一次。';
    render();
    return;
  }
  withSession(ownerSessionId, () => {
    const current = clarificationsByRun.get(request.runId);
    if (current?.requestId !== request.requestId) return;
    update(applyClarificationClear(model, request.runId, 'ANSWERED', reply.answer));
  });
};

const sendSteering = async (rawText: string, form?: HTMLFormElement | null): Promise<void> => {
  const text = rawText.trim();
  const attachments = selectedImageAttachments();
  if (!text) {
    composerPromptError = attachments.length > 0
      ? '插队指令需要输入文字说明（带图片请点「发送」排队）。'
      : '请输入要插队的补充指令。';
    render();
    return;
  }
  if (text.length > 4000) {
    composerPromptError = `插队指令共有 ${text.length} 字符，超过 4000 字符上限。`;
    render();
    return;
  }
  if (!(running || liveTaskRunning()) || activeClarification()) {
    composerPromptError = '当前没有运行中的任务可插队。';
    render();
    return;
  }
  const ownerSessionId = sessionController.selectedId;
  const runtimeRunId = activeRuntimeRunId;
  composerPromptError = '';
  try {
    if (desktopBridge.isNative()) {
      await desktopBridge.steerRuntimeTask(text, {
        sessionId: ownerSessionId,
        ...(runtimeRunId ? { runId: runtimeRunId } : {})
      });
    }
  } catch (error) {
    composerPromptError = error instanceof Error && error.message
      ? `插队发送失败：${error.message}`
      : '插队指令没有送到当前任务，请重试或改点「发送」排队。';
    render();
    return;
  }
  form?.reset();
  syncComposerAttachments();
  withSession(ownerSessionId, () => {
    update(appendTimelineItem(model, {
      kind: 'USER',
      title: '你',
      body: `${text}\n（已插队，下一轮模型调用立即生效）`,
      status: 'COMPLETE',
      createdAtMs: hostClock.now()
    }));
    taskActionNotice = '已插队发送，将在当前任务下一轮模型调用前生效。';
    render();
  });
};

const toolTimelineItemId = (event: RuntimeEvent, callId: string): string => `tool-${event.runId}-${callId}`;

const toolEventTimelineItem = (event: RuntimeEvent): TimelineItem | undefined => {
  const payload = event.payload ?? {};
  const callId = typeof payload.id === 'string' ? payload.id : '';
  const rawName = typeof payload.name === 'string' ? payload.name : typeof payload.toolName === 'string' ? payload.toolName : '';
  if (!callId && !rawName) return undefined;
  const isResult = event.kind === 'tool.result';
  const failed = isResult && payload.ok === false;
  const outputChars = typeof payload.outputChars === 'number' && Number.isFinite(payload.outputChars) ? payload.outputChars : undefined;
  const message = typeof payload.message === 'string' ? payload.message : '';
  const toolPayload = payload as Record<string, unknown>;
  const rawErrorCode = typeof payload.errorCode === 'string' ? payload.errorCode : '';
  const errorCode = rawErrorCode || (failed && isSearchCommandNoMatchEvent(toolPayload, rawName) ? 'SEARCH_NO_MATCH' : '');
  const toolName = toolDisplayLabel(rawName, errorCode);
  const failureClass = failed ? toolOutcomeClassForEvent({ ...toolPayload, name: rawName, ...(errorCode ? { errorCode } : {}) }) : undefined;
  const digest = typeof payload.outputDigest === 'string' ? payload.outputDigest : undefined;
  const timedOut = failed && payload.timedOut === true;
  const timeoutMs = Number.isInteger(payload.timeoutMs) ? Number(payload.timeoutMs) : undefined;
  const timeoutText = timedOut
    ? toolTimeoutText(rawName, timeoutMs)
    : '';
  const { commandLine, display: commandDisplay } = commandLineForToolEvent(rawName, toolPayload);
  const { target: networkTarget, display: networkDisplay } = networkTargetForToolEvent(rawName, toolPayload);
  const outputTail = failed ? outputTailForToolEvent(toolPayload) : '';
  const failureSummary = failed ? failureSummaryForToolEvent(toolPayload) : '';
  const diagnosticHint = failed ? diagnosticHintForToolEvent(toolPayload) : '';
  const exitCode = failed ? exitCodeForToolEvent(toolPayload) : undefined;
  const targetPath = networkTarget ? '' : pathForToolEvent(toolPayload);
  let taskPlanDetail = '';
  if (rawName === 'task.plan' && !commandDisplay && !networkDisplay) {
    const focusText = typeof payload.focus === 'string' ? payload.focus.trim() : '';
    const doneCount = Number.isInteger(payload.completedSteps) ? Number(payload.completedSteps) : undefined;
    const totalCount = Number.isInteger(payload.totalSteps) ? Number(payload.totalSteps) : undefined;
    const progressText = doneCount !== undefined && totalCount !== undefined ? `${doneCount}/${totalCount} 完成` : '';
    const activeStep = typeof payload.inProgressStep === 'string' ? payload.inProgressStep.trim() : '';
    const summaryText = typeof payload.summary === 'string' ? payload.summary.trim() : '';
    taskPlanDetail = [focusText || activeStep || summaryText, progressText].filter(Boolean).join(' · ');
  }
  const detailDisplay = commandDisplay || networkDisplay || taskPlanDetail;
  const isPatchMatchCount = errorCode.toUpperCase() === 'PATCH_MATCH_COUNT';
  const isArgFormatRetry = ['TOOL_CALL_ARGUMENTS_INVALID_JSON', 'TOOL_CALL_ARGUMENTS_INVALID', 'TOOL_CALL_ARGUMENTS_NOT_OBJECT'].includes(errorCode.toUpperCase());
  const reasonLabel = isPatchMatchCount
    ? formatPatchMatchCountReason(toolPayload, message)
    : isArgFormatRetry
      ? '模型生成的工具调用参数不是合法 JSON（可能因输出过长或引号转义异常），已退回模型缩小范围并自动重试'
      : errorCode ? reasonDisplayLabel(errorCode) : '';
  const isEvidenceDeferred = errorCode.toUpperCase() === 'TOOL_ACTION_REQUIRES_EVIDENCE';
  const failureLabel = isEvidenceDeferred ? '需补充信息' : isArgFormatRetry ? '参数重试' : failureClass === 'EXPECTED_MISS' ? '未命中' : failureClass === 'BLOCKED' ? '已拦截' : '失败';
  const distinctMessage = !isPatchMatchCount
    && !isArgFormatRetry
    && message
    && message.trim() !== 'handler failed'
    && message.trim() !== errorCode.trim()
    && message.trim() !== reasonLabel.trim()
    && !isRedundantProcessFailureMessage(message, exitCode)
    ? message : '';
  const runningToolLabel = toolName.startsWith('正在') ? toolName : `正在${toolName}`;
  const body = !isResult
    ? `${runningToolLabel}${detailDisplay ? ` · ${detailDisplay}` : ''}`
    : failed
      ? (timedOut
          ? `无法完成：${toolName}${detailDisplay ? ` · ${detailDisplay}` : ''} · ${timeoutText}`
          : `${failureLabel}：${toolName}${detailDisplay ? ` · ${detailDisplay}` : ''}${reasonLabel ? ` · ${reasonLabel}` : ''}${distinctMessage ? ` · ${distinctMessage}` : ''}`)
      : `已完成：${toolName}${detailDisplay ? ` · ${detailDisplay}` : ''}${outputChars !== undefined ? ` · 输出 ${outputChars.toLocaleString('zh-CN')} 字符` : ''}`;
  const liveItemId = toolTimelineItemId(event, callId || rawName);
  const durationMs = isResult && typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs >= 0
    ? Math.round(payload.durationMs)
    : undefined;
  if (isResult && !failed) {
    recordToolWebSources([liveItemId, callId || undefined], toolPayload);
  }
  return {
    itemId: liveItemId,
    eventId: event.eventId,
    eventSequence: event.sequence,
    runId: event.runId,
    operationId: callId || undefined,
    toolCallId: callId || undefined,
    kind: failed ? 'ERROR' : 'STATUS',
    title: failed ? (isEvidenceDeferred ? '工具待补充信息' : isArgFormatRetry ? '参数格式异常，正在自动纠正' : payload.invocationAttempted === false ? '工具未执行' : `工具${failureLabel}`) : isResult ? '工具执行完成' : '正在调用工具',
    body,
    status: failed ? 'ERROR' : isResult ? 'COMPLETE' : 'STREAMING',
    createdAtMs: Number.isFinite(event.emittedAtMs) ? event.emittedAtMs : Date.now(),
    toolName: rawName || undefined,
    awaitingApproval: false,
    ...(typeof payload.warning === 'string' ? { warning: payload.warning } : {}),
    ...(typeof payload.sandbox === 'string' ? { sandbox: payload.sandbox } : {}),
    digest,
    evidenceKind: isResult ? 'terminal' : undefined,
    truncated: payload.truncated === true,
    ...(durationMs !== undefined ? { durationMs } : {}),
    commandText: commandLine || (typeof payload.command === 'string' ? payload.command : undefined),
    ...(networkTarget ? { networkTarget } : {}),
    ...(failureSummary ? { failureSummary } : {}),
    ...(diagnosticHint ? { diagnosticHint } : {}),
    ...(outputTail ? { outputTail } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(targetPath ? { targetPath } : {}),
    ...(errorCode ? { failureReasonCode: errorCode } : {}),
    ...(failureClass ? { failureClass } : {})
  };
};

// Track inline `<think>...</think>` parser state per run/round stream key.
const inlineThinkStates = new Map<string, ThinkingStreamState>();
const getInlineThinkState = (key: string): ThinkingStreamState => {
  let state = inlineThinkStates.get(key);
  if (!state) {
    state = createThinkingStreamState();
    inlineThinkStates.set(key, state);
    if (inlineThinkStates.size > 64) {
      const oldest = inlineThinkStates.keys().next().value;
      if (oldest !== undefined) inlineThinkStates.delete(oldest);
    }
  }
  return state;
};

const streamingStepScope = (payload: Record<string, unknown>): StreamingScope => ({
  stepId: typeof payload.stepId === 'string' && payload.stepId.trim() ? payload.stepId.trim() : undefined,
  attempt: typeof payload.attempt === 'number' && Number.isInteger(payload.attempt) && payload.attempt > 0 ? payload.attempt : undefined
});

const inlineThinkStateKey = (runId: string, round: number, scope?: StreamingScope): string => {
  const safeRound = Number.isInteger(round) && round > 0 ? round : 1;
  const stepId = typeof scope?.stepId === 'string'
    ? scope.stepId.trim().replace(/[^a-zA-Z0-9._:-]+/gu, '_').slice(0, 64)
    : '';
  if (!stepId) return `${runId}:r${safeRound}`;
  const attempt = typeof scope?.attempt === 'number' && Number.isInteger(scope.attempt) && scope.attempt > 0
    ? scope.attempt
    : 1;
  return `${runId}:s${stepId}:a${attempt}:r${safeRound}`;
};

const parseInlineThinkStateKey = (key: string, runId: string): { round: number; scope?: StreamingScope } => {
  const suffix = key.slice(runId.length + 1);
  const scoped = /^s(.+):a(\d+):r(\d+)$/u.exec(suffix);
  if (scoped) {
    return {
      scope: { stepId: scoped[1], attempt: Number(scoped[2]) },
      round: Number(scoped[3])
    };
  }
  const legacy = /^r(\d+)$/u.exec(suffix);
  return { round: legacy ? Number(legacy[1]) : 1 };
};

const flushRunInlineThinkStates = (
  current: HarnessReadModel,
  targetRunId: string | undefined,
  nowMs: number
): HarnessReadModel => {
  if (!targetRunId) return current;
  let next = current;
  for (const [key, thinkState] of [...inlineThinkStates.entries()]) {
    if (!key.startsWith(`${targetRunId}:`)) continue;
    const tail = flushInlineThinkState(thinkState);
    const { round: roundNum, scope } = parseInlineThinkStateKey(key, targetRunId);
    if (tail.thinkingDelta) {
      next = upsertStreamingThinking(next, streamingThinkingItemId(targetRunId, roundNum, scope), tail.thinkingDelta, { runId: targetRunId, nowMs });
    }
    if (tail.visibleDelta) {
      const streamId = streamingResponseItemId(targetRunId, roundNum, scope);
      next = completeStreamingResponses(next, targetRunId, streamId);
      next = upsertStreamingAgent(next, streamId, tail.visibleDelta, false, targetRunId, nowMs);
    }
    inlineThinkStates.delete(key);
  }
  return next;
};

document.addEventListener('click', (event) => {
  const target = event.target as Element | null;
  const thinkingSummary = target?.closest('.timeline-thinking-summary');
  if (thinkingSummary) {
    const details = thinkingSummary.closest<HTMLDetailsElement>('.timeline-thinking-details');
    if (details) details.dataset.userToggled = '1';
    return;
  }
  const groupSummary = target?.closest('.timeline-tool-group-summary');
  if (groupSummary) {
    const details = groupSummary.closest<HTMLDetailsElement>('.timeline-tool-group-details');
    if (details) details.dataset.userToggled = '1';
  }
}, true);

const applyRuntimeEvent = (event: RuntimeEvent): void => {
  if (!event || event.schemaVersion !== '1.0' || !Number.isInteger(event.sequence) || event.sequence < 1 || !Number.isFinite(event.emittedAtMs)) return;
  // A child can flush a few lines after cancellation, and an earlier run can
  // still be draining while a new run starts. Bind only the runtime process
  // started for the current UI run; its id is intentionally different from
  // the local display run id generated by beginRun().
  if (deletedRuntimeRunIds.has(event.runId)) return;
  // Local cancellation marks the run CANCELLED before the runtime can emit
  // clarification.resolved. That frame still has to close the question; every
  // other late frame stays ignored so a dying process cannot rewind the outcome.
  if (
    (!model.activeRun || model.activeRun.state === 'CANCELLED')
    && event.kind !== 'model.usage'
    && event.kind !== 'clarification.resolved'
  ) return;
  if (event.kind === 'run.started') {
    const taggedForSession = typeof event.clientSessionId === 'string' && event.clientSessionId.length > 0;
    if (!taggedForSession && event.emittedAtMs < runtimeEventFloorMs) return;
    if (activeRuntimeRunId && activeRuntimeRunId !== event.runId) return;
    activeRuntimeRunId = event.runId;
    runThreadIds.set(event.runId, currentRunThreadId);
  }
  if (!activeRuntimeRunId || event.runId !== activeRuntimeRunId) return;
  // The runtime emits a strictly increasing sequence per invocation. Ignore
  // late/replayed frames instead of allowing a stale state transition or
  // duplicate approval to regress the read model.
  if (event.sequence <= lastRuntimeEventSequence) return;
  lastRuntimeEventSequence = event.sequence;
  const eventKey = `${event.runId}:${event.sequence}`;
  if (observedRuntimeEvents.has(eventKey)) return;
  observedRuntimeEvents.add(eventKey);
  const payload = event.payload ?? {};
  const usageOwnerId = (typeof event.clientSessionId === 'string' && event.clientSessionId)
    || sessionController.forRunId(event.runId)?.clientSessionId
    || sessionController.selectedId;
  if (event.kind === 'model.usage') {
    if (typeof payload.model === 'string' && payload.model.trim() && payload.model !== 'project-manifest') {
      runExecutionLabels.set(event.runId, payload.model.trim());
    }
    addSessionModelUsage(sessionUsageKeyFor(usageOwnerId), payload);
    touchSessionUsage(usageOwnerId);
    return;
  }
  if (event.kind === 'build.command_selected' && payload.source === 'project-manifest') {
    runExecutionLabels.set(event.runId, '本地直通执行');
    return;
  }
  if (event.kind === 'run.started') {
    const aligned = reconcileRunStartTimestamp(model, event.emittedAtMs);
    if (aligned !== model) update(aligned);
    if (lastSubmitReceipt) {
      lastSubmitReceipt.status = 'accepted';
      scheduleRender();
    }
  }
  if (event.kind === 'thread.created' || event.kind === 'thread.resumed') {
    const threadId = typeof payload.threadId === 'string' && payload.threadId.trim() ? payload.threadId.trim() : '';
    if (threadId) {
      currentRunThreadId = threadId;
      runThreadIds.set(event.runId, threadId);
      rekeySessionUsage(`session:${usageOwnerId}`, `thread:${threadId}`);
      touchSessionUsage(usageOwnerId);
      const owner = sessionController.forRunId(event.runId) ?? sessionController.selected();
      if (owner) {
        owner.threadId = threadId;
        rememberUnboundSessionThread(owner, threadId);
      }
      const existingThread = model.threads.find((item) => item.id === threadId);
      const rawTitle = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : '';
      const resolvedTitle = !isGenericTaskTitle(rawTitle)
        ? rawTitle
        : (!isGenericTaskTitle(model.activeRun?.title) ? model.activeRun!.title : (rawTitle || '未命名会话'));
      const nextThreads = existingThread
        ? model.threads.map((item) => item.id === threadId && isGenericTaskTitle(item.title) && !isGenericTaskTitle(resolvedTitle)
          ? { ...item, title: resolvedTitle }
          : item)
        : [{
            id: threadId,
            title: resolvedTitle,
            cwd: model.workspace.rootPath || owner?.workspacePath || '',
            turnCount: typeof payload.turnCount === 'number' && Number.isInteger(payload.turnCount) ? payload.turnCount : 0,
            state: 'RUNNING' as const,
            createdAtMs: Number.isFinite(event.emittedAtMs) ? event.emittedAtMs : Date.now(),
            updatedAtMs: Number.isFinite(event.emittedAtMs) ? event.emittedAtMs : Date.now()
          }, ...model.threads];
      model = setActiveThread(setThreads(model, nextThreads), threadId, model.resumeThreadId === threadId);
      scheduleRender();
    }
    return;
  }
  // Heartbeats are transport supervision frames. They advance the runtime
  // sequence and Rust watchdog timestamp, but must not pollute the user-facing
  // task timeline or mutate the task state projection.
  if (event.kind === 'runtime.heartbeat') return;
  if (event.kind === 'harness.progress') {
    const itemId = `harness-progress-${event.runId}`;
    const item: TimelineItem = { itemId, runId: event.runId, kind: 'STATUS', title: '执行记录',
      body: harnessProgressText(payload), status: 'COMPLETE', createdAtMs: event.emittedAtMs };
    if (running) taskProgressMessage = item.body;
    update(model.timeline.some(candidate => candidate.itemId === itemId)
      ? replaceTimelineItem(model, itemId, item) : appendTimelineItem(model, item));
    return;
  }
  if (event.kind === 'tool.progress') {
    const label = typeof payload.label === 'string' ? payload.label.trim() : '';
    if (!label) return;
    if (running) taskProgressMessage = label;
    const requestedTool = typeof payload.tool === 'string' ? payload.tool : '';
    let targetIndex = -1;
    for (let i = model.timeline.length - 1; i >= 0; i -= 1) {
      const candidate = model.timeline[i];
      if (candidate.runId !== event.runId) continue;
      if (candidate.status !== 'PENDING' && candidate.status !== 'STREAMING') continue;
      if (!candidate.toolName) continue;
      if (!requestedTool || candidate.toolName === requestedTool) {
        targetIndex = i;
        break;
      }
    }
    if (targetIndex >= 0) {
      const target = model.timeline[targetIndex];
      if (target.progressMessage !== label) {
        update(replaceTimelineItem(model, target.itemId, { ...target, progressMessage: label }));
        return;
      }
    }
    if (running) scheduleRender();
    return;
  }
  if (event.kind === 'runtime.phase') {
    const phases: Record<string, string> = {
      THREAD_ARCHIVE_RESTORE: '正在恢复历史记录',
      WORKSPACE_SNAPSHOT: '正在读取工作区'
    };
    if (running && typeof payload.phase === 'string' && phases[payload.phase]) {
      taskProgressMessage = phases[payload.phase];
      scheduleRender();
    }
    return;
  }
  if (event.kind === 'run.state_changed' && typeof payload.to === 'string') {
    taskProgressMessage = '';
    const state = payload.to as RunState;
    let next = setRunState(model, state);
    if (state === 'SUCCEEDED' || state === 'FAILED' || state === 'CANCELLED') {
      next = applyClarificationClear(next, event.runId, 'CLOSED');
    }
    update(next);
    return;
  }
  if (event.kind === 'clarification.requested') {
    const view = clarificationFromPayload(payload);
    if (!view) return;
    clarificationsByRun.set(event.runId, { ...view, runId: event.runId, submitting: false });
    const itemId = `clarification-${view.requestId}`;
    const item = {
      itemId,
      runId: event.runId,
      kind: 'AGENT' as const,
      title: '需要你补充',
      body: view.question,
      status: 'PENDING' as const
    };
    const next = model.timeline.some((entry) => entry.itemId === itemId)
      ? replaceTimelineItem(model, itemId, item)
      : appendTimelineItem(model, item);
    update(next);
    if (scopedProjectionDepth === 0) renderRunControls();
    const notice = desktopNoticePolicy.clarificationRequested(event.runId, view.requestId);
    if (notice) sendDesktopNotice(notice);
    return;
  }
  if (event.kind === 'clarification.resolved') {
    const state = typeof payload.state === 'string' ? payload.state : '';
    const close = state === 'ANSWERED' ? 'ANSWERED'
      : state === 'EXPIRED' ? 'EXPIRED'
        : state === 'CANCELLED' ? 'CANCELLED'
          : 'CLOSED';
    const preview = typeof payload.answerPreview === 'string' ? payload.answerPreview : undefined;
    const pending = clarificationsByRun.get(event.runId);
    update(applyClarificationClear(model, event.runId, close, close === 'ANSWERED' ? pending?.pendingAnswer || preview : undefined));
    return;
  }
  if (event.kind === 'route.selected' && isBlockedRouteSelection(payload)) return;
  if (event.kind === 'task.classified' || event.kind === 'task.prechecked' || event.kind === 'route.selected') {
    const title = event.kind === 'task.classified'
      ? '任务分类'
      : event.kind === 'task.prechecked'
        ? '安全预检'
        : '执行路由';
    const body = event.kind === 'task.classified'
      ? `任务类型：${readableTaskClass(typeof payload.taskClass === 'string' ? payload.taskClass : '')}`
      : event.kind === 'task.prechecked'
        ? `${statusDisplayLabel(payload.status, '未读取')}${payload.reason ? ` · ${reasonDisplayLabel(payload.reason)}` : ''}`
        : `${humanizeCode(payload.taskClass, '当前任务')} · ${payload.reason ? reasonDisplayLabel(payload.reason) : '已通过安全检查'}`;
    update(appendTimelineItem(model, { kind: 'STATUS', title, body, status: 'COMPLETE' }));
    return;
  }
  if (event.kind === 'model.reasoning_delta') {
    if (clarificationRunEnded(model.activeRun?.state)) return;
    const delta = typeof payload.text === 'string' ? payload.text : '';
    if (delta) {
      const roundNum = typeof payload.round === 'number' && Number.isInteger(payload.round) ? payload.round : 1;
      const scope = streamingStepScope(payload);
      const thinkingId = streamingThinkingItemId(event.runId, roundNum, scope);
      model = upsertStreamingThinking(model, thinkingId, delta, {
        runId: event.runId,
        label: '思考过程',
        nowMs: event.emittedAtMs
      });
      scheduleRender();
    }
    return;
  }
  if (event.kind === 'model.text_delta') {
    if (clarificationRunEnded(model.activeRun?.state)) return;
    runtimeStreamObserved = true;
    const rawDelta = typeof payload.text === 'string' ? payload.text : '';
    const roundNum = typeof payload.round === 'number' && Number.isInteger(payload.round) ? payload.round : 1;
    const scope = streamingStepScope(payload);
    const thinkState = getInlineThinkState(inlineThinkStateKey(event.runId, roundNum, scope));
    const { visibleDelta, thinkingDelta } = consumeInlineThinkDelta(thinkState, rawDelta);
    const thinkingId = streamingThinkingItemId(event.runId, roundNum, scope);
    if (thinkingDelta) {
      model = upsertStreamingThinking(model, thinkingId, thinkingDelta, {
        runId: event.runId,
        label: '思考过程',
        nowMs: event.emittedAtMs
      });
    }
    if (visibleDelta) {
      if (!thinkState.inThink) {
        model = upsertStreamingThinking(model, thinkingId, '', { complete: true, runId: event.runId, nowMs: event.emittedAtMs });
      }
      const streamId = streamingResponseItemId(event.runId, roundNum, scope);
      model = completeStreamingResponses(model, event.runId, streamId);
      model = upsertStreamingAgent(model, streamId, visibleDelta, false, event.runId, event.emittedAtMs);
    }
    scheduleRender();
    return;
  }
  if (event.kind === 'model.stream_retry' || event.kind === 'harness.repair_continued') {
    const roundNum = typeof payload.round === 'number' && Number.isInteger(payload.round) ? payload.round : 1;
    const scope = streamingStepScope(payload);
    inlineThinkStates.delete(inlineThinkStateKey(event.runId, roundNum, scope));
    const chars = typeof payload.discardedTextChars === 'number' && Number.isFinite(payload.discardedTextChars)
      ? payload.discardedTextChars
      : 0;
    const reasoningChars = typeof payload.discardedReasoningChars === 'number' && Number.isFinite(payload.discardedReasoningChars)
      ? payload.discardedReasoningChars
      : 0;
    const dropIfEmpty = event.kind === 'harness.repair_continued';
    model = discardStreamingTail(model, streamingResponseItemId(event.runId, roundNum, scope), chars, { dropIfEmpty });
    if (reasoningChars > 0) {
      model = discardStreamingTail(model, streamingThinkingItemId(event.runId, roundNum, scope), reasoningChars, { dropIfEmpty });
    }
    scheduleRender();
    return;
  }
  if (event.kind === 'harness.user_steering_applied') {
    taskProgressMessage = '已收到插队指令，正在按新指示调整执行…';
    scheduleRender();
    return;
  }
  if (event.kind === 'harness.context_compacted') {
    const roundNum = typeof payload.round === 'number' && Number.isInteger(payload.round) ? payload.round : 1;
    const scope = streamingStepScope(payload);
    inlineThinkStates.delete(inlineThinkStateKey(event.runId, roundNum, scope));
    const discarded = typeof payload.discardedTextChars === 'number' && Number.isFinite(payload.discardedTextChars)
      ? payload.discardedTextChars
      : 0;
    const discardedReasoning = typeof payload.discardedReasoningChars === 'number' && Number.isFinite(payload.discardedReasoningChars)
      ? payload.discardedReasoningChars
      : 0;
    if (discarded > 0) {
      model = discardStreamingTail(model, streamingResponseItemId(event.runId, roundNum, scope), discarded);
    }
    if (discardedReasoning > 0) {
      model = discardStreamingTail(model, streamingThinkingItemId(event.runId, roundNum, scope), discardedReasoning);
    }
    const beforeKb = typeof payload.beforeChars === 'number' ? Math.round(payload.beforeChars / 1024) : 0;
    const afterKb = typeof payload.afterChars === 'number' ? Math.round(payload.afterChars / 1024) : 0;
    const evicted = typeof payload.evictedRounds === 'number' ? payload.evictedRounds : 0;
    const kept = typeof payload.keptRounds === 'number' ? payload.keptRounds : 0;
    const triggerLabel = payload.reason === 'CONTEXT_LENGTH_EXCEEDED'
      ? '已超过模型上下文上限，压缩后重试'
      : '接近模型上下文上限，已压缩较早的工具记录';
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      runId: event.runId,
      kind: 'STATUS',
      title: '上下文压缩',
      body: `${triggerLabel} · 已归档早期 ${evicted} 轮工具记录，保留最近 ${kept} 轮完整上下文（${beforeKb} KB → ${afterKb} KB）`,
      status: 'COMPLETE'
    }));
    return;
  }
  if (event.kind === 'harness.continuation_restored') {
    const modeLabel = payload.mode === 'transcript' ? '完整执行上下文' : '结构化中断进度摘要';
    const rounds = typeof payload.priorToolRounds === 'number' && payload.priorToolRounds > 0
      ? `前次已完成 ${payload.priorToolRounds} 轮工具调用`
      : '';
    const failureCode = typeof payload.priorFailureCode === 'string' && payload.priorFailureCode
      ? `上次中断原因：${reasonDisplayLabel(payload.priorFailureCode)}`
      : '';
    const notes = [
      `已恢复${modeLabel}并从断点继续`,
      rounds,
      failureCode,
      payload.modelChanged === true ? '已切换模型继续执行' : '',
      payload.workspaceChanged === true ? '工作区文件已更新' : ''
    ].filter(Boolean);
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      runId: event.runId,
      kind: 'STATUS',
      title: '断点续跑上下文',
      body: notes.join(' · '),
      status: 'COMPLETE'
    }));
    return;
  }
  if (event.kind === 'subagent.started') {
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : '';
    if (!agentId) return;
    const rawState = typeof payload.state === 'string' ? payload.state.toUpperCase() : 'RUNNING';
    const nextState = rawState === 'WAITING' ? 'WAITING' : 'RUNNING';
    const isolation = payload.isolation === 'worktree' || payload.isolation === 'shared_scoped' || payload.isolation === 'readonly'
      ? payload.isolation
      : undefined;
    const dependsOn = Array.isArray(payload.dependsOn)
      ? payload.dependsOn.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 16)
      : undefined;
    update(upsertSubAgent(model, {
      agentId,
      name: typeof payload.name === 'string' && payload.name ? payload.name : agentId,
      task: typeof payload.task === 'string' && payload.task ? payload.task : agentId,
      state: nextState,
      mode: payload.mode === 'workspace_write' ? 'workspace_write' : 'readonly',
      ...(typeof payload.role === 'string' && payload.role ? { role: payload.role } : {}),
      ...(isolation ? { isolation } : {}),
      ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
      ...(typeof payload.model === 'string' ? { model: payload.model } : {}),
      ...(typeof payload.turn === 'number' ? { turn: payload.turn } : {}),
      ...(typeof payload.worktreeBranch === 'string' ? { worktreeBranch: payload.worktreeBranch } : {}),
      startedAtMs: typeof payload.startedAtMs === 'number' ? payload.startedAtMs : event.emittedAtMs,
      updatedAtMs: event.emittedAtMs
    }));
    return;
  }
  if (event.kind === 'subagent.progress') {
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : '';
    if (!agentId) return;
    if (typeof payload.toolCallsCount === 'number' && Number.isFinite(payload.toolCallsCount)) {
      noteSubagentToolProgress(sessionUsageKeyFor(usageOwnerId), agentId, payload.toolCallsCount);
      touchSessionUsage(usageOwnerId);
    }
    update(upsertSubAgent(model, {
      agentId,
      ...(typeof payload.name === 'string' && payload.name ? { name: payload.name } : {}),
      state: 'RUNNING',
      ...(typeof payload.turn === 'number' ? { turn: payload.turn } : {}),
      ...(typeof payload.round === 'number' ? { round: payload.round } : {}),
      ...(typeof payload.toolName === 'string' ? { currentTool: payload.toolName } : {}),
      ...(typeof payload.toolCallsCount === 'number' ? { toolCallsCount: payload.toolCallsCount } : {}),
      updatedAtMs: typeof payload.updatedAtMs === 'number' ? payload.updatedAtMs : event.emittedAtMs
    }));
    return;
  }
  if (event.kind === 'subagent.completed') {
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : '';
    if (!agentId) return;
    const rawState = typeof payload.state === 'string' ? payload.state.toUpperCase() : 'SUCCEEDED';
    const nextState = (rawState === 'FAILED' || rawState === 'CANCELLED' || rawState === 'SUCCEEDED' || rawState === 'SKIPPED') ? rawState : 'SUCCEEDED';
    const isolation = payload.isolation === 'worktree' || payload.isolation === 'shared_scoped' || payload.isolation === 'readonly'
      ? payload.isolation
      : undefined;
    const dependsOn = Array.isArray(payload.dependsOn)
      ? payload.dependsOn.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(0, 16)
      : undefined;
    update(upsertSubAgent(model, {
      agentId,
      ...(typeof payload.name === 'string' && payload.name ? { name: payload.name } : {}),
      ...(typeof payload.task === 'string' && payload.task ? { task: payload.task } : {}),
      state: nextState,
      ...(payload.mode === 'workspace_write' || payload.mode === 'readonly' ? { mode: payload.mode } : {}),
      ...(typeof payload.role === 'string' && payload.role ? { role: payload.role } : {}),
      ...(isolation ? { isolation } : {}),
      ...(dependsOn && dependsOn.length > 0 ? { dependsOn } : {}),
      ...(typeof payload.model === 'string' ? { model: payload.model } : {}),
      ...(typeof payload.turn === 'number' ? { turn: payload.turn } : {}),
      ...(typeof payload.totalTokens === 'number' ? { totalTokens: payload.totalTokens } : {}),
      ...(typeof payload.worktreeBranch === 'string' ? { worktreeBranch: payload.worktreeBranch } : {}),
      ...(typeof payload.changedFilesCount === 'number' ? { changedFilesCount: payload.changedFilesCount } : {}),
      ...(typeof payload.toolCallsCount === 'number' ? { toolCallsCount: payload.toolCallsCount } : {}),
      ...(typeof payload.summaryPreview === 'string' && payload.summaryPreview ? { summaryPreview: payload.summaryPreview } : {}),
      ...(typeof payload.errorCode === 'string' ? { errorCode: payload.errorCode } : {}),
      currentTool: undefined,
      updatedAtMs: typeof payload.updatedAtMs === 'number' ? payload.updatedAtMs : event.emittedAtMs
    }));
    return;
  }
  if (event.kind === 'subagent.integrated') {
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : '';
    if (!agentId) return;
    update(upsertSubAgent(model, {
      agentId,
      ...(payload.action === 'merge' && payload.ok === true ? { integrated: true } : {}),
      updatedAtMs: typeof payload.updatedAtMs === 'number' ? payload.updatedAtMs : event.emittedAtMs
    }));
    return;
  }
  if (event.kind === 'council.started') {
    const councilId = typeof payload.councilId === 'string' ? payload.councilId : '';
    if (!councilId) return;
    const rawExperts = Array.isArray(payload.experts) ? payload.experts : [];
    const experts = rawExperts
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        id: typeof item.id === 'string' ? item.id : 'expert',
        name: typeof item.name === 'string' ? item.name : '专家',
        role: typeof item.role === 'string' ? item.role : 'Expert',
        ...(typeof item.model === 'string' ? { model: item.model } : {})
      }));
    update(upsertCouncil(model, {
      councilId,
      runId: event.runId,
      topic: typeof payload.topic === 'string' && payload.topic ? payload.topic : councilId,
      preset: typeof payload.preset === 'string' && payload.preset ? payload.preset : 'general',
      presetLabel: typeof payload.presetLabel === 'string' && payload.presetLabel ? payload.presetLabel : '专家团',
      state: 'RUNNING',
      phase: 'PROPOSALS',
      ...(typeof payload.roundsPlanned === 'number' ? { roundsPlanned: payload.roundsPlanned } : {}),
      expertCount: experts.length,
      experts,
      startedAtMs: typeof payload.startedAtMs === 'number' ? payload.startedAtMs : event.emittedAtMs,
      updatedAtMs: event.emittedAtMs
    }));
    return;
  }
  if (event.kind === 'council.phase') {
    const councilId = typeof payload.councilId === 'string' ? payload.councilId : '';
    if (!councilId) return;
    const rawPhase = typeof payload.phase === 'string' ? payload.phase.toUpperCase() : 'PROPOSALS';
    const phase = (rawPhase === 'PROPOSALS' || rawPhase === 'CRITIQUE' || rawPhase === 'SYNTHESIS' || rawPhase === 'COMPLETED')
      ? rawPhase
      : 'PROPOSALS';
    update(upsertCouncil(model, {
      councilId,
      state: 'RUNNING',
      phase,
      updatedAtMs: typeof payload.updatedAtMs === 'number' ? payload.updatedAtMs : event.emittedAtMs
    }));
    return;
  }
  if (event.kind === 'council.completed') {
    const councilId = typeof payload.councilId === 'string' ? payload.councilId : '';
    if (!councilId) return;
    const rawExperts = Array.isArray(payload.experts) ? payload.experts : undefined;
    const experts = rawExperts
      ? rawExperts
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .map((item) => ({
            id: typeof item.id === 'string' ? item.id : 'expert',
            name: typeof item.name === 'string' ? item.name : '专家',
            role: typeof item.role === 'string' ? item.role : 'Expert',
            ...(typeof item.model === 'string' ? { model: item.model } : {}),
            ...(typeof item.status === 'string' ? { status: item.status } : {}),
            ...(typeof item.roundsParticipated === 'number' ? { roundsParticipated: item.roundsParticipated } : {}),
            ...(typeof item.totalTokens === 'number' ? { totalTokens: item.totalTokens } : {})
          }))
      : undefined;
    const rawOutcome = typeof payload.outcome === 'string' ? payload.outcome.toUpperCase() : undefined;
    const outcome = (rawOutcome === 'CONSENSUS' || rawOutcome === 'RECOMMEND_WITH_CAVEATS' || rawOutcome === 'SPLIT_NEEDS_VERIFICATION' || rawOutcome === 'ABSTAIN')
      ? rawOutcome
      : undefined;
    const rawConf = typeof payload.confidence === 'string' ? payload.confidence.toUpperCase() : undefined;
    const confidence = (rawConf === 'HIGH' || rawConf === 'MEDIUM' || rawConf === 'LOW') ? rawConf : undefined;
    update(upsertCouncil(model, {
      councilId,
      ...(typeof payload.topic === 'string' && payload.topic ? { topic: payload.topic } : {}),
      ...(typeof payload.preset === 'string' && payload.preset ? { preset: payload.preset } : {}),
      ...(typeof payload.presetLabel === 'string' && payload.presetLabel ? { presetLabel: payload.presetLabel } : {}),
      state: 'COMPLETED',
      phase: 'COMPLETED',
      ...(typeof payload.roundsCompleted === 'number' ? { roundsCompleted: payload.roundsCompleted } : {}),
      ...(outcome ? { outcome } : {}),
      ...(confidence ? { confidence } : {}),
      ...(typeof payload.verdictPreview === 'string' ? { verdictPreview: payload.verdictPreview } : {}),
      ...(typeof payload.chairModel === 'string' ? { chairModel: payload.chairModel } : {}),
      ...(typeof payload.expertCount === 'number' ? { expertCount: payload.expertCount } : {}),
      ...(typeof payload.succeededCount === 'number' ? { succeededCount: payload.succeededCount } : {}),
      ...(typeof payload.failedCount === 'number' ? { failedCount: payload.failedCount } : {}),
      ...(Array.isArray(payload.distinctModels) ? { distinctModels: payload.distinctModels.filter((m): m is string => typeof m === 'string') } : {}),
      ...(typeof payload.isMultiModel === 'boolean' ? { isMultiModel: payload.isMultiModel } : {}),
      ...(typeof payload.consensusCount === 'number' ? { consensusCount: payload.consensusCount } : {}),
      ...(typeof payload.disagreementCount === 'number' ? { disagreementCount: payload.disagreementCount } : {}),
      ...(typeof payload.totalTokens === 'number' ? { totalTokens: payload.totalTokens } : {}),
      ...(typeof payload.durationMs === 'number' ? { durationMs: payload.durationMs } : {}),
      ...(experts ? { experts } : {}),
      updatedAtMs: typeof payload.updatedAtMs === 'number' ? payload.updatedAtMs : event.emittedAtMs
    }));
    return;
  }
  if (event.kind === 'approval.requested') {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    if (!requestId) return;
    const scopeValue = payload.scope && typeof payload.scope === 'object' && !Array.isArray(payload.scope)
      ? payload.scope as Record<string, unknown>
      : undefined;
    const scope = scopeValue
      ? {
          ...(typeof scopeValue.capability === 'string' ? { capability: scopeValue.capability } : {}),
          ...(typeof scopeValue.snapshotDigest === 'string' ? { snapshotDigest: scopeValue.snapshotDigest } : {})
        }
      : undefined;
    const risk = payload.risk === 'LOW' || payload.risk === 'MEDIUM' || payload.risk === 'HIGH'
      ? payload.risk
      : undefined;
    const capability = typeof payload.capability === 'string' ? payload.capability : 'unknown';
    update(upsertApproval(model, {
      requestId,
      capability,
      requestDigest: typeof payload.requestDigest === 'string' ? payload.requestDigest : '',
      ...(typeof payload.subagentId === 'string' ? { subagentId: payload.subagentId } : {}),
      ...(typeof payload.subagentName === 'string' ? { subagentName: payload.subagentName } : {}),
      ...(typeof payload.worktreeBranch === 'string' ? { worktreeBranch: payload.worktreeBranch } : {}),
      ...(typeof payload.intentId === 'string' ? { intentId: payload.intentId } : {}),
      ...(typeof payload.approvalId === 'string' ? { approvalId: payload.approvalId } : {}),
      ...(risk ? { risk } : {}),
      ...(scope ? { scope } : {}),
      ...(typeof payload.policyVersion === 'string' ? { policyVersion: payload.policyVersion } : {}),
      ...(typeof payload.approvalExpiresAt === 'number' ? { approvalExpiresAt: payload.approvalExpiresAt } : {}),
      ...(typeof payload.command === 'string' ? { command: payload.command } : {}),
      ...(typeof payload.path === 'string' ? { path: payload.path } : {}),
      ...(typeof payload.cwd === 'string' ? { cwd: payload.cwd } : {}),
      ...(typeof payload.host === 'string' ? { host: payload.host } : {}),
      ...(typeof payload.port === 'number' ? { port: payload.port } : {}),
      ...(typeof payload.scheme === 'string' ? { scheme: payload.scheme } : {}),
      ...(typeof payload.method === 'string' ? { method: payload.method } : {}),
      ...(typeof payload.connectorId === 'string' ? { connectorId: payload.connectorId } : {}),
      ...(typeof payload.connectorType === 'string' ? { connectorType: payload.connectorType } : {}),
      ...(typeof payload.connectorTool === 'string' ? { connectorTool: payload.connectorTool } : {}),
      ...(typeof payload.cellOpIndex === 'number' ? { cellOpIndex: payload.cellOpIndex } : {}),
      ...(typeof payload.fingerprint === 'string' ? { fingerprint: payload.fingerprint } : {}),
      ...(typeof payload.codePreview === 'string' ? { codePreview: payload.codePreview } : {}),
      ...(Array.isArray(payload.reasonCodes) ? { reasonCodes: payload.reasonCodes.filter((c) => typeof c === 'string' && c.trim()).slice(0, 16) } : {}),
      ...(payload.reviewKind === 'DANGER' || payload.reviewKind === 'REVIEW' || payload.reviewKind === 'UNKNOWN' ? { reviewKind: payload.reviewKind } : {}),
      ...(typeof payload.filePreview === 'string' ? { filePreview: payload.filePreview.slice(0, 16384) } : {}),
      ...(payload.filePreviewKind === 'DIFF' || payload.filePreviewKind === 'CONTENT' ? { filePreviewKind: payload.filePreviewKind } : {}),
      ...(payload.filePreviewTruncated === true || (typeof payload.filePreview === 'string' && payload.filePreview.length > 16384) ? { filePreviewTruncated: true } : {}),
      ...(typeof payload.contentBytes === 'number' && Number.isFinite(payload.contentBytes) && payload.contentBytes >= 0 ? { contentBytes: payload.contentBytes } : {}),
      ...(typeof payload.networkUrl === 'string' ? { networkUrl: payload.networkUrl.slice(0, 2048) } : {}),
      ...(typeof payload.networkPreview === 'string' ? { networkPreview: payload.networkPreview.slice(0, 16384) } : {}),
      ...(payload.networkPreviewTruncated === true || (typeof payload.networkPreview === 'string' && payload.networkPreview.length > 16384) ? { networkPreviewTruncated: true } : {}),
      ...(typeof payload.commandPreview === 'string' ? { commandPreview: payload.commandPreview } : {}),
      ...(payload.commandPreviewTruncated === true ? { commandPreviewTruncated: true } : {}),
      ...(payload.canAlwaysAllow === true ? { canAlwaysAllow: true } : {}),
      ...(payload.canAllowForTask === true ? { canAllowForTask: true } : {}),
      ...(typeof payload.toolName === 'string' ? { toolName: payload.toolName } : {}),
      ...(typeof payload.warning === 'string' ? { warning: payload.warning } : {}),
      ...(typeof payload.sandbox === 'string' ? { sandbox: payload.sandbox } : {}),
      state: 'REQUESTED',
      createdAtMs: event.emittedAtMs
    }));
    const approvalToolName = typeof payload.toolName === 'string' && payload.toolName.trim() ? payload.toolName.trim() : capability;
    const approvalNetworkUrl = formatApprovalNetworkUrl({
      host: typeof payload.host === 'string' ? payload.host : undefined,
      port: typeof payload.port === 'number' ? payload.port : undefined,
      scheme: typeof payload.scheme === 'string' ? payload.scheme : undefined,
      path: typeof payload.path === 'string' ? payload.path : undefined,
      networkUrl: typeof payload.networkUrl === 'string' ? payload.networkUrl : undefined
    });
    const approvalNetworkTarget = approvalNetworkUrl
      ? `${typeof payload.method === 'string' && payload.method.trim() ? payload.method.trim().toUpperCase() : 'GET'} ${approvalNetworkUrl}`
      : '';
    const approvalTargetSummary = approvalNetworkTarget
      || (typeof payload.command === 'string' && payload.command.trim() ? payload.command.trim() : '')
      || (typeof payload.path === 'string' && payload.path.trim() ? payload.path.trim() : '');
    const pendingTool = [...model.timeline].reverse().find((item) => item.runId === event.runId
      && (item.status === 'PENDING' || item.status === 'STREAMING')
      && (item.toolName === approvalToolName
        || item.toolName === capability
        || (capability === 'network.request' && isNetworkToolName(item.toolName))));
    if (pendingTool && model.approvals.some((approval) => approval.requestId === requestId && approval.state === 'REQUESTED')) {
      update(replaceTimelineItem(model, pendingTool.itemId, {
        awaitingApproval: true,
        ...(!pendingTool.networkTarget && approvalNetworkTarget ? { networkTarget: approvalNetworkTarget } : {})
      }));
    }
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      kind: 'STATUS',
      title: '等待审批',
      body: `${toolDisplayLabel(approvalToolName)} 请求授权${approvalTargetSummary ? ` · ${approvalTargetSummary}` : ''}`,
      status: 'PENDING',
      createdAtMs: event.emittedAtMs
    }));
    // Only notify when the projected model actually holds this request as
    // pending: a re-emitted or already-resolved request must not re-notify.
    const currentApproval = model.approvals.find((item) => item.requestId === requestId);
    if (currentApproval?.state === 'REQUESTED'
      && (currentApproval.approvalExpiresAt === undefined || currentApproval.approvalExpiresAt > hostClock.now())) {
      const notice = desktopNoticePolicy.approvalRequested(event.runId, requestId);
      if (notice) sendDesktopNotice(notice);
    }
    void refreshExecutionState();
    return;
  }
  if (event.kind === 'approval.resolved') {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    if (requestId) pendingApprovalResolutions.delete(requestId);
    const current = model.approvals.find((approval) => approval.requestId === requestId);
    if (current) {
      const state = approvalStateFromResolved(payload.state, current.state);
      update(upsertApproval(model, {
        ...current,
        state,
        ...(typeof payload.alwaysAllowSaved === 'boolean' ? { alwaysAllowSaved: payload.alwaysAllowSaved } : {}),
        ...(typeof payload.taskAllowGranted === 'boolean' ? { taskAllowGranted: payload.taskAllowGranted } : {}),
        ...(typeof payload.intentId === 'string' ? { intentId: payload.intentId } : {}),
        ...(typeof payload.approvalId === 'string' ? { approvalId: payload.approvalId } : {})
      }));
    }
    void refreshExecutionState();
    return;
  }
  if (event.kind === 'lease.issued') {
    const intentId = typeof payload.intentId === 'string' ? payload.intentId : '';
    const current = model.approvals.find((approval) => approval.intentId === intentId);
    if (current) {
      update(upsertApproval(model, {
        ...current,
        state: 'APPROVED',
        leaseState: 'ISSUED',
        ...(typeof payload.leaseId === 'string' ? { leaseId: payload.leaseId } : {}),
        ...(typeof payload.expiresAt === 'number' ? { leaseExpiresAt: payload.expiresAt } : {}),
        ...(typeof payload.policyVersion === 'string' ? { policyVersion: payload.policyVersion } : {})
      }));
    }
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      kind: 'STATUS',
      title: 'PolicyLease 已签发',
      body: `${toolDisplayLabel(typeof payload.capability === 'string' ? payload.capability : '受控操作')} · 仅本次`,
      status: 'COMPLETE'
    }));
    void refreshExecutionState();
    return;
  }
  if (event.kind === 'approval.expired') {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    if (requestId) pendingApprovalResolutions.delete(requestId);
    const current = model.approvals.find((approval) => approval.requestId === requestId);
    if (current) update(upsertApproval(model, { ...current, state: 'EXPIRED' }));
    void refreshExecutionState();
    return;
  }
  if (event.kind === 'recovery.degraded') {
    const skipped = typeof payload.skippedInvalidCount === 'number' && Number.isFinite(payload.skippedInvalidCount)
      ? Math.max(0, Math.floor(payload.skippedInvalidCount)) : 0;
    const truncated = typeof payload.truncatedFileCount === 'number' && Number.isFinite(payload.truncatedFileCount)
      ? Math.max(0, Math.floor(payload.truncatedFileCount)) : 0;
    const restored = typeof payload.restoredCount === 'number' && Number.isFinite(payload.restoredCount)
      ? Math.max(0, Math.floor(payload.restoredCount)) : 0;
    const code = typeof payload.code === 'string' && payload.code ? payload.code : 'RECOVERY_FILE_EVIDENCE_INVALID';
    const forced = payload.forced === true;
    const parts = [
      forced ? '已启用降级强制续跑' : '恢复证据已自动降级',
      skipped > 0 ? `已跳过 ${skipped} 条异常/失败写入记录` : '',
      truncated > 0 ? `已截断 ${truncated} 条超限写入记录` : '',
      restored > 0 ? `保留 ${restored} 条已校验文件记录` : '基于当前工作区状态继续',
      `原因：${code}`
    ].filter(Boolean);
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      kind: 'STATUS',
      title: forced ? '恢复已强制降级继续' : '恢复证据已降级',
      body: parts.join(' · '),
      status: 'COMPLETE',
      runId: event.runId,
      createdAtMs: event.emittedAtMs
    }));
    return;
  }
  if (event.kind === 'run.completed') {
    const completedThreadId = runThreadIds.get(event.runId) ?? currentRunThreadId;
    if (completedThreadId && recoveryEvidenceConflictThreadId === completedThreadId) {
      recoveryEvidenceConflictThreadId = undefined;
    }
    model = flushRunInlineThinkStates(model, event.runId, event.emittedAtMs);
    model = completeAllStreamingThinking(model, event.runId, event.emittedAtMs);
    // A provider may finish without emitting any text deltas (for example a
    // non-streaming gateway fallback).  Do not create an empty timeline row;
    // runCordisTask will project the returned text once the final response is
    // available.  When a stream exists, this only flips its status to complete.
    update(setCellsSession(completeStreamingResponses(model, event.runId), undefined));
    const notice = desktopNoticePolicy.runFinished(event.runId, false, noticeTaskTitle(event.runId));
    if (notice) sendDesktopNotice(notice);
    return;
  }
  if (event.kind === 'run.paused') {
    for (const key of [...inlineThinkStates.keys()]) {
      if (key.startsWith(`${event.runId}:`)) inlineThinkStates.delete(key);
    }
    model = completeAllStreamingThinking(model, event.runId, event.emittedAtMs);
    model = completeStreamingResponses(model, event.runId);
    update(setCellsSession(appendTimelineItem(
      applyClarificationClear(
        cancelPendingApprovals(setRunState(appendVerificationChecks(model, payload.checks, event.runId), 'PAUSED')),
        event.runId,
        'CLOSED'
      ),
      { kind: 'STATUS', title: '任务已暂停', status: 'PENDING', runId: event.runId, createdAtMs: event.emittedAtMs, ...runtimeFailureItem(event) }
    ), undefined));
    return;
  }
  if (event.kind === 'run.failed') {
    for (const key of [...inlineThinkStates.keys()]) {
      if (key.startsWith(`${event.runId}:`)) inlineThinkStates.delete(key);
    }
    model = completeAllStreamingThinking(model, event.runId, event.emittedAtMs);
    model = completeStreamingResponses(model, event.runId);
    runtimeFailureEvents.add(event.runId);
    logRuntimeFailure(event, 'run.failed');
    const failureCode = typeof payload.errorCode === 'string'
      ? payload.errorCode
      : typeof payload.code === 'string' ? payload.code : '';
    if (failureCode.startsWith('RECOVERY_WORKSPACE_CHANGED')
      || (typeof payload.error === 'string' && payload.error.includes('RECOVERY_WORKSPACE_CHANGED'))) {
      recoveryWorkspaceConflictThreadId = runThreadIds.get(event.runId) ?? currentRunThreadId;
    }
    if (extractRecoveryEvidenceFailureCode(payload)) {
      recoveryEvidenceConflictThreadId = runThreadIds.get(event.runId) ?? currentRunThreadId;
    }
    const notice = routeFailureNotice(event.runId, payload);
    routeFailure = notice ? { ...notice, threadId: routeFailureThread(runThreadIds, event.runId) } : undefined;
    pendingApprovalResolutions.clear();
    // A killed runtime may flush a buffered failure event after the user
    // cancellation has already been acknowledged. Preserve the user's
    // terminal cancellation state instead of regressing it to FAILED.
    if ((model.activeRun?.state as string | undefined) === 'CANCELLED') {
      const cleared = applyClarificationClear(model, event.runId, 'CANCELLED');
      if (cleared !== model) update(cleared);
      return;
    }
    if (isUncertainSideEffectFailure(payload)) {
      pendingUncertainRecovery = {
        runtimeRunId: event.runId,
        threadId: runThreadIds.get(event.runId) ?? currentRunThreadId
      };
    }
    update(setCellsSession(appendTimelineItem(
      applyClarificationClear(
        cancelPendingApprovals(setRunState(appendVerificationChecks(model, payload.checks, event.runId), 'FAILED')),
        event.runId,
        'CLOSED'
      ),
      { kind: 'ERROR', title: 'Cordis runtime', status: 'ERROR', runId: event.runId, ...runtimeFailureItem(event) }
    ), undefined));
    const failureNotice = desktopNoticePolicy.runFinished(event.runId, true, noticeTaskTitle(event.runId));
    if (failureNotice) sendDesktopNotice(failureNotice);
    return;
  }
  if (event.kind === 'action_intent.created') {
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      kind: 'STATUS',
      title: 'ActionIntent',
      body: `${toolDisplayLabel(typeof payload.capability === 'string' ? payload.capability : '受控操作')} 已进入审批状态`,
      status: 'COMPLETE'
    }));
    return;
  }
  if (event.kind === 'lease.claimed' || event.kind === 'lease.consumed' || event.kind === 'lease.failed') {
    const current = model.approvals.find((approval) =>
      (typeof payload.leaseId === 'string' && approval.leaseId === payload.leaseId)
      || (typeof payload.intentId === 'string' && approval.intentId === payload.intentId));
    if (current) {
      update(upsertApproval(model, {
        ...current,
        leaseState: event.kind === 'lease.failed' ? 'FAILED' : event.kind === 'lease.consumed' ? 'CONSUMED' : 'CLAIMED',
        ...(typeof payload.ok === 'boolean' ? { executionOk: payload.ok } : {})
      }));
    }
    const labels: Record<string, string> = {
      'lease.failed': 'PolicyLease 执行结果不确定',
      'lease.claimed': 'PolicyLease 已领取',
      'lease.consumed': 'PolicyLease 已消费'
    };
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      kind: 'STATUS',
      title: labels[event.kind],
      body: `${toolDisplayLabel(typeof payload.capability === 'string' ? payload.capability : '受控操作')}${payload.ok === false ? ' · 失败' : ''}`,
      status: event.kind === 'lease.failed' || payload.ok === false ? 'ERROR' : 'COMPLETE',
      ...(event.kind === 'lease.failed' ? { evidenceKind: 'conversation-notice' } : {})
    }));
    return;
  }
  if (event.kind === 'model.route_resolved') {
    const visionNote = typeof payload.visionModel === 'string' && payload.visionModel.trim()
      ? ` · 视觉模型 ${payload.visionModel.trim()}`
      : '';
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      kind: 'STATUS',
      title: '模型路由',
      body: `已连接 ${typeof payload.provider === 'string' ? payload.provider : '默认服务'} · ${typeof payload.model === 'string' ? payload.model : '未指定模型'}${visionNote}`,
      status: 'COMPLETE'
    }));
    return;
  }
  if (event.kind === 'model.vision_switched') {
    const copy = formatVisionSwitchEventText(payload);
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      kind: 'STATUS',
      title: copy.title,
      body: copy.body,
      status: 'COMPLETE'
    }));
    return;
  }
  if (event.kind === 'model.vision_restored') {
    const copy = formatVisionRestoreEventText(payload);
    update(appendTimelineItem(model, {
      itemId: `runtime-${eventKey}`,
      kind: 'STATUS',
      title: copy.title,
      body: copy.body,
      status: copy.isError ? 'ERROR' : 'COMPLETE'
    }));
    return;
  }
  if (event.kind === 'kernel.cells_ready' || event.kind === 'kernel.cells_unavailable') {
    const session = projectCellsSession({
      source: typeof payload.source === 'string' ? payload.source : undefined,
      reason: typeof payload.reason === 'string' ? payload.reason : undefined,
      sandboxAvailable: typeof payload.sandboxAvailable === 'boolean' ? payload.sandboxAvailable : undefined,
      available: event.kind === 'kernel.cells_ready'
    });
    if (session) update(setCellsSession(model, session));
    return;
  }
  if (event.kind === 'kernel.cell_op') {
    const cellItemId = typeof payload.itemId === 'string' && payload.itemId ? payload.itemId : '';
    const row = payload.row && typeof payload.row === 'object' && !Array.isArray(payload.row)
      ? payload.row as CellExecRow
      : undefined;
    if (!cellItemId || !row || typeof row.epoch !== 'string' || typeof row.toolCallId !== 'string') return;
    const warning = typeof payload.warning === 'string' ? payload.warning : undefined;
    const sandbox = typeof payload.sandbox === 'string' ? payload.sandbox : undefined;
    const existing = model.timeline.find((item) => item.itemId === cellItemId);
    const rows = mergeCellOpRow(existing, row);
    const item: TimelineItem = {
      itemId: cellItemId,
      runId: event.runId,
      eventId: event.eventId,
      eventSequence: event.sequence,
      kind: 'STATUS',
      title: existing?.title ?? CELLS_RUNNING_LABEL,
      body: existing?.body ?? CELLS_RUNNING_LABEL,
      status: existing?.status ?? 'STREAMING',
      createdAtMs: existing?.createdAtMs ?? (Number.isFinite(event.emittedAtMs) ? event.emittedAtMs : Date.now()),
      toolName: 'kernel.exec',
      ...(existing?.warning || warning ? { warning: existing?.warning ?? warning } : {}),
      ...(existing?.sandbox || sandbox ? { sandbox: existing?.sandbox ?? sandbox } : {}),
      ...(existing?.journalPath ? { journalPath: existing.journalPath } : {}),
      ...(existing?.cellState ? { cellState: existing.cellState } : {}),
      ...(existing?.truncated ? { truncated: existing.truncated } : {}),
      rows
    };
    update(existing ? replaceTimelineItem(model, cellItemId, item) : appendTimelineItem(model, item));
    ensureCellOpTimer();
    return;
  }
  if (event.kind === 'kernel.cell_output' || event.kind === 'kernel.cell_status' || event.kind === 'kernel.cell_reset' || event.kind === 'kernel.journal_unknown') {
    const cellItemId = typeof payload.itemId === 'string' && payload.itemId ? payload.itemId : `runtime-${eventKey}`;
    const warning = typeof payload.warning === 'string' ? payload.warning : undefined;
    const sandbox = typeof payload.sandbox === 'string' ? payload.sandbox : undefined;
    const journalPath = typeof payload.journalPath === 'string' ? payload.journalPath : undefined;
    const existing = model.timeline.find((item) => item.itemId === cellItemId);
    const chunk = typeof payload.chunk === 'string' ? payload.chunk : '';
    const reset = event.kind === 'kernel.cell_reset';
    const unknown = event.kind === 'kernel.journal_unknown';
    const started = event.kind === 'kernel.cell_status';
    const title = reset ? CELLS_RESET_TITLE
      : unknown ? (typeof payload.title === 'string' ? payload.title : CELLS_UNKNOWN_TITLE)
      : started ? (typeof payload.label === 'string' ? payload.label : CELLS_RUNNING_LABEL)
      : CELLS_RUNNING_LABEL;
    const body = event.kind === 'kernel.cell_output'
      ? `${existing?.body ?? ''}${chunk}`.slice(-8000)
      : title;
    const item: TimelineItem = {
      itemId: cellItemId,
      runId: event.runId,
      eventId: event.eventId,
      eventSequence: event.sequence,
      kind: 'STATUS',
      title,
      body,
      status: unknown || reset ? 'ERROR' : event.kind === 'kernel.cell_output' || started ? 'STREAMING' : 'COMPLETE',
      createdAtMs: Number.isFinite(event.emittedAtMs) ? event.emittedAtMs : Date.now(),
      toolName: 'kernel.exec',
      ...(warning ? { warning } : {}),
      ...(sandbox ? { sandbox } : {}),
      ...(journalPath ? { journalPath } : {}),
      ...(started ? { cellState: 'STARTED' as const } : {}),
      ...(unknown ? { cellState: 'UNKNOWN' as const } : {}),
      ...(reset ? { cellState: 'RESET' as const } : {}),
      ...(existing?.rows ? { rows: existing.rows } : {}),
      truncated: body.length >= 8000
    };
    update(existing ? replaceTimelineItem(model, cellItemId, item) : appendTimelineItem(model, item));
    return;
  }
  if (event.kind === 'tool.call_requested' || event.kind === 'tool.result' || event.kind === 'workspace.snapshot') {
    if (event.kind === 'tool.call_requested') {
      model = completeAllStreamingThinking(model, event.runId, event.emittedAtMs);
      model = completeStreamingResponses(model, event.runId);
    }
    if (event.kind === 'tool.call_requested' || event.kind === 'tool.result') {
      const callId = typeof payload.id === 'string' ? payload.id : '';
      if (callId === 'project-executable-build') {
        runExecutionLabels.set(event.runId, '本地直通执行');
      }
      const reportedDurationMs = event.kind === 'tool.result'
        && typeof payload.durationMs === 'number' && Number.isFinite(payload.durationMs) && payload.durationMs >= 0
        ? Math.round(payload.durationMs)
        : undefined;
      noteSessionTool(sessionUsageKeyFor(usageOwnerId), event.kind, callId, event.emittedAtMs, {
        durationMs: reportedDurationMs,
        direct: callId === 'project-executable-build'
      });
      if (event.kind === 'tool.result') touchSessionUsage(usageOwnerId);
      const rawItem = toolEventTimelineItem(event);
      if (!rawItem) return;
      const existing = model.timeline.find((candidate) => candidate.toolCallId === rawItem.toolCallId
        || (rawItem.operationId !== undefined && candidate.operationId === rawItem.operationId && candidate.toolName === rawItem.toolName));
      const item = event.kind === 'tool.result' && rawItem.durationMs === undefined && existing && Number.isFinite(event.emittedAtMs) && event.emittedAtMs >= existing.createdAtMs
        ? { ...rawItem, durationMs: Math.round(event.emittedAtMs - existing.createdAtMs) }
        : rawItem;
      if (event.kind === 'tool.result' && payload.ok === false) logRuntimeFailure(event, 'tool.result');
      update(existing
        ? replaceTimelineItem(model, existing.itemId, item)
        : appendTimelineItem(model, item));
    } else {
      update(appendTimelineItem(model, {
        itemId: `runtime-${eventKey}`,
        eventId: event.eventId,
        eventSequence: event.sequence,
        runId: event.runId,
        kind: 'WORKSPACE',
        title: '工作区快照',
        body: runtimeEventText(event),
        status: 'COMPLETE',
        createdAtMs: event.emittedAtMs
      }));
    }
  }
};

const applyWorkspaceGrant = (grant: WorkspaceGrant, options: { autoRemember?: boolean } = {}): boolean => {
  if (grant.rootPath && options.autoRemember !== false) rememberProject(grant.rootPath);
  const next = setWorkspace(model, grant.rootLabel, '', [], grant.rootPath);
  const reset = next.activeThreadId !== model.activeThreadId
    || (Boolean(model.workspace.rootPath && grant.rootPath && !sameWorkspaceRoot(model.workspace.rootPath, grant.rootPath))
      && !historyView);
  if (reset) {
    historyView = undefined;
    historyRenderSerial++;
    focusedRunId = null;
    localStorage.removeItem('hmcodex.focusedRunId');
    lastSubmitReceipt = undefined;
    transcriptStick = true;
    transcriptScrollTop = 0;
  }
  update(next);
  return reset;
};

const revealThreadProject = (id: string): void => {
  const thread = model.threads.find(item => item.id === id);
  if (!thread) return;
  const projectId = sidebarProjectId(thread);
  expandedProjectIds.add(projectId);
  collapsedProjectIds.delete(projectId);
  projectsSectionCollapsed = false;
  try { localStorage.setItem('hmcodex.projectsSectionCollapsed', 'false'); } catch { /* archive flag is already persisted */ }
};

const changeThreadArchive = (id: string, archived: boolean): void => {
  const thread = model.threads.find(item => item.id === id);
  if (!id || (!thread && !isThreadArchived(id))) return;
  if (archived && threadArchiveBlocked(id)) {
    threadArchiveNotice = { text: '此会话正在运行，请等任务结束后再归档。', error: true };
    render();
    return;
  }
  if (!writeThreadArchive(id, archived)) { render(); return; }
  threadArchiveNotice = archived
    ? { text: '会话已归档，历史内容保留。', undoId: id }
    : { text: '会话已恢复到左侧列表。' };
  if (!archived) revealThreadProject(id);
  if (archived && model.activeThreadId === id) {
    focusedRunId = null;
    localStorage.removeItem('hmcodex.focusedRunId');
    taskActionNotice = '';
    taskExportNotice = undefined;
    resetToNewTask();
    persistNavigation();
  } else render();
};

// Resolve whether a workspace root still belongs to an archived project.
// Matching must cover saved projects with custom IDs, multi-path projects and
// auto-discovered directories, so refreshing the window cannot silently
// re-select an archived project through any of those id shapes.
const archivedProjectIdForRoot = (root?: string | null): string => {
  const target = root?.trim();
  if (!target) return '';
  const saved = projectCatalog.find((project) => projectTargetPaths(project).some((item) => sameWorkspaceRoot(item, target)));
  const id = saved?.id ?? projectIdForPath(target);
  return isProjectArchived(id) ? id : '';
};
// An archived project must stop receiving new tasks silently. An idle window
// drops the current thread focus, the remembered project and the workspace
// selection, falling back to the unbound state. Callers must only invoke this
// while no task is running so an archive can never interrupt a live run.
const detachArchivedProjectSelection = (id: string): void => {
  focusedRunId = null;
  try { localStorage.removeItem('hmcodex.focusedRunId'); } catch { /* storage may be unavailable */ }
  taskActionNotice = '';
  taskExportNotice = undefined;
  if (lastProjectId === id || isProjectArchived(lastProjectId)) {
    try { localStorage.removeItem(LAST_PROJECT_STORAGE_KEY); } catch { /* storage may be unavailable */ }
    lastProjectId = '';
  }
  if (lastNewTaskProjectId === id || isProjectArchived(lastNewTaskProjectId)) {
    persistLastNewTaskProjectId(PROJECTLESS_ID);
  }
  update(clearWorkspace(model));
  resetToNewTask();
  persistNavigation();
};
const changeProjectArchive = (id: string, archived: boolean): void => {
  const known = projectCatalog.find((item) => item.id === id) ?? projectGroups().find((group) => group.id === id);
  if (!id || id === PROJECTLESS_ID || (!known && !isProjectArchived(id))) return;
  if (archived && projectArchiveBlocked(id)) {
    threadArchiveNotice = { text: '此项目正在运行，请等任务结束后再归档。', error: true };
    render();
    return;
  }
  const record: ProjectArchiveRecord | null = archived
    ? { name: known?.name ?? '未命名项目', path: known?.path ?? '', archivedAtMs: Date.now() }
    : null;
  if (!writeProjectArchive(id, record)) { render(); return; }
  threadArchiveNotice = archived
    ? { text: `项目“${known?.name ?? ''}”已归档，配置和会话保留。`, undoProjectId: id }
    : { text: '项目已恢复到左侧列表。' };
  if (archived && lastProjectId === id) {
    try { localStorage.removeItem(LAST_PROJECT_STORAGE_KEY); } catch { /* storage may be unavailable */ }
    lastProjectId = '';
  }
  if (archived && lastNewTaskProjectId === id) {
    persistLastNewTaskProjectId(PROJECTLESS_ID);
  }
  if (archived) {
    expandedProjectIds.delete(id);
    collapsedProjectIds.delete(id);
  } else {
    // Restoring a project must reveal its ordinary sessions immediately:
    // expand the project group and the projects section. Individually
    // archived sessions keep their own archive state, order and config.
    expandedProjectIds.add(id);
    collapsedProjectIds.delete(id);
    projectsSectionCollapsed = false;
    try { localStorage.setItem('hmcodex.projectsSectionCollapsed', 'false'); } catch { /* storage may be unavailable */ }
  }
  if (archived && currentProjectId() === id && !running && !liveTaskRunning()) {
    // Idle windows clear the whole selection so the top bar and composer can
    // no longer keep sending new tasks to the archived project.
    detachArchivedProjectSelection(id);
  } else render();
};
const unarchiveThreadForRun = (id?: string): boolean => {
  if (!id || !isThreadArchived(id)) return true;
  if (!writeThreadArchive(id, false)) { render(); return false; }
  revealThreadProject(id);
  threadArchiveNotice = { text: '会话已自动恢复到列表，正在继续任务。' };
  return true;
};

window.addEventListener('storage', event => {
  if (event.key !== THREAD_ARCHIVE_STORAGE_KEY && event.key !== PROJECT_ARCHIVE_STORAGE_KEY && event.key !== null) return;
  try { threadArchives = readThreadArchives(); projectArchives = readProjectArchives(); threadArchiveNotice = undefined; }
  catch { threadArchiveNotice = { text: '无法读取更新后的归档状态，请检查本地存储。', error: true }; render(); return; }
  // A project archived from another window must stop receiving new tasks
  // here as well. Only an idle window drops its selection; a running task is
  // never interrupted by an archive written in a different window.
  if (event.key === PROJECT_ARCHIVE_STORAGE_KEY || event.key === null) {
    const detached = currentProjectId();
    if (isProjectArchived(detached) && !running && !liveTaskRunning()) detachArchivedProjectSelection(detached);
  }
  render();
});

const resetToNewTask = (workspaceOverride?: { unboundProject: boolean }): void => {
  clearHistoryCaches();
  parkForNewDraft(workspaceOverride);
  requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.focus());
};

const continueProjectPickerAction = async (
  projectId: string,
  options: { persistNewTaskPreference?: boolean } = {}
): Promise<void> => {
  if (projectPickerBusy || (workspaceChanging && !sessionWorkspaceSyncInFlight)) return;
  const mode = projectPickerMode;
  const threadId = projectPickerThreadId;
  const isNewTask = mode === 'new-task' || mode === 'draft-project';
  // Opening another thread can wait. A new task must still ask for a project
  // while the current one is running, and only park that invocation after the choice.
  if (!isNewTask && (running || liveTaskRunning())) return;
  if (isNewTask && (running || liveTaskRunning())) resetToNewTask();
  const savedProject = projectId === PROJECTLESS_ID ? undefined : projectCatalog.find((item) => item.id === projectId);
  const discoveredProject = projectId === PROJECTLESS_ID ? undefined : projectGroups().find((item) => item.id === projectId && item.path);
  const projectPath = savedProject?.path ?? discoveredProject?.path;
  const preserveCurrentDraft = mode === 'draft-project' && sessionIsUnlaunchedDraft(sessionController.selected());
  if (isNewTask && !preserveCurrentDraft) {
    // Park a non-pristine session before changing workspace state so a finished
    // or failed session keeps its own timeline and workspace root intact.
    const selected = sessionController.selected();
    if (selected && !sessionIsPristineDraft(selected)) {
      const previousComposer = app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
      selected.promptDraft = previousComposer?.value ?? selected.promptDraft;
      Object.assign(selected, captureScopedState());
      if (previousComposer) previousComposer.value = '';
      const clean: HarnessReadModel = setCellsSession({
        ...model,
        activeRun: undefined,
        activeThreadId: undefined,
        resumeThreadId: undefined,
        timeline: [],
        subAgents: [],
        councils: [],
        approvals: [],
        decisions: [],
        continuousVerification: [],
        processVerification: undefined,
        composer: { ...model.composer, enabled: true }
      }, undefined);
      const draft = sessionController.ensureDraftSession(projectId === PROJECTLESS_ID ? '' : (projectPath ?? ''), {
        model: clean,
        unboundProject: projectId === PROJECTLESS_ID,
      });
      sessionController.pruneIdleDrafts(draft.clientSessionId);
      installScopedState(draft);
      syncSelectedSession();
    }
  }
  if (sessionWorkspaceSyncInFlight) {
    sessionWorkspaceSyncSeq += 1;
    sessionWorkspaceSyncInFlight = false;
  }
  projectPickerBusy = true;
  render();
  workspaceChanging = true;
  let switched = false;
  try {
    await workspaceReady;
    if (projectPath) {
      const alreadyBound = Boolean(
        model.workspace.granted
        && !model.workspace.stale
        && model.workspace.rootPath
        && sameWorkspaceRoot(model.workspace.rootPath, projectPath)
      );
      if (alreadyBound) {
        rememberProject(projectPath, savedProject?.name);
      } else {
        const grant = await desktopBridge.setWorkspace(projectPath);
        applyWorkspaceGrant(grant);
        const entries = await desktopBridge.listWorkspace('');
        update(setWorkspace(model, grant.rootLabel, '', entries, grant.rootPath));
      }
    } else {
      update(clearWorkspace(model));
    }
    switched = true;
  } catch (error) {
    model = appendErrorTimelineItem(model, '项目切换', `无法打开项目：${compactError(error)}`);
  } finally {
    workspaceChanging = false;
    projectPickerBusy = false;
    projectPickerVisible = false;
  }
  if (!switched) {
    render();
    return;
  }
  if (isNewTask) {
    if (options.persistNewTaskPreference !== false) {
      if (projectId === PROJECTLESS_ID) {
        persistLastNewTaskProjectId(PROJECTLESS_ID);
      } else {
        const boundProjectId = savedProject?.id
          ?? (projectPath ? catalogProjectForPath(projectPath)?.id : undefined)
          ?? projectId;
        persistLastNewTaskProjectId(boundProjectId);
      }
    }
    const selectedNow = sessionController.selected();
    if (selectedNow) {
      selectedNow.unboundProject = projectId === PROJECTLESS_ID;
      selectedNow.workspacePath = projectId === PROJECTLESS_ID ? '' : (model.workspace.rootPath ?? projectPath ?? '');
    }
    if (preserveCurrentDraft) {
      clearHistoryCaches();
      const composer = app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
      if (selectedNow && composer) selectedNow.promptDraft = composer.value;
      syncSelectedSession();
      render();
      flushContextPanelImmediate();
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.focus());
    } else {
      resetToNewTask({ unboundProject: projectId === PROJECTLESS_ID });
    }
  } else if (threadId) await selectThread(threadId);
  else render();
};

const ensureThreadWorkspace = async (thread: HarnessReadModel['threads'][number]): Promise<boolean> => {
  const threadPath = thread.cwd?.trim();
  const currentRoot = model.workspace.rootPath?.trim();
  if (!threadPath || projectlessThreadIds.has(thread.id) || sidebarProjectId(thread) === PROJECTLESS_ID) {
    if (!currentRoot) return true;
    projectPickerMode = 'select-thread';
    projectPickerThreadId = thread.id;
    await continueProjectPickerAction(PROJECTLESS_ID);
    return false;
  }
  if (currentRoot && sameWorkspaceRoot(currentRoot, threadPath)) return true;
  const known = projectForThread(thread);
  if (!known && !projectlessThreadIds.has(thread.id) && !isEphemeralWorkspaceRoot(threadPath)) rememberProject(threadPath);
  // A project can contain multiple target paths. Looking it up by a target's
  // derived ID can miss the saved project and recursively select this thread
  // with no workspace. Bind the exact thread directory instead. A removed
  // task worktree falls back to the main checkout it was created from.
  workspaceChanging = true;
  try {
    let grant;
    try {
      grant = await desktopBridge.setWorkspace(threadPath);
    } catch (error) {
      const fallback = mainCheckoutForTaskWorktree(threadPath);
      if (!fallback) throw error;
      grant = await desktopBridge.setWorkspace(fallback);
    }
    if (historyView?.threadId === thread.id && model.activeThreadId === thread.id) {
      // Reconcile the selected history's directory without treating it as a
      // manual project change, which would discard the history being loaded.
      const next = setWorkspace(model, grant.rootLabel, '', [], grant.rootPath);
      update({ ...next, activeThreadId: model.activeThreadId, resumeThreadId: model.resumeThreadId,
        timeline: model.timeline, composer: model.composer });
    }
    return true;
  } catch (error) {
    update(appendErrorTimelineItem(model, '会话工作区', compactError(error)));
    return false;
  } finally {
    workspaceChanging = false;
    scheduleRender();
  }
};

const openWorkspace = async (): Promise<boolean> => {
  if (running || liveTaskRunning() || workspaceChanging) return false;
  workspaceChanging = true;
  navigationTouched = true;
  render();
  let opened = false;
  try {
    await workspaceReady;
    const grant = await desktopBridge.chooseWorkspace();
    const reset = applyWorkspaceGrant(grant, { autoRemember: false });
    if (grant.rootPath) {
      const saved = rememberProject(grant.rootPath, undefined, { explicit: true });
      if (saved) persistLastNewTaskProjectId(saved.id);
    }
    update(appendTimelineItem(model, {
      kind: 'WORKSPACE',
      title: reset ? '工作区已切换' : '工作区授权',
      body: `已授权工作区 ${grant.rootPath ?? grant.rootLabel}${reset ? '。下次发送将在此目录创建新会话，原会话保留在历史列表中。' : ''}`,
      status: 'COMPLETE'
    }));
    const entries = await desktopBridge.listWorkspace('');
    update(setWorkspace(model, grant.rootLabel, '', entries, grant.rootPath));
    const selectedNow = sessionController.selected();
    if (selectedNow && (reset || sessionIsUnlaunchedDraft(selectedNow)) && grant.rootPath) {
      selectedNow.unboundProject = false;
      selectedNow.workspacePath = grant.rootPath;
    }
    opened = true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('cancelled')) return false;
    update(appendErrorTimelineItem(model, '工作区', `无法打开工作区：${compactError(error)}`));
  } finally {
    workspaceChanging = false;
    render();
  }
  return opened;
};

const showProjectNameDialog = (followUp?: { mode: 'new-task' | 'draft-project' | 'select-thread'; threadId: string }): void => {
  const path = model.workspace.rootPath?.trim();
  if (!path) return;
  const existing = projectCatalog.find((project) => sameWorkspaceRoot(project.path, path));
  projectNameError = '';
  projectNameDialog = {
    path,
    suggestedName: projectNameForPath(path),
    draftName: existing?.name || projectNameForPath(path),
    followUp
  };
  render();
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLInputElement>('[data-role="project-name"]');
    input?.focus();
    input?.select();
  });
};

const finishProjectNameDialog = (name: string): void => {
  const flow = projectNameDialog;
  if (!flow) return;
  const cleanName = name.trim();
  if (!cleanName) {
    projectNameError = '请输入项目名称，或选择“使用文件夹名”。';
    render();
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('[data-role="project-name"]')?.focus());
    return;
  }
  const saved = rememberProject(flow.path, cleanName, { explicit: true });
  if (saved) persistLastNewTaskProjectId(saved.id);
  projectNameDialog = undefined;
  projectNameError = '';
  const followUp = flow.followUp;
  if (followUp?.mode === 'draft-project' || followUp?.mode === 'new-task') {
    const selectedNow = sessionController.selected();
    const keepDraft = followUp.mode === 'draft-project' && sessionIsUnlaunchedDraft(selectedNow);
    if (selectedNow) {
      selectedNow.unboundProject = false;
      selectedNow.workspacePath = saved?.path ?? flow.path;
    }
    if (keepDraft) {
      clearHistoryCaches();
      const composer = app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
      if (selectedNow && composer) selectedNow.promptDraft = composer.value;
      syncSelectedSession();
      render();
      flushContextPanelImmediate();
      requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.focus());
    } else {
      resetToNewTask();
    }
  } else if (followUp?.mode === 'select-thread') void selectThread(followUp.threadId);
  else render();
};

const beginProjectEdit = (projectId: string): void => {
  let project = projectCatalog.find((item) => item.id === projectId);
  // Threads can arrive before their directory has been explicitly saved as
  // a project. Promote that discovered group when its action is requested so
  // the right-side button has a real target instead of silently doing nothing.
  if (!project) {
    const discovered = projectGroups().find((group) => group.id === projectId && group.discovered);
    if (discovered?.path) project = rememberProject(discovered.path, discovered.name, { explicit: true });
  }
  if (!project) return;
  projectEditDialog = { projectId, draftName: project.name, paths: projectTargetPaths(project), busy: false };
  render();
  requestAnimationFrame(() => {
    const input = document.querySelector<HTMLInputElement>('[data-role="project-edit-name"]');
    input?.focus();
    input?.select();
  });
};

const saveProjectEdit = (): void => {
  const flow = projectEditDialog;
  if (!flow) return;
  const name = flow.draftName.trim();
  if (!name) {
    projectEditDialog = { ...flow, error: '请输入项目名称。' };
    render();
    return;
  }
  const paths = deduplicateWorkspaceRoots(flow.paths);
  if (!paths.length) {
    projectEditDialog = { ...flow, error: '项目至少需要一个源文件夹。' };
    render();
    return;
  }
  projectCatalog = projectCatalog.map((project) => project.id === flow.projectId
    ? { ...project, name, path: paths[0], paths, lastUsedAtMs: Date.now() }
    : project);
  persistProjectCatalog();
  projectEditDialog = undefined;
  render();
};

const addProjectTarget = async (projectId: string): Promise<void> => {
  const flow = projectEditDialog;
  const project = projectCatalog.find((item) => item.id === projectId);
  if (!flow || !project || flow.busy) return;
  const previousRoot = model.workspace.rootPath;
  projectEditDialog = { ...flow, busy: true, error: undefined };
  render();
  try {
    const grant = await desktopBridge.chooseWorkspace();
    const target = grant.rootPath?.trim();
    if (!target) throw new Error('未返回所选文件夹');
    const paths = deduplicateWorkspaceRoots(flow.paths);
    if (paths.some((path) => sameWorkspaceRoot(path, target))) {
      projectEditDialog = { ...projectEditDialog!, busy: false, error: '这个文件夹已经在项目中了。' };
    } else {
      projectEditDialog = { ...projectEditDialog!, busy: false, paths: [...paths, target] };
    }
    if (previousRoot && !sameWorkspaceRoot(previousRoot, target)) await desktopBridge.setWorkspace(previousRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes('cancelled')) projectEditDialog = { ...projectEditDialog!, busy: false, error: `无法添加文件夹：${compactError(error)}` };
    else projectEditDialog = { ...projectEditDialog!, busy: false };
  }
  render();
};

const removeProjectTarget = (projectId: string, index: number): void => {
  if (!projectEditDialog || projectEditDialog.projectId !== projectId || index <= 0 || projectEditDialog.paths.length <= 1) return;
  projectEditDialog = { ...projectEditDialog, paths: projectEditDialog.paths.filter((_, targetIndex) => targetIndex !== index), error: undefined };
  render();
};

const loadDefaultWorkspace = async (): Promise<void> => {
  if (!desktopBridge.isNative() || model.workspace.granted) return;
  try {
    const grant = await desktopBridge.defaultWorkspace();
    if (!grant?.rootPath || isEphemeralWorkspaceRoot(grant.rootPath)) return;
    // A refreshed window must not re-select an archived project just because
    // the backend default workspace (or the remembered last project) still
    // points at it. The project stays archived; the app falls back to the
    // unbound state instead of auto-restoring it.
    const archivedDefault = archivedProjectIdForRoot(grant.rootPath);
    if (archivedDefault) {
      if (lastProjectId === archivedDefault || isProjectArchived(lastProjectId)) {
        try { localStorage.removeItem(LAST_PROJECT_STORAGE_KEY); } catch { /* storage may be unavailable */ }
        lastProjectId = '';
      }
      if (lastNewTaskProjectId === archivedDefault || isProjectArchived(lastNewTaskProjectId)) {
        persistLastNewTaskProjectId(PROJECTLESS_ID);
      }
      update(clearWorkspace(model));
      return;
    }
    // Only auto-bookmark the startup default workspace when the user has zero
    // saved projects yet (and the path is not an ephemeral build/system dir).
    applyWorkspaceGrant(grant, { autoRemember: projectCatalog.length === 0 });
    let next = setWorkspace(model, grant.rootLabel, '', [], grant.rootPath);
    next = appendTimelineItem(next, {
      kind: 'WORKSPACE',
      title: '默认工作区',
      body: `已自动使用 ${grant.rootPath ?? grant.rootLabel} 作为工作区。需要切换目录时可点击“打开项目”。`,
      status: 'COMPLETE'
    });
    update(next);
    // Populate the workspace file explorer in the background so directory I/O
    // never blocks task launch readiness.
    void desktopBridge.listWorkspace('').then((entries) => {
      if (workspaceChanging || model.workspace.rootPath !== grant.rootPath || model.workspace.currentPath) return;
      update(setWorkspace(model, grant.rootLabel, '', entries, grant.rootPath));
    }).catch(() => undefined);
  } catch (error) {
    update(appendErrorTimelineItem(model, '默认工作区', error));
  }
};

const openWorkspaceEntry = async (entry: WorkspaceEntry): Promise<void> => {
  if (workspaceChanging) return;
  const workspace = model.workspace;
  try {
    if (entry.kind === 'DIRECTORY') {
      const entries = await desktopBridge.listWorkspace(entry.relativePath);
      if (workspaceChanging || model.workspace !== workspace) return;
      update(setWorkspace(model, model.workspace.rootLabel, entry.relativePath, entries));
      return;
    }
    const file = await desktopBridge.readWorkspaceFile(entry.relativePath);
    if (workspaceChanging || model.workspace !== workspace) return;
    if (workspaceVideoPreview?.url) {
      URL.revokeObjectURL(workspaceVideoPreview.url);
    }
    workspaceVideoPreview = null;
    if (workspaceImagePreview?.url) {
      URL.revokeObjectURL(workspaceImagePreview.url);
    }
    workspaceImagePreview = null;
    update(setWorkspaceFile(model, file));
    if (desktopBridge.isNative() && PLAYABLE_VIDEO_EXT_RE.test(file.relativePath)) {
      workspaceVideoPreview = { path: file.relativePath, url: '', loading: true };
      render();
      void desktopBridge.readWorkspaceMedia(file.relativePath).then((media) => {
        if (model.workspace.selectedFile?.relativePath !== file.relativePath) return;
        if (media?.base64Data) {
          workspaceVideoPreview = { path: file.relativePath, url: base64ToBlobUrl(media.base64Data, media.mimeType) };
        } else {
          workspaceVideoPreview = { path: file.relativePath, url: '', error: '当前模式不支持内置视频载入，请使用系统播放器打开。' };
        }
        render();
      }).catch((error) => {
        if (model.workspace.selectedFile?.relativePath !== file.relativePath) return;
        workspaceVideoPreview = { path: file.relativePath, url: '', error: compactError(error) };
        render();
      });
    } else if (desktopBridge.isNative() && INLINE_IMAGE_EXT_RE.test(file.relativePath)) {
      workspaceImagePreview = { path: file.relativePath, url: '', loading: true };
      render();
      void desktopBridge.readWorkspaceMedia(file.relativePath).then((media) => {
        if (model.workspace.selectedFile?.relativePath !== file.relativePath) return;
        if (media?.base64Data) {
          workspaceImagePreview = { path: file.relativePath, url: base64ToBlobUrl(media.base64Data, media.mimeType) };
        } else {
          workspaceImagePreview = { path: file.relativePath, url: '', error: '当前模式不支持内置图片载入，请使用系统查看器打开。' };
        }
        render();
      }).catch((error) => {
        if (model.workspace.selectedFile?.relativePath !== file.relativePath) return;
        workspaceImagePreview = { path: file.relativePath, url: '', error: compactError(error) };
        render();
      });
    }
  } catch (error) {
    if (workspaceChanging || model.workspace !== workspace) return;
    update(appendErrorTimelineItem(model, '文件读取', error));
  }
};

const workspaceUp = async (): Promise<void> => {
  if (workspaceChanging) return;
  const workspace = model.workspace;
  const current = model.workspace.currentPath;
  const parent = current.includes('/') ? current.slice(0, current.lastIndexOf('/')) : '';
  try {
    const entries = await desktopBridge.listWorkspace(parent);
    if (workspaceChanging || model.workspace !== workspace) return;
    update(setWorkspace(model, workspace.rootLabel, parent, entries));
  } catch (error) {
    if (workspaceChanging || model.workspace !== workspace) return;
    update(appendErrorTimelineItem(model, '工作区', error));
  }
};

const restoreSavedNavigation = async (): Promise<void> => {
  try {
    await workspaceReady;
    const raw = savedNavigation;
    if (!raw) return;
    if (navigationTouched || running) return;
    const saved = JSON.parse(raw) as { page?: string; threadId?: string | null; scrollTop?: number };
    if (saved.page && Object.prototype.hasOwnProperty.call(primaryPages, saved.page)) activePage = saved.page;
    if (typeof saved.scrollTop === 'number') transcriptScrollTop = saved.scrollTop;
    focusedRunId = localStorage.getItem('hmcodex.focusedRunId') || null;
    if (saved.threadId && !running && activePage === 'workbench') await selectThread(saved.threadId);
    else render();
  } catch { /* ignore restore errors */ }
};

/** A resumable run with no terminal event still has a saved checkpoint. */
const interruptedHistoryNote = (
  thread: HarnessReadModel['threads'][number] | undefined,
  timeline: TimelineItem[]
): TimelineItem | undefined => {
  if (!thread || timeline.some((item) => item.itemId.startsWith('replay-interrupted-'))) return undefined;
  const mode = threadRecoveryMode(thread);
  if (mode !== 'PLAN' && mode !== 'PREPARATION') return undefined;
  if (timeline.some((item) => item.title === '任务失败' || item.title === '任务完成')) return undefined;
  return {
    itemId: `replay-interrupted-${thread.id}`,
    runId: thread.checkpoint?.runId,
    kind: 'AGENT',
    title: '任务中断',
    body: '这次任务在执行过程中中断，进度已保存。在右侧选择「继续任务」，或在下方发送「继续」。',
    status: 'COMPLETE',
    createdAtMs: thread.updatedAtMs || Date.now()
  };
};

const syncPristineDraftForThread = (thread: HarnessReadModel['threads'][number] | undefined): void => {
  const selected = sessionController.selected();
  if (!selected || !sessionIsPristineDraft(selected)) return;
  const boundProjectId = thread ? sidebarProjectId(thread) : PROJECTLESS_ID;
  selected.unboundProject = boundProjectId === PROJECTLESS_ID;
  selected.workspacePath = selected.unboundProject ? '' : (thread?.cwd?.trim() ?? '');
};

const restoreParkedHistory = (
  threadId: string,
  selectedThread: HarnessReadModel['threads'][number] | undefined,
  renderSerial: number
): boolean => {
  const cached = historyPageCache.get(threadId);
  const parked = parkedHistory.get(threadId);
  if (!cached?.timeline || !cached.page || !parked) return false;
  const visible = cached.timeline.filter(isConversationTimelineItem);
  if (!sameTimelineItems(parked.items, visible)) {
    parkedHistory.delete(threadId);
    return false;
  }
  const region = app?.querySelector<HTMLElement>('[data-region="conversation"]');
  if (!region) return false;
  parkedHistory.delete(threadId);
  const page = cached.page;
  const thread = page.thread ?? selectedThread;
  syncPristineDraftForThread(thread);
  if (thread) model = setThreads(model, [thread, ...model.threads.filter((item) => item.id !== threadId)]);
  model = {
    ...setActiveThread(model, threadId, isThreadAutoResumable(thread)),
    activeRun: undefined,
    subAgents: [],
    councils: [],
    approvals: [],
    continuousVerification: [],
    processVerification: undefined,
    decisions: [],
    timeline: cached.timeline,
    composer: { ...model.composer, enabled: true }
  };
  historyView = {
    threadId,
    loading: false,
    loadingOlder: false,
    hasMore: Boolean(page.hasMore),
    cursor: page.nextCursor,
    events: page.events.slice()
  };
  activePage = 'workbench';
  settingsVisible = false;
  focusedRunId = null;
  localStorage.removeItem('hmcodex.focusedRunId');
  lastSubmitReceipt = undefined;
  transcriptStick = true;
  transcriptScrollTop = 0;
  const list = ensureHistoryShell(region);
  list.replaceChildren(...[...parked.holder.childNodes]);
  renderHistoryView();
  revealLatestTranscript();
  persistNavigation();
  if (selectedThread) void ensureThreadWorkspace(selectedThread).catch((error) => {
    update(appendErrorTimelineItem(model, '会话工作区', compactError(error)));
  });
  const view = historyView;
  if (view?.hasMore && !view.error && !running) void loadAllOlderHistory(view, renderSerial);
  return true;
};

const selectThread = async (threadId: string): Promise<void> => {
  cancelPrefetchHistoryPage();
  dismissComposerModelMenu();
  // A thread that owns a live in-memory session opens that session — its own
  // timeline, sub-agents, progress and draft — instead of read-only history.
  syncSelectedSession();
  const owningSession = sessionController.sessionForThread(threadId);
  const visibleOwner = owningSession?.clientSessionId === sessionController.selectedId;
  const ownsLiveView = owningSession?.model.activeThreadId === threadId && owningSession.model.activeRun
    && !(visibleOwner && historyView);
  if (owningSession && (owningSession.running || ownsLiveView)) {
    switchSession(owningSession.clientSessionId);
    return;
  }
  // Reading another thread's history while a task is live parks the running
  // session first — the invocation keeps running undisturbed.
  if (running || liveTaskRunning()) parkForNewDraft();
  // `running` is a submission lock and can briefly outlive a task after the
  // runtime has already reached a terminal state. History navigation must be
  // gated by the authoritative active-run state, otherwise a stale lock makes
  // sidebar clicks appear to do nothing.
  // History navigation is read-only and must remain responsive even while a
  // previous workspace operation is unwinding.
  if (liveTaskRunning() || !threadId) return;
  const selectedThread = model.threads.find((thread) => thread.id === threadId);
  if (selectedThread && !hasPersistedTurn(selectedThread)) {
    parkHistoryTranscript();
    historyView = undefined;
    historyRenderSerial++;
    resetLiveTimeline();
    model = { ...setActiveThread(model, undefined), timeline: [], activeRun: undefined, composer: { ...model.composer, enabled: true } };
    persistNavigation();
    render();
    return;
  }
  if (historyView?.threadId === threadId && !historyView.error) {
    activePage = 'workbench';
    settingsVisible = false;
    renderHistoryView();
    persistNavigation();
    return;
  }
  const renderSerial = ++historyRenderSerial;
  syncPristineDraftForThread(selectedThread);
  // Drop the live rows before the history shell replaces them. A running
  // session was already parked with its own model; this only clears a
  // transcript whose model is about to follow the history projection.
  resetLiveTimeline();
  parkHistoryTranscript();
  if (restoreParkedHistory(threadId, selectedThread, renderSerial)) return;
  const view: HistoryView = { threadId, loading: true, loadingOlder: false, hasMore: false, events: [] };
  historyView = view;
  activePage = 'workbench';
  settingsVisible = false;
  focusedRunId = null;
  localStorage.removeItem('hmcodex.focusedRunId');
  lastSubmitReceipt = undefined;
  transcriptStick = true;
  transcriptScrollTop = 0;
  // A short transcript that is already in memory (including hover- or
  // startup-prefetched pages) paints synchronously in this turn. Blanking
  // it and waiting a frame made task switches feel late even when no I/O remained.
  const warmed = historyPageCache.get(threadId);
  if (warmed?.page) {
    if (!warmed.timeline) {
      const replayed = replayThreadEvents({ ...model, timeline: [] }, warmed.page.events);
      const note = interruptedHistoryNote(warmed.page.thread, replayed.timeline);
      if (note) replayed.timeline.push(note);
      warmed.timeline = replayed.timeline;
    }
    const warmedVisible = warmed.timeline.filter(isConversationTimelineItem);
    if (warmedVisible.length <= 40) {
      historyPageCache.delete(threadId);
      historyPageCache.set(threadId, warmed);
      const note = interruptedHistoryNote(warmed.page.thread, warmed.timeline);
      if (note) warmed.timeline.push(note);
      if (warmed.page.thread) model = setThreads(model, [warmed.page.thread, ...model.threads.filter((thread) => thread.id !== threadId)]);
      model = {
        ...setActiveThread(model, threadId, isThreadAutoResumable(warmed.page.thread)),
        activeRun: undefined,
        subAgents: [],
        councils: [],
        approvals: [],
        continuousVerification: [],
        processVerification: undefined,
        decisions: [],
        timeline: warmed.timeline,
        composer: { ...model.composer, enabled: true }
      };
      view.loading = false;
      view.events = warmed.page.events.slice();
      view.hasMore = Boolean(warmed.page.hasMore);
      view.cursor = warmed.page.nextCursor;
      renderHistoryView();
      revealLatestTranscript();
      persistNavigation();
      if (selectedThread) void ensureThreadWorkspace(selectedThread).catch((error) => {
        update(appendErrorTimelineItem(model, '会话工作区', compactError(error)));
      });
      if (view.hasMore && !view.error && !running) void loadAllOlderHistory(view, renderSerial);
      return;
    }
  }
  model = { ...setActiveThread(model, threadId), activeRun: undefined, subAgents: [], councils: [], approvals: [],
    continuousVerification: [], processVerification: undefined, decisions: [], timeline: [],
    composer: { ...model.composer, enabled: false } };
  renderHistoryView();
  persistNavigation();
  // Render the selected conversation immediately. Workspace reconciliation is
  // required for sending a follow-up, but it must not make a history click
  // appear inert while a directory switch is pending.
  if (selectedThread) void ensureThreadWorkspace(selectedThread).catch((error) => {
    update(appendErrorTimelineItem(model, '会话工作区', compactError(error)));
  });
  try {
    const page = await loadInitialHistoryPage(threadId);
    if (historyView !== view || running) return;
    if (page.thread) model = setThreads(model, [page.thread, ...model.threads.filter((thread) => thread.id !== threadId)]);
    model = setActiveThread(model, threadId, isThreadAutoResumable(page.thread));
    const cachedEntry = historyPageCache.get(threadId);
    const pageModel = cachedEntry?.timeline
      ? { ...model, timeline: cachedEntry.timeline }
      : replayThreadEvents({ ...model, timeline: [] }, page.events);
    const note = interruptedHistoryNote(page.thread, pageModel.timeline);
    if (note) pageModel.timeline.push(note);
    if (cachedEntry && !cachedEntry.timeline) cachedEntry.timeline = pageModel.timeline;
    const visibleEntries = groupHistoryEntries(pageModel.timeline.filter(isConversationTimelineItem));
    if (visibleEntries.length > 40) {
      model = { ...model, timeline: [] };
      await syncKeyedListIncrementally(
        app.querySelector<HTMLElement>('[data-history-items]')!, visibleEntries,
        (entry) => entry.key, timelineEntryHtml, historyIcons,
        () => historyView !== view || historyRenderSerial !== renderSerial || running, 16, timelineRowHooks);
      if (historyView !== view || historyRenderSerial !== renderSerial || running) return;
    }
    model = { ...model, timeline: pageModel.timeline };
    hydrateDirectThreadStats(threadId, page.events);
    refreshComposerCache();
    view.events = page.events.slice();
    view.hasMore = page.hasMore;
    view.cursor = page.nextCursor;
  } catch (error) {
    if (historyView === view) {
      const message = compactError(error);
      // A persisted navigation entry can outlive its workspace data (for
      // example after switching to a fresh project or clearing test state).
      // Do not leave the composer locked on an unrecoverable history page;
      // discard the stale selection and return to a new-task surface.
      if (message.includes('THREAD_NOT_FOUND')) {
        historyView = undefined;
        historyRenderSerial++;
        focusedRunId = null;
        localStorage.removeItem('hmcodex.focusedRunId');
        model = {
          ...setActiveThread(model, undefined),
          activeRun: undefined,
          timeline: [],
          subAgents: [],
          councils: [],
          approvals: [],
          composer: { ...model.composer, enabled: true }
        };
        persistNavigation();
        render();
      } else {
        view.error = message;
      }
    }
  } finally {
    if (historyView === view && !running) {
      view.loading = false;
      model = { ...model, composer: { ...model.composer, enabled: !view.error } };
      renderHistoryView();
      revealLatestTranscript();
      persistNavigation();
    }
  }
  if (historyView === view && view.hasMore && !view.error && !running) {
    void loadAllOlderHistory(view, renderSerial);
  }
};

const loadOlderHistory = async (): Promise<void> => {
  const view = historyView;
  const renderSerial = historyRenderSerial;
  if (!view || view.loading || view.loadingOlder || running) return;
  if (!view.cursor) { if (view.error) await selectThread(view.threadId); return; }
  view.loadingOlder = true;
  view.error = undefined;
  model = { ...model, composer: { ...model.composer, enabled: false } };
  renderHistoryView();
  try {
    const page = await desktopBridge.listThreadEvents(view.threadId, { before: view.cursor });
    if (historyView !== view || historyRenderSerial !== renderSerial || running) return;
    const mergedEvents = mergeChronologicalHistoryEvents([page.events], view.events);
    const replayed = replayThreadEvents({ ...model, timeline: [] }, mergedEvents);
    const note = interruptedHistoryNote(page.thread ?? model.threads.find((thread) => thread.id === view.threadId), replayed.timeline);
    if (note) replayed.timeline.push(note);
    const mergedTimeline = replayed.timeline;
    const transcript = app.querySelector<HTMLElement>('.transcript');
    const viewportTop = transcript?.getBoundingClientRect().top ?? 0;
    const anchor = [...app.querySelectorAll<HTMLElement>('[data-history-items] > .timeline-item')]
      .find((row) => row.getBoundingClientRect().bottom >= viewportTop);
    const anchorTop = anchor?.getBoundingClientRect().top ?? 0;
    model = { ...model, timeline: model.timeline };
    view.events = mergedEvents;
    view.hasMore = page.hasMore;
    view.cursor = page.nextCursor;
    const cachedEntry = historyPageCache.get(view.threadId);
    if (cachedEntry?.page) {
      cachedEntry.page = { ...cachedEntry.page, events: mergedEvents, hasMore: page.hasMore, nextCursor: page.nextCursor };
      cachedEntry.timeline = mergedTimeline;
      parkedHistory.delete(view.threadId);
    }
    renderHistoryView();
    await syncKeyedListIncrementally(
      app.querySelector<HTMLElement>('[data-history-items]')!, groupHistoryEntries(mergedTimeline.filter(isConversationTimelineItem)),
      (entry) => entry.key, timelineEntryHtml, historyIcons,
      () => historyView !== view || historyRenderSerial !== renderSerial || running, 16, timelineRowHooks);
    if (historyView !== view || historyRenderSerial !== renderSerial || running) return;
    model = { ...model, timeline: mergedTimeline };
    renderHistoryView();
    if (transcript && anchor) {
      const nextScrollTop = transcript.scrollTop + anchor.getBoundingClientRect().top - anchorTop;
      // Update the shared restoration state before writing the element. A
      // generic render frame may already be queued from startup hydration;
      // otherwise that frame can immediately restore the old top position.
      transcriptScrollTop = Math.max(0, nextScrollTop);
      transcriptStick = false;
      transcript.scrollTop = transcriptScrollTop;
    }
  } catch (error) {
    if (historyView === view) view.error = compactError(error);
  } finally {
    if (historyView === view && !running) {
      view.loadingOlder = false;
      model = { ...model, composer: { ...model.composer, enabled: true } };
      renderHistoryView();
    }
  }
};

// A history page is only a transport window. Once the conversation is opened,
// continue walking older cursors in the background so the visible transcript
// does not silently stop at the first 100 events.
const loadAllOlderHistory = async (view: HistoryView, renderSerial: number): Promise<void> => {
  if (!view.cursor || view.loadingOlder) return;
  view.loadingOlder = true;
  renderHistoryView();
  try {
    let cursor: string | undefined = view.cursor;
    const cursors = new Set<string>();
    const olderPages: RuntimeEvent[][] = [];
    while (cursor) {
      if (historyView !== view || historyRenderSerial !== renderSerial || running) return;
      if (cursors.has(cursor)) throw new Error('历史记录分页异常，游标重复。');
      cursors.add(cursor);
      const page = await desktopBridge.listThreadEvents(view.threadId, { limit: 500, before: cursor });
      olderPages.unshift(page.events);
      cursor = page.hasMore ? page.nextCursor : undefined;
      if (page.hasMore && !cursor) throw new Error('历史记录分页异常，缺少下一页游标。');
    }
    if (historyView !== view || historyRenderSerial !== renderSerial || running) return;
    const mergedEvents = mergeChronologicalHistoryEvents(olderPages, view.events);
    const replayed = replayThreadEvents({ ...model, timeline: [] }, mergedEvents);
    const note = interruptedHistoryNote(model.threads.find((thread) => thread.id === view.threadId), replayed.timeline);
    if (note) replayed.timeline.push(note);
    const mergedTimeline = replayed.timeline;
    view.events = mergedEvents;
    model = { ...model, timeline: mergedTimeline };
    view.hasMore = false;
    view.cursor = undefined;
    const cachedEntry = historyPageCache.get(view.threadId);
    if (cachedEntry?.page) {
      cachedEntry.page = {
        ...cachedEntry.page,
        events: mergedEvents,
        hasMore: false,
        nextCursor: undefined
      };
      cachedEntry.timeline = mergedTimeline;
      parkedHistory.delete(view.threadId);
    }
  } catch (error) {
    if (historyView === view) view.error = compactError(error);
  } finally {
    if (historyView === view && !running) {
      view.loadingOlder = false;
      renderHistoryView();
      if (transcriptStick) revealLatestTranscript();
    }
  }
};

/**
 * A continuation can start while the history page is still being filled in
 * the background. Load the complete persisted thread before switching to the
 * live workbench so the new user turn is appended to the existing transcript.
 */
const hydrateThreadTimelineForRun = async (threadId: string): Promise<void> => {
  const first = await loadInitialHistoryPage(threadId);
  const events = first.events.slice();
  let cursor = first.hasMore ? first.nextCursor : undefined;
  const cursors = new Set<string>();
  while (cursor) {
    if (cursors.has(cursor)) throw new Error('历史记录分页异常，游标重复。');
    cursors.add(cursor);
    const page = await desktopBridge.listThreadEvents(threadId, { limit: 500, before: cursor });
    events.unshift(...page.events);
    cursor = page.hasMore ? page.nextCursor : undefined;
    if (page.hasMore && !cursor) throw new Error('历史记录分页异常，缺少下一页游标。');
  }
  const replayed = replayThreadEvents({ ...model, timeline: [] }, events);
  const note = interruptedHistoryNote(first.thread, replayed.timeline);
  if (note) replayed.timeline.push(note);
  const withThread = first.thread
    ? setThreads(model, [first.thread, ...model.threads.filter((thread) => thread.id !== threadId)])
    : model;
  model = { ...withThread, timeline: mergeHydratedThreadTimeline(replayed.timeline, model.timeline) };
};

const enterLiveWorkbench = (): void => {
  // Continue and Retry bypass the composer submit handler. Invalidate the
  // history renderer here for every task entry point; otherwise each delta
  // misses the live render path and replaces the entire application shell.
  historyView = undefined;
  historyRenderSerial++;
  clearHistoryCaches();
  focusedRunId = null;
  localStorage.removeItem('hmcodex.focusedRunId');
  activePage = 'workbench';
  localStorage.setItem('hmcodex.activePage', 'workbench');
  navigationTouched = true;
  transcriptStick = true;
};

const runMockTask = async (prompt: string, images: ComposerImageAttachment[] = [], displayBody?: string): Promise<void> => {
  if (running || workspaceChanging || taskStartLock) return;
  taskStartLock = true;
  if (!unarchiveThreadForRun(model.activeThreadId)) { taskStartLock = false; return; }
  running = true;
  taskStartLock = false;
  enterLiveWorkbench();
  const started = beginRun(model, prompt, images, displayBody);
  const runId = started.activeRun?.runId;
  if (!runId) {
    running = false;
    return;
  }
  let next = started;
  update(next);
  const isCurrentRunActive = (): boolean =>
    Boolean(model.activeRun?.runId === runId && pendingCancellationRunId !== runId && model.activeRun.state !== 'CANCELLED');

  try {
    await new Promise((resolve) => window.setTimeout(resolve, 280));
    if (!isCurrentRunActive()) return;
    next = setRunState(model, 'EXECUTING_READ');
    update(next);
    const response = `我会在授权工作区“${model.workspace.rootLabel}”内进行检查。当前 Windows MVP 已建立稳定的 ReadModel、受限工作区接口和明确的安全能力边界。需要切换目录时可点击右上角“打开项目”。`;
    const streamId = `agent-${Date.now()}`;
    for (let index = 0; index < response.length; index += 3) {
      if (!isCurrentRunActive()) return;
      update(upsertStreamingAgent(model, streamId, response.slice(index, index + 3)));
      await new Promise((resolve) => window.setTimeout(resolve, 18));
    }
    if (!isCurrentRunActive()) return;
    next = upsertStreamingAgent(model, streamId, '', true);
    next = setRunState(next, 'VERIFYING');
    update(next);
    await new Promise((resolve) => window.setTimeout(resolve, 220));
    if (!isCurrentRunActive()) return;
    update(setRunState(model, 'SUCCEEDED'));
  } finally {
    running = false;
    render();
  }
};

const queueUncertainOutcomeRecovery = (
  sessionId: string,
  thread: HarnessReadModel['threads'][number] | undefined,
  runtimeRunId: string | undefined
): void => {
  const pending = pendingUncertainRecovery;
  if (!pending) return;
  const sameRun = Boolean(runtimeRunId) && pending.runtimeRunId === runtimeRunId;
  const sameThread = Boolean(thread) && (!pending.threadId || pending.threadId === thread?.id);
  if (!sameRun && !sameThread) return;
  pendingUncertainRecovery = undefined;
  if (!thread || !sameThread || model.activeRun?.state === 'CANCELLED' || sessionController.selectedId !== sessionId) return;
  const block = threadRecoveryBlock(thread);
  if (!block) return;
  const key = `${thread.id}:${block.stepIds.join('\u0000')}`;
  if (uncertainRecoveryKeys.has(key)) return;
  uncertainRecoveryKeys.add(key);
  if ((followUpQueues.get(sessionId)?.length ?? 0) > 0) return;
  followUpQueues.set(sessionId, [{ prompt: '继续', images: [], displayBody: '继续' }]);
};

const flushFollowUp = (sessionId: string): void => {
  if (!sessionId || sessionController.selectedId !== sessionId) return;
  if (running || liveTaskRunning() || workspaceChanging) return;
  const queue = followUpQueues.get(sessionId);
  const turn = queue?.shift();
  if (!turn) return;
  if (!queue?.length) followUpQueues.delete(sessionId);
  else followUpQueues.set(sessionId, queue);
  taskActionNotice = queue?.length ? `还有 ${queue.length} 条排队，继续发送。` : '';
  void (desktopBridge.isNative()
    ? runCordisTask(turn.prompt, {}, turn.images, turn.displayBody)
    : runMockTask(turn.prompt, turn.images, turn.displayBody));
};

const runCordisTask = async (
  prompt: string,
  extraOptions: Partial<RuntimeTaskOptions> = {},
  images: ComposerImageAttachment[] = [],
  displayBody?: string
): Promise<void> => {
  if (running || workspaceChanging || taskStartLock) return;
  taskStartLock = true;
  if (prompt.trim().length > 8000) {
    taskStartLock = false;
    composerPromptError = `需求共有 ${prompt.trim().length} 字符，超过 8000 字符。请拆分任务后提交；原文未被截断。`;
    render();
    return;
  }
  composerPromptError = '';
  const restoreBlockedDraft = (): void => {
    if (images.length && selectedImageAttachments().length === 0) {
      setSelectedImageAttachments(images);
    }
    render();
    const draft = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    const restoreText = displayBody !== undefined ? displayBody : prompt;
    if (draft && restoreText && !draft.value.trim()) draft.value = restoreText;
  };
  // An archived project must never receive a new run silently. Check the
  // target project (the workspace root, or the cwd of the thread this call
  // resumes) before any run state or archive state is modified, so viewing an
  // archived session cannot restart work in an archived project and the check
  // never un-archives anything or interrupts a task already in flight.
  const selectedSession = sessionController.selected();
  const fallbackSessionThreadId = selectedSession?.threadId ?? selectedSession?.currentRunThreadId;
  const targetThreadId = extraOptions.threadId ?? model.activeThreadId ?? fallbackSessionThreadId;
  const targetThread = targetThreadId ? model.threads.find((thread) => thread.id === targetThreadId) : undefined;
  const sameWorkspaceTarget = Boolean(targetThreadId)
    && (!targetThread?.cwd || !model.workspace.rootPath || sameProjectWorkspace(targetThread.cwd, model.workspace.rootPath));
  const resolvedTargetThreadId = sameWorkspaceTarget ? targetThreadId : undefined;
  // An uncertain side effect is not replayed. Resume continues the original
  // task; the runtime finishes it from the current files.
  let modelPrompt = prompt;
  let shownBody = displayBody;
  const continuingInterrupted = (Boolean(extraOptions.threadId) || sameWorkspaceTarget) && Boolean(threadRecoveryBlock(targetThread));
  const archivedTargetId = archivedProjectIdForRoot(sameWorkspaceTarget ? targetThread?.cwd : undefined) || archivedProjectIdForRoot(model.workspace.rootPath);
  if (archivedTargetId) {
    taskActionNotice = '此项目已归档，请先恢复项目后再开始任务。';
    // Reuse the always-visible archive notice so the block reason shows in the
    // user-visible area even when the task options panel is collapsed.
    threadArchiveNotice = { text: '此项目已归档，请先恢复项目后再开始任务。', error: true };
    restoreBlockedDraft();
    taskStartLock = false;
    return;
  }
  if (!unarchiveThreadForRun(resolvedTargetThreadId)) {
    restoreBlockedDraft();
    taskStartLock = false;
    return;
  }
  syncSelectedSession();
  if (resolvedTargetThreadId && sessionController.runningSessions().some((session) =>
    session.clientSessionId !== sessionController.selectedId
    && (session.threadId === resolvedTargetThreadId || session.currentRunThreadId === resolvedTargetThreadId))) {
    taskActionNotice = '此会话已有任务正在运行，请切回原任务查看。';
    restoreBlockedDraft();
    taskStartLock = false;
    return;
  }
  const evidenceConflict = Boolean(
    resolvedTargetThreadId
    && (recoveryEvidenceConflictThreadId === resolvedTargetThreadId || threadRecoveryEvidenceBlocker(targetThread))
  );
  const effectiveResume = extraOptions.forceResume === true
    ? true
    : extraOptions.resume !== undefined
      ? extraOptions.resume
      : Boolean(
          sameWorkspaceTarget
          && (
            continuingInterrupted
            || (targetThread && ['PLAN', 'PREPARATION'].includes(threadRecoveryMode(targetThread)) && !threadRecoveryBlock(targetThread))
            || (resolvedTargetThreadId && model.resumeThreadId === resolvedTargetThreadId)
          )
        );
  const effectiveForceResume = extraOptions.forceResume !== undefined
    ? extraOptions.forceResume
    : Boolean(effectiveResume && evidenceConflict);
  if (effectiveForceResume && resolvedTargetThreadId && recoveryEvidenceConflictThreadId === resolvedTargetThreadId) {
    recoveryEvidenceConflictThreadId = undefined;
  }
  // Read the model and reasoning effort the user is looking at before this launch rebinds the session.
  const launchedComposerModel = currentComposerModelId().trim();
  const launchedModelKey = normalizeReasoningModelId(launchedComposerModel);
  const launchedReasoningEffort = currentComposerReasoningEffort();
  const launchedExplicitReasoningEffort = launchedModelKey
    ? normalizeReasoningEffort(sessionController.selected()?.composerReasoningEfforts?.[launchedModelKey])
    : undefined;
  const launchedHasSavedReasoningChoice = Boolean(
    launchedExplicitReasoningEffort
    || rememberedComposerReasoningEffort(resolvedTargetThreadId, launchedComposerModel)
    || rememberedComposerReasoningEffort(historyView?.threadId, launchedComposerModel)
  );
  const effectiveLaunchReasoningEffort = launchedHasSavedReasoningChoice || settingsConfig !== undefined
    ? launchedReasoningEffort
    : undefined;
  const launchedSessionId = sessionController.selectedId;
  const targetIsUnbound = Boolean(
    resolvedTargetThreadId
    && (projectlessThreadIds.has(resolvedTargetThreadId)
      || (targetThread ? sidebarProjectId(targetThread) === PROJECTLESS_ID : false))
  );
  const explicitlyUnboundLaunch = extraOptions.unboundProject !== undefined
    ? extraOptions.unboundProject
    : Boolean(selectedSession?.unboundProject || targetIsUnbound);
  const launchedWorkspacePath = explicitlyUnboundLaunch ? '' : (model.workspace.rootPath ?? '');
  const launchedResumeThreadId = model.resumeThreadId;
  let ownerSessionId = launchedSessionId;
  let taskOptions!: RuntimeTaskOptions;
  let runId: string | undefined;
  let next!: HarnessReadModel;
  try {
    if (!sameWorkspaceTarget && model.activeThreadId) {
      model = { ...setActiveThread(model, undefined), activeRun: undefined, timeline: [] };
    } else if (resolvedTargetThreadId) {
      model = setActiveThread(model, resolvedTargetThreadId, effectiveResume);
    }
    // Continue/retry may be submitted while the history page is still loading.
    // Invalidate that read before awaiting the full replay so its late result
    // cannot replace the transcript that is about to become live.
    const historyTarget = resolvedTargetThreadId;
    const targetHasPersistedHistory = Boolean(targetThread && hasPersistedTurn(targetThread));
    const shouldHydrateHistory = Boolean(historyTarget && (extraOptions.resume || extraOptions.verificationOnly
      || historyView?.threadId === historyTarget || (targetHasPersistedHistory && model.timeline.length === 0)));
    if (historyTarget && shouldHydrateHistory) {
      if (historyView?.threadId === historyTarget) {
        historyView = undefined;
        historyRenderSerial++;
      }
      try {
        await hydrateThreadTimelineForRun(historyTarget);
      } catch (error) {
        console.warn('[history] continuation replay skipped', error);
      }
    }
    // The same task keeps its session id. A new id would make the next run look
    // like a different conversation when history is loaded.
    const durableSessionId = sameWorkspaceTarget ? targetThread?.sessionId : undefined;
    const launchedSession = sessionController.forClientSessionId(launchedSessionId);
    if (durableSessionId && durableSessionId !== launchedSessionId
      && !sessionController.forClientSessionId(durableSessionId)
      && !launchedSession?.running) {
      sessionController.adoptId(launchedSessionId, durableSessionId);
      ownerSessionId = durableSessionId;
    }
    const threadTaskOptions: Partial<RuntimeTaskOptions> = resolvedTargetThreadId
      ? {
          threadId: resolvedTargetThreadId,
          ...(effectiveResume ? { resume: true } : {}),
          ...(effectiveForceResume ? { forceResume: true } : {})
        }
      : workspaceThreadOptions(launchedSession?.model ?? model);
    // Continue / retry pass a thread id explicitly. That must not put a thread
    // from another checkout back after the workspace guard cleared it.
    const acceptedExtras: Partial<RuntimeTaskOptions> = { ...extraOptions };
    if (!sameWorkspaceTarget) {
      delete acceptedExtras.threadId;
      delete acceptedExtras.resume;
      delete acceptedExtras.forceResume;
      delete acceptedExtras.verificationOnly;
    }
    taskOptions = {
      executionMode: 'CONTROLLED',
      ...(desktopBridge.isNative() ? {
        leaseCapabilities: controlledCapabilities.slice(),
        leaseCommands: controlledCommands.slice(),
        leaseNetworkTargets: effectiveLeaseNetworkTargets(
          controlledNetworkTargets.text,
          controlledNetworkTargets.parsed,
          controlledNetworkTargets.error
        )
      } : {}),
      ...threadTaskOptions,
      ...taskOptionsFromBudget(),
      ...(effectiveLaunchReasoningEffort ? { reasoningEffort: effectiveLaunchReasoningEffort } : {}),
      ...acceptedExtras,
      ...(images.length ? {
        images: images.map((item) => ({
          name: item.name,
          mediaType: item.mediaType,
          dataUrl: item.dataUrl
        }))
      } : {}),
      clientSessionId: ownerSessionId,
      workspacePath: launchedWorkspacePath,
      ...(explicitlyUnboundLaunch ? { unboundProject: true } : {})
    };
    // Sync with the OS wall clock before stamping the user message, session
    // creation time, and runtime event floor — WebView2 Date.now() can lag
    // behind by hours right after Windows sleep/VM resume.
    const launchNowMs = await syncHostClock();
    const started = withSession(ownerSessionId, () => {
      const ownerSession = sessionController.forClientSessionId(ownerSessionId);
      if (!ownerSession) return false;
      if (!ownerSession.threadId && !ownerSession.currentRunThreadId && !ownerSession.model.activeRun) {
        ownerSession.createdAtMs = launchNowMs;
      }
      ownerSession.workspacePath = taskOptions.workspacePath ?? '';
      if (explicitlyUnboundLaunch) ownerSession.unboundProject = true;
      ownerSession.threadId = taskOptions.threadId;
      rememberUnboundSessionThread(ownerSession, taskOptions.threadId);
      currentRunThreadId = taskOptions.threadId;
      if (launchedComposerModel) {
        ownerSession.composerModelId = launchedComposerModel;
        rememberTaskComposerModel(resolvedTargetThreadId ?? ownerSession.threadId, launchedComposerModel);
      }
      if (launchedExplicitReasoningEffort && launchedModelKey) {
        ownerSession.composerReasoningEfforts = {
          ...(ownerSession.composerReasoningEfforts ?? {}),
          [launchedModelKey]: launchedExplicitReasoningEffort
        };
        rememberTaskComposerReasoningEffort(resolvedTargetThreadId ?? ownerSession.threadId, launchedComposerModel, launchedExplicitReasoningEffort);
      }
      // Lock and project the owner before the first await, including startup waits.
      running = true;
      if (sessionController.selectedId === ownerSessionId) {
        window.clearTimeout(backgroundDetailsTimer);
        backgroundDetailsTimer = undefined;
        taskActionNotice = '';
      }
      taskProgressMessage = continuingInterrupted
        ? '正在继续…'
        : extraOptions.resume || launchedResumeThreadId ? '正在恢复…'
        : '正在处理…';
      runtimeStreamObserved = false;
      activeRuntimeRunId = undefined;
      routeFailure = undefined;
      runtimeEventFloorMs = Math.max(0, launchNowMs - 5_000);
      if (lastSubmitReceipt) lastSubmitReceipt.atMs = launchNowMs;
      lastRuntimeEventSequence = 0;
      observedRuntimeEvents.clear();
      if (sessionController.selectedId === ownerSessionId) enterLiveWorkbench();
      next = beginRun(model, modelPrompt, images, shownBody, launchNowMs);
      runId = next.activeRun?.runId;
      if (!runId) {
        running = false;
        taskProgressMessage = '';
        return false;
      }
      next = { ...next, composer: { ...next.composer, enabled: true } };
      update(next);
      return true;
    });
    if (!started || !runId) return;
  } finally {
    taskStartLock = false;
  }
  const ownerSession = sessionController.forClientSessionId(ownerSessionId)!;
  const launchReady = Promise.all([pinMigrationReady, runtimeHydrationReady, runtimeEventsReady, workspaceReady]);
  const isCurrentRunActive = (): boolean =>
    Boolean(model.activeRun?.runId === runId && pendingCancellationRunId !== runId && model.activeRun?.state !== 'CANCELLED'
      && (!activeRuntimeRunId || !deletedRuntimeRunIds.has(activeRuntimeRunId)));
  try {
    await launchReady;
    if (ownerSession.model.connection.state !== 'READY') {
      const snapshot = await desktopBridge.runtimeSnapshot();
      withSession(ownerSessionId, () => {
        if (!snapshot) throw new Error('本地运行时尚未就绪，请稍后重试。');
        update(setRuntimeReady(model, snapshot));
      });
    }
    const canLaunch = withSession(ownerSessionId, () => {
      if (!isCurrentRunActive()) return false;
      if (!explicitlyUnboundLaunch && !taskOptions.workspacePath?.trim()) {
        const hydratedRoot = (model.workspace.rootPath ?? '').trim();
        const owner = sessionController.forClientSessionId(ownerSessionId);
        if (hydratedRoot) {
          taskOptions.workspacePath = hydratedRoot;
          if (owner) {
            owner.workspacePath = hydratedRoot;
            owner.unboundProject = false;
          }
        } else {
          taskOptions.workspacePath = '';
          taskOptions.unboundProject = true;
          if (owner) {
            owner.workspacePath = '';
            owner.unboundProject = true;
            rememberUnboundSessionThread(owner, taskOptions.threadId);
          }
        }
      }
      next = setRunState(model, 'EXECUTING_READ');
      update(next);
      return true;
    });
    if (!canLaunch) return;
    const result = await desktopBridge.runModelTask(modelPrompt, launchedComposerModel || undefined, taskOptions);
    // The owner session may no longer be selected; everything from here on
    // settles inside its own state, never into the session the user switched to.
    withSession(ownerSessionId, () => {
    {
      const resultThreadId = 'threadId' in result && typeof result.threadId === 'string' ? result.threadId : undefined;
      if (result.runId && resultThreadId) {
        runThreadIds.set(result.runId, resultThreadId);
        const ownerSession = sessionController.forClientSessionId(ownerSessionId);
        if (ownerSession && resultThreadId) {
          const previousBound = ownerSession.threadId || ownerSession.currentRunThreadId;
          ownerSession.threadId = resultThreadId;
          rememberUnboundSessionThread(ownerSession, resultThreadId);
          if (launchedComposerModel) {
            rememberTaskComposerModel(resultThreadId, launchedComposerModel);
            if (!previousBound || previousBound === resultThreadId) ownerSession.composerModelId = launchedComposerModel;
          }
          if (launchedExplicitReasoningEffort && launchedModelKey) {
            rememberTaskComposerReasoningEffort(resultThreadId, launchedComposerModel, launchedExplicitReasoningEffort);
            if (!previousBound || previousBound === resultThreadId) {
              ownerSession.composerReasoningEfforts = {
                ...(ownerSession.composerReasoningEfforts ?? {}),
                [launchedModelKey]: launchedExplicitReasoningEffort
              };
            }
          }
        }
        sessionController.bindRunId(ownerSessionId, result.runId);
        const pending = routeFailure as (RouteFailureNotice & { threadId?: string }) | undefined;
        if (pending?.runId === result.runId && !pending.threadId) routeFailure = { ...pending, threadId: resultThreadId };
      }
    }
    // A completed bridge promise may belong to a cancelled/replaced UI run.
    // Do not let that response rebind the new run's runtime identity.
    if (!isCurrentRunActive()) return;
    {
      const identity = resolveRuntimeResultIdentity(activeRuntimeRunId, result.runId, deletedRuntimeRunIds);
      activeRuntimeRunId = identity.runId;
      if (identity.deleted) return;
    }
    executionRefreshQueued = true;
    governanceRefreshQueued = true;
    if (!isCurrentRunActive()) return;
    // Runtime events are applied asynchronously while the bridge promise is
    // pending. Rebase the result projection on the current model so event
    // timeline items (workspace snapshots, tool results, approvals, etc.)
    // cannot be overwritten by the stale pre-submit snapshot.
    next = model;
    if (!result.ok) {
      const failedNowMs = hostClock.now();
      const failedRunId = result.runId ?? activeRuntimeRunId;
      next = completeAllStreamingThinking(next, failedRunId, failedNowMs);
      next = completeStreamingResponses(next, failedRunId);
      if (lastSubmitReceipt?.status === 'pending') lastSubmitReceipt.status = 'unconfirmed';
      if (!runtimeFailureEvents.has(result.runId ?? activeRuntimeRunId ?? '')) next = appendErrorTimelineItem(setRunState(next, 'FAILED'), 'Cordis runtime', result.error);
      else next = setRunState(next, 'FAILED');
      update(next);
      const finishedRunId = result.runId ?? activeRuntimeRunId ?? runId ?? '';
      const resultNotice = desktopNoticePolicy.runFinished(finishedRunId, true, noticeTaskTitle(finishedRunId));
      if (resultNotice) sendDesktopNotice(resultNotice);
      return;
    }

    if (lastSubmitReceipt) lastSubmitReceipt.status = 'accepted';
    next = model;
    next = setActiveThread(next, result.threadId);
    next = setThreads(next, [result.thread, ...next.threads.filter((thread) => thread.id !== result.thread.id)]);
    next = setRunState(next, 'VERIFYING');
    update(next);

    const settledNowMs = hostClock.now();
    const settledModelLabel = result.executionSource === 'project-manifest'
      ? '本地直通执行'
      : (runExecutionLabels.get(activeRuntimeRunId ?? '')
        || result.model?.model
        || launchedComposerModel
        || settingsConfig?.model
        || model.runtime.model?.model
        || '');
    next = flushRunInlineThinkStates(next, activeRuntimeRunId, settledNowMs);
    next = settleFinalTaskResponse(next, {
      localRunId: runId || result.runId || 'run',
      runtimeRunId: activeRuntimeRunId,
      rawText: result.text,
      streamObserved: runtimeStreamObserved,
      nowMs: settledNowMs,
      modelLabel: settledModelLabel || undefined
    });
    if (result.context?.status === 'DEGRADED') {
      next = appendTimelineItem(next, {
        kind: 'STATUS',
        title: '上下文降级',
        body: `${result.context.provider} 未能完整完成上下文流程，任务结果仍已返回。${result.context.recallError ?? ''}`.trim(),
        status: 'ERROR'
      });
    }
    next = appendVerificationChecks(next, result.verification?.checks, activeRuntimeRunId);
    if (result.verification) {
      next = appendTimelineItem(next, {
        kind: 'STATUS', runId: activeRuntimeRunId, evidenceKind: 'rule-verification-summary',
        title: '验证结果',
        body: [statusDisplayLabel(result.verification.status), result.verification.summary].filter(Boolean).join(' · '),
        status: result.verification.status === 'PASS' ? 'COMPLETE' : result.verification.status === 'FAIL' ? 'ERROR' : 'PENDING'
      });
    }
    if (result.verification?.semantic) {
      const semantic = result.verification.semantic;
      const identity = semantic.modelIdentity
        ? Object.values(semantic.modelIdentity).filter((value) => typeof value === 'string' && value.trim()).join(' · ')
        : '';
      const cleanSummary = typeof semantic.summary === 'string'
        ? semantic.summary
          .replace(/^Jev behavior judgment:\s*(PASS|FAIL|UNCERTAIN)$/iu, (_, s: string) =>
            s.toUpperCase() === 'PASS' ? '行为核验通过' : s.toUpperCase() === 'FAIL' ? '行为核验未通过' : '部分环节待确认')
        : '';
      const evidenceCount = semantic.evidenceRefs?.length ?? 0;
      const evidence = evidenceCount > 0 ? `已核对 ${evidenceCount} 项记录` : '无';
      const failures = semantic.failureCodes?.length
        ? semantic.failureCodes.map((code) => reasonDisplayLabel(code)).join('、')
        : '';
      const gateReason = typeof semantic.gate?.reasonCode === 'string' ? reasonDisplayLabel(semantic.gate.reasonCode) : '';
      const degradation = [
        semantic.source ? `来源 ${semantic.source}` : undefined,
        semantic.required === undefined ? undefined : (semantic.required ? '高风险独立校验' : undefined),
        gateReason || undefined
      ].filter(Boolean).join(' · ');
      next = appendTimelineItem(next, {
        kind: 'STATUS',
        title: '语义 Verifier 证据',
        runId: activeRuntimeRunId, evidenceKind: 'semantic-verification-summary',
        body: [
          `Verdict ${semantic.status}`,
          cleanSummary || undefined,
          identity ? `模型身份 ${identity}` : undefined,
          degradation ? `${degradation}` : undefined,
          `证据 ${evidence}`,
          failures ? `原因：${failures}` : undefined
        ].filter(Boolean).join(' · '),
        status: semantic.status === 'PASS' ? 'COMPLETE' : semantic.status === 'FAIL' ? 'ERROR' : 'PENDING'
      });
    }
    const verification = result.verification;
    const semantic = verification?.semantic;
    const verified = verification?.status === 'PASS'
      && (!semantic?.required || semantic.status === 'PASS');
    if (!verified) {
      next = appendTimelineItem(next, {
        kind: 'STATUS',
        title: '未达到验收条件',
        evidenceKind: VERIFICATION_FAILURE_REASON,
        body: [
          verification ? '验证结果 ' + verification.status : '运行时未提供验证结果',
          verification?.summary,
          semantic?.required && semantic.status !== 'PASS' ? '必需的独立语义验证未通过：' + semantic.status : undefined,
          '已保留输出；已执行操作不会自动撤销，请核对证据和工作区。'
        ].filter(Boolean).join(' · '),
        status: verification?.status === 'FAIL' || semantic?.status === 'FAIL' ? 'ERROR' : 'PENDING'
      });
    }
    update(setRunState(next, verified ? 'SUCCEEDED' : 'FAILED'));
    // Providers that omit a run.completed frame still get one terminal notice;
    // the policy dedup keeps it exactly once when the frame did arrive.
    const finishedRunId = result.runId ?? activeRuntimeRunId ?? runId ?? '';
    const successNotice = desktopNoticePolicy.runFinished(finishedRunId, !verified, noticeTaskTitle(finishedRunId, result.thread?.title));
    if (successNotice) sendDesktopNotice(successNotice);
    });
  } catch (error) {
    withSession(ownerSessionId, () => {
    if (!isCurrentRunActive()) return;
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('SIDE_EFFECT_OUTCOME_UNCERTAIN')) {
      pendingUncertainRecovery = {
        runtimeRunId: activeRuntimeRunId ?? runId,
        threadId: currentRunThreadId ?? resolvedTargetThreadId
      };
    }
    const compactMessage = compactError(message);
    next = model;
    if (lastSubmitReceipt?.status === 'pending') lastSubmitReceipt.status = 'unconfirmed';
    update(appendErrorTimelineItem(setRunState(next, 'FAILED'), 'Cordis runtime', compactMessage));
    const finishedRunId = activeRuntimeRunId ?? runId ?? '';
    const errorNotice = desktopNoticePolicy.runFinished(finishedRunId, true, noticeTaskTitle(finishedRunId));
    if (errorNotice) sendDesktopNotice(errorNotice);
    });
  } finally {
    // The thread-list refresh is an async read — collect it outside the
    // session scope, then fold it into the owner state synchronously.
    const persistedThreads = desktopBridge.isNative()
      ? await desktopBridge.listThreads().catch((error) => ({ error }))
      : undefined;
    withSession(ownerSessionId, () => {
      running = false;
      taskProgressMessage = '';
      const owner = sessionController.forClientSessionId(ownerSessionId);
      const settledThreadId = owner?.threadId || currentRunThreadId || model.activeThreadId;
      if (persistedThreads && 'error' in persistedThreads) {
        update(appendErrorTimelineItem(model, '线程列表刷新', persistedThreads.error));
      } else if (persistedThreads?.length) {
        const settledThread = settledThreadId
          ? persistedThreads.find((item) => item.id === settledThreadId)
          : undefined;
        const resumable = Boolean(
          settledThread
          && ['PLAN', 'PREPARATION'].includes(threadRecoveryMode(settledThread))
          && !threadRecoveryBlock(settledThread)
        );
        let refreshed = setThreads(model, persistedThreads);
        if (settledThreadId && (!settledThread?.cwd || !refreshed.workspace.rootPath || sameWorkspaceRoot(settledThread.cwd, refreshed.workspace.rootPath))) {
          refreshed = setActiveThread(refreshed, settledThreadId, resumable);
        }
        update(refreshed);
      }
      // A native cancellation acknowledges taskkill before the blocking
      // runtime reader has necessarily drained and cleared its process state.
      // Keep the composer disabled until this invocation has actually returned,
      // then release it for the next task.
      if (model.activeRun?.runId === runId && !model.composer.enabled && pendingCancellationRunId !== runId) {
        update({ ...model, composer: { ...model.composer, enabled: true }, projectionVersion: model.projectionVersion + 1 });
      }
      if (pendingCancellationRunId !== runId) {
        const settledThread = settledThreadId ? model.threads.find((item) => item.id === settledThreadId) : undefined;
        queueUncertainOutcomeRecovery(ownerSessionId, settledThread, activeRuntimeRunId ?? runId);
      }
    });
    scheduleRender();
    flushFollowUp(ownerSessionId);
    if (desktopBridge.isNative()) void refreshSchedulesList();
    // Reads requested by approval events or manual refreshes are deferred
    // while the runtime owns the Harness database. Flush them only after the
    // child has exited, when the SQLite connection is no longer contested.
    scheduleBackgroundDetails();
    renderWithFallback(true);
  }
};

function closeSettings(): void {
  if (settingsSaving || catalogSaving) return;
  settingsVisible = false;
  catalogSession = dismissCatalogPicker(catalogSession);
  removeCatalogPickerDialog();
  pinNoticeSession.close();
  settingsError = '';
  settingsSaved = false;
  render();
  app?.querySelector<HTMLElement>('[data-action="open-settings"]')?.focus({ preventScroll: true });
}

let pendingNavPage: string | undefined;
const navButtonFromEvent = (event: Event): HTMLElement | undefined => {
  const target = event.target instanceof Element ? event.target : undefined;
  const button = target?.closest<HTMLElement>('.context-page-nav [data-action="navigate"]');
  return button && app.contains(button) ? button : undefined;
};
const openNavigationPage = (page: string): void => {
  pendingNavPage = undefined;
  activePage = page || 'workbench';
  try { localStorage.setItem('hmcodex.activePage', activePage); } catch { /* storage may be unavailable */ }
  transcriptStick = false;
  transcriptScrollTop = 0;
  navigationTouched = true;
  renderWithFallback();
  requestAnimationFrame(() => {
    const transcript = app.querySelector<HTMLElement>('.transcript');
    if (transcript) transcript.scrollTop = 0;
  });
  void loadPageDetails();
};
app.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  const target = event.target instanceof Element ? event.target : undefined;
  const navButton = navButtonFromEvent(event);
  if (navButton) pendingNavPage = navButton.dataset.page ?? 'workbench';
  if (!target?.closest('.context-panel')) return;
  contextPanelPointerDown = true;
  if (contextPanelPatchTimer !== undefined) {
    window.clearTimeout(contextPanelPatchTimer);
    contextPanelPatchTimer = undefined;
  }
});
const resumeContextPanelPatch = (): void => {
  if (!contextPanelPointerDown) return;
  contextPanelPointerDown = false;
  if (!pendingContextPanelPatch || contextPanelPatchTimer !== undefined) return;
  // Run after the click that this pointerup belongs to, so the button is still
  // connected when the click handler reads it.
  contextPanelPatchTimer = window.setTimeout(flushPendingContextPanel, 0);
};
const completePendingNavigation = (): void => {
  const page = pendingNavPage;
  if (!page) return;
  // The click handler clears this when it receives the press. If the panel
  // was rebuilt under the cursor, the click never arrives and this opens the page.
  window.setTimeout(() => {
    if (pendingNavPage !== page) return;
    openNavigationPage(page);
  }, 0);
};
document.addEventListener('pointerup', () => {
  resumeContextPanelPatch();
  completePendingNavigation();
});
document.addEventListener('pointercancel', () => {
  pendingNavPage = undefined;
  resumeContextPanelPatch();
});
window.addEventListener('blur', () => {
  pendingNavPage = undefined;
  resumeContextPanelPatch();
});

app.addEventListener('pointerover', (event) => {
  const row = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action="select-thread"]');
  if (!row || !app.contains(row)) return;
  const related = event.relatedTarget as Node | null;
  if (related && row.contains(related)) return;
  prefetchHistoryPage(row.dataset.threadId ?? '');
});

app.addEventListener('pointerout', (event) => {
  const row = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-action="select-thread"]');
  if (!row || !app.contains(row)) return;
  const related = event.relatedTarget as Node | null;
  if (related && row.contains(related)) return;
  cancelPrefetchHistoryPage(row.dataset.threadId ?? '');
});

app.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : undefined;
  const combobox = catalogModelComboboxRoot();
  if (combobox && target && !combobox.contains(target)) {
    const list = combobox.querySelector<HTMLElement>('[data-catalog-model-list]');
    if (list && !list.hidden) setCatalogModelListOpen(false);
  }
  if (target?.classList.contains('settings-backdrop') && !settingsSaving) {
    closeSettings();
    return;
  }
  if (target?.classList.contains('project-picker-backdrop') && !projectPickerBusy) {
    closeProjectPicker();
    return;
  }
  const actionElement = target?.closest<HTMLElement>('[data-action]');
  const action = actionElement?.dataset.action;
  if (action === 'copy-timeline-item' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    void copyTimelineItem(actionElement.dataset.itemId ?? '', actionElement);
    return;
  }
  if (action === 'regenerate-timeline-item' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    regenerateTimelineItem(actionElement.dataset.itemId ?? '');
    return;
  }
  if (action === 'new-projectless-task') {
    event.preventDefault();
    if (workspaceChanging && !sessionWorkspaceSyncInFlight) return;
    projectPickerMode = 'new-task';
    projectPickerThreadId = '';
    projectPickerVisible = false;
    void continueProjectPickerAction(PROJECTLESS_ID, { persistNewTaskPreference: false });
    return;
  }
  if (action === 'copy-diagnosis-snippet' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const itemId = actionElement.dataset.itemId ?? '';
    const copyKind = actionElement.dataset.copyKind ?? 'full';
    const item = model.timeline.find((candidate) => candidate.itemId === itemId);
    if (!item?.body.trim()) return;
    const shortcuts = extractDiagnosisReportShortcuts(item.body);
    const textToCopy = copyKind === 'root-cause'
      ? (shortcuts.shortRootCause ?? item.body)
      : copyKind === 'rsi'
        ? (shortcuts.shortRsi ?? item.body)
        : item.body;
    const defaultText = copyKind === 'root-cause'
      ? '复制手打定位'
      : copyKind === 'rsi'
        ? '复制手打 RSI'
        : '复制脱敏报告';
    const labelSpan = actionElement.querySelector('span');
    void copyTimelineText(textToCopy).then(() => {
      if (!actionElement.isConnected) return;
      actionElement.dataset.copyState = 'copied';
      if (labelSpan) labelSpan.textContent = '已复制';
      setTimeout(() => {
        if (!actionElement.isConnected) return;
        delete actionElement.dataset.copyState;
        if (labelSpan) labelSpan.textContent = defaultText;
      }, 1500);
    }).catch(() => {});
    return;
  }
  if (action === 'start-diagnosis-fix-task' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const itemId = actionElement.dataset.itemId ?? '';
    const item = model.timeline.find((candidate) => candidate.itemId === itemId);
    if (!item?.body.trim()) return;
    const fixPrompt = buildDiagnosisFixTaskPrompt(item.body);
    clearHistoryCaches();
    parkForNewDraft();
    const draft = sessionController.selected();
    if (draft) {
      draft.promptDraft = fixPrompt;
    }
    render();
    requestAnimationFrame(() => {
      const composer = document.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
      if (composer) {
        composer.value = fixPrompt;
        composer.focus();
      }
    });
    return;
  }
  if (action === 'copy-artifact-path' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const artifactPath = actionElement.dataset.artifactPath ?? '';
    if (!artifactPath) return;
    const labelSpan = actionElement.querySelector('span');
    void copyTimelineText(artifactPath).then(() => {
      if (!actionElement.isConnected) return;
      actionElement.dataset.copyState = 'copied';
      if (labelSpan) labelSpan.textContent = '已复制';
      setTimeout(() => {
        if (!actionElement.isConnected) return;
        delete actionElement.dataset.copyState;
        if (labelSpan) labelSpan.textContent = '复制路径';
      }, 1500);
    }).catch(() => {});
    return;
  }
  if (action === 'start-diagnosis-rsi-task' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const itemId = actionElement.dataset.itemId ?? '';
    const item = model.timeline.find((candidate) => candidate.itemId === itemId);
    if (!item?.body.trim()) return;
    const rsiPrompt = buildDiagnosisRsiTaskPrompt(item.body);
    clearHistoryCaches();
    parkForNewDraft();
    const draft = sessionController.selected();
    if (draft) {
      draft.promptDraft = rsiPrompt;
    }
    render();
    requestAnimationFrame(() => {
      const composer = document.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
      if (composer) {
        composer.value = rsiPrompt;
        composer.focus();
      }
    });
    return;
  }
  if (action === 'propose-report-rsi-skill' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    if (!desktopBridge.isNative()) return;
    const itemId = actionElement.dataset.itemId ?? '';
    const item = model.timeline.find((candidate) => candidate.itemId === itemId);
    if (!item?.body.trim()) return;
    const draftPayload = buildRsiSkillDraftFromReport(item.body);
    const labelSpan = actionElement.querySelector('span');
    actionElement.disabled = true;
    void desktopBridge.skillAction('create', draftPayload).then(() => {
      taskActionNotice = `已保存待审核 Skill 草稿「${draftPayload.skillId}」（默认停用），请在「技能」页面人工审核后启用。`;
      if (actionElement.isConnected) {
        actionElement.dataset.actionState = 'done';
        if (labelSpan) labelSpan.textContent = '已存草稿';
      }
      render();
    }).catch((error) => {
      if (actionElement.isConnected) actionElement.disabled = false;
      taskActionNotice = `保存待审 Skill 失败：${compactError(error)}`;
      render();
    });
    return;
  }
  if (action === 'propose-report-rsi-memory' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    if (!desktopBridge.isNative()) return;
    const itemId = actionElement.dataset.itemId ?? '';
    const item = model.timeline.find((candidate) => candidate.itemId === itemId);
    if (!item?.body.trim()) return;
    const proposal = buildRsiMemoryProposalFromReport(item.body);
    const labelSpan = actionElement.querySelector('span');
    actionElement.disabled = true;
    void desktopBridge.memoryAction('propose', proposal).then(() => {
      taskActionNotice = '已提交 RSI 记忆提案（PROPOSED 待审核态），请在「记忆」页面核验后激活。';
      if (actionElement.isConnected) {
        actionElement.dataset.actionState = 'done';
        if (labelSpan) labelSpan.textContent = '已提议';
      }
      render();
    }).catch((error) => {
      if (actionElement.isConnected) actionElement.disabled = false;
      taskActionNotice = `提交记忆提案失败：${compactError(error)}`;
      render();
    });
    return;
  }
  if (action === 'open-artifact-path' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const artifactPath = actionElement.dataset.artifactPath ?? '';
    if (!artifactPath) return;
    void desktopBridge.openArtifactPath(artifactPath).catch((error) => {
      taskActionNotice = `无法打开产物：${compactError(error)}`;
      render();
    });
    return;
  }
  if (action === 'preview-inline-video' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const previewKey = actionElement.dataset.previewKey ?? '';
    const relativePath = actionElement.dataset.relativePath ?? '';
    if (!previewKey || !relativePath) return;
    const existing = inlineVideoPreviewUrls.get(previewKey);
    if (existing) {
      URL.revokeObjectURL(existing);
      inlineVideoPreviewUrls.delete(previewKey);
      render();
      return;
    }
    void desktopBridge.readWorkspaceMedia(relativePath).then((media) => {
      if (!media?.base64Data) {
        taskActionNotice = '无法在当前环境下内置播放该视频';
        render();
        return;
      }
      inlineVideoPreviewUrls.set(previewKey, base64ToBlobUrl(media.base64Data, media.mimeType));
      render();
    }).catch((error) => {
      taskActionNotice = `无法载入视频预览：${compactError(error)}`;
      render();
    });
    return;
  }
  if (action === 'preview-inline-artifact' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const previewKey = actionElement.dataset.previewKey ?? '';
    const relativePath = actionElement.dataset.relativePath ?? '';
    const kind = actionElement.dataset.previewKind === 'svg'
      ? 'svg'
      : actionElement.dataset.previewKind === 'image'
        ? 'image'
        : 'html';
    if (!previewKey || !relativePath) return;
    const existing = inlineArtifactPreviews.get(previewKey);
    if (existing) {
      if (existing.kind === 'image') URL.revokeObjectURL(existing.content);
      inlineArtifactPreviews.delete(previewKey);
      render();
      return;
    }
    if (kind === 'image') {
      void desktopBridge.readWorkspaceMedia(relativePath).then((media) => {
        if (!media?.base64Data) {
          taskActionNotice = '无法在当前环境下内置预览该图片';
          render();
          return;
        }
        inlineArtifactPreviews.set(previewKey, { kind: 'image', content: base64ToBlobUrl(media.base64Data, media.mimeType) });
        render();
      }).catch((error) => {
        taskActionNotice = `无法载入图片预览：${compactError(error)}`;
        render();
      });
    } else {
      void desktopBridge.readWorkspaceFile(relativePath).then((file) => {
        if (!file || file.binary) {
          taskActionNotice = '无法在当前环境下内置预览该文件';
          render();
          return;
        }
        if (kind === 'svg') {
          const safeSvg = sanitizeInlineDiagramSvg(file.content);
          if (!safeSvg) {
            taskActionNotice = '该 SVG 包含不安全内容或外部引用，已阻止内置渲染。';
            render();
            return;
          }
          inlineArtifactPreviews.set(previewKey, { kind: 'svg', content: safeSvg });
        } else {
          inlineArtifactPreviews.set(previewKey, { kind: 'html', content: file.content });
        }
        render();
      }).catch((error) => {
        taskActionNotice = `无法载入内置预览：${compactError(error)}`;
        render();
      });
    }
    return;
  }
  if (action === 'toggle-diagram-view' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const block = actionElement.closest('.markdown-diagram-block');
    if (!block) return;
    const stage = block.querySelector<HTMLElement>('.markdown-diagram-stage');
    const pre = block.querySelector<HTMLElement>('pre');
    if (!stage || !pre) return;
    const showingDiagram = !stage.hidden;
    stage.hidden = showingDiagram;
    pre.hidden = !showingDiagram;
    actionElement.setAttribute('data-diagram-view', showingDiagram ? 'source' : 'diagram');
    actionElement.textContent = showingDiagram ? '视图' : '源码';
    actionElement.title = showingDiagram ? '切换为图形视图' : '查看源码';
    actionElement.setAttribute('aria-label', showingDiagram ? '切换为图形视图' : '查看源码');
    return;
  }
  if (action === 'reveal-artifact-path' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const artifactPath = actionElement.dataset.artifactPath ?? '';
    if (!artifactPath) return;
    void desktopBridge.revealInFileManager(artifactPath).catch((error) => {
      taskActionNotice = `无法打开目录：${compactError(error)}`;
      render();
    });
    return;
  }
  if (action === 'copy-code-block' && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const codeText = actionElement.closest('.markdown-code-block')?.querySelector('pre code')?.textContent ?? '';
    if (!codeText) return;
    void copyTimelineText(codeText).then(() => {
      if (!actionElement.isConnected) return;
      actionElement.dataset.copyState = 'copied';
      actionElement.textContent = '已复制';
      actionElement.title = '已复制代码';
      actionElement.setAttribute('aria-label', '已复制代码');
      window.setTimeout(() => {
        if (!actionElement.isConnected) return;
        delete actionElement.dataset.copyState;
        actionElement.textContent = '复制';
        actionElement.title = '复制代码';
        actionElement.setAttribute('aria-label', '复制代码');
      }, 1500);
    }).catch(() => {
      if (!actionElement.isConnected) return;
      actionElement.dataset.copyState = 'error';
      actionElement.textContent = '失败';
      window.setTimeout(() => {
        if (!actionElement.isConnected) return;
        delete actionElement.dataset.copyState;
        actionElement.textContent = '复制';
      }, 1500);
    });
    return;
  }
  if (taskDiagnosisVisible && target?.matches('[data-diagnosis-backdrop]')) {
    closeTaskDiagnosisModal();
    return;
  }
  if (sessionStatsPanel && !target?.closest('[data-model-cache="composer"]')) {
    sessionStatsPanel = '';
    refreshComposerCache();
  }
  if (composerModelOpen && action !== 'toggle-composer-model' && action !== 'pick-composer-model' && !target?.closest('[data-composer-model]')) {
    composerModelOpen = false;
    syncComposerModelPicker();
  }
  if (composerReasoningOpen && action !== 'toggle-composer-reasoning' && action !== 'pick-composer-reasoning' && !target?.closest('[data-composer-reasoning]')) {
    composerReasoningOpen = false;
    syncComposerReasoningPicker();
  }
  if (action !== 'toggle-vision-model-list' && action !== 'pick-vision-model' && !target?.closest('[data-vision-model-combobox]')) {
    setVisionModelListOpen(false);
  }
  if (action === 'toggle-session-stats') {
    event.preventDefault();
    const panel = actionElement?.dataset.statsPanel;
    const next: SessionStatsPanel = panel === 'session' || panel === 'tokens' || panel === 'context' ? panel : '';
    sessionStatsPanel = sessionStatsPanel === next ? '' : next;
    refreshComposerCache();
    return;
  }
  if (action === 'toggle-composer-model') {
    event.preventDefault();
    composerReasoningOpen = false;
    composerModelOpen = !composerModelOpen;
    syncComposerModelPicker();
    if (composerModelOpen && !catalogLoaded && !catalogLoading) void loadProviderCatalog();
    return;
  }
  if (action === 'pick-composer-model') {
    event.preventDefault();
    const modelId = actionElement?.dataset.modelId ?? '';
    if (modelId) selectComposerModel(modelId);
    else { composerModelOpen = false; syncComposerModelPicker(); }
    return;
  }
  if (action === 'toggle-composer-reasoning') {
    event.preventDefault();
    composerModelOpen = false;
    composerReasoningOpen = !composerReasoningOpen;
    syncComposerModelPicker();
    return;
  }
  if (action === 'pick-composer-reasoning') {
    event.preventDefault();
    const effort = actionElement?.dataset.reasoningEffort ?? '';
    if (effort) selectComposerReasoningEffort(effort);
    else { composerReasoningOpen = false; syncComposerReasoningPicker(); }
    return;
  }
  if (action === 'access-mode' && actionElement instanceof HTMLElement) {
    accessControls.open(actionElement);
    return;
  }
  if (action === 'toggle-experimental-cells') {
    const input = actionElement?.querySelector<HTMLInputElement>('input[type="checkbox"]')
      ?? (actionElement instanceof HTMLInputElement ? actionElement : undefined);
    if (!input || input.disabled) return;
    const turningOn = input.checked;
    if (turningOn) {
      input.checked = desktopCellsSettings.experimentalCodeCells;
      confirmExperimentalCells();
    } else {
      void saveDesktopCellsSettings(false);
    }
    return;
  }
  if (action === 'view-cell-journal') {
    const path = actionElement?.closest('.timeline-cell-unknown')?.querySelector<HTMLElement>('.cell-journal-path');
    path?.focus();
    return;
  }
  if (action === 'fetch-provider-models') {
    void fetchProviderCatalog();
    return;
  }
  if (action === 'apply-image-preset') {
    event.preventDefault();
    const presetId = actionElement?.dataset.presetId ?? '';
    const preset = IMAGE_GENERATION_PRESETS.find((item) => item.id === presetId);
    const form = app?.querySelector<HTMLFormElement>('[data-form="model-settings"]');
    if (preset && form) {
      const enabledEl = form.querySelector<HTMLSelectElement>('[data-role="image-gen-enabled"]');
      const baseEl = form.querySelector<HTMLInputElement>('[data-role="image-gen-base-url"]');
      const modelEl = form.querySelector<HTMLInputElement>('[data-role="image-gen-model"]');
      const envEl = form.querySelector<HTMLInputElement>('[data-role="image-gen-api-key-env"]');
      const refEl = form.querySelector<HTMLSelectElement>('[data-role="image-gen-ref-mode"]');
      if (enabledEl) enabledEl.value = 'true';
      if (baseEl) baseEl.value = preset.baseURL;
      if (modelEl) modelEl.value = preset.model;
      if (envEl) envEl.value = preset.apiKeyEnv;
      if (refEl) refEl.value = preset.refMode;
      imageSecretClearRequested = false;
      captureSettingsDraft();
      settingsSaved = false;
      app?.querySelector('.settings-message-success')?.remove();
      void refreshImageSecretStatus(preset.apiKeyEnv);
    }
    return;
  }
  if (action === 'clear-image-secret') {
    event.preventDefault();
    imageSecretClearRequested = true;
    captureSettingsDraft();
    settingsSaved = false;
    render();
    return;
  }
  if (action === 'toggle-catalog-model-list') {
    event.preventDefault();
    setVisionModelListOpen(false);
    const list = catalogModelComboboxRoot()?.querySelector<HTMLElement>('[data-catalog-model-list]');
    setCatalogModelListOpen(Boolean(list?.hidden));
    return;
  }
  if (action === 'pick-catalog-model') {
    event.preventDefault();
    const modelId = actionElement?.dataset.modelId ?? '';
    if (modelId) pickCatalogModel(modelId);
    return;
  }
  if (action === 'toggle-vision-model-list') {
    event.preventDefault();
    setCatalogModelListOpen(false);
    const list = visionModelComboboxRoot()?.querySelector<HTMLElement>('[data-vision-model-list]');
    setVisionModelListOpen(Boolean(list?.hidden));
    return;
  }
  if (action === 'pick-vision-model') {
    event.preventDefault();
    const modelId = actionElement?.dataset.modelId ?? '';
    pickVisionModel(modelId);
    return;
  }
  if (action === 'settings-section') {
    const section = actionElement?.dataset.section;
    if (section && Object.prototype.hasOwnProperty.call(settingsSections, section)) {
      settingsSection = section as SettingsSection;
      settingsSearch = '';
      const search = app.querySelector<HTMLInputElement>('.settings-search');
      if (search) search.value = '';
      // Tab switches don't re-render; refresh just the routing panel so the
      // one-time pin notice is taken and shown. Clicks are delegated on app,
      // so the replaced markup needs no handler rebinding.
      if (settingsSection === 'routing') {
        const panel = app.querySelector<HTMLElement>('#settings-panel-routing');
        if (panel) {
          panel.outerHTML = renderRoutingSettingsPanel();
          // Same icon hydration patchLiveRegion uses, scoped to the new panel.
          const fresh = app.querySelector<HTMLElement>('#settings-panel-routing');
          if (fresh) historyIcons(fresh);
        }
      }
      if (settingsSection === 'storage') {
        void refreshStorageCapacity();
      }
      if (settingsSection === 'connectors' && !connectorsLoading) {
        if (!connectorsLoaded || connectorsList.length === 0) void refreshConnectorsPanel();
        else patchConnectorsSettingsPanel();
      }
      syncSettingsView();
      const content = app.querySelector('.settings-main');
      if (content) content.scrollTop = 0;
    }
    return;
  }
  if (action === 'connector-refresh') {
    void refreshConnectorsPanel();
    return;
  }
  if (action === 'connector-new') {
    connectorsError = '';
    connectorsNotice = '';
    connectorEditor = createEmptyConnectorDraft('github');
    patchConnectorsSettingsPanel();
    return;
  }
  if (action === 'connector-template') {
    const templateId = actionElement?.dataset.templateId ?? '';
    const found = connectorTemplates.find((item) => item.templateId === templateId);
    if (found) {
      connectorsError = '';
      connectorsNotice = '';
      connectorEditor = createDraftFromTemplate(found);
      patchConnectorsSettingsPanel();
    }
    return;
  }
  if (action === 'connector-edit') {
    const connectorId = actionElement?.dataset.connectorId ?? '';
    const found = connectorsList.find((item) => item.id === connectorId);
    if (found) {
      connectorsError = '';
      connectorsNotice = '';
      connectorEditor = createDraftFromRecord(found);
      patchConnectorsSettingsPanel();
    }
    return;
  }
  if (action === 'connector-cancel') {
    connectorEditor = undefined;
    connectorsError = '';
    patchConnectorsSettingsPanel();
    return;
  }
  if (action === 'connector-save') {
    if (!connectorEditor || connectorsSaving) return;
    void (async () => {
      connectorsError = '';
      connectorsNotice = '';
      let built;
      try {
        built = buildConnectorPayloadFromDraft(connectorEditor!);
      } catch (error) {
        connectorsError = error instanceof Error ? error.message : String(error);
        patchConnectorsSettingsPanel();
        return;
      }
      connectorsSaving = true;
      patchConnectorsSettingsPanel();
      try {
        const op = connectorEditor!.mode === 'edit' ? 'update' : 'create';
        await desktopBridge.connectorAction(op, {
          connectorId: connectorEditor!.mode === 'edit' ? connectorEditor!.originalId : String(built.config.id ?? ''),
          config: built.config,
          secretValue: built.secretValue
        });
        connectorEditor = undefined;
        connectorsNotice = op === 'create' ? '连接器已添加，下一次任务将自动加载。' : '连接器配置已更新。';
        await refreshConnectorsPanel();
      } catch (error) {
        connectorsError = compactError(error);
      } finally {
        connectorsSaving = false;
        patchConnectorsSettingsPanel();
      }
    })();
    return;
  }
  if (action === 'connector-toggle') {
    const connectorId = actionElement?.dataset.connectorId ?? '';
    const currentlyEnabled = actionElement?.dataset.connectorEnabled !== 'false';
    if (!connectorId || connectorsSaving) return;
    void (async () => {
      connectorsSaving = true;
      connectorsError = '';
      connectorsNotice = '';
      patchConnectorsSettingsPanel();
      try {
        await desktopBridge.connectorAction(currentlyEnabled ? 'disable' : 'enable', { connectorId });
        connectorsNotice = currentlyEnabled ? `已停用连接器 ${connectorId}。` : `已启用连接器 ${connectorId}。`;
        await refreshConnectorsPanel();
      } catch (error) {
        connectorsError = compactError(error);
      } finally {
        connectorsSaving = false;
        patchConnectorsSettingsPanel();
      }
    })();
    return;
  }
  if (action === 'connector-test') {
    const connectorId = actionElement?.dataset.connectorId ?? '';
    if (!connectorId || connectorsTestingId) return;
    void (async () => {
      connectorsTestingId = connectorId;
      connectorsError = '';
      connectorsNotice = '';
      patchConnectorsSettingsPanel();
      try {
        const res = await desktopBridge.connectorAction('test', { connectorId });
        if (res.test) {
          connectorTestResults = { ...connectorTestResults, [connectorId]: res.test };
        }
      } catch (error) {
        connectorsError = compactError(error);
      } finally {
        connectorsTestingId = undefined;
        patchConnectorsSettingsPanel();
      }
    })();
    return;
  }
  if (action === 'connector-delete') {
    const connectorId = actionElement?.dataset.connectorId ?? '';
    if (!connectorId || connectorsSaving) return;
    void (async () => {
      connectorsSaving = true;
      connectorsError = '';
      connectorsNotice = '';
      patchConnectorsSettingsPanel();
      try {
        await desktopBridge.connectorAction('delete', { connectorId });
        if (connectorEditor?.originalId === connectorId) connectorEditor = undefined;
        const nextResults = { ...connectorTestResults };
        delete nextResults[connectorId];
        connectorTestResults = nextResults;
        connectorsNotice = `已删除连接器 ${connectorId} 及其本地凭据。`;
        await refreshConnectorsPanel();
      } catch (error) {
        connectorsError = compactError(error);
      } finally {
        connectorsSaving = false;
        patchConnectorsSettingsPanel();
      }
    })();
    return;
  }
  if (action === 'close-project-picker') {
    closeProjectPicker();
    return;
  }
  if (action === 'cancel-project-name') {
    projectNameDialog = undefined;
    projectNameError = '';
    render();
    return;
  }
  if (action === 'edit-project') {
    beginProjectEdit(actionElement?.dataset.projectId ?? '');
    return;
  }
  if (action === 'cancel-project-edit') {
    projectEditDialog = undefined;
    render();
    return;
  }
  if (action === 'save-project-edit') {
    saveProjectEdit();
    return;
  }
  if (action === 'add-project-target') {
    void addProjectTarget(actionElement?.dataset.projectId ?? '');
    return;
  }
  if (action === 'remove-project-target') {
    removeProjectTarget(actionElement?.dataset.projectId ?? '', Number(actionElement?.dataset.targetIndex ?? -1));
    return;
  }
  if (action === 'save-project-name') {
    finishProjectNameDialog(projectNameDialog?.draftName ?? '');
    return;
  }
  if (action === 'skip-project-name') {
    finishProjectNameDialog(projectNameDialog?.suggestedName ?? '');
    return;
  }
  if (action === 'toggle-project-section') {
    projectsSectionCollapsed = !projectsSectionCollapsed;
    try { localStorage.setItem('hmcodex.projectsSectionCollapsed', String(projectsSectionCollapsed)); } catch { /* storage may be unavailable */ }
    const projectList = app.querySelector<HTMLElement>('[data-region="thread-list"]');
    const toggle = actionElement;
    if (projectList) {
      projectList.hidden = projectsSectionCollapsed;
      projectList.classList.toggle('project-list-collapsed', projectsSectionCollapsed);
    }
    toggle?.setAttribute('aria-expanded', String(!projectsSectionCollapsed));
    if (toggle) {
      const icon = toggle.querySelector('svg');
      if (icon) icon.outerHTML = `<i data-lucide="${projectsSectionCollapsed ? 'chevron-right' : 'chevron-down'}"></i>`;
      historyIcons(toggle);
    }
    return;
  }
  if (action === 'toggle-project') {
    if (actionElement) toggleProjectExpansion(actionElement);
    return;
  }
  if (action === 'select-new-task-project') {
    void continueProjectPickerAction(actionElement?.dataset.projectId ?? PROJECTLESS_ID);
    return;
  }
  if (action === 'add-project') {
    const fromPicker = projectPickerVisible;
    const pickerMode = projectPickerMode;
    const pickerThreadId = projectPickerThreadId;
    projectPickerVisible = false;
    render();
    void (async () => {
      const opened = await openWorkspace();
      if (!opened) return;
      const followUp = !fromPicker
        ? undefined
        : pickerMode === 'draft-project'
          ? { mode: 'draft-project' as const, threadId: '' }
          : pickerMode === 'new-task'
            ? { mode: 'new-task' as const, threadId: '' }
            : pickerThreadId ? { mode: 'select-thread' as const, threadId: pickerThreadId } : undefined;
      showProjectNameDialog(followUp);
    })();
    return;
  }
  if (action === 'navigate' || action === 'new-task' || action === 'select-thread') navigationTouched = true;
  if (action === 'history-older') { void loadOlderHistory(); return; }
  if (action) console.info('[ui-action]', action, { running, activeRun: model.activeRun?.runId, state: model.activeRun?.state });
  if (action === 'navigate') {
    openNavigationPage(actionElement?.dataset.page ?? 'workbench');
    return;
  }
  if (action === 'focus-evidence') {
    const ref = actionElement?.dataset.evidenceRef ?? '';
    const target = resolveEvidenceTarget(ref);
    if (!target) return;
    historyView = undefined;
    focusedRunId = target.runId ?? null;
    activePage = 'workbench';
    render();
    requestAnimationFrame(() => { const node = app.querySelector<HTMLElement>('[data-item-id="' + CSS.escape(target.itemId) + '"]'); node?.querySelectorAll<HTMLDetailsElement>('details').forEach(d => d.open = true); node?.scrollIntoView({ block: 'center' }); });
    return;
  }
  if (action === 'focus-run') { historyView = undefined; focusedRunId = actionElement?.dataset.runId ?? null; activePage = 'workbench'; localStorage.setItem('hmcodex.activePage', 'workbench'); if (focusedRunId) localStorage.setItem('hmcodex.focusedRunId', focusedRunId); else localStorage.removeItem('hmcodex.focusedRunId'); render(); return; }
  if (action === 'clear-run-focus') { focusedRunId = null; localStorage.removeItem('hmcodex.focusedRunId'); render(); return; }
  if (action === 'memory-page') { const delta = Number(actionElement?.dataset.delta); if (delta === 1 || delta === -1) memoryPage = Math.max(1, memoryPage + delta); render(); return; }
  if (action === 'memory-record-page') { const delta = Number(actionElement?.dataset.delta); if (delta === 1 || delta === -1) memoryRecordPage = Math.max(1, memoryRecordPage + delta); render(); return; }
  if (action === 'view-memory-records') {
    activePage = 'memory';
    localStorage.setItem('hmcodex.activePage', activePage);
    render();
    requestAnimationFrame(() => {
      const section = app.querySelector<HTMLDetailsElement>('[data-disclosure-id="memory-records:page"]');
      if (!section) return;
      section.open = true;
      contextDisclosureState.set('memory-records:page', true);
      section.scrollIntoView({ block: 'start' });
      section.querySelector('summary')?.focus({ preventScroll: true });
    });
    return;
  }
  if (action === 'memory-edit') {
    const memoryId = actionElement?.dataset.memoryId;
    if (pendingMemoryActions.has(memoryId ?? '') || memoryActionsAwaitingRefresh.has(memoryId ?? '')) return;
    const memory = model.memories.find((candidate) => candidate.memoryId === memoryId);
    if (!memory) return;
    const orderedMemories = experienceMemories().slice().sort((a, b) => b.updatedAtMs - a.updatedAtMs || a.memoryId.localeCompare(b.memoryId));
    const memoryIndex = orderedMemories.findIndex(item => item.memoryId === memoryId);
    if (memoryIndex < 0) return;
    memoryPage = Math.floor(memoryIndex / 8) + 1;
    memoryEditState = { memoryId: memory.memoryId, statement: memory.statement, scope: memory.scope, confidence: String(memory.confidence), sourceEventIds: (memory.sourceEventIds ?? []).join(', '), sensitivity: memory.sensitivity ?? 'INTERNAL' };
    memoryEditError = '';
    activePage = 'memory';
    localStorage.setItem('hmcodex.activePage', 'memory');
    render();
    requestAnimationFrame(() => app.querySelector<HTMLTextAreaElement>('[data-form="memory-edit"] textarea[name="statement"]')?.focus());
    return;
  }
  if (action === 'memory-edit-cancel') { memoryEditState = undefined; memoryEditError = ''; render(); return; }
  if (action === 'runs-page') { const delta = Number(actionElement?.dataset.delta ?? 0); if (delta && runsPage + delta >= 1) runsPage += delta; render(); return; }
  if (action === 'run-recovery-check') void runRecoveryCheck();
  if (action === 'cancel-recovery-approval' || action === 'revoke-recovery-lease') { void runRecoveryRecordAction(actionElement!); return; }
  if (action === 'view-recovery-record') {
    activePage = 'safety';
    localStorage.setItem('hmcodex.activePage', 'safety');
    contextVisible = true;
    render();
    requestAnimationFrame(() => app.querySelector('.execution-state-section')?.scrollIntoView({ block: 'center' }));
    return;
  }
  if (action === 'export-data') void exportData(actionElement?.dataset.scope ?? 'all');
  if (action === 'open-workspace') void openWorkspace();
  if (action === 'view-route-reason') {
    if ((actionElement as HTMLButtonElement | null)?.disabled) return;
    routingSettingsRunId = actionElement?.dataset.runId || undefined;
    settingsSection = 'routing';
    void openSettings();
    return;
  }
  if (action === 'routing-select-run') {
    routingSettingsRunId = actionElement?.dataset.runId || undefined;
    render();
    return;
  }
  if (action === 'open-settings') void openSettings();
  if (action === 'open-schedules') {
    openNavigationPage('schedules');
    void refreshSchedulesList();
    return;
  }
  if (action === 'schedule-refresh') {
    schedulesNotice = '';
    void refreshSchedulesList();
    return;
  }
  if (action === 'schedule-new') {
    scheduleDraft = createEmptyScheduleDraft(model.workspace.rootPath ?? '');
    scheduleFormError = '';
    schedulesNotice = '';
    scheduleFormOpen = true;
    render();
    return;
  }
  if (action === 'schedule-template') {
    const tplId = actionElement?.dataset.templateId ?? '';
    const tpl = SCHEDULE_TEMPLATES.find((item) => item.templateId === tplId);
    if (!tpl) return;
    scheduleDraft = createScheduleDraftFromTemplate(tpl, model.workspace.rootPath ?? '');
    scheduleFormError = '';
    schedulesNotice = '';
    scheduleFormOpen = true;
    render();
    return;
  }
  if (action === 'schedule-cancel-form') {
    scheduleFormOpen = false;
    scheduleFormError = '';
    render();
    return;
  }
  if (action === 'schedule-toggle-day') {
    captureScheduleFormDraft();
    const day = Number(actionElement?.dataset.day);
    if (Number.isInteger(day) && day >= 0 && day <= 6) {
      const exists = scheduleDraft.daysOfWeek.includes(day);
      scheduleDraft = {
        ...scheduleDraft,
        daysOfWeek: exists
          ? scheduleDraft.daysOfWeek.filter((d) => d !== day)
          : [...scheduleDraft.daysOfWeek, day].sort((a, b) => a - b)
      };
      render();
    }
    return;
  }
  if (action === 'schedule-toggle-history') {
    const id = actionElement?.dataset.scheduleId ?? '';
    if (id) {
      if (scheduleExpandedHistoryIds.has(id)) scheduleExpandedHistoryIds.delete(id);
      else scheduleExpandedHistoryIds.add(id);
      render();
    }
    return;
  }
  if (action === 'schedule-edit') {
    const id = actionElement?.dataset.scheduleId ?? '';
    const record = schedulesList.find((item) => item.id === id);
    if (!record) return;
    scheduleDraft = createDraftFromSchedule(record);
    scheduleFormError = '';
    schedulesNotice = '';
    scheduleFormOpen = true;
    render();
    return;
  }
  if (action === 'schedule-toggle-enabled') {
    const id = actionElement?.dataset.scheduleId ?? '';
    const enable = actionElement?.dataset.enabled === 'true';
    if (!id || schedulesBusy) return;
    schedulesBusy = true;
    schedulesError = '';
    render();
    void (async () => {
      try {
        await desktopBridge.scheduleAction(enable ? 'enable' : 'disable', { scheduleId: id });
        schedulesNotice = enable ? '已启用定时任务。' : '已暂停定时任务。';
        await refreshSchedulesList();
      } catch (error) {
        schedulesError = compactError(error);
      } finally {
        schedulesBusy = false;
        render();
      }
    })();
    return;
  }
  if (action === 'schedule-delete') {
    const id = actionElement?.dataset.scheduleId ?? '';
    if (!id || schedulesBusy) return;
    schedulesBusy = true;
    schedulesError = '';
    render();
    void (async () => {
      try {
        await desktopBridge.scheduleAction('delete', { scheduleId: id });
        schedulesNotice = '已删除定时任务。';
        scheduleExpandedHistoryIds.delete(id);
        await refreshSchedulesList();
      } catch (error) {
        schedulesError = compactError(error);
      } finally {
        schedulesBusy = false;
        render();
      }
    })();
    return;
  }
  if (action === 'schedule-run-now') {
    const id = actionElement?.dataset.scheduleId ?? '';
    if (!id || schedulesBusy) return;
    schedulesBusy = true;
    schedulesError = '';
    schedulesNotice = '';
    render();
    void (async () => {
      try {
        const claimed = await desktopBridge.scheduleAction('claim-manual', { scheduleId: id });
        if (claimed?.schedule && claimed?.claimId) {
          schedulesNotice = `已在后台启动定时任务「${claimed.schedule.name}」，可随时在左侧列表或点击「查看对话」跟进。`;
          void launchScheduledTaskInBackground(claimed.schedule, claimed.claimId);
        }
        await refreshSchedulesList();
      } catch (error) {
        schedulesError = compactError(error);
      } finally {
        schedulesBusy = false;
        render();
      }
    })();
    return;
  }
  if (action === 'schedule-open-thread') {
    const threadId = actionElement?.dataset.threadId ?? '';
    const scheduleId = actionElement?.dataset.scheduleId ?? '';
    const liveSessionId = scheduleId ? activeScheduleSessions.get(scheduleId) : undefined;
    const liveSession = liveSessionId ? sessionController.forClientSessionId(liveSessionId) : undefined;
    if (liveSessionId && liveSession) {
      if (switchSession(liveSessionId)) {
        const boundProjectId = sessionProjectId(liveSession);
        if (boundProjectId !== PROJECTLESS_ID) rememberActiveBoundProject(boundProjectId);
      }
      return;
    }
    if (threadId) {
      const thread = model.threads.find((item) => item.id === threadId);
      if (thread) rememberActiveBoundProject(sidebarProjectId(thread));
      activePage = 'workbench';
      try { localStorage.setItem('hmcodex.activePage', 'workbench'); } catch { /* storage may be unavailable */ }
      void selectThread(threadId);
    }
    return;
  }
  if (action === 'open-task-diagnosis') {
    void openTaskDiagnosisModal({
      threadId: actionElement?.dataset.threadId,
      runId: actionElement?.dataset.runId
    });
    return;
  }
  if (action === 'open-rsi-cohort') {
    void openTaskDiagnosisModal({ initialFilter: 'rsi_cohort' });
    return;
  }
  if (action === 'close-task-diagnosis') {
    closeTaskDiagnosisModal();
    return;
  }
  if (action === 'diagnosis-filter') {
    const nextFilter = actionElement?.dataset.filter as TaskDiagnosisFilter | undefined;
    if (nextFilter && ['all', 'errors', 'attention', 'error_code', 'current_project', 'rsi_cohort'].includes(nextFilter)) {
      taskDiagnosisFilter = nextFilter;
      if (nextFilter !== 'error_code') taskDiagnosisErrorCode = '';
      if (nextFilter === 'rsi_cohort') {
        void loadTaskDiagnosisRsiSummary();
      } else {
        const list = filteredDiagnosisThreads();
        if (list.length > 0 && !list.some((item) => item.id === taskDiagnosisSelectedThreadId)) {
          taskDiagnosisSelectedThreadId = list[0].id;
          taskDiagnosisSelectedRunId = '';
          void loadTaskDiagnosisPreview(taskDiagnosisSelectedThreadId);
        }
      }
      render();
    }
    return;
  }
  if (action === 'diagnosis-copy-rsi-summary') {
    const md = taskDiagnosisRsiSummary?.summaryMarkdown?.trim();
    if (md) {
      void copyTimelineText(md).then(() => {
        taskDiagnosisNotice = '已复制脱敏跨任务 RSI 聚合报告。';
        render();
      }).catch((error) => {
        taskDiagnosisNotice = `复制失败：${compactError(error)}`;
        render();
      });
    }
    return;
  }
  if ((action === 'rsi-card-start-task' || action === 'rsi-card-save-skill' || action === 'rsi-card-propose-memory' || action === 'rsi-card-copy-offloop') && actionElement instanceof HTMLButtonElement) {
    event.preventDefault();
    const source = actionElement.dataset.rsiSource;
    const index = Number(actionElement.dataset.rsiIndex);
    const list: Array<TaskDiagnosticRsiSuggestion | TaskDiagnosticRsiCohortItem> = source === 'cohort'
      ? (taskDiagnosisRsiSummary?.rsiBacklog ?? [])
      : summarizeDiagnosticPreview(taskDiagnosisPreview).rsiSuggestions;
    const targetItem = Number.isInteger(index) && index >= 0 ? list[index] : undefined;
    if (!targetItem) return;
    const cohortItem = source === 'cohort' ? (targetItem as TaskDiagnosticRsiCohortItem) : undefined;
    const cohortCtx = cohortItem
      ? { affectedThreadCount: cohortItem.affectedThreadCount, impactScore: cohortItem.impactScore }
      : undefined;
    if (action === 'rsi-card-start-task') {
      const evolutionPrompt = buildDiagnosisRsiTaskPrompt(targetItem);
      closeTaskDiagnosisModal();
      clearHistoryCaches();
      parkForNewDraft();
      const draft = sessionController.selected();
      if (draft) {
        draft.promptDraft = evolutionPrompt;
      }
      render();
      requestAnimationFrame(() => {
        const composer = document.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
        if (composer) {
          composer.value = evolutionPrompt;
          composer.focus();
        }
      });
      return;
    }
    if (action === 'rsi-card-save-skill') {
      if (!desktopBridge.isNative()) return;
      const skillDraft = buildRsiSkillDraftFromSuggestion(targetItem, cohortCtx);
      actionElement.disabled = true;
      void desktopBridge.skillAction('create', skillDraft).then(() => {
        taskDiagnosisNotice = `已保存待审 Skill 草稿「${skillDraft.skillId}」（默认停用），请在「技能」页面人工审核启用。`;
        actionElement.dataset.actionState = 'done';
        actionElement.textContent = '已存草稿';
        const statusEl = app.querySelector<HTMLElement>('.diagnosis-footer-note');
        if (statusEl) statusEl.textContent = taskDiagnosisNotice;
      }).catch((error) => {
        actionElement.disabled = false;
        taskDiagnosisNotice = `保存待审 Skill 失败：${compactError(error)}`;
        const statusEl = app.querySelector<HTMLElement>('.diagnosis-footer-note');
        if (statusEl) statusEl.textContent = taskDiagnosisNotice;
      });
      return;
    }
    if (action === 'rsi-card-propose-memory') {
      if (!desktopBridge.isNative()) return;
      const proposal = buildRsiMemoryProposalFromSuggestion(targetItem);
      actionElement.disabled = true;
      void desktopBridge.memoryAction('propose', proposal).then(() => {
        taskDiagnosisNotice = '已提交 RSI 记忆提案（PROPOSED 待审核态），请在「记忆」页面核验激活。';
        actionElement.dataset.actionState = 'done';
        actionElement.textContent = '已提议';
        const statusEl = app.querySelector<HTMLElement>('.diagnosis-footer-note');
        if (statusEl) statusEl.textContent = taskDiagnosisNotice;
      }).catch((error) => {
        actionElement.disabled = false;
        taskDiagnosisNotice = `提交记忆提案失败：${compactError(error)}`;
        const statusEl = app.querySelector<HTMLElement>('.diagnosis-footer-note');
        if (statusEl) statusEl.textContent = taskDiagnosisNotice;
      });
      return;
    }
    if (action === 'rsi-card-copy-offloop') {
      const cardText = formatRsiOffloopCandidateCard(targetItem, cohortCtx);
      void copyTimelineText(cardText).then(() => {
        taskDiagnosisNotice = '已复制脱敏 Offloop 候选评审卡片（仅供人工 PR 闸评审）。';
        actionElement.dataset.actionState = 'done';
        actionElement.textContent = '已复制';
        const statusEl = app.querySelector<HTMLElement>('.diagnosis-footer-note');
        if (statusEl) statusEl.textContent = taskDiagnosisNotice;
      }).catch((error) => {
        taskDiagnosisNotice = `复制 Offloop 卡片失败：${compactError(error)}`;
        const statusEl = app.querySelector<HTMLElement>('.diagnosis-footer-note');
        if (statusEl) statusEl.textContent = taskDiagnosisNotice;
      });
      return;
    }
  }
  if (action === 'diagnosis-error-code') {
    const nextCode = (actionElement?.dataset.errorCode ?? '').trim();
    if (nextCode) {
      taskDiagnosisFilter = 'error_code';
      taskDiagnosisErrorCode = taskDiagnosisErrorCode === nextCode ? '' : nextCode;
      const list = filteredDiagnosisThreads();
      if (list.length > 0 && !list.some((item) => item.id === taskDiagnosisSelectedThreadId)) {
        taskDiagnosisSelectedThreadId = list[0].id;
        taskDiagnosisSelectedRunId = '';
        void loadTaskDiagnosisPreview(taskDiagnosisSelectedThreadId);
      }
      syncTaskDiagnosisFilterTabs();
      syncTaskDiagnosisErrorCodes();
      syncTaskDiagnosisList();
      const startBtn = app.querySelector<HTMLButtonElement>('[data-action="start-task-diagnosis"]');
      if (startBtn) startBtn.disabled = !Boolean(taskDiagnosisSelectedThreadId || taskDiagnosisSelectedRunId);
    }
    return;
  }
  if (action === 'diagnosis-clear-error-code') {
    if (taskDiagnosisErrorCode) {
      taskDiagnosisErrorCode = '';
      const list = filteredDiagnosisThreads();
      if (list.length > 0 && !list.some((item) => item.id === taskDiagnosisSelectedThreadId)) {
        taskDiagnosisSelectedThreadId = list[0].id;
        taskDiagnosisSelectedRunId = '';
        void loadTaskDiagnosisPreview(taskDiagnosisSelectedThreadId);
      }
      syncTaskDiagnosisFilterTabs();
      syncTaskDiagnosisErrorCodes();
      syncTaskDiagnosisList();
    }
    return;
  }
  if (action === 'diagnosis-select-thread') {
    const nextThreadId = actionElement?.dataset.threadId ?? '';
    if (nextThreadId) {
      if (taskDiagnosisFilter === 'rsi_cohort') {
        taskDiagnosisFilter = 'all';
        syncTaskDiagnosisFilterTabs();
      }
      taskDiagnosisSelectedThreadId = nextThreadId;
      taskDiagnosisSelectedRunId = '';
      syncTaskDiagnosisList();
      void loadTaskDiagnosisPreview(nextThreadId);
      const startBtn = app.querySelector<HTMLButtonElement>('[data-action="start-task-diagnosis"]');
      if (startBtn) startBtn.disabled = false;
    }
    return;
  }
  if (action === 'diagnosis-depth') {
    const nextDepth = actionElement?.dataset.depth as TaskDiagnosisDepth | undefined;
    if (nextDepth === 'standard' || nextDepth === 'deep') {
      taskDiagnosisDepth = nextDepth;
      render();
    }
    return;
  }
  if (action === 'diagnosis-attach-image') {
    app.querySelector<HTMLInputElement>('[data-role="diagnosis-image-input"]')?.click();
    return;
  }
  if (action === 'diagnosis-remove-image') {
    const attachmentId = actionElement?.dataset.attachmentId ?? '';
    taskDiagnosisImages = taskDiagnosisImages.filter((item) => item.id !== attachmentId);
    render();
    return;
  }
  if (action === 'diagnosis-copy-offline') {
    void copyOfflineDiagnosisSummary();
    return;
  }
  if (action === 'start-task-diagnosis') {
    void startTaskDiagnosisRun();
    return;
  }
  if (action === 'archive-stale-events') {
    void runStorageArchiveAndVacuum();
    return;
  }
  if (action === 'close-settings' && !settingsSaving) {
    closeSettings();
  }
  if (action === 'toggle-mode') return;
  if (action === 'answer-clarification') {
    const waiting = activeClarification();
    const requestId = actionElement?.dataset.requestId ?? '';
    const optionId = actionElement?.dataset.optionId ?? '';
    if (!waiting || waiting.requestId !== requestId || waiting.submitting) return;
    const reply = clarificationReply(waiting, { optionId });
    if (!reply.ok) {
      composerPromptError = reply.error;
      render();
      return;
    }
    composerPromptError = '';
    void sendClarification(waiting, reply);
    return;
  }
  const confirmationBtn = (event.target as Element).closest<HTMLElement>('[data-confirmation]');
  if (confirmationBtn && confirmationBtn.closest('[data-inline-approval-confirm]')) {
    const choice = confirmationBtn.dataset.confirmation;
    const requestId = confirmationBtn.dataset.approvalId ?? inlineApprovalConfirmation?.requestId ?? '';
    if (choice === 'back') {
      closeInlineApprovalConfirmation(requestId);
      return;
    }
    const approval = model.approvals.find((item) => item.requestId === requestId);
    if (approval?.state === 'REQUESTED' && (choice === 'approve' || choice === 'reject')) {
      inlineApprovalConfirmation = undefined;
      dispatchApproval(approval.requestId, choice === 'approve', approval.requestDigest);
    } else {
      closeInlineApprovalConfirmation(requestId);
    }
    return;
  }
  if (action === 'scroll-to-approval') {
    const requestId = actionElement?.dataset.approvalId ?? '';
    const card = requestId
      ? app.querySelector<HTMLElement>(`[data-live-region="approvals"] [data-approval-id="${CSS.escape(requestId)}"]`)
      : app.querySelector<HTMLElement>('[data-live-region="approvals"] .approval-card');
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'end' });
      const transcript = app.querySelector<HTMLElement>('.transcript');
      if (transcript) {
        transcriptStick = true;
        syncApprovalBanner();
      }
    }
    return;
  }
  if (action === 'resolve-approval') {
    update(expireRequestedApprovals(model));
    const requestId = actionElement?.dataset.approvalId ?? '';
    const approval = model.approvals.find((item) => item.requestId === requestId);
    const approved = actionElement?.dataset.approved === 'true';
    const alwaysAllow = actionElement?.dataset.alwaysAllow === 'true';
    const allowForTask = actionElement?.dataset.allowForTask === 'true';
    if (approval?.state === 'REQUESTED' && requestId && !pendingApprovalResolutions.has(requestId)) {
      if (alwaysAllow && (!approved || !approval.canAlwaysAllow)) return;
      if (allowForTask && (!approved || !approval.canAllowForTask)) return;
      if (approved && !alwaysAllow && !allowForTask && approvalRequiresSecondConfirmation(approval)) {
        openInlineApprovalConfirmation(approval);
      } else {
        dispatchApproval(requestId, approved, approval.requestDigest, { alwaysAllow, allowForTask });
      }
    }
    return;
  }
  if (action === 'toggle-context') {
    contextVisible = !contextVisible;
    render();
    void loadPageDetails();
  }
  if (action === 'set-task-budget') {
    configureTaskBudget();
    return;
  }
  if (action === 'focus-task-input') {
    focusTaskSection('textarea[name="prompt"]');
    return;
  }
  if (action === 'view-decisions') {
    focusTaskSection('.context-panel .decision-trace-section');
    return;
  }
  if (action === 'export-task-result') {
    void exportTaskResult();
    return;
  }
  if (action === 'force-resume-task') {
    const threadId = model.activeThreadId;
    if (!threadId || running || workspaceChanging) return;
    const prompt = taskContinuationPrompt() ?? '继续';
    recoveryEvidenceConflictThreadId = undefined;
    taskActionNotice = '已启用降级强制续跑：将跳过异常历史写入证据，基于当前工作区继续。';
    update(setActiveThread(model, threadId, true));
    void (desktopBridge.isNative() ? runCordisTask(prompt, { threadId, resume: true, forceResume: true }) : runMockTask(prompt));
    return;
  }
  if (action === 'continue-task') {
    const threadId = model.activeThreadId;
    const thread = model.threads.find((item) => item.id === threadId);
    const evidenceConflict = Boolean(threadId && (recoveryEvidenceConflictThreadId === threadId || threadRecoveryEvidenceBlocker(thread)));
    if (!threadId || (!evidenceConflict && !['PLAN', 'PREPARATION'].includes(threadRecoveryMode(thread)))) return;
    if (running || workspaceChanging) return;
    const blocked = Boolean(threadRecoveryBlock(thread));
    const prompt = taskContinuationPrompt();
    if (!prompt) return;
    if (evidenceConflict) recoveryEvidenceConflictThreadId = undefined;
    update(setActiveThread(model, threadId, !blocked));
    void (desktopBridge.isNative()
      ? runCordisTask(prompt, { threadId, resume: !blocked, ...(evidenceConflict ? { forceResume: true } : {}) })
      : runMockTask(prompt));
    return;
  }
  if (action === 'recover-uncertain-task') {
    const threadId = model.activeThreadId;
    const thread = model.threads.find((item) => item.id === threadId);
    if (!threadId || !threadRecoveryBlock(thread) || running || workspaceChanging) return;
    const prompt = taskContinuationPrompt() ?? '继续';
    update(setActiveThread(model, threadId, false));
    void (desktopBridge.isNative() ? runCordisTask(prompt, { threadId, resume: true }) : runMockTask(prompt));
    return;
  }
  if (action === 'retry-verification') {
    const threadId = model.activeThreadId;
    const thread = model.threads.find((item) => item.id === threadId);
    if (!threadId || threadRecoveryBlock(thread)?.reasonCode !== 'VERIFICATION_SERVICE_UNAVAILABLE' || running || workspaceChanging) return;
    update(setActiveThread(model, threadId, true));
    void (desktopBridge.isNative() ? runCordisTask('继续', { threadId, resume: true, verificationOnly: true }) : runMockTask('继续'));
    return;
  }
  if (action === 'retry-task') {
    if (running || workspaceChanging) return;
    const thread = model.threads.find((item) => item.id === model.activeThreadId);
    if (threadRecoveryBlock(thread)) {
      const prompt = taskContinuationPrompt();
      if (!prompt || !thread?.id) return;
      update(setActiveThread(model, thread.id, false));
      void (desktopBridge.isNative() ? runCordisTask(prompt, { threadId: thread.id, resume: true }) : runMockTask(prompt));
      return;
    }
    const prompt = taskContinuationPrompt();
    if (!prompt) return;
    taskActionNotice = '将使用这个任务当前选择的模型重试。';
    render();
    const workspaceConflict = Boolean(thread?.id && recoveryWorkspaceConflictThreadId === thread.id);
    const evidenceConflict = Boolean(thread?.id && (recoveryEvidenceConflictThreadId === thread.id || threadRecoveryEvidenceBlocker(thread)));
    const resume = !workspaceConflict && (evidenceConflict || ['PLAN', 'PREPARATION'].includes(threadRecoveryMode(thread)));
    const replanPrompt = workspaceConflict && thread?.title?.trim() ? thread.title.trim() : prompt;
    if (workspaceConflict) {
      taskActionNotice = '工作区文件已变化，将保留旧历史并从当前文件重新规划。';
      recoveryWorkspaceConflictThreadId = undefined;
      render();
    } else if (evidenceConflict) {
      taskActionNotice = '检测到上次恢复证据异常，将跳过无效记录并基于当前工作区强制续跑。';
      recoveryEvidenceConflictThreadId = undefined;
      render();
    }
    void (desktopBridge.isNative()
      ? runCordisTask(replanPrompt, { ...(thread ? { threadId: thread.id } : {}), resume, ...(evidenceConflict ? { forceResume: true } : {}) })
      : runMockTask(replanPrompt));
    return;
  }
  if (action === 'new-task-from-blocked') {
    if (running || workspaceChanging) return;
    const thread = model.threads.find((item) => item.id === model.activeThreadId);
    if (!threadRecoveryBlock(thread)) return;
    const typed = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.value.trim() ?? '';
    const substantive = typed && !/^(?:继续|重试|continue|retry)$/iu.test(typed) ? typed : '';
    const title = thread?.title?.trim() ?? '';
    const generic = !title || /^(?:dda task|new thread)$/iu.test(title) || /^Thread\s+[a-f\d]{8,}$/iu.test(title);
    const seed = substantive || (generic ? '' : title);
    // The old checkpoint/history is left in place; only the working surface
    // resets so a new task starts from the current files with fresh approvals.
    resetToNewTask();
    taskActionNotice = '旧任务记录已保留。新任务从当前文件开始，不继承这次中断的检查点、审批或租约。';
    render();
    const textarea = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    if (textarea) {
      if (seed) textarea.value = seed;
      textarea.focus();
    }
    return;
  }
  if (action === 'steer-run') {
    const form = app.querySelector<HTMLFormElement>('form[data-form="composer"]');
    const textarea = form?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    void sendSteering(textarea?.value ?? '', form);
    return;
  }
  if (action === 'cancel-run') {
    void (async () => {
      const cancelRunId = model.activeRun?.runId;
      if (!cancelRunId || clarificationRunEnded(model.activeRun?.state)) return;
      const ownerSessionId = sessionController.selectedId;
      const runtimeRunId = activeRuntimeRunId;
      const closeOpenClarification = (current: HarnessReadModel): HarnessReadModel =>
        runtimeRunId ? applyClarificationClear(current, runtimeRunId, 'CANCELLED') : current;
      try {
        pendingCancellationRunId = cancelRunId;
        const cancellation = desktopBridge.isNative()
          ? await desktopBridge.cancelModelTask({
              sessionId: ownerSessionId,
              // The runtime slot's runId is the real bound invocation id; the
              // display runId only feeds the local guards below.
              ...(runtimeRunId ? { runId: runtimeRunId } : {})
            })
          : { cancelled: true };
        withSession(ownerSessionId, () => {
          // Before the host reserves a slot, cancellation is local: the launch
          // guard observes CANCELLED and never starts the delayed invocation.
          if (!cancellation.cancelled && activeRuntimeRunId) {
            if (model.activeRun?.runId !== cancelRunId || clarificationRunEnded(model.activeRun?.state)) return;
            update(appendErrorTimelineItem(model, '运行时取消', '当前没有可取消的 Cordis runtime 任务'));
            return;
          }
          // A terminal event can be delivered while the native cancel command
          // is waiting for taskkill. Never regress that authoritative outcome
          // to CANCELLED, and never mutate a newer run. The question card is
          // stored separately and must still close with this run.
          if (model.activeRun?.runId !== cancelRunId || clarificationRunEnded(model.activeRun?.state)) {
            if (model.activeRun?.runId === cancelRunId) {
              taskProgressMessage = '';
              const cleared = closeOpenClarification(model);
              if (cleared !== model) update(cleared);
              else scheduleRender();
            }
            return;
          }
          pendingApprovalResolutions.clear();
          taskProgressMessage = '';
          const stopped = { ...model, timeline: model.timeline.map((item) => item.status === 'STREAMING'
            ? { ...item, status: 'COMPLETE' as const } : item) };
          const cancelled = closeOpenClarification(cancelPendingApprovals(setRunState(stopped, 'CANCELLED')));
          update(appendTimelineItem({
            ...cancelled,
            // The reader may already have settled before cancellation returns.
            // Block only while that invocation still owns the submission lock.
            composer: { ...cancelled.composer, enabled: !desktopBridge.isNative() || !running }
          }, {
            kind: 'STATUS',
            title: '运行控制',
            evidenceKind: 'conversation-notice',
            body: '任务已由用户取消。已经执行的操作不会自动撤销，请核对执行记录和工作区。',
            status: 'COMPLETE'
          }));
        });
      } catch (error) {
        withSession(ownerSessionId, () => update(appendErrorTimelineItem(model, '运行时取消', error)));
      } finally {
        withSession(ownerSessionId, () => {
          if (pendingCancellationRunId === cancelRunId) pendingCancellationRunId = undefined;
          if (!running && model.activeRun?.runId === cancelRunId && !model.composer.enabled) {
            update({ ...model, composer: { ...model.composer, enabled: true }, projectionVersion: model.projectionVersion + 1 });
          }
        });
      }
      scheduleRender();
    })();
  }
  if (action === 'attach-image') {
    if (composerInputLocked()) return;
    app.querySelector<HTMLInputElement>('[data-role="composer-image-input"]')?.click();
    return;
  }
  if (action === 'remove-attachment') {
    const attachmentId = actionElement?.dataset.attachmentId ?? '';
    if (attachmentId && !composerInputLocked()) {
      setSelectedImageAttachments(selectedImageAttachments().filter((item) => item.id !== attachmentId));
      composerPromptError = '';
      syncComposerAttachments();
      app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.focus({ preventScroll: true });
    }
    return;
  }
  if (action === 'select-session') {
    const sessionId = actionElement?.dataset?.sessionId ?? '';
    const targetSession = sessionId ? sessionController.forClientSessionId(sessionId) : undefined;
    if (sessionId && switchSession(sessionId) && targetSession) {
      const boundProjectId = sessionProjectId(targetSession);
      if (boundProjectId !== PROJECTLESS_ID) rememberActiveBoundProject(boundProjectId);
    }
    return;
  }
  if (action === 'new-task') {
    if (workspaceChanging && !sessionWorkspaceSyncInFlight) return;
    // Default directly to the project chosen for the previous new task
    // (including "不选择项目") instead of forcing the picker modal each time.
    projectPickerMode = 'new-task';
    projectPickerThreadId = '';
    void continueProjectPickerAction(defaultNewTaskProjectId());
    return;
  }
  if (action === 'open-project-picker') {
    if (model.activeThreadId || running || liveTaskRunning() || (workspaceChanging && !sessionWorkspaceSyncInFlight)) return;
    projectPickerMode = 'draft-project';
    projectPickerThreadId = '';
    projectPickerVisible = true;
    render();
    return;
  }
  if (action === 'workspace-up') void workspaceUp();
  if (action === 'archive-project' || action === 'restore-project') {
    changeProjectArchive(actionElement?.dataset.projectId ?? '', action === 'archive-project');
    return;
  }
  if (action === 'archive-thread' || action === 'restore-thread') {
    changeThreadArchive(actionElement?.dataset.threadId ?? '', action === 'archive-thread');
    return;
  }
  if (action === 'select-thread') {
    captureSettingsDraft();
    if (settingsVisible) closeSettings();
    const threadId = actionElement?.dataset.threadId ?? '';
    const thread = threadId ? model.threads.find((item) => item.id === threadId) : undefined;
    if (thread) rememberActiveBoundProject(sidebarProjectId(thread));
    void selectThread(threadId);
  }
  if (action === 'refresh-execution-state') void refreshExecutionState();
  if (action === 'refresh-governance') void refreshGovernance();
  if (action === 'open-create-council') {
    councilEditId = '';
    councilFormError = '';
    councilFormNotice = '';
    councilDraftMeta = {
      councilId: '',
      name: '',
      description: '',
      matches: '',
      rounds: 2,
      modelDiversity: 'auto',
      modelIds: '',
      chairModelId: ''
    };
    councilDraftExperts = defaultCouncilDraftExperts();
    councilFormOpen = true;
    render();
    return;
  }
  if (action === 'cancel-council-form') {
    councilFormOpen = false;
    councilEditId = '';
    councilFormError = '';
    render();
    return;
  }
  if (action === 'council-add-expert') {
    captureCouncilFormDraft();
    if (councilDraftExperts.length < 5) {
      councilDraftExperts.push({ name: '', role: '', modelId: '', lens: '' });
      render();
    }
    return;
  }
  if (action === 'council-remove-expert') {
    captureCouncilFormDraft();
    const index = Number(actionElement?.dataset.expertIndex ?? -1);
    if (councilDraftExperts.length > 2 && index >= 0 && index < councilDraftExperts.length) {
      councilDraftExperts.splice(index, 1);
      render();
    }
    return;
  }
  if (action === 'edit-council') {
    const id = actionElement?.dataset.councilId ?? '';
    const found = customCouncils.find((item) => item.id === id);
    if (!found) return;
    councilEditId = found.id;
    councilFormError = '';
    councilFormNotice = '';
    councilDraftMeta = {
      councilId: found.id,
      name: found.name,
      description: found.description,
      matches: (found.matches ?? []).join(', '),
      rounds: found.rounds === 1 ? 1 : 2,
      modelDiversity: found.modelDiversity ?? 'auto',
      modelIds: (found.modelIds ?? []).join(', '),
      chairModelId: found.chairModelId ?? ''
    };
    councilDraftExperts = found.experts.map((expert) => ({
      name: expert.name,
      role: expert.role ?? '',
      modelId: expert.modelId ?? '',
      lens: expert.lens
    }));
    councilFormOpen = true;
    render();
    return;
  }
  if (action === 'use-council-in-composer' || action === 'use-builtin-council-in-composer') {
    const id = actionElement?.dataset.councilId ?? '';
    const councilName = actionElement?.dataset.councilName ?? '';
    if (!id) return;
    activePage = 'workbench';
    localStorage.setItem('hmcodex.activePage', activePage);
    render();
    const promptInput = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    if (promptInput) {
      const prefix = action === 'use-council-in-composer'
        ? `$${id} `
        : `请使用「${councilName || id}」(preset=${id}) 专家团会诊：`;
      const existing = promptInput.value;
      if (!existing.includes(prefix.trim())) {
        promptInput.value = existing.trim() ? `${prefix}${existing}` : prefix;
      }
      promptInput.focus();
    }
    return;
  }
  if (action === 'toggle-council-enabled' || action === 'delete-council') {
    const id = actionElement?.dataset.councilId ?? '';
    if (!id || councilFormBusy || !desktopBridge.isNative()) return;
    councilFormBusy = true;
    councilFormError = '';
    councilFormNotice = '';
    render();
    void (async () => {
      try {
        if (action === 'toggle-council-enabled') {
          const enabled = actionElement?.dataset.nextEnabled === 'true';
          await desktopBridge.councilAction('update', { councilId: id, enabled });
          councilFormNotice = enabled ? `已启用专家团 ${id}` : `已停用专家团 ${id}`;
        } else {
          await desktopBridge.councilAction('delete', { councilId: id });
          if (councilEditId === id) {
            councilFormOpen = false;
            councilEditId = '';
          }
          councilFormNotice = `已删除专家团 ${id}`;
        }
        await refreshCouncilList();
      } catch (error) {
        councilFormError = compactError(error);
      } finally {
        councilFormBusy = false;
        render();
      }
    })();
    return;
  }
  if (action === 'open-create-skill') {
    skillEditId = '';
    skillFormError = '';
    skillFormNotice = '';
    skillFormOpen = true;
    render();
    return;
  }
  if (action === 'cancel-skill-form') {
    skillFormOpen = false;
    skillEditId = '';
    skillFormError = '';
    render();
    return;
  }
  if (action === 'edit-skill') {
    const id = actionElement?.dataset.skillId ?? '';
    if (!id) return;
    skillEditId = id;
    skillFormError = '';
    skillFormNotice = '';
    skillFormOpen = true;
    render();
    return;
  }
  if (action === 'use-skill-in-composer') {
    const id = actionElement?.dataset.skillId ?? '';
    if (!id) return;
    activePage = 'workbench';
    localStorage.setItem('hmcodex.activePage', activePage);
    render();
    const promptInput = app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]');
    if (promptInput) {
      const prefix = `$${id} `;
      const existing = promptInput.value;
      if (!existing.includes(`$${id}`)) {
        promptInput.value = existing.trim() ? `${prefix}${existing}` : prefix;
      }
      promptInput.focus();
    }
    return;
  }
  if (action === 'toggle-skill-enabled' || action === 'delete-skill') {
    const id = actionElement?.dataset.skillId ?? '';
    if (!id || skillFormBusy || !desktopBridge.isNative()) return;
    skillFormBusy = true;
    skillFormError = '';
    skillFormNotice = '';
    render();
    void (async () => {
      try {
        if (action === 'toggle-skill-enabled') {
          const enabled = actionElement?.dataset.nextEnabled === 'true';
          await desktopBridge.skillAction('update', { skillId: id, enabled });
          skillFormNotice = enabled ? `已启用技能 ${id}` : `已停用技能 ${id}`;
        } else {
          await desktopBridge.skillAction('delete', { skillId: id });
          if (skillEditId === id) {
            skillFormOpen = false;
            skillEditId = '';
          }
          skillFormNotice = `已删除技能 ${id}`;
        }
        await refreshSkillList();
      } catch (error) {
        skillFormError = compactError(error);
      } finally {
        skillFormBusy = false;
        render();
      }
    })();
    return;
  }
  if (action === 'memory-action' || action === 'run-dream' || action === 'start-dream-maintenance' || action === 'stop-dream-maintenance' || action === 'plugin-action' || action === 'evolution-action') {
    if (actionElement && !actionElement.hasAttribute('disabled')) void runGovernanceAction(action, actionElement);
  }

  const entryElement = target?.closest<HTMLElement>('[data-entry-path]');
  if (entryElement) {
    const entry = model.workspace.entries.find(
      (candidate) => candidate.relativePath === entryElement.dataset.entryPath
    );
    if (entry) void openWorkspaceEntry(entry);
    return;
  }
  const openFileButton = target?.closest<HTMLElement>('[data-open-workspace-file]');
  if (openFileButton?.dataset.openWorkspaceFile) {
    const targetPath = openFileButton.dataset.openWorkspaceFile;
    if (!contextVisible) {
      contextVisible = true;
      render();
    }
    void openWorkspaceEntry({ name: targetPath.split('/').pop() ?? targetPath, relativePath: targetPath, kind: 'FILE', sizeBytes: 0 });
  }
});

// S3-02: make composer submission semantics explicit and user configurable.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && taskDiagnosisVisible) {
    event.preventDefault();
    closeTaskDiagnosisModal();
    return;
  }
  if (event.key === 'Escape' && projectPickerVisible && !projectPickerBusy) {
    event.preventDefault();
    closeProjectPicker();
    return;
  }
  const target = event.target as HTMLElement;
  // Native checkboxes toggle on Space only; let Enter toggle settings switches too
  // (goes through the same click path, so confirm-once still applies).
  if (event.key === 'Enter' && target instanceof HTMLInputElement && target.classList.contains('settings-switch') && !target.disabled) {
    event.preventDefault();
    target.click();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'v' && desktopBridge.isNative()) {
    if (!settingsVisible && !projectPickerVisible && !projectNameDialog && !projectEditDialog && !taskDiagnosisVisible && activePage === 'workbench') {
      const isOtherField = target instanceof HTMLInputElement || (target instanceof HTMLTextAreaElement && target.name !== 'prompt') || target?.isContentEditable;
      if (!isOtherField) {
        cancelNativeClipboardFallback();
        const myNonce = clipboardPasteNonce;
        const keydownAt = Date.now();
        nativeClipboardFallbackTimer = window.setTimeout(() => {
          nativeClipboardFallbackTimer = undefined;
          // Only fall back when WebView2 did not deliver a DOM paste event (for
          // example CF_HDROP image files copied in Windows File Explorer).
          if (clipboardPasteNonce === myNonce && lastClipboardDomPasteAtMs < keydownAt) {
            void tryPasteNativeClipboardImages();
          }
        }, 45);
      }
    }
  }
  if (!(target instanceof HTMLTextAreaElement) || target.name !== 'prompt') return;
  const ctrlSubmit = localStorage.getItem('hmcodex.composerSubmit') === 'ctrl-enter';
  const submit = ctrlSubmit ? event.ctrlKey && event.key === 'Enter' : !event.ctrlKey && event.key === 'Enter';
  if (submit) {
    event.preventDefault();
    target.form?.requestSubmit();
  }
});

app.addEventListener('input', (event) => {
  const target = event.target as HTMLInputElement;
  if (target.matches('[data-role="diagnosis-search"]')) {
    taskDiagnosisQuery = target.value;
    syncTaskDiagnosisList();
    return;
  }
  if (target.matches('[data-role="diagnosis-symptom"]')) {
    taskDiagnosisSymptom = target.value;
    return;
  }
  if (target.matches('[data-role="project-name"]') && projectNameDialog) {
    projectNameDialog = { ...projectNameDialog, draftName: target.value };
    projectNameError = '';
    return;
  }
  if (target.matches('[data-role="project-edit-name"]') && projectEditDialog) {
    projectEditDialog = { ...projectEditDialog, draftName: target.value, error: undefined };
    return;
  }
  if (target.matches('.settings-search')) {
    settingsSearch = target.value;
    syncSettingsView();
    return;
  }
  const connectorField = target.dataset?.connectorField as keyof ConnectorEditorDraft | undefined;
  if (connectorField && connectorEditor) {
    connectorEditor = {
      ...connectorEditor,
      [connectorField]: target.value
    };
    return;
  }
  const memoryEditForm = target.closest<HTMLFormElement>('[data-form="memory-edit"]');
  if (memoryEditForm && memoryEditState) {
    const data = new FormData(memoryEditForm);
    memoryEditState = {
      memoryId: memoryEditForm.dataset.memoryId ?? memoryEditState.memoryId,
      statement: String(data.get('statement') ?? ''),
      scope: String(data.get('scope') ?? ''),
      confidence: String(data.get('confidence') ?? ''),
      sourceEventIds: String(data.get('sourceEventIds') ?? ''),
      sensitivity: String(data.get('sensitivity') ?? 'INTERNAL')
    };
    memoryEditError = '';
    return;
  }
  if (target.matches('[data-role="catalog-model-input"]')) {
    syncCatalogModelMissingHint(target);
    syncVisionModelHint();
  }
  if (target.matches('[data-role="vision-model-input"]')) {
    syncVisionModelHint();
  }
  if (target.closest('[data-form="model-settings"]')) {
    captureSettingsDraft();
    settingsSaved = false;
    app.querySelector('.settings-message-success')?.remove();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const visionList = visionModelComboboxRoot()?.querySelector<HTMLElement>('[data-vision-model-list]');
  if (visionList && !visionList.hidden) {
    event.preventDefault();
    event.stopPropagation();
    setVisionModelListOpen(false);
    return;
  }
  const list = catalogModelComboboxRoot()?.querySelector<HTMLElement>('[data-catalog-model-list]');
  if (list && !list.hidden) {
    event.preventDefault();
    event.stopPropagation();
    setCatalogModelListOpen(false);
    return;
  }
  if (!catalogPickerDialog) return;
  event.preventDefault();
  event.stopPropagation();
  cancelCatalogPicker();
}, true);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && inlineApprovalConfirmation && !document.querySelector('dialog[open]') && !settingsVisible && !taskDiagnosisVisible) {
    event.preventDefault();
    closeInlineApprovalConfirmation();
    return;
  }
  if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    && activePage === 'workbench' && !document.querySelector('dialog[open]')
    && !settingsVisible && !taskDiagnosisVisible && !projectPickerVisible && !projectNameDialog && !projectEditDialog) {
    if (event.key === 'Enter' || event.key === 'Backspace') {
      const pending = model.approvals.find((item) => item.state === 'REQUESTED');
      if (pending && !pendingApprovalResolutions.has(pending.requestId)) {
        event.preventDefault();
        if (event.key === 'Backspace') {
          dispatchApproval(pending.requestId, false, pending.requestDigest);
          return;
        }
        if (approvalReviewBlock(pending)) return;
        if (inlineApprovalConfirmation?.requestId === pending.requestId) return;
        if (approvalRequiresSecondConfirmation(pending)) {
          openInlineApprovalConfirmation(pending);
        } else {
          dispatchApproval(pending.requestId, true, pending.requestDigest);
        }
        return;
      }
    }
  }
  if (event.key === 'Escape' && projectEditDialog) {
    event.preventDefault();
    projectEditDialog = undefined;
    render();
    return;
  }
  if (event.key === 'Escape' && projectNameDialog) {
    event.preventDefault();
    projectNameDialog = undefined;
    projectNameError = '';
    render();
    return;
  }
  if (event.key === 'Enter' && projectNameDialog && event.target instanceof HTMLInputElement && event.target.matches('[data-role="project-name"]')) {
    event.preventDefault();
    finishProjectNameDialog(projectNameDialog.draftName);
    return;
  }
  if (event.key === 'Enter' && projectEditDialog && event.target instanceof HTMLInputElement && event.target.matches('[data-role="project-edit-name"]')) {
    event.preventDefault();
    saveProjectEdit();
    return;
  }
  if (event.key === 'Tab' && settingsVisible) {
    const controls = [...document.querySelectorAll<HTMLElement>('[data-settings-dialog] button:not(:disabled), [data-settings-dialog] input:not(:disabled), [data-settings-dialog] select:not(:disabled), [data-settings-dialog] textarea:not(:disabled)')].filter((control) => control.getClientRects().length > 0);
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
  if (event.key === 'Escape' && settingsVisible && !settingsSaving && !catalogSaving) {
    closeSettings();
    return;
  }
  if (event.key === 'Escape' && (composerModelOpen || composerReasoningOpen)) {
    dismissComposerModelMenu();
    syncComposerModelPicker();
  }
});

let lastClipboardDomPasteAtMs = 0;
let nativeClipboardFallbackTimer: number | undefined;
let clipboardPasteNonce = 0;
let nativeClipboardReadInFlight = false;

const cancelNativeClipboardFallback = (): void => {
  if (nativeClipboardFallbackTimer !== undefined) {
    window.clearTimeout(nativeClipboardFallbackTimer);
    nativeClipboardFallbackTimer = undefined;
  }
  clipboardPasteNonce += 1;
};

const tryPasteNativeClipboardImages = async (): Promise<void> => {
  if (!desktopBridge.isNative() || nativeClipboardReadInFlight) return;
  if (composerInputLocked()) return;
  nativeClipboardReadInFlight = true;
  try {
    const items = await desktopBridge.readClipboardImages();
    if (!items.length) return;
    const next = selectedImageAttachments().slice();
    let totalBytes = next.reduce((sum, item) => sum + item.sizeBytes, 0);
    let addedCount = 0;
    let limitError = '';
    for (const raw of items) {
      const mediaType = resolveImageMediaType(raw.mediaType, raw.name);
      if (!mediaType || !raw.dataUrl?.startsWith(`data:${mediaType};base64,`)) continue;
      if (next.length >= MAX_COMPOSER_IMAGES) {
        limitError = `单次最多添加 ${MAX_COMPOSER_IMAGES} 张图片。`;
        break;
      }
      if (raw.sizeBytes > MAX_COMPOSER_IMAGE_BYTES) {
        limitError = `图片“${raw.name || '粘贴图片'}”超过 10 MB 上限。`;
        break;
      }
      if (totalBytes + raw.sizeBytes > MAX_COMPOSER_TOTAL_IMAGE_BYTES) {
        limitError = '单次发送的图片总大小不能超过 20 MB。';
        break;
      }
      totalBytes += raw.sizeBytes;
      next.push({
        id: nextImageAttachmentId(),
        name: raw.name || `粘贴图片-${next.length + 1}.png`,
        mediaType,
        dataUrl: raw.dataUrl,
        sizeBytes: raw.sizeBytes
      });
      addedCount += 1;
    }
    setSelectedImageAttachments(next);
    composerPromptError = limitError;
    syncComposerAttachments();
    if (addedCount > 0) {
      app?.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.focus({ preventScroll: true });
    }
  } catch (error) {
    composerPromptError = compactError(error);
    syncComposerAttachments();
  } finally {
    nativeClipboardReadInFlight = false;
  }
};

document.addEventListener('paste', (event) => {
  if (taskDiagnosisVisible) {
    const files = extractClipboardFiles(event.clipboardData);
    const imageFiles = files.filter((file) => Boolean(resolveImageMediaType(file.type, file.name)));
    if (imageFiles.length > 0) {
      event.preventDefault();
      void addDiagnosisImageFiles(imageFiles);
    }
    return;
  }
  if (settingsVisible || projectPickerVisible || Boolean(projectNameDialog) || Boolean(projectEditDialog)) return;
  if (activePage !== 'workbench') return;
  const target = event.target as HTMLElement | null;
  if (target instanceof HTMLInputElement || (target instanceof HTMLTextAreaElement && target.name !== 'prompt') || target?.isContentEditable) {
    return;
  }
  cancelNativeClipboardFallback();
  lastClipboardDomPasteAtMs = Date.now();
  const files = extractClipboardFiles(event.clipboardData);
  const imageFiles = files.filter((file) => Boolean(resolveImageMediaType(file.type, file.name)));
  const plainText = event.clipboardData?.getData('text/plain') ?? '';
  if (imageFiles.length > 0) {
    lastClipboardDomPasteAtMs = Date.now();
    if (!plainText || imageFiles.some((file) => file.name && file.name === plainText.trim())) {
      event.preventDefault();
    }
    void addComposerImageFiles(imageFiles);
    return;
  }
  if (plainText) {
    lastClipboardDomPasteAtMs = Date.now();
    return;
  }
  if (files.length > 0 && target instanceof HTMLTextAreaElement && target.name === 'prompt') {
    lastClipboardDomPasteAtMs = Date.now();
    event.preventDefault();
    composerPromptError = '仅支持粘贴 PNG、JPG、WebP、GIF 格式的图片。';
    syncComposerAttachments();
    return;
  }
  if (desktopBridge.isNative()) {
    lastClipboardDomPasteAtMs = Date.now();
    void tryPasteNativeClipboardImages();
  }
});

app.addEventListener('dragover', (event) => {
  const composer = (event.target as Element | null)?.closest<HTMLElement>('.composer');
  if (!composer || !event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  composer.classList.add('composer-dragover');
});

app.addEventListener('dragleave', (event) => {
  const composer = (event.target as Element | null)?.closest<HTMLElement>('.composer');
  if (!composer) return;
  const related = event.relatedTarget as Node | null;
  if (!related || !composer.contains(related)) composer.classList.remove('composer-dragover');
});

app.addEventListener('drop', (event) => {
  const composer = (event.target as Element | null)?.closest<HTMLElement>('.composer');
  if (!composer) return;
  composer.classList.remove('composer-dragover');
  const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
  if (!files.length) return;
  event.preventDefault();
  void addComposerImageFiles(files);
});

app.addEventListener('change', (event) => {
  const target = event.target as HTMLInputElement | HTMLSelectElement;
  if (target instanceof HTMLSelectElement && target.dataset.role === 'diagnosis-model') {
    taskDiagnosisModelId = target.value.trim();
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.role === 'diagnosis-image-input') {
    const files = target.files ? Array.from(target.files) : [];
    target.value = '';
    void addDiagnosisImageFiles(files);
    return;
  }
  if (target instanceof HTMLInputElement && target.dataset.role === 'composer-image-input') {
    const files = target.files ? Array.from(target.files) : [];
    target.value = '';
    void addComposerImageFiles(files);
    return;
  }
  if (target?.dataset?.role === 'catalog-model-input') {
    syncActiveContextLimit(target.value);
    syncActiveReasoningEffort(target.value);
    syncVisionModelHint();
    captureSettingsDraft();
    return;
  }
  if (target?.dataset?.role === 'vision-model-input' || target?.dataset?.role === 'model-provider' || target?.dataset?.role === 'model-protocol') {
    syncVisionModelHint();
  }
  if (target?.dataset?.scheduleField === 'kind') {
    captureScheduleFormDraft();
    render();
    return;
  }
  const connectorSelectField = target?.dataset?.connectorField as keyof ConnectorEditorDraft | undefined;
  if (connectorSelectField && connectorEditor) {
    if (connectorSelectField === 'allowWrite') {
      connectorEditor = { ...connectorEditor, allowWrite: target.value === 'true' };
    } else {
      connectorEditor = {
        ...connectorEditor,
        [connectorSelectField]: target.value
      } as ConnectorEditorDraft;
    }
    if (['type', 'transport', 'authType', 'authSource'].includes(connectorSelectField)) {
      patchConnectorsSettingsPanel();
    }
    return;
  }
  if (target?.dataset?.role === 'model-provider') {
    const protocol = document.querySelector<HTMLSelectElement>('[data-role="model-protocol"]');
    if (protocol) {
      protocol.value = target.value === 'deepseek'
        ? 'deepseek-harness'
        : target.value === 'openai' || target.value === 'openai-responses' ? 'responses' : 'chat-completions';
      captureSettingsDraft();
    }
    return;
  }
  if (target?.dataset?.role !== 'network-targets') return;
  const parsed = parseNetworkTargetsText(target.value);
  controlledNetworkTargets.text = target.value;
  controlledNetworkTargets.parsed = parsed.targets;
  controlledNetworkTargets.error = parsed.error;
  render();
});

app.addEventListener('submit', (event) => {
  const form = event.target as HTMLFormElement;
  if (form.matches('[data-form="memory-edit"]')) {
    event.preventDefault();
    if (!desktopBridge.isNative() || pendingMemoryActions.size > 0) return;
    if (anyTaskRunning() || liveTaskRunning()) {
      memoryEditError = '当前有任务正在运行，请等任务完成或取消后再保存新版本。';
      render();
      return;
    }
    if (!form.reportValidity()) return;
    const memoryId = form.dataset.memoryId;
    if (!memoryId) return;
    const data = new FormData(form);
    const sourceEventIds = [...new Set(String(data.get('sourceEventIds') ?? '').split(/[\s,]+/).map((value) => value.trim()).filter(Boolean))];
    if (sourceEventIds.length === 0 || sourceEventIds.length > 32) {
      memoryEditError = '至少提供一个来源 event ID，最多 32 个。';
      render();
      return;
    }
    const statement = String(data.get('statement') ?? '').trim();
    const scope = String(data.get('scope') ?? '').trim();
    const confidence = Number(data.get('confidence'));
    const sensitivity = String(data.get('sensitivity') ?? 'INTERNAL');
    pendingMemoryActions.add(memoryId);
    memoryEditState = undefined;
    memoryEditError = '';
    render();
    syncMemoryActionControls();
    void (async () => {
      try {
        await desktopBridge.memoryAction('edit', { memoryId, statement, scope, confidence, sourceEventIds, sensitivity });
        memoryActionsAwaitingRefresh.add(memoryId);
        await refreshGovernance();
      } catch (error) {
        memoryActionError = 'FAILED';
        update(appendErrorTimelineItem(model, '记忆编辑', error));
      } finally {
        pendingMemoryActions.delete(memoryId);
        syncMemoryActionControls();
        render();
      }
    })();
    return;
  }
  if (form.matches('[data-form="council-editor"]')) {
    event.preventDefault();
    if (!desktopBridge.isNative() || councilFormBusy) return;
    if (!form.reportValidity()) return;
    captureCouncilFormDraft();
    const editingId = (form.dataset.councilId ?? '').trim();
    const councilId = editingId || councilDraftMeta.councilId.trim();
    const name = councilDraftMeta.name.trim();
    const description = councilDraftMeta.description.trim();
    const matches = councilDraftMeta.matches
      .split(/[,，;\n]+/u)
      .map((item) => item.trim())
      .filter((item) => item.length >= 2);
    const modelIds = councilDraftMeta.modelIds
      .split(/[,，;\n]+/u)
      .map((item) => item.trim())
      .filter(Boolean);
    const chairModelId = councilDraftMeta.chairModelId.trim();
    const experts: RuntimeCouncilExpertSpec[] = councilDraftExperts
      .map((expert) => ({
        name: expert.name.trim(),
        ...(expert.role?.trim() ? { role: expert.role.trim() } : {}),
        ...(expert.modelId?.trim() ? { modelId: expert.modelId.trim() } : {}),
        lens: expert.lens.trim()
      }))
      .filter((expert) => expert.name && expert.lens);
    if (!name || !description) {
      councilFormError = '专家团名称和说明不能为空。';
      render();
      return;
    }
    if (experts.length < 2 || experts.length > 5) {
      councilFormError = '专家团需要配置 2–5 位有效专家（每位专家需填写名称与评审视角）。';
      render();
      return;
    }
    councilFormBusy = true;
    councilFormError = '';
    councilFormNotice = '';
    render();
    void (async () => {
      try {
        if (editingId) {
          await desktopBridge.councilAction('update', {
            councilId: editingId,
            name,
            description,
            matches,
            rounds: councilDraftMeta.rounds,
            modelDiversity: councilDraftMeta.modelDiversity,
            modelIds,
            chairModelId,
            experts
          });
          councilFormNotice = `已更新专家团 ${editingId}`;
        } else {
          const created = await desktopBridge.councilAction('create', {
            ...(councilId ? { councilId } : {}),
            name,
            description,
            matches,
            rounds: councilDraftMeta.rounds,
            modelDiversity: councilDraftMeta.modelDiversity,
            ...(modelIds.length > 0 ? { modelIds } : {}),
            ...(chairModelId ? { chairModelId } : {}),
            experts
          });
          councilFormNotice = `已创建专家团 ${created.council?.id ?? (councilId || name)}`;
        }
        councilFormOpen = false;
        councilEditId = '';
        await refreshCouncilList();
      } catch (error) {
        councilFormError = compactError(error);
      } finally {
        councilFormBusy = false;
        render();
      }
    })();
    return;
  }
  if (form.matches('[data-form="schedule-editor"]')) {
    event.preventDefault();
    if (schedulesBusy) return;
    captureScheduleFormDraft();
    const built = buildSchedulePayloadFromDraft(scheduleDraft);
    if (!built.ok) {
      scheduleFormError = built.error;
      render();
      return;
    }
    schedulesBusy = true;
    scheduleFormError = '';
    schedulesError = '';
    schedulesNotice = '';
    render();
    void (async () => {
      try {
        if (scheduleDraft.mode === 'edit' && scheduleDraft.scheduleId) {
          await desktopBridge.scheduleAction('update', {
            scheduleId: scheduleDraft.scheduleId,
            config: built.payload
          });
          schedulesNotice = `已更新定时任务「${String(built.payload.name)}」。`;
        } else {
          await desktopBridge.scheduleAction('create', { config: built.payload });
          schedulesNotice = `已创建定时任务「${String(built.payload.name)}」。`;
        }
        scheduleFormOpen = false;
        await refreshSchedulesList();
      } catch (error) {
        scheduleFormError = compactError(error);
      } finally {
        schedulesBusy = false;
        render();
      }
    })();
    return;
  }
  if (form.matches('[data-form="skill-editor"]')) {
    event.preventDefault();
    if (!desktopBridge.isNative() || skillFormBusy) return;
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const editingId = (form.dataset.skillId ?? '').trim();
    const skillId = editingId || String(data.get('skillId') ?? '').trim();
    const name = String(data.get('name') ?? '').trim();
    const description = String(data.get('description') ?? '').trim();
    const instructions = String(data.get('instructions') ?? '').trim();
    const matches = String(data.get('matches') ?? '')
      .split(/[,，;\n]+/u)
      .map((item) => item.trim())
      .filter((item) => item.length >= 2);
    if (!name || !description || !instructions) {
      skillFormError = '技能名称、说明和指令正文不能为空。';
      render();
      return;
    }
    skillFormBusy = true;
    skillFormError = '';
    skillFormNotice = '';
    render();
    void (async () => {
      try {
        if (editingId) {
          await desktopBridge.skillAction('update', { skillId: editingId, name, description, instructions, matches });
          skillFormNotice = `已更新技能 ${editingId}`;
        } else {
          const created = await desktopBridge.skillAction('create', {
            ...(skillId ? { skillId } : {}),
            name,
            description,
            instructions,
            matches
          });
          skillFormNotice = `已创建技能 ${created.skill?.id ?? (skillId || name)}`;
        }
        skillFormOpen = false;
        skillEditId = '';
        await refreshSkillList();
      } catch (error) {
        skillFormError = compactError(error);
      } finally {
        skillFormBusy = false;
        render();
      }
    })();
    return;
  }
  if (form.matches('[data-form="model-settings"]')) {
    event.preventDefault();
    if (settingsSaving || catalogSaving || catalogSession.fetching || catalogSession.picker || !desktopBridge.isNative()) return;
    captureSettingsDraft();
    const invalid = form.querySelector<HTMLInputElement>(':invalid');
    if (invalid) {
      settingsSection = invalid.closest<HTMLElement>('[data-settings-panel]')!.dataset.settingsPanel as SettingsSection;
      settingsSearch = '';
      const search = app.querySelector<HTMLInputElement>('.settings-search');
      if (search) search.value = '';
      syncSettingsView();
      invalid.reportValidity();
      return;
    }
    const data = new FormData(form);
    const optional = (name: string): string | undefined => String(data.get(name) ?? '').trim() || undefined;
    const selectedReasoningEffort = normalizeReasoningEffort(data.get('reasoningEffort'));
    const visionModel = optional('visionModel');
    if (visionModel && !CONTEXT_MODEL_ID.test(visionModel)) {
      settingsError = '默认视觉模型 ID 格式无效。';
      settingsSection = 'model';
      settingsSearch = '';
      render();
      return;
    }
    const config: ModelConfig = {
      schemaVersion: '1.0',
      provider: String(data.get('provider')) as ModelConfig['provider'],
      protocol: String(data.get('protocol')) as ModelConfig['protocol'],
      model: String(data.get('model') ?? '').trim(),
      ...(visionModel ? { visionModel } : {}),
      baseURL: optional('baseURL'),
      endpoint: optional('endpoint'),
      apiKeyEnv: String(data.get('apiKeyEnv') ?? '').trim(),
      sessionHeader: optional('sessionHeader'),
      ...(selectedReasoningEffort && selectedReasoningEffort !== 'auto' ? { reasoningEffort: selectedReasoningEffort } : {}),
      customInstructions: optional('customInstructions')
    };
    config.decision = {
      ...settingsConfig?.decision,
      enabled: String(data.get('decisionEnabled') ?? 'false') === 'true',
      enforce: String(data.get('decisionEnabled') ?? 'false') === 'true',
      endpoint: optional('decisionEndpoint'),
      apiKeyEnv: String(data.get('decisionApiKeyEnv') ?? '').trim(),
      model: String(data.get('decisionModel') ?? '').trim(),
      timeoutMs: Number(data.get('decisionTimeoutMs') ?? 1200),
      fallback: {
        ...settingsConfig?.decision?.fallback,
        enabled: String(data.get('decisionFallbackEnabled') ?? 'true') === 'true',
        endpoint: optional('decisionFallbackEndpoint'),
        apiKeyEnv: String(data.get('decisionFallbackApiKeyEnv') ?? '').trim(),
        model: String(data.get('decisionFallbackModel') ?? '').trim()
      }
    };
    if (settingsConfig?.verifier) config.verifier = settingsConfig.verifier;
    const imageGenEnabled = String(data.get('imageGenEnabled') ?? 'false') === 'true';
    const imageGenBaseURL = optional('imageGenBaseURL');
    const imageGenModel = optional('imageGenModel');
    const imageGenApiKeyEnv = optional('imageGenApiKeyEnv') ?? 'DDA_IMAGE_API_KEY';
    const imageGenRefModeRaw = optional('imageGenRefMode') ?? 'auto';
    const imageGenRefMode = (['auto', 'openai-edits', 'reference-body', 'prompt-only'].includes(imageGenRefModeRaw)
      ? imageGenRefModeRaw
      : 'auto') as NonNullable<ModelConfig['imageGeneration']>['refMode'];
    const rawImageGenApiKey = String(data.get('imageGenApiKey') ?? '').trim();
    const hasAnyImageGenField = imageGenEnabled
      || Boolean(imageGenBaseURL)
      || Boolean(imageGenModel)
      || Boolean(rawImageGenApiKey)
      || Boolean(settingsConfig?.imageGeneration);
    if (hasAnyImageGenField) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,119}$/u.test(imageGenApiKeyEnv)) {
        settingsError = '生图模型 API Key 环境变量名无效（仅支持字母、数字和下划线，且不能以数字开头）。';
        settingsSection = 'model';
        settingsSearch = '';
        render();
        return;
      }
      config.imageGeneration = {
        enabled: imageGenEnabled,
        ...(imageGenBaseURL ? { baseURL: imageGenBaseURL } : {}),
        ...(imageGenModel ? { model: imageGenModel } : {}),
        apiKeyEnv: imageGenApiKeyEnv,
        refMode: imageGenRefMode
      };
    }
    const contextLimits: Record<string, number> = {};
    for (const [key, value] of Object.entries(settingsConfig?.modelContextLimits ?? {})) {
      const parsed = parseContextLimitTokens(value);
      if (parsed !== undefined && CONTEXT_MODEL_ID.test(key)) contextLimits[key] = parsed;
    }
    const activeLimit = parseContextLimitTokens(String(data.get('contextLimitTokens') ?? ''));
    if (activeLimit === undefined) {
      settingsError = '上下文上限需要是 8192 到 2000000 的整数 token。';
      settingsSection = 'model';
      settingsSearch = '';
      render();
      return;
    }
    for (const input of form.querySelectorAll<HTMLInputElement>('[data-context-limit]')) {
      const modelId = input.dataset.modelId ?? '';
      if (!modelId || modelId === config.model) continue;
      const parsed = parseContextLimitTokens(input.value);
      if (parsed === undefined || !CONTEXT_MODEL_ID.test(modelId)) {
        settingsError = '每个模型的上下文上限都需要是 8192 到 2000000 的整数 token。';
        settingsSection = 'model';
        settingsSearch = '';
        render();
        return;
      }
      contextLimits[modelId] = parsed;
    }
    if (CONTEXT_MODEL_ID.test(config.model)) contextLimits[config.model] = activeLimit;
    if (Object.keys(contextLimits).length > 0) config.modelContextLimits = contextLimits;

    const reasoningEffortsByCanonical = new Map<string, [string, ReasoningEffort]>();
    for (const [key, value] of Object.entries(settingsConfig?.modelReasoningEfforts ?? {})) {
      const parsed = normalizeReasoningEffort(value);
      if (parsed && CONTEXT_MODEL_ID.test(key)) {
        reasoningEffortsByCanonical.set(normalizeReasoningModelId(key), [key, parsed]);
      }
    }
    for (const select of form.querySelectorAll<HTMLSelectElement>('[data-model-reasoning-effort]')) {
      const modelId = select.dataset.modelId ?? '';
      if (!modelId || modelId === config.model || !CONTEXT_MODEL_ID.test(modelId)) continue;
      const parsed = normalizeReasoningEffort(select.value);
      if (parsed) {
        reasoningEffortsByCanonical.set(normalizeReasoningModelId(modelId), [modelId, parsed]);
      }
    }
    if (CONTEXT_MODEL_ID.test(config.model)) {
      reasoningEffortsByCanonical.set(
        normalizeReasoningModelId(config.model),
        [config.model, selectedReasoningEffort ?? 'auto']
      );
    }
    if (reasoningEffortsByCanonical.size > 0) {
      const modelReasoningEfforts: Record<string, ReasoningEffort> = {};
      for (const [modelKey, effort] of reasoningEffortsByCanonical.values()) {
        modelReasoningEfforts[modelKey] = effort;
      }
      config.modelReasoningEfforts = modelReasoningEfforts;
    }
    settingsConfig = config;
    settingsSaving = true;
    settingsError = '';
    settingsSaved = false;
    render();
    const pendingSecretAction = rawImageGenApiKey
      ? desktopBridge.saveProviderSecret(imageGenApiKeyEnv, rawImageGenApiKey).then((saved) => {
          imageSecretSavedByEnv = { ...imageSecretSavedByEnv, [imageGenApiKeyEnv]: saved };
          imageSecretClearRequested = false;
        })
      : imageSecretClearRequested
        ? desktopBridge.saveProviderSecret(imageGenApiKeyEnv, null).then((saved) => {
            imageSecretSavedByEnv = { ...imageSecretSavedByEnv, [imageGenApiKeyEnv]: saved };
            imageSecretClearRequested = false;
          })
        : Promise.resolve();
    void pendingSecretAction.then(() => desktopBridge.saveModelConfig(config)).then(async (response) => {
      settingsConfig = response.config;
      settingsConfigPath = response.configPath;
      settingsDraft = undefined;
      settingsSaved = true;
      catalogLoaded = false;
      taskDiagnosisConfiguredModelsLoaded = false;
      catalogSession = dismissCatalogPicker(catalogSession);
      removeCatalogPickerDialog();
      const snapshot = await desktopBridge.runtimeSnapshot();
      if (snapshot) model = setRuntimeReady(model, snapshot);
      await loadProviderCatalog();
    }).catch((error) => {
      settingsError = compactError(error);
    }).finally(() => {
      settingsSaving = false;
      render();
    });
    return;
  }
  if (!form.matches('[data-form="composer"]')) return;
  event.preventDefault();
  const data = new FormData(form);
  const rawPrompt = String(data.get('prompt') ?? '').trim();
  const attachments = selectedImageAttachments().slice();
  const waiting = activeClarification();
  if (waiting) {
    if (composerInputLocked() || waiting.submitting) return;
    if (attachments.length) {
      composerPromptError = '这次只需要文字说明，请先移除图片。';
      render();
      return;
    }
    const reply = clarificationReply(waiting, { text: rawPrompt });
    if (!reply.ok) {
      composerPromptError = reply.error;
      render();
      return;
    }
    composerPromptError = '';
    form.reset();
    void sendClarification(waiting, reply);
    return;
  }
  if ((!rawPrompt && attachments.length === 0) || composerInputLocked()) return;
  if (taskStartLock) {
    composerPromptError = '上一条请求正在准备，请稍后发送。';
    syncComposerAttachments();
    return;
  }
  if (rawPrompt.length > 8000) {
    composerPromptError = `需求共有 ${rawPrompt.length} 字符，超过 8000 字符。请拆分任务后提交；原文未被截断。`;
    render();
    return;
  }
  const effectivePrompt = rawPrompt || DEFAULT_IMAGE_ONLY_PROMPT;
  const receiptPrompt = rawPrompt || `图片输入（${attachments.length} 张）`;
  if (running || liveTaskRunning()) {
    const sessionId = sessionController.selectedId;
    const queue = followUpQueues.get(sessionId) ?? [];
    queue.push({ prompt: effectivePrompt, images: attachments, displayBody: rawPrompt });
    followUpQueues.set(sessionId, queue);
    composerPromptError = '';
    setSelectedImageAttachments([]);
    form.reset();
    syncComposerAttachments();
    update(appendTimelineItem(model, {
      kind: 'USER',
      title: '你',
      body: `${receiptPrompt}\n（已排队，当前任务结束后继续）`,
      status: 'COMPLETE',
      createdAtMs: hostClock.now()
    }));
    taskActionNotice = `已排队 ${queue.length} 条，当前任务结束后继续。`;
    render();
    return;
  }
  composerPromptError = '';
  taskActionNotice = '';
  historyView = undefined;
  const submitNowMs = hostClock.now();
  lastSubmitReceipt = { id: `cmd-${submitNowMs.toString(36)}`, prompt: receiptPrompt, status: 'pending', atMs: submitNowMs };
  setSelectedImageAttachments([]);
  form.reset();
  syncComposerAttachments();
  // A new run may append events to the currently selected thread. Do not
  // reuse a pre-run first page after the task completes.
  clearHistoryCaches();
  void (desktopBridge.isNative()
    ? runCordisTask(effectivePrompt, {}, attachments, rawPrompt)
    : runMockTask(effectivePrompt, attachments, rawPrompt));
});

render();
if (desktopBridge.isNative()) {
  void syncHostClock();
  void accessController.load();
}
window.addEventListener('focus', () => {
  if (!desktopBridge.isNative()) return;
  void syncHostClock();
  if (!accessController.state.saving && !accessControls.modalOpen()) void accessController.load();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && desktopBridge.isNative()) void syncHostClock();
});

// Events are attributed to exactly one session. A host-tagged clientSessionId
// is authoritative; untagged frames only reach a session through a runId it
// already owns — a run.started must never be bound by timestamp while more
// than one session exists.
const routeRuntimeEvent = (event: RuntimeEvent): void => {
  if (!event || event.schemaVersion !== '1.0' || typeof event.kind !== 'string'
    || typeof event.runId !== 'string' || !event.runId
    || !Number.isInteger(event.sequence) || event.sequence < 1
    || !Number.isFinite(event.emittedAtMs)) return;
  if (hostClock.observeRuntimeTime(event.emittedAtMs) && desktopBridge.isNative()) {
    void syncHostClock();
  }
  const tagged = typeof event.clientSessionId === 'string' && event.clientSessionId
    ? event.clientSessionId : undefined;
  let session: TaskSession | undefined;
  if (tagged) {
    session = sessionController.forClientSessionId(tagged);
    if (!session) return;
    if (event.runId) {
      // One invocation per session: frames for a different runId after the
      // session's run is known are stale — drop before any binding side effect.
      if (session.activeRuntimeRunId && session.activeRuntimeRunId !== event.runId) return;
      const boundOwner = sessionController.forRunId(event.runId);
      // A run can only ever belong to one session — foreign or re-bound
      // frames are dropped instead of corrupting another invocation.
      if (boundOwner && boundOwner.clientSessionId !== tagged) return;
      if (!boundOwner) sessionController.bindRunId(tagged, event.runId);
    }
  } else {
    // Untagged frames only reach the session that already owns this runId.
    session = sessionController.forRunId(event.runId);
    if (!session) return;
  }
  withSession(session.clientSessionId, () => {
    // Reflect the session's bound run into the reducer's identity check so
    // pre-run.started frames (runtime.phase, early text) are not discarded.
    if (event.runId && session.running && !activeRuntimeRunId) activeRuntimeRunId = event.runId;
    applyRuntimeEvent(event);
  });
};

const runtimeEventsReady = desktopBridge.listenRuntimeEvents(routeRuntimeEvent);
void desktopBridge.listenTaskWorktree((notice) => {
  try {
    withSession(notice.clientSessionId, () => {
      taskProgressMessage = `正在独立工作树中运行：${notice.path}`;
      const runId = model.activeRun?.runId;
      if (!runId) {
        scheduleRender();
        return;
      }
      const dirtyWarning = typeof notice.primaryDirtyCount === 'number' && notice.primaryDirtyCount > 0
        ? `\n注意：主工作区（${notice.primary || '原目录'}）当前有 ${notice.primaryDirtyCount} 项未提交改动，不会同步到本 worktree${notice.baseCommit ? `（基线提交 ${notice.baseCommit.slice(0, 7)}）` : ''}。如需排查最新未提交代码，请先提交或等前序任务结束。`
        : '';
      update(appendTimelineItem(model, {
        itemId: `worktree-${notice.clientSessionId}`,
        runId,
        kind: 'STATUS',
        title: '独立工作树',
        body: `这个任务在独立 git worktree 中运行，避免和正在占用工作区的任务互相挡住。\n目录：${notice.path}\n分支：${notice.branch}\n没有改动时，任务结束后会删掉这个目录；有改动或新提交会保留。${dirtyWarning}`,
        status: 'COMPLETE',
        createdAtMs: hostClock.now()
      }));
    });
  } catch {
    // The session can already have been discarded.
  }
});
void desktopBridge.listenTaskWorkspaceOccupancy((notice) => {
  try {
    if (notice.mode !== 'shared_primary') return;
    withSession(notice.clientSessionId, () => {
      const runId = model.activeRun?.runId;
      if (!runId) return;
      const itemId = `workspace-occupancy-${notice.clientSessionId}-${runId}`;
      if (model.timeline.some((item) => item.itemId === itemId)) return;
      const occupantLines = notice.occupants.slice(0, 3).map((occ) => {
        const meta = [
          occ.runId ? `run=${occ.runId}` : '',
          typeof occ.pid === 'number' ? `pid=${occ.pid}` : '',
          occ.promptPreview ? `任务="${occ.promptPreview}"` : ''
        ].filter(Boolean).join(', ');
        return meta ? `- 会话 ${occ.sessionId}（${meta}）` : `- 会话 ${occ.sessionId}`;
      });
      if (notice.occupants.length > 3) {
        occupantLines.push(`- 等共 ${notice.occupants.length} 个并发任务`);
      }
      const occupantBlock = occupantLines.length > 0 ? `\n当前同目录占用方：\n${occupantLines.join('\n')}` : '';
      update(appendTimelineItem(model, {
        itemId,
        runId,
        kind: 'STATUS',
        title: '并发共享工作区',
        body: `启动预检检测到目录 ${notice.workspace} 无法创建独立 git worktree，当前与并发任务共享该目录执行；请注意避免同时修改同一文件。${occupantBlock}`,
        status: 'COMPLETE',
        createdAtMs: hostClock.now()
      }));
    });
  } catch {
    // The session can already have been discarded.
  }
});
void desktopBridge.listenDesktopNotificationActivated((payload) => {
  const noticeRunId = typeof payload?.runId === 'string' ? payload.runId : '';
  // The notification belongs to whichever session owns the run — activate it
  // first so the approval/thread it points at is the one the user sees.
  if (noticeRunId) {
    const owner = sessionController.forRunId(noticeRunId);
    if (owner && owner.clientSessionId !== sessionController.selectedId) {
      switchSession(owner.clientSessionId);
    }
  }
  const action = desktopNoticeActivation(payload, {
    activeRunId: activeRuntimeRunId ?? undefined,
    running,
    approvals: model.approvals,
    clarificationRequestIds: activeRuntimeRunId && clarificationsByRun.get(activeRuntimeRunId)
      ? [clarificationsByRun.get(activeRuntimeRunId)!.requestId]
      : [],
    threadId: noticeRunId ? runThreadIds.get(noticeRunId) : undefined,
    nowMs: Date.now()
  });
  activePage = 'workbench';
  if (action.type === 'clarification') {
    render();
    requestAnimationFrame(() => {
      app.querySelector<HTMLElement>('[data-clarification-host]')?.scrollIntoView({ block: 'nearest' });
      app.querySelector<HTMLTextAreaElement>('textarea[name="prompt"]')?.focus();
    });
    return;
  }
  if (action.type === 'approval') {
    render();
    requestAnimationFrame(() => {
      (app.querySelector<HTMLElement>(`[data-live-region="approvals"] [data-approval-id="${CSS.escape(action.requestId)}"]`)
        ?? app.querySelector<HTMLElement>(`[data-approval-id="${CSS.escape(action.requestId)}"]`))
        ?.scrollIntoView({ block: 'center' });
    });
    return;
  }
  if (action.type === 'changed') {
    taskActionNotice = '通知对应的任务已变化，请在历史任务中查看。';
    render();
    return;
  }
  // 'none' (stale, resolved, expired, or unknown run): the click only raises
  // the app; it must never resurrect, approve, or submit anything.
  render();
  if (action.type === 'thread') void selectThread(action.threadId);
});
void desktopBridge.listenContextSidecarStatus((status) => {
  update(setContextSidecarStatus(model, status));
});
void desktopBridge.listenDreamMaintenanceStatus((status) => {
  update(setDreamMaintenanceStatus(model, status));
});
workspaceReady = loadDefaultWorkspace();

historyStartupReady = (async () => {
  // The saved task's recent window is independent of the sidebar summary.
  // Start both reads together so first paint does not pay two cold runtime
  // launches in series. The page is still rendered incrementally below.
  const savedPage = savedNavigationThreadId();
  const savedPageRequest = savedPage
    ? loadInitialHistoryPage(savedPage).catch(() => undefined)
    : Promise.resolve(undefined);
  try {
    await Promise.all([refreshDashboard({ startup: true }), savedPageRequest]);
    const threadPaths = model.threads.filter(hasPersistedTurn).map((t) => t.cwd).filter(Boolean);
    const pruned = pruneAutoPollutedBookmarks(projectCatalog, threadPaths);
    if (pruned.removedIds.length > 0) {
      const removedSet = new Set(pruned.removedIds);
      projectCatalog = pruned.bookmarks;
      for (let i = projectOrderIds.length - 1; i >= 0; i -= 1) {
        if (removedSet.has(projectOrderIds[i])) projectOrderIds.splice(i, 1);
      }
      for (const removedId of removedSet) expandedProjectIds.delete(removedId);
      if (lastProjectId && removedSet.has(lastProjectId)) {
        lastProjectId = projectCatalog[0]?.id ?? '';
        try {
          if (lastProjectId) localStorage.setItem(LAST_PROJECT_STORAGE_KEY, lastProjectId);
          else localStorage.removeItem(LAST_PROJECT_STORAGE_KEY);
        } catch { /* storage may be unavailable */ }
      }
      if (lastNewTaskProjectId && lastNewTaskProjectId !== PROJECTLESS_ID && removedSet.has(lastNewTaskProjectId)) {
        persistLastNewTaskProjectId('');
      }
      persistProjectCatalog();
      try { localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(projectOrderIds)); } catch { /* storage may be unavailable */ }
    }
  } finally {
    // Finalize the project sidebar once (catalog + discovered together).
    // Do this even when the dashboard read fails so the list is not stuck on skeleton.
    if (!projectThreadsSummaryReady) {
      projectThreadsSummaryReady = true;
      updateThreadList();
    }
  }
  await restoreSavedNavigation();
})();

// Legacy 'hmcodex.pinnedModel' migration: migrate-then-delete, vetted against
// the configured model list. Never used as a per-task override.
pinMigrationReady = desktopBridge.isNative()
  ? migrateLegacyPinnedModel({
    storage: localStorage,
    loadConfig: async () => (await desktopBridge.modelConfig())?.config,
    configuredModels: () => desktopBridge.configuredModelIds(),
    saveConfig: async (config) => (await desktopBridge.saveModelConfig(config)).config,
    refreshRuntime: async () => {
      const snapshot = await desktopBridge.runtimeSnapshot();
      if (snapshot) model = setRuntimeReady(model, snapshot);
    },
    log: (message) => console.warn(message)
  }).then((result) => {
    if (result.notice) {
      // Startup writes only to storage; Settings 「模型与路由」 shows it once.
      storePinMigrationNotice(localStorage, result.notice);
    }
  }).catch(() => undefined)
  : Promise.resolve();

runtimeHydrationReady = (async () => {
  try {
    const snapshot = await desktopBridge.runtimeSnapshot();
    update(setRuntimeReady(model, snapshot));
    if (desktopBridge.isNative()) {
      void desktopBridge.modelConfig().then((response) => {
        if (!response || settingsConfig) return;
        settingsConfig = response.config;
        settingsConfigPath = response.configPath;
        syncComposerModelPicker();
        if (taskDiagnosisVisible) syncTaskDiagnosisModelField();
      }).catch(() => undefined);
      // Reconcile orphaned execution state in the background after marking the
      // runtime ready. Each task process also reconciles before executing, so
      // blocking launchReady on a second startup Node process only delays submits.
      void desktopBridge.reconcileRuntimeState().then((recovery) => {
        recordRecovery(recovery);
        if (recovery.reconciled > 0) {
          update(appendTimelineItem(model, {
            kind: 'STATUS',
            title: '运行状态恢复',
            body: `已回收 ${recovery.reconciled} 条上次异常退出留下的受控状态记录。未自动重放任何任务或副作用。`,
            status: 'COMPLETE'
          }));
        }
      }).catch(() => undefined);
    }
  } catch (error) {
    update({
      ...model,
      connection: {
        state: 'ERROR',
        mode: 'LOCAL_RUNTIME',
        label: compactError(error)
      },
      // We are already inside the native Tauri shell when this check fails.
      // Keep the runtime identity truthful so a health-check error cannot
      // make the UI fall back to the misleading Web Preview label.
      runtime: {
        ...model.runtime,
        platform: 'WINDOWS',
        runtimeReady: false
      }
    });
    // The submit path retries the health check when the user submits after a
    // transient startup failure. Do not start a second dashboard process here.
  }
})();

// Hydrate the persistent composer metric after startup without delaying history
// or requiring the user to open the diagnostics/context panel.
void Promise.all([historyStartupReady, runtimeHydrationReady, workspaceReady]).then(async () => {
  app.dataset.startupHydration = 'complete';
  if (desktopBridge.isNative() && model.runtime.runtimeReady) {
    ensureDreamMaintenanceStarted();
    startScheduleCoordinator();
    scheduleBackgroundDetails();
  }
});
