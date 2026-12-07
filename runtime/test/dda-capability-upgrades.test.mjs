import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { openHarnessDatabase } from '../src/harness-store-schema.mjs';
import { createFeedbackRegistry } from '../src/feedback-registry.mjs';
import { cordisPlugin } from '../src/plugins/cordis-plugin.mjs';
import { selectDeferredToolGroups, taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { createToolRegistry, toolRegistryPlugin } from '../src/tool-registry.mjs';
import { RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { applyDramaPatchOps, registerDramaTools } from '../src/drama-tools.mjs';
import { registerPresentationTools } from '../src/presentation-tools.mjs';
import { parseVisualReviewJson, selectSlidesForVisualReview } from '../src/presentation-visual-review.mjs';
import { registerPlaywrightTools } from '../src/playwright-host.mjs';
import { loadMcpConfig } from '../src/mcp-host.mjs';
import { inferDefaultSubagentModelTier } from '../src/subagent-runtime.mjs';
import { rankMatchingSkills } from '../src/skill-store.mjs';

test('Phase 1.1: SQLite kind filter uses idx_trajectory_events_kind_run_seq and feedback registry passes kinds', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-p1-sql-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'test.db');
  const db = openHarnessDatabase(dbPath);
  try {
    const plan = db.prepare(
      "EXPLAIN QUERY PLAN SELECT * FROM trajectory_events WHERE aggregate_type = ? AND json_extract(envelope, '$.kind') IN (?) ORDER BY run_id, sequence LIMIT 200"
    ).all('TaskRun', 'FeedbackFactRecorded');
    assert.ok(plan.some((row) => String(row.detail).includes('idx_trajectory_events_kind_run_seq')));
  } finally {
    db.close();
  }

  let receivedFilter;
  const registry = createFeedbackRegistry({
    eventStore: {
      list: async (filter) => {
        receivedFilter = filter;
        return [];
      }
    }
  });
  const summaries = await registry.listDurableSummaries({ runId: 'run-123' });
  assert.deepEqual(summaries, []);
  assert.deepEqual(receivedFilter, {
    aggregateType: 'TaskRun',
    runId: 'run-123',
    kinds: ['FeedbackFactRecorded']
  });
});

test('Phase 1.2: deferred tool loading omits heavy schemas on coding tasks and loads on demand via tool.load_group', async (t) => {
  const fakeTools = [
    ...Array.from({ length: 10 }, (_, i) => ({ name: `workspace.t${i}`, parameters: { type: 'object', properties: {} } })),
    { name: 'presentation.build', parameters: { type: 'object', properties: {} } },
    { name: 'presentation.patch', parameters: { type: 'object', properties: {} } },
    { name: 'drama.build', parameters: { type: 'object', properties: {} } },
    { name: 'drama.patch', parameters: { type: 'object', properties: {} } }
  ];

  const coding = selectDeferredToolGroups({ allTools: fakeTools, prompt: 'Fix the rust borrow checker error in lib.rs' });
  assert.ok(!coding.activeTools.some((tool) => tool.name === 'presentation.build'));
  assert.ok(!coding.activeTools.some((tool) => tool.name === 'drama.build'));
  assert.ok(coding.activeTools.some((tool) => tool.name === 'tool.load_group'));
  assert.deepEqual([...coding.deferredGroups.keys()], ['presentation', 'drama']);

  const ppt = selectDeferredToolGroups({ allTools: fakeTools, prompt: '帮我写一份华为风格的 Agent 安全规划 PPT' });
  assert.ok(ppt.activeTools.some((tool) => tool.name === 'presentation.build'));
  assert.ok(!ppt.activeTools.some((tool) => tool.name === 'drama.build'));
  assert.deepEqual([...ppt.deferredGroups.keys()], ['drama']);

  // End-to-end on-demand activation inside taskRunner
  const registry = createToolRegistry({ allowSideEffects: true });
  for (let i = 0; i < 10; i += 1) {
    registry.register({
      name: `workspace.stub${i}`,
      description: 'Stub tool',
      readOnly: true,
      inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      handler: () => ({ ok: true })
    });
  }
  registry.register({
    name: 'drama.build',
    description: 'Stub drama tool',
    readOnly: true,
    inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    handler: () => ({ ok: true, built: true })
  });
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  const seenToolSets = [];
  let turn = 0;
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture',
    async *stream({ tools }) {
      turn += 1;
      seenToolSets.push(tools.map((tool) => tool.name));
      if (turn === 1) {
        yield { type: 'tool-call', id: 'load-1', name: 'tool.load_group', arguments: JSON.stringify({ group: 'drama' }) };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else {
        yield { type: 'text-delta', text: 'Activated drama tools cleanly.' };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }), 'deferred-load-fixture'));
  await root.plugin(taskRunnerPlugin);
  const res = await root.taskRunner.run({
    prompt: 'Check workspace status.',
    workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    maxToolRounds: 4
  });
  assert.equal(res.text, 'Activated drama tools cleanly.');
  assert.ok(!seenToolSets[0].includes('drama.build'));
  assert.ok(seenToolSets[0].includes('tool.load_group'));
  assert.ok(seenToolSets[1].includes('drama.build'));
});

