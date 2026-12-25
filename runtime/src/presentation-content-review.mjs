// Structured Storyline Blueprint planner/linter (Stage 1) and Executive/Red-Team
// Content Critic (Stage 2) for solution & planning presentations.
// Works across ALL text-only and multimodal models without requiring a vision model.

export const PROPOSAL_TYPES = Object.freeze([
  'technical',
  'sp-bp',
  'client-solution',
  'review-plan',
  'general'
]);

export const EVIDENCE_SOURCE_TYPES = Object.freeze([
  'verified_repo',
  'verified_web',
  'assumption_calc',
  'tbd_calibrate'
]);

const HUAWEI_THEME_IDS = new Set(['huawei-exec', 'huawei-cloud', 'huawei-keynote']);
const IMPLEMENTATION_PLAN_SLIDE_RE = /(?:实施计划|实施路线|落地计划|推进计划|实施排期|落地排期|分阶段实施|项目排期|implementation\s+plan|rollout\s+(?:plan|schedule))/iu;
const ANNUAL_WORK_PLAN_EXEMPT_RE = /(?:年度(?:技术演进与)?工作(?:规划|计划)|年度总结|年终复盘|明年(?:工作)?(?:规划|计划)|工作排期|annual\s+(?:work\s+)?plan)/iu;

const STRUCTURED_VISUAL_LAYOUTS = new Set([
  'executive-summary',
  'architecture',
  'topology',
  'flowchart',
  'sequence',
  'diagram',
  'chart',
  'roadmap',
  'matrix',
  'comparison',
  'composite'
]);

export const STORYLINE_GENERIC_TITLE_RE = /^(?:(?:第[一二三四五六七八九十\d]+[章部分节]\s*[:：\-·]?\s*)?(?:背景(?:介绍|与现状|分析)?|项目背景|现状(?:分析|介绍|概述|盘点)?|总体架构|系统架构|技术架构|架构设计|核心架构|核心功能|功能介绍|核心能力|核心机制|核心特性|实施计划|实施方案|实施路线|落地计划|推进计划|项目计划|风险分析|风险与应对|风险与挑战|挑战与机遇|问题与挑战|痛点分析|需求分析|总结(?:与展望)?|结论与建议|后续计划|下一步计划|参考资料|数据来源|附录|background|overview|architecture|implementation\s+plan|roadmap|risks?(?:\s+and\s+mitigations?)?|summary|conclusion|next\s+steps?))$/iu;

export const STORYLINE_COLLOQUIAL_RE = /(?:怎么防|怎么堵死|怎么验真|怎么管|怎么做|怎么打|怎么查|怎么搞|不让.*干|干掉|搞定|兜不住|拦不住|一锅端|拍脑袋|甩锅|扯皮|画大饼|玩转|吊打|秒杀|真香|踩坑|填坑|抄作业|硬核|给力|拉满|闭眼冲|大白话|黑客(?:具体)?怎么动手|拼坏事|脏记忆|凑合|弄一下)/u;

export const HOLLOW_BUZZWORD_PATTERNS = Object.freeze([
  /全面赋能|深度赋能|数智赋能|科技赋能|持续赋能|全方位赋能/gu,
  /核心抓手|重要抓手|关键抓手|有力抓手/gu,
  /全链路闭环|生态闭环|价值闭环|管理闭环|全面闭环/gu,
  /全面升级|全面提升|全方位升级|跨越式提升|质的飞跃/gu,
  /体系化建设|体系化推进|系统性跃升|多维协同|深度融合/gu,
  /高质量发展|价值最大化|生态共建|全面落地|持续优化|提质增效|降本增效/gu
]);

const CONCRETE_MECHANISM_OR_METRIC_RE = /(?:\d+(?:\.\d+)?\s*(?:%|ms|s|秒|分钟|小时|天|周|月|年|万|千万|亿|倍|x|HC|人|项|条|个|级|MB|GB|QPS|TPS)|[<>≤≥]=?\s*\d+|P\d{2}|SLA|SLO|RPO|RTO|ROI|TCO|RBAC|ABAC|OAuth|mTLS|TEE|KMS|API|SDK|JSON|SQL|RPC|MCP|L[0-4]|S[0-4]|P[1-5]|[a-z0-9_-]+\.[a-z]{2,4})/iu;

const STRAWMAN_LEGACY_RE = /(?:传统|现状|旧|原有|手工|人工|触控|上一代|静态|单点|旧时代|legacy|as-is|before|manual|old|status\s+quo)/iu;
const STRAWMAN_NEW_RE = /(?:新方案|目标方案|本方案|智能体|新一代|AI|自动化|升级后|proposed|target|to-be|new|agentic)/iu;
const GENUINE_OPTION_NAME_RE = /(?:方案\s*[A-D1-4一二三四]|路线\s*[A-D1-4一二三四]|路径\s*[A-D1-4一二三四]|模式\s*[A-D1-4一二三四]|选项\s*[A-D1-4一二三四]|option\s*[A-D1-4]|approach\s*[A-D1-4]|自研|外采|开源|商业|渐进|重构|旁路|内嵌|网关|代理|云端|端侧|混合|集中式|分布式)/iu;

const clip = (value, maxChars) => {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim();
  if (!text) return '';
  return text.length > maxChars ? `${text.slice(0, Math.max(0, maxChars - 1))}…` : text;
};

export function findHollowBuzzwords(text) {
  const source = String(text ?? '');
  if (!source.trim()) return [];
  const hits = [];
  for (const re of HOLLOW_BUZZWORD_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(source)) !== null) {
      hits.push(m[0]);
      if (hits.length >= 24) return hits;
    }
  }
  return hits;
}

export function hasConcreteAnchor(text) {
  return CONCRETE_MECHANISM_OR_METRIC_RE.test(String(text ?? ''));
}

