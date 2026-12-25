import { spawn } from 'node:child_process';
import { rename, unlink, writeFile, readFile } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { ExecutorPort } from './executor-port.mjs';
import {
  ACTIONS,
  RuntimeSafetyMonitor,
  SAFETY_ERROR_CODES,
  SafetyError,
  boundOutput,
  createHeadTailBuffer,
  digest,
  nodeSpawnCommand
} from './runtime-safety-monitor.mjs';
import { resolveWindowsProcessCommand } from './platform/windows-command.mjs';
import { PROXY_ENV_KEYS, isSafeProxyValue, resolveWindowsSystemProxyEnv } from './platform/windows-proxy.mjs';
import { spawnErrorReason } from './platform/process-error.mjs';
import { createOutputLineForwarder } from './platform/build-stage-progress.mjs';
import { DEFAULT_PROCESS_TIMEOUT_MS, MAX_PROCESS_TIMEOUT_MS } from './process-limits.mjs';

const MAX_TIMEOUT_MS = MAX_PROCESS_TIMEOUT_MS;
const MAX_INPUT_BYTES = 64 * 1024;
const EXIT_CLOSE_GRACE_MS = 250;
const SECRET_ENV = /(?:key|token|secret|password|credential|private|authorization)/i;
const INHERITED_ENV_KEYS = Object.freeze([
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR',
  'TEMP', 'TMP', 'ComSpec', 'USERPROFILE', 'HOME',
  'APPDATA', 'LOCALAPPDATA', 'XDG_CACHE_HOME',
  'ProgramFiles', 'ProgramFiles(x86)',
  'DEVECO_HOME', 'DEVECO_PATH', 'DEVECO_CLI_STUDIO_PATH',
  'DEVECO_CLI_CLT_PATH', 'DEVECO_SDK_HOME', 'DEVECO_CLI_SKIP_VERSION_CHECK',
  'OHOS_SDK_HOME', 'OHPM_HOME', 'HVIGOR_USER_HOME', 'JAVA_HOME',
  'PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432',
  'NO_PROXY', 'no_proxy'
]);
export const SELF_TERMINATION_ERROR = 'SELF_TERMINATION_TARGET_INVALID';

const fail = (code, message = '') => { throw new SafetyError(code, message); };

const hasDeclaredProxyEnv = (env) => Boolean(
  env && typeof env === 'object' && PROXY_ENV_KEYS.some((key) => typeof env[key] === 'string' && env[key].trim().length > 0)
);

const safeEnvironment = (provided, systemProxyEnv = undefined) => {
  const inherited = {};
  // Keep only process-discovery, architecture, non-credential proxy, and
  // temporary-directory variables. API keys and arbitrary user configuration
  // are never inherited.
  for (const key of INHERITED_ENV_KEYS) {
    if (typeof process.env[key] === 'string') inherited[key] = process.env[key];
  }
  for (const key of PROXY_ENV_KEYS) {
    if (isSafeProxyValue(process.env[key])) inherited[key] = process.env[key].trim();
  }
  if (provided === undefined) {
    if (systemProxyEnv && !hasDeclaredProxyEnv(process.env)) {
      for (const key of PROXY_ENV_KEYS) {
        if (isSafeProxyValue(systemProxyEnv[key])) inherited[key] = systemProxyEnv[key].trim();
      }
      if (!inherited.NO_PROXY && !inherited.no_proxy) {
        if (typeof systemProxyEnv.NO_PROXY === 'string' && systemProxyEnv.NO_PROXY.trim()) inherited.NO_PROXY = systemProxyEnv.NO_PROXY.trim();
        if (typeof systemProxyEnv.no_proxy === 'string' && systemProxyEnv.no_proxy.trim()) inherited.no_proxy = systemProxyEnv.no_proxy.trim();
      }
    }
    return inherited;
  }
  if (!provided || typeof provided !== 'object' || Array.isArray(provided) || Object.keys(provided).length > 32) {
    fail(SAFETY_ERROR_CODES.COMMAND_INVALID, 'env');
  }
  if (systemProxyEnv && !hasDeclaredProxyEnv(process.env) && !hasDeclaredProxyEnv(provided)) {
    for (const key of PROXY_ENV_KEYS) {
      if (isSafeProxyValue(systemProxyEnv[key])) inherited[key] = systemProxyEnv[key].trim();
    }
    if (!inherited.NO_PROXY && !inherited.no_proxy) {
      if (typeof systemProxyEnv.NO_PROXY === 'string' && systemProxyEnv.NO_PROXY.trim()) inherited.NO_PROXY = systemProxyEnv.NO_PROXY.trim();
      if (typeof systemProxyEnv.no_proxy === 'string' && systemProxyEnv.no_proxy.trim()) inherited.no_proxy = systemProxyEnv.no_proxy.trim();
    }
  }
  for (const [key, value] of Object.entries(provided)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || SECRET_ENV.test(key) || typeof value !== 'string' || value.length > 4096 || value.includes('\0')) {
      fail(SAFETY_ERROR_CODES.COMMAND_INVALID, 'env');
    }
    inherited[key] = value;
  }
  return inherited;
};

