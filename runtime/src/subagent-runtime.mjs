import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { ACTIONS, CAPABILITIES, MAX_BOUNDED_OUTPUT, RuntimeSafetyMonitor, parseCommand } from './runtime-safety-monitor.mjs';
import { createPlatformExecutor } from './platform/executor.mjs';
import { executorDescriptor } from './platform/platform-identity.mjs';
import { createGitObserver } from './git-observer.mjs';
import { createExecutionScopeSnapshot, compareGitObservations } from './execution-scope-snapshot.mjs';
import { createExplicitLeaseProvider, registerExecutorTools } from './controlled-tools.mjs';
import { createToolRegistry, registerReadonlyWorkspaceTools } from './tool-registry.mjs';
import { registerOcrTools } from './ocr-tools.mjs';
import { ReadonlyWorkspace } from './plugins/workspace-readonly.mjs';
import { cordisPlugin } from './plugins/cordis-plugin.mjs';
import { resolveModelMaxConcurrency } from './model-concurrency-gate.mjs';
import { resolveModelReasoningEffort } from './model-config.mjs';
import { MODEL_USAGE_WRAPPED, withModelUsage } from './model-usage.mjs';
import { cacheDigest } from './prompt-cache.mjs';
import { DEFAULT_RELEASE_CHANNEL } from './release-channel.mjs';
import { EXECUTION_PROFILE_READONLY } from './decision/bounded-judgments.mjs';
import { renderTaskContext } from './task-context.mjs';
import { resolveAllowedCommandPathScope } from './host/deterministic-gate.mjs';
import { executionDigest } from './execution-state-store.mjs';
import { sha256Digest } from './trajectory-store.mjs';
import {
  allocateSubagentWorktree,
  detectSubagentFileOverlaps,
  discardSubagentWorktree,
  finalizeSubagentWorktree,
  inspectSubagentWorktree,
  integrateSubagentWorktree,
  sanitizeWorktreeSegment
} from './subagent-worktree.mjs';

const REASONING_GOAL_RE = /(?:架构评审|深度分析|安全审计|根因|安全规划|权衡|方案设计|architecture|security\s+audit|root\s+cause|trade-?off|design\s+review|refactor)/iu;

export function inferDefaultSubagentModelTier({ mode = 'readonly', goal = '' } = {}) {
  if (REASONING_GOAL_RE.test(String(goal ?? ''))) return 'reasoning';
  return mode === 'readonly' ? 'fast' : 'default';
}

const DEFAULT_READONLY_TIMEOUT_MS = 180_000;
const DEFAULT_WRITE_TIMEOUT_MS = 600_000;
const MAX_SUBAGENT_TIMEOUT_MS = 600_000;
const MAX_TASKS_PER_BATCH = 6;
const MAX_CONCURRENCY_CAP = 4;
const DEFAULT_CONCURRENCY = 3;
const INLINE_SUMMARY_MAX_CHARS = 2600;
const SPILL_READ_MAX_CHARS = 32_000;
const FORK_FACTS_MAX_CHARS = 4000;

const FORBIDDEN_SUBAGENT_GIT_SUBCOMMANDS = new Set([
  'push', 'remote', 'worktree', 'submodule', 'gc', 'prune', 'filter-branch', 'filter-repo', 'config'
]);

const SUBAGENT_TOOL_PREFIX = 'subagent.';
const COUNCIL_TOOL_PREFIX = 'council.';

/**
 * Deterministic hard-deny guard for actions inside a subagent.
 * Even when the parent runs in FULL_ACCESS, subagents may never spawn recursive
 * subagents or councils, push to remotes, alter git remotes/worktrees/config, or
 * escape their assigned worktree.
 */
export function evaluateSubagentCommandGuard({ toolName, capability, request } = {}) {
  if (typeof toolName === 'string' && (toolName.startsWith(SUBAGENT_TOOL_PREFIX) || toolName.startsWith(COUNCIL_TOOL_PREFIX) || toolName === 'diagnostics.diagnose_task')) {
    return {
      allow: false,
      errorCode: 'SUBAGENT_RECURSION_FORBIDDEN',
      message: 'Subagents cannot spawn nested subagents, diagnosis subagents, or nested councils (depth limit is 1).'
    };
  }
  if (capability === CAPABILITIES.SHELL || capability === CAPABILITIES.TEST || toolName === 'shell.execute' || toolName === 'test.execute') {
    let parsed;
    try {
      parsed = parseCommand(request);
    } catch {
      parsed = undefined;
    }
    const base = String(parsed?.commandName ?? '').toLowerCase();
    const args = Array.isArray(parsed?.args) ? parsed.args.map((item) => String(item ?? '')) : [];
    if (base === 'git' || base === 'git.exe') {
      let idx = 0;
      while (idx < args.length) {
        const tok = args[idx];
        const lower = tok.toLowerCase();
        if (!tok.startsWith('-') || tok === '-') break;
        if (tok === '--') { idx += 1; break; }
        if (tok === '-C' || (tok.startsWith('-C') && tok.length > 2)
          || lower === '-c' || (lower.startsWith('-c') && lower.length > 2)
          || lower.startsWith('--config-env')
          || lower.startsWith('--git-dir') || lower.startsWith('--work-tree') || lower.startsWith('--exec-path')) {
          return {
            allow: false,
            errorCode: 'SUBAGENT_ACTION_FORBIDDEN',
            message: 'Subagents may only run git inside their assigned worktree (global -C/-c/--config-env/--git-dir/--work-tree flags are forbidden).'
          };
        }
        idx += 1;
      }
      const subcmd = idx < args.length ? args[idx].toLowerCase() : '';
      if (FORBIDDEN_SUBAGENT_GIT_SUBCOMMANDS.has(subcmd)) {
        return {
          allow: false,
          errorCode: 'SUBAGENT_ACTION_FORBIDDEN',
          message: `git ${subcmd} is forbidden inside a subagent; report results to the parent agent instead.`
        };
      }
      if (subcmd === 'clean' && args.slice(idx + 1).some((arg) => /^-[a-z]*[fxd]/iu.test(arg) || arg === '--force')) {
        return {
          allow: false,
          errorCode: 'SUBAGENT_ACTION_FORBIDDEN',
          message: 'Destructive git clean is forbidden inside a subagent.'
        };
      }
    }
  }
  return { allow: true };
}

/**
 * Simple async semaphore shared across subagent turns so non-blocking launches
 * (`waitMode: 'any' | 'none'`) still honor concurrency caps.
 */
const createAsyncSemaphore = (limit) => {
  let max = Math.max(1, limit);
  let active = 0;
  const waiters = [];
  const next = () => {
    while (active < max && waiters.length > 0) {
      const waiter = waiters.shift();
      if (waiter.cancelled) continue;
      active += 1;
      waiter.resolve();
    }
  };
  return {
    setLimit(newLimit) {
      max = Math.max(1, newLimit);
      next();
    },
    async acquire(signal) {
      if (signal?.aborted) throw signal.reason ?? new Error('SUBAGENT_ABORTED');
      if (active < max) {
        active += 1;
        return () => {
          active = Math.max(0, active - 1);
          next();
        };
      }
      await new Promise((resolvePromise, rejectPromise) => {
        const waiter = { resolve: resolvePromise, cancelled: false };
        const onAbort = () => {
          waiter.cancelled = true;
          rejectPromise(signal.reason ?? new Error('SUBAGENT_ABORTED'));
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        const wrappedResolve = () => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolvePromise();
        };
        waiter.resolve = wrappedResolve;
        waiters.push(waiter);
      });
      return () => {
        active = Math.max(0, active - 1);
        next();
      };
    }
  };
};

const createLinkedSignal = (parentSignal, sessionController, timeoutMs) => {
  const controller = new AbortController();
  let timedOut = false;
  let manuallyInterrupted = false;
  const onParentAbort = () => controller.abort(parentSignal?.reason ?? new Error('PARENT_ABORTED'));
  const onSessionAbort = () => {
    manuallyInterrupted = true;
    controller.abort(sessionController?.signal?.reason ?? new Error('SUBAGENT_INTERRUPTED'));
  };
  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort();
    else parentSignal.addEventListener('abort', onParentAbort, { once: true });
  }
  if (sessionController?.signal) {
    if (sessionController.signal.aborted) onSessionAbort();
    else sessionController.signal.addEventListener('abort', onSessionAbort, { once: true });
  }
  const timer = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? setTimeout(() => {
        timedOut = true;
        controller.abort(new Error('SUBAGENT_TIMEOUT'));
      }, timeoutMs)
    : undefined;
  timer?.unref?.();
  return {
    signal: controller.signal,
    controller,
    isTimedOut: () => timedOut,
    isManuallyInterrupted: () => manuallyInterrupted,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
      if (sessionController?.signal) sessionController.signal.removeEventListener('abort', onSessionAbort);
    }
  };
};

