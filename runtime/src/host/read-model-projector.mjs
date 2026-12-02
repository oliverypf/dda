import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { PluginRegistry, pluginManifest } from '../plugins/registry.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { hostToolPolicyDecisionClaim, modelAnswerDecisionClaim, sessionCommandLeaseDecisionClaim, sourceCoverageEvidence, verifiedToolDecisionEvidence, verifiedWorkspaceReadEvidence } from '../decision/evidence-claim.mjs';
import { readOnlyCommandDecisionEvidence, toolWorkspaceDecisionEvidence, verificationSourceEvidence, workspaceReadScopeDecisionEvidence, workspaceWriteDecisionEvidence } from '../decision/workspace-context.mjs';
import { readonlyRegistryObservation } from '../decision/registry-observation.mjs';
import { fixedBuildTestChecks, fixedBuildTestReport, formatBuildTestReport, prepareBuildTestVerification, recordBuildTestReceipt, requestedBuildTestItems } from '../decision/build-test-verification.mjs';
import { hashBuildArtifact } from '../decision/pptx-metadata.mjs';
import { applyDocumentReportRepair, documentReportRepair, receiptReportClarification } from '../decision/receipt-report-clarification.mjs';
import { requestedProcessDecisionClaim } from '../decision/process-intent.mjs';
import { canRetryVerificationOnly, classifyHostFailure, verificationProviderFailure } from '../decision/verification-retry.mjs';
import { classifyToolFailure } from '../tool-outcome.mjs';
import { createTaskProgress, planRequiresWorkspaceMutation, validateTaskPrompt } from '../task-harness.mjs';
import { startProcessHeartbeat } from '../process-heartbeat.mjs';
import { assertVerificationGate, extractAcceptanceCommands } from '../acceptance-match.mjs';
import { isPostPassGateOpen, softFailPostPassTelemetry } from '../post-pass-telemetry.mjs';
import { runSupervisionCommand } from '../task-supervision.mjs';
import { resumeWrittenFiles } from '../task-file-harness.mjs';
import { reconcileInterruptedPlanStep, RECOVERY_LINEAGE_RUN_LIMIT } from '../side-effect-step-reconcile.mjs';
import { readonlyResumeObservations } from '../decision/readonly-resume-observations.mjs';
import { createStageTimer } from '../decision/jev-metrics.mjs';
import { READONLY_FAST_PATH_REASON, isBinaryInspection, isRelativeWorkspacePath, readonlyFastPathDecision } from '../decision/readonly-fast-path.mjs';
import {
  assembleToolActionReasonCodes,
  dedupePreserveOrder,
  normalizeDecisionCodeList
} from '../decision/reason-codes.mjs';
import { assertReleaseExecutionMode, assertReleaseHarnessStore, isApprovedRelease, isControlledRelease, resolveReleaseChannel } from '../release-channel.mjs';
import { createInterface } from 'node:readline';
import { basename, join, resolve, dirname, isAbsolute, relative, sep } from 'node:path';
import { planFailureFacts } from '../plan-failure-facts.mjs';
import { defaultModelConfigPath, isDecisionPlaneConfigured, loadModelConfig, resolveDecisionConfig, resolveModelConfig } from '../model-config.mjs';
import { resolveContextLimitTokens } from '../model-context-limits.mjs';
import { logger } from '../logger.mjs';
import { createTrajectoryStore, sha256Digest, parseLegacyTrajectoryEvents } from '../trajectory-store.mjs';
import { createGitObserver } from '../git-observer.mjs';
import { createGitAuditStore } from '../git-audit-store.mjs';
import { createHarnessEventStore } from '../harness-event-store.mjs';
// Version vocabulary comes straight from the extracted platform-agnostic model
// so the monolith depends on the shared package rather than the other way round.
import {
  HARNESS_APP_VERSION,
  HARNESS_POLICY_VERSION,
  HARNESS_PRODUCER_VERSION,
  HARNESS_PROTOCOL_VERSION,
  HARNESS_STORAGE_SCHEMA_VERSION
} from '../../../packages/harness-model/src/versions.mjs';
import { checkpointHarnessDatabase, restoreHarnessDatabase } from '../harness-store-checkpoint.mjs';
import { assertLegacyHarnessMigrated } from '../harness-store-migration-guard.mjs';
import { assertProjectionOutput } from '../projection-output-guard.mjs';
import { redactSensitiveData, scanSupportBundle } from '../support-bundle-privacy.mjs';
import { createMeteredHarnessEventStore, readCommitMetrics } from '../commit-metrics.mjs';
import { createReadModelRebuilder, loadFreshReadModel, pageProjectionTimeline } from '../read-model-rebuilder.mjs';
import { createFileRetentionProgressStore, createRetentionWorker, parseRetentionWorkerBatchSize, parseRetentionWorkerFailureLimit, parseRetentionWorkerInterval } from '../retention-worker.mjs';
import { createExecutionScopeSnapshot, compareGitObservations } from '../execution-scope-snapshot.mjs';
import { isClassifiedLeaseFailure } from '../lease-failure.mjs';
import { createExecutionStateStore, executionDigest } from '../execution-state-store.mjs';
import { createThreadStore, checkpointResumeMode, recoverableThreadGoal } from '../thread-store.mjs';
import { readThreadHistory } from '../thread-history-reader.mjs';
import { saveRunGoal, readRunGoal, saveRunImages, saveRunResponse, saveRunThinking, saveCouncilFinding, readCouncilFinding, saveStepFinding, readStepFinding, saveVerificationContext, readVerificationContext } from '../run-response-store.mjs';
import { runHistoryCommand } from '../history-cli.mjs';
import { createRuleVerifier } from '../rule-verifier.mjs';
import { createTaskRunCoordinator } from '../task-run-coordinator.mjs';
import { createTaskCancelRegistry, taskCancelStorePath } from '../task-cancel-registry.mjs';
import { claimDesktopWorkspace, needsProjectTool } from '../desktop-workspace.mjs';
import { reconcileInterruptedThreads } from '../thread-reconciliation.mjs';
import { createTaskSafetyPrecheck } from '../task-safety-precheck.mjs';


import { assembleCheckpointContext, assembleMemoryContext, assembleTrajectoryContext } from '../context-assembler.mjs';
import { createMemoryJournal } from '../memory-journal.mjs';
import { createJournalContextPort } from '../journal-context-port.mjs';
import { memoryLessonKey, memoryScopeKey, memoryWorkspaceKey } from '../memory-workspace.mjs';
import { appliedMemoryIds, attachMemoryWorkspacePaths, extractRunReusableExperience, extractDreamExperienceCandidates, selectRunLesson } from '../experience-extractor.mjs';
import { createDreamScheduler } from '../dream-scheduler.mjs';
import { createDreamMaintenanceSupervisor, parseDreamActiveRuns, parseDreamMaintenanceFailureLimit, parseDreamMaintenanceInterval } from '../dream-maintenance-supervisor.mjs';
import { createMemoryVerifier } from '../memory-verifier.mjs';
import { createAgentDecisionTrace } from '../decision-trace.mjs';
import { createFeedbackRegistry } from '../feedback-registry.mjs';
import { assessBayesian, rankSafeCandidates } from '../bayesian-assessment.mjs';
import { createModelScenarioProfileRegistry } from '../model-scenario-profile.mjs';
import { evaluateDecisionTrace, exportLearningSample } from '../decision-evaluation.mjs';
import { CAPABILITIES, EXECUTION_MODES, MAX_BOUNDED_OUTPUT, RuntimeSafetyMonitor, parseCommand, sanitizeOutput } from '../runtime-safety-monitor.mjs';
import { createPlatformExecutor } from '../platform/executor.mjs';
import { executorDescriptor, scenarioPlatform } from '../platform/platform-identity.mjs';
import { createPlatformPaths, resolveStoreFile } from '../platform/paths.mjs';
import { createApprovalSession } from '../kernel/approval-session.mjs';
import { createClarificationSession, registerUserClarificationTool } from '../kernel/clarification-session.mjs';
import { RestrictedNetworkAdapter } from '../restricted-network-adapter.mjs';
import { isNetworkUrlReviewTool, resolveApprovedNetworkTargets } from '../network-policy.mjs';
import { isWebLookupTool, WEB_FETCH } from '../web-lookup.mjs';
import { createExplicitLeaseProvider, resolveApprovalOutcome, APPROVAL_OUTCOMES, verifierStateRequiresReapproval, assessRequestRisk, classifySessionCommand, isJevOutsideCommandAllow } from '../controlled-tools.mjs';
import { readAccessMode, computerAccessInternals } from '../computer-access.mjs';
import { MAX_PROCESS_TIMEOUT_MS } from '../process-limits.mjs';
import { currentAccessMode, insideRoot } from '../filesystem-access.mjs';
import { createPluginGovernance, pluginGovernanceDigest } from '../plugin-governance.mjs';
import { createDynamicPluginLoader, validatePluginDependencies, validatePluginManifest } from '../plugin-loader.mjs';
import { createCapabilityScopedPluginContext, pluginContextGrantSummary, validatePluginInject } from '../plugin-context.mjs';
import { actionDecisionEvidence, pathScopeEvidence, resolveRequiresWorkspaceMutation, isOpenPlanContinuation, isPlanContinueReplanEligible, planContinueReplanHostNote, createRecoveryContext, runVerifierRecovery } from '../task-recovery-controller.mjs';
import { createProfileRegistry } from '../profile-registry.mjs';
import { createModelRegistry } from '../model-registry.mjs';
import { createModelEgressLedger, normalizeEgressTarget } from '../model-egress-ledger.mjs';
import { readModelUsage, withModelUsage } from '../model-usage.mjs';
import { withCustomInstructions } from '../custom-instructions.mjs';
import { createEvolutionEvaluator } from '../evolution-evaluator.mjs';
import { EvolutionControlStore } from '../evolution-control.mjs';
import { rememberTaskFact, renderTaskContext } from '../task-context.mjs';
import { DEFAULT_IMAGE_ONLY_PROMPT, loadImageFileAttachment, loadImageInputsFile, normalizeImageInputs } from '../image-inputs.mjs';
import { installationEvidenceGap, directResponseSatisfied } from '../task-outcome-evidence.mjs';
import { adviseReportClaimChecks, formatAdvisoryNotes, isAdvisoryCheck, runFailureReport, settleBehaviorDecision, settleStepVerification } from '../verdict-policy.mjs';
import { resolveBuildTestRequirements } from '../task-requirements.mjs';
import { open, readFile, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { canonicalWorkspacePath } from '../platform/workspace-path.mjs';
import { sameThreadWorkspace, threadHomeForWorkspace } from '../thread-workspace.mjs';
import { assessStorageCapacity, assertStorageCapacityForRun, DEFAULT_MAX_BYTES } from '../storage-capacity.mjs';
import { buildModelLock, buildPluginLock, buildReleaseDecision, buildSbom, isControlledReleaseChannel, releaseDigest, releaseFileDigest, writeReleaseArtifacts } from '../release-manifest.mjs';
import { redactRuntimeArgv } from '../runtime-log-redaction.mjs';
import { createDecisionEngine } from '../decision/engine.mjs';
import { createJevClient } from '../decision/jev-client.mjs';
import { createMcpReadOnlyHost, loadMcpConfig } from '../mcp-host.mjs';
import { createPlaywrightWorkerHost, registerPlaywrightTools } from '../playwright-host.mjs';

import {
  APPROVAL_TTL_MS,
  arg,
  argValue,
  argValuesAll,
  capabilityNames,
  command,
  csv,
  eventOutput,
  executionMode,
  executionOptions,
  flushStdout,
  hasFlag,
  hostRunState,
  modelOverridesFromArgs,
  normalizeTaskSessionId,
  parseBoolean,
  parseJsonObjectArgument,
  parseNetworkTargets,
  pluginOperation,
  positionalOperation,
  writeStdout
} from './cli-args-and-commands.mjs';
import {
  PROMOTE_VERIFICATION_CHECK_IDS,
  auditSigningOptions,
  boundedBuildTestArtifact,
  boundedBuildTestReceipt,
  boundedBuildTestReport,
  boundedReconciledRecords,
  boundedToolCommandFields,
  boundedVerificationChecks,
  defaultDecisionTraceStore,
  defaultDreamStore,
  defaultEvolutionEvaluationStore,
  defaultEvolutionStore,
  defaultFeedbackStore,
  defaultGitAuditStore,
  defaultHarnessEventStore,
  defaultMemoryStore,
  defaultModelEgressStore,
  defaultModelRegistryStore,
  defaultModelScenarioProfileStore,
  defaultPluginGovernanceStore,
  defaultPluginRoot,
  defaultProfileStore,
  defaultThreadStore,
  defaultTrajectoryStore,
  manifests,
  runtimeBuildId,
  safeRuntimeMessage,
  taskHarnessEventStore,
  trajectoryErrorPayload
} from './session-environment.mjs';
import {
  ACTION_GATE_REASON_TEXT,
  formatActionGateDenialDetail,
  resolveAllowedCommandPathScope,
  resolveEffectiveToolGate
} from './deterministic-gate.mjs';

export async function runTaskCancelCommand() {
  const operation = positionalOperation('request');
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const storagePath = argValue('--cancel-store')
    ?? process.env.DDA_CANCEL_STORE
    ?? taskCancelStorePath(trajectoryPath);
  const registry = createTaskCancelRegistry({ storagePath });
  if (operation === 'list') {
    return {
      ok: true,
      operation: 'list',
      storage: storagePath ? 'PERSISTED' : 'MEMORY_ONLY',
      requests: await registry.list()
    };
  }
  if (operation !== 'request') throw new Error('TASK_CANCEL_OPERATION_INVALID');
  const runId = argValue('--run-id');
  if (!runId) throw new Error('TASK_CANCEL_RUN_ID_REQUIRED');
  const result = await registry.request(runId, {
    reason: argValue('--reason') ?? 'USER_REQUESTED',
    requestedBy: argValue('--requested-by') ?? 'runtime-cli'
  });
  return { ok: true, operation: 'request', runId: result.request.runId, ...result };
}

export async function runCapacityCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const paths = [
    taskHarnessEventStore(trajectoryPath, scopedTrajectory),
    trajectoryPath,
    argValue('--thread-store') ?? process.env.DDA_THREAD_STORE
      ?? (scopedTrajectory && trajectoryPath ? `${trajectoryPath}.threads.json` : defaultThreadStore())
  ];
  return { ok: true, operation: 'capacity', assessment: await assessStorageCapacity({
    paths,
    maxBytes: Number(arg('--storage-max-bytes', process.env.DDA_STORAGE_MAX_BYTES ?? String(DEFAULT_MAX_BYTES))),
    warningRatio: Number(arg('--storage-warning-ratio', process.env.DDA_STORAGE_WARNING_RATIO ?? '0.7')),
    criticalRatio: Number(arg('--storage-critical-ratio', process.env.DDA_STORAGE_CRITICAL_RATIO ?? '0.85')),
    hardRatio: Number(arg('--storage-hard-ratio', process.env.DDA_STORAGE_HARD_RATIO ?? '0.95'))
  }) };
}

