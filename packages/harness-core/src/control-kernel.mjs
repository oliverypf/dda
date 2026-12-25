// @dda/harness-core — Pure synchronous run-to-completion ControlKernel (ADR-0027).
//
// Invariant: zero `async`, zero `await`, zero filesystem/network I/O.
// In Node.js's single-threaded event loop, every method executes atomically
// to completion, eliminating cross-await interleaving races across:
//   D1: Hierarchical EpochTuple (runEpoch, attemptEpoch, scopeId/scopeEpoch)
//   D2: Single-use ActionCap redemption bound to requestDigest & live epoch
//   D3: ContextSpace strict 1:1 tool_call <-> tool_result transcript projection
//   D4: AgentTask parent-child hierarchical quota tree with O(1) cascade freeze
//   D5: ExtensionDomain runtime epoch isolation and cleanup handle registry

import { randomUUID } from 'node:crypto';
import {
  ASYNC_SAFETY_ERROR_CODES,
  TOOL_INTERRUPTED_ERROR_CODE,
  TOOL_INTERRUPTED_OUTCOME_CLASS,
  createEpochTuple,
  epochTupleMatches,
  formatEpochTuple,
  normalizeEpochTuple
} from '../../harness-model/src/index.mjs';

const MAX_STALE_DROPS = 256;
const MAX_ACTION_CAPS = 16_384;
const MAX_DESCRIPTORS = 16_384;
const TERMINAL_RUN_REASONS = new Set([
  'TASK_CANCELLED',
  'TASK_TIMEOUT',
  'RUN_ABORTED',
  'RUN_TERMINATED',
  'RUN_EXIT_CLEANUP'
]);

const controlError = (code, message = '') => Object.assign(
  new Error(message ? `${code}:${message}` : code),
  { code }
);

const safeSlice = (value, max = 120, fallback = 'unknown') => {
  const s = typeof value === 'string' ? value.trim() : '';
  return s ? s.replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, max) : fallback;
};

const safeParseJson = (raw) => {
  if (typeof raw !== 'string' || !raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

const extractToolResultBlock = (message) => {
  if (!message || !Array.isArray(message.content)) return undefined;
  const block = message.content.find((item) => item?.type === 'tool-result');
  if (!block || typeof block.toolCallId !== 'string' || !block.toolCallId) return undefined;
  return block;
};

const defaultDescribeTarget = (name, args) => {
  const safeName = safeSlice(String(name ?? 'tool'), 80, 'tool');
  if (args && typeof args === 'object') {
    if (typeof args.path === 'string' && args.path.trim()) return `${safeName}(${safeSlice(args.path, 160, '')})`;
    if (typeof args.command === 'string' && args.command.trim()) return `${safeName}(${safeSlice(args.command, 140, '')})`;
  }
  return safeName;
};

const defaultCreateToolResult = ({ callId, payload }) => ({
  role: 'tool',
  content: [{
    type: 'tool-result',
    toolCallId: callId,
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(payload) }]
  }]
});

const sanitizeLimit = (value) => (Number.isFinite(value) && value >= 0 ? value : Infinity);

const pruneMapOldest = (map, maxSize) => {
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
};

const safeNotify = (fn, payload) => {
  if (typeof fn !== 'function') return;
  try {
    fn(payload);
  } catch {
    // Telemetry listeners must never corrupt synchronous kernel transitions.
  }
};

/**
 * Pure synchronous transcript projector enforcing strict 1:1
 * `tool_call <-> tool_result` pairing without mutating input messages.
 *
 * When a parallel assistant round has >= 1 completed sibling tool results and
 * >= 1 missing results, completed siblings are preserved and missing calls
 * receive deterministic `TOOL_INTERRUPTED_UNCONFIRMED` (`OUTCOME_UNKNOWN`)
 * synthetic tool-result messages.
 *
 * When a trailing round has 0 matched results:
 *   - `synthesizeUnmatchedTrailing === false` (default): omit the unstarted
 *     assistant tool-call round while recording targets in `interruptedToolCalls`.
 *   - `synthesizeUnmatchedTrailing === true`: retain the assistant round and
 *     synthesize `TOOL_INTERRUPTED_UNCONFIRMED` results for every missing call.
 */
