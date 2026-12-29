// Bounded judgments that used to be fixed tables. Jev picks one id from the
// list; the rule id stays first so a missed answer falls back to today's rule.
// Jev cannot invent a role, a tool, or a plan shape outside these ids.

export const ROLE_SET_EXECUTOR = 'executor-only';
export const ROLE_SET_FULL = 'full-roles';

export const ROLE_SETS = Object.freeze({
  [ROLE_SET_EXECUTOR]: Object.freeze({ executor: 'default' }),
  [ROLE_SET_FULL]: Object.freeze({ planner: 'default', executor: 'default', verifier: 'rule' })
});

export const ruleRoleSetId = (taskClass) => taskClass === 'query' ? ROLE_SET_EXECUTOR : ROLE_SET_FULL;

export const roleSetCriteria = Object.freeze({
  [ROLE_SET_EXECUTOR]: 'One executor turn. No planner, verifier, or council. Use for a direct answer, a bounded lookup, or a read-only workspace question/investigation that does not modify files or run tests.',
  [ROLE_SET_FULL]: 'Planner, executor, and rule verifier. Use when the task needs multi-step planning, file changes, builds, or test checks.'
});

export const EXECUTION_PROFILE_LOOKUP = 'external-lookup';
export const EXECUTION_PROFILE_READONLY = 'workspace-readonly';
export const EXECUTION_PROFILE_FULL = 'full-executor';
export const EXECUTION_PROFILE_RESEARCH = 'mixed-source-readonly';

// The planner names the evidence a step needs. A step without declared
// sources keeps the task profile: wording in the objective never removes tools.
export function stepExecutionProfile({ initial, step, readOnly }) {
  if (!readOnly) return initial;
  const sources = step.evidenceSources ?? [];
  const local = sources.includes('workspace');
  const web = sources.includes('web');
  if (local && web) return EXECUTION_PROFILE_RESEARCH;
  if (web) return EXECUTION_PROFILE_LOOKUP;
  if (local && initial === EXECUTION_PROFILE_LOOKUP) return EXECUTION_PROFILE_READONLY;
  return initial;
}

export const EXECUTION_PROFILES = Object.freeze([
  EXECUTION_PROFILE_LOOKUP,
  EXECUTION_PROFILE_READONLY,
  EXECUTION_PROFILE_RESEARCH,
  EXECUTION_PROFILE_FULL
]);

export const ruleExecutionProfile = (taskClass) => taskClass === 'query'
  ? EXECUTION_PROFILE_LOOKUP
  : EXECUTION_PROFILE_FULL;

export const LOOKUP_TOOLS = Object.freeze(['web.search', 'web.fetch', 'network.request', 'user.clarify']);
export const LOOKUP_MAX_TOOL_ROUNDS = 6;
export const READONLY_WORKSPACE_TOOLS = Object.freeze([
  'workspace.list',
  'workspace.read',
  'workspace.read_many',
  'workspace.outline',
  'workspace.symbols',
  'workspace.focus',
  'workspace.grep',
  'workspace.find',
  'workspace.inspect_binary',
  'workspace.git_log',
  'workspace.git_diff',
  'workspace.repo_overview',
  'workspace.impact',
  'file.diff',
  'diagram.inspect',
  'presentation.inspect',
  'presentation.inspect_style',
  'presentation.plan_storyline',
  'presentation.content_review',
  'drama.inspect',
  'drama.plan_script',
  'drama.character_bible',
  'drama.script_review',
  'kernel.workspace_list',
  'kernel.workspace_read',
  'kernel.workspace_focus',
  'kernel.workspace_grep',
  'kernel.workspace_find',
  'kernel.workspace_inspect_binary',
  'ocr.extract_text',
  'user.clarify'
]);

