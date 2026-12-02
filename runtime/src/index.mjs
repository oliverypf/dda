#!/usr/bin/env node
import { logger } from './logger.mjs';
import { defaultModelConfigPath } from './model-config.mjs';
import { resolveReleaseChannel } from './release-channel.mjs';
import { redactRuntimeArgv } from './runtime-log-redaction.mjs';
import { runSupervisionCommand } from './task-supervision.mjs';
import {
  argValue,
  command,
  flushStdout,
  hostRunState,
  installStdoutEpipeGuard,
  terminateCurrentRuntime,
  writeStdout
} from './host/cli-args-and-commands.mjs';
import { manifests, trajectoryErrorPayload } from './host/session-environment.mjs';

installStdoutEpipeGuard();

// Startup logging: install the file logger (console tee + crash handlers)
// before any command executes, then emit a start banner without touching stdout.
logger.install();
{
  const bannerConfigPath = argValue('--config')
    ?? (process.env.DDA_MODEL_CONFIG?.trim() || undefined)
    ?? defaultModelConfigPath();
  logger.info(`runtime start | node=${process.version} | pid=${process.pid} | argv=${JSON.stringify(redactRuntimeArgv(process.argv.slice(2)))} | modelConfig=${bannerConfigPath ?? 'none'}`);
}

async function dispatchCliCommand(cmd) {
  if (cmd === 'supervise') return runSupervisionCommand();
  if (cmd === 'task') {
    const { runTask } = await import('./host/task-orchestrator.mjs');
    return runTask();
  }
  if (cmd === 'support-info') {
    return {
      ok: true,
      schemaVersion: '1.0',
      releaseChannel: resolveReleaseChannel(),
      runtime: { node: process.version, platform: process.platform },
      gates: {
        controlled: true,
        dynamicPlugins: true
      },
      storage: {
        backend: 'HARNESS_EVENT_STORE_DEFAULT',
        legacyBackend: 'TRAJECTORY_JSONL_EXPLICIT_COMPATIBILITY',
        migrationCommand: 'harness-events import'
      },
      phase1Acceptance: 'NOT_VERIFIED'
    };
  }
  const projector = await import('./host/read-model-projector.mjs');
  switch (cmd) {
    case 'thread':
    case 'threads':
      return projector.runThreadCommand();
    case 'thread-events':
    case 'thread-events-list':
      return projector.runThreadEventsCommand();
    case 'health':
      return projector.runHealth();
    case 'recovery':
      return projector.runRecoveryCommand();
    case 'cancel':
    case 'task-cancel':
      return projector.runTaskCancelCommand();
    case 'dashboard':
    case 'status':
      return projector.runDashboardCommand();
    case 'tools':
    case 'tool':
      return projector.runTools();
    case 'memory':
    case 'memories':
      return projector.runMemoryCommand();
    case 'execution-state':
    case 'execution':
      return projector.runExecutionStateCommand();
    case 'capacity':
      return projector.runCapacityCommand();
    case 'metrics':
      return projector.runMetricsCommand();
    case 'support-bundle':
      return projector.runSupportBundleCommand();
    case 'export-data':
      return projector.runExportDataCommand();
    case 'release-check':
      return projector.runReleaseCheckCommand();
    case 'release-manifest':
      return projector.runReleaseManifestCommand();
    case 'model-profile':
    case 'model-profiles':
      return projector.runModelProfileCommand();
    case 'feedback':
    case 'bayesian':
      return projector.runFeedbackCommand();
    case 'evaluate':
    case 'export-learning':
      return projector.runDecisionEvaluationCommand();
    case 'rebuild-read-model':
    case 'read-model':
    case 'projection-check':
    case 'replay-run':
      return projector.runReadModelCommand();
    case 'harness-events':
    case 'event-store':
      return projector.runHarnessEventStoreCommand();
    case 'git-audit':
    case 'audit':
      return projector.runGitAuditCommand();
    case 'dream':
      return projector.runDreamCommand();
    case 'plugin':
    case 'plugins':
      return projector.runPluginCommand();
    case 'evolution':
    case 'evolutions':
      return projector.runEvolutionCommand();
    default:
      return { ok: true, plugins: manifests() };
  }
}

try {
  const result = await dispatchCliCommand(command);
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
  const buildTestFailure = error?.nextAction === 'REVIEW_BUILD_TEST_CONCLUSIONS' ? trajectoryErrorPayload(error) : undefined;
  const output = `${JSON.stringify({
    ok: false,
    ...(hostRunState.taskResponseRunId ? { runId: hostRunState.taskResponseRunId } : {}),
    error: error instanceof Error ? error.message : String(error),
    ...(hostRunState.taskSelfTerminationRequest ? { selfTermination: { ...hostRunState.taskSelfTerminationRequest, state: 'REQUESTED' } } : {}),
    ...(error?.buildTest ? { buildTest: error.buildTest } : {}),
    ...(buildTestFailure ? {
      verification: {
        status: buildTestFailure.reportStatus,
        summary: buildTestFailure.summary,
        nextAction: buildTestFailure.nextAction,
        failureCodes: buildTestFailure.failureCodes,
        checks: buildTestFailure.checks
      }
    } : {}),
    ...(error?.harness ? { harness: error.harness } : {}),
    plugins: manifests()
  })}\n`;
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