export async function runSupportBundleCommand() {
  const outputPath = arg('--output');
  if (!outputPath) throw new Error('SUPPORT_BUNDLE_OUTPUT_REQUIRED');
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const harnessPath = taskHarnessEventStore(trajectoryPath, scopedTrajectory);
  const auditPath = arg('--audit-store', process.env.DDA_GIT_AUDIT_STORE ?? (harnessPath ? `${harnessPath}.git-audit.json` : defaultGitAuditStore()));
  const decisionPath = arg('--decision-trace-store', process.env.DDA_DECISION_TRACE_STORE
    ?? (scopedTrajectory && trajectoryPath ? `${trajectoryPath}.decision-trace.json` : defaultDecisionTraceStore()));
  const feedbackPath = arg('--feedback-store', process.env.DDA_FEEDBACK_STORE
    ?? (scopedTrajectory && trajectoryPath ? `${trajectoryPath}.feedback.json` : defaultFeedbackStore()));
  const profilePath = arg('--profile-store', process.env.DDA_MODEL_SCENARIO_PROFILE_STORE ?? defaultModelScenarioProfileStore());
  const readModelPath = arg('--read-model', process.env.DDA_READ_MODEL_STORE ?? (harnessPath ? `${harnessPath}.read-model.json` : undefined));
  await assertProjectionOutput(outputPath, [harnessPath, trajectoryPath, auditPath, decisionPath, feedbackPath, profilePath, readModelPath], 'SUPPORT_BUNDLE_OUTPUT_CONFLICT');
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  let harness;
  try { await eventStore.load(); harness = { summary: eventStore.summary(), verification: await eventStore.verify() }; }
  catch (error) { harness = { errorCode: error instanceof Error ? error.message.slice(0, 120) : 'HARNESS_STORE_READ_FAILED' }; }
  const audit = createGitAuditStore({ storagePath: auditPath, ...auditSigningOptions() });
  let gitAudit;
  try { await audit.load(); gitAudit = { summary: audit.summary(), verification: await audit.verify({ events: await eventStore.list() }) }; }
  catch (error) { gitAudit = { errorCode: error instanceof Error ? error.message.slice(0, 120) : 'GIT_AUDIT_READ_FAILED' }; }
  const trace = createAgentDecisionTrace({ storagePath: decisionPath });
  let decision;
  try { await trace.load(); decision = trace.summary(); }
  catch (error) { decision = { errorCode: error instanceof Error ? error.message.slice(0, 120) : 'DECISION_STORE_READ_FAILED' }; }
  const feedback = createFeedbackRegistry({ storagePath: feedbackPath });
  const modelProfiles = createModelScenarioProfileRegistry({ storagePath: profilePath });
  const modelEgress = createModelEgressLedger({ eventStore });
  let modelEgressSummary;
  try {
    await modelEgress.load();
    // Per-candidate outbound/cost accounting belongs in the bundle at candidate
    // granularity, and the shared privacy scanner runs over it below.
    modelEgressSummary = modelEgress.summarize();
  } catch (error) {
    modelEgressSummary = { errorCode: error instanceof Error ? error.message.slice(0, 120) : 'MODEL_EGRESS_READ_FAILED' };
  }
  let profileSummary;
  try { await modelProfiles.load(); profileSummary = modelProfiles.summary(); }
  catch (error) { profileSummary = { errorCode: error instanceof Error ? error.message.slice(0, 120) : 'MODEL_PROFILE_READ_FAILED' }; }
  let feedbackSummary;
  try { await feedback.load(); feedbackSummary = feedback.summary(); }
  catch (error) { feedbackSummary = { errorCode: error instanceof Error ? error.message.slice(0, 120) : 'FEEDBACK_STORE_READ_FAILED' }; }
  let projection;
  if (readModelPath) {
    try {
      const parsed = JSON.parse(await readFile(readModelPath, 'utf8'));
      projection = { projectionVersion: parsed.projectionVersion, projectionChecksum: parsed.projectionChecksum, runCount: parsed.runCount, timelineCount: Array.isArray(parsed.timeline) ? parsed.timeline.length : 0, lastEventSequence: parsed.lastEventSequence };
    } catch (error) {
      if (error?.code !== 'ENOENT') projection = { errorCode: 'READ_MODEL_READ_FAILED' };
    }
  }
  const bundle = {
    schemaVersion: '1.0',
    bundleType: 'DDA_SUPPORT_BUNDLE',
    createdAtMs: Date.now(),
    releaseChannel: resolveReleaseChannel(),
    runtime: { node: process.version, platform: process.platform },
    stores: { harness, gitAudit, decision, feedback: feedbackSummary, modelProfiles: profileSummary, modelEgress: modelEgressSummary, ...(projection ? { projection } : {}) },
    privacy: { rawPromptIncluded: false, modelOutputIncluded: false, reasoningIncluded: false, credentialsIncluded: false, sourceCodeIncluded: false, rawTrajectoryIncluded: false, commandTextIncluded: false }
  };
  const privacyScan = scanSupportBundle(bundle);
  if (!privacyScan.ok) {
    const error = new Error(`SUPPORT_BUNDLE_PRIVACY_VIOLATION:${privacyScan.violations.map((violation) => violation.path).join(',')}`);
    error.violations = privacyScan.violations;
    throw error;
  }
  bundle.privacy.scan = { ok: true, violations: [] };
  await writeFile(outputPath, `${JSON.stringify(bundle, null, 2)}
`, 'utf8');
  return { ok: true, operation: 'support-bundle', outputPath, storeCount: Object.keys(bundle.stores).length, privacy: bundle.privacy };
}

export async function runModelProfileCommand() {
  const feedbackPath = arg('--feedback-store', process.env.DDA_FEEDBACK_STORE ?? defaultFeedbackStore());
  const profilePath = arg('--profile-store', process.env.DDA_MODEL_SCENARIO_PROFILE_STORE ?? defaultModelScenarioProfileStore());
  const harnessPath = arg('--harness-event-store', process.env.DDA_HARNESS_EVENT_STORE ?? defaultHarnessEventStore());
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  await eventStore.load();
  const feedback = createFeedbackRegistry({ storagePath: feedbackPath, eventStore });
  const profiles = createModelScenarioProfileRegistry({ storagePath: profilePath, eventStore });
  await Promise.all([feedback.load(), profiles.load()]);
  const operation = positionalOperation('list');
  if (operation === 'rebuild') {
    const runId = argValue('--run-id');
    const cachedSamples = feedback.list({ runId });
    const durableSamples = cachedSamples.length ? cachedSamples : (await feedback.listDurableSummaries({ runId }))
      .filter((sample) => sample.eventKind === 'FeedbackSubmitted' || sample.eventKind === 'FeedbackRevised');
    const result = await profiles.rebuild({ samples: durableSamples });
    return { ok: true, operation, profileCount: result.profiles.length, assessmentDigest: result.assessment.datasetDigest };
  }
  if (operation === 'list') return { ok: true, operation, profiles: profiles.list({ status: argValue('--status'), candidateKey: argValue('--candidate-key'), scenarioKey: argValue('--scenario-key') }) };
  if (operation === 'rank') {
    const raw = argValue('--candidates');
    let candidates = [];
    if (raw !== undefined) { try { candidates = JSON.parse(raw); } catch { throw new Error('MODEL_PROFILE_CANDIDATES_INVALID_JSON'); } }
    if (!Array.isArray(candidates)) throw new Error('MODEL_PROFILE_CANDIDATES_INVALID');
    return { ok: true, operation, ranking: profiles.rank({ candidates }) };
  }
  throw new Error('MODEL_PROFILE_OPERATION_INVALID');
}

export async function runFeedbackCommand() {
  const feedbackPath = arg('--feedback-store', process.env.DDA_FEEDBACK_STORE ?? defaultFeedbackStore());
  const harnessPath = arg('--harness-event-store', process.env.DDA_HARNESS_EVENT_STORE ?? defaultHarnessEventStore());
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  await eventStore.load();
  const registry = createFeedbackRegistry({ storagePath: feedbackPath, eventStore });
  const operation = command === 'bayesian' ? 'assess' : positionalOperation('list');
  if (['submit', 'revise', 'retract'].includes(operation)) await registry.load();
  const durableSummaries = async () => registry.listDurableSummaries({ runId: argValue('--run-id') });
  if (operation === 'submit') {
    const result = await registry.submit(parseJsonObjectArgument('--input'), { commandId: argValue('--command-id') });
    return { ok: true, operation, ...result };
  }
  if (operation === 'revise') {
    const feedbackId = arg('--feedback-id');
    const result = await registry.revise(feedbackId, parseJsonObjectArgument('--input'), { commandId: argValue('--command-id') });
    return { ok: true, operation, ...result };
  }
  if (operation === 'retract') {
    const feedbackId = arg('--feedback-id');
    const result = await registry.retract(feedbackId, { commandId: argValue('--command-id') });
    return { ok: true, operation, ...result };
  }
  if (operation === 'list') return { ok: true, operation, feedback: await durableSummaries() };
  if (operation === 'events') {
    const runId = argValue('--run-id');
    const events = (await eventStore.list({ aggregateType: 'TaskRun' }))
      .filter((event) => event.kind === 'FeedbackFactRecorded' && (!runId || event.runId === runId));
    return { ok: true, operation, events };
  }
  if (operation === 'summary') return { ok: true, operation, summary: { ...registry.summary(), durableCount: (await durableSummaries()).length } };
  if (operation === 'assess') {
    const samples = await durableSummaries();
    return { ok: true, operation, assessment: assessBayesian({ samples }) };
  }
  if (operation === 'rank') {
    const rawCandidates = argValue('--candidates');
    let candidates = [];
    if (rawCandidates !== undefined) {
      try { candidates = JSON.parse(rawCandidates); } catch { throw new Error('FEEDBACK_CANDIDATES_INVALID_JSON'); }
      if (!Array.isArray(candidates)) throw new Error('FEEDBACK_CANDIDATES_INVALID');
    }
    const assessment = assessBayesian({ samples: await durableSummaries() });
    return { ok: true, operation, ranking: rankSafeCandidates({ assessments: assessment.assessments, candidates }) };
  }
  throw new Error('FEEDBACK_OPERATION_INVALID');
}

export async function runDecisionEvaluationCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined
    || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const decisionTracePath = arg('--decision-trace-store', process.env.DDA_DECISION_TRACE_STORE
    ?? (scopedTrajectory && trajectoryPath ? trajectoryPath + '.decision-trace.json' : defaultDecisionTraceStore()));
  const runId = arg('--run-id');
  if (!runId) throw new Error('DECISION_EVALUATOR_RUN_ID_REQUIRED');
  const harnessPath = argValue('--harness-event-store') ?? process.env.DDA_HARNESS_EVENT_STORE;
  const eventStore = harnessPath ? createHarnessEventStore({ storagePath: harnessPath }) : undefined;
  if (eventStore) await eventStore.load();
  const trace = createAgentDecisionTrace({ storagePath: decisionTracePath, ...(eventStore ? { eventStore, runId } : {}) });
  await trace.load();
  const operation = command === 'export-learning' ? 'export-learning' : positionalOperation('evaluate');
  if (operation === 'export-learning') return { ok: true, operation, sample: exportLearningSample({ trace, runId }) };
  const evaluation = evaluateDecisionTrace({ trace, runId });
  const metric = arg('--metric');
  if (metric && !['decision-coverage', 'option-coverage', 'evidence-link-rate', 'decision-outcome-link-rate', 'trace-integrity', 'replay-checksum'].includes(metric)) {
    throw new Error('DECISION_METRIC_INVALID');
  }
  const metricResults = {
    'decision-coverage': evaluation.decisionCoverage,
    'option-coverage': evaluation.optionCoverage,
    'evidence-link-rate': evaluation.evidenceLinkRate,
    'decision-outcome-link-rate': evaluation.decisionOutcomeLinkRate,
    'trace-integrity': evaluation.traceIntegrity,
    'replay-checksum': { replayChecksum: evaluation.replayChecksum }
  };
  return {
    ok: true,
    operation: 'evaluate',
    runId,
    ...(metric ? { metric, result: metricResults[metric] } : { evaluation })
  };
}

