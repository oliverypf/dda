// Two-stage Screenwriting & Dramaturgy Engine for dda's short-drama pipeline:
// Stage 1 (planDramaScript): Read-only Beat-Sheet & Character-Conflict Planner + Linter.
// Stage 2 (reviewDramaScript): Deterministic + LLM Red-Team Script Doctor & Dialogue Polish Critic.
// Works across all text-only and multimodal models (via createModelContentReviewer) and offline.

export const DRAMA_GENRES = Object.freeze([
  'workplace-reversal',
  'cyber-thriller',
  'tech-comedy',
  'product-story',
  'concept-explainer',
  'general-drama'
]);

const GENRE_RECOMMENDED_SPINES = Object.freeze({
  'workplace-reversal': [
    '第 1 幕 · 黄金 3 秒生死时限/翻车危机（抛出具体赌注，拒绝空洞背景介绍）',
    '第 2 幕 · 主角/催促方图快走捷径（欲望与规则正面碰撞）',
    '第 3 幕 · 隐患暴雷/越权被当场抓包（道具亮出铁证，局势急转）',
    '第 4 幕 · 硬核机制精准破局反转（反打脸，化险为夷）',
    '第 5 幕 · 态度转变与余韵金句收束（由人说出，而非旁白喊口号）'
  ],
  'cyber-thriller': [
    '第 1 幕 · 深夜异常告警与迫近危机（制造悬念与倒计时）',
    '第 2 幕 · 顺藤摸瓜与误导线索（角色间怀疑与信息差）',
    '第 3 幕 · 伪装越权/隐藏后门揭晓（高潮反转与千钧一发拦截）',
    '第 4 幕 · 完整证据链还原真相（视觉化呈现而非口述概念）',
    '第 5 幕 · 危机解除后的冷峻余韵收尾'
  ],
  'tech-comedy': [
    '第 1 幕 · 离谱需求或荒诞日常崩溃开场（3 秒立住笑点反差）',
    '第 2 幕 · 自信操作却越帮越忙（夸张翻车与冷面吐槽）',
    '第 3 幕 · 关键机制神补刀/真香反转（嘴硬到打脸）',
    '第 4 幕 · 轻松幽默的回扣金句收束'
  ],
  'product-story': [
    '第 1 幕 · 真实人物的崩溃瞬间（具体场景+时间压力，不报幕不介绍产品）',
    '第 2 幕 · 试图用旧方式硬扛失败（痛点具象化，情绪升级）',
    '第 3 幕 · 新方案在冲突中首次出手（Show Don\'t Tell：看动作与结果，不背说明书）',
    '第 4 幕 · 极端边界测试与高潮反转（打消最大顾虑）',
    '第 5 幕 · 前后体验对比与真实人味金句收尾'
  ],
  'concept-explainer': [
    '第 1 幕 · 反直觉误区引发的小事故（用问题勾住观众好奇心）',
    '第 2 幕 · 具象道具拆解因果机制（对话问答+可视化节点，拒绝念名词列表）',
    '第 3 幕 · 极端边界压力测试（现场验证为什么不能省掉这一步）',
    '第 4 幕 · 一句话顿悟与记忆锚点收束'
  ],
  'general-drama': [
    '第 1 幕 · 异常事件或人物冲突直接切入（使用生活化场景与日常道具，避免强行套用终端/代码）',
    '第 2 幕 · 人物欲望交锋与秘密试探（每句台词带潜台词与立场）',
    '第 3 幕 · 误解升级与情绪压迫（关系跌至冰点）',
    '第 4 幕 · 关键物证/真相揭晓反转（推翻前文认知）',
    '第 5 幕 · 情感落点与留白回扣收尾'
  ]
});

const WEAK_COLD_OPEN_RE = /^(?:大家好|各位好|欢迎来到|今天(?:我们|给大家|带大家)|本视频将?|什么是|随着(?:人工智能|AI|科技|时代)的发展|在现代(?:软件开发|企业|职场)中)/u;
const BROCHURE_ACT_TITLE_RE = /^(?:(?:第[一二三四五六七八九十\d]+[幕章集节]\s*[·:：\-—]?\s*)?(?:背景(?:介绍|与痛点)?|产品(?:介绍|总览)|功能(?:介绍|演示|总览)|核心(?:功能|能力|优势|特性|亮点)|架构(?:介绍|总览)|系统架构|模块[一二三四1-4]|优势总结|总结(?:与展望)?|结语|尾声总结|overview|introduction|features?|architecture|summary))$/iu;
const HOLLOW_SLOGAN_PATTERNS = Object.freeze([
  /全面赋能|深度赋能|数智赋能|科技赋能|全方位赋能/gu,
  /核心抓手|重要抓手|关键抓手/gu,
  /全链路闭环|生态闭环|价值闭环|管理闭环/gu,
  /全面升级|全面提升|全方位升级|跨越式提升|质的飞跃/gu,
  /体系化建设|体系化推进|系统性跃升|多维协同|深度融合/gu,
  /保驾护航|高质量发展|提质增效|降本增效|重塑未来/gu
]);
const DEFINITION_BOILERPLATE_RE = /(?:是一个(?:具备|面向|基于|集成了?).{2,30}的.{1,16}(?:工作台|平台|系统|引擎|工具)|Windows\s*本地优先的.{2,24}(?:工作台|平台))/iu;
const CONVERSATIONAL_FRICTION_RE = /(?:[?？!！…]|——|凭什么|等等|怎么|为什么|难道|你看|别[走废急吵管]|万一|居然|竟然|不行|算了|你确定|出事|担得起|骗|鬼才|放手|先看|停)/u;
const TECH_PROP_CUE_RE = /\b(?:terminal|diff|code-editor|architecture|flowchart|repo|git|build\.yml|sha-?256|api|sql|json)\b|终端|代码|架构图|流程图|仓库/iu;
const NON_TECH_TOPIC_RE = /(?:情感|爱情|家庭|婚姻|婆媳|校园|青春|古风|宫斗|悬疑推理|侦探|职场宫斗|友情|亲情|分手|相亲|外卖|咖啡店|出租车|邻居|面试)/u;
const PRODUCT_MOUTHPIECE_NAME_RE = /^(?:dda|agent|ai|bot|system|智能体|系统|助手|工作台)$/iu;
const SYSTEM_LOG_BOILERPLATE_RE = /(?:当前状态[：:]|已授权工作区|SHA-?256|ActionIntent|PolicyLease|Verifier|轨迹已脱敏|Rule\s*Verifier)/iu;

const clip = (value, maxLen) => {
  const s = String(value ?? '').replace(/\s+/gu, ' ').trim();
  if (!s) return '';
  return s.length > maxLen ? `${s.slice(0, Math.max(0, maxLen - 1))}…` : s;
};

