import { readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PluginRegistry } from '../plugins/registry.mjs';
import { ACTIONS, CAPABILITIES, MAX_BOUNDED_OUTPUT, RuntimeSafetyMonitor } from '../runtime-safety-monitor.mjs';
import { createPlatformExecutor } from '../platform/executor.mjs';
import { getCachedWindowsSystemEnv } from '../platform/windows-env.mjs';
import { parseBuildStageProgressLine } from '../platform/build-stage-progress.mjs';
import { executorDescriptor } from '../platform/platform-identity.mjs';
import { createPlatformPaths } from '../platform/paths.mjs';
import { registerUserClarificationTool } from '../kernel/clarification-session.mjs';
import { RestrictedNetworkAdapter } from '../restricted-network-adapter.mjs';
import { createExplicitLeaseProvider } from '../controlled-tools.mjs';
import { readAccessMode, computerAccessInternals } from '../computer-access.mjs';
import { MAX_PROCESS_TIMEOUT_MS } from '../process-limits.mjs';
import { createPluginGovernance } from '../plugin-governance.mjs';
import { createDynamicPluginLoader, validatePluginDependencies, validatePluginManifest } from '../plugin-loader.mjs';
import { createCapabilityScopedPluginContext, pluginContextGrantSummary, validatePluginInject } from '../plugin-context.mjs';
import { withModelUsage } from '../model-usage.mjs';
import { withCustomInstructions } from '../custom-instructions.mjs';
import { createEvolutionEvaluator } from '../evolution-evaluator.mjs';
import { EvolutionControlStore } from '../evolution-control.mjs';
import { resolveContextLimitTokens } from '../model-context-limits.mjs';
import { canonicalWorkspacePath } from '../platform/workspace-path.mjs';
import { sameThreadWorkspace, threadHomeForWorkspace } from '../thread-workspace.mjs';
import { claimDesktopWorkspace } from '../desktop-workspace.mjs';
import { compareGitObservations } from '../execution-scope-snapshot.mjs';
import { isClassifiedLeaseFailure } from '../lease-failure.mjs';
import { executionDigest } from '../execution-state-store.mjs';
import { sha256Digest } from '../trajectory-store.mjs';
import { createMcpReadOnlyHost, loadMcpConfig } from '../mcp-host.mjs';
import { loadAndCreateConnectorHost } from '../connector-host.mjs';
import { buildConnectorPromptGuidance } from '../connector-tools.mjs';
import { defaultConnectorSecretsPath, defaultConnectorsConfigPath } from '../connector-store.mjs';
import { registerPresentationTools } from '../presentation-tools.mjs';
import { registerDiagramTools } from '../diagram-tools.mjs';
import { createModelVisionReviewer } from '../presentation-visual-review.mjs';
import { selectVisionModelEntry } from '../vision-model.mjs';
import { createModelContentReviewer } from '../presentation-content-review.mjs';
import { registerDramaTools } from '../drama-tools.mjs';
import { registerSkillTools } from '../skill-tools.mjs';
import { registerMemoryTools } from '../memory-tools.mjs';
import { registerOcrTools } from '../ocr-tools.mjs';
import { loadUserSkillManifests } from '../skill-store.mjs';
import { registerCouncilManagementTools } from '../council-tools.mjs';
import { loadUserCouncilManifests } from '../council-store.mjs';
import { registerScheduleTools } from '../schedule-tools.mjs';
import { registerSuperagentTools } from '../superagent-tools.mjs';
import { registerBothubTools } from '../bothub-tools.mjs';
import { createPlaywrightWorkerHost, registerPlaywrightTools } from '../playwright-host.mjs';
import { createSubagentCoordinator, registerSubagentTools, selectSubagentModelEntry, subagentsPlugin } from '../subagent-runtime.mjs';
import { councilPlugin, createExpertCouncilCoordinator, registerCouncilTools } from '../expert-council.mjs';
import { createDiagnosisSubagentCoordinator, diagnosisPlugin, registerDiagnosisTools } from '../diagnosis-subagent.mjs';
import { isReadonlyTaskDiagnosticsPrompt } from '../role-workflows.mjs';
import { requestsRepair } from '../task-safety-precheck.mjs';
import { isGitCommitOrPushRequest, stripNegatedGitMentions } from '../git-commit-scope.mjs';
import { isReadOnlyGitAuditShellCommand } from '../decision/workspace-context.mjs';
import {
  acceptedChoice,
  choiceRequest,
  ruleWorkspaceIsolation,
  WORKSPACE_ISOLATION_PRIMARY,
  WORKSPACE_ISOLATION_STRATEGIES,
  workspaceIsolationCriteria
} from '../decision/bounded-judgments.mjs';
import { executionOptions, hostRunState } from './cli-args-and-commands.mjs';
import { manifests, trajectoryErrorPayload } from './session-environment.mjs';

/**
 * Decide whether this task should run directly in the primary workspace or
 * allow parallel isolated git worktree allocation when the primary workspace
 * is occupied. Pure read-only and explicit git operations stay on primary;
 * pure build/compile/test tasks default to primary; when the decision model
 * is enabled, it evaluates whether parallel worktree isolation yields a net
 * benefit and keeps the task on primary whenever there is no clear gain.
 */
export async function resolveWorkspaceClaimPolicy({
  prompt = '',
  requiresWorkspaceMutation = false,
  requiresBuildTestExecution = false,
  requiresDeliverableCreation = false,
  executableBuildRequest = false,
  taskClass = 'unknown',
  requestedWorkspace = '',
  recentThreadContext = '',
  imageCount = 0,
  decisionEngine,
  decisionConfig,
  signal
} = {}) {
  const readonlyDiagnostics = isReadonlyTaskDiagnosticsPrompt(prompt);
  const gitCommitOrPush = !readonlyDiagnostics && isGitCommitOrPushRequest(prompt);
  const repairRequest = !readonlyDiagnostics && requestsRepair(prompt);
  const readOnlyClaim = readonlyDiagnostics || (!requiresWorkspaceMutation
    && !requiresBuildTestExecution
    && !requiresDeliverableCreation
    && !repairRequest
    && !gitCommitOrPush);
  const primaryGitClaim = gitCommitOrPush
    || /(?:^|\s)git\s+(?:add|commit|push|status|diff|stash|tag|branch)\b/iu.test(stripNegatedGitMentions(prompt));
  const buildOrTestOnly = (executableBuildRequest || requiresBuildTestExecution)
    && !requiresWorkspaceMutation
    && !requiresDeliverableCreation
    && !repairRequest
    && !gitCommitOrPush;

  const preferredId = ruleWorkspaceIsolation({
    readOnlyClaim,
    primaryGitClaim,
    buildOrTestOnly
  });

  if (readOnlyClaim || primaryGitClaim) {
    return {
      strategy: WORKSPACE_ISOLATION_PRIMARY,
      preferPrimary: true,
      readOnly: readOnlyClaim,
      source: 'rule',
      reasonCode: readOnlyClaim ? 'READONLY_PRIMARY' : 'GIT_PRIMARY'
    };
  }

  let strategy = preferredId;
  let source = 'rule';
  if (decisionEngine?.enabled && decisionConfig?.workspaceIsolationEnabled !== false) {
    try {
      const isolationChoice = choiceRequest({
        kind: 'SELECT_WORKSPACE_ISOLATION',
        summary: 'Evaluate whether parallel git worktree isolation yields a real net benefit for this task. Choose primary-workspace whenever parallelism has no clear benefit or adds cold-dependency/build-cache overhead (such as build, compile, bundle, package, exe, or single-command verification tasks); choose isolated-worktree only when concurrent independent code editing or deliverable authoring clearly benefits from isolation.',
        prompt,
        taskClass,
        preferredId,
        ids: WORKSPACE_ISOLATION_STRATEGIES,
        criteria: workspaceIsolationCriteria,
        recentThreadContext,
        workspaceName: requestedWorkspace ? basename(requestedWorkspace) : '',
        imageCount
      });
      const pick = await decisionEngine.selectCandidates({
        ...isolationChoice.request,
        signal
      });
      const accepted = acceptedChoice(pick, isolationChoice.ordered);
      if (accepted) {
        strategy = accepted;
        source = 'jev';
      }
    } catch {
      strategy = preferredId;
      source = 'rule';
    }
  }

  return {
    strategy,
    preferPrimary: strategy === WORKSPACE_ISOLATION_PRIMARY,
    readOnly: false,
    source,
    reasonCode: buildOrTestOnly && strategy === WORKSPACE_ISOLATION_PRIMARY
      ? 'BUILD_OR_TEST_NO_PARALLEL_BENEFIT'
      : strategy === WORKSPACE_ISOLATION_PRIMARY
        ? 'MODEL_JUDGED_NO_PARALLEL_BENEFIT'
        : 'PARALLEL_WORKTREE_BENEFICIAL'
  };
}

