import { relative, resolve } from 'node:path';
import { recordBuildTestReceipt } from '../decision/build-test-verification.mjs';
import { insideRoot } from '../filesystem-access.mjs';
import { saveProcessOutputLog } from '../run-response-store.mjs';
import { isValidWrittenFileEvidence } from '../task-file-harness.mjs';
import { boundedBuildTestReceipt, boundedToolCommandFields } from './session-environment.mjs';

/**
 * Builds the `agentMiss` and `preflight` callback bundles passed to
 * `runVerifierRecovery`, keeping telemetry emission decoupled from the
 * orchestrator body.
 */
export function createRecoveryTelemetryHooks({
  harnessProgress,
  emitEvent,
  canWriteInStep,
  stepRequiresMutation,
  requiresWorkspaceMutation
}) {
  const agentMiss = canWriteInStep ? {
    zeroWriteReplanEnabled: stepRequiresMutation,
    getWriteCounts: () => {
      const snap = harnessProgress.snapshot();
      return {
        writesApplied: Number(snap.writesApplied ?? 0),
        successfulWrites: Number(snap.successfulWrites ?? 0)
      };
    },
    onReplan: ({ writesApplied, failureCodes, status }) => {
      emitEvent('harness.agent_miss_replan', {
        writesApplied: Number(writesApplied ?? 0),
        failureCodes: Array.isArray(failureCodes) ? failureCodes.slice(0, 16) : [],
        ...(status === 'FAIL' || status === 'STALLED' || status === 'UNCERTAIN' ? { status } : {})
      });
    },
    onZeroWriteJevReplan: ({ writesApplied, failureCodes, status, toolCount }) => {
      emitEvent('harness.zero_write_jev_replan', {
        writesApplied: Number(writesApplied ?? 0),
        failureCodes: Array.isArray(failureCodes) ? failureCodes.slice(0, 16) : [],
        ...(status === 'FAIL' || status === 'UNCERTAIN' ? { status } : {}),
        ...(Number.isFinite(Number(toolCount)) ? { toolCount: Number(toolCount) } : {})
      });
    },
    onPostMissReplan: ({ writesApplied, failureCodes, priorAgentMissReplan }) => {
      emitEvent('harness.post_miss_uncertain_replan', {
        writesApplied: Number(writesApplied ?? 0),
        failureCodes: Array.isArray(failureCodes) ? failureCodes.slice(0, 16) : [],
        status: 'UNCERTAIN',
        priorAgentMissReplan: priorAgentMissReplan === true
      });
    },
    onPostMissTerminalReplan: ({ writesApplied, failureCodes, status, priorPostMissUncertainReplan }) => {
      emitEvent('harness.post_miss_terminal_replan', {
        writesApplied: Number(writesApplied ?? 0),
        failureCodes: Array.isArray(failureCodes) ? failureCodes.slice(0, 16) : [],
        ...(status === 'FAIL' || status === 'STALLED' ? { status } : {}),
        priorPostMissUncertainReplan: priorPostMissUncertainReplan === true
      });
    },
    onPostMissEvidenceDeltaReplan: ({ writesApplied, writesAtPostMiss, failureCodes, priorPostMissUncertainReplan }) => {
      emitEvent('harness.post_miss_evidence_delta_replan', {
        writesApplied: Number(writesApplied ?? 0),
        writesAtPostMiss: Number(writesAtPostMiss ?? 0),
        failureCodes: Array.isArray(failureCodes) ? failureCodes.slice(0, 16) : [],
        status: 'UNCERTAIN',
        priorPostMissUncertainReplan: priorPostMissUncertainReplan === true
      });
    },
    onPostMissUncertainExhaustedReplan: ({ writesApplied, writesAtEvidenceDelta, failureCodes, priorPostMissEvidenceDeltaReplan }) => {
      emitEvent('harness.post_miss_uncertain_exhausted_replan', {
        writesApplied: Number(writesApplied ?? 0),
        writesAtEvidenceDelta: Number(writesAtEvidenceDelta ?? 0),
        failureCodes: Array.isArray(failureCodes) ? failureCodes.slice(0, 16) : [],
        status: 'UNCERTAIN',
        priorPostMissEvidenceDeltaReplan: priorPostMissEvidenceDeltaReplan === true
      });
    }
  } : undefined;

  const preflight = {
    getRequiresWorkspaceMutation: () => stepRequiresMutation && requiresWorkspaceMutation === true,
    getWriteCounts: () => {
      const snap = harnessProgress.snapshot();
      return {
        writesApplied: Number(snap.writesApplied ?? 0),
        successfulWrites: Number(snap.successfulWrites ?? 0),
        toolCount: Number(snap.toolResults ?? 0)
      };
    },
    onIntercept: ({ writesApplied, interceptOrdinal, toolCount }) => {
      emitEvent('harness.preflight_require_write', {
        writesApplied: Number(writesApplied ?? 0),
        interceptOrdinal: Number(interceptOrdinal ?? 0),
        ...(Number.isFinite(Number(toolCount)) ? { toolCount: Number(toolCount) } : {})
      });
    }
  };

  return { agentMiss, preflight };
}