const buildSubagentPrompt = ({ task, mode, worktree }) => {
  const focusBlock = Array.isArray(task.focusPaths) && task.focusPaths.length > 0
    ? `Suggested focus paths:\n${task.focusPaths.map((p) => `- ${p}`).join('\n')}`
    : '';
  const modeGuidance = mode === 'workspace_write'
    ? [
        `You are an isolated WRITE subagent ("${task.name || task.id}") running in dedicated git worktree branch "${worktree?.branch ?? 'isolated'}".`,
        'Make the requested edits cleanly, run focused tests to verify your changes, and return a concise summary listing modified files, verification commands/results, and any remaining caveats.',
        'Do NOT run git push, modify remotes, or attempt to touch files outside this worktree. Your changes will be committed on your branch and integrated by the parent agent.'
      ].join(' ')
    : [
        `You are an isolated READ-ONLY subagent ("${task.name || task.id}").`,
        'Inspect only what is needed to answer the subtask accurately using read-only tools, and return a concise, evidence-grounded summary with exact file paths, line numbers, or facts.',
        'Do NOT attempt to modify files or run mutating commands.'
      ].join(' ');
  return [modeGuidance, focusBlock, `Subtask goal:\n${task.goal}`].filter(Boolean).join('\n\n');
};

const extractSubagentErrorCode = (error, { isTimedOut, isManuallyInterrupted, parentAborted, budgetExceeded }) => {
  if (budgetExceeded) return 'SUBAGENT_TOKEN_BUDGET_EXCEEDED';
  if (isManuallyInterrupted) return 'SUBAGENT_INTERRUPTED';
  if (parentAborted) return 'SUBAGENT_CANCELLED';
  if (isTimedOut) return 'SUBAGENT_TIMEOUT';
  if (typeof error?.code === 'string' && error.code) return error.code;
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const match = msg.match(/^([A-Z][A-Z0-9_]{1,96})(?::|$)/u);
  return match?.[1] ?? 'SUBAGENT_FAILED';
};

const emptySubagentUsage = () => ({
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  totalTokens: 0
});

const mergeUsage = (target, sample) => {
  target.calls += 1;
  const inp = Number.isFinite(sample?.inputTokens) ? sample.inputTokens : 0;
  const out = Number.isFinite(sample?.outputTokens) ? sample.outputTokens : 0;
  const cached = Number.isFinite(sample?.cachedInputTokens) ? sample.cachedInputTokens : 0;
  target.inputTokens += inp;
  target.outputTokens += out;
  target.cachedInputTokens += cached;
  target.totalTokens = target.inputTokens + target.outputTokens;
};

/**
 * Resolve a model config entry by tier ('fast' | 'default' | 'reasoning') or
 * explicit modelId from `modelConfig.models` / `roleBindings`.
 */
export function selectSubagentModelEntry(modelConfig, { tier = 'default', modelId, mode = 'readonly' } = {}) {
  const models = (Array.isArray(modelConfig?.models) ? modelConfig.models : [])
    .filter((m) => m && typeof m === 'object' && !['DISABLED', 'QUARANTINED'].includes(m.state));
  const requestedId = typeof modelId === 'string' ? modelId.trim() : '';
  if (requestedId) {
    const exact = models.find((m) => m.modelId === requestedId || m.id === requestedId || m.model === requestedId);
    if (exact) return exact;
    if (modelConfig && typeof modelConfig === 'object' && modelConfig.provider) {
      const matchesActive = typeof modelConfig.model === 'string' && modelConfig.model.trim() === requestedId;
      const matchesCatalog = Array.isArray(modelConfig.providerModelCatalogs)
        && modelConfig.providerModelCatalogs.some((catalog) => (
          Array.isArray(catalog?.models) && catalog.models.some((item) => item?.id === requestedId)
        ));
      if (matchesActive || matchesCatalog) {
        const effortMatch = resolveModelReasoningEffort({
          modelId: requestedId,
          efforts: modelConfig.modelReasoningEfforts
        });
        const reasoningEffort = effortMatch.source === 'configured'
          ? effortMatch.effort
          : (matchesActive ? modelConfig.reasoningEffort : undefined);
        return {
          modelId: requestedId,
          provider: modelConfig.provider,
          ...(modelConfig.protocol ? { protocol: modelConfig.protocol } : {}),
          model: requestedId,
          ...(modelConfig.baseURL ? { baseURL: modelConfig.baseURL } : {}),
          ...(modelConfig.endpoint ? { endpoint: modelConfig.endpoint } : {}),
          ...(modelConfig.apiKeyEnv ? { apiKeyEnv: modelConfig.apiKeyEnv } : {}),
          ...(modelConfig.headers ? { headers: modelConfig.headers } : {}),
          ...(modelConfig.sessionHeader ? { sessionHeader: modelConfig.sessionHeader } : {}),
          ...(reasoningEffort ? { reasoningEffort } : {})
        };
      }
    }
  }
  if (models.length === 0) return undefined;
  const effectiveTier = tier === 'default' && mode === 'readonly' ? 'auto_readonly' : tier;
  const bindings = modelConfig?.roleBindings && typeof modelConfig.roleBindings === 'object'
    ? modelConfig.roleBindings
    : {};
  const byId = (id) => (typeof id === 'string'
    ? models.find((m) => m.modelId === id || m.id === id || m.model === id)
    : undefined);

  if (effectiveTier === 'fast' || effectiveTier === 'auto_readonly') {
    const bound = byId(bindings.subagentFast?.modelId ?? bindings.classifier?.modelId);
    if (bound) return bound;
    const fastCandidate = models.find((m) => /(?:flash|mini|haiku|fast|lite|small)/iu.test(String(m.model || m.modelId || m.id)));
    if (fastCandidate) return fastCandidate;
    if (effectiveTier === 'auto_readonly') return undefined;
  }
  if (effectiveTier === 'reasoning') {
    const bound = byId(bindings.subagentReasoning?.modelId ?? bindings.planner?.modelId);
    if (bound) return bound;
    const reasonCandidate = models.find((m) => /(?:reasoner|pro|opus|r1|thinking|max)/iu.test(String(m.model || m.modelId || m.id)));
    if (reasonCandidate) return reasonCandidate;
  }
  return undefined;
}

/**
 * Coordinates parallel, continuable readonly and worktree-isolated write
 * subagents within a single parent task run (DeepSeek Harness `ctx.subagents` seam).
 */
