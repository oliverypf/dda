import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { rename, unlink, writeFile, readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { join } from 'node:path';
import { ExecutorPort } from '../executor-port.mjs';
import { RestrictedWindowsExecutor } from '../restricted-windows-executor.mjs';
import {
  ACTIONS,
  RuntimeSafetyMonitor,
  SAFETY_ERROR_CODES,
  SafetyError,
  boundOutput,
  createHeadTailBuffer,
  digest,
  nodeSpawnCommand
} from '../runtime-safety-monitor.mjs';
import { buildChildEnv } from './environment-policy.mjs';
import { isLinuxCliPlatform } from './paths.mjs';
import { spawnErrorReason } from './process-error.mjs';
import { createOutputLineForwarder } from './build-stage-progress.mjs';

import { DEFAULT_PROCESS_TIMEOUT_MS, MAX_PROCESS_TIMEOUT_MS } from '../process-limits.mjs';

const MAX_TIMEOUT_MS = MAX_PROCESS_TIMEOUT_MS;
const BLOCKED_PREFIXES = [/^\/proc(?:\/|$)/u, /^\/sys(?:\/|$)/u, /^\/dev(?:\/|$)/u, /^\/run\/secrets(?:\/|$)/u];
const CREDENTIAL_SUFFIXES = ['.ssh', '.gnupg', '.aws', '.config/gcloud'];
const BASE_ENV_KEYS = [
  'PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ', 'XDG_CACHE_HOME',
  'DEVECO_HOME', 'DEVECO_PATH', 'DEVECO_CLI_STUDIO_PATH',
  'DEVECO_CLI_CLT_PATH', 'DEVECO_SDK_HOME', 'DEVECO_CLI_SKIP_VERSION_CHECK',
  'OHOS_SDK_HOME', 'OHPM_HOME', 'HVIGOR_USER_HOME', 'JAVA_HOME'
];

const fail = (code, message = '') => { throw new SafetyError(code, message); };

const assertLinuxPath = (absolutePath) => {
  if (typeof absolutePath !== 'string' || !absolutePath) return;
  if (BLOCKED_PREFIXES.some((pattern) => pattern.test(absolutePath))) fail('LINUX_PATH_FORBIDDEN', absolutePath);
  const home = process.env.HOME;
  if (!home) return;
  for (const suffix of CREDENTIAL_SUFFIXES) {
    const blocked = join(home, suffix);
    if (absolutePath === blocked || absolutePath.startsWith(`${blocked}/`)) fail('LINUX_PATH_FORBIDDEN', suffix);
  }
};

const executionEnv = (provided) => {
  const base = {};
  for (const key of BASE_ENV_KEYS) {
    if (typeof process.env[key] === 'string') base[key] = process.env[key];
  }
  if (provided === undefined) return base;
  return { ...base, ...buildChildEnv(provided) };
};

const boundedLimit = (value, maximum, fallback, fieldName = 'limit') => {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1 || value > maximum) {
    fail(SAFETY_ERROR_CODES.COMMAND_INVALID,
      `${fieldName} must be an integer between 1 and ${maximum}; received ${JSON.stringify(value)}`);
  }
  return value;
};

const collectPosixOutput = ({ command, args, cwd, env, timeoutMs, input, signal, maxOutputBytes, maxOutputChars, onOutputLine }) => new Promise((resolve, reject) => {
  let child;
  try {
    child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (error) {
    reject(new SafetyError('EXECUTOR_SPAWN_FAILED', spawnErrorReason(error)));
    return;
  }
  const startedAt = performance.now();
  const rawLimit = Math.max(maxOutputBytes * 4, 256 * 1024);
  const stdoutStream = createHeadTailBuffer(rawLimit);
  const stderrStream = createHeadTailBuffer(rawLimit);
  let truncated = false;
  let timedOut = false;
  let aborted = false;
  let settled = false;
  const killGroup = (signalName) => {
    if (process.platform !== 'win32' && child.pid) {
      try { process.kill(-child.pid, signalName); return; } catch { /* fall through */ }
    }
    child.kill(signalName);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    truncated = true;
    killGroup('SIGKILL');
  }, timeoutMs);
  const onAbort = () => {
    aborted = true;
    truncated = true;
    killGroup('SIGTERM');
    setTimeout(() => killGroup('SIGKILL'), 500).unref?.();
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const stdoutForwarder = createOutputLineForwarder(onOutputLine ? (line) => onOutputLine({ stream: 'stdout', line }) : undefined);
  const stderrForwarder = createOutputLineForwarder(onOutputLine ? (line) => onOutputLine({ stream: 'stderr', line }) : undefined);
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
    signal?.removeEventListener('abort', onAbort);
    reject(new SafetyError('EXECUTOR_SPAWN_FAILED', spawnErrorReason(error)));
  });
  child.once('close', (exitCode, terminationSignal) => {
    if (settled) return;
    settled = true;
    stdoutForwarder.flush();
    stderrForwarder.flush();
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    const stdoutBound = boundOutput(stdoutStream.toString(), { maxOutputBytes, maxOutputChars, strategy: 'head-tail' });
    const stderrBound = boundOutput(stderrStream.toString(), { maxOutputBytes, maxOutputChars, strategy: 'head-tail' });
    const unknown = timedOut || aborted;
    resolve({
      ok: !unknown && exitCode === 0,
      exitCode: Number.isInteger(exitCode) ? exitCode : null,
      signal: terminationSignal ?? null,
      aborted,
      timedOut,
      state: unknown ? 'UNKNOWN' : 'OBSERVED',
      truncated: truncated || stdoutStream.truncated || stderrStream.truncated || stdoutBound.truncated || stderrBound.truncated,
      stdout: stdoutBound.text,
      stderr: stderrBound.text,
      durationMs: Math.max(0, Math.round(performance.now() - startedAt))
    });
  });
  if (input !== undefined) child.stdin.end(input);
  else child.stdin.end();
});

