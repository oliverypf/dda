import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectPaths } from './windows-path.mjs';
import { DESKTOP_FRONTEND_REQUIRED_FILES, ensureDesktopDependencies } from './ensure-build-deps.mjs';

const spawnAsync = (command, args, { cwd, env } = {}) => new Promise((resolvePromise, rejectPromise) => {
  const child = spawn(command, args, {
    cwd,
    stdio: 'inherit',
    windowsHide: true,
    ...(env ? { env } : {})
  });
  child.once('error', rejectPromise);
  child.once('close', (code, signal) => {
    resolvePromise(Number.isInteger(code) ? code : (signal ? 1 : 0));
  });
});

export async function runDesktopFrontendBuild({
  desktopRoot = projectPaths(import.meta.url).desktopRoot,
  env
} = {}) {
  const tscArgs = [
    join(desktopRoot, 'node_modules/typescript/bin/tsc'),
    '-p', join(desktopRoot, 'tsconfig.json'),
    '--noEmit'
  ];
  const viteArgs = [
    join(desktopRoot, 'node_modules/vite/bin/vite.js'),
    'build',
    '--config', join(desktopRoot, 'vite.config.ts'),
    '--configLoader', 'native'
  ];
  const [tscCode, viteCode] = await Promise.all([
    spawnAsync(process.execPath, tscArgs, { cwd: desktopRoot, env }),
    spawnAsync(process.execPath, viteArgs, { cwd: desktopRoot, env })
  ]);
  const exitCode = tscCode !== 0 ? tscCode : viteCode;
  return { ok: exitCode === 0, exitCode, tscCode, viteCode };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { desktopRoot } = projectPaths(import.meta.url);
  const ensured = await ensureDesktopDependencies({
    desktopRoot,
    requiredFiles: DESKTOP_FRONTEND_REQUIRED_FILES
  });
  if (!ensured.ok) {
    process.exit(ensured.exitCode || 1);
  }
  const result = await runDesktopFrontendBuild({ desktopRoot });
  if (!result.ok) {
    process.exit(result.exitCode || 1);
  }
}
