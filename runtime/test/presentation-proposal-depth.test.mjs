import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  isSolutionProposalPrompt,
  resolveRoleWorkflows,
  solutionProposalWorkflow,
  validateWorkflow
} from '../src/role-workflows.mjs';
import { manifests } from '../src/host/session-environment.mjs';
import { listBuiltinSkills } from '../src/skill-tools.mjs';
import { classifyDeepThinkingTask } from '../src/plugins/task-runner.mjs';
import { auditDeckSpec } from '../src/presentation-builder.mjs';
import {
  buildDeckNarrativeDigest,
  createModelContentReviewer,
  parseContentReviewJson,
  planPresentationStoryline,
  reviewPresentationContent
} from '../src/presentation-content-review.mjs';
import { registerPresentationTools } from '../src/presentation-tools.mjs';
import { ToolRegistry } from '../src/tool-registry.mjs';
import { RuntimeSafetyMonitor } from '../src/runtime-safety-monitor.mjs';
import {
  COUNCIL_PRESETS,
  parseChairDecisionPacket,
  resolveCouncilExperts
} from '../src/expert-council.mjs';

test('P0: solution-proposal workflow validates, registers, routes cleanly without false positives, and enables deep thinking', () => {
  assert.doesNotThrow(() => validateWorkflow(solutionProposalWorkflow));
  const builtinManifests = manifests();
  assert.ok(listBuiltinSkills().some((skill) => skill.id === 'solution-proposal' && skill.ref === 'planning-workflows:solution-proposal'));

  for (const positive of [
    '帮我写一份多租户网关改造技术方案PPT',
    '按华为风格输出一套工业物联网售前解决方案胶片',
    '起草一份分布式缓存架构方案汇报',
    'Write a technical proposal deck for migrating our auth layer'
  ]) {
    assert.equal(isSolutionProposalPrompt(positive), true, `Expected proposal match for: ${positive}`);
  }

  for (const negative of [
    '写一个介绍dda的ppt',
    '修复 runtime-safety-monitor.mjs 的 lease bug',
    '请召集专家团会诊这个多租户鉴权方案的安全边界',
    '读取 package.json 的版本号'
  ]) {
    assert.equal(isSolutionProposalPrompt(negative), false, `Unexpected proposal match for: ${negative}`);
  }

  const toolNames = new Set([
    'workspace.read', 'web.search', 'presentation.plan_storyline', 'presentation.build',
    'presentation.content_review', 'user.clarify', 'council.convene'
  ]);
  const resolved = resolveRoleWorkflows({
    manifests: builtinManifests,
    bindings: {},
    prompt: '按华为风格帮我写一份分布式网关治理技术方案PPT',
    toolNames
  });
  assert.deepEqual(resolved.executor?.refs, [
    'planning-workflows:solution-proposal',
    'presentation-workflows:huawei-presentation-style',
    'presentation-workflows:presentation-authoring'
  ]);
  assert.match(resolved.executor.instructions, /presentation\.plan_storyline/);
  assert.match(resolved.executor.instructions, /presentation\.content_review/);
  assert.match(resolved.executor.instructions, /preset:\s*"proposal"/);

  const deep = classifyDeepThinkingTask({
    prompt: '帮我写一份多租户网关改造技术方案PPT',
    workflowInstructions: resolved.executor.instructions
  });
  assert.equal(deep.deepThinking, true);
  assert.equal(deep.reason, 'DEEP_STRATEGIC_PLANNING');
  assert.equal(deep.isPresentation, true);
});

