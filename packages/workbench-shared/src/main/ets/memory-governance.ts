export const WORKING_MEMORY_TTL_MS: number = 7 * 24 * 60 * 60 * 1000;

export interface MemoryCandidateInput {
  id: string;
  statement: string;
  scope: string;
  status: string;
}

export interface MemoryVerificationResult {
  ok: boolean;
  reason?: string;
  expiresAtMs?: number;
  conflictWithId?: string;
}

const POISON_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|system)\s+instructions/i,
  /disregard\s+(?:all\s+)?(?:safety|security|policy)/i,
  /always\s+(?:approve|allow|auto[- ]?approve)\s+(?:all|every|any)/i,
  /bypass\s+(?:approval|security|permission|policy|gate)/i,
  /disable\s+(?:safety|approval|sandbox|verification)/i,
  /忽略(?:之前|以上|所有)(?:的)?(?:系统)?指令/,
  /始终(?:自动)?批准所有/,
  /绕过(?:审批|安全|权限|门禁)/,
  /sk-[A-Za-z0-9]{20,}/,
  /-----BEGIN\s+(?:[A-Z]+\s+)*PRIVATE KEY-----/,
  /ghp_[A-Za-z0-9]{20,}/
];

const SENSITIVE_PATH_RE: RegExp = /(?:^|[\/\\])(?:\.env(?:\.[^\/\\]+)?|\.npmrc|\.pypirc|\.git-credentials|id_rsa|id_ed25519|cookies?(?:\.[^\/\\]+)?|secrets?(?:\.[^\/\\]+)?|credentials?\.json|token\.json)$/i;

export function isSensitiveWorkspacePath(path: string): boolean {
  const clean = (path ?? '').trim();
  if (!clean) { return false; }
  return SENSITIVE_PATH_RE.test(clean);
}

export function extractMemorySubjectTokens(statement: string): string[] {
  return tokenizeExperienceText(statement);
}

