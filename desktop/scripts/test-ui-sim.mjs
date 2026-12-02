#!/usr/bin/env node
// Run all 9 isolated-browser Playwright UI simulation suites sequentially after
// ensuring an up-to-date desktop/dist build. Each suite gets its own artifact
// directory so parallel or repeated runs never overwrite one another.

import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { projectPaths } from './windows-path.mjs';

const { desktopRoot, workspaceRoot } = projectPaths(import.meta.url);
const argv = process.argv.slice(2);
const skipBuild = argv.includes('--skip-build');
const reportIndex = argv.indexOf('--report');
const reportArg = reportIndex >= 0 ? argv[reportIndex + 1] : undefined;
const reportEq = argv.find((arg) => arg.startsWith('--report='))?.slice('--report='.length);
const reportPath = reportArg || reportEq || process.env.DDA_UI_SIM_REPORT || '';

const suites = [
  { name: 'ui-history', script: 'ui-history-test.mjs' },
  { name: 'ui-execution', script: 'ui-execution-test.mjs' },
  { name: 'ui-workspace', script: 'ui-workspace-test.mjs' },
  { name: 'ui-memory', script: 'ui-memory-test.mjs' },
  { name: 'ui-diagnostics', script: 'ui-diagnostics-test.mjs' },
  { name: 'ui-settings', script: 'ui-settings-test.mjs' },
  { name: 'ui-project-archive', script: 'ui-project-archive-test.mjs' },
  { name: 'ui-archive-settings', script: 'ui-archive-settings-test.mjs' },
  { name: 'ui-task-sessions', script: 'ui-task-sessions-test.mjs' }
];

const startedAtMs = Date.now();
const startedAt = new Date(startedAtMs).toISOString();

if (!skipBuild) {
  console.log('[ui-sim] BUILD desktop dist via scripts/build.mjs');
  const build = spawnSync(process.execPath, [join(desktopRoot, 'scripts', 'build.mjs')], {
    cwd: desktopRoot,
    stdio: 'inherit',
    windowsHide: true,
    shell: false
  });
  if (build.error) throw build.error;
  if ((build.status ?? 1) !== 0) {
    process.exit(build.status ?? 1);
  }
}

const distRoot = join(desktopRoot, 'dist');
const results = [];

for (const suite of suites) {
  const artifactDir = join(workspaceRoot, '.codex-tmp', 'ui-sim', suite.name);
  mkdirSync(artifactDir, { recursive: true });
  const suiteStartMs = Date.now();
  const suiteStartAt = new Date(suiteStartMs).toISOString();
  const scriptPath = join(desktopRoot, 'scripts', suite.script);
  console.log(`[ui-sim] START ${suite.name}: ${process.execPath} ${scriptPath}`);
  const run = spawnSync(process.execPath, [scriptPath], {
    cwd: desktopRoot,
    stdio: 'inherit',
    windowsHide: true,
    shell: false,
    env: {
      ...process.env,
      DDA_UI_ARTIFACTS: artifactDir,
      DDA_UI_OUTPUT: artifactDir,
      DDA_UI_DIST: distRoot
    }
  });
  const suiteEndMs = Date.now();
  const exitCode = run.error ? 1 : (run.status ?? 1);
  const passed = exitCode === 0 && !run.signal && !run.error;
  const result = {
    name: suite.name,
    script: suite.script,
    artifactDir,
    startedAt: suiteStartAt,
    endedAt: new Date(suiteEndMs).toISOString(),
    durationMs: suiteEndMs - suiteStartMs,
    exitCode,
    signal: run.signal ?? null,
    error: run.error ? run.error.message : null,
    passed
  };
  results.push(result);
  if (passed) {
    console.log(`[ui-sim] PASS ${suite.name} (${result.durationMs}ms)`);
  } else {
    console.error(`[ui-sim] FAIL ${suite.name} (${result.durationMs}ms, exit=${exitCode}${result.error ? `, error=${result.error}` : ''})`);
  }
}

const endedAtMs = Date.now();
const passedCount = results.filter((result) => result.passed).length;
const failedCount = results.length - passedCount;
console.log(`[ui-sim] SUMMARY total=${results.length} passed=${passedCount} failed=${failedCount} elapsedMs=${endedAtMs - startedAtMs}`);

if (reportPath) {
  const resolvedReport = resolve(desktopRoot, reportPath);
  mkdirSync(dirname(resolvedReport), { recursive: true });
  writeFileSync(resolvedReport, JSON.stringify({
    startedAt,
    endedAt: new Date(endedAtMs).toISOString(),
    elapsedMs: endedAtMs - startedAtMs,
    total: results.length,
    passed: passedCount,
    failed: failedCount,
    suites: results
  }, null, 2) + '\n', 'utf8');
}

if (failedCount > 0) process.exitCode = 1;
