import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import {
  buildPresentationBuffer,
  checkDeckPreviewLayout,
  extractDeckSpecFromPptx,
  normalizeDeckSpec,
  renderDeckPreviewHtml
} from '../src/presentation-builder.mjs';
import {
  computeFlowchartLayout,
  describeSlideDiagramGeometry
} from '../src/presentation-diagrams.mjs';
import {
  applyPresentationPatchOps,
  registerPresentationTools
} from '../src/presentation-tools.mjs';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { readPptxMetadata } from '../src/decision/pptx-metadata.mjs';
import {
  presentationPluginManifest,
  presentationWorkflow,
  resolveRoleWorkflows,
  validateWorkflow
} from '../src/role-workflows.mjs';
import { selectDeferredToolGroups, taskRunnerPlugin } from '../src/plugins/task-runner.mjs';
import { ReadonlyWorkspace, readonlyWorkspacePlugin } from '../src/plugins/workspace-readonly.mjs';
import { toolRegistryPlugin } from '../src/tool-registry.mjs';

const sampleDiagramDeck = () => ({
  title: '网关安全架构评审',
  theme: 'huawei-exec',
  slides: [
    {
      layout: 'cover',
      title: '网关安全架构评审',
      subtitle: '图元可检、可看、可精修闭环验证'
    },
    {
      layout: 'architecture',
      title: '三层安全控制面架构',
      layers: [
        {
          id: 'edge',
          title: '接入层',
          nodes: [
            { id: 'client', label: '终端客户端', detail: '发起任务请求', kind: 'client' },
            { id: 'gw', label: '安全网关', detail: '鉴权与限流', kind: 'gateway' }
          ]
        },
        {
          id: 'core',
          title: '编排层',
          nodes: [
            { id: 'auth', label: '策略中心', detail: '权限判定', kind: 'service' },
            { id: 'runner', label: '执行引擎', detail: '受控工具调用', kind: 'service' },
            { id: 'legacy', label: '旧版代理', detail: '待下线模块', kind: 'component' }
          ]
        }
      ],
      edges: [
        { from: 'gw', to: 'client', label: '鉴权请求' }, // intentionally reversed!
        { from: 'gw', to: 'auth', label: '策略校验' },
        { from: 'runner', to: 'legacy', label: '旧链路' }
      ]
    },
    {
      layout: 'flowchart',
      title: '风险分级审批流程',
      direction: 'LR',
      nodes: [
        { id: 'start', label: '收到请求', kind: 'start' },
        { id: 'check', label: '高危判定', kind: 'decision' },
        { id: 'exec', label: '自动执行', kind: 'process' },
        { id: 'done', label: '完成归档', kind: 'end' }
      ],
      edges: [
        { from: 'start', to: 'check' },
        { from: 'check', to: 'exec', label: '否', condition: 'no' },
        { from: 'exec', to: 'done' }
      ]
    },
    {
      layout: 'sequence',
      title: '委托令牌签发时序',
      actors: [
        { id: 'user', label: '用户' },
        { id: 'hub', label: '小艺中枢' },
        { id: 'agent', label: '三方智能体' }
      ],
      messages: [
        { from: 'hub', to: 'user', label: '下达任务' }, // intentionally reversed!
        { from: 'hub', to: 'agent', label: '签发短期令牌' }
      ]
    },
    {
      layout: 'diagram',
      title: '自定义 SVG 分区示意图',
      svg: `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 740 480'><rect x='40' y='80' width='220' height='120' rx='8' fill='#EEF4FB' stroke='#163A6B'/><text x='150' y='145' text-anchor='middle' font-size='16' fill='#191919'>旧模块名称</text><rect x='420' y='80' width='220' height='120' rx='8' fill='#EEF4FB' stroke='#163A6B'/><text x='530' y='145' text-anchor='middle' font-size='16' fill='#191919'>目标模块</text></svg>`,
      insights: ['左侧为接入区', '右侧为执行区', '双区物理隔离'],
      callout: '核心隔离原则：最小权限与单次租约'
    }
  ]
});

