#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runHistoryCommand } from '../history-cli.mjs';

const flagValue = (args, name) => {
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name) return args[index + 1]?.startsWith('--') ? undefined : args[index + 1];
    if (args[index].startsWith(`${name}=`)) return args[index].slice(name.length + 1);
  }
  return undefined;
};

/**
 * Matches the lightweight history/summary reads that never need to load the
 * full projector or plugin graph.
 */
export const isHistoryReadArgs = (argv = []) => {
  if (!Array.isArray(argv) || argv.length === 0) return false;
  const cmd = argv[0];
  const rest = argv.slice(1);
  if (cmd === 'thread-events' || cmd === 'diagnose') return true;
  if (cmd === 'dashboard' && flagValue(rest, '--summary') === 'true') return true;
  if (cmd === 'thread' && flagValue(rest, '--summary') === 'true') {
    const operation = flagValue(rest, '--operation') ?? 'list';
    return operation === 'list' || operation === 'get';
  }
  return false;
};

let dispatcherModulePromise;
const loadDispatcher = () => {
  if (!dispatcherModulePromise) {
    dispatcherModulePromise = import('./command-dispatcher.mjs');
  }
  return dispatcherModulePromise;
};

/**
 * Handle a single JSON-RPC query request `{ id, args }`.
 * Fast-paths history reads without loading heavy modules, and lazily dispatches
 * all other non-task host commands in-process inside the resident worker.
 */
export async function handleQueryWorkerRequest(request) {
  const id = request?.id;
  try {
    const argv = Array.isArray(request?.args) ? request.args.map(String) : [];
    if (argv.length === 0) throw new Error('QUERY_WORKER_COMMAND_REQUIRED');
    const [cmd, ...rest] = argv;
    if (cmd === 'task' || cmd === 'supervise') {
      throw new Error('TASK_ISOLATED_PROCESS_REQUIRED');
    }
    if (cmd === 'schedule' || cmd === 'schedules') {
      const op = String(flagValue(rest, '--operation') ?? rest.find((token) => !token.startsWith('-')) ?? '').trim().toLowerCase();
      if (op === 'run-due' || op === 'daemon') {
        throw new Error('SCHEDULE_RUNNER_ISOLATED_PROCESS_REQUIRED');
      }
    }
    if (cmd === 'superagent') {
      const op = String(flagValue(rest, '--operation') ?? rest.find((token) => !token.startsWith('-')) ?? '').trim().toLowerCase();
      if (['tick', 'poll-channels', 'adopt', 'discard', 'daemon', 'run-worker'].includes(op) || rest.includes('--spawn-now')) {
        throw new Error('SUPERAGENT_ISOLATED_PROCESS_REQUIRED');
      }
    }
    if (cmd === 'bothub' || cmd === 'bots') {
      const op = String(flagValue(rest, '--operation') ?? rest.find((token) => !token.startsWith('-')) ?? '').trim().toLowerCase();
      if (['send', 'routine-run', 'pact', 'poll-external', 'daemon'].includes(op)) {
        throw new Error('BOTHUB_ISOLATED_PROCESS_REQUIRED');
      }
    }
    if (cmd === 'wechat') {
      const op = String(flagValue(rest, '--operation') ?? rest.find((token) => !token.startsWith('-')) ?? '').trim().toLowerCase();
      if (['daemon', 'login'].includes(op)) {
        throw new Error('WECHAT_ISOLATED_PROCESS_REQUIRED');
      }
    }

    let result;
    if (isHistoryReadArgs(argv)) {
      result = await runHistoryCommand(cmd, rest);
    } else {
      const { dispatchHostCommand, isInProcessSafeCommand } = await loadDispatcher();
      if (!isInProcessSafeCommand(cmd)) {
        throw new Error(`QUERY_WORKER_COMMAND_UNSUPPORTED:${cmd}`);
      }
      result = await dispatchHostCommand(cmd, {
        args: rest,
        // Prevent any stray CLI stdout writes from corrupting JSON-RPC framing.
        onStdout: () => {}
      });
    }

    if (result && typeof result === 'object' && result.ok === false) {
      const detail = typeof result.error === 'string' && result.error
        ? result.error
        : 'runtime 命令失败';
      return { id, ok: false, error: detail };
    }
    return { id, ok: true, result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { id, ok: false, error: message };
  }
}

export async function runQueryWorker({ input = process.stdin, output = process.stdout } = {}) {
  const { createInterface } = await import('node:readline');
  const rl = createInterface({ input, crlfDelay: Infinity });
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;
    let request;
    try {
      request = JSON.parse(line);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output.write(`${JSON.stringify({ id: null, ok: false, error: `INVALID_JSON:${message}` })}\n`);
      continue;
    }
    const response = await handleQueryWorkerRequest(request);
    output.write(`${JSON.stringify(response)}\n`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.on('error', (error) => {
    if (error?.code === 'EPIPE') process.exit(0);
    throw error;
  });
  await runQueryWorker();
}