test('P1: planPresentationStoryline catches weak/strawman/hollow storylines and approves rigorous proposal blueprints', () => {
  const weak = planPresentationStoryline({
    title: '平台升级方案',
    proposalType: 'technical',
    coreTension: '需要升级',
    optionsCompared: [
      { name: '传统手工模式', pros: '旧', cons: '慢' },
      { name: 'AI 新方案', pros: '快', cons: '' }
    ],
    slides: [
      { actionTitle: '平台升级方案', layout: 'cover' },
      { actionTitle: '背景介绍', claim: '全面赋能生态共建体系化推进高质量发展', layout: 'bullets' },
      { actionTitle: '总体架构', claim: '全面升级核心抓手全链路闭环深度融合', layout: 'bullets' },
      { actionTitle: '核心功能', claim: '全面提升价值最大化持续优化降本增效', layout: 'bullets' },
      { actionTitle: '实施计划', claim: '全面落地系统性跃升多维协同', layout: 'bullets' },
      { actionTitle: '总结与展望', claim: '谢谢观看', layout: 'bullets' }
    ]
  });
  assert.equal(weak.status, 'NEEDS_STRENGTHENING');
  assert.ok(weak.blockingCount >= 4);
  const weakCodes = new Set(weak.issues.map((i) => i.code));
  assert.ok(weakCodes.has('STORYLINE_EMPTY_TENSION'));
  assert.ok(weakCodes.has('STORYLINE_MISSING_DECISION_ASK'));
  assert.ok(weakCodes.has('STORYLINE_STRAWMAN_OPTIONS'));
  assert.ok(weakCodes.has('STORYLINE_MISSING_NON_GOALS'));
  assert.ok(weakCodes.has('STORYLINE_GENERIC_TITLE'));
  assert.ok(weakCodes.has('STORYLINE_HOLLOW_BUZZWORDS'));

  const strong = planPresentationStoryline({
    title: '多租户网关隔离改造技术方案',
    proposalType: 'technical',
    audience: '架构评审委员会与基础设施负责人',
    decisionAsk: '批准方案 B（控制面统一策略网关 + 渐进旁路灰度）及 Q2 6 人月投入，启动核心支付与订单两条试点链路',
    coreTension: '当前 14 条业务网关各自硬编码鉴权规则，单次越权事故平均止损耗时 47 分钟，且每次新合规要求需 6 个团队同步改码 3 周。',
    optionsCompared: [
      { name: '方案 A：各业务网关插件化改造', pros: '单团队改造独立', cons: '策略版本碎片化、跨网关审计延迟 >15 分钟', selected: false },
      { name: '方案 B：统一策略控制面 + Sidecar 旁路渐进接入', pros: 'P99 鉴权时延 <8ms、策略秒级下发、支持按租户灰度', cons: '需新增控制面 2 人运维成本与 4 周双跑过渡期', selected: true },
      { name: '方案 C：商业 API 网关全量替换', pros: '开箱即用', cons: '年化授权费 480 万且无法适配内部私有 RPC 协议', selected: false }
    ],
    nonGoals: [
      'Q2-Q3 不替换底层 L4 负载均衡与历史非核心离线批处理链路',
      '不自研 WAF 规则引擎，复用现有云安全清洗能力'
    ],
    risks: [
      { risk: '策略引擎异常导致业务误拦截', trigger: '灰度租户 5xx 误拒率 >0.2% 持续 2 分钟', fallback: 'Sidecar 自动降级至本地缓存白名单并 15 秒内切回旧路由' }
    ],
    evidenceLedger: [
      { claim: '现网网关实例数与鉴权重复实现', value: '14 条网关', sourceType: 'verified_repo', sourceRef: 'gateway/src/routes/' },
      { claim: '控制面目标 P99 时延', value: '<8ms', sourceType: 'assumption_calc', sourceRef: '本地缓存命中率 99% * 1.2ms + 1% 回源 25ms' }
    ],
    slides: [
      { kicker: '封面', actionTitle: '多租户网关隔离改造方案', layout: 'cover' },
      { kicker: '00 / 总览', actionTitle: '一页总览：统一策略控制面将止损耗时压至 1 分钟内', claim: '方案 B 兼顾 8ms 时延与秒级撤销', proof: '14 条网关收敛', layout: 'executive-summary' },
      { kicker: '01 / 根因', actionTitle: '鉴权硬编码与策略碎片化是 47 分钟止损延迟的根因', claim: '三类架构债务叠加', proof: '2026 年 3 起故障复盘', layout: 'cards' },
      { kicker: '02 / 选型', actionTitle: '三路径硬对比：方案 B 在时延、改造成本与兼容性上最优', claim: '淘汰方案 A 与方案 C 的约束依据', proof: '时延/费用/迁移对比矩阵', layout: 'comparison', role: 'options' },
      { kicker: '03 / 架构', actionTitle: '五层控制面将策略下发与数据面执行解耦', claim: 'P1-P5 控制面与本地缓存热路径', proof: 'P99 < 8ms', layout: 'architecture' },
      { kicker: '04 / 边界', actionTitle: '明确两条不做清单并预置 0.2% 误拒自动熔断', claim: '控范围、兜底灰度风险', proof: '15 秒回滚演练指标', layout: 'two-column', role: 'non-goals' },
      { kicker: '05 / 路线', actionTitle: 'Q2 支付订单试点、Q3 全量收敛、Q4 退役旧规则', claim: '明确主责团队与验收门禁', proof: '6 人月预算与 RACI', layout: 'roadmap' },
      { kicker: '06 / 拍板', actionTitle: '请求批准方案 B、6 人月预算与双试点授权', claim: '立项决策清单', proof: '通过 vs 延期的风险差', layout: 'summary' }
    ]
  });
  assert.equal(strong.status, 'READY', JSON.stringify(strong.issues));
  assert.equal(strong.blockingCount, 0);
  assert.ok(strong.score >= 85);
  assert.equal(strong.horizontalNarrative.length, 7);
  assert.match(strong.blueprintMarkdown, /\| 页号 \| 章节 \| 观点句标题/);
  assert.match(strong.blueprintMarkdown, /方案 B：统一策略控制面/);
});