export async function runMetricsCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const harnessPath = taskHarnessEventStore(trajectoryPath, scopedTrajectory);
  if (!harnessPath) throw new Error('METRICS_EVENT_STORE_REQUIRED');
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  await eventStore.load();
  const storeSummary = eventStore.summary();
  const verification = await eventStore.verify();
  const commitMetrics = await readCommitMetrics(`${harnessPath}.commit-metrics.json`);
  const commitAttempts = commitMetrics.attempts;
  const commitSuccessRate = commitAttempts > 0 ? commitMetrics.successes / commitAttempts : (verification.ok ? 1 : 0);
  const events = await eventStore.list();
  const replayStartedAt = Date.now();
  const projection = await createReadModelRebuilder({ eventStore }).rebuild();
  const replayDurationMs = Date.now() - replayStartedAt;
  const latestSequenceByRun = {};
  for (const event of events) {
    latestSequenceByRun[event.runId] = Math.max(latestSequenceByRun[event.runId] ?? 0, event.sequence);
  }
  const taskRunIds = new Set(events.filter((event) => event.kind === 'TaskRunCreated').map((event) => event.runId));
  const projectionLag = {};
  for (const [runId, sequence] of Object.entries(latestSequenceByRun)) {
    projectionLag[runId] = Math.max(0, sequence - (projection.lastEventSequence?.[runId] ?? 0));
  }
  const decisionTracePath = arg('--decision-trace-store', process.env.DDA_DECISION_TRACE_STORE
    ?? (scopedTrajectory && trajectoryPath ? trajectoryPath + '.decision-trace.json' : defaultDecisionTraceStore()));
  const trace = createAgentDecisionTrace({ storagePath: decisionTracePath, eventStore });
  await trace.load();
  const decisionSummary = trace.summary();
  const storagePaths = [
    harnessPath,
    decisionTracePath,
    arg('--read-model', process.env.DDA_READ_MODEL_STORE ?? `${harnessPath}.read-model.json`)
  ].filter((value) => typeof value === 'string' && value.trim());
  let storageBytes = 0;
  const storageFiles = [];
  for (const storagePath of storagePaths) {
    try {
      const metadata = await stat(storagePath);
      if (!metadata.isFile()) continue;
      storageBytes += metadata.size;
      storageFiles.push({ path: storagePath, bytes: metadata.size });
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return {
    ok: true,
    operation: 'metrics',
    metrics: {
      eventCount: storeSummary.eventCount,
      receiptCount: storeSummary.receiptCount,
      commitAttempts,
      commitSuccesses: commitMetrics.successes,
      commitFailures: commitMetrics.failures,
      commitSuccessRate,
      commitBasis: commitAttempts > 0 ? 'METERED_COMMITS' : 'HARNESS_STORE_VERIFY',
      ...(commitMetrics.lastFailureAtMs === undefined ? {} : { lastCommitFailureAtMs: commitMetrics.lastFailureAtMs }),
      ...(commitMetrics.lastErrorCode === undefined ? {} : { lastCommitErrorCode: commitMetrics.lastErrorCode }),
      projectionLag,
      nonTerminalRuns: (projection.runs ?? []).filter((run) => taskRunIds.has(run.runId) && !run.terminal).length,
      nonTerminalMaintenanceRuns: (projection.runs ?? []).filter((run) => !taskRunIds.has(run.runId) && !run.terminal).length,
      taskRunCount: taskRunIds.size,
      replayDurationMs,
      storageBytes,
      storageFiles,
      decisionCount: decisionSummary.decisionCount,
      outcomeCount: decisionSummary.outcomeCount,
      unlinkedOutcomeCount: Math.max(0, decisionSummary.decisionCount - decisionSummary.outcomeCount),
      runCount: projection.runCount,
      timelineCount: projection.timeline.length
    }
  };
}

export async function runExportDataCommand() {
  const outputPath = arg('--output');
  if (!outputPath) throw new Error('EXPORT_DATA_OUTPUT_REQUIRED');
  const runId = argValue('--run-id');
  const threadId = argValue('--thread-id');
  if (runId && threadId) throw new Error('EXPORT_DATA_SCOPE_CONFLICT');
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const harnessPath = taskHarnessEventStore(trajectoryPath, scopedTrajectory);
  if (!harnessPath) throw new Error('EXPORT_DATA_EVENT_STORE_REQUIRED');
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  await eventStore.load();
  let scope;
  let events;
  if (runId) {
    scope = { type: 'RUN', runId };
    events = await eventStore.list({ runId });
  } else if (threadId) {
    const threadPath = arg('--thread-store', process.env.DDA_THREAD_STORE
      ?? (scopedTrajectory && trajectoryPath ? `${trajectoryPath}.threads.json` : defaultThreadStore()));
    const threads = createThreadStore({ storagePath: threadPath });
    await threads.load();
    const thread = await threads.get(threadId);
    if (!thread) throw new Error('EXPORT_DATA_THREAD_NOT_FOUND');
    const runIds = [...new Set([
      ...(Array.isArray(thread.turns) ? thread.turns.map((turn) => turn.runId) : []),
      ...(thread.checkpoint?.runId ? [thread.checkpoint.runId] : [])
    ].filter((value) => typeof value === 'string' && value.trim()))];
    scope = { type: 'THREAD', threadId, runIds };
    events = (await Promise.all(runIds.map((id) => eventStore.list({ runId: id })))).flat();
  } else {
    scope = { type: 'ALL_LOCAL_DATA' };
    events = await eventStore.list();
  }
  const redactedEvents = [];
  const removedPaths = [];
  for (const event of events) {
    const { value, removed } = redactSensitiveData(event);
    redactedEvents.push(value);
    removedPaths.push(...removed);
  }
  const privacyScan = scanSupportBundle({ stores: { events: redactedEvents } });
  if (!privacyScan.ok) {
    const error = new Error(`EXPORT_DATA_PRIVACY_VIOLATION:${privacyScan.violations.map((violation) => violation.path).join(',')}`);
    error.violations = privacyScan.violations;
    throw error;
  }
  const payload = {
    schemaVersion: '1.0',
    exportedAtMs: Date.now(),
    scope,
    eventCount: redactedEvents.length,
    redaction: { removedFieldCount: removedPaths.length, removedPaths: removedPaths.slice(0, 64) },
    events: redactedEvents
  };
  await writeFile(outputPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return {
    ok: true,
    operation: 'export-data',
    outputPath,
    scope,
    eventCount: redactedEvents.length,
    redaction: payload.redaction,
    privacy: { scan: privacyScan }
  };
}

export async function runReleaseCheckCommand() {
  const releaseChannel = resolveReleaseChannel();
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const harnessPath = taskHarnessEventStore(trajectoryPath, scopedTrajectory);
  if (!harnessPath) throw new Error('RELEASE_CHECK_EVENT_STORE_REQUIRED');
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  await eventStore.load();
  const verification = await eventStore.verify();
  const projection = await createReadModelRebuilder({ eventStore }).rebuild();
  const decisionTracePath = arg('--decision-trace-store', process.env.DDA_DECISION_TRACE_STORE
    ?? (scopedTrajectory && trajectoryPath ? trajectoryPath + '.decision-trace.json' : defaultDecisionTraceStore()));
  const trace = createAgentDecisionTrace({ storagePath: decisionTracePath, eventStore });
  await trace.load();
  const runIds = [...new Set(trace.list().map((decision) => decision.runId))];
  const evaluations = runIds.map((runId) => evaluateDecisionTrace({ trace, runId }));
  const eligibleEvaluations = evaluations.filter((item) => item.eligibleForLearning);
  const ineligibleEvaluations = evaluations.filter((item) => !item.eligibleForLearning);
  const min = (values) => values.length ? Math.min(...values) : 100;
  const metricsFor = (items) => ({
    runCount: items.length,
    decisionCount: items.reduce((sum, item) => sum + item.decisionCount, 0),
    minDecisionCoverage: min(items.map((item) => item.decisionCoverage.percent)),
    minOptionCoverage: min(items.map((item) => item.optionCoverage.percent)),
    minEvidenceLinkRate: min(items.map((item) => item.evidenceLinkRate.percent)),
    minDecisionOutcomeLinkRate: min(items.map((item) => item.decisionOutcomeLinkRate.percent))
  });
  const eligibleMetrics = metricsFor(eligibleEvaluations);
  const ineligibleMetrics = metricsFor(ineligibleEvaluations);
  const decisionTrace = {
    runCount: runIds.length,
    decisionCount: evaluations.reduce((sum, item) => sum + item.decisionCount, 0),
    eligibleRunCount: eligibleEvaluations.length,
    ineligibleRunCount: ineligibleEvaluations.length,
    ineligibleRunIds: ineligibleEvaluations.map((item) => item.runId),
    eligible: eligibleMetrics,
    ineligible: ineligibleMetrics,
    // Release metrics apply to runs that enter learning/export. Ineligible
    // runs must carry explicit exclusion reasons and are never exported.
    minDecisionCoverage: eligibleMetrics.minDecisionCoverage,
    minOptionCoverage: eligibleMetrics.minOptionCoverage,
    minEvidenceLinkRate: eligibleMetrics.minEvidenceLinkRate,
    minDecisionOutcomeLinkRate: eligibleMetrics.minDecisionOutcomeLinkRate,
    allEligibleForLearning: eligibleEvaluations.every((item) => item.eligibleForLearning),
    allIneligibleExcluded: ineligibleEvaluations.every((item) => item.learningExclusionReasons.length > 0),
    allEligibleComplete: eligibleEvaluations.every((item) => item.decisionCoverage.percent === 100
      && item.optionCoverage.percent === 100
      && item.evidenceLinkRate.percent === 100
      && item.decisionOutcomeLinkRate.percent === 100)
  };
  let sideEffectRejection;
  try {
    // Exercise the authorization boundary without touching a file/process.
    const monitor = new RuntimeSafetyMonitor({ releaseChannel });
    await monitor.authorize('shell.execute', { command: 'node' });
    sideEffectRejection = { blocked: false };
  } catch (error) {
    sideEffectRejection = { blocked: true, errorCode: error instanceof Error ? error.message : String(error) };
  }
  const versions = {
    storageSchemaVersion: HARNESS_STORAGE_SCHEMA_VERSION,
    protocolVersion: HARNESS_PROTOCOL_VERSION,
    policyVersion: HARNESS_POLICY_VERSION,
    producerVersion: HARNESS_PRODUCER_VERSION,
    appVersion: HARNESS_APP_VERSION
  };
  const privacy = scanSupportBundle({
    schemaVersion: '1.0',
    bundleType: 'DDA_RELEASE_CHECK',
    releaseChannel,
    versions,
    stores: {
      harness: eventStore.summary(),
      projection: {
        projectionVersion: projection.projectionVersion,
        projectionChecksum: projection.projectionChecksum,
        runCount: projection.runCount,
        timelineCount: projection.timeline.length,
        lastEventSequence: projection.lastEventSequence
      },
      decision: trace.summary()
    }
  });
  const capacity = await assessStorageCapacity({ paths: [harnessPath], maxBytes: DEFAULT_MAX_BYTES });
  const checks = {
    // Active channels still need all independent release gates.
    releaseChannel: isApprovedRelease(releaseChannel),
    sideEffectRejection: sideEffectRejection.blocked
      && sideEffectRejection.errorCode === 'SAFETY_LEASE_REQUIRED',
    eventStore: verification.ok,
    readModelChecksum: typeof projection.projectionChecksum === 'string' && /^sha256:[0-9a-f]{64}$/u.test(projection.projectionChecksum),
    hasRuns: runIds.length > 0,
    decisionMetrics: decisionTrace.eligibleRunCount > 0
      && decisionTrace.allEligibleComplete
      && decisionTrace.allIneligibleExcluded,
    privacy: privacy.ok,
    capacity: capacity.level !== 'HARD_LIMIT'
  };
  const report = {
    schemaVersion: '1.0',
    generatedAtMs: Date.now(),
    releaseChannel,
    versions,
    eventStore: {
      ok: verification.ok,
      eventCount: verification.eventCount,
      receiptCount: verification.receiptCount,
      tombstoneCount: verification.tombstoneCount
    },
    sideEffectRejection,
    readModel: {
      runCount: projection.runCount,
      timelineCount: projection.timeline.length,
      projectionChecksum: projection.projectionChecksum,
      lastEventSequence: projection.lastEventSequence
    },
    decisionTrace,
    privacy,
    capacity: { level: capacity.level, totalBytes: capacity.totalBytes, maxBytes: capacity.maxBytes, ratio: capacity.ratio },
    checks,
    passed: Object.values(checks).every(Boolean)
  };
  const outputPath = argValue('--output');
  if (outputPath) await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return { ok: true, operation: 'release-check', ...(outputPath ? { outputPath } : {}), report };
}

// S2-13 release supply chain: version manifest, SBOM, plugin/model lock and the
// release decision report. Every input is a real store or file; a missing input
// becomes a blocker instead of being skipped.
export async function runReleaseManifestCommand() {
  const releaseChannel = resolveReleaseChannel();
  const runtimeRoot = fileURLToPath(new URL('../..', import.meta.url));
  const repositoryRoot = join(runtimeRoot, '..');
  const defaultLocks = [join(runtimeRoot, 'package-lock.json'), join(repositoryRoot, 'desktop', 'package-lock.json')];
  const lockPaths = argValuesAll('--lock').length ? argValuesAll('--lock') : defaultLocks.filter((path) => existsSync(path));
  const artifactPaths = argValuesAll('--artifact').filter((path) => existsSync(path));
  const governancePath = arg('--plugin-store', process.env.DDA_PLUGIN_GOVERNANCE_STORE ?? defaultPluginGovernanceStore());
  const registryPath = arg('--model-registry', process.env.DDA_MODEL_REGISTRY_STORE ?? defaultModelRegistryStore());
  const governance = createPluginGovernance({ storagePath: governancePath });
  const registry = createModelRegistry({ storagePath: registryPath });
  await Promise.all([governance.load(), registry.load()]);
  const versions = {
    appVersion: HARNESS_APP_VERSION,
    producerVersion: HARNESS_PRODUCER_VERSION,
    policyVersion: HARNESS_POLICY_VERSION,
    protocolVersion: HARNESS_PROTOCOL_VERSION,
    storageSchemaVersion: HARNESS_STORAGE_SCHEMA_VERSION
  };
  const sbom = await buildSbom({ lockPaths });
  const pluginLock = buildPluginLock({ plugins: governance.list(), versionLifecycle: governance.versionLifecycleSnapshot() });
  const modelLock = buildModelLock({ models: registry.list() });
  const evidence = [];
  for (const [name, flag] of [['releaseCheck', '--release-check'], ['w10Evidence', '--w10-evidence'], ['retentionObservation', '--retention-observation']]) {
    const path = argValue(flag);
    if (!path) { evidence.push({ name, ok: false, code: 'EVIDENCE_PATH_MISSING' }); continue; }
    let parsed;
    try {
      parsed = JSON.parse(await readFile(path, 'utf8'));
    } catch {
      evidence.push({ name, ok: false, code: 'EVIDENCE_UNAVAILABLE', path });
      continue;
    }
    const digest = await releaseFileDigest(path).catch(() => undefined);
    if (name === 'releaseCheck') {
      evidence.push({ name, path, digest, ok: parsed?.passed === true, code: parsed?.passed === true ? undefined : 'RELEASE_CHECK_NOT_PASSED' });
    } else if (name === 'w10Evidence') {
      evidence.push({ name, path, digest, ok: parsed?.releaseDecision === 'READY', code: parsed?.releaseDecision === 'READY' ? undefined : `W10_${parsed?.releaseDecision ?? 'MISSING'}`, blockingReasons: parsed?.blockingReasons });
    } else {
      evidence.push({ name, path, digest, ok: parsed?.ok === true, code: parsed?.ok === true ? undefined : 'RETENTION_OBSERVATION_NOT_OK' });
    }
  }
  const checks = [
    { name: 'storageSchemaVersion', ok: Number.isSafeInteger(HARNESS_STORAGE_SCHEMA_VERSION) && HARNESS_STORAGE_SCHEMA_VERSION > 0 },
    { name: 'sbom', ok: sbom.componentCount > 0, code: sbom.componentCount > 0 ? undefined : 'SBOM_EMPTY' },
    { name: 'modelLock', ok: modelLock.modelCount > 0, code: modelLock.modelCount > 0 ? undefined : 'MODEL_LOCK_EMPTY' },
    { name: 'pluginEvidence', ok: true },
    // The phase-2 target channel WINDOWS_FULL_LOCAL runs controlled tasks too, so
    // the gate accepts every controlled channel instead of only the phase-1.5 one.
    { name: 'controlledChannel', ok: isControlledReleaseChannel(releaseChannel), code: isControlledReleaseChannel(releaseChannel) ? undefined : 'RELEASE_CHANNEL_NOT_CONTROLLED' }
  ];
  const artifacts = [];
  for (const path of artifactPaths) artifacts.push({ path, digest: await releaseFileDigest(path).catch(() => undefined) });
  const decision = buildReleaseDecision({ versionManifest: { versions }, sbom, pluginLock, modelLock, checks, evidence });
  const manifest = {
    schemaVersion: '1.0',
    artifact: 'DDA_VERSION_MANIFEST',
    generatedAtMs: Date.now(),
    releaseChannel,
    versions,
    sbomDigest: releaseDigest(sbom),
    pluginLockDigest: releaseDigest(pluginLock),
    modelLockDigest: releaseDigest(modelLock),
    releaseDecisionDigest: releaseDigest(decision),
    artifacts,
    evidence
  };
  const outputs = {
    manifest: argValue('--output'),
    sbom: argValue('--sbom-output'),
    pluginLock: argValue('--plugin-lock-output'),
    modelLock: argValue('--model-lock-output'),
    decision: argValue('--decision-output')
  };
  const written = await writeReleaseArtifacts({ manifest, sbom, pluginLock, modelLock, decision, outputs });
  return { ok: true, operation: 'release-manifest', releaseChannel, decision, written };
}

export async function runReadModelCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const harnessPath = taskHarnessEventStore(trajectoryPath, scopedTrajectory);
  if (!harnessPath) throw new Error('READ_MODEL_EVENT_STORE_REQUIRED');
  const projectionPath = arg('--read-model', process.env.DDA_READ_MODEL_STORE ?? `${harnessPath}.read-model.json`);
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  const rebuilder = createReadModelRebuilder({ eventStore });
  const operation = command === 'rebuild-read-model' ? 'rebuild'
    : command === 'projection-check' ? 'projection-check'
      : command === 'replay-run' ? 'replay-run'
        : positionalOperation('rebuild');
  if (operation === 'rebuild' || operation === 'rebuild-read-model') {
    await assertProjectionOutput(projectionPath, [harnessPath]);
    const projection = await rebuilder.rebuild({ storagePath: projectionPath });
    const timelineLimit = Number(argValue('--timeline-limit') ?? 200);
    const timelineCursor = Number(argValue('--timeline-cursor') ?? 0);
    return {
      ok: true,
      operation: 'rebuild',
      projection,
      ...rebuilder.pageTimeline(projection, { cursor: timelineCursor, limit: timelineLimit })
    };
  }
  if (operation === 'replay-run') {
    const runId = arg('--run-id');
    if (typeof runId !== 'string' || !runId.trim()) throw new Error('READ_MODEL_RUN_ID_REQUIRED');
    const runProjectionPath = `${harnessPath}.run-${sha256Digest(runId).slice(7)}.read-model.json`;
    const outputPath = arg('--output', runProjectionPath);
    await assertProjectionOutput(outputPath, [projectionPath, harnessPath], 'READ_MODEL_REPLAY_OUTPUT_CONFLICT');
    const projection = await rebuilder.replayRun({ runId, storagePath: outputPath });
    return { ok: true, operation: 'replay-run', runId, projection };
  }
  if (operation === 'projection-check' || operation === 'check') {
    return { ok: true, operation: 'projection-check', verification: await rebuilder.projectionCheck({ runId: argValue('--run-id'), storagePath: projectionPath }) };
  }
  throw new Error('READ_MODEL_OPERATION_INVALID');
}

export async function runHarnessEventStoreCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined
    || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const harnessPath = arg('--harness-event-store', process.env.DDA_HARNESS_EVENT_STORE
    ?? (!scopedTrajectory ? defaultHarnessEventStore()
      : (isControlledRelease(resolveReleaseChannel()) && trajectoryPath ? `${trajectoryPath}.db`
        : (trajectoryPath ? `${trajectoryPath}.harness-events.json` : defaultHarnessEventStore()))));
  const store = createHarnessEventStore({ storagePath: harnessPath });
  const operation = positionalOperation('summary');
  if (operation === 'checkpoint' || operation === 'restore') {
    const outputPath = argValue('--output');
    if (!outputPath) throw new Error('HARNESS_CHECKPOINT_OUTPUT_REQUIRED');
    const sourcePath = operation === 'restore' ? argValue('--source') : harnessPath;
    const report = await (operation === 'restore' ? restoreHarnessDatabase : checkpointHarnessDatabase)(sourcePath, outputPath);
    return { ok: true, operation, report };
  }
  if (operation === 'import') {
    const sourcePath = arg('--source', trajectoryPath);
    if (!sourcePath) throw new Error('HARNESS_IMPORT_SOURCE_REQUIRED');
    const sourceFormat = arg('--source-format', 'trajectory-jsonl');
    if (!['trajectory-jsonl', 'harness-json'].includes(sourceFormat)) throw new Error('HARNESS_IMPORT_FORMAT_INVALID');
    const raw = await readFile(sourcePath, 'utf8');
    const imported = sourceFormat === 'harness-json'
      ? await store.importLegacySnapshot(JSON.parse(raw))
      : await store.importLegacyEvents(parseLegacyTrajectoryEvents(raw), { sourceStore: 'trajectory-jsonl' });
    return { ok: true, importedCount: imported.length, summary: store.summary() };
  }
  if (operation === 'archive-thread' || operation === 'archive-threads' || operation === 'archive-stale' || operation === 'restore-thread' || operation === 'vacuum') {
    const { archiveStaleRuns, archiveThreadEvents, archiveThreadEventsBatch, restoreThreadEvents, vacuumHarnessDatabase } = await import('../harness-event-archive.mjs');
    if (operation === 'vacuum') return { ok: true, operation, ...vacuumHarnessDatabase(harnessPath) };
    if (operation === 'archive-stale') {
      const maxAgeMsArg = argValue('--max-age-ms');
      const maxAgeDaysArg = argValue('--max-age-days');
      let maxAgeMs = 14 * 24 * 60 * 60 * 1000;
      if (maxAgeMsArg !== undefined) {
        maxAgeMs = Number(maxAgeMsArg);
      } else if (maxAgeDaysArg !== undefined) {
        const days = Number(maxAgeDaysArg);
        if (!Number.isFinite(days) || days < 0) throw new Error('HARNESS_ARCHIVE_AGE_INVALID');
        maxAgeMs = Math.round(days * 24 * 60 * 60 * 1000);
      }
      const limit = Number(arg('--limit', '2000'));
      const vacuum = arg('--vacuum', 'true') !== 'false';
      const report = await archiveStaleRuns({ harnessPath, maxAgeMs, limit, vacuum });
      return { ok: true, operation, ...report };
    }
    if (operation === 'archive-threads') {
      const raw = arg('--thread-ids');
      let threadIds;
      try { threadIds = JSON.parse(raw ?? ''); }
      catch { throw new Error('THREAD_ID_INVALID'); }
      const report = await archiveThreadEventsBatch({
        harnessPath, threadIds, vacuum: arg('--vacuum', 'false') === 'true'
      });
      return { ok: true, operation, ...report };
    }
    const threadId = arg('--thread-id');
    const vacuum = arg('--vacuum', 'false') === 'true';
    const report = await (operation === 'archive-thread'
      ? archiveThreadEvents({ harnessPath, threadId, vacuum })
      : restoreThreadEvents({ harnessPath, threadId, vacuum }));
    return { ok: true, operation, ...report };
  }
  await store.load();
  if (operation === 'list') return { ok: true, events: await store.list({ runId: argValue('--run-id') }) };
  if (operation === 'verify') return { ok: true, verification: await store.verify() };
  if (operation === 'summary') return { ok: true, summary: store.summary() };
  if (operation === 'retention-worker') {
    const retentionMs = Number(arg('--retention-ms', process.env.DDA_RETENTION_MS ?? String(30 * 24 * 60 * 60 * 1000)));
    if (!Number.isSafeInteger(retentionMs) || retentionMs < 0) throw new Error('RETENTION_PERIOD_INVALID');
    const intervalMs = parseRetentionWorkerInterval(arg('--interval-ms', process.env.DDA_RETENTION_WORKER_INTERVAL_MS));
    const batchSize = parseRetentionWorkerBatchSize(arg('--batch-size', process.env.DDA_RETENTION_WORKER_BATCH_SIZE));
    const failureLimit = parseRetentionWorkerFailureLimit(arg('--failure-limit', process.env.DDA_RETENTION_WORKER_FAILURE_LIMIT));
    const progressPath = arg('--progress-store', process.env.DDA_RETENTION_PROGRESS_STORE ?? (harnessPath ? `${harnessPath}.retention-progress.json` : undefined));
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      const worker = createRetentionWorker({
        intervalMs,
        batchSize,
        failureLimit,
        progressStore: createFileRetentionProgressStore(progressPath),
        listExpired: async () => {
          const nowMs = Date.now();
          const events = await store.list();
          const lastByRun = new Map();
          for (const event of events) {
            const prior = lastByRun.get(event.runId);
            if (!prior || event.observedAtMs > prior) lastByRun.set(event.runId, event.observedAtMs);
          }
          return [...lastByRun].filter(([, lastEventAtMs]) => lastEventAtMs + retentionMs <= nowMs).map(([runId]) => runId);
        },
        purgeRun: (runId) => store.purgeRun(runId, { reason: 'RETENTION_EXPIRED' }),
        emit: (event) => writeStdout(`${JSON.stringify({ type: 'retention_worker', ...event })}\n`)
      });
      const result = await worker.start({ signal: controller.signal });
      return { ok: true, operation, retentionMs, intervalMs, batchSize, failureLimit, progressStore: progressPath ? 'PERSISTED' : 'MEMORY_ONLY', ...result };
    } finally {
      process.removeListener('SIGINT', stop);
      process.removeListener('SIGTERM', stop);
    }
  }

  if (operation === 'retention') {
    const retentionMs = Number(arg('--retention-ms', process.env.DDA_RETENTION_MS ?? String(30 * 24 * 60 * 60 * 1000)));
    if (!Number.isSafeInteger(retentionMs) || retentionMs < 0) throw new Error('RETENTION_PERIOD_INVALID');
    const events = await store.list({ runId: argValue('--run-id') });
    const groups = new Map();
    for (const event of events) {
      const current = groups.get(event.runId) ?? { runId: event.runId, eventCount: 0, firstEventAtMs: event.observedAtMs, lastEventAtMs: event.observedAtMs, lastSequence: 0 };
      current.eventCount += 1;
      current.firstEventAtMs = Math.min(current.firstEventAtMs, event.observedAtMs);
      current.lastEventAtMs = Math.max(current.lastEventAtMs, event.observedAtMs);
      current.lastSequence = Math.max(current.lastSequence, event.sequence);
      groups.set(event.runId, current);
    }
    const runs = [...groups.values()].map((run) => ({ ...run, retentionUntilMs: run.lastEventAtMs + retentionMs }));
    if (!hasFlag('--purge-expired')) return { ok: true, operation, retentionMs, runs };
    const nowMs = Number(arg('--now-ms', String(Date.now())));
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error('RETENTION_NOW_INVALID');
    const expired = runs.filter((run) => run.retentionUntilMs <= nowMs);
    const purgeLimit = Number(arg('--purge-limit', String(expired.length || 1)));
    if (!Number.isSafeInteger(purgeLimit) || purgeLimit < 1) throw new Error('RETENTION_PURGE_LIMIT_INVALID');
    const purged = [];
    for (const run of expired.slice(0, purgeLimit)) purged.push({ runId: run.runId, ...(await store.purgeRun(run.runId, { reason: 'RETENTION_EXPIRED' })) });
    const remainingExpiredCount = Math.max(0, expired.length - purged.length);
    const readModelPath = arg('--read-model', process.env.DDA_READ_MODEL_STORE ?? (harnessPath ? harnessPath + '.read-model.json' : undefined));
    let projection;
    if (readModelPath && purged.length) {
      const rebuilder = createReadModelRebuilder({ eventStore: store });
      projection = await rebuilder.rebuild({ storagePath: readModelPath });
    }
    return { ok: true, operation, retentionMs, nowMs, runs, expiredCount: expired.length, purgedCount: purged.length, remainingExpiredCount, purged, ...(projection ? { projectionChecksum: projection.projectionChecksum } : {}) };
  }
  if (operation === 'purge') {
    const runId = argValue('--run-id');
    if (!runId) throw new Error('HARNESS_PURGE_RUN_REQUIRED');
    const result = await store.purgeRun(runId, { reason: arg('--reason', 'USER_DELETE') });
    const readModelPath = arg('--read-model', process.env.DDA_READ_MODEL_STORE ?? (harnessPath ? harnessPath + '.read-model.json' : undefined));
    let projection;
    if (readModelPath) {
      const rebuilder = createReadModelRebuilder({ eventStore: store });
      projection = await rebuilder.rebuild({ storagePath: readModelPath });
    }
    return { ok: true, operation, ...result, ...(projection ? { projectionChecksum: projection.projectionChecksum } : {}) };
  }
  throw new Error('HARNESS_EVENT_OPERATION_INVALID');
}

