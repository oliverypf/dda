import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import {
  PRESENTATION_LAYOUTS,
  auditDeckSpec,
  buildPresentationBuffer,
  checkDeckPreviewLayout,
  extractDeckSpecFromPptx,
  normalizeDeckSpec,
  renderDeckPreviewHtml
} from '../src/presentation-builder.mjs';
import {
  FREEFORM_SHAPE_KINDS,
  computeFreeformLayout,
  describeSlideDiagramGeometry,
  resolveFreeformShapeSpec
} from '../src/presentation-diagrams.mjs';
import {
  normalizePresentationBuildInput,
  registerPresentationTools
} from '../src/presentation-tools.mjs';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { MAX_BOUNDED_OUTPUT } from '../src/runtime-safety-monitor.mjs';
import { readPptxMetadata } from '../src/decision/pptx-metadata.mjs';
import {
  isPresentationAuthoringPrompt,
  isPresentationCodeOrMetaPrompt
} from '../src/role-workflows.mjs';
import { selectDeferredToolGroups } from '../src/plugins/task-runner.mjs';
import { runVisionAnalysisTask } from '../src/vision-model.mjs';

const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const complexFreeformDeck = () => ({
  title: '草图还原：端云协同原生架构图',
  theme: 'huawei-exec',
  slides: [
    {
      layout: 'freeform',
      kicker: 'SKETCH TO PPT',
      title: '端云协同架构图',
      canvas: { width: 1000, height: 560 },
      legend: [
        { label: '核心节点', style: 'emphasis', tone: 'accent' },
        { label: '异步事件', style: 'dashed', tone: 'secondary' }
      ],
      elements: [
        { id: 'zone_edge', shape: 'container', x: 20, y: 30, w: 280, h: 480, label: '接入域', badge: '域1', tone: 'neutral', borderStyle: 'dashed' },
        { id: 'zone_cloud', shape: 'container', x: 340, y: 30, w: 640, h: 480, label: '云端处理域', badge: '域2', tone: 'secondary', borderStyle: 'dashed' },
        { id: 'ext_cloud', shape: 'cloud', x: 50, y: 100, w: 220, h: 95, label: '外部终端', detail: 'App / Web', tone: 'neutral' },
        { id: 'decision_gw', shape: 'diamond', x: 60, y: 245, w: 200, h: 110, label: '鉴权通过?', tone: 'amber' },
        { id: 'phase_arrow', shape: 'chevron', x: 55, y: 400, w: 210, h: 68, label: 'TLS 1.3', fill: '#163A6B', borderStyle: 'none' },
        { id: 'hub', shape: 'hexagon', x: 380, y: 170, w: 210, h: 120, label: '编排中枢', detail: '策略路由', tone: 'accent', emphasis: true },
        { id: 'db_main', shape: 'cylinder', x: 690, y: 95, w: 220, h: 115, label: '核心数据库', detail: '持久化账本', tone: 'emerald' },
        { id: 'svc_ai', shape: 'roundRect', x: 690, y: 260, w: 220, h: 95, label: '推理引擎', status: '新建', tone: 'secondary' },
        { id: 'note_box', shape: 'callout', x: 390, y: 375, w: 230, h: 90, label: '支持热切换', tone: 'accent' },
        { id: 'brace_r', shape: 'leftBrace', x: 925, y: 105, w: 28, h: 245, tone: 'secondary' },
        { id: 'lbl_note', shape: 'text', x: 690, y: 405, w: 240, h: 52, label: '备注：仅使用原生 PPT 形状', align: 'left' }
      ],
      edges: [
        { from: 'ext_cloud', to: 'decision_gw', label: '请求' },
        { from: 'decision_gw', to: 'hub', label: '放行', fromPort: 'right', toPort: 'left' },
        { from: 'hub', to: 'db_main', label: '读写', bidirectional: true },
        { from: 'hub', to: 'svc_ai', label: '异步调用', style: 'dashed', tone: 'secondary' },
        { from: 'svc_ai', to: 'hub', label: '回调', style: 'dashed', tone: 'accent' }
      ]
    }
  ]
});

