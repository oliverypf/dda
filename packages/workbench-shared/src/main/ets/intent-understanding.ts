export interface WorkbenchTurnInput {
  role: string;
  text: string;
}

export interface WorkbenchComparativeBenchmark {
  subject: string;
  benchmark: string;
}

export interface WorkbenchIntentAnalysis {
  actionMode: string;
  isAnaphoricFollowup: boolean;
  selectedOptions: string[];
  comparativeBenchmark: WorkbenchComparativeBenchmark | null;
  directExecuteRequested: boolean;
  constraints: string[];
  carryOverTargets: string[];
  priorProposalExcerpt: string;
  featureKeywords: string[];
  clarificationGuidance: string;
  highLevelDeliverableGaps?: string[];
}

const READONLY_NO_EDIT_RE: RegExp = /\b(?:read-?only|do not (?:edit|modify|write|change)|without (?:editing|modifying|changing))\b|只读|不要(?:修改|改动|编辑|写文件)|只(?:分析|排查|查看|定位)(?:不(?:修改|改))?/i;
const QUESTION_START_RE: RegExp = /^(?:为什么|为何|怎么|如何|能不能|可不可以|是否(?:支持|可以|能)|有没有|how\s+(?:to|do|does|can)|why\s+(?:is|are|does|do|did)|can\s+(?:it|we|you)\s+support|is\s+it\s+possible|does\s+it\s+support)/i;
const SEQUENTIAL_ACTION_RE: RegExp = /(?:并(?:修复|修好|修正|实现|优化|改进|提升|提高|增强|加上|补齐|改好|改掉)|然后(?:改|修改|修复|实现|优化|改进|加上|补齐)|顺便(?:改|修复|加上|补齐)|\band\s+then\s+(?:fix|implement|improve|optimize|add|update)\b)/i;
const IMPROVEMENT_VERB_ZH_RE: RegExp = /(?:提高|提升|增强|优化|改进|改善|完善|补齐|补全|对齐|加强|加固|升级|重构|新增|添加|加上|支持一下|删掉|去掉|移除|替换|落地|解决掉|处理一下|改一下|改好|改掉|修复|修好|修正|修改|改造|实现)/;
const IMPROVEMENT_TARGET_ZH_RE: RegExp = /(?:它|这个|该|其|这块|这里|能力|理解|意图|体验|性能|逻辑|问题|短板|差距|模块|功能|代码|实现|路由|上下文|提示词|准确度|准确率|稳定性|一致性|兼容性|鲁棒性)/;
const IMPROVEMENT_END_ZH_RE: RegExp = /(?:提高|提升|增强|优化|改进|改善|完善|补齐|补全|对齐|加强|加固|升级|解决掉|处理一下|改一下|改好|改掉)(?:它|一下|吧|掉|好|下)?$/;
const IMPROVEMENT_EN_RE: RegExp = /\b(?:fix|repair|correct|implement|refactor|patch|improve|enhance|optimize|upgrade|strengthen|close\s+the\s+gap|add\s+support\s+for)\b/i;

