import type {
  CouncilReadModel,
  HarnessReadModel,
  RunState,
  RuntimeSnapshot,
  RuntimeContextSidecarStatus,
  RuntimeDreamMaintenanceStatus,
  SubAgentReadModel,
  TimelineItem,
  WorkspaceEntry,
  WorkspaceFile
} from './models';
import type { ComposerImageAttachment } from './image-attachments';
import { sameWorkspaceRoot } from './workspace';
import { splitCompleteInlineThinking } from './thinking-stream';
import { isConversationTimelineItem } from './timeline-visibility';

const makeId = (prefix: string, nowMs = Date.now()): string =>
  `${prefix}-${nowMs}-${Math.random().toString(36).slice(2, 9)}`;

export const createInitialReadModel = (): HarnessReadModel => ({
  schemaVersion: '1.0',
  projectionVersion: 1,
  connection: {
    state: 'CONNECTING',
    mode: 'MOCK',
    label: '正在启动本地运行时'
  },
  runtime: {
    platform: 'WEB_PREVIEW',
    version: '0.1.0',
    readOnly: true,
    workspaceRead: true,
    commandExecution: false,
    networkSideEffects: false
  },
  threads: [],
  subAgents: [],
  councils: [],
  approvals: [],
  feedback: [],
  memories: [],
  dreamRuns: [],
  plugins: [],
  pluginVersions: [],
  evolutionProposals: [],
  evolutionReports: [],
  decisions: [],
  timeline: [
    {
      itemId: 'welcome',
      kind: 'AGENT',
      title: 'dda',
      body: 'Windows 工作台已启动。你可以授权一个项目目录，然后让 dda 直接完成任务。',
      status: 'COMPLETE',
      createdAtMs: Date.now()
    }
  ],
  workspace: {
    granted: false,
    rootLabel: '默认工作区',
    currentPath: '',
    entries: [],
    stale: false
  },
  composer: {
    mode: 'CONTROLLED',
    enabled: true,
    placeholder: '描述任务，必要的副作用会逐项请求审批'
  }
});

const positiveCreatedAtMs = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;

/** Keep the creation time already shown for this thread. A history page, a
 * dashboard refresh, or another session's copy can carry a different
 * createdAtMs; adopting it would move the sidebar row when the user only
 * selected a task. The first positive time wins. A missing or zero time does
 * not block a later real one. */
export const pinThreadCreatedAt = <T extends { createdAtMs: number }>(
  previous: { createdAtMs: number } | undefined,
  incoming: T
): T => {
  const pinned = positiveCreatedAtMs(previous?.createdAtMs);
  if (pinned === undefined || pinned === incoming.createdAtMs) return incoming;
  return { ...incoming, createdAtMs: pinned };
};

export const setThreads = (
  model: HarnessReadModel,
  threads: HarnessReadModel['threads']
): HarnessReadModel => {
  const previousById = new Map(model.threads.map((thread) => [thread.id, thread]));
  const pinned = threads.map((thread) => {
    const previous = previousById.get(thread.id);
    const next = pinThreadCreatedAt(previous, thread);
    const previousUpdatedAt = positiveCreatedAtMs(previous?.updatedAtMs);
    const incomingUpdatedAt = positiveCreatedAtMs(next.updatedAtMs) ?? 0;
    if (previousUpdatedAt !== undefined && previousUpdatedAt > incomingUpdatedAt) {
      return { ...next, updatedAtMs: previousUpdatedAt };
    }
    return next;
  });
  return {
    ...model,
    projectionVersion: model.projectionVersion + 1,
    threads: pinned.slice().sort((left, right) =>
      (right.updatedAtMs || right.createdAtMs || 0) - (left.updatedAtMs || left.createdAtMs || 0)
      || left.id.localeCompare(right.id))
  };
};