test('Phase 2.1: drama.patch updates scenes/characters/meta in place without creating extra versions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-p2-drama-patch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerDramaTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  const baseSpec = {
    title: '安全门控短剧',
    subtitle: '第一版',
    characters: [
      { id: 'lead', name: '林工', role: '架构师', gender: 'male', accentColor: '#2563eb' },
      { id: 'ai', name: '小艺', role: 'AI助手', type: 'ai', gender: 'female', accentColor: '#0ea5e9' }
    ],
    scenes: [
      {
        title: '第一幕：告警响起',
        setting: 'control-center',
        mood: 'tense',
        beats: [
          { speaker: 'lead', text: '外部调用没有经过租约审批！', shot: 'close-up', emotion: 'anxious' },
          { speaker: 'ai', text: '已拦截高危写操作并等待人工确认。', shot: 'two-shot', emotion: 'neutral' }
        ]
      }
    ]
  };

  const built = await registry.invoke('drama.build', {
    path: 'security-drama.html',
    voiceMode: 'silent',
    verify: false,
    spec: baseSpec
  });
  assert.equal(built.ok, true);
  assert.equal(built.sceneCount, 1);

  const patched = await registry.invoke('drama.patch', {
    path: built.path,
    voiceMode: 'silent',
    verify: false,
    ops: [
      { op: 'update_meta', patch: { title: '安全门控短剧·终版' } },
      { op: 'update_character', characterId: 'lead', patch: { role: '首席安全官' } },
      {
        op: 'insert_scene',
        data: {
          title: '第二幕：租约闭环',
          setting: 'morning-office',
          mood: 'triumph',
          beats: [{ speaker: 'ai', text: '审计链与最小权限闭环已完成。', shot: 'medium', emotion: 'proud' }]
        }
      }
    ]
  });
  assert.equal(patched.ok, true);
  assert.equal(patched.action, 'patch_drama');
  assert.equal(patched.path, built.path);
  assert.equal(patched.title, '安全门控短剧·终版');
  assert.equal(patched.sceneCount, 2);
  assert.deepEqual(patched.appliedOps, ['update_meta', 'update_character:lead', 'insert_scene:2']);

  const { spec: directPatched } = applyDramaPatchOps(baseSpec, [
    { op: 'update_scene', scene: 1, patch: { title: '第一幕：修订标题' } }
  ]);
  assert.equal(directPatched.scenes[0].title, '第一幕：修订标题');
});