function findHollowSlogans(text) {
  const src = String(text ?? '');
  if (!src.trim()) return [];
  const hits = [];
  for (const re of HOLLOW_SLOGAN_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      hits.push(m[0]);
      if (hits.length >= 16) return hits;
    }
  }
  return hits;
}

/**
 * Stage 1 Read-Only Screenplay Beat-Sheet & Character-Conflict Planner + Linter.
 */
export function planDramaScript(rawInput = {}) {
  const title = clip(rawInput.title || '未命名微短剧', 80);
  const rawGenre = String(rawInput.genre ?? '').trim().toLowerCase();
  const genre = DRAMA_GENRES.includes(rawGenre) ? rawGenre : 'workplace-reversal';
  const rawStyle = String(rawInput.visualStyle ?? '').trim().toLowerCase();
  const visualStyle = ['cinematic-real', 'anime-cinema', 'urban-webtoon', 'cyber-neon'].includes(rawStyle)
    ? rawStyle
    : 'cinematic-real';
  const targetDurationSec = Number.isFinite(Number(rawInput.targetDurationSec))
    ? Math.max(20, Math.min(240, Number(rawInput.targetDurationSec)))
    : 60;
  const logline = clip(rawInput.logline || '', 200);
  const incitingHook = clip(rawInput.incitingHook || '', 180);
  const coreConflict = clip(rawInput.coreConflict || '', 220);
  const climaxTwist = clip(rawInput.climaxTwist || '', 220);
  const powerReversal = clip(rawInput.powerReversal || '', 200);
  const payoffLine = clip(rawInput.payoffLine || '', 120);
  const cliffhanger = clip(rawInput.cliffhanger || '', 140);

  const characters = (Array.isArray(rawInput.characters) ? rawInput.characters : [])
    .slice(0, 6)
    .map((c, idx) => ({
      id: clip(c?.id || `char${idx + 1}`, 32).toLowerCase(),
      name: clip(c?.name || `角色${idx + 1}`, 24),
      role: clip(c?.role || '', 40),
      desire: clip(c?.desire || '', 100),
      flawOrStance: clip(c?.flawOrStance || '', 100),
      voiceHabit: clip(c?.voiceHabit || '', 80),
      appearance: clip(c?.appearance || '', 180)
    }));

  const acts = (Array.isArray(rawInput.acts) ? rawInput.acts : [])
    .slice(0, 12)
    .map((a, idx) => ({
      index: idx + 1,
      title: clip(a?.title || `第 ${idx + 1} 幕`, 48),
      dramaticGoal: clip(a?.dramaticGoal || '', 140),
      conflictTurn: clip(a?.conflictTurn || '', 140),
      visualAction: clip(a?.visualAction || '', 140),
      blockingAndStaging: clip(a?.blockingAndStaging || '', 140),
      hookToNext: clip(a?.hookToNext || '', 120)
    }));

  const issues = [];

  // 1. Weak cold-open hook
  if (!incitingHook || incitingHook.length < 8 || WEAK_COLD_OPEN_RE.test(incitingHook)) {
    issues.push({
      severity: 'blocking',
      code: 'WEAK_OPENING_HOOK',
      act: 1,
      message: '开场黄金 3 秒钩子（incitingHook）偏弱或像宣讲开场白，缺少具体时间压力、异常事件或冲突对白。',
      fix: '将 incitingHook 改为具体危机/反常动作/冲突台词（例如「明早九点演示，凌晨两点生产配置被旧 Agent 悄悄改坏」）。'
    });
  }

  // 2. Core conflict & climax twist
  if (!coreConflict || coreConflict.length < 10) {
    issues.push({
      severity: 'blocking',
      code: 'MISSING_CORE_CONFLICT',
      act: 1,
      message: '缺少明确的核心欲望冲突（coreConflict），故事容易沦为平铺直叙的功能解说。',
      fix: '明确写出「谁急着达成什么目标/想走什么捷径 vs. 什么铁律/对手/真相挡在前面」。'
    });
  }
  if (acts.length >= 3 && (!climaxTwist || climaxTwist.length < 10)) {
    issues.push({
      severity: 'blocking',
      code: 'MISSING_CLIMAX_TWIST',
      act: Math.max(2, acts.length - 1),
      message: `${acts.length} 幕短剧缺少高潮反转点（climaxTwist），难以形成情绪落差与记忆点。`,
      fix: '补充一个具体反转（例如「以为只是改一行配置，结果当场揪出暗藏越界写入/隐藏秘密」）。'
    });
  }

  // 3. Brochure / feature-catalog act structure
  let brochureActCount = 0;
  let missingTurnCount = 0;
  for (const act of acts) {
    if (BROCHURE_ACT_TITLE_RE.test(act.title)) {
      brochureActCount += 1;
    }
    if (!act.conflictTurn || act.conflictTurn.length < 6) {
      missingTurnCount += 1;
    }
  }
  if (brochureActCount >= 2 || (acts.length >= 3 && missingTurnCount >= Math.ceil(acts.length * 0.6))) {
    issues.push({
      severity: 'blocking',
      code: 'BROCHURE_ACT_LIST',
      act: 1,
      message: `分幕大纲偏「说明书目录式罗列」（${brochureActCount} 幕为功能标签标题，${missingTurnCount}/${acts.length} 幕缺少幕内转折 conflictTurn）。`,
      fix: '把每幕改为「具体事件 + 情绪/局势转折（从 A 状态变为 B 状态）」，不要按产品文档章节逐条宣讲。'
    });
  }

  // 4. Mouthpiece characters (missing contrasting desire / flawOrStance)
  if (characters.length >= 2) {
    const missingDesireOrStance = characters.filter((c) => !c.desire || !c.flawOrStance);
    const uniqueStances = new Set(characters.map((c) => c.flawOrStance.toLowerCase()).filter(Boolean));
    if (missingDesireOrStance.length >= 2 || (characters.length >= 2 && uniqueStances.size === 1)) {
      issues.push({
        severity: 'blocking',
        code: 'MOUTHPIECE_CHARACTERS',
        act: 1,
        message: '角色缺少差异化的欲望（desire）与执念/立场（flawOrStance），容易沦为同质化念稿工具人。',
        fix: '为每位角色设定对立或互补的立场与口癖（如「急性子要结果爱催促」vs.「冷面守边界只拿证据说话」）。'
      });
    }
  } else if (acts.length >= 3) {
    issues.push({
      severity: 'advisory',
      code: 'THIN_CAST',
      act: 1,
      message: '建议至少设定 2–3 位立场不同的角色以制造对手戏冲突。',
      fix: '补充对手/质疑者或搭档角色，形成真实对话交锋。'
    });
  }

  // 5. Hollow corporate slogans & anthropomorphic product mouthpieces
  if (genre !== 'concept-explainer') {
    const productChar = characters.find((c) => PRODUCT_MOUTHPIECE_NAME_RE.test(c.id) || PRODUCT_MOUTHPIECE_NAME_RE.test(c.name));
    if (productChar) {
      issues.push({
        severity: 'advisory',
        code: 'ANTHROPOMORPHIC_PRODUCT_MOUTHPIECE',
        act: 1,
        message: `角色「${productChar.name}」以产品/系统名直接出镜念稿，容易破坏真人剧情沉浸感。`,
        fix: '改由 2–3 位有立场的真人同事（如工程师、安全负责人、架构师）演对手戏，把系统状态/哈希证据交给精炼道具卡片或 1 句旁白呈现。'
      });
    }
  }
  const allPlanText = [
    logline, incitingHook, coreConflict, climaxTwist, payoffLine,
    ...acts.map((a) => `${a.title} ${a.dramaticGoal} ${a.conflictTurn}`)
  ].join(' ');
  const sloganHits = findHollowSlogans(allPlanText);
  if (sloganHits.length >= 2) {
    issues.push({
      severity: 'blocking',
      code: 'HOLLOW_SLOGAN_BLOAT',
      act: 1,
      message: `大纲中出现多处空洞宣传口号词（${[...new Set(sloganHits)].slice(0, 4).join('、')}），会导致成片台词像硬广念稿。`,
      fix: '把抽象口号替换为具体可见的场景动作、危机后果与口语化潜台词。'
    });
  }

  // 6. General-drama non-tech topic forcing coding props, OR non-explainer plan overloading >70% of acts with heavy UI panels
  if (genre === 'general-drama' && NON_TECH_TOPIC_RE.test(`${title} ${logline} ${coreConflict}`)) {
    const forcedTechAct = acts.find((a) => TECH_PROP_CUE_RE.test(a.visualAction));
    if (forcedTechAct) {
      issues.push({
        severity: 'advisory',
        code: 'TECH_PROP_IN_GENERAL_DRAMA',
        act: forcedTechAct.index,
        message: `第 ${forcedTechAct.index} 幕在日常剧情题材中使用了偏技术/代码类视觉道具（${clip(forcedTechAct.visualAction, 40)}）。`,
        fix: '改用贴合日常剧情的场景与手机聊天（chat-phone）/时间轴（timeline）等轻量物证。'
      });
    }
  } else if (genre !== 'concept-explainer' && acts.length >= 4) {
    const heavyUiActs = acts.filter((a) => TECH_PROP_CUE_RE.test(a.visualAction));
    if (heavyUiActs.length / acts.length > 0.7) {
      issues.push({
        severity: 'advisory',
        code: 'TECH_PROP_IN_GENERAL_DRAMA',
        act: heavyUiActs[0].index,
        message: `大纲中 ${heavyUiActs.length}/${acts.length} 幕都安排了重型技术面板，容易偏向 PPT 展示。`,
        fix: '保留 1–3 个最关键的取证/审批/Diff 节拍展示精炼文本物证，其余幕回归纯真人对手戏与情绪交锋。'
      });
    }
  }

  // 7. Recommended act count
  if (acts.length < 3) {
    issues.push({
      severity: 'advisory',
      code: 'SHORT_ACT_COUNT',
      act: 1,
      message: `当前仅规划了 ${acts.length} 幕；短剧建议 3–6 幕以形成完整「钩子 → 冲突升级 → 反转 → 收束」弧线。`,
      fix: '扩展至 4–5 幕，保留清晰的高潮反转与收束金句。'
    });
  }

  const blockingCount = issues.filter((i) => i.severity === 'blocking').length;
  const advisoryCount = issues.length - blockingCount;
  const score = Math.max(0, Math.min(100, 96 - blockingCount * 18 - advisoryCount * 6));

  const mdLines = [
    `### 《${title}》分幕剧本蓝图（${genre} · 目标 ${targetDurationSec}s）`,
    logline ? `- **一句话故事核**：${logline}` : '',
    incitingHook ? `- **黄金 3 秒钩子**：${incitingHook}` : '',
    coreConflict ? `- **核心冲突**：${coreConflict}` : '',
    climaxTwist ? `- **高潮反转**：${climaxTwist}` : '',
    powerReversal ? `- **局势/权力逆转**：${powerReversal}` : '',
    payoffLine ? `- **收束金句**：${payoffLine}` : '',
    cliffhanger ? `- **尾钩/下集悬念**：${cliffhanger}` : '',
    '',
    '#### 人物小传',
    '| 角色 | 身份 | 欲望（Want） | 盲区/立场 | 口癖风格 |',
    '| --- | --- | --- | --- | --- |',
    ...characters.map((c) => `| ${c.name} | ${c.role || '-'} | ${c.desire || '-'} | ${c.flawOrStance || '-'} | ${c.voiceHabit || '-'} |`),
    '',
    '#### 分幕节拍表',
    '| 幕次 | 标题 | 戏剧目标 | 幕内转折 | 视觉呈现（Show Don\'t Tell） |',
    '| --- | --- | --- | --- | --- |',
    ...acts.map((a) => `| 第 ${a.index} 幕 | ${a.title} | ${a.dramaticGoal || '-'} | ${a.conflictTurn || '-'} | ${a.visualAction || '-'} |`)
  ].filter((line) => line !== '');

  return {
    readyToBuild: blockingCount === 0,
    status: blockingCount === 0 ? 'PASS' : 'REVISE',
    score,
    genre,
    visualStyle,
    targetDurationSec,
    ...(powerReversal ? { powerReversal } : {}),
    ...(cliffhanger ? { cliffhanger } : {}),
    recommendedSpine: GENRE_RECOMMENDED_SPINES[genre] || GENRE_RECOMMENDED_SPINES['workplace-reversal'],
    issues,
    blueprintMarkdown: mdLines.join('\n')
  };
}

