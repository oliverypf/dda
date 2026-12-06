import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Context } from '@deepseek-ai/cordis';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { createGitObserver } from '../src/git-observer.mjs';
import { createGitAuditStore } from '../src/git-audit-store.mjs';
import { createTaskGitAudit } from '../src/host/task-git-audit.mjs';
import { createExecutionStateStore } from '../src/execution-state-store.mjs';
import { createConcurrentGitLedger } from '../src/concurrent-git-ledger.mjs';
import { createExecutionScopeSnapshot } from '../src/execution-scope-snapshot.mjs';
import { createApprovalSession } from '../src/kernel/approval-session.mjs';
import { wireTaskWorkspaceAndPlugins } from '../src/host/task-workspace-wiring.mjs';
import { CAPABILITIES } from '../src/runtime-safety-monitor.mjs';
import { createPluginGovernance } from '../src/plugin-governance.mjs';
import { createThreadStore } from '../src/thread-store.mjs';

const runGit = (cwd, args) => new Promise((resolve, reject) => {
  const child = spawn(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', (code) => {
    if (code !== 0) reject(new Error(`git ${args.join(' ')} failed: ${stderr}`));
    else resolve(stdout);
  });
});

const initGitRepo = async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-file-write-drift-'));
  const workspace = join(root, 'repo');
  await mkdir(join(workspace, 'src'), { recursive: true });
  await writeFile(join(workspace, 'src', 'a.mjs'), 'export const a = 1;\n', 'utf8');
  await writeFile(join(workspace, 'src', 'b.mjs'), 'export const b = 1;\n', 'utf8');
  await runGit(workspace, ['init', '-q']);
  await runGit(workspace, ['config', 'user.email', 'test@example.invalid']);
  await runGit(workspace, ['config', 'user.name', 'Test User']);
  await runGit(workspace, ['add', '.']);
  await runGit(workspace, ['commit', '-qm', 'init']);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, workspace };
};

test('ToolRegistry preserves safe SCOPE_VIOLATION diagnostic message', async () => {
  const summaries = [];
  const registry = new ToolRegistry({
    allowSideEffects: true,
    onInvocation: (summary) => { summaries.push(summary); }
  });
  registry.register({
    name: 'file.write',
    description: 'Fixture write',
    readOnly: false,
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
    handler: () => {
      const err = new Error('SCOPE_VIOLATION: outOfScopePaths=2, effectApplied=true');
      err.code = 'SCOPE_VIOLATION';
      throw err;
    }
  });
  await assert.rejects(
    registry.invoke('file.write', { path: 'bsk-see-cancel-cmds.json' }),
    (err) => err?.code === 'SCOPE_VIOLATION' && /outOfScopePaths=2/.test(err.message) && /effectApplied=true/.test(err.message)
  );
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].ok, false);
  assert.equal(summaries[0].errorCode, 'SCOPE_VIOLATION');
  assert.match(summaries[0].message, /outOfScopePaths=2/);
  assert.match(summaries[0].message, /effectApplied=true/);
});