/**
 * Pure helper computing the read-protected and write-protected host paths
 * that remain off-limits even in FULL_ACCESS mode.
 */
export function buildHostProtectedPaths({
  requestedWorkspace,
  runtimeStorePaths = [],
  env = process.env,
  runtimeModuleUrl = import.meta.url
} = {}) {
  const runtimeInstallDir = (() => {
    try {
      const dir = resolve(dirname(fileURLToPath(runtimeModuleUrl)), '../..');
      const rel = relative(resolve(requestedWorkspace || ''), dir);
      return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? dir : undefined;
    } catch {
      return undefined;
    }
  })();

  const platformProtectedRoots = () => {
    const roots = [];
    try {
      const paths = createPlatformPaths(env);
      roots.push(paths.dataDir(), paths.stateDir(), paths.cacheDir());
    } catch {
      // paths must never break startup
    }
    const local = env.LOCALAPPDATA ?? env.APPDATA;
    if (local) roots.push(resolve(local, 'dda', 'desktop-builds'));
    return roots;
  };

  const hostConfigDir = computerAccessInternals.configDir(env);
  const hostReadProtectedPaths = [
    ...(hostConfigDir ? [
      join(hostConfigDir, 'computer-access.json'),
      join(hostConfigDir, 'model-config.json'),
      join(hostConfigDir, 'mcp.json'),
      join(hostConfigDir, 'connectors.json'),
      join(hostConfigDir, 'connector-secrets.json'),
      join(hostConfigDir, 'secrets.json'),
      join(hostConfigDir, 'provider-secrets.json'),
      join(hostConfigDir, 'journal'),
      join(hostConfigDir, 'plugins'),
      join(hostConfigDir, 'skills'),
      join(hostConfigDir, 'councils'),
      join(hostConfigDir, 'schedules.json')
    ] : []),
    ...runtimeStorePaths,
    ...runtimeStorePaths.flatMap((value) => [`${value}-wal`, `${value}-shm`, `${value}.lock`])
  ].filter((value) => typeof value === 'string' && value.trim());

  const hostProtectedPaths = [
    ...(hostConfigDir ? [hostConfigDir] : []),
    ...hostReadProtectedPaths,
    ...(runtimeInstallDir ? [runtimeInstallDir] : []),
    ...platformProtectedRoots()
  ].filter((value) => typeof value === 'string' && value.trim());

  return { hostReadProtectedPaths, hostProtectedPaths, runtimeInstallDir, hostConfigDir };
}

/**
 * Inspect top-level / single-nested package.json manifests for an explicit
 * `dda.executableBuildScript` (or `dda.fastExecutableBuildScript` for fast/debug
 * local exe builds, or `dda.installerBuildScript` when building an installer)
 * declaration.
 */
export async function discoverProjectBuildCommand({ workspace, snapshot, installer = false, fast = false }) {
  const targets = [];
  const fields = installer
    ? ['installerBuildScript']
    : fast
      ? ['fastExecutableBuildScript', 'executableBuildScript']
      : ['executableBuildScript'];
  for (const entry of (snapshot?.entries ?? []).filter((item) => /^(?:[^/\\]+[/\\])?package\.json$/u.test(item.path))) {
    if (await workspace.checkPathScope(entry.path) !== 'IN_WORKSPACE') continue;
    try {
      const manifest = JSON.parse((await workspace.read(entry.path)).content);
      const script = fields
        .map((field) => manifest?.dda?.[field])
        .find((candidate) => typeof candidate === 'string' && /^build(?:$|:[\w:-]{1,80}$)/u.test(candidate)
          && typeof manifest.scripts?.[candidate] === 'string');
      if (script) {
        targets.push({ command: 'npm', args: ['run', script], cwd: dirname(entry.path), timeoutMs: 1200000 });
      }
    } catch {
      // Incomplete or unreadable manifests remain model tasks.
    }
  }
  return targets.length === 1 ? targets[0] : undefined;
}

/**
 * Build bounded, non-sensitive execution outcome fields recorded on
 * `ActionExecuted` / `ActionFailed` trajectory events so diagnostics can
 * distinguish timeouts, HTTP errors, and structured executor error codes
 * without relying solely on opaque outcome digests.
 */