export const setActiveThread = (
  model: HarnessReadModel,
  threadId: string | undefined,
  resume = false
): HarnessReadModel => ({
  ...model,
  projectionVersion: model.projectionVersion + 1,
  ...(threadId ? { activeThreadId: threadId } : { activeThreadId: undefined }),
  ...(threadId && resume ? { resumeThreadId: threadId } : { resumeThreadId: undefined })
});

export const upsertApproval = (
  model: HarnessReadModel,
  approval: HarnessReadModel['approvals'][number]
): HarnessReadModel => {
  const index = model.approvals.findIndex((item) => item.requestId === approval.requestId);
  const approvals = model.approvals.slice();
  if (index < 0) approvals.push(approval);
  else approvals[index] = approval;
  return { ...model, projectionVersion: model.projectionVersion + 1, approvals };
};

// A delayed runtime event must not keep a locally expired request actionable.
// This is a UI projection only; the runtime still validates every decision.
export const expireRequestedApprovals = (model: HarnessReadModel, now = Date.now()): HarnessReadModel => {
  let changed = false;
  const approvals = model.approvals.map((approval) => {
    if (approval.state !== 'REQUESTED' || approval.approvalExpiresAt === undefined || approval.approvalExpiresAt > now) return approval;
    changed = true;
    return { ...approval, state: 'EXPIRED' as const };
  });
  return changed ? { ...model, approvals, projectionVersion: model.projectionVersion + 1 } : model;
};

export const cancelPendingApprovals = (model: HarnessReadModel): HarnessReadModel => {
  const approvals = model.approvals.map((approval) => approval.state === 'REQUESTED'
    ? { ...approval, state: 'CANCELLED' as const }
    : approval);
  if (approvals.every((approval, index) => approval === model.approvals[index])) return model;
  return { ...model, projectionVersion: model.projectionVersion + 1, approvals };
};

export const setRuntimeReady = (
  model: HarnessReadModel,
  snapshot?: RuntimeSnapshot
): HarnessReadModel => ({
  ...model,
  projectionVersion: model.projectionVersion + 1,
  connection: {
    state: 'READY',
    mode: snapshot ? 'LOCAL_RUNTIME' : 'MOCK',
    label: snapshot ? 'Windows 本地运行时已就绪' : 'Web 预览使用模拟运行时'
  },
  // Fresh health replaces runtime, including cellsAvailability. cellsSession
  // stays on the model so a per-invoke health check cannot erase a live session.
  runtime: snapshot ?? model.runtime,
  // Historical snapshots may still carry the old mode. Never use it to grant
  // capabilities or select a different execution path for the next task.
  composer: { ...model.composer, mode: 'CONTROLLED', placeholder: '描述任务，必要的副作用会逐项请求审批' }
});

export const setCellsSession = (
  model: HarnessReadModel,
  session: HarnessReadModel['cellsSession']
): HarnessReadModel => ({
  ...model,
  projectionVersion: model.projectionVersion + 1,
  cellsSession: session
});

export const setContextSidecarStatus = (
  model: HarnessReadModel,
  status?: RuntimeContextSidecarStatus
): HarnessReadModel => status
  ? {
      ...model,
      projectionVersion: model.projectionVersion + 1,
      runtime: { ...model.runtime, contextSidecar: status }
    }
  : model;

export type DreamMaintenanceAutoStartInput = {
  native: boolean;
  runtimeReady: boolean;
  userStopped: boolean;
  taskRunning: boolean;
  alreadyRunning: boolean;
  attempted: boolean;
};

/** Dream maintenance starts with the desktop app. A stop applies only to this process. */
export const shouldAutoStartDreamMaintenance = (input: DreamMaintenanceAutoStartInput): boolean =>
  input.native
  && input.runtimeReady
  && !input.userStopped
  && !input.taskRunning
  && !input.alreadyRunning
  && !input.attempted;

export const setDreamMaintenanceStatus = (
  model: HarnessReadModel,
  status?: RuntimeDreamMaintenanceStatus
): HarnessReadModel => status
  ? {
      ...model,
      projectionVersion: model.projectionVersion + 1,
      runtime: { ...model.runtime, dreamMaintenance: status }
    }
  : model;

