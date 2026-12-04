import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { createReadonlyToolRegistry } from '../src/tool-registry.mjs';
import { READONLY_WORKSPACE_TOOLS } from '../src/decision/bounded-judgments.mjs';
import {
  READONLY_FAST_PATH_REASON,
  READONLY_FAST_PATH_TOOLS,
  readonlyFastPathDecision
} from '../src/decision/readonly-fast-path.mjs';
import {
  observedWorkspaceRead,
  proposedToolDecisionClaim,
  sourceCoverageEvidence
} from '../src/decision/evidence-claim.mjs';
import {
  architectureGroundingWorkflow,
  matchesWorkflowPrompt,
  resolveRoleWorkflows
} from '../src/role-workflows.mjs';
import { manifests } from '../src/host/session-environment.mjs';

const git = (cwd, args) => execFileSync(process.platform === 'win32' ? 'git.exe' : 'git', args, {
  cwd,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe']
});

test('workspace.git_log returns recent commits, file stats, dirty status, and hides sensitive paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-git-log-tool-'));
  await mkdir(join(root, 'src', 'host'), { recursive: true });
  await writeFile(join(root, 'README.md'), '# Demo\n', 'utf8');
  await writeFile(join(root, 'src', 'index.mjs'), 'export const a = 1;\nexport const b = 2;\n', 'utf8');

  git(root, ['init']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test User']);
  git(root, ['add', 'README.md', 'src/index.mjs']);
  git(root, ['commit', '-m', 'init: add readme and entrypoint']);

  await writeFile(join(root, 'src', 'host', 'dispatcher.mjs'), 'export function dispatch() { return true; }\n', 'utf8');
  git(root, ['add', 'src/host/dispatcher.mjs']);
  git(root, ['commit', '-m', 'refactor: split host dispatcher']);

  // Dirty tracked change + untracked secret file (.env must be filtered out)
  await writeFile(join(root, 'src', 'index.mjs'), 'export const a = 1;\nexport const b = 3;\n', 'utf8');
  await writeFile(join(root, '.env'), 'SECRET_KEY=must-never-appear\n', 'utf8');

  const workspace = new ReadonlyWorkspace(root);
  const registry = createReadonlyToolRegistry(workspace);
  const res = await registry.call('workspace.git_log', { limit: 5, includeStats: true, includeStatus: true });

  assert.equal(res.granted, true);
  assert.equal(res.path, '');
  assert.ok(res.head);
  assert.equal(res.commitCount, 2);
  assert.equal(res.commits[0].subject, 'refactor: split host dispatcher');
  assert.equal(res.commits[0].filesChanged, 1);
  assert.equal(res.commits[0].files[0].path, 'src/host/dispatcher.mjs');
  assert.equal(res.commits[1].subject, 'init: add readme and entrypoint');
  assert.equal(res.status.dirty, true);
  assert.ok(res.status.entries.some((entry) => entry.path === 'src/index.mjs'));
  assert.equal(res.status.entries.some((entry) => entry.path.includes('.env')), false);

  // Scoped path filter
  const scoped = await registry.call('workspace.git_log', { path: 'src/host', includeStatus: false });
  assert.equal(scoped.commitCount, 1);
  assert.equal(scoped.commits[0].subject, 'refactor: split host dispatcher');
  assert.equal(scoped.status, undefined);

  // Verified host read observation recognizes workspace.git_log
  const def = registry.list().find((tool) => tool.name === 'workspace.git_log');
  assert.deepEqual(observedWorkspaceRead('workspace.git_log', def, scoped), {
    path: 'src/host',
    scope: 'IN_WORKSPACE',
    readOnly: true
  });

  // Path traversal rejected
  await assert.rejects(() => registry.call('workspace.git_log', { path: '../outside' }), /WORKSPACE_(?:INVALID_PATH|OUTSIDE_ROOT)/);
});

test('workspace.git_log fails closed on non-git workspace', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-non-git-tool-'));
  await writeFile(join(root, 'README.md'), '# Plain dir\n', 'utf8');
  const workspace = new ReadonlyWorkspace(root);
  const registry = createReadonlyToolRegistry(workspace);
  await assert.rejects(() => registry.call('workspace.git_log', {}), /WORKSPACE_NOT_GIT_REPO/);
});

