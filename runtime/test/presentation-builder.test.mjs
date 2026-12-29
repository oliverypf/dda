import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BLOCKING_AUDIT_CODES,
  DEFAULT_THEME,
  MAX_ARCHITECTURE_LAYERS,
  MAX_SOURCES,
  PRESENTATION_LAYOUTS,
  PRESENTATION_THEMES,
  auditDeckSpec,
  buildPresentationBuffer,
  checkDeckPreviewLayout,
  closeHeadlessBrowser,
  createHeadlessBrowserSession,
  normalizeDeckSpec,
  renderDeckPreviewHtml
} from '../src/presentation-builder.mjs';
import {
  createModelVisionReviewer,
  selectVisionModelEntry,
  supportsVisionModel
} from '../src/presentation-visual-review.mjs';
import {
  applyPresentationPatchOps,
  formatVersionedPresentationPath,
  parseVersionedPresentationPath,
  registerPresentationTools
} from '../src/presentation-tools.mjs';
import { computeArchitectureLayout, computeFlowchartLayout, describeSlideDiagramGeometry } from '../src/presentation-diagrams.mjs';
import { TOOL_ERROR_CODES, createToolRegistry } from '../src/tool-registry.mjs';
import { CAPABILITIES, RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { needsProjectTool } from '../src/desktop-workspace.mjs';
import { assessRequestRisk } from '../src/controlled-tools.mjs';
import { readPptxMetadata } from '../src/decision/pptx-metadata.mjs';
import { encodeToolName } from '../src/plugins/model-openai.mjs';
import { normalizeModelToolArguments } from '../src/plugins/task-runner.mjs';
import { listenOnFetchablePort } from './helpers/listen-loopback.mjs';

const run = (args, env = {}) => new Promise((resolve, reject) => {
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

const fullSampleDeck = () => ({
  title: 'dda 本地智能体架构介绍',
  subtitle: '受控执行、独立验收与可扩展技能体系',
  theme: 'dark-tech',
  author: 'dda Engineering',
  date: '2026-12-03',
  slides: [
    {
      layout: 'cover',
      kicker: 'ARCHITECTURE OVERVIEW',
      title: 'dda 本地智能体运行时',
      subtitle: '受控工具执行、独立验收闭环与按需技能编排',
      tags: ['Windows', 'Governed', 'PPTX']
    },
    {
      layout: 'agenda',
      kicker: 'AGENDA',
      title: '分享目录与核心议题',
      items: [
        { title: '核心定位与架构边界', detail: '为什么需要受控运行时与独立验收' },
        { title: '关键指标与性能基线', detail: '任务通过率、缓存命中率与成本控制' },
        { title: '四层能力增强路径', detail: 'Skill、确定性工具、只读 MCP 与验收器' },
        { title: '下一步演进路线', detail: '多端协同与视觉闭环' }
      ]
    },
    {
      layout: 'metrics',
      kicker: 'METRICS',
      title: '核心质量与稳定性指标',
      lead: '独立验收门禁显著拦截不完整候选，提升端到端交付可信度。',
      metrics: [
        { value: '11', label: '内置版式母版', detail: '覆盖封面、指标、对比、流程、表格与图表' },
        { value: '4 套', label: '高对比主题', detail: '深色科技 / 浅色商务 / 极简纸面 / 午夜工程' },
        { value: '100%', label: 'OOXML 校验', detail: '落盘前验证包结构、页序与文本可读性' }
      ],
      bullets: ['所有写操作均经过宿主租约与路径范围检查', '支持 Playwright 16:9 DOM 溢出预检']
    },
    {
      layout: 'two-column',
      kicker: 'COMPARISON',
      title: '手写 OOXML 与结构化编译对比',
      left: {
        badge: 'LEGACY',
        heading: '手写 XML 脚手架',
        bullets: ['单脚本动辄 800+ 行，维护困难', '坐标易算错，文字溢出无感知', '改一页常需重写大段硬编码']
      },
      right: {
        badge: 'PHASE 1',
        heading: 'Deck Spec + 编译器',
        bullets: ['模型专注内容结构与版式选择', '原生可编辑图表、表格与统一视觉系统', '内置静态审计与 Playwright 溢出检测']
      }
    },
    {
      layout: 'cards',
      kicker: 'CAPABILITIES',
      title: '四大扩展机制各司其职',
      cards: [
        { badge: 'SKILL', title: '按需工作流技能', body: '通过受治理插件按任务自动注入方法论与避坑清单。' },
        { badge: 'TOOLING', title: '确定性专用工具', body: '将复杂生成与构建封装为受控工具，稳定产出产物。' },
        { badge: 'MCP', title: '只读外部数据源', body: '通过 McpReadOnlyHost 安全查询文档与业务事实。' },
        { badge: 'VERIFIER', title: '独立验收闭环', body: '结合结构与布局检查驱动有界续修，守住质量底线。' }
      ]
    },
    {
      layout: 'flow',
      kicker: 'WORKFLOW',
      title: '端到端 PPT 制作闭环',
      steps: [
        { label: '01', title: '事实采集', detail: '读取仓库与文档真实信息，杜绝编造' },
        { label: '02', title: '结构策划', detail: '确定页序、结论标题与交替版式' },
        { label: '03', title: '受控编译', detail: '调用 presentation.build 生成 .pptx' },
        { label: '04', title: '自动验收', detail: 'OOXML 校验 + DOM 溢出巡检与修正' }
      ],
      callout: '发现任何溢出或重叠提示后，只需收紧对应页面文案并重新编译即可。'
    },
    {
      layout: 'architecture',
      kicker: 'SYSTEM ARCHITECTURE',
      title: 'dda 分层架构与治理边界',
      subtitle: '四层解耦设计，右侧安全与验收贯穿全链路',
      layers: [
        {
          id: 'ui-layer',
          badge: 'LAYER 01',
          title: '多端交互层',
          tone: 'accent',
          nodes: [
            { id: 'win-ui', label: 'Windows 桌面端', detail: 'Tauri + 审批交互', kind: 'client', emphasis: true },
            { id: 'hm-ui', label: 'HarmonyOS 端', detail: '原生端侧工作台', kind: 'client' },
            { id: 'cli-ui', label: 'Linux CLI', detail: '统一命令入口', kind: 'client' }
          ]
        },
        {
          id: 'harness-layer',
          badge: 'LAYER 02',
          title: '运行时编排层',
          tone: 'secondary',
          nodes: [
            { id: 'orchestrator', label: 'Task Orchestrator', detail: '多轮规划与状态机', kind: 'service', emphasis: true },
            { id: 'workflows', label: 'Role Workflows', detail: '按任务注入 Skill', kind: 'service' },
            { id: 'model-gw', label: 'Model Gateway', detail: 'DeepSeek / OpenAI', kind: 'gateway' }
          ]
        },
        {
          id: 'tool-layer',
          badge: 'LAYER 03',
          title: '受控工具与数据层',
          tone: 'emerald',
          nodes: [
            { id: 'fs-tools', label: 'Workspace 工具', detail: '读写与 Patch', kind: 'component' },
            { id: 'pptx-tool', label: 'presentation.build', detail: '原生图表与矢量图', kind: 'component', emphasis: true },
            { id: 'event-db', label: '轨迹与状态库', detail: 'SQLite + JSONL', kind: 'store' }
          ]
        }
      ],
      sidebar: {
        id: 'gov-pillar',
        title: '贯穿式安全与验收',
        tone: 'amber',
        items: [
          { id: 'lease', label: '宿主能力租约', detail: '最小权限签发' },
          { id: 'monitor', label: '路径安全门禁', detail: '防越界写盘' },
          { id: 'verifier', label: '独立交付验收', detail: '结构 + 布局核验' }
        ]
      },
      edges: [
        { from: 'win-ui', to: 'orchestrator', label: '任务事件流' },
        { from: 'orchestrator', to: 'pptx-tool', label: '受控调用' },
        { from: 'orchestrator', to: 'model-gw', label: '推理', bidirectional: true },
        { from: 'pptx-tool', to: 'verifier', label: '验收', style: 'dashed', tone: 'amber' }
      ],
      callout: '所有节点与连接线均为原生可编辑 PPTX 矢量形状，支持在 PowerPoint 与 LibreOffice 中直接调整。'
    },
    {
      layout: 'flowchart',
      kicker: 'EXECUTION FLOW',
      title: '任务执行、安全审批与自动续修流程图',
      direction: 'LR',
      nodes: [
        { id: 'start', label: '接收任务', kind: 'start' },
        { id: 'inspect', label: '采集事实', detail: '读取文档与源码', kind: 'process' },
        { id: 'gate', label: '需要审批?', kind: 'decision' },
        { id: 'build', label: '编译 PPTX', detail: '原生图表与矢量图', kind: 'process' },
        { id: 'verify', label: '验收通过?', kind: 'decision' },
        { id: 'done', label: '交付产物', kind: 'end' }
      ],
      edges: [
        { from: 'start', to: 'inspect' },
        { from: 'inspect', to: 'gate' },
        { from: 'gate', to: 'build', label: '已授权', condition: 'yes' },
        { from: 'build', to: 'verify' },
        { from: 'verify', to: 'done', label: 'PASS', condition: 'yes' },
        { from: 'verify', to: 'build', label: '溢出续修', condition: 'loop' }
      ],
      callout: '支持分支判断菱形与回环续修通道，模型只需声明节点与边，坐标与避让路径自动计算。'
    },
    {
      layout: 'sequence',
      kicker: 'INTERACTION SEQUENCE',
      title: 'PPT 生成与验收时序交互',
      actors: [
        { id: 'user', label: '用户 / UI', detail: '桌面工作台', tone: 'accent' },
        { id: 'runner', label: 'Task Runner', detail: 'Skill + 模型', tone: 'secondary' },
        { id: 'builder', label: 'presentation.build', detail: '编译器 + 检查', tone: 'emerald' },
        { id: 'monitor', label: 'Safety Monitor', detail: '租约与路径', tone: 'amber' }
      ],
      messages: [
        { from: 'user', to: 'runner', label: '提交 PPT 制作需求' },
        { from: 'runner', to: 'runner', label: '匹配 Skill 并规划架构/流程图' },
        { from: 'runner', to: 'builder', label: '提交 Deck Spec JSON' },
        { from: 'builder', to: 'monitor', label: '申请 WRITE_FILE 租约与路径校验' },
        { from: 'monitor', to: 'builder', label: '签发租约并放行落盘', style: 'dashed' },
        { from: 'builder', to: 'user', label: '返回 .pptx 摘要与验收报告', style: 'dashed', tone: 'emerald' }
      ],
      callout: '每个参与者生命线与编号箭头都由原生形状自动排布，清晰呈现跨模块调用顺序。'
    },
    {
      layout: 'diagram',
      kicker: 'CUSTOM VECTOR DIAGRAM',
      title: '自定义 SVG 状态机示意（离线高清光栅化）',
      svg: `<svg viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg">
        <rect x="24" y="135" width="136" height="68" rx="14" fill="#12263F" stroke="#38BDF8" stroke-width="2.5"/>
        <text x="92" y="175" text-anchor="middle" fill="#F8FAFC" font-size="18" font-weight="700">PLAN</text>
        <rect x="252" y="45" width="136" height="68" rx="14" fill="#0E2C27" stroke="#34D399" stroke-width="2.5"/>
        <text x="320" y="85" text-anchor="middle" fill="#F8FAFC" font-size="18" font-weight="700">EXECUTE</text>
        <rect x="252" y="230" width="136" height="68" rx="14" fill="#2D2412" stroke="#FBBF24" stroke-width="2.5"/>
        <text x="320" y="270" text-anchor="middle" fill="#F8FAFC" font-size="18" font-weight="700">REPAIR</text>
        <rect x="480" y="135" width="136" height="68" rx="14" fill="#1B2142" stroke="#818CF8" stroke-width="2.5"/>
        <text x="548" y="175" text-anchor="middle" fill="#F8FAFC" font-size="18" font-weight="700">VERIFIED</text>
        <path d="M 160 155 L 246 86" stroke="#38BDF8" stroke-width="2.5" fill="none"/>
        <path d="M 388 86 L 474 155" stroke="#34D399" stroke-width="2.5" fill="none"/>
        <path d="M 474 190 L 392 256" stroke="#FBBF24" stroke-width="2.5" stroke-dasharray="6 4" fill="none"/>
        <path d="M 320 230 L 320 118" stroke="#FBBF24" stroke-width="2.5" fill="none"/>
      </svg>`,
      caption: '离线 SVG 安全校验后按 2x DPI 嵌入 PPTX',
      bullets: [
        '阻断 script、事件处理器与外部 URL，确保离线安全',
        '支持状态机、拓扑图、思维导图等自由矢量表达',
        '与右侧文字解说并排展示，兼顾直观与重点提炼'
      ],
      callout: '原生矢量图 + 自定义 SVG 双轨覆盖全部画图场景'
    },
    {
      layout: 'table',
      kicker: 'MATRIX',
      title: '不同任务的推荐增强手段',
      columns: ['能力缺口', '首选机制', '在 dda 中的落地方式'],
      rows: [
        ['外部实时资料', '只读 MCP', 'McpReadOnlyHost 接入外部知识库'],
        ['领域方法论', 'Skill 插件', 'role-workflows 按任务匹配注入'],
        ['复杂文档产出', '确定性工具', 'presentation.build 原生编译 .pptx']
      ],
      summary: '组合使用 Skill + 专用工具 + 独立验收器，性价比远高于单一机制。'
    },
    {
      layout: 'chart',
      kicker: 'BENCHMARK',
      title: '多维度能力提升示意',
      chart: {
        type: 'bar',
        title: '不同方案综合得分（满分 100）',
        categories: ['版式稳定', '生成速度', '可编辑性', '验收闭环'],
        series: [
          { name: '手写 OOXML', values: [55, 45, 78, 50] },
          { name: 'Deck Spec 编译器', values: [92, 90, 95, 90] }
        ]
      },
      bullets: ['原生 PowerPoint 图表与表格均保持可编辑', '无需目标项目额外安装第三方依赖'],
      callout: '图表数据与样式保持主题一致'
    },
    {
      layout: 'bullets',
      kicker: 'GUARDRAILS',
      title: '安全与治理边界保持不变',
      bullets: [
        '输出路径必须通过 RuntimeSafetyMonitor 路径校验',
        '写文件动作统一走 WRITE_FILE 宿主租约与审计事件',
        'Skill 仅来自受治理插件，不信任工作区任意文本'
      ],
      callout: {
        title: '核心原则',
        body: '能力增强绝不绕过安全门禁、路径隔离或证据可核验要求。'
      }
    },
    {
      layout: 'summary',
      kicker: 'SUMMARY',
      title: '核心结论与下一步行动',
      takeaways: [
        'Phase 2 已接通按任务自动匹配的 PPT Skill',
        'Phase 1 已提供原生 .pptx 编译器与 DOM 溢出检查',
        '后续可按需接入 LibreOffice 终稿视觉审图'
      ],
      highlight: {
        title: '立即可用',
        body: '直接在任务中提出做 PPT 需求，或通过 CLI 运行 presentation build。'
      }
    },
    {
      layout: 'sources',
      kicker: 'SOURCES',
      title: '参考来源与仓库路径',
      sources: [
        { label: 'Plugin 规范', ref: 'docs/PLUGIN_SPEC.md', note: '插件与角色工作流契约' },
        { label: '交付验收器', ref: 'runtime/src/deliverable-verifier.mjs', note: 'OOXML 与交付核验' }
      ]
    }
  ]
});

test('buildPresentationBuffer compiles all 15 layouts (including diagrams) into valid OOXML verified by readPptxMetadata', async () => {
  assert.equal(PRESENTATION_LAYOUTS.length, 24);
  assert.equal(Object.keys(PRESENTATION_THEMES).length, 7);

  const sample = fullSampleDeck();
  const { buffer, audit, deck } = await buildPresentationBuffer(sample);
  assert.ok(buffer.byteLength > 20000, `expected substantial pptx buffer, got ${buffer.byteLength}`);
  assert.equal(deck.slides.length, 15);
  assert.equal(audit.ok, true, JSON.stringify(audit.warnings));
  assert.equal(audit.visualDiagramCount, 5);
  assert.equal(audit.warningCount, 0, JSON.stringify(audit.warnings));

  // Verify with dda's own strict OOXML parser
  const meta = await readPptxMetadata(buffer, { includeSlideText: true, includeSourceLinks: true });
  assert.equal(meta.slideCount, 15);
  assert.equal(meta.excerpts.length, 15);
  assert.match(meta.excerpts[0], /dda 本地智能体运行时/);
  assert.match(meta.excerpts[6], /Task Orchestrator/);
  assert.match(meta.excerpts[7], /需要审批/);
  assert.match(meta.excerpts[8], /申请 WRITE_FILE 租约与路径校验/);
  assert.match(meta.excerpts[14], /docs\/PLUGIN_SPEC\.md/);

  // Verify alternative themes compile cleanly too
  for (const themeId of Object.keys(PRESENTATION_THEMES)) {
    const quick = await buildPresentationBuffer({
      title: `Theme ${themeId}`,
      theme: themeId,
      slides: [{ layout: 'cover', title: `Theme ${themeId}` }]
    });
    const quickMeta = await readPptxMetadata(quick.buffer);
    assert.equal(quickMeta.slideCount, 1);
  }
});

test('auditDeckSpec flags repetitive layouts, text-only decks, dangling diagram edges, unsafe SVG, and estimated overflow', () => {
  const crowded = {
    title: 'Crowded',
    slides: [
      { layout: 'bullets', title: 'S1', bullets: ['a'] },
      { layout: 'bullets', title: 'S2', bullets: ['b'] },
      {
        layout: 'bullets',
        title: '这是一个故意写得非常非常非常非常非常非常长以至于超出建议宽度的超长标题测试示例',
        bullets: Array.from({ length: 8 }, (_, i) => `要点 ${i + 1}：` + '这是一段非常冗长的测试内容用来触发静态溢出预估告警。'.repeat(3))
      },
      { layout: 'two-column', title: 'S4', left: { heading: 'L', bullets: ['x'] }, right: { heading: 'R', bullets: ['y'] } },
      { layout: 'summary', title: 'S5', takeaways: ['done'] }
    ]
  };
  const audit = auditDeckSpec(crowded);
  assert.equal(audit.ok, false);
  assert.equal(audit.visualDiagramCount, 0);
  const codes = new Set(audit.warnings.map((w) => w.code));
  assert.ok(codes.has('REPETITIVE_LAYOUT'));
  assert.ok(codes.has('TITLE_TOO_LONG'));
  assert.ok(codes.has('TOO_MANY_BULLETS'));
  assert.ok(codes.has('ESTIMATED_OVERFLOW'));
  assert.ok(codes.has('LOW_VISUAL_DIVERSITY'));

  // Dangling edge in flowchart & architecture
  const brokenDiagrams = auditDeckSpec({
    title: 'Broken Edges',
    slides: [
      {
        layout: 'flowchart',
        title: '流程图',
        nodes: [{ id: 'a', label: '开始', kind: 'start' }, { id: 'b', label: '这是一个超级超级超级长的决策菱形判断条件文案', kind: 'decision' }],
        edges: [{ from: 'a', to: 'missing_node' }]
      },
      {
        layout: 'sequence',
        title: '时序图',
        actors: [{ id: 'u', label: 'User' }, { id: 's', label: 'Server' }],
        messages: [{ from: 'u', to: 'ghost', label: 'ping' }]
      }
    ]
  });
  const diagCodes = new Set(brokenDiagrams.warnings.map((w) => w.code));
  assert.ok(diagCodes.has('DANGLING_EDGE'));
  assert.ok(diagCodes.has('DIAGRAM_LABEL_DENSE'));

  // Unsafe SVG constructs must fail closed
  for (const badSvg of [
    '<svg><script>alert(1)</script></svg>',
    '<svg><rect onclick="evil()"/></svg>',
    '<svg><image href="https://example.com/x.png"/></svg>',
    '<svg><foreignObject><div>x</div></foreignObject></svg>',
    '<div>not svg</div>'
  ]) {
    assert.throws(() => auditDeckSpec({
      title: 'Bad SVG',
      slides: [{ layout: 'diagram', title: 'Bad', svg: badSvg }]
    }), /PRESENTATION_SPEC_INVALID/);
  }

  assert.throws(() => auditDeckSpec({ title: '', slides: [] }), /PRESENTATION_SPEC_INVALID/);
  assert.throws(() => auditDeckSpec({ title: 'Bad', slides: [{ layout: 'unknown', title: 'X' }] }), /PRESENTATION_SPEC_INVALID/);
});

test('Playwright 16:9 preview layout checker passes clean deck and catches real DOM overflow', async () => {
  const sample = fullSampleDeck();
  const cleanHtml = renderDeckPreviewHtml(sample);
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-preview-'));
  const shotDir = join(root, 'shots');
  const cleanResult = await checkDeckPreviewLayout(cleanHtml, { screenshotDir: shotDir });

  // On Windows machines with Edge/Chrome/Chromium, verify real DOM measurement & screenshots
  if (cleanResult.status !== 'UNAVAILABLE') {
    assert.equal(cleanResult.status, 'PASS', JSON.stringify(cleanResult));
    assert.equal(cleanResult.checkedSlides, 15);
    assert.deepEqual(cleanResult.overflows, []);
    assert.deepEqual(cleanResult.overlaps, []);
    assert.deepEqual(cleanResult.outOfBounds, []);
    assert.equal(cleanResult.screenshots.length, 15);
    const firstShot = await stat(cleanResult.screenshots[0]);
    assert.ok(firstShot.size > 1000);

    // Now test an intentionally overflowing slide and verify Playwright catches it
    const overflowingDeck = {
      title: 'Overflow Test',
      slides: [{
        layout: 'cards',
        title: '溢出检测用例',
        cards: [
          { title: '正常卡片', body: '简短内容。' },
          {
            title: '溢出卡片',
            body: '超长内容。'.repeat(120),
            bullets: Array.from({ length: 4 }, (_, i) => `超长要点 ${i + 1}：` + '这是一段故意超出卡片高度限制的测试文案。'.repeat(5))
          },
          { title: '正常卡片 3', body: '简短内容。' },
          { title: '正常卡片 4', body: '简短内容。' }
        ]
      }]
    };
    const overflowResult = await checkDeckPreviewLayout(renderDeckPreviewHtml(overflowingDeck));
    assert.equal(overflowResult.status, 'ISSUES_FOUND');
    assert.ok(overflowResult.overflows.some((item) => item.slide === 1 && item.box === 'card-2' && item.overflowY > 10));
  }
});

test('CLI presentation themes / validate / build subcommands work end-to-end', async () => {
  const themesRes = await run(['presentation', 'themes']);
  assert.equal(themesRes.code, 0, `${themesRes.stderr}\n${themesRes.stdout}`);
  const themesPayload = JSON.parse(themesRes.stdout.trim());
  assert.equal(themesPayload.ok, true);
  assert.equal(themesPayload.defaultTheme, 'huawei-exec');
  assert.equal(themesPayload.themes.length, 7);
  assert.equal(themesPayload.layouts.length, 24);

  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-cli-'));
  const specPath = join(root, 'deck.json');
  const outPptx = join(root, 'out.pptx');
  const outHtml = join(root, 'preview.html');
  await writeFile(specPath, JSON.stringify(fullSampleDeck()), 'utf8');

  const buildRes = await run(['presentation', 'build', '--spec', specPath, '--output', outPptx, '--preview-html', outHtml]);
  assert.equal(buildRes.code, 0, `${buildRes.stderr}\n${buildRes.stdout}`);
  const buildPayload = JSON.parse(buildRes.stdout.trim());
  assert.equal(buildPayload.ok, true);
  assert.equal(buildPayload.slideCount, 15);
  assert.match(buildPayload.contentDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(buildPayload.layoutAudit.ok, true);

  const bytes = await readFile(outPptx);
  const meta = await readPptxMetadata(bytes);
  assert.equal(meta.slideCount, 15);
  const previewText = await readFile(outHtml, 'utf8');
  assert.match(previewText, /dda 本地智能体运行时/);
});

test('runTask executes governed presentation.build tool and passes deliverable-verifier', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-tool-e2e-'));
  const workspace = join(root, 'workspace');
  await mkdir(join(workspace, 'out'), { recursive: true });
  await writeFile(join(workspace, 'README.md'), '# Demo Project\nVerified architecture summary.\n', 'utf8');

  const deckPayload = {
    title: 'Demo Project 介绍',
    theme: 'light-exec',
    slides: [
      { layout: 'cover', title: 'Demo Project 介绍', subtitle: '基于仓库真实内容生成' },
      {
        layout: 'architecture',
        title: '核心系统架构',
        layers: [
          { title: '交互层', nodes: [{ id: 'ui', label: 'Desktop UI' }] },
          { title: '内核层', nodes: [{ id: 'rt', label: 'Runtime Engine' }, { id: 'db', label: 'SQLite Store', kind: 'store' }] }
        ],
        edges: [{ from: 'ui', to: 'rt', label: 'IPC' }]
      },
      {
        layout: 'flowchart',
        title: '受控执行流程',
        nodes: [
          { id: 's', label: '开始', kind: 'start' },
          { id: 'c', label: '通过校验?', kind: 'decision' },
          { id: 'e', label: '完成', kind: 'end' }
        ],
        edges: [
          { from: 's', to: 'c' },
          { from: 'c', to: 'e', label: 'PASS', condition: 'yes' }
        ]
      },
      { layout: 'sources', title: '参考来源', sources: [{ label: '项目文档', ref: 'README.md' }] }
    ]
  };

  let modelRound = 0;
  let observedToolResult;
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

    modelRound += 1;
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    if (modelRound === 1) {
      const encodedName = encodeToolName('presentation.build');
      const advertisedNames = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
      assert.ok(advertisedNames.includes(encodedName), `expected ${encodedName} in tools: ${JSON.stringify(advertisedNames)}`);
      const args = JSON.stringify({ path: 'out/demo.pptx', deck: deckPayload, checkLayout: true });
      response.write(`data: ${JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_pptx_1', type: 'function', function: { name: encodedName, arguments: args } }] }, finish_reason: null }]
      })}\n\n`);
      response.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }

    const toolMsg = (body.messages ?? []).findLast((m) => m.role === 'tool');
    if (toolMsg?.content) observedToolResult = JSON.parse(toolMsg.content);
    response.write('data: {"choices":[{"delta":{"content":"已生成 4 页演示文稿 out/demo.pptx（主题 light-exec），末页包含来源 README.md，并通过结构与布局检查。"},"finish_reason":null}]}\n\n');
    response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
    response.end('data: [DONE]\n\n');
  });
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  await listenOnFetchablePort(server);
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const db = join(root, 'state.db');
  const res = await run([
    'task', '--provider', 'deepseek',
    '--workspace', workspace,
    '--harness-event-store', db,
    '--lease-capabilities', 'file.write',
    '--prompt', '请生成演示文稿 out/demo.pptx，共 4 页介绍项目，末页列出仓库文件路径来源。'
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
    DDA_TEST_JEV_KEY: 'pptx-e2e-key'
  });

  assert.equal(res.code, 0, `${res.stderr}\n${res.stdout}`);
  const payload = JSON.parse(res.stdout.trim());
  assert.equal(payload.ok, true);
  assert.equal(payload.verification?.status, 'PASS', JSON.stringify(payload.verification));
  assert.deepEqual(payload.roleWorkflows, {
    executor: ['presentation-workflows:presentation-authoring']
  });

  assert.equal(observedToolResult?.ok, true);
  assert.equal(observedToolResult?.path, 'out/demo.pptx');
  assert.equal(observedToolResult?.slideCount, 4);
  assert.equal(observedToolResult?.layoutAudit?.ok, true);

  const writtenBytes = await readFile(join(workspace, 'out/demo.pptx'));
  const writtenMeta = await readPptxMetadata(writtenBytes, { includeSlideText: true });
  assert.equal(writtenMeta.slideCount, 4);
  assert.match(writtenMeta.excerpts[3], /README\.md/);
});

test('presentation.build tool schema accepts natural actor/diagram aliases and reports actionable anyOf errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-schema-'));
  await mkdir(join(root, 'out'), { recursive: true });
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  const deckWithAliases = {
    title: 'Alias Compatibility Deck',
    theme: 'dark-tech',
    slides: [
      {
        layout: 'metrics',
        title: '核心指标',
        metrics: [{ value: 15, title: '内置版式', description: '含 4 类原生矢量图' }]
      },
      {
        layout: 'architecture',
        title: '系统分层',
        layers: [
          { name: '交互层', tone: 'blue', nodes: [{ id: 'ui', title: 'Desktop UI', type: 'client' }] },
          { label: '内核层', tone: 'green', nodes: [{ id: 'rt', name: 'Runtime', description: '调度与门禁', type: 'service' }] }
        ],
        sidebar: { label: '安全门禁', tone: 'orange', items: [{ title: '路径校验', subtitle: '防越界' }] },
        edges: [{ from: 'ui', to: 'rt', text: 'IPC' }],
        callout: { title: '结论', text: '原生矢量对象可直接编辑' }
      },
      {
        layout: 'flowchart',
        title: '审批流',
        direction: 'lr',
        nodes: [
          { id: 's', title: '开始', type: 'start' },
          { id: 'd', name: '通过?', type: 'decision', subtitle: '自动验收' },
          { id: 'e', label: '完成', type: 'end' }
        ],
        edges: [
          { from: 's', to: 'd' },
          { from: 'd', to: 'e', text: '是', condition: 'yes' }
        ]
      },
      {
        layout: 'sequence',
        title: '五方交互时序',
        actors: [
          '用户',
          { id: 'ui', name: '桌面端', subtitle: 'Tauri UI', tone: 'blue' },
          { id: 'runner', title: 'Task Runner', description: '多轮编排', tone: 'purple' },
          { label: 'Safety Monitor', role: '租约与门禁', tone: 'orange' },
          { id: 'store', name: 'SQLite 状态库', description: '事件持久化与只读投影', kind: 'store', tone: 'slate' }
        ],
        messages: [
          { from: '用户', to: 'ui', text: '发起任务' },
          { from: 'ui', to: 'runner', label: '派发执行' },
          { from: 'runner', to: 'a4', label: '请求租约' },
          { from: 'a4', to: 'store', text: '落盘审计事件', async: true }
        ],
        callout: { title: '边界', body: '所有写操作都记录审计事件' }
      }
    ]
  };

  const normalized = normalizeDeckSpec(deckWithAliases);
  assert.equal(normalized.slides[1].callout, '结论：原生矢量对象可直接编辑');
  assert.equal(normalized.slides[3].actors.length, 5);
  assert.equal(normalized.slides[3].actors[4].label, 'SQLite 状态库');
  assert.equal(normalized.slides[3].messages[0].from, 'a1');
  assert.equal(normalized.slides[3].messages[3].style, 'dashed');

  const result = await registry.invoke('presentation.build', {
    path: 'out/aliases.pptx',
    deck: deckWithAliases,
    checkLayout: false
  });
  assert.equal(result.ok, true);
  assert.equal(result.slideCount, 4);
  assert.equal(result.layoutAudit.warnings.filter((w) => w.code === 'DANGLING_EDGE').length, 0);

  // When an actor truly violates the schema, the error must explain the exact field reason inside anyOf.
  await assert.rejects(
    registry.invoke('presentation.build', {
      path: 'out/bad.pptx',
      checkLayout: false,
      deck: {
        title: 'Bad Actor Deck',
        slides: [{
          layout: 'sequence',
          title: 'Bad Sequence',
          actors: [
            { id: 'a1', label: 'A1' },
            { id: 'a2', label: 'A2', unknownActorProp: 'nope' }
          ],
          messages: [{ from: 'a1', to: 'a2', label: 'ping' }]
        }]
      }
    }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.deck\.slides\[0\]\.actors\[1\] does not satisfy anyOf \(input\.deck\.slides\[0\]\.actors\[1\]\.unknownActorProp is not allowed\)/);
      return true;
    }
  );
});

