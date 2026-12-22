import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverProjectBuildCommand, resolveWorkspaceClaimPolicy } from '../src/host/task-workspace-wiring.mjs';
import { isFreshCreationPrompt, requestedDeliverables } from '../src/deliverable-verifier.mjs';
import { requestedBuildTestItems } from '../src/decision/build-test-verification.mjs';
import {
  WORKSPACE_ISOLATION_PRIMARY,
  WORKSPACE_ISOLATION_WORKTREE
} from '../src/decision/bounded-judgments.mjs';
import {
  BUILD_EXECUTION_GUIDANCE,
  PROACTIVE_SUBAGENT_INSTRUCTION
} from '../src/access-mode-instructions.mjs';

test('pure build/exe tasks stay on primary workspace without spawning an isolated worktree', async () => {
  const policy = await resolveWorkspaceClaimPolicy({
    prompt: '编译exe',
    requiresBuildTestExecution: true,
    executableBuildRequest: true,
    requiresWorkspaceMutation: false,
    requiresDeliverableCreation: false
  });
  assert.equal(policy.strategy, WORKSPACE_ISOLATION_PRIMARY);
  assert.equal(policy.preferPrimary, true);
  assert.equal(policy.readOnly, false);
  assert.equal(policy.reasonCode, 'BUILD_OR_TEST_NO_PARALLEL_BENEFIT');
});

test('decision model evaluates parallel worktree benefit and skips isolation when no clear benefit exists', async () => {
  const seenRequests = [];
  const decisionEngine = {
    enabled: true,
    async selectCandidates(request) {
      seenRequests.push(request);
      return {
        source: 'jev',
        selectedCandidateId: WORKSPACE_ISOLATION_PRIMARY
      };
    }
  };

  const policy = await resolveWorkspaceClaimPolicy({
    prompt: '改一下版本号然后编译 Windows 安装包',
    requiresWorkspaceMutation: true,
    requiresBuildTestExecution: true,
    requestedWorkspace: 'C:\\Users\\User\\hmCodex-local',
    decisionEngine
  });

  assert.equal(seenRequests.length, 1);
  assert.equal(seenRequests[0].state.action.kind, 'SELECT_WORKSPACE_ISOLATION');
  assert.deepEqual(
    seenRequests[0].candidates.map((c) => c.candidateId),
    [WORKSPACE_ISOLATION_WORKTREE, WORKSPACE_ISOLATION_PRIMARY]
  );
  assert.equal(policy.strategy, WORKSPACE_ISOLATION_PRIMARY);
  assert.equal(policy.preferPrimary, true);
  assert.equal(policy.source, 'jev');
  assert.equal(policy.reasonCode, 'MODEL_JUDGED_NO_PARALLEL_BENEFIT');
});

test('decision model can choose isolated-worktree when parallel editing is genuinely beneficial', async () => {
  const decisionEngine = {
    enabled: true,
    async selectCandidates() {
      return {
        source: 'jev',
        selectedCandidateId: WORKSPACE_ISOLATION_WORKTREE
      };
    }
  };

  const policy = await resolveWorkspaceClaimPolicy({
    prompt: '重构三个独立模块并补齐单元测试',
    requiresWorkspaceMutation: true,
    decisionEngine
  });

  assert.equal(policy.strategy, WORKSPACE_ISOLATION_WORKTREE);
  assert.equal(policy.preferPrimary, false);
  assert.equal(policy.source, 'jev');
  assert.equal(policy.reasonCode, 'PARALLEL_WORKTREE_BENEFICIAL');
});

test('decision model failure falls back cleanly to primary-workspace for build tasks', async () => {
  const decisionEngine = {
    enabled: true,
    async selectCandidates() {
      throw new Error('decision model timeout');
    }
  };

  const policy = await resolveWorkspaceClaimPolicy({
    prompt: '编译exe',
    requiresBuildTestExecution: true,
    executableBuildRequest: true,
    decisionEngine
  });

  assert.equal(policy.strategy, WORKSPACE_ISOLATION_PRIMARY);
  assert.equal(policy.preferPrimary, true);
  assert.equal(policy.source, 'rule');
});

test('read-only and git commit tasks stay on primary without calling decisionEngine', async () => {
  let called = 0;
  const decisionEngine = {
    enabled: true,
    async selectCandidates() {
      called += 1;
      return { source: 'jev', selectedCandidateId: WORKSPACE_ISOLATION_WORKTREE };
    }
  };

  const readOnlyPolicy = await resolveWorkspaceClaimPolicy({
    prompt: '解释一下 runtime 目录结构',
    decisionEngine
  });
  assert.equal(readOnlyPolicy.preferPrimary, true);
  assert.equal(readOnlyPolicy.readOnly, true);

  const gitPolicy = await resolveWorkspaceClaimPolicy({
    prompt: '提交并推送代码',
    decisionEngine
  });
  assert.equal(gitPolicy.preferPrimary, true);
  assert.equal(gitPolicy.readOnly, false);
  assert.equal(called, 0);
});

