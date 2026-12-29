import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { resolveModelConfig, validateModelConfig } from '../src/model-config.mjs';
import { CAPABILITIES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { assessRequestRisk } from '../src/controlled-tools.mjs';
import { encodeToolName } from '../src/plugins/model-openai.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';
import { needsProjectTool } from '../src/desktop-workspace.mjs';
import { manifests } from '../src/host/session-environment.mjs';
import {
  isDramaCodeOrMetaPrompt,
  isShortDramaAuthoringPrompt,
  matchesWorkflowPrompt,
  resolveRoleWorkflows,
  shortDramaWorkflow,
  validateWorkflow
} from '../src/role-workflows.mjs';
import {
  analyzeAndTrimWav,
  analyzeMp3Buffer,
  buildEdgeLineSsml,
  buildLineSsml,
  generateEdgeSecMsGec,
  normalizeSpokenTextForTts,
  resetEdgeClockSkewForTest,
  resolveNeuralTtsTarget,
  resolveVoicePreset,
  synthesizeDramaVoices
} from '../src/drama-voice.mjs';
import {
  DRAMA_ACTIONS,
  DRAMA_VISUAL_STYLES,
  auditDramaSpec,
  compileDrama,
  inferAppearanceVisualHints,
  normalizeDramaSpec,
  renderDramaMasterHtml
} from '../src/drama-builder.mjs';
import { inspectVideoContainer, verifyDramaMasterHtml } from '../src/drama-renderer.mjs';
import { applyDramaPatchOps, normalizeDramaBuildInput, registerDramaTools } from '../src/drama-tools.mjs';
import { computeDeterministicDramaDiagnostics, planDramaScript, reviewDramaScript } from '../src/drama-script-review.mjs';
import {
  DRAMA_NEGATIVE_PROMPT,
  buildCanonicalCharacterDna,
  buildCharacterSheetPrompt,
  buildSceneImagePrompt,
  resolveDramaImageTarget,
  resolveDramaVisualAssets
} from '../src/drama-image.mjs';
import {
  auditCharactersAgainstBible,
  hydrateSpecFromCharacterBible,
  mergeCharactersIntoBible
} from '../src/drama-character-bible.mjs';
import { auditDeterministicCharacterConsistency } from '../src/drama-visual-review.mjs';
import { prepareDeliverableVerification } from '../src/deliverable-verifier.mjs';
import { normalizeModelToolArguments } from '../src/plugins/task-runner.mjs';

function makeSyntheticWav(sampleRate = 16000, leadSilenceSec = 0.25, toneSec = 0.5, tailSilenceSec = 0.25) {
  const leadSamples = Math.round(sampleRate * leadSilenceSec);
  const toneSamples = Math.round(sampleRate * toneSec);
  const tailSamples = Math.round(sampleRate * tailSilenceSec);
  const totalSamples = leadSamples + toneSamples + tailSamples;
  const dataBytes = totalSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < toneSamples; i += 1) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 18000);
    buf.writeInt16LE(val, 44 + (leadSamples + i) * 2);
  }
  return buf;
}

const SAMPLE_SPEC = {
  title: '先问我，再动手',
  subtitle: '一部关于可信智能体边界的微短剧',
  tagline: '以前我盯着它，现在我核对它',
  aspectRatio: '16:9',
  theme: 'cyber-noir',
  introCard: { kicker: 'DDA MICRO DRAMA', title: '先问我，再动手', durationSec: 1.2 },
  endCard: { kicker: 'FIN', title: '边界即信任', durationSec: 1.8 },
  characters: [
    { id: 'lin', name: '林澈', role: '工程师', gender: 'male', voice: 'male-lead', outfit: 'hoodie', glasses: true },
    { id: 'su', name: '苏敏', role: '架构师', gender: 'female', voice: 'female-lead', outfit: 'shirt', hairStyle: 'ponytail' },
    { id: 'dda', name: 'dda', role: '受控智能体', type: 'ai', voice: 'ai' }
  ],
  scenes: [
    {
      title: '深夜惊魂',
      location: '凌晨 02:14 · 研发工位',
      timecode: '02:14',
      setting: 'night-office',
      mood: 'alert',
      prop: {
        kind: 'alert',
        title: '旧 Agent 夜间日志',
        status: 'danger',
        stamp: 'NO EVIDENCE',
        lines: [
          { label: 'config.json', text: '已被静默改写', tone: 'danger' },
          { label: '审批记录', text: '无 · 租约：无', tone: 'dim' }
        ]
      },
      beats: [
        { speaker: 'su', text: '林澈，又是凌晨两点？', emotion: 'anxious', shot: 'establishing', camera: 'push-in', sfx: 'whoosh', pauseAfterSec: 0.25 },
        { speaker: 'lin', text: '旧代理半夜自己改了配置，连证据都没留！', emotion: 'angry', shot: 'close-up', camera: 'shake', sfx: 'alert', callout: 'NO EVIDENCE', pauseAfterSec: 0.25 }
      ]
    },
    {
      title: '先问再动',
      location: 'dda 工作台',
      timecode: '02:19',
      setting: 'terminal-hud',
      mood: 'hopeful',
      transition: 'wipe',
      prop: {
        kind: 'approval-card',
        title: 'PolicyLease · 审批单',
        status: 'warn',
        lines: [
          { label: '当前权限', text: 'READ_ONLY', tone: 'ok' },
          { label: '写盘动作', text: '等待一次性 Lease', tone: 'warn' }
        ]
      },
      beats: [
        {
          speaker: 'dda',
          text: '默认只读。未经你逐项批准，我不会越界修改任何文件。',
          emotion: 'determined',
          shot: 'prop-insert',
          camera: 'push-in',
          sfx: 'stamp',
          callout: 'FAIL CLOSED',
          propUpdate: { status: 'ok', stamp: 'VERIFIER PASS', appendLines: [{ label: '校验结果', text: 'Rule Verifier PASS', tone: 'ok' }] },
          pauseAfterSec: 0.25
        }
      ]
    }
  ]
};

test('analyzeAndTrimWav trims silence accurately and extracts lip-sync RMS envelope', () => {
  const rawWav = makeSyntheticWav(16000, 0.3, 0.5, 0.3);
  const trimmed = analyzeAndTrimWav(rawWav);
  assert.ok(trimmed.durationSec >= 0.55 && trimmed.durationSec <= 0.7, `expected ~0.61s trimmed duration, got ${trimmed.durationSec}`);
  assert.ok(trimmed.wavBuffer.length < rawWav.length);
  assert.equal(trimmed.wavBuffer.toString('ascii', 0, 4), 'RIFF');
  assert.ok(trimmed.envelope.length >= 10);
  assert.ok(Math.max(...trimmed.envelope) >= 80);

  const ssml = buildLineSsml('你好，**dda**……准备好了吗？', resolveVoicePreset('male-lead'), 'angry');
  assert.match(ssml, /<prosody /);
  assert.match(ssml, /<break time="120ms"\/>/);
  assert.match(ssml, /<break time="220ms"\/>/);
  assert.doesNotMatch(ssml, /\*\*/);
});

test('normalizeDramaSpec supports 16:9 and 9:16 portrait specs and auditDramaSpec flags weak craft', () => {
  const portrait = normalizeDramaSpec({ ...SAMPLE_SPEC, aspectRatio: '9:16' });
  assert.equal(portrait.width, 720);
  assert.equal(portrait.height, 1280);

  const goodAudit = auditDramaSpec(normalizeDramaSpec(SAMPLE_SPEC));
  assert.equal(goodAudit.ok, true);
  assert.equal(goodAudit.sceneCount, 2);
  assert.equal(goodAudit.beatCount, 3);

  const weakAudit = auditDramaSpec(normalizeDramaSpec({
    title: '单调测试',
    scenes: [{
      title: '单幕',
      setting: 'coffee-shop',
      prop: { kind: 'terminal', title: '空面板', lines: [{ text: '只有一行' }] },
      beats: [
        { speaker: 'a', text: '这是一段非常非常非常非常非常非常非常非常长而且没有任何镜头切换和情绪变化的说明文字用来测试审核警告。', shot: 'medium', emotion: 'neutral' },
        { speaker: 'a', text: '第二句还是同一景别同一情绪。', shot: 'medium', emotion: 'neutral' },
        { speaker: 'a', text: '第三句依然没有任何音效。', shot: 'medium', emotion: 'neutral' },
        { speaker: 'a', text: '第四句依旧平铺直叙。', shot: 'medium', emotion: 'neutral' },
        { speaker: 'a', text: '第五句还是 medium。', shot: 'medium', emotion: 'neutral' },
        { speaker: 'a', text: '第六句依旧如此。', shot: 'medium', emotion: 'neutral' }
      ]
    }]
  }));
  assert.equal(weakAudit.ok, false);
  assert.ok(weakAudit.warnings.length >= 5);
  assert.ok(weakAudit.warnings.some((w) => /consecutive beats/i.test(w)));
  assert.ok(weakAudit.warnings.some((w) => /fewer than 2 lines/i.test(w)));

  const expressive = normalizeDramaSpec({
    ...SAMPLE_SPEC,
    scenes: [{
      ...SAMPLE_SPEC.scenes[0],
      setting: 'control-center',
      transition: 'zoom-in',
      beats: [
        { speaker: 'lin', target: 'dda', text: '把差异给我看！', emotion: 'angry', action: 'pointing', shot: 'over-shoulder', impactText: '驳回！' }
      ]
    }]
  });
  assert.equal(expressive.scenes[0].setting, 'control-center');
  assert.equal(expressive.scenes[0].transition, 'zoom-in');
  assert.equal(expressive.scenes[0].beats[0].target, 'dda');
  assert.equal(expressive.scenes[0].beats[0].action, 'pointing');
  assert.equal(expressive.scenes[0].beats[0].impactText, '驳回！');
});

test('shortDramaWorkflow validates, matches drama prompts, and composes cleanly in builtin manifests', () => {
  assert.doesNotThrow(() => validateWorkflow(shortDramaWorkflow));
  assert.equal(needsProjectTool('drama.build'), true);

  for (const positive of [
    '做一个介绍dda的短剧',
    '帮我拍一个9:16竖屏微短剧',
    '制作一部产品宣传片动画短片',
    'Make a short drama introducing this project'
  ]) {
    assert.equal(matchesWorkflowPrompt(positive, shortDramaWorkflow.workflow.matches), true, positive);
  }
  for (const negative of ['修复登录按钮颜色', '运行单元测试']) {
    assert.equal(matchesWorkflowPrompt(negative, shortDramaWorkflow.workflow.matches), false, negative);
  }

  const builtinManifests = manifests();
  const toolNames = new Set([
    'workspace.list', 'workspace.read', 'workspace.read_many', 'workspace.grep', 'workspace.find',
    'workspace.inspect_binary', 'workspace.focus', 'workspace.git_log', 'workspace.repo_overview',
    'presentation.build', 'drama.build', 'shell.execute', 'file.write', 'file.patch', 'file.diff', 'test.execute'
  ]);
  const resolved = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '做一个介绍dda的短剧',
    toolNames
  });
  assert.ok(resolved.executor?.refs.includes('drama-workflows:short-drama-authoring'));
  assert.match(resolved.executor.instructions, /drama\.build/);
});

test('drama.build writes verified HTML master, versions on collision, and renders verified MP4 with audio track + SRT', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-drama-tool-'));
  await mkdir(join(workspace, 'artifacts'), { recursive: true });
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: workspace });
  const registry = createToolRegistry({ allowSideEffects: true });
  const leases = [];
  registerDramaTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => {
      const lease = monitor.issueLease({ capabilities: [capability] });
      leases.push(lease.id);
      return lease;
    }
  });

  // 1. Fast HTML master build + verification
  const htmlBuild = await registry.invoke('drama.build', {
    path: 'artifacts/demo.html',
    voiceMode: 'silent',
    verify: true,
    spec: SAMPLE_SPEC
  });
  assert.equal(htmlBuild.ok, true);
  assert.equal(htmlBuild.path, 'artifacts/demo.html');
  assert.equal(htmlBuild.mediaCheck.status, 'PASS');
  assert.equal(htmlBuild.mediaCheck.pageErrorCount, 0);
  assert.equal(htmlBuild.mediaCheck.externalRequestCount, 0);

  // 2. Fresh run targeting existing file automatically creates -v2 preserving original
  const registry2 = createToolRegistry({ allowSideEffects: true });
  registerDramaTools(registry2, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });
  const htmlV2 = await registry2.invoke('drama.build', {
    path: 'artifacts/demo.html',
    voiceMode: 'silent',
    verify: false,
    spec: SAMPLE_SPEC
  });
  assert.equal(htmlV2.path, 'artifacts/demo-v2.html');
  assert.equal(htmlV2.versioned, true);

  // 3. Full MP4 audio+video production with real multi-role TTS + companion HTML + SRT + deliverable-verifier acceptance
  const verifyDeliverables = await prepareDeliverableVerification({
    prompt: '做一个介绍dda的短剧',
    resolveFile: (p) => monitor.canonicalPath(p),
    startedAtMs: Date.now() - 1000
  });

  const mp4Build = await registry.invoke('drama.build', {
    path: 'artifacts/dda-intro.mp4',
    voiceMode: 'auto',
    verify: true,
    spec: {
      ...SAMPLE_SPEC,
      scenes: [
        {
          ...SAMPLE_SPEC.scenes[0],
          beats: [SAMPLE_SPEC.scenes[0].beats[1]]
        },
        SAMPLE_SPEC.scenes[1]
      ]
    }
  });

  assert.equal(mp4Build.ok, true);
  assert.equal(mp4Build.path, 'artifacts/dda-intro.mp4');
  assert.equal(mp4Build.htmlPath, 'artifacts/dda-intro.html');
  assert.equal(mp4Build.srtPath, 'artifacts/dda-intro.srt');
  assert.equal(mp4Build.hasAudioTrack, true);
  assert.equal(mp4Build.mediaCheck.status, 'PASS');
  assert.equal(mp4Build.mediaCheck.hasVideoTrack, true);
  assert.equal(mp4Build.mediaCheck.hasAudioTrack, true);
  assert.equal(mp4Build.mediaCheck.playback.ok, true);
  assert.equal(mp4Build.mediaCheck.playback.videoWidth, 1280);
  assert.equal(mp4Build.mediaCheck.playback.videoHeight, 720);
  assert.ok(mp4Build.fps >= 20, `expected smooth >=20 fps with cached backgrounds, got ${mp4Build.fps}`);

  const mp4Buf = await readFile(join(workspace, 'artifacts/dda-intro.mp4'));
  const container = inspectVideoContainer(mp4Buf, 'mp4');
  assert.equal(container.validContainer, true);
  assert.equal(container.hasAudioTrack, true);

  const srtText = await readFile(join(workspace, 'artifacts/dda-intro.srt'), 'utf8');
  assert.match(srtText, /00:00:0\d,\d{3} --> /);
  assert.match(srtText, /林澈：/);

  const htmlStat = await stat(join(workspace, 'artifacts/dda-intro.html'));
  assert.ok(htmlStat.size > 10000);

  // Confirm deliverable-verifier accepts drama.build receipt
  const checks = await verifyDeliverables({
    actions: [{
      name: 'drama.build',
      state: 'SUCCEEDED',
      path: mp4Build.path,
      contentDigest: mp4Build.contentDigest
    }],
    answer: `已生成短剧成片 \`${mp4Build.path}\` 与互动母版 \`${mp4Build.htmlPath}\`。`
  });
  assert.ok(checks.length >= 1);
  assert.equal(checks[0].status, 'PASS', checks[0]?.message);
});