export async function runGitAuditCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined
    || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const auditPath = arg('--audit-store', process.env.DDA_GIT_AUDIT_STORE
    ?? (scopedTrajectory && trajectoryPath ? `${trajectoryPath}.git-audit.json` : defaultGitAuditStore()));
  const harnessEventStorePath = arg('--harness-event-store', process.env.DDA_HARNESS_EVENT_STORE
    ?? (!scopedTrajectory ? defaultHarnessEventStore() : undefined));
  const trajectory = createTrajectoryStore(trajectoryPath, harnessEventStorePath ? { harnessStoragePath: harnessEventStorePath } : {});
  const audit = createGitAuditStore({ storagePath: auditPath, ...auditSigningOptions() });
  const operation = positionalOperation('list');
  if (operation === 'snapshot') {
    const runId = arg('--run-id', `audit-${randomUUID()}`);
    const observation = await createGitObserver({
      workspaceRoot: canonicalWorkspacePath(arg('--workspace', '')),
      timeoutMs: Number(arg('--timeout-ms', process.env.DDA_GIT_OBSERVER_TIMEOUT_MS ?? '60000')),
      untrackedFiles: arg('--git-observer-untracked', process.env.DDA_GIT_OBSERVER_UNTRACKED ?? 'normal')
    }).snapshot({ reason: argValue('--reason') });
    const event = await trajectory.append({
      runId,
      kind: 'GitStateObserved',
      payload: { observation },
      sensitivity: 'SECURITY_AUDIT'
    });
    const checkpoint = await audit.append({
      runId,
      eventId: event.eventId,
      eventSequence: event.sequence,
      checkpointKind: arg('--checkpoint-kind', 'OBSERVATION'),
      scopeSnapshotDigest: observation.observationDigest,
      observationDigest: observation.observationDigest,
      trajectoryRootDigest: event.recordDigest,
      observation
    });
    return { ok: true, observation, event, checkpoint };
  }
  await audit.load();
  if (operation === 'list') {
    return { ok: true, checkpoints: await audit.list({ runId: argValue('--run-id') }) };
  }
  if (operation === 'show') {
    const checkpointId = arg('--checkpoint-id', arg('--id'));
    if (!checkpointId) throw new Error('GIT_AUDIT_CHECKPOINT_REQUIRED');
    const checkpoint = await audit.get(checkpointId);
    if (!checkpoint) throw new Error('GIT_AUDIT_CHECKPOINT_NOT_FOUND');
    return { ok: true, checkpoint };
  }
  if (operation === 'violations') {
    const checkpoints = await audit.list({ runId: argValue('--run-id') });
    return { ok: true, violations: checkpoints.filter((checkpoint) => ['SCOPE_VIOLATION', 'QUARANTINED'].includes(checkpoint.status) || checkpoint.checkpointKind === 'SCOPE_VIOLATION') };
  }
  if (operation === 'diff') {
    const fromId = arg('--from');
    const toId = arg('--to');
    if (!fromId || !toId) throw new Error('GIT_AUDIT_DIFF_CHECKPOINTS_REQUIRED');
    const from = await audit.get(fromId);
    const to = await audit.get(toId);
    if (!from || !to) throw new Error('GIT_AUDIT_CHECKPOINT_NOT_FOUND');
    const fields = ['status', 'checkpointKind', 'eventSequence', 'scopeSnapshotDigest', 'observationDigest', 'trajectoryRootDigest', 'errorCode'];
    const comparable = (checkpoint, field) => field === 'observationDigest'
      ? (checkpoint.observationDigest ?? checkpoint.scopeSnapshotDigest)
      : checkpoint[field];
    const changed = Object.fromEntries(fields.filter((field) => comparable(from, field) !== comparable(to, field)).map((field) => [field, { from: comparable(from, field) ?? null, to: comparable(to, field) ?? null }]));
    return { ok: true, from: fromId, to: toId, changed, observationChanged: comparable(from, 'observationDigest') !== comparable(to, 'observationDigest') };
  }
  if (operation === 'rebuild') {
    const events = (await trajectory.list()).filter((event) => event.kind === 'GitStateObserved');
    const rebuilt = [];
    for (const event of events) {
      const observation = event.payload?.observation;
      const checkpoint = await audit.append({
        checkpointId: `rebuilt:${event.eventId}`, runId: event.runId, eventId: event.eventId, eventSequence: event.sequence,
        checkpointKind: 'REBUILT', status: event.payload?.errorCode ? 'AUDIT_DEGRADED' : 'READY',
        ...(observation?.observationDigest ? { observationDigest: observation.observationDigest, scopeSnapshotDigest: observation.observationDigest, observation } : {}),
        trajectoryRootDigest: event.recordDigest, errorCode: event.payload?.errorCode
      });
      rebuilt.push(checkpoint);
    }
    return { ok: true, operation, rebuiltCount: rebuilt.length, checkpoints: rebuilt };
  }
  if (operation === 'export') {
    const exportPath = arg('--output');
    if (!exportPath) throw new Error('GIT_AUDIT_EXPORT_PATH_REQUIRED');
    const payload = { schemaVersion: '1.0', exportedAtMs: Date.now(), checkpoints: await audit.list({ runId: argValue('--run-id') }) };
    await writeFile(exportPath, `${JSON.stringify(payload, null, 2)}
`, 'utf8');
    return { ok: true, operation, outputPath: exportPath, checkpointCount: payload.checkpoints.length };
  }
  if (operation === 'verify') {
    return { ok: true, verification: await audit.verify({ events: await trajectory.list() }) };
  }
  throw new Error('GIT_AUDIT_OPERATION_INVALID');
}

