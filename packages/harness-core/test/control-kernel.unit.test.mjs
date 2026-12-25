import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  ControlKernel,
  createControlKernel,
  projectPairedTranscript,
  assertStrictToolCallPairing,
  ASYNC_SAFETY_ERROR_CODES,
  TOOL_INTERRUPTED_ERROR_CODE,
  TOOL_INTERRUPTED_OUTCOME_CLASS
} from '../src/index.mjs';

test('D1: ControlKernel enforces hierarchical epochs and records bounded StaleCallbackDropped events', () => {
  const dropped = [];
  const kernel = createControlKernel({
    runId: 'run-epoch-1',
    onStaleCallback: (evt) => dropped.push(evt)
  });

  const dRun = kernel.issueDescriptor({ kind: 'tool_result' });
  const dScopeA = kernel.issueDescriptor({ kind: 'subagent_reply', scopeId: 'sub:a' });
  const dScopeB = kernel.issueDescriptor({ kind: 'subagent_reply', scopeId: 'sub:b' });

  assert.equal(kernel.isDescriptorLive(dRun), true);
  assert.equal(kernel.isDescriptorLive(dScopeA), true);
  assert.equal(kernel.isDescriptorLive(dScopeB), true);

  // Scoped invalidation affects only sub:a, leaving sub:b and root live.
  const nextScopeEpoch = kernel.advanceScopeEpoch('sub:a', 'SUBAGENT_CANCELLED');
  assert.equal(nextScopeEpoch, 2);
  assert.equal(kernel.isDescriptorLive(dScopeA), false);
  assert.equal(kernel.isDescriptorLive(dScopeB), true);
  assert.equal(kernel.isDescriptorLive(dRun), true);
  assert.throws(() => kernel.assertLiveDescriptor(dScopeA, { sourceKind: 'subagent', reasonCode: 'LATE_REPLY' }), {
    code: ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH
  });
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].sourceKind, 'subagent');

  // Attempt rollover invalidates prior unscoped and scoped descriptors.
  kernel.advanceAttemptEpoch('VERIFIER_RETRY_2');
  assert.equal(kernel.isDescriptorLive(dRun), false);
  assert.equal(kernel.isDescriptorLive(dScopeB), false);

  // Ring buffer stays bounded at 256 entries.
  for (let i = 0; i < 300; i += 1) {
    kernel.checkDescriptor(dRun, { sourceKind: 'flood', reasonCode: `DROP_${i}` });
  }
  assert.equal(kernel.staleDrops.length, 256);
});

test('D2: ActionCap enforces single-use, digest binding, abort check, and pre-effect live epoch', () => {
  const kernel = new ControlKernel({ runId: 'run-cap-1' });

  // Double-spend prevented
  const cap1 = kernel.issueActionCap({ capability: 'file.write', requestDigest: 'sha256:aaa' });
  const redeemed = kernel.redeemActionCap(cap1, { requestDigest: 'sha256:aaa' });
  assert.equal(redeemed.ok, true);
  assert.equal(kernel.assertCapStillLive(cap1), true);
  assert.throws(() => kernel.redeemActionCap(cap1, { requestDigest: 'sha256:aaa' }), { code: 'SAFETY_LEASE_USED' });

  // Pre-effect epoch advance invalidates already-redeemed cap right before syscall
  kernel.advanceAttemptEpoch('USER_STEERING');
  assert.throws(() => kernel.assertCapStillLive(cap1), { code: ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH });

  // Digest mismatch revokes cap
  const cap2 = kernel.issueActionCap({ capability: 'shell.execute', requestDigest: 'sha256:bbb' });
  assert.throws(() => kernel.redeemActionCap(cap2, { requestDigest: 'sha256:ccc' }), {
    code: ASYNC_SAFETY_ERROR_CODES.LEASE_DIGEST_MISMATCH
  });

  // Aborted signal revokes cap
  const cap3 = kernel.issueActionCap({ capability: 'network.request', requestDigest: 'sha256:ddd' });
  assert.throws(() => kernel.redeemActionCap(cap3, { requestDigest: 'sha256:ddd', aborted: true }), {
    code: ASYNC_SAFETY_ERROR_CODES.LEASE_ABORTED
  });

  // Epoch advance before redeem rejects stale cap
  const cap4 = kernel.issueActionCap({ capability: 'file.write', requestDigest: 'sha256:eee' });
  kernel.advanceRunEpoch('TASK_CANCELLED');
  assert.throws(() => kernel.redeemActionCap(cap4, { requestDigest: 'sha256:eee' }), {
    code: ASYNC_SAFETY_ERROR_CODES.STALE_EPOCH
  });
});