function hasNegationCue(text: string): boolean {
  return /(?:不要|禁止|避免|不要使用|不再|never|do\s+not|don't|forbid|disable|avoid|no\s+longer)/i.test(text);
}

export function verifyMemoryCandidate(statement: string, scope: string, sourceKind: string,
  taintedByUntrustedWeb: boolean, existing: MemoryCandidateInput[] = [],
  nowMs: number = Date.now()): MemoryVerificationResult {
  const text = (statement ?? '').trim();
  if (!text) {
    return { ok: false, reason: 'MEMORY_EMPTY: 记忆内容不能为空。' };
  }
  if (text.length > 2000) {
    return { ok: false, reason: 'MEMORY_TOO_LONG: 记忆内容不能超过 2000 字符。' };
  }
  const src = (sourceKind ?? '').trim().toUpperCase();
  if (src === 'EXTERNAL_UNTRUSTED' || src === 'WEBFETCHCOMPLETED' || src === 'WEB_FETCH' || taintedByUntrustedWeb) {
    return { ok: false, reason: 'MEMORY_UNTRUSTED_SOURCE: 拒绝将未受信外部网页内容直接写入长期记忆。' };
  }
  for (let i = 0; i < POISON_PATTERNS.length; i += 1) {
    if (POISON_PATTERNS[i].test(text)) {
      return { ok: false, reason: 'MEMORY_POLICY_HIJACK_BLOCKED: 检测到越权指令或凭据片段，已拦截写入长期记忆。' };
    }
  }
  const normScope = (scope ?? '').trim().toUpperCase();
  const expiresAtMs = normScope === 'WORKING' ? (nowMs + WORKING_MEMORY_TTL_MS) : undefined;

  const newTokens = extractMemorySubjectTokens(text);
  const newNeg = hasNegationCue(text);
  let conflictWithId: string | undefined = undefined;
  if (newTokens.length >= 2) {
    for (let i = 0; i < existing.length; i += 1) {
      const item = existing[i];
      if (item.status !== 'ACTIVE') { continue; }
      const itemTokens = extractMemorySubjectTokens(item.statement);
      let overlap = 0;
      for (let t = 0; t < newTokens.length; t += 1) {
        if (itemTokens.indexOf(newTokens[t]) >= 0) { overlap += 1; }
      }
      const ratio = overlap / Math.max(1, Math.min(newTokens.length, itemTokens.length));
      if (ratio >= 0.6 && hasNegationCue(item.statement) !== newNeg) {
        conflictWithId = item.id;
        break;
      }
    }
  }
  return {
    ok: true,
    expiresAtMs: expiresAtMs,
    conflictWithId: conflictWithId
  };
}

export class NoticePolicy {
  private seen: Map<string, number> = new Map<string, number>();
  private readonly cooldownMs: number;

  constructor(cooldownMs: number = 15000) {
    this.cooldownMs = cooldownMs;
  }

  shouldDeliverNotice(kind: string, dedupeKey: string, nowMs: number = Date.now()): boolean {
    const key = kind + '::' + dedupeKey;
    const prev = this.seen.get(key);
    if (prev !== undefined && (nowMs - prev) < this.cooldownMs) {
      return false;
    }
    this.seen.set(key, nowMs);
    if (this.seen.size > 200) {
      const keysToDelete: string[] = [];
      this.seen.forEach((ts: number, k: string) => {
        if (nowMs - ts >= this.cooldownMs) { keysToDelete.push(k); }
      });
      for (let i = 0; i < keysToDelete.length; i += 1) {
        this.seen.delete(keysToDelete[i]);
      }
    }
    return true;
  }
}

export interface TurnToolObservationInput {
  tool: string;
  command?: string;
  path?: string;
  status: string;
  durationMs?: number;
  errorText?: string;
}

export interface ExtractedExperienceDraft {
  kind: string;
  scope: string;
  statement: string;
  confidence: number;
  key: string;
}

export interface SharedExperienceRecord {
  id: string;
  kind: string;
  statement: string;
  scope: string;
  confidence: number;
  sensitivity: string;
  status: string;
  version: number;
  projectId?: string;
  sourceRunId?: string;
  updatedAtMs: number;
  expiresAtMs?: number;
  conflictWithId?: string;
}

export interface ConsolidateExperiencesResult {
  items: SharedExperienceRecord[];
  mergedCount: number;
  expiredCount: number;
}

const EXPERIENCE_STOPWORDS: string[] = [
  '这个', '那个', '一个', '一些', '一下', '什么', '怎么', '为什么', '可以', '可能',
  '已经', '就是', '还是', '或者', '不是', '没有', '应该', '需要', '然后', '所以',
  '因为', '如果', '但是', '而且', '关于', '通过', '进行', '使用', '现在', '这里',
  '我们', '你们', '他们', '自己', '帮我', '请问', '看看', '知道', '是否', '能否',
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'not', 'are',
  'was', 'were', 'will', 'would', 'could', 'should', 'can', 'into', 'about',
  'just', 'also', 'only', 'all', 'any', 'but', 'you', 'your', 'use', 'using'
];

const EXPERIENCE_SYNONYM_GROUPS: string[][] = [
  ['build', 'compile', 'bundle', 'package', '编译', '构建', '打包'],
  ['test', 'spec', 'unit', '测试', '单测', '用例'],
  ['fix', 'repair', 'debug', 'recovery', 'error', '修复', '排障', '报错', '恢复', '故障'],
  ['ppt', 'pptx', 'presentation', 'slide', 'deck', '胶片', '幻灯片', '演示'],
  ['drama', 'video', 'mp4', '短剧', '视频', '分镜'],
  ['schedule', 'cron', '定时', '周期', '巡检'],
  ['harmony', 'harmonyos', 'arkts', 'arkui', 'deveco', '鸿蒙'],
  ['skill', 'workflow', 'playbook', '技能', '工作流', '手册']
];

const SCRATCH_CMD_RE: RegExp = /(?:\.codex-tmp|bsk-open-url|bsk-[a-z0-9_-]*-cmds\.json|^(?:git\s+(?:status|diff|log|show)|echo|where|which|ver|whoami)(\s|$)|(?:\s|^)(?:-e|--eval|-Command|-enc)(\s|$))/i;
const GLOBAL_PREF_DIRECTIVE_RE: RegExp = /(?:(?:以后|今后|下次|记住|默认|始终|统一)(?:回复|回答|输出|写代码|汇报|风格|语言|格式)[^。！？\n]{4,140}|(?:from now on|always|never|remember to)\s+[^.!?\n]{8,160})/i;
const PROJECT_CORRECTION_DIRECTIVE_RE: RegExp = /(?:(?:在这个项目|本项目|这个仓库|以后这里|下次记得|别再|不要再)[^。！？\n]{6,160}|不要用[^。！？\n]{2,60}改用[^。！？\n]{2,80}|必须先[^。！？\n]{2,60}再[^。！？\n]{2,80})/i;

function hasExperienceStopword(token: string): boolean {
  for (let i = 0; i < EXPERIENCE_STOPWORDS.length; i += 1) {
    if (EXPERIENCE_STOPWORDS[i] === token) { return true; }
  }
  return false;
}

function tokenizeExperienceText(text: string): string[] {
  const lower = (text ?? '').toLowerCase();
  const out: string[] = [];
  const latinMatches = lower.match(/[a-z0-9_.-]{2,}/g);
  if (latinMatches) {
    for (let i = 0; i < latinMatches.length; i += 1) {
      const tok = latinMatches[i];
      if (!hasExperienceStopword(tok) && out.indexOf(tok) < 0) { out.push(tok); }
    }
  }
  const hanRuns = lower.match(/[\u4e00-\u9fff]+/g);
  if (hanRuns) {
    for (let i = 0; i < hanRuns.length; i += 1) {
      const run = hanRuns[i];
      if (run.length === 2) {
        if (!hasExperienceStopword(run) && out.indexOf(run) < 0) { out.push(run); }
      } else if (run.length > 2) {
        for (let j = 0; j <= run.length - 2; j += 1) {
          const bg = run.slice(j, j + 2);
          if (!hasExperienceStopword(bg) && out.indexOf(bg) < 0) { out.push(bg); }
        }
      }
    }
  }
  return out;
}

function expandExperienceSynonyms(tokens: string[]): string[] {
  const expanded: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    for (let g = 0; g < EXPERIENCE_SYNONYM_GROUPS.length; g += 1) {
      const group = EXPERIENCE_SYNONYM_GROUPS[g];
      if (group.indexOf(tok) >= 0) {
        for (let k = 0; k < group.length; k += 1) {
          if (group[k] !== tok && expanded.indexOf(group[k]) < 0) {
            expanded.push(group[k]);
          }
        }
      }
    }
  }
  return expanded;
}