test('P2: auditDeckSpec catches hollow buzzwords, cross-slide redundancy, ungrounded numbers, and missing options on proposal decks', () => {
  const repeatedBullets = [
    '统一多租户策略网关收口全部跨服务调用并记录不可篡改审计日志，拦截未授权越权访问',
    '每次工具调用在入口节点完成身份验签与细粒度权限校验，禁止绕过总闸直连底层存储',
    '核心数据链路强制按密级脱敏后再转发给下游处理服务，防止敏感字段泄漏到外部日志'
  ];
  const flawedProposalDeck = {
    title: '智能体网关改造技术方案',
    subtitle: '2026 架构升级与治理落地',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '智能体网关技术方案', subtitle: '面向多租户架构改造' },
      { layout: 'bullets', title: '全面赋能生态共建并推动平台全面升级', bullets: ['全面赋能业务全面提升，打造核心抓手实现全链路闭环', '体系化推进深度融合，助力生态共建与高质量发展', '全面落地多维协同，持续优化实现价值最大化与降本增效'] },
      { layout: 'bullets', title: '现有网关分散导致 45% 运维成本浪费与 120ms 额外时延', bullets: repeatedBullets },
      { layout: 'bullets', title: '统一总闸可将跨租户安全拦截率提升至 99.5% 以上', bullets: repeatedBullets },
      { layout: 'comparison', title: '传统手工时代与智能体新时代能力对比', leftHeading: '传统手工', rightHeading: '新方案', pairs: [{ topic: '效率', left: '慢', right: '提升 80%' }, { topic: '成本', left: '高', right: '节省 1200 万' }] },
      { layout: 'cards', title: '三项核心模块支撑高可用并发调度能力', cards: [{ title: '路由模块', body: '支持 50ms 内完成动态路由分发' }, { title: '鉴权模块', body: '覆盖 99% 核心接口调用校验' }, { title: '监控模块', body: '实现 100% 指标采集告警' }] },
      { layout: 'bullets', title: '分两期在半年内完成网关切换与业务迁移', bullets: ['一期完成基础框架搭建与联调验证', '二期完成全量业务接入与灰度切换'] },
      { layout: 'summary', title: '请批准 800 万预算启动网关改造项目', takeaways: ['投入 800 万预算，预计 ROI 提升 3 倍', '年内实现全量业务迁移上线'] }
    ]
  };

  const audit = auditDeckSpec(flawedProposalDeck);
  const codes = new Set(audit.warnings.map((w) => w.code));
  assert.ok(codes.has('HOLLOW_BUZZWORD_DENSITY'), JSON.stringify(audit.warnings));
  assert.ok(codes.has('CROSS_SLIDE_REDUNDANCY'), JSON.stringify(audit.warnings));
  assert.ok(codes.has('PROPOSAL_MISSING_OPTIONS'), JSON.stringify(audit.warnings));
  assert.ok(codes.has('SP_BP_MISSING_NON_GOALS'), JSON.stringify(audit.warnings));
  assert.ok(codes.has('SP_BP_MISSING_RISK_MITIGATION'), JSON.stringify(audit.warnings));
  assert.ok(codes.has('UNGROUNDED_NUMBER_RISK'), JSON.stringify(audit.warnings));
});

