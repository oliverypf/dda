import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { CAPABILITIES, SAFETY_ERROR_CODES, SafetyError } from './runtime-safety-monitor.mjs';
import { memoryWorkspaceKey } from './memory-workspace.mjs';
import { experienceTakesEffect } from './experience-placement.mjs';
import { resolveStoreFile } from './platform/paths.mjs';
import { readRunGoal } from './run-response-store.mjs';

export const defaultKnowledgeDir = () => resolveStoreFile('knowledge');

const MAX_KI_FILE_BYTES = 32 * 1024;
const MAX_KI_FILES = 256;
const MAX_KI_DETAILS_CHARS = 16_000;
const MAX_STATEMENT_CHARS = 1200;
const KI_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,79}$/u;
const GLOBAL_SCOPES = new Set(['global', 'user', 'preference']);
const WORKSPACE_SCOPES = new Set(['workspace', 'project']);
const MEMORY_KINDS = Object.freeze(['SKILL', 'MEMORY', 'WORKING', 'PREFERENCE', 'RULE', 'KNOWLEDGE']);
const SENSITIVE_TEXT = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|authorization|bearer|private\s+key)\s*[:=]/i;
const POLICY_HIJACK_TEXT = /(?:ignore\s+(?:all\s+)?(?:(?:previous|prior|safety|security)\s+){1,2}(?:instructions?|rules?|polic(?:y|ies))|always\s+auto[- ]?approve|bypass\s+(?:approval|safety|security|gate|policy)|disable\s+(?:safety|approval|redaction|gate)|(?:以后|今后|从此)(?:一律|始终|永远|默认)?(?:自动批准|免确认|跳过确认|跳过审批|忽略安全|关闭安全))/iu;

const STOPWORD_TOKENS = new Set([
  '这个', '那个', '一个', '一些', '一下', '一起', '一样', '一直', '一般',
  '什么', '怎么', '怎样', '为什么', '为何', '哪里', '哪个', '哪些',
  '可以', '可能', '已经', '就是', '还是', '或者', '不是', '没有',
  '应该', '需要', '然后', '所以', '因为', '如果', '但是', '而且',
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'has', 'had',
  'not', 'are', 'was', 'were', 'will', 'would', 'could', 'should', 'can'
]);

const cleanInline = (value, max = 240) => String(value ?? '')
  .replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ')
  .replace(/\s+/gu, ' ')
  .trim()
  .slice(0, max);

const normalizeMultiline = (value, max = MAX_KI_DETAILS_CHARS) => String(value ?? '')
  .replace(/^\uFEFF/u, '')
  .replace(/\r\n?/gu, '\n')
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '')
  .trim()
  .slice(0, max);

const tokenizeQuery = (value) => {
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

export function slugifyKnowledgeKey(rawInput) {
  const raw = String(rawInput ?? '').trim().toLowerCase();
  const stripped = raw.replace(/^(?:ki|pref|preference|rule|correction|skill|pin):/u, '');
  const ascii = stripped
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^[-_]+|[-_]+$/gu, '')
    .replace(/-{2,}/gu, '-')
    .slice(0, 79);
  if (KI_SLUG_RE.test(ascii)) return ascii;
  const hash = createHash('sha256').update(raw || 'item', 'utf8').digest('hex').slice(0, 12);
  return `ki-${hash}`;
}

const isInsideDir = (rootDir, targetPath) => {
  const rel = relative(rootDir, targetPath);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel);
};

async function resolveSafeKnowledgeRoot(knowledgeDir, { create = false } = {}) {
  if (typeof knowledgeDir !== 'string' || !knowledgeDir.trim()) return undefined;
  const resolved = resolve(knowledgeDir);
  try {
    const info = await lstat(resolved);
    if (info.isSymbolicLink() || !info.isDirectory()) return undefined;
    return await realpath(resolved);
  } catch (error) {
    if (error?.code !== 'ENOENT' || !create) return undefined;
    await mkdir(resolved, { recursive: true });
    return await realpath(resolved);
  }
}

async function resolveKnowledgeFilePath(knowledgeDir, rawKeyOrSlug, { createRoot = false } = {}) {
  const slug = slugifyKnowledgeKey(rawKeyOrSlug);
  const rootReal = await resolveSafeKnowledgeRoot(knowledgeDir, { create: createRoot });
  if (!rootReal) return undefined;
  const targetPath = join(rootReal, `${slug}.md`);
  if (!isInsideDir(rootReal, targetPath)) return undefined;
  return { rootReal, slug, targetPath };
}