test('presentation.build and CLI preserve pre-existing .pptx files by automatically creating new versioned files', async () => {
  assert.equal(
    formatVersionedPresentationPath(parseVersionedPresentationPath('docs/dda-project-intro.pptx'), 2),
    'docs/dda-project-intro-v2.pptx'
  );
  const parsedV2 = parseVersionedPresentationPath('docs/dda-project-intro-v2.pptx');
  assert.equal(parsedV2.version, 2);
  assert.equal(formatVersionedPresentationPath(parsedV2, 3), 'docs/dda-project-intro-v3.pptx');
  const parsedUnderscore = parseVersionedPresentationPath('docs/dda_intro_v3.pptx');
  assert.equal(parsedUnderscore.version, 3);
  assert.equal(formatVersionedPresentationPath(parsedUnderscore, 4), 'docs/dda_intro_v4.pptx');
  assert.equal(parseVersionedPresentationPath('docs/-v2.pptx').version, 1);

  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-versioning-'));
  await mkdir(join(root, 'docs'), { recursive: true });
  const originalContent = Buffer.from('original-v1-pptx-sentinel', 'utf8');
  const originalPath = join(root, 'docs', 'dda-project-intro.pptx');
  await writeFile(originalPath, originalContent);
  const originalPreviewPath = join(root, 'docs', 'preview.html');
  await writeFile(originalPreviewPath, '<html>original preview</html>', 'utf8');

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  const leasedPaths = [];
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability, request }) => {
      leasedPaths.push(request.path);
      return monitor.issueLease({ capabilities: [capability] });
    }
  });

  const makeDeck = (title) => ({
    title,
    theme: 'dark-tech',
    slides: [{ layout: 'cover', title }]
  });

  // 1. Pre-existing file must NOT be overwritten; tool auto-creates -v2 and leases the v2 path
  const v2 = await registry.invoke('presentation.build', {
    path: 'docs/dda-project-intro.pptx',
    previewHtmlPath: 'docs/preview.html',
    deck: makeDeck('第二版初稿'),
    checkLayout: false
  });
  assert.equal(v2.ok, true);
  assert.equal(v2.path, 'docs/dda-project-intro-v2.pptx');
  assert.equal(v2.versioned, true);
  assert.equal(v2.version, 2);
  assert.equal(v2.versionedFrom, 'docs/dda-project-intro.pptx');
  assert.equal(v2.previewHtmlPath, 'docs/preview-v2.html');
  assert.equal(leasedPaths.at(-1), 'docs/dda-project-intro-v2.pptx');
  assert.deepEqual(await readFile(originalPath), originalContent, 'original v1 .pptx must remain untouched');
  assert.equal(await readFile(originalPreviewPath, 'utf8'), '<html>original preview</html>');

  // 2. Refining the newly created v2 within the same run updates v2 in place instead of spawning v3
  const v2Refined = await registry.invoke('presentation.build', {
    path: 'docs/dda-project-intro-v2.pptx',
    previewHtmlPath: 'docs/preview-v2.html',
    deck: makeDeck('第二版精修'),
    checkLayout: false
  });
  assert.equal(v2Refined.ok, true);
  assert.equal(v2Refined.path, 'docs/dda-project-intro-v2.pptx');
  assert.equal(v2Refined.versioned, undefined);
  assert.notEqual(v2Refined.contentDigest, v2.contentDigest);
  const v2Meta = await readPptxMetadata(await readFile(join(root, 'docs', 'dda-project-intro-v2.pptx')), { includeSlideText: true });
  assert.match(v2Meta.excerpts[0], /第二版精修/);

  // 3. A fresh run (new registerPresentationTools instance) targeting either v1 or v2 creates v3
  const registryRun2 = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registryRun2, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });
  const v3 = await registryRun2.invoke('presentation.build', {
    path: 'docs/dda-project-intro.pptx',
    deck: makeDeck('第三版'),
    checkLayout: false
  });
  assert.equal(v3.ok, true);
  assert.equal(v3.path, 'docs/dda-project-intro-v3.pptx');
  assert.equal(v3.versioned, true);
  assert.equal(v3.version, 3);
  assert.deepEqual(await readFile(originalPath), originalContent, 'original v1 still untouched after v3');

  // 4. Explicit overwrite:true replaces the target file in place
  const overwritten = await registryRun2.invoke('presentation.build', {
    path: 'docs/dda-project-intro.pptx',
    deck: makeDeck('显式覆盖版'),
    checkLayout: false,
    overwrite: true
  });
  assert.equal(overwritten.ok, true);
  assert.equal(overwritten.path, 'docs/dda-project-intro.pptx');
  assert.equal(overwritten.versioned, undefined);
  const overwrittenMeta = await readPptxMetadata(await readFile(originalPath), { includeSlideText: true });
  assert.match(overwrittenMeta.excerpts[0], /显式覆盖版/);

  // 5. CLI presentation build also auto-versions pre-existing files unless --overwrite is passed
  const cliSpec = join(root, 'deck.json');
  const cliOut = join(root, 'cli-deck.pptx');
  await writeFile(cliSpec, JSON.stringify(makeDeck('CLI V1')), 'utf8');
  const cliFirst = await run(['presentation', 'build', '--spec', cliSpec, '--output', cliOut, '--no-visual-check']);
  assert.equal(cliFirst.code, 0, `${cliFirst.stderr}\n${cliFirst.stdout}`);
  const cliFirstPayload = JSON.parse(cliFirst.stdout.trim());
  assert.equal(cliFirstPayload.output, cliOut);
  assert.equal(cliFirstPayload.versioned, undefined);
  const cliV1Bytes = await readFile(cliOut);

  await writeFile(cliSpec, JSON.stringify(makeDeck('CLI V2')), 'utf8');
  const cliSecond = await run(['presentation', 'build', '--spec', cliSpec, '--output', cliOut, '--no-visual-check']);
  assert.equal(cliSecond.code, 0, `${cliSecond.stderr}\n${cliSecond.stdout}`);
  const cliSecondPayload = JSON.parse(cliSecond.stdout.trim());
  assert.equal(cliSecondPayload.versioned, true);
  assert.equal(cliSecondPayload.version, 2);
  assert.equal(cliSecondPayload.output, join(root, 'cli-deck-v2.pptx'));
  assert.deepEqual(await readFile(cliOut), cliV1Bytes, 'CLI v1 output must remain untouched');
});

test('runTask auto-versions pre-existing named .pptx deliverable and still passes deliverable-verifier', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-version-e2e-'));
  const workspace = join(root, 'workspace');
  await mkdir(join(workspace, 'docs'), { recursive: true });
  await writeFile(join(workspace, 'README.md'), '# Demo Project\n', 'utf8');
  const existingDeckBytes = (await buildPresentationBuffer({
    title: '旧版本介绍',
    theme: 'dark-tech',
    slides: [{ layout: 'cover', title: '旧版本介绍' }]
  })).buffer;
  const existingPath = join(workspace, 'docs', 'dda-project-intro.pptx');
  await writeFile(existingPath, existingDeckBytes);

  const deckPayload = {
    title: '新版本介绍',
    theme: 'light-exec',
    slides: [
      { layout: 'cover', title: '新版本介绍', subtitle: '保留旧版并新建 v2' },
      { layout: 'sources', title: '参考来源', sources: [{ label: '项目文档', ref: 'README.md' }] }
    ]
  };

  let modelRound = 0;
  let observedToolResult;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url?.endsWith('/jev')) {
      const preferredChoices = ['full-executor', 'ALLOW', 'SUFFICIENT', 'NONE', 'LOCAL_CONTINUE', 'PASS', 'STOP_SUCCESS'];
      const answers = Object.fromEntries(Object.entries(body.questions ?? {}).map(([name, question]) => {
        const keys = Object.keys(question?.criteria ?? {});
        const choice = preferredChoices.find((candidate) => keys.includes(candidate)) ?? keys[0];
        return [name, choice === undefined ? null : { choice }];
      }));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ answers }));
      return;
    }

    modelRound += 1;
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    if (modelRound === 1) {
      const encodedName = encodeToolName('presentation.build');
      const args = JSON.stringify({ path: 'docs/dda-project-intro.pptx', deck: deckPayload, checkLayout: false });
      response.write(`data: ${JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_pptx_ver_1', type: 'function', function: { name: encodedName, arguments: args } }] }, finish_reason: null }]
      })}\n\n`);
      response.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }

    const toolMsg = (body.messages ?? []).findLast((m) => m.role === 'tool');
    if (toolMsg?.content) observedToolResult = JSON.parse(toolMsg.content);
    response.write('data: {"choices":[{"delta":{"content":"已保留原文件 docs/dda-project-intro.pptx，并新建版本 docs/dda-project-intro-v2.pptx（共 2 页，末页包含来源 README.md）。"},"finish_reason":null}]}\n\n');
    response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
    response.end('data: [DONE]\n\n');
  });
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  await listenOnFetchablePort(server);
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const db = join(root, 'state.db');
  const res = await run([
    'task', '--provider', 'deepseek',
    '--workspace', workspace,
    '--harness-event-store', db,
    '--lease-capabilities', 'file.write',
    '--prompt', '请重新生成演示文稿 docs/dda-project-intro.pptx，共 2 页，末页列出仓库文件路径来源。'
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
    DDA_TEST_JEV_KEY: 'pptx-ver-e2e-key'
  });

  assert.equal(res.code, 0, `${res.stderr}\n${res.stdout}`);
  const payload = JSON.parse(res.stdout.trim());
  assert.equal(payload.ok, true);
  assert.equal(payload.verification?.status, 'PASS', JSON.stringify(payload.verification));
  assert.equal(observedToolResult?.path, 'docs/dda-project-intro-v2.pptx');
  assert.equal(observedToolResult?.versioned, true);
  assert.equal(observedToolResult?.version, 2);
  assert.equal(observedToolResult?.versionedFrom, 'docs/dda-project-intro.pptx');
  assert.deepEqual(await readFile(existingPath), existingDeckBytes, 'existing original .pptx must not be replaced');
  const v2Meta = await readPptxMetadata(await readFile(join(workspace, 'docs', 'dda-project-intro-v2.pptx')), { includeSlideText: true });
  assert.equal(v2Meta.slideCount, 2);
  assert.match(v2Meta.excerpts[0], /新版本介绍/);
  assert.match(v2Meta.excerpts[1], /README\.md/);
});

test('built-in huawei-exec and huawei-keynote themes, aliases, style chrome, and slide.takeaway compile cleanly without layout issues', async () => {
  const execDeck = {
    title: '智能体运行时架构演进汇报',
    subtitle: '结论先行 · 华为红黑汇报风格验证',
    theme: 'huawei-exec',
    author: 'Architecture Group',
    date: '2026-12-03',
    slides: [
      {
        layout: 'cover',
        kicker: 'EXECUTIVE BRIEFING',
        title: 'dda 受控运行时架构升级方案',
        subtitle: '以安全门禁、结构化编译与独立验收构筑可信交付底座',
        tags: ['受控执行', '华为汇报', '架构演进']
      },
      {
        layout: 'two-column',
        kicker: '01 / 核心结论',
        title: '从脚本拼装转向结构化风格引擎，交付一致性显著提升',
        left: {
          badge: '现状痛点',
          heading: '固定主题难以适配客户模板',
          bullets: ['仅支持 4 套写死色板，无法匹配企业 VI', '无法自动读取参考 PPT 的色彩与版式', '圆角卡片风与高密度汇报场景冲突']
        },
        right: {
          badge: '目标方案',
          heading: '内置华为风格 + 参考文件风格提取',
          bullets: ['内置 huawei-exec / huawei-keynote 主题与写作规范', '支持参考 .pptx/.css 自动提取色彩、字体与版式', '支持直角、结论栏与页脚分割线等企业规范']
        },
        takeaway: '核心结论：通过内置华为风格与参考文件风格提取，实现开箱即用与模板精准复刻。'
      },
      {
        layout: 'architecture',
        kicker: '02 / 架构设计',
        title: '风格提取与受控编译形成端到端确定性流水线',
        layers: [
          { id: 'in', title: '参考输入层', tone: 'accent', nodes: [{ id: 'ref-pptx', label: '参考 PPTX / 模板' }, { id: 'ref-css', label: '品牌规范 CSS/MD' }] },
          { id: 'core', title: '风格引擎层', tone: 'secondary', nodes: [{ id: 'inspect', label: 'inspect_style 解析器', emphasis: true }, { id: 'compile', label: 'presentation.build', emphasis: true }] }
        ],
        edges: [
          { from: 'ref-pptx', to: 'inspect', label: '提取色板/字体' },
          { from: 'inspect', to: 'compile', label: '注入 customTheme' }
        ],
        takeaway: '所有读取与落盘均经 RuntimeSafetyMonitor 校验，不解包媒体到磁盘。'
      }
    ]
  };

  const { deck, buffer, audit } = await buildPresentationBuffer(execDeck);
  assert.equal(deck.themeId, 'huawei-exec');
  assert.equal(deck.theme.accent, 'C7000B');
  assert.equal(deck.theme.bg, 'FFFFFF');
  assert.equal(deck.theme.coverBg, 'FFFFFF');
  assert.equal(deck.theme.tableHeaderBg, '262626');
  assert.equal(deck.theme.accentSecondary, '262626');
  assert.equal(deck.style.cornerStyle, 'sharp');
  assert.equal(deck.style.tableStyle, 'clean');
  assert.equal(deck.style.headerStyle, 'executive');
  assert.equal(deck.style.coverStyle, 'executive');
  assert.equal(deck.style.cardStyle, 'outlined');
  assert.equal(deck.style.density, 'compact');
  assert.equal(deck.style.footerRule, true);
  assert.equal(deck.theme.fontCjk, 'Microsoft YaHei');
  assert.equal(deck.theme.fontLatin, 'Microsoft YaHei');
  assert.equal(deck.theme.slideTitle, 'C7000B');
  assert.equal(deck.theme.huaweiClean, true);
  assert.equal(audit.ok, true, JSON.stringify(audit.warnings));

  const meta = await readPptxMetadata(buffer, { includeSlideText: true });
  assert.equal(meta.slideCount, 3);
  assert.match(meta.excerpts[1], /核心结论/);

  const html = renderDeckPreviewHtml(deck);
  assert.match(html, /--accent:\s*#C7000B/i);
  assert.match(html, /--table-head-bg:\s*#262626/i);
  assert.match(html, /--secondary:\s*#262626/i);
  assert.match(html, /--radius:\s*0px/i);
  assert.match(html, /--pill-radius:\s*0px/i);
  assert.match(html, /Microsoft YaHei/);
  assert.match(html, /class="cover-exec-rail"/i);
  assert.match(html, /data-box="slide-takeaway"/);

  const visual = await checkDeckPreviewLayout(html);
  assert.notEqual(visual.status, 'ISSUES_FOUND', JSON.stringify(visual));

  // Verify huawei-keynote and friendly aliases ('华为风格', 'huawei-dark')
  const { deck: keynoteDeck } = await buildPresentationBuffer({
    title: '华为发布会黑红风格测试',
    theme: 'huawei-keynote',
    slides: [
      { layout: 'cover', title: '下一代端侧智能体发布会', subtitle: '全栈受控 · 极致可靠' },
      { layout: 'metrics', kicker: '01 / 核心指标', title: '核心性能与交付可靠性全面领先', metrics: [{ value: '15', label: '原生版式' }, { value: '100%', label: 'OOXML 校验' }] }
    ]
  });
  assert.equal(keynoteDeck.themeId, 'huawei-keynote');
  assert.equal(keynoteDeck.theme.isDark, true);
  assert.equal(keynoteDeck.theme.accent, 'E60012');
  assert.equal(keynoteDeck.style.headerStyle, 'executive');

  const { deck: aliasDeck } = await buildPresentationBuffer({
    title: '中文别名解析测试',
    theme: '华为风格',
    slides: [{ layout: 'cover', title: '中文别名解析测试' }]
  });
  assert.equal(aliasDeck.themeId, 'huawei-exec');

  // Omitting theme defaults to huawei-exec (Huawei executive style)
  assert.equal(DEFAULT_THEME, 'huawei-exec');
  const { deck: defaultDeck } = await buildPresentationBuffer({
    title: '默认华为风格验证',
    slides: [{ layout: 'cover', title: '默认华为风格验证' }]
  });
  assert.equal(defaultDeck.themeId, 'huawei-exec');
  assert.equal(defaultDeck.theme.accent, 'C7000B');
  assert.equal(defaultDeck.style.headerStyle, 'executive');
  assert.equal(defaultDeck.style.density, 'compact');
});

test('presentation.inspect_style extracts real style from reference .pptx and .css, and presentation.build applies referenceStylePath', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-ref-style-'));
  await mkdir(join(root, 'ref'), { recursive: true });
  await mkdir(join(root, 'out'), { recursive: true });

  // 1. Create a real Huawei-like reference .pptx (dark charcoal cover, crisp white body, crimson accent, sharp corners)
  const { buffer: refPptxBytes } = await buildPresentationBuffer({
    title: '华为风格参考模板',
    customTheme: {
      bg: 'FFFFFF',
      surface: 'F7F8FA',
      border: 'D8DDE6',
      title: '111827',
      body: '374151',
      accent: 'C7000B',
      accentSecondary: '1F2937',
      coverBg: '14171F',
      coverAccent: 'C7000B',
      fontCjk: 'Microsoft YaHei',
      fontLatin: 'Arial'
    },
    style: {
      cornerStyle: 'sharp',
      headerStyle: 'executive',
      coverStyle: 'executive',
      footerRule: true,
      density: 'compact'
    },
    slides: [
      { layout: 'cover', title: '华为风格参考模板', subtitle: '深色封面 + 白底红黑正文' },
      {
        layout: 'two-column',
        title: '核心业务进展总览',
        left: { heading: '关键成果', bullets: ['指标达成率 98%', '核心架构全量切换'] },
        right: { heading: '风险与对策', bullets: ['收敛遗留接口', '建立回归门禁'] }
      },
      {
        layout: 'table',
        title: '季度里程碑矩阵',
        columns: ['阶段', '目标', '状态'],
        rows: [['Q1', '架构解耦', '已完成'], ['Q2', '性能达标', '进行中']]
      }
    ]
  });
  await writeFile(join(root, 'ref', 'huawei-template.pptx'), refPptxBytes);

  // Also create a CSS/MD reference style file and a sensitive .env file
  await writeFile(join(root, 'ref', 'brand.css'), `
    :root {
      --bg: #FFFFFF;
      --surface: #F5F6F8;
      --accent: #CF0A2C;
      --secondary: #1F2937;
      --title: #111827;
      --body: #374151;
      font-family: "HarmonyOS Sans SC", "Arial", sans-serif;
    }
    .card { border-radius: 0px; }
  `, 'utf8');
  await writeFile(join(root, '.env'), 'SECRET=123\n', 'utf8');

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  // 2. Inspect .pptx reference style
  const pptxStyle = await registry.invoke('presentation.inspect_style', { path: 'ref/huawei-template.pptx' });
  assert.equal(pptxStyle.ok, true);
  assert.equal(pptxStyle.sourceFormat, 'pptx');
  assert.equal(pptxStyle.slideCount, 3);
  assert.equal(pptxStyle.palette.dominantBodyBg, 'FFFFFF');
  assert.equal(pptxStyle.palette.coverBg, '14171F');
  assert.equal(pptxStyle.recommendedStyle.customTheme.bg, 'FFFFFF');
  assert.equal(pptxStyle.recommendedStyle.customTheme.accent, 'C7000B');
  assert.equal(pptxStyle.recommendedStyle.customTheme.coverBg, '14171F');
  assert.equal(pptxStyle.recommendedStyle.customTheme.isDark, false);
  assert.equal(pptxStyle.recommendedStyle.style.cornerStyle, 'sharp');
  assert.equal(pptxStyle.chrome.coverDistinctFromBody, true);
  assert.equal(pptxStyle.slideSamples.length, 3);
  assert.equal(pptxStyle.slideSamples[2].hasTable, true);

  // 3. Inspect .css reference style
  const cssStyle = await registry.invoke('presentation.inspect_style', { path: 'ref/brand.css' });
  assert.equal(cssStyle.ok, true);
  assert.equal(cssStyle.recommendedStyle.customTheme.bg, 'FFFFFF');
  assert.equal(cssStyle.recommendedStyle.customTheme.accent, 'CF0A2C');
  assert.equal(cssStyle.recommendedStyle.customTheme.fontCjk, 'HarmonyOS Sans SC');
  assert.equal(cssStyle.recommendedStyle.style.cornerStyle, 'sharp');

  // 4. Security check: sensitive paths are rejected
  await assert.rejects(
    () => registry.invoke('presentation.inspect_style', { path: '.env' }),
    (err) => err?.code === 'SAFETY_WORKSPACE_SENSITIVE_PATH'
  );

  // 5. Build a new deck automatically inheriting referenceStylePath
  const built = await registry.invoke('presentation.build', {
    path: 'out/followed.pptx',
    referenceStylePath: 'ref/huawei-template.pptx',
    previewHtmlPath: 'out/followed.html',
    checkLayout: false,
    deck: {
      title: '按参考文件风格生成的新汇报',
      slides: [
        { layout: 'cover', title: '按参考文件风格生成的新汇报', subtitle: '自动复刻参考 PPT 配色与版式' },
        {
          layout: 'bullets',
          title: '无需手动填色即可匹配参考风格',
          bullets: ['自动提取红黑白色板', '自动保留深色封面与白底正文对比', '自动沿用直角企业卡片风格'],
          takeaway: '参考文件即母版：一次指定，全套配色与版式自动对齐。'
        }
      ]
    }
  });
  assert.equal(built.ok, true);
  assert.equal(built.referenceStylePath, 'ref/huawei-template.pptx');
  assert.equal(built.style.cornerStyle, 'sharp');

  const previewHtml = await readFile(join(root, 'out', 'followed.html'), 'utf8');
  assert.match(previewHtml, /--accent:\s*#C7000B/i);
  assert.match(previewHtml, /--bg:\s*#FFFFFF/i);
  assert.match(previewHtml, /background:#14171F/i);
  assert.match(previewHtml, /--radius:\s*0px/i);

  // 6. Verify CLI inspect-style & --reference-style build
  const cliInspect = await run(['presentation', 'inspect-style', '--file', join(root, 'ref', 'huawei-template.pptx')]);
  assert.equal(cliInspect.code, 0, cliInspect.stderr);
  const cliInspectJson = JSON.parse(cliInspect.stdout.trim());
  assert.equal(cliInspectJson.ok, true);
  assert.equal(cliInspectJson.recommendedStyle.customTheme.accent, 'C7000B');
});

test('summary and sibling layouts normalize natural field aliases cleanly while rejecting empty summary slides', async () => {
  const normalized = normalizeDeckSpec({
    title: 'Alias Tolerance Deck',
    slides: [
      {
        layout: 'summary',
        title: '来自 items 对象的总结',
        items: [
          { title: '边界清晰', detail: '权限档位与确认点分离' },
          'AI 审校默认关闭'
        ],
        callout: { title: '核验边界', body: '全部配置项取自官方文档。' }
      },
      {
        layout: 'summary',
        title: '来自 insights 的总结',
        takeaways: [],
        insights: ['规则层决定放行', '数据层决定可回滚']
      },
      {
        layout: 'summary',
        title: '来自 summary 多行文本的总结',
        summary: '- 第一条结论\n- 第二条结论',
        highlight: { heading: '下一步', text: '补齐运行时实测' }
      },
      {
        layout: 'summary',
        title: '来自单数 takeaway 的总结',
        takeaway: '判断风险先看三个开关：权限档位、AI 防护、MCP 来源。',
        cta: '复核所有默认开关'
      },
      {
        layout: 'summary',
        title: '来自 cards 的总结',
        cards: [
          { title: '能力放开', body: '全局开关粒度' },
          { title: '保护放开', body: '逐条规则粒度' }
        ]
      },
      {
        layout: 'summary',
        title: '来自 highlight 兜底的总结',
        highlight: { title: '核心建议', body: '保持沙箱默认开启并定期审计。' }
      },
      {
        layout: 'bullets',
        title: '对象 items 不应出现 [object Object]',
        items: [{ title: '规则拦截', detail: '文件三态与命令前缀' }]
      },
      {
        layout: 'agenda',
        title: '来自 bullets 的目录',
        bullets: ['背景与定位', '安全边界']
      },
      {
        layout: 'flow',
        title: '来自 items 的流程',
        items: [{ title: '采集事实', detail: '读取官方文档' }, { title: '生成结论', detail: '输出结构化幻灯片' }]
      },
      {
        layout: 'sources',
        title: '来自 items 的来源',
        items: [{ title: '官方文档', detail: '默认权限与安全沙箱' }]
      }
    ]
  });

  assert.deepEqual(normalized.slides[0].takeaways, ['边界清晰：权限档位与确认点分离', 'AI 审校默认关闭']);
  assert.deepEqual(normalized.slides[0].highlight, { title: '核验边界', body: '全部配置项取自官方文档。' });
  assert.deepEqual(normalized.slides[1].takeaways, ['规则层决定放行', '数据层决定可回滚']);
  assert.deepEqual(normalized.slides[2].takeaways, ['第一条结论', '第二条结论']);
  assert.deepEqual(normalized.slides[2].highlight, { title: '下一步', body: '补齐运行时实测' });
  assert.deepEqual(normalized.slides[3].takeaways, ['判断风险先看三个开关：权限档位、AI 防护、MCP 来源。']);
  assert.equal(normalized.slides[3].takeaway, '', 'promoted singular takeaway must not duplicate in bottom bar');
  assert.deepEqual(normalized.slides[3].highlight, { title: 'Next Step', body: '复核所有默认开关' });
  assert.deepEqual(normalized.slides[4].takeaways, ['能力放开：全局开关粒度', '保护放开：逐条规则粒度']);
  assert.deepEqual(normalized.slides[5].takeaways, ['保持沙箱默认开启并定期审计。']);
  assert.equal(normalized.slides[5].highlight, null);
  assert.deepEqual(normalized.slides[6].bullets, ['规则拦截：文件三态与命令前缀']);
  assert.equal(normalized.slides[7].items.length, 2);
  assert.equal(normalized.slides[8].steps.length, 2);
  assert.equal(normalized.slides[9].sources.length, 1);

  // Truly empty summary slide must still fail closed
  assert.throws(
    () => normalizeDeckSpec({ title: 'Empty Summary', slides: [{ layout: 'summary', title: '结论' }] }),
    /PRESENTATION_SPEC_INVALID:slides\[0\]\.takeaways is required for summary layout/
  );

  // End-to-end tool registry invocation accepts object takeaways and summary aliases
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-summary-alias-'));
  await mkdir(join(root, 'out'), { recursive: true });
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  const built = await registry.invoke('presentation.build', {
    path: 'out/summary-aliases.pptx',
    checkLayout: false,
    deck: {
      title: 'Summary Schema Compatibility',
      slides: [
        { layout: 'cover', title: 'Summary Schema Compatibility' },
        {
          layout: 'summary',
          title: '对象数组 takeaways',
          takeaways: [{ title: '结论一', detail: '支持结构化要点对象' }, '结论二'],
          highlight: { heading: '边界', text: '支持 heading/text 别名' }
        },
        {
          layout: 'summary',
          title: '仅传 summary 与 callout',
          summary: '默认策略决定安全底线',
          callout: { title: '核验边界', body: '基于官方文档核对' }
        }
      ]
    }
  });
  assert.equal(built.ok, true);
  assert.equal(built.slideCount, 3);
});

const runGit = (cwd, args) => new Promise((resolve, reject) => {
  const child = spawn(process.platform === 'win32' ? 'git.exe' : 'git', args, {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  child.once('error', reject);
  child.once('close', (code) => {
    if (code === 0) resolve({ stdout, stderr });
    else reject(new Error(`git ${args.join(' ')} failed (${code}): ${stderr}`));
  });
});

test('runTask allows presentation.build with previewHtmlPath inside a real git repository without SCOPE_VIOLATION', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-git-scope-'));
  const workspace = join(root, 'workspace');
  await mkdir(join(workspace, 'out'), { recursive: true });
  await writeFile(join(workspace, 'README.md'), '# Git Repo Deck Test\n', 'utf8');
  await runGit(workspace, ['init']);
  await runGit(workspace, ['config', 'user.email', 'test@example.com']);
  await runGit(workspace, ['config', 'user.name', 'Test User']);
  await runGit(workspace, ['add', 'README.md']);
  await runGit(workspace, ['commit', '-m', 'init']);

  const makeDeck = (title) => ({
    title,
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title, subtitle: 'Git Scope Audit Regression' },
      { layout: 'sources', title: '参考来源', sources: [{ label: '仓库说明', ref: 'README.md' }] }
    ]
  });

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
    const encodedName = encodeToolName('presentation.build');
    if (modelRound === 1) {
      // Root-level .pptx + .html preview in a real git repo (reproduces SCOPE_VIOLATION)
      const args = JSON.stringify({
        path: 'workbuddy-behavior-security-insight-huawei.pptx',
        previewHtmlPath: 'workbuddy-behavior-security-insight-huawei.html',
        deck: makeDeck('Root Deck With Preview'),
        checkLayout: false
      });
      response.write(`data: ${JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_pptx_root', type: 'function', function: { name: encodedName, arguments: args } }] }, finish_reason: null }]
      })}\n\n`);
      response.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }
    if (modelRound === 2) {
      // Untracked subdirectory .pptx + .html preview (git status --untracked-files=normal emits `out/`)
      const args = JSON.stringify({
        path: 'out/nested-deck.pptx',
        previewHtmlPath: 'out/nested-deck.html',
        deck: makeDeck('Nested Dir Deck With Preview'),
        checkLayout: false
      });
      response.write(`data: ${JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_pptx_nested', type: 'function', function: { name: encodedName, arguments: args } }] }, finish_reason: null }]
      })}\n\n`);
      response.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }

    response.write('data: {"choices":[{"delta":{"content":"已成功生成 workbuddy-behavior-security-insight-huawei.pptx、workbuddy-behavior-security-insight-huawei.html 以及 out/nested-deck.pptx、out/nested-deck.html。"},"finish_reason":null}]}\n\n');
    response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
    response.end('data: [DONE]\n\n');
  });
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  await listenOnFetchablePort(server);
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const db = join(root, 'state.db');
  const res = await run([
    'task', '--provider', 'deepseek',
    '--workspace', workspace,
    '--harness-event-store', db,
    '--lease-capabilities', 'file.write',
    '--prompt', '在 Git 仓库根目录和 out 目录分别生成带 HTML 预览的 PPTX 演示文稿。'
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
    DDA_TEST_JEV_KEY: 'pptx-git-scope-key'
  });

  assert.equal(res.code, 0, `${res.stderr}\n${res.stdout}`);
  const payload = JSON.parse(res.stdout.trim());
  assert.equal(payload.ok, true);
  assert.equal(observedResults.length, 2, JSON.stringify(observedResults));
  assert.equal(observedResults[0]?.ok, true, JSON.stringify(observedResults[0]));
  assert.equal(observedResults[0]?.path, 'workbuddy-behavior-security-insight-huawei.pptx');
  assert.equal(observedResults[0]?.previewHtmlPath, 'workbuddy-behavior-security-insight-huawei.html');
  assert.equal(observedResults[1]?.ok, true, JSON.stringify(observedResults[1]));
  assert.equal(observedResults[1]?.path, 'out/nested-deck.pptx');
  assert.equal(observedResults[1]?.previewHtmlPath, 'out/nested-deck.html');

  const rootHtml = await readFile(join(workspace, 'workbuddy-behavior-security-insight-huawei.html'), 'utf8');
  assert.match(rootHtml, /Root Deck With Preview/);
  const nestedHtml = await readFile(join(workspace, 'out/nested-deck.html'), 'utf8');
  assert.match(nestedHtml, /Nested Dir Deck With Preview/);
});

test('assessRequestRisk enforces workspace boundary and secret checks on previewHtmlPath', () => {
  const workspaceRoot = join(tmpdir(), 'dda-risk-preview-workspace');
  const safe = assessRequestRisk({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'deck.pptx', previewHtmlPath: 'deck.html' },
    workspaceRoot,
    accessMode: 'REQUIRE_APPROVAL'
  });
  assert.equal(safe.dangerous, false);

  const escaped = assessRequestRisk({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'deck.pptx', previewHtmlPath: '../outside.html' },
    workspaceRoot,
    accessMode: 'REQUIRE_APPROVAL'
  });
  assert.equal(escaped.dangerous, true);
  assert.ok(escaped.reasons.includes('DANGEROUS_WRITE_OUTSIDE_WORKSPACE'));

  const secret = assessRequestRisk({
    capability: CAPABILITIES.WRITE_FILE,
    request: { path: 'deck.pptx', previewHtmlPath: '.env' },
    workspaceRoot,
    accessMode: 'FULL_ACCESS'
  });
  assert.equal(secret.dangerous, true);
  assert.ok(secret.reasons.includes('DANGEROUS_SECRET_FILE_PATH'));
});

