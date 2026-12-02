import { describe, expect, it } from 'vitest';
import type { RuntimeEvent } from './models';
import {
  mergeChronologicalHistoryEvents,
  planHistoryToolRequestSuppression,
  unwrapHistoryEventPayload,
  verificationEventDedupKey
} from './history-replay';

const makeEvent = (
  sequence: number,
  persistedKind: string,
  payload: Record<string, unknown>,
  runId = 'run-1'
): RuntimeEvent => ({
  type: 'runtime_event',
  schemaVersion: '1.0',
  eventId: `${runId}-ev-${sequence}`,
  runId,
  sequence,
  emittedAtMs: 1000 + sequence,
  kind: `history.${persistedKind}`,
  payload: { persistedKind, ...payload }
});

describe('history-replay helpers', () => {
  it('unwraps coordinator RuntimeEvent payloads without losing persistedKind', () => {
    const wrapped = makeEvent(10, 'SemanticVerificationCompleted', {
      schemaVersion: '1.0',
      type: 'RuntimeEvent',
      kind: 'SemanticVerificationCompleted',
      payload: {
        status: 'PASS',
        source: 'JEV_DECISION_PLANE',
        reasonCode: 'JEV_VERIFIED',
        evidenceRefs: ['ev-1']
      }
    });
    const unwrapped = unwrapHistoryEventPayload(wrapped);
    expect(unwrapped.persistedKind).toBe('SemanticVerificationCompleted');
    expect(unwrapped.status).toBe('PASS');
    expect(unwrapped.source).toBe('JEV_DECISION_PLANE');
    expect(unwrapped.reasonCode).toBe('JEV_VERIFIED');

    const flat = makeEvent(11, 'TaskRunCompleted', { responseText: 'done' });
    expect(unwrapHistoryEventPayload(flat)).toEqual({ persistedKind: 'TaskRunCompleted', responseText: 'done' });
  });

  it('suppresses duplicate ToolCallRequested events backed by a single ToolInvocationCompleted without id', () => {
    const events = [
      makeEvent(1, 'ToolCallRequested', { id: 'build-1', name: 'shell.execute' }),
      makeEvent(2, 'ToolCallRequested', { id: 'build-1', name: 'shell.execute' }),
      makeEvent(3, 'ToolInvocationCompleted', { name: 'shell.execute', ok: true })
    ];
    const shouldSuppress = planHistoryToolRequestSuppression(events);
    expect(shouldSuppress(events[0])).toBe(true);
    expect(shouldSuppress(events[1])).toBe(true);
  });

  it('handles multiple calls to the same tool (each duplicated) while preserving genuinely uncompleted calls', () => {
    const events = [
      makeEvent(1, 'ToolCallRequested', { id: 'read-1', name: 'workspace.read' }),
      makeEvent(2, 'ToolCallRequested', { id: 'read-1', name: 'workspace.read' }),
      makeEvent(3, 'ToolInvocationCompleted', { name: 'workspace.read', ok: true }),
      makeEvent(4, 'ToolCallRequested', { id: 'read-2', name: 'workspace.read' }),
      makeEvent(5, 'ToolCallRequested', { id: 'read-2', name: 'workspace.read' }),
      makeEvent(6, 'ToolInvocationCompleted', { name: 'workspace.read', ok: true }),
      // Genuinely uncompleted 3rd call (duplicated request, zero completion)
      makeEvent(7, 'ToolCallRequested', { id: 'read-3', name: 'workspace.read' }),
      makeEvent(8, 'ToolCallRequested', { id: 'read-3', name: 'workspace.read' })
    ];
    const shouldSuppress = planHistoryToolRequestSuppression(events);
    expect(shouldSuppress(events[0])).toBe(true);
    expect(shouldSuppress(events[1])).toBe(true);
    expect(shouldSuppress(events[3])).toBe(true);
    expect(shouldSuppress(events[4])).toBe(true);
    expect(shouldSuppress(events[6])).toBe(false);
    // Duplicate of the uncompleted call is still suppressed once so only one row appears
    expect(shouldSuppress(events[7])).toBe(true);
  });

  it('suppresses blocked ToolCallRequested events even when duplicated', () => {
    const events = [
      makeEvent(1, 'ToolCallRequested', { id: 'blocked-1', name: 'shell.execute' }),
      makeEvent(2, 'ToolCallRequested', { id: 'blocked-1', name: 'shell.execute' }),
      makeEvent(3, 'ToolActionNotExecuted', { id: 'blocked-1', name: 'shell.execute', ok: false })
    ];
    const shouldSuppress = planHistoryToolRequestSuppression(events);
    expect(shouldSuppress(events[0])).toBe(true);
    expect(shouldSuppress(events[1])).toBe(true);
  });

  it('merges multi-page history in chronological order and deduplicates overlapping eventIds', () => {
    const page1Oldest = [makeEvent(1, 'TaskRunCreated', {}), makeEvent(2, 'ToolCallRequested', { id: 'c1', name: 'workspace.list' })];
    const page2Middle = [makeEvent(2, 'ToolCallRequested', { id: 'c1', name: 'workspace.list' }), makeEvent(3, 'ToolInvocationCompleted', { name: 'workspace.list' })];
    const page3Newest = [makeEvent(4, 'TaskRunCompleted', { responseText: 'ok' })];
    const merged = mergeChronologicalHistoryEvents([page1Oldest, page2Middle], page3Newest);
    expect(merged.map((e) => e.sequence)).toEqual([1, 2, 3, 4]);
  });

  it('produces dedup keys for VerificationCompleted per run/step/attempt', () => {
    const a = makeEvent(10, 'VerificationCompleted', { stepId: 's1', attempt: 1 });
    const b = makeEvent(11, 'VerificationCompleted', { stepId: 's1', attempt: 1 });
    const c = makeEvent(12, 'VerificationCompleted', { stepId: 's1', attempt: 2 });
    expect(verificationEventDedupKey(a, a.payload)).toBe('run-1:s1:1');
    expect(verificationEventDedupKey(b, b.payload)).toBe('run-1:s1:1');
    expect(verificationEventDedupKey(c, c.payload)).toBe('run-1:s1:2');
  });
});
