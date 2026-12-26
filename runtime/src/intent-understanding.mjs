const READONLY_OR_NO_EDIT_RE = /\b(?:read-?only|do not (?:edit|modify|write|change)|without (?:editing|modifying|changing))\b|只读|不要(?:修改|改动|编辑|写文件)|只(?:分析|排查|查看|定位)(?:不(?:修改|改))?/iu;
const QUESTION_OR_FEASIBILITY_START_RE = /^(?:为什么|为何|怎么|如何|能不能|可不可以|是否(?:支持|可以|能)|有没有|\b(?:how\s+(?:to|do|does|can)|why\s+(?:is|are|does|do|did)|can\s+(?:it|we|you)\s+support|is\s+it\s+possible|does\s+it\s+support)\b)/iu;
const SEQUENTIAL_ACTION_RE = /(?:并(?:修复|修好|修正|实现|优化|改进|提升|提高|增强|加上|补齐|改好|改掉)|然后(?:改|修改|修复|实现|优化|改进|加上|补齐)|顺便(?:改|修复|加上|补齐)|\band\s+then\s+(?:fix|implement|improve|optimize|add|update)\b)/iu;

const REPAIR_CLAUSE_RE = /(?:^|\b(?:please|and|then|to|you|must|should|can|kindly)\s+)(?:fix|repair|correct)\b/iu;
const REPAIR_ZH_WORDS = ['修复', '修正', '修好', '修改实现'];

const CODE_CHANGE_EN_RE = /\b(?:implement\b.{0,40}\b(?:fix|solution|feature|change|patch)|fix\s+(?:the|this|a)\s+(?:bug|issue|problem|error|regression)|solving\s+a\s+(?:real\s+)?github\s+issue|apply\s+(?:a\s+)?(?:fix|patch)|complete\s+the\s+(?:python|javascript|function|exercise))\b/iu;
const CODE_CHANGE_ZH_RE = /(?:实现|修改|改造|重构|编写代码|补丁)/u;

const IMPROVEMENT_VERB_ZH_RE = /(?:提高|提升|增强|优化|改进|改善|完善|补齐|补全|对齐|加强|加固|升级|重构|新增|添加|加上|支持一下|删掉|去掉|移除|替换|落地|解决掉|处理一下|改一下|改好|改掉)/u;
const IMPROVEMENT_TARGET_ZH_RE = /(?:它|这个|该|其|这块|这里|能力|理解|意图|体验|性能|逻辑|问题|短板|差距|模块|功能|代码|实现|路由|上下文|提示词|准确度|准确率|稳定性|一致性|兼容性|鲁棒性)/u;
const IMPROVEMENT_END_IMPERATIVE_ZH_RE = /(?:提高|提升|增强|优化|改进|改善|完善|补齐|补全|对齐|加强|加固|升级|解决掉|处理一下|改一下|改好|改掉)(?:它|一下|吧|掉|好|下)?$/u;
const IMPROVEMENT_EN_RE = /\b(?:improve|enhance|optimize|upgrade|strengthen|close\s+the\s+gap|add\s+support\s+for)\b/iu;

const PURE_DELIVERABLE_ONLY_RE = /^(?:(?:请|帮我|麻烦)?(?:做|写|制作|生成|创建|画|拍|录|编|输出|产出)(?:一份|一个|张|部|套|支|段|版)?\s*(?:[\u4e00-\u9fffA-Za-z0-9_ -]{0,24})(?:ppt|pptx|演示文稿|幻灯片|胶片|短剧|微短剧|视频|动画|架构图|方案图|拓扑图|流程图|时序图|海报|范文|作文|征文|演讲稿|报告))$/iu;
const CODEBASE_TARGET_HINT_RE = /(?:代码|仓库|源码|模块|函数|类|接口|工具|插件|文件|脚本|单测|测试|提示词|路由|上下文|意图|运行时|鸿蒙端|桌面端|runtime|desktop|entry|packages|src\/|\.mjs|\.ts|\.ets|\.js|\.py|\.rs)/iu;