export const executionProfileCriteria = Object.freeze({
  [EXECUTION_PROFILE_LOOKUP]: 'External fact lookup or researching an external product/service unrelated to the open workspace. Search the web and read relevant sources using web.search and web.fetch. The bounded lookup can switch sources before its final answer. No workspace or command tools.',
  [EXECUTION_PROFILE_READONLY]: 'Read the current open workspace to answer a question about this repository/project itself. List, find, grep, read, focus, git_log, and repo_overview tools plus user.clarify. No writes, shell, or network.',
  [EXECUTION_PROFILE_RESEARCH]: 'Mixed-source read-only investigation combining public web lookup (web.search, web.fetch) with read-only local/workspace inspection (for example analyzing a third-party desktop/web app or product named in the prompt or shown in attached images, verifying an unfamiliar product name that may not match the open workspace, or comparing an external product against the open workspace). No writes or shell mutations.',
  [EXECUTION_PROFILE_FULL]: 'Normal executor tools. Use when the task requires creating or modifying files or deliverables (such as PowerPoint/PPTX decks, short dramas/videos, documents, reports, scripts, or code edits), builds, tests, or shell commands. Writes and commands still pass the host approval and safety gates.'
});

export const SINGLE_PLAN_BOUNDED = 'bounded-step';
export const SINGLE_PLAN_MODEL = 'model-planner';

export const singleAgentPlanCriteria = Object.freeze({
  [SINGLE_PLAN_BOUNDED]: 'Do not call the planner model. Use one bounded execute step.',
  [SINGLE_PLAN_MODEL]: 'Call the planner model and execute its validated plan. Only legal when a planner model is already bound.'
});

export const WORKSPACE_ISOLATION_PRIMARY = 'primary-workspace';
export const WORKSPACE_ISOLATION_WORKTREE = 'isolated-worktree';
export const WORKSPACE_ISOLATION_STRATEGIES = Object.freeze([
  WORKSPACE_ISOLATION_PRIMARY,
  WORKSPACE_ISOLATION_WORKTREE
]);

export const workspaceIsolationCriteria = Object.freeze({
  [WORKSPACE_ISOLATION_PRIMARY]: 'Run directly in the primary workspace without creating an isolated parallel git worktree. Choose this whenever parallel worktree isolation brings no clear net benefit or hurts the task—such as compilation, build, bundling, packaging/exe tasks (which need the current working tree, installed node_modules, and warm build caches, and already saturate CPU/disk internally), read-only inspection, git commit/push/status, single-command verification, or small edits where worktree overhead outweighs concurrency.',
  [WORKSPACE_ISOLATION_WORKTREE]: 'Allow allocating an isolated git worktree when the primary workspace is already occupied by another mutating task. Choose this ONLY when the task will independently edit source files or author deliverables and genuinely benefits from parallel isolated editing without blocking the primary workspace.'
});

export const ruleWorkspaceIsolation = ({
  readOnlyClaim = false,
  primaryGitClaim = false,
  buildOrTestOnly = false
} = {}) => (
  readOnlyClaim || primaryGitClaim || buildOrTestOnly
    ? WORKSPACE_ISOLATION_PRIMARY
    : WORKSPACE_ISOLATION_WORKTREE
);

export const normalizeExecutionProfile = (profile, taskClass) => (EXECUTION_PROFILES.includes(profile) || profile === EXECUTION_PROFILE_RESEARCH)
  ? profile
  : ruleExecutionProfile(taskClass);

const READONLY_SAFE_SUBAGENT_TOOLS = Object.freeze([
  'subagent.run_parallel',
  'subagent.wait',
  'subagent.followup',
  'subagent.interrupt',
  'subagent.integrate',
  'subagent.status',
  'subagent.define_role',
  'subagent.share_finding',
  'subagent.read_findings'
]);

const READONLY_SAFE_SKILL_TOOLS = Object.freeze([
  'skill.list',
  'skill.get'
]);

const READONLY_SAFE_MEMORY_TOOLS = Object.freeze([
  'memory.search',
  'memory.list',
  'memory.get'
]);

const READONLY_SAFE_COUNCIL_TOOLS = Object.freeze([
  'council.convene',
  'council.read_transcript',
  'council.list',
  'council.get'
]);

const READONLY_SAFE_DIAGNOSTICS_TOOLS = Object.freeze([
  'diagnostics.list_tasks',
  'diagnostics.inspect_task',
  'diagnostics.get_event_detail',
  'diagnostics.read_process_log',
  'diagnostics.read_host_logs',
  'diagnostics.aggregate_rsi',
  'diagnostics.diagnose_task'
]);

const READONLY_SAFE_SCHEDULE_TOOLS = Object.freeze([
  'schedule.list',
  'schedule.get'
]);

