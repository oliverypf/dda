import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, createReadStream, existsSync, openSync, readFileSync } from 'node:fs';
import { copyFile, cp, mkdir, open, readdir, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectPaths } from './windows-path.mjs';
import { ensureTauriBuildPrerequisites } from './ensure-build-deps.mjs';
import { runDesktopFrontendBuild } from './build.mjs';
import {
  preparePrunedRuntimeNodeModules,
  resolveRuntimeBundleCacheDir,
  writeBundledAppVersionFile
} from './prune-runtime-bundle.mjs';
import { desktopBuildSourceExecutable, stageDesktopBuild } from './stage-desktop-build.mjs';

const DESKTOP_BINARY_FINGERPRINT_SCHEMA = 'v3';
const DESKTOP_FRONTEND_FINGERPRINT_SCHEMA = 'v1';

const DESKTOP_FRONTEND_INPUT_ENTRIES = [
  'package.json',
  'package-lock.json',
  'index.html',
  'vite.config.ts',
  'tsconfig.json',
  'src'
];

const VERSION_NORMALIZED_MANIFESTS = new Set([
  'package.json',
  'package-lock.json',
  'src-tauri/tauri.conf.json',
  'src-tauri/Cargo.toml'
]);

const DESKTOP_BINARY_INPUT_ENTRIES = [
  'package.json',
  'package-lock.json',
  'index.html',
  'vite.config.ts',
  'tsconfig.json',
  'src',
  'src-tauri/Cargo.toml',
  'src-tauri/Cargo.lock',
  'src-tauri/build.rs',
  'src-tauri/tauri.conf.json',
  'src-tauri/src',
  'src-tauri/capabilities',
  'src-tauri/icons'
];

const WORKSPACE_BINARY_INPUT_ENTRIES = [
  'packages/workbench-shared/src'
];

const emitBuildStage = (stage, status, extra = {}) => {
  console.log(`DDA_BUILD_STAGE ${JSON.stringify({ version: 1, stage, status, ...extra })}`);
};

function normalizeManifestForFingerprint(relPath, raw) {
  if (relPath === 'src-tauri/Cargo.toml') {
    const lines = raw.split(/\r?\n/u);
    let inPackage = false;
    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (/^\[.+\]$/u.test(trimmed)) {
        inPackage = trimmed === '[package]';
        continue;
      }
      if (inPackage && /^version\s*=\s*"[^"]+"/u.test(trimmed)) {
        lines[i] = lines[i].replace(/(version\s*=\s*")[^"]+(")/u, '$1<VERSION>$2');
        break;
      }
    }
    return lines.join('\n');
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      if ('version' in parsed) parsed.version = '<VERSION>';
      if (relPath === 'package-lock.json' && parsed.packages && typeof parsed.packages === 'object' && parsed.packages['']) {
        parsed.packages[''].version = '<VERSION>';
      }
      return JSON.stringify(parsed);
    }
  } catch {
    // Fall back to raw text if manifest cannot be parsed.
  }
  return raw;
}

const collectInputEntries = async (root, relPath, out, prefix = '') => {
  const full = join(root, relPath);
  let info;
  try {
    info = await stat(full);
  } catch {
    return;
  }
  if (info.isDirectory()) {
    const children = (await readdir(full)).sort();
    for (const child of children) {
      await collectInputEntries(root, `${relPath}/${child}`, out, prefix);
    }
    return;
  }
  if (info.isFile()) {
    const entryKey = `${prefix}${relPath}`;
    if (!prefix && VERSION_NORMALIZED_MANIFESTS.has(relPath)) {
      const raw = await readFile(full, 'utf8');
      const normalized = normalizeManifestForFingerprint(relPath, raw);
      const digest = createHash('sha256').update(normalized).digest('hex');
      out.push(`${entryKey}:normalized:${digest}`);
      return;
    }
    out.push(`${entryKey}:${info.size}:${Math.trunc(info.mtimeMs)}`);
  }
};

export async function computeDesktopBinaryInputFingerprint({ desktopRoot, workspaceRoot, profile = 'release' } = {}) {
  const entries = [`schema:${DESKTOP_BINARY_FINGERPRINT_SCHEMA}`, `profile:${profile}`];
  for (const rel of DESKTOP_BINARY_INPUT_ENTRIES) {
    await collectInputEntries(desktopRoot, rel, entries);
  }
  const resolvedWorkspaceRoot = workspaceRoot
    ?? (desktopRoot && basename(resolve(desktopRoot)).toLowerCase() === 'desktop'
      ? dirname(resolve(desktopRoot))
      : undefined);
  if (resolvedWorkspaceRoot) {
    for (const rel of WORKSPACE_BINARY_INPUT_ENTRIES) {
      await collectInputEntries(resolvedWorkspaceRoot, rel, entries, 'workspace:');
    }
  }
  return `sha256:${createHash('sha256').update(entries.join('\n')).digest('hex')}`;
}

export async function computeDesktopFrontendInputFingerprint({ desktopRoot, workspaceRoot } = {}) {
  const entries = [`schema:${DESKTOP_FRONTEND_FINGERPRINT_SCHEMA}`];
  for (const rel of DESKTOP_FRONTEND_INPUT_ENTRIES) {
    await collectInputEntries(desktopRoot, rel, entries);
  }
  const resolvedWorkspaceRoot = workspaceRoot
    ?? (desktopRoot && basename(resolve(desktopRoot)).toLowerCase() === 'desktop'
      ? dirname(resolve(desktopRoot))
      : undefined);
  if (resolvedWorkspaceRoot) {
    for (const rel of WORKSPACE_BINARY_INPUT_ENTRIES) {
      await collectInputEntries(resolvedWorkspaceRoot, rel, entries, 'workspace:');
    }
  }
  return `sha256:${createHash('sha256').update(entries.join('\n')).digest('hex')}`;
}

async function computeDistSnapshot(desktopRoot) {
  const distDir = join(desktopRoot, 'dist');
  const indexHtml = join(distDir, 'index.html');
  if (!existsSync(indexHtml)) return undefined;
  const entries = [];
  await collectInputEntries(desktopRoot, 'dist', entries);
  if (entries.length === 0) return undefined;
  return `sha256:${createHash('sha256').update(entries.join('\n')).digest('hex')}`;
}

export async function ensureDesktopFrontendBuilt({
  desktopRoot,
  workspaceRoot,
  cacheDir,
  force = false,
  buildImpl = runDesktopFrontendBuild,
  env
} = {}) {
  const startedAt = Date.now();
  const metaDir = cacheDir ?? resolveCargoBuildTargetDir({ desktopRoot });
  const metaPath = join(metaDir, '.dda-frontend-fingerprint.json');
  const inputFingerprint = await computeDesktopFrontendInputFingerprint({ desktopRoot, workspaceRoot });
  if (!force) {
    const distSnapshot = await computeDistSnapshot(desktopRoot);
    if (distSnapshot) {
      try {
        const saved = JSON.parse(await readFile(metaPath, 'utf8'));
        if (saved?.schema === DESKTOP_FRONTEND_FINGERPRINT_SCHEMA
          && saved?.inputFingerprint === inputFingerprint
          && saved?.distSnapshot === distSnapshot) {
          return {
            ok: true,
            exitCode: 0,
            cacheHit: true,
            inputFingerprint,
            distSnapshot,
            durationMs: Date.now() - startedAt
          };
        }
      } catch {
        // Cache miss or unreadable metadata; rebuild frontend below.
      }
    }
  }
  const result = await buildImpl({ desktopRoot, env });
  if (!result?.ok) {
    return {
      ok: false,
      exitCode: result?.exitCode || 1,
      cacheHit: false,
      inputFingerprint,
      durationMs: Date.now() - startedAt
    };
  }
  const distSnapshot = await computeDistSnapshot(desktopRoot);
  if (distSnapshot) {
    await mkdir(metaDir, { recursive: true }).catch(() => {});
    await writeFile(metaPath, JSON.stringify({
      schema: DESKTOP_FRONTEND_FINGERPRINT_SCHEMA,
      inputFingerprint,
      distSnapshot,
      updatedAtMs: Date.now()
    }, null, 2), 'utf8').catch(() => {});
  }
  return {
    ok: true,
    exitCode: 0,
    cacheHit: false,
    inputFingerprint,
    distSnapshot,
    durationMs: Date.now() - startedAt
  };
}

