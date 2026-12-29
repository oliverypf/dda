#!/usr/bin/env node
import { logger } from './logger.mjs';
import { defaultModelConfigPath } from './model-config.mjs';
import { syncProcessEnvFromWindowsRegistry } from './platform/windows-env.mjs';
import { redactRuntimeArgv } from './runtime-log-redaction.mjs';
import {
  argValue,
  command,
  flushStdout,
  hostRunState,
  installStdoutEpipeGuard,
  terminateCurrentRuntime,
  writeStdout
} from './host/cli-args-and-commands.mjs';
import { dispatchHostCommand, formatHostCommandError } from './host/command-dispatcher.mjs';

installStdoutEpipeGuard();

if (process.platform === 'win32') {
  await syncProcessEnvFromWindowsRegistry().catch(() => {});
}

// Startup logging: install the file logger (console tee + crash handlers)
// before any command executes, then emit a start banner without touching stdout.
logger.install();
{
  const bannerConfigPath = argValue('--config')
    ?? (process.env.DDA_MODEL_CONFIG?.trim() || undefined)
    ?? defaultModelConfigPath();
  logger.info(`runtime start | node=${process.version} | pid=${process.pid} | argv=${JSON.stringify(redactRuntimeArgv(process.argv.slice(2)))} | modelConfig=${bannerConfigPath ?? 'none'}`);
}

try {
  const result = await dispatchHostCommand(command);
  if (command === 'supervise' && result.ok === false) process.exitCode = 1;
  const output = `${JSON.stringify(result)}\n`;
  if (command === 'task') {
    await flushStdout(output);
    if (!terminateCurrentRuntime(result?.selfTermination ?? hostRunState.taskSelfTerminationRequest)) {
      process.exit(0);
    }
  } else {
    writeStdout(output);
  }
} catch (error) {
  const output = `${JSON.stringify(formatHostCommandError(error))}\n`;
  if (command === 'task') {
    try {
      await flushStdout(output);
    } finally {
      if (!terminateCurrentRuntime(hostRunState.taskSelfTerminationRequest)) {
        process.exit(1);
      }
    }
  } else {
    writeStdout(output);
  }
  process.exitCode = 1;
}
