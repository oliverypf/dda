import { withWorkspaceIoTimeout } from '../workspace-io-timeout.mjs';
import { classifySymbolOccurrencesInContent, extractCodeStructure, findSymbolDefinitions, resolveWorkspaceImportPath } from '../code-structure.mjs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { open, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { MAX_PE_HEADER_OFFSET, MAX_PE_HEADER_READ_BYTES } from '../binary-inspection-contract.mjs';
import { resolve, relative, sep, isAbsolute, join, extname } from 'node:path';
import { cordisPlugin } from './cordis-plugin.mjs';
import { resolveAuthorizedPath } from '../filesystem-access.mjs';
import { preferMappedPath } from '../platform/workspace-path.mjs';
import { MAX_PPTX_BYTES, readPptxMetadataFromFileHandle } from '../decision/pptx-metadata.mjs';
import { classifyToolFailure } from '../tool-outcome.mjs';

const MAX_ENTRIES = 200;
// UNC workspaces can spend several seconds resolving real paths and reading
// metadata even when the same tree is fast from a local drive. Keep the
// operator override, but give the default snapshot enough time to finish
// without collapsing the useful I/O error into WORKSPACE_SNAPSHOT_FAILED.
const LIST_TIMEOUT_MS = (() => { const raw = Number(process.env.DDA_WORKSPACE_TIMEOUT_MS); return Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 60000; })();
const withTimeout = (promise, label) => withWorkspaceIoTimeout(promise, label, LIST_TIMEOUT_MS);
const MAX_FILE_BYTES = 128 * 1024;
const MAX_READ_CHARS = MAX_FILE_BYTES;
const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;
const MAX_GREP_FILES = 2000;
const MAX_GREP_OUTPUT_CHARS = 24000;
const MAX_GREP_CONTEXT_LINES = 20;
const MAX_FIND_VISITED = 4000;
const MAX_OVERVIEW_VISITED = 4000;
const MAX_OVERVIEW_DIRS = 80;
const MAX_OVERVIEW_LINE_COUNT_PATHS = 20;
const MAX_OVERVIEW_LINE_COUNT_BYTES = 2 * 1024 * 1024;
const MAX_GIT_LOG_LIMIT = 30;
const MAX_GIT_STATUS_ENTRIES = 60;
const MAX_GIT_COMMIT_FILES = 12;
const MAX_GIT_DIFF_CONTEXT_LINES = 15;
const MAX_GIT_DIFF_CHARS = 48_000;
const MAX_GIT_DIFF_FILES = 60;
const MAX_GIT_DIFF_PATCH_PATHS = 40;
const GIT_REF_RE = /^[A-Za-z0-9._/~^-]{1,80}$/u;
const MAX_GREP_QUERIES = 8;
const MAX_GREP_QUERY_TERM_CHARS = 256;
const REGEX_METACHAR_HINT_RE = /(?:\\[sbdwSBDW]|\.\*|\.\+|\[\^?[^\]]+\]|\([^)]+\)|(?<!\|)\|(?!\|))/u;
const GREP_SOURCE_DIRS = new Set([
  'src', 'runtime', 'packages', 'entry', 'desktop', 'linux-cli',
  'lib', 'app', 'core', 'services', 'plugins', 'host', 'decision', 'kernel', 'platform'
]);
const GREP_TEST_DIRS = new Set(['test', 'tests', '__tests__', 'spec', 'specs', 'ohtest']);
const GREP_DOC_DIRS = new Set(['docs', 'doc', 'artifacts', 'test_data', 'fixtures', 'examples']);
const GREP_SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|ets|rs|py|go|java|kt|swift|cs|c|cc|cpp|h|hpp|rb|php|sh)$/iu;
const GREP_DOC_EXT_RE = /\.(?:md|markdown|html?|srt|txt|rst|org|pptx?|docx?|pdf)$/iu;
const MAX_GIT_SUMMARY_MONTHS = 24;
const MAX_GIT_SUMMARY_AREAS = 12;
const MAX_OVERVIEW_PLANNING_DOCS = 20;
const MAX_GIT_OUTPUT_BYTES = 512 * 1024;
const GIT_READONLY_TIMEOUT_MS = 10_000;
const GIT_ISO_DATE_RE = /^\d{4}-\d{2}(?:-\d{2})?$/u;
const PLANNING_DOC_EXT_RE = /\.(?:md|markdown|txt|rst|org)$/iu;
const PLANNING_DOC_NAME_RE = /(?:^|\/)(?:roadmap|changelog|todo|todos|backlog|milestones?|status|progress|summary|review|retrospective|annual|sp[-_]?bp|next[-_]?year|planning|plan|gaps?|acceptance|design[-_]?index|feature[-_]?implementation[-_]?gaps)[^/]*$|\/adr\/[^/]+$|(?:规划|总结|复盘|路线图|进度|计划|差距|验收|设计|待办)/iu;
const KEY_ENTRY_FILE_NAMES = new Set([
  'package.json',
  'cargo.toml',
  'tauri.conf.json',
  'readme.md',
  'agents.md',
  'pyproject.toml',
  'go.mod',
  'build-profile.json5',
  'oh-package.json5',
  'index.mjs',
  'index.js',
  'index.ts',
  'index.ets',
  'main.ts',
  'main.rs',
  'lib.rs',
  'app.ts',
  'app.tsx'
]);
const safeGitReadEnv = () => {
  const env = {};
  for (const key of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA']) {
    if (typeof process.env[key] === 'string') env[key] = process.env[key];
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.GIT_OPTIONAL_LOCKS = '0';
  env.GIT_CONFIG_NOSYSTEM = '1';
  return env;
};
const runReadOnlyGit = (cwd, args, { timeoutMs = GIT_READONLY_TIMEOUT_MS, maxBytes = MAX_GIT_OUTPUT_BYTES } = {}) => new Promise((resolveResult, reject) => {
  const command = process.platform === 'win32' ? 'git.exe' : 'git';
  let child;
  try {
    child = spawn(command, args, {
      cwd,
      env: safeGitReadEnv(),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
  } catch {
    reject(new Error('WORKSPACE_GIT_UNAVAILABLE'));
    return;
  }
  let stdout = Buffer.alloc(0);
  let stderr = Buffer.alloc(0);
  let truncated = false;
  let timedOut = false;
  let settled = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try { child.kill(); } catch { /* process may already be closed */ }
  }, timeoutMs);
  child.stdout.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (stdout.byteLength + buf.byteLength > maxBytes) {
      const remaining = Math.max(0, maxBytes - stdout.byteLength);
      if (remaining > 0) stdout = Buffer.concat([stdout, buf.subarray(0, remaining)]);
      truncated = true;
      try { child.kill(); } catch { /* ignore */ }
      return;
    }
    stdout = Buffer.concat([stdout, buf]);
  });
  child.stderr.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (stderr.byteLength < 8192) {
      stderr = Buffer.concat([stderr, buf]).subarray(0, 8192);
    }
  });
  child.once('error', (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(new Error(error?.code === 'ENOENT' ? 'WORKSPACE_GIT_UNAVAILABLE' : 'WORKSPACE_GIT_FAILED'));
  });
  child.once('close', (exitCode) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (timedOut) {
      reject(new Error('WORKSPACE_GIT_TIMEOUT'));
      return;
    }
    resolveResult({
      exitCode: exitCode ?? 1,
      stdout: stdout.toString('utf8'),
      stderr: stderr.toString('utf8').trim(),
      truncated
    });
  });
});
const MAX_MATCH_PREVIEWS = 5;
const MATCH_PREVIEW_CHARS = 160;
const SENSITIVE_PATH = /(?:(^|[\\/])(?:\.env(?:\.[^\\/]+)?|\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.netrc|\.npmrc|\.pypirc|\.pgpass|\.git-credentials|credentials?(?:\.[^\\/]+)?|secrets?(?:\.[^\\/]+)?|tokens?(?:\.[^\\/]+)?|passwords?(?:\.[^\\/]+)?|private(?:\.[^\\/]+)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.[^\\/]+)?)(?:[\\/]|$)|\.(?:pem|key|p12|pfx|keystore|jks|asc|ppk)$)/iu;
const isGitMetadataPath = (value) => String(value ?? '').split(/[\\/]/u).some((part) => part.toLowerCase() === '.git');

const contractPath = (value) => value.split(sep).join('/');
const logWorkspaceFailure = (operation, requestedPath, root, error) => {
  const message = error instanceof Error ? error.message : String(error);
  const errorCode = typeof error?.code === 'string' && error.code
    ? error.code
    : (/^([A-Z][A-Z0-9_]+)/u.exec(message)?.[1] ?? 'WORKSPACE_ERROR');
  const outcomeClass = classifyToolFailure({ errorCode });
  const payload = { operation, requestedPath, root, error: message, outcomeClass };
  if (outcomeClass === 'EXPECTED_MISS') {
    if (process.env.DDA_DEBUG_WORKSPACE_PROBE === '1') console.debug('[workspace-probe]', payload);
  }
  else if (outcomeClass === 'BLOCKED') console.warn('[workspace-blocked]', payload);
  else console.error('[workspace-failure]', payload);
};



// Runtime stores are host-owned state, not project context. Keep comparisons
// separator-agnostic and case-insensitive on Windows so a store cannot become
// visible through an alternate spelling of the same path.
const pathKey = (value) => {
  const normalized = String(value ?? '').replace(/[\\/]+/g, '/').replace(/\/$/u, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
};

const sameOrChildPath = (base, candidate) => {
  const left = pathKey(base);
  const right = pathKey(candidate);
  return Boolean(left) && (left === right || right.startsWith(`${left}/`));
};

const inside = (root, candidate) => {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

const digest = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const mappedRealpath = async (value) => {
  const resolved = resolve(value);
  try {
    return preferMappedPath(await realpath(resolved));
  } catch (error) {
    // Windows network providers can report EBUSY for realpath(file) even
    // though stat/readFile can access the same path. Keep the resolved path
    // and let the caller validate it with stat instead of treating it as
    // missing or outside the workspace.
    if (error?.code === 'EBUSY') return preferMappedPath(resolved);
    throw error;
  }
};

const DISALLOWED_CONTROL_CHAR = /[\u0001-\u0008\u000b\u000e-\u001f\u007f]/u;
const DISALLOWED_CONTROL_CHAR_GLOBAL = /[\u0001-\u0008\u000b\u000e-\u001f\u007f]/gu;
// Minified JS/TS/CSS/JSON/map bundles (e.g. esbuild/webpack output in Electron
// apps) emit literal single-byte control characters inside string/regex
// literals instead of \xNN escapes while remaining valid UTF-8 source files.
// Allow sparse non-NUL control characters only on known source/bundle suffixes
// so binary blobs and corrupted logs still fail closed as WORKSPACE_BINARY_FILE.
const SPARSE_CONTROL_SOURCE_SUFFIX = /\.(?:[cm]?[jt]sx?|jsonc?|map|css|html?|svg)$/iu;
const MAX_SPARSE_CONTROL_RATIO = 0.01;
const MIN_SPARSE_CONTROL_FILE_CHARS = 256;

const hasDisallowedControls = (text, filePath = '') => {
  const stripped = stripVTControlCharacters(text);
  if (!DISALLOWED_CONTROL_CHAR.test(stripped)) return false;
  if (!SPARSE_CONTROL_SOURCE_SUFFIX.test(String(filePath ?? '')) || stripped.length < MIN_SPARSE_CONTROL_FILE_CHARS) {
    return true;
  }
  const matches = stripped.match(DISALLOWED_CONTROL_CHAR_GLOBAL);
  const count = matches ? matches.length : 0;
  return count / stripped.length > MAX_SPARSE_CONTROL_RATIO;
};

// PowerShell's default redirection writes UTF-16 LE with a BOM, while some
// Windows tools (e.g. NSIS Unicode installers writing install.log) omit the
// BOM. Detect BOM-less UTF-16 strictly via NUL-byte lane asymmetry before the
// NUL-byte check so genuine binary blobs still fail closed as WORKSPACE_BINARY_FILE.
const detectBomlessUtf16 = (bytes) => {
  if (!bytes || bytes.length < 4 || bytes.length % 2 !== 0) return undefined;
  const sampleLen = Math.min(bytes.length, 4096) & ~1;
  const pairs = sampleLen / 2;
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < sampleLen; i += 2) {
    const lo = bytes[i];
    const hi = bytes[i + 1];
    if (lo === 0 && hi === 0) return undefined;
    if (lo === 0) evenZero += 1;
    if (hi === 0) oddZero += 1;
  }
  const oddRatio = oddZero / pairs;
  const evenRatio = evenZero / pairs;
  if (oddRatio >= 0.3 && evenRatio < 0.05) return 'utf-16le';
  if (evenRatio >= 0.3 && oddRatio < 0.05) return 'utf-16be';
  return undefined;
};

const decodeUtf16 = (bytes, filePath = '') => {
  if (!bytes || bytes.length < 2 || bytes.length % 2 !== 0) return undefined;
  const little = bytes[0] === 0xff && bytes[1] === 0xfe;
  const big = bytes[0] === 0xfe && bytes[1] === 0xff;
  const hasBom = little || big;
  const encoding = hasBom ? (little ? 'utf-16le' : 'utf-16be') : detectBomlessUtf16(bytes);
  if (!encoding) return undefined;
  const body = hasBom ? bytes.subarray(2) : bytes;
  if (body.length === 0) return '';
  let text;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(body);
  } catch {
    return undefined;
  }
  if (/[\u0000]/u.test(text) || hasDisallowedControls(text, hasBom ? filePath : '')) return undefined;
  return text;
};

const decodeText = (bytes, filePath = '') => {
  const utf16 = decodeUtf16(bytes, filePath);
  if (utf16 !== undefined) return utf16;
  if (bytes.includes(0)) return undefined;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // The tool contract is based on file content, with a bounded allowance for
    // sparse literal control characters inside minified web/JS bundles.
    // Build logs may contain ANSI colors. Ignore recognized terminal sequences
    // only for classification; preserve the original text for digests and offsets.
    if (hasDisallowedControls(text, filePath)) return undefined;
    return text;
  } catch {
    return undefined;
  }
};

const normalizeRelativePath = (value) => {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > 512) {
    throw new Error('WORKSPACE_INVALID_PATH: path must be relative to the authorized workspace');
  }
  if (isAbsolute(value)) {
    throw new Error('WORKSPACE_PATH_FORBIDDEN: use a path relative to the authorized workspace, not a drive-letter or UNC absolute path');
  }
  const normalized = value.replace(/[\\/]+/g, sep);
  const parts = normalized.split(sep).filter(Boolean);
  if (parts.some((part) => part === '..' || part === '.')) throw new Error('WORKSPACE_INVALID_PATH');
  return parts.join(sep);
};

