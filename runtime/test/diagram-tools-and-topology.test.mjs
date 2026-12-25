import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeSequenceLayout,
  computeTopologyLayout,
  describeSlideDiagramGeometry,
  roundedSvgPathD
} from '../src/presentation-diagrams.mjs';
import { normalizeDeckSpec, renderDeckPreviewHtml } from '../src/presentation-builder.mjs';
import { parseMermaidToDiagramSpec } from '../src/mermaid-compiler.mjs';
import {
  extractDiagramSpecFromSvg,
  normalizeDiagramSpec,
  renderDiagramInteractiveHtml,
  renderDiagramSvg
} from '../src/diagram-builder.mjs';
import { registerDiagramTools } from '../src/diagram-tools.mjs';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import {
  diagramAuthoringWorkflow,
  resolveRoleWorkflows,
  validateWorkflow
} from '../src/role-workflows.mjs';
import { manifests } from '../src/host/session-environment.mjs';
import { selectDeferredToolGroups } from '../src/plugins/task-runner.mjs';
import { classifyTaskDeliverableIntent } from '../src/deliverable-verifier.mjs';

test('roundedSvgPathD emits smooth quadratic rounded orthogonal corners and deduplicates tight points', () => {
  const d = roundedSvgPathD([
    { x: 0, y: 0 },
    { x: 0.1, y: 0.1 },
    { x: 1, y: 0 },
    { x: 1, y: 1 }
  ], { scaleX: 96, scaleY: 96, radius: 7 });
  assert.match(d, /^M 0\.0 0\.0 L .* Q .* L 96\.0 96\.0$/u);
  assert.equal(d.includes('NaN'), false);
});

test('topology engine reserves multi-skip return corridors, accepts zones alias, and synthesizes internalFlow edges', () => {
  const normalized = normalizeDeckSpec({
    title: '拓扑布局验证',
    slides: [{
      layout: 'topology',
      title: '无底栏多跨度回环拓扑',
      zones: [
        { id: 'z1', title: '接入域', internalFlow: 'down', nodes: [{ id: 'a1', label: '网关' }, { id: 'a2', label: '鉴权' }] },
        { id: 'z2', title: '编排域', nodes: [{ id: 'b1', label: '规划器' }] },
        { id: 'z3', title: '执行域', nodes: [{ id: 'c1', label: '执行器' }] },
        { id: 'z4', title: '审计域', nodes: [{ id: 'd1', label: '证据库' }] }
      ],
      edges: [
        { from: 'a2', to: 'b1', label: '下发' },
        { from: 'b1', to: 'c1', label: '调用' },
        { from: 'c1', to: 'd1', label: '落盘' },
        { from: 'd1', to: 'a1', label: '回执校验' },
        { from: 'c1', to: 'a2', label: '权限复核' }
      ]
    }]
  });
  const slide = normalized.slides[0];
  assert.equal(slide.stages.length, 4);
  assert.equal(slide.stages[0].internalFlow, 'down');

  const isReturnSkip = (e) => (e.from === 'd1' && e.to === 'a1') || (e.from === 'c1' && e.to === 'a2');

  const noBar = computeTopologyLayout(slide, 1.4, 4.8);
  const stageBottom = Math.max(...noBar.stages.map((s) => s.y + s.h));
  const skipEdges = noBar.edges.filter(isReturnSkip);
  assert.equal(skipEdges.length, 2);
  assert.ok(noBar.edges.some((e) => e.internal), 'expected internalFlow edge');
  for (const edge of skipEdges) {
    const midYs = edge.points.slice(1, -1).map((p) => p.y);
    assert.ok(midYs.every((y) => y > stageBottom), `skip corridor y=${midYs} must clear stage bottom=${stageBottom}`);
  }
  const distinctYs = new Set(skipEdges.map((e) => Math.round(e.points[1].y * 100)));
  assert.equal(distinctYs.size, 2);

  const withBar = computeTopologyLayout({
    ...slide,
    bottomBar: { title: '密码学验证底座', items: ['SHA-256 摘要', 'HMAC 链式存证'] }
  }, 1.4, 4.8);
  const withBarSkips = withBar.edges.filter(isReturnSkip);
  const withBarYs = new Set(withBarSkips.map((e) => Math.round(e.points[1].y * 100)));
  assert.equal(withBarYs.size, 2);
});