export const projectPairedTranscript = (
  rawMessages,
  {
    synthesizeUnmatchedTrailing = false,
    maxInterruptedCalls = 8,
    describeTarget = defaultDescribeTarget,
    createToolResult = defaultCreateToolResult
  } = {}
) => {
  const messages = Array.isArray(rawMessages) ? rawMessages : [];
  const paired = [];
  const interruptedToolCalls = [];
  const synthesizedCallIds = [];

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg || typeof msg !== 'object') continue;
    const blocks = Array.isArray(msg.content) ? msg.content : [];

    if (msg.role === 'assistant') {
      const toolCalls = blocks.filter((b) => b?.type === 'tool-call' && typeof b.id === 'string' && b.id);
      if (toolCalls.length === 0) {
        paired.push(msg);
        continue;
      }
      const expectedIds = new Set(toolCalls.map((tc) => tc.id));
      const matchedIds = new Set();
      const toolResults = [];
      const otherFollowUps = [];
      let j = i + 1;
      while (j < messages.length && messages[j]?.role !== 'assistant') {
        const candidate = messages[j];
        const tr = extractToolResultBlock(candidate);
        if (tr) {
          if (expectedIds.has(tr.toolCallId) && !matchedIds.has(tr.toolCallId)) {
            matchedIds.add(tr.toolCallId);
            toolResults.push(candidate);
          }
        } else if (candidate && candidate.role !== 'tool') {
          otherFollowUps.push(candidate);
        }
        j += 1;
      }

      if (matchedIds.size === expectedIds.size) {
        paired.push(msg, ...toolResults, ...otherFollowUps);
      } else if (matchedIds.size > 0 || synthesizeUnmatchedTrailing === true) {
        paired.push(msg, ...toolResults);
        for (const tc of toolCalls) {
          if (matchedIds.has(tc.id)) continue;
          const parsedArgs = safeParseJson(tc.arguments);
          const target = describeTarget(String(tc.name ?? 'tool'), parsedArgs);
          if (interruptedToolCalls.length < maxInterruptedCalls) {
            interruptedToolCalls.push(target);
          }
          synthesizedCallIds.push(tc.id);
          const payload = {
            ok: false,
            errorCode: TOOL_INTERRUPTED_ERROR_CODE,
            outcomeClass: TOOL_INTERRUPTED_OUTCOME_CLASS,
            interrupted: true,
            tool: String(tc.name ?? 'tool'),
            target,
            nextAction: 'CHECK_WORKSPACE_STATE_BEFORE_RETRY',
            message: 'Tool call was interrupted before completion; outcome is unconfirmed. Inspect workspace state before retrying.'
          };
          paired.push(createToolResult({ callId: tc.id, toolName: String(tc.name ?? 'tool'), target, payload }));
        }
        paired.push(...otherFollowUps);
      } else {
        for (const tc of toolCalls) {
          if (interruptedToolCalls.length < maxInterruptedCalls) {
            const parsedArgs = safeParseJson(tc.arguments);
            interruptedToolCalls.push(describeTarget(String(tc.name ?? 'tool'), parsedArgs));
          }
        }
      }
      i = j - 1;
      continue;
    }

    if (msg.role === 'tool' || extractToolResultBlock(msg)) continue;
    paired.push(msg);
  }

  return { messages: paired, interruptedToolCalls, synthesizedCallIds };
};

/**
 * Pure synchronous invariant checker asserting strict 1:1 `tool_call <-> tool_result`
 * pairing with zero orphan results and zero duplicate result IDs.
 */
export const assertStrictToolCallPairing = (messages) => {
  const list = Array.isArray(messages) ? messages : [];
  let pending = new Set();
  for (let i = 0; i < list.length; i += 1) {
    const msg = list[i];
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'assistant') {
      if (pending.size > 0) {
        return { ok: false, reason: 'UNMATCHED_TOOL_CALL', index: i, missingIds: [...pending] };
      }
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      pending = new Set(
        blocks
          .filter((b) => b?.type === 'tool-call' && typeof b.id === 'string' && b.id)
          .map((b) => b.id)
      );
      continue;
    }
    const tr = extractToolResultBlock(msg);
    if (tr) {
      if (!pending.has(tr.toolCallId)) {
        return { ok: false, reason: 'ORPHAN_OR_DUPLICATE_TOOL_RESULT', index: i, toolCallId: tr.toolCallId };
      }
      pending.delete(tr.toolCallId);
    } else if (msg.role === 'tool') {
      return { ok: false, reason: 'MALFORMED_TOOL_MESSAGE', index: i };
    }
  }
  if (pending.size > 0) {
    return { ok: false, reason: 'UNMATCHED_TRAILING_TOOL_CALL', missingIds: [...pending] };
  }
  return { ok: true };
};

export class ControlKernel {
  #runId;
  #now;
  #runEpoch = 1;
  #attemptEpoch = 1;
  #scopeEpochs = new Map();
  #frozenScopes = new Set();
  #frozenReason = null;
  #descriptors = new Map();
  #actionCaps = new Map();
  #quotaNodes = new Map();
  #extensionDomains = new Map();
  #staleDrops = [];
  #onStaleCallback;
  #onQuotaFrozen;
  #onDomainRevoked;

