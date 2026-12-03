import { dedupePreserveOrder } from '../decision/reason-codes.mjs';
import { normalizeEgressTarget } from '../model-egress-ledger.mjs';
import { sha256Digest } from '../trajectory-store.mjs';

/**
 * Encapsulates run-scoped decision trace recording, durable event evidence
 * extraction, and model egress ledger logging so task-orchestrator does not
 * carry hundreds of lines of closure state.
 */
export function createTaskDecisionRecorder({
  runId,
  decisionTrace,
  trajectory,
  modelEgressLedger,
  getModelRegistry,
  getModelConfig,
  getFinalVerificationDecision,
  logger
}) {
  const decisionIds = [];
  const decisionProducedEvents = new Map();
  const decisionObjectiveId = `objective-${runId}`;
  const decisionSnapshotIds = {
    feature: `features-${runId}`,
    constraint: `constraints-${runId}`,
    binding: `binding-${runId}`
  };

  const linkDecisionEvent = (decision, event) => {
    if (!decision?.decisionId || typeof event?.eventId !== 'string' || !event.eventId) return;
    const prior = decisionProducedEvents.get(decision.decisionId) ?? [];
    decisionProducedEvents.set(decision.decisionId, [...new Set([...prior, event.eventId])]);
  };

  const listDurableRunEvents = async () => {
    if (typeof trajectory.list !== 'function') return [];
    const events = await trajectory.list(runId);
    return Array.isArray(events)
      ? events.slice().sort((left, right) => (left.sequence ?? 0) - (right.sequence ?? 0))
      : [];
  };

  const evidenceFromEvent = (event, { evidenceType, stance = 'SUPPORTS', scopeRef } = {}) => {
    if (!event?.eventId || typeof evidenceType !== 'string' || !evidenceType.trim()) return undefined;
    const artifactDigest = [event.payload?.outputDigest, event.payload?.promptDigest, event.payloadDigest]
      .find((value) => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value));
    return {
      evidenceId: `evidence-${evidenceType.replace(/[^A-Za-z0-9_.:-]/gu, '-').slice(0, 60)}-${event.eventId}`,
      eventId: event.eventId,
      evidenceType: evidenceType.slice(0, 120),
      stance,
      freshnessAtMs: Number.isInteger(event.atMs) && event.atMs >= 0 ? event.atMs : Date.now(),
      ...(artifactDigest ? { artifactDigest } : {}),
      ...(scopeRef ? { scopeRef } : {})
    };
  };

  const collectDecisionEvidence = async ({ kinds = [], limit = 8, evidenceTypeFor = (event) => event.kind } = {}) => {
    const wanted = new Set(kinds);
    const events = await listDurableRunEvents();
    return events
      .filter((event) => wanted.size === 0 || wanted.has(event.kind))
      .slice(-Math.max(1, limit))
      .map((event) => evidenceFromEvent(event, { evidenceType: evidenceTypeFor(event) }))
      .filter(Boolean);
  };

  const modelEgressTargetFor = (modelId) => {
    const modelRegistry = getModelRegistry?.();
    const modelConfig = getModelConfig?.();
    const record = modelRegistry?.get?.(modelId);
    const url = record?.endpoint ?? record?.baseURL ?? modelConfig?.endpoint ?? modelConfig?.baseURL;
    if (!url) return undefined;
    try {
      return normalizeEgressTarget(url);
    } catch {
      return undefined;
    }
  };

  const recordModelEgress = async (entries = []) => {
    const usable = entries.filter(Boolean);
    if (!usable.length) return [];
    try {
      return await Promise.resolve(modelEgressLedger.hasDurableSink
        ? modelEgressLedger.recordDurably(usable)
        : modelEgressLedger.record(usable));
    } catch (error) {
      logger?.error?.(`model egress record failed | error=${error?.code ?? error?.message ?? error}`);
      return [];
    }
  };

  const setDecisionSnapshot = (key, value) => {
    decisionSnapshotIds[key] = `snapshot-${sha256Digest(JSON.stringify(value)).slice('sha256:'.length)}`;
  };

  const recordDecision = async ({
    stepId, role, roleContextId, decisionType, summary, actionKind,
    parentDecisionIds = [], outputRefs = [], operationId,
    evidenceRefs = [], options, selectedOptionId, assumptions = [],
    selectionCriteria = ['deterministic-rule'], reasonCodes = ['RUNTIME_PIPELINE'],
    uncertaintyCodes = [], expectedOutcome, sensitivity = 'INTERNAL', claimedConfidence
  }) => {
    const fallbackOptionId = `${stepId}-selected`;
    const resolvedOptions = Array.isArray(options) && options.length > 0
      ? options
      : [{
          optionId: fallbackOptionId,
          actionKind,
          summary,
          requiredCapabilityIds: [],
          evidenceRefs: [],
          riskCodes: [],
          rejectionReasonCodes: []
        }];
    const resolvedSelectedOptionId = selectedOptionId ?? resolvedOptions[0].optionId;
    const decision = await decisionTrace.propose({
      runId,
      stepId,
      parentDecisionIds,
      agentInstanceId: `${runId}-${role}`,
      role,
      roleContextId,
      bindingSnapshotId: decisionSnapshotIds.binding,
      ...(operationId ? { operationId } : {}),
      decisionType,
      objectiveRef: decisionObjectiveId,
      constraintSnapshotId: decisionSnapshotIds.constraint,
      featureSnapshotId: decisionSnapshotIds.feature,
      evidenceRefs,
      assumptions,
      options: resolvedOptions,
      selectedOptionId: resolvedSelectedOptionId,
      decisionSummary: summary,
      selectionCriteria,
      reasonCodes: dedupePreserveOrder(reasonCodes),
      uncertaintyCodes: dedupePreserveOrder(uncertaintyCodes),
      expectedOutcome: expectedOutcome ?? {
        successCriteriaRefs: [`criterion-${stepId}`],
        predictedOutcomeCode: 'PIPELINE_STEP_ACCEPTED',
        predictedProgress: 0.1,
        predictedRiskCodes: []
      },
      outputRefs,
      sensitivity,
      ...(claimedConfidence === undefined ? {} : { claimedConfidence })
    });
    await decisionTrace.commit(decision.decisionId);
    decisionIds.push(decision.decisionId);
    return decision;
  };

  const recordDecisionLayer = async ({ step, attempt, decisionResult, evidenceRefs = [], parentDecisionIds = [] } = {}) => {
    if (!decisionResult || typeof decisionResult !== 'object') return [];
    const finalVerificationDecision = getFinalVerificationDecision?.();
    const decisionParentIds = [...new Set([
      ...parentDecisionIds,
      ...(finalVerificationDecision?.decisionId ? [finalVerificationDecision.decisionId] : [])
    ])].slice(-8);
    const entries = [
      ['FAILURE_ROUTER', decisionResult.failure],
      ['ASSESS_EVIDENCE', decisionResult.evidence],
      ['TEST_SELECTOR', decisionResult.test],
      ['STOP_OR_CONTINUE', decisionResult.stop],
      ['ESCALATE_OR_REQUEST_USER', decisionResult.escalation]
    ];
    const evidenceIds = evidenceRefs.map((ref) => typeof ref === 'string' ? ref : ref?.evidenceId).filter(Boolean);
    const recorded = [];
    for (const [type, item] of entries) {
      if (!item?.decision) continue;
      const scores = item.scores && typeof item.scores === 'object' ? item.scores : { [item.decision]: item.confidence };
      const selectedKey = String(item.decision).replace(/[^A-Za-z0-9_.:-]/gu, '_').slice(0, 120);
      const scoredEntries = Object.entries(scores);
      const selectedEntry = scoredEntries.find(([key]) => String(key).replace(/[^A-Za-z0-9_.:-]/gu, '_').slice(0, 120) === selectedKey)
        ?? [item.decision, item.confidence];
      const optionEntries = [
        ...scoredEntries
          .filter(([key]) => String(key).replace(/[^A-Za-z0-9_.:-]/gu, '_').slice(0, 120) !== selectedKey)
          .slice(0, 7),
        selectedEntry
      ];
      const optionIds = optionEntries.map(([key]) => String(key).replace(/[^A-Za-z0-9_.:-]/gu, '_').slice(0, 120));
      const options = [...optionEntries.map(([key, score], index) => ({
        optionId: optionIds[index] || `option-${index + 1}`,
        actionKind: String(key).replace(/[^A-Za-z0-9_.:-]/gu, '_').slice(0, 120) || `OPTION_${index + 1}`,
        summary: `Decision candidate ${String(key).slice(0, 180)}`,
        requiredCapabilityIds: [],
        evidenceRefs: evidenceIds,
        riskCodes: [],
        rejectionReasonCodes: String(key).toUpperCase() === String(item.decision).toUpperCase() ? [] : ['LOWER_DECISION_SCORE'],
        expectedQuality: Number.isFinite(Number(score)) ? Math.max(0, Math.min(1, Number(score))) : undefined
      })), {
        optionId: selectedKey,
        actionKind: selectedKey,
        summary: `Selected decision ${String(item.decision).slice(0, 180)}`,
        requiredCapabilityIds: [],
        evidenceRefs: evidenceIds,
        riskCodes: [],
        rejectionReasonCodes: []
      }];
      const dedupedOptions = [];
      const seenOptionIds = new Set();
      for (const option of options) {
        if (seenOptionIds.has(option.optionId)) continue;
        seenOptionIds.add(option.optionId);
        dedupedOptions.push(option);
      }
      const decision = await recordDecision({
        stepId: `${step.stepId}-decision-${attempt}-${type.toLowerCase()}`,
        role: 'decision-engine',
        roleContextId: `${runId}-decision-engine`,
        decisionType: `DECISION_${type}`,
        actionKind: selectedKey,
        parentDecisionIds: decisionParentIds,
        summary: `${type} selected ${item.decision}`,
        outputRefs: [`decision-layer-${step.stepId}-${attempt}-${type.toLowerCase()}`],
        evidenceRefs,
        options: dedupedOptions,
        selectedOptionId: selectedKey,
        reasonCodes: [item.source === 'jev' ? 'JEV_DECISION' : 'DETERMINISTIC_RULE', ...(item.reasonCode ? [item.reasonCode] : [])],
        uncertaintyCodes: [
          ...(item.fallbackUsed ? ['DECISION_FALLBACK_USED'] : []),
          ...(item.confidence < 0.7 ? ['DECISION_LOW_CONFIDENCE'] : [])
        ],
        selectionCriteria: ['finite-choice-decision-layer'],
        claimedConfidence: item.confidence,
        expectedOutcome: {
          successCriteriaRefs: [`criterion-${step.stepId}-decision-${attempt}-${type.toLowerCase()}`],
          predictedOutcomeCode: selectedKey,
          predictedProgress: 0,
          predictedRiskCodes: item.fallbackUsed ? ['DECISION_FALLBACK_USED'] : []
        }
      });
      recorded.push(decision);
    }
    return recorded;
  };

  return {
    decisionIds,
    decisionProducedEvents,
    linkDecisionEvent,
    listDurableRunEvents,
    evidenceFromEvent,
    collectDecisionEvidence,
    modelEgressTargetFor,
    recordModelEgress,
    setDecisionSnapshot,
    recordDecision,
    recordDecisionLayer
  };
}
