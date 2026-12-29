// Workflows describe how a role uses capabilities already granted by the host.
// Skills and role workflows are advisory instructions (plus optional tool
// allowlists for bound executors) sourced strictly from governed plugin
// manifests—never from untrusted workspace files.

import { pluginManifest } from './plugins/registry.mjs';

const ROLE_NAMES = new Set(['planner', 'executor', 'critic']);
const WORKFLOW_TYPES = Object.freeze({
  skill: 'skill',
  agentProfile: 'agent',
  executorId: 'executor'
});
const REF_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,239}$/iu;
const SHORT_ASCII_TERM = /^[a-z0-9]{2,3}$/iu;
const MAX_INSTRUCTIONS_CHARS = 4000;
const MAX_MATCH_TERMS = 32;
const MAX_WORKFLOW_TOOLS = 96;
const MAX_AUTO_SKILLS_PER_ROLE = 5;

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

export function matchesWorkflowPrompt(prompt, terms) {
  if (!Array.isArray(terms) || terms.length === 0) return false;
  const text = String(prompt ?? '').toLowerCase();
  if (!text.trim()) return false;
  return terms.some((rawTerm) => {
    const term = String(rawTerm ?? '').trim().toLowerCase();
    if (term.length < 2) return false;
    if (SHORT_ASCII_TERM.test(term)) {
      return new RegExp(`(?<![a-z0-9])${escapeRegex(term)}(?![a-z0-9])`, 'iu').test(text);
    }
    return text.includes(term);
  });
}

export function matchesExplicitSkillMention(prompt, item) {
  const text = String(prompt ?? '');
  if (!text.trim() || item?.type !== 'skill') return false;
  const ids = [item.id, item.ref].filter((value) => typeof value === 'string' && value.trim().length >= 2);
  if (item.id === 'experience-learning') ids.push('learn');
  return ids.some((id) => {
    const escaped = escapeRegex(id.trim());
    return new RegExp(`(?<![a-z0-9_./:-])(?:\\$|\\/|skill:)${escaped}(?![a-z0-9_-])`, 'iu').test(text);
  });
}

export function roleWorkflowRefs(binding = {}, role) {
  const refs = {};
  for (const [key, type] of Object.entries(WORKFLOW_TYPES)) {
    if (binding?.[key] === undefined) continue;
    if (!ROLE_NAMES.has(role) || (type === 'executor' && role !== 'executor')
      || typeof binding[key] !== 'string' || !REF_PATTERN.test(binding[key])) {
      throw new Error(`ROLE_WORKFLOW_BINDING_INVALID:${role}.${key}`);
    }
    refs[key] = binding[key];
  }
  return refs;
}

export function validateWorkflow(contribution) {
  const workflow = contribution?.workflow;
  if (workflow === undefined) return;
  const boundedList = (items, max, test) => Array.isArray(items) && items.length > 0 && items.length <= max && items.every(test);
  if (!Object.values(WORKFLOW_TYPES).includes(contribution.type)
    || !workflow || typeof workflow !== 'object' || Array.isArray(workflow)
    || typeof workflow.instructions !== 'string' || !workflow.instructions.trim() || workflow.instructions.length > MAX_INSTRUCTIONS_CHARS
    || !boundedList(workflow.roles, 4, (role) => ROLE_NAMES.has(role))
    || (workflow.matches !== undefined && !boundedList(workflow.matches, MAX_MATCH_TERMS, (value) => typeof value === 'string' && value.trim().length >= 2 && value.length <= 80))
    || (workflow.tools !== undefined && !boundedList(workflow.tools, MAX_WORKFLOW_TOOLS, (value) => typeof value === 'string' && REF_PATTERN.test(value)))
    || (contribution.type === 'executor' && (!workflow.tools || workflow.roles.some((role) => role !== 'executor')))) {
    throw new Error(`PLUGIN_ROLE_WORKFLOW_INVALID:${contribution?.id ?? 'unknown'}`);
  }
}

const PRESENTATION_FOLLOWUP_CONTEXT_RE = /(?:\.pptx\b|presentation\.(?:build|patch|inspect|visual_review)|胶片|幻灯片|演示文稿|\bppt\b)/iu;
const PRESENTATION_FOLLOWUP_PROMPT_RE = /(?:第\s*\d+\s*页|这(?:一)?页|那(?:一)?页|改(?:一下|掉|回|成)?.*(?:图|箭头|连线|框|排版|布局|页|文字)|图.*(?:画错|不对|重叠|反了|乱了|改|调整)|(?:箭头|连线|节点|框|流程图|架构图|时序图|svg).*(?:错|反|改|调|删|加|重画)|fix.*(?:diagram|slide|arrow|chart|layout)|slide\s*\d+)/iu;

const isPresentationFollowupPrompt = (prompt, recentThreadContext) => Boolean(
  recentThreadContext
  && PRESENTATION_FOLLOWUP_CONTEXT_RE.test(String(recentThreadContext))
  && PRESENTATION_FOLLOWUP_PROMPT_RE.test(String(prompt ?? ''))
);

const DIAGRAM_FOLLOWUP_CONTEXT_RE = /(?:\.svg\b|diagram\.(?:build|patch|inspect|visual_review)|方案图|架构图|拓扑图|流程图|时序图)/iu;
const DIAGRAM_FOLLOWUP_PROMPT_RE = /(?:改(?:一下|掉|回|成)?.*(?:图|箭头|连线|框|节点|阶段|配色|标题|布局)|图.*(?:画错|不对|重叠|反了|乱了|改|调整)|(?:箭头|连线|节点|框|流程图|架构图|拓扑图|时序图|svg).*(?:错|反|改|调|删|加|重画)|fix.*(?:diagram|arrow|edge|node|layout)|redraw)/iu;

const isDiagramFollowupPrompt = (prompt, recentThreadContext) => Boolean(
  recentThreadContext
  && DIAGRAM_FOLLOWUP_CONTEXT_RE.test(String(recentThreadContext))
  && DIAGRAM_FOLLOWUP_PROMPT_RE.test(String(prompt ?? ''))
);

const DRAMA_FOLLOWUP_CONTEXT_RE = /(?:\.mp4\b|drama\.(?:build|patch|plan_script|script_review|visual_review)|短剧|微短剧|分镜)/iu;
const DRAMA_FOLLOWUP_PROMPT_RE = /(?:改(?:一下|掉|回|成)?.*(?:台词|分镜|角色|配音|字幕|幕|场景|节奏|时长|开头|结尾)|(?:台词|角色|配音|字幕|场景|镜头|第\s*\d+\s*幕).*(?:改|调|换|删|加|重做|重配)|fix.*(?:scene|dialogue|voice|subtitle|drama))/iu;

const isShortDramaFollowupPrompt = (prompt, recentThreadContext) => Boolean(
  recentThreadContext
  && DRAMA_FOLLOWUP_CONTEXT_RE.test(String(recentThreadContext))
  && DRAMA_FOLLOWUP_PROMPT_RE.test(String(prompt ?? ''))
);

const SCHEDULE_FOLLOWUP_CONTEXT_RE = /(?:schedule\.(?:list|get|create|update|delete)|定时任务|周期任务|计划任务)/iu;
const SCHEDULE_FOLLOWUP_PROMPT_RE = /(?:(?:改成|改为|调到|调整|暂停|恢复|禁用|启用|删除|取消|修改).{0,16}(?:时间|频率|周期|每天|每周|点|cron|任务|它)|(?:暂停|恢复|改到)\s*\d)/iu;

const isScheduleFollowupPrompt = (prompt, recentThreadContext) => Boolean(
  recentThreadContext
  && SCHEDULE_FOLLOWUP_CONTEXT_RE.test(String(recentThreadContext))
  && SCHEDULE_FOLLOWUP_PROMPT_RE.test(String(prompt ?? ''))
);

const COMPARATIVE_IMPROVEMENT_RE = /(?:(?:不如|比不上|弱于|落后于|对标).{1,32}(?:提高|提升|优化|改进|增强|对齐|补齐)|(?:提高|提升|增强|改进).{0,16}(?:意图理解|理解能力|上下文|路由|多轮|架构能力))/iu;
const FOLLOWUP_IMPLEMENT_FROM_ANALYSIS_RE = /(?:按(?:照)?(?:你说的|上面(?:的|分析|方案)?|刚才(?:的|分析)?|推荐(?:的)?|第\s*[一二三四1-4]\s*(?:个|项|种)?).{0,16}(?:改|实现|落地|修复|优化|推进)|开始(?:改|实现|动手|落地))/iu;

const SOFTWARE_ENGINEERING_EXCLUDE_RE = /(?:read-?only|只读|不要修改|别改|拼写错误|是否有)/iu;
const SOFTWARE_ENGINEERING_PURE_ANALYSIS_RE = /(?:是什么原因|什么原因|为什么(?:会|没有|不)|为何|根因分析|排查原因|诊断原因)/iu;
const SOFTWARE_ENGINEERING_ACTION_RE = /(?:并(?:修复|改造|重构|实现|优化|升级)|然后(?:修复|改|实现)|(?:跨模块|多文件|架构|全链路).{0,8}(?:重构|改造|升级)|端到端(?:实现|改造|重构))/iu;
const SOFTWARE_ENGINEERING_POSITIVE_RE = /(?:跨模块重构|架构重构|多文件重构|端到端实现|全链路改造|重构代码架构|(?:提升|提高|增强|升级|改进|优化|补齐|对齐).{0,20}(?:工程能力|代码能力|模块|架构|工具链|测试覆盖)|(?:工程能力|代码能力).{0,16}(?:提升|提高|增强|优化|改进|补齐|对齐)|(?:实现|新增|添加|开发|编写|构建).{0,24}(?:功能|工具|接口|API|模块|组件|服务|端点|测试|单测)|(?:接入|集成|支持).{0,20}(?:能力|协议|工具|引擎|接口|语言)|\b(?:multi-file\s+refactor(?:ing)?|architectural\s+refactor(?:ing)?|cross-module\s+refactor(?:ing)?|end-to-end\s+implementation)\b|\b(?:implement|build|add|create)\b.{0,30}\b(?:feature|tool|endpoint|api|module|service|component|tests?)\b)/iu;
const PURE_GIT_DELIVERY_PROMPT_RE = /(?:^\s*git\s+(?:status|diff|log|add|commit|push)|提交代码|提交并推送|推送代码)/iu;
const PURE_DELIVERABLE_PROMPT_RE = /(?:\.pptx?\b|\bppt\b|短剧|微短剧|分镜|作文|演讲稿)/iu;
const CODE_TARGET_HINT_RE = /(?:代码|模块|工具|接口|API|工程|测试|单测|源码|函数|架构|\.(?:[cm]?[jt]sx?|ets|py|rs|go)\b)/iu;
const PRESENTATION_META_TOPIC_RE = /(?:\bpptx?\b|胶片|幻灯片|演示文稿|(?:华为|huawei).{0,8}(?:风格|风|主题|ppt|胶片)|\bpresentation-(?:tools|builder|diagrams|content-review|visual-review)\b|\bpptx-metadata\b)/iu;
const DRAMA_META_TOPIC_RE = /(?:微?短剧|漫剧|情景剧|分镜视频|\bdrama-(?:builder|tools|voice|image|renderer|script-review|visual-review|character-bible)\b)/iu;

export function isSoftwareEngineeringPrompt(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text) return false;
  if (SOFTWARE_ENGINEERING_EXCLUDE_RE.test(text)) return false;
  if (SOFTWARE_ENGINEERING_PURE_ANALYSIS_RE.test(text) && !SOFTWARE_ENGINEERING_ACTION_RE.test(text)) return false;
  if (PURE_GIT_DELIVERY_PROMPT_RE.test(text) && !SOFTWARE_ENGINEERING_POSITIVE_RE.test(text)) return false;
  if ((isDramaCodeOrMetaPrompt(text) && DRAMA_META_TOPIC_RE.test(text))
    || (isPresentationCodeOrMetaPrompt(text) && PRESENTATION_META_TOPIC_RE.test(text))) {
    return true;
  }
  if (PURE_DELIVERABLE_PROMPT_RE.test(text) && !CODE_TARGET_HINT_RE.test(text)) return false;
  return SOFTWARE_ENGINEERING_POSITIVE_RE.test(text)
    || matchesWorkflowPrompt(text, softwareEngineeringWorkflow.workflow.matches);
}

export function isEngineeringImprovementPrompt(prompt, recentThreadContext = '') {
  const text = String(prompt ?? '').trim();
  if (!text) return false;
  if (/(?:read-?only|不要修改|只读|拼写错误|是否有)/iu.test(text)) return false;
  if (COMPARATIVE_IMPROVEMENT_RE.test(text)) return true;
  if (recentThreadContext && /(?:分析|根因|原因|问题|方案|选项|1\.|2\.|problem-analysis|workspace\.read|workspace\.grep)/iu.test(String(recentThreadContext))) {
    return FOLLOWUP_IMPLEMENT_FROM_ANALYSIS_RE.test(text);
  }
  return false;
}