test('huawei-exec corporate enhancements: selective emphasis, table colWidths, summary highlight bullets, corporate diagram tones, and skip-rank flowchart detour', async () => {
  const deckSpec = {
    title: '华为汇报高阶版式验证',
    theme: 'huawei-exec',
    slides: [
      {
        layout: 'cards',
        kicker: '01 / 重点聚焦',
        title: '仅重点卡片标红，其余卡片保持炭灰克制',
        cards: [
          { badge: 'CORE', title: '重点风险卡', body: '用于承载核心告警结论', emphasis: true },
          { badge: 'BASE', title: '常规结构卡', body: '保持炭灰细线克制呈现' }
        ]
      },
      {
        layout: 'table',
        kicker: '02 / 比例表格',
        title: '自定义列宽与深炭表头提升长文本可读性',
        columns: ['维度', '现状基线', '风险影响与处置建议'],
        colWidths: [1.5, 2.0, 4.5],
        rows: [
          ['权限模式', '默认权限', '保留越界与高危操作人工确认点，禁止长期全局放开']
        ]
      },
      {
        layout: 'flowchart',
        kicker: '03 / 跨层绕行',
        title: '跨层跳转边自动走外侧通道，避免穿模中间节点',
        direction: 'LR',
        nodes: [
          { id: 's', label: '入口', kind: 'start' },
          { id: 'd1', label: '是否短路?', kind: 'decision' },
          { id: 'p1', label: '规则校验', kind: 'process' },
          { id: 'p2', label: '人工审批', kind: 'process' },
          { id: 'e', label: '审计留痕', kind: 'end' }
        ],
        edges: [
          { from: 's', to: 'd1' },
          { from: 'd1', to: 'e', label: '短路直达', condition: 'no' },
          { from: 'd1', to: 'p1', label: '常规路径', condition: 'yes' },
          { from: 'p1', to: 'p2' },
          { from: 'p2', to: 'e' }
        ]
      },
      {
        layout: 'summary',
        kicker: '04 / 总结行动',
        title: '结构化行动清单杜绝右侧高框空洞',
        takeaways: ['结论一：确定性规则是行为安全底座', '结论二：AI 审查仅作为可选增量层'],
        highlight: {
          title: '即刻行动清单',
          body: '落地前先核对三项关键开关：',
          bullets: ['锁定默认权限档位', '按场景开启注入防护', '收紧 MCP 与工作区信任白名单']
        }
      }
    ]
  };

  const { deck, buffer, audit } = await buildPresentationBuffer(deckSpec);
  assert.equal(audit.ok, true, JSON.stringify(audit.warnings));
  assert.equal(deck.slides[0].cards[0].emphasis, true);
  assert.equal(deck.slides[0].cards[1].emphasis, false);
  assert.ok(Array.isArray(deck.slides[1].colWidths) && deck.slides[1].colWidths.length === 3);
  assert.equal(deck.slides[3].highlight.bullets.length, 3);

  const meta = await readPptxMetadata(buffer, { includeSlideText: true });
  assert.equal(meta.slideCount, 4);
  assert.match(meta.excerpts[3], /锁定默认权限档位/);

  const html = renderDeckPreviewHtml(deck);
  assert.match(html, /border:1\.5px solid (?:#191919|var\(--border\))/i, 'huawei-exec emphasized card should use clean white box with crisp black border');
  assert.match(html, /<colgroup><col style="width:18\.8%;">/i);
  assert.match(html, /stroke="#191919"/i, 'huawei-exec flowchart edges should use crisp black lines');
  assert.doesNotMatch(html, /stroke="#1F6F5B"/i, 'huawei-exec clean style avoids green flowchart edges');
  assert.match(html, /锁定默认权限档位/);

  const visual = await checkDeckPreviewLayout(html);
  assert.notEqual(visual.status, 'ISSUES_FOUND', JSON.stringify(visual));

  // Verify audit flags dense TB flowcharts (>7 nodes)
  const denseTbAudit = auditDeckSpec({
    title: 'TB Dense Audit',
    theme: 'huawei-exec',
    slides: [{
      layout: 'flowchart',
      title: '过长纵向流程图提醒',
      direction: 'TB',
      nodes: Array.from({ length: 8 }, (_, i) => ({ id: `n${i}`, label: `节点${i}`, kind: i === 0 ? 'start' : (i === 7 ? 'end' : 'process') })),
      edges: Array.from({ length: 7 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}` }))
    }]
  });
  assert.ok(denseTbAudit.warnings.some((w) => w.code === 'FLOWCHART_TB_DENSE'), JSON.stringify(denseTbAudit.warnings));
});

test('needsProjectTool covers presentation tools and missing parent directory yields actionable guidance', async () => {
  assert.equal(needsProjectTool('presentation.build'), true);
  assert.equal(needsProjectTool('presentation.inspect_style'), true);

  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-parent-missing-'));
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  await assert.rejects(
    () => registry.invoke('presentation.build', {
      path: 'nonexistent-dir/demo.pptx',
      checkLayout: false,
      deck: { title: 'Missing Dir Deck', slides: [{ layout: 'cover', title: 'Cover' }] }
    }),
    (error) => {
      assert.equal(error.code, 'SAFETY_WORKSPACE_PARENT_NOT_FOUND');
      assert.match(error.message, /write to the workspace root \(e\.g\. "demo\.pptx"\)/);
      return true;
    }
  );
});

test('runTask keeps full-executor for PPT prompts and continues once when model outputs text without calling presentation.build', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-continuation-'));
  const workspace = join(root, 'workspace');
  await mkdir(workspace, { recursive: true });
  await writeFile(join(workspace, 'README.md'), '# Demo Workspace\n', 'utf8');

  const deckPayload = {
    title: '产品行为安全洞察',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '产品行为安全洞察', subtitle: '自动续跑回归验证' },
      { layout: 'bullets', title: '核心发现', bullets: ['默认权限边界清晰', '完整审计链路可追踪'] }
    ]
  };

  let modelRound = 0;
  let jevProfileQuestions = 0;
  let continuationPromptSeen = false;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (request.url?.endsWith('/jev')) {
      const answers = Object.fromEntries(Object.entries(body.questions ?? {}).map(([name, question]) => {
        const criteria = question?.criteria ?? {};
        const keys = Object.keys(criteria);
        if (keys.includes('external-lookup') && keys.includes('full-executor')) {
          jevProfileQuestions += 1;
          return [name, { choice: 'external-lookup' }];
        }
        const preferred = ['ALLOW', 'SUFFICIENT', 'NONE', 'LOCAL_CONTINUE', 'PASS', 'STOP_SUCCESS'];
        const choice = preferred.find((candidate) => keys.includes(candidate)) ?? keys[0];
        return [name, choice === undefined ? null : { choice }];
      }));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ answers }));
      return;
    }

    modelRound += 1;
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const encodedName = encodeToolName('presentation.build');
    const advertisedNames = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
    assert.ok(advertisedNames.includes(encodedName), `expected ${encodedName} in tools: ${JSON.stringify(advertisedNames)}`);

    if (modelRound === 1) {
      // Simulate the failure mode: model outputs only a text outline without calling presentation.build
      response.write('data: {"choices":[{"delta":{"content":"以下是产品行为安全洞察 PPT 大纲：1. 封面 2. 核心发现"},"finish_reason":null}]}\n\n');
      response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }

    if (modelRound === 2) {
      const allText = JSON.stringify(body.messages ?? []);
      continuationPromptSeen = allText.includes('HOST_DELIVERABLE_UNVERIFIED') && allText.includes('presentation.build');
      const args = JSON.stringify({ path: 'insight.pptx', deck: deckPayload, checkLayout: false });
      response.write(`data: ${JSON.stringify({
        choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_pptx_retry', type: 'function', function: { name: encodedName, arguments: args } }] }, finish_reason: null }]
      })}\n\n`);
      response.write('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n');
      response.end('data: [DONE]\n\n');
      return;
    }

    response.write('data: {"choices":[{"delta":{"content":"已生成 2 页演示文稿 insight.pptx。"},"finish_reason":null}]}\n\n');
    response.write('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n');
    response.end('data: [DONE]\n\n');
  });
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  await listenOnFetchablePort(server);
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  const db = join(root, 'state.db');
  const res = await run([
    'task', '--provider', 'deepseek',
    '--workspace', workspace,
    '--harness-event-store', db,
    '--lease-capabilities', 'file.write',
    '--prompt', '输出一份产品行为安全洞察ppt'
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
    DDA_TEST_JEV_KEY: 'pptx-continuation-key'
  });

  assert.equal(res.code, 0, `${res.stderr}\n${res.stdout}`);
  const payload = JSON.parse(res.stdout.trim());
  assert.equal(payload.ok, true);
  assert.equal(payload.verification?.status, 'PASS', JSON.stringify(payload.verification));
  assert.equal(jevProfileQuestions, 0, 'PPT deliverable request must lock full-executor without Jev read-only downgrade');
  assert.equal(continuationPromptSeen, true, 'expected HOST_DELIVERABLE_UNVERIFIED continuation reminder');
  assert.equal(modelRound, 3);

  const writtenBytes = await readFile(join(workspace, 'insight.pptx'));
  const writtenMeta = await readPptxMetadata(writtenBytes, { includeSlideText: true });
  assert.equal(writtenMeta.slideCount, 2);
});

test('presentation.build schema accepts sidebar.items[].kind/shape/type/emphasis, sidebar.nodes, theme aliases, and table numeric cells', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-sidebar-kind-'));
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  const deck = {
    title: '架构与侧栏兼容性回归',
    theme: 'huawei',
    slides: [
      { layout: 'cover', title: '架构与侧栏兼容性回归' },
      {
        layout: 'metrics',
        title: '核心指标',
        metrics: [{ value: 99.9, unit: '%', label: '可用性', subtitle: '全年 SLA', tone: 'accent' }]
      },
      {
        layout: 'architecture',
        title: '分层与贯穿式安全侧栏',
        layers: [
          { id: 'l1', title: '接入层', nodes: [{ id: 'gw', label: 'API Gateway', kind: 'gateway' }] },
          { id: 'l2', title: '执行层', nodes: [{ id: 'eng', label: 'Runtime', kind: 'service' }] }
        ],
        sidebar: {
          id: 'sec',
          title: '安全与治理',
          badge: 'CROSS-CUTTING',
          items: [
            { id: 'sb1', label: '权限门禁', detail: '最小权限校验', kind: 'component', emphasis: true },
            { id: 'sb2', label: '审计日志', detail: '全链路留痕', shape: 'store', type: 'service', tone: 'neutral' }
          ]
        },
        edges: [{ from: 'gw', to: 'eng', dashed: true, note: '受控转发' }]
      },
      {
        layout: 'cards',
        title: '卡片别名兼容',
        cards: [
          { number: '01', name: '卡片一', subtitle: '子标题', detail: '内容一' },
          { tag: '02', label: '卡片二', description: '内容二', tone: 'accent' }
        ]
      },
      {
        layout: 'table',
        title: '数值单元格兼容',
        columns: ['指标', '数值', '是否通过'],
        rows: [
          ['延迟(ms)', 42, true],
          ['溢出数', 0, true]
        ]
      },
      {
        layout: 'sources',
        title: '参考来源',
        sources: [{ heading: '架构设计', path: 'docs/ARCH.md', body: '系统分层说明', date: '2026-12-03', type: 'doc' }]
      }
    ]
  };

  const result = await registry.invoke('presentation.build', {
    path: 'sidebar-compat.pptx',
    deck,
    checkLayout: false
  });
  assert.equal(result.ok, true);
  assert.equal(result.theme, 'huawei-exec');
  assert.equal(result.slideCount, 6);
});

test('headless browser session shares one browser and degrades cleanly when close or layout check hangs', async () => {
  // 1. closeHeadlessBrowser never hangs even if browser.close() never resolves
  const hangingBrowser = { close: () => new Promise(() => {}) };
  const t0 = Date.now();
  await closeHeadlessBrowser(hangingBrowser, { timeoutMs: 220 });
  assert.ok(Date.now() - t0 < 1500, 'closeHeadlessBrowser must return promptly on stalled browser.close()');

  // 2. Shared session launches once across buildPresentationBuffer (SVG) + checkDeckPreviewLayout
  let launchCount = 0;
  let closeCount = 0;
  const fakePng = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
  const fakeBrowser = {
    newContext: async () => ({
      newPage: async () => ({
        setDefaultTimeout: () => {},
        setViewportSize: async () => {},
        setContent: async () => {},
        screenshot: async () => fakePng,
        evaluate: async () => ({ checkedSlides: 1, overflows: [], overlaps: [], outOfBounds: [] })
      }),
      close: async () => {}
    }),
    close: async () => { closeCount += 1; }
  };
  const session = createHeadlessBrowserSession({
    launch: async () => {
      launchCount += 1;
      return { browser: fakeBrowser, engine: 'fake-chromium' };
    }
  });
  const svgDeck = {
    title: 'Shared Browser Deck',
    slides: [{
      layout: 'diagram',
      title: 'SVG Diagram',
      svg: '<svg viewBox="0 0 100 60" xmlns="http://www.w3.org/2000/svg"><rect width="100" height="60" fill="#111"/></svg>'
    }]
  };
  try {
    const { deck, buffer } = await buildPresentationBuffer(svgDeck, { browserSession: session });
    assert.ok(buffer.byteLength > 1000);
    const check = await checkDeckPreviewLayout(renderDeckPreviewHtml(deck), { browserSession: session });
    assert.equal(check.status, 'PASS');
    assert.equal(check.engine, 'fake-chromium');
    assert.equal(launchCount, 1);
    assert.equal(closeCount, 0);
  } finally {
    await session.close();
  }
  assert.equal(closeCount, 1);

  // 3. Stalled layout check degrades gracefully to UNAVAILABLE instead of hanging
  const stalledSession = createHeadlessBrowserSession({
    launch: async () => ({
      browser: {
        newContext: async () => ({
          newPage: async () => ({
            setDefaultTimeout: () => {},
            setContent: () => new Promise(() => {})
          }),
          close: () => new Promise(() => {})
        }),
        close: () => new Promise(() => {})
      },
      engine: 'stalled-msedge'
    }),
    closeTimeoutMs: 200
  });
  const t1 = Date.now();
  const stalledResult = await checkDeckPreviewLayout('<html><body></body></html>', {
    browserSession: stalledSession,
    timeoutMs: 2000
  });
  await stalledSession.close();
  assert.equal(stalledResult.status, 'UNAVAILABLE');
  assert.match(stalledResult.note, /HEADLESS_BROWSER_TIMEOUT/i);
  assert.ok(Date.now() - t1 < 9000, `stalled layout check took too long: ${Date.now() - t1}ms`);
});

test('presentation.inspect_style handles >16 MiB .pptx files and presentation.build accepts top-level theme/style and slide-level tone', async (t) => {
  const { crc32, deflateRawSync } = await import('node:zlib');
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-large-style-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  // Build a >16 MiB .pptx reference deck containing an 18 MiB uncompressed media entry + Huawei-like theme XML
  const baseNs = 'http://schemas.openxmlformats.org';
  const relNs = `${baseNs}/officeDocument/2006/relationships`;
  const pkgRelNs = `${baseNs}/package/2006/relationships`;
  const pNs = `${baseNs}/presentationml/2006/main`;
  const aNs = `${baseNs}/drawingml/2006/main`;
  const xmlParts = {
    '_rels/.rels': `<Relationships xmlns="${pkgRelNs}"><Relationship Id="rId1" Type="${relNs}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
    '[Content_Types].xml': `<Types xmlns="${baseNs}/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`,
    'ppt/presentation.xml': `<p:presentation xmlns:p="${pNs}" xmlns:r="${relNs}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rIdMaster"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rIdSlide1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="${pkgRelNs}"><Relationship Id="rIdMaster" Type="${relNs}/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rIdSlide1" Type="${relNs}/slide" Target="slides/slide1.xml"/></Relationships>`,
    'ppt/slideMasters/slideMaster1.xml': `<p:sldMaster xmlns:p="${pNs}" xmlns:a="${aNs}"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></p:bgPr></p:bg></p:cSld></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': `<Relationships xmlns="${pkgRelNs}"><Relationship Id="rIdTheme" Type="${relNs}/theme" Target="../theme/theme1.xml"/></Relationships>`,
    'ppt/theme/theme1.xml': `<a:theme xmlns:a="${aNs}" name="LargeCorporate"><a:themeElements><a:clrScheme name="Corp"><a:dk1><a:srgbClr val="191919"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="2B303A"/></a:dk2><a:lt2><a:srgbClr val="F7F8FA"/></a:lt2><a:accent1><a:srgbClr val="C7000B"/></a:accent1><a:accent2><a:srgbClr val="1E4E79"/></a:accent2></a:clrScheme><a:fontScheme name="Corp"><a:majorFont><a:latin typeface="Segoe UI"/><a:ea typeface="Microsoft YaHei"/></a:majorFont><a:minorFont><a:latin typeface="Segoe UI"/><a:ea typeface="Microsoft YaHei"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`,
    'ppt/slides/slide1.xml': `<p:sld xmlns:p="${pNs}" xmlns:a="${aNs}"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:rPr sz="2800"/><a:t>大型企业参考模板</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
  };
  const records = [];
  const directory = [];
  let offset = 0;
  const addEntry = (nameStr, buf, storeRaw = false) => {
    const name = Buffer.from(nameStr);
    const body = storeRaw ? buf : deflateRawSync(buf);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(storeRaw ? 0 : 8, 8);
    header.writeUInt32LE(crc32(buf), 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(buf.length, 22);
    header.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    header.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    records.push(header, name, body);
    directory.push(central, name);
    offset += header.length + name.length + body.length;
  };
  for (const [k, v] of Object.entries(xmlParts)) addEntry(k, Buffer.from(v), false);
  addEntry('ppt/media/large-hero.bin', Buffer.alloc(18 * 1024 * 1024, 0x55), true);
  const centralDir = Buffer.concat(directory);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(records.length / 3, 8);
  eocd.writeUInt16LE(records.length / 3, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  const largeBuf = Buffer.concat([...records, centralDir, eocd]);
  assert.ok(largeBuf.byteLength > 16 * 1024 * 1024);

  await writeFile(join(root, 'big-template.pptx'), largeBuf);

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  // 1. presentation.inspect_style must succeed on >16 MiB PPTX
  const inspected = await registry.invoke('presentation.inspect_style', { path: 'big-template.pptx' });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.slideCount, 1);
  assert.equal(inspected.palette.themeScheme.accent1, 'C7000B');

  // 2. presentation.build must accept top-level theme/style and slide-level tone/badge
  const builtTopTheme = await registry.invoke('presentation.build', {
    path: 'top-theme-and-slide-tone.pptx',
    theme: 'huawei-exec',
    style: { density: 'compact' },
    checkLayout: false,
    deck: {
      title: '顶层 theme 与页级 tone 回归验证',
      slides: [
        {
          layout: 'cover',
          title: '顶层 theme 与页级 tone 回归验证',
          subtitle: '验证 slides[0].tone 与 input.theme 均合法',
          tone: 'dark',
          badge: '2026 Q4'
        },
        {
          layout: 'bullets',
          title: '正文页也支持 tone 与 emphasis 字段',
          tone: 'accent',
          emphasis: true,
          bullets: ['支持超过 16 MiB 的参考 PPTX 模板读取与风格提取', '支持顶层 theme 与幻灯片级 tone']
        }
      ]
    }
  });
  assert.equal(builtTopTheme.ok, true);
  assert.equal(builtTopTheme.theme, 'huawei-exec');
  assert.equal(builtTopTheme.slideCount, 2);

  // 3. presentation.build with >16 MiB referenceStylePath applies extracted reference style
  const builtWithLargeRef = await registry.invoke('presentation.build', {
    path: 'large-ref-style.pptx',
    theme: 'huawei-exec',
    referenceStylePath: 'big-template.pptx',
    checkLayout: false,
    deck: {
      title: '大体积参考模板复用验证',
      slides: [{ layout: 'cover', title: '大体积参考模板复用验证', tone: 'dark' }]
    }
  });
  assert.equal(builtWithLargeRef.ok, true);
  assert.equal(builtWithLargeRef.referenceStylePath, 'big-template.pptx');

  // 4. deck.theme takes precedence over top-level input.theme when both are set
  const builtPrecedence = await registry.invoke('presentation.build', {
    path: 'theme-precedence.pptx',
    theme: 'huawei-exec',
    checkLayout: false,
    deck: {
      title: 'Theme 优先级验证',
      theme: 'huawei-keynote',
      slides: [{ layout: 'cover', title: 'Theme 优先级验证', tone: 'neutral' }]
    }
  });
  assert.equal(builtPrecedence.ok, true);
  assert.equal(builtPrecedence.theme, 'huawei-keynote');
});

test('sources layout accepts up to 24 items with automatic 2-column layout, clean Playwright check, and bounded maxItems diagnostics', async (t) => {
  assert.equal(MAX_SOURCES, 24);
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-sources-2col-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  const makeSources = (count) => Array.from({ length: count }, (_, idx) => ({
    label: `runtime/src/mod-${String(idx + 1).padStart(2, '0')}.mjs`,
    note: `模块 ${idx + 1} 实现与验收路径`
  }));

  // 1. 16 and 24 sources (with takeaway bar) compile cleanly into 2-column layout without overflow
  const built = await registry.invoke('presentation.build', {
    path: 'many-sources.pptx',
    previewHtmlPath: 'many-sources.html',
    checkLayout: true,
    deck: {
      title: '多来源双列排版验证',
      theme: 'huawei-exec',
      slides: [
        { layout: 'cover', title: '多来源双列排版验证' },
        {
          layout: 'sources',
          kicker: '01 / 参考来源（8条单列）',
          title: '少量来源保持单列布局',
          sources: makeSources(8)
        },
        {
          layout: 'sources',
          kicker: '02 / 参考来源（16条双列）',
          title: '16 条仓库源码路径自动切换双列排版',
          sources: makeSources(16),
          takeaway: '度量取自 workspace.repo_overview 与源码读取结果。'
        },
        {
          layout: 'sources',
          kicker: '03 / 参考来源（24条双列）',
          title: '24 条完整引用在双列紧凑模式下无溢出',
          sources: makeSources(24),
          takeaway: '超过 24 条来源时应拆分为两页 sources。'
        }
      ]
    }
  });

  assert.equal(built.ok, true);
  assert.equal(built.slideCount, 4);
  assert.equal(built.layoutAudit.ok, true, JSON.stringify(built.layoutAudit.warnings));
  assert.notEqual(built.visualCheck.status, 'ISSUES_FOUND', JSON.stringify(built.visualCheck));

  const pptxBytes = await readFile(join(root, 'many-sources.pptx'));
  const meta = await readPptxMetadata(pptxBytes, { includeSlideText: true });
  assert.equal(meta.slideCount, 4);
  assert.match(meta.excerpts[2], /runtime\/src\/mod-01\.mjs/);
  assert.match(meta.excerpts[3], /runtime\/src\/mod-01\.mjs/);

  const { fromBufferPromise } = await import('yauzl');
  const zip = await fromBufferPromise(pptxBytes, { strictFileNames: true });
  const slideXml = new Map();
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName === 'ppt/slides/slide3.xml' || entry.fileName === 'ppt/slides/slide4.xml') {
        const chunks = [];
        for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
        slideXml.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
      }
    }
  } finally {
    zip.close();
  }
  assert.match(slideXml.get('ppt/slides/slide3.xml') || '', /runtime\/src\/mod-16\.mjs/);
  assert.match(slideXml.get('ppt/slides/slide4.xml') || '', /runtime\/src\/mod-24\.mjs/);

  const html = await readFile(join(root, 'many-sources.html'), 'utf8');
  assert.equal((html.match(/class="sources-grid"/gu) || []).length, 2, 'only >8 sources slides should render 2-column grid');
  assert.match(html, /runtime\/src\/mod-24\.mjs/);

  // 2. Overly verbose 24 sources trigger static ESTIMATED_OVERFLOW warning
  const denseAudit = auditDeckSpec({
    title: 'Dense Sources Audit',
    theme: 'huawei-exec',
    slides: [{
      layout: 'sources',
      title: '超长来源列表溢出预警',
      takeaway: '底栏结论进一步压缩正文高度。',
      sources: Array.from({ length: 24 }, (_, idx) => ({
        label: `docs/architecture/deep-subsystem-specification-${idx + 1}.md`,
        ref: `runtime/src/host/very-long-implementation-module-path-${idx + 1}.mjs`,
        note: '这是一段非常冗长的来源说明文字，用于验证单页来源列表文字过多时静态审计能够提前发出溢出告警。'
      }))
    }]
  });
  assert.ok(denseAudit.warnings.some((w) => w.code === 'ESTIMATED_OVERFLOW'), JSON.stringify(denseAudit.warnings));

  // 3. >24 sources fail schema validation with actual count and max bound
  await assert.rejects(
    () => registry.invoke('presentation.build', {
      path: 'too-many-sources.pptx',
      checkLayout: false,
      deck: {
        title: '超出上限验证',
        slides: [{
          layout: 'sources',
          title: '来源超限',
          sources: makeSources(MAX_SOURCES + 1)
        }]
      }
    }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.deck\.slides\[0\]\.sources has too many items \(25, max 24\)/);
      return true;
    }
  );
});

test('Doubao-style micro-typography, section/comparison/qa-grid layouts, rightmost sequence self-call flip, and wordiness audits work cleanly', async () => {
  const deckSpec = {
    title: 'dda 胶片升级验证',
    theme: 'light-exec',
    style: { coverStyle: 'executive', headerStyle: 'executive', cornerStyle: 'rounded', footerRule: true },
    slides: [
      {
        layout: 'cover',
        kicker: '面向 Windows / Linux / HarmonyOS 的本地 Agent 运行时',
        title: 'dda：可审计的本地 Agent Harness',
        subtitle: '把可信边界写进代码，而不是依赖模型自述',
        tags: ['确定性门控', '一次性 PolicyLease']
      },
      {
        layout: 'section',
        number: '01',
        kicker: 'ARCHITECTURE',
        title: '核心边界与受控写入',
        subtitle: '用配对对照、时序左翻与网格问答提升可读性',
        tags: ['硬边界', '写前复检', '源码可证']
      },
      {
        layout: 'comparison',
        kicker: '01 / 核心边界',
        title: 'dda 是什么：有硬边界的本地运行时',
        leftHeading: '它做的事',
        rightHeading: '它不做的事',
        leftTone: 'success',
        rightTone: 'danger',
        pairs: [
          { topic: '执行范围', left: '工作区多步任务', leftDetail: '读、检索、改文件、构建测试', right: '严禁模型自授权', rightDetail: '不签租约，不越界访问' },
          { topic: '副作用', left: '六段受控闭环', leftDetail: 'Intent → 门控 → 审批 → 租约', right: '无审批通道即拒', rightDetail: '绝不降级成高风险照跑' },
          { topic: '审计记录', left: '事件溯源 + 投影', leftDetail: '事实追加落库，可重建视图', right: '不存隐藏思维链', rightDetail: '只存决策摘要与真实回执' }
        ],
        takeaway: '模型决定怎么走；能不能走由确定性组件回答。'
      },
      {
        layout: 'sequence',
        kicker: '02 / 受控写入',
        title: '最右侧 Executor 自调用自动向左翻转不越界',
        actors: [
          { id: 'model', label: '模型', detail: 'task-runner' },
          { id: 'gate', label: '确定性门控', detail: 'deterministic-gate' },
          { id: 'lease', label: 'PolicyLease', detail: '一次性租约' },
          { id: 'exec', label: 'Executor', detail: '平台执行器' }
        ],
        messages: [
          { from: 'model', to: 'gate', label: 'file.write{expectedDigest}' },
          { from: 'gate', to: 'lease', label: '签发 scope+TTL 租约' },
          { from: 'lease', to: 'exec', label: '消费租约执行' },
          { from: 'exec', to: 'exec', label: '写前复检摘要，冲突即拒' },
          { from: 'exec', to: 'model', label: 'tool.result + 新 sha256', style: 'dashed' }
        ]
      },
      {
        layout: 'qa-grid',
        kicker: '03 / 关键追问',
        title: '内行常追问的 4 个问题',
        items: [
          { question: '租约能否绕过？', answer: '**不能**：签发回调仅在宿主侧，模型拿不到对象。', tag: 'controlled-tools.mjs', tone: 'accent' },
          { question: 'ALLOW 有无检查？', answer: '**有检查**：白名单强校验路径形态，快路径默认关闭。', tag: 'deterministic-gate.mjs', tone: 'success' },
          { question: '恢复会重放写入吗？', answer: '**不会**：仅带已核实摘要，replayWrites=false。', tag: 'task-harness.mjs', tone: 'secondary' },
          { question: '测试如何托底？', answer: '**209 个自动化测试**覆盖核心门控与 CLI 契约。', tag: 'runtime/test', tone: 'violet' }
        ]
      }
    ]
  };

  const { buffer, audit } = await buildPresentationBuffer(deckSpec);
  assert.equal(audit.ok, true, JSON.stringify(audit.warnings));
  const meta = await readPptxMetadata(buffer, { includeSlideText: true });
  assert.equal(meta.slideCount, 5);
  assert.match(meta.excerpts[0], /HarmonyOS/);
  assert.doesNotMatch(meta.excerpts[0], /HARMONYOS/);
  assert.match(meta.excerpts[2], /工作区多步任务/);
  assert.match(meta.excerpts[3], /写前复检摘要/);
  assert.match(meta.excerpts[4], /209 个自动化测试/);

  const html = renderDeckPreviewHtml(deckSpec);
  assert.match(html, /<strong class="lead-in">不能<\/strong>/);
  assert.match(html, /data-svg-box="seq-msg-4"/);

  const visual = await checkDeckPreviewLayout(html);
  if (visual.status !== 'UNAVAILABLE') {
    assert.equal(visual.status, 'PASS', JSON.stringify(visual));
    assert.equal(visual.outOfBounds.length, 0, JSON.stringify(visual.outOfBounds));
    assert.equal(visual.overflows.length, 0, JSON.stringify(visual.overflows));
  }

  // Verify new wordiness, double-banner, and takeaway-overuse audits
  const wordyAudit = auditDeckSpec({
    title: 'Wordy Check',
    slides: [
      { layout: 'bullets', title: 'S1', bullets: ['这是一条故意写得很长很长很长超过三十四个视觉单位用来验证字数预算告警是否正常触发的测试长句子'], takeaway: 'T1' },
      { layout: 'table', title: 'S2', columns: ['A', 'B'], rows: [['1', '2']], summary: 'S', takeaway: 'T2' },
      { layout: 'bullets', title: 'S3', bullets: ['a'], takeaway: 'T3' },
      { layout: 'bullets', title: 'S4', bullets: ['b'], takeaway: 'T4' },
      { layout: 'bullets', title: 'S5', bullets: ['c'], takeaway: 'T5' },
      { layout: 'bullets', title: 'S6', bullets: ['d'], takeaway: 'T6' }
    ]
  });
  const codes = new Set(wordyAudit.warnings.map((w) => w.code));
  assert.ok(codes.has('BULLET_TOO_LONG'), JSON.stringify(wordyAudit.warnings));
  assert.ok(codes.has('DOUBLE_BOTTOM_BANNER'), JSON.stringify(wordyAudit.warnings));
  assert.ok(codes.has('TAKEAWAY_OVERUSE'), JSON.stringify(wordyAudit.warnings));
});

test('architecture layout accepts 6-7 layers with compact adaptive spacing, clean Playwright check, overflow audit, and bounded maxItems diagnostics', async (t) => {
  assert.equal(MAX_ARCHITECTURE_LAYERS, 7);
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-arch-layers-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  const makeSixLayers = () => ([
    { id: 'shells', title: '客户端壳', badge: 'L1', nodes: [{ id: 'tauri', label: 'Tauri 桌面端', detail: 'desktop/' }, { id: 'arkui', label: 'HarmonyOS ArkUI', detail: 'entry/' }, { id: 'cli', label: 'Linux CLI', detail: 'linux-cli/' }] },
    { id: 'facade', title: '统一门面', badge: 'L2', nodes: [{ id: 'harness', label: 'HarnessFacade', detail: 'session-facade' }, { id: 'env', label: 'SessionEnvironment', detail: 'capabilities' }] },
    { id: 'host', title: '宿主编排', badge: 'L3', nodes: [{ id: 'orch', label: 'TaskOrchestrator', detail: '主调度循环' }, { id: 'disp', label: 'CommandDispatcher', detail: '命令分发' }, { id: 'proj', label: 'EventProjector', detail: '视图投影' }] },
    { id: 'plugins', title: '原子能力', badge: 'L4', nodes: [{ id: 'runner', label: 'TaskRunner', detail: '模型推理' }, { id: 'wsread', label: 'WorkspaceReadOnly', detail: '只读探测' }, { id: 'models', label: 'ModelTransport', detail: '流式协议' }] },
    { id: 'decision', title: '决策面', badge: 'L5', nodes: [{ id: 'jev', label: 'Jev Gate', detail: '确定性裁决' }, { id: 'bounded', label: 'BoundedCheck', detail: '收敛护栏' }, { id: 'fastpath', label: 'FastPath', detail: '短路判定' }] },
    { id: 'safety', title: '安全底座', badge: 'L6', nodes: [{ id: 'monitor', label: 'SafetyMonitor', detail: '一次性租约' }, { id: 'tools', label: 'ControlledTools', detail: '写前复检' }, { id: 'approval', label: 'ApprovalChannel', detail: '风险审批' }] }
  ]);

  const makeSevenLayers = () => ([
    ...makeSixLayers(),
    { id: 'storage', title: '持久化与执行', badge: 'L7', nodes: [{ id: 'journal', label: 'SQLite Journal', detail: '事件溯源' }, { id: 'exec', label: 'PlatformExecutor', detail: '受控落盘' }] }
  ]);

  // 1. 6-layer (with sidebar, edges & takeaway) and 7-layer architecture slides compile cleanly without overflow/overlap
  const built = await registry.invoke('presentation.build', {
    path: 'multi-layer-arch.pptx',
    previewHtmlPath: 'multi-layer-arch.html',
    checkLayout: true,
    deck: {
      title: '多层架构自适应排版验证',
      theme: 'huawei-exec',
      slides: [
        { layout: 'cover', title: '多层架构自适应排版验证' },
        {
          layout: 'architecture',
          kicker: '01 / 六层架构',
          title: 'dda 六层受控架构清晰呈现且无溢出',
          layers: makeSixLayers(),
          sidebar: {
            id: 'audit',
            title: '全链路审计',
            items: [
              { id: 'sb1', label: '事件溯源', detail: 'append-only' },
              { id: 'sb2', label: '内容摘要', detail: 'sha256 校验' },
              { id: 'sb3', label: '一次性租约', detail: 'TTL+scope' }
            ]
          },
          edges: [
            { from: 'tauri', to: 'harness' },
            { from: 'harness', to: 'orch' },
            { from: 'orch', to: 'runner' },
            { from: 'orch', to: 'jev' },
            { from: 'jev', to: 'monitor' },
            { from: 'monitor', to: 'sb3', style: 'dashed' }
          ],
          takeaway: '模型只提意图，确定性决策面与一次性租约共同守住副作用边界。'
        },
        {
          layout: 'architecture',
          kicker: '02 / 七层全栈',
          title: '七层全栈架构自动启用紧凑间距与字号',
          layers: makeSevenLayers(),
          takeaway: '最多支持 7 层架构堆叠，超过 7 层建议拆分为总览页与子系统页。'
        }
      ]
    }
  });

  assert.equal(built.ok, true);
  assert.equal(built.slideCount, 3);
  assert.equal(built.layoutAudit.ok, true, JSON.stringify(built.layoutAudit.warnings));
  assert.notEqual(built.visualCheck.status, 'ISSUES_FOUND', JSON.stringify(built.visualCheck));

  const pptxBytes = await readFile(join(root, 'multi-layer-arch.pptx'));
  const meta = await readPptxMetadata(pptxBytes, { includeSlideText: true });
  assert.equal(meta.slideCount, 3);
  assert.match(meta.excerpts[1], /安全底座/);
  assert.match(meta.excerpts[2], /持久化与执行/);

  const html = await readFile(join(root, 'multi-layer-arch.html'), 'utf8');
  assert.match(html, /SafetyMonitor/);
  assert.match(html, /SQLite Journal/);

  // 2. Dense 7-layer slide with callout + takeaway + verbose details triggers static ESTIMATED_OVERFLOW warning
  const denseAudit = auditDeckSpec({
    title: 'Dense Architecture Audit',
    theme: 'huawei-exec',
    slides: [{
      layout: 'architecture',
      title: '七层加底栏加说明条溢出预警',
      subtitle: '副标题进一步压缩内容区域高度',
      callout: '底部补充说明进一步挤压每层可用高度。',
      takeaway: '底栏结论进一步压缩正文高度。',
      layers: makeSevenLayers().map((layer) => ({
        ...layer,
        nodes: layer.nodes.map((node) => ({
          ...node,
          detail: '这是一段非常冗长的节点描述文字用于触发多层紧凑模式下的静态溢出预警提示'
        }))
      }))
    }]
  });
  assert.ok(denseAudit.warnings.some((w) => w.code === 'ESTIMATED_OVERFLOW'), JSON.stringify(denseAudit.warnings));

  // 3. >7 layers fail schema validation with actual count and max bound
  await assert.rejects(
    () => registry.invoke('presentation.build', {
      path: 'too-many-layers.pptx',
      checkLayout: false,
      deck: {
        title: '超出层数上限验证',
        slides: [{
          layout: 'architecture',
          title: '架构层数超限',
          layers: Array.from({ length: MAX_ARCHITECTURE_LAYERS + 1 }, (_, idx) => ({
            title: `第 ${idx + 1} 层`,
            nodes: [`节点 ${idx + 1}`]
          }))
        }]
      }
    }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.deck\.slides\[0\]\.layers has too many items \(8, max 7\)/);
      return true;
    }
  );
});

test('briefing quality guardrails: vanity/skew chart audits, sparse-void/kicker/colWidths/wrap audits, skip-layer architecture routing, and SVG-label overlap detection', async () => {
  // 1. Audit flags vanity file-count & extreme-skew bar chart, sparse panels, missing colWidths, missing kickers, flowchart orphan wrap, and takeaway+table.summary overuse
  const flawedAudit = auditDeckSpec({
    title: 'DDA Briefing Audit Regression',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: 'dda Harness' },
      {
        layout: 'chart',
        title: '分层分布：能力在模块里，不在入口里',
        chart: {
          type: 'bar',
          title: 'runtime/src 各层模块数（个）',
          categories: ['src 根', 'decision', 'host', 'platform', 'plugins', 'kernel'],
          series: [{ name: '模块数', values: [127, 18, 12, 9, 8, 2] }]
        },
        bullets: [
          '入口仅 54 行',
          'decision 18 个模块',
          'kernel 2 个会话对象'
        ],
        takeaway: '模块边界清晰'
      },
      {
        layout: 'flow',
        title: '修复闭环',
        steps: [
          { label: '01', title: '提案补丁', detail: '先过审批。' },
          { label: '02', title: '宿主执行', detail: '记录回执。' },
          { label: '03', title: '验收比对', detail: '拒绝重复。' },
          { label: '04', title: '写入定论', detail: '禁止跳步。' }
        ],
        takeaway: '跑过了不等于通过了'
      },
      {
        layout: 'table',
        title: '机制与代码位置对照',
        columns: ['机制', '代码位置', '确定约束'],
        rows: [
          ['有限候选', 'runtime/src/decision/types.mjs', '四值门禁'],
          ['只读快路径', 'runtime/src/decision/readonly-fast-path.mjs', '默认关闭'],
          ['单次租赁', 'runtime/src/runtime-safety-monitor.mjs', '用后即废'],
          ['审批会话', 'runtime/src/kernel/approval-session.mjs', '单待决']
        ],
        summary: '以上均可抽查'
      },
      {
        layout: 'flowchart',
        title: '工具门禁路由',
        direction: 'LR',
        nodes: [
          { id: 'n1', label: '模型提交工具调用', kind: 'start' },
          { id: 'n2', label: '只读?', kind: 'decision' },
          { id: 'n3', label: '只读快路径', kind: 'process' },
          { id: 'n4', label: 'BLOCK 并给原因', kind: 'process' },
          { id: 'n5', label: '需确认?', kind: 'decision' },
          { id: 'n6', label: '审批与租赁', kind: 'process' },
          { id: 'n7', label: '执行回执', kind: 'end' }
        ],
        edges: [
          { from: 'n1', to: 'n2' },
          { from: 'n2', to: 'n3', condition: 'yes' },
          { from: 'n2', to: 'n4', condition: 'no' },
          { from: 'n4', to: 'n5' },
          { from: 'n5', to: 'n6', condition: 'yes' },
          { from: 'n6', to: 'n7' }
        ],
        takeaway: '四出口'
      },
      { layout: 'summary', title: '尾声', takeaways: ['权限是对象'], highlight: { title: '动作', body: '看源码' }, takeaway: '读代码' },
      { layout: 'bullets', title: '补充一', bullets: ['条目一'], takeaway: 'T1' },
      { layout: 'bullets', title: '补充二', bullets: ['条目二'], takeaway: 'T2' },
      { layout: 'bullets', title: '补充三', bullets: ['条目三'] },
      { layout: 'bullets', title: '补充四', bullets: ['条目四'] }
    ]
  });
  const codes = new Set(flawedAudit.warnings.map((w) => w.code));
  assert.ok(codes.has('CHART_VANITY_COUNT'), JSON.stringify(flawedAudit.warnings));
  assert.ok(codes.has('CHART_EXTREME_SKEW'), JSON.stringify(flawedAudit.warnings));
  assert.ok(codes.has('PANEL_SPARSE_VOID'), JSON.stringify(flawedAudit.warnings));
  assert.ok(codes.has('TABLE_MISSING_COLWIDTHS'), JSON.stringify(flawedAudit.warnings));
  assert.ok(codes.has('FLOWCHART_LABEL_WRAP_RISK'), JSON.stringify(flawedAudit.warnings));
  assert.ok(codes.has('MISSING_SECTION_KICKERS'), JSON.stringify(flawedAudit.warnings));
  assert.ok(codes.has('TAKEAWAY_OVERUSE'), JSON.stringify(flawedAudit.warnings));

  // 2. Skip-layer architecture edges & dual-skip flowchart edges route cleanly without any SVG edge-label overlapping nodes
  const diagramDeck = {
    title: 'Diagram Routing Regression',
    theme: 'huawei-exec',
    slides: [
      {
        layout: 'architecture',
        kicker: '01 / 架构分层',
        title: '五层架构跨层连线走空白通道，不压中间层节点',
        layers: [
          { id: 'l1', title: '客户端壳', tone: 'accent', nodes: [{ id: 'tauri', label: 'Tauri 桌面' }, { id: 'ark', label: 'ArkUI 鸿蒙' }, { id: 'cli', label: 'linux-cli' }] },
          { id: 'l2', title: '编排入口', tone: 'secondary', nodes: [{ id: 'facade', label: 'HarnessFacade', emphasis: true }, { id: 'orch', label: 'task-orchestrator' }, { id: 'disp', label: 'command-dispatcher' }] },
          { id: 'l3', title: '原子能力', tone: 'emerald', nodes: [{ id: 'runner', label: 'task-runner' }, { id: 'ro', label: 'workspace-readonly' }, { id: 'openai', label: 'model-openai', kind: 'external' }] },
          { id: 'l4', title: '决策面', tone: 'amber', nodes: [{ id: 'jev', label: 'Jev engine' }, { id: 'bj', label: 'bounded-judgments' }, { id: 'rfp', label: 'readonly-fast-path' }] },
          { id: 'l5', title: '安全底座', tone: 'secondary', nodes: [{ id: 'sm', label: 'safety-monitor', kind: 'gateway' }, { id: 'ct', label: 'controlled-tools', kind: 'gateway' }, { id: 'fs', label: 'filesystem-access', kind: 'gateway' }] }
        ],
        sidebar: {
          id: 'inv',
          title: '不变量',
          items: [
            { id: 's1', label: 'CONTROLLED', detail: '受控模式' },
            { id: 's2', label: '单次 Lease', detail: '用后即废' },
            { id: 's3', label: '路径守卫', detail: '工作区隔离' },
            { id: 's4', label: '宿主回执', detail: '摘要验真' }
          ]
        },
        edges: [
          { from: 'tauri', to: 'facade' },
          { from: 'facade', to: 'orch' },
          { from: 'orch', to: 'jev', label: '送有限候选', style: 'dashed' },
          { from: 'runner', to: 'sm', label: '领租赁' },
          { from: 'jev', to: 'sm', label: '判定结果' }
        ],
        takeaway: '换壳不改语义：跨层连线走清晰通道。'
      },
      {
        layout: 'flowchart',
        kicker: '02 / 门禁路由',
        title: '双跳级边同心绕行且分槽入点，零交叉零压字',
        direction: 'LR',
        nodes: [
          { id: 'in', label: '提案工具', kind: 'start' },
          { id: 'isro', label: '区内只读?', kind: 'decision' },
          { id: 'fast', label: '只读快路径', detail: '默认关闭', kind: 'process' },
          { id: 'red', label: '命中红线?', kind: 'decision' },
          { id: 'jev', label: 'Jev 裁决', kind: 'process' },
          { id: 'ask', label: '需确认?', kind: 'decision' },
          { id: 'apr', label: '审批与租赁', kind: 'process' },
          { id: 'exec', label: '宿主执行', kind: 'process' },
          { id: 'out', label: '输出回执', kind: 'end' }
        ],
        edges: [
          { from: 'in', to: 'isro' },
          { from: 'isro', to: 'fast', label: '是', condition: 'yes' },
          { from: 'isro', to: 'red', label: '否', condition: 'no' },
          { from: 'fast', to: 'exec' },
          { from: 'red', to: 'jev', label: '否', condition: 'no' },
          { from: 'jev', to: 'ask' },
          { from: 'ask', to: 'apr', label: '是', condition: 'yes' },
          { from: 'ask', to: 'exec', label: '否', condition: 'no' },
          { from: 'apr', to: 'exec' },
          { from: 'exec', to: 'out' }
        ]
      }
    ]
  };
  const { deck, buffer } = await buildPresentationBuffer(diagramDeck);
  const meta = await readPptxMetadata(buffer, { includeSlideText: true });
  assert.equal(meta.slideCount, 2);

  const html = renderDeckPreviewHtml(deck);
  const visual = await checkDeckPreviewLayout(html);
  if (visual.status !== 'UNAVAILABLE') {
    assert.equal(visual.status, 'PASS', JSON.stringify(visual));
    assert.deepEqual(visual.overlaps, [], JSON.stringify(visual.overlaps));
    assert.deepEqual(visual.overflows, [], JSON.stringify(visual.overflows));

    // 3. Verify checkDeckPreviewLayout detects intentional SVG edge-label overlapping a diagram node box
    const brokenSvgHtml = `<!doctype html><html><body>
      <section class="slide" data-slide="1" style="position:relative;width:1280px;height:720px;">
        <div class="box" data-box="arch-jev" style="position:absolute;left:300px;top:300px;width:200px;height:70px;">Jev engine</div>
        <svg style="position:absolute;inset:0;" viewBox="0 0 1280 720" width="1280" height="720">
          <rect data-svg-box="edge-label" x="350" y="320" width="80" height="24" rx="12" fill="#fff" stroke="#000"/>
        </svg>
      </section>
    </body></html>`;
    const brokenVisual = await checkDeckPreviewLayout(brokenSvgHtml);
    assert.equal(brokenVisual.status, 'ISSUES_FOUND');
    assert.ok(
      brokenVisual.overlaps.some((o) => o.boxes.includes('edge-label') && o.boxes.includes('arch-jev')),
      JSON.stringify(brokenVisual.overlaps)
    );
  }
});

