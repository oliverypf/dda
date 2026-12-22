import type { ThreadReadModel } from './models';

export type ThreadRecoveryBlock = NonNullable<ThreadReadModel['recoveryBlock']>;
export type ThreadRecoveryMode = NonNullable<ThreadReadModel['resumeMode']>;

export const threadRecoveryMode = (thread: ThreadReadModel | undefined): ThreadRecoveryMode => {
  if (thread?.resumeMode) return thread.resumeMode;
  const checkpoint = thread?.checkpoint;
  const plan = checkpoint?.plan;
  if (Array.isArray(plan)) {
    return ['CLASSIFYING', 'PRECHECKING', 'ROUTING', 'ALLOCATING_CONTEXTS', 'PLANNING'].includes(checkpoint?.phase ?? '')
      && plan.length === 1 && plan[0]?.id === 'classify' && plan[0]?.status === 'RUNNING'
      && /^sha256:[0-9a-f]{64}$/u.test(plan[0]?.actionDigest ?? '') ? 'PREPARATION' : 'INVALID';
  }
  if (plan && typeof plan === 'object') {
    const candidate = plan as { steps?: unknown; plan?: unknown };
    const steps = candidate.steps ?? candidate.plan;
    return Array.isArray(steps) && steps.length > 0 ? 'PLAN' : 'INVALID';
  }
  if (checkpoint?.phase === 'PRECHECKING' && plan === undefined) return 'PREPARATION';
  return checkpoint ? 'INVALID' : thread?.resumable ? 'PLAN' : 'NONE';
};

export const isThreadAutoResumable = (thread: ThreadReadModel | undefined): boolean => {
  const mode = threadRecoveryMode(thread);
  return (mode === 'PLAN' || mode === 'PREPARATION') && !threadRecoveryBlock(thread);
};

// A recovery block is only reported for a checkpoint that still contains a
// persisted BLOCKED/SIDE_EFFECT_OUTCOME_UNCERTAIN step. The runtime summary
// field is authoritative; the checkpoint fallback keeps older runtimes honest
// when they did not yet emit recoveryBlock. A failed state or resume label
// alone never produces a block.
const checkpointBlock = (plan: unknown): ThreadRecoveryBlock | undefined => {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return undefined;
  const candidate = plan as { steps?: unknown; plan?: unknown };
  const steps = Array.isArray(candidate.steps) ? candidate.steps
    : Array.isArray(candidate.plan) ? candidate.plan : undefined;
  if (!steps) return undefined;
  const stepIds: string[] = [];
  let blocked = false;
  let uncertainSideEffect = false;
  for (const step of steps) {
    const record = step as { status?: unknown; errorCode?: unknown; stepId?: unknown; verificationPending?: unknown } | undefined;
    if (record?.verificationPending === true && record?.status === 'SUCCEEDED') {
      const stepId = typeof record.stepId === 'string' && record.stepId && record.stepId.length <= 160 ? record.stepId : undefined;
      if (stepId && !stepIds.includes(stepId) && stepIds.length < 128) stepIds.push(stepId);
      blocked = true;
      continue;
    }
    if (record?.status !== 'BLOCKED' || record?.errorCode !== 'SIDE_EFFECT_OUTCOME_UNCERTAIN') continue;
    blocked = true;
    uncertainSideEffect = true;
    const stepId = typeof record.stepId === 'string' && record.stepId && record.stepId.length <= 160 ? record.stepId : undefined;
    if (stepId && !stepIds.includes(stepId) && stepIds.length < 128) stepIds.push(stepId);
  }
  if (!blocked || !stepIds.length) return undefined;
  const verificationOnly = steps.some((step) => {
    const record = step as { status?: unknown; verificationPending?: unknown } | undefined;
    return record?.status === 'SUCCEEDED' && record?.verificationPending === true;
  });
  return verificationOnly && !uncertainSideEffect
    ? { reasonCode: 'VERIFICATION_SERVICE_UNAVAILABLE', stepIds, verificationOnly: true }
    : { reasonCode: 'SIDE_EFFECT_OUTCOME_UNCERTAIN', stepIds };
};

export const threadRecoveryBlock = (thread: ThreadReadModel | undefined): ThreadRecoveryBlock | undefined => {
  const summary = thread?.recoveryBlock;
  if ((summary?.reasonCode === 'SIDE_EFFECT_OUTCOME_UNCERTAIN' || summary?.reasonCode === 'VERIFICATION_SERVICE_UNAVAILABLE') && Array.isArray(summary.stepIds) && summary.stepIds.length > 0) {
    return summary;
  }
  return checkpointBlock(thread?.checkpoint?.plan);
};