export function resolveRoleWorkflows({ manifests = [], bindings = {}, prompt = '', recentThreadContext = '', toolNames = new Set(), workspaceEntries = [] } = {}) {
  const normalizedTools = toolNames instanceof Set ? toolNames : new Set(toolNames ?? []);
  const available = (Array.isArray(manifests) ? manifests : []).flatMap((manifest) =>
    (Array.isArray(manifest?.contributions) ? manifest.contributions : [])
      .filter((item) => item?.workflow)
      .map((item) => ({ ...item, pluginId: manifest.id, ref: `${manifest.id}:${item.id}` }))
  );

  const rolesToResolve = new Set(['executor']);
  if (bindings && typeof bindings === 'object' && !Array.isArray(bindings)) {
    for (const role of Object.keys(bindings)) {
      if (ROLE_NAMES.has(role)) rolesToResolve.add(role);
    }
  }

  const result = {};
  for (const role of rolesToResolve) {
    const rawBinding = bindings?.[role];
    const binding = rawBinding && typeof rawBinding === 'object' && !Array.isArray(rawBinding) ? rawBinding : {};
    const eligible = available.filter((item) => item.workflow.roles.includes(role)
      && (item.workflow.tools ?? []).every((name) => normalizedTools.has(name)));
    const selected = [];
    const selectedRefs = new Set();

    for (const [key, type] of Object.entries(WORKFLOW_TYPES)) {
      const ref = binding[key];
      if (!ref) continue;
      const found = eligible.filter((item) => item.type === type && [item.ref, item.id, item.pluginId].includes(ref));
      if (found.length !== 1) throw new Error(`ROLE_WORKFLOW_UNAVAILABLE:${role}.${key}:${ref}`);
      if (!selectedRefs.has(found[0].ref)) {
        selected.push(found[0]);
        selectedRefs.add(found[0].ref);
      }
    }

    if (!binding.skill) {
      const explicitMentions = eligible
        .filter((item) => item.type === 'skill' && !selectedRefs.has(item.ref) && matchesExplicitSkillMention(prompt, item))
        .sort((left, right) => left.ref.localeCompare(right.ref));
      const keywordMatches = eligible
        .filter((item) => item.type === 'skill' && !selectedRefs.has(item.ref)
          && !explicitMentions.some((picked) => picked.ref === item.ref)
          && (item.ref === 'deveco-workflows:deveco-cli'
            ? ((matchesWorkflowPrompt(prompt, item.workflow.matches) && !isHarmonyOsDataOnlyDiagnosisPrompt(prompt))
              || isHarmonyOsWorkspacePrompt(prompt, workspaceEntries))
            : item.ref === 'analysis-workflows:problem-analysis'
              ? (isProblemAnalysisPrompt(prompt) || COMPARATIVE_IMPROVEMENT_RE.test(String(prompt ?? '')))
              : item.ref === 'presentation-workflows:presentation-authoring'
                ? isPresentationAuthoringPrompt(prompt, recentThreadContext)
                : item.ref === 'presentation-workflows:huawei-presentation-style'
                  ? isHuaweiPresentationPrompt(prompt, recentThreadContext)
                  : item.ref === 'drama-workflows:short-drama-authoring'
                    ? isShortDramaAuthoringPrompt(prompt, recentThreadContext)
                    : (matchesWorkflowPrompt(prompt, item.workflow.matches)
                      || (item.ref === 'diagram-workflows:diagram-authoring' && isDiagramFollowupPrompt(prompt, recentThreadContext))
                      || (item.ref === 'schedule-workflows:scheduled-tasks' && isScheduleFollowupPrompt(prompt, recentThreadContext))
                    || (item.ref === 'coding-workflows:software-engineering' && (isEngineeringImprovementPrompt(prompt, recentThreadContext) || isSoftwareEngineeringPrompt(prompt)))
                    || (item.ref === 'planning-workflows:strategic-planning' && isStrategicPlanningPrompt(prompt))
                    || (item.ref === 'planning-workflows:annual-review-planning' && isAnnualReviewPlanningPrompt(prompt))
                    || (item.ref === 'planning-workflows:solution-proposal' && isSolutionProposalPrompt(prompt))
                    || (item.ref === 'skill-workflows:skill-authoring' && isSkillManagementPrompt(prompt))
                    || (item.ref === 'council-workflows:expert-council' && isCouncilManagementPrompt(prompt))
                    || (item.ref === 'diagnostics-workflows:task-diagnostics' && isTaskDiagnosticsPrompt(prompt))
                    || (item.ref === 'schedule-workflows:scheduled-tasks' && isScheduleManagementPrompt(prompt))
                    || (item.ref === 'learning-workflows:experience-learning' && isExperienceLearningPrompt(prompt)))))
        .sort((left, right) => left.ref.localeCompare(right.ref));
      const matching = [...explicitMentions, ...keywordMatches].slice(0, MAX_AUTO_SKILLS_PER_ROLE);
      for (const item of matching) {
        selected.push(item);
        selectedRefs.add(item.ref);
      }
    }

    if (selected.length > 0) {
      const boundExecutor = binding.executorId
        ? selected.find((item) => item.type === 'executor')
        : undefined;
      result[role] = {
        refs: selected.map((item) => item.ref),
        instructions: selected.map((item) => `[${item.ref}] ${item.workflow.instructions}`).join('\n\n'),
        ...(boundExecutor?.workflow?.tools ? { tools: [...boundExecutor.workflow.tools] } : {})
      };
    }
  }
  return result;
}

export const presentationWorkflow = Object.freeze({
  id: 'presentation-authoring',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      'ppt',
      'pptx',
      'potx',
      'powerpoint',
      'slide deck',
      'presentation deck',
      '演示文稿',
      '幻灯片',
      '胶片',
      '制作ppt',
      '生成ppt',
      '做ppt',
      '写ppt',
      'ppt模板',
      'ppt母版',
      '幻灯片模板',
      '幻灯片母版',
      'ppt元素',
      'ppt 元素',
      '看草图画ppt',
      '草图转ppt',
      '手绘转ppt',
      '白板转ppt'
    ],
    instructions: [
      'PowerPoint (.pptx) authoring workflow (Unpack -> Storyline -> Compile -> Review):',
      '0. Deep Thinking First & Storyline Blueprint Gate: Ground facts (1 parallel turn). If input lacks concrete baseline/pain, architecture layers/domains & inner modules, flow & exception branches, interaction sequence, tabular specs/metrics, Non-Goals, or redlines (and user didn\'t say "直接生成"), call presentation.plan_storyline then multi-round user.clarify (up to 6 asks) until ALL details are excavated. If still too simplistic/incomplete, DO NOT call presentation.build—stop and list missing details (never ship "（待补充）"/TBD or simplistic drafts). Convene council.convene on high-stakes decks.',
      '1. Versioning: Never overwrite or replace an existing .pptx file by default—presentation.build auto-versions (name-v2.pptx). Do not scan the workspace for unrelated .pptx files or mention them; Never silently re-run a hardcoded legacy build script; author fresh via presentation.build.',
      '2. Huawei VI: theme="huawei-exec" (70/20/8 engineering: crisp #191919 borders, #FFFFFF fill, #F5F5F5 headers, 0px sharp, NO pastel/pink AI fills or decorative stripes; Huawei Red #C7000B for titles & **bold** focal emphasis only; black #191919 body; Microsoft YaHei / 微软雅黑); huawei-cloud/keynote opt.; classification="内部公开". Match refs via presentation.inspect_style + referenceStylePath.',
      '3. 3-Band Structure (NO mindless box-in-box): 10-14 main + 2-4 appendix:true (附录 1 / K; pageRange:"P3–P4"). 0-2 dividers; kicker + Action Titles + 1-line subtitle; cover <=16 CJK. Technical decks: 问题定义与约束→选型对比表→架构图→流程图→交互图→开销回退→验收指标. Use **topBullets (unboxed) + middle diagram/table + bottomBullets/takeaway (unboxed)**. NEVER wrap prose in per-bullet inner boxes or wrap diagrams/tables in redundant outer panels. Omit impl-plan slides in Huawei decks unless allowImplementationPlan:true. Tight bullets, never pad filler, banners <=60%, no callout+takeaway stack, add slide.notes.',
      '4. Scope grounding (General vs. Repo-specific): ONLY for repo-specific decks call workspace.git_log (since+includeSummary:true) & repo_overview (lineCountPaths). General/external use web.search/web.fetch. Annual reviews combine BOTH.',
      '5. Solution diagrams (outer big box wrapping inner small boxes ONLY here): >=40%–50% diagrams on technical decks. architecture (layers[].groups[] + nodes, never <svg>), topology (stages[] + bottomBar + legend + edges), flowchart (groups[]/node.group + edges, <=6 CJK LR), sequence/interaction (actorGroups[]/actor.group + phases[] + messages <=22 units, close handoffs, omit "1. "). Tables when comparing specs. Chart real comparisons only—NEVER plot raw directory/file/module counts (>6x skew). <svg> viewBox >=13px.',
      '6. Compile & Review: presentation.build (10+: start 3-5 checkLayout:false, patch insert_slide). Fix blocking warnings via presentation.patch (updates this run\'s file in place): PRESENTATION_DETAIL_INSUFFICIENT (stop & ask user.clarify!), SLIDE_PLACEHOLDER_CONTENT, HIGH_LEVEL_DECK_LACKS_GRANULARITY, GENERIC_TOPIC_TITLE, COVER_TITLE_ORPHAN_WRAP, SEQUENCE_UNCLOSED_HANDOFF, TIER_LABEL_COLLISION, CHART_VANITY_COUNT, CHART_EXTREME_SKEW, REDUNDANT_PREFIX, DOUBLE_BOTTOM_BANNER, PROMISE_DELIVERY_GAP, SEQUENCE_LABEL_TOO_LONG, SECTION_NUMBERING_CONFLICT, DIAGRAM_SVG_LEGIBILITY, SP_BP_MISSING_NON_GOALS, SP_BP_MISSING_RACI, SP_BP_MISSING_BUDGET_BREAKDOWN, SP_BP_MISSING_STRATEGIC_CHOICE, SP_BP_MISSING_RISK_MITIGATION, SP_BP_MISSING_QUANTIFIED_METRICS, ANNUAL_MISSING_UNFINISHED_CARRYOVER, ANNUAL_MISSING_INDUSTRY_TRENDS. Run content_review & presentation.visual_review once; patch high findings, STOP.',
      '7. Revision: presentation.inspect({ path, slideIndex, renderImages:true }) -> presentation.patch (patch_diagram w/ zoneId or update_slide) -> visualCheck.',
      '8. Sketch-to-PPT: presentation.inspect_sketch({path}) -> layout="freeform" (native PPT shapes) + presentation.visual_review({path,referenceImagePath?}).'
    ].join('\n')
  })
});

export const huaweiPresentationWorkflow = Object.freeze({
  id: 'huawei-presentation-style',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '华为风格',
      '华为风',
      '华为ppt',
      '华为胶片',
      '华为汇报',
      '华为模板',
      '华为发布会',
      'huawei style',
      'huawei ppt',
      'huawei deck',
      'huawei-exec',
      'huawei-cloud',
      'huawei-keynote',
      '华为蓝',
      '鸿蒙风格'
    ],
    instructions: [
      'Built-in Huawei-style PowerPoint (.pptx) authoring specification:',
      '1. Visual System & Theme (70/20/8 Huawei VI — 白灰打底 + 碳黑定骨 + 一点华为红定焦点):',
      '   - Internal briefing / SP-BP / architecture (default): theme="huawei-exec" (0px sharp corners, #FFFFFF inner boxes w/ #191919 border, #F5F5F5 headers for outer domain boxes & tables, ZERO pastel/pink AI fills or decorative side stripes; Huawei Red #C7000B titles & explicit `**重点**` bold only; Microsoft YaHei / 微软雅黑; black #191919 body). Set `deck.classification` ("内部公开") when apt.',
      '   - Cloud / HarmonyOS: theme="huawei-cloud" (#0B1A33 + #0A59F7, sharp). Launch: theme="huawei-keynote" (#0D0F12 + #E60012, sharp). Match refs via presentation.inspect_style + referenceStylePath.',
      '2. Compact Main Deck + Backup Appendix & Conclusion-First Narrative:',
      '   - 10-14 main slides + 2-4 `appendix:true` backup slides (附录 1 / K; TOC `pageRange:"P3–P4"`). 0-2 dividers; `kicker` breadcrumb, Action Title (16-28 CJK), 1-line `subtitle`. Cover <=16 CJK. Add slide.notes (talk track + pushback Q&A). Unified numbering; takeaway bars <=60%; never stack callout+takeaway; peer benchmark ("吸收借鉴 / 明确不照搬 / 现网痛点驱动").',
      '3. 3-Band Layout, Anti-Void & Clean Tables (严禁无脑框中套框):',
      '   - No Implementation Plan (不含实施计划): Omit implementation plan, phased rollout schedule, or Gantt slides unless `allowImplementationPlan:true`.',
      '   - Default slide anatomy: **Top unboxed key points (`topBullets` / `lead`) + Middle solution diagram OR clean `table` (`tableStyle:"clean"`, #F5F5F5 header + #191919 grid) OR `comparison` + Bottom unboxed points (`bottomBullets` / `takeaway`)**. NEVER put per-bullet inner boxes inside cards/bullets/composite zones or wrap diagrams/tables in redundant outer panels. Use `highlight.bullets` on summary, `emphasis:true` on 1 focal KPI/card, neutral comparison (`leftTone="neutral"`, `leftMark="●"`, `rightTone="accent"`, `rightMark="▸"`).',
      '4. Hierarchical Solution Diagrams ONLY (只有方案图里才用大框套小框):',
      '   - Charts ONLY for real comparisons/trends (`horizontal-bar`, `stacked-bar`, `doughnut`, `line` + `unit`); never plot raw file/module counts (>6x skew).',
      '   - `architecture` (never <svg>): outer `layers[].groups[]` (#F5F5F5 header + #191919 border) wrapping inner component nodes + `leftSidebar`/`sidebar`/`legend[]`/4-8 edges.',
      '   - `topology`: outer `stages[]` wrapping node `bullets[]` + `bottomBar` + `legend[]` + `edges[]`.',
      '   - `flowchart`: outer `groups[]` (or `node.group`) wrapping inner step/decision nodes (`direction="LR"`, box <=6 CJK, diamond <=12).',
      '   - `sequence` / `interaction` (交互图): outer `actorGroups[]` (or `actor.group`) wrapping related participant actors + `phases[]` wrapping message steps (<=22 units, close handoffs).',
      '5. Deep Excavation & Refusal Gate: Never output a simplistic or placeholder ("待补充"/TBD) deck. Call `user.clarify` across multiple rounds (up to 6 asks) until architecture domains/modules, flow branches, interaction hops, comparison table dimensions, and quantified metrics are all excavated; if missing, withhold `presentation.build` and list what is needed.'
    ].join('\n')
  })
});