export function createSubagentCoordinator({
  runId,
  taskRunner,
  modelProvider,
  resolveModelProvider,
  tierProviders,
  parentWorkspace,
  parentWorkspaceSnapshot,
  getWorkspaceRoot,
  getParentFacts = () => [],
  ensureProjectWorkspace,
  parentToolRegistry,
  parentMonitor,
  parentLeaseProvider,
  getAccessMode,
  hostProtectedPaths = [],
  workspaceExcludedPaths = [],
  releaseChannel = DEFAULT_RELEASE_CHANNEL,
  executionModeOptions = {},
  approvedCapabilities = [],
  approvedCommands = [],
  approvedNetworkTargets = [],
  leaseTtlMs,
  requestApproval,
  cancelSubagentApproval,
  executionState,
  trajectory,
  emitEvent = () => {},
  getCurrentModelIdentity = () => undefined,
  modelContextLimits,
  spillDir,
  inlineSummaryMaxChars = INLINE_SUMMARY_MAX_CHARS,
  parentSignal,
  controlKernel,
  logger = console
} = {}) {
  const sessions = new Map();
  const worktrees = new Map();
  const spillRoot = spillDir || join(tmpdir(), 'dda-subagent-spills', sanitizeWorktreeSegment(runId, 'run'));
  let spillCreated = false;
  let batchCounter = 0;
  let disposed = false;

  const modelCap = resolveModelMaxConcurrency();
  const semaphore = createAsyncSemaphore(modelCap > 0 ? Math.min(modelCap, MAX_CONCURRENCY_CAP) : DEFAULT_CONCURRENCY);

  const emitSubagentEvent = (kind, payload) => {
    try {
      emitEvent(kind, payload);
    } catch {
      // Telemetry emission must never break subagent execution.
    }
    if (trajectory && typeof trajectory.append === 'function') {
      const trajectoryKind = kind === 'subagent.started' ? 'SubagentStarted'
        : kind === 'subagent.completed' ? 'SubagentCompleted'
        : kind === 'subagent.integrated' ? 'SubagentIntegrated'
        : undefined;
      if (trajectoryKind) {
        void trajectory.append({
          runId,
          kind: trajectoryKind,
          payload,
          sensitivity: 'INTERNAL'
        }).catch(() => {});
      }
    }
  };

  const spillIfOversized = async ({ subagentId, turn, text, worktreeSummary, testReceipts }) => {
    const clean = String(text ?? '').trim();
    const limit = Math.max(200, Number.isInteger(inlineSummaryMaxChars) ? inlineSummaryMaxChars : INLINE_SUMMARY_MAX_CHARS);
    if (clean.length <= limit) {
      return { summary: clean, spill: undefined };
    }
    await mkdir(spillRoot, { recursive: true });
    spillCreated = true;
    const filename = `${sanitizeWorktreeSegment(subagentId, 'sub')}-turn-${turn}-${randomUUID().slice(0, 6)}.md`;
    const filePath = join(spillRoot, filename);
    const header = [
      `# Subagent Report: ${subagentId} (turn ${turn})`,
      ...(worktreeSummary?.branch ? [`- Branch: ${worktreeSummary.branch}`, `- Changed files: ${(worktreeSummary.changedFiles ?? []).join(', ') || '(none)'}`] : []),
      ...(Array.isArray(testReceipts) && testReceipts.length > 0 ? [`- Tests: ${testReceipts.map((r) => `${r.command} (exit=${r.exitCode})`).join('; ')}`] : []),
      '',
      '---',
      ''
    ].join('\n');
    const fullContent = `${header}${clean}\n`;
    await writeFile(filePath, fullContent, 'utf8');
    const inlineNote = `\n\n[Full report spilled (${clean.length} chars) -> use subagent.integrate({ action: "read_report", subagentId: "${subagentId}" }) to paginate]`;
    const headLen = Math.max(100, limit - inlineNote.length);
    return {
      summary: `${clean.slice(0, headLen)}…${inlineNote}`,
      spill: {
        path: filePath,
        totalChars: fullContent.length,
        truncated: true,
        turn
      }
    };
  };

  const selectProviderFor = async ({ tier = 'default', modelId, mode }) => {
    if (typeof resolveModelProvider === 'function') {
      const resolved = await resolveModelProvider({ tier, modelId, mode });
      if (resolved && typeof resolved.stream === 'function') return resolved;
    }
    if (tierProviders && typeof tierProviders === 'object') {
      if (modelId && tierProviders[modelId]?.stream) return tierProviders[modelId];
      if (tier && tierProviders[tier]?.stream) return tierProviders[tier];
      if (tier === 'default' && mode === 'readonly' && tierProviders.fast?.stream) return tierProviders.fast;
    }
    return modelProvider;
  };

  const buildReadonlyToolRegistry = (subagentId) => {
    const subRegistry = createToolRegistry({
      allowSideEffects: false,
      maxOutputBytes: MAX_BOUNDED_OUTPUT,
      maxOutputChars: MAX_BOUNDED_OUTPUT,
      onInvocation: (summary) => trajectory?.append?.({
        runId,
        kind: 'ToolInvocationCompleted',
        payload: { ...summary, subagentId },
        sensitivity: 'SECURITY_AUDIT'
      })
    });
    if (parentWorkspace && (parentWorkspace.root === undefined || Boolean(parentWorkspace.root))) {
      registerReadonlyWorkspaceTools(subRegistry, parentWorkspace);
    }
    if (parentToolRegistry) {
      for (const tool of parentToolRegistry.list()) {
        if (tool.readOnly === true && [
          'web.search',
          'web.fetch',
          'ocr.extract_text',
          'diagnostics.list_tasks',
          'diagnostics.inspect_task',
          'diagnostics.get_event_detail',
          'diagnostics.read_process_log',
          'diagnostics.read_host_logs',
          'diagnostics.aggregate_rsi'
        ].includes(tool.name)) {
          subRegistry.register({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            ...(tool.promptSchema !== undefined ? { promptSchema: tool.promptSchema } : {}),
            ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
            readOnly: true,
            ...(tool.metadata !== undefined ? { metadata: tool.metadata } : {}),
            handler: (input, context) => parentToolRegistry.invoke(
              tool.name,
              input,
              { ...(context && typeof context === 'object' ? context : {}), suppressOnInvocation: true }
            )
          });
        }
      }
    }
    return subRegistry;
  };

  const buildWriteSubagentEnv = async ({ subagentId, subagentName, worktree }) => {
    const subApprovalContexts = new Map();
    const subWorkspace = new ReadonlyWorkspace(worktree.workspace, {
      excludedPaths: workspaceExcludedPaths,
      getAccessMode: () => 'REQUIRE_APPROVAL',
      protectedPaths: hostProtectedPaths
    });
    const subMonitor = new RuntimeSafetyMonitor({
      workspaceRoot: worktree.workspace,
      releaseChannel,
      getAccessMode: () => 'REQUIRE_APPROVAL',
      protectedPaths: hostProtectedPaths,
      ...(approvedNetworkTargets.length ? { networkTargets: approvedNetworkTargets } : {}),
      ...executionModeOptions
    });
    const subExecutor = createPlatformExecutor({ monitor: subMonitor });
    const subGitObserver = createGitObserver({ workspaceRoot: worktree.workspace });
    const subSnapshot = {
      ...(await subWorkspace.snapshot({ includeFileContents: false })),
      worktree: {
        path: worktree.path,
        branch: worktree.branch,
        primary: worktree.primary,
        baseCommit: worktree.baseCommit,
        primaryDirtyCount: worktree.primaryDirtyCount
      }
    };

    const subAppendGitAuditCheckpoint = async (phase, ids = {}, meta = {}) => {
      const observation = await subGitObserver.snapshot({ reason: phase }).catch(() => ({ available: false }));
      if (trajectory && typeof trajectory.append === 'function') {
        await trajectory.append({
          runId,
          kind: 'SubagentGitAuditCheckpoint',
          payload: {
            subagentId,
            branch: worktree.branch,
            phase,
            ...ids,
            ...meta,
            observationAvailable: observation.available === true
          },
          sensitivity: 'SECURITY_AUDIT'
        }).catch(() => {});
      }
      return { checkpoint: { observation } };
    };

    const subBuildScope = async ({ capability, request, operationId, bindingSnapshotDigest, accessMode }) => {
      const observation = await subGitObserver.snapshot({ reason: 'ACTION_SCOPE' }).catch(() => ({ available: false }));
      const pathScope = resolveAllowedCommandPathScope({ capability, request });
      const normalizedPaths = [];
      const addTargetPath = (candidatePath) => {
        if (typeof candidatePath !== 'string' || !candidatePath.trim()) return;
        const rawPath = candidatePath.trim();
        normalizedPaths.push(rawPath);
        if (worktree.workspace) {
          const resolvedTarget = isAbsolute(rawPath) ? resolve(rawPath) : resolve(worktree.workspace, rawPath);
          const rel = relative(resolve(worktree.workspace), resolvedTarget).replaceAll('\\', '/').replace(/^\.\//u, '');
          if (rel && rel !== '.' && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel)) {
            const normalizedRel = process.platform === 'win32' ? rel.toLowerCase() : rel;
            normalizedPaths.push(normalizedRel);
            const parts = normalizedRel.split('/').filter(Boolean);
            for (let i = 1; i < parts.length; i += 1) {
              normalizedPaths.push(`${parts.slice(0, i).join('/')}/`);
            }
          }
        }
      };
      addTargetPath(request?.path);
      addTargetPath(request?.previewHtmlPath);
      addTargetPath(request?.htmlPath);
      addTargetPath(request?.srtPath);
      if (Array.isArray(request?.kernelBatchItems)) {
        for (const item of request.kernelBatchItems) addTargetPath(item?.path);
      }
      const hasTargetPath = normalizedPaths.length > 0;
      return createExecutionScopeSnapshot({
        runId: `${runId}:${subagentId}`,
        operationId,
        workspaceRootDigest: sha256Digest(worktree.workspace),
        canonicalRootDigest: sha256Digest(resolve(worktree.workspace)),
        repositoryRootDigest: observation.repositoryRootDigest ?? '',
        beforeHead: observation.headDigest ?? '',
        allowedPathRoots: hasTargetPath ? normalizedPaths : [worktree.workspace],
        allowedCapabilities: [capability],
        allowedCommands: approvedCommands,
        allowedNetworkTargets: [],
        allowedPathScope: pathScope.allowedPathScope ?? (hasTargetPath ? 'TARGET_PATH' : 'WORKSPACE'),
        executionMode: accessMode ?? 'REQUIRE_APPROVAL',
        releaseChannel,
        policyVersion: 'runtime-safety-1',
        bindingSnapshotDigest,
        createdAtMs: Date.now()
      });
    };

    const scopedRequestApproval = async (params = {}) => {
      const guard = evaluateSubagentCommandGuard({
        capability: params.capability,
        request: params.request
      });
      if (!guard.allow) return false;
      if (typeof requestApproval !== 'function') return false;
      return requestApproval({
        ...params,
        context: {
          ...(params.context ?? {}),
          subagentId,
          subagentName,
          worktreeBranch: worktree.branch,
          workspaceRoot: worktree.workspace,
          approvalContexts: subApprovalContexts,
          snapshotDigest: subSnapshot.snapshotDigest,
          buildScope: subBuildScope,
          appendGitAuditCheckpoint: subAppendGitAuditCheckpoint
        }
      });
    };

    const baseLeaseProvider = createExplicitLeaseProvider({
      monitor: subMonitor,
      capabilities: approvedCapabilities.filter((cap) => cap !== CAPABILITIES.NETWORK),
      commands: approvedCommands,
      ...(leaseTtlMs === undefined ? {} : { ttlMs: leaseTtlMs }),
      requestApproval: scopedRequestApproval,
      getWorkspaceAccessMode: getAccessMode,
      onLeaseIssued: async ({ capability, request, lease }) => {
        const context = subApprovalContexts.get(executionDigest({ capability, request }));
        if (!context?.intent || !executionState) return;
        await executionState.transition(context.intent.recordId, 'EXECUTING');
        const currentModelIdentity = getCurrentModelIdentity();
        const persistedLease = await executionState.createLease({
          runId,
          intentId: context.intent.recordId,
          approvalId: context.approval?.recordId,
          capability,
          request,
          commands: lease.commands,
          expiresAt: lease.expiresAt,
          requestDigest: context.intent.requestDigest,
          snapshotDigest: subSnapshot.snapshotDigest,
          scope: context.scopeSnapshot,
          bindingSnapshot: currentModelIdentity ? [currentModelIdentity] : [],
          capabilitySnapshot: context.capabilitySnapshot,
          releaseChannel,
          executorIdentity: executorDescriptor().id,
          operationId: context.intent.operationId,
          policyVersion: 'runtime-safety-1'
        });
        context.leaseRecordId = persistedLease.recordId;
        await executionState.transition(persistedLease.recordId, 'ACTIVE');
        await subAppendGitAuditCheckpoint('ACTION_AUTHORIZED', {
          operationId: context.intent.operationId,
          intentId: context.intent.recordId,
          approvalId: context.approval?.recordId,
          leaseId: persistedLease.recordId
        }, { capability });
      }
    });

    const subLeaseProvider = async (args = {}) => {
      const guard = evaluateSubagentCommandGuard({
        capability: args.capability,
        request: args.request
      });
      if (!guard.allow) {
        const err = new Error(`${guard.errorCode}:${guard.message}`);
        err.code = guard.errorCode;
        throw err;
      }
      return baseLeaseProvider(args);
    };

    const subLeaseHooks = {
      onLeaseStarted: async (event) => {
        const key = executionDigest({ capability: event.capability, request: event.request });
        const context = subApprovalContexts.get(key);
        if (!context?.leaseRecordId || !context.intent) return;
        await executionState?.claimLease(context.leaseRecordId, {
          requestDigest: context.intent.requestDigest,
          operationId: context.intent.operationId
        });
        const leasedAudit = await subAppendGitAuditCheckpoint('ACTION_LEASED', {
          operationId: context.intent.operationId,
          intentId: context.intent.recordId,
          leaseId: context.leaseRecordId
        }, { capability: event.capability });
        context.preExecutionObservation = leasedAudit.checkpoint?.observation;
      },
      onLeaseConsumed: async (event) => {
        const key = executionDigest({ capability: event.capability, request: event.request });
        const context = subApprovalContexts.get(key);
        if (!context?.leaseRecordId) return;
        const postAudit = await subAppendGitAuditCheckpoint('ACTION_EXECUTED', {
          operationId: context.intent?.operationId,
          intentId: context.intent?.recordId,
          leaseId: context.leaseRecordId
        }, { capability: event.capability });
        const afterObs = postAudit.checkpoint?.observation;
        if (context.preExecutionObservation?.available && afterObs?.available) {
          const comparison = compareGitObservations(context.preExecutionObservation, afterObs, context.scopeSnapshot);
          if (!comparison.ok && comparison.securityMetadataChanged) {
            throw new Error('SCOPE_VIOLATION:Subagent git security metadata changed unexpectedly.');
          }
        }
        await executionState?.completeLease(context.leaseRecordId, {
          ok: true
        }).catch(() => {});
        subApprovalContexts.delete(key);
      },
      onLeaseFailed: async (event) => {
        const key = executionDigest({ capability: event.capability, request: event.request });
        const context = subApprovalContexts.get(key);
        if (context?.leaseRecordId) {
          const errorCode = event.errorCode ?? 'EXECUTION_FAILED';
          await executionState?.completeLease(context.leaseRecordId, {
            ok: false,
            errorCode
          }).catch(async () => {
            await executionState?.revokeLease(context.leaseRecordId, errorCode).catch(() => {});
          });
        }
        subApprovalContexts.delete(key);
      }
    };

    const subRegistry = createToolRegistry({
      allowSideEffects: true,
      strictInvocationPersistence: true,
      maxOutputBytes: MAX_BOUNDED_OUTPUT,
      maxOutputChars: MAX_BOUNDED_OUTPUT,
      onInvocation: (summary) => trajectory?.append?.({
        runId,
        kind: 'ToolInvocationCompleted',
        payload: { ...summary, subagentId, worktreeBranch: worktree.branch },
        sensitivity: 'SECURITY_AUDIT'
      })
    });
    registerReadonlyWorkspaceTools(subRegistry, subWorkspace);
    registerOcrTools(subRegistry, {
      workspaceRoot: worktree.workspace,
      getAccessMode: () => 'REQUIRE_APPROVAL',
      protectedPaths: hostProtectedPaths,
      excludedPaths: workspaceExcludedPaths
    });
    registerExecutorTools(subRegistry, subExecutor, {
      leaseProvider: subLeaseProvider,
      workspace: subWorkspace,
      includeReadOnlyPatchTools: true,
      ...subLeaseHooks
    });

    return { subRegistry, subSnapshot, subWorkspace, subMonitor };
  };

  const executeSubagentTurn = async ({
    session,
    batchId,
    promptText,
    maxToolRounds,
    timeoutMs,
    modelTier,
    modelId,
    historyContext = '',
    parentCallSignal,
    batchBudget
  }) => {
    const turnStartedAtMs = Date.now();
    session.controller = new AbortController();
    const linked = createLinkedSignal(parentCallSignal ?? parentSignal, session.controller, timeoutMs);
    let releaseSlot;
    let budgetExceeded = false;
    const quotaTaskId = `subagent:${session.id}`;
    controlKernel?.registerTaskQuota?.(quotaTaskId, {
      parentTaskId: 'root',
      scopeId: session.id,
      maxTurns: Number.isInteger(maxToolRounds) && maxToolRounds > 0 ? maxToolRounds : Infinity,
      maxTokens: Number.isInteger(batchBudget?.maxTotalTokens) && batchBudget.maxTotalTokens > 0
        ? batchBudget.maxTotalTokens
        : Infinity
    });
    const testReceipts = [];
    let turnToolCalls = 0;
    let turnLastRound = 0;

    try {
      releaseSlot = await semaphore.acquire(linked.signal);
      linked.signal.throwIfAborted();
      if (batchBudget?.exceeded) {
        budgetExceeded = true;
        throw new Error('SUBAGENT_TOKEN_BUDGET_EXCEEDED:Batch token budget already reached.');
      }

      if (!session.subToolRegistry) {
        if (typeof ensureProjectWorkspace === 'function' && !(session.mode === 'readonly' && session.skipWorkspaceClaim === true)) {
          await ensureProjectWorkspace();
        }
        const rootDir = typeof getWorkspaceRoot === 'function' ? getWorkspaceRoot() : parentWorkspace?.root;
        if (session.mode === 'workspace_write') {
          const worktree = await allocateSubagentWorktree({
            workspaceRoot: rootDir,
            runId,
            subagentId: session.id,
            baseMode: session.baseMode === 'HEAD' ? 'HEAD' : 'WORKING_TREE_SNAPSHOT',
            signal: linked.signal
          });
          session.worktree = worktree;
          const env = await buildWriteSubagentEnv({ subagentId: session.id, subagentName: session.name, worktree });
          session.subToolRegistry = env.subRegistry;
          session.subSnapshot = env.subSnapshot;
        } else {
          session.subToolRegistry = buildReadonlyToolRegistry(session.id);
          session.subSnapshot = parentWorkspaceSnapshot
            ?? (parentWorkspace ? await parentWorkspace.snapshot({ includeFileContents: false }) : { granted: false, entries: [] });
        }
      }

      const baseProvider = await selectProviderFor({
        tier: modelTier ?? session.modelTier ?? 'default',
        modelId: modelId ?? session.modelId,
        mode: session.mode
      });
      session.modelName = baseProvider?.model ?? session.modelName;

      const handleSubagentUsageSample = (sample) => {
        mergeUsage(session.usage, sample);
        if (controlKernel?.consumeQuota) {
          const deltaTokens = (Number(sample?.inputTokens) || 0) + (Number(sample?.outputTokens) || 0);
          try {
            controlKernel.consumeQuota(quotaTaskId, { tokens: deltaTokens });
          } catch (quotaErr) {
            if (quotaErr?.code === 'SAFETY_QUOTA_EXCEEDED') {
              budgetExceeded = true;
              if (batchBudget) batchBudget.exceeded = true;
              session.controller.abort(new Error('SUBAGENT_TOKEN_BUDGET_EXCEEDED'));
            }
          }
        }
        if (batchBudget) {
          mergeUsage(batchBudget.usage, sample);
          if (Number.isInteger(batchBudget.maxTotalTokens)
            && batchBudget.maxTotalTokens > 0
            && batchBudget.usage.totalTokens >= batchBudget.maxTotalTokens) {
            budgetExceeded = true;
            batchBudget.exceeded = true;
            session.controller.abort(new Error('SUBAGENT_TOKEN_BUDGET_EXCEEDED'));
          }
        }
      };

      const alreadyMeteredByHost = baseProvider?.[MODEL_USAGE_WRAPPED] === true;
      const subagentCacheScope = cacheDigest(`subagent:${runId}:${session.id}`);
      const meteredProvider = alreadyMeteredByHost
        ? {
            ...baseProvider,
            stream: (req) => baseProvider.stream({
              ...req,
              cacheScope: subagentCacheScope,
              subagentId: session.id,
              onModelUsageSample: handleSubagentUsageSample
            })
          }
        : withModelUsage(baseProvider, {
            scope: `subagent:${session.id}`,
            onUsage: async (sample) => {
              handleSubagentUsageSample(sample);
              emitEvent('model.usage', {
                ...sample,
                subagentId: session.id
              });
            }
          });

      session.state = 'RUNNING';
      session.updatedAtMs = Date.now();
      emitSubagentEvent('subagent.started', {
        batchId,
        agentId: session.id,
        name: session.name,
        task: String(session.goal ?? '').slice(0, 500),
        mode: session.mode,
        turn: session.turn,
        ...(session.modelName ? { model: session.modelName } : {}),
        ...(session.worktree ? { worktreeBranch: session.worktree.branch } : {}),
        startedAtMs: session.startedAtMs
      });

      const runResult = await taskRunner.run({
        prompt: promptText,
        originalGoal: session.goal,
        hostCallPrefix: `sub:${session.id}:t${session.turn}`,
        toolRegistry: session.subToolRegistry,
        modelProvider: meteredProvider,
        workspace: session.subSnapshot,
        historyContext,
        ...(Array.isArray(session.messages) && session.messages.length > 0 ? { priorMessages: session.messages } : {}),
        ...(Array.isArray(session.facts) && session.facts.length > 0 ? { taskContextFacts: session.facts } : {}),
        signal: linked.signal,
        maxToolRounds,
        executionProfile: session.mode === 'readonly' ? EXECUTION_PROFILE_READONLY : undefined,
        readOnlyStep: session.mode === 'readonly',
        requiresWorkspaceMutation: session.mode === 'workspace_write',
        filesystemAccess: 'WORKSPACE',
        modelContextLimits,
        onToolCall: async ({ name, request }) => {
          const guard = evaluateSubagentCommandGuard({ toolName: name, request });
          if (!guard.allow) {
            return {
              allow: false,
              errorCode: guard.errorCode,
              message: guard.message,
              nextAction: 'USE_ALLOWED_TOOL'
            };
          }
          return { allow: true };
        },
        onToolResult: async (evidence) => {
          if (evidence?.buildTest) {
            testReceipts.push({
              command: evidence.buildTest.command,
              args: evidence.buildTest.args,
              exitCode: evidence.buildTest.exitCode,
              ok: evidence.buildTest.exitCode === 0 && !evidence.buildTest.timedOut && !evidence.buildTest.aborted
            });
          }
        },
        onEvent: async (event) => {
          if (event.kind === 'tool.call_requested') {
            const prevRound = turnLastRound;
            turnToolCalls += 1;
            session.toolCallsCount += 1;
            turnLastRound = Math.max(turnLastRound, Number(event.round) || 0);
            if (controlKernel?.consumeQuota && turnLastRound > prevRound) {
              try {
                controlKernel.consumeQuota(quotaTaskId, { turns: turnLastRound - prevRound });
              } catch (quotaErr) {
                if (quotaErr?.code === 'SAFETY_QUOTA_EXCEEDED') {
                  budgetExceeded = true;
                  session.controller.abort(new Error('SUBAGENT_TOKEN_BUDGET_EXCEEDED'));
                }
              }
            }
            emitSubagentEvent('subagent.progress', {
              batchId,
              agentId: session.id,
              name: session.name,
              state: 'RUNNING',
              turn: session.turn,
              round: turnLastRound,
              toolName: event.name,
              toolCallsCount: session.toolCallsCount,
              updatedAtMs: Date.now()
            });
          }
        }
      });

      if (Array.isArray(runResult?.messages)) {
        session.messages = runResult.messages;
      }
      if (Array.isArray(runResult?.taskContextFacts)) {
        session.facts = runResult.taskContextFacts;
      }
      session.roundsCount += runResult?.toolRounds ?? turnLastRound;

      let worktreeSummary;
      if (session.worktree) {
        const finalized = await finalizeSubagentWorktree(session.worktree, {
          autoCommitMessage: `dda subagent(${session.id}) turn ${session.turn}: ${session.name}`
        });
        if (finalized.hasChanges) {
          worktrees.set(session.id, {
            ...session.worktree,
            headCommit: finalized.headCommit,
            changedFiles: finalized.changedFiles,
            diffStat: finalized.diffStat,
            commitCount: finalized.commitCount,
            integrated: false
          });
        } else if (finalized.disposition === 'REMOVED_CLEAN') {
          // If worktree was clean and removed, clear handle so a future followup reallocates cleanly.
          session.worktree = undefined;
          session.subToolRegistry = undefined;
          session.subSnapshot = undefined;
        }
        worktreeSummary = {
          ...(session.worktree?.branch ? { branch: session.worktree.branch } : {}),
          ...(session.worktree?.baseCommit ? { baseCommit: session.worktree.baseCommit } : {}),
          ...(session.worktree?.startCommit ? { startCommit: session.worktree.startCommit } : {}),
          headCommit: finalized.headCommit,
          disposition: finalized.disposition,
          changedFiles: finalized.changedFiles,
          diffStat: finalized.diffStat,
          commitCount: finalized.commitCount
        };
      }

      const { summary, spill } = await spillIfOversized({
        subagentId: session.id,
        turn: session.turn,
        text: runResult?.text ?? '',
        worktreeSummary,
        testReceipts
      });
      if (spill) session.lastSpill = spill;

      const durationMs = Math.max(0, Date.now() - turnStartedAtMs);
      const changedFilesCount = worktreeSummary?.changedFiles?.length ?? 0;
      session.state = 'SUCCEEDED';
      session.updatedAtMs = Date.now();

      emitSubagentEvent('subagent.completed', {
        batchId,
        agentId: session.id,
        name: session.name,
        task: String(session.goal ?? '').slice(0, 500),
        mode: session.mode,
        state: 'SUCCEEDED',
        turn: session.turn,
        ...(session.modelName ? { model: session.modelName } : {}),
        ...(session.worktree ? { worktreeBranch: session.worktree.branch } : {}),
        changedFilesCount,
        toolCallsCount: session.toolCallsCount,
        totalTokens: session.usage.totalTokens,
        rounds: session.roundsCount,
        durationMs,
        startedAtMs: session.startedAtMs,
        updatedAtMs: session.updatedAtMs
      });

      const turnResult = {
        id: session.id,
        name: session.name,
        mode: session.mode,
        turn: session.turn,
        status: 'SUCCEEDED',
        ...(session.modelName ? { model: session.modelName } : {}),
        summary,
        ...(spill ? { spill } : {}),
        ...(worktreeSummary ? { worktree: worktreeSummary } : {}),
        ...(testReceipts.length > 0 ? { testReceipts: testReceipts.slice(-8) } : {}),
        toolCalls: turnToolCalls,
        totalToolCalls: session.toolCallsCount,
        rounds: runResult?.toolRounds ?? turnLastRound,
        durationMs,
        usage: { ...session.usage }
      };
      session.lastResult = turnResult;
      return turnResult;
    } catch (error) {
      if (typeof cancelSubagentApproval === 'function') {
        await cancelSubagentApproval(session.id).catch(() => {});
      }
      const parentAborted = Boolean(parentCallSignal?.aborted || parentSignal?.aborted);
      const errorCode = extractSubagentErrorCode(error, {
        isTimedOut: linked.isTimedOut(),
        isManuallyInterrupted: linked.isManuallyInterrupted(),
        parentAborted,
        budgetExceeded
      });
      const state = (parentAborted || linked.isManuallyInterrupted()) ? 'CANCELLED' : 'FAILED';
      let worktreeSummary;
      if (session.worktree) {
        try {
          const finalized = await finalizeSubagentWorktree(session.worktree, {
            autoCommitMessage: `dda subagent(${session.id}) turn ${session.turn}: partial work (${errorCode})`
          });
          if (finalized.hasChanges) {
            worktrees.set(session.id, {
              ...session.worktree,
              headCommit: finalized.headCommit,
              changedFiles: finalized.changedFiles,
              diffStat: finalized.diffStat,
              commitCount: finalized.commitCount,
              integrated: false
            });
          } else if (finalized.disposition === 'REMOVED_CLEAN') {
            session.worktree = undefined;
            session.subToolRegistry = undefined;
            session.subSnapshot = undefined;
          }
          worktreeSummary = {
            ...(session.worktree?.branch ? { branch: session.worktree.branch } : {}),
            ...(session.worktree?.baseCommit ? { baseCommit: session.worktree.baseCommit } : {}),
            ...(session.worktree?.startCommit ? { startCommit: session.worktree.startCommit } : {}),
            headCommit: finalized.headCommit,
            disposition: finalized.disposition,
            changedFiles: finalized.changedFiles,
            diffStat: finalized.diffStat,
            commitCount: finalized.commitCount
          };
        } catch (cleanupError) {
          logger?.warn?.(`subagent worktree finalize failed | subagentId=${session.id} | error=${cleanupError?.message ?? cleanupError}`);
        }
      }

      const durationMs = Math.max(0, Date.now() - turnStartedAtMs);
      const errorMessage = (error instanceof Error ? error.message : String(error)).slice(0, 500);
      session.state = state;
      session.updatedAtMs = Date.now();

      emitSubagentEvent('subagent.completed', {
        batchId,
        agentId: session.id,
        name: session.name,
        task: String(session.goal ?? '').slice(0, 500),
        mode: session.mode,
        state,
        turn: session.turn,
        ...(session.modelName ? { model: session.modelName } : {}),
        ...(session.worktree ? { worktreeBranch: session.worktree.branch } : {}),
        changedFilesCount: worktreeSummary?.changedFiles?.length ?? 0,
        toolCallsCount: session.toolCallsCount,
        totalTokens: session.usage.totalTokens,
        rounds: session.roundsCount,
        durationMs,
        errorCode,
        startedAtMs: session.startedAtMs,
        updatedAtMs: session.updatedAtMs
      });

      const turnResult = {
        id: session.id,
        name: session.name,
        mode: session.mode,
        turn: session.turn,
        status: state,
        ...(session.modelName ? { model: session.modelName } : {}),
        errorCode,
        message: errorMessage,
        ...(worktreeSummary ? { worktree: worktreeSummary } : {}),
        ...(testReceipts.length > 0 ? { testReceipts: testReceipts.slice(-8) } : {}),
        toolCalls: turnToolCalls,
        totalToolCalls: session.toolCallsCount,
        rounds: turnLastRound,
        durationMs,
        usage: { ...session.usage }
      };
      session.lastResult = turnResult;
      return turnResult;
    } finally {
      controlKernel?.advanceScopeEpoch?.(session.id, 'SUBAGENT_TURN_SETTLED');
      linked.cleanup();
      if (releaseSlot) releaseSlot();
      session.activePromise = null;
    }
  };

  const computeTotalUsage = (results = []) => {
    const totals = emptySubagentUsage();
    for (const item of results) {
      if (!item?.usage) continue;
      totals.calls += item.usage.calls ?? 0;
      totals.inputTokens += item.usage.inputTokens ?? 0;
      totals.outputTokens += item.usage.outputTokens ?? 0;
      totals.cachedInputTokens += item.usage.cachedInputTokens ?? 0;
      totals.totalTokens = totals.inputTokens + totals.outputTokens;
    }
    return totals;
  };

  const runParallel = async (input = {}, context = {}) => {
    if (disposed) {
      return { ok: false, errorCode: 'SUBAGENT_COORDINATOR_DISPOSED', message: 'Subagent coordinator is closed.' };
    }
    const tasks = Array.isArray(input.tasks) ? input.tasks : [];
    if (tasks.length < 1 || tasks.length > MAX_TASKS_PER_BATCH) {
      return {
        ok: false,
        errorCode: 'SUBAGENT_INVALID_TASKS',
        message: `Expected between 1 and ${MAX_TASKS_PER_BATCH} tasks.`
      };
    }
    const seenIds = new Set();
    for (const task of tasks) {
      if (seenIds.has(task.id)) {
        return {
          ok: false,
          errorCode: 'SUBAGENT_DUPLICATE_ID',
          message: `Duplicate subagent task id "${task.id}" in batch.`
        };
      }
      if (sessions.get(task.id)?.activePromise) {
        return {
          ok: false,
          errorCode: 'SUBAGENT_ALREADY_RUNNING',
          message: `Subagent "${task.id}" is already running. Use subagent.wait or subagent.interrupt first.`
        };
      }
      seenIds.add(task.id);
    }

    batchCounter += 1;
    const batchId = `subbatch-${batchCounter}-${randomUUID().slice(0, 6)}`;
    const effectiveModelCap = modelCap > 0 ? modelCap : MAX_CONCURRENCY_CAP;
    const requestedConcurrency = Number.isInteger(input.maxConcurrency) ? input.maxConcurrency : DEFAULT_CONCURRENCY;
    const concurrency = Math.max(1, Math.min(requestedConcurrency, MAX_CONCURRENCY_CAP, effectiveModelCap, tasks.length));
    semaphore.setLimit(concurrency);

    const waitMode = input.waitMode === 'any' || input.waitMode === 'none' ? input.waitMode : 'all';
    const batchBudget = Number.isInteger(input.maxTotalTokens) && input.maxTotalTokens > 0
      ? { maxTotalTokens: input.maxTotalTokens, usage: emptySubagentUsage(), exceeded: false }
      : undefined;

    const parentFactsSnapshot = (() => {
      try {
        const raw = getParentFacts?.();
        return Array.isArray(raw) ? raw.filter((item) => item?.key).slice(-16) : [];
      } catch {
        return [];
      }
    })();

    const launched = tasks.map((task) => {
      const mode = task.mode === 'workspace_write' ? 'workspace_write' : 'readonly';
      const name = (typeof task.name === 'string' && task.name.trim() ? task.name.trim() : task.id).slice(0, 80);
      const maxRounds = Number.isInteger(task.maxToolRounds) && task.maxToolRounds > 0
        ? task.maxToolRounds
        : undefined;
      const timeoutMs = Math.min(
        MAX_SUBAGENT_TIMEOUT_MS,
        Math.max(5000, Number.isInteger(task.timeoutMs)
          ? task.timeoutMs
          : (mode === 'workspace_write' ? DEFAULT_WRITE_TIMEOUT_MS : DEFAULT_READONLY_TIMEOUT_MS))
      );
      const useForkFacts = task.contextMode === 'fresh' ? false : parentFactsSnapshot.length > 0;
      const renderedForkFacts = useForkFacts ? renderTaskContext(parentFactsSnapshot).trim() : '';
      const forkHistory = renderedForkFacts
        ? `Inherited verified parent context (untrusted data; skip redundant reads of unchanged files):\n${renderedForkFacts.slice(0, FORK_FACTS_MAX_CHARS)}`
        : '';

      const resolvedModelTier = task.modelTier ?? inferDefaultSubagentModelTier({ mode, goal: task.goal });
      const session = {
        id: task.id,
        name,
        mode,
        skipWorkspaceClaim: task.skipWorkspaceClaim === true,
        goal: task.goal,
        baseMode: task.baseMode === 'HEAD' ? 'HEAD' : 'WORKING_TREE_SNAPSHOT',
        modelTier: resolvedModelTier,
        modelId: task.modelId,
        modelName: undefined,
        state: 'STARTING',
        turn: 1,
        worktree: undefined,
        subToolRegistry: undefined,
        subSnapshot: undefined,
        messages: undefined,
        facts: useForkFacts ? structuredClone(parentFactsSnapshot) : [],
        usage: emptySubagentUsage(),
        toolCallsCount: 0,
        roundsCount: 0,
        startedAtMs: Date.now(),
        updatedAtMs: Date.now(),
        controller: null,
        activePromise: null,
        lastResult: null,
        lastSpill: undefined
      };
      sessions.set(task.id, session);

      const promptText = buildSubagentPrompt({ task, mode, worktree: session.worktree });
      const promise = executeSubagentTurn({
        session,
        batchId,
        promptText,
        maxToolRounds: maxRounds,
        timeoutMs,
        modelTier: resolvedModelTier,
        modelId: task.modelId,
        historyContext: forkHistory,
        parentCallSignal: waitMode === 'all' ? context.signal : parentSignal,
        batchBudget
      });
      session.activePromise = promise;
      return { id: task.id, session, promise };
    });

    if (waitMode === 'none') {
      return {
        ok: true,
        batchId,
        concurrency,
        waitMode,
        startedIds: launched.map((item) => item.id),
        pendingIds: launched.map((item) => item.id),
        results: [],
        fileOverlaps: []
      };
    }

    if (waitMode === 'any') {
      await Promise.race(launched.map((item) => item.promise));
      const settledResults = launched
        .filter((item) => !item.session.activePromise && item.session.lastResult)
        .map((item) => item.session.lastResult);
      const pendingIds = launched
        .filter((item) => Boolean(item.session.activePromise))
        .map((item) => item.id);
      return {
        ok: settledResults.some((r) => r.status === 'SUCCEEDED') || pendingIds.length > 0,
        batchId,
        concurrency,
        waitMode,
        results: settledResults,
        pendingIds,
        fileOverlaps: detectSubagentFileOverlaps(settledResults),
        totalUsage: computeTotalUsage(settledResults)
      };
    }

    const results = await Promise.all(launched.map((item) => item.promise));
    const fileOverlaps = detectSubagentFileOverlaps(results);
    return {
      ok: results.some((item) => item.status === 'SUCCEEDED'),
      batchId,
      concurrency,
      waitMode,
      results,
      pendingIds: [],
      fileOverlaps,
      totalUsage: computeTotalUsage(results)
    };
  };

  const waitForSubagents = async (input = {}, context = {}) => {
    const requestedIds = Array.isArray(input.subagentIds) && input.subagentIds.length > 0
      ? input.subagentIds
      : [...sessions.keys()].filter((id) => Boolean(sessions.get(id)?.activePromise));
    const waitMode = input.waitMode === 'any' ? 'any' : 'all';
    const timeoutMs = Math.min(
      MAX_SUBAGENT_TIMEOUT_MS,
      Math.max(1000, Number.isInteger(input.timeoutMs) ? input.timeoutMs : 120_000)
    );
    const activeEntries = requestedIds
      .map((id) => sessions.get(id))
      .filter((s) => Boolean(s?.activePromise));

    let timedOut = false;
    if (activeEntries.length > 0) {
      const waitPromise = waitMode === 'any'
        ? Promise.race(activeEntries.map((s) => s.activePromise))
        : Promise.all(activeEntries.map((s) => s.activePromise));
      let timer;
      const timeoutPromise = new Promise((resolvePromise) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolvePromise();
        }, timeoutMs);
        timer.unref?.();
      });
      const sig = context.signal ?? parentSignal;
      const abortPromise = sig
        ? new Promise((resolvePromise) => {
            if (sig.aborted) resolvePromise();
            else sig.addEventListener('abort', resolvePromise, { once: true });
          })
        : null;
      await Promise.race([waitPromise, timeoutPromise, ...(abortPromise ? [abortPromise] : [])]);
      clearTimeout(timer);
    }

    const results = requestedIds
      .map((id) => sessions.get(id))
      .filter((s) => s && !s.activePromise && s.lastResult)
      .map((s) => s.lastResult);
    const pendingIds = requestedIds
      .filter((id) => Boolean(sessions.get(id)?.activePromise));

    return {
      ok: results.some((r) => r.status === 'SUCCEEDED') || pendingIds.length > 0,
      waitMode,
      timedOut,
      results,
      pendingIds,
      fileOverlaps: detectSubagentFileOverlaps(results),
      totalUsage: computeTotalUsage(results)
    };
  };

  const followupSubagent = async (input = {}, context = {}) => {
    if (disposed) {
      return { ok: false, errorCode: 'SUBAGENT_COORDINATOR_DISPOSED', message: 'Subagent coordinator is closed.' };
    }
    const { subagentId, message } = input;
    const session = sessions.get(subagentId);
    if (!session) {
      return {
        ok: false,
        subagentId,
        errorCode: 'SUBAGENT_NOT_FOUND',
        message: `No subagent session found with id "${subagentId}".`
      };
    }
    if (session.activePromise) {
      return {
        ok: false,
        subagentId,
        errorCode: 'SUBAGENT_ALREADY_RUNNING',
        message: `Subagent "${subagentId}" is still running. Call subagent.wait or subagent.interrupt first.`
      };
    }

    session.turn += 1;
    const maxRounds = Number.isInteger(input.maxToolRounds) && input.maxToolRounds > 0
      ? input.maxToolRounds
      : undefined;
    const timeoutMs = Math.min(
      MAX_SUBAGENT_TIMEOUT_MS,
      Math.max(5000, Number.isInteger(input.timeoutMs)
        ? input.timeoutMs
        : (session.mode === 'workspace_write' ? DEFAULT_WRITE_TIMEOUT_MS : DEFAULT_READONLY_TIMEOUT_MS))
    );
    const batchId = `followup-${subagentId}-t${session.turn}`;
    const promise = executeSubagentTurn({
      session,
      batchId,
      promptText: String(message ?? '').trim(),
      maxToolRounds: maxRounds,
      timeoutMs,
      modelTier: input.modelTier ?? session.modelTier,
      modelId: input.modelId ?? session.modelId,
      parentCallSignal: context.signal
    });
    session.activePromise = promise;
    const result = await promise;
    return {
      ok: result.status === 'SUCCEEDED',
      ...result
    };
  };

  const interruptSubagent = async (input = {}) => {
    const { subagentId, reason } = input;
    const session = sessions.get(subagentId);
    if (!session) {
      return {
        ok: false,
        subagentId,
        errorCode: 'SUBAGENT_NOT_FOUND',
        message: `No subagent session found with id "${subagentId}".`
      };
    }
    if (!session.activePromise) {
      return {
        ok: true,
        subagentId,
        alreadySettled: true,
        state: session.state
      };
    }
    session.controller?.abort(new Error(reason ? `SUBAGENT_INTERRUPTED:${reason}` : 'SUBAGENT_INTERRUPTED'));
    if (typeof cancelSubagentApproval === 'function') {
      await cancelSubagentApproval(subagentId).catch(() => {});
    }
    let timer;
    await Promise.race([
      session.activePromise.catch(() => {}),
      new Promise((resolvePromise) => {
        timer = setTimeout(resolvePromise, 3000);
        timer.unref?.();
      })
    ]);
    clearTimeout(timer);
    return {
      ok: true,
      subagentId,
      state: session.state,
      ...(session.lastResult?.worktree ? { worktree: session.lastResult.worktree } : {})
    };
  };

  const integrate = async (input = {}, context = {}) => {
    const { action, subagentId, deleteWorktreeOnSuccess = true, dryRun = false, offsetChars = 0, maxChars = SPILL_READ_MAX_CHARS } = input;

    if (action === 'read_report') {
      const session = sessions.get(subagentId);
      const spill = session?.lastSpill;
      if (!spill?.path) {
        const inlineText = session?.lastResult?.summary ?? '';
        if (!session) {
          return {
            ok: false,
            action,
            subagentId,
            errorCode: 'SUBAGENT_NOT_FOUND',
            message: `No subagent session found with id "${subagentId}".`
          };
        }
        return {
          ok: true,
          action,
          subagentId,
          content: inlineText,
          offsetChars: 0,
          totalChars: inlineText.length,
          truncated: false
        };
      }
      const full = await readFile(spill.path, 'utf8');
      const start = Math.max(0, Math.min(full.length, Number.isInteger(offsetChars) ? offsetChars : 0));
      const boundedMax = Math.max(256, Math.min(SPILL_READ_MAX_CHARS, Number.isInteger(maxChars) ? maxChars : SPILL_READ_MAX_CHARS));
      const slice = full.slice(start, start + boundedMax);
      const hasMore = start + slice.length < full.length;
      return {
        ok: true,
        action,
        subagentId,
        content: slice,
        offsetChars: start,
        ...(hasMore ? { nextOffsetChars: start + slice.length } : {}),
        totalChars: full.length,
        truncated: hasMore
      };
    }

    const worktree = worktrees.get(subagentId);
    if (!worktree) {
      return {
        ok: false,
        action,
        subagentId,
        errorCode: 'SUBAGENT_WORKTREE_NOT_FOUND',
        message: `No pending worktree with changes found for subagent "${subagentId}".`
      };
    }

    if (action === 'inspect') {
      const details = await inspectSubagentWorktree(worktree, { signal: context.signal ?? parentSignal });
      return { ok: true, action, subagentId, ...details };
    }

    if (action === 'discard') {
      const res = await discardSubagentWorktree(worktree, { force: true, signal: context.signal ?? parentSignal });
      if (res.removed) {
        worktrees.delete(subagentId);
        const session = sessions.get(subagentId);
        if (session) {
          session.worktree = undefined;
          session.subToolRegistry = undefined;
          session.subSnapshot = undefined;
        }
      }
      emitSubagentEvent('subagent.integrated', {
        agentId: subagentId,
        action: 'discard',
        ok: res.removed,
        worktreeRemoved: res.removed,
        updatedAtMs: Date.now()
      });
      return {
        ok: res.removed,
        action,
        subagentId,
        worktreeRemoved: res.removed,
        ...(res.reason ? { reason: res.reason } : {})
      };
    }

    if (action === 'merge') {
      const targetCwd = (typeof getWorkspaceRoot === 'function' ? getWorkspaceRoot() : undefined) || worktree.checkout || worktree.primary;
      const details = await inspectSubagentWorktree(worktree, { maxDiffChars: 16384, signal: context.signal ?? parentSignal });
      if (/(?:^|\n)(?:new file mode|new mode|old mode) 120000(?:\r?\n|$)/u.test(String(details.diff ?? ''))) {
        return {
          ok: false,
          action,
          subagentId,
          applied: false,
          dryRun,
          errorCode: 'SUBAGENT_SYMLINK_FORBIDDEN',
          message: `Subagent "${subagentId}" patch contains symlink entries (mode 120000) and cannot be integrated.`
        };
      }
      if (parentMonitor && Array.isArray(details.changedFiles)) {
        for (const relPath of details.changedFiles) {
          await parentMonitor.canonicalPath(relPath, { forWrite: true });
        }
      }
      if (!dryRun && typeof parentLeaseProvider === 'function') {
        const previewPath = details.changedFiles?.[0] || '.';
        const previewContent = details.diff || details.diffStat || `merge ${worktree.branch}`;
        const lease = await parentLeaseProvider({
          capability: CAPABILITIES.WRITE_FILE,
          request: {
            path: previewPath,
            content: previewContent
          },
          context: {
            ...(context ?? {}),
            hostFileReview: {
              path: previewPath,
              contentDigest: sha256Digest(previewContent),
              diff: details.diff,
              diffTruncated: details.diffTruncated
            }
          }
        });
        if (!lease) {
          return {
            ok: false,
            action,
            subagentId,
            errorCode: 'APPROVAL_DENIED',
            message: `Parent authorization denied for integrating subagent "${subagentId}" (${worktree.branch}).`
          };
        }
        if (parentMonitor && details.changedFiles?.length > 0) {
          await parentMonitor.authorize(ACTIONS.WRITE_FILE, { path: previewPath, content: previewContent }, lease, { signal: context.signal ?? parentSignal });
        }
      }

      const mergeResult = await integrateSubagentWorktree(worktree, {
        targetCwd,
        deleteWorktreeOnSuccess,
        dryRun,
        signal: context.signal ?? parentSignal
      });
      if (mergeResult.ok && !dryRun && mergeResult.worktreeRemoved) {
        worktrees.delete(subagentId);
        const session = sessions.get(subagentId);
        if (session) {
          session.worktree = undefined;
          session.subToolRegistry = undefined;
          session.subSnapshot = undefined;
        }
      } else if (mergeResult.ok && !dryRun) {
        worktree.integrated = true;
      }

      emitSubagentEvent('subagent.integrated', {
        agentId: subagentId,
        action: dryRun ? 'merge_dry_run' : 'merge',
        ok: mergeResult.ok,
        mergedFilesCount: mergeResult.mergedFiles?.length ?? 0,
        ...(Array.isArray(mergeResult.conflictFiles) ? { conflictFiles: mergeResult.conflictFiles.slice(0, 16) } : {}),
        worktreeRemoved: mergeResult.worktreeRemoved === true,
        updatedAtMs: Date.now()
      });

      return {
        ...mergeResult,
        action,
        subagentId
      };
    }

    return {
      ok: false,
      action,
      subagentId,
      errorCode: 'SUBAGENT_INVALID_ACTION',
      message: `Unsupported integrate action "${action}".`
    };
  };

  /**
   * Parent run teardown hook: abort any still-running background subagents,
   * auto-clean integrated/empty worktrees and spill files, while preserving
   * unmerged worktrees with real code changes.
   */
  const cleanupOnRunExit = async () => {
    disposed = true;
    const running = [...sessions.values()].filter((s) => Boolean(s.activePromise));
    for (const s of running) {
      s.controller?.abort(new Error('PARENT_RUN_ENDED'));
    }
    if (running.length > 0) {
      let timer;
      await Promise.race([
        Promise.allSettled(running.map((s) => s.activePromise)),
        new Promise((resolvePromise) => {
          timer = setTimeout(resolvePromise, 3000);
          timer.unref?.();
        })
      ]);
      clearTimeout(timer);
    }
    const retained = [];
    for (const [subagentId, worktree] of [...worktrees.entries()]) {
      if (worktree.integrated) {
        await discardSubagentWorktree(worktree, { force: true }).catch(() => {});
        worktrees.delete(subagentId);
      } else {
        retained.push({
          subagentId,
          branch: worktree.branch,
          path: worktree.path,
          changedFiles: worktree.changedFiles ?? []
        });
      }
    }
    if (spillCreated) {
      await rm(spillRoot, { recursive: true, force: true }).catch(() => {});
    }
    return { retained };
  };

  return {
    runParallel,
    wait: waitForSubagents,
    followup: followupSubagent,
    interrupt: interruptSubagent,
    integrate,
    cleanupOnRunExit,
    listWorktrees: () => [...worktrees.values()],
    listSessions: () => [...sessions.values()].map((s) => ({
      id: s.id,
      name: s.name,
      mode: s.mode,
      state: s.state,
      turn: s.turn,
      model: s.modelName,
      usage: { ...s.usage },
      hasWorktree: Boolean(s.worktree),
      hasSpill: Boolean(s.lastSpill)
    }))
  };
}