  constructor({
    runId,
    maxTurns = Infinity,
    maxTokens = Infinity,
    maxCost = Infinity,
    maxConcurrency = Infinity,
    now = Date.now,
    onStaleCallback,
    onQuotaFrozen,
    onDomainRevoked
  } = {}) {
    if (typeof runId !== 'string' || !runId.trim()) {
      throw controlError(ASYNC_SAFETY_ERROR_CODES.DESCRIPTOR_INVALID, 'runId required');
    }
    this.#runId = runId.trim().slice(0, 200);
    this.#now = typeof now === 'function' ? now : Date.now;
    this.#onStaleCallback = typeof onStaleCallback === 'function' ? onStaleCallback : undefined;
    this.#onQuotaFrozen = typeof onQuotaFrozen === 'function' ? onQuotaFrozen : undefined;
    this.#onDomainRevoked = typeof onDomainRevoked === 'function' ? onDomainRevoked : undefined;
    this.#quotaNodes.set('root', {
      taskId: 'root',
      parentTaskId: null,
      scopeId: null,
      limits: {
        maxTurns: sanitizeLimit(maxTurns),
        maxTokens: sanitizeLimit(maxTokens),
        maxCost: sanitizeLimit(maxCost),
        maxConcurrency: sanitizeLimit(maxConcurrency)
      },
      used: { turns: 0, tokens: 0, cost: 0 },
      reserved: { turns: 0, tokens: 0, cost: 0, slots: 0 },
      children: new Set(),
      frozen: false,
      freezeReason: null
    });
  }

  get runId() { return this.#runId; }
  get runEpoch() { return this.#runEpoch; }
  get attemptEpoch() { return this.#attemptEpoch; }
  get frozenReason() { return this.#frozenReason; }
  get staleDrops() { return this.#staleDrops.map((entry) => ({ ...entry })); }

  // ── D1: Hierarchical Epoch & Descriptors ────────────────────────────────────

  currentEpochTuple(scopeId = null) {
    const normalizedScope = scopeId === undefined || scopeId === null ? null : safeSlice(scopeId, 160, '');
    if (normalizedScope && !this.#scopeEpochs.has(normalizedScope)) {
      this.#scopeEpochs.set(normalizedScope, 1);
    }
    return createEpochTuple({
      runEpoch: this.#runEpoch,
      attemptEpoch: this.#attemptEpoch,
      scopeId: normalizedScope || null,
      scopeEpoch: normalizedScope ? (this.#scopeEpochs.get(normalizedScope) ?? 1) : 0
    });
  }

  issueDescriptor({ kind = 'callback', scopeId = null, operationId = null, requestDigest = null } = {}) {
    const epochTuple = this.currentEpochTuple(scopeId);
    const descriptor = Object.freeze({
      descriptorId: `desc-${randomUUID()}`,
      runId: this.#runId,
      kind: safeSlice(kind, 80, 'callback'),
      operationId: operationId ? safeSlice(operationId, 200, null) : null,
      requestDigest: requestDigest ? safeSlice(requestDigest, 128, null) : null,
      epochTuple,
      issuedAtMs: this.#now()
    });
    this.#descriptors.set(descriptor.descriptorId, descriptor);
    pruneMapOldest(this.#descriptors, MAX_DESCRIPTORS);
    return descriptor;
  }

  advanceRunEpoch(reason = 'RUN_INVALIDATED') {
    const safeReason = safeSlice(reason, 96, 'RUN_INVALIDATED');
    this.#runEpoch += 1;
    if (TERMINAL_RUN_REASONS.has(safeReason)) {
      this.#frozenReason = safeReason;
      const root = this.#quotaNodes.get('root');
      if (root) {
        root.frozen = true;
        root.freezeReason = safeReason;
      }
    }
    for (const cap of this.#actionCaps.values()) {
      if (cap.state === 'ISSUED') {
        cap.state = 'REVOKED';
        cap.revokeReason = ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH;
        cap.settledAtMs = this.#now();
      }
    }
    return this.currentEpochTuple();
  }

  advanceAttemptEpoch(reason = 'ATTEMPT_ADVANCE') {
    void reason;
    this.#attemptEpoch += 1;
    for (const cap of this.#actionCaps.values()) {
      if (cap.state === 'ISSUED') {
        cap.state = 'REVOKED';
        cap.revokeReason = ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH;
        cap.settledAtMs = this.#now();
      }
    }
    return this.currentEpochTuple();
  }

  advanceScopeEpoch(scopeId, reason = 'SCOPE_CLOSED') {
    void reason;
    const normalized = safeSlice(scopeId, 160, '');
    if (!normalized) return 0;
    const next = (this.#scopeEpochs.get(normalized) ?? 1) + 1;
    this.#scopeEpochs.set(normalized, next);
    for (const cap of this.#actionCaps.values()) {
      if (cap.state === 'ISSUED' && cap.epochTuple.scopeId === normalized) {
        cap.state = 'REVOKED';
        cap.revokeReason = ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH;
        cap.settledAtMs = this.#now();
      }
    }
    return next;
  }

  #isScopeFrozen(scopeId) {
    if (this.#frozenReason !== null) return true;
    const root = this.#quotaNodes.get('root');
    if (root?.frozen) return true;
    if (scopeId && this.#frozenScopes.has(scopeId)) return true;
    return false;
  }

  isDescriptorLive(descriptor) {
    if (!descriptor || typeof descriptor !== 'object') return false;
    if (descriptor.runId !== this.#runId) return false;
    let normalized;
    try {
      normalized = normalizeEpochTuple(descriptor.epochTuple);
    } catch {
      return false;
    }
    if (this.#isScopeFrozen(normalized.scopeId)) return false;
    const expected = this.currentEpochTuple(normalized.scopeId);
    return epochTupleMatches(expected, normalized);
  }

  checkDescriptor(descriptor, { sourceKind, reasonCode = 'EPOCH_MISMATCH' } = {}) {
    if (this.isDescriptorLive(descriptor)) {
      return { live: true, epochTuple: descriptor.epochTuple };
    }
    let scopeId = null;
    let observedEpoch = 'invalid';
    try {
      const normalized = normalizeEpochTuple(descriptor?.epochTuple);
      scopeId = normalized.scopeId;
      observedEpoch = formatEpochTuple(normalized);
    } catch {
      observedEpoch = 'invalid';
    }
    const dropEvent = Object.freeze({
      descriptorId: safeSlice(descriptor?.descriptorId, 120, 'unknown'),
      sourceKind: safeSlice(sourceKind ?? descriptor?.kind, 80, 'callback'),
      reasonCode: safeSlice(reasonCode, 96, 'EPOCH_MISMATCH'),
      expectedEpoch: formatEpochTuple(this.currentEpochTuple(scopeId)),
      observedEpoch,
      atMs: this.#now()
    });
    this.#staleDrops.push(dropEvent);
    while (this.#staleDrops.length > MAX_STALE_DROPS) this.#staleDrops.shift();
    safeNotify(this.#onStaleCallback, dropEvent);
    return { live: false, dropEvent };
  }

  assertLiveDescriptor(descriptor, options) {
    const result = this.checkDescriptor(descriptor, options);
    if (!result.live) {
      throw controlError(ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH, result.dropEvent.reasonCode);
    }
    return result;
  }

  // ── D2: Single-Use ActionCap Redemption ─────────────────────────────────────

  issueActionCap({
    operationId = null,
    leaseRecordId = null,
    capability,
    requestDigest = null,
    scopeId = null,
    taskId = null
  } = {}) {
    const normalizedScope = scopeId ? safeSlice(scopeId, 160, null) : null;
    if (this.#isScopeFrozen(normalizedScope)) {
      throw controlError(
        ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED,
        this.#frozenReason ?? 'TASK_SCOPE_FROZEN'
      );
    }
    if (taskId) {
      const node = this.#quotaNodes.get(taskId);
      if (node && this.#findFrozenAncestor(node)) {
        throw controlError(ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED, 'TASK_QUOTA_FROZEN');
      }
    }
    const descriptor = this.issueDescriptor({
      kind: 'action_cap',
      scopeId: normalizedScope,
      operationId,
      requestDigest
    });
    const capId = `cap-${randomUUID()}`;
    const entry = {
      capId,
      descriptor,
      runId: this.#runId,
      capability: capability ? safeSlice(capability, 80, '') : '',
      operationId: descriptor.operationId,
      leaseRecordId: leaseRecordId ? safeSlice(leaseRecordId, 200, null) : null,
      requestDigest: descriptor.requestDigest,
      epochTuple: descriptor.epochTuple,
      state: 'ISSUED',
      issuedAtMs: descriptor.issuedAtMs,
      settledAtMs: null,
      revokeReason: null
    };
    this.#actionCaps.set(capId, entry);
    pruneMapOldest(this.#actionCaps, MAX_ACTION_CAPS);
    return Object.freeze({
      capId,
      descriptor,
      capability: entry.capability,
      operationId: entry.operationId,
      leaseRecordId: entry.leaseRecordId,
      requestDigest: entry.requestDigest,
      epochTuple: entry.epochTuple
    });
  }

  #lookupActionCap(capOrId) {
    const capId = typeof capOrId === 'string' ? capOrId : capOrId?.capId;
    if (!capId) return undefined;
    return this.#actionCaps.get(capId);
  }

  redeemActionCap(capOrId, { requestDigest = undefined, aborted = false } = {}) {
    const entry = this.#lookupActionCap(capOrId);
    if (!entry) {
      throw controlError('SAFETY_LEASE_INVALID', 'ACTION_CAP_NOT_FOUND');
    }
    if (entry.state !== 'ISSUED') {
      if (entry.revokeReason === ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH) {
        throw controlError(ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH, 'ACTION_CAP_REVOKED_STALE');
      }
      if (entry.revokeReason === ASYNC_SAFETY_ERROR_CODES.LEASE_ABORTED) {
        throw controlError(ASYNC_SAFETY_ERROR_CODES.LEASE_ABORTED, 'ACTION_CAP_ABORTED');
      }
      if (entry.revokeReason === ASYNC_SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH) {
        throw controlError(ASYNC_SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH, 'ACTION_CAP_DIGEST_MISMATCH');
      }
      throw controlError('SAFETY_LEASE_USED', 'ACTION_CAP_ALREADY_USED');
    }
    if (aborted === true) {
      entry.state = 'REVOKED';
      entry.revokeReason = ASYNC_SAFETY_ERROR_CODES.LEASE_ABORTED;
      entry.settledAtMs = this.#now();
      throw controlError(ASYNC_SAFETY_ERROR_CODES.LEASE_ABORTED, 'SIGNAL_ABORTED');
    }
    const liveCheck = this.checkDescriptor(entry.descriptor, {
      sourceKind: 'action_cap',
      reasonCode: 'ACTION_CAP_STALE_EPOCH'
    });
    if (!liveCheck.live) {
      entry.state = 'REVOKED';
      entry.revokeReason = ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH;
      entry.settledAtMs = this.#now();
      throw controlError(ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH, 'ACTION_CAP_STALE_EPOCH');
    }
    if (entry.requestDigest && requestDigest !== undefined && entry.requestDigest !== requestDigest) {
      entry.state = 'REVOKED';
      entry.revokeReason = ASYNC_SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH;
      entry.settledAtMs = this.#now();
      throw controlError(ASYNC_SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH, 'REQUEST_DIGEST_MISMATCH');
    }
    entry.state = 'REDEEMED';
    entry.settledAtMs = this.#now();
    return Object.freeze({
      ok: true,
      capId: entry.capId,
      epochTuple: entry.epochTuple,
      redeemedAtMs: entry.settledAtMs
    });
  }

  assertCapStillLive(capOrId, { aborted = false } = {}) {
    const entry = this.#lookupActionCap(capOrId);
    if (!entry || entry.state !== 'REDEEMED') {
      throw controlError(
        entry?.revokeReason || 'SAFETY_LEASE_INVALID',
        'ACTION_CAP_NOT_REDEEMED'
      );
    }
    if (aborted === true) {
      entry.state = 'REVOKED';
      entry.revokeReason = ASYNC_SAFETY_ERROR_CODES.LEASE_ABORTED;
      entry.settledAtMs = this.#now();
      throw controlError(ASYNC_SAFETY_ERROR_CODES.LEASE_ABORTED, 'PRE_EFFECT_ABORTED');
    }
    const liveCheck = this.checkDescriptor(entry.descriptor, {
      sourceKind: 'action_cap_pre_effect',
      reasonCode: 'PRE_EFFECT_EPOCH_CHANGED'
    });
    if (!liveCheck.live) {
      entry.state = 'REVOKED';
      entry.revokeReason = ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH;
      entry.settledAtMs = this.#now();
      throw controlError(ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH, 'PRE_EFFECT_EPOCH_CHANGED');
    }
    return true;
  }

  revokeActionCap(capOrId, reason = 'REVOKED') {
    const entry = this.#lookupActionCap(capOrId);
    if (!entry) return false;
    if (entry.state === 'REVOKED') return true;
    entry.state = 'REVOKED';
    entry.revokeReason = safeSlice(reason, 96, 'REVOKED');
    entry.settledAtMs = this.#now();
    return true;
  }

  // ── D4: AgentTask Hierarchical Quota Tree ───────────────────────────────────

  registerTaskQuota(taskId, {
    parentTaskId = 'root',
    scopeId = null,
    maxTurns = Infinity,
    maxTokens = Infinity,
    maxCost = Infinity,
    maxConcurrency = Infinity
  } = {}) {
    const id = safeSlice(taskId, 160, '');
    if (!id) throw controlError(ASYNC_SAFETY_ERROR_CODES.DESCRIPTOR_INVALID, 'taskId required');
    if (id === 'root') {
      const root = this.#quotaNodes.get('root');
      root.limits.maxTurns = sanitizeLimit(maxTurns);
      root.limits.maxTokens = sanitizeLimit(maxTokens);
      root.limits.maxCost = sanitizeLimit(maxCost);
      root.limits.maxConcurrency = sanitizeLimit(maxConcurrency);
      return this.quotaSnapshot('root');
    }
    const existing = this.#quotaNodes.get(id);
    if (existing) {
      existing.limits.maxTurns = sanitizeLimit(maxTurns);
      existing.limits.maxTokens = sanitizeLimit(maxTokens);
      existing.limits.maxCost = sanitizeLimit(maxCost);
      existing.limits.maxConcurrency = sanitizeLimit(maxConcurrency);
      if (scopeId) existing.scopeId = safeSlice(scopeId, 160, null);
      return this.quotaSnapshot(id);
    }
    const parentId = this.#quotaNodes.has(parentTaskId) ? parentTaskId : 'root';
    const parent = this.#quotaNodes.get(parentId);
    const node = {
      taskId: id,
      parentTaskId: parentId,
      scopeId: scopeId ? safeSlice(scopeId, 160, null) : null,
      limits: {
        maxTurns: sanitizeLimit(maxTurns),
        maxTokens: sanitizeLimit(maxTokens),
        maxCost: sanitizeLimit(maxCost),
        maxConcurrency: sanitizeLimit(maxConcurrency)
      },
      used: { turns: 0, tokens: 0, cost: 0 },
      reserved: { turns: 0, tokens: 0, cost: 0, slots: 0 },
      children: new Set(),
      frozen: false,
      freezeReason: null
    };
    this.#quotaNodes.set(id, node);
    parent.children.add(id);
    return this.quotaSnapshot(id);
  }

  #ancestorChain(taskId) {
    const chain = [];
    let current = this.#quotaNodes.get(taskId) ?? this.#quotaNodes.get('root');
    const seen = new Set();
    while (current && !seen.has(current.taskId)) {
      seen.add(current.taskId);
      chain.push(current);
      current = current.parentTaskId ? this.#quotaNodes.get(current.parentTaskId) : undefined;
    }
    return chain;
  }

  #findFrozenAncestor(node) {
    const chain = this.#ancestorChain(node.taskId);
    return chain.find((entry) => entry.frozen);
  }

  reserveQuota(taskId = 'root', { turns = 0, tokens = 0, cost = 0, slots = 0 } = {}) {
    const chain = this.#ancestorChain(taskId);
    const dTurns = Math.max(0, Number(turns) || 0);
    const dTokens = Math.max(0, Number(tokens) || 0);
    const dCost = Math.max(0, Number(cost) || 0);
    const dSlots = Math.max(0, Number(slots) || 0);

    for (const node of chain) {
      if (node.frozen) {
        throw controlError(ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED, node.freezeReason ?? 'FROZEN');
      }
      if (node.used.turns + node.reserved.turns + dTurns > node.limits.maxTurns) {
        this.freezeTaskSubtree(node.taskId, 'QUOTA_TURNS_EXCEEDED');
        throw controlError(ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED, `TURNS:${node.taskId}`);
      }
      if (node.used.tokens + node.reserved.tokens + dTokens > node.limits.maxTokens) {
        this.freezeTaskSubtree(node.taskId, 'QUOTA_TOKENS_EXCEEDED');
        throw controlError(ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED, `TOKENS:${node.taskId}`);
      }
      if (node.used.cost + node.reserved.cost + dCost > node.limits.maxCost) {
        this.freezeTaskSubtree(node.taskId, 'QUOTA_COST_EXCEEDED');
        throw controlError(ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED, `COST:${node.taskId}`);
      }
      if (node.reserved.slots + dSlots > node.limits.maxConcurrency) {
        throw controlError(ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED, `CONCURRENCY:${node.taskId}`);
      }
    }

    for (const node of chain) {
      node.reserved.turns += dTurns;
      node.reserved.tokens += dTokens;
      node.reserved.cost += dCost;
      node.reserved.slots += dSlots;
    }
    return this.quotaSnapshot(taskId);
  }

  consumeQuota(taskId = 'root', { turns = 0, tokens = 0, cost = 0 } = {}) {
    const chain = this.#ancestorChain(taskId);
    const dTurns = Math.max(0, Number(turns) || 0);
    const dTokens = Math.max(0, Number(tokens) || 0);
    const dCost = Math.max(0, Number(cost) || 0);

    for (const node of chain) {
      node.used.turns += dTurns;
      node.used.tokens += dTokens;
      node.used.cost += dCost;
    }

    let breached;
    for (const node of chain) {
      if (node.frozen) {
        breached ??= { taskId: node.taskId, metric: 'FROZEN', reason: node.freezeReason ?? 'FROZEN' };
        continue;
      }
      if (node.used.turns > node.limits.maxTurns) {
        breached = { taskId: node.taskId, metric: 'TURNS', reason: 'QUOTA_TURNS_EXCEEDED' };
        break;
      }
      if (node.used.tokens > node.limits.maxTokens) {
        breached = { taskId: node.taskId, metric: 'TOKENS', reason: 'QUOTA_TOKENS_EXCEEDED' };
        break;
      }
      if (node.used.cost > node.limits.maxCost) {
        breached = { taskId: node.taskId, metric: 'COST', reason: 'QUOTA_COST_EXCEEDED' };
        break;
      }
    }

    if (breached) {
      this.freezeTaskSubtree(breached.taskId, breached.reason);
      throw controlError(ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED, `${breached.metric}:${breached.taskId}`);
    }
    return this.quotaSnapshot(taskId);
  }

  settleQuota(taskId = 'root', { releaseTurns = 0, releaseTokens = 0, releaseCost = 0, releaseSlots = 0 } = {}) {
    const chain = this.#ancestorChain(taskId);
    const rTurns = Math.max(0, Number(releaseTurns) || 0);
    const rTokens = Math.max(0, Number(releaseTokens) || 0);
    const rCost = Math.max(0, Number(releaseCost) || 0);
    const rSlots = Math.max(0, Number(releaseSlots) || 0);
    for (const node of chain) {
      node.reserved.turns = Math.max(0, node.reserved.turns - rTurns);
      node.reserved.tokens = Math.max(0, node.reserved.tokens - rTokens);
      node.reserved.cost = Math.max(0, node.reserved.cost - rCost);
      node.reserved.slots = Math.max(0, node.reserved.slots - rSlots);
    }
    return this.quotaSnapshot(taskId);
  }

  freezeTaskSubtree(taskId = 'root', reason = 'QUOTA_FROZEN') {
    const start = this.#quotaNodes.get(taskId);
    if (!start) return [];
    const safeReason = safeSlice(reason, 96, 'QUOTA_FROZEN');
    const queue = [start];
    const frozenIds = [];
    while (queue.length > 0) {
      const node = queue.shift();
      if (!node) continue;
      node.frozen = true;
      node.freezeReason = safeReason;
      frozenIds.push(node.taskId);
      if (node.scopeId) {
        this.#frozenScopes.add(node.scopeId);
        this.advanceScopeEpoch(node.scopeId, safeReason);
      }
      for (const childId of node.children) {
        const child = this.#quotaNodes.get(childId);
        if (child && !child.frozen) queue.push(child);
      }
    }
    if (start.taskId === 'root') {
      this.#frozenReason ??= safeReason;
      this.advanceRunEpoch(safeReason);
    }
    safeNotify(this.#onQuotaFrozen, Object.freeze({
      taskId: start.taskId,
      reason: safeReason,
      frozenTaskIds: frozenIds,
      epoch: formatEpochTuple(this.currentEpochTuple(start.scopeId)),
      atMs: this.#now()
    }));
    return frozenIds;
  }

  quotaSnapshot(taskId = 'root') {
    const node = this.#quotaNodes.get(taskId);
    if (!node) return undefined;
    return Object.freeze({
      taskId: node.taskId,
      parentTaskId: node.parentTaskId,
      scopeId: node.scopeId,
      limits: Object.freeze({ ...node.limits }),
      used: Object.freeze({ ...node.used }),
      reserved: Object.freeze({ ...node.reserved }),
      frozen: node.frozen,
      freezeReason: node.freezeReason,
      children: Object.freeze([...node.children])
    });
  }

  // ── D5: ExtensionDomain Runtime Isolation ───────────────────────────────────

  registerExtensionDomain(domainId, { kind = 'plugin', version = '1.0.0', metadata = {} } = {}) {
    const id = safeSlice(domainId, 160, '');
    if (!id) throw controlError(ASYNC_SAFETY_ERROR_CODES.DESCRIPTOR_INVALID, 'domainId required');
    const scopeKey = `ext:${id}`;
    const existing = this.#extensionDomains.get(id);
    if (existing) {
      existing.state = 'ACTIVE';
      existing.revokeReason = null;
      existing.version = safeSlice(version, 64, existing.version);
      existing.kind = safeSlice(kind, 40, existing.kind);
      existing.metadata = metadata && typeof metadata === 'object' ? { ...metadata } : {};
      existing.domainEpoch = this.currentEpochTuple(scopeKey).scopeEpoch;
      return this.domainSnapshot(id);
    }
    const domainEpoch = this.currentEpochTuple(scopeKey).scopeEpoch;
    const domain = {
      domainId: id,
      kind: safeSlice(kind, 40, 'plugin'),
      version: safeSlice(version, 64, '1.0.0'),
      scopeKey,
      domainEpoch,
      state: 'ACTIVE',
      activeCalls: 0,
      cleanupHandlers: [],
      metadata: metadata && typeof metadata === 'object' ? { ...metadata } : {},
      revokeReason: null
    };
    this.#extensionDomains.set(id, domain);
    return this.domainSnapshot(id);
  }

  registerDomainCleanup(domainId, cleanupFn) {
    if (typeof cleanupFn !== 'function') return false;
    const domain = this.#extensionDomains.get(safeSlice(domainId, 160, ''));
    if (!domain) return false;
    if (domain.state === 'REVOKED') {
      safeNotify(cleanupFn);
      return false;
    }
    domain.cleanupHandlers.push(cleanupFn);
    return true;
  }

  enterDomainCall(domainId, { operation = '' } = {}) {
    const id = safeSlice(domainId, 160, '');
    const domain = this.#extensionDomains.get(id);
    if (!domain || domain.state !== 'ACTIVE') {
      throw controlError(ASYNC_SAFETY_ERROR_CODES.DOMAIN_REVOKED, id || 'unknown');
    }
    const descriptor = this.issueDescriptor({
      kind: `ext:${domain.kind}`,
      scopeId: domain.scopeKey,
      operationId: operation ? safeSlice(operation, 160, null) : null
    });
    domain.activeCalls += 1;
    return Object.freeze({
      domainId: id,
      scopeKey: domain.scopeKey,
      descriptor,
      operation: safeSlice(operation, 160, '')
    });
  }

  completeDomainCall(callHandle) {
    const id = callHandle?.domainId;
    const domain = id ? this.#extensionDomains.get(id) : undefined;
    if (domain) {
      domain.activeCalls = Math.max(0, domain.activeCalls - 1);
    }
    if (!domain || domain.state !== 'ACTIVE') {
      this.checkDescriptor(callHandle?.descriptor, {
        sourceKind: 'extension_domain',
        reasonCode: 'EXTENSION_DOMAIN_REVOKED'
      });
      throw controlError(ASYNC_SAFETY_ERROR_CODES.DOMAIN_REVOKED, id || 'unknown');
    }
    const liveCheck = this.checkDescriptor(callHandle?.descriptor, {
      sourceKind: 'extension_domain',
      reasonCode: 'EXTENSION_DOMAIN_EPOCH_MISMATCH'
    });
    if (!liveCheck.live) {
      throw controlError(ASYNC_SAFETY_ERROR_CODES.DOMAIN_REVOKED, id);
    }
    return true;
  }

  abortDomainCall(callHandle) {
    const id = callHandle?.domainId;
    const domain = id ? this.#extensionDomains.get(id) : undefined;
    if (domain) {
      domain.activeCalls = Math.max(0, domain.activeCalls - 1);
    }
  }

  revokeExtensionDomain(domainId, reason = 'DOMAIN_REVOKED') {
    const id = safeSlice(domainId, 160, '');
    const domain = this.#extensionDomains.get(id);
    if (!domain) {
      return { domainId: id, domainEpoch: 0, reason: safeSlice(reason, 96, 'DOMAIN_REVOKED'), cleanupHandlers: [] };
    }
    const safeReason = safeSlice(reason, 96, 'DOMAIN_REVOKED');
    domain.state = 'REVOKED';
    domain.revokeReason = safeReason;
    domain.domainEpoch = this.advanceScopeEpoch(domain.scopeKey, safeReason);
    const cleanupHandlers = domain.cleanupHandlers.splice(0, domain.cleanupHandlers.length);
    safeNotify(this.#onDomainRevoked, Object.freeze({
      domainId: id,
      kind: domain.kind,
      domainEpoch: domain.domainEpoch,
      reason: safeReason,
      atMs: this.#now()
    }));
    return { domainId: id, domainEpoch: domain.domainEpoch, reason: safeReason, cleanupHandlers };
  }

  domainSnapshot(domainId) {
    const domain = this.#extensionDomains.get(safeSlice(domainId, 160, ''));
    if (!domain) return undefined;
    return Object.freeze({
      domainId: domain.domainId,
      kind: domain.kind,
      version: domain.version,
      domainEpoch: domain.domainEpoch,
      state: domain.state,
      activeCalls: domain.activeCalls,
      revokeReason: domain.revokeReason
    });
  }
}

export const createControlKernel = (options) => new ControlKernel(options);