test('Phase 2.2: presentation.visual_review selects priority slides, parses VLM JSON, and runs end-to-end', async (t) => {
  const selected = selectSlidesForVisualReview(
    {
      slides: [
        { layout: 'cover', title: 'Cover' },
        { layout: 'bullets', title: 'B1' },
        { layout: 'architecture', title: 'Arch' },
        { layout: 'bullets', title: 'B2' },
        { layout: 'flowchart', title: 'Flow' },
        { layout: 'summary', title: 'Sum' }
      ]
    },
    { warnings: [{ slide: 2, code: 'PANEL_SPARSE_VOID' }] },
    { overflows: [{ slide: 4 }] },
    { maxSlides: 4 }
  );
  assert.ok(selected.includes(1));
  assert.ok(selected.includes(2));
  assert.ok(selected.includes(4));

  const parsed = parseVisualReviewJson('```json\n{"status":"REVISE","score":78,"summary":"Slide 2 dense","findings":[{"slide":2,"severity":"high","category":"crowding","issue":"Bullets touch footer","suggestedPatch":"Trim 1 bullet"}]}\n```');
  assert.equal(parsed.status, 'REVISE');
  assert.equal(parsed.score, 78);
  assert.equal(parsed.findings.length, 1);

  const root = await mkdtemp(join(tmpdir(), 'dda-p2-visrev-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  let reviewerSeenSlides = 0;
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] }),
    visionReviewer: async ({ slides }) => {
      reviewerSeenSlides = slides.length;
      return JSON.stringify({
        status: 'PASS',
        score: 94,
        summary: 'Executive contrast and hierarchy are crisp.',
        findings: []
      });
    }
  });
  const built = await registry.invoke('presentation.build', {
    path: 'vis-review.pptx',
    checkLayout: false,
    deck: {
      title: 'Visual Review Test',
      slides: [
        { layout: 'cover', title: 'Visual Review Test', subtitle: 'Huawei Executive Style' },
        { layout: 'bullets', title: 'Core Pillars', bullets: ['**Identity**: Short-lived credentials', '**Access**: Least-privilege leases'] }
      ]
    }
  });
  assert.equal(built.ok, true);
  const review = await registry.invoke('presentation.visual_review', { path: built.path, maxSlides: 2 });
  assert.equal(review.ok, true);
  assert.ok(['PASS', 'CAPTURED_ONLY', 'UNAVAILABLE'].includes(review.status));
  if (review.status === 'PASS') {
    assert.equal(reviewerSeenSlides, 2);
    assert.equal(review.score, 94);
  }
});

