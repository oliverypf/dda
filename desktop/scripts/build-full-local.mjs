import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectPaths } from './windows-path.mjs';
import { ensureTauriBuildPrerequisites } from './ensure-build-deps.mjs';
import { desktopBuildSourceExecutable, stageDesktopBuild } from './stage-desktop-build.mjs';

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

const emitBuildStage = (stage, status, extra = {}) => {
  console.log(`DDA_BUILD_STAGE ${JSON.stringify({ version: 1, stage, status, ...extra })}`);
};

const collectInputEntries = async (root, relPath, out) => {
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
      await collectInputEntries(root, `${relPath}/${child}`, out);
    }
    return;
  }
  if (info.isFile()) {
    out.push(`${relPath}:${info.size}:${Math.trunc(info.mtimeMs)}`);
  }
};

export async function computeDesktopBinaryInputFingerprint({ desktopRoot, profile = 'release' } = {}) {
  const entries = [`profile:${profile}`];
  for (const rel of DESKTOP_BINARY_INPUT_ENTRIES) {
    await collectInputEntries(desktopRoot, rel, entries);
  }
  return `sha256:${createHash('sha256').update(entries.join('\n')).digest('hex')}`;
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

const timestamp = (date = new Date()) => date.toISOString().replace(/[-:TZ.]/gu, '').slice(0, 14);

export function probeExecutableLock(path, { platform = process.platform, spawn = spawnSync, environment = process.env } = {}) {
  if (platform !== 'win32' || !existsSync(path)) return { exists: existsSync(path), locked: false };
  const result = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$p=$env:DDA_TARGET_EXE; try { $s=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None); $s.Dispose(); exit 0 } catch { exit 32 }'],
  { stdio: 'ignore', windowsHide: true, env: { ...environment, DDA_TARGET_EXE: path } });
  return { exists: true, locked: result.status === 32 };
}

