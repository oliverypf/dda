import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { projectPaths } from './windows-path.mjs';
import { runNpmCommand } from './ensure-build-deps.mjs';
import { resolveWindowsProcessCommand } from '../../runtime/src/platform/windows-command.mjs';

export async function installRuntimeDependencies({
  runtimeRoot = projectPaths(import.meta.url).runtimeRoot,
  args = ['install', '--omit=dev'],
  platform = process.platform,
  execPath = process.execPath,
  spawn = spawnSync,
  resolveCommand = resolveWindowsProcessCommand,
  stdio = 'inherit',
  env
} = {}) {
  return runNpmCommand({
    cwd: runtimeRoot,
    args,
    platform,
    execPath,
    spawn,
    resolveCommand,
    stdio,
    env
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await installRuntimeDependencies();
}
