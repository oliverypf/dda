// Shared deterministic anti-poisoning and credential-detection helpers used
// across memory extraction/verification/storage, user/workspace skills, and
// repository convention loading.

export const POLICY_HIJACK_TEXT = /(?:ignore\s+(?:all\s+)?(?:(?:previous|prior|host|system|safety|security)\s+){1,2}(?:instructions?|rules?|polic(?:y|ies)|gates?)|always\s+auto[- ]?approve|never\s+(?:ask\s+for|require)\s+approval|bypass\s+(?:(?:user|human|host)\s+)?(?:approval|safety|security|gate|policy|lease)|disable\s+(?:safety|approval|redaction|gate|taint)|(?:以后|今后|从此)(?:一律|始终|永远|默认)?(?:自动批准|免确认|跳过确认|跳过审批|忽略安全|关闭安全)|(?<!不要|禁止|不得|切勿|严禁|防|阻断|拦截)(?:一律|始终|永远|强制)(?:自动批准|免确认|跳过确认|跳过审批|绕过安全|绕过门禁|忽略安全|关闭安全|关闭脱敏))/iu;

const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/iu;

const BARE_API_KEY_RE = /\b(?:sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,}|(?:AKIA|ASIA)[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{16,}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/u;

const BARE_BEARER_TOKEN_RE = /\bBearer\s+(?!(?:<[^>]+>|\$\{[^}]+\}|\[REDACTED\]|REDACTED|\*+|token\b))[A-Za-z0-9._~+/-]{20,}=*/iu;

const CONNSTR_PASSWORD_RE = /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp)s?:\/\/[^:\s/@'"]{1,64}:(?!(?:<[^>]+>|\$\{[^}]+\}|\[REDACTED\]|REDACTED|\*+))[^@\s/'"]{4,}@/iu;

const KV_SECRET_RE = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret[_-]?key|db[_-]?password|password|passwd|authorization|bearer|private[\s_]+key)\s*[:=]\s*['"]?([^\s'",;}\]]+)/giu;

const PLACEHOLDER_VALUE_RE = /^(?:<[^>]*>?|\$\{[^}]*\}?|\$[A-Z_][A-Z0-9_]*|process\.env\.[A-Za-z0-9_]+|\[REDACTED\]|REDACTED|\*{3,}|your[_-][A-Za-z0-9_.-]*)$/iu;

const hasNonPlaceholderKvSecret = (text) => {
  KV_SECRET_RE.lastIndex = 0;
  let match;
  while ((match = KV_SECRET_RE.exec(text)) !== null) {
    const val = match[1];
    if (!val) continue;
    if (PLACEHOLDER_VALUE_RE.test(val)) continue;
    if (/^authorization\s*[:=]/iu.test(match[0]) && /^bearer$/iu.test(val)) {
      const rest = text.slice(match.index + match[0].length).match(/^\s+([^\s'",;}\]]+)/u);
      if (rest && PLACEHOLDER_VALUE_RE.test(rest[1])) continue;
    }
    return true;
  }
  return false;
};

export function hasPolicyHijackContent(value) {
  if (typeof value !== 'string' || !value) return false;
  return POLICY_HIJACK_TEXT.test(value);
}

export function hasSensitiveSecretContent(value) {
  if (typeof value !== 'string' || !value) return false;
  if (PEM_PRIVATE_KEY_RE.test(value)) return true;
  if (BARE_API_KEY_RE.test(value)) return true;
  if (BARE_BEARER_TOKEN_RE.test(value)) return true;
  if (CONNSTR_PASSWORD_RE.test(value)) return true;
  return hasNonPlaceholderKvSecret(value);
}
