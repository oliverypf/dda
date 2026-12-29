import { resolveReleaseChannel } from '../release-channel.mjs';
import {
  currentArgs,
  hostRunState,
  runWithCliContext
} from './cli-args-and-commands.mjs';
import { manifests, trajectoryErrorPayload } from './session-environment.mjs';

/**
 * Commands that can safely run in-process (for example via HarnessFacade or
 * the desktop's resident query worker) without process-level task isolation.
 * `task` and `supervise` deliberately remain excluded so side-effecting runs
 * keep their own process group, watchdog, and OS resource boundaries.
 */
export const IN_PROCESS_SAFE_COMMANDS = Object.freeze(new Set([
  'support-info',
  'diagnose',
  'thread',
  'threads',
  'thread-events',
  'thread-events-list',
  'health',
  'recovery',
  'cancel',
  'task-cancel',
  'dashboard',
  'status',
  'tools',
  'tool',
  'memory',
  'memories',
  'execution-state',
  'execution',
  'capacity',
  'metrics',
  'support-bundle',
  'export-data',
  'release-check',
  'release-manifest',
  'model-profile',
  'model-profiles',
  'feedback',
  'bayesian',
  'evaluate',
  'export-learning',
  'rebuild-read-model',
  'read-model',
  'projection-check',
  'replay-run',
  'harness-events',
  'event-store',
  'git-audit',
  'audit',
  'dream',
  'plugin',
  'plugins',
  'skill',
  'skills',
  'council',
  'councils',
  'connector',
  'connectors',
  'schedule',
  'schedules',
  'superagent',
  'superagents',
  'bothub',
  'bots',
  'wechat',
  'provider',
  'providers',
  'evolution',
  'evolutions',
  'snapshot'
]));

export const isInProcessSafeCommand = (cmd) => IN_PROCESS_SAFE_COMMANDS.has(String(cmd ?? ''));

async function executeHostCommand(cmd) {
  if (cmd === 'supervise') {
    const { runSupervisionCommand } = await import('../task-supervision.mjs');
    return runSupervisionCommand();
  }
  if (cmd === 'presentation') {
    const { runPresentationCommand } = await import('../presentation-tools.mjs');
    return runPresentationCommand();
  }
  if (cmd === 'diagram') {
    const { runDiagramCommand } = await import('../diagram-tools.mjs');
    return runDiagramCommand();
  }
  if (cmd === 'drama') {
    const { runDramaCommand } = await import('../drama-tools.mjs');
    return runDramaCommand();
  }
  if (cmd === 'skill' || cmd === 'skills') {
    const { runSkillCommand } = await import('../skill-tools.mjs');
    return runSkillCommand();
  }
  if (cmd === 'council' || cmd === 'councils') {
    const { runCouncilCommand } = await import('../council-tools.mjs');
    return runCouncilCommand();
  }
  if (cmd === 'connector' || cmd === 'connectors') {
    const { runConnectorCommand } = await import('../connector-tools.mjs');
    return runConnectorCommand();
  }
  if (cmd === 'schedule' || cmd === 'schedules') {
    const { runScheduleCommand } = await import('../schedule-tools.mjs');
    return runScheduleCommand();
  }
  if (cmd === 'superagent' || cmd === 'superagents') {
    const { runSuperagentCommand } = await import('../superagent-tools.mjs');
    return runSuperagentCommand();
  }
  if (cmd === 'bothub' || cmd === 'bots') {
    const { runBothubCommand } = await import('../bothub-tools.mjs');
    return runBothubCommand();
  }
  if (cmd === 'wechat') {
    const { runWechatCommand } = await import('../wechat-tools.mjs');
    return runWechatCommand();
  }
  if (cmd === 'provider' || cmd === 'providers') {
    const { runProviderCommand } = await import('../provider-tools.mjs');
    return runProviderCommand();
  }
  if (cmd === 'task') {
    const { runTask } = await import('./task-orchestrator.mjs');
    return runTask();
  }
  if (cmd === 'diagnose') {
    const { runHistoryCommand } = await import('../history-cli.mjs');
    return runHistoryCommand('diagnose', currentArgs());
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
  const projector = await import('./read-model-projector.mjs');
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

/**
 * Dispatch a host command either under the active process CLI arguments or
 * inside an explicit AsyncLocalStorage CLI context (zero `process.argv` mutation).
 */
export async function dispatchHostCommand(cmd, options = undefined) {
  if (options && (options.args !== undefined || options.onStdout !== undefined)) {
    return runWithCliContext(
      { command: cmd, args: options.args ?? [], onStdout: options.onStdout },
      () => executeHostCommand(cmd)
    );
  }
  return executeHostCommand(cmd);
}

export function formatHostCommandError(error) {
  const buildTestFailure = (error?.nextAction === 'REVIEW_BUILD_TEST_CONCLUSIONS'
    || error?.phase === 'VERIFYING'
    || typeof error?.reportStatus === 'string')
    ? trajectoryErrorPayload(error)
    : undefined;
  return {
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
  };
}