export const appendTimelineItem = (
  model: HarnessReadModel,
  item: Omit<TimelineItem, 'itemId' | 'createdAtMs'> & Partial<Pick<TimelineItem, 'itemId' | 'createdAtMs'>>
): HarnessReadModel => {
  const createdAtMs = item.createdAtMs ?? Date.now();
  return {
    ...model,
    projectionVersion: model.projectionVersion + 1,
    timeline: model.timeline.concat({
      ...item,
      itemId: item.itemId ?? makeId('item', createdAtMs),
      createdAtMs
    })
  };
};

export const isGenericTaskTitle = (value: string | undefined): boolean => {
  const trimmed = value?.trim() ?? '';
  return !trimmed
    || /^(?:dda task|new thread|未命名会话)$/iu.test(trimmed)
    || /^Thread\s+[a-f\d]{8,}$/iu.test(trimmed);
};

export const beginRun = (
  model: HarnessReadModel,
  prompt: string,
  images?: ComposerImageAttachment[],
  displayBody?: string,
  nowMs?: number
): HarnessReadModel => {
  const startedAtMs = typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs > 0
    ? Math.round(nowMs)
    : Date.now();
  const runId = makeId('run', startedAtMs);
  const userBody = displayBody !== undefined ? displayBody : prompt;
  const activeThread = model.activeThreadId
    ? model.threads.find((item) => item.id === model.activeThreadId)
    : undefined;
  const sameWorkspaceThread = activeThread
    && (!activeThread.cwd || !model.workspace.rootPath || sameWorkspaceRoot(activeThread.cwd, model.workspace.rootPath))
    ? activeThread
    : undefined;
  const inheritedTitle = [sameWorkspaceThread?.title, model.activeRun?.title]
    .find((candidate) => !isGenericTaskTitle(candidate))
    ?.trim();
  const runTitleSource = inheritedTitle || userBody.trim() || prompt;
  const withUser = appendTimelineItem(model, {
    kind: 'USER',
    title: '你',
    body: userBody,
    status: 'COMPLETE',
    createdAtMs: startedAtMs,
    ...(images?.length ? { images: images.slice() } : {})
  });
  return {
    ...withUser,
    projectionVersion: withUser.projectionVersion + 1,
    activeRun: {
      runId,
      title: runTitleSource.length > 52 ? `${runTitleSource.slice(0, 52)}...` : runTitleSource,
      state: 'PLANNING',
      startedAtMs
    },
    subAgents: [],
    councils: [],
    // A follow-up is typed while this run is still going, then queued.
    composer: { ...withUser.composer, enabled: true }
  };
};

/**
 * Align the active run's launch timestamp and matching leading USER item when
 * the runtime's `run.started` OS timestamp diverges significantly from the
 * local WebView timestamp (e.g. Chromium/WebView2 post-sleep QPC lag).
 */
export const reconcileRunStartTimestamp = (
  model: HarnessReadModel,
  runtimeStartedAtMs: number,
  maxSkewMs = 60_000
): HarnessReadModel => {
  if (!Number.isFinite(runtimeStartedAtMs) || runtimeStartedAtMs <= 0 || !model.activeRun) {
    return model;
  }
  const activeStartMs = model.activeRun.startedAtMs;
  if (!Number.isFinite(activeStartMs) || Math.abs(runtimeStartedAtMs - activeStartMs) <= maxSkewMs) {
    return model;
  }
  const alignedMs = Math.round(runtimeStartedAtMs);
  let userIndex = -1;
  for (let index = model.timeline.length - 1; index >= 0; index -= 1) {
    const item = model.timeline[index];
    if (item.kind === 'USER' && item.createdAtMs === activeStartMs) {
      userIndex = index;
      break;
    }
  }
  const nextTimeline = userIndex >= 0
    ? model.timeline.map((item, index) => (index === userIndex ? { ...item, createdAtMs: alignedMs } : item))
    : model.timeline;
  return {
    ...model,
    projectionVersion: model.projectionVersion + 1,
    activeRun: {
      ...model.activeRun,
      startedAtMs: alignedMs
    },
    timeline: nextTimeline
  };
};

