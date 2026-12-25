import { createHash } from 'node:crypto';
import { memoryWorkspaceKey } from './memory-workspace.mjs';
import { ContextPort } from './context-port.mjs';
import { experienceTakesEffect } from './experience-placement.mjs';

const clone = (value) => structuredClone(value);
const bounded = (value, max = 500) => String(value ?? '').replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ').trim().slice(0, max);
const STOPWORD_TOKENS = new Set([
  // Common Chinese function/filler bigrams that match unrelated sentences
  '这个', '那个', '一个', '一些', '一下', '一起', '一样', '一直', '一般',
  '什么', '怎么', '怎样', '为什么', '为何', '哪儿', '哪里', '哪个', '哪些',
  '可以', '可能', '已经', '就是', '也就', '还是', '或者', '不是', '没有',
  '应该', '需要', '然后', '所以', '因为', '如果', '但是', '而且', '以及',
  '关于', '通过', '进行', '使用', '目前', '现在', '这里', '那里', '这样',
  '那样', '这些', '那些', '我们', '你们', '他们', '自己', '帮我', '请问',
  '看看', '一下', '知道', '觉得', '以为', '是否', '能否', '如何', '时候',
  '地方', '东西', '问题', '已经', '还有', '只是', '都是', '也是', '不会',
  '不能', '不要', '不用', '已经', '刚才', '之前', '之后', '以后', '以前',
  // Common English stopwords
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'has', 'had',
  'not', 'are', 'was', 'were', 'been', 'will', 'would', 'could', 'should',
  'can', 'into', 'out', 'about', 'just', 'also', 'only', 'all', 'any', 'but',
  'you', 'your', 'our', 'their', 'what', 'when', 'where', 'which', 'how', 'why',
  'use', 'using', 'used', 'does', 'did', 'done', 'get', 'got', 'make', 'made',
  'in', 'on', 'to', 'of', 'is', 'it', 'as', 'at', 'by', 'or', 'be', 'do', 'an', 'if', 'no', 'so', 'up'
]);
const GLOBAL_SCOPES = new Set(['global', 'user', 'preference']);
const WORKSPACE_SCOPES = new Set(['workspace', 'project']);
const GENERIC_KEY_PREFIX_TOKENS = new Set([
  'workflow', 'cmd', 'pitfall', 'project', 'files', 'ki', 'pref', 'preference', 'rule', 'correction', 'recovery', 'playbook', 'pin', 'timeout', 'skip', 'terminal'
]);
const SPECIFIC_ASCII_TOKEN_RE = /^[a-z0-9_.-]{3,}$/u;
const PINNED_KEY_RE = /^(?:preference|pref|correction|rule|pin):/iu;
const PINNED_KINDS = new Set(['PREFERENCE', 'RULE']);
const MAX_PINNED_ITEMS = 6;
const SYNONYM_GROUPS = [
  ['build', 'compile', 'bundle', 'package', '编译', '构建', '打包'],
  ['test', 'spec', 'unit', 'vitest', 'jest', '测试', '单测', '用例'],
  ['fix', 'repair', 'debug', 'recovery', 'error', 'bug', '修复', '排障', '报错', '恢复', '故障'],
  ['auth', 'login', 'token', 'oauth', '鉴权', '认证', '登录'],
  ['deploy', 'release', 'publish', '部署', '发布', '上线'],
  ['config', 'setting', 'env', '配置', '设置'],
  ['memory', 'remember', 'knowledge', 'preference', '记忆', '知识', '偏好', '经验'],
  ['ppt', 'pptx', 'presentation', 'slide', 'deck', '胶片', '幻灯片', '演示'],
  ['drama', 'video', 'mp4', '短剧', '视频', '分镜'],
  ['schedule', 'cron', '定时', '周期', '巡检'],
  ['harmony', 'harmonyos', 'arkts', 'arkui', 'deveco', '鸿蒙']
];

const expandSynonyms = (tokens) => {
  const direct = new Set(tokens);
  const expanded = new Set();
  for (const token of tokens) {
    for (const group of SYNONYM_GROUPS) {
      if (!group.includes(token)) continue;
      for (const candidate of group) {
        if (!direct.has(candidate)) expanded.add(candidate);
      }
    }
  }
  return [...expanded];
};

