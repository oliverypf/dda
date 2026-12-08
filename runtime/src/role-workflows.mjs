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
const MAX_WORKFLOW_TOOLS = 64;
const MAX_AUTO_SKILLS_PER_ROLE = 4;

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

export function resolveRoleWorkflows({ manifests = [], bindings = {}, prompt = '', toolNames = new Set(), workspaceEntries = [] } = {}) {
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
            : (matchesWorkflowPrompt(prompt, item.workflow.matches)
              || (item.ref === 'skill-workflows:skill-authoring' && isSkillManagementPrompt(prompt))
              || (item.ref === 'council-workflows:expert-council' && isCouncilManagementPrompt(prompt)))))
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
      '幻灯片模板',
      '母版'
    ],
    instructions: [
      'PowerPoint (.pptx) authoring workflow:',
      '1. Versioning & fresh authoring: Never overwrite or replace an existing .pptx file by default—presentation.build auto-versions collisions (e.g. name-v2.pptx) unless overwrite=true. Do not scan the workspace for unrelated .pptx files or mention them; Never silently re-run a hardcoded legacy build script; author fresh slides with presentation.build.',
      '2. Default Huawei style: Use theme="huawei-exec" by default (70/20/8 VI restraint: white/cool-gray cover, slate #2B303A headers, restrained Huawei Red #C7000B <=8%, compact density, muted diagram tones); use "huawei-keynote" for dark keynotes. Match local references via presentation.inspect_style({ path }) first + referenceStylePath.',
      '3. High-craft scannable slides (结论先行 + 导航 + 防空洞 + 去重 + 演讲备注): Keep executive cover titles crisp (<=16 CJK chars, qualifiers in subtitle to avoid orphan wrap) and use Action Titles (14-26 CJK chars). On 10+ slide decks, include agenda, unified chapter kickers ("01 / 架构机制", no duplicate prefixes), and concise slide.notes on every slide. Deliver every cover/agenda promise (add tradeoffs/Non-Goals for "代价/边界/风险"); never stack 3+ consecutive table slides (interleave cards/flow/comparison) or recycle the same 4 points. Keep bullets <=22 CJK chars ("**关键词**：精简事实"), avoid empty voids (cards: body+2-4 bullets; two-column: 3-5/side; metrics: 2-4 bullets; summary.highlight: body+2-4 bullets; flow: action+output; sidebar.items[].detail; chart/diagram right panel: 3+ insights+callout), keep bottom banners <=60% of body slides without stacking callout+takeaway, use emphasis: true selectively, and pass table.colWidths (<=7 rows).',
      '4. Scope grounding — General vs. Repo-specific: ONLY for repo-specific decks call workspace.git_log and workspace.repo_overview (with lineCountPaths) in parallel. For general domain/strategy/external-ecosystem decks, ground from domain/web facts instead of auditing the open workspace; call user.clarify once if ambiguous.',
      '5. Meaningful charts & diagrams (绝不凑无用柱状图): Include >=2 visual slides in 5+ slide decks. Use layout="chart" ONLY for real comparisons/trends/distributions—NEVER plot raw directory/file/module counts (>6x skew). Draw every promised branch and close every sequence confirmation/credential handoff back to the executing actor before logging completion; keep flowchart labels <=6 CJK chars, sequence labels <=22 weighted units, direction="LR" for >4 ranks, adjacent-layer architecture edges, and corporate <svg> with viewBox ("0 0 740 480" or "0 0 1140 480") and text >=13px.',
      '6. Compile, patch in-place & stop cleanly: Call presentation.build({ path, referenceStylePath?, deck, previewHtmlPath?, checkLayout: true }). For 10+ slide decks or if a large call hits output-token truncation, build a compact 3-5 slide starter deck first (checkLayout: false) and append the remaining slides in batches of 2-4 via presentation.patch (op="insert_slide", checkLayout: true on the final batch). Fix layoutAudit.warnings (COVER_TITLE_ORPHAN_WRAP, SEQUENCE_UNCLOSED_HANDOFF, MISSING_SPEAKER_NOTES, SP_BP_MISSING_NON_GOALS, SP_BP_MISSING_RACI, SP_BP_MISSING_BUDGET_BREAKDOWN, ARCH_LAYER_REF_UNLABELED, TIER_LABEL_COLLISION, SOURCES_DENSE_WALL, CHART_VANITY_COUNT, CHART_EXTREME_SKEW, PANEL_SPARSE_VOID, DOUBLE_BOTTOM_BANNER, PROMISE_DELIVERY_GAP, REDUNDANT_PREFIX, SEQUENCE_LABEL_TOO_LONG, SECTION_NUMBERING_CONFLICT, DIAGRAM_SVG_LEGIBILITY, TAKEAWAY_OVERUSE, MISSING_SECTION_KICKERS, TABLE_MISSING_COLWIDTHS, FLOWCHART_LABEL_WRAP_RISK) and visualCheck issues (overflows/overlaps/outOfBounds/edgeLabelIssues) via presentation.patch({ path, ops }) using the exact returned path (updates this run\'s file in place without resending full deck JSON—never bump -v4/-v5). Once 0 warnings + PASS, STOP without workspace.read on the .pptx.'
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
      'huawei-keynote'
    ],
    instructions: [
      'Built-in Huawei-style PowerPoint (.pptx) authoring specification:',
      '1. Visual System & Theme Selection (70/20/8 VI Restraint):',
      '   - Internal briefing / architecture / security review (default): theme="huawei-exec" (white/cool-gray cover #FFFFFF/#F4F6F9, white body, slate #2B303A headers, Huawei Red #C7000B <=8%, subtle corners, compact density, footer rule, muted diagram tones).',
      '   - External keynote: theme="huawei-keynote" (matte dark grey #1D1F24 + red #E60012 + white/silver type). For a local reference file, call presentation.inspect_style({ path }) first and pass referenceStylePath.',
      '2. Pyramid Principle & Conclusion-First Narrative (结论先行 + 总分总 + MECE):',
      '   - Cover & Action Titles (封面防孤字 + 观点句标题): Keep executive cover titles crisp (<=16 CJK chars, qualifiers in subtitle so 1-2 orphan chars never wrap). Every content title states a self-contained judgment or quantified outcome (16-28 CJK chars)—never generic labels or cross-slide pronouns.',
      '   - Unified Navigation & No Duplicate Prefixes: On 10+ slide decks include agenda + chapter kickers ("01 / 架构机制") on ONE unified numbering system across agenda, sections, and kickers; never repeat numbers in agenda item.title, flow titles in detail, or kickers in slide titles.',
      '   - Restrained Bottom Takeaway & Promise Delivery: Keep slide.takeaway / table.summary <=60% of body slides, NEVER stack callout + takeaway. Deliver explicit tradeoffs/Non-Goals when cover/agenda promises "代价/边界/风险"; never recycle the same 4 points across slides. Cite repo paths only when the deck is about the active codebase.',
      '3. Layout Rhythm, Anti-Void Craftsmanship & Micro-Typography:',
      '   - Never stack 3+ consecutive tables—interleave 4-card grids (peer benchmarks / multi-mode breakdowns) and flow ladders. Avoid tall voids: cards[] need body + 2-4 bullets; two-column needs 3-5 "**关键词**：" bullets/side; metrics[] needs 2-4 bullets; flow needs action+output details; summary.highlight needs body + 2-4 highlight.bullets; architecture sidebar needs items[].detail; chart/diagram right panels need 3+ insights + callout.',
      '   - Selective Red Emphasis, Neutral Evolution Comparisons & Tables: Use emphasis: true on 1 focal KPI/card without conflicting tone. When layout="comparison" contrasts paradigm/era evolution (e.g. Touch Era vs. Agent Era) rather than good-vs-bad, set leftTone="neutral", leftMark="●", rightTone="accent", rightMark="▸" instead of default check/cross marks. Pass table.colWidths (<=7 rows).',
      '4. High-Value Charts & Engineering-Grade Diagrams:',
      '   - Chart Discipline (严禁无意义凑图): Use layout="chart" ONLY for real comparisons/trends/distributions—NEVER plot raw file/module counts (>6x skew).',
      '   - Diagram Completeness & Legibility: Draw every promised branch; close every sequence confirmation/credential handoff back to the executing actor; use direction="LR" for >4-rank flowcharts; keep flowchart labels <=6 CJK chars, diamond labels <=12 CJK chars, sequence labels <=22 weighted units; prefer adjacent-layer architecture edges.',
      '   - Custom SVG & Patch Verification: Keep offline <svg> in corporate palette with viewBox="0 0 740 480" (right panel) or "0 0 1140 480" (full width), text >=13px, no duplicate outer box; fix all layoutAudit warnings and visualCheck issues (including edgeLabelIssues) via presentation.patch before delivery.'
    ].join('\n')
  })
});