test('presentation.build infers omitted slide layout from content fields and supports layout alias keys', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-infer-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  const built = await registry.invoke('presentation.build', {
    path: 'inferred-layouts.pptx',
    checkLayout: false,
    deck: {
      title: '省略 layout 自动推断回归验证',
      theme: 'huawei-exec',
      slides: [
        // 0: cover (omitted layout at index 0)
        { title: '省略 layout 自动推断回归验证', subtitle: '封面自动识别', tags: ['v1'] },
        // 1: agenda (omitted layout with items)
        { title: '目录', items: [{ number: '01', title: '架构' }, { number: '02', title: '门控' }] },
        // 2: metrics (omitted layout with metrics)
        { title: '核心规模', metrics: [{ value: '18', label: '内置版式' }, { value: '100%', label: '可编辑对象' }], bullets: ['**自动推断**：缺省 layout 时按内容字段识别'] },
        // 3: section (omitted layout with number/subtitle only)
        { number: '01', title: '核心架构', subtitle: '控制面与执行面分离' },
        // 4: architecture (reproduces input.deck.slides[4].layout omitted on layered architecture slide)
        {
          kicker: '02 / 架构',
          title: '五层结构：控制面、判定面与执行面彻底分开',
          layers: [
            { id: 'client', title: '客户端', nodes: [{ id: 'desktop', label: 'Tauri 桌面端' }, { id: 'cli', label: 'Linux CLI' }] },
            { id: 'host', title: '宿主编排', nodes: [{ id: 'orch', label: 'task-orchestrator' }, { id: 'gate', label: 'deterministic-gate' }] }
          ],
          sidebar: { id: 'sec', title: '安全边界', items: [{ id: 'lease', label: '一次性租约', detail: '用后即废' }] },
          edges: [{ from: 'desktop', to: 'orch' }]
        },
        // 5: flowchart (omitted layout with nodes/edges)
        {
          title: '门禁流程',
          nodes: [{ id: 's', label: '入口', kind: 'start' }, { id: 'e', label: '出口', kind: 'end' }],
          edges: [{ from: 's', to: 'e' }]
        },
        // 6: sequence (omitted layout with actors/messages)
        {
          title: '受控写入时序',
          actors: [{ id: 'a', label: '模型' }, { id: 'b', label: '宿主' }],
          messages: [{ from: 'a', to: 'b', label: '申请租约' }]
        },
        // 7: diagram (omitted layout with svg)
        {
          title: '自定义 SVG 图',
          svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><rect x="10" y="10" width="180" height="80" fill="#F7F8FA" stroke="#C7000B"/></svg>'
        },
        // 8: table (omitted layout with columns/rows)
        {
          title: '能力对比表',
          columns: ['模块', '职责'],
          rows: [['safety-monitor', '一次性租约'], ['task-orchestrator', '状态机调度']]
        },
        // 9: chart (omitted layout + unrelated type key falls back to structural inference)
        {
          type: 'bar',
          title: '测试覆盖趋势',
          chart: { type: 'bar', categories: ['Q1', 'Q2'], series: [{ name: '用例', values: [120, 210] }] }
        },
        // 10: comparison (omitted layout with pairs)
        {
          title: '边界对照',
          pairs: [
            { topic: '授权', left: '宿主签发租约', right: '禁止模型自授权' },
            { topic: '写入', left: '写前摘要复检', right: '禁止盲写覆盖' }
          ]
        },
        // 11: two-column (alias key type="two_column")
        {
          type: 'two_column',
          title: '双栏说明',
          left: { heading: '左侧', bullets: ['条目一'] },
          right: { heading: '右侧', bullets: ['条目二'] }
        },
        // 12: cards (omitted layout with cards)
        {
          title: '核心特性卡片',
          cards: [{ title: '特性 A', body: '确定性门控' }, { title: '特性 B', body: '事件溯源' }]
        },
        // 13: qa-grid (omitted layout with Q&A items)
        {
          title: '常见问题',
          items: [
            { question: '租约可复用吗？', answer: '**不能**，一次性消费。' },
            { question: '无审批通道怎么办？', answer: '**直接拒绝**，不降级放行。' }
          ]
        },
        // 14: flow (omitted layout with steps)
        {
          title: '执行步骤',
          steps: [{ title: '只读探测', detail: '收集证据' }, { title: '受控写入', detail: '校验摘要' }]
        },
        // 15: bullets (omitted layout with bullets)
        {
          title: '关键结论要点',
          bullets: ['**要点一**：省略 layout 仍可正常编译', '**要点二**：显式非法 layout 仍会被拒绝']
        },
        // 16: summary (omitted layout with takeaways)
        {
          title: '总结',
          takeaways: ['确定性门控保证副作用安全'],
          highlight: { title: '下一步', body: '运行全量回归测试' }
        },
        // 17: sources (omitted layout with sources)
        {
          title: '参考来源',
          sources: [{ label: 'runtime/src/presentation-builder.mjs', note: '布局推断与归一化' }]
        }
      ]
    }
  });

  assert.equal(built.ok, true);
  assert.equal(built.slideCount, 18);
  assert.deepEqual(built.layouts, [
    'cover',
    'agenda',
    'metrics',
    'section',
    'architecture',
    'flowchart',
    'sequence',
    'diagram',
    'table',
    'chart',
    'comparison',
    'two-column',
    'cards',
    'qa-grid',
    'flow',
    'bullets',
    'summary',
    'sources'
  ]);

  // Explicit unsupported layout value must still be rejected by tool schema
  await assert.rejects(
    () => registry.invoke('presentation.build', {
      path: 'invalid-explicit-layout.pptx',
      checkLayout: false,
      deck: {
        title: '非法显式 layout 校验',
        slides: [{ layout: 'unknown', title: 'Bad Slide', bullets: ['x'] }]
      }
    }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.deck\.slides\[0\]\.layout/);
      return true;
    }
  );
});

