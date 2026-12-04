export interface ClarificationOption {
  optionId: string;
  label: string;
}

export interface ClarificationView {
  requestId: string;
  question: string;
  options: ClarificationOption[];
}

const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/u;
const OPTION_ID = /^option-[1-4]$/u;

const cleanQuestion = (value: unknown): string => String(value ?? '')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
  .replace(/\r\n/gu, '\n')
  .trim()
  .slice(0, 1200);

const cleanAnswer = (value: unknown): string => String(value ?? '')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
  .replace(/\r\n/gu, '\n')
  .trim()
  .slice(0, 4000);

const ENDED_RUN_STATES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'QUARANTINED']);
const COMMIT_OR_SHARE_CONTEXT = /(?:提交|推送|入库|暂存|上传|发布|公开|\b(?:commit|push|stage|upload|publish|share)\b)/iu;
const SENSITIVE_OPTION_TERM = /(?:(?:^|[^\p{L}\p{N}_])(?:\.env(?:\.[A-Za-z0-9._-]+)?|id_rsa|id_ed25519|cookies?(?:\.[A-Za-z0-9._-]+)?|secrets?|credentials?|passwords?|api[\s_-]?keys?|access[\s_-]?tokens?|private[\s_-]?keys?)(?:$|[^\p{L}\p{N}_])|\.(?:pem|key|p12|pfx|jks)\b|密钥|私钥|凭据|凭证|口令|密码|令牌)/giu;
const EXCLUSION_BEFORE_SENSITIVE = /(?:排除|忽略|剔除|去掉|移除|删除|清理|跳过|不包含|不含|不提交|不推送|不入库|不加入|不添加|不暂存|勿提交|不要提交|别提交|\b(?:exclud(?:e|ed|ing)|ignor(?:e|ed|ing)|omit(?:ted|ting)?|without|skip(?:ped|ping)?|remov(?:e|ed|ing)|delet(?:e|ed|ing)|drop(?:ped|ping)?|redact(?:ed|ing)?|scrub(?:bed|bing)?|do\s+not\s+(?:commit|push|stage|include)|don't\s+(?:commit|push|stage|include)|never\s+(?:commit|push|stage|include)|not\s+(?:commit|push|stage|include)|no)\b)/iu;
const OPTION_CLAUSE_SPLIT = /[，,；;。\n()（）]+|\.\s+|\s*(?:但(?:是)?|不过|却|\bbut\b|\byet\b)\s*/iu;

export const isUnsafeClarificationOption = (label: string, question = ''): boolean => {
  const trimmed = label.trim();
  if (!trimmed) return false;
  if (!COMMIT_OR_SHARE_CONTEXT.test(question) && !COMMIT_OR_SHARE_CONTEXT.test(trimmed)) return false;
  const clauses = trimmed.split(OPTION_CLAUSE_SPLIT).map((part) => part.trim()).filter(Boolean);
  for (const clause of clauses) {
    for (const match of clause.matchAll(SENSITIVE_OPTION_TERM)) {
      const prefix = clause.slice(0, match.index ?? 0);
      if (!EXCLUSION_BEFORE_SENSITIVE.test(prefix)) return true;
    }
  }
  return false;
};

/** A finished run can no longer accept an answer, so the question card must close. */
export const clarificationRunEnded = (state: string | undefined): boolean =>
  typeof state === 'string' && ENDED_RUN_STATES.has(state);

export const clarificationFailureText = (code: string): string | undefined => {
  if (code === 'CLARIFICATION_EXPIRED') return '还没有收到补充说明，任务已停止，没有替你猜。';
  if (code === 'CLARIFICATION_NO_LIVE_USER') return '当前没有可以回答问题的界面，任务已停止。';
  if (code === 'CLARIFICATION_CANCELLED') return '补充说明已取消。';
  if (code === 'CLARIFICATION_OPTIONS_UNSAFE') return '已拦截含敏感信息提交的快捷选项，请重新确认安全的提交范围。';
  return undefined;
};

export const clarificationFromPayload = (payload: unknown): ClarificationView | undefined => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return undefined;
  const record = payload as Record<string, unknown>;
  const requestId = typeof record.requestId === 'string' ? record.requestId.trim() : '';
  const question = cleanQuestion(record.question);
  if (!REQUEST_ID.test(requestId) || !question) return undefined;
  const options: ClarificationOption[] = [];
  if (Array.isArray(record.options)) {
    for (const raw of record.options.slice(0, 4)) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const item = raw as Record<string, unknown>;
      const optionId = typeof item.optionId === 'string' ? item.optionId : '';
      const label = cleanAnswer(item.label).replace(/\s+/gu, ' ').slice(0, 120);
      if (!OPTION_ID.test(optionId) || !label) continue;
      if (isUnsafeClarificationOption(label, question)) continue;
      if (options.some((option) => option.optionId === optionId || option.label === label)) continue;
      options.push({ optionId, label });
    }
  }
  return { requestId, question, options };
};

export const clarificationReply = (
  request: Pick<ClarificationView, 'options'>,
  input: { text?: string; optionId?: string }
): { ok: true; answer: string; selectedOptionId?: string } | { ok: false; error: string } => {
  const optionId = input.optionId?.trim() ?? '';
  if (optionId) {
    const option = request.options.find((item) => item.optionId === optionId);
    if (!option) return { ok: false, error: '这个选项已经不在当前问题上。' };
    return { ok: true, answer: option.label, selectedOptionId: option.optionId };
  }
  const raw = String(input.text ?? '').trim();
  if (!raw) return { ok: false, error: '请先写出你的说明。' };
  if (raw.length > 4000) return { ok: false, error: '说明请控制在 4000 字以内。' };
  const answer = cleanAnswer(raw);
  if (!answer) return { ok: false, error: '请先写出你的说明。' };
  return { ok: true, answer };
};

export const clarificationCardHtml = (
  request: ClarificationView & { submitting?: boolean },
  escapeHtml: (value: string) => string
): string => {
  const options = request.options.map((option) =>
    `<button class="clarification-option" type="button" data-action="answer-clarification" data-request-id="${escapeHtml(request.requestId)}" data-option-id="${escapeHtml(option.optionId)}" ${request.submitting ? 'disabled' : ''}>${escapeHtml(option.label)}</button>`
  ).join('');
  return `<div class="clarification-card" data-clarification-request="${escapeHtml(request.requestId)}">
    <p class="clarification-kicker">${request.submitting ? '正在提交你的说明' : '需要你补充后才能继续'}</p>
    <p class="clarification-question">${escapeHtml(request.question)}</p>
    ${options ? `<div class="clarification-options">${options}</div>` : ''}
    <p class="clarification-hint">${request.submitting ? '提交后当前任务会按这个说明继续。' : '可以选择上面的一项，或在下面输入说明后发送。这只补充任务目标，不会批准任何操作。'}</p>
  </div>`;
};