/**
 * Builds the `onToolResult` callback that records build/test receipts,
 * tracks host-verified outside paths, persists written-file facts, and saves
 * bounded process output logs.
 */
export function createToolResultHook({
  runId,
  stepId,
  attempt,
  verificationActions,
  nextBuildTestReceiptId,
  buildTestReceipts,
  observeBuildArtifact,
  monitor,
  getWorkspaceRoot,
  authorizedOutsidePaths,
  trajectory,
  verifyDeliverables,
  logStoragePath
}) {
  return async (evidence) => {
    let processReceipt;
    const action = verificationActions.find((item) => item.id === evidence.id);
    if (action && evidence.processWindow) action.processWindow = evidence.processWindow;
    if (action && ['SUCCEEDED', 'FAILED'].includes(action.state)) action.verifiedResult = evidence;
    if (evidence.buildTest) {
      const receiptId = nextBuildTestReceiptId();
      const receipt = { ...await recordBuildTestReceipt(evidence.buildTest, receiptId, observeBuildArtifact), stepId, stepAttempt: attempt };
      buildTestReceipts.push(receipt);
      processReceipt = receipt;
    }
    if (action?.state === 'SUCCEEDED') {
      const workspaceRoot = getWorkspaceRoot();
      const candidates = [action.path, action.cwd, evidence.writtenFile?.path,
        ...(Array.isArray(action.paths) ? action.paths : [])].filter((v) => typeof v === 'string' && v.trim());
      for (const candidate of candidates) {
        let resolved;
        try { resolved = await monitor.canonicalPath(candidate); }
        catch { try { resolved = await monitor.canonicalPath(candidate, { forWrite: true }); } catch { resolved = undefined; } }
        if (resolved?.absolutePath && !insideRoot(resolve(workspaceRoot), resolved.absolutePath)) {
          authorizedOutsidePaths.add(resolved.absolutePath);
        }
      }
    }
    if (action?.state === 'SUCCEEDED' && evidence.writtenFile) {
      const primaryEvidence = {
        name: evidence.name,
        path: evidence.writtenFile.path,
        contentDigest: evidence.writtenFile.contentDigest,
        outputDigest: evidence.outputDigest
      };
      if (isValidWrittenFileEvidence(primaryEvidence)) {
        action.path = primaryEvidence.path;
        action.contentDigest = primaryEvidence.contentDigest;
        await trajectory.append({
          runId,
          kind: 'TaskFileWritten',
          payload: primaryEvidence,
          sensitivity: 'INTERNAL'
        });
      }
      const validCompanions = [];
      for (const companion of evidence.companionWrittenFiles ?? []) {
        const companionEvidence = {
          name: evidence.name,
          path: companion?.path,
          contentDigest: companion?.contentDigest,
          outputDigest: evidence.outputDigest
        };
        if (isValidWrittenFileEvidence(companionEvidence)) {
          validCompanions.push(companion);
          await trajectory.append({
            runId,
            kind: 'TaskFileWritten',
            payload: companionEvidence,
            sensitivity: 'INTERNAL'
          });
        }
      }
      if (validCompanions.length > 0) {
        action.companionFiles = validCompanions;
      }
    }
    if (action?.state === 'SUCCEEDED' && evidence.processWindow) {
      await verifyDeliverables({
        actions: [action],
        receipts: processReceipt ? [processReceipt] : [],
        answer: evidence.preview,
        onProcessArtifact: (file) => {
          if (processReceipt?.kind !== 'BUILD' || processReceipt.exitCode !== 0 || processReceipt.timedOut || processReceipt.aborted) return;
          const existing = processReceipt.artifacts.find((item) => item.absolutePath && relative(item.absolutePath, file.absolutePath) === '');
          if (existing && (existing.disposition === 'REUSED' || (existing.sha256 && existing.sha256 !== file.sha256))) return;
          if (existing) Object.assign(existing, file);
          else processReceipt.artifacts.push({ ...file, id: `${processReceipt.id}-artifact-${processReceipt.artifacts.length + 1}` });
        }
      });
    }
    if (evidence.processOutputLog && evidence.outputDigest) {
      await saveProcessOutputLog(logStoragePath, runId, evidence.outputDigest, evidence.processOutputLog).catch(() => {});
    }
    if (processReceipt) {
      await trajectory.append({
        runId,
        kind: 'BuildTestProcessObserved',
        payload: { stepId, attempt, callId: evidence.id, receipt: boundedBuildTestReceipt(processReceipt) },
        sensitivity: 'SECURITY_AUDIT'
      });
    }
    return processReceipt;
  };
}