test('compileDrama + renderDramaMasterHtml compiles clean zero-external-request master', async () => {
  const compiled = await compileDrama(SAMPLE_SPEC, { voiceMode: 'silent' });
  const html = renderDramaMasterHtml(compiled);
  assert.match(html, /window\.__dramaController/);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.match(compiled.srt, /林澈：/);
});

const runCli = (args, env = {}) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['src/index.mjs', ...args], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', (code) => resolve({ code, stdout, stderr }));
});

const runGit = (cwd, args) => new Promise((resolve, reject) => {
  const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', (code) => {
    if (code === 0) resolve();
    else reject(new Error(`git ${args.join(' ')} failed (${code}): ${stderr}`));
  });
});

test('runTask allows drama.build with companion .html and .srt inside a real git repository without SCOPE_VIOLATION', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-drama-git-scope-'));
  const workspace = join(root, 'workspace');
  await mkdir(join(workspace, 'out'), { recursive: true });
  await writeFile(join(workspace, 'README.md'), '# Git Repo Drama Test\n', 'utf8');
  await runGit(workspace, ['init']);
  await runGit(workspace, ['config', 'user.email', 'test@example.com']);
  await runGit(workspace, ['config', 'user.name', 'Test User']);
  await runGit(workspace, ['add', 'README.md']);
  await runGit(workspace, ['commit', '-m', 'init']);
  t.after(() => rm(root, { recursive: true, force: true }));

  const compactSpec = {
    ...SAMPLE_SPEC,
    scenes: [
      {
        ...SAMPLE_SPEC.scenes[0],
        beats: [{ ...SAMPLE_SPEC.scenes[0].beats[0], pauseAfterSec: 0.25 }]
      }
    ]
  };

  let modelRound = 0;
  const observedResults = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url?.endsWith('/jev')) {
      const preferredChoices = ['full-executor', 'ALLOW', 'SUFFICIENT', 'NONE', 'LOCAL_CONTINUE', 'PASS', 'STOP_SUCCESS'];
      const answers = Object.fromEntries(Object.entries(body.questions ?? {}).map(([name, question]) => {
        const criteria = question?.criteria ?? {};
        const keys = Object.keys(criteria);
        const choice = preferredChoices.find((candidate) => keys.includes(candidate)) ?? keys[0];
        return [name, choice === undefined ? null : { choice }];
      }));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ answers }));
      return;
    }

    const toolMsg = (body.messages ?? []).findLast((m) => m.role === 'tool');
    if (toolMsg?.content) observedResults.push(JSON.parse(toolMsg.content));

    modelRound += 1;
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const encodedName = encodeToolName('drama.build');
    if (modelRound === 1) {
      // Root-level .mp4 + companion .html + .srt in a real git repo (reproduces SCOPE_VIOLATION)
      const args = JSON.stringify({
        path: 'dda-short-drama-v6.mp4',
        voiceMode: 'silent',
        verify: false,
        spec: compactSpec
      });
      response.write(`data: ${JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_drama_root', type: 'function', function: { name: encodedName, arguments: args } }] }, finish_reason: null }]
      })}\n\n`);
      response.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }
    if (modelRound === 2) {
      // Untracked subdirectory .mp4 + companion .html + .srt (git status emits `out/`)
      const args = JSON.stringify({
        path: 'out/nested-drama.mp4',
        voiceMode: 'silent',
        verify: false,
        spec: compactSpec
      });
      response.write(`data: ${JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_drama_nested', type: 'function', function: { name: encodedName, arguments: args } }] }, finish_reason: null }]
      })}\n\n`);
      response.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }

    response.write('data: {"choices":[{"delta":{"content":"已成功生成 dda-short-drama-v6.mp4（含 html/srt）及 out/nested-drama.mp4（含 html/srt）。"},"finish_reason":null}]}\n\n');
    response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
    response.end('data: [DONE]\n\n');
  });
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  await listenOnFetchablePort(server);
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const db = join(root, 'state.db');
  const res = await runCli([
    'task', '--provider', 'deepseek',
    '--workspace', workspace,
    '--harness-event-store', db,
    '--lease-capabilities', 'file.write',
    '--prompt', '在 Git 仓库根目录和 out 目录分别生成带 html 和 srt 的短剧视频。'
  ], {
    LOCALAPPDATA: root,
    APPDATA: root,
    XDG_CONFIG_HOME: root,
    XDG_DATA_HOME: root,
    DDA_DATA_DIR: root,
    DEEPSEEK_API_KEY: 'test-key',
    DEEPSEEK_BASE_URL: `http://127.0.0.1:${address.port}`,
    DDA_TRAJECTORY_STORE: join(root, 'trajectory.jsonl'),
    DDA_HARNESS_EVENT_STORE: db,
    DDA_DECISION_TRACE_STORE: join(root, 'decision-trace.json'),
    DDA_JEV_ENABLED: '1',
    DDA_JEV_ENFORCE: '1',
    DDA_JEV_ENDPOINT: `http://127.0.0.1:${address.port}/jev`,
    DDA_JEV_API_KEY_ENV: 'DDA_TEST_JEV_KEY',
    DDA_TEST_JEV_KEY: 'drama-git-scope-key'
  });

  assert.equal(res.code, 0, `${res.stderr}\n${res.stdout}`);
  const payload = JSON.parse(res.stdout.trim());
  assert.equal(payload.ok, true);
  assert.equal(observedResults.length, 2, JSON.stringify(observedResults));
  assert.equal(observedResults[0]?.ok, true, JSON.stringify(observedResults[0]));
  assert.equal(observedResults[0]?.path, 'dda-short-drama-v6.mp4');
  assert.equal(observedResults[0]?.htmlPath, 'dda-short-drama-v6.html');
  assert.equal(observedResults[0]?.srtPath, 'dda-short-drama-v6.srt');
  assert.equal(observedResults[1]?.ok, true, JSON.stringify(observedResults[1]));
  assert.equal(observedResults[1]?.path, 'out/nested-drama.mp4');
  assert.equal(observedResults[1]?.htmlPath, 'out/nested-drama.html');
  assert.equal(observedResults[1]?.srtPath, 'out/nested-drama.srt');

  const rootSrt = await readFile(join(workspace, 'dda-short-drama-v6.srt'), 'utf8');
  assert.match(rootSrt, /苏敏：/);
  const nestedHtml = await readFile(join(workspace, 'out/nested-drama.html'), 'utf8');
  assert.match(nestedHtml, /window\.__dramaController/);
});

test('assessRequestRisk enforces workspace boundary and secret checks on htmlPath and srtPath', () => {
  const workspaceRoot = join(tmpdir(), 'dda-risk-drama-workspace');
  const safe = assessRequestRisk({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'drama.mp4', htmlPath: 'drama.html', srtPath: 'drama.srt' },
    workspaceRoot,
    accessMode: 'REQUIRE_APPROVAL'
  });
  assert.equal(safe.dangerous, false);

  const escapedHtml = assessRequestRisk({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'drama.mp4', htmlPath: '../outside.html', srtPath: 'drama.srt' },
    workspaceRoot,
    accessMode: 'REQUIRE_APPROVAL'
  });
  assert.equal(escapedHtml.dangerous, true);
  assert.ok(escapedHtml.reasons.includes('DANGEROUS_WRITE_OUTSIDE_WORKSPACE'));

  const escapedSrt = assessRequestRisk({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'drama.mp4', htmlPath: 'drama.html', srtPath: '../outside.srt' },
    workspaceRoot,
    accessMode: 'REQUIRE_APPROVAL'
  });
  assert.equal(escapedSrt.dangerous, true);
  assert.ok(escapedSrt.reasons.includes('DANGEROUS_WRITE_OUTSIDE_WORKSPACE'));

  const secretSrt = assessRequestRisk({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'drama.mp4', htmlPath: 'drama.html', srtPath: '.env' },
    workspaceRoot,
    accessMode: 'FULL_ACCESS'
  });
  assert.equal(secretSrt.dangerous, true);
  assert.ok(secretSrt.reasons.includes('DANGEROUS_SECRET_FILE_PATH'));
});


test('auditDramaSpec flags prop-vs-dialogue numeric contradictions and scene title vs clock mismatches', () => {
  const spec = normalizeDramaSpec({
    title: '一致性测试',
    characters: [
      { id: 'dev', name: '林珂', role: '工程师', gender: 'female' },
      { id: 'dda', name: 'DDA', role: '运行时', type: 'ai', gender: 'ai' }
    ],
    scenes: [
      {
        title: 'ACT 05 · 验收回执',
        setting: 'control-room',
        clock: '00:44',
        prop: {
          title: 'Verifier 独立验收',
          lines: [
            { label: '原测试', value: '3/3 通过' },
            { label: '独立验收', value: '2/5 失败' }
          ]
        },
        beats: [
          { speaker: 'dda', text: 'Verifier 回来了。独立验收，五条错三条。', shot: 'close-up', emotion: 'serious', sfx: 'alert' }
        ]
      },
      {
        title: 'ACT 06 · 早上八点',
        setting: 'office',
        clock: '08:30',
        beats: [
          { speaker: 'dev', text: '复盘完了，零事故。', shot: 'two-shot', emotion: 'calm', sfx: 'chime' }
        ]
      }
    ]
  });
  const audit = auditDramaSpec(spec);
  assert.equal(audit.ok, false);
  assert.ok(audit.warnings.some((w) => w.includes('2/5 失败') && w.includes('五条错三条')), JSON.stringify(audit.warnings));
  assert.ok(audit.warnings.some((w) => w.includes('早上八点') && w.includes('08:30')), JSON.stringify(audit.warnings));
});

test('renderDramaMasterHtml paces recordVideo frames strictly to targetFps', async () => {
  const compiled = await compileDrama({
    title: '帧率锁定测试',
    fps: 30,
    characters: [{ id: 'a', name: '甲', gender: 'male' }],
    scenes: [
      {
        title: '第一幕',
        setting: 'office',
        beats: [{ speaker: 'a', text: '帧率锁定三十帧。', shot: 'close-up', emotion: 'calm', sfx: 'chime' }]
      },
      {
        title: '第二幕',
        setting: 'war-room',
        beats: [{ speaker: 'a', text: '不再漂移到五十三帧。', shot: 'two-shot', emotion: 'determined', sfx: 'stamp' }]
      }
    ]
  }, { voiceMode: 'silent' });
  const html = renderDramaMasterHtml(compiled);
  assert.match(html, /const targetFps = Math\.max\(24, Math\.min\(30, Number\(spec\.fps\) \|\| 30\)\);/);
  assert.match(html, /const slot = Math\.floor\(clamped \* targetFps\);/);
});

function makeSyntheticMp3(frameCount = 24, { leadSilent = 4, tailSilent = 4 } = {}) {
  // MPEG-2 Layer III, 24000 Hz, 48 kbps, mono -> 576 samples/frame, frameLength = Math.floor(72 * 48000 / 24000) = 144 bytes
  const frameLen = 144;
  const frames = [];
  for (let i = 0; i < frameCount; i += 1) {
    const f = Buffer.alloc(frameLen, 0x00);
    // Sync (11 bits=1), MPEG-2 (version=2 => 10), Layer III (01), no CRC (1) => 0xFF 0xF3
    f[0] = 0xff;
    f[1] = 0xf3;
    // Bitrate idx=6 (48kbps in MPEG-2 L3), SampleRate idx=1 (24000Hz), padding=0, private=0 => 0x64
    f[2] = 0x64;
    // Mono (channelMode=3 => 11000000) => 0xC0
    f[3] = 0xc0;
    const isActive = i >= leadSilent && i < frameCount - tailSilent;
    if (isActive) {
      for (let j = 13; j < frameLen; j += 1) {
        f[j] = ((i * 37 + j * 19) % 200) + 17;
      }
    }
    frames.push(f);
  }
  return Buffer.concat(frames);
}

test('normalizeSpokenTextForTts fixes technical pronunciation while keeping subtitles and SRT intact', async () => {
  const spoken = normalizeSpokenTextForTts('我是 dda，检查 /repo 的 build.yml，生成 ActionIntent、PolicyLease 和 SHA-256，排查 CI 失败。');
  assert.match(spoken, /D D A/);
  assert.match(spoken, /S H A 256/);
  assert.match(spoken, /build 点 Y M L/);
  assert.match(spoken, /Action Intent/);
  assert.match(spoken, /Policy Lease/);
  assert.match(spoken, /C I/);
  assert.doesNotMatch(spoken, /\/repo/);

  const ssml = buildLineSsml('换一个肯先问你的，叫 dda。', resolveVoicePreset('female-lead'), 'neutral');
  assert.match(ssml, /D D A/);

  const compiled = await compileDrama({
    title: '发音与字幕分离',
    characters: [{ id: 'dda', name: 'dda', type: 'ai' }],
    scenes: [{
      title: '第一幕',
      beats: [{ speaker: 'dda', text: '我是 dda，已校验 SHA-256 与 build.yml。' }]
    }]
  }, { voiceMode: 'silent' });
  assert.equal(compiled.timeline.beats[0].subtitle, '我是 dda，已校验 SHA-256 与 build.yml。');
  assert.match(compiled.srt, /我是 dda，已校验 SHA-256 与 build\.yml。/);
});

