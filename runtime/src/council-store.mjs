import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pluginManifest } from './plugins/registry.mjs';

export const USER_COUNCILS_PLUGIN_ID = 'user-councils';
export const COUNCIL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
export const RESERVED_BUILTIN_COUNCIL_IDS = Object.freeze([
  'architecture',
  'security',
  'debugging',
  'code_review',
  'strategy',
  'general'
]);
const RESERVED_BUILTIN_SET = new Set(RESERVED_BUILTIN_COUNCIL_IDS);

export const MIN_COUNCIL_EXPERTS = 2;
export const MAX_COUNCIL_EXPERTS = 5;
export const MAX_COUNCIL_NAME_CHARS = 120;
export const MAX_COUNCIL_DESCRIPTION_CHARS = 500;
export const MAX_COUNCIL_MATCHES = 32;
export const MAX_COUNCIL_MATCH_TERM_CHARS = 80;
export const MAX_COUNCIL_FILE_BYTES = 64 * 1024;
export const MAX_USER_COUNCILS = 64;
export const COUNCIL_MODEL_DIVERSITY_MODES = Object.freeze(['auto', 'single', 'prefer_distinct']);
export const COUNCIL_MODEL_TIERS = Object.freeze(['fast', 'default', 'reasoning']);

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

export class CouncilStoreError extends Error {
  constructor(code, message = code) {
    super(message && message !== code ? `${code}: ${message}` : code);
    this.name = 'CouncilStoreError';
    this.code = code;
  }
}

const sha256 = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

const normalizeLineEndings = (value) => String(value ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');

const assertSafeText = (value, code, label, maxLen, { allowEmpty = false, allowMultiline = false } = {}) => {
  if (typeof value !== 'string') throw new CouncilStoreError(code, `${label} must be a string`);
  const normalized = normalizeLineEndings(value);
  if (CONTROL_CHARS_RE.test(normalized)) {
    throw new CouncilStoreError(code, `${label} contains unsupported control characters`);
  }
  const trimmed = allowMultiline ? normalized.trim() : normalized.replace(/\s+/gu, ' ').trim();
  if (!allowEmpty && !trimmed) throw new CouncilStoreError(code, `${label} cannot be empty`);
  if (trimmed.length > maxLen) {
    throw new CouncilStoreError(code, `${label} exceeds ${maxLen} characters`);
  }
  return trimmed;
};

export function validateCouncilId(rawId, { allowReserved = false } = {}) {
  if (typeof rawId !== 'string') throw new CouncilStoreError('COUNCIL_ID_INVALID', 'council id must be a string');
  const id = rawId.trim().toLowerCase();
  if (!COUNCIL_ID_PATTERN.test(id)) {
    throw new CouncilStoreError(
      'COUNCIL_ID_INVALID',
      'council id must be 2-64 chars of lowercase letters, digits, hyphens, or underscores, starting with a letter or digit'
    );
  }
  if (!allowReserved && RESERVED_BUILTIN_SET.has(id)) {
    throw new CouncilStoreError(
      'COUNCIL_ID_RESERVED',
      `council id "${id}" is reserved for a built-in Expert Council preset; choose a different id`
    );
  }
  return id;
}

export function slugifyCouncilId(input) {
  const raw = String(input ?? '').trim().toLowerCase();
  const ascii = raw
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^[-_]+|[-_]+$/gu, '')
    .replace(/-{2,}/gu, '-')
    .slice(0, 64);
  if (COUNCIL_ID_PATTERN.test(ascii) && !RESERVED_BUILTIN_SET.has(ascii)) return ascii;
  const hash = createHash('sha256').update(raw || 'council').digest('hex').slice(0, 10);
  return `council-${hash}`;
}

const normalizeMatches = (rawMatches) => {
  if (rawMatches === undefined || rawMatches === null) return [];
  const list = typeof rawMatches === 'string'
    ? rawMatches.split(/[,，;\n]+/u)
    : Array.isArray(rawMatches) ? rawMatches : null;
  if (!list) throw new CouncilStoreError('COUNCIL_MATCHES_INVALID', 'matches must be an array of trigger phrases');
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') throw new CouncilStoreError('COUNCIL_MATCHES_INVALID', 'every match term must be a string');
    const clean = item.replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ').replace(/\s+/gu, ' ').trim();
    if (!clean) continue;
    if (clean.length < 2 || clean.length > MAX_COUNCIL_MATCH_TERM_CHARS) {
      throw new CouncilStoreError(
        'COUNCIL_MATCHES_INVALID',
        `match term "${clean.slice(0, 32)}" must be 2-${MAX_COUNCIL_MATCH_TERM_CHARS} characters`
      );
    }
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  if (out.length > MAX_COUNCIL_MATCHES) {
    throw new CouncilStoreError('COUNCIL_MATCHES_INVALID', `matches cannot exceed ${MAX_COUNCIL_MATCHES} terms`);
  }
  return out;
};