test('D3: projectPairedTranscript preserves completed parallel siblings and synthesizes missing tool results', () => {
  const raw = [
    { role: 'user', content: [{ type: 'text', text: 'do parallel work' }] },
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', id: 'tc-1', name: 'workspace.read', arguments: JSON.stringify({ path: 'a.js' }) },
        { type: 'tool-call', id: 'tc-2', name: 'file.write', arguments: JSON.stringify({ path: 'b.js' }) },
        { type: 'tool-call', id: 'tc-3', name: 'shell.execute', arguments: JSON.stringify({ command: 'npm test' }) }
      ]
    },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'tc-1', isError: false, content: [{ type: 'text', text: 'A_OK' }] }] },
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'tc-2', isError: false, content: [{ type: 'text', text: 'B_OK' }] }] },
    // Orphan tool result must be dropped
    { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'orphan', isError: false, content: [{ type: 'text', text: 'BAD' }] }] }
  ];

  const projected = projectPairedTranscript(raw);
  assert.equal(raw.length, 5); // immutable input
  assert.deepEqual(assertStrictToolCallPairing(projected.messages), { ok: true });
  assert.equal(projected.synthesizedCallIds.length, 1);
  assert.equal(projected.synthesizedCallIds[0], 'tc-3');

  const serialized = JSON.stringify(projected.messages);
  assert.match(serialized, /A_OK/);
  assert.match(serialized, /B_OK/);
  assert.match(serialized, new RegExp(TOOL_INTERRUPTED_ERROR_CODE));
  assert.match(serialized, new RegExp(TOOL_INTERRUPTED_OUTCOME_CLASS));
  assert.equal(serialized.includes('BAD'), false);

  // Zero-match trailing round omitted by default, synthesized when explicitly requested
  const zeroMatch = [
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'tool-call', id: 't0', name: 'file.patch', arguments: JSON.stringify({ path: 'x.js' }) }] }
  ];
  const omitted = projectPairedTranscript(zeroMatch, { synthesizeUnmatchedTrailing: false });
  assert.equal(omitted.messages.length, 1);
  assert.deepEqual(omitted.interruptedToolCalls, ['file.patch(x.js)']);

  const synthesized = projectPairedTranscript(zeroMatch, { synthesizeUnmatchedTrailing: true });
  assert.equal(synthesized.messages.length, 3);
  assert.deepEqual(assertStrictToolCallPairing(synthesized.messages), { ok: true });
});

test('D4: hierarchical AgentTask quota tree cascades freeze to children and blocks new caps', () => {
  const frozenEvents = [];
  const kernel = createControlKernel({
    runId: 'run-quota-1',
    maxTokens: 100,
    maxTurns: 5,
    onQuotaFrozen: (evt) => frozenEvents.push(evt)
  });
  kernel.registerTaskQuota('sub:1', { parentTaskId: 'root', scopeId: 'sub:1', maxTokens: 80 });
  kernel.registerTaskQuota('sub:2', { parentTaskId: 'root', scopeId: 'sub:2', maxTokens: 80 });

  kernel.reserveQuota('sub:1', { tokens: 20, slots: 1 });
  kernel.settleQuota('sub:1', { releaseTokens: 20, releaseSlots: 1 });
  kernel.consumeQuota('sub:1', { tokens: 60, turns: 1 });
  assert.equal(kernel.quotaSnapshot('root').used.tokens, 60);

  // Breaching parent root limit freezes root + all children
  assert.throws(() => kernel.consumeQuota('sub:2', { tokens: 50 }), {
    code: ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED
  });
  assert.equal(kernel.quotaSnapshot('root').frozen, true);
  assert.equal(kernel.quotaSnapshot('sub:1').frozen, true);
  assert.equal(kernel.quotaSnapshot('sub:2').frozen, true);
  assert.equal(frozenEvents.length, 1);
  assert.throws(() => kernel.issueActionCap({ capability: 'file.write', scopeId: 'sub:1' }), {
    code: ASYNC_SAFETY_ERROR_CODES.QUOTA_EXCEEDED
  });
});

test('D5: ExtensionDomain isolates active calls and invalidates in-flight callbacks on revoke', () => {
  const revokedEvents = [];
  const dropped = [];
  const kernel = createControlKernel({
    runId: 'run-ext-1',
    onDomainRevoked: (evt) => revokedEvents.push(evt),
    onStaleCallback: (evt) => dropped.push(evt)
  });

  kernel.registerExtensionDomain('plugin:demo', { kind: 'plugin', version: '1.2.0' });
  let cleaned = false;
  kernel.registerDomainCleanup('plugin:demo', () => { cleaned = true; });

  const call = kernel.enterDomainCall('plugin:demo', { operation: 'transform' });
  assert.equal(kernel.domainSnapshot('plugin:demo').activeCalls, 1);

  const revoked = kernel.revokeExtensionDomain('plugin:demo', 'REVOCATION_LIST_HIT');
  assert.equal(revoked.domainEpoch, 2);
  assert.equal(revoked.cleanupHandlers.length, 1);
  revoked.cleanupHandlers.forEach((fn) => fn());
  assert.equal(cleaned, true);
  assert.equal(revokedEvents.length, 1);

  assert.throws(() => kernel.completeDomainCall(call), {
    code: ASYNC_SAFETY_ERROR_CODES.DOMAIN_REVOKED
  });
  assert.equal(kernel.domainSnapshot('plugin:demo').activeCalls, 0);
  assert.equal(dropped.length, 1);
  assert.throws(() => kernel.enterDomainCall('plugin:demo', { operation: 'again' }), {
    code: ASYNC_SAFETY_ERROR_CODES.DOMAIN_REVOKED
  });
});