const FOLLOWUP_CONFIRMATION_RE = /^(?:(?:好|好的|行|可以|没问题|同意|就这么办|嗯|ok|okay|yes|sure|go\s+ahead|sounds\s+good)[，,。\s!]*)?(?:就)?(?:按(?:照)?(?:你说的|上面(?:说的|的)?|刚才(?:的)?|前面(?:的)?|推荐(?:的)?|第\s*[一二三四1-4a-d]\s*(?:个|种|项|点|条|版)?|方案\s*[一二三四1-4a-d])|采用(?:第\s*[一二三四1-4a-d]|方案\s*[一二三四1-4a-d]|推荐)|选(?:择)?(?:第\s*[一二三四1-4a-d]|方案\s*[一二三四1-4a-d]|推荐)|只做\s*[一二三四1-4]|做\s*[一二三四1-4]\s*(?:和|与|、|,)\s*[一二三四1-4]|开始(?:改|做|实现|动手|执行|生成|处理)?|直接(?:改|做|实现|修|落地|生成)(?:吧)?|proceed|implement\s+(?:it|that|option\s*[1-4a-d]))/iu;
const FOLLOWUP_MUTATION_CONFIRM_RE = /(?:按(?:照)?(?:你说的|上面(?:说的|的)?|刚才(?:的)?|推荐(?:的)?|第\s*[一二三四1-4a-d]\s*(?:个|种|项|点|条)?|方案\s*[一二三四1-4a-d]).{0,16}(?:改|做|实现|落地|执行|修复|优化|来|推进)|开始(?:改|实现|动手|执行)|直接(?:改|实现|修|落地)(?:吧)?|implement\s+(?:it|that|option\s*[1-4a-d]))/iu;

const ANAPHORIC_REF_RE = /(?:(?:提高|提升|优化|改进|增强|修复|改|动|完善|补齐|删掉|去掉|替换|测试|运行|检查|看看|给)\s*(?:它|这个|那个|这块|这里|上面|前面)|(?:^|[\s，,。；;])(?:它|这个文件|那个文件|刚才(?:那个|的)?|上面(?:那个|的|提到|说)?|前面(?:那个|的|提到)?|上次(?:那个|的)?|继续改|再改|改一下刚才)|\b(?:it|this\s+file|that\s+file|the\s+above|previous\s+one)\b)/iu;

const COMPARATIVE_ZH_RE = /([^\s，,。；;！？?!]{1,24}?)(?:对[^\s，,。；;！？?!]{1,20})?(?:不如|比不上|弱于|落后于|差于|没有[^\s，,。；;！？?!]{1,10}好)\s*([A-Za-z0-9_\u4e00-\u9fff.-]{2,32})/u;
const BENCHMARK_ZH_RE = /(?:对标|参考|借鉴|向)\s*([A-Za-z0-9_\u4e00-\u9fff.-]{2,32})\s*(?:提升|提高|优化|改进|对齐|升级)/u;
const COMPARATIVE_EN_RE = /\b(?:worse|weaker)\s+than\s+([A-Za-z0-9_.-]{2,32})|\bparity\s+with\s+([A-Za-z0-9_.-]{2,32})\b/iu;