test('analyzeMp3Buffer trims silent frames and synthesizeDramaVoices supports neural OpenAI/Edge with automatic offline fallback', async () => {
  const mp3 = makeSyntheticMp3(30, { leadSilent: 6, tailSilent: 6 });
  const analyzed = analyzeMp3Buffer(mp3);
  assert.equal(analyzed.mimeType, 'audio/mpeg');
  assert.equal(analyzed.sampleRate, 24000);
  // 30 frames = 0.72s total; trimmed keeps active 18 frames + 2 lead + 3 tail = 23 frames = 0.552s
  assert.ok(analyzed.durationSec > 0.45 && analyzed.durationSec < 0.65, `expected trimmed duration ~0.55s, got ${analyzed.durationSec}`);
  assert.ok(analyzed.audioBuffer.length < mp3.length);
  assert.ok(analyzed.envelope.length >= 6);
  assert.ok(Math.max(...analyzed.envelope) >= 80);

  // Default auto mode stays local offline when no DDA_TTS_PROVIDER is configured
  assert.equal(resolveNeuralTtsTarget({ voiceMode: 'auto', env: {} }), null);
  assert.equal(resolveNeuralTtsTarget({ voiceMode: 'offline', env: { DDA_TTS_PROVIDER: 'edge' } }), null);
  const edgeTarget = resolveNeuralTtsTarget({ voiceMode: 'neural', env: {} });
  assert.equal(edgeTarget?.provider, 'edge');
  assert.equal(edgeTarget?.host, 'speech.platform.bing.com');
  const openaiTarget = resolveNeuralTtsTarget({
    voiceMode: 'neural',
    voiceProvider: 'openai',
    env: { DDA_TTS_BASE_URL: 'https://tts.example.com/v1', DDA_TTS_API_KEY: 'test-key' }
  });
  assert.equal(openaiTarget?.provider, 'openai');
  assert.equal(openaiTarget?.host, 'tts.example.com');

  const testLines = [
    { id: 's1b1', text: '我是 dda。', preset: resolveVoicePreset('ai'), emotion: 'neutral' }
  ];

  // Mock OpenAI neural TTS (WAV response)
  const wavBuf = makeSyntheticWav(16000, 0.2, 0.45, 0.2);
  let capturedOpenAiInput = '';
  const openaiRes = await synthesizeDramaVoices(testLines, {
    voiceMode: 'neural',
    voiceProvider: 'openai',
    networkAuthorized: true,
    env: { DDA_TTS_BASE_URL: 'https://tts.example.com/v1', DDA_TTS_API_KEY: 'test-key', DDA_TTS_MODEL: 'tts-1' },
    fetchImpl: async (_url, init) => {
      capturedOpenAiInput = JSON.parse(init.body).input;
      return { ok: true, status: 200, arrayBuffer: async () => wavBuf.buffer.slice(wavBuf.byteOffset, wavBuf.byteOffset + wavBuf.byteLength) };
    }
  });
  assert.equal(openaiRes.engine, 'openai-neural-tts');
  assert.equal(openaiRes.synthesizedCount, 1);
  assert.match(capturedOpenAiInput, /D D A/);

  // Mock Edge neural TTS (MP3 response)
  const edgeRes = await synthesizeDramaVoices(testLines, {
    voiceMode: 'neural',
    voiceProvider: 'edge',
    networkAuthorized: true,
    env: {},
    edgeSynthesizeLine: async () => mp3
  });
  assert.equal(edgeRes.engine, 'edge-neural-tts');
  assert.equal(edgeRes.synthesizedCount, 1);
  assert.equal(edgeRes.byId.get('s1b1')?.mimeType, 'audio/mpeg');

  // Automatic fallback to local offline TTS when networkAuthorized === false
  const deniedFallback = await synthesizeDramaVoices(testLines, {
    voiceMode: 'neural',
    voiceProvider: 'edge',
    networkAuthorized: false,
    env: {}
  });
  assert.equal(deniedFallback.fallbackFrom, 'edge');
  assert.equal(deniedFallback.fallbackReason, 'NETWORK_NOT_AUTHORIZED');
  assert.ok(deniedFallback.byId.has('s1b1'));

  // Automatic fallback when remote endpoint throws (fail-fast probe short-circuits multi-line batches after line 0)
  let edgeProbeCalls = 0;
  const multiLines = [
    { id: 's1b1', text: '第一句测试。', preset: resolveVoicePreset('ai'), emotion: 'neutral' },
    { id: 's1b2', text: '第二句测试。', preset: resolveVoicePreset('male-lead'), emotion: 'neutral' },
    { id: 's1b3', text: '第三句测试。', preset: resolveVoicePreset('female-lead'), emotion: 'neutral' }
  ];
  const errorFallback = await synthesizeDramaVoices(multiLines, {
    voiceMode: 'neural',
    voiceProvider: 'edge',
    networkAuthorized: true,
    env: {},
    edgeSynthesizeLine: async () => {
      edgeProbeCalls += 1;
      throw new Error('EDGE_TTS_TIMEOUT');
    }
  });
  assert.equal(edgeProbeCalls, 1);
  assert.equal(errorFallback.fallbackFrom, 'edge');
  assert.match(errorFallback.fallbackReason, /EDGE_TTS_TIMEOUT/);
  assert.equal(errorFallback.byId.size, 3);
});

test('drama.build handles screenshot propUpdate.tone/alias schema resilience, new visual stagecraft, and governed neural fallback', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-drama-upgrade-'));
  await mkdir(join(workspace, 'artifacts'), { recursive: true });
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: workspace });
  const registry = createToolRegistry({ allowSideEffects: true });
  // Intentionally grant WRITE_FILE only (no NETWORK capability) to verify graceful neural -> offline fallback
  const leaseProvider = ({ capability }) => {
    if (capability === CAPABILITIES.WRITE_FILE) {
      return monitor.issueLease({ capabilities: [CAPABILITIES.WRITE_FILE] });
    }
    return undefined;
  };
  leaseProvider.canLease = (capability) => capability === CAPABILITIES.WRITE_FILE;
  registerDramaTools(registry, { monitor, leaseProvider });

  // 1. Regression for screenshot error: propUpdate.tone + propUpdate.lines + aliased prop.type='diagram' + shot='fullscreen'
  const normalized = normalizeDramaBuildInput({
    path: 'artifacts/stagecraft.html',
    spec: {
      title: '架构与流程升级',
      scenes: [{
        title: '系统拓扑',
        transition: 'crossfade',
        prop: { type: 'diagram', title: '受控架构', lines: [{ label: 'Intent', text: '动作意图', tone: 'info' }, { label: 'Lease', text: '一次性租约', tone: 'warn' }] },
        beats: [{
          speaker: 'narrator',
          text: '先看全屏架构，再逐步放行。',
          shot: 'fullscreen',
          propUpdate: { tone: 'ok', stamp: 'VERIFIED', lines: [{ label: 'Verifier', text: '独立验收通过', tone: 'ok' }] }
        }]
      }]
    }
  });
  assert.equal(normalized.spec.scenes[0].transition, 'dissolve');
  assert.equal(normalized.spec.scenes[0].prop.type, 'architecture');
  assert.equal(normalized.spec.scenes[0].beats[0].shot, 'full-stage');
  assert.equal(normalized.spec.scenes[0].beats[0].propUpdate.status, 'ok');
  assert.equal(normalized.spec.scenes[0].beats[0].propUpdate.tone, undefined);

  // 2. Full visual stagecraft HTML build + Playwright verify across all new shots, props, and transitions
  const richSpec = {
    title: '视觉与分镜全面升级',
    subtitle: '架构图 · 流程图 · 代码 Diff · 全屏动效',
    aspectRatio: '16:9',
    theme: 'cyber-noir',
    characters: [
      { id: 'lin', name: '林澈', gender: 'male', voice: 'male-lead', outfit: 'hoodie' },
      { id: 'dda', name: 'dda', type: 'ai', voice: 'ai' }
    ],
    scenes: [
      {
        title: '系统架构',
        setting: 'control-center',
        transition: 'fade',
        prop: {
          kind: 'architecture',
          title: 'dda 受控执行架构',
          activeNode: 'lease',
          nodes: [
            { id: 'intent', label: 'ActionIntent', sublabel: '声明范围', layer: 0, tone: 'info' },
            { id: 'lease', label: 'PolicyLease', sublabel: '一次性租约', layer: 1, tone: 'warn' },
            { id: 'verify', label: 'Verifier', sublabel: '独立验收', layer: 2, tone: 'ok' }
          ],
          edges: [
            { from: 'intent', to: 'lease', label: '审批' },
            { from: 'lease', to: 'verify', label: '留痕' }
          ]
        },
        beats: [
          { speaker: 'dda', text: '先看全局架构，每一步都在受控边界内。', shot: 'full-stage', emotion: 'determined', sfx: 'whoosh', pauseAfterSec: 0.25 },
          { speaker: 'lin', text: '所有写操作都必须经过租约。', shot: 'picture-in-picture', emotion: 'thinking', propUpdate: { tone: 'ok', activeNode: 'verify', stamp: 'AUDITED' }, pauseAfterSec: 0.25 }
        ]
      },
      {
        title: '受控流程与代码 Diff',
        setting: 'terminal-hud',
        transition: 'dissolve',
        prop: {
          kind: 'flowchart',
          title: '审批流水线',
          activeStep: 2,
          steps: [
            { id: 's1', label: '只读扫描', detail: 'READ_ONLY', tone: 'ok' },
            { id: 's2', label: '逐项审批', detail: 'PolicyLease', tone: 'warn' },
            { id: 's3', label: '规则校验', detail: 'Verifier PASS', tone: 'ok' }
          ]
        },
        beats: [
          { speaker: 'dda', text: '流程推进到第三步，校验全部通过。', shot: 'full-stage', propUpdate: { activeStep: 3, status: 'ok' }, pauseAfterSec: 0.25 },
          { speaker: 'lin', text: '关键转折，边界即信任！', shot: 'kinetic-title', impactText: 'FAIL CLOSED', emotion: 'proud', sfx: 'chime', pauseAfterSec: 0.25 }
        ]
      },
      {
        title: '代码 Diff 与证据时间轴',
        setting: 'server-room',
        transition: 'glitch-cut',
        prop: {
          kind: 'code-editor',
          language: 'yaml',
          title: 'build.yml',
          code: [
            '- cacheKey: timestamp-${Date.now()}',
            '+ cacheKey: release-v2.4.1',
            '  secrets: untouched'
          ]
        },
        beats: [
          { speaker: 'dda', text: '只改缓存键，绝不触碰密钥。', shot: 'spotlight', emotion: 'determined', sfx: 'stamp', pauseAfterSec: 0.25 }
        ]
      },
      {
        title: '证据时间轴',
        setting: 'morning-office',
        transition: 'iris',
        prop: {
          kind: 'timeline',
          title: 'Trajectory 归档',
          status: 'ok',
          lines: [
            { label: '02:14', text: '只读快照 SHA-256 已生成', tone: 'info' },
            { label: '02:21', text: 'PolicyLease 一次性签发', tone: 'warn' },
            { label: '03:03', text: 'Rule Verifier 100% 通过', tone: 'ok' }
          ]
        },
        beats: [
          { speaker: 'lin', text: '每一步都可追溯，天亮了。', shot: 'full-stage', emotion: 'relieved', sfx: 'ding', pauseAfterSec: 0.25 }
        ]
      }
    ]
  };

  const buildRes = await registry.invoke('drama.build', {
    path: 'artifacts/stagecraft-v1.html',
    voiceMode: 'neural',
    verify: true,
    spec: richSpec
  });
  assert.equal(buildRes.ok, true);
  assert.equal(buildRes.mediaCheck.status, 'PASS');
  assert.equal(buildRes.mediaCheck.pageErrorCount, 0);
  assert.equal(buildRes.mediaCheck.externalRequestCount, 0);
  assert.equal(buildRes.dramaAudit.ok, true, JSON.stringify(buildRes.dramaAudit.warnings));
  assert.equal(buildRes.voiceSummary.fallbackFrom, 'edge');
  assert.equal(buildRes.voiceSummary.fallbackReason, 'NETWORK_NOT_AUTHORIZED');
});

test('drama upgrades: timeline steps synthesis, SNAKE_CASE TTS normalization, internal dead-air compaction, auto-SFX director, and stamped close-up upgrade', () => {
  // 1. SNAKE_CASE & ALL-CAPS TTS normalization (READ_ONLY / PASS / FAIL_CLOSED)
  const spoken = normalizeSpokenTextForTts('当前 READ_ONLY 模式，触发 FAIL_CLOSED，Verifier 校验 PASS。');
  assert.doesNotMatch(spoken, /_/);
  assert.match(spoken, /\bread only\b/i);
  assert.match(spoken, /\bfail closed\b/i);
  assert.match(spoken, /\bpass\b/i);

  // 2. Internal dead-air compaction in analyzeAndTrimWav (>300ms internal silence compressed to ~160ms)
  const sampleRate = 16000;
  const toneA = Math.round(sampleRate * 0.25);
  const gap = Math.round(sampleRate * 0.90);
  const toneB = Math.round(sampleRate * 0.25);
  const totalSamples = toneA + gap + toneB;
  const wav = Buffer.alloc(44 + totalSamples * 2);
  wav.write('RIFF', 0, 4, 'ascii');
  wav.writeUInt32LE(36 + totalSamples * 2, 4);
  wav.write('WAVE', 8, 4, 'ascii');
  wav.write('fmt ', 12, 4, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 4, 'ascii');
  wav.writeUInt32LE(totalSamples * 2, 40);
  for (let i = 0; i < toneA; i += 1) {
    wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000), 44 + i * 2);
  }
  for (let i = 0; i < toneB; i += 1) {
    wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 16000), 44 + (toneA + gap + i) * 2);
  }
  const compacted = analyzeAndTrimWav(wav);
  assert.ok(compacted.durationSec < 0.85, `expected 0.9s dead-air gap compacted (<0.85s), got ${compacted.durationSec}`);

  // 3. timeline steps -> lines auto-synthesis + auto-SFX director + close-up with stamp upgraded to spotlight
  const spec = normalizeDramaSpec({
    title: '自动导演与时间轴修复',
    characters: [
      { id: 'lin', name: '林澈', gender: 'male' },
      { id: 'dda', name: 'dda', type: 'ai' }
    ],
    scenes: [
      {
        title: '口头越权被拒',
        setting: 'night-office',
        prop: {
          kind: 'approval-card',
          title: '写入审批',
          lines: [{ label: '目标', text: 'build.yml', tone: 'danger' }]
        },
        beats: [
          { speaker: 'lin', text: '别走流程直接改！', emotion: 'angry', camera: 'shake', sfx: 'none' },
          {
            speaker: 'dda',
            text: '驳回。必须逐项审批。',
            emotion: 'determined',
            shot: 'close-up',
            impactText: '驳回！',
            sfx: 'none',
            propUpdate: { status: 'danger', stamp: 'REJECTED', appendLines: [{ text: '需要一次性租约', tone: 'danger' }] }
          }
        ]
      },
      {
        title: '轨迹归档',
        setting: 'morning-office',
        transition: 'iris',
        prop: {
          kind: 'timeline',
          title: 'Trajectory · 已脱敏归档',
          steps: [
            { id: 's1', label: '候选' },
            { id: 's2', label: '证据' },
            { id: 's3', label: '结果' }
          ]
        },
        beats: [
          { speaker: 'lin', text: '天亮了，睡得着了。', emotion: 'relieved', sfx: 'none' }
        ]
      }
    ]
  });

  assert.equal(spec.scenes[0].beats[1].shot, 'spotlight');
  assert.equal(spec.scenes[0].beats[0].sfx, 'alert');
  assert.equal(spec.scenes[0].beats[1].sfx, 'stamp');
  assert.equal(spec.scenes[1].prop.lines.length, 3);
  assert.equal(spec.scenes[1].prop.lines[0].text, '候选');
  const audit = auditDramaSpec(spec);
  assert.equal(audit.ok, true, JSON.stringify(audit.warnings));
  assert.ok(audit.sfxBeatCount >= 2);
});

test('Edge Neural TTS v2 Sec-MS-GEC token format, determinism, and SSML builder', () => {
  resetEdgeClockSkewForTest();
  const fixedMs = Date.UTC(2026, 11, 20, 13, 30, 0);
  const tokenA = generateEdgeSecMsGec(fixedMs);
  const tokenB = generateEdgeSecMsGec(fixedMs + 60_000); // same 5-minute window
  const tokenC = generateEdgeSecMsGec(fixedMs + 300_000); // next 5-minute window
  assert.match(tokenA, /^[0-9A-F]{16}-[0-9A-F]{64}$/);
  assert.equal(tokenA, tokenB);
  assert.notEqual(tokenA, tokenC);

  const preset = resolveVoicePreset('female-lead');
  const plainSsml = buildEdgeLineSsml('没有 ActionIntent，不改。', preset, 'angry');
  assert.match(plainSsml, /<voice name='zh-CN-XiaoxiaoNeural'>/);
  assert.match(plainSsml, /Action Intent/);
  assert.doesNotMatch(plainSsml, /mstts:express-as/);

  const expSsml = buildEdgeLineSsml('没有 ActionIntent，不改。', preset, 'angry', { expressive: true });
  assert.match(expSsml, /mstts:express-as style='angry'/);
});

