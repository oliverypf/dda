import { spawn } from 'node:child_process';
import { CAPABILITIES, EXECUTION_MODES } from '../runtime-safety-monitor.mjs';
import { assertReleaseExecutionMode } from '../release-channel.mjs';

export const BOOLEAN_ARGS = new Set([
  '--resume',
  '--verification-only',
  '--defer-workspace',
  '--auto-evolution-proposal',
  '--purge-expired',
  '--require-holdout',
  '--requires-workspace-mutation'
]);

export const APPROVAL_TTL_MS = 900_000;

export const hostRunState = {
  taskResponseRunId: undefined,
  taskSelfTerminationRequest: undefined
};

export const installStdoutEpipeGuard = () => {
  process.stdout.on('error', (error) => {
    if (error?.code === 'EPIPE') {
      process.exit(0);
    }
    throw error;
  });
};

export const writeStdout = (text) => {
  try {
    process.stdout.write(text);
  } catch (error) {
    if (error?.code !== 'EPIPE') throw error;
  }
};

export const flushStdout = (text) => new Promise((resolve, reject) => {
  process.stdout.write(text, (error) => (error ? reject(error) : resolve()));
});

export const terminateCurrentRuntime = (request) => {
  if (!request || !Number.isInteger(request.pid)) return false;
  if (
    request.owner === 'desktop'
    && process.env.DDA_PLATFORM === 'windows-desktop'
    && request.pid === process.ppid
  ) {
    try {
      const killer = spawn('taskkill.exe', ['/PID', String(request.pid), '/F'], {
        detached: true,
        windowsHide: true,
        stdio: 'ignore'
      });
      killer.unref?.();
    } catch {
      // Fallback exits current runtime below if detached killer fails to spawn.
    }
    setTimeout(() => process.exit(0), 250);
    return true;
  }
  if (request.pid !== process.pid) return false;
  try {
    process.kill(process.pid, 'SIGTERM');
  } catch {
    process.exit(0);
    return true;
  }
  setTimeout(() => process.exit(0), 250);
  return true;
};

export const argValue = (name) => {
  for (let index = 3; index < process.argv.length; index += 1) {
    const token = process.argv[index];
    if (token === name) {
      const value = process.argv[index + 1];
      return value !== undefined && !value.startsWith('--') ? value : undefined;
    }
    if (token.startsWith(`${name}=`)) return token.slice(name.length + 1);
    if (token.startsWith('--') && !token.includes('=') && !BOOLEAN_ARGS.has(token)) index += 1;
  }
  return undefined;
};

export const arg = (name, fallback) => {
  const value = argValue(name);
  return value === undefined ? fallback : value;
};

export const normalizeTaskSessionId = (value) => {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  if (text.length > 160 || /[\u0000-\u001f\u007f]/.test(text)) throw new Error('SESSION_ID_INVALID');
  return text;
};

export const argValuesAll = (name) => {
  const values = [];
  for (let index = 3; index < process.argv.length; index += 1) {
    const token = process.argv[index];
    if (token === name) {
      const value = process.argv[index + 1];
      if (value !== undefined && !value.startsWith('--')) {
        values.push(value);
        index += 1;
      }
    } else if (token.startsWith(`${name}=`)) {
      values.push(token.slice(name.length + 1));
    } else if (token.startsWith('--') && !token.includes('=') && !BOOLEAN_ARGS.has(token)) {
      index += 1;
    }
  }
  return values;
};

export const hasFlag = (name) => {
  for (let index = 3; index < process.argv.length; index += 1) {
    const token = process.argv[index];
    if (token === name) return true;
    if (token.startsWith('--') && !token.includes('=') && !BOOLEAN_ARGS.has(token)) index += 1;
  }
  return false;
};

export const parseBoolean = (value, fallback = false) => {
  if (value === undefined) return fallback;
  if (['true', '1', 'yes', 'on'].includes(String(value).toLowerCase())) return true;
  if (['false', '0', 'no', 'off'].includes(String(value).toLowerCase())) return false;
  throw new Error('BOOLEAN_ARGUMENT_INVALID');
};

export const modelOverridesFromArgs = () => ({
  ...(argValue('--provider') !== undefined ? { provider: argValue('--provider') } : {}),
  ...(argValue('--protocol') !== undefined ? { protocol: argValue('--protocol') } : {}),
  ...(argValue('--model') !== undefined ? { model: argValue('--model') } : {}),
  ...(argValue('--base-url') !== undefined ? { baseURL: argValue('--base-url') } : {}),
  ...(argValue('--endpoint') !== undefined ? { endpoint: argValue('--endpoint') } : {}),
  ...(argValue('--api-key-env') !== undefined ? { apiKeyEnv: argValue('--api-key-env') } : {})
});

export const command = process.argv[2] ?? 'snapshot';
export const eventOutput = argValue('--events') ?? process.env.DDA_EVENTS ?? '';

export const csv = (value) => String(value ?? '').split(',').map((item) => item.trim()).filter(Boolean);

export const executionMode = () => {
  const raw = arg('--execution-mode', arg('--mode', process.env.DDA_EXECUTION_MODE ?? EXECUTION_MODES.CONTROLLED));
  if (raw === EXECUTION_MODES.CONTROLLED || raw === 'CONTROLLED_WRITE') return assertReleaseExecutionMode(EXECUTION_MODES.CONTROLLED);
  throw new Error('EXECUTION_MODE_INVALID');
};

export const capabilityNames = (value) => csv(value).map((item) => ({
  shell: CAPABILITIES.SHELL,
  'shell.execute': CAPABILITIES.SHELL,
  write: CAPABILITIES.WRITE_FILE,
  'file.write': CAPABILITIES.WRITE_FILE,
  test: CAPABILITIES.TEST,
  'test.execute': CAPABILITIES.TEST,
  network: CAPABILITIES.NETWORK,
  'network.request': CAPABILITIES.NETWORK
}[item] ?? item));

export const parseNetworkTargets = (value) => {
  if (value === undefined || String(value).trim() === '') return [];
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('NETWORK_TARGETS_INVALID');
  }
  if (
    !Array.isArray(parsed)
    || parsed.length > 32
    || parsed.some((target) => !target || typeof target !== 'object' || Array.isArray(target) || typeof target.host !== 'string')
  ) {
    throw new Error('NETWORK_TARGETS_INVALID');
  }
  return parsed;
};

export const executionOptions = (mode) => ({
  mode,
  ...(argValue('--command-allowlist') !== undefined
    ? { commandAllowlist: csv(argValue('--command-allowlist')) }
    : process.env.DDA_COMMAND_ALLOWLIST
      ? { commandAllowlist: csv(process.env.DDA_COMMAND_ALLOWLIST) }
      : {})
});

export const pluginOperation = () => {
  const explicit = argValue('--operation');
  if (explicit) return explicit;
  const positional = process.argv[3];
  return positional && !positional.startsWith('--') ? positional : 'list';
};

export const positionalOperation = (fallback) => {
  const explicit = argValue('--operation');
  if (explicit) return explicit;
  const positional = process.argv[3];
  return positional && !positional.startsWith('--') ? positional : fallback;
};

export const parseJsonObjectArgument = (name, fallback = {}) => {
  const value = argValue(name);
  if (value === undefined) return fallback;
  let parsed;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error('PLUGIN_METADATA_INVALID_JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('PLUGIN_METADATA_INVALID');
  }
  return parsed;
};