export const setRunState = (model: HarnessReadModel, state: RunState): HarnessReadModel => {
  if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(state)) model = cancelPendingApprovals(model);
  return {
    ...model,
    projectionVersion: model.projectionVersion + 1,
    activeRun: model.activeRun ? { ...model.activeRun, state } : undefined,
    composer: {
      ...model.composer,
      // In-progress states must leave the composer as it is. Closing it here
      // disables the box for the whole task while the placeholder still says
      // a follow-up can be typed. Terminal states open it for the next task.
      enabled: state === 'SUCCEEDED' || state === 'FAILED' || state === 'CANCELLED'
        ? true
        : model.composer.enabled
    }
  };
};

export const upsertStreamingAgent = (
  model: HarnessReadModel,
  itemId: string,
  delta: string,
  complete = false,
  runId?: string,
  createdAtMs?: number
): HarnessReadModel => {
  const index = model.timeline.findIndex((item) => item.itemId === itemId);
  const nextTimeline = model.timeline.slice();
  if (index < 0) {
    nextTimeline.push({
      itemId,
      ...(runId ? { runId } : {}),
      kind: 'AGENT',
      title: 'dda',
      body: delta,
      status: complete ? 'COMPLETE' : 'STREAMING',
      createdAtMs: typeof createdAtMs === 'number' && Number.isFinite(createdAtMs) && createdAtMs > 0
        ? createdAtMs
        : Date.now()
    });
  } else {
    const current = nextTimeline[index];
    nextTimeline[index] = {
      ...current,
      body: current.body + delta,
      status: complete ? 'COMPLETE' : 'STREAMING'
    };
  }
  return {
    ...model,
    projectionVersion: model.projectionVersion + 1,
    timeline: nextTimeline
  };
};

export const upsertStreamingThinking = (
  model: HarnessReadModel,
  itemId: string,
  delta: string,
  options: { complete?: boolean; runId?: string; label?: string; nowMs?: number } = {}
): HarnessReadModel => {
  const complete = Boolean(options.complete);
  const index = model.timeline.findIndex((item) => item.itemId === itemId);
  if (index < 0 && !delta && complete) return model;
  const nextTimeline = model.timeline.slice();
  const now = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) && options.nowMs > 0
    ? options.nowMs
    : Date.now();
  if (index < 0) {
    nextTimeline.push({
      itemId,
      ...(options.runId ? { runId: options.runId } : {}),
      kind: 'AGENT',
      title: '思考过程',
      body: delta,
      status: complete ? 'COMPLETE' : 'STREAMING',
      createdAtMs: now,
      thinking: true,
      ...(options.label ? { thinkingLabel: options.label } : {}),
      ...(complete ? { thinkingCompletedAtMs: now } : {})
    });
  } else {
    const current = nextTimeline[index];
    const nextStatus = complete ? 'COMPLETE' : current.status;
    nextTimeline[index] = {
      ...current,
      body: current.body + delta,
      status: nextStatus,
      ...(options.label && !current.thinkingLabel ? { thinkingLabel: options.label } : {}),
      ...(complete && !current.thinkingCompletedAtMs ? { thinkingCompletedAtMs: now } : {})
    };
  }
  return {
    ...model,
    projectionVersion: model.projectionVersion + 1,
    timeline: nextTimeline
  };
};

export const completeAllStreamingThinking = (
  model: HarnessReadModel,
  runId?: string,
  nowMs?: number
): HarnessReadModel => {
  let changed = false;
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs) && nowMs > 0 ? nowMs : Date.now();
  const nextTimeline = model.timeline.map((item) => {
    if (!item.thinking || item.status !== 'STREAMING') return item;
    if (runId && item.runId && item.runId !== runId) return item;
    changed = true;
    return {
      ...item,
      status: 'COMPLETE' as const,
      thinkingCompletedAtMs: item.thinkingCompletedAtMs ?? now
    };
  });
  return changed
    ? { ...model, projectionVersion: model.projectionVersion + 1, timeline: nextTimeline }
    : model;
};