test('sequence layout and HTML renderer emit phase bands and merged lifeline activation bars', () => {
  const deck = normalizeDeckSpec({
    title: '时序图阶段验证',
    slides: [{
      layout: 'sequence',
      title: '委托授权流程',
      actors: [
        { id: 'u', label: '用户' },
        { id: 'g', label: '网关' },
        { id: 'e', label: '执行器' }
      ],
      messages: [
        { from: 'u', to: 'g', label: '提交请求' },
        { from: 'g', to: 'e', label: '签发令牌' },
        { from: 'e', to: 'g', label: '回传结果', style: 'dashed' },
        { from: 'g', to: 'u', label: '展示结论', style: 'dashed' }
      ],
      phases: [
        { title: '认证阶段', fromStep: 1, toStep: 2, tone: 'secondary' },
        { title: '回报阶段', fromStep: 3, toStep: 4, tone: 'emerald' }
      ]
    }]
  });
  const slide = deck.slides[0];
  const layout = computeSequenceLayout(slide, 1.4, 4.8);
  assert.equal(layout.phaseBands.length, 2);
  assert.ok(layout.activations.length >= 1, 'expected merged activation bars');
  const html = renderDeckPreviewHtml(deck);
  assert.match(html, /认证阶段/u);
  assert.match(html, /回报阶段/u);
  const geom = describeSlideDiagramGeometry(slide);
  assert.ok(Array.isArray(geom.phases));
  assert.equal(geom.phases.length, 2);
});

test('offline Mermaid compiler maps flowchart, sequenceDiagram, and stateDiagram-v2 into diagram specs', () => {
  const topoRes = parseMermaidToDiagramSpec(`
    flowchart LR
      subgraph Ingress[接入域]
        client([客户端]) --> gw{{安全网关}}
      end
      subgraph Control[控制域]
        policy[策略中心] --> db[(审计库)]
      end
      gw -->|鉴权| policy
  `, { title: '跨域安全拓扑' });
  assert.equal(topoRes.ok, true);
  assert.equal(topoRes.spec.kind, 'topology');
  assert.equal(topoRes.spec.stages.length, 2);

  const flowRes = parseMermaidToDiagramSpec(`
    flowchart TD
      start([开始]) --> check{是否高危}
      check -->|是| approve[人工审批]
      check -->|否| exec[自动执行]
      approve & exec --> done([结束])
  `);
  assert.equal(flowRes.ok, true);
  assert.equal(flowRes.spec.kind, 'flowchart');
  assert.ok(flowRes.spec.edges.length >= 5);

  const seqRes = parseMermaidToDiagramSpec(`
    sequenceDiagram
      participant C as 客户端
      participant S as 服务端
      loop 重试窗口
        C->>S: 调用接口
        S-->>C: 返回状态
      end
  `);
  assert.equal(seqRes.ok, true);
  assert.equal(seqRes.spec.kind, 'sequence');
  assert.equal(seqRes.spec.phases.length, 1);

  const stateRes = parseMermaidToDiagramSpec(`
    stateDiagram-v2
      [*] --> Idle
      Idle --> Running : 启动
      Running --> [*] : 完成
  `);
  assert.equal(stateRes.ok, true);
  assert.equal(stateRes.spec.kind, 'flowchart');
  assert.ok(stateRes.spec.nodes.length >= 3);
});