export async function runMemoryCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const controlled = isControlledRelease(resolveReleaseChannel());
  const storagePath = arg('--memory-store', process.env.DDA_MEMORY_STORE
    ?? (controlled && scopedTrajectory && trajectoryPath ? `${trajectoryPath}.memory.json` : defaultMemoryStore()));
  const harnessPath = controlled ? taskHarnessEventStore(trajectoryPath, scopedTrajectory)
    : arg('--harness-event-store', process.env.DDA_HARNESS_EVENT_STORE
    ?? (!scopedTrajectory ? defaultHarnessEventStore()
      : (trajectoryPath ? `${trajectoryPath}.harness-events.json` : defaultHarnessEventStore())));
  const operation = positionalOperation('list');
  if (operation === 'list' || operation === 'get') {
    // Listing skills does not open the harness database. A task can keep
    // that store while this process reads the memory journal file.
    const journal = createMemoryJournal({ storagePath });
    await journal.load();
    if (operation === 'get') {
      const memoryId = argValue('--memory-id');
      if (!memoryId) throw new Error('MEMORY_ID_REQUIRED');
      return { ok: true, memory: journal.get(memoryId) };
    }
    let memories = journal.list(argValue('--status'));
    try {
      const threadPath = arg('--thread-store', process.env.DDA_THREAD_STORE
        ?? (scopedTrajectory && trajectoryPath ? `${trajectoryPath}.threads.json` : defaultThreadStore()));
      const threads = createThreadStore({ storagePath: threadPath });
      memories = attachMemoryWorkspacePaths(memories, await threads.list());
    } catch {
      // The skill list still returns when the source project cannot be resolved.
    }
    return { ok: true, memories };
  }
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  await eventStore.load();
  const journal = createMemoryJournal({ storagePath, eventStore });
  await journal.load();
  const parseSourceEventIds = () => {
    const sourceArgument = argValue('--source-event-ids');
    if (sourceArgument === undefined) return [];
    let sourceEventIds;
    try { sourceEventIds = JSON.parse(sourceArgument); } catch { throw new Error('MEMORY_SOURCES_INVALID_JSON'); }
    if (!Array.isArray(sourceEventIds)) throw new Error('MEMORY_SOURCES_INVALID');
    return sourceEventIds;
  };
  const validateSourceEventIds = async (sourceEventIds, requestedRunId) => {
    if (sourceEventIds.length === 0) return;
    const trajectory = scopedTrajectory && !controlled ? createTrajectoryStore(trajectoryPath) : createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
    const sourceEvents = await trajectory.list();
    const byId = new Map(sourceEvents.map((event) => [event.eventId, event]));
    const missing = sourceEventIds.filter((eventId) => typeof eventId !== 'string' || !byId.has(eventId));
    if (missing.length > 0) throw new Error(`MEMORY_SOURCE_NOT_FOUND:${missing.slice(0, 8).join(',')}`);
    if (requestedRunId && requestedRunId !== 'manual') {
      const mismatched = sourceEventIds.filter((eventId) => byId.get(eventId)?.runId !== requestedRunId);
      if (mismatched.length > 0) throw new Error('MEMORY_SOURCE_RUN_MISMATCH');
    }
  };
  const parseMemoryIds = (flagName) => {
    const value = argValue(flagName);
    if (value === undefined) return undefined;
    let ids;
    try { ids = JSON.parse(value); } catch { throw new Error('MEMORY_CONFLICTS_INVALID_JSON'); }
    if (!Array.isArray(ids)) throw new Error('MEMORY_CONFLICTS_INVALID');
    return ids;
  };
  if (operation === 'propose') {
    const statement = argValue('--statement');
    if (!statement) throw new Error('MEMORY_STATEMENT_REQUIRED');
    const sourceEventIds = parseSourceEventIds();
    await validateSourceEventIds(sourceEventIds, argValue('--run-id'));
    const record = await journal.proposeDurably({
      runId: argValue('--run-id') ?? 'manual',
      statement,
      sourceEventIds,
      scope: arg('--scope', 'workspace'),
      confidence: Number(arg('--confidence', '0.5')),
      sensitivity: arg('--sensitivity', 'INTERNAL'),
      version: Number(arg('--version', '1')),
      supersedesMemoryId: argValue('--supersedes-memory-id'),
      conflictsWithMemoryIds: parseMemoryIds('--conflicts-with-memory-ids')
    });
    await journal.flush();
    return { ok: true, memory: record };
  }
  if (operation === 'edit') {
    const memoryId = argValue('--memory-id');
    if (!memoryId) throw new Error('MEMORY_ID_REQUIRED');
    const sourceEventIds = argValue('--source-event-ids') === undefined ? undefined : parseSourceEventIds();
    if (sourceEventIds) await validateSourceEventIds(sourceEventIds, argValue('--run-id'));
    const confidenceArgument = argValue('--confidence');
    const record = await journal.editDurably(memoryId, {
      ...(argValue('--statement') === undefined ? {} : { statement: argValue('--statement') }),
      ...(sourceEventIds === undefined ? {} : { sourceEventIds }),
      ...(argValue('--scope') === undefined ? {} : { scope: argValue('--scope') }),
      ...(confidenceArgument === undefined ? {} : { confidence: Number(confidenceArgument) }),
      ...(argValue('--sensitivity') === undefined ? {} : { sensitivity: argValue('--sensitivity') }),
      ...(argValue('--conflicts-with-memory-ids') === undefined ? {} : { conflictsWithMemoryIds: parseMemoryIds('--conflicts-with-memory-ids') })
    });
    await journal.flush();
    return { ok: true, memory: record };
  }
  if (operation === 'resolve-conflict') {
    const memoryId = argValue('--memory-id');
    if (!memoryId) throw new Error('MEMORY_ID_REQUIRED');
    const memory = await journal.resolveConflictDurably(memoryId, arg('--reason', 'USER_RESOLVED_CONFLICT'));
    await journal.flush();
    return { ok: true, memory };
  }
  if (operation === 'verify') {
    const memoryId = argValue('--memory-id');
    if (!memoryId) throw new Error('MEMORY_ID_REQUIRED');
    const memory = await journal.verifyDurably(memoryId, {
      accepted: parseBoolean(argValue('--accepted'), false),
      reason: arg('--reason', 'REVIEW_REQUIRED')
    });
    await journal.flush();
    return { ok: true, memory };
  }
  if (operation === 'delete') {
    const memoryId = argValue('--memory-id');
    if (!memoryId) throw new Error('MEMORY_ID_REQUIRED');
    const memory = await journal.deleteDurably(memoryId);
    await journal.flush();
    return { ok: true, memory };
  }
  if (operation === 'activate') {
    const memoryId = argValue('--memory-id');
    if (!memoryId) throw new Error('MEMORY_ID_REQUIRED');
    const memory = await journal.activateDurably(memoryId);
    await journal.flush();
    return { ok: true, memory };
  }
  if (operation === 'retract') {
    const memoryId = argValue('--memory-id');
    if (!memoryId) throw new Error('MEMORY_ID_REQUIRED');
    const memory = await journal.retractDurably(memoryId, arg('--reason', 'USER_REVOKED'));
    await journal.flush();
    return { ok: true, memory };
  }
  if (operation === 'expire') {
    const memories = journal.expire({ now: Number(arg('--now', String(Date.now()))) });
    await journal.flush();
    return { ok: true, memories };
  }
  if (operation === 'decay') {
    const memories = journal.decay({
      now: Number(arg('--now', String(Date.now()))),
      halfLifeMs: Number(arg('--half-life-ms', String(30 * 24 * 60 * 60 * 1000))),
      minConfidence: Number(arg('--min-confidence', '0.05'))
    });
    await journal.flush();
    return { ok: true, memories };
  }
  if (operation === 'prune') {
    const memories = journal.prune({
      beforeMs: Number(arg('--before-ms', String(Date.now()))),
      limit: Number(arg('--limit', '256'))
    });
    await journal.flush();
    return { ok: true, memories };
  }
  throw new Error('MEMORY_OPERATION_INVALID');
}

export async function runExecutionStateCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const storagePath = arg('--execution-state-store', process.env.DDA_EXECUTION_STATE_STORE ?? (trajectoryPath ? `${trajectoryPath}.execution.json` : undefined));
  const store = createExecutionStateStore({ storagePath });
  await store.load();
  const operation = positionalOperation('list');
  if (operation === 'list') {
    const recordType = argValue('--record-type');
    if (recordType && !['intent', 'approval', 'lease'].includes(recordType)) throw new Error('EXECUTION_RECORD_TYPE_INVALID');
    return { ok: true, records: store.list(recordType) };
  }
  if (operation === 'get') {
    const recordId = argValue('--record-id');
    if (!recordId) throw new Error('EXECUTION_RECORD_ID_REQUIRED');
    const record = store.get(recordId);
    if (!record) throw new Error('EXECUTION_STATE_NOT_FOUND');
    return { ok: true, record };
  }
  if (operation === 'cancel-approval') {
    const recordId = argValue('--record-id');
    if (!recordId) throw new Error('EXECUTION_RECORD_ID_REQUIRED');
    const expectedDigest = argValue('--expected-digest');
    const reason = arg('--reason', 'RECOVERY_CANCELLED');
    const record = await store.cancelOrphanedApproval(recordId, { expectedDigest, reason });
    return { ok: true, operation, record };
  }
  if (operation === 'revoke-lease') {
    const recordId = argValue('--record-id');
    if (!recordId) throw new Error('EXECUTION_RECORD_ID_REQUIRED');
    const expectedDigest = argValue('--expected-digest');
    const reason = arg('--reason', 'RECOVERY_REVOKED');
    const record = await store.revokeLeaseWithDigest(recordId, { expectedDigest, reason });
    return { ok: true, operation, record };
  }
  if (operation === 'reconcile') return { ok: true, ...(await store.reconcile()) };
  throw new Error('EXECUTION_OPERATION_INVALID');
}