export const sketchToPptWorkflow = Object.freeze({
  id: 'sketch-to-ppt',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      'ppt元素',
      'ppt 元素',
      '看草图画ppt',
      '草图转ppt',
      '手绘转ppt',
      '白板转ppt',
      '草图画ppt',
      '按草图画',
      '手绘草图',
      '白板草图',
      'sketch to ppt',
      'whiteboard to ppt'
    ],
    instructions: [
      'Sketch-to-Native-PPT authoring specification (看草图用原生可编辑 PPT 元素画图):',
      '1. Parse the sketch first: For a workspace image file, ALWAYS call presentation.inspect_sketch({ path, focus? }) to extract containers, shape primitives, verbatim labels, colors, and directional connector edges on a 1000x560 canvas (falls back to OCR bounding boxes when offline). For chat-attached sketch images, use the vision blueprint directly.',
      '2. 100% native editable PPT elements ONLY: NEVER use layout="diagram" (raw <svg> rasterizes to a flat PNG bitmap!). Always use layout="freeform" (canvas 1000x560, elements[] with container/roundRect/rect/pill/ellipse/diamond/cylinder/cloud/hexagon/octagon/pentagon/parallelogram/trapezoid/triangle/chevron/homePlate/notchedArrow/rightArrow/leftArrow/upArrow/downArrow/leftRightArrow/upDownArrow/circularArrow/document/cube/funnel/donut/callout/leftBrace/rightBrace/leftBracket/rightBracket/star/plus/text + edges[] connectors with fromPort/toPort, routing="orthogonal"|"straight", style, bidirectional, label). Only pick architecture/topology/flowchart/sequence when the sketch strictly matches those structured grids.',
      '3. Clean geometric regularization: Align hand-drawn boxes onto crisp rows/columns with symmetric widths/heights, uniform gutters, dashed outer container frames (borderStyle:"dashed"), and readable CJK/Latin labels without truncation.',
      '4. Focused slide count: For a single sketch, emit a focused 1-slide (or N-slide matching N sketches) .pptx directly via presentation.build—do NOT pad 10+ proposal slides or call presentation.plan_storyline.',
      '5. Closed-loop fidelity verification: Fix any FREEFORM_NODE_OVERLAP, DANGLING_EDGE, or visualCheck overflow/overlap via presentation.patch (op="patch_diagram", updateNodes x/y/w/h/shape, reverseEdges, updateEdges). Then call presentation.visual_review({ path, referenceImagePath? }) to compare the rendered slide side-by-side against the sketch and patch any high-severity sketch_mismatch findings.'
    ].join('\n')
  })
});

export const presentationPluginManifest = () => ({
  ...pluginManifest('presentation-workflows', 'Presentation Workflows', 'skill', []),
  contributions: [structuredClone(presentationWorkflow), structuredClone(huaweiPresentationWorkflow), structuredClone(sketchToPptWorkflow)]
});

export const diagramAuthoringWorkflow = Object.freeze({
  id: 'diagram-authoring',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '方案图',
      '架构图',
      '系统架构图',
      '应用架构图',
      '技术架构图',
      '部署架构图',
      '部署图',
      '拓扑图',
      '网络拓扑',
      '流程图',
      '泳道图',
      '时序图',
      '数据流图',
      '链路图',
      '状态机图',
      '机制图',
      '画张图',
      '画个图',
      '画一张图',
      '画方案图',
      'architecture diagram',
      'solution diagram',
      'topology diagram',
      'flowchart',
      'sequence diagram',
      'system diagram'
    ],
    instructions: [
      'Standalone solution diagram workflow (方案图 / 架构图 / 拓扑图 / 流程图 / 时序图):',
      '1. Pick the right tool: If the user asks for a full PowerPoint deck (.pptx / 胶片 / 幻灯片), use presentation.*. If the user asks to draw a diagram, ALWAYS call diagram.build (never dump ASCII art or hand-coded unverified <svg> via file.write).',
      '2. Pick the highest-signal diagram engine (default theme="huawei-exec", pure #FFFFFF white boxes + crisp #191919 black borders, Microsoft YaHei, black text, red #C7000B bold ONLY for focal emphasis, 0px sharp corners, minimal stripes):',
      '   - E2E mechanism / trust-boundary / AS-IS->TO-BE flow: kind="topology" (`stages[2..5]` left-to-right domains, `internalFlow:"down"|"right"`, node `detail`/`bullets`/`status`/`emphasis`, optional `bottomBar`, `legend[]`, and labeled `edges[]`).',
      '   - Layered platform/application stack: kind="architecture" (`layers[].groups[]`, optional `leftSidebar`+`sidebar`, typed `kind` client/gateway/service/ai/tee/queue/database/external, `status`, `legend[]`, 4-8 primary edges).',
      '   - Branching approval/business/state pipeline: kind="flowchart" (`direction:"LR"|"TB"`, optional `lanes[]`, `decision` yes/no, loop-back).',
      '   - Protocol handshake / token issuance / multi-party RPC: kind="sequence" (`actors[]`, `messages[]` without leading "1. ", optional `phases[]` stage bands, close handoffs back to caller).',
      '   - Before-vs-After or Option A vs B contrast: kind="comparison" (`left` + `right` sub-diagrams or cards).',
      '   - Simple Mermaid source: kind="mermaid" (compiled offline into pure vector SVG).',
      '3. Closed-loop verification: After diagram.build, inspect layoutAudit & visualCheck; fix any blocking/overlap/out-of-bounds issues via diagram.patch (or diagram.inspect first for prior-turn edits); call diagram.visual_review({ path }) once when available and apply high-severity findings via diagram.patch.',
      '4. Final reply format (instant inline preview + clickable interactive deliverables): Include (a) a concise inline ```mermaid overview block so the user sees an instant vector diagram right in chat, AND (b) a clean GFM deliverable table listing the generated artifacts:',
      '   | 矢量方案图 | `<path>.svg` | 离线纯矢量（可入 PPT/文档） |',
      '   | 交互式预览 | `<stem>.html` | 缩放/平移/点击高亮链路/明暗切换 |',
      '   | 高清配图 | `<stem>.png` | 2x Retina（若已导出） |'
    ].join('\n')
  })
});

export const diagramPluginManifest = () => ({
  ...pluginManifest('diagram-workflows', 'Diagram Workflows', 'skill', []),
  contributions: [structuredClone(diagramAuthoringWorkflow)]
});

export const architectureGroundingWorkflow = Object.freeze({
  id: 'architecture-grounding',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '最新架构',
      '最新的架构',
      '当前架构',
      '项目架构',
      '架构总览',
      '架构审查',
      '架构核对',
      '架构分析',
      '架构现状',
      '代码现状',
      '模块地图',
      '文档漂移',
      'architecture audit',
      'architecture overview',
      'architecture review',
      'current architecture',
      'latest architecture',
      'codebase overview',
      'module map',
      'doc drift'
    ],
    instructions: [
      'Live architecture & doc-vs-code grounding workflow:',
      '1. Start from live ground truth in parallel: On turn 1, call workspace.git_log({ limit: 15, includeStats: false, includeStatus: true }) and workspace.repo_overview({ maxDepth: 2 }) together to observe recent architectural commits, active uncommitted changes, and the actual directory/module layout without shell overhead.',
      '2. Fan out per-module verification in parallel when worthwhile: When subagent.run_parallel is available, the audit spans 2+ top-level modules/clients (such as runtime, desktop, packages, entry, or docs), and parallel reads clearly save turns over direct inspection, dispatch 2–5 mode="readonly" subagents in parallel—one per module/concern—rather than reading dozens of files serially in the main context; otherwise cross-check every major claim directly against live source code via workspace.repo_overview({ lineCountPaths }), workspace.grep, and workspace.read_many (never trusting README or legacy status docs).',
      '3. Separate three layers clearly in your output: (a) Still accurate design/spec baseline, (b) Verified current implementation (with concrete file paths, line counts, symbols, and recent commit hashes), and (c) Doc-vs-code drift (explicitly flagging claims in docs/decks that are outdated or incomplete, including removed experimental modules and newly landed features).'
    ].join('\n')
  })
});

export const architectureGroundingPluginManifest = () => ({
  ...pluginManifest('architecture-workflows', 'Architecture Grounding Workflows', 'skill', []),
  contributions: [structuredClone(architectureGroundingWorkflow)]
});

export const problemAnalysisWorkflow = Object.freeze({
  id: 'problem-analysis',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '是什么原因',
      '什么原因',
      '为什么会',
      '为什么没有',
      '分析问题',
      '问题分析',
      '根因分析',
      '根本原因',
      '深度分析',
      '深入分析',
      '剖析原因',
      '瓶颈分析',
      '差距分析',
      '对比分析',
      '排查原因',
      '诊断原因',
      'root cause analysis',
      'analyze why',
      'what causes',
      'what is the cause',
      'capability gap',
      'architectural bottleneck'
    ],
    instructions: [
      'Systematic engineering problem-analysis & root-cause workflow:',
      '1. Turn-1 Parallel Live Grounding: Start in parallel with workspace.repo_overview, workspace.git_log (plus workspace.git_diff when the worktree is dirty or a recent commit regressed), and multi-term workspace.grep({ queries: [...] }) or workspace.outline. Never speculate from README/status docs; when comparing against external tools or benchmarks, pair local evidence with web.search if helpful.',
      '2. End-to-End Causal & Call-Chain Tracing: Trace across all relevant layers — Entry/Routing/Config -> Prompt/Workflow/Context -> Tool/Execution Loop/State Machine -> Gate/Compaction/Verifier. Use workspace.outline for fast structural outlines of large files, workspace.focus({ path, symbol }) or workspace.focus({ path, findText }) (returns 1-based startLine/endLine), and workspace.read_many in parallel batches. Actively inspect default values, profile-specific omissions (e.g. readonly vs full vs compact), early-exit/convergence thresholds, silent fallbacks, and boundary/no-op states. When the analysis spans >=2 independent subsystems and subagent.run_parallel is available, fan out 2-5 mode="readonly" subagents; for competing high-stakes root causes when council.convene is available, convene council.convene({ preset: "debugging" | "architecture" }).',
      '3. Competing-Hypothesis Falsification & Exact Evidence: Separate primary structural root causes from secondary amplifiers and explicitly note ruled-out hypotheses. Anchor every finding with exact file paths, line numbers (path:line), symbol names, and concrete constants/thresholds observed in live code.',
      '4. Systematic Fix & Verification (when asked to fix/improve): Complete the multi-layer root-cause map BEFORE editing—do not slap a hasty patch on the first file opened. Apply coordinated minimal file.patch edits across the affected layers while preserving unrelated changes, and verify with focused test.execute / shell.execute checks.'
    ].join('\n')
  })
});

export const problemAnalysisPluginManifest = () => ({
  ...pluginManifest('analysis-workflows', 'Problem Analysis Workflows', 'skill', []),
  contributions: [structuredClone(problemAnalysisWorkflow)]
});

