#!/usr/bin/env node
// Run all 5 installed-app Tauri/WebView2 UI suites sequentially.
// These suites start/stop the installed executable and touch the local store,
// so they must never run concurrently.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { projectPaths } from './windows-path.mjs';

const DEFAULT_EXE = 'C:\\Program Files\\dda\\dda-desktop.exe';
const { desktopRoot } = projectPaths(import.meta.url);
const argv = process.argv.slice(2);
const reportIndex = argv.indexOf('--report');
const reportArg = reportIndex >= 0 ? argv[reportIndex + 1] : undefined;
const reportEq = argv.find((arg) => arg.startsWith('--report='))?.slice('--report='.length);
const reportPath = reportArg || reportEq || process.env.DDA_UI_INSTALLED_REPORT || '';

const exe = process.env.DDA_UI_EXE ?? DEFAULT_EXE;
if (!existsSync(exe)) {
  console.error(`[ui-installed] ERROR: installed executable not found at "${exe}". Set DDA_UI_EXE or install the desktop app first.`);
  process.exit(1);
}

const suites = [
  { name: 'ui-functional', script: 'ui-functional-test.mjs', args: [] },
  { name: 'ui-security', script: 'ui-security-test.mjs', args: [] },
  { name: 'ui-disconnect', script: 'ui-disconnect-test.mjs', args: [] },
  { name: 'ui-streaming', script: 'ui-streaming-test.mjs', args: [] },
  { name: 'ui-accessibility', script: 'ui-accessibility-test.mjs', args: [] }
];

const startedAtMs = Date.now();
const startedAt = new Date(startedAtMs).toISOString();
const results = [];

for (const suite of suites) {
  const suiteStartMs = Date.now();
  const suiteStartAt = new Date(suiteStartMs).toISOString();
  const scriptPath = join(desktopRoot, 'scripts', suite.script);
  console.log(`[ui-installed] START ${suite.name}: ${process.execPath} ${scriptPath}`);
  const run = spawnSync(process.execPath, [scriptPath, ...suite.args], {
    cwd: desktopRoot,
    stdio: 'inherit',
    windowsHide: true,
    shell: false,
    env: {
      ...process.env,
      DDA_UI_EXE: exe
    }
  });
  const suiteEndMs = Date.now();
  const exitCode = run.error ? 1 : (run.status ?? 1);
  const passed = exitCode === 0 && !run.signal && !run.error;
  const result = {
    name: suite.name,
    script: suite.script,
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
    console.log(`[ui-installed] PASS ${suite.name} (${result.durationMs}ms)`);
  } else {
    console.error(`[ui-installed] FAIL ${suite.name} (${result.durationMs}ms, exit=${exitCode}${result.error ? `, error=${result.error}` : ''})`);
  }
}

const endedAtMs = Date.now();
const passedCount = results.filter((result) => result.passed).length;
const failedCount = results.length - passedCount;
console.log(`[ui-installed] SUMMARY total=${results.length} passed=${passedCount} failed=${failedCount} elapsedMs=${endedAtMs - startedAtMs}`);

if (reportPath) {
  const resolvedReport = resolve(desktopRoot, reportPath);
  mkdirSync(dirname(resolvedReport), { recursive: true });
  writeFileSync(resolvedReport, JSON.stringify({
    exe,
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