const normalizeEnabled = (rawEnabled, fallback = true) => {
  if (rawEnabled === undefined || rawEnabled === null) return fallback;
  if (typeof rawEnabled === 'boolean') return rawEnabled;
  if (typeof rawEnabled === 'string') {
    const lower = rawEnabled.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
  }
  throw new CouncilStoreError('COUNCIL_ENABLED_INVALID', 'enabled must be a boolean');
};

const normalizeRounds = (rawRounds, fallback = 2) => {
  if (rawRounds === undefined || rawRounds === null || rawRounds === '') return fallback;
  const num = Number(rawRounds);
  if (!Number.isInteger(num) || num < 1 || num > 2) {
    throw new CouncilStoreError('COUNCIL_ROUNDS_INVALID', 'rounds must be 1 or 2');
  }
  return num;
};

const normalizeModelDiversity = (rawDiversity, fallback = 'auto') => {
  if (rawDiversity === undefined || rawDiversity === null || rawDiversity === '') return fallback;
  const val = String(rawDiversity).trim().toLowerCase();
  if (!COUNCIL_MODEL_DIVERSITY_MODES.includes(val)) {
    throw new CouncilStoreError(
      'COUNCIL_MODEL_DIVERSITY_INVALID',
      `modelDiversity must be one of ${COUNCIL_MODEL_DIVERSITY_MODES.join(', ')}`
    );
  }
  return val;
};

const normalizeModelIds = (rawModelIds) => {
  if (rawModelIds === undefined || rawModelIds === null) return [];
  const list = typeof rawModelIds === 'string'
    ? rawModelIds.split(/[,，;\n]+/u)
    : Array.isArray(rawModelIds) ? rawModelIds : null;
  if (!list) throw new CouncilStoreError('COUNCIL_MODEL_IDS_INVALID', 'modelIds must be an array of model IDs');
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') throw new CouncilStoreError('COUNCIL_MODEL_IDS_INVALID', 'every modelId must be a string');
    const clean = item.replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ').trim();
    if (!clean) continue;
    if (clean.length > 120) throw new CouncilStoreError('COUNCIL_MODEL_IDS_INVALID', 'modelId exceeds 120 characters');
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
    if (out.length > MAX_COUNCIL_EXPERTS) {
      throw new CouncilStoreError('COUNCIL_MODEL_IDS_INVALID', `modelIds cannot exceed ${MAX_COUNCIL_EXPERTS} items`);
    }
  }
  return out;
};

const normalizeOptionalModelId = (value, fieldLabel) => {
  if (value === undefined || value === null || value === '') return undefined;
  return assertSafeText(value, 'COUNCIL_MODEL_ID_INVALID', fieldLabel, 120);
};

const normalizeOptionalModelTier = (value, fieldLabel) => {
  if (value === undefined || value === null || value === '') return undefined;
  const val = String(value).trim().toLowerCase();
  if (!COUNCIL_MODEL_TIERS.includes(val)) {
    throw new CouncilStoreError(
      'COUNCIL_MODEL_TIER_INVALID',
      `${fieldLabel} must be one of ${COUNCIL_MODEL_TIERS.join(', ')}`
    );
  }
  return val;
};

const sanitizeExpertId = (value, fallback) => {
  const cleaned = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
    .slice(0, 24);
  return cleaned || fallback;
};