/**
 * Mark an existing streamed response complete without creating a placeholder
 * row when the provider finished without sending any deltas.
 */
export const completeStreamingAgent = (
  model: HarnessReadModel,
  itemId: string
): HarnessReadModel => model.timeline.some((item) => item.itemId === itemId)
  ? upsertStreamingAgent(model, itemId, '', true)
  : model;

export interface StreamingScope {
  stepId?: string;
  attempt?: number;
}

const streamingScopePrefix = (runId: string, scope?: StreamingScope): string => {
  const stepId = typeof scope?.stepId === 'string'
    ? scope.stepId.trim().replace(/[^a-zA-Z0-9._:-]+/gu, '_').slice(0, 64)
    : '';
  if (!stepId) return runId;
  const attempt = typeof scope?.attempt === 'number' && Number.isInteger(scope.attempt) && scope.attempt > 0
    ? scope.attempt
    : 1;
  return `${runId}-s${stepId}-a${attempt}`;
};

/** One assistant bubble per (step, attempt, model round), so later rounds and steps land after the tool cards. */
export const streamingResponseItemId = (runId: string, round: number, scope?: StreamingScope): string =>
  `${streamingScopePrefix(runId, scope)}-response-r${Number.isInteger(round) && round > 0 ? round : 1}`;

/** One thinking bubble per (step, attempt, model round). */
export const streamingThinkingItemId = (runId: string, round: number, scope?: StreamingScope): string =>
  `${streamingScopePrefix(runId, scope)}-thinking-r${Number.isInteger(round) && round > 0 ? round : 1}`;

/**
 * Finish streamed assistant text without moving it. Tool cards appended afterwards
 * then sit between this round and the next round's thinking or reply.
 */
export const completeStreamingResponses = (
  model: HarnessReadModel,
  runId?: string,
  exceptItemId?: string
): HarnessReadModel => {
  let changed = false;
  const nextTimeline = model.timeline.map((item) => {
    if (item.kind !== 'AGENT' || item.thinking || item.status !== 'STREAMING') return item;
    if (runId && item.runId !== runId) return item;
    if (exceptItemId && item.itemId === exceptItemId) return item;
    changed = true;
    return { ...item, status: 'COMPLETE' as const };
  });
  return changed
    ? { ...model, projectionVersion: model.projectionVersion + 1, timeline: nextTimeline }
    : model;
};

/** Trim only the failed stream attempt's tail from a still-STREAMING bubble (Fix 2 desktop). */
export const discardStreamingTail = (
  model: HarnessReadModel,
  itemId: string,
  chars: number,
  options?: { dropIfEmpty?: boolean }
): HarnessReadModel => {
  if (!Number.isFinite(chars) || chars <= 0) return model;
  const index = model.timeline.findIndex((item) => item.itemId === itemId);
  if (index < 0) return model;
  const current = model.timeline[index];
  if (current.status !== 'STREAMING') return model;
  const nextBody = current.body.slice(0, Math.max(0, current.body.length - chars));
  const nextTimeline = model.timeline.slice();
  if (options?.dropIfEmpty && nextBody.trim().length === 0) {
    nextTimeline.splice(index, 1);
  } else {
    nextTimeline[index] = {
      ...current,
      body: nextBody
    };
  }
  return {
    ...model,
    projectionVersion: model.projectionVersion + 1,
    timeline: nextTimeline
  };
};

export interface SettleFinalTaskResponseOptions {
  localRunId: string;
  runtimeRunId?: string;
  rawText: string;
  streamObserved: boolean;
  nowMs?: number;
  modelLabel?: string;
}

/**
 * Reconcile a settled run's final response against streamed timeline items
 * without duplicating replies when hidden STATUS rows (such as harness.progress)
 * arrive after the streamed answer or when a caller settles a background run.
 */