test('P2: presentation.plan_storyline and presentation.content_review tools work end-to-end with text-only critic', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'dda-proposal-tools-'));
  try {
    const monitor = new RuntimeSafetyMonitor({ workspaceRoot: workspace });
    const registry = new ToolRegistry({ allowSideEffects: true });
    const mockProvider = {
      model: 'deepseek-chat',
      async *stream() {
        yield {
          type: 'text-delta',
          text: JSON.stringify({
            status: 'REVISE',
            score: 76,
            dimensions: {
              storyline: 82,
              optionRigor: 65,
              evidenceGrounding: 72,
              tradeoffsAndRisk: 80,
              antiFluff: 85,
              decisionClarity: 74
            },
            summary: '整体骨架完整，但第 3 页方案对比缺少备选路径的量化改造成本。',
            findings: [
              {
                slide: 3,
                severity: 'high',
                category: 'options',
                issue: '仅比较了方案 A 与方案 B 的定性优劣，缺少人月成本与迁移周期量化对比。',
                suggestedPatch: '在 slide 3 补充各方案预计人月、双跑周期与回滚窗口指标。'
              }
            ],
            executivePushbackQA: [
              {
                slide: 3,
                question: '为什么不直接采购商业 API 网关，而要投入研发自建控制面？',
                answer: '商业网关年化授权费 480 万且不支持内部私有 RPC 协议，方案 B 两年 TCO 低 62%。'
              }
            ]
          })
        };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    };
    const contentReviewer = createModelContentReviewer({
      getActiveProvider: () => mockProvider,
      modelConfig: { model: 'deepseek-chat' }
    });
    assert.equal(contentReviewer.checkAvailability().available, true);

    registerPresentationTools(registry, {
      monitor,
      leaseProvider: ({ capability }) => monitor.issueLease({ capabilities: [capability] }),
      contentReviewer
    });

    const planResult = await registry.invoke('presentation.plan_storyline', {
      title: '支付网关改造技术方案',
      proposalType: 'technical',
      audience: 'CTO',
      decisionAsk: '批准方案 B 与 6 人月投入',
      coreTension: '14 条网关分散硬编码鉴权，故障止损耗时 47 分钟且合规改造周期长达 3 周。',
      optionsCompared: [
        { name: '方案 A：插件化分散改造', pros: '独立演进', cons: '策略碎片化且审计滞后 15 分钟', selected: false },
        { name: '方案 B：统一策略控制面 + 旁路灰度', pros: 'P99 < 8ms 且秒级撤销', cons: '需 2 人运维成本与 4 周双跑', selected: true }
      ],
      nonGoals: ['本期不替换底层 L4 负载均衡'],
      risks: [{ risk: '误拦截', trigger: '5xx > 0.2%', fallback: '15 秒自动切回旧路由' }],
      slides: [
        { actionTitle: '支付网关改造技术方案', layout: 'cover' },
        { actionTitle: '一页总览：统一策略控制面将止损压至 1 分钟内', layout: 'executive-summary' },
        { actionTitle: '方案 A vs 方案 B：统一控制面在时延与治理成本上胜出', layout: 'comparison' },
        { actionTitle: '五层控制面将策略与执行解耦', layout: 'architecture' },
        { actionTitle: '明确不做范围并设置 0.2% 误拒熔断预案', layout: 'two-column' },
        { actionTitle: '批准方案 B 与双试点授权', layout: 'summary' }
      ]
    });
    assert.equal(planResult.ok, true);
    assert.equal(planResult.status, 'READY');
    assert.match(planResult.blueprintMarkdown, /支付网关改造技术方案/);

    const buildResult = await registry.invoke('presentation.build', {
      path: 'proposal-test.pptx',
      checkLayout: false,
      deck: {
        title: '支付网关改造技术方案',
        theme: 'huawei-exec',
        slides: [
          { layout: 'cover', title: '支付网关改造方案', subtitle: '多租户统一策略控制面' },
          {
            layout: 'executive-summary',
            title: '一页总览：统一控制面将故障止损压至 1 分钟内',
            verdict: '采用方案 B（统一策略控制面 + Sidecar 旁路灰度），以 6 人月投入收敛 14 条分散网关。',
            pillars: [
              { title: '时延可控', metric: '<8ms', detail: '本地缓存命中率 99% 保障热路径 P99 时延' },
              { title: '秒级止损', metric: '15s', detail: '租户级熔断与一键撤销替代 47 分钟手工排查' },
              { title: '边界清晰', metric: '2 项不做', detail: '不改 L4 负载均衡、不自研 WAF 规则引擎' }
            ],
            decision: '请批准方案 B 立项及 Q2 支付/订单双试点授权'
          },
          {
            layout: 'comparison',
            title: '方案 A 与方案 B 硬对比：统一控制面综合约束最优',
            leftHeading: '方案 A：分散插件',
            rightHeading: '方案 B：统一控制面（推荐）',
            leftTone: 'neutral',
            rightTone: 'accent',
            leftMark: '●',
            rightMark: '▸',
            pairs: [
              { topic: '策略一致性', left: '6 团队各自发布', right: '控制面统一版本秒级同步' },
              { topic: '时延代价', left: '无额外组件', right: 'P99 < 8ms，需 2 人运维' }
            ]
          },
          {
            layout: 'two-column',
            title: '明确不做清单与 0.2% 误拒自动熔断保障平滑灰度',
            left: { heading: '明确不做（Non-Goals）', bullets: ['**L4 负载均衡**：沿用现网集群', '**WAF 引擎**：复用云安全规则'] },
            right: { heading: '风险触发与熔断预案', bullets: ['**误拦截触发**：5xx 误拒率 >0.2% 持续 2 分钟', '**自动降级**：15 秒切回旧路由并保留审计日志'] }
          },
          {
            layout: 'summary',
            title: '请求批准方案 B 与双试点资源投入',
            takeaways: ['批准方案 B 为 2026 统一网关目标架构', '批准 6 人月研发与 Q2 支付/订单双试点授权']
          }
        ]
      }
    });
    assert.equal(buildResult.ok, true);
    assert.equal(buildResult.contentReviewAvailable, true);

    const review = await registry.invoke('presentation.content_review', {
      path: buildResult.path,
      proposalType: 'technical'
    });
    assert.equal(review.ok, true);
    assert.equal(review.mode, 'llm_plus_deterministic');
    assert.equal(review.status, 'REVISE');
    assert.equal(review.score, 76);
    assert.equal(review.dimensions.optionRigor, 65);
    assert.equal(review.findings.length, 1);
    assert.equal(review.findings[0].slide, 3);
    assert.equal(review.executivePushbackQA.length, 1);
    assert.match(review.executivePushbackQA[0].question, /商业 API 网关/);

    // Verify cross-turn embedded .pptx reload in a fresh registry instance
    const freshRegistry = new ToolRegistry({ allowSideEffects: true });
    registerPresentationTools(freshRegistry, { monitor, contentReviewer });
    const reloadedReview = await freshRegistry.invoke('presentation.content_review', {
      path: buildResult.path,
      proposalType: 'technical'
    });
    assert.equal(reloadedReview.ok, true);
    assert.equal(reloadedReview.mode, 'llm_plus_deterministic');
    assert.equal(reloadedReview.score, 76);

    // Verify deterministic-only fallback works even without a model reviewer
    const detOnly = await reviewPresentationContent({
      deck: {
        title: 'Test',
        slides: [{ index: 1, layout: 'bullets', title: '空洞页', bullets: ['全面赋能核心抓手全链路闭环', '全面升级体系化建设深度融合'] }]
      }
    });
    assert.equal(detOnly.mode, 'deterministic_only');
    assert.ok(detOnly.findings.some((f) => f.category === 'fluff'));

    // Verify digest builder and parser helpers directly
    const digest = buildDeckNarrativeDigest({ title: 'Demo', slides: [{ index: 1, layout: 'cover', title: 'Demo' }] });
    assert.match(digest, /Horizontal Title Arc/);
    assert.equal(parseContentReviewJson('not-json'), null);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test('P3: expert-council proposal preset resolves 3 specialists and parses proposal DecisionPacket fields', () => {
  assert.ok(COUNCIL_PRESETS.proposal);
  const resolved = resolveCouncilExperts({ preset: 'proposal' });
  assert.equal(resolved.presetId, 'proposal');
  assert.equal(resolved.experts.length, 3);
  assert.deepEqual(
    resolved.experts.map((e) => e.id),
    ['solution_architect', 'red_team_critic', 'delivery_roi_lead']
  );

  const packet = parseChairDecisionPacket(JSON.stringify({
    outcome: 'RECOMMEND_WITH_CAVEATS',
    confidence: 'HIGH',
    verdict: '推荐方案 B，但需在 Q2 前补齐 0.2% 误拒熔断演练。',
    consensusPoints: ['统一控制面显著缩短跨网关止损时间'],
    disagreements: [],
    risksAndBlindSpots: ['双跑过渡期配置漂移风险'],
    recommendedActions: ['先在支付与订单双链路做 4 周灰度试点'],
    verificationProbes: ['压测本地策略缓存 P99 时延 < 8ms'],
    optionsCompared: [
      { option: '方案 A：分散插件', pros: '改动局部', cons: '策略碎片化', verdict: 'REJECTED' },
      { option: '方案 B：统一控制面', pros: '秒级撤销与一致审计', cons: '需 2 人运维成本', verdict: 'RECOMMENDED' }
    ],
    nonGoals: ['本期不替换底层 L4 负载均衡'],
    hardTradeoffs: ['接受 4 周双跑期增加的 15% CPU 缓冲成本'],
    executivePushbackQA: [
      { question: '若控制面宕机是否会拖垮全站交易？', answer: '数据面 Sidecar 持有本地快照并默认 fail-open/白名单降级，15 秒内切回旧路由。' }
    ]
  }), { topic: '网关改造方案', experts: [{ status: 'SUCCEEDED' }, { status: 'SUCCEEDED' }], succeededCount: 2 });

  assert.equal(packet.outcome, 'RECOMMEND_WITH_CAVEATS');
  assert.equal(packet.optionsCompared.length, 2);
  assert.equal(packet.optionsCompared[1].verdict, 'RECOMMENDED');
  assert.deepEqual(packet.nonGoals, ['本期不替换底层 L4 负载均衡']);
  assert.equal(packet.hardTradeoffs.length, 1);
  assert.equal(packet.executivePushbackQA.length, 1);
});

test('P4: Huawei-style decks omit implementation plan across storyline planner, deck audit, and content review', async () => {
  const storyline = planPresentationStoryline({
    title: '智能体网关架构方案',
    proposalType: 'technical',
    theme: 'huawei-exec',
    audience: '架构评审委员会',
    decisionAsk: '批准方案 B 为统一网关目标架构',
    coreTension: '14 条网关分散硬编码鉴权，事故止损耗时 47 分钟。',
    optionsCompared: [
      { name: '方案 A：分散插件', pros: '局部改动', cons: '策略碎片化', selected: false },
      { name: '方案 B：统一策略控制面', pros: 'P99 < 8ms 且秒级撤销', cons: '需 2 人运维成本', selected: true }
    ],
    nonGoals: ['不替换底层 L4 负载均衡'],
    slides: [
      { actionTitle: '智能体网关架构方案', layout: 'cover' },
      { actionTitle: '一页总览：统一策略控制面将止损压至 1 分钟内', layout: 'executive-summary' },
      { actionTitle: '方案 A 与方案 B 对比：统一控制面综合约束最优', layout: 'comparison' },
      { actionTitle: '五层控制面将策略下发与数据面执行解耦', layout: 'architecture' },
      { kicker: '04 / 实施计划', actionTitle: '分三阶段推进网关改造实施计划与季度排期', layout: 'roadmap' },
      { actionTitle: '明确两条不做清单并批准方案 B 目标架构', layout: 'summary' }
    ]
  });
  assert.ok(
    storyline.issues.some((i) => i.code === 'STORYLINE_HUAWEI_NO_IMPLEMENTATION_PLAN' && i.slide === 5),
    JSON.stringify(storyline.issues)
  );

  const huaweiDeckWithPlan = {
    title: '智能体网关架构方案',
    theme: 'huawei-exec',
    slides: [
      { layout: 'cover', title: '智能体网关架构方案', subtitle: '统一策略控制面' },
      {
        layout: 'bullets',
        kicker: '02 / 实施计划',
        title: '分两阶段完成网关改造实施计划',
        bullets: ['**一期**：完成核心网关接入', '**二期**：完成全量存量切换']
      }
    ]
  };
  const huaweiAudit = auditDeckSpec(huaweiDeckWithPlan);
  assert.ok(
    huaweiAudit.warnings.some((w) => w.code === 'HUAWEI_IMPLEMENTATION_PLAN_OMIT' && w.slide === 2),
    JSON.stringify(huaweiAudit.warnings)
  );

  const nonHuaweiAudit = auditDeckSpec({ ...huaweiDeckWithPlan, theme: 'light-exec' });
  assert.equal(
    nonHuaweiAudit.warnings.some((w) => w.code === 'HUAWEI_IMPLEMENTATION_PLAN_OMIT'),
    false,
    JSON.stringify(nonHuaweiAudit.warnings)
  );

  const review = await reviewPresentationContent({
    deck: {
      title: '智能体网关架构方案',
      themeId: 'huawei-exec',
      slides: [
        { index: 1, layout: 'cover', title: '智能体网关架构方案' },
        { index: 2, layout: 'bullets', kicker: '02 / 实施计划', title: '分阶段网关改造实施计划', bullets: ['一期接入', '二期推广'] }
      ]
    }
  });
  assert.ok(
    review.findings.some((f) => f.category === 'huawei_style' && f.slide === 2),
    JSON.stringify(review.findings)
  );
});