export const presentationPluginManifest = () => ({
  ...pluginManifest('presentation-workflows', 'Presentation Workflows', 'skill', []),
  contributions: [structuredClone(presentationWorkflow), structuredClone(huaweiPresentationWorkflow)]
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
      'Short-drama (.mp4 / .webm / interactive .html) production workflow:',
      '1. Always use the built-in drama.build tool—never hand-code static chat-bubble HTML or slow Playwright screenshot scripts: drama.build natively compiles a structured screenplay JSON into a 30fps H.264+AAC .mp4 video (plus companion self-contained playable .html master and synced .srt subtitles) with multi-role offline TTS voice acting, audio-RMS lip-sync, spatial stereo mixing, mood-adaptive WebAudio BGM (with auto-ducking & melodic arpeggios), SFX, parallax Canvas2D environments, cel-shaded human & AI character rigs with acting poses, differentiated diegetic props, camera choreography, kinetic impact text, and automated mediaCheck verification.',
      '2. Target path & aspect ratio: Default to an .mp4 output path (e.g. docs/artifacts/<slug>.mp4) with aspectRatio="16:9" (1280x720 cinema widescreen) unless the user requests 竖屏 / 抖音 / 小红书 / 手机短剧, in which case set aspectRatio="9:16" (720x1280). Do not overwrite existing cuts unless requested (drama.build automatically creates -v2 when a file exists).',
      '3. High-craft short-drama screenwriting (黄金3秒钩子 + 强冲突反转 + 口语化短句):',
      '   - Open with immediate tension or a sharp hook in Act 1 (do not waste Act 1 on dry product specs). Build a 4-6 act arc: Crisis/Hook -> Skepticism/Test -> Boundary Confrontation/Escalation -> Reversal/Proof -> Emotional Payoff.',
      '   - Cast 2-4 distinct characters with contrasting voices (male-lead, female-lead, female-warm, ai, narrator) and visual traits (hairStyle, outfit, glasses, accentColor, type="ai" for software agents).',
      '   - Keep every spoken line punchy, natural, and conversational (8-26 CJK chars per beat; avoid 38+ char lecture walls). Let dialogue carry emotion while technical details appear visually in diegetic props.',
      '4. Cinematic visual direction, acting poses & differentiated diegetic props (拒绝静态聊天框):',
      '   - Vary settings across acts (night-office, server-room, meeting-room, terminal-hud, morning-office, street-night, home-desk, coffee-shop, control-center) and pick a fitting theme (cyber-noir, midnight-thriller, warm-cinema, corporate-drama, sunrise-hope, comedy-pop).',
      '   - Choreograph shots, camera moves, emotions, acting poses (action: typing, pointing, thinking, arms-crossed, phone, shocked-recoil, present, celebrate), target (who is addressed in 3+ character scenes), SFX, and climax impactText ("驳回！", "FAIL CLOSED", "证据留痕") beat-by-beat; avoid 4+ identical consecutive shots and mix establishing, two-shot, over-shoulder, close-up, split-screen, and prop-insert with transitions (cut, fade, wipe, flash, zoom-in).',
      '   - Match scene.prop.kind to the narrative (terminal, alert, diff, approval-card, chat-phone, metric-board, evidence-stamp — each renders with distinct visual chrome and auto-sized height), populate >=2 concrete lines per prop, and advance scenes with mid-scene beat.propUpdate (appending lines, flipping status, slamming stamp).',
      '5. Ground real facts efficiently: When introducing the active codebase/product (such as dda), call workspace.repo_overview / workspace.read once in parallel to ground real mechanisms and terminology (e.g. READ_ONLY, ActionIntent, PolicyLease, Verifier, Trajectory) rather than spending many turns reading unrelated files.',
      '6. Lean execution & zero redundant post-checks: Inspect the dramaAudit and mediaCheck returned directly by drama.build (which already computes contentDigest, bytesWritten, durationSec, fps, hasAudioTrack, voiceSummary, and headless playback verification). If dramaAudit.warnings or mediaCheck issues appear, fix the screenplay and rebuild once; as soon as drama.build succeeds with mediaCheck.status === "PASS", STOP and report the .mp4, .html, and .srt paths directly—do NOT run extra node -e hash/probe scripts, do NOT write custom verify scripts, and do NOT write unrequested README sidecar files.'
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
      'Executive SP/BP strategic & technical planning workflow (华为 SP/BP 年度规划标准):',
      '1. Scope & Entity Grounding (严禁把通用/生态规划写成当前仓库源码盘点): Identify whether the user is asking for (a) a general enterprise/industry plan, (b) an external product/ecosystem plan (e.g. 华为小艺 / HarmonyOS HMAF / 星盾 / HPIC, or another named platform), or (c) an active-repository engineering plan. NEVER hijack (a) or (b) into scanning workspace source files or citing internal repo filenames. For (b), call web.search first to ground official architecture components, frameworks, and terminology rather than guessing. If scope (general vs. specific ecosystem vs. open repo) is genuinely ambiguous, call user.clarify once promptly before drafting.',
      '2. Five-Chapter SP/BP Strategic Spine (五段式高管规划骨架 — 拒绝把规划写成研发排期表):',
      '   - 01 威胁/趋势与业务紧迫性 (看行业/看竞争/看收益): Contrast old vs. new paradigms INCLUDING business-value unlocking (e.g. C-end high-value tasks, B-end enterprise procurement gates, regulatory deadlines like EU AI Act), map a concrete real-scenario attack/failure chain (e.g. specific user task) explicitly showing which pillar breaks at each hop, AND benchmark key industry peers to clarify the platform\'s differentiated moat.',
      '   - 02 目标架构与核心机制 (做深不做虚): Present a 3-year SP capability ladder, a layered control-plane architecture with explicit non-colliding layer IDs (use P1–P5 or 第1层–第5层 for architecture layers so they NEVER collide with L1–L4 risk tiers; keep tier counts consistent across architecture & policy tables), hot-path sequence flows with hop-by-hop latency/UX budget breakdown (e.g. <=60ms breakdown + cache hit), and a policy matrix separating consumer C-end UX from enterprise B-end MDM/dual approval (use "不适用" rather than awkward prohibitions for non-applicable cells).',
      '   - 03 现状基线与差距排序 (成绩与短板同屏对比): On the baseline slide, visually contrast existing platform strengths against explicit current gap baselines (never show only positive KPIs under a "仍偏单点/短板" headline), mark placeholder baselines for Q1 calibration, rank P0/P1 gaps by root-cause dependency, and align to authoritative standards.',
      '   - 04 分季度 BP 实施路线 (先试点后放量 + 新老划断): Sequence Q1 (inventory & standards) -> Q2 (core gates + 2–3 explicitly NAMED pilot scenarios—never introduce pilot names for the first time on the final decision slide) -> Q3 (ecosystem enforcement + explicit legacy-vs-new migration & grace-period rule) -> Q4 (red-team & compliance sign-off). Bind every workstream row to Deliverable + Lead/Collaborator (RACI) + Quarter + Auditable Acceptance Criterion.',
      '   - 05 投入、取舍、对账指标与拍板 (算清账再拍板): Whenever asking leadership for budget or HC approval (especially "X项拆分 / N个团队"), include a dedicated itemized budget breakdown & team-HC chart/slide whose team count & names match the BP RACI table 1:1; pair Non-Goals ("明确不做") with real Costs & UX/migration tradeoffs; close with concrete Management Decision Asks + business value summary; keep appendix sources concise and scannable (avoid 500+ char walls of text).',
      '3. Executive Consistency, Speaker Notes & Calibration Honesty: Ensure every headline count strictly matches the rendered items below it (never write "三句话" above 4 takeaways or "三处" without explicitly listing those 3 allocations); populate concise speaker notes (slide.notes) on every slide with executive talk tracks and explicitly mark suggested baseline/HC/budget ranges as Q1 calibration口径 in both bullets and speaker notes rather than presenting assumptions as measured facts.'
    ].join('\n')
  })
});