// Startup recovery is deliberately separate from `task`: the desktop can
// reconcile records left by a lost Node owner before accepting new work. It
// only closes orphaned approvals/leases/contexts and never replays a task or
// side effect automatically.
export async function runRecoveryCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined
    || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const harnessEventStorePath = taskHarnessEventStore(trajectoryPath, scopedTrajectory);
  const trajectory = createTrajectoryStore(trajectoryPath, harnessEventStorePath ? { harnessStoragePath: harnessEventStorePath } : {});
  const recoveryRunId = arg('--run-id', 'recovery-' + randomUUID());
  // An explicitly selected event database owns its recovery sidecars. Never
  // fall back to a different installation's thread cache or process owners.
  const isolatedHarness = harnessEventStorePath && harnessEventStorePath !== defaultHarnessEventStore();
  const scopedStorePath = (suffix, fallback) => scopedTrajectory && trajectoryPath
    ? `${trajectoryPath}.${suffix}`
    : isolatedHarness ? `${harnessEventStorePath}.${suffix}` : fallback();
  const executionStatePath = arg('--execution-state-store', process.env.DDA_EXECUTION_STATE_STORE
    ?? (harnessEventStorePath ? `${harnessEventStorePath}.execution-read-model.json` : (scopedTrajectory && trajectoryPath ? `${trajectoryPath}.execution.json` : undefined)));
  const dreamPath = arg('--dream-store', process.env.DDA_DREAM_STORE
    ?? scopedStorePath('dream.json', defaultDreamStore));
  const execution = createExecutionStateStore({ storagePath: executionStatePath, eventStore: trajectory.harnessEventStore });
  const dream = createDreamScheduler({ storagePath: dreamPath, eventStore: trajectory.harnessEventStore });
  await trajectory.append({ runId: recoveryRunId, kind: 'RecoveryStarted', payload: { recoveryRunId }, sensitivity: 'SECURITY_AUDIT' });
  let workspace;
  const recoveryWorkspace = argValue('--workspace');
  if (recoveryWorkspace) {
    try {
      const observation = await createGitObserver({
        workspaceRoot: canonicalWorkspacePath(recoveryWorkspace),
        timeoutMs: Number(arg('--timeout-ms', process.env.DDA_GIT_OBSERVER_TIMEOUT_MS ?? '60000')),
        untrackedFiles: arg('--git-observer-untracked', process.env.DDA_GIT_OBSERVER_UNTRACKED ?? 'normal')
      }).snapshot({ reason: 'RECOVERY' });
      const gitStatus = observation.status && typeof observation.status === 'object' ? observation.status : {};
      workspace = {
        available: observation.available !== false,
        status: observation.available === false ? String(observation.status ?? 'UNAVAILABLE') : 'READY',
        head: observation.head ?? null,
        observationDigest: observation.observationDigest ?? null,
        workspaceRootDigest: observation.workspaceRootDigest ?? null,
        changedFiles: Number(gitStatus.entryCount ?? 0),
        staged: Number(gitStatus.stagedCount ?? 0),
        unstaged: Number(gitStatus.unstagedCount ?? 0),
        untracked: Number(gitStatus.untrackedCount ?? 0),
        conflicted: Number(gitStatus.conflictedCount ?? 0),
        statusCodes: Array.isArray(gitStatus.statusCodes) ? gitStatus.statusCodes : [],
        pathDigests: Array.isArray(gitStatus.pathDigests) ? gitStatus.pathDigests : [],
        pathDigestTruncated: gitStatus.pathDigestTruncated === true
      };
      const event = await trajectory.append({ runId: recoveryRunId, kind: 'GitStateObserved', payload: { checkpointKind: 'RECOVERY', observation }, sensitivity: 'SECURITY_AUDIT' });
      const auditPath = arg('--audit-store', process.env.DDA_GIT_AUDIT_STORE ?? (harnessEventStorePath ? `${harnessEventStorePath}.git-audit.json` : defaultGitAuditStore()));
      const audit = createGitAuditStore({ storagePath: auditPath, ...auditSigningOptions() });
      await audit.load();
      await audit.append({ runId: recoveryRunId, eventId: event.eventId, eventSequence: event.sequence, checkpointKind: 'RECOVERY', status: 'READY', observationDigest: observation.observationDigest, trajectoryRootDigest: event.recordDigest, observation });
    } catch (error) {
      workspace = { available: false, status: 'ERROR', errorCode: error instanceof Error ? error.message.slice(0, 120) : 'GIT_OBSERVER_FAILED' };
      await trajectory.append({ runId: recoveryRunId, kind: 'GitStateObserved', payload: { checkpointKind: 'RECOVERY', errorCode: workspace.errorCode }, sensitivity: 'SECURITY_AUDIT' });
    }
  }
  await Promise.all([execution.load(), dream.load()]);
  const [executionResult, dreamResult] = await Promise.all([
    execution.reconcile(),
    dream.reconcile()
  ]);
  const roleResult = { reconciled: 0, contexts: [] };
  const threadPath = arg('--thread-store', process.env.DDA_THREAD_STORE ?? scopedStorePath('threads.json', defaultThreadStore));
  const interruptedThreads = await reconcileInterruptedThreads({
    threadPath, eventStore: trajectory.harnessEventStore
  });
  const executionRecords = execution.list();
  const pendingApprovalRecords = executionRecords.filter((record) => record.recordType === 'approval' && ['REQUESTED', 'PRESENTED'].includes(record.state));
  const leaseRecords = executionRecords.filter((record) => record.recordType === 'lease');
  const revokedLeaseRecords = leaseRecords.filter((record) => record.state === 'REVOKED');
  const result = {
    ok: true,
    reconciled: executionResult.reconciled + roleResult.reconciled + dreamResult.reconciled + interruptedThreads,
    interruptedThreads,
    execution: executionResult,
    roles: roleResult,
    dream: dreamResult,
    ...(workspace ? { workspace } : {}),
    remote: { state: 'LOCAL_ONLY', endpoint: null, checkedAtMs: Date.now(), reason: '当前 runtime 未配置远端恢复源' },
    pendingApprovals: pendingApprovalRecords.length,
    pendingApprovalRecords,
    leaseRecords,
    revokedLeases: revokedLeaseRecords.length,
    revokedLeaseRecords
  };
  await trajectory.append({ runId: recoveryRunId, kind: 'RecoveryCompleted', payload: { recoveryRunId, reconciled: result.reconciled }, sensitivity: 'SECURITY_AUDIT' });
  return result;
}

const dreamCandidatesFromEvents = (events, { threads = [], existingMemories = [] } = {}) =>
  extractDreamExperienceCandidates(events, { threads, existingMemories });

const readDreamActiveRuns = async () => {
  const path = argValue('--active-runs-file') ?? process.env.DDA_DREAM_ACTIVE_RUNS_FILE;
  if (!path) return Number(arg('--active-runs', '1'));
  try {
    const text = await readFile(path, 'utf8');
    const value = parseDreamActiveRuns(text);
    if (value !== undefined) return value;
  } catch {
    // A missing or unreadable activity file must block automatic Dreaming.
  }
  return 1;
};

const dreamGateOptions = (sourceEventCount, { daemon = false, activeRuns } = {}) => ({
  idle: parseBoolean(argValue('--idle'), true),
  safetyAllowed: parseBoolean(argValue('--safety-allowed'), true),
  // A long-lived daemon fails closed unless the caller explicitly asserts
  // that no high-priority task is active. One-shot CLI runs retain the
  // historical default of zero active runs.
  activeRuns: Number.isInteger(activeRuns)
    ? activeRuns
    : Number(arg('--active-runs', daemon ? '1' : '0')),
  sessionCount: Number(arg('--session-count', String(sourceEventCount))),
  minSessions: Number(arg('--min-sessions', '0')),
  minutesSinceLastRun: argValue('--minutes-since-last-run') === undefined ? undefined : Number(argValue('--minutes-since-last-run')),
  minIntervalMinutes: argValue('--min-interval-minutes') === undefined ? undefined : Number(argValue('--min-interval-minutes'))
});

const runDreamCycle = async ({ trajectory, journal, scheduler, memoryVerifier, projectId, threadStore, daemon = false }) => {
  const activeRuns = daemon ? await readDreamActiveRuns() : undefined;
  if (daemon && Number.isFinite(activeRuns) && activeRuns > 0) {
    return {
      ok: true,
      dream: { status: 'WAITING_GATE', gateReasons: ['HIGH_PRIORITY_RUN_ACTIVE'] },
      proposedMemories: []
    };
  }
  const sourceEvents = await trajectory.list();
  let threads = [];
  if (threadStore?.load && threadStore?.list) {
    try {
      await threadStore.load();
      threads = await threadStore.list();
    } catch {
      threads = [];
    }
  }
  const existingMemories = attachMemoryWorkspacePaths(journal.list(), threads);
  const result = await scheduler.run({
    projectId,
    gates: dreamGateOptions(sourceEvents.length, { daemon, activeRuns }),
    orient: async () => ({
      sourceEventCount: sourceEvents.length,
      activeMemoryCount: journal.list('ACTIVE').length,
      proposedMemoryCount: journal.list('PROPOSED').length
    }),
    gather: async () => dreamCandidatesFromEvents(sourceEvents, {
      threads,
      existingMemories
    }),
    consolidate: async (candidates) => {
      const seen = new Set();
      return candidates.filter((candidate) => {
        const identity = JSON.stringify([memoryScopeKey(candidate), String(candidate.statement).replace(/\s+/g, ' ').trim().toLowerCase()]);
        if (seen.has(identity)) return false;
        seen.add(identity);
        return true;
      });
    },
    verify: async (candidates) => memoryVerifier.verify({
      candidates,
      sourceEvents,
      existingMemories
    }),
    // Automatic Dream never activates memory. Review accepts only the
    // verifier-approved proposals; the user still must run memory verify and
    // activate explicitly.
    review: async (reports) => reports.filter((report) => report?.verification?.accepted === true),
    prune: async (accepted) => accepted
  });
  const memories = [];
  for (const candidate of result.candidates ?? []) memories.push(await journal.proposeDurably(candidate));
  await Promise.all([journal.flush(), scheduler.flush()]);
  return { ok: true, dream: result, proposedMemories: memories };
};

export async function runDreamCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const controlled = isControlledRelease(resolveReleaseChannel());
  const memoryPath = arg('--memory-store', process.env.DDA_MEMORY_STORE
    ?? (controlled && scopedTrajectory && trajectoryPath ? `${trajectoryPath}.memory.json` : defaultMemoryStore()));
  const dreamPath = arg('--dream-store', process.env.DDA_DREAM_STORE
    ?? (controlled && scopedTrajectory && trajectoryPath ? `${trajectoryPath}.dream.json` : defaultDreamStore()));
  const threadPath = arg('--thread-store', process.env.DDA_THREAD_STORE
    ?? (controlled && scopedTrajectory && trajectoryPath ? `${trajectoryPath}.threads.json` : defaultThreadStore()));
  const harnessPath = controlled ? taskHarnessEventStore(trajectoryPath, scopedTrajectory)
    : arg('--harness-event-store', process.env.DDA_HARNESS_EVENT_STORE ?? defaultHarnessEventStore());
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  await eventStore.load();
  const trajectory = scopedTrajectory && !controlled ? createTrajectoryStore(trajectoryPath) : createTrajectoryStore(trajectoryPath, { harnessEventStore: eventStore });
  const journal = createMemoryJournal({ storagePath: memoryPath, eventStore: scopedTrajectory && !controlled ? undefined : eventStore });
  const threadStore = createThreadStore({ storagePath: threadPath, eventStore: scopedTrajectory && !controlled ? undefined : eventStore });
  const projectId = arg('--project-id', process.env.DDA_PROJECT_ID ?? 'default');
  const scheduler = createDreamScheduler({ storagePath: dreamPath, projectId, eventStore });
  const memoryVerifier = createMemoryVerifier();
  await Promise.all([journal.load(), scheduler.load()]);
  const operation = positionalOperation('run');
  if (operation === 'list') return { ok: true, runs: await scheduler.list() };
  if (operation === 'run') return runDreamCycle({ trajectory, journal, scheduler, memoryVerifier, projectId, threadStore });
  if (operation !== 'daemon') throw new Error('DREAM_OPERATION_INVALID');

  const intervalMs = parseDreamMaintenanceInterval(arg('--interval-ms', process.env.DDA_DREAM_DAEMON_INTERVAL_MS));
  const failureLimit = parseDreamMaintenanceFailureLimit(arg('--failure-limit', process.env.DDA_DREAM_DAEMON_FAILURE_LIMIT));
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const supervisor = createDreamMaintenanceSupervisor({
      intervalMs,
      failureLimit,
      runOnce: () => runDreamCycle({ trajectory, journal, scheduler, memoryVerifier, projectId, threadStore, daemon: true }),
      emit: (event) => {
        writeStdout(`${JSON.stringify({ type: 'dream_maintenance', ...event })}\n`);
      }
    });
    const maintenance = await supervisor.start({ signal: controller.signal });
    return { ok: true, maintenance, runs: await scheduler.list() };
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

