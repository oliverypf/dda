import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { projectPaths } from './windows-path.mjs';
import { resolveWindowsProcessCommand } from '../../runtime/src/platform/windows-command.mjs';

export const DESKTOP_BUILD_REQUIRED_FILES = Object.freeze([
  'node_modules/@tauri-apps/cli/tauri.js',
  'node_modules/typescript/bin/tsc',
  'node_modules/vite/bin/vite.js'
]);

export const DESKTOP_FRONTEND_REQUIRED_FILES = Object.freeze([
  'node_modules/typescript/bin/tsc',
  'node_modules/vite/bin/vite.js'
]);

/**
 * Inspect `package.json` dependencies (and optional required files) under
 * `packageRoot` and return the list of missing entries. Also checks that
 * `node_modules` itself exists because Tauri resource bundling requires the
 * directory even when a manifest has no dependencies.
 */
export function findMissingPackageDependencies(
  packageRoot,
  { includeDev = false, requiredFiles = [], exists = existsSync, readText = (path) => readFileSync(path, 'utf8') } = {}
) {
  const missing = [];
  const nodeModulesDir = join(packageRoot, 'node_modules');
  if (!exists(nodeModulesDir)) {
    missing.push('node_modules');
  }
  const manifestPath = join(packageRoot, 'package.json');
  if (exists(manifestPath)) {
    const manifest = JSON.parse(readText(manifestPath));
    const names = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...(includeDev ? Object.keys(manifest.devDependencies ?? {}) : [])
    ];
    for (const name of names) {
      if (!exists(join(nodeModulesDir, name, 'package.json'))) {
        missing.push(name);
      }
    }
  }
  for (const relPath of requiredFiles) {
    if (!exists(join(packageRoot, relPath))) {
      missing.push(relPath);
    }
  }
  return [...new Set(missing)];
}

/**
 * Verify every `bundle.resources` source path in `src-tauri/tauri.conf.json`
 * exists on disk so builds fail fast instead of failing minutes later inside
 * `tauri_build::build()`.
 */
export function findMissingTauriBundleResources(
  desktopRoot,
  { exists = existsSync, readText = (path) => readFileSync(path, 'utf8') } = {}
) {
  const tauriRoot = join(desktopRoot, 'src-tauri');
  const configPath = join(tauriRoot, 'tauri.conf.json');
  if (!exists(configPath)) return [];
  const config = JSON.parse(readText(configPath));
  const resources = Object.entries(config.bundle?.resources ?? {});
  const missing = [];
  for (const [source, destination] of resources) {
    const resolvedPath = resolve(tauriRoot, source);
    if (!exists(resolvedPath)) {
      missing.push({ source, destination, resolvedPath });
    }
  }
  return missing;
}

/**
 * Invoke npm without spawning `.cmd` directly on Windows (Node >= 20/24
 * rejects `spawnSync('npm.cmd', ...)` with `EINVAL` when `shell: false`).
 */
export async function runNpmCommand({
  cwd,
  args,
  platform = process.platform,
  execPath = process.execPath,
  spawn = spawnSync,
  resolveCommand = resolveWindowsProcessCommand,
  stdio = 'inherit',
  env
} = {}) {
  const npm = await resolveCommand({ command: 'npm', args }, { platform, execPath });
  const options = {
    cwd,
    stdio,
    windowsHide: true
  };
  if (env) options.env = env;
  const result = spawn(npm.command, npm.args, options);
  if (result.error) throw result.error;
  return result.status ?? 1;
}

export async function ensureDesktopDependencies({
  desktopRoot = projectPaths(import.meta.url).desktopRoot,
  requiredFiles = DESKTOP_BUILD_REQUIRED_FILES,
  platform = process.platform,
  execPath = process.execPath,
  spawn = spawnSync,
  resolveCommand = resolveWindowsProcessCommand,
  exists = existsSync,
  readText = (path) => readFileSync(path, 'utf8'),
  stdio = 'inherit',
  env,
  log = (message) => console.log(message)
} = {}) {
  const missing = findMissingPackageDependencies(desktopRoot, {
    includeDev: true,
    requiredFiles,
    exists,
    readText
  });
  if (missing.length === 0) {
    return { ok: true, installed: false, exitCode: 0, missing: [] };
  }

  const useCi = !exists(join(desktopRoot, 'node_modules')) && exists(join(desktopRoot, 'package-lock.json'));
  const primaryArgs = useCi
    ? ['ci', '--no-audit', '--no-fund', '--prefer-offline']
    : ['install', '--no-audit', '--no-fund', '--prefer-offline'];
  log(`[dda-build] desktop/node_modules missing (${missing.slice(0, 6).join(', ')}); running npm ${primaryArgs[0]} in ${desktopRoot}`);
  let status = await runNpmCommand({
    cwd: desktopRoot,
    args: primaryArgs,
    platform,
    execPath,
    spawn,
    resolveCommand,
    stdio,
    env
  });
  if (status !== 0 && useCi) {
    log('[dda-build] npm ci failed in desktop; falling back to npm install');
    status = await runNpmCommand({
      cwd: desktopRoot,
      args: ['install', '--no-audit', '--no-fund', '--prefer-offline'],
      platform,
      execPath,
      spawn,
      resolveCommand,
      stdio,
      env
    });
  }
  if (status !== 0) {
    return {
      ok: false,
      installed: false,
      exitCode: status,
      reason: 'desktop_deps_install_failed',
      missing
    };
  }

  const remaining = findMissingPackageDependencies(desktopRoot, {
    includeDev: true,
    requiredFiles,
    exists,
    readText
  });
  if (remaining.length > 0) {
    return {
      ok: false,
      installed: false,
      exitCode: 1,
      reason: 'desktop_deps_still_missing',
      missing: remaining
    };
  }
  return { ok: true, installed: true, exitCode: 0, missing };
}

