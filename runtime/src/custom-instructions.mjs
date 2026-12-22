// Operator preferences are global configuration, separate from task/workspace data.
export const normalizeCustomInstructions = (value) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error('MODEL_CONFIG_INVALID_FIELD:customInstructions');
  const text = value.trim();
  if (text.length > 8000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text)) {
    throw new Error('MODEL_CONFIG_INVALID_FIELD:customInstructions');
  }
  return text || undefined;
};

const MODEL_USAGE_WRAPPED = Symbol.for('dda.modelUsage.wrapped');

// Wrap before usage tracking so cache-prefix telemetry describes the actual
// system prompt. Each request gets one copy, including tool rounds and roles.
export const withCustomInstructions = (provider, value) => {
  const instructions = normalizeCustomInstructions(value);
  if (!instructions) return provider;
  const wrapped = {
    ...provider,
    stream(request) {
      const system = [request.system,
        'User custom instructions (apply to the visible reply and to reasoning text the user can read; required output format, JSON keys, stepId, actionKind, and host capability limits stay unchanged):',
        instructions].filter(Boolean).join('\n\n');
      return provider.stream({ ...request, system });
    }
  };
  if (provider?.[MODEL_USAGE_WRAPPED] === true) {
    Object.defineProperty(wrapped, MODEL_USAGE_WRAPPED, { value: true, enumerable: false });
  }
  return wrapped;
};