test('flowchart layout uses true cycle detection so appended forward nodes are not misclassified as loop-back edges', () => {
  const deck = normalizeDeckSpec({
    title: '流程测试',
    slides: [
      {
        layout: 'flowchart',
        title: '追加中间节点测试',
        direction: 'LR',
        nodes: [
          { id: 'a', label: '起点', kind: 'start' },
          { id: 'c', label: '执行', kind: 'process' },
          { id: 'd', label: '结束', kind: 'end' },
          // Appended at the end of nodes[], yet logically sits between a -> b -> c!
          { id: 'b', label: '新增审核', kind: 'process' }
        ],
        edges: [
          { from: 'a', to: 'b', label: '提交' },
          { from: 'b', to: 'c', label: '通过' },
          { from: 'c', to: 'd', label: '归档' },
          { from: 'c', to: 'a', label: '打回重试' }
        ]
      }
    ]
  });
  const layout = computeFlowchartLayout(deck.slides[0], 1.4, 5.2);
  const edgeBtoC = layout.routedEdges.find((e) => e.from === 'b' && e.to === 'c');
  const edgeCtoA = layout.routedEdges.find((e) => e.from === 'c' && e.to === 'a');
  assert.equal(edgeBtoC?.isBack, false, 'appended intermediate node b -> c must remain a forward edge');
  assert.equal(edgeCtoA?.isBack, true, 'true cycle c -> a must remain a back-edge');
  const rankOf = (id) => layout.placedNodes.find((n) => n.id === id)?.rank;
  assert.ok(rankOf('a') < rankOf('b') && rankOf('b') < rankOf('c') && rankOf('c') < rankOf('d'));
});

test('describeSlideDiagramGeometry exposes spatial regions, directions, and SVG text labels across all 4 diagram layouts', () => {
  const deck = normalizeDeckSpec(sampleDiagramDeck());

  const arch = describeSlideDiagramGeometry(deck.slides[1]);
  assert.equal(arch.layout, 'architecture');
  assert.equal(arch.edges[0].from, 'gw');
  assert.equal(arch.edges[0].to, 'client');
  assert.match(arch.edges[0].direction, /向左/);

  const flow = describeSlideDiagramGeometry(deck.slides[2]);
  assert.equal(flow.layout, 'flowchart');
  assert.equal(flow.nodes.length, 4);
  assert.ok(flow.nodes[0].region && flow.nodes[0].px.w > 0);

  const seq = describeSlideDiagramGeometry(deck.slides[3]);
  assert.equal(seq.layout, 'sequence');
  assert.equal(seq.messages[0].step, 1);
  assert.match(seq.messages[0].direction, /向左/);

  const svg = describeSlideDiagramGeometry(deck.slides[4]);
  assert.equal(svg.layout, 'diagram');
  assert.equal(svg.viewBox, '0 0 740 480');
  assert.ok(svg.texts.some((t) => t.text === '旧模块名称' && t.x === 150));
});