const fingerprintMetadataPath = (executablePath) => `${executablePath}.build-fingerprint.json`;

const readFingerprintMetadata = async (executablePath) => {
  try {
    const raw = await readFile(fingerprintMetadataPath(executablePath), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const writeFingerprintMetadata = async (executablePath, metadata) => {
  try {
    await writeFile(fingerprintMetadataPath(executablePath), JSON.stringify(metadata, null, 2), 'utf8');
  } catch {
    // Non-fatal: incremental cache is best-effort.
  }
};

export const fullLocalBuildEnvironment = (environment) => {
  const next = { ...environment };
  delete next.NAPI_RS_NATIVE_LIBRARY_PATH;
  delete next.NAPI_RS_FORCE_WASI;
  next.DDA_BUILD_RELEASE_CHANNEL = 'WINDOWS_FULL_LOCAL';
  return next;
};

export function resolveRustLldLinker({
  platform = process.platform,
  arch = process.arch,
  environment = process.env,
  exists = existsSync,
  spawn = spawnSync
} = {}) {
  if (platform !== 'win32') return undefined;
  if (environment?.DDA_USE_MSVC_LINK === '1') return undefined;
  const hostTriple = arch === 'arm64'
    ? 'aarch64-pc-windows-msvc'
    : arch === 'x64'
      ? 'x86_64-pc-windows-msvc'
      : undefined;
  if (!hostTriple) return undefined;
  try {
    const probe = spawn('rustc', ['--print', 'sysroot'], {
      encoding: 'utf8',
      windowsHide: true,
      env: environment
    });
    if (probe.status !== 0 || !probe.stdout) return undefined;
    const sysroot = String(probe.stdout).trim();
    if (!sysroot) return undefined;
    const lldPath = join(sysroot, 'lib', 'rustlib', hostTriple, 'bin', 'rust-lld.exe');
    return exists(lldPath) ? lldPath : undefined;
  } catch {
    return undefined;
  }
}

export function resolveNativeCrossLinker({
  workspaceRoot,
  platform = process.platform,
  arch = process.arch,
  environment = process.env,
  exists = existsSync,
  readText = (filePath) => readFileSync(filePath, 'utf8')
} = {}) {
  if (platform !== 'win32' || arch !== 'arm64') return undefined;
  if (environment?.CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER?.trim()) return undefined;
  if (!workspaceRoot) return undefined;
  const configPath = join(workspaceRoot, '.cargo', 'config.toml');
  if (!exists(configPath)) return undefined;
  try {
    const raw = readText(configPath);
    const match = /^\s*linker\s*=\s*['"]([^'"]+)['"]/mu.exec(raw);
    if (!match) return undefined;
    const configured = match[1];
    if (!/\\Hostx64\\/iu.test(configured)) return undefined;
    const arm64HostLinker = configured.replace(/\\Hostx64\\/iu, '\\Hostarm64\\');
    return exists(arm64HostLinker) ? arm64HostLinker : undefined;
  } catch {
    return undefined;
  }
}

export function resolveCargoBuildTargetDir({
  desktopRoot,
  platform = process.platform,
  environment = process.env
} = {}) {
  if (environment?.CARGO_TARGET_DIR?.trim()) {
    return resolve(desktopRoot, 'src-tauri', environment.CARGO_TARGET_DIR.trim());
  }
  if (platform === 'win32' && environment?.LOCALAPPDATA?.trim()) {
    return join(environment.LOCALAPPDATA.trim(), 'dda', 'cargo-target');
  }
  return join(desktopRoot, 'src-tauri', 'target');
}

async function syncDirectoryIncremental(srcDir, dstDir) {
  await mkdir(dstDir, { recursive: true });
  const [srcEntries, dstEntries] = await Promise.all([
    readdir(srcDir, { withFileTypes: true }),
    readdir(dstDir, { withFileTypes: true }).catch(() => [])
  ]);
  const srcNames = new Set(srcEntries.map((entry) => entry.name));
  const removals = dstEntries
    .filter((entry) => !srcNames.has(entry.name))
    .map((entry) => rm(join(dstDir, entry.name), { recursive: true, force: true, maxRetries: 3 }));
  if (removals.length > 0) await Promise.all(removals);

  const dstByName = new Map(dstEntries.map((entry) => [entry.name, entry]));
  for (const entry of srcEntries) {
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    let srcStat;
    if (entry.isSymbolicLink()) {
      srcStat = await stat(srcPath).catch(() => undefined);
      if (!srcStat) continue;
      isDir = srcStat.isDirectory();
      isFile = srcStat.isFile();
    }
    if (isDir) {
      const existingDst = dstByName.get(entry.name);
      if (existingDst && !existingDst.isDirectory()) {
        await rm(dstPath, { recursive: true, force: true, maxRetries: 3 });
      }
      await syncDirectoryIncremental(srcPath, dstPath);
    } else if (isFile) {
      srcStat ??= await stat(srcPath);
      const dstStat = await stat(dstPath).catch(() => undefined);
      if (dstStat?.isFile()
        && dstStat.size === srcStat.size
        && Math.trunc(dstStat.mtimeMs) === Math.trunc(srcStat.mtimeMs)) {
        continue;
      }
      if (dstStat && !dstStat.isFile()) {
        await rm(dstPath, { recursive: true, force: true, maxRetries: 3 });
      }
      await copyFile(srcPath, dstPath);
      await utimes(dstPath, srcStat.atime, srcStat.mtime).catch(() => {});
    }
  }
}

const WORKSPACE_MIRROR_HARNESS_PACKAGES = Object.freeze(['harness-model', 'harness-core']);

const isInsideDir = (parent, child) => {
  const rel = relative(parent, child);
  return Boolean(rel && !rel.startsWith('..') && !isAbsolute(rel));
};

async function syncFileIncremental(srcPath, dstPath) {
  const [srcStat, dstStat] = await Promise.all([
    stat(srcPath),
    stat(dstPath).catch(() => undefined)
  ]);
  if (dstStat?.isFile()
    && dstStat.size === srcStat.size
    && Math.trunc(dstStat.mtimeMs) === Math.trunc(srcStat.mtimeMs)) {
    return;
  }
  await mkdir(dirname(dstPath), { recursive: true });
  if (dstStat && !dstStat.isFile()) {
    await rm(dstPath, { recursive: true, force: true, maxRetries: 3 });
  }
  await copyFile(srcPath, dstPath);
  await utimes(dstPath, srcStat.atime, srcStat.mtime).catch(() => {});
}

export async function syncWorkspaceRuntimeMirror({
  workspaceSourceExecutable,
  workspaceRoot,
  appVersionFile,
  prunedNodeModulesDir
} = {}) {
  if (!workspaceSourceExecutable || !workspaceRoot) return false;
  const workspaceProfileDir = dirname(workspaceSourceExecutable);
  const bundledRuntimeDir = join(workspaceProfileDir, 'runtime');
  const srcRuntimeDir = join(workspaceRoot, 'runtime');
  if (!existsSync(join(srcRuntimeDir, 'src'))) return false;

  const syncedTargets = new Set();
  const markSynced = (targetPath) => syncedTargets.add(resolve(targetPath));

  const dstSrcDir = join(bundledRuntimeDir, 'src');
  await syncDirectoryIncremental(join(srcRuntimeDir, 'src'), dstSrcDir);
  markSynced(dstSrcDir);

  for (const fileName of ['package.json', 'package-lock.json', 'model-config.example.json']) {
    const srcFile = join(srcRuntimeDir, fileName);
    if (!existsSync(srcFile)) continue;
    const dstFile = join(bundledRuntimeDir, fileName);
    await syncFileIncremental(srcFile, dstFile);
    markSynced(dstFile);
  }

  for (const pkg of WORKSPACE_MIRROR_HARNESS_PACKAGES) {
    const srcPkgRoot = join(workspaceRoot, 'packages', pkg);
    const dstPkgRoot = join(workspaceProfileDir, 'packages', pkg);
    const srcPkgSrc = join(srcPkgRoot, 'src');
    if (existsSync(srcPkgSrc)) {
      const dstPkgSrc = join(dstPkgRoot, 'src');
      await syncDirectoryIncremental(srcPkgSrc, dstPkgSrc);
      markSynced(dstPkgSrc);
    }
    const srcPkgJson = join(srcPkgRoot, 'package.json');
    if (existsSync(srcPkgJson)) {
      const dstPkgJson = join(dstPkgRoot, 'package.json');
      await syncFileIncremental(srcPkgJson, dstPkgJson);
      markSynced(dstPkgJson);
    }
  }

  const tauriRoot = join(workspaceRoot, 'desktop', 'src-tauri');
  const tauriConfPath = join(tauriRoot, 'tauri.conf.json');
  if (existsSync(tauriConfPath)) {
    const parsedConfig = JSON.parse(await readFile(tauriConfPath, 'utf8'));
    const resources = Object.entries(parsedConfig?.bundle?.resources ?? {});
    for (const [source, destination] of resources) {
      if (destination === 'runtime/node_modules') continue;
      const from = resolve(tauriRoot, source);
      const to = resolve(workspaceProfileDir, destination);
      if (!isInsideDir(workspaceProfileDir, to)) continue;
      if (syncedTargets.has(to)) continue;
      if (!existsSync(from)) continue;
      const info = await stat(from).catch(() => undefined);
      if (!info) continue;
      if (info.isDirectory()) {
        await syncDirectoryIncremental(from, to);
        markSynced(to);
      } else if (info.isFile()) {
        await syncFileIncremental(from, to);
        markSynced(to);
      }
    }
  }

  const dstNodeModules = join(bundledRuntimeDir, 'node_modules');
  if (!existsSync(dstNodeModules)) {
    const fallbackModules = (prunedNodeModulesDir && existsSync(prunedNodeModulesDir))
      ? resolve(prunedNodeModulesDir)
      : join(srcRuntimeDir, 'node_modules');
    if (existsSync(fallbackModules)) {
      await mkdir(bundledRuntimeDir, { recursive: true });
      try {
        await symlink(fallbackModules, dstNodeModules, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        await cp(fallbackModules, dstNodeModules, { recursive: true, dereference: true });
      }
    }
  }

  if (typeof appVersionFile === 'string' && appVersionFile && existsSync(appVersionFile)) {
    await copyFile(appVersionFile, join(workspaceProfileDir, 'app-version.txt'));
  }
  return true;
}

const TRANSIENT_LOCK_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);

export async function replaceWorkspaceBinaryFile(srcFile, dstFile, {
  copyImpl = copyFile,
  renameImpl = rename,
  rmImpl = rm,
  retryAttempts = 5,
  retryDelayMs = 200,
  now = () => new Date()
} = {}) {
  const attempts = Math.max(1, Number.isInteger(retryAttempts) ? retryAttempts : 1);
  const tmpFile = `${dstFile}.sync-${process.pid}-${randomUUID().slice(0, 8)}.tmp`;
  let tmpMoved = false;
  try {
    await copyImpl(srcFile, tmpFile);
    let lastLockError;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        await renameImpl(tmpFile, dstFile);
        tmpMoved = true;
        return { path: dstFile, disposition: 'REPLACED' };
      } catch (error) {
        if (!TRANSIENT_LOCK_ERROR_CODES.has(error?.code)) throw error;
        lastLockError = error;
        if (attempt + 1 < attempts && retryDelayMs > 0) {
          await sleepMs(retryDelayMs);
        }
      }
    }
    if (!/\.exe$/iu.test(dstFile)) throw lastLockError;
    const backup = dstFile.replace(/\.exe$/iu, `.locked-before-${timestamp(now())}.exe`);
    await renameImpl(dstFile, backup);
    console.log(`DDA_BUILD_TARGET ${JSON.stringify({ version: 1, disposition: 'RENAMED_LOCKED_TARGET', path: dstFile, backup })}`);
    await renameImpl(tmpFile, dstFile);
    tmpMoved = true;
    return { path: dstFile, backup, disposition: 'RENAMED_LOCKED_TARGET' };
  } finally {
    if (!tmpMoved) {
      await rmImpl(tmpFile, { force: true }).catch(() => {});
    }
  }
}

export async function syncCargoOutputsToWorkspace({
  cargoSourceExecutable,
  workspaceSourceExecutable,
  bundles = [],
  compileStartedAtMs = 0,
  skipExecutable = false,
  replaceBinary = replaceWorkspaceBinaryFile
} = {}) {
  if (!cargoSourceExecutable || !workspaceSourceExecutable) return;
  if (resolve(cargoSourceExecutable) === resolve(workspaceSourceExecutable)) return;

  await mkdir(dirname(workspaceSourceExecutable), { recursive: true });
  const cargoProfileDir = dirname(cargoSourceExecutable);
  const workspaceProfileDir = dirname(workspaceSourceExecutable);
  if (!skipExecutable) {
    await replaceBinary(cargoSourceExecutable, workspaceSourceExecutable);
  }

  const folderSpec = [
    { kind: 'nsis', pattern: /\.exe$/iu },
    { kind: 'msi', pattern: /\.msi$/iu }
  ];
  for (const { kind, pattern } of folderSpec) {
    if (bundles.length > 0 && !bundles.includes(kind)) continue;
    const srcDir = join(cargoProfileDir, 'bundle', kind);
    let names;
    try {
      names = (await readdir(srcDir)).filter((name) => pattern.test(name)).sort();
    } catch {
      continue;
    }
    const dstDir = join(workspaceProfileDir, 'bundle', kind);
    await mkdir(dstDir, { recursive: true });
    for (const name of names) {
      const srcFile = join(srcDir, name);
      const dstFile = join(dstDir, name);
      const srcStat = await stat(srcFile).catch(() => undefined);
      if (!srcStat?.isFile()) continue;
      const dstExists = existsSync(dstFile);
      if (!dstExists || srcStat.mtimeMs >= compileStartedAtMs - 2000) {
        await copyFile(srcFile, dstFile);
      }
    }
  }
}

export function defaultIsProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

const sleepMs = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

export async function acquireBuildLock({
  lockPath,
  metadata = {},
  pollIntervalMs = 500,
  maxWaitMs = 25 * 60 * 1000,
  staleUnreadableMs = 15_000,
  isProcessAlive = defaultIsProcessAlive,
  onWait,
  now = () => Date.now()
} = {}) {
  await mkdir(dirname(lockPath), { recursive: true });
  const token = randomUUID();
  const waitStart = now();
  let notifiedWait = false;

  while (true) {
    try {
      const handle = await open(lockPath, 'wx');
      try {
        await handle.writeFile(JSON.stringify({
          version: 1,
          token,
          pid: process.pid,
          startedAtMs: now(),
          ...metadata
        }, null, 2), 'utf8');
      } finally {
        await handle.close();
      }

      let released = false;
      const release = async () => {
        if (released) return;
        released = true;
        try {
          const currentRaw = await readFile(lockPath, 'utf8');
          const current = JSON.parse(currentRaw);
          if (current?.token && current.token !== token) return;
        } catch {
          // Lock file already removed or unreadable; best-effort cleanup below.
        }
        await rm(lockPath, { force: true }).catch(() => {});
      };

      return {
        lockPath,
        token,
        waitedMs: Math.max(0, now() - waitStart),
        release
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;

      let holder;
      let unreadable = false;
      try {
        holder = JSON.parse(await readFile(lockPath, 'utf8'));
      } catch {
        unreadable = true;
      }

      if (holder && Number.isInteger(holder.pid) && holder.pid > 0 && !isProcessAlive(holder.pid)) {
        await rm(lockPath, { force: true }).catch(() => {});
        continue;
      }

      if (unreadable) {
        try {
          const info = await stat(lockPath);
          if (now() - info.mtimeMs >= staleUnreadableMs) {
            await rm(lockPath, { force: true }).catch(() => {});
            continue;
          }
        } catch (statError) {
          if (statError?.code === 'ENOENT') continue;
        }
      }

      const waitedMs = Math.max(0, now() - waitStart);
      if (waitedMs >= maxWaitMs) {
        throw new Error(`Timed out after ${waitedMs}ms waiting for desktop build lock: ${lockPath}`);
      }
      if (!notifiedWait) {
        notifiedWait = true;
        onWait?.({ lockPath, holderPid: holder?.pid, waitedMs });
      }
      await sleepMs(pollIntervalMs);
    }
  }
}

const timestamp = (date = new Date()) => date.toISOString().replace(/[-:TZ.]/gu, '').slice(0, 14);

export function probeExecutableLock(path, { platform = process.platform, spawn = spawnSync, environment = process.env } = {}) {
  if (platform !== 'win32' || !existsSync(path)) return { exists: existsSync(path), locked: false };
  if (spawn === spawnSync) {
    try {
      const fd = openSync(path, 'r+');
      closeSync(fd);
      return { exists: true, locked: false };
    } catch (error) {
      if (error?.code === 'ENOENT') return { exists: false, locked: false };
      if (TRANSIENT_LOCK_ERROR_CODES.has(error?.code)) return { exists: true, locked: true };
      return { exists: true, locked: false };
    }
  }
  const result = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$p=$env:DDA_TARGET_EXE; try { $s=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None); $s.Dispose(); exit 0 } catch { exit 32 }'],
  { stdio: 'ignore', windowsHide: true, env: { ...environment, DDA_TARGET_EXE: path } });
  return { exists: true, locked: result.status === 32 };
}

