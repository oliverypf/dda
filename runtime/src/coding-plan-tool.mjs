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

/**
 * Normalize and validate a `task.plan` update call from a model.
 */
export const applyCodingPlanUpdate = (rawArgs) => {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return {
      ok: false,
      errorCode: 'INVALID_PLAN_STEPS',
      message: 'task.plan requires an object with a non-empty steps array (1-12 items).'
    };
  }
  const rawSteps = rawArgs.steps ?? rawArgs.plan;
  if (!Array.isArray(rawSteps) || rawSteps.length < 1 || rawSteps.length > MAX_PLAN_STEPS) {
    return {
      ok: false,
      errorCode: 'INVALID_PLAN_STEPS',
      message: `steps must be an array of 1 to ${MAX_PLAN_STEPS} items.`
    };
  }
  const steps = [];
  for (let i = 0; i < rawSteps.length; i += 1) {
    const item = rawSteps[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        ok: false,
        errorCode: 'INVALID_PLAN_STEPS',
        message: `steps[${i}] must be an object with title and status.`
      };
    }
    const title = cleanInline(item.title ?? item.step ?? item.description ?? item.label, MAX_STEP_TITLE_CHARS);
    if (!title) {
      return {
        ok: false,
        errorCode: 'INVALID_PLAN_STEPS',
        message: `steps[${i}].title must be a non-empty string.`
      };
    }
    const status = normalizeStatus(item.status);
    if (!status) {
      return {
        ok: false,
        errorCode: 'INVALID_PLAN_STEPS',
        message: `steps[${i}].status must be one of: ${CODING_PLAN_STEP_STATUSES.join(', ')}.`
      };
    }
    steps.push({ title, status });
  }
  const completedSteps = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const inProgressStep = steps.find((s) => s.status === 'in_progress')?.title ?? null;
  const explanation = typeof rawArgs.explanation === 'string'
    ? cleanInline(rawArgs.explanation, MAX_EXPLANATION_CHARS)
    : '';
  const summary = `Plan updated (${completedSteps}/${steps.length} done${inProgressStep ? `; active: ${inProgressStep}` : ''}).`;
  return {
    ok: true,
    totalSteps: steps.length,
    completedSteps,
    inProgressStep,
    summary,
    steps,
    ...(explanation ? { explanation } : {})
  };
};

/**
 * Render a compact single-line summary for HOST_TASK_CONTEXT and compaction.
 */
export const formatCodingPlanForContext = (plan) => {
  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  if (steps.length === 0) return '';
  const doneCount = Number.isInteger(plan.completedSteps)
    ? plan.completedSteps
    : steps.filter((s) => s?.status === 'done' || s?.status === 'skipped').length;
  const rendered = steps.map((step) => `${STATUS_GLYPH[step?.status] ?? '[ ]'} ${cleanInline(step?.title, 80)}`).join(' | ');
  return `Active coding plan (${doneCount}/${steps.length}): ${rendered}`;
};