/**
 * Shared deterministic dramaturgy diagnostics for normalized DramaSpec.
 * Used by BOTH auditDramaSpec (drama-builder.mjs) and reviewDramaScript (drama.script_review).
 */
export function computeDeterministicDramaDiagnostics(spec, timeline = null, { genre = '' } = {}) {
  const scenes = Array.isArray(spec?.scenes) ? spec.scenes : [];
  const characters = Array.isArray(spec?.characters) ? spec.characters : [];
  const findings = [];
  const deterministicWarnings = [];

  const flatBeats = [];
  for (let sIdx = 0; sIdx < scenes.length; sIdx += 1) {
    const sc = scenes[sIdx];
    const beats = Array.isArray(sc?.beats) ? sc.beats : [];
    for (let bIdx = 0; bIdx < beats.length; bIdx += 1) {
      flatBeats.push({
        sceneIndex: sIdx + 1,
        beatIndex: bIdx + 1,
        sceneTitle: sc.title || `第 ${sIdx + 1} 幕`,
        beat: beats[bIdx]
      });
    }
  }
  const totalBeats = flatBeats.length;

  // 1. Weak cold open (Scene 1 Beat 1 webinar/lecture boilerplate)
  if (flatBeats.length > 0) {
    const first = flatBeats[0];
    if (WEAK_COLD_OPEN_RE.test(String(first.beat?.text || '').trim())) {
      findings.push({
        scene: 1,
        beat: 1,
        severity: 'high',
        category: 'hook',
        code: 'WEAK_COLD_OPEN',
        issue: `第 1 幕第 1 句（${first.beat.id || 's1b1'}）使用宣讲式开场白「${clip(first.beat.text, 24)}」，前 3 秒缺少冲突钩子。`,
        suggestedPatch: '用 drama.patch update_beat (scene=1, beat=1) 改为具体危机瞬间、异常事件或冲突对白直接切入。'
      });
      deterministicWarnings.push('Weak cold open: Scene 1 Beat 1 uses lecture/webinar boilerplate; open directly with conflict, anomaly, or concrete stakes.');
    }
  }

  // 2. Narrator overuse & scene-ending moralizing
  const narratorBeats = flatBeats.filter((x) => x.beat?.speaker === 'narrator');
  const narratorRatio = totalBeats > 0 ? Number((narratorBeats.length / totalBeats).toFixed(2)) : 0;
  const narratorEndingSceneNums = [];
  for (let sIdx = 0; sIdx < scenes.length; sIdx += 1) {
    const beats = scenes[sIdx]?.beats || [];
    if (beats.length >= 2 && beats[beats.length - 1]?.speaker === 'narrator') {
      narratorEndingSceneNums.push(sIdx + 1);
    }
  }
  if (characters.length >= 2 && totalBeats >= 8 && narratorBeats.length >= 4 && narratorRatio > 0.25) {
    const sampleIds = narratorBeats.slice(0, 4).map((x) => `S${x.sceneIndex}B${x.beatIndex}`).join('、');
    findings.push({
      scene: narratorBeats[0].sceneIndex,
      beat: narratorBeats[0].beatIndex,
      severity: 'high',
      category: 'showDontTell',
      code: 'NARRATOR_OVERUSE',
      issue: `旁白占比过高（${narratorBeats.length}/${totalBeats} 句，${Math.round(narratorRatio * 100)}%，涉及 ${sampleIds}），故事偏「旁白解说」而非角色对手戏推动。`,
      suggestedPatch: '保留 1–2 句必要氛围/收束旁白，将其余旁白用 drama.patch update_beat 改写为角色交锋台词或反应句。'
    });
    deterministicWarnings.push(`Narrator overuse (${narratorBeats.length}/${totalBeats} beats, ${Math.round(narratorRatio * 100)}%): convert explanatory narrator lines (${sampleIds}) into character dialogue or reactions.`);
  }
  if (scenes.length >= 4 && narratorEndingSceneNums.length >= 3) {
    findings.push({
      scene: narratorEndingSceneNums[0],
      beat: (scenes[narratorEndingSceneNums[0] - 1]?.beats?.length) || 1,
      severity: 'medium',
      category: 'showDontTell',
      code: 'NARRATOR_SCENE_MORALIZING',
      issue: `有 ${narratorEndingSceneNums.length} 幕（第 ${narratorEndingSceneNums.join('、')} 幕）均以旁白喊道理收尾，节奏重复且说教感强。`,
      suggestedPatch: '将部分幕尾旁白改为角色情绪反应、反问或道具盖章停顿，把悬念留到下一幕。'
    });
    deterministicWarnings.push(`${narratorEndingSceneNums.length} scenes end with narrator moralizing (scenes ${narratorEndingSceneNums.join(', ')}); end scenes on character reactions or visual reveals instead.`);
  }

  // 3. Slogan / Markdown doc recitation by characters
  let sloganBeatCount = 0;
  for (const item of flatBeats) {
    const text = String(item.beat?.text || '').trim();
    const buzzHits = findHollowSlogans(text);
    const enumParts = text.split('、').filter((p) => p.trim().length > 0);
    const isLongEnum = enumParts.length >= 4;
    const isDefBoilerplate = item.beat?.speaker !== 'narrator' && DEFINITION_BOILERPLATE_RE.test(text);
    if (buzzHits.length >= 2 || isLongEnum || isDefBoilerplate) {
      sloganBeatCount += 1;
      const reason = isLongEnum
        ? `罗列了 ${enumParts.length} 项并列名词`
        : buzzHits.length >= 2
          ? `堆砌空洞宣传词（${[...new Set(buzzHits)].join('、')}）`
          : '像产品说明书定义句';
      findings.push({
        scene: item.sceneIndex,
        beat: item.beatIndex,
        severity: 'high',
        category: 'dialogue',
        code: 'SLOGAN_OR_DOC_RECITATION',
        issue: `第 ${item.sceneIndex} 幕第 ${item.beatIndex} 句「${clip(text, 28)}」${reason}，缺乏自然口语与潜台词。`,
        suggestedPatch: `用 drama.patch update_beat (scene=${item.sceneIndex}, beat=${item.beatIndex}) 改写为贴合角色口吻的短句（把名词列表交给道具卡片展示，角色只说感受或行动）。`
      });
    }
  }
  if (sloganBeatCount > 0) {
    deterministicWarnings.push(`${sloganBeatCount} beat(s) read like brochure/doc recitation (4+ noun enumerations, buzzwords, or positioning copy); move lists onto props and rewrite spoken lines into natural dialogue.`);
  }

  // 4. Monologue stagnation & interpersonal dialogue friction
  let maxMonologueRun = 1;
  let curRun = 0;
  let prevSpeaker = '';
  let maxMonologueItem = null;
  let interactiveBeatCount = 0;
  let targetedBeatCount = 0;

  for (const item of flatBeats) {
    const spk = item.beat?.speaker || '';
    const txt = String(item.beat?.text || '');
    if (CONVERSATIONAL_FRICTION_RE.test(txt)) interactiveBeatCount += 1;
    if (item.beat?.target) targetedBeatCount += 1;
    if (spk && spk !== 'narrator' && spk === prevSpeaker) {
      curRun += 1;
      if (curRun > maxMonologueRun) {
        maxMonologueRun = curRun;
        maxMonologueItem = item;
      }
    } else {
      prevSpeaker = spk;
      curRun = 1;
    }
  }

  if (characters.length >= 2 && totalBeats >= 8 && maxMonologueRun >= 4 && maxMonologueItem) {
    findings.push({
      scene: maxMonologueItem.sceneIndex,
      beat: maxMonologueItem.beatIndex,
      severity: 'medium',
      category: 'rhythm',
      code: 'MONOLOGUE_STAGNATION',
      issue: `同一角色连续独白 ${maxMonologueRun} 句（至 S${maxMonologueItem.sceneIndex}B${maxMonologueItem.beatIndex}），缺少对手打断或交锋反应。`,
      suggestedPatch: '在长独白中间插入对手质疑/打断句（并标注 target），拉开对话节奏。'
    });
    deterministicWarnings.push(`Same character monologues for ${maxMonologueRun} consecutive beats; break up with reactions, questions, or counter-arguments.`);
  }

  if (characters.length >= 2 && totalBeats >= 10 && interactiveBeatCount < 2 && targetedBeatCount === 0) {
    findings.push({
      scene: 1,
      beat: 1,
      severity: 'medium',
      category: 'conflict',
      code: 'LOW_INTERPERSONAL_FRICTION',
      issue: `全剧 ${totalBeats} 句中几乎没有反问、打断、质疑或明确对手指向（target），人物像各自对着空气报幕。`,
      suggestedPatch: '在关键冲突句补充反问/打断措辞并设置 beat.target 指向对手角色，增强双人交锋感。'
    });
    deterministicWarnings.push(`Low interpersonal dialogue friction across ${totalBeats} beats (only ${interactiveBeatCount} interactive cues and 0 beat.target links); add questions, pushback, and target addressees.`);
  }

  // 5. Flat ending positioning tagline
  if (totalBeats >= 8 && scenes.length >= 2) {
    const lastScene = scenes[scenes.length - 1];
    const lastBeats = lastScene?.beats || [];
    const lastBeat = lastBeats[lastBeats.length - 1];
    const allNeutralEnd = lastBeats.length >= 2 && lastBeats.every((b) => (b.emotion || 'neutral') === 'neutral');
    if (lastBeat && (allNeutralEnd || DEFINITION_BOILERPLATE_RE.test(String(lastBeat.text || '')))) {
      findings.push({
        scene: scenes.length,
        beat: lastBeats.length,
        severity: 'medium',
        category: 'payoff',
        code: 'FLAT_ENDING_SLOGAN',
        issue: `终幕尾句「${clip(lastBeat.text, 28)}」偏硬广定位或全程情绪平淡，缺少人物转变后的余韵金句。`,
        suggestedPatch: '将产品定位语放到 endCard.subtitle / credits，让终幕最后一句由主角说出情感回扣或态度转变金句。'
      });
    }
  }

  // 6. Text-card / PPT overload & non-human orb detection in human dramas
  const effectiveDramaMode = spec?.dramaMode || 'pure-human';
  const effectiveGenre = genre || spec?.genre || '';
  const HEAVY_TEXT_PROP_KINDS = new Set([
    'architecture', 'flowchart', 'metric-board', 'terminal', 'code-editor',
    'code-diff', 'diff', 'timeline', 'approval-card', 'alert'
  ]);
  let heavyPropScenes = 0;
  for (const sc of scenes) {
    if (sc?.prop && HEAVY_TEXT_PROP_KINDS.has(sc.prop.kind)) heavyPropScenes += 1;
  }
  const actorHiddenBeats = flatBeats.filter((b) =>
    b.beat?.shot === 'full-stage' || b.beat?.shot === 'kinetic-title' || b.beat?.shot === 'prop-insert'
  ).length;
  const propVisibleBeats = flatBeats.filter((b) =>
    Boolean(b.beat?.showProp || b.beat?.autoClue || (effectiveDramaMode !== 'pure-human' && scenes[b.sceneIndex - 1]?.prop))
  ).length;
  const heavyPropRatio = scenes.length > 0 ? Number((heavyPropScenes / scenes.length).toFixed(2)) : 0;
  const actorHiddenRatio = totalBeats > 0 ? Number((actorHiddenBeats / totalBeats).toFixed(2)) : 0;
  const propVisibleRatio = totalBeats > 0 ? Number((propVisibleBeats / totalBeats).toFixed(2)) : 0;
  const isHumanStoryGenre = ['workplace-reversal', 'cyber-thriller', 'tech-comedy', 'general-drama'].includes(effectiveGenre);
  const triggerTextCardOverload = (effectiveDramaMode === 'character' || effectiveDramaMode === 'pure-human')
    && effectiveGenre !== 'concept-explainer'
    && scenes.length >= 3
    && (effectiveDramaMode === 'pure-human'
      ? (propVisibleRatio > 0.48 || actorHiddenRatio > 0.32)
      : ((isHumanStoryGenre && (heavyPropRatio > 0.5 || actorHiddenRatio > 0.3))
        || (!isHumanStoryGenre && actorHiddenRatio >= 0.5)));
  if (triggerTextCardOverload) {
    const severe = heavyPropRatio > 0.65 || actorHiddenRatio > 0.45;
    findings.push({
      scene: 1,
      beat: 1,
      severity: severe ? 'high' : 'medium',
      category: 'visual-staging',
      code: 'TEXT_CARD_OVERLOAD',
      issue: `人物剧情模式（dramaMode="${effectiveDramaMode}"）下文字/图表卡片占比偏高（${heavyPropScenes}/${scenes.length} 幕含文字/技术面板，${actorHiddenBeats}/${totalBeats} 句隐藏角色或放大文字面板），容易退化成 PPT 念稿。`,
      suggestedPatch: '切换为 dramaMode="pure-human" 彻底移除画面文字面板，改用 two-shot / over-shoulder / close-up 纯真人对戏与肢体走位呈现冲突。'
    });
  }
  const orbCharacters = characters.filter((c) => c?.avatarStyle === 'orb' || c?.hairStyle === 'ai-core');
  if (effectiveGenre !== 'concept-explainer' && (effectiveDramaMode === 'character' || effectiveDramaMode === 'pure-human') && orbCharacters.length > 0) {
    findings.push({
      scene: 1,
      beat: 1,
      severity: 'high',
      category: 'visual-staging',
      code: 'NON_HUMAN_AVATAR_IN_HUMAN_DRAMA',
      issue: `剧情短剧中出现非人形 AI 圆球角色（${orbCharacters.map((c) => c.name || c.id).join('、')}），破坏真人影视沉浸感。`,
      suggestedPatch: '改用 dramaMode="pure-human" 或将角色设定为真人同事/安全负责人（type="human"，真人发型与穿搭），全员真人出镜演对手戏。'
    });
  }

  // 7. Per-scene Tension Curve & Master Short-Drama Pacing Diagnostics
  const MOOD_TENSION = { calm: 24, hopeful: 36, comedy: 42, triumph: 56, dramatic: 62, tense: 74, alert: 86 };
  const EMOTION_TENSION = { neutral: 0, relieved: 6, thinking: 10, smirk: 12, anxious: 18, proud: 16, determined: 22, angry: 30, shocked: 32 };
  const tensionCurve = scenes.map((sc, sIdx) => {
    const beats = Array.isArray(sc?.beats) ? sc.beats : [];
    let scoreSum = MOOD_TENSION[sc?.mood] ?? 42;
    let peakBoost = 0;
    for (const b of beats) {
      let bScore = EMOTION_TENSION[b?.emotion] ?? 0;
      if (b?.impactText) bScore += 16;
      if (b?.interrupt) bScore += 10;
      if (b?.sfx && b.sfx !== 'none') bScore += 6;
      if (String(b?.text || '').trim().length <= 10) bScore += 6;
      if (bScore > peakBoost) peakBoost = bScore;
    }
    const tension = Math.max(10, Math.min(100, Math.round(scoreSum * 0.65 + peakBoost)));
    return { scene: sIdx + 1, title: sc?.title || `第 ${sIdx + 1} 幕`, tension };
  });
  const tensions = tensionCurve.map((t) => t.tension);
  const tensionSpan = tensions.length ? Math.max(...tensions) - Math.min(...tensions) : 0;
  const maxTension = tensions.length ? Math.max(...tensions) : 0;
  if (isHumanStoryGenre && scenes.length >= 3 && tensionSpan < 12 && maxTension < 55) {
    findings.push({
      scene: Math.max(2, scenes.length - 1),
      beat: 1,
      severity: 'medium',
      category: 'rhythm',
      code: 'FLAT_TENSION_ARC',
      issue: `全剧张力曲线偏平（各幕张力 ${tensions.join(' -> ')}，峰谷差仅 ${tensionSpan}），缺少情绪递进与高潮爆发点。`,
      suggestedPatch: '在倒数第二幕加入权力/真相逆转（mood="alert"/"tense"，emotion="shocked"/"angry"，配合 extreme-close-up / dutch-left / riser 音效拉高高潮张力）。'
    });
  }

  const shortPunchyBeats = flatBeats.filter((b) => {
    const len = Array.from(String(b.beat?.text || '').trim()).length;
    return len > 0 && len <= 10;
  }).length;
  const interruptBeats = flatBeats.filter((b) => Boolean(b.beat?.interrupt)).length;
  if (isHumanStoryGenre && totalBeats >= 10 && shortPunchyBeats === 0 && interruptBeats === 0) {
    findings.push({
      scene: 1,
      beat: 1,
      severity: 'medium',
      category: 'rhythm',
      code: 'UNIFORM_DIALOGUE_CADENCE',
      issue: `全剧 ${totalBeats} 句台词长度过于均质（0 句 <=10 字短刀锋台词、0 处抢白 interrupt），交锋节奏偏平。`,
      suggestedPatch: '在冲突对峙中穿插 4–9 字极短反问/喝止（如「谁批准的？」「别动！」）并设置 interrupt: true 压缩停顿至 0.10s，拉出短剧呼吸感。'
    });
  }

  // 8. Anthropomorphic product/system mouthpiece in human dramas
  if (effectiveGenre !== 'concept-explainer' && (effectiveDramaMode === 'pure-human' || effectiveDramaMode === 'character')) {
    for (const ch of characters) {
      if (ch.type === 'ai') continue;
      if (!PRODUCT_MOUTHPIECE_NAME_RE.test(ch.id) && !PRODUCT_MOUTHPIECE_NAME_RE.test(ch.name)) continue;
      const logBeats = flatBeats.filter((x) => x.beat?.speaker === ch.id && SYSTEM_LOG_BOILERPLATE_RE.test(String(x.beat?.text || '')));
      if (logBeats.length >= 2) {
        findings.push({
          scene: logBeats[0].sceneIndex,
          beat: logBeats[0].beatIndex,
          severity: 'medium',
          category: 'character',
          code: 'ANTHROPOMORPHIC_PRODUCT_MOUTHPIECE',
          issue: `真人剧情模式中，角色「${ch.name}」以产品/系统名出镜并连续 ${logBeats.length} 次念出状态日志腔台词（如「${clip(logBeats[0].beat.text, 24)}」），出戏感明显。`,
          suggestedPatch: '将系统状态/哈希证据放到精炼 scene.prop / autoClue 证据卡（或最多 1 句画外音），其余冲突改由真人同事（如安全负责人/工程师）辩论推进。'
        });
      }
    }
  }

  const highCount = findings.filter((f) => f.severity === 'high').length;
  const medCount = findings.filter((f) => f.severity === 'medium').length;
  const score = Math.max(0, Math.min(100, 94 - highCount * 16 - medCount * 8));

  return {
    status: highCount > 0 ? 'REVISE' : 'PASS',
    score,
    genre: effectiveGenre,
    metrics: {
      totalBeats,
      narratorCount: narratorBeats.length,
      narratorRatio,
      narratorEndingScenes: narratorEndingSceneNums.length,
      sloganBeatCount,
      interactiveBeatCount,
      targetedBeatCount,
      maxMonologueRun,
      heavyPropRatio,
      actorHiddenRatio,
      shortPunchyBeats,
      interruptBeats,
      tensionCurve
    },
    findings,
    deterministicWarnings
  };
}