const boundedLimit = (value, maximum, fallback, fieldName = 'limit') => {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    fail(SAFETY_ERROR_CODES.COMMAND_INVALID,
      `${fieldName} must be an integer between 1 and ${maximum}; received ${JSON.stringify(value)}`);
  }
  return value;
};

const normalizedExecutableName = (value) => String(value ?? '').toLowerCase().replace(/\.(?:exe|cmd)$/u, '');

/**
 * Recognize only the narrow taskkill form that names this runtime's PID or,
 * on the Windows desktop host, its parent DDA process PID.
 * The executor never forwards taskkill to the child-process boundary. That
 * prevents a model-supplied PID from killing another process even when a lease
 * happens to include taskkill.
 */
export const parseSelfTerminationRequest = ({ commandName, args, pid = process.pid, ownedPids } = {}) => {
  const validOwnedPids = (Array.isArray(ownedPids) ? ownedPids : [pid])
    .filter(value => Number.isInteger(value) && value > 0);
  if (normalizedExecutableName(commandName) !== 'taskkill' || !validOwnedPids.length) return undefined;
  if (!Array.isArray(args) || (args.length !== 2 && args.length !== 3)) return undefined;
  if (String(args[0]).toLowerCase() !== '/pid' || !/^\d+$/u.test(String(args[1]))) return undefined;
  const targetPid = Number(args[1]);
  if (!validOwnedPids.includes(targetPid)) return undefined;
  if (args.length === 3 && String(args[2]).toLowerCase() !== '/f') return undefined;
  return { pid: targetPid, force: args.length === 3 };
};

const runCleanupProcess = (command, args) => new Promise((resolve) => {
  const child = spawn(command, args, {
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore']
  });
  let stdout = '';
  child.stdout?.on('data', (chunk) => { stdout += chunk; });
  child.once('error', () => resolve(stdout));
  child.once('close', () => resolve(stdout));
});

const killPid = async (pid) => {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return;
  await runCleanupProcess('taskkill', ['/PID', String(pid), '/F']);
};

const terminateProcessTree = async (rootPid) => {
  if (process.platform !== 'win32' || !Number.isInteger(rootPid) || rootPid <= 0) return;
  try {
    await runCleanupProcess('taskkill', ['/PID', String(rootPid), '/T', '/F']);
  } catch {
    await killPid(rootPid);
  }
};

