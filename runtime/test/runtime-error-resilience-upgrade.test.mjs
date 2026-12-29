import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { Context } from '@deepseek-ai/cordis';
import { ToolRegistry, createReadonlyToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { createExplicitLeaseProvider, registerExecutorTools } from '../src/controlled-tools.mjs';
import { CAPABILITIES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { resolveAuthorizedPath } from '../src/filesystem-access.mjs';
import { precheckShellExecuteInput } from '../src/acceptance-match.mjs';
import { isSearchCommandNoMatch, classifyToolFailure, TOOL_OUTCOME_CLASSES } from '../src/tool-outcome.mjs';
import { createCliFailureTracker } from '../src/cli-error-diagnostics.mjs';
import { createOpenAICompatiblePlugin } from '../src/plugins/model-openai.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import {
  buildToolInputSchemaGuidance,
  classifyDeepThinkingTask,
  normalizeModelToolArguments,
  repairMalformedToolJson,
  selectDeferredToolGroups,
  taskRunnerPlugin
} from '../src/plugins/task-runner.mjs';
import { applyDiagramPatchToSlide, registerPresentationTools } from '../src/presentation-tools.mjs';
import { applyCodingPlanUpdate } from '../src/coding-plan-tool.mjs';
import { isRecoverableToolError } from '../src/rule-verifier.mjs';
import { classifyFailureTaxonomy, FAILURE_TAXONOMY } from '../src/task-diagnostics.mjs';
import {
  isHuaweiPresentationPrompt,
  isPresentationAuthoringPrompt,
  presentationPluginManifest,
  resolveRoleWorkflows
} from '../src/role-workflows.mjs';
import { registerDramaTools } from '../src/drama-tools.mjs';
import { registerDiagramTools } from '../src/diagram-tools.mjs';
import { createGitObserver } from '../src/git-observer.mjs';
import { createGitAuditStore } from '../src/git-audit-store.mjs';
import { createTaskGitAudit } from '../src/host/task-git-audit.mjs';
import { createExecutionStateStore } from '../src/execution-state-store.mjs';
import { createConcurrentGitLedger } from '../src/concurrent-git-ledger.mjs';
import { createExecutionScopeSnapshot } from '../src/execution-scope-snapshot.mjs';
import { createApprovalSession } from '../src/kernel/approval-session.mjs';
import { wireTaskWorkspaceAndPlugins } from '../src/host/task-workspace-wiring.mjs';
import { createThreadStore } from '../src/thread-store.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

const countSchemaNodes = (schema) => {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return 0;
  let nodes = 1;
  if (schema.properties) {
    for (const value of Object.values(schema.properties)) nodes += countSchemaNodes(value);
  }
  if (schema.items) {
    nodes += Array.isArray(schema.items)
      ? schema.items.reduce((sum, item) => sum + countSchemaNodes(item), 0)
      : countSchemaNodes(schema.items);
  }
  for (const key of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(schema[key])) {
      for (const item of schema[key]) nodes += countSchemaNodes(item);
    }
  }
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    nodes += countSchemaNodes(schema.additionalProperties);
  }
  return nodes;
};

const runGit = (cwd, args) => new Promise((resolve, reject) => {
  const child = spawn(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', (code) => {
    if (code !== 0) reject(new Error(`git ${args.join(' ')} failed: ${stderr}`));
    else resolve();
  });
});

const initGitRepo = async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-resilience-'));
  const workspace = join(root, 'repo');
  await mkdir(join(workspace, 'src'), { recursive: true });
  await writeFile(join(workspace, 'src', 'a.mjs'), 'export const a = 1;\n', 'utf8');
  await writeFile(join(workspace, 'src', 'other.mjs'), 'export const other = 1;\n', 'utf8');
  await runGit(workspace, ['init', '-q']);
  await runGit(workspace, ['config', 'user.email', 'test@example.invalid']);
  await runGit(workspace, ['config', 'user.name', 'Test User']);
  await runGit(workspace, ['add', '.']);
  await runGit(workspace, ['commit', '-qm', 'init']);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, workspace };
};