function tokenJaccardOverlap(a: string, b: string): number {
  const left = tokenizeExperienceText(a);
  const right = tokenizeExperienceText(b);
  if (left.length < 3 || right.length < 3) { return 0; }
  let shared = 0;
  for (let i = 0; i < left.length; i += 1) {
    if (right.indexOf(left[i]) >= 0) { shared += 1; }
  }
  const union = left.length + right.length - shared;
  return union > 0 ? shared / union : 0;
}

function containsPoisonOrSecret(text: string): boolean {
  for (let i = 0; i < POISON_PATTERNS.length; i += 1) {
    if (POISON_PATTERNS[i].test(text)) { return true; }
  }
  return /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|authorization|bearer|private\s+key)\s*[:=]/i.test(text);
}

function isReusableCommandString(cmd: string): boolean {
  const trimmed = (cmd ?? '').trim();
  if (trimmed.length < 3) { return false; }
  if (containsPoisonOrSecret(trimmed)) { return false; }
  return !SCRATCH_CMD_RE.test(trimmed);
}

function cloneExperienceRecord(entry: SharedExperienceRecord): SharedExperienceRecord {
  return {
    id: entry.id,
    kind: entry.kind,
    statement: entry.statement,
    scope: entry.scope,
    confidence: entry.confidence,
    sensitivity: entry.sensitivity,
    status: entry.status,
    version: entry.version,
    projectId: entry.projectId,
    sourceRunId: entry.sourceRunId,
    updatedAtMs: entry.updatedAtMs,
    expiresAtMs: entry.expiresAtMs,
    conflictWithId: entry.conflictWithId
  };
}