test('diagram.build -> diagram.inspect -> diagram.patch -> diagram.visual_review round-trips cleanly across fresh registries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dda-diagram-test-'));
  try {
    await mkdir(join(dir, 'docs', 'diagrams'), { recursive: true });
    const createTools = () => {
      const monitor = new RuntimeSafetyMonitor({
        workspaceRoot: dir,
        accessModeProvider: () => 'FULL_ACCESS'
      });
      const leaseProvider = ({ capability }) => monitor.issueLease({ capabilities: [capability] });
      const registry = createToolRegistry({ allowSideEffects: true });
      registerDiagramTools(registry, { leaseProvider, monitor });
      return registry;
    };

    const reg1 = createTools();
    const buildRes = await reg1.invoke('diagram.build', {
      path: 'docs/diagrams/agent-arch.svg',
      exportPng: false,
      checkLayout: false,
      spec: {
        kind: 'topology',
        title: 'DDA 执行治理拓扑',
        subtitle: '全离线纯矢量输出',
        stages: [
          { id: 'in', title: '接入层', nodes: [{ id: 'cli', label: '桌面客户端' }] },
          { id: 'core', title: '编排层', nodes: [{ id: 'eng', label: '执行引擎' }] },
          { id: 'sec', title: '治理层', nodes: [{ id: 'mon', label: '安全监控' }] }
        ],
        edges: [
          { from: 'cli', to: 'eng', label: '任务下发' },
          { from: 'eng', to: 'mon', label: '权限校验' },
          { from: 'mon', to: 'cli', label: '审计回执' }
        ]
      }
    });
    assert.equal(buildRes.ok, true, JSON.stringify(buildRes));
    assert.equal(buildRes.path, 'docs/diagrams/agent-arch.svg');
    assert.equal(buildRes.htmlPath, 'docs/diagrams/agent-arch.html');

    const svgText = await readFile(join(dir, 'docs/diagrams/agent-arch.svg'), 'utf8');
    assert.match(svgText, /<svg\b/u);
    assert.match(svgText, /id="dda-diagram-spec"/u);
    assert.equal(/<foreignObject\b|<script\b|https?:\/\/(?!www\.w3\.org\/)/iu.test(svgText), false);
    const extracted = extractDiagramSpecFromSvg(svgText);
    assert.equal(extracted?.title, 'DDA 执行治理拓扑');

    const htmlText = await readFile(join(dir, 'docs/diagrams/agent-arch.html'), 'utf8');
    assert.match(htmlText, /导出高清 PNG/u);
    assert.equal(/<script[^>]+src=/iu.test(htmlText), false);

    // Fresh registry (prior-turn file): rebuild without overwrite auto-versions to -v2.svg,
    // and inspect/patch round-trips cleanly from embedded SVG metadata.
    const reg2 = createTools();
    const buildV2 = await reg2.invoke('diagram.build', {
      path: 'docs/diagrams/agent-arch.svg',
      exportPng: false,
      checkLayout: false,
      spec: extracted
    });
    assert.equal(buildV2.ok, true);
    assert.equal(buildV2.path, 'docs/diagrams/agent-arch-v2.svg');

    const inspectRes = await reg2.invoke('diagram.inspect', {
      path: 'docs/diagrams/agent-arch.svg',
      renderImage: false
    });
    assert.equal(inspectRes.ok, true);
    assert.equal(inspectRes.diagramSummary?.stages?.length, 3);

    const patchRes = await reg2.invoke('diagram.patch', {
      path: 'docs/diagrams/agent-arch.svg',
      overwrite: true,
      exportPng: false,
      checkLayout: false,
      ops: [
        { op: 'update_meta', meta: { title: 'DDA 执行治理拓扑 v2' } },
        { op: 'patch_diagram', diagramPatch: { updateNodes: [{ id: 'eng', label: '安全执行引擎' }] } }
      ]
    });
    assert.equal(patchRes.ok, true, JSON.stringify(patchRes));
    const patchedSvg = await readFile(join(dir, 'docs/diagrams/agent-arch.svg'), 'utf8');
    assert.match(patchedSvg, /DDA 执行治理拓扑 v2/u);
    assert.match(patchedSvg, /安全执行引擎/u);

    const reviewRes = await reg2.invoke('diagram.visual_review', { path: 'docs/diagrams/agent-arch.svg' });
    assert.equal(reviewRes.ok, true);
    assert.ok(['PASS', 'WARN', 'FAIL', 'UNAVAILABLE'].includes(reviewRes.visualCheck?.status ?? 'UNAVAILABLE'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('workflow, deferred tool group, and deliverable intent recognize standalone diagram tasks', () => {
  assert.doesNotThrow(() => validateWorkflow(diagramAuthoringWorkflow));
  const workflows = resolveRoleWorkflows({
    manifests: manifests(),
    bindings: {},
    prompt: '帮我画一张微服务鉴权架构拓扑图',
    toolNames: new Set(['diagram.build'])
  });
  assert.ok(workflows.executor?.refs?.includes('diagram-workflows:diagram-authoring'));

  const deferred = selectDeferredToolGroups({
    allTools: [
      { name: 'workspace.list' }, { name: 'workspace.read' }, { name: 'workspace.focus' },
      { name: 'file.write' }, { name: 'file.patch' }, { name: 'shell.execute' },
      { name: 'diagram.build' }, { name: 'diagram.patch' }, { name: 'diagram.inspect' },
      { name: 'diagram.visual_review' }, { name: 'drama.build' }
    ],
    prompt: '画一个 Mermaid 时序图并导出 SVG'
  });
  assert.ok(deferred.activeTools.some((t) => t.name === 'diagram.build'));

  const intent = classifyTaskDeliverableIntent('画一张系统架构方案图导出 svg');
  assert.equal(Boolean(intent), true);

  const rawSpec = {
    kind: 'flowchart',
    title: '审批流',
    nodes: [{ id: 's', label: '提交' }, { id: 'e', label: '完成' }],
    edges: [{ from: 's', to: 'e', label: '通过' }]
  };
  const svg = renderDiagramSvg(rawSpec);
  const html = renderDiagramInteractiveHtml(normalizeDiagramSpec(rawSpec), svg);
  assert.match(html, /复制 SVG/u);
});