export async function prepareBuildTarget({ path, platform = process.platform, spawn = spawnSync, environment = process.env, renameFile = rename, now = new Date() } = {}) {
  const lock = probeExecutableLock(path, { platform, spawn, environment });
  if (!lock.locked) return { path, disposition: lock.exists ? 'REUSED_TARGET' : 'NEW_TARGET' };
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

export async function bumpDesktopInstallerVersion({ desktopRoot } = {}) {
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
  const cargoTomlRaw = await readOriginal(cargoTomlPath, true);
  const packageJsonRaw = await readOriginal(packageJsonPath, true);
  const packageLockRaw = await readOriginal(packageLockPath, false);

  const tauriConf = JSON.parse(tauriConfRaw);
  const previousVersion = String(tauriConf.version ?? '').trim();
  const nextVersion = incrementPatchVersion(previousVersion);

  const updates = [
    [tauriConfPath, replaceJsonTopLevelVersion(tauriConfRaw, nextVersion)],
    [cargoTomlPath, replaceCargoPackageVersion(cargoTomlRaw, nextVersion)],
    [packageJsonPath, replaceJsonTopLevelVersion(packageJsonRaw, nextVersion)]
  ];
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

export function runFullLocalBuild({ desktopRoot = projectPaths(import.meta.url).desktopRoot, environment = process.env, spawn = spawnSync, fast = false, stageOnly = false, bundles = [], targetExecutable } = {}) {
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
  const args = [
    join(desktopRoot, 'node_modules/@tauri-apps/cli/tauri.js'),
    'build', '--target', 'x86_64-pc-windows-msvc'
  ];
  if (fast) args.push('--debug', '--no-bundle');
  else if (normalizedBundles.length > 0) args.push('--bundles', normalizedBundles.join(','));
  const result = spawn(process.execPath, args, {
    cwd: desktopRoot,
    stdio: 'inherit',
    windowsHide: true,
    env: fullLocalBuildEnvironment(environment)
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
    return { path, sha256: `sha256:${hasher.digest('hex')}`, identity: fields.map(key => before[key]) };
  } catch { return undefined; }
}

async function describeBundleInstallers(sourceExecutable, workspaceRoot, bundles) {
  const profileDir = dirname(sourceExecutable);
  const found = new Map();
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
      const info = await describeWorkspaceExecutable(join(dir, name), workspaceRoot);
      if (info) found.set(info.path, info);
    }
  }
  return found;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const buildStartedAt = Date.now();
  const fast = process.argv.includes('--fast');
  const bundles = fast ? [] : parseBuildBundles(process.argv.slice(2));
  const forceFullBuild = process.argv.includes('--force') || process.env.DDA_FORCE_FULL_BUILD === '1';
  const { desktopRoot, runtimeRoot, workspaceRoot } = projectPaths(import.meta.url);
  const profile = fast ? 'debug' : 'release';
  const cargoTargetDir = process.env.CARGO_TARGET_DIR?.trim() ? resolve(desktopRoot, 'src-tauri', process.env.CARGO_TARGET_DIR.trim()) : undefined;
  const source = desktopBuildSourceExecutable({ desktopRoot, cargoTargetDir, profile });
  const before = process.platform === 'win32' ? await describeWorkspaceExecutable(source, workspaceRoot) : undefined;
  const beforeInstallers = process.platform === 'win32' && bundles.length > 0
    ? await describeBundleInstallers(source, workspaceRoot, bundles)
    : new Map();
  let stageOnly = process.argv.includes('--stage-only');
  let inputFingerprint;
  let autoIncrementalStageOnly = false;
  if (!stageOnly && !forceFullBuild && bundles.length === 0 && process.platform === 'win32' && before?.sha256) {
    inputFingerprint = await computeDesktopBinaryInputFingerprint({ desktopRoot, profile });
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
  }
  const prereqStart = Date.now();
  emitBuildStage('prereq', 'started', { stageOnly, autoIncremental: autoIncrementalStageOnly });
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
      nextAction: 'check_build_prerequisites'
    })}`);
    process.exitCode = prereq.exitCode || 1;
    process.exit();
  }
  if (process.platform === 'win32' && !stageOnly) {
    const prepStart = Date.now();
    emitBuildStage('target_prep', 'started');
    try {
      await prepareBuildTarget({ path: source });
      emitBuildStage('target_prep', 'completed', { durationMs: Date.now() - prepStart });
    } catch (error) {
      emitBuildStage('target_prep', 'failed', { durationMs: Date.now() - prepStart });
      console.log(`DDA_BUILD_FAILURE ${JSON.stringify({ version: 1, reason: 'locked_target_unresolved', message: error.message, nextAction: 'close_the_running_desktop_instance_or_free_the_target' })}`);
      process.exitCode = 2;
      process.exit();
    }
  }
  let versionBump;
  if (shouldAutoBumpVersion({ bundles, stageOnly, fast, argv: process.argv.slice(2) })) {
    versionBump = await bumpDesktopInstallerVersion({ desktopRoot });
    console.log(`DDA_BUILD_VERSION ${JSON.stringify({
      version: 1,
      previous: versionBump.previousVersion,
      next: versionBump.nextVersion,
      bumped: true
    })}`);
  }
  const compileStart = Date.now();
  const compileStage = stageOnly ? 'stage_only' : 'tauri_build';
  emitBuildStage(compileStage, 'started', { profile, fast, bundles, autoIncremental: autoIncrementalStageOnly });
  try {
    process.exitCode = runFullLocalBuild({ desktopRoot, fast, stageOnly, bundles, targetExecutable: source });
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
    const stageStart = Date.now();
    emitBuildStage('stage_desktop', 'started');
    const staged = await stageDesktopBuild({ desktopRoot, workspaceRoot, cargoTargetDir, profile });
    emitBuildStage('stage_desktop', 'completed', { durationMs: Date.now() - stageStart });
    const after = await describeWorkspaceExecutable(source, workspaceRoot);
    if (after) {
      const reused = before?.sha256 === after.sha256 && before.identity.every((value, index) => value === after.identity[index]);
      if (!stageOnly) {
        const finalFingerprint = inputFingerprint ?? await computeDesktopBinaryInputFingerprint({ desktopRoot, profile });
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
      const afterInstallers = await describeBundleInstallers(source, workspaceRoot, bundles);
      for (const [installerPath, info] of afterInstallers.entries()) {
        const prev = beforeInstallers.get(installerPath);
        const installerReused = Boolean(prev && prev.sha256 === info.sha256
          && prev.identity.every((value, index) => value === info.identity[index]));
        console.log(`DDA_BUILD_ARTIFACT ${JSON.stringify({
          version: 1,
          path: info.path,
          sha256: info.sha256,
          disposition: installerReused ? 'REUSED' : 'GENERATED',
          installer: true
        })}`);
      }
    }
    emitBuildStage('build_total', 'completed', {
      durationMs: Date.now() - buildStartedAt,
      stageOnly,
      autoIncremental: autoIncrementalStageOnly
    });
    console.log(`staged runnable desktop: ${staged.executable}`);
  }
}