test('anti-void cards/diagram/summary audits, redundant-prefix dedup, sequence pill sizing, unified section numbering, and adaptive panel geometry', async () => {
  // 1. Reproduce the exact defect classes observed in dda-runtime-briefing-v3.pptx
  const v3StyleFlawed = {
    title: 'dda：证据驱动的多平台 Agent Harness',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: 'dda：证据驱动的多平台 Agent Harness', subtitle: '代码实况交底' },
      {
        layout: 'agenda',
        kicker: '导读',
        title: '十分钟看清 dda 的机制与代价',
        items: [
          '01 定位：dda 解决的到底是什么问题',
          '02 五层架构与一次任务的真实生命周期',
          '03 与其他 Agent 的六维差异对比',
          '04 授权、判定、产物校验三条硬机制',
          '05 工具面、代码规模与仍需注意的边界'
        ]
      },
      { layout: 'section', number: '01', kicker: '第一部分', title: '定位：它解决的是可信度问题' },
      {
        layout: 'two-column',
        kicker: '01 / 定位',
        title: '双栏过空检测',
        left: { heading: '它是什么', bullets: ['本地优先'] },
        right: { heading: '它不做什么', bullets: ['不做伪并发'] },
        takeaway: 'T1'
      },
      {
        layout: 'flow',
        kicker: '02 / 生命周期',
        title: '一次任务就是一串可回放的约束检查',
        steps: [
          { label: '01', title: '目标与预检', detail: '加载线程与轨迹，恢复孤儿审批与租约' },
          { label: '02', title: '自适应主循环', detail: '自适应主循环：步骤按证据源选 READONLY / FULL' },
          { label: '03', title: '确定性门控', detail: '路径、命令形态、敏感文件、符号链四类检查' }
        ],
        takeaway: 'T2'
      },
      { layout: 'section', number: '02', kicker: '第二部分', title: '三条硬机制决定谁能说完成' },
      {
        layout: 'diagram',
        kicker: '04 / 判定',
        title: '判定权归属：三档门控是唯一的阻断者',
        svg: '<svg xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="200" height="80"/><text x="20" y="40" font-size="9">tiny</text></svg>',
        bullets: ['**判定权不下放**：只有确定性检查能阻断一步', '**语义只做证据**：未解释拒绝降级', '**失败默认收敛**：证据不足输出 ASK_USER'],
        takeaway: 'T3'
      },
      {
        layout: 'sequence',
        kicker: '04 / 授权',
        title: '一次副作用操作的完整授权时序',
        actors: [{ id: 'host', label: '宿主编排' }, { id: 'gate', label: '确定性门控' }],
        messages: [
          { from: 'host', to: 'gate', label: '上报步骤证据与能力请求' },
          { from: 'gate', to: 'host', label: '返回 ALLOW / ASK_USER / HARD_DENY' }
        ],
        takeaway: 'T4'
      },
      {
        layout: 'cards',
        kicker: '05 / 优势',
        title: '对内行人最有说服力的四处差异',
        cards: [
          { title: '副作用只能发生一次', body: '租约绑定命令、网络目标与 TTL，重放直接 LEASE_USED', tag: '授权' },
          { title: '判定权不下放给模型', body: '只有确定性检查能阻断；未解释的语义拒绝降级为不确定', tag: '判定' },
          { title: '子代理天然隔离', body: '独立 worktree 分支，禁 push、禁递归、禁越界', tag: '并发' },
          { title: '产物要能被核对', body: 'digest、页数、来源路径、版本化兄弟文件逐项校验', tag: '交付' }
        ],
        takeaway: 'T5'
      },
      {
        layout: 'summary',
        kicker: '结论',
        title: '结论：dda 的护城河在约束，不在提示词',
        takeaways: ['**控制面独立**：编排不落 UI', '**安全可执行**：三段闭环'],
        highlight: {
          title: '给评审的三个核实点',
          bullets: ['HEAD fb36485', 'deterministic-gate.mjs', '交叉核对文档']
        },
        takeaway: 'T6'
      }
    ]
  };

  const flawedAudit = auditDeckSpec(v3StyleFlawed);
  const bySlide = (idx) => new Set(flawedAudit.warnings.filter((w) => w.slide === idx).map((w) => w.code));
  assert.ok(bySlide(2).has('REDUNDANT_PREFIX'), JSON.stringify(flawedAudit.warnings));
  assert.ok(bySlide(4).has('PANEL_SPARSE_VOID'), JSON.stringify(flawedAudit.warnings));
  assert.ok(bySlide(5).has('REDUNDANT_PREFIX'), JSON.stringify(flawedAudit.warnings));
  assert.ok(bySlide(7).has('PANEL_SPARSE_VOID'), JSON.stringify(flawedAudit.warnings));
  assert.ok(bySlide(7).has('DIAGRAM_SVG_LEGIBILITY'), JSON.stringify(flawedAudit.warnings));
  assert.ok(bySlide(8).has('SEQUENCE_LABEL_TOO_LONG'), JSON.stringify(flawedAudit.warnings));
  assert.ok(bySlide(9).has('PANEL_SPARSE_VOID'), JSON.stringify(flawedAudit.warnings));
  assert.ok(bySlide(10).has('REDUNDANT_PREFIX'), JSON.stringify(flawedAudit.warnings));
  assert.ok(bySlide(10).has('PANEL_SPARSE_VOID'), JSON.stringify(flawedAudit.warnings));
  const deckWideCodes = new Set(flawedAudit.warnings.filter((w) => w.slide === 0).map((w) => w.code));
  assert.ok(deckWideCodes.has('SECTION_NUMBERING_CONFLICT'), JSON.stringify(flawedAudit.warnings));
  assert.ok(deckWideCodes.has('TAKEAWAY_OVERUSE'), JSON.stringify(flawedAudit.warnings));

  // Even when a caller passes duplicate agenda numbers, render time strips "01 " cleanly and stacks 5 items in 1 column
  const flawedHtml = renderDeckPreviewHtml(v3StyleFlawed);
  assert.doesNotMatch(flawedHtml, />01 定位：dda 解决的到底是什么问题</);
  assert.match(flawedHtml, />定位：dda 解决的到底是什么问题</);
  // 5-item agenda renders full-width single-column (~1140px), never a lopsided 2-column orphan slot
  assert.match(flawedHtml, /data-box="agenda-5" style="left:69\.1px;top:[0-9.]+px;width:1140\.5px;/);

  // 2. Clean upgraded version with rich cards, balanced right panels, unified numbering, and concise sequence labels passes with 0 warnings
  const upgradedDeck = {
    title: 'dda：证据驱动的多平台 Agent Harness',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: 'dda：证据驱动的多平台 Agent Harness', subtitle: '代码实况交底 · 面向内行人的机制与边界' },
      {
        layout: 'agenda',
        kicker: '导读',
        title: '十分钟看清 dda 的机制与代价',
        items: [
          { title: '定位与边界', detail: '为什么它不是更大的提示词，而是可问责运行时' },
          { title: '架构与生命周期', detail: '五层解耦与一次任务的可回放约束检查' },
          { title: '授权与判定闭环', detail: '三档门控、一次性 PolicyLease 与写前复检' },
          { title: '核心差异与验证', detail: '并发隔离、产物核对与实测规模依据' }
        ]
      },
      { layout: 'section', number: '01', kicker: '第一部分', title: '定位与边界' },
      {
        layout: 'cards',
        kicker: '01 / 核心差异',
        title: '对内行人最有说服力的四处工程差异',
        cards: [
          {
            badge: '授权',
            title: '副作用只能发生一次',
            body: '每次高风险执行须持有宿主签发的一次性 PolicyLease。',
            bullets: ['**硬绑定**：锁定命令白名单、网络目标与 TTL', '**防重放**：二次消费直接拒并返回 LEASE_USED'],
            tag: 'runtime-safety-monitor.mjs',
            emphasis: true
          },
          {
            badge: '判定',
            title: '判定权不下放给模型',
            body: '确定性门控是唯一阻断者，语义层只提供有界参考。',
            bullets: ['**三档输出**：ALLOW / ASK_USER / HARD_DENY', '**防误杀**：未解释的语义拒绝降级为 UNCERTAIN'],
            tag: 'deterministic-gate.mjs'
          },
          {
            badge: '并发',
            title: '子代理天然隔离',
            body: '每个并发子代理运行在独立 git worktree 分支中。',
            bullets: ['**零污染**：杜绝共享工作区并发覆盖写冲突', '**硬禁令**：禁止 push、remote 改动与递归拉起'],
            tag: 'subagent-runtime.mjs'
          },
          {
            badge: '交付',
            title: '产物必须可核对',
            body: '交付验收核查磁盘真实字节与结构，不采信口头完成。',
            bullets: ['**新鲜度**：校验 sha256 digest 与版本化兄弟文件', '**结构化**：逐项复核页数、来源路径与布局告警'],
            tag: 'deliverable-verifier.mjs'
          }
        ]
      },
      {
        layout: 'sequence',
        kicker: '01 / 授权时序',
        title: '一次副作用操作的完整授权时序',
        actors: [
          { id: 'host', label: '宿主编排' },
          { id: 'gate', label: '确定性门控' },
          { id: 'sm', label: 'SafetyMonitor' },
          { id: 'exec', label: '执行器' }
        ],
        messages: [
          { from: 'host', to: 'gate', label: '上报步骤证据与能力请求' },
          { from: 'gate', to: 'host', label: '三档裁决：ALLOW / ASK / DENY' },
          { from: 'host', to: 'sm', label: 'issueLease：白名单 + TTL' },
          { from: 'exec', to: 'sm', label: '执行前消费一次性租约' },
          { from: 'exec', to: 'host', label: '回执 + 写入后 digest', style: 'dashed' }
        ],
        takeaway: '审批不是弹窗，是可消费一次、可过期、可撤销的凭据。'
      }
    ]
  };

  const { buffer, audit, deck } = await buildPresentationBuffer(upgradedDeck);
  assert.equal(audit.ok, true, JSON.stringify(audit.warnings));
  assert.equal(audit.warningCount, 0, JSON.stringify(audit.warnings));
  const meta = await readPptxMetadata(buffer, { includeSlideText: true });
  assert.equal(meta.slideCount, 5);
  assert.match(meta.excerpts[3], /LEASE_USED/);
  const visual = await checkDeckPreviewLayout(renderDeckPreviewHtml(deck));
  if (visual.status !== 'UNAVAILABLE') {
    assert.equal(visual.status, 'PASS', JSON.stringify(visual));
    assert.deepEqual(visual.overflows, []);
    assert.deepEqual(visual.overlaps, []);
    assert.deepEqual(visual.outOfBounds, []);
  }
});

test('bold-lead-in bullets emit valid single-pPr OOXML with bullet markers, VI restraint honors tone/emphasis, and diagram callout+takeaway flags DOUBLE_BOTTOM_BANNER', async () => {
  const deckSpec = {
    title: 'OOXML Bullet & VI Restraint Regression',
    theme: 'huawei-exec',
    slides: [
      {
        layout: 'two-column',
        kicker: '01 / 定位',
        title: '双栏加粗列表保留项目符号且语义色不被红线覆盖',
        left: {
          badge: '核心定位',
          heading: '它是什么',
          icon: 'check',
          tone: 'success',
          emphasis: true,
          bullets: ['**本地优先**：模型与命令都在本机', '**受控执行**：副作用过门控与租约', '**证据交付**：结论由回执支撑']
        },
        right: {
          badge: '显式红线',
          heading: '它不做什么',
          icon: 'x',
          tone: 'danger',
          bullets: ['**不做伪并发**：独立 worktree', '**不猜完成**：模型自述只作参考', '**不降级放行**：fail-closed']
        }
      },
      {
        layout: 'metrics',
        kicker: '02 / 规模',
        title: '仅主推指标使用华为红，其余指标保持深炭灰',
        metrics: [
          { value: '64,788', label: '源码行', detail: '179 模块', emphasis: true },
          { value: '206', label: '测试文件', detail: '44,823 行' }
        ],
        bullets: ['**测试密度**：0.69:1 自动化回归护航']
      },
      {
        layout: 'table',
        kicker: '03 / 工具',
        title: '短数字列自动居中',
        columns: ['工具组', '数量', '职责'],
        rows: [
          ['workspace.*', '9', '只读取证'],
          ['presentation.*', '2', '受控出片']
        ]
      }
    ]
  };

  const { buffer, audit } = await buildPresentationBuffer(deckSpec);
  assert.equal(audit.warningCount, 0, JSON.stringify(audit.warnings));

  const { fromBufferPromise } = await import('yauzl');
  const zip = await fromBufferPromise(buffer, { strictFileNames: true });
  const slideXml = new Map();
  try {
    for await (const entry of zip.eachEntry()) {
      if (/^ppt\/slides\/slide[1-3]\.xml$/u.test(entry.fileName)) {
        const chunks = [];
        for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
        slideXml.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
      }
    }
  } finally {
    zip.close();
  }

  // Slide 1 (huawei-exec framed two-column) and Slide 2 (metrics bullets) must NEVER emit a second <a:pPr> inside any <a:p>,
  // and bulletRuns on Slide 2 must keep <a:buChar char="&#x2022;"/> without <a:buNone/>.
  const s1 = slideXml.get('ppt/slides/slide1.xml') || '';
  const s2 = slideXml.get('ppt/slides/slide2.xml') || '';
  assert.match(s2, /<a:buChar char="(?:•|&#x2022;)"\/>/u);
  for (const xml of [s1, s2]) {
    const paragraphs = xml.match(/<a:p\b[^>]*>[\s\S]*?<\/a:p>/gu) || [];
    assert.ok(paragraphs.length > 0);
    for (const para of paragraphs) {
      const pPrCount = (para.match(/<a:pPr\b/gu) || []).length;
      assert.ok(pPrCount <= 1, `expected <=1 <a:pPr> per <a:p>, got ${pPrCount}: ${para}`);
      if (para.includes('<a:buChar')) {
        assert.doesNotMatch(para, /<a:buNone\/>/u, `bulleted paragraph must not contain <a:buNone/>: ${para}`);
      }
    }
  }
  // Huawei clean engineering style: framed monochrome column border (#191919) and pure white fill (no green wash)
  assert.match(s1, /val="FFFFFF"/u);
  assert.match(s1, /val="191919"/u);
  assert.doesNotMatch(s1, /val="1F6F5B"/u);

  // Slide 2: HTML preview shows focal metric in red (#C7000B) and non-focal metric in charcoal (#191919)
  const html = renderDeckPreviewHtml(deckSpec);
  assert.match(html, /class="kpi-val"[^>]*color:#C7000B[^>]*>64,788</u);
  assert.match(html, /class="kpi-val"[^>]*color:#191919[^>]*>206</u);
  // Slide 3: short numeric column ("数量") is auto-centered (with default clean Huawei header style)
  assert.match(html, /<th style="[^"]*text-align:center;">数量<\/th>/u);

  // Stacked callout + takeaway on diagram triggers DOUBLE_BOTTOM_BANNER
  const stackedAudit = auditDeckSpec({
    title: 'Double Banner Diagram',
    theme: 'huawei-exec',
    slides: [{
      layout: 'diagram',
      title: '双底栏检测',
      svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 740 480"><rect x="10" y="10" width="200" height="80"/></svg>',
      bullets: ['**规则一**：说明', '**规则二**：说明', '**规则三**：说明'],
      callout: '右栏结论框',
      takeaway: '底栏结论条'
    }]
  });
  assert.ok(stackedAudit.warnings.some((w) => w.code === 'DOUBLE_BOTTOM_BANNER'), JSON.stringify(stackedAudit.warnings));

  // Cover/agenda promising "代价/局限" without any body tradeoffs slide triggers PROMISE_DELIVERY_GAP
  const brokenPromiseAudit = auditDeckSpec({
    title: '架构机制与工程代价',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '架构机制与工程代价' },
      { layout: 'agenda', title: '十分钟看清机制与代价', items: ['定位', '架构', '优势', '总结'] },
      { layout: 'bullets', kicker: '01 / 定位', title: '核心定位', bullets: ['**本地优先**：数据不离本机'] },
      { layout: 'bullets', kicker: '02 / 架构', title: '五层解耦', bullets: ['**清晰分层**：每层可替换'] },
      { layout: 'bullets', kicker: '03 / 优势', title: '核心优势', bullets: ['**安全可控**：一次性租约'] },
      { layout: 'summary', kicker: '结论', title: '结语', takeaways: ['**可信执行**：约束在代码中'] }
    ]
  });
  assert.ok(brokenPromiseAudit.warnings.some((w) => w.code === 'PROMISE_DELIVERY_GAP'), JSON.stringify(brokenPromiseAudit.warnings));
});


test('computeFlowchartLayout keeps back-edges clear of sibling nodes and disjoint from bottom skip-rank channels', () => {
  const slide = {
    layout: 'flowchart',
    direction: 'LR',
    nodes: [
      { id: 'submit', label: '结论提交', kind: 'start' },
      { id: 'wrote', label: '本 run 新写入', kind: 'decision' },
      { id: 'sem', label: '语义判失败', kind: 'decision' },
      { id: 'digest', label: '摘要比对', kind: 'process' },
      { id: 'undelivered', label: '判为未交付', kind: 'process' },
      { id: 'uncertain', label: '降为不确定', kind: 'process' },
      { id: 'pass', label: '核验通过', kind: 'end' }
    ],
    edges: [
      { from: 'submit', to: 'wrote' },
      { from: 'submit', to: 'sem' },
      { from: 'wrote', to: 'digest', label: '是', condition: 'yes' },
      { from: 'wrote', to: 'undelivered', label: '否', condition: 'no' },
      { from: 'sem', to: 'uncertain', label: '无具体因', condition: 'no' },
      { from: 'sem', to: 'pass', label: '有硬失败', condition: 'yes' },
      { from: 'digest', to: 'pass', label: '一致', condition: 'yes' },
      { from: 'undelivered', to: 'submit', label: '补齐', condition: 'loop' }
    ],
    callout: '防自锁验证'
  };
  const layout = computeFlowchartLayout(slide, 1.35, 5.2);
  const uncertain = layout.placedNodes.find((n) => n.id === 'uncertain');
  const backEdge = layout.routedEdges.find((e) => e.from === 'undelivered' && e.to === 'submit');
  const skipEdge = layout.routedEdges.find((e) => e.from === 'sem' && e.to === 'pass');
  assert.ok(uncertain && backEdge && skipEdge);

  // Back-edge from middle node ("undelivered") must detour around sibling ("uncertain"), never slicing vertically through its interior.
  for (let i = 0; i < backEdge.points.length - 1; i += 1) {
    const a = backEdge.points[i];
    const b = backEdge.points[i + 1];
    if (Math.abs(a.x - b.x) < 0.01) {
      const yMin = Math.min(a.y, b.y);
      const yMax = Math.max(a.y, b.y);
      const slicesInterior = a.x > uncertain.x + 0.04 && a.x < uncertain.x + uncertain.w - 0.04
        && yMin < uncertain.y + uncertain.h - 0.04 && yMax > uncertain.y + 0.04;
      assert.equal(slicesInterior, false, `back-edge vertical segment at x=${a.x} slices through uncertain box [${uncertain.x}, ${uncertain.x + uncertain.w}]`);
    }
  }

  // Bottom skip-rank channel and back-edge channel must be vertically separated so tracks and labels never stack.
  const backTrackY = backEdge.labelPos.y;
  const skipTrackY = skipEdge.labelPos.y;
  assert.ok(Math.abs(backTrackY - skipTrackY) >= 0.20, `expected disjoint tracks, got back=${backTrackY}, skip=${skipTrackY}`);
});

test('auditDeckSpec flags literal ** markdown markers in plain-text title and agenda fields', () => {
  const audit = auditDeckSpec({
    title: 'Demo',
    slides: [
      { layout: 'cover', title: 'Cover', subtitle: 'Sub' },
      {
        layout: 'agenda',
        title: '目录',
        items: [
          { number: '01', title: '**架构机制**：五层单向依赖' },
          { number: '02', title: '决策边界' }
        ]
      }
    ]
  });
  assert.ok(
    audit.warnings.some((w) => w.code === 'RAW_MARKDOWN_IN_PLAIN_TEXT' && w.slide === 2),
    `expected RAW_MARKDOWN_IN_PLAIN_TEXT warning, got: ${JSON.stringify(audit.warnings)}`
  );
});

test('comparison auto-flips legacy-vs-target polarity and flags explicit inverted polarity', () => {
  const autoDeck = normalizeDeckSpec({
    title: '安全规划',
    slides: [
      { layout: 'cover', title: '安全规划' },
      {
        layout: 'comparison',
        title: '传统 vs 智能体',
        leftHeading: '传统账号体系',
        rightHeading: '智能体主体治理',
        pairs: [
          { topic: '凭据', left: '长期静态密钥', right: '短期凭证 + 租约' },
          { topic: '权限', left: '宽作用域', right: '最小必要' }
        ]
      }
    ]
  });
  assert.equal(autoDeck.slides[1].leftTone, 'danger');
  assert.equal(autoDeck.slides[1].rightTone, 'success');
  assert.equal(autoDeck.slides[1].leftMark, '✕');
  assert.equal(autoDeck.slides[1].rightMark, '✓');

  const invertedAudit = auditDeckSpec({
    title: '安全规划',
    slides: [
      { layout: 'cover', title: '安全规划' },
      {
        layout: 'comparison',
        title: '传统 vs 智能体',
        leftHeading: '传统账号体系',
        rightHeading: '智能体主体治理',
        leftTone: 'success',
        rightTone: 'danger',
        pairs: [
          { topic: '凭据', left: '长期静态密钥', right: '短期凭证 + 租约' },
          { topic: '权限', left: '宽作用域', right: '最小必要' }
        ]
      }
    ]
  });
  assert.ok(
    invertedAudit.warnings.some((w) => w.code === 'COMPARISON_POLARITY_INVERTED' && w.slide === 2),
    `expected COMPARISON_POLARITY_INVERTED, got: ${JSON.stringify(invertedAudit.warnings)}`
  );
});

test('LR flowchart skip-rank edge to lower reject node routes via bottom channel without crossing upper sibling', () => {
  const slide = {
    layout: 'flowchart',
    direction: 'LR',
    nodes: [
      { id: 'req', label: '调用请求', kind: 'start' },
      { id: 'idv', label: '身份核验', kind: 'process' },
      { id: 'trust', label: '身份可信?', kind: 'decision' },
      { id: 'pol', label: '策略判定', kind: 'process' },
      { id: 'risk', label: '高危动作?', kind: 'decision' },
      { id: 'appr', label: '审批确认', kind: 'process' },
      { id: 'lease', label: '签发租约', kind: 'process' },
      { id: 'reject', label: '拒绝告警', kind: 'end' },
      { id: 'sbx', label: '沙箱执行', kind: 'process' },
      { id: 'audit', label: '留痕返回', kind: 'end' }
    ],
    edges: [
      { from: 'req', to: 'idv' },
      { from: 'idv', to: 'trust' },
      { from: 'trust', to: 'pol', condition: 'yes' },
      { from: 'trust', to: 'reject', label: '不通过', condition: 'no' },
      { from: 'pol', to: 'risk' },
      { from: 'risk', to: 'appr', condition: 'yes' },
      { from: 'risk', to: 'lease', label: '否', condition: 'no' },
      { from: 'appr', to: 'lease', condition: 'yes' },
      { from: 'appr', to: 'reject', label: '驳回', condition: 'no' },
      { from: 'lease', to: 'sbx' },
      { from: 'sbx', to: 'audit' }
    ]
  };
  const layout = computeFlowchartLayout(slide, 1.35, 5.1);
  const lease = layout.placedNodes.find((n) => n.id === 'lease');
  const rejectEdge = layout.routedEdges.find((e) => e.from === 'trust' && e.to === 'reject');
  assert.ok(lease && rejectEdge);
  // Must not slice vertically through "lease"
  for (let i = 0; i < rejectEdge.points.length - 1; i += 1) {
    const a = rejectEdge.points[i];
    const b = rejectEdge.points[i + 1];
    if (Math.abs(a.x - b.x) < 0.01) {
      const yMin = Math.min(a.y, b.y);
      const yMax = Math.max(a.y, b.y);
      const crosses = a.x > lease.x + 0.04 && a.x < lease.x + lease.w - 0.04
        && yMin < lease.y + lease.h - 0.04 && yMax > lease.y + 0.04;
      assert.equal(crosses, false, `reject edge must not cross lease box [${lease.x}, ${lease.x + lease.w}]`);
    }
  }
  const audit = auditDeckSpec({
    title: 'Flowchart Check',
    slides: [{ layout: 'cover', title: 'Flowchart Check' }, { ...slide, title: '五道闸' }]
  });
  assert.equal(
    audit.warnings.some((w) => w.code === 'FLOWCHART_EDGE_CROSSES_NODE'),
    false,
    `unexpected crossing warning: ${JSON.stringify(audit.warnings)}`
  );
});

test('table summary panel height is capped instead of stretching into a giant empty box', () => {
  const html = renderDeckPreviewHtml({
    title: 'Table Summary Cap',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: 'Table Summary Cap' },
      {
        layout: 'table',
        title: '分级表',
        columns: ['级别', '说明'],
        rows: [
          ['L0', '公开'],
          ['L1', '内部'],
          ['L2', '敏感'],
          ['L3', '机密']
        ],
        summary: '分级是前提。'
      }
    ]
  });
  const m = html.match(/data-box="table-summary"[^>]*style="[^"]*height:([0-9.]+)px/);
  assert.ok(m, 'expected table-summary box in preview HTML');
  assert.ok(Number(m[1]) <= 86, `expected table-summary height <= 86px, got ${m[1]}px`);
});

test('presentation.build accepts slide/deck tagline & eyebrow aliases and returns refineInPlacePath on warnings', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-tagline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createToolRegistry({ allowSideEffects: true });
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root, mode: 'CONTROLLED' });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });
  const res = await registry.invoke('presentation.build', {
    path: 'security-plan.pptx',
    checkLayout: false,
    deck: {
      title: 'Agent 安全规划',
      tagline: '顶层副标题别名',
      slides: [
        { layout: 'cover', title: 'Agent 安全规划', tagline: '2027 企业级安全路线图' },
        { layout: 'bullets', eyebrow: '01 / 风险态势', title: '**单页要点**', bullets: ['**身份**：建立非人身份体系'] }
      ]
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.path, 'security-plan.pptx');
  assert.ok(Array.isArray(res.layoutAudit?.warnings) && res.layoutAudit.warnings.length > 0, 'expected layoutAudit warning on raw markdown title');
  assert.equal(res.refineInPlacePath, 'security-plan.pptx');
  assert.match(res.refineHint, /security-plan\.pptx/);
  const normalized = normalizeDeckSpec({
    title: 'Agent 安全规划',
    tagline: '顶层副标题别名',
    slides: [
      { layout: 'cover', title: 'Agent 安全规划', tagline: '2027 企业级安全路线图' },
      { layout: 'bullets', eyebrow: '01 / 风险态势', title: '单页要点', bullets: ['**身份**：建立非人身份体系'] }
    ]
  });
  assert.equal(normalized.subtitle, '顶层副标题别名');
  assert.equal(normalized.slides[0].subtitle, '2027 企业级安全路线图');
  assert.equal(normalized.slides[1].kicker, '01 / 风险态势');
});

test('LR flowchart edge-label de-confliction clears intermediate sibling nodes on skip-rank edges', () => {
  const html = renderDeckPreviewHtml({
    title: 'Flowchart Label Clear',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: 'Flowchart Label Clear' },
      {
        layout: 'flowchart',
        title: '单次动作逐关判定链',
        direction: 'LR',
        nodes: [
          { id: 'n1', label: '意图成形', kind: 'start' },
          { id: 'n2', label: '规范校验', kind: 'process' },
          { id: 'n3', label: '风险分级', kind: 'process' },
          { id: 'n4', label: '门控判定', kind: 'decision' },
          { id: 'n5', label: '硬规则拒', kind: 'end' },
          { id: 'n6', label: '人工审批', kind: 'process' },
          { id: 'n7', label: '签发租约', kind: 'process' },
          { id: 'n8', label: '执行落盘', kind: 'process' },
          { id: 'n9', label: '事后审计', kind: 'end' }
        ],
        edges: [
          { from: 'n1', to: 'n2' },
          { from: 'n2', to: 'n3' },
          { from: 'n3', to: 'n4' },
          { from: 'n4', to: 'n5', label: '越界', condition: 'no' },
          { from: 'n4', to: 'n6', label: '高风险', condition: 'yes' },
          { from: 'n4', to: 'n7', label: '低风险' },
          { from: 'n6', to: 'n7', label: '批准' },
          { from: 'n7', to: 'n8' },
          { from: 'n8', to: 'n9' }
        ]
      }
    ]
  });
  const nodes = [...html.matchAll(/data-box="(flow-n\d+)"[^>]*style="[^"]*left:([0-9.]+)px;top:([0-9.]+)px;width:([0-9.]+)px;height:([0-9.]+)px/g)]
    .map((m) => ({ id: m[1], x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) }));
  const labels = [...html.matchAll(/<rect data-svg-box="edge-label" x="([0-9.]+)" y="([0-9.]+)" width="([0-9.]+)" height="([0-9.]+)"/g)]
    .map((m) => ({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) }));
  assert.equal(nodes.length, 9);
  assert.equal(labels.length, 4);
  for (const pill of labels) {
    for (const node of nodes) {
      const ix = Math.max(0, Math.min(pill.x + pill.w, node.x + node.w) - Math.max(pill.x, node.x));
      const iy = Math.max(0, Math.min(pill.y + pill.h, node.y + node.h) - Math.max(pill.y, node.y));
      assert.equal(ix * iy, 0, `edge-label (${pill.x},${pill.y},${pill.w}x${pill.h}) overlapped ${node.id} (${node.x},${node.y},${node.w}x${node.h}) by ${(ix * iy).toFixed(1)}px²`);
    }
  }
});

test('auditDeckSpec flags TITLE_COUNT_MISMATCH when title count contradicts rendered items', () => {
  const mismatched = auditDeckSpec({
    title: 'Count Mismatch',
    slides: [
      { layout: 'cover', title: 'Count Mismatch' },
      {
        layout: 'summary',
        title: '三句话讲完：机制已成、短板明确、明年落地',
        takeaways: [
          { title: '第一条', detail: '内容 1' },
          { title: '第二条', detail: '内容 2' },
          { title: '第三条', detail: '内容 3' },
          { title: '第四条', detail: '内容 4' }
        ]
      }
    ]
  });
  assert.equal(
    mismatched.warnings.some((w) => w.code === 'TITLE_COUNT_MISMATCH' && w.slide === 2),
    true,
    `expected TITLE_COUNT_MISMATCH warning, got ${JSON.stringify(mismatched.warnings)}`
  );

  const aligned = auditDeckSpec({
    title: 'Count Aligned',
    slides: [
      { layout: 'cover', title: 'Count Aligned' },
      {
        layout: 'summary',
        title: '四条核心结论与需要管理层今天拍板的三项决策',
        takeaways: [
          { title: '第一条', detail: '内容 1' },
          { title: '第二条', detail: '内容 2' },
          { title: '第三条', detail: '内容 3' },
          { title: '第四条', detail: '内容 4' }
        ]
      }
    ]
  });
  assert.equal(
    aligned.warnings.some((w) => w.code === 'TITLE_COUNT_MISMATCH'),
    false,
    `unexpected TITLE_COUNT_MISMATCH warning: ${JSON.stringify(aligned.warnings)}`
  );
});