export class LinuxPosixExecutor extends ExecutorPort {
  #monitor;
  #onOutputLine;

  constructor({ monitor, workspaceRoot, onOutputLine, ...options } = {}) {
    super();
    this.#monitor = monitor instanceof RuntimeSafetyMonitor
      ? monitor
      : new RuntimeSafetyMonitor({ workspaceRoot, ...options });
    this.#onOutputLine = typeof onOutputLine === 'function' ? onOutputLine : undefined;
  }

  get monitor() { return this.#monitor; }

  async execute(action, request = {}, options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) fail(SAFETY_ERROR_CODES.INVALID_OPTIONS);
    if (request?.shell === true || request?.interpretation === 'SHELL_INTERPRETED') fail('SHELL_INTERPRETED_DENIED');
    const authorization = await this.#monitor.authorize(action, request, options.lease, { signal: options.signal });
    assertLinuxPath(authorization.path?.absolutePath);
    assertLinuxPath(authorization.cwd?.absolutePath);
    if (authorization.action === ACTIONS.WRITE_FILE) return this.#write(authorization, request, options);
    return this.#process(authorization, request, options);
  }

  async #write(authorization, request, options = {}) {
    if (authorization.path.exists && authorization.path.metadata?.isDirectory()) fail(SAFETY_ERROR_CODES.PATH_INVALID, 'target is a directory');
    const temporaryPath = `${authorization.path.absolutePath}.hmcodex-${randomUUID()}.tmp`;
    const refreshed = await this.#monitor.canonicalPath(request.path, { forWrite: true });
    if (refreshed.absolutePath !== authorization.path.absolutePath) throw new SafetyError('EXECUTOR_WRITE_TARGET_CHANGED');
    assertLinuxPath(refreshed.absolutePath);
    if (request.expectedDigest !== undefined) {
      const expected = typeof request.expectedDigest === 'string'
        ? request.expectedDigest.toLowerCase().replace(/^(?!sha256:)/u, 'sha256:')
        : request.expectedDigest;
      const actual = refreshed.exists
        ? `sha256:${createHash('sha256').update(await readFile(refreshed.absolutePath)).digest('hex')}`
        : null;
      if (actual !== expected) throw new SafetyError('WRITE_STALE_DIGEST');
    }
    try {
      options.lease?.assertLiveBeforeEffect?.({ signal: options.signal });
      await writeFile(temporaryPath, request.content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      options.lease?.assertLiveBeforeEffect?.({ signal: options.signal });
      await rename(temporaryPath, authorization.path.absolutePath);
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
      lease: authorization.lease?.id ?? null,
      state: 'OBSERVED'
    };
  }

  async #process(authorization, request, options = {}) {
    const limits = this.#monitor.limits;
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
    const result = await collectPosixOutput({
      command: nodeSpawnCommand(authorization.command.command),
      args: authorization.command.args,
      cwd: authorization.cwd.absolutePath,
      env: executionEnv(request.env),
      timeoutMs: boundedLimit(request.timeoutMs, MAX_TIMEOUT_MS, DEFAULT_PROCESS_TIMEOUT_MS, 'timeoutMs'),
      input: request.input,
      signal: options.signal,
      maxOutputBytes: boundedLimit(request.maxOutputBytes, limits.maxOutputBytes, limits.maxOutputBytes, 'maxOutputBytes'),
      maxOutputChars: boundedLimit(request.maxOutputChars, limits.maxOutputChars, limits.maxOutputChars, 'maxOutputChars'),
      onOutputLine: lineObserver
    });
    return {
      ...result,
      action: authorization.action,
      commandDigest: digest(JSON.stringify({ command: authorization.command.commandName, args: authorization.command.args })),
      cwd: authorization.cwd.path || '.',
      timeoutMs: boundedLimit(request.timeoutMs, MAX_TIMEOUT_MS, DEFAULT_PROCESS_TIMEOUT_MS, 'timeoutMs'),
      lease: authorization.lease?.id ?? null
    };
  }
}

export const createPlatformExecutor = (options = {}, env = process.env) => isLinuxCliPlatform(env)
  ? new LinuxPosixExecutor(options)
  : new RestrictedWindowsExecutor(options);
