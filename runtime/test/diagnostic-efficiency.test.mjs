import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { taskRunnerPlugin, normalizeWorkspacePathArg } from '../src/plugins/task-runner.mjs';
import { ToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { isReadOnlyGitAuditShellCommand } from '../src/decision/workspace-context.mjs';
import { resolveRoleWorkflows, devecoCliPluginManifest, isHarmonyOsDataOnlyDiagnosisPrompt } from '../src/role-workflows.mjs';
import { executorSystemInstruction, FULL_ACCESS_SYSTEM_INSTRUCTION } from '../src/access-mode-instructions.mjs';

test('normalizeWorkspacePathArg preserves and repairs over-escaped and under-escaped Windows UNC paths under FULL_ACCESS', () => {
  const root = 'C:\\Users\\User\\hmCodex-local';
  const existsFake = (p) => p === '\\\\HwFs\\文档\\com.example.hmcodex';

  const overEscaped = normalizeWorkspacePathArg('\\\\\\\\HwFs\\\\文档\\\\com.example.hmcodex', root, true, {
    platform: 'win32',
    existsSyncImpl: existsFake
  });
  assert.match(overEscaped, /^\\\\HwFs\\文档\\com\.example\.hmcodex$/u);

  const underEscaped = normalizeWorkspacePathArg('\\HwFs\\文档\\com.example.hmcodex', root, true, {
    platform: 'win32',
    existsSyncImpl: existsFake
  });
  assert.match(underEscaped, /^\\\\HwFs\\文档\\com\.example\.hmcodex$/u);

  // Under WORKSPACE mode (allowOutside = false), UNC paths remain forbidden
  assert.throws(
    () => normalizeWorkspacePathArg('\\\\\\\\HwFs\\\\文档\\\\com.example.hmcodex', root, false, { platform: 'win32', existsSyncImpl: existsFake }),
    /WORKSPACE_PATH_FORBIDDEN/u
  );
});

test('isReadOnlyGitAuditShellCommand identifies read-only node -e inspection scripts while rejecting mutating scripts', () => {
  assert.equal(
    isReadOnlyGitAuditShellCommand({
      command: 'node',
      args: ['-e', "const fs = require('fs'); console.log(fs.readdirSync('\\\\HwFs\\文档').length);"]
    }),
    true
  );
  assert.equal(
    isReadOnlyGitAuditShellCommand({
      command: 'node',
      args: ['-e', "const fs = require('fs'); fs.writeFileSync('a.txt', 'hi');"]
    }),
    false
  );
  assert.equal(
    isReadOnlyGitAuditShellCommand({
      command: 'node',
      args: ['-e', "require('child_process').execSync('git status')"]
    }),
    false
  );
  assert.equal(
    isReadOnlyGitAuditShellCommand({
      command: 'node',
      args: ['-e', "db.exec('DELETE FROM runs')"]
    }),
    false
  );
});

test('deveco-cli workflow is not injected for pure HarmonyOS execution-data diagnosis prompts', () => {
  const prompt = '\\\\HwFs\\文档\\com.example.hmcodex 这是鸿蒙版执行的数据，定位一下近期执行的问题';
  assert.equal(isHarmonyOsDataOnlyDiagnosisPrompt(prompt), true);
  const resolved = resolveRoleWorkflows({
    manifests: [devecoCliPluginManifest()],
    prompt
  });
  assert.equal(resolved.executor, undefined);

  // Genuine HarmonyOS CLI/docs/build prompts still match
  const resolvedDocs = resolveRoleWorkflows({
    manifests: [devecoCliPluginManifest()],
    prompt: '帮我查一下鸿蒙文档里的 List 组件用法'
  });
  assert.deepEqual(resolvedDocs.executor?.refs, ['deveco-workflows:deveco-cli']);
});

test('executorSystemInstruction trims unrelated domain clauses when prompt is provided while staying exact when omitted', () => {
  assert.equal(executorSystemInstruction('USER_FILESYSTEM'), FULL_ACCESS_SYSTEM_INSTRUCTION);
  const diagPrompt = '\\\\HwFs\\文档\\com.example.hmcodex 这是鸿蒙版执行的数据，定位一下近期执行的问题';
  const trimmed = executorSystemInstruction('USER_FILESYSTEM', { prompt: diagPrompt });
  assert.ok(trimmed.length < FULL_ACCESS_SYSTEM_INSTRUCTION.length - 2000, 'diagnostic prompt should omit unrelated UI/PPTX/bsk/devecocli blocks');
  assert.equal(trimmed.includes('getComputedStyle'), false);
  assert.equal(trimmed.includes('bsk-open-url.mjs'), false);
  assert.equal(trimmed.includes('devecocli'), false);

  const uiPrompt = '修复侧边栏字体样式和滚动布局错位问题';
  const withUi = executorSystemInstruction('USER_FILESYSTEM', { prompt: uiPrompt });
  assert.equal(withUi.includes('getComputedStyle'), true);
});

test('read-only diagnostic loop injects convergence nudges and concludes at budget', async () => {
  const prevFirst = process.env.DDA_READONLY_CONVERGENCE_NUDGE_ROUND;
  const prevMax = process.env.DDA_READONLY_CONVERGENCE_MAX_ROUNDS;
  process.env.DDA_READONLY_CONVERGENCE_NUDGE_ROUND = '3';
  process.env.DDA_READONLY_CONVERGENCE_MAX_ROUNDS = '8';

  const registry = new ToolRegistry();
  registry.register({
    name: 'workspace.list',
    description: 'List fixture.',
    readOnly: true,
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false },
    handler: ({ path = '' }) => ({ path, entries: [{ name: `file-${path}.json` }] })
  });

  let round = 0;
  const events = [];
  const root = new Context();
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(cordisPlugin((ctx) => {
    ctx.provide('modelProvider', {
      provider: 'fixture',
      protocol: 'fixture',
      model: 'diag-loop-model',
      async *stream({ tools }) {
        round += 1;
        if (!tools || tools.length === 0) {
          yield { type: 'text-delta', text: '最终诊断总结：已收敛输出。' };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        yield { type: 'tool-call', id: `diag-${round}`, name: 'workspace.list', arguments: JSON.stringify({ path: `dir-${round}` }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      }
    });
  }, 'diag-loop-provider'));
  await root.plugin(taskRunnerPlugin);

  try {
    const result = await root.taskRunner.run({
      prompt: '定位一下近期执行的问题',
      workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
      onEvent: (event) => events.push(event)
    });
    assert.match(result.text, /最终诊断总结|HOST_TASK_CONTEXT/u);
    assert.ok(events.some((e) => e.kind === 'harness.diagnostic_convergence_nudge' && e.nudgeIndex === 1));
    assert.ok(events.some((e) => e.kind === 'harness.diagnostic_convergence_conclude'));
    assert.ok(round <= 9, `expected loop to conclude around budget (8+1), got ${round}`);
  } finally {
    if (prevFirst === undefined) delete process.env.DDA_READONLY_CONVERGENCE_NUDGE_ROUND;
    else process.env.DDA_READONLY_CONVERGENCE_NUDGE_ROUND = prevFirst;
    if (prevMax === undefined) delete process.env.DDA_READONLY_CONVERGENCE_MAX_ROUNDS;
    else process.env.DDA_READONLY_CONVERGENCE_MAX_ROUNDS = prevMax;
    await root.fiber.dispose();
  }
});