const collectProcessOutput = ({ command, args, cwd, env, timeoutMs, input, signal, maxOutputBytes, maxOutputChars, onOutputLine }) => new Promise((resolve, reject) => {
  if (input !== undefined && (typeof input !== 'string' || Buffer.byteLength(input, 'utf8') > MAX_INPUT_BYTES)) {
    reject(new SafetyError(SAFETY_ERROR_CODES.COMMAND_INVALID, 'input'));
    return;
  }
  if (signal?.aborted) {
    reject(new SafetyError('EXECUTOR_ABORTED'));
    return;
  }
  if (signal !== undefined && (typeof signal !== 'object' || typeof signal.addEventListener !== 'function' || typeof signal.removeEventListener !== 'function')) {
    reject(new SafetyError(SAFETY_ERROR_CODES.COMMAND_INVALID, 'signal'));
    return;
  }
  const startedAt = performance.now();
  let child;
  try {
    child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (error) {
    reject(new SafetyError('EXECUTOR_SPAWN_FAILED', spawnErrorReason(error)));
    return;
  }
  const rawLimit = Math.max(maxOutputBytes * 4, 256 * 1024);
  const stdoutStream = createHeadTailBuffer(rawLimit);
  const stderrStream = createHeadTailBuffer(rawLimit);
  let truncated = false;
  let timedOut = false;
  let aborted = false;
  let exited = false;
  let settled = false;
  let exitCodeResult = null;
  let exitSignalResult = null;
  let exitCloseTimer = null;
  let cleanupPromise;
  const startProcessTreeCleanup = () => {
    cleanupPromise ??= terminateProcessTree(child.pid);
    return cleanupPromise;
  };
  const stdoutForwarder = createOutputLineForwarder(onOutputLine ? (line) => onOutputLine({ stream: 'stdout', line }) : undefined);
  const stderrForwarder = createOutputLineForwarder(onOutputLine ? (line) => onOutputLine({ stream: 'stderr', line }) : undefined);
  const settle = async (exitCode, terminationSignal) => {
    if (settled) return;
    settled = true;
    stdoutForwarder.flush();
    stderrForwarder.flush();
    clearTimeout(timer);
    if (exitCloseTimer) clearTimeout(exitCloseTimer);
    if (cleanupPromise) await cleanupPromise.catch(() => {});
    signal?.removeEventListener('abort', onAbort);
    const stdoutBound = boundOutput(stdoutStream.toString(), { maxOutputBytes, maxOutputChars, strategy: 'head-tail' });
    const stderrBound = boundOutput(stderrStream.toString(), { maxOutputBytes, maxOutputChars, strategy: 'head-tail' });
    resolve({
      ok: !timedOut && !aborted && exitCode === 0,
      exitCode: Number.isInteger(exitCode) ? exitCode : null,
      signal: terminationSignal ?? null,
      aborted,
      timedOut,
      truncated: truncated || stdoutStream.truncated || stderrStream.truncated || stdoutBound.truncated || stderrBound.truncated,
      stdout: stdoutBound.text,
      stderr: stderrBound.text,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt))
    });
  };
  const timer = setTimeout(() => {
    if (exited || settled) return;
    timedOut = true;
    truncated = true;
    void startProcessTreeCleanup();
  }, timeoutMs);
  const onAbort = () => {
    if (settled) return;
    aborted = true;
    truncated = true;
    void startProcessTreeCleanup();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  child.stdout.on('data', (chunk) => {
    stdoutStream.append(chunk);
    stdoutForwarder.push(chunk);
  });
  child.stderr.on('data', (chunk) => {
    stderrStream.append(chunk);
    stderrForwarder.push(chunk);
  });
  child.once('error', (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (exitCloseTimer) clearTimeout(exitCloseTimer);
    signal?.removeEventListener('abort', onAbort);
    reject(new SafetyError('EXECUTOR_SPAWN_FAILED', spawnErrorReason(error)));
  });
  child.once('exit', (exitCode, terminationSignal) => {
    exited = true;
    exitCodeResult = exitCode;
    exitSignalResult = terminationSignal;
    if (!timedOut && !aborted) clearTimeout(timer);
    if (settled) return;
    exitCloseTimer = setTimeout(() => {
      if (settled) return;
      // If a detached/background descendant kept an inherited stdio handle open
      // after the direct child already exited, terminate surviving descendants,
      // release our pipe ends, and settle with the direct child's real exit code.
      void startProcessTreeCleanup();
      child.stdout?.destroy();
      child.stderr?.destroy();
      child.stdin?.destroy();
      child.unref?.();
      void settle(exitCodeResult, exitSignalResult);
    }, EXIT_CLOSE_GRACE_MS);
    exitCloseTimer.unref?.();
  });
  child.once('close', (exitCode, terminationSignal) => {
    void settle(exitCode, terminationSignal);
  });
  if (input !== undefined) {
    child.stdin.end(input);
  } else {
    child.stdin.end();
  }
});