export async function prepareBuildTarget({
  path,
  platform = process.platform,
  spawn = spawnSync,
  environment = process.env,
  renameFile = rename,
  now = new Date(),
  retryAttempts = spawn === spawnSync ? 4 : 1,
  retryDelayMs = 250
} = {}) {
  const attempts = Math.max(1, Number.isInteger(retryAttempts) ? retryAttempts : 1);
  let lock = { exists: false, locked: false };
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    lock = probeExecutableLock(path, { platform, spawn, environment });
    if (!lock.locked) return { path, disposition: lock.exists ? 'REUSED_TARGET' : 'NEW_TARGET' };
    if (attempt + 1 < attempts && retryDelayMs > 0) {
      await sleepMs(retryDelayMs);
    }
  }
  const backup = path.replace(/\.exe$/iu, `.locked-before-${timestamp(now)}.exe`);
  await renameFile(path, backup);
  console.log(`DDA_BUILD_TARGET ${JSON.stringify({ version: 1, disposition: 'RENAMED_LOCKED_TARGET', path, backup })}`);
  return { path, backup, disposition: 'RENAMED_LOCKED_TARGET' };
}

export function parseBuildBundles(argv = []) {
  const bundles = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--bundles' && typeof argv[i + 1] === 'string') {
      bundles.push(...argv[i + 1].split(','));
      i += 1;
    } else if (typeof token === 'string' && token.startsWith('--bundles=')) {
      bundles.push(...token.slice('--bundles='.length).split(','));
    }
  }
  return [...new Set(bundles.map((item) => item.trim().toLowerCase()).filter(Boolean))];
}