/**
 * Build a compact, human-readable screenplay transcript digest for LLM Script Doctor review.
 */
export function buildDramaScriptDigest(spec, timeline = null, audit = null, { genre = '', focus = '' } = {}) {
  const charMap = new Map((spec?.characters || []).map((c) => [c.id, c]));
  const lines = [
    `# Short-Drama Screenplay Digest`,
    `Title: ${spec?.title || ''}`,
    spec?.subtitle ? `Subtitle: ${spec.subtitle}` : '',
    spec?.tagline ? `Tagline: ${spec.tagline}` : '',
    `Genre: ${genre || spec?.genre || 'auto'} | Style: ${spec?.visualStyle || 'cinematic-real'} | Mode: ${spec?.dramaMode || 'character'} | Aspect: ${spec?.aspectRatio || '16:9'} | Scenes: ${spec?.scenes?.length || 0} | Duration: ${timeline?.totalDurationSec ?? 'n/a'}s${spec?.targetDurationSec ? ` (budget ${spec.targetDurationSec}s)` : ''}`,
    focus ? `Review Focus: ${clip(focus, 400)}` : '',
    '',
    '## Cast',
    ...(spec?.characters || []).map((c) => `- ${c.id} (${c.name}): role=${c.role || 'n/a'}, type=${c.type}, voice=${c.voice}`)
  ].filter(Boolean);

  lines.push('', '## Scenes & Beats');
  for (let sIdx = 0; sIdx < (spec?.scenes || []).length; sIdx += 1) {
    const sc = spec.scenes[sIdx];
    const propInfo = sc.prop
      ? `prop=${sc.prop.kind}("${sc.prop.title}"${sc.prop.stamp ? `, stamp="${sc.prop.stamp}"` : ''})`
      : 'prop=none';
    lines.push(`### Scene ${sIdx + 1}: ${sc.title} [${sc.setting}/${sc.mood}] ${propInfo}${sc.dramaticGoal ? ` | goal: ${sc.dramaticGoal}` : ''}`);
    for (let bIdx = 0; bIdx < (sc.beats || []).length; bIdx += 1) {
      const b = sc.beats[bIdx];
      const spkName = b.speaker === 'narrator' ? '旁白' : (charMap.get(b.speaker)?.name || b.speaker);
      const tgtName = b.target ? ` -> ${charMap.get(b.target)?.name || b.target}` : '';
      const extras = [
        b.shot,
        b.emotion !== 'neutral' ? b.emotion : '',
        b.impactText ? `impact="${b.impactText}"` : '',
        b.propUpdate?.stamp ? `stamp="${b.propUpdate.stamp}"` : '',
        b.subtext ? `subtext="${b.subtext}"` : ''
      ].filter(Boolean).join(', ');
      lines.push(`- [S${sIdx + 1}B${bIdx + 1}] (${extras}) ${spkName}${tgtName}: "${b.text}"`);
    }
  }

  if (Array.isArray(audit?.warnings) && audit.warnings.length > 0) {
    lines.push('', '## Static Audit Warnings');
    for (const w of audit.warnings.slice(0, 10)) {
      lines.push(`- ${clip(w, 180)}`);
    }
  }

  return lines.join('\n').slice(0, 14000);
}