test('freeform layout compiles 100% native editable PPT shapes & connectors with zero rasterized images', async () => {
  assert.ok(PRESENTATION_LAYOUTS.includes('freeform'));
  assert.ok(FREEFORM_SHAPE_KINDS.length >= 30);
  assert.equal(resolveFreeformShapeSpec('database').pptxShape, 'can');
  assert.equal(resolveFreeformShapeSpec('decision').pptxShape, 'diamond');
  assert.equal(resolveFreeformShapeSpec('zone').isContainer, true);
  assert.equal(resolveFreeformShapeSpec('annotation').isTextOnly, true);

  const raw = complexFreeformDeck();
  const { deck, buffer, audit } = await buildPresentationBuffer(raw);
  assert.equal(deck.slides.length, 1);
  assert.equal(deck.slides[0].layout, 'freeform');
  const blocking = audit.warnings.filter((w) => w.severity === 'blocking');
  assert.equal(blocking.length, 0, JSON.stringify(blocking));

  const meta = await readPptxMetadata(buffer, { includeSlideText: true });
  assert.equal(meta.slideCount, 1);
  assert.match(meta.excerpts[0], /编排中枢/);
  assert.match(meta.excerpts[0], /核心数据库/);

  // Inspect raw OOXML slide1.xml to prove zero <p:pic> bitmaps and genuine <p:sp> native editable shapes
  const zip = await JSZip.loadAsync(buffer);
  const slideXml = await zip.file('ppt/slides/slide1.xml')?.async('string');
  assert.ok(slideXml && slideXml.length > 500, 'slide1.xml must exist');
  assert.equal(/<p:pic\b/u.test(slideXml), false, 'freeform slide must NOT contain rasterized <p:pic> images');
  const spCount = (slideXml.match(/<p:sp\b/gu) || []).length;
  assert.ok(spCount >= 12, `expected >=12 native <p:sp> shapes, got ${spCount}`);
  assert.match(slideXml, /<a:t>编排中枢<\/a:t>/u);
  assert.match(slideXml, /prst="can"/u);
  assert.match(slideXml, /prst="diamond"/u);
  assert.match(slideXml, /prst="hexagon"/u);
  assert.match(slideXml, /prst="cloud"/u);
  assert.match(slideXml, /prst="chevron"/u);
  assert.match(slideXml, /prst="leftBrace"/u);
  assert.match(slideXml, /prst="wedgeRoundRectCallout"/u);

  // Verify parallel edges between hub and svc_ai have distinct spread port anchors
  const ffLayout = computeFreeformLayout(deck.slides[0], 1.46, 5.26);
  const forwardEdge = ffLayout.edges.find((e) => e.from === 'hub' && e.to === 'svc_ai');
  const backEdge = ffLayout.edges.find((e) => e.from === 'svc_ai' && e.to === 'hub');
  assert.ok(forwardEdge && backEdge);
  const fwdStart = forwardEdge.points[0];
  const backEnd = backEdge.points[backEdge.points.length - 1];
  assert.ok(Math.hypot(fwdStart.x - backEnd.x, fwdStart.y - backEnd.y) > 0.05, 'parallel edge ports must spread apart');
});

test('freeform HTML preview passes Playwright 16:9 DOM checks without parent-container overlap false positives', async () => {
  const deck = normalizeDeckSpec(complexFreeformDeck());
  const html = renderDeckPreviewHtml(deck);
  assert.ok(html.includes('data-container-box='), 'containers must use data-container-box instead of data-box');
  assert.ok(html.includes('ff-shape-svg'), 'non-rectangular shapes should render matching vector silhouettes in preview');

  const check = await checkDeckPreviewLayout(html);
  assert.equal(check.status === 'UNAVAILABLE' ? 'PASS' : check.status, 'PASS', JSON.stringify(check));
  assert.equal(check.overlaps.length, 0, JSON.stringify(check.overlaps));
  assert.equal(check.outOfBounds.length, 0, JSON.stringify(check.outOfBounds));
  assert.equal(check.edgeLabelIssues.length, 0, JSON.stringify(check.edgeLabelIssues));
});