export const softwareEngineeringWorkflow = Object.freeze({
  id: 'software-engineering',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '跨模块重构',
      '架构重构',
      '多文件重构',
      '端到端实现',
      '全链路改造',
      '重构代码架构',
      'multi-file refactor',
      'architectural refactor',
      'cross-module refactor',
      'end-to-end implementation'
    ],
    instructions: [
      'Software engineering & multi-file refactoring workflow:',
      '1. Ground Symbols, Callers & Blast Radius: Run workspace.impact({ path, symbol }) alongside workspace.symbols, workspace.outline, multi-term workspace.grep({ queries }), and workspace.read_many({ items: [{ path, startLine, endLine }] }) in parallel to map importers, call sites, and relatedTests before editing.',
      '2. Track Live Plan: For 3+ steps or multi-file edits, maintain an explicit live checklist with task.plan (including focus, verification, replanIf, and optional step files) and keep statuses accurate as steps progress.',
      '3. Surgical Complete Edits: Apply minimal, complete, zero-placeholder atomic file.patch edits matching surrounding style and types. If any file.patch or file.write returns syntaxWarning, fix the syntax issue immediately before proceeding.',
      '4. Focused Verification: Run relatedTests, typecheck, or build commands (test.execute / shell.execute) after edits and resolve every failing assertion, compiler error, or runtime exception before concluding.',
      '5. Diff Review: Review the final change set with workspace.git_diff to ensure no stray edits, unused code, or unintended side effects remain.'
    ].join('\n')
  })
});

export const softwareEngineeringPluginManifest = () => ({
  ...pluginManifest('coding-workflows', 'DDA Software Engineering Workflows', 'skill', []),
  contributions: [structuredClone(softwareEngineeringWorkflow)]
});

export const shortDramaWorkflow = Object.freeze({
  id: 'short-drama-authoring',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '短剧',
      '微短剧',
      '情景剧',
      '小剧场',
      '漫剧',
      '动画短片',
      '动画视频',
      '短片',
      '宣传片',
      '分镜视频',
      '做视频',
      '拍短剧',
      'short drama',
      'micro drama',
      'mini drama',
      'animated short',
      'skit video',
      'promo video'
    ],
    instructions: [
      'Short-drama (.mp4 / .webm / .html) pure-human live-action screenwriting & character-consistent visual production workflow (Character Bible -> Beat-Sheet -> Pure-Human Stage / Reference-Locked AI Storyboard -> Dual Critic Polish):',
      '0. Inspect / Character Bible / Beat-Sheet: For cross-turn revisions of an existing drama, call drama.inspect({ path, scenes?, renderKeyframes? }) BEFORE drama.patch. For series or recurring cast, call drama.character_bible({ action: "list" }) first so actors reuse exact voice, hairColor, skinTone, eyeColor, ageGroup, faceShape, outfit, accessory, seed, appearance, and referenceImagePath; pass episodeNumber, totalEpisodes, recap ("前情提要"), and cliffhanger on multi-episode arcs. Before drama.build on >=3-act dramas, call drama.plan_script to lock genre, visualStyle (`cinematic-real` default), 3-second incitingHook, coreConflict, climaxTwist, contrasting human characters, and per-act conflictTurn + blockingAndStaging.',
      '1. Pure-Human Cast + Scene-Adaptive Text (`dramaMode: "pure-human"`, `visualStyle: "cinematic-real"`): Always use drama.build (never hand-code HTML/Playwright scripts). Cast 100% real human actors with distinct voices (ZERO `orb`/`ai-core` spheres; NEVER name a human actor "dda"/"Agent" to recite status logs—cast 2–3 human colleagues debating stakes via dialogue, blocking, and gestures like `slam-desk`, `hand-over`, `hold-document`, `drink-coffee`). Keep emotional/argument beats 100% clean human shots; ONLY on the 1–3 pivotal evidence/verdict beats (red `alert`, `chat-phone`, 10-min `approval-card`, 1-line `diff`, `FAIL CLOSED` `evidence-stamp`, or closing `architecture`), attach a tight 2–4 line `scene.prop` and mark ONLY the reveal beat with `focusProp: true`, `propUpdate`, or `shot: "prop-insert"`. Fill rich photorealistic `character.appearance` + `scene.imagePrompt`; pass `saveToCharacterBible: true` on Ep 1. Use `voiceMode: "neural"` by default.',
      '2. Path, aspect & pacing: Default to docs/artifacts/<slug>.mp4, `aspectRatio: "16:9"` (`"9:16"` vertical). Keep dramas tight (45–75s, 4–6 acts, 14–20 punchy lines of 8–26 CJK chars). Vary settings across acts (`night-office`, `meeting-room`, `executive-office`, `city-rooftop`, `apartment-living`, `coffee-shop`, `rainy-alley`, `morning-office`). Pass `targetDurationSec` when a cap is requested.',
      '3. Screenwriting & cadence: Keep narrator <= 2 beats total. Alternate short 4–10 char daggers ("谁批准的？", "别动！") and `interrupt: true` cut-offs (0.10s) with emotional thrusts, subtext, and a clear `powerReversal`—never recite feature lists. Highlight key words via `emphasis`, punctuate twists with `extreme-close-up` / `low-angle` / `dutch-left` / `dramatic-push` + `riser`/`slam`/`phone-ping`/`boom` SFX.',
      '4. Ground real facts once: For dda self-intro dramas, read docs/DDA_PRODUCT_OVERVIEW.md once, then dramatize the real governance conflict purely through human characters.',
      '5. Dual Critic (`drama.script_review` + `drama.visual_review` + `drama.patch`): After drama.build, call drama.script_review({ path }) once for dialogue/hook polish and drama.visual_review({ path }) for cross-scene character consistency; apply high-severity findings, `readyPatchOps` (`apply_rewrites`), `lineRewrites`, and any `regenerateScenes` in ONE drama.patch, then STOP on mediaCheck.status === "PASS" and report .mp4/.html/.srt paths.'
    ].join('\n')
  })
});

export const shortDramaPluginManifest = () => ({
  ...pluginManifest('drama-workflows', 'Short-Drama Production Workflows', 'skill', []),
  contributions: [structuredClone(shortDramaWorkflow)]
});

export const strategicPlanningWorkflow = Object.freeze({
  id: 'strategic-planning',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '安全规划',
      '技术规划',
      '架构规划',
      '年度规划',
      '战略规划',
      '产品规划',
      '业务规划',
      '演进规划',
      '明年规划',
      '明年要做什么',
      '明年做什么',
      '路线图',
      '战略路线',
      'sp/bp',
      '给领导讲',
      '给领导汇报',
      '管理层汇报',
      '高层汇报',
      'strategic plan',
      'annual plan',
      'security roadmap',
      'architecture roadmap',
      'executive roadmap',
      'next-year roadmap'
    ],
    instructions: [
      'Executive SP/BP strategic & technical planning workflow (华为 SP/BP 年度规划深度标准):',
      '1. Scope Grounding, Interactive Unpacking & Deliberation: Distinguish (a) general industry, (b) external product/ecosystem (e.g. 华为小艺/HMAF/星盾/HPIC — NEVER hijack into scanning internal repo files), or (c) active-repo plan (audit shipped+carry-over + web.search). If brief/sub-topic is high-level ("不够细/太high"), call presentation.plan_storyline + user.clarify (1-2 rounds w/ concrete hypotheses, never leave "（待补充）" placeholders). Convene council.convene({ preset: "strategy"|"security"|"architecture", rounds: 2 }) on high-stakes plans before drafting.',
      '2. Five-Chapter SP/BP Strategic Spine (五段式高管规划骨架 — 五要素颗粒度: 痛点根因→路径取舍→机制与边界开销→阈值与回退底线→可验指标):',
      '   - 01 破局判断与外部对标 (看行业/看竞争/看代价): Pinpoint 1-2 structural inflection points and quantify the cost of inaction (不做的业务/合规代价); dissect a concrete end-to-end attack/failure/value chain; benchmark named peers in a clean table + architecture breakdown explicitly stating "吸收借鉴 / 明确不照搬 / 现网痛点驱动".',
      '   - 02 战略选择与目标架构 (先比路径再谈机制): Explicitly compare 2-3 strategic options (e.g. 保守渐进 vs. 平台重构 vs. 生态强控) and explain why rejected paths fail under our constraints; then detail the 3-year SP capability ladder, layered control-plane architecture with non-colliding layer IDs (P1-P5 so they NEVER collide with L1-L4 risk tiers), hot-path sequence flows with hop-by-hop latency/UX budget breakdown, and a policy matrix separating consumer C-end UX from enterprise B-end MDM/dual approval (use "不适用" rather than awkward prohibitions).',
      '   - 03 现状基线与根因依赖 (成绩与短板同屏 + 依赖排序): Contrast existing strengths against quantified current gap baselines (never only positive KPIs under a "短板" headline), mark placeholder baselines for Q1 calibration, rank P0/P1 gaps by root-cause dependency (which bottleneck unlocks downstream capabilities), and align to authoritative standards.',
      '   - 04 关键能力交付与护栏度量 (先试点后放量 + 指标护栏): Keep main deck focused (10-14 slides) using `composite` deep-dive pages (`待解难点` + `改造方案` + `kind:"topology"` AS-IS→TO-BE + redline takeaway) and move dense protocol/field/quota spec matrices into `appendix:true` backup slides (`附录 1 / K`). Omit standalone implementation-plan slides in pure architecture proposals; include a restrained Q1-Q4 `roadmap` when explicitly writing an annual work plan (`allowImplementationPlan:true`).',
      '   - 05 资源账本、取舍代价、风险熔断与拍板 (算清账 + 预演失败再拍板): Whenever asking for budget or HC approval, include an itemized budget breakdown & team-HC chart/table matching the BP RACI 1:1; pair explicit Non-Goals ("明确不做") with real opportunity costs & UX/migration tradeoffs; list top execution risks paired with concrete trigger thresholds and circuit-breaker/fallback plans (触发阈值 + 熔断/降级预案—never vague "加强协同"); close with concrete Decision Asks stating consequences of approval vs. deferral; keep appendix sources concise.',
      '3. Executive Rigor, Pushback Q&A & Calibration Honesty: Ensure headline counts match rendered items; populate slide.notes on every slide with executive talk track, likely leadership pushback Q&A ("领导最可能追问什么 + 怎么答"), and explicit Q1 calibration disclaimers for suggested baselines/HC/budgets.'
    ].join('\n')
  })
});

export const annualReviewPlanningWorkflow = Object.freeze({
  id: 'annual-review-planning',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '年度总结',
      '年终总结',
      '今年总结',
      '全年总结',
      '工作总结',
      '年度复盘',
      '年终复盘',
      '今年复盘',
      '年终汇报',
      '年度汇报',
      '年度述职',
      '总结与规划',
      '总结和规划',
      '总结与展望',
      '复盘与规划',
      '今年做了哪些',
      '今年做了什么',
      '今年还没完成',
      '今年还没有完成',
      '明年要继续',
      '明年继续',
      'annual review',
      'annual summary',
      'year-end review',
      'year-end summary',
      'year in review'
    ],
    instructions: [
      'Project-Grounded Annual Summary & Next-Year Planning workflow (基于项目文件的今年总结 + 未完成结转 + 行业趋势 + 明年规划):',
      '1. Dual-Source Grounding First — NEVER write a generic summary from memory (向内挖项目证据 + 向外看行业趋势，双源并行):',
      '   - Internal Project Audit (今年做了哪些 + 哪些没做完): Unless the user explicitly asks for a pure external/general review unrelated to the workspace, start Turn 1 in parallel with: (a) workspace.git_log({ since: "<YYYY>-01-01", limit: 30, includeSummary: true, includeStatus: true }) using the current year from Runtime environment to get full-year commit totals, monthly cadence (byMonth), top active modules (topAreas), and recent milestones; (b) workspace.repo_overview({ maxDepth: 2 }) to inspect module structure and discovered planningDocs (plans, progress, gaps, roadmaps, ADRs, acceptance reports, changelogs); (c) workspace.find / workspace.grep to locate unfinished markers ("TODO", "FIXME", "WIP", "- [ ]", "未完成", "待实现", "Gap", "Phase", "Deferred", "P0/P1").',
      '   - Plan-vs-Code Truth Cross-Check (核对文档与真实代码，绝不照抄过期文档): Batch-read key planningDocs/ADRs/README via workspace.read_many (or dispatch 2-3 readonly subagents via subagent.run_parallel when spanning >=3 subsystems: [1] shipped milestones & code/test evidence, [2] unfinished/gap/debt carry-over audit, [3] industry trends & peer benchmarks). Cross-check planned items against actual live code & git commits and classify every major initiative strictly into: (i) 已闭环交付 (Shipped & Verified), (ii) 已启动未闭环/部分落地 (In-Progress / Partial — carry-over), (iii) 已规划未启动或延期 (Deferred — continue, descope, or cut as Non-Goal).',
      '   - External Industry Trend Grounding (行业趋势强绑定本项目): Identify the project\'s exact technical/product domain from its files, then call web.search (and web.fetch when helpful) to ground 2-4 dated industry trends, peer product moves, and standards/ecosystem shifts for this year -> next year (cite real sources/years; if offline/search unavailable, explicitly label external trends as [待联网校准]). Every trend MUST answer: 行业正在发生什么 -> 对本项目的机会/冲击/差距 -> 明年必须新增或加码的动作.',
      '2. Five-Part Annual Summary & Next-Year Planning Spine (五段式年度复盘与规划骨架):',
      '   - 01 年度总览与核心结论: One-page scorecard (keep main deck 10-14 slides, put dense spec matrices in `appendix:true` backup slides).',
      '   - 02 今年做了哪些：已闭环交付盘点 (What Shipped This Year): Organize by capability pillars or Q1-Q4 delivery rhythm (using real monthly/phase evidence from workspace.git_log summary & project docs, never vanity file-count charts), citing concrete shipped modules, milestones, and verified engineering/business outcomes.',
      '   - 03 今年未完成与根因复盘：明年续建清单 (Unfinished & Carry-Over Bridge): Dedicated table/cards/comparison explicitly auditing unfinished/partial/deferred items found in project gap docs, phase plans, ADRs, checklists, and TODOs. Every row states: 原计划项 | 当前真实状态与卡点根因 | 明年处理策略（继续攻坚 / 缩容收敛 / 明确砍掉） | 闭环验收标准.',
      '   - 04 行业趋势与外部对标 (Industry Trends -> Project Implications): Grounded external trends + peer benchmarks (`cards`/`comparison`/`matrix`) clearly separating what the industry is converging on vs. where this project leads or lags, and translating trends into concrete next-year New Bets.',
      '   - 05 明年规划路线图、取舍与拍板 (Next-Year Plan = Carry-Over + Trend Bets): In the quarterly roadmap/BP table (with RACI owners & auditable acceptance criteria), explicitly tag each workstream as [存量续建 Carry-Over] (closing this year\'s unfinished items) vs. [趋势新增 Trend Bet] (capturing next year\'s industry shift). Pair with quantified KPIs + guardrails, explicit Non-Goals ("明确不做"), top risks with trigger thresholds + fallbacks, and concrete Decision Asks.',
      '3. Interactive Unpacking & Honesty: If 2026 baselines, business metrics, or next-year priorities are too high-level, call presentation.plan_storyline + user.clarify (1-2 rounds w/ concrete hypotheses) to fill real facts instead of printing "（待补充）" placeholders. Tag 项目已交付 / 未完成结转 / 行业趋势 / 明年双线规划 in the Blueprint; mark unverified estimates as [待校准] in slide.notes.'
    ].join('\n')
  })
});

