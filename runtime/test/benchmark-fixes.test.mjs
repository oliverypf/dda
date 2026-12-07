import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { createAccessModeReader } from '../src/computer-access.mjs';
import { createExplicitLeaseProvider } from '../src/controlled-tools.mjs';
import { RuntimeSafetyMonitor, CAPABILITIES, EXECUTION_MODES } from '../src/runtime-safety-monitor.mjs';
import { validateTaskPrompt, MAX_TASK_PROMPT_CHARS } from '../src/task-harness.mjs';
import { ToolRegistry, toolRegistryPlugin, registerReadonlyWorkspaceTools } from '../src/tool-registry.mjs';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';

test('createAccessModeReader enforces explicit CONTROLLED and CLI default isolation over persisted FULL_ACCESS', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-access-isolation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const policyFile = join(root, 'computer-access.json');
  await writeFile(policyFile, JSON.stringify({
    version: 1, scope: 'USER_FILESYSTEM', mode: 'FULL_ACCESS', updatedAtMs: Date.now()
  }));

  // Explicit CONTROLLED always narrows to REQUIRE_APPROVAL
  const explicitControlled = createAccessModeReader({ explicitMode: 'CONTROLLED', env: {}, policyPath: policyFile });
  assert.equal(await explicitControlled(), 'REQUIRE_APPROVAL');

  // CLI hosts fail closed to REQUIRE_APPROVAL by default even when desktop granted FULL_ACCESS
  for (const platform of ['windows-cli', 'linux-cli', 'harmonyos-cli']) {
    const cliDefault = createAccessModeReader({ explicitMode: '', env: { DDA_PLATFORM: platform }, policyPath: policyFile });
    assert.equal(await cliDefault(), 'REQUIRE_APPROVAL', `CLI ${platform} must not inherit desktop FULL_ACCESS`);

    // Explicit opt-in FULL_ACCESS succeeds only when persisted grant exists
    const cliOptIn = createAccessModeReader({ explicitMode: 'FULL_ACCESS', env: { DDA_PLATFORM: platform }, policyPath: policyFile });
    assert.equal(await cliOptIn(), 'FULL_ACCESS');

    // Explicit opt-in FULL_ACCESS without persisted grant still fails closed
    const cliNoGrant = createAccessModeReader({ explicitMode: 'FULL_ACCESS', env: { DDA_PLATFORM: platform }, policyPath: join(root, 'missing.json') });
    assert.equal(await cliNoGrant(), 'REQUIRE_APPROVAL');
  }

  // Non-CLI desktop/runtime default continues reading persisted policy
  const desktopReader = createAccessModeReader({ explicitMode: '', env: { DDA_PLATFORM: 'windows-desktop' }, policyPath: policyFile });
  assert.equal(await desktopReader(), 'FULL_ACCESS');
});

test('createExplicitLeaseProvider with strictCommands blocks unapproved executables before approval', async (t) => {
  const ws = await mkdtemp(join(tmpdir(), 'dda-strict-cmd-'));
  t.after(() => rm(ws, { recursive: true, force: true }));
  const monitor = new RuntimeSafetyMonitor({
    workspaceRoot: ws,
    mode: EXECUTION_MODES.CONTROLLED,
    releaseChannel: 'WINDOWS_PHASE1_5_CONTROLLED'
  });
  let approvalCalls = 0;
  const provider = createExplicitLeaseProvider({
    monitor,
    capabilities: [CAPABILITIES.SHELL],
    commands: ['node'],
    strictCommands: true,
    requestApproval: async () => {
      approvalCalls += 1;
      return { approved: true };
    }
  });
  await assert.rejects(
    () => provider({ capability: CAPABILITIES.SHELL, request: { command: 'python', args: ['-c', 'print(1)'], cwd: '.' } }),
    (err) => err?.code === 'SAFETY_COMMAND_NOT_ALLOWED'
  );
  assert.equal(approvalCalls, 0, 'strictCommands must reject before requesting approval');
});

test('validateTaskPrompt supports long GitHub issue prompts up to 128KB and respects DDA_MAX_PROMPT_CHARS', () => {
  assert.ok(MAX_TASK_PROMPT_CHARS >= 128 * 1024);
  const issuePrompt = 'x'.repeat(25_222);
  assert.equal(validateTaskPrompt(issuePrompt).length, 25_222);
  assert.throws(() => validateTaskPrompt('x'.repeat(256 * 1024)), /TASK_PROMPT_TOO_LONG:/);
  assert.throws(() => validateTaskPrompt('x'.repeat(101), 100), /TASK_PROMPT_TOO_LONG:101:100/);
});

test('task-runner emits exploration convergence nudge after 5 pure read-only rounds in a repair task', async (t) => {
  const ws = await mkdtemp(join(tmpdir(), 'dda-explore-nudge-'));
  t.after(() => rm(ws, { recursive: true, force: true }));
  for (let i = 1; i <= 6; i += 1) {
    await writeFile(join(ws, `f${i}.py`), `val = ${i}\n`);
  }
  const registry = new ToolRegistry({ allowSideEffects: true });
  registerReadonlyWorkspaceTools(registry, new ReadonlyWorkspace(ws));
  registry.register({
    name: 'file.patch',
    description: 'stub patch',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    readOnly: false,
    handler: async () => ({ ok: true })
  });

  const root = new Context();
  t.after(() => root.fiber.dispose());
  const events = [];
  const seenUserMessages = [];
  let round = 0;
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture', protocol: 'fixture', model: 'nudge-test',
    async *stream(request) {
      round += 1;
      for (const msg of request.messages ?? []) {
        const text = JSON.stringify(msg);
        if (text.includes('HOST_EXPLORATION_CONVERGENCE_HINT')) seenUserMessages.push(round);
      }
      if (round <= 5) {
        yield { type: 'tool-call', id: `r${round}`, name: 'workspace.read', arguments: JSON.stringify({ path: `f${round}.py` }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: 'Converged after hint.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'nudge-fixture'));
  await root.plugin(taskRunnerPlugin);

  const res = await root.taskRunner.run({
    prompt: 'You are solving a real GitHub issue. Implement a minimal, clean, general fix in the repository.',
    mode: 'CONTROLLED',
    workspace: { granted: true, root: ws, rootLabel: ws, snapshotDigest: `sha256:${'ab'.repeat(32)}`, entries: [], sections: [] },
    onEvent: (ev) => events.push(ev)
  });
  assert.equal(res.text, 'Converged after hint.');
  assert.ok(events.some((e) => e.kind === 'harness.exploration_convergence_nudge' && e.nudgeIndex === 1), 'must emit nudge event at round 5');
  assert.ok(seenUserMessages.includes(6), 'round 6 model request must see HOST_EXPLORATION_CONVERGENCE_HINT');
});