/**
 * Builds the `onEvent` callback that projects `task-runner` stream/tool events
 * into trajectory records and host `runtime_event` emissions.
 */
export function createTaskRunnerEventHook({
  runId,
  stepId,
  attempt,
  verificationActions,
  recordedToolCallRequestIds,
  trajectory,
  emitEvent,
  progressSnapshot,
  appendResponseText,
  discardResponseText,
  appendReasoningText,
  discardReasoningText
}) {
  return async (event) => {
    if (event.kind === 'model.text_delta' && typeof event.text === 'string') appendResponseText(event.text);
    if (event.kind === 'model.reasoning_delta' && typeof event.text === 'string') appendReasoningText(event.text);
    if (event.kind === 'tool.call_requested') {
      if (!(typeof event.id === 'string' && event.id && recordedToolCallRequestIds.has(event.id))) {
        await trajectory.append({
          runId,
          kind: 'ToolCallRequested',
          payload: {
            stepId,
            attempt,
            round: event.round,
            ...(event.id ? { id: event.id } : {}),
            ...(event.name ? { name: event.name } : {}),
            ...(event.argumentsDigest ? { argumentsDigest: event.argumentsDigest } : {}),
            ...boundedToolCommandFields(event)
          },
          sensitivity: 'SECURITY_AUDIT'
        });
        if (typeof event.id === 'string' && event.id) recordedToolCallRequestIds.add(event.id);
      }
    }
    if (event.kind === 'tool.result') {
      let action = verificationActions.find((item) => item.id === event.id);
      if (!action && event.errorCode === 'TOOL_OUTSIDE_EXECUTION_SCOPE') {
        action = { id: event.id, name: event.name };
        verificationActions.push(action);
        await trajectory.append({
          runId,
          kind: 'ToolActionNotExecuted',
          sensitivity: 'SECURITY_AUDIT',
          payload: {
            attempt,
            round: event.round,
            id: event.id,
            name: event.name,
            ok: false,
            invocationAttempted: false,
            gateDecision: 'BLOCK',
            source: 'rule',
            errorCode: event.errorCode,
            message: event.message,
            nextAction: event.nextAction
          }
        });
      }
      if (action) {
        action.state = event.ok === true ? 'SUCCEEDED'
          : (event.effectApplied === true ? 'APPLIED_UNVERIFIED' : 'FAILED');
        if (event.invocationAttempted === false && event.gateDecision) {
          action.invocationAttempted = false;
          action.gateDecision = event.gateDecision;
          if (event.gateReason) action.gateReason = event.gateReason;
        }
        if (event.ok === true && event.outputDigest) action.outputDigest = event.outputDigest;
        if (event.ok !== true && event.errorCode) action.errorCode = event.errorCode;
        if (event.ok !== true && event.message) action.errorMessage = String(event.message).slice(0, 640);
        if (event.effectApplied === true) action.effectApplied = true;
      }
      if (event.effectApplied === true && ['file.write', 'file.patch', 'presentation.build', 'presentation.patch', 'diagram.build', 'diagram.patch', 'drama.build', 'drama.patch'].includes(event.name)) {
        await trajectory.append({
          runId,
          kind: 'TaskWriteEffectUnverified',
          payload: {
            name: event.name,
            ...(typeof event.errorCode === 'string' ? { errorCode: event.errorCode } : {}),
            ...(typeof event.nextAction === 'string' ? { nextAction: event.nextAction } : {})
          },
          sensitivity: 'INTERNAL'
        });
      }
    }
    if (event.kind === 'tool.result' && event.ok === false
      && (event.errorCode === 'TOOL_NOT_ALLOWED_IN_MODE' || event.errorCode === 'TOOL_DUPLICATE_REQUEST')) {
      await trajectory.append({
        runId,
        kind: 'ToolInvocationCompleted',
        payload: {
          stepId,
          attempt,
          round: event.round,
          name: event.name,
          ok: false,
          status: 'FAILED',
          errorCode: event.errorCode,
          ...(event.message ? { message: String(event.message).slice(0, 640) } : {}),
          ...(event.mode ? { mode: String(event.mode).slice(0, 40) } : {}),
          ...(event.nextAction ? { nextAction: String(event.nextAction).slice(0, 120) } : {})
        },
        sensitivity: 'SECURITY_AUDIT'
      });
    }
    const discardsDraft = ['model.stream_retry', 'harness.context_compacted', 'harness.repair_continued'].includes(event.kind);
    if (discardsDraft && typeof event.discardedTextChars === 'number'
      && Number.isFinite(event.discardedTextChars) && event.discardedTextChars > 0) {
      discardResponseText(event.discardedTextChars);
    }
    if (discardsDraft && typeof event.discardedReasoningChars === 'number'
      && Number.isFinite(event.discardedReasoningChars) && event.discardedReasoningChars > 0) {
      discardReasoningText(event.discardedReasoningChars);
    }
    emitEvent(event.kind, {
      stepId,
      attempt,
      round: event.round,
      ...(event.id ? { id: event.id } : {}),
      ...(event.invocationAttempted === false && event.gateDecision
        ? { invocationAttempted: false, gateDecision: event.gateDecision } : {}),
      ...(event.name ? { name: event.name } : {}),
      ...(event.text ? { text: event.text } : {}),
      ...(event.argumentsDigest ? { argumentsDigest: event.argumentsDigest } : {}),
      ...(event.outputDigest ? { outputDigest: event.outputDigest } : {}),
      ...(event.outputChars !== undefined ? { outputChars: event.outputChars } : {}),
      ...(event.inspectionCount !== undefined ? { inspectionCount: event.inspectionCount } : {}),
      ...(event.kind === 'harness.repair_retest' ? { state: event.state, invocationKey: event.invocationKey } : {}),
      ...(['harness.repair_candidate', 'harness.repair_baseline'].includes(event.kind) ? {
        status: event.status,
        assertionLine: event.assertionLine,
        observations: event.observations,
        ...(event.candidateDigest ? { candidateDigest: event.candidateDigest } : {}),
        ...(event.operands ? { operands: event.operands } : {}),
        ...(event.producerInputs ? { producerInputs: event.producerInputs } : {}),
        ...(typeof event.assertionPassed === 'boolean' ? { assertionPassed: event.assertionPassed } : {}),
        ...(event.acceptance && typeof event.acceptance === 'object' ? { acceptance: event.acceptance } : {}),
        ...(event.preservation ? { preservation: event.preservation } : {}),
        ...(event.asyncQueue ? { asyncQueue: event.asyncQueue } : {}),
        ...(event.retest && Number.isSafeInteger(event.retest.attempts)
          && event.retest.attempts >= 2 && event.retest.attempts <= 2
          && ['unverified', 'rejected', 'passed'].includes(event.retest.initialStatus)
          && ['unverified', 'rejected', 'passed'].includes(event.retest.finalStatus)
          && typeof event.retest.resolved === 'boolean'
          ? { retest: { attempts: event.retest.attempts, initialStatus: event.retest.initialStatus,
            finalStatus: event.retest.finalStatus, resolved: event.retest.resolved } } : {}),
        ...(event.repeatCount ? { repeatCount: event.repeatCount } : {})
      } : {}),
      ...(event.candidatePreview ? { candidatePreview: true } : {}),
      ...(event.baselinePreview ? { baselinePreview: true } : {}),
      ...(event.kind === 'harness.user_steering_applied' && Number.isFinite(event.count) ? { count: event.count } : {}),
      ...(event.kind === 'harness.repair_continued' ? {
        repairAttempt: event.repairAttempt,
        discardedTextChars: event.discardedTextChars,
        discardedReasoningChars: event.discardedReasoningChars
      } : {}),
      ...(event.ok !== undefined ? { ok: event.ok } : {}),
      ...(event.timedOut === true ? { timedOut: true } : {}),
      ...(event.aborted === true ? { aborted: true } : {}),
      ...(Number.isInteger(event.timeoutMs) && event.timeoutMs >= 1 ? { timeoutMs: event.timeoutMs } : {}),
      ...(event.errorCode ? { errorCode: event.errorCode } : {}),
      ...(event.outcomeClass ? { outcomeClass: event.outcomeClass } : {}),
      ...(event.message ? { message: String(event.message).slice(0, 640) } : {}),
      ...(event.mode ? { mode: String(event.mode).slice(0, 40) } : {}),
      ...(event.nextAction ? { nextAction: String(event.nextAction).slice(0, 120) } : {}),
      ...(event.effectApplied === true ? { effectApplied: true } : {}),
      ...(event.idempotentReplay === true ? { idempotentReplay: true } : {}),
      ...(typeof event.command === 'string' && event.command ? { command: event.command.slice(0, 500) } : {}),
      ...(Array.isArray(event.args) ? { args: event.args.slice(0, 64).map((part) => String(part).slice(0, 300)) } : {}),
      ...(typeof event.cwd === 'string' && event.cwd ? { cwd: event.cwd.slice(0, 300) } : {}),
      ...(typeof event.failureSummary === 'string' && event.failureSummary ? { failureSummary: event.failureSummary.slice(0, 280) } : {}),
      ...(typeof event.outputTail === 'string' && event.outputTail ? { outputTail: event.outputTail.slice(0, 800) } : {}),
      ...(Number.isInteger(event.exitCode) || event.exitCode === null ? { exitCode: event.exitCode } : {}),
      ...(typeof event.host === 'string' && event.host ? { host: event.host.slice(0, 253) } : {}),
      ...(Number.isInteger(event.port) && event.port >= 1 && event.port <= 65535 ? { port: event.port } : {}),
      ...(typeof event.scheme === 'string' && event.scheme ? { scheme: event.scheme.slice(0, 16) } : {}),
      ...(typeof event.method === 'string' && event.method ? { method: event.method.slice(0, 16) } : {}),
      ...(typeof event.url === 'string' && event.url ? { url: event.url.slice(0, 2048) } : {}),
      ...(typeof event.query === 'string' && event.query ? { query: event.query.slice(0, 240) } : {}),
      ...(typeof event.engine === 'string' && event.engine ? { engine: event.engine.slice(0, 40) } : {}),
      ...(typeof event.browserAction === 'string' && event.browserAction ? { browserAction: event.browserAction.slice(0, 160) } : {}),
      ...(typeof event.path === 'string' && event.path ? { path: event.path.slice(0, event.host ? 2048 : 512) } : {}),
      ...(typeof event.pageTitle === 'string' && event.pageTitle ? { pageTitle: event.pageTitle.slice(0, 180) } : {}),
      ...(Number.isInteger(event.resultCount) && event.resultCount >= 0 ? { resultCount: event.resultCount } : {}),
      ...(Array.isArray(event.webSources) && event.webSources.length > 0 ? {
        webSources: event.webSources
          .filter((item) => item && typeof item.url === 'string' && /^https?:\/\//iu.test(item.url.trim()))
          .slice(0, 6)
          .map((item) => ({
            url: item.url.trim().slice(0, 512),
            title: typeof item.title === 'string' ? item.title.trim().slice(0, 160) : ''
          }))
      } : {}),
      ...(event.kind === 'model.stream_retry' ? {
        ...(event.streamAttempt !== undefined ? { streamAttempt: event.streamAttempt } : {}),
        ...(event.nextStreamAttempt !== undefined ? { nextStreamAttempt: event.nextStreamAttempt } : {}),
        ...(event.maxStreamAttempts !== undefined ? { maxStreamAttempts: event.maxStreamAttempts } : {}),
        ...(event.requestsRemaining !== undefined ? { requestsRemaining: event.requestsRemaining } : {}),
        ...(event.cause ? { cause: String(event.cause).slice(0, 80) } : {}),
        ...(event.delayMs !== undefined ? { delayMs: event.delayMs } : {}),
        ...(event.discardedTextChars !== undefined ? { discardedTextChars: event.discardedTextChars } : {}),
        ...(event.discardedReasoningChars !== undefined ? { discardedReasoningChars: event.discardedReasoningChars } : {}),
        ...(event.discardedToolCalls !== undefined ? { discardedToolCalls: event.discardedToolCalls } : {})
      } : {}),
      ...(event.kind === 'model.vision_switched' || event.kind === 'model.vision_restored' ? {
        ...(event.reason ? { reason: String(event.reason).slice(0, 60) } : {}),
        ...(event.fromModel ? { fromModel: String(event.fromModel).slice(0, 200) } : {}),
        ...(event.fromProvider ? { fromProvider: String(event.fromProvider).slice(0, 80) } : {}),
        ...(event.toModel ? { toModel: String(event.toModel).slice(0, 200) } : {}),
        ...(event.toProvider ? { toProvider: String(event.toProvider).slice(0, 80) } : {}),
        ...(Number.isInteger(event.imageCount) ? { imageCount: event.imageCount } : {}),
        ...(event.error ? { error: String(event.error).slice(0, 200) } : {})
      } : {}),
      ...(event.kind === 'harness.context_compacted' ? {
        ...(event.reason ? { reason: String(event.reason).slice(0, 60) } : {}),
        ...(Number.isFinite(event.beforeChars) ? { beforeChars: event.beforeChars } : {}),
        ...(Number.isFinite(event.afterChars) ? { afterChars: event.afterChars } : {}),
        ...(Number.isFinite(event.savedChars) ? { savedChars: event.savedChars } : {}),
        ...(Number.isFinite(event.evictedRounds) ? { evictedRounds: event.evictedRounds } : {}),
        ...(Number.isFinite(event.totalCompactedRounds) ? { totalCompactedRounds: event.totalCompactedRounds } : {}),
        ...(Number.isFinite(event.keptRounds) ? { keptRounds: event.keptRounds } : {}),
        ...(Number.isFinite(event.discardedTextChars) ? { discardedTextChars: event.discardedTextChars } : {}),
        ...(Number.isFinite(event.discardedReasoningChars) ? { discardedReasoningChars: event.discardedReasoningChars } : {})
      } : {})
    });
    if (event.kind === 'tool.result') {
      emitEvent('harness.progress', progressSnapshot());
    }
  };
}