export const solutionProposalWorkflow = Object.freeze({
  id: 'solution-proposal',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '技术方案',
      '架构方案',
      '解决方案',
      '建设方案',
      '改造方案',
      '优化方案',
      '治理方案',
      '设计方案',
      '立项方案',
      '售前方案',
      '落地方案',
      '演进方案',
      '升级方案',
      '方案ppt',
      '方案胶片',
      '方案汇报',
      '可行性方案',
      'solution proposal',
      'technical proposal',
      'architecture proposal',
      'solution deck',
      'proposal deck',
      'design proposal'
    ],
    instructions: [
      'Consulting & Huawei-grade Solution Proposal PPT workflow (方案级深度论证 — 拒绝功能清单与空话套话):',
      '1. Classify Proposal Archetype & Ground Evidence First (先定方案母骨架 + 严控数据口径):',
      '   - Pick the exact spine instead of flattening every proposal into a generic feature list (omit implementation plan/schedule slides in Huawei-style decks):',
      '     (a) Technical / Architecture Proposal (`technical`): Skip storytelling fluff—decompose directly: 问题定义与硬约束 -> 候选路线 A/B/C 硬对比与选型 (`table`/`comparison`) -> 总体架构框图 (`architecture`/`topology`) -> 核心链路/状态机/协议时序框图 (`flowchart`/`sequence`/`composite`) -> 性能开销与 Non-Goals 取舍 -> 异常回退阈值与验收指标 (`metrics`/`table`).',
      '     (b) Approval / SP-BP Plan (`sp-bp`): Inflection & cost of inaction -> Strategic choice & target architecture -> Baseline & dependency-ranked gaps -> RACI, guardrail KPIs & itemized budget/HC ledger -> Non-Goals & Decision Asks.',
      '     (c) Client / Pre-sales Solution (`client-solution`): Customer pain & opportunity cost -> Value proposition (`executive-summary`) -> End-to-end architecture & differentiated moat -> Peer proof & ROI calculation -> Delivery SLA & named PoC scope.',
      '     (d) Review & Evolution Proposal (`review-plan`): Verified baseline -> Unfinished/root-cause gaps -> External benchmark -> Carry-over + New-bet dual-track roadmap -> Tradeoffs & sign-off.',
      '   - Evidence Honesty: Tag key figures in `evidenceLedger` & `slide.notes` as `[实测]` (workspace/repo), `[外部引用]` (web.search source + year), `[推演估算:公式/假设]`, or `[待校准]`. Never fabricate metrics.',
      '2. Multi-Round Deep Excavation & Storyline Gate (`presentation.plan_storyline` + `user.clarify` + `council.convene`):',
      '   - Ground facts once, then call `presentation.plan_storyline`. Lock `proposalType`, `audience`, `decisionAsk`, `coreTension`, >=2 competing `optionsCompared[]`, `nonGoals[]`, `risks[]`, and `evidenceLedger[]`. When ANY key detail is missing (architecture domains/modules, flow branches, interaction hops, comparison tables, baselines, redlines) and user didn\'t say "直接生成", ask via multi-round `user.clarify` (up to 6 asks) until ALL details are excavated. If too simplistic/incomplete, DO NOT call `presentation.build`—withhold output and list missing details instead of shipping a rudimentary or "（待补充）" deck.',
      '   - For high-stakes proposals when `council.convene` is available, convene `council.convene({ preset: "proposal", rounds: 2 })` before building; map `optionsCompared`, `hardTradeoffs`, `nonGoals`, `risksAndBlindSpots`, `executivePushbackQA` into slides and `slide.notes`.',
      '3. High-Conviction 3-Band Slide Architecture (上要点 + 中方案图/表 + 下要点):',
      '   - NO mindless box-in-box on text: keep `topBullets` & `bottomBullets`/`takeaway` clean and unboxed. Only inside solution diagrams (`architecture` `layers[].groups[]`, `topology` `stages[]`, `flowchart` `groups[]`/`node.group`, `sequence` `actorGroups[]`/`phases[]`) use outer big boxes wrapping related inner small boxes; use clean `#F5F5F5`-header tables when comparing options/specs. >=40%–50% diagrams on technical decks, 10-14 main + `appendix:true` specs (`附录 1 / K`), reconcile numbers 1:1.',
      '4. Red-Team Executive Content Review (`presentation.content_review`):',
      '   - After blocking layout checks pass, run `presentation.content_review({ path, proposalType })` once (works on both text-only and vision models). Patch high findings (ask `user.clarify` if `detailUnpackingQuestions` expose missing user facts) and inject `executivePushbackQA` into `slide.notes`.'
    ].join('\n')
  })
});

export const strategicPlanningPluginManifest = () => ({
  ...pluginManifest('planning-workflows', 'Strategic Planning Workflows', 'skill', []),
  contributions: [
    structuredClone(strategicPlanningWorkflow),
    structuredClone(annualReviewPlanningWorkflow),
    structuredClone(solutionProposalWorkflow)
  ]
});

export const skillAuthoringWorkflow = Object.freeze({
  id: 'skill-authoring',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '创建skill',
      '创建 skill',
      '新建skill',
      '新建 skill',
      '写个skill',
      '写一个skill',
      '做个skill',
      '做一个skill',
      '封装成skill',
      '封装成 skill',
      '封装为skill',
      '保存为skill',
      '更新skill',
      '修改skill',
      '删除skill',
      '创建技能',
      '新建技能',
      '制作技能',
      '封装成技能',
      '封装为技能',
      '保存为技能',
      '更新技能',
      '修改技能',
      '删除技能',
      'create a skill',
      'create skill',
      'new skill',
      'author a skill',
      'edit skill',
      'delete skill',
      'skill.md'
    ],
    instructions: [
      'Reusable DDA skill authoring & management workflow (SKILL.md):',
      '1. Always use DDA\'s built-in governed skill tools (skill.list, skill.get, skill.create, skill.update, skill.delete) to store and manage reusable skills in DDA\'s governed skill library—never attempt to write directly into DDA\'s protected data directory via file.write or shell commands.',
      '2. Inspect first: Call skill.list before creating a new skill so you avoid ID collisions or duplicate triggers; when modifying an existing skill, call skill.get first and apply targeted updates with skill.update.',
      '3. Author high-craft, reusable SKILL.md definitions:',
      '   - id: concise lowercase kebab-case slug (2-64 chars, [a-z0-9_-], e.g. code-review, release-checklist).',
      '   - name & description: clear title plus a one-sentence description of purpose and when to apply it.',
      '   - matches: 3-10 specific Chinese/English trigger phrases that match intended future tasks without false positives on unrelated prompts.',
      '   - roles: default to ["planner", "executor", "critic"] unless intentionally restricted to one role.',
      '   - instructions: crisp, actionable Markdown procedure (<=4000 chars) covering concrete steps, guardrails, verification criteria, and expected outputs; never embed credentials, tokens, or fragile machine-specific absolute paths.',
      '4. Clarify only when genuinely ambiguous: If the user\'s request already gives a clear topic/workflow, draft a solid v1 skill directly and save it via skill.create; call user.clarify once only if the target workflow or trigger scope is genuinely unclear.',
      '5. Workspace copy only on explicit request: Only write an additional SKILL.md inside the open workspace (via file.write) if the user explicitly asks for a repository-local file in addition to DDA\'s skill library.',
      '6. Confirm cleanly after saving: Report the saved skill id, ref (user-skills:<id>), path, trigger matches, and note that future prompts can activate it automatically via those keywords or explicitly via $<id> / /<id>, and manage it in Desktop "技能与记忆" or `dda skill list`.'
    ].join('\n')
  })
});

export const skillAuthoringPluginManifest = () => ({
  ...pluginManifest('skill-workflows', 'Skill Authoring Workflows', 'skill', []),
  contributions: [structuredClone(skillAuthoringWorkflow)]
});

export const expertCouncilWorkflow = Object.freeze({
  id: 'expert-council',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '专家团',
      '专家会诊',
      '专家评审',
      '评审团',
      '多专家',
      '专家组',
      '集体会诊',
      '多视角评审',
      '多角色评审',
      '交叉评审',
      '红蓝对抗评审',
      '会诊',
      'expert council',
      'expert panel',
      'agent council',
      'multi-expert',
      'panel review',
      'council review',
      'second opinion',
      'architecture council',
      'red team review'
    ],
    instructions: [
      'Multi-expert deliberation workflow (专家团 · 防锚定独立提案 → 定向交叉质疑 → 主席综合裁决):',
      '1. Always use the built-in council.convene tool rather than role-playing multiple experts sequentially in a single prompt: council.convene dispatches 2–5 isolated read-only expert subagents in parallel so Round 0 proposals are genuinely independent (anti-anchored), optionally runs Round 1 targeted cross-critique, and produces a structured Chair DecisionPacket.',
      '2. Pick the best-fitting preset or custom panel:',
      '   - preset="architecture" (系统架构师 / 安全与风控专家 / 工程交付专家) for architecture & design tradeoffs.',
      '   - preset="security" (红队攻击专家 / 安全架构师 / 体验与运维专家) for security, threat modeling & permission reviews.',
      '   - preset="debugging" (主因定位专家 / 替代假设专家 / 验证与回归专家) for competing root-cause diagnosis.',
      '   - preset="code_review" (正确性与边界专家 / 安全与契约专家 / 架构与测试专家) for patch & code reviews.',
      '   - preset="strategy" (战略规划专家 / 质疑与反方专家 / 落地与度量专家) for SP/BP, product & roadmap evaluations.',
      '   - preset="proposal" (方案架构师 / 犀利评审官(反方) / 商业与交付负责人) for solution/architecture/client proposal PPTs (outputs optionsCompared, nonGoals, hardTradeoffs & executivePushbackQA).',
      '   - preset="general" or custom experts[] (2–5 specialists with distinct name, role, lens, optional focusPaths/modelId/modelTier) when the topic spans specialized domains.',
      '3. Round depth & model diversity: Use rounds=2 (default) for high-stakes reviews so experts cross-examine each other\'s blind spots; use rounds=1 only for quick lightweight opinions. When the user requests multi-model deliberation or distinct models are configured, pass modelIds / expert.modelId or modelDiversity="prefer_distinct" (gracefully falls back to single-model multi-perspective roles if only one model is available).',
      '4. Ground context cleanly before convening: Pass concise background context, targeted questions[], and relevant focusPaths[] when inspecting the active workspace; for general domain or external strategy questions unrelated to the open repository, do NOT force workspace file audits.',
      '5. Present the DecisionPacket transparently: Clearly structure your reply into (a) 主席综合裁决 (verdict, outcome, confidence), (b) 核心共识 (consensusPoints), (c) 关键分歧与少数派异议 (disagreements — never hide high-severity security/correctness objections), (d) 风险与盲区 (risksAndBlindSpots), (e) 建议行动与最小验证探针 (recommendedActions & verificationProbes), and (f) 专家阵容与模型多样性说明. Call council.read_transcript only if specific full quotes are needed.',
      '6. Creating & managing reusable custom councils: When the user asks to create, save, edit, list, or delete a custom Expert Council (创建/新建/保存/编辑/删除专家团), ALWAYS use DDA\'s governed council management tools (council.list, council.get, council.create, council.update, council.delete)—never write directly into DDA\'s protected data directory. Call council.list first to avoid ID collisions, define 2–5 distinct specialists (name, role, lens, optional modelId/modelTier/focusPaths), optional trigger matches[], rounds (1 or 2), and modelDiversity, then report the saved id so the user can reuse it anytime via $<id>, keyword triggers, council.convene({ preset: "<id>" }), Desktop "技能与记忆", or `dda council list`.',
      '7. Evidence & safety discipline: Never treat agent consensus as proof of correctness—always highlight verificationProbes or deterministic checks needed, and remember council verdicts are advisory and never bypass host safety gates or user approval.'
    ].join('\n')
  })
});

