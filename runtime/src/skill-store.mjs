import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pluginManifest } from './plugins/registry.mjs';
import { hasPolicyHijackContent, hasSensitiveSecretContent } from './content-anti-poisoning.mjs';

export const USER_SKILLS_PLUGIN_ID = 'user-skills';
export const SKILL_FILENAME = 'SKILL.md';
export const SKILL_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/u;
export const SKILL_ROLES = Object.freeze(['planner', 'executor', 'critic']);
export const MAX_SKILL_FILE_BYTES = 64 * 1024;
export const MAX_SKILL_NAME_CHARS = 120;
export const MAX_SKILL_DESCRIPTION_CHARS = 500;
export const MAX_SKILL_INSTRUCTIONS_CHARS = 4000;
export const MAX_SKILL_MATCHES = 32;
export const MAX_SKILL_MATCH_TERM_CHARS = 80;
export const MAX_USER_SKILLS = 128;

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

export class SkillStoreError extends Error {
  constructor(code, message = code) {
    super(message && message !== code ? `${code}: ${message}` : code);
    this.name = 'SkillStoreError';
    this.code = code;
  }
}

const sha256 = (value) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

const normalizeLineEndings = (value) => String(value ?? '').replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n');

const assertSafeText = (value, code, label, maxLen, { allowEmpty = false, allowMultiline = false } = {}) => {
  if (typeof value !== 'string') throw new SkillStoreError(code, `${label} must be a string`);
  const normalized = normalizeLineEndings(value);
  if (CONTROL_CHARS_RE.test(normalized)) {
    throw new SkillStoreError(code, `${label} contains unsupported control characters`);
  }
  const trimmed = allowMultiline ? normalized.trim() : normalized.replace(/\s+/gu, ' ').trim();
  if (!allowEmpty && !trimmed) throw new SkillStoreError(code, `${label} cannot be empty`);
  if (trimmed.length > maxLen) {
    throw new SkillStoreError(code, `${label} exceeds ${maxLen} characters`);
  }
  return trimmed;
};

export function validateSkillId(rawId) {
  if (typeof rawId !== 'string') throw new SkillStoreError('SKILL_ID_INVALID', 'skill id must be a string');
  const id = rawId.trim().toLowerCase();
  if (!SKILL_ID_PATTERN.test(id)) {
    throw new SkillStoreError(
      'SKILL_ID_INVALID',
      'skill id must be 2-64 chars of lowercase letters, digits, hyphens, or underscores, starting with a letter or digit'
    );
  }
  return id;
}

export function slugifySkillId(input) {
  const raw = String(input ?? '').trim().toLowerCase();
  const ascii = raw
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^[-_]+|[-_]+$/gu, '')
    .replace(/-{2,}/gu, '-')
    .slice(0, 64);
  if (SKILL_ID_PATTERN.test(ascii)) return ascii;
  const hash = createHash('sha256').update(raw || 'skill').digest('hex').slice(0, 10);
  return `skill-${hash}`;
}

const normalizeMatches = (rawMatches) => {
  if (rawMatches === undefined || rawMatches === null) return [];
  const list = typeof rawMatches === 'string'
    ? rawMatches.split(/[,，;\n]+/u)
    : Array.isArray(rawMatches) ? rawMatches : null;
  if (!list) throw new SkillStoreError('SKILL_MATCHES_INVALID', 'matches must be an array of trigger phrases');
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (typeof item !== 'string') throw new SkillStoreError('SKILL_MATCHES_INVALID', 'every match term must be a string');
    const clean = item.replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ').replace(/\s+/gu, ' ').trim();
    if (!clean) continue;
    if (clean.length < 2 || clean.length > MAX_SKILL_MATCH_TERM_CHARS) {
      throw new SkillStoreError(
        'SKILL_MATCHES_INVALID',
        `match term "${clean.slice(0, 32)}" must be 2-${MAX_SKILL_MATCH_TERM_CHARS} characters`
      );
    }
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(clean);
    }
  }
  if (out.length > MAX_SKILL_MATCHES) {
    throw new SkillStoreError('SKILL_MATCHES_INVALID', `matches cannot exceed ${MAX_SKILL_MATCHES} terms`);
  }
  return out;
};