export const settleFinalTaskResponse = (
  model: HarnessReadModel,
  options: SettleFinalTaskResponseOptions
): HarnessReadModel => {
  const now = typeof options.nowMs === 'number' && Number.isFinite(options.nowMs) && options.nowMs > 0
    ? options.nowMs
    : Date.now();
  let next = completeAllStreamingThinking(model, options.runtimeRunId, now);
  next = completeStreamingResponses(next, options.runtimeRunId);

  const withoutEmptyPlaceholders = next.timeline.filter((item) => !(
    item.kind === 'AGENT'
    && !item.thinking
    && item.itemId !== 'welcome'
    && !item.body.trim()
    && (!options.runtimeRunId || item.runId === options.runtimeRunId)
  ));
  if (withoutEmptyPlaceholders.length !== next.timeline.length) {
    next = {
      ...next,
      projectionVersion: next.projectionVersion + 1,
      timeline: withoutEmptyPlaceholders
    };
  }

  const splitFinal = splitCompleteInlineThinking(options.rawText ?? '');
  const visibleText = splitFinal.visibleText || (options.rawText ?? '');
  const finalVisibleTrimmed = visibleText.trim();

  const findLastUserIndex = (timeline: readonly TimelineItem[]): number => {
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      const item = timeline[i];
      if (item.kind === 'USER' && (!options.runtimeRunId || !item.runId || item.runId === options.runtimeRunId)) {
        return i;
      }
    }
    return -1;
  };

  const lastUserIndex = findLastUserIndex(next.timeline);
  const belongsToCurrentRun = (item: TimelineItem, index: number): boolean =>
    options.runtimeRunId ? item.runId === options.runtimeRunId : index > lastUserIndex;

  let lastVisibleAgentIndex = -1;
  let lastVisibleConvNonAgentIndex = -1;
  for (let i = 0; i < next.timeline.length; i += 1) {
    const item = next.timeline[i];
    if (!belongsToCurrentRun(item, i)) continue;
    if (item.kind === 'AGENT' && !item.thinking && item.itemId !== 'welcome' && item.body.trim().length > 0) {
      lastVisibleAgentIndex = i;
    } else if (item.kind !== 'USER' && item.kind !== 'AGENT' && !item.thinking && isConversationTimelineItem(item)) {
      lastVisibleConvNonAgentIndex = i;
    }
  }

  if (!options.streamObserved && lastVisibleAgentIndex < 0) {
    if (splitFinal.thinkingText && !next.timeline.some((item, i) => belongsToCurrentRun(item, i) && Boolean(item.thinking))) {
      next = upsertStreamingThinking(next, `${options.localRunId}-thinking-final`, splitFinal.thinkingText, {
        complete: true,
        runId: options.runtimeRunId,
        label: '思考过程',
        nowMs: now
      });
    }
    if (finalVisibleTrimmed) {
      next = upsertStreamingAgent(next, `${options.localRunId}-response`, visibleText, true, options.runtimeRunId, now);
    }
  } else if (finalVisibleTrimmed) {
    if (lastVisibleAgentIndex < 0) {
      next = upsertStreamingAgent(next, `${options.localRunId}-response-final`, finalVisibleTrimmed, true, options.runtimeRunId, now);
    } else if (lastVisibleAgentIndex < lastVisibleConvNonAgentIndex) {
      if (next.timeline[lastVisibleAgentIndex].body.trim() !== finalVisibleTrimmed) {
        next = upsertStreamingAgent(next, `${options.localRunId}-response-final`, finalVisibleTrimmed, true, options.runtimeRunId, now);
      }
    } else {
      const existing = next.timeline[lastVisibleAgentIndex];
      const existingTrimmed = existing.body.trim();
      if (existingTrimmed !== finalVisibleTrimmed && finalVisibleTrimmed.startsWith(existingTrimmed)) {
        const nextTimeline = next.timeline.slice();
        nextTimeline[lastVisibleAgentIndex] = { ...existing, body: visibleText, status: 'COMPLETE' };
        next = {
          ...next,
          projectionVersion: next.projectionVersion + 1,
          timeline: nextTimeline
        };
      }
    }
  }

  if (options.modelLabel) {
    const updatedLastUserIndex = findLastUserIndex(next.timeline);
    let stamped = false;
    const stampedTimeline = next.timeline.map((item, i) => {
      if (
        item.kind === 'AGENT'
        && !item.thinking
        && !item.modelLabel
        && item.itemId !== 'welcome'
        && (options.runtimeRunId
          ? (item.runId ? item.runId === options.runtimeRunId : i > updatedLastUserIndex)
          : i > updatedLastUserIndex)
      ) {
        stamped = true;
        return { ...item, modelLabel: options.modelLabel };
      }
      return item;
    });
    if (stamped) {
      next = {
        ...next,
        projectionVersion: next.projectionVersion + 1,
        timeline: stampedTimeline
      };
    }
  }

  return next;
};