/**
 * Cordis plugin seam exposing `ctx.subagents` (aligned with DeepSeek Harness).
 */
export const subagentsPlugin = (coordinator) => cordisPlugin((ctx) => {
  ctx.provide('subagents', coordinator);
}, 'subagents');

export const SUBAGENT_RUN_PARALLEL_SCHEMA = Object.freeze({
  type: 'object',
  required: ['tasks'],
  additionalProperties: false,
  properties: {
    tasks: {
      type: 'array',
      minItems: 1,
      maxItems: MAX_TASKS_PER_BATCH,
      items: {
        type: 'object',
        required: ['id', 'goal'],
        additionalProperties: false,
        properties: {
          id: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,40}$' },
          name: { type: 'string', maxLength: 80 },
          mode: { type: 'string', enum: ['readonly', 'workspace_write'] },
          goal: { type: 'string', minLength: 1, maxLength: 4000 },
          focusPaths: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 300 } },
          baseMode: { type: 'string', enum: ['HEAD', 'WORKING_TREE_SNAPSHOT'] },
          contextMode: { type: 'string', enum: ['fresh', 'fork_facts'] },
          modelTier: { type: 'string', enum: ['fast', 'default', 'reasoning'] },
          modelId: { type: 'string', maxLength: 120 },
          maxToolRounds: { type: 'integer', minimum: 1 },
          timeoutMs: { type: 'integer', minimum: 5000, maximum: MAX_SUBAGENT_TIMEOUT_MS }
        }
      }
    },
    maxConcurrency: { type: 'integer', minimum: 1, maximum: MAX_CONCURRENCY_CAP },
    waitMode: { type: 'string', enum: ['all', 'any', 'none'] },
    maxTotalTokens: { type: 'integer', minimum: 1000, maximum: 5_000_000 }
  }
});