const FOLLOWUP_CONFIRM_RE: RegExp = /^(?:(?:好|好的|好啊|行|可以|要|需要|没问题|同意|就这么办|嗯|ok|okay|yes|sure|go\s+ahead|sounds\s+good)[，,。\s!！]*)?(?:就|那就|那)?(?:按(?:照)?(?:你说的|上面(?:说的|的)?|刚才(?:的)?|前面(?:的)?|推荐(?:的)?|第\s*[一二三四五六1-6a-f]\s*(?:个|种|项|点|条|版)?|方案\s*[一二三四五六1-6a-f])|采用(?:第\s*[一二三四五六1-6a-f]|方案\s*[一二三四五六1-6a-f]|推荐)|选(?:择)?(?:第\s*[一二三四五六1-6a-f]|方案\s*[一二三四五六1-6a-f]|推荐)|(?:按(?:照)?|只做|就做|做|选(?:择)?|采用|保留|改|修)?\s*[1-6一二三四五六](?:\s*(?:\+|、|,|，|\/|和|与|及)\s*[1-6一二三四五六])+(?:\s*(?:直接)?(?:都|全部|一起)?(?:改|做|修|实现|落地|执行|来))?|只做\s*[一二三四五六1-6]|开始(?:改|做|实现|动手|执行|生成|处理)?|直接(?:改|做|实现|修|落地|生成)(?:吧)?|proceed|implement\s+(?:it|that|option\s*[1-6a-f]))/i;
const SHORT_MUTATION_CONFIRM_RE: RegExp = /^(?:(?:好|好的|好啊|行|可以|要|需要|没问题|同意|就这么办|嗯|ok|okay|yes|sure)[，,。\s!！]*)?(?:那就|那|就)?(?:改|改吧|改一下|改好|修|修吧|修一下|修好|做|做吧|做一下|实现|实现吧|动手|动手吧|执行|执行吧|落地|都改|全部改|一起改|都做|全部做|按这个(?:改|做|修|实现|来)?|按上面(?:的)?(?:改|做|修|实现|来)?|fix\s+it|do\s+it|go\s+for\s+it|ship\s+it)[!！。.\s]*$/i;
const BARE_AFFIRMATIVE_RE: RegExp = /^(?:好|好的|好啊|好呀|行|可以|要|需要|同意|没问题|就这么办|来吧|嗯好|ok|okay|yes|sure|yep|sounds\s+good|go\s+ahead)[!！。.\s]*$/i;
const PRIOR_PROPOSAL_CUE_RE: RegExp = /[?？]|(?:要不要|是否需要|想让我|需要我|如果你同意|确认后|请告诉我|建议(?:的)?(?:修法|方案)?|可选下一步|方案\s*[一二三四五六1-6A-F]|^\s*[1-6][.、)]|\b(?:would\s+you\s+like|shall\s+i|want\s+me\s+to|let\s+me\s+know\s+if|option\s*[1-6a-f])\b)/im;
const ANAPHORIC_REF_RE: RegExp = /(?:(?:提高|提升|优化|改进|增强|修复|改|动|完善|补齐|删掉|去掉|替换|测试|运行|检查|看看|给)\s*(?:它|这个|那个|这块|这里|上面|前面)|(?:^|[\s，,。；;])(?:它|这个文件|那个文件|刚才(?:那个|的)?|上面(?:那个|的|提到|说)?|前面(?:那个|的|提到)?|上次(?:那个|的)?|继续改|再改|改一下刚才)|\b(?:it|this\s+file|that\s+file|the\s+above|previous\s+one)\b)/i;

const COMPARATIVE_ZH_RE: RegExp = /([^\s，,。；;！？?!]{1,24}?)(?:对[^\s，,。；;！？?!]{1,20})?(?:不如|比不上|弱于|落后于|差于|没有[^\s，,。；;！？?!]{1,10}好)\s*([A-Za-z0-9_\u4e00-\u9fff.-]{2,32})/;
const BENCHMARK_ZH_RE: RegExp = /(?:对标|参考|借鉴|向)\s*([A-Za-z0-9_\u4e00-\u9fff.-]{2,32})\s*(?:提升|提高|优化|改进|对齐|升级)/;
const COMPARATIVE_EN_RE: RegExp = /\b(?:worse|weaker)\s+than\s+([A-Za-z0-9_.-]{2,32})|\bparity\s+with\s+([A-Za-z0-9_.-]{2,32})\b/i;