test('presentation.build accepts extended natural cover/slide/deck metadata aliases without schema errors', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-ext-aliases-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createToolRegistry({ allowSideEffects: true });
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root, mode: 'CONTROLLED' });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });
  const deck = {
    title: 'Agent 安全治理 2027',
    slogan: '面向企业级智能体的身份、数据与权限零信任体系',
    department: '安全架构部',
    version: '2026 Q4',
    slides: [
      {
        id: 's1',
        slideNumber: 1,
        layout: 'cover',
        title: 'Agent 安全治理 2027',
        coverSubtitle: '身份可验、数据可控、权限最小',
        presenter: '架构治理组',
        version: 'v2027.1',
        meta: ['身份治理', '数据安全', '最小权限']
      },
      {
        page: 2,
        layout: 'bullets',
        section: '01 / 顶层判断',
        title: '明年必须补齐的三条硬边界',
        description: '以执行态策略拦截替代事后人工审计。',
        bullets: ['**身份**：短生命周期凭证与委托链签名', '**权限**：按动作风险动态签发最小租约'],
        keyTakeaway: '安全边界前移到执行前门控，才能放手规模化部署。',
        speakerNotes: '汇报时重点强调明年 Q1-Q2 的里程碑。'
      }
    ]
  };
  const rawInput = {
    path: 'extended-aliases.pptx',
    checkLayout: false,
    deck
  };
  const definition = registry.list().find((tool) => tool.name === 'presentation.build');
  const { args: normalizedArgs, normalized: remapped } = normalizeModelToolArguments('presentation.build', rawInput, definition);
  assert.ok(remapped.length > 0, 'expected task-runner normalizer to remap extended presentation aliases');
  const res = await registry.invoke('presentation.build', normalizedArgs);
  assert.equal(res.ok, true);
  assert.equal(res.slideCount, 2);
  const normalized = normalizeDeckSpec(deck);
  assert.equal(normalized.subtitle, '面向企业级智能体的身份、数据与权限零信任体系');
  assert.equal(normalized.author, '安全架构部');
  assert.equal(normalized.date, '2026 Q4');
  assert.equal(normalized.slides[0].subtitle, '身份可验、数据可控、权限最小');
  assert.equal(normalized.slides[0].author, '架构治理组');
  assert.equal(normalized.slides[0].date, 'v2027.1');
  assert.deepEqual(normalized.slides[0].tags, ['身份治理', '数据安全', '最小权限']);
  assert.equal(normalized.slides[1].kicker, '01 / 顶层判断');
  assert.equal(normalized.slides[1].takeaway, '安全边界前移到执行前门控，才能放手规模化部署。');
  assert.equal(normalized.slides[1].notes, '汇报时重点强调明年 Q1-Q2 的里程碑。');
});

test('presentation.build accepts top-level title/slides deck fields while still rejecting unknown top-level keys', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-toplevel-'));
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  // 1. Flattened top-level title + slides without explicit deck wrapper (direct invoke)
  const flattened = await registry.invoke('presentation.build', {
    path: 'flattened-deck.pptx',
    checkLayout: false,
    title: '顶层平铺标题测试',
    subtitle: '自动归拢到 deck',
    slides: [
      { layout: 'cover', title: '顶层平铺标题测试', subtitle: '自动归拢到 deck' },
      { layout: 'bullets', title: '关键举措', bullets: ['**身份**：短生命周期凭证', '**权限**：最小权限租约'] }
    ]
  });
  assert.equal(flattened.ok, true);
  assert.equal(flattened.slideCount, 2);

  // 2. Redundant top-level title alongside deck (deck.title takes precedence)
  const redundant = await registry.invoke('presentation.build', {
    path: 'redundant-title.pptx',
    checkLayout: false,
    title: '外层冗余标题',
    deck: {
      title: '内层正式标题',
      slides: [
        { layout: 'cover', title: '内层正式标题' }
      ]
    }
  });
  assert.equal(redundant.ok, true);
  assert.equal(redundant.slideCount, 1);

  // 3. Task-runner normalizer also hoists top-level fields and normalizes nested slide aliases
  const definition = registry.list().find((tool) => tool.name === 'presentation.build');
  const { args: normalizedFlattened } = normalizeModelToolArguments('presentation.build', {
    path: 'normalized-flat.pptx',
    checkLayout: false,
    title: '小艺 Agent 安全规划',
    slides: [
      { layout: 'bullets', title: '结论', bullets: ['条目 A'], keyTakeaway: '安全边界前置' }
    ]
  }, definition);
  assert.equal(normalizedFlattened.title, undefined);
  assert.equal(normalizedFlattened.deck.title, '小艺 Agent 安全规划');
  assert.equal(normalizedFlattened.deck.slides[0].takeaway, '安全边界前置');
  const builtNormalized = await registry.invoke('presentation.build', normalizedFlattened);
  assert.equal(builtNormalized.ok, true);

  // 4. Unknown top-level property must still fail strict schema validation
  await assert.rejects(
    registry.invoke('presentation.build', {
      path: 'bad-top-level.pptx',
      checkLayout: false,
      unknownTopProp: true,
      deck: { title: 'Bad', slides: [{ layout: 'cover', title: 'Bad' }] }
    }),
    (error) => {
      assert.equal(error.code, TOOL_ERROR_CODES.INVALID_INPUT);
      assert.match(error.message, /input\.unknownTopProp is not allowed/);
      return true;
    }
  );
});

test('flowchart decision branch labels preserve top/bottom polarity and checkDeckPreviewLayout catches swapped edge labels', async () => {
  const slide = {
    layout: 'flowchart',
    kicker: '01 / 威胁与紧迫性',
    title: '从一句注入到静默越权，只差一个并不存在的确认点',
    direction: 'LR',
    nodes: [
      { id: 'n1', kind: 'start', label: '注入诱导' },
      { id: 'n2', kind: 'process', label: '意图劫持' },
      { id: 'n3', kind: 'process', label: '越权取数' },
      { id: 'n4', kind: 'process', label: '跨域调度' },
      { id: 'd1', kind: 'decision', label: '人类确认?' },
      { id: 'n5', kind: 'process', label: '高危执行' },
      { id: 'n7', kind: 'end', label: '风险阻断' },
      { id: 'n6', kind: 'end', label: '静默完成' }
    ],
    edges: [
      { from: 'n1', to: 'n2', label: '网页与语音' },
      { from: 'n2', to: 'n3' },
      { from: 'n3', to: 'n4', label: '携带令牌' },
      { from: 'n4', to: 'd1' },
      { from: 'd1', to: 'n5', condition: 'no', label: '未拦截' },
      { from: 'n5', to: 'n6' },
      { from: 'd1', to: 'n7', condition: 'yes', label: '强确认' }
    ],
    takeaway: '每一跳的缺失点都能在现网架构里定位，需要新增三个策略点'
  };

  const layout = computeFlowchartLayout(slide, 1.35, 5.15);
  const diamond = layout.placedNodes.find((n) => n.id === 'd1');
  const topBranch = layout.routedEdges.find((e) => e.from === 'd1' && e.to === 'n5');
  const bottomBranch = layout.routedEdges.find((e) => e.from === 'd1' && e.to === 'n7');
  assert.ok(diamond && topBranch && bottomBranch);
  // Top red branch ("未拦截") MUST stay above the diamond midline; bottom green branch ("强确认") MUST stay below
  assert.ok(topBranch.labelPos.y < diamond.cy, `expected topBranch label above diamond.cy (${topBranch.labelPos.y} < ${diamond.cy})`);
  assert.ok(bottomBranch.labelPos.y > diamond.cy, `expected bottomBranch label below diamond.cy (${bottomBranch.labelPos.y} > ${diamond.cy})`);

  // Full HTML preview check must pass with zero overlaps and zero edgeLabelIssues
  const deck = normalizeDeckSpec({ title: 'Flowchart Polarity Regression', theme: 'huawei-exec', slides: [slide] });
  const html = renderDeckPreviewHtml(deck);
  const check = await checkDeckPreviewLayout(html);
  if (check.status !== 'UNAVAILABLE') {
    assert.equal(check.status, 'PASS', JSON.stringify(check));
    assert.deepEqual(check.edgeLabelIssues, []);

    // Synthetic swapped edge-label pill (edge 4 label sitting directly on edge 6) MUST be caught as SWAPPED_ONTO_OTHER_EDGE
    const swappedHtml = html.replace(
      /(<rect data-svg-box="edge-label"[^>]*\by=")[^"]+("[^>]*data-edge-index="4")/,
      `$1${Math.round(bottomBranch.labelPos.y * (720 / 7.5) - 10.5)}$2`
    );
    assert.notEqual(swappedHtml, html, 'expected regex to mutate edge 4 label y coordinate');
    const swappedCheck = await checkDeckPreviewLayout(swappedHtml);
    assert.equal(swappedCheck.status, 'ISSUES_FOUND', JSON.stringify(swappedCheck));
    assert.ok(
      swappedCheck.edgeLabelIssues.some((issue) => issue.edgeIndex === 4 && issue.kind === 'SWAPPED_ONTO_OTHER_EDGE'),
      JSON.stringify(swappedCheck.edgeLabelIssues)
    );
  }
});

test('presentation.patch applies incremental ops and updates .pptx + preview HTML in place without full deck resend', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-patch-'));
  try {
    // 1. Pure op unit checks
    const patchedSpec = applyPresentationPatchOps({
      title: '初始标题',
      theme: 'huawei-exec',
      slides: [
        { layout: 'cover', title: '封面' },
        { layout: 'bullets', title: '旧结论', bullets: ['条目一'], takeaway: '多余底栏' },
        { layout: 'summary', title: '总结', takeaways: ['点一', '点二'] }
      ]
    }, [
      { op: 'update_meta', set: { title: '更新后标题', footer: '内部规划稿' } },
      { op: 'update_slide', slideIndex: 2, set: { title: '新结论' }, unset: ['takeaway'] },
      { op: 'insert_slide', slideIndex: 3, slide: { layout: 'bullets', title: '插入页', bullets: ['补齐事实'] } },
      { op: 'move_slide', fromIndex: 4, toIndex: 3 },
      { op: 'remove_slide', slideIndex: 4 }
    ]);
    assert.equal(patchedSpec.title, '更新后标题');
    assert.equal(patchedSpec.footer, '内部规划稿');
    assert.equal(patchedSpec.slides.length, 3);
    assert.equal(patchedSpec.slides[1].title, '新结论');
    assert.equal(patchedSpec.slides[1].takeaway, undefined);
    assert.equal(patchedSpec.slides[2].title, '总结');

    // 2. Governed build -> patch roundtrip through ToolRegistry
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
    const registry = createToolRegistry({ allowSideEffects: true });
    registerPresentationTools(registry, {
      monitor,
      leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
    });

    const built = await registry.invoke('presentation.build', {
      path: 'sp-plan.pptx',
      previewHtmlPath: 'sp-plan-preview.html',
      checkLayout: false,
      deck: {
        title: '2027 规划初稿',
        theme: 'huawei-exec',
        slides: [
          { layout: 'cover', title: '2027 规划初稿', subtitle: '初版副标题' },
          { layout: 'bullets', title: '第一页正文', bullets: ['**身份**：NHI 台账'], takeaway: '待删除底栏' }
        ]
      }
    });
    assert.equal(built.ok, true);
    assert.equal(built.slideCount, 2);

    const patched = await registry.invoke('presentation.patch', {
      path: built.path,
      checkLayout: false,
      ops: [
        { op: 'update_slide', slideIndex: 2, set: { title: '第一页正文（已精修）', notes: '汇报备注：建议口径待 Q1 校准' }, unset: ['takeaway'] },
        { op: 'insert_slide', slideIndex: 3, slide: { layout: 'summary', title: '决策请求', takeaways: ['拍板红线', '拍板预算'] } }
      ]
    });
    assert.equal(patched.ok, true);
    assert.equal(patched.action, 'patch_presentation');
    assert.equal(patched.path, built.path);
    assert.equal(patched.versioned, undefined);
    assert.equal(patched.slideCount, 3);
    assert.notEqual(patched.contentDigest, built.contentDigest);
    assert.equal(patched.previewHtmlPath, built.previewHtmlPath);

    const html = await readFile(join(root, 'sp-plan-preview.html'), 'utf8');
    assert.match(html, /第一页正文（已精修）/);
    assert.match(html, /决策请求/);
    assert.doesNotMatch(html, /待删除底栏/);

    // 3. Patching an unbuilt path fails clearly
    await assert.rejects(
      registry.invoke('presentation.patch', {
        path: 'never-built.pptx',
        checkLayout: false,
        ops: [{ op: 'update_meta', set: { title: 'x' } }]
      }),
      (error) => {
        assert.match(error.message, /built earlier in this run/);
        return true;
      }
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('taught PPT craft guardrails: neutral era comparison, cover orphan-wrap, unclosed sequence handoff, speaker notes, and SP/BP Non-Goals & RACI', () => {
  // 1. Era/paradigm evolution comparison auto-defaults to neutral ● vs accent ▸ instead of ✓ vs ✕
  const eraDeck = normalizeDeckSpec({
    title: '范式演进测试',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '范式演进测试' },
      {
        layout: 'comparison',
        title: '从点击到委托：权限模型发生范式跃迁',
        leftHeading: '触控时代 App',
        rightHeading: '智能体时代小艺',
        pairs: [
          { topic: '调用主体', left: '人点击进入单应用', right: '意图驱动自主编排' },
          { topic: '权限来源', left: '一次授权与沙箱', right: '跨端 OBO 委托链' }
        ]
      }
    ]
  });
  assert.equal(eraDeck.slides[1].leftTone, 'neutral');
  assert.equal(eraDeck.slides[1].rightTone, 'accent');
  assert.equal(eraDeck.slides[1].leftMark, '●');
  assert.equal(eraDeck.slides[1].rightMark, '▸');

  // 2. Audit catches COVER_TITLE_ORPHAN_WRAP, SEQUENCE_UNCLOSED_HANDOFF, MISSING_SPEAKER_NOTES, SP_BP_MISSING_NON_GOALS, SP_BP_MISSING_RACI
  const flawedSpDeck = {
    title: '鸿蒙智能体（小艺）身份·数据·权限安全规划',
    subtitle: '2027 年 SP/BP 规划',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '鸿蒙智能体（小艺）身份·数据·权限安全规划', subtitle: '2027 年 SP/BP' },
      { layout: 'agenda', title: '汇报结构', items: ['威胁', '架构', '基线', '路线', '拍板'] },
      { layout: 'section', number: '01', title: '威胁与架构' },
      {
        layout: 'sequence',
        kicker: '01 / 架构',
        title: '身份支柱：OBO 委托令牌时序',
        actors: ['用户', '小艺中枢', '三方智能体', '审计中心'],
        messages: [
          { from: '用户', to: '小艺中枢', label: '帮我订机票' },
          { from: '小艺中枢', to: '三方智能体', label: '携带令牌下发任务' },
          { from: '三方智能体', to: '小艺中枢', label: '请求支付授权' },
          { from: '小艺中枢', to: '用户', label: 'R3 级人脸确认' },
          { from: '用户', to: '小艺中枢', label: '确认并注入凭证' },
          { from: '三方智能体', to: '审计中心', label: '回写执行结果' }
        ]
      },
      { layout: 'section', number: '02', title: '2027 BP 路线' },
      {
        layout: 'table',
        kicker: '02 / 路线',
        title: '2027 四季度交付矩阵',
        columns: ['工作流', 'Q1', 'Q2', 'Q3', 'Q4'],
        colWidths: [2, 2.2, 2.2, 2.2, 2.2],
        rows: [
          ['身份与委托', '台账规范', '试点 OBO', '全网校验', '撤销演练'],
          ['权限与网关', '分级标准', '工具网关', 'A2A 全量', '熔断演练']
        ]
      },
      { layout: 'bullets', kicker: '02 / 路线', title: '试点一', bullets: ['**验证**：OBO 令牌收窄', '**门禁**：越权 100% 拦截'] },
      { layout: 'bullets', kicker: '02 / 路线', title: '试点二', bullets: ['**验证**：ACL 切片继承', '**门禁**：越权零命中'] },
      { layout: 'summary', kicker: '02 / 拍板', title: '决策请求', takeaways: ['批准红线', '批准预算', '批准试点'] },
      { layout: 'sources', kicker: '附录', title: '参考来源', sources: ['《鸿蒙智能安全白皮书》'] }
    ]
  };
  const flawedAudit = auditDeckSpec(flawedSpDeck);
  const flawedCodes = new Set(flawedAudit.warnings.map((w) => w.code));
  assert.ok(flawedCodes.has('COVER_TITLE_ORPHAN_WRAP'), JSON.stringify(flawedAudit.warnings));
  assert.ok(flawedCodes.has('SEQUENCE_UNCLOSED_HANDOFF'), JSON.stringify(flawedAudit.warnings));
  assert.ok(flawedCodes.has('MISSING_SPEAKER_NOTES'), JSON.stringify(flawedAudit.warnings));
  assert.ok(flawedCodes.has('SP_BP_MISSING_NON_GOALS'), JSON.stringify(flawedAudit.warnings));
  assert.ok(flawedCodes.has('SP_BP_MISSING_RACI'), JSON.stringify(flawedAudit.warnings));

  // 3. Fixing all five clears every corresponding warning
  const fixedSpDeck = structuredClone(flawedSpDeck);
  fixedSpDeck.slides[0].title = '鸿蒙小艺智能体安全规划';
  fixedSpDeck.slides[3].messages.splice(5, 0, { from: '小艺中枢', to: '三方智能体', label: '注入一次性凭证执行' });
  fixedSpDeck.slides[5].columns = ['工作流', '主责 / 协同', 'Q1', 'Q2', 'Q3', 'Q4'];
  fixedSpDeck.slides[5].colWidths = [1.8, 1.8, 1.8, 1.8, 1.8, 1.8];
  fixedSpDeck.slides[5].rows = [
    ['身份与委托', '安全部 / 底座', '台账规范', '试点 OBO', '全网校验', '撤销演练'],
    ['权限与网关', '平台 / 安全', '分级标准', '工具网关', 'A2A 全量', '熔断演练']
  ];
  fixedSpDeck.slides[6] = {
    layout: 'two-column',
    kicker: '02 / 取舍',
    title: '2027 明确不做与预算边界',
    left: { heading: '明确不做（Non-Goals）', bullets: ['**不替代星盾**：复用硬件信任根', '**不靠提示词防越权**：红线归策略门', '**不打扰 R1/R2**：保持流畅体验'] },
    right: { heading: '分项预算', bullets: ['**人力**：25-35 HC', '**算力网关**：HPIC 与审计存储', '**红队认证**：三方红队与合规'] }
  };
  fixedSpDeck.slides.forEach((s, i) => { s.notes = `第 ${i + 1} 页汇报备注（建议口径 Q1 校准）。`; });

  const fixedAudit = auditDeckSpec(fixedSpDeck);
  const fixedCodes = new Set(fixedAudit.warnings.map((w) => w.code));
  for (const code of ['COVER_TITLE_ORPHAN_WRAP', 'SEQUENCE_UNCLOSED_HANDOFF', 'MISSING_SPEAKER_NOTES', 'SP_BP_MISSING_NON_GOALS', 'SP_BP_MISSING_RACI']) {
    assert.equal(fixedCodes.has(code), false, `expected ${code} to clear, got ${JSON.stringify(fixedAudit.warnings)}`);
  }
});

test('taught SP 2027 craft guardrails: unlabeled arch layer refs, L1-L4 tier collision, missing budget breakdown, and dense sources wall', () => {
  const longNote = '涵盖智能体身份与访问控制、CLI 命令风险分级、用户级专属沙箱、Skill 上架签名与扫描、HPIC 三级隐私测评与外部复测全链路规范要求。';
  const flawedSp2027 = {
    title: '小艺智能体安全 SP 2027',
    subtitle: '身份·数据·权限三线一体',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '小艺智能体安全 SP 2027', subtitle: '三线一体' },
      { layout: 'agenda', title: '汇报结构', items: ['威胁', '架构', '基线', '路线', '拍板'] },
      { layout: 'section', number: '01', title: '目标架构' },
      {
        layout: 'architecture',
        kicker: '01 / 架构',
        title: '五层控制面架构',
        layers: [
          { title: '用户与设备', nodes: ['华为账号', 'SL1-SL5'] },
          { title: '入口与调度', nodes: ['小艺对话', '负一屏'] },
          { title: '身份与凭证', nodes: ['AgentID', '委托令牌'] }
        ],
        callout: 'L3 是 2027 年唯一需要新建的层'
      },
      {
        layout: 'table',
        kicker: '01 / 权限线',
        title: '权限风险分级矩阵',
        columns: ['风险等级', '典型能力', 'C端策略'],
        colWidths: [1.5, 3, 3],
        rows: [
          ['L1 低危', '查询提醒', '免打扰放行'],
          ['L3 高危', '转账证件', '人工完成关键步']
        ]
      },
      { layout: 'section', number: '02', title: '投入与拍板' },
      {
        layout: 'two-column',
        kicker: '02 / 边界与代价',
        title: '明确不做与投入代价',
        left: { heading: '明确不做（Non-Goals）', bullets: ['模型评测：复用现有平台', '跨生态互认：暂不做', 'C端双审批：不下放'] },
        right: { heading: '要认的代价', bullets: ['人力：28-36 HC', '预算：0.86 亿，四项拆分', '时延：P95 增量 <=60ms'] }
      },
      { layout: 'bullets', kicker: '02 / 试点', title: '试点一', bullets: ['**行程**：跨应用改签', '**验收**：越权 0 漏检'] },
      { layout: 'summary', kicker: '02 / 拍板', title: '请领导拍板', takeaways: ['红线政策', '资源包：0.86 亿预算', '试点范围'] },
      {
        layout: 'sources',
        kicker: '附录',
        title: '参考来源',
        sources: Array.from({ length: 12 }, (_, i) => ({
          label: `官方白皮书与规范文档条目 #${i + 1}`,
          ref: `https://developer.huawei.com/consumer/cn/doc/doccenter-celia/platform-concepts-000000262540138${i}`,
          note: longNote
        }))
      }
    ].map((s, i) => ({ ...s, notes: `第 ${i + 1} 页备注。` }))
  };

  const flawedAudit = auditDeckSpec(flawedSp2027);
  const flawedCodes = new Set(flawedAudit.warnings.map((w) => w.code));
  assert.ok(flawedCodes.has('ARCH_LAYER_REF_UNLABELED'), JSON.stringify(flawedAudit.warnings));
  assert.ok(flawedCodes.has('TIER_LABEL_COLLISION'), JSON.stringify(flawedAudit.warnings));
  assert.ok(flawedCodes.has('SP_BP_MISSING_BUDGET_BREAKDOWN'), JSON.stringify(flawedAudit.warnings));
  assert.ok(flawedCodes.has('SOURCES_DENSE_WALL'), JSON.stringify(flawedAudit.warnings));

  // Fixing all four clears every corresponding warning
  const fixedSp2027 = structuredClone(flawedSp2027);
  fixedSp2027.slides[3].layers[0].title = 'P1 用户与设备';
  fixedSp2027.slides[3].layers[1].title = 'P2 入口与调度';
  fixedSp2027.slides[3].layers[2].title = 'P3 身份与凭证（新建）';
  fixedSp2027.slides[3].callout = 'P3 是 2027 年唯一需要新建的层';
  fixedSp2027.slides[7] = {
    layout: 'chart',
    kicker: '02 / 资源拆解',
    title: '0.86 亿四项预算与团队 HC 拆分',
    chart: {
      type: 'bar',
      title: '2027 预算四项拆分（亿元）',
      categories: ['身份委托链', '数据护栏', '生态工具链', '红队认证'],
      series: [{ name: '预算', values: [0.34, 0.24, 0.16, 0.12] }]
    },
    bullets: ['**身份平台部**：8-10 HC', '**数据安全部**：6-8 HC', '**系统安全部**：5-6 HC'],
    callout: '建议口径，Q1 盘点后校准',
    notes: '预算四项拆解备注。'
  };
  fixedSp2027.slides[9].sources = Array.from({ length: 8 }, (_, i) => ({
    label: `依据文档 #${i + 1}`,
    note: '精简核心依据说明'
  }));

  const fixedAudit = auditDeckSpec(fixedSp2027);
  const fixedCodes = new Set(fixedAudit.warnings.map((w) => w.code));
  for (const code of ['ARCH_LAYER_REF_UNLABELED', 'TIER_LABEL_COLLISION', 'SP_BP_MISSING_BUDGET_BREAKDOWN', 'SOURCES_DENSE_WALL']) {
    assert.equal(fixedCodes.has(code), false, `expected ${code} to clear, got ${JSON.stringify(fixedAudit.warnings)}`);
  }
});

test('strategic planning depth guardrails catch generic titles, missing option comparison, missing risk triggers, and missing quantified KPIs', () => {
  const shallowPlanDeck = {
    title: '2027 研发平台演进规划',
    subtitle: '年度技术规划汇报',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '2027 研发平台演进规划', subtitle: '面向多团队研发效率与稳定性跃升' },
      { layout: 'agenda', title: '汇报目录', items: ['现状', '架构', '计划', '总结'] },
      { layout: 'bullets', kicker: '01 / 现状', title: '背景与现状', bullets: ['**痛点一**：构建速度偏慢', '**痛点二**：工具链较分散'] },
      { layout: 'bullets', kicker: '02 / 架构', title: '总体架构', bullets: ['**统一入口**：建设一体化研发门户', '**底层能力**：打通构建与发布链路'] },
      { layout: 'bullets', kicker: '02 / 能力', title: '核心能力', bullets: ['**能力升级**：全面提升自动化水平', '**生态建设**：推进各业务线接入'] },
      { layout: 'bullets', kicker: '03 / 计划', title: '实施计划', bullets: ['**上半年**：完成底座建设', '**下半年**：推动全员推广'] },
      { layout: 'bullets', kicker: '03 / 推进', title: '工作计划', bullets: ['**协同机制**：定期组织例会对齐', '**宣传培训**：开展平台使用宣讲'] },
      { layout: 'bullets', kicker: '04 / 边界', title: '明确不做范围与边界', bullets: ['**明确不做**：暂不自研底层代码托管', '**明确不做**：不替代现有工单系统'] },
      { layout: 'summary', kicker: '04 / 总结', title: '核心决策与后续行动', takeaways: ['批准年度方向', '成立专项联合小组', '启动前期调研'] },
      { layout: 'sources', kicker: '附录', title: '参考依据', sources: ['内部研发效能调研纪要'] }
    ].map((s, i) => ({ ...s, notes: `第 ${i + 1} 页汇报备注。` }))
  };

  const shallowAudit = auditDeckSpec(shallowPlanDeck);
  const shallowCodes = new Set(shallowAudit.warnings.map((w) => w.code));
  assert.ok(shallowCodes.has('GENERIC_TOPIC_TITLE'), JSON.stringify(shallowAudit.warnings));
  assert.ok(shallowCodes.has('SP_BP_MISSING_STRATEGIC_CHOICE'), JSON.stringify(shallowAudit.warnings));
  assert.ok(shallowCodes.has('SP_BP_MISSING_RISK_MITIGATION'), JSON.stringify(shallowAudit.warnings));
  assert.ok(shallowCodes.has('SP_BP_MISSING_QUANTIFIED_METRICS'), JSON.stringify(shallowAudit.warnings));

  // Deepening the deck clears all four content-depth warnings
  const deepPlanDeck = structuredClone(shallowPlanDeck);
  deepPlanDeck.slides[2] = {
    layout: 'comparison',
    kicker: '01 / 方案选型',
    title: '三套演进路径对比：平台内核重构优于外挂胶水',
    leftHeading: '保守外挂编排',
    rightHeading: '统一构建控制面',
    pairs: [
      { topic: '缓存复用', left: '按仓库孤立缓存', right: '跨团队 CAS 共享命中 >=75%' },
      { topic: '维护代价', left: '6 套脚本各自漂移', right: '单一契约收敛，运维降 40%' }
    ],
    notes: '领导可能追问为何不直接外挂脚本：已有 6 套脚本漂移导致版本发布故障。'
  };
  deepPlanDeck.slides[3].title = '控制面三层解耦：把构建缓存与发布门禁从业务仓剥离';
  deepPlanDeck.slides[4] = {
    layout: 'metrics',
    kicker: '02 / 量化目标',
    title: '核心 KPI 与护栏指标：构建时长降 50% 且误拦截 <0.5%',
    metrics: [
      { value: '50%', label: 'P95 构建时长降幅', detail: '基线 18 分钟压至 9 分钟以内', emphasis: true },
      { value: '<0.5%', label: '门禁误报护栏', detail: '避免影响研发日常合入节奏' }
    ],
    bullets: ['**先行指标**：Q2 试点仓库接入率 >=80%', '**验收标准**：连续 30 天发布回滚率 <1%'],
    notes: '基线数据建议在 Q1 首月全量埋点后校准。'
  };
  deepPlanDeck.slides[5].title = 'Q1-Q4 关键路径：先试点两核心仓再新老划断全量收敛';
  deepPlanDeck.slides[6] = {
    layout: 'two-column',
    kicker: '03 / 风险与熔断',
    title: '三大执行风险配置触发阈值与降级熔断预案',
    left: {
      heading: '高发风险与触发阈值',
      bullets: ['**缓存污染风险**：哈希冲突或构建失败率 >2%', '**迁移阻力风险**：老项目双轨期超过 6 周', '**网关时延风险**：门禁 P95 耗时 >120ms']
    },
    right: {
      heading: '熔断与降级兜底预案',
      bullets: ['**一键熔断回滚**：自动切回本地构建隔离脏缓存', '**灰度豁免通道**：保留 30 天老流水线兜底', '**异步旁路降级**：非红线检查自动转事后审计']
    },
    notes: '预演失败场景并给出可量化熔断线。'
  };

  const deepAudit = auditDeckSpec(deepPlanDeck);
  const deepCodes = new Set(deepAudit.warnings.map((w) => w.code));
  for (const code of ['GENERIC_TOPIC_TITLE', 'SP_BP_MISSING_STRATEGIC_CHOICE', 'SP_BP_MISSING_RISK_MITIGATION', 'SP_BP_MISSING_QUANTIFIED_METRICS']) {
    assert.equal(deepCodes.has(code), false, `expected ${code} to clear, got ${JSON.stringify(deepAudit.warnings)}`);
  }
});