test('installer generation prompts stay on primary workspace and discover dda.installerBuildScript', async () => {
  for (const prompt of ['生成windows安装包', '重新生成 Windows 安装包', '打包windows安装包', 'Generate a Windows installer']) {
    const bt = requestedBuildTestItems(prompt, []);
    const requiresDeliverableCreation = requestedDeliverables(prompt).length > 0 || isFreshCreationPrompt(prompt);
    assert.equal(bt.build, true, prompt);
    assert.equal(bt.installer, true, prompt);
    assert.equal(requiresDeliverableCreation, false, `must not treat build/installer prompt as generic deliverable creation: ${prompt}`);
    const policy = await resolveWorkspaceClaimPolicy({
      prompt,
      requiresBuildTestExecution: bt.build || bt.test,
      executableBuildRequest: true,
      requiresWorkspaceMutation: false,
      requiresDeliverableCreation
    });
    assert.equal(policy.strategy, WORKSPACE_ISOLATION_PRIMARY, prompt);
    assert.equal(policy.preferPrimary, true, prompt);
    assert.equal(policy.reasonCode, 'BUILD_OR_TEST_NO_PARALLEL_BENEFIT', prompt);
  }

  const fakeWorkspace = {
    async checkPathScope() { return 'IN_WORKSPACE'; },
    async read() {
      return {
        content: JSON.stringify({
          dda: {
            executableBuildScript: 'build:windows:full-local',
            installerBuildScript: 'build:windows:installer'
          },
          scripts: {
            'build:windows:full-local': 'node scripts/build-full-local.mjs',
            'build:windows:installer': 'node scripts/build-full-local.mjs --bundles nsis'
          }
        })
      };
    }
  };
  const fakeSnapshot = { entries: [{ path: 'desktop/package.json' }] };
  const exeCmd = await discoverProjectBuildCommand({ workspace: fakeWorkspace, snapshot: fakeSnapshot, installer: false });
  assert.deepEqual(exeCmd, { command: 'npm', args: ['run', 'build:windows:full-local'], cwd: 'desktop', timeoutMs: 1200000 });
  const installerCmd = await discoverProjectBuildCommand({ workspace: fakeWorkspace, snapshot: fakeSnapshot, installer: true });
  assert.deepEqual(installerCmd, { command: 'npm', args: ['run', 'build:windows:installer'], cwd: 'desktop', timeoutMs: 1200000 });
});

test('fast executable build discovery prefers dda.fastExecutableBuildScript with fallback', async () => {
  const fakeSnapshot = { entries: [{ path: 'desktop/package.json' }] };
  const withFastWorkspace = {
    async checkPathScope() { return 'IN_WORKSPACE'; },
    async read() {
      return {
        content: JSON.stringify({
          dda: {
            executableBuildScript: 'build:windows:full-local',
            fastExecutableBuildScript: 'build:windows:full-local:fast',
            installerBuildScript: 'build:windows:installer'
          },
          scripts: {
            'build:windows:full-local': 'node scripts/build-full-local.mjs',
            'build:windows:full-local:fast': 'node scripts/build-full-local.mjs --fast',
            'build:windows:installer': 'node scripts/build-full-local.mjs --bundles nsis'
          }
        })
      };
    }
  };
  const fastCmd = await discoverProjectBuildCommand({ workspace: withFastWorkspace, snapshot: fakeSnapshot, fast: true });
  assert.deepEqual(fastCmd, { command: 'npm', args: ['run', 'build:windows:full-local:fast'], cwd: 'desktop', timeoutMs: 1200000 });

  const fallbackWorkspace = {
    async checkPathScope() { return 'IN_WORKSPACE'; },
    async read() {
      return {
        content: JSON.stringify({
          dda: { executableBuildScript: 'build:windows:full-local' },
          scripts: { 'build:windows:full-local': 'node scripts/build-full-local.mjs' }
        })
      };
    }
  };
  const fallbackCmd = await discoverProjectBuildCommand({ workspace: fallbackWorkspace, snapshot: fakeSnapshot, fast: true });
  assert.deepEqual(fallbackCmd, { command: 'npm', args: ['run', 'build:windows:full-local'], cwd: 'desktop', timeoutMs: 1200000 });
});

test('subagent and build instructions require evaluating parallel benefit and avoiding parallel builds', () => {
  assert.match(PROACTIVE_SUBAGENT_INSTRUCTION, /no clear benefit, do NOT parallelize/iu);
  assert.match(PROACTIVE_SUBAGENT_INSTRUCTION, /compilation, build, bundling, packaging/iu);
  assert.match(BUILD_EXECUTION_GUIDANCE, /Do not split compilation, bundling, or packaging builds across parallel subagents or isolated worktrees/iu);
});