const normalizeRoles = (rawRoles) => {
  if (rawRoles === undefined || rawRoles === null) return [...SKILL_ROLES];
  const list = typeof rawRoles === 'string'
    ? rawRoles.split(/[,，\s]+/u).filter(Boolean)
    : Array.isArray(rawRoles) ? rawRoles : null;
  if (!list || list.length === 0) {
    throw new SkillStoreError('SKILL_ROLES_INVALID', `roles must be a non-empty subset of ${SKILL_ROLES.join(', ')}`);
  }
  const unique = [];
  for (const raw of list) {
    const role = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!SKILL_ROLES.includes(role)) {
      throw new SkillStoreError('SKILL_ROLES_INVALID', `unsupported role "${String(raw)}"`);
    }
    if (!unique.includes(role)) unique.push(role);
  }
  return unique;
};

const normalizeEnabled = (rawEnabled, fallback = true) => {
  if (rawEnabled === undefined || rawEnabled === null) return fallback;
  if (typeof rawEnabled === 'boolean') return rawEnabled;
  if (typeof rawEnabled === 'string') {
    const lower = rawEnabled.trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
  }
  throw new SkillStoreError('SKILL_ENABLED_INVALID', 'enabled must be a boolean');
};

const parseYamlScalar = (raw, extraLines = []) => {
  const value = String(raw ?? '').trim();
  if (/^[>|][+-]?$/u.test(value)) {
    const indent = extraLines.find((line) => line.trim())?.match(/^(\s+)/u)?.[1]?.length ?? 0;
    const stripped = extraLines.map((line) => (indent > 0 && line.length >= indent ? line.slice(indent) : line.trimStart()));
    return stripped.join(value[0] === '>' ? ' ' : '\n').trim();
  }
  const scalar = [value, ...extraLines.map((line) => line.trim())].filter(Boolean).join(' ').trim();
  if (!scalar) return '';
  if (scalar.startsWith('"')) {
    const match = /^("(?:[^"\\]|\\.)*")(?:\s+#.*)?$/u.exec(scalar);
    if (!match) throw new SkillStoreError('SKILL_FRONTMATTER_INVALID', 'invalid double-quoted YAML scalar');
    return JSON.parse(match[1]).trim();
  }
  if (scalar.startsWith("'")) {
    const match = /^'((?:[^']|'')*)'(?:\s+#.*)?$/u.exec(scalar);
    if (!match) throw new SkillStoreError('SKILL_FRONTMATTER_INVALID', 'invalid single-quoted YAML scalar');
    return match[1].replace(/''/gu, "'").trim();
  }
  if (scalar.startsWith('#')) return '';
  return scalar.replace(/\s+#.*$/u, '').trim();
};

const parseYamlList = (raw, extraLines = []) => {
  const inline = String(raw ?? '').trim();
  if (inline.startsWith('[') && inline.endsWith(']')) {
    const inner = inline.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let current = '';
    let quote = null;
    let escaped = false;
    for (const ch of inner) {
      if (escaped) {
        current += ch;
        escaped = false;
        continue;
      }
      if (quote === '"' && ch === '\\') {
        current += ch;
        escaped = true;
        continue;
      }
      if (quote) {
        current += ch;
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        current += ch;
        continue;
      }
      if (ch === ',') {
        if (current.trim()) items.push(parseYamlScalar(current));
        current = '';
        continue;
      }
      current += ch;
    }
    if (current.trim()) items.push(parseYamlScalar(current));
    return items.filter(Boolean);
  }
  if (inline && !inline.startsWith('#')) {
    return inline.split(/[,，]+/u).map((part) => parseYamlScalar(part)).filter(Boolean);
  }
  const items = [];
  for (const line of extraLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^-\s+(.*)$/u.exec(trimmed);
    if (!match) throw new SkillStoreError('SKILL_FRONTMATTER_INVALID', `invalid YAML list item: ${trimmed.slice(0, 60)}`);
    items.push(parseYamlScalar(match[1]));
  }
  return items.filter(Boolean);
};

const formatYamlString = (value) => JSON.stringify(String(value ?? ''));