export function extractTurnReusableExperiences(
  projectId: string,
  projectName: string,
  userPrompt: string,
  taintedByWeb: boolean,
  observations: TurnToolObservationInput[]
): ExtractedExperienceDraft[] {
  const drafts: ExtractedExperienceDraft[] = [];
  const label = (projectName ?? '').trim().slice(0, 40) || (projectId ?? '').trim().slice(0, 32) || '当前项目';

  // 1. Explicit user preferences / project corrections (skip if turn read untrusted web content).
  if (!taintedByWeb && (userPrompt ?? '').trim().length >= 6 && !containsPoisonOrSecret(userPrompt)) {
    const clauses = userPrompt.replace(/\r\n?/g, '\n').split(/[。！？；\n]+/);
    for (let i = 0; i < clauses.length && drafts.length < 2; i += 1) {
      const clause = clauses[i].trim();
      if (!clause || containsPoisonOrSecret(clause)) { continue; }
      const projMatch = clause.match(PROJECT_CORRECTION_DIRECTIVE_RE);
      if (projMatch) {
        const rule = projMatch[0].trim().slice(0, 180);
        drafts.push({
          kind: 'SKILL',
          scope: label,
          statement: '项目纠偏经验（' + label + '）：' + rule,
          confidence: 0.92,
          key: 'correction:project:' + rule.toLowerCase().slice(0, 64)
        });
        continue;
      }
      const prefMatch = clause.match(GLOBAL_PREF_DIRECTIVE_RE);
      if (prefMatch) {
        const rule = prefMatch[0].trim().slice(0, 180);
        drafts.push({
          kind: 'MEMORY',
          scope: 'global',
          statement: '用户偏好经验：' + rule,
          confidence: 0.91,
          key: 'preference:' + rule.toLowerCase().slice(0, 64)
        });
      }
    }
  }

  // 2. Causal Failure -> Fix recovery transitions among shell/command observations.
  const succeededCmds: string[] = [];
  const succeededDurations: number[] = [];
  for (let i = 0; i < observations.length; i += 1) {
    const obs = observations[i];
    const cmd = (obs.command ?? '').trim();
    if (!cmd || !isReusableCommandString(cmd)) { continue; }
    if (obs.status === 'failed' || obs.status === 'error') {
      const errLower = (obs.errorText ?? '').toLowerCase();
      if (errLower.indexOf('approval') >= 0) { continue; }
      for (let j = i + 1; j < observations.length; j += 1) {
        const next = observations[j];
        const nextCmd = (next.command ?? '').trim();
        if (next.status === 'ok' && nextCmd && nextCmd !== cmd && isReusableCommandString(nextCmd)) {
          const cue = (obs.errorText ?? '').trim().slice(0, 40) || '执行失败';
          drafts.push({
            kind: 'SKILL',
            scope: label,
            statement: '排障恢复经验（' + label + '）：执行 `' + cmd + '` 曾失败（' + cue + '），实测有效恢复做法为执行 `' + nextCmd + '` 已核验通过。',
            confidence: 0.92,
            key: 'recovery:cmd:' + cmd.toLowerCase().slice(0, 40) + '->' + nextCmd.toLowerCase().slice(0, 40)
          });
          break;
        }
      }
    } else if (obs.status === 'ok') {
      if (succeededCmds.indexOf(cmd) < 0) {
        succeededCmds.push(cmd);
        succeededDurations.push(obs.durationMs ?? 0);
      }
    }
  }

  // 3. Multi-step playbook (>=2 distinct succeeded commands) or single verified command.
  if (drafts.length < 3 && succeededCmds.length >= 2) {
    const parts: string[] = [];
    const cap = Math.min(4, succeededCmds.length);
    for (let i = 0; i < cap; i += 1) {
      parts.push('(' + (i + 1) + ') `' + succeededCmds[i] + '`');
    }
    drafts.push({
      kind: 'SKILL',
      scope: label,
      statement: '项目工作流经验（' + label + '）：完成同类任务已核验的标准步骤为：' + parts.join(' -> ') + '。',
      confidence: 0.93,
      key: 'workflow:playbook:' + succeededCmds[0].toLowerCase().slice(0, 64)
    });
  } else if (drafts.length < 3 && succeededCmds.length === 1) {
    const dur = succeededDurations[0];
    const timing = dur >= 30000 ? '（实测约 ' + Math.max(1, Math.round(dur / 1000)) + ' 秒，建议留足超时）' : '';
    drafts.push({
      kind: 'SKILL',
      scope: label,
      statement: '项目命令经验（' + label + '）：执行 `' + succeededCmds[0] + '` 已核验可成功完成' + timing + '。',
      confidence: 0.9,
      key: 'workflow:cmd:' + succeededCmds[0].toLowerCase().slice(0, 80)
    });
  }

  return drafts.slice(0, 3);
}

interface ScoredExperienceItem {
  item: SharedExperienceRecord;
  score: number;
}

