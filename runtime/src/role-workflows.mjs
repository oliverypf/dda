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
      '1. Target-scoped versioning & fresh authoring: Never overwrite or replace an existing .pptx file by default—when the chosen target path already exists, presentation.build automatically creates a new versioned filename (e.g. name-v2.pptx) unless overwrite is explicitly requested. Do not scan the workspace for unrelated .pptx files or mention them in progress updates or replies; only mention version preservation when revising an existing deck or when the target filename actually collides. Never silently re-run a hardcoded legacy build script or copy stale claims; author fresh slides with presentation.build unless asked to maintain a script.',
      '2. Default to Huawei corporate style (unless overridden): By default for all PPT/slide/胶片 tasks, use theme="huawei-exec" (70/20/8 VI restraint: clean white/cool-gray architectural cover #FFFFFF/#F4F6F9 + crisp white body #FFFFFF + charcoal-slate #2B303A tables/headers + restrained Huawei Red #C7000B accents [<=8% area] + subtle corners + hairline dividers + compact density + footer rule + muted engineering diagram tones). For external product launches or dark keynotes in Huawei style, use theme="huawei-keynote" (#1D1F24 matte dark grey + #E60012 precision red). Only switch away from Huawei style when the user explicitly requests another theme/style or specifies a local reference file—when matching a reference file (.pptx, .potx, .html, .css, .json, .md, .js, .mjs), call presentation.inspect_style({ path }) FIRST and pass referenceStylePath to presentation.build (optionally refining deck.customTheme and deck.style).',
      '3. Huawei-style pyramid narrative & anti-void layout craftsmanship: Use Action Titles (观点句标题, 16-28 CJK chars stating a sharp judgment/mechanism/outcome—never generic topic labels), numbered section kickers (e.g. "01 / 一页纸总览", "02 / 架构机制"), bottom slide.takeaway bars on key content slides, and an upfront one-page executive summary (metrics + 2-4 bottom bullets) right after Agenda. Avoid empty vertical voids: pair metrics[] with bottom bullets; give flow steps concrete action/deliverable details; populate summary.highlight with both body and 2-4 highlight.bullets. Use emphasis: true selectively on ONLY 1-2 focal cards/KPIs/columns per slide so Huawei Red directs attention while other panels stay calm charcoal-slate. Pass table.colWidths whenever column widths differ markedly (<=7 rows).',
      '4. Verify live facts for the actual subject: For slides about the active workspace codebase, call workspace.git_log and workspace.repo_overview (with lineCountPaths for key entrypoints) in parallel, then cross-check doc claims against source files via workspace.grep and workspace.read_many and note any doc-vs-code drift. For external products or topics, ground facts in web.search/web.fetch or user-provided materials rather than inspecting unrelated workspace files.',
      '5. Draw engineering-grade diagrams—never ship a pure-text deck: Avoid consecutive text-only slides. For 5+ slide technical/architecture/workflow decks, include >=2 visual diagram/chart slides using presentation.build native layouts: architecture (layers/nodes/sidebar/edges), flowchart (prefer direction="LR" for >4 ranks; concise diamond labels <=12 CJK chars), sequence (actors/messages), diagram (offline <svg> strictly using the corporate palette #FFFFFF/#F7F8FA/#DFE4EC/#191919/#2B303A/#5A6577/#1E4E79/#1F6F5B/#9A5B13/#C7000B—never neon rainbow colors), and chart (bar/line/pie/doughnut).',
      '6. Compile, inspect layoutAudit & visualCheck, and fix issues: Call presentation.build({ path, referenceStylePath?, deck, previewHtmlPath?, checkLayout: true }) with overwrite unset/false unless explicitly requested. Inspect layoutAudit.warnings and visualCheck.overflows/overlaps/outOfBounds; refine using the returned versioned path until clean. Report output path, reference style applied (if any), slide count, theme/style, visual slides, and verification boundary.'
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
      '   - Internal executive briefing / architecture review / security insight / solution proposal (default): use theme="huawei-exec" (clean white/cool-gray architectural cover #FFFFFF/#F4F6F9 + crisp white body #FFFFFF + charcoal-slate #2B303A tables/structural headers + strictly restrained Huawei Red #C7000B accents [<=8% area] + subtle corners + hairline two-tone divider + compact density + footer rule + engineering-grade muted diagram tones).',
      '   - External product launch / technical keynote: use theme="huawei-keynote" (matte dark grey #1D1F24 + restrained precision red #E60012 + high-contrast white/silver typography).',
      '   - If the user also provides a local reference file, call presentation.inspect_style({ path }) first and pass referenceStylePath so the exact palette/fonts override defaults.',
      '2. Pyramid Principle & Conclusion-First Narrative (结论先行 + 总分总 + MECE):',
      '   - Action Titles (观点句标题): Every content slide title MUST state a sharp judgment, mechanism, or quantified outcome (16-28 CJK chars), NEVER a generic topic label (never just "架构介绍" or "核心指标").',
      '   - Numbered Section Kickers: Use structured chapter breadcrumbs on every content slide (e.g. "01 / 一页纸总览", "02 / 架构机制", "03 / 判定路径", "04 / 风险体检", "05 / 落地路标").',
      '   - Bottom Key Takeaway Bar: Set slide.takeaway on key content slides to deliver the one-sentence executive judgment or decision anchor at the bottom.',
      '   - Upfront One-Page Executive Summary: Place a metrics + bottom synthesis bullets slide right after Agenda so executives grasp 80% of the conclusion on page 3.',
      '3. Anti-Void Layout Craftsmanship & Selective Visual Focus:',
      '   - Never leave tall awkward whitespace inside cards: pair metrics[] with 2-4 bottom bullets (上数下释); give flow steps substantive action + deliverable details plus a bottom callout or takeaway; populate summary.highlight with both body and 2-4 concrete highlight.bullets (never a lone orphan sentence in a tall sidebar).',
      '   - Selective Red Emphasis: Use emphasis: true on ONLY 1-2 focal cards, KPIs, or columns per slide (never every card) so Huawei Red directs attention while other panels stay calm slate #2B303A.',
      '   - Proportional Tables: Provide table.colWidths whenever column content lengths differ markedly (narrow dimension/status columns + wider analysis/mitigation columns); keep rows <=7 for crisp legibility.',
      '4. Engineering-Grade Diagrams & Consulting Visuals:',
      '   - Never ship consecutive text-only slides; weave >=3 visual slides into a 10+ slide executive deck: architecture (layers + sidebar), flowchart, sequence, and custom offline <svg> consulting diagrams (layout="diagram", e.g. 2x2 risk quadrant, convergence/short-circuit diagram, maturity matrix).',
      '   - Flowchart Orientation: Prefer direction="LR" on 16:9 widescreen whenever a flowchart has >4 sequential ranks (avoid squished TB decision diamonds); keep diamond labels concise (<=12 CJK chars).',
      '   - Custom SVG Palette Discipline: Every offline <svg> in Huawei decks MUST strictly use the corporate palette (#FFFFFF, #F7F8FA, #DFE4EC, #191919, #2B303A, #5A6577, #1E4E79, #1F6F5B, #9A5B13, and #C7000B strictly for critical risk/short-circuit highlights)—never neon rainbow colors.',
      '   - Grounding & Verification Boundary: Separate verified facts/defaults from unverified runtime boundaries, cite exact source documents/dates on the final sources slide, and verify layoutAudit + visualCheck (0 overflows/overlaps/outOfBounds) before delivery.'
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
