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

export function resolveRoleWorkflows({ manifests = [], bindings = {}, prompt = '', toolNames = new Set() } = {}) {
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
      const matching = eligible
        .filter((item) => item.type === 'skill' && !selectedRefs.has(item.ref) && matchesWorkflowPrompt(prompt, item.workflow.matches))
        .sort((left, right) => left.ref.localeCompare(right.ref))
        .slice(0, MAX_AUTO_SKILLS_PER_ROLE);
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
      '1. Target-scoped versioning & fresh authoring: Never overwrite or replace an existing .pptx file by default—presentation.build auto-versions existing paths (e.g. name-v2.pptx) unless overwrite=true. Do not scan the workspace for unrelated .pptx files or mention them in replies; only note version preservation on collision. Never silently re-run a hardcoded legacy build script; author fresh slides with presentation.build.',
      '2. Default to Huawei corporate style: Use theme="huawei-exec" by default (70/20/8 VI restraint: white/cool-gray cover, white body, slate #2B303A headers, restrained Huawei Red #C7000B <=8% area, compact density, muted diagram tones); use "huawei-keynote" for dark keynotes. When matching a local reference file, call presentation.inspect_style({ path }) FIRST and pass referenceStylePath.',
      '3. High-craft scannable slides (结论先行 + 导航 + 防空洞 + 去重 + 承诺兑现): Use Action Titles (14-26 CJK chars). On 10+ slide decks, include an agenda and chapter kickers ("01 / 架构机制") on ONE unified numbering scheme across agenda, sections, and kickers; never duplicate prefixes. Deliver on every cover/agenda promise (include a dedicated tradeoffs/limitations slide when promising "代价/边界/风险"); never recycle the same 4 points across slides. Keep bullets <=22 CJK chars ("**关键词**：精简事实"). Avoid empty voids: populate cards[] (body + 2-3 bullets), two-column (3-5 bullets/side), metrics[] (2-4 bullets), summary.highlight (body + 2-4 bullets), flow steps (action+output), sidebar.items[].detail, and diagram/chart right panels (3-4 insights + callout). Keep bottom banners <=60% of body slides, NEVER stack callout + takeaway (or table.summary + takeaway), use emphasis: true on 1 focal KPI/card without conflicting tone, and pass table.colWidths (<=7 rows).',
      '4. Scope grounding — General vs. Repo-specific: First check whether the user asked about the active repo/product. ONLY for repo-specific decks should you call workspace.git_log and workspace.repo_overview (with lineCountPaths) in parallel, cross-check docs vs source, note drift, and verify derived code/client ratios. For general industry, domain, strategy, or executive-planning decks (that do not name the open repo), author from general domain best practices instead of auditing the open workspace or citing internal repo paths; if scope (general vs. this repo) is ambiguous, call user.clarify once promptly before scanning.',
      '5. Meaningful charts & engineering diagrams (绝不凑无用柱状图): Include >=2 visual slides in 5+ slide decks (architecture, flowchart, sequence, custom <svg>, or chart). Use layout="chart" ONLY for real comparisons/trends/distributions—NEVER plot raw directory/file/module counts (extreme >6x skew flattens bars; use architecture, SVG, or table instead). Draw every branch promised by the title; keep flowchart labels <=6 CJK chars, sequence labels <=22 weighted units, direction="LR" for >4 ranks, and adjacent-layer architecture edges; keep custom <svg> in corporate palette with viewBox="0 0 740 480" (right panel) or "0 0 1140 480" (full width), text >=13px, no duplicate outer box.',
      '6. Compile, patch in-place & stop cleanly: Call presentation.build({ path, referenceStylePath?, deck, previewHtmlPath?, checkLayout: true }). When fixing layoutAudit.warnings (CHART_VANITY_COUNT, CHART_EXTREME_SKEW, PANEL_SPARSE_VOID, DOUBLE_BOTTOM_BANNER, PROMISE_DELIVERY_GAP, REDUNDANT_PREFIX, SEQUENCE_LABEL_TOO_LONG, SECTION_NUMBERING_CONFLICT, DIAGRAM_SVG_LEGIBILITY, TAKEAWAY_OVERUSE, MISSING_SECTION_KICKERS, TABLE_MISSING_COLWIDTHS, FLOWCHART_LABEL_WRAP_RISK) or visualCheck issues (overflows/overlaps/outOfBounds/edgeLabelIssues), or inserting/editing slides, prefer presentation.patch({ path, ops }) using the exact returned path (updates this run\'s file in place without resending the entire deck JSON—do NOT manually bump -v4/-v5). Once clean (0 warnings + visualCheck PASS), STOP and report directly without calling workspace.read on the built .pptx.'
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
      '   - Internal briefing / architecture review / security insight (default): use theme="huawei-exec" (white/cool-gray cover #FFFFFF/#F4F6F9, white body, slate #2B303A headers, restrained Huawei Red #C7000B <=8% area, subtle corners, compact density, footer rule, muted diagram tones).',
      '   - External keynote: use theme="huawei-keynote" (matte dark grey #1D1F24 + red #E60012 + white/silver type). For a local reference file, call presentation.inspect_style({ path }) first and pass referenceStylePath.',
      '2. Pyramid Principle & Conclusion-First Narrative (结论先行 + 总分总 + MECE):',
      '   - Action Titles (观点句标题): Every content title states a self-contained judgment or quantified outcome (16-28 CJK chars)—never generic labels or cross-slide pronouns.',
      '   - Unified Navigation & No Duplicate Prefixes: Include an agenda on 10+ slide decks and chapter kickers ("01 / 架构机制") on ONE unified numbering system across agenda, section dividers, and kickers; never repeat agenda numbers in item.title, flow titles in detail, or kickers in slide titles.',
      '   - Restrained Bottom Takeaway Bar & Promise Delivery: Reserve slide.takeaway / table.summary for <=60% of body slides and NEVER stack callout + takeaway (or table.summary + takeaway) on one slide. If cover/agenda promises tradeoffs, costs, or limitations ("代价/边界/风险"), include an explicit tradeoffs/cost slide; never recycle the same 4 points across two-column, comparison, and cards. Only verify live code ratios or cite repo file paths when the presentation is explicitly about the active codebase—keep general domain/strategy decks focused on industry/enterprise substance.',
      '3. Anti-Void Layout Craftsmanship & Micro-Typography:',
      '   - Never leave tall voids inside cards/panels: give every cards[] item body + 2-3 bullets (never 1 short line floating above a bottom tag); populate two-column with 3-5 "**关键词**：" bullets per side (or switch to comparison); pair metrics[] with 2-4 bullets; give flow steps concrete action+output details (or callout); populate summary.highlight with lead body + 2-4 highlight.bullets; populate architecture sidebar.items[].detail; pair chart/diagram right panels with 3+ insights + callout.',
      '   - Selective Red Emphasis, Neutral Evolution Comparisons & Proportional Tables: Use emphasis: true on 1 focal KPI/card per slide (avoid pairing emphasis: true with a conflicting semantic tone like success) so Huawei Red stands out against charcoal slate. When layout="comparison" contrasts paradigm/era evolution (e.g. Touch Era vs. Agent Era) rather than good-vs-bad, explicitly set neutral/accent styling (leftTone="neutral", leftMark="●", rightTone="accent", rightMark="▸") instead of leaving default check/cross marks. Pass table.colWidths (<=7 rows) and keep cell paths/labels consistent.',
      '4. High-Value Charts & Engineering-Grade Diagrams:',
      '   - Chart Discipline (严禁无意义凑图): Use layout="chart" ONLY for real comparisons, trends, or distributions. NEVER plot raw directory/file/module counts (extreme >6x skew flattens bars); use architecture, SVG diagram, or LOC+responsibility table instead.',
      '   - Diagram Completeness & Legibility: Draw every exit/branch named in the title; ensure sequence diagrams close every handoff/return hop end-to-end without skipped actors; use direction="LR" for >4-rank flowcharts; keep flowchart box labels <=6 CJK chars, diamond labels <=12 CJK chars, and sequence labels <=22 weighted units so pills never wrap; prefer adjacent-layer architecture edges.',
      '   - Custom SVG & Verification: Keep offline <svg> in corporate palette (#FFFFFF, #F7F8FA, #DFE4EC, #191919, #2B303A, #5A6577, #1E4E79, #1F6F5B, #9A5B13, #C7000B) with viewBox="0 0 740 480" (with right panel) or "0 0 1140 480" (full width), text >=13px, and no duplicate outer box; cite exact sources and fix every layoutAudit warning and visualCheck issue (including edgeLabelIssues) via presentation.patch before delivery.'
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
      '   - 01 威胁/趋势与紧迫性 (看行业/看竞争/看痛点): Contrast old vs. new paradigms, map a concrete end-to-end attack/failure chain showing why action cannot wait, AND benchmark key industry peers (e.g. Apple/Android/MCP ecosystems) to clarify the platform\'s differentiated moat.',
      '   - 02 目标架构与核心机制 (做深不做虚): Present a 3-year SP capability ladder plus a unified layered control-plane architecture and deep design across the user\'s named pillars (binding directly to real platform primitives such as device security levels, confidential cloud spaces, and on-device/cloud A2A protocols) plus an executable policy/tiering matrix that distinguishes consumer C-end UX (biometric/presence/undo window) from enterprise B-end governance (MDM/dual approval—never assign enterprise dual-person approval to consumer devices).',
      '   - 03 现状基线与差距排序 (As-Is vs. Standards): Acknowledge existing platform strengths objectively, state current baseline metrics (explicitly marking any suggested/placeholder baseline for Q1 inventory calibration), rank P0/P1 gaps by root-cause dependency, and benchmark against authoritative industry standards (e.g. OWASP Agentic Top 10, NIST AI RMF, MITRE ATLAS, RFC 8693, SPIFFE/SPIRE, NIST SP 800-207, ISO 42001).',
      '   - 04 分季度 BP 实施路线 (先试点后放量): Sequence Q1 (inventory & standards) -> Q2 (core gates + 2–3 named high-risk pilot scenarios) -> Q3 (ecosystem-wide enforcement & runtime circuit-breakers) -> Q4 (red-team drills & external compliance sign-off). Every workstream row MUST bind Deliverable + Lead/Collaborator (RACI) + Quarter + Auditable Acceptance Criterion.',
      '   - 05 投入、取舍、对账指标与拍板 (BP 必答项): Pair explicit Non-Goals ("明确不做") with real Costs & Tradeoffs (suggested HC range, itemized budget breakdown across R&D/infra/red-team/ecosystem, latency/UX impact, migration cost, cross-org RACI); show As-Is -> To-Be target KPIs paired with UX/latency guardrails (e.g. extra latency & false-positive ceilings) and dual-track verification; close with concrete Management Decision Asks (redline policy, resource/budget range, pilot scope) that match figures stated earlier in the deck.',
      '3. Executive Consistency, Speaker Notes & Calibration Honesty: Ensure every headline count strictly matches the rendered items below it (never write "三句话" above 4 takeaways or "三处" without explicitly listing those 3 allocations); populate concise speaker notes (slide.notes) on every slide with executive talk tracks and explicitly mark suggested baseline/HC/budget ranges as Q1 calibration口径 in both bullets and speaker notes rather than presenting assumptions as measured facts.'
    ].join('\n')
  })
});

export const strategicPlanningPluginManifest = () => ({
  ...pluginManifest('planning-workflows', 'Strategic Planning Workflows', 'skill', []),
  contributions: [structuredClone(strategicPlanningWorkflow)]
});