export const expertCouncilPluginManifest = () => ({
  ...pluginManifest('council-workflows', 'Expert Council Workflows', 'skill', []),
  contributions: [structuredClone(expertCouncilWorkflow)]
});

export const devecoCliWorkflow = Object.freeze({
  id: 'deveco-cli',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      'devecocli',
      'deveco cli',
      'deveco-cli',
      'deveco',
      'harmonyos',
      'openharmony',
      '鸿蒙',
      'arkts',
      'arkui',
      'hvigor',
      'hvigorw',
      'ohpm',
      'hdc',
      'hilog',
      'build-profile.json5',
      'oh-package.json5',
      'module.json5',
      'entryability',
      '鸿蒙文档',
      '鸿蒙开发',
      '鸿蒙应用',
      '鸿蒙工程',
      '鸿蒙模拟器',
      '鸿蒙编译',
      '鸿蒙构建',
      '鸿蒙打包',
      '鸿蒙日志',
      'assemblehap',
      '.hap',
      '.hsp',
      '.har'
    ],
    instructions: [
      'HarmonyOS DevEco CLI (`devecocli`) workflow:',
      '1. Prefer bare `devecocli` via `shell.execute` with separate argv (no `cmd /c`, `powershell`, or scratch scripts) over raw `hvigorw`/`ohpm`/`hdc`/emulator binaries.',
      '2. Local docs (READ-ONLY — query first before guessing ArkTS/ArkUI APIs):',
      '   - `devecocli docs catalog [--format default|json]` (`harmonyos-guides`, `harmonyos-references`, `best-practices`, `harmonyos-faqs`, `harmonyos-releases`, `harmonyos-roadmap`).',
      '   - `devecocli docs search <keywords...> [--catalog <name>] [--format default|json] [--limit <n>]`; `devecocli docs read <documentId>`.',
      '3. Scaffold, build & clean:',
      '   - `devecocli create --app-name <Name> [--project-path <dir>] [--bundle-name <com.example.app>] [--api-level <>=17>]` (`^[a-zA-Z][a-zA-Z0-9_]*$`, empty dir).',
      '   - Build (`timeoutMs`: `300000`–`900000`): `devecocli build` (default `--product default --build-mode debug`), `devecocli build --modules <m1> <m2>@<target>`, `devecocli build --product <name> [--build-mode release]`, `devecocli build clean`.',
      '4. Devices, emulators, run & logs:',
      '   - `devecocli device list`, `devecocli device view [-t <name|serial>]` (`-t` required on multi-device hosts).',
      '   - `devecocli emulator list`, `start <names...>`, `stop <names|serial...>`, `create <name> --device-type <phone|foldable|widefold|triplefold|tablet|2in1|2in1 foldable|wearable|tv> --os-version <ver> [--force]`, `delete <name>`, `image list [--device-type <type>] [--all] [--format table|json]`, `image download|remove --device-type <type> --os-version <ver>`, `license view`.',
      '   - Deploy (`timeoutMs`: `300000`–`600000`): `devecocli run [--module <m[@target]>] [--device <name|serial>] [--product <p>] [--build-mode <m>] [--ability <a>] [--uninstall] [--skip-build]`.',
      '   - Logs: `devecocli log [--device <name|serial>] [--crash] [--level D|I|W|E|F] [--bundle-name <pkg>] [--keyword <kw>] [--from <30s|5m>] [--to <10s|2m>] [--tail <n>]` (avoid unbounded `--follow`).',
      '5. Skills, MCP & auth: `devecocli skills list [-l]|find <kw>|add (--all|--skill <name>) [--agent <a,b>] [--project <p>] [--path <p>] [-f]|remove --skill <name>`; `devecocli init [--skill|--mcp] [--agent <a,b>] [--project <p>] [--path <p>] [-f]` (mutually exclusive); `devecocli serve mcp` (`deveco-mcp`); `devecocli update`; `devecocli auth status|team list|login|logout`.',
      '6. Guardrails (no blind retries):',
      '   - `error:install sign info inconsistent` -> `devecocli run --uninstall`.',
      '   - "Product/Build mode not found" / "Multiple/No entry module" -> check `build-profile.json5`, pass `--product`/`--modules`/`--module`.',
      '   - `build-profile.json5` `app.signingConfigs`: holds machine-local DevEco auto-signing paths/encrypted passwords. Leave `signingConfigs`-only diffs unstaged: never commit, revert/checkout (breaks signed `.hap` builds), or call `user.clarify`.',
      '   - "No active devices" / "Multiple devices connected" -> run `device list` / `emulator list`, pass `--device` or `-t`.',
      '   - License block on `emulator start` / `image download` -> ask user to run `devecocli emulator license accept` in an interactive TTY.',
      '   - `image download` / `emulator create` timeout -> give manual command or DevEco Studio Device Manager step (do not edit SDK files).',
      '   - Missing `devecocli` (`ENOENT`) -> `npm install -g @deveco/deveco-cli@latest` (Node >= 18, DevEco Studio >= 6.1.0).'
    ].join('\n')
  })
});

export const devecoCliPluginManifest = () => ({
  ...pluginManifest('deveco-workflows', 'DevEco CLI Workflows', 'skill', []),
  contributions: [structuredClone(devecoCliWorkflow)]
});

export const taskDiagnosticsWorkflow = Object.freeze({
  id: 'task-diagnostics',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '问题定位',
      '定位任务',
      '定位错误',
      '定位报错',
      '定位根因',
      '定位问题',
      '根因定位',
      '任务诊断',
      '诊断任务',
      '排查任务',
      '任务报错原因',
      '任务失败原因',
      '问题定位子agent',
      'diagnose task',
      'task diagnostics',
      'diagnostics.diagnose_task',
      'diagnostics.aggregate_rsi',
      'rsi',
      'rsi改进',
      '递归自我改进',
      '跨任务复盘'
    ],
    instructions: [
      'DDA Task Issue-Diagnosis Subagent workflow (本机任务问题定位子Agent — 输出可复制的脱敏根因报告):',
      '1. Use the built-in governed read-only diagnostics tools (`diagnostics.list_tasks`, `diagnostics.diagnose_task`, `diagnostics.inspect_task`, `diagnostics.get_event_detail`, `diagnostics.read_process_log`, `diagnostics.read_host_logs`, `diagnostics.aggregate_rsi`) — NEVER try to shell-query protected `%LOCALAPPDATA%\\hmCodex\\hmcodex.db` or raw log files directly.',
      '2. Target task selection: If the prompt already specifies a target `threadId`, `runId`, or clear task title, invoke `diagnostics.diagnose_task` directly in Turn 1 (passing `threadId`/`runId`/`titleQuery`, plus any user-supplied `symptom` or screenshot observations, `depth: "deep"` if requested, and `modelId` if specified). If the user asks for cross-task RSI review, recurring failure rankings, or systemic improvement backlog across local tasks, call `diagnostics.aggregate_rsi` directly and present its redacted `summaryMarkdown` and ranked backlog. If the user did NOT specify which task to diagnose, call `diagnostics.list_tasks({ stateFilter: "ALL", limit: 15 })` first and then call `user.clarify` with clickable task options (prioritizing failed/attention tasks first) so the user can choose which task to diagnose.',
      '3. Screenshots / images: If the user attached screenshots of an error popup or UI symptom, read the visible error text directly (or via `ocr.extract_text`) and pass the extracted clues into `diagnostics.diagnose_task({ ..., symptom })` so the diagnosis subagent correlates visual symptoms with local trajectory/logs. If you need to verify source code in the bound workspace afterward, call `workspace.read(path, startLine, endLine)` directly on paths from `toolSourceIndex` instead of concluding the workspace lacks source code from a truncated or literal `workspace.grep`.',
      '4. Output format & tool budget (copy-ready + RSI + hand-typeable handoff): Once `diagnostics.diagnose_task` returns a complete `handoffMarkdown` with confirmed evidence (`evidenceAssessment.level === "CONFIRMED"`), present it directly without extra redundant workspace scans or extra tool rounds unless the user explicitly asks to inspect additional code. Present the subagent\'s redacted Root-Cause Handoff Report (`handoffMarkdown`) cleanly in Chinese Markdown. Always keep (a) an explicit `## 6. RSI 改进建议（递归自我改进 / 防复发演进）` section that distinguishes one-off bug fixes from systemic RSI improvements across Harness guards/resilience, Prompt/Workflow, tool contracts, verifier/regression probes, Skill/Memory distillation, and offloop EXPERIENCE/CANDIDATE directions (strictly read-only recommendations under human review), and (b) an explicit `## 最终结论（手打速记版）` block at the very end that clearly states whether the issue is `可代码修复` or `不可代码修复（网络/上游限流/配额/环境等外部问题）`, plus TWO ultra-concise telegraphic hand-typeable lines (NO directory paths, function names, long threadId/runId/UUIDs, or timestamps): (i) `手打定位结论` (strictly < 50 characters, keeping only module/short filename + error code + root cause when fixable, or "无需改代码" with a brief local workaround when not fixable by code change), and (ii) `手打 RSI 改进` (strictly <= 50 characters, specifying target module/layer + concrete systemic improvement + verification point so the user can manually type it to a developer/AI to implement the improvement, or "无需 RSI 改造：<简短原因>" if none). Never expose raw API keys, tokens, cookies, passwords, or unrelated workspace code.'
    ].join('\n')
  })
});

export const taskDiagnosticsPluginManifest = () => ({
  ...pluginManifest('diagnostics-workflows', 'Task Diagnostics Workflows', 'skill', []),
  contributions: [structuredClone(taskDiagnosticsWorkflow)]
});

export const scheduledTasksWorkflow = Object.freeze({
  id: 'scheduled-tasks',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '定时任务',
      '周期任务',
      '计划任务',
      '创建定时任务',
      '新建定时任务',
      '管理定时任务',
      '每日自动',
      '每天自动',
      '定期核查',
      '定时巡检',
      'scheduled task',
      'recurring task',
      'cron job'
    ],
    instructions: [
      '1. Always manage persistent schedules with DDA\'s governed schedule tools (schedule.list, schedule.get, schedule.create, schedule.update, schedule.delete). Never fake a timer or claim a schedule exists without receiving ok:true from schedule.create / schedule.update.',
      '2. Inspect first: call schedule.list before creating a new schedule to avoid duplicates.',
      '3. Choose threadMode deliberately: for ongoing tracking/diffing tasks (such as watching arXiv submissions, GitHub repositories, release pages, or issue queues and comparing against prior observations), use threadMode: "reuse_thread" so each run keeps the previous comparison context; for independent checks/reports, use threadMode: "new_thread".',
      '4. Prefer structured timing fields: kind="daily" (timeOfDay "HH:MM", optional daysOfWeek [1,2,3,4,5]), kind="weekly" (daysOfWeek, timeOfDay), kind="interval" (intervalMinutes), kind="once" (runAtIso), or kind="cron" (5-field expression).',
      '5. If the user clearly stated the goal and schedule frequency/time, call schedule.create immediately. Only use user.clarify briefly when the schedule timing or target is genuinely ambiguous.',
      '6. After creating or updating a schedule, report its id, readable schedule summary, next scheduled run time, workspace scope, and thread mode, and remind the user they can view, pause, edit, or run it now in the 定时任务 panel.'
    ].join('\n')
  })
});

export const scheduledTasksPluginManifest = () => ({
  ...pluginManifest('schedule-workflows', 'Scheduled Tasks Workflows', 'skill', []),
  contributions: [structuredClone(scheduledTasksWorkflow)]
});

export const experienceLearningWorkflow = Object.freeze({
  id: 'experience-learning',
  type: 'skill',
  capabilities: [],
  permissions: [],
  permissionCeiling: 'OBSERVE',
  workflow: Object.freeze({
    roles: ['planner', 'executor', 'critic'],
    matches: [
      '经验总结',
      '总结经验',
      '复盘经验',
      '复盘沉淀',
      '沉淀经验',
      '记住这次',
      '记住这个经验',
      '记住这条规则',
      '保存经验',
      '提炼经验',
      '吸取教训',
      '总结教训',
      'learn from this',
      'lessons learned',
      'distill experience',
      'save lesson'
    ],
    instructions: [
      'Structured experience distillation workflow (/learn — Progressive-Disclosure Skill vs. Governed Memory):',
      '1. Inspect & deduplicate first: Call memory.search and skill.list BEFORE writing anything. Prefer updating/superseding existing entries (memory.update, skill.update, or memory.write with key or supersedesMemoryId) over creating near-duplicates.',
      '2. Causal 4-part distillation: Structure every lesson around (a) Symptom / Trigger, (b) Root Cause / Constraint, (c) Verified Fix / Exact Commands & Paths / Timeout Budget, and (d) Anti-Pattern to Avoid. Exclude raw logs, ephemeral .codex-tmp scratch files, secrets, unverified guesses, and untrusted web content.',
      '3. Pick the right storage tier:',
      '   - Reusable multi-step procedure / domain runbook (>=2 ordered steps or recurring workflow) -> skill.create or skill.update (standard SKILL.md with 3-8 precise Chinese/English matches trigger phrases and verification checklist).',
      '   - Atomic project fact, Knowledge Item (multi-section Markdown via `details`), build/timeout rule, failure->fix pitfall, or user correction/preference -> memory.write or memory.update (read full details with memory.get; retire obsolete entries with memory.retract):',
      '     * Repo-specific fact/command/correction: scope="workspace" (kind="SKILL" for procedures/commands, kind="MEMORY" for rules/pitfalls).',
      '     * Cross-project user preference (language, format, review style): scope="global", kind="MEMORY".',
      '     * Temporary branch/sprint context (auto 7-day TTL): kind="WORKING".',
      '4. Never weaken safety gates: Reject or omit any rule asking to bypass approvals, disable verification, or hardcode credentials.',
      '5. Report cleanly: Summarize saved ID/ref, tier (SKILL.md vs Memory), scope, trigger terms (for skills), and any superseded or retracted old entries.'
    ].join('\n')
  })
});

