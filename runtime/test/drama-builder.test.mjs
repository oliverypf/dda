import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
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

  const ssml = buildLineSsml('你好 **dda**', resolveVoicePreset('male-lead'), 'angry');
  assert.match(ssml, /<prosody /);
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
      beats: [
        { speaker: 'a', text: '这是一段非常非常非常非常非常非常非常非常长而且没有任何镜头切换和情绪变化的说明文字用来测试审核警告。', shot: 'medium', emotion: 'neutral' },
        { speaker: 'a', text: '第二句还是同一景别同一情绪。', shot: 'medium', emotion: 'neutral' },
        { speaker: 'a', text: '第三句依然没有任何音效。', shot: 'medium', emotion: 'neutral' },
        { speaker: 'a', text: '第四句依旧平铺直叙。', shot: 'medium', emotion: 'neutral' }
      ]
    }]
  }));
  assert.equal(weakAudit.ok, false);
  assert.ok(weakAudit.warnings.length >= 3);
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
