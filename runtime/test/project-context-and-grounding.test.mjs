import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { ReadonlyWorkspace } from '../src/plugins/workspace-readonly.mjs';
import { ToolRegistry, toolRegistryPlugin, registerReadonlyWorkspaceTools } from '../src/tool-registry.mjs';
import { taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { createOpenAICompatiblePlugin, encodeToolName } from '../src/plugins/model-openai.mjs';
import { saveRunPrefixState, readRunPrefixState } from '../src/run-response-store.mjs';
import {
  buildAvailableSkillsCatalogText,
  discoverProjectInstructionContext,
  discoverWorkspaceSkills
} from '../src/project-context.mjs';
import { extractPromptReferences, groundPromptAgainstWorkspace } from '../src/prompt-grounding.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

const fixtureDecision = (request, response, body) => {
  if (request.url !== '/jev') return false;
  const parsed = JSON.parse(body);
  const answers = {};
  const defaults = {
    verification: 'PASS',
    failureType: 'NONE',
    evidence: 'SUFFICIENT',
    test: 'NONE',
    stop: 'STOP_SUCCESS',
    escalation: 'LOCAL_CONTINUE',
    actionGate: 'ALLOW'
  };
  for (const [id, question] of Object.entries(parsed.questions ?? {})) {
    const choices = Object.keys(question.criteria ?? {});
    if (parsed.state?.action?.kind === 'SELECT_EXECUTION_PROFILE' && choices.includes('workspace-readonly')) {
      answers[id] = { choice: 'workspace-readonly', confidence: 0.99 };
    } else {
      answers[id] = { choice: choices.includes(defaults[id]) ? defaults[id] : choices[0], confidence: 0.99 };
    }
  }
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ answers }));
  return true;
};

const runCli = (args, env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['src/index.mjs', ...args], {
    cwd: new URL('..', import.meta.url),
    env: {
      ...process.env,
      LOCALAPPDATA: dirname(env.DDA_THREAD_STORE ?? env.DDA_TRAJECTORY_STORE),
      APPDATA: dirname(env.DDA_THREAD_STORE ?? env.DDA_TRAJECTORY_STORE),
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', (code) => resolve({ code, stdout, stderr }));
});

const sseToolCall = (id, name, args) => [
  `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
  'data: [DONE]\n\n'
].join('');

const sseText = (content) => [
  `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`,
  `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
  'data: [DONE]\n\n'
].join('');

test('discovers AGENTS.md, CLAUDE.md, .dda/instructions.md, nested overrides, redacts secrets, and builds skills catalog', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-project-ctx-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.dda', 'rules'), { recursive: true });
  await mkdir(join(root, '.agents', 'skills', 'code-review'), { recursive: true });
  await mkdir(join(root, 'pkg'), { recursive: true });

  await writeFile(join(root, '.dda', 'instructions.md'), 'Always keep commits scoped.\nAPI_KEY=sk-1234567890abcdef1234567890\n', 'utf8');
  await writeFile(join(root, '.dda', 'rules', 'style.md'), 'Use ESM imports.\n', 'utf8');
  await writeFile(join(root, 'AGENTS.md'), 'Root agent rule.\n', 'utf8');
  await writeFile(join(root, 'pkg', 'CLAUDE.md'), 'Nested pkg convention.\n', 'utf8');
  await writeFile(join(root, '.agents', 'skills', 'code-review', 'SKILL.md'), [
    '---',
    'name: "Code Review"',
    'description: "Audit diffs carefully"',
    'matches:',
    '  - "review diff"',
    '---',
    '',
    'Check edge cases first.'
  ].join('\n'), 'utf8');

  const workspace = new ReadonlyWorkspace(root);
  const ctx = await discoverProjectInstructionContext(workspace, { targetPaths: ['pkg/index.mjs'] });
  assert.deepEqual(ctx.files, ['.dda/instructions.md', '.dda/rules/style.md', 'AGENTS.md', 'pkg/CLAUDE.md']);
  assert.match(ctx.text, /Always keep commits scoped/);
  assert.match(ctx.text, /Use ESM imports/);
  assert.match(ctx.text, /Root agent rule/);
  assert.match(ctx.text, /Nested pkg convention/);
  assert.equal(ctx.text.includes('sk-1234567890abcdef1234567890'), false, 'redacts secret values');

  const discovered = await discoverWorkspaceSkills(workspace);
  assert.equal(discovered.skills.length, 1);
  assert.equal(discovered.skills[0].ref, 'workspace-skills:code-review');
  const catalog = buildAvailableSkillsCatalogText({ manifests: [discovered.manifest], activeRefs: [] });
  assert.match(catalog, /workspace-skills:code-review/);
  assert.match(catalog, /workspace\.read\("\.agents\/skills\/code-review\/SKILL\.md"\)/);
  assert.equal(buildAvailableSkillsCatalogText({ manifests: [discovered.manifest], activeRefs: ['workspace-skills:code-review'] }), '');
});