export async function ensureRuntimeDependencies({
  runtimeRoot = projectPaths(import.meta.url).runtimeRoot,
  platform = process.platform,
  execPath = process.execPath,
  spawn = spawnSync,
  resolveCommand = resolveWindowsProcessCommand,
  exists = existsSync,
  readText = (path) => readFileSync(path, 'utf8'),
  stdio = 'inherit',
  env,
  log = (message) => console.log(message)
} = {}) {
  const missing = findMissingPackageDependencies(runtimeRoot, {
    includeDev: false,
    exists,
    readText
  });
  if (missing.length === 0) {
    return { ok: true, installed: false, exitCode: 0, missing: [] };
  }

  log(`[dda-build] runtime/node_modules missing (${missing.slice(0, 6).join(', ')}); running npm install --omit=dev in ${runtimeRoot}`);
  const status = await runNpmCommand({
    cwd: runtimeRoot,
    args: ['install', '--omit=dev', '--no-audit', '--no-fund', '--prefer-offline'],
    platform,
    execPath,
    spawn,
    resolveCommand,
    stdio,
    env
  });
  if (status !== 0) {
    return {
      ok: false,
      installed: false,
      exitCode: status,
      reason: 'runtime_deps_install_failed',
      missing
    };
  }

  const remaining = findMissingPackageDependencies(runtimeRoot, {
    includeDev: false,
    exists,
    readText
  });
  if (remaining.length > 0) {
    return {
      ok: false,
      installed: false,
      exitCode: 1,
      reason: 'runtime_deps_still_missing',
      missing: remaining
    };
  }
  return { ok: true, installed: true, exitCode: 0, missing };
}

export async function ensureTauriBuildPrerequisites({
  desktopRoot = projectPaths(import.meta.url).desktopRoot,
  runtimeRoot = projectPaths(import.meta.url).runtimeRoot,
  includeDesktop = true,
  includeRuntime = true,
  checkBundleResources = true,
  platform = process.platform,
  execPath = process.execPath,
  spawn = spawnSync,
  resolveCommand = resolveWindowsProcessCommand,
  exists = existsSync,
  readText = (path) => readFileSync(path, 'utf8'),
  stdio = 'inherit',
  env,
  log = (message) => console.log(message)
} = {}) {
  let desktopInstalled = false;
  let runtimeInstalled = false;

  if (includeDesktop) {
    const desktop = await ensureDesktopDependencies({
      desktopRoot,
      requiredFiles: DESKTOP_BUILD_REQUIRED_FILES,
      platform,
      execPath,
      spawn,
      resolveCommand,
      exists,
      readText,
      stdio,
      env,
      log
    });
    if (!desktop.ok) return desktop;
    desktopInstalled = desktop.installed;
  }

  if (includeRuntime) {
    const runtime = await ensureRuntimeDependencies({
      runtimeRoot,
      platform,
      execPath,
      spawn,
      resolveCommand,
      exists,
      readText,
      stdio,
      env,
      log
    });
    if (!runtime.ok) return runtime;
    runtimeInstalled = runtime.installed;
  }

  if (checkBundleResources) {
    const missingResources = findMissingTauriBundleResources(desktopRoot, { exists, readText });
    if (missingResources.length > 0) {
      return {
        ok: false,
        installed: desktopInstalled || runtimeInstalled,
        exitCode: 1,
        reason: 'missing_tauri_bundle_resources',
        missing: missingResources.map((item) => item.source),
        missingResources
      };
    }
  }

  return {
    ok: true,
    exitCode: 0,
    desktopInstalled,
    runtimeInstalled
  };
}
