#!/usr/bin/env node
// Run independent Windows validation suites concurrently and aggregate results.
// UI suites are intentionally not included: they share one installed process
// and the user's local store and must run sequentially after this command.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { projectPaths } from './windows-path.mjs';

const { desktopRoot, runtimeRoot, workspaceRoot } = projectPaths(import.meta.url);
const argv = process.argv.slice(2);
const reportIndex = argv.indexOf('--report');
const reportArg = reportIndex >= 0 ? argv[reportIndex + 1] : undefined;
const reportEq = argv.find((arg) => arg.startsWith('--report='))?.slice('--report='.length);
const reportPath = reportArg || reportEq || process.env.DDA_TEST_SUMMARY_PATH || '';
const includeLinuxCli = argv.includes('--include-linux-cli');

// Invoke npm through node.exe on Windows. Node's child_process.spawn rejects
// .cmd shims with EINVAL when shell=false, and shell=true emits a deprecation
// warning (and weakens argument boundaries). The npm CLI is shipped beside
// the active Node installation.
const npmCli = process.platform === 'win32'
  ? resolve(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  : null;
const npmCommand = process.platform === 'win32' ? process.execPath : 'npm';
const npmArgs = (args) => (npmCli ? [npmCli, ...args] : args);

const devecoHome = process.env.DEVECO_STUDIO_HOME ?? 'C:/Program Files/Huawei/DevEco Studio';
const devecoTypeScriptPath = join(devecoHome, 'tools', 'hvigor', 'hvigor-ohos-plugin', 'node_modules', 'typescript');

const suites = [
  { name: 'runtime', cwd: runtimeRoot, command: npmCommand, args: npmArgs(['test']) },
  { name: 'desktop', cwd: desktopRoot, command: npmCommand, args: npmArgs(['test']) },
  // node:test scripts under desktop/scripts are excluded from the Vitest run;
  // run them here so the W10 evidence gate and build-channel tests are covered.
  { name: 'desktop-scripts', cwd: desktopRoot, command: npmCommand, args: npmArgs(['run', 'test:scripts']) },
  { name: 'phase3-evidence', cwd: desktopRoot, command: npmCommand, args: npmArgs(['run', 'test:phase3-evidence']) },
  {
    name: 'typescript',
    cwd: desktopRoot,
    command: process.execPath,
    args: [join(desktopRoot, 'node_modules/typescript/bin/tsc'), '--noEmit']
  },
  {
    name: 'tauri-rust',
    cwd: join(desktopRoot, 'src-tauri'),
    command: 'cargo',
    args: ['test', '--lib']
  },
  {
    name: 'harness-model',
    cwd: join(workspaceRoot, 'packages', 'harness-model'),
    command: process.execPath,
    args: ['--test']
  },
  {
    name: 'harness-core',
    cwd: join(workspaceRoot, 'packages', 'harness-core'),
    command: process.execPath,
    args: ['--test']
  }
];

const skipped = [];
if (existsSync(devecoTypeScriptPath)) {
  suites.push({
    name: 'harmonyos-host',
    cwd: workspaceRoot,
    command: process.execPath,
    args: ['--test', 'entry/test/host/*.test.mjs']
  });
} else {
  const skipReason = 'DevEco Studio TypeScript not found';
  console.log(`[parallel] SKIP harmonyos-host (${skipReason})`);
  skipped.push({
    name: 'harmonyos-host',
    status: 'SKIP',
    reason: skipReason
  });
}

if (includeLinuxCli) {
  suites.push({
    name: 'linux-cli',
    cwd: join(workspaceRoot, 'linux-cli'),
    command: process.execPath,
    args: ['--test']
  });
}

const startedAtMs = Date.now();
const startedAt = new Date(startedAtMs).toISOString();
const runSuite = (suite) => new Promise((resolveResult) => {
  const suiteStartedMs = Date.now();
  const suiteStartedAt = new Date(suiteStartedMs).toISOString();
  console.log(`[parallel] START ${suite.name}: ${suite.command} ${suite.args.join(' ')}`);
  let child;
  let settled = false;
  const finish = (code, signal, error) => {
    if (settled) return;
    settled = true;
    const endedMs = Date.now();
    const endedAt = new Date(endedMs).toISOString();
    const durationMs = endedMs - suiteStartedMs;
    const exitCode = code ?? 1;
    const passed = exitCode === 0 && !signal && !error;
    const result = {
      name: suite.name,
      cwd: suite.cwd,
      command: suite.command,
      args: suite.args,
      startedAt: suiteStartedAt,
      endedAt,
      durationMs,
      exitCode,
      signal: signal ?? null,
      error: error ?? null,
      passed
    };
    if (error) {
      console.error(`[parallel] FAIL ${suite.name} (${durationMs}ms): ${error}`);
    } else {
      const label = passed ? 'PASS' : 'FAIL';
      console.log(`[parallel] ${label} ${suite.name} (${durationMs}ms, exit=${exitCode}${signal ? `, signal=${signal}` : ''})`);
    }
    resolveResult(result);
  };
  try {
    // Keep shell=false for every suite so argument boundaries stay explicit.
    child = spawn(suite.command, suite.args, {
      cwd: suite.cwd,
      stdio: 'inherit',
      windowsHide: true,
      shell: false
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    finish(1, null, message);
    return;
  }
  child.once('error', (error) => {
    finish(1, null, error.message);
  });
  child.once('exit', (code, signal) => {
    finish(code, signal, null);
  });
});

const results = await Promise.all(suites.map(runSuite));
const endedAtMs = Date.now();
const endedAt = new Date(endedAtMs).toISOString();
const elapsedMs = endedAtMs - startedAtMs;
const passedCount = results.filter((result) => result.passed).length;
const failedCount = results.length - passedCount;
console.log(`[parallel] SUMMARY total=${results.length} passed=${passedCount} failed=${failedCount} skipped=${skipped.length} elapsedMs=${elapsedMs}`);

if (reportPath) {
  const resolvedReport = resolve(desktopRoot, reportPath);
  mkdirSync(dirname(resolvedReport), { recursive: true });
  writeFileSync(resolvedReport, JSON.stringify({
    startedAt,
    endedAt,
    elapsedMs,
    total: results.length,
    passed: passedCount,
    failed: failedCount,
    skipped: skipped.length,
    skippedSuites: skipped,
    suites: results
  }, null, 2) + '\n', 'utf8');
}

if (failedCount > 0) process.exitCode = 1;
