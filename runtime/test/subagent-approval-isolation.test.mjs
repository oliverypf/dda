import test from 'node:test';
import assert from 'node:assert/strict';
import { createApprovalSession } from '../src/kernel/approval-session.mjs';
import { createTaskRunCoordinator } from '../src/task-run-coordinator.mjs';
import { createExecutionStateStore } from '../src/execution-state-store.mjs';
import { CAPABILITIES } from '../src/runtime-safety-monitor.mjs';
import { DEFAULT_RELEASE_CHANNEL } from '../src/release-channel.mjs';
import { sha256Digest } from '../src/trajectory-store.mjs';

test('declining one subagent approval isolates failure without failing parent run or sibling subagent', async () => {
  const coordinator = createTaskRunCoordinator({ runId: 'run-sub-approval' });
  await coordinator.transitionAndFlush('PRECHECKING');
  await coordinator.transitionAndFlush('EXECUTING');

  const executionState = createExecutionStateStore({ runId: 'run-sub-approval' });
  const parentApprovalContexts = new Map();
  const subAContexts = new Map();
  const subBContexts = new Map();
  const events = [];

  const session = createApprovalSession({
    runId: 'run-sub-approval',
    workspaceRoot: process.cwd(),
    approvalContexts: parentApprovalContexts,
    coordinator: () => coordinator,
    executionState: () => executionState,
    hasLiveApprover: () => true,
    activeSnapshotDigest: () => sha256Digest('snap'),
    bindingSnapshot: () => [],
    capabilitySnapshot: () => ({ capabilities: [CAPABILITIES.WRITE_FILE], commands: ['node'] }),
    releaseChannel: () => DEFAULT_RELEASE_CHANNEL,
    executorIdentity: () => 'test-executor',
    getWorkspaceAccessMode: () => 'REQUIRE_APPROVAL',
    buildScope: async ({ capability, operationId }) => ({
      snapshotDigest: sha256Digest(`scope:${operationId}:${capability}`),
      capability
    }),
    appendGitAuditCheckpoint: async () => ({}),
    appendActionEvent: async () => ({}),
    emitEvent: (kind, payload) => events.push({ kind, payload })
  });

  // Both subagents request the exact same command digest simultaneously in isolated maps.
  const sameRequest = { path: 'shared.txt', content: 'hello\n' };
  const pA = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: sameRequest,
    requireApproval: true,
    context: {
      subagentId: 'sub-a',
      subagentName: 'Subagent A',
      worktreeBranch: 'dda/sub-run-sub-a',
      approvalContexts: subAContexts
    }
  });
  const pB = session.requestApproval({
    capability: CAPABILITIES.WRITE_FILE,
    request: sameRequest,
    requireApproval: true,
    context: {
      subagentId: 'sub-b',
      subagentName: 'Subagent B',
      worktreeBranch: 'dda/sub-run-sub-b',
      approvalContexts: subBContexts
    }
  });

  // Wait until both approval.requested events are emitted.
  await new Promise((resolve) => setTimeout(resolve, 40));
  const requested = events.filter((e) => e.kind === 'approval.requested');
  assert.equal(requested.length, 2);
  const reqA = requested.find((e) => e.payload.subagentId === 'sub-a');
  const reqB = requested.find((e) => e.payload.subagentId === 'sub-b');
  assert.ok(reqA && reqB);
  assert.equal(reqA.payload.subagentName, 'Subagent A');
  assert.equal(reqB.payload.worktreeBranch, 'dda/sub-run-sub-b');
  assert.equal(coordinator.state, 'WAITING_APPROVAL');
  // Isolated approvalContexts maps prevent digest collisions.
  assert.equal(subAContexts.size, 1);
  assert.equal(subBContexts.size, 1);
  assert.equal(parentApprovalContexts.size, 0);

  // Decline sub-a: parent coordinator must NOT transition to FAILED and stays WAITING_APPROVAL for sub-b.
  session.handleLine(JSON.stringify({
    type: 'approval_response',
    requestId: reqA.payload.requestId,
    displayedDigest: reqA.payload.requestDigest,
    approved: false
  }));
  const resA = await pA;
  assert.equal(resA, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(coordinator.state, 'WAITING_APPROVAL', 'parent must stay WAITING_APPROVAL while sub-b is pending');
  assert.equal(subAContexts.size, 0);
  assert.equal(subBContexts.size, 1);

  // Approve sub-b: sub-b succeeds and parent returns cleanly to EXECUTING.
  session.handleLine(JSON.stringify({
    type: 'approval_response',
    requestId: reqB.payload.requestId,
    displayedDigest: reqB.payload.requestDigest,
    approved: true
  }));
  const resB = await pB;
  assert.equal(resB, true);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(coordinator.state, 'EXECUTING', 'parent must return to EXECUTING after all subagent approvals settle');
});