const MAX_OMITTED_DIRECTORIES = 64;
// These names are not descended into: their trees are large or generated.
// The directory itself is still reported as present. Hiding the name made
// agents treat node_modules, target, and dist as missing after a real build.
const IGNORED_SNAPSHOT_DIRS = new Set([
  'node_modules',
  'oh_modules',
  '.git',
  'target',
  'dist',
  '__pycache__',
  '.bitfun',
  '.codex-tmp',
  '.devin',
  '.deveco',
  '.hvigor',
  '.cxx',
  '.cache',
  '.workbuddy-ai',
  '.pytest_cache',
  '.turbo',
  '.next',
  'coverage'
]);

const PRIORITY_MANIFEST_NAMES = new Set([
  'package.json',
  'cargo.toml',
  'tauri.conf.json',
  'readme.md',
  'agents.md',
  'claude.md',
  'gemini.md',
  'pyproject.toml',
  'go.mod',
  'makefile',
  'cmakelists.txt',
  'build-profile.json5'
]);
const PER_DIR_IMMEDIATE_FILES = 16;

const isIgnoredSnapshotDir = (name) =>
  IGNORED_SNAPSHOT_DIRS.has(name) || /^target-[a-z0-9_-]+$/iu.test(name);

const snapshotChildRank = (entry) => {
  if (entry.name.startsWith('.')) return 3;
  if (entry.isFile() && PRIORITY_MANIFEST_NAMES.has(entry.name.toLowerCase())) return 0;
  if (entry.isDirectory()) return 1;
  return 2;
};

const sortSnapshotChildren = (children) =>
  children.sort((a, b) => {
    const rankDiff = snapshotChildRank(a) - snapshotChildRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  });

const grepChildRank = (entry) => {
  const lower = entry.name.toLowerCase();
  if (lower.startsWith('.')) return 6;
  if (entry.isDirectory()) {
    if (GREP_SOURCE_DIRS.has(lower)) return 0;
    if (GREP_TEST_DIRS.has(lower)) return 3;
    if (GREP_DOC_DIRS.has(lower)) return 5;
    return 1;
  }
  if (GREP_SOURCE_EXT_RE.test(lower)) return 2;
  if (GREP_DOC_EXT_RE.test(lower)) return 5;
  return 4;
};

const sortGrepChildren = (children) =>
  children.sort((a, b) => {
    const rankDiff = grepChildRank(a) - grepChildRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
  });

const countLinesBefore = (text, index) => {
  let count = 0;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1;
  }
  return count;
};

const countNewlinesInSlice = (text) => {
  const trimmed = text.endsWith('\n') ? text.slice(0, -1) : text;
  let count = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed.charCodeAt(i) === 10) count += 1;
  }
  return count;
};

const yieldEventLoop = () => new Promise((resolve) => setImmediate(resolve));