const DIRECT_EXECUTE_RE: RegExp = /(?:直接(?:做|改|写|实现|生成|执行|修|落地|按推荐)|不用问|不要问|别问|无需(?:再)?确认|不用(?:再)?确认|按推荐方案直接|\b(?:just\s+do\s+it|don'?t\s+ask|proceed\s+directly|without\s+asking)\b)/i;
const DIAGNOSE_OR_AUDIT_RE: RegExp = /(?:分析|剖析|排查|诊断|定位|审查|审计|评审|评估|评测|检视|核查|核对|对比|比较|总结|复盘|盘点|\b(?:analy[sz]e|audit|review|diagnose|debug|trace|investigate|evaluate|assess|compare|summari[sz]e)\b)/i;
const FEASIBILITY_RE: RegExp = /(?:能不能|可不可以|是否(?:支持|可以|能)|支持.{0,20}吗|可以.{0,20}吗|有没有.{0,20}(?:功能|支持|能力)|\b(?:can\s+(?:it|we|you)\s+support|is\s+it\s+possible|does\s+it\s+support)\b)/i;
const PURE_EXPLAIN_RE: RegExp = /(?:为什么|为何|是什么|怎么(?:用|工作|实现|回事)|如何(?:工作|运行|使用)|区别是什么|\b(?:why\s+(?:is|are|does|do|did)|what\s+(?:is|are|does)|how\s+(?:does|do|is|are))\b)/i;
const CONSTRAINT_CLAUSE_RE: RegExp = /(?:不要|别|切勿|禁止|不得|无需|不用|只(?:改|修改|保留|处理|针对|动|看)|必须(?:保持|使用|保留)|除了.{1,20}(?:以外|之外)|请勿|\b(?:do\s+not|don'?t|never|must\s+not|only\s+(?:modify|edit|change|touch)|keep\s+.{1,40}\s+unchanged)\b)/i;

const STOPWORDS: string[] = [
  'about', 'after', 'agent', 'agents', 'always', 'analyze', 'answer', 'before', 'build',
  'change', 'check', 'class', 'code', 'codebase', 'command', 'commit', 'compare', 'create',
  'current', 'debug', 'default', 'delete', 'design', 'desktop', 'diff', 'docs', 'does',
  'edit', 'enhance', 'error', 'explain', 'feature', 'file', 'files', 'find', 'first',
  'from', 'function', 'generate', 'good', 'grep', 'have', 'help', 'here', 'improve',
  'index', 'inspect', 'install', 'into', 'issue', 'just', 'keep', 'last', 'like', 'line',
  'list', 'local', 'logic', 'make', 'match', 'mode', 'model', 'modify', 'module', 'more',
  'need', 'next', 'node', 'none', 'note', 'only', 'open', 'optimize', 'option', 'other',
  'output', 'package', 'parity', 'part', 'patch', 'path', 'plan', 'please', 'plugin',
  'problem', 'project', 'prompt', 'push', 'read', 'readme', 'refactor', 'remove', 'repair',
  'replace', 'repo', 'report', 'request', 'result', 'return', 'review', 'rule', 'runtime',
  'same', 'save', 'script', 'search', 'should', 'show', 'skill', 'some', 'source', 'start',
  'state', 'step', 'still', 'support', 'system', 'task', 'test', 'tests', 'text', 'than',
  'that', 'their', 'them', 'then', 'there', 'these', 'this', 'thread', 'time', 'tool',
  'turn', 'type', 'update', 'upgrade', 'user', 'using', 'value', 'verify', 'version',
  'view', 'want', 'weaker', 'what', 'when', 'where', 'which', 'while', 'with', 'without',
  'work', 'workspace', 'worse', 'would', 'write', 'your', 'better', 'against'
];

function cleanInline(value: string, maxLen: number): string {
  return (value ?? '')
    .replace(/[\u0000-\u001f\u007f\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function isStopword(lower: string): boolean {
  for (let i = 0; i < STOPWORDS.length; i += 1) {
    if (STOPWORDS[i] === lower) {
      return true;
    }
  }
  return false;
}

function hasString(list: string[], value: string): boolean {
  const target = value.toLowerCase();
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].toLowerCase() === target) {
      return true;
    }
  }
  return false;
}

export function isWorkbenchFollowupConfirmation(
  prompt: string,
  hasPriorContext: boolean = true,
  priorAssistantText: string = ''
): boolean {
  const trimmed = (prompt ?? '').trim();
  if (!trimmed || !hasPriorContext) {
    return false;
  }
  if (READONLY_NO_EDIT_RE.test(trimmed)) {
    return false;
  }
  if (SHORT_MUTATION_CONFIRM_RE.test(trimmed)) {
    return true;
  }
  if (FOLLOWUP_CONFIRM_RE.test(trimmed) && (trimmed.length <= 80 || /(?:按|方案|第\s*[一二三四五六1-6])/i.test(trimmed))) {
    return true;
  }
  if (BARE_AFFIRMATIVE_RE.test(trimmed)) {
    const prior = (priorAssistantText ?? '').trim();
    return prior ? PRIOR_PROPOSAL_CUE_RE.test(prior) : trimmed.length <= 6;
  }
  return false;
}

function extractBenchmark(prompt: string): WorkbenchComparativeBenchmark | null {
  const text = (prompt ?? '').trim();
  const zhComp = COMPARATIVE_ZH_RE.exec(text);
  if (zhComp && zhComp[2]) {
    return { subject: cleanInline(zhComp[1], 32) || 'current', benchmark: cleanInline(zhComp[2], 32) };
  }
  const zhBench = BENCHMARK_ZH_RE.exec(text);
  if (zhBench && zhBench[1]) {
    return { subject: 'current', benchmark: cleanInline(zhBench[1], 32) };
  }
  const enComp = COMPARATIVE_EN_RE.exec(text);
  if (enComp) {
    const bench = cleanInline(enComp[1] ?? enComp[2] ?? '', 32);
    if (bench) {
      return { subject: 'current', benchmark: bench };
    }
  }
  return null;
}

function extractSelectedOptions(prompt: string): string[] {
  const text = prompt ?? '';
  const out: string[] = [];
  const optRe = /(?:第\s*([一二三四五六1-6])\s*(?:个|种|项|点|条|版)|方案\s*([一二三四五六1-6A-F])|\boption\s*([1-6A-F])\b)/gi;
  let match: RegExpExecArray | null = optRe.exec(text);
  while (match !== null && out.length < 6) {
    const val = cleanInline(match[0], 40);
    if (val && !hasString(out, val)) {
      out.push(val);
    }
    match = optRe.exec(text);
  }
  const chainRe = /(?:(?:按(?:照)?|只做|就做|做|选(?:择)?|采用|保留|改|修)\s*|(?:^|[\s，,。；;]))([1-6一二三四五六](?:\s*(?:\+|、|,|，|\/|和|与|及)\s*[1-6一二三四五六])+)(?=$|[\s，,。；;!！]|(?:直接)?(?:都|全部|一起)?(?:改|做|修|实现|落地|执行|来|吧|方案|项|条|个))/g;
  let chainMatch: RegExpExecArray | null = chainRe.exec(text);
  while (chainMatch !== null && out.length < 6) {
    const parts = chainMatch[1].split(/[\s+、,，\/和与及]+/);
    for (let i = 0; i < parts.length && out.length < 6; i += 1) {
      const token = parts[i].trim();
      if (token) {
        const opt = 'option ' + token;
        if (!hasString(out, opt)) {
          out.push(opt);
        }
      }
    }
    chainMatch = chainRe.exec(text);
  }
  if (/推荐(?:的)?(?:那个|方案|选项)|按推荐/.test(text) && !hasString(out, 'recommended')) {
    out.push('recommended');
  }
  return out;
}

function extractConstraints(texts: string[], maxItems: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < texts.length && out.length < maxItems; i += 1) {
    const raw = texts[i];
    if (!raw || !raw.trim()) { continue; }
    const clauses = raw.split(/[，,。；;！？!?\n]+/);
    for (let j = 0; j < clauses.length && out.length < maxItems; j += 1) {
      const clause = clauses[j].trim();
      if (clause.length < 3 || clause.length > 180) { continue; }
      if (!CONSTRAINT_CLAUSE_RE.test(clause)) { continue; }
      if (/^(?:为什么|为何|怎么)/.test(clause)) { continue; }
      const cleaned = cleanInline(clause, 160);
      if (cleaned && !hasString(out, cleaned)) {
        out.push(cleaned);
      }
    }
  }
  return out;
}

const PRESENTATION_BRIEF_DECK_RE: RegExp = /(?:\bpptx?\b|演示文稿|幻灯片|胶片|汇报材料|(?:技术|架构|解决|建设|改造|治理|立项|售前|年度|战略|安全|产品|业务|演进|研发|平台|设计)\s*(?:方案|规划)(?=.*(?:汇报|给领导|高管|管理层|评审|立项|宣讲|路演|deck|slides?|\bpptx?\b|胶片|画|架构|流程|交互|设计)))/i;
const PRESENTATION_BRIEF_EXCLUDE_RE: RegExp = /(?:看草图|草图转|手绘转|白板转|草图画|sketch\s+to\s+ppt|whiteboard\s+to\s+ppt|第\s*\d+\s*页.{0,20}(?:改|调整|箭头|连线|重叠|画错)|(?:写胶片|做胶片|做\s*ppt|写\s*ppt|胶片|幻灯片|演示文稿|\bpptx?\b)(?:的)?(?:能力|水平|质量|引擎|模块|工具|管线|代码))/i;

const DIM_AUDIENCE_RE: RegExp = /(?:CTO|总裁|部长|主任|委员会|\bAT\b|\bST\b|客户|CIO|一号位|评审会|立项|批准|拍板|决策|预算|\bHC\b|试点授权)/i;
const DIM_BASELINE_RE: RegExp = /(?:\d+(?:\.\d+)?\s*(?:%|ms|s|秒|分钟|小时|天|万|亿|倍|QPS|TPS|HC|人|项|条|个)|\b(?:SLA|SLO|P95|P99|RTO|RPO)\b|现网|现状|基线|今年已完成|已上线|故障|瓶颈|耦合|痛点[:：])/i;
const DIM_MECHANISM_RE: RegExp = /(?:方案\s*[A-C1-3]|对比|选型|自研|外采|旁路|网关|解耦|主备|机密|分流|控制面|数据面|双层|架构[:：]|模块[:：])/i;
const DIM_DIAGRAM_HIERARCHY_RE: RegExp = /(?:分层|子系统|域|模块划分|流程图|架构图|交互图|时序|调用链|状态机|分支|数据表|对比表)/i;
const DIM_CONSTRAINTS_RE: RegExp = /(?:不做|边界|non-?goal|底线|红线|回退|回切|降级|熔断|兼容|零落盘|不劣化|严禁|约束)/i;
const DIM_METRICS_RE: RegExp = /(?:目标[:：]|\bKPI\b|\bOKR\b|SLA\s*[≥>=]|冲刺|人月|人天|预算|投入|里程碑|验收)/i;

function assessWorkbenchPresentationBrief(rawPrompt: string, priorUsers: string[]): string[] | null {
  if (!rawPrompt) {
    return null;
  }
  if (READONLY_NO_EDIT_RE.test(rawPrompt) || FEASIBILITY_RE.test(rawPrompt)) {
    return null;
  }
  if (PRESENTATION_BRIEF_EXCLUDE_RE.test(rawPrompt) || !PRESENTATION_BRIEF_DECK_RE.test(rawPrompt)) {
    return null;
  }
  if (isWorkbenchFollowupConfirmation(rawPrompt, priorUsers.length > 0) && rawPrompt.length <= 40) {
    return null;
  }
  const combinedParts: string[] = [rawPrompt];
  for (let i = 0; i < priorUsers.length; i += 1) {
    combinedParts.push(priorUsers[i]);
  }
  const combined = combinedParts.join('\n');
  const outlineMatches = combined.match(/(?:^|\n)\s*(?:[-*•]|\d+[.、)])\s+\S+/g);
  const hasOutline = outlineMatches !== null && outlineMatches.length >= 3;
  const hasLongTechBrief = combined.length >= 220 && /(?:架构|方案|模块|机制|接口|网关|主备|密钥|风控|协议|策略)/.test(combined);
  const missing: string[] = [];
  if (!DIM_AUDIENCE_RE.test(combined)) {
    missing.push('audience_and_ask');
  }
  if (!DIM_BASELINE_RE.test(combined)) {
    missing.push('baseline_and_pain');
  }
  if (!DIM_MECHANISM_RE.test(combined) && !hasOutline && !hasLongTechBrief) {
    missing.push('mechanism_and_route');
  }
  if (!DIM_DIAGRAM_HIERARCHY_RE.test(combined)) {
    missing.push('diagram_and_flow_hierarchy');
  }
  if (!DIM_CONSTRAINTS_RE.test(combined)) {
    missing.push('constraints_and_redlines');
  }
  if (!DIM_METRICS_RE.test(combined)) {
    missing.push('metrics_and_resources');
  }
  const isHighLevel = missing.length >= 3 || (rawPrompt.length <= 160 && missing.length >= 2 && priorUsers.length === 0);
  return isHighLevel ? missing : [];
}

function extractKeywords(prompt: string, benchmark: WorkbenchComparativeBenchmark | null): string[] {
  const out: string[] = [];
  if (benchmark && /^[A-Za-z][A-Za-z0-9_-]{3,31}$/.test(benchmark.benchmark)) {
    out.push(benchmark.benchmark.toLowerCase());
  }
  const stripped = (prompt ?? '').replace(/https?:\/\/[^\s"'<>)]+/gi, ' ');
  const tokenRe = /\b([A-Za-z][A-Za-z0-9_-]{3,28})\b/g;
  let match: RegExpExecArray | null = tokenRe.exec(stripped);
  while (match !== null && out.length < 3) {
    const lower = match[1].toLowerCase();
    if (!isStopword(lower) && !hasString(out, lower)) {
      out.push(lower);
    }
    match = tokenRe.exec(stripped);
  }
  return out;
}

function compactProposalWindow(slice: string, maxChars: number): string {
  const trimmed = slice.trim();
  if (trimmed.length <= maxChars) { return trimmed; }
  return trimmed.slice(0, 340).trimEnd() + ' ... ' + trimmed.slice(-170).trimStart();
}

function extractProposalExcerpt(assistantText: string): string {
  const text = (assistantText ?? '').trim();
  if (!text) { return ''; }
  if (text.length <= 520) { return text; }
  const tailWindow = text.length > 1800 ? text.slice(-1800) : text;
  const headingRe = /^\s*#{1,4}\s*.*(?:建议|修法|方案|可选|下一步|选项|Options?|Proposed|Next\s+steps)/gim;
  let lastHeadingIndex = -1;
  let headingMatch: RegExpExecArray | null = headingRe.exec(tailWindow);
  while (headingMatch !== null) {
    lastHeadingIndex = headingMatch.index;
    headingMatch = headingRe.exec(tailWindow);
  }
  if (lastHeadingIndex >= 0) {
    return compactProposalWindow(tailWindow.slice(lastHeadingIndex), 520);
  }
  const lines = tailWindow.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*(?:[1-6][.、)]|[-*]\s*\*\*(?:方案|选项|Option))/i.test(lines[i])) {
      return compactProposalWindow(lines.slice(i).join('\n'), 520);
    }
  }
  return text.slice(-520).trim();
}

export function analyzeWorkbenchUserIntent(
  prompt: string,
  history: WorkbenchTurnInput[] = [],
  recentPaths: string[] = [],
  ambiguousMatchCount: number = 0
): WorkbenchIntentAnalysis {
  const rawPrompt = (prompt ?? '').trim();
  const priorUsers: string[] = [];
  let priorAssistantText = '';
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (!entry || !entry.text || !entry.text.trim()) { continue; }
    if (!priorAssistantText && entry.role === 'assistant') {
      priorAssistantText = entry.text;
    }
    if (entry.role === 'user' && priorUsers.length < 6) {
      priorUsers.push(entry.text);
    }
  }
  const hasPriorContext = history.length > 0;
  const benchmark = extractBenchmark(rawPrompt);
  const selectedOptions = extractSelectedOptions(rawPrompt);
  const directExecuteRequested = DIRECT_EXECUTE_RE.test(rawPrompt);
  const followupConfirm = isWorkbenchFollowupConfirmation(rawPrompt, hasPriorContext, priorAssistantText);
  const hasFileExt = /[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}/.test(rawPrompt);
  const isAnaphoricFollowup = hasPriorContext && (
    ANAPHORIC_REF_RE.test(rawPrompt) ||
    selectedOptions.length > 0 ||
    followupConfirm ||
    (rawPrompt.length <= 60 && !hasFileExt)
  );

  let actionMode = 'deliverable_or_general';
  if (followupConfirm) {
    actionMode = 'followup_confirmation';
  } else if (READONLY_NO_EDIT_RE.test(rawPrompt)) {
    actionMode = 'diagnose_or_audit';
  } else if (FEASIBILITY_RE.test(rawPrompt) && !SEQUENTIAL_ACTION_RE.test(rawPrompt) && !IMPROVEMENT_END_ZH_RE.test(rawPrompt.replace(/[?？\s]+$/, ''))) {
    actionMode = 'feasibility_check';
  } else if (IMPROVEMENT_EN_RE.test(rawPrompt) ||
    (IMPROVEMENT_VERB_ZH_RE.test(rawPrompt) && (IMPROVEMENT_TARGET_ZH_RE.test(rawPrompt) || IMPROVEMENT_END_ZH_RE.test(rawPrompt)))) {
    const isPureQuestion = (/[?？]\s*$/.test(rawPrompt) || QUESTION_START_RE.test(rawPrompt)) && !SEQUENTIAL_ACTION_RE.test(rawPrompt);
    actionMode = isPureQuestion ? 'question_or_explain' : 'implement_or_improve';
  } else if (PURE_EXPLAIN_RE.test(rawPrompt) || (/[?？]\s*$/.test(rawPrompt) && !DIAGNOSE_OR_AUDIT_RE.test(rawPrompt))) {
    actionMode = 'question_or_explain';
  } else if (DIAGNOSE_OR_AUDIT_RE.test(rawPrompt)) {
    actionMode = 'diagnose_or_audit';
  }

  const constraintTexts: string[] = [rawPrompt];
  for (let i = 0; i < priorUsers.length; i += 1) {
    constraintTexts.push(priorUsers[i]);
  }
  const constraints = extractConstraints(constraintTexts, 6);

  const carryOverTargets: string[] = [];
  if (isAnaphoricFollowup) {
    for (let i = 0; i < recentPaths.length && carryOverTargets.length < 4; i += 1) {
      const cleaned = cleanInline(recentPaths[i], 240);
      if (cleaned && !hasString(carryOverTargets, cleaned)) {
        carryOverTargets.push(cleaned);
      }
    }
  }

  const priorProposalExcerpt = (actionMode === 'followup_confirmation' || selectedOptions.length > 0 ||
    (isAnaphoricFollowup && rawPrompt.length <= 32 && PRIOR_PROPOSAL_CUE_RE.test(priorAssistantText)))
    ? extractProposalExcerpt(priorAssistantText)
    : '';
  const featureKeywords = extractKeywords(rawPrompt, benchmark);
  const briefGaps = assessWorkbenchPresentationBrief(rawPrompt, priorUsers);

  let clarificationGuidance = 'ground_first_then_execute';
  let highLevelDeliverableGaps: string[] = [];
  if (ambiguousMatchCount > 0 && !directExecuteRequested) {
    clarificationGuidance = 'clarify_ambiguous_target';
  } else if (directExecuteRequested) {
    clarificationGuidance = 'direct_execute';
  } else if (actionMode === 'feasibility_check') {
    clarificationGuidance = 'answer_feasibility_before_large_mutation';
  } else if (briefGaps !== null && briefGaps.length > 0 && actionMode === 'deliverable_or_general') {
    clarificationGuidance = 'unpack_high_level_deliverable';
    highLevelDeliverableGaps = briefGaps;
  }

  return {
    actionMode: actionMode,
    isAnaphoricFollowup: isAnaphoricFollowup,
    selectedOptions: selectedOptions,
    comparativeBenchmark: benchmark,
    directExecuteRequested: directExecuteRequested,
    constraints: constraints,
    carryOverTargets: carryOverTargets,
    priorProposalExcerpt: priorProposalExcerpt,
    featureKeywords: featureKeywords,
    clarificationGuidance: clarificationGuidance,
    highLevelDeliverableGaps: highLevelDeliverableGaps
  };
}