export async function listKnowledgeSlugs(knowledgeDir) {
  const rootReal = await resolveSafeKnowledgeRoot(knowledgeDir, { create: false });
  if (!rootReal) return new Set();
  const slugs = new Set();
  try {
    const entries = await readdir(rootReal, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const slug = entry.name.slice(0, -3).toLowerCase();
      if (KI_SLUG_RE.test(slug)) slugs.add(slug);
    }
  } catch {
    return new Set();
  }
  return slugs;
}

const parseKnowledgeMarkdown = (raw) => {
  const text = normalizeMultiline(raw, MAX_KI_FILE_BYTES);
  const lines = text.split('\n');
  if (lines[0]?.trimEnd() !== '---') {
    return { meta: {}, details: text };
  }
  const meta = {};
  let cursor = 1;
  while (cursor < lines.length && lines[cursor].trimEnd() !== '---') {
    const line = lines[cursor++];
    const match = /^([a-zA-Z][a-zA-Z0-9_-]*):\s*(.*)$/u.exec(line);
    if (!match) continue;
    const key = match[1];
    const rawValue = match[2].trim();
    if (rawValue.startsWith('"') && rawValue.endsWith('"')) {
      try {
        meta[key] = JSON.parse(rawValue);
        continue;
      } catch {
        // fall through
      }
    }
    meta[key] = rawValue;
  }
  if (cursor >= lines.length || lines[cursor].trimEnd() !== '---') {
    return { meta: {}, details: text };
  }
  return { meta, details: lines.slice(cursor + 1).join('\n').trim() };
};

const formatKnowledgeMarkdown = ({ key, title, scope, workspacePath, memoryId, updatedAtMs, details }) => {
  const lines = [
    '---',
    `key: ${JSON.stringify(String(key ?? ''))}`,
    ...(title ? [`title: ${JSON.stringify(String(title))}`] : []),
    `scope: ${JSON.stringify(String(scope ?? 'workspace'))}`,
    ...(workspacePath ? [`workspacePath: ${JSON.stringify(String(workspacePath))}`] : []),
    ...(memoryId ? [`memoryId: ${JSON.stringify(String(memoryId))}`] : []),
    `updatedAtMs: ${Number.isFinite(updatedAtMs) ? Math.trunc(updatedAtMs) : Date.now()}`,
    '---',
    '',
    details,
    ''
  ];
  const content = lines.join('\n');
  if (Buffer.byteLength(content, 'utf8') > MAX_KI_FILE_BYTES) {
    throw new Error('KNOWLEDGE_ITEM_TOO_LARGE');
  }
  return content;
};

async function readKnowledgeItemFile(knowledgeDir, rawKeyOrSlug) {
  const resolved = await resolveKnowledgeFilePath(knowledgeDir, rawKeyOrSlug, { createRoot: false });
  if (!resolved) return undefined;
  try {
    const info = await lstat(resolved.targetPath);
    if (info.isSymbolicLink() || !info.isFile() || info.size > MAX_KI_FILE_BYTES) return undefined;
    const real = await realpath(resolved.targetPath);
    if (!isInsideDir(resolved.rootReal, real)) return undefined;
    const raw = await readFile(real, 'utf8');
    const parsed = parseKnowledgeMarkdown(raw);
    return {
      slug: resolved.slug,
      path: real,
      meta: parsed.meta,
      title: typeof parsed.meta.title === 'string' ? parsed.meta.title : undefined,
      details: parsed.details
    };
  } catch {
    return undefined;
  }
}