const normalizeExperts = (rawExperts) => {
  if (!Array.isArray(rawExperts)) {
    throw new CouncilStoreError('COUNCIL_EXPERTS_INVALID', 'experts must be an array of 2-5 expert definitions');
  }
  if (rawExperts.length < MIN_COUNCIL_EXPERTS || rawExperts.length > MAX_COUNCIL_EXPERTS) {
    throw new CouncilStoreError(
      'COUNCIL_EXPERTS_INVALID',
      `experts must contain between ${MIN_COUNCIL_EXPERTS} and ${MAX_COUNCIL_EXPERTS} specialists`
    );
  }
  const seenIds = new Set();
  return rawExperts.map((raw, idx) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new CouncilStoreError('COUNCIL_EXPERTS_INVALID', `experts[${idx}] must be an object`);
    }
    const name = assertSafeText(raw.name, 'COUNCIL_EXPERTS_INVALID', `experts[${idx}].name`, 64);
    const role = raw.role !== undefined && String(raw.role).trim()
      ? assertSafeText(raw.role, 'COUNCIL_EXPERTS_INVALID', `experts[${idx}].role`, 80)
      : name;
    const lens = assertSafeText(raw.lens, 'COUNCIL_EXPERTS_INVALID', `experts[${idx}].lens`, 1200, { allowMultiline: true });
    let id = sanitizeExpertId(raw.id || role || name, `expert_${idx + 1}`);
    if (seenIds.has(id)) {
      let suffix = 2;
      while (seenIds.has(`${id}_${suffix}`)) suffix += 1;
      id = `${id}_${suffix}`.slice(0, 28);
    }
    seenIds.add(id);
    const modelId = normalizeOptionalModelId(raw.modelId, `experts[${idx}].modelId`);
    const modelTier = normalizeOptionalModelTier(raw.modelTier, `experts[${idx}].modelTier`);
    let focusPaths;
    if (raw.focusPaths !== undefined && raw.focusPaths !== null) {
      if (!Array.isArray(raw.focusPaths)) {
        throw new CouncilStoreError('COUNCIL_EXPERTS_INVALID', `experts[${idx}].focusPaths must be an array`);
      }
      const cleanedPaths = raw.focusPaths
        .map((p) => assertSafeText(p, 'COUNCIL_EXPERTS_INVALID', `experts[${idx}].focusPaths[]`, 300))
        .slice(0, 12);
      if (cleanedPaths.length > 0) focusPaths = cleanedPaths;
    }
    return {
      id,
      name,
      role,
      lens,
      ...(modelId ? { modelId } : {}),
      ...(modelTier ? { modelTier } : {}),
      ...(focusPaths ? { focusPaths } : {})
    };
  });
};

export function normalizeCouncilRecord(input, { id: explicitId, existing } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new CouncilStoreError('COUNCIL_INVALID', 'council payload must be an object');
  }
  const name = assertSafeText(input.name ?? existing?.name, 'COUNCIL_NAME_INVALID', 'name', MAX_COUNCIL_NAME_CHARS);
  const description = assertSafeText(
    input.description ?? existing?.description,
    'COUNCIL_DESCRIPTION_INVALID',
    'description',
    MAX_COUNCIL_DESCRIPTION_CHARS
  );
  const rawId = explicitId ?? input.id ?? existing?.id ?? slugifyCouncilId(name);
  const id = validateCouncilId(rawId);
  const matches = input.matches !== undefined ? normalizeMatches(input.matches) : [...(existing?.matches ?? [])];
  const rounds = normalizeRounds(input.rounds, existing?.rounds ?? 2);
  const modelDiversity = normalizeModelDiversity(input.modelDiversity, existing?.modelDiversity ?? 'auto');
  const modelIds = input.modelIds !== undefined ? normalizeModelIds(input.modelIds) : [...(existing?.modelIds ?? [])];
  const chairModelId = input.chairModelId !== undefined
    ? normalizeOptionalModelId(input.chairModelId, 'chairModelId')
    : existing?.chairModelId;
  const chairModelTier = input.chairModelTier !== undefined
    ? normalizeOptionalModelTier(input.chairModelTier, 'chairModelTier')
    : existing?.chairModelTier;
  const enabled = normalizeEnabled(input.enabled, existing?.enabled ?? true);
  const experts = input.experts !== undefined
    ? normalizeExperts(input.experts)
    : normalizeExperts(existing?.experts);

  const now = Date.now();
  return {
    schemaVersion: '1.0',
    id,
    ref: `${USER_COUNCILS_PLUGIN_ID}:${id}`,
    name,
    description,
    matches,
    rounds,
    modelDiversity,
    ...(modelIds.length > 0 ? { modelIds } : {}),
    ...(chairModelId ? { chairModelId } : {}),
    ...(chairModelTier ? { chairModelTier } : {}),
    enabled,
    experts,
    source: 'user',
    createdAtMs: Number.isFinite(existing?.createdAtMs) ? existing.createdAtMs : now,
    updatedAtMs: now
  };
}