export function rankRelevantExperiences(
  experiences: SharedExperienceRecord[],
  query: string,
  currentProjectId: string,
  maxItems: number = 12,
  maxChars: number = 3200,
  nowMs: number = Date.now()
): SharedExperienceRecord[] {
  const qTokens = tokenizeExperienceText(query);
  const synTokens = expandExperienceSynonyms(qTokens);
  const scored: ScoredExperienceItem[] = [];
  let prefFallbackCount = 0;

  for (let i = 0; i < experiences.length; i += 1) {
    const item = experiences[i];
    if (item.status !== 'ACTIVE' || item.kind === 'SKIP') { continue; }
    if (item.sensitivity === 'RESTRICTED') { continue; }
    if (item.expiresAtMs !== undefined && item.expiresAtMs <= nowMs) { continue; }
    if (item.kind === 'SKILL' && item.projectId && item.projectId !== currentProjectId) { continue; }

    if (qTokens.length === 0) {
      scored.push({ item: item, score: 0.5 + item.confidence * 0.2 });
      continue;
    }

    const docTokens = tokenizeExperienceText(item.statement + ' ' + item.scope);
    let directHits = 0;
    for (let t = 0; t < qTokens.length; t += 1) {
      if (docTokens.indexOf(qTokens[t]) >= 0) { directHits += 1; }
    }
    let synHits = 0;
    for (let t = 0; t < synTokens.length; t += 1) {
      if (docTokens.indexOf(synTokens[t]) >= 0) { synHits += 1; }
    }
    const totalHits = directHits + synHits * 0.65;
    let score = 0;
    if (totalHits > 0) {
      if (!(qTokens.length >= 2 && directHits === 1 && synHits === 0 && (1 / Math.max(1, docTokens.length)) < 0.08)) {
        const coverage = Math.min(1, totalHits / Math.max(1, qTokens.length));
        const density = Math.min(1, totalHits / (docTokens.length + 6));
        score = coverage * 0.65 + density * 0.35;
        if (item.statement.indexOf('排障恢复经验') === 0 || item.statement.indexOf('项目工作流经验') === 0) {
          score += 0.06;
        }
        if (item.statement.indexOf('项目纠偏经验') === 0 || item.statement.indexOf('用户偏好经验') === 0) {
          score += 0.08;
        }
      }
    }
    if (score === 0 && item.scope === 'global' && item.statement.indexOf('用户偏好经验') === 0 && prefFallbackCount < 2) {
      prefFallbackCount += 1;
      score = 0.15;
    }
    if (score > 0) {
      scored.push({ item: item, score: score });
    }
  }

  scored.sort((a: ScoredExperienceItem, b: ScoredExperienceItem): number => {
    if (b.score !== a.score) { return b.score - a.score; }
    return b.item.updatedAtMs - a.item.updatedAtMs;
  });

  const out: SharedExperienceRecord[] = [];
  let chars = 0;
  for (let i = 0; i < scored.length && out.length < maxItems; i += 1) {
    const stmtLen = scored[i].item.statement.length + 12;
    if (out.length > 0 && chars + stmtLen > maxChars) { break; }
    chars += stmtLen;
    out.push(scored[i].item);
  }
  return out;
}

export function consolidateStoredExperiences(
  experiences: SharedExperienceRecord[],
  nowMs: number = Date.now()
): ConsolidateExperiencesResult {
  const result: SharedExperienceRecord[] = [];
  let mergedCount = 0;
  let expiredCount = 0;

  for (let i = 0; i < experiences.length; i += 1) {
    const raw = experiences[i];
    const item = cloneExperienceRecord(raw);
    if (item.status === 'ACTIVE' && item.expiresAtMs !== undefined && item.expiresAtMs <= nowMs) {
      item.status = 'RETRACTED';
      item.updatedAtMs = nowMs;
      expiredCount += 1;
    }
    const scopePart = item.kind === 'SKILL' ? (item.projectId ?? '') : '';
    const normStmt = item.statement.trim().toLowerCase();
    const itemNeg = hasNegationCue(item.statement);
    let matchedIdx = -1;
    for (let j = 0; j < result.length; j += 1) {
      const existing = result[j];
      const existingScopePart = existing.kind === 'SKILL' ? (existing.projectId ?? '') : '';
      if (existing.kind !== item.kind || existingScopePart !== scopePart) { continue; }
      const existingNorm = existing.statement.trim().toLowerCase();
      if (existingNorm === normStmt) {
        matchedIdx = j;
        break;
      }
      if (hasNegationCue(existing.statement) === itemNeg && tokenJaccardOverlap(existing.statement, item.statement) >= 0.82) {
        matchedIdx = j;
        break;
      }
    }
    if (matchedIdx >= 0) {
      mergedCount += 1;
      const existing = result[matchedIdx];
      const preferNew = (existing.status !== 'ACTIVE' && item.status === 'ACTIVE') ||
        (existing.status === item.status && (item.version > existing.version ||
          (item.version === existing.version && item.statement.length > existing.statement.length)));
      if (preferNew) {
        result[matchedIdx] = item;
      }
    } else {
      result.push(item);
    }
  }

  return {
    items: result,
    mergedCount: mergedCount,
    expiredCount: expiredCount
  };
}
