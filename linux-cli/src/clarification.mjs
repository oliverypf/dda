/**
 * Format and parse interactive user.clarify exchanges for the CLI.
 * Mirrors runtime/src/kernel/clarification-session.mjs: answers are untrusted
 * user data (selectedOptionId or free-text answer) and never grant approval.
 */
export function describeClarification(event) {
  const payload = event?.payload ?? {};
  const lines = [
    '需要补充说明',
    `requestId=${payload.requestId ?? ''}`,
    String(payload.question ?? '').trim()
  ];
  const options = Array.isArray(payload.options) ? payload.options : [];
  if (options.length > 0) {
    lines.push('可选项（输入编号或直接输入自定义回答）：');
    options.forEach((option, index) => {
      const label = typeof option === 'string' ? option : option?.label ?? '';
      lines.push(`  ${index + 1}. ${label}`);
    });
  } else {
    lines.push('请直接输入回答（留空取消）：');
  }
  return lines.filter(Boolean).join('\n');
}

export function clarificationResponse({ request, mode, tty = false, input }) {
  const payload = request?.payload ?? request ?? {};
  const requestId = payload.requestId;
  if (typeof requestId !== 'string' || !requestId) {
    return { answered: false, reason: 'CLARIFICATION_UNAVAILABLE' };
  }
  const options = Array.isArray(payload.options) ? payload.options : [];
  if (mode === 'prompt') {
    if (!tty) return { answered: false, reason: 'CLARIFICATION_UNAVAILABLE' };
    const text = typeof input === 'string' ? input.trim() : '';
    if (!text) return { answered: false, reason: 'CLARIFICATION_EMPTY' };
    if (/^[1-9][0-9]*$/u.test(text)) {
      const choiceIndex = Number(text) - 1;
      const option = options[choiceIndex];
      if (option) {
        const optionId = typeof option === 'object' && typeof option.optionId === 'string'
          ? option.optionId
          : `option-${choiceIndex + 1}`;
        return {
          answered: true,
          reason: 'CLARIFICATION_ANSWERED',
          message: { type: 'clarification_response', requestId, selectedOptionId: optionId }
        };
      }
    }
    return {
      answered: true,
      reason: 'CLARIFICATION_ANSWERED',
      message: { type: 'clarification_response', requestId, answer: text }
    };
  }
  if (mode !== 'jsonl') {
    return { answered: false, reason: 'CLARIFICATION_UNAVAILABLE' };
  }
  let parsed = input;
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input);
    } catch {
      return { answered: false, reason: 'CLARIFICATION_INVALID' };
    }
  }
  if (!parsed || parsed.type !== 'clarification_response' || parsed.requestId !== requestId) {
    return { answered: false, reason: 'CLARIFICATION_INVALID' };
  }
  if (typeof parsed.selectedOptionId === 'string' && parsed.selectedOptionId.trim()) {
    const selectedOptionId = parsed.selectedOptionId.trim();
    if (options.length > 0 && !options.some((item) => item?.optionId === selectedOptionId)) {
      return { answered: false, reason: 'CLARIFICATION_OPTION_INVALID' };
    }
    return {
      answered: true,
      reason: 'CLARIFICATION_ANSWERED',
      message: { type: 'clarification_response', requestId, selectedOptionId }
    };
  }
  if (typeof parsed.answer === 'string' && parsed.answer.trim()) {
    return {
      answered: true,
      reason: 'CLARIFICATION_ANSWERED',
      message: { type: 'clarification_response', requestId, answer: parsed.answer.trim() }
    };
  }
  return { answered: false, reason: 'CLARIFICATION_EMPTY' };
}
