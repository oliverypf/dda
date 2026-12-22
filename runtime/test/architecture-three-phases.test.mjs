import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { createInterface } from 'node:readline';
import { Context } from '@deepseek-ai/cordis';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { createReadonlyToolRegistry, toolRegistryPlugin, ToolRegistry } from '../src/tool-registry.mjs';
import { compareGitObservations, createExecutionScopeSnapshot, sha256Digest } from '../src/execution-scope-snapshot.mjs';
import { claimDesktopWorkspace } from '../src/desktop-workspace.mjs';
import { extractRunReusableExperience } from '../src/experience-extractor.mjs';
import { experiencePlacement, experienceTakesEffect } from '../src/experience-placement.mjs';
import { assembleMemoryContext } from '../src/context-assembler.mjs';
import {
  formatActionGateDenialDetail,
  resolveAllowedCommandPathScope,
  resolveEffectiveToolGate
} from '../src/host/deterministic-gate.mjs';

const fixtureWorkspace = {
  granted: true,
  rootLabel: 'Fixture',
  rootPath: process.cwd(),
  entries: [],
  sections: [],
  snapshotDigest: 'sha256:fixture'
};

test('Phase 1: WORKSPACE_GIT allows index and HEAD updates for explicit git commands while catching repo-root or symlink drift', () => {
  const before = {
    available: true,
    headDigest: 'head-1',
    indexDigest: 'index-1',
    metadataDigest: 'meta-1',
    repositoryRootDigest: 'repo-1',
    metadataLinkDetected: false,
    workingTreeDigest: 'tree-1',
    untrackedDigest: 'untracked-1',
    status: { pathDigests: [sha256Digest('src/app.mjs')] }
  };
  const afterCommit = {
    ...before,
    headDigest: 'head-2',
    indexDigest: 'index-2',
    metadataDigest: 'meta-2',
    workingTreeDigest: 'tree-2',
    status: { pathDigests: [] }
  };

  const ordinaryWorkspaceScope = createExecutionScopeSnapshot({ allowedPathScope: 'WORKSPACE' });
  assert.equal(compareGitObservations(before, afterCommit, ordinaryWorkspaceScope).ok, false);

  const gitScope = createExecutionScopeSnapshot({ allowedPathScope: 'WORKSPACE_GIT' });
  const committed = compareGitObservations(before, afterCommit, gitScope);
  assert.equal(committed.ok, true);
  assert.equal(committed.metadataChanged, true);

  const symlinkAttack = compareGitObservations(before, { ...afterCommit, metadataLinkDetected: true }, gitScope);
  assert.equal(symlinkAttack.ok, false);

  const swappedRepo = compareGitObservations(before, { ...afterCommit, repositoryRootDigest: 'repo-evil' }, gitScope);
  assert.equal(swappedRepo.ok, false);
});

test('Phase 1: task-runner converges with a tool-free synthesis turn instead of losing work at maxToolRounds', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'fixture.inspect',
    description: 'Inspect fixture.',
    inputSchema: { type: 'object', properties: { step: { type: 'integer' } }, required: [], additionalProperties: false },
    handler: ({ step = 0 }) => ({ ok: true, finding: `evidence-${step}` })
  });
  let callIndex = 0;
  const seenToolCounts = [];
  const providerPlugin = cordisPlugin((ctx) => {
    ctx.provide('modelProvider', {
      provider: 'fixture',
      protocol: 'fixture',
      model: 'fixture-converge',
      async *stream(req) {
        seenToolCounts.push(Array.isArray(req.tools) ? req.tools.length : 0);
        callIndex += 1;
        if (Array.isArray(req.tools) && req.tools.length === 0) {
          yield { type: 'text-delta', text: '已汇总前序排查结论：配置路径受限，根因位于 role-binding-resolver。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        yield {
          type: 'tool-call',
          id: `inspect_${callIndex}`,
          name: 'fixture.inspect',
          arguments: JSON.stringify({ step: callIndex })
        };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }
    });
  }, 'fixture-converge-provider');

  const root = new Context();
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(providerPlugin);
  await root.plugin(taskRunnerPlugin);
  const events = [];
  try {
    const result = await root.taskRunner.run({
      prompt: '定位一下这个问题',
      workspace: fixtureWorkspace,
      maxToolRounds: 3,
      onEvent: (ev) => events.push(ev)
    });
    assert.equal(result.loopLimitConverged, true);
    assert.match(result.conclusionText, /role-binding-resolver/u);
    assert.equal(seenToolCounts.at(-1), 0, 'final synthesis turn disables tools');
    assert.ok(events.some((ev) => ev.kind === 'harness.loop_limit_converged'));
  } finally {
    await root.fiber.dispose();
  }
});