const compileGlobMatcher = (globPattern) => {
  const raw = String(globPattern ?? '').trim();
  if (!raw) return null;
  if (raw.length > 256) throw new Error('WORKSPACE_INVALID_GLOB');
  const normalized = raw.replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return null;
  const matchFullPath = normalized.includes('/');
  let regexSource = '^';
  for (let index = 0; index < normalized.length; index += 1) {
    const ch = normalized[index];
    if (ch === '*') {
      if (normalized[index + 1] === '*') {
        if (normalized[index + 2] === '/') {
          regexSource += '(?:.*/)?';
          index += 2;
        } else {
          regexSource += '.*';
          index += 1;
        }
      } else {
        regexSource += '[^/]*';
      }
    } else if (ch === '?') {
      regexSource += '[^/]';
    } else {
      regexSource += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  regexSource += '$';
  const regex = new RegExp(regexSource, 'iu');
  return (relPath) => {
    const target = matchFullPath ? relPath : (relPath.split('/').at(-1) ?? relPath);
    return regex.test(target);
  };
};

async function walk(root, initial, entries, isExcluded, omittedDirectories) {
  const queue = [initial];
  const deferredFiles = [];
  let visited = 0;
  while (queue.length > 0 && entries.length < MAX_ENTRIES) {
    const current = queue.shift();
    let children;
    try {
      children = await withTimeout(readdir(current, { withFileTypes: true }), 'readdir');
    } catch (error) {
      // UNC providers can briefly report a child directory as missing or busy
      // while it is being created, removed, or rehydrated. A stale child must
      // not invalidate the complete workspace snapshot; the root itself is
      // validated before walk() starts and still fails closed.
      if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) {
        logWorkspaceFailure('walk.skip', current, root, error);
        continue;
      }
      throw error;
    }
    sortSnapshotChildren(children);
    let immediateFilesInDir = 0;
    for (const child of children) {
      if (entries.length >= MAX_ENTRIES) break;
      if (++visited % 16 === 0) await yieldEventLoop();
      if (isIgnoredSnapshotDir(child.name) && !child.isDirectory()) continue;
      if (child.isFile() && /\.pyc$/iu.test(child.name)) continue;
      const candidate = resolve(current, child.name);
      if (isExcluded(candidate, contractPath(relative(root, candidate)))) continue;
      // A non-link child of an already canonical directory cannot escape the
      // root. realpath() on every file is a full filesystem round trip and, on
      // this workspace, made the startup snapshot take about half a minute.
      const real = child.isSymbolicLink()
        ? await withTimeout(mappedRealpath(candidate), 'realpath').catch(() => null)
        : preferMappedPath(candidate);
      if (!real || !inside(root, real)) continue;
      const relativePath = contractPath(relative(root, real));
      if (isExcluded(real, relativePath)) continue;
      if (child.isDirectory() && isIgnoredSnapshotDir(child.name)) {
        // Record the directory and do not descend. Its children stay out of
        // the indexed entry budget, but the name remains evidence it exists.
        if (omittedDirectories.length < MAX_OMITTED_DIRECTORIES) omittedDirectories.push(relativePath);
        continue;
      }
      if (child.isDirectory()) {
        entries.push({ path: relativePath, kind: 'DIRECTORY' });
        queue.push(real);
      } else if (child.isFile()) {
        const isPriority = PRIORITY_MANIFEST_NAMES.has(child.name.toLowerCase());
        if (isPriority || immediateFilesInDir < PER_DIR_IMMEDIATE_FILES) {
          const metadata = await withTimeout(stat(real), 'stat');
          entries.push({ path: relativePath, kind: 'FILE', sizeBytes: metadata.size });
          if (!isPriority) immediateFilesInDir += 1;
        } else if (deferredFiles.length < MAX_ENTRIES) {
          deferredFiles.push({ real, relativePath });
        }
      }
    }
  }
  for (const item of deferredFiles) {
    if (entries.length >= MAX_ENTRIES) break;
    const metadata = await withTimeout(stat(item.real), 'stat').catch(() => null);
    if (!metadata || !metadata.isFile()) continue;
    entries.push({ path: item.relativePath, kind: 'FILE', sizeBytes: metadata.size });
  }
}

async function listDirect(root, current, entries, isExcluded) {
  const children = await readdir(current, { withFileTypes: true });
  children.sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  for (const child of children) {
    if (entries.length >= MAX_ENTRIES) break;
    const candidate = resolve(current, child.name);
    if (isExcluded(candidate, contractPath(relative(root, candidate)))) continue;
    const real = await mappedRealpath(candidate).catch(() => null);
    if (!real || !inside(root, real)) continue;
    const relativePath = contractPath(relative(root, real));
    if (isExcluded(real, relativePath)) continue;
    if (SENSITIVE_PATH.test(relativePath)) continue;
    const metadata = await withTimeout(stat(real), 'stat').catch(() => null);
    if (!metadata) continue;
    if (metadata.isDirectory()) {
      entries.push(isIgnoredSnapshotDir(child.name)
        ? { path: relativePath, kind: 'DIRECTORY', contentsOmitted: true }
        : { path: relativePath, kind: 'DIRECTORY' });
    } else if (metadata.isFile()) {
      entries.push({ path: relativePath, kind: 'FILE', sizeBytes: metadata.size });
    }
  }
}

export class ReadonlyWorkspace {
  #excludedPaths;
  #getAccessMode;
  #protectedPaths;
  #excludedRelativePaths;

  constructor(rootPath, { excludedPaths = [], getAccessMode, protectedPaths = [] } = {}) {
    this.root = rootPath ? resolve(rootPath) : null;
    if (!Array.isArray(excludedPaths)) throw new Error('WORKSPACE_EXCLUDED_PATHS_INVALID');
    this.#getAccessMode = typeof getAccessMode === 'function' ? getAccessMode : undefined;
    this.#protectedPaths = Array.isArray(protectedPaths) ? protectedPaths.filter((v) => typeof v === 'string' && v.trim()) : [];
    this.#excludedPaths = [...new Set(excludedPaths
      .filter((value) => typeof value === 'string' && value.trim())
      .map((value) => resolve(this.root ?? process.cwd(), value)))];
    this.#indexExclusions();
  }

  bindWorkspace(rootPath) {
    if (this.root || !isAbsolute(rootPath)) throw new Error('WORKSPACE_BINDING_INVALID');
    this.root = resolve(rootPath);
    this.#indexExclusions();
  }

  #indexExclusions() {
    this.#excludedRelativePaths = this.#excludedPaths
      .map((value) => {
        if (!this.root) return undefined;
        const candidate = relative(this.root, value);
        if (!candidate || candidate === '..' || candidate.startsWith(`..${sep}`) || isAbsolute(candidate)) return undefined;
        return pathKey(contractPath(candidate));
      })
      .filter(Boolean);
  }

  #isExcluded(candidate, relativePath) {
    const relativeKey = pathKey(relativePath);
    return this.#excludedPaths.some((excluded) => sameOrChildPath(excluded, candidate))
      || this.#protectedPaths.some((protectedPath) => sameOrChildPath(resolve(protectedPath), candidate))
      || this.#excludedRelativePaths.some((excluded) => relativeKey === excluded || relativeKey.startsWith(`${excluded}/`));
  }

  async snapshot({ includeFileContents = true } = {}) {
    if (!this.root) return { granted: false, entries: [], sections: [] };
    const root = await mappedRealpath(this.root).catch(() => { throw new Error('WORKSPACE_NOT_FOUND'); });
    const metadata = await stat(root).catch(() => { throw new Error('WORKSPACE_UNAVAILABLE'); });
    if (!metadata.isDirectory()) throw new Error('WORKSPACE_NOT_DIRECTORY');
    try {
      const entries = [];
      const omittedDirectories = [];
      await walk(root, root, entries, (candidate, relativePath) => this.#isExcluded(candidate, relativePath), omittedDirectories);
      omittedDirectories.sort((left, right) => left.localeCompare(right, 'en'));
      const sections = [];
      const files = includeFileContents ? entries.filter((item) => item.kind === 'FILE') : [];
      for (const entry of files) {
        if (sections.length >= 18) break;
        if (entry.sizeBytes > MAX_FILE_BYTES || SENSITIVE_PATH.test(entry.path)) continue;
        const candidate = resolve(root, entry.path);
        const real = await mappedRealpath(candidate).catch(() => null);
        if (!real || !inside(root, real)) continue;
        if (this.#isExcluded(real, entry.path)) continue;
        const bytes = await readFile(real);
        if (bytes.byteLength > MAX_FILE_BYTES) continue;
        const content = decodeText(bytes, entry.path);
        if (content === undefined) continue;
        sections.push({
          path: entry.path,
          digest: digest(bytes),
          content: content.slice(0, MAX_FILE_BYTES)
        });
      }
      const digestBody = omittedDirectories.length
        ? { root, entries, omittedDirectories, sections }
        : { root, entries, sections };
      return {
        granted: true,
        root,
        rootLabel: root.split(/[\\/]/).filter(Boolean).at(-1) ?? root,
        entries,
        ...(omittedDirectories.length ? { omittedDirectories } : {}),
        sections,
        snapshotDigest: digest(Buffer.from(JSON.stringify(digestBody)))
      };
    } catch (error) {
      if (error instanceof Error && /^WORKSPACE_[A-Z0-9_]+$/.test(error.message)) throw error;
      logWorkspaceFailure('snapshot', '', root, error);
      throw new Error('WORKSPACE_SNAPSHOT_FAILED');
    }
  }

  async #resolvePath(relativePath, { directory = false } = {}) {
    if (!this.root) throw new Error('WORKSPACE_NOT_AUTHORIZED');
    const accessMode = await (async () => {
      try { return await this.#getAccessMode?.(); } catch { return undefined; }
    })();
    if (accessMode === 'FULL_ACCESS') {
      const resolved = await resolveAuthorizedPath(relativePath ?? '', {
        workspaceRoot: this.root,
        getAccessMode: this.#getAccessMode,
        protectedPaths: [...this.#protectedPaths, ...this.#excludedPaths],
        allowEmpty: true
      }).catch((error) => {
        // The guard's precise NOT_FOUND code maps to the read contract so
        // write preconditions treat it as a new file; every other denial
        // (protected, forbidden, permission) keeps its code.
        if (error?.code === 'SAFETY_WORKSPACE_NOT_FOUND') {
          throw new Error(`WORKSPACE_NOT_FOUND:${relativePath}`);
        }
        throw new Error(error?.code ?? 'WORKSPACE_PATH_FORBIDDEN');
      });
      const metadata = await stat(resolved.absolutePath).catch(() => { throw new Error(`WORKSPACE_NOT_FOUND:${resolved.path}`); });
      if (directory && !metadata.isDirectory()) throw new Error(`WORKSPACE_NOT_DIRECTORY:${resolved.path}`);
      return { root: resolved.root, real: resolved.absolutePath, relativePath: resolved.path, metadata, outside: !inside(resolved.root, resolved.absolutePath) };
    }
    const root = await mappedRealpath(this.root).catch(() => { throw new Error('WORKSPACE_NOT_FOUND'); });
    const normalized = normalizeRelativePath(relativePath);
    if (isGitMetadataPath(normalized)) throw new Error('SAFETY_WORKSPACE_GIT_METADATA');
    const candidate = resolve(root, normalized || '.');
    const real = await mappedRealpath(candidate).catch(() => null);
    if (!real) throw new Error(`WORKSPACE_NOT_FOUND:${contractPath(normalized || '.')}`);
    if (!inside(root, real)) throw new Error('WORKSPACE_PATH_FORBIDDEN');
    const path = contractPath(relative(root, real));
    if (isGitMetadataPath(path)) throw new Error('SAFETY_WORKSPACE_GIT_METADATA');
    if (this.#isExcluded(real, path)) throw new Error(`WORKSPACE_EXCLUDED_PATH:${path}`);
    if (SENSITIVE_PATH.test(path)) throw new Error('WORKSPACE_SENSITIVE_PATH');
    const metadata = await stat(real).catch(() => { throw new Error(`WORKSPACE_NOT_FOUND:${path}`); });
    if (directory && !metadata.isDirectory()) throw new Error(`WORKSPACE_NOT_DIRECTORY:${path}`);
    return { root, real, relativePath: path, metadata };
  }

  async checkPathScopeDetail(path) {
    // Resolve metadata using the same policy as list/read. The operation
    // still resolves its own path again when it runs.
    try {
      const target = await this.#resolvePath(path);
      return { scope: target.outside ? 'OUTSIDE_WORKSPACE' : 'IN_WORKSPACE' };
    } catch (error) {
      const raw = typeof error?.code === 'string' ? error.code
        : typeof error?.message === 'string' ? error.message.split(':', 1)[0] : '';
      if (/^(?:SAFETY_(?:PATH_INVALID|PROTECTED_PATH|WORKSPACE_(?:PATH_FORBIDDEN|SENSITIVE_PATH|GIT_METADATA|LINK_FORBIDDEN))|WORKSPACE_(?:PATH_FORBIDDEN|EXCLUDED_PATH|SENSITIVE_PATH))$/u.test(raw)) {
        return { scope: 'DENIED', reasonCode: raw };
      }
      return { scope: 'UNVERIFIED' };
    }
  }

  async checkPathScope(path) {
    const detail = await this.checkPathScopeDetail(path);
    return detail.scope === 'IN_WORKSPACE' || detail.scope === 'OUTSIDE_WORKSPACE'
      ? detail.scope : 'UNVERIFIED';
  }

  async list(relativePath = '') {
    try {
      const target = await this.#resolvePath(relativePath, { directory: true });
      const entries = [];
      // Outside lists traverse the outside directory itself as containment
      // root; entry paths become absolute resolved paths, never '..' escapes.
      const traversalRoot = target.outside ? target.real : target.root;
      await listDirect(traversalRoot, target.real, entries, (candidate, path) => this.#isExcluded(candidate, path));
      if (target.outside) {
        for (const entry of entries) entry.path = join(target.real, entry.path).split(sep).join('/');
      }
      return {
        granted: true,
        rootLabel: (target.outside ? target.real : target.root).split(/[\\/]/).filter(Boolean).at(-1) ?? target.real,
        path: target.relativePath,
        entries,
        truncated: entries.length >= MAX_ENTRIES
      };
    } catch (error) {
      logWorkspaceFailure('list', relativePath, this.root, error);
      if (error instanceof Error && (error.message.startsWith('WORKSPACE_') || error.message.startsWith('SAFETY_') || error.code === 'EACCES' || error.code === 'EPERM')) throw error;
      throw new Error('WORKSPACE_LIST_FAILED');
    }
  }

  async inspectBinary(requestedPath) {
    const CREDENTIAL_DIRS = /(^|[\\/])(\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.config[\\/]gcloud)(?:[\\/]|$)/i;
    const resolve = async (path) => {
      const resolved = await resolveAuthorizedPath(path, {
        workspaceRoot: this.root,
        getAccessMode: this.#getAccessMode,
        protectedPaths: [...this.#protectedPaths, ...this.#excludedPaths],
        allowEmpty: false
      }).catch((error) => {
        // Mirror #resolvePath: a missing binary path is a normal miss, not a
        // safety block. Keep every actual security denial (protected, forbidden,
        // sensitive, git metadata, symlink) intact.
        if (error?.code === 'SAFETY_WORKSPACE_NOT_FOUND') {
          throw new Error(`WORKSPACE_NOT_FOUND:${path}`);
        }
        throw error;
      });
      const key = resolved.path ?? path;
      if (this.#isExcluded(resolved.absolutePath, key)) throw new Error(`WORKSPACE_EXCLUDED_PATH:${key}`);
      if ([path, key].some(value => SENSITIVE_PATH.test(value) || CREDENTIAL_DIRS.test(value))) throw new Error('WORKSPACE_SENSITIVE_PATH');
      return { ...resolved, real: resolved.absolutePath };
    };
    const target = await resolve(requestedPath);
    const identity = (s) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
    let handle;
    try {
      const initial = await withWorkspaceIoTimeout(stat(target.real), 'stat');
      if (!initial.isFile()) throw new Error(`WORKSPACE_BINARY_NOT_FILE:${target.path ?? target.real}`);
      const openRequest = open(target.real, 'r');
      try {
        handle = await withWorkspaceIoTimeout(openRequest, 'open');
      } catch (openError) {
        // The IO timeout abandoned the open — still close the late FileHandle.
        openRequest.then((h) => h?.close?.().catch(() => {})).catch(() => {});
        throw openError;
      }
      const opened = await withWorkspaceIoTimeout(handle.stat(), 'stat');
      if (identity(opened) !== identity(initial)) throw new Error('WORKSPACE_BINARY_CHANGED');
      const size = opened.size;
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('WORKSPACE_BINARY_HEADER_LIMIT');
      let headerReadBytes = 0;
      const readAt = async (buffer, offset) => {
        if (headerReadBytes + buffer.length > MAX_PE_HEADER_READ_BYTES) throw new Error('WORKSPACE_BINARY_HEADER_LIMIT');
        headerReadBytes += buffer.length;
        const { bytesRead } = await withWorkspaceIoTimeout(handle.read(buffer, 0, buffer.length, offset), 'read');
        if (bytesRead < buffer.length) throw new Error('WORKSPACE_BINARY_INVALID_HEADER');
        return buffer;
      };
      const dos = await readAt(Buffer.alloc(64), 0);
      if (dos[0] !== 0x4d || dos[1] !== 0x5a) throw new Error('WORKSPACE_BINARY_UNSUPPORTED_FORMAT');
      const peOffset = dos.readUInt32LE(0x3c);
      if (peOffset < 64) throw new Error('WORKSPACE_BINARY_INVALID_HEADER');
      if (peOffset > MAX_PE_HEADER_OFFSET) throw new Error('WORKSPACE_BINARY_HEADER_LIMIT');
      if (peOffset + 24 > size) throw new Error('WORKSPACE_BINARY_INVALID_HEADER');
      const coff = await readAt(Buffer.alloc(24), peOffset);
      if (coff[0] !== 0x50 || coff[1] !== 0x45 || coff[2] !== 0 || coff[3] !== 0) throw new Error('WORKSPACE_BINARY_UNSUPPORTED_FORMAT');
      const machineCode = coff.readUInt16LE(4);
      const sectionCount = coff.readUInt16LE(6);
      const optSize = coff.readUInt16LE(20);
      const characteristics = coff.readUInt16LE(22);
      if (sectionCount < 1) throw new Error('WORKSPACE_BINARY_INVALID_HEADER');
      if (optSize < 2) throw new Error('WORKSPACE_BINARY_INVALID_HEADER');
      const opt = await readAt(Buffer.alloc(Math.min(optSize, MAX_PE_HEADER_READ_BYTES - 88)), peOffset + 24);
      const magic = opt.readUInt16LE(0);
      const optMin = magic === 0x10b ? 96 : magic === 0x20b ? 112 : undefined;
      if (optMin === undefined || optSize < optMin || opt.length < optMin) throw new Error('WORKSPACE_BINARY_UNSUPPORTED_FORMAT');
      if (peOffset + 24 + optSize + sectionCount * 40 > size) throw new Error('WORKSPACE_BINARY_INVALID_HEADER');
      const bits = magic === 0x10b ? 32 : 64;
      const ARCH = { 0x14c: 'X86', 0x8664: 'X64', 0x1c0: 'ARM', 0x1c2: 'ARM', 0x1c4: 'ARM', 0xaa64: 'ARM64', 0xa641: 'ARM64EC', 0xa64e: 'ARM64X', 0x200: 'IA64' };
      const SUB = { 1: 'NATIVE', 2: 'WINDOWS_GUI', 3: 'WINDOWS_CUI', 10: 'EFI_APPLICATION', 11: 'EFI_BOOT_SERVICE_DRIVER', 12: 'EFI_RUNTIME_DRIVER', 14: 'XBOX', 16: 'WINDOWS_BOOT_APPLICATION' };
      const architecture = ARCH[machineCode] ?? 'UNKNOWN';
      const expectedBits = { X86: 32, X64: 64, ARM: 32, ARM64: 64, ARM64EC: 64, ARM64X: 64, IA64: 64 }[architecture];
      if (expectedBits !== undefined && expectedBits !== bits) throw new Error('WORKSPACE_BINARY_INVALID_HEADER');
      const subsystemCode = opt.readUInt16LE(68);
      // Final identity check: the handle must still describe the same file the
      // path resolved to — a mid-read swap or revocation cannot leak data.
      const final = await withWorkspaceIoTimeout(handle.stat(), 'stat');
      const verify = await resolve(requestedPath);
      const current = await withWorkspaceIoTimeout(stat(verify.real), 'stat');
      if (identity(current) !== identity(opened) || identity(final) !== identity(opened)) throw new Error('WORKSPACE_BINARY_CHANGED');
      await resolve(requestedPath);
      return {
        schemaVersion: '1.0',
        path: verify.path,
        format: 'PE',
        sizeBytes: size,
        mz: 'MZ',
        peSignature: 'PE',
        peOffset,
        optionalHeaderMagic: magic,
        bits,
        machineCode,
        machineHex: `0x${machineCode.toString(16).padStart(4, '0')}`,
        architecture,
        executable: (characteristics & 0x0002) !== 0,
        characteristicsCode: characteristics,
        dll: (characteristics & 0x2000) !== 0,
        subsystemCode,
        subsystem: SUB[subsystemCode] ?? 'UNKNOWN',
        sectionCount
      };
    } finally {
      if (handle) await withWorkspaceIoTimeout(handle.close(), 'close').catch(() => {});
    }
  }

  async outline({ path: relativePath = '', maxSymbols = 100 } = {}) {
    if (typeof relativePath !== 'string' || !relativePath.trim()) {
      throw new Error('WORKSPACE_INVALID_PATH: path is required');
    }
    if (!Number.isInteger(maxSymbols) || maxSymbols < 1 || maxSymbols > 160) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    let target;
    try { target = await this.#resolvePath(relativePath); } catch (error) { logWorkspaceFailure('outline.resolve', relativePath, this.root, error); throw error; }
    if (!target.metadata.isFile()) throw new Error(`WORKSPACE_NOT_FILE:${target.relativePath}`);
    const path = target.relativePath;
    const bytes = await readFile(target.real).catch((error) => { logWorkspaceFailure('outline.file', relativePath, this.root, error); throw new Error('WORKSPACE_READ_FAILED'); });
    const content = decodeText(bytes, path || target.real);
    if (content === undefined) throw new Error(`WORKSPACE_BINARY_FILE:${path}`);
    const structure = extractCodeStructure(content, path, { maxSymbols, maxImports: 40 });
    const imports = [];
    const baseDir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    const normalizeJoined = (dir, spec) => {
      const parts = (dir ? dir.split('/') : []).concat(spec.replaceAll('\\', '/').split('/'));
      const out = [];
      for (const part of parts) {
        if (!part || part === '.') continue;
        if (part === '..') {
          if (!out.length) return '';
          out.pop();
        } else {
          out.push(part);
        }
      }
      return out.join('/');
    };
    const resolveImportPath = async (spec) => {
      if (!spec || (!spec.startsWith('./') && !spec.startsWith('../'))) return undefined;
      if (target.outside) return undefined;
      const base = normalizeJoined(baseDir, spec);
      if (!base) return undefined;
      const candidates = [
        base,
        `${base}.mjs`, `${base}.js`, `${base}.cjs`, `${base}.ts`, `${base}.tsx`, `${base}.ets`, `${base}.py`,
        `${base}/index.mjs`, `${base}/index.js`, `${base}/index.ts`, `${base}/index.ets`
      ];
      for (const candidate of candidates) {
        try {
          const scope = await this.checkPathScopeDetail(candidate);
          if (scope.scope === 'IN_WORKSPACE') return candidate;
        } catch { /* skip missing/denied */ }
      }
      return undefined;
    };
    for (const item of structure.imports) {
      const resolvedPath = await resolveImportPath(item.specifier);
      imports.push({
        specifier: item.specifier,
        kind: item.kind,
        line: item.line,
        ...(resolvedPath ? { resolvedPath } : {})
      });
    }
    return {
      granted: true,
      path,
      sizeBytes: bytes.byteLength,
      digest: digest(bytes),
      language: structure.language,
      totalLines: structure.totalLines,
      symbolCount: structure.symbols.length,
      symbols: structure.symbols,
      imports
    };
  }

  async focusSymbol(relativePath, { symbol, findText, contextLines = 20, maxChars = 6000 } = {}) {
    if (!Number.isInteger(contextLines) || contextLines < 3 || contextLines > 120) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > MAX_READ_CHARS) {
      throw new Error('WORKSPACE_INVALID_READ_LIMIT');
    }
    const query = typeof symbol === 'string' && symbol.trim() ? symbol.trim() : '';
    if (!query) {
      if (typeof findText !== 'string' || !findText.length) throw new Error('WORKSPACE_INVALID_FIND_TEXT');
      return this.readMatching(relativePath, findText, maxChars, 0, true);
    }
    let target;
    try { target = await this.#resolvePath(relativePath); } catch (error) { logWorkspaceFailure('focusSymbol.resolve', relativePath, this.root, error); throw error; }
    if (!target.metadata.isFile()) throw new Error(`WORKSPACE_NOT_FILE:${target.relativePath}`);
    const path = target.relativePath;
    const bytes = await readFile(target.real).catch((error) => { logWorkspaceFailure('focusSymbol.file', relativePath, this.root, error); throw new Error('WORKSPACE_READ_FAILED'); });
    const content = decodeText(bytes, path || target.real);
    if (content === undefined) throw new Error(`WORKSPACE_BINARY_FILE:${path}`);
    const fileDigest = digest(bytes);
    const structure = extractCodeStructure(content, path, { maxSymbols: 160, maxImports: 0 });
    const defs = findSymbolDefinitions(structure, query);
    const lines = content.split(/\r?\n/u);
    const totalLines = lines.length;
    let matchedLine = defs[0]?.line ?? -1;
    const matchedSym = defs[0];
    if (matchedLine < 1) {
      const lowerNeedle = query.toLowerCase();
      for (let idx = 0; idx < lines.length; idx += 1) {
        if (lines[idx].toLowerCase().includes(lowerNeedle)) {
          matchedLine = idx + 1;
          break;
        }
      }
    }
    if (matchedLine < 1) {
      return {
        path,
        sizeBytes: bytes.byteLength,
        digest: fileDigest,
        found: false,
        symbol: query,
        errorCode: 'EXCERPT_NOT_FOUND',
        nextAction: 'RETRY_WITH_UNIQUE_LOCATOR_OR_LIST',
        totalLines,
        symbols: structure.symbols.slice(0, 40).map(({ name, kind, line }) => ({ name, kind, line })),
        content: '',
        truncated: false
      };
    }
    const startLine = Math.max(1, matchedLine - 3);
    const symEnd = matchedSym?.endLine && matchedSym.endLine >= matchedLine ? matchedSym.endLine : matchedLine + contextLines;
    const targetEnd = Math.min(totalLines, Math.max(symEnd, matchedLine + Math.min(contextLines, 15)));
    const chunks = [];
    let usedChars = 0;
    let actualEndLine = startLine - 1;
    let truncatedByBudget = false;
    for (let ln = startLine; ln <= targetEnd; ln += 1) {
      const formatted = `${ln}: ${lines[ln - 1]}`;
      const sepLen = chunks.length > 0 ? 1 : 0;
      if (chunks.length > 0 && usedChars + sepLen + formatted.length > maxChars) {
        truncatedByBudget = true;
        break;
      }
      chunks.push(chunks.length === 0 && formatted.length > maxChars ? formatted.slice(0, maxChars) : formatted);
      usedChars += sepLen + chunks[chunks.length - 1].length;
      actualEndLine = ln;
      if (chunks.length === 1 && formatted.length > maxChars) {
        truncatedByBudget = true;
        break;
      }
    }
    return {
      path,
      sizeBytes: bytes.byteLength,
      digest: fileDigest,
      found: true,
      symbol: matchedSym?.name ?? query,
      ...(matchedSym?.kind ? { kind: matchedSym.kind } : {}),
      line: matchedLine,
      startLine,
      endLine: actualEndLine,
      totalLines,
      ...(defs.length > 1 ? {
        otherDefinitions: defs.slice(1, 5).map(({ name, kind, line }) => ({ name, kind, line }))
      } : {}),
      symbols: structure.symbols.slice(0, 40).map(({ name, kind, line }) => ({ name, kind, line })),
      content: chunks.join('\n'),
      truncated: truncatedByBudget || actualEndLine < totalLines
    };
  }

  async readMatching(relativePath, findText, maxChars = MAX_READ_CHARS, offsetChars = 0, requireUnique = false) {
    if (typeof findText !== 'string' || findText.length < 1 || findText.length > 512) {
      throw new Error('WORKSPACE_INVALID_FIND_TEXT');
    }
    return this.read(relativePath, maxChars, offsetChars, findText, requireUnique);
  }

  // The public tool may project a presentation into a searchable text view.
  // Internal callers that prepare text file patches must still get raw text
  // or a binary-file error, never a projection paired with the file digest.
  async readForInspection(relativePath, maxChars = MAX_READ_CHARS, offsetChars = 0, findText) {
    if (findText !== undefined && (typeof findText !== 'string' || !findText.length || findText.length > 512)) {
      throw new Error('WORKSPACE_INVALID_FIND_TEXT');
    }
    return this.#read(relativePath, maxChars, offsetChars, findText, false, true);
  }

  async read(relativePath, maxChars = MAX_READ_CHARS, offsetChars = 0, findText, requireUnique = false) {
    return this.#read(relativePath, maxChars, offsetChars, findText, requireUnique, false);
  }

  async symbols({ path: relativePath = '', kind = 'all', query = '', maxSymbols = 80 } = {}) {
    const ALLOWED_SYMBOL_KINDS = new Set(['all', 'function', 'class', 'method', 'interface', 'type', 'enum', 'struct', 'variable']);
    if (!Number.isInteger(maxSymbols) || maxSymbols < 1 || maxSymbols > 160) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (typeof kind !== 'string' || !ALLOWED_SYMBOL_KINDS.has(kind)) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (query !== undefined && (typeof query !== 'string' || query.length > 256)) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    const trimmedQuery = String(query ?? '').trim();
    const lowerQuery = trimmedQuery.toLowerCase();
    let target;
    try { target = await this.#resolvePath(relativePath); } catch (error) { logWorkspaceFailure('symbols.resolve', relativePath, this.root, error); throw error; }

    const matchesFilter = (sym) => {
      if (kind !== 'all' && sym.kind !== kind) return false;
      if (!lowerQuery) return true;
      const nameLower = String(sym.name ?? '').toLowerCase();
      const containerLower = String(sym.container ?? '').toLowerCase();
      return nameLower.includes(lowerQuery)
        || (containerLower && `${containerLower}.${nameLower}`.includes(lowerQuery))
        || containerLower.includes(lowerQuery);
    };

    const formatSymbol = (sym, filePath) => ({
      ...(filePath !== undefined ? { path: filePath } : {}),
      name: sym.name,
      kind: sym.kind,
      line: sym.line,
      ...(sym.endLine ? { endLine: sym.endLine } : {}),
      ...(sym.signature ? { signature: sym.signature } : {}),
      ...(sym.exported ? { exported: true } : {}),
      ...(sym.container ? { container: sym.container } : {})
    });

    if (target.metadata.isFile()) {
      const path = target.relativePath;
      const bytes = await readFile(target.real).catch((error) => { logWorkspaceFailure('symbols.file', relativePath, this.root, error); throw new Error('WORKSPACE_READ_FAILED'); });
      const content = decodeText(bytes, path || target.real);
      if (content === undefined) throw new Error(`WORKSPACE_BINARY_FILE:${path}`);
      const structure = extractCodeStructure(content, path, { maxSymbols: 160, maxImports: 0 });
      const allMatched = structure.symbols.filter(matchesFilter);
      const symbols = allMatched.slice(0, maxSymbols).map((sym) => formatSymbol(sym));
      return {
        granted: true,
        mode: 'file',
        path,
        language: structure.language,
        totalLines: structure.totalLines,
        symbolCount: symbols.length,
        truncated: allMatched.length > symbols.length,
        symbols
      };
    }

    if (!target.metadata.isDirectory()) {
      throw new Error(`WORKSPACE_NOT_DIRECTORY:${target.relativePath}`);
    }
    if (!trimmedQuery) {
      throw new Error('WORKSPACE_INVALID_QUERY: query is required when searching symbols across a directory');
    }

    const MAX_SYMBOL_FILES = 800;
    const SYMBOL_SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|ets|py|pyi|rs|go|java|kt|cs|c|cc|cpp|h|hpp)$/iu;
    const isTestOrDocPath = (displayPath) => {
      const parts = String(displayPath).toLowerCase().split('/');
      return parts.some((part) => GREP_TEST_DIRS.has(part) || GREP_DOC_DIRS.has(part))
        || /\.(?:test|spec)\.[cm]?[jt]sx?$/iu.test(displayPath);
    };
    const matchRank = (sym) => {
      const name = String(sym.name ?? '');
      const nameLower = name.toLowerCase();
      if (name === trimmedQuery) return 0;
      if (nameLower === lowerQuery) return 1;
      if (nameLower.startsWith(lowerQuery)) return 2;
      return 3;
    };

    const traversalRoot = target.outside ? target.real : target.root;
    const priorityQueue = [target.real];
    const normalQueue = [];
    const lowQueue = [];
    const nextDir = () => priorityQueue.shift() ?? normalQueue.shift() ?? lowQueue.shift();
    const collected = [];
    let filesScanned = 0;
    let visited = 0;
    let traversalTruncated = false;

    const scanFileForSymbols = async (realPath, displayPath, sizeBytes) => {
      if (SENSITIVE_PATH.test(displayPath) || sizeBytes > MAX_GREP_FILE_BYTES) return;
      const bytes = await withTimeout(readFile(realPath), 'readFile').catch(() => null);
      if (!bytes || bytes.byteLength > MAX_GREP_FILE_BYTES) return;
      const text = decodeText(bytes, displayPath);
      if (text === undefined) return;
      filesScanned += 1;
      const structure = extractCodeStructure(text, displayPath, { maxSymbols: 160, maxImports: 0 });
      const isTestDoc = isTestOrDocPath(displayPath);
      for (const sym of structure.symbols) {
        if (!matchesFilter(sym)) continue;
        collected.push({
          rank: matchRank(sym),
          exported: sym.exported === true,
          isTestDoc,
          path: displayPath,
          line: sym.line ?? 0,
          entry: formatSymbol(sym, displayPath)
        });
      }
    };

    while (!traversalTruncated) {
      const current = nextDir();
      if (!current) break;
      let children;
      try {
        children = await withTimeout(readdir(current, { withFileTypes: true }), 'readdir');
      } catch (error) {
        if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) continue;
        throw error;
      }
      sortGrepChildren(children);
      for (const child of children) {
        if (++visited % 16 === 0) await yieldEventLoop();
        if (visited > MAX_GREP_FILES || filesScanned >= MAX_SYMBOL_FILES) {
          traversalTruncated = true;
          break;
        }
        if (isIgnoredSnapshotDir(child.name)) continue;
        if (child.isFile() && /\.pyc$/iu.test(child.name)) continue;
        const candidate = resolve(current, child.name);
        const candidateRel = contractPath(relative(traversalRoot, candidate));
        if (this.#isExcluded(candidate, candidateRel) || SENSITIVE_PATH.test(candidateRel)) continue;
        const real = child.isSymbolicLink()
          ? await withTimeout(mappedRealpath(candidate), 'realpath').catch(() => null)
          : preferMappedPath(candidate);
        if (!real || !inside(traversalRoot, real)) continue;
        const relPath = contractPath(relative(traversalRoot, real));
        if (this.#isExcluded(real, relPath) || SENSITIVE_PATH.test(relPath)) continue;
        if (child.isDirectory()) {
          const rank = grepChildRank(child);
          if (rank === 0) priorityQueue.push(real);
          else if (rank === 1) normalQueue.push(real);
          else lowQueue.push(real);
        } else if (child.isFile()) {
          if (!SYMBOL_SOURCE_EXT_RE.test(child.name)) continue;
          const metadata = await withTimeout(stat(real), 'stat').catch(() => null);
          if (!metadata || !metadata.isFile()) continue;
          const displayPath = target.outside ? real.split(sep).join('/') : relPath;
          await scanFileForSymbols(real, displayPath, metadata.size);
          if (filesScanned >= MAX_SYMBOL_FILES) {
            traversalTruncated = true;
            break;
          }
        }
      }
    }

    collected.sort((a, b) => (
      a.rank - b.rank
      || (a.exported === b.exported ? 0 : (a.exported ? -1 : 1))
      || (a.isTestDoc === b.isTestDoc ? 0 : (a.isTestDoc ? 1 : -1))
      || a.path.localeCompare(b.path)
      || a.line - b.line
    ));
    const top = collected.slice(0, maxSymbols).map((item) => item.entry);
    return {
      granted: true,
      mode: 'workspace_search',
      path: target.relativePath,
      query: trimmedQuery,
      filesScanned,
      symbolCount: top.length,
      truncated: collected.length > maxSymbols || traversalTruncated,
      symbols: top
    };
  }

  async readMany({ paths, items, maxCharsPerFile = 8000, includeLineNumbers = false } = {}) {
    if (paths !== undefined && !Array.isArray(paths)) {
      throw new Error('WORKSPACE_INVALID_PATH: paths must be an array of file paths');
    }
    if (items !== undefined && !Array.isArray(items)) {
      throw new Error('WORKSPACE_INVALID_PATH: items must be an array of read request objects');
    }
    const entries = [
      ...(Array.isArray(paths) ? paths.map((rawPath) => ({ path: rawPath })) : []),
      ...(Array.isArray(items) ? items : [])
    ];
    if (entries.length < 1 || entries.length > 10) {
      throw new Error('WORKSPACE_INVALID_PATH: provide 1 to 10 paths or items');
    }
    if (!Number.isInteger(maxCharsPerFile) || maxCharsPerFile < 200 || maxCharsPerFile > 16384) {
      throw new Error('WORKSPACE_INVALID_READ_LIMIT');
    }
    const MAX_BATCH_TOTAL_CHARS = 24000;
    let remainingBudget = MAX_BATCH_TOTAL_CHARS;
    let succeededCount = 0;
    let failedCount = 0;
    let batchTruncated = false;
    const files = [];
    for (const entry of entries) {
      const isObj = Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry);
      const rawPath = isObj ? entry.path : undefined;
      if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.length > 512) {
        failedCount += 1;
        files.push({ path: String(rawPath ?? ''), ok: false, errorCode: 'WORKSPACE_INVALID_PATH' });
        continue;
      }
      if (remainingBudget <= 0) {
        failedCount += 1;
        batchTruncated = true;
        files.push({ path: rawPath, ok: false, errorCode: 'WORKSPACE_BATCH_BUDGET_REACHED', truncated: true });
        continue;
      }
      const itemMaxChars = isObj && entry.maxChars !== undefined ? entry.maxChars : maxCharsPerFile;
      if (!Number.isInteger(itemMaxChars) || itemMaxChars < 200 || itemMaxChars > 16384) {
        failedCount += 1;
        files.push({ path: rawPath, ok: false, errorCode: 'WORKSPACE_INVALID_READ_LIMIT' });
        continue;
      }
      const startLine = isObj ? entry.startLine : undefined;
      const endLine = isObj ? entry.endLine : undefined;
      const wantsLines = startLine !== undefined || endLine !== undefined || includeLineNumbers === true;
      const perFileLimit = Math.max(1, Math.min(itemMaxChars, remainingBudget));
      try {
        if (wantsLines) {
          const result = await this.readLines(rawPath, startLine ?? 1, endLine, perFileLimit);
          const content = String(result.content ?? '');
          remainingBudget = Math.max(0, remainingBudget - content.length);
          if (result.truncated) batchTruncated = true;
          succeededCount += 1;
          files.push({
            path: result.path,
            ok: true,
            sizeBytes: result.sizeBytes,
            digest: result.digest,
            startLine: result.startLine,
            endLine: result.endLine,
            totalLines: result.totalLines,
            content,
            truncated: result.truncated === true
          });
          continue;
        }
        const result = await this.readForInspection(rawPath, perFileLimit, 0);
        const content = String(result.content ?? '');
        remainingBudget = Math.max(0, remainingBudget - content.length);
        if (result.truncated) batchTruncated = true;
        let totalLines;
        let remainingSymbols;
        if (result.truncated && /\.(?:[cm]?[jt]sx?|ets|py|rs|go|java|kt|cs|c|cc|cpp|h|hpp|md)$/iu.test(result.path)) {
          try {
            const full = await this.readForInspection(rawPath, MAX_FILE_BYTES, 0);
            const fullText = String(full.content ?? '');
            const structure = extractCodeStructure(fullText, result.path, { maxSymbols: 120, maxImports: 0 });
            totalLines = structure.totalLines;
            const includedLines = content.split(/\r?\n/u).length;
            const remaining = structure.symbols
              .filter((sym) => sym.line > includedLines)
              .slice(0, 25)
              .map(({ name, kind, line }) => ({ name, kind, line }));
            if (remaining.length > 0) remainingSymbols = remaining;
          } catch {
            // Optional outline enrichment must never fail read_many.
          }
        }
        succeededCount += 1;
        files.push({
          path: result.path,
          ok: true,
          sizeBytes: result.sizeBytes,
          digest: result.digest,
          content,
          truncated: result.truncated === true,
          ...(totalLines !== undefined ? { totalLines } : {}),
          ...(remainingSymbols ? { remainingSymbols } : {})
        });
      } catch (error) {
        failedCount += 1;
        const raw = error instanceof Error ? error.message : String(error);
        const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]+$/u.test(error.code)
          ? error.code
          : (raw.match(/^([A-Z][A-Z0-9_]+)(?::|$)/u)?.[1] ?? 'WORKSPACE_READ_FAILED');
        files.push({
          path: rawPath,
          ok: false,
          errorCode: code
        });
      }
    }
    return {
      ok: succeededCount > 0,
      count: files.length,
      succeededCount,
      failedCount,
      truncated: batchTruncated,
      files
    };
  }

  async readLines(relativePath, startLine = 1, endLine = undefined, maxChars = MAX_READ_CHARS) {
    if (!Number.isInteger(startLine) || startLine < 1) {
      throw new Error(`WORKSPACE_INVALID_READ_RANGE: startLine must be an integer >= 1 (received ${JSON.stringify(startLine)})`);
    }
    if (endLine !== undefined && (!Number.isInteger(endLine) || endLine < startLine)) {
      throw new Error(`WORKSPACE_INVALID_READ_RANGE: endLine (${JSON.stringify(endLine)}) must be an integer >= startLine (${startLine})`);
    }
    if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > MAX_READ_CHARS) {
      throw new Error('WORKSPACE_INVALID_READ_LIMIT');
    }
    let target;
    try { target = await this.#resolvePath(relativePath); } catch (error) { logWorkspaceFailure('readLines.resolve', relativePath, this.root, error); throw error; }
    if (!target.metadata.isFile()) throw new Error(`WORKSPACE_NOT_FILE:${target.relativePath}`);
    const path = target.relativePath;
    const bytes = await readFile(target.real).catch((error) => { logWorkspaceFailure('readLines.file', relativePath, this.root, error); throw new Error('WORKSPACE_READ_FAILED'); });
    const content = decodeText(bytes, path || target.real);
    if (content === undefined) throw new Error(`WORKSPACE_BINARY_FILE:${path}`);
    const lines = content.split(/\r?\n/u);
    const totalLines = lines.length;
    if (startLine > totalLines) {
      return {
        path,
        sizeBytes: bytes.byteLength,
        digest: digest(bytes),
        totalLines,
        startLine,
        endLine: totalLines,
        content: '',
        truncated: false
      };
    }
    const lastRequested = endLine === undefined ? totalLines : Math.min(totalLines, endLine);
    const chunks = [];
    let usedChars = 0;
    let actualEndLine = startLine - 1;
    let truncatedByBudget = false;
    for (let lineNum = startLine; lineNum <= lastRequested; lineNum += 1) {
      const formatted = `${lineNum}: ${lines[lineNum - 1]}`;
      const sepLen = chunks.length > 0 ? 1 : 0;
      if (chunks.length === 0 && formatted.length > maxChars) {
        chunks.push(formatted.slice(0, maxChars));
        actualEndLine = lineNum;
        truncatedByBudget = true;
        break;
      }
      if (usedChars + sepLen + formatted.length > maxChars) {
        truncatedByBudget = true;
        break;
      }
      chunks.push(formatted);
      usedChars += sepLen + formatted.length;
      actualEndLine = lineNum;
    }
    return {
      path,
      sizeBytes: bytes.byteLength,
      digest: digest(bytes),
      totalLines,
      startLine,
      endLine: actualEndLine,
      content: chunks.join('\n'),
      truncated: truncatedByBudget || actualEndLine < totalLines
    };
  }

  async grep({ query, queries, path = '', isRegex = false, caseSensitive = false, glob = '', maxMatches = 50, contextLines = 0 } = {}) {
    const hasQueriesArray = queries !== undefined;
    if (hasQueriesArray) {
      if (!Array.isArray(queries) || queries.length < 1 || queries.length > MAX_GREP_QUERIES) {
        throw new Error('WORKSPACE_INVALID_QUERY');
      }
      for (const item of queries) {
        if (typeof item !== 'string' || !item.trim() || item.length > MAX_GREP_QUERY_TERM_CHARS) {
          throw new Error('WORKSPACE_INVALID_QUERY');
        }
      }
    }
    if (query !== undefined && (typeof query !== 'string' || (!hasQueriesArray && query.length < 1) || query.length > 512)) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    const rawQueryList = [];
    if (typeof query === 'string' && query.length > 0) rawQueryList.push(query);
    if (hasQueriesArray) {
      for (const item of queries) {
        if (!rawQueryList.includes(item)) rawQueryList.push(item);
      }
    }
    if (rawQueryList.length === 0) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (!Number.isInteger(maxMatches) || maxMatches < 1 || maxMatches > 100) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (!Number.isInteger(contextLines) || contextLines < 0 || contextLines > MAX_GREP_CONTEXT_LINES) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    const usingMultiQueries = hasQueriesArray || rawQueryList.length > 1;
    const matchers = rawQueryList.map((raw) => {
      if (isRegex) {
        try {
          return { raw, regex: new RegExp(raw, caseSensitive ? 'u' : 'iu') };
        } catch {
          throw new Error('WORKSPACE_INVALID_REGEX');
        }
      }
      return { raw, needle: caseSensitive ? raw : raw.toLowerCase() };
    });
    const queryCounts = Object.fromEntries(rawQueryList.map((term) => [term, 0]));
    const globMatcher = compileGlobMatcher(glob);
    const target = await this.#resolvePath(path);
    const matches = [];
    const skippedFiles = [];
    const skippedCounts = { tooLarge: 0, binaryOrControl: 0 };
    const recordSkip = (displayPath, reason, extra = {}) => {
      if (reason === 'FILE_TOO_LARGE') skippedCounts.tooLarge += 1;
      else if (reason === 'BINARY_OR_CONTROL_CHARS') skippedCounts.binaryOrControl += 1;
      if (skippedFiles.length < 10) skippedFiles.push({ path: displayPath, reason, ...extra });
    };
    let filesScanned = 0;
    let truncated = false;
    let outputChars = 0;

    const searchFile = async (realPath, displayPath, sizeBytes) => {
      if (SENSITIVE_PATH.test(displayPath)) return false;
      if (sizeBytes > MAX_GREP_FILE_BYTES) {
        recordSkip(displayPath, 'FILE_TOO_LARGE', { sizeBytes, maxBytes: MAX_GREP_FILE_BYTES });
        return false;
      }
      if (globMatcher && !globMatcher(displayPath)) return false;
      const bytes = await withTimeout(readFile(realPath), 'readFile').catch(() => null);
      if (!bytes) return false;
      if (bytes.byteLength > MAX_GREP_FILE_BYTES) {
        recordSkip(displayPath, 'FILE_TOO_LARGE', { sizeBytes: bytes.byteLength, maxBytes: MAX_GREP_FILE_BYTES });
        return false;
      }
      const text = decodeText(bytes, displayPath);
      if (text === undefined) {
        recordSkip(displayPath, 'BINARY_OR_CONTROL_CHARS', { sizeBytes: bytes.byteLength });
        return false;
      }
      filesScanned += 1;
      const lines = text.split(/\r?\n/u);
      for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx];
        const lowerLine = !isRegex && !caseSensitive ? line.toLowerCase() : line;
        const matchedTerms = [];
        for (const matcher of matchers) {
          const hit = matcher.regex
            ? matcher.regex.test(line)
            : (caseSensitive ? line.includes(matcher.needle) : lowerLine.includes(matcher.needle));
          if (hit) {
            matchedTerms.push(matcher.raw);
            if (!usingMultiQueries) break;
          }
        }
        if (matchedTerms.length === 0) continue;
        for (const term of matchedTerms) {
          queryCounts[term] = (queryCounts[term] ?? 0) + 1;
        }
        const entry = {
          path: displayPath,
          line: idx + 1,
          text: line.slice(0, 240),
          ...(usingMultiQueries ? {
            matchedQuery: matchedTerms[0],
            ...(matchedTerms.length > 1 ? { matchedQueries: matchedTerms } : {})
          } : {}),
          ...(contextLines > 0 ? {
            before: lines.slice(Math.max(0, idx - contextLines), idx).map((item) => item.slice(0, 240)),
            after: lines.slice(idx + 1, Math.min(lines.length, idx + 1 + contextLines)).map((item) => item.slice(0, 240))
          } : {})
        };
        const serializedLen = JSON.stringify(entry).length + 2;
        if (matches.length > 0 && outputChars + serializedLen > MAX_GREP_OUTPUT_CHARS) {
          truncated = true;
          return true;
        }
        matches.push(entry);
        outputChars += serializedLen;
        if (matches.length >= maxMatches) {
          truncated = true;
          return true;
        }
      }
      return false;
    };

    if (target.metadata.isFile()) {
      const displayPath = target.outside ? target.real.split(sep).join('/') : target.relativePath;
      await searchFile(target.real, displayPath, target.metadata.size);
    } else if (target.metadata.isDirectory()) {
      const traversalRoot = target.outside ? target.real : target.root;
      const priorityQueue = [target.real];
      const normalQueue = [];
      const lowQueue = [];
      const deferredDocFiles = [];
      const nextDir = () => priorityQueue.shift() ?? normalQueue.shift() ?? lowQueue.shift();
      let visited = 0;
      let stopped = false;
      while (!stopped) {
        const current = nextDir();
        if (!current) break;
        let children;
        try {
          children = await withTimeout(readdir(current, { withFileTypes: true }), 'readdir');
        } catch (error) {
          if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) continue;
          throw error;
        }
        sortGrepChildren(children);
        for (const child of children) {
          if (++visited % 16 === 0) await yieldEventLoop();
          if (visited > MAX_GREP_FILES) {
            truncated = true;
            stopped = true;
            break;
          }
          if (isIgnoredSnapshotDir(child.name)) continue;
          if (child.isFile() && /\.pyc$/iu.test(child.name)) continue;
          const candidate = resolve(current, child.name);
          const candidateRel = contractPath(relative(traversalRoot, candidate));
          if (this.#isExcluded(candidate, candidateRel) || SENSITIVE_PATH.test(candidateRel)) continue;
          const real = child.isSymbolicLink()
            ? await withTimeout(mappedRealpath(candidate), 'realpath').catch(() => null)
            : preferMappedPath(candidate);
          if (!real || !inside(traversalRoot, real)) continue;
          const relPath = contractPath(relative(traversalRoot, real));
          if (this.#isExcluded(real, relPath) || SENSITIVE_PATH.test(relPath)) continue;
          if (child.isDirectory()) {
            const rank = grepChildRank(child);
            if (rank === 0) priorityQueue.push(real);
            else if (rank === 1) normalQueue.push(real);
            else lowQueue.push(real);
          } else if (child.isFile()) {
            const metadata = await withTimeout(stat(real), 'stat').catch(() => null);
            if (!metadata || !metadata.isFile()) continue;
            const displayPath = target.outside ? real.split(sep).join('/') : relPath;
            if (grepChildRank(child) >= 5) {
              if (deferredDocFiles.length < MAX_GREP_FILES) {
                deferredDocFiles.push({ real, displayPath, sizeBytes: metadata.size });
              }
              continue;
            }
            stopped = await searchFile(real, displayPath, metadata.size);
            if (stopped) break;
          }
        }
      }
      if (!stopped) {
        for (const docFile of deferredDocFiles) {
          stopped = await searchFile(docFile.real, docFile.displayPath, docFile.sizeBytes);
          if (stopped) break;
        }
      }
    }

    const totalSkipped = skippedCounts.tooLarge + skippedCounts.binaryOrControl;
    const regexHint = matches.length === 0 && !isRegex
      && rawQueryList.some((term) => REGEX_METACHAR_HINT_RE.test(term))
      ? 'No literal matches found, and query contains regex metacharacters while isRegex defaulted to false. Retry with isRegex: true, or pass multiple literal terms via queries: [...].'
      : undefined;
    const skippedHint = totalSkipped > 0 && filesScanned === 0
      ? 'Target file(s) were skipped by workspace.grep (too large or containing binary/control bytes). Use workspace.read with offsetChars/startLine or a bounded read-only script instead of retrying workspace.grep on the same path.'
      : undefined;
    const hint = skippedHint ?? regexHint;
    return {
      granted: true,
      path: target.relativePath,
      query: rawQueryList[0],
      ...(usingMultiQueries ? { queries: rawQueryList, queryCounts } : {}),
      matchCount: matches.length,
      filesScanned,
      truncated,
      matches,
      ...(totalSkipped > 0 ? { skippedCounts, skippedFiles } : {}),
      ...(hint ? { hint } : {})
    };
  }

  async find({ pattern = '', path = '', maxResults = 100 } = {}) {
    if (typeof pattern !== 'string' || pattern.length > 256) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 200) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    const target = await this.#resolvePath(path, { directory: true });
    const trimmedPattern = pattern.trim();
    const matcher = !trimmedPattern
      ? () => true
      : /[*?]/u.test(trimmedPattern)
        ? compileGlobMatcher(trimmedPattern)
        : (() => {
            const normalizedNeedle = trimmedPattern.replace(/[\\/]+/g, '/').toLowerCase();
            const matchFullPath = normalizedNeedle.includes('/');
            return (relPath) => {
              const value = matchFullPath ? relPath : (relPath.split('/').at(-1) ?? relPath);
              return value.toLowerCase().includes(normalizedNeedle);
            };
          })();

    const traversalRoot = target.outside ? target.real : target.root;
    const queue = [target.real];
    const entries = [];
    let visited = 0;
    let truncated = false;

    while (queue.length > 0 && !truncated) {
      const current = queue.shift();
      let children;
      try {
        children = await withTimeout(readdir(current, { withFileTypes: true }), 'readdir');
      } catch (error) {
        if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) continue;
        throw error;
      }
      sortSnapshotChildren(children);
      for (const child of children) {
        if (++visited % 16 === 0) await yieldEventLoop();
        if (visited > MAX_FIND_VISITED) {
          truncated = true;
          break;
        }
        if (isIgnoredSnapshotDir(child.name)) continue;
        if (child.isFile() && /\.pyc$/iu.test(child.name)) continue;
        const candidate = resolve(current, child.name);
        const candidateRel = contractPath(relative(traversalRoot, candidate));
        if (this.#isExcluded(candidate, candidateRel) || SENSITIVE_PATH.test(candidateRel)) continue;
        const real = child.isSymbolicLink()
          ? await withTimeout(mappedRealpath(candidate), 'realpath').catch(() => null)
          : preferMappedPath(candidate);
        if (!real || !inside(traversalRoot, real)) continue;
        const relPath = contractPath(relative(traversalRoot, real));
        if (this.#isExcluded(real, relPath) || SENSITIVE_PATH.test(relPath)) continue;
        const displayPath = target.outside ? real.split(sep).join('/') : relPath;
        if (child.isDirectory()) {
          if (matcher(relPath)) {
            entries.push({ path: displayPath, kind: 'DIRECTORY' });
            if (entries.length >= maxResults) {
              truncated = true;
              break;
            }
          }
          queue.push(real);
        } else if (child.isFile()) {
          if (matcher(relPath)) {
            const metadata = await withTimeout(stat(real), 'stat').catch(() => null);
            if (!metadata || !metadata.isFile()) continue;
            entries.push({ path: displayPath, kind: 'FILE', sizeBytes: metadata.size });
            if (entries.length >= maxResults) {
              truncated = true;
              break;
            }
          }
        }
      }
    }

    return {
      granted: true,
      path: target.relativePath,
      pattern: trimmedPattern,
      count: entries.length,
      truncated,
      entries
    };
  }

  async #resolveGitPathFilter(relativePath, root) {
    const trimmed = typeof relativePath === 'string' ? relativePath.trim() : '';
    if (!trimmed) return '';
    try {
      const target = await this.#resolvePath(trimmed);
      if (target.outside) throw new Error('WORKSPACE_OUTSIDE_ROOT');
      return target.relativePath;
    } catch (error) {
      if (!String(error?.message ?? '').startsWith('WORKSPACE_NOT_FOUND')) throw error;
    }
    const norm = normalizeRelativePath(trimmed).replaceAll('\\', '/');
    if (!norm || SENSITIVE_PATH.test(norm)) {
      throw new Error('WORKSPACE_PATH_FORBIDDEN');
    }
    const candidate = resolve(root, norm);
    if (!inside(root, candidate)) {
      throw new Error('WORKSPACE_OUTSIDE_ROOT');
    }
    if (this.#isExcluded(candidate, norm)) {
      throw new Error('WORKSPACE_PATH_FORBIDDEN');
    }
    const segments = norm.split('/').filter(Boolean);
    let ancestorChecked = false;
    for (let len = segments.length - 1; len >= 1; len -= 1) {
      const ancestor = segments.slice(0, len).join('/');
      try {
        const anc = await this.#resolvePath(ancestor, { directory: true });
        if (anc.outside) throw new Error('WORKSPACE_OUTSIDE_ROOT');
        ancestorChecked = true;
        break;
      } catch (ancErr) {
        if (!String(ancErr?.message ?? '').startsWith('WORKSPACE_NOT_FOUND')) throw ancErr;
      }
    }
    if (!ancestorChecked) {
      const anc = await this.#resolvePath('', { directory: true });
      if (anc.outside) throw new Error('WORKSPACE_OUTSIDE_ROOT');
    }
    return norm;
  }

  async gitLog({ path: relativePath = '', limit = 12, since, until, includeStats = false, includeStatus = true, includeSummary = false } = {}) {
    const rootTarget = await this.#resolvePath('', { directory: true });
    const root = rootTarget.root;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_GIT_LOG_LIMIT) {
      throw new Error('WORKSPACE_INVALID_GIT_LIMIT');
    }
    const validateDateBound = (value, code) => {
      if (value === undefined || value === null || value === '') return undefined;
      if (typeof value !== 'string') throw new Error(code);
      const trimmed = value.trim();
      if (!GIT_ISO_DATE_RE.test(trimmed)) throw new Error(code);
      return trimmed;
    };
    const sinceBound = validateDateBound(since, 'WORKSPACE_INVALID_GIT_DATE');
    const untilBound = validateDateBound(until, 'WORKSPACE_INVALID_GIT_DATE');
    const filterPath = await this.#resolveGitPathFilter(relativePath, root);

    const insideCheck = await runReadOnlyGit(root, ['rev-parse', '--is-inside-work-tree']);
    if (insideCheck.exitCode !== 0 || insideCheck.stdout.trim() !== 'true') {
      throw new Error('WORKSPACE_NOT_GIT_REPO');
    }

    const [branchRes, headRes] = await Promise.all([
      runReadOnlyGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']),
      runReadOnlyGit(root, ['rev-parse', '--short', 'HEAD'])
    ]);
    const hasHead = headRes.exitCode === 0 && Boolean(headRes.stdout.trim());
    const branch = branchRes.exitCode === 0 ? branchRes.stdout.trim() : null;
    const head = hasHead ? headRes.stdout.trim() : null;

    const isSafeRepoPath = (relPath) => {
      const cleaned = String(relPath ?? '').replace(/^"(.*)"$/u, '$1').replaceAll('\\', '/').trim();
      if (!cleaned) return false;
      if (SENSITIVE_PATH.test(cleaned)) return false;
      const candidate = resolve(root, cleaned);
      if (!inside(root, candidate)) return false;
      if (this.#isExcluded(candidate, cleaned)) return false;
      return true;
    };

    const dateFilterArgs = [
      ...(sinceBound ? [`--since=${sinceBound}`] : []),
      ...(untilBound ? [`--until=${untilBound}`] : [])
    ];

    const commits = [];
    if (hasHead) {
      const recordPrefix = '<<<DDA_COMMIT>>>';
      const logArgs = [
        'log',
        `-n`,
        String(limit),
        ...dateFilterArgs,
        '--date=short',
        `--format=${recordPrefix}%H%x1f%h%x1f%ad%x1f%s`,
        ...(includeStats ? ['--numstat'] : []),
        ...(filterPath ? ['--', filterPath] : [])
      ];
      const logRes = await runReadOnlyGit(root, logArgs);
      if (logRes.exitCode !== 0 && !logRes.truncated) {
        throw new Error('WORKSPACE_GIT_FAILED');
      }
      const lines = logRes.stdout.replace(/\r\n/gu, '\n').split('\n');
      let current = null;
      for (const rawLine of lines) {
        if (rawLine.startsWith(recordPrefix)) {
          if (current) commits.push(current);
          const fields = rawLine.slice(recordPrefix.length).split('\x1f');
          current = {
            hash: fields[0] ?? '',
            shortHash: fields[1] ?? '',
            date: fields[2] ?? '',
            subject: (fields[3] ?? '').slice(0, 200),
            ...(includeStats ? { filesChanged: 0, files: [] } : {})
          };
          continue;
        }
        if (includeStats && current && rawLine.includes('\t')) {
          const parts = rawLine.split('\t');
          if (parts.length >= 3) {
            const added = parts[0] === '-' ? null : Number(parts[0]);
            const deleted = parts[1] === '-' ? null : Number(parts[1]);
            const filePath = parts.slice(2).join('\t').trim();
            if (!isSafeRepoPath(filePath)) continue;
            current.filesChanged += 1;
            if (current.files.length < MAX_GIT_COMMIT_FILES) {
              current.files.push({
                path: filePath,
                ...(Number.isFinite(added) ? { added } : {}),
                ...(Number.isFinite(deleted) ? { deleted } : {})
              });
            }
          }
        }
      }
      if (current) commits.push(current);
    }

    let summary;
    if (includeSummary && hasHead) {
      const summaryPrefix = '<<<DDA_SUM>>>';
      const summaryArgs = [
        'log',
        ...dateFilterArgs,
        '--date=short',
        `--format=${summaryPrefix}%ad`,
        '--name-only',
        ...(filterPath ? ['--', filterPath] : [])
      ];
      const summaryRes = await runReadOnlyGit(root, summaryArgs);
      if (summaryRes.exitCode === 0 || summaryRes.truncated) {
        const monthCounts = new Map();
        const areaCounts = new Map();
        let totalCommits = 0;
        let firstCommitDate = null;
        let lastCommitDate = null;
        let currentCommitAreas = null;
        const flushCommitAreas = () => {
          if (!currentCommitAreas) return;
          for (const area of currentCommitAreas) {
            areaCounts.set(area, (areaCounts.get(area) ?? 0) + 1);
          }
          currentCommitAreas = null;
        };
        for (const rawLine of summaryRes.stdout.replace(/\r\n/gu, '\n').split('\n')) {
          if (rawLine.startsWith(summaryPrefix)) {
            flushCommitAreas();
            const date = rawLine.slice(summaryPrefix.length).trim();
            totalCommits += 1;
            if (date) {
              if (!lastCommitDate || date > lastCommitDate) lastCommitDate = date;
              if (!firstCommitDate || date < firstCommitDate) firstCommitDate = date;
              const month = date.slice(0, 7);
              if (/^\d{4}-\d{2}$/u.test(month)) {
                monthCounts.set(month, (monthCounts.get(month) ?? 0) + 1);
              }
            }
            currentCommitAreas = new Set();
            continue;
          }
          const trimmed = rawLine.trim();
          if (!trimmed || !currentCommitAreas) continue;
          if (!isSafeRepoPath(trimmed)) continue;
          const cleanRel = trimmed.replace(/^"(.*)"$/u, '$1').replaceAll('\\', '/');
          const slashIdx = cleanRel.indexOf('/');
          const area = slashIdx > 0 ? cleanRel.slice(0, slashIdx) : '(root)';
          currentCommitAreas.add(area);
        }
        flushCommitAreas();
        const byMonth = [...monthCounts.entries()]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .slice(-MAX_GIT_SUMMARY_MONTHS)
          .map(([month, count]) => ({ month, commits: count }));
        const topAreas = [...areaCounts.entries()]
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
          .slice(0, MAX_GIT_SUMMARY_AREAS)
          .map(([area, count]) => ({ area, commits: count }));
        summary = {
          ...(sinceBound ? { since: sinceBound } : {}),
          ...(untilBound ? { until: untilBound } : {}),
          totalCommits,
          firstCommitDate,
          lastCommitDate,
          truncated: Boolean(summaryRes.truncated),
          byMonth,
          topAreas
        };
      }
    }

    let status;
    if (includeStatus) {
      const statusArgs = ['status', '--short', '--branch', '--untracked-files=normal', ...(filterPath ? ['--', filterPath] : [])];
      const statusRes = await runReadOnlyGit(root, statusArgs);
      const statusLines = statusRes.stdout.replace(/\r\n/gu, '\n').split('\n').filter(Boolean);
      const entries = [];
      let totalEntries = 0;
      for (const line of statusLines) {
        if (line.startsWith('## ')) continue;
        const code = line.slice(0, 2);
        const rawEntryPath = line.slice(3).trim();
        const displayPath = rawEntryPath.includes(' -> ') ? rawEntryPath.split(' -> ').at(-1).trim() : rawEntryPath;
        if (!isSafeRepoPath(displayPath)) continue;
        totalEntries += 1;
        if (entries.length < MAX_GIT_STATUS_ENTRIES) {
          entries.push({ code, path: displayPath });
        }
      }
      status = {
        dirty: totalEntries > 0,
        totalEntries,
        truncated: totalEntries > entries.length || statusRes.truncated,
        entries
      };
    }

    return {
      granted: true,
      path: filterPath,
      branch,
      head,
      ...(sinceBound ? { since: sinceBound } : {}),
      ...(untilBound ? { until: untilBound } : {}),
      commitCount: commits.length,
      commits,
      ...(summary ? { summary } : {}),
      ...(status ? { status } : {})
    };
  }

  async gitDiff({ path: relativePath = '', ref = '', staged = false, statOnly = false, contextLines = 3, maxChars = 24000 } = {}) {
    if (!Number.isInteger(contextLines) || contextLines < 0 || contextLines > MAX_GIT_DIFF_CONTEXT_LINES) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (!Number.isInteger(maxChars) || maxChars < 200 || maxChars > MAX_GIT_DIFF_CHARS) {
      throw new Error('WORKSPACE_INVALID_READ_LIMIT');
    }
    if (typeof staged !== 'boolean' || typeof statOnly !== 'boolean') {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    const cleanRef = typeof ref === 'string' ? ref.trim() : '';
    if (ref !== undefined && ref !== null && typeof ref !== 'string') {
      throw new Error('WORKSPACE_INVALID_GIT_REF');
    }
    if (cleanRef && (cleanRef.startsWith('-') || !GIT_REF_RE.test(cleanRef))) {
      throw new Error('WORKSPACE_INVALID_GIT_REF');
    }
    const rootTarget = await this.#resolvePath('', { directory: true });
    const root = rootTarget.root;
    const filterPath = await this.#resolveGitPathFilter(relativePath, root);

    const insideCheck = await runReadOnlyGit(root, ['rev-parse', '--is-inside-work-tree']);
    if (insideCheck.exitCode !== 0 || insideCheck.stdout.trim() !== 'true') {
      throw new Error('WORKSPACE_NOT_GIT_REPO');
    }

    const isSafeRepoPath = (relPath) => {
      const cleaned = String(relPath ?? '').replace(/^"(.*)"$/u, '$1').replaceAll('\\', '/').trim();
      if (!cleaned) return false;
      if (SENSITIVE_PATH.test(cleaned)) return false;
      const candidate = resolve(root, cleaned);
      if (!inside(root, candidate)) return false;
      if (this.#isExcluded(candidate, cleaned)) return false;
      return true;
    };

    const isSingleCommitRef = Boolean(cleanRef) && !cleanRef.includes('..');
    let useShowFallback = false;
    const baseNameStatusArgs = cleanRef
      ? (isSingleCommitRef ? ['diff', '--name-status', `${cleanRef}~1..${cleanRef}`] : ['diff', '--name-status', cleanRef])
      : ['diff', '--name-status', ...(staged ? ['--cached'] : [])];
    if (filterPath) baseNameStatusArgs.push('--', filterPath);

    let nameStatusRes = await runReadOnlyGit(root, baseNameStatusArgs);
    if (nameStatusRes.exitCode !== 0 && isSingleCommitRef) {
      useShowFallback = true;
      const showStatusArgs = ['show', '--name-status', '--format=', cleanRef, ...(filterPath ? ['--', filterPath] : [])];
      nameStatusRes = await runReadOnlyGit(root, showStatusArgs);
    }
    if (nameStatusRes.exitCode !== 0 && !nameStatusRes.truncated) {
      throw new Error('WORKSPACE_GIT_FAILED');
    }

    const safeFiles = [];
    const safePaths = [];
    let omittedPathsCount = 0;
    for (const rawLine of nameStatusRes.stdout.replace(/\r\n/gu, '\n').split('\n')) {
      const line = rawLine.trim();
      if (!line) continue;
      const parts = line.split('\t');
      if (parts.length < 2) continue;
      const status = parts[0].trim();
      const targetRel = parts[parts.length - 1].trim();
      if (!isSafeRepoPath(targetRel)) {
        omittedPathsCount += 1;
        continue;
      }
      safeFiles.push({ status, path: targetRel });
      safePaths.push(targetRel);
    }

    let diffText = '';
    let truncated = Boolean(nameStatusRes.truncated);
    if (safePaths.length > 0 && !statOnly) {
      const scopedPaths = safePaths.slice(0, MAX_GIT_DIFF_PATCH_PATHS);
      const diffArgs = useShowFallback
        ? ['show', '--no-color', '--no-ext-diff', `--unified=${contextLines}`, '--format=', cleanRef, '--', ...scopedPaths]
        : [
            'diff',
            '--no-color',
            '--no-ext-diff',
            `-U${contextLines}`,
            ...(cleanRef
              ? [isSingleCommitRef ? `${cleanRef}~1..${cleanRef}` : cleanRef]
              : (staged ? ['--cached'] : [])),
            '--',
            ...scopedPaths
          ];
      const diffRes = await runReadOnlyGit(root, diffArgs);
      if (diffRes.exitCode !== 0 && !diffRes.truncated) {
        throw new Error('WORKSPACE_GIT_FAILED');
      }
      const rawDiff = diffRes.stdout.replace(/\r\n/gu, '\n');
      if (rawDiff.length > maxChars || diffRes.truncated || safePaths.length > scopedPaths.length) {
        truncated = true;
      }
      diffText = rawDiff.length > maxChars ? rawDiff.slice(0, maxChars) : rawDiff;
    }

    return {
      granted: true,
      path: filterPath,
      ...(cleanRef ? { ref: cleanRef } : {}),
      staged: Boolean(staged),
      changedFileCount: safeFiles.length,
      ...(omittedPathsCount > 0 ? { omittedPathsCount } : {}),
      files: safeFiles.slice(0, MAX_GIT_DIFF_FILES),
      diff: diffText,
      truncated
    };
  }

  async repoOverview({ path: relativePath = '', maxDepth = 2, lineCountPaths = [] } = {}) {
    if (!Number.isInteger(maxDepth) || maxDepth < 1 || maxDepth > 4) {
      throw new Error('WORKSPACE_INVALID_OVERVIEW_DEPTH');
    }
    if (!Array.isArray(lineCountPaths) || lineCountPaths.length > MAX_OVERVIEW_LINE_COUNT_PATHS) {
      throw new Error('WORKSPACE_INVALID_LINE_COUNT_PATHS');
    }

    let target;
    try {
      target = await this.#resolvePath(relativePath);
    } catch (error) {
      logWorkspaceFailure('repoOverview.resolve', relativePath, this.root, error);
      throw error;
    }
    if (!target.metadata.isDirectory()) {
      throw new Error(`WORKSPACE_NOT_DIRECTORY:${target.relativePath}`);
    }

    const traversalRoot = target.real;
    const basePrefix = target.relativePath ? `${target.relativePath}/` : '';
    const dirStats = new Map();
    const ensureDir = (relDir) => {
      if (!dirStats.has(relDir)) {
        dirStats.set(relDir, {
          path: relDir || '.',
          directFiles: 0,
          directDirs: 0,
          totalFiles: 0,
          extensions: new Map(),
          keyFiles: []
        });
      }
      return dirStats.get(relDir);
    };
    ensureDir('');

    const omittedDirectories = [];
    const planningDocs = [];
    const totalExtensions = new Map();
    let totalFiles = 0;
    let totalDirectories = 0;
    let visited = 0;
    let truncated = false;

    const recordFileForAncestors = (parentRelDir, extName) => {
      totalFiles += 1;
      totalExtensions.set(extName, (totalExtensions.get(extName) ?? 0) + 1);
      const parts = parentRelDir ? parentRelDir.split('/') : [];
      for (let depth = 0; depth <= Math.min(parts.length, maxDepth); depth += 1) {
        const key = depth === 0 ? '' : parts.slice(0, depth).join('/');
        const record = dirStats.get(key);
        if (!record) continue;
        record.totalFiles += 1;
        record.extensions.set(extName, (record.extensions.get(extName) ?? 0) + 1);
      }
    };

    const queue = [{ abs: traversalRoot, rel: '', depth: 0 }];
    while (queue.length > 0 && !truncated) {
      const current = queue.shift();
      let children;
      try {
        children = await withTimeout(readdir(current.abs, { withFileTypes: true }), 'readdir');
      } catch (error) {
        if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) continue;
        throw error;
      }
      sortSnapshotChildren(children);
      for (const child of children) {
        if (++visited % 16 === 0) await yieldEventLoop();
        if (visited > MAX_OVERVIEW_VISITED) {
          truncated = true;
          break;
        }
        if (child.isFile() && /\.pyc$/iu.test(child.name)) continue;
        const candidate = resolve(current.abs, child.name);
        const relFromTraversal = contractPath(relative(traversalRoot, candidate));
        const workspaceRel = `${basePrefix}${relFromTraversal}`;
        if (this.#isExcluded(candidate, workspaceRel) || SENSITIVE_PATH.test(workspaceRel)) continue;
        const real = child.isSymbolicLink()
          ? await withTimeout(mappedRealpath(candidate), 'realpath').catch(() => null)
          : preferMappedPath(candidate);
        if (!real || !inside(traversalRoot, real)) continue;
        const verifiedRel = contractPath(relative(traversalRoot, real));
        const verifiedWorkspaceRel = `${basePrefix}${verifiedRel}`;
        if (this.#isExcluded(real, verifiedWorkspaceRel) || SENSITIVE_PATH.test(verifiedWorkspaceRel)) continue;

        if (child.isDirectory()) {
          if (isIgnoredSnapshotDir(child.name)) {
            if (omittedDirectories.length < MAX_OMITTED_DIRECTORIES) omittedDirectories.push(verifiedWorkspaceRel);
            continue;
          }
          totalDirectories += 1;
          const parentRecord = dirStats.get(current.rel);
          if (parentRecord) parentRecord.directDirs += 1;
          const nextDepth = current.depth + 1;
          if (nextDepth <= maxDepth && dirStats.size < MAX_OVERVIEW_DIRS) {
            ensureDir(verifiedRel);
          }
          queue.push({ abs: real, rel: verifiedRel, depth: nextDepth });
        } else if (child.isFile()) {
          const ext = extname(child.name).toLowerCase() || '(no-ext)';
          const parentRecord = dirStats.get(current.rel);
          if (parentRecord) {
            parentRecord.directFiles += 1;
            if (KEY_ENTRY_FILE_NAMES.has(child.name.toLowerCase()) && parentRecord.keyFiles.length < 6) {
              parentRecord.keyFiles.push(child.name);
            }
          }
          if (
            planningDocs.length < MAX_OVERVIEW_PLANNING_DOCS
            && PLANNING_DOC_EXT_RE.test(child.name)
            && PLANNING_DOC_NAME_RE.test(verifiedWorkspaceRel)
            && !/(?:^|\/)artifacts\//iu.test(verifiedWorkspaceRel)
          ) {
            planningDocs.push(verifiedWorkspaceRel);
          }
          recordFileForAncestors(current.rel, ext);
        }
      }
    }

    const topExtensions = (map, max = 6) => Object.fromEntries(
      [...map.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, max)
    );

    const directories = [...dirStats.values()]
      .sort((a, b) => (a.path === '.' ? -1 : b.path === '.' ? 1 : a.path.localeCompare(b.path)))
      .map((entry) => ({
        path: entry.path === '.' ? (target.relativePath || '.') : `${basePrefix}${entry.path}`,
        directFiles: entry.directFiles,
        directDirs: entry.directDirs,
        totalFiles: entry.totalFiles,
        extensions: topExtensions(entry.extensions, 5),
        ...(entry.keyFiles.length ? { keyFiles: entry.keyFiles } : {})
      }));

    let lineCounts;
    if (lineCountPaths.length > 0) {
      lineCounts = [];
      for (const rawPath of lineCountPaths) {
        const candidatePath = String(rawPath ?? '').trim();
        if (!candidatePath) continue;
        try {
          const fileTarget = await this.#resolvePath(candidatePath);
          if (!fileTarget.metadata.isFile()) {
            lineCounts.push({ path: candidatePath, ok: false, errorCode: 'WORKSPACE_NOT_FILE' });
            continue;
          }
          if (fileTarget.metadata.size > MAX_OVERVIEW_LINE_COUNT_BYTES) {
            lineCounts.push({ path: fileTarget.relativePath, ok: false, sizeBytes: fileTarget.metadata.size, errorCode: 'WORKSPACE_FILE_TOO_LARGE' });
            continue;
          }
          const bytes = await readFile(fileTarget.real);
          const decoded = decodeText(bytes, fileTarget.relativePath);
          if (decoded === undefined) {
            lineCounts.push({ path: fileTarget.relativePath, ok: false, sizeBytes: bytes.byteLength, errorCode: 'WORKSPACE_BINARY_FILE' });
            continue;
          }
          const normalizedText = decoded.replace(/\r\n/gu, '\n');
          const lineCount = normalizedText.length === 0
            ? 0
            : (normalizedText.endsWith('\n') ? normalizedText.slice(0, -1).split('\n').length : normalizedText.split('\n').length);
          lineCounts.push({
            path: fileTarget.relativePath,
            ok: true,
            lineCount,
            sizeBytes: bytes.byteLength,
            digest: digest(bytes)
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const errorCode = /^([A-Z][A-Z0-9_]+)/u.exec(message)?.[1] ?? 'WORKSPACE_READ_FAILED';
          lineCounts.push({ path: candidatePath, ok: false, errorCode });
        }
      }
    }

    return {
      granted: true,
      path: target.relativePath,
      maxDepth,
      truncated,
      totals: {
        directories: totalDirectories,
        files: totalFiles,
        extensions: topExtensions(totalExtensions, 8)
      },
      directories,
      omittedDirectories,
      ...(planningDocs.length ? { planningDocs } : {}),
      ...(lineCounts ? { lineCounts } : {})
    };
  }

  async impact({ path: relativePath = '', symbol = '', maxImporters = 30, maxReferences = 40, maxRelatedTests = 12 } = {}) {
    if (typeof relativePath !== 'string' || !relativePath.trim()) {
      throw new Error('WORKSPACE_INVALID_PATH: path is required for workspace.impact');
    }
    if (symbol !== undefined && (typeof symbol !== 'string' || symbol.length > 256)) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (!Number.isInteger(maxImporters) || maxImporters < 1 || maxImporters > 60) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (!Number.isInteger(maxReferences) || maxReferences < 1 || maxReferences > 80) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    if (!Number.isInteger(maxRelatedTests) || maxRelatedTests < 1 || maxRelatedTests > 30) {
      throw new Error('WORKSPACE_INVALID_QUERY');
    }
    const cleanSymbol = String(symbol ?? '').trim();
    let target;
    try {
      target = await this.#resolvePath(relativePath.trim());
    } catch (error) {
      logWorkspaceFailure('impact.resolve', relativePath, this.root, error);
      throw error;
    }
    if (!target.metadata.isFile()) {
      throw new Error(`WORKSPACE_NOT_FILE:${target.relativePath}`);
    }
    const targetPath = contractPath(target.relativePath);
    const targetBytes = await readFile(target.real).catch((error) => {
      logWorkspaceFailure('impact.file', relativePath, this.root, error);
      throw new Error('WORKSPACE_READ_FAILED');
    });
    const targetContent = decodeText(targetBytes, targetPath || target.real);
    if (targetContent === undefined) {
      throw new Error(`WORKSPACE_BINARY_FILE:${targetPath}`);
    }

    const targetStructure = extractCodeStructure(targetContent, targetPath, { maxSymbols: 160, maxImports: 80 });
    const exportedSymbols = targetStructure.symbols
      .filter((sym) => sym.exported === true)
      .slice(0, 40)
      .map((sym) => ({
        name: sym.name,
        kind: sym.kind,
        line: sym.line,
        ...(sym.endLine ? { endLine: sym.endLine } : {}),
        ...(sym.signature ? { signature: sym.signature } : {})
      }));

    const IMPACT_SOURCE_EXT_RE = /\.(?:[cm]?[jt]sx?|ets|py|pyi|rs|go|java|kt|cs|c|cc|cpp|h|hpp|json5?)$/iu;
    const isTestFile = (relPath) =>
      /(?:^|\/)(?:test|tests|__tests__|spec|specs|ohtest)\//iu.test(relPath)
      || /\.(?:test|spec)\.[A-Za-z0-9]+$/iu.test(relPath)
      || /(?:^|\/)test_[^/]+\.py$/iu.test(relPath);

    const traversalRoot = target.outside ? target.real : target.root;
    const allFiles = [];
    const allPathsSet = new Set([targetPath]);
    let truncated = false;

    if (!target.outside) {
      const priorityQueue = [target.root];
      const normalQueue = [];
      const lowQueue = [];
      const nextDir = () => priorityQueue.shift() ?? normalQueue.shift() ?? lowQueue.shift();
      let visited = 0;

      while (!truncated) {
        const current = nextDir();
        if (!current) break;
        let children;
        try {
          children = await withTimeout(readdir(current, { withFileTypes: true }), 'readdir');
        } catch (error) {
          if (['ENOENT', 'EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) continue;
          throw error;
        }
        sortGrepChildren(children);
        for (const child of children) {
          if (++visited % 16 === 0) await yieldEventLoop();
          if (allFiles.length >= MAX_GREP_FILES || visited > MAX_GREP_FILES * 2) {
            truncated = true;
            break;
          }
          if (isIgnoredSnapshotDir(child.name)) continue;
          if (child.isFile() && /\.pyc$/iu.test(child.name)) continue;
          const candidate = resolve(current, child.name);
          const candidateRel = contractPath(relative(traversalRoot, candidate));
          if (this.#isExcluded(candidate, candidateRel) || SENSITIVE_PATH.test(candidateRel)) continue;
          const real = child.isSymbolicLink()
            ? await withTimeout(mappedRealpath(candidate), 'realpath').catch(() => null)
            : preferMappedPath(candidate);
          if (!real || !inside(traversalRoot, real)) continue;
          const relPath = contractPath(relative(traversalRoot, real));
          if (this.#isExcluded(real, relPath) || SENSITIVE_PATH.test(relPath)) continue;
          if (child.isDirectory()) {
            const rank = grepChildRank(child);
            if (rank === 0) priorityQueue.push(real);
            else if (rank === 1) normalQueue.push(real);
            else lowQueue.push(real);
          } else if (child.isFile() && IMPACT_SOURCE_EXT_RE.test(relPath)) {
            allPathsSet.add(relPath);
            allFiles.push({ real, relPath });
          }
        }
      }
    }

    const outgoingImports = targetStructure.imports.map((imp) => {
      const resolvedPath = resolveWorkspaceImportPath(targetPath, imp.specifier, allPathsSet);
      return {
        specifier: imp.specifier,
        kind: imp.kind,
        line: imp.line,
        ...(resolvedPath ? { resolvedPath } : {})
      };
    });

    const targetBase = targetPath.split('/').at(-1) ?? targetPath;
    const targetStem = targetBase.replace(/\.[^.]+$/u, '');
    const targetStemLower = targetStem.toLowerCase();
    const stemStemForIndex = targetStemLower === 'index' && targetPath.includes('/')
      ? (targetPath.split('/').at(-2) ?? '').toLowerCase()
      : '';
    const testNameMatchesTarget = (relPath) => {
      const lowerBase = (relPath.split('/').at(-1) ?? '').toLowerCase();
      if (!targetStemLower || targetStemLower.length < 2) return false;
      const escapedStem = targetStemLower.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
      return new RegExp(`(?:^|[._-])${escapedStem}(?:[._-]|\\.(?:test|spec)|\\.|$)`, 'u').test(lowerBase)
        && lowerBase !== targetBase.toLowerCase();
    };

    const importers = [];
    const references = [];
    const testScores = new Map();
    const addTestScore = (relPath, points, reason) => {
      const existing = testScores.get(relPath);
      if (!existing) {
        testScores.set(relPath, { path: relPath, score: points, reasons: new Set([reason]) });
      } else {
        existing.score += points;
        existing.reasons.add(reason);
      }
    };

    const filesToScan = target.outside ? [{ real: target.real, relPath: targetPath }] : allFiles;
    for (const fileInfo of filesToScan) {
      const { real, relPath } = fileInfo;
      const isSelf = relPath === targetPath;
      const isTest = isTestFile(relPath);
      if (isTest && !isSelf && testNameMatchesTarget(relPath)) {
        addTestScore(relPath, 6, 'name_match');
      }

      const metadata = await withTimeout(stat(real), 'stat').catch(() => null);
      if (!metadata || !metadata.isFile() || metadata.size > MAX_GREP_FILE_BYTES) continue;
      let text;
      if (isSelf) {
        text = targetContent;
      } else {
        const bytes = await withTimeout(readFile(real), 'readFile').catch(() => null);
        if (!bytes || bytes.byteLength > MAX_GREP_FILE_BYTES) continue;
        text = decodeText(bytes, relPath);
        if (text === undefined) continue;
      }

      if (!isSelf) {
        const textLower = text.toLowerCase();
        const mightImport = textLower.includes(targetStemLower)
          || (stemStemForIndex && textLower.includes(stemStemForIndex))
          || text.includes('./')
          || text.includes('../')
          || (targetStructure.language === 'python' && /from\s+\./u.test(text));
        if (mightImport) {
          const parsed = extractCodeStructure(text, relPath, { maxSymbols: 0, maxImports: 60 });
          for (const imp of parsed.imports) {
            const resolved = resolveWorkspaceImportPath(relPath, imp.specifier, allPathsSet);
            if (resolved === targetPath) {
              importers.push({
                path: relPath,
                line: imp.line,
                specifier: imp.specifier,
                isTest
              });
              if (isTest) addTestScore(relPath, 10, 'imports_target');
              break;
            }
          }
        }
        if (isTest && (text.includes(targetBase) || (targetStemLower.length >= 4 && textLower.includes(targetStemLower)))) {
          addTestScore(relPath, 4, 'references_target');
        }
      }

      if (cleanSymbol && text.includes(cleanSymbol)) {
        const hits = classifySymbolOccurrencesInContent(text, cleanSymbol, relPath, { maxHits: 20 });
        for (const hit of hits) {
          references.push({
            path: relPath,
            line: hit.line,
            kind: hit.kind,
            preview: hit.preview,
            isTest
          });
          if (isTest && !isSelf) addTestScore(relPath, 4, 'references_target');
        }
      }
    }

    importers.sort((a, b) => Number(a.isTest) - Number(b.isTest) || a.path.localeCompare(b.path) || (a.line - b.line));
    const refKindRank = (ref) => {
      if (ref.kind === 'definition' && !ref.isTest) return 0;
      if (ref.kind === 'call_or_ref' && !ref.isTest) return 1;
      if (ref.kind === 'import' && !ref.isTest) return 2;
      if (ref.kind === 'definition') return 3;
      if (ref.kind === 'call_or_ref') return 4;
      return 5;
    };
    references.sort((a, b) => refKindRank(a) - refKindRank(b) || a.path.localeCompare(b.path) || (a.line - b.line));

    const reasonPriority = ['imports_target', 'name_match', 'references_target'];
    const relatedTests = [...testScores.values()]
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, maxRelatedTests)
      .map((entry) => ({
        path: entry.path,
        reason: reasonPriority.find((r) => entry.reasons.has(r)) ?? 'references_target'
      }));

    const trimmedImporters = importers.slice(0, maxImporters);
    const trimmedReferences = references.slice(0, maxReferences);

    return {
      granted: true,
      path: targetPath,
      language: targetStructure.language,
      totalLines: targetStructure.totalLines,
      exportedSymbols,
      outgoingImports,
      importerCount: importers.length,
      importers: trimmedImporters,
      ...(cleanSymbol ? {
        symbol: cleanSymbol,
        referenceCount: references.length,
        references: trimmedReferences.map(({ isTest: _isTest, ...rest }) => rest)
      } : {}),
      relatedTests,
      truncated: truncated || importers.length > trimmedImporters.length || (Boolean(cleanSymbol) && references.length > trimmedReferences.length)
    };
  }

  // The host passes a digest and character ranges from successful tool reads.
  // A partial window covers only lines fully contained in it.
  async readObservedLines({ path, digest: observedDigest, sizeBytes, ranges }, location) {
    const offset = location?.offsetChars;
    if (offset === undefined && (!Number.isSafeInteger(location) || location < 1)) return;
    if (offset !== undefined && (!Number.isSafeInteger(offset) || !ranges.some(([lo, hi]) => lo <= offset && offset < hi))) return;
    return this.#read(path, 1, 0, undefined, false, false, (content, currentDigest) => {
      if (observedDigest !== currentDigest) return;
      // Source lookups may have started in the middle of a file. Resolve a
      // previously observed character position without exposing unseen lines.
      const line = offset === undefined ? location : content.slice(0, offset).split('\n').length;
      let start = 0;
      const excerpt = [];
      let sawTarget = false;
      for (let number = 1; number <= line + 1 && start < content.length; number++) {
        const newline = content.indexOf('\n', start);
        const end = newline < 0 ? content.length : newline;
        const textEnd = end > start && content[end - 1] === '\r' ? end - 1 : end;
        if (number >= line - 1 && (!location?.exact || number === line) && ranges.some(([lo, hi]) => lo <= start && textEnd <= hi)) {
          excerpt.push(`${number}: ${content.slice(start, Math.min(textEnd, start + 320))}${textEnd - start > 320 ? '…' : ''}`);
          if (number === line) sawTarget = true;
        }
        start = end + 1;
      }
      return sawTarget ? excerpt.join('\n') : undefined;
    }, sizeBytes);
  }

  async #read(relativePath, maxChars, offsetChars, findText, requireUnique, inspectPresentation, projectObservedText, expectedSize) {
    if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > MAX_READ_CHARS) {
      throw new Error('WORKSPACE_INVALID_READ_LIMIT');
    }
    if (!Number.isInteger(offsetChars) || offsetChars < 0) {
      throw new Error('WORKSPACE_INVALID_READ_OFFSET');
    }
    let target;
    try { target = await this.#resolvePath(relativePath); } catch (error) { logWorkspaceFailure('read.resolve', relativePath, this.root, error); throw error; }
    if (!target.metadata.isFile()) throw new Error(`WORKSPACE_NOT_FILE:${target.relativePath}`);
    if (Number.isSafeInteger(expectedSize) && target.metadata.size !== expectedSize) return;
    const path = target.relativePath;
    const isPptx = inspectPresentation && /\.(?:pptx|potx)$/iu.test(path);
    let sizeBytes;
    let fileDigest;
    let pptx;
    let content;
    if (isPptx) {
      if (target.metadata.size > MAX_PPTX_BYTES) throw new Error('WORKSPACE_PPTX_SIZE_LIMIT');
      const file = await open(target.real, 'r');
      try {
        const sameFile = metadata => metadata.isFile() &&
          ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].every(key => metadata[key] === target.metadata[key]);
        if (!sameFile(await file.stat())) throw new Error('WORKSPACE_BINARY_CHANGED');
        // Stream the digest in bounded chunks and read ZIP XML parts directly
        // from the file handle so large decks with embedded media never buffer
        // tens or hundreds of megabytes in RAM.
        const hash = createHash('sha256');
        const chunkBuf = Buffer.allocUnsafe(Math.min(256 * 1024, Math.max(1, target.metadata.size)));
        let totalRead = 0;
        while (totalRead < target.metadata.size) {
          const toRead = Math.min(chunkBuf.length, target.metadata.size - totalRead);
          const { bytesRead } = await withTimeout(file.read(chunkBuf, 0, toRead, totalRead), 'read');
          if (!bytesRead) throw new Error('WORKSPACE_BINARY_CHANGED');
          hash.update(bytesRead === chunkBuf.length ? chunkBuf : chunkBuf.subarray(0, bytesRead));
          totalRead += bytesRead;
        }
        const { slideCount, entryCount, excerpts } = await readPptxMetadataFromFileHandle(file, target.metadata.size, { includeSlideText: true })
          .catch(() => { throw new Error('WORKSPACE_PPTX_INVALID_OR_UNSUPPORTED'); });
        // The path may have moved or access may have changed while reading.
        const current = await this.#resolvePath(relativePath);
        if (current.real !== target.real || !sameFile(current.metadata) || !sameFile(await file.stat())) {
          throw new Error('WORKSPACE_BINARY_CHANGED');
        }
        sizeBytes = target.metadata.size;
        fileDigest = `sha256:${hash.digest('hex')}`;
        pptx = { slideCount, entryCount };
        content = [
          `PPTX: ${slideCount} slides; ${entryCount} ZIP entries. Slide text excerpts (up to 512 characters each):`,
          ...excerpts.map((text, index) => `Slide ${index + 1}: ${text}`)
        ].join('\n');
      } finally {
        await file.close();
      }
    } else {
      const bytes = await readFile(target.real).catch((error) => { logWorkspaceFailure('read.file', relativePath, this.root, error); throw new Error('WORKSPACE_READ_FAILED'); });
      sizeBytes = bytes.byteLength;
      fileDigest = digest(bytes);
      content = decodeText(bytes, path || target.real);
    }
    if (content === undefined) throw new Error(`WORKSPACE_BINARY_FILE:${path}`);
    if (projectObservedText) return projectObservedText(content, fileDigest);
    let match;
    let matchCount;
    let matchOffsets = [];
    if (findText !== undefined) {
      match = content.indexOf(findText, offsetChars);
      if (requireUnique && match >= 0) {
        for (let cursor = match; cursor >= 0 && matchOffsets.length < MAX_MATCH_PREVIEWS;) {
          matchOffsets.push(cursor);
          cursor = content.indexOf(findText, cursor + Math.max(findText.length, 1));
        }
        if (matchOffsets.length > 1) matchCount = 2;
      }
    }
    const start = match === undefined ? offsetChars : match < 0 ? content.length : match;
    const locatorMiss = findText !== undefined && requireUnique && (match < 0 || matchCount !== undefined);
    const locatorErrorCode = match < 0 ? 'EXCERPT_NOT_FOUND' : matchCount !== undefined ? 'EXCERPT_AMBIGUOUS' : undefined;
    const contentSlice = content.slice(start, start + maxChars);
    const focusStartLine = match === undefined || match < 0 || locatorMiss ? undefined : 1 + countLinesBefore(content, start);
    const focusEndLine = focusStartLine === undefined ? undefined : (contentSlice.length === 0 ? focusStartLine : focusStartLine + countNewlinesInSlice(contentSlice));
    return {
      path,
      sizeBytes,
      digest: fileDigest,
      ...(pptx ? { format: 'PPTX', pptx } : {}),
      content: contentSlice,
      truncated: start + maxChars < content.length,
      ...(match === undefined ? {} : {
        found: match >= 0 && !locatorMiss,
        offsetChars: start,
        ...(focusStartLine !== undefined ? { startLine: focusStartLine, endLine: focusEndLine } : {}),
        ...(locatorErrorCode ? {
          errorCode: locatorErrorCode,
          nextAction: 'RETRY_WITH_UNIQUE_LOCATOR_OR_LIST',
          ...(matchCount !== undefined ? { matchCount } : { matchCount: 0 }),
          ...(locatorErrorCode === 'EXCERPT_AMBIGUOUS' ? {
            matches: matchOffsets.map((offsetChars) => {
              let line = 1;
              for (let i = 0; i < offsetChars; i += 1) {
                if (content.charCodeAt(i) === 10) line += 1;
              }
              return {
                line,
                offsetChars,
                preview: content.slice(
                  Math.max(0, offsetChars - Math.floor(MATCH_PREVIEW_CHARS / 3)),
                  Math.min(content.length, offsetChars + findText.length + MATCH_PREVIEW_CHARS)
                ).slice(0, MATCH_PREVIEW_CHARS)
              };
            }),
            ...(() => {
              const defs = findSymbolDefinitions(
                extractCodeStructure(content, path, { maxSymbols: 120, maxImports: 0 }),
                findText.trim()
              );
              return defs.length > 0
                ? { symbolDefinitions: defs.slice(0, 5).map(({ name, kind, line, signature }) => ({ name, kind, line, signature })) }
                : {};
            })()
          } : {})
        } : {})
      })
    };
  }
}

export const readonlyWorkspacePlugin = (workspace) => cordisPlugin((ctx) => {
  ctx.provide('workspaceReadonly', workspace);
}, 'workspace-readonly');