const CONTROL_WORD = /^(?:继续|重试|continue|retry)$/iu;
const RECOVERY_PROMPT_MARK = '结果无法从运行记录确认';

// The user cannot see whether an interrupted command landed. The next run
// must inspect the workspace itself and finish the original task. The old
// plan is not resumed, so an unconfirmed write or command is not replayed.
export const uncertainOutcomeRecoveryPrompt = (
  thread: ThreadReadModel | undefined,
  userText?: string
): string | undefined => {
  const block = threadRecoveryBlock(thread);
  if (!block) return undefined;
  const typed = String(userText ?? '').trim();
  if (typed.includes(RECOVERY_PROMPT_MARK)) return typed;
  const substantive = typed && !CONTROL_WORD.test(typed) ? typed : '';
  const title = thread?.title?.trim() ?? '';
  const generic = !title || /^(?:dda task|new thread|未命名会话)$/iu.test(title) || /^Thread\s+[a-f\d]{8,}$/iu.test(title);
  const goal = substantive || (generic ? '' : title);
  return [
    goal ? `继续完成这个任务：${goal}` : '继续完成当前任务。',
    `上次执行在这些步骤中断，结果无法从运行记录确认：${block.stepIds.join('、')}。`,
    '请自己检查工作区里的当前文件、命令输出和构建产物，判断这些步骤实际做到了哪一步。',
    '不要重放结果不明的写入或命令；只有检查表明它没有生效时，才补做缺少的部分。',
    '然后从当前文件状态把原任务做完。'
  ].join('\n');
};

export const isUncertainSideEffectFailure = (payload: {
  errorCode?: unknown;
  code?: unknown;
  stepErrorCode?: unknown;
  failureCodes?: unknown;
} | undefined): boolean => {
  if (!payload) return false;
  const listed = Array.isArray(payload.failureCodes) ? payload.failureCodes : [];
  return [payload.errorCode, payload.code, payload.stepErrorCode, ...listed]
    .some((code) => code === 'SIDE_EFFECT_OUTCOME_UNCERTAIN');
};

export const FORCE_RESUMABLE_RECOVERY_CODES = [
  'RECOVERY_FILE_EVIDENCE_INVALID',
  'RECOVERY_LINEAGE_INVALID',
  'RECOVERY_FILE_LIMIT',
  'THREAD_RESUME_PLAN_INVALID'
] as const;

export type ForceResumableRecoveryCode = (typeof FORCE_RESUMABLE_RECOVERY_CODES)[number];

const FORCE_RESUMABLE_RECOVERY_CODE_SET = new Set<string>(FORCE_RESUMABLE_RECOVERY_CODES);

export const extractRecoveryEvidenceFailureCode = (payload: {
  errorCode?: unknown;
  code?: unknown;
  error?: unknown;
  message?: unknown;
  failureCodes?: unknown;
} | undefined): ForceResumableRecoveryCode | undefined => {
  if (!payload) return undefined;
  const direct = [payload.errorCode, payload.code, ...(Array.isArray(payload.failureCodes) ? payload.failureCodes : [])];
  for (const candidate of direct) {
    if (typeof candidate === 'string' && FORCE_RESUMABLE_RECOVERY_CODE_SET.has(candidate)) {
      return candidate as ForceResumableRecoveryCode;
    }
  }
  const text = [payload.error, payload.message].filter((v): v is string => typeof v === 'string').join(' ');
  const matched = text.match(/\b(?:RECOVERY_FILE_EVIDENCE_INVALID|RECOVERY_LINEAGE_INVALID|RECOVERY_FILE_LIMIT|THREAD_RESUME_PLAN_INVALID)\b/u)?.[0];
  return matched as ForceResumableRecoveryCode | undefined;
};

export const threadRecoveryEvidenceBlocker = (
  thread: ThreadReadModel | undefined
): ForceResumableRecoveryCode | undefined => {
  const blockers = thread?.checkpoint?.blockers;
  if (!Array.isArray(blockers)) return undefined;
  for (const code of blockers) {
    if (typeof code === 'string' && FORCE_RESUMABLE_RECOVERY_CODE_SET.has(code)) {
      return code as ForceResumableRecoveryCode;
    }
  }
  return undefined;
};