export function incrementPatchVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(String(version ?? '').trim());
  if (!match) {
    throw new Error(`Unsupported desktop version format "${version}"; expected major.minor.patch`);
  }
  const [, major, minor, patch] = match;
  return `${major}.${minor}.${Number(patch) + 1}`;
}

export function shouldAutoBumpVersion({ bundles = [], stageOnly = false, fast = false, argv = [] } = {}) {
  if (stageOnly || fast || !Array.isArray(bundles) || bundles.length === 0) return false;
  if (argv.includes('--no-bump-version') || process.env.DDA_NO_BUMP_VERSION === '1') return false;
  return true;
}

function replaceCargoPackageVersion(raw, nextVersion) {
  const lineEnding = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/u);
  let inPackage = false;
  let replaced = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (/^\[.+\]$/u.test(trimmed)) {
      inPackage = trimmed === '[package]';
      continue;
    }
    if (inPackage && /^version\s*=\s*"[^"]+"/u.test(trimmed)) {
      lines[i] = lines[i].replace(/(version\s*=\s*")[^"]+(")/u, `$1${nextVersion}$2`);
      replaced = true;
      break;
    }
  }
  if (!replaced) {
    throw new Error('Could not locate [package] version in Cargo.toml');
  }
  return lines.join(lineEnding);
}

function replaceJsonTopLevelVersion(raw, nextVersion, { updateRootPackage = false } = {}) {
  const parsed = JSON.parse(raw);
  const previousVersion = String(parsed.version ?? '');
  if (!previousVersion) {
    throw new Error('Could not locate top-level version in JSON manifest');
  }
  const escapedPrev = previousVersion.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  let updated = raw.replace(
    new RegExp(`(^  "version"\\s*:\\s*")${escapedPrev}(")`, 'mu'),
    `$1${nextVersion}$2`
  );
  if (updated === raw) {
    throw new Error(`Could not update top-level version "${previousVersion}" in JSON manifest`);
  }
  if (updateRootPackage && parsed.packages && typeof parsed.packages === 'object' && parsed.packages['']) {
    const rootPkgPrev = String(parsed.packages[''].version ?? previousVersion).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    updated = updated.replace(
      new RegExp(`("packages"\\s*:\\s*\\{\\s*""\\s*:\\s*\\{[\\s\\S]*?"version"\\s*:\\s*")${rootPkgPrev}(")`, 'u'),
      `$1${nextVersion}$2`
    );
  }
  return updated;
}