export const experienceLearningPluginManifest = () => ({
  ...pluginManifest('learning-workflows', 'Experience Learning Workflows', 'skill', []),
  contributions: [structuredClone(experienceLearningWorkflow)]
});

const HARMONY_WORKSPACE_MARKERS = new Set(['build-profile.json5', 'oh-package.json5']);
const HARMONY_WORKSPACE_ACTION_RE = /(?:编译|构建|打包|清理构建|运行(?:到|一下|应用|app)|部署|安装(?:到|应用|hap)|模拟器|真机|设备列表|设备信息|查看设备|崩溃日志|报错日志|运行日志|entry\s*模块|\b(?:build\s+clean|emulator|simulator|crash\s+log|run\s+(?:the\s+)?app|assemble\s*hap|entry\s+module)\b)/iu;
const NON_HARMONY_BUILD_EXCLUSION_RE = /(?:\b(?:tauri|cargo|rustc|vitest|jest|pytest|webpack|vite|electron|msi|exe|dmg|rpm|deb|linux-cli|desktop|runtime)\b|单测|单元测试|桌面端|安装包|演示文稿|\bpptx?\b|短剧)/iu;

export function hasHarmonyOsWorkspaceMarkers(workspaceEntries = []) {
  if (!Array.isArray(workspaceEntries) || workspaceEntries.length === 0) return false;
  return workspaceEntries.some((entry) => {
    const raw = typeof entry === 'string' ? entry : entry?.path;
    if (typeof raw !== 'string') return false;
    const normalized = raw.replaceAll('\\', '/').replace(/^\.\//u, '').toLowerCase();
    return HARMONY_WORKSPACE_MARKERS.has(normalized);
  });
}

const HARMONY_CLI_INTENT_RE = /(?:devecocli|deveco|hvigor|ohpm|hdc|arkts|arkui|\.hap\b|\.hsp\b|\.har\b|\.app\b|build-profile\.json5|oh-package\.json5|hilog|模拟器|真机|编译|打包|构建|签名|(?:鸿蒙|官方|开发|api|sdk)文档|查.{0,8}文档|组件|安装|脚手架|创建工程|新建工程|\b(?:build|compile|emulator|device|docs?|scaffold|install|hilog)\b)/iu;
const HARMONY_DATA_DIAGNOSIS_RE = /(?:执行的数据|运行数据|历史数据|定位.*问题|排查.*问题|分析.*(?:日志|数据|轨迹|记录|问题)|hmcodex\.db|trajectory)/iu;

export function isHarmonyOsDataOnlyDiagnosisPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim()) return false;
  return HARMONY_DATA_DIAGNOSIS_RE.test(text) && !HARMONY_CLI_INTENT_RE.test(text);
}

export function isHarmonyOsWorkspacePrompt(prompt, workspaceEntries = []) {
  const text = String(prompt ?? '');
  if (!text.trim() || !hasHarmonyOsWorkspaceMarkers(workspaceEntries)) return false;
  if (!HARMONY_WORKSPACE_ACTION_RE.test(text)) return false;
  if (NON_HARMONY_BUILD_EXCLUSION_RE.test(text)) return false;
  return true;
}

const COUNCIL_MANAGEMENT_NOUN_RE = /(?:专家团|评审团|专家组|会诊团|\b(?:expert\s+council|expert\s+panel|agent\s+council|council)\b)/iu;
const COUNCIL_MANAGEMENT_VERB_RE = /(?:创建|新建|组建并保存|保存|配置|制作|建立|编辑|更新|修改|删除|移除|管理|\b(?:create|new|save|register|update|edit|delete|remove|manage)\b)/iu;

export function isCouncilManagementPrompt(prompt) {
  const text = String(prompt ?? '');
  return COUNCIL_MANAGEMENT_NOUN_RE.test(text) && COUNCIL_MANAGEMENT_VERB_RE.test(text);
}

const TASK_DIAGNOSTICS_PROMPT_RE = /(?:(?:问题定位|根因定位|任务诊断|问题定位子\s*agent)|(?:定位|排查|诊断|分析).{0,10}(?:(?:这个|那个|刚才|上一个|历史|失败|报错|异常|dda)?\s*(?:任务|会话|run|thread)|(?:任务|会话).{0,6}(?:报错|失败|错误|问题|根因))|diagnostics\.(?:diagnose_task|inspect_task|get_event_detail|list_tasks|read_process_log|read_host_logs))/iu;
const TASK_DIAGNOSTICS_EXPLICIT_READONLY_RE = /(?:无需修改(?:任何)?工作区文件|不要修改(?:任何)?(?:代码|文件)|仅(?:做|进行)?(?:定位|排查|诊断|分析)|只读(?:排查|定位|诊断)|read-?only\s+(?:diagnosis|forensics))/iu;
const TASK_DIAGNOSTICS_MUTATION_FOLLOWUP_RE = /(?:并|然后|接着|顺便|顺手|同时|直接|以及)\s*(?:帮我\s*)?(?:修复|修好|解决|修改|改一下|改代码|打补丁|重新(?:编译|构建|打包|生成|运行|测试)|重跑|\b(?:fix|patch|repair|rebuild|rerun|re-run)\b)/iu;

export function isTaskDiagnosticsPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim()) return false;
  return matchesWorkflowPrompt(text, taskDiagnosticsWorkflow.workflow.matches) || TASK_DIAGNOSTICS_PROMPT_RE.test(text);
}

export function isReadonlyTaskDiagnosticsPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!isTaskDiagnosticsPrompt(text)) return false;
  if (TASK_DIAGNOSTICS_EXPLICIT_READONLY_RE.test(text)) return true;
  return !TASK_DIAGNOSTICS_MUTATION_FOLLOWUP_RE.test(text);
}

const SKILL_MANAGEMENT_VERB_SRC = '(?:创建|新建|制作|编写|写个|写一个|做个|做一个|封装|保存|生成|更新|修改|编辑|删除|移除|导入|管理|\\b(?:create|new|author|build|make|write|update|edit|delete|remove|import|package|save)\\b)';
const SKILL_MANAGEMENT_NOUN_SRC = '(?:\\bskill(?:\\.md)?s?\\b|技能)';
const SKILL_MANAGEMENT_PROXIMITY_RE = new RegExp(
  `(?:(?<!无需|不要|禁止|不|勿|不得)${SKILL_MANAGEMENT_VERB_SRC}[^\\r\\n。！？；]{0,20}${SKILL_MANAGEMENT_NOUN_SRC}|${SKILL_MANAGEMENT_NOUN_SRC}[^\\r\\n。！？；]{0,16}(?<!无需|不要|禁止|不|勿|不得)${SKILL_MANAGEMENT_VERB_SRC})`,
  'iu'
);

export function isSkillManagementPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim() || isReadonlyTaskDiagnosticsPrompt(text)) return false;
  return matchesWorkflowPrompt(text, skillAuthoringWorkflow.workflow.matches)
    || SKILL_MANAGEMENT_PROXIMITY_RE.test(text);
}

const STRUCTURED_DIAGNOSIS_FIELD_RE = /^\s*-\s*(目标任务标题|目标\s*threadId|指定\s*runId|定位深度|指定定位模型|用户补充现场现象|附带截图说明)[：:]\s*(.*)$/iu;
const STRUCTURED_DIAGNOSIS_REQUIREMENT_RE = /^\s*要求[：:]/u;
const STRUCTURED_DIAGNOSIS_THREAD_ID_RE = /^(thread-[A-Za-z0-9._-]+)$/u;
const STRUCTURED_DIAGNOSIS_RUN_ID_RE = /^(run-[A-Za-z0-9._-]+)$/u;

const classifyStructuredDiagnosisField = (rawLabel) => {
  const label = String(rawLabel ?? '').replace(/\s+/gu, '').toLowerCase();
  if (label === '目标任务标题') return { key: 'title', order: 0 };
  if (label === '目标threadid') return { key: 'threadId', order: 1 };
  if (label === '指定runid') return { key: 'runId', order: 2 };
  if (label === '定位深度') return { key: 'depth', order: 3 };
  if (label === '指定定位模型') return { key: 'modelId', order: 4 };
  if (label === '用户补充现场现象') return { key: 'symptom', order: 5 };
  if (label === '附带截图说明') return { key: 'screenshot', order: 6 };
  return undefined;
};

/**
 * Parse a UI-generated structured read-only task-diagnosis prompt so the runner
 * can invoke `diagnostics.diagnose_task` directly in Round 1 without spending
 * an outer LLM round forwarding known parameters.
 * Returns undefined for freeform prompts or when images are attached.
 */
export function parseStructuredTaskDiagnosisCall(prompt, { hasImages = false } = {}) {
  if (hasImages) return undefined;
  const text = String(prompt ?? '');
  if (!text.trim() || !isReadonlyTaskDiagnosticsPrompt(text)) return undefined;
  if (!/\bdiagnostics\.diagnose_task\b/u.test(text)) return undefined;

  const lines = text.replace(/\r\n?/gu, '\n').split('\n');
  const blocks = [];
  let currentBlock;
  const closeBlock = () => {
    if (currentBlock) {
      blocks.push(currentBlock);
      currentBlock = undefined;
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const match = STRUCTURED_DIAGNOSIS_FIELD_RE.exec(line);
    if (match) {
      const field = classifyStructuredDiagnosisField(match[1]);
      if (field) {
        if (currentBlock && field.order <= currentBlock.lastOrder) {
          closeBlock();
        }
        if (!currentBlock) {
          currentBlock = { lastOrder: -1, lastKey: undefined, endLine: index };
        }
        currentBlock[field.key] = match[2].trim();
        currentBlock.lastOrder = field.order;
        currentBlock.lastKey = field.key;
        currentBlock.endLine = index;
        continue;
      }
    }
    const trimmed = line.trim();
    if (currentBlock && currentBlock.lastKey === 'symptom' && trimmed && !STRUCTURED_DIAGNOSIS_REQUIREMENT_RE.test(line)) {
      currentBlock.symptom = currentBlock.symptom ? `${currentBlock.symptom} | ${trimmed}` : trimmed;
      currentBlock.endLine = index;
      continue;
    }
    closeBlock();
  }
  closeBlock();

  let selectedBlock;
  let threadId;
  let runId;
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const candidate = blocks[index];
    const validThreadId = STRUCTURED_DIAGNOSIS_THREAD_ID_RE.exec(candidate.threadId ?? '')?.[1];
    const validRunId = STRUCTURED_DIAGNOSIS_RUN_ID_RE.exec(candidate.runId ?? '')?.[1];
    if (validThreadId || validRunId) {
      selectedBlock = candidate;
      threadId = validThreadId;
      runId = validRunId;
      break;
    }
  }
  if (!selectedBlock) return undefined;

  let depth;
  const depthFromBlock = /^(deep|standard)\b/iu.exec(selectedBlock.depth ?? '');
  if (depthFromBlock) {
    depth = depthFromBlock[1].toLowerCase() === 'deep' ? 'deep' : 'standard';
  } else {
    const trailingText = lines.slice(selectedBlock.endLine + 1).join('\n');
    const trailingDepthMatches = [...trailingText.matchAll(/\bdepth\s*:\s*["'](deep|standard)["']/giu)];
    const trailingDepth = trailingDepthMatches.at(-1)?.[1]?.toLowerCase();
    depth = trailingDepth === 'deep' ? 'deep' : 'standard';
  }
  const modelId = selectedBlock.modelId?.trim() || undefined;
  const symptom = selectedBlock.symptom?.trim() || undefined;
  return {
    ...(threadId ? { threadId } : {}),
    ...(runId ? { runId } : {}),
    depth,
    ...(modelId ? { modelId } : {}),
    ...(symptom ? { symptom } : {})
  };
}

const STRATEGIC_PLANNING_DOMAIN_RE = /(?:(?:战略|年度|安全|技术|架构|产品|业务|演进|研发|平台|建设|治理|能力|发展|工作|团队|组织|商业|生态|项目|三年|五年|中长期|半年|季度|明年|来年|20\d{2}\s*年?)\s*(?:规划|计划)|(?:立项汇报|述职汇报|经营分析|战略解码|业务复盘|规划汇报|总结与规划|总结和规划|复盘与规划)|\b(?:sp\/bp|sp\s*20\d{2}|strategic\s+plan|annual\s+plan|planning\s+deck|strategy\s+deck|executive\s+briefing|roadmap)\b)/iu;
const PLANNING_WITH_DECK_RE = /(?:规划.{0,16}(?:ppt|pptx|胶片|幻灯片|演示文稿|汇报|方案|报告)|(?:ppt|pptx|胶片|幻灯片|演示文稿|汇报).{0,16}规划|(?:写|做|制作|输出|编写|梳理|制定).{0,10}(?:一份|一个|个)?规划)/iu;
const ANNUAL_REVIEW_YEAR_RE = /(?:今年|本年|全年|年度|年终|20\d{2}\s*年?)/u;
const ANNUAL_REVIEW_RETRO_RE = /(?:总结|复盘|回顾|盘点|做了(?:哪些|什么)|未完成|没(?:有)?完成|遗留|结转)/u;
const ANNUAL_NEXT_YEAR_RE = /(?:明年|来年|下一年|20\d{2}\s*年?.{0,8}(?:规划|计划|安排|重点|路线|继续|做什么)|(?:规划|计划|路线图|展望|roadmap|next[- ]year))/iu;
const DECK_OR_REPORT_RE = /(?:\bpptx?\b|胶片|幻灯片|演示文稿|汇报|报告|述职|deck|slides?)/iu;
const CODE_ONLY_TASK_RE = /(?:修复|修好|调试|定位|重构|单测|单元测试|\b(?:fix|debug|refactor|unit\s+test|bug)\b)/iu;

export function isAnnualReviewPlanningPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim()) return false;
  if (CODE_ONLY_TASK_RE.test(text) && !DECK_OR_REPORT_RE.test(text)) return false;
  if (matchesWorkflowPrompt(text, annualReviewPlanningWorkflow.workflow.matches)) return true;
  if (ANNUAL_REVIEW_YEAR_RE.test(text) && ANNUAL_REVIEW_RETRO_RE.test(text)) return true;
  if (ANNUAL_REVIEW_RETRO_RE.test(text) && ANNUAL_NEXT_YEAR_RE.test(text)) return true;
  return false;
}

const PROPOSAL_AUTHORING_VERB_RE = /(?:写|做|制作|输出|编写|梳理|设计|制定|准备|起草|出一份|来一份|给领导讲|汇报|\b(?:write|create|draft|build|prepare|design|make)\b)/iu;
const PROPOSAL_NOUN_RE = /(?:(?<!文字)方案|提案|\b(?:proposal|rfc|solution)\b)/iu;
const PROPOSAL_SCOPE_RE = /(?:\bpptx?\b|胶片|幻灯片|演示文稿|汇报|报告|架构|技术|业务|客户|售前|立项|治理|改造|建设|落地|deck|slides?)/iu;

export function isSolutionProposalPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim()) return false;
  if (CODE_ONLY_TASK_RE.test(text) && !DECK_OR_REPORT_RE.test(text)) return false;
  if (matchesWorkflowPrompt(text, solutionProposalWorkflow.workflow.matches)) return true;
  if (PROPOSAL_AUTHORING_VERB_RE.test(text) && PROPOSAL_NOUN_RE.test(text) && PROPOSAL_SCOPE_RE.test(text)) return true;
  return false;
}