export const strategicPlanningPluginManifest = () => ({
  ...pluginManifest('planning-workflows', 'Strategic Planning Workflows', 'skill', []),
  contributions: [structuredClone(strategicPlanningWorkflow)]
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
      '1. Prefer `devecocli` via `shell.execute` with separate argv (never wrap in `cmd /c`, `powershell`, or scratch scripts) over invoking raw `hvigorw`, `ohpm`, `hdc`, or emulator binaries directly. On Windows, DDA resolves bare `devecocli` directly to Node + `@deveco/deveco-cli/dist/cli.js` (`shell: false`).',
      '2. Local HarmonyOS docs (READ-ONLY — query FIRST before guessing ArkTS/ArkUI APIs or configs):',
      '   - `devecocli docs catalog [--format default|json]` (`harmonyos-guides`, `harmonyos-references`, `best-practices`, `harmonyos-faqs`, `harmonyos-releases`, `harmonyos-roadmap`).',
      '   - `devecocli docs search <keywords...> [--catalog <name>] [--format default|json] [--limit <n>]`.',
      '   - `devecocli docs read <documentId>` to read the full article by ID.',
      '3. Project scaffold, build & clean:',
      '   - Scaffold Empty Ability app: `devecocli create --app-name <Name> [--project-path <dir>] [--bundle-name <com.example.app>] [--api-level <>=17>]` (`--app-name`: `^[a-zA-Z][a-zA-Z0-9_]*$`; target dir must be empty if existing).',
      '   - Build (set `timeoutMs` to `300000`–`900000` ms): `devecocli build` (single-module/single-`entry`, default `--product default --build-mode debug`), `devecocli build --modules <m1> <m2>@<target>` (`.hap`/`.hsp`/`.har`), `devecocli build --product <name> [--build-mode release]` (`.app`), `devecocli build clean`.',
      '4. Devices, emulators, run & logs:',
      '   - Devices (READ-ONLY): `devecocli device list`, `devecocli device view [-t <name|serial>]` (`-t` required on multi-device hosts).',
      '   - Emulators: `devecocli emulator list`, `start <names...>`, `stop <names|serial...>`, `create <name> --device-type <phone|foldable|widefold|triplefold|tablet|2in1|2in1 foldable|wearable|tv> --os-version <ver> [--force]`, `delete <name>`, `image list [--device-type <type>] [--all] [--format table|json]`, `image download|remove --device-type <type> --os-version <ver>`, `license view`.',
      '   - Deploy & launch (`timeoutMs`: `300000`–`600000` ms): `devecocli run [--module <m[@target]>] [--device <name|serial>] [--product <p>] [--build-mode <m>] [--ability <a>] [--uninstall] [--skip-build]`.',
      '   - Logs: `devecocli log [--device <name|serial>] [--crash] [--level D|I|W|E|F] [--bundle-name <pkg>] [--keyword <kw>] [--from <30s|5m>] [--to <10s|2m>] [--tail <n>]`. Avoid `--follow` unless explicitly bounded by a short `timeoutMs`.',
      '5. Skills, MCP & maintenance:',
      '   - `devecocli skills list [-l]`, `find <kw>`, `add (--all | --skill <name>) [--agent <a,b>] [--project <path>] [--path <path>] [-f]`, `remove --skill <name> [...]`.',
      '   - `devecocli init [--skill|--mcp] [--agent <a,b>] [--project <path>] [--path <path>] [-f]` (`--skill` and `--mcp` are mutually exclusive).',
      '   - `devecocli serve mcp` hosts stdio MCP with the ArkTS/C++ `check` tool (available via DDA Connectors `deveco-mcp` template). Also `devecocli update`, `devecocli auth status|team list|login|logout` (v1.3+).',
      '6. Troubleshooting guardrails (never loop blindly):',
      '   - `error:install sign info inconsistent` -> re-run `devecocli run --uninstall`.',
      '   - "Product/Build mode not found" or "Multiple/No entry module" -> check `build-profile.json5` and pass `--product` / `--modules` / `--module`.',
      '   - "No active devices" / "Multiple devices connected" -> run `devecocli device list` / `emulator list`, then pass `--device` or `-t`.',
      '   - `emulator start` / `image download` blocked on license -> NEVER auto-retry; tell user to run `devecocli emulator license accept` in an interactive TTY first.',
      '   - `image download` (30+ min) or `emulator create` timeout -> NEVER auto-retry or edit SDK files; give user the manual command or DevEco Studio -> Device Manager step (`phone`/`foldable`/`widefold`/`triplefold` share one OS image).',
      '   - Missing `devecocli` (`ENOENT`) -> tell user to install `npm install -g @deveco/deveco-cli@latest` (Node >= 18, DevEco Studio >= 6.1.0).'
    ].join('\n')
  })
});

export const devecoCliPluginManifest = () => ({
  ...pluginManifest('deveco-workflows', 'DevEco CLI Workflows', 'skill', []),
  contributions: [structuredClone(devecoCliWorkflow)]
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

const SKILL_MANAGEMENT_NOUN_RE = /(?:\bskill(?:\.md)?s?\b|技能)/iu;
const SKILL_MANAGEMENT_VERB_RE = /(?:创建|新建|制作|编写|写个|写一个|做个|做一个|封装|保存|生成|更新|修改|编辑|删除|移除|导入|管理|\b(?:create|new|author|build|make|write|update|edit|delete|remove|import|package|save)\b)/iu;

export function isSkillManagementPrompt(prompt) {
  const text = String(prompt ?? '');
  return matchesWorkflowPrompt(text, skillAuthoringWorkflow.workflow.matches)
    || (SKILL_MANAGEMENT_NOUN_RE.test(text) && SKILL_MANAGEMENT_VERB_RE.test(text));
}