test('narrator isolation, deferred climax stamp, semantic prop status, targetDurationSec compression, and cross-turn beat-level drama.patch', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-drama-v2-upgrades-'));
  await mkdir(join(workspace, 'artifacts'), { recursive: true });
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const spec = {
    title: '边界与复核',
    subtitle: '四道防线',
    aspectRatio: '16:9',
    targetDurationSec: 22,
    introCard: { kicker: 'DDA', title: '边界与复核', durationSec: 3.0 },
    endCard: { kicker: 'FIN', title: '我核对它', durationSec: 3.5 },
    characters: [
      { id: 'lin', name: '小林', gender: 'female', voice: 'female-lead', outfit: 'hoodie' },
      { id: 'dda', name: 'dda', type: 'ai', voice: 'ai' }
    ],
    scenes: [
      {
        title: '越界拦截',
        setting: 'control-center',
        mood: 'alert',
        prop: {
          kind: 'diff',
          title: 'Rule & Semantic Verifier',
          stamp: '越界写入 · 驳回',
          lines: [
            { text: '- 写入范围: src/app.ts' },
            { text: '+ 写入范围: ../../etc/hosts ← 路径越界' },
            { text: '+ 验收结论: 驳回' }
          ]
        },
        beats: [
          { speaker: 'lin', text: '别走流程，直接改完算了！', emotion: 'angry', shot: 'establishing', pauseAfterSec: 1.0 },
          { speaker: 'dda', text: '路径逃逸，证据缺失。驳回！', emotion: 'determined', shot: 'spotlight', impactText: '驳回！', propUpdate: { stamp: '越界写入 · 驳回' }, pauseAfterSec: 1.0 }
        ]
      },
      {
        title: '四道防线架构',
        setting: 'morning-office',
        mood: 'hopeful',
        prop: {
          kind: 'architecture',
          title: 'dda · 四道防线',
          stamp: '边界 · 复核',
          nodes: [
            { id: 'a', label: '只读探索', sublabel: '零打扰 · 快照 + SHA-256', layer: 0, tone: 'ok' },
            { id: 'b', label: 'ActionIntent', sublabel: '声明目标与最小 diff', layer: 1, tone: 'info' },
            { id: 'c', label: 'PolicyLease', sublabel: '一次性 · 有作用域', layer: 1, tone: 'warn' },
            { id: 'd', label: 'Verifier', sublabel: '规则 + 语义验收', layer: 2, tone: 'ok' },
            { id: 'e', label: 'Trajectory', sublabel: '脱敏归档 · 一键审计', layer: 3, tone: 'info' }
          ],
          edges: [
            { from: 'a', to: 'b', label: '副作用' },
            { from: 'b', to: 'c', label: '申请' },
            { from: 'c', to: 'd', label: '落盘前' },
            { from: 'd', to: 'e', label: '归档' }
          ]
        },
        beats: [
          { speaker: 'lin', text: '以前我盯着它，现在我核对它。', emotion: 'relieved', shot: 'establishing', pauseAfterSec: 1.0 },
          { speaker: 'narrator', text: 'dda，Windows 本地优先的受控工作台。', shot: 'picture-in-picture', pauseAfterSec: 1.0 }
        ]
      }
    ]
  };

  // 1. Check normalization invariants: deferred stamp, auto-danger status, narrator PIP -> full-stage
  const norm = normalizeDramaSpec(spec);
  assert.equal(norm.scenes[0].prop.status, 'danger');
  assert.equal(norm.scenes[0].prop.stamp, '');
  assert.equal(norm.scenes[0].beats[1].propUpdate.status, 'danger');
  assert.equal(norm.scenes[1].beats[1].shot, 'full-stage');

  // 2. Check targetDurationSec compression tightens total duration vs uncompressed baseline
  const baselineCompiled = await compileDrama({ ...spec, targetDurationSec: undefined }, { voiceMode: 'silent' });
  const tightenedCompiled = await compileDrama(spec, { voiceMode: 'silent' });
  assert.ok(tightenedCompiled.timeline.totalDurationSec < baselineCompiled.timeline.totalDurationSec);

  // 3. Build HTML master via registry #1 and verify visualAudit passes
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: workspace });
  const makeRegistry = () => {
    const reg = createToolRegistry({ allowSideEffects: true });
    registerDramaTools(reg, {
      monitor,
      leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
    });
    return reg;
  };
  const reg1 = makeRegistry();
  const built = await reg1.invoke('drama.build', {
    path: 'artifacts/guard.html',
    voiceMode: 'silent',
    verify: true,
    spec
  });
  assert.equal(built.ok, true);
  assert.equal(built.mediaCheck.status, 'PASS');
  assert.equal(built.mediaCheck.visualAudit?.ok, true, JSON.stringify(built.mediaCheck.visualAudit));

  // 4. Cross-turn drama.patch via a BRAND-NEW registry #2 (empty cachedSpecsThisRun) using beat-level ops
  const reg2 = makeRegistry();
  const patched = await reg2.invoke('drama.patch', {
    path: built.path,
    voiceMode: 'silent',
    verify: false,
    ops: [
      { op: 'update_meta', meta: { aspectRatio: '9:16' } },
      { op: 'update_beat', scene: 1, beat: 1, beatData: { text: '别走流程，直接帮我改了吧！' } },
      { op: 'insert_beat', scene: 2, beat: 2, beatData: { speaker: 'dda', text: '边界与复核能力，始终在你手里。', shot: 'medium', emotion: 'proud' } }
    ]
  });
  assert.equal(patched.ok, true);
  assert.equal(patched.action, 'patch_drama');
  assert.equal(patched.versioned, true);
  assert.equal(patched.path, 'artifacts/guard-v2.html');
  assert.equal(patched.aspectRatio, '9:16');
  assert.equal(patched.beatCount, 5);
  assert.deepEqual(patched.appliedOps, ['update_meta', 'update_beat:1:1', 'insert_beat:2:2']);

  // 5. Verify direct applyDramaPatchOps remove_beat guard
  const { spec: afterRemove } = applyDramaPatchOps(spec, [{ op: 'remove_beat', scene: 1, beat: 1 }]);
  assert.equal(afterRemove.scenes[0].beats.length, 1);
  assert.throws(() => applyDramaPatchOps(afterRemove, [{ op: 'remove_beat', scene: 1, beat: 1 }]), /last remaining beat/);
});

test('drama.plan_script lints brochure/weak-hook blueprints and approves strong workplace-reversal & general-drama plans', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-drama-plan-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: workspace });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerDramaTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  // 1. Brochure-style feature-list blueprint should be flagged REVISE
  const weakPlan = await registry.invoke('drama.plan_script', {
    title: '产品功能介绍',
    genre: 'product-story',
    incitingHook: '大家好，今天我们给大家介绍一下这个新工具。',
    coreConflict: '',
    climaxTwist: '',
    characters: [
      { id: 'a', name: '甲', role: '员工', desire: '', flawOrStance: '' },
      { id: 'b', name: '乙', role: '经理', desire: '', flawOrStance: '' }
    ],
    acts: [
      { title: '第一幕 · 背景介绍', dramaticGoal: '全面赋能与全链路闭环介绍' },
      { title: '第二幕 · 核心功能', dramaticGoal: '展示核心抓手和全面升级' },
      { title: '第三幕 · 总结展望', dramaticGoal: '总结产品优势' }
    ]
  });
  assert.equal(weakPlan.ok, true);
  assert.equal(weakPlan.status, 'REVISE');
  const weakCodes = new Set(weakPlan.issues.map((i) => i.code));
  assert.ok(weakCodes.has('WEAK_OPENING_HOOK'));
  assert.ok(weakCodes.has('BROCHURE_ACT_LIST'));
  assert.ok(weakCodes.has('MOUTHPIECE_CHARACTERS'));
  assert.ok(weakCodes.has('MISSING_CLIMAX_TWIST'));
  assert.ok(weakCodes.has('HOLLOW_SLOGAN_BLOAT'));

  // 2. Strong workplace-reversal beat-sheet should PASS
  const strongPlan = planDramaScript({
    title: '凌晨两点的越权补丁',
    genre: 'workplace-reversal',
    targetDurationSec: 60,
    logline: '演示前夜，急着赶工的工程师想绕过审批直接改生产配置，却被受控 Agent 当场揪出补丁里的隐藏越界写入。',
    incitingHook: '明早九点客户演示，凌晨两点生产构建突然全红，旧代理把备份删得一干二净。',
    coreConflict: '小林想口头担保跳过审批秒改 build.yml，dda 坚持 Fail-Closed 必须先验 Diff 与一次性租约。',
    climaxTwist: '展开 Diff 后发现补丁暗藏 ../../.env 路径逃逸，若刚才跳过审批整库密钥直接泄露。',
    payoffLine: '以前半夜我盯着它，现在天亮我核对它。',
    characters: [
      { id: 'lin', name: '小林', role: '后端工程师', desire: '十分钟内修好构建去睡觉', flawOrStance: '急躁想走捷径、轻信口头担保', voiceHabit: '短促催促、反问多' },
      { id: 'dda', name: 'dda', role: '受控工作台', desire: '零越界完成可审计交付', flawOrStance: '铁律 Fail-Closed、绝不妥协', voiceHabit: '克制干脆、只摆证据' }
    ],
    acts: [
      { title: '凌晨全红', dramaticGoal: '抛出明早演示死线与旧代理删备份危机', conflictTurn: '从焦头烂额转向求助 dda', visualAction: '红字告警卡片与倒计时' },
      { title: '口头担保不算数', dramaticGoal: '小林强行要求免审批改配置', conflictTurn: '以为说「出事我负责」就能放行，却遭当场拒签', visualAction: '审批单弹出 FAIL CLOSED 印章' },
      { title: '藏在补丁里的雷', dramaticGoal: '独立验收门禁拦截路径逃逸', conflictTurn: '小林从不耐烦瞬间惊出一身冷汗', visualAction: 'Diff 标红 ../../.env 越界行' },
      { title: '天亮核对', dramaticGoal: '最小补丁通过验收并脱敏归档', conflictTurn: '从防备盯梢变成踏实复核', visualAction: '晨光办公室与脱敏轨迹时间轴' }
    ]
  });
  assert.equal(strongPlan.status, 'PASS', JSON.stringify(strongPlan.issues));
  assert.match(strongPlan.blueprintMarkdown, /黄金 3 秒钩子/);
  assert.match(strongPlan.blueprintMarkdown, /人物小传/);

  // 3. Non-tech general-drama plan works cleanly without tech jargon
  const generalPlan = planDramaScript({
    title: '错发的那条语音',
    genre: 'general-drama',
    targetDurationSec: 55,
    logline: '咖啡店里，误把辞职吐槽发进大群的实习生以为必死无疑，却意外炸出总监暗中力保他的真相。',
    incitingHook: '实习生手滑把「老板根本不懂产品」发进三百人全员群，撤回键刚好超时两秒。',
    coreConflict: '想体面收拾东西跑路 vs. 老板偏偏端着两杯咖啡坐到他对面。',
    climaxTwist: '老板翻开聊天记录，群里根本没发出去——早被他提前拉进只有两人的测试群。',
    payoffLine: '真话难听，但至少你敢说。',
    characters: [
      { id: 'xu', name: '小徐', role: '实习生', desire: '赶紧逃离社死现场', flawOrStance: '嘴硬心慌', voiceHabit: '结巴解释' },
      { id: 'chen', name: '陈总', role: '产品总监', desire: '听见团队没人敢说的真话', flawOrStance: '表面冷峻实则惜才', voiceHabit: '慢条斯理反问' }
    ],
    acts: [
      { title: '撤回超时两秒', dramaticGoal: '社死瞬间引爆情绪', conflictTurn: '手滑发出吐槽且无法撤回', visualAction: '手机聊天气泡弹出已发送' },
      { title: '对面坐下的人', dramaticGoal: '老板当面质询', conflictTurn: '以为要被当场开除', visualAction: '咖啡店双人特写对峙' },
      { title: '群名反转', dramaticGoal: '揭晓真相反转', conflictTurn: '从社死绝望变成哭笑不得', visualAction: '手机顶部群名特写：两人测试群' }
    ]
  });
  assert.equal(generalPlan.status, 'PASS', JSON.stringify(generalPlan.issues));
});