test('extractPromptReferences and groundPromptAgainstWorkspace pre-load line windows, outlines, and ambiguous candidates', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-prompt-ground-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'src', 'a'), { recursive: true });
  await mkdir(join(root, 'src', 'b'), { recursive: true });
  await writeFile(join(root, 'src', 'a', 'index.mjs'), Array.from({ length: 40 }, (_, i) => `export const line${i + 1} = ${i + 1};`).join('\n'), 'utf8');
  await writeFile(join(root, 'src', 'b', 'index.mjs'), 'export const other = true;\n', 'utf8');
  await writeFile(join(root, 'src', 'a', 'uniqueWorker.mjs'), 'export function runWorker() { return 42; }\n', 'utf8');

  const refs = extractPromptReferences('Check @src/a/index.mjs:10-15 and uniqueWorker.mjs, ignore https://example.com/foo.js and .env');
  assert.deepEqual(refs.fileRefs.map((r) => r.path), ['src/a/index.mjs', 'uniqueWorker.mjs']);
  assert.equal(refs.fileRefs[0].startLine, 10);
  assert.equal(refs.fileRefs[0].endLine, 15);
  assert.equal(refs.fileRefs[0].explicitMention, true);

  const workspace = new ReadonlyWorkspace(root);
  const grounded = await groundPromptAgainstWorkspace({
    prompt: 'Inspect @src/a/index.mjs:10-12 and uniqueWorker.mjs and index.mjs',
    workspace,
    snapshot: { granted: true, entries: [] }
  });
  assert.ok(grounded.resolvedPaths.includes('src/a/index.mjs'));
  assert.ok(grounded.resolvedPaths.includes('src/a/uniqueWorker.mjs'));
  assert.match(grounded.text, /Pre-grounded lines: src\/a\/index\.mjs/);
  assert.match(grounded.text, /10: export const line10 = 10;/);
  assert.match(grounded.text, /Pre-grounded outline: src\/a\/uniqueWorker\.mjs/);
  assert.match(grounded.text, /runWorker/);
  assert.equal(grounded.ambiguousMatches.length, 1);
  assert.deepEqual(grounded.ambiguousMatches[0].candidates.sort(), ['src/a/index.mjs', 'src/b/index.mjs']);
});