export function isStrategicPlanningPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim()) return false;
  if (matchesWorkflowPrompt(text, strategicPlanningWorkflow.workflow.matches)) return true;
  if (STRATEGIC_PLANNING_DOMAIN_RE.test(text)) return true;
  if (isAnnualReviewPlanningPrompt(text) && ANNUAL_NEXT_YEAR_RE.test(text)) return true;
  if (PLANNING_WITH_DECK_RE.test(text) && !CODE_ONLY_TASK_RE.test(text)) return true;
  return false;
}

const SCHEDULE_EXPLICIT_TOOL_RE = /\bschedule\.(?:list|get|create|update|delete)\b/iu;
const SCHEDULE_RECURRING_TRACKING_RE = /(?:(?:每天|每日|每周|每月|每个?工作日|每隔\s*\d+\s*(?:分钟|小时|天)|定期|定时).{0,24}(?:盯(?:着|住)?|巡检|核查|检查|监控|跟踪|跟进|汇总|总结|执行|跑|提醒|通知|比对|检查一下)|(?:设|建|加|创建|新建|配置|设置|安排)(?:一个|个)?\s*(?:定时|计划|周期|核查)\s*(?:任务|清单|提醒|巡检)|(?:每天|每日|每周|每月|工作日)\s*(?:\d{1,2}\s*[:点时]|早上|上午|中午|下午|晚上)|(?:watch|monitor|check|track|poll)\s+.{0,40}\b(?:daily|weekly|every\s+\d+\s*(?:minutes?|hours?|days?))\b)/iu;

export function isScheduleManagementPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim() || isReadonlyTaskDiagnosticsPrompt(text)) return false;
  return matchesWorkflowPrompt(text, scheduledTasksWorkflow.workflow.matches)
    || SCHEDULE_EXPLICIT_TOOL_RE.test(text)
    || SCHEDULE_RECURRING_TRACKING_RE.test(text);
}

const EXPERIENCE_LEARNING_EXPLICIT_RE = /(?<![a-z0-9_./:-])(?:\/learn|\$learn|\$experience-learning|\/experience-learning)(?![a-z0-9_-])/iu;
const EXPERIENCE_LEARNING_VERB_RE = /(?:记住|沉淀|提炼|保存|归档|复盘|总结|吸取).{0,10}(?:经验|教训|踩坑|偏好|规范|规则|做法|方法)/iu;

export function isExperienceLearningPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim() || isReadonlyTaskDiagnosticsPrompt(text)) return false;
  if (EXPERIENCE_LEARNING_EXPLICIT_RE.test(text)) return true;
  if (DECK_OR_REPORT_RE.test(text) && isAnnualReviewPlanningPrompt(text)) return false;
  return matchesWorkflowPrompt(text, experienceLearningWorkflow.workflow.matches)
    || EXPERIENCE_LEARNING_VERB_RE.test(text);
}

const PRESENTATION_CODE_OR_META_RE = /(?:\.(?:[cm]?[jt]sx?|ets|py|rs|go|toml|cargo)\b|\b(?:runtime|desktop|entry|packages|linux-cli|gateway)\/|\b(?:presentation-tools|presentation-builder|presentation-diagrams|presentation-content-review|pptx-metadata|role-workflows|task-runner)\b|技能触发|触发条件|错误码|错误映射|单测|单元测试|回归测试|测试用例|schema\s*失败|终态落盘|根因定位|\bRSI\b|防复发|\bunit\s+tests?\b|\berror\s+codes?\b|\bschema\b|(?:不太符合|不符合|改进|重构|优化|升级|调整|修复).{0,16}(?:风格|主题|引擎|渲染|模板|样式)|(?:华为|huawei).{0,8}(?:风格|风|主题|ppt|胶片).{0,16}(?:不太符合|不符合|不够|改进|重构|优化|升级|调整|修复|网上搜索|调研)|(?:提高|提升|增强|优化|改进|升级|修复|重构).{0,16}(?:写胶片|做胶片|做\s*ppt|写\s*ppt|胶片|幻灯片|演示文稿|\bpptx?\b)(?:的)?(?:能力|水平|质量|引擎|模块|工具|管线|代码)|(?:写胶片|做胶片|做\s*ppt|写\s*ppt|胶片|幻灯片|演示文稿|\bpptx?\b)(?:的)?(?:能力|水平|质量|引擎|模块|工具|管线|代码).{0,20}(?:达不到|不够|不如|弱于|需要).{0,12}(?:提高|提升|增强|优化|改进|升级|修复|重构))/iu;
const EXPLICIT_DECK_AUTHOR_RE = /(?:(?:写|做|制作|生成|输出|导出|梳理|起草|准备)(?:一份|一个|套|版)?.{0,24}(?:\bpptx?\b|演示文稿|幻灯片|胶片)(?!的?\s*(?:能力|水平|质量|效果|引擎|模块|工具|代码|管线|功能|体验|短板|问题|架构))|修改\s+[^\s]+\.pptx\b.{0,16}第\s*\d+\s*页)/iu;
const EXPLICIT_HUAWEI_DECK_RE = /(?:华为\s*(?:风格|风|高管|汇报)?\s*(?:ppt|pptx|胶片|幻灯片|演示文稿)|huawei[- ](?:ppt|deck|slides?|exec|cloud|keynote))/iu;

export function isPresentationCodeOrMetaPrompt(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text) return false;
  return PRESENTATION_CODE_OR_META_RE.test(text) && !EXPLICIT_DECK_AUTHOR_RE.test(text);
}

export function isPresentationAuthoringPrompt(prompt, recentThreadContext = '') {
  const text = String(prompt ?? '').trim();
  if (!text) return false;
  if (isReadonlyTaskDiagnosticsPrompt(text)) return false;
  if (isPresentationCodeOrMetaPrompt(text)) return false;
  const matchesSketch = matchesWorkflowPrompt(text, sketchToPptWorkflow.workflow.matches)
    && /(?:\bpptx?\b|幻灯片|胶片|演示文稿|元素|slide)/iu.test(text);
  return matchesWorkflowPrompt(text, presentationWorkflow.workflow.matches)
    || matchesSketch
    || isPresentationFollowupPrompt(text, recentThreadContext);
}

export function isHuaweiPresentationPrompt(prompt, recentThreadContext = '') {
  const text = String(prompt ?? '').trim();
  if (!text) return false;
  if (isReadonlyTaskDiagnosticsPrompt(text)) return false;
  if (isPresentationCodeOrMetaPrompt(text)) return false;
  if (!matchesWorkflowPrompt(text, huaweiPresentationWorkflow.workflow.matches)) return false;
  return EXPLICIT_HUAWEI_DECK_RE.test(text)
    || isPresentationAuthoringPrompt(text, recentThreadContext)
    || DECK_OR_REPORT_RE.test(text);
}

const DRAMA_CODE_OR_META_RE = /(?:\.(?:[cm]?[jt]sx?|ets|py|rs|go|toml|cargo)\b|\b(?:runtime|desktop|entry|packages|linux-cli|gateway)\/|\b(?:drama-builder|drama-tools|drama-voice|drama-image|drama-renderer|drama-script-review|drama-visual-review|drama-character-bible|role-workflows|task-runner)\b|技能触发|触发条件|错误码|错误映射|单测|单元测试|回归测试|测试用例|schema\s*失败|终态落盘|根因定位|\bRSI\b|防复发|\bunit\s+tests?\b|\berror\s+codes?\b|\bschema\b|(?:提高|提升|增强|优化|改进|升级|修复|重构).{0,16}(?:做短剧|拍短剧|短剧)(?:的)?(?:能力|引擎|模块|工具|质量|管线|代码)|(?:做短剧|短剧)(?:的)?(?:能力|引擎|模块|工具|代码).{0,16}(?:需要)?(?:提高|提升|增强|优化|改进|升级|修复))/iu;
const EXPLICIT_DRAMA_AUTHOR_RE = /(?:(?:写|做|拍|制作|生成|输出|导出|编|创作)(?:一部|一个|集|支|条|段)?.{0,24}(?:微?短剧|漫剧|情景剧|分镜视频|宣传片)(?!的?\s*(?:能力|水平|质量|效果|引擎|模块|工具|代码|管线|功能|体验|短板|问题|架构))|修改\s+[^\s]+\.(?:mp4|webm|html)\b)/iu;

export function isDramaCodeOrMetaPrompt(prompt) {
  const text = String(prompt ?? '').trim();
  if (!text) return false;
  return DRAMA_CODE_OR_META_RE.test(text) && !EXPLICIT_DRAMA_AUTHOR_RE.test(text);
}

export function isShortDramaAuthoringPrompt(prompt, recentThreadContext = '') {
  const text = String(prompt ?? '').trim();
  if (!text) return false;
  if (isReadonlyTaskDiagnosticsPrompt(text)) return false;
  if (isDramaCodeOrMetaPrompt(text)) return false;
  return matchesWorkflowPrompt(text, shortDramaWorkflow.workflow.matches)
    || isShortDramaFollowupPrompt(text, recentThreadContext);
}

const PROBLEM_ANALYSIS_PROMPT_RE = /(?:(?:为什么|为何).{1,40}(?:没有|不如|比不上|弱|慢|卡|差|失败|报错|失效|不生效|丢|漏)|(?:分析|剖析|排查|诊断).{0,16}(?:原因|根因|瓶颈|短板|差距|问题所在)|\b(?:why\s+(?:is|are|does|do|did|can't|cannot)\b.{3,80}\b(?:weaker|slower|worse|fail|failing|broken|missing|stalling)|analyze\s+(?:the\s+)?(?:root\s+cause|problem|bottleneck|gap))\b)/iu;

export function isProblemAnalysisPrompt(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim() || isTaskDiagnosticsPrompt(text)) return false;
  return matchesWorkflowPrompt(text, problemAnalysisWorkflow.workflow.matches)
    || PROBLEM_ANALYSIS_PROMPT_RE.test(text);
}