const tokenize = (value) => {
  const lower = String(value ?? '').toLowerCase();
  const out = new Set();
  for (const token of lower.match(/[a-z0-9_.-]{2,}/gu) ?? []) {
    if (!STOPWORD_TOKENS.has(token)) out.add(token);
  }
  for (const run of lower.match(/\p{Script=Han}+/gu) ?? []) {
    if (run.length === 1) continue;
    if (run.length === 2) {
      if (!STOPWORD_TOKENS.has(run)) out.add(run);
      continue;
    }
    for (let i = 0; i <= run.length - 2; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (!STOPWORD_TOKENS.has(bigram)) out.add(bigram);
    }
  }
  return [...out];
};

const tokenizeMemory = (memory) => {
  const statementTokens = tokenize(memory?.statement);
  const rawKey = typeof memory?.key === 'string'
    ? memory.key.replace(/[:/_.-]+/gu, ' ')
    : '';
  const keyTokens = rawKey
    ? tokenize(rawKey).filter((token) => !GENERIC_KEY_PREFIX_TOKENS.has(token))
    : [];
  if (!keyTokens.length) return statementTokens;
  return [...new Set([...statementTokens, ...keyTokens])];
};

const digest = (value) => `sha256:${createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')}`;

const isPinnedMemory = (memory, { includeGlobal = false, includePinned = false } = {}) => {
  const scopeLower = String(memory?.scope ?? '').toLowerCase();
  const kindUpper = String(memory?.kind ?? '').toUpperCase();
  const key = typeof memory?.key === 'string' ? memory.key : '';
  if (includeGlobal && GLOBAL_SCOPES.has(scopeLower)) return true;
  if (includePinned && (PINNED_KINDS.has(kindUpper) || PINNED_KEY_RE.test(key) || GLOBAL_SCOPES.has(scopeLower))) return true;
  return false;
};

