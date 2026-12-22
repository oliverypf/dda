import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

export const PRUNE_CACHE_SCHEMA_VERSION = 1;

const SKIP_TOP_LEVEL_DIRS = new Set([
  '@types',
  'undici-types',
  '.bin',
  '.cache'
]);

const SKIP_PACKAGE_SUBDIRS = new Set([
  'test',
  'tests',
  '__tests__',
  'doc',
  'docs',
  'example',
  'examples',
  '.github'
]);

const SKIP_EXACT_REL_PATHS = new Set([
  'playwright/lib',
  'playwright-core/lib/vite',
  'zod/src',
  'pptxgenjs/dist/pptxgen.bundle.js',
  'pptxgenjs/dist/pptxgen.min.js'
]);

const SKIP_FILE_PATTERNS = [
  /\.d\.[cm]?ts$/iu,
  /\.map$/iu,
  /\.[cm]?ts$/iu,
  /\.(?:md|markdown)$/iu,
  /^(?:readme|changelog|history|authors|contributors|contributing)(?:\.[^.]+)?$/iu,
  /\.flow$/iu,
  /^tsconfig(?:\.[^.]+)?\.json$/iu,
  /^\.(?:eslintrc|prettierrc|npmignore|editorconfig|gitattributes|gitignore)/iu,
  /^\.DS_Store$/u
];

export function shouldPruneNodeModulesEntry(relPosixPath, isDirectory) {
  const normalized = String(relPosixPath ?? '').replace(/\\/gu, '/').replace(/^\/+/u, '');
  if (!normalized) return false;
  if (SKIP_EXACT_REL_PATHS.has(normalized)) return true;
  const segments = normalized.split('/');
  if (segments.length === 1 && isDirectory && SKIP_TOP_LEVEL_DIRS.has(segments[0])) {
    return true;
  }
  const baseName = segments[segments.length - 1];
  if (isDirectory) {
    // Only skip test/docs/example directories inside packages, not package names themselves.
    const isPackageRoot = segments.length === 1 || (segments[0].startsWith('@') && segments.length === 2);
    if (!isPackageRoot && SKIP_PACKAGE_SUBDIRS.has(baseName.toLowerCase())) {
      return true;
    }
    return false;
  }
  return SKIP_FILE_PATTERNS.some((pattern) => pattern.test(baseName));
}

export function resolveRuntimeBundleCacheDir({
  runtimeRoot,
  platform = process.platform,
  environment = process.env
} = {}) {
  if (environment?.DDA_RUNTIME_BUNDLE_CACHE_DIR?.trim()) {
    return resolve(environment.DDA_RUNTIME_BUNDLE_CACHE_DIR.trim());
  }
  if (platform === 'win32' && environment?.LOCALAPPDATA?.trim()) {
    return join(environment.LOCALAPPDATA.trim(), 'dda', 'runtime-bundle-cache');
  }
  return join(runtimeRoot, '.runtime-bundle-cache');
}