const DRAMA_SCRIPT_REVIEW_SYSTEM_PROMPT = [
  'You are a Chief Short-Drama Script Doctor & Dialogue Editor (金牌短剧主编与台词润色红军) auditing a short-drama screenplay before final delivery.',
  'Evaluate the Screenplay Digest strictly across 6 craft dimensions:',
  '1. hookPower: Do Scene 1 Beats 1-2 hook attention in 3 seconds with concrete stakes/anomaly/tension, or start with dry lecture exposition?',
  '2. conflictEscalation: Is there genuine desire-vs-obstacle friction, a clear status/power reversal (局势与权力逆转), and a sharp climax twist rather than linear feature listing?',
  '3. dialogueNaturalness: Do lines mix short punchy 4-10 char daggers & rapid interruptions (interrupt: true) with sharp emotional thrusts and subtext, completely free of Markdown bullet recitation or hollow corporate slogans?',
  '4. showDontTell: Does physical acting, blocking, camera punctuation (extreme-close-up / dutch-left / riser), and reaction carry the drama, with restrained narrator use (<=20%)?',
  '5. characterDistinctness: Does each character have a distinct voice, stance, and earned emotional arc?',
  '6. rhythmAndPayoff: Does the tensionCurve escalate crisply to a memorable climax and close on an earned human payoff or gripping cliffhanger?',
  'Rules:',
  '- Write all feedback and rewrites in the same language as the screenplay.',
  '- Cite exact 1-based scene and beat numbers.',
  '- Provide 2-6 high-impact concrete `lineRewrites` turning any stiff/brochure/narrator-heavy lines into punchy, actable spoken dialogue (8-26 CJK chars) ready to apply via `drama.patch` (`op="update_beat"`).',
  '- Return ONLY strict JSON matching:',
  '{"status":"PASS"|"REVISE","score":0-100,"dimensions":{"hookPower":0-100,"conflictEscalation":0-100,"dialogueNaturalness":0-100,"showDontTell":0-100,"characterDistinctness":0-100,"rhythmAndPayoff":0-100},"summary":"concise 1-2 sentence verdict","findings":[{"scene":1,"beat":1,"severity":"high"|"medium"|"low","category":"hook"|"conflict"|"dialogue"|"showDontTell"|"character"|"payoff"|"rhythm","issue":"exact craft weakness","suggestedPatch":"concrete drama.patch edit"}],"lineRewrites":[{"scene":1,"beat":1,"speaker":"characterId","before":"original stiff line","after":"punchy rewritten line","subtextNote":"why this lands better"}]}'
].join('\n');