export async function bumpDesktopInstallerVersion({ desktopRoot, syncCargoToml = true } = {}) {
  const tauriConfPath = join(desktopRoot, 'src-tauri', 'tauri.conf.json');
  const cargoTomlPath = join(desktopRoot, 'src-tauri', 'Cargo.toml');
  const packageJsonPath = join(desktopRoot, 'package.json');
  const packageLockPath = join(desktopRoot, 'package-lock.json');

  const originalFiles = new Map();
  const readOriginal = async (filePath, required = true) => {
    try {
      const content = await readFile(filePath, 'utf8');
      originalFiles.set(filePath, content);
      return content;
    } catch (error) {
      if (!required && error?.code === 'ENOENT') return undefined;
      throw error;
    }
  };

  const tauriConfRaw = await readOriginal(tauriConfPath, true);
  const cargoTomlRaw = syncCargoToml ? await readOriginal(cargoTomlPath, true) : undefined;
  const packageJsonRaw = await readOriginal(packageJsonPath, true);
  const packageLockRaw = await readOriginal(packageLockPath, false);

  const tauriConf = JSON.parse(tauriConfRaw);
  const previousVersion = String(tauriConf.version ?? '').trim();
  const nextVersion = incrementPatchVersion(previousVersion);

  const updates = [
    [tauriConfPath, replaceJsonTopLevelVersion(tauriConfRaw, nextVersion)],
    [packageJsonPath, replaceJsonTopLevelVersion(packageJsonRaw, nextVersion)]
  ];
  if (syncCargoToml && cargoTomlRaw !== undefined) {
    updates.push([cargoTomlPath, replaceCargoPackageVersion(cargoTomlRaw, nextVersion)]);
  }
  if (packageLockRaw !== undefined) {
    updates.push([packageLockPath, replaceJsonTopLevelVersion(packageLockRaw, nextVersion, { updateRootPackage: true })]);
  }

  for (const [filePath, content] of updates) {
    await writeFile(filePath, content, 'utf8');
  }

  const rollback = async () => {
    for (const [filePath, content] of originalFiles.entries()) {
      await writeFile(filePath, content, 'utf8');
    }
  };

  return { previousVersion, nextVersion, rollback };
}

export const ALLOWED_NSIS_COMPRESSIONS = Object.freeze(['zlib', 'bzip2', 'lzma', 'none']);

export function parseNsisCompression(argv = [], environment = process.env) {
  let raw;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--compression' && typeof argv[i + 1] === 'string') {
      raw = argv[i + 1];
      i += 1;
    } else if (typeof token === 'string' && token.startsWith('--compression=')) {
      raw = token.slice('--compression='.length);
    }
  }
  if (raw === undefined && typeof environment?.DDA_NSIS_COMPRESSION === 'string' && environment.DDA_NSIS_COMPRESSION.trim()) {
    raw = environment.DDA_NSIS_COMPRESSION;
  }
  if (raw === undefined) return undefined;
  const normalized = String(raw).trim().toLowerCase();
  if (!ALLOWED_NSIS_COMPRESSIONS.includes(normalized)) {
    throw new Error(`Unsupported NSIS compression "${raw}"; expected one of: ${ALLOWED_NSIS_COMPRESSIONS.join(', ')}`);
  }
  return normalized;
}

export function buildCompileOnlyTauriConfig({ desktopRoot } = {}) {
  const confPath = join(desktopRoot, 'src-tauri', 'tauri.conf.json');
  let resourceKeys = [];
  try {
    const parsed = JSON.parse(readFileSync(confPath, 'utf8'));
    resourceKeys = Object.keys(parsed?.bundle?.resources ?? {}).sort();
  } catch {
    resourceKeys = [];
  }
  const emptyResources = Object.fromEntries(resourceKeys.map((key) => [key, null]));
  return JSON.stringify({
    build: { beforeBuildCommand: '' },
    bundle: { active: false, resources: emptyResources }
  });
}

function buildCargoToolchainEnvironment({
  workspaceRoot,
  environment = process.env,
  offline = false,
  useRustLld = false,
  linker,
  cargoTargetDir,
  tauriConfigOverride
} = {}) {
  const buildEnv = fullLocalBuildEnvironment(environment);
  if (offline && !buildEnv.CARGO_NET_OFFLINE?.trim()) {
    buildEnv.CARGO_NET_OFFLINE = 'true';
  }
  const rustLld = !linker && useRustLld && !buildEnv.CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER?.trim()
    ? resolveRustLldLinker({ environment: buildEnv })
    : undefined;
  const resolvedLinker = linker ?? rustLld ?? resolveNativeCrossLinker({ workspaceRoot, environment: buildEnv });
  if (resolvedLinker) {
    buildEnv.CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = resolvedLinker;
  }
  if (rustLld && process.platform === 'win32' && process.arch === 'arm64' && !buildEnv.CARGO_TARGET_AARCH64_PC_WINDOWS_MSVC_LINKER?.trim()) {
    buildEnv.CARGO_TARGET_AARCH64_PC_WINDOWS_MSVC_LINKER = rustLld;
  }
  if (cargoTargetDir && !buildEnv.CARGO_TARGET_DIR?.trim()) {
    buildEnv.CARGO_TARGET_DIR = cargoTargetDir;
  }
  if (typeof tauriConfigOverride === 'string' && tauriConfigOverride.length > 0) {
    buildEnv.TAURI_CONFIG = tauriConfigOverride;
  }
  return buildEnv;
}

export function runDirectCargoDesktopBuild({
  desktopRoot = projectPaths(import.meta.url).desktopRoot,
  workspaceRoot = dirname(desktopRoot),
  environment = process.env,
  spawn = spawnSync,
  fast = false,
  cargoTargetDir,
  bins = ['dda-desktop'],
  tauriConfigOverride,
  offline = false,
  useRustLld = false,
  linker
} = {}) {
  const tauriRoot = join(desktopRoot, 'src-tauri');
  const effectiveBins = Array.isArray(bins) && bins.length > 0 ? bins : ['dda-desktop'];
  const args = [
    'build',
    '--package', 'dda-desktop',
    '--target', 'x86_64-pc-windows-msvc',
    '--features', 'tauri/custom-protocol',
    ...(fast ? [] : ['--release']),
    ...effectiveBins.flatMap((bin) => ['--bin', bin])
  ];
  const buildEnv = buildCargoToolchainEnvironment({
    workspaceRoot,
    environment,
    offline,
    useRustLld,
    linker,
    cargoTargetDir,
    tauriConfigOverride: tauriConfigOverride ?? buildCompileOnlyTauriConfig({ desktopRoot })
  });
  const result = spawn('cargo', args, {
    cwd: tauriRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: buildEnv
  });
  if (result.error) {
    console.log(`DDA_BUILD_FAILURE ${JSON.stringify({ version: 1, reason: 'spawn_error', message: result.error.message, nextAction: 'check_build_prerequisites' })}`);
    throw result.error;
  }
  const status = result.status ?? 1;
  if (status !== 0) {
    console.log(`DDA_BUILD_FAILURE ${JSON.stringify({ version: 1, reason: 'cargo_build_failed', exitCode: status, nextAction: 'inspect_prior_output_before_retry' })}`);
  }
  return status;
}

