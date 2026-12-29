import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PluginRegistry, pluginManifest } from '../plugins/registry.mjs';
import {
  architectureGroundingPluginManifest,
  devecoCliPluginManifest,
  diagramPluginManifest,
  experienceLearningPluginManifest,
  expertCouncilPluginManifest,
  presentationPluginManifest,
  problemAnalysisPluginManifest,
  scheduledTasksPluginManifest,
  shortDramaPluginManifest,
  skillAuthoringPluginManifest,
  softwareEngineeringPluginManifest,
  strategicPlanningPluginManifest,
  taskDiagnosticsPluginManifest
} from '../role-workflows.mjs';
import { executorDescriptor } from '../platform/platform-identity.mjs';
import { resolveStoreFile } from '../platform/paths.mjs';
import { assertReleaseHarnessStore, isControlledRelease, resolveReleaseChannel } from '../release-channel.mjs';
import { sha256Digest } from '../trajectory-store.mjs';
import { arg, argValue } from './cli-args-and-commands.mjs';

export const defaultEvolutionStore = () => resolveStoreFile('evolution-proposals.json');
export const defaultEvolutionEvaluationStore = () => resolveStoreFile('evolution-evaluations.json');
export const defaultTrajectoryStore = () => resolveStoreFile('trajectory.jsonl');

export const auditSigningOptions = () => {
  const keyEnv = argValue('--audit-signing-key-env') ?? process.env.DDA_GIT_AUDIT_SIGNING_KEY_ENV ?? 'DDA_GIT_AUDIT_SIGNING_KEY';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(keyEnv)) throw new Error('GIT_AUDIT_SIGNING_ENV_INVALID');
  const key = process.env[keyEnv];
  return key ? { signingKey: key, signingKeyRef: keyEnv } : {};
};

export const defaultGitAuditStore = () => resolveStoreFile('git-audit.json');
export const defaultHarnessEventStore = () => resolveStoreFile('hmcodex.db');

export const taskHarnessEventStore = (trajectoryPath, scopedTrajectory) => assertReleaseHarnessStore(
  arg('--harness-event-store', process.env.DDA_HARNESS_EVENT_STORE
    ?? (!scopedTrajectory ? defaultHarnessEventStore()
      : isControlledRelease(resolveReleaseChannel()) && trajectoryPath ? `${trajectoryPath}.db` : undefined))
);

export const defaultThreadStore = () => resolveStoreFile('threads.json');
export const defaultMemoryStore = () => resolveStoreFile('memory.json');
export const defaultDreamStore = () => resolveStoreFile('dream-runs.json');
export const defaultFeedbackStore = () => resolveStoreFile('feedback.json');
export const defaultModelScenarioProfileStore = () => resolveStoreFile('model-scenario-profiles.json');
export const defaultDecisionTraceStore = () => resolveStoreFile('decision-trace.json');
export const defaultProfileStore = () => resolveStoreFile('profiles.json');
export const defaultModelRegistryStore = () => resolveStoreFile('model-registry.json');
export const defaultModelEgressStore = () => resolveStoreFile('model-egress.json');
export const defaultPluginGovernanceStore = () => resolveStoreFile('plugin-governance.json');
export const defaultPluginRoot = () => resolveStoreFile('plugins');
export const defaultSkillsDir = () => resolveStoreFile('skills');
export const defaultKnowledgeDir = () => resolveStoreFile('knowledge');
export const defaultCouncilsDir = () => resolveStoreFile('councils');
export const defaultSchedulesStore = () => resolveStoreFile('schedules.json');