export function formatSkillMarkdown(skill) {
  const normalized = normalizeSkillRecord(skill);
  const lines = [
    '---',
    `name: ${formatYamlString(normalized.name)}`,
    `description: ${formatYamlString(normalized.description)}`
  ];
  if (normalized.matches.length > 0) {
    lines.push('matches:');
    for (const term of normalized.matches) {
      lines.push(`  - ${formatYamlString(term)}`);
    }
  }
  if (normalized.roles.length !== SKILL_ROLES.length
    || normalized.roles.some((role, idx) => role !== SKILL_ROLES[idx])) {
    lines.push('roles:');
    for (const role of normalized.roles) {
      lines.push(`  - ${formatYamlString(role)}`);
    }
  }
  if (normalized.enabled === false) {
    lines.push('enabled: false');
  }
  lines.push('---', '', normalized.instructions, '');
  const text = lines.join('\n');
  if (Buffer.byteLength(text, 'utf8') > MAX_SKILL_FILE_BYTES) {
    throw new SkillStoreError('SKILL_TOO_LARGE', `SKILL.md exceeds ${MAX_SKILL_FILE_BYTES} bytes`);
  }
  return text;
}

export function normalizeSkillRecord(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SkillStoreError('SKILL_INVALID', 'skill definition must be an object');
  }
  const rawName = input.name !== undefined ? input.name : input.id;
  const name = assertSafeText(rawName, 'SKILL_NAME_INVALID', 'name', MAX_SKILL_NAME_CHARS);
  const id = input.id !== undefined && String(input.id).trim() !== ''
    ? validateSkillId(input.id)
    : slugifySkillId(name);
  const description = assertSafeText(
    input.description,
    'SKILL_DESCRIPTION_INVALID',
    'description',
    MAX_SKILL_DESCRIPTION_CHARS
  );
  const instructions = assertSafeText(
    input.instructions ?? input.body,
    'SKILL_INSTRUCTIONS_INVALID',
    'instructions',
    MAX_SKILL_INSTRUCTIONS_CHARS,
    { allowMultiline: true }
  );
  const matches = normalizeMatches(input.matches);
  const roles = normalizeRoles(input.roles);
  const enabled = normalizeEnabled(input.enabled, true);
  const checkedFields = [name, description, instructions, ...matches];
  if (checkedFields.some((field) => hasSensitiveSecretContent(field))) {
    throw new SkillStoreError(
      'SKILL_SENSITIVE_CONTENT',
      'skill contains credentials, private keys, or secret tokens'
    );
  }
  if (checkedFields.some((field) => hasPolicyHijackContent(field))) {
    throw new SkillStoreError(
      'SKILL_POLICY_HIJACK_CONTENT',
      'skill contains policy-hijack instructions attempting to bypass approval or safety gates'
    );
  }
  return { id, name, description, matches, roles, enabled, instructions };
}

export function parseSkillMarkdown(source, { fallbackId } = {}) {
  if (typeof source !== 'string') {
    throw new SkillStoreError('SKILL_MARKDOWN_INVALID', 'SKILL.md content must be a UTF-8 string');
  }
  if (Buffer.byteLength(source, 'utf8') > MAX_SKILL_FILE_BYTES) {
    throw new SkillStoreError('SKILL_TOO_LARGE', `SKILL.md exceeds ${MAX_SKILL_FILE_BYTES} bytes`);
  }
  const text = normalizeLineEndings(source);
  if (CONTROL_CHARS_RE.test(text)) {
    throw new SkillStoreError('SKILL_MARKDOWN_INVALID', 'SKILL.md contains unsupported control characters');
  }
  const lines = text.split('\n');
  if (!lines.length || lines[0].trimEnd() !== '---') {
    throw new SkillStoreError('SKILL_FRONTMATTER_MISSING', 'SKILL.md must begin with a YAML frontmatter block (---)');
  }
  let cursor = 1;
  const meta = {};
  while (cursor < lines.length && lines[cursor].trimEnd() !== '---') {
    const line = lines[cursor++];
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([a-zA-Z][a-zA-Z0-9_-]*):(?:\s*(.*))?$/u.exec(line);
    if (!match) {
      throw new SkillStoreError('SKILL_FRONTMATTER_INVALID', `invalid frontmatter line: ${line.slice(0, 60)}`);
    }
    const key = match[1].toLowerCase();
    const rest = match[2] ?? '';
    const extra = [];
    while (cursor < lines.length && lines[cursor].trimEnd() !== '---' && (/^\s/u.test(lines[cursor]) || !lines[cursor])) {
      extra.push(lines[cursor++]);
    }
    if (key in meta) {
      throw new SkillStoreError('SKILL_FRONTMATTER_DUPLICATE', `duplicate frontmatter key "${key}"`);
    }
    if (key === 'matches' || key === 'triggers' || key === 'roles') {
      meta[key] = parseYamlList(rest, extra);
    } else if (key === 'enabled') {
      meta.enabled = parseYamlScalar(rest, extra);
    } else if (key === 'name' || key === 'description' || key === 'id') {
      meta[key] = parseYamlScalar(rest, extra);
    }
    // Ignore unrecognized extra frontmatter metadata safely for compatibility with external SKILL.md files.
  }
  if (cursor >= lines.length || lines[cursor].trimEnd() !== '---') {
    throw new SkillStoreError('SKILL_FRONTMATTER_UNCLOSED', 'SKILL.md frontmatter is missing closing ---');
  }
  const instructions = lines.slice(cursor + 1).join('\n').trim();
  return normalizeSkillRecord({
    id: fallbackId ?? meta.id ?? (meta.name ? slugifySkillId(meta.name) : undefined),
    name: meta.name,
    description: meta.description,
    matches: meta.matches ?? meta.triggers ?? [],
    roles: meta.roles,
    enabled: meta.enabled,
    instructions
  });
}

