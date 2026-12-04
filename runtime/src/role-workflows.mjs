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
      '1. Target-scoped versioning & fresh authoring: Never overwrite or replace an existing .pptx file by default—when the chosen target path already exists, presentation.build auto-creates a versioned filename (e.g. name-v2.pptx) unless overwrite is explicitly requested. Do not scan the workspace for unrelated .pptx files or mention them in updates/replies; only mention version preservation on collision or explicit revision. Never silently re-run a hardcoded legacy build script or copy stale claims; author fresh slides with presentation.build.',
      '2. Default to Huawei corporate style: Use theme="huawei-exec" by default (70/20/8 VI restraint: white/cool-gray cover #FFFFFF/#F4F6F9, white body, slate #2B303A headers, restrained Huawei Red #C7000B <=8% area, compact density, muted diagram tones). Use theme="huawei-keynote" for dark keynotes. Only switch style when requested or given a local reference file—call presentation.inspect_style({ path }) FIRST and pass referenceStylePath to presentation.build.',
      '3. High-craft scannable slides (结论先行 + 导航 + 防空洞): Use self-contained Action Titles (14-26 CJK chars; never vague refs like "上面那张表"). On 10+ slide decks, include an agenda slide and structured section kickers ("01 / 架构机制") on body slides; avoid repeating identical layouts back-to-back or at both ends. Keep bullets <=22 CJK chars using "**关键词**：精简事实" bold lead-ins across summary/metrics/chart/bullets. Prefer comparison (✓/✕ rows), qa-grid, and section dividers over bullet walls. Avoid empty voids: pair metrics[] with 2-4 bullets; populate summary.highlight with body + 2-4 bullets; give flow steps concrete action+output details (or a callout); populate architecture sidebar.items[].detail. Keep bottom banners (slide.takeaway + table.summary) <=60% of body slides (never stack both). Use emphasis: true on 1-2 focal items; pass table.colWidths (<=7 rows) with consistent full file paths.',
      '4. Verify live facts: For active-workspace decks, call workspace.git_log and workspace.repo_overview (with lineCountPaths) in parallel, then cross-check docs against source via workspace.grep/read_many and note doc-vs-code drift. For external topics, ground facts via web.search/web.fetch or user materials.',
      '5. Meaningful charts & engineering diagrams (绝不凑无用柱状图): Avoid consecutive text-only slides; include >=2 visual slides in 5+ slide decks (architecture, flowchart, sequence, custom offline <svg> diagram, or chart). CHART DISCIPLINE: Use layout="chart" ONLY when numeric data proves a comparison, trend, or distribution (latency, pass rate, before/after, multi-series tradeoff). NEVER plot raw directory/file/module counts (e.g. src root 127 vs kernel 2)—file counts neither measure architecture clarity nor code weight, and extreme skew (>6x) flattens smaller bars or contradicts the thesis; use architecture, custom SVG diagram, or a table with LOC + responsibilities instead. Always pair chart/diagram right panels with 3+ "**关键词**：" insights + a callout box. DIAGRAM DISCIPLINE: Draw every branch/exit promised by the title (e.g. "四个出口" must show all 4); keep flowchart node labels <=6 CJK chars (details in detail) to prevent orphan single-char wraps; prefer direction="LR" for >4 ranks and adjacent-layer architecture edges; keep custom <svg> strictly in the corporate palette (#FFFFFF/#F7F8FA/#DFE4EC/#191919/#2B303A/#5A6577/#1E4E79/#1F6F5B/#9A5B13/#C7000B).',
      '6. Compile & fix every audit/visual warning: Call presentation.build({ path, referenceStylePath?, deck, previewHtmlPath?, checkLayout: true }). Inspect layoutAudit.warnings (including CHART_VANITY_COUNT, CHART_EXTREME_SKEW, PANEL_SPARSE_VOID, TAKEAWAY_OVERUSE, MISSING_SECTION_KICKERS, FLOWCHART_LABEL_WRAP_RISK) and visualCheck.overflows/overlaps/outOfBounds; refine using the returned versioned path until clean. Report output path, style, slide count, visual slides, and verification boundary.'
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
      '   - Internal executive briefing / architecture review / security insight / solution proposal (default): use theme="huawei-exec" (clean white/cool-gray cover #FFFFFF/#F4F6F9 + white body #FFFFFF + charcoal-slate #2B303A headers + strictly restrained Huawei Red #C7000B <=8% area + subtle corners + hairline divider + compact density + footer rule + muted diagram tones).',
      '   - External product launch / technical keynote: use theme="huawei-keynote" (matte dark grey #1D1F24 + precision red #E60012 + white/silver typography).',
      '   - If given a local reference file, call presentation.inspect_style({ path }) first and pass referenceStylePath.',
      '2. Pyramid Principle & Conclusion-First Narrative (结论先行 + 总分总 + MECE):',
      '   - Action Titles (观点句标题): Every content slide title MUST state a self-contained judgment, mechanism, or quantified outcome (16-28 CJK chars)—never generic labels ("架构介绍") or cross-slide pronouns ("上面那张对比表").',
      '   - Navigation & Section Kickers: Include an agenda slide on 10+ slide decks and structured chapter breadcrumbs on body slides (e.g. "01 / 架构机制", "02 / 差异对比", "03 / 工程验证").',
      '   - Restrained Bottom Takeaway Bar: Reserve slide.takeaway (and table.summary) for <=60% of key decision slides to avoid visual fatigue; never stack table.summary + takeaway.',
      '   - Upfront One-Page Executive Summary: Place a metrics + synthesis bullets slide right after Agenda; avoid repeating the exact same summary layout at both opening and closing.',
      '3. Anti-Void Layout Craftsmanship & Micro-Typography:',
      '   - Never leave tall awkward whitespace inside cards: pair metrics[] with 2-4 "**关键词**：" bullets; give flow steps substantive action + artifact details plus a bottom callout or takeaway; populate summary.highlight with body + 2-4 concrete highlight.bullets; populate architecture sidebar.items[].detail; pair chart/diagram right panels with 3+ "**关键词**：" insights + callout.',
      '   - Selective Red Emphasis & Proportional Tables: Use emphasis: true on ONLY 1-2 focal cards/KPIs per slide. Always provide table.colWidths when column lengths diverge (<=7 rows), and keep code/file path prefixes consistent across every row.',
      '4. High-Value Charts & Engineering-Grade Diagrams:',
      '   - Chart Discipline (严禁无意义凑图): Use layout="chart" ONLY for data that genuinely proves a conclusion (multi-group comparisons, latency/pass-rate tradeoffs, trends, before/after). NEVER plot raw directory/file/module counts (e.g. src root 127 vs kernel 2)—extreme skew (>6x) flattens bars and file counts do not prove architectural cleanliness; use architecture, custom SVG diagram, or a LOC+responsibility table instead.',
      '   - Diagram Completeness & Legibility: Draw every exit/branch named in the slide title (never promise 4 exits and draw 3); prefer direction="LR" for >4-rank flowcharts; keep flowchart box labels <=6 CJK chars (details in detail) and diamond labels <=12 CJK chars to prevent orphan single-char wraps; prefer adjacent-layer edges in architecture diagrams.',
      '   - Custom SVG Palette & Verification: Keep offline <svg> strictly in the corporate palette (#FFFFFF, #F7F8FA, #DFE4EC, #191919, #2B303A, #5A6577, #1E4E79, #1F6F5B, #9A5B13, #C7000B); cite exact sources on the final slide and fix every layoutAudit warning and visualCheck overflow/overlap before delivery.'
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
      '2. Cross-check every major claim against source code: Never trust README, status ledgers, or existing slide outlines for "current status". Use workspace.repo_overview({ lineCountPaths }) to measure real entrypoint/module sizes, workspace.grep to verify active registrations/capabilities/modes, and workspace.read_many to inspect the actual entrypoints, facades, registries, platform clients, and contract counts.',
      '3. Separate three layers clearly in your output: (a) Still accurate design/spec baseline, (b) Verified current implementation (with concrete file paths, line counts, symbols, and recent commit hashes), and (c) Doc-vs-code drift (explicitly flagging claims in docs/decks that are outdated or incomplete, including removed experimental modules and newly landed features).'
    ].join('\n')
  })
});

export const architectureGroundingPluginManifest = () => ({
  ...pluginManifest('architecture-workflows', 'Architecture Grounding Workflows', 'skill', []),
  contributions: [structuredClone(architectureGroundingWorkflow)]
});