export function runFullLocalBuild({ desktopRoot = projectPaths(import.meta.url).desktopRoot, workspaceRoot = dirname(desktopRoot), environment = process.env, spawn = spawnSync, fast = false, stageOnly = false, bundleOnly = false, bundles = [], compression, targetExecutable, linker, cargoTargetDir, binName, prunedNodeModulesDir, appVersionFile, offline = false, useRustLld = false } = {}) {
  const target = targetExecutable ?? join(desktopRoot, 'src-tauri', 'target', 'x86_64-pc-windows-msvc', fast ? 'debug' : 'release', 'dda-desktop.exe');
  if (stageOnly) {
    if (!existsSync(target)) {
      console.log(`DDA_BUILD_FAILURE ${JSON.stringify({ version: 1, reason: 'missing_executable', exitCode: 2, nextAction: 'run_without_stage_only' })}`);
      return 2;
    }
    console.log(`DDA_BUILD_STAGE_ONLY ${JSON.stringify({ version: 1, executable: target })}`);
    return 0;
  }
  const normalizedBundles = Array.isArray(bundles)
    ? [...new Set(bundles.map((item) => String(item).trim().toLowerCase()).filter(Boolean))]
    : [];
  const useBundleOnly = Boolean(bundleOnly && !fast && normalizedBundles.length > 0);
  const args = [
    join(desktopRoot, 'node_modules/@tauri-apps/cli/tauri.js'),
    useBundleOnly ? 'bundle' : 'build', '--target', 'x86_64-pc-windows-msvc'
  ];
  if (fast) args.push('--debug', '--no-bundle');
  else if (normalizedBundles.length > 0) args.push('--bundles', normalizedBundles.join(','));
  const bundleConfigOverride = {};
  if (compression && normalizedBundles.includes('nsis')) {
    if (!ALLOWED_NSIS_COMPRESSIONS.includes(compression)) {
      throw new Error(`Unsupported NSIS compression "${compression}"; expected one of: ${ALLOWED_NSIS_COMPRESSIONS.join(', ')}`);
    }
    bundleConfigOverride.windows = { nsis: { compression } };
  }
  if (prunedNodeModulesDir || appVersionFile) {
    const resourceOverrides = {};
    if (prunedNodeModulesDir) {
      resourceOverrides['../../runtime/node_modules'] = null;
      resourceOverrides[String(prunedNodeModulesDir).replace(/\\/gu, '/')] = 'runtime/node_modules';
    }
    if (appVersionFile) {
      resourceOverrides[String(appVersionFile).replace(/\\/gu, '/')] = 'app-version.txt';
    }
    bundleConfigOverride.resources = resourceOverrides;
  }
  if (Object.keys(bundleConfigOverride).length > 0) {
    args.push('--config', JSON.stringify({ bundle: bundleConfigOverride }));
  }
  if (!useBundleOnly && binName) {
    args.push('--', '--bin', binName);
  }
  const buildEnv = buildCargoToolchainEnvironment({
    workspaceRoot,
    environment,
    offline,
    useRustLld,
    linker,
    cargoTargetDir
  });
  const result = spawn(process.execPath, args, {
    cwd: desktopRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: buildEnv
  });
  if (result.error) {
    console.log(`DDA_BUILD_FAILURE ${JSON.stringify({ version: 1, reason: 'spawn_error', message: result.error.message, nextAction: 'check_build_prerequisites' })}`);
    throw result.error;
  }
  if (result.status === -1073741818) {
    console.log(`DDA_BUILD_FAILURE ${JSON.stringify({ version: 1, reason: 'native_binding_crash', exitCode: result.status, nextAction: 'run_from_local_ntfs_checkout' })}`);
    throw new Error('Tauri CLI crashed while loading its native Windows binding. Run the build from a local NTFS checkout (not a UNC/mapped share).');
  }
  const status = result.status ?? 1;
  if (status !== 0) console.log(`DDA_BUILD_FAILURE ${JSON.stringify({ version: 1, reason: 'tauri_build_failed', exitCode: status, nextAction: 'inspect_prior_output_before_retry' })}`);
  return status;
}

async function hashFileSha256(filePath) {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return undefined;
    const hasher = createHash('sha256');
    for await (const chunk of createReadStream(filePath)) hasher.update(chunk);
    return `sha256:${hasher.digest('hex')}`;
  } catch {
    return undefined;
  }
}

async function describeWorkspaceExecutable(path, root) {
  try {
    const resolved = await realpath(path);
    const relativePath = relative(await realpath(root), resolved);
    if (!relativePath || isAbsolute(relativePath) || /^\.\.(?:[\\/]|$)/u.test(relativePath)) return undefined;
    const before = await stat(resolved);
    if (!before.isFile()) return undefined;
    const hasher = createHash('sha256');
    for await (const chunk of createReadStream(resolved)) hasher.update(chunk);
    const after = await stat(await realpath(path));
    const fields = ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'];
    if (!after.isFile() || !fields.every(key => before[key] === after[key])) return undefined;
    return { path, sha256: `sha256:${hasher.digest('hex')}`, identity: fields.map(key => before[key]), mtimeMs: before.mtimeMs };
  } catch { return undefined; }
}

async function statWorkspaceExecutable(path, root) {
  try {
    const resolved = await realpath(path);
    const relativePath = relative(await realpath(root), resolved);
    if (!relativePath || isAbsolute(relativePath) || /^\.\.(?:[\\/]|$)/u.test(relativePath)) return undefined;
    const info = await stat(resolved);
    if (!info.isFile()) return undefined;
    const fields = ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'];
    return { path, identity: fields.map(key => info[key]), mtimeMs: info.mtimeMs };
  } catch { return undefined; }
}

const sameFileIdentity = (a, b) => Boolean(
  a
  && b
  && Array.isArray(a.identity)
  && Array.isArray(b.identity)
  && a.identity.length === b.identity.length
  && a.identity.every((value, index) => value === b.identity[index])
);

export function selectReportedBundleInstallers(beforeInstallers = new Map(), afterInstallers = new Map()) {
  const generated = [];
  const reused = [];
  const compareNewest = (a, b) => {
    const mtimeA = Number.isFinite(a.mtimeMs) ? a.mtimeMs : (Number.isFinite(a.identity?.[3]) ? a.identity[3] : -Infinity);
    const mtimeB = Number.isFinite(b.mtimeMs) ? b.mtimeMs : (Number.isFinite(b.identity?.[3]) ? b.identity[3] : -Infinity);
    if (mtimeB !== mtimeA) return mtimeB - mtimeA;
    return String(a.path).localeCompare(String(b.path));
  };
  for (const [installerPath, info] of afterInstallers.entries()) {
    const prev = beforeInstallers.get(installerPath);
    const shaMatches = prev?.sha256 && info?.sha256 ? prev.sha256 === info.sha256 : true;
    const installerReused = Boolean(prev && shaMatches && sameFileIdentity(prev, info));
    if (installerReused) {
      reused.push({ ...info, disposition: 'REUSED' });
    } else {
      generated.push({ ...info, disposition: 'GENERATED' });
    }
  }
  if (generated.length > 0) {
    return generated.sort(compareNewest);
  }
  return reused.sort(compareNewest);
}

async function listBundleInstallerPaths(sourceExecutable, bundles) {
  const profileDir = dirname(sourceExecutable);
  const paths = [];
  const folderSpec = [
    { kind: 'nsis', dir: join(profileDir, 'bundle', 'nsis'), pattern: /\.exe$/iu },
    { kind: 'msi', dir: join(profileDir, 'bundle', 'msi'), pattern: /\.msi$/iu }
  ];
  for (const { kind, dir, pattern } of folderSpec) {
    if (bundles.length > 0 && !bundles.includes(kind)) continue;
    let names;
    try {
      names = (await readdir(dir)).filter((name) => pattern.test(name)).sort();
    } catch {
      continue;
    }
    for (const name of names) {
      paths.push(join(dir, name));
    }
  }
  return paths;
}

async function statBundleInstallers(sourceExecutable, workspaceRoot, bundles) {
  const found = new Map();
  for (const installerPath of await listBundleInstallerPaths(sourceExecutable, bundles)) {
    const info = await statWorkspaceExecutable(installerPath, workspaceRoot);
    if (info) found.set(info.path, info);
  }
  return found;
}