test('Phase 3.1 & 3.2: interactive browser ref/screenshot forwarding and governed MCP writeTools/envRefs config', async (t) => {
  const registry = createToolRegistry({ allowSideEffects: true });
  const workerCalls = [];
  registerPlaywrightTools(
    registry,
    {
      open: async (payload) => { workerCalls.push(['open', payload]); return { ok: true, url: payload.url, title: 'Demo', text: 'Loaded' }; },
      interact: async (payload) => { workerCalls.push(['interact', payload]); return { ok: true, url: 'https://example.com', title: 'Demo', mimeType: 'image/png', bytes: 1024 }; }
    },
    {
      runId: 'run-browser-1',
      targets: [{ host: 'example.com' }],
      leaseProvider: async () => ({ id: 'lease-net-1' })
    }
  );
  await registry.invoke('browser.open', { url: 'https://example.com', keepSession: true, includeInteractive: true });
  const shot = await registry.invoke('browser.interact', { action: 'screenshot', fullPage: true });
  assert.equal(shot.ok, true);
  const clicked = await registry.invoke('browser.interact', { action: 'click', ref: 'e2' });
  assert.equal(clicked.ok, true);
  assert.equal(workerCalls[1][1].action, 'screenshot');
  assert.equal(workerCalls[1][1].fullPage, true);
  assert.equal(workerCalls[2][1].ref, 'e2');

  const dir = await mkdtemp(join(tmpdir(), 'dda-p3-mcp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const validCfg = join(dir, 'mcp.json');
  await writeFile(validCfg, JSON.stringify({
    servers: [{
      id: 'feishu',
      transport: 'stdio',
      command: 'node',
      args: ['server.mjs'],
      env: { NODE_ENV: 'production' },
      envRefs: ['FEISHU_APP_TOKEN'],
      readOnlyTools: ['doc_read'],
      writeTools: ['doc_update']
    }]
  }));
  const loaded = await loadMcpConfig(validCfg);
  assert.deepEqual(loaded.servers[0].writeTools, ['doc_update']);
  assert.deepEqual(loaded.servers[0].envRefs, ['FEISHU_APP_TOKEN']);

  const badSecretCfg = join(dir, 'mcp-bad.json');
  await writeFile(badSecretCfg, JSON.stringify({
    servers: [{
      id: 'bad',
      transport: 'stdio',
      command: 'node',
      env: { API_TOKEN: 'plaintext-nope' }
    }]
  }));
  await assert.rejects(loadMcpConfig(badSecretCfg), /MCP_CONFIG_INVALID/);
});

test('Phase 4: tiered subagent model routing, mid-run steering, and structured skill relevance ranking', async (t) => {
  assert.equal(inferDefaultSubagentModelTier({ mode: 'readonly', goal: 'Search files for config paths' }), 'fast');
  assert.equal(inferDefaultSubagentModelTier({ mode: 'readonly', goal: '做一份核心安全架构评审与权衡分析' }), 'reasoning');
  assert.equal(inferDefaultSubagentModelTier({ mode: 'workspace_write', goal: 'Update README typo' }), 'default');

  const ranked = rankMatchingSkills([
    { id: 'huawei-ppt', name: '华为风格战略规划 PPT', description: '面向高管汇报的华为风格胶片规范', matches: ['华为风格', '战略规划', 'ppt'], roles: ['executor'], enabled: true },
    { id: 'rust-build', name: 'Rust 编译排障', description: 'Cargo 与 Tauri 打包排错', matches: ['cargo', 'tauri'], roles: ['executor'], enabled: true },
    { id: 'disabled-skill', name: '禁用技能', description: '华为风格 PPT', matches: ['华为风格'], roles: ['executor'], enabled: false }
  ], { prompt: '帮我写一份华为风格的小艺安全战略规划 PPT', role: 'executor' });
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].skill.id, 'huawei-ppt');
  assert.ok(ranked[0].score >= 20);

  // Mid-run steering injects live user message before concluding
  const registry = createToolRegistry({ allowSideEffects: true });
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(toolRegistryPlugin(registry));
  const pendingSteers = ['请补充华为小艺端侧A2A隔离边界'];
  const steeringEvents = [];
  let turns = 0;
  let sawSteeringPrompt = false;
  await root.plugin(cordisPlugin((ctx) => ctx.provide('modelProvider', {
    provider: 'fixture',
    model: 'fixture',
    async *stream({ messages }) {
      turns += 1;
      if (JSON.stringify(messages).includes('HOST_USER_STEERING') && JSON.stringify(messages).includes('端侧A2A隔离边界')) {
        sawSteeringPrompt = true;
      }
      yield { type: 'text-delta', text: turns === 1 ? 'First draft.' : 'Steered final draft with A2A boundary.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }), 'steering-fixture'));
  await root.plugin(taskRunnerPlugin);
  const res = await root.taskRunner.run({
    prompt: 'Draft agent security plan.',
    workspace: { granted: true, rootLabel: 'fixture', snapshotDigest: 'sha256:snap', entries: [], sections: [] },
    maxToolRounds: 4,
    onEvent: (event) => { if (event?.kind === 'harness.user_steering_applied') steeringEvents.push(event); },
    consumeSteeringMessages: () => {
      if (turns === 1 && pendingSteers.length) return [pendingSteers.shift()];
      return [];
    }
  });
  assert.equal(sawSteeringPrompt, true);
  assert.equal(steeringEvents.length, 1);
  assert.equal(turns, 2);
  assert.match(res.text, /A2A boundary/);
});