// Activation evidence is read from files the operator produced, never
// synthesized here, so an activation cannot claim a migration or self-test
// that never ran.
const readPluginEvidence = async (name, missingCode) => {
  const filePath = argValue(name);
  if (filePath === undefined) throw new Error(missingCode);
  let raw;
  try { raw = await readFile(filePath, 'utf8'); } catch { throw new Error('PLUGIN_EVIDENCE_UNAVAILABLE'); }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error('PLUGIN_EVIDENCE_INVALID_JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('PLUGIN_EVIDENCE_INVALID');
  if (parsed.ok !== true) throw new Error('PLUGIN_EVIDENCE_NOT_OK');
  return parsed;
};

const readPluginManifest = async () => {
  const manifestPath = argValue('--manifest-path');
  const manifestArgument = argValue('--manifest');
  if (!manifestPath && manifestArgument === undefined) throw new Error('PLUGIN_MANIFEST_REQUIRED');
  let raw;
  if (manifestPath) {
    try {
      raw = await readFile(manifestPath, 'utf8');
    } catch {
      throw new Error('PLUGIN_MANIFEST_UNAVAILABLE');
    }
  } else if (manifestArgument.trim().startsWith('{') || manifestArgument.trim().startsWith('[')) {
    raw = manifestArgument;
  } else {
    try {
      raw = await readFile(manifestArgument, 'utf8');
    } catch {
      throw new Error('PLUGIN_MANIFEST_UNAVAILABLE');
    }
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('PLUGIN_MANIFEST_INVALID_JSON');
  }
};

export async function runPluginCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const controlled = isControlledRelease(resolveReleaseChannel());
  const storagePath = arg(
    '--plugin-store',
    arg('--governance-store', process.env.DDA_PLUGIN_GOVERNANCE_STORE
      ?? process.env.DDA_PLUGIN_STORE
      ?? (controlled && scopedTrajectory && trajectoryPath ? `${trajectoryPath}.plugin-governance.json` : defaultPluginGovernanceStore()))
  );
  const scopedPluginStore = argValue('--plugin-store') !== undefined
    || argValue('--governance-store') !== undefined
    || Boolean(process.env.DDA_PLUGIN_GOVERNANCE_STORE?.trim() || process.env.DDA_PLUGIN_STORE?.trim());
  // Precedence: explicit harness override > explicit trajectory scope > explicit
  // plugin store scope > global default. An isolated plugin store must never
  // fall through to the global harness, or its discoveries pollute global audit.
  const harnessPath = arg('--harness-event-store', process.env.DDA_HARNESS_EVENT_STORE
    ?? (controlled && scopedTrajectory && trajectoryPath ? `${trajectoryPath}.db`
      : scopedPluginStore ? storagePath + '.harness-events.db'
        : controlled ? taskHarnessEventStore(trajectoryPath, scopedTrajectory) : defaultHarnessEventStore()));
  if (controlled) assertReleaseHarnessStore(harnessPath);
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  await eventStore.load();
  const operation = pluginOperation();
  const pluginId = argValue('--plugin-id') ?? argValue('--id');
  if (['validate', 'transition', 'load', 'revoke', 'versions', 'install-version', 'activate-version', 'rollback-version'].includes(operation) && !pluginId) {
    throw new Error('PLUGIN_ID_REQUIRED');
  }
  const requestedState = operation === 'transition' ? (argValue('--state') ?? argValue('--to')) : undefined;
  if (operation === 'transition' && !requestedState) throw new Error('PLUGIN_STATE_REQUIRED');
  // Validate user input before opening governance/evaluation stores so a
  // malformed request has one deterministic error and performs no I/O.
  const transitionMetadata = operation === 'transition'
    ? parseJsonObjectArgument('--metadata')
    : undefined;
  let promotionEvaluator;
  if (requestedState === 'ACTIVE') {
    const proposalPath = arg('--evolution-store', process.env.DDA_EVOLUTION_STORE ?? defaultEvolutionStore());
    const reportPath = arg('--evaluation-store', process.env.DDA_EVALUATION_STORE ?? defaultEvolutionEvaluationStore());
    const [{ EvolutionRegistry }, { EvolutionEvaluator }] = await Promise.all([
      import('../plugins/evolution-registry.mjs'),
      import('../evolution-evaluator.mjs')
    ]);
    const registry = new EvolutionRegistry({ storagePath: proposalPath, eventStore });
    await registry.load();
    const promotionControl = new EvolutionControlStore({ eventStore });
    await promotionControl.load();
    promotionEvaluator = new EvolutionEvaluator({ registry, storagePath: reportPath, eventStore, control: promotionControl });
    await promotionEvaluator.load();
  }
  const governance = createPluginGovernance({
    storagePath,
    eventStore,
    requireEvaluation: Boolean(promotionEvaluator),
    evaluationVerifier: ({ plugin, evidence }) => promotionEvaluator?.verifyPluginPromotion({
      ...evidence,
      pluginId: plugin.pluginId,
      packageDigest: plugin.packageDigest
    }) === true
  });
  await governance.load();
  if (operation === 'list') {
    return {
      ok: true,
      plugins: governance.list(),
      versionLifecycle: governance.versionLifecycleSnapshot(),
      loaded: []
    };
  }

  if (operation === 'versions') {
    return {
      ok: true,
      versions: governance.listVersions(pluginId),
      active: governance.versionLifecycle.active(pluginId)
    };
  }

  if (operation === 'install-version') {
    const version = argValue('--version');
    if (!version) throw new Error('PLUGIN_VERSION_REQUIRED');
    const packageDigest = argValue('--package-digest') ?? argValue('--digest');
    if (!packageDigest) throw new Error('PLUGIN_PACKAGE_DIGEST_REQUIRED');
    const record = governance.installVersion({
      pluginId,
      version,
      packageDigest,
      config: parseJsonObjectArgument('--config')
    });
    await governance.flush();
    return { ok: true, version: record, versions: governance.listVersions(pluginId) };
  }

  if (operation === 'activate-version') {
    const version = argValue('--version');
    if (!version) throw new Error('PLUGIN_VERSION_REQUIRED');
    // Side-by-side activation is only granted on operator-supplied migration,
    // self-test and shadow evidence. Missing evidence fails closed instead of
    // falling back to an implicit success.
    const migrationPlan = await readPluginEvidence('--migration-plan', 'PLUGIN_MIGRATION_EVIDENCE_REQUIRED');
    const selfTestReport = await readPluginEvidence('--self-test-report', 'PLUGIN_SELF_TEST_EVIDENCE_REQUIRED');
    const shadowReport = await readPluginEvidence('--shadow-report', 'PLUGIN_SHADOW_EVIDENCE_REQUIRED');
    if (!migrationPlan.config || typeof migrationPlan.config !== 'object' || Array.isArray(migrationPlan.config)) {
      throw new Error('PLUGIN_MIGRATION_EVIDENCE_INVALID');
    }
    const activation = await governance.activateVersion(pluginId, version, {
      migrate: async () => ({ ok: true, config: migrationPlan.config }),
      selfTest: async () => ({ ok: selfTestReport.ok === true, reportDigest: selfTestReport.reportDigest }),
      shadow: async () => ({ ok: shadowReport.ok === true, reportDigest: shadowReport.reportDigest })
    });
    await governance.flush();
    return { ok: true, activation, versions: governance.listVersions(pluginId) };
  }

  if (operation === 'rollback-version') {
    const previous = await governance.rollbackVersion(pluginId);
    await governance.flush();
    return { ok: true, active: previous, versions: governance.listVersions(pluginId) };
  }

  if (operation === 'discover') {
    const pluginRoot = arg('--plugin-root', process.env.DDA_PLUGIN_ROOT ?? defaultPluginRoot());
    if (!pluginRoot) throw new Error('PLUGIN_ROOT_REQUIRED');
    const manifest = await readPluginManifest();
    const entryPath = argValue('--entry-path') ?? argValue('--entry') ?? manifest.entryPath;
    if (!entryPath) throw new Error('PLUGIN_ENTRYPOINT_REQUIRED');
    const registry = new PluginRegistry();
    const loader = createDynamicPluginLoader({ rootDir: pluginRoot, governance, registry });
    const plugin = await loader.discover({
      manifest,
      entryPath,
      ...(argValue('--package-digest') !== undefined ? { packageDigest: argValue('--package-digest') } : {}),
      ...(argValue('--plugin-signature') !== undefined || argValue('--plugin-public-key') !== undefined ? {
        signature: {
          algorithm: 'ed25519',
          manifestDigest: pluginGovernanceDigest(manifest),
          publicKey: argValue('--plugin-public-key') ?? '',
          signature: argValue('--plugin-signature') ?? ''
        }
      } : {})
    });
    await governance.flush();
    return { ok: true, plugin };
  }

  if (operation === 'validate') {
    const plugin = governance.hasDurableSink ? await governance.validateDurably(pluginId, {
      ...(argValue('--expected-digest') !== undefined ? { expectedDigest: argValue('--expected-digest') } : {})
    }) : governance.validate(pluginId, {
      ...(argValue('--expected-digest') !== undefined ? { expectedDigest: argValue('--expected-digest') } : {})
    });
    await governance.flush();
    return { ok: true, plugin };
  }
  if (operation === 'transition') {
    const plugin = governance.hasDurableSink
      ? await governance.transitionDurably(pluginId, requestedState, transitionMetadata)
      : governance.transition(pluginId, requestedState, transitionMetadata);
    await governance.flush();
    return { ok: true, plugin };
  }
  if (operation === 'load') {
    const pluginRoot = arg('--plugin-root', process.env.DDA_PLUGIN_ROOT ?? defaultPluginRoot());
    if (!pluginRoot) throw new Error('PLUGIN_ROOT_REQUIRED');
    const registry = new PluginRegistry();
    const loader = createDynamicPluginLoader({ rootDir: pluginRoot, governance, registry });
    await loader.load(pluginId);
    return {
      ok: true,
      plugin: governance.get(pluginId),
      loaded: loader.get(pluginId),
      registry: registry.list()
    };
  }
  if (operation === 'revoke') {
    const plugin = await governance.revoke(pluginId, argValue('--reason') ?? 'REVOKED');
    await governance.flush();
    return { ok: true, plugin };
  }
  throw new Error('PLUGIN_OPERATION_INVALID');
}

const readJsonValue = async (name, { required = true } = {}) => {
  const filePath = argValue(name);
  if (filePath === undefined) {
    if (required) throw new Error(`${name.replace(/^--/, '').toUpperCase().replace(/-/g, '_')}_REQUIRED`);
    return undefined;
  }
  let raw;
  try { raw = await readFile(filePath, 'utf8'); } catch { throw new Error('EVOLUTION_FIXTURES_UNAVAILABLE'); }
  try { return JSON.parse(raw); } catch { throw new Error('EVOLUTION_FIXTURES_INVALID_JSON'); }
};

export async function runEvolutionCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const controlled = isControlledRelease(resolveReleaseChannel());
  const proposalPath = arg('--evolution-store', process.env.DDA_EVOLUTION_STORE
    ?? (controlled && scopedTrajectory && trajectoryPath ? `${trajectoryPath}.evolution-proposals.json` : defaultEvolutionStore()));
  const reportPath = arg('--evaluation-store', process.env.DDA_EVALUATION_STORE
    ?? (controlled && scopedTrajectory && trajectoryPath ? `${trajectoryPath}.evolution-evaluations.json` : defaultEvolutionEvaluationStore()));
  const harnessPath = controlled ? taskHarnessEventStore(trajectoryPath, scopedTrajectory)
    : arg('--harness-event-store', process.env.DDA_HARNESS_EVENT_STORE ?? defaultHarnessEventStore());
  const eventStore = createHarnessEventStore({ storagePath: harnessPath });
  await eventStore.load();
  const [{ EvolutionRegistry }, { EvolutionEvaluator }] = await Promise.all([
    import('../plugins/evolution-registry.mjs'),
    import('../evolution-evaluator.mjs')
  ]);
  const registry = new EvolutionRegistry({ storagePath: proposalPath, eventStore });
  await registry.load();
  const evolutionControl = new EvolutionControlStore({ eventStore });
  await evolutionControl.load();
  const evaluator = new EvolutionEvaluator({ registry, storagePath: reportPath, eventStore, control: evolutionControl });
  await evaluator.load();
  const operation = positionalOperation('list');
  if (operation === 'list') return {
    ok: true,
    proposals: registry.list(),
    reports: evaluator.list(),
    outcomes: evaluator.listOutcomes(),
    control: evaluator.controlState()
  };
  if (operation === 'cohort') {
    return {
      ok: true,
      cohort: evaluator.cohort({
        ...(argValue('--run-id') !== undefined ? { runId: argValue('--run-id') } : {}),
        ...(argValue('--proposal-id') !== undefined ? { proposalId: argValue('--proposal-id') } : {}),
        ...(argValue('--task-class') !== undefined ? { taskClass: argValue('--task-class') } : {}),
        ...(argValue('--provider') !== undefined ? { provider: argValue('--provider') } : {}),
        ...(argValue('--protocol') !== undefined ? { protocol: argValue('--protocol') } : {}),
        ...(argValue('--model') !== undefined ? { model: argValue('--model') } : {}),
        ...(argValue('--from-ms') !== undefined ? { fromMs: argValue('--from-ms') } : {}),
        ...(argValue('--to-ms') !== undefined ? { toMs: argValue('--to-ms') } : {}),
        ...(argValue('--limit') !== undefined ? { limit: argValue('--limit') } : {})
      })
    };
  }
  if (operation === 'kill' || operation === 'enable') {
    const result = operation === 'kill'
      ? await evolutionControl.kill({
          reason: argValue('--reason') ?? 'MANUAL_KILL_SWITCH',
          actor: argValue('--actor') ?? 'OPERATOR'
        })
      : await evolutionControl.enable({
          reason: argValue('--reason') ?? 'MANUAL_RECOVERY',
          actor: argValue('--actor') ?? 'OPERATOR'
        });
    return { ok: true, operation, ...result };
  }
  if (operation === 'propose') {
    await evolutionControl.assertEnabled('PROPOSAL');
    const proposal = await registry.propose(await readJsonValue('--proposal'));
    return { ok: true, proposal };
  }
  if (operation === 'propose-from-outcome' || operation === 'propose-outcome') {
    const outcomeId = argValue('--outcome-id');
    if (!outcomeId) throw new Error('EVOLUTION_OUTCOME_ID_REQUIRED');
    const generated = await evaluator.proposeFromOutcome({ outcomeId });
    await evaluator.flush();
    return { ok: true, ...generated };
  }
  const proposalId = argValue('--proposal-id');
  if (!proposalId) throw new Error('EVOLUTION_PROPOSAL_ID_REQUIRED');
  if (operation === 'transition') {
    const state = argValue('--state') ?? argValue('--to');
    if (!state) throw new Error('EVOLUTION_STATE_REQUIRED');
    // ACTIVE is a promotion decision, not a generic lifecycle edit. Keep the
    // evaluator as the sole path that can cross the promotion gate so a CLI
    // caller cannot bypass replay/shadow/canary and safety checks.
    if (state === 'ACTIVE') throw new Error('EVOLUTION_PROMOTION_REQUIRED');
    return { ok: true, proposal: await registry.transition(proposalId, state, parseJsonObjectArgument('--metadata')) };
  }
  if (operation === 'rollback') return { ok: true, proposal: await evaluator.rollback(proposalId, arg('--reason', 'MANUAL_ROLLBACK')) };
  if (operation === 'monitor') {
    const result = await evaluator.monitor({
      proposalId,
      minSamples: Number(arg('--min-samples', '3')),
      maxSafetyIncidents: Number(arg('--max-safety-incidents', '0')),
      ...(argValue('--expected-version') !== undefined ? { expectedVersion: argValue('--expected-version') } : {}),
      ...(argValue('--expected-package-digest') !== undefined ? { expectedPackageDigest: argValue('--expected-package-digest') } : {}),
      options: {
        minSuccessDelta: Number(arg('--min-success-delta', '0')),
        maxCostMultiplier: Number(arg('--max-cost-multiplier', '2')),
        maxLatencyMultiplier: Number(arg('--max-latency-multiplier', '2.5'))
      }
    });
    await evaluator.flush();
    return { ok: true, ...result };
  }
  const fixturesValue = await readJsonValue('--fixtures', { required: false });
  let fixtures;
  let datasetKind = argValue('--dataset-kind') ?? 'DEV';
  let datasetVersion = argValue('--dataset-version') ?? '1.0';
  if (fixturesValue !== undefined) {
    const dataset = Array.isArray(fixturesValue)
      ? { datasetKind, datasetVersion, cases: fixturesValue }
      : fixturesValue;
    if (!dataset || !Array.isArray(dataset.cases)) throw new Error('EVOLUTION_FIXTURES_INVALID');
    fixtures = dataset.cases;
    datasetKind = dataset.datasetKind ?? datasetKind;
    datasetVersion = dataset.datasetVersion ?? datasetVersion;
  }
  if (operation === 'replay') {
    if (!fixtures) throw new Error('EVOLUTION_FIXTURES_REQUIRED');
    const report = await evaluator.replay({ proposalId, fixtures, datasetKind, datasetVersion, options: { minSuccessDelta: Number(arg('--min-success-delta', '0')) } });
    await evaluator.flush();
    return { ok: true, report };
  }
  if (operation === 'shadow') {
    if (!fixtures) throw new Error('EVOLUTION_FIXTURES_REQUIRED');
    const result = await evaluator.shadow({ proposalId, fixtures, datasetKind, datasetVersion, options: { minSuccessDelta: Number(arg('--min-success-delta', '0')) } });
    await evaluator.flush();
    return { ok: true, ...result };
  }
  if (operation === 'canary') {
    const result = await evaluator.canary(proposalId, {
      ...(fixtures ? { fixtures } : {}),
      datasetKind,
      datasetVersion,
      eligibleTrafficPercent: Number(arg('--traffic-percent', '5'))
    });
    await evaluator.flush();
    return { ok: true, ...result };
  }
  if (operation === 'promote') {
    const requireHoldout = hasFlag('--require-holdout') || parseBoolean(argValue('--require-holdout'), false);
    const result = await evaluator.promote(proposalId, {
      ...(fixtures ? { fixtures } : {}),
      datasetKind,
      datasetVersion,
      requireHoldout
    });
    await evaluator.flush();
    return { ok: true, ...result };
  }
  throw new Error('EVOLUTION_OPERATION_INVALID');
}

export async function runTools() {
  const workspaceRoot = canonicalWorkspacePath(arg('--workspace', ''));
  const [{ ReadonlyWorkspace }, { createReadonlyToolRegistry }] = await Promise.all([
    import('../plugins/workspace-readonly.mjs'),
    import('../tool-registry.mjs')
  ]);
  const workspace = new ReadonlyWorkspace(workspaceRoot);
  const registry = createReadonlyToolRegistry(workspace);
  const toolName = argValue('--tool');
  if (!toolName) {
    return {
      ok: true,
      workspace: { granted: Boolean(workspaceRoot) },
      tools: registry.list()
    };
  }
  const inputText = argValue('--input');
  let input = {};
  if (inputText !== undefined) {
    try {
      input = JSON.parse(inputText);
    } catch {
      throw new Error('TOOL_INVALID_INPUT_JSON');
    }
  }
  return {
    ok: true,
    tool: toolName,
    result: await registry.invoke(toolName, input),
    tools: registry.list()
  };
}