test('authentic Huawei VI themes (huawei-exec Navy+Red, huawei-cloud Tech Blue, huawei-keynote Obsidian) and SVG line/doughnut charts render with clean layout', async () => {
  const execShowcase = {
    title: '华为智能体安全体系架构汇报',
    theme: 'huawei-exec',
    slides: [
      {
        layout: 'cover',
        kicker: '2027 SP/BP 汇报',
        title: '终端智能体安全治理规划',
        subtitle: '华为蓝定结构 · 一点红定焦点 · 全链路受控执行',
        author: '架构与安全委员会',
        date: '2026-12',
        tags: ['全栈安全', '架构治理', '端云协同'],
        notes: '封面备注。'
      },
      {
        layout: 'section',
        number: '01',
        kicker: 'CHAPTER 01',
        title: '目标架构与核心治理机制',
        subtitle: '白底深蓝锚定章节结构，彻底消除淡粉底色干扰',
        tags: ['身份委托', '零信任边界'],
        notes: '章节页备注。'
      },
      {
        layout: 'metrics',
        kicker: '01 / 核心指标',
        title: '无显式 emphasis 时仅首项采用华为红聚焦',
        metrics: [
          { value: '99.9%', label: '高危阻断率', detail: '首项自动聚焦华为红' },
          { value: '18ms', label: '端侧鉴权时延', detail: '其余指标保持深炭黑' },
          { value: '4层', label: '权限边界分层', detail: '海军蓝结构顶线' }
        ],
        bullets: ['**聚焦纪律**：整页仅保留单一核心华为红焦点，其余保持中性灰蓝', '**工程可读性**：标题、数字与图例层级清晰不刺眼'],
        notes: '指标页备注。'
      },
      {
        layout: 'chart',
        kicker: '01 / 趋势演进',
        title: '多系列折线图完整呈现季度收敛趋势与图例',
        chart: {
          type: 'line',
          title: '端侧与云端拦截率季度演进 (%)',
          categories: ['Q1', 'Q2', 'Q3', 'Q4'],
          series: [
            { name: '端侧实时拦截', values: [78, 86, 94, 99] },
            { name: '云端协同审计', values: [72, 82, 91, 97] }
          ]
        },
        bullets: ['**Q1-Q4 持续收敛**：端侧拦截率提升 21 个百分点', '**蓝系主色调**：主系列采用华为深蓝与科技蓝，克制用红', '**图例完整**：HTML 预览与 PPTX 保持 1:1 折线及图例一致'],
        callout: '关键结论：端侧优先策略将核心路径拦截率提升至 99%',
        notes: '折线图备注。'
      },
      {
        layout: 'chart',
        kicker: '01 / 结构占比',
        title: '环形图准确展示安全预算四项构成',
        chart: {
          type: 'doughnut',
          title: '年度安全投入占比 (%)',
          categories: ['身份与委托', '数据护栏', '生态门禁', '红队演练'],
          series: [{ name: '占比', values: [40, 28, 19, 13] }]
        },
        bullets: ['**身份链路占 40%**：作为核心底座优先投入', '**数据护栏占 28%**：覆盖端云隐私隔离与脱敏', '**红队演练占 13%**：季度常态化攻防验证'],
        callout: '投入结构严格匹配 2027 SP 优先级排序',
        notes: '环形图备注。'
      }
    ]
  };

  const { deck: execDeck, buffer: execBuf, audit: execAudit } = await buildPresentationBuffer(execShowcase);
  assert.equal(execAudit.ok, true, JSON.stringify(execAudit.warnings));
  assert.equal(execDeck.theme.accentSecondary, '262626');
  assert.equal(execDeck.theme.tableHeaderBg, '262626');
  assert.equal(execDeck.theme.chartColors[0], '191919');
  const execMeta = await readPptxMetadata(execBuf, { includeSlideText: true });
  assert.equal(execMeta.slideCount, 5);

  const execHtml = renderDeckPreviewHtml(execDeck);
  // Section divider uses pure white canvas + framed section-num box (zero pale-pink #FCF2F3 wash or heavy dark block)
  assert.match(execHtml, /data-layout="section"\s+style="background:#FFFFFF;/i);
  assert.match(execHtml, /data-box="section-num"[^>]*border:1\.5px solid var\(--border\);background:#FFFFFF;/i);
  assert.doesNotMatch(execHtml, /#FCF2F3/i);
  // Metrics without explicit emphasis highlight ONLY metric-1 in Huawei Red (#C7000B) and others in #191919
  assert.match(execHtml, /data-box="metric-1"[\s\S]*?color:#C7000B;[^>]*>99\.9%</i);
  assert.match(execHtml, /data-box="metric-2"[\s\S]*?color:#191919;[^>]*>18ms</i);
  // SVG line chart renders <path> + <circle> + multi-series legend, doughnut renders arc <path> + percentage legend
  assert.match(execHtml, /<path d="M [\d.]+ [\d.]+ L /);
  assert.match(execHtml, /端侧实时拦截/);
  assert.match(execHtml, /身份与委托 \(40%\)/);
  // Callout pill uses clean pure white box + crisp black border (no decorative left stripe or pink wash)
  assert.match(execHtml, /\.callout-pill\s*\{[^}]*background:\s*#FFFFFF;[^}]*border:\s*1px solid var\(--border\)/i);

  const execVisual = await checkDeckPreviewLayout(execHtml);
  assert.notEqual(execVisual.status, 'ISSUES_FOUND', JSON.stringify(execVisual));

  // Verify new huawei-cloud theme (dark Huawei Navy cover + HarmonyOS/Cloud Tech Blue body) and Chinese aliases
  const { deck: cloudDeck, buffer: cloudBuf, audit: cloudAudit } = await buildPresentationBuffer({
    title: '鸿蒙智能体云端协同方案',
    theme: '华为云',
    slides: [
      { layout: 'cover', kicker: 'HUAWEI CLOUD', title: '华为云智能体底座架构', subtitle: '深海蓝封面 · 鸿蒙科技蓝正文', tags: ['华为云', '鸿蒙生态'], notes: '封面。' },
      { layout: 'section', number: '01', kicker: 'PART 01', title: '端云协同架构总览', subtitle: '低时延高可靠技术方案', notes: '章节。' },
      {
        layout: 'flow',
        kicker: '01 / 执行链路',
        title: '四阶段闭环交付保障生产级稳定运行',
        steps: [
          { label: '阶段 01', title: '意图感知', detail: '端侧轻量意图解析与上下文路由' },
          { label: '阶段 02', title: '策略鉴权', detail: '统一策略引擎校验权限与租约' },
          { label: '阶段 03', title: '沙箱执行', detail: '容器级受控执行并记录完整轨迹' },
          { label: '阶段 04', title: '验证交付', detail: '独立校验通过后落盘并输出证据', emphasis: true }
        ],
        notes: '流程页。'
      }
    ]
  });
  assert.equal(cloudDeck.themeId, 'huawei-cloud');
  assert.equal(cloudDeck.theme.coverBg, '0B1A33');
  assert.equal(cloudDeck.theme.coverAccent, 'CF0A2C');
  assert.equal(cloudDeck.theme.bg, 'FFFFFF');
  assert.equal(cloudDeck.theme.accent, '0A59F7');
  assert.equal(cloudDeck.theme.accentSecondary, '0F294A');
  assert.equal(cloudAudit.ok, true, JSON.stringify(cloudAudit.warnings));
  const cloudMeta = await readPptxMetadata(cloudBuf);
  assert.equal(cloudMeta.slideCount, 3);
  const cloudHtml = renderDeckPreviewHtml(cloudDeck);
  assert.match(cloudHtml, /data-layout="cover"\s+style="background:#0B1A33;/i);
  assert.match(cloudHtml, /--accent:\s*#0A59F7/i);
  const cloudVisual = await checkDeckPreviewLayout(cloudHtml);
  assert.notEqual(cloudVisual.status, 'ISSUES_FOUND', JSON.stringify(cloudVisual));

  // Verify huawei-cloud additional aliases
  const harmonyAlias = normalizeDeckSpec({ title: '鸿蒙主题别名', theme: '鸿蒙风格', slides: [{ layout: 'cover', title: '鸿蒙主题别名' }] });
  assert.equal(harmonyAlias.themeId, 'huawei-cloud');
});

test('P0 auditDeckSpec classifies blocking vs advisory warnings and presentation.build stops padding loops on advisory-only decks', async (t) => {
  assert.ok(BLOCKING_AUDIT_CODES.has('GENERIC_TOPIC_TITLE'));
  assert.ok(BLOCKING_AUDIT_CODES.has('ESTIMATED_OVERFLOW'));
  assert.ok(!BLOCKING_AUDIT_CODES.has('PANEL_SPARSE_VOID'));
  assert.ok(!BLOCKING_AUDIT_CODES.has('TAKEAWAY_OVERUSE'));

  const advisoryOnlyAudit = auditDeckSpec({
    title: '简洁高管汇报',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '核心能力升级路线' },
      {
        layout: 'cards',
        title: '两项核心机制先于全面铺开落地',
        cards: [
          { title: '动态租约', body: '按次签发最小权限令牌' },
          { title: '审计回放', body: '全链路记录输入与变更摘要' }
        ]
      }
    ]
  });
  const sparseWarn = advisoryOnlyAudit.warnings.find((w) => w.code === 'PANEL_SPARSE_VOID');
  assert.ok(sparseWarn, JSON.stringify(advisoryOnlyAudit.warnings));
  assert.equal(sparseWarn.severity, 'advisory');
  assert.equal(advisoryOnlyAudit.blockingWarningCount, 0);
  assert.ok(advisoryOnlyAudit.advisoryWarningCount >= 1);

  const blockingAudit = auditDeckSpec({
    title: '问题标题检测',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '问题标题检测' },
      { layout: 'bullets', title: '背景介绍', bullets: ['**痛点**：缺乏统一执行边界'] }
    ]
  });
  const genericWarn = blockingAudit.warnings.find((w) => w.code === 'GENERIC_TOPIC_TITLE');
  assert.ok(genericWarn, JSON.stringify(blockingAudit.warnings));
  assert.equal(genericWarn.severity, 'blocking');
  assert.ok(blockingAudit.blockingWarningCount >= 1);

  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-p0-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createToolRegistry({ allowSideEffects: true });
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root, mode: 'CONTROLLED' });
  const visionReviewer = Object.assign(
    async () => ({
      rawText: JSON.stringify({ status: 'PASS', score: 92, summary: 'Executive polish verified.', findings: [] }),
      reviewerModel: 'gpt-4o',
      reviewerSource: 'active-provider'
    }),
    { checkAvailability: () => ({ available: true, model: 'gpt-4o', source: 'active-provider' }) }
  );
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] }),
    visionReviewer
  });

  // Advisory-only deck should NOT emit refineHint (preventing fluff-padding loops)
  const cleanRes = await registry.invoke('presentation.build', {
    path: 'concise-exec.pptx',
    checkLayout: true,
    deck: {
      title: '简洁高管汇报',
      theme: 'huawei-exec',
      slides: [
        { layout: 'cover', title: '核心能力升级路线', subtitle: '先控边界再扩规模' },
        {
          layout: 'cards',
          title: '两项核心机制先于全面铺开落地',
          cards: [
            { title: '动态租约', body: '按次签发最小权限令牌' },
            { title: '审计回放', body: '全链路记录输入与变更摘要' }
          ]
        }
      ]
    }
  });
  assert.equal(cleanRes.ok, true);
  assert.equal(cleanRes.layoutAudit.blockingWarningCount, 0);
  assert.equal(cleanRes.refineHint, undefined);
  assert.equal(cleanRes.visualReviewAvailable, true);
  assert.match(cleanRes.visualReviewHint ?? '', /presentation\.visual_review/);

  // Invoking presentation.visual_review returns VLM verdict + reviewerModel
  const reviewRes = await registry.invoke('presentation.visual_review', {
    path: cleanRes.path,
    maxSlides: 2
  });
  assert.equal(reviewRes.ok, true);
  if (reviewRes.status !== 'UNAVAILABLE') {
    assert.equal(reviewRes.status, 'PASS');
    assert.equal(reviewRes.score, 92);
    assert.equal(reviewRes.reviewerModel, 'gpt-4o');
    assert.equal(reviewRes.reviewerSource, 'active-provider');
  }
});

test('P0 VLM vision model capability detection, routing, and streaming input-image payload', async () => {
  assert.equal(supportsVisionModel({ provider: 'openai', protocol: 'responses', model: 'gpt-4o' }, { env: {} }), true);
  assert.equal(supportsVisionModel({ provider: 'compatible', protocol: 'chat-completions', model: 'gemini-2.5-pro' }, { env: {} }), true);
  assert.equal(supportsVisionModel({ provider: 'compatible', protocol: 'chat-completions', model: 'qwen2.5-vl-72b-instruct' }, { env: {} }), true);
  assert.equal(supportsVisionModel({ provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat' }, { env: {} }), false);
  assert.equal(supportsVisionModel({ provider: 'compatible', protocol: 'chat-completions', model: 'deepseek-reasoner' }, { env: {} }), false);
  assert.equal(supportsVisionModel({ provider: 'compatible', protocol: 'chat-completions', model: 'custom-vlm', capabilities: ['vision'] }, { env: {} }), true);
  assert.equal(supportsVisionModel({ provider: 'openai', protocol: 'responses', model: 'gpt-4o' }, { env: { DDA_VISION_REVIEW: 'off' } }), false);

  // Text-only active model falls back cleanly to a vision model in modelConfig.models or roleBindings.vision
  const deepseekActive = { provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat', stream: async function* () {} };
  const catalogConfig = {
    provider: 'deepseek',
    model: 'deepseek-chat',
    models: [
      { modelId: 'ds', provider: 'deepseek', protocol: 'deepseek-harness', model: 'deepseek-chat', state: 'ACTIVE' },
      { modelId: 'vlm', provider: 'openai', protocol: 'chat-completions', model: 'gpt-4o', state: 'ACTIVE' }
    ],
    roleBindings: { vision: 'vlm' }
  };
  const routed = selectVisionModelEntry(catalogConfig, deepseekActive, { env: {} });
  assert.equal(routed.available, true);
  assert.equal(routed.source, 'role-binding');
  assert.equal(routed.entry.model, 'gpt-4o');

  const textOnly = selectVisionModelEntry({ provider: 'deepseek', model: 'deepseek-chat', models: [] }, deepseekActive, { env: {} });
  assert.equal(textOnly.available, false);
  assert.match(textOnly.reason, /text-only/i);

  // Verify createModelVisionReviewer sends input-image blocks and returns rawText + reviewerModel
  let capturedRequest;
  const mockVisionProvider = {
    provider: 'openai',
    protocol: 'chat-completions',
    model: 'gpt-4o',
    async *stream(req) {
      capturedRequest = req;
      yield { type: 'text-delta', text: '{"status":"REVISE","score":76,"summary":"Slide 2 diagram cramped.","findings":[{"slide":2,"severity":"high","category":"diagram","issue":"Node labels wrap tightly","suggestedPatch":"Shorten node labels"}]}' };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  };
  const reviewer = createModelVisionReviewer({
    getActiveProvider: () => mockVisionProvider,
    modelConfig: { provider: 'openai', model: 'gpt-4o' },
    env: {}
  });
  assert.equal(reviewer.checkAvailability().available, true);
  const out = await reviewer({
    system: 'Review slides.',
    deckTitle: 'Executive Plan',
    slides: [{ slide: 2, title: '核心架构分层', layout: 'architecture', mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' }]
  });
  assert.equal(out.reviewerModel, 'gpt-4o');
  assert.equal(out.reviewerSource, 'active-provider');
  assert.match(out.rawText, /REVISE/);
  const imageBlocks = capturedRequest.messages[0].content.filter((b) => b.type === 'input-image');
  assert.equal(imageBlocks.length, 1);
  assert.equal(imageBlocks[0].dataUrl, 'data:image/png;base64,iVBORw0KGgo=');
  assert.deepEqual(capturedRequest.tools, []);
});

test('executive-summary, roadmap, matrix layouts, horizontal/stacked/decimal charts, auto-bold lead-ins, and sequence dedup compile & pass Playwright', async () => {
  const proDeck = {
    title: '智能体安全治理 2027 SP/BP 汇报',
    subtitle: '身份、权限、数据三线贯通与季度落地路线',
    theme: 'huawei-exec',
    author: '安全架构委员会',
    date: '2026-12',
    slides: [
      {
        layout: 'cover',
        kicker: '2027 STRATEGIC PLAN',
        title: '智能体安全治理规划',
        subtitle: '从单点防护迈向全链路委托链可控，支撑高价值业务闭环',
        tags: ['身份委托链', '运行时拦截', '数据护栏']
      },
      {
        layout: 'executive-summary',
        kicker: '00 / 管理层总览',
        title: '三线贯通是 2027 年释放高价值 Agent 业务的唯一前提',
        verdict: '用 12 个月将身份、权限、数据三道单点防线打通为可审计的委托链闭环，在守住 P95 ≤60ms 体验红线的前提下支撑金融、出行与政企场景放量。',
        verdictLabel: '核心判断',
        pillars: [
          {
            badge: '01 身份',
            title: '四重实名与短凭证',
            metric: '100%',
            detail: '覆盖人、设备、智能体、技能四重绑定',
            bullets: ['名片双签：平台审核签章防冒充', '级联吊销：主任务撤销全链作废'],
            emphasis: true
          },
          {
            badge: '02 权限',
            title: '动作级总闸拦截',
            metric: '0 绕过',
            detail: '所有工具与跨应用调用统一过闸',
            bullets: ['L0–L3 分级：高危动作必经生物确认', '组合状态机：阻断敏感读+外发链']
          },
          {
            badge: '03 数据',
            title: '密级只升不降护栏',
            metric: '≤18ms',
            detail: '进模型前脱敏与机密计算兜底',
            bullets: ['S0–S4 标签：上下文全程污染追踪', '记忆防投毒：外部内容禁写长期记忆']
          }
        ],
        decision: '决策请求：批准 0.86 亿元资源包与三大试点场景，Q1 资产盘点后按实校准锁定。',
        notes: '高管一页纸总览：开场 60 秒先抛结论与拍板事项。'
      },
      {
        layout: 'metrics',
        kicker: '01 / 现状与目标',
        title: '底座能力已就位，但签名覆盖与跨应用审计存在硬短板',
        metrics: [
          { value: '2000+', label: '接入智能体规模', detail: '含 500+ 伙伴精选技能', badge: '已有底座', delta: '+140% YoY', trend: 'up' },
          { value: '30%', label: '身份卡片强制验签', detail: '建议口径，Q1 盘点校准', badge: '核心短板', delta: '目标 100%', trend: 'down', tone: 'danger', emphasis: true },
          { value: '20%', label: '委托链全链路审计', detail: '跨应用 trace 尚未统一', badge: '核心短板', delta: '目标 95%', trend: 'down', tone: 'warning' },
          { value: '≤60ms', label: '全链路安全时延红线', detail: '异步写日志不阻塞主流程', badge: '体验护栏', delta: '误拦 ≤0.5%', trend: 'flat', tone: 'success' }
        ],
        bullets: [
          '优势基线：终端星盾安全访问与设备安全分级已具备规模化运行基础',
          '关键瓶颈：生态增速快于治理连接件，必须优先补齐验签与委托链审计'
        ],
        notes: '对比已有底牌与两大短板，避免报喜不报忧。'
      },
      {
        layout: 'matrix',
        kicker: '02 / 优先级矩阵',
        title: '按风险影响与落地复杂度分层排兵，Q2 优先攻坚高收益项',
        xAxis: { label: '工程与生态改造成本', low: '低改造成本', high: '高改造成本' },
        yAxis: { label: '风险收敛与业务解锁价值', low: '基础加固', high: '战略解锁' },
        quadrants: [
          {
            badge: 'P0 立即落地',
            title: '高价值 · 低成本（速胜项）',
            tone: 'success',
            items: ['高危动作确认窗：系统级独占绘制防伪造', '进模型前打码：手机号/证件号本地脱敏']
          },
          {
            badge: 'P0 核心战役',
            title: '高价值 · 高成本（战略项）',
            tone: 'accent',
            emphasis: true,
            items: ['受众绑定短凭证：跨应用多跳权限只减不增', '统一能力总闸：阻断高权代调与隐式绕过']
          },
          {
            badge: 'P2 常规推进',
            title: '基础价值 · 低成本（卫生项）',
            tone: 'neutral',
            items: ['技能清单声明：上架前自动化静态扫描', '日志格式归一：统一任务号关联端云记录']
          },
          {
            badge: 'Non-Goal 暂缓',
            title: '基础价值 · 高成本（2028+）',
            tone: 'amber',
            items: ['全自动自适应降权：避免早期误拦伤体验', '三方私有模型托管：边界不清暂不纳入']
          }
        ],
        callout: '取舍原则：2027 年集中 80% 资源打透右上与左上两象限，明确不做全自动黑盒降权。',
        notes: '用 2x2 矩阵向管理层讲清资源优先级与 Non-Goals。'
      },
      {
        layout: 'roadmap',
        kicker: '03 / 季度实施路线',
        title: '四季度分步推进：先立标试点，再生态强制与红队收口',
        phases: [
          { label: 'Q1 立标盘点', subtitle: '1–3 月' },
          { label: 'Q2 试点闭环', subtitle: '4–6 月' },
          { label: 'Q3 生态强制', subtitle: '7–9 月' },
          { label: 'Q4 红队收口', subtitle: '10–12 月' }
        ],
        tracks: [
          {
            name: '身份与委托链',
            owner: '身份平台部 · 9 HC',
            tone: 'accent',
            items: [
              { label: '四重实名规范冻结', start: 1, end: 1 },
              { label: '短凭证与双签试点', start: 2, end: 2, milestone: true },
              { label: '全量存量迁移与强制验签', start: 3, end: 4 }
            ]
          },
          {
            name: '动作级权限总闸',
            owner: '系统安全部 · 6 HC',
            tone: 'secondary',
            items: [
              { label: 'L0–L3 分级标准发布', start: 1, end: 1 },
              { label: '行程/支付/文档三试点接入', start: 2, end: 3 },
              { label: '无旁路覆盖 100% 验收', start: 4, end: 4, milestone: true }
            ]
          },
          {
            name: '数据护栏与审计',
            owner: '数据安全部 · 7 HC',
            tone: 'emerald',
            items: [
              { label: 'S0–S4 分级与打码网关', start: 1, end: 2 },
              { label: '机密计算扩容与记忆防投毒', start: 3, end: 3 },
              { label: '红队压测与合规签发', start: 4, end: 4, milestone: true }
            ]
          }
        ],
        callout: '关键闸门：Q2 末三试点须达成 L3 绕过 0% 且误拦 ≤0.5%，达标后方可开启 Q3 生态强制。',
        notes: '泳道甘特图直接绑定主责团队与里程碑。'
      },
      {
        layout: 'chart',
        kicker: '04 / 预算拆分',
        title: '0.86 亿元预算集中投向身份委托链与数据护栏两大底座',
        chart: {
          type: 'horizontal-bar',
          title: '2027 专项预算四项拆分',
          unit: '亿元',
          categories: ['身份与委托链研发', '数据护栏与算力', '生态迁移与工具链', '红队与外部认证'],
          series: [{ name: '预算', values: [0.34, 0.24, 0.16, 0.12] }]
        },
        bullets: [
          '核心占比：身份与数据两项合计 0.58 亿元（占总预算 67%）',
          '生态迁移：投入 0.16 亿元降低伙伴双签与清单改造成本',
          '红队认证：预留 0.12 亿元覆盖第三方渗透与法规测评'
        ],
        callout: '口径说明：以上为建议预算，Q1 存量盘点完成后按实校准锁定。',
        notes: '横向柱状图适配长中文分类名，并验证小数值（0.34）正常铺满坐标轴。'
      },
      {
        layout: 'chart',
        kicker: '04 / 人力演进',
        title: '四个季度投入峰值落在 Q2–Q3，总人力控制在 22–28 HC',
        chart: {
          type: 'stacked-bar',
          title: '分季度团队人力投入',
          unit: 'HC',
          categories: ['Q1', 'Q2', 'Q3', 'Q4'],
          series: [
            { name: '身份平台部', values: [7, 9, 9, 8] },
            { name: '数据安全部', values: [5, 7, 8, 6] },
            { name: '系统安全部', values: [5, 6, 7, 6] }
          ]
        },
        bullets: [
          '节奏匹配：Q2–Q3 对应试点与存量迁移高峰，Q4 转入稳定运营',
          '效率杠杆：通过统一 SDK 避免各业务线重复造轮子'
        ],
        callout: '所有团队命名与前一页路线图 RACI 严格一致。',
        notes: '堆叠柱状图验证多系列图例与顶部总计标注。'
      },
      {
        layout: 'sequence',
        kicker: '05 / 热路径时序',
        title: '跨应用订房支付 4 步闭环验签并回收凭证，额外耗时 ≤60ms',
        actors: [
          { id: 'host', label: '小艺主控', tone: 'accent' },
          { id: 'gate', label: '凭证与权限总闸', tone: 'secondary' },
          { id: 'app', label: '酒店智能体', tone: 'emerald' }
        ],
        messages: [
          { from: 'host', to: 'gate', label: '1. 申请限酒店短凭证' },
          { from: 'gate', to: 'host', label: '2. 签发受众绑定短票', style: 'dashed' },
          { from: 'host', to: 'app', label: '3. 双向验签并下发订单' },
          { from: 'app', to: 'gate', label: '4. 校验短票并写入审计', style: 'dashed' }
        ],
        callout: '整体额外耗时控制在 60ms 以内，自动去除重复编号前缀。',
        notes: '验证时序图自动去除重复编号前缀。'
      }
    ]
  };

  const { deck, buffer, audit } = await buildPresentationBuffer(proDeck);
  assert.equal(deck.slides.length, 8);
  assert.equal(audit.ok, true, JSON.stringify(audit.warnings));
  assert.equal(audit.warnings.filter((w) => w.severity === 'blocking').length, 0, JSON.stringify(audit.warnings));

  const meta = await readPptxMetadata(buffer, { includeSlideText: true });
  assert.equal(meta.slideCount, 8);
  assert.match(meta.excerpts[1], /核心判断/);
  assert.match(meta.excerpts[3], /P0 核心战役/);
  assert.match(meta.excerpts[4], /身份与委托链/);
  // Sequence duplicate prefix must be stripped ("1. 申请限酒店短凭证", NOT "1. 1. 申请限酒店短凭证")
  assert.match(meta.excerpts[7], /1\. 申请限酒店短凭证/);
  assert.doesNotMatch(meta.excerpts[7], /1\.\s*1\./);

  const html = renderDeckPreviewHtml(deck);
  // Auto-bold lead-in formatting applied cleanly on bullets without explicit **...**
  assert.match(html, /<strong class="lead-in">名片双签：<\/strong>/);
  assert.match(html, /<strong class="lead-in">核心占比：<\/strong>/);
  // Decimal chart (0.34 max) scales to nice axis max 0.4 instead of squashing under 1.0
  assert.match(html, />0\.4<\/text>/);
  assert.doesNotMatch(html, /1\.\s*1\./);

  const layoutCheck = await checkDeckPreviewLayout(html);
  assert.equal(layoutCheck.status, 'PASS', JSON.stringify(layoutCheck));

  // Verify new consulting-grade editorial audits catch unprofessional defects
  const sloppyDeck = {
    title: '一般汇报',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '安全汇报' },
      { layout: 'bullets', title: '背景介绍', bullets: ['团队最近一直在干活，先凑合上线'] },
      {
        layout: 'two-column',
        title: '双列失衡样例',
        left: { heading: '左侧很多', bullets: ['点一：很长的一段具体工程描述内容', '点二：继续堆砌大量要点说明', '点三：第三条详细要点说明', '点四：第四条详细要点说明'] },
        right: { heading: '右侧空洞', bullets: ['仅一条'] }
      },
      { layout: 'metrics', title: '指标值过长样例', metrics: [{ value: '约2000多个智能体全面接入', label: '接入量' }] },
      { layout: 'cards', title: '纯文字卡片页一', cards: [{ title: '卡片一', body: '说明内容足够清晰' }, { title: '卡片二', body: '说明内容足够清晰' }] },
      { layout: 'cards', title: '纯文字卡片页二', cards: [{ title: '卡片一', body: '说明内容足够清晰' }, { title: '卡片二', body: '说明内容足够清晰' }] },
      { layout: 'bullets', title: '纯文字要点页三', bullets: ['第一条要点内容', '第二条要点内容'] },
      { layout: 'bullets', title: '纯文字要点页四', bullets: ['第一条要点内容', '第二条要点内容'] }
    ]
  };
  const sloppyAudit = auditDeckSpec(sloppyDeck);
  const sloppyCodes = new Set(sloppyAudit.warnings.map((w) => w.code));
  assert.ok(sloppyCodes.has('GENERIC_TOPIC_TITLE'), JSON.stringify(sloppyAudit.warnings));
  assert.ok(sloppyCodes.has('EXECUTIVE_TONE_COLLOQUIAL'), JSON.stringify(sloppyAudit.warnings));
  assert.ok(sloppyCodes.has('UNBALANCED_COLUMNS'), JSON.stringify(sloppyAudit.warnings));
  assert.ok(sloppyCodes.has('METRICS_VALUE_TOO_LONG'), JSON.stringify(sloppyAudit.warnings));
  assert.ok(sloppyCodes.has('CONSECUTIVE_TEXT_HEAVY'), JSON.stringify(sloppyAudit.warnings));
});

test('annual review & next-year planning audit guardrails catch missing carryover, industry trends, completed work, and project grounding', () => {
  const shallowAnnualDeck = {
    title: '2026 年度总结与 2027 规划',
    subtitle: '项目复盘与明年工作计划汇报',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '年度总结与明年规划', subtitle: '项目全面回顾与展望' },
      { layout: 'agenda', title: '汇报目录', items: ['回顾', '体会', '方向', '展望'] },
      { layout: 'bullets', kicker: '01 / 回顾', title: '团队整体推进顺利并取得积极进展', bullets: ['**协同提效**：跨组协作氛围持续向好', '**能力建设**：持续夯实基础研发能力'] },
      { layout: 'bullets', kicker: '02 / 体会', title: '保持稳健迭代节奏以支撑业务发展', bullets: ['**持续优化**：不断打磨研发体验', '**重视质量**：强化日常评审意识'] },
      { layout: 'bullets', kicker: '03 / 方向', title: '明年继续推动平台能力全面升级', bullets: ['**深化建设**：推进核心能力演进', '**扩展场景**：服务更多业务诉求'] },
      { layout: 'summary', kicker: '04 / 展望', title: '凝心聚力迈向新阶段', takeaways: ['保持现有优势', '持续稳步推进', '强化团队协同'] }
    ].map((s, i) => ({ ...s, notes: `第 ${i + 1} 页备注。` }))
  };

  const shallowAudit = auditDeckSpec(shallowAnnualDeck);
  const shallowCodes = new Set(shallowAudit.warnings.map((w) => w.code));
  assert.ok(shallowCodes.has('ANNUAL_MISSING_COMPLETED_WORK'), JSON.stringify(shallowAudit.warnings));
  assert.ok(shallowCodes.has('ANNUAL_MISSING_UNFINISHED_CARRYOVER'), JSON.stringify(shallowAudit.warnings));
  assert.ok(shallowCodes.has('ANNUAL_MISSING_INDUSTRY_TRENDS'), JSON.stringify(shallowAudit.warnings));
  assert.ok(shallowCodes.has('ANNUAL_MISSING_PROJECT_GROUNDING'), JSON.stringify(shallowAudit.warnings));
  // Missing carryover & industry trends must be blocking so DDA patches them before delivery
  const blockingCodes = new Set(shallowAudit.warnings.filter((w) => w.severity === 'blocking').map((w) => w.code));
  assert.ok(blockingCodes.has('ANNUAL_MISSING_UNFINISHED_CARRYOVER'));
  assert.ok(blockingCodes.has('ANNUAL_MISSING_INDUSTRY_TRENDS'));

  // Grounding the deck in project deliverables, unfinished carry-over items, and industry trends clears all 4 warnings
  const groundedAnnualDeck = structuredClone(shallowAnnualDeck);
  groundedAnnualDeck.slides[2] = {
    layout: 'cards',
    kicker: '01 / 今年已闭环交付',
    title: '2026 已完成三大底座能力并闭环交付 42 项核心提交',
    cards: [
      { title: '运行时内核', body: 'runtime/src/task-harness.mjs 已落地受控执行与租约门禁，单测通过率 99.5%' },
      { title: '多端协同', body: 'desktop/ 与 entry/ 双端完成会话隔离与 Phase 3 验收（docs/WINDOWS_PHASE3_ACCEPTANCE_MATRIX.md）' }
    ],
    notes: '基于 workspace.git_log 2026 全年提交与验收文档核对。'
  };
  groundedAnnualDeck.slides[3] = {
    layout: 'table',
    kicker: '02 / 今年未完成与明年续建',
    title: '三项今年未完成遗留项结转 2027 Q1-Q2 闭环',
    columns: ['今年未完成项', '来源与根因', '明年续建策略', '验收标准'],
    colWidths: [2.4, 3.2, 2.8, 2.4],
    rows: [
      ['离线隐私分级网关', 'docs/design/DATA_SOURCE_TRUST_GRADING_PLAN.md 尚在设计期', 'Q1 续建核心分级策略', '100% 覆盖外网读取'],
      ['跨会话记忆纠偏', 'runtime/src/ 仅完成提取未做自动回归门禁', 'Q2 补齐自动化回归', '误召回率 <1%']
    ],
    notes: '未完成项全部核对自项目设计文档与代码现状。'
  };
  groundedAnnualDeck.slides[4] = {
    layout: 'comparison',
    kicker: '03 / 行业趋势与外部对标',
    title: '行业趋势转向受控多智能体编排，驱动明年新增两项押注',
    leftHeading: '2026 行业趋势（外部对标）',
    rightHeading: '2027 本项目新增动作',
    leftTone: 'neutral',
    leftMark: '●',
    rightTone: 'accent',
    rightMark: '▸',
    pairs: [
      { topic: '安全治理', left: '行业标杆从提示词防护转向运行时策略门禁', right: '扩展零信任工具租约与跨端审计回放' },
      { topic: '长程执行', left: '业界普遍引入多专家评审与视觉自检闭环', right: '将专家团与 VLM 质检纳入标准交付流水线' }
    ],
    notes: '外部行业趋势结合 2026-2027 主流 Agent 框架演进。'
  };
  const groundedAudit = auditDeckSpec(groundedAnnualDeck);
  const groundedCodes = new Set(groundedAudit.warnings.map((w) => w.code));
  for (const code of [
    'ANNUAL_MISSING_COMPLETED_WORK',
    'ANNUAL_MISSING_UNFINISHED_CARRYOVER',
    'ANNUAL_MISSING_INDUSTRY_TRENDS',
    'ANNUAL_MISSING_PROJECT_GROUNDING'
  ]) {
    assert.equal(groundedCodes.has(code), false, `expected ${code} to clear, got ${JSON.stringify(groundedAudit.warnings)}`);
  }

  // Pure forward-looking SP/BP deck without annual summary scope must NOT false-trigger ANNUAL_* warnings
  const forwardOnlyDeck = {
    title: '2027 安全架构演进规划',
    subtitle: '三年 SP/BP 路线图',
    theme: 'huawei-exec',
    slides: Array.from({ length: 6 }, (_, i) => (
      i === 0
        ? { layout: 'cover', title: '2027 安全架构演进规划', subtitle: 'SP/BP 路线图' }
        : { layout: 'bullets', title: `第 ${i} 项核心控制面建设目标与验收指标`, bullets: ['**架构机制**：策略门禁与最小权限租约'] }
    ))
  };
  const forwardCodes = new Set(auditDeckSpec(forwardOnlyDeck).warnings.map((w) => w.code));
  assert.equal(forwardCodes.has('ANNUAL_MISSING_UNFINISHED_CARRYOVER'), false);
  assert.equal(forwardCodes.has('ANNUAL_MISSING_INDUSTRY_TRENDS'), false);
});

test('application architecture diagram v2: domain groups containment, dual sidebars, legend/status badges, port spreading, track separation, patch_diagram, and Playwright PASS', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-arch-v2-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
  const registry = createToolRegistry({ allowSideEffects: true });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  const archDeck = {
    title: '企业级 4A 应用架构总览',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '企业级应用架构演进方案', subtitle: '分层分域解耦与双侧贯穿治理' },
      {
        layout: 'architecture',
        kicker: '01 / 分域应用架构',
        title: '以三大业务应用域为核心，左右集成与安全双支柱贯穿四层架构',
        legend: [
          { label: '新建应用', tone: 'rose' },
          { label: '重点升级', tone: 'amber' },
          { label: '异步事件', tone: 'secondary', style: 'dashed' }
        ],
        leftSidebar: {
          id: 'lsb_int',
          title: '集成与标准体系',
          tone: 'secondary',
          items: [
            { id: 'int_api', label: 'API 集成规范', detail: 'OpenAPI / 事件契约' },
            { id: 'int_mdm', label: '主数据标准', detail: '统一客户与产品编码' },
            { id: 'int_ci', label: '研发效能底座', detail: 'CI/CD 与契约测试' }
          ]
        },
        layers: [
          {
            id: 'p1', badge: 'P1', title: '统一触点层', subtitle: '多端体验一致', tone: 'secondary',
            nodes: [
              { id: 'web', label: 'Web 门户', detail: 'PC 统一工作台', kind: 'client' },
              { id: 'app', label: '移动客户端', detail: 'HarmonyOS 原生', kind: 'client', status: '升级' },
              { id: 'ai_entry', label: '智能助手入口', detail: '自然语言交互', kind: 'ai', status: '新建', emphasis: true }
            ]
          },
          {
            id: 'p2', badge: 'P2', title: '核心业务应用层', subtitle: '按业务域自治', tone: 'accent',
            groups: [
              {
                id: 'dom_rd', title: '研发交付域', badge: 'R&D', tone: 'accent',
                nodes: [
                  { id: 'req', label: '需求与规划', detail: '端到端追踪' },
                  { id: 'code', label: '代码与评审', detail: '仓库/门禁' },
                  { id: 'build', label: '云端构建', detail: '制品签名' },
                  { id: 'ai_dev', label: 'AI 编码助手', detail: '受控执行', status: '新建', emphasis: true }
                ]
              },
              {
                id: 'dom_ops', title: '业务运营域', badge: 'OPS', tone: 'secondary',
                nodes: [
                  { id: 'crm', label: '客户与合同', detail: '商机/履约' },
                  { id: 'order', label: '订单与计费', detail: '计量/账单', status: '升级' },
                  { id: 'ticket', label: '智能工单', detail: '自动分派' },
                  { id: 'bi', label: '经营驾驶舱', detail: '指标看板' }
                ]
              },
              {
                id: 'dom_fin', title: '财经合规域', badge: 'FIN', tone: 'emerald',
                nodes: [
                  { id: 'settle', label: '清分结算', detail: '自动化对账' },
                  { id: 'budget', label: '预算管控', detail: '成本中心' },
                  { id: 'audit_app', label: '合规稽核', detail: '规则巡检' },
                  { id: 'tax', label: '税务票据', detail: '电子发票' }
                ]
              }
            ]
          },
          {
            id: 'p3', badge: 'P3', title: '共享能力中台', tone: 'emerald',
            nodes: [
              { id: 'gw', label: 'API 网关', detail: '路由/限流/熔断', kind: 'gateway', emphasis: true },
              { id: 'mq', label: '事件总线 Kafka', detail: '异步削峰解耦', kind: 'queue' },
              { id: 'llm', label: '模型与智能体底座', detail: '路由/护栏/记忆', kind: 'ai', status: '新建' }
            ]
          },
          {
            id: 'p4', badge: 'P4', title: '数据持久化层', tone: 'warning',
            nodes: [
              { id: 'db_core', label: '交易核心库', detail: 'GaussDB 多活', kind: 'database' },
              { id: 'lake', label: '实时数仓湖', detail: 'Flink + Iceberg', kind: 'store' },
              { id: 'ext_erp', label: '外部财经系统', detail: '专线加密对接', kind: 'external' }
            ]
          }
        ],
        sidebar: {
          id: 'rsb_sec',
          title: '安全与治理体系',
          tone: 'rose',
          items: [
            { id: 'sec_zt', label: '零信任访问', detail: '身份+设备+租约校验' },
            { id: 'sec_dlp', label: '数据分级保护', detail: 'S0-S4 脱敏与加密' },
            { id: 'sec_aud', label: '全链路审计', detail: '不可篡改行为留痕' }
          ]
        },
        callout: '演进原则：P2 核心业务应用层按三大业务域解耦自治，P3 共享中台统一收口路由与智能体底座。'
      },
      {
        layout: 'architecture',
        kicker: '02 / 多边分流与错峰路由',
        title: '多入多出端口自动分离且跨层连线错峰走线，避免箭头遮挡与混线',
        layers: [
          { id: 'c1', badge: 'P1', title: '接入层', tone: 'secondary', nodes: [
            { id: 'c_web', label: 'Web 入口', detail: '浏览器端', kind: 'client' },
            { id: 'c_app', label: 'App 入口', detail: '移动端', kind: 'client' }
          ]},
          { id: 'c2', badge: 'P2', title: '网关层', tone: 'accent', nodes: [
            { id: 'c_gw', label: '统一网关', detail: '鉴权与路由', kind: 'gateway', emphasis: true },
            { id: 'c_waf', label: '边缘防护', detail: 'WAF 清洗' }
          ]},
          { id: 'c3', badge: 'P3', title: '业务层', tone: 'accent', nodes: [
            { id: 'c_ord', label: '订单服务', detail: '交易核心', emphasis: true },
            { id: 'c_pay', label: '支付服务', detail: '收单清分' }
          ]},
          { id: 'c4', badge: 'P4', title: '消息层', tone: 'emerald', nodes: [
            { id: 'c_mq', label: '事件总线', detail: 'Kafka 集群', kind: 'queue' },
            { id: 'c_cache', label: '热点缓存', detail: 'Redis 集群', kind: 'store' }
          ]},
          { id: 'c5', badge: 'P5', title: '数据层', tone: 'warning', nodes: [
            { id: 'c_db', label: '订单主库', detail: 'GaussDB', kind: 'database' },
            { id: 'c_lake', label: '实时数仓', detail: 'Iceberg', kind: 'store' }
          ]}
        ],
        edges: [
          { from: 'c_web', to: 'c_gw', label: 'HTTPS' },
          { from: 'c_app', to: 'c_gw' },
          { from: 'c_gw', to: 'c_ord', label: 'RPC' },
          { from: 'c_gw', to: 'c_pay' },
          { from: 'c_ord', to: 'c_mq', label: '订单事件', style: 'dashed' },
          { from: 'c_ord', to: 'c_db', label: 'ACID 落库' },
          { from: 'c_mq', to: 'c_lake', label: 'CDC 同步', style: 'dashed' }
        ],
        callout: 'P1→P5 主链路端口清晰分离，同步写库与异步事件流互不混线。'
      }
    ]
  };

  // 1. Layout invariants: domain-grouped layer gets more height than 1-row layer, every grouped node stays inside its group box
  const normalized = normalizeDeckSpec(archDeck);
  const layout1 = computeArchitectureLayout(normalized.slides[1], 1.46, 5.26);
  assert.ok(layout1.leftSidebarBox, 'expected leftSidebarBox');
  assert.ok(layout1.sidebarBox, 'expected right sidebarBox');
  assert.ok(layout1.legendBox, 'expected legendBox');
  assert.equal(layout1.layerBoxes[1].groups.length, 3);
  assert.ok(layout1.layerBoxes[1].h > layout1.layerBoxes[0].h * 1.15, 'domain-grouped layer should receive proportionally taller height');
  for (const group of layout1.layerBoxes[1].groups) {
    for (const node of group.nodes) {
      assert.ok(node.x >= group.x - 0.001, `node ${node.id} x outside group left`);
      assert.ok(node.x + node.w <= group.x + group.w + 0.001, `node ${node.id} right outside group right`);
      assert.ok(node.y >= group.y + group.headerH - 0.001, `node ${node.id} y overlaps group header`);
      assert.ok(node.y + node.h <= group.y + group.h + 0.001, `node ${node.id} protrudes past group bottom (${node.y + node.h} > ${group.y + group.h})`);
    }
  }

  // 2. Port spreading & skip-layer track separation invariants
  const layout2 = computeArchitectureLayout(normalized.slides[2], 1.46, 5.26);
  const eWebGw = layout2.edges.find((e) => e.from === 'c_web' && e.to === 'c_gw');
  const eAppGw = layout2.edges.find((e) => e.from === 'c_app' && e.to === 'c_gw');
  assert.ok(eWebGw && eAppGw);
  assert.ok(Math.abs(eWebGw.points.at(-1).x - eAppGw.points.at(-1).x) > 0.2, 'two incoming edges to c_gw must attach at separated ports');

  const eOrdDb = layout2.edges.find((e) => e.from === 'c_ord' && e.to === 'c_db');
  const eOrdMq = layout2.edges.find((e) => e.from === 'c_ord' && e.to === 'c_mq');
  const eMqLake = layout2.edges.find((e) => e.from === 'c_mq' && e.to === 'c_lake');
  assert.ok(eOrdDb && eOrdMq && eMqLake);
  assert.ok(eOrdDb.points[0].x < eOrdMq.points[0].x, 'skip-layer edge going left should exit from left port to avoid X-crossing');
  // Horizontal segment of skip-layer enter leg (P4-P5) and horizontal segment of mq->lake must use distinct Y tracks
  const ordDbEnterY = eOrdDb.points[3].y;
  const mqLakeTrackY = eMqLake.points[1].y;
  assert.ok(Math.abs(ordDbEnterY - mqLakeTrackY) > 0.03, 'parallel edges sharing the P4-P5 gap must use distinct horizontal tracks');

  // 3. Deterministic diagram geometry summary includes groups, leftSidebar, sidebar, and status
  const summary = describeSlideDiagramGeometry(normalized.slides[1]);
  assert.equal(summary.leftSidebar.title, '集成与标准体系');
  assert.equal(summary.sidebar.title, '安全与治理体系');
  assert.equal(summary.layers[1].groups.length, 3);
  assert.equal(summary.layers[1].nodes.find((n) => n.id === 'ai_dev')?.status, '新建');

  // 4. Full build + OOXML + Playwright layout verification + patch_diagram inside domain group
  const built = await registry.invoke('presentation.build', {
    path: 'enterprise-app-arch.pptx',
    previewHtmlPath: 'enterprise-app-arch.html',
    checkLayout: true,
    deck: archDeck
  });
  assert.equal(built.ok, true);
  assert.equal(built.slideCount, 3);
  assert.equal(built.layoutAudit.ok, true, JSON.stringify(built.layoutAudit.warnings));
  assert.notEqual(built.visualCheck.status, 'ISSUES_FOUND', JSON.stringify(built.visualCheck));

  const pptxBytes = await readFile(join(root, 'enterprise-app-arch.pptx'));
  const meta = await readPptxMetadata(pptxBytes, { includeSlideText: true });
  assert.match(meta.excerpts[1], /研发交付域/);
  assert.match(meta.excerpts[1], /集成与标准体系/);
  assert.match(meta.excerpts[1], /安全与治理体系/);

  const patched = await registry.invoke('presentation.patch', {
    path: built.path,
    checkLayout: true,
    ops: [{
      op: 'patch_diagram',
      slideIndex: 2,
      diagramPatch: {
        updateNodes: [{ id: 'ai_dev', label: 'AI 研发助手', status: '核心' }]
      }
    }]
  });
  assert.equal(patched.ok, true);
  assert.notEqual(patched.visualCheck.status, 'ISSUES_FOUND', JSON.stringify(patched.visualCheck));
  const patchedHtml = await readFile(join(root, 'enterprise-app-arch.html'), 'utf8');
  assert.match(patchedHtml, /AI 研发助手/);
});

