import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import {
  CouncilStoreError,
  createUserCouncil,
  deleteUserCouncil,
  getUserCouncil,
  listUserCouncils,
  loadUserCouncilManifests,
  updateUserCouncil
} from '../src/council-store.mjs';
import { registerCouncilManagementTools } from '../src/council-tools.mjs';
import { createExpertCouncilCoordinator, registerCouncilTools } from '../src/expert-council.mjs';
import { createSubagentCoordinator } from '../src/subagent-runtime.mjs';
import { ReadonlyWorkspace, readonlyWorkspacePlugin } from '../src/plugins/workspace-readonly.mjs';
import { createToolRegistry, registerReadonlyWorkspaceTools, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { isCouncilManagementPrompt, resolveRoleWorkflows } from '../src/role-workflows.mjs';
import { dispatchHostCommand } from '../src/host/command-dispatcher.mjs';

const sampleExperts = [
  {
    name: '端侧红队专家',
    role: 'Device Red Team',
    lens: '查找权限绕过、意图劫持与敏感数据外泄路径。'
  },
  {
    name: '隐私合规专家',
    role: 'Privacy & Compliance Specialist',
    lens: '核对最小权限、审计留痕与合规红线。'
  }
];

test('council-store CRUD validates bounds, rejects reserved builtin IDs, and builds auto-trigger manifests', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-council-store-'));
  try {
    // Rejects reserved builtin preset IDs
    await assert.rejects(
      () => createUserCouncil(dir, {
        id: 'security',
        name: '冲突专家团',
        description: '不能覆盖内置 ID',
        experts: sampleExperts
      }),
      (err) => err instanceof CouncilStoreError && err.code === 'COUNCIL_ID_RESERVED'
    );

    // Rejects < 2 experts
    await assert.rejects(
      () => createUserCouncil(dir, {
        id: 'too-small',
        name: '单人组',
        description: '人数不足',
        experts: [sampleExperts[0]]
      }),
      (err) => err instanceof CouncilStoreError && err.code === 'COUNCIL_EXPERTS_INVALID'
    );

    // Create custom council
    const created = await createUserCouncil(dir, {
      id: 'harmony-sec',
      name: '鸿蒙安全专家团',
      description: '专注鸿蒙端云 Agent 安全边界评审',
      matches: ['鸿蒙安全评审', '星盾评审'],
      rounds: 2,
      modelDiversity: 'prefer_distinct',
      experts: sampleExperts
    });
    assert.equal(created.overwritten, false);
    assert.equal(created.council.id, 'harmony-sec');
    assert.equal(created.council.experts.length, 2);

    // Duplicate create without overwrite fails
    await assert.rejects(
      () => createUserCouncil(dir, {
        id: 'harmony-sec',
        name: '重复',
        description: '重复',
        experts: sampleExperts
      }),
      (err) => err instanceof CouncilStoreError && err.code === 'COUNCIL_ALREADY_EXISTS'
    );

    // Read & list
    const fetched = await getUserCouncil(dir, 'harmony-sec');
    assert.equal(fetched?.name, '鸿蒙安全专家团');
    assert.equal((await listUserCouncils(dir)).length, 1);

    // Auto-trigger workflow via keyword and explicit $id
    const userManifests = await loadUserCouncilManifests(dir);
    const toolNames = new Set(['council.convene', 'council.list']);
    const keywordHit = resolveRoleWorkflows({
      manifests: userManifests,
      prompt: '请做一次星盾评审，看看这个接口的权限隔离',
      toolNames
    });
    assert.deepEqual(keywordHit.executor?.refs, ['user-councils:harmony-sec']);
    assert.match(keywordHit.executor.instructions, /preset: "harmony-sec"/u);

    const mentionHit = resolveRoleWorkflows({
      manifests: userManifests,
      prompt: '$harmony-sec 评审一下新的沙箱设计',
      toolNames
    });
    assert.deepEqual(mentionHit.executor?.refs, ['user-councils:harmony-sec']);

    // Disable excludes from active manifests
    await updateUserCouncil(dir, 'harmony-sec', { enabled: false, rounds: 1 });
    assert.equal((await loadUserCouncilManifests(dir)).length, 0);
    assert.equal((await getUserCouncil(dir, 'harmony-sec'))?.rounds, 1);

    // Delete removes file cleanly
    const removed = await deleteUserCouncil(dir, 'harmony-sec');
    assert.equal(removed.deleted, true);
    assert.equal(await getUserCouncil(dir, 'harmony-sec'), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('isCouncilManagementPrompt detects council creation/management prompts accurately', () => {
  assert.equal(isCouncilManagementPrompt('帮我创建一个鸿蒙安全专家团'), true);
  assert.equal(isCouncilManagementPrompt('新建一个产品与法务评审团'), true);
  assert.equal(isCouncilManagementPrompt('删除之前的架构专家团'), true);
  assert.equal(isCouncilManagementPrompt('create an expert council for database tuning'), true);
  assert.equal(isCouncilManagementPrompt('读取 package.json 的版本号'), false);
});

test('governed council CRUD tools enforce write leases and custom saved councils can be convened by preset ID', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-council-tools-'));
  const councilsDir = join(dir, 'councils');
  const root = new Context();
  try {
    const workspace = new ReadonlyWorkspace(dir);
    const snapshot = await workspace.snapshot({ includeFileContents: false });
    const toolRegistry = createToolRegistry({ allowSideEffects: true });
    registerReadonlyWorkspaceTools(toolRegistry, workspace);

    let grantLease = false;
    const leases = [];
    registerCouncilManagementTools(toolRegistry, {
      councilsDir,
      leaseProvider: ({ capability, request }) => {
        if (!grantLease) return undefined;
        const lease = { leaseId: `lease-${leases.length + 1}`, capability, request };
        leases.push(lease);
        return lease;
      }
    });

    // Without lease, council.create fails closed
    await assert.rejects(
      () => toolRegistry.invoke('council.create', {
        id: 'mobile-sec',
        name: '移动端安全评审团',
        description: '聚焦移动端安全与隐私审查',
        rounds: 1,
        experts: sampleExperts
      }),
      /SAFETY_LEASE_REQUIRED/u
    );

    // With lease granted, create -> list -> get -> convene
    grantLease = true;
    const created = await toolRegistry.invoke('council.create', {
      id: 'mobile-sec',
      name: '移动端安全评审团',
      description: '聚焦移动端安全与隐私审查',
      rounds: 1,
      matches: ['移动端安全评审'],
      experts: sampleExperts
    });
    assert.equal(created.ok, true);
    assert.equal(created.council.id, 'mobile-sec');
    assert.equal(leases.length, 1);

    const listed = await toolRegistry.invoke('council.list', { source: 'all' });
    assert.equal(listed.ok, true);
    assert.equal(listed.counts.user, 1);
    assert.equal(listed.counts.builtin, 6);
    assert.ok(listed.councils.some((c) => c.id === 'mobile-sec' && c.source === 'user'));

    const got = await toolRegistry.invoke('council.get', { id: 'mobile-sec' });
    assert.equal(got.ok, true);
    assert.equal(got.council.name, '移动端安全评审团');

    // Now wire expert council coordinator with councilsDir and convene using preset="mobile-sec"
    const provider = {
      provider: 'test',
      model: 'test-model',
      async *stream({ cacheRole, messages }) {
        if (cacheRole === 'council') {
          yield {
            type: 'text-delta',
            text: JSON.stringify({
              outcome: 'CONSENSUS',
              confidence: 'HIGH',
              verdict: '移动端安全评审团一致建议增加权限边界校验。',
              consensusPoints: ['必须落实最小权限原则'],
              disagreements: [],
              risksAndBlindSpots: [],
              recommendedActions: ['补充边界单测'],
              verificationProbes: ['运行权限矩阵测试']
            })
          };
          yield { type: 'finish', finishReason: 'stop' };
          return;
        }
        const text = messages.map((m) => (Array.isArray(m.content) ? m.content.map((b) => b.text ?? '').join('') : '')).join('\n');
        yield { type: 'text-delta', text: text.includes('端侧红队专家') ? '红队独立意见' : '合规独立意见' };
        yield { type: 'finish', finishReason: 'stop' };
      }
    };
    const modelProviderPlugin = cordisPlugin((ctx) => ctx.provide('modelProvider', provider), 'test-mp');
    await root.plugin(readonlyWorkspacePlugin(workspace));
    await root.plugin(toolRegistryPlugin(toolRegistry));
    await root.plugin(modelProviderPlugin);
    await root.plugin(taskRunnerPlugin);

    const subagentCoordinator = createSubagentCoordinator({
      runId: 'run-custom-council',
      taskRunner: root.taskRunner,
      modelProvider: provider,
      parentWorkspace: workspace,
      parentWorkspaceSnapshot: snapshot,
      getWorkspaceRoot: () => dir,
      parentToolRegistry: toolRegistry
    });
    const councilCoordinator = createExpertCouncilCoordinator({
      runId: 'run-custom-council',
      subagentCoordinator,
      modelProvider: provider,
      councilsDir
    });
    registerCouncilTools(toolRegistry, councilCoordinator);

    const convened = await toolRegistry.invoke('council.convene', {
      preset: 'mobile-sec',
      topic: '评审新的端侧权限申请流程'
    });
    assert.equal(convened.ok, true);
    assert.equal(convened.preset, 'mobile-sec');
    assert.equal(convened.presetLabel, '移动端安全评审团');
    assert.equal(convened.roundsCompleted, 1);
    assert.equal(convened.experts.length, 2);
    assert.deepEqual(convened.experts.map((e) => e.name), ['端侧红队专家', '隐私合规专家']);

    // Unknown preset fails cleanly instead of silently falling back
    const missing = await toolRegistry.invoke('council.convene', {
      preset: 'nonexistent-council',
      topic: '测试不存在的预设'
    });
    assert.equal(missing.ok, false);
    assert.equal(missing.errorCode, 'COUNCIL_PRESET_NOT_FOUND');

    // Update & delete
    const updated = await toolRegistry.invoke('council.update', {
      id: 'mobile-sec',
      description: '更新后的描述'
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.council.description, '更新后的描述');

    const deleted = await toolRegistry.invoke('council.delete', { id: 'mobile-sec' });
    assert.equal(deleted.ok, true);
    assert.equal(deleted.deleted, true);

    await subagentCoordinator.cleanupOnRunExit();
  } finally {
    await root.fiber.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('dispatchHostCommand council subcommands round-trip (create/list/get/update/delete)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-council-cmd-'));
  try {
    const createRes = await dispatchHostCommand('council', {
      args: [
        'create',
        '--councils-dir', dir,
        '--council-id', 'db-review',
        '--name', '数据库架构专家团',
        '--description', '评审分库分表与事务一致性',
        '--rounds', '2',
        '--matches', '数据库评审,分库分表',
        '--experts', JSON.stringify(sampleExperts)
      ]
    });
    assert.equal(createRes.ok, true);
    assert.equal(createRes.council.id, 'db-review');

    const listRes = await dispatchHostCommand('council', {
      args: ['list', '--councils-dir', dir, '--source', 'user']
    });
    assert.equal(listRes.ok, true);
    assert.equal(listRes.councils.length, 1);

    const getRes = await dispatchHostCommand('council', {
      args: ['get', '--councils-dir', dir, '--council-id', 'db-review']
    });
    assert.equal(getRes.ok, true);
    assert.equal(getRes.council.name, '数据库架构专家团');

    const updateRes = await dispatchHostCommand('council', {
      args: ['update', '--councils-dir', dir, '--council-id', 'db-review', '--rounds', '1']
    });
    assert.equal(updateRes.ok, true);
    assert.equal(updateRes.council.rounds, 1);

    const deleteRes = await dispatchHostCommand('council', {
      args: ['delete', '--councils-dir', dir, '--council-id', 'db-review']
    });
    assert.equal(deleteRes.ok, true);
    assert.equal(deleteRes.deleted, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