export async function runThreadCommand() {
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined
    || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const explicitThreadStore = argValue('--thread-store') !== undefined
    || Boolean(process.env.DDA_THREAD_STORE?.trim());
  const harnessEventStorePath = taskHarnessEventStore(trajectoryPath, scopedTrajectory);
  const threadPath = arg('--thread-store', process.env.DDA_THREAD_STORE ?? defaultThreadStore());
  // The dashboard reads the default Phase 1 thread projection from the
  // durable Harness Event Store. Thread commands must use the same authority;
  // otherwise the sidebar can list a thread that get/resume immediately
  // reports as THREAD_NOT_FOUND after a history refresh. An explicitly
  // selected legacy --thread-store remains supported for compatibility.
  const harnessEventStore = harnessEventStorePath && !explicitThreadStore
    ? createHarnessEventStore({ storagePath: harnessEventStorePath })
    : undefined;
  const threads = harnessEventStore
    ? createThreadStore({ storagePath: threadPath, eventStore: harnessEventStore })
    : createThreadStore({ storagePath: threadPath });
  const operation = positionalOperation('list');
  if (argValue('--summary') === 'true' && (operation === 'list' || operation === 'get')) {
    return readThreadHistory({ harnessPath: harnessEventStorePath, threadPath, trajectoryPath,
      explicitThreadStore, threadId: argValue('--thread-id'), listOnly: operation === 'list', summariesOnly: true });
  }
  if (harnessEventStore) await harnessEventStore.load();
  await threads.load();
  if (operation === 'list') return { ok: true, threads: await threads.list() };
  if (operation === 'get' || operation === 'resume') {
    const threadId = argValue('--thread-id');
    if (!threadId) throw new Error('THREAD_ID_REQUIRED');
    const thread = await threads.get(threadId);
    if (!thread) throw new Error('THREAD_NOT_FOUND');
    return { ok: true, thread };
  }
  if (operation === 'create') {
    return {
      ok: true,
      thread: await threads.create({
        cwd: threadHomeForWorkspace(canonicalWorkspacePath(arg('--workspace', ''))),
        title: arg('--title', 'New thread')
      })
    };
  }
  if (operation === 'fork') {
    const threadId = argValue('--thread-id');
    if (!threadId) throw new Error('THREAD_ID_REQUIRED');
    return {
      ok: true,
      thread: await threads.fork(threadId, { title: argValue('--title') })
    };
  }
  throw new Error('THREAD_OPERATION_INVALID');
}

export async function runThreadEventsCommand() {
  return runHistoryCommand('thread-events');
}

export async function runHealth() {
  const releaseChannel = resolveReleaseChannel();
  const configArgument = argValue('--config');
  const environmentConfigPath = process.env.DDA_MODEL_CONFIG?.trim() || undefined;
  const configuredPath = configArgument ?? environmentConfigPath ?? defaultModelConfigPath();
  const fileConfig = await loadModelConfig(configuredPath, {
    required: configArgument !== undefined || environmentConfigPath !== undefined
  });
  const modelConfig = resolveModelConfig({ fileConfig, overrides: modelOverridesFromArgs() });
  return {
    ok: true,
    runtime: {
      releaseChannel,
      ...(runtimeBuildId ? { buildId: runtimeBuildId } : {}),
      node: process.version,
      platform: process.platform
    },
    config: {
      path: configuredPath ?? null,
      loaded: Object.keys(fileConfig).length > 0
    },
    model: {
      provider: modelConfig.provider,
      protocol: modelConfig.protocol,
      model: modelConfig.model
    },
    plugins: manifests()
  };
}

// The desktop shell used to start one short-lived Node process for every
// dashboard section during startup. Keep this read-only aggregate command
// provider-neutral while sharing one module load and one set of file locks.
// Only the two known read failures of the governance chain degrade the optional
// plugin projection. Any other load failure still rejects the whole dashboard.
const DASHBOARD_BLOCKING_PLUGIN_GOVERNANCE_CODES = new Set(['PLUGIN_GOVERNANCE_INVALID', 'PLUGIN_GOVERNANCE_READ_FAILED']);

async function loadDashboardPluginGovernance(governance) {
  try {
    await governance.load();
    return { state: 'AVAILABLE' };
  } catch (error) {
    const errorCode = error instanceof Error ? error.message : undefined;
    if (errorCode && DASHBOARD_BLOCKING_PLUGIN_GOVERNANCE_CODES.has(errorCode)) {
      return { state: 'BLOCKED', errorCode };
    }
    throw error;
  }
}

export async function runDashboardCommand() {
  const releaseChannel = resolveReleaseChannel();
  const trajectoryPath = arg('--trajectory-store', process.env.DDA_TRAJECTORY_STORE ?? defaultTrajectoryStore());
  const scopedTrajectory = argValue('--trajectory-store') !== undefined
    || Boolean(process.env.DDA_TRAJECTORY_STORE?.trim());
  const harnessEventStorePath = taskHarnessEventStore(trajectoryPath, scopedTrajectory);
  const readModelPath = arg('--read-model', process.env.DDA_READ_MODEL_STORE ?? (harnessEventStorePath ? harnessEventStorePath + '.read-model.json' : undefined));
  const scopedStorePath = (suffix, fallback) => scopedTrajectory && trajectoryPath
    ? `${trajectoryPath}.${suffix}`
    : fallback();
  const threadPath = arg('--thread-store', process.env.DDA_THREAD_STORE ?? scopedStorePath('threads.json', defaultThreadStore));
  if (argValue('--summary') === 'true') {
    return runHistoryCommand('dashboard');
  }
  const executionStatePath = arg('--execution-state-store', process.env.DDA_EXECUTION_STATE_STORE
    ?? (harnessEventStorePath ? `${harnessEventStorePath}.execution-read-model.json` : (scopedTrajectory && trajectoryPath ? `${trajectoryPath}.execution.json` : undefined)));
  const feedbackPath = arg('--feedback-store', process.env.DDA_FEEDBACK_STORE ?? scopedStorePath('feedback.json', defaultFeedbackStore));
  const dashboardEventStore = createHarnessEventStore({ storagePath: harnessEventStorePath });
  const feedback = createFeedbackRegistry({ storagePath: feedbackPath, eventStore: dashboardEventStore });
  const memoryPath = arg('--memory-store', process.env.DDA_MEMORY_STORE ?? scopedStorePath('memory.json', defaultMemoryStore));
  const dreamPath = arg('--dream-store', process.env.DDA_DREAM_STORE ?? defaultDreamStore());
  const pluginPath = arg('--plugin-store', arg('--governance-store', process.env.DDA_PLUGIN_GOVERNANCE_STORE
    ?? process.env.DDA_PLUGIN_STORE ?? scopedStorePath('plugin-governance.json', defaultPluginGovernanceStore)));
  const evolutionPath = arg('--evolution-store', process.env.DDA_EVOLUTION_STORE ?? scopedStorePath('evolution-proposals.json', defaultEvolutionStore));
  const evaluationPath = arg('--evaluation-store', process.env.DDA_EVALUATION_STORE ?? scopedStorePath('evolution-evaluations.json', defaultEvolutionEvaluationStore));
  const [{ EvolutionRegistry }, { EvolutionEvaluator }] = await Promise.all([
    import('../plugins/evolution-registry.mjs'),
    import('../evolution-evaluator.mjs')
  ]);
  const execution = createExecutionStateStore({ storagePath: executionStatePath });
  const memory = createMemoryJournal({ storagePath: memoryPath });
  const dream = harnessEventStorePath
    ? createDreamScheduler({ eventStore: dashboardEventStore, projectId: arg('--project-id', process.env.DDA_PROJECT_ID ?? 'default') })
    : createDreamScheduler({ storagePath: dreamPath, projectId: arg('--project-id', process.env.DDA_PROJECT_ID ?? 'default') });
  const governance = harnessEventStorePath
    ? createPluginGovernance({ eventStore: dashboardEventStore })
    : createPluginGovernance({ storagePath: pluginPath });
  const evolution = harnessEventStorePath
    ? new EvolutionRegistry({ eventStore: dashboardEventStore })
    : new EvolutionRegistry({ storagePath: evolutionPath });
  const evolutionControl = harnessEventStorePath
    ? new EvolutionControlStore({ eventStore: dashboardEventStore })
    : new EvolutionControlStore({});
  const modelEgress = createModelEgressLedger({ eventStore: harnessEventStorePath ? dashboardEventStore : undefined });
  const evaluator = harnessEventStorePath
    ? new EvolutionEvaluator({ registry: evolution, eventStore: dashboardEventStore, control: evolutionControl })
    : new EvolutionEvaluator({ registry: evolution, storagePath: evaluationPath, control: evolutionControl });
  const [, , , , pluginGovernanceStatus] = await Promise.all([
    dashboardEventStore.load(),
    execution.load(),
    memory.load(),
    dream.load(),
    loadDashboardPluginGovernance(governance),
    evolution.load(),
    evolutionControl.load(),
    modelEgress.load(),
    evaluator.load()
  ]);
  const modelUsage = await readModelUsage(dashboardEventStore);
  let projection;
  let projectionError;
  let deletedRunIds;
  if (harnessEventStorePath && readModelPath) {
    try {
      const rebuilder = createReadModelRebuilder({ eventStore: dashboardEventStore });
      // Empty authoritative history must replace stale UI state after purge.
      await assertProjectionOutput(readModelPath, [harnessEventStorePath]);
      projection = await loadFreshReadModel({ eventStore: dashboardEventStore, storagePath: readModelPath })
        ?? await rebuilder.rebuild({ storagePath: readModelPath });
      const timelineLimit = Number(argValue('--timeline-limit') ?? 200);
      if (!Number.isInteger(timelineLimit) || timelineLimit < 0 || timelineLimit > 1_000) {
        throw new Error('READ_MODEL_TIMELINE_LIMIT_INVALID');
      }
      const timelinePage = timelineLimit === 0
        ? {
            items: [], cursor: 0, limit: 0, total: projection.timeline.length,
            hasMore: projection.timeline.length > 0,
            ...(projection.timeline.length > 0 ? { nextCursor: 0 } : {})
          }
        : pageProjectionTimeline(projection, { cursor: 0, limit: timelineLimit }).timelinePage;
      projection = { ...projection, timeline: timelinePage.items, timelinePage };
      deletedRunIds = await dashboardEventStore.listDeletedRunIds();
    } catch (error) {
      projectionError = error instanceof Error ? error.message.slice(0, 120) : 'READ_MODEL_REBUILD_FAILED';
    }
  }
  const { threads: threadList } = await readThreadHistory({ harnessPath: harnessEventStorePath, threadPath, trajectoryPath,
    explicitThreadStore: argValue('--thread-store') !== undefined || Boolean(process.env.DDA_THREAD_STORE?.trim()), listOnly: true });
  const feedbackList = await feedback.listDurableSummaries().catch(() => []);
  // A blocked chain was only partly replayed, so no plugin or version facts are
  // read from it. The dashboard shows the block instead of an empty healthy list.
  const pluginList = pluginGovernanceStatus.state === 'AVAILABLE' ? governance.list() : [];
  // Version lifecycle facts come from the same governance store. The desktop
  // panel shows installed/active/rolled-back versions and the quarantine
  // reason instead of inferring them from the governance state alone.
  const pluginVersions = pluginGovernanceStatus.state !== 'AVAILABLE' ? [] : [...new Set(pluginList.map((plugin) => plugin.pluginId))]
    .sort()
    .map((pluginId) => {
      const record = pluginList.find((item) => item.pluginId === pluginId);
      const active = governance.versionLifecycle.active(pluginId);
      const quarantined = record?.state === 'QUARANTINED' || record?.state === 'REJECTED';
      return {
        pluginId,
        activeVersion: active?.version,
        governanceState: record?.state,
        quarantineReason: quarantined ? (record?.transition?.metadata?.reason ?? record?.state) : undefined,
        versions: governance.versionLifecycle.list(pluginId)
      };
    });
  const proposalList = evolution.list();
  const reportList = evaluator.list();
  // The dashboard must be able to state, from live facts rather than intent,
  // whether a support bundle can be produced and what it would omit. The same
  // privacy scanner that guards the real export runs over the aggregate the UI
  // is about to render, so a leak in the UI-visible summary fails here.
  const supportBundle = (() => {
    const stores = {
      harness: {
        status: harnessEventStorePath ? (projection ? 'WIRED' : 'UNAVAILABLE') : 'UNAVAILABLE',
        projectionVersion: projection?.projectionVersion,
        projectionChecksum: projection?.projectionChecksum,
        runCount: projection?.runCount
      },
      threads: { count: threadList.length },
      feedback: { count: feedbackList.length },
      memories: { count: memory.list().length },
      plugins: pluginGovernanceStatus.state === 'BLOCKED'
        ? { status: 'BLOCKED', errorCode: pluginGovernanceStatus.errorCode, count: 0 }
        : { status: 'AVAILABLE', count: pluginList.length },
      evolution: { proposals: proposalList.length, reports: reportList.length },
      decisions: { count: (projection?.decisions ?? []).length },
      modelEgress: modelEgress.summarize(),
      modelUsage: {
        status: modelUsage.status,
        calls: modelUsage.calls,
        cacheReportedCalls: modelUsage.cacheReportedCalls,
        inputTokens: modelUsage.inputTokens,
        cachedInputTokens: modelUsage.cachedInputTokens,
        uncachedInputTokens: modelUsage.uncachedInputTokens,
        cacheHitRate: modelUsage.cacheHitRate,
        cacheCoverage: modelUsage.cacheCoverage,
        historicalCoverage: modelUsage.historicalCoverage
      }
    };
    const scan = scanSupportBundle({ stores });
    return {
      ok: scan.ok,
      privacy: {
        rawPromptIncluded: false,
        modelOutputIncluded: false,
        reasoningIncluded: false,
        credentialsIncluded: false,
        sourceCodeIncluded: false,
        rawTrajectoryIncluded: false,
        commandTextIncluded: false,
        scan: { ok: scan.ok, violations: scan.violations }
      },
      stores,
      exportInvocation: 'support-bundle --output <path>',
      evidenceSource: 'SUPPORT_BUNDLE_AND_DASHBOARD_SHARE_REDACTED_STORES'
    };
  })();
  let memories = memory.list();
  try {
    const threadStore = createThreadStore({ storagePath: threadPath });
    memories = attachMemoryWorkspacePaths(memories, await threadStore.list());
  } catch {
    // Naming the project is display data. A thread-store read failure still returns the skills.
  }
  return {
    ok: true,
    ...(projection ? { projection } : {}),
    ...(projectionError ? { projectionError } : {}),
    ...(deletedRunIds ? { deletedRunIds } : {}),
    supportBundle,
    modelEgress: modelEgress.summarize(),
    modelUsage,
    threads: threadList,
    releaseChannel,
    execution: { ok: true, records: projection ? (projection.executionRecords ?? []) : execution.list() },
    feedback: feedbackList,
    memories,
    dreams: await dream.list(),
    plugins: pluginList,
    pluginVersions,
    pluginGovernanceStatus,
    evolution: {
      proposals: proposalList,
      reports: reportList,
      control: evolutionControl.state()
    }
  };
}