test('auditDeckSpec flags FREEFORM_NODE_OVERLAP and DANGLING_EDGE while allowing intentional allowOverlap', () => {
  const bad = normalizeDeckSpec({
    title: '重叠检查',
    slides: [
      {
        layout: 'freeform',
        title: '碰撞检测',
        canvas: { width: 1000, height: 560 },
        elements: [
          { id: 'a', shape: 'roundRect', x: 100, y: 100, w: 220, h: 120, label: '节点 A' },
          { id: 'b', shape: 'roundRect', x: 140, y: 120, w: 220, h: 120, label: '节点 B' },
          { id: 'c', shape: 'ellipse', x: 600, y: 100, w: 180, h: 120, label: '节点 C', allowOverlap: true },
          { id: 'd', shape: 'ellipse', x: 620, y: 110, w: 180, h: 120, label: '节点 D', allowOverlap: true }
        ],
        edges: [
          { from: 'a', to: 'missing_id', label: '断链' }
        ]
      }
    ]
  });
  const audit = auditDeckSpec(bad);
  const codes = audit.warnings.map((w) => w.code);
  assert.ok(codes.includes('FREEFORM_NODE_OVERLAP'), JSON.stringify(audit.warnings));
  assert.ok(codes.includes('DANGLING_EDGE'), JSON.stringify(audit.warnings));
  assert.equal(audit.warnings.filter((w) => w.code === 'FREEFORM_NODE_OVERLAP').length, 1, 'allowOverlap elements must not warn');
  assert.equal(audit.blockingWarningCount, 2, JSON.stringify(audit.warnings));
  assert.ok(audit.warnings.every((w) => w.severity === 'blocking'), JSON.stringify(audit.warnings));
});

test('friendly aliases (sketch/shapes/connectors), 0..100 percentages, composite freeform zone, and canvas+zones compat', () => {
  const input = normalizePresentationBuildInput({
    path: 'out/sketch.pptx',
    deck: {
      title: '别名兼容测试',
      slides: [
        {
          layout: 'sketch',
          title: '百分比画布草图',
          shapes: [
            { id: 'n1', kind: 'database', x: 10, y: 20, w: 24, h: 28, label: 'DB' },
            { id: 'n2', kind: 'cloud', x: 62, y: 20, w: 26, h: 28, label: 'Cloud' }
          ],
          connectors: [{ from: 'n1', to: 'n2', label: '同步' }]
        },
        {
          layout: 'canvas',
          title: '原有 composite canvas 兼容',
          zones: [
            {
              id: 'ff-zone',
              kind: 'freeform',
              row: 1,
              col: 1,
              colSpan: 12,
              title: '内嵌原生草图区',
              shapes: [
                { id: 'z1', shape: 'rect', x: 5, y: 15, w: 35, h: 65, label: '左块' },
                { id: 'z2', shape: 'diamond', x: 58, y: 15, w: 35, h: 65, label: '判断' }
              ],
              connectors: [{ from: 'z1', to: 'z2' }]
            }
          ]
        }
      ]
    }
  });
  const deck = normalizeDeckSpec(input.deck);
  assert.equal(deck.slides[0].layout, 'freeform');
  assert.equal(deck.slides[0].elements[0].shape, 'cylinder');
  assert.equal(deck.slides[0].edges[0].label, '同步');
  const pctLayout = computeFreeformLayout(deck.slides[0], 1.46, 5.26);
  assert.equal(pctLayout.canvas.width, 100);
  assert.equal(pctLayout.canvas.height, 100);

  // layout="canvas" with zones[] MUST stay composite!
  assert.equal(deck.slides[1].layout, 'composite');
  assert.equal(deck.slides[1].zones[0].kind, 'freeform');
  const compGeom = describeSlideDiagramGeometry(deck.slides[1]);
  assert.equal(compGeom.layout, 'composite');
  assert.equal(compGeom.zones[0].layout, 'freeform');
  assert.equal(compGeom.zones[0].elements.length, 2);
});

