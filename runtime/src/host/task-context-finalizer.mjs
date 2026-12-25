import { resolveReleaseChannel } from '../release-channel.mjs';
import { scenarioPlatform } from '../platform/platform-identity.mjs';
import { sha256Digest } from '../trajectory-store.mjs';
import { appliedMemoryIds, extractRunReusableExperience, selectRunLessons } from '../experience-extractor.mjs';
import { memoryLessonKey, memoryWorkspaceKey } from '../memory-workspace.mjs';

/**
 * Encapsulates post-run outcome attribution, objective feedback recording,
 * evolution monitoring, and memory/context finalization.
 */
export function createTaskContextFinalizer({
  runId,
  getWorkspaceRoot,
  getThread,
  getPrompt,
  getCurrentTaskClass,
  getCurrentModelIdentity,
  getFinalVerificationEventId,
  getEvolutionEvaluator,
  setEvolutionEvaluationError,
  evolutionMonitoring,
  feedbackRegistry,
  contextPort,
  memoryJournal,
  locateMemories,
  trajectory,
  decisionTrace,
  recordDecision,
  collectDecisionEvidence,
  contextRecall,
  recalledMemoryIds,
  getContextRecallError,
  getHistoryContext,
  emitEvent
}) {
  let contextFinalization;
  let contextFinalizationStarted = false;

  const recordTaskOutcome = async (details) => {
    const evolutionEvaluator = getEvolutionEvaluator();
    if (!evolutionEvaluator) return undefined;
    const outcome = await evolutionEvaluator.recordOutcome(details);
    // Commit samples before a monitoring report can cause a durable rollback.
    await evolutionEvaluator.flush();
    for (const proposalId of outcome.deploymentProposalIds ?? []) {
      try {
        const monitored = await evolutionEvaluator.monitor({ proposalId });
        await evolutionEvaluator.flush();
        const summary = {
          proposalId,
          status: monitored.status,
          reportId: monitored.report.reportId,
          sampleCount: monitored.outcomes.sampleCount,
          reasonCodes: monitored.report.decision.reasonCodes
        };
        evolutionMonitoring.push(summary);
        emitEvent('evolution.monitored', summary);
      } catch (error) {
        setEvolutionEvaluationError(String(error instanceof Error ? error.message : error).slice(0, 120));
        emitEvent('evolution.monitor_failed', { proposalId, errorCode: 'EVOLUTION_MONITOR_FAILED' });
      }
    }
    return outcome;
  };

  const recordObjectiveFeedback = async ({ status, event, verification } = {}) => {
    if (!event?.eventId) return undefined;
    const currentModelIdentity = getCurrentModelIdentity();
    const taskLevel = !currentModelIdentity;
    const identity = taskLevel
      ? { provider: 'task', protocol: 'task-level', model: 'task-level', modelVersion: 'unknown', role: 'task', pluginVersion: 'unknown', modelRegistryDigest: 'sha256:' + '0'.repeat(64) }
      : { ...currentModelIdentity, modelVersion: 'unknown', role: 'executor', pluginVersion: 'unknown', modelRegistryDigest: 'sha256:' + '0'.repeat(64) };
    const dimensions = {
      objectiveSuccess: status === 'SUCCEEDED',
      ...(verification?.status ? { verifierPass: verification.status === 'PASS' } : {}),
      ...(Number.isFinite(Number(verification?.quality)) ? { quality: Math.max(0, Math.min(1, Number(verification.quality))) } : {}),
      safetyIncident: verification?.safety === 'FAIL'
    };
    const outcomeId = `task-outcome-${runId}`;
    const thread = getThread();
    const finalVerificationEventId = getFinalVerificationEventId();
    return feedbackRegistry.submit({
      runId,
      taskId: runId,
      threadId: thread.id,
      outcomeId,
      modelIdentity: identity,
      scenario: {
        taskClass: getCurrentTaskClass() ?? 'unknown',
        riskClass: 'unknown',
        operationClass: 'unknown',
        requiredCapabilities: [],
        workspaceCapabilityClass: 'CONTROLLED',
        platform: scenarioPlatform(),
        policyClass: resolveReleaseChannel()
      },
      sourceType: 'SYSTEM',
      outcomeStatus: status,
      dimensions,
      evidenceRefs: [event.eventId, ...(finalVerificationEventId ? [finalVerificationEventId] : [])],
      reasonCodes: [taskLevel ? 'TASK_LEVEL_ATTRIBUTION' : 'OBJECTIVE_OUTCOME'],
      independenceGroup: `${runId}/${event.eventId}`
    }, { commandId: `objective-feedback:${event.eventId}` });
  };

  const finalizeContext = async ({ status, event, result, verification, skipOutcomeMemoryProposal = false } = {}) => {
    if (contextFinalizationStarted) return contextFinalization;
    contextFinalizationStarted = true;
    const thread = getThread();
    const workspaceRoot = getWorkspaceRoot();
    const currentTaskClass = getCurrentTaskClass();
    const finalVerificationEventId = getFinalVerificationEventId();
    const contextRecallError = getContextRecallError();
    const failures = [];
    let used = [];
    let recordedMemories = [];
    let committed = { memoryIds: [], count: 0 };
    try {
      const memoryIds = appliedMemoryIds(contextRecall.items, getHistoryContext(), result?.actions);
      const response = await contextPort.used({ runId, memoryIds });
      used = Array.isArray(response?.used) ? response.used : [];
    } catch (error) {
      failures.push({ operation: 'used', errorCode: String(error instanceof Error ? error.message : error).slice(0, 120) });
    }

    const lessonsForFinishedRun = async (verified) => {
      let runEvents = [];
      try {
        const listed = typeof trajectory.list === 'function' ? await trajectory.list(runId) : [];
        runEvents = Array.isArray(listed) ? listed : [];
      } catch {
        runEvents = [];
      }
      if (!runEvents.some((item) => item.eventId === event.eventId)) runEvents = [...runEvents, event];
      const existingMemories = await locateMemories(memoryJournal.list());
      const existingKeys = new Set(
        existingMemories
          .filter((item) => item && ['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(item.status) && typeof item.key === 'string')
          .map(memoryLessonKey)
      );
      return selectRunLessons(extractRunReusableExperience({
        runId,
        taskClass: currentTaskClass,
        threadTitle: thread?.title,
        threadCwd: thread?.cwd || workspaceRoot,
        userPrompt: typeof getPrompt === 'function' ? (getPrompt() ?? '') : '',
        actions: result?.actions,
        events: runEvents,
        verificationChecks: verification?.checks,
        terminalEventId: event.eventId
      }), { existingKeys, existingMemories, verified, maxPerRun: verified ? 3 : 2 });
    };

    const verified = status === 'SUCCEEDED' && verification?.status === 'PASS';
    let lessons = [];
    if (event?.eventId && (verified || status === 'FAILED')) {
      try {
        lessons = await lessonsForFinishedRun(verified);
      } catch (error) {
        failures.push({ operation: 'extract', errorCode: String(error instanceof Error ? error.message : error).slice(0, 120) });
      }
    }
    const hasLessons = lessons.length > 0;

    if (event?.eventId) {
      try {
        const consolidationEvidence = await collectDecisionEvidence({ limit: 4 });
        const proposalJustified = skipOutcomeMemoryProposal ? hasLessons : (verified || hasLessons);
        const recalledMemories = Array.isArray(contextRecall.items) ? contextRecall.items : [];
        const consolidationMemories = (await locateMemories(memoryJournal.list()))
          .filter((item) => String(item.scope).toLowerCase() === 'workspace'
            && String(item.kind).toUpperCase() === 'TASK_OUTCOME'
            && ['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(String(item.status).toUpperCase())
            && memoryWorkspaceKey(item.workspacePath) === memoryWorkspaceKey(thread.cwd || workspaceRoot));
        const proposedSourceDigest = sha256Digest(JSON.stringify([event.eventId]));
        const conflictMemories = [...new Map([...recalledMemories, ...consolidationMemories]
          .filter((item) => String(item.scope).toLowerCase() === 'workspace'
            && String(item.kind).toUpperCase() === 'TASK_OUTCOME')
          .map((item) => [item.memoryId, item])).values()];
        const supersessionCandidates = conflictMemories.filter((item) => item.sourceDigest !== proposedSourceDigest);
        const consolidationDecision = await recordDecision({
          stepId: 'memory-consolidation',
          role: 'MemoryConsolidator',
          roleContextId: `memory-consolidator-${runId}`,
          decisionType: 'CONSOLIDATE_MEMORY',
          summary: proposalJustified
            ? 'Propose a durable memory from the recorded outcome evidence.'
            : 'No new reusable lesson was found for this outcome.',
          actionKind: 'MEMORY_PROPOSAL',
          evidenceRefs: consolidationEvidence,
          options: [
            {
              optionId: 'memory-proposal-create',
              actionKind: 'MEMORY_PROPOSAL',
              summary: 'Create a memory proposal from source events.',
              requiredCapabilityIds: [],
              evidenceRefs: consolidationEvidence.map((ref) => ref.evidenceId).slice(0, 8),
              riskCodes: [],
              rejectionReasonCodes: proposalJustified ? [] : ['OUTCOME_NOT_VERIFIED_SUCCESS']
            },
            {
              optionId: 'memory-proposal-skip',
              actionKind: 'MEMORY_PROPOSAL',
              summary: 'Skip the memory proposal when no new lesson is supported.',
              requiredCapabilityIds: [],
              evidenceRefs: consolidationEvidence.map((ref) => ref.evidenceId).slice(0, 8),
              riskCodes: ['UNVERIFIED_OUTCOME'],
              rejectionReasonCodes: proposalJustified ? ['SOURCE_BACKED_PROPOSAL'] : []
            },
            ...(conflictMemories.length ? [{
              optionId: 'memory-proposal-supersede',
              actionKind: 'MEMORY_PROPOSAL',
              summary: `Supersede or merge ${conflictMemories.length} existing TASK_OUTCOME memory record(s).`,
              requiredCapabilityIds: [],
              evidenceRefs: consolidationEvidence.map((ref) => ref.evidenceId).slice(0, 8),
              riskCodes: ['MEMORY_CONFLICT'],
              rejectionReasonCodes: ['REVIEW_GATED_PROPOSAL_REQUIRED']
            }] : [])
          ],
          selectedOptionId: proposalJustified ? 'memory-proposal-create' : 'memory-proposal-skip',
          reasonCodes: proposalJustified
            ? [verified ? 'VERIFIED_OUTCOME' : 'OBSERVED_FAILURE', 'REVIEW_GATED_PROPOSAL']
            : ['OUTCOME_NOT_VERIFIED_SUCCESS'],
          uncertaintyCodes: [
            ...(conflictMemories.length ? ['MEMORY_POTENTIAL_CONFLICT'] : []),
            ...(supersessionCandidates.length ? ['MEMORY_SUPERSESSION_CANDIDATE'] : [])
          ],
          operationId: `memory-consolidation-${runId}`
        });
        if (status === 'SUCCEEDED' && decisionTrace.listOutcomes(consolidationDecision.decisionId).length === 0) {
          await decisionTrace.linkOutcome(consolidationDecision.decisionId, {
            status: 'SUCCEEDED',
            sourceType: 'coordinator',
            sourceId: `coordinator-${runId}`,
            executionEventIds: [event.eventId],
            verifierReportIds: finalVerificationEventId ? [finalVerificationEventId] : [],
            observedEffects: [],
            safetyOutcomeCodes: proposalJustified ? ['NO_EXTERNAL_EFFECT'] : ['TASK_FAILED']
          });
        }
      } catch (error) {
        failures.push({ operation: 'decision', errorCode: String(error instanceof Error ? error.message : error).slice(0, 120) });
      }
    }

    const recordOneLesson = async (lessonItem, baseConfidence) => {
      const response = await contextPort.record({
        runId,
        statement: lessonItem.statement,
        sourceEventIds: lessonItem.sourceEventIds?.length ? lessonItem.sourceEventIds : [event.eventId],
        scope: lessonItem.scope ?? 'workspace',
        ...(lessonItem.workspacePath ? { workspacePath: lessonItem.workspacePath } : {}),
        kind: lessonItem.kind ?? 'PROJECT',
        ...(lessonItem.key ? { key: lessonItem.key } : {}),
        ...(lessonItem.supersedesMemoryId ? { supersedesMemoryId: lessonItem.supersedesMemoryId } : {}),
        ...(lessonItem.version !== undefined ? { version: lessonItem.version } : {}),
        confidence: baseConfidence !== undefined ? Math.max(baseConfidence, lessonItem.confidence ?? baseConfidence) : lessonItem.confidence
      });
      if (lessonItem.supersedesMemoryId && response?.memory?.memoryId) {
        const prior = memoryJournal.get?.(lessonItem.supersedesMemoryId);
        if (prior && ['PROPOSED', 'VERIFIED', 'ACTIVE'].includes(prior.status)) {
          if (memoryJournal.hasDurableSink && typeof memoryJournal.retractDurably === 'function') {
            await memoryJournal.retractDurably(prior.memoryId, 'SUPERSEDED_BY_NEWER_LESSON').catch(() => {});
          } else {
            memoryJournal.retract?.(prior.memoryId, 'SUPERSEDED_BY_NEWER_LESSON');
          }
        }
      }
      return response?.memory;
    };

    if (status === 'SUCCEEDED' && verification?.status === 'PASS' && event?.eventId && (!skipOutcomeMemoryProposal || hasLessons)) {
      try {
        const taskClass = String(currentTaskClass ?? 'unknown').replace(/[\u0000-\u001f\u007f\r\n]+/gu, ' ').trim().slice(0, 80) || 'unknown';
        const outputDigest = sha256Digest(result?.text ?? '');
        const confidence = Number.isFinite(Number(verification.quality))
          ? Math.max(0, Math.min(1, Number(verification.quality)))
          : 0.5;
        if (hasLessons) {
          for (const lessonItem of lessons) {
            const saved = await recordOneLesson(lessonItem, confidence);
            if (saved) recordedMemories.push(saved);
          }
        } else {
          const response = await contextPort.record({
            runId,
            statement: `Verified task outcome: class=${taskClass}; verifier=PASS; outputDigest=${outputDigest}`,
            sourceEventIds: [event.eventId],
            scope: 'workspace',
            kind: 'TASK_OUTCOME',
            workspacePath: thread.cwd || workspaceRoot,
            confidence
          });
          if (response?.memory) recordedMemories.push(response.memory);
        }
      } catch (error) {
        failures.push({ operation: 'record', errorCode: String(error instanceof Error ? error.message : error).slice(0, 120) });
      }
    } else if (hasLessons) {
      try {
        for (const lessonItem of lessons) {
          const saved = await recordOneLesson(lessonItem);
          if (saved) recordedMemories.push(saved);
        }
      } catch (error) {
        failures.push({ operation: 'record', errorCode: String(error instanceof Error ? error.message : error).slice(0, 120) });
      }
    }

    const commitIds = [...new Set([
      ...recalledMemoryIds,
      ...recordedMemories.map((item) => item?.memoryId).filter(Boolean)
    ])];
    try {
      const response = await contextPort.commit({ runId, memoryIds: commitIds });
      committed = {
        memoryIds: Array.isArray(response?.memoryIds) ? response.memoryIds : [],
        count: Number.isInteger(response?.count) ? response.count : 0
      };
    } catch (error) {
      failures.push({ operation: 'commit', errorCode: String(error instanceof Error ? error.message : error).slice(0, 120) });
    }
    contextFinalization = {
      provider: contextRecall.provider ?? 'memory-journal',
      status: failures.length || contextRecallError ? 'DEGRADED' : 'COMMITTED',
      recalledCount: recalledMemoryIds.length,
      usedCount: used.length,
      recordedCount: recordedMemories.length,
      committedCount: committed.count,
      ...(contextRecallError ? { recallError: String(contextRecallError).slice(0, 120) } : {}),
      ...(failures.length ? { failures } : {})
    };
    return contextFinalization;
  };

  return {
    recordTaskOutcome,
    recordObjectiveFeedback,
    finalizeContext,
    getContextFinalization: () => contextFinalization
  };
}
