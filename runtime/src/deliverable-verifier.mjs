import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { sanitizeOutput } from './runtime-safety-monitor.mjs';
import { crc32 } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { fromBufferPromise } from 'yauzl';
import { MAX_PPTX_BYTES, readPptxMetadataFromFileHandle } from './decision/pptx-metadata.mjs';
import { RECOVERY_LINEAGE_RUN_LIMIT } from './side-effect-step-reconcile.mjs';

const makeOutput = /\b(?:create|generate|produce|export|save|write|deliver|convert|render)\b|\b(?:make|build|draft|prepare|design|develop)(?=\s+(?:a|an|the|my|our|one|new|another|\d+)?\s*(?:[\w-]+\s+){0,3}?(?:pptx?|powerpoint|presentations?|(?:slide\s+)?decks?|slides|short\s+dramas?|micro[- ]?dramas?|videos?|animations?|web\s*pages?|websites?|web\s*apps?|landing\s+pages?|html\s+pages?|mini[- ]?games?|games?|posters?|demos?|prototypes?|dashboards?)\b)|转换为|转换成|转成|转为|整理成|做成|写成|汇总成|改写成|重做成|生成|创建|新建|制作|重做|重写|渲染|编写(?=(?:一个|一份|个)?\s*(?:生成|导出)脚本)|写入|写出|导出|输出|产出|保存为|另存为|交付|(?:做|写|出|整|画|拍|录|编|打造|开发)一?(?:份|个|版|套|部|段|支|张|页|款)|(?:做|写|出|画)(?=\s*(?:pptx?|powerpoint|演示文稿|幻灯片|胶片|PPTX?))/giu;
const prefixPresentationStyleCue = /(?:pptx?|powerpoint|演示文稿|幻灯片|胶片)\s*(?:风格|样式|模板|母版)/iu;
const inputCue = /(?:\b(?:from|based on|using|by reading|read|inspect|about|explaining|summarizing|without changing)\b|基于|根据|参照|读取|使用(?!的)|不要修改|不改动|(?:已有|现有|既有)(?:的)?\s*(?:生成|导出|构建)?脚本|(?:运行|执行|调用)\s*(?:生成|导出|构建)脚本)/iu;
const destinationCue = /(?:\b(?:as|into|named|called|save to|output to)\b|另存为|保存到|保存为|输出到|命名为|文件名为)/giu;
const names = /[`“"']([^`”"'<>|\r\n]+?\.[a-z][a-z0-9]{0,11})[`”"']|((?:[a-z]:[\\/]|[\\/]{1,2})?(?:[\p{L}\p{N}_.@+-]+[\\/])*[\p{L}\p{N}_.@+-]+\.[a-z][a-z0-9]{0,11})(?![\p{Script=Latin}\d_])/giu;
const metadataLabelClause = /^\s*[-*•]?\s*(?:目标任务(?:标题)?|任务标题|原始任务|诊断目标|排查目标|用户补充(?:的)?(?:现场)?现象|现场现象|titleQuery)\s*[:：]/iu;
const documentationRequest = /(?:\b(?:how (?:do|to|can)|why|whether|what\s+if|explain|instructions? (?:on|for)|do not|don't|without|never)\b|如何|怎样|怎么|为什么|为何|是否|有没有|请勿|不要|不用|无需|不必|示例命令|命令示例)/iu;
const presentationKind = /(?:\b(?:pptx?|slide decks?|slides|powerpoint|presentations?)\b|演示文稿|幻灯片|胶片|PPTX?)/iu;
const artifactKind = /(?:微?短剧|短视频|宣传片|宣传视频|介绍视频|演示视频|教学视频|视频|动画|方案图|系统架构图|应用架构图|技术架构图|部署架构图|架构图|部署图|网络拓扑|拓扑图|流程图|泳道图|时序图|数据流图|链路图|状态机图|机制图|网页|网站|前端页面|交互页面|演示页面|单页应用|小游戏|网页游戏|互动游戏|游戏|海报|交互(?:式)?(?:演示|demo|原型)|演示\s*demo|原型页|看板|仪表盘|\b(?:short\s+dramas?|micro[- ]?dramas?|promo\s+videos?|demo\s+videos?|videos?|animations?|(?:architecture|solution|topology|sequence|flow)\s+diagrams?|flowcharts?|web\s*pages?|websites?|web\s*apps?|landing\s+pages?|html\s+pages?|mini[- ]?games?|games?|posters?|interactive\s+demos?|prototypes?|dashboards?)\b)/iu;
const analysisPrefixVerb = /(?:(?:分析|解析|剖析|调研|研究|拆解|梳理|盘点|评估|评测|评审|审查|审计|评价|检视|核查|核对|核验|校验|检查|排查|诊断|定位|追踪|复盘|总结|归纳|概括|对比|比较|解读|解释|说明)(?!报告|结果|结论|文档|总结|内容|数据|清单|表格|意见|建议|说明|摘要|稿)|了解|查看|看看|看一下|看下|查一下|查下|阅读|读取|\b(?:analy[sz]e|analy[sz]ing|investigate|investigating|research|researching|inspect|inspecting|audit|auditing|review|reviewing|evaluate|evaluating|assess|assessing|compare|comparing|contrast|diagnose|diagnosing|debug|debugging|trace|tracing|examine|examining|explain|explaining|describe|describing|summari[sz]e|summari[sz]ing|understand|check|checking|verify|verifying)\b)/giu;
const sequentialTransitionCue = /(?:[,，]|(?:并且|并|然后|接着|顺便|顺手|同时|另外|之后|完成后|完后|完再)(?:请|帮我|直接)?|\b(?:and\s+then|and|then)\b)/iu;
const negatedOrComponentPrefix = /(?:\b(?:script|function|tool|example|instructions?|code|module|service|handler|pipeline|workflow|class|method|component|process|step|stage|logic|system|command|job|task|agent|gate|check|verifier|builder)\s+(?:that|to|which)\s*$|(?:脚本|函数|程序|工具|模块|代码|逻辑|流程|链路|组件|服务|系统|机制|门禁|规则|方法|类|任务|步骤).{0,16}(?:用于|用来|能够|可以|会|如何|怎么|为什么)\s*$|(?:没有|未|未能|无法|不能|不会|没法)\s*$|\b(?:not|doesn't|does\s+not|didn't|did\s+not|cannot|can't|failed\s+to|failing\s+to|unable\s+to|won't|will\s+not|refuses?\s+to)\s*$)/iu;
const attributiveVerbTail = /^\s*(?:的|后|时|中|前|过程|流程|逻辑|原理|机制|链路|代码|源码|实现|失败|报错|异常|错误|问题|卡顿|慢|耗时|日志|结果)/u;
const metaProcessObjectTail = /(?:的\s*(?:[\u4e00-\u9fff]{0,4})?(?:流程|逻辑|原理|机制|链路|过程|步骤|代码|源码|实现|问题|原因|根因|报错|错误|异常|失败|故障|瓶颈|性能|耗时|质量|效果|行为|规则|门禁|策略|方式|方法|情况|现状|差异|区别|风险|架构|设计)|(?:失败|报错|异常|出错|卡顿|乱码|崩了|崩溃|很慢|太慢|没(?:有)?生效|不生效|不工作|打不开|有没有问题)(?:了|吗|的原因|的问题)?|\b(?:fails?|failed|failing|errors?|throws?|crashes?|hangs?|broken|bug|issue|problem|reason|cause|logic|flow|pipeline|mechanism|behavior|behaviour))\s*(?:吗|呢|是什么|在哪里|怎么回事|[?？])*\s*$/iu;
const subjectFileBefore = /(?:关于|针对|对于|有关|介绍|分析|解析|剖析|排查|检查|审查|审计|评审|评估|对比|比较|阅读|读取|\b(?:of|about|regarding|for|on)\b)\s*$/iu;
const subjectFileAfter = /^\s*(?:的\s*(?:[\u4e00-\u9fff]{0,6})?(?:分析|解析|剖析|审查|审计|评审|评估|评测|诊断|排查|复盘|总结|摘要|对比|比较|解读|解释|说明|报告|意见|建议|结论|洞察|方案|问题|原因|根因|流程|逻辑|原理|机制|链路|结构|架构|设计|实现|代码|性能|质量|风险|差异|区别|状态|内容|字段|结果)|(?:中|里|内)的)/u;
const analysisReportHeadZh = /(?:分析|解析|剖析|调研|研究|评估|评测|评审|审查|审计|评价|诊断|排查|复盘|总结|摘要|归纳|概括|对比|比较|解读|解释|说明|结论|建议|意见|洞察|方案|报告|清单|列表|指南|教程|文章|文档)(?:报告|结论|总结|结果|建议|意见|清单|说明|文章)?\s*(?:给我|出来|看看|一下|吧)?\s*$/u;
const analysisTopicBeforeEn = /\b(?:analysis|review|audit|assessment|evaluation|diagnosis|diagnostic|summary|report|comparison|explanation|breakdown|overview|study|investigation|critique|findings|recommendations?)\b.{0,30}\b(?:of|about|for|on|regarding)\b/iu;
const nonDeliverableQuestionOrInspect = /(?:[?？]\s*$|^\s*(?:(?:请|帮我|帮忙|麻烦)?\s*(?:先|再)?\s*)?(?:检查|核验|校验|验证|核查|核对|查看|看看|看一下|看下|查一下|查下|读取|读一下|阅读|分析|解析|剖析|调研|研究|拆解|总结|归纳|概括|梳理|盘点|评估|评测|审查|审计|评审|评价|检视|解读|解释|说明|介绍|了解|回答|列出|比较|对比|排查|诊断|定位|追踪|复盘|修复|修好|修正|提交|推送|合并|拉取|编译|构建|打包|运行|执行|测试|安装)|^\s*(?:please\s+)?(?:check|verify|inspect|read|review|audit|explain|describe|summari[sz]e|analy[sz]e|investigate|research|evaluate|assess|compare|contrast|diagnose|debug|trace|examine|understand|fix|repair|commit|push|merge|pull|build|compile|run|test|install|what\s+is|why\s+|how\s+(?:does|do|is|are|can|to)|can\s+you\s+(?:explain|analy[sz]e|check|review|inspect))\b)/iu;
const freshCreationCue = /(?:(?:重新|再)?(?:制作|生成|创建|新建|产出|重做|重写|开发|打造|搭建|渲染)|(?:做|写|画|拍|录|编|(?<!给)出|整)(?:一|新|另)?(?:个|份|部|套|版|篇|段|支|张|页|款)|\b(?:create|generate|produce|make|build|author|develop|render|write)\s+(?:a|an|the|my|our|one|new|another)\s+)/iu;
const chatOnlyObjectCue = /(?:总结|摘要|分析|说明|解释|回复|回答|问题|建议|意见|评论|评价|审查|审计|评审|评估|评测|诊断|排查|复盘|调研|对比|比较|结论|洞察|方案|报告|计划|规划|路线图|思路|指南|教程|解读|剖析|盘点|梳理|概览|总览|备忘|纪要|清单|列表|诗|诗歌|邮件草稿|文案|话术|范文|作文|征文|文章|散文|记叙文|议论文|读后感|观后感|演讲稿|发言稿|主持稿|心得|体会|周记|日记|故事|提纲|大纲|草稿|书信|信件|\b(?:summary|analysis|explanation|reply|answer|response|review|audit|assessment|evaluation|diagnosis|diagnostic|investigation|research|comparison|conclusion|findings|recommendation|insight|proposal|report|plan|roadmap|guide|overview|breakdown|notes|memo|minutes|comment|list|question|poem|essay|composition|article|speech|outline|draft|letter|story|fix|patch|commit\s+message)\b)/iu;
const concreteNonChatObjectCue = /(?:脚本|工具|程序|插件|播客|音频|视频|短剧|网页|网站|游戏|海报|图表|看板|仪表盘|原型|\b(?:scripts?|tools?|programs?|plugins?|podcasts?|audio|videos?|dramas?|web\s*pages?|websites?|games?|posters?|diagrams?|dashboards?|prototypes?|apps?|bots?|cli|servers?|apis?)\b)\s*$/iu;
const explicitMutationCue = /(?:修复|修好|修正|修改|改动|改一下|改代码|重构|打补丁|新增|添加|删除|移除|替换|更新|提交|推送|合并|拉取|编译|构建|打包|安装|部署|运行(?!流程|逻辑|机制|原理|状态|环境|日志|时)|执行(?!流程|逻辑|路径|链路|顺序|过程|结果|状态|日志|记录|模型|机制|细节|原理)|测试(?!用例|覆盖率|报告|结果|日志|逻辑|框架|文件)|写(?:一个|个)?(?:脚本|测试|单测|函数|类|组件|模块|接口)|\b(?:fix|repair|patch|edit|modify|update|change|refactor|implement|add|remove|delete|commit|push|merge|build|compile|package|install|deploy|run|execute|test)\b)/iu;
const analysisIntentCue = /(?:分析|解析|剖析|调研|研究|拆解|梳理|盘点|评估|评测|评审|审查|审计|评价|检视|核查|核对|核验|校验|检查|排查|诊断|定位|追踪|复盘|总结|归纳|概括|对比|比较|解读|解释|说明|洞察|了解|查看|看看|看一下|看下|查一下|查下|\b(?:analy[sz]e|analy[sz]ing|analysis|investigate|investigating|investigation|research|researching|inspect|inspecting|audit|auditing|review|reviewing|evaluate|evaluating|evaluation|assess|assessing|assessment|compare|comparing|comparison|contrast|diagnose|diagnosing|diagnosis|diagnostic|trace|tracing|examine|examining|explain|explaining|explanation|describe|summari[sz]e|summary|understand|check|checking|verify|verifying|findings|insights?)\b)/iu;
const READONLY_EXECUTION_PROFILES = new Set(['workspace-readonly', 'external-lookup', 'mixed-source-readonly']);
const NON_DELIVERABLE_TASK_INTENTS = new Set(['analysis', 'inspect', 'query', 'readonly', 'diagnostics']);
const buildArtifactObjectCue = /^\s*(?:(?:一个|一份|一下|新版|新的|最新的|可运行的)\s*)*(?:(?:本|这个|当前|该)?(?:项目|仓库|应用|桌面|客户端|软件|程序)(?:的)?\s*)?(?:(?:windows|win(?:32|64)?|macos|darwin|linux|x64|x86_64|arm64|aarch64|release|debug|nsis|msi|wix|dmg|appimage|deb|rpm|tauri|桌面|本地|正式|发行|最新)(?:版)?\s*){0,4}(?:安装包|安装程序|可执行文件|可执行程序|二进制(?:文件)?|发行包|构建产物|编译产物|\b(?:installers?|setup(?:\.exe)?|exe|msi|nsis|dmg|deb|rpm|appimage|binar(?:y|ies)|executables?|build\s+artifacts?|bundles?)\b)\s*$/iu;
const verificationSidecarPath = /(?:^|\/)\.codex-tmp\/|\.(?:verify|check|audit|lint|test-report)\.json$|\.(?:log|tmp)$/iu;
const deliverableFilePath = /\.(?:mp4|webm|mov|mkv|avi|mp3|wav|ogg|m4a|html?|svg|png|jpe?g|webp|gif|pdf|pptx?|docx?|xlsx?|csv|tsv|md|txt)$/iu;
const deliverableDirPath = /(?:^|\/)(?:docs|artifacts|output|outputs|deliverables|dist|public|slides|demos?)\//iu;
const staleReuseWording = /(?:(?:已有|已存在|已经存在|之前(?:已|已经)?(?:做过|生成|制作|产出|创建|完成|渲染)|工作区里?(?:已有|这部|已有现成|已经存在)|现成(?:的)?(?:产物|交付|成片|文件)|直接交付|无需(?:重新|再次)?(?:生成|制作|重做|渲染|修改|变更)|校验通过.{0,30}(?:完成|交付)|已完成并核验)|(?:already\s+(?:exists?|generated|created|built|rendered|completed|present)|existing\s+(?:artifact|deliverable|file)s?\s+(?:already\s+)?(?:satisf|pass|verified)|no\s+(?:changes?|rebuild|regeneration)\s+needed))/iu;
const userReuseConfirmation = /(?:仅(?:复核|核验|验证|查看|保留|复用|检查)|不用重(?:做|新|写|渲|建)|无需重(?:做|新|写|渲|建)|不需要重(?:做|新|写|渲|建)|保持(?:现|原)有(?:不变)?|直接(?:复用|使用)(?:已有|现有|旧)|reuse\s+existing|keep\s+existing|verify\s+only|no\s+need\s+to\s+(?:recreate|rebuild|rerender))/iu;
const numberToken = '(\\d+|[一二两三四五六七八九十百]+)';

function quantity(token) {
  if (/^\d+$/u.test(token)) return Number(token);
  const values = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  let total = 0, digit = 0;
  for (const c of token) {
    if (c === '十' || c === '百') {
      total += (digit || 1) * (c === '十' ? 10 : 100);
      digit = 0;
    } else digit = values[c];
  }
  return total + digit;
}

function isSubordinateToAnalysis(prefix) {
  let lastEnd = -1;
  for (const match of prefix.matchAll(analysisPrefixVerb)) {
    lastEnd = match.index + match[0].length;
  }
  if (lastEnd < 0) return false;
  return !sequentialTransitionCue.test(prefix.slice(lastEnd));
}

function outputPaths(clause) {
  const cues = [...clause.matchAll(destinationCue)];
  const hasExplicitDestination = cues.length > 0;
  const tail = hasExplicitDestination ? clause.slice(cues.at(-1).index + cues.at(-1)[0].length) : clause;
  const outputs = tail.split(inputCue, 1)[0];
  const paths = [];
  let previousEnd;
  for (const match of outputs.matchAll(names)) {
    if (!hasExplicitDestination) {
      const before = outputs.slice(0, match.index);
      const after = outputs.slice(match.index + match[0].length);
      if (subjectFileBefore.test(before) || subjectFileAfter.test(after)) continue;
    }
    const gap = previousEnd === undefined ? '' : outputs.slice(previousEnd, match.index).replace(/（[^（）]*）|\([^()]*\)/gu, '');
    if (previousEnd !== undefined && !/^[\s,，、]*(?:(?:and|also|和|与|以及|及)\s*)*[\s,，、]*$/iu.test(gap)) break;
    paths.push((match[1] ?? match[2]).replaceAll('\\', '/').replace(/^\.\//u, ''));
    previousEnd = match.index + match[0].length;
  }
  return paths;
}

function slideRequirements(prompt) {
  const range = new RegExp(numberToken + '\\s*(?:[-–—~至到]|to)\\s*' + numberToken + '\\s*(?:页|张(?:幻灯片)?|slides?\\b)', 'iu').exec(prompt);
  const count = new RegExp('(?:(至少|不少于|至多|不超过|at least|at most)\\s*)?' + numberToken + '\\s*[- ]?\\s*(?:页|张(?:幻灯片)?|slides?\\b)', 'iu').exec(prompt);
  let min, max;
  if (range) { min = quantity(range[1]); max = quantity(range[2]); }
  else if (count && !/第\s*$/u.test(prompt.slice(0, count.index))) {
    const n = quantity(count[2]);
    if (!/至多|不超过|at most/iu.test(count[1] ?? '')) min = n;
    if (!/至少|不少于|at least/iu.test(count[1] ?? '')) max = n;
  }
  const source = '(?:来源|参考(?:资料|文献)|数据出处|sources?|references?|bibliography|citations?)';
  const last = new RegExp('(?:最后一?页|末页|尾页|(?:final|last|closing) slide|end with)[^。；;\\n]{0,70}' + source + '|' + source + '[^。；;\\n]{0,40}(?:on the (?:last|final) slide|放在末页)', 'iu').test(prompt);
  const lastClause = /(?:最后一?页|末页|尾页|(?:final|last|closing) slide)[^。；;\n]{0,180}/iu.exec(prompt)?.[0] ?? '';
  const requirePath = /(?:仓库|源码|原始|文件)[^。；;\n]{0,12}路径|(?:repository|repo|source file) paths?/iu.test(lastClause);
  const requireUrl = /(?:URL|网址|链接|https? links?)/iu.test(lastClause);
  const sourcePage = last || new RegExp(source + '\\s*(?:页|slide)|(?:slide|页).{0,12}' + source, 'iu').test(prompt);
  return { min, max, sourcePage: last || requirePath || requireUrl ? 'last' : sourcePage ? 'any' : undefined, requirePath, requireUrl };
}

export function isFreshCreationPrompt(prompt) {
  const cleaned = String(prompt ?? '').replace(/```[\s\S]*?```/gu, '').trim();
  if (!cleaned || /[?？]\s*$/u.test(cleaned)) return false;
  for (const clause of cleaned.split(/[。；;！？\n]|(?<=\w)\.\s+/u)) {
    const trimmed = clause.trim();
    if (!trimmed || metadataLabelClause.test(trimmed)) continue;
    const match = freshCreationCue.exec(trimmed);
    if (!match) continue;
    const prefix = trimmed.slice(0, match.index);
    if (documentationRequest.test(prefix)
      || negatedOrComponentPrefix.test(prefix)
      || isSubordinateToAnalysis(prefix)) continue;
    if (nonDeliverableQuestionOrInspect.test(trimmed) && !sequentialTransitionCue.test(prefix)) continue;
    const tail = trimmed.slice(match.index + match[0].length).split(inputCue, 1)[0];
    if (attributiveVerbTail.test(tail) || metaProcessObjectTail.test(tail)) continue;
    if (buildArtifactObjectCue.test(tail)) continue;
    const headTail = tail.split(/\b(?:of|about|for|on|regarding)\b/iu, 1)[0].trim();
    if (chatOnlyObjectCue.test(headTail) && !concreteNonChatObjectCue.test(headTail)) continue;
    return true;
  }
  return false;
}

export function isAnalysisPrompt(prompt) {
  const cleaned = String(prompt ?? '').replace(/```[\s\S]*?```/gu, '').trim();
  if (!cleaned) return false;
  const body = cleaned
    .split(/\r?\n/u)
    .filter((line) => !metadataLabelClause.test(line))
    .join('\n')
    .trim();
  if (!body) return false;
  return analysisIntentCue.test(body);
}

export function classifyTaskDeliverableIntent(prompt) {
  const cleaned = String(prompt ?? '').replace(/```[\s\S]*?```/gu, '').trim();
  const specs = requestedDeliverables(cleaned);
  if (specs.length > 0) {
    return {
      intent: 'deliverable',
      skipDeliverableCheck: false,
      specs,
      checkStaleReuse: false,
      reasonCode: 'EXPLICIT_DELIVERABLE_REQUEST'
    };
  }
  const freshCreation = isFreshCreationPrompt(cleaned);
  const analysisIntent = isAnalysisPrompt(cleaned);
  const textWithoutNames = cleaned.replace(names, ' ');
  if (analysisIntent && !freshCreation && !explicitMutationCue.test(textWithoutNames)) {
    return {
      intent: 'analysis',
      skipDeliverableCheck: true,
      specs: [],
      checkStaleReuse: false,
      reasonCode: 'ANALYSIS_INTENT_SKIP_DELIVERABLE'
    };
  }
  if (freshCreation) {
    return {
      intent: 'deliverable',
      skipDeliverableCheck: false,
      specs: [],
      checkStaleReuse: true,
      reasonCode: 'FRESH_CREATION_REQUEST'
    };
  }
  return {
    intent: 'general',
    skipDeliverableCheck: true,
    specs: [],
    checkStaleReuse: false,
    reasonCode: 'NO_DELIVERABLE_REQUESTED'
  };
}

const isVerificationSidecar = (filePath) => verificationSidecarPath.test(key(filePath));
const isLikelyDeliverableFile = (filePath) => {
  const normalized = key(filePath);
  return deliverableFilePath.test(normalized) || deliverableDirPath.test(normalized);
};
const userConfirmedExistingReuse = (clarificationAnswers = []) => (Array.isArray(clarificationAnswers) ? clarificationAnswers : [])
  .some((item) => typeof item?.answer === 'string' && userReuseConfirmation.test(item.answer));

// A file mentioned for reading is input. Only an explicit creation/output clause
// supplies mandatory targets. Executor text can locate a file but cannot prove it.
export function requestedDeliverables(prompt) {
  const paths = new Set();
  const formats = new Map();
  const deckRequirements = new Map();
  let artifactLabel;
  let activeDecks = [];
  const appendRules = text => {
    // Strip input descriptions and file names before interpreting slide counts
    // or source-slide requirements. Keep separate output clauses in order.
    const rules = text.split(/[,，]/u).map(part => part.split(inputCue, 1)[0])
      .join(' ').replace(names, ' ');
    for (const key of activeDecks) deckRequirements.set(key, (deckRequirements.get(key) ?? '') + ' ' + rules);
  };
  const strippedPrompt = String(prompt ?? '').replace(/```[\s\S]*?```/gu, '');
  const promptIsQuestion = /[?？]\s*$/u.test(strippedPrompt.trim());
  for (const clause of strippedPrompt.split(/[。；;！？\n]|(?<=\w)\.\s+/u)) {
    if (metadataLabelClause.test(clause)) continue;
    // In 已有生成脚本 and 新建生成脚本, 生成 describes the script. Keep
    // the outer creation verb (if any) and the name in its object.
    const commands = [...clause.matchAll(makeOutput)].filter(match => {
      if (!['生成', '导出'].includes(match[0]) || !/^\s*脚本/u.test(clause.slice(match.index + match[0].length))) return true;
      return !/(?:已有|现有|既有|运行|执行|调用|使用|新建|创建|生成|制作|编写|写一个|写个)(?:的|一个|一份|个)?\s*$/u.test(clause.slice(0, match.index));
    });
    if (!commands.length && !/^\s*(?:the (?:input|source)|输入|原始材料|原文)/iu.test(clause)) appendRules(clause);
    for (const [i, match] of commands.entries()) {
      const prefix = clause.slice(0, match.index);
      if (documentationRequest.test(prefix)
        || negatedOrComponentPrefix.test(prefix)
        || isSubordinateToAnalysis(prefix)) continue;
      let tail = clause.slice(match.index + match[0].length, commands[i + 1]?.index);
      if (attributiveVerbTail.test(tail)) continue;
      if (/^convert$/iu.test(match[0])) {
        const target = /\b(?:to|into)\b\s+(.+)$/iu.exec(tail);
        if (!target) continue;
        tail = target[1];
      }
      if (/^\s*(?:a |an |the )?(?:script|function|tool|example|instructions?)\s+(?:that|to|which)\b|^(?:一个|一段|个)?(?:脚本|函数|程序|工具)[，,\s]*(?:用于|用来|能够|可以)/iu.test(tail)) continue;
      const hasDestinationCue = destinationCue.test(tail);
      destinationCue.lastIndex = 0;
      if (!hasDestinationCue && metaProcessObjectTail.test(tail.split(inputCue, 1)[0])) continue;
      const named = outputPaths(tail);
      for (const path of named) paths.add(path);
      activeDecks = named.filter(path => extname(path).toLowerCase() === '.pptx');
      const object = tail.split(inputCue, 1)[0].replace(names, ' ');
      const formatNames = new Set();
      const presMatch = presentationKind.exec(object);
      const presBefore = presMatch ? object.slice(0, presMatch.index) : '';
      const presIsTopic = Boolean(presMatch) && (
        /(?:关于|针对|对于|有关)\s*$/iu.test(presBefore)
        || (/(?:介绍|解释)\s*$/iu.test(presBefore)
          && /(?:的|中|里).*?(?:分析|解析|调研|评估|审查|审计|诊断|排查|总结|对比|解读|解释|说明|报告|问题|流程|逻辑|原理|机制|结构|代码|质量|性能)\s*$/u.test(clause.slice(match.index + match[0].length)))
        || analysisTopicBeforeEn.test(presBefore)
      );
      if ((presMatch && !presIsTopic)
        || (/\bdeck\b/iu.test(object) && /\bslides?\b/iu.test(tail))
        || (named.length === 0 && prefixPresentationStyleCue.test(prefix))) formatNames.add('pptx');
      for (const token of object.matchAll(/\b(json|csv|tsv|txt|md|pdf|docx|xlsx|excel|word|html|svg|mp4|webm)\b/giu)) {
        const term = token[1].toLowerCase();
        const after = object.slice(token.index + term.length);
        const before = object.slice(0, token.index);
        if (analysisTopicBeforeEn.test(before)) continue;
        if (/(?:关于|针对|对于|有关)\s*$/iu.test(before)) continue;
        const fileNoun = /^\s*(?:files?\b|documents?\b|reports?\b|workbooks?\b|spreadsheets?\b|pages?\b|videos?\b|diagrams?\b|文件|文档|报告|工作簿|表格|页面|网页|视频|短剧|成片|动画|图|图表|架构图|流程图|矢量图)/iu.test(after);
        const listEnd = /^\s*(?:$|[,.，。]|各一[份个]|and\b|和|与)/iu.test(after);
        if (!fileNoun && (!listEnd || /(?:介绍|解释|关于|\b(?:about|for))\s*$/iu.test(before))) continue;
        if (term === 'word' && !fileNoun) continue;
        formatNames.add(term === 'excel' ? 'xlsx' : term === 'word' ? 'docx' : term);
      }
      for (const format of formatNames) {
        const noun = format === 'pptx' ? '(?:pptx?|presentations?|(?:slide\\s+)?decks?|演示文稿|幻灯片|胶片)' : format === 'xlsx' ? '(?:xlsx|excel)' : format;
        const count = new RegExp(numberToken + '\\s*(?:个|份)?\\s*' + noun, 'iu').exec(object);
        formats.set(format, Math.max(formats.get(format) ?? 1, count ? quantity(count[1]) : 1));
        if (format === 'pptx' && !activeDecks.length) activeDecks.push('.pptx');
      }
      if (!promptIsQuestion && (!nonDeliverableQuestionOrInspect.test(clause.trim()) || sequentialTransitionCue.test(prefix))
        && named.length === 0 && formatNames.size === 0 && !artifactLabel) {
        const artifactMatch = artifactKind.exec(object);
        if (artifactMatch) {
          const artBefore = object.slice(0, artifactMatch.index);
          const artAfter = object.slice(artifactMatch.index + artifactMatch[0].length);
          const artIsTopic = (/(?:的|中|里)/u.test(artAfter) && analysisReportHeadZh.test(artAfter))
            || analysisTopicBeforeEn.test(artBefore);
          if (!artIsTopic) artifactLabel = artifactMatch[0].trim();
        }
      }
      appendRules(tail);
    }
  }
  const specs = [...paths].map(path => ({ path, ...(extname(path).toLowerCase() === '.pptx'
    ? { presentation: slideRequirements(deckRequirements.get(path) ?? '') } : {}) }));
  for (const [format, count] of formats) {
    const extension = '.' + format;
    const named = specs.filter(spec => spec.path?.toLowerCase().endsWith(extension)).length;
    if (count > named) specs.push({ extension, count, ...(format === 'pptx' ? { presentation: slideRequirements(deckRequirements.get(extension) ?? '') } : {}) });
  }
  if (specs.length === 0 && artifactLabel) {
    specs.push({ kind: 'artifact', label: artifactLabel });
  }
  return specs;
}

const key = value => String(value ?? '').replaceAll('\\', '/').replace(/^\.\//u, '');
const samePath = (a, b) => process.platform === 'win32' ? key(a).toLowerCase() === key(b).toLowerCase() : key(a) === key(b);
const sameFile = (a, b) => b?.isFile() && ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].every(k => a[k] === b[k]);
const checked = (id, status, message, evidence = [], extra = {}) => ({ id, status, message, evidence, ...extra });
const escapeRegex = value => String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function parseVersionedDeliverableStem(path) {
  const normalized = key(path);
  const ext = extname(normalized).toLowerCase();
  if (!['.pptx', '.mp4', '.webm', '.html', '.svg', '.png'].includes(ext)) return undefined;
  const withoutExt = normalized.slice(0, -ext.length);
  const match = /^(.*?)([-_])v(\d+)$/iu.exec(withoutExt);
  if (match && match[1] && !/[\\/]$/u.test(match[1])) {
    return { stem: match[1], ext, version: Math.max(1, Number.parseInt(match[3], 10)) };
  }
  return { stem: withoutExt, ext, version: 1 };
}

function versionedDeliverableSiblings(targetPath, candidatePaths) {
  const base = parseVersionedDeliverableStem(targetPath);
  if (!base) return [];
  const pattern = new RegExp(`^${escapeRegex(base.stem)}[-_]v(\\d+)${escapeRegex(base.ext)}$`, process.platform === 'win32' ? 'iu' : 'u');
  return candidatePaths
    .map(path => {
      const normalized = key(path);
      const match = pattern.exec(normalized);
      if (!match) return undefined;
      const version = Number.parseInt(match[1], 10);
      return Number.isSafeInteger(version) && version > base.version ? { path: normalized, version } : undefined;
    })
    .filter(Boolean)
    .sort((a, b) => b.version - a.version)
    .map(item => item.path);
}

async function validateOfficeMainPart(bytes, extension) {
  const isWord = extension === '.docx';
  const part = isWord ? 'word/document.xml' : 'xl/workbook.xml';
  const rootName = isWord ? 'document' : 'workbook';
  const xmlKind = isWord ? 'wordprocessingml' : 'spreadsheetml';
  const zip = await fromBufferPromise(bytes, { strictFileNames: true });
  try {
    if (zip.entryCount > 8192) throw new Error('Office package size limit');
    const names = new Set();
    let mainPart;
    for await (const entry of zip.eachEntry()) {
      if (names.has(entry.fileName)) throw new Error('Duplicate package part');
      names.add(entry.fileName);
      if (entry.fileName === part) mainPart = entry;
    }
    if (!names.has('[Content_Types].xml') || !names.has('_rels/.rels') || !mainPart
      || mainPart.uncompressedSize > 4 * 1024 * 1024) throw new Error('Unsupported Office package');
    const chunks = [];
    let length = 0;
    for await (const chunk of await zip.openReadStreamPromise(mainPart)) {
      length += chunk.length;
      if (length > mainPart.uncompressedSize) throw new Error('Invalid part length');
      chunks.push(chunk);
    }
    const data = Buffer.concat(chunks);
    if (crc32(data) !== mainPart.crc32) throw new Error('Invalid part checksum');
    let root;
    const parser = new SaxesParser({ xmlns: true });
    parser.on('doctype', () => { throw new Error('Unexpected doctype'); });
    parser.on('opentag', tag => { root ??= tag; });
    parser.write(new TextDecoder('utf-8', { fatal: true }).decode(data)).close();
    if (root?.local !== rootName || ![ 'http://schemas.openxmlformats.org/' + xmlKind + '/2006/main',
      'http://purl.oclc.org/ooxml/' + xmlKind + '/main' ].includes(root.uri)) throw new Error('Invalid Office document root');
  } finally { zip.close(); }
}

// resolveFile applies the host's active workspace and protected-path policy both
// before and after reading. No host path or file text goes in the check report.
async function inspect(path, resolveFile, inspectFormat) {
  const target = await resolveFile(path);
  if (!target) return undefined;
  const file = await open(target.absolutePath, 'r');
  try {
    const before = await file.stat();
    if (!sameFile(before, target.metadata)) return undefined;
    const extension = extname(path).toLowerCase();
    const parse = inspectFormat && ['.json', '.pptx', '.docx', '.xlsx', '.pdf'].includes(extension);
    const bufferForParse = parse && extension !== '.pptx';
    const chunks = [];
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      hash.update(chunk);
      size += chunk.length;
      if (bufferForParse && before.size <= MAX_PPTX_BYTES && size <= before.size) chunks.push(chunk);
    }
    if (size !== before.size || !sameFile(before, await file.stat())
      || !sameFile(before, (await resolveFile(path))?.metadata)) return undefined;
    const identity = process.platform === 'win32' ? target.absolutePath.toLowerCase() : target.absolutePath;
    const result = { path, identity, size, digest: 'sha256:' + hash.digest('hex'), created: before.birthtimeMs, modified: before.mtimeMs };
    if (parse) {
      if (size > MAX_PPTX_BYTES) return { ...result, unverifiable: true };
      try {
        if (extension === '.pptx') result.deck = await readPptxMetadataFromFileHandle(file, size, { includeSlideText: true, includeSourceLinks: true });
        else {
          const bytes = Buffer.concat(chunks);
          if (extension === '.json') JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
          else if (extension === '.pdf') {
            const trailer = /startxref\s+(\d+)\s+%%EOF\s*$/u.exec(bytes.subarray(-4096).toString('latin1'));
            if (!/^%PDF-\d\.\d/u.test(bytes.subarray(0, 16).toString('latin1')) || !trailer || Number(trailer[1]) >= size) throw new Error('Invalid PDF envelope');
          } else await validateOfficeMainPart(bytes, extension);
        }
      } catch { result.invalid = true; }
    }
    return result;
  } finally { await file.close(); }
}

async function sourceSlide(text, requirements, resolveFile) {
  if (requirements.requireUrl || requirements.requirePath) {
    const urls = /https?:\/\/[^\s<>“”「」【】。，；、）)]+/giu;
    if (requirements.requireUrl && ![...text.matchAll(urls)].some(([value]) => {
      try {
        const url = new URL(value);
        return !url.username && !url.password && /\.[a-z]{2,}$/iu.test(url.hostname)
          && !/(?:^|\.)(?:example\.(?:com|net|org)|test|invalid|localhost)$/iu.test(url.hostname);
      } catch { return false; }
    })) return false;
    if (requirements.requirePath) {
      const matches = text.replace(urls, ' ').matchAll(/(?:^|[\s`「【（(:：])((?:[\w@.+-]+[\\/])*[\w@+-]+\.[a-z][\w-]*)(?=$|[\s`」】）),.，。；;:：])/giu);
      let exists = false;
      for (const [, path] of matches) {
        if (path.split(/[\\/]/u).includes('..')) continue;
        try { if ((await resolveFile(path))?.metadata?.isFile()) { exists = true; break; } } catch { /* Unavailable reference. */ }
      }
      if (!exists) return false;
    }
    return true;
  }
  const heading = /(?:sources?|references?|bibliography|citations?|参考(?:资料|文献)|(?:数据|资料)?来源|数据出处)/iu.exec(text);
  if (!heading) return false;
  const entry = text.slice(heading.index + heading[0].length).replace(/^[\p{P}\s]+/u, '');
  return /[\p{L}\p{N}]{2}/u.test(entry) && !/^(?:TBD|TODO|N\/A|none|待补充|待填写|暂无|无)(?:[.。\s]|$)/iu.test(entry);
}

// Only receipts attached to the exact resumed goal and checkpoint chain can
// stand in for this run's invocation. Every returned digest is re-read below.
export function checkpointDeliverables({ events = [], sourceRunId, checkpointDigest, threadId, goalDigest, onGeneratedFile }) {
  const facts = new Map();
  const visited = new Set();
  const payload = event => event.payload?.payload ?? event.payload ?? {};
  const validDigest = digest => /^sha256:[a-f0-9]{64}$/u.test(digest ?? '');
  const add = (path, digest) => {
    if (typeof path === 'string' && path.length && path.length <= 1024 && validDigest(digest)
      && !facts.has(key(path))) facts.set(key(path), { path, digest });
  };
  while (sourceRunId && validDigest(checkpointDigest) && !visited.has(sourceRunId) && visited.size < RECOVERY_LINEAGE_RUN_LIMIT) {
    visited.add(sourceRunId);
    const run = events.filter(event => event.runId === sourceRunId);
    const creations = run.filter(event => event.kind === 'TaskRunCreated');
    const creation = creations.length === 1 && payload(creations[0]);
    if (!creation || creation.promptDigest !== goalDigest || creation.requestedMode !== 'CONTROLLED') break;
    const checkpointIndex = run.findIndex(event => event.kind === 'ThreadCheckpointCommitted' && payload(event).threadId === threadId
      && payload(event).checkpointDigest === checkpointDigest && payload(event).checkpoint?.runId === sourceRunId);
    if (checkpointIndex <= run.indexOf(creations[0])) break;
    for (const event of run.slice(run.indexOf(creations[0]) + 1, checkpointIndex).reverse()) {
      const data = payload(event);
      if (event.kind === 'TaskFileWritten' && ['file.write', 'file.patch', 'presentation.build', 'presentation.patch', 'diagram.build', 'diagram.patch', 'drama.build', 'drama.patch'].includes(data.name) && validDigest(data.outputDigest)) add(data.path, data.contentDigest);
      if (event.kind === 'DeliverableFileVerified' && data.goalDigest === goalDigest) add(data.path, data.contentDigest);
      if (event.kind === 'BuildTestProcessObserved' && data.receipt?.exitCode === 0 && !data.receipt.aborted && !data.receipt.timedOut) {
        for (const file of data.receipt.artifacts ?? []) if (file.disposition === 'GENERATED') {
          add(file.path, file.sha256);
          if (typeof file.path === 'string' && validDigest(file.sha256)) onGeneratedFile?.(file.path, file.sha256);
        }
      }
    }
    sourceRunId = creation.sourceRunId;
    checkpointDigest = creation.sourceCheckpointDigest;
  }
  return [...facts.values()];
}

export async function prepareDeliverableVerification({
  prompt,
  declaredSpecs,
  taskIntent,
  executionProfile,
  skipDeliverableCheck = false,
  resolveFile,
  startedAtMs,
  recoveredFiles = [],
  recordFile
}) {
  const skipByIntent = skipDeliverableCheck === true
    || NON_DELIVERABLE_TASK_INTENTS.has(String(taskIntent ?? '').toLowerCase())
    || READONLY_EXECUTION_PROFILES.has(String(executionProfile ?? '').toLowerCase());
  const classified = Array.isArray(declaredSpecs) || skipByIntent
    ? undefined
    : classifyTaskDeliverableIntent(prompt);
  const specs = skipByIntent
    ? []
    : Array.isArray(declaredSpecs)
      ? declaredSpecs
      : classified?.skipDeliverableCheck
        ? []
        : (classified?.specs ?? []);
  const checkStaleReuse = !skipByIntent
    && !Array.isArray(declaredSpecs)
    && specs.length === 0
    && classified?.checkStaleReuse === true;
  const promptPaths = [...String(prompt ?? '').matchAll(names)].map(match => key(match[1] ?? match[2]));
  const baseline = new Map();
  for (const { path } of specs) {
    if (path) baseline.set(key(path), await inspect(path, resolveFile, false).catch(() => undefined));
  }
  return async ({ actions = [], receipts = [], answer = '', clarificationAnswers = [], onProcessArtifact, onVerifiedFile, onVerifiedPresentation } = {}) => {
    if (!specs.length && !checkStaleReuse) return [];
    const reuseConfirmed = userConfirmedExistingReuse(clarificationAnswers);
    const writes = actions.filter(a => a.state === 'SUCCEEDED' && a.invocationAttempted !== false);
    const fileWrites = writes
      .filter(a => ['file.write', 'file.patch', 'presentation.build', 'presentation.patch', 'diagram.build', 'diagram.patch', 'drama.build', 'drama.patch'].includes(a.name) && a.contentDigest && a.path)
      .flatMap(a => [
        a,
        ...(Array.isArray(a.companionFiles)
          ? a.companionFiles
              .filter(c => typeof c?.path === 'string' && c.path && typeof c?.contentDigest === 'string' && c.contentDigest)
              .map(c => ({ name: a.name, path: c.path, contentDigest: c.contentDigest }))
          : [])
      ]);
    const recorded = receipts.filter(r => r.exitCode === 0 && !r.aborted && !r.timedOut).flatMap(r => r.artifacts ?? []);
    const windows = writes.filter(a => ['shell.execute', 'test.execute'].includes(a.name) && a.processWindow)
      .map(a => a.processWindow);
    const reported = [...String(answer).matchAll(names)].map(match => key(match[1] ?? match[2]));
    const latestWrites = [...fileWrites].reverse().map(a => key(a.path));
    const latestRecorded = [...recorded].reverse().map(a => key(a.path));
    const writtenPathSet = new Set([...latestWrites, ...latestRecorded]);
    const reportedWritten = reported.filter(path => writtenPathSet.has(path));
    const candidates = [...new Set([
      ...reportedWritten,
      ...latestWrites,
      ...latestRecorded,
      ...recoveredFiles.map(a => key(a.path)),
      ...reported
    ])];
    const hasProcessWrite = (file, allowInPlaceOverwrite = false) => {
      const changed = baseline.has(key(file.path))
        ? baseline.get(key(file.path))?.digest !== file.digest
        : (allowInPlaceOverwrite ? (file.created >= startedAtMs || file.modified >= startedAtMs) : file.created >= startedAtMs);
      return changed && windows.some(w => Number.isFinite(w.startedAtMs) && Number.isFinite(w.endedAtMs)
        && w.startedAtMs >= startedAtMs && file.modified >= w.startedAtMs - 1 && file.modified < w.endedAtMs + 1);
    };
    const isFreshForPath = (path, file, allowInPlaceOverwrite = false) => {
      const receipt = fileWrites.some(a => samePath(a.path, path) && a.contentDigest === file.digest)
        || recorded.some(a => samePath(a.path, path) && a.sha256 === file.digest && a.disposition === 'GENERATED');
      const processWrite = hasProcessWrite(file, allowInPlaceOverwrite);
      const recovered = recoveredFiles.some(a => samePath(a.path, path) && a.digest === file.digest);
      return { receipt, processWrite, fresh: receipt || processWrite, recovered };
    };
    if (checkStaleReuse) {
      if (reuseConfirmed) return [];
      if (writes.some(a => ['skill.create', 'skill.update', 'skill.delete', 'memory.write', 'memory.update', 'memory.retract', 'schedule.create', 'schedule.update', 'schedule.delete'].includes(a.name))) return [];
      const primaryCandidates = candidates.filter(path => !isVerificationSidecar(path));
      const staleFiles = [];
      const staleEvidence = [];
      for (const path of primaryCandidates) {
        const file = await inspect(path, resolveFile, false).catch(() => undefined);
        if (!file) continue;
        const status = isFreshForPath(path, file, true);
        if (status.fresh || status.recovered) return [];
        const citedInAnswer = reported.some(item => samePath(item, path));
        const mentionedInPrompt = promptPaths.some(item => samePath(item, path));
        if (citedInAnswer && !mentionedInPrompt
          && (isLikelyDeliverableFile(path) || staleReuseWording.test(String(answer)))) {
          staleFiles.push(path);
          staleEvidence.push(file.digest);
        }
      }
      if (!staleFiles.length) return [];
      return [checked(
        'deliverable-stale-reuse',
        'FAIL',
        `仅检查或引用了工作区已有历史产物（${staleFiles.slice(0, 3).join('、')}），本次创作/制作任务尚未实际写入或新生成任何交付文件`,
        staleEvidence.slice(0, 4),
        { staleReuse: true }
      )];
    }
    const checks = [];
    for (const spec of specs) {
      if (spec.kind === 'artifact') {
        if (reuseConfirmed) {
          checks.push(checked('deliverable-' + checks.length, 'PASS', `${spec.label} — 已按用户澄清确认保留或复核现有产物`));
          continue;
        }
        const primaryOptions = candidates.filter(path => !isVerificationSidecar(path));
        const staleCited = [];
        const staleEvidence = [];
        let artifactPassed;
        for (const path of primaryOptions) {
          const file = await inspect(path, resolveFile, true).catch(() => undefined);
          if (!file) continue;
          const { fresh, recovered } = isFreshForPath(path, file, true);
          if (fresh || recovered) {
            if (!file.unverifiable && !file.invalid) {
              onVerifiedFile?.(path, file.digest);
              if (fresh && recordFile) await recordFile(path, file.digest);
              artifactPassed = checked('deliverable-' + checks.length, 'PASS', `${path} — 已核对本次交付产物`, [file.digest]);
              break;
            }
          } else if (reported.some(item => samePath(item, path)) && !promptPaths.some(item => samePath(item, path))) {
            staleCited.push(path);
            staleEvidence.push(file.digest);
          }
        }
        if (artifactPassed) {
          checks.push(artifactPassed);
        } else if (staleCited.length > 0) {
          checks.push(checked(
            'deliverable-' + checks.length,
            'FAIL',
            `${spec.label} — 仅检查或引用了工作区已有历史文件（${staleCited.slice(0, 3).join('、')}），本次任务尚未实际写入或新生成任何交付产物`,
            staleEvidence.slice(0, 4),
            { staleReuse: true }
          ));
        } else {
          checks.push(checked(
            'deliverable-' + checks.length,
            'FAIL',
            `${spec.label} — 本次任务尚未实际写入或生成可核对的交付产物`
          ));
        }
        continue;
      }
      const versionedFallbacks = spec.path && (baseline.get(key(spec.path))
        || (extname(spec.path).toLowerCase() === '.pptx' && fileWrites.some(a => a.name === 'presentation.build' || a.name === 'presentation.patch'))
        || (['.svg', '.png', '.html'].includes(extname(spec.path).toLowerCase()) && fileWrites.some(a => a.name === 'diagram.build' || a.name === 'diagram.patch'))
        || (['.mp4', '.webm', '.html'].includes(extname(spec.path).toLowerCase()) && fileWrites.some(a => a.name === 'drama.build' || a.name === 'drama.patch')))
        ? versionedDeliverableSiblings(spec.path, candidates).filter(path => !samePath(path, spec.path))
        : [];
      const options = spec.path
        ? [spec.path, ...versionedFallbacks]
        : candidates.filter(path => path.toLowerCase().endsWith(spec.extension));
      let outcome;
      const verified = new Set();
      for (const path of options) {
        const file = await inspect(path, resolveFile, true).catch(() => undefined);
        if (!file) continue;
        const { processWrite, fresh, recovered } = isFreshForPath(path, file, false);
        const evidence = [file.digest];
        let problem;
        let staleReuse = false;
        if (!fresh && !recovered && !reuseConfirmed) {
          problem = '没有此任务写入当前文件版本的证据';
          staleReuse = true;
        }
        else if (file.unverifiable) problem = '文件超过当前结构检查的读取上限';
        else if (file.invalid) problem = '文件格式损坏或不受支持';
        else if (spec.presentation) {
          const { min, max, sourcePage } = spec.presentation;
          const { slideCount, excerpts } = file.deck ?? {};
          if (!slideCount || slideCount < (min ?? 1) || slideCount > (max ?? Infinity)) problem = '实际页数 ' + (slideCount ?? 0) + ' 与要求不符';
          else if (sourcePage) {
            const pages = sourcePage === 'last' ? excerpts.slice(-1) : excerpts;
            if (!(await Promise.all(pages.map(text => sourceSlide(text, spec.presentation, resolveFile)))).some(Boolean)) {
              problem = '指定的来源页缺少所需的来源条目、仓库文件路径或 URL';
            }
          }
        }
        outcome = checked(
          'deliverable-' + checks.length,
          problem ? 'FAIL' : 'PASS',
          path + ' — ' + (problem ?? (reuseConfirmed && !fresh && !recovered ? '已按用户澄清确认保留或复核现有文件' : '已核对本次交付文件')),
          evidence,
          staleReuse ? { staleReuse: true } : {}
        );
        if (!problem) {
          onVerifiedFile?.(path, file.digest);
          if (onVerifiedPresentation && file.deck) {
            const { slideCount, excerpts } = file.deck;
            // Preserve slide order and the last slide even when a long deck needs sampling.
            const pages = excerpts.flatMap((text, index) => index < 11 || index === slideCount - 1
              ? [{ page: index + 1, excerpt: sanitizeOutput(text).slice(0, 420), truncated: text.length > 420 }] : []);
            onVerifiedPresentation({ path, digest: file.digest, slideCount, pages });
          }
          if (onProcessArtifact && processWrite && file.deck) {
            onProcessArtifact({ path, absolutePath: file.identity, sizeBytes: file.size, modifiedAtMs: file.modified, sha256: file.digest,
              disposition: 'GENERATED', pptx: { slideCount: file.deck.slideCount, entryCount: file.deck.entryCount } });
          }
          if (fresh && recordFile) await recordFile(path, file.digest);
          verified.add(file.identity);
          if (verified.size >= (spec.count ?? 1)) break;
        }
      }
      if (spec.count > 1 && verified.size < spec.count) {
        outcome = checked('deliverable-' + checks.length, 'FAIL', spec.extension + ' — 已核对 ' + verified.size + ' 个，要求 ' + spec.count + ' 个');
      }
      checks.push(outcome ?? checked('deliverable-' + checks.length, 'FAIL', (spec.path ?? spec.extension) + ' — 没有可核对的交付文件'));
    }
    return checks;
  };
}
