import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectPaths } from './windows-path.mjs';
import { ensureTauriBuildPrerequisites } from './ensure-build-deps.mjs';
import { resolveNativeCrossLinker } from './build-full-local.mjs';
import { stageDesktopBuild } from './stage-desktop-build.mjs';

// Phase 1.5 fixes the controlled channel at compile time. A release build must
// never rely on an environment variable that can be changed after install.
export const controlledBuildEnvironment = (environment) => {
  const next = { ...environment };
  delete next.NAPI_RS_NATIVE_LIBRARY_PATH;
  delete next.NAPI_RS_FORCE_WASI;
  next.DDA_BUILD_RELEASE_CHANNEL = 'WINDOWS_PHASE1_5_CONTROLLED';
  return next;
};

export function runControlledBuild({ desktopRoot = projectPaths(import.meta.url).desktopRoot, workspaceRoot = dirname(desktopRoot), environment = process.env, spawn = spawnSync, fast = false, linker } = {}) {
  const args = [
    join(desktopRoot, 'node_modules/@tauri-apps/cli/tauri.js'),
    'build', '--target', 'x86_64-pc-windows-msvc'
  ];
  if (fast) args.push('--debug', '--no-bundle');
  const buildEnv = controlledBuildEnvironment(environment);
  const resolvedLinker = linker ?? resolveNativeCrossLinker({ workspaceRoot, environment: buildEnv });
  if (resolvedLinker) {
    buildEnv.CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER = resolvedLinker;
  }
  const result = spawn(process.execPath, args, { cwd: desktopRoot, stdio: 'inherit', windowsHide: true, env: buildEnv });
  if (result.error) throw result.error;
  if (result.status === -1073741818) {
    throw new Error('Tauri CLI crashed while loading its native Windows binding. Run the build from a local NTFS checkout (not a UNC/mapped share).');
  }
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const fast = process.argv.includes('--fast');
  const { desktopRoot, runtimeRoot } = projectPaths(import.meta.url);
  const prereq = await ensureTauriBuildPrerequisites({ desktopRoot, runtimeRoot });
  if (!prereq.ok) {
    console.error(`[dda-build] prerequisite check failed: ${prereq.reason}${prereq.missing?.length ? ` (${prereq.missing.join(', ')})` : ''}`);
    process.exitCode = prereq.exitCode || 1;
    process.exit();
  }
  process.exitCode = runControlledBuild({ desktopRoot, fast });
  if (process.exitCode === 0 && process.platform === 'win32') {
    const staged = await stageDesktopBuild({ desktopRoot, profile: fast ? 'debug' : 'release' });
    console.log(`staged runnable desktop: ${staged.executable}`);
  }
}