test('cross-turn presentation.inspect + surgical patch_diagram updates freeform x/y/w/h/shape and reverses edge ports', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-ff-rev-'));
  try {
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
    const leaseProvider = ({ capability }) => monitor.issueLease({ capabilities: [capability] });
    const reg1 = createToolRegistry({ allowSideEffects: true });
    registerPresentationTools(reg1, { monitor, leaseProvider });

    const built = await reg1.invoke('presentation.build', {
      path: 'sketch.pptx',
      checkLayout: false,
      deck: {
        title: '草图精修测试',
        slides: [
          {
            layout: 'freeform',
            title: '可编辑草图页',
            canvas: { width: 1000, height: 560 },
            elements: [
              { id: 'left', shape: 'roundRect', x: 100, y: 200, w: 200, h: 120, label: '客户端' },
              { id: 'right', shape: 'roundRect', x: 150, y: 220, w: 200, h: 120, label: '数据库' }
            ],
            edges: [
              { from: 'right', to: 'left', fromPort: 'left', toPort: 'right', label: '查询' }
            ]
          }
        ]
      }
    });
    assert.equal(built.ok, true);
    assert.ok(built.layoutAudit.warnings.some((w) => w.code === 'FREEFORM_NODE_OVERLAP'));

    // Fresh registry simulating a later turn
    const reg2 = createToolRegistry({ allowSideEffects: true });
    registerPresentationTools(reg2, { monitor, leaseProvider });

    const outline = await reg2.invoke('presentation.inspect', { path: 'sketch.pptx' });
    assert.match(outline.outline[0].diagramHint, /freeform \(0 containers, 2 shapes, 1 connectors\)/);

    const detail = await reg2.invoke('presentation.inspect', { path: 'sketch.pptx', slideIndex: 1, renderImages: false });
    assert.equal(detail.inspectedSlides[0].diagramSummary.layout, 'freeform');
    assert.equal(detail.inspectedSlides[0].diagramSummary.overlappingElements.length, 1);

    const patched = await reg2.invoke('presentation.patch', {
      path: 'sketch.pptx',
      checkLayout: false,
      ops: [
        {
          op: 'patch_diagram',
          slideIndex: 1,
          diagramPatch: {
            updateNodes: [
              { id: 'right', x: 640, y: 200, shape: 'cylinder' }
            ],
            reverseEdges: [{ index: 0 }]
          }
        }
      ]
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.layoutAudit.warnings.some((w) => w.code === 'FREEFORM_NODE_OVERLAP'), false);

    const patchedBytes = await readFile(join(root, patched.path));
    const extracted = await extractDeckSpecFromPptx(patchedBytes);
    assert.equal(extracted.rawDeck.slides[0].elements[1].shape, 'cylinder');
    assert.equal(extracted.rawDeck.slides[0].elements[1].x, 640);
    assert.equal(extracted.rawDeck.slides[0].edges[0].from, 'left');
    assert.equal(extracted.rawDeck.slides[0].edges[0].to, 'right');
    assert.equal(extracted.rawDeck.slides[0].edges[0].fromPort, 'right');
    assert.equal(extracted.rawDeck.slides[0].edges[0].toPort, 'left');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('presentation.inspect_sketch extracts blueprint via VLM, degrades compactly on 406, and visual_review compares referenceImagePath side-by-side', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-sketch-tool-'));
  try {
    const sketchAbs = join(root, 'whiteboard.png');
    await writeFile(sketchAbs, Buffer.from(SAMPLE_PNG_BASE64, 'base64'));

    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
    const leaseProvider = ({ capability }) => monitor.issueLease({ capabilities: [capability] });

    const calls = [];
    const reg = createToolRegistry({ allowSideEffects: true });
    registerPresentationTools(reg, {
      monitor,
      leaseProvider,
      visionReviewer: async (payload) => {
        calls.push(payload);
        if (payload.reason === 'presentation-inspect-sketch') {
          return {
            rawText: JSON.stringify({
              summary: 'Left client connects to central gateway and right database cylinder.',
              recommendedLayout: 'freeform',
              slideTitle: '白板草图架构还原',
              canvas: { width: 1000, height: 560 },
              elements: [
                { id: 'c1', shape: 'roundRect', x: 60, y: 210, w: 200, h: 110, label: '客户端' },
                { id: 'gw', shape: 'hexagon', x: 390, y: 210, w: 200, h: 110, label: '网关' },
                { id: 'db', shape: 'cylinder', x: 720, y: 210, w: 200, h: 110, label: '主库' }
              ],
              edges: [
                { from: 'c1', to: 'gw', label: 'HTTPS' },
                { from: 'gw', to: 'db', label: 'SQL' }
              ]
            }),
            reviewerModel: 'mock-vlm'
          };
        }
        return {
          rawText: JSON.stringify({
            status: 'REVISE',
            score: 76,
            summary: 'Missing dashed boundary around db.',
            findings: [{
              slide: 1,
              severity: 'high',
              category: 'sketch_mismatch',
              issue: 'Reference sketch encloses db in a dashed container.',
              suggestedPatch: 'addNodes container around db'
            }]
          }),
          reviewerModel: 'mock-vlm'
        };
      }
    });

    const inspected = await reg.invoke('presentation.inspect_sketch', { path: 'whiteboard.png', focus: '保留所有箭头标签' });
    assert.equal(inspected.ok, true);
    assert.equal(inspected.status, 'EXTRACTED');
    assert.equal(inspected.recommendedLayout, 'freeform');
    assert.equal(inspected.elements.length, 3);
    assert.equal(inspected.edges.length, 2);
    assert.ok(Array.isArray(inspected._visualAttachments) && inspected._visualAttachments.length === 1);

    // Build directly from inspected blueprint
    const built = await reg.invoke('presentation.build', {
      path: 'from-sketch.pptx',
      checkLayout: false,
      deck: {
        title: inspected.slideTitle,
        slides: [{
          layout: inspected.recommendedLayout,
          title: inspected.slideTitle,
          canvas: inspected.canvas,
          elements: inspected.elements,
          edges: inspected.edges
        }]
      }
    });
    assert.equal(built.ok, true);

    // Side-by-side visual review with referenceImagePath
    const review = await reg.invoke('presentation.visual_review', {
      path: 'from-sketch.pptx',
      referenceImagePath: 'whiteboard.png'
    });
    assert.equal(review.ok, true);
    assert.equal(review.status, 'REVISE');
    assert.equal(review.findings[0].category, 'sketch_mismatch');
    const reviewCall = calls.find((c) => c.reason !== 'presentation-inspect-sketch');
    assert.ok(reviewCall);
    assert.equal(reviewCall.referenceImages.length, 1);
    assert.match(reviewCall.system, /REFERENCE SKETCH COMPARISON/);

    // 406 unsupported vision fallback stays compact without throwing or attaching base64
    const reg406 = createToolRegistry({ allowSideEffects: true });
    registerPresentationTools(reg406, {
      monitor,
      leaseProvider,
      visionReviewer: async () => ({
        unavailable: true,
        visionUnsupported: true,
        httpStatus: 406,
        reason: 'HTTP 406 multimodal unsupported'
      })
    });
    const fallback = await reg406.invoke('presentation.inspect_sketch', { path: 'whiteboard.png' });
    assert.equal(fallback.ok, true);
    assert.ok(['OCR_FALLBACK', 'UNAVAILABLE'].includes(fallback.status));
    assert.equal(fallback._visualAttachments, undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(fallback), 'utf8') < MAX_BOUNDED_OUTPUT);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('vision sketch prompt activates for sketch-to-PPT requests and deferred routing matches Chinese sketch prompts', async () => {
  let capturedSystem = '';
  const fakeVisionProvider = {
    model: 'mock-vl',
    provider: 'mock',
    async *stream(req) {
      capturedSystem = req.system;
      yield { type: 'text-delta', text: 'Blueprint extracted.' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  await runVisionAnalysisTask({
    visionProvider: fakeVisionProvider,
    imageBlocks: [{ type: 'input-image', dataUrl: `data:image/png;base64,${SAMPLE_PNG_BASE64}`, name: 'sketch.png' }],
    prompt: '看这张草图用ppt元素画出来',
    kind: 'user-images'
  });
  assert.match(capturedSystem, /SKETCH-TO-NATIVE-PPT SPATIAL BLUEPRINT/);

  assert.equal(isPresentationAuthoringPrompt('看这张草图用ppt元素画出来'), true);
  assert.equal(isPresentationCodeOrMetaPrompt('修改 runtime/src/presentation-tools.mjs 单测'), true);
  assert.equal(isPresentationAuthoringPrompt('修改 runtime/src/presentation-tools.mjs 单测'), false);

  const tools = [
    { name: 'workspace.read' }, { name: 'workspace.list' }, { name: 'workspace.grep' },
    { name: 'file.write' }, { name: 'file.patch' },
    { name: 'presentation.inspect' }, { name: 'presentation.inspect_style' }, { name: 'presentation.inspect_sketch' },
    { name: 'presentation.plan_storyline' }, { name: 'presentation.build' },
    { name: 'presentation.patch' }, { name: 'presentation.content_review' },
    { name: 'presentation.visual_review' }, { name: 'drama.build' }
  ];
  const { activeTools } = selectDeferredToolGroups({ allTools: tools, prompt: '把这张手绘白板草图用PPT元素画出来' });
  const names = activeTools.map((t) => t.name);
  assert.ok(names.includes('presentation.inspect_sketch'));
  assert.ok(names.includes('presentation.build'));
  assert.equal(names.includes('drama.build'), false);
});
