import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PRESENTATION_LAYOUTS,
  auditDeckSpec,
  buildPresentationBuffer,
  checkDeckPreviewLayout,
  normalizeDeckSpec,
  renderDeckPreviewHtml
} from '../src/presentation-builder.mjs';
import {
  describeSlideDiagramGeometry,
  stripLeadingSequencePrefix
} from '../src/presentation-diagrams.mjs';
import { registerPresentationTools } from '../src/presentation-tools.mjs';
import { createToolRegistry } from '../src/tool-registry.mjs';
import { RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import { readPptxMetadata } from '../src/decision/pptx-metadata.mjs';
import { reviewPresentationContent } from '../src/presentation-content-review.mjs';

const antigravityStyleHuaweiDeck = () => ({
  title: '端云机密推理 2027 年度技术演进与工作规划',
  subtitle: '友商对标取舍 · 四项核心架构升级 · 季度里程碑与附录细则',
  theme: 'huawei-exec',
  classification: '内部公开',
  author: '系统安全与架构组',
  date: '2026-12',
  style: {
    tableStyle: 'clean'
  },
  slides: [
    {
      layout: 'cover',
      kicker: '2027 ARCHITECTURE PLAN',
      title: '端云机密推理架构规划',
      subtitle: '认证签名拆分 | 协议端到端绑定 | 远程证明透明验证 | 主备 99.99%',
      tags: ['端云信任链', '机密计算', '主备高可用']
    },
    {
      layout: 'agenda',
      kicker: '目录',
      title: '主稿聚焦架构决策与年度路线，协议细节下沉附录备查',
      items: [
        { number: '01', title: '友商对标与核心取舍', detail: '对照行业路线，明确吸收、不照搬与痛点驱动项', pageRange: 'P3–P4' },
        { number: '02', title: '目标端到端拓扑架构', detail: '端侧、认证中继、云侧机密区与证明验证层分工', pageRange: 'P5' },
        { number: '03', title: '关键改造深潜与底线', detail: 'AS-IS → TO-BE 拆分与切换红线', pageRange: 'P6' },
        { number: '04', title: '年度排期与附录备查', detail: 'Q1–Q4 工程排期及 2 页接口规范备查', pageRange: 'P7 + 附2页' }
      ],
      notes: '主稿控制在 7 页高密度内容页，底层字段与限流规格下沉附录。'
    },
    {
      layout: 'table',
      kicker: '01 / 友商动态与架构取舍',
      title: '吸收无状态中继与透明证明机制，明确不照搬封闭硬件绑定',
      subtitle: '对标结论：聚焦跨端生态开放性与现有认证中心平滑演进，避免全链路推倒重来',
      colWidths: [1.5, 3.0, 3.0, 2.5],
      columns: ['能力维度', '行业标杆做法', '本方案取舍策略', '关键收益与约束'],
      rows: [
        [
          '认证与签名',
          { title: '双跳解耦签名', bullets: ['认证签发与推理转发独立扩容', '网关不持有长期私钥'] },
          '**吸收借鉴**\n• 拆分认证与无状态签名节点\n• 复用现有 HSM 底座',
          '主备切换 RTO < 30s\n无新增长期私钥暴露'
        ],
        [
          '中继隐私隔离',
          '多方匿名中继剥离客户端 IP 与设备标识，降低单点关联风险',
          { title: '按场景分级启用', bullets: ['高敏感会话强制走双跳中继', '低延迟场景保持直连白名单'] },
          '端云 P95 增幅 <= 18ms\n降低跨租户关联面'
        ],
        [
          '远程证明透明度',
          '公开不可篡改证明日志，支持独立第三方与终端抽检核验',
          '**明确不照搬封闭链**\n• 复用国内合规存证接口\n• 端侧仅校验证书链摘要',
          '避免引入海外节点依赖\n满足等保合规要求'
        ]
      ],
      summary: '**对标判断**：仅保留可落地的无状态签名、分级中继与可验证证明机制，拒绝照搬重资产封闭栈。',
      notes: '讲清为什么借鉴三项、拒绝一项。'
    },
    {
      layout: 'comparison',
      kicker: '01 / 架构演进取舍',
      title: '从耦合网关演进为可验证机密链路，消除单点阻塞与信任盲区',
      subtitle: '对比维度：认证依赖、中继隐私、证明校验与主备切换',
      leftHeading: '现网基线（耦合形态）',
      rightHeading: '2027 目标态（解耦可验证）',
      leftTone: 'neutral',
      rightTone: 'accent',
      leftMark: '●',
      rightMark: '▸',
      pairs: [
        { topic: '认证耦合', left: '认证与推理签名共用集群', right: '无状态签名独立扩容与摘流' },
        { topic: '隐私中继', left: '单跳接入携带设备标识', right: '高敏会话经脱敏中继剥离 IP' },
        { topic: '证明验证', left: '云端自证，终端缺少抽检', right: '公开证明摘要供终端离线校验' },
        { topic: '容灾切换', left: '手工切流需 15 分钟以上', right: '秒级健康探测自动摘流冲刺 99.99%' }
      ],
      notes: '中性演进对比，不用红叉贬低现网历史贡献。'
    },
    {
      layout: 'topology',
      kicker: '02 / 目标端到端拓扑',
      title: '端侧、认证中继与机密计算区三域解耦，证明验证层横贯全链路',
      subtitle: '拓扑说明：粗红框为 2027 新建核心模块，粗蓝框为重点改造模块，灰框沿用现网基线',
      legend: [
        { label: '现网基线', style: 'baseline' },
        { label: '2027 改造模块', style: 'evolution', tone: 'secondary' },
        { label: '2027 新建核心', style: 'emphasis', tone: 'accent' },
        { label: '证明/控制流', style: 'dashed', tone: 'secondary' }
      ],
      stages: [
        {
          id: 'edge_stage',
          badge: '域 1',
          title: '鸿蒙端侧',
          subtitle: '会话加密与本地校验',
          tone: 'neutral',
          nodes: [
            { id: 'client_sdk', label: '端侧推理 SDK', status: '改造', bullets: ['**载荷加密**：HPKE 端到端封包', '**凭证校验**：校验签名与证明摘要'] },
            { id: 'device_tee', label: '设备安全芯片', detail: '提供硬件级设备 attestation 凭据' }
          ]
        },
        {
          id: 'relay_stage',
          badge: '域 2',
          title: '认证签名与中继',
          subtitle: '无状态解耦层',
          tone: 'secondary',
          nodes: [
            { id: 'auth_svc', label: '认证签发中心', detail: '沿用现网用户与设备鉴权' },
            { id: 'blind_sign', label: '无状态盲签网关', status: '新建', emphasis: true, bullets: ['**密钥隔离**：HSM 托管不落盘', '**横向扩容**：支持跨 AZ 秒级摘流'] }
          ]
        },
        {
          id: 'cloud_stage',
          badge: '域 3',
          title: '云侧机密计算区',
          subtitle: 'TEE 硬件隔离域',
          tone: 'accent',
          nodes: [
            { id: 'tee_router', label: '机密计算接入网关', status: '改造', bullets: ['**零明文转发**：仅解密于 TEE 内'] },
            { id: 'llm_enclave', label: '模型推理飞地', status: '新建', emphasis: true, detail: '度量值与签名证书强绑定' }
          ]
        }
      ],
      bottomBar: {
        id: 'proof_layer',
        badge: '④',
        title: '远程证明报告公开与密码学验证层',
        detail: '镜像度量哈希、签名公钥与策略版本统一入库，支持端侧与审计侧独立复核',
        tone: 'secondary',
        nodes: [
          { id: 'log_store', label: '证明存证日志', detail: 'Append-Only' },
          { id: 'policy_ver', label: '基线度量库', detail: 'CI 签名同步' },
          { id: 'audit_api', label: '抽检核验 API', detail: '毫秒级返回' }
        ]
      },
      edges: [
        { from: 'client_sdk', to: 'auth_svc', label: '① 鉴权' },
        { from: 'client_sdk', to: 'blind_sign', label: '② 盲签', tone: 'accent' },
        { from: 'blind_sign', to: 'tee_router', label: '③ 加密转发' },
        { from: 'llm_enclave', to: 'proof_layer', label: '证明上报', style: 'dashed', tone: 'secondary' }
      ],
      notes: '核心拓扑图：清楚展示三域边界与底部横贯验证层。'
    },
    {
      layout: 'composite',
      kicker: '03 / 工作一：认证与签名层',
      title: '拆分认证与无状态签名消除反向同步阻塞，主备切换冲刺 99.99%',
      subtitle: '现网问题：认证与密钥签名耦合且分流反向同步调用，单集群升级波动易阻塞全局推理',
      grid: { rowWeights: [1.55, 2.85] },
      zones: [
        {
          id: 'pain-card',
          row: 1,
          col: 1,
          colSpan: 6,
          kind: 'bullets',
          title: '待解难点',
          badge: 'AS-IS 瓶颈',
          tone: 'neutral',
          bullets: [
            '**耦合阻塞**：认证与签名同进程部署，升级期间全局不可用',
            '**反向同步**：网关反向查库导致尾延迟放大至 120ms+'
          ]
        },
        {
          id: 'sol-card',
          row: 1,
          col: 7,
          colSpan: 6,
          kind: 'bullets',
          title: '改造方案',
          badge: 'TO-BE 解法',
          tone: 'accent',
          emphasis: true,
          bullets: [
            '**无状态拆分**：盲签服务剥离用户状态，只校短期令牌签名',
            '**本地快照**：公钥与吊销列表异步推送，热路径零 DB 依赖'
          ]
        },
        {
          id: 'asis-tobe-topo',
          row: 2,
          col: 1,
          colSpan: 12,
          kind: 'topology',
          title: '认证与签名解耦对照（AS-IS → TO-BE）',
          badge: '核心机制',
          stages: [
            {
              id: 'asis',
              badge: 'AS-IS',
              title: '现网耦合链路',
              tone: 'neutral',
              nodes: [
                { id: 'old_gw', label: '一体化认证签名集群', detail: '同步反查 DB · 单点升级影响全局' }
              ]
            },
            {
              id: 'tobe',
              badge: 'TO-BE',
              title: '2027 解耦目标态',
              tone: 'accent',
              nodes: [
                { id: 'new_auth', label: '认证签发集群', status: '改造', detail: '低频签发短票' },
                { id: 'new_sign', label: '无状态盲签池', status: '新建', emphasis: true, detail: '高频无状态 · 秒级自动摘流' }
              ]
            }
          ],
          edges: [
            { from: 'old_gw', to: 'new_auth', label: '拆分剥离', style: 'dashed', tone: 'secondary' }
          ]
        }
      ],
      takeaway: {
        label: '切换底线',
        text: '灰度双跑期须保证盲签 P99 < 12ms 且吊销生效 < 30s，达标后方可下线旧一体化集群。'
      },
      notes: 'Antigravity 标志性工程深潜页：上双卡（难点+方案）+ 中原生拓扑对照 + 底切换底线。'
    },
    {
      layout: 'roadmap',
      kicker: '04 / 年度实施节奏',
      title: '四季度递进完成拆分验证与全量切换，Q2 末守住双跑验收闸门',
      subtitle: '主责团队与核心里程碑对齐 2027 年度工作规划',
      phases: [
        { label: 'Q1 设计冻结', subtitle: '1–3 月' },
        { label: 'Q2 双跑试点', subtitle: '4–6 月' },
        { label: 'Q3 流量切换', subtitle: '7–9 月' },
        { label: 'Q4 稳定验收', subtitle: '10–12 月' }
      ],
      tracks: [
        {
          name: '认证与盲签拆分',
          owner: '平台安全 · 6 HC',
          tone: 'accent',
          items: [
            { label: '接口与 HSM 契约冻结', start: 1, end: 1 },
            { label: '无状态盲签双跑试点', start: 2, end: 2, milestone: true },
            { label: '全量流量切换与旧集群下线', start: 3, end: 4 }
          ]
        },
        {
          name: '远程证明与度量',
          owner: '机密计算 · 5 HC',
          tone: 'secondary',
          items: [
            { label: '度量基线与日志 schema', start: 1, end: 2 },
            { label: '端侧离线抽检灰度', start: 3, end: 3, milestone: true },
            { label: '合规复核签发', start: 4, end: 4 }
          ]
        }
      ],
      callout: '**年度闸门**：Q2 末盲签 RTO 实测 < 30s 且误拒率 <= 0.1%，达标后开启 Q3 放量。',
      notes: '年度工作规划明确需要 Q1–Q4 工程排期表，不应被误判为多余实施计划。'
    },
    {
      layout: 'table',
      appendix: true,
      kicker: '附录一 / Backup',
      title: '核心服务边界与接口 SLA 规格矩阵',
      subtitle: '供架构评审会与联调排障查表使用',
      colWidths: [1.8, 3.0, 2.2, 2.8],
      columns: ['服务名称', '核心职责与边界', '目标 SLA', '关键限流与降级'],
      rows: [
        ['auth-issuer', '签发短期设备绑定令牌，不参与逐请求加密', '99.95%', '单设备 10 QPS；超限平滑退避'],
        ['blind-signer', 'HSM 无状态盲签，仅校公钥指纹与过期时间', '99.99%', '多 AZ 独立扩容，故障 3s 摘流'],
        ['tee-gateway', '终止 HPKE 密文并校验飞地度量报告', '99.95%', '异常度量直接拒绝，留痕告警']
      ],
      notes: '附录页编号独立为 附录 1 / 2。'
    },
    {
      layout: 'table',
      appendix: true,
      kicker: '附录二 / Backup',
      title: '远程证明报告关键字段与校验口径',
      subtitle: '端侧 SDK 与审计平台共用同一字段标准',
      colWidths: [2.0, 1.4, 3.2, 3.2],
      columns: ['字段名', '类型', '含义说明', '端侧校验规则'],
      rows: [
        ['mr_enclave', 'hex[64]', '飞地镜像度量哈希', '须命中签名基线白名单'],
        ['signer_cert', 'PEM', '当前轮换盲签证书链', '校验有效期与吊销快照'],
        ['policy_ver', 'string', '隐私路由与脱敏策略版本', '不得低于端侧最低安全版本']
      ],
      notes: '附录页编号独立为 附录 2 / 2。'
    }
  ]
});

test('Antigravity-parity Huawei deck (topology + composite diagram + clean multi-line tables + main/appendix numbering + classification + restrained roadmap) builds & passes Playwright', async () => {
  assert.ok(PRESENTATION_LAYOUTS.includes('topology'));
  assert.equal(PRESENTATION_LAYOUTS.length, 23);

  const { deck, buffer, audit } = await buildPresentationBuffer(antigravityStyleHuaweiDeck());
  assert.equal(deck.classification, '内部公开');
  assert.equal(deck.mainSlideCount, 7);
  assert.equal(deck.appendixSlideCount, 2);
  assert.equal(deck.slides[0].pageNumberLabel, '1 / 7');
  assert.equal(deck.slides[6].pageNumberLabel, '7 / 7');
  assert.equal(deck.slides[7].pageNumberLabel, '附录 1 / 2');
  assert.equal(deck.slides[8].pageNumberLabel, '附录 2 / 2');

  // Zero blocking warnings, and annual work plan roadmap must NOT trigger HUAWEI_IMPLEMENTATION_PLAN_OMIT
  const blocking = audit.warnings.filter((w) => w.severity === 'blocking');
  assert.equal(blocking.length, 0, JSON.stringify(blocking));
  assert.equal(audit.warnings.some((w) => w.code === 'HUAWEI_IMPLEMENTATION_PLAN_OMIT'), false, JSON.stringify(audit.warnings));

  // Verify OOXML validity & content extracted
  const meta = await readPptxMetadata(buffer, { includeSlideText: true });
  assert.equal(meta.slideCount, 9);
  assert.match(meta.excerpts[0], /内部公开/);
  assert.match(meta.excerpts[1], /P3–P4/);
  assert.match(meta.excerpts[2], /吸收借鉴/);
  assert.match(meta.excerpts[4], /无状态盲签网关/);
  assert.match(meta.excerpts[4], /远程证明报告公开与密码学验证层/);
  assert.match(meta.excerpts[5], /切换底线/);
  assert.match(meta.excerpts[7], /附录 1 \/ 2/);
  assert.match(meta.excerpts[8], /附录 2 \/ 2/);

  // Verify HTML preview renders clean tables, rich bold/bullets, redline accent lead-in, and appendix attributes
  const html = renderDeckPreviewHtml(deck);
  assert.match(html, /data-table clean/);
  assert.match(html, /data-appendix="true"/);
  assert.match(html, /附录 1 \/ 2/);
  assert.match(html, /附录 2 \/ 2/);
  assert.match(html, /style="color:var\(--accent\);">切换底线：<\/strong>/);
  assert.match(html, /style="color:var\(--accent\);">对标判断<\/strong>：/);
  assert.match(html, /topo-stage/);

  const check = await checkDeckPreviewLayout(html);
  if (check.status !== 'UNAVAILABLE') {
    assert.equal(check.status, 'PASS', JSON.stringify(check));
    assert.equal(check.checkedSlides, 9);
    assert.deepEqual(check.overflows, []);
    assert.deepEqual(check.overlaps, []);
    assert.deepEqual(check.outOfBounds, []);
    assert.deepEqual(check.edgeLabelIssues, []);
  }
});

test('topology and composite embedded diagram zones support inspect geometry summary and surgical patch_diagram', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dda-topo-patch-'));
  try {
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: root });
    const leaseProvider = ({ capability }) => monitor.issueLease({ capabilities: [capability] });
    const registry = createToolRegistry({ allowSideEffects: true });
    registerPresentationTools(registry, { monitor, leaseProvider });

    const built = await registry.invoke('presentation.build', {
      path: 'topo-test.pptx',
      checkLayout: false,
      deck: antigravityStyleHuaweiDeck()
    });
    assert.equal(built.ok, true);

    const outline = await registry.invoke('presentation.inspect', { path: built.path });
    assert.match(outline.outline[4].diagramHint, /3 stages/);
    assert.match(outline.outline[5].diagramHint, /asis-tobe-topo:topology/);

    const norm = normalizeDeckSpec(antigravityStyleHuaweiDeck());
    const topoGeom = describeSlideDiagramGeometry(norm.slides[4]);
    assert.equal(topoGeom.layout, 'topology');
    assert.equal(topoGeom.stages.length, 3);
    assert.equal(topoGeom.bottomBar.id, 'proof_layer');

    const compGeom = describeSlideDiagramGeometry(norm.slides[5]);
    assert.equal(compGeom.layout, 'composite');
    assert.equal(compGeom.zones[0].zoneId, 'asis-tobe-topo');
    assert.equal(compGeom.zones[0].layout, 'topology');

    // Patch both standalone topology slide (5) and embedded composite topology zone (6)
    const patched = await registry.invoke('presentation.patch', {
      path: built.path,
      checkLayout: false,
      ops: [
        {
          op: 'patch_diagram',
          slideIndex: 5,
          diagramPatch: {
            updateNodes: [{ id: 'blind_sign', label: '多活盲签网关' }],
            addNodes: [{ id: 'kms_hsm', label: 'HSM 密码机', stageId: 'relay_stage', detail: 'FIPS 140-3' }],
            addEdges: [{ from: 'blind_sign', to: 'kms_hsm', label: '签名调用' }]
          }
        },
        {
          op: 'patch_diagram',
          slideIndex: 6,
          diagramPatch: {
            zoneId: 'asis-tobe-topo',
            updateNodes: [{ id: 'new_sign', label: '多活无状态盲签池' }]
          }
        }
      ]
    });
    assert.equal(patched.ok, true);

    const inspected = await registry.invoke('presentation.inspect', {
      path: patched.path,
      slides: [5, 6],
      renderImages: false
    });
    assert.ok(inspected.inspectedSlides[0].diagramSummary.stages[1].nodes.some((n) => n.label === '多活盲签网关'));
    assert.ok(inspected.inspectedSlides[0].diagramSummary.stages[1].nodes.some((n) => n.id === 'kms_hsm'));
    assert.ok(inspected.inspectedSlides[1].diagramSummary.zones[0].stages[1].nodes.some((n) => n.label === '多活无状态盲签池'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('sequence prefix deduplication, expanded colloquialism audit, section divider lint, and appendix streak exclusion work cleanly', async () => {
  // 1. Multi-prefix stripping fixes live "1. 1. ..." duplicate numbering bug
  assert.equal(stripLeadingSequencePrefix('1. 1. 拉取对方名片'), '拉取对方名片');
  assert.equal(stripLeadingSequencePrefix('Step 2: ② 双向验签'), '双向验签');
  assert.equal(stripLeadingSequencePrefix('步骤 3： 3. 写入审计'), '写入审计');

  // 2. Expanded colloquialisms caught on executive themes
  const slangAudit = auditDeckSpec({
    title: '安全汇报',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '安全汇报' },
      { layout: 'bullets', title: '黑客具体怎么动手利用跨应用调用链', bullets: ['**大白话含义**：防止正常动作拼坏事和写脏记忆'] }
    ]
  });
  assert.ok(slangAudit.warnings.some((w) => w.code === 'EXECUTIVE_TONE_COLLOQUIAL'));

  // 3. EXCESSIVE_SECTION_DIVIDERS warns when section dividers dominate main deck, while 3 appendix tables do NOT trigger REPETITIVE_LAYOUT
  const sectionHeavyAudit = auditDeckSpec({
    title: '2027 架构评审',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '2027 架构评审' },
      { layout: 'section', number: '01', title: '背景' },
      { layout: 'bullets', title: '业务现状存在三大核心延迟瓶颈', bullets: ['**时延**：120ms', '**抖动**：5%'] },
      { layout: 'section', number: '02', title: '架构' },
      { layout: 'bullets', title: '控制面解耦可将延迟压降至 20ms', bullets: ['**快照**：本地读', '**隔离**：分域'] },
      { layout: 'section', number: '03', title: '附录' },
      { layout: 'table', appendix: true, kicker: '附录一', title: '表一', columns: ['项', '值'], rows: [['A', '1']] },
      { layout: 'table', appendix: true, kicker: '附录二', title: '表二', columns: ['项', '值'], rows: [['B', '2']] },
      { layout: 'table', appendix: true, kicker: '附录三', title: '表三', columns: ['项', '值'], rows: [['C', '3']] }
    ]
  });
  assert.ok(sectionHeavyAudit.warnings.some((w) => w.code === 'EXCESSIVE_SECTION_DIVIDERS'));
  assert.equal(sectionHeavyAudit.warnings.some((w) => w.code === 'REPETITIVE_LAYOUT'), false);

  // 4. Content review also exempts explicit annual work plan decks while tagging appendix slides
  const review = await reviewPresentationContent({
    deck: normalizeDeckSpec(antigravityStyleHuaweiDeck())
  });
  assert.equal(review.findings.some((f) => f.category === 'huawei_style'), false, JSON.stringify(review.findings));
});
