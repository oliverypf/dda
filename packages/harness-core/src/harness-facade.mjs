import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

import {
  exitCodeForResult,
  EXIT_CODES,
  isRuntimeEventEnvelope
} from '../../harness-model/src/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const DEFAULT_RUNTIME_ENTRY = resolve(HERE, '../../../runtime/src/index.mjs');
const DEFAULT_HOST_DISPATCHER = resolve(HERE, '../../../runtime/src/host/command-dispatcher.mjs');

const MAX_BUFFER_BYTES = 32 * 1024 * 1024;
const MAX_STDERR_BYTES = 1024 * 1024;
const VALID_MODES = new Set(['auto', 'in-process', 'subprocess']);

const toFlag = (key) => `--${key.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`)}`;

/**
 * Convert an options object to runtime CLI flags.
 * - `true` becomes a bare presence flag (`--resume`).
 * - `false`, `null` and `undefined` are skipped.
 * - everything else becomes `--flag value`.
 */
export const optionsToArgs = (options = {}) => {
  const args = [];
  for (const [key, value] of Object.entries(options)) {
    if (value === false || value === null || value === undefined) continue;
    const flag = toFlag(key);
    if (value === true) {
      args.push(flag);
    } else {
      args.push(flag, String(value));
    }
  }
  return args;
};

const parseStdout = (stdout) => {
  const events = [];
  let result;
  const lines = stdout.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // Non-JSON on stdout violates the contract; ignore it here and let the
      // missing result surface as a PROTOCOL_ERROR.
      continue;
    }
    if (isRuntimeEventEnvelope(parsed)) {
      events.push(parsed);
    } else {
      // The runtime prints exactly one result object; the last one wins.
      result = parsed;
    }
  }
  return { events, result };
};

let cachedDispatcherPromise;
const loadDefaultHostDispatcher = () => {
  if (!cachedDispatcherPromise) {
    cachedDispatcherPromise = import(pathToFileURL(DEFAULT_HOST_DISPATCHER).href).catch((error) => {
      cachedDispatcherPromise = undefined;
      throw error;
    });
  }
  return cachedDispatcherPromise;
};

/**
 * HarnessFacade is the stable entry surface for platform shells.
 *
 * Per ADR-0024, non-task query/control commands can execute in-process via the
 * runtime's AsyncLocalStorage-backed command dispatcher (`mode: 'auto'` or
 * `'in-process'`), eliminating cold Node spawn overhead while preserving the
 * exact frozen result contract and fail-closed exit-code semantics.
 *
 * Side-effecting `task` and `supervise` invocations stay isolated in a
 * supervised child process by default so OS process groups, approvals, and
 * watchdogs remain intact.
 */
export class HarnessFacade {
  constructor(options = {}) {
    const mode = options.mode ?? 'auto';
    if (!VALID_MODES.has(mode)) {
      throw new TypeError(`HarnessFacade mode must be one of auto|in-process|subprocess; received ${String(mode)}`);
    }
    this.mode = mode;
    this.runtimeEntry = options.runtimeEntry ?? DEFAULT_RUNTIME_ENTRY;
    this._customRuntimeEntry = options.runtimeEntry !== undefined;
    this.nodeBinary = options.nodeBinary ?? process.execPath;
    this.cwd = options.cwd ?? process.cwd();
    this._customCwd = options.cwd !== undefined;
    this.env = options.env ?? process.env;
    this._customEnv = options.env !== undefined;
    this.spawn = options.spawn ?? nodeSpawn;
    this._customSpawn = options.spawn !== undefined;
    this.inProcessDispatcher = options.inProcessDispatcher;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 120_000;
  }

  _canUseInProcess(command, options) {
    const requestedMode = options.mode ?? this.mode;
    if (requestedMode === 'subprocess') return false;
    if (this._customSpawn) return false;
    if (options.stdin !== undefined) return false;
    if (requestedMode === 'in-process') {
      return command !== 'task' && command !== 'supervise';
    }
    // `auto` mode: use in-process only when environment/cwd/entry match the
    // current process so custom env/cwd overrides still get true OS isolation.
    if (this._customRuntimeEntry) return false;
    if (this._customEnv || options.env !== undefined) return false;
    if (this._customCwd || options.cwd !== undefined) return false;
    return command !== 'task' && command !== 'supervise';
  }

  async _invokeInProcess(command, extraArgs, emitEvents, timeoutMs) {
    const callArgs = emitEvents ? [...extraArgs, '--events', 'stdout'] : [...extraArgs];
    let dispatcher = this.inProcessDispatcher;
    if (!dispatcher) {
      try {
        dispatcher = await loadDefaultHostDispatcher();
      } catch (error) {
        return Object.freeze({
          command,
          args: Object.freeze([...extraArgs]),
          ok: false,
          result: null,
          events: Object.freeze([]),
          exitCode: EXIT_CODES.DEPENDENCY_ERROR,
          childExitCode: null,
          signal: null,
          stdout: '',
          stderr: String(error?.message ?? error),
          timedOut: false,
          transport: 'in-process'
        });
      }
    }

    if (typeof dispatcher.isInProcessSafeCommand === 'function' && !dispatcher.isInProcessSafeCommand(command)) {
      return null;
    }

    let stdout = '';
    let stdoutBytes = 0;
    const captureStdout = (chunk) => {
      const text = typeof chunk === 'string' ? chunk : String(chunk ?? '');
      const bytes = Buffer.byteLength(text, 'utf8');
      if (stdoutBytes + bytes <= MAX_BUFFER_BYTES) {
        stdout += text;
      }
      stdoutBytes += bytes;
    };

    let timer = null;
    let timedOut = false;
    const runPromise = (async () => {
      try {
        const rawResult = await dispatcher.dispatchHostCommand(command, {
          args: callArgs,
          onStdout: captureStdout
        });
        if (rawResult !== undefined) {
          captureStdout(`${JSON.stringify(rawResult)}\n`);
        }
        return { childExitCode: rawResult?.ok === false ? 1 : 0 };
      } catch (error) {
        const formatted = typeof dispatcher.formatHostCommandError === 'function'
          ? dispatcher.formatHostCommandError(error)
          : { ok: false, error: error instanceof Error ? error.message : String(error) };
        captureStdout(`${JSON.stringify(formatted)}\n`);
        return { childExitCode: 1 };
      }
    })();

    const raceList = [runPromise];
    if (timeoutMs > 0) {
      raceList.push(new Promise((resolveTimeout) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolveTimeout({ childExitCode: null });
        }, timeoutMs);
        timer.unref?.();
      }));
    }

    const { childExitCode } = await Promise.race(raceList);
    if (timer) clearTimeout(timer);

    const { events, result } = parseStdout(stdout);
    const exitCode = timedOut
      ? EXIT_CODES.RUNTIME_ERROR
      : exitCodeForResult(result);
    return Object.freeze({
      command,
      args: Object.freeze([...extraArgs]),
      ok: result?.ok === true && !timedOut,
      result: result ?? null,
      events: Object.freeze(events),
      exitCode,
      childExitCode,
      signal: null,
      stdout,
      stderr: '',
      timedOut,
      transport: 'in-process'
    });
  }

  /**
   * Invoke a runtime command and return a frozen, contract-shaped result.
   *
   * Resolves (never rejects) with:
   *   { command, args, ok, result, events, exitCode, childExitCode,
   *     signal, stdout, stderr, timedOut, transport }
   *
   * `exitCode` is the stable CLI code from @dda/harness-model. It is derived
   * from the runtime result (fail-closed): a missing/garbled result is a
   * PROTOCOL_ERROR and a timeout is a RUNTIME_ERROR, never SUCCESS.
   */
  invoke(command, options = {}) {
    if (typeof command !== 'string' || command.length === 0) {
      throw new TypeError('HarnessFacade.invoke requires a command string');
    }
    const extraArgs = Array.isArray(options.args) ? options.args : [];
    const emitEvents = options.events === true;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;

    if (this._canUseInProcess(command, options)) {
      return this._invokeInProcess(command, extraArgs, emitEvents, timeoutMs).then((outcome) => {
        if (outcome !== null) return outcome;
        return this._invokeSubprocess(command, extraArgs, emitEvents, timeoutMs, options);
      });
    }
    return this._invokeSubprocess(command, extraArgs, emitEvents, timeoutMs, options);
  }

  _invokeSubprocess(command, extraArgs, emitEvents, timeoutMs, options) {
    const argv = [this.runtimeEntry, command, ...extraArgs];
    if (emitEvents) argv.push('--events', 'stdout');

    return new Promise((resolvePromise) => {
      const child = this.spawn(this.nodeBinary, argv, {
        cwd: options.cwd ?? this.cwd,
        env: options.env ?? this.env,
        stdio: ['pipe', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      let timedOut = false;

      const finish = (childExitCode, signal) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        const { events, result } = parseStdout(stdout);
        const exitCode = timedOut
          ? EXIT_CODES.RUNTIME_ERROR
          : exitCodeForResult(result);
        resolvePromise(Object.freeze({
          command,
          args: Object.freeze([...extraArgs]),
          ok: result?.ok === true && !timedOut,
          result: result ?? null,
          events: Object.freeze(events),
          exitCode,
          childExitCode,
          signal: signal ?? null,
          stdout,
          stderr,
          timedOut,
          transport: 'subprocess'
        }));
      };

      child.stdout?.on('data', (chunk) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes <= MAX_BUFFER_BYTES) stdout += chunk.toString('utf8');
      });
      child.stderr?.on('data', (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (stderrBytes < MAX_STDERR_BYTES) {
          const remaining = MAX_STDERR_BYTES - stderrBytes;
          stderr += (buf.length <= remaining ? buf : buf.subarray(0, remaining)).toString('utf8');
        }
        stderrBytes += buf.length;
      });
      child.on('error', (error) => {
        // Spawn failure (e.g. missing node/runtime) is a dependency problem.
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolvePromise(Object.freeze({
          command,
          args: Object.freeze([...extraArgs]),
          ok: false,
          result: null,
          events: Object.freeze([]),
          exitCode: EXIT_CODES.DEPENDENCY_ERROR,
          childExitCode: null,
          signal: null,
          stdout,
          stderr: stderr + String(error?.message ?? error),
          timedOut: false,
          transport: 'subprocess'
        }));
      });
      child.on('close', (code, signal) => finish(code, signal));

      const timer = timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            // A CLI timeout does not mean the action was cancelled; we stop the
            // child process tree so grandchildren don't outlive the timed-out run.
            if (Number.isInteger(child.pid) && child.pid > 0) {
              if (process.platform === 'win32') {
                try { spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch { /* ignore */ }
              } else {
                try { process.kill(-child.pid, 'SIGKILL'); } catch { /* ignore */ }
              }
            }
            try { child.kill('SIGKILL'); } catch { /* ignore */ }
          }, timeoutMs)
        : null;
      timer?.unref?.();

      if (options.stdin !== undefined && child.stdin) {
        child.stdin.end(options.stdin);
      }
    });
  }

  health(options = {}) {
    return this.invoke('health', options);
  }

  supportInfo(options = {}) {
    return this.invoke('support-info', options);
  }

  /**
   * Run a CONTROLLED task without supplying grants or an approval decision.
   * Callers own their approval transport; tool visibility is never authority.
   */
  task(task = {}, options = {}) {
    const { prompt, workspace, executionMode = 'CONTROLLED', ...rest } = task;
    if (executionMode !== 'CONTROLLED') throw new TypeError('EXECUTION_MODE_INVALID');
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new TypeError('HarnessFacade.task requires a non-empty prompt');
    }
    const args = optionsToArgs({ prompt, workspace, executionMode, ...rest });
    return this.invoke('task', { ...options, args });
  }

  thread(subcommand, options = {}) {
    const args = subcommand ? [subcommand, ...(options.args ?? [])] : (options.args ?? []);
    return this.invoke('thread', { ...options, args });
  }

  recovery(options = {}) {
    return this.invoke('recovery', options);
  }
}

export const createHarnessFacade = (options) => new HarnessFacade(options);
