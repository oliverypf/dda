import type { RuntimeEvent, TimelineItem } from './models';
import { isConversationTimelineItem } from './timeline-visibility';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const eventPersistedKind = (event: RuntimeEvent): string =>
  typeof event.payload?.persistedKind === 'string' ? event.payload.persistedKind : event.kind;

/**
 * Unwrap coordinator-enveloped `RuntimeEvent` payloads on the history read path
 * without modifying persisted envelopes or clobbering `persistedKind`.
 */
export const unwrapHistoryEventPayload = (event: RuntimeEvent): Record<string, unknown> => {
  const payload = isPlainObject(event.payload) ? event.payload : {};
  const persistedKind = typeof payload.persistedKind === 'string' ? payload.persistedKind : undefined;
  if (
    payload.type === 'RuntimeEvent'
    && isPlainObject(payload.payload)
    && (!persistedKind || !payload.kind || payload.kind === persistedKind)
  ) {
    return {
      ...payload,
      ...payload.payload,
      ...(persistedKind ? { persistedKind } : {})
    };
  }
  return payload;
};

/**
 * Concatenate chronological history pages (`olderPagesOldestFirst` followed by
 * `newerEvents`) and deduplicate repeated events while preserving order.
 */
export const mergeChronologicalHistoryEvents = (
  olderPagesOldestFirst: readonly (readonly RuntimeEvent[])[],
  newerEvents: readonly RuntimeEvent[]
): RuntimeEvent[] => {
  const seen = new Set<string>();
  const merged: RuntimeEvent[] = [];
  const pushUnique = (event: RuntimeEvent): void => {
    const key = event.eventId || `${event.runId}:${event.sequence}:${eventPersistedKind(event)}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(event);
  };
  for (const page of olderPagesOldestFirst) {
    for (const event of page) pushUnique(event);
  }
  for (const event of newerEvents) pushUnique(event);
  return merged;
};

/**
 * Build a stateful predicate that suppresses `ToolCallRequested` history rows
 * when the call was blocked (`ToolActionNotExecuted`), completed
 * (`ToolInvocationCompleted`), or duplicated with the same `(runId, id)`.
 */
export const planHistoryToolRequestSuppression = (
  events: readonly RuntimeEvent[]
): ((event: RuntimeEvent) => boolean) => {
  const notExecutedIds = new Set<string>();
  const completedIds = new Set<string>();
  const completedCountsByRunName = new Map<string, number>();

  for (const event of events) {
    const persistedKind = eventPersistedKind(event);
    const payload = unwrapHistoryEventPayload(event);
    const id = typeof payload.id === 'string' ? payload.id : '';
    const name = typeof payload.name === 'string' ? payload.name : '';
    if (persistedKind === 'ToolActionNotExecuted' && id) {
      notExecutedIds.add(`${event.runId}:${id}`);
      continue;
    }
    if (persistedKind !== 'ToolInvocationCompleted') continue;
    if (id) {
      completedIds.add(`${event.runId}:${id}`);
    } else if (name) {
      const nameKey = `${event.runId}:${name}`;
      completedCountsByRunName.set(nameKey, (completedCountsByRunName.get(nameKey) ?? 0) + 1);
    }
  }

  const seenRequestIds = new Set<string>();
  return (event: RuntimeEvent): boolean => {
    const payload = unwrapHistoryEventPayload(event);
    const id = typeof payload.id === 'string' ? payload.id : '';
    const name = typeof payload.name === 'string' ? payload.name : '';
    const idKey = id ? `${event.runId}:${id}` : '';
    if (idKey) {
      if (seenRequestIds.has(idKey)) return true;
      seenRequestIds.add(idKey);
      if (notExecutedIds.has(idKey)) return true;
      if (completedIds.has(idKey)) {
        completedIds.delete(idKey);
        return true;
      }
    }
    if (name) {
      const nameKey = `${event.runId}:${name}`;
      const remaining = completedCountsByRunName.get(nameKey) ?? 0;
      if (remaining > 0) {
        completedCountsByRunName.set(nameKey, remaining - 1);
        return true;
      }
    }
    return false;
  };
};

/**
 * Key for deduplicating `VerificationCompleted` check rows when both the
 * coordinator and trajectory log the same `(runId, stepId, attempt)`.
 */
export const verificationEventDedupKey = (
  event: RuntimeEvent,
  payload: Record<string, unknown>
): string | undefined => {
  if (eventPersistedKind(event) !== 'VerificationCompleted') return undefined;
  const stepId = typeof payload.stepId === 'string' ? payload.stepId : '';
  if (!stepId) return undefined;
  return `${event.runId}:${stepId}:${payload.attempt ?? ''}`;
};

/**
 * Merge persisted history replay with in-memory live timeline items while
 * dropping live duplicates for runs that are already present in the replay.
 */
export const mergeHydratedThreadTimeline = (
  replayedTimeline: readonly TimelineItem[],
  currentTimeline: readonly TimelineItem[]
): TimelineItem[] => {
  const persistedIds = new Set(replayedTimeline.map((item) => item.itemId));
  const persistedRunIds = new Set(
    replayedTimeline.map((item) => item.runId).filter((id): id is string => Boolean(id))
  );
  const persistedUserBodies = new Set(
    replayedTimeline
      .filter((item) => item.kind === 'USER')
      .map((item) => item.body.trim())
      .filter(Boolean)
  );
  const localOnly = currentTimeline.filter((item) => {
    if (item.itemId === 'welcome') return false;
    if (persistedIds.has(item.itemId) || item.itemId.startsWith('replay-')) return false;
    if (item.runId && persistedRunIds.has(item.runId)) return false;
    if (!item.runId && item.kind === 'USER' && persistedUserBodies.has(item.body.trim())) return false;
    if (!item.runId && replayedTimeline.length > 0 && !isConversationTimelineItem(item)) return false;
    return true;
  });
  return [...replayedTimeline, ...localOnly];
};