/**
 * Windows-oriented executor with a shell:false process boundary. It also
 * works on other hosts for tests, but never delegates a command to cmd.exe or
 * PowerShell implicitly.
 */
export class RestrictedWindowsExecutor extends ExecutorPort {
  #monitor;
  #onSelfTerminationRequested;
  #resolveSystemProxyEnv;
  #onOutputLine;

  constructor({ monitor, workspaceRoot, onSelfTerminationRequested, resolveSystemProxyEnv = resolveWindowsSystemProxyEnv, onOutputLine, ...options } = {}) {
    super();
    this.#monitor = monitor instanceof RuntimeSafetyMonitor
      ? monitor
      : new RuntimeSafetyMonitor({ workspaceRoot, ...options });
    this.#onSelfTerminationRequested = typeof onSelfTerminationRequested === 'function'
      ? onSelfTerminationRequested
      : undefined;
    this.#resolveSystemProxyEnv = typeof resolveSystemProxyEnv === 'function'
      ? resolveSystemProxyEnv
      : undefined;
    this.#onOutputLine = typeof onOutputLine === 'function' ? onOutputLine : undefined;
  }

  get monitor() { return this.#monitor; }

  async execute(action, request = {}, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) fail(SAFETY_ERROR_CODES.INVALID_OPTIONS);
    const authorization = await this.#monitor.authorize(action, request, options.lease, { signal: options.signal });
    if (authorization.action === ACTIONS.WRITE_FILE) return this.#write(authorization, request, options);
    return this.#process(authorization, request, options);
  }