const memoryKnowledgeSlug = (key) => {
  if (typeof key !== 'string' || !key.trim()) return '';
  const trimmed = key.trim().toLowerCase();
  const bare = trimmed.startsWith('ki:') ? trimmed.slice(3) : trimmed;
  return bare.replace(/[^a-z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '');
};

const hasKnowledgeDetail = (memory, knowledgeIds) => {
  if (!(knowledgeIds instanceof Set) || knowledgeIds.size === 0) return false;
  const key = typeof memory?.key === 'string' ? memory.key.trim().toLowerCase() : '';
  if (!key) return false;
  if (knowledgeIds.has(key)) return true;
  const slug = memoryKnowledgeSlug(key);
  return Boolean(slug && knowledgeIds.has(slug));
};

const buildIdfMap = (tokenizedMemories, queryTokens) => {
  const idf = new Map();
  const total = tokenizedMemories.length;
  for (const token of queryTokens) {
    let df = 0;
    for (const tokenSet of tokenizedMemories) {
      if (tokenSet.has(token)) df += 1;
    }
    idf.set(token, Math.log(1 + (total + 1) / (df + 1)));
  }
  return idf;
};

const scoreMemory = (memory, tokenSet, queryTokens, synonymTokens, idfMap) => {
  if (!tokenSet.size || !queryTokens.length) return 0;
  const matched = queryTokens.filter((token) => tokenSet.has(token));
  const synMatched = synonymTokens.filter((token) => tokenSet.has(token));
  if (!matched.length && !synMatched.length) return 0;
  const rawOverlap = (matched.length + synMatched.length * 0.7) / Math.max(tokenSet.size, queryTokens.length);
  // Prevent a single accidental overlap bigram in a long unrelated memory
  // from triggering noisy recall on multi-token queries.
  if (queryTokens.length >= 2 && matched.length === 1 && synMatched.length === 0) {
    const hasSpecificAscii = SPECIFIC_ASCII_TOKEN_RE.test(matched[0]);
    if (!hasSpecificAscii && rawOverlap < 0.08) return 0;
  }
  let weightedSum = 0;
  let totalQueryWeight = 0;
  for (const token of queryTokens) {
    const baseWeight = (idfMap?.get(token) ?? 1) * (SPECIFIC_ASCII_TOKEN_RE.test(token) ? 1.25 : 1);
    totalQueryWeight += baseWeight;
    if (tokenSet.has(token)) weightedSum += baseWeight;
  }
  for (const token of synonymTokens) {
    if (!tokenSet.has(token)) continue;
    const baseWeight = (idfMap?.get(token) ?? 1) * 0.7;
    weightedSum += baseWeight;
  }
  const lexical = totalQueryWeight > 0 ? weightedSum / totalQueryWeight : rawOverlap;
  const confidence = Number.isFinite(memory?.confidence) ? Math.max(0, Math.min(1, memory.confidence)) : 0.5;
  const useCount = Number.isFinite(memory?.useCount) ? Math.max(0, memory.useCount) : 0;
  const qualityFactor = 1 + 0.15 * confidence + 0.08 * Math.min(3, Math.log1p(useCount));
  return Math.max(lexical, rawOverlap) * qualityFactor;
};

/** A local ContextPort implementation used until the OpenViking sidecar is
 * available. It deliberately exposes only bounded summaries to callers. */
export class JournalContextPort {
  #journal;
  #provider;
  #locateMemories;

  constructor({ journal, provider = 'memory-journal', locateMemories = records => records } = {}) {
    if (!journal || typeof journal.list !== 'function' || typeof journal.propose !== 'function' || typeof journal.flush !== 'function') {
      throw new Error('JOURNAL_CONTEXT_ADAPTER_INVALID');
    }
    this.#journal = journal;
    this.#locateMemories = locateMemories;
    this.#provider = bounded(provider, 80) || 'memory-journal';
  }

  async recall({
    query = '',
    scope = 'workspace',
    workspacePath,
    limit = 16,
    maxChars = 3000,
    includeGlobal = false,
    includePinned = false,
    now = Date.now(),
    knowledgeIds
  } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 64 || !Number.isInteger(maxChars) || maxChars < 128 || maxChars > 16000) {
      throw new Error('CONTEXT_RECALL_OPTIONS_INVALID');
    }
    const queryTokens = tokenize(query);
    const synonymTokens = queryTokens.length ? expandSynonyms(queryTokens) : [];
    const shouldPinGlobals = includePinned === true || includeGlobal === true;
    const scopeLower = String(scope).toLowerCase();
    const workspace = memoryWorkspaceKey(workspacePath);
    const scoped = WORKSPACE_SCOPES.has(scopeLower);
    const records = await this.#locateMemories(this.#journal.list());
    const effective = records.filter((memory) => {
      if (!experienceTakesEffect(memory)) return false;
      if (Number.isFinite(memory.expiresAtMs) && memory.expiresAtMs <= now) return false;
      return true;
    });
    const supersededIds = new Set();
    for (const memory of effective) {
      if (typeof memory.supersedesMemoryId === 'string' && memory.supersedesMemoryId) {
        supersededIds.add(memory.supersedesMemoryId);
      }
    }
    const activeInScope = effective
      .filter((memory) => !supersededIds.has(memory.memoryId))
      .filter((memory) => {
        const memoryScope = String(memory.scope).toLowerCase();
        if (includeGlobal) {
          if (GLOBAL_SCOPES.has(memoryScope)) return true;
          if (!WORKSPACE_SCOPES.has(memoryScope) && memoryScope !== scopeLower) return false;
          return Boolean(workspace && memoryWorkspaceKey(memory.workspacePath) === workspace);
        }
        if (scoped && !(workspace && memoryWorkspaceKey(memory.workspacePath) === workspace)) return false;
        return memoryScope === scopeLower;
      });
    const tokenSets = activeInScope.map((memory) => new Set(tokenizeMemory(memory)));
    const idfMap = queryTokens.length ? buildIdfMap(tokenSets, [...queryTokens, ...synonymTokens]) : undefined;
    const rawScored = activeInScope.map((memory, index) => ({
      memory,
      score: scoreMemory(memory, tokenSets[index], queryTokens, synonymTokens, idfMap),
      pinned: shouldPinGlobals && isPinnedMemory(memory, { includeGlobal, includePinned }),
      isProjectGuidance: String(memory.kind ?? 'PROJECT').toUpperCase() !== 'TASK_OUTCOME'
    }));
    const lexicalMatches = rawScored
      .filter((entry) => entry.score > 0 || !queryTokens.length)
      .sort((left, right) => right.score - left.score || Number(right.isProjectGuidance) - Number(left.isProjectGuidance) || (right.memory.updatedAtMs ?? 0) - (left.memory.updatedAtMs ?? 0));
    let combined;
    if (shouldPinGlobals && queryTokens.length) {
      const matchedIds = new Set(lexicalMatches.map((entry) => entry.memory.memoryId));
      const pinnedExtras = rawScored
        .filter((entry) => entry.pinned && !matchedIds.has(entry.memory.memoryId))
        .sort((left, right) => (right.memory.confidence ?? 0) - (left.memory.confidence ?? 0) || (right.memory.updatedAtMs ?? 0) - (left.memory.updatedAtMs ?? 0))
        .slice(0, MAX_PINNED_ITEMS)
        .map((entry) => ({ ...entry, score: 0.05 }));
      combined = [...lexicalMatches, ...pinnedExtras].slice(0, limit);
    } else {
      combined = lexicalMatches.slice(0, limit);
    }
    const items = [];
    let chars = 0;
    for (const { memory, score } of combined) {
      const hasDetails = hasKnowledgeDetail(memory, knowledgeIds);
      const item = {
        memoryId: memory.memoryId,
        scope: bounded(memory.scope, 160),
        kind: bounded(memory.kind, 64),
        status: memory.status,
        ...(memory.workspacePath ? { workspacePath: memory.workspacePath } : {}),
        ...(memory.key ? { key: bounded(memory.key, 240) } : {}),
        ...(Number.isInteger(memory.version) && memory.version >= 1 ? { version: memory.version } : {}),
        ...(hasDetails ? { hasDetails: true } : {}),
        statement: bounded(memory.statement, 1200),
        confidence: memory.confidence,
        score,
        sourceDigest: digest(memory.sourceEventIds)
      };
      const nextChars = JSON.stringify(item).length;
      if (chars + nextChars > maxChars) break;
      chars += nextChars;
      items.push(item);
    }
    return { provider: this.#provider, status: 'AVAILABLE', queryDigest: digest(String(query)), items, chars };
  }

  async record(input = {}) {
    const payload = {
      runId: bounded(input.runId, 240) || 'unknown',
      statement: bounded(input.statement, 2000),
      sourceEventIds: Array.isArray(input.sourceEventIds) ? input.sourceEventIds.slice(0, 32) : [],
      scope: bounded(input.scope, 256) || 'workspace',
      workspacePath: input.workspacePath,
      confidence: input.confidence,
      kind: bounded(input.kind, 64) || 'PROJECT',
      key: input.key === undefined ? undefined : bounded(input.key, 256),
      validFromMs: input.validFromMs,
      expiresAtMs: input.expiresAtMs,
      ...(Number.isInteger(input.version) && input.version >= 1 ? { version: input.version } : {}),
      ...(typeof input.supersedesMemoryId === 'string' && input.supersedesMemoryId ? { supersedesMemoryId: bounded(input.supersedesMemoryId, 240) } : {}),
      ...(Array.isArray(input.conflictsWithMemoryIds) && input.conflictsWithMemoryIds.length ? { conflictsWithMemoryIds: input.conflictsWithMemoryIds.slice(0, 16) } : {})
    };
    const record = this.#journal.hasDurableSink && typeof this.#journal.proposeDurably === 'function'
      ? await this.#journal.proposeDurably(payload)
      : this.#journal.propose(payload);
    return { provider: this.#provider, status: 'RECORDED', memory: clone(record) };
  }

  async used({ runId = 'unknown', memoryIds = [] } = {}) {
    if (!Array.isArray(memoryIds) || memoryIds.length > 64) throw new Error('CONTEXT_USED_IDS_INVALID');
    const records = this.#journal.markUsed({ runId: bounded(runId, 240) || 'unknown', memoryIds });
    return { provider: this.#provider, status: 'RECORDED', used: records };
  }

  async commit({ memoryIds = [] } = {}) {
    if (!Array.isArray(memoryIds) || memoryIds.length > 64) throw new Error('CONTEXT_COMMIT_IDS_INVALID');
    await this.#journal.flush();
    const memories = memoryIds.map((id) => this.#journal.get(id)).filter(Boolean);
    return { provider: this.#provider, status: 'COMMITTED', memoryIds: memories.map((memory) => memory.memoryId), count: memories.length };
  }

  async health() {
    return { status: 'AVAILABLE', provider: this.#provider, recordCount: this.#journal.list().length };
  }
}

export const createJournalContextPort = (options) => new ContextPort(new JournalContextPort(options));
