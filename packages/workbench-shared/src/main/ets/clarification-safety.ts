export interface SharedClarificationOption {
  optionId: string;
  label: string;
}

const COMMIT_OR_SHARE_CONTEXT: RegExp = /(?:提交|推送|入库|暂存|上传|发布|公开|\b(?:commit|push|stage|upload|publish|share)\b)/i;
const SENSITIVE_OPTION_TERM: RegExp = /(?:(?:^|[^A-Za-z0-9_])(?:\.env(?:\.[A-Za-z0-9._-]+)?|id_rsa|id_ed25519|cookies?(?:\.[A-Za-z0-9._-]+)?|secrets?|credentials?|passwords?|api[\s_-]?keys?|access[\s_-]?tokens?|private[\s_-]?keys?)(?:$|[^A-Za-z0-9_])|\.(?:pem|key|p12|pfx|jks)\b|密钥|私钥|凭据|凭证|口令|密码|令牌)/gi;
const EXCLUSION_BEFORE_SENSITIVE: RegExp = /(?:排除|忽略|剔除|去掉|移除|删除|清理|跳过|不包含|不含|不提交|不推送|不入库|不加入|不添加|不暂存|勿提交|不要提交|别提交|\b(?:exclud(?:e|ed|ing)|ignor(?:e|ed|ing)|omit(?:ted|ting)?|without|skip(?:ped|ping)?|remov(?:e|ed|ing)|delet(?:e|ed|ing)|drop(?:ped|ping)?|redact(?:ed|ing)?|scrub(?:bed|bing)?|do\s+not\s+(?:commit|push|stage|include)|don't\s+(?:commit|push|stage|include)|never\s+(?:commit|push|stage|include)|not\s+(?:commit|push|stage|include)|no)\b)/i;
const OPTION_CLAUSE_SPLIT: RegExp = /[，,；;。\n()（）]+|\.\s+|\s*(?:但(?:是)?|不过|却|\bbut\b|\byet\b)\s*/i;

export function isUnsafeClarificationOption(label: string, question: string = ''): boolean {
  const trimmed = label.trim();
  if (!trimmed) { return false; }
  if (!COMMIT_OR_SHARE_CONTEXT.test(question) && !COMMIT_OR_SHARE_CONTEXT.test(trimmed)) { return false; }
  const clauses = trimmed.split(OPTION_CLAUSE_SPLIT)
    .map((part: string): string => part.trim())
    .filter((part: string): boolean => part.length > 0);
  for (const clause of clauses) {
    SENSITIVE_OPTION_TERM.lastIndex = 0;
    let match = SENSITIVE_OPTION_TERM.exec(clause);
    while (match !== null) {
      const prefix = clause.slice(0, match.index);
      if (!EXCLUSION_BEFORE_SENSITIVE.test(prefix)) {
        return true;
      }
      match = SENSITIVE_OPTION_TERM.exec(clause);
    }
  }
  return false;
}

export function sanitizeClarificationOptions(rawOptions: string[], question: string): SharedClarificationOption[] {
  const result: SharedClarificationOption[] = [];
  const seen = new Set<string>();
  for (const item of rawOptions) {
    if (result.length >= 4) { break; }
    const label = item.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    const key = label.toLowerCase();
    if (!label || seen.has(key)) { continue; }
    if (isUnsafeClarificationOption(label, question)) { continue; }
    seen.add(key);
    result.push({ optionId: 'option-' + (result.length + 1), label: label });
  }
  return result;
}
