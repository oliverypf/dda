import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { SafetyError } from '../runtime-safety-monitor.mjs';

// Bare npm/npx shims on Windows are a POSIX shell script plus a .cmd batch
// file; neither can be spawned with shell:false (ENOENT / EINVAL). The
// provisioned Node installation ships the real CLI entry point beside the
// node binary, so map only the bare tool names to `node <cli>` here. Wrappers
// are never read or interpreted, PATH is not searched for a replacement, and
// there is no cmd.exe / shell:true / PowerShell fallback.
const WINDOWS_TOOL_CLI = new Map([
  ['npm', 'npm-cli.js'],
  ['npx', 'npx-cli.js']
]);

// User-installed single-binary tools commonly placed in `%USERPROFILE%\.local\bin`
// without adding that folder to the system PATH (such as `bsk.exe`). Only bare
// names are resolved to their fixed user-local executable path after lease
// authorization; if absent, the original bare command is returned unchanged.
const WINDOWS_USER_LOCAL_BIN = new Map([
  ['bsk', 'bsk.exe']
]);

// Globally installed Node CLI tools whose Windows npm shims (.cmd / POSIX shell)
// cannot be spawned with shell:false. Only bare command names are mapped to
// their fixed entry point under standard npm global roots after lease
// authorization; wrappers are never read or interpreted and PATH is not searched.
const WINDOWS_GLOBAL_NODE_CLI = new Map([
  ['devecocli', ['node_modules', '@deveco', 'deveco-cli', 'dist', 'cli.js']]
]);

const bareWindowsTool = (command) => {
  if (typeof command !== 'string' || !command || command.includes('/') || command.includes('\\')) return undefined;
  const tool = command.toLowerCase().replace(/\.cmd$/u, '');
  return WINDOWS_TOOL_CLI.has(tool) ? tool : undefined;
};

const bareWindowsGlobalNodeCli = (command) => {
  if (typeof command !== 'string' || !command || command.includes('/') || command.includes('\\')) return undefined;
  const tool = command.toLowerCase().replace(/\.cmd$/u, '');
  return WINDOWS_GLOBAL_NODE_CLI.has(tool) ? tool : undefined;
};

const bareWindowsUserLocalBinary = (command) => {
  if (typeof command !== 'string' || !command || command.includes('/') || command.includes('\\')) return undefined;
  const tool = command.toLowerCase().replace(/\.exe$/u, '');
  return WINDOWS_USER_LOCAL_BIN.has(tool) ? tool : undefined;
};

export const resolveWindowsProcessCommand = async (
  { command, args } = {},
  { platform = process.platform, execPath = process.execPath, homeDir = homedir(), appDataDir = process.env.APPDATA } = {}
) => {
  if (platform !== 'win32') return { command, args };
  const tool = bareWindowsTool(command);
  if (tool) {
    const cli = join(dirname(execPath), 'node_modules', 'npm', 'bin', WINDOWS_TOOL_CLI.get(tool));
    const metadata = await stat(cli).catch(() => undefined);
    if (!metadata?.isFile()) throw new SafetyError('EXECUTOR_NODE_CLI_UNAVAILABLE', tool);
    return { command: execPath, args: [cli, ...(args ?? [])] };
  }
  const globalCli = bareWindowsGlobalNodeCli(command);
  if (globalCli) {
    const segments = WINDOWS_GLOBAL_NODE_CLI.get(globalCli);
    const roots = [];
    if (typeof appDataDir === 'string' && appDataDir.trim()) roots.push(join(appDataDir.trim(), 'npm'));
    if (typeof homeDir === 'string' && homeDir.trim()) {
      const fallback = join(homeDir.trim(), 'AppData', 'Roaming', 'npm');
      if (!roots.includes(fallback)) roots.push(fallback);
    }
    if (typeof execPath === 'string' && execPath.trim()) {
      const nodePrefix = dirname(execPath);
      if (!roots.includes(nodePrefix)) roots.push(nodePrefix);
    }
    for (const root of roots) {
      const candidate = join(root, ...segments);
      const metadata = await stat(candidate).catch(() => undefined);
      if (metadata?.isFile()) {
        return { command: execPath, args: [candidate, ...(args ?? [])] };
      }
    }
    return { command, args };
  }
  const userLocal = bareWindowsUserLocalBinary(command);
  if (userLocal && typeof homeDir === 'string' && homeDir.trim()) {
    const candidate = join(homeDir, '.local', 'bin', WINDOWS_USER_LOCAL_BIN.get(userLocal));
    const metadata = await stat(candidate).catch(() => undefined);
    if (metadata?.isFile()) {
      return { command: candidate, args: [...(args ?? [])] };
    }
  }
  return { command, args };
};