async function computeRuntimeNodeModulesFingerprint(runtimeRoot) {
  const entries = [`schema:${PRUNE_CACHE_SCHEMA_VERSION}`];
  for (const manifestName of ['package.json', 'package-lock.json']) {
    const filePath = join(runtimeRoot, manifestName);
    try {
      const info = await stat(filePath);
      const content = await readFile(filePath);
      const digest = createHash('sha256').update(content).digest('hex');
      entries.push(`${manifestName}:${info.size}:${digest}`);
    } catch {
      entries.push(`${manifestName}:missing`);
    }
  }
  const nodeModulesDir = join(runtimeRoot, 'node_modules');
  const topEntries = (await readdir(nodeModulesDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of topEntries) {
    if (SKIP_TOP_LEVEL_DIRS.has(entry.name)) continue;
    if (entry.isDirectory() && entry.name.startsWith('@')) {
      const scopedDir = join(nodeModulesDir, entry.name);
      const scopedChildren = (await readdir(scopedDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
      for (const child of scopedChildren) {
        const pkgPath = join(scopedDir, child.name, 'package.json');
        const info = await stat(pkgPath).catch(() => undefined);
        entries.push(`${entry.name}/${child.name}:${info ? `${info.size}:${Math.trunc(info.mtimeMs)}` : 'none'}`);
      }
    } else if (entry.isDirectory()) {
      const pkgPath = join(nodeModulesDir, entry.name, 'package.json');
      const info = await stat(pkgPath).catch(() => undefined);
      entries.push(`${entry.name}:${info ? `${info.size}:${Math.trunc(info.mtimeMs)}` : 'none'}`);
    }
  }
  return `sha256:${createHash('sha256').update(entries.join('\n')).digest('hex')}`;
}

async function copyPrunedTree(srcRoot, dstRoot, relPrefix = '', stats = { copiedFiles: 0, skippedFiles: 0, skippedDirs: 0 }) {
  const entries = await readdir(srcRoot, { withFileTypes: true });
  let createdDir = false;
  const ensureDir = async () => {
    if (!createdDir) {
      await mkdir(dstRoot, { recursive: true });
      createdDir = true;
    }
  };

  for (const entry of entries) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const srcPath = join(srcRoot, entry.name);
    const dstPath = join(dstRoot, entry.name);

    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      const resolved = await stat(srcPath).catch(() => undefined);
      if (!resolved) continue;
      isDir = resolved.isDirectory();
      isFile = resolved.isFile();
    }

    if (shouldPruneNodeModulesEntry(rel, isDir)) {
      if (isDir) stats.skippedDirs += 1;
      else stats.skippedFiles += 1;
      continue;
    }

    if (isDir) {
      await copyPrunedTree(srcPath, dstPath, rel, stats);
    } else if (isFile) {
      await ensureDir();
      await copyFile(srcPath, dstPath);
      stats.copiedFiles += 1;
    }
  }
  return stats;
}

export async function preparePrunedRuntimeNodeModules({
  runtimeRoot,
  cacheRoot = resolveRuntimeBundleCacheDir({ runtimeRoot })
} = {}) {
  const srcNodeModules = join(runtimeRoot, 'node_modules');
  if (!existsSync(srcNodeModules)) {
    throw new Error(`runtime/node_modules missing: ${srcNodeModules}`);
  }
  await mkdir(cacheRoot, { recursive: true });

  const fingerprint = await computeRuntimeNodeModulesFingerprint(runtimeRoot);
  const prunedNodeModulesDir = join(cacheRoot, 'node_modules');
  const metaPath = join(cacheRoot, '.cache-fingerprint.json');

  try {
    const raw = await readFile(metaPath, 'utf8');
    const saved = JSON.parse(raw);
    if (saved?.schemaVersion === PRUNE_CACHE_SCHEMA_VERSION && saved?.fingerprint === fingerprint && existsSync(prunedNodeModulesDir)) {
      return {
        nodeModulesDir: prunedNodeModulesDir,
        cacheRoot,
        fingerprint,
        cacheHit: true,
        copiedFiles: saved.copiedFiles ?? 0,
        skippedFiles: saved.skippedFiles ?? 0,
        skippedDirs: saved.skippedDirs ?? 0
      };
    }
  } catch {
    // Cache miss or corrupted metadata; rebuild cleanly below.
  }

  const tmpDir = join(cacheRoot, `node_modules.tmp-${process.pid}-${Date.now()}`);
  try {
    const stats = await copyPrunedTree(srcNodeModules, tmpDir);
    await rm(prunedNodeModulesDir, { recursive: true, force: true, maxRetries: 3 });
    await rename(tmpDir, prunedNodeModulesDir);
    await writeFile(metaPath, JSON.stringify({
      schemaVersion: PRUNE_CACHE_SCHEMA_VERSION,
      fingerprint,
      updatedAtMs: Date.now(),
      ...stats
    }, null, 2), 'utf8');
    return {
      nodeModulesDir: prunedNodeModulesDir,
      cacheRoot,
      fingerprint,
      cacheHit: false,
      ...stats
    };
  } catch (error) {
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    throw error;
  }
}

export async function writeBundledAppVersionFile({ cacheRoot, version } = {}) {
  const trimmed = String(version ?? '').trim();
  if (!trimmed) {
    throw new Error('App version must be a non-empty string');
  }
  await mkdir(cacheRoot, { recursive: true });
  const versionFile = join(cacheRoot, 'app-version.txt');
  const current = await readFile(versionFile, 'utf8').catch(() => undefined);
  if (current?.trim() !== trimmed) {
    await writeFile(versionFile, `${trimmed}\n`, 'utf8');
  }
  return versionFile;
}