const isReadOnlyConnectorTool = (toolName, definition) => definition?.readOnly === true
  && (toolName === 'connector.list' || toolName.startsWith('connector.'));

export const executionToolAllowed = (profile, toolName, definition) => {
  if (profile === EXECUTION_PROFILE_RESEARCH) {
    return READONLY_WORKSPACE_TOOLS.includes(toolName) || LOOKUP_TOOLS.includes(toolName)
      || READONLY_SAFE_SUBAGENT_TOOLS.includes(toolName)
      || READONLY_SAFE_SKILL_TOOLS.includes(toolName)
      || READONLY_SAFE_MEMORY_TOOLS.includes(toolName)
      || READONLY_SAFE_COUNCIL_TOOLS.includes(toolName)
      || READONLY_SAFE_DIAGNOSTICS_TOOLS.includes(toolName)
      || READONLY_SAFE_SCHEDULE_TOOLS.includes(toolName)
      || isReadOnlyConnectorTool(toolName, definition)
      || (definition?.readOnly === true && (toolName === 'browser.open' || toolName.startsWith('mcp.')));
  }
  if (profile === EXECUTION_PROFILE_LOOKUP) {
    return LOOKUP_TOOLS.includes(toolName)
      || READONLY_SAFE_SKILL_TOOLS.includes(toolName)
      || READONLY_SAFE_MEMORY_TOOLS.includes(toolName)
      || READONLY_SAFE_COUNCIL_TOOLS.includes(toolName)
      || READONLY_SAFE_DIAGNOSTICS_TOOLS.includes(toolName)
      || READONLY_SAFE_SCHEDULE_TOOLS.includes(toolName)
      || isReadOnlyConnectorTool(toolName, definition);
  }
  if (profile === EXECUTION_PROFILE_READONLY) {
    return READONLY_WORKSPACE_TOOLS.includes(toolName) || READONLY_SAFE_SUBAGENT_TOOLS.includes(toolName)
      || READONLY_SAFE_SKILL_TOOLS.includes(toolName)
      || READONLY_SAFE_MEMORY_TOOLS.includes(toolName)
      || READONLY_SAFE_COUNCIL_TOOLS.includes(toolName)
      || READONLY_SAFE_DIAGNOSTICS_TOOLS.includes(toolName)
      || READONLY_SAFE_SCHEDULE_TOOLS.includes(toolName)
      || isReadOnlyConnectorTool(toolName, definition);
  }
  return true;
};

export const preferFirst = (ids, preferred) => [preferred, ...ids.filter((id) => id !== preferred)];

export const choiceRequest = ({
  kind,
  summary,
  prompt,
  taskClass,
  preferredId,
  ids,
  criteria,
  recentThreadContext,
  workspaceName,
  imageCount = 0
}) => {
  const ordered = preferFirst(ids, preferredId);
  const observationSummaryParts = [];
  if (typeof workspaceName === 'string' && workspaceName.trim()) {
    observationSummaryParts.push(`Active workspace directory: ${workspaceName.trim().slice(0, 120)} (may differ from an external product named in the prompt or screenshots)`);
  }
  if (Number.isInteger(imageCount) && imageCount > 0) {
    observationSummaryParts.push(`Attached images: ${imageCount} (may depict an external desktop/web app rather than the active workspace)`);
  }
  if (typeof recentThreadContext === 'string' && recentThreadContext.trim()) {
    observationSummaryParts.push(`Prior thread context: ${recentThreadContext.trim().slice(0, 600)}`);
  }
  const observationSummary = observationSummaryParts.join(' | ');
  return {
    preferredId,
    ordered,
    request: {
      state: {
        goal: prompt,
        currentStep: kind,
        action: { kind, summary },
        observation: {
          status: 'PENDING',
          taskClass,
          ruleChoice: preferredId,
          ...(observationSummary ? { summary: observationSummary } : {})
        }
      },
      prompt: summary,
      criteria,
      candidates: ordered.map((id, index) => ({
        candidateId: id,
        modelId: id,
        status: 'SUCCEEDED',
        expectedCost: index,
        expectedLatencyMs: index
      }))
    }
  };
};

export const acceptedChoice = (result, ids) => result?.source === 'jev' && ids.includes(result.selectedCandidateId)
  ? result.selectedCandidateId
  : undefined;