test('cross-turn prefix survives Turn 1 edits with HOST_WORKSPACE_DELTA and WORKSPACE_NOT_FOUND searches full repo', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-prefix-delta-ws-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await mkdir(join(workspace, 'docs'), { recursive: true });
  await mkdir(join(workspace, 'deep', 'nested', 'mod'), { recursive: true });
  for (let i = 0; i < 205; i += 1) {
    await writeFile(join(workspace, 'docs', `pad-${String(i).padStart(3, '0')}.txt`), 'pad\n', 'utf8');
  }
  await writeFile(join(workspace, 'deep', 'nested', 'mod', 'target-hidden.mjs'), 'export const val = 99;\n', 'utf8');
  await writeFile(join(workspace, 'AGENTS.md'), 'Project convention marker: USE_CONVENTION_ALPHA\n', 'utf8');

  const storeDir = await mkdtemp(join(tmpdir(), 'dda-prefix-delta-store-'));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  const threadStore = join(storeDir, 'threads.json');
  const trajectoryStore = join(storeDir, 'trajectory.jsonl');

  const requests = [];
  let missHintText = '';
  let callNum = 0;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (fixtureDecision(req, res, body)) return;
      const parsed = JSON.parse(body);
      requests.push(parsed);
      callNum += 1;
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      if (callNum === 1) {
        res.end(sseToolCall('c1', encodeToolName('workspace.read'), { path: 'AGENTS.md' }));
      } else if (callNum === 2) {
        res.end(sseText('已阅读 AGENTS.md。'));
      } else if (callNum === 3) {
        // Turn 2: try a wrong bare filename to test full-repo fallback hint even if outside snapshot
        res.end(sseToolCall('c2', encodeToolName('workspace.read'), { path: 'target-hidden.mjs' }));
      } else if (callNum === 4) {
        const lastTool = [...(parsed.messages ?? [])].reverse().find((m) => m.role === 'tool');
        missHintText = String(lastTool?.content ?? '');
        res.end(sseText('完成。'));
      }
    });
  });
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  await listenOnFetchablePort(server);
  const { port } = server.address();

  const env = {
    DDA_THREAD_STORE: threadStore,
    DDA_TRAJECTORY_STORE: trajectoryStore,
    DEEPSEEK_API_KEY: 'test-key',
    DDA_JEV_ENABLED: '1',
    DDA_JEV_API_KEY_ENV: 'DEEPSEEK_API_KEY',
    DDA_JEV_ENDPOINT: `http://127.0.0.1:${port}/jev`,
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${port}`
  };

  const turn1 = await runCli(['task', '--provider', 'deepseek', '--prompt', '查看项目规范', '--workspace', workspace], env);
  assert.equal(turn1.code, 0, `${turn1.stderr}\n${turn1.stdout}`);
  const turn1Json = JSON.parse(turn1.stdout.trim());

  // Mutate workspace between Turn 1 and Turn 2 so snapshotDigest changes
  await writeFile(join(workspace, 'new-file-after-t1.txt'), 'changed!\n', 'utf8');

  const turn2 = await runCli([
    'task', '--provider', 'deepseek', '--prompt', '继续看看刚才的项目', '--workspace', workspace,
    '--thread-id', turn1Json.threadId
  ], env);
  assert.equal(turn2.code, 0, `${turn2.stderr}\n${turn2.stdout}`);

  // Turn 1 included AGENTS.md instructions automatically
  assert.match(JSON.stringify(requests[0]), /USE_CONVENTION_ALPHA/);
  // Turn 2 reused Turn 1's prefix verbatim AND appended HOST_WORKSPACE_DELTA
  assert.deepEqual(requests[2].messages.slice(0, requests[1].messages.length), requests[1].messages);
  assert.match(JSON.stringify(requests[2].messages.slice(requests[1].messages.length)), /HOST_WORKSPACE_DELTA/);
  // WORKSPACE_NOT_FOUND recovery found deep/nested/mod/target-hidden.mjs via find fallback
  assert.match(missHintText, /deep\/nested\/mod\/target-hidden\.mjs/);
});

test('in-process taskRunner injects project context/skills/grounding, resolves WORKSPACE_NOT_FOUND via full-repo find, and run-response-store persists snapshotEntries', async (t) => {
  const workspaceDir = await mkdtemp(join(tmpdir(), 'dda-inproc-ground-ws-'));
  const storeDir = await mkdtemp(join(tmpdir(), 'dda-inproc-ground-store-'));
  t.after(async () => {
    await rm(workspaceDir, { recursive: true, force: true });
    await rm(storeDir, { recursive: true, force: true });
  });
  await mkdir(join(workspaceDir, 'docs'), { recursive: true });
  await mkdir(join(workspaceDir, 'deep', 'nested', 'mod'), { recursive: true });
  for (let i = 0; i < 205; i += 1) {
    await writeFile(join(workspaceDir, 'docs', `pad-${String(i).padStart(3, '0')}.txt`), 'pad\n', 'utf8');
  }
  await writeFile(join(workspaceDir, 'deep', 'nested', 'mod', 'target-hidden.mjs'), 'export const val = 99;\n', 'utf8');
  await writeFile(join(workspaceDir, 'AGENTS.md'), 'Project convention marker: INPROC_RULE_OMEGA\n', 'utf8');

  const ws = new ReadonlyWorkspace(workspaceDir);
  const snapshot = await ws.snapshot();
  const projectInstructions = await discoverProjectInstructionContext(ws);
  const grounding = await groundPromptAgainstWorkspace({
    prompt: 'Check AGENTS.md',
    workspace: ws,
    snapshotEntries: snapshot.entries
  });

  const requests = [];
  let missHintText = '';
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (fixtureDecision(req, res, body)) return;
      const parsed = JSON.parse(body);
      requests.push(parsed);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      if (requests.length === 1) {
        res.end(sseToolCall('c_miss', encodeToolName('workspace.read'), { path: 'target-hidden.mjs' }));
      } else {
        const lastTool = [...(parsed.messages ?? [])].reverse().find((m) => m.role === 'tool');
        missHintText = String(lastTool?.content ?? '');
        res.end(sseText('已定位并完成检查。'));
      }
    });
  });
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  await listenOnFetchablePort(server);
  const { port } = server.address();

  process.env.TEST_INPROC_GROUND_KEY = 'test-key';
  t.after(() => { delete process.env.TEST_INPROC_GROUND_KEY; });

  const root = new Context();
  const registry = new ToolRegistry({ allowSideEffects: false });
  registerReadonlyWorkspaceTools(registry, ws);
  await root.plugin(toolRegistryPlugin(registry));
  await root.plugin(createOpenAICompatiblePlugin({
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'fixture-model',
    endpoint: `http://127.0.0.1:${port}/chat/completions`,
    apiKeyEnv: 'TEST_INPROC_GROUND_KEY'
  }));
  await root.plugin(taskRunnerPlugin);

  const result = await root.taskRunner.run({
    prompt: 'Check AGENTS.md and target-hidden.mjs',
    mode: 'CONTROLLED',
    projectInstructionsText: projectInstructions.text,
    availableSkillsCatalogText: 'Available workspace skills:\n- local-skill: custom check',
    promptGroundingText: grounding.text,
    repairWorkspace: ws,
    workspace: {
      granted: true,
      root: workspaceDir,
      rootLabel: 'proj',
      snapshotDigest: snapshot.digest,
      entries: snapshot.entries,
      sections: snapshot.sections
    }
  });

  assert.equal(result.text, '已定位并完成检查。');
  const firstReqText = JSON.stringify(requests[0]);
  assert.match(firstReqText, /INPROC_RULE_OMEGA/);
  assert.match(firstReqText, /local-skill: custom check/);
  assert.match(firstReqText, /AGENTS\.md/);
  assert.match(missHintText, /deep\/nested\/mod\/target-hidden\.mjs/);

  const threadStorePath = join(storeDir, 'threads.json');
  await saveRunPrefixState(threadStorePath, 'run-prefix-1', {
    provider: 'openai-chat',
    model: 'fixture-model',
    mode: 'OBSERVE',
    workspaceRoot: workspaceDir,
    snapshotDigest: snapshot.digest,
    modifiedPaths: ['src/app.mjs'],
    snapshotEntries: [{ path: 'AGENTS.md', sizeBytes: 42 }],
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'done' }] }
    ]
  });
  const loaded = await readRunPrefixState(threadStorePath, 'run-prefix-1');
  assert.deepEqual(loaded.modifiedPaths, ['src/app.mjs']);
  assert.deepEqual(loaded.snapshotEntries, [{ path: 'AGENTS.md', sizeBytes: 42 }]);
});