async function describeBundleInstallers(sourceExecutable, workspaceRoot, bundles, { beforeStats } = {}) {
  const found = new Map();
  const unchangedPaths = [];
  for (const installerPath of await listBundleInstallerPaths(sourceExecutable, bundles)) {
    const statInfo = await statWorkspaceExecutable(installerPath, workspaceRoot);
    if (!statInfo) continue;
    const prev = beforeStats?.get(installerPath);
    if (prev && sameFileIdentity(prev, statInfo)) {
      found.set(installerPath, statInfo);
      unchangedPaths.push(installerPath);
    } else {
      const fullInfo = await describeWorkspaceExecutable(installerPath, workspaceRoot);
      if (fullInfo) found.set(fullInfo.path, fullInfo);
    }
  }
  // Only hash unchanged historical installers if zero new installers were generated.
  const hasGenerated = found.size > unchangedPaths.length;
  if (!hasGenerated && unchangedPaths.length > 0) {
    for (const installerPath of unchangedPaths) {
      const fullInfo = await describeWorkspaceExecutable(installerPath, workspaceRoot);
      if (fullInfo) found.set(fullInfo.path, fullInfo);
    }
  }
  return found;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await (async () => {
    const buildStartedAt = Date.now();
    const fast = process.argv.includes('--fast');
    const bundles = fast ? [] : parseBuildBundles(process.argv.slice(2));
    const compression = fast ? undefined : parseNsisCompression(process.argv.slice(2), process.env);
    const forceFullBuild = process.argv.includes('--force') || process.env.DDA_FORCE_FULL_BUILD === '1';
    const { desktopRoot, runtimeRoot, workspaceRoot } = projectPaths(import.meta.url);
    const profile = fast ? 'debug' : 'release';
    const cargoTargetDir = process.env.CARGO_TARGET_DIR?.trim() ? resolve(desktopRoot, 'src-tauri', process.env.CARGO_TARGET_DIR.trim()) : undefined;
    const cargoBuildTargetDir = resolveCargoBuildTargetDir({ desktopRoot, environment: process.env });
    const lockPath = join(cargoBuildTargetDir, '.dda-build.lock');
    const buildLock = await acquireBuildLock({
      lockPath,
      metadata: { profile, fast, bundles, stageOnly: process.argv.includes('--stage-only') },
      onWait: ({ holderPid }) => {
        emitBuildStage('build_lock', 'waiting', { lockPath, ...(holderPid ? { holderPid } : {}) });
      }
    });
    if (buildLock.waitedMs > 0) {
      emitBuildStage('build_lock', 'acquired', { lockPath, waitedMs: buildLock.waitedMs });
    }
    const releaseOnSignal = (signal) => {
      void buildLock.release().finally(() => {
        process.exit(signal === 'SIGINT' ? 130 : 143);
      });
    };
    process.once('SIGINT', releaseOnSignal);
    process.once('SIGTERM', releaseOnSignal);
    process.once('SIGHUP', releaseOnSignal);

    try {
      const source = desktopBuildSourceExecutable({ desktopRoot, cargoTargetDir, profile });
      const cargoSource = desktopBuildSourceExecutable({ desktopRoot, cargoTargetDir: cargoBuildTargetDir, profile });
      const before = process.platform === 'win32' ? await describeWorkspaceExecutable(source, workspaceRoot) : undefined;
      const beforeInstallers = process.platform === 'win32' && bundles.length > 0
        ? await statBundleInstallers(source, workspaceRoot, bundles)
        : new Map();
      const forceOnline = process.argv.includes('--online') || process.env.DDA_CARGO_ONLINE === '1';
      const syncCargoVersion = process.argv.includes('--sync-cargo-version') || process.env.DDA_SYNC_CARGO_VERSION === '1';
      let stageOnly = process.argv.includes('--stage-only');
      const willAutoBumpVersion = shouldAutoBumpVersion({ bundles, stageOnly, fast, argv: process.argv.slice(2) });
      let inputFingerprint;
      let autoIncrementalStageOnly = false;
      let autoIncrementalBundleOnly = false;
      if (!stageOnly && !forceFullBuild && process.platform === 'win32' && before?.sha256) {
        if (bundles.length === 0) {
          inputFingerprint = await computeDesktopBinaryInputFingerprint({ desktopRoot, workspaceRoot, profile });
          const saved = await readFingerprintMetadata(source);
          if (saved?.fingerprint === inputFingerprint && saved?.exeSha256 === before.sha256 && saved?.profile === profile) {
            stageOnly = true;
            autoIncrementalStageOnly = true;
            console.log(`DDA_BUILD_STAGE_ONLY ${JSON.stringify({
              version: 1,
              executable: source,
              autoIncremental: true,
              reason: 'desktop_binary_inputs_unchanged'
            })}`);
          }
        } else if (existsSync(cargoSource)) {
          inputFingerprint = await computeDesktopBinaryInputFingerprint({ desktopRoot, workspaceRoot, profile });
          const saved = await readFingerprintMetadata(source);
          if (saved?.fingerprint === inputFingerprint && saved?.exeSha256 === before.sha256 && saved?.profile === profile) {
            const cargoExeSha256 = resolve(cargoSource) === resolve(source)
              ? before.sha256
              : await hashFileSha256(cargoSource);
            if (cargoExeSha256 === before.sha256) {
              autoIncrementalBundleOnly = true;
              console.log(`DDA_BUILD_BUNDLE_ONLY ${JSON.stringify({
                version: 1,
                executable: cargoSource,
                bundles,
                autoIncremental: true,
                reason: 'desktop_binary_inputs_unchanged'
              })}`);
            }
          }
        }
      }
      const prereqStart = Date.now();
      emitBuildStage('prereq', 'started', { stageOnly, bundleOnly: autoIncrementalBundleOnly, autoIncremental: autoIncrementalStageOnly || autoIncrementalBundleOnly });
      const prereq = await ensureTauriBuildPrerequisites({
        desktopRoot,
        runtimeRoot,
        includeDesktop: !stageOnly,
        includeRuntime: true,
        checkBundleResources: true
      });
      emitBuildStage('prereq', prereq.ok ? 'completed' : 'failed', { durationMs: Date.now() - prereqStart });
      if (!prereq.ok) {
        console.log(`DDA_BUILD_FAILURE ${JSON.stringify({
          version: 1,
          reason: prereq.reason,
          exitCode: prereq.exitCode,
          ...(prereq.missing?.length ? { missing: prereq.missing } : {}),
          ...(prereq.inconsistencies?.length ? { inconsistencies: prereq.inconsistencies } : {}),
          nextAction: 'check_build_prerequisites'
        })}`);
        process.exitCode = prereq.exitCode || 1;
        return;
      }
      if (process.platform === 'win32' && !stageOnly && !autoIncrementalBundleOnly) {
        const prepStart = Date.now();
        emitBuildStage('target_prep', 'started');
        try {
          // Only prepare the Cargo link destination before compilation.
          // When CARGO_TARGET_DIR is outside the workspace, keep workspace `source`
          // intact while compiling so a previous build's post-build artifact check
          // or binary inspection does not hit ENOENT; syncCargoOutputsToWorkspace
          // atomically swaps `source` once the new binary is ready.
          await prepareBuildTarget({ path: cargoSource });
          emitBuildStage('target_prep', 'completed', { durationMs: Date.now() - prepStart });
        } catch (error) {
          emitBuildStage('target_prep', 'failed', { durationMs: Date.now() - prepStart });
          console.log(`DDA_BUILD_FAILURE ${JSON.stringify({ version: 1, reason: 'locked_target_unresolved', message: error.message, nextAction: 'close_the_running_desktop_instance_or_free_the_target' })}`);
          process.exitCode = 2;
          return;
        }
      }
      let versionBump;
      if (willAutoBumpVersion) {
        versionBump = await bumpDesktopInstallerVersion({ desktopRoot, syncCargoToml: syncCargoVersion });
        console.log(`DDA_BUILD_VERSION ${JSON.stringify({
          version: 1,
          previous: versionBump.previousVersion,
          next: versionBump.nextVersion,
          bumped: true
        })}`);
        emitBuildStage('version_bump', 'completed', {
          previous: versionBump.previousVersion,
          next: versionBump.nextVersion
        });
      }
      const pruneStart = Date.now();
      emitBuildStage('prune_runtime', 'started');
      const runtimeCacheRoot = resolveRuntimeBundleCacheDir({ runtimeRoot, environment: process.env });
      const prunedRuntime = await preparePrunedRuntimeNodeModules({
        runtimeRoot,
        cacheRoot: runtimeCacheRoot
      });
      const currentTauriConf = JSON.parse(await readFile(join(desktopRoot, 'src-tauri', 'tauri.conf.json'), 'utf8'));
      const effectiveAppVersion = versionBump?.nextVersion ?? String(currentTauriConf.version ?? '').trim();
      const appVersionFile = await writeBundledAppVersionFile({
        cacheRoot: runtimeCacheRoot,
        version: effectiveAppVersion
      });
      emitBuildStage('prune_runtime', 'completed', {
        durationMs: Date.now() - pruneStart,
        cacheHit: prunedRuntime.cacheHit,
        copiedFiles: prunedRuntime.copiedFiles
      });
      const compileStart = Date.now();
      const compileStage = stageOnly ? 'stage_only' : autoIncrementalBundleOnly ? 'tauri_bundle' : 'tauri_build';
      emitBuildStage(compileStage, 'started', {
        profile,
        fast,
        bundles,
        ...(compression ? { compression } : {}),
        autoIncremental: autoIncrementalStageOnly || autoIncrementalBundleOnly
      });
      try {
        if (stageOnly || autoIncrementalBundleOnly) {
          process.exitCode = runFullLocalBuild({
            desktopRoot,
            workspaceRoot,
            fast,
            stageOnly,
            bundleOnly: autoIncrementalBundleOnly,
            bundles,
            compression,
            targetExecutable: source,
            cargoTargetDir: stageOnly ? undefined : cargoBuildTargetDir,
            binName: 'dda-desktop',
            prunedNodeModulesDir: prunedRuntime.nodeModulesDir,
            appVersionFile,
            offline: !forceOnline,
            useRustLld: true
          });
        } else {
          const frontendStart = Date.now();
          emitBuildStage('frontend_build', 'started');
          const frontendResult = await ensureDesktopFrontendBuilt({
            desktopRoot,
            workspaceRoot,
            cacheDir: cargoBuildTargetDir,
            force: forceFullBuild
          });
          emitBuildStage('frontend_build', frontendResult.ok ? 'completed' : 'failed', {
            durationMs: Date.now() - frontendStart,
            cacheHit: frontendResult.cacheHit,
            exitCode: frontendResult.exitCode
          });
          if (!frontendResult.ok) {
            console.log(`DDA_BUILD_FAILURE ${JSON.stringify({ version: 1, reason: 'frontend_build_failed', exitCode: frontendResult.exitCode, nextAction: 'inspect_prior_output_before_retry' })}`);
            process.exitCode = frontendResult.exitCode || 1;
          } else {
            process.exitCode = runDirectCargoDesktopBuild({
              desktopRoot,
              workspaceRoot,
              fast,
              cargoTargetDir: cargoBuildTargetDir,
              bins: ['dda-desktop'],
              offline: !forceOnline,
              useRustLld: true
            });
            if (process.exitCode === 0 && !fast && bundles.length > 0) {
              const bundleStart = Date.now();
              emitBuildStage('tauri_bundle', 'started', {
                profile,
                bundles,
                ...(compression ? { compression } : {}),
                autoIncremental: false
              });
              process.exitCode = runFullLocalBuild({
                desktopRoot,
                workspaceRoot,
                fast: false,
                stageOnly: false,
                bundleOnly: true,
                bundles,
                compression,
                targetExecutable: source,
                cargoTargetDir: cargoBuildTargetDir,
                prunedNodeModulesDir: prunedRuntime.nodeModulesDir,
                appVersionFile,
                offline: !forceOnline,
                useRustLld: true
              });
              emitBuildStage('tauri_bundle', process.exitCode === 0 ? 'completed' : 'failed', {
                durationMs: Date.now() - bundleStart,
                exitCode: process.exitCode
              });
            }
          }
        }
      } catch (error) {
        if (versionBump) {
          await versionBump.rollback();
          console.log(`DDA_BUILD_VERSION ${JSON.stringify({
            version: 1,
            previous: versionBump.previousVersion,
            next: versionBump.nextVersion,
            reverted: true
          })}`);
        }
        throw error;
      }
      if (process.exitCode !== 0 && versionBump) {
        await versionBump.rollback();
        console.log(`DDA_BUILD_VERSION ${JSON.stringify({
          version: 1,
          previous: versionBump.previousVersion,
          next: versionBump.nextVersion,
          reverted: true
        })}`);
      }
      emitBuildStage(compileStage, process.exitCode === 0 ? 'completed' : 'failed', {
        durationMs: Date.now() - compileStart,
        exitCode: process.exitCode
      });
      if (process.exitCode === 0 && process.platform === 'win32') {
        const syncStart = Date.now();
        emitBuildStage('sync_outputs', 'started');
        if (!stageOnly) {
          await syncCargoOutputsToWorkspace({
            cargoSourceExecutable: cargoSource,
            workspaceSourceExecutable: source,
            bundles,
            compileStartedAtMs: compileStart,
            skipExecutable: autoIncrementalBundleOnly
          });
        }
        emitBuildStage('sync_outputs', 'completed', { durationMs: Date.now() - syncStart });
        const stageStart = Date.now();
        emitBuildStage('stage_desktop', 'started');
        const [, staged, after] = await Promise.all([
          syncWorkspaceRuntimeMirror({
            workspaceSourceExecutable: source,
            workspaceRoot,
            appVersionFile,
            prunedNodeModulesDir: prunedRuntime.nodeModulesDir
          }),
          stageDesktopBuild({
            desktopRoot,
            workspaceRoot,
            cargoTargetDir,
            profile,
            resourceOverrides: { 'runtime/node_modules': prunedRuntime.nodeModulesDir },
            junctionResources: ['runtime/node_modules'],
            extraFiles: { 'app-version.txt': appVersionFile }
          }),
          describeWorkspaceExecutable(source, workspaceRoot)
        ]);
        emitBuildStage('stage_desktop', 'completed', { durationMs: Date.now() - stageStart });
        if (after) {
          const reused = before?.sha256 === after.sha256 && before.identity.every((value, index) => value === after.identity[index]);
          if (!stageOnly && !autoIncrementalBundleOnly) {
            const finalFingerprint = (inputFingerprint && !versionBump)
              ? inputFingerprint
              : await computeDesktopBinaryInputFingerprint({ desktopRoot, workspaceRoot, profile });
            await writeFingerprintMetadata(source, {
              version: 1,
              profile,
              fingerprint: finalFingerprint,
              exeSha256: after.sha256,
              updatedAtMs: Date.now()
            });
          }
          console.log(`DDA_BUILD_ARTIFACT ${JSON.stringify({ version: 1, path: after.path, sha256: after.sha256,
            disposition: reused ? 'REUSED' : 'GENERATED' })}`);
        }
        if (bundles.length > 0) {
          const afterInstallers = await describeBundleInstallers(source, workspaceRoot, bundles, {
            beforeStats: beforeInstallers
          });
          for (const info of selectReportedBundleInstallers(beforeInstallers, afterInstallers)) {
            console.log(`DDA_BUILD_ARTIFACT ${JSON.stringify({
              version: 1,
              path: info.path,
              sha256: info.sha256,
              disposition: info.disposition,
              installer: true
            })}`);
          }
        }
        emitBuildStage('build_total', 'completed', {
          durationMs: Date.now() - buildStartedAt,
          stageOnly,
          bundleOnly: autoIncrementalBundleOnly,
          autoIncremental: autoIncrementalStageOnly || autoIncrementalBundleOnly
        });
        console.log(`staged runnable desktop: ${staged.executable}`);
      }
    } finally {
      process.off('SIGINT', releaseOnSignal);
      process.off('SIGTERM', releaseOnSignal);
      process.off('SIGHUP', releaseOnSignal);
      await buildLock.release();
    }
  })();
}