test('embedded deck spec enables cross-turn presentation.inspect, surgical patch_diagram, and visual_review with focus', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-ppt-rev-'));
  try {
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });

    const leaseProvider = ({ capability }) => monitor.issueLease({ capabilities: [capability] });

    // Turn 1: Build the initial deck in registry1
    const registry1 = createToolRegistry({ allowSideEffects: true });
    registerPresentationTools(registry1, { monitor, leaseProvider });

    const built = await registry1.invoke('presentation.build', {
      path: 'arch-review.pptx',
      previewHtmlPath: 'arch-review-preview.html',
      checkLayout: false,
      deck: sampleDiagramDeck()
    });
    assert.equal(built.ok, true);

    // Verify OOXML validity + embedded spec round-trip
    const builtBytes = await readFile(join(root, 'arch-review.pptx'));
    const meta = await readPptxMetadata(builtBytes, { includeSlideText: true });
    assert.equal(meta.slideCount, 5);
    const extracted = await extractDeckSpecFromPptx(builtBytes);
    assert.equal(extracted?.rawDeck?.title, '网关安全架构评审');
    assert.equal(extracted?.previewHtmlPath, 'arch-review-preview.html');

    // Turn 2: Fresh registry2 with EMPTY in-memory builtDecksThisRun!
    const receivedReviewCalls = [];
    const registry2 = createToolRegistry({ allowSideEffects: true });
    registerPresentationTools(registry2, {
      monitor,
      leaseProvider,
      visionReviewer: async (payload) => {
        receivedReviewCalls.push(payload);
        return {
          rawText: JSON.stringify({
            status: 'REVISE',
            score: 68,
            summary: 'Slide 2 arrow gw->client is reversed.',
            findings: [{
              slide: 2,
              severity: 'high',
              category: 'diagram',
              issue: 'Edge [0] gw->client points right-to-left instead of client->gw.',
              suggestedPatch: 'patch_diagram slideIndex=2 reverseEdges=[{index:0}]'
            }]
          }),
          reviewerModel: 'mock-vlm',
          reviewerSource: 'test'
        };
      }
    });

    // 2a. Inspect full outline (no slideIndex)
    const outline = await registry2.invoke('presentation.inspect', {
      path: 'arch-review.pptx'
    });
    assert.equal(outline.ok, true);
    assert.equal(outline.source, 'embedded_pptx');
    assert.equal(outline.editable, true);
    assert.equal(outline.outline.length, 5);
    assert.match(outline.outline[1].diagramHint, /2 layers, 3 edges/);

    // 2b. Inspect slide 2 with Playwright screenshot + diagramSummary
    const detail = await registry2.invoke('presentation.inspect', {
      path: 'arch-review.pptx',
      slideIndex: 2,
      renderImages: true
    });
    assert.equal(detail.ok, true);
    assert.equal(detail.inspectedSlides.length, 1);
    assert.equal(detail.inspectedSlides[0].diagramSummary.edges[0].from, 'gw');
    assert.equal(detail.inspectedSlides[0].diagramSummary.edges[0].to, 'client');
    assert.ok(Array.isArray(detail.renderedImages) && detail.renderedImages.length === 1);
    assert.ok(Array.isArray(detail._visualAttachments) && detail._visualAttachments.length === 1);

    // 2c. Cross-turn visual_review passes focus + diagramSummary to visionReviewer
    const reviewed = await registry2.invoke('presentation.visual_review', {
      path: 'arch-review.pptx',
      slides: [2],
      focus: '请检查第2页接入层箭头方向是否画反了'
    });
    assert.equal(reviewed.ok, true);
    assert.equal(reviewed.status, 'REVISE');
    assert.equal(receivedReviewCalls.length, 1);
    assert.match(receivedReviewCalls[0].focus, /箭头方向/);
    assert.equal(receivedReviewCalls[0].slides[0].diagramSummary.edges[0].from, 'gw');
    assert.ok(Array.isArray(reviewed._visualAttachments) && reviewed._visualAttachments.length === 1);

    // 2d. Surgical patch_diagram across architecture, flowchart, sequence, and custom SVG
    const patched = await registry2.invoke('presentation.patch', {
      path: 'arch-review.pptx',
      checkLayout: false,
      ops: [
        {
          op: 'patch_diagram',
          slideIndex: 2,
          diagramPatch: {
            reverseEdges: [{ index: 0 }],
            updateNodes: [{ id: 'gw', label: '零信任网关' }],
            removeNodes: ['legacy']
          }
        },
        {
          op: 'patch_diagram',
          slideIndex: 3,
          diagramPatch: {
            addNodes: [{ id: 'approve', label: '人工复核', kind: 'process' }],
            addEdges: [
              { from: 'check', to: 'approve', label: '是', condition: 'yes' },
              { from: 'approve', to: 'done' }
            ]
          }
        },
        {
          op: 'patch_diagram',
          slideIndex: 4,
          diagramPatch: {
            reverseMessages: [{ step: 1 }],
            addMessages: [{ from: 'agent', to: 'hub', label: '回传执行回执', dashed: true }]
          }
        },
        {
          op: 'patch_diagram',
          slideIndex: 5,
          diagramPatch: {
            svgReplacements: [{ oldText: '旧模块名称', newText: '新接入模块' }]
          }
        }
      ]
    });
    assert.equal(patched.ok, true);
    // Patching a prior-turn file without overwrite:true safely creates -v2.pptx
    assert.equal(patched.path, 'arch-review-v2.pptx');
    assert.equal(patched.versioned, true);

    // Inspect the newly generated v2 file in yet another fresh registry3!
    const registry3 = createToolRegistry({ allowSideEffects: true });
    registerPresentationTools(registry3, { monitor, leaseProvider });
    const v2Inspect = await registry3.invoke('presentation.inspect', {
      path: 'arch-review-v2.pptx',
      slides: [2, 3, 4, 5],
      renderImages: false
    });
    const s2 = v2Inspect.inspectedSlides[0].diagramSummary;
    assert.equal(s2.edges[0].from, 'client');
    assert.equal(s2.edges[0].to, 'gw');
    assert.equal(s2.edges.length, 2, 'dangling edge to removed legacy node must be auto-cleaned');
    assert.equal(s2.layers[0].nodes[1].label, '零信任网关');

    const s3 = v2Inspect.inspectedSlides[1].diagramSummary;
    assert.equal(s3.nodes.length, 5);
    const approveEdge = s3.edges.find((e) => e.from === 'approve' && e.to === 'done');
    assert.equal(approveEdge?.isBackLoop, false, 'appended flowchart branch node must lay out as forward edge');

    const s4 = v2Inspect.inspectedSlides[2].diagramSummary;
    assert.equal(s4.messages[0].from, 'user');
    assert.equal(s4.messages[0].to, 'hub');
    assert.equal(s4.messages.length, 3);

    const s5 = v2Inspect.inspectedSlides[3].diagramSummary;
    assert.ok(s5.texts.some((t) => t.text === '新接入模块'));
    assert.ok(!s5.texts.some((t) => t.text === '旧模块名称'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('checkDeckPreviewLayout catches overlapping and out-of-bounds text inside custom SVG diagrams', async () => {
  const brokenSvgDeck = normalizeDeckSpec({
    title: 'SVG 缺陷检测',
    slides: [
      {
        layout: 'diagram',
        title: '自定义 SVG 重叠与越界检测',
        svg: `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 740 480'>
          <rect x='40' y='40' width='220' height='100' fill='#EEF4FB' stroke='#163A6B'/>
          <text x='150' y='95' text-anchor='middle' font-size='18' fill='#191919'>重叠标签甲</text>
          <text x='150' y='95' text-anchor='middle' font-size='18' fill='#C7000B'>重叠标签乙</text>
          <text x='725' y='240' font-size='18' fill='#191919'>这是一段故意超出画布右边界很长的说明文字</text>
        </svg>`,
        insights: ['检查一', '检查二', '检查三']
      }
    ]
  });
  const html = renderDeckPreviewHtml(brokenSvgDeck);
  const check = await checkDeckPreviewLayout(html);
  if (check.status === 'UNAVAILABLE') return; // gracefully skip if no headless browser in CI
  assert.equal(check.status, 'ISSUES_FOUND');
  assert.ok(Array.isArray(check.svgIssues) && check.svgIssues.length >= 1, JSON.stringify(check));
  assert.ok(check.svgIssues.some((i) => i.kind === 'SVG_TEXT_OVERLAP'), JSON.stringify(check.svgIssues));
});

test('taskRunner strips _visualAttachments from tool JSON, passes images to vision models with sliding-window pruning, and omits images for text-only models', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-vis-pass-'));
  try {
    const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    const runWithProvider = async (providerMeta) => {
      const seenRequests = [];
      let turn = 0;
      const registry = createToolRegistry();
      registry.register({
        name: 'presentation.inspect',
        description: 'mock inspect',
        inputSchema: {
          type: 'object',
          properties: { slideIndex: { type: 'integer' } },
          additionalProperties: false
        },
        readOnly: true,
        metadata: { actionClass: 'OBSERVE' },
        handler: async (input) => ({
          ok: true,
          slide: input.slideIndex,
          _visualAttachments: [{
            slide: input.slideIndex,
            mimeType: 'image/png',
            dataBase64: tinyPngBase64,
            caption: `Slide ${input.slideIndex} screenshot`
          }]
        })
      });

      const ctx = new Context();
      const workspace = new ReadonlyWorkspace(root);
      await ctx.plugin(readonlyWorkspacePlugin(workspace));
      await ctx.plugin(toolRegistryPlugin(registry));
      ctx.provide('modelProvider', {
        ...providerMeta,
        async *stream(req) {
          seenRequests.push(structuredClone(req.messages));
          turn += 1;
          if (turn === 1) {
            yield { type: 'tool-call', id: 'call_1', name: 'presentation.inspect', arguments: '{"slideIndex":2}' };
            yield { type: 'finish', reason: { kind: 'tool-calls' } };
            return;
          }
          if (turn === 2) {
            yield { type: 'tool-call', id: 'call_2', name: 'presentation.inspect', arguments: '{"slideIndex":3}' };
            yield { type: 'finish', reason: { kind: 'tool-calls' } };
            return;
          }
          yield { type: 'text-delta', text: 'Done inspecting.' };
          yield { type: 'finish', reason: { kind: 'stop' } };
        }
      });
      await ctx.plugin(taskRunnerPlugin);
      const res = await ctx.taskRunner.run({
        prompt: '检查一下第2页和第3页胶片图',
        workspace,
        mode: 'CONTROLLED'
      });
      await ctx.fiber?.dispose?.();
      return { res, seenRequests };
    };

    // 1. Vision-capable model receives input-image and prunes earlier screenshots on next inspect
    const visionRun = await runWithProvider({ provider: 'openai-chat', protocol: 'chat-completions', model: 'gpt-4o' });
    assert.equal(visionRun.seenRequests.length, 3);
    // Request 2 must NOT contain base64 in tool-result text, and MUST contain 1 input-image user message
    const req2 = visionRun.seenRequests[1];
    const toolResultMsg = req2.find((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool-result'));
    const toolText = JSON.stringify(toolResultMsg);
    assert.ok(!toolText.includes('_visualAttachments') && !toolText.includes(tinyPngBase64), 'base64 must be stripped from tool JSON');
    const req2Images = req2.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'input-image');
    assert.equal(req2Images.length, 1);

    // Request 3 must keep only the latest screenshot (sliding window prunes slide 2 image)
    const req3 = visionRun.seenRequests[2];
    const req3Images = req3.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'input-image');
    assert.equal(req3Images.length, 1, 'earlier tool screenshots must be pruned to prevent context bloat');

    // 2. Text-only DeepSeek model never receives input-image blocks
    const textOnlyRun = await runWithProvider({ provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat' });
    const allTextOnlyImages = textOnlyRun.seenRequests.flat().flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'input-image');
    assert.equal(allTextOnlyImages.length, 0, 'text-only model must not receive input-image blocks');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('follow-up diagram revision prompts activate presentation workflow and deferred presentation.inspect tool', () => {
  // Ensure updated workflow instructions remain within MAX_INSTRUCTIONS_CHARS
  assert.doesNotThrow(() => validateWorkflow(presentationWorkflow));

  const resolved = resolveRoleWorkflows({
    manifests: [presentationPluginManifest()],
    prompt: '第4页那个架构图箭头画反了，帮我改一下',
    recentThreadContext: 'Previous turn wrote docs/arch-plan.pptx via presentation.build.'
  });
  assert.ok(resolved.executor?.refs?.includes('presentation-workflows:presentation-authoring'));
  assert.match(resolved.executor.instructions, /presentation\.inspect/);

  const dummyTools = [
    ...Array.from({ length: 12 }, (_, i) => ({ name: `workspace.dummy_${i}` })),
    { name: 'presentation.inspect' },
    { name: 'presentation.inspect_style' },
    { name: 'presentation.build' },
    { name: 'presentation.patch' },
    { name: 'presentation.visual_review' }
  ];
  const selected = selectDeferredToolGroups({
    allTools: dummyTools,
    prompt: '第4页的图画错了，把箭头改反一下',
    conversationText: ''
  });
  assert.equal(selected.deferredGroups.has('presentation'), false, 'diagram-edit follow-up should activate presentation tool group immediately');
  assert.ok(selected.activeTools.some((t) => t.name === 'presentation.inspect'));
});