export function buildActionOutcomeFields(event = {}, ok = false) {
  const result = event?.result && typeof event.result === 'object' ? event.result : {};
  const rawStatus = Number.isInteger(result.httpStatus) ? result.httpStatus : result.status;
  const httpStatus = Number.isInteger(rawStatus) && rawStatus >= 100 && rawStatus <= 599
    ? rawStatus
    : undefined;
  const explicitErrorCode = !ok && typeof result.errorCode === 'string' && result.errorCode.trim()
    ? result.errorCode.trim().slice(0, 120)
    : undefined;
  const errorCode = ok
    ? undefined
    : explicitErrorCode
      ?? (result.timedOut === true
        ? 'EXECUTION_TIMED_OUT'
        : result.aborted === true
          ? 'EXECUTION_ABORTED'
          : httpStatus !== undefined
            ? `HTTP_${httpStatus}`
            : 'EXECUTOR_RESULT_FAILED');
  const reason = !ok && typeof result.reason === 'string' && result.reason.trim()
    ? result.reason.trim().slice(0, 200)
    : undefined;
  const causeCode = !ok && typeof result.causeCode === 'string' && /^[A-Z0-9_]{2,64}$/u.test(result.causeCode.trim())
    ? result.causeCode.trim()
    : undefined;
  const toolName = typeof event?.context?.toolName === 'string' && /^[a-z0-9._-]{1,80}$/iu.test(event.context.toolName.trim())
    ? event.context.toolName.trim()
    : undefined;
  const toolCallId = typeof event?.context?.toolCallId === 'string' && /^[A-Za-z0-9._:/-]{1,160}$/u.test(event.context.toolCallId.trim())
    ? event.context.toolCallId.trim()
    : undefined;
  const searchEngine = typeof event?.context?.searchEngine === 'string' && /^[a-z0-9._-]{1,40}$/iu.test(event.context.searchEngine.trim())
    ? event.context.searchEngine.trim()
    : undefined;
  const httpDurationMs = Number.isInteger(result.httpDurationMs) && result.httpDurationMs >= 0
    ? result.httpDurationMs
    : (event?.capability === 'network.request' && Number.isInteger(result.durationMs) && result.durationMs >= 0
        ? result.durationMs
        : undefined);
  const redirectHops = Number.isInteger(result.redirectHops) && result.redirectHops >= 1
    ? result.redirectHops
    : (Number.isInteger(event?.context?.redirectHops) && event.context.redirectHops >= 1
        ? event.context.redirectHops
        : undefined);
  const host = event?.capability === 'network.request'
    && typeof event?.request?.host === 'string'
    && event.request.host.trim()
    ? event.request.host.trim().slice(0, 253)
    : undefined;
  return {
    ...(toolName ? { toolName } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(searchEngine ? { searchEngine } : {}),
    ...(httpDurationMs !== undefined ? { httpDurationMs } : {}),
    ...(redirectHops !== undefined ? { redirectHops } : {}),
    ...(host ? { host } : {}),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(causeCode ? { causeCode } : {}),
    ...(reason ? { reason } : {}),
    ...(result.timedOut === true ? { timedOut: true } : {}),
    ...(result.aborted === true ? { aborted: true } : {}),
    ...(result.circuitBroken === true ? { circuitBroken: true } : {}),
    ...(Number.isInteger(result.timeoutMs) && result.timeoutMs >= 0 && result.timeoutMs <= MAX_PROCESS_TIMEOUT_MS
      ? { timeoutMs: result.timeoutMs }
      : {}),
    ...(Number.isInteger(result.exitCode) ? { exitCode: result.exitCode } : {}),
    ...(Number.isInteger(result.processDurationMs) && result.processDurationMs >= 0
      ? { processDurationMs: result.processDurationMs }
      : {})
  };
}

/**
 * Wires workspace, RuntimeSafetyMonitor, PlatformExecutor, LeaseProvider,
 * ToolRegistry, MCP/Playwright read-only hosts, built-in/dynamic plugins,
 * and the metered/custom-instructed model provider for a single task run.
 */
export async function wireTaskWorkspaceAndPlugins({
  runId,
  prompt,
  mode,
  releaseChannel,
  requestedWorkspace,
  deferredWorkspace,
  getWorkspaceRoot,
  setWorkspaceRoot,
  getParentFacts,
  getThread,
  setThread,
  threads,
  getActiveSnapshotDigest,
  setActiveSnapshotDigest,
  getCurrentModelIdentity,
  setCurrentModelIdentity,
  runtimeStorePaths,
  approvedCapabilities,
  approvedCommands,
  strictLeaseCommands = false,
  approvedNetworkTargets,
  getAccessMode: providedGetAccessMode,
  requiresWorkspaceMutation,
  requiresBuildTestExecution,
  requiresDeliverableCreation = false,
  executableBuildRequest = false,
  taskClass = 'unknown',
  recentThreadContext = '',
  imageCount = 0,
  decisionEngine,
  decisionConfig,
  mcpConfigPath,
  connectorsConfigPath,
  leaseTtlMs,
  requestApproval,
  cancelSubagentApproval,
  gateDecisionFor,
  approvalContexts,
  approvalInterface,
  clarificationSession,
  executionState,
  concurrentGitLedger,
  trajectory,
  appendGitAuditCheckpoint,
  appendActionEvent,
  startGitAudit,
  emitEvent,
  setRuntimePhase,
  taskAbortController,
  controlKernel,
  modelConfig,
  defaultModelId,
  evolutionStore,
  evolutionEvaluationStore,
  evolutionVerificationToken,
  pluginGovernanceStore,
  pluginRoot,
  skillsDir,
  knowledgeDir,
  councilsDir,
  schedulesPath,
  memoryJournal,
  contextPort,
  attachmentStorePath,
  locateMemories,
  getTrustedSourceEventIds,
  isRunTaintedByUntrustedWeb,
  diagnosticStores,
  logger
}) {
  const workspaceExcludedPaths = [...runtimeStorePaths, ...runtimeStorePaths.map((value) => `${value}.lock`)];
  const [
    { Context },
    { createEvolutionRegistryPlugin },
    { createModelPlugins },
    { taskRunnerPlugin },
    { executorPlugin, executorToolsPlugin },
    { ReadonlyWorkspace, readonlyWorkspacePlugin },
    { createToolRegistry, registerReadonlyWorkspaceTools, toolRegistryPlugin }
  ] = await Promise.all([
    import('@deepseek-ai/cordis'),
    import('../plugins/evolution-registry.mjs'),
    import('../plugins/model-deepseek.mjs'),
    import('../plugins/task-runner.mjs'),
    import('../plugins/executor.mjs'),
    import('../plugins/workspace-readonly.mjs'),
    import('../tool-registry.mjs')
  ]);

  const root = new Context();
  const getAccessMode = typeof providedGetAccessMode === 'function' ? providedGetAccessMode : () => readAccessMode();
  const { hostReadProtectedPaths, hostProtectedPaths } = buildHostProtectedPaths({
    requestedWorkspace,
    runtimeStorePaths,
    env: process.env
  });

  const workspace = new ReadonlyWorkspace(getWorkspaceRoot(), {
    excludedPaths: workspaceExcludedPaths,
    getAccessMode,
    protectedPaths: hostReadProtectedPaths
  });
  const monitor = new RuntimeSafetyMonitor({
    workspaceRoot: getWorkspaceRoot(),
    releaseChannel,
    getAccessMode,
    protectedPaths: hostProtectedPaths,
    ...(approvedNetworkTargets.length ? { networkTargets: approvedNetworkTargets } : {}),
    ...executionOptions(mode)
  });

  const onSelfTerminationRequested = (request) => {
    hostRunState.taskSelfTerminationRequest ??= {
      pid: request.pid,
      force: request.force === true,
      owner: request.owner === 'desktop' ? 'desktop' : 'runtime',
      action: request.action,
      command: request.command,
      args: Array.isArray(request.args) ? [...request.args] : [],
      requestedAtMs: Date.now()
    };
  };
  let lastToolProgressKey = '';
  const onOutputLine = ({ line, action }) => {
    const progress = parseBuildStageProgressLine(line);
    if (!progress) return;
    const progressKey = `${progress.stage}:${progress.label}`;
    if (progressKey === lastToolProgressKey) return;
    lastToolProgressKey = progressKey;
    const tool = action === ACTIONS.TEST ? 'test.execute' : 'shell.execute';
    emitEvent('tool.progress', {
      tool,
      stage: progress.stage,
      label: progress.label,
      ...(progress.holderPid ? { holderPid: progress.holderPid } : {}),
      ...(progress.waitedMs !== undefined ? { waitedMs: progress.waitedMs } : {})
    });
  };
  const executor = createPlatformExecutor({ monitor, onSelfTerminationRequested, onOutputLine });
  const snapshot = deferredWorkspace
    ? { granted: false, deferred: true, entries: [], sections: [], snapshotDigest: sha256Digest(`workspace-unopened:${runId}`) }
    : {};
  let workspacePreparation;
  const readonlyDiagnostics = isReadonlyTaskDiagnosticsPrompt(prompt);
  const snapshotOptions = { includeFileContents: false };

  const publishWorkspaceSnapshot = async () => {
    const { granted, rootLabel, snapshotDigest, entries } = snapshot;
    emitEvent('workspace.snapshot', { granted, rootLabel, snapshotDigest, entryCount: entries.length });
    await trajectory.append({ runId, kind: 'WorkspaceSnapshotCreated', payload: { granted, snapshotDigest, entryCount: entries.length } });
  };

  const ensureProjectWorkspace = () => {
    if (!deferredWorkspace) return;
    if (!workspacePreparation) {
      workspacePreparation = (async () => {
        setRuntimePhase('WORKSPACE_PREPARATION');
        const claimPolicy = await resolveWorkspaceClaimPolicy({
          prompt,
          requiresWorkspaceMutation,
          requiresBuildTestExecution,
          requiresDeliverableCreation,
          executableBuildRequest,
          taskClass,
          requestedWorkspace,
          recentThreadContext,
          imageCount,
          decisionEngine,
          decisionConfig,
          signal: taskAbortController.signal
        });
        emitEvent('workspace_isolation.selected', {
          strategy: claimPolicy.strategy,
          preferPrimary: claimPolicy.preferPrimary,
          readOnly: claimPolicy.readOnly,
          source: claimPolicy.source,
          reasonCode: claimPolicy.reasonCode
        });
        const claimed = await claimDesktopWorkspace(approvalInterface, emitEvent, taskAbortController.signal, {
          preferPrimary: claimPolicy.preferPrimary,
          readOnly: claimPolicy.readOnly
        });
        if (Array.isArray(claimed.sharedWithOccupants) && claimed.sharedWithOccupants.length > 0) {
          const occupancyPayload = {
            mode: 'shared_primary',
            workspace: claimed.path,
            ...(claimed.sharedReason ? { reason: claimed.sharedReason } : {}),
            occupants: claimed.sharedWithOccupants
          };
          emitEvent('workspace.occupancy_notice', occupancyPayload);
          await trajectory.append({ runId, kind: 'WorkspaceOccupancyObserved', payload: occupancyPayload });
        }
        const path = canonicalWorkspacePath(claimed.path);
        const claimedWorktree = claimed.worktree;
        taskAbortController.signal.throwIfAborted();
        let thread = getThread();
        if (thread.cwd && !sameThreadWorkspace(thread.cwd, path, claimedWorktree)) throw new Error('THREAD_WORKSPACE_MISMATCH');
        if (!thread.cwd) {
          thread = await threads.bindWorkspace(thread.id, threadHomeForWorkspace(path, claimedWorktree));
          setThread(thread);
        }
        workspace.bindWorkspace(path);
        monitor.bindWorkspace(path);
        setWorkspaceRoot(path);
        if (readonlyDiagnostics) {
          Object.assign(snapshot, {
            granted: true,
            rootLabel: basename(path),
            entries: [],
            sections: [],
            snapshotDigest: sha256Digest(`readonly-diagnostics:${runId}:${path}`),
            deferred: false,
            ...(claimedWorktree ? { worktree: claimedWorktree } : {})
          });
          setActiveSnapshotDigest(snapshot.snapshotDigest);
        } else {
          await startGitAudit();
          setRuntimePhase('WORKSPACE_SNAPSHOT');
          Object.assign(snapshot, await workspace.snapshot(snapshotOptions), {
            deferred: false,
            ...(claimedWorktree ? { worktree: claimedWorktree } : {})
          });
          setActiveSnapshotDigest(snapshot.snapshotDigest);
          await publishWorkspaceSnapshot();
        }
      })();
    }
    return workspacePreparation;
  };

  const networkAdapter = new RestrictedNetworkAdapter({ monitor });
  const leaseProvider = createExplicitLeaseProvider({
    monitor,
    capabilities: approvedCapabilities,
    commands: approvedCommands,
    strictCommands: strictLeaseCommands,
    ...(approvedNetworkTargets.length ? { networkTargets: approvedNetworkTargets } : {}),
    ...(leaseTtlMs === undefined ? {} : { ttlMs: leaseTtlMs }),
    requestApproval,
    gateDecisionFor,
    getWorkspaceAccessMode: getAccessMode,
    controlKernel,
    runId,
    onLeaseIssued: async ({ capability, request, lease }) => {
      const context = approvalContexts.get(executionDigest({ capability, request }));
      if (!context?.intent) return;
      await executionState.transition(context.intent.recordId, 'EXECUTING');
      const currentModelIdentity = getCurrentModelIdentity();
      const activeSnapshotDigest = getActiveSnapshotDigest();
      const persistedLease = await executionState.createLease({
        runId,
        intentId: context.intent.recordId,
        approvalId: context.approval?.recordId,
        capability,
        request,
        commands: lease.commands,
        expiresAt: lease.expiresAt,
        requestDigest: context.intent.requestDigest,
        snapshotDigest: activeSnapshotDigest,
        scope: context.scopeSnapshot,
        bindingSnapshot: currentModelIdentity ? [currentModelIdentity] : [],
        capabilitySnapshot: context.capabilitySnapshot,
        releaseChannel,
        executorIdentity: executorDescriptor().id,
        operationId: context.intent.operationId,
        policyVersion: 'runtime-safety-1'
      });
      context.leaseRecordId = persistedLease.recordId;
      lease.bindLeaseRecordId?.(persistedLease.recordId);
      await executionState.transition(persistedLease.recordId, 'ACTIVE');
      await appendGitAuditCheckpoint('ACTION_AUTHORIZED', {
        operationId: context.intent.operationId,
        intentId: context.intent.recordId,
        approvalId: context.approval?.recordId,
        leaseId: persistedLease.recordId
      }, { capability, scopeSnapshotDigest: context.scopeSnapshot?.snapshotDigest });
      await appendActionEvent('ActionAuthorized', {
        operationId: context.intent.operationId,
        intentId: context.intent.recordId,
        approvalId: context.approval?.recordId,
        leaseId: persistedLease.recordId,
        capability,
        scopeSnapshotDigest: context.scopeSnapshot?.snapshotDigest
      });
      emitEvent('lease.issued', {
        leaseId: persistedLease.recordId,
        intentId: context.intent.recordId,
        capability,
        expiresAt: lease.expiresAt,
        snapshotDigest: activeSnapshotDigest,
        policyVersion: 'runtime-safety-1'
      });
    }
  });

  const toolRegistry = createToolRegistry({
    allowSideEffects: true,
    strictInvocationPersistence: true,
    maxOutputBytes: MAX_BOUNDED_OUTPUT,
    maxOutputChars: MAX_BOUNDED_OUTPUT,
    onInvocation: (summary) => trajectory.append({
      runId,
      kind: 'ToolInvocationCompleted',
      payload: summary,
      sensitivity: 'SECURITY_AUDIT'
    })
  });
  registerReadonlyWorkspaceTools(toolRegistry, workspace);
  if (approvalInterface) registerUserClarificationTool(toolRegistry, clarificationSession);

  const mcpHost = createMcpReadOnlyHost({ config: await loadMcpConfig(mcpConfigPath), controlKernel });

  const leaseHooks = {
    onLeaseStarted: async (event) => {
        const context = approvalContexts.get(executionDigest({ capability: event.capability, request: event.request }));
        if (!context?.leaseRecordId || !context.intent) throw new Error('EXECUTION_LEASE_CONTEXT_MISSING');
        await executionState.claimLease(context.leaseRecordId, {
          requestDigest: context.intent.requestDigest,
          operationId: context.intent.operationId
        });
        const leaseStartedAtMs = Date.now();
        const leasedAudit = await appendGitAuditCheckpoint('ACTION_LEASED', {
          operationId: context.intent.operationId,
          intentId: context.intent.recordId,
          leaseId: context.leaseRecordId
        }, { capability: event.capability, scopeSnapshotDigest: context.scopeSnapshot?.snapshotDigest });
        context.preExecutionObservation = leasedAudit.observation ?? leasedAudit.checkpoint?.observation ?? leasedAudit.event?.payload?.observation;
        context.preExecutionStartedAtMs = Number.isFinite(context.preExecutionObservation?.observedAtMs)
          ? Math.min(leaseStartedAtMs, context.preExecutionObservation.observedAtMs)
          : leaseStartedAtMs;
        if (context.scopeSnapshot?.allowedPathScope === 'WORKSPACE_GIT' && context.preExecutionObservation?.available === true) {
          await concurrentGitLedger.recordStarted({
            leaseId: context.leaseRecordId,
            runId,
            operationId: context.intent.operationId,
            beforeObservation: context.preExecutionObservation,
            startedAtMs: context.preExecutionStartedAtMs
          }).catch(() => {});
        }
        await appendActionEvent('ActionLeased', {
          operationId: context.intent.operationId,
          intentId: context.intent.recordId,
          leaseId: context.leaseRecordId,
          capability: event.capability,
          scopeSnapshotDigest: context.scopeSnapshot?.snapshotDigest
        });
        emitEvent('lease.claimed', {
          leaseId: context.leaseRecordId,
          intentId: context.intent.recordId,
          operationId: context.intent.operationId,
          capability: event.capability
        });
      },
      onLeaseConsumed: async (event) => {
        const contextKey = executionDigest({ capability: event.capability, request: event.request });
        const context = approvalContexts.get(contextKey);
        if (!context?.leaseRecordId) return;
        const ok = event.result?.ok === true;
        const readOnlyAction = event.capability === CAPABILITIES.NETWORK
          || (event.capability === 'shell.execute' && isReadOnlyGitAuditShellCommand(event.request));
        const executedAudit = await appendGitAuditCheckpoint(ok ? 'ACTION_EXECUTED' : 'ACTION_FAILED', {
          operationId: context.intent.operationId,
          intentId: context.intent.recordId,
          leaseId: context.leaseRecordId
        }, {
          capability: event.capability,
          ok,
          scopeSnapshotDigest: context.scopeSnapshot?.snapshotDigest,
          ...(readOnlyAction ? { readOnly: true } : {})
        });
        const postObservation = executedAudit.observation ?? executedAudit.checkpoint?.observation ?? executedAudit.event?.payload?.observation;
        const postExecutionCompletedAtMs = Date.now();
        let observed = compareGitObservations(
          context.preExecutionObservation,
          postObservation,
          context.scopeSnapshot
        );
        if (context.scopeSnapshot?.allowedPathScope === 'WORKSPACE_GIT') {
          if (observed.ok) {
            await concurrentGitLedger.recordCompleted({
              leaseId: context.leaseRecordId,
              runId,
              operationId: context.intent.operationId,
              beforeObservation: context.preExecutionObservation,
              afterObservation: postObservation,
              startedAtMs: context.preExecutionStartedAtMs,
              completedAtMs: postExecutionCompletedAtMs,
              securityMetadataChanged: observed.securityMetadataChanged,
              criticalGitDrift: false
            }).catch(() => {});
          } else {
            await concurrentGitLedger.recordFailed({
              leaseId: context.leaseRecordId,
              runId,
              operationId: context.intent.operationId,
              beforeObservation: context.preExecutionObservation,
              startedAtMs: context.preExecutionStartedAtMs,
              completedAtMs: postExecutionCompletedAtMs
            }).catch(() => {});
          }
        } else if (
          !observed.ok
          && observed.metadataChanged
          && !observed.securityMetadataChanged
          && observed.outOfScopePathDigests.length === 0
          && context.preExecutionObservation?.available === true
          && postObservation?.available === true
          && context.preExecutionObservation.repositoryRootDigest
          && context.preExecutionObservation.repositoryRootDigest === postObservation.repositoryRootDigest
          && context.preExecutionObservation.metadataLinkDetected === postObservation.metadataLinkDetected
        ) {
          const windowStartMs = Number.isFinite(context.preExecutionStartedAtMs)
            ? context.preExecutionStartedAtMs
            : (Number.isFinite(context.preExecutionObservation?.observedAtMs) ? context.preExecutionObservation.observedAtMs : postExecutionCompletedAtMs);
          const windowEndMs = Math.max(
            postExecutionCompletedAtMs,
            Number.isFinite(postObservation?.observedAtMs) ? postObservation.observedAtMs : postExecutionCompletedAtMs
          );
          const attributed = await concurrentGitLedger.resolveAttribution({
            repositoryRootDigest: context.preExecutionObservation.repositoryRootDigest,
            excludeRunId: runId,
            windowStartMs,
            windowEndMs,
            evaluate: (concurrentGitMutations) => compareGitObservations(
              context.preExecutionObservation,
              postObservation,
              context.scopeSnapshot,
              { concurrentGitMutations, windowStartMs, windowEndMs }
            )
          }).catch(() => null);
          if (attributed) observed = attributed;
        }
        const IN_PROCESS_WRITE_ACTIONS = new Set([
          ACTIONS.WRITE_FILE,
          'build_drama',
          'patch_drama',
          'build_presentation',
          'patch_presentation',
          'diagram.build',
          'diagram.patch'
        ]);
        const isAuthorizedInProcessFileWrite = () => {
          if (event.capability !== CAPABILITIES.WRITE_FILE) return false;
          if (event.result?.ok !== true || !IN_PROCESS_WRITE_ACTIONS.has(event.result?.action)) return false;
          const bible = event.result?.characterBible;
          const outputPaths = [
            event.result?.path,
            event.result?.htmlPath,
            event.result?.srtPath,
            event.result?.previewHtmlPath,
            event.result?.pngPath,
            ...(bible?.saved === true ? [
              bible.path,
              ...(Array.isArray(bible.savedRefPaths) ? bible.savedRefPaths : [])
            ] : [])
          ].filter((p) => typeof p === 'string' && p.trim().length > 0);
          if (outputPaths.length === 0) return false;
          const allowedRoots = context.scopeSnapshot?.allowedPathRoots;
          if (!Array.isArray(allowedRoots) || allowedRoots.length === 0) return false;
          const currentWorkspaceRoot = getWorkspaceRoot();
          if (!currentWorkspaceRoot) return false;
          const resolvedRoot = resolve(currentWorkspaceRoot);
          return outputPaths.every((rawPath) => {
            const resolvedTarget = resolve(currentWorkspaceRoot, rawPath);
            const rel = relative(resolvedRoot, resolvedTarget).replaceAll('\\', '/').replace(/^\.\//u, '');
            if (!rel || rel === '.' || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return false;
            const normalizedRel = process.platform === 'win32' ? rel.toLowerCase() : rel;
            return allowedRoots.includes(sha256Digest(normalizedRel));
          });
        };
        if (
          !observed.ok
          && observed.observationComplete
          && !observed.metadataChanged
          && !observed.securityMetadataChanged
          && observed.outOfScopePathDigests.length > 0
          && isAuthorizedInProcessFileWrite()
        ) {
          // RestrictedWindowsExecutor.#write performs an in-process single-path
          // fs write to an authorized, canonicalized target and cannot spawn
          // subprocesses or mutate other repository files. When Git metadata is
          // untouched and only unrelated working-tree paths changed during the
          // pre/post snapshot window, attribute them as external workspace drift
          // rather than falsely failing the write with SCOPE_VIOLATION.
          observed = {
            ...observed,
            ok: true,
            externalWorkspaceDriftObserved: true,
            externalWorkspaceDriftCount: observed.outOfScopePathDigests.length
          };
        }
        if (observed.auditDegraded) {
          await appendGitAuditCheckpoint('ACTION_OBSERVATION_DEGRADED', {
            operationId: context.intent.operationId,
            intentId: context.intent.recordId,
            leaseId: context.leaseRecordId
          }, {
            capability: event.capability,
            scopeSnapshotDigest: context.scopeSnapshot?.snapshotDigest,
            auditStatus: 'AUDIT_DEGRADED',
            scopeResult: observed
          });
        }
        if (!observed.ok) {
          await appendActionEvent('ActionFailed', {
            operationId: context.intent.operationId,
            intentId: context.intent.recordId,
            leaseId: context.leaseRecordId,
            capability: event.capability,
            errorCode: 'SCOPE_VIOLATION',
            scopeResultDigest: sha256Digest(JSON.stringify(observed))
          });
          await executionState.revokeLease(context.leaseRecordId, 'SCOPE_VIOLATION');
          await executionState.transition(context.intent.recordId, 'FAILED', { reason: 'SCOPE_VIOLATION' });
          await appendGitAuditCheckpoint('SCOPE_VIOLATION', {
            operationId: context.intent.operationId,
            intentId: context.intent.recordId,
            leaseId: context.leaseRecordId
          }, {
            capability: event.capability,
            scopeSnapshotDigest: context.scopeSnapshot?.snapshotDigest,
            auditStatus: 'SCOPE_VIOLATION',
            scopeResult: observed
          });
          const scopeReasons = [];
          if (observed.outOfScopePathDigests.length > 0) scopeReasons.push(`outOfScopePaths=${observed.outOfScopePathDigests.length}`);
          if (observed.securityMetadataChanged) scopeReasons.push('gitSecurityMetadataChanged=true');
          else if (observed.metadataChanged) scopeReasons.push('gitMetadataChanged=true');
          if (ok) scopeReasons.push('effectApplied=true');
          const scopeErr = new Error(scopeReasons.length > 0 ? `SCOPE_VIOLATION: ${scopeReasons.join(', ')}` : 'SCOPE_VIOLATION');
          scopeErr.code = 'SCOPE_VIOLATION';
          scopeErr.scopeDetails = {
            outOfScopePathCount: observed.outOfScopePathDigests.length,
            metadataChanged: observed.metadataChanged === true,
            securityMetadataChanged: observed.securityMetadataChanged === true,
            effectApplied: ok
          };
          throw scopeErr;
        }
        const outcomeDigest = sha256Digest(JSON.stringify(event.result ?? {}));
        const outcomeFields = buildActionOutcomeFields(event, ok);
        await appendActionEvent(ok ? 'ActionExecuted' : 'ActionFailed', {
          operationId: context.intent.operationId,
          intentId: context.intent.recordId,
          leaseId: context.leaseRecordId,
          capability: event.capability,
          ok,
          outcomeDigest,
          ...(observed.concurrentGitMutationAttributed === true ? {
            concurrentGitMutationAttributed: true,
            attributedLeaseIds: observed.attributedLeaseIds
          } : {}),
          ...(observed.externalWorkspaceDriftObserved === true ? {
            externalWorkspaceDriftObserved: true,
            externalWorkspaceDriftCount: observed.externalWorkspaceDriftCount
          } : {}),
          ...outcomeFields
        });
        const outcomeReason = ok
          ? 'EXECUTION_SUCCEEDED'
          : outcomeFields.errorCode
            ?? (event.result?.timedOut === true
              ? 'EXECUTION_TIMED_OUT'
              : event.result?.aborted === true
                ? 'EXECUTION_ABORTED'
                : 'EXECUTOR_RESULT_FAILED');
        await executionState.completeLease(context.leaseRecordId, {
          ok,
          outcomeDigest,
          reason: outcomeReason,
          ...(ok ? {} : { errorCode: outcomeReason })
        });
        await executionState.transition(context.intent.recordId, ok ? 'COMPLETED' : 'FAILED', { reason: outcomeReason });
        approvalContexts.delete(contextKey);
        emitEvent('lease.consumed', { leaseId: context.leaseRecordId, intentId: context.intent.recordId, capability: event.capability, ok });
      },
      onLeaseFailed: async (event) => {
        const contextKey = executionDigest({ capability: event.capability, request: event.request });
        const context = approvalContexts.get(contextKey);
        if (!context) return;
        if (context.scopeSnapshot?.allowedPathScope === 'WORKSPACE_GIT' && context.leaseRecordId) {
          await concurrentGitLedger.recordFailed({
            leaseId: context.leaseRecordId,
            runId,
            operationId: context.intent?.operationId,
            beforeObservation: context.preExecutionObservation,
            startedAtMs: context.preExecutionStartedAtMs,
            completedAtMs: Date.now()
          }).catch(() => {});
        }
        const message = event.error instanceof Error ? event.error.message : String(event.error ?? 'LEASE_EXECUTION_FAILED');
        const errCode = event.error?.code ?? message;
        if (isClassifiedLeaseFailure(errCode)) {
          approvalContexts.delete(contextKey);
          return;
        }
        if (context.leaseRecordId) {
          await executionState.revokeLease(context.leaseRecordId, 'EXECUTION_OUTCOME_UNCERTAIN').catch(() => {});
        }
        if (context.intent?.recordId) {
          const intent = executionState.get(context.intent.recordId);
          if (intent && ['PROPOSED', 'SAFETY_EVALUATING', 'WAITING_APPROVAL', 'APPROVED', 'EXECUTING'].includes(intent.state)) {
            const next = intent.state === 'EXECUTING' ? 'FAILED' : 'REJECTED';
            await executionState.transition(context.intent.recordId, next, { reason: 'EXECUTION_OUTCOME_UNCERTAIN' }).catch(() => {});
          }
        }
        const networkHost = event.capability === 'network.request'
          && typeof event.request?.host === 'string'
          && event.request.host.trim()
          ? event.request.host.trim().slice(0, 253)
          : undefined;
        const toolName = typeof event.context?.toolName === 'string'
          && /^[a-z0-9._-]{1,80}$/iu.test(event.context.toolName.trim())
          ? event.context.toolName.trim()
          : undefined;
        const toolCallId = typeof event.context?.toolCallId === 'string'
          && /^[A-Za-z0-9._:/-]{1,160}$/u.test(event.context.toolCallId.trim())
          ? event.context.toolCallId.trim()
          : undefined;
        const searchEngine = typeof event.context?.searchEngine === 'string'
          && /^[a-z0-9._-]{1,40}$/iu.test(event.context.searchEngine.trim())
          ? event.context.searchEngine.trim()
          : undefined;
        const causeCode = typeof event.error?.causeCode === 'string' && /^[A-Z0-9_]{2,64}$/u.test(event.error.causeCode.trim())
          ? event.error.causeCode.trim()
          : typeof event.error?.cause?.code === 'string' && /^[A-Z0-9_]{2,64}$/u.test(event.error.cause.code.trim())
            ? event.error.cause.code.trim()
            : undefined;
        const resolvedErrorCode = typeof event.error?.code === 'string' && /^[A-Z0-9_]{2,96}$/u.test(event.error.code.trim())
          ? event.error.code.trim()
          : trajectoryErrorPayload(event.error instanceof Error ? event.error : new Error(message)).code;
        const payload = {
          ...(context.leaseRecordId ? { leaseId: context.leaseRecordId } : {}),
          ...(context.intent?.recordId ? { intentId: context.intent.recordId } : {}),
          capability: event.capability,
          ...(toolName ? { toolName } : {}),
          ...(toolCallId ? { toolCallId } : {}),
          ...(searchEngine ? { searchEngine } : {}),
          ...(networkHost ? { host: networkHost } : {}),
          errorCode: resolvedErrorCode,
          ...(causeCode ? { causeCode } : {}),
          ...(event.error?.timedOut === true ? { timedOut: true } : {}),
          ...(Number.isInteger(event.error?.timeoutMs) && event.error.timeoutMs >= 1 && event.error.timeoutMs <= MAX_PROCESS_TIMEOUT_MS
            ? { timeoutMs: event.error.timeoutMs }
            : {})
        };
        emitEvent('lease.failed', payload);
        await trajectory.append({
          runId,
          kind: 'LeaseExecutionFailed',
          payload,
          sensitivity: 'SECURITY_AUDIT'
        }).catch(() => {});
        await appendActionEvent('ActionFailed', {
          ...payload,
          operationId: context.intent?.operationId,
          outcomeDigest: sha256Digest(JSON.stringify(payload))
        }).catch(() => {});
        await appendGitAuditCheckpoint('ACTION_FAILED', {
          operationId: context.intent?.operationId,
          intentId: context.intent?.recordId,
          leaseId: context.leaseRecordId
        }, { capability: event.capability, errorCode: payload.errorCode }).catch(() => {});
        approvalContexts.delete(contextKey);
      }
  };

  let playwrightHost;
  if (approvedNetworkTargets.length > 0) {
    playwrightHost = createPlaywrightWorkerHost({ targets: approvedNetworkTargets });
    registerPlaywrightTools(toolRegistry, playwrightHost, {
      leaseProvider,
      monitor,
      ...leaseHooks,
      runId,
      targets: approvedNetworkTargets
    });
  }

  await mcpHost.connectAndRegister(toolRegistry, {
    leaseProvider,
    monitor,
    controlKernel,
    ...leaseHooks
  });

  let activeModelProviderRef;
  let resolveModelEntryProviderRef;
  const presentationVisionReviewer = createModelVisionReviewer({
    getActiveProvider: () => activeModelProviderRef,
    resolveModelEntryProvider: (entry) => (typeof resolveModelEntryProviderRef === 'function' ? resolveModelEntryProviderRef(entry) : undefined),
    modelConfig,
    onVisionSwitch: async (details) => {
      if (details?.toModel) {
        setCurrentModelIdentity({
          provider: details.toProvider ?? modelConfig?.provider,
          protocol: modelConfig?.protocol,
          model: details.toModel
        });
      }
      emitEvent('model.vision_switched', details);
    },
    onVisionRestore: async (details) => {
      if (activeModelProviderRef?.model) {
        setCurrentModelIdentity({
          provider: activeModelProviderRef.provider,
          protocol: activeModelProviderRef.protocol,
          model: activeModelProviderRef.model
        });
      }
      emitEvent('model.vision_restored', details);
    },
    logger
  });
  const presentationContentReviewer = createModelContentReviewer({
    getActiveProvider: () => activeModelProviderRef,
    resolveModelEntryProvider: (entry) => (typeof resolveModelEntryProviderRef === 'function' ? resolveModelEntryProviderRef(entry) : undefined),
    modelConfig,
    logger
  });
  registerPresentationTools(toolRegistry, {
    leaseProvider,
    monitor,
    ...leaseHooks,
    visionReviewer: presentationVisionReviewer,
    contentReviewer: presentationContentReviewer
  });
  registerDiagramTools(toolRegistry, {
    leaseProvider,
    monitor,
    ...leaseHooks,
    visionReviewer: presentationVisionReviewer
  });
  const loadHostProviderSecret = (envName) => {
    const clean = String(envName || '').trim();
    if (!clean) return '';
    if (process.env[clean] && String(process.env[clean]).trim()) return String(process.env[clean]).trim();
    if (process.platform === 'win32' && !process.env.NODE_TEST_CONTEXT && process.env.DDA_DISABLE_SYSTEM_ENV_REFRESH !== '1') {
      const regMerged = getCachedWindowsSystemEnv()?.merged ?? {};
      const matchKey = Object.keys(regMerged).find((key) => key.toLowerCase() === clean.toLowerCase());
      if (matchKey && typeof regMerged[matchKey] === 'string' && regMerged[matchKey].trim()) {
        return regMerged[matchKey].trim();
      }
    }
    if (!hostConfigDir) return '';
    try {
      const raw = readFileSync(join(hostConfigDir, 'provider-secrets.json'), 'utf8');
      const parsed = JSON.parse(raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw);
      const map = parsed?.secrets && typeof parsed.secrets === 'object' ? parsed.secrets : parsed;
      const val = map?.[clean];
      return typeof val === 'string' && val.trim() ? val.trim() : '';
    } catch {
      return '';
    }
  };
  registerDramaTools(toolRegistry, {
    leaseProvider,
    monitor,
    ...leaseHooks,
    contentReviewer: presentationContentReviewer,
    visionReviewer: presentationVisionReviewer,
    getImageConfig: () => modelConfig?.imageGeneration ?? null,
    getModelConfig: () => modelConfig ?? null,
    resolveSecret: loadHostProviderSecret
  });
  registerSkillTools(toolRegistry, {
    skillsDir,
    getWorkspaceRoot,
    isRunTaintedByUntrustedWeb,
    leaseProvider,
    ...leaseHooks
  });
  registerMemoryTools(toolRegistry, {
    memoryJournal,
    contextPort,
    knowledgeDir,
    getWorkspaceRoot,
    getThread,
    threads,
    trajectory,
    attachmentStorePath,
    getRunId: () => runId,
    getTrustedSourceEventIds,
    isRunTaintedByUntrustedWeb,
    locateMemories,
    leaseProvider,
    ...leaseHooks
  });
  registerOcrTools(toolRegistry, {
    getWorkspaceRoot,
    getAccessMode,
    protectedPaths: hostReadProtectedPaths,
    excludedPaths: workspaceExcludedPaths
  });
  registerCouncilManagementTools(toolRegistry, {
    councilsDir,
    leaseProvider,
    ...leaseHooks
  });
  registerScheduleTools(toolRegistry, {
    schedulesPath,
    getWorkspaceRoot,
    getAccessMode,
    leaseProvider,
    ...leaseHooks
  });
  if (process.env.DDA_SUPERAGENT_WORKER !== '1') {
    registerSuperagentTools(toolRegistry, {
      getWorkspaceRoot,
      getAccessMode,
      leaseProvider,
      ...leaseHooks
    });
  }
  registerBothubTools(toolRegistry, {
    getWorkspaceRoot,
    getAccessMode,
    leaseProvider,
    ...leaseHooks
  });

  const resolvedConnectorsPath = connectorsConfigPath || defaultConnectorsConfigPath();
  const resolvedConnectorSecretsPath = defaultConnectorSecretsPath();
  let connectorHost;
  let connectorStatuses = [];
  try {
    connectorHost = await loadAndCreateConnectorHost({
      configPath: resolvedConnectorsPath,
      secretsPath: resolvedConnectorSecretsPath
    });
    const connected = await connectorHost.connectAndRegister(toolRegistry, {
      leaseProvider,
      monitor,
      controlKernel,
      ...leaseHooks
    });
    connectorStatuses = connected.statuses;
    if (connectorStatuses.length > 0) {
      emitEvent('connectors.loaded', {
        count: connectorStatuses.length,
        ready: connectorStatuses.filter((item) => item.state === 'READY').length,
        connectors: connectorStatuses.map((item) => ({
          id: item.id,
          type: item.type,
          state: item.state,
          toolCount: item.tools.length,
          ...(item.error ? { error: item.error } : {})
        }))
      });
    }
  } catch (error) {
    logger?.warn?.(`connectors load warning | runId=${runId} | error=${error instanceof Error ? error.message : String(error)}`);
  }

  const plugins = [
    readonlyWorkspacePlugin(workspace),
    toolRegistryPlugin(toolRegistry),
    executorPlugin(executor, executorDescriptor().pluginId),
    executorToolsPlugin({
      leaseProvider,
      workspace,
      includeReadOnlyPatchTools: true,
      webLookupCache: new Map(),
      ...(approvedNetworkTargets.length > 0 ? {
        networkAdapter,
        ...(playwrightHost ? { browserFallback: ({ url, timeoutMs, maxChars }) => playwrightHost.open({ runId, url, timeoutMs, maxChars }) } : {})
      } : {}),
      ...leaseHooks
    }),
    createEvolutionRegistryPlugin({ storagePath: evolutionStore, eventStore: trajectory.harnessEventStore }),
    ...createModelPlugins(modelConfig),
    taskRunnerPlugin
  ];
  for (const plugin of plugins) await root.plugin(plugin);

  let evolutionEvaluator;
  let evolutionEvaluationError;
  try {
    const evolutionControl = new EvolutionControlStore({ eventStore: trajectory.harnessEventStore });
    await evolutionControl.load();
    evolutionEvaluator = createEvolutionEvaluator({
      registry: root.evolutionRegistry,
      storagePath: evolutionEvaluationStore,
      eventStore: trajectory.harnessEventStore,
      verificationToken: evolutionVerificationToken,
      control: evolutionControl
    });
    await evolutionEvaluator.load();
  } catch (error) {
    evolutionEvaluationError = String(error instanceof Error ? error.message : error).slice(0, 120);
    evolutionEvaluator = undefined;
  }

  const pluginGovernance = createPluginGovernance({
    storagePath: pluginGovernanceStore,
    eventStore: trajectory.harnessEventStore,
    requireEvaluation: true,
    evaluationVerifier: ({ plugin, evidence }) => evolutionEvaluator?.verifyPluginPromotion({
      ...evidence,
      pluginId: plugin.pluginId,
      packageDigest: plugin.packageDigest
    }) === true
  });
  await pluginGovernance.load();

  let dynamicPluginLoader;
  const dynamicPluginResults = [];
  const dynamicRecords = pluginGovernance.list();
  const builtinPluginIds = manifests().map((manifest) => manifest.id);
  if (dynamicRecords.length > 0 && !pluginRoot) {
    for (const record of dynamicRecords.filter((candidate) => candidate.state === 'ACTIVE')) {
      const result = {
        pluginId: record.pluginId,
        version: record.version,
        state: 'QUARANTINED',
        errorCode: 'PLUGIN_ROOT_REQUIRED'
      };
      try {
        await (pluginGovernance.hasDurableSink ? pluginGovernance.transitionDurably(record.pluginId, 'QUARANTINED', {
          reason: result.errorCode,
          runId
        }) : pluginGovernance.transition(record.pluginId, 'QUARANTINED', {
          reason: result.errorCode,
          runId
        }));
      } catch {
        // Preserve task availability if another process changed the record.
      }
      dynamicPluginResults.push(result);
      const eventPayload = { ...result };
      emitEvent('plugin.activation', eventPayload);
      await trajectory.append({
        runId,
        kind: 'DynamicPluginActivation',
        payload: eventPayload,
        sensitivity: 'SECURITY_AUDIT'
      }).catch(() => {});
    }
  } else if (pluginRoot) {
    const dynamicRegistry = new PluginRegistry();
    dynamicPluginLoader = createDynamicPluginLoader({
      rootDir: pluginRoot,
      governance: pluginGovernance,
      registry: dynamicRegistry,
      controlKernel
    });
    for (const record of dynamicRecords.filter((candidate) => candidate.state === 'ACTIVE')) {
      const result = {
        pluginId: record.pluginId,
        version: record.version,
        state: 'ACTIVE'
      };
      let fiber;
      try {
        validatePluginManifest(record.manifest);
        validatePluginDependencies(record.manifest, {
          records: dynamicRecords,
          builtinIds: builtinPluginIds
        });
        const plugin = await dynamicPluginLoader.load(record.pluginId);
        validatePluginInject(record.manifest, plugin);
        const contextGrant = pluginContextGrantSummary(record.manifest, plugin);
        const guardedPlugin = (ctx, config) => {
          const scopedContext = createCapabilityScopedPluginContext(ctx, record.manifest, plugin);
          return typeof plugin === 'function'
            ? plugin(scopedContext, config)
            : plugin.apply(scopedContext, config);
        };
        Object.defineProperty(guardedPlugin, 'name', {
          value: `dynamic:${record.pluginId}@${record.version}`,
          configurable: true
        });
        if (plugin.inject !== undefined) {
          Object.defineProperty(guardedPlugin, 'inject', {
            value: plugin.inject,
            configurable: true
          });
        }
        fiber = root.plugin(guardedPlugin);
        await fiber;
        if (fiber.state !== 2) throw new Error('PLUGIN_DEPENDENCIES_UNAVAILABLE');
        controlKernel?.registerDomainCleanup?.(`plugin:${record.pluginId}`, () => fiber?.dispose?.());
        result.state = 'LOADED';
        result.entryDigest = record.manifest?.entryDigest;
        result.contextGrant = contextGrant;
        const credential = record.transition?.metadata?.evaluation ?? record.transition?.metadata?.evaluationCredential;
        const deploymentReport = evolutionEvaluator?.list().find((report) => report.reportId === credential?.reportId);
        if (deploymentReport) result.proposalId = deploymentReport.proposalId;
      } catch (error) {
        await Promise.resolve(fiber?.dispose?.()).catch(() => {});
        const message = error instanceof Error ? error.message : String(error);
        const errorCode = /^[A-Z][A-Z0-9_]{1,96}/u.exec(message)?.[0] ?? 'PLUGIN_ACTIVATION_FAILED';
        result.state = 'QUARANTINED';
        result.errorCode = errorCode;
        try {
          await (pluginGovernance.hasDurableSink ? pluginGovernance.transitionDurably(record.pluginId, 'QUARANTINED', {
            reason: errorCode,
            runId,
            entryDigest: record.manifest?.entryDigest
          }) : pluginGovernance.transition(record.pluginId, 'QUARANTINED', {
            reason: errorCode,
            runId,
            entryDigest: record.manifest?.entryDigest
          }));
          await pluginGovernance.flush();
        } catch {
          // A concurrent governance transition must not take down the task.
        }
      }
      dynamicPluginResults.push(result);
      const eventPayload = {
        pluginId: result.pluginId,
        version: result.version,
        state: result.state,
        ...(result.entryDigest ? { entryDigest: result.entryDigest } : {}),
        ...(result.errorCode ? { errorCode: result.errorCode } : {}),
        ...(result.reason ? { reason: result.reason } : {})
      };
      emitEvent('plugin.activation', eventPayload);
      await trajectory.append({
        runId,
        kind: 'DynamicPluginActivation',
        payload: eventPayload,
        sensitivity: 'SECURITY_AUDIT'
      }).catch(() => {});
    }
  }
  await pluginGovernance.flush().catch(() => {});
  const loadedPluginIds = new Set(
    dynamicPluginResults.filter((plugin) => plugin.state === 'LOADED').map((plugin) => plugin.pluginId)
  );
  const loadedDynamicManifests = dynamicRecords
    .filter((record) => loadedPluginIds.has(record.pluginId) && record.manifest)
    .map((record) => record.manifest);
  const loadedUserSkillManifests = await loadUserSkillManifests(skillsDir);
  const loadedUserCouncilManifests = await loadUserCouncilManifests(councilsDir);

  const threadScopeId = getThread?.()?.id;
  const workspaceScopeBase = requestedWorkspace || getWorkspaceRoot() || 'default-workspace';
  const modelUsageScope = threadScopeId ? `${workspaceScopeBase}::${threadScopeId}` : workspaceScopeBase;
  const recordModelUsage = async (sample) => {
    // Subagent turns already charge their child quota node (which rolls up to 'root').
    if (!sample.subagentId && controlKernel?.consumeQuota) {
      const deltaTokens = (Number(sample?.inputTokens) || 0) + (Number(sample?.outputTokens) || 0);
      try {
        controlKernel.consumeQuota('root', { tokens: deltaTokens });
      } catch (quotaErr) {
        if (quotaErr?.code === 'SAFETY_QUOTA_EXCEEDED' && !taskAbortController.signal.aborted) {
          taskAbortController.abort(quotaErr);
        }
      }
    }
    emitEvent('model.usage', {
      ...(typeof sample.invocationId === 'string' && sample.invocationId ? { invocationId: sample.invocationId } : {}),
      ...(typeof sample.subagentId === 'string' && sample.subagentId ? { subagentId: sample.subagentId } : {}),
      inputTokens: sample.inputTokens,
      outputTokens: sample.outputTokens,
      cachedInputTokens: sample.cachedInputTokens,
      cacheReported: sample.cacheReported === true,
      latencyMs: sample.latencyMs,
      ttftMs: sample.ttftMs,
      systemChars: sample.systemChars,
      toolsChars: sample.toolsChars,
      messageChars: sample.messageChars,
      status: sample.status,
      role: sample.role,
      ...(typeof sample.model === 'string' && sample.model ? { model: sample.model } : {}),
      contextLimitTokens: resolveContextLimitTokens({
        modelId: sample.model,
        limits: modelConfig.modelContextLimits
      }).tokens
    });
    await trajectory.append({
      runId,
      aggregateType: 'ModelUsage',
      aggregateId: runId,
      kind: 'ModelUsageRecorded',
      payload: sample,
      sensitivity: 'INTERNAL'
    });
  };
  const connectorGuidance = buildConnectorPromptGuidance(connectorStatuses);
  const effectiveCustomInstructions = [modelConfig.customInstructions, connectorGuidance]
    .filter((part) => typeof part === 'string' && part.trim())
    .join('\n\n') || undefined;
  const activeModelProvider = withCustomInstructions(withModelUsage(root.modelProvider, {
    scope: modelUsageScope,
    onUsage: recordModelUsage,
    onRecordingError: (code) => logger.warn(`model usage telemetry gap | runId=${runId} | modelId=${defaultModelId} | code=${code}`)
  }), effectiveCustomInstructions);
  activeModelProviderRef = activeModelProvider;
  if (activeModelProvider?.model) {
    setCurrentModelIdentity({
      provider: activeModelProvider.provider,
      protocol: activeModelProvider.protocol,
      model: activeModelProvider.model
    });
  }

  const subagentProviderCache = new Map();
  const subagentModelContexts = [];
  const resolveModelEntryProvider = async (entry, { withInstructions = true } = {}) => {
    if (!entry) return activeModelProvider;
    const entryRoute = entry.endpoint ?? entry.baseURL ?? '';
    const activeRoute = modelConfig?.endpoint ?? modelConfig?.baseURL ?? '';
    const sameRoute = !entryRoute || !activeRoute || entryRoute.replace(/\/+$/u, '') === activeRoute.replace(/\/+$/u, '');
    if (entry.model === activeModelProvider?.model && entry.provider === activeModelProvider?.provider && sameRoute) {
      return activeModelProvider;
    }
    const cacheKey = `${entry.provider ?? ''}:${entry.model ?? ''}:${entry.baseURL ?? entry.endpoint ?? ''}:${withInstructions ? 'inst' : 'raw'}`;
    if (subagentProviderCache.has(cacheKey)) return subagentProviderCache.get(cacheKey);
    try {
      const subModelCtx = new Context();
      for (const plugin of createModelPlugins(entry)) await subModelCtx.plugin(plugin);
      const metered = withModelUsage(subModelCtx.modelProvider, {
        scope: modelUsageScope,
        onUsage: recordModelUsage,
        onRecordingError: (code) => logger.warn(`model usage telemetry gap | runId=${runId} | modelId=${entry.model} | code=${code}`)
      });
      const resolved = withInstructions
        ? withCustomInstructions(metered, modelConfig.customInstructions)
        : metered;
      subagentModelContexts.push(subModelCtx);
      subagentProviderCache.set(cacheKey, resolved);
      return resolved;
    } catch (error) {
      logger?.warn?.(`model entry provider fallback | model=${entry.model} | error=${error?.message ?? error}`);
      return undefined;
    }
  };
  resolveModelEntryProviderRef = (entry) => resolveModelEntryProvider(entry, { withInstructions: false });
  const resolveSubagentModelProvider = async ({ tier, modelId, mode } = {}) => {
    const requestedId = typeof modelId === 'string' ? modelId.trim() : '';
    if (requestedId && activeModelProvider?.model && requestedId === activeModelProvider.model) {
      return activeModelProvider;
    }
    const entry = selectSubagentModelEntry(modelConfig, { tier, modelId: requestedId || undefined, mode });
    if (!entry) return activeModelProvider;
    const resolved = await resolveModelEntryProvider(entry, { withInstructions: true });
    return resolved ?? activeModelProvider;
  };

  const resolveEscalationProvider = async () => {
    const entry = selectSubagentModelEntry(modelConfig, { tier: 'reasoning', mode: 'readonly' });
    if (!entry) return undefined;
    if (entry.model === activeModelProvider?.model && entry.provider === activeModelProvider?.provider) {
      return undefined;
    }
    const resolved = await resolveSubagentModelProvider({ tier: 'reasoning', mode: 'readonly' });
    if (!resolved || resolved === activeModelProvider) return undefined;
    return resolved;
  };

  const resolveVisionProvider = async ({ forceSwitch = false } = {}) => {
    const selection = selectVisionModelEntry(modelConfig, activeModelProvider, { ignoreActive: forceSwitch });
    if (!selection.available || selection.useActive || !selection.entry) return undefined;
    const resolved = await resolveModelEntryProvider(selection.entry, { withInstructions: false });
    if (!resolved || resolved === activeModelProvider) return undefined;
    return resolved;
  };

  const subagentCoordinator = createSubagentCoordinator({
    runId,
    taskRunner: root.taskRunner,
    modelProvider: activeModelProvider,
    resolveModelProvider: resolveSubagentModelProvider,
    parentWorkspace: workspace,
    parentWorkspaceSnapshot: snapshot,
    getWorkspaceRoot,
    getParentFacts,
    ensureProjectWorkspace,
    parentToolRegistry: toolRegistry,
    parentMonitor: monitor,
    parentLeaseProvider: leaseProvider,
    getAccessMode,
    hostProtectedPaths,
    workspaceExcludedPaths,
    releaseChannel,
    executionModeOptions: executionOptions(mode),
    approvedCapabilities,
    approvedCommands,
    approvedNetworkTargets,
    leaseTtlMs,
    requestApproval,
    cancelSubagentApproval,
    executionState,
    trajectory,
    emitEvent,
    getCurrentModelIdentity,
    modelContextLimits: modelConfig.modelContextLimits,
    modelConfig,
    parentSignal: taskAbortController.signal,
    controlKernel,
    logger
  });
  const baseCleanupOnRunExit = subagentCoordinator.cleanupOnRunExit;
  subagentCoordinator.cleanupOnRunExit = async () => {
    const res = await baseCleanupOnRunExit();
    for (const subCtx of subagentModelContexts.splice(0)) {
      await Promise.resolve(subCtx?.fiber?.dispose?.()).catch(() => {});
    }
    return res;
  };
  await root.plugin(subagentsPlugin(subagentCoordinator));
  registerSubagentTools(toolRegistry, subagentCoordinator);

  const councilCoordinator = createExpertCouncilCoordinator({
    runId,
    subagentCoordinator,
    modelProvider: activeModelProvider,
    resolveModelProvider: resolveSubagentModelProvider,
    modelConfig,
    councilsDir,
    emitEvent,
    trajectory,
    parentSignal: taskAbortController.signal,
    logger
  });
  await root.plugin(councilPlugin(councilCoordinator));
  registerCouncilTools(toolRegistry, councilCoordinator);

  const ensureDiagnosisReadonlyWorkspace = async () => {
    if (workspace?.root) return true;
    const boundRoot = requestedWorkspace || getWorkspaceRoot?.() || getThread?.()?.cwd || '';
    if (!boundRoot) return false;
    try {
      await ensureProjectWorkspace();
      return Boolean(workspace?.root);
    } catch (error) {
      logger?.warn?.(`diagnosis readonly workspace prep skipped | error=${error?.message ?? error}`);
      return false;
    }
  };

  const diagnosisCoordinator = createDiagnosisSubagentCoordinator({
    runId,
    subagentCoordinator,
    stores: diagnosticStores,
    ensureReadonlyWorkspace: ensureDiagnosisReadonlyWorkspace,
    emitEvent,
    trajectory,
    logger
  });
  await root.plugin(diagnosisPlugin(diagnosisCoordinator));
  registerDiagnosisTools(toolRegistry, diagnosisCoordinator);

  return {
    root,
    getAccessMode,
    workspace,
    monitor,
    executor,
    snapshot,
    snapshotOptions,
    workspaceExcludedPaths,
    publishWorkspaceSnapshot,
    ensureProjectWorkspace,
    networkAdapter,
    leaseProvider,
    toolRegistry,
    mcpHost,
    connectorHost,
    connectorStatuses,
    playwrightHost,
    subagentCoordinator,
    councilCoordinator,
    diagnosisCoordinator,
    evolutionEvaluator,
    evolutionEvaluationError,
    pluginGovernance,
    dynamicPluginLoader,
    dynamicPluginResults,
    loadedDynamicManifests,
    loadedUserSkillManifests,
    loadedUserCouncilManifests,
    activeModelProvider,
    resolveEscalationProvider,
    resolveVisionProvider
  };
}