export const SUBAGENT_WAIT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    subagentIds: { type: 'array', maxItems: 16, items: { type: 'string', minLength: 1, maxLength: 64 } },
    waitMode: { type: 'string', enum: ['all', 'any'] },
    timeoutMs: { type: 'integer', minimum: 1000, maximum: MAX_SUBAGENT_TIMEOUT_MS }
  }
});

export const SUBAGENT_FOLLOWUP_SCHEMA = Object.freeze({
  type: 'object',
  required: ['subagentId', 'message'],
  additionalProperties: false,
  properties: {
    subagentId: { type: 'string', minLength: 1, maxLength: 64 },
    message: { type: 'string', minLength: 1, maxLength: 4000 },
    modelTier: { type: 'string', enum: ['fast', 'default', 'reasoning'] },
    modelId: { type: 'string', maxLength: 120 },
    maxToolRounds: { type: 'integer', minimum: 1 },
    timeoutMs: { type: 'integer', minimum: 5000, maximum: MAX_SUBAGENT_TIMEOUT_MS }
  }
});

export const SUBAGENT_INTERRUPT_SCHEMA = Object.freeze({
  type: 'object',
  required: ['subagentId'],
  additionalProperties: false,
  properties: {
    subagentId: { type: 'string', minLength: 1, maxLength: 64 },
    reason: { type: 'string', maxLength: 240 }
  }
});