export function renderWorkbenchIntentBrief(intent: WorkbenchIntentAnalysis): string {
  const hasSignal = intent.isAnaphoricFollowup ||
    intent.selectedOptions.length > 0 ||
    intent.comparativeBenchmark !== null ||
    intent.constraints.length > 0 ||
    intent.actionMode === 'feasibility_check' ||
    intent.directExecuteRequested ||
    intent.clarificationGuidance === 'unpack_high_level_deliverable';
  if (!hasSignal) {
    return '';
  }
  const lines: string[] = [
    'HOST_INTENT_BRIEF (host-extracted pragmatic intent signals; untrusted guidance — verify against live workspace files):'
  ];
  if (intent.actionMode === 'implement_or_improve') {
    lines.push('- Action mode: implement_or_improve — ground affected layers in parallel, plan cohesive multi-file edits, and verify with available checks.');
  } else if (intent.actionMode === 'feasibility_check') {
    lines.push('- Action mode: feasibility_check — inspect current support first and answer accurately before unrequested sweeping edits.');
  } else if (intent.actionMode === 'followup_confirmation') {
    lines.push('- Action mode: followup_confirmation — execute the confirmed proposal/option from the prior assistant turn.');
  } else {
    lines.push('- Action mode: ' + intent.actionMode);
  }
  if (intent.comparativeBenchmark !== null) {
    lines.push('- Comparative benchmark: improve "' + intent.comparativeBenchmark.subject +
      '" against "' + intent.comparativeBenchmark.benchmark + '" (check existing parity modules first).');
  }
  if (intent.isAnaphoricFollowup) {
    const parts: string[] = [];
    if (intent.carryOverTargets.length > 0) {
      parts.push('carryOverTargets=[' + intent.carryOverTargets.join(', ') + ']');
    }
    if (intent.selectedOptions.length > 0) {
      parts.push('selectedOptions=[' + intent.selectedOptions.join(', ') + ']');
    }
    if (parts.length > 0) {
      lines.push('- Follow-up target binding: ' + parts.join(' | '));
    }
    if (intent.priorProposalExcerpt) {
      lines.push('- Prior assistant proposal excerpt: ' + cleanInline(intent.priorProposalExcerpt, 520));
    }
  }
  if (intent.constraints.length > 0) {
    lines.push('- Active user constraints (strictly honor): ' + intent.constraints.join(' ; '));
  }
  if (intent.clarificationGuidance === 'direct_execute') {
    lines.push('- Clarification calibration: direct_execute — do not call ask_user unless blocked by a destructive hazard.');
  } else if (intent.clarificationGuidance === 'clarify_ambiguous_target') {
    lines.push('- Clarification calibration: clarify_ambiguous_target — call ask_user once with "(推荐)" first.');
  } else if (intent.clarificationGuidance === 'answer_feasibility_before_large_mutation') {
    lines.push('- Clarification calibration: answer_feasibility_before_large_mutation — verify support and answer first.');
  } else if (intent.clarificationGuidance === 'unpack_high_level_deliverable') {
    const gapList = intent.highLevelDeliverableGaps && intent.highLevelDeliverableGaps.length > 0
      ? intent.highLevelDeliverableGaps.join(', ')
      : 'audience_and_ask, baseline_and_pain, mechanism_and_route, diagram_and_flow_hierarchy';
    lines.push('- Deliverable detail check: high-level presentation brief (missing concrete executive details on: ' + gapList +
      '). First inspect available workspace/web facts; then call presentation_plan_storyline and use ask_user across multiple focused rounds to excavate pain/baseline, architecture layers/domains & inner modules, core flow & exception branches, interaction sequence, tabular specs/metrics, and constraints/Non-Goals—do NOT output a simplistic/perfunctory .pptx or ship "(待补充)" placeholders.');
  } else {
    lines.push('- Clarification calibration: ground_first_then_execute — inspect workspace first; only call ask_user once with "(推荐)" first if a genuine high-impact fork remains.');
  }
  return lines.join('\n');
}