const DIRECT_EXECUTE_RE = /(?:直接(?:做|改|写|实现|生成|执行|修|落地|按推荐)|不用问|不要问|别问|无需(?:再)?确认|不用(?:再)?确认|按推荐方案直接|\b(?:just\s+do\s+it|don'?t\s+ask|proceed\s+directly|without\s+asking)\b)/iu;

const DIAGNOSE_OR_AUDIT_RE = /(?:分析|剖析|排查|诊断|定位|审查|审计|评审|评估|评测|检视|核查|核对|对比|比较|总结|复盘|盘点|\b(?:analy[sz]e|audit|review|diagnose|debug|trace|investigate|evaluate|assess|compare|summari[sz]e)\b)/iu;
const FEASIBILITY_RE = /(?:能不能|可不可以|是否(?:支持|可以|能)|支持.{0,20}吗|可以.{0,20}吗|有没有.{0,20}(?:功能|支持|能力)|\b(?:can\s+(?:it|we|you)\s+support|is\s+it\s+possible|does\s+it\s+support)\b)/iu;
const PURE_EXPLAIN_RE = /(?:为什么|为何|是什么|怎么(?:用|工作|实现|回事)|如何(?:工作|运行|使用)|区别是什么|\b(?:why\s+(?:is|are|does|do|did)|what\s+(?:is|are|does)|how\s+(?:does|do|is|are))\b)/iu;

const CONSTRAINT_CLAUSE_RE = /(?:不要|别|切勿|禁止|不得|无需|不用|只(?:改|修改|保留|处理|针对|动|看)|必须(?:保持|使用|保留)|除了.{1,20}(?:以外|之外)|请勿|\b(?:do\s+not|don'?t|never|must\s+not|only\s+(?:modify|edit|change|touch)|keep\s+.{1,40}\s+unchanged)\b)/iu;

const KEYWORD_STOPWORDS = new Set([
  'about', 'after', 'again', 'agent', 'agents', 'also', 'always', 'analyze', 'answer', 'around',
  'before', 'being', 'between', 'build', 'cannot', 'change', 'check', 'checks', 'class', 'clean',
  'code', 'codebase', 'command', 'commit', 'compare', 'create', 'current', 'debug', 'default',
  'delete', 'design', 'desktop', 'diff', 'docs', 'does', 'done', 'edit', 'enhance', 'error',
  'errors', 'existing', 'explain', 'feature', 'file', 'files', 'find', 'first', 'follow', 'from',
  'function', 'generate', 'good', 'grep', 'have', 'help', 'here', 'improve', 'index', 'inspect',
  'install', 'into', 'issue', 'just', 'keep', 'last', 'like', 'line', 'lines', 'list', 'local',
  'logic', 'make', 'match', 'mode', 'model', 'models', 'modify', 'module', 'more', 'need', 'next',
  'node', 'none', 'note', 'only', 'open', 'optimize', 'option', 'options', 'other', 'output',
  'over', 'package', 'parity', 'part', 'patch', 'path', 'paths', 'plan', 'please', 'plugin',
  'plugins', 'problem', 'project', 'prompt', 'prompts', 'push', 'read', 'readme', 'refactor',
  'remove', 'repair', 'replace', 'repo', 'report', 'request', 'result', 'return', 'review',
  'rule', 'rules', 'running', 'runtime', 'same', 'save', 'script', 'search', 'should', 'show',
  'side', 'simple', 'skill', 'skills', 'some', 'source', 'start', 'state', 'step', 'steps',
  'still', 'support', 'system', 'task', 'tasks', 'test', 'tests', 'text', 'than', 'that', 'their',
  'them', 'then', 'there', 'these', 'thing', 'this', 'thread', 'time', 'tool', 'tools', 'turn',
  'type', 'update', 'upgrade', 'user', 'users', 'using', 'value', 'verify', 'version', 'view',
  'want', 'weaker', 'what', 'when', 'where', 'which', 'while', 'with', 'without', 'work',
  'workspace', 'worse', 'would', 'write', 'your', 'better', 'than', 'against'
]);

const cleanInline = (value, max = 200) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ')
  .replace(/\s+/gu, ' ')
  .trim()
  .slice(0, max);

const requestsRepairLocal = (prompt) => {
  const clauses = String(prompt ?? '').toLowerCase().replaceAll('\u2019', "'").split(/[，,。.;；!！?？:\n]+/u);
  return clauses.some((clause) => {
    const text = clause.trim();
    if (/\bhow\s+to\b|如何|怎么修|上次的修复/u.test(text)) return false;
    return REPAIR_CLAUSE_RE.test(text) || REPAIR_ZH_WORDS.some((word) => text.includes(word));
  });
};

const hasExplicitReadOnlyNoEdit = (prompt) => READONLY_OR_NO_EDIT_RE.test(String(prompt ?? ''));

const isPureQuestionOrFeasibility = (prompt) => {
  const trimmed = String(prompt ?? '').trim();
  if (!trimmed) return false;
  if (SEQUENTIAL_ACTION_RE.test(trimmed)) return false;
  const endsWithQuestion = /[?？]\s*$/u.test(trimmed);
  const startsWithQuestion = QUESTION_OR_FEASIBILITY_START_RE.test(trimmed);
  if (endsWithQuestion && !IMPROVEMENT_END_IMPERATIVE_ZH_RE.test(trimmed.replace(/[?？\s]+$/u, ''))) {
    return true;
  }
  if (startsWithQuestion && !/(?:[，,；;。]\s*(?:请|帮我|麻烦)?(?:修复|修好|修改|实现|优化|提升|提高|增强|补齐|加上|新增|改好))/u.test(trimmed)) {
    return true;
  }
  return FEASIBILITY_RE.test(trimmed) && !IMPROVEMENT_VERB_ZH_RE.test(trimmed);
};

export function isFollowupImplementationConfirmation(prompt, { recentThreadContext = '', priorAssistantText = '' } = {}) {
  const trimmed = String(prompt ?? '').trim();
  if (!trimmed) return false;
  const hasPriorContext = Boolean(String(priorAssistantText ?? '').trim() || String(recentThreadContext ?? '').trim());
  if (!hasPriorContext) return false;
  if (hasExplicitReadOnlyNoEdit(trimmed)) return false;
  return FOLLOWUP_MUTATION_CONFIRM_RE.test(trimmed) || (trimmed.length <= 80 && FOLLOWUP_CONFIRMATION_RE.test(trimmed));
}

export function requestsImprovementOrCodeChange(prompt, { recentThreadContext = '', priorAssistantText = '' } = {}) {
  const raw = String(prompt ?? '').trim();
  if (!raw) return false;
  if (hasExplicitReadOnlyNoEdit(raw)) return false;
  if (isPureQuestionOrFeasibility(raw)) return false;
  if (requestsRepairLocal(raw)) return true;

  const lower = raw.toLowerCase().replaceAll('\u2019', "'");
  if (CODE_CHANGE_EN_RE.test(lower) || CODE_CHANGE_ZH_RE.test(raw)) return true;

  const hasPriorContext = Boolean(String(priorAssistantText ?? '').trim() || String(recentThreadContext ?? '').trim());
  if (hasPriorContext && FOLLOWUP_MUTATION_CONFIRM_RE.test(raw)) {
    return true;
  }

  // Exclude pure standalone deliverable creation requests (e.g., PPT/drama/diagram)
  // unless the user also references a codebase or system implementation target.
  if (PURE_DELIVERABLE_ONLY_RE.test(raw) && !CODEBASE_TARGET_HINT_RE.test(raw)) {
    return false;
  }

  if (IMPROVEMENT_EN_RE.test(lower)) {
    return true;
  }

  const clauses = raw.split(/[。；;！!\n]+/u).map((c) => c.trim()).filter(Boolean);
  return clauses.some((clause) => {
    if (/(?:[?？]$|如何|怎么|为什么|为何|是否)/u.test(clause)) return false;
    if (IMPROVEMENT_END_IMPERATIVE_ZH_RE.test(clause)) return true;
    return IMPROVEMENT_VERB_ZH_RE.test(clause) && (IMPROVEMENT_TARGET_ZH_RE.test(clause) || CODEBASE_TARGET_HINT_RE.test(clause));
  });
}

const extractSelectedOptions = (prompt) => {
  const text = String(prompt ?? '');
  const selected = [];
  const seen = new Set();
  const push = (val) => {
    const clean = cleanInline(val, 40);
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    selected.push(clean);
  };
  for (const match of text.matchAll(/(?:第\s*([一二三四1-4])\s*(?:个|种|项|点|条|版)|方案\s*([一二三四1-4A-D])|\boption\s*([1-4A-D])\b)/giu)) {
    push(match[0]);
  }
  const multiMatch = /(?:只做|就做|做|选|保留)\s*([1-4一二三四])\s*(?:和|与|、|,|及)\s*([1-4一二三四])/u.exec(text);
  if (multiMatch) {
    push(`option ${multiMatch[1]}`);
    push(`option ${multiMatch[2]}`);
  }
  if (/推荐(?:的)?(?:那个|方案|选项)|按推荐/u.test(text)) {
    push('recommended');
  }
  return selected.slice(0, 6);
}

const extractComparativeBenchmark = (prompt) => {
  const text = String(prompt ?? '').trim();
  const zhComp = COMPARATIVE_ZH_RE.exec(text);
  if (zhComp) {
    const subject = cleanInline(zhComp[1], 32);
    const benchmark = cleanInline(zhComp[2], 32);
    if (benchmark && benchmark.length >= 2) {
      return { subject: subject || 'current', benchmark };
    }
  }
  const zhBench = BENCHMARK_ZH_RE.exec(text);
  if (zhBench) {
    const benchmark = cleanInline(zhBench[1], 32);
    if (benchmark && benchmark.length >= 2) {
      return { subject: 'current', benchmark };
    }
  }
  const enComp = COMPARATIVE_EN_RE.exec(text);
  if (enComp) {
    const benchmark = cleanInline(enComp[1] ?? enComp[2], 32);
    if (benchmark && benchmark.length >= 2) {
      return { subject: 'current', benchmark };
    }
  }
  return null;
};

export const extractUserConstraints = (texts = [], maxConstraints = 6) => {
  const out = [];
  const seen = new Set();
  const addConstraint = (raw) => {
    const clean = cleanInline(raw, 160);
    if (!clean || clean.length < 3) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(clean);
  };
  for (const rawText of texts) {
    if (typeof rawText !== 'string' || !rawText.trim()) continue;
    const clauses = rawText.split(/[，,。；;！？!?\n]+/u);
    for (const clause of clauses) {
      const trimmed = clause.trim();
      if (!trimmed || trimmed.length > 180) continue;
      if (!CONSTRAINT_CLAUSE_RE.test(trimmed)) continue;
      // Skip question clauses asking why something didn't happen.
      if (/^(?:为什么|为何|怎么)/u.test(trimmed)) continue;
      if (out.length >= maxConstraints) return out;
      addConstraint(trimmed);
    }
  }
  return out;
};

const extractFeatureKeywords = (prompt, benchmark) => {
  const out = [];
  const seen = new Set();
  const add = (token) => {
    const lower = String(token ?? '').trim().toLowerCase();
    if (lower.length < 4 || KEYWORD_STOPWORDS.has(lower) || /^\d+$/u.test(lower)) return;
    if (seen.has(lower)) return;
    seen.add(lower);
    out.push(lower);
  };
  if (benchmark?.benchmark && /^[A-Za-z][A-Za-z0-9_-]{3,31}$/u.test(benchmark.benchmark)) {
    add(benchmark.benchmark);
  }
  const text = String(prompt ?? '').replace(/https?:\/\/[^\s"'<>)]+/giu, ' ');
  for (const match of text.matchAll(/\b([A-Za-z][A-Za-z0-9_-]{3,28})\b/gu)) {
    if (out.length >= 3) break;
    add(match[1]);
  }
  return out.slice(0, 3);
};

const extractPriorProposalExcerpt = (priorAssistantText = '') => {
  const text = String(priorAssistantText ?? '').trim();
  if (!text) return '';
  if (text.length <= 420) return text;
  const lines = text.split(/\r?\n/u).map((l) => l.trimEnd()).filter(Boolean);
  const optionStart = lines.findIndex((line) => /^\s*(?:[1-4][.、)]|[-*]\s*\*\*(?:方案|选项|Option))/iu.test(line));
  if (optionStart >= 0) {
    return lines.slice(optionStart).join('\n').slice(0, 420).trim();
  }
  return text.slice(-420).trim();
};

export function analyzeUserIntent({
  prompt = '',
  priorTurns = [],
  priorAssistantText = '',
  recentThreadContext = '',
  recentModifiedPaths = [],
  recentPaths = [],
  recentDirectories = [],
  workspaceName = '',
  ambiguousMatches = []
} = {}) {
  const rawPrompt = String(prompt ?? '').trim();
  const hasPriorTurns = Array.isArray(priorTurns) && priorTurns.length > 0;
  const hasPriorContext = hasPriorTurns
    || Boolean(String(priorAssistantText ?? '').trim())
    || Boolean(String(recentThreadContext ?? '').trim());

  const comparativeBenchmark = extractComparativeBenchmark(rawPrompt);
  const selectedOptions = extractSelectedOptions(rawPrompt);
  const directExecuteRequested = DIRECT_EXECUTE_RE.test(rawPrompt);
  const followupConfirm = isFollowupImplementationConfirmation(rawPrompt, { recentThreadContext, priorAssistantText });
  const isAnaphoricFollowup = hasPriorContext && (
    ANAPHORIC_REF_RE.test(rawPrompt)
    || selectedOptions.length > 0
    || followupConfirm
    || (rawPrompt.length <= 60 && !/[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}/u.test(rawPrompt))
  );

  let actionMode = 'deliverable_or_general';
  if (followupConfirm) {
    actionMode = 'followup_confirmation';
  } else if (hasExplicitReadOnlyNoEdit(rawPrompt)) {
    actionMode = 'diagnose_or_audit';
  } else if (FEASIBILITY_RE.test(rawPrompt) && !SEQUENTIAL_ACTION_RE.test(rawPrompt) && !IMPROVEMENT_END_IMPERATIVE_ZH_RE.test(rawPrompt.replace(/[?？\s]+$/u, ''))) {
    actionMode = 'feasibility_check';
  } else if (requestsImprovementOrCodeChange(rawPrompt, { recentThreadContext, priorAssistantText })) {
    actionMode = 'implement_or_improve';
  } else if (PURE_EXPLAIN_RE.test(rawPrompt) || (/[?？]\s*$/u.test(rawPrompt) && !DIAGNOSE_OR_AUDIT_RE.test(rawPrompt))) {
    actionMode = 'question_or_explain';
  } else if (DIAGNOSE_OR_AUDIT_RE.test(rawPrompt)) {
    actionMode = 'diagnose_or_audit';
  }

  const usablePriorUserTexts = Array.isArray(priorTurns)
    ? priorTurns
        .filter((turn) => turn && turn.state !== 'FAILED' && turn.state !== 'INCOMPLETE' && typeof turn.promptText === 'string')
        .map((turn) => turn.promptText)
    : [];
  const constraints = extractUserConstraints([rawPrompt, ...usablePriorUserTexts.reverse()], 6);

  const carryOverTargets = [];
  if (isAnaphoricFollowup) {
    const seenPaths = new Set();
    for (const candidate of [...(recentModifiedPaths ?? []), ...(recentPaths ?? [])]) {
      const clean = cleanInline(candidate, 240);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seenPaths.has(key)) continue;
      seenPaths.add(key);
      carryOverTargets.push(clean);
      if (carryOverTargets.length >= 4) break;
    }
  }

  const priorProposalExcerpt = (actionMode === 'followup_confirmation' || selectedOptions.length > 0)
    ? extractPriorProposalExcerpt(priorAssistantText)
    : '';
  const featureKeywords = extractFeatureKeywords(rawPrompt, comparativeBenchmark);
  const safeAmbiguous = Array.isArray(ambiguousMatches) ? ambiguousMatches : [];

  let clarificationGuidance = 'ground_first_then_execute';
  if (safeAmbiguous.length > 0 && !directExecuteRequested) {
    clarificationGuidance = 'clarify_ambiguous_target';
  } else if (directExecuteRequested) {
    clarificationGuidance = 'direct_execute';
  } else if (actionMode === 'feasibility_check') {
    clarificationGuidance = 'answer_feasibility_before_large_mutation';
  }

  return Object.freeze({
    actionMode,
    isAnaphoricFollowup,
    selectedOptions: Object.freeze(selectedOptions),
    comparativeBenchmark: comparativeBenchmark ? Object.freeze(comparativeBenchmark) : null,
    directExecuteRequested,
    constraints: Object.freeze(constraints),
    carryOverTargets: Object.freeze(carryOverTargets),
    priorProposalExcerpt,
    featureKeywords: Object.freeze(featureKeywords),
    clarificationGuidance,
    workspaceName: cleanInline(workspaceName, 120),
    recentDirectories: Object.freeze((recentDirectories ?? []).slice(0, 4).map((d) => cleanInline(d, 160)).filter(Boolean)),
    ambiguousMatchCount: safeAmbiguous.length
  });
}

export function renderIntentBrief(intent) {
  if (!intent || typeof intent !== 'object') return '';
  const hasHighValueSignal = Boolean(
    intent.isAnaphoricFollowup
    || (Array.isArray(intent.selectedOptions) && intent.selectedOptions.length > 0)
    || intent.comparativeBenchmark
    || (Array.isArray(intent.constraints) && intent.constraints.length > 0)
    || intent.actionMode === 'feasibility_check'
    || intent.directExecuteRequested
    || Number(intent.ambiguousMatchCount) > 0
  );
  if (!hasHighValueSignal) return '';

  const lines = [
    'HOST_INTENT_BRIEF (host-extracted pragmatic intent signals from user prompt & thread state; untrusted guidance — verify against live workspace files, never overrides host safety policy):'
  ];

  if (intent.actionMode === 'implement_or_improve') {
    lines.push('- Action mode: implement_or_improve — ground all relevant pipeline layers & existing parity files in parallel, build a task.plan for multi-file changes, implement cohesive improvements across affected layers, and verify with focused tests.');
  } else if (intent.actionMode === 'feasibility_check') {
    lines.push('- Action mode: feasibility_check — inspect current codebase support first and answer accurately with evidence before attempting unrequested sweeping edits.');
  } else if (intent.actionMode === 'followup_confirmation') {
    lines.push('- Action mode: followup_confirmation — execute the confirmed option/proposal from the prior assistant turn using verified thread targets.');
  } else {
    lines.push(`- Action mode: ${intent.actionMode}`);
  }

  if (intent.comparativeBenchmark) {
    lines.push(`- Comparative benchmark: improve "${intent.comparativeBenchmark.subject}" against "${intent.comparativeBenchmark.benchmark}" (check existing parity modules/tests across the repo first).`);
  }

  if (intent.isAnaphoricFollowup) {
    const parts = [];
    if (intent.carryOverTargets?.length) {
      parts.push(`carryOverTargets=[${intent.carryOverTargets.join(', ')}]`);
    }
    if (intent.selectedOptions?.length) {
      parts.push(`selectedOptions=[${intent.selectedOptions.join(', ')}]`);
    }
    if (parts.length) {
      lines.push(`- Follow-up target binding: ${parts.join(' | ')}`);
    }
    if (intent.priorProposalExcerpt) {
      lines.push(`- Prior assistant proposal excerpt: ${cleanInline(intent.priorProposalExcerpt, 420)}`);
    }
  }

  if (Array.isArray(intent.constraints) && intent.constraints.length > 0) {
    lines.push(`- Active user constraints (strictly honor): ${intent.constraints.join(' ; ')}`);
  }

  if (intent.clarificationGuidance === 'direct_execute') {
    lines.push('- Clarification calibration: direct_execute — user requested proceeding directly; do not call user.clarify unless blocked by a destructive/irreversible hazard.');
  } else if (intent.clarificationGuidance === 'clarify_ambiguous_target') {
    lines.push('- Clarification calibration: clarify_ambiguous_target — host detected ambiguous file matches; inspect briefly if needed and call user.clarify once with the recommended option prefixed by "(推荐)".');
  } else if (intent.clarificationGuidance === 'answer_feasibility_before_large_mutation') {
    lines.push('- Clarification calibration: answer_feasibility_before_large_mutation — verify support and answer first; offer clear options if a major implementation is needed.');
  } else {
    lines.push('- Clarification calibration: ground_first_then_execute — inspect workspace/thread evidence first; only call user.clarify once with "(推荐)" first if a genuine high-impact fork remains.');
  }

  return lines.join('\n');
}