test('Phase 1: consecutive gate denials trigger early synthesis instead of burning all 24+ rounds', async () => {
  const registry = new ToolRegistry();
  registry.register({
    name: 'fixture.blocked',
    description: 'Blocked fixture.',
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    handler: () => ({ ok: true })
  });
  let rounds = 0;
  const providerPlugin = cordisPlugin((ctx) => {
    ctx.provide('modelProvider', {
      provider: 'fixture',
      protocol: 'fixture',
      model: 'fixture-gate-breaker',
      async *stream(req) {
        rounds += 1;
        if (Array.isArray(req.tools) && req.tools.length === 0) {
          yield { type: 'text-delta', text: '连续门控受阻，需开启完全访问后继续读取日志。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        yield { type: 'tool-call', id: `blocked_${rounds}`, name: 'fixture.blocked', arguments: '{}' };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }
    });
  }, 'fixture-gate-breaker');

  const root = new Context();
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(providerPlugin);
  await root.plugin(taskRunnerPlugin);
  const events = [];
  try {
    const result = await root.taskRunner.run({
      prompt: '读取外部日志',
      workspace: fixtureWorkspace,
      maxToolRounds: 24,
      onToolCall: async () => ({
        allow: false,
        decision: 'REQUEST_EVIDENCE',
        errorCode: 'TOOL_ACTION_REQUIRES_EVIDENCE',
        message: '未执行。目标路径位于当前工作区之外。'
      }),
      onEvent: (ev) => events.push(ev)
    });
    assert.equal(rounds, 4, '3 denied rounds + 1 tool-free conclusion round');
    assert.match(result.conclusionText, /开启完全访问/u);
    assert.ok(events.some((ev) => ev.kind === 'harness.gate_denial_conclude'));
  } finally {
    await root.fiber.dispose();
  }
});

test('Phase 2: workspace claim passes preferPrimary and readOnly directly', async () => {
  const stream = new PassThrough();
  const rl = createInterface({ input: stream });
  const emitted = [];
  const claimPromise = claimDesktopWorkspace(rl, (kind, payload) => {
    emitted.push({ kind, payload });
    stream.write(`${JSON.stringify({ type: 'workspace.claim_result', requestId: payload.requestId, path: process.cwd() })}\n`);
  }, new AbortController().signal, { preferPrimary: true, readOnly: true });
  const claimed = await claimPromise;
  rl.close();
  assert.equal(claimed.path, process.cwd());
  assert.equal(emitted[0].kind, 'workspace.claim_requested');
  assert.equal(emitted[0].payload.preferPrimary, true);
  assert.equal(emitted[0].payload.readOnly, true);
});

test('Phase 2: workspace claim attaches occupant details on failure and shared primary fallback', async () => {
  const occupants = [{
    sessionId: 'sess-alpha',
    runId: 'run-alpha-1',
    pid: 9012,
    startedAtMs: Date.now() - 12_000,
    promptPreview: '生成周报'
  }];

  // Error path appends occupant info when not already in error text and attaches structured occupants.
  {
    const stream = new PassThrough();
    const rl = createInterface({ input: stream });
    const claimPromise = claimDesktopWorkspace(rl, (_kind, payload) => {
      stream.write(`${JSON.stringify({
        type: 'workspace.claim_result',
        requestId: payload.requestId,
        error: '这个目录已有任务在运行，而且它不是 git 工作区，无法另开 worktree。',
        occupants
      })}\n`);
    }, new AbortController().signal);
    await assert.rejects(claimPromise, (error) => {
      assert.equal(error.code, 'WORKSPACE_CLAIM_FAILED');
      assert.match(error.message, /WORKSPACE_CLAIM_FAILED:/u);
      assert.match(error.message, /占用方：会话 sess-alpha（run=run-alpha-1, pid=9012/u);
      assert.match(error.message, /任务="生成周报"/u);
      assert.equal(error.occupants?.length, 1);
      assert.equal(error.occupants[0].sessionId, 'sess-alpha');
      return true;
    });
    rl.close();
  }

  // Shared primary path carries normalized sharedWithOccupants + sharedReason.
  {
    const stream = new PassThrough();
    const rl = createInterface({ input: stream });
    const claimPromise = claimDesktopWorkspace(rl, (_kind, payload) => {
      stream.write(`${JSON.stringify({
        type: 'workspace.claim_result',
        requestId: payload.requestId,
        path: process.cwd(),
        sharedWithOccupants: occupants,
        sharedReason: '非 git 工作区共享主目录'
      })}\n`);
    }, new AbortController().signal);
    const claimed = await claimPromise;
    rl.close();
    assert.equal(claimed.path, process.cwd());
    assert.equal(claimed.sharedReason, '非 git 工作区共享主目录');
    assert.equal(claimed.sharedWithOccupants?.length, 1);
    assert.equal(claimed.sharedWithOccupants[0].runId, 'run-alpha-1');
  }
});

test('Phase 3: runtime error tombstones are excluded from extracted lessons, placement, and assembled prompt context', () => {
  const failedEvents = [
    { eventId: 'ev-fail-1', runId: 'run-clarify', kind: 'TaskRunFailed', payload: { outcomeStatus: 'FAILED', code: 'CLARIFICATION_EXPIRED' } }
  ];
  const extracted = extractRunReusableExperience({
    runId: 'run-clarify',
    taskClass: 'inspect',
    threadTitle: '定位问题',
    threadCwd: 'C:\\repo\\project',
    events: failedEvents,
    terminalEventId: 'ev-fail-1'
  });
  assert.equal(extracted.length, 0, 'CLARIFICATION_EXPIRED must not generate a tombstone memory');

  const legacyTombstone = {
    memoryId: 'mem-tombstone',
    status: 'ACTIVE',
    kind: 'MEMORY',
    key: 'pitfall:terminal:CLARIFICATION_EXPIRED',
    statement: '任务曾因 CLARIFICATION_EXPIRED 未完成。重试前先检查失败步骤的输入与执行记录。',
    scope: 'workspace'
  };
  const validSkill = {
    memoryId: 'mem-skill',
    status: 'ACTIVE',
    kind: 'SKILL',
    key: 'workflow:cmd:desktop:npm test',
    statement: '项目命令经验：在 `desktop` 执行 `npm test`。',
    scope: 'workspace',
    workspacePath: 'C:\\repo\\project'
  };
  assert.equal(experiencePlacement(legacyTombstone), 'skip');
  assert.equal(experienceTakesEffect(legacyTombstone), false);

  const context = assembleMemoryContext({ memories: [legacyTombstone, validSkill] });
  assert.equal(context.memoryCount, 1);
  assert.doesNotMatch(context.text, /CLARIFICATION_EXPIRED/u);
  assert.match(context.text, /npm test/u);
});

test('Phase 5: workspace.read_many batches multiple file reads in one round while preserving sensitive-file blocks', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-read-many-'));
  try {
    await writeFile(join(dir, 'a.txt'), 'alpha content\n', 'utf8');
    await writeFile(join(dir, 'b.txt'), 'beta content\n', 'utf8');
    await writeFile(join(dir, '.env'), 'SECRET=top-secret\n', 'utf8');
    const workspace = new ReadonlyWorkspace(dir);
    const registry = createReadonlyToolRegistry(workspace);
    assert.ok(registry.has('workspace.read_many'));

    const batch = await registry.invoke('workspace.read_many', {
      paths: ['a.txt', 'b.txt', 'missing.txt', '.env'],
      maxCharsPerFile: 1000
    });
    assert.equal(batch.ok, true);
    assert.equal(batch.succeededCount, 2);
    assert.equal(batch.failedCount, 2);
    assert.equal(batch.files[0].ok, true);
    assert.equal(batch.files[0].content, 'alpha content\n');
    assert.equal(batch.files[1].ok, true);
    assert.equal(batch.files[1].content, 'beta content\n');
    assert.equal(batch.files[2].ok, false);
    assert.equal(batch.files[2].errorCode, 'WORKSPACE_NOT_FOUND');
    assert.equal(batch.files[3].ok, false);
    assert.equal(batch.files[3].errorCode, 'WORKSPACE_SENSITIVE_PATH');
    assert.equal(JSON.stringify(batch).includes('top-secret'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Phase 5: runtime/src/index.mjs stays a thin entrypoint (< 250 lines) backed by modular host/* gates', async () => {
  const indexText = await readFile(new URL('../src/index.mjs', import.meta.url), 'utf8');
  const lineCount = indexText.split(/\r?\n/u).length;
  assert.ok(lineCount < 250, `expected runtime/src/index.mjs < 250 lines, got ${lineCount}`);

  assert.deepEqual(
    resolveAllowedCommandPathScope({ capability: 'shell.execute', request: { command: 'git', args: ['commit', '-m', 'feat: lean host'] } }),
    { allowedPathScope: 'WORKSPACE_GIT' }
  );
  assert.deepEqual(
    resolveAllowedCommandPathScope({ capability: 'shell.execute', request: { command: 'git', args: ['-c', 'core.sshCommand=evil', 'push'] } }),
    { allowedPathScope: 'WORKSPACE' }
  );

  const upgraded = resolveEffectiveToolGate({
    matchesHostProjectBuild: false,
    currentMode: 'FULL_ACCESS',
    topologyBudgetBlock: undefined,
    strictActionGate: false,
    toolGateRaw: { decision: 'REQUEST_EVIDENCE', reasonCode: 'PRIOR_OBSERVATION_MISSING' },
    capability: 'shell.execute'
  });
  assert.equal(upgraded.decision, 'ALLOW');
  assert.equal(upgraded.reasonCode, 'DIRECT_FULL_ACCESS_EFFECT');

  const outsideMsg = formatActionGateDenialDetail({
    budgetBlocked: false,
    outsideReadBlocked: true,
    fromJev: true,
    gateReason: 'TARGET_SCOPE_UNCLEAR',
    blocked: false,
    reasonCode: 'TARGET_SCOPE_UNCLEAR'
  });
  assert.match(outsideMsg, /允许完全访问/u);
});