export const setWorkspace = (
  model: HarnessReadModel,
  rootLabel: string,
  currentPath: string,
  entries: WorkspaceEntry[],
  rootPath?: string
): HarnessReadModel => {
  const nextRoot = rootPath ?? model.workspace.rootPath;
  const threadRoot = model.threads.find((thread) => thread.id === model.activeThreadId)?.cwd;
  const rootChanged = Boolean(rootPath && [model.workspace.rootPath, threadRoot]
    .some((previous) => previous && !sameWorkspaceRoot(previous, rootPath)));
  return {
    ...model,
    ...(rootChanged ? {
      activeThreadId: undefined,
      resumeThreadId: undefined,
      activeRun: undefined,
      timeline: [],
      subAgents: [],
      councils: [],
      approvals: [],
      decisions: [],
      continuousVerification: [],
      processVerification: undefined,
      composer: { ...model.composer, enabled: true }
    } : {}),
    projectionVersion: model.projectionVersion + 1,
    workspace: {
      granted: true,
      rootLabel,
      ...(nextRoot ? { rootPath: nextRoot } : {}),
      currentPath,
      entries,
      stale: false
    }
  };
};

export const clearWorkspace = (model: HarnessReadModel): HarnessReadModel => ({
  ...model,
  projectionVersion: model.projectionVersion + 1,
  workspace: {
    granted: false,
    rootLabel: '未绑定项目',
    rootPath: undefined,
    currentPath: '',
    entries: [],
    stale: false,
    selectedFile: undefined
  }
});

export const setWorkspaceFile = (
  model: HarnessReadModel,
  selectedFile: WorkspaceFile
): HarnessReadModel => ({
  ...model,
  projectionVersion: model.projectionVersion + 1,
  workspace: { ...model.workspace, selectedFile }
});