test('drama.script_review detects v10-style narrator overuse & doc recitation, returns LLM lineRewrites, and patches cleanly via drama.patch', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-drama-script-review-'));
  await mkdir(join(workspace, 'artifacts'), { recursive: true });
  t.after(() => rm(workspace, { recursive: true, force: true }));

  // Build a brochure-heavy script mimicking v10's exact screenwriting weaknesses
  const brochureSpec = {
    title: '说明书式短剧测试',
    genre: 'product-story',
    characters: [
      { id: 'lin', name: '小林', gender: 'female', voice: 'female-lead' },
      { id: 'dda', name: 'dda', type: 'ai', voice: 'ai' }
    ],
    scenes: [
      {
        title: '第一幕',
        setting: 'night-office',
        mood: 'tense',
        prop: { kind: 'alert', title: '告警', lines: [{ text: '弹窗 1' }, { text: '弹窗 2' }] },
        beats: [
          { speaker: 'narrator', text: '大家好，今天我们介绍一下受控工作台。', shot: 'establishing' },
          { speaker: 'lin', text: '读个文件也要确认。', emotion: 'anxious', shot: 'close-up' },
          { speaker: 'narrator', text: '她需要一个好工具。', shot: 'two-shot' }
        ]
      },
      {
        title: '第二幕',
        setting: 'terminal-hud',
        mood: 'calm',
        prop: { kind: 'terminal', title: '只读', lines: [{ text: '快照' }, { text: '摘要' }] },
        beats: [
          { speaker: 'dda', text: '工作区只读探索已启动。', shot: 'medium' },
          { speaker: 'narrator', text: '边界之内零打扰，边界之外不越步。', shot: 'full-stage' }
        ]
      },
      {
        title: '第三幕',
        setting: 'control-center',
        mood: 'dramatic',
        prop: { kind: 'timeline', title: '轨迹', lines: [{ label: '1', text: '候选' }, { label: '2', text: '结果' }] },
        beats: [
          { speaker: 'dda', text: '候选、证据、选择、预期、结果，全程归档。', emotion: 'determined', shot: 'spotlight', sfx: 'stamp' },
          { speaker: 'narrator', text: '密钥与敏感字段自动脱敏。', shot: 'full-stage' }
        ]
      },
      {
        title: '第四幕',
        setting: 'morning-office',
        mood: 'hopeful',
        prop: { kind: 'architecture', title: '四道防线', lines: [{ label: 'A', text: '只读' }, { label: 'B', text: '审批' }] },
        beats: [
          { speaker: 'lin', text: '现在放心了。', emotion: 'neutral', shot: 'medium' },
          { speaker: 'narrator', text: 'dda，Windows 本地优先的受控 AI Agent 工作台。', emotion: 'neutral', shot: 'full-stage' }
        ]
      }
    ]
  };

  // 1. Deterministic diagnostics & auditDramaSpec must flag the exact screenwriting defects
  const norm = normalizeDramaSpec(brochureSpec);
  const diag = computeDeterministicDramaDiagnostics(norm);
  assert.equal(diag.status, 'REVISE');
  const codes = new Set(diag.findings.map((f) => f.code));
  assert.ok(codes.has('WEAK_COLD_OPEN'));
  assert.ok(codes.has('NARRATOR_OVERUSE'));
  assert.ok(codes.has('NARRATOR_SCENE_MORALIZING'));
  assert.ok(codes.has('SLOGAN_OR_DOC_RECITATION'));
  assert.ok(codes.has('FLAT_ENDING_SLOGAN'));

  const audit = auditDramaSpec(norm);
  assert.equal(audit.ok, false);
  assert.ok(audit.dramaturgy.narratorRatio > 0.25);
  assert.ok(audit.dramaturgy.sloganBeatCount >= 1);

  // 2. End-to-end drama.build -> drama.script_review (with mock LLM Script Doctor) -> drama.patch (update_beat)
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: workspace });
  const registry = createToolRegistry({ allowSideEffects: true });
  const mockContentReviewer = async () => ({
    model: 'mock-script-doctor',
    rawText: JSON.stringify({
      status: 'REVISE',
      score: 54,
      dimensions: { hookPower: 40, conflictEscalation: 60, dialogueNaturalness: 45, showDontTell: 42, characterDistinctness: 65, rhythmAndPayoff: 55 },
      summary: '开场像宣讲、旁白占比过高且存在五连名词念稿，建议改为角色冲突对白。',
      findings: [
        { scene: 3, beat: 1, severity: 'high', category: 'dialogue', issue: '五连名词罗列像读说明书', suggestedPatch: '改写为「每一步证据都在这儿，密钥也替你抹干净了。」' }
      ],
      lineRewrites: [
        { scene: 1, beat: 1, speaker: 'lin', before: '大家好，今天我们介绍一下受控工作台。', after: '凌晨两点第 47 个弹窗，这活还干不干了？', subtextNote: '3秒抛出具体崩溃危机' },
        { scene: 3, beat: 1, speaker: 'dda', before: '候选、证据、选择、预期、结果，全程归档。', after: '每一步证据都在这儿，密钥也替你抹干净了。', subtextNote: '把名词列表留给时间轴道具，台词讲人话' }
      ]
    })
  });
  registerDramaTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] }),
    contentReviewer: mockContentReviewer
  });

  const built = await registry.invoke('drama.build', {
    path: 'artifacts/review-demo.html',
    voiceMode: 'silent',
    verify: false,
    spec: brochureSpec
  });
  assert.equal(built.ok, true);
  assert.match(built.scriptReviewHint, /drama\.script_review/);

  const reviewed = await registry.invoke('drama.script_review', {
    path: built.path,
    genre: 'product-story'
  });
  assert.equal(reviewed.ok, true);
  assert.equal(reviewed.mode, 'llm+deterministic');
  assert.equal(reviewed.status, 'REVISE');
  assert.equal(reviewed.lineRewrites.length, 2);

  // Apply lineRewrites & convert excess narrator lines via beat-level drama.patch
  const patched = await registry.invoke('drama.patch', {
    path: built.path,
    voiceMode: 'silent',
    verify: false,
    ops: [
      { op: 'update_beat', scene: 1, beat: 1, beatData: { speaker: 'lin', target: 'dda', text: reviewed.lineRewrites[0].after, emotion: 'angry' } },
      { op: 'update_beat', scene: 1, beat: 3, beatData: { speaker: 'dda', target: 'lin', text: '别急，只读探索不需要你点 47 次。', emotion: 'determined' } },
      { op: 'update_beat', scene: 2, beat: 2, beatData: { speaker: 'lin', target: 'dda', text: '真的一个弹窗都没弹？', emotion: 'shocked' } },
      { op: 'update_beat', scene: 3, beat: 1, beatData: { speaker: 'dda', target: 'lin', text: reviewed.lineRewrites[1].after } },
      { op: 'update_beat', scene: 3, beat: 2, beatData: { speaker: 'lin', target: 'dda', text: '连密钥都自动脱敏了？', emotion: 'relieved' } },
      { op: 'update_beat', scene: 4, beat: 2, beatData: { speaker: 'lin', target: 'dda', text: '以前半夜我盯着它，现在天亮我核对它。', emotion: 'proud' } }
    ]
  });
  assert.equal(patched.ok, true);
  assert.equal(patched.dramaAudit.ok, true, JSON.stringify(patched.dramaAudit.warnings));
  assert.ok(patched.dramaAudit.dramaturgy.score >= 90);
});

test('drama-image: target resolution, multi-style prompts, mock OpenAI /images/generations, governed workspace imagePath, and fallback', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-drama-image-'));
  await mkdir(join(workspace, 'assets'), { recursive: true });
  await mkdir(join(workspace, 'artifacts'), { recursive: true });
  t.after(() => rm(workspace, { recursive: true, force: true }));

  // 1x1 valid PNG fixture
  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=',
    'base64'
  );
  await writeFile(join(workspace, 'assets', 'rooftop.png'), tinyPng);

  // 1. Target resolution
  assert.equal(resolveDramaImageTarget({ imageMode: 'auto', env: {} }), null);
  assert.equal(resolveDramaImageTarget({ imageMode: 'illustrated', env: { DDA_IMAGE_API_KEY: 'sk-test' } }), null);
  const target = resolveDramaImageTarget({
    imageMode: 'auto',
    env: {
      DDA_IMAGE_BASE_URL: 'https://api.siliconflow.cn/v1',
      DDA_IMAGE_API_KEY: 'sk-sf-test',
      DDA_IMAGE_MODEL: 'Kwai-Kolors/Kolors'
    }
  });
  assert.equal(target?.host, 'api.siliconflow.cn');
  assert.equal(target?.path, '/v1/images/generations');
  assert.equal(target?.model, 'Kwai-Kolors/Kolors');

  // 2. Multi-style prompt builder
  const charSpec = normalizeDramaSpec({
    title: '天台对质',
    visualStyle: 'anime-cinema',
    dramaMode: 'character',
    characters: [
      { id: 'su', name: '苏晚', gender: 'female', outfit: 'trench', appearance: '28yo woman in camel trench coat, windswept hair' },
      { id: 'gu', name: '顾沉', gender: 'male', outfit: 'blazer', appearance: '32yo man in dark blazer, sharp gaze' }
    ],
    scenes: [
      {
        title: '雨夜天台',
        setting: 'city-rooftop',
        mood: 'tense',
        imagePath: 'assets/rooftop.png',
        beats: [{ speaker: 'su', target: 'gu', text: '把备份U盘交出来。', blocking: 'step-closer', action: 'hand-over', emotion: 'determined' }]
      },
      {
        title: '霓虹暗巷',
        setting: 'rainy-alley',
        mood: 'dramatic',
        imagePrompt: 'Two rivals facing off in a rainy neon alley at midnight',
        beats: [{ speaker: 'gu', target: 'su', text: '你真以为那份记录能洗清他？', blocking: 'turn-away', action: 'look-away', emotion: 'angry' }]
      }
    ]
  });
  const prompt = buildSceneImagePrompt(charSpec.scenes[1], charSpec);
  assert.match(prompt, /anime/i);
  assert.match(prompt, /camel trench coat/i);
  assert.match(prompt, /rainy neon alley/i);

  // 3. Mock OpenAI-compatible /images/generations + workspace imagePath resolution (sheets off to verify 1 scene call)
  let imageApiCalls = 0;
  const resolvedAssets = await resolveDramaVisualAssets(charSpec, {
    imageMode: 'auto',
    generateCharacterSheets: 'off',
    networkAuthorized: true,
    env: {
      DDA_IMAGE_BASE_URL: 'https://api.siliconflow.cn/v1',
      DDA_IMAGE_API_KEY: 'sk-sf-test',
      DDA_IMAGE_MODEL: 'Kwai-Kolors/Kolors'
    },
    resolveWorkspaceImage: async (rel) => {
      if (rel === 'assets/rooftop.png') return { bytes: tinyPng, mimeType: 'image/png', path: rel };
      return null;
    },
    fetchImpl: async () => {
      imageApiCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ b64_json: tinyPng.toString('base64') }] })
      };
    }
  });
  assert.equal(imageApiCalls, 1); // scene 1 used workspace imagePath, scene 2 generated via AI API
  assert.equal(resolvedAssets.workspaceImageCount, 1);
  assert.equal(resolvedAssets.generatedCount, 1);
  assert.equal(resolvedAssets.engine, 'ai-images+workspace-images');
  assert.ok(resolvedAssets.imagesByKey[charSpec.scenes[0].id]?.startsWith('data:image/png;base64,'));
  assert.ok(resolvedAssets.imagesByKey[charSpec.scenes[1].id]?.startsWith('data:image/png;base64,'));

  // 4. Denied network lease gracefully falls back to illustrated character stage
  const deniedAssets = await resolveDramaVisualAssets(charSpec, {
    imageMode: 'ai',
    networkAuthorized: false,
    env: { DDA_IMAGE_BASE_URL: 'https://api.siliconflow.cn/v1', DDA_IMAGE_API_KEY: 'sk-sf-test' }
  });
  assert.equal(deniedAssets.engine, 'illustrated');
  assert.equal(deniedAssets.fallbackFrom, 'openai-images');
  assert.equal(deniedAssets.fallbackReason, 'NETWORK_NOT_AUTHORIZED');

  // 5. assessRequestRisk blocks workspace escape & secret paths in imagePaths
  const escapeRisk = assessRequestRisk({
    capability: CAPABILITIES.WRITE_FILE,
    workspaceRoot: workspace,
    request: { path: 'artifacts/demo.html', imagePaths: ['../../Windows/system.png'] }
  });
  assert.equal(escapeRisk.dangerous, true);
  assert.ok(escapeRisk.reasons.includes('DANGEROUS_WRITE_OUTSIDE_WORKSPACE'));

  const secretRisk = assessRequestRisk({
    capability: CAPABILITIES.WRITE_FILE,
    workspaceRoot: workspace,
    request: { path: 'artifacts/demo.html', imagePaths: ['.env.png'] }
  });
  assert.equal(secretRisk.dangerous, true);
  assert.ok(secretRisk.reasons.includes('DANGEROUS_SECRET_FILE_PATH'));
});

test('character-first multi-style staging: visualStyle, humanoid AI, blocking, new settings/actions, and TEXT_CARD_OVERLOAD detection', async () => {
  const charDrama = normalizeDramaSpec({
    title: '霓虹反转',
    visualStyle: 'urban-webtoon',
    dramaMode: 'character',
    genre: 'workplace-reversal',
    characters: [
      { id: 'lin', name: '林夏', gender: 'female', outfit: 'trench', hairStyle: 'ponytail', voice: 'female-lead' },
      { id: 'chen', name: '陈默', gender: 'male', outfit: 'turtleneck', hairStyle: 'short', voice: 'male-lead' },
      { id: 'nova', name: '诺娃', type: 'ai', avatarStyle: 'humanoid', gender: 'female', voice: 'ai' }
    ],
    scenes: [
      {
        title: '总裁办公室对峙',
        setting: 'executive-office',
        mood: 'tense',
        prop: { kind: 'evidence-stamp', title: '撤回日志', lines: [{ label: '时间', text: '02:14 越权删除', tone: 'danger' }] },
        beats: [
          { speaker: 'lin', target: 'chen', text: '这份撤回记录，你怎么解释？', blocking: 'enter-left', action: 'slam-desk', emotion: 'angry' },
          { speaker: 'chen', target: 'lin', text: '别血口喷人，系统自己回滚的。', blocking: 'step-back', action: 'look-away', emotion: 'anxious' }
        ]
      },
      {
        title: '数字人取证',
        setting: 'apartment-living',
        mood: 'dramatic',
        beats: [
          { speaker: 'nova', target: 'lin', text: '指纹哈希指向昨晚的管理员终端。', blocking: 'lean-in', action: 'hold-document', emotion: 'determined' }
        ]
      },
      {
        title: '医院走廊真相',
        setting: 'hospital-corridor',
        mood: 'hopeful',
        beats: [
          { speaker: 'lin', target: 'chen', text: '天亮前把真话补上，还来得及。', blocking: 'step-closer', action: 'drink-coffee', emotion: 'relieved' }
        ]
      }
    ]
  });

  assert.equal(charDrama.visualStyle, 'urban-webtoon');
  assert.equal(charDrama.dramaMode, 'character');
  assert.equal(charDrama.characters[2].avatarStyle, 'humanoid');
  assert.equal(charDrama.scenes[0].beats[0].blocking, 'enter-left');
  // Auto-director in character mode avoids full-stage / kinetic-title
  for (const sc of charDrama.scenes) {
    for (const b of sc.beats) {
      assert.notEqual(b.shot, 'full-stage');
      assert.notEqual(b.shot, 'kinetic-title');
    }
  }

  const compiled = await compileDrama(charDrama, { voiceMode: 'silent', imageMode: 'illustrated' });
  assert.equal(compiled.timeline.imageSummary.visualStyle, 'urban-webtoon');
  const html = renderDramaMasterHtml(compiled);
  assert.match(html, /computeBlockingTransform/);
  assert.match(html, /drawDigitalHumanAi/);
  assert.match(html, /drawKeyframeBackdrop/);
  assert.match(html, /urban-webtoon/);

  // Clean character drama should NOT trigger TEXT_CARD_OVERLOAD
  const cleanDiag = computeDeterministicDramaDiagnostics(charDrama, compiled.timeline, { genre: 'workplace-reversal' });
  assert.ok(!cleanDiag.findings.some((f) => f.code === 'TEXT_CARD_OVERLOAD'));

  // Heavy text-card PPT drama in character mode SHOULD trigger TEXT_CARD_OVERLOAD
  const pptOverloadSpec = normalizeDramaSpec({
    title: '文字卡片过多测试',
    dramaMode: 'character',
    genre: 'workplace-reversal',
    characters: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }],
    scenes: [
      { title: '幕一', prop: { kind: 'architecture', title: '图1', lines: [{ text: '1' }, { text: '2' }] }, beats: [{ speaker: 'a', text: '看架构。', shot: 'full-stage' }] },
      { title: '幕二', prop: { kind: 'flowchart', title: '图2', lines: [{ text: '1' }, { text: '2' }] }, beats: [{ speaker: 'b', text: '看流程。', shot: 'full-stage' }] },
      { title: '幕三', prop: { kind: 'metric-board', title: '图3', lines: [{ text: '1' }, { text: '2' }] }, beats: [{ speaker: 'a', text: '看指标。', shot: 'kinetic-title' }] }
    ]
  });
  const overloadDiag = computeDeterministicDramaDiagnostics(pptOverloadSpec, null, { genre: 'workplace-reversal' });
  assert.ok(overloadDiag.findings.some((f) => f.code === 'TEXT_CARD_OVERLOAD'));
});