const bigramsOf = (text) => {
  const cleaned = String(text ?? '')
    .toLowerCase()
    .replace(/\*\*/gu, '')
    .replace(/[\s，。；：、！？,.!?;:()（）\[\]【】"'“”‘’\-—_/\\|]+/gu, '');
  const set = new Set();
  if (cleaned.length < 2) return set;
  for (let i = 0; i < cleaned.length - 1; i += 1) {
    set.add(cleaned.slice(i, i + 2));
  }
  return set;
};

export function jaccardBigrams(a, b) {
  const setA = a instanceof Set ? a : bigramsOf(a);
  const setB = b instanceof Set ? b : bigramsOf(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const token of setA) {
    if (setB.has(token)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

const ARCHETYPE_RECOMMENDED_SPINES = Object.freeze({
  technical: [
    'Executive Summary（核心结论 + 3–4 支柱 + 拍板诉求）',
    '业务痛点、硬约束与不做代价',
    '现状根因拆解（而非现象罗列）',
    '候选方案 A/B/C 硬对比与选型结论（comparison / table）',
    '目标架构与核心热路径机制（architecture / sequence / flowchart）',
    '迁移灰度、兼容性/性能代价与风险熔断（two-column / matrix）',
    '验收标准、核心指标与关键拍板（metrics / summary，华为风格不含实施计划）'
  ],
  'sp-bp': [
    'Executive Summary（战略定调 + 3–4 支柱 + 拍板项）',
    '破局判断、不做代价与外部标杆对标',
    '路线抉择（候选路径对比）与 3 年目标架构',
    '现状基线与根因依赖排序（成绩与短板同屏）',
    '核心交付、RACI 与护栏指标（metrics / table，华为风格不含实施计划）',
    '预算与 HC 账本、Non-Goals、风险熔断与拍板清单'
  ],
  'client-solution': [
    'Executive Summary（客户价值主张 + 关键收益 + 试点建议）',
    '客户业务痛点与机会成本量化',
    '端到端解决方案架构与差异化壁垒',
    '方案路径对比与 ROI / TCO 测算口径',
    '同业标杆案例、交付 SLA 与风险兜底',
    'PoC 试点范围、价值闭环与合作拍板'
  ],
  'review-plan': [
    'Executive Summary（年度总览 + 结转与新押注）',
    '今年已闭环交付盘点（项目证据 + 量化结果）',
    '今年未完成与根因复盘（明确续建/缩容/砍掉）',
    '行业趋势与外部对标（映射到明年动作）',
    '明年双轨重点（[存量续建] + [趋势新增] + RACI + Non-Goals，华为风格不含实施计划）'
  ],
  general: [
    'Executive Summary / 核心结论',
    '核心矛盾与关键证据',
    '机制/方案拆解与图示',
    '取舍边界与行动建议'
  ]
});

export function planPresentationStoryline(rawPlan = {}) {
  const input = rawPlan && typeof rawPlan === 'object' && !Array.isArray(rawPlan) ? rawPlan : {};
  const title = clip(input.title, 180) || '未命名方案演示文稿';
  const rawType = String(input.proposalType ?? 'technical').trim().toLowerCase();
  const proposalType = PROPOSAL_TYPES.includes(rawType) ? rawType : 'technical';
  const theme = clip(input.theme, 48).toLowerCase();
  const isHuaweiStyle = !theme || HUAWEI_THEME_IDS.has(theme) || /^(?:huawei|华为|鸿蒙)/iu.test(theme);
  const exemptHuaweiImplPlan = Boolean(input.allowImplementationPlan) || ANNUAL_WORK_PLAN_EXEMPT_RE.test(title);
  const audience = clip(input.audience, 160);
  const decisionAsk = clip(input.decisionAsk, 260);
  const coreTension = clip(input.coreTension, 320);

  const optionsCompared = Array.isArray(input.optionsCompared)
    ? input.optionsCompared
        .filter((o) => o && typeof o === 'object')
        .slice(0, 6)
        .map((o, idx) => ({
          name: clip(o.name ?? o.option ?? o.title, 100) || `备选方案 ${idx + 1}`,
          summary: clip(o.summary ?? o.detail ?? o.description, 220),
          pros: clip(o.pros ?? o.advantage, 200),
          cons: clip(o.cons ?? o.cost ?? o.disadvantage, 200),
          selected: Boolean(o.selected)
        }))
    : [];

  const nonGoals = Array.isArray(input.nonGoals)
    ? input.nonGoals.map((item) => clip(item, 180)).filter(Boolean).slice(0, 8)
    : [];

  const risks = Array.isArray(input.risks)
    ? input.risks
        .filter((r) => r && typeof r === 'object')
        .slice(0, 8)
        .map((r) => ({
          risk: clip(r.risk ?? r.title ?? r.issue, 160),
          trigger: clip(r.trigger ?? r.threshold, 160),
          fallback: clip(r.fallback ?? r.mitigation ?? r.circuitBreaker, 200)
        }))
        .filter((r) => r.risk)
    : [];

  const evidenceLedger = Array.isArray(input.evidenceLedger)
    ? input.evidenceLedger
        .filter((e) => e && typeof e === 'object')
        .slice(0, 16)
        .map((e) => {
          const st = String(e.sourceType ?? 'tbd_calibrate').trim().toLowerCase();
          return {
            claim: clip(e.claim ?? e.metric ?? e.label, 160),
            value: clip(e.value, 80),
            sourceType: EVIDENCE_SOURCE_TYPES.includes(st) ? st : 'tbd_calibrate',
            sourceRef: clip(e.sourceRef ?? e.ref ?? e.formula ?? e.source, 200)
          };
        })
        .filter((e) => e.claim || e.value)
    : [];

  const slides = Array.isArray(input.slides)
    ? input.slides
        .filter((s) => s && typeof s === 'object')
        .slice(0, 40)
        .map((s, idx) => ({
          slide: idx + 1,
          kicker: clip(s.kicker ?? s.chapter ?? s.section, 48),
          actionTitle: clip(s.actionTitle ?? s.title, 160),
          claim: clip(s.claim ?? s.summary ?? s.argument, 240),
          proof: clip(s.proof ?? s.evidence ?? s.data, 200),
          layout: clip(s.layout, 32).toLowerCase() || 'bullets',
          role: clip(s.role, 32).toLowerCase()
        }))
        .filter((s) => s.actionTitle)
    : [];

  const issues = [];
  const addIssue = (severity, code, message, slide = 0) => {
    issues.push({
      severity,
      ...(slide > 0 ? { slide } : {}),
      code,
      message
    });
  };

  const isSubstantiveProposal = proposalType !== 'general' && slides.length >= 6;
  const isLongProposal = proposalType !== 'general' && slides.length >= 8;

  if (!coreTension || coreTension.length < 12) {
    addIssue(
      isSubstantiveProposal ? 'blocking' : 'advisory',
      'STORYLINE_EMPTY_TENSION',
      'coreTension 缺失或过于笼统；请用 1–2 句话点明「本质矛盾与不做的硬代价」，避免写成泛泛背景。'
    );
  }
  if (isSubstantiveProposal && !decisionAsk) {
    addIssue(
      'blocking',
      'STORYLINE_MISSING_DECISION_ASK',
      '方案大纲缺少明确的 decisionAsk（希望听众/决策者拍板什么：批准路线、投入预算/HC、授权试点还是确认边界）。'
    );
  }
  if (!audience) {
    addIssue('advisory', 'STORYLINE_MISSING_AUDIENCE', '建议明确 audience（如 CTO / 评审委员会 / 业务一号位 / 客户技术决策人），以便校准论据深度与术语口径。');
  }

  // Options rigor check
  const requiresOptions = ['technical', 'sp-bp', 'client-solution'].includes(proposalType) && slides.length >= 6;
  const hasOptionSlide = slides.some((s) =>
    s.layout === 'comparison'
    || s.role === 'options'
    || /(?:方案对比|路线对比|路径对比|选型|备选|option|alternative|方案[A-C1-3]|路线[A-C1-3])/iu.test(`${s.actionTitle} ${s.claim}`)
  );
  if (requiresOptions && optionsCompared.length < 2) {
    addIssue(
      'blocking',
      'STORYLINE_MISSING_OPTIONS',
      `方案类型 "${proposalType}"（${slides.length} 页）至少需要对比 2 个真实候选方案（optionsCompared），阐明各方案硬代价及淘汰原因。`
    );
  } else if (requiresOptions && optionsCompared.length >= 2) {
    const names = optionsCompared.map((o) => o.name);
    const looksLikeOnlyOldVsNew = optionsCompared.length === 2
      && ((STRAWMAN_LEGACY_RE.test(names[0]) && STRAWMAN_NEW_RE.test(names[1]))
        || (STRAWMAN_LEGACY_RE.test(names[1]) && STRAWMAN_NEW_RE.test(names[0])))
      && !names.some((n) => GENUINE_OPTION_NAME_RE.test(n));
    if (looksLikeOnlyOldVsNew) {
      addIssue(
        'blocking',
        'STORYLINE_STRAWMAN_OPTIONS',
        `optionsCompared 仅对比了「${names[0]} vs ${names[1]}」这类新旧稻草人对比；请补充至少 2 个真实可行的候选技术/业务路线（如渐进旁路 vs 平台重构 vs 商业外采）及其约束取舍。`
      );
    }
    const missingCons = optionsCompared.filter((o) => !o.cons || o.cons.length < 6);
    if (missingCons.length > 0) {
      addIssue(
        'advisory',
        'STORYLINE_OPTION_MISSING_COST',
        `备选方案「${missingCons[0].name}」缺少 cons（硬约束/实施代价）；连推荐方案也必须诚实写清代价。`
      );
    }
    if (!hasOptionSlide) {
      addIssue(
        'advisory',
        'STORYLINE_OPTIONS_UNMAPPED_TO_SLIDE',
        '已在 optionsCompared 列出备选路径，但 slides[] 中未安排明确的选型对比页（建议用 comparison 或 table 承载）。'
      );
    }
  }

  // Non-Goals check
  const hasNonGoalSlide = slides.some((s) =>
    s.role === 'non-goals' || s.role === 'tradeoffs'
    || /(?:明确不做|不做清单|边界|取舍|代价|non-?goal|trade-?off)/iu.test(`${s.actionTitle} ${s.claim}`)
  );
  if (isSubstantiveProposal && nonGoals.length === 0) {
    addIssue(
      'blocking',
      'STORYLINE_MISSING_NON_GOALS',
      '缺少 explicit nonGoals（"明确不做"清单）；高可信度方案必须声明边界，防止范围失控。'
    );
  } else if (isSubstantiveProposal && !hasNonGoalSlide) {
    addIssue('advisory', 'STORYLINE_NON_GOALS_UNMAPPED', '已填写 nonGoals，但大纲页序中尚未安排「边界与取舍/代价」承载页。');
  }

  // Risk + circuit breaker check
  if (isLongProposal && risks.length === 0) {
    addIssue(
      'blocking',
      'STORYLINE_MISSING_RISK_FALLBACK',
      '8 页以上方案大纲缺少 risks[]（风险 + 触发阈值 + 熔断/降级预案）。'
    );
  } else {
    const incompleteRisk = risks.find((r) => !r.trigger || !r.fallback);
    if (incompleteRisk) {
      addIssue(
        'advisory',
        'STORYLINE_RISK_INCOMPLETE',
        `风险「${incompleteRisk.risk}」缺少具体的 trigger（触发阈值）或 fallback（熔断/回滚预案），不要写空泛的"加强协同"。`
      );
    }
  }

  // Executive Summary check
  if (isLongProposal) {
    const hasEarlyExecSummary = slides.slice(0, 4).some((s) =>
      s.layout === 'executive-summary'
      || /(?:一页总览|执行摘要|核心结论|总览|executive\s+summary)/iu.test(`${s.kicker} ${s.actionTitle}`)
    );
    if (!hasEarlyExecSummary) {
      addIssue(
        'advisory',
        'STORYLINE_MISSING_EXEC_SUMMARY',
        '建议在前 4 页内设置一页 layout="executive-summary"（核心结论 + 3–4 支柱 + 拍板条），让决策者 30 秒看懂全局。'
      );
    }
  }

  // Visual diversity check
  const visualCount = slides.filter((s) => STRUCTURED_VISUAL_LAYOUTS.has(s.layout)).length;
  if (slides.length >= 6 && visualCount < 2) {
    addIssue(
      'advisory',
      'STORYLINE_LOW_VISUAL_MIX',
      `当前 ${slides.length} 页大纲仅规划了 ${visualCount} 页可视化/结构化版式；建议至少包含 2 页以上 architecture / flowchart / sequence / roadmap / matrix / comparison / chart。`
    );
  }

  // Evidence grounding check
  const ungroundedEvidence = evidenceLedger.filter((e) =>
    (e.sourceType === 'verified_repo' || e.sourceType === 'verified_web' || e.sourceType === 'assumption_calc')
    && !e.sourceRef
  );
  if (ungroundedEvidence.length > 0) {
    addIssue(
      'advisory',
      'STORYLINE_UNGROUNDED_EVIDENCE',
      `evidenceLedger 中有 ${ungroundedEvidence.length} 条数据缺少 sourceRef（代码路径、出处 URL/年份或测算公式）；若为暂估请标为 tbd_calibrate。`
    );
  }

  // Slide-by-slide horizontal storyline lint
  let hollowSlideCount = 0;
  for (let i = 0; i < slides.length; i += 1) {
    const s = slides[i];
    const isStructuralChrome = ['cover', 'section', 'agenda', 'sources'].includes(s.layout);
    if (!isStructuralChrome) {
      if (STORYLINE_GENERIC_TITLE_RE.test(s.actionTitle)) {
        addIssue(
          'blocking',
          'STORYLINE_GENERIC_TITLE',
          `第 ${s.slide} 页标题「${s.actionTitle}」仍是裸主题标签，请改写为结论先行的观点句（Action Title）。`,
          s.slide
        );
      }
      const slang = STORYLINE_COLLOQUIAL_RE.exec(s.actionTitle);
      if (slang) {
        addIssue(
          'advisory',
          'STORYLINE_COLLOQUIAL_TITLE',
          `第 ${s.slide} 页标题含口语化表达「${slang[0]}」，正式方案汇报请改为克制的分析/工程表述。`,
          s.slide
        );
      }
      const combined = `${s.actionTitle} ${s.claim} ${s.proof}`;
      const buzz = findHollowBuzzwords(combined);
      if (buzz.length >= 2 && !hasConcreteAnchor(combined)) {
        hollowSlideCount += 1;
        addIssue(
          'advisory',
          'STORYLINE_HOLLOW_BUZZWORDS',
          `第 ${s.slide} 页含空洞口号词（${[...new Set(buzz)].slice(0, 3).join('、')}）且缺乏具体机制或量化锚点，请替换为可验证机制/数据。`,
          s.slide
        );
      }
      if (isHuaweiStyle && !exemptHuaweiImplPlan && (IMPLEMENTATION_PLAN_SLIDE_RE.test(`${s.kicker} ${s.actionTitle}`) || (theme && HUAWEI_THEME_IDS.has(theme) && s.layout === 'roadmap'))) {
        addIssue(
          'advisory',
          'STORYLINE_HUAWEI_NO_IMPLEMENTATION_PLAN',
          `第 ${s.slide} 页规划了实施计划/排期内容（${s.actionTitle}）；华为风格胶片不需要实施计划，建议删去或聚焦架构机制、价值与取舍。`,
          s.slide
        );
      }
      if (i > 0 && !['cover', 'section', 'agenda', 'sources'].includes(slides[i - 1].layout)) {
        const sim = jaccardBigrams(s.actionTitle, slides[i - 1].actionTitle);
        if (sim >= 0.62) {
          addIssue(
            'advisory',
            'STORYLINE_TITLE_ARC_REPETITION',
            `第 ${s.slide} 页与第 ${slides[i - 1].slide} 页标题高度重复，水平叙事未向前推进，请合并或明确递进关系。`,
            s.slide
          );
        }
      }
    }
  }
  if (hollowSlideCount >= 3) {
    addIssue(
      'blocking',
      'STORYLINE_HOLLOW_BUZZWORDS',
      `整套大纲有 ${hollowSlideCount} 页堆砌空洞套话且无机制/数据锚点，必须先落地具体方案细节再编译胶片。`
    );
  }

  const blockingCount = issues.filter((i) => i.severity === 'blocking').length;
  const advisoryCount = issues.length - blockingCount;
  const score = Math.max(0, Math.min(100, 100 - blockingCount * 16 - advisoryCount * 5));
  const status = blockingCount > 0 ? 'NEEDS_STRENGTHENING' : 'READY';

  const horizontalNarrative = slides
    .filter((s) => !['cover', 'agenda', 'sources'].includes(s.layout))
    .map((s) => `P${s.slide}${s.kicker ? ` [${s.kicker}]` : ''}: ${s.actionTitle}`);

  const tableRows = slides.map((s) =>
    `| ${s.slide} | ${s.kicker || '—'} | ${s.actionTitle.replace(/\|/gu, '/')} | ${(s.proof || s.claim || '—').replace(/\|/gu, '/')} | \`${s.layout}\` |`
  );
  const blueprintLines = [
    `### 方案大纲骨架：${title}（类型：${proposalType}）`,
    audience ? `- **听众对象**：${audience}` : '',
    coreTension ? `- **核心矛盾**：${coreTension}` : '',
    decisionAsk ? `- **拍板诉求**：${decisionAsk}` : '',
    optionsCompared.length > 0
      ? `- **备选路径对比**：${optionsCompared.map((o) => `${o.selected ? '★ ' : ''}${o.name}（优：${o.pros || '—'}；代价：${o.cons || '—'}）`).join(' | ')}`
      : '',
    nonGoals.length > 0 ? `- **明确不做（Non-Goals）**：${nonGoals.join('；')}` : '',
    '',
    '| 页号 | 章节 | 观点句标题（Action Title） | 核心论据/数据 | 拟用版式 |',
    '|---:|---|---|---|---|',
    ...tableRows
  ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

  return {
    status,
    score,
    proposalType,
    recommendedSpine: ARCHETYPE_RECOMMENDED_SPINES[proposalType] || ARCHETYPE_RECOMMENDED_SPINES.general,
    blockingCount,
    advisoryCount,
    issues,
    horizontalNarrative,
    blueprintMarkdown: blueprintLines.join('\n'),
    normalizedPlan: {
      title,
      proposalType,
      audience,
      decisionAsk,
      coreTension,
      optionsCompared,
      nonGoals,
      risks,
      evidenceLedger,
      slideCount: slides.length
    }
  };
}

const slideContentText = (slide) => [
  slide.title,
  slide.subtitle,
  slide.kicker,
  slide.verdict,
  slide.decision,
  slide.lead,
  slide.body,
  slide.takeaway,
  slide.summary,
  slide.cta,
  typeof slide.callout === 'string' ? slide.callout : [slide.callout?.title, slide.callout?.body].filter(Boolean).join(' '),
  slide.left?.heading,
  slide.left?.body,
  ...(slide.left?.bullets || []),
  slide.right?.heading,
  slide.right?.body,
  ...(slide.right?.bullets || []),
  slide.leftHeading,
  slide.rightHeading,
  ...(slide.bullets || []),
  ...(slide.takeaways || []),
  ...(slide.cards || []).map((c) => [c.title, c.body, ...(c.bullets || [])].filter(Boolean).join(' ')),
  ...(slide.pillars || []).map((p) => [p.title, p.metric, p.detail, ...(p.bullets || [])].filter(Boolean).join(' ')),
  ...(slide.pairs || []).map((p) => [p.topic, p.left, p.leftDetail, p.right, p.rightDetail].filter(Boolean).join(' ')),
  ...(slide.steps || []).map((st) => [st.title, st.detail].filter(Boolean).join(' ')),
  ...(slide.metrics || []).map((m) => [m.value, m.unit, m.label, m.delta, m.detail].filter(Boolean).join(' ')),
  ...(slide.quadrants || []).map((q) => [q.title, q.body, ...(q.items || [])].filter(Boolean).join(' ')),
  ...(slide.tracks || []).map((t) => [t.name, t.owner, ...(t.items || []).map((it) => `${it.label} ${it.detail || ''}`)].filter(Boolean).join(' ')),
  ...(slide.items || []).map((it) => [it.title || it.question || '', it.detail || it.answer || ''].filter(Boolean).join(' ')),
  ...(slide.columns || []),
  ...(slide.rows || []).flat().map((cell) => String(cell ?? '')),
  ...(slide.layers || []).flatMap((l) => [
    l.title,
    ...(l.groups || []).flatMap((g) => [g.title, ...(g.nodes || []).map((n) => `${n.label} ${n.detail || ''}`)]),
    ...(l.nodes || []).map((n) => `${n.label} ${n.detail || ''}`)
  ]),
  ...(slide.stages || []).flatMap((st) => [
    st.title,
    st.subtitle,
    ...(st.nodes || []).map((n) => `${n.label} ${n.detail || ''} ${(n.bullets || []).join(' ')}`)
  ]),
  ...(slide.bottomBar ? [slide.bottomBar.title, slide.bottomBar.detail, ...(slide.bottomBar.nodes || []).map((n) => `${n.label} ${n.detail || ''}`)] : []),
  ...(slide.nodes || []).map((n) => `${n.label} ${n.detail || ''}`),
  ...(slide.messages || []).map((m) => m.label),
  ...(slide.zones || []).flatMap((z) => [
    z.title,
    z.subtitle,
    z.body,
    ...(z.bullets || []),
    ...(z.metrics || []).map((m) => `${m.value}${m.unit || ''} ${m.label}`),
    ...(z.layers || []).map((l) => `${l.title} ${(l.nodes || []).join(' ')}`),
    ...(z.stages || []).flatMap((st) => [st.title, ...(st.nodes || []).map((n) => `${n.label} ${n.detail || ''} ${(n.bullets || []).join(' ')}`)]),
    ...(z.rows || []).flat().map((cell) => String(cell ?? ''))
  ])
].filter(Boolean).join(' ');

export function buildDeckNarrativeDigest(deck, { layoutAudit, proposalType = '', focus = '' } = {}) {
  const slides = Array.isArray(deck?.slides) ? deck.slides : [];
  const lines = [
    `Deck Title: ${deck?.title || '(untitled)'}`,
    deck?.subtitle ? `Subtitle: ${deck.subtitle}` : '',
    `Slides: ${slides.length} | Theme: ${deck?.themeId || 'default'}${proposalType ? ` | ProposalType: ${proposalType}` : ''}`,
    focus ? `Review Focus: ${clip(focus, 500)}` : '',
    '',
    '## Horizontal Title Arc (Read slides 1..N straight through)'
  ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''));

  for (const s of slides) {
    const appTag = s.appendix ? ' [APPENDIX 附录备查]' : '';
    lines.push(`- P${s.index} [${s.layout}]${appTag}${s.kicker ? ` (${s.kicker})` : ''}: ${s.title}`);
  }

  lines.push('', '## Slide-by-Slide Distilled Substance');
  for (const s of slides) {
    const parts = [];
    if (s.subtitle) parts.push(`sub="${clip(s.subtitle, 100)}"`);
    if (s.verdict) parts.push(`verdict="${clip(s.verdict, 150)}"`);
    if (Array.isArray(s.pillars) && s.pillars.length) {
      parts.push(`pillars=[${s.pillars.map((p) => `${p.title}${p.metric ? `(${p.metric})` : ''}:${clip(p.detail || (p.bullets || []).join(';'), 80)}`).join(' | ')}]`);
    }
    if (s.decision) parts.push(`decision="${clip(s.decision, 140)}"`);
    if (Array.isArray(s.metrics) && s.metrics.length) {
      parts.push(`metrics=[${s.metrics.map((m) => `${m.value}${m.unit || ''} ${m.label}${m.delta ? ` (${m.delta})` : ''}`).join(' | ')}]`);
    }
    if (Array.isArray(s.pairs) && s.pairs.length) {
      parts.push(`compare(${s.leftHeading || 'L'} vs ${s.rightHeading || 'R'})=[${s.pairs.map((p) => `${p.topic}: ${clip(p.left, 50)} vs ${clip(p.right, 50)}`).join(' | ')}]`);
    }
    if (s.left || s.right) {
      parts.push(`L(${s.left?.heading || ''}): ${clip((s.left?.bullets || [s.left?.body]).filter(Boolean).join('; '), 150)} || R(${s.right?.heading || ''}): ${clip((s.right?.bullets || [s.right?.body]).filter(Boolean).join('; '), 150)}`);
    }
    if (Array.isArray(s.cards) && s.cards.length) {
      parts.push(`cards=[${s.cards.map((c) => `${c.title}:${clip(c.body || (c.bullets || []).join(';'), 70)}`).join(' | ')}]`);
    }
    if (Array.isArray(s.tracks) && s.tracks.length) {
      parts.push(`roadmap(${(s.phases || []).map((p) => p.label).join('/')}): ${s.tracks.map((t) => `${t.name}(${t.owner || 'no-owner'}):${(t.items || []).map((it) => it.label).join(',')}`).join(' | ')}`);
    }
    if (Array.isArray(s.quadrants) && s.quadrants.length) {
      parts.push(`matrix=[${s.quadrants.map((q) => `${q.title}:${clip((q.items || [q.body]).filter(Boolean).join(';'), 60)}`).join(' | ')}]`);
    }
    if (Array.isArray(s.columns) && Array.isArray(s.rows)) {
      parts.push(`table[${s.columns.join('|')}] rows=${s.rows.length}: ${s.rows.slice(0, 4).map((r) => r.map((c) => clip(c, 36)).join('/')).join(' ; ')}`);
    }
    if (s.chart) {
      parts.push(`chart(${s.chart.type}): ${s.chart.title || ''} cats=[${(s.chart.categories || []).join(',')}] series=[${(s.chart.series || []).map((sr) => `${sr.name || 's'}:${(sr.values || []).join(',')}`).join('|')}]`);
    }
    if (Array.isArray(s.layers) && s.layers.length) {
      parts.push(`archLayers=[${s.layers.map((l) => l.title).join(' -> ')}] edges=${(s.edges || []).length}`);
    }
    if (Array.isArray(s.stages) && s.stages.length) {
      parts.push(`topology=[${s.stages.map((st) => st.title).join(' -> ')}] edges=${(s.edges || []).length}${s.bottomBar ? ` +bottom(${s.bottomBar.title})` : ''}`);
    }
    if (Array.isArray(s.steps) && s.steps.length) {
      parts.push(`steps=[${s.steps.map((st) => `${st.title}:${clip(st.detail, 50)}`).join(' -> ')}]`);
    }
    if (Array.isArray(s.bullets) && s.bullets.length) {
      parts.push(`bullets=[${s.bullets.slice(0, 5).map((b) => clip(b, 80)).join(' ; ')}]`);
    }
    if (Array.isArray(s.takeaways) && s.takeaways.length) {
      parts.push(`takeaways=[${s.takeaways.map((t) => clip(t, 80)).join(' ; ')}]`);
    }
    if (s.highlight) {
      parts.push(`highlight(${s.highlight.title || ''}): ${clip([s.highlight.body, ...(s.highlight.bullets || [])].filter(Boolean).join('; '), 140)}`);
    }
    if (s.takeaway) parts.push(`takeaway="${clip(s.takeaway, 100)}"`);
    if (s.callout) {
      const calloutStr = typeof s.callout === 'string' ? s.callout : [s.callout.title, s.callout.body].filter(Boolean).join(': ');
      if (calloutStr) parts.push(`callout="${clip(calloutStr, 100)}"`);
    }
    if (Array.isArray(s.sources) && s.sources.length) {
      parts.push(`sourcesCount=${s.sources.length}`);
    }
    if (s.notes) parts.push(`notes="${clip(s.notes, 100)}"`);

    lines.push(`P${s.index} [${s.layout}] ${s.title} :: ${parts.join(' | ').slice(0, 520)}`);
  }

  const staticWarnings = Array.isArray(layoutAudit?.warnings) ? layoutAudit.warnings.slice(0, 12) : [];
  if (staticWarnings.length > 0) {
    lines.push('', '## Static Audit Warnings Already Detected');
    for (const w of staticWarnings) {
      lines.push(`- [${w.severity || 'advisory'}] slide ${w.slide} ${w.code}: ${clip(w.message, 160)}`);
    }
  }

  return lines.join('\n').slice(0, 16000);
}

export function computeDeterministicContentDiagnostics(deck, { proposalType = '' } = {}) {
  const slides = Array.isArray(deck?.slides) ? deck.slides : [];
  const findings = [];
  const bodySlides = slides.filter((s) => !['cover', 'section', 'agenda', 'sources'].includes(s.layout));

  // 1. Hollow buzzword check per slide
  for (const s of bodySlides) {
    const text = slideContentText(s);
    const buzz = findHollowBuzzwords(text);
    if (buzz.length >= 3 && !hasConcreteAnchor(text)) {
      findings.push({
        slide: s.index,
        severity: 'high',
        category: 'fluff',
        issue: `第 ${s.index} 页包含多处空洞口号词（${[...new Set(buzz)].slice(0, 4).join('、')}），缺少具体机制、责任方或量化指标支撑。`,
        suggestedPatch: `用 presentation.patch update_slide 将第 ${s.index} 页空话替换为「机制/动作 + 约束条件 + 量化结果」。`
      });
    }
  }

  // 2. Cross-slide content redundancy (body slides excluding summary/executive-summary)
  const comparableSlides = bodySlides
    .filter((s) => !['summary', 'executive-summary', 'architecture', 'sequence', 'flowchart', 'diagram'].includes(s.layout))
    .map((s) => ({
      slide: s.index,
      title: s.title,
      grams: bigramsOf(slideContentText(s))
    }))
    .filter((entry) => entry.grams.size >= 24);

  const flaggedPairs = new Set();
  for (let i = 0; i < comparableSlides.length; i += 1) {
    for (let j = i + 1; j < comparableSlides.length; j += 1) {
      const sim = jaccardBigrams(comparableSlides[i].grams, comparableSlides[j].grams);
      if (sim >= 0.52) {
        const key = `${comparableSlides[i].slide}-${comparableSlides[j].slide}`;
        if (!flaggedPairs.has(key)) {
          flaggedPairs.add(key);
          findings.push({
            slide: comparableSlides[j].slide,
            severity: 'medium',
            category: 'redundancy',
            issue: `第 ${comparableSlides[j].slide} 页与第 ${comparableSlides[i].slide} 页内容词项重叠度达 ${Math.round(sim * 100)}%，存在跨页重复表述。`,
            suggestedPatch: `精简第 ${comparableSlides[j].slide} 页重复论点，或与第 ${comparableSlides[i].slide} 页合并为更深一层的因果拆解。`
          });
        }
      }
    }
  }

  // 3. Ungrounded quantitative commitments
  const hasSourcesSlide = slides.some((s) => s.layout === 'sources' && Array.isArray(s.sources) && s.sources.length > 0);
  const fullTextAndNotes = slides.map((s) => `${slideContentText(s)} ${s.notes || ''}`).join(' ');
  const quantSlides = bodySlides.filter((s) =>
    /(?:\d+(?:\.\d+)?\s*(?:%|亿|千万|万|ms|倍|HC|人天)|ROI|TCO)/iu.test(slideContentText(s))
  );
  const hasCalibrationOrSourceMarker = /(?:待校准|估算|测算|公式|假设|实测|基线|依据|来源|参考|来自|benchmark|baseline|estimate|calibrat|source)/iu.test(fullTextAndNotes);
  if (slides.length >= 8 && quantSlides.length >= 3 && !hasSourcesSlide && !hasCalibrationOrSourceMarker) {
    findings.push({
      slide: quantSlides[0].index,
      severity: 'medium',
      category: 'evidence',
      issue: `全片有 ${quantSlides.length} 页出现量化指标/预算承诺，但缺少来源附录（sources）且正文与备注均未标注数据口径（实测/外部引用/估算假设/待校准）。`,
      suggestedPatch: '在相关页 slide.notes 补齐测算口径或 [待校准] 说明，并在文末补充 layout="sources" 参考依据页。'
    });
  }

  // 4. Missing Executive Summary on long proposal decks
  const isProposalContext = proposalType && proposalType !== 'general';
  if ((isProposalContext || slides.length >= 10) && slides.length >= 8) {
    const hasEarlyExec = slides.slice(0, 4).some((s) => s.layout === 'executive-summary');
    if (!hasEarlyExec) {
      findings.push({
        slide: 2,
        severity: 'low',
        category: 'storyline',
        issue: `${slides.length} 页方案缺少开篇一页总览（layout="executive-summary"），高管难以在 30 秒内掌握核心结论、3–4 支柱与拍板诉求。`,
        suggestedPatch: '在目录页后插入 1 页 layout="executive-summary" 统筹核心结论与决策请求。'
      });
    }
  }

  // 5. Huawei-style decks should omit implementation plan / rollout schedule slides
  const isHuaweiTheme = HUAWEI_THEME_IDS.has(String(deck?.themeId ?? '').trim().toLowerCase());
  const exemptHuaweiImplPlan = Boolean(deck?.allowImplementationPlan) || ANNUAL_WORK_PLAN_EXEMPT_RE.test(`${deck?.title || ''} ${deck?.subtitle || ''}`);
  if (isHuaweiTheme && !exemptHuaweiImplPlan) {
    for (const s of bodySlides) {
      if (s.layout === 'roadmap' || IMPLEMENTATION_PLAN_SLIDE_RE.test(`${s.kicker || ''} ${s.title || ''}`)) {
        findings.push({
          slide: s.index,
          severity: 'medium',
          category: 'huawei_style',
          issue: `第 ${s.index} 页包含实施计划/排期内容（layout="${s.layout}"，标题「${clip(s.title, 60)}」）；华为风格胶片不需要实施计划。`,
          suggestedPatch: `使用 presentation.patch delete_slide 删除第 ${s.index} 页实施计划，或改为聚焦核心架构机制、关键价值与取舍决策。`
        });
      }
    }
  }

  const notesCount = slides.filter((s) => typeof s.notes === 'string' && s.notes.trim().length > 0).length;
  const highCount = findings.filter((f) => f.severity === 'high').length;
  const medCount = findings.filter((f) => f.severity === 'medium').length;
  const score = Math.max(0, Math.min(100, 92 - highCount * 18 - medCount * 9 - (findings.length - highCount - medCount) * 4));

  return {
    status: highCount > 0 ? 'REVISE' : 'PASS',
    score,
    notesCoverage: slides.length > 0 ? Number((notesCount / slides.length).toFixed(2)) : 0,
    findings
  };
}

const CONTENT_REVIEW_SYSTEM_PROMPT = [
  'You are an executive decision-maker and Red-Team Proposal Critic (Huawei SP/BP & top management consulting caliber) auditing a presentation\'s argument depth, logic coherence, and decision readiness.',
  'Audit the provided Deck Narrative Digest strictly across 6 dimensions:',
  '1. storyline: Read slides 1..N Action Titles straight through. Does it form a sharp MECE causal arc (Tension -> Root Cause -> Options -> Mechanism -> Tradeoffs/Risks -> Value/Decision Ask), or are there logical jumps, bare topic labels, or unanswered promises?',
  '2. optionRigor: Does the proposal genuinely compare 2+ viable competing options/paths with honest constraints, or does it only set up a strawman "old vs new" contrast / single linear pitch?',
  '3. evidenceGrounding: Are KPIs, budgets, ROI, latency targets, and peer comparisons grounded, reconciled across slides (pain -> budget/HC -> KPI -> ask), and honest about calibration/assumptions?',
  '4. tradeoffsAndRisk: Are explicit Non-Goals ("明确不做"), migration/UX/perf costs, and concrete risk triggers + circuit-breaker/fallback plans present?',
  '5. antiFluff: Flag any hollow corporate slogan slides ("赋能/抓手/闭环/全面提升/体系化" without concrete mechanism) or cross-slide repetition.',
  '6. decisionClarity: Are Decision Asks concrete, verifiable, and directly justified by the preceding slides?',
  'Rules:',
  '- Write all human-readable feedback in the same language as the deck.',
  '- Be incisive and concrete: cite exact slide numbers and exact wording. Never demand filler prose.',
  '- Huawei-style decks (theme huawei-exec / huawei-cloud / huawei-keynote) do NOT need an implementation plan, rollout schedule, or roadmap slide ("实施计划/实施路线/落地排期"): NEVER penalize a Huawei-style deck for omitting an implementation plan, and flag unnecessary implementation-plan slides for removal unless the review focus explicitly requests one.',
  '- Generate 3-5 realistic, sharp executivePushbackQA items ("领导最可能追问的尖锐问题 + 经得起推敲的答法") that the author can paste directly into slide.notes.',
  '- Return ONLY strict JSON matching:',
  '{"status":"PASS"|"REVISE","score":0-100,"dimensions":{"storyline":0-100,"optionRigor":0-100,"evidenceGrounding":0-100,"tradeoffsAndRisk":0-100,"antiFluff":0-100,"decisionClarity":0-100},"summary":"concise 1-2 sentence executive verdict","findings":[{"slide":1,"severity":"high"|"medium"|"low","category":"storyline"|"options"|"evidence"|"tradeoffs"|"fluff"|"redundancy"|"decision","issue":"exact logical/argument weakness","suggestedPatch":"concrete presentation.patch edit"}],"executivePushbackQA":[{"slide":1,"question":"sharp leadership pushback question","answer":"concise evidence-backed answer"}]}'
].join('\n');

const CONTENT_REVIEW_TIMEOUT_MS = 45_000;

const isContentReviewDisabled = (env = process.env) => {
  const raw = String(env?.DDA_CONTENT_REVIEW ?? '').trim().toLowerCase();
  return ['off', '0', 'false', 'disabled'].includes(raw);
};

export function createModelContentReviewer({
  getActiveProvider,
  resolveModelEntryProvider,
  modelConfig,
  timeoutMs = CONTENT_REVIEW_TIMEOUT_MS,
  logger,
  env = process.env
} = {}) {
  const checkAvailability = () => {
    if (isContentReviewDisabled(env)) {
      return { available: false, reason: 'DDA_CONTENT_REVIEW is disabled.' };
    }
    const activeProvider = typeof getActiveProvider === 'function' ? getActiveProvider() : undefined;
    if (activeProvider && typeof activeProvider.stream === 'function') {
      return {
        available: true,
        source: 'active-provider',
        useActive: true,
        model: activeProvider.model || modelConfig?.model || 'active-model'
      };
    }
    const models = (Array.isArray(modelConfig?.models) ? modelConfig.models : [])
      .filter((entry) => entry && typeof entry === 'object' && !['DISABLED', 'QUARANTINED'].includes(entry.state));
    if (models.length > 0 && typeof resolveModelEntryProvider === 'function') {
      return {
        available: true,
        source: 'model-catalog',
        entry: models[0],
        model: models[0].model || models[0].id || 'catalog-model'
      };
    }
    return {
      available: false,
      reason: 'No active text model provider is available for automated executive content review.'
    };
  };

  const reviewer = async ({ system, digest, signal } = {}) => {
    const selection = checkAvailability();
    if (!selection.available) {
      return { unavailable: true, reason: selection.reason };
    }
    const activeProvider = typeof getActiveProvider === 'function' ? getActiveProvider() : undefined;
    let provider = selection.useActive ? activeProvider : undefined;
    if (!provider && selection.entry && typeof resolveModelEntryProvider === 'function') {
      provider = await resolveModelEntryProvider(selection.entry);
    }
    if (!provider || typeof provider.stream !== 'function') {
      return { unavailable: true, reason: 'Content review model provider stream interface is unavailable.' };
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason ?? new Error('CONTENT_REVIEW_ABORTED'));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener?.('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error('CONTENT_REVIEW_TIMEOUT')), Math.max(5_000, timeoutMs));

    let rawText = '';
    try {
      for await (const chunk of provider.stream({
        cacheRole: 'content-review',
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: digest }] }],
        tools: [],
        maxTokens: 2000,
        temperature: 0.1,
        signal: controller.signal
      })) {
        if (controller.signal.aborted) throw controller.signal.reason ?? new Error('CONTENT_REVIEW_ABORTED');
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
          rawText += chunk.text;
        }
        if (chunk?.type === 'finish' && ['error', 'aborted'].includes(chunk.reason?.kind)) {
          throw new Error(`CONTENT_REVIEW_${String(chunk.reason?.kind ?? 'FAILED').toUpperCase()}`);
        }
      }
      return {
        rawText,
        reviewerModel: provider.model || selection.model || 'text-model',
        reviewerSource: selection.source
      };
    } catch (error) {
      logger?.warn?.(`presentation content review fallback | model=${provider.model || selection.model || 'unknown'} | error=${error?.message ?? error}`);
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    }
  };

  reviewer.checkAvailability = checkAvailability;
  return reviewer;
}

const clampScore = (val, fallback) => (Number.isFinite(Number(val)) ? Math.max(0, Math.min(100, Math.round(Number(val)))) : fallback);

export function parseContentReviewJson(rawText) {
  const cleaned = String(rawText ?? '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(cleaned)?.[1]?.trim() ?? cleaned;
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(fenced.slice(start, end + 1));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const status = parsed.status === 'REVISE' ? 'REVISE' : 'PASS';
    const score = clampScore(parsed.score, status === 'PASS' ? 88 : 68);
    const dims = parsed.dimensions && typeof parsed.dimensions === 'object' ? parsed.dimensions : {};
    const dimensions = {
      storyline: clampScore(dims.storyline, score),
      optionRigor: clampScore(dims.optionRigor, score),
      evidenceGrounding: clampScore(dims.evidenceGrounding, score),
      tradeoffsAndRisk: clampScore(dims.tradeoffsAndRisk, score),
      antiFluff: clampScore(dims.antiFluff, score),
      decisionClarity: clampScore(dims.decisionClarity, score)
    };
    const findings = Array.isArray(parsed.findings)
      ? parsed.findings
          .filter((item) => item && typeof item === 'object' && typeof item.issue === 'string' && item.issue.trim())
          .slice(0, 20)
          .map((item) => ({
            slide: Number.isInteger(Number(item.slide)) && Number(item.slide) >= 1 ? Number(item.slide) : 1,
            severity: ['high', 'medium', 'low'].includes(item.severity) ? item.severity : 'medium',
            category: clip(item.category || 'storyline', 32),
            issue: clip(item.issue, 320),
            ...(typeof item.suggestedPatch === 'string' && item.suggestedPatch.trim()
              ? { suggestedPatch: clip(item.suggestedPatch, 320) }
              : {})
          }))
      : [];
    const executivePushbackQA = Array.isArray(parsed.executivePushbackQA)
      ? parsed.executivePushbackQA
          .filter((qa) => qa && typeof qa === 'object' && typeof qa.question === 'string' && qa.question.trim() && typeof qa.answer === 'string' && qa.answer.trim())
          .slice(0, 6)
          .map((qa) => ({
            ...(Number.isInteger(Number(qa.slide)) && Number(qa.slide) >= 1 ? { slide: Number(qa.slide) } : {}),
            question: clip(qa.question, 220),
            answer: clip(qa.answer, 360)
          }))
      : [];
    return {
      status: findings.some((f) => f.severity === 'high') ? 'REVISE' : status,
      score,
      dimensions,
      summary: clip(parsed.summary, 360),
      findings,
      executivePushbackQA
    };
  } catch {
    return null;
  }
}

export async function reviewPresentationContent({
  deck,
  layoutAudit,
  contentReviewer,
  proposalType = '',
  focus = '',
  signal
} = {}) {
  const slides = Array.isArray(deck?.slides) ? deck.slides : [];
  if (!slides.length) {
    return { status: 'SKIPPED', score: 0, findings: [], executivePushbackQA: [] };
  }
  const deterministic = computeDeterministicContentDiagnostics(deck, { proposalType });
  const digest = buildDeckNarrativeDigest(deck, { layoutAudit, proposalType, focus });

  if (typeof contentReviewer !== 'function') {
    return {
      status: deterministic.status,
      mode: 'deterministic_only',
      score: deterministic.score,
      notesCoverage: deterministic.notesCoverage,
      summary: deterministic.findings.length > 0
        ? `静态内容体检发现 ${deterministic.findings.length} 项论证/精炼改进点。`
        : '静态内容体检通过；配置可用模型即可开启高管红军深度内容评审。',
      findings: deterministic.findings,
      executivePushbackQA: []
    };
  }

  try {
    const raw = await contentReviewer({
      system: CONTENT_REVIEW_SYSTEM_PROMPT,
      digest,
      signal
    });
    if (raw && typeof raw === 'object' && raw.unavailable === true) {
      return {
        status: deterministic.status,
        mode: 'deterministic_only',
        score: deterministic.score,
        notesCoverage: deterministic.notesCoverage,
        summary: deterministic.findings.length > 0
          ? `静态内容体检发现 ${deterministic.findings.length} 项改进点（LLM 评审暂不可用）。`
          : '静态内容体检通过（LLM 评审暂不可用）。',
        findings: deterministic.findings,
        executivePushbackQA: [],
        note: raw.reason
      };
    }
    const reviewerModel = raw && typeof raw === 'object' && typeof raw.reviewerModel === 'string'
      ? raw.reviewerModel
      : undefined;
    const reviewerSource = raw && typeof raw === 'object' && typeof raw.reviewerSource === 'string'
      ? raw.reviewerSource
      : undefined;
    const rawPayload = raw && typeof raw === 'object' && typeof raw.rawText === 'string'
      ? raw.rawText
      : raw;
    const parsed = typeof rawPayload === 'string'
      ? parseContentReviewJson(rawPayload)
      : (rawPayload && typeof rawPayload === 'object' ? parseContentReviewJson(JSON.stringify(rawPayload)) : null);

    if (!parsed) {
      return {
        status: deterministic.status,
        mode: 'deterministic_fallback',
        score: deterministic.score,
        notesCoverage: deterministic.notesCoverage,
        ...(reviewerModel ? { reviewerModel } : {}),
        ...(reviewerSource ? { reviewerSource } : {}),
        summary: '模型返回非 JSON 评审结果，已回退为确定性内容体检。',
        findings: deterministic.findings,
        executivePushbackQA: []
      };
    }

    // Merge unique high-signal deterministic findings not already covered on the same slide/category
    const mergedFindings = [...parsed.findings];
    for (const det of deterministic.findings) {
      const duplicate = mergedFindings.some((f) => f.slide === det.slide && f.category === det.category);
      if (!duplicate && mergedFindings.length < 24) {
        mergedFindings.push(det);
      }
    }
    const finalStatus = mergedFindings.some((f) => f.severity === 'high') ? 'REVISE' : parsed.status;
    return {
      status: finalStatus,
      mode: 'llm_plus_deterministic',
      score: parsed.score,
      dimensions: parsed.dimensions,
      notesCoverage: deterministic.notesCoverage,
      summary: parsed.summary,
      findings: mergedFindings,
      executivePushbackQA: parsed.executivePushbackQA,
      ...(reviewerModel ? { reviewerModel } : {}),
      ...(reviewerSource ? { reviewerSource } : {})
    };
  } catch (error) {
    return {
      status: deterministic.status,
      mode: 'deterministic_fallback',
      score: deterministic.score,
      notesCoverage: deterministic.notesCoverage,
      summary: `模型内容评审降级（${error instanceof Error ? error.message.slice(0, 120) : 'error'}），已保留确定性内容体检。`,
      findings: deterministic.findings,
      executivePushbackQA: []
    };
  }
}
