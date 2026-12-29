import { createHash } from 'node:crypto';
import { basename, isAbsolute, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { parseCommand, sanitizeOutput } from '../runtime-safety-monitor.mjs';
import { isReadonlyTaskDiagnosticsPrompt } from '../role-workflows.mjs';

const MAX_CLAIMS = 16;
const ARTIFACT_EXTENSION = '(?:exe|msi|dll|zip|tar\\.gz|tgz|jar|whl|apk|aab|hap|hsp|har|app|deb|rpm|dmg|pkg|appimage|pptx)';
const artifactFile = new RegExp(`\\.${ARTIFACT_EXTENSION}$`, 'iu');
const artifactNames = new RegExp(String.raw`[^\s\x60"'<>|()[\]：，。；]+\.${ARTIFACT_EXTENSION}\b`, 'giu');
const buildScripts = /^(?:build|compile|bundle|package|pack)(?:$|[:-])/iu;
const testScripts = /^test(?:$|[:-])/iu;
const testRunners = /^(?:vitest|jest|mocha|pytest|ctest)$/iu;

const outputTextDigest = text => 'sha256:' + createHash('sha256').update(text.replace(/(?:\r?\n)+$/u, '')).digest('hex');
const emptyOutputDigest = outputTextDigest('');
const clean = (value, limit) => sanitizeOutput(value)
  .replace(/[\u0000-\u001f\u007f]/gu, ' ').trim().slice(0, limit);

// A successful compiler may write warnings to stderr.  Keep the explicit
// `stderr 为空` claim strict, while letting `无错误` describe the absence of
// error-level output instead of requiring an empty stream.
const stderrContainsError = text => text.split(/\r?\n/u).some(line =>
  /^\s*(?:error|fatal|panic)(?:\b|\s*[:：])|^\s*(?:错误|失败)(?:\b|\s*[:：])/iu.test(line));

const executableName = command => basename(command.replaceAll('\\', '/')).toLowerCase().replace(/\.(?:exe|cmd|bat)$/iu, '');

const packageManagers = /^(?:npm|pnpm|yarn|bun)$/iu;
const packageManagerValueFlags = new Set([
  '--prefix', '-C', '--dir', '--cwd', '--workspace', '-w', '--filter', '-F',
  '--loglevel', '--registry', '--userconfig', '--cache', '--script-shell',
  '--reporter', '--config', '-c', '--env-file', '--tag'
]);
const packageManagerDirFlags = new Set(['--prefix', '-C', '--dir', '--cwd']);
const nodeValueFlags = new Set([
  '-r', '--require', '--import', '--loader', '--experimental-loader',
  '--conditions', '-C', '--env-file', '--env-file-if-exists',
  '--diagnostic-dir', '--heapsnapshot-signal', '--redirect-warnings',
  '--title', '--icu-data-dir', '--openssl-config', '--input-type',
  '--max-old-space-size', '--v8-pool-size', '--test-name-pattern', '--test-reporter'
]);
const wrapperValueFlags = new Set(['-p', '--package', '-c', '--call', '--prefix', '-C', '--dir', '--cwd']);
const jsBuildTools = /^(?:tauri|vite)$/iu;

function packageManagerCommand(executable, args) {
  if (!packageManagers.test(executable)) return { args, dir: undefined, afterSeparator: [] };
  const positionals = [];
  let dir;
  let afterSeparator = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      afterSeparator = args.slice(i + 1);
      break;
    }
    const isLeadingFlag = positionals.length === 0 && arg.startsWith('-');
    const isRunOption = positionals.length === 1 && ['run', 'run-script', 'exec'].includes(positionals[0]) && arg.startsWith('-');
    if (isLeadingFlag || isRunOption) {
      const eq = arg.indexOf('=');
      const flag = eq >= 0 ? arg.slice(0, eq) : arg;
      const inlineValue = eq >= 0 ? arg.slice(eq + 1) : undefined;
      const isDirFlag = isLeadingFlag && packageManagerDirFlags.has(flag);
      if (inlineValue !== undefined) {
        if (isDirFlag && inlineValue) dir = inlineValue;
        continue;
      }
      // pnpm uses -w as boolean --workspace-root; npm uses -w <workspace>.
      const takesValue = packageManagerValueFlags.has(flag) && !(flag === '-w' && executable === 'pnpm');
      if (takesValue && i + 1 < args.length) {
        if (isDirFlag && args[i + 1]) dir = args[i + 1];
        i++;
      }
      continue;
    }
    positionals.push(arg);
    if (positionals.length >= 4) break;
  }
  if (executable === 'yarn' && positionals[0] === 'workspace' && positionals.length >= 3) {
    return { args: positionals.slice(2), dir, afterSeparator };
  }
  return { args: positionals, dir, afterSeparator };
}

function wrapperCommand(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return [args[i + 1], args[i + 2]];
    if (arg.startsWith('-')) {
      const eq = arg.indexOf('=');
      const flag = eq >= 0 ? arg.slice(0, eq) : arg;
      if (eq < 0 && wrapperValueFlags.has(flag) && i + 1 < args.length) i++;
      continue;
    }
    return [arg, args[i + 1]];
  }
  return [];
}

function nodeScriptCommand(args) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') return [args[i + 1], args[i + 2]];
    if (arg.startsWith('-')) {
      if (/^(?:-e|-p|--eval|--print)$/u.test(arg)) return [];
      const eq = arg.indexOf('=');
      const flag = eq >= 0 ? arg.slice(0, eq) : arg;
      if (eq < 0 && nodeValueFlags.has(flag) && i + 1 < args.length) i++;
      continue;
    }
    return [arg, args[i + 1]];
  }
  return [];
}

function operationKind(tool, executable, args) {
  const pm = packageManagerCommand(executable, args);
  const [subcommand, script, scriptArg] = pm.args;
  if (packageManagers.test(executable)) {
    const isRunOrExec = ['run', 'run-script', 'exec'].includes(subcommand);
    const entry = isRunOrExec ? script : subcommand;
    const entryArg = (isRunOrExec ? scriptArg : script) ?? pm.afterSeparator[0];
    if (testScripts.test(entry ?? '')) return 'TEST';
    if (buildScripts.test(entry ?? '')) return 'BUILD';
    if (jsBuildTools.test(executableName(entry ?? '')) && entryArg === 'build') return 'BUILD';
  }
  const [wrappedTarget, wrappedSubcommand] = ['npx', 'bunx'].includes(executable)
    ? wrapperCommand(args)
    : ['npm', 'pnpm', 'yarn', 'bun', 'uv'].includes(executable) && ['exec', 'run'].includes(subcommand)
      ? [script, scriptArg ?? pm.afterSeparator[0]]
      : [];
  const wrapperTarget = wrappedTarget ?? '';
  if (testRunners.test(executable) || testRunners.test(wrapperTarget) || executable === 'node' && args.includes('--test')
    || ['cargo', 'go', 'dotnet'].includes(executable) && subcommand === 'test'
    || /^python(?:[\d.]+)?$/u.test(executable) && subcommand === '-m' && ['pytest', 'unittest'].includes(script)) return 'TEST';
  const [nodeScript, nodeSubcommand] = executable === 'node' ? nodeScriptCommand(args) : [];
  if (['cargo', 'go', 'dotnet', 'tauri', 'vite'].includes(executable) && subcommand === 'build'
    || jsBuildTools.test(executableName(wrapperTarget)) && wrappedSubcommand === 'build'
    || executable === 'devecocli' && subcommand === 'build' && String(args[1] ?? '').toLowerCase() !== 'clean'
    || executable === 'hvigorw' && args.some((arg) => /^assemble(?:hap|app|hsp|har)$/iu.test(arg))
    || executable === 'cmake' && subcommand === '--build'
    || executable === 'node' && (
      (/(?:^|[/\\])(?:build|pack|package)(?:[-.][^/\\]+)?\.[cm]?js$/iu.test(nodeScript ?? '')
        && !/\.(?:test|spec)\.[cm]?js$/iu.test(nodeScript ?? ''))
      || /(?:^|[/\\])(?:tauri|vite)\.[cm]?js$/iu.test(nodeScript ?? '') && nodeSubcommand === 'build'
    )) return 'BUILD';
  return tool === 'test.execute' ? 'TEST' : undefined;
}

function structuredTestCounts(text) {
  const line = text.split(/\r?\n/u).findLast(value => value.startsWith('DDA_TEST_RESULT '));
  if (!line || line.length > 16384) return undefined;
  let report;
  try { report = JSON.parse(line.slice('DDA_TEST_RESULT '.length)); } catch { return undefined; }
  const { tests, pass, fail, skipped = 0, todo = 0 } = report ?? {};
  if (report?.version !== 1 || ![tests, pass, fail, skipped, todo].every(n => Number.isSafeInteger(n) && n >= 0)
    || tests !== pass + fail + skipped + todo) return undefined;
  const suites = Array.isArray(report.suites) ? report.suites.filter(value => typeof value === 'string').slice(0, 32).map(value => clean(value, 160)) : [];
  return { counts: { tests, pass, fail, skipped, todo }, suites };
}