test('ToolRegistry accepts schemas between 2048 and 8192 nodes and registers all built-in tools', () => {
  const registry = new ToolRegistry({ allowSideEffects: true });
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: process.cwd() });
  const noopExecutor = { shell: async () => ({}), writeFile: async () => ({}), test: async () => ({}) };
  registerExecutorTools(registry, noopExecutor, {});
  registerPresentationTools(registry, { monitor });
  registerDramaTools(registry, { monitor });
  registerDiagramTools(registry, { monitor });

  for (const tool of registry.list()) {
    const inputNodes = countSchemaNodes(tool.inputSchema);
    assert.ok(inputNodes < 8192, `${tool.name} schema exceeded 8192 nodes (${inputNodes})`);
  }

  const properties = {};
  for (let i = 0; i < 2400; i += 1) properties[`f${i}`] = { type: 'string' };
  registry.register({
    name: 'test.large_schema',
    description: 'Large but bounded schema',
    inputSchema: { type: 'object', properties, additionalProperties: false },
    readOnly: true,
    handler: async () => ({ ok: true })
  });
  assert.equal(registry.has('test.large_schema'), true);
});

test('normalizeModelToolArguments and file.write normalize aliases and empty expectedDigest', async () => {
  const grepNorm = normalizeModelToolArguments('workspace.grep', { query: 'foo', maxResults: 25, limit: 10 }, {
    inputSchema: { properties: { query: {}, maxMatches: {} } }
  });
  assert.equal(grepNorm.args.maxMatches, 25);
  assert.equal('maxResults' in grepNorm.args, false);

  const readNorm = normalizeModelToolArguments('workspace.read', { path: 'a.txt', startLine: 10, maxLines: 5 }, {
    inputSchema: { properties: { path: {}, startLine: {}, endLine: {}, maxChars: {} } }
  });
  assert.equal(readNorm.args.endLine, 14);
  assert.equal('maxLines' in readNorm.args, false);

  const readFallback = normalizeModelToolArguments('workspace.read', { path: 'a.txt', maxLines: 5 }, {
    inputSchema: { properties: { path: {}, maxChars: {} } }
  });
  assert.equal(readFallback.args.maxChars, 600);
  assert.equal('maxLines' in readFallback.args, false);

  const focusNorm = normalizeModelToolArguments('workspace.focus', { path: 'a.txt', findText: 'x', maxLines: 10 }, {
    inputSchema: { properties: { path: {}, findText: {}, maxChars: {} } }
  });
  assert.equal(focusNorm.args.maxChars, 1200);
  assert.equal('maxLines' in focusNorm.args, false);

  for (const rawDigest of ['', '   ', 'null', 'NONE']) {
    const writeNorm = normalizeModelToolArguments('file.write', { path: 'new.txt', content: 'hi', expectedDigest: rawDigest }, {
      inputSchema: { properties: { path: {}, content: {}, expectedDigest: {} } }
    });
    assert.equal(writeNorm.args.expectedDigest, null);
  }

  let receivedExpectedDigest;
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerExecutorTools(registry, {
    shell: async () => ({}),
    test: async () => ({}),
    writeFile: async (req) => {
      receivedExpectedDigest = req.expectedDigest;
      return { ok: true, action: 'write_file', path: req.path, bytesWritten: 2, contentDigest: 'sha256:' + '0'.repeat(64) };
    }
  }, {});
  await registry.invoke('file.write', { path: 'new.txt', content: 'hi', expectedDigest: '' });
  assert.equal(receivedExpectedDigest, null);
});