export const safeRuntimeMessage = (error, fallback = '') => {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const normalized = raw
    .replace(/Bearer\s+[^\s]+/giu, 'Bearer [REDACTED]')
    .replace(/((?:api[_-]?key|token|authorization)\s*[=:]\s*)[^\s,;]+/giu, '$1[REDACTED]')
    .replace(/[\u0000-\u001f\u007f\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 640);
  return normalized || fallback;
};

export const boundedVerificationChecks = (checks) => Array.isArray(checks)
  ? checks.slice(0, 24).map((check) => ({
      id: typeof check?.id === 'string' ? check.id.slice(0, 120) : 'unknown',
      status: typeof check?.status === 'string' ? check.status.slice(0, 24) : 'UNKNOWN',
      ...(typeof check?.code === 'string' ? { code: check.code.slice(0, 120) } : {}),
      message: safeRuntimeMessage(typeof check?.message === 'string' ? check.message : '', '未提供检查说明'),
      ...(Array.isArray(check?.evidence) ? { evidence: check.evidence.filter((ref) => typeof ref === 'string').slice(0, 8).map((ref) => ref.slice(0, 200)) } : {})
    }))
  : [];

export const boundedReconciledRecords = (records, maxItems = 64) => {
  const list = Array.isArray(records) ? records : [];
  if (list.length <= maxItems) return { records: list };
  return {
    records: list.slice(0, maxItems),
    truncated: true,
    totalRecords: list.length,
    recordsDigest: sha256Digest(JSON.stringify(list))
  };
};

export const boundedToolCommandFields = (source) => {
  const fields = {};
  if (typeof source?.command === 'string' && source.command) fields.command = source.command.slice(0, 500);
  if (Array.isArray(source?.args)) {
    const capped = [];
    let bytes = 2;
    let argsTruncated = source.args.length > 64;
    for (const part of source.args.slice(0, 64)) {
      const text = String(part).slice(0, 300);
      const nextBytes = bytes + Buffer.byteLength(JSON.stringify(text), 'utf8') + (capped.length ? 1 : 0);
      if (nextBytes > 16 * 1024) {
        argsTruncated = true;
        break;
      }
      capped.push(text);
      bytes = nextBytes;
    }
    fields.args = capped;
    if (argsTruncated) fields.argsTruncated = true;
  }
  if (typeof source?.cwd === 'string' && source.cwd) fields.cwd = source.cwd.slice(0, 300);
  if (typeof source?.host === 'string' && source.host) fields.host = source.host.slice(0, 253);
  if (Number.isInteger(source?.port) && source.port >= 1 && source.port <= 65535) fields.port = source.port;
  if (typeof source?.scheme === 'string' && source.scheme) fields.scheme = source.scheme.slice(0, 16);
  if (typeof source?.method === 'string' && source.method) fields.method = source.method.slice(0, 16);
  if (typeof source?.url === 'string' && source.url) fields.url = source.url.slice(0, 2048);
  if (typeof source?.query === 'string' && source.query) fields.query = source.query.slice(0, 240);
  if (typeof source?.engine === 'string' && source.engine) fields.engine = source.engine.slice(0, 40);
  if (typeof source?.browserAction === 'string' && source.browserAction) fields.browserAction = source.browserAction.slice(0, 160);
  if (typeof source?.path === 'string' && source.path) fields.path = source.path.slice(0, fields.host ? 2048 : 512);
  if (Array.isArray(source?.paths)) {
    const cappedPaths = source.paths
      .filter((item) => typeof item === 'string' && item.trim())
      .slice(0, 10)
      .map((item) => item.slice(0, 512));
    if (cappedPaths.length) fields.paths = cappedPaths;
  }
  return fields;
};

export const boundedBuildTestArtifact = (artifact) => {
  if (!artifact || typeof artifact !== 'object') return undefined;
  const { absolutePath: _absolutePath, ...rest } = artifact;
  return {
    ...rest,
    ...(typeof rest.path === 'string' ? { path: rest.path.slice(0, 512) } : {})
  };
};

export const boundedBuildTestReceipt = (receipt) => {
  if (!receipt || typeof receipt !== 'object') return receipt;
  const { command: _cmd, args: _args, cwd: _cwd, testSuites, testFailures, failureCountsByCode, artifacts, ...rest } = receipt;
  const boundedFailures = Array.isArray(testFailures)
    ? testFailures.slice(0, 12).map((item) => ({
        ...(typeof item?.name === 'string' ? { name: item.name.slice(0, 180) } : {}),
        ...(typeof item?.code === 'string' ? { code: item.code.slice(0, 64) } : {}),
        ...(typeof item?.location === 'string' ? { location: item.location.slice(0, 180) } : {})
      })).filter((item) => item.name)
    : undefined;
  const boundedCodeCounts = failureCountsByCode && typeof failureCountsByCode === 'object'
    ? Object.fromEntries(
        Object.entries(failureCountsByCode)
          .filter(([k, v]) => typeof k === 'string' && k && Number.isInteger(v) && v > 0)
          .slice(0, 16)
          .map(([k, v]) => [k.slice(0, 64), v])
      )
    : undefined;
  return {
    ...rest,
    ...(typeof receipt.command === 'string' ? { command: receipt.command.slice(0, 240) } : {}),
    ...(Array.isArray(receipt.args) ? { args: receipt.args.slice(0, 32).map((part) => String(part).slice(0, 240)) } : {}),
    ...(typeof receipt.cwd === 'string' ? { cwd: receipt.cwd.slice(0, 300) } : {}),
    ...(Array.isArray(testSuites) ? { testSuites: testSuites.slice(0, 32).map((suite) => String(suite).slice(0, 160)) } : {}),
    ...(boundedFailures?.length ? { testFailures: boundedFailures } : {}),
    ...(boundedCodeCounts && Object.keys(boundedCodeCounts).length ? { failureCountsByCode: boundedCodeCounts } : {}),
    ...(Array.isArray(artifacts) ? { artifacts: artifacts.slice(0, 32).map(boundedBuildTestArtifact).filter(Boolean) } : {})
  };
};

export const boundedBuildTestReport = (report) => {
  if (!report || typeof report !== 'object') return report;
  const boundItem = (item, maxResults = 32, maxDetail = 1000) => {
    const results = Array.isArray(item?.results)
      ? item.results.slice(0, maxResults).map((entry) => ({
          ...entry,
          ...(typeof entry?.command === 'string' ? { command: entry.command.slice(0, 240) } : {}),
          ...(Array.isArray(entry?.args) ? { args: entry.args.slice(0, 32).map((part) => String(part).slice(0, 240)) } : {}),
          ...(typeof entry?.cwd === 'string' ? { cwd: entry.cwd.slice(0, 300) } : {}),
          ...(typeof entry?.path === 'string' ? { path: entry.path.slice(0, 512) } : {}),
          ...(Array.isArray(entry?.suites) ? { suites: entry.suites.slice(0, 32).map((suite) => String(suite).slice(0, 160)) } : {}),
          ...(Array.isArray(entry?.evidence) ? { evidence: entry.evidence.slice(0, 8).map((ref) => String(ref).slice(0, 200)) } : {})
        }))
      : [];
    return {
      ...item,
      ...(typeof item?.detail === 'string' ? { detail: item.detail.slice(0, maxDetail) } : {}),
      results
    };
  };
  let items = Array.isArray(report.items) ? report.items.slice(0, 16).map((item) => boundItem(item, 32, 1000)) : [];
  let candidate = {
    ...report,
    items,
    pending: items.filter((item) => item?.status === 'PENDING')
  };
  if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') > 64 * 1024) {
    items = items.map((item) => boundItem(item, 8, 400));
    candidate = {
      ...report,
      items,
      pending: items.filter((item) => item?.status === 'PENDING'),
      truncated: true
    };
  }
  return candidate;
};