function extractJsonObject(rawText) {
  const text = String(rawText ?? '').trim();
  if (!text) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(text);
  const candidate = fenced ? fenced[1].trim() : text;
  const first = candidate.indexOf('{');
  const last = candidate.lastIndexOf('}');
  if (first < 0 || last <= first) return null;
  try {
    return JSON.parse(candidate.slice(first, last + 1));
  } catch {
    return null;
  }
}

function tightenSpokenLine(rawText, maxChars = 26) {
  const clean = String(rawText ?? '').replace(/\s+/gu, ' ').trim();
  if (!clean) return '';
  const clauses = clean
    .split(/(?<=[，；。！？!?：；])/u)
    .map((c) => c.trim())
    .filter(Boolean);
  if (clauses.length >= 2) {
    // Prefer an interrogative/exclamatory hook clause if present, else pick the crispest leading clause(s) within budget
    const punchy = clauses.find((c) => /[？！!?]$/u.test(c) && Array.from(c).length >= 5 && Array.from(c).length <= maxChars);
    let acc = '';
    for (const part of clauses) {
      if (Array.from(acc + part).length <= maxChars) acc += part;
      else if (!acc) acc = part;
      else break;
    }
    const candidate = punchy && Array.from(acc).length > maxChars ? punchy : acc;
    if (Array.from(candidate).length <= maxChars) return candidate;
  }
  const enumParts = clean.split('、').map((p) => p.trim()).filter(Boolean);
  if (enumParts.length >= 4) {
    return `${enumParts.slice(0, 2).join('、')}等，先核证据再说。`;
  }
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  const sliced = chars.slice(0, maxChars - 1).join('').replace(/[，；、：:]+$/u, '');
  return `${sliced}。`;
}