test('workspace.repo_overview summarizes module directories, omitted dirs, and exact batch line counts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-repo-overview-'));
  await mkdir(join(root, 'runtime', 'src', 'host'), { recursive: true });
  await mkdir(join(root, 'node_modules', 'pkg'), { recursive: true });
  await writeFile(join(root, 'README.md'), '# dda\nline2\n', 'utf8');
  await writeFile(join(root, 'runtime', 'src', 'index.mjs'), 'line1\nline2\nline3\n', 'utf8');
  await writeFile(join(root, 'runtime', 'src', 'host', 'dispatcher.mjs'), 'export const x = 1;\n', 'utf8');
  await writeFile(join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};\n', 'utf8');
  await writeFile(join(root, '.env'), 'SECRET=1\n', 'utf8');
  await writeFile(join(root, 'bin.dat'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0x02]));

  const workspace = new ReadonlyWorkspace(root);
  const registry = createReadonlyToolRegistry(workspace);
  const res = await registry.call('workspace.repo_overview', {
    maxDepth: 3,
    lineCountPaths: ['runtime/src/index.mjs', 'README.md', 'missing.mjs', 'bin.dat', '.env']
  });

  assert.equal(res.granted, true);
  assert.equal(res.path, '');
  assert.equal(res.totals.files, 4); // README.md, index.mjs, dispatcher.mjs, bin.dat (.env & node_modules excluded)
  assert.equal(res.totals.extensions['.mjs'], 2);
  assert.ok(res.omittedDirectories.includes('node_modules'));

  const runtimeSrc = res.directories.find((dir) => dir.path === 'runtime/src');
  assert.ok(runtimeSrc);
  assert.equal(runtimeSrc.directFiles, 1);
  assert.equal(runtimeSrc.directDirs, 1);
  assert.equal(runtimeSrc.totalFiles, 2);
  assert.ok(runtimeSrc.keyFiles.includes('index.mjs'));

  const byPath = Object.fromEntries(res.lineCounts.map((item) => [item.path, item]));
  assert.equal(byPath['runtime/src/index.mjs'].ok, true);
  assert.equal(byPath['runtime/src/index.mjs'].lineCount, 3);
  assert.match(byPath['runtime/src/index.mjs'].digest, /^sha256:/);
  assert.equal(byPath['README.md'].ok, true);
  assert.equal(byPath['README.md'].lineCount, 2);
  assert.equal(byPath['missing.mjs'].ok, false);
  assert.equal(byPath['bin.dat'].ok, false);
  assert.equal(byPath['bin.dat'].errorCode, 'WORKSPACE_BINARY_FILE');
  assert.equal(byPath['.env'].ok, false);
  assert.equal(byPath['.env'].errorCode, 'WORKSPACE_SENSITIVE_PATH');
});

test('readonly fast-path and READONLY_WORKSPACE_TOOLS guard workspace.git_log and workspace.repo_overview', () => {
  for (const name of ['workspace.git_log', 'workspace.repo_overview']) {
    assert.equal(READONLY_WORKSPACE_TOOLS.includes(name), true);
    assert.equal(READONLY_FAST_PATH_TOOLS.has(name), true);
  }

  const check = (name, request, allowOutsidePaths = false) => readonlyFastPathDecision({
    enabled: true,
    name,
    registered: true,
    toolReadOnly: true,
    request,
    proposedInputClaim: proposedToolDecisionClaim(name, request),
    allowOutsidePaths
  });

  assert.equal(check('workspace.git_log', { limit: 10, path: 'runtime/src' })?.reasonCode, READONLY_FAST_PATH_REASON);
  assert.equal(check('workspace.git_log', { path: '../outside' }), undefined);
  assert.equal(check('workspace.git_log', { path: 'C:/outside' }, true), undefined);

  assert.equal(
    check('workspace.repo_overview', { maxDepth: 2, lineCountPaths: ['runtime/src/index.mjs'] })?.reasonCode,
    READONLY_FAST_PATH_REASON
  );
  assert.equal(
    check('workspace.repo_overview', { maxDepth: 2, lineCountPaths: ['../secret.txt'] }),
    undefined
  );
});

test('sourceCoverageEvidence recognizes workspace.read_many and enforces source reads on architecture audits', () => {
  const prompt = '这个是最新的架构吗？请核对代码现状';
  const docsOnly = sourceCoverageEvidence({
    prompt,
    actions: [{ name: 'workspace.read', state: 'SUCCEEDED', path: 'docs/MONOLITH_EXTRACTION_STATUS.md' }]
  });
  assert.equal(docsOnly.required, true);
  assert.equal(docsOnly.complete, false);
  assert.equal(docsOnly.reasonCode, 'SOURCE_COVERAGE_INCOMPLETE');

  const batchSource = sourceCoverageEvidence({
    prompt,
    actions: [{
      name: 'workspace.read_many',
      state: 'SUCCEEDED',
      paths: ['README.md', 'runtime/src/index.mjs', 'packages/harness-core/src/harness-facade.mjs']
    }]
  });
  assert.equal(batchSource.required, true);
  assert.equal(batchSource.complete, true);
  assert.deepEqual(batchSource.observedPaths, [
    'runtime/src/index.mjs',
    'packages/harness-core/src/harness-facade.mjs'
  ]);
});

test('architecture-grounding workflow auto-matches architecture audits and composes cleanly with PPT workflow', () => {
  const terms = architectureGroundingWorkflow.workflow.matches;
  for (const positive of [
    '这个是最新的架构吗',
    '帮我核对当前代码现状和模块地图',
    'Perform an architecture audit of this repo'
  ]) {
    assert.equal(matchesWorkflowPrompt(positive, terms), true, positive);
  }
  for (const negative of [
    '修复登录按钮颜色',
    '检查 README.md 是否有拼写错误'
  ]) {
    assert.equal(matchesWorkflowPrompt(negative, terms), false, negative);
  }

  const builtinManifests = manifests();
  const toolNames = new Set([
    'workspace.list', 'workspace.read', 'workspace.read_many', 'workspace.grep', 'workspace.find',
    'workspace.inspect_binary', 'workspace.focus', 'workspace.git_log', 'workspace.repo_overview',
    'presentation.build', 'shell.execute', 'file.write', 'file.patch', 'file.diff', 'test.execute'
  ]);

  const auditOnly = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '这个是最新的架构吗',
    toolNames
  });
  assert.deepEqual(auditOnly.executor?.refs, ['architecture-workflows:architecture-grounding']);
  assert.match(auditOnly.executor.instructions, /workspace\.git_log/);
  assert.match(auditOnly.executor.instructions, /workspace\.repo_overview/);

  const combined = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '基于最新架构写一个介绍dda的ppt',
    toolNames
  });
  assert.deepEqual(combined.executor?.refs, [
    'architecture-workflows:architecture-grounding',
    'presentation-workflows:presentation-authoring'
  ]);
});