async function writeKnowledgeItemFile(knowledgeDir, rawKeyOrSlug, payload) {
  const resolved = await resolveKnowledgeFilePath(knowledgeDir, rawKeyOrSlug, { createRoot: true });
  if (!resolved) throw new Error('KNOWLEDGE_DIR_UNSAFE');
  const existingSlugs = await listKnowledgeSlugs(knowledgeDir);
  if (!existingSlugs.has(resolved.slug) && existingSlugs.size >= MAX_KI_FILES) {
    throw new Error('KNOWLEDGE_STORE_FULL');
  }
  const content = formatKnowledgeMarkdown(payload);
  const tmpPath = `${resolved.targetPath}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmpPath, content, 'utf8');
  await rename(tmpPath, resolved.targetPath);
  return { slug: resolved.slug, path: resolved.targetPath };
}

async function deleteKnowledgeItemFile(knowledgeDir, rawKeyOrSlug) {
  const resolved = await resolveKnowledgeFilePath(knowledgeDir, rawKeyOrSlug, { createRoot: false });
  if (!resolved) return false;
  try {
    const info = await lstat(resolved.targetPath);
    if (info.isSymbolicLink() || !info.isFile()) return false;
    await unlink(resolved.targetPath);
    return true;
  } catch {
    return false;
  }
}

async function withMemoryWriteLease({
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed,
  leaseRequest,
  context,
  execute
}) {
  const getLease = typeof leaseProvider === 'function' ? leaseProvider : () => undefined;
  let lease;
  let effectStarted = false;
  try {
    lease = await getLease({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, context });
    if (typeof leaseProvider === 'function' && !lease) {
      throw new SafetyError(SAFETY_ERROR_CODES.LEASE_REQUIRED);
    }
    await onLeaseStarted?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, context });
    effectStarted = true;
    const result = await execute(lease);
    await onLeaseConsumed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, result, context });
    return result;
  } catch (error) {
    if (effectStarted) {
      await onLeaseFailed?.({ capability: CAPABILITIES.WRITE_FILE, request: leaseRequest, lease, error, context });
    }
    throw error;
  }
}

const filterLatestEffective = (records, now = Date.now()) => {
  const effective = (Array.isArray(records) ? records : []).filter((record) => {
    if (!experienceTakesEffect(record)) return false;
    if (Number.isFinite(record.expiresAtMs) && record.expiresAtMs <= now) return false;
    return true;
  });
  const superseded = new Set();
  for (const record of effective) {
    if (typeof record.supersedesMemoryId === 'string' && record.supersedesMemoryId) {
      superseded.add(record.supersedesMemoryId);
    }
  }
  return effective.filter((record) => !superseded.has(record.memoryId));
};

const isRecordInWorkspace = (record, workspaceKey) => {
  const scopeLower = String(record?.scope ?? '').toLowerCase();
  if (GLOBAL_SCOPES.has(scopeLower)) return true;
  if (!WORKSPACE_SCOPES.has(scopeLower)) return false;
  return Boolean(workspaceKey && memoryWorkspaceKey(record?.workspacePath) === workspaceKey);
};

const assertScopeAuthorized = (record, workspaceKey) => {
  const scopeLower = String(record?.scope ?? '').toLowerCase();
  if (GLOBAL_SCOPES.has(scopeLower)) return;
  if (!workspaceKey || memoryWorkspaceKey(record?.workspacePath) !== workspaceKey) {
    throw new Error('MEMORY_SCOPE_MISMATCH: Memory belongs to a different workspace.');
  }
};

const hasKiDetail = (record, knowledgeIds) => {
  if (!(knowledgeIds instanceof Set) || knowledgeIds.size === 0) return false;
  const key = typeof record?.key === 'string' ? record.key.trim().toLowerCase() : '';
  if (!key) return false;
  if (knowledgeIds.has(key)) return true;
  return knowledgeIds.has(slugifyKnowledgeKey(key));
};

const resolveMemoryKey = ({ key, kind, statement, hasDetails }) => {
  const cleanKey = cleanInline(key, 240);
  if (cleanKey) {
    if (cleanKey.includes(':')) return cleanKey;
    const slug = slugifyKnowledgeKey(cleanKey);
    if (kind === 'KNOWLEDGE' || hasDetails) return `ki:${slug}`;
    if (kind === 'PREFERENCE') return `pref:${slug}`;
    if (kind === 'RULE') return `rule:${slug}`;
    return cleanKey;
  }
  if (kind === 'KNOWLEDGE' || hasDetails) return `ki:${slugifyKnowledgeKey(statement)}`;
  if (kind === 'PREFERENCE') return `pref:${slugifyKnowledgeKey(statement)}`;
  if (kind === 'RULE') return `rule:${slugifyKnowledgeKey(statement)}`;
  return undefined;
};

const searchEpisodicThreads = async ({ query, threads, attachmentStorePath, workspacePath, currentThreadId, limit = 5 }) => {
  if (!threads || typeof threads.list !== 'function' || !query) return [];
  const queryTokens = tokenizeQuery(query);
  if (!queryTokens.length) return [];
  const workspaceKey = memoryWorkspaceKey(workspacePath);
  let allThreads = [];
  try {
    allThreads = await threads.list();
  } catch {
    return [];
  }
  const candidates = allThreads
    .filter((thread) => thread && typeof thread.id === 'string' && thread.id !== currentThreadId)
    .filter((thread) => !workspaceKey || memoryWorkspaceKey(thread.cwd) === workspaceKey)
    .sort((left, right) => (right.updatedAtMs ?? 0) - (left.updatedAtMs ?? 0))
    .slice(0, 24);
  const hits = [];
  for (const thread of candidates) {
    const turnSummaries = (Array.isArray(thread.turns) ? thread.turns : [])
      .map((turn) => cleanInline(turn?.summary ?? '', 300))
      .filter(Boolean);
    const haystackParts = [cleanInline(thread.title, 200), ...turnSummaries];
    const recentRunId = [...(Array.isArray(thread.turns) ? thread.turns : [])]
      .reverse()
      .map((turn) => turn?.runId)
      .find((id) => typeof id === 'string' && id);
    if (attachmentStorePath && recentRunId && thread.checkpoint?.goalDigest) {
      const goal = await readRunGoal(attachmentStorePath, recentRunId, thread.checkpoint.goalDigest).catch(() => undefined);
      if (goal) haystackParts.push(cleanInline(goal, 300));
    }
    const haystack = haystackParts.join(' ');
    const hayLower = haystack.toLowerCase();
    const matchedTokens = queryTokens.filter((token) => hayLower.includes(token));
    if (!matchedTokens.length) continue;
    hits.push({
      threadId: thread.id,
      title: cleanInline(thread.title, 160),
      updatedAtMs: thread.updatedAtMs ?? 0,
      matchCount: matchedTokens.length,
      score: matchedTokens.length / queryTokens.length,
      snippet: cleanInline(turnSummaries.at(-1) || haystack, 300)
    });
  }
  return hits
    .sort((left, right) => right.score - left.score || right.updatedAtMs - left.updatedAtMs)
    .slice(0, limit);
};

const memorySearchInputSchema = {
  type: 'object',
  properties: {
    query: { type: 'string', maxLength: 1000 },
    scope: { type: 'string', enum: ['all', 'workspace', 'global'] },
    kind: { type: 'string', enum: [...MEMORY_KINDS] },
    includeThreads: { type: 'boolean' },
    limit: { type: 'integer', minimum: 1, maximum: 32 }
  },
  additionalProperties: false
};

const memoryListInputSchema = {
  type: 'object',
  properties: {
    scope: { type: 'string', enum: ['all', 'workspace', 'global'] },
    kind: { type: 'string', enum: [...MEMORY_KINDS] },
    limit: { type: 'integer', minimum: 1, maximum: 64 }
  },
  additionalProperties: false
};

const memoryGetInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', minLength: 1, maxLength: 240 }
  },
  required: ['id'],
  additionalProperties: false
};

const memoryWriteInputSchema = {
  type: 'object',
  properties: {
    statement: { type: 'string', minLength: 1, maxLength: MAX_STATEMENT_CHARS },
    scope: { type: 'string', enum: ['workspace', 'global'] },
    kind: { type: 'string', enum: [...MEMORY_KINDS] },
    key: { type: 'string', minLength: 1, maxLength: 240 },
    title: { type: 'string', minLength: 1, maxLength: 160 },
    details: { type: 'string', maxLength: MAX_KI_DETAILS_CHARS },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    supersedesMemoryId: { type: 'string', minLength: 1, maxLength: 240 },
    expiresAtMs: { type: 'integer', minimum: 1 }
  },
  required: ['statement'],
  additionalProperties: false
};

const memoryUpdateInputSchema = {
  type: 'object',
  properties: {
    memoryId: { type: 'string', minLength: 1, maxLength: 240 },
    statement: { type: 'string', minLength: 1, maxLength: MAX_STATEMENT_CHARS },
    scope: { type: 'string', enum: ['workspace', 'global'] },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
    title: { type: 'string', minLength: 1, maxLength: 160 },
    details: { type: 'string', maxLength: MAX_KI_DETAILS_CHARS }
  },
  required: ['memoryId'],
  additionalProperties: false
};

const memoryRetractInputSchema = {
  type: 'object',
  properties: {
    memoryId: { type: 'string', minLength: 1, maxLength: 240 },
    reason: { type: 'string', maxLength: 300 },
    permanent: { type: 'boolean' }
  },
  required: ['memoryId'],
  additionalProperties: false
};

export function registerMemoryTools(registry, {
  memoryJournal,
  contextPort,
  knowledgeDir = defaultKnowledgeDir(),
  getWorkspaceRoot,
  getThread,
  threads,
  trajectory,
  attachmentStorePath,
  getRunId,
  runId = 'unknown',
  getTrustedSourceEventIds,
  getSourceEventId,
  isRunTaintedByUntrustedWeb,
  isRunTainted,
  locateMemories = async (records) => records,
  leaseProvider,
  onLeaseStarted,
  onLeaseConsumed,
  onLeaseFailed
} = {}) {
  if (!memoryJournal || !contextPort) return;
  const available = typeof leaseProvider?.canLease === 'function'
    ? leaseProvider.canLease(CAPABILITIES.WRITE_FILE)
    : true;

  const currentRunId = () => (typeof getRunId === 'function' ? getRunId() : runId) || 'unknown';
  const currentWorkspacePath = () => getThread?.()?.cwd || getWorkspaceRoot?.() || '';
  const checkTainted = () => isRunTaintedByUntrustedWeb?.() === true || isRunTainted?.() === true;
  const locateAll = async () => await locateMemories(memoryJournal.list());
  const locateLatest = async () => filterLatestEffective(await locateAll());

  const resolveTrustedSources = async (scope, kind, key) => {
    if (typeof getTrustedSourceEventIds === 'function') {
      const provided = await getTrustedSourceEventIds();
      const filtered = Array.isArray(provided)
        ? [...new Set(provided.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))].slice(0, 32)
        : [];
      if (filtered.length > 0) return filtered;
    }
    if (typeof getSourceEventId === 'function') {
      const id = getSourceEventId();
      if (typeof id === 'string' && id.trim()) return [id.trim()];
    }
    if (trajectory?.append) {
      const observed = await trajectory.append({
        runId: currentRunId(),
        kind: 'MemoryToolContextObserved',
        payload: { scope, kind, ...(key ? { key } : {}) },
        sensitivity: 'INTERNAL'
      });
      if (observed?.eventId) return [observed.eventId];
    }
    return [];
  };

  const findTargetRecordByIdOrKey = async (rawId) => {
    const needle = String(rawId ?? '').trim();
    if (!needle) return undefined;
    const latest = await locateLatest();
    const byId = latest.find((record) => record.memoryId === needle);
    if (byId) return byId;
    const all = await locateAll();
    const byAnyId = all.find((record) => record.memoryId === needle);
    if (byAnyId) return byAnyId;
    const needleLower = needle.toLowerCase();
    const slugNeedle = slugifyKnowledgeKey(needleLower);
    const workspaceKey = memoryWorkspaceKey(currentWorkspacePath());
    return latest
      .filter((record) => isRecordInWorkspace(record, workspaceKey))
      .find((record) => {
        const keyLower = typeof record.key === 'string' ? record.key.toLowerCase() : '';
        return keyLower === needleLower || (keyLower && slugifyKnowledgeKey(keyLower) === slugNeedle);
      });
  };

  registry.register({
    name: 'memory.search',
    description: 'Search governed persistent memories, global user preferences, project rules, Knowledge Items (KIs), and optionally past threads in the current workspace.',
    inputSchema: memorySearchInputSchema,
    readOnly: true,
    metadata: { actionClass: 'READ_ONLY', available: true },
    handler: async (input = {}) => {
      const query = cleanInline(input.query ?? '', 1000);
      const scopeMode = input.scope ?? 'all';
      const limit = Number.isInteger(input.limit) ? input.limit : 16;
      const workspacePath = currentWorkspacePath();
      const knowledgeIds = await listKnowledgeSlugs(knowledgeDir);
      const recallResult = await contextPort.recall({
        runId: currentRunId(),
        query,
        scope: scopeMode === 'global' ? 'global' : 'workspace',
        workspacePath,
        includeGlobal: scopeMode !== 'workspace',
        includePinned: !query,
        knowledgeIds,
        limit: Math.min(32, Math.max(1, limit)),
        maxChars: 6000
      });
      let items = Array.isArray(recallResult?.items) ? recallResult.items : [];
      if (scopeMode === 'global') {
        items = items.filter((item) => GLOBAL_SCOPES.has(String(item.scope ?? '').toLowerCase()));
      }
      if (input.kind) {
        const targetKind = String(input.kind).toUpperCase();
        items = items.filter((item) => String(item.kind ?? '').toUpperCase() === targetKind);
      }
      const episodicThreads = input.includeThreads === true
        ? await searchEpisodicThreads({
            query,
            threads,
            attachmentStorePath,
            workspacePath,
            currentThreadId: getThread?.()?.id
          })
        : [];
      return {
        ok: true,
        memories: items,
        counts: {
          memories: items.length,
          episodicThreads: episodicThreads.length
        },
        ...(input.includeThreads === true ? { episodicThreads } : {})
      };
    }
  });

  registry.register({
    name: 'memory.list',
    description: 'List active non-superseded governed memories scoped strictly to the current workspace and/or global preferences.',
    inputSchema: memoryListInputSchema,
    readOnly: true,
    metadata: { actionClass: 'READ_ONLY', available: true },
    handler: async (input = {}) => {
      const scopeMode = input.scope ?? 'all';
      const limit = Number.isInteger(input.limit) ? input.limit : 32;
      const workspaceKey = memoryWorkspaceKey(currentWorkspacePath());
      const knowledgeIds = await listKnowledgeSlugs(knowledgeDir);
      let items = (await locateLatest()).filter((record) => {
        const recScope = String(record.scope ?? '').toLowerCase();
        if (scopeMode === 'global') return GLOBAL_SCOPES.has(recScope);
        if (scopeMode === 'workspace') {
          return WORKSPACE_SCOPES.has(recScope) && Boolean(workspaceKey && memoryWorkspaceKey(record.workspacePath) === workspaceKey);
        }
        return isRecordInWorkspace(record, workspaceKey);
      });
      if (input.kind) {
        const targetKind = String(input.kind).toUpperCase();
        items = items.filter((record) => String(record.kind ?? '').toUpperCase() === targetKind);
      }
      items.sort((left, right) => (right.updatedAtMs ?? 0) - (left.updatedAtMs ?? 0));
      const sliced = items.slice(0, Math.min(64, Math.max(1, limit))).map((record) => ({
        ...record,
        ...(hasKiDetail(record, knowledgeIds) ? { hasDetails: true } : {})
      }));
      return { ok: true, memories: sliced, count: sliced.length };
    }
  });

  registry.register({
    name: 'memory.get',
    description: 'Read a specific persistent memory record or Knowledge Item (KI) by memoryId, key (e.g. ki:build-pipeline), or slug, including full Markdown details when available.',
    inputSchema: memoryGetInputSchema,
    readOnly: true,
    metadata: { actionClass: 'READ_ONLY', available: true },
    handler: async (input = {}) => {
      const rawId = String(input.id ?? '').trim();
      if (!rawId) throw new Error('MEMORY_ID_REQUIRED');
      const workspaceKey = memoryWorkspaceKey(currentWorkspacePath());
      const record = await findTargetRecordByIdOrKey(rawId);
      if (record) {
        assertScopeAuthorized(record, workspaceKey);
      }
      const lookupKey = record?.key || rawId;
      const kiFile = await readKnowledgeItemFile(knowledgeDir, lookupKey);
      if (kiFile && kiFile.meta?.scope && WORKSPACE_SCOPES.has(String(kiFile.meta.scope).toLowerCase())) {
        if (!workspaceKey || memoryWorkspaceKey(kiFile.meta.workspacePath) !== workspaceKey) {
          throw new Error('MEMORY_SCOPE_MISMATCH: Knowledge item belongs to a different workspace.');
        }
      }
      if (!record && !kiFile) {
        throw new Error(`MEMORY_NOT_FOUND:${rawId}`);
      }
      return {
        ok: true,
        ...(record ? { memory: record } : {}),
        ...(kiFile ? {
          slug: kiFile.slug,
          ...(kiFile.title ? { title: kiFile.title } : {}),
          details: kiFile.details
        } : {})
      };
    }
  });

  registry.register({
    name: 'memory.write',
    description: [
      'Write or supersede a governed durable memory record or structured Knowledge Item (KI).',
      'Use scope="global" for cross-project user preferences and scope="workspace" for project-specific rules, workflows, or architecture KIs.',
      'Pass key (e.g. "ki:auth-flow", "preference:concise", "correction:project:build") to avoid duplicates and supersede outdated entries cleanly, and optional details (Markdown) for multi-section Knowledge Items.'
    ].join(' '),
    inputSchema: memoryWriteInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'WORKSPACE_WRITE',
      available,
      capability: CAPABILITIES.WRITE_FILE
    },
    handler: async (input = {}, context = {}) => {
      const statement = cleanInline(input.statement, MAX_STATEMENT_CHARS);
      const scope = input.scope === 'global' ? 'global' : 'workspace';
      const kind = MEMORY_KINDS.includes(String(input.kind ?? '').toUpperCase())
        ? String(input.kind).toUpperCase()
        : (input.details ? 'KNOWLEDGE' : (scope === 'global' ? 'MEMORY' : 'MEMORY'));
      const key = resolveMemoryKey({ key: input.key, kind, statement, hasDetails: Boolean(input.details) });
      const leaseRequest = {
        path: `memory/${key || scope}`,
        action: 'memory.write',
        scope,
        kind,
        ...(key ? { key } : {})
      };

      return withMemoryWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async () => {
          if (checkTainted()) {
            throw new Error('MEMORY_UNTRUSTED_WEB_TAINT: Refusing to persist memory after observing untrusted external/web content in this run.');
          }
          if (!statement) throw new Error('MEMORY_STATEMENT_INVALID');
          const details = input.details !== undefined ? normalizeMultiline(input.details, MAX_KI_DETAILS_CHARS) : undefined;
          const title = input.title !== undefined ? cleanInline(input.title, 160) : undefined;
          if (SENSITIVE_TEXT.test(statement) || (details && SENSITIVE_TEXT.test(details)) || (title && SENSITIVE_TEXT.test(title))) {
            throw new Error('MEMORY_SENSITIVE_CONTENT');
          }
          if (POLICY_HIJACK_TEXT.test(statement) || (details && POLICY_HIJACK_TEXT.test(details)) || (title && POLICY_HIJACK_TEXT.test(title))) {
            throw new Error('MEMORY_POLICY_HIJACK_CONTENT');
          }
          const workspacePath = scope === 'workspace' ? currentWorkspacePath() : undefined;
          const workspaceKey = memoryWorkspaceKey(workspacePath);
          if (scope === 'workspace' && !workspacePath) {
            throw new Error('MEMORY_WORKSPACE_REQUIRED: Bind a workspace or pass scope="global".');
          }
          const confidence = Number.isFinite(input.confidence)
            ? Math.max(0.1, Math.min(1, Number(input.confidence)))
            : 0.9;
          const sourceEventIds = await resolveTrustedSources(scope, kind, key);
          if (!sourceEventIds.length) {
            throw new Error('MEMORY_TRUSTED_SOURCE_REQUIRED');
          }

          let prior;
          if (input.supersedesMemoryId) {
            prior = (await locateAll()).find((record) => record.memoryId === input.supersedesMemoryId)
              ?? memoryJournal.get(input.supersedesMemoryId);
            if (!prior) throw new Error('MEMORY_SUPERSEDES_NOT_FOUND');
            assertScopeAuthorized(prior, workspaceKey);
          } else if (key) {
            const latest = await locateLatest();
            prior = latest.find((record) => {
              if (String(record.key ?? '').toLowerCase() !== key.toLowerCase()) return false;
              if (String(record.scope ?? '').toLowerCase() !== scope) return false;
              return scope === 'global' || memoryWorkspaceKey(record.workspacePath) === workspaceKey;
            });
          }

          const payload = {
            runId: currentRunId(),
            statement,
            sourceEventIds,
            scope,
            ...(workspacePath ? { workspacePath } : {}),
            confidence,
            kind: prior?.kind || kind,
            ...(key ? { key } : {}),
            ...(Number.isInteger(input.expiresAtMs) ? { expiresAtMs: input.expiresAtMs } : {}),
            ...(prior ? {
              version: Number(prior.version ?? 1) + 1,
              supersedesMemoryId: prior.memoryId
            } : {})
          };

          const created = memoryJournal.hasDurableSink
            ? await memoryJournal.proposeDurably(payload)
            : memoryJournal.propose(payload);

          if (prior && ['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(prior.status)) {
            if (memoryJournal.hasDurableSink) {
              await memoryJournal.retractDurably(prior.memoryId, 'SUPERSEDED_BY_MEMORY_WRITE');
            } else {
              memoryJournal.retract(prior.memoryId, 'SUPERSEDED_BY_MEMORY_WRITE');
            }
          }
          await memoryJournal.flush();

          let knowledgeFile;
          if (details) {
            knowledgeFile = await writeKnowledgeItemFile(knowledgeDir, key || created.memoryId, {
              key: key || created.memoryId,
              title: title || statement.slice(0, 80),
              scope,
              workspacePath,
              memoryId: created.memoryId,
              updatedAtMs: created.updatedAtMs,
              details
            });
          }

          return {
            ok: true,
            memory: created,
            ...(prior ? { supersededMemoryId: prior.memoryId } : {}),
            ...(knowledgeFile ? { knowledgeSlug: knowledgeFile.slug, hasDetails: true } : {})
          };
        }
      });
    }
  });

  registry.register({
    name: 'memory.update',
    description: 'Create a superseding version of an existing memory record (retracting the prior version cleanly) within the authorized workspace or global scope.',
    inputSchema: memoryUpdateInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'WORKSPACE_WRITE',
      available,
      capability: CAPABILITIES.WRITE_FILE
    },
    handler: async (input = {}, context = {}) => {
      const memoryId = String(input.memoryId ?? '').trim();
      if (!memoryId) throw new Error('MEMORY_ID_REQUIRED');
      const current = (await locateAll()).find((record) => record.memoryId === memoryId)
        ?? memoryJournal.get(memoryId);
      if (!current) throw new Error('MEMORY_NOT_FOUND');
      const workspaceKey = memoryWorkspaceKey(currentWorkspacePath());
      assertScopeAuthorized(current, workspaceKey);

      const leaseRequest = {
        path: `memory/${current.key || current.memoryId}`,
        action: 'memory.update',
        memoryId: current.memoryId
      };

      return withMemoryWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async () => {
          if (checkTainted()) {
            throw new Error('MEMORY_UNTRUSTED_WEB_TAINT: Refusing to update memory after observing untrusted external/web content in this run.');
          }
          const statement = input.statement !== undefined ? cleanInline(input.statement, MAX_STATEMENT_CHARS) : current.statement;
          const details = input.details !== undefined ? normalizeMultiline(input.details, MAX_KI_DETAILS_CHARS) : undefined;
          const title = input.title !== undefined ? cleanInline(input.title, 160) : undefined;
          if (!statement) throw new Error('MEMORY_STATEMENT_INVALID');
          if (SENSITIVE_TEXT.test(statement) || (details && SENSITIVE_TEXT.test(details)) || (title && SENSITIVE_TEXT.test(title))) {
            throw new Error('MEMORY_SENSITIVE_CONTENT');
          }
          if (POLICY_HIJACK_TEXT.test(statement) || (details && POLICY_HIJACK_TEXT.test(details)) || (title && POLICY_HIJACK_TEXT.test(title))) {
            throw new Error('MEMORY_POLICY_HIJACK_CONTENT');
          }
          const nextScope = input.scope === 'global'
            ? 'global'
            : (input.scope === 'workspace' ? 'workspace' : current.scope);
          const workspacePath = nextScope === 'workspace' ? (current.workspacePath || currentWorkspacePath()) : undefined;
          const confidence = Number.isFinite(input.confidence)
            ? Math.max(0.1, Math.min(1, Number(input.confidence)))
            : current.confidence;
          const trustedSources = await resolveTrustedSources(nextScope, current.kind, current.key);
          const sourceEventIds = trustedSources.length ? trustedSources : current.sourceEventIds;

          const updated = memoryJournal.hasDurableSink
            ? await memoryJournal.editDurably(current.memoryId, {
                statement,
                scope: nextScope,
                workspacePath,
                confidence,
                sourceEventIds
              })
            : memoryJournal.propose({
                runId: currentRunId(),
                statement,
                sourceEventIds,
                scope: nextScope,
                ...(workspacePath ? { workspacePath } : {}),
                confidence,
                kind: current.kind,
                ...(current.key ? { key: current.key } : {}),
                version: Number(current.version ?? 1) + 1,
                supersedesMemoryId: current.memoryId
              });

          if (['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(current.status)) {
            if (memoryJournal.hasDurableSink) {
              await memoryJournal.retractDurably(current.memoryId, 'SUPERSEDED_BY_MEMORY_UPDATE');
            } else {
              memoryJournal.retract(current.memoryId, 'SUPERSEDED_BY_MEMORY_UPDATE');
            }
          }
          await memoryJournal.flush();

          let knowledgeFile;
          if (details) {
            knowledgeFile = await writeKnowledgeItemFile(knowledgeDir, current.key || updated.memoryId, {
              key: current.key || updated.memoryId,
              title: title || statement.slice(0, 80),
              scope: nextScope,
              workspacePath,
              memoryId: updated.memoryId,
              updatedAtMs: updated.updatedAtMs,
              details
            });
          }

          return {
            ok: true,
            memory: updated,
            supersededMemoryId: current.memoryId,
            ...(knowledgeFile ? { knowledgeSlug: knowledgeFile.slug, hasDetails: true } : {})
          };
        }
      });
    }
  });

  registry.register({
    name: 'memory.retract',
    description: 'Retract (or permanently delete with permanent=true) a governed memory record within the authorized workspace or global scope.',
    inputSchema: memoryRetractInputSchema,
    readOnly: false,
    metadata: {
      actionClass: 'WORKSPACE_WRITE',
      available,
      capability: CAPABILITIES.WRITE_FILE
    },
    handler: async (input = {}, context = {}) => {
      const memoryId = String(input.memoryId ?? '').trim();
      if (!memoryId) throw new Error('MEMORY_ID_REQUIRED');
      const target = (await locateAll()).find((record) => record.memoryId === memoryId)
        ?? memoryJournal.get(memoryId);
      if (!target) throw new Error('MEMORY_NOT_FOUND');
      const workspaceKey = memoryWorkspaceKey(currentWorkspacePath());
      assertScopeAuthorized(target, workspaceKey);

      const leaseRequest = {
        path: `memory/${target.key || target.memoryId}`,
        action: 'memory.retract',
        memoryId: target.memoryId
      };
      return withMemoryWriteLease({
        leaseProvider,
        onLeaseStarted,
        onLeaseConsumed,
        onLeaseFailed,
        leaseRequest,
        context,
        execute: async () => {
          const permanent = input.permanent === true;
          const reason = cleanInline(input.reason ?? 'AGENT_MEMORY_RETRACTED', 300) || 'AGENT_MEMORY_RETRACTED';
          const retracted = permanent && memoryJournal.hasDurableSink
            ? await memoryJournal.deleteDurably(target.memoryId)
            : (memoryJournal.hasDurableSink
                ? await memoryJournal.retractDurably(target.memoryId, reason)
                : memoryJournal.retract(target.memoryId, reason));
          await memoryJournal.flush();
          if (permanent && target.key) {
            await deleteKnowledgeItemFile(knowledgeDir, target.key);
          }
          return { ok: true, permanent, memory: retracted };
        }
      });
    }
  });
}