export const upsertSubAgent = (
  model: HarnessReadModel,
  patch: Partial<SubAgentReadModel> & Pick<SubAgentReadModel, 'agentId'>
): HarnessReadModel => {
  const index = model.subAgents.findIndex((item) => item.agentId === patch.agentId);
  const now = Date.now();
  const nextSubAgents = [...model.subAgents];
  if (index >= 0) {
    nextSubAgents[index] = {
      ...nextSubAgents[index],
      ...patch,
      updatedAtMs: patch.updatedAtMs ?? now
    };
  } else {
    nextSubAgents.push({
      agentId: patch.agentId,
      name: patch.name ?? patch.agentId,
      task: patch.task ?? patch.agentId,
      state: patch.state ?? 'RUNNING',
      startedAtMs: patch.startedAtMs ?? now,
      updatedAtMs: patch.updatedAtMs ?? now,
      ...(patch.runId ? { runId: patch.runId } : {}),
      ...(patch.role ? { role: patch.role } : {}),
      ...(patch.mode ? { mode: patch.mode } : {}),
      ...(patch.isolation ? { isolation: patch.isolation } : {}),
      ...(patch.dependsOn?.length ? { dependsOn: patch.dependsOn } : {}),
      ...(patch.worktreeBranch ? { worktreeBranch: patch.worktreeBranch } : {}),
      ...(patch.changedFilesCount !== undefined ? { changedFilesCount: patch.changedFilesCount } : {}),
      ...(patch.toolCallsCount !== undefined ? { toolCallsCount: patch.toolCallsCount } : {}),
      ...(patch.model ? { model: patch.model } : {}),
      ...(patch.turn !== undefined ? { turn: patch.turn } : {}),
      ...(patch.totalTokens !== undefined ? { totalTokens: patch.totalTokens } : {}),
      ...(patch.round !== undefined ? { round: patch.round } : {}),
      ...(patch.currentTool ? { currentTool: patch.currentTool } : {}),
      ...(patch.errorCode ? { errorCode: patch.errorCode } : {}),
      ...(patch.integrated !== undefined ? { integrated: patch.integrated } : {}),
      ...(patch.summaryPreview ? { summaryPreview: patch.summaryPreview } : {})
    });
  }
  return {
    ...model,
    projectionVersion: model.projectionVersion + 1,
    subAgents: nextSubAgents
  };
};

export const upsertCouncil = (
  model: HarnessReadModel,
  patch: Partial<CouncilReadModel> & Pick<CouncilReadModel, 'councilId'>
): HarnessReadModel => {
  const existingList = Array.isArray(model.councils) ? model.councils : [];
  const index = existingList.findIndex((item) => item.councilId === patch.councilId);
  const now = Date.now();
  const nextCouncils = [...existingList];
  if (index >= 0) {
    nextCouncils[index] = {
      ...nextCouncils[index],
      ...patch,
      experts: patch.experts ?? nextCouncils[index].experts,
      updatedAtMs: patch.updatedAtMs ?? now
    };
  } else {
    nextCouncils.push({
      councilId: patch.councilId,
      topic: patch.topic ?? patch.councilId,
      preset: patch.preset ?? 'general',
      presetLabel: patch.presetLabel ?? '专家团',
      state: patch.state ?? 'RUNNING',
      phase: patch.phase ?? 'PROPOSALS',
      experts: patch.experts ?? [],
      startedAtMs: patch.startedAtMs ?? now,
      updatedAtMs: patch.updatedAtMs ?? now,
      ...(patch.runId ? { runId: patch.runId } : {}),
      ...(patch.roundsPlanned !== undefined ? { roundsPlanned: patch.roundsPlanned } : {}),
      ...(patch.roundsCompleted !== undefined ? { roundsCompleted: patch.roundsCompleted } : {}),
      ...(patch.outcome ? { outcome: patch.outcome } : {}),
      ...(patch.confidence ? { confidence: patch.confidence } : {}),
      ...(patch.verdictPreview ? { verdictPreview: patch.verdictPreview } : {}),
      ...(patch.chairModel ? { chairModel: patch.chairModel } : {}),
      ...(patch.expertCount !== undefined ? { expertCount: patch.expertCount } : {}),
      ...(patch.succeededCount !== undefined ? { succeededCount: patch.succeededCount } : {}),
      ...(patch.failedCount !== undefined ? { failedCount: patch.failedCount } : {}),
      ...(patch.distinctModels ? { distinctModels: patch.distinctModels } : {}),
      ...(patch.isMultiModel !== undefined ? { isMultiModel: patch.isMultiModel } : {}),
      ...(patch.consensusCount !== undefined ? { consensusCount: patch.consensusCount } : {}),
      ...(patch.disagreementCount !== undefined ? { disagreementCount: patch.disagreementCount } : {}),
      ...(patch.totalTokens !== undefined ? { totalTokens: patch.totalTokens } : {}),
      ...(patch.durationMs !== undefined ? { durationMs: patch.durationMs } : {})
    });
  }
  return {
    ...model,
    projectionVersion: model.projectionVersion + 1,
    councils: nextCouncils
  };
};
