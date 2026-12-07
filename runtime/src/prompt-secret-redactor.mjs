/**
 * Pre-prompt secret redactor for outbound model requests.
 *
 * Replaces credentials, private keys, API keys, and connection-string passwords
 * with deterministic session-scoped pseudonyms (e.g. `<DDA_SECRET_APIKEY_1>`)
 * before text leaves the machine for a remote model provider.
 *
 * The raw-to-pseudonym map stays strictly in memory for the lifetime of the
 * redactor instance and is never serialized to disk or trajectory logs.
 */

const PLACEHOLDER_RE = /^<DDA_SECRET_[A-Z]+_\d+>$/u;

const REDACTION_RULES = Object.freeze([
  {
    category: 'PRIVKEY',
    // Full PEM private key block
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gu,
    replace: (match, assign) => assign('PRIVKEY', match)
  },
  {
    category: 'CONNSTR',
    // Database / broker connection strings with embedded password
    pattern: /((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp)s?:\/\/[^:\s/@'"]{1,64}:)([^@\s/'"]{6,})(@)/giu,
    replace: (match, assign, _offset, _src, groups) => {
      const [prefix, secret, suffix] = groups;
      if (PLACEHOLDER_RE.test(secret)) return match;
      return `${prefix}${assign('CONNSTR', secret)}${suffix}`;
    }
  },
  {
    category: 'APIKEY',
    // Well-known high-entropy provider API keys
    pattern: /\b(?:sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{30,})\b/gu,
    replace: (match, assign) => assign('APIKEY', match)
  },
  {
    category: 'BEARER',
    // Authorization / Bearer tokens
    pattern: /(\bBearer\s+)([A-Za-z0-9._~+/-]{20,}=*)/giu,
    replace: (match, assign, _offset, _src, groups) => {
      const [prefix, secret] = groups;
      if (PLACEHOLDER_RE.test(secret)) return match;
      return `${prefix}${assign('BEARER', secret)}`;
    }
  },
  {
    category: 'ENV',
    // Key-value secret assignments (.env, JSON, YAML, shell exports)
    pattern: /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|db[_-]?password|passwd|password)\b\s*[:=]\s*['"]?)([^\s'",;}\]]{8,})/giu,
    replace: (match, assign, _offset, _src, groups) => {
      const [prefix, secret] = groups;
      if (PLACEHOLDER_RE.test(secret) || secret === '[REDACTED]') return match;
      // Avoid redacting obvious template placeholders like ${API_KEY} or <your-key>
      if (/^(?:\$\{[^}]*\}?|<[^>]*>?|process\.env\.[A-Za-z0-9_]+|your[_-])/iu.test(secret)) return match;
      return `${prefix}${assign('ENV', secret)}`;
    }
  }
]);

export function createPromptSecretRedactor({ enabled = true } = {}) {
  const secretToToken = new Map();
  const tokenToSecret = new Map();
  const counters = new Map();
  const categoriesSeen = new Set();
  let totalReplacements = 0;

  const assignToken = (category, rawSecret) => {
    const existing = secretToToken.get(rawSecret);
    if (existing) {
      totalReplacements += 1;
      categoriesSeen.add(category);
      return existing;
    }
    const next = (counters.get(category) ?? 0) + 1;
    counters.set(category, next);
    const token = `<DDA_SECRET_${category}_${next}>`;
    secretToToken.set(rawSecret, token);
    tokenToSecret.set(token, rawSecret);
    categoriesSeen.add(category);
    totalReplacements += 1;
    return token;
  };

  const redactText = (input) => {
    if (!enabled || typeof input !== 'string' || input.length < 8) {
      return { text: input, redactionCount: 0, categories: [] };
    }
    const beforeTotal = totalReplacements;
    const localCats = new Set();
    let current = input;
    for (const rule of REDACTION_RULES) {
      const localAssign = (category, rawSecret) => {
        localCats.add(category);
        return assignToken(category, rawSecret);
      };
      current = current.replace(rule.pattern, (...args) => {
        const match = args[0];
        const groups = args.slice(1, -2);
        const offset = args[args.length - 2];
        const src = args[args.length - 1];
        return rule.replace(match, localAssign, offset, src, groups);
      });
    }
    return {
      text: current,
      redactionCount: totalReplacements - beforeTotal,
      categories: [...localCats]
    };
  };

  const redactContentValue = (value) => {
    if (typeof value === 'string') {
      const res = redactText(value);
      return { value: res.text, changed: res.redactionCount > 0 };
    }
    if (Array.isArray(value)) {
      let anyChanged = false;
      const mapped = value.map((item) => {
        const res = redactContentValue(item);
        if (res.changed) anyChanged = true;
        return res.value;
      });
      return { value: anyChanged ? mapped : value, changed: anyChanged };
    }
    if (!value || typeof value !== 'object') {
      return { value, changed: false };
    }
    let anyChanged = false;
    const out = { ...value };
    for (const field of ['text', 'content', 'output', 'result', 'arguments', 'input']) {
      if (field in out && out[field] !== undefined) {
        const res = redactContentValue(out[field]);
        if (res.changed) {
          out[field] = res.value;
          anyChanged = true;
        }
      }
    }
    return { value: anyChanged ? out : value, changed: anyChanged };
  };

  const redactMessages = (messages) => {
    if (!enabled || !Array.isArray(messages)) {
      return { messages, changed: false };
    }
    let anyChanged = false;
    const next = messages.map((msg) => {
      if (!msg || typeof msg !== 'object') return msg;
      const res = redactContentValue(msg);
      if (res.changed) anyChanged = true;
      return res.value;
    });
    return { messages: anyChanged ? next : messages, changed: anyChanged };
  };

  const redactModelRequest = (request) => {
    if (!enabled || !request || typeof request !== 'object') {
      return { request, redactionCount: 0, categories: [] };
    }
    const beforeTotal = totalReplacements;
    const sysRes = typeof request.system === 'string' ? redactText(request.system) : { text: request.system, redactionCount: 0 };
    const msgRes = redactMessages(request.messages);
    const changed = sysRes.redactionCount > 0 || msgRes.changed;
    return {
      request: changed
        ? {
            ...request,
            ...(typeof request.system === 'string' ? { system: sysRes.text } : {}),
            ...(Array.isArray(request.messages) ? { messages: msgRes.messages } : {})
          }
        : request,
      redactionCount: totalReplacements - beforeTotal,
      categories: [...categoriesSeen]
    };
  };

  const restoreText = (input) => {
    if (typeof input !== 'string' || tokenToSecret.size === 0) return input;
    return input.replace(/<DDA_SECRET_[A-Z]+_\d+>/gu, (token) => tokenToSecret.get(token) ?? token);
  };

  const clear = () => {
    secretToToken.clear();
    tokenToSecret.clear();
    counters.clear();
    categoriesSeen.clear();
    totalReplacements = 0;
  };

  const stats = () => ({
    uniqueSecrets: secretToToken.size,
    totalReplacements,
    categories: [...categoriesSeen]
  });

  return {
    redactText,
    redactMessages,
    redactModelRequest,
    restoreText,
    clear,
    stats
  };
}

export function redactPromptRequest(request, { enabled = process.env.DDA_PROMPT_REDACT !== 'off' } = {}) {
  if (!enabled) {
    return { request, redactionCount: 0, categories: [] };
  }
  const redactor = createPromptSecretRedactor({ enabled: true });
  return redactor.redactModelRequest(request);
}