test('resolveAuthorizedPath throws SAFETY_WORKSPACE_PARENT_NOT_FOUND in FULL_ACCESS and task-runner returns guidance', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-parent-missing-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(
    resolveAuthorizedPath('missing-dir/sub/file.txt', {
      workspaceRoot: root,
      getAccessMode: async () => 'FULL_ACCESS',
      forWrite: true
    }),
    (err) => err?.code === 'SAFETY_WORKSPACE_PARENT_NOT_FOUND'
  );
  assert.equal(classifyToolFailure({ errorCode: 'SAFETY_WORKSPACE_PARENT_NOT_FOUND' }), TOOL_OUTCOME_CLASSES.EXPECTED_MISS);

  const registry = createReadonlyToolRegistry({
    async list(path) { return { path, entries: [] }; },
    async read(path) { return { path, content: '', digest: 'sha256:' + '0'.repeat(64) }; }
  }, { allowSideEffects: true });
  registry.register({
    name: 'file.write',
    description: 'stub write',
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
      additionalProperties: false
    },
    readOnly: false,
    handler: async () => {
      const err = new Error('SAFETY_WORKSPACE_PARENT_NOT_FOUND');
      err.code = 'SAFETY_WORKSPACE_PARENT_NOT_FOUND';
      throw err;
    }
  });

  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(toolRegistryPlugin(registry));
  const seenToolResults = [];
  let turn = 0;
  await ctx.plugin(cordisPlugin((c) => c.provide('modelProvider', {
    provider: 'fixture',
    protocol: 'responses',
    model: 'fixture-1',
    async *stream(request) {
      turn += 1;
      if (turn === 1) {
        yield { type: 'tool-call', id: 'w1', name: 'file.write', arguments: JSON.stringify({ path: 'missing/a.txt', content: 'x' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        const last = request.messages.at(-1);
        const text = last?.content?.[0]?.content?.[0]?.text ?? last?.content?.find?.((b) => b.type === 'text')?.text;
        if (text) seenToolResults.push(JSON.parse(text));
        yield { type: 'text-delta', text: 'Parent directory does not exist.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'parent-guidance-fixture'));
  await ctx.plugin(taskRunnerPlugin);

  await ctx.taskRunner.run({
    prompt: 'Write missing/a.txt',
    workspace: { root, entries: [] },
    maxToolRounds: 4
  });
  assert.equal(seenToolResults[0]?.errorCode, 'SAFETY_WORKSPACE_PARENT_NOT_FOUND');
  assert.equal(seenToolResults[0]?.nextAction, 'CREATE_PARENT_DIRECTORY_OR_USE_EXISTING_PATH');
  assert.match(seenToolResults[0]?.message, /parent directory/i);
});

test('multi-artifact builder allows unrelated workspace drift while keeping .git/config tampering fail-closed', async (t) => {
  const { root, workspace } = await initGitRepo(t);
  const runId = 'run-builder-drift';
  const events = [];
  let seq = 0;
  const trajectory = {
    async append(entry) {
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
      const normalizedPaths = [];
      const addPath = (p) => {
        if (typeof p !== 'string' || !p.trim()) return;
        const raw = p.trim();
        normalizedPaths.push(raw);
        const rel = raw.replaceAll('\\', '/').replace(/^\.\//u, '');
        const normalizedRel = process.platform === 'win32' ? rel.toLowerCase() : rel;
        normalizedPaths.push(normalizedRel);
        const parts = normalizedRel.split('/').filter(Boolean);
        for (let i = 1; i < parts.length; i += 1) {
          normalizedPaths.push(`${parts.slice(0, i).join('/')}/`);
        }
      };
      addPath(request?.path);
      addPath(request?.htmlPath);
      addPath(request?.srtPath);
      addPath(request?.previewHtmlPath);
      addPath(request?.pngPath);
      for (const extra of request?.extraWritePaths ?? []) addPath(extra);
      return createExecutionScopeSnapshot({
        runId,
        operationId,
        workspaceRootDigest: 'sha256:' + 'a'.repeat(64),
        canonicalRootDigest: 'sha256:' + 'a'.repeat(64),
        repositoryRootDigest: initialGitObs.repositoryRootDigest,
        beforeHead: initialGitObs.headDigest,
        allowedCapabilities: [capability],
        allowedPathRoots: normalizedPaths,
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
  const thread = await threads.create({ sessionId: 'sess-builder-drift', cwd: workspace });
  const wired = await wireTaskWorkspaceAndPlugins({
    runId,
    prompt: 'Build diagram',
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
    getAccessMode: async () => 'FULL_ACCESS',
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

  mutateExternalOnRequest = async () => {
    await writeFile(join(workspace, 'src', 'other.mjs'), 'export const other = 2;\n', 'utf8');
  };
  const res = await wired.toolRegistry.invoke('diagram.build', {
    path: 'src/arch.svg',
    checkLayout: false,
    exportPng: false,
    spec: { kind: 'mermaid', title: 'Arch', mermaid: 'flowchart LR\n  A-->B' }
  });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.action, 'diagram.build');
  assert.ok((await readFile(join(workspace, 'src', 'arch.svg'), 'utf8')).length > 0);
  assert.ok((await readFile(join(workspace, 'src', 'arch.html'), 'utf8')).length > 0);
  const executedEvent = events.findLast((ev) => ev.kind === 'ActionExecuted');
  assert.ok(executedEvent, 'ActionExecuted should be recorded');
  assert.equal(executedEvent.payload.externalWorkspaceDriftObserved, true);
  assert.equal(executedEvent.payload.externalWorkspaceDriftCount, 1);

  // .git/config tampering MUST still trigger SCOPE_VIOLATION
  mutateExternalOnRequest = async () => {
    await runGit(workspace, ['config', 'audit.tamper', 'yes']);
  };
  await assert.rejects(
    wired.toolRegistry.invoke('diagram.build', {
      path: 'src/arch2.svg',
      checkLayout: false,
      exportPng: false,
      spec: { kind: 'mermaid', title: 'Arch2', mermaid: 'flowchart LR\n  C-->D' }
    }),
    (err) => err?.code === 'SCOPE_VIOLATION' && /gitSecurityMetadataChanged=true/.test(err.message)
  );
});

test('createExplicitLeaseProvider uses 5-minute default baseline TTL and honors explicit ttlMs', async () => {
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: process.cwd() });
  const defaultProvider = createExplicitLeaseProvider({
    monitor,
    capabilities: [CAPABILITIES.WRITE_FILE],
    commands: [],
    getWorkspaceAccessMode: async () => 'FULL_ACCESS'
  });
  const before = Date.now();
  const lease = await defaultProvider({ capability: CAPABILITIES.WRITE_FILE, request: { path: 'a.txt', content: 'x' } });
  const ttl = lease.expiresAt - before;
  assert.ok(ttl >= 290_000 && ttl <= 310_000, `expected ~5m default lease TTL, got ${ttl}ms`);

  const explicitProvider = createExplicitLeaseProvider({
    monitor,
    capabilities: [CAPABILITIES.WRITE_FILE],
    commands: [],
    ttlMs: 12_000,
    getWorkspaceAccessMode: async () => 'FULL_ACCESS'
  });
  const beforeExplicit = Date.now();
  const explicitLease = await explicitProvider({ capability: CAPABILITIES.WRITE_FILE, request: { path: 'a.txt', content: 'x' } });
  const explicitTtl = explicitLease.expiresAt - beforeExplicit;
  assert.ok(explicitTtl >= 10_000 && explicitTtl <= 15_000, `expected ~12s explicit lease TTL, got ${explicitTtl}ms`);
});

test('precheckShellExecuteInput, isSearchCommandNoMatch, and createCliFailureTracker prevent wasted spawns and loops', () => {
  const badNode = precheckShellExecuteInput({ command: 'node', args: ['-NoProfile', '-Command', 'Get-Date'] });
  assert.equal(badNode.ok, false);
  assert.equal(badNode.nextAction, 'FIX_COMMAND_FLAG_MISMATCH');
  assert.match(badNode.message, /powershell/i);

  const badRustc = precheckShellExecuteInput({ command: 'rustc', args: ['target', 'list', '--installed'] });
  assert.equal(badRustc.ok, false);
  assert.match(badRustc.message, /rustup/i);

  assert.equal(precheckShellExecuteInput({ command: 'powershell', args: ['-NoProfile', '-Command', 'Get-Date'] }).ok, true);
  assert.equal(precheckShellExecuteInput({ command: 'node', args: ['script.mjs', '-Command', 'foo'] }).ok, true);

  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', 'Get-Process cargo,rustc -ErrorAction SilentlyContinue'],
    exitCode: 1,
    stderr: ''
  }), true);
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'powershell',
    args: ['-NoProfile', '-Command', 'Stop-Process -Name cargo -ErrorAction SilentlyContinue'],
    exitCode: 1,
    stderr: ''
  }), false);
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'where',
    args: ['nonexistent-bin'],
    exitCode: 1,
    stderr: 'INFO: Could not find files for the given pattern(s).'
  }), true);
  assert.equal(isSearchCommandNoMatch({
    toolName: 'shell.execute',
    command: 'which',
    args: ['nonexistent-bin'],
    exitCode: 1,
    stderr: ''
  }), true);

  const tracker = createCliFailureTracker();
  const failing = { command: 'npm', args: ['run', 'build:app'], cwd: 'desktop', exitCode: 1, stderr: 'opaque build error' };
  assert.equal(tracker.observeFailure(failing), null);
  const second = tracker.observeFailure(failing);
  assert.equal(second?.category, 'IDENTICAL_COMMAND_REPEATED_FAILURE');
  assert.equal(second?.circuitBroken, false);
  const third = tracker.observeFailure(failing);
  assert.equal(third?.circuitBroken, true);
  tracker.notifyMutation();
  assert.equal(tracker.observeFailure(failing), null);
});

test('model-openai trims streamed header whitespace and normalizes non-truncated empty args to {}', async (t) => {
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end([
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":" call_1 ","type":"function","function":{"name":" repo__overview ","arguments":""}}]},"finish_reason":"tool_calls"}]}',
      '',
      'data: [DONE]',
      ''
    ].join('\n'));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  await listenOnFetchablePort(server);

  const root = new Context();
  process.env.DDA_TEST_STREAM_QUIRK_KEY = 'local-test';
  t.after(async () => {
    await root.fiber.dispose();
    delete process.env.DDA_TEST_STREAM_QUIRK_KEY;
  });
  await root.plugin(createOpenAICompatiblePlugin({
    protocol: 'chat-completions',
    endpoint: `http://127.0.0.1:${server.address().port}/chat/completions`,
    apiKeyEnv: 'DDA_TEST_STREAM_QUIRK_KEY',
    transportRetryDelayMs: 1
  }));
  const chunks = [];
  for await (const chunk of root.modelProvider.stream({ messages: [{ role: 'user', content: 'hi' }] })) {
    chunks.push(chunk);
  }
  const toolCall = chunks.find((c) => c.type === 'tool-call');
  assert.equal(toolCall?.id, 'call_1');
  assert.equal(toolCall?.name, 'repo.overview');
  assert.equal(toolCall?.arguments, '{}');
});

test('repairMalformedToolJson extracts prose-prefixed single fenced JSON and stays fail-closed on truncated JSON', () => {
  const embedded = repairMalformedToolJson('Here is the payload:\n```json\n{"path":"a.txt","ok":true}\n```\nDone.');
  assert.deepEqual(embedded, { path: 'a.txt', ok: true });
  assert.equal(repairMalformedToolJson('Note {"other":1}\n```json\n{"path":"a.txt"}\n```'), null);
  assert.equal(repairMalformedToolJson('```json\n{"path":"a.txt"\n```'), null);
  assert.equal(repairMalformedToolJson(''), null);
});

test('schema failure guidance attaches valid keys and minimal example across ToolRegistry, task.plan, and task-runner without leaking secrets', async (t) => {
  const registry = new ToolRegistry({ allowSideEffects: false });
  registry.register({
    name: 'sample.create',
    description: 'sample create',
    readOnly: true,
    inputSchema: {
      type: 'object',
      required: ['name'],
      additionalProperties: false,
      properties: {
        name: { type: 'string' },
        note: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 10 },
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id'],
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              extraOpt: { type: 'string' }
            }
          }
        }
      }
    },
    handler: async () => ({ ok: true })
  });

  await assert.rejects(
    registry.invoke('sample.create', { name: 'secret-token-xyz', unknownKey: 'secret-val' }),
    (err) => {
      assert.equal(err?.code, 'TOOL_INVALID_INPUT');
      assert.deepEqual(err?.details?.requiredKeys, ['name']);
      assert.deepEqual(err?.details?.allowedKeys, ['name', 'note', 'limit', 'items']);
      assert.deepEqual(err?.details?.minimalExample, { name: '<string>' });
      assert.doesNotMatch(JSON.stringify(err?.details), /secret-token-xyz|secret-val/);
      return true;
    }
  );

  const planErr = applyCodingPlanUpdate({ steps: [{ title: '', status: 'invalid' }] });
  assert.equal(planErr.ok, false);
  assert.equal(planErr.errorCode, 'INVALID_PLAN_STEPS');
  assert.equal(planErr.nextAction, 'FIX_ARGS');
  assert.deepEqual(planErr.requiredKeys, ['steps']);
  assert.deepEqual(planErr.allowedKeys, ['steps', 'explanation', 'focus', 'verification', 'replanIf']);
  assert.deepEqual(planErr.stepAllowedKeys, ['title', 'status', 'files']);
  assert.deepEqual(planErr.minimalExample, { steps: [{ title: '<step>', status: 'in_progress' }] });

  const zoneGuidance = buildToolInputSchemaGuidance(
    'presentation.build',
    {
      type: 'object',
      required: ['path', 'deck'],
      additionalProperties: false,
      properties: {
        path: { type: 'string' },
        deck: {
          type: 'object',
          required: ['title', 'slides'],
          additionalProperties: false,
          properties: {
            title: { type: 'string' },
            slides: {
              type: 'array',
              items: {
                type: 'object',
                required: ['title'],
                additionalProperties: false,
                properties: {
                  title: { type: 'string' },
                  zones: {
                    type: 'array',
                    items: {
                      type: 'object',
                      additionalProperties: false,
                      properties: {
                        id: { type: 'string' },
                        kind: { type: 'string' },
                        row: { type: 'integer' },
                        col: { type: 'integer' },
                        colSpan: { type: 'integer' },
                        rowSpan: { type: 'integer' },
                        title: { type: 'string' },
                        stages: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' } } } },
                        extraUnused: { type: 'string' }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    },
    'slides[0].zones[0].stages requires at least 2 stages',
    undefined,
    { path: 'demo.pptx', deck: { title: 'Demo', slides: [{ title: 'S1', zones: [{ kind: 'topology', extraUnused: 'x' }] }] } }
  );
  assert.equal(zoneGuidance.targetPath, 'input.deck.slides[0].zones[0]');
  assert.deepEqual(zoneGuidance.minimalExample, { kind: '<string>', title: '<string>', stages: [{ title: '<string>' }] });

  // End-to-end task-runner check for invalid JSON arguments attaching allowedKeys + minimalExample
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  const seenToolResults = [];
  let turn = 0;
  await root.plugin(cordisPlugin((c) => c.provide('modelProvider', {
    provider: 'fixture',
    protocol: 'responses',
    model: 'fixture-schema',
    async *stream(request) {
      turn += 1;
      if (turn === 1) {
        yield { type: 'tool-call', id: 'bad-json', name: 'sample.create', arguments: '{not-valid' };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        const last = request.messages.at(-1);
        const text = last?.content?.[0]?.content?.[0]?.text ?? last?.content?.find?.((b) => b.type === 'text')?.text;
        if (text) seenToolResults.push(JSON.parse(text));
        yield { type: 'text-delta', text: 'ok' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'schema-guidance-json-fixture'));
  await root.plugin(taskRunnerPlugin);
  await root.taskRunner.run({ prompt: 'Create sample', workspace: { root: process.cwd(), entries: [] }, maxToolRounds: 3 });
  assert.equal(seenToolResults[0]?.errorCode, 'TOOL_CALL_ARGUMENTS_INVALID_JSON');
  assert.deepEqual(seenToolResults[0]?.requiredKeys, ['name']);
  assert.deepEqual(seenToolResults[0]?.allowedKeys, ['name', 'note', 'limit', 'items']);
  assert.deepEqual(seenToolResults[0]?.minimalExample, { name: '<string>' });
});

test('composite zone patch matches default zone-1, respects topology zones alias, and maps missing zoneId to PRESENTATION_ZONE_NOT_FOUND', () => {
  const compositeWithoutId = {
    layout: 'composite',
    title: 'Composite',
    zones: [
      {
        kind: 'topology',
        stages: [{ id: 's1', title: 'S1', nodes: [{ id: 'n1', label: '旧节点' }] }]
      }
    ]
  };
  const patchedDefault = applyDiagramPatchToSlide(
    compositeWithoutId,
    { zoneId: 'zone-1', updateNodes: [{ id: 'n1', label: '新节点' }] },
    'ops[0] (patch_diagram)'
  );
  assert.equal(patchedDefault.zones[0].stages[0].nodes[0].label, '新节点');

  const topologyWithZonesAlias = {
    layout: 'topology',
    title: 'Topo Alias',
    zones: [{ id: 's1', title: '阶段1', nodes: [{ id: 'a1', label: '旧服务' }] }]
  };
  const patchedAlias = applyDiagramPatchToSlide(
    topologyWithZonesAlias,
    { updateNodes: [{ id: 'a1', label: '新服务' }] },
    'ops[0] (patch_diagram)'
  );
  assert.equal(patchedAlias.zones[0].nodes[0].label, '新服务');

  assert.throws(
    () => applyDiagramPatchToSlide(compositeWithoutId, { zoneId: 'missing-zone' }, 'ops[0] (patch_diagram)'),
    (err) => err?.code === 'PRESENTATION_ZONE_NOT_FOUND' && /available zones:\s*zone-1:topology/.test(err.message)
  );
  assert.equal(classifyToolFailure({ errorCode: 'PRESENTATION_ZONE_NOT_FOUND' }), TOOL_OUTCOME_CLASSES.EXPECTED_MISS);
  assert.equal(classifyToolFailure({ errorCode: 'PRESENTATION_PATCH_INVALID' }), TOOL_OUTCOME_CLASSES.EXPECTED_MISS);
  assert.equal(classifyToolFailure({ errorCode: 'DIAGRAM_PATCH_INVALID' }), TOOL_OUTCOME_CLASSES.EXPECTED_MISS);
  assert.equal(classifyToolFailure({ errorCode: 'DRAMA_PATCH_INVALID' }), TOOL_OUTCOME_CLASSES.EXPECTED_MISS);
  assert.equal(isRecoverableToolError('PRESENTATION_ZONE_NOT_FOUND'), true);
  assert.equal(isRecoverableToolError('SCHEDULE_TIMEZONE_INVALID'), true);
  assert.equal(
    classifyFailureTaxonomy({ tool: 'presentation.patch', errorCode: 'PRESENTATION_ZONE_NOT_FOUND' }).taxonomy,
    FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR
  );
  assert.equal(
    classifyFailureTaxonomy({ tool: 'schedule.create', errorCode: 'SCHEDULE_TIMEZONE_INVALID' }).taxonomy,
    FAILURE_TAXONOMY.TOOL_SCHEMA_OR_ARG_ERROR
  );
});

test('PPT skill, Huawei style, deep-thinking, and deferred presentation tool group narrow out code/meta/cloud false positives', () => {
  const negativePrompts = [
    '收窄ppt技能触发',
    '修复 presentation-tools.mjs 的 pptx 错误码并补单测',
    '排查华为云连接超时',
    '把鸿蒙端按钮改成华为风格',
    '使用 drama.build 生成短剧交互母版',
    '问题定位：「华为汇报PPT」 — 请使用问题定位子Agent（diagnostics.diagnose_task）对指定任务做本机错误根因定位'
  ];
  for (const prompt of negativePrompts) {
    assert.equal(isPresentationAuthoringPrompt(prompt), false, `should not trigger presentation-authoring: ${prompt}`);
    assert.equal(isHuaweiPresentationPrompt(prompt), false, `should not trigger huawei-presentation-style: ${prompt}`);
    const resolved = resolveRoleWorkflows({ manifests: [presentationPluginManifest()], prompt });
    assert.equal(resolved.executor?.refs?.includes('presentation-workflows:presentation-authoring') ?? false, false, prompt);
    assert.equal(resolved.executor?.refs?.includes('presentation-workflows:huawei-presentation-style') ?? false, false, prompt);
    assert.equal(classifyDeepThinkingTask({ prompt }).isPresentation, false, `should not trigger DEEP_PRESENTATION_AUTHORING: ${prompt}`);
  }

  for (const positive of [
    '写一个介绍dda的ppt',
    '帮我梳理一份介绍 dda 的 PPT 大纲（只输出文字方案，暂不生成文件）',
    '修改 docs/dda-project-intro.pptx 的第 3 页',
    '按华为风格写一个介绍dda的ppt'
  ]) {
    assert.equal(isPresentationAuthoringPrompt(positive), true, `should trigger presentation-authoring: ${positive}`);
  }
  assert.equal(isHuaweiPresentationPrompt('按华为风格写一个介绍dda的ppt'), true);

  const dummyTools = [
    ...Array.from({ length: 10 }, (_, i) => ({ name: `workspace.dummy_${i}` })),
    { name: 'presentation.build' },
    { name: 'presentation.patch' }
  ];
  for (const nonDeckPrompt of [
    'Optimize the sliding window pruning logic',
    '修复 presentation-tools.mjs 的 pptx 错误码并补单测',
    '问题定位：「华为汇报PPT」 — 请使用问题定位子Agent（diagnostics.diagnose_task）'
  ]) {
    const selected = selectDeferredToolGroups({ allTools: dummyTools, prompt: nonDeckPrompt });
    assert.equal(selected.deferredGroups.has('presentation'), true, `expected presentation group deferred for: ${nonDeckPrompt}`);
  }
});

test('drama schema validation reports length/type, keeps nested targetPath/requiredKeys clean, and documents prop object shape upfront', async () => {
  let leaseCalls = 0;
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerDramaTools(registry, {
    monitor: { canonicalPath: async (p) => ({ path: p, absolutePath: p, exists: false }) },
    leaseProvider: async () => {
      leaseCalls += 1;
      return { id: 'unexpected-lease' };
    }
  });

  const defs = new Map(registry.list({ includeHidden: true }).map((t) => [t.name, t]));
  const dramaBuildDef = defs.get('drama.build');
  const dramaPlanDef = defs.get('drama.plan_script');
  assert.match(dramaBuildDef.promptSchema.properties.spec.description, /prop\?: \{ kind/);

  const planArgs = { title: '介绍DDA', acts: [{ title: '开场', visualAction: 'A'.repeat(187) }] };
  await assert.rejects(
    registry.invoke('drama.plan_script', planArgs),
    (err) => {
      assert.equal(err?.code, 'TOOL_INVALID_INPUT');
      assert.match(err.message, /input\.acts\[0\]\.visualAction is longer than 160 \(length 187\)/);
      const guidance = buildToolInputSchemaGuidance('drama.plan_script', dramaPlanDef.inputSchema, err.message, err.details?.path, planArgs);
      assert.equal(guidance.targetPath, 'input.acts[0].visualAction');
      assert.deepEqual(guidance.requiredKeys, []);
      assert.deepEqual(guidance.allowedKeys, []);
      assert.match(guidance.hint, /maxLength 160/);
      return true;
    }
  );

  const buildArgs = {
    path: 'docs/artifacts/demo.mp4',
    spec: { title: '介绍DDA', scenes: [{ title: '开场', prop: 'xxx', beats: [{ text: '台词' }] }] }
  };
  await assert.rejects(
    registry.invoke('drama.build', buildArgs),
    (err) => {
      assert.equal(err?.code, 'TOOL_INVALID_INPUT');
      assert.match(err.message, /input\.spec\.scenes\[0\]\.prop must be object \(received string\)/);
      const guidance = buildToolInputSchemaGuidance('drama.build', dramaBuildDef.inputSchema, err.message, err.details?.path, buildArgs);
      assert.equal(guidance.targetPath, 'input.spec.scenes[0].prop');
      assert.deepEqual(guidance.requiredKeys, []);
      assert.deepEqual(guidance.minimalExample, { kind: 'terminal', title: '<string>' });
      return true;
    }
  );

  assert.equal(leaseCalls, 0);
});