function buildReadyPatchOpsFromRewrites(rewrites) {
  if (!Array.isArray(rewrites) || rewrites.length === 0) return [];
  return [{
    op: 'apply_rewrites',
    rewrites: rewrites.map((r) => ({
      scene: r.scene,
      beat: r.beat,
      text: r.after,
      ...(r.speaker && r.speaker !== 'narrator' ? { speaker: r.speaker } : {})
    }))
  }];
}

function buildDeterministicLineRewritesAndOps(spec, findings = []) {
  const scenes = Array.isArray(spec?.scenes) ? spec.scenes : [];
  const characters = Array.isArray(spec?.characters) ? spec.characters : [];
  const rewrites = [];
  const seen = new Set();
  const pushRewrite = (item) => {
    const key = `${item.scene}:${item.beat}`;
    if (seen.has(key) || !item.after || item.after === item.before || rewrites.length >= 6) return;
    seen.add(key);
    rewrites.push(item);
  };

  for (const f of findings) {
    const sc = scenes[(f.scene || 1) - 1];
    const b = sc?.beats?.[(f.beat || 1) - 1];
    if (!b) continue;
    if (f.code === 'SLOGAN_OR_DOC_RECITATION') {
      const after = tightenSpokenLine(b.text, 26);
      pushRewrite({
        scene: f.scene,
        beat: f.beat,
        speaker: b.speaker || 'narrator',
        before: b.text,
        after,
        subtextNote: '精简长句/口号或并列名词，把枚举信息交给道具卡片展示。'
      });
    } else if (f.code === 'NARRATOR_SCENE_MORALIZING' && characters.length >= 2 && b.speaker === 'narrator' && f.scene < scenes.length) {
      const lead = characters[0];
      const after = tightenSpokenLine(b.text, 22);
      pushRewrite({
        scene: f.scene,
        beat: f.beat,
        speaker: lead.id,
        before: b.text,
        after,
        subtextNote: `将幕尾旁白收束改为由「${lead.name}」说出的短促反应句。`
      });
    }
  }

  // Also flag overly long beats (>38 chars) for tightening offline
  for (let sIdx = 0; sIdx < scenes.length && rewrites.length < 6; sIdx += 1) {
    const beats = scenes[sIdx]?.beats || [];
    for (let bIdx = 0; bIdx < beats.length && rewrites.length < 6; bIdx += 1) {
      const b = beats[bIdx];
      const txt = String(b?.text || '').trim();
      if (Array.from(txt).length > 38) {
        pushRewrite({
          scene: sIdx + 1,
          beat: bIdx + 1,
          speaker: b.speaker || 'narrator',
          before: txt,
          after: tightenSpokenLine(txt, 26),
          subtextNote: '原台词超过 38 字，精简为短剧快节奏口语短句。'
        });
      }
    }
  }

  return {
    lineRewrites: rewrites,
    readyPatchOps: buildReadyPatchOpsFromRewrites(rewrites)
  };
}

