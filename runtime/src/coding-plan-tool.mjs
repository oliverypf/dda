export const CODING_PLAN_TOOL_NAME = 'task.plan';

export const CODING_PLAN_STEP_STATUSES = Object.freeze([
  'pending',
  'in_progress',
  'done',
  'skipped',
  'failed'
]);

const MAX_PLAN_STEPS = 12;
const MAX_STEP_TITLE_CHARS = 160;
const MAX_EXPLANATION_CHARS = 400;
const MAX_FOCUS_CHARS = 140;
const MAX_ANCHOR_CHARS = 240;
const MAX_STEP_FILES = 8;
const MAX_STEP_FILE_CHARS = 200;

const STATUS_ALIASES = Object.freeze({
  pending: 'pending',
  todo: 'pending',
  queued: 'pending',
  not_started: 'pending',
  in_progress: 'in_progress',
  inprogress: 'in_progress',
  active: 'in_progress',
  running: 'in_progress',
  doing: 'in_progress',
  working: 'in_progress',
  done: 'done',
  completed: 'done',
  complete: 'done',
  finished: 'done',
  skipped: 'skipped',
  skip: 'skipped',
  failed: 'failed',
  fail: 'failed',
  error: 'failed'
});

const STATUS_GLYPH = Object.freeze({
  done: '[x]',
  in_progress: '[>]',
  pending: '[ ]',
  skipped: '[-]',
  failed: '[!]'
});

const cleanInline = (value, max) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ')
  .replace(/\s+/gu, ' ')
  .trim()
  .slice(0, max);

const normalizeStatus = (raw) => {
  const key = String(raw ?? 'pending').trim().toLowerCase().replace(/[\s-]+/gu, '_');
  return STATUS_ALIASES[key] ?? null;
};

/**
 * Provider-facing tool schema for the task-runner-injected `task.plan` tool.
 * Not registered in global ToolRegistry so static tool listings stay unchanged.
 */
export const buildCodingPlanToolSchema = () => ({
  name: CODING_PLAN_TOOL_NAME,
  description: 'Maintain an explicit live step checklist (1-12 concise steps) for multi-file or multi-step coding tasks. Send the full updated list whenever starting, completing, or revising steps. Preserved in HOST_TASK_CONTEXT and across context compaction.',
  parameters: {
    type: 'object',
    properties: {
      explanation: {
        type: 'string',
        maxLength: MAX_EXPLANATION_CHARS,
        description: 'Optional brief note explaining plan creation or revision.'
      },
      focus: {
        type: 'string',
        maxLength: MAX_FOCUS_CHARS,
        description: 'Optional short present-tense summary of the active step focus.'
      },
      verification: {
        type: 'string',
        maxLength: MAX_ANCHOR_CHARS,
        description: 'Optional concrete test, typecheck, or build command(s) required before finishing.'
      },
      replanIf: {
        type: 'string',
        maxLength: MAX_ANCHOR_CHARS,
        description: 'Optional condition describing when to revise this plan instead of retrying blindly.'
      },
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_PLAN_STEPS,
        items: {
          type: 'object',
          properties: {
            title: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_STEP_TITLE_CHARS,
              description: 'Concise imperative step title.'
            },
            status: {
              type: 'string',
              enum: [...CODING_PLAN_STEP_STATUSES]
            },
            files: {
              type: 'array',
              maxItems: MAX_STEP_FILES,
              items: {
                type: 'string',
                minLength: 1,
                maxLength: MAX_STEP_FILE_CHARS
              },
              description: 'Optional workspace-relative file paths owned by this step.'
            }
          },
          required: ['title', 'status'],
          additionalProperties: false
        }
      }
    },
    required: ['steps'],
    additionalProperties: false
  }
});

const PLAN_ALLOWED_KEYS = Object.freeze(['steps', 'explanation', 'focus', 'verification', 'replanIf']);
const PLAN_STEP_ALLOWED_KEYS = Object.freeze(['title', 'status', 'files']);
const PLAN_MINIMAL_EXAMPLE = Object.freeze({
  steps: Object.freeze([Object.freeze({ title: '<step>', status: 'in_progress' })])
});
const invalidPlanResult = (message) => ({
  ok: false,
  errorCode: 'INVALID_PLAN_STEPS',
  nextAction: 'FIX_ARGS',
  requiredKeys: ['steps'],
  allowedKeys: [...PLAN_ALLOWED_KEYS],
  stepAllowedKeys: [...PLAN_STEP_ALLOWED_KEYS],
  minimalExample: PLAN_MINIMAL_EXAMPLE,
  message
});

