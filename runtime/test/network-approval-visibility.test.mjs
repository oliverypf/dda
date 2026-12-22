import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createApprovalSession } from '../src/kernel/approval-session.mjs';
import { createExecutionStateStore } from '../src/execution-state-store.mjs';
import { createExecutionScopeSnapshot } from '../src/execution-scope-snapshot.mjs';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { boundedToolCommandFields } from '../src/host/session-environment.mjs';

test('approval session includes networkUrl, port, toolName, and redacted networkPreview for network.request approvals', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-net-approval-'));
  try {
    const executionState = createExecutionStateStore({});
    const events = [];
    const session = createApprovalSession({
      approvalContexts: new Map(),
      runId: 'run-net-1',
      workspaceRoot: dir,
      executionState: () => executionState,
      coordinator: () => ({ state: 'EXECUTING', transitionAndFlush: async () => {} }),
      hasLiveApprover: () => true,
      getWorkspaceAccessMode: async () => 'REQUIRE_APPROVAL',
      activeSnapshotDigest: () => 'sha256:' + '0'.repeat(64),
      bindingSnapshot: () => [],
      capabilitySnapshot: () => ({ capabilities: ['network.request'], commands: [] }),
      releaseChannel: () => 'WINDOWS_PHASE1_5_CONTROLLED',
      executorIdentity: () => 'test-executor',
      buildScope: async (input) => createExecutionScopeSnapshot({
        runId: 'run-net-1',
        operationId: input.operationId,
        allowedCapabilities: [input.capability],
        executionMode: 'CONTROLLED',
        releaseChannel: 'WINDOWS_PHASE1_5_CONTROLLED',
        policyVersion: 'runtime-safety-1',
        bindingSnapshotDigest: input.bindingSnapshotDigest,
        createdAtMs: 1
      }),
      appendGitAuditCheckpoint: async () => ({ ok: true }),
      appendActionEvent: async () => ({ ok: true }),
      emitEvent: (kind, payload) => events.push({ kind, payload })
    });

    const pendingPromise = session.requestApproval({
      capability: 'network.request',
      request: {
        scheme: 'https',
        host: 'api.example.com',
        port: 8443,
        method: 'POST',
        path: '/v1/query?lang=zh',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer super-secret-token'
        },
        body: JSON.stringify({ query: 'hello world', api_key: 'sk-secret-123' }),
        timeoutMs: 12000
      },
      context: {
        toolName: 'web.search',
        searchQuery: 'hello world',
        searchEngine: 'exa'
      },
      requireApproval: true
    });

    for (let i = 0; i < 40 && !events.some((e) => e.kind === 'approval.requested'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const requested = events.find((e) => e.kind === 'approval.requested');
    assert.ok(requested, 'approval.requested event should be emitted');
    const p = requested.payload;
    assert.equal(p.toolName, 'web.search');
    assert.equal(p.port, 8443);
    assert.equal(p.networkUrl, 'https://api.example.com:8443/v1/query?lang=zh');
    assert.match(p.networkPreview, /请求：POST https:\/\/api\.example\.com:8443\/v1\/query\?lang=zh/u);
    assert.match(p.networkPreview, /搜索词：hello world（引擎：exa）/u);
    assert.match(p.networkPreview, /authorization: \[已脱敏\]/u);
    assert.match(p.networkPreview, /"api_key": "\[已脱敏\]"/u);
    assert.equal(p.networkPreview.includes('super-secret-token'), false);
    assert.equal(p.networkPreview.includes('sk-secret-123'), false);
    assert.match(p.networkPreview, /超时：12 秒/u);

    await session.handleLine(JSON.stringify({
      type: 'approval_response',
      requestId: p.requestId,
      approved: false,
      displayedDigest: p.requestDigest
    }));
    assert.equal(await pendingPromise, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ToolRegistry onInvocation and boundedToolCommandFields preserve network request details', async () => {
  const summaries = [];
  const registry = createToolRegistry({
    allowSideEffects: true,
    onInvocation: (summary) => summaries.push(summary)
  });
  registry.register({
    name: 'network.request',
    description: 'test net',
    inputSchema: {
      type: 'object',
      properties: {
        host: { type: 'string' },
        port: { type: 'integer' },
        scheme: { type: 'string' },
        method: { type: 'string' },
        path: { type: 'string' }
      },
      required: ['host'],
      additionalProperties: false
    },
    outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
    readOnly: false,
    handler: async () => ({ ok: true })
  });
  await registry.invoke('network.request', {
    scheme: 'https',
    host: 'example.com',
    port: 443,
    method: 'GET',
    path: '/docs?page=2'
  });
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].host, 'example.com');
  assert.equal(summaries[0].port, 443);
  assert.equal(summaries[0].method, 'GET');
  assert.equal(summaries[0].url, 'https://example.com:443/docs?page=2');

  const bounded = boundedToolCommandFields({
    host: 'example.com',
    port: 8443,
    scheme: 'https',
    method: 'POST',
    path: '/v1/data?x=1',
    url: 'https://example.com:8443/v1/data?x=1',
    query: 'test query',
    engine: 'bing'
  });
  assert.deepEqual(bounded, {
    host: 'example.com',
    port: 8443,
    scheme: 'https',
    method: 'POST',
    url: 'https://example.com:8443/v1/data?x=1',
    query: 'test query',
    engine: 'bing',
    path: '/v1/data?x=1'
  });
});