function reportTestCounts(text) {
  const counts = {};
  // Node's TAP and spec reporters put the run totals on separate lines.
  for (const match of text.matchAll(/^\s*(?:#|ℹ|info)\s+(tests|pass|fail|skipped|todo)\s+(\d+)\s*$/gimu)) {
    counts[match[1].toLowerCase()] = Number(match[2]);
  }
  if (counts.tests !== undefined && (counts.pass !== undefined || counts.fail !== undefined)) return counts;
  const lines = text.split(/\r?\n/u);
  const rustSummaries = lines.filter(line => /^\s*test result:/iu.test(line));
  // A cargo test command can report separate unit, integration and doc suites.
  const summary = lines.findLast(line =>
    /^\s*(?:Tests:\s*|Tests\s{2,}|=+.*=+\s*$)/iu.test(line)
    && /\d+\s+(?:passed|failed|skipped)/iu.test(line));
  const labels = { passed: 'pass', failed: 'fail', skipped: 'skipped', ignored: 'skipped' };
  const totals = {};
  for (const line of rustSummaries.length ? rustSummaries : summary ? [summary] : []) {
    for (const [, count, label] of line.matchAll(/(\d+)\s+(passed|failed|skipped|ignored)\b/giu)) {
      const key = labels[label.toLowerCase()];
      totals[key] = (totals[key] ?? 0) + Number(count);
    }
  }
  return Object.keys(totals).length ? totals : undefined;
}

/**
 * Extract structured test failure highlights (name, error code, source location)
 * and aggregate counts by error code from raw test runner output.
 */
export function extractTestFailures(text, maxItems = 12) {
  if (typeof text !== 'string' || !text.trim()) return { failures: [], countsByCode: {} };
  const cleanText = stripVTControlCharacters(text);
  const lines = cleanText.split(/\r?\n/u);
  const failures = [];
  const seen = new Set();
  const countsByCode = {};
  const addCode = (code) => {
    if (!code) return;
    countsByCode[code] = (countsByCode[code] ?? 0) + 1;
  };
  const pushFailure = (entry) => {
    const name = clean(entry.name ?? '', 180);
    if (!name) return;
    const key = `${name}|${entry.location ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    addCode(entry.code);
    if (failures.length < maxItems) {
      failures.push({
        name,
        ...(entry.code ? { code: clean(entry.code, 64) } : {}),
        ...(entry.location ? { location: clean(entry.location, 180) } : {})
      });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // Node's `node --test` failing-tests block: `test at <file>:<line>:<col>` followed by `✖ <name>`
    const testAt = /^\s*test at\s+(.+?)\s*$/u.exec(line);
    if (testAt && i + 1 < lines.length) {
      const next = /^\s*[✖×x]\s+(.+?)(?:\s+\(\d+(?:\.\d+)?m?s\))?\s*$/u.exec(lines[i + 1]);
      if (next) {
        let code;
        let lastConsumed = i + 1;
        for (let j = i + 2; j < Math.min(lines.length, i + 26); j += 1) {
          const blockLine = lines[j];
          if (/^\s*test at\s+/u.test(blockLine) || /^\s*[✖×]\s+/u.test(blockLine)) break;
          lastConsumed = j;
          const codeMatch = /\bcode:\s*['"]([A-Z][A-Z0-9_]{2,60})['"]/u.exec(blockLine)
            ?? /\b(?:AssertionError|Error|TypeError|SyntaxError)\s*\[([A-Z][A-Z0-9_]{2,60})\]/u.exec(blockLine);
          if (codeMatch && !code) code = codeMatch[1];
        }
        pushFailure({ name: next[1], code, location: testAt[1] });
        i = lastConsumed;
        continue;
      }
    }
    // Direct ESM / module load failure before test execution
    const errBracket = /^\s*(?:Error|AssertionError|TypeError|SyntaxError)\s*\[([A-Z][A-Z0-9_]{2,60})\]:\s*(.+)$/u.exec(line);
    if (errBracket) {
      const detail = errBracket[2];
      const importedFrom = /imported from\s+(.+)$/iu.exec(detail)?.[1];
      pushFailure({ name: detail, code: errBracket[1], location: importedFrom });
      continue;
    }
    // Vitest / Jest FAIL lines
    const vitestFail = /^\s*(?:FAIL|×|❯)\s+([^\s].+?)(?:\s+\(\d+(?:\.\d+)?m?s\))?\s*$/u.exec(line);
    if (vitestFail && !/^failing tests:$/iu.test(vitestFail[1].trim())) {
      pushFailure({ name: vitestFail[1] });
      continue;
    }
    // Rust / Cargo test failure
    const cargoFail = /^\s*test\s+(\S+)\s+\.\.\.\s+FAILED\s*$/u.exec(line);
    if (cargoFail) {
      pushFailure({ name: cargoFail[1], code: 'TEST_FAILED' });
    }
  }

  return { failures, countsByCode };
}

const isInstallerArtifactPath = path =>
  /\.(?:msi|deb|rpm|dmg|pkg|appimage)$/iu.test(path)
  || /(?:setup|installer)\.(?:exe|tar\.gz|tgz|zip|sh)$/iu.test(path)
  || /(?:^|[/\\])dda-(?:linux-)?cli-[^/\\]+\.(?:tar\.gz|tgz)$/iu.test(path);

function reportedArtifacts(text) {
  const paths = new Map();
  let inBundleList = false;
  for (const line of text.split(/\r?\n/u)) {
    if (paths.size >= 12) break;
    if (line.startsWith('DDA_BUILD_ARTIFACT {') && line.length <= 2048) {
      inBundleList = false;
      let record;
      try { record = JSON.parse(line.slice('DDA_BUILD_ARTIFACT '.length)); } catch { continue; }
      const { path, disposition, sha256, installer } = record ?? {};
      if (record?.version === 1 && typeof path === 'string' && path.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(path)
        && artifactFile.test(path) && ['GENERATED', 'REUSED'].includes(disposition) && /^sha256:[a-f0-9]{64}$/u.test(sha256 ?? '')) {
        paths.set(path, {
          path, disposition, sha256,
          installer: installer === true || paths.get(path)?.installer === true
            || (installer !== false && isInstallerArtifactPath(path))
        });
      }
      continue;
    }
    if (/^\s*Finished\s+\d+\s+bundles?\s+at:\s*$/iu.test(line)) {
      inBundleList = true;
      continue;
    }
    const marker = /^\s*(?:DDA_BUILD_ARTIFACT\s+|artifact=|(?:staged runnable desktop|built application at):\s*)(.+?)\s*$/iu.exec(line);
    const bundle = /^\s*Bundling\s+.+?\s+\((.+)\)\s*$/iu.exec(line);
    const makensis = /^\s*Running\s+makensis\s+to\s+produce\s+(.+?)\s*$/iu.exec(line);
    let finishedBundlePath;
    if (inBundleList) {
      const trimmed = line.trim().replace(/^["']|["']$/gu, '');
      if (trimmed && artifactFile.test(trimmed) && !/^(?:Info|Warn|Warning|Error|Running|Compiling|Finished)\b/u.test(trimmed)) {
        finishedBundlePath = trimmed;
      } else {
        inBundleList = false;
      }
    }
    const path = (marker?.[1] ?? bundle?.[1] ?? makensis?.[1] ?? finishedBundlePath)?.trim().replace(/^["']|["']$/gu, '');
    if (path && path.length <= 512 && !/[\u0000-\u001f\u007f]/u.test(path) && artifactFile.test(path)) {
      const previous = paths.get(path);
      const isBundle = Boolean(bundle || makensis || finishedBundlePath);
      paths.set(path, {
        path, ...previous,
        installer: previous?.installer === true || isBundle || isInstallerArtifactPath(path)
      });
    }
  }
  for (const [block] of text.matchAll(/^\{(?:[^\r\n]{1,2048}\}|\r?\n[\s\S]{1,2048}?\r?\n\})\s*$/gmu)) {
    if (paths.size >= 12) break;
    let record;
    try { record = JSON.parse(block); } catch { continue; }
    if (!record || typeof record !== 'object' || Array.isArray(record) || record.ok === false) continue;
    const rawPath = [record.tarball, record.artifact, record.installerPath].find(value => typeof value === 'string');
    if (!rawPath || rawPath.length > 512 || /[\u0000-\u001f\u007f]/u.test(rawPath) || !artifactFile.test(rawPath)) continue;
    const rawSha = typeof record.sha256 === 'string'
      ? (record.sha256.toLowerCase().startsWith('sha256:') ? record.sha256.toLowerCase() : `sha256:${record.sha256.toLowerCase()}`)
      : undefined;
    const sha256 = /^sha256:[a-f0-9]{64}$/u.test(rawSha ?? '') ? rawSha : undefined;
    const disposition = ['GENERATED', 'REUSED'].includes(record.disposition)
      ? record.disposition
      : (record.ok === true && sha256 ? 'GENERATED' : undefined);
    const previous = paths.get(rawPath);
    paths.set(rawPath, {
      path: rawPath,
      ...previous,
      ...(disposition ? { disposition } : {}),
      ...(sha256 ? { sha256 } : {}),
      installer: record.installer === true || previous?.installer === true
        || (record.installer !== false && isInstallerArtifactPath(rawPath))
    });
  }
  return [...paths.values()];
}

function commandArguments(args) {
  let hideNext = false;
  return args.slice(0, 32).map(arg => {
    if (hideNext) {
      hideNext = false;
      return '[已隐藏]';
    }
    if (/^(?:-e|-p|--eval|--print)$/u.test(arg) || /^--?[\w-]*(?:token|password|secret|api[-_]?key|authorization)[\w-]*$/iu.test(arg)) {
      hideNext = true;
      return arg;
    }
    if (/^(?:--(?:eval|print)=|-[ep].+)|(?:token|password|secret|api[-_]?key|authorization)[\w-]*=/iu.test(arg)) return '[已隐藏]';
    return clean(arg, 240);
  });
}

// Only call with the returned result of a real registry process invocation.
export function buildTestProcessReceipt({ tool, request, output, startedAtMs, endedAtMs, outputDigest }) {
  if (!['shell.execute', 'test.execute'].includes(tool) || !output || typeof output.ok !== 'boolean') return undefined;
  let command;
  try { command = parseCommand(request); } catch { return undefined; }
  const executable = executableName(command.command);
  const kind = operationKind(tool, executable, command.args);
  if (!kind) return undefined;
  const text = stripVTControlCharacters([output.stdout, output.stderr].filter(value => typeof value === 'string').join('\n'));
  const testReport = kind === 'TEST' ? structuredTestCounts(text) : undefined;
  const testCounts = testReport?.counts ?? (kind === 'TEST' ? reportTestCounts(text) : undefined);
  const extractedFailures = kind === 'TEST' && (output.ok === false || (testCounts?.fail ?? 0) > 0)
    ? extractTestFailures(text)
    : undefined;
  const testFailures = extractedFailures?.failures?.length ? extractedFailures.failures : undefined;
  const failureCountsByCode = extractedFailures && Object.keys(extractedFailures.countsByCode).length
    ? extractedFailures.countsByCode
    : undefined;
  const cwd = output.cwd ?? request.cwd ?? '';
  const packageDir = kind === 'BUILD' ? packageManagerCommand(executable, command.args).dir : undefined;
  const artifactCwd = packageDir ? (isAbsolute(packageDir) ? packageDir : cwd && cwd !== '.' ? join(cwd, packageDir) : packageDir) : undefined;
  const invocationKey = createHash('sha256').update(JSON.stringify([kind, cwd, command.command, command.args])).digest('hex');
  return {
    kind, tool, command: clean(command.command, 240), args: commandArguments(command.args),
    cwd, invocationKey,
    exitCode: Number.isInteger(output.exitCode) ? output.exitCode : null,
    ...(/^SIG[A-Z0-9]+$/u.test(output.signal ?? '') ? { signal: output.signal } : {}),
    ...(typeof output.timedOut === 'boolean' ? { timedOut: output.timedOut } : {}),
    ...(typeof output.aborted === 'boolean' ? { aborted: output.aborted } : {}),
    outputTruncated: output.truncated === true, outputDigest,
    startedAtMs, endedAtMs,
    ...(Number.isSafeInteger(output.durationMs) ? { durationMs: output.durationMs } : {}),
    ...(typeof output.stdout === 'string' && !output.truncated ? { stdoutTextDigest: outputTextDigest(output.stdout) } : {}),
    ...(typeof output.stderr === 'string' && !output.truncated ? {
      stderrEmpty: output.stderr.length === 0,
      stderrContainsError: stderrContainsError(output.stderr),
      stderrTextDigest: outputTextDigest(output.stderr)
    } : {}),
    ...(/^lease-[a-f0-9-]{8,64}$/iu.test(output.lease ?? '') ? { lease: output.lease } : {}),
    ...(testCounts ? { testCounts } : {}),
    ...(testFailures ? { testFailures } : {}),
    ...(failureCountsByCode ? { failureCountsByCode } : {}),
    ...(testReport ? { testReportKind: 'STRUCTURED' } : {}),
    ...(testReport?.suites.length ? { testSuites: testReport.suites } : {}),
    ...(artifactCwd ? { artifactCwd } : {}),
    reportedArtifacts: kind === 'BUILD' ? reportedArtifacts(text) : []
  };
}

// The observation callback uses the same live path policy as ordinary workspace reads.
export async function recordBuildTestReceipt(process, id, observeFile) {
  const { reportedArtifacts: paths, artifactCwd, ...receipt } = process;
  const observations = await Promise.all(paths.map(async ({ path, installer, disposition, sha256 }) => {
    let file = await observeFile(path, receipt.cwd, { sha256 }).catch(() => undefined);
    if (!file && artifactCwd && !isAbsolute(path)) {
      file = await observeFile(path, artifactCwd, { sha256 }).catch(() => undefined);
    }
    if (!file || (sha256 && file.sha256 !== sha256) || file.modifiedAtMs > receipt.endedAtMs) return undefined;
    if (file.modifiedAtMs < receipt.startedAtMs && !(disposition === 'REUSED' && receipt.exitCode === 0
      && !receipt.timedOut && !receipt.aborted)) return undefined;
    return { ...file, installer, disposition: disposition ?? 'OBSERVED' };
  }));
  return {
    ...receipt, id, reportedArtifactCount: paths.length,
    // Keep build-output hints private until path policy and freshness are confirmed.
    artifacts: observations.filter(Boolean).map((file, index) => ({ ...file, id: `${id}-artifact-${index + 1}` }))
  };
}

const buildTopic = /构建|编译|打包|\b(?:build|compil(?:e|ed|ation)|bundl(?:e|ing|ed))\b/iu;
const testTopic = /测试|单测|用例|核验|\d+\s*项检查|\b(?:tests?|vitest|jest|pytest|mocha|ctest)\b/iu;
const outcome = /成功|通过|失败|完成|退出码|超时|中止|\b(?:succeeded|passed|failed|completed|exit(?:ed| code)|timed out|aborted|[0-9]+\/[0-9]+)\b/iu;
const skipped = /(?:未|没有|尚未)(?:执行|运行|重跑)(?:任何)?(?:构建|编译|测试)|\b(?:did not|didn't|not)\s+run\b/iu;
const artifactTopic = /安装包|构建产物|可执行文件|\b(?:installer|artifacts?)\b/iu;
const artifactResult = /生成|产出|已存在|已输出|已打包|\b(?:generated|produced|created|available\s+at)\b/iu;
const artifactField = /^(?:\*\*)?(?:本次构建产物|本次产物|构建产物|产物(?:路径)?|安装包|(?:build\s+)?artifacts?|installer)(?:\*\*)?\s*[:：]/iu;
const prospective = /预计|预期|计划|将会|目标路径|预设|如果|尚待核实|作为(?:唯一|最终|有效)?(?:验收|交付|完成|核验)(?:证据|标准|依据|条件)|(?:待|等)(?:修复|修正|解决|补齐)[^，,。；;]{0,30}后|(?:请|需|需要|建议|应当|应该)\s*(?:先\s*)?(?:修复|重跑|重新执行|重新运行|重新构建|重试)|\b(?:expected|planned|will|would|should|if)\b/iu;
const processOnly = /退出码|exit(?:ed| code)|超时|timed out|中止|aborted/iu;
const testConclusion = /(?:退出码|exit(?:ed| code)|超时|timed out|中止|aborted|(?:\d+\s*(?:个|项|条)?\s*(?:测试|用例|检查)\s*(?:全部\s*)?(?:通过|失败|跳过|全过|全通过|passed|failed|skipped))|\b(?:tests?|pass(?:ed)?|fail(?:ed)?|skipped?|todo)\s*(?:[:=]\s*|\s+)\d+\b|(?:所有|全部|all|every).{0,16}(?:相关)?(?:测试|用例|检查|tests?).{0,16}(?:通过|失败|跳过|全过|全通过|passed|failed|skipped)|(?:测试|用例|检查).{0,16}(?:全部|均).{0,16}(?:通过|失败|跳过|全过|全通过|passed|failed|skipped))/iu;
const testInvocation = /`[^`]*(?:node|npm|pnpm|yarn|pytest|python|go|cargo|mvn|gradle|test|测试)[^`]*`|\b(?:node|npm|pnpm|yarn|pytest|python|go|cargo|mvn|gradle)\b[^\r\n]{0,160}(?:--test|\btests?\b|测试)/iu;
const testCountConclusion = /(?:\b(?:tests?|pass(?:ed)?|fail(?:ed)?|skipped?|todo)\s*(?:[:=]\s*|\s+)\d+\b|(?:所有|全部|all|every)\s*\d+\s*(?:个|项|条)?\s*(?:测试|用例|检查|tests?)\s*(?:全部\s*)?(?:通过|失败|跳过|全过|全通过|passed|failed|skipped)|\d+\s*(?:个|项|条)?\s*(?:测试|用例|检查)\s*(?:全部\s*)?(?:通过|失败|跳过|全过|全通过|passed|failed|skipped)|(?:所有|全部|all|every).{0,16}(?:相关)?(?:测试|用例|检查|tests?).{0,16}(?:通过|失败|跳过|全过|全通过|passed|failed|skipped)|(?<![一二三四五六七八九十\d])(?:测试|用例|检查)\s*(?:全部|均)\s*(?:通过|失败|跳过|全过|全通过|passed|failed|skipped))$/iu;
const reportNote = /(?:尚未验证|未验证(?:的)?(?:部分|项)|未核实|未覆盖|没有专门(?:的)?(?:失败|测试)|证据链(?:中|的)|过程记录|中间过程记录|中途一次失败|(?:首次|第一次|第二次|第三次|第\s*\d+\s*次)(?:\s*`[^`]+`\s*)?(?:运行|执行|跑|测试|尝试|改动)?[^，。；]{0,160}(?:改|失败|退出码|覆盖|修订|据此)|(?:据此|因此)[^，。；]{0,80}(?:改动|修改)|(?:只|仅)改[^，。；]{0,80}(?:仍失败|失败))/iu;
const unverifiedDisclosure = /^(?:未覆盖(?:项|部分|范围|内容)?|尚未验证(?:的)?(?:部分|项)?|未验证(?:的)?(?:部分|项)?|未核实(?:的)?(?:部分|项)?)\s*[:：]/iu;
const negatedArtifactClause = /(?:没有|未能|尚未|并未|未|不再|不要|无需|不必|不会|不能|无法|不)\s*(?:会\s*)?(?:新|重新)?\s*(?:生成|产出|输出|打包|存在|更新)[^，,。；;]{0,40}|\b(?:did\s+not|didn['’]t|not|no)\s+(?:generate|produce|create|bundle|build)\b[^,.;]{0,40}|\b(?:not|never)\s+(?:generated|produced|created|bundled|available\s+at)\b/giu;
const prebuiltInputClause = /(?:已存在|已有|现存)\s*(?:的\s*)?(?:预制件|预制品|预编译(?:件|产物|文件)?|历史产物|旧产物)[^，,。；;]{0,120}/giu;
const positiveArtifactText = statement => statement.replace(negatedArtifactClause, '').replace(prebuiltInputClause, '');
const errorQuoteDisclosure = /^(?:失败信息|报错信息|错误信息|错误原文|报错原文|关键报错)\s*[:：]/iu;
// Explicitly deferred validation is process narration, not a current-step claim.
const deferredVerificationNote = /(?:核验|验证).{0,24}(?:留给|安排在|放到|由).{0,12}(?:后续|下一步)|(?:后续|下一步).{0,20}(?:核验|验证).{0,24}(?:留给|尚未|未(?:执行|进行|发生))/iu;
const installerClaim = /安装包|\b(?:installers?|msi)\b/iu;

// Use command intent and concrete task requirements. Executor prose is used
// only for the separate semantic review below.
export function requestedBuildTestItems(prompt, commands = []) {
  const kinds = new Set();
  for (const text of commands) {
    try {
      const { command, args } = parseCommand({ command: text });
      kinds.add(operationKind('shell.execute', executableName(command), args));
    } catch { /* An invalid command is not a task requirement. */ }
  }
  let artifact = false;
  let installer = false;
  if (isReadonlyTaskDiagnosticsPrompt(prompt)) {
    return { build: kinds.has('BUILD'), test: kinds.has('TEST'), artifact, installer };
  }
  const metadataLabelClause = /^\s*[-*•]?\s*(?:目标任务(?:标题)?|任务标题|原始任务|诊断目标|排查目标|用户补充(?:的)?(?:现场)?现象|现场现象|titleQuery)\s*[:：]/iu;
  for (const clause of String(prompt ?? '').split(/[。；;!?！？\n]+/u)) {
    if (metadataLabelClause.test(clause)) continue;
    if (/如何|怎么|为什么|示例|(?:查看|报告)(?:上次|上一轮|历史)|\b(?:how to|why|explain|example)\b/iu.test(clause)) continue;
    const buildCommand = /(?:^|[\s，,])(?:build|compile|package)(?:\s+(?:the\s+)?(?:app|project|exe|desktop)|\s+(?:and|then)\b|\s*$)/iu;
    const buildRequest = /(?:执行|运行|重新|请|帮我|先|再)(?:本次)?(?:构建|编译|打包)|(?:构建|编译|打包)\s*(?:项目|程序|应用|桌面|exe|安装包|结果|成)|^\s*(?:构建|编译|打包)\s*$/iu;
    const buildDeclined = /(?:不要|无需|别|不必)\s*(?:构建|编译|打包)|\b(?:do not|don['’]t|without)\s+(?:build|compile|package)/iu;
    const build = !buildDeclined.test(clause) && (buildCommand.test(clause) || buildRequest.test(clause)
      || /(?:run|execute|report)\b.{0,70}\b(?:build|compile)\b/iu.test(clause));
    const testRequest = /(?:运行|执行|跑|报告).{0,12}测试|测试一下|(?:run|execute|report)\b.{0,80}\btests?\b|^\s*(?:tests?|测试)\s*$/iu;
    const testDeclined = /(?:不要|无需|别|不必|不运行|不执行)\s*(?:运行|执行|跑)?\s*测试|\b(?:do not|don['’]t|without)\s+(?:running\s+|run\s+)?(?:the\s+)?tests?\b/iu;
    const test = testRequest.test(clause) && !testDeclined.test(clause);
    const skipInstaller = /(?:不|不用|不要|无需|不必)\s*(?:生成|打包|做)?\s*安装包|\bwithout\s+(?:an?\s+)?installers?\b/iu.test(clause);
    const asksForInstaller = !skipInstaller && installerClaim.test(clause)
      && (build || /生成|产出|打包|\b(?:generate|produce)\b/iu.test(clause));
    if (build || asksForInstaller) kinds.add('BUILD');
    if (test) kinds.add('TEST');
    if (asksForInstaller) installer = true;
    if (asksForInstaller || build && /产物|可执行|\b(?:exe|artifacts?|bundle)\b/iu.test(clause)) artifact = true;
  }
  return { build: kinds.has('BUILD'), test: kinds.has('TEST'), artifact, installer };
}

const executionStatus = receipt => receipt.timedOut ? 'TIMED_OUT' : receipt.aborted ? 'ABORTED'
  : receipt.exitCode === null ? (receipt.signal ? 'TERMINATED' : 'UNKNOWN') : receipt.exitCode === 0 ? 'SUCCEEDED' : 'FAILED';
const executionLabels = { TIMED_OUT: '超时', ABORTED: '已中止', UNKNOWN: '缺少退出状态', SUCCEEDED: '退出码 0', FAILED: '执行失败' };
const citation = receipt => [receipt.id, receipt.outputDigest];

function latestCommandReceipts(chronological) {
  const latestByCommand = new Map();
  for (const receipt of chronological) {
    const key = receipt.invocationKey ?? JSON.stringify([receipt.kind, receipt.cwd, receipt.command, receipt.args]);
    latestByCommand.set(key, receipt);
  }
  return [...latestByCommand.values()];
}

const artifactDispositionRank = disposition => (
  disposition === 'GENERATED' ? 0 : disposition === 'REUSED' ? 2 : 1
);

export function prioritizeBuildArtifacts(artifacts = []) {
  if (!Array.isArray(artifacts) || artifacts.length <= 1) return Array.isArray(artifacts) ? [...artifacts] : [];
  return artifacts
    .map((file, index) => ({ file, index }))
    .sort((a, b) => {
      const stagedDiff = (a.file?.staged === true ? 1 : 0) - (b.file?.staged === true ? 1 : 0);
      if (stagedDiff !== 0) return stagedDiff;
      const rankDiff = artifactDispositionRank(a.file?.disposition) - artifactDispositionRank(b.file?.disposition);
      if (rankDiff !== 0) return rankDiff;
      const mtimeA = Number.isFinite(a.file?.modifiedAtMs) ? a.file.modifiedAtMs : -Infinity;
      const mtimeB = Number.isFinite(b.file?.modifiedAtMs) ? b.file.modifiedAtMs : -Infinity;
      if (mtimeB !== mtimeA) return mtimeB - mtimeA;
      return a.index - b.index;
    })
    .map(({ file }) => file);
}

export function fixedBuildTestReport(receipts, required = {}) {
  const latest = latestCommandReceipts([...receipts].sort((a, b) => a.endedAtMs - b.endedAtMs));
  if (!latest.length && !required.build && !required.test && !required.artifact) return undefined;
  const builds = latest.filter(receipt => receipt.kind === 'BUILD');
  const tests = latest.filter(receipt => receipt.kind === 'TEST');
  const items = [
    ['BUILD', 'build-command-result', '构建命令', builds, required.build],
    ['TEST', 'test-result', '测试结果', tests, required.test]
  ].map(([kind, id, label, observed, requested]) => {
    const results = observed.map(receipt => ({
      command: receipt.command, args: receipt.args, cwd: receipt.cwd,
      execution: executionStatus(receipt), exitCode: receipt.exitCode,
      ...(receipt.signal ? { signal: receipt.signal } : {}),
      ...(receipt.testCounts ? { counts: receipt.testCounts } : {}),
      ...(receipt.testSuites?.length ? { suites: receipt.testSuites } : {}),
      evidence: citation(receipt)
    }));
    const code = !observed.length ? (requested ? `${kind}_COMMAND_RECORD_MISSING` : undefined)
      : observed.some(receipt => executionStatus(receipt) === 'UNKNOWN') ? 'PROCESS_EXIT_RECORD_MISSING'
        : kind === 'TEST' && observed.some(receipt => !receipt.testCounts || receipt.outputTruncated && receipt.testReportKind !== 'STRUCTURED')
          ? 'TEST_RESULT_RECORD_MISSING' : undefined;
    const reason = code?.endsWith('COMMAND_RECORD_MISSING') ? `缺少本次${kind === 'BUILD' ? '构建' : '测试'}命令记录`
      : code === 'PROCESS_EXIT_RECORD_MISSING' ? '缺少退出码或终止状态记录'
        : code === 'TEST_RESULT_RECORD_MISSING' ? '缺少完整的测试框架结果汇总记录' : undefined;
    const details = results.map(result => {
      const exit = result.execution === 'FAILED' ? `退出码 ${result.exitCode}`
        : result.execution === 'TERMINATED' ? `被 ${result.signal} 终止` : executionLabels[result.execution];
      const counts = result.counts ? `，通过 ${result.counts.pass ?? '未知'}，失败 ${result.counts.fail ?? '未知'}，跳过 ${result.counts.skipped ?? '未知'}` : '';
      return `${result.command}${result.args.length ? ` ${result.args.join(' ')}` : ''}，${exit}${counts}`;
    });
    return { id, label, status: code ? 'PENDING' : observed.length ? 'VERIFIED' : 'NOT_REQUESTED',
      ...(code ? { code } : {}), detail: [...details, ...(reason ? [`待核验，${reason}`] : [])].join('；') || '本次未要求', results };
  });
  const rawArtifacts = builds.flatMap(receipt => (receipt.artifacts ?? []).map(file => ({
    path: file.path, disposition: file.disposition, installer: file.installer, sizeBytes: file.sizeBytes,
    ...(file.staged === true ? { staged: true } : {}),
    ...(file.runtimeSynced === true ? { runtimeSynced: true } : {}),
    ...(Number.isFinite(file.modifiedAtMs) ? { modifiedAtMs: file.modifiedAtMs } : {}),
    ...(file.sha256 ? { sha256: file.sha256 } : {}), evidence: [...citation(receipt), file.id]
  })));
  const scoped = required.installer ? rawArtifacts.filter(file => file.installer) : rawArtifacts;
  const freshScoped = scoped.filter(file => file.disposition !== 'REUSED');
  const relevant = prioritizeBuildArtifacts(required.installer && freshScoped.length ? freshScoped : scoped)
    .map(({ modifiedAtMs: _modifiedAtMs, ...file }) => file);
  const pendingArtifact = !relevant.length && (required.artifact || builds.some(receipt => receipt.reportedArtifactCount));
  const disposition = { GENERATED: '本次生成', REUSED: '本次复用', OBSERVED: '本次构建期间观测' };
  const describeArtifact = file => file.staged === true
    ? `${file.path}，本次同步可运行目录${file.runtimeSynced ? '（含 runtime）' : ''}`
    : `${file.path}，${disposition[file.disposition] ?? disposition.OBSERVED}`;
  items.push({ id: 'build-artifact-origin', label: '产物归属',
    status: pendingArtifact ? 'PENDING' : relevant.length ? 'VERIFIED' : 'NOT_REQUESTED',
    ...(pendingArtifact ? { code: 'BUILD_ARTIFACT_RECORD_MISSING' } : {}),
    detail: pendingArtifact ? `待核验，缺少与本次构建关联的${required.installer ? '安装包' : '产物'}记录`
      : relevant.map(describeArtifact).join('；') || '本次未要求', results: relevant });
  return { items, pending: items.filter(item => item.status === 'PENDING') };
}

export function fixedBuildTestChecks(report) {
  return report?.items.filter(item => item.status !== 'NOT_REQUESTED').map(item => ({
    id: item.id, status: item.status === 'VERIFIED' ? 'PASS' : 'UNKNOWN',
    message: `${item.label} ${item.detail}`,
    evidence: [...new Set(item.results.flatMap(result => result.evidence))]
  })) ?? [];
}

export const formatBuildTestReport = (report, options = {}) => {
  const activeItems = (report?.items ?? []).filter(item => item.status !== 'NOT_REQUESTED');
  let visibleItems = activeItems.length ? activeItems : (report?.items ?? []);
  if (options?.omitDuplicateBuildCommand === true) {
    const commandItem = visibleItems.find(item => item.id === 'build-command-result');
    const artifactItem = visibleItems.find(item => item.id === 'build-artifact-origin');
    if (commandItem?.status === 'VERIFIED' && artifactItem?.status === 'VERIFIED') {
      visibleItems = visibleItems.filter(item => item.id !== 'build-command-result');
    }
  }
  return ['**运行时核验**', ...visibleItems.map(item =>
    `- **${item.label}** ${item.detail.replace(/[\r\n]/gu, ' ')}`)].join('\n');
};

const genericPresentation = /(?:生成|产出|输出|created?|generated?|produced?)\s*(?:一份|一个|an?\s+)?\s*pptx(?:\s*(?:文件|演示文稿|file|presentation))?(?![\w./\\-])/iu;
const genericPresentationClause = new RegExp(`^(?:已)?${genericPresentation.source}$`, 'iu');
const namedPresentation = new RegExp(genericPresentation.source + '\\s*(?:[:：为=]\\s*)?(?:[`"“]([^`"”]+)[`"”]|([\\w.:/\\\\-]+\\.[a-z0-9]{1,10})(?![\\w.-]))', 'iu');
const passStepHeader = /^`?([\w.:-]+)`?\s*[(（]\s*PASS\s*[)）]\s*[:：]\s*/iu;
const normalizedStatement = statement => statement.replace(/\*\*/gu, '').replace(/^\d+\.\s+/u, '');

function claimArtifacts(claim, receipt) {
  const files = (receipt.artifacts ?? []).filter(file => !claim.paths.length || claim.paths.some(path => matchesPath(file, path)));
  if (genericPresentation.test(claim.statement)) return files.filter(file => /\.pptx$/iu.test(file.path)
    && Number.isSafeInteger(file.pptx?.slideCount) && file.pptx.slideCount > 0
    && Number.isSafeInteger(file.pptx.entryCount) && file.pptx.entryCount >= file.pptx.slideCount);
  if (claim.paths.length) return files;
  if (claim.kind === 'ARTIFACT') return files.filter(file => !installerClaim.test(positiveArtifactText(claim.statement)) || file.installer);
  return claim.kind === 'BUILD' ? files : [];
}

function matchesInvocation(receipt, commandLine) {
  let parsed;
  try { parsed = parseCommand({ command: commandLine }); } catch { return false; }
  if (receipt.invocationKey && typeof receipt.cwd === 'string') {
    const key = createHash('sha256').update(JSON.stringify([receipt.kind, receipt.cwd, parsed.command, parsed.args])).digest('hex');
    return key === receipt.invocationKey;
  }
  return parsed.command === receipt.command && Array.isArray(receipt.args) && !receipt.args.includes('[已隐藏]') && JSON.stringify(parsed.args) === JSON.stringify(receipt.args);
}

function extractClaims(text) {
  const claims = new Map();
  for (const fragment of String(text ?? '').split(/[\r\n。！？；]+|(?<=[.!?;])\s+/u)) {
    const statement = clean(fragment.replace(/^\s*[-*#>]+\s*/u, ''), 400);
    if (!statement || skipped.test(statement) || prospective.test(statement) || deferredVerificationNote.test(statement)
      || unverifiedDisclosure.test(normalizedStatement(statement))
      || errorQuoteDisclosure.test(normalizedStatement(statement))
      || reportNote.test(statement) && testTopic.test(statement) || /[?？]\s*$/u.test(fragment)) continue;
    const add = (kind, paths = []) => claims.set(`${kind}:${statement}`, { kind, statement, paths,
      ...(statement.length === 400 ? { possiblyTruncated: true } : {}) });
    const paths = [...new Set([...statement.matchAll(artifactNames)].map(([path]) => path))];
    const named = namedPresentation.exec(statement);
    const namedPath = named?.[1] ?? named?.[2];
    if (namedPath && !paths.includes(namedPath)) paths.push(namedPath);
    const positiveArtifact = positiveArtifactText(statement);
    if ((artifactTopic.test(positiveArtifact) || paths.length || genericPresentation.test(positiveArtifact)) && artifactResult.test(positiveArtifact)
      || paths.length && artifactField.test(statement)) {
      add('ARTIFACT', paths);
    }
    const topicText = statement.replace(/^`?[\w.-]+`?\s*(?=步骤)/u, '');
    if (buildTopic.test(topicText) && outcome.test(statement)) add('BUILD', paths);
    if (testTopic.test(statement) && outcome.test(statement) && testConclusion.test(statement)
      && (testInvocation.test(statement) || testCountConclusion.test(statement) || processOnly.test(statement))) {
      add(processOnly.test(statement) ? 'TEST_PROCESS' : 'TEST_RESULT');
    }
  }
  return [...claims.values()];
}

const missingCheck = (claim, code, message) => ({ id: claim.id, status: 'UNKNOWN', code,
  message: `${message}（${claim.statement}）`, evidence: [] });

const pathKey = value => {
  const path = value.replaceAll('\\', '/').replace(/^\.\//u, '');
  return process.platform === 'win32' ? path.toLowerCase() : path;
};
const matchesPath = (artifact, requested) => {
  const name = pathKey(requested);
  const path = pathKey(artifact.path);
  if (isAbsolute(requested) || /^(?:[a-z]:\/|\/)/iu.test(name)) return pathKey(artifact.absolutePath ?? '') === name;
  return name.includes('/') ? path === name || path.endsWith(`/${name}`) : basename(path) === name;
};

const processLabels = new Map([
  ['命令', 'command'], ['执行命令', 'command'], ['运行命令', 'command'], ['command', 'command'],
  ['工作目录', 'cwd'], ['cwd', 'cwd'], ['退出码', 'exit'], ['exit code', 'exit'], ['exitcode', 'exit'], ['exit', 'exit'], ['exited with code', 'exit'],
  ['标准输出', 'stdout'], ['stdout', 'stdout'], ['输出', 'stdout'],
  ['标准错误', 'stderr'], ['stderr', 'stderr'], ['超时', 'timedOut'], ['timedout', 'timedOut'],
  ['中止', 'aborted'], ['aborted', 'aborted']
]);
const processField = new RegExp(`^(${[...processLabels.keys()].join('|')})(?:\\s*[:：=为是]\\s*|\\s+)(.+)$`, 'iu');

const normalizeReportedCwd = value => /^(?:work|workspace|workspace\s+root|工作区根(?:目录)?)$/iu.test(String(value).trim()) ? '.' : String(value).trim();

const incidentalTestNarrative = text => {
  const compact = text.replace(/[：:,，。；()（）`]/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (!compact || /失败|错误|未|没有|缺少|不|发布|公网|覆盖|无法|异常/iu.test(compact)) return false;
  if (/^(?:(?:结果|验证|证据|执行|运行|在|于|下|中|和|且|以|本次|本轮|通过|包含|包括)\s*)+$/u.test(compact)) return true;
  if (/^(?:已)?(?:修复|完成|重写|修改|更新)$/u.test(compact)) return true;
  if (/^(?:已修复|修复完成)(?:\s+[^ ]+)?$/iu.test(compact)
    || /^(?:本步|本次|验证|结果)\s*(?:完成|如下)?\s+.*(?:已修改|已修复|修改完成|重写完成|已更新)$/iu.test(compact)
    || /^(?:结果|修改|已修改|已修复)\s+.*(?:修改|修复|完成|重写|更新)$/iu.test(compact)
    || /(?:sha-?256|字节|摘要)/iu.test(compact) && /(?:修复|当前|新摘要|文件|产物)/iu.test(compact)) return true;
  return /(?:执行|修复|任务|文件|脚本|代码|步骤).*(?:完成|成功|重写|修改|更新|修复)/iu.test(compact);
};

const testReportNarrative = text => {
  const compact = text.replace(/[：:,，。；()（）`]/gu, ' ').replace(/\s+/gu, ' ').trim()
    .replace(/(?:超时|timeout)\s*(?:为|=|:)?\s*\d+\s*(?:ms|毫秒|s|秒)/giu, ' ');
  if (!compact) return true;
  if (/(?:不通过|未通过|失败|错误|超时|中止|缺少|无法|异常|发布到公网|用户验收)/iu.test(compact)) return false;
  if (/(?:退出码|exit(?:ed| code)|工作目录|测试命令|\bcwd\b|\b(?:tests?|pass(?:ed)?|fail(?:ed)?|skipped?|todo)\s*(?:[:=]|\s+)|\d+\s*(?:个|项|条)?\s*(?:测试|用例|检查))/iu.test(compact)) return false;
  return true;
};

const observedTestCount = (receipt, field) => {
  const counts = receipt.testCounts;
  if (!counts) return undefined;
  if (field === 'todo' && counts.todo === undefined
    && Number.isInteger(counts.tests) && Number.isInteger(counts.pass) && Number.isInteger(counts.fail)
    && Number.isInteger(counts.skipped) && counts.tests === counts.pass + counts.fail + counts.skipped) return 0;
  return counts[field];
};

function consumeEmbeddedTestFields(part, receipt, check) {
  let remaining = part;
  let consumed = false;
  const consume = (pattern, handler) => {
    remaining = remaining.replace(pattern, (full, ...args) => {
      const value = handler(full, ...args);
      if (value === undefined) return full;
      consumed = true;
      return value;
    });
  };
  consume(/`([^`]+)`/gu, (full, command) => {
    if (!matchesInvocation(receipt, command)) return undefined;
    check('命令匹配', true, true);
    return ' ';
  });
  consume(/`(?:工作目录|cwd)\s*(?:=|:|：)\s*([^`]+)`/giu, (full, value) => {
    check('工作目录', normalizeReportedCwd(value), receipt.cwd === '' ? '.' : receipt.cwd);
    return ' ';
  });
  consume(/(?:工作目录|cwd)\s*(?:=|:|：)\s*`([^`]+)`/giu, (full, value) => {
    check('工作目录', normalizeReportedCwd(value), receipt.cwd === '' ? '.' : receipt.cwd);
    return ' ';
  });
  consume(/(?:工作目录|cwd)\s*(?:=|:|：)\s*([^\s，,。)）]+)/giu, (full, value) => {
    check('工作目录', normalizeReportedCwd(value), receipt.cwd === '' ? '.' : receipt.cwd);
    return ' ';
  });
  consume(/(?:工作目录|cwd)\s*(?:为|是)\s*(?:工作区根目录|工作区根|根目录)/giu, () => {
    check('工作目录', '.', receipt.cwd === '' ? '.' : receipt.cwd);
    return ' ';
  });
  consume(/(?:退出码|exit(?:ed)?(?:\s+with\s+code)?|exit)\s*(?:为|是|=|:|：)?\s*(-?\d+)/giu, (full, value) => {
    check('退出码', Number(value), receipt.exitCode ?? undefined);
    return ' ';
  });
  consume(/\b(tests?|pass(?:ed)?|fail(?:ed)?|skipped?|todo)\s*(?:[:=]\s*|\s+)(\d+)\b/giu, (full, label, value) => {
    const key = label.toLowerCase();
    const labels = { tests: 'tests', test: 'tests', pass: 'pass', passed: 'pass', fail: 'fail', failed: 'fail', skipped: 'skipped', skip: 'skipped', todo: 'todo' };
    const field = labels[key];
    const names = { tests: '测试总数', pass: '通过', fail: '失败', skipped: '跳过', todo: '待办' };
    check(names[field], Number(value), observedTestCount(receipt, field));
    return ' ';
  });
  consume(/\b(\d+)\s+(tests?|passed|failed|skipped|todo)\b/giu, (full, value, label) => {
    const key = label.toLowerCase();
    const labels = { tests: 'tests', test: 'tests', passed: 'pass', failed: 'fail', skipped: 'skipped', todo: 'todo' };
    const field = labels[key];
    const names = { tests: '测试总数', pass: '通过', fail: '失败', skipped: '跳过', todo: '待办' };
    check(names[field], Number(value), observedTestCount(receipt, field));
    return ' ';
  });
  consume(/(?:全部|所有|all|every)\s*(\d+)\s*(?:项|个|条)?\s*(?:测试|检查|用例|tests?)\s*(?:全部\s*)?(通过|失败|跳过|全过|全通过|passed|failed|skipped)/giu,
    (full, value, label) => {
      const key = { 通过: 'pass', 失败: 'fail', 跳过: 'skipped', 全过: 'pass', 全通过: 'pass', passed: 'pass', failed: 'fail', skipped: 'skipped' }[label.toLowerCase()];
      const names = { pass: '通过', fail: '失败', skipped: '跳过' };
      check(names[key], Number(value), observedTestCount(receipt, key));
      check('测试总数', Number(value), observedTestCount(receipt, 'tests'));
      return ' ';
    });
  consume(/(\d+)\s*(?:项|个|条)?\s*(?:测试|检查|用例)\s*(?:全部\s*)?(通过|失败|跳过|全过|全通过)/gu, (full, value, label) => {
    const key = { 通过: 'pass', 失败: 'fail', 跳过: 'skipped', 全过: 'pass', 全通过: 'pass' }[label];
    const names = { pass: '通过', fail: '失败', skipped: '跳过' };
    check(names[key], Number(value), observedTestCount(receipt, key));
    return ' ';
  });
  consume(/(\d+)\s*(?:项|个|条)?\s*(?:(?:测试|检查|用例)\s*)?(通过|失败|跳过|全过|全通过)/gu, (full, value, label) => {
    const key = { 通过: 'pass', 失败: 'fail', 跳过: 'skipped', 全过: 'pass', 全通过: 'pass' }[label];
    const names = { pass: '通过', fail: '失败', skipped: '跳过' };
    check(names[key], Number(value), observedTestCount(receipt, key));
    return ' ';
  });
  consume(/(通过|失败|跳过)\s*(?:为|是|[:：=])?\s*(\d+)/gu, (full, label, value) => {
    const key = { 通过: 'pass', 失败: 'fail', 跳过: 'skipped' }[label];
    const names = { pass: '通过', fail: '失败', skipped: '跳过' };
    check(names[key], Number(value), observedTestCount(receipt, key));
    return ' ';
  });
  return consumed ? { remaining } : undefined;
}

function checkProcessField(part, receipt, check) {
  if (/^(?:无报错|无错误)$/u.test(part)) {
    check('退出码', 0, receipt.exitCode ?? undefined);
    const hasError = receipt.stderrEmpty === undefined
      ? undefined
      : receipt.stderrEmpty === false && receipt.stderrTextDigest === emptyOutputDigest
        ? true
        : typeof receipt.stderrContainsError === 'boolean'
          ? receipt.stderrContainsError
          : receipt.stderrEmpty === true
            ? false
            : undefined;
    check('标准错误无错误', false, hasError);
    check('进程中止', false, receipt.aborted);
    check('进程超时', false, receipt.timedOut);
    if (receipt.signal) check('终止信号', '无', receipt.signal);
    return true;
  }
  if (/^(?:无|未)(?:超时|中止)$/u.test(part)) {
    const timeout = part.endsWith('超时');
    check(timeout ? '进程超时' : '进程中止', false, timeout ? receipt.timedOut : receipt.aborted);
    return true;
  }
  // Reports often place the working-directory phrase immediately before the
  // exit-code clause, for example "在 cwd `.` 下退出码 0".  The command
  // receipt already provides the cwd, so consume this literal phrase before
  // handing the remainder to semantic verification.
  const inlineCwd = /^(?:在\s*)?cwd\s*`([^`]*)`\s*(?:下|中)?\s*[：:]?\s*$/iu.exec(part);
  if (inlineCwd) {
    check('工作目录', normalizeReportedCwd(inlineCwd[1]), receipt.cwd === '' ? '.' : receipt.cwd);
    return true;
  }
  const match = processField.exec(part);
  if (!match) return false;
  const field = processLabels.get(match[1].toLowerCase());
  const raw = match[2].trim();
  const wrapped = /^(?:`([^`]*)`|"([^"]*)"|“([^”]*)”)$/u.exec(raw);
  // A backticked path following 输出 denotes a delivered file in existing summaries.
  if (match[1] === '输出' && raw.startsWith('`')) return false;
  const value = wrapped ? wrapped.slice(1).find(text => text !== undefined) : raw;
  if (field === 'exit' && /^-?\d+$/u.test(value)) check('退出码', Number(value), receipt.exitCode ?? undefined);
  else if (field === 'command' && wrapped) {
    const comparable = (receipt.invocationKey && typeof receipt.cwd === 'string') || (receipt.command && Array.isArray(receipt.args) && !receipt.args.includes('[已隐藏]'));
    check('命令匹配', true, comparable ? matchesInvocation(receipt, value) : undefined);
  } else if (field === 'cwd' && wrapped) check('工作目录', normalizeReportedCwd(value), receipt.cwd === '' ? '.' : receipt.cwd);
  else if (field === 'stderr' && ((!wrapped && value === '空') || (wrapped && value === ''))) check('标准错误为空', true, receipt.stderrEmpty);
  else if ((field === 'stdout' || field === 'stderr') && wrapped) {
    check(field === 'stdout' ? '标准输出摘要' : '标准错误摘要', outputTextDigest(value), field === 'stdout' ? receipt.stdoutTextDigest : receipt.stderrTextDigest);
  } else if ((field === 'timedOut' || field === 'aborted') && /^(?:true|false|是|否)$/iu.test(value)) {
    check(field === 'timedOut' ? '进程超时' : '进程中止', /^(?:true|是)$/iu.test(value), receipt[field]);
  } else return false;
  return true;
}

// A receipt can settle a complete, literal statement. Free-form assertions,
// qualifiers and ambiguous invocations stay with the semantic verifier.
function literalReceiptCheck(claim, evidence, completedSteps, history) {
  if (evidence.length !== 1 || claim.possiblyTruncated) return undefined;
  const receipt = evidence[0];
  const fields = [];
  const citedFiles = new Set();
  let text = normalizedStatement(claim.statement)
    .replace(/^(?:生成|构建|测试|核验|产物|验证)\s*[:：]\s*/u, '')
    .replace(/[.:：]$/u, '');
  const stepLabel = passStepHeader.exec(text);
  if (stepLabel) {
    if (stepLabel[1] !== receipt.stepId || !completedSteps.includes(stepLabel[1])) return undefined;
    text = text.slice(stepLabel[0].length);
  }
  // Keep quoted paths and output intact. Commas inside grouped byte counts are numeric punctuation.
  text = text.replace(/\b\d{1,3}(?:,\d{3})+(?=\s*(?:字节|bytes?))/giu, number => number.replaceAll(',', ''));
  if ((text.match(/`/gu)?.length ?? 0) % 2 || (text.match(/"/gu)?.length ?? 0) % 2
    || (text.match(/“/gu)?.length ?? 0) !== (text.match(/”/gu)?.length ?? 0)) return undefined;
  const parts = (text.match(/(?:`[^`]*`|"[^"\n]*"|“[^”\n]*”|[^,，、()（）`"“])+/gu) ?? []).flatMap(
    part => part.trim().startsWith('`') || part.includes('"') || part.includes('“') ? [part] : part.split(/\s+\/\s+/u)).map(part => part.trim()).filter(Boolean);
  const remaining = [];
  // Bind file properties to a single, explicitly named artifact. A sibling
  // file in the same build can have different bytes or a different digest.
  const files = claimArtifacts(claim, receipt);
  const file = files.length === 1 && (claim.paths.length === 1 || genericPresentation.test(claim.statement)) ? files[0] : undefined;
  const counts = receipt.testCounts;
  const check = (label, claimed, observed) => fields.push({ label, claimed, observed });
  const checkFile = (label, claimed, observed) => {
    if (file) citedFiles.add(file.id);
    check(label, claimed, observed);
  };
  for (const original of parts) {
    let part = original.replace(/^(?:PPTX|ZIP)\s*结构检查(?:显示|结果为)\s*(?=\d)/iu, '');
    if (claim.kind.startsWith('TEST')) {
      if (incidentalTestNarrative(part)) continue;
      const embedded = consumeEmbeddedTestFields(part, receipt, check);
      if (embedded) {
        part = embedded.remaining.trim();
        if (!part || incidentalTestNarrative(part)) continue;
      }
    }
    let match;
    if (checkProcessField(part, receipt, check)) continue;
    if ((match = /^(?:大小\s*)?(\d+)\s*(?:字节|bytes?)$/iu.exec(part))) {
      if (claim.kind.startsWith('TEST')) continue;
      checkFile('字节数', Number(match[1]), file?.sizeBytes);
    } else if ((match = /^(\d+)\s*(?:页(?:幻灯片)?|张幻灯片|slides?)$/iu.exec(part))) {
      checkFile('幻灯片页数', Number(match[1]), file?.pptx?.slideCount);
    } else if ((match = /^(\d+)\s*(?:个\s*)?(?:zip\s*)?(?:条目|entries)$/iu.exec(part))) {
      checkFile('归档条目数', Number(match[1]), file?.pptx?.entryCount);
    } else if ((match = /^(?:(?:文件|内容)?摘要\s*)?sha-?256\s*[:=：]?\s*`?(?:sha256:)?([a-f\d]{64})`?$/iu.exec(part))) {
      if (claim.kind.startsWith('TEST')) continue;
      checkFile('SHA-256', `sha256:${match[1].toLowerCase()}`, file?.sha256);
    } else if ((match = /^(?:(?:全部|所有|all|every)\s*)?(\d+)\s*(?:项|个|条)?\s*(?:测试|检查|用例|tests?)?\s*(全部|均)?\s*(通过|失败|跳过|全过|全通过|passed|failed|skipped)$/iu.exec(part))) {
      const label = match[3].toLowerCase();
      const key = { 通过: 'pass', 失败: 'fail', 跳过: 'skipped', 全过: 'pass', 全通过: 'pass', passed: 'pass', failed: 'fail', skipped: 'skipped' }[label];
      check(label, Number(match[1]), counts?.[key]);
      if (match[2]) check('测试总数', Number(match[1]), counts?.tests);
    } else if ((match = /^(\d+)\s*(?:项|个|条)?\s*(?:测试|检查|用例|tests?)$/iu.exec(part))) {
      check('测试总数', Number(match[1]), counts?.tests);
    } else if ((match = /^(?:(在工作区根目录)\s*)?(?:运行|执行)?\s*`([^`]+)`$/u.exec(part))
      && matchesInvocation(receipt, match[2])) {
      if (match[1]) check('工作目录', '.', receipt.cwd === '' ? '.' : receipt.cwd);
      check('命令', match[2], match[2]);
    } else if (/^lease-[a-f\d-]{8,64}$/iu.test(part)) {
      const actual = receipt.lease;
      check('租约', part, actual && (actual === part || actual.startsWith(part + '-') ? part : actual));
    } else if ((match = /^(?:耗时|duration)\s*[:：]?\s*(\d+)\s*(?:ms|毫秒)$/iu.exec(part))) {
      check('进程耗时（毫秒）', Number(match[1]), receipt.durationMs);
    } else if ((match = /^(?:耗时|duration)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(?:s|sec|秒)$/iu.exec(part))) {
      check('进程耗时（秒）', Number(match[1]).toFixed(1), Number.isFinite(receipt.durationMs) ? (receipt.durationMs / 1000).toFixed(1) : undefined);
    } else if (/^增量复用已编译\s*exe(?:\s*(?:仅同步\s*runtime|仅重新打包(?:安装包)?|仅打包安装包))?$/iu.test(part)) {
      const reusedExe = (receipt.artifacts ?? []).find(a => !a.installer && !a.staged && /\.exe$/iu.test(a.path));
      if (reusedExe) citedFiles.add(reusedExe.id);
      check('增量复用产物', 'REUSED', reusedExe?.disposition);
    } else if (part === '一次成功' && receipt.invocationKey && receipt.stepAttempt === 1) {
      check('调用次数', 1, history.filter(r => r.stepId === receipt.stepId && r.invocationKey === receipt.invocationKey).length);
      check('进程结果', 'SUCCEEDED', executionStatus(receipt));
    } else if (genericPresentationClause.test(part)) {
      if (file) citedFiles.add(file.id);
      check('PPTX 生成记录', 'GENERATED', file?.disposition === 'OBSERVED' ? undefined : file?.disposition);
    } else if (/^构建命令成功退出$/u.test(part)) {
      check('进程结果', 'SUCCEEDED', executionStatus(receipt));
    } else if (file) {
      const target = /^(?:(?:产物为|文件为|已输出|输出|已生成|生成|已重新生成|重新生成)\s*)?`?([^`]+?)`?$/u.exec(part);
      if (!target || !matchesPath(file, target[1].trim())) { remaining.push(original); continue; }
      checkFile('产物路径', file.path, file.path);
      if (/^(?:已)?(?:重新)?生成/u.test(part) || /^生成[:：]/u.test(claim.statement)) {
        // Older builders report a fresh observed path without explicitly
        // declaring its disposition. Preserve semantic review of that evidence.
        if (file.disposition === 'OBSERVED' && !/重新生成/u.test(part)) return undefined;
        checkFile('生成方式', 'GENERATED', file.disposition === 'OBSERVED' ? undefined : file.disposition);
      }
    } else remaining.push(part || original);
  }
  if (!fields.length) return undefined;
  const mismatch = fields.find(field => field.observed !== undefined && field.claimed !== field.observed);
  const missing = [...new Set(fields.filter(field => field.observed === undefined).map(field => field.label))];
  const reportRemaining = claim.kind.startsWith('TEST')
    && !mismatch && !missing.length && fields.length
    ? remaining.filter(part => !testReportNarrative(part)) : remaining;
  const refs = [...citation(receipt), ...citedFiles];
  if (mismatch) return { id: claim.id, status: 'FAIL', code: 'BUILD_TEST_CONCLUSION_CONFLICT',
    message: `${mismatch.label}实际记录为 ${mismatch.observed}（${claim.statement}）`, evidence: refs };
  if (missing.length) return { id: claim.id, status: 'UNKNOWN', code: 'BUILD_TEST_CLAIM_EVIDENCE_MISSING',
    message: `缺少${missing.join('、')}的执行证据（${claim.statement}）`, evidence: refs };
  return { id: claim.id, status: 'PASS', message: reportRemaining.length ? `已核对${fields.map(f => f.label).join('、')}` : `已通过执行记录核对（${claim.statement}）`, evidence: refs,
    ...(reportRemaining.length ? { remaining: reportRemaining } : {}) };
}

function exactClaimConflict(claim, evidence) {
  if (evidence.length !== 1) return undefined;
  const receipt = evidence[0];
  const statement = normalizedStatement(claim.statement);
  const exit = /(?:退出码\s*(?:为|是|[:：=])?|\bexit(?:ed)?\s+(?:with\s+)?code\s*[:=]?)\s*(-?\d+)/iu.exec(statement);
  if (exit && Number.isInteger(receipt.exitCode) && Number(exit[1]) !== receipt.exitCode) {
    return { detail: `记录中的退出码为 ${receipt.exitCode}`, receipt };
  }
  if (claim.kind === 'TEST_RESULT' && receipt.testCounts) {
    const labels = { 通过: 'pass', 失败: 'fail', 跳过: 'skipped', 全过: 'pass', 全通过: 'pass', passed: 'pass', failed: 'fail', skipped: 'skipped' };
    for (const match of statement.matchAll(/(\d+)\s*(?:项|个|条)?\s*(?:测试|用例|tests?\b)?\s*(?:全部\s*)?(通过|失败|跳过|全过|全通过|passed\b|failed\b|skipped\b)/giu)) {
      const prefix = statement.slice(Math.max(0, match.index - 12), match.index);
      if (/(?:exit|退出码)[^，,；;（）()]{0,8}$/iu.test(prefix)) continue;
      const [, value, label] = match;
      const actual = receipt.testCounts[labels[label.toLowerCase()]];
      if (Number.isInteger(actual) && Number(value) !== actual) return { detail: `对应测试计数为 ${actual}`, receipt };
    }
  }
  if (claim.kind === 'ARTIFACT' && /新生成|重新生成|\bnewly (?:generated|produced|created)\b/iu.test(statement)
    && receipt.artifacts.every(artifact => artifact.disposition === 'REUSED')) {
    return { detail: '本次构建记录确认复用了已有产物', receipt };
  }
  return undefined;
}

const pureBuildOutcome = /^(?:(?:(?:本次|本轮|当前|最终|重新|再次|完整|本地)\s*)?(?:(?:(?:windows|macos|linux|desktop|桌面端?|前端|后端|rust|tauri|release|debug|裸|应用|程序|项目|客户端)\s*)*(?:exe|msi|apk|hap|dmg|zip|tar\.gz|tgz|deb|rpm|pkg|appimage|pptx|安装包|产物|可执行文件|项目|应用|程序|桌面端?)\s*)?(?:构建|编译|打包)\s*(?:已|已经|均已|全部)?\s*(?:完成|成功|通过)|(?:the\s+)?(?:(?:desktop|windows|macos|linux|release|debug|exe|app|project)\s+)*(?:build|compilation|bundle|packaging)\s+(?:has\s+)?(?:succeeded|completed|passed|finished))$/iu;
const retryBuildOutcome = /^(?:最初|首次|第一次|初次|先前|之前|此前|前一轮|上一次)(?:执行|运行)?(?:构建|编译|打包|命令)?[^，,；;]{0,60}(?:失败|报错|出错|退出码\s*(?:为|是|[:：=])?\s*[1-9]\d*)[^，,；;]{0,60}[，,；;]\s*(?:(?:经|在)?(?:修复|修正|修改|解决|调整|补全|更正)[^，,；;]{0,20}后|随后|之后|接着)?\s*(?:重跑|重新执行|重新运行|重新构建|重新编译|重试|再次执行|再次运行|再次构建|再次编译)\s*(?:`([^`]+)`\s*)?(?:[，,]\s*)?(?:(?:退出码\s*(?:为|是|[:：=])?\s*(-?\d+))|(?:exit(?:ed)?(?:\s+with)?\s+code\s*[:=]?\s*(-?\d+))|(?:(?:构建|编译|打包)?(?:已)?(?:成功|通过|完成)))$/iu;

const honestBuildFailure = /(?:未|没有|未能)(?:生成|产出|打包)|(?:以\s*)?退出码\s*(?:为|是|[:：=])?\s*[1-9]\d*\s*失败|(?:构建|编译|打包)[^，,。；;]{0,40}失败|\b(?:build|compilation|bundle)\s+failed\b/iu;
const claimsPositiveBuildSuccess = /(?:构建|编译|打包)\s*(?:已|已经|均已|全部)?\s*(?:完成|成功|通过)|退出码\s*(?:为|是|[:：=])?\s*0\b|\bexit(?:ed)?(?:\s+with)?\s+code\s*[:=]?\s*0\b|\b(?:succeeded|passed)\b/iu;

function deterministicBuildClaimCheck(claim, evidence) {
  if (claim.kind !== 'BUILD' || claim.possiblyTruncated || claim.remainingFields?.length || !evidence.length) return undefined;
  const text = normalizedStatement(claim.statement).trim().replace(/[。！!.]+$/u, '');
  if (pureBuildOutcome.test(text)) {
    const ext = /(?:^|\b)(exe|msi|apk|hap|dmg|zip|tar\.gz|tgz|deb|rpm|pkg|appimage|pptx)\b/iu.exec(text)?.[1]?.toLowerCase();
    const needsInstaller = installerClaim.test(text);
    const refs = [...new Set(evidence.flatMap(r => [...citation(r), ...(r.artifacts ?? []).map(f => f.id)]))];
    if (evidence.every(r => executionStatus(r) === 'SUCCEEDED')) {
      if (ext && !evidence.some(r => (r.artifacts ?? []).some(f => f.path.toLowerCase().endsWith(`.${ext}`)))) return undefined;
      if (needsInstaller && !evidence.some(r => (r.artifacts ?? []).some(f => f.installer))) return undefined;
      return { status: 'PASS', message: `已通过执行记录核对（${claim.statement}）`, evidence: refs };
    }
    if (evidence.every(r => executionStatus(r) === 'FAILED')) {
      return { status: 'FAIL', code: 'BUILD_TEST_CONCLUSION_CONFLICT', message: `构建执行失败（${claim.statement}）`, evidence: refs };
    }
    return undefined;
  }
  const retry = retryBuildOutcome.exec(text);
  if (retry) {
    const cmd = retry[1];
    const claimedExit = retry[2] ?? retry[3];
    const matching = cmd ? evidence.filter(r => matchesInvocation(r, cmd)) : evidence;
    if (matching.length < 2) return undefined;
    const earlierFailed = matching.slice(0, -1).find(r => executionStatus(r) === 'FAILED');
    if (!earlierFailed) return undefined;
    const latest = matching.at(-1);
    const refs = [...new Set([earlierFailed, latest].flatMap(r => [...citation(r), ...(r.artifacts ?? []).map(f => f.id)]))];
    if (claimedExit !== undefined) {
      const expected = Number(claimedExit);
      if (latest.exitCode === expected) {
        return { status: 'PASS', message: `已通过执行记录核对（${claim.statement}）`, evidence: refs };
      }
      if (Number.isInteger(latest.exitCode)) {
        return { status: 'FAIL', code: 'BUILD_TEST_CONCLUSION_CONFLICT', message: `最新构建退出码实际记录为 ${latest.exitCode}（${claim.statement}）`, evidence: refs };
      }
      return undefined;
    }
    if (executionStatus(latest) === 'SUCCEEDED') {
      return { status: 'PASS', message: `已通过执行记录核对（${claim.statement}）`, evidence: refs };
    }
    if (executionStatus(latest) === 'FAILED') {
      return { status: 'FAIL', code: 'BUILD_TEST_CONCLUSION_CONFLICT', message: `最新构建执行失败（${claim.statement}）`, evidence: refs };
    }
  }
  if (honestBuildFailure.test(text) && !claimsPositiveBuildSuccess.test(text)
    && evidence.every(r => executionStatus(r) === 'FAILED')) {
    const exitMatch = /(?:退出码\s*(?:为|是|[:：=])?|\bexit(?:ed)?\s+(?:with\s+)?code\s*[:=]?)\s*(-?\d+)/iu.exec(text);
    if (!exitMatch || evidence.some(r => r.exitCode === Number(exitMatch[1]))) {
      const refs = [...new Set(evidence.flatMap(r => citation(r)))];
      return { status: 'PASS', message: `已通过执行记录核对（${claim.statement}）`, evidence: refs };
    }
  }
  return undefined;
}

const pureArtifactPathDeclaration = /^(?:可执行文件|安装包|可直接运行目录产物|构建产物|产物(?:路径)?)\s*[:：]\s*`?([^`]+?)`?$/iu;

function deterministicArtifactClaimCheck(claim, evidence) {
  if (claim.kind !== 'ARTIFACT' || claim.possiblyTruncated || claim.remainingFields?.length
    || claim.paths.length !== 1 || !evidence.length) return undefined;
  const text = normalizedStatement(claim.statement).trim().replace(/[。！!.]+$/u, '');
  const match = pureArtifactPathDeclaration.exec(text);
  if (!match) return undefined;
  const requiresInstaller = /^安装包/u.test(text);
  const matchedFiles = evidence.flatMap(receipt =>
    (receipt.artifacts ?? [])
      .filter(file => matchesPath(file, claim.paths[0]) && (!requiresInstaller || file.installer === true))
      .map(file => ({ receipt, file }))
  );
  if (!matchedFiles.length) return undefined;
  const refs = [...new Set(matchedFiles.flatMap(({ receipt, file }) => [...citation(receipt), file.id]))];
  return { status: 'PASS', message: `已通过执行记录核对（${claim.statement}）`, evidence: refs };
}

const verifiedDeliveryHeader = /^(?:✅\s*)?(?:目标达成\s*(?:[—–-]+|[:：])\s*)?`([^`]+\.pptx)`\s*已生成并验证\s*[:：]?$/iu;

export function prepareBuildTestVerification(text, receipts, { completedSteps = [], currentStepId, actions = [], verifiedFiles = [], previousGeneratedFiles = [], onClaim } = {}) {
  const commandKind = claim => claim.kind.startsWith('TEST') ? 'TEST' : 'BUILD';
  const receiptKinds = new Set(receipts.map(receipt => receipt.kind));
  // The task-level report checks for missing required commands. Step prose
  // only provides conclusions to compare with recorded invocations.
  const extracted = extractClaims(text).filter(claim => receiptKinds.has(commandKind(claim))
    || verifiedDeliveryHeader.test(normalizedStatement(claim.statement)));
  const checks = [];
  const claims = [];
  if (extracted.length > MAX_CLAIMS) {
    checks.push(missingCheck({ id: 'build-test-claim-limit', statement: `共 ${extracted.length} 条` },
      'BUILD_TEST_CLAIM_LIMIT', '构建和测试结论过多，请缩短单次报告'));
  }
  const chronological = [...receipts].sort((a, b) => a.endedAtMs - b.endedAtMs);
  for (const [index, entry] of extracted.slice(0, MAX_CLAIMS).entries()) {
    const claim = { ...entry, id: `build-test-claim-${index + 1}` };
    onClaim?.(claim);
    const statement = normalizedStatement(claim.statement);
    const verifiedPath = verifiedDeliveryHeader.exec(statement)?.[1];
    if (verifiedPath) {
      const host = verifiedFiles.find(file => pathKey(file.path) === pathKey(verifiedPath) && /^sha256:[a-f\d]{64}$/iu.test(file.digest));
      const generated = host && (receipts.some(r => r.kind === 'BUILD' && r.exitCode === 0 && !r.aborted && !r.timedOut && r.artifacts?.some(
        f => f.disposition === 'GENERATED' && pathKey(f.path) === pathKey(host.path) && f.sha256 === host.digest))
        || previousGeneratedFiles.some(f => pathKey(f.path) === pathKey(host.path) && f.digest === host.digest));
      checks.push(generated ? { id: claim.id, status: 'PASS', message: `已核对生成回执和当前文件（${verifiedPath}）`, evidence: [host.digest] }
        : missingCheck(claim, 'BUILD_TEST_CLAIM_EVIDENCE_MISSING', '缺少同一文件版本的生成与验收记录'));
      continue;
    }
    const header = /^`?([\w.-]+)`?\s*步骤已完成[，,]\s*证据如下\s*[:：]?$/u.exec(statement);
    if (header?.[1] === currentStepId && currentStepId && receipts.some(r => r.stepId === currentStepId && r.exitCode === 0
      && !r.aborted && !r.timedOut && r.artifacts?.some(f => f.disposition === 'GENERATED' && f.pptx?.slideCount && f.sha256))) continue;
    const write = /^生成脚本\s*[:：]\s*`([^`]+)`\s*[（(]\s*file\.write\s*成功[，,]\s*内容摘要\s*(sha256:[a-f\d]{64})\s*[）)]$/iu.exec(statement);
    if (write) {
      const action = actions.findLast(a => a.name === 'file.write' && a.state === 'SUCCEEDED' && a.invocationAttempted !== false
        && a.path && pathKey(a.path) === pathKey(write[1]) && a.contentDigest);
      if (action) {
        const matches = action.contentDigest === write[2];
        checks.push({ id: claim.id, status: matches ? 'PASS' : 'FAIL', message: `已核对脚本写入摘要（${claim.statement}）`,
          ...(!matches ? { code: 'BUILD_TEST_CONCLUSION_CONFLICT' } : {}), evidence: [action.contentDigest] });
        continue;
      }
    }
    const invoked = [...claim.statement.matchAll(/(?:执行|运行|重跑|重新执行|重新运行|重试|再次执行|再次运行|\b(?:ran|run|executed|reran|re-ran|re-executed))\s*`([^`]+)`/giu)].map(match => match[1]);
    const stepId = passStepHeader.exec(normalizedStatement(claim.statement))?.[1];
    const acceptedStep = stepId && completedSteps.includes(stepId);
    const scoped = chronological.filter(receipt => receipt.kind === commandKind(claim)
      && (!acceptedStep || receipt.stepId === stepId) && invoked.every(command => matchesInvocation(receipt, command)));
    const namedCommand = /(?:^|[，,(（])\s*(?:执行命令|运行命令|命令|command)\s*[:：=]\s*`([^`]+)`/iu.exec(normalizedStatement(claim.statement))?.[1];
    const selected = namedCommand ? scoped.filter(receipt => matchesInvocation(receipt, namedCommand)) : [];
    const allCandidates = selected.length ? selected : scoped;
    // A current build result refers to the final attempt of each distinct
    // invocation. Claims about previous attempts still need their history.
    const historical = /最初|第一次|首次|先前|之前|此前|历次|历史|每次|从未|从没|所有尝试|第\s*[\d一二三四五六七八九十]+\s*次|\b(?:first|initial(?:ly)?|earlier|previous(?:ly)?|history|every|always|never|all attempts)\b/iu;
    const candidates = !historical.test(claim.statement)
      ? latestCommandReceipts(allCandidates) : allCandidates;
    const observed = candidates.filter(receipt => executionStatus(receipt) !== 'UNKNOWN');
    if (!observed.length) {
      checks.push(missingCheck(claim, 'PROCESS_EXIT_RECORD_MISSING', '缺少命令的退出码或终止状态记录'));
      continue;
    }
    let evidence = observed;
    if (claim.kind === 'TEST_RESULT') {
      evidence = observed.filter(receipt => receipt.testCounts);
      if (!evidence.length) {
        checks.push(missingCheck(claim, 'TEST_RESULT_RECORD_MISSING', '缺少测试框架的结果汇总记录'));
        continue;
      }
    }
    if (claim.kind === 'ARTIFACT') {
      evidence = observed.flatMap(receipt => {
        if (!claim.paths.every(path => receipt.artifacts.some(file => matchesPath(file, path)))) return [];
        const artifacts = claimArtifacts(claim, receipt);
        return artifacts.length ? [{ ...receipt, artifacts }] : [];
      });
      if (!evidence.length) {
        checks.push(missingCheck(claim, 'BUILD_ARTIFACT_RECORD_MISSING', '缺少与本次构建关联的产物记录'));
        continue;
      }
    }
    const literal = literalReceiptCheck(claim, evidence, completedSteps, chronological);
    if (literal) {
      const { remaining, ...check } = literal;
      if (!remaining?.length) { checks.push(check); continue; }
      claim.verifiedFields = check.message;
      claim.remainingFields = remaining;
      // The complete assertion remains open until its remaining qualifiers are reviewed.
    }
    const conflict = exactClaimConflict(claim, evidence);
    if (conflict) {
      checks.push({ id: claim.id, status: 'FAIL', code: 'BUILD_TEST_CONCLUSION_CONFLICT',
        message: `${conflict.detail}（${claim.statement}）`, evidence: citation(conflict.receipt) });
      continue;
    }
    const deterministicCheck = deterministicBuildClaimCheck(claim, evidence)
      ?? deterministicArtifactClaimCheck(claim, evidence);
    claims.push({ ...claim, ...(deterministicCheck ? { deterministicCheck } : {}), evidence: evidence.slice(-8).map(({ artifacts, ...receipt }) => {
      const citedFiles = claimArtifacts(claim, { artifacts });
      return { ...receipt, artifacts: citedFiles.map(({ absolutePath, ...file }) => file) };
    }) });
  }
  return { claims, checks };
}