/**
 * Normalize and validate a `task.plan` update call from a model.
 */
export const applyCodingPlanUpdate = (rawArgs) => {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return invalidPlanResult('task.plan requires an object with a non-empty steps array (1-12 items).');
  }
  const rawSteps = rawArgs.steps ?? rawArgs.plan;
  if (!Array.isArray(rawSteps) || rawSteps.length < 1 || rawSteps.length > MAX_PLAN_STEPS) {
    return invalidPlanResult(`steps must be an array of 1 to ${MAX_PLAN_STEPS} items.`);
  }
  const steps = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return invalidPlanResult(`steps[${i}] must be an object with title and status.`);
    }
    const title = cleanInline(item.title ?? item.step ?? item.description ?? item.label, MAX_STEP_TITLE_CHARS);
    if (!title) {
      return invalidPlanResult(`steps[${i}].title must be a non-empty string.`);
    }
    const status = normalizeStatus(item.status);
    if (!status) {
      return invalidPlanResult(`steps[${i}].status must be one of: ${CODING_PLAN_STEP_STATUSES.join(', ')}.`);
    }
    const files = Array.isArray(item.files)
      ? item.files
          .map((file) => cleanInline(file, MAX_STEP_FILE_CHARS))
          .filter(Boolean)
          .slice(0, MAX_STEP_FILES)
      : [];
    steps.push(files.length > 0 ? { title, status, files } : { title, status });
  }
  const completedSteps = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const inProgressStep = steps.find((s) => s.status === 'in_progress')?.title ?? null;
  const explanation = typeof rawArgs.explanation === 'string'
    ? cleanInline(rawArgs.explanation, MAX_EXPLANATION_CHARS)
    : '';
  const focus = cleanInline(rawArgs.focus ?? rawArgs.currentFocus ?? rawArgs.statusSummary, MAX_FOCUS_CHARS);
  const verification = cleanInline(rawArgs.verification ?? rawArgs.verify, MAX_ANCHOR_CHARS);
  const replanIf = cleanInline(rawArgs.replanIf ?? rawArgs.replan_if, MAX_ANCHOR_CHARS);
  const summary = `Plan updated (${completedSteps}/${steps.length} done${focus ? `; focus: ${focus}` : inProgressStep ? `; active: ${inProgressStep}` : ''}).`;
  return {
    ok: true,
    totalSteps: steps.length,
    completedSteps,
    inProgressStep,
    summary,
    steps,
    ...(explanation ? { explanation } : {}),
    ...(focus ? { focus } : {}),
    ...(verification ? { verification } : {}),
    ...(replanIf ? { replanIf } : {})
  };
};

/**
 * Render a compact summary for HOST_TASK_CONTEXT and compaction.
 */
export const formatCodingPlanForContext = (plan) => {
  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  if (steps.length === 0) return '';
  const doneCount = Number.isInteger(plan.completedSteps)
    ? plan.completedSteps
    : steps.filter((s) => s?.status === 'done' || s?.status === 'skipped').length;
  const rendered = steps.map((step) => `${STATUS_GLYPH[step?.status] ?? '[ ]'} ${cleanInline(step?.title, 80)}`).join(' | ');
  const anchors = [
    plan.focus ? `focus: ${cleanInline(plan.focus, MAX_FOCUS_CHARS)}` : '',
    plan.verification ? `verify: ${cleanInline(plan.verification, MAX_ANCHOR_CHARS)}` : '',
    plan.replanIf ? `replanIf: ${cleanInline(plan.replanIf, MAX_ANCHOR_CHARS)}` : ''
  ].filter(Boolean);
  return `Active coding plan (${doneCount}/${steps.length}): ${rendered}${anchors.length > 0 ? ` (${anchors.join('; ')})` : ''}`;
};