export const PROMOTE_VERIFICATION_CHECK_IDS = new Set([
  'deterministic-green-jev-uncertain-promote',
  'deterministic-green-jev-uncertain-tip-path'
]);

// stageDesktopBuild publishes the runtime at <build-id>/runtime/src/index.mjs (3 levels up from src/host/*).
const packageDirectory = basename(fileURLToPath(new URL('../../../', import.meta.url)));
export const runtimeBuildId = /^build-(?:x86_64|aarch64)-pc-windows-msvc-[a-zA-Z0-9]+$/.test(packageDirectory) ? packageDirectory : undefined;

export const trajectoryErrorPayload = (error) => {
  const rawMessage = error instanceof Error ? error.message : String(error);
  const message = safeRuntimeMessage(error, '运行时未提供具体错误信息');
  const separator = rawMessage.indexOf(':');
  const code = (separator < 0 ? rawMessage : rawMessage.slice(0, separator)).replace(/[^A-Z0-9_]/gi, '').slice(0, 80) || 'RUNTIME_ERROR';
  return {
    code,
    message,
    messageDigest: sha256Digest(rawMessage),
    messageLength: rawMessage.length,
    ...(runtimeBuildId ? { runtimeBuildId } : {}),
    ...(error?.stepFacts ? { stepFacts: error.stepFacts } : {}),
    ...(error?.failureCodes ? { failureCodes: error.failureCodes.slice(0, 16) } : {}),
    ...(error?.stepId ? { stepId: String(error.stepId).slice(0, 160) } : {}),
    ...(error?.phase ? { phase: String(error.phase).slice(0, 80) } : {}),
    ...(error?.reportStatus ? { reportStatus: String(error.reportStatus).slice(0, 40) } : {}),
    ...(error?.stepErrorCode ? { stepErrorCode: String(error.stepErrorCode).slice(0, 120) } : {}),
    ...(error?.summary ? { summary: safeRuntimeMessage(error.summary) } : {}),
    ...(error?.nextAction ? { nextAction: String(error.nextAction).slice(0, 120) } : {}),
    ...(Array.isArray(error?.checks) ? { checks: boundedVerificationChecks(error.checks) } : {}),
    ...(error?.buildTest ? { buildTest: boundedBuildTestReport(error.buildTest) } : {}),
    ...(error?.transportPhase ? { transportPhase: String(error.transportPhase).slice(0, 16) } : {}),
    ...(error?.transportCause ? { transportCause: String(error.transportCause).slice(0, 160) } : {}),
    ...(error?.transportAttempts !== undefined ? { transportAttempts: error.transportAttempts } : {}),
    ...(error?.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
    ...(error?.retryAfterLong ? { retryAfterLong: true } : {}),
    ...(error?.retryAfterMs ? { retryAfterMs: error.retryAfterMs } : {}),
    ...(error?.toolCallEmitted !== undefined ? { toolCallEmitted: error.toolCallEmitted } : {})
  };
};

export const manifests = () => {
  const registry = new PluginRegistry();
  registry.register(pluginManifest('workspace-readonly', 'Readonly Workspace', 'workspace', ['workspace.read.metadata', 'workspace.read.content'], ['workspace.read.snapshot']));
  registry.register(pluginManifest('model-deepseek', 'DeepSeek Model Provider', 'model-provider', ['model.invoke.stream'], ['network.connect.host']));
  registry.register(pluginManifest('model-anthropic', 'Anthropic Model Provider', 'model-provider', ['model.invoke.stream'], ['network.connect.host']));
  registry.register(pluginManifest('model-openai-compatible', 'OpenAI Compatible Model Provider', 'model-provider', ['model.invoke.stream'], ['network.connect.host']));
  registry.register(pluginManifest('tool-registry', 'Provider-neutral Tool Registry', 'tooling', ['tool.list', 'tool.invoke.readonly', 'tool.invoke.controlled'], ['workspace.read.metadata', 'workspace.read.content', 'executor.invoke.controlled']));
  const executor = executorDescriptor();
  const nativeExecutor = pluginManifest(executor.pluginId, executor.title, 'executor', ['executor.invoke.controlled'], ['filesystem.write.workspace', 'process.spawn.restricted']);
  nativeExecutor.contributions[0].workflow = {
    roles: ['executor'],
    instructions: 'Use the bound platform executor through the host tools for commands, writes and tests.',
    tools: ['workspace.list', 'workspace.read', 'workspace.read_many', 'workspace.grep', 'workspace.outline', 'workspace.symbols', 'workspace.find', 'workspace.inspect_binary', 'workspace.focus', 'workspace.git_log', 'workspace.git_diff', 'workspace.repo_overview', 'workspace.impact', 'shell.execute', 'file.write', 'file.patch', 'file.diff', 'presentation.inspect', 'presentation.inspect_style', 'presentation.inspect_sketch', 'presentation.plan_storyline', 'presentation.build', 'presentation.patch', 'presentation.content_review', 'presentation.visual_review', 'diagram.inspect', 'diagram.build', 'diagram.patch', 'diagram.visual_review', 'drama.inspect', 'drama.plan_script', 'drama.character_bible', 'drama.build', 'drama.patch', 'drama.script_review', 'drama.visual_review', 'skill.list', 'skill.get', 'skill.create', 'skill.update', 'skill.delete', 'memory.search', 'memory.list', 'memory.get', 'memory.write', 'memory.update', 'memory.retract', 'test.execute', 'user.clarify', 'subagent.run_parallel', 'subagent.wait', 'subagent.followup', 'subagent.interrupt', 'subagent.integrate', 'council.convene', 'council.read_transcript', 'council.list', 'council.get', 'council.create', 'council.update', 'council.delete', 'diagnostics.list_tasks', 'diagnostics.inspect_task', 'diagnostics.get_event_detail', 'diagnostics.read_process_log', 'diagnostics.read_host_logs', 'diagnostics.aggregate_rsi', 'diagnostics.diagnose_task', 'schedule.list', 'schedule.get', 'schedule.create', 'schedule.update', 'schedule.delete']
  };
  registry.register(nativeExecutor);
  registry.register(pluginManifest('executor-tools', 'Controlled Executor Tools', 'tooling', ['tool.invoke.controlled'], ['executor.invoke.controlled']));
  registry.register(presentationPluginManifest());
  registry.register(diagramPluginManifest());
  registry.register(shortDramaPluginManifest());
  registry.register(architectureGroundingPluginManifest());
  registry.register(problemAnalysisPluginManifest());
  registry.register(softwareEngineeringPluginManifest());
  registry.register(strategicPlanningPluginManifest());
  registry.register(skillAuthoringPluginManifest());
  registry.register(expertCouncilPluginManifest());
  registry.register(devecoCliPluginManifest());
  registry.register(taskDiagnosticsPluginManifest());
  registry.register(scheduledTasksPluginManifest());
  registry.register(experienceLearningPluginManifest());
  const executorAgent = pluginManifest('task-runner', 'Cordis Task Runner', 'agent', ['task.run.readonly', 'task.run.controlled'], ['workspace.read.snapshot', 'tool.invoke.readonly', 'tool.invoke.controlled']);
  executorAgent.contributions[0].workflow = {
    roles: ['executor'],
    instructions: 'Inspect the workspace, carry out the validated step, and cite the observations from the tools actually used.'
  };
  registry.register(executorAgent);
  registry.register(pluginManifest('task-run-coordinator', 'Task Run Coordinator', 'agent', ['task.state.transition'], ['trajectory.write']));
  registry.register(pluginManifest('rule-verifier', 'Deterministic Rule Verifier', 'verifier', ['verify.task.rules'], ['workspace.read.snapshot', 'trajectory.read.redacted']));
  registry.register(pluginManifest('thread-store', 'Local Thread Store', 'workspace', ['thread.list', 'thread.resume', 'thread.fork'], ['thread.read', 'thread.write']));
  registry.register(pluginManifest('plugin-governance', 'Plugin Governance', 'skill', ['plugin.validate', 'plugin.quarantine'], ['plugin.manifest.read', 'plugin.registry.write']));
  registry.register(pluginManifest('memory-journal', 'Memory Journal', 'skill', ['memory.propose', 'memory.verify'], ['trajectory.read.redacted']));
  registry.register(pluginManifest('context-port', 'Provider-neutral Context Port', 'skill', ['context.recall', 'context.record', 'context.used', 'context.commit'], ['trajectory.read.redacted']));
  registry.register(pluginManifest('memory-verifier', 'Deterministic Memory Verifier', 'verifier', ['memory.verify.source', 'memory.verify.conflict'], ['trajectory.read.redacted', 'memory.read']));
  registry.register(pluginManifest('dream-scheduler', 'Dream Scheduler', 'skill', ['memory.dream.schedule'], ['trajectory.read.redacted']));
  registry.register(pluginManifest('evolution-registry', 'Evolution Proposal Registry', 'skill', ['profile.propose-update'], ['trajectory.read.redacted']));
  return registry.list();
};