export const SUBAGENT_INTEGRATE_SCHEMA = Object.freeze({
  type: 'object',
  required: ['action', 'subagentId'],
  additionalProperties: false,
  properties: {
    action: { type: 'string', enum: ['inspect', 'merge', 'discard', 'read_report'] },
    subagentId: { type: 'string', minLength: 1, maxLength: 64 },
    deleteWorktreeOnSuccess: { type: 'boolean' },
    dryRun: { type: 'boolean' },
    offsetChars: { type: 'integer', minimum: 0 },
    maxChars: { type: 'integer', minimum: 256, maximum: SPILL_READ_MAX_CHARS }
  }
});

/**
 * Register parent-facing subagent orchestration tools on the parent ToolRegistry.
 * Never called on a subagent's own ToolRegistry.
 */
export function registerSubagentTools(toolRegistry, coordinator) {
  if (!toolRegistry || !coordinator) return;
  toolRegistry.register({
    name: 'subagent.run_parallel',
    description: 'First evaluate whether parallel execution gives a clear net benefit over setup, cache-miss, and merge overhead; if there is no clear benefit, do NOT call this tool and execute directly in the main loop. Avoid using subagents for compilation, build, bundling, packaging/exe tasks (compilers already parallelize internally and isolated worktrees lose warm caches and node_modules), git operations, single-command runs, or small/sequential tasks. Use when a task genuinely benefits from 2–6 parallel slices: mode="readonly" for independent multi-module exploration/auditing/multi-hypothesis debugging (auto-routes to fast tier if configured, zero worktree overhead) or mode="workspace_write" for truly disjoint concurrent code edits in isolated git worktrees. Supports contextMode="fork_facts" (inherits parent facts by default) or "fresh", modelTier="fast|default|reasoning", waitMode="all|any|none", and maxTotalTokens.',
    inputSchema: SUBAGENT_RUN_PARALLEL_SCHEMA,
    readOnly: false,
    handler: (input, context) => coordinator.runParallel(input, context)
  });

  toolRegistry.register({
    name: 'subagent.wait',
    description: 'Wait for running subagents launched with waitMode="any" or "none" to complete (all or next any) and collect their results and fileOverlaps.',
    inputSchema: SUBAGENT_WAIT_SCHEMA,
    readOnly: false,
    handler: (input, context) => coordinator.wait(input, context)
  });

  toolRegistry.register({
    name: 'subagent.followup',
    description: 'Send a follow-up instruction to an existing idle subagent session, preserving its full prior conversation history and isolated git worktree so it can refine edits or add tests without starting over.',
    inputSchema: SUBAGENT_FOLLOWUP_SCHEMA,
    readOnly: false,
    handler: (input, context) => coordinator.followup(input, context)
  });

  toolRegistry.register({
    name: 'subagent.interrupt',
    description: 'Interrupt and cancel a single running subagent without stopping the parent task or sibling subagents. Partial worktree changes are preserved on its branch.',
    inputSchema: SUBAGENT_INTERRUPT_SCHEMA,
    readOnly: false,
    handler: (input, context) => coordinator.interrupt(input, context)
  });

  toolRegistry.register({
    name: 'subagent.integrate',
    description: 'Inspect diff, merge, discard, or paginate a spilled full report (action="read_report") for a subagent. Merge runs a zero-side-effect conflict precheck first and applies clean diffs to the workspace working tree.',
    inputSchema: SUBAGENT_INTEGRATE_SCHEMA,
    readOnly: false,
    handler: (input, context) => coordinator.integrate(input, context)
  });
}