test('P1 composite 12-column grid layout compiles multi-zone Huawei executive slides (KPI + layers + table + chart + steps + svg + callout) and passes Playwright DOM & audit checks', async (t) => {
  const compositeDeck = {
    title: '智能体受控执行底座年度汇报',
    theme: 'huawei-exec',
    slides: [
      {
        layout: 'cover',
        kicker: '2027 EXECUTIVE REVIEW',
        title: '受控智能体底座方案',
        subtitle: '复合架构视图与分阶段投入回报总览',
        tags: ['零信任租约', 'VLM 闭环', '复合构图']
      },
      {
        layout: 'composite',
        kicker: '01 / 架构与投入总览',
        title: '三层受控底座叠加季度交付矩阵，实现高危动作 100% 拦截',
        zones: [
          {
            id: 'kpis',
            row: 1,
            col: 1,
            colSpan: 12,
            kind: 'kpi-strip',
            metrics: [
              { value: '100%', label: '高危越权拦截率', delta: '+42pp', trend: 'up', emphasis: true },
              { value: '<20ms', label: '端侧策略判定 P99', delta: '-65%', trend: 'up' },
              { value: '3.2x', label: '年度综合 ROI', delta: '18月回本' }
            ]
          },
          {
            id: 'arch-layers',
            row: 2,
            col: 1,
            colSpan: 7,
            kind: 'layers',
            title: '三层受控执行底座',
            badge: '核心架构',
            layers: [
              { title: 'P1 意图租约', nodes: [{ label: '身份校验' }, { label: '最小租约', emphasis: true }, { label: '审批门禁' }] },
              { title: 'P2 沙箱执行', nodes: [{ label: '受控工具桥' }, { label: '路径隔离' }, { label: '网络白名单' }] },
              { title: 'P3 审计熔断', nodes: [{ label: '不可篡改轨迹' }, { label: '哈希校验' }, { label: '自动熔断' }] }
            ]
          },
          {
            id: 'bp-matrix',
            row: 2,
            col: 8,
            colSpan: 5,
            kind: 'table',
            title: '分季度里程碑与主责',
            badge: 'BP 落地',
            columns: ['阶段', '关键交付', '主责'],
            colWidths: [1, 3, 1.5],
            rows: [
              ['Q1', '身份与动态租约上线', '平台安全'],
              ['Q2', '沙箱工具全量接管', '内核团队'],
              ['Q3', 'VLM 视觉自检闭环', 'AI 工程']
            ]
          }
        ],
        takeaway: '建议优先批复 Q1 租约底座 6 HC，Q2 起复用到全部智能体业务线。'
      },
      {
        // Omitted layout: inferred automatically as 'composite' from zones[]
        kicker: '02 / 趋势与动作闭环',
        title: '拦截覆盖率逐季跃升，四步演进路径配对矢量护栏闭环落地',
        grid: { rowWeights: [2.2, 2.0, 0.8] },
        zones: [
          {
            id: 'trend-chart',
            row: 1,
            rowSpan: 2,
            col: 1,
            colSpan: 6,
            kind: 'chart',
            title: '季度拦截覆盖率演进',
            badge: '实测趋势',
            chart: {
              type: 'bar',
              unit: '%',
              categories: ['Q1', 'Q2', 'Q3', 'Q4'],
              series: [
                { name: '自动化覆盖', values: [45, 68, 86, 98] },
                { name: '高危拦截', values: [72, 88, 96, 100] }
              ]
            }
          },
          {
            id: 'rollout-steps',
            row: 1,
            col: 7,
            colSpan: 6,
            kind: 'steps',
            title: '三步演进节奏',
            steps: [
              { label: '01', title: '基线收敛', detail: '统一受控工具边界' },
              { label: '02', title: '租约灰度', detail: '核心仓库先行试点', emphasis: true },
              { label: '03', title: '全面推广', detail: '纳入发布准出红线' }
            ]
          },
          {
            id: 'guard-svg',
            row: 2,
            col: 7,
            colSpan: 6,
            kind: 'svg',
            title: '实时护栏闭环',
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 180"><rect x="16" y="45" width="130" height="80" rx="8" fill="#EEF3F9" stroke="#163A6B" stroke-width="2"/><text x="81" y="92" font-size="16" font-weight="700" text-anchor="middle" fill="#163A6B">意图解析</text><line x1="146" y1="85" x2="196" y2="85" stroke="#163A6B" stroke-width="2"/><rect x="196" y="45" width="130" height="80" rx="8" fill="#FEF2F2" stroke="#C7000B" stroke-width="2"/><text x="261" y="92" font-size="16" font-weight="700" text-anchor="middle" fill="#C7000B">租约校验</text><line x1="326" y1="85" x2="376" y2="85" stroke="#163A6B" stroke-width="2"/><rect x="376" y="45" width="128" height="80" rx="8" fill="#EEF3F9" stroke="#163A6B" stroke-width="2"/><text x="440" y="92" font-size="16" font-weight="700" text-anchor="middle" fill="#163A6B">审计落盘</text></svg>'
          },
          {
            id: 'decision-ask',
            row: 3,
            col: 1,
            colSpan: 12,
            kind: 'callout',
            badge: '决策请求',
            emphasis: true,
            body: '请评审会批准 Q1 租约底座专项预算与试点业务线准入名单。'
          }
        ]
      }
    ]
  };

  // Alias & layout inference check
  const aliasDeck = normalizeDeckSpec({
    title: '别名校验',
    slides: [
      { layout: 'cover', title: '别名校验' },
      { layout: 'dashboard', title: '复合仪表盘验证', zones: [{ row: 1, col: 1, colSpan: 12, kind: 'bullets', title: '要点', bullets: ['**边界**：严格隔离'] }] }
    ]
  });
  assert.equal(aliasDeck.slides[1].layout, 'composite');

  // Overlap and out-of-bounds static blocking audit checks
  const flawedCompositeAudit = auditDeckSpec({
    title: '重叠越界检测',
    slides: [
      { layout: 'cover', title: '重叠越界检测' },
      {
        layout: 'composite',
        title: '网格重叠与越界均应触发阻断级告警',
        zones: [
          { id: 'z1', row: 1, col: 1, colSpan: 8, kind: 'bullets', title: '左区', bullets: ['**一**：内容'] },
          { id: 'z2', row: 1, col: 6, colSpan: 8, kind: 'bullets', title: '右区', bullets: ['**二**：内容'] }
        ]
      }
    ]
  });
  const flawedCodes = new Set(flawedCompositeAudit.warnings.map((w) => w.code));
  assert.ok(flawedCodes.has('COMPOSITE_ZONE_OVERLAP'), JSON.stringify(flawedCompositeAudit.warnings));
  assert.ok(flawedCodes.has('COMPOSITE_GRID_OUT_OF_BOUNDS'), JSON.stringify(flawedCompositeAudit.warnings));
  assert.ok(flawedCompositeAudit.blockingWarningCount >= 2);

  // Full end-to-end governed presentation.build + Playwright check + presentation.patch
  const root = await mkdtemp(join(tmpdir(), 'dda-pptx-p1-composite-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const registry = createToolRegistry({ allowSideEffects: true });
  const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root, mode: 'CONTROLLED' });
  registerPresentationTools(registry, {
    monitor,
    leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] })
  });

  const built = await registry.invoke('presentation.build', {
    path: 'composite-exec.pptx',
    previewHtmlPath: 'composite-exec.html',
    checkLayout: true,
    deck: compositeDeck
  });
  assert.equal(built.ok, true);
  assert.equal(built.slideCount, 3);
  assert.deepEqual(built.layouts, ['cover', 'composite', 'composite']);
  assert.equal(built.layoutAudit.blockingWarningCount, 0, JSON.stringify(built.layoutAudit.warnings));
  assert.notEqual(built.visualCheck.status, 'ISSUES_FOUND', JSON.stringify(built.visualCheck));

  const pptxBytes = await readFile(join(root, 'composite-exec.pptx'));
  const meta = await readPptxMetadata(pptxBytes, { includeSlideText: true });
  assert.equal(meta.slideCount, 3);
  assert.match(meta.excerpts[1], /高危越权拦截率/);
  assert.match(meta.excerpts[1], /三层受控执行底座/);
  assert.match(meta.excerpts[1], /分季度里程碑与主责/);
  assert.match(meta.excerpts[2], /决策请求/);

  const previewHtml = await readFile(join(root, 'composite-exec.html'), 'utf8');
  assert.match(previewHtml, /data-box="composite-kpis"/);
  assert.match(previewHtml, /data-box="composite-arch-layers"/);
  assert.match(previewHtml, /data-box="composite-bp-matrix"/);
  assert.match(previewHtml, /data-box="composite-trend-chart"/);
  assert.match(previewHtml, /data-box="composite-guard-svg"/);

  // Incremental patch on composite slide works in place
  const patched = await registry.invoke('presentation.patch', {
    path: built.path,
    checkLayout: true,
    ops: [{
      op: 'update_slide',
      slideIndex: 2,
      slide: { takeaway: '优先锁定 Q1 6 HC 预算，Q2 推广至全量智能体业务。' }
    }]
  });
  assert.equal(patched.ok, true);
  assert.notEqual(patched.visualCheck.status, 'ISSUES_FOUND', JSON.stringify(patched.visualCheck));
  const patchedHtml = await readFile(join(root, 'composite-exec.html'), 'utf8');
  assert.match(patchedHtml, /优先锁定 Q1 6 HC 预算/);
});

test('huawei-exec renders chapter progress nav, borderless TOC, flow step.text, clean default table, and sharp 3-state architecture', async () => {
  const spec = {
    title: '华为标准汇报特征验证',
    theme: 'huawei-exec',
    classification: '内部公开',
    slides: [
      { layout: 'cover', kicker: '技术评审', title: '受控运行时架构评审', subtitle: '白灰打底 · 碳黑定骨 · 一点华为红', author: '架构组', date: '2026-12' },
      {
        layout: 'agenda',
        kicker: '00 / 目录',
        title: '汇报结构与核心议题',
        items: [
          { number: '01', title: '核心立场', pageRange: 'P3' },
          { number: '02', title: '架构机制', pageRange: 'P4–P5' },
          { number: '03', title: '关键对比', pageRange: 'P6' }
        ]
      },
      {
        layout: 'flow',
        kicker: '01 / 核心立场',
        title: '四步闭环确保所有副作用先授权后执行',
        steps: [
          { title: '只读探索', text: '在工作区边界内并发检索', detail: '附 SHA-256 摘要' },
          { title: '三态裁决', text: '确定性静态规则判定', detail: '耗时 <1ms' },
          { title: '租约执行', text: '一次性 PolicyLease 授权', detail: '乐观锁校验' }
        ]
      },
      {
        layout: 'architecture',
        kicker: '02 / 架构机制',
        title: '三层单向依赖保持安全门控正交独立',
        layers: [
          { title: 'L1 交互面', tone: 'neutral', nodes: [{ id: 'ui', label: '桌面工作台', detail: '审批卡与进度流', status: '已有' }] },
          { title: 'L2 主循环', tone: 'primary', nodes: [{ id: 'loop', label: 'ReAct 主循环', detail: '并发批量只读检索', status: '升级' }] },
          { title: 'L3 门控面', tone: 'accent', nodes: [{ id: 'gate', label: '三态裁决引擎', detail: 'ALLOW/ASK/DENY', status: '新建', emphasis: true }] }
        ],
        edges: [
          { from: 'ui', to: 'loop', label: '指令流' },
          { from: 'loop', to: 'gate', label: '意图校验' }
        ]
      },
      {
        layout: 'table',
        kicker: '03 / 关键对比',
        title: '默认表格采用浅灰全框线并避免冗余强调线',
        columns: ['维度', '旧方案', '新方案'],
        rows: [
          ['判断方式', '概率化小模型裁判', '确定性规则 <1ms'],
          ['审计证据', '文本描述', '退出码与 SHA-256']
        ]
      },
      {
        layout: 'table',
        appendix: true,
        kicker: '附录 1 / 备查',
        title: '附录 1：附录页不渲染章节进度导航',
        columns: ['术语', '说明'],
        rows: [['PolicyLease', '一次性宿主授权租约']]
      }
    ]
  };

  const { deck, buffer, audit } = await buildPresentationBuffer(spec);
  assert.equal(audit.ok, true, JSON.stringify(audit.warnings));
  assert.equal(deck.chapters.length, 3);
  assert.equal(deck.slides[2].activeChapterNumber, '01');
  assert.ok(!deck.slides[5].activeChapterNumber);

  const meta = await readPptxMetadata(buffer, { includeSlideText: true });
  assert.match(meta.excerpts[2], /在工作区边界内并发检索/);
  assert.match(meta.excerpts[2], /附 SHA-256 摘要/);

  const html = renderDeckPreviewHtml(deck);
  assert.match(html, /class="exec-chapter-nav"/);
  assert.match(html, /class="exec-chapter-item active">01 核心立场/);
  assert.match(html, /data-box="agenda-1"[^>]*background:#FFFFFF;border:1px solid var\(--border\);/i);
  assert.match(html, /在工作区边界内并发检索；附 SHA-256 摘要/);
  assert.match(html, /class="data-table clean"/);
  assert.match(html, /background:#F5F5F5;color:#191919;border:1px solid #191919;/i);
  assert.match(html, /border:1px solid #191919;/i);
  assert.match(html, /border:1\.2px solid #191919;/i);
  assert.match(html, /border:1\.6px solid #191919;/i);
  assert.match(html, /data-svg-box="edge-label"[^>]*rx="0"/i);
  // Appendix slide should not include exec-chapter-nav
  const appendixSlice = html.slice(html.indexOf('data-appendix="true"'));
  assert.doesNotMatch(appendixSlice, /class="exec-chapter-nav"/);

  const visual = await checkDeckPreviewLayout(html);
  assert.equal(visual.status, 'PASS', JSON.stringify(visual));
});