test('character consistency: fine-grained visual identity, auto-contrast, Character Bible cross-episode hydration, reference-locked AI pipeline, and drama.visual_review', async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-drama-consistency-'));
  await mkdir(join(workspace, 'artifacts'), { recursive: true });
  await mkdir(join(workspace, 'docs', 'characters'), { recursive: true });
  t.after(() => rm(workspace, { recursive: true, force: true }));

  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=',
    'base64'
  );

  // 1. Fine-grained character visual identity + deterministic seed + auto-contrast differentiation
  const specFine = normalizeDramaSpec({
    title: '第一集：雨夜暗号',
    visualStyle: 'cinematic-real',
    characters: [
      { id: 'su', name: '苏晚', gender: 'female', outfit: 'trench', hairStyle: 'ponytail', hairColor: 'chestnut', skinTone: 'porcelain', eyeColor: 'amber', ageGroup: 'adult', faceShape: 'sharp', accessory: 'earrings', appearance: '28yo woman in camel trench coat, chestnut ponytail, gold drop earrings' },
      { id: 'lin', name: '林月', gender: 'female', outfit: 'trench', hairStyle: 'ponytail' },
      { id: 'lin2', name: '林影', gender: 'female', outfit: 'trench', hairStyle: 'ponytail' }
    ],
    scenes: [
      { title: '天台', setting: 'city-rooftop', beats: [{ speaker: 'su', target: 'lin', text: '把备份交出来。' }] }
    ]
  });
  assert.equal(specFine.characters[0].hairColor, 'chestnut');
  assert.equal(specFine.characters[0].skinTone, 'porcelain');
  assert.equal(specFine.characters[0].eyeColor, 'amber');
  assert.equal(specFine.characters[0].faceShape, 'sharp');
  assert.equal(specFine.characters[0].accessory, 'earrings');
  assert.ok(Number.isInteger(specFine.characters[0].seed) && specFine.characters[0].seed >= 100000);
  // Colliding lin & lin2 auto-differentiated by hairColor
  assert.notEqual(specFine.characters[1].hairColor, specFine.characters[2].hairColor);
  const dna = buildCanonicalCharacterDna(specFine.characters[0]);
  assert.match(dna, /chestnut ponytail hair/i);
  assert.match(dna, /amber eyes/i);
  assert.match(dna, /earrings/i);
  const sheetPrompt = buildCharacterSheetPrompt(specFine.characters[0], specFine);
  assert.match(sheetPrompt, /character reference portrait sheet/i);

  // 2. Reference-locked 2-stage AI pipeline: Stage A character portrait + Stage B reference-conditioned scene + 400 fallback
  const twoActSpec = normalizeDramaSpec({
    title: '双幕锁脸测试',
    visualStyle: 'anime-cinema',
    characters: [
      { id: 'su', name: '苏晚', gender: 'female', outfit: 'trench', hairColor: 'chestnut', appearance: '28yo woman in camel trench coat' },
      { id: 'gu', name: '顾沉', gender: 'male', outfit: 'blazer', hairColor: 'silver', ageGroup: 'mature', accessory: 'scarf' }
    ],
    scenes: [
      { title: '第一幕', setting: 'city-rooftop', beats: [{ speaker: 'su', target: 'gu', text: '别装了。' }] },
      { title: '第二幕', setting: 'rainy-alley', beats: [{ speaker: 'gu', target: 'su', text: '证据在我这儿。' }] }
    ]
  });

  const apiBodies = [];
  const refLockedRes = await resolveDramaVisualAssets(twoActSpec, {
    imageMode: 'ai',
    generateCharacterSheets: 'on',
    networkAuthorized: true,
    env: {
      DDA_IMAGE_BASE_URL: 'https://api.siliconflow.cn/v1',
      DDA_IMAGE_API_KEY: 'sk-test',
      DDA_IMAGE_MODEL: 'Kwai-Kolors/Kolors'
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      apiBodies.push(body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ b64_json: tinyPng.toString('base64') }] })
      };
    }
  });
  // 2 recurring leads generated in Stage A + 2 scenes conditioned in Stage B = 4 calls
  assert.equal(refLockedRes.characterSheetCount, 2);
  assert.equal(refLockedRes.generatedCount, 2);
  assert.equal(refLockedRes.referenceConditionedCount, 2);
  assert.equal(refLockedRes.seedLocked, true);
  assert.equal(refLockedRes.generatedCharacterRefFiles.length, 2);
  // Stage B scene requests must carry image + image_urls + seed
  const sceneReqs = apiBodies.filter((b) => typeof b.image === 'string');
  assert.equal(sceneReqs.length, 2);
  assert.ok(sceneReqs.every((b) => Number.isInteger(b.seed) && Array.isArray(b.image_urls) && b.image_urls.length === 2));

  // Verify graceful 400 fallback when provider rejects reference fields
  let fallbackRetries = 0;
  const fallbackRes = await resolveDramaVisualAssets(twoActSpec, {
    imageMode: 'ai',
    generateCharacterSheets: 'off',
    networkAuthorized: true,
    env: {
      DDA_IMAGE_BASE_URL: 'https://api.example.com/v1',
      DDA_IMAGE_API_KEY: 'sk-test',
      DDA_IMAGE_MODEL: 'plain-model'
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.seed !== undefined || body.image !== undefined) {
        fallbackRetries += 1;
        return { ok: false, status: 400, json: async () => ({ error: 'unsupported param' }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: tinyPng.toString('base64') }] }) };
    }
  });
  assert.equal(fallbackRetries, 2);
  assert.equal(fallbackRes.generatedCount, 2);

  // 3. End-to-end Episode 1 saveToCharacterBible -> drama.character_bible check -> Episode 2 auto-hydration + drama.visual_review
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: workspace });
  const registry = createToolRegistry({ allowSideEffects: true });
  const mockVisionReviewer = async ({ customContent, reason }) => {
    assert.equal(reason, 'drama-visual-review');
    assert.ok(customContent.some((b) => b.type === 'input-image'));
    return {
      reviewerModel: 'deepseek-v4.1-flash',
      rawText: JSON.stringify({
        status: 'REVISE',
        score: 76,
        consistencyScore: 72,
        summary: '第 2 幕顾沉发色略偏浅，建议重绘第 2 幕保持一致。',
        findings: [
          { scene: 2, severity: 'high', category: 'character-drift', characterId: 'gu', issue: '第 2 幕顾沉发色与第 1 幕不一致', suggestedPatch: '使用 drama.patch({ regenerateScenes: [2] }) 重新生成第 2 幕。' }
        ],
        regenerateScenes: [2]
      })
    };
  };
  mockVisionReviewer.checkAvailability = () => ({ available: true });

  registerDramaTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] }),
    visionReviewer: mockVisionReviewer
  });

  const ep1 = await registry.invoke('drama.build', {
    path: 'artifacts/ep1.html',
    voiceMode: 'silent',
    imageMode: 'illustrated',
    saveToCharacterBible: true,
    characterBiblePath: 'docs/characters/character-bible.json',
    verify: false,
    spec: {
      title: '第一集：雨夜天台',
      visualStyle: 'cinematic-real',
      characters: [
        { id: 'su', name: '苏晚', gender: 'female', voice: 'female-lead', outfit: 'trench', hairStyle: 'ponytail', hairColor: 'chestnut', skinTone: 'porcelain', eyeColor: 'amber', accessory: 'earrings', appearance: '28yo woman in camel trench coat' },
        { id: 'gu', name: '顾沉', gender: 'male', voice: 'male-lead', outfit: 'blazer', hairStyle: 'short', hairColor: 'silver', ageGroup: 'mature', faceShape: 'sharp', accessory: 'scarf' }
      ],
      scenes: [
        { title: '天台对峙', setting: 'city-rooftop', beats: [{ speaker: 'su', target: 'gu', text: '把记录交出来。' }] },
        { title: '暗巷反击', setting: 'rainy-alley', beats: [{ speaker: 'gu', target: 'su', text: '真凶不是我。' }] }
      ]
    }
  });
  assert.equal(ep1.ok, true);
  assert.equal(ep1.characterBible?.saved, true);
  assert.equal(ep1.characterBible?.characterCount, 2);

  // Query Character Bible + check drift
  const bibleList = await registry.invoke('drama.character_bible', { action: 'list' });
  assert.equal(bibleList.ok, true);
  assert.equal(bibleList.found, true);
  assert.equal(bibleList.characterCount, 2);

  const bibleCheck = await registry.invoke('drama.character_bible', {
    action: 'check',
    characters: [{ id: 'su', name: '苏晚', outfit: 'hoodie', hairColor: 'blonde' }]
  });
  assert.equal(bibleCheck.consistent, false);
  assert.equal(bibleCheck.driftCount, 1);
  assert.equal(bibleCheck.drifts[0].code, 'CHARACTER_BIBLE_DRIFT');

  // Episode 2 passes ONLY characterIds: ['su', 'gu'] -> automatically hydrated from Character Bible!
  const ep2 = await registry.invoke('drama.build', {
    path: 'artifacts/ep2.html',
    voiceMode: 'silent',
    imageMode: 'illustrated',
    verify: false,
    spec: {
      title: '第二集：黎明反转',
      characterIds: ['su', 'gu'],
      scenes: [
        { title: '总裁室摊牌', setting: 'executive-office', beats: [{ speaker: 'su', target: 'gu', text: '真相就在这份日志里。' }] },
        { title: '医院走廊', setting: 'hospital-corridor', beats: [{ speaker: 'gu', target: 'su', text: '谢谢你信我。' }] }
      ]
    }
  });
  assert.equal(ep2.ok, true);
  assert.deepEqual(ep2.characterBible?.matchedIds, ['su', 'gu']);
  assert.equal(ep2.characterCount, 2);
  const ep2Html = await readFile(join(workspace, 'artifacts', 'ep2.html'), 'utf8');
  assert.match(ep2Html, /"hairColor":"chestnut"/);
  assert.match(ep2Html, /"accessory":"earrings"/);
  assert.match(ep2Html, /"accessory":"scarf"/);

  // Run drama.visual_review with Playwright capture + mock VLM consistency critic
  const visReview = await registry.invoke('drama.visual_review', {
    path: 'artifacts/ep2.html',
    focus: '检查顾沉跨幕发色是否一致'
  });
  assert.equal(visReview.ok, true);
  assert.equal(visReview.mode, 'vlm+deterministic');
  assert.equal(visReview.capturedSceneCount, 2);
  assert.equal(visReview.layoutAudit.ok, true);
  assert.equal(visReview.status, 'REVISE');
  assert.equal(visReview.consistencyScore, 72);
  assert.deepEqual(visReview.regenerateScenes, [2]);
});

test('cinema-grade short-drama upgrades: extreme-close-up, dutch-angle, interrupt cadence, emphasis, cliffhanger, convolution reverb, and tensionCurve diagnostics', async () => {
  // 1. Plan with powerReversal + cliffhanger
  const plan = planDramaScript({
    title: '凌晨三点的第二份录音',
    genre: 'workplace-reversal',
    visualStyle: 'cinematic-real',
    incitingHook: '凌晨两点，安全审计官苏晚发现董事长签字页被悄然篡改。',
    coreConflict: '苏晚要在明早开盘前揪出内鬼 vs. 顾沉试图封锁服务器掩盖真相。',
    climaxTwist: '真正的删除指令来自顾沉副手伪造的生物指纹。',
    powerReversal: '原本处于被动的苏晚亮出离线备份哈希，当场反客为主。',
    payoffLine: '天亮之前，谁都别想删掉真相。',
    cliffhanger: '下集预告：备份服务器里，竟然多出了一段三年前的录音……',
    characters: [
      { id: 'su', name: '苏晚', role: '安全审计官', desire: '查清真相', flawOrStance: '绝不妥协', voiceHabit: '短句追问' },
      { id: 'gu', name: '顾沉', role: '首席执行官', desire: '稳住上市', flawOrStance: '先保大局', voiceHabit: '压迫反问' }
    ],
    acts: [
      { title: '雨夜对峙', dramaticGoal: '抛出篡改证据', conflictTurn: '顾沉反指苏晚越权', visualAction: '天台亮出日志' },
      { title: '极速抢白', dramaticGoal: '逼出真正幕后', conflictTurn: '指纹比对瞬间反转', visualAction: '极特写眼神交锋' },
      { title: '黎明翻盘', dramaticGoal: '锁定真相留钩子', conflictTurn: '新录音线索浮现', visualAction: '总裁室落地窗晨光' }
    ]
  });
  assert.equal(plan.readyToBuild, true);
  assert.match(plan.blueprintMarkdown, /局势\/权力逆转/);
  assert.match(plan.blueprintMarkdown, /尾钩\/下集悬念/);

  // 2. Spec with interrupt, emphasis, extreme-close-up, low-angle, dutch-left, dramatic-push, new SFX, cliffhanger
  const cinemaSpec = normalizeDramaSpec({
    title: '凌晨三点的第二份录音',
    visualStyle: 'cinematic-real',
    dramaMode: 'character',
    genre: 'workplace-reversal',
    cliffhanger: '下集预告：备份服务器里，竟然多出了一段三年前的录音……',
    characters: [
      { id: 'su', name: '苏晚', role: '安全审计官', gender: 'female', outfit: 'trench', hairStyle: 'long', hairColor: 'chestnut', skinTone: 'porcelain', eyeColor: 'amber', accessory: 'earrings' },
      { id: 'gu', name: '顾沉', role: '首席执行官', gender: 'male', outfit: 'blazer', hairStyle: 'side-part', hairColor: 'silver', skinTone: 'honey', ageGroup: 'mature', faceShape: 'sharp', accessory: 'scarf' }
    ],
    scenes: [
      {
        title: '雨夜对峙',
        setting: 'city-rooftop',
        mood: 'tense',
        beats: [
          { speaker: 'su', target: 'gu', text: '凌晨两点，谁动了「审计日志」？', emphasis: ['审计日志'], shot: 'two-shot', blocking: 'step-closer', action: 'hold-document', emotion: 'determined', sfx: 'phone-ping' },
          { speaker: 'gu', target: 'su', text: '你越权查我——', interrupt: true, shot: 'low-angle', camera: 'dutch-left', emotion: 'angry', action: 'slam-desk' }
        ]
      },
      {
        title: '高潮反转',
        setting: 'executive-office',
        mood: 'alert',
        beats: [
          { speaker: 'su', target: 'gu', text: '别动！指纹是伪造的。', emphasis: ['伪造'], shot: 'extreme-close-up', camera: 'dramatic-push', emotion: 'shocked', sfx: 'riser', impactText: '真相反转' }
        ]
      }
    ]
  });
  // Interrupt beat gets snappy 0.10s pause; slam-desk auto-infers 'slam' SFX; cliffhanger wired to endCard
  assert.equal(cinemaSpec.scenes[0].beats[1].interrupt, true);
  assert.equal(cinemaSpec.scenes[0].beats[1].pauseAfterSec, 0.10);
  assert.equal(cinemaSpec.scenes[0].beats[1].sfx, 'slam');
  assert.equal(cinemaSpec.scenes[1].beats[0].shot, 'extreme-close-up');
  assert.equal(cinemaSpec.scenes[1].beats[0].camera, 'dramatic-push');
  assert.equal(cinemaSpec.endCard?.cliffhanger, '下集预告：备份服务器里，竟然多出了一段三年前的录音……');

  const compiled = await compileDrama(cinemaSpec, { voiceMode: 'silent', imageMode: 'illustrated' });
  const html = renderDramaMasterHtml(compiled);
  assert.match(html, /createCinemaReverbImpulse/);
  assert.match(html, /drawCharacterIntroSuper/);
  assert.match(html, /drawForegroundAtmosphere/);
  assert.match(html, /shadeHex/);
  assert.match(html, /未完待续 · 下集悬念/);

  // 3. Tension curve & FLAT_TENSION_ARC / UNIFORM_DIALOGUE_CADENCE diagnostics
  const richDiag = computeDeterministicDramaDiagnostics(cinemaSpec, compiled.timeline, { genre: 'workplace-reversal' });
  assert.equal(richDiag.metrics.tensionCurve.length, 2);
  assert.ok(richDiag.metrics.tensionCurve[1].tension >= richDiag.metrics.tensionCurve[0].tension);

  const flatSpec = normalizeDramaSpec({
    title: '平淡流水账测试',
    genre: 'workplace-reversal',
    dramaMode: 'character',
    characters: [{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }],
    scenes: [
      { title: '第一幕', mood: 'calm', beats: [
        { speaker: 'a', text: '今天上午我们按部就班把工作完成了。', emotion: 'neutral' },
        { speaker: 'b', text: '下午还有几份常规报告需要整理一下。', emotion: 'neutral' },
        { speaker: 'a', text: '好的那我们等会儿一起核对一下表格。', emotion: 'neutral' },
        { speaker: 'b', text: '没问题表格我已经提前发到邮箱里了。', emotion: 'neutral' }
      ] },
      { title: '第二幕', mood: 'calm', beats: [
        { speaker: 'a', text: '刚才我仔细看了一下各项数据都正常。', emotion: 'neutral' },
        { speaker: 'b', text: '那就按照原来的计划继续推进项目吧。', emotion: 'neutral' },
        { speaker: 'a', text: '明天早上九点我们再开个例会同步下。', emotion: 'neutral' }
      ] },
      { title: '第三幕', mood: 'calm', beats: [
        { speaker: 'b', text: '今天的工作就先告一段落早点休息吧。', emotion: 'neutral' },
        { speaker: 'a', text: '好的大家辛苦了明天准时到会议室见。', emotion: 'neutral' },
        { speaker: 'b', text: '再见明天见路上注意安全早点回家吧。', emotion: 'neutral' }
      ] }
    ]
  });
  const flatDiag = computeDeterministicDramaDiagnostics(flatSpec, null, { genre: 'workplace-reversal' });
  const flatCodes = new Set(flatDiag.findings.map((f) => f.code));
  assert.ok(flatCodes.has('FLAT_TENSION_ARC'));
  assert.ok(flatCodes.has('UNIFORM_DIALOGUE_CADENCE'));
});

