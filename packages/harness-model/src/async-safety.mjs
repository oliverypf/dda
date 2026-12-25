// @dda/harness-model — platform-agnostic async-safety vocabulary (ADR-0027).
//
// Zero runtime dependencies and zero I/O. Shared by @dda/harness-core's pure
// synchronous ControlKernel, runtime/, and every platform shell.

export const LEGACY_EPOCH_TUPLE = Object.freeze({
  runEpoch: 0,
  attemptEpoch: 0,
  scopeId: null,
  scopeEpoch: 0
});

export const ASYNC_SAFETY_ERROR_CODES = Object.freeze({
  STALE_EPOCH: 'SAFETY_STALE_EPOCH',
  LEASE_DIGEST_MISMATCH: 'SAFETY_LEASE_DIGEST_MISMATCH',
  LEASE_ABORTED: 'SAFETY_LEASE_ABORTED',
  QUOTA_EXCEEDED: 'SAFETY_QUOTA_EXCEEDED',
  DOMAIN_REVOKED: 'EXTENSION_DOMAIN_REVOKED',
  DESCRIPTOR_INVALID: 'CONTROL_DESCRIPTOR_INVALID'
});

export const HARNESS_ASYNC_EVENT_KINDS = Object.freeze({
  STALE_CALLBACK_DROPPED: 'StaleCallbackDropped',
  TOOL_CALL_CANCEL_MARKED: 'ToolCallCancelMarked',
  QUOTA_TREE_FROZEN: 'QuotaTreeFrozen',
  EXTENSION_DOMAIN_REVOKED: 'ExtensionDomainRevoked'
});

export const TOOL_INTERRUPTED_ERROR_CODE = 'TOOL_INTERRUPTED_UNCONFIRMED';
export const TOOL_INTERRUPTED_OUTCOME_CLASS = 'OUTCOME_UNKNOWN';

const isNonNegativeSafeInt = (value) => Number.isSafeInteger(value) && value >= 0;

const normalizeScopeId = (scopeId) => {
  if (scopeId === undefined || scopeId === null) return null;
  if (typeof scopeId !== 'string') throw new Error('CONTROL_EPOCH_TUPLE_INVALID');
  const trimmed = scopeId.trim();
  if (!trimmed || trimmed.length > 160 || /[\u0000-\u001f\u007f]/u.test(trimmed)) {
    throw new Error('CONTROL_EPOCH_TUPLE_INVALID');
  }
  return trimmed;
};

/**
 * Create an immutable hierarchical epoch tuple `(runEpoch, attemptEpoch, scopeId, scopeEpoch)`.
 * When `scopeId` is null, `scopeEpoch` is normalized to 0.
 */
export const createEpochTuple = ({
  runEpoch = 1,
  attemptEpoch = 1,
  scopeId = null,
  scopeEpoch = 0
} = {}) => {
  if (!isNonNegativeSafeInt(runEpoch) || !isNonNegativeSafeInt(attemptEpoch) || !isNonNegativeSafeInt(scopeEpoch)) {
    throw new Error('CONTROL_EPOCH_TUPLE_INVALID');
  }
  const normalizedScopeId = normalizeScopeId(scopeId);
  return Object.freeze({
    runEpoch,
    attemptEpoch,
    scopeId: normalizedScopeId,
    scopeEpoch: normalizedScopeId ? scopeEpoch : 0
  });
};

/**
 * Normalize a persisted or incoming epoch tuple.
 * Per ADR-0027 D6, missing `epoch` metadata on historical events/records maps
 * cleanly to `LEGACY_EPOCH_TUPLE` (epoch = 0) without rewriting digests.
 */
export const normalizeEpochTuple = (value) => {
  if (value === undefined || value === null) return LEGACY_EPOCH_TUPLE;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('CONTROL_EPOCH_TUPLE_INVALID');
  }
  if (!Object.prototype.hasOwnProperty.call(value, 'runEpoch')
    || !Object.prototype.hasOwnProperty.call(value, 'attemptEpoch')) {
    throw new Error('CONTROL_EPOCH_TUPLE_INVALID');
  }
  return createEpochTuple({
    runEpoch: value.runEpoch,
    attemptEpoch: value.attemptEpoch,
    scopeId: value.scopeId ?? null,
    scopeEpoch: value.scopeEpoch ?? 0
  });
};

/**
 * Check whether an observed descriptor epoch matches the expected live epoch.
 * Returns `false` for malformed tuples, run/attempt mismatch, or scoped mismatch.
 */
export const epochTupleMatches = (expected, observed) => {
  let exp;
  let obs;
  try {
    exp = createEpochTuple(expected);
    obs = createEpochTuple(observed);
  } catch {
    return false;
  }
  if (exp.runEpoch !== obs.runEpoch) return false;
  if (exp.attemptEpoch !== obs.attemptEpoch) return false;
  if (exp.scopeId !== null) {
    return obs.scopeId === exp.scopeId && exp.scopeEpoch === obs.scopeEpoch;
  }
  return true;
};

/**
 * Compact deterministic representation for audit events and diagnostics.
 */
export const formatEpochTuple = (tuple) => {
  const t = normalizeEpochTuple(tuple);
  return t.scopeId
    ? `r${t.runEpoch}:a${t.attemptEpoch}:s(${t.scopeId})=${t.scopeEpoch}`
    : `r${t.runEpoch}:a${t.attemptEpoch}`;
};
