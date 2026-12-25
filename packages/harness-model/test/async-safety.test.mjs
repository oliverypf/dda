import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ASYNC_SAFETY_ERROR_CODES,
  HARNESS_ASYNC_EVENT_KINDS,
  LEGACY_EPOCH_TUPLE,
  TOOL_INTERRUPTED_ERROR_CODE,
  TOOL_INTERRUPTED_OUTCOME_CLASS,
  createEpochTuple,
  epochTupleMatches,
  formatEpochTuple,
  isKnownEventKind,
  humanLabelForEventKind,
  normalizeEpochTuple
} from '../src/index.mjs';

test('createEpochTuple validates inputs and freezes result', () => {
  const unscoped = createEpochTuple({ runEpoch: 2, attemptEpoch: 3, scopeId: null, scopeEpoch: 99 });
  assert.deepEqual(unscoped, { runEpoch: 2, attemptEpoch: 3, scopeId: null, scopeEpoch: 0 });
  assert.equal(Object.isFrozen(unscoped), true);

  const scoped = createEpochTuple({ runEpoch: 1, attemptEpoch: 2, scopeId: 'sub:a1', scopeEpoch: 4 });
  assert.deepEqual(scoped, { runEpoch: 1, attemptEpoch: 2, scopeId: 'sub:a1', scopeEpoch: 4 });

  assert.throws(() => createEpochTuple({ runEpoch: -1 }), /CONTROL_EPOCH_TUPLE_INVALID/);
  assert.throws(() => createEpochTuple({ attemptEpoch: 1.5 }), /CONTROL_EPOCH_TUPLE_INVALID/);
  assert.throws(() => createEpochTuple({ scopeId: '   ' }), /CONTROL_EPOCH_TUPLE_INVALID/);
  assert.throws(() => createEpochTuple({ scopeId: 'bad\nid' }), /CONTROL_EPOCH_TUPLE_INVALID/);
  assert.throws(() => createEpochTuple({ scopeId: 42 }), /CONTROL_EPOCH_TUPLE_INVALID/);
});

test('normalizeEpochTuple maps missing values to LEGACY_EPOCH_TUPLE and rejects malformed inputs', () => {
  assert.equal(normalizeEpochTuple(undefined), LEGACY_EPOCH_TUPLE);
  assert.equal(normalizeEpochTuple(null), LEGACY_EPOCH_TUPLE);
  assert.deepEqual(LEGACY_EPOCH_TUPLE, { runEpoch: 0, attemptEpoch: 0, scopeId: null, scopeEpoch: 0 });

  assert.deepEqual(
    normalizeEpochTuple({ runEpoch: 3, attemptEpoch: 1 }),
    { runEpoch: 3, attemptEpoch: 1, scopeId: null, scopeEpoch: 0 }
  );

  assert.throws(() => normalizeEpochTuple('legacy'), /CONTROL_EPOCH_TUPLE_INVALID/);
  assert.throws(() => normalizeEpochTuple([]), /CONTROL_EPOCH_TUPLE_INVALID/);
  assert.throws(() => normalizeEpochTuple({ runEpoch: 1 }), /CONTROL_EPOCH_TUPLE_INVALID/);
  assert.throws(() => normalizeEpochTuple({ runEpoch: '1', attemptEpoch: 1 }), /CONTROL_EPOCH_TUPLE_INVALID/);
});

test('epochTupleMatches enforces run, attempt, and scope epochs accurately', () => {
  const base = createEpochTuple({ runEpoch: 1, attemptEpoch: 1 });
  assert.equal(epochTupleMatches(base, { runEpoch: 1, attemptEpoch: 1 }), true);
  assert.equal(epochTupleMatches(base, { runEpoch: 2, attemptEpoch: 1 }), false);
  assert.equal(epochTupleMatches(base, { runEpoch: 1, attemptEpoch: 2 }), false);

  const scoped = createEpochTuple({ runEpoch: 1, attemptEpoch: 2, scopeId: 'cell-1', scopeEpoch: 3 });
  assert.equal(epochTupleMatches(scoped, { runEpoch: 1, attemptEpoch: 2, scopeId: 'cell-1', scopeEpoch: 3 }), true);
  assert.equal(epochTupleMatches(scoped, { runEpoch: 1, attemptEpoch: 2, scopeId: 'cell-1', scopeEpoch: 4 }), false);
  assert.equal(epochTupleMatches(scoped, { runEpoch: 1, attemptEpoch: 2, scopeId: 'cell-2', scopeEpoch: 3 }), false);
  assert.equal(epochTupleMatches(scoped, { runEpoch: 1, attemptEpoch: 2 }), false);
  assert.equal(epochTupleMatches(scoped, null), false);
});

test('formatEpochTuple and exported constants match ADR-0027 vocabulary', () => {
  assert.equal(formatEpochTuple(undefined), 'r0:a0');
  assert.equal(formatEpochTuple({ runEpoch: 2, attemptEpoch: 5 }), 'r2:a5');
  assert.equal(formatEpochTuple({ runEpoch: 2, attemptEpoch: 5, scopeId: 'ext:gh', scopeEpoch: 3 }), 'r2:a5:s(ext:gh)=3');

  assert.equal(ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH, 'SAFETY_STALE_EPOCH');
  assert.equal(ASYNC_SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH, 'SAFETY_LEASE_DIGEST_MISMATCH');
  assert.equal(ASYNC_SAFETY_ERROR_CODES.LEASE_ABORTED, 'SAFETY_LEASE_ABORTED');
  assert.equal(ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED, 'SAFETY_QUOTA_EXCEEDED');
  assert.equal(ASYNC_SAFETY_ERROR_CODES.DOMAIN_REVOKED, 'EXTENSION_DOMAIN_REVOKED');
  assert.equal(HARNESS_ASYNC_EVENT_KINDS.STALE_CALLBACK_DROPPED, 'StaleCallbackDropped');
  assert.equal(HARNESS_ASYNC_EVENT_KINDS.TOOL_CALL_CANCEL_MARKED, 'ToolCallCancelMarked');
  assert.equal(TOOL_INTERRUPTED_ERROR_CODE, 'TOOL_INTERRUPTED_UNCONFIRMED');
  assert.equal(TOOL_INTERRUPTED_OUTCOME_CLASS, 'OUTCOME_UNKNOWN');

  assert.equal(isKnownEventKind('control.stale_callback_dropped'), true);
  assert.equal(isKnownEventKind('control.quota_exceeded'), true);
  assert.equal(isKnownEventKind('control.extension_domain_revoked'), true);
  assert.equal(isKnownEventKind('control.tool_call_cancel_marked'), true);
  assert.equal(humanLabelForEventKind('control.stale_callback_dropped'), 'stale async callback dropped');
});