/**
 * Stage 2 Read-Only Script Doctor Review (deterministic dramaturgy diagnostics + optional LLM Script Doctor).
 */
export async function reviewDramaScript({
  spec,
  timeline = null,
  audit = null,
  contentReviewer,
  genre = '',
  focus = '',
  signal
} = {}) {
  const det = computeDeterministicDramaDiagnostics(spec, timeline, { genre });
  const digest = buildDramaScriptDigest(spec, timeline, audit, { genre, focus });
  const offlineSuggestions = buildDeterministicLineRewritesAndOps(spec, det.findings);

  if (typeof contentReviewer !== 'function') {
    return {
      mode: 'deterministic',
      status: det.status,
      score: det.score,
      metrics: det.metrics,
      summary: det.findings.length === 0
        ? '剧本结构与台词口语度通过静态剧作审计。'
        : `静态剧作审计发现 ${det.findings.length} 处可提升项，建议优先用 drama.patch (apply_rewrites / update_beat) 润色台词与减少旁白说教。`,
      findings: det.findings,
      lineRewrites: offlineSuggestions.lineRewrites,
      readyPatchOps: offlineSuggestions.readyPatchOps
    };
  }

  let llmResult;
  try {
    llmResult = await contentReviewer({
      system: DRAMA_SCRIPT_REVIEW_SYSTEM_PROMPT,
      digest,
      signal
    });
  } catch (err) {
    return {
      mode: 'deterministic-fallback',
      status: det.status,
      score: det.score,
      metrics: det.metrics,
      summary: `模型审稿不可用，已回退静态剧作审计（发现 ${det.findings.length} 项）。`,
      note: err instanceof Error ? err.message : String(err ?? ''),
      findings: det.findings,
      lineRewrites: offlineSuggestions.lineRewrites,
      readyPatchOps: offlineSuggestions.readyPatchOps
    };
  }

  if (!llmResult || llmResult.unavailable || !llmResult.rawText) {
    return {
      mode: 'deterministic-fallback',
      status: det.status,
      score: det.score,
      metrics: det.metrics,
      summary: det.findings.length === 0
        ? '剧本结构与台词口语度通过静态剧作审计。'
        : `静态剧作审计发现 ${det.findings.length} 处可提升项。`,
      ...(llmResult?.reason ? { note: llmResult.reason } : {}),
      findings: det.findings,
      lineRewrites: offlineSuggestions.lineRewrites,
      readyPatchOps: offlineSuggestions.readyPatchOps
    };
  }

  const parsed = extractJsonObject(llmResult.rawText);
  if (!parsed || typeof parsed !== 'object') {
    return {
      mode: 'deterministic-fallback',
      status: det.status,
      score: det.score,
      metrics: det.metrics,
      summary: '模型审稿返回非结构化内容，已保留静态剧作审计结论。',
      findings: det.findings,
      lineRewrites: offlineSuggestions.lineRewrites,
      readyPatchOps: offlineSuggestions.readyPatchOps
    };
  }

  const sceneCount = Math.max(1, spec?.scenes?.length || 1);
  const llmFindings = (Array.isArray(parsed.findings) ? parsed.findings : [])
    .slice(0, 12)
    .map((f) => ({
      scene: Math.max(1, Math.min(sceneCount, Number.parseInt(f?.scene ?? 1, 10) || 1)),
      beat: Math.max(1, Number.parseInt(f?.beat ?? 1, 10) || 1),
      severity: ['high', 'medium', 'low'].includes(String(f?.severity).toLowerCase()) ? String(f.severity).toLowerCase() : 'medium',
      category: clip(f?.category || 'dialogue', 24),
      issue: clip(f?.issue || '', 220),
      suggestedPatch: clip(f?.suggestedPatch || '', 220)
    }))
    .filter((f) => f.issue);

  const seenKeys = new Set(det.findings.map((f) => `${f.scene}:${f.beat}:${f.category}`));
  const mergedFindings = [...det.findings];
  for (const f of llmFindings) {
    const key = `${f.scene}:${f.beat}:${f.category}`;
    if (!seenKeys.has(key)) {
      mergedFindings.push(f);
      seenKeys.add(key);
    }
  }

  const lineRewrites = (Array.isArray(parsed.lineRewrites) ? parsed.lineRewrites : [])
    .slice(0, 8)
    .map((r) => ({
      scene: Math.max(1, Math.min(sceneCount, Number.parseInt(r?.scene ?? 1, 10) || 1)),
      beat: Math.max(1, Number.parseInt(r?.beat ?? 1, 10) || 1),
      speaker: clip(r?.speaker || '', 32),
      before: clip(r?.before || '', 120),
      after: clip(r?.after || '', 120),
      subtextNote: clip(r?.subtextNote || '', 140)
    }))
    .filter((r) => r.after);

  const llmScore = Number.isFinite(Number(parsed.score)) ? Math.max(0, Math.min(100, Math.round(Number(parsed.score)))) : det.score;
  const combinedScore = Math.round(det.score * 0.4 + llmScore * 0.6);
  const hasHigh = mergedFindings.some((f) => f.severity === 'high');
  const status = hasHigh || String(parsed.status).toUpperCase() === 'REVISE' ? 'REVISE' : 'PASS';

  return {
    mode: 'llm+deterministic',
    model: llmResult.model || undefined,
    status,
    score: combinedScore,
    ...(parsed.dimensions && typeof parsed.dimensions === 'object' ? { dimensions: parsed.dimensions } : {}),
    metrics: det.metrics,
    summary: clip(parsed.summary || '', 280) || (status === 'PASS' ? '剧本冲突、台词人味与节奏通过主编审校。' : '建议按高优先级修改建议与台词润色方案微调剧本。'),
    findings: mergedFindings,
    lineRewrites,
    readyPatchOps: buildReadyPatchOpsFromRewrites(lineRewrites)
  };
}