test('pure-human drama mode eliminates AI orbs/UI text boxes, model-config validates imageGeneration, and drama-image supports SiliconFlow/Seedream/gpt-image-1 + multi-shot beats', async () => {
  // 1. model-config.mjs imageGeneration validation & pass-through
  const validCfg = validateModelConfig({
    schemaVersion: '1.0',
    provider: 'openai-chat',
    protocol: 'chat-completions',
    model: 'deepseek-v4.1-flash',
    apiKeyEnv: 'DEEPSEEK_API_KEY',
    imageGeneration: {
      enabled: true,
      baseURL: 'https://api.siliconflow.cn/v1',
      model: 'Kwai-Kolors/Kolors',
      apiKeyEnv: 'SILICONFLOW_API_KEY',
      refMode: 'auto'
    }
  });
  assert.equal(validCfg.imageGeneration.model, 'Kwai-Kolors/Kolors');
  const resolvedCfg = resolveModelConfig({ fileConfig: validCfg, env: {} });
  assert.equal(resolvedCfg.imageGeneration.baseURL, 'https://api.siliconflow.cn/v1');
  assert.throws(
    () => validateModelConfig({ imageGeneration: { baseURL: 'ftp://bad.example.com' } }),
    /MODEL_CONFIG_INVALID_FIELD:imageGeneration\.baseURL/
  );
  assert.throws(
    () => validateModelConfig({ imageGeneration: { apiKeyEnv: '123-BAD' } }),
    /MODEL_CONFIG_INVALID_FIELD:imageGeneration\.apiKeyEnv/
  );

  // 2. resolveDramaImageTarget resolves from imageConfig + resolveSecret + vendor defaults
  const sfTarget = resolveDramaImageTarget({
    imageMode: 'auto',
    imageConfig: validCfg.imageGeneration,
    resolveSecret: (envName) => (envName === 'SILICONFLOW_API_KEY' ? 'sk-sf-test' : ''),
    env: {}
  });
  assert.equal(sfTarget.host, 'api.siliconflow.cn');
  assert.equal(sfTarget.model, 'Kwai-Kolors/Kolors');
  assert.equal(sfTarget.apiKey, 'sk-sf-test');

  const seedreamTarget = resolveDramaImageTarget({
    imageMode: 'auto',
    imageConfig: { enabled: true, baseURL: 'https://ark.cn-beijing.volces.com/api/v3', apiKeyEnv: 'ARK_API_KEY' },
    resolveSecret: (envName) => (envName === 'ARK_API_KEY' ? 'ark-secret-1' : ''),
    env: {}
  });
  assert.equal(seedreamTarget.model, 'doubao-seedream-3-0-t2i-250415');

  // 3. SiliconFlow response format (`images: [{ url }]`, no `response_format`) + multi-shot turning-point beat keyframe
  const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const tinyPngBytes = Buffer.from(tinyPngB64, 'base64');
  const sfCalls = [];
  const mockSiliconFlowFetch = async (url, init = {}) => {
    if (String(url).startsWith('https://cdn.siliconflow.cn/')) {
      return new Response(tinyPngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
    }
    const parsedBody = JSON.parse(String(init.body || '{}'));
    sfCalls.push({ url: String(url), body: parsedBody });
    // SiliconFlow rejects response_format; assert we did NOT send it
    assert.equal(parsedBody.response_format, undefined);
    assert.ok(parsedBody.image_size);
    return new Response(JSON.stringify({
      images: [{ url: `https://cdn.siliconflow.cn/img-${sfCalls.length}.png` }]
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  // 4. Pure-human mode enforcement on v11-style orb + 5 UI prop text boxes + identical night-office scenes
  const v11LikeRaw = {
    title: '凌晨两点的最后一道闸',
    dramaMode: 'pure-human',
    visualStyle: 'cinematic-real',
    genre: 'workplace-reversal',
    characters: [
      { id: 'lin', name: '林澈', role: '后端主程', gender: 'male', outfit: 'hoodie', voice: 'male-lead' },
      { id: 'dda', name: 'dda', role: '安全顾问', type: 'ai', avatarStyle: 'orb', hairStyle: 'ai-core', outfit: 'hologram', voice: 'ai' }
    ],
    scenes: [
      {
        title: '第一幕 告警',
        setting: 'night-office',
        mood: 'tense',
        prop: { kind: 'alert', title: 'CI 失败', lines: [{ text: '构建中断' }, { text: '02:14' }] },
        beats: [
          { speaker: 'lin', target: 'dda', text: '直接改完上线，出了事我扛！', emotion: 'angry', shot: 'prop-insert', callout: 'URGENT', impactText: '直接改！' },
          { speaker: 'dda', target: 'lin', text: '口头授权不算授权。', emotion: 'determined', shot: 'full-stage', callout: 'FAIL CLOSED' },
          { speaker: 'lin', target: 'dda', text: '你连我都拦？', emotion: 'shocked', shot: 'close-up' }
        ]
      },
      {
        title: '第二幕 审批',
        setting: 'night-office',
        mood: 'dramatic',
        prop: { kind: 'approval-card', title: 'ActionIntent', lines: [{ text: 'build.yml' }, { text: '10分钟' }] },
        beats: [
          { speaker: 'dda', target: 'lin', text: '先看证据，再决定签不签。', emotion: 'determined', shot: 'prop-insert' },
          { speaker: 'lin', target: 'dda', text: '行，把差异拿给我看。', emotion: 'thinking', shot: 'two-shot' }
        ]
      },
      {
        title: '第三幕 天亮',
        setting: 'night-office',
        mood: 'hopeful',
        prop: { kind: 'diff', title: 'Verifier', lines: [{ text: '+ cache-key' }, { text: 'PASS' }] },
        beats: [
          { speaker: 'lin', target: 'dda', text: '以前我盯着它，现在我核对它。', emotion: 'relieved', shot: 'kinetic-title' }
        ]
      }
    ]
  };

  const pureSpec = normalizeDramaSpec(v11LikeRaw);
  assert.equal(pureSpec.dramaMode, 'pure-human');
  // Zero AI orbs, zero hologram outfits, 100% human actors
  for (const ch of pureSpec.characters) {
    assert.equal(ch.type, 'human');
    assert.equal(ch.avatarStyle, 'humanoid');
    assert.notEqual(ch.hairStyle, 'ai-core');
    assert.notEqual(ch.outfit, 'hologram');
  }
  // Scene- & beat-adaptive text staging:
  // - Scene 1 has 3 beats with prop -> ONLY key evidence/verdict beats show prop, pure reaction beat (s1b3 "你连我都拦？") stays clean!
  assert.equal(pureSpec.scenes[0].beats[2].showProp, false);
  // - Scene 2 has 2 beats with prop -> ONLY the evidence beat (s2b1) shows prop, pure dialogue beat (s2b2) stays clean!
  assert.equal(pureSpec.scenes[1].beats[0].showProp, true);
  assert.equal(pureSpec.scenes[1].beats[1].showProp, false);
  // - kinetic-title is always remapped to a human shot in pure-human mode
  assert.notEqual(pureSpec.scenes[2].beats[0].shot, 'kinetic-title');
  // - Drama-wide callouts (<=3) and impactText (<=2) are preserved selectively within budget
  const totalCallouts = pureSpec.scenes.flatMap((s) => s.beats).filter((b) => Boolean(b.callout)).length;
  const totalImpacts = pureSpec.scenes.flatMap((s) => s.beats).filter((b) => Boolean(b.impactText)).length;
  assert.ok(totalCallouts >= 1 && totalCallouts <= 3);
  assert.ok(totalImpacts >= 1 && totalImpacts <= 2);

  // Auto-diegetic micro-clue synthesis on prop-less v12-style script beats that reference concrete text proof
  const v12PropLess = normalizeDramaSpec({
    title: '先问我，再动手',
    dramaMode: 'pure-human',
    characters: [
      { id: 'lin', name: '林澈', gender: 'male' },
      { id: 'su', name: '苏敏', gender: 'female' }
    ],
    scenes: [
      {
        title: '半夜的备份',
        timecode: '02:14',
        beats: [
          { speaker: 'su', text: '林澈，备份目录怎么空了？', emotion: 'anxious' },
          { speaker: 'lin', text: '上周那个全自动的，半夜又动手了。', emotion: 'angry' }
        ]
      },
      {
        title: '口头授权不算数',
        timecode: '03:02',
        beats: [
          { speaker: 'lin', text: '别走流程了！直接改！', emotion: 'angry' },
          { speaker: 'narrator', text: '驳回。口头授权，不能替代逐项审批。', emotion: 'determined' },
          { speaker: 'lin', text: '你连我都信不过？', emotion: 'shocked' }
        ]
      },
      {
        title: '核对一行',
        timecode: '03:10',
        beats: [
          { speaker: 'narrator', text: '改动只有一行：缓存键。请核 diff。', emotion: 'neutral' },
          { speaker: 'lin', text: '以前我盯着它，现在我核对它。', emotion: 'relieved' }
        ]
      }
    ]
  });
  // Pure dialogue scene stays 100% prop-free
  assert.equal(v12PropLess.scenes[0].beats[0].autoClue, undefined);
  assert.equal(v12PropLess.scenes[0].beats[1].autoClue, undefined);
  // Concrete rejection & 1-line diff beats get crisp single-beat autoClue cards, while adjacent human reactions stay clean
  assert.equal(v12PropLess.scenes[1].beats[1].autoClue?.kind, 'evidence-stamp');
  assert.equal(v12PropLess.scenes[1].beats[2].autoClue, undefined);
  assert.equal(v12PropLess.scenes[2].beats[0].autoClue?.kind, 'diff');
  assert.equal(v12PropLess.scenes[2].beats[1].autoClue, undefined);
  // Auto-diversified settings across monotonous identical night-office scenes
  const distinctSettings = new Set(pureSpec.scenes.map((s) => s.setting));
  assert.ok(distinctSettings.size >= 3, `expected >=3 settings, got ${[...distinctSettings].join(',')}`);

  // Resolve visual assets via mock SiliconFlow fetch and verify scene + turning-point beat keyframes
  const vis = await resolveDramaVisualAssets(pureSpec, {
    imageMode: 'auto',
    imageConfig: validCfg.imageGeneration,
    resolveSecret: (envName) => (envName === 'SILICONFLOW_API_KEY' ? 'sk-sf-test' : ''),
    generateCharacterSheets: false,
    networkAuthorized: true,
    fetchImpl: mockSiliconFlowFetch,
    env: {}
  });
  assert.equal(vis.engine, 'ai-images');
  // 3 scenes + 1 turning-point beat (s1b3) = 4 keyframes
  assert.equal(vis.generatedCount, 4);
  assert.ok(vis.imagesByKey['scene-1']?.startsWith('data:image/png;base64,'));
  assert.ok(vis.imagesByKey['s1b3']?.startsWith('data:image/png;base64,'));
  assert.ok(shortDramaWorkflow.workflow.instructions.length < 4000);
});

test('enhanced character aesthetics: new hairstyles/outfitColor, appearance hints, articulated arms/characterRefs rendering, and AI negative_prompt + vendor fallback', async () => {
  // 1. Hair style aliases, outfitColor, Character Bible round-trip, and appearance hints
  const normInput = normalizeDramaBuildInput({
    path: 'artifacts/aesthetics.html',
    spec: {
      title: '高颜值角色升级测试',
      characters: [
        { id: 'su', name: '苏敏', gender: 'female', hairStyle: 'long-wavy', hairColor: 'chestnut', outfit: 'shirt', outfitColor: 'ivory', appearance: '28岁女性工程师，浅色衬衫，波浪长发' },
        { id: 'zhou', name: '老周', gender: 'male', hairStyle: 'side-part', hairColor: 'silver', ageGroup: 'mature', outfit: 'blazer', glasses: true, appearance: '45岁男性安全负责人，深灰西装外套，短发微白，金丝眼镜' },
        { id: 'lin', name: '林澈', gender: 'male', hairStyle: 'wolf-cut', outfit: 'hoodie', appearance: '30岁男性工程师，深色连帽卫衣，黑眼圈，胡茬' }
      ],
      scenes: [{ title: '开场', beats: [{ speaker: 'su', target: 'lin', text: '先把日志拿出来看看。' }] }]
    }
  });
  assert.equal(normInput.spec.characters[0].hairStyle, 'wavy');
  assert.equal(normInput.spec.characters[2].hairStyle, 'textured');

  const spec = normalizeDramaSpec(normInput.spec);
  assert.equal(spec.characters[0].outfitColor, 'ivory');
  assert.equal(inferAppearanceVisualHints(spec.characters[0]).outfitTone, 'ivory');
  assert.equal(inferAppearanceVisualHints(spec.characters[1]).outfitTone, 'charcoal');
  assert.equal(inferAppearanceVisualHints(spec.characters[1]).saltAndPepper, true);
  assert.equal(inferAppearanceVisualHints(spec.characters[1]).rimlessGlasses, true);
  assert.equal(inferAppearanceVisualHints(spec.characters[2]).stubble, true);

  const bible = mergeCharactersIntoBible(null, spec);
  assert.equal(bible.characters.find((c) => c.id === 'su')?.outfitColor, 'ivory');
  const hydrated = hydrateSpecFromCharacterBible({
    title: '第二集',
    characterIds: ['su'],
    scenes: [{ title: '续集', beats: [{ speaker: 'su', text: '继续查。' }] }]
  }, bible, { lockVisualIdentity: true });
  assert.equal(hydrated.spec.characters[0].outfitColor, 'ivory');

  // 2. Render all 4 visualStyles and all 15 actions in headless Playwright with zero page errors & zero external requests
  const allActionsSceneBeats = DRAMA_ACTIONS.slice(0, 12).map((act, idx) => ({
    speaker: idx % 3 === 0 ? 'su' : (idx % 3 === 1 ? 'zhou' : 'lin'),
    target: idx % 3 === 0 ? 'lin' : 'su',
    text: `动作测试 ${act}。`,
    action: act,
    emotion: idx % 2 === 0 ? 'determined' : 'thinking',
    shot: idx % 3 === 0 ? 'two-shot' : (idx % 3 === 1 ? 'close-up' : 'over-shoulder'),
    pauseAfterSec: 0.15
  }));
  const remainingActionBeats = DRAMA_ACTIONS.slice(12).map((act) => ({
    speaker: 'su',
    target: 'zhou',
    text: `动作测试 ${act}。`,
    action: act,
    emotion: 'relieved',
    shot: 'medium',
    pauseAfterSec: 0.15
  }));
  for (const style of DRAMA_VISUAL_STYLES) {
    const compiled = await compileDrama({
      title: `画风验收-${style}`,
      visualStyle: style,
      dramaMode: 'pure-human',
      characters: normInput.spec.characters,
      scenes: [
        { title: '全动作一', setting: 'night-office', beats: allActionsSceneBeats },
        { title: '全动作二', setting: 'morning-office', beats: remainingActionBeats }
      ]
    }, { voiceMode: 'silent', imageMode: 'illustrated' });
    const html = renderDramaMasterHtml(compiled);
    assert.match(html, /drawArticulatedArm/);
    assert.match(html, /drawSculptedHand/);
    assert.match(html, /loadedCharRefs/);
    assert.doesNotMatch(html, /https?:\/\//i);
    if (style === 'cinematic-real' || style === 'anime-cinema') {
      const check = await verifyDramaMasterHtml(html, {
        width: compiled.spec.width,
        height: compiled.spec.height,
        durationSec: compiled.timeline.totalDurationSec
      });
      assert.equal(check.status, 'PASS', `${style}: ${JSON.stringify(check)}`);
      assert.equal(check.pageErrorCount, 0);
      assert.equal(check.externalRequestCount, 0);
    }
  }

  // 3. AI image prompt polish, vendor-matched secret fallback, and SiliconFlow/DashScope negative_prompt
  const dnaLin = buildCanonicalCharacterDna(spec.characters[2]);
  assert.match(dnaLin, /handsome/i);
  assert.doesNotMatch(dnaLin, /黑眼圈/);
  const sfAutoKey = resolveDramaImageTarget({
    imageMode: 'ai',
    imageConfig: { enabled: true, baseURL: 'https://api.siliconflow.cn/v1', apiKeyEnv: 'DDA_IMAGE_API_KEY' },
    resolveSecret: (envName) => (envName === 'SILICONFLOW_API_KEY' ? 'sk-sf-fallback' : ''),
    env: {}
  });
  assert.equal(sfAutoKey?.apiKey, 'sk-sf-fallback');
  const inheritedFromMain = resolveDramaImageTarget({
    imageMode: 'ai',
    fallbackModelConfig: { baseURL: 'https://ark.cn-beijing.volces.com/api/v3', apiKeyEnv: 'ARK_API_KEY' },
    resolveSecret: (envName) => (envName === 'ARK_API_KEY' ? 'ark-main-key' : ''),
    env: {}
  });
  assert.equal(inheritedFromMain?.host, 'ark.cn-beijing.volces.com');
  assert.equal(inheritedFromMain?.apiKey, 'ark-main-key');

  let capturedNegPrompt = '';
  const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const sfVis = await resolveDramaVisualAssets(spec, {
    imageMode: 'ai',
    generateCharacterSheets: 'off',
    networkAuthorized: true,
    env: {
      DDA_IMAGE_BASE_URL: 'https://api.siliconflow.cn/v1',
      DDA_IMAGE_API_KEY: 'sk-sf-neg',
      DDA_IMAGE_MODEL: 'Qwen/Qwen-Image'
    },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init.body || '{}'));
      capturedNegPrompt = body.negative_prompt || '';
      return new Response(JSON.stringify({ data: [{ b64_json: tinyPngB64 }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      });
    }
  });
  assert.equal(sfVis.generatedCount, 1);
  assert.equal(capturedNegPrompt, DRAMA_NEGATIVE_PROMPT);
});

test('drama capability upgrades: voice guard/decollision, multi-episode/camera/diversification, mouthpiece diagnostics, inspect & patch ops, and routing', async (t) => {
  // 1. Voice presets, aliases, human guard & auto-decollision
  assert.equal(resolveVoicePreset('unknown-hint', { type: 'human', gender: 'female', role: 'AI产品经理' }).edgeVoice, 'zh-CN-XiaoxiaoNeural');
  assert.equal(resolveVoicePreset('female-calm', { type: 'human', gender: 'female' }).edgeVoice, 'zh-CN-XiaoyiNeural');
  assert.equal(resolveVoicePreset('male-calm', { type: 'human', gender: 'male' }).edgeVoice, 'zh-CN-YunjianNeural');
  assert.equal(resolveVoicePreset('male-young', { type: 'human', gender: 'male' }).edgeVoice, 'zh-CN-YunzeNeural');
  assert.equal(resolveVoicePreset('female-sweet', { type: 'human', gender: 'female' }).edgeVoice, 'zh-CN-XiaochenNeural');

  const pureHumanSpec = normalizeDramaSpec({
    title: '纯真人声线去重测试',
    dramaMode: 'pure-human',
    episodeNumber: 2,
    totalEpisodes: 5,
    recap: '上一集林澈拦截了越权指令，苏敏发现异常日志。',
    characters: [
      { id: 'c1', name: 'dda', role: 'AI智能体负责人', type: 'human', gender: 'female', voice: 'ai', relationships: '与林澈是搭档' },
      { id: 'c2', name: '苏敏', role: '架构师', type: 'human', gender: 'female', relationships: '林澈上级' },
      { id: 'c3', name: '小夏', role: '实习生', type: 'human', gender: 'female' },
      { id: 'c4', name: '林澈', role: '工程师', type: 'human', gender: 'male' }
    ],
    scenes: [
      {
        title: '第一幕',
        setting: 'night-office',
        beats: [
          { speaker: 'c1', target: 'c4', text: '当前状态：已授权工作区，别碰生产库！', shot: 'extreme-close-up', camera: 'dramatic-push' },
          { speaker: 'c4', target: 'c1', text: '等等，为什么报错？', shot: 'close-up', camera: 'dutch-left' }
        ]
      },
      {
        title: '第二幕',
        setting: 'night-office',
        beats: [
          { speaker: 'c2', target: 'c3', text: '先把日志导出来核对。', shot: 'over-shoulder' },
          { speaker: 'c3', target: 'c2', text: '我这就去查！', shot: 'low-angle' }
        ]
      },
      {
        title: '第三幕',
        setting: 'night-office',
        beats: [
          { speaker: 'c4', target: 'c2', text: '找到了，根因在超时配置。', shot: 'two-shot' },
          { speaker: 'c1', target: 'c2', text: 'Verifier 校验完成，PolicyLease 已签发。', shot: 'medium' }
        ]
      }
    ]
  });

  const c1 = pureHumanSpec.characters.find((c) => c.id === 'c1');
  const c2 = pureHumanSpec.characters.find((c) => c.id === 'c2');
  const c3 = pureHumanSpec.characters.find((c) => c.id === 'c3');
  assert.equal(c1.voice, 'female-warm');
  assert.notEqual(resolveVoicePreset(c1.voice, { gender: c1.gender, type: c1.type, role: c1.role }).edgeVoice, 'zh-CN-YunxiaNeural');
  assert.equal(new Set([c1.voice, c2.voice, c3.voice]).size, 3, '3 female humans should get distinct voices');
  assert.equal(c1.relationships, '与林澈是搭档');
  assert.equal(pureHumanSpec.episodeNumber, 2);
  assert.equal(pureHumanSpec.totalEpisodes, 5);
  assert.match(pureHumanSpec.introCard.kicker, /EP 02 \/ 05/);
  assert.equal(pureHumanSpec.recapCard?.isRecap, true);
  assert.match(pureHumanSpec.recapCard?.title, /上一集林澈拦截/);
  // Consecutive 3 identical settings should diversify the middle scene
  assert.notEqual(pureHumanSpec.scenes[1].setting, pureHumanSpec.scenes[0].setting);

  // Forced duplicate voice triggers DUPLICATE_CHARACTER_VOICE warning
  const dupAudit = auditDeterministicCharacterConsistency({
    characters: [
      { id: 'a', name: '甲', type: 'human', gender: 'male', voice: 'male-lead' },
      { id: 'b', name: '乙', type: 'human', gender: 'male', voice: 'male-lead' }
    ],
    scenes: [{ title: 's1', beats: [{ speaker: 'a', text: '你好' }] }]
  });
  assert.ok(dupAudit.some((f) => f.code === 'DUPLICATE_CHARACTER_VOICE'), JSON.stringify(dupAudit));

  // Character Bible persists relationships
  const bible = mergeCharactersIntoBible({ characters: [] }, pureHumanSpec);
  const hydrated = hydrateSpecFromCharacterBible({
    title: 'ep3',
    characters: [{ id: 'c1', name: 'dda', role: '负责人' }],
    scenes: [{ title: 's1', beats: [{ speaker: 'c1', text: '继续' }] }]
  }, bible);
  assert.equal(hydrated.spec.characters[0].relationships, '与林澈是搭档');

  // 2. Multi-camera / recap card in rendered HTML with zero external URLs
  const compiled = await compileDrama(pureHumanSpec, { voiceMode: 'silent', imageMode: 'illustrated' });
  const html = renderDramaMasterHtml(compiled);
  assert.match(html, /dramatic-push/);
  assert.match(html, /dutch-left/);
  assert.match(html, /extreme-close-up/);
  assert.match(html, /前情提要/);
  assert.doesNotMatch(html, /https?:\/\//i);

  // 3. ANTHROPOMORPHIC_PRODUCT_MOUTHPIECE & offline deterministic rewrites/readyPatchOps
  const plan = planDramaScript({
    title: '测试剧',
    genre: 'product-story',
    characters: [{ id: 'dda', name: 'dda', role: '主角', type: 'human' }],
    incitingHook: '告警响了',
    coreConflict: '越权风险',
    climaxTwist: '拦截成功',
    payoffLine: '先问我，再动手'
  });
  assert.ok(plan.issues.some((i) => i.code === 'ANTHROPOMORPHIC_PRODUCT_MOUTHPIECE'), JSON.stringify(plan.issues));

  const detDiag = computeDeterministicDramaDiagnostics(pureHumanSpec, compiled.timeline);
  assert.ok(detDiag.findings.some((f) => f.code === 'ANTHROPOMORPHIC_PRODUCT_MOUTHPIECE'), JSON.stringify(detDiag.findings));

  const rev = await reviewDramaScript({ spec: pureHumanSpec, timeline: compiled.timeline });
  assert.equal(rev.mode, 'deterministic');
  assert.ok(Array.isArray(rev.lineRewrites));
  assert.ok(Array.isArray(rev.readyPatchOps));

  // 4. drama.patch new ops: add_character, move_scene, apply_rewrites
  const patched = applyDramaPatchOps(pureHumanSpec, [
    { op: 'add_character', character: { id: 'c5', name: '老陈', role: '总监', type: 'human', gender: 'male' } },
    { op: 'move_scene', fromScene: 3, toScene: 1 },
    { op: 'apply_rewrites', rewrites: [{ scene: 1, beat: 1, after: '根因已经锁定在超时配置。' }] }
  ]);
  assert.ok(patched.spec.characters.some((c) => c.id === 'c5'));
  assert.equal(patched.spec.scenes[0].title, '第三幕');
  assert.equal(patched.spec.scenes[0].beats[0].text, '根因已经锁定在超时配置。');

  // 4b. Weak-model tool argument normalization for drama.build / drama.patch
  const normBuild = normalizeModelToolArguments('drama.build', { outputPath: 'out.mp4', title: 'T', scenes: [] }, undefined);
  assert.equal(normBuild.args.path, 'out.mp4');
  assert.deepEqual(normBuild.args.spec, { title: 'T', scenes: [] });
  const normPatch = normalizeModelToolArguments('drama.patch', { outputPath: 'out.mp4', ops: { op: 'update_beat', scene: 1, beat: 1, text: 'x' } }, undefined);
  assert.equal(normPatch.args.path, 'out.mp4');
  assert.equal(Array.isArray(normPatch.args.ops), true);
  assert.equal(normPatch.args.ops.length, 1);

  // 5. drama.inspect recovers structured summary from disk HTML on a fresh registry
  const workDir = await mkdtemp(join(tmpdir(), 'dda-drama-inspect-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const htmlPath = join(workDir, 'ep2.html');
  await writeFile(htmlPath, html, 'utf8');
  const registry = createToolRegistry({ allowSideEffects: true });
  registerDramaTools(registry, {
    monitor: new RuntimeSafetyMonitor({ workspaceRoot: workDir }),
    leaseProvider: { canLease: () => false }
  });
  const inspectRes = await registry.invoke('drama.inspect', { path: 'ep2.html' });
  assert.equal(inspectRes.ok, true);
  assert.equal(inspectRes.dramaSummary.sceneCount, 3);
  assert.equal(inspectRes.dramaSummary.characters.length, 4);
  assert.ok(Array.isArray(inspectRes.dramaSummary.tensionCurve));
  assert.equal(inspectRes.dramaSummary.tensionCurve.length, 3);
  assert.equal(inspectRes.dramaSummary.episodeNumber, 2);
  assert.equal(inspectRes.dramaSummary.voiceSummary?.engine, 'silent');

  // 6. Routing guard & workflow validation
  assert.doesNotThrow(() => validateWorkflow(shortDramaWorkflow));
  assert.equal(isDramaCodeOrMetaPrompt('dda做短剧的能力需要提高，提高它'), true);
  assert.equal(isShortDramaAuthoringPrompt('dda做短剧的能力需要提高，提高它'), false);
  assert.equal(isDramaCodeOrMetaPrompt('做一个介绍dda的短剧'), false);
  assert.equal(isShortDramaAuthoringPrompt('做一个介绍dda的短剧'), true);

  const metaToolNames = new Set(['workspace.read', 'workspace.grep', 'drama.build', 'drama.inspect', 'drama.patch', 'drama.plan_script', 'drama.script_review', 'drama.character_bible', 'drama.visual_review']);
  const metaResolved = resolveRoleWorkflows({
    manifests: manifests(),
    prompt: 'dda做短剧的能力需要提高，提高它',
    toolNames: metaToolNames
  });
  assert.ok(metaResolved.executor.refs.includes('coding-workflows:software-engineering'), JSON.stringify(metaResolved.executor.refs));
  assert.equal(metaResolved.executor.refs.includes('drama-workflows:short-drama-authoring'), false);

  const authorResolved = resolveRoleWorkflows({
    manifests: manifests(),
    prompt: '做一个介绍dda的短剧',
    toolNames: metaToolNames
  });
  assert.ok(authorResolved.executor.refs.includes('drama-workflows:short-drama-authoring'), JSON.stringify(authorResolved.executor.refs));
});
