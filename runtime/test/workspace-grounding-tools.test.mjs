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
  assert.equal(check('workspace.git_log', { since: '2026-01-01', until: '2026-12-31', includeSummary: true })?.reasonCode, READONLY_FAST_PATH_REASON);
  assert.equal(check('workspace.git_log', { since: '--exec=evil' }), undefined);
  assert.equal(check('workspace.git_log', { until: '2026/12/31' }), undefined);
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

test('workspace.git_log supports since/until date filters with annual summary and repo_overview discovers planningDocs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-annual-grounding-'));
  await mkdir(join(root, 'docs', 'adr'), { recursive: true });
  await mkdir(join(root, 'docs', 'artifacts'), { recursive: true });
  await mkdir(join(root, 'runtime', 'src'), { recursive: true });
  await writeFile(join(root, 'README.md'), '# Project\n', 'utf8');
  await writeFile(join(root, 'docs', 'ROADMAP.md'), '# Roadmap\n- [x] Ship runtime\n- [ ] Multi-region sync\n', 'utf8');
  await writeFile(join(root, 'docs', 'FEATURE_IMPLEMENTATION_GAPS_2026-11-21.md'), '# Gaps\n- Pending offline cache\n', 'utf8');
  await writeFile(join(root, 'docs', 'adr', '0001-core.md'), '# ADR 0001\n', 'utf8');
  await writeFile(join(root, 'docs', 'artifacts', 'old-plan.md'), '# Ignored artifact\n', 'utf8');
  await writeFile(join(root, 'runtime', 'src', 'engine.mjs'), 'export const v = 1;\n', 'utf8');

  const gitAt = (args, isoDate) => execFileSync(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: isoDate,
      GIT_COMMITTER_DATE: isoDate
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  git(root, ['init']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test User']);
  git(root, ['add', 'README.md']);
  gitAt(['commit', '-m', 'chore: 2025 initial bootstrap'], '2025-11-15T10:00:00+08:00');

  git(root, ['add', 'docs/ROADMAP.md', 'docs/adr/0001-core.md']);
  gitAt(['commit', '-m', 'docs: add 2026 roadmap and adr'], '2026-02-10T10:00:00+08:00');

  git(root, ['add', 'runtime/src/engine.mjs', 'docs/FEATURE_IMPLEMENTATION_GAPS_2026-11-21.md']);
  gitAt(['commit', '-m', 'feat(runtime): ship core engine and gap audit'], '2026-11-21T10:00:00+08:00');

  const workspace = new ReadonlyWorkspace(root);
  const registry = createReadonlyToolRegistry(workspace);

  const annual = await registry.call('workspace.git_log', {
    since: '2026-01-01',
    until: '2026-12-31',
    limit: 1,
    includeSummary: true,
    includeStatus: false
  });
  assert.equal(annual.granted, true);
  assert.equal(annual.since, '2026-01-01');
  assert.equal(annual.until, '2026-12-31');
  assert.equal(annual.commitCount, 1); // capped by limit=1
  assert.equal(annual.summary.totalCommits, 2); // full-year count across 2026!
  assert.equal(annual.summary.firstCommitDate, '2026-02-10');
  assert.equal(annual.summary.lastCommitDate, '2026-11-21');
  assert.deepEqual(annual.summary.byMonth, [
    { month: '2026-02', commits: 1 },
    { month: '2026-11', commits: 1 }
  ]);
  assert.ok(annual.summary.topAreas.some((entry) => entry.area === 'docs' && entry.commits === 2));
  assert.ok(annual.summary.topAreas.some((entry) => entry.area === 'runtime' && entry.commits === 1));

  // Invalid date format rejected fail-closed
  await assert.rejects(() => registry.call('workspace.git_log', { since: '--all' }), /TOOL_INVALID_INPUT|WORKSPACE_INVALID_GIT_DATE/);
  await assert.rejects(() => workspace.gitLog({ since: '--all' }), /WORKSPACE_INVALID_GIT_DATE/);

  // repo_overview discovers planning/gap/ADR docs while excluding docs/artifacts/*
  const overview = await registry.call('workspace.repo_overview', { maxDepth: 2 });
  assert.ok(Array.isArray(overview.planningDocs));
  assert.ok(overview.planningDocs.includes('docs/ROADMAP.md'));
  assert.ok(overview.planningDocs.includes('docs/FEATURE_IMPLEMENTATION_GAPS_2026-11-21.md'));
  assert.ok(overview.planningDocs.includes('docs/adr/0001-core.md'));
  assert.equal(overview.planningDocs.includes('docs/artifacts/old-plan.md'), false);
});