const insideDir = (rootDir, targetPath) => {
  const rel = relative(rootDir, targetPath);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel);
};

async function resolveSafeRoot(skillsDir, { create = false } = {}) {
  if (typeof skillsDir !== 'string' || !skillsDir.trim()) {
    throw new SkillStoreError('SKILLS_DIR_REQUIRED', 'skills directory path is required');
  }
  const resolved = resolve(skillsDir);
  try {
    const info = await lstat(resolved);
    if (info.isSymbolicLink()) throw new SkillStoreError('SKILLS_DIR_UNSAFE', 'skills directory cannot be a symlink');
    if (!info.isDirectory()) throw new SkillStoreError('SKILLS_DIR_UNSAFE', 'skills path is not a directory');
    return await realpath(resolved);
  } catch (error) {
    if (error instanceof SkillStoreError) throw error;
    if (error?.code !== 'ENOENT') throw error;
    if (!create) return undefined;
    await mkdir(resolved, { recursive: true });
    return await realpath(resolved);
  }
}

async function resolveSkillPaths(skillsDir, id, { createRoot = false } = {}) {
  const validId = validateSkillId(id);
  const root = await resolveSafeRoot(skillsDir, { create: createRoot });
  if (!root) return undefined;
  const dir = resolve(root, validId);
  const filePath = resolve(dir, SKILL_FILENAME);
  if (!insideDir(root, dir) || !insideDir(root, filePath)) {
    throw new SkillStoreError('SKILL_PATH_UNSAFE', 'skill path escapes skills root');
  }
  return { root, id: validId, dir, filePath };
}

async function readSkillFromFile(root, id, filePath) {
  const dirInfo = await lstat(resolve(root, id));
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
    throw new SkillStoreError('SKILL_PATH_UNSAFE', `skill directory "${id}" is invalid`);
  }
  const fileInfo = await lstat(filePath);
  if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) {
    throw new SkillStoreError('SKILL_PATH_UNSAFE', `skill file "${id}/${SKILL_FILENAME}" is invalid`);
  }
  if (fileInfo.size > MAX_SKILL_FILE_BYTES) {
    throw new SkillStoreError('SKILL_TOO_LARGE', `skill "${id}" exceeds ${MAX_SKILL_FILE_BYTES} bytes`);
  }
  const raw = await readFile(filePath, 'utf8');
  const parsed = parseSkillMarkdown(raw, { fallbackId: id });
  return {
    ...parsed,
    id,
    ref: `${USER_SKILLS_PLUGIN_ID}:${id}`,
    source: 'user',
    path: `skills/${id}/${SKILL_FILENAME}`,
    absolutePath: filePath,
    contentDigest: sha256(Buffer.from(raw, 'utf8')),
    bytes: Buffer.byteLength(raw, 'utf8'),
    updatedAtMs: Math.round(fileInfo.mtimeMs)
  };
}

