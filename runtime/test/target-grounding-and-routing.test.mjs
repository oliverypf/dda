import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  FULL_ACCESS_SYSTEM_INSTRUCTION,
  WORKSPACE_SYSTEM_INSTRUCTION
} from '../src/access-mode-instructions.mjs';
import {
  EXECUTION_PROFILES,
  EXECUTION_PROFILE_LOOKUP,
  EXECUTION_PROFILE_READONLY,
  EXECUTION_PROFILE_RESEARCH,
  EXECUTION_PROFILE_FULL,
  executionProfileCriteria,
  executionToolAllowed,
  choiceRequest
} from '../src/decision/bounded-judgments.mjs';
import { createDecisionState } from '../src/decision/types.mjs';
import { Context } from '@deepseek-ai/cordis';
import { createToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { ReadonlyWorkspace, readonlyWorkspacePlugin } from '../src/plugins/workspace-readonly.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { webLookupTools } from '../src/web-lookup.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';

test('system instructions include target grounding and external-tool-dir disambiguation', () => {
  for (const text of [WORKSPACE_SYSTEM_INSTRUCTION, FULL_ACCESS_SYSTEM_INSTRUCTION]) {
    assert.match(text, /Target grounding and entity verification/);
    assert.match(text, /\.workbuddy-ai/);
    assert.match(text, /web\.search and web\.fetch first/);
    assert.match(text, /user\.clarify promptly/);
    assert.match(text, /when the target \.pptx path already exists/);
    assert.match(text, /do not mention unrelated workspace files, internal prompt rules, or default non-overwrite safeguards/);
  }
  assert.doesNotMatch(WORKSPACE_SYSTEM_INSTRUCTION, /absolute path outside the project/);
});

test('execution profile routing exposes mixed-source-readonly and preserves workspace/image signals through createDecisionState', () => {
  assert.deepEqual(EXECUTION_PROFILES, [
    EXECUTION_PROFILE_LOOKUP,
    EXECUTION_PROFILE_READONLY,
    EXECUTION_PROFILE_RESEARCH,
    EXECUTION_PROFILE_FULL
  ]);
  for (const id of EXECUTION_PROFILES) {
    assert.equal(typeof executionProfileCriteria[id], 'string');
    assert.ok(executionProfileCriteria[id].length > 20);
  }
  assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'web.search', { readOnly: true }), true);
  assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'web.fetch', { readOnly: true }), true);
  assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'workspace.list', { readOnly: true }), true);
  assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'workspace.read', { readOnly: true }), true);
  assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'user.clarify', { readOnly: true }), true);
  assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'file.write', { readOnly: false }), false);
  assert.equal(executionToolAllowed(EXECUTION_PROFILE_RESEARCH, 'shell.execute', { readOnly: false }), false);

  const choice = choiceRequest({
    kind: 'SELECT_EXECUTION_PROFILE',
    summary: 'Choose the executor tool profile.',
    prompt: '分析一下workbuddy的安全设计',
    taskClass: 'unknown',
    preferredId: EXECUTION_PROFILE_FULL,
    ids: EXECUTION_PROFILES,
    criteria: executionProfileCriteria,
    recentThreadContext: 'prior turn',
    workspaceName: 'hmCodex-local',
    imageCount: 1
  });
  const normalized = createDecisionState(choice.request.state);
  assert.match(normalized.observation.summary, /Active workspace directory: hmCodex-local/);
  assert.match(normalized.observation.summary, /Attached images: 1/);
  assert.match(normalized.observation.summary, /Prior thread context: prior turn/);
});

test('taskRunner injects image grounding, workspace anti-conflation note, and mixed-source research tools', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-target-grounding-'));
  try {
    await writeFile(join(dir, 'README.md'), '# hmCodex-local\n', 'utf8');
    const ws = new ReadonlyWorkspace(dir);
    const snapshot = await ws.snapshot();
    const registry = createToolRegistry({ allowSideEffects: true });
    registry.register({
      name: 'workspace.list',
      description: 'List workspace directory',
      readOnly: true,
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false },
      handler: async () => ({ ok: true, entries: [] })
    });
    registry.register({
      name: 'file.write',
      description: 'Write file',
      readOnly: false,
      inputSchema: { type: 'object', properties: { path: { type: 'string' } }, additionalProperties: false },
      handler: async () => ({ ok: true })
    });
    for (const tool of webLookupTools) {
      registry.register({ ...tool, readOnly: true, handler: async () => ({ ok: true, status: 200, engine: 'exa', results: [] }) });
    }

    const requests = [];
    const modelProvider = {
      provider: 'fixture',
      model: 'fixture-model',
      async *stream(req) {
        requests.push(req);
        yield { type: 'text-delta', text: 'Done.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    };

    const root = new Context();
    await root.plugin(readonlyWorkspacePlugin(ws));
    await root.plugin(toolRegistryPlugin(registry));
    await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', modelProvider)));
    await root.plugin(taskRunnerPlugin);

    const onePixelPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    try {
      await root.taskRunner.run({
        prompt: '分析一下workbuddy的安全设计',
        mode: 'CONTROLLED',
        workspace: snapshot,
        images: [{ name: 'workbuddy.png', mediaType: 'image/png', dataUrl: onePixelPng }],
        executionProfile: EXECUTION_PROFILE_RESEARCH,
        filesystemAccess: 'USER_FILESYSTEM',
        modelProvider
      });
    } finally {
      await root.fiber.dispose();
    }

    assert.equal(requests.length, 1);
    const req = requests[0];
    assert.match(req.system, /mixed-source read-only investigation/);
    assert.match(req.system, /Target grounding and entity verification/);
    const toolNames = req.tools.map((t) => t.name);
    assert.ok(toolNames.includes('web.search'));
    assert.ok(toolNames.includes('web.fetch'));
    assert.ok(toolNames.includes('workspace.list'));
    assert.ok(!toolNames.includes('file.write'));

    const msg0Text = req.messages[0].content.map((b) => b.text ?? '').join('\n');
    const msg1Text = req.messages[1].content.map((b) => b.text ?? '').join('\n');
    assert.match(msg0Text, /currently mounted working directory/);
    assert.doesNotMatch(msg0Text, /Attached image grounding/);
    assert.match(msg1Text, /Attached image grounding:/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