test('task-runner surfaces actionable non-hallucinatory recovery guidance on SCOPE_VIOLATION', async (t) => {
  const registry = new ToolRegistry({ allowSideEffects: true });
  registry.register({
    name: 'file.write',
    description: 'Fixture write',
    readOnly: false,
    inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] },
    handler: () => {
      const err = new Error('SCOPE_VIOLATION: gitMetadataChanged=true, effectApplied=true');
      err.code = 'SCOPE_VIOLATION';
      throw err;
    }
  });
  registry.register({
    name: 'shell.execute',
    description: 'Fixture shell',
    readOnly: false,
    inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
    handler: () => {
      const err = new Error('SCOPE_VIOLATION: outOfScopePaths=1');
      err.code = 'SCOPE_VIOLATION';
      throw err;
    }
  });

  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  const seenToolMessages = [];
  let turn = 0;
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture',
    async *stream({ messages }) {
      const lastToolPart = messages.flatMap((m) => Array.isArray(m.content) ? m.content : []).findLast((p) => p?.type === 'tool-result');
      if (lastToolPart) {
        const raw = Array.isArray(lastToolPart.content)
          ? lastToolPart.content.map((c) => c?.text ?? '').join('')
          : (lastToolPart.content ?? lastToolPart.result ?? lastToolPart.output);
        seenToolMessages.push(typeof raw === 'string' ? JSON.parse(raw) : raw);
      }
      turn += 1;
      if (turn === 1) {
        yield { type: 'tool-call', id: 'c1', name: 'file.write', arguments: JSON.stringify({ path: 'bsk-see-cancel-cmds.json', content: '{}' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (turn === 2) {
        yield { type: 'tool-call', id: 'c2', name: 'shell.execute', arguments: JSON.stringify({ command: 'node' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: 'Inspected scope failure.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'scope-guidance-fixture'));
  await root.plugin(taskRunnerPlugin);

  const res = await root.taskRunner.run({
    prompt: 'Write config and run command.',
    workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    maxToolRounds: 5
  });
  assert.equal(res.text, 'Inspected scope failure.');
  assert.equal(seenToolMessages.length, 2);
  assert.equal(seenToolMessages[0].errorCode, 'SCOPE_VIOLATION');
  assert.equal(seenToolMessages[0].nextAction, 'INSPECT_TARGET_AND_WORKSPACE_STATE');
  assert.match(seenToolMessages[0].message, /NOT a filename keyword blocklist/i);
  assert.match(seenToolMessages[0].message, /workspace\.read/i);
  assert.match(seenToolMessages[0].message, /gitMetadataChanged=true/);

  assert.equal(seenToolMessages[1].errorCode, 'SCOPE_VIOLATION');
  assert.equal(seenToolMessages[1].nextAction, 'STOP_AND_INSPECT_SCOPE_DRIFT');
  assert.match(seenToolMessages[1].message, /outOfScopePaths=1/);
});

test('in-process file.write tolerates concurrent external working-tree edits while failing closed on git metadata changes', async (t) => {
  const { root, workspace } = await initGitRepo(t);
  const runId = 'run-file-write-drift-test';
  const events = [];
  let seq = 0;
  const trajectory = {
    append: async (entry) => {
      seq += 1;
      const ev = { eventId: `ev-${seq}`, sequence: seq, recordDigest: `sha256:${String(seq).padStart(64, '0')}`, ...entry };
      events.push(ev);
      return ev;
    }
  };
  const gitAudit = createGitAuditStore({ storagePath: join(root, 'git-audit.json') });
  const executionState = createExecutionStateStore({ storagePath: join(root, 'exec-state.json'), trajectory });
  const concurrentGitLedger = createConcurrentGitLedger({ storagePath: join(root, 'concurrent-git.json') });
  const taskGitAudit = createTaskGitAudit({
    runId,
    getWorkspaceRoot: () => workspace,
    isDeferredWorkspace: () => false,
    gitAudit,
    trajectory
  });
  const initialGitObs = await createGitObserver({ workspaceRoot: workspace }).snapshot({ reason: 'RUN_STARTED' });

  const approvalContexts = new Map();
  let mutateExternalOnRequest = null;
  const approvalSession = createApprovalSession({
    approvalContexts,
    runId,
    emitEvent: () => {},
    workspaceRoot: workspace,
    getWorkspaceAccessMode: async () => 'FULL_ACCESS',
    hasLiveApprover: () => false,
    executionState: () => executionState,
    activeSnapshotDigest: () => 'sha256:' + 'a'.repeat(64),
    releaseChannel: () => 'WINDOWS_FULL_LOCAL',
    executorIdentity: () => 'restricted-windows-executor@0.1.0',
    bindingSnapshot: () => ['fixture/model'],
    capabilitySnapshot: () => ({ releaseChannel: 'WINDOWS_FULL_LOCAL', capabilities: [CAPABILITIES.WRITE_FILE], commands: [] }),
    buildScope: async ({ capability, request, operationId, bindingSnapshotDigest }) => {
      const rel = String(request?.path ?? '').replaceAll('\\', '/').replace(/^\.\//u, '');
      const normalizedRel = process.platform === 'win32' ? rel.toLowerCase() : rel;
      return createExecutionScopeSnapshot({
        runId,
        operationId,
        workspaceRootDigest: 'sha256:' + 'a'.repeat(64),
        canonicalRootDigest: 'sha256:' + 'a'.repeat(64),
        repositoryRootDigest: initialGitObs.repositoryRootDigest,
        beforeHead: initialGitObs.headDigest,
        allowedCapabilities: [capability],
        allowedPathRoots: normalizedRel ? [normalizedRel] : [],
        executionMode: 'CONTROLLED',
        releaseChannel: 'WINDOWS_FULL_LOCAL',
        policyVersion: 'runtime-safety-1',
        bindingSnapshotDigest
      });
    },
    appendGitAuditCheckpoint: async (...args) => {
      const res = await taskGitAudit.appendGitAuditCheckpoint(...args);
      if (args[0] === 'ACTION_REQUESTED' && typeof mutateExternalOnRequest === 'function') {
        const fn = mutateExternalOnRequest;
        mutateExternalOnRequest = null;
        await fn();
      }
      return res;
    },
    appendActionEvent: (kind, payload) => trajectory.append({ runId, kind, payload })
  });

  const threads = createThreadStore({ storagePath: join(root, 'threads.json') });
  const thread = await threads.create({ sessionId: 'sess-drift', cwd: workspace });

  const wired = await wireTaskWorkspaceAndPlugins({
    runId,
    prompt: 'Write cancel config',
    mode: 'CONTROLLED',
    releaseChannel: 'WINDOWS_FULL_LOCAL',
    requestedWorkspace: workspace,
    deferredWorkspace: false,
    getWorkspaceRoot: () => workspace,
    setWorkspaceRoot: () => {},
    getParentFacts: () => undefined,
    getThread: () => thread,
    setThread: () => {},
    threads,
    getActiveSnapshotDigest: () => 'sha256:' + 'a'.repeat(64),
    setActiveSnapshotDigest: () => {},
    getCurrentModelIdentity: () => 'fixture/model',
    setCurrentModelIdentity: () => {},
    runtimeStorePaths: [join(root, 'git-audit.json'), join(root, 'exec-state.json'), join(root, 'concurrent-git.json')],
    approvedCapabilities: [CAPABILITIES.WRITE_FILE],
    approvedCommands: [],
    approvedNetworkTargets: [],
    requiresWorkspaceMutation: true,
    requiresBuildTestExecution: false,
    requiresDeliverableCreation: false,
    executableBuildRequest: false,
    taskClass: 'general',
    mcpConfigPath: undefined,
    requestApproval: approvalSession.requestApproval,
    gateDecisionFor: () => ({ decision: 'ALLOW' }),
    approvalContexts,
    executionState,
    concurrentGitLedger,
    trajectory,
    appendGitAuditCheckpoint: (...args) => taskGitAudit.appendGitAuditCheckpoint(...args),
    appendActionEvent: (kind, payload) => trajectory.append({ runId, kind, payload }),
    startGitAudit: async () => {},
    emitEvent: () => {},
    setRuntimePhase: () => {},
    taskAbortController: new AbortController(),
    modelConfig: { defaultModel: 'fixture', models: [{ id: 'fixture', provider: 'mock', model: 'fixture' }] },
    defaultModelId: 'fixture',
    evolutionStore: join(root, 'evo.json'),
    evolutionEvaluationStore: join(root, 'evo-eval.json'),
    pluginGovernanceStore: join(root, 'plugins.json'),
    pluginRoot: join(root, 'plugins-dir'),
    skillsDir: join(root, 'skills-dir')
  });
  t.after(() => wired.root?.fiber?.dispose?.());

  // Case 1: External editor modifies unrelated tracked files during file.write("bsk-see-cancel-cmds.json")
  mutateExternalOnRequest = async () => {
    await writeFile(join(workspace, 'src', 'a.mjs'), 'export const a = 2;\n', 'utf8');
    await writeFile(join(workspace, 'src', 'b.mjs'), 'export const b = 2;\n', 'utf8');
  };
  const writeOk = await wired.toolRegistry.invoke('file.write', {
    path: 'bsk-see-cancel-cmds.json',
    content: '{"commands":[]}\n'
  });
  assert.equal(writeOk.ok, true, JSON.stringify(writeOk));
  assert.equal(await readFile(join(workspace, 'bsk-see-cancel-cmds.json'), 'utf8'), '{"commands":[]}\n');
  const executedEvent = events.findLast((ev) => ev.kind === 'ActionExecuted');
  assert.ok(executedEvent, 'ActionExecuted should be recorded');
  assert.equal(executedEvent.payload.externalWorkspaceDriftObserved, true);
  assert.equal(executedEvent.payload.externalWorkspaceDriftCount, 2);

  // Case 2: Security fail-closed — modifying .git/config during file.write MUST still trigger SCOPE_VIOLATION
  mutateExternalOnRequest = async () => {
    await runGit(workspace, ['config', 'audit.tamper', 'yes']);
  };
  await assert.rejects(
    wired.toolRegistry.invoke('file.write', {
      path: 'bsk-see-next-cmds.json',
      content: '{"commands":[]}\n'
    }),
    (err) => err?.code === 'SCOPE_VIOLATION' && /gitSecurityMetadataChanged=true/.test(err.message)
  );
});