async function atomicWriteUtf8(filePath, text) {
  const tempPath = `${filePath}.tmp.${randomUUID()}`;
  try {
    await writeFile(tempPath, text, { encoding: 'utf8', flag: 'wx' });
    await rename(tempPath, filePath);
  } catch (error) {
    await unlink(tempPath).catch(() => {});
    throw error;
  }
}

export async function listUserSkills(skillsDir, { includeDisabled = true } = {}) {
  const root = await resolveSafeRoot(skillsDir, { create: false });
  if (!root) return [];
  const entries = await readdir(root, { withFileTypes: true });
  const skills = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (!SKILL_ID_PATTERN.test(entry.name)) continue;
    const filePath = join(root, entry.name, SKILL_FILENAME);
    try {
      const skill = await readSkillFromFile(root, entry.name, filePath);
      if (!includeDisabled && skill.enabled === false) continue;
      skills.push(skill);
    } catch {
      // Skip malformed/unreadable directories rather than breaking unrelated tasks.
    }
    if (skills.length >= MAX_USER_SKILLS) break;
  }
  skills.sort((left, right) => left.id.localeCompare(right.id));
  return skills;
}

export async function getUserSkill(skillsDir, id) {
  const paths = await resolveSkillPaths(skillsDir, id, { createRoot: false });
  if (!paths) return undefined;
  try {
    return await readSkillFromFile(paths.root, paths.id, paths.filePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function createUserSkill(skillsDir, spec, { overwrite = false } = {}) {
  const normalized = normalizeSkillRecord(spec);
  const paths = await resolveSkillPaths(skillsDir, normalized.id, { createRoot: true });
  let exists = false;
  try {
    await stat(paths.filePath);
    exists = true;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  if (exists && !overwrite) {
    throw new SkillStoreError('SKILL_ALREADY_EXISTS', `skill "${normalized.id}" already exists; use skill.update or pass overwrite=true`);
  }
  const existing = await listUserSkills(skillsDir, { includeDisabled: true });
  if (!exists && existing.length >= MAX_USER_SKILLS) {
    throw new SkillStoreError('SKILL_LIMIT_REACHED', `maximum of ${MAX_USER_SKILLS} user skills reached`);
  }
  await mkdir(paths.dir, { recursive: true });
  const dirInfo = await lstat(paths.dir);
  if (dirInfo.isSymbolicLink() || !dirInfo.isDirectory()) {
    throw new SkillStoreError('SKILL_PATH_UNSAFE', `skill directory "${normalized.id}" is invalid`);
  }
  const markdown = formatSkillMarkdown(normalized);
  await atomicWriteUtf8(paths.filePath, markdown);
  const saved = await readSkillFromFile(paths.root, paths.id, paths.filePath);
  return { skill: saved, markdown, overwritten: exists };
}

export async function updateUserSkill(skillsDir, id, patch = {}) {
  const validId = validateSkillId(id);
  const existing = await getUserSkill(skillsDir, validId);
  if (!existing) {
    throw new SkillStoreError('SKILL_NOT_FOUND', `user skill "${validId}" not found`);
  }
  const merged = normalizeSkillRecord({
    id: validId,
    name: patch.name !== undefined ? patch.name : existing.name,
    description: patch.description !== undefined ? patch.description : existing.description,
    matches: patch.matches !== undefined ? patch.matches : existing.matches,
    roles: patch.roles !== undefined ? patch.roles : existing.roles,
    enabled: patch.enabled !== undefined ? patch.enabled : existing.enabled,
    instructions: patch.instructions !== undefined
      ? patch.instructions
      : (patch.body !== undefined ? patch.body : existing.instructions)
  });
  const paths = await resolveSkillPaths(skillsDir, validId, { createRoot: true });
  const markdown = formatSkillMarkdown(merged);
  await atomicWriteUtf8(paths.filePath, markdown);
  const saved = await readSkillFromFile(paths.root, paths.id, paths.filePath);
  return { skill: saved, markdown };
}

export async function deleteUserSkill(skillsDir, id) {
  const paths = await resolveSkillPaths(skillsDir, id, { createRoot: false });
  if (!paths) throw new SkillStoreError('SKILL_NOT_FOUND', `user skill "${id}" not found`);
  const existing = await getUserSkill(skillsDir, paths.id);
  if (!existing) throw new SkillStoreError('SKILL_NOT_FOUND', `user skill "${paths.id}" not found`);
  await rm(paths.dir, { recursive: true, force: false });
  return { deleted: true, skill: existing };
}

export async function importUserSkillFromMarkdown(skillsDir, { markdown, id, overwrite = false } = {}) {
  const parsed = parseSkillMarkdown(markdown, { fallbackId: id ? validateSkillId(id) : undefined });
  return createUserSkill(skillsDir, parsed, { overwrite });
}

export function userSkillToContribution(skill) {
  const normalized = normalizeSkillRecord(skill);
  const header = `${normalized.name} — ${normalized.description}`;
  const combined = `${header}\n\n${normalized.instructions}`;
  const instructions = combined.length <= MAX_SKILL_INSTRUCTIONS_CHARS
    ? combined
    : normalized.instructions.slice(0, MAX_SKILL_INSTRUCTIONS_CHARS);
  return {
    id: normalized.id,
    type: 'skill',
    name: normalized.name,
    description: normalized.description,
    capabilities: [],
    permissions: [],
    permissionCeiling: 'OBSERVE',
    workflow: {
      roles: [...normalized.roles],
      ...(normalized.matches.length > 0 ? { matches: [...normalized.matches] } : {}),
      instructions
    }
  };
}

const tokenizeSkillText = (value) => {
  const lower = String(value ?? '').toLowerCase();
  const latin = lower.match(/[a-z0-9][a-z0-9._-]{1,}/gu) ?? [];
  const hanRuns = lower.match(/\p{Script=Han}{2,}/gu) ?? [];
  const hanBigrams = [];
  for (const run of hanRuns) {
    if (run.length <= 4) hanBigrams.push(run);
    for (let i = 0; i < run.length - 1; i += 1) {
      hanBigrams.push(run.slice(i, i + 2));
    }
  }
  return [...new Set([...latin, ...hanBigrams])];
};

export function rankMatchingSkills(skills = [], { prompt = '', role = 'executor', limit = 4 } = {}) {
  const query = String(prompt ?? '').trim();
  if (!query || !Array.isArray(skills) || !skills.length) return [];
  const lowerQuery = query.toLowerCase();
  const queryTokens = new Set(tokenizeSkillText(lowerQuery));
  const scored = [];
  for (const skill of skills) {
    if (!skill || skill.enabled === false) continue;
    if (role && Array.isArray(skill.roles) && skill.roles.length > 0 && !skill.roles.includes(role)) continue;
    let score = 0;
    const matchedTerms = [];
    for (const term of Array.isArray(skill.matches) ? skill.matches : []) {
      const lowerTerm = String(term ?? '').trim().toLowerCase();
      if (!lowerTerm) continue;
      if (lowerQuery.includes(lowerTerm)) {
        score += 10;
        matchedTerms.push(term);
      } else {
        const termTokens = tokenizeSkillText(lowerTerm);
        const hits = termTokens.filter((token) => queryTokens.has(token)).length;
        if (hits > 0 && hits >= Math.ceil(termTokens.length * 0.6)) {
          score += 4;
          matchedTerms.push(term);
        }
      }
    }
    const nameTokens = tokenizeSkillText(skill.name);
    for (const token of nameTokens) {
      if (queryTokens.has(token)) score += 3;
    }
    const descTokens = tokenizeSkillText(skill.description);
    let descHits = 0;
    for (const token of descTokens) {
      if (queryTokens.has(token)) descHits += 1;
    }
    score += Math.min(6, descHits * 1.5);
    if (score >= 4) {
      scored.push({ skill, score, matchedTerms: [...new Set(matchedTerms)] });
    }
  }
  return scored
    .sort((a, b) => b.score - a.score || String(a.skill.id ?? '').localeCompare(String(b.skill.id ?? '')))
    .slice(0, Math.max(1, Math.min(12, Number(limit) || 4)));
}

export async function loadUserSkillManifests(skillsDir) {
  if (!skillsDir) return [];
  const skills = await listUserSkills(skillsDir, { includeDisabled: false }).catch(() => []);
  if (skills.length === 0) return [];
  return [{
    ...pluginManifest(USER_SKILLS_PLUGIN_ID, 'User Created Skills', 'skill', []),
    contributions: skills.map(userSkillToContribution)
  }];
}
