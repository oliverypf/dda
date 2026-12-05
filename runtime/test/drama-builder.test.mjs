import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { CAPABILITIES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { assessRequestRisk } from '../src/controlled-tools.mjs';
import { encodeToolName } from '../src/plugins/model-openai.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';
import { needsProjectTool } from '../src/desktop-workspace.mjs';
import { manifests } from '../src/host/session-environment.mjs';
import {
  matchesWorkflowPrompt,
  resolveRoleWorkflows,
  shortDramaWorkflow,
  validateWorkflow
} from '../src/role-workflows.mjs';
import {
  analyzeAndTrimWav,
  buildLineSsml,
  resolveVoicePreset
} from '../src/drama-voice.mjs';
import {
  auditDramaSpec,
  compileDrama,
  normalizeDramaSpec,
  renderDramaMasterHtml
} from '../src/drama-builder.mjs';
import { inspectVideoContainer } from '../src/drama-renderer.mjs';
import { registerDramaTools } from '../src/drama-tools.mjs';
import { prepareDeliverableVerification } from '../src/deliverable-verifier.mjs';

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
