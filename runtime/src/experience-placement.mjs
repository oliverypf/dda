const SCRATCH_COMMAND = /\.codex-tmp/i;
const TERMINAL_TOMBSTONE_KEY = /^pitfall:terminal:(?!(?:EXTERNAL_EVIDENCE_MISSING|ROLE_BINDING_BLOCKED)\b)/;
const TERMINAL_TOMBSTONE_STATEMENT = /曾因\s+(?!(?:EXTERNAL_EVIDENCE_MISSING|ROLE_BINDING_BLOCKED)\b)[A-Z][A-Z0-9_]+\s+未完成/u;
const SKILL_KEY = /^(?:workflow:cmd:|workflow:playbook:|workflow:project-playbook|workflow:skip:|workflow:timeout:|project:files:|recovery:cmd:|recovery:patch:|correction:project:)/;
const SKILL_STATEMENT = /^(?:项目命令经验|项目工作流经验|项目综合手册|排障恢复经验|项目纠偏经验|本轮经验|构建时限经验|项目改动经验)/;

/**
 * Project procedures become skills. Tool and safety rules stay memories.
 * One-off scratch commands and generic terminal error tombstones are kept out of both.
 */
export const experiencePlacement = (item = {}) => {
  const key = String(item.key ?? '');
  const statement = String(item.statement ?? '');
  const kind = String(item.kind ?? '').toUpperCase();
  if (key.startsWith('workflow:skip:')) return 'skip';
  if (TERMINAL_TOMBSTONE_KEY.test(key) || TERMINAL_TOMBSTONE_STATEMENT.test(statement)) return 'skip';
  if (SCRATCH_COMMAND.test(key) || SCRATCH_COMMAND.test(statement)) return 'skip';
  if (kind === 'SKILL' || SKILL_KEY.test(key) || SKILL_STATEMENT.test(statement)) return 'skill';
  if (kind === 'MEMORY' || kind === 'TASK_OUTCOME') return 'memory';
  return 'memory';
};

const ACTIVITY_STATEMENT = [
  /^Verified task outcome: class=[^;]+; verifier=PASS; outputDigest=sha256:[a-f0-9]{64}$/,
  /^Verified run used .+; workspace entries=\d+; toolCalls=\d+\.$/
];
const EFFECTIVE_STATUS = new Set(['PROPOSED', 'VERIFIED', 'ACTIVE']);

/** Skills and memories are used as soon as they are recorded. Review is optional. */
export const experienceTakesEffect = (item = {}) => {
  if (!EFFECTIVE_STATUS.has(String(item.status ?? ''))) return false;
  const statement = String(item.statement ?? '');
  if (ACTIVITY_STATEMENT.some((pattern) => pattern.test(statement))) return false;
  if (String(item.kind ?? '').toUpperCase() === 'TASK_OUTCOME') return false;
  return experiencePlacement(item) !== 'skip';
};