const isInsideRoot = (root, candidate) => {
  const rel = relative(root, candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

const resolveCouncilFilePath = async (councilsDir, id, { ensureRoot = false } = {}) => {
  if (typeof councilsDir !== 'string' || !councilsDir.trim()) {
    throw new CouncilStoreError('COUNCIL_STORE_UNAVAILABLE', 'councils directory is not configured');
  }
  const root = resolve(councilsDir);
  if (ensureRoot) await mkdir(root, { recursive: true });
  const canonicalRoot = await realpath(root).catch(() => root);
  const filePath = resolve(canonicalRoot, `${id}.json`);
  if (!isInsideRoot(canonicalRoot, filePath)) {
    throw new CouncilStoreError('COUNCIL_PATH_FORBIDDEN', `refusing to access council outside ${canonicalRoot}`);
  }
  return { root: canonicalRoot, filePath };
};

const readCouncilFile = async (councilsDir, id) => {
  const { root, filePath } = await resolveCouncilFilePath(councilsDir, id, { ensureRoot: false });
  let linkStat;
  try {
    linkStat = await lstat(filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
  if (linkStat.isSymbolicLink() || !linkStat.isFile()) {
    throw new CouncilStoreError('COUNCIL_PATH_FORBIDDEN', 'symlinks and non-files are not allowed in councils directory');
  }
  const canonicalFile = await realpath(filePath);
  if (!isInsideRoot(root, canonicalFile)) {
    throw new CouncilStoreError('COUNCIL_PATH_FORBIDDEN', 'council file resolves outside councils root');
  }
  const fileStat = await stat(canonicalFile);
  if (fileStat.size > MAX_COUNCIL_FILE_BYTES) {
    throw new CouncilStoreError('COUNCIL_TOO_LARGE', `council definition exceeds ${MAX_COUNCIL_FILE_BYTES} bytes`);
  }
  const raw = await readFile(canonicalFile, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CouncilStoreError('COUNCIL_JSON_INVALID', `council "${id}" contains invalid JSON`);
  }
  const normalized = normalizeCouncilRecord(parsed, { id });
  return {
    ...normalized,
    createdAtMs: Number.isFinite(parsed?.createdAtMs) ? parsed.createdAtMs : Math.trunc(fileStat.birthtimeMs || fileStat.mtimeMs),
    updatedAtMs: Number.isFinite(parsed?.updatedAtMs) ? parsed.updatedAtMs : Math.trunc(fileStat.mtimeMs),
    path: canonicalFile,
    bytes: Buffer.byteLength(raw, 'utf8'),
    contentDigest: sha256(raw)
  };
};

const writeCouncilFileAtomic = async (filePath, record) => {
  const payload = {
    schemaVersion: '1.0',
    id: record.id,
    name: record.name,
    description: record.description,
    matches: record.matches,
    rounds: record.rounds,
    modelDiversity: record.modelDiversity,
    ...(record.modelIds?.length ? { modelIds: record.modelIds } : {}),
    ...(record.chairModelId ? { chairModelId: record.chairModelId } : {}),
    ...(record.chairModelTier ? { chairModelTier: record.chairModelTier } : {}),
    enabled: record.enabled,
    experts: record.experts,
    createdAtMs: record.createdAtMs,
    updatedAtMs: record.updatedAtMs
  };
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  const bytes = Buffer.byteLength(serialized, 'utf8');
  if (bytes > MAX_COUNCIL_FILE_BYTES) {
    throw new CouncilStoreError('COUNCIL_TOO_LARGE', `council definition exceeds ${MAX_COUNCIL_FILE_BYTES} bytes`);
  }
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmpPath, serialized, 'utf8');
  try {
    await rename(tmpPath, filePath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
  return {
    ...record,
    path: filePath,
    bytes,
    contentDigest: sha256(serialized)
  };
};

export async function listUserCouncils(councilsDir, { includeDisabled = true } = {}) {
  if (typeof councilsDir !== 'string' || !councilsDir.trim()) return [];
  let entries;
  try {
    entries = await readdir(councilsDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  const councils = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const rawId = entry.name.slice(0, -'.json'.length);
    let id;
    try {
      id = validateCouncilId(rawId);
    } catch {
      continue;
    }
    try {
      const record = await readCouncilFile(councilsDir, id);
      if (!record) continue;
      if (!includeDisabled && record.enabled === false) continue;
      councils.push(record);
    } catch {
      // Skip corrupt/unreadable individual council files so other councils remain usable.
    }
    if (councils.length >= MAX_USER_COUNCILS) break;
  }
  councils.sort((a, b) => a.id.localeCompare(b.id));
  return councils;
}

export async function getUserCouncil(councilsDir, rawId) {
  const id = validateCouncilId(rawId);
  return readCouncilFile(councilsDir, id);
}

export async function createUserCouncil(councilsDir, input, { overwrite = false } = {}) {
  const record = normalizeCouncilRecord(input);
  const existingList = await listUserCouncils(councilsDir, { includeDisabled: true });
  const existing = existingList.find((item) => item.id === record.id);
  if (existing && !overwrite) {
    throw new CouncilStoreError('COUNCIL_ALREADY_EXISTS', `council "${record.id}" already exists; pass overwrite=true or use council.update`);
  }
  if (!existing && existingList.length >= MAX_USER_COUNCILS) {
    throw new CouncilStoreError('COUNCIL_LIMIT_EXCEEDED', `maximum of ${MAX_USER_COUNCILS} custom councils reached`);
  }
  const { filePath } = await resolveCouncilFilePath(councilsDir, record.id, { ensureRoot: true });
  const saved = await writeCouncilFileAtomic(filePath, {
    ...record,
    createdAtMs: existing?.createdAtMs ?? record.createdAtMs
  });
  return {
    council: saved,
    overwritten: Boolean(existing)
  };
}

export async function updateUserCouncil(councilsDir, rawId, patch) {
  const id = validateCouncilId(rawId);
  const existing = await readCouncilFile(councilsDir, id);
  if (!existing) {
    throw new CouncilStoreError('COUNCIL_NOT_FOUND', `council "${id}" not found`);
  }
  const updated = normalizeCouncilRecord({ ...patch, id }, { id, existing });
  const { filePath } = await resolveCouncilFilePath(councilsDir, id, { ensureRoot: true });
  const saved = await writeCouncilFileAtomic(filePath, updated);
  return { council: saved };
}

export async function deleteUserCouncil(councilsDir, rawId) {
  const id = validateCouncilId(rawId);
  const existing = await readCouncilFile(councilsDir, id);
  if (!existing) {
    throw new CouncilStoreError('COUNCIL_NOT_FOUND', `council "${id}" not found`);
  }
  const { filePath } = await resolveCouncilFilePath(councilsDir, id, { ensureRoot: false });
  await unlink(filePath);
  return { deleted: true, council: existing };
}

/**
 * Convert enabled custom Expert Councils into governed role-workflow manifests
 * so users can trigger them automatically via keywords or explicitly via
 * `$<council-id>` / `/<council-id>`.
 */
export async function loadUserCouncilManifests(councilsDir) {
  const councils = await listUserCouncils(councilsDir, { includeDisabled: false });
  if (councils.length === 0) return [];
  const manifest = pluginManifest(USER_COUNCILS_PLUGIN_ID, 'User Expert Councils', 'skill', []);
  manifest.contributions = councils.map((council) => {
    const expertRoster = council.experts
      .map((e, i) => `${i + 1}. ${e.name} (${e.role}): ${e.lens.slice(0, 140)}`)
      .join('\n');
    const instructions = [
      `Saved custom Expert Council "${council.name}" (id="${council.id}"):`,
      `${council.description}`,
      `To run this saved council, call council.convene({ preset: "${council.id}", topic: "<concise topic>", context?: "...", questions?: [...], focusPaths?: [...] }).`,
      `Configured defaults: rounds=${council.rounds}, modelDiversity=${council.modelDiversity}${council.modelIds?.length ? `, modelIds=[${council.modelIds.join(', ')}]` : ''}.`,
      `Expert roster:\n${expertRoster}`,
      'Present the Chair DecisionPacket transparently with verdict, consensus, disagreements/minority objections, risks, recommended actions, and verification probes.'
    ].join('\n').slice(0, 3900);
    return {
      id: council.id,
      type: 'skill',
      capabilities: [],
      permissions: [],
      permissionCeiling: 'OBSERVE',
      workflow: {
        roles: ['planner', 'executor', 'critic'],
        ...(council.matches.length > 0 ? { matches: [...council.matches] } : {}),
        instructions
      }
    };
  });
  return [manifest];
}