  async #write(authorization, request, options = {}) {
    if (authorization.path.exists && authorization.path.metadata?.isDirectory()) fail(SAFETY_ERROR_CODES.PATH_INVALID, 'target is a directory');
    // Write beside the target and rename into place so readers never observe
    // a partially written file. A Windows rename can reject replacement of an
    // existing file; the bounded fallback keeps that platform behavior
    // functional while retaining the atomic path for new files.
    const temporaryPath = `${authorization.path.absolutePath}.hmcodex-${randomUUID()}.tmp`;
    const checkSource = async () => {
      const refreshed = await this.#monitor.canonicalPath(request.path, { forWrite: true });
      if (refreshed.absolutePath !== authorization.path.absolutePath) throw new SafetyError('EXECUTOR_WRITE_TARGET_CHANGED');
      if (request.expectedDigest !== undefined) {
        const expected = typeof request.expectedDigest === 'string'
          ? request.expectedDigest.toLowerCase().replace(/^(?!sha256:)/, 'sha256:') : request.expectedDigest;
        const actual = refreshed.exists ? `sha256:${createHash('sha256').update(await readFile(refreshed.absolutePath)).digest('hex')}` : null;
        if (actual !== expected) throw new SafetyError('WRITE_STALE_DIGEST');
      }
      return refreshed;
    };
    try {
      await checkSource();
      options.lease?.assertLiveBeforeEffect?.({ signal: options.signal });
      await writeFile(temporaryPath, request.content, { encoding: 'utf8', flag: 'wx' });
      try {
        await checkSource();
        options.lease?.assertLiveBeforeEffect?.({ signal: options.signal });
        await rename(temporaryPath, authorization.path.absolutePath);
      } catch (error) {
        if (!['EEXIST', 'EPERM', 'ENOTEMPTY'].includes(error?.code)) throw error;
        // Re-resolve before the non-atomic Windows replacement fallback so a
        // race cannot swap the target for a link after authorization.
        const refreshed = await checkSource();
        options.lease?.assertLiveBeforeEffect?.({ signal: options.signal });
        await writeFile(refreshed.absolutePath, request.content, { encoding: 'utf8', flag: 'w' });
      }
    } catch (error) {
      if (error instanceof SafetyError) throw error;
      throw new SafetyError('EXECUTOR_WRITE_FAILED');
    } finally {
      await unlink(temporaryPath).catch(() => {});
    }
    return {
      ok: true,
      action: ACTIONS.WRITE_FILE,
      path: authorization.path.path,
      bytesWritten: Buffer.byteLength(request.content, 'utf8'),
      contentDigest: digest(request.content),
      lease: authorization.lease?.id ?? null
    };
  }

  async #process(authorization, request, options = {}) {
    const limits = this.#monitor.limits;
    const timeoutMs = boundedLimit(request.timeoutMs, MAX_TIMEOUT_MS, DEFAULT_PROCESS_TIMEOUT_MS, 'timeoutMs');
    const maxOutputBytes = boundedLimit(request.maxOutputBytes, limits.maxOutputBytes, limits.maxOutputBytes, 'maxOutputBytes');
    const maxOutputChars = boundedLimit(request.maxOutputChars, limits.maxOutputChars, limits.maxOutputChars, 'maxOutputChars');
    // npm/npx resolve to the provisioned Node CLI only after authorization, so
    // the approved command name and lease scope stay anchored on the request.
    const resolved = await resolveWindowsProcessCommand({
      command: authorization.command.command,
      args: authorization.command.args
    });
    const selfTermination = parseSelfTerminationRequest({
      commandName: authorization.command.commandName,
      args: authorization.command.args,
      pid: process.pid,
      ownedPids: process.env.DDA_PLATFORM === 'windows-desktop'
        ? [process.pid, process.ppid]
        : [process.pid]
    });
    if (normalizedExecutableName(authorization.command.commandName) === 'taskkill') {
      if (!selfTermination) throw new SafetyError(SELF_TERMINATION_ERROR);
      if (!this.#onSelfTerminationRequested) throw new SafetyError('SELF_TERMINATION_HANDLER_MISSING');
      await this.#onSelfTerminationRequested({
        pid: selfTermination.pid,
        force: selfTermination.force,
        owner: selfTermination.pid === process.pid ? 'runtime' : 'desktop',
        action: authorization.action,
        command: authorization.command.command,
        args: [...authorization.command.args]
      });
      return {
        ok: true,
        exitCode: 0,
        signal: null,
        aborted: false,
        timedOut: false,
        truncated: false,
        stdout: '',
        stderr: '',
        durationMs: 0,
        action: authorization.action,
        commandDigest: digest(JSON.stringify({ command: authorization.command.commandName, args: authorization.command.args })),
        cwd: authorization.cwd.path || '.',
        timeoutMs,
        lease: authorization.lease?.id ?? null,
        selfTermination: { state: 'REQUESTED', pid: selfTermination.pid, force: selfTermination.force,
          owner: selfTermination.pid === process.pid ? 'runtime' : 'desktop' }
      };
    }
    const systemProxyEnv = (!hasDeclaredProxyEnv(process.env) && !hasDeclaredProxyEnv(request.env) && this.#resolveSystemProxyEnv)
      ? await this.#resolveSystemProxyEnv({ env: process.env }).catch(() => ({}))
      : undefined;
    const lineObserver = typeof options.onOutputLine === 'function'
      ? options.onOutputLine
      : this.#onOutputLine
        ? ({ stream, line }) => this.#onOutputLine({
            stream,
            line,
            action: authorization.action,
            command: authorization.command.commandName,
            args: authorization.command.args
          })
        : undefined;
    options.lease?.assertLiveBeforeEffect?.({ signal: options.signal });
    const result = await collectProcessOutput({
      command: nodeSpawnCommand(resolved.command),
      args: resolved.args,
      cwd: authorization.cwd.absolutePath,
      env: safeEnvironment(request.env, systemProxyEnv),
      timeoutMs,
      input: request.input,
      signal: options.signal,
      maxOutputBytes,
      maxOutputChars,
      onOutputLine: lineObserver
    });
    return {
      ...result,
      action: authorization.action,
      commandDigest: digest(JSON.stringify({ command: authorization.command.commandName, args: authorization.command.args })),
      cwd: authorization.cwd.path || '.',
      timeoutMs,
      lease: authorization.lease?.id ?? null
    };
  }
}

export const createRestrictedWindowsExecutor = (options) => new RestrictedWindowsExecutor(options);
